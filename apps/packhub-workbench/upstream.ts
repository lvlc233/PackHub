// 检查与更新上游资源：origin 固定到完整 GitHub commit / npm 版本。
// 网络访问通过 deps.json 注入，测试用假数据；默认走 runtime 的 httpJson（带代理）。

import { httpJson } from '@packhub/runtime';

export interface OriginSpec {
  id: string;
  origin: string;
}

export interface UpstreamStatus {
  id: string;
  origin: string;
  pinned: string;
  latest: string;
  outdated: boolean;
  /** 上游查不到 / 网络失败时不阻塞其它项 */
  error?: string;
}

export interface UpstreamDeps {
  json?: (url: string, headers?: Record<string, string>) => Promise<unknown>;
  /** GitHub token，可选；有它可提高速率限制 */
  token?: string;
}

const NPM_ORIGIN = /^npm:(@?[^\s@]+)@(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/;

export function originAtCommit(origin: string, commit: string): string | undefined {
  const spec = parseOrigin(origin);
  if (!spec || spec.kind !== 'github' || !/^[0-9a-f]{40}$/.test(commit)) return undefined;
  const branch = githubDefaultBranch(origin)?.branch;
  return `github:${spec.target}@${commit}${branch && branch !== 'main' ? `|branch=${branch}` : ''}`;
}

export function githubOriginParts(origin: string): { owner: string; repo: string; subpath?: string; pin: string } | undefined {
  const parsed = parseOrigin(origin);
  if (!parsed || parsed.kind !== 'github') return undefined;
  const segments = parsed.target.split('/');
  const [owner, repo, ...path] = segments;
  if (!owner || !repo) return undefined;
  return { owner, repo, ...(path.length ? { subpath: path.join('/') } : {}), pin: parsed.pin };
}

export function githubDefaultBranch(origin: string): { owner: string; repo: string; branch: string } | undefined {
  const spec = parseOrigin(origin);
  if (!spec || spec.kind !== 'github') return undefined;
  const [owner, repo] = spec.target.split('/');
  if (!owner || !repo) return undefined;
  const match = /^github:[^\s@]+@[0-9a-f]{7,40}\|branch=([^\s|]+)$/.exec(origin);
  return { owner, repo, branch: match?.[1] ?? 'main' };
}

/** 从 origin 解析出可查的上游：github owner/repo[/subpath] + commit，或 npm 包名 + 版本。 */
export function parseOrigin(origin: string): { kind: 'github'; target: string; pin: string } | { kind: 'npm'; target: string; pin: string } | undefined {
  const gh = /^github:([^\s@]+)@([0-9a-f]{7,40})(?:\|branch=[^\s|]+)?$/.exec(origin);
  if (gh) return { kind: 'github', target: gh[1]!, pin: gh[2]! };
  const npm = NPM_ORIGIN.exec(origin);
  if (npm) return { kind: 'npm', target: npm[1]!, pin: npm[2]! };
  return undefined;
}

async function latestGithubCommit(
  origin: string,
  target: string,
  json: (url: string, headers?: Record<string, string>) => Promise<unknown>,
  token?: string,
): Promise<string> {
  const [owner, repo] = target.split('/');
  if (!owner || !repo) throw new Error(`origin 的 github 目标不完整：${target}`);
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const branch = githubDefaultBranch(origin)?.branch ?? 'main';
  const raw = await json(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(branch)}`,
    headers,
  );
  const data = (raw ?? {}) as { sha?: string; commit?: { sha?: string } };
  const sha = String(data.sha ?? data.commit?.sha ?? '').trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`查不到 ${owner}/${repo} 的最新 commit`);
  return sha;
}

async function latestNpmVersion(
  name: string,
  json: (url: string, headers?: Record<string, string>) => Promise<unknown>,
): Promise<string> {
  const encoded = name.startsWith('@') ? `${encodeURIComponent(name.slice(0, name.indexOf('/')))}%2f${encodeURIComponent(name.slice(name.indexOf('/') + 1))}` : encodeURIComponent(name);
  const raw = await json(`https://registry.npmjs.org/${encoded}/latest`);
  const data = (raw ?? {}) as { version?: string };
  const version = String(data.version ?? '').trim();
  if (!/^\d+\.\d+\.\d+/.test(version)) throw new Error(`查不到 ${name} 的最新版本`);
  return version;
}

/** 逐项检查；单项失败记录 error 继续，不让一个坏来源拖垮整批。 */
export async function checkUpstream(origins: OriginSpec[], deps: UpstreamDeps = {}): Promise<UpstreamStatus[]> {
  const json = deps.json ?? httpJson;
  const out: UpstreamStatus[] = [];
  for (const item of origins) {
    const spec = parseOrigin(item.origin);
    if (!spec) {
      out.push({ id: item.id, origin: item.origin, pinned: '', latest: '', outdated: false, error: 'origin 格式不支持检查' });
      continue;
    }
    try {
      const latest = spec.kind === 'github'
        ? await latestGithubCommit(item.origin, spec.target.split('/').slice(0, 2).join('/'), json, deps.token)
        : await latestNpmVersion(spec.target, json);
      const normalizedPin = spec.pin.length >= 7 ? spec.pin.slice(0, 7) : spec.pin;
      const normalizedLatest = latest.slice(0, 7);
      out.push({
        id: item.id,
        origin: item.origin,
        pinned: spec.pin,
        latest,
        // github 允许 origin 只锁前 7 位，比的时候也按 7 位；npm 比完整版本。
        outdated: spec.kind === 'github' ? normalizedPin !== normalizedLatest : spec.pin !== latest,
      });
    } catch (err) {
      out.push({ id: item.id, origin: item.origin, pinned: spec.pin, latest: '', outdated: false, error: (err as Error).message });
    }
  }
  return out;
}
