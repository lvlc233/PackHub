// 平台库存（inventory）：把宿主声明的「身份」解析成本机上的桌面应用入口（路径 + 来源）。
//
// 宿主模块的 `LaunchMode.app.sources` 只写数据：
// - `appx`：Windows 商店包（MSIX）——按包族名匹配执行别名指向的包目录与清单入口；
//   别名叫什么、版本目录是什么都不用写死。
// - `installDir`：传统安装器——环境变量根 + 产品目录 + 可执行名。
// 同一个解析器给 app 启动、`pal hosts --json`、诊断和全部宿主共用；新增宿主只写数据。
//
// 只读 env / 目录项 / 链接目标（InventoryContext），不直接碰 process / fs：测试用夹具即可覆盖。
import { join } from 'node:path';
import type { AppCandidate, AppSource } from '@packhub/kernel';
import { envValue, type InventoryContext } from './platform.ts';

/** 正则转义：包族名 / 入口名里可能有 `.` 等。 */
function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Windows 商店包（MSIX）的身份解析：
 * - 先扫 `%LOCALAPPDATA%\Microsoft\WindowsApps` 下的执行别名：读 reparse point 目标，
 *   落在 `<WindowsApps>\<family>_<版本>_...\app\<entry>` 的即候选（按别名名排序，去重）；
 * - 再退到包目录本身：`%ProgramFiles%\WindowsApps\<family>_<版本>_*\app\<entry>`（读得到时）。
 * 非 Windows 不适用，返回空。
 */
function appxCandidates(
  source: Extract<AppSource, { kind: 'appx' }>,
  ctx: InventoryContext,
): AppCandidate[] {
  if (ctx.platform !== 'win32') return [];
  const out: AppCandidate[] = [];
  const push = (path: string, label: string): void => {
    if (!out.some((item) => item.path === path)) out.push({ path, source: label });
  };
  const entries = source.entries.map(escapeRe).join('|');
  const targetRe = new RegExp(
    `[\\\\/]${escapeRe(source.family)}_[^\\\\/]+[\\\\/]app[\\\\/](?:${entries})$`,
    'i',
  );

  // 执行别名：扫 WindowsApps 下的 .exe，按 reparse point 的目标匹配包身份（不依赖别名名字）
  const localAppData = envValue(ctx.env, 'LOCALAPPDATA');
  if (localAppData) {
    const aliasDir = join(localAppData, 'Microsoft', 'WindowsApps');
    for (const name of [...ctx.readDir(aliasDir)].sort()) {
      if (!/\.exe$/i.test(name)) continue;
      const full = join(aliasDir, name);
      const target = ctx.readLink(full);
      if (target && targetRe.test(target)) {
        push(full, `WindowsApps 执行别名 ${name}（包 ${source.family}）`);
      }
    }
  }

  const programFiles = envValue(ctx.env, 'ProgramFiles');
  if (programFiles) {
    const appsDir = join(programFiles, 'WindowsApps');
    const familyRe = new RegExp(`^${escapeRe(source.family)}_`, 'i');
    const dirs = ctx
      .readDir(appsDir)
      .filter((name) => familyRe.test(name))
      .sort()
      .reverse();
    for (const dir of dirs) {
      for (const entry of source.entries) {
        push(join(appsDir, dir, 'app', entry), `WindowsApps 包目录 ${dir}`);
      }
    }
  }
  return out;
}

/** 传统安装器：`<env 根>\<dir>\<exe>`；环境变量没设就没有候选。 */
function installDirCandidates(
  source: Extract<AppSource, { kind: 'installDir' }>,
  ctx: InventoryContext,
): AppCandidate[] {
  if (ctx.platform !== 'win32') return [];
  const root = envValue(ctx.env, source.env);
  if (!root) return [];
  const parts = source.dir.split(/[\\/]+/).filter(Boolean);
  return [
    {
      path: join(root, ...parts, source.exe),
      source: `常见安装位置（%${source.env}%\\${source.dir}）`,
    },
  ];
}

/** 按声明顺序解析全部身份来源，返回带来源的候选（顺序即优先级）。 */
export function inventoryAppCandidates(sources: AppSource[], ctx: InventoryContext): AppCandidate[] {
  const out: AppCandidate[] = [];
  for (const source of sources) {
    const found = source.kind === 'appx' ? appxCandidates(source, ctx) : installDirCandidates(source, ctx);
    for (const item of found) {
      if (!out.some((existing) => existing.path === item.path)) out.push(item);
    }
  }
  return out;
}
