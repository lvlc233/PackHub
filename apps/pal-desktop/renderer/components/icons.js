// 内联图标：单一 20×20 网格、stroke 1.5、fill:none、圆角连接（docs/design-system.md §3.1）。
// 一个概念一个图标：packs 是盒子、hosts 是机箱、projects 是文件夹；play/stop 也只描边。
// icon(name, size = 16, cls = '') → 完整内联 <svg> 字符串；未知名字返回空串，不抛错。

const ICONS = {
  instances:
    '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="M3 7.6h14"/><path d="M8.4 10v4l3.4-2z"/>',
  install:
    '<path d="M10 3.2v8.6"/><path d="m6.6 8.4 3.4 3.4 3.4-3.4"/><path d="M4 13.8v2A1.6 1.6 0 0 0 5.6 17.4h8.8a1.6 1.6 0 0 0 1.6-1.6v-2"/>',
  packs:
    '<path d="m10 2.8 7 3.9v6.6l-7 3.9-7-3.9V6.7z"/><path d="m3 6.7 7 3.9 7-3.9"/><path d="M10 10.6v6.6"/>',
  projects:
    '<path d="M3 6.2a1.7 1.7 0 0 1 1.7-1.7h3.1l1.8 2.2h6.7A1.7 1.7 0 0 1 18 8.4v6.9a1.7 1.7 0 0 1-1.7 1.7H4.7A1.7 1.7 0 0 1 3 15.3z"/>',
  hosts:
    '<rect x="3" y="3.4" width="14" height="5.8" rx="1.5"/><rect x="3" y="10.8" width="14" height="5.8" rx="1.5"/><circle cx="6.2" cy="6.3" r=".7"/><circle cx="6.2" cy="13.7" r=".7"/>',
  settings:
    '<circle cx="10" cy="10" r="2.6"/><path d="M10 2.9v2.2M10 14.9v2.2M17.1 10h-2.2M5.1 10H2.9M15 5l-1.6 1.6M6.6 13.4 5 15M15 15l-1.6-1.6M6.6 6.6 5 5"/>',
  search:
    '<circle cx="9" cy="9" r="5.2"/><path d="m13 13 4 4"/>',
  grid:
    '<rect x="3.2" y="3.2" width="5.6" height="5.6" rx="1.2"/><rect x="11.2" y="3.2" width="5.6" height="5.6" rx="1.2"/><rect x="3.2" y="11.2" width="5.6" height="5.6" rx="1.2"/><rect x="11.2" y="11.2" width="5.6" height="5.6" rx="1.2"/>',
  list:
    '<path d="M7 5h10M7 10h10M7 15h10"/><circle cx="3.8" cy="5" r=".8"/><circle cx="3.8" cy="10" r=".8"/><circle cx="3.8" cy="15" r=".8"/>',
  'chevron-down':
    '<path d="m5.5 8 4.5 4.5L14.5 8"/>',
  'chevron-right':
    '<path d="m8 5.5 4.5 4.5L8 14.5"/>',
  check:
    '<path d="m4 10.4 4 4L16 6.2"/>',
  plus:
    '<path d="M10 4v12M4 10h12"/>',
  play:
    '<path d="M6.6 4.2v11.6L16 10z"/>',
  stop:
    '<rect x="5.5" y="5.5" width="9" height="9" rx="1.5"/>',
  restart:
    '<path d="M16.4 10.8A6.4 6.4 0 1 1 15.9 6"/><path d="M16.4 2.8v4h-4"/>',
  more:
    '<circle cx="4.5" cy="10" r=".9"/><circle cx="10" cy="10" r=".9"/><circle cx="15.5" cy="10" r=".9"/>',
  external:
    '<path d="M11 4h5v5"/><path d="m16 4-6 6"/><path d="M15 12v3.2a1.8 1.8 0 0 1-1.8 1.8H5.8A1.8 1.8 0 0 1 4 15.2V7.8A1.8 1.8 0 0 1 5.8 6H9"/>',
  folder:
    '<path d="M3 6.2a1.7 1.7 0 0 1 1.7-1.7h3.1l1.8 2.2h6.7A1.7 1.7 0 0 1 18 8.4v6.9a1.7 1.7 0 0 1-1.7 1.7H4.7A1.7 1.7 0 0 1 3 15.3z"/>',
  refresh:
    '<path d="M3.6 8.4A6.2 6.2 0 0 1 14.7 6"/><path d="M16.4 11.6A6.2 6.2 0 0 1 5.3 14"/><path d="M3.6 4.4v4h4"/><path d="M16.4 15.6v-4h-4"/>',
  terminal:
    '<rect x="3" y="4" width="14" height="12" rx="2"/><path d="m6.5 9 2.6 2.3-2.6 2.3"/><path d="M11 13.8h3"/>',
  info:
    '<circle cx="10" cy="10" r="7"/><path d="M10 9v5"/><circle cx="10" cy="6.2" r=".8"/>',
  alert:
    '<path d="M10 3.4 17.4 16H2.6z"/><path d="M10 8.4v3.4"/><circle cx="10" cy="14" r=".8"/>',
  close:
    '<path d="m5 5 10 10M15 5 5 15"/>',
  logs:
    '<path d="M5.6 3h5.6L15.4 7.2v9.3a1.5 1.5 0 0 1-1.5 1.5H5.6a1.5 1.5 0 0 1-1.5-1.5V4.5A1.5 1.5 0 0 1 5.6 3Z"/><path d="M11 3v4.4h4.3"/><path d="M7.2 11h5.6M7.2 14h4"/>',
  data:
    '<ellipse cx="10" cy="5.4" rx="6" ry="2.3"/><path d="M4 5.4v9.2c0 1.3 2.7 2.3 6 2.3s6-1 6-2.3V5.4"/><path d="M4 10c0 1.3 2.7 2.3 6 2.3s6-1 6-2.3"/>',
  host:
    '<rect x="3" y="3.4" width="14" height="5.8" rx="1.5"/><rect x="3" y="10.8" width="14" height="5.8" rx="1.5"/><circle cx="6.2" cy="6.3" r=".7"/><circle cx="6.2" cy="13.7" r=".7"/>',
  pack:
    '<path d="m10 2.8 7 3.9v6.6l-7 3.9-7-3.9V6.7z"/><path d="m3 6.7 7 3.9 7-3.9"/><path d="M10 10.6v6.6"/>',
  project:
    '<path d="M3 6.2a1.7 1.7 0 0 1 1.7-1.7h3.1l1.8 2.2h6.7A1.7 1.7 0 0 1 18 8.4v6.9a1.7 1.7 0 0 1-1.7 1.7H4.7A1.7 1.7 0 0 1 3 15.3z"/>',
  core:
    '<rect x="5.5" y="5.5" width="9" height="9" rx="1.8"/><path d="M8 2.8v2.7M12 2.8v2.7M8 14.5v2.7M12 14.5v2.7M2.8 8h2.7M2.8 12h2.7M14.5 8h2.7M14.5 12h2.7"/>',
  clock:
    '<circle cx="10" cy="10" r="7"/><path d="M10 6v4.4l3 1.8"/>',
  shield:
    '<path d="M10 2.8 16 5v4.4c0 3.6-2.4 6.5-6 7.8-3.6-1.3-6-4.2-6-7.8V5z"/><path d="m7.4 10 1.8 1.8 3.4-3.6"/>',
  link:
    '<path d="M8.4 11.6a3.6 3.6 0 0 0 5.1 0l1.9-1.9a3.6 3.6 0 1 0-5.1-5.1L9 6"/><path d="M11.6 8.4a3.6 3.6 0 0 0-5.1 0L4.6 10.3a3.6 3.6 0 1 0 5.1 5.1l1.3-1.3"/>',
  file:
    '<path d="M5.6 3h5.6L15.4 7.2v9.3a1.5 1.5 0 0 1-1.5 1.5H5.6a1.5 1.5 0 0 1-1.5-1.5V4.5A1.5 1.5 0 0 1 5.6 3Z"/><path d="M11 3v4.4h4.3"/><path d="M7.2 10.6h5.6M7.2 13.4h4"/>'
};

// 旧调用名映射到同一套图形（不新增第二套图标）。
const ALIASES = {
  scan: 'refresh',
  cube: 'pack',
  db: 'data',
  chevron: 'chevron-down'
};

const attr = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * @param {string} name 图标名（见 docs/design-system.md §3.1）
 * @param {number} [size=16] 边长（px）
 * @param {string} [cls=''] 追加 class（基础 class 固定为 ico）
 * @returns {string} 完整内联 svg；未知名字返回 ''
 */
export function icon(name, size = 16, cls = '') {
  const key = ALIASES[name] || name;
  const body = ICONS[key];
  if (!body) return '';
  const px = Number.isFinite(Number(size)) && Number(size) > 0 ? Math.round(Number(size)) : 16;
  const extra = String(cls || '').trim();
  const className = extra ? `ico ${extra}` : 'ico';
  return `<svg class="${attr(className)}" viewBox="0 0 20 20" width="${px}" height="${px}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

/** 测试/调试用：可用的图标名（含别名）。 */
export const ICON_NAMES = Object.freeze([...Object.keys(ICONS), ...Object.keys(ALIASES)]);
