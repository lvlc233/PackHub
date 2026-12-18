import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  instanceLock,
  readBaseline,
  requireInstance,
  scanInstances,
  type Baseline,
  type InstanceRecord,
} from './index.ts';
import { statusLabel } from './catalog.ts';
import { loadState, mcpFileHasEntry } from '@packhub/runtime';
import { DSH_MCP_ENTRY_PREFIX, dshProfilePatches } from '@packhub/kernel';
import { isDelegatedLaunch } from './launchModes.ts';
import { isPidAlive } from './process.ts';
import { isPortListening, portOwner } from './port.ts';
import { readMcpServers, DSH_PATCH_FILE } from './mcp.ts';

export type CheckStatus = 'ok' | 'warn' | 'fail';

export interface HealthCheck {
  name: string;
  status: CheckStatus;
  detail: string;
}

export interface BaselineDrift {
  checked: number;
  missing: string[];
  changed: string[];
  added: string[];
}

export interface InstanceHealth {
  id: string;
  name: string;
  status: InstanceRecord['status'];
  ok: boolean;
  checks: HealthCheck[];
  drift?: BaselineDrift;
  /**
   * MCP 接线。attached dsh 额外带 `scope`（记录里的 profile，缺省 `all`）与
   * `outOfScope`（当前磁盘上存在、但不在 scope 里的 profile；不是漂移，省略 = 没有）。
   */
  mcp?: { servers: number; wired: boolean; file?: string; files?: string[]; scope?: string; outOfScope?: string[] };
  /** attached dsh：记录里的 MCP 条目在 profile patch 里不见了（`<相对 home 的路径>:<条目 id>`） */
  mcpMissing?: string[];
}

export interface HealthOptions {
  /** 当前 node 版本；默认 process.version。测试可注入，PAL 只报告不切换 */
  runtime?: string;
}

function hashOf(file: string): string | undefined {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return undefined;
  }
}

/** 基线漂移：Pack 装过的东西还在不在、有没有被本地改过。 */
export function baselineDrift(record: InstanceRecord): BaselineDrift | undefined {
  const baseline = readBaseline(record.root);
  if (!baseline) return undefined;
  return driftFrom(record, baseline);
}

function driftFrom(record: InstanceRecord, baseline: Baseline): BaselineDrift {
  const missing: string[] = [];
  const changed: string[] = [];
  for (const file of baseline.files) {
    const abs = resolve(record.root, file.path);
    if (!existsSync(abs)) {
      missing.push(file.path);
      continue;
    }
    const hash = hashOf(abs);
    if (hash && hash !== file.sha256) changed.push(file.path);
  }
  return { checked: baseline.files.length, missing, changed, added: [] };
}

/**
 * A11：运行时版本只做可见/可追踪。分发自带 node，PAL 不能切换，
 * 所以基线里的版本与当前不一致时只提醒，不阻断。
 */
export function runtimeCheck(baselineRuntime: string | undefined, current: string): HealthCheck {
  if (!baselineRuntime) {
    // 老基线没记版本：不能拿它当漂移，也不要每次体检都报一条 warn
    return { name: 'runtime', status: 'ok', detail: `老基线没记 node 版本，跳过对比（当前 ${current}）` };
  }
  if (baselineRuntime === current) {
    return { name: 'runtime', status: 'ok', detail: `运行时没换：node ${current}` };
  }
  return {
    name: 'runtime',
    status: 'warn',
    detail: `运行时换过：baseline ${baselineRuntime} / 当前 ${current}`,
  };
}

/** dsh attached 的 patch 文件名：`<home>/profiles/<profile>/cordis.patch.yml`。 */
const PROFILE_PATCH_SUFFIX = 'cordis.patch.yml';

interface DshMcpReport {
  /** 计划里登记过的 MCP 条目数（去重后） */
  servers: number;
  /** 查过的 patch 文件（绝对路径） */
  files: string[];
  /** 缺的条目：`<相对 home 的路径>:<条目 id>` */
  missing: string[];
  /** 当前磁盘上有、但不在记录 scope 里的 profile 名（没记 profile 时为空） */
  outOfScope: string[];
}

/** `profiles/<名字>/cordis.patch.yml` → `<名字>`；形状不是预期的跳过。 */
function profileNameOf(rel: string): string | undefined {
  const parts = rel.split('/');
  return parts.length === 3 && parts[0] === 'profiles' ? parts[1] : undefined;
}

/**
 * attached dsh 的 MCP 检查：安装期把条目写进 profile 的 `cordis.patch.yml`，不是启动时生成的
 * `--patch` 层。读回这些文件，按 state 计划里的期望条目查在不在：
 *
 * - 记录里有 `profile`：只查 `<home>/profiles/<profile>/cordis.patch.yml`（安装也只写了它）；
 *   当前磁盘上的其它 profile 不报缺条目（那不是在 scope 内装过的东西），只列进 `outOfScope`。
 * - 没写（= all）：查**当前磁盘上的所有** profile patch（`dshProfilePatches`），而不只是 state
 *   里那次安装写过的——安装后新建的 profile 没有条目，这里要能报出来。all 的 scope 覆盖一切，
 *   `outOfScope` 恒为空。
 *
 * 期望条目按「文件 → 条目 id」分配（计划里的 `paths`）；新 profile 没有安装记录，按 state 计划里
 * 全部 `pal-mcp-*` 条目要求它（多 Pack 时每一条都该在有这个 profile 的地方出现）。
 */
function dshAttachedMcp(record: InstanceRecord): DshMcpReport {
  const state = loadState(record.root);
  const layout = {
    configPath: [] as string[],
    format: 'yaml' as const,
    list: { field: 'insert', ownerPrefix: DSH_MCP_ENTRY_PREFIX },
  };
  const expected = new Map<string, Set<string>>();
  for (const pack of Object.values(state.packs)) {
    for (const action of pack.plan?.actions ?? []) {
      if (action.op !== 'register.mcp') continue;
      const key = action.entryId ?? action.resource;
      if (!key) continue;
      const targets = action.paths ?? [{ path: action.path ?? '' }];
      for (const target of targets) {
        if (!target.path.endsWith(PROFILE_PATCH_SUFFIX)) continue;
        const set = expected.get(target.path) ?? new Set<string>();
        set.add(key);
        expected.set(target.path, set);
      }
    }
  }
  const home = record.home ?? record.root;
  const allKeys = new Set([...expected.values()].flatMap((set) => [...set]));
  // 当前有哪些 profile 问宿主的枚举（与 plan 期写哪些文件同一份判据），不是只看 state。
  // 有 profile 记录时也要枚举：scope 外的 profile 虽然不查条目，但要能报「未安装」。
  const current = dshProfilePatches(home);
  const scope = record.profile;
  const rels = scope
    ? [`profiles/${scope}/${PROFILE_PATCH_SUFFIX}`]
    : [...new Set([...expected.keys(), ...current])].sort();
  const missing: string[] = [];
  const files: string[] = [];
  for (const rel of rels) {
    const abs = join(home, rel);
    files.push(abs);
    // 有安装记录的文件只按计划落到它的条目查；新 profile 按 state 里的全部条目查
    const keys = expected.get(rel) ?? allKeys;
    if (keys.size === 0) continue;
    const text = existsSync(abs) ? readFileSync(abs, 'utf8') : undefined;
    for (const key of keys) {
      if (text !== undefined && mcpFileHasEntry(text, layout, key)) continue;
      missing.push(`${rel}:${key}`);
    }
  }
  const outOfScope = scope
    ? [...new Set(current.map(profileNameOf).filter((name): name is string => name !== undefined))]
        .filter((name) => name !== scope)
        .sort()
    : [];
  return { servers: allKeys.size, files, missing, outOfScope };
}

/**
 * status 检查：记录自己的状态就是一条体检结论，不能对 failed / broken 打 ✓。
 * failed / broken → fail：detail 优先用 `lastError.message`，其次 `lastExit` 的退出码与时间；
 * installing → warn（安装没跑完，不是故障）；其余状态 ok；未知字符串按原样报，不猜。
 */
export function statusCheck(record: InstanceRecord): HealthCheck {
  const label = statusLabel(record.status);
  if (record.status === 'failed' || record.status === 'broken') {
    const message = record.lastError?.message;
    if (message) return { name: 'status', status: 'fail', detail: `${label}：${message}` };
    const exit = record.lastExit;
    if (exit) {
      const code = exit.code === null ? (exit.signal ? `信号 ${exit.signal}` : '未知') : String(exit.code);
      const at = exit.at ? `（${exit.at}）` : '';
      return { name: 'status', status: 'fail', detail: `${label}：上次退出码 ${code}${at}` };
    }
    return {
      name: 'status',
      status: 'fail',
      detail: `${label}：记录里没有 lastError / lastExit，看 pal logs ${record.name}`,
    };
  }
  if (record.status === 'installing') {
    return { name: 'status', status: 'warn', detail: `${label}：安装未完成，等安装跑完或重跑 pal install` };
  }
  const known = label !== record.status;
  return {
    name: 'status',
    status: 'ok',
    detail: known ? `记录状态 ${label}（${record.status}）` : `记录状态 ${record.status}`,
  };
}

/** 一个实例的健康检查：进程、端口、home、基线、MCP 接线。只读，不改状态。 */
export async function checkInstance(
  nameOrId: string,
  options: HealthOptions = {},
): Promise<InstanceHealth> {
  // 体检是只读命令：不因为实例根里有坏记录就把它们挪进 .quarantine
  const record = requireInstance(nameOrId, { quarantine: false });
  const checks: HealthCheck[] = [];

  const others = scanInstances().broken.filter((bad) => bad.dir === record.root);
  checks.push({
    name: 'record',
    status: others.length > 0 ? 'fail' : 'ok',
    detail: others.length > 0 ? (others[0]!.reason ?? 'instance.json 读不了') : 'instance.json 可读',
  });

  checks.push(statusCheck(record));

  const lock = instanceLock(record.root);
  const lockBusy = Boolean(lock && lock.pid !== process.pid && isPidAlive(lock.pid));
  checks.push({
    name: 'lock',
    status: lockBusy ? 'warn' : 'ok',
    detail: lockBusy ? `另一个 PAL 进程正在操作（${lock!.op}，pid ${lock!.pid}）` : '没有并发写',
  });

  if (isDelegatedLaunch(record)) {
    // 窗口 / app 界面归应用自己管（单实例、再次呈现只是唤起）：启动 pid 退场不算失败
    checks.push({
      name: 'process',
      status: 'ok',
      detail: `窗口界面（${record.launchMode}）由应用自己管理：PAL 只提交呈现，不按启动 pid 判存活`,
    });
  } else if (record.pid) {
    const alive = isPidAlive(record.pid);
    const who = record.spawnPid !== undefined ? `pid ${record.pid}（spawnPid）` : `pid ${record.pid}`;
    checks.push({
      name: 'process',
      status: alive ? 'ok' : 'fail',
      detail: alive ? `${who} 在` : `${who} 已经不在了`,
    });
  } else {
    checks.push({
      name: 'process',
      status: record.status === 'running' ? 'fail' : 'ok',
      detail: record.status === 'running' ? '记录说在跑，但没有 pid' : '没有托管进程',
    });
  }

  if (record.port) {
    const listening = await isPortListening(record.port);
    checks.push({
      name: 'port',
      status: listening ? 'ok' : record.status === 'running' ? 'fail' : 'warn',
      detail: listening ? `端口 ${record.port} 有人听` : `端口 ${record.port} 没有响应`,
    });
  }

  // B12：listenPid 只是证据。端口主人换了就提醒（不阻断），说明记录里的监听者已经不是它
  if (record.listenPid !== undefined && record.port !== undefined) {
    const owner = portOwner(record.port)?.pid;
    const changed = owner !== undefined && owner !== record.listenPid;
    checks.push({
      name: 'listen-pid',
      status: changed ? 'warn' : 'ok',
      detail: changed
        ? `端口 ${record.port} 的主人换了：记录是 listenPid ${record.listenPid}，现在是 ${owner}`
        : `端口 ${record.port} 的主人仍是 listenPid ${record.listenPid}`,
    });
  }

  if (record.home) {
    checks.push({
      name: 'home',
      status: existsSync(record.home) ? 'ok' : 'fail',
      detail: existsSync(record.home) ? `home 在：${record.home}` : `home 不存在：${record.home}`,
    });
  }

  const baseline = readBaseline(record.root);
  const drift = baseline ? driftFrom(record, baseline) : undefined;
  if (drift) {
    const problems = drift.missing.length + drift.changed.length;
    checks.push({
      name: 'baseline',
      status: problems > 0 ? 'warn' : 'ok',
      detail:
        problems > 0
          ? `${drift.checked} 个文件里缺 ${drift.missing.length}、改过 ${drift.changed.length}`
          : `${drift.checked} 个文件与基线一致`,
    });
  } else {
    checks.push({ name: 'baseline', status: 'warn', detail: '没有 baseline.json（老实例）；重新建一次才有基线' });
  }

  // A11：运行时版本可见/可追踪。换过只提醒，不阻断（PAL 不能切换 node）
  checks.push(runtimeCheck(baseline?.runtime, options.runtime ?? process.version));

  let mcp: InstanceHealth['mcp'];
  let mcpMissing: string[] | undefined;
  // attached 的 dsh home 没有「启动时生成的 --patch 层」：MCP 在安装期就写进了各 profile 的
  // cordis.patch.yml（记录里有 --profile 时只写那一个）。这里按 state 里的计划读回 patch，
  // 缺条目就报出来——与 pal verify 的配置漂移看同一份事实，但 health 不用先跑 verify。
  // scope 外、但当前存在的 profile 什么都不缺：它们只是「还没装」，进 outOfScope，不进 mcpMissing。
  if (record.harness === 'dsh' && record.attached === true) {
    try {
      const report = dshAttachedMcp(record);
      const where = record.profile ? `profile ${record.profile}` : `${report.files.length} 个 profile`;
      mcp = {
        servers: report.servers,
        wired: report.missing.length === 0,
        scope: record.profile ?? 'all',
        ...(report.outOfScope.length > 0 ? { outOfScope: report.outOfScope } : {}),
        ...(report.files.length === 1 ? { file: report.files[0]! } : {}),
        ...(report.files.length > 1 ? { files: report.files } : {}),
      };
      if (report.missing.length > 0) mcpMissing = report.missing;
      checks.push({
        name: 'mcp',
        status: report.missing.length > 0 ? 'warn' : 'ok',
        detail:
          report.servers === 0
            ? 'state 里没有 MCP 条目记录（这个 Pack 没有 MCP 服务器）'
            : report.missing.length > 0
              ? `${report.servers} 个 MCP 条目里缺 ${report.missing.length} 个（${where}）：${report.missing.join('、')}`
              : `${report.servers} 个 MCP 条目都在（${where}）`,
      });
    } catch (err) {
      // state 损坏 / 文件读不了：体检给一条 warn，不把整次健康检查打崩
      checks.push({
        name: 'mcp',
        status: 'warn',
        detail: `读不了安装记录，MCP 条目没核对：${(err as Error).message}`,
      });
    }
  } else if (record.harness === 'dsh') {
    const servers = readMcpServers(record.root);
    const file = record.home ? join(record.home, DSH_PATCH_FILE) : undefined;
    const wired = Boolean(file && existsSync(file));
    mcp = { servers: servers.length, wired, ...(file ? { file } : {}) };
    checks.push({
      name: 'mcp',
      status: servers.length === 0 ? 'ok' : wired ? 'ok' : 'warn',
      detail:
        servers.length === 0
          ? '这个 Pack 没有声明 MCP 服务器'
          : wired
            ? `${servers.length} 个 MCP 服务器已写进 --patch 层`
            : `${servers.length} 个 MCP 服务器还没接线（启动时生成）`,
    });
  }

  const ok = checks.every((check) => check.status !== 'fail');
  return {
    id: record.id,
    name: record.name,
    status: record.status,
    ok,
    checks,
    ...(drift ? { drift } : {}),
    ...(mcp ? { mcp } : {}),
    ...(mcpMissing ? { mcpMissing } : {}),
  };
}

export async function checkAll(options: HealthOptions = {}): Promise<InstanceHealth[]> {
  const { records } = scanInstances();
  return Promise.all(records.map((record) => checkInstance(record.id, options)));
}
