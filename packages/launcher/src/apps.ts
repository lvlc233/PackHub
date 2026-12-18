// app 可执行文件的通用解析：环境变量优先，其次由平台库存按适配器声明的「身份」解析候选（带来源）。
//
// 宿主的桌面 app 是什么（包族 / 安装目录身份）写在 `LaunchMode.app.sources`（数据）；
// 解析逻辑在 `inventory.ts`（平台库存）统一处理；这里只按同一套顺序判存在、报错、
// 留下「从哪找到的」证据（启动事件、健康检查、详情页都读这一份）。
import type { AppCandidate, AppProbe, LaunchMode } from '@packhub/kernel';
import { PalError } from './errors.ts';
import { inventoryAppCandidates } from './inventory.ts';
import { envValue, existsOnDisk, inventoryContext, type InventoryContext } from './platform.ts';

/** 解析成功的桌面 app 入口：路径 + 发现来源（给人看）。 */
export interface AppResolution {
  path: string;
  source: string;
}

/** 解析 app 时可注入的事实（测试用；缺省读 process / 真实 fs）。 */
export interface AppLookup {
  /** 读环境变量的来源；缺省 process.env */
  env?: Record<string, string | undefined>;
  /** 只在 Windows 上按候选找；缺省 process.platform */
  platform?: NodeJS.Platform;
  /** 文件存在判断；缺省 platform.existsOnDisk（兼容 MSIX 执行别名） */
  exists?: (file: string) => boolean;
  /** 实例 home 段，透传给 `app.locate(ctx.home)` */
  home?: string;
  /** 报错里给人看的名字，例如「桌面窗口（Electron app）」 */
  label?: string;
  /** 适配器探测目录 / 读链接（测试注入）；缺省真实 fs */
  readDir?: (dir: string) => string[];
  readLink?: (file: string) => string | undefined;
}

/** 解析 app 时可用的查找工具（供 health / 诊断复用同一份探测规则）。 */
type AppSpec = NonNullable<LaunchMode['app']>;

function probeContext(lookup: AppLookup): InventoryContext {
  const ctx = inventoryContext({
    env: lookup.env ?? process.env,
    platform: lookup.platform ?? process.platform,
    home: lookup.home ?? '',
  });
  return {
    ...ctx,
    ...(lookup.readDir ? { readDir: lookup.readDir } : {}),
    ...(lookup.readLink ? { readLink: lookup.readLink } : {}),
  };
}

/**
 * 解析 app 入口并带来源：
 * - `app.env` 显式给了就以它为准（指向不存在直接报错，不静默回退）；
 * - 否则由平台库存按 `app.sources` 的身份来源解析候选，取第一条存在的（桌面 app 现状只在 Windows 探测）。
 * 两条都找不到报 invalid-input（退出 2），hint 给覆盖变量与安装修法，
 * details 带探测过的候选与来源，排查时看得到找过哪。
 */
export function resolveApp(app: AppProbe, lookup: AppLookup = {}): AppResolution {
  const env = lookup.env ?? process.env;
  const platform = lookup.platform ?? process.platform;
  const exists = lookup.exists ?? existsOnDisk;
  const label = lookup.label ?? 'app';

  const explicit = envValue(env, app.env)?.trim();
  if (explicit) {
    if (exists(explicit)) return { path: explicit, source: `环境变量 ${app.env}` };
    throw new PalError('invalid-input', `${app.env} 指向的文件不存在：${explicit}`, {
      hint: `把它指向${label}的实际路径；清掉这个变量则按自动探测查找`,
      details: { env: app.env, path: explicit },
    });
  }

  const candidates: AppCandidate[] =
    platform === 'win32' ? inventoryAppCandidates(app.sources, probeContext(lookup)) : [];
  for (const candidate of candidates) {
    if (exists(candidate.path)) return { path: candidate.path, source: candidate.source };
  }

  throw new PalError('invalid-input', `找不到${label}的可执行文件`, {
    hint:
      `设置 ${app.env} 指向它` +
      (candidates.length ? '；或者按常见安装位置安装它' : '（没有探测到桌面端入口；确认它已安装，或用该变量指定）'),
    details: { env: app.env, candidates },
  });
}

/** 只要路径的薄包装（启动、测试走它；来源要看就用 resolveApp）。 */
export function resolveAppBin(app: AppProbe, lookup: AppLookup = {}): string {
  return resolveApp(app, lookup).path;
}
