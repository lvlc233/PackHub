import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fetch as undiciFetch, ProxyAgent, setGlobalDispatcher } from 'undici';

let proxyReady = false;

/** 本机有 HTTPS_PROXY 时走代理（Node 自带的 fetch 不读环境变量）。 */
function ensureProxy(): void {
  if (proxyReady) return;
  proxyReady = true;
  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY;
  if (proxy) setGlobalDispatcher(new ProxyAgent(proxy));
}

export type FetchErrorCode =
  | 'unsupported-scheme'
  | 'not-found'
  | 'integrity-mismatch'
  | 'network'
  | 'too-large'
  | 'http-status';

export class FetchError extends Error {
  readonly code: FetchErrorCode;

  constructor(message: string, code: FetchErrorCode) {
    super(message);
    this.code = code;
    this.name = 'FetchError';
  }
}

export interface FetchResult {
  file: string;
  bytes: number;
  /** 实际算出来的，`sha256-<base64>` 或 `sha512-<base64>` */
  integrity: string;
}

/** 解析 source 到真实下载地址。只支持 npm / github / https；pypi 留给 0.0.3。 */
export function resolveDownloadUrl(source: string): { url: string; kind: 'npm' | 'github' | 'http' } {
  if (source.startsWith('https://') || source.startsWith('http://')) {
    return { url: source, kind: 'http' };
  }
  if (source.startsWith('github:')) {
    const body = source.slice('github:'.length);
    const at = body.lastIndexOf('@');
    const target = at > 0 ? body.slice(0, at) : body;
    const ref = at > 0 ? body.slice(at + 1) : 'HEAD';
    const [owner, repo] = target.split('/');
    if (!owner || !repo) throw new FetchError(`github source 缺少 owner/repo：${source}`, 'not-found');
    return {
      url: `https://codeload.github.com/${owner}/${repo}/tar.gz/${ref}`,
      kind: 'github',
    };
  }
  if (source.startsWith('npm:')) {
    const body = source.slice('npm:'.length);
    const at = body.lastIndexOf('@');
    const name = at > 0 ? body.slice(0, at) : body;
    const version = at > 0 ? body.slice(at + 1) : 'latest';
    return { url: `https://registry.npmjs.org/${name}/${version}`, kind: 'npm' };
  }
  if (source.startsWith('pypi:')) {
    throw new FetchError('pypi 的下载地址要查 PyPI 元数据，请用 resolvePypiSdist()', 'unsupported-scheme');
  }
  throw new FetchError(`无法下载的 source：${source}`, 'unsupported-scheme');
}

/** npm 的版本元数据里拿 tarball 与官方 integrity。 */
async function npmTarball(source: string): Promise<{ url: string; integrity?: string }> {
  const { url } = resolveDownloadUrl(source);
  ensureProxy();
  const res = await undiciFetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) {
    throw new FetchError(`npm 元数据请求失败 ${res.status}：${source}`, 'http-status');
  }
  const meta = (await res.json()) as {
    dist?: { tarball?: string; integrity?: string };
  };
  if (!meta.dist?.tarball) throw new FetchError(`npm 包没有 tarball：${source}`, 'not-found');
  return { url: meta.dist.tarball, integrity: meta.dist.integrity };
}

export interface DownloadOptions {
  headers?: Record<string, string>;
  /** 缺凭证时报错要指名的环境变量 */
  authHint?: string;
  /** 整个请求与读取的截止时间（毫秒），默认 60000 */
  timeoutMs?: number;
  /** 响应体字节上限，默认 512MB */
  maxBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;

/** 只保留 host + path：URL 的查询串可能带凭证，不能进日志与报错。 */
function safeUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    return url.split('?')[0] ?? url;
  }
}

/** 下载到指定文件，边下边算哈希；expected 给了就必须匹配。 */
export async function download(
  source: string,
  dest: string,
  expectedIntegrity?: string,
  opts: DownloadOptions = {},
): Promise<FetchResult> {
  let url: string;
  let expected = expectedIntegrity;

  const kind = resolveDownloadUrl(source).kind;
  if (kind === 'npm') {
    const tarball = await npmTarball(source);
    url = tarball.url;
    expected = expected ?? tarball.integrity;
  } else {
    url = resolveDownloadUrl(source).url;
  }

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;

  ensureProxy();
  // 一个 controller 管整个请求与读取：timer 到点就 abort，pipeline 也跟着断。
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  // createWriteStream 会立刻截断目标文件：从它开过之后就属于「已写出」，失败必须清掉。
  let wrote = false;
  try {
    const res = await undiciFetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      ...(opts.headers ? { headers: opts.headers } : {}),
    });
    if (!res.ok || !res.body) {
      const hint =
        res.status === 401 || res.status === 403
          ? `（鉴权失败${opts.authHint ? `：检查 ${opts.authHint} 是否有效` : '：该来源需要凭证'}）`
          : '';
      throw new FetchError(`下载失败 ${res.status}：${safeUrl(url)}${hint}`, 'http-status');
    }

    mkdirSync(dirname(dest), { recursive: true });
    const algorithm = expected?.startsWith('sha512-') ? 'sha512' : 'sha256';
    const hash = createHash(algorithm);
    let bytes = 0;

    // 按块累计：content-length 可能缺失或不可信，只有真正读进来的字节算数。
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        bytes += chunk.length;
        hash.update(chunk);
        if (bytes > maxBytes) {
          cb(new FetchError(`响应体超过上限 ${maxBytes} 字节：${safeUrl(url)}`, 'too-large'));
          return;
        }
        cb(null, chunk);
      },
    });

    const nodeStream = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
    wrote = true;
    await pipeline(nodeStream, limiter, createWriteStream(dest), { signal: controller.signal });

    const actual = `${algorithm}-${hash.digest('base64')}`;
    if (expected && expected !== actual) {
      throw new FetchError(
        `完整性校验失败：期望 ${expected}，实际 ${actual}（${source}）`,
        'integrity-mismatch',
      );
    }
    return { file: dest, bytes: statSync(dest).size, integrity: actual };
  } catch (err) {
    if (wrote) {
      // 清理不能盖掉原始错误：写盘失败时 dest 可能是目录或只读，rm 自己也会失败。
      try {
        rmSync(dest, { force: true });
      } catch {
        /* 忽略清理错误，抛下面那个 */
      }
    }
    if (err instanceof FetchError) throw err;
    if (timedOut) {
      throw new FetchError(`下载超时：超过 ${timeoutMs}ms 未完成（${safeUrl(url)}）`, 'network');
    }
    throw new FetchError(`下载失败：${(err as Error).message}（${safeUrl(url)}）`, 'network');
  } finally {
    clearTimeout(timer);
  }
}

export const __internals = { npmTarball };

/** 走代理的文本请求：索引、元数据这类小文件用，和 download 共用同一套代理设置。 */
export async function httpText(url: string, headers: Record<string, string> = {}): Promise<string> {
  ensureProxy();
  const res = await undiciFetch(url, { headers, redirect: 'follow' });
  if (!res.ok) throw new FetchError(`请求失败 ${res.status}：${safeUrl(url)}`, 'http-status');
  return res.text();
}

export async function httpJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  ensureProxy();
  const res = await undiciFetch(url, { headers, redirect: 'follow' });
  if (!res.ok) throw new FetchError(`请求失败 ${res.status}：${safeUrl(url)}`, 'http-status');
  return (await res.json()) as T;
}

export interface PypiSdist {
  url: string;
  filename: string;
  version: string;
  /** PyPI 记录的 sha256（hex），用来生成 integrity */
  sha256?: string;
}

interface PypiPayload {
  info?: { version?: string };
  urls?: {
    packagetype?: string;
    filename?: string;
    url?: string;
    yanked?: boolean;
    digests?: { sha256?: string };
  }[];
}

/**
 * 从 PyPI 的 JSON 元数据里挑源码包（sdist 的 .tar.gz）。
 * 只有 wheel 的包直接报错：wheel 是 zip，我们没有解包器，也不该把二进制当源码装。
 */
export function pickSdist(payload: PypiPayload): PypiSdist {
  const files = (payload.urls ?? []).filter((u) => u.url && u.filename && !u.yanked);
  const sdist = files.find(
    (u) => u.packagetype === 'sdist' && u.filename!.endsWith('.tar.gz'),
  );
  if (!sdist) {
    const wheelOnly = files.some((u) => u.packagetype === 'bdist_wheel');
    throw new FetchError(
      wheelOnly
        ? '这个包只发了 wheel（zip），没有 .tar.gz 源码包；PackHub 不装二进制，换别的来源或让作者补 sdist'
        : '这个版本没有可用的 .tar.gz 源码包',
      'not-found',
    );
  }
  return {
    url: sdist.url!,
    filename: sdist.filename!,
    version: payload.info?.version ?? '',
    ...(sdist.digests?.sha256 ? { sha256: sdist.digests.sha256 } : {}),
  };
}

/** `pypi:name@1.2.3` → 真正的 sdist 地址。pyPI 的 URL 带哈希，不能离线拼，只能查。 */
export async function resolvePypiSdist(spec: string): Promise<PypiSdist> {
  const body = spec.slice('pypi:'.length);
  const at = body.lastIndexOf('@');
  if (at <= 0) {
    throw new FetchError('pypi 来源必须 pin 到版本：pypi:name@1.2.3', 'unsupported-scheme');
  }
  const name = body.slice(0, at);
  const version = body.slice(at + 1);

  ensureProxy();
  let res: Response;
  try {
    res = (await undiciFetch(
      `https://pypi.org/pypi/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`,
      { headers: { accept: 'application/json' } },
    )) as unknown as Response;
  } catch (err) {
    throw new FetchError(`查 PyPI 元数据失败：${(err as Error).message}`, 'network');
  }
  if (!res.ok) {
    throw new FetchError(`PyPI 返回 ${res.status}：${name}@${version}`, 'not-found');
  }
  const payload = (await res.json()) as PypiPayload;
  return pickSdist(payload);
}
