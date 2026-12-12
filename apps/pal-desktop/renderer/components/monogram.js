// 身份标记：取代旧版随机几何封面（docs/design-system.md §3.2）。
// 纯函数、确定性、不碰 DOM、不联网、不随机；只产出一个 span.tile 字符串。
//
// monogram(harness, { size }) → <span class="tile" data-harness="dsh" data-size="md" aria-hidden="true">DS</span>
// 名称由旁边的文本承担，标记本身是装饰（aria-hidden）。

const MARKS = {
  dsh: 'DS',
  'claude-code': 'CC',
  codex: 'CX',
  opencode: 'OC',
  workbody: 'WB',
  hermes: 'HM',
  antigravity: 'AG'
};

const SIZES = new Set(['sm', 'md', 'lg']);

const attr = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * @param {string} harness 宿主 id（保留原始值写进 data-harness）
 * @param {{ size?: 'sm'|'md'|'lg' }} [options] 尺寸档：sm 20 / md 24 / lg 32（CSS 按 data-size 实现）
 * @returns {string} 内联 span.tile
 */
export function monogram(harness, { size = 'md' } = {}) {
  const raw = harness === null || harness === undefined ? '' : String(harness);
  const key = raw.trim().toLowerCase();
  let mark = MARKS[key];
  if (!mark) {
    const letters = key.replace(/[^a-z0-9]/g, '').slice(0, 2).toUpperCase();
    mark = letters || '?';
  }
  const dim = SIZES.has(size) ? size : 'md';
  return `<span class="tile" data-harness="${attr(raw)}" data-size="${dim}" aria-hidden="true">${mark}</span>`;
}
