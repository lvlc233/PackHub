// 工作台的 npm CLI 来源识别。
//
// 这里只做两件事：把 npm:包名@版本解析成可编译的 command 部件；把 npm 的 bin 字段映射成命令入口。
// 不执行 npm install -g：PackHub 的 tool2 会把 npm 包解到包自己的 cache，并在 binDir 建入口，
// 避免全局副作用；需要用户显式授权的安装脚本不属于这条路径。

import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';

export interface NpmCliCommand {
  name: string;
  run: string;
  usage: string;
}

export interface NpmCliIssue {
  code: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface NpmCliProposal {
  kind: 'command';
  id: string;
  from: string;
  commands: NpmCliCommand[];
  summary: string;
  notes: string[];
}

export interface NpmCliMeta {
  name?: string;
  version?: string;
  bin?: string | Record<string, unknown>;
}

const NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;

/** authoring 要 pinned 版本；这里允许省略版本，再按 npm 元数据补成 pinned from。 */
export function parseNpmSpec(raw: string): { name: string; version?: string } | undefined {
  if (!raw.startsWith('npm:')) return undefined;
  const body = raw.slice(4).trim();
  if (!body) return undefined;
  const at = body.lastIndexOf('@');
  const name = at > 0 ? body.slice(0, at) : body;
  const version = at > 0 ? body.slice(at + 1) : undefined;
  if (!NAME_RE.test(name)) return undefined;
  if (version !== undefined && !/^\d[^\s@/]*$/.test(version)) return undefined;
  return { name, ...(version ? { version } : {}) };
}

function slug(value: string): string {
  const out = value
    .replace(/^@/, '')
    .replace(/\//g, '-')
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return out || 'cli';
}

function commandName(value: string, index: number): string {
  const out = slug(value || `cli-${index + 1}`);
  return /^[a-z]/.test(out) ? out : `cli-${out}`;
}

function error(code: string, message: string): NpmCliIssue {
  return { code, message, severity: 'error' };
}

/** 纯函数：给定 npm 元数据，算出 authoring 能直接编译的 command 部件提案。 */
export function npmCliProposal(raw: string, meta: NpmCliMeta): { proposal?: NpmCliProposal; issues: NpmCliIssue[] } {
  const parsed = parseNpmSpec(raw);
  if (!parsed) {
    return {
      issues: [error('npm-cli-source', 'CLI 来源要写成 npm:包名@版本，例如 npm:@larksuite/cli@1.0.101')],
    };
  }
  const version = String(meta.version ?? parsed.version ?? '').trim();
  if (!version || !/^\d[^\s@/]*$/.test(version)) {
    return { issues: [error('npm-cli-version', `没拿到明确的版本：${raw}（npm 包要固定到具体版本）`)] };
  }

  const bins: [string, string][] =
    typeof meta.bin === 'string'
      ? [[slug(parsed.name.split('/').pop() ?? parsed.name), meta.bin]]
      : meta.bin && typeof meta.bin === 'object'
        ? Object.entries(meta.bin).filter((entry): entry is [string, string] =>
            typeof entry[1] === 'string' && entry[1].trim() !== '',
          )
        : [];
  if (bins.length === 0) {
    return { issues: [error('npm-cli-bin', `${parsed.name}@${version} 没有 bin 字段，不能作为 CLI 安装`)] };
  }

  const commands = bins.map(([name, run], index) => {
    const cmd = commandName(name, index);
    return {
      name: cmd,
      run: run.trim(),
      usage: `${cmd} --version 验证安装；首次使用前按上游指南完成初始化与登录，再用状态命令检查`,
    };
  });
  const names = commands.map((c) => c.name).join('、');
  const from = `npm:${parsed.name}@${version}`;
  const notes = [
    `识别为 CLI：${names}`,
    `版本固定为 ${version}`,
    '命令落地在包自己的 bin 目录；首次运行按上游脚本准备平台二进制，需要网络',
  ];
  if (parsed.version && parsed.version !== version) {
    notes.push(`输入版本 ${parsed.version} 解析到 ${version}`);
  }
  return {
    proposal: {
      kind: 'command',
      id: slug(parsed.name),
      from,
      commands,
      summary: `npm 包 ${parsed.name}@${version} 的 CLI 命令（${names}）。安装只落地命令入口，不执行全局安装脚本。`,
      notes,
    },
    issues: [],
  };
}

/** 读 npm 元数据。只接受 execFileSync 的参数数组，不拼 shell。 */
function readMeta(raw: string): NpmCliMeta {
  const parsed = parseNpmSpec(raw);
  if (!parsed) return {};
  const target = parsed.version ? `${parsed.name}@${parsed.version}` : parsed.name;
  const args = ['view', target, 'version', 'bin', '--json'];
  const stdout =
    process.platform === 'win32'
      ? execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', join(dirname(process.execPath), 'npm.cmd'), ...args], {
          encoding: 'utf8',
          timeout: 60_000,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : execFileSync('npm', args, {
          encoding: 'utf8',
          timeout: 60_000,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
  const data = JSON.parse(String(stdout)) as NpmCliMeta | string;
  return typeof data === 'string' ? { version: data } : data;
}

/** 服务端入口：识别一个 npm: 来源，拿不到元数据时给出可读错误，不写盘。 */
export async function inspectNpmCli(raw: string): Promise<{ proposal?: NpmCliProposal; issues: NpmCliIssue[] }> {
  const parsed = parseNpmSpec(raw);
  if (!parsed) return npmCliProposal(raw, {});
  try {
    return npmCliProposal(raw, readMeta(raw));
  } catch (err) {
    const detail = String((err as Error)?.message ?? err).trim().split(/\r?\n/).slice(-1)[0] ?? '';
    return {
      issues: [error('npm-cli-meta', `读不到 npm 元数据：${parsed.name}${detail ? `（${detail}）` : ''}`)],
    };
  }
}
