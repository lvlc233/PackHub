// 纯渲染。工作台试读与 pal book 的离线阅读页共享任务图、条件与任务正文。
import type { BookView, BookStageView, BookEvidence } from '@packhub/kernel';
import { readerStyle } from './book-style.ts';

export { readerStyle };

function esc(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function chapterName(track?: string): string {
  return !track || track === 'main' ? '主线' : track === 'side' ? '支线' : track;
}

export function evidenceText(item: BookEvidence): string {
  const keys = item.contains?.length ? `，含「${item.contains.join('」「')}」` : '';
  return `${item.path}（至少 ${item.minBytes ?? 1} 字节${keys}）`;
}

export function chapters(view: BookView) {
  const groups = new Map<string, BookStageView[]>();
  for (const task of view.stages) {
    const name = chapterName(task.track);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(task);
  }
  return [
    { name: '全图', tasks: view.stages },
    { name: '关键目标', tasks: view.stages.filter((s) => s.key) },
    { name: '现在可做', tasks: view.stages.filter((s) => view.available.includes(s.id)) },
    ...[...groups].map(([name, tasks]) => ({ name, tasks })),
  ];
}

export function chapterTabs(view: BookView, tab: number): string {
  return `<nav class="qb-tabs" aria-label="任务视图和章节">${chapters(view).map(({ name, tasks }, i) => {
    if (!tasks.length) return '';
    const count = i === 2 ? tasks.length : `${tasks.filter((s) => s.status === 'done').length}/${tasks.length}`;
    return `<button type="button" data-q-tab="${i}" aria-pressed="${i === tab}">${esc(name)} <small>${count}</small></button>`;
  }).join('')}</nav>`;
}

function stateOf(task: BookStageView) {
  return task.status === 'done' ? 'done' : task.blockedBy.length ? 'locked' : 'ready';
}

function label(task: BookStageView) {
  if (task.status === 'done') return '已完成';
  if (task.blockedBy.length) return `缺 ${task.blockedBy.length} 项`;
  return task.status === 'current' ? '推荐' : '可做';
}

function node(task: BookStageView, selected: string, position = ''): string {
  const name = chapterName(task.track);
  return `<button type="button" class="qb-node" data-q-id="${esc(task.id)}" data-state="${stateOf(task)}" aria-pressed="${task.id === selected}" title="${esc(task.title)}"${position}>
    <span class="qb-caption"><span>${esc(name)}</span><small>${label(task)}</small></span>
    <strong><i aria-label="${task.key ? '关键目标' : '任务'}">${task.status === 'done' ? '✓' : task.key ? '★' : '◇'}</i><span>${esc(task.title)}</span></strong>
  </button>`;
}

// 只按显式前置分列。独立入口另排，章节内跨章的前置仍能从正文点回。
export function taskMap(tasks: BookStageView[], selected: string): string {
  const ids = new Set(tasks.map((s) => s.id));
  const links = tasks.flatMap((s) => (s.requires ?? []).filter((id) => ids.has(id)).map((id) => [id, s.id] as const));
  const linked = new Set(links.flat());
  const free = tasks.filter((s) => !linked.has(s.id));
  const pending = tasks.filter((s) => linked.has(s.id));
  const columns: BookStageView[][] = [];
  const placed = new Set<string>();
  while (pending.length) {
    const ready = pending.filter((s) => s.requires?.every((id) => !ids.has(id) || placed.has(id)) !== false);
    // 编辑中的草稿可能暂时有环；仍然能点选并修正。
    if (!ready.length) { free.push(...pending); break; }
    columns.push(ready);
    for (const task of ready) placed.add(task.id);
    for (let i = pending.length - 1; i >= 0; i--) if (placed.has(pending[i]!.id)) pending.splice(i, 1);
  }
  // 把跨多列的起点靠近它最早的后续，减少折返。独立任务优先放在空位。
  const ranks = new Map<string, number>();
  for (let j = columns.length - 1; j >= 0; j--) {
    for (const task of columns[j]!) {
      const next = task.leadsTo.filter((id) => ranks.has(id)).map((id) => ranks.get(id)!);
      ranks.set(task.id, next.length ? Math.min(...next) - 1 : j);
    }
  }
  const compact = columns.map((): BookStageView[] => []);
  for (const task of columns.flat()) compact[ranks.get(task.id)!]!.push(task);
  const w = 144, h = 78, dx = w + 36, dy = h + 22;
  const width = compact.length * dx - 36;
  const rows = Math.max(0, ...compact.map((c) => c.length));
  // 同列内有前置的任务靠近来源；没有前置的入口保持作者的相对顺序。
  for (const col of compact) {
    col.sort((a, b) => Number(!a.requires?.length) - Number(!b.requires?.length));
    while (free.length && col.length < rows) col.push(free.shift()!);
  }
  const height = rows * dy - 4;
  const coords = new Map<string, { x: number; y: number }>();
  const nodes = compact.map((col, j) => col.map((s, i) => {
    const x = j * dx;
    const parents = (s.requires || []).map((id) => coords.get(id)).filter((p) => !!p);
    const mean = parents.reduce((sum, p) => sum + p.y, 0) / parents.length;
    const y = col.length === 1 && parents.length ? mean - h / 2 : 11 + i * dy;
    coords.set(s.id, { x, y: y + h / 2 });
    return node(s, selected, ` style="left:${x}px;top:${y}px;width:${w}px;height:${h}px"`);
  }).join('')).join('');
  const edges = links.map(([from, to]) => {
    const a = coords.get(from), b = coords.get(to);
    if (!a || !b) return '';
    const x = a.x + w, y = a.y;
    const d = b.x - a.x === dx
      ? `M${x} ${y} C${x + 20} ${y} ${b.x - 20} ${b.y} ${b.x} ${b.y}`
      : `M${x} ${y} h12 V4 H${b.x - 12} V${b.y} H${b.x}`;
    return `<path d="${d} M${b.x - 6} ${b.y - 4} l5 4 -5 4" data-from="${esc(from)}" data-to="${esc(to)}" class="${from === selected || to === selected ? 'active' : ''}"/>`;
  }).join('');
  return `<div class="qb-map">${nodes ? `<div class="qb-graph" style="width:${width}px;height:${height}px">
    <svg aria-hidden="true" width="${width}" height="${height}">${edges}</svg>${nodes}</div>` : ''}
    ${nodes && free.length ? '<p class="qb-independent">独立任务</p>' : ''}
    ${free.length ? `<div class="qb-free">${free.map((s) => node(s, selected)).join('')}</div>` : ''}
    ${tasks.length ? '' : '还没有任务，添加一个想让读者达成的目标。'}</div>`;
}

export function taskDetail(view: BookView, task: BookStageView, preview = false): string {
  const byId = new Map(view.stages.map((s) => [s.id, s]));
  function related(title: string, ids: string[] = []) {
    if (!ids.length) return '';
    return `<h4>${title}</h4><div class="qb-links">${ids.map((id) => {
      const other = byId.get(id);
      if (!other) return '';
      return `<button type="button" data-q-id="${esc(id)}">${other.status === 'done' ? '✓ ' : ''}${esc(other.title)} ↗</button>`;
    }).join('')}</div>`;
  }
  const state = stateOf(task);
  const finish = task.evidence?.length ? 'advance' : 'confirm';
  const bookArg = view.book && /^[a-z][a-z0-9-]*$/.test(view.book) ? ` --book ${view.book}` : '';
  const action = `pal book ${finish} ${task.id}${bookArg}`;
  const prompt = `请协助我完成「${task.title}」。先用 pal book show ${task.id}${bookArg} --json 查看任务要求，按本包的做法和资源处理。只做这项任务，缺少材料先问我，人工确认由我决定。`;
  return `<div class="qb-info">
    <div class="qb-kicker">${task.key ? '★ 关键目标 · ' : ''}${esc(chapterName(task.track))} · ${label(task)}</div>
    <h3>${esc(task.title)}</h3>${task.purpose ? `<p>${esc(task.purpose)}</p>` : ''}
    ${related('还需要完成', task.blockedBy)}
    ${task.next ? `<h4>怎么做</h4><p>${esc(task.next)}</p>` : ''}
    ${task.resources?.length ? `<h4>用到的包内资源</h4><div class="qb-links">${task.resources.map((id) => `<code>${esc(id)}</code>`).join('')}</div>` : ''}
    <h4>完成条件</h4>${task.criterion ? `<p>${esc(task.criterion)}</p>` : ''}
    ${task.evidence?.length ? task.evidence.map((item) => `<p><code>${esc(evidenceText(item))}</code></p>`).join('') : '<p>由你确认结果。</p>'}
    ${state === 'done' ? `<p>✓ ${preview ? '试读已完成' : task.by === 'confirm' ? '人工确认' : '证据核实'}</p>` : ''}
    ${state === 'ready' ? `<div class="qb-actions">${preview ? '<button type="button" class="qb-primary" data-q-finish>模拟完成</button>' : ''}
      <button type="button" data-q-copy="${esc(prompt)}">复制给 AI</button></div>
      ${preview ? '' : `<p>${finish === 'confirm' ? '确认满意后运行' : '检查产物并记录进度'} <code>${esc(action)}</code></p>`}` : ''}
    ${related('已满足的前置', task.requires?.filter((id) => view.done.includes(id)))}
    ${related('关联后续', task.leadsTo)}
  </div>`;
}

// 进度来自 CLI。离线页只切换已转义的正文和地图，不执行包里的字符串。
const readerScript = `
const all = (sel) => [...document.querySelectorAll(sel)];
function choose(id, tab) {
  const maps = all('[data-map]');
  if (!maps[tab].querySelector('[data-q-id="' + id + '"]')) tab = 0;
  maps.forEach((el, i) => el.hidden = i !== tab);
  all('[data-q-tab]').forEach(el => el.setAttribute('aria-pressed', String(Number(el.dataset.qTab) === tab)));
  all('.qb-node').forEach(el => el.setAttribute('aria-pressed', String(el.dataset.qId === id)));
  all('[data-from]').forEach(el => el.classList.toggle('active', [el.dataset.from, el.dataset.to].includes(id)));
  all('[data-detail]').forEach(el => el.hidden = el.dataset.detail !== id);
  maps[tab].querySelector('[aria-pressed="true"]')?.scrollIntoView({block:'nearest', inline:'nearest'});
}
document.addEventListener('click', async (e) => {
  const el = e.target.closest('button');
  if (!el) return;
  const {qId, qTab, qCopy} = el.dataset;
  if (qId) choose(qId, Number(document.querySelector('[data-map]:not([hidden])').dataset.map));
  if (qTab) choose(all('[data-map]')[Number(qTab)].querySelector('.qb-node').dataset.qId, Number(qTab));
  if (qCopy) {
    try { await navigator.clipboard.writeText(qCopy); el.textContent = '已复制'; }
    catch { window.prompt('复制这段任务说明', qCopy); }
  }
});
`;

export function renderHtml(view: BookView): string {
  const selected = view.current ?? view.stages[0]?.id ?? '';
  const title = esc(view.title ?? '任务书');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{font:14px/1.6 system-ui,sans-serif;background:#f6f4ee;color:#22241f;margin:5vh auto;padding:0 3vw;max-width:1160px}
h1{font-size:26px;margin:0}footer{margin:18px 0;color:#66665d;font-size:12px}
${readerStyle}</style></head><body>
<header><h1>${title}</h1>${view.about ? `<p>${esc(view.about)}</p>` : ''}
<p>当前进度 ${view.done.length} / ${view.total}${view.complete ? ' · 全部阶段已完成，要不要开新会话？' : ''}</p></header>
<main class="qb">${chapterTabs(view, 0)}<div class="qb-layout">
<div class="qb-board">${chapters(view).map(({ tasks }, i) => `<section data-map="${i}"${i ? ' hidden' : ''}>${taskMap(tasks, selected)}</section>`).join('')}</div>
<aside class="qb-side" aria-live="polite">${view.stages.map((s) => `<article data-detail="${esc(s.id)}"${selected !== s.id ? ' hidden' : ''}>${taskDetail(view, s)}</article>`).join('')}</aside>
</div></main><footer>本页是本机进度快照。记录进度后，重新运行 pal book 并刷新页面。</footer>
<script type="module">${readerScript}</script></body></html>`;
}
