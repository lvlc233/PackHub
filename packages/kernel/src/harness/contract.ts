// 宿主注册表的契约与实现。
//
// 宿主是运行期注册表：每个宿主一个模块（harness/<id>.ts），由 harness/index.ts import 一遍完成注册。
// `HarnessId` 是 `string`；加宿主 = 新文件 + index 一行 import，launcher / runtime / 探针都不用动。
//
// 这里只定义形状与查表；每个宿主的静态知识与探针配方在各模块里。
//
// 落点也归宿主自己回答（`destination`）：内核不认识「布局表」，只按资源类别问宿主
// 「这类资源落在哪」。`${layout.*}` 插值是从这些回答派生出来的视图（见 destinations.ts）。

import type { Issue, PathBase, ResourceSpec } from '../types.ts';

/** 启动时能拿到的上下文，交给启动模式的 `args(ctx)` 拼参数。PAL 起实例时构造它。 */
export interface StartContext {
  /** 本次分配的端口；宿主必须监听它 */
  port: number;
  /** 实例根 */
  root: string;
  /** 实例自己的 home 段（没有 home 的宿主为 undefined） */
  home?: string;
  /** 额外补丁文件（dsh 这类宿主的 MCP 接线） */
  patchFile?: string;
  /**
   * 启动用的 profile（只有声明了 `usesProfile` 的模式读它，现在只有 dsh 的 web）。不写 = 宿主自己的
   * 默认；`'all'` 这类「全部」取值不是可启动的 profile，宿主落回自己的默认（dsh 是 web）。
   * 没有 profile 概念的模式忽略。
   */
  profile?: string;
}

/**
 * 启动方式的种类：决定 PAL 用哪条执行路径。
 *
 * - `server`：常驻、监听端口，由 core 托管、等 URL（`pal start`）；
 * - `foreground`：前台 TUI，PAL 设好环境后直接 exec，退出即结束、不进 core（`pal run` / `start --mode`）；
 * - `app`：桌面 app，detached spawn、只记 pid，没有端口与 URL（`start --mode app`）。
 */
export type LaunchKind = 'server' | 'foreground' | 'app';

/** 判断一个模式在当前 home 上能不能用：记录里已经知道的事实。 */
export interface LaunchAvailability {
  /** 这份 home 是不是宿主真实的全局目录（attached） */
  attached: boolean;
  /** 实例自己的 home 段 */
  home?: string;
  /** 记录里的 profile（没有 = 没记） */
  profile?: string;
}

/**
 * 呈现面：用户以什么界面形态使用宿主。启动机制（kind）只是实现，呈现面才是客户端要的。
 * - terminal：终端里的前台会话；server：网页服务；app：桌面窗口。
 */
export type InterfaceSurface = 'terminal' | 'web' | 'window';

/**
 * 生命周期归属：PAL 怎么对待这条界面的进程。
 * - managed：PAL 托管（server：看护、等 URL、占端口）；
 * - handoff：交给当前终端前台运行，退出即结束；
 * - delegated：应用自己管实例（窗口、单实例、再次呈现只会唤起已有窗口），PAL 只提交呈现，
 *   不拿 launch pid 论存活。
 */
export type InterfaceOwnership = 'managed' | 'handoff' | 'delegated';

const KIND_TRAITS: Record<LaunchKind, { surface: InterfaceSurface; ownership: InterfaceOwnership }> = {
  server: { surface: 'web', ownership: 'managed' },
  foreground: { surface: 'terminal', ownership: 'handoff' },
  app: { surface: 'window', ownership: 'delegated' },
};

/** 一条启动方式固有的呈现面与归属（由执行机制 kind 决定，不随宿主/客户端变化）。 */
export function interfaceTraits(mode: Pick<LaunchMode, 'kind'>): {
  surface: InterfaceSurface;
  ownership: InterfaceOwnership;
} {
  return KIND_TRAITS[mode.kind];
}

/**
 * 谁在请求呈现：
 * - cli：终端 / 脚本，可以呈现终端会话、网页、窗口；
 * - desktop：图形界面，没有终端，只能呈现网页与窗口。
 */
export type PresentationClient = 'cli' | 'desktop';

const CLIENT_SURFACES: Record<PresentationClient, readonly InterfaceSurface[]> = {
  cli: ['terminal', 'web', 'window'],
  desktop: ['web', 'window'],
};

/** 这个客户端能不能呈现这条界面（能力由界面固有类型 + 客户端能呈现的面决定，不是事后策略）。 */
export function servesClient(mode: Pick<LaunchMode, 'kind'>, client: PresentationClient): boolean {
  return CLIENT_SURFACES[client].includes(KIND_TRAITS[mode.kind].surface);
}

/** 某个客户端能呈现的全部界面（按宿主声明顺序）。只依赖模式表的结构，launcher 的适配器视图同样适用。 */
export function interfacesFor(
  spec: Pick<HarnessSpec, 'modes'>,
  client: PresentationClient,
): LaunchMode[] {
  return spec.modes.filter((mode) => servesClient(mode, client));
}

/** 这个客户端的默认界面：宿主默认界面能被它呈现就用它，否则第一条能呈现的；没有 = undefined。 */
export function defaultInterfaceFor(
  spec: Pick<HarnessSpec, 'modes' | 'defaultMode'>,
  client: PresentationClient,
): LaunchMode | undefined {
  const served = interfacesFor(spec, client);
  if (served.length === 0) return undefined;
  const preferred = defaultLaunchMode(spec);
  return preferred && served.includes(preferred) ? preferred : served[0];
}

/** 桌面应用的一个入口（库存解析的结果）：路径 + 怎么发现它的（排查 / 自检时给人看）。 */
export interface AppCandidate {
  /** 可执行文件路径（绝对路径；存在性由 launcher 判，MSIX 执行别名要按 reparse point 判） */
  path: string;
  /** 怎么发现它的（人读）：`WindowsApps 执行别名 <名>（包 <族>）` / `安装位置 …` */
  source: string;
}

/**
 * 桌面应用的「身份」：不写死某个安装路径，只声明它是谁、由哪种安装方式提供。
 * 具体解析由平台库存（launcher/src/inventory.ts）统一完成，宿主适配器只给出数据。
 *
 * - `appx`（Windows 商店包 / MSIX）：按包族名匹配执行别名指向的包目录与清单入口；
 *   上游改执行别名名、换版本目录都不影响。
 * - `installDir`：传统安装器：产品目录 `dir` 放在环境变量 `env` 指到的根下，可执行名 `exe`。
 */
export type AppSource =
  | { kind: 'appx'; family: string; entries: string[] }
  | { kind: 'installDir'; env: string; dir: string; exe: string };

/** `LaunchMode.app`：显式环境变量优先；否则按声明的身份来源由平台库存探测（按优先级）。 */
export interface AppProbe {
  env: string;
  sources: AppSource[];
}

/**
 * 适配器声明的一种启动方式。同一个宿主可以有多个模式（dsh 的 web / app，codex 的 tui / app），
 * CLI 用 `pal start --mode <id>` 选，不写就用 `HarnessSpec.defaultMode`（缺省第一个）。
 */
export interface LaunchMode {
  /** 模式 id；在同一个宿主里唯一（`web` / `app` / `tui` …） */
  id: string;
  /** 人读的名字（`pal interfaces` 与错误信息里用） */
  label: string;
  /** 这条模式怎么跑 */
  kind: LaunchKind;
  /** 可执行文件名；不写就用 `HarnessSpec.executable`（走 PATH 发现，或 PAL_<HARNESS>_BIN 覆盖） */
  command?: string;
  /** 由上下文拼参数；不写 = 不带参数。不经过 shell */
  args?: (ctx: StartContext) => string[];
  /** `server`：从启动输出里认地址；其它 kind 不写 */
  url?: RegExp;
  /** `server`：等地址的默认超时 */
  readyTimeoutMs?: number;
  /** 这条模式读 `StartContext.profile`（支持 `--profile`）；不写 = 给它 `--profile` 是用法错 */
  usesProfile?: boolean;
  /** 当前 home 上能不能用：`true` = 能用，`string` = 不可用的原因 */
  available?: (ctx: LaunchAvailability) => true | string;
  /**
   * 前台模式默认的工作目录：`home-root` 表示从实例根启动（`pal run` 不必再写 `--home-root`）。
   * 仍可被 `--dir` / `--home-root` / launch.json 的 `dir` 覆盖。
   */
  cwd?: 'home-root';
  /**
   * `app`：桌面应用怎么找。
   * - `env`：显式覆盖的环境变量（设了就以它为准，不静默回退）；
   * - `sources`：按本机事实解析入口的「身份」清单（appx 包族 / 传统安装目录），
   *   解析器与来源在 launcher 的平台库存里共用，宿主模块只声明数据。
   */
  app?: AppProbe;
}

/** 探针一次调用的输入：提示词、模型（只有需要的宿主用）、可选的 patch 层。 */
export interface ProbeInvocation {
  prompt: string;
  /** 调用方给的模型名；不需要 -m 的宿主直接忽略 */
  model: string;
  patchFile?: string;
}

/** 宿主的 headless 探针配方：命令、参数、给人看的命令行、stdout 解析、凭证/登录提示。 */
export interface ProbeRecipe {
  /** 探针要执行的命令（走 PATH 发现） */
  executable: string;
  /** 真实 argv（不含可执行文件名） */
  args(ctx: ProbeInvocation): string[];
  /** 命令行预览（给人看/写日志）：`<prompt>` 是占位，不展开真实提示词 */
  preview(ctx: ProbeInvocation): string;
  /** 从 stdout 取最终回答 */
  answer(stdout: string): string;
  /** 调用方没给 model 时用哪个；不写就用运行器的全局默认（目前 gpt-5.6-sol） */
  defaultModel?: string;
  /** 命中就换成人话（缺凭证 / 没登录）；按顺序取第一个命中 */
  hints?: { test: RegExp; reason: string }[];
}

/** 条目转成宿主形状时拿得到的上下文（目前只有 dsh 这种按条目 id 认领的方言用得到）。 */
export interface McpEntryContext {
  /** 资源在清单里的 id */
  resource: string;
  /** 同一次安装里唯一的 serverName（按资源 id 派生；方言只在需要时用它） */
  serverName?: string;
}

/**
 * 文件顶层是数组时的合并规则（dsh 的 profile patch 层）。
 *
 * dsh 的 `cordis.patch.yml` 是一个 patch 列表，MCP 条目放在某一条的 `insert` 列表里，
 * 每条 loader 用 `id` 标识；不属于我们的条目（不匹配 `ownerPrefix`）一律不动。
 */
export interface McpListLayout {
  /** 放条目的键（dsh 是 insert） */
  field: string;
  /** 认领标记：条目 `id` 以它开头才是本工具写的（dsh 是 `pal-mcp-`） */
  ownerPrefix: string;
}

/**
 * MCP 配置的「方言」：server 条目挂在哪个键下面、文件是什么格式、条目要转成什么形状。
 *
 * 配置文件写在哪由 `destination('mcp')` 的 `path` 回答；方言里的 `file` 只能覆盖文件名，
 * 覆盖不了「这个范围写哪个文件」——那属于落点，不属于方言。
 */
export interface McpDialect {
  /** 覆盖落点给的文件名（相对安装根）；不写就用 `destination('mcp').path` */
  file?: string;
  /**
   * 配置里放 server 条目的对象路径，例如 ['mcpServers'] / ['mcp','servers'] / ['mcp_servers']。
   * 文件顶层是数组时（见 `list`）不写。
   */
  path?: string[];
  /** 配置文件格式；默认 json（.toml 的文件仍走旧的托管块分支） */
  format?: 'json' | 'yaml';
  /**
   * 文件顶层是数组时的合并规则；不写 = 文件是对象，条目按 `path` 逐层挂。
   * 数组文件里的条目以形状里的 `id` 认领（计划动作带 `entryId`）。
   */
  list?: McpListLayout;
  /** 把计划里的通用 spec 转成这个宿主的条目形状；不写就原样 */
  entry?(spec: Record<string, unknown>, ctx: McpEntryContext): unknown;
}

/** 资源落点的类别：宿主必须逐个回答「这类资源落在哪」。 */
export type DestinationKind = 'skill' | 'knowledge' | 'prompt' | 'mcp' | 'instruction' | 'bin' | 'config' | 'cache' | 'book';

/**
 * 一次安装的落点上下文：装到哪、属于哪种范围。
 *
 * `root` 是安装根（项目目录 / managed 实例根 / attached home 的绝对路径），`home` 是宿主的 home 段
 * （managed 是 `<root>/home/<宿主>`，attached 就是 root 本身）。计划里的动作路径都相对安装根，
 * 所以宿主通常只按 `scope` 分叉、直接给相对路径；要拼绝对位置的宿主才读 root / home。
 */
export interface DestinationContext {
  /** 安装根（项目目录 / managed 实例根 / attached home） */
  root: string;
  /** 宿主 home 段（managed / attached 有）；没有 home 段的宿主不写 */
  home?: string;
  /** 这次装到哪种范围 */
  scope: 'project' | 'home' | 'attached';
  /**
   * 显式选中的宿主子空间（目前只有 dsh 的 profile）：给了就只装这一个。
   * 只对 `scope: 'attached'` 有意义；不写 = 宿主自己决定默认（dsh 是枚举所有已有 profile）。
   */
  profile?: string;
}

/** 同一类落点对应的一个文件：路径 + 它自己的基准（缺省 root）。 */
export interface DestinationPath {
  path: string;
  base?: 'root' | 'home' | 'absolute';
}

/** 宿主对一类资源落点的回答。 */
export interface Destination {
  /**
   * 落点。默认相对安装根（`base: 'root'`）：
   * 目录（skill / knowledge / prompt / bin / config / cache）或文件（mcp / instruction）。
   * 空字符串 = 这个宿主没有该落点（平铺目录没有指令面）。
   */
  path: string;
  /**
   * 路径基准：
   * - `root`（缺省）：相对安装根；
   * - `home`：相对宿主 home 段（managed 是 `<root>/home/<宿主>`，attached 就是 root）；
   * - `absolute`：原样使用，必须是绝对路径（例如 claude-code 的 `~/.claude.json`）。
   *
   * 只有这里（适配器）能声明非 root 基准；清单里的路径仍必须相对安装根，
   * 插值也不能把动作的 base 改成 absolute（见 docs/contract.md 的安全边界）。
   */
  base?: 'root' | 'home' | 'absolute';
  /**
   * 同一类落点落到多个文件时的完整列表（含主文件 `path`）；不写 = 只有一个文件。
   *
   * 只有 mcp 用得到：dsh 的 MCP 是 per-profile 的，attached 安装要写所有已有 profile 的
   * patch 文件。目录 enumeration 在这里做（适配器读 fs），计划里只留具体文件。
   */
  paths?: DestinationPath[];
  /** 仅 mcp：这个宿主的 MCP 方言（条目挂哪个键、什么格式、条目形状） */
  mcp?: McpDialect;
  /**
   * 适配器在 plan 期发现的问题（例如显式选的 profile 不存在、profile 名不合法）。
   * 计划把它们原样收进 `issues`；有 error 就不出计划。没有问题的适配器不写这个字段。
   */
  issues?: Issue[];
}

/**
 * 适配器拿到的上下文：一份资源连同它的标签。
 *
 * 适配器不解析资源内容、也不认识「书」「引导」这类概念，只回答「我能不能把这份带
 * 某个标签的资源接到自己的某个面上」。读正文的能力由 `read` 给，边界在计划侧（包目录内）。
 */
export interface AdaptContext {
  /** 清单里这份资源的全部字段 */
  resource: ResourceSpec;
  /** 资源带的标签（没写就是空数组）；不是枚举，适配器自己挑认得的那个 */
  tags: string[];
  /** `${layout.*}` 的同一份命名空间：适配器写文件 / 指路径时用 */
  layout: Record<string, string>;
  /** 这次装到哪种范围 */
  scope: DestinationContext['scope'];
  /** 这份资源物化后的真实落点（计划侧已算好）；适配器引用它，不必自己猜路径 */
  installed?: { to: string; kind: 'dir' | 'file'; base?: PathBase };
  /** 读包内相对路径的正文：越界、不存在、不是文件一律 undefined */
  read(rel: string): string | undefined;
}

/**
 * 适配器给出的一个面：只描述「接到哪个口」，内容由适配器自己给。
 *
 * - `instruction`：一段文字并进宿主指令托管块（常驻注入，必须短）；
 * - `file`：写一份文件到宿主自己的位置（例如斜杠命令、页面入口）。
 *
 * 面不是动作：计划把它转成已有的 `instruction` / `write` 动作，内核不新增动作种类。
 */
export type AdaptFace =
  | { kind: 'instruction'; text: string }
  | { kind: 'file'; path: string; base?: PathBase; content: string };

/** 一个宿主的全部描述：静态知识 + 落点回答 + 探针配方。注册后不可变。 */
export interface HarnessSpec {
  id: string;
  label: string;
  /**
   * 落点回答：这类资源装到哪。返回的路径相对安装根——计划动作就是相对安装根的路径，
   * 所以这里不拼安装根的绝对路径；按范围（项目 / managed / attached）分叉也在这里做。
   */
  destination(kind: DestinationKind, ctx: DestinationContext): Destination;
  /** 实例内的 home 目录（相对实例根）与把它指过去的环境变量；没有 home 段的宿主不写 */
  home?: { dir: string; env: string };
  /**
   * 全局落点（attached home）已验证：`destination` 的 `scope: 'attached'` 分支可用。
   * 不写 = 「不支持 attached home」，PAL 在写盘之前明确拒绝。
   */
  attached?: true;
  /** 宿主可执行文件名 */
  executable?: string;
  /** 探测版本用的参数 */
  versionArgs?: string[];
  /**
   * 宿主自己的凭据文件（相对 home 的文件名，可含子路径）。
   * 只用于备份/归档时剥离，不是安装落点：PAL 不往这些位置写东西。
   */
  credentialFiles?: string[];
  /**
   * 启动方式表 = 这个宿主能呈现给用户的界面清单，按声明顺序展示
   * （`pal interfaces --on cli|desktop` 与错误信息里的可选值）。
   * 可以没有：这个宿主只装配 home，PAL 不托管它的进程。
   */
  modes: LaunchMode[];
  /** 默认模式 id；必须是 `modes` 里的一个。不写 = `modes[0]` */
  defaultMode?: string;
  /**
   * 项目级落点能装到什么程度（默认 'full'）：
   * - 'full'：项目里注册技能、指令与 MCP；
   * - 'pointer'：项目里只写指路块（技能留在全局，项目内不注册 skill）；
   * - false：没有项目级落点，只能装进 home（默认命名 home 或 `--home`）。
   */
  project?: 'full' | 'pointer' | false;
  /** headless 探针配方 */
  probe: ProbeRecipe;
  /**
   * 标签适配：宿主自己声明能把一份带标签的资源用成哪些面。
   * 不认的标签返回空数组即可——不写这个方法的宿主，全部标签按默认落点收着，静默降级。
   * 内核只负责把资源递过来并把面转成动作，不判断标签含义、不裁剪能力。
   */
  adapt?(ctx: AdaptContext): AdaptFace[];
}

/**
 * 宿主 id：注册表是运行期的，类型上就是字符串。
 * 「是不是一个宿主」由 `isHarnessId()` 在运行期查表回答。
 */
export type HarnessId = string;

/** id 规则：小写字母开头，只含小写字母/数字/连字符（与资源 id、schema 的 pattern 同一套形状）。 */
export const HARNESS_ID_PATTERN = /^[a-z][a-z0-9-]*$/;

const registry = new Map<string, HarnessSpec>();

/**
 * 注册一个宿主。id 必须符合 `HARNESS_ID_PATTERN`，同一个 id 重复注册直接抛错——
 * 这类错误只会在开发期出现（模块被 import 两次或 id 抄错），不留给运行期猜。
 *
 * 模式表也在这里查一遍：同宿主里 id 唯一、`defaultMode` 指向真实存在的一条。
 */
export function registerHarness(spec: HarnessSpec): HarnessSpec {
  if (!HARNESS_ID_PATTERN.test(spec.id)) {
    throw new Error(`宿主 id 不合法：${spec.id}（要匹配 ${HARNESS_ID_PATTERN}）`);
  }
  if (registry.has(spec.id)) throw new Error(`宿主重复注册：${spec.id}`);
  const seen = new Set<string>();
  for (const mode of spec.modes) {
    if (!HARNESS_ID_PATTERN.test(mode.id)) {
      throw new Error(`宿主 ${spec.id} 的启动模式 id 不合法：${mode.id}（要匹配 ${HARNESS_ID_PATTERN}）`);
    }
    if (seen.has(mode.id)) throw new Error(`宿主 ${spec.id} 的启动模式重复：${mode.id}`);
    seen.add(mode.id);
  }
  if (spec.defaultMode !== undefined && !seen.has(spec.defaultMode)) {
    throw new Error(`宿主 ${spec.id} 的默认模式不存在：${spec.defaultMode}（可选 ${[...seen].join(' / ') || '无'}）`);
  }
  registry.set(spec.id, spec);
  return spec;
}

/** 默认启动模式：`defaultMode` 指的那条，不写就是第一条；没有模式表返回 undefined。 */
export function defaultLaunchMode(spec: Pick<HarnessSpec, 'modes' | 'defaultMode'>): LaunchMode | undefined {
  if (spec.defaultMode === undefined) return spec.modes[0];
  return spec.modes.find((mode) => mode.id === spec.defaultMode);
}

/** 按 id 查一条启动模式；不写 id 或没有这条返回 undefined。 */
export function findLaunchMode(spec: Pick<HarnessSpec, 'modes'>, id: string | undefined): LaunchMode | undefined {
  if (id === undefined) return undefined;
  return spec.modes.find((mode) => mode.id === id);
}

/** 已注册的全部宿主（按注册顺序；index.ts 的 import 顺序就是声明顺序）。 */
export function harnesses(): readonly HarnessSpec[] {
  return [...registry.values()];
}

/** 已注册的宿主 id 名单（CLI 帮助、校验、错误信息都从这里取）。 */
export function harnessIds(): HarnessId[] {
  return [...registry.keys()];
}

/** 查一个宿主；没注册返回 undefined（调用方决定报错方式）。 */
export function harness(id: string): HarnessSpec | undefined {
  return registry.get(id);
}

/** 查一个宿主；没注册直接抛错（带可选名单）。 */
export function requireHarness(id: string): HarnessSpec {
  const spec = registry.get(id);
  if (!spec) throw new Error(`未知宿主：${id}（可选 ${harnessIds().join(' / ')}）`);
  return spec;
}

export function isHarnessId(value: unknown): value is HarnessId {
  return typeof value === 'string' && registry.has(value);
}

/** 宿主的项目指令文件名（探针找托管块用；相对项目根）。未知宿主或没有指令面时抛错。 */
export function instructionFileFor(id: HarnessId): string {
  const spec = requireHarness(id);
  const { path } = spec.destination('instruction', { root: '.', scope: 'project' });
  if (!path) throw new Error(`宿主 ${id} 没有项目指令文件`);
  return path;
}
