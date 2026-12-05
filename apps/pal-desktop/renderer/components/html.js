// 页面共享的 HTML 片段工具：纯字符串拼装，不碰 DOM、不联网、无副作用。
// 只被 renderer/pages/*.js、renderer/components/*.js 与 renderer/detail.js 引用；app.js 不依赖它。
// 一处实现（CONTRACT §7）：页头、空态、状态药丸、按钮、键值表、提示块只有这里一份，
// 实例页 / 安装页 / 详情 sheet / 环境页全部复用，不许各自再写。
// 约定：所有带用户数据的片段都由调用方先用 resolveEsc(ctx) 得到的 esc() 转义；
// 这里的 helper 只负责「结构 + 类名」（docs/design-system.md §3/§4），不猜数据形状。

/** 转义为 HTML 文本/属性（两者用同一套规则，属性值一律用双引号包裹）。 */
export const escapeHtml = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );

/**
 * 优先用 app.js 提供的 ctx.fmt.esc（CONTRACT §5.1），
 * 没有就退回本地实现，保证页面在裸 ctx 下也能渲染。
 */
export function resolveEsc(ctx) {
  const fn = ctx && ctx.fmt && ctx.fmt.esc;
  return typeof fn === 'function' ? fn : escapeHtml;
}

/** 任意值 → 已转义的显示文本；空值给占位符（默认长破折号）。 */
export function txt(value, empty = '—') {
  if (value === null || value === undefined || value === '') return escapeHtml(empty);
  return escapeHtml(value);
}

// 单一 20 网格图标集在 components/icons.js；这里只做再导出，页面仍可从 html.js 取。
export { icon } from './icons.js';
import { icon } from './icons.js';

/* ---------- 状态（CONTRACT §3：状态由后端定义，前端只翻译） ---------- */

// 状态 → 中文标签 / tone 的唯一映射在 renderer/state.js（statusView）。
// 这里不再保留第二张表：页面与详情都用同一套；本文件只负责「标签 + tone → 药丸 HTML」。
import { statusPillClass, statusView } from '../state.js';

/** 保留旧导出名：statusMeta(raw) 就是 state.js 的 statusView(raw)（label / tone / data / raw / known）。 */
export const statusMeta = statusView;

/**
 * 契约 tone（ok / warn / bad / idle / accent）→ styles.css 的药丸类。
 * tone 是设计系统的颜色词（style contract），不是状态映射；状态映射只走 status.js。
 */
const TONE_PILL_CLASS = {
  ok: 'is-ok',
  warn: 'is-warn',
  bad: 'is-bad',
  idle: 'is-idle',
  accent: 'is-accent'
};

/**
 * 状态药丸（spec §3.4）。第二个参数可以是：
 * - 契约 tone（ok | warn | bad | idle | accent）；
 * - 或一个原始状态词（running / failed / installing …），此时类名由 state.js 的 statusPillClass 翻译。
 */
export function statusPill(label, tone = 'idle', title = '') {
  const key = String(tone ?? '').trim().toLowerCase();
  const cls = TONE_PILL_CLASS[key] || statusPillClass(key);
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  return `<span class="status-pill ${cls}"${titleAttr}><i class="dot" aria-hidden="true"></i>${escapeHtml(label)}</span>`;
}

/* ---------- 结构 ---------- */

/** 空态（spec §3.6）：一个图标、标题、一句说明、最多一个动作。 */
export function emptyState({ title, hint = '', actions = '', mark = 'grid', testid = '', role = '' } = {}) {
  const attrs = [testid ? `data-testid="${escapeHtml(testid)}"` : '', role ? `role="${escapeHtml(role)}"` : '']
    .filter(Boolean)
    .join(' ');
  return `<div class="empty"${attrs ? ` ${attrs}` : ''}>
    <span class="empty-ico" aria-hidden="true">${icon(mark, 20)}</span>
    <h2 class="empty-title">${escapeHtml(title)}</h2>
    ${hint ? `<p class="empty-hint">${escapeHtml(hint)}</p>` : ''}
    ${actions ? `<div class="empty-actions">${actions}</div>` : ''}
  </div>`;
}

/**
 * 页头（spec §4 / CONTRACT §6.1）：h1 + 右侧事实（数量 / 状态），不写解释性副标。
 * metaHtml 是已转义好的 HTML，原样插进 .page-meta（不转义），供 shell 只更新这一段。
 */
export function pageHead(id, title, metaHtml = '') {
  return `<header class="page-head">
    <h1 id="${escapeHtml(id)}">${escapeHtml(title)}</h1>
    ${metaHtml ? `<span class="page-meta">${metaHtml}</span>` : ''}
  </header>`;
}

/**
 * 提示块（spec §3/§5）：tone=error|warn|info。error 用 role="alert"。
 * body / action 是调用方拼好的 HTML（已转义）。
 */
export function alertBlock({ tone = 'info', title, body = '', action = '' } = {}) {
  const t = tone === 'error' || tone === 'warn' ? tone : 'info';
  const glyph = t === 'info' ? 'info' : 'alert';
  return `<div class="alert alert--${t}" ${t === 'error' ? 'role="alert"' : ''}>
    ${icon(glyph, 17)}
    <div class="alert-body"><b class="alert-title">${escapeHtml(title)}</b>${body ? `<p class="alert-text">${body}</p>` : ''}</div>
    ${action ? `<div class="alert-action">${action}</div>` : ''}
  </div>`;
}

/** 键值表（spec：.kv + .kv-row，dt/dd 两列）。rows: [{ label, value（已转义 HTML）, mono?, hint? }]。 */
export function kvRows(rows) {
  const items = (rows || [])
    .filter(Boolean)
    .map(({ label, value, mono = false, hint = '' }) => {
      const cls = ['kv-value', mono ? 'mono' : ''].filter(Boolean).join(' ');
      return `<div class="kv-row"><dt>${escapeHtml(label)}</dt><dd class="${cls}">${value}${
        hint ? `<span class="kv-hint">${escapeHtml(hint)}</span>` : ''
      }</dd></div>`;
    });
  return `<dl class="kv">${items.join('')}</dl>`;
}

/* ---------- 错误 ---------- */

const ERROR_TITLES = {
  'pal-missing': '找不到 PAL',
  timeout: '调用 PAL 超时',
  parse: 'PAL 返回的输出无法解析',
  ipc: '主进程没有响应',
  'spawn-failed': '启动子进程失败',
  'not-found': '没有找到这个记录',
  'invalid-args': '参数不完整',
  'open-failed': '打不开这个位置'
};

/**
 * 把 app.js / preload 抛出的错误归一成两行文字。
 * 返回的 title/detail 是纯文本（调用方用 txt() 转义后再放进 HTML）。
 */
export function errorParts(error) {
  if (!error) return { title: '', detail: '', code: '' };
  if (typeof error === 'string') return { title: '出错了', detail: error, code: '' };
  const code = error.code ? String(error.code) : '';
  const message = error.message ? String(error.message) : '';
  const hint = error.hint ? String(error.hint) : '';
  const title = ERROR_TITLES[code] || message || (code ? `出错了（${code}）` : '出错了');
  const bits = [];
  if (message && message !== title) bits.push(message);
  if (hint) bits.push(hint);
  else if (code && !ERROR_TITLES[code]) bits.push(`错误码：${code}`);
  return { title, detail: bits.join(' · '), code };
}

/** 加载中的一行提示（role=status，不冒充数据）。 */
export function loadingNote(text) {
  return `<p class="loading-note" role="status">${escapeHtml(text)}</p>`;
}

/* ---------- 按钮 ---------- */

export const BUTTON_TONES = new Set(['primary', 'quiet', 'danger']);

/**
 * 按钮（spec §3.3）。kind: primary | quiet | danger | link。
 * size: '' | 'sm'。有 action 时才可点；没有可用动作的按钮必须给 disabled+reason。
 * id → data-id（实例动作按 id 路由）；path / url / dir → 对应的 data-*。
 */
export function button({
  label,
  action = '',
  page = '',
  path = '',
  url = '',
  dir = '',
  id = '',
  host = '',
  pack = '',
  kind = 'quiet',
  size = '',
  disabled = false,
  reason = '',
  testid = ''
}) {
  const cls = ['btn'];
  if (kind === 'primary') cls.push('btn--primary');
  else if (kind === 'danger') cls.push('btn--danger');
  else if (kind === 'link') cls.push('btn--quiet');
  if (size === 'sm') cls.push('btn--sm');
  const attrs = [];
  if (action) attrs.push(`data-action="${escapeHtml(action)}"`);
  if (page) attrs.push(`data-page="${escapeHtml(page)}"`);
  if (path) attrs.push(`data-path="${escapeHtml(path)}"`);
  if (url) attrs.push(`data-url="${escapeHtml(url)}"`);
  if (dir) attrs.push(`data-dir="${escapeHtml(dir)}"`);
  if (id) attrs.push(`data-id="${escapeHtml(id)}"`);
  if (host) attrs.push(`data-host="${escapeHtml(host)}"`);
  if (pack) attrs.push(`data-pack="${escapeHtml(pack)}"`);
  if (testid) attrs.push(`data-testid="${escapeHtml(testid)}"`);
  if (disabled) {
    attrs.push('disabled');
    attrs.push('aria-disabled="true"');
    if (reason) attrs.push(`title="${escapeHtml(reason)}"`);
  }
  return `<button type="button" class="${cls.join(' ')}" ${attrs.join(' ')}>${label}</button>`;
}

/** 按钮里的「图标 + 文字」内容。 */
export function btnLabel(iconName, text) {
  return `${icon(iconName, 15)}<span>${escapeHtml(text)}</span>`;
}
