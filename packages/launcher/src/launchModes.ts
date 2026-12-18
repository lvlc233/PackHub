// 呈现界面（LaunchMode）的解析：这是「实例在某个客户端上怎么被呈现」的唯一权威。
//
// 客户端（cli / desktop）只说自己的类型；能呈现哪些界面由 kernel 的
// `servesClient` / `interfacesFor` / `defaultInterfaceFor` 按界面固有类型回答。
// 这里负责结合当前 home 的 available 与调用方的显式选择，选出唯一一条界面，
// 把用法错翻译成退出 2 的 invalid-input。执行路径（core / 前台 / app）由命令层按 kind 分派。
import {
  defaultInterfaceFor,
  interfaceTraits,
  interfacesFor,
  servesClient,
  type InterfaceOwnership,
  type LaunchAvailability,
  type LaunchMode,
  type PresentationClient,
} from '@packhub/kernel';
import { PalError } from './errors.ts';
import { requireAdapter, type HarnessAdapter, type InstanceKind } from './layout.ts';
import type { InstanceRecord } from './records.ts';

/** 记录里能回答「这条界面能不能用」的事实。 */
export function availabilityOf(
  record: Pick<InstanceRecord, 'attached' | 'home' | 'profile'>,
): LaunchAvailability {
  return {
    attached: record.attached === true,
    ...(record.home ? { home: record.home } : {}),
    ...(record.profile ? { profile: record.profile } : {}),
  };
}

/** 不可用原因；能用时 undefined（界面没声明 `available` 就是能用）。 */
export function unavailableReason(mode: LaunchMode, ctx: LaunchAvailability): string | undefined {
  const state = mode.available ? mode.available(ctx) : true;
  return state === true ? undefined : state;
}

/** 某个客户端在这份 home 上能看到的界面：只含它能呈现的，带各自可用性与原因。 */
export interface ClientInterfaceEntry {
  mode: LaunchMode;
  available: boolean;
  reason?: string;
}

export function clientInterfaces(
  adapter: HarnessAdapter,
  ctx: LaunchAvailability,
  client: PresentationClient,
): ClientInterfaceEntry[] {
  return interfacesFor(adapter, client).map((mode) => {
    const reason = unavailableReason(mode, ctx);
    return { mode, available: reason === undefined, ...(reason === undefined ? {} : { reason }) };
  });
}

/** 这个客户端在这份 home 上的默认界面：优先宿主默认（能被呈现且可用），否则第一条可用；都没有 undefined。 */
export function defaultClientInterface(
  adapter: HarnessAdapter,
  ctx: LaunchAvailability,
  client: PresentationClient,
): LaunchMode | undefined {
  const entries = clientInterfaces(adapter, ctx, client);
  const available = entries.filter((entry) => entry.available);
  if (available.length === 0) return undefined;
  const preferred = defaultInterfaceFor(adapter, client);
  if (preferred && available.some((entry) => entry.mode.id === preferred.id)) return preferred;
  return available[0]!.mode;
}

/** 未知界面的统一报错：列出这个客户端能呈现的可选值，退出 2。 */
function unknownInterface(
  harness: string,
  requested: string,
  adapter: HarnessAdapter,
  client: PresentationClient,
): PalError {
  const choices = interfacesFor(adapter, client).map((mode) => mode.id);
  return new PalError('invalid-input', `宿主 ${harness} 没有这个界面「${requested}」`, {
    hint: choices.length
      ? `这个客户端能呈现：${choices.join(' / ')}；pal interfaces <home> --on ${client} 看列表`
      : `${adapter.label} 没有${client === 'desktop' ? '桌面端' : ' CLI '}能呈现的界面`,
    details: { harness, mode: requested, client, choices },
  });
}

export interface ClientContext {
  harness: InstanceRecord['harness'];
  attached?: boolean;
  home?: string;
  profile?: string;
  /** 实例名：拒绝提示里给可执行的下一步（`pal run <实例>`） */
  name?: string;
}

/**
 * 解析某个客户端要呈现的界面（唯一入口；`pal start --mode` 的显式选择与桌面端的
 * “在桌面呈现”走同一条规则）：
 * - 显式 `--mode`：必须存在、这个客户端能呈现、且在这份 home 上可用；
 * - 不写：用这个客户端的默认界面（`defaultInterfaceFor` 结合可用性）；
 * - 一条能呈现的都没有：invalid-input，提示宿主只有别的形态（例如只有终端 TUI → 用 `pal run`）。
 */
export function resolveInterfaceFor(
  record: ClientContext,
  client: PresentationClient,
  requested?: string,
): LaunchMode {
  const adapter = requireAdapter(record.harness);
  const ctx = availabilityOf(record);
  if (requested !== undefined) {
    const mode = adapter.modes.find((item) => item.id === requested);
    if (!mode) throw unknownInterface(record.harness, requested, adapter, client);
    if (!servesClient(mode, client)) {
      const surface = interfaceTraits(mode).surface;
      const choices = interfacesFor(adapter, client).map((item) => item.id);
      throw new PalError(
        'invalid-input',
        `${client === 'desktop' ? '桌面端' : ' CLI '}不能呈现 ${adapter.label} 的 ${mode.id} 界面（surface=${surface}）`,
        {
          hint: choices.length
            ? `这个客户端能呈现：${choices.join(' / ')}`
            : `${adapter.label} 只有别的形态的界面；终端里用 pal run ${record.name ?? '<实例>'}`,
          details: { harness: record.harness, mode: requested, client, surface, choices },
        },
      );
    }
    const reason = unavailableReason(mode, ctx);
    if (reason !== undefined) {
      const choices = interfacesFor(adapter, client).map((item) => item.id);
      throw new PalError('invalid-input', `宿主 ${record.harness} 的 ${mode.id} 界面在这份 home 上不可用：${reason}`, {
        hint: choices.length ? `可选：${choices.join(' / ')}；pal interfaces <home> --on ${client} 看每个界面的可用性` : '',
        details: { harness: record.harness, mode: mode.id, reason, client, choices },
      });
    }
    return mode;
  }

  const chosen = defaultClientInterface(adapter, ctx, client);
  if (chosen) return chosen;

  const served = clientInterfaces(adapter, ctx, client);
  const anyMode = adapter.modes.length > 0;
  if (!anyMode) {
    throw new PalError('not-startable', `${adapter.label} 没有可启动的界面`, {
      hint: adapter.noStartReason ?? '这个宿主只支持装配 home，PAL 不托管它的进程',
      details: { harness: record.harness, client },
    });
  }
  if (served.length === 0) {
    const surfaces = [...new Set(adapter.modes.map((mode) => interfaceTraits(mode).surface))].join(' / ');
    throw new PalError(
      'invalid-input',
      `${adapter.label} 没有${client === 'desktop' ? '桌面端' : ' CLI '}能呈现的界面（只有 ${surfaces}）`,
      {
        hint:
          client === 'desktop'
            ? `桌面端只能呈现网页与窗口；在终端里运行 pal run ${record.name ?? '<实例>'}`
            : `这个宿主没有声明可呈现的界面`,
        details: { harness: record.harness, client, surfaces },
      },
    );
  }
  const reasons = served.map((entry) => `${entry.mode.id}：${entry.reason}`).join('；');
  throw new PalError('invalid-input', `${adapter.label} 在这份 home 上没有可用的${client === 'desktop' ? '桌面端' : ' CLI '}界面`, {
    hint: `pal interfaces <home> --on ${client} 看原因：${reasons}`,
    details: { harness: record.harness, client },
  });
}

/** 显式指定 / home 可用性核对：给内部直接拿 mode 的调用点（`startAppInstance`）用。 */
export function assertModeAvailable(
  record: Pick<InstanceRecord, 'harness' | 'attached' | 'home' | 'profile'>,
  mode: LaunchMode,
): void {
  const reason = unavailableReason(mode, availabilityOf(record));
  if (reason === undefined) return;
  const adapter = requireAdapter(record.harness);
  const choices = adapter.modes.map((item) => item.id);
  throw new PalError('invalid-input', `宿主 ${record.harness} 的 ${mode.id} 界面不可用：${reason}`, {
    hint: `可选：${choices.join(' / ')}；pal interfaces <home> --on cli 看每个界面在这份 home 上能不能用`,
    details: { harness: record.harness, mode: mode.id, reason, choices },
  });
}

/**
 * core 托管的启动只能用 `server` 界面：显式给的 > 记录里上次用的（只认 server）> 宿主第一条 server。
 *
 * 记录里是终端 / 窗口界面时不套用（`pal restart` 回到 server 启动，不会把窗口重起成网页），
 * 只有显式要一条非 server 界面才报错。
 */
export function resolveServerMode(
  record: Pick<InstanceRecord, 'harness' | 'launchMode'>,
  requested?: string,
): LaunchMode {
  const adapter = requireAdapter(record.harness);
  const explicit = requested === undefined ? undefined : adapter.modes.find((mode) => mode.id === requested);
  if (requested !== undefined && !explicit) throw unknownInterface(record.harness, requested, adapter, 'cli');
  const recorded =
    record.launchMode === undefined
      ? undefined
      : adapter.modes.find((mode) => mode.id === record.launchMode && mode.kind === 'server');
  const mode = explicit ?? recorded ?? adapter.modes.find((item) => item.kind === 'server');
  if (!mode) {
    throw new PalError('not-startable', `${adapter.label} 没有 server 模式：PAL 没有可托管的常驻服务`, {
      hint: 'server 模式才会交给 core 等地址；terminal / window 界面用 pal start --mode <界面> 直接起',
      details: { harness: record.harness },
    });
  }
  if (mode.kind !== 'server') {
    throw new PalError(
      'not-startable',
      `${adapter.label} 的 ${mode.id} 是 ${interfaceTraits(mode).surface} 界面（${mode.kind}），不是 core 托管的 server`,
      {
        hint: 'core 只托管 server；终端 / 窗口界面在命令行这一层直接起，不进 core',
        details: { harness: record.harness, mode: mode.id, kind: mode.kind },
      },
    );
  }
  return mode;
}

/**
 * 记录上次用的界面归属（managed / handoff / delegated）；没记 launchMode 或找不到 → undefined。
 * 生命周期规则读它：`delegated`（窗口类）由应用自己管，PAL 只提交呈现，不拿启动 pid 论存活。
 */
export function ownershipOfLaunch(
  record: Pick<InstanceRecord, 'harness' | 'launchMode'>,
): InterfaceOwnership | undefined {
  if (!record.launchMode) return undefined;
  const mode = requireAdapter(record.harness).modes.find((item) => item.id === record.launchMode);
  return mode ? interfaceTraits(mode).ownership : undefined;
}

/** 这次启动是不是「应用自管」的窗口界面（delegated）：状态/ps/health 不按启动 pid 判存活。 */
export function isDelegatedLaunch(record: Pick<InstanceRecord, 'harness' | 'launchMode'>): boolean {
  return ownershipOfLaunch(record) === 'delegated';
}

/** 适配器里第一条前台界面（`pal run` 的糖用它）；没有 = 这个宿主不能前台跑。 */
export function defaultForegroundMode(kind: InstanceKind): LaunchMode | undefined {
  return requireAdapter(kind).modes.find((mode) => mode.kind === 'foreground');
}

/** 适配器里第一条窗口界面（直接调启动层、没传界面时用）；没有 = 这个宿主没有桌面 app。 */
export function defaultAppMode(kind: InstanceKind): LaunchMode | undefined {
  return requireAdapter(kind).modes.find((mode) => mode.kind === 'app');
}
