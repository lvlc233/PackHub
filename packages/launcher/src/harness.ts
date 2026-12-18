import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { extname, join, sep } from 'node:path';
import {
  defaultInterfaceFor,
  harness,
  interfaceTraits,
  interfacesFor,
  type AppCandidate,
  type InterfaceOwnership,
  type InterfaceSurface,
  type LaunchKind,
} from '@packhub/kernel';
import { resolveApp } from './apps.ts';
import { instanceKinds, isInstanceKind, requireAdapter, type HarnessAdapter, type InstanceKind } from './layout.ts';
import { PalError, isPalError } from './errors.ts';
import { whichSync } from './platform.ts';

export { whichSync };

/** 桌面 app 模式的入口探测结果（不启动）：找到就带路径与发现来源，找不到给原因与试过的候选。 */
export interface DesktopAppProbe {
  /** app 模式 id */
  mode: string;
  ok: boolean;
  path?: string;
  source?: string;
  reason?: string;
  tried?: AppCandidate[];
}

/** 宿主在桌面端（图形界面）能呈现的界面与入口事实：宿主页与 `pal hosts --json` 共用。 */
export interface HarnessDesktop {
  /** 桌面端的默认界面 id（默认界面桌面能呈现且可用就它，否则第一条能呈现的；没有 = null） */
  defaultMode: string | null;
  modes: {
    id: string;
    label: string;
    kind: LaunchKind;
    surface: InterfaceSurface;
    ownership: InterfaceOwnership;
  }[];
  apps: DesktopAppProbe[];
}

/** 宿主发现结果：装了没有、在哪、什么版本、能不能由 PAL 起。dir 是项目目录形态，不是宿主。 */
export interface HarnessInfo {
  id: InstanceKind;
  label: string;
  /** project：项目目录，不是可执行宿主 */
  kind: 'project' | 'host';
  homeDir?: string;
  homeEnv?: string;
  executable?: string;
  available: boolean;
  commandPath?: string;
  version?: string;
  startable: boolean;
  /** 不可启动时的能力说明 */
  reason?: string;
  /** 探测失败时的原因（不等于不可用，可能是超时） */
  probeError?: string;
  /** 桌面端能力与桌面 app 入口探测（只读）：宿主页、`pal hosts --json` 用 */
  desktop?: HarnessDesktop;
}

export interface DiscoverOptions {
  /** 只查 PATH 不跑 --version，避免测试/CI 卡在慢启动上 */
  probeVersion?: boolean;
  timeoutMs?: number;
}

/** 宿主在桌面端的模式与 app 入口探测：只读 fs / env，不启动任何东西。 */
function desktopProbe(id: InstanceKind, adapter: HarnessAdapter): HarnessDesktop | undefined {
  if (id === 'dir' || adapter.modes.length === 0) return undefined;
  const spec = harness(id);
  const defaultMode = spec ? (defaultInterfaceFor(spec, 'desktop')?.id ?? null) : null;
  // 只列桌面端能呈现的界面（kernel 的客户端能力矩阵说了算，不在宿主页二次过滤）
  const modes = interfacesFor(adapter, 'desktop').map((mode) => ({
    id: mode.id,
    label: mode.label,
    kind: mode.kind,
    ...interfaceTraits(mode),
  }));
  const apps: DesktopAppProbe[] = [];
  for (const mode of adapter.modes) {
    if (mode.kind !== 'app' || !mode.app) continue;
    try {
      const resolved = resolveApp(mode.app, { label: mode.label });
      apps.push({ mode: mode.id, ok: true, path: resolved.path, source: resolved.source });
    } catch (err) {
      const tried = isPalError(err) ? ((err.details?.candidates as AppCandidate[] | undefined) ?? []) : [];
      apps.push({
        mode: mode.id,
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
        tried,
      });
    }
  }
  return { defaultMode, modes, apps };
}

/** cmd.exe 垫片：带空格/符号的参数包起来，整条命令再包一层引号（/s 会剥掉外层）。 */
function cmdQuote(token: string): string {
  if (!/[\s"&|<>^]/.test(token)) return token;
  return `"${token.replace(/"/g, '\\"')}"`;
}

/** 跑 `--version`：Windows 的 .cmd/.bat 垫片必须过 cmd，.ps1 走 PowerShell。 */
function runVersion(commandPath: string, args: string[], timeoutMs: number): string | undefined {
  const ext = process.platform === 'win32' ? extname(commandPath).toLowerCase() : '';
  let file = commandPath;
  let argv = args;
  let verbatim = false;
  if (ext === '.cmd' || ext === '.bat') {
    file = process.env.ComSpec ?? 'cmd.exe';
    const inner = [cmdQuote(commandPath), ...args.map(cmdQuote)].join(' ');
    argv = ['/d', '/s', '/c', `"${inner}"`];
    verbatim = true;
  } else if (ext === '.ps1') {
    file = process.env.PAL_POWERSHELL ?? 'powershell.exe';
    argv = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', commandPath, ...args];
  }
  const res = spawnSync(file, argv, {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    windowsVerbatimArguments: verbatim,
  });
  const text = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
  if (res.error || res.status !== 0) return undefined;
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return line;
}

const cache = new Map<string, HarnessInfo>();

export function resetHarnessCache(): void {
  cache.clear();
}

/** 环境变量覆盖：PAL_DSH_BIN / PAL_CLAUDE_BIN / PAL_CODEX_BIN 里可以写命令名或绝对路径。 */
function binaryOverride(id: InstanceKind): string | undefined {
  const key = `PAL_${id.toUpperCase().replace(/-/g, '_')}_BIN`;
  return process.env[key]?.trim() || undefined;
}

/**
 * GUI 启动的 PAL 进程读不到用户级环境变量（PAL_<HARNESS>_BIN 常常是空的），
 * 而某些宿主装在不进 PATH 的用户目录里。这里给出这些宿主的常见安装位置，
 * 作为「环境变量 > PATH」之后的最后一档；命中的是真实绝对路径，交回 whichSync 验证。
 */
const KNOWN_BINARY_PATHS: Partial<Record<InstanceKind, string[]>> = {
  antigravity: [
    join(process.env.LOCALAPPDATA ?? '', 'agy', 'bin', 'agy.exe'),
    join(process.env.LOCALAPPDATA ?? '', 'Antigravity', 'bin', 'agy.exe'),
  ],
};

export function harnessBinary(id: InstanceKind): string | undefined {
  const override = binaryOverride(id);
  if (override) return override;
  const declared = requireAdapter(id).executable;
  // PATH 命中优先，保持原有行为；找不到再看该宿主的常见安装位置。
  if (declared && whichSync(declared)) return declared;
  for (const candidate of KNOWN_BINARY_PATHS[id] ?? []) {
    if (candidate && whichSync(candidate)) return candidate;
  }
  return declared;
}

/** 发现一个宿主：可执行文件、版本、是否可启动。 */
export function discoverHarness(id: InstanceKind, opts: DiscoverOptions = {}): HarnessInfo {
  const adapter = requireAdapter(id);
  const binary = harnessBinary(id);
  const cacheKey = `${id}|${binary ?? ''}|${opts.probeVersion === false ? 'noprobe' : 'probe'}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  // 本次进程已经探测过版本：跳过探测的调用也复用那份结果，调用方拿到的版本不会忽有忽无
  if (opts.probeVersion === false) {
    const probed = cache.get(`${id}|${binary ?? ''}|probe`);
    if (probed?.version) {
      cache.set(cacheKey, probed);
      return probed;
    }
  }

  const desktopInfo = desktopProbe(id, adapter);
  const base: HarnessInfo = {
    id,
    label: adapter.label,
    kind: adapter.modes.length ? 'host' : 'project',
    ...(adapter.homeDir ? { homeDir: adapter.homeDir } : {}),
    ...(adapter.homeEnv ? { homeEnv: adapter.homeEnv } : {}),
    ...(binary ? { executable: binary } : {}),
    available: false,
    startable: adapter.modes.length > 0,
    ...(!adapter.modes.length && adapter.noStartReason ? { reason: adapter.noStartReason } : {}),
    ...(desktopInfo ? { desktop: desktopInfo } : {}),
  };

  if (!binary) {
    cache.set(cacheKey, base);
    return base;
  }

  const commandPath = whichSync(binary);
  if (!commandPath) {
    cache.set(cacheKey, base);
    return base;
  }

  const info: HarnessInfo = { ...base, available: true, commandPath };
  if (opts.probeVersion !== false && adapter.versionArgs) {
    const version = runVersion(commandPath, adapter.versionArgs, opts.timeoutMs ?? 6_000);
    if (version) info.version = version.replace(/^v/i, '').slice(0, 80);
    else info.probeError = `${binary} ${adapter.versionArgs.join(' ')} 没有返回版本`;
  }
  cache.set(cacheKey, info);
  return info;
}

export function discoverAll(opts: DiscoverOptions = {}): HarnessInfo[] {
  return instanceKinds().map((id) => discoverHarness(id, opts));
}

/** 解析并校验实例形态（dir | 宿主名）；不认识的名字给可选值。 */
export function requireHarness(value: string): InstanceKind {
  const kind = value.trim() || 'dir';
  if (!isInstanceKind(kind)) {
    throw new PalError('unknown-harness', `没有这个实例形态：${kind}`, {
      hint: `可选：${instanceKinds().join(' / ')}（dir 是项目目录实例，其余是宿主）`,
      details: { harness: kind, choices: instanceKinds() },
    });
  }
  return kind;
}

/** 启动前确认宿主真的存在；找不到时给出装法而不是让 spawn 抛 ENOENT。 */
export function requireHarnessBinary(id: InstanceKind): HarnessInfo {
  const info = discoverHarness(id);
  if (!info.startable) {
    throw new PalError('not-startable', `${requireAdapter(id).label} 没有可启动的模式`, {
      hint: info.reason,
    });
  }
  if (!info.available) {
    throw new PalError('harness-missing', `找不到 ${info.executable ?? id} 命令`, {
      hint:
        id === 'dsh'
          ? '装 dsh（npm i -g deepseek-harness）或用 PAL_DSH_BIN 指定路径；也可以先跑 pal health --hosts 看探测结果。'
          : `装 ${info.executable ?? id} 或用 PAL_${id.toUpperCase().replace(/-/g, '_')}_BIN 指定路径。`,
    });
  }
  return info;
}

/** 诊断用：宿主目录是否存在（不创建）。 */
export function harnessHomeExists(root: string, id: InstanceKind): boolean {
  const adapter = requireAdapter(id);
  if (!adapter.homeDir) return false;
  return existsSync(join(root, adapter.homeDir + sep));
}
