// 安装页（#/install）：页面 HTML 与安装流程都在 ../installFlow.js（CONTRACT-v3 §6.4）。
// 这个文件只保留页面模块约定（export function render(ctx)），并把 installFlow 的接口原样转发，
// app.js 无论从 renderer/pages/install.js 还是 renderer/installFlow.js 引入都拿到同一套函数。
//
// 安装状态是 installFlow 的模块级单例：路由切走再回来不丢、running 时不能重复提交；
// 只有 resetInstall()（回执的「再装一个」）会清。

export {
  renderInstall,
  submitInstall,
  installPick,
  ensureInstallData,
  resetInstall,
  isInstalling,
  preselectInstall,
  setInstallPrefill,
  preselectInstallHost
} from '../installFlow.js';

import { renderInstall } from '../installFlow.js';

/** 页面模块约定（CONTRACT.md §5.1）：render(ctx) → HTML 字符串。 */
export function render(ctx) {
  return renderInstall(ctx);
}
