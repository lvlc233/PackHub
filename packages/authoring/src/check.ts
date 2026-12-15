// check：materialize 到临时 v0 → 按 (宿主 × 目标) 真装 → L1 断言 → L2 读取依据 → 五档结论。

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { harnessIds, loadPack, planFor, type HarnessId, type Plan } from '@packhub/kernel';
import { installPack } from '@packhub/runtime';
import { materializeTemp } from './build.ts';
import type { AuthorIssue } from './errors.ts';
import type { PartKind } from './types.ts';

export type CheckStatus = '可安装' | '需启动' | '不完整' | '未验证' | '不可';
export type Target = '项目' | '独立环境';

export interface HostCheck {
  host: HarnessId;
  project?: TargetResult;
  home?: TargetResult;
}

export interface TargetResult {
  status: CheckStatus;
  /** 为什么不绿：人读的一行 */
  why: string;
  /** L1 断言失败的动作（status=不可 时） */
  failed?: string[];
}

export interface CheckOptions {
  dir: string;
  hosts?: HarnessId[];
  /** 严格门：这些 <host>:<target> 必须是「可安装」 */
  require?: string[];
  /** 远程来源取回并校验（默认不联网） */
  fetch?: boolean;
}

export interface CheckResult {
  ok: boolean;
  issues: AuthorIssue[];
  notices: string[];
  hosts: HostCheck[];
  /** materialize 出的 v0 目录（调试用，已清理时不存在） */
  v0Dir?: string;
}

type ReadStatus = 'auto' | 'relayed' | 'start' | 'notRead' | 'unknown';

const TARGETS: Target[] = ['项目', '独立环境'];

/** 04-read-evidence.md 的表，写成代码里的数据。 */
const READ_EVIDENCE: Record<string, Partial<Record<Target, Partial<Record<PartKind | 'instruction', ReadStatus>>>>> = {
  dsh: {
    项目: { instruction: 'auto', skill: 'notRead', doc: 'relayed', mcp: 'unknown', command: 'relayed', config: 'relayed' },
    独立环境: { instruction: 'auto', skill: 'auto', doc: 'relayed', mcp: 'start', command: 'relayed', config: 'relayed' },
  },
  'claude-code': {
    项目: { instruction: 'auto', skill: 'auto', doc: 'relayed', mcp: 'auto', command: 'relayed', config: 'relayed' },
    独立环境: { instruction: 'auto', skill: 'auto', doc: 'relayed', mcp: 'start', command: 'relayed', config: 'relayed' },
  },
  codex: {
    项目: { instruction: 'auto', skill: 'auto', doc: 'relayed', mcp: 'unknown', command: 'relayed', config: 'relayed' },
    独立环境: { instruction: 'auto', skill: 'auto', doc: 'relayed', mcp: 'unknown', command: 'relayed', config: 'relayed' },
  },
  opencode: {
    项目: { instruction: 'auto', skill: 'auto', doc: 'relayed', mcp: 'auto', command: 'relayed', config: 'relayed' },
    独立环境: { instruction: 'auto', skill: 'auto', doc: 'relayed', mcp: 'auto', command: 'relayed', config: 'relayed' },
  },
  workbody: {
    项目: { instruction: 'auto', skill: 'auto', doc: 'relayed', mcp: 'auto', command: 'relayed', config: 'relayed' },
    独立环境: { instruction: 'auto', skill: 'auto', doc: 'relayed', mcp: 'unknown', command: 'relayed', config: 'relayed' },
  },
  hermes: {
    独立环境: { instruction: 'auto', skill: 'auto', doc: 'relayed', mcp: 'auto', command: 'relayed', config: 'relayed' },
  },
  // 项目 / managed 都按工作区读：.agents/skills、.agents/mcp_config.json、AGENTS.md
  // 由 agy 从工作区根自动发现；managed home 的 pal run <home> 默认从实例根起。
  antigravity: {
    项目: { instruction: 'auto', skill: 'auto', doc: 'relayed', mcp: 'auto', command: 'relayed', config: 'relayed' },
    独立环境: { instruction: 'auto', skill: 'auto', doc: 'relayed', mcp: 'auto', command: 'relayed', config: 'relayed' },
  },
};

export async function checkPack(opts: CheckOptions): Promise<CheckResult> {
  const hosts = opts.hosts && opts.hosts.length > 0 ? opts.hosts : (harnessIds() as HarnessId[]);
  // 宿主名拼错不能变成「没有可检查的宿主」的假绿：先按注册表校验，未知宿主是输入错。
  const known = new Set<string>(harnessIds());
  const unknown = hosts.map(String).filter((host) => !known.has(host));
  if (unknown.length > 0) {
    return {
      ok: false,
      issues: [{
        code: 'usage',
        file: '',
        line: 1,
        field: 'host',
        message: `未知宿主：${unknown.join('、')}（可选 ${[...known].join(' / ')}）`,
        severity: 'error',
      }],
      notices: [],
      hosts: [],
    };
  }
  const { result, cleanup } = await materializeTemp({ dir: opts.dir, ...(opts.fetch ? { fetch: true } : {}) });
  try {
    if (!result.ok || !result.v0Dir) {
      return { ok: false, issues: result.issues, notices: result.notices, hosts: [] };
    }
    const ctx = loadPack(result.v0Dir);
    const kinds = usedKinds(ctx.manifest);
    const hostChecks: HostCheck[] = [];
    const failures: AuthorIssue[] = [];

    for (const host of hosts) {
      const row: HostCheck = { host };
      for (const target of TARGETS) {
        if (!READ_EVIDENCE[host]?.[target]) continue; // 该宿主没有这个目标
        const outcome = await checkOne(ctx, host, target, kinds, Boolean(opts.fetch));
        row[target === '项目' ? 'project' : 'home'] = outcome.result;
        for (const message of outcome.failed ?? []) {
          failures.push({ code: 'check', file: 'pack.yaml', line: 1, field: '', message: `${host} / ${target}：${message}`, severity: 'error' });
        }
      }
      hostChecks.push(row);
    }

    const strict = (opts.require ?? []).map((item) => {
      const [host, targetRaw] = item.split(':');
      const target: Target | undefined = targetRaw === 'home' || targetRaw === '独立环境' ? '独立环境' : targetRaw === 'project' || targetRaw === '项目' ? '项目' : undefined;
      if (!host || !target) {
        failures.push({ code: 'usage', file: '', line: 1, field: 'require', message: `--require 要写 <宿主>:<project|home>，现在是 ${item}`, severity: 'error' });
        return;
      }
      const got = hostChecks.find((h) => h.host === host)?.[target === '项目' ? 'project' : 'home'];
      if (!got) {
        failures.push({ code: 'usage', file: '', line: 1, field: 'require', message: `--require 指向不存在的宿主或目标：${item}`, severity: 'error' });
      } else if (got.status !== '可安装') {
        failures.push({ code: 'require', file: '', line: 1, field: 'require', message: `--require ${item} 不满足：${got.status}（${got.why}）`, severity: 'error' });
      }
    });
    void strict;

    const ok = failures.length === 0 && hostChecks.every((h) => h.project?.status !== '不可' && h.home?.status !== '不可');
    return { ok, issues: [...result.issues, ...failures], notices: result.notices, hosts: hostChecks, ...(result.v0Dir ? { v0Dir: result.v0Dir } : {}) };
  } finally {
    cleanup();
  }
}

function usedKinds(manifest: { resources: { type: string }[] }): (PartKind | 'instruction')[] {
  const kinds = new Set<PartKind | 'instruction'>();
  for (const resource of manifest.resources) {
    const kind: PartKind =
      resource.type === 'skill' ? 'skill'
        : resource.type === 'mcp' ? 'mcp'
          : resource.type === 'knowledge' || resource.type === 'prompt' || resource.type === 'book' ? 'doc'
            : resource.type === 'tool2' ? 'command'
              : 'config';
    kinds.add(kind);
  }
  kinds.add('instruction');
  return [...kinds];
}

async function checkOne(
  ctx: ReturnType<typeof loadPack>,
  host: HarnessId,
  target: Target,
  kinds: (PartKind | 'instruction')[],
  fetchRemote: boolean,
): Promise<{ result: TargetResult; failed?: string[] }> {
  const work = mkdtempSync(join(tmpdir(), 'packhub-check-'));
  const root = work;
  const home = target === '独立环境' ? join(work, 'home', host) : undefined;
  try {
    mkdirSync(root, { recursive: true });
    const scope = target === '项目' ? 'project' : 'home';
    const planned = planFor(ctx, {
      harness: host,
      scope,
      root,
      ...(home ? { home } : {}),
      platform: `${process.platform}-${process.arch}`,
    });
    if (!planned.plan) {
      return {
        result: { status: '不可', why: `出不了计划：${planned.issues.map((i) => i.message).join('；')}` },
				failed: planned.issues.map((i) => i.message),
      };
    }
    if (!fetchRemote && planned.plan.actions.some((action) => action.op === 'fetch' || action.op === 'unpack')) {
      return { result: { status: '未验证', why: '远程内容没有取回：加 --fetch 再检查（未取回时不解包、不安装）' } };
    }
    const installed = await installPack(ctx, planned.plan, {
      root,
      ...(home ? { home } : {}),
      packRoot: ctx.dir,
      allowExec: false,
    });
    const failedActions = installed.outcomes.filter((o) => o.status !== 'done' && o.status !== 'noop').map((o) => `${o.actionId} ${o.status}`);
    if (failedActions.length > 0) {
      return { result: { status: '不可', why: `安装动作失败：${failedActions.join('、')}` }, failed: failedActions };
    }
    const missing = assertL1(planned.plan, root, home);
    if (missing.length > 0) {
      return { result: { status: '不可', why: `装完缺东西：${missing.slice(0, 3).join('、')}${missing.length > 3 ? ` 等 ${missing.length} 处` : ''}` }, failed: missing };
    }
    return { result: verdict(host, target, kinds) };
  } catch (err) {
    return { result: { status: '不可', why: `装的时候出错：${(err as Error).message}` } };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** L1：按计划逐条看产物在不在（不判断宿主读不读）。 */
type RawAction = {
  op: string;
  to?: string;
  toBase?: 'root' | 'home' | 'absolute';
  dest?: string;
  destBase?: 'root' | 'home' | 'absolute';
  file?: string;
  blockId?: string;
  path?: string;
  paths?: { path: string; base?: 'root' | 'home' | 'absolute' }[];
};

/** L1：按计划逐条看产物在不在（不判断宿主读不读）。 */
function assertL1(plan: Plan, root: string, home: string | undefined): string[] {
  const missing: string[] = [];
  for (const action of plan.actions as unknown as RawAction[]) {
    if (action.op === 'exec' || action.op === 'state.dir' || action.op === 'delete') continue;
    if (action.op === 'register.mcp') {
      const files = action.paths ?? (action.path ? [{ path: action.path, base: action.toBase }] : []);
      for (const file of files) {
        const abs = resolvePath(file.path, file.base ?? 'root', root, home);
        if (!existsSync(abs)) missing.push(abs);
      }
      continue;
    }
    if (action.op === 'instruction') {
      const abs = resolvePath(action.file ?? '', action.toBase ?? 'root', root, home);
      if (!existsSync(abs)) {
        missing.push(abs);
        continue;
      }
      if (!readFileSync(abs, 'utf8').includes(`packhub:begin ${action.blockId ?? ''}`)) missing.push(`${abs} 缺指令块`);
      continue;
    }
    const raw = action.op === 'fetch' ? action.dest : action.to;
    if (!raw) continue;
    const base = (action.op === 'fetch' ? action.destBase : action.toBase) ?? 'root';
    const abs = resolvePath(raw, base, root, home);
    if (existsSync(abs)) continue;
    if (action.op === 'link.exec' && process.platform === 'win32' && existsSync(`${abs}.cmd`)) continue;
    missing.push(abs);
  }
  return missing;
}

function resolvePath(path: string, base: string, root: string, home: string | undefined): string {
  if (base === 'absolute') return path;
  if (base === 'home') {
    if (!home) throw new Error(`路径 ${path} 要 home 基准，但这次没有 home`);
    return join(home, path);
  }
  return join(root, path);
}

function verdict(host: HarnessId, target: Target, kinds: (PartKind | 'instruction')[]): TargetResult {
  const table = READ_EVIDENCE[host]?.[target] ?? {};
  const problems: { status: ReadStatus; kind: string }[] = [];
  for (const kind of kinds) {
    const status = table[kind];
    if (!status) continue;
    if (status === 'notRead' || status === 'unknown' || status === 'start') problems.push({ status, kind });
  }
  if (problems.some((p) => p.status === 'notRead')) {
    const list = problems.filter((p) => p.status === 'notRead').map((p) => kindName(p.kind));
    return { status: '不完整', why: `${host} 的${target === '项目' ? '项目' : '独立环境'}里不生效：${list.join('、')}` };
  }
  if (problems.some((p) => p.status === 'unknown')) {
    const list = problems.filter((p) => p.status === 'unknown').map((p) => kindName(p.kind));
    return { status: '未验证', why: `${list.join('、')}的落点是推断，没有代码依据` };
  }
  if (problems.some((p) => p.status === 'start')) {
    return { status: '需启动', why: '写入正确；宿主启动后才接入（dsh 的 MCP / claude 的 .mcp.json 要在安装根启动）' };
  }
  return { status: '可安装', why: '写入位置与读取依据都对上' };
}

function kindName(kind: string): string {
  return kind === 'skill' ? '技能' : kind === 'doc' ? '资料' : kind === 'mcp' ? 'MCP' : kind === 'command' ? '命令' : kind === 'config' ? '配置' : '指令';
}

export { READ_EVIDENCE, TARGETS };


