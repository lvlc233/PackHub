/* PackHub 工作台 · 客户端 v3
 * 包页是常驻画布：资源在包页里就地展开，关系面板按需出现。
 * 只 fetch + 渲染；写盘与推导在服务端。
 */
'use strict';

const S = {
  pack: null, nodes: [], remotes: [], parts: [], edits: [], adjust: {}, built: null,
  preview: { content: '', files: [] }, issues: [], authorNotes: '', peek: '',
  // 任务书：服务端读好的书部件（kind: book）；编辑草稿留在浏览器，保存走 /api/book/save。
  books: [], bookPart: '', bookEdit: false, bookDraft: null, bookError: '', bookPackKey: '',
  open: null,    // {type:'part'|'plain', id?, path?}
  text: '', origin: '', draft: null, tab: 'edit', originOpen: false, saveError: '', lastFile: null,
  dirty: false,
  expanded: new Set(),
  filter: '',
  relation: false,
  expandedParts: new Set(),
  library: [],
  highlightLib: '',
  packView: 'capability',
  selectedPart: '',
  section: 'resources',
  noteDrafts: new Map(),
  runway: null,
  upstream: null,
  resourceQuery: '',
  resourceKind: 'all',
  resourceFilter: '',
  agentTab: 'instruction',
  agentHost: (typeof localStorage !== 'undefined' && localStorage.getItem('packhub-agent-host')) || 'dsh',
  busy: null,
  composing: false,
  evidence: {},
  addDrawer: false,
  drawerQuery: '',
  sideTab: 'library',
  selectedDir: '',
  opened: [],
  libraryError: false,
  libTag: '',
  libSort: 'recent',
  libSelection: [],
  importPath: '',
  importKind: '',
  importing: false,
  // 统一导入卡片的状态：拖入压缩包 → 预览候选 → 勾选 → 一次导入。
  // target: 'library' = 加进资源库；'pack' = 直接进当前包。
  importDraft: { target: 'pack', source: '', token: '', name: '', candidates: [], picks: [], notes: [], fileCount: 0, phase: 'idle', error: '' },
  page: 'home',
  fromHome: false,
  routeReady: false,
  // 仓库页：围绕一个当前仓库的档案视图；公开/私有是这个仓库的属性，不再是并列切换。
  registry: { path: '', visibility: 'public', entries: [], loaded: false, error: '', policyError: '', generatedAt: '' },
  registryConfigs: [],
  registryQuery: '',
  registryEntry: '',
  packs: [],
  sheetOpen: false,
  importQuery: '',
  libFilter: 'all',
  compareOn: false,
  originOn: false,
  activeFile: '',
  saveFailed: false,
  heroZip: 0,
};

const $ = (sel) => document.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const METRIC_KEY = 'packhub-metrics';
function track(name, extra = {}) {
  try {
    const list = JSON.parse(localStorage.getItem(METRIC_KEY) || '[]');
    list.push({ name, at: Date.now(), ...extra });
    localStorage.setItem(METRIC_KEY, JSON.stringify(list.slice(-1000)));
  } catch { /* 私密模式就不记 */ }
}
function metricsSummary() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(METRIC_KEY) || '[]'); } catch { list = []; }
  const count = (n) => list.filter((e) => e.name === n).length;
  const durations = list.filter((e) => e.name === 'publish_ok' && Number(e.ms)).map((e) => Number(e.ms)).sort((a, b) => a - b);
  const median = durations.length ? durations[Math.floor(durations.length / 2)] : 0;
  return {
    opens: count('app_open'), packs: count('pack_open'), edits: count('edit_open'),
    imports: count('import_ok'), saveFails: count('save_fail'),
    publishes: count('publish_ok'), publishFails: count('publish_fail'),
    restores: count('restore_ok'), forks: count('fork_ok'), medianPublishMs: median,
  };
}
window.packhubMetrics = metricsSummary;
track('app_open');


function toast(message, error) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('error', !!error);
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 2600);
}
async function api(path, options) {
  const response = await fetch(path, { ...(options || {}), headers: { 'content-type': 'application/json', ...(options && options.headers ? options.headers : {}) } });
  let data = {};
  try { data = await response.json(); } catch { data = {}; }
  return { status: response.status, data };
}
const nodeOf = (path) => S.nodes.find((n) => n.path === path) || null;
const partOf = (id) => S.parts.find((p) => p.id === id) || null;
const isDirPart = (part) => part && (part.kind === 'skill' || part.kind === 'command');
const edited = (id) => S.edits.some((e) => e.part === id);
const ROLE = { book: '任务书', skill: '技能', doc: '资料', config: '配置', command: '命令', mcp: 'MCP', plain: '文件', intent: '清单', dir: '目录' };

/* ---------- 树 ---------- */
function treeModel() {
  const map = new Map();
  for (const node of S.nodes) map.set(node.path, { ...node, children: [] });
  const roots = [];
  for (const node of map.values()) {
    const parent = node.path.includes('/') ? node.path.slice(0, node.path.lastIndexOf('/')) : '';
    if (parent && map.has(parent)) map.get(parent).children.push(node);
    else roots.push(node);
  }
  const sort = (list) => {
    list.sort((a, b) => (a.type === b.type ? a.path.localeCompare(b.path) : a.type === 'dir' ? -1 : 1));
    for (const node of list) sort(node.children);
  };
  sort(roots);
  return roots;
}
const visible = (node) => !S.filter
  || node.path.toLowerCase().includes(S.filter.toLowerCase())
  || node.children.some(visible);

function openPath() {
  if (!S.open) return '';
  if (S.open.type === 'plain') return S.open.path;
  const part = partOf(S.open.id);
  if (!part) return '';
  if (isDirPart(part)) return S.activeFile ? `${part.from.slice(2)}/${S.activeFile}` : part.from.slice(2);
  return part.from.slice(2);
}

function renderPackTree() {
  const roots = treeModel();
  const resList = S.parts.length ? `<div class="side-res"><div class="side-res-head"><span>资源</span><button type="button" data-add-drawer title="添加资源">+</button></div>${S.parts.map((p) => `<div class="side-res-row" data-part="${esc(p.id)}" tabindex="0" role="button"><span>${esc(p.displayName || p.id)}</span><i>${esc(ROLE[p.kind] || p.kind)}</i></div>`).join('')}</div>` : '';
  if (S.page === 'edit' && S.open) { $('#tree').innerHTML = resList || '<div class="sg-empty">还没有资源</div>'; return; }
  if (S.page === 'edit' && !S.open) { $('#tree').innerHTML = resList || '<div class="sg-empty">还没有资源</div>'; return; }
  const lines = [];
  const current = openPath();
  let firstNode = true;
  const walk = (nodes, depth) => {
    for (const node of nodes) {
if (!visible(node)) continue;
const dir = node.type === 'dir';
const open = S.expanded.has(node.path);
const part = node.partId ? partOf(node.partId) : null;
const selected = dir ? S.selectedDir === node.path : current === node.path;
const ancestor = dir && current.startsWith(node.path + '/');
const rel = node.partId && part && isDirPart(part) && node.path.startsWith(part.from.slice(2) + '/')
  ? node.path.slice(part.from.slice(2).length + 1)
  : '';
const modified = node.partId
  ? (dir ? edited(node.partId) : S.edits.some((e) => e.part === node.partId && (e.file ?? (part.files && part.files[0] ? part.files[0].path : '')) === rel))
  : false;
lines.push(`<div class="tree-node ${dir ? 'dir' : ''} ${selected ? 'selected' : ''} ${ancestor ? 'ancestor' : ''}" data-path="${esc(node.path)}" tabindex="${selected || (firstNode && !current) ? '0' : '-1'}" role="treeitem"${dir ? ` aria-expanded="${open}"` : ''} style="padding-left:${8 + depth * 14}px">
  <span class="twist ${open ? 'open' : ''}">${dir ? '›' : ''}</span>
  <span class="label">${esc(node.path.split('/').pop())}</span>
  ${part && dir ? `<span class="role">${ROLE[part.kind] || part.kind}</span>` : ''}
  ${modified ? '<span class="mod-dot" title="有本地改动"></span>' : ''}
</div>`);
firstNode = false;
if (dir && open) walk(node.children, depth + 1);
    }
  };
  walk(roots, 0);
  $('#tree').innerHTML = resList + (lines.join('') || '<div class="sg-empty">还没有文件</div>');
  const active = document.querySelector('#tree .tree-node.selected');
  if (active) active.scrollIntoView({ block: 'nearest' });
}

function draftKey() {
  if (!S.open || !S.pack) return '';
  const id = S.open.type === 'part' ? S.open.id : S.open.path;
  return `packhub-draft:${S.pack.name}:${id}`;
}
function draftAtKey() { return `${draftKey()}:at`; }
function markDraft() {
  try { localStorage.setItem(draftAtKey(), String(Date.now())); } catch { /* 私密模式就不存 */ }
}
function draftStamp() {
  try {
    const at = Number(localStorage.getItem(draftAtKey()) || 0);
    return at ? `（${new Date(at).toLocaleTimeString()}）` : '';
  } catch { return ''; }
}
function fileKey() {
  if (!S.open) return '';
  return S.open.type === 'part' ? S.open.id + ':' + (S.activeFile || '') : 'plain:' + S.open.path;
}
function rememberOpen() {
  const key = fileKey();
  if (key && !S.opened.includes(key)) S.opened.push(key);
}

function setSideTab(tab) {
  S.sideTab = tab;
  renderTree();
}

function renderTree() {
  renderPackTree();
}

function renderRemotes() {
  $('#remotes').innerHTML = S.remotes.map((r) => `<div class="remote">
    <span class="mono">${esc(r.id)}</span><span class="muted">${esc(r.kind)}</span>
    <button class="icon-btn" type="button" data-remote-delete="${esc(r.id)}" aria-label="移除">×</button>
  </div>`).join('');
}

/* ---------- 包页 ---------- */
function frontmatter(text) {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { prefix: '', attrs: [], body: text };
  const attrs = m[1].split(/\r?\n/).filter((line) => /^[A-Za-z0-9_-]+:\s/.test(line)).map((line) => {
    const at = line.indexOf(':');
    return [line.slice(0, at), line.slice(at + 1).trim()];
  });
  return { prefix: m[0], attrs, body: text.slice(m[0].length) };
}

function langOf(path) {
  const ext = (path.match(/\.[^.]+$/) || [''])[0].toLowerCase();
  if (ext === '.md') return 'Markdown';
  if (ext === '.json') return 'JSON';
  if (ext === '.yaml' || ext === '.yml') return 'YAML';
  if (['.mjs', '.cjs', '.js'].includes(ext)) return 'JavaScript';
  if (ext === '.py') return 'Python';
  if (ext === '.sh') return 'Shell';
  return '文本';
}

function mdRender(text) {
  const inline = (s) => s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, label, href) => /^(https?:|mailto:|#|\/|\.\/)/.test(href) ? `<a href="${href}" rel="noreferrer">${label}</a>` : label);
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  let html = '';
  let para = [];
  let list = null;
  let fence = null;
  const flushPara = () => {
    if (!para.length) return;
    html += `<p>${inline(esc(para.join(' ')))}</p>`;
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    html += `<${list.type}>${list.items.map((item) => `<li>${inline(esc(item))}</li>`).join('')}</${list.type}>`;
    list = null;
  };
  for (const line of lines) {
    if (fence !== null) {
      if (/^```/.test(line)) { html += `<pre><code>${esc(fence.join('\n'))}</code></pre>`; fence = null; }
      else fence.push(line);
      continue;
    }
    if (/^```/.test(line)) { flushPara(); flushList(); fence = []; continue; }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushPara(); flushList();
      const level = heading[1].length;
      html += `<h${level}>${inline(esc(heading[2]))}</h${level}>`;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      flushPara();
      if (!list || list.type !== 'ul') { flushList(); list = { type: 'ul', items: [] }; }
      list.items.push(line.replace(/^\s*[-*]\s+/, ''));
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      flushPara();
      if (!list || list.type !== 'ol') { flushList(); list = { type: 'ol', items: [] }; }
      list.items.push(line.replace(/^\s*\d+\.\s+/, ''));
      continue;
    }
    if (/^>\s?/.test(line)) {
      flushPara(); flushList();
      html += `<blockquote>${inline(esc(line.replace(/^>\s?/, '')))}</blockquote>`;
      continue;
    }
    if (/^\s*$/.test(line)) { flushPara(); flushList(); continue; }
    flushList();
    para.push(line.trim());
  }
  flushPara(); flushList();
  if (fence !== null) html += `<pre><code>${esc(fence.join('\n'))}</code></pre>`;
  return html;
}

/* 编辑面：CodeMirror 6（开源），挂载与销毁 */
let cm = null;
function editorKey() {
  if (!S.open) return '';
  const id = S.open.type === 'part' ? S.open.id : S.open.path;
  return `${S.open.type}:${id}`;
}
function docFromState() {
  const isPlain = S.open.type === 'plain';
  const raw = S.text;
  if (isPlain) return raw;
  return frontmatter(raw).body;
}
function mountEditor() {
  if (S.compareOn) return;
  const host = document.querySelector('[data-editor]');
  if (!host || !window.PackHubEditor || !S.open) return;
  const key = editorKey();
  if (cm && key === S.editorKey) {
    // 宿主是每次 render 新建的：把编辑器 dom 搬过去，保留撤销栈/选区/滚动
    if (!host.contains(cm.dom)) { host.appendChild(cm.dom); cm.remeasure?.(); }
    return;
  }
  if (cm) { cm.destroy(); cm = null; }
  const isPlain = S.open.type === 'plain';
  const part = isPlain ? null : partOf(S.open.id);
  const path = isPlain ? S.open.path : (isDirPart(part) && S.activeFile ? `${part.from.slice(2)}/${S.activeFile}` : part.from.slice(2));
  const doc = S.draft === null ? docFromState() : S.draft;
  const posEl = document.querySelector('[data-pos]');
  const previewEl = document.querySelector('[data-preview]');
  if (previewEl) previewEl.innerHTML = mdRender(doc);
  S.editorKey = key;
  cm = window.PackHubEditor.mount(host, {
    doc,
    language: langOf(path),
    onChange(value) {
if (S.suppressChange) return;
S.draft = value;
const saved = document.querySelector('[data-saved]');
if (saved) saved.textContent = '未保存';
const preview = document.querySelector('[data-preview]');
if (preview) preview.innerHTML = mdRender(value);
if (S.peek === 'diff') schedulePeekRender();
scheduleSave();
    },
    onCursor(line, column) {
if (posEl) posEl.textContent = `行 ${line} · 列 ${column}`;
    },
    onSave() {
clearTimeout(saveTimer);
saveOpen(true).then((ok) => { if (ok) toast('已保存'); });
    },
  });
}
function destroyEditor() {
  if (cm) { cm.destroy(); cm = null; }
  S.editorKey = '';
}

function libraryGroups(kindFilter, query) {
  const groups = [['skill', '技能'], ['doc', '资料'], ['command', '命令'], ['config', '配置']];
  return groups.map(([k, label]) => {
    const list = (S.library || []).filter((i) => i.kind === k
      && (!kindFilter || k === kindFilter)
      && (!query || i.id.toLowerCase().includes(String(query).toLowerCase())));
    if (!list.length) return '';
    return `<div class="lib-group"><div class="lib-head">${label}</div>
      ${list.map((i) => {
        const inPack = S.parts.some((p) => p.id === i.id && p.kind === i.kind);
        return `<button type="button" class="lib-item ${inPack ? 'in-pack' : ''}" data-lib-add="${esc(i.id)}" data-lib-kind="${esc(i.kind)}" ${inPack ? 'data-in-pack="1"' : ''}>
          <span class="lib-name">${esc(i.id)}</span><span class="lib-act">${inPack ? '已在包内' : '加入'}</span>
        </button>`;
      }).join('')}</div>`;
  }).join('');
}

/* 统一导入卡片：三处入口共用这一份渲染与状态，只有 target 不同。
 * 默认态只有「拖进来」与「填来源」两个动作；识别后才渐进展开候选清单。
 */
function importCard(target = 'pack') {
  const d = S.importDraft;
  d.target = target;
  const ready = d.phase === 'ready';
  const busy = d.phase === 'busy';
  const candidates = d.candidates.map((c, i) => {
    const on = d.picks.includes(i);
    const bad = (c.issues || []).some((x) => x.severity === 'error');
    return `<label class="import-candidate ${bad ? 'bad' : ''}">
      <input type="checkbox" data-import-pick="${i}" ${on ? 'checked' : ''} />
      <span class="import-candidate-kind">${esc(c.kind === 'command' ? 'CLI' : (ROLE[c.kind] || c.kind))}</span>
      <span class="import-candidate-id">${esc(c.id || '?')}</span>
      <span class="import-candidate-from mono">${esc(c.from || '')}</span>
      ${c.conflict ? '<span class="import-candidate-conflict">落点已存在</span>' : ''}
      ${bad ? `<span class="import-candidate-issue">${esc(c.issues.find((x) => x.severity === 'error')?.message || '有问题')}</span>` : ''}
    </label>`;
  }).join('');
  return `<div class="import-card" data-import-card="${target}">
    <div class="import-card-head">
      <h2>${target === 'library' ? '加进资源库' : '导入到这个包'}</h2>
      <span class="section-note">${target === 'library' ? '拖进来，或填来源' : '先入资源库，再用进这个包'}</span>
    </div>
    <div class="drop-zone" data-drop="archive"><span>把文件、文件夹或压缩包拖到这里<span class="drop-sub">.zip / .rar 会先展开再让你挑</span></span></div>
    <div class="import-source-row">
      <input class="input" id="import-source" data-suggestion placeholder="本机路径、npx skills add …、npm:包、github:owner/repo" value="${esc(d.source)}" />
      <button class="btn btn-ghost btn-small" type="button" data-import-identify ${busy ? 'disabled' : ''}>识别</button>
    </div>
    ${d.error ? `<div class="import-error" role="alert">${esc(d.error)}</div>` : ''}
    ${ready ? `<div class="import-candidates">
      <div class="import-candidates-head"><span>${d.candidates.length} 个候选</span>${d.fileCount ? `<span class="section-note">展开 ${d.fileCount} 个文件</span>` : ''}</div>
      ${candidates || '<div class="attr-hint">没有识别得出资源</div>'}
      ${(d.notes || []).length ? `<div class="import-notes">${d.notes.map((n) => esc(n)).join(' · ')}</div>` : ''}
      <div class="row import-card-actions">
        <button class="btn btn-ghost" type="button" data-import-cancel>取消</button>
        <button class="btn btn-primary" type="button" data-import-confirm ${d.picks.length ? '' : 'disabled'}>导入 ${d.picks.length || ''}</button>
      </div>
    </div>` : ''}
  </div>`;
}

function importView() {
  return `<div class="import-view">
    <div class="import-head">
      <div><h1>导入资源</h1><p class="tagline">从资源库拿，或从本机拿。外部资源会先入资源库，再落到这个包。</p></div>
      <button class="btn btn-ghost btn-small" type="button" data-import-close>关闭</button>
    </div>
    <div class="import-cols">
      <section class="import-col">
        <div class="import-col-head"><h2>资源库</h2><span class="section-note">${(S.library || []).length} 个</span></div>
        <input id="import-search" class="input" type="search" placeholder="搜资源" value="${esc(S.importQuery)}" />
        <div class="lib-list">${libraryGroups(S.importKind, S.importQuery) || '<div class="attr-hint">资源库是空的，或没有匹配。</div>'}</div>
      </section>
      <section class="import-col"><div data-import-slot>${importCard('pack')}</div></section>
    </div>
  </div>`;
}

/** 只重画导入卡片，保持页面其余状态与滚动位置。 */
function rerenderImportCard() {
  const host = document.querySelector('[data-import-slot]');
  if (!host) { render(); return; }
  host.innerHTML = importCard(S.importDraft.target);
  track('import_preview');
}

function resetImportDraft(target = 'pack') {
  const old = S.importDraft;
  if (old?.token) api('/api/archive/cancel', { method: 'POST', body: JSON.stringify({ token: old.token }) }).catch(() => {});
  S.importDraft = { target, source: '', token: '', name: '', candidates: [], picks: [], notes: [], fileCount: 0, phase: 'idle', error: '' };
}

const LIB_KINDS = { skill: '技能', doc: '资料', command: '命令', config: '配置', other: '其他' };

function libraryTags() {
  const tags = new Set();
  for (const item of S.library || []) for (const tag of item.tags || []) tags.add(tag);
  return [...tags].sort();
}

function libraryItems() {
  const q = String(S.importQuery || '').toLowerCase();
  const items = (S.library || []).filter((i) => (S.libFilter === 'all' || i.kind === S.libFilter)
    && (!S.libTag || (i.tags || []).includes(S.libTag))
    && (!q || i.id.toLowerCase().includes(q) || String(i.displayName || '').toLowerCase().includes(q) || String(i.source || '').toLowerCase().includes(q)
      || String(i.description || '').toLowerCase().includes(q) || (i.tags || []).some((tag) => tag.includes(q))));
  const byName = (a, b) => a.id.localeCompare(b.id);
  const byUsed = (a, b) => (b.usedBy || []).length - (a.usedBy || []).length || byName(a, b);
  if (S.libSort === 'name') items.sort(byName);
  else if (S.libSort === 'used') items.sort(byUsed);
  else items.sort((a, b) => String(b.addedAt || '').localeCompare(String(a.addedAt || '')) || byName(a, b));
  return items;
}

function libraryCards(items) {
  if (!items.length && S.library.length) {
    return '<div class="library-empty"><p>没有匹配的资源。</p><button type="button" class="btn btn-ghost" data-reset-library>清空筛选</button></div>';
  }
  if (!items.length) {
    return `<div class="library-empty"><p>这里还没有资源。</p><button class="btn btn-primary" type="button" data-lib-add-open>添加资源</button><span>本机文件夹、npm 包或 GitHub 仓库都可以。</span></div>`;
  }
  return `<div class="library-grid">${items.map((i) => {
    const desc = String(i.description || '').replace(/^---\s*/, '').trim();
    const hit = S.highlightLib === `${i.kind}:${i.id}`;
    const key = `${i.kind}:${i.id}`;
    const picked = S.libSelection.includes(key);
    return `<article class="library-card ${hit ? 'hit' : ''}${picked ? ' selected' : ''}" data-lib-open="${esc(key)}" data-lib-kind="${esc(i.kind)}" data-lib-id="${esc(i.id)}">
      <div class="library-card-top"><label class="lib-check"><input type="checkbox" data-lib-select="${esc(key)}" ${picked ? 'checked' : ''} aria-label="选择 ${esc(i.id)}" /></label><span class="library-kind">${esc(LIB_KINDS[i.kind] || i.kind)}</span><span class="library-used">${i.usedBy && i.usedBy.length ? `用于 ${i.usedBy.length} 个包` : '未使用'}</span></div>
      <h3 class="library-name"><button type="button" title="${esc(i.id)}">${esc(i.displayName || i.id)}</button>${i.displayName ? `<button class="pw-rename" type="button" data-rename="library:${esc(i.id)}" title="改名">改名</button>` : ''}</h3>
      <p class="library-desc">${esc(desc && desc !== '{' ? desc : i.displayName ? i.id : '')}</p>
      <div class="library-tags">${(i.tags || []).map((tag) => `<button type="button" class="lib-tag" data-lib-tag-filter="${esc(tag)}">${esc(tag)}</button>`).join('')}<button type="button" class="lib-tag-add" data-lib-tag-edit="${esc(key)}" aria-label="编辑标签">＋ 标签</button></div>
      <div class="library-card-foot">
        <span class="library-source mono" title="${esc(i.source || '')}">${esc(i.source || '本机')}</span>
        <span class="library-open-hint go" aria-hidden="true">↗</span>
      </div>
    </article>`;
  }).join('')}
  </div>`;
}

function fileRole(f) {
  const base = String(f).split('/').pop();
  if (/^SKILL\.md$/i.test(base)) return '入口';
  if (/^index\.(mjs|js|cjs)$/i.test(base)) return '入口';
  if (/^package\.json$/i.test(base)) return '清单';
  if (/^readme\.md$/i.test(base)) return '说明';
  if (/\.md$/i.test(base)) return '说明';
  return '';
}

function orderedFiles(item) {
  const score = (f) => {
    const base = String(f).split('/').pop();
    if (/^SKILL\.md$/i.test(base) || /^index\.(mjs|js|cjs)$/i.test(base)) return 0;
    if (/^package\.json$/i.test(base)) return 2;
    if (/^readme\.md$/i.test(base)) return 3;
    return 1;
  };
  return [...(item.files || [])].sort((a, b) => score(a) - score(b) || String(a).localeCompare(String(b)));
}

function buildFileTree(files) {
  const root = { dirs: new Map(), files: [] };
  for (const path of files) {
    const parts = String(path).split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const dir = parts[i];
      if (!node.dirs.has(dir)) node.dirs.set(dir, { dirs: new Map(), files: [] });
      node = node.dirs.get(dir);
    }
    node.files.push({ name: parts[parts.length - 1], path });
  }
  return root;
}

function renderFileTree(node, prefix, target, depth) {
  let html = '';
  const files = [...node.files].sort((a, b) => a.name.localeCompare(b.name));
  const entries = files.filter((file) => fileRole(file.path) === '入口');
  const rest = files.filter((file) => fileRole(file.path) !== '入口');
  const fileHtml = (file) => `<button type="button" class="tree-file ${file.path === target ? 'on' : ''}" style="padding-left:${10 + depth * 14}px" data-lib-file="${esc(file.path)}"><span class="tree-file-name">${esc(file.name)}</span><span class="tree-role">${esc(fileRole(file.path))}</span></button>`;
  html += entries.map(fileHtml).join('');
  for (const [name, child] of [...node.dirs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    html += `<div class="tree-dir" style="padding-left:${10 + depth * 14}px">${esc(name)}/</div>`;
    html += renderFileTree(child, `${prefix}${name}/`, target, depth + 1);
  }
  html += rest.map(fileHtml).join('');
  return html;
}

function resourceView() {
  const { item, target, text, command } = S.libItem;
  const files = orderedFiles(item);
  const isMarkdown = /\.md$/i.test(target || '');
  let body = String(text || '').replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  body = body.replace(/^\s*#\s+([^\n]+)\n+/, (all, heading) => (heading.trim().toLowerCase() === String(item.id).toLowerCase() ? '' : all));
  const when = /##\s*什么时候用\s*\n([\s\S]*?)(?=\n##\s|$)/.exec(body);
  const inPack = !S.fromHome && S.parts.some((p) => p.id === item.id && p.kind === item.kind);
  const kindLabel = LIB_KINDS[item.kind] || item.kind;
  const used = (item.usedBy || []).filter(Boolean);
  const source = item.source && item.source !== '资源库' ? item.source : (item.path || '本机');
  const desc = String(item.description || '').trim();
  const readmeText = S.libItem.readmeText || '';
  let readmeBody = String(readmeText).replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  readmeBody = readmeBody.replace(/^\s*#\s+([^\n]+)\n+/, (all, heading) => (heading.trim().toLowerCase() === String(item.id).toLowerCase() ? '' : all));
  const showLead = !!desc && !(command && readmeBody.trim());
  const content = isMarkdown
    ? `<article class="resource-doc">${when ? `<section class="resource-when"><h2>什么时候用</h2><p>${esc(when[1].trim())}</p></section>` : ''}${mdRender(body)}</article>`
    : `<div class="code-host" data-code-host></div>`;
  return `<div class="resource-page">
    <header class="resource-head">
      <div class="resource-kicker">
        <span class="resource-kind">${esc(kindLabel)}</span>
      </div>
      <div class="resource-title-row">
        <h1>${esc(item.id)}</h1>
        <div class="resource-actions">
          <button class="btn ${inPack ? 'btn-ghost' : 'btn-primary'} btn-small" type="button" data-lib-add="${esc(item.id)}" data-lib-kind="${esc(item.kind)}" ${inPack ? 'data-in-pack="1"' : ''}>${inPack ? '在包里打开' : '用进包'}</button>
          <button class="resource-remove" type="button" data-lib-remove="${esc(item.id)}" data-lib-kind="${esc(item.kind)}">从资源库移除</button>
        </div>
      </div>
      ${showLead ? `<p class="resource-lead">${esc(desc)}</p>` : ''}
      <div class="resource-tags">${(item.tags || []).map((tag) => `<button type="button" class="lib-tag" data-lib-tag-filter="${esc(tag)}">${esc(tag)}</button>`).join('')}<button type="button" class="lib-tag-add" data-lib-tag-edit="${esc(item.kind)}:${esc(item.id)}">+ 标签</button></div>
    </header>
    <div class="resource-body">
      <aside class="resource-tree">
        <div class="tree-head">目录</div>
        <div class="tree-list">${renderFileTree(buildFileTree(files), '', target, 0)}</div>
        <div class="tree-meta">
          <div class="tree-head">来源</div>
          <div class="spec-value mono" title="${esc(source)}">${esc(source)}</div>
          ${item.addedAt ? `<div class="tree-head">导入</div><div class="spec-value">${esc(String(item.addedAt).slice(0, 10))}</div>` : ''}
          <div class="tree-head">在用的包</div>
          ${used.length ? `<div class="use-list">${used.map((u) => `<button class="use-chip" type="button" data-open-pack="${esc(u.name)}">${esc(u.title)}</button>`).join('')}</div>` : '<div class="spec-value">还没有被包使用</div>'}
        </div>
      </aside>
      <main class="resource-content">
        <div class="content-bar"><span class="mono">${esc(target || '没有文件')}</span><span class="content-role">${esc(fileRole(target))}</span></div>
        <div class="content-scroll">
          ${command ? `<div class="content-facts">
            <div><span>命令</span><b class="mono">${esc(command.name)}</b></div>
            <div><span>入口</span><b class="mono">${esc(target)}</b></div>
            <div><span>文件</span><b>${files.length}</b></div>
          </div>` : ''}
          ${command && readmeBody ? `<section class="content-section"><h2>说明</h2><article class="resource-doc">${mdRender(readmeBody)}</article></section>` : ''}
          <section class="content-section">${command ? '<h2>入口代码</h2>' : ''}${content}</section>
        </div>
      </main>
    </div>
  </div>`;
}

async function openLibraryItem(kind, id, path, asSheet) {
  const scroll = $('#canvas-body').scrollTop;
  const entry = await api(`/api/library/item?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`);
  if (!entry.data.ok) { toast(entry.data.issues?.[0]?.message || '打不开这个资源', true); return false; }
  const item = { ...entry.data.item, files: entry.data.files || [] };
  const files = orderedFiles(item);
  const target = path || files[0] || '';
  const read = async (file) => {
    if (!file) return '';
    // 单文件资源的根路径已经指向文件本身，目录资源才附加相对路径。
    const single = files.length === 1 && item.path?.split(/[\\/]/).pop() === file;
    const res = await api(`/api/library/file?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}&path=${encodeURIComponent(single ? '' : file)}`);
    if (!res.data.ok) toast(res.data.issues?.[0]?.message || '无法预览这个文件', true);
    return res.data.ok ? res.data.text : '';
  };
  const text = await read(target);
  const readmeFile = files.find((f) => /^readme\.md$/i.test(f)) || '';
  const readmeText = readmeFile && readmeFile !== target ? await read(readmeFile) : '';
  let command = null;
  if (item.kind === 'command' && files.includes('package.json')) {
    try {
      const pkg = JSON.parse(await read('package.json'));
      const bin = pkg.bin && typeof pkg.bin === 'object' ? Object.keys(pkg.bin)[0] : '';
      command = { name: bin || pkg.name || item.id, run: bin && pkg.bin ? pkg.bin[bin] : '' };
    } catch { /* 没有可读的 package.json 就不展示命令信息 */ }
  }
  const prev = S.libItem ? `${S.libItem.kind}:${S.libItem.id}` : '';
  S.libItem = { kind, id, item, target, text, command, readmeFile, readmeText };
  if (asSheet) {
    S.page = 'library';
    S.libSheet = true;
  } else {
    S.page = 'resource';
    S.libSheet = false;
  }
  if (S.routeReady && prev !== `${kind}:${id}`) history.pushState(null, '', currentRoute());
  render();
  $('#canvas-body').scrollTop = asSheet ? scroll : 0;
  return true;
}

function libraryTargets() {
  return (S.packs || []).filter((p) => p.exists);
}

function addToPackPopover(anchor, kind, id) {
  const packs = libraryTargets();
  if (packs.length <= 1) { importToPack(packs[0]?.dir, kind, id); return; }
  openPopover(`<h3>用进哪个包</h3>
    <div class="pack-picks">${packs.map((p) => `<button class="pack-pick" type="button" data-lib-target="${esc(p.dir)}" data-lib-id="${esc(id)}" data-lib-kind="${esc(kind)}"><b>${esc(p.title || p.name)}</b><span>${esc(p.name)}</span></button>`).join('')}</div>`, anchor);
}

async function importToPack(dir, kind, id) {
  if (!kind || !id) return;
  const { data } = await api('/api/library/import', { method: 'POST', body: JSON.stringify({ kind, id, ...(dir ? { dir } : {}) }) });
  closePopover();
  await refresh(data.ok ? '已用进包' : (data.issues?.[0]?.message || '加入失败'));
  if (data.ok) {
    S.libItem = null;
    S.page = 'library';
    S.fromHome = false;
    highlightLibraryItem(`${kind}:${id}`);
  }
}

let libraryHighlightTimer;
function highlightLibraryItem(key) {
  clearTimeout(libraryHighlightTimer);
  S.highlightLib = key;
  render();
  if (!key) return;
  const row = $('.library-card.hit');
  row?.scrollIntoView({ block: 'nearest' });
  libraryHighlightTimer = setTimeout(() => {
    S.highlightLib = '';
    $('.library-card.hit')?.classList.remove('hit');
  }, 4200);
}

function libraryPage() {
  const counts = (S.library || []).reduce((acc, i) => { acc[i.kind] = (acc[i.kind] || 0) + 1; return acc; }, {});
  const kinds = [...new Set((S.library || []).map((i) => i.kind))].sort();
  const filters = [['all', '全部', (S.library || []).length], ...kinds.map((k) => [k, LIB_KINDS[k] || k, counts[k] || 0])];
  const usedPacks = new Set(S.library.flatMap(i => i.usedBy || []).map(p => p.name).filter(Boolean)).size;
  const tags = libraryTags();
  const visible = libraryItems();
  const allPicked = visible.length > 0 && visible.every((i) => S.libSelection.includes(`${i.kind}:${i.id}`));
  return `<div class="library-page">
    <aside class="library-rail">
      <h1>资源库</h1>
      <p class="tagline">${S.library.length} 份资源 · ${usedPacks} 个包在用</p>
      <div class="library-add-row">
        <button class="btn btn-primary library-add" type="button" data-lib-add-open>导入资源</button>
        <button class="btn btn-ghost library-add" type="button" data-note-open="library" title="起个名字，写点内容，存成 md">创建资源</button>
      </div>

      <nav class="library-filters">${filters.map(([k, label, n]) => `<button type="button" class="${S.libFilter === k ? 'on' : ''}" data-lib-filter="${esc(k)}"><span class="filter-label">${esc(label)}</span><span class="filter-count">${n}</span></button>`).join('')}</nav>
      ${tags.length ? `<div class="library-rail-head">标签</div><div class="library-tag-filters"><button type="button" class="${!S.libTag ? 'on' : ''}" data-lib-tag="">全部</button>${tags.map((tag) => `<button type="button" class="${S.libTag === tag ? 'on' : ''}" data-lib-tag="${esc(tag)}">${esc(tag)}</button>`).join('')}</div>` : ''}
      <div class="pvdrop-hintline">拖入整合包即可导入</div>
    </aside>
    <main class="library-main">
      <div class="library-tools">
        <label class="lib-select-all"><input type="checkbox" data-lib-select-all ${allPicked ? 'checked' : ''} aria-label="全选当前结果" /></label>
        ${searchField('import-search', '搜索名称、来源或标签', S.importQuery)}
        <select class="input lib-sort" id="lib-sort" aria-label="排序">
          <option value="recent" ${S.libSort === 'recent' ? 'selected' : ''}>最近加入</option>
          <option value="name" ${S.libSort === 'name' ? 'selected' : ''}>按名称</option>
          <option value="used" ${S.libSort === 'used' ? 'selected' : ''}>使用最多</option>
        </select>
        <span class="library-count">${visible.length} 个</span>
      </div>
      ${S.libSelection.length ? `<div class="library-bulk">
        <strong>已选 ${S.libSelection.length}</strong>
        <input class="input" id="bulk-tag" placeholder="标签，逗号分隔" />
        <button class="btn btn-ghost btn-small" type="button" data-bulk-tag>打标签</button>
        <button class="btn btn-ghost btn-small" type="button" data-bulk-remove>移除</button>
        <button class="btn btn-ghost btn-small" type="button" data-bulk-clear>取消选择</button>
      </div>` : ''}
      <div class="library-results">${libraryCards(visible)}</div>
    </main>
  </div>`;
}
async function loadVersions() {
  const box = document.querySelector('#versions');
  if (!box) return;
  const { data } = await api('/api/versions');
  if (!data.ok) { box.textContent = '读不到版本'; return; }
  const gitRows = (data.git || []).map((c) => `<div class="ver-row">
    <div class="ver-main"><span class="mono">${esc(c.short)}</span><span class="ver-sub">${esc(c.date)} · ${esc(c.subject)}</span></div>
    <button class="btn btn-ghost btn-small" type="button" data-version-view="${esc(c.hash)}">文件</button>
    <button class="btn btn-ghost btn-small" type="button" data-restore="${esc(c.hash)}">切回</button>
  </div>`).join('');
  const regRows = (data.registry || []).map((v) => `<div class="ver-row"><div class="ver-main"><span class="mono">v${esc(v)}</span><span class="ver-sub">已发布</span></div></div>`).join('');
  box.innerHTML = `${gitRows || `<div class="attr-hint">${data.tracked ? '这个包里还没有提交。' : '这个包不在 git 仓库里；把它放进仓库后这里会出现版本历史。'}</div>`}
    ${regRows ? `<div class="attr-hint">已发布</div>${regRows}` : ''}`;
}

async function openVersions(anchor) {
  openPopover('<h3>版本</h3><div id="versions" class="versions">读版本…</div>', anchor);
  await loadVersions();
}

function focusSheet() { setTimeout(() => document.querySelector('#sheet-panel button, #sheet-panel input, #sheet-panel select, #sheet-panel textarea')?.focus(), 30); }

async function openPacksSheet() {
  const { data } = await api('/api/packs');
  const packs = data.packs || [];
  const existing = packs.filter((p) => p.exists);
  const missing = packs.filter((p) => !p.exists);
  S.sheetOpen = true;
  const sheet = document.querySelector('#sheet');
  sheet.hidden = false;
  document.querySelector('#sheet-panel').innerHTML = `<div class="packs-view">
    <div class="packs-head"><h2>打开包</h2><button class="icon-btn" type="button" data-import-close aria-label="关闭">×</button></div>
    <div class="pack-list">${existing.map((p) => `<div class="pack-row-wrap">
      <button type="button" class="pack-row ${p.dir === data.current ? 'on' : ''}" data-pack-open="${esc(p.dir)}">
        <span class="pack-title">${esc(p.title || p.name || '（读不到）')}</span>
        <span class="pack-meta">v${esc(p.version || '?')} · ${esc(p.name || '')}</span>
        <span class="pack-dir mono">${esc(p.dir)}</span>
      </button>
      <button class="icon-btn pack-row-del" type="button" data-pack-delete="${esc(p.dir)}" title="删除这个整合包" aria-label="删除 ${esc(p.title || p.name || p.dir)}">×</button>
    </div>`).join('') || '<div class="attr-hint">还没有打开过包。</div>'}</div>
    ${missing.length ? `<div class="packs-missing">有 ${missing.length} 个条目找不到目录<button class="pw-link" type="button" data-pack-forget-missing>清理</button></div>` : ''}
    <div class="packs-foot">
      <div class="field"><span>打开目录</span><input class="input" id="pack-dir" aria-label="包目录" placeholder="C:\\…\\my-pack" /></div>
      <div class="row"><button class="btn btn-ghost" type="button" data-pack-open-dir>打开</button><button class="btn btn-primary" type="button" data-pack-import-open>导入包…</button></div>
    </div>
  </div>`;
  focusSheet();
}

/* ---------- 创建资源：起个名字、写点内容，存成 md，进资源库或当前包 ---------- */
const noteDraft = { target: 'library', name: '', content: '', busy: false, error: '' };

function openNoteSheet(target) {
  noteDraft.target = target === 'pack' ? 'pack' : 'library';
  noteDraft.name = '';
  noteDraft.content = '';
  noteDraft.error = '';
  noteDraft.busy = false;
  S.sheetOpen = true;
  const sheet = document.querySelector('#sheet');
  if (!sheet) return;
  sheet.hidden = false;
  drawNoteSheet();
  focusSheet();
}

function drawNoteSheet() {
  const d = noteDraft;
  const inPack = d.target === 'pack';
  const panel = document.querySelector('#sheet-panel');
  if (!panel) return;
  panel.innerHTML = `<div class="packs-view">
    <div class="packs-head"><h2>创建资源</h2><button class="icon-btn" type="button" data-import-close aria-label="关闭">×</button></div>
    <p class="reg-setup-lede">起个名字，写点内容，存成一份 md。${inPack ? '直接进当前包。' : '进资源库，之后想用再挑。'}</p>
    <div class="field"><span>名字</span>
      <input class="input" id="note-name" aria-label="名字" placeholder="这份资源叫什么" value="${esc(d.name)}" autocomplete="off" />
    </div>
    <div class="field"><span>内容</span>
      <textarea id="note-content" class="input note-content" aria-label="内容" placeholder="粘贴一段文章、一个链接，或者写下你想记的东西">${esc(d.content)}</textarea>
    </div>
    ${d.error ? `<div class="import-error" role="alert">${esc(d.error)}</div>` : ''}
    <div class="row note-actions">
      <button class="btn btn-ghost" type="button" data-import-close>取消</button>
      <button class="btn btn-primary" type="button" data-note-save ${d.busy ? 'disabled' : ''}>${d.busy ? '创建中…' : inPack ? '创建进当前包' : '创建进资源库'}</button>
    </div>
  </div>`;
  if (!d.busy) setTimeout(() => document.querySelector('#note-name')?.focus(), 80);
}

/* ---------- 导入整包：目录 / 普通文件夹 / .phub，复制进工作台包区 ---------- */
const packImportDraft = { path: '', preview: null, busy: false, result: null, token: '', dragName: '' };

function cancelPackStage() {
  if (!packImportDraft.token) return;
  const token = packImportDraft.token;
  packImportDraft.token = '';
  api('/api/packs/import/stage-cancel', { method: 'POST', body: JSON.stringify({ token }) }).catch(() => {});
}

async function openPackImportSheet() {
  cancelPackStage();
  packImportDraft.path = '';
  packImportDraft.preview = null;
  packImportDraft.result = null;
  packImportDraft.dragName = '';
  S.sheetOpen = true;
  const sheet = document.querySelector('#sheet');
  sheet.hidden = false;
  drawPackImportSheet();
  focusSheet();
}

function drawPackImportSheet() {
  const d = packImportDraft;
  const panel = document.querySelector('#sheet-panel');
  const p = d.preview;
  const kindLabel = p?.kind === 'author' ? '作者目录' : p?.kind === 'archive' ? '.phub 归档' : p?.kind === 'folder' ? '资源文件夹' : '';
  panel.innerHTML = `<div class="packs-view">
    <div class="packs-head"><h2>导入包</h2><button class="icon-btn" type="button" data-import-close aria-label="关闭">×</button></div>
    <p class="reg-setup-lede">把别处做好的包拖进来，或选一个路径。工作台会复制一份到自己的包区，原来的文件不动。</p>
    <div class="drop-zone pack-sheet-drop ${d.dragName ? 'has-file' : ''}" data-pack-sheet-drop>
      <span>${d.busy ? '正在识别…' : d.dragName ? `已放入 ${esc(d.dragName)} · 正在识别` : '把整包文件夹、.zip、.rar 或 .phub 拖到这里'}
        <span class="drop-sub">拖进来先识别，确认后再导入 · 超大文件夹请用下面的「选位置」</span></span>
    </div>
    <div class="field"><span>或 · 粘贴本机路径，或选择位置</span>
      <div class="reg-setup-pick">
        <input class="input" id="pack-import-path" aria-label="来源路径" placeholder="粘贴本机路径，或选择位置" value="${esc(d.path)}" autocomplete="off" />
        <button class="btn btn-ghost btn-small" type="button" data-pack-pick-dir>选目录</button>
        <button class="btn btn-ghost btn-small" type="button" data-pack-pick-file>选 .phub</button>
      </div>
    </div>
    ${d.busy ? '<div class="attr-hint">正在处理…</div>' : ''}
    ${p ? `<div class="pack-import-preview">
      <div class="pack-import-kind">${esc(kindLabel)}</div>
      <div class="pack-import-name">${esc(p.name)}</div>
      ${p.title && p.title !== p.name ? `<div class="pack-import-title">${esc(p.title)}</div>` : ''}
      <div class="pack-import-stat">认得出 ${p.parts} 个资源 · 将复制进工作台包区</div>
      ${p.issues.length ? `<p class="pack-import-warn">${p.issues.map(esc).join(' · ')}</p>` : ''}
      ${p.differences.length ? `<p class="pack-import-warn">${p.differences.map(esc).join(' · ')}</p>` : ''}
    </div>` : ''}
    ${d.result ? `<div class="pack-import-done">已导入到 <code>${esc(d.result.dir)}</code>${d.result.differences.length ? `<p>${d.result.differences.map(esc).join(' · ')}</p>` : ''}</div>` : ''}
    <div class="row"><button class="btn btn-ghost" type="button" data-import-close>取消</button>
      <button class="btn btn-ghost" type="button" data-pack-import-identify ${d.busy ? 'disabled' : ''}>识别</button>
      <button class="btn btn-primary" type="button" data-pack-import-go ${d.busy || !p || !p.ok ? 'disabled' : ''}>导入并打开</button>
    </div>
  </div>`;
  const input = document.querySelector('#pack-import-path');
  if (input) input.addEventListener('input', (e) => { d.path = e.target.value; });
}

/** 一键新建：不问名字，落在当前包旁边，名字 untitled-N，建完直接进包页。 */
async function quickCreatePack() {
  const { data } = await api('/api/packs/create', { method: 'POST', body: '{}' });
  if (!data.ok) { toast((data.issues && data.issues[0] && data.issues[0].message) || '新建失败', true); return; }
  closeImport();
  S.open = null;
  S.page = 'edit';
  S.fromHome = false;
  const packs = await api('/api/packs');
  S.packs = (packs.data && packs.data.packs) || [];
  await refresh();
  toast(`已新建 ${data.name} · ${data.dir}`);
}

/** 最近列表里目录已不存在的条目，一次清掉（只改列表，不碰磁盘）。 */
async function forgetMissingPacks() {
  const { data } = await api('/api/packs');
  const missing = (data.packs || []).filter((p) => !p.exists);
  for (const p of missing) {
    await api('/api/packs/forget', { method: 'POST', body: JSON.stringify({ dir: p.dir }) });
  }
  const packs = await api('/api/packs');
  S.packs = (packs.data && packs.data.packs) || [];
  await openPacksSheet();
  toast(`已清理 ${missing.length} 个找不到的条目`);
}

function openMetricsSheet() {
  const m = metricsSummary();
  const fmt = (ms) => (ms ? `${(ms / 1000).toFixed(1)}s` : '—');
  S.sheetOpen = true;
  const sheet = document.querySelector('#sheet');
  sheet.hidden = false;
  document.querySelector('#sheet-panel').innerHTML = `<div class="packs-view">
    <div class="packs-head"><h2>指标</h2><button class="icon-btn" type="button" data-import-close aria-label="关闭">×</button></div>
    <div class="status-grid">
      ${[['打开 Studio', m.opens], ['打开包', m.packs], ['进编辑', m.edits], ['导入', m.imports], ['保存失败', m.saveFails], ['发布成功', m.publishes], ['发布失败', m.publishFails], ['切回', m.restores], ['开副本', m.forks]].map(([k, v]) => `<div class="status-row"><span class="what">${k}</span><span class="val">${v}</span></div>`).join('')}
      <div class="status-row"><span class="what">发布中位耗时</span><span class="val">${fmt(m.medianPublishMs)}</span></div>
    </div>
  </div>`;
  focusSheet();
}
function openImport() {
  S.sheetOpen = true;
  const sheet = document.querySelector('#sheet');
  if (!sheet) return;
  sheet.hidden = false;
  document.querySelector('#sheet-panel').innerHTML = importView();
  focusSheet();
}
function closeImport() {
  cancelPackStage();
  S.sheetOpen = false;
  const sheet = document.querySelector('#sheet');
  if (sheet) sheet.hidden = true;
  const panel = document.querySelector('#sheet-panel');
  if (panel) panel.innerHTML = '';
}
const plate = assemblyPlate();

function searchField(id, label, value = '') {
  return `<label class="lookup">
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="m13 13 5 5"/></svg>
    <input type="search" id="${id}" aria-label="${label}" placeholder="${label}" value="${esc(value)}"/>
    <kbd>/</kbd>
  </label>`;
}

function filterRecent() {
  const query = $('#recent-search').value.trim().toLowerCase();
  let count = 0;
  for (const row of document.querySelectorAll('.home-pack-wrap')) {
    row.hidden = !row.querySelector('.home-pack').textContent.toLowerCase().includes(query);
    if (!row.hidden) count++;
  }
  $('#recent-count').textContent = String(count).padStart(2,'0');
  $('#recent-empty').hidden = count !== 0;
}

function homePage() {
  const recent = (S.packs || []).filter((p) => p.exists);
  const zip = S.heroZip || 0;
  const glyphs = [
    { ch: 'P', at: 0.08, x: '5.9%', tilt: '-3deg', cls: 'is-pack', path: 'M2 14C2 9.2 5.2 6 10 6H23.5C31.5 6 36.5 11 36.5 19C36.5 27 31.5 32 23.5 32H10.5V54H2V14ZM10.5 13.2V24.8H22.2C26.4 24.8 28.8 22.6 28.8 19C28.8 15.4 26.4 13.2 22.2 13.2H10.5Z' },
    { ch: 'a', at: 0.22, x: '17.2%', tilt: '2.5deg', cls: 'is-pack', path: 'M55.5 18.5C45.5 18.5 38.5 25.8 38.5 36.5C38.5 47.2 45.5 54.5 55.5 54.5C59.8 54.5 62.8 52.8 64 50V54H71.2V19H64V23.2C62.4 20.2 59.6 18.5 55.5 18.5ZM55.8 25.4C60.6 25.4 64 29.8 64 36.5C64 43.2 60.6 47.8 55.8 47.8C50 47.8 46 43.2 46 36.5C46 29.8 50 25.4 55.8 25.4Z' },
    { ch: 'c', at: 0.36, x: '28.8%', tilt: '-2.5deg', cls: 'is-pack', path: 'M93.5 18.5C83.5 18.5 75.5 25.8 75.5 36.5C75.5 47.2 83.5 54.5 93.5 54.5C100.2 54.5 105.6 51.4 108.4 46L101.5 42.8C100 45.8 97.2 47.6 93.5 47.6C87.4 47.6 83.2 43.2 83.2 36.5C83.2 29.8 87.4 25.4 93.5 25.4C97.2 25.4 100 27.2 101.5 30.2L108.4 27C105.6 21.6 100.2 18.5 93.5 18.5Z' },
    { ch: 'k', at: 0.50, x: '40.6%', tilt: '3deg', cls: 'is-pack', path: 'M114 6H122V33.5L135.5 19H145.5L128.5 36.2L146 54H135.8L122 37.8V54H114V6Z' },
    { ch: 'H', at: 0.64, x: '54.1%', tilt: '-2deg', cls: 'is-hub', path: 'M156 10C156 7.5 157.5 6 160 6H162.8V26.8H183.2V6H190V50C190 52.5 188.5 54 186 54H183.2V33.2H162.8V54H156V10Z' },
    { ch: 'u', at: 0.77, x: '66.9%', tilt: '2.5deg', cls: 'is-hub', path: 'M199 19H205.8V39.5C205.8 44.8 209 48.2 214.4 48.2C219.6 48.2 222.2 44.8 222.2 39.4V19H229V54H222.2V49.2C220 52.6 216.6 54.5 212 54.5C203.8 54.5 199 49.2 199 40V19Z' },
    { ch: 'b', at: 0.90, x: '79.4%', tilt: '-2.5deg', cls: 'is-hub', path: 'M238 10C238 7.5 239.5 6 242 6H244.8V23.2C247.4 19.8 251.2 18.5 255.8 18.5C264.6 18.5 270.8 25.8 270.8 36.5C270.8 47.2 264.6 54.5 255.8 54.5C251.2 54.5 247.4 53.2 244.8 49.8V54H238V10ZM254.2 25.4C248.6 25.4 244.8 29.8 244.8 36.5C244.8 43.2 248.6 47.6 254.2 47.6C259.6 47.6 263.4 43.2 263.4 36.5C263.4 29.8 259.6 25.4 254.2 25.4Z' },
  ];
  return `<div class="home">
    <div class="home-hero" style="--zip:${zip}">
      <h1 class="hero-wordmark" aria-label="PackHub">
        <div class="wordmark-stage">
          <div class="wm-parcel-layer" aria-hidden="true">
            <div class="wm-parcel-y">
              <svg class="wm-parcel-spin" viewBox="0 0 18 16" fill="none">
                <rect x="1" y="1" width="16" height="14" rx="3" fill="#b86b2b" />
                <path d="M1 6.5H17M9 1V6.5" stroke="#f7f5f0" stroke-width="1.5" />
              </svg>
            </div>
          </div>
          <div class="wm-letters-3d" aria-hidden="true">
            ${glyphs.map((g) => `<div class="wm-letter ${g.cls} ${zip >= g.at ? 'is-morphed' : ''}" data-at="${g.at}" style="--gx:${g.x};--tilt:${g.tilt}">
              <svg class="wm-face wm-face-a" viewBox="0 0 320 78" fill="none"><path d="${g.path}" fill="currentColor" fill-rule="evenodd" /></svg>
              <svg class="wm-face wm-face-b" viewBox="0 0 320 78" fill="none"><path d="${g.path}" fill="currentColor" fill-rule="evenodd" /></svg>
            </div>`).join('')}
          </div>
          <svg class="wordmark-svg" viewBox="0 0 320 78" fill="none" aria-hidden="true">
            <defs>
              <linearGradient id="wmSealCopper" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stop-color="#9e5a24" />
                <stop offset="60%" stop-color="#b86b2b" />
                <stop offset="100%" stop-color="#d48844" />
              </linearGradient>
            </defs>
            <g class="wm-ports" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <path class="wm-port p1" d="M281 20L294 14" />
              <path class="wm-port p2" d="M281 30H297" />
              <path class="wm-port p3" d="M281 40L294 46" />
            </g>
            <g class="wm-zipper" data-zip-track tabindex="0" role="slider" aria-label="合拢整合包" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(zip * 100)}" title="向右拉动拉链，让 PackHub 逐字翻牌重组">
              <rect x="0" y="56" width="278" height="24" fill="transparent" />
              <!-- 已拉开区域：上下两条清晰分开的布边与齿牙，中间是真正张开的空隙 -->
              <g class="wm-zip-open">
                <line x1="4" y1="62" x2="254" y2="62" stroke="#c97d3b" stroke-width="1.2" opacity=".45" />
                <line x1="4" y1="72" x2="254" y2="72" stroke="#c97d3b" stroke-width="1.2" opacity=".45" />
                <line x1="4" y1="63.2" x2="254" y2="63.2" stroke="currentColor" stroke-width="2.6" stroke-dasharray="2.4 3.6" />
                <line x1="4" y1="70.8" x2="254" y2="70.8" stroke="currentColor" stroke-width="2.6" stroke-dasharray="2.4 3.6" stroke-dashoffset="-3" />
              </g>
              <!-- 未拉开区域：紧密咬合的立体交错齿牙 -->
              <g class="wm-zip-closed">
                <line x1="4" y1="67" x2="254" y2="67" stroke="#b86b2b" stroke-width="1" opacity=".35" />
                <line x1="4" y1="65.6" x2="254" y2="65.6" stroke="currentColor" stroke-width="2.8" stroke-dasharray="2.4 3.6" />
                <line x1="4" y1="68.4" x2="254" y2="68.4" stroke="currentColor" stroke-width="2.8" stroke-dasharray="2.4 3.6" stroke-dashoffset="-3" />
              </g>
              <!-- 梯形真拉链头 + 拉开处的 Y 字分叉引导线 + 暖铜拉片 -->
              <g class="wm-zip-slider" data-zip-slider>
                <path class="wm-zip-y" d="M-8 63.2C-2 63.2 0 65.4 3 65.6M-8 70.8C-2 70.8 0 68.6 3 68.4" stroke="#8c857b" stroke-width="2.2" stroke-linecap="round" fill="none" />
                <path d="M1 63.2L12 61.8C13.6 61.6 15 62.8 15 64.4V69.6C15 71.2 13.6 72.4 12 72.2L1 70.8C0.2 70.7 0 69.8 0 68.8V65.2C0 64.2 0.2 63.3 1 63.2Z" fill="url(#wmSealCopper)" />
                <rect x="4" y="65.4" width="6" height="3.2" rx="1.2" fill="var(--canvas)" opacity=".88" />
                <g class="wm-zip-pull">
                  <path d="M13 64.6H25C26.4 64.6 27.5 65.6 27.5 67C27.5 68.4 26.4 69.4 25 69.4H13V64.6Z" fill="url(#wmSealCopper)" />
                  <circle cx="23.5" cy="67" r="1.4" fill="var(--canvas)" />
                </g>
              </g>
            </g>
          </svg>
        </div>
      </h1>
      <p class="tagline">把团队的规矩做成 agent 能装的包。</p>
      <div class="home-actions">
        <button class="btn btn-primary" type="button" data-pack-new><span aria-hidden="true">＋</span> 新建整合包</button>
        <button type="button" data-packs>打开目录…</button>
        <button type="button" data-pack-import-open>导入包</button>
      </div>
      <div class="home-art" aria-hidden="true">${plate}</div>
    </div>
    <section class="home-recent">
      <div class="home-recent-head">
        <h2>最近打开</h2><span class="folio" id="recent-count" aria-live="polite">${String(recent.length).padStart(2,'0')}</span>
        ${recent.length ? searchField('recent-search', '查找整合包') : ''}
      </div>
      <div class="home-grid">
        ${recent.map((p,i) => `<div class="home-pack-wrap">
          <button type="button" class="home-pack" data-pack-open="${esc(p.dir)}">
            <span class="folio" aria-hidden="true">${String(i+1).padStart(2,'0')}</span>
            <span class="home-pack-title">${esc(p.title || p.name || '（读不到）')}</span>
            <span class="home-pack-meta">${esc(p.name)} <span>v${esc(p.version || '?')}</span></span>
            <span class="home-pack-dir mono" title="${esc(p.dir)}"><bdi>${esc(p.dir)}</bdi></span>
            <span class="go" aria-hidden="true">↗</span>
          </button>
          <button class="icon-btn home-pack-more" type="button" data-pack-more="${esc(p.dir)}" aria-label="${esc(p.title || p.name)} 的更多操作" title="更多操作">···</button>
        </div>`).join('')}
      </div>
      <div class="empty" id="recent-empty" ${recent.length ? 'hidden' : ''}>${recent.length ? '没有匹配的包。' : '新建整合包，或打开一个已有目录。'}</div>
      <button type="button" class="drop-caption" data-pack-import-open><span aria-hidden="true">↓</span> 拖入整合包即可导入 <small>.phub　.zip　.rar</small></button>
    </section>
  </div>`;
}

/* ---------- 仓库：本机 registry 的只读视图 ---------- */
async function loadRegistry() {
  await loadRegistryConfigs();
  const kind = shipRegistryKind();
  const path = shipRegistryPath(kind);
  try {
    const { data } = await api(`/api/registry?registry=${encodeURIComponent(path)}`);
    S.registry = {
      path: data.path || path,
      visibility: data.visibility || kind,
      entries: Array.isArray(data.entries) ? data.entries : [],
      loaded: true,
      error: data.error || '',
      policyError: data.policyError || '',
      generatedAt: data.generatedAt || '',
    };
  } catch {
    S.registry = { path, visibility: kind, entries: [], loaded: true, error: '读不到仓库', policyError: '', generatedAt: '' };
  }
}

async function loadRegistryConfigs() {
  try {
    const { data } = await api('/api/registry/configured');
    S.registryConfigs = Array.isArray(data.registries) ? data.registries : [];
  } catch { S.registryConfigs = []; }
}

function registryRootOf(r) {
  return String(r.root || String(r.url || '').replace(/\/index\.json$/, '') || '').replace(/\\/g, '/');
}

// 当前仓库的身份：来自本机共享配置；没登记过时给一个只读的临时身份，不编造名字。
function currentWarehouse() {
  const path = String(S.registry.path || '');
  const root = path.replace(/\\/g, '/');
  const hit = (S.registryConfigs || []).find((r) => registryRootOf(r) === root);
  return {
    path,
    root,
    registered: !!hit,
    name: hit?.name || '',
    visibility: hit?.visibility || S.registry.visibility || 'public',
    isDefault: !!hit?.default,
  };
}

function registrySetupPopover(anchor) {
  // 空表单是原则：名字、位置、类型都由用户明确给出，不拿生成值或默认项冒充真实决定。
  openPopover(`<h3>添加本地仓库</h3>
    <p class="reg-setup-lede">选一个本机目录当仓库。工作台发布的包会放到这里，PAL 也从这个目录安装。</p>
    <div class="field"><span>仓库名 · PAL 用这个名字安装</span><input class="input" id="reg-setup-name" aria-label="仓库名" placeholder="例如 my-packs" autocomplete="off" /></div>
    <div class="field"><span>类型 · 决定能收哪些包</span><select class="input" id="reg-setup-kind" aria-label="仓库类型">
      <option value="">请选择类型</option>
      <option value="public">公开仓库 · 只收 public 包</option>
      <option value="private">私有仓库 · 可收 private 包</option>
    </select></div>
    <div class="field"><span>位置 · 这个目录会存放发布版本</span>
      <div class="reg-setup-pick"><input class="input" id="reg-setup-path" aria-label="仓库目录" placeholder="还没有选择目录" autocomplete="off" /><button class="btn btn-ghost btn-small" type="button" data-reg-pick>选择位置…</button></div>
    </div>
    <label class="reg-setup-default"><input type="checkbox" id="reg-setup-default" /> 设为 PAL 默认仓库</label>
    <p class="reg-setup-hint">勾上后，PAL 不指定仓库名时默认用这个。以后可以改。</p>
    <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-reg-setup-save>添加仓库</button></div>`, anchor);
}

function withRegistryIndex(install, visibility, registryPath) {
  const base = String(install || '').trim();
  if (!base || visibility !== 'private') return base;
  const index = `${String(registryPath || '').replace(/[\\/]+$/, '')}/index.json`.replace(/\\/g, '/');
  return `${base} --index ${/\s/.test(index) ? `"${index}"` : index}`;
}

function registryInstall(entry) {
  const base = String(entry.install || `pal install ${entry.name || ''}`).trim();
  return withRegistryIndex(base, S.registry.visibility, S.registry.path);
}

function registryEntries() {
  const query = String(S.registryQuery || '').trim().toLowerCase();
  const all = S.registry.entries || [];
  if (!query) return all;
  return all.filter((entry) => `${entry.name || ''} ${entry.title || ''} ${entry.description || ''} ${(entry.keywords || []).join(' ')} ${entry.install || ''}`.toLowerCase().includes(query));
}

function registryDossier() {
  const wh = currentWarehouse();
  const configs = S.registryConfigs || [];
  const options = configs.map((r) => `<option value="${esc(registryRootOf(r))}" ${registryRootOf(r) === wh.root ? 'selected' : ''}>${esc(r.name)}${r.default ? ' · 默认' : ''}</option>`).join('');
  const typeLabel = wh.visibility === 'private' ? '私有' : '公开';
  return `<section class="reg-dossier">
    <div class="reg-dossier-head">
      <div class="reg-dossier-ident">
        <div class="reg-dossier-title">
          <h2>${esc(wh.registered ? wh.name : '未登记的仓库')}</h2>
          <span class="reg-badge ${wh.visibility === 'private' ? 'is-private' : ''}">${typeLabel}仓库</span>
          ${wh.isDefault ? '<span class="reg-badge is-default">PAL 默认</span>' : ''}
        </div>
        <div class="reg-dossier-path mono" title="${esc(wh.path)}">${esc(wh.path)}</div>
        <p class="reg-dossier-note">${wh.registered
          ? '已登记到本机，工作台可以在这里发布，PAL 可以按名字安装。'
          : '这个目录还没登记到本机；登记后 PAL 才能按名字找到它。'}</p>
      </div>
      <div class="reg-dossier-actions">
        <label class="reg-switch-label" for="registry-current">当前仓库</label>
        <select id="registry-current" class="input reg-switch" aria-label="切换当前仓库">
          ${options || '<option value="">还没有仓库</option>'}
          ${wh.registered ? '' : `<option value="${esc(wh.root)}" selected>未登记 · ${esc(wh.root.split('/').filter(Boolean).pop() || '当前目录')}</option>`}
        </select>
        <button class="btn btn-ghost btn-small" type="button" data-reg-setup-open>添加仓库</button>
      </div>
    </div>
  </section>`;
}

function registryRow(entry) {
  const versions = Array.isArray(entry.versions) ? entry.versions : [];
  return `<button type="button" class="reg-row" data-reg-open="${esc(entry.name)}">
    <span class="reg-main"><strong class="reg-title">${esc(entry.title || entry.name)}</strong><span class="reg-name mono">${esc(entry.name)}</span><span class="reg-desc">${esc(entry.description || '')}</span></span>
    <span class="reg-cell"><strong>${esc(entry.latest || '')}</strong><span>${versions.length} 个版本</span></span>
    <span class="reg-cell"><strong>${entry.trust === 'verified' ? '已验证' : '社区'}</strong><span>${esc(entry.visibility || '')}</span></span>
    <code class="reg-install mono">${esc(registryInstall(entry))}</code>
  </button>`;
}

function registryDetail(name) {
  const entry = (S.registry.entries || []).find((item) => item.name === name);
  if (!entry) return `<section class="reg-page"><div class="reg-empty"><h3>仓库里没有这个包</h3><button class="btn" type="button" data-reg-back>回仓库</button></div></section>`;
  const versions = Array.isArray(entry.versions) ? entry.versions : [];
  const install = registryInstall(entry);
  const trust = entry.trust === 'verified' ? '已验证' : '社区';
  return `<section class="reg-page reg-detail">
    <button class="reg-back" type="button" data-reg-back>← 仓库</button>
    <header class="reg-detail-head">
      <div><div class="reg-name mono">${esc(entry.name)}</div><h1>${esc(entry.title || entry.name)}</h1><p class="reg-lede">${esc(entry.description || '')}</p>
        <div class="reg-pills"><span class="reg-pill is-trust">${trust}</span><span class="reg-pill">${esc(entry.visibility || '')}</span><span class="reg-pill">${esc(entry.license || '未声明许可')}</span></div>
      </div>
      ${S.pack && S.pack.name === entry.name ? '<button class="btn" type="button" data-reg-working>打开工作副本</button>' : ''}
    </header>
    <section class="reg-section"><div class="reg-section-head"><h2>安装</h2><span>别人只需要这一条</span></div>
      <div class="reg-install-box"><code>${esc(install)}</code><button class="btn btn-small" type="button" data-reg-copy="${esc(install)}">复制</button></div>
      <p class="reg-note">install 由索引生成；${S.registry.visibility === 'private' ? '私有仓库附带 --index，指向当前仓库的 index.json。' : '公开仓库不用额外指定索引。'}</p>
    </section>
    <section class="reg-section"><div class="reg-section-head"><h2>版本</h2><span>${versions.length} 个</span></div>
      <div class="reg-versions">${versions.slice().reverse().map((v) => `<div class="reg-version"><strong class="mono">v${esc(v)}</strong><span>${v === entry.latest ? '最新 · ' : ''}${trust} · ${esc(entry.verifiedAt || '没有验证时间')}</span></div>`).join('') || '<div class="reg-note">这个条目还没有版本。</div>'}</div>
    </section>
    <section class="reg-section"><div class="reg-section-head"><h2>这份证据说明什么</h2></div>
      <div class="reg-callout">trust 是索引判决：每个版本都有 verify.json、ok: true、contentHash 对得上。它证明发布门禁在平铺目录里装得成；不证明某个宿主上的安装结果，也不证明是谁发的。</div>
    </section>
  </section>`;
}

function registryList(entries) {
  return entries.length ? `<div class="reg-list">${entries.map(registryRow).join('')}</div>`
    : '<div class="reg-empty"><h3>没有匹配的包</h3><p>换一个词，或清空搜索。</p></div>';
}

function registryPage() {
  if (!S.registry.loaded) return '<section class="reg-page"><p class="reg-empty">正在读仓库…</p></section>';
  if (S.registryEntry) return registryDetail(S.registryEntry);
  const entries = registryEntries();
  const hasEntries = (S.registry.entries || []).length > 0;
  const status = S.registry.error || S.registry.policyError;
  const content = hasEntries
    ? `<div class="reg-content-head"><h3>已发布 <span>${entries.length}</span></h3>${searchField('registry-search', '搜索已发布的包', S.registryQuery)}</div>
       ${registryList(entries)}`
    : `<div class="reg-empty reg-empty-first">
         <h3>这个仓库还没有包</h3>
         <p>${status ? esc(status) : '在工作台把一个包发布到这里，版本就会出现在这里，PAL 也能按名字安装。'}</p>
         <button class="btn btn-primary" type="button" data-reg-publish>发布一个包到这里</button>
       </div>`;
  return `<section class="reg-page">
    <header class="reg-hero"><h1>仓库</h1><p class="reg-lede">查看已发布的版本，核对验证结果，复制安装命令。</p></header>
    ${registryDossier()}
    ${content}
  </section>`;
}

function addResourceDrawer() {
  const q = String(S.drawerQuery || '').toLowerCase();
  const items = (S.library || []).filter((i) => !q || i.id.toLowerCase().includes(q) || String(i.description || '').toLowerCase().includes(q));
  const groups = new Map();
  for (const item of items) {
    const list = groups.get(item.kind) || [];
    list.push(item);
    groups.set(item.kind, list);
  }
  const sections = [...groups.entries()].sort(([a], [b]) => String(LIB_KINDS[a] || a).localeCompare(String(LIB_KINDS[b] || b)));
  return `<aside class="add-drawer">
    <header class="drawer-head"><div><h2>添加资源</h2><p>从资源库加入，或直接导入</p></div><button class="drawer-close" type="button" data-drawer-close aria-label="关闭">×</button></header>
    <div class="drawer-search"><input id="drawer-search" type="search" placeholder="搜索资源" value="${esc(S.drawerQuery || '')}" /></div>
    <div class="drawer-import-box">
      <div class="drawer-label">从外部导入</div>
      <div class="drawer-import-row">
        <span class="drawer-import-hint">拖文件进来；外部资源会先入资源库，再用进这个包</span>
        <button class="btn btn-primary btn-small" type="button" data-import-open>选择来源</button>
      </div>
      <div class="drawer-note-row">
        <span class="drawer-import-hint">看到文章、链接想记下？起个名字直接进包</span>
        <button class="btn btn-ghost btn-small" type="button" data-note-open="pack">创建资源</button>
      </div>
    </div>
    <div class="drawer-body">${sections.map(([kind, list]) => `<section class="drawer-section"><div class="drawer-label">${esc(LIB_KINDS[kind] || kind)}</div>${list.map((i) => {
      const sameId = S.parts.find((p) => p.id === i.id);
      const inPack = sameId && sameId.kind === i.kind;
      const idTaken = sameId && sameId.kind !== i.kind;
      return `<div class="drawer-row">
        <div class="drawer-info"><div class="drawer-name">${esc(i.id)}</div><p>${esc(String(i.description || '没有说明').replace(/^---\s*/, '').slice(0, 120))}</p></div>
        ${inPack ? '<span class="drawer-in">已加入</span>' : idTaken ? `<span class="drawer-in" title="部件 id 已被 ${esc(sameId.kind)} 占用">id 已占用</span>` : `<button class="drawer-add" type="button" data-drawer-add="${esc(i.id)}" data-lib-kind="${esc(i.kind)}">加入</button>`}
      </div>`;
    }).join('')}</section>`).join('') || '<div class="drawer-empty">没有匹配的资源</div>'}</div>
  </aside>`;
}

async function runWay(kind) {
  if (kind === 'build') {
    const { data } = await api('/api/build', { method: 'POST', body: '{}' });
    S.runway = {
      title: data.ok ? '装一次 · 成功' : '装一次 · 失败',
      lines: data.ok
        ? [`产物 ${data.artifact || ''}`, `版本 ${data.stamp?.version || ''}`]
        : (data.issues || []).map((i) => i.message),
    };
    await refresh();
    render();
    return;
  }
  if (kind === 'check') {
    const { data } = await api('/api/check', { method: 'POST', body: '{}' });
    S.runway = {
      title: data.ok ? '验一次 · 通过' : '验一次 · 有问题',
      lines: data.ok ? ['所有宿主检查通过'] : (data.issues || []).map((i) => `${i.host || ''} ${i.message || ''}`),
    };
    S.evidence = { ...S.evidence, check: !!data.ok };
    render();
  }
}

let busyTimer = null;
async function runAction(btn, label, fn) {
  if (S.busy) { toast(`正在${S.busy.label}，等它结束`, true); return; }
  S.busy = { label, started: Date.now() };
  if (busyTimer) clearInterval(busyTimer);
  busyTimer = setInterval(() => {
    const el = document.querySelector('[data-busy-elapsed]');
    if (el && S.busy) el.textContent = `${Math.round((Date.now() - S.busy.started) / 1000)}s`;
  }, 500);
  if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
  renderCanvas();
  try { return await fn(); }
  finally {
    if (busyTimer) { clearInterval(busyTimer); busyTimer = null; }
    S.busy = null;
    if (btn && btn.isConnected) { btn.disabled = false; btn.removeAttribute('aria-busy'); }
    renderCanvas();
  }
}

const adjustExcluded = () => new Set((S.adjust.exclude || []).map((item) => item.part));
const patchesFor = (id) => (S.adjust.patch || []).filter((item) => item.part === id);
const tuneFor = (id) => (S.adjust.tune || []).find((item) => item.part === id);

const RESOURCE_KINDS = ['skill', 'doc', 'command', 'config', 'mcp', 'book'];

function resourceFiltered() {
  const q = String(S.resourceQuery || '').trim().toLowerCase();
  const excluded = adjustExcluded();
  return (S.parts || []).filter((part) => {
    if (S.resourceKind !== 'all' && part.kind !== S.resourceKind) return false;
    if (S.resourceFilter === 'excluded' && !excluded.has(part.id)) return false;
    if (S.resourceFilter === 'patched' && !patchesFor(part.id).length) return false;
    if (S.resourceFilter === 'tuned' && !tuneFor(part.id)) return false;
    if (!q) return true;
    return `${part.id} ${part.displayName || ''} ${part.summary || ''} ${ROLE[part.kind] || part.kind}`.toLowerCase().includes(q);
  });
}

function resourceRowHtml(part, excluded, index) {
  const isExcluded = excluded.has(part.id);
  const patches = patchesFor(part.id);
  const tune = tuneFor(part.id);
  const hasIssue = (S.issues || []).some((issue) => issue.partId === part.id);
  return `<div class="pw-row${isExcluded ? ' is-excluded' : ''}${hasIssue ? ' has-error' : ''}${S.selectedPart === part.id ? ' is-selected' : ''}" data-select-part="${esc(part.id)}" tabindex="0" role="button" title="单击选中，双击打开资源">
    <span class="folio" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span>
    <div class="pw-row-main">
      <div class="pw-row-title"><span class="pw-dot ${hasIssue ? 'is-bad' : (isExcluded ? 'is-off' : 'is-ok')}" aria-hidden="true"></span><strong>${esc(part.displayName || part.id)}</strong><span class="pw-kind">${esc(ROLE[part.kind] || part.kind)}</span>${part.displayName ? `<button class="pw-rename" type="button" data-rename="pack:${esc(part.id)}" title="改名">改名</button>` : ''}${isExcluded ? '<span class="pw-tag is-danger">已排除</span>' : ''}${patches.length ? `<span class="pw-tag">补丁 ${patches.length}</span>` : ''}${tune ? '<span class="pw-tag">调参</span>' : ''}</div>
      ${part.displayName || part.summary ? `<div class="pw-row-note">${esc(part.displayName ? part.id : part.summary)}</div>` : ''}
      ${hasIssue ? `<div class="pw-row-error">${esc((S.issues.find((issue) => issue.partId === part.id) || {}).message || '')}</div>` : ''}
    </div>
    <button class="icon-btn go" type="button" data-res-edit="${esc(part.id)}" aria-label="打开 ${esc(part.id)}" title="打开资源">↗</button>
  </div>`;
}

function resourceListHtml(list = resourceFiltered()) {
  const excluded = adjustExcluded();
  if (!list.length) {
    return S.parts.length
      ? '<div class="pw-empty">没有匹配的资源。<button class="pw-link" type="button" data-res-clear>清空筛选</button></div>'
      : '<div class="pw-empty start-pack"><h2>从第一份资源开始</h2><p>从资源库选取，导入已有文件，或写一份新资料。</p><button class="btn btn-primary" type="button" data-add-drawer>添加资源</button> <button class="btn" type="button" data-note-open="pack">创建资料</button></div>';
  }
  const active = Boolean(String(S.resourceQuery || '').trim() || S.resourceKind !== 'all' || S.resourceFilter);
  if (!active) return list.map((part, index) => resourceRowHtml(part, excluded, index)).join('');
  const groups = new Map();
  for (const part of list) {
    const key = part.kind || 'other';
    const bucket = groups.get(key) || [];
    bucket.push(part);
    groups.set(key, bucket);
  }
  const order = [...RESOURCE_KINDS.filter((k) => groups.has(k)), ...[...groups.keys()].filter((k) => !RESOURCE_KINDS.includes(k))];
  return order.map((k) => `<div class="pw-group"><div class="pw-group-head"><span>${esc(ROLE[k] || k)}</span><span>${groups.get(k).length}</span></div>${groups.get(k).map((part, index) => resourceRowHtml(part, excluded, index)).join('')}</div>`).join('');
}

function resourceCountLabel() {
  const n = resourceFiltered().length;
  return n === S.parts.length ? String(n).padStart(2, '0') : `${n} / ${S.parts.length}`;
}

function renderResourceList() {
  const list = document.querySelector('#pw-resource-list');
  if (!list) return;
  const side = $('.pw-side');
  if (list.contains(side)) $('.pw-grid').append(side);
  list.innerHTML = resourceListHtml();
  const count = document.querySelector('#pw-res-count');
  if (count) count.textContent = resourceCountLabel();
  const match = list.querySelector('.is-selected') || list.querySelector('[data-select-part]');
  if (match) selectPart(match);
  $('.pw-side').hidden = !match;
}

function upstreamHtml() {
  const u = S.upstream;
  if (!u) return '';
  if (!u.total) return `<div class="pw-upstream">这个包还不含带上游来源（origin）的资源；从 GitHub / npx skills add 导入的资源会带来源。</div>`;
  const lines = (u.results || []).map((r) => {
    const tag = r.error ? `<span class="pw-muted">${esc(r.error)}</span>`
      : r.outdated ? `<span class="pw-up-new">有新版 ${esc(r.latest.slice(0, 7))}（锁 ${esc(r.pinned.slice(0, 7))}）</span>`
        : `<span class="pw-muted">已是最新</span>`;
    return `<div class="pw-up-line"><code>${esc(r.id)}</code>${tag}${r.outdated && r.origin.startsWith('github:') ? `<button class="btn btn-ghost btn-small" type="button" data-upstream-preview="${esc(r.id)}">预览并更新</button>` : ''}</div>`;
  }).join('');
  const head = u.outdated ? `${u.outdated} 个资源有新版` : '都已检查';
  return `<div class="pw-upstream"><strong>上游检查：${esc(head)}</strong>${lines}</div>`;
}

function resourceToolsHtml() {
  if ((S.parts || []).length <= 1) return '';
  const chip = (id, label) => `<button class="pw-chip${S.resourceFilter === id ? ' is-on' : ''}" type="button" data-res-filter="${id}">${label}</button>`;
  const kindOptions = ['all', ...RESOURCE_KINDS].map((k) => `<option value="${k}"${S.resourceKind === k ? ' selected' : ''}>${k === 'all' ? '全部类型' : (ROLE[k] || k)}</option>`).join('');
  return `<div class="pw-tools">
    ${searchField('resource-search', '搜索资源或说明', S.resourceQuery)}
    <select id="resource-kind" aria-label="按资源类型筛选" class="input pw-kind-select">${kindOptions}</select>
    <div class="pw-chips">${chip('excluded', '已排除')}${chip('patched', '有补丁')}${chip('tuned', '调参')}</div>
  </div>`;
}

const AGENT_HOSTS = ['dsh', 'claude-code', 'codex', 'opencode', 'workbody', 'hermes', 'antigravity'];

function refsFor(partId) {
  const entry = (S.references || []).find((item) => item.part === partId);
  return entry ? entry.refs : [];
}

function agentTabsHtml() {
  const tab = (id, label) => `<button class="pw-tab${S.agentTab === id ? ' is-on' : ''}" type="button" data-agent-tab="${id}">${label}</button>`;
  return `<div class="pw-tabs">${tab('instruction', '说明块')}${tab('skills', '技能')}${tab('files', '正文')}${tab('dest', '落点')}</div>`;
}

function agentHostHtml() {
  const options = AGENT_HOSTS.map((host) => `<option value="${host}"${S.agentHost === host ? ' selected' : ''}>${host}</option>`).join('');
  return `<select id="agent-host" class="input pw-kind-select" title="按哪个宿主算落点">${options}</select>`;
}

function agentBodyHtml() {
  const data = S.preview || {};
  if (S.agentTab === 'skills') {
    const skills = data.skills || [];
    if (!skills.length) return '<div class="pw-empty">这个包没有技能资源。</div>';
    return `<div class="pw-agent-list">${skills.map((skill) => {
      const refs = refsFor(skill.id);
      return `<div class="pw-agent-item">
        <div class="pw-agent-title"><strong>${esc(skill.name)}</strong><span class="pw-muted">${esc(skill.id)}</span><code>${esc(skill.path)}</code></div>
        <p>${esc(skill.description || '没有 description：agent 不会知道什么时候用它')}</p>
        ${refs.length ? `<div class="pw-refs">${refs.map((ref) => `<span class="pw-ref${ref.excluded ? ' is-excluded' : ''}" title="${ref.excluded ? '被排除，装了也不会生效' : '已装'}">${esc(ref.target)}<em>${esc(ROLE[ref.kind] || ref.kind)}</em></span>`).join('')}</div>` : ''}
      </div>`;
    }).join('')}</div>`;
  }
  if (S.agentTab === 'files') {
    const files = data.files || [];
    if (!files.length) return '<div class="pw-empty">没有会被写进宿主的正文。</div>';
    return `<div class="pw-agent-files">${files.map((file) => `<details class="pw-agent-file"><summary><span>${esc(file.path)}</span><span class="pw-muted">${file.patched ? '补丁后' : '原文'}</span></summary><pre>${esc(String(file.text || '').slice(0, 8000))}</pre></details>`).join('')}</div>`;
  }
  if (S.agentTab === 'dest') {
    const dests = data.destinations || [];
    if (!dests.length) return '<div class="pw-empty">还没有落点。</div>';
    const groups = new Map();
    for (const dest of dests) {
      const list = groups.get(dest.label) || [];
      list.push(dest);
      groups.set(dest.label, list);
    }
    return `<div class="pw-agent-list">${[...groups.entries()].map(([label, list]) => `<div class="pw-agent-item"><div class="pw-agent-title"><strong>${esc(label)}</strong><span class="pw-muted">${list.length} 处</span></div>${list.map((dest) => `<code>${esc(dest.path)}</code>`).join('')}</div>`).join('')}</div>`;
  }
  return `<pre class="pw-agent-pre">${esc(data.content || '还没有可预览的说明块。')}</pre>`;
}

/* ---------- 任务书 ---------- */
const reader = window.PackHubEditor.BookReader;
function newBookSession() {
  return { id: '', tab: 0, done: [], preview: false };
}
let bookSession = newBookSession();

function bookEntry() { return S.books.find((item) => item.id === S.bookPart); }
function ensureBookDraft() {
  const entry = bookEntry();
  if (!S.bookEdit || !entry?.book) return null;
  if (S.bookDraft?.partId === entry.id && S.bookDraft.dirty) return S.bookDraft;
  const draft = structuredClone(entry.book);
  draft.partId = entry.id;
  draft.dirty = false;
  S.bookDraft = draft;
  return draft;
}

function bookPayload(draft) {
  const { partId, dirty, ...book } = draft;
  return book;
}

function usableBookParts() {
  const excluded = adjustExcluded();
  return S.parts.filter((p) => p.kind !== 'book' && !excluded.has(p.id));
}

function bookProblem(draft) {
  const usable = new Set(usableBookParts().map((p) => p.id));
  for (const task of draft.stages) {
    const missing = task.resources?.filter((id) => !usable.has(id));
    if (missing?.length) return { id: task.id, message: `「${task.title}」引用了已移除或排除的资源 ${missing.join('、')}，请取消勾选或恢复资源。` };
    if (task.evidence?.some((ev) => !ev.path.trim() || (ev.minBytes != null && (!Number.isFinite(ev.minBytes) || ev.minBytes < 0)))) {
      return { id: task.id, message: `「${task.title}」请填写产物路径，最小字节数不能为负。` };
    }
  }
  try { window.PackHubEditor.parseBook(JSON.stringify(bookPayload(draft)), draft.partId); }
  catch (error) { return { message: error.message }; }
  return null;
}

function bookContext() {
  const entry = bookEntry();
  const draft = ensureBookDraft();
  const book = draft || entry?.book;
  if (!book) return null;
  const view = window.PackHubEditor.bookView(book, { done: bookSession.done, events: [], updatedAt: '' }, { id: entry.id });
  const groups = reader.chapters(view);
  if (!groups[bookSession.tab]?.tasks.length) bookSession.tab = 0;
  const tasks = groups[bookSession.tab].tasks;
  const selected = tasks.find((s) => s.id === bookSession.id) || tasks.find((s) => s.id === view.current) || tasks[0];
  bookSession.id = selected?.id || '';
  return { view, tasks, selected, draft, editing: draft && !bookSession.preview };
}

function bookBoard({ view, tasks, selected, editing }) {
  const id = selected?.id || '';
  return `${reader.chapterTabs(view, bookSession.tab)}
    <div class="qb-board">${reader.taskMap(tasks, id)}
    <div class="bk-tools">
      ${editing ? `<button class="btn btn-ghost btn-small" data-book-add-stage>＋ 独立任务</button>
        ${selected ? '<button class="btn btn-ghost btn-small" data-book-add-stage="child">＋ 所选任务的后续</button>' : ''}`
        : `<span>试读进度 ${view.done.length} / ${view.total} · 仅本次预演</span>
          ${view.done.length ? '<button class="btn btn-ghost btn-small" data-q-reset>重新试读</button>' : ''}`}
    </div></div>`;
}

function bookChecks(task, field, choices, label) {
  const chosen = task[field] || [];
  const options = choices.map(({ id, name }) => `<label><input type="checkbox" data-bk-list="${field}" value="${esc(id)}" ${chosen.includes(id) ? 'checked' : ''}><span>${esc(name)}</span></label>`);
  return `<details class="bk-options" data-choices="${field}"><summary>${label} <span>${chosen.length ? `已选 ${chosen.length}` : '可选'}</span></summary>
    <div>${options.join('') || '<span class="pw-muted">暂无可选项</span>'}</div></details>`;
}

function bookFormHtml(draft, task) {
  if (!task) return '<div class="bk-form">添加任务后，在这里编辑目标和做法。</div>';
  const other = draft.stages.filter((s) => s.id !== task.id);
  const parts = usableBookParts().map((p) => ({
    id: p.id, name: `${p.id} · ${ROLE[p.kind] || p.kind}${patchesFor(p.id).length || tuneFor(p.id) ? ' · 已调整' : ''}`,
  }));
  for (const id of task.resources || []) {
    if (!parts.some((p) => p.id === id)) parts.unshift({ id, name: `${id} · 已移除或排除` });
  }
  const chapters = [...new Set(draft.stages.map((s) => s.track || 'main'))];
  const fields = [
    ['purpose', '为什么做', '读者会得到什么？'],
    ['next', '怎么做', '需要哪些材料？怎样配合使用包内资源？'],
    ['criterion', '怎样才算完成', '读者可以亲自核对的标准'],
  ];
  const evidence = (task.evidence || []).map((ev, j) => `<div class="bk-ev">
    <label class="bk-field"><span>相对安装根的产物路径</span><input class="input" data-bk-ev="${j}" data-bk-evfield="path" value="${esc(ev.path)}" placeholder="output/result.md"></label>
    <label class="bk-field"><span>最小字节数</span><input class="input" type="number" min="0" data-bk-ev="${j}" data-bk-evfield="minBytes" value="${esc(ev.minBytes)}" placeholder="1"></label>
    <label class="bk-field"><span>必须包含的词，每行一个</span><textarea class="input" rows="2" data-bk-ev="${j}" data-bk-evfield="contains">${esc((ev.contains || []).join('\n'))}</textarea></label>
    <button class="btn btn-ghost btn-small" data-book-remove-ev="${j}">移除产物</button></div>`).join('');
  return `<div class="bk-form" data-bk-stage-card="${esc(task.id)}">
    <label class="bk-field"><span>任务标题</span><input class="input" data-bk-field="title" value="${esc(task.title)}" placeholder="读者想做成什么？"></label>
    <div class="bk-meta"><label class="bk-field"><span>章节 · 可直接输入新章节</span><input class="input" list="bk-chapters" data-bk-field="track" value="${esc(task.track)}" placeholder="主线"></label>
      <datalist id="bk-chapters">${chapters.map((name) => `<option value="${esc(name)}">${esc(reader.chapterName(name))}</option>`).join('')}</datalist>
      <label><input type="checkbox" data-bk-key ${task.key ? 'checked' : ''}> ★ 关键目标</label>
    </div>
    ${fields.map(([key, label, hint]) => `<label class="bk-field"><span>${label}</span><textarea class="input" rows="2" data-bk-field="${key}" placeholder="${hint}">${esc(task[key])}</textarea></label>`).join('')}
    ${bookChecks(task, 'requires', other.map((s) => ({ id: s.id, name: `${reader.chapterName(s.track)} · ${s.title || s.id}` })), '前置任务')}
    ${bookChecks(task, 'resources', parts, '组合包内资源')}
    <details class="bk-options" data-choices="evidence"><summary>完成方式 <span>${evidence ? `核实 ${task.evidence.length} 份产物` : '人工确认'}</span></summary>
      ${evidence}<button class="btn btn-ghost btn-small" data-book-add-ev>＋ 添加产物</button>
    </details>
    <details class="bk-options"><summary>任务 ID <span>${esc(task.id)}</span></summary>
      <label class="bk-field"><span>改名会更新书内引用，已安装的旧 ID 进度无法继承。</span>
      <input class="input" data-bk-id value="${esc(task.id)}" spellcheck="false"></label>
    </details>
    <button class="btn btn-ghost btn-small bk-del" data-book-remove-stage>删除任务</button>
  </div>`;
}

function bookSectionHtml() {
  if (!S.books.length) return `<section class="pw-panel pw-book" id="pw-book"><div class="bk-empty">
    <div><strong>任务书</strong><p>按读者想做成的事设计章节和关键目标。可以组合多种包内资源，也可以让读者自己完成。</p></div>
    <button class="btn btn-primary btn-small" data-book-init>添加任务书</button>
  </div></section>`;
  const entry = bookEntry() || S.books[0];
  S.bookPart = entry.id;
  const ctx = bookContext();
  const draft = ctx?.draft;
  const tabs = S.books.length > 1 ? `<div class="bk-tabs">${S.books.map((item) => `<button class="bk-tab${item.id === entry.id ? ' is-on' : ''}" data-book-pick="${esc(item.id)}">${esc(item.book?.title || item.id)}</button>`).join('')}</div>` : '';
  const head = draft ? `<button class="btn btn-ghost btn-small" data-book-open>打开 JSON</button>
      <button class="btn btn-ghost btn-small" data-book-trial>${ctx.editing ? '试读草稿' : '继续编辑'}</button>
      <button class="btn btn-ghost btn-small" data-book-edit>退出编辑</button>
      <button class="btn btn-primary btn-small" data-book-save ${S.busy ? 'disabled' : ''}>保存任务书</button>`
    : ctx ? '<button class="btn btn-ghost btn-small" data-book-edit>编辑任务书</button>' : '<button class="btn btn-ghost btn-small" data-book-open>打开 JSON</button>';
  let body = `<p class="bk-broken">${esc(entry.error || '任务书文件缺失')}</p>`;
  if (ctx) {
    const { view, selected, editing } = ctx;
    const lead = editing ? `<div class="bk-lead">
      <label class="bk-field"><span>书名</span><input class="input" data-bk="title" value="${esc(draft.title)}" placeholder="给任务书起个名字"></label>
      <label class="bk-field"><span>开篇指引</span><textarea class="input" data-bk="about" rows="2" placeholder="什么情况下，从哪里开始？">${esc(draft.about)}</textarea></label>
      </div>` : `<div class="bk-intro"><strong>${esc(view.title || entry.id)}</strong>${view.about ? `<p>${esc(view.about)}</p>` : ''}</div>`;
    body = `${lead}<div id="book-error" role="alert" ${S.bookError ? '' : 'hidden'}>${esc(S.bookError)}</div>
      <div class="qb"><div class="qb-layout"><div class="bk-overview">${bookBoard(ctx)}</div>
      <aside class="qb-side" aria-live="polite">${editing ? bookFormHtml(draft, selected) : selected ? reader.taskDetail(view, selected, true) : ''}</aside></div></div>`;
  }
  return `<section class="pw-panel pw-book" id="pw-book"><style>${reader.readerStyle}</style>
    <div class="pw-panel-head"><h2>任务书</h2><span class="pw-muted" id="book-dirty">${draft ? (draft.dirty ? '有改动未保存' : '已保存') : '读者试读'}</span>
    <div class="bk-head-actions">${head}</div></div>${tabs}${body}</section>`;
}

function redrawBook(keepForm = false) {
  const host = $('#pw-book');
  if (!host) return;
  const scroll = host.querySelector('.qb-side')?.scrollTop;
  const open = [...host.querySelectorAll('.bk-options[open]')].map((el) => el.dataset.choices);
  host.outerHTML = bookSectionHtml();
  if (keepForm) {
    for (const el of document.querySelectorAll('#pw-book .bk-options')) el.open = open.includes(el.dataset.choices);
    const side = $('#pw-book .qb-side');
    if (side) side.scrollTop = scroll || 0;
  }
  const node = $('#pw-book .qb-node[aria-pressed=true]');
  if (node) {
    const map = node.closest('.qb-map');
    const rect = node.getBoundingClientRect(), box = map.getBoundingClientRect();
    if (rect.left < box.left || rect.right > box.right) map.scrollLeft += rect.left - box.left - 20;
    if (rect.top < box.top || rect.bottom > box.bottom) map.scrollTop += rect.top - box.top - 20;
  }
}

function markBookChanged(draft) {
  draft.dirty = true;
  bookSession.done = [];
  S.bookError = '';
  $('#book-dirty').textContent = '有改动未保存';
  $('#book-error').hidden = true;
}

function applyBookInput(target) {
  const draft = S.bookDraft;
  if (!draft || !target.closest?.('#pw-book')) return false;
  const ds = target.dataset;
  const task = draft.stages.find((s) => s.id === bookSession.id);
  if (ds.bk) draft[ds.bk] = target.value;
  else if (task && ds.bkField) {
    task[ds.bkField] = target.value;
    if (ds.bkField === 'track') bookSession.tab = 0;
  } else if (task && ds.bkEvfield) {
    const ev = task.evidence[Number(ds.bkEv)];
    if (ds.bkEvfield === 'minBytes') {
      if (target.value === '') delete ev.minBytes;
      else ev.minBytes = Number(target.value);
    } else if (ds.bkEvfield === 'contains') ev.contains = target.value.split('\n').filter(Boolean);
    else ev.path = target.value;
  } else return false;
  markBookChanged(draft);
  if (ds.bkField === 'title' || ds.bkField === 'track') {
    const map = $('#pw-book .qb-map');
    const pos = [map.scrollLeft, map.scrollTop];
    $('#pw-book .bk-overview').innerHTML = bookBoard(bookContext());
    $('#pw-book .qb-map').scrollTo(...pos);
  }
  return true;
}

function changeBookOption(el) {
  const draft = S.bookDraft;
  const task = draft?.stages.find((s) => s.id === bookSession.id);
  if (!task) return;
  const key = el.dataset.bkList;
  if (key) {
    const ids = task[key] || [];
    const updated = el.checked ? [...ids, el.value] : ids.filter((id) => id !== el.value);
    if (key === 'requires' && el.checked) {
      const descendants = new Set([task.id]);
      const view = bookContext().view;
      for (const id of descendants) {
        for (const child of view.stages.find((s) => s.id === id).leadsTo) descendants.add(child);
      }
      if (descendants.has(el.value)) { el.checked = false; toast('这项任务已经依赖你选中的任务，不能互为前置', true); return; }
    }
    if (updated.length) task[key] = updated;
    else delete task[key];
    bookSession.tab = 0;
  } else if (el.hasAttribute('data-bk-key')) {
    task.key = el.checked;
    bookSession.tab = 0;
  } else if (el.hasAttribute('data-bk-id')) {
    const id = el.value.trim();
    if (id === task.id) return;
    if (!/^[a-z][a-z0-9-]*$/.test(id) || draft.stages.some((s) => s.id === id)) {
      el.value = task.id;
      toast('任务 ID 不能重复，须小写字母开头，只能用小写字母、数字和减号', true);
      return;
    }
    for (const other of draft.stages) {
      if (other.requires) other.requires = other.requires.map((old) => old === task.id ? id : old);
    }
    task.id = bookSession.id = id;
  } else return;
  markBookChanged(draft);
  redrawBook(true);
}

async function handleBookClick(btn) {
  if (S.busy) return;
  const ds = btn.dataset;
  const has = (key) => key in ds;
  if (has('bookInit')) {
    await runAction(btn, '添加任务书', async () => {
      const { data } = await api('/api/book/init', { method: 'POST', body: '{}' });
      if (!data.ok) { toast(data.issues?.[0]?.message || '添加任务书失败', true); return; }
      S.bookPart = data.id || 'book';
      S.bookEdit = true;
      S.bookDraft = null;
      bookSession = newBookSession();
      await refresh(data.created ? '已添加任务书，点选任务即可改写' : '已把任务书加入包中');
    });
    return;
  }
  if (has('bookPick') || has('bookEdit')) {
    if (ds.bookPick === S.bookPart) return;
    if (S.bookDraft?.dirty && !window.confirm('尚未保存任务书，确定放弃这些修改？')) return;
    if (has('bookPick')) S.bookPart = ds.bookPick;
    else S.bookEdit = !S.bookEdit;
    S.bookDraft = null;
    S.bookError = '';
    bookSession = { ...newBookSession(), id: has('bookPick') ? '' : bookSession.id };
    redrawBook();
    return;
  }
  if (has('bookOpen')) {
    const entry = bookEntry();
    if (!entry?.path) { toast('这本书没有包内文件', true); return; }
    if (S.bookDraft?.dirty) { toast('先保存任务书，再打开 JSON 文件', true); return; }
    await openPlain(entry.path);
    return;
  }
  const ctx = bookContext();
  if (!ctx) return;
  const { draft, selected, tasks, view } = ctx;
  if (has('qId')) {
    if (!tasks.some((s) => s.id === ds.qId)) bookSession.tab = 0;
    bookSession.id = ds.qId;
  } else if (has('qTab')) {
    bookSession.tab = Number(ds.qTab);
  } else if (has('qFinish')) {
    if (!selected || !view.available.includes(selected.id)) return;
    bookSession.done.push(selected.id);
    const next = bookContext().view;
    const unlocked = next.stages.filter((s) => next.available.includes(s.id) && !view.available.includes(s.id));
    toast(unlocked.length ? `可以开始了：${unlocked.map((s) => s.title).join('、')}` : '已模拟完成，不写入实际进度');
  } else if (has('qReset')) {
    bookSession = newBookSession();
    bookSession.preview = Boolean(draft);
  } else if (has('qCopy')) {
    try { await navigator.clipboard.writeText(ds.qCopy); toast('已复制任务说明'); }
    catch { window.prompt('复制这段任务说明', ds.qCopy); }
    return;
  } else if (!draft) return;
  else if (has('bookTrial') || has('bookSave')) {
    const problem = bookProblem(draft);
    if (problem && (has('bookSave') || !bookSession.preview)) {
      S.bookError = problem.message;
      bookSession = { ...newBookSession(), id: problem.id || '' };
      redrawBook();
      return;
    }
    if (has('bookTrial')) {
      bookSession = { ...newBookSession(), preview: !bookSession.preview, id: bookSession.id };
    } else {
      const payload = bookPayload(draft);
      await runAction(btn, '保存任务书', async () => {
        const { data } = await api('/api/book/save', { method: 'POST', body: JSON.stringify({ id: draft.partId, book: payload }) });
        if (!data.ok) { S.bookError = data.issues?.[0]?.message || '保存失败'; return; }
        draft.dirty = false;
        S.bookError = '';
        await refresh('任务书已保存');
      });
      return;
    }
  } else {
    const task = draft.stages.find((s) => s.id === selected?.id);
    if (has('bookAddStage')) {
      const child = ds.bookAddStage === 'child' && task;
      const id = `task-${crypto.randomUUID().slice(0, 8)}`;
      draft.stages.push({ id, title: '', track: task?.track || 'main', ...(child ? { requires: [task.id] } : {}) });
      bookSession.id = id;
      if (bookSession.tab < 3) bookSession.tab = 0;
    } else if (task && has('bookRemoveStage')) {
      if (selected.leadsTo.length) { toast('请先解除后续任务的前置引用，避免误改解锁条件', true); return; }
      if (!window.confirm(`从任务书移除「${task.title || task.id}」？包内资源仍会保留。`)) return;
      draft.stages.splice(draft.stages.indexOf(task), 1);
      bookSession = newBookSession();
    } else if (task && has('bookAddEv')) {
      (task.evidence ||= []).push({ path: '' });
    } else if (task && has('bookRemoveEv')) {
      task.evidence.splice(Number(ds.bookRemoveEv), 1);
      if (!task.evidence.length) delete task.evidence;
    } else return;
    markBookChanged(draft);
    redrawBook(has('bookAddEv') || has('bookRemoveEv'));
    if (has('bookAddStage')) $('#pw-book [data-bk-field="title"]')?.focus();
    if (has('bookAddEv')) [...document.querySelectorAll('#pw-book [data-bk-evfield="path"]')].at(-1)?.focus();
    return;
  }
  redrawBook();
}

function partInspector() {
  const excluded = adjustExcluded();
  const selected = partOf(S.selectedPart);
  const selectedPatches = selected ? patchesFor(selected.id) : [];
  const selectedTune = selected ? tuneFor(selected.id) : undefined;
  const selectedExcluded = selected ? excluded.has(selected.id) : false;
  return selected ? `<div class="pw-inspector">
    <div class="pw-panel-head"><h2>${esc(selected.id)}</h2><span class="pw-kind">${esc(ROLE[selected.kind] || selected.kind)}</span></div>
    <div class="pw-field"><label>来源</label><code>${esc(selected.from)}</code></div>
    <div class="pw-field"><label for="summary-input">能力摘要 <span class="pw-muted">· Agent 可见</span></label><input id="summary-input" class="input" data-summary-input="${esc(selected.id)}" value="${esc(selected.summary || '')}" placeholder="读什么 → 写什么" /></div>
    <div class="pw-inline">
      <button class="btn btn-primary btn-small" type="button" data-res-edit="${esc(selected.id)}">打开资源 ↗</button>
      <button class="btn btn-ghost btn-small" type="button" data-exclude-part="${esc(selected.id)}" title="${selectedExcluded ? '重新装回这个资源' : '不装这个资源，但保留在包里'}">${selectedExcluded ? '取消排除' : '排除'}</button>
      <button class="btn btn-ghost btn-small" type="button" data-res-remove="${esc(selected.id)}" title="从包里删掉这一条，文件仍留在磁盘">从包中移除</button>
    </div>
    ${selected.kind === 'mcp' ? `<div class="pw-field"><label for="tune-input">MCP 参数（JSON）</label><textarea id="tune-input" class="pw-textarea" data-tune-input="${esc(selected.id)}" spellcheck="false" placeholder='{ "args": ["--fix"] }'>${esc(selectedTune ? JSON.stringify(selectedTune.config, null, 2) : '')}</textarea><div class="pw-inline"><button class="btn btn-ghost btn-small" type="button" data-tune-save="${esc(selected.id)}">保存调参</button>${selectedTune ? `<button class="btn btn-ghost btn-small" type="button" data-tune-remove="${esc(selected.id)}">清除</button>` : ''}</div></div>` : ''}
    <div class="pw-field"><label>补丁</label>${selectedPatches.length ? `<div class="pw-mini-list">${selectedPatches.map((p) => `<button type="button" class="pw-mini" data-open-patch="${esc(p.part)}" data-open-patch-file="${esc(p.file || '')}">${esc(p.file || '正文')}${p.at ? ` · ${esc(p.at)}` : ''}</button>`).join('')}</div>` : '<span class="pw-muted">没有补丁</span>'}</div>
  </div>` : '<div class="pw-inspector"><div class="pw-muted">选中一个资源</div></div>';
}

// 窄屏把检查器放在选择行下方，回到宽屏时归位。
const compactPack = matchMedia('(max-width: 860px)');
compactPack.addEventListener('change', () => {
  const side = $('.pw-side');
  if (side && !compactPack.matches) $('.pw-grid').append(side);
});

function selectPart(row) {
  const previous = $('.pw-row.is-selected');
  if (previous !== row || S.selectedPart !== row.dataset.selectPart) {
    previous?.classList.remove('is-selected');
    S.selectedPart = row.dataset.selectPart;
    row.classList.add('is-selected');
    $('.pw-side').innerHTML = partInspector();
  }
}

function sectionNav() {
  const items = [['resources', '资源', S.parts.length], ['book', '任务书', bookEntry()?.book?.stages?.length], ['notes', '作者备注'], ['agent', '成品视角']];
  return `<nav class="sections" aria-label="包内容">
    ${items.map(([id, label, count]) => `<button type="button" data-section="${id}" aria-pressed="${S.section === id}">${label}${count != null ? `<span class="folio" ${id === 'resources' ? 'id="pw-res-count"' : ''}>${id === 'resources' ? resourceCountLabel() : String(count).padStart(2, '0')}</span>` : ''}</button>`).join('')}
  </nav>`;
}

function packSimpleView() {
  const state = S.dirty ? '有改动未构建' : (S.built ? (S.built.version === S.pack.version ? '已构建' : `v${S.built.version} 已构建`) : '未构建');
  const filtered = resourceFiltered();
  if (filtered.length && !filtered.some(part => part.id === S.selectedPart)) S.selectedPart = filtered[0].id;
  const rows = resourceListHtml(filtered);
  const exclusions = (S.adjust.exclude || []).map((item) => `<div class="pw-adjust-line"><span>排除</span><code>${esc(item.part)}</code><span class="pw-muted">${esc(item.reason || '')}</span></div>`).join('');
  const tunes = (S.adjust.tune || []).map((item) => `<div class="pw-adjust-line"><span>调参</span><code>${esc(item.part)}</code><span class="pw-muted">${esc(Object.keys(item.config || {}).join('、'))}</span></div>`).join('');
  const patches = (S.adjust.patch || []).map((item) => `<div class="pw-adjust-line"><button type="button" class="pw-link" data-open-patch="${esc(item.part)}" data-open-patch-file="${esc(item.file || '')}">补丁</button><code>${esc(item.part)}</code><span class="pw-muted">${esc([item.file, item.at].filter(Boolean).join(' · '))}</span></div>`).join('');
  const hasAdjust = Boolean((S.adjust.exclude || []).length || (S.adjust.tune || []).length || (S.adjust.patch || []).length);
  const adjustLines = `${exclusions}${tunes}${patches}`;

  return `<div class="pw" data-active="${S.section}">
    <header class="pw-head">
      <div class="pw-head-main">
        <h1 data-edit-title tabindex="0" role="button">${esc(S.pack.title || S.pack.name)}</h1>
        <p class="pw-about" data-edit-about tabindex="0" role="button">${esc(S.pack.about || '添加一句话说明…')}</p>
        <div class="pw-meta"><span class="pw-name" title="${esc(S.pack.dir || '')}">${esc(S.pack.name)}</span><button class="ver-chip" type="button" data-versions title="版本记录">v${esc(S.pack.version)} ⌄</button><span>${esc(S.pack.visibility)}</span><span class="pw-state${S.built && !S.dirty ? ' is-built' : ''}">${esc(state)}</span></div>
      </div>
      <div class="pw-head-actions">
        <button class="btn" type="button" data-simple-check>检查</button>
        <button class="btn btn-primary" type="button" data-simple-build>构建</button>
        <button class="btn btn-ghost" type="button" data-publish>发布 ↗</button>
        <button class="icon-btn pw-more" type="button" data-pack-more="${esc(S.pack.dir || '')}" aria-label="更多操作" title="更多操作">⋯</button>
      </div>
    </header>
    ${S.busy ? `<div class="pw-busy" role="status" aria-live="polite">正在${esc(S.busy.label)}… <span class="pw-muted" data-busy-elapsed>0s</span></div>` : ''}
    ${S.runway ? `<div class="pw-result"><strong>${esc(S.runway.title)}</strong>${S.runway.lines.map((line) => `<div>${esc(line)}</div>`).join('')}</div>` : ''}
    ${S.issues.length ? `<div class="pw-result is-error">${S.issues.map((issue) => `<div>${esc(issue.message || issue.code)}</div>`).join('')}<button class="pw-link" type="button" data-open-manifest>打开 pack.yaml</button></div>` : ''}
    <div class="section-bar">
      ${sectionNav()}
      ${S.parts.length ? `<div class="inventory-actions">
        <button class="btn btn-small" type="button" data-upstream-check>检查上游更新</button>
        <button class="btn btn-ghost btn-small" type="button" data-add-drawer>＋ 添加资源</button>
      </div>` : ''}
    </div>
    ${bookSectionHtml()}
    <div class="pw-grid">
      <main class="pw-main">
        <section class="pw-panel inventory">
          ${upstreamHtml()}
          ${resourceToolsHtml()}
          <div id="pw-resource-list" class="pw-resources">${rows}</div>
        </section>
        ${hasAdjust ? `<section class="pw-panel">
          <div class="pw-panel-head"><h2>调整</h2><span class="pw-muted">排除 ${(S.adjust.exclude || []).length} · 调参 ${(S.adjust.tune || []).length} · 补丁 ${(S.adjust.patch || []).length}</span></div>
          <div class="pw-adjust">${adjustLines}</div>
        </section>` : ''}
      </main>
      <aside class="pw-side" ${filtered.length ? '' : 'hidden'}>${partInspector()}</aside>
    </div>
    <section class="pw-panel pw-notes">
      <div class="pw-panel-head"><h2>作者备注</h2><span class="pw-muted">只给自己看，不进包，agent 看不到</span><button class="btn btn-ghost btn-small" type="button" data-save-notes>保存备注</button></div>
      <textarea id="author-notes" class="pw-textarea pw-notes-text" data-author-notes spellcheck="false" placeholder="写给自己：为什么选它、踩过什么坑、下次注意什么">${esc(S.noteDrafts.get(S.bookPackKey) ?? S.authorNotes ?? '')}</textarea>
    </section>
    <section class="pw-panel pw-agent">
      <div class="pw-panel-head"><h2>成品视角</h2><span class="pw-muted">装完后 agent 读到的内容 · 落点按宿主算</span>${agentHostHtml()}</div>
      ${agentTabsHtml()}
      <div class="pw-agent-body">${agentBodyHtml()}</div>
    </section>
    ${S.addDrawer ? addResourceDrawer() : ''}
  </div>`;
}

function renderCanvas() {
  const canvas = $('#canvas-body');
  if (canvas.dataset.page !== S.page) {
    canvas.dataset.page = S.page;
    canvas.scrollTop = 0;
  }
  if (S.open) {
    if (S.page === 'edit') {
      const body = $('#canvas-body');
      const top = body.scrollTop;
      body.innerHTML = packSimpleView() + drawerView();
      body.scrollTop = top;
      return;
    }
    $('#canvas-body').innerHTML = S.originOn ? originView() : (S.compareOn ? compareView() : focusView());
    return;
  }
  if (S.page === 'home') { $('#canvas-body').innerHTML = homePage(); return; }
  if (S.page === 'registry') { $('#canvas-body').innerHTML = registryPage(); return; }
  if (S.page === 'resource' && S.libItem) { $('#canvas-body').innerHTML = resourceView(); return; }
  if (S.page === 'library') {
    $('#canvas-body').innerHTML = libraryPage();
    if (S.libSheet && S.libItem) {
      $('#canvas-body').innerHTML += `<div class="resource-sheet">${resourceView()}<div class="sheet-actions"><button class="sheet-expand" type="button" data-sheet-expand>独立页</button><button class="sheet-close" type="button" data-sheet-close aria-label="关闭">×</button></div></div>`;
    }
    return;
  }
  if (S.page === 'versions') { S.page = 'edit'; }
  const body = $('#canvas-body');
  const top = body.scrollTop;
  body.innerHTML = packSimpleView();
  body.scrollTop = top;
}

function originView() {
  return `<div class="compare">
    <div class="compare-head"><span>原件 · 只读</span><span class="mono">${esc(editingPath())}</span></div>
    <pre class="compare-body">${esc(S.origin || '（原件为空）')}</pre>
  </div>`;
}
function compareView() {
  const part = S.open.type === 'part' ? partOf(S.open.id) : null;
  const origin = S.origin || '';
  const current = S.draft === null ? S.text : S.draft;
  const lines = diffLines(origin, current);
  const changed = lines.some(([sign]) => sign !== ' ');
  const rows = lines.map(([sign, text]) => {
    const cls = sign === '+' ? 'add' : sign === '-' ? 'del' : '';
    return `<div class="diff-line ${cls}"><span class="diff-sign">${sign === ' ' ? '' : sign}</span><span class="diff-text">${esc(text)}</span></div>`;
  }).join('');
  return `<div class="compare">
    <div class="compare-head"><span>对比 · 原件 → 你的版本</span>${part ? `<span class="mono">${esc(editingPath())}</span>` : ''}</div>
    <div class="compare-body diff-body">${changed ? rows : '<div class="diff-empty">没有差异</div>'}</div>
  </div>`;
}

/* ---------- 聚焦编辑 ---------- */
function focusView() {
  const isPlain = S.open.type === 'plain';
  const part = isPlain ? null : partOf(S.open.id);
  const files = isPlain ? [] : (part.files || []);
  if (part && files.length === 0) {
    return `<div class="focus">
      <div class="part-banner"><div><strong>${esc(part.id)}</strong><span class="pw-kind">${esc(ROLE[part.kind] || part.kind)}</span>${part.summary ? `<p>${esc(part.summary)}</p>` : ''}</div></div>
      <div class="pw-empty">这个资源来自 ${esc(part.from)}，不是包内文件，不能在这里编辑。可以回包里调参或排除。</div>
    </div>`;
  }
  const active = isPlain ? S.open.path : (S.activeFile || (files[0] ? files[0].path : ''));
  const path = isPlain ? S.open.path : (isDirPart(part) && active ? `${part.from.slice(2)}/${active}` : part.from.slice(2));
  const raw = isPlain ? S.text : (files.find((f) => f.path === active) ? files.find((f) => f.path === active).text : '');
  const parsed = isPlain ? { attrs: [], body: S.text } : frontmatter(raw);
  const draft = S.draft === null ? parsed.body : S.draft;
  const lang = langOf(path);
  const overlay = part ? part.mode === 'overlay' : false;
  const strip = S.opened.length > 1
    ? `<div class="file-strip">${S.opened.map((key) => {
const label = key.startsWith('plain:') ? key.slice(6) : (key.split(':').slice(1).join(':') || key.split(':')[0]);
return `<button type="button" class="tab ${key === fileKey() ? 'on' : ''}" data-open-tab="${esc(key)}">${esc(label)}<span class="tab-x" data-close-tab="${esc(key)}" title="关闭">×</span></button>`;
    }).join('')}</div>`
    : '';
  return `<div class="focus">
    ${part ? `<div class="part-banner"><div><strong>${esc(part.id)}</strong><span class="pw-kind">${esc(ROLE[part.kind] || part.kind)}</span>${part.summary ? `<p>${esc(part.summary)}</p>` : ''}</div><span class="pw-muted">${(S.adjust.patch || []).filter((item) => item.part === part.id).length} 条补丁</span></div>` : ''}
    ${S.saveError ? `<div class="save-error">保存失败：${esc(S.saveError)}</div>` : ''}
    ${strip}
    <div class="focus-body">
      <div class="source"><div class="cm-host" data-editor></div></div>
    </div>
    <div class="focus-foot"><span data-pos>行 1 · 列 1</span><span>${overlay ? '叠加修改 · 原件不动' : '直接改文件'} · 自动保存 · ← 包 返回</span></div>
  </div>`;
}

/* ---------- 资源编辑抽屉 ---------- */
function resourceFileTree(files, active, patched = new Set()) {
  if (files.length <= 1) return '';
  const dot = (file) => patched.has(file.path) ? '<span class="drawer-patch-dot" title="这个文件有补丁"></span>' : '';
  const byDir = new Map();
  const dirs = new Set();
  for (const file of files) {
    const cut = file.path.lastIndexOf('/');
    const dir = cut >= 0 ? file.path.slice(0, cut) : '';
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(file);
    const parts = dir ? dir.split('/') : [];
    for (let i = 0; i < parts.length; i += 1) dirs.add(parts.slice(0, i + 1).join('/'));
  }
  const renderDir = (path, label, depth) => {
    const children = [...dirs].filter((d) => d.startsWith(path ? `${path}/` : '') && d !== path && !d.slice(path ? path.length + 1 : 0).includes('/')).sort();
    const direct = (byDir.get(path) || []).sort((a, b) => a.path.localeCompare(b.path));
    return `<div class="drawer-dir" style="padding-left:${8 + depth * 12}px">${esc(label)}</div>
      ${children.map((d) => renderDir(d, d.split('/').pop(), depth + 1)).join('')}
      ${direct.map((file) => `<button type="button" class="drawer-file${file.path === active ? ' on' : ''}" style="padding-left:${18 + depth * 12}px" data-part-file="${esc(file.path)}"><span>${esc(file.path.split('/').pop())}</span>${dot(file)}</button>`).join('')}`;
  };
  const roots = [...dirs].filter((d) => !d.includes('/')).sort();
  const rootFiles = (byDir.get('') || []).sort((a, b) => a.path.localeCompare(b.path));
  return `${roots.map((d) => renderDir(d, d, 0)).join('')}${rootFiles.map((file) => `<button type="button" class="drawer-file${file.path === active ? ' on' : ''}" style="padding-left:8px" data-part-file="${esc(file.path)}"><span>${esc(file.path)}</span>${dot(file)}</button>`).join('')}`;
}

function drawerView() {
  if (!S.open || S.open.type !== 'part') return '';
  const part = partOf(S.open.id);
  if (!part) return '';
  const files = part.files || [];
  const active = S.activeFile || (files[0] ? files[0].path : '');
  const patches = (S.adjust.patch || []).filter((item) => item.part === part.id);
  return `<div class="editor-scrim" data-back></div>
    <aside class="editor-drawer" role="dialog" aria-modal="true" aria-label="${esc(part.id)}">
      <header class="drawer-head">
        <div class="drawer-title"><strong>${esc(part.id)}</strong><span class="pw-kind">${esc(ROLE[part.kind] || part.kind)}</span>${part.summary ? `<p>${esc(part.summary)}</p>` : ''}</div>
        <div class="drawer-meta">
          <button class="drawer-tool ${S.peek === 'origin' ? 'on' : ''}" type="button" data-peek="origin">原件</button>
          <button class="drawer-tool ${S.peek === 'diff' ? 'on' : ''}" type="button" data-peek="diff">对比</button>
          ${S.saveFailed ? '<button class="drawer-tool is-danger" type="button" data-retry>重试</button><button class="drawer-tool" type="button" data-discard>放弃</button>' : ''}
          <span class="fsaved ${S.saveFailed ? 'failed' : ''}" data-saved>${S.saveFailed ? '保存失败' : '已保存'}</span>
          <span>${patches.length} 条补丁</span>
          ${patches.length ? `<button class="drawer-tool" type="button" data-undo-part="${esc(part.id)}">撤销补丁</button>` : ''}
          <button class="drawer-close" type="button" data-back aria-label="关闭">×</button>
        </div>
      </header>
      <div class="drawer-body">
        ${files.length > 1 ? `<select class="mobile-files input" aria-label="切换文件">${files.map(f => `<option value="${esc(f.path)}" ${f.path === active ? 'selected' : ''}>${esc(f.path)}${patches.some(p => p.file === f.path) ? ' · 补丁' : ''}</option>`).join('')}</select><nav class="drawer-files">${resourceFileTree(files, active, new Set(patches.map((item) => item.file || '')))}${patches.length ? `<div class="drawer-patches"><div class="drawer-dir">补丁</div>${patches.map((item) => `<button type="button" class="drawer-patch" data-part-file="${esc(item.file || active)}"><code>${esc(item.file || '正文')}</code>${item.at ? `<span>${esc(item.at)}</span>` : ''}</button>`).join('')}</div>` : ''}</nav>` : ''}
        <div class="drawer-edit">${focusView()}<div id="editor-peek" hidden></div></div>
      </div>
    </aside>`;
}

let peekTimer = null;
function schedulePeekRender() {
  clearTimeout(peekTimer);
  peekTimer = setTimeout(() => { if (S.peek === 'diff') renderPeek(); }, 350);
}
function renderPeek() {
  const root = document.querySelector('#editor-peek');
  if (!root) return;
  for (const button of document.querySelectorAll('[data-peek]')) {
    button.classList.toggle('on', button.dataset.peek === S.peek);
  }
  if (!S.open || !S.peek) { root.hidden = true; root.innerHTML = ''; return; }
  const origin = S.origin || '';
  const current = S.draft === null ? S.text : S.draft;
  let body;
  if (S.peek === 'origin') {
    body = `<pre class="peek-pre">${esc(origin || '（原件为空）')}</pre>`;
  } else {
    const lines = diffLines(origin, current);
    const changed = lines.some(([sign]) => sign !== ' ');
    body = changed
      ? lines.map(([sign, text]) => `<div class="diff-line ${sign === '+' ? 'add' : sign === '-' ? 'del' : ''}"><span class="diff-sign">${sign === ' ' ? '' : sign}</span><span class="diff-text">${esc(text)}</span></div>`).join('')
      : '<div class="diff-empty">没有差异</div>';
  }
  root.hidden = false;
  root.innerHTML = `<aside class="peek-panel" aria-label="${S.peek === 'origin' ? '原件' : '对比'}">
    <header class="peek-head"><span>${S.peek === 'origin' ? '原件 · 只读' : '对比 · 原件 → 当前'}</span><code>${esc(editingPath())}</code><button type="button" data-peek-close aria-label="关闭">×</button></header>
    <div class="peek-body">${body}</div>
  </aside>`;
}

/* ---------- 状态 ---------- */
function editingPath() {
  if (!S.open) return '';
  if (S.open.type === 'plain') return S.open.path;
  const part = partOf(S.open.id);
  if (!part) return '';
  const files = part.files || [];
  const active = S.activeFile || (files[0] ? files[0].path : '');
  return isDirPart(part) && active ? `${part.from.slice(2)}/${active}` : part.from.slice(2);
}

function renderStatus() {
  const main = $('#topbar-main');
  if (!main) return;
  if (S.open && !(S.page === 'edit' && S.open.type === 'part')) {
    const path = editingPath();
    const lang = langOf(path);
    const part = S.open.type === 'part' ? partOf(S.open.id) : null;
    const overlay = part ? part.mode === 'overlay' : false;
    main.innerHTML = `<button class="pack-name" type="button" data-back title="回到包页">${esc(S.pack.title || S.pack.name)}</button>
      <span class="sep">/</span>
      <span class="fpath">${esc(part ? part.id : path)}</span>
      <span class="flang">${esc(part ? (ROLE[part.kind] || part.kind) : lang)}</span>
      <span class="fsaved ${S.saveFailed ? 'failed' : ''}" data-saved>${S.saveFailed ? '保存失败' : '已保存'}</span>
      <span class="spacer"></span>
      ${S.saveFailed ? '<button class="btn btn-ghost btn-small" type="button" data-retry>重试</button><button class="btn btn-ghost btn-small" type="button" data-discard>放弃改动</button>' : ''}
      ${overlay ? `<button class="btn btn-ghost btn-small ${S.originOn ? 'on' : ''}" type="button" data-origin>${S.originOn ? '回到编辑' : '原件'}</button>` : ''}
      ${overlay ? `<button class="btn btn-ghost btn-small ${S.compareOn ? 'on' : ''}" type="button" data-compare>${S.compareOn ? '回到编辑' : '对比'}</button>` : ''}
      ${part && part.kind === 'doc' ? `<select class="role-select" data-part-role="${esc(part.id)}" title="这个资料的用法"><option value="knowledge" ${part.role !== 'prompt' ? 'selected' : ''}>知识</option><option value="prompt" ${part.role === 'prompt' ? 'selected' : ''}>提示词</option></select>` : ''}`;
  } else if (S.page === 'resource' && S.libItem) {
    const kindLabel = LIB_KINDS[S.libItem.item.kind] || S.libItem.item.kind;
    const packCrumb = S.libReturn === 'pack' && S.pack;
    main.innerHTML = `<nav class="crumbs">
      ${packCrumb
        ? `<button type="button" data-crumb="pack">${esc(S.pack.title || S.pack.name)}</button><span class="crumb-sep">/</span><button type="button" data-crumb="resources">资源</button>`
        : '<button type="button" data-crumb="library">资源库</button>'}
      <span class="crumb-sep">/</span><span class="crumb-kind">${esc(kindLabel)}</span>
      <span class="crumb-sep">/</span><strong class="crumb-now">${esc(S.libItem.item.id)}</strong>
    </nav>`;
  } else if (S.page === 'edit' && S.pack) {
    main.innerHTML = `<span class="sep">/</span><button class="switch-pack" type="button" data-packs title="切换包">${esc(S.pack.title || S.pack.name)} <span aria-hidden="true">⌄</span></button>`;
  } else {
    main.replaceChildren();
  }
}

let codePreview = null;
function destroyCodePreview() {
  if (codePreview) { codePreview.destroy(); codePreview = null; }
}
function mountResourceCode() {
  destroyCodePreview();
  if (!(S.page === 'resource' || S.libSheet) || !S.libItem) return;
  const host = document.querySelector('[data-code-host]');
  if (!host) return;
  const language = langOf(S.libItem.target || '');
  codePreview = window.PackHubEditor?.mountPreview(host, { doc: S.libItem.text || '', language });
}

function render() {
  if (!S.pack && !['home', 'registry', 'library', 'resource'].includes(S.page)) return;
  hideTip();
  document.body.classList.toggle('editing-mode', !!S.open);
  document.body.classList.toggle('home-mode', (S.page === 'home' || S.page === 'registry' || ((S.page === 'library' || S.page === 'resource') && S.fromHome)) && !S.open);
  document.body.classList.toggle('resource-mode', S.page === 'resource' && !S.open);
  document.body.classList.toggle('pack-mode', S.page === 'edit' && (!S.open || S.open.type === 'part'));
  const active = S.page === 'resource' ? 'library' : S.page;
  document.body.dataset.page = S.page;
  for (const el of document.querySelectorAll('.site-nav [data-home-registry], .site-nav [data-home-library]')) {
    if (el.hasAttribute('data-home-' + active)) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
  const title = S.page === 'edit' ? S.pack?.title || S.pack?.name : { library: '资源库', registry: '仓库', resource: S.libItem?.item.id }[S.page];
  document.title = title ? `${title} · PackHub` : 'PackHub';
  const badge = document.querySelector('[data-open-count]');
  if (badge) badge.textContent = S.opened.length ? String(S.opened.length) : '';
  renderTree();
  renderRemotes();
  renderCanvas();
  renderStatus();
  mountEditor();
  renderPeek();
  mountResourceCode();
  syncHash('replace');
}

/* ---------- 数据 ---------- */
async function refresh(notice) {
  const { data } = await api('/api/state');
  const library = await api('/api/library');
  S.library = (library.data && library.data.items) || [];
  const packs = await api('/api/packs');
  S.packs = (packs.data && packs.data.packs) || [];
  S.libraryError = !(library.data && library.data.ok);
  if (!data.ok) {
    S.pack = null;
    S.parts = [];
    S.selectedPart = '';
    S.open = null;
    S.page = 'home';
    render();
    toast((data.issues && data.issues[0] && data.issues[0].message) || '读不到包', true);
    return;
  }
  S.pack = data.pack;
  const bookPackKey = `${data.pack.dir || ''}\u0000${data.pack.name || ''}`;
  if (S.bookPackKey !== bookPackKey) {
    S.bookPackKey = bookPackKey;
    S.section = 'resources';
    S.resourceQuery = '';
    S.resourceKind = 'all';
    S.resourceFilter = '';
    S.selectedPart = '';
    S.upstream = null;
    S.runway = null;
    $('#canvas-body').scrollTop = 0;
    S.bookEdit = false;
    S.bookDraft = null;
    S.bookPart = '';
    S.bookError = '';
    bookSession = newBookSession();
  }
  S.books = data.books || [];
  if (!S.bookPart || !S.books.some((book) => book.id === S.bookPart)) S.bookPart = S.books[0]?.id || '';
  S.nodes = data.nodes || [];
  S.remotes = data.remotes || [];
  S.parts = data.parts || [];
  if (!S.selectedPart || !S.parts.some((p) => p.id === S.selectedPart)) S.selectedPart = S.parts[0]?.id || '';
  S.edits = data.edits || [];
  S.adjust = data.adjust || {};
  S.built = data.built;
  S.dirty = !!data.dirty;
  S.preview = data.preview || { content: '', files: [] };
  S.references = data.references || [];
  if (S.agentHost !== 'dsh') {
    const p = await api(`/api/preview?host=${encodeURIComponent(S.agentHost)}`);
    if (p.data && p.data.ok) S.preview = p.data;
  }
  const notes = await api('/api/author-notes');
  S.authorNotes = notes.data?.text || '';
  const seenIssues = new Set();
  S.issues = [...(data.issues || []), ...(data.preview?.issues || [])].filter((issue) => {
    const key = `${issue.code}:${issue.message}`;
    if (seenIssues.has(key)) return false;
    seenIssues.add(key);
    return true;
  });
  if (S.expanded.size === 0) for (const n of S.nodes) if (n.type === 'dir') S.expanded.add(n.path);
  if (S.open && S.open.type === 'part' && !partOf(S.open.id)) S.open = null;
  render();
  if (notice) toast(notice);
}

async function openPart(id) {
  closeImport();
  S.libSheet = false;
  const part = partOf(id);
  if (!part) return;
  const first = part.files && part.files[0];
  await openPartFile(id, isDirPart(part) && first ? first.path : '');
}
async function guardDirty() {
  if (!S.open || S.draft === null) return true;
  clearTimeout(saveTimer);
  if (await saveOpen(true)) return true;
  const leave = window.confirm(`保存失败：${S.saveError || '未知错误'}\n\n放弃这次改动并继续？`);
  if (!leave) { toast('保存失败，先修好或点「放弃改动」', true); return false; }
  S.draft = null;
  S.saveError = '';
  S.saveFailed = false;
  return true;
}

async function openPartFile(id, path) {
  const part = partOf(id);
  if (!part) return;
  if (!(await guardDirty())) return;
  const file = (part.files || []).find((f) => f.path === path) || (part.files || [])[0];
  const key = isDirPart(part) && file ? file.path : '';
  const edit = [...S.edits].reverse().find((e) => e.part === id && (key ? e.file === key : !e.file));
  const stripBom = (value) => String(value ?? '').replace(/^\uFEFF/, '');
  const origin = stripBom(file ? file.text : '');
  const text = stripBom(edit && typeof edit.with === 'string' ? edit.with : origin);

  // 同一个抽屉里换文件：只换编辑器内容和选中态，不重建包页/抽屉，避免闪一下。
  const sameDrawer = S.open && S.open.type === 'part' && S.open.id === id
    && document.querySelector('.editor-drawer') && cm && S.tab === 'edit' && !S.originOn && !S.compareOn;
  if (sameDrawer) {
    S.activeFile = key;
    S.peek = '';
    S.origin = origin;
    S.text = text;
    S.draft = null;
    const savedDraft = (() => { try { return localStorage.getItem(draftKey()); } catch { return null; } })();
    if (savedDraft !== null) { S.draft = savedDraft; toast(`已恢复草稿：${editingPath()}${draftStamp()}`); }
    const next = S.draft !== null ? S.draft : frontmatter(text).body;
    S.suppressChange = true;
    cm.setValue(next);
    S.suppressChange = false;
    cm.scrollToTop();
    if ($('.mobile-files')) $('.mobile-files').value = key;
    for (const button of document.querySelectorAll('.drawer-file')) {
      button.classList.toggle('on', button.dataset.partFile === key);
    }
    const savedEl = document.querySelector('[data-saved]');
    if (savedEl) { savedEl.textContent = '已保存'; savedEl.classList.remove('failed'); }
    S.lastFile = { type: 'part', id, activeFile: key };
    S.saveError = '';
    S.saveFailed = false;
    renderPeek();
    requestAnimationFrame(() => cm?.focus());
    return;
  }

  destroyEditor();
  S.selectedDir = '';
  S.open = { type: 'part', id };
  S.draft = null;
  S.tab = 'edit';
  S.relation = false;
  S.originOpen = false;
  S.originOn = false;
  S.compareOn = false;
  S.peek = '';
  S.activeFile = key;
  const savedDraft = (() => { try { return localStorage.getItem(draftKey()); } catch { return null; } })();
  if (savedDraft !== null) { S.draft = savedDraft; toast(`已恢复草稿：${editingPath()}${draftStamp()}`); }
  S.origin = origin;
  S.text = text;
  S.lastFile = { type: 'part', id, activeFile: key };
  rememberOpen();
  S.expandedParts.add(id);
  setSideTab('files');
  render();
  requestAnimationFrame(() => cm?.focus());
}
async function openPlain(path) {
  closeImport();
  const { status, data } = await api(`/api/file?path=${encodeURIComponent(path)}`);
  if (status !== 200 || !data.ok) { toast(data.issues?.[0]?.message || '打不开文件', true); return; }
  if (!(await guardDirty())) return;
  destroyEditor();
  S.open = { type: 'plain', path };
  const plainText = String(data.text ?? '').replace(/^\uFEFF/, '');
  S.text = plainText;
  S.origin = plainText;
  S.lastFile = { type: 'plain', path };
  S.selectedDir = '';
  rememberOpen();
  S.draft = null;
  S.relation = false;
  S.originOpen = false;
  setSideTab('files');
  render();
  requestAnimationFrame(() => cm?.focus());
}

async function leaveEditor() {
  const last = S.open && S.open.type === 'part' ? S.open.id : '';
  closePopover();
  clearTimeout(saveTimer);
  if (S.draft !== null) {
    const saved = await saveOpen(true);
    if (!saved) { render(); return; } // 失败留在编辑面，草稿不丢，等用户修或放弃
  }
  const drawer = document.querySelector('.editor-drawer');
  const scrim = document.querySelector('.editor-scrim');
  if (drawer) {
    drawer.classList.add('is-closing');
    scrim?.classList.add('is-closing');
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  destroyEditor();
  S.open = null;
  S.draft = null;
  S.peek = '';
  S.relation = false;
  S.originOpen = false;
  setSideTab('library');
  await refresh();
  if (!last) return;
  const row = $('.pw-row.is-selected');
  if (row && S.section === 'resources') {
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest' });
  }
}

function diffLines(before, after) {
  const a = String(before).replace(/\r\n/g, '\n').split('\n');
  const b = String(after).replace(/\r\n/g, '\n').split('\n');
  const n = a.length; const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) {
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const out = []; let i = 0; let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push([' ', a[i]]); i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(['-', a[i]]); i += 1; }
    else { out.push(['+', b[j]]); j += 1; }
  }
  while (i < n) { out.push(['-', a[i]]); i += 1; }
  while (j < m) { out.push(['+', b[j]]); j += 1; }
  return out;
}

/* ---------- 保存 ---------- */
let saveSeq = 0;
async function saveOpen(silent) {
  if (!S.open) return true;
  const savedEl = document.querySelector('[data-saved]');
  S.saveFailed = false;
  if (savedEl) { savedEl.textContent = '保存中…'; savedEl.classList.remove('failed'); }
  const target = S.open.type === 'part' ? `part:${S.open.id}` : `plain:${S.open.path}`;
  const seq = ++saveSeq;
  const part = S.open.type === 'part' ? partOf(S.open.id) : null;
  const parsed = S.open.type === 'part' ? frontmatter(S.text) : { prefix: '', body: S.text };
  const body = S.draft === null ? parsed.body : S.draft;
  const full = (parsed.prefix + body).replace(/^\uFEFF/, '');
  let result;
  try {
    if (S.open.type === 'plain' && S.open.path === 'pack.yaml') {
// pack.yaml 只能走 intent 接口：先编译校验，失败不写盘
result = await api('/api/intent/write', { method: 'POST', body: JSON.stringify({ text: full }) });
    } else if (part && part.mode === 'overlay') {
const file = isDirPart(part) && S.activeFile ? S.activeFile : undefined;
result = await api('/api/edit', { method: 'POST', body: JSON.stringify({ part: part.id, ...(file ? { file } : {}), with: full }) });
    } else {
const path = part
  ? (isDirPart(part) && S.activeFile ? `${part.from.slice(2)}/${S.activeFile}` : part.from.slice(2))
  : S.open.path;
result = await api('/api/fs/write', { method: 'POST', body: JSON.stringify({ path, text: full }) });
    }
  } catch (err) {
    S.saveFailed = true;
    S.saveError = (err && err.message) || '保存失败';
    try { localStorage.setItem(draftKey(), body); markDraft(); } catch { /* 私密模式就不存 */ }
    if (savedEl) { savedEl.textContent = '保存失败'; savedEl.classList.add('failed'); }
    toast(S.saveError, true);
    render();
    return false;
  }
  if (seq !== saveSeq) return true; // 迟到的响应不覆盖更新的内容
  if (!(result.status === 200 && result.data.ok)) {
    const message = result.data.issues?.[0]?.message || '保存失败';
    S.saveFailed = true;
    S.saveError = message;
    try { localStorage.setItem(draftKey(), body); markDraft(); } catch { /* 私密模式就不存 */ }
    if (savedEl) { savedEl.textContent = '保存失败'; savedEl.classList.add('failed'); }
    toast(message, true);
    render();
    return false;
  }
  const current = S.open ? (S.open.type === 'part' ? `part:${S.open.id}` : `plain:${S.open.path}`) : '';
  if (current !== target) return true; // 已经切到别的文件，不把旧内容写进新状态
  S.text = full;
  if (S.draft === body) S.draft = null;
  try { localStorage.removeItem(draftKey()); localStorage.removeItem(draftAtKey()); } catch { /* 忽略 */ }
  // 本地同步：不刷新整页也能在切文件/切回来时看到刚存的内容。
  if (S.open.type === 'part') {
    const part = partOf(S.open.id);
    if (part) {
      const key = S.activeFile || '';
      const file = (part.files || []).find((f) => f.path === key) || (part.files || [])[0];
      if (part.mode === 'overlay') {
        S.edits = S.edits.filter((e) => !(e.part === part.id && (e.file ?? '') === key));
        S.edits.push({ part: part.id, ...(key ? { file: key } : {}), with: full });
        const patches = (S.adjust.patch ?? []).filter((e) => !(e.part === part.id && (e.file ?? '') === key));
        patches.push({ part: part.id, ...(key ? { file: key } : {}), with: full });
        S.adjust.patch = patches;
        renderTree();
      } else if (file) {
        file.text = full;
      }
    }
  }
  S.dirty = true;
  S.saveError = '';
  if (savedEl) { savedEl.textContent = S.draft === null ? '已保存' : '未保存'; savedEl.classList.remove('failed'); }
  if (silent) return true;
  await refresh('已保存');
  return true;
}

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveOpen(true), 700);
}

/* ---------- 浮层 ---------- */
function closePopover() { $('#popover').hidden = true; $('#popover').innerHTML = ''; }
function placePopover(anchor) {
  const el = $('#popover');
  el.hidden = false;
  el.style.visibility = 'hidden';
  const rect = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { right: window.innerWidth - 24, top: 64, bottom: 64 };
  const width = el.offsetWidth || 300;
  const height = el.offsetHeight; // 用实际高度，别拿固定值猜——表单比旧浮层高，旧写法会把它顶到屏幕外。
  let left = Math.min(rect.right - width, window.innerWidth - width - 16);
  left = Math.max(8, left);
  let top = rect.bottom + 8;
  if (top + height > window.innerHeight - 8) top = Math.min(rect.top - height - 8, window.innerHeight - height - 8);
  top = Math.max(8, top);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.visibility = '';
}
function openPopover(html, anchor) { $('#popover').innerHTML = html; placePopover(anchor); }
function metaPopover(kind, anchor) {
  const isTitle = kind === 'title';
  const value = isTitle ? S.pack.title || '' : S.pack.about || '';
  // 系统生成的默认标题是建议值：聚焦就整段选中，第一次输入直接替换。
  // 用户自己写过的标题是真实值，保持普通编辑（可以点进去改一个字）。
  const suggestedTitle = isTitle && /^未命名整合包(?: \d+)?$/.test(value);
  openPopover(`<h3>${isTitle ? '包名' : '一句话说明'}</h3>
    <div class="field"><span>${isTitle ? '别人怎么称呼这个包' : '这个包替使用者做完了什么'}</span>
${isTitle ? `<input class="input" id="meta-value" aria-label="元信息" ${suggestedTitle ? 'data-suggestion' : ''} value="${esc(value)}" placeholder="别人怎么称呼这个包" />` : `<textarea class="input" id="meta-value" aria-label="元信息" rows="4" placeholder="这个包替使用者做完了什么">${esc(value)}</textarea>`}
    </div>
    <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-meta-go="${kind}">保存</button></div>`, anchor);
  setTimeout(() => $('#meta-value')?.focus(), 30);
}
function shipRegistryKind() {
  try { return localStorage.getItem('packhub-ship-registry-kind') || (S.pack?.visibility === 'public' ? 'public' : 'private'); }
  catch { return S.pack?.visibility === 'public' ? 'public' : 'private'; }
}
function shipRegistryPath(kind = shipRegistryKind()) {
  const fallback = kind === 'private' ? 'F:/packhub-register-pri' : 'tmp/workbench-registry';
  try {
    const saved = localStorage.getItem(`packhub-ship-registry-${kind}`) || '';
    // 私有仓库已从 tmp 迁到 F 盘：只迁移仍指向旧位置的值，用户自己选的目录保持不动。
    if (kind === 'private' && saved.replace(/\\/g, '/').endsWith('tmp/workbench-private-registry')) {
      localStorage.setItem(`packhub-ship-registry-${kind}`, fallback);
      return fallback;
    }
    return saved || fallback;
  } catch { return fallback; }
}
function rememberShipRegistry(kind, path) {
  try { localStorage.setItem('packhub-ship-registry-kind', kind); localStorage.setItem(`packhub-ship-registry-${kind}`, path); } catch { /* 私密模式就不记 */ }
}
async function shipPopover(anchor) {
  const kind = shipRegistryKind();
  const registryPath = shipRegistryPath(kind);
  await loadRegistryConfigs();
  const configured = S.registryConfigs || [];
  let published = [];
  try {
    const { data } = await api(`/api/versions?registry=${encodeURIComponent(registryPath)}`);
    published = data.registry || [];
  } catch { published = []; }
  const current = S.pack.version;
  const suggested = published.includes(current) ? current.replace(/(\d+)$/, (m) => String(Number(m) + 1)) : current;
  const hint = suggested !== current ? `<div class="attr-hint">v${esc(current)} 已经发布过，这里先填 v${esc(suggested)}。</div>` : '';
  openPopover(`<h3>发布 ${esc(S.pack.title || S.pack.name)}</h3>
    <div class="field"><span>版本</span><input class="input" id="ship-version" aria-label="版本" data-suggestion value="${esc(suggested)}" />${hint}</div>
    <div class="field"><span>可见性</span><select class="input" id="ship-visibility" aria-label="可见性">
      ${['public', 'unlisted', 'internal', 'private'].map((v) => `<option value="${v}" ${S.pack.visibility === v ? 'selected' : ''}>${v}</option>`).join('')}
    </select></div>
    <div class="field"><span>仓库</span><select class="input" id="ship-registry-kind" aria-label="仓库类型">
      <option value="public" ${kind === 'public' ? 'selected' : ''}>公开仓库（只收 public）</option>
      <option value="private" ${kind === 'private' ? 'selected' : ''}>私有仓库（可收 private）</option>
    </select></div>
    <div class="field"><span>已配置仓库</span><select class="input" id="ship-registry-configured" aria-label="已配置仓库">
      <option value="">自定义目录…</option>
      ${configured.map((r) => {
        const root = r.root || String(r.url || '').replace(/\/index\.json$/, '');
        return `<option value="${esc(root)}" ${root === registryPath ? 'selected' : ''}>${esc(r.name)}${r.default ? ' · 默认' : ''}${r.visibility === 'private' ? ' · 私有' : ''}</option>`;
      }).join('')}
    </select></div>
    <div class="field"><span>仓库目录</span><input class="input" id="ship-registry" aria-label="仓库目录" value="${esc(registryPath)}" /></div>
    <div class="attr-hint">私有仓库会在根目录写 .packhub-registry.json；已登记到本机配置的仓库可在 PAL 里按名字安装。</div>
    <details class="ship-more"><summary>发布信息（可选）</summary>
      <div class="field"><span>许可证</span><input class="input" id="ship-license" aria-label="许可证" value="${esc(S.pack.license ?? '')}" /></div>
      <div class="field"><span>主页</span><input class="input" id="ship-homepage" aria-label="主页" value="${esc(S.pack.homepage ?? '')}" /></div>
      <div class="field"><span>关键词（逗号）</span><input class="input" id="ship-keywords" aria-label="关键词" value="${esc((S.pack.keywords || []).join(', '))}" /></div>
    </details>
    <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-ship-go>发布 v${esc(suggested)}</button></div>`, anchor);
}
function newFilePopover(kind, anchor) {
  openPopover(`<h3>${kind === 'dir' ? '新建目录' : '新建文件'}</h3>
    <div class="field"><span>路径（相对包目录）</span><input class="input" id="new-path" data-suggestion value="${kind === 'dir' ? 'resources/skills/' : 'resources/notes.md'}" placeholder="${kind === 'dir' ? 'resources/skills/' : 'resources/notes.md'}" /></div>
    <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-new-go data-kind="${kind}">创建</button></div>`, anchor);
  setTimeout(() => $('#new-path')?.focus(), 30);
}

/* ---------- 删除整合包 ---------- */
function bytesLabel(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 包没了，浏览器里它留下的草稿也一起清掉，不然重新建同名包会「恢复」到旧内容。 */
function clearDrafts(packName) {
  if (!packName) return;
  try {
    const prefix = `packhub-draft:${packName}:`;
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(prefix)) localStorage.removeItem(key);
    }
  } catch { /* 私密模式就不清 */ }
}

async function askDeletePack(dir, anchor) {
  if (!dir) { toast('读不到这个包的目录', true); return; }
  const { data } = await api(`/api/packs/inspect?dir=${encodeURIComponent(dir)}`);
  if (!data.ok) { toast((data.issues && data.issues[0] && data.issues[0].message) || '读不到这个包', true); return; }
  const pack = data.pack;
  openPopover(`<h3>删除「${esc(pack.title || pack.name || '这个包')}」？</h3>
    <div class="delete-facts">
      <div><span>目录</span><code>${esc(pack.dir)}</code></div>
      <div><span>内容</span>${pack.resources} 个资源 · ${pack.files} 个文件 · ${bytesLabel(pack.bytes)}</div>
      <div><span>产物</span>${pack.built ? 'build/ 与 .phub 会一起删除' : '还没有构建产物'}</div>
    </div>
    <p class="attr-hint">整个目录会被删除，不进回收站。registry 里已经发布的版本不受影响。</p>
    <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-danger" type="button" data-pack-delete-go="${esc(pack.dir)}" data-pack-delete-name="${esc(pack.name || '')}">删除</button></div>`, anchor);
  setTimeout(() => document.querySelector('#popover [data-popover-close]')?.focus(), 30);
}

/* ---------- 事件 ---------- */
document.addEventListener('click', async (event) => {
  if (!event.target.closest('#popover')) closePopover();
  if (event.target.closest('[data-home],[data-home-library],[data-home-registry]')) {
    if (S.open) await leaveEditor();
    if (S.open) return;
    S.addDrawer = false;
    S.libSheet = false;
  }
  if (event.target.closest('[data-home]')) { if (location.hash === '#/' || !location.hash) { S.page = 'home'; S.fromHome = false; render(); } else location.hash = '#/'; return; }
  if (event.target.closest('[data-home-library]')) { if (location.hash === '#/library') { S.page = 'library'; S.fromHome = true; render(); } else location.hash = '#/library'; return; }
  if (event.target.closest('[data-home-registry]')) { if (location.hash === '#/registry') { S.page = 'registry'; await loadRegistry(); render(); } else location.hash = '#/registry'; return; }
  const regOpen = event.target.closest('[data-reg-open]');
  if (regOpen) { S.registryEntry = regOpen.dataset.regOpen; syncHash('push'); render(); return; }
  if (event.target.closest('[data-reg-back]')) { S.registryEntry = ''; syncHash('push'); render(); return; }
  const regCopy = event.target.closest('[data-reg-copy]');
  if (regCopy) { try { await navigator.clipboard.writeText(regCopy.dataset.regCopy); toast('已复制 install'); } catch { toast('复制失败，请手动选择', true); } return; }
  if (event.target.closest('[data-reg-working]') && S.pack) { location.hash = `#/p/${S.pack.name}`; return; }
  if (event.target.closest('[data-reg-publish]')) {
    if (S.pack) { await shipPopover(event.target.closest('[data-reg-publish]')); return; }
    toast('先打开一个整合包，再发布到这里', true); location.hash = '#/'; return;
  }
  const regSetupOpen = event.target.closest('[data-reg-setup-open]');
  if (regSetupOpen) { await loadRegistryConfigs(); registrySetupPopover(regSetupOpen); return; }
  if (event.target.closest('[data-reg-pick]')) {
    try {
      const { data } = await api('/api/registry/pick', { method: 'POST', body: '{}' });
      const pathEl = $('#reg-setup-path');
      if (pathEl) pathEl.value = data.path;
    } catch (err) { toast((err && err.message) || '选择目录失败，请手动填路径', true); }
    return;
  }
  if (event.target.closest('[data-reg-setup-save]')) {
    const path = ($('#reg-setup-path')?.value || '').trim();
    const name = ($('#reg-setup-name')?.value || '').trim();
    const kindValue = $('#reg-setup-kind')?.value || '';
    if (!path) { toast('先选择仓库目录', true); return; }
    if (!name) { toast('给这个仓库起个名字', true); return; }
    if (kindValue !== 'public' && kindValue !== 'private') { toast('先选仓库类型', true); return; }
    const kind = kindValue;
    const setDefault = !!$('#reg-setup-default')?.checked;
    try {
      const { data } = await api('/api/registry/register', { method: 'POST', body: JSON.stringify({ path, kind, name, setDefault }) });
      rememberShipRegistry(data.visibility || kind, data.root || path);
      try { localStorage.setItem('packhub-ship-registry-kind', data.visibility || kind); } catch { /* 忽略 */ }
      closePopover();
      await loadRegistryConfigs();
      await loadRegistry();
      syncHash('replace');
      render();
      toast(`仓库「${data.name}」已登记，PAL 可按名字安装`);
    } catch (err) { toast((err && err.message) || '登记失败', true); }
    return;
  }
  if (event.target.id === 'sheet') { closeImport(); return; }
  const libRow = event.target.closest('[data-lib-kind]');
  if (libRow && libRow.dataset.inPack) { await openPart(libRow.dataset.libId || libRow.dataset.libAdd); return; }

  if (event.target.closest('[data-pack-root]')) { if (S.open) { await leaveEditor(); return; } S.relation = false;
  S.originOpen = false; render(); return; }
  const row = event.target.closest('[data-part]');
  if (row) {
    await openPart(row.dataset.part);
    return;
  }
  const plain = event.target.closest('[data-plain]');
  if (plain) { await openPlain(plain.dataset.plain); return; }
  if (event.target.closest('[data-save]')) { await saveOpen(); return; }
  if (event.target.closest('[data-tab]')) { S.tab = event.target.closest('[data-tab]').dataset.tab; render(); return; }
  if (event.target.closest('[data-versions]')) { await openVersions(event.target.closest('[data-versions]')); return; }
  if (event.target.closest('[data-publish]')) { await shipPopover(event.target.closest('[data-publish]')); return; }
  if (event.target.closest('[data-origin]')) {
    S.originOn = !S.originOn;
    S.compareOn = false;
    if (S.originOn) destroyEditor();
    renderCanvas();
    renderStatus();
    mountEditor();
    if (!S.originOn) requestAnimationFrame(() => cm?.focus());
    return;
  }
  const peekBtn = event.target.closest('[data-peek]');
  if (peekBtn) {
    const mode = peekBtn.dataset.peek;
    S.peek = S.peek === mode ? '' : mode;
    renderPeek();
    return;
  }
  if (event.target.closest('[data-peek-close]')) { S.peek = ''; renderPeek(); return; }
  if (event.target.closest('[data-compare]')) {
    S.compareOn = !S.compareOn;
    S.originOn = false;
    if (S.compareOn) destroyEditor();
    renderCanvas();
    renderStatus();
    mountEditor();
    if (!S.compareOn) requestAnimationFrame(() => cm?.focus());
    return;
  }
  const viewVersion = event.target.closest('[data-version-view]');
  if (viewVersion) {
    const hash = viewVersion.dataset.versionView;
    const { data } = await api(`/api/version/tree?commit=${encodeURIComponent(hash)}`);
    const files = data.ok ? data.files : [];
    openPopover(`<h3>这一版的文件</h3>
      <div class="ver-files">${files.length ? files.map((f) => `<button class="ver-file" type="button" data-version-file="${esc(f)}" data-commit="${esc(hash)}">${esc(f)}</button>`).join('') : '<div class="attr-hint">读不到文件</div>'}</div>`, viewVersion);
    return;
  }
  const viewFile = event.target.closest('[data-version-file]');
  if (viewFile) {
    const hash = viewFile.dataset.commit;
    const path = viewFile.dataset.versionFile;
    const { data } = await api(`/api/version/file?commit=${encodeURIComponent(hash)}&path=${encodeURIComponent(path)}`);
    if (!data.ok) { toast(data.issues?.[0]?.message || '读不到这个文件', true); return; }
    openPopover(`<h3 class="mono">${esc(path)}</h3><pre class="ver-content">${esc(data.text)}</pre>
      <div class="row"><button class="btn btn-ghost" type="button" data-version-view="${esc(hash)}">返回列表</button></div>`, document.querySelector('#versions') || viewFile);
    return;
  }
  const forkVersion = event.target.closest('[data-version-fork]');
  if (forkVersion) {
    const hash = forkVersion.dataset.versionFork;
    openPopover(`<h3>以这一版为起点？</h3>
      <div class="field"><span>提交</span><div class="mono">${esc(hash.slice(0, 7))}</div></div>
      <div class="attr-hint">会复制成一个新的工作目录，版本号 patch +1；当前工作区不动。</div>
      <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-version-fork-go="${esc(hash)}">创建副本</button></div>`, forkVersion);
    return;
  }
  if (event.target.closest('[data-version-fork-go]')) {
    const hash = event.target.closest('[data-version-fork-go]').dataset.versionForkGo;
    const { data } = await api('/api/version/fork', { method: 'POST', body: JSON.stringify({ commit: hash }) });
    if (!data.ok) { toast(data.issues?.[0]?.message || '创建副本失败', true); return; }
    closePopover();
    toast(`已创建 ${data.dir}（v${data.version}）· 用 pnpm workbench ${data.dir} 打开`);
    return;
  }
  const restore = event.target.closest('[data-restore]');
  if (restore) {
    const hash = restore.dataset.restore;
    openPopover(`<h3>切回这一版？</h3>
      <div class="field"><span>提交</span><div class="mono">${esc(hash.slice(0, 7))}</div></div>
      <div class="attr-hint">会先自动提交一次当前工作区作为快照，再把工作区整版恢复到这一版；快照可以再找回来。</div>
      <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-restore-go="${esc(hash)}">确认切回</button></div>`, restore);
    return;
  }
  if (event.target.closest('[data-restore-go]')) {
    const hash = event.target.closest('[data-restore-go]').dataset.restoreGo;
    const { data } = await api('/api/restore', { method: 'POST', body: JSON.stringify({ commit: hash }) });
    if (!data.ok) { toast(data.issues?.[0]?.message || '切回失败', true); return; }
    closePopover();
    destroyEditor();
    S.open = null;
    S.draft = null;
    S.relation = false;
    await refresh(`已切回 v${data.version ?? ''}`);
       return;
  }
  if (event.target.closest('[data-toggle-mode]')) {
    const part = S.open && S.open.type === 'part' ? partOf(S.open.id) : null;
    if (!part) return;
    const next = part.mode === 'overlay' ? 'direct' : 'overlay';
    await api('/api/provenance', { method: 'POST', body: JSON.stringify({ part: part.id, mode: next }) });
    await refresh(next === 'overlay' ? '改为叠加修改' : '改为直接修改');
    return;
  }
  if (event.target.closest('[data-edit-title]')) { metaPopover('title', event.target.closest('[data-edit-title]')); return; }
  if (event.target.closest('[data-edit-about]')) { metaPopover('about', event.target.closest('[data-edit-about]')); return; }
  if (event.target.closest('[data-meta-go]')) {
    const kind = event.target.closest('[data-meta-go]').dataset.metaGo;
    const value = ($('#meta-value').value || '').trim();
    closePopover();
    const { data } = await api('/api/meta', { method: 'POST', body: JSON.stringify(kind === 'title' ? { title: value } : { about: value }) });
    await refresh(data.ok ? '已保存' : (data.issues?.[0]?.message || '保存失败'));
    return;
  }
  const fix = event.target.closest('[data-fix]');
  if (fix) {
    const kind = fix.dataset.fix;
    if (kind === 'about') { metaPopover('about', fix); return; }
    if (kind === 'parts') { newFilePopover('file', fix); return; }
    if (kind === 'build') { shipPopover(fix); return; }
  }
  const sideBtn = event.target.closest('[data-side]');
  if (sideBtn) {
    const tab = sideBtn.dataset.side;
    if (tab === 'library' && S.open) { await leaveEditor(); setSideTab('library'); return; }
    if (tab === 'files' && !S.open) {
      if (S.lastFile) {
        if (S.lastFile.type === 'part') await openPartFile(S.lastFile.id, S.lastFile.activeFile || '');
        else await openPlain(S.lastFile.path);
        return;
      }
      const first = S.parts.find((p) => p.files && p.files.length);
      if (first) { await openPartFile(first.id, first.files[0].path); return; }
      toast('这个包还没有可编辑的文件');
      setSideTab('library');
      return;
    }
    setSideTab(tab);
    return;
  }
  const treePath = event.target.closest('[data-path]');
  if (treePath) {
    const path = treePath.dataset.path;
    const node = nodeOf(path);
    if (!node) return;
    if (node.type === 'dir') {
S.selectedDir = S.open ? '' : path;
if (S.expanded.has(path)) S.expanded.delete(path); else S.expanded.add(path);
renderTree();
return;
    }
    if (node.partId) {
const part = partOf(node.partId);
if (part) {
  const base = part.from.startsWith('./') ? part.from.slice(2) : '';
  const rel = isDirPart(part) && path.startsWith(base + '/') ? path.slice(base.length + 1) : '';
  await openPartFile(node.partId, rel);
  return;
}
    }
    await openPlain(path);
    return;
  }
  const closeTab = event.target.closest('[data-close-tab]');
  if (closeTab) {
    const key = closeTab.dataset.closeTab;
    const wasActive = key === fileKey();
    S.opened = S.opened.filter((k) => k !== key);
    if (!wasActive) { render(); return; }
    const next = S.opened[S.opened.length - 1];
    if (!next) { await leaveEditor(); return; }
    if (next.startsWith('plain:')) await openPlain(next.slice(6));
    else {
const at = next.indexOf(':');
await openPartFile(next.slice(0, at), next.slice(at + 1));
    }
    return;
  }
  const openTab = event.target.closest('[data-open-tab]');
  if (openTab) {
    const key = openTab.dataset.openTab;
    if (key.startsWith('plain:')) await openPlain(key.slice(6));
    else {
const at = key.indexOf(':');
await openPartFile(key.slice(0, at), key.slice(at + 1));
    }
    return;
  }
  const togglePart = event.target.closest('[data-toggle-part]');
  if (togglePart) {
    const id = togglePart.dataset.togglePart;
    if (S.expandedParts.has(id)) S.expandedParts.delete(id); else S.expandedParts.add(id);
    renderTree();
    return;
  }
  const treeFile = event.target.closest('[data-open-file]');
  if (treeFile) { await openPartFile(treeFile.dataset.openFile, treeFile.dataset.filePath); return; }
  const partFile = event.target.closest('[data-part-file]');
  if (partFile && S.open && S.open.type === 'part') { await openPartFile(S.open.id, partFile.dataset.partFile); return; }
  const undoGo = event.target.closest('[data-undo-go]');
  if (undoGo) {
    const id = undoGo.dataset.undoGo;
    const active = S.activeFile;
    closePopover();
    const { data } = await api('/api/undo', { method: 'POST', body: JSON.stringify({ part: id }) });
    await refresh(data.ok ? `已撤销 ${id} 的补丁` : (data.issues?.[0]?.message || '撤销失败'));
    const part = partOf(id);
    if (part) await openPartFile(id, active || (part.files?.[0]?.path ?? ''));
    return;
  }
  const undoPart = event.target.closest('[data-undo-part]');
  if (undoPart) {
    const id = undoPart.dataset.undoPart;
    const count = (S.adjust.patch || []).filter((item) => item.part === id).length;
    openPopover(`<h3>撤销 ${esc(id)} 的补丁？</h3><div class="attr-hint">这个资源的 ${count} 条补丁会一起删掉，源文件不动。</div><div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-undo-go="${esc(id)}">撤销</button></div>`, undoPart);
    return;
  }
  if (event.target.closest('[data-back]')) { await leaveEditor(); return; }
  if (event.target.closest('[data-retry]')) { await saveOpen(true); return; }
  if (event.target.closest('[data-discard]')) {
    try { localStorage.removeItem(draftKey()); localStorage.removeItem(draftAtKey()); } catch { /* 忽略 */ }
    destroyEditor();
    S.open = null;
    S.draft = null;
    S.saveFailed = false;
    S.saveError = '';
    S.relation = false;
  S.originOpen = false;
    setSideTab('library');
    await refresh();
    return;
  }
  if (event.target.closest('[data-ship]')) { shipPopover(event.target.closest('[data-ship]')); return; }
  if (event.target.closest('[data-ship-go]')) {
    const btn = event.target.closest('[data-ship-go]');
    const version = ($('#ship-version').value || '').trim();
    const visibility = $('#ship-visibility').value;
    const license = ($('#ship-license').value || '').trim();
    const homepage = ($('#ship-homepage').value || '').trim();
    const keywords = ($('#ship-keywords').value || '').split(',').map((k) => k.trim()).filter(Boolean);
    const registryKind = $('#ship-registry-kind')?.value === 'private' ? 'private' : 'public';
    const registry = ($('#ship-registry').value || shipRegistryPath(registryKind)).trim();
    rememberShipRegistry(registryKind, registry);
    if (!version) return toast('版本不能空', true);
    await runAction(btn, '发布', async () => {
      const meta = await api('/api/meta', { method: 'POST', body: JSON.stringify({ version, visibility, license, homepage, keywords }) });
      if (!(meta.status === 200 && meta.data.ok)) { toast(meta.data.issues?.[0]?.message || '发布信息保存失败', true); return; }
      const built = await api('/api/build', { method: 'POST', body: '{}' });
      if (!(built.status === 200 && built.data.ok)) { toast(built.data.issues?.[0]?.message || '构建失败', true); return; }
      S.dirty = false;
      const { data } = await api('/api/ship', { method: 'POST', body: JSON.stringify({ registry, registryKind }) });
      const install = data.index && data.index.install ? ` · ${withRegistryIndex(data.index.install, registryKind, registry)}` : '';
      const recordError = data.record && data.record.error ? ` · 版本记录失败：${data.record.error}` : '';
      if (data.ok) closePopover();
      await refresh(data.ok ? `已发布 v${version}${install}${recordError}` : (data.issues?.[0]?.message || '发布失败'));
    });
    return;
  }
  if (event.target.closest('[data-new-file]')) { newFilePopover('file', event.target.closest('[data-new-file]')); return; }
  if (event.target.closest('[data-new-dir]')) { newFilePopover('dir', event.target.closest('[data-new-dir]')); return; }
  if (event.target.closest('[data-packs]')) { await openPacksSheet(); return; }
  if (event.target.closest('[data-pack-import-open]')) { await openPackImportSheet(); return; }
  if (event.target.closest('[data-metrics]')) { openMetricsSheet(); return; }

  if (event.target.closest('[data-pack-pick-dir]') || event.target.closest('[data-pack-pick-file]')) {
    const file = !!event.target.closest('[data-pack-pick-file]');
    try {
      const { data } = await api('/api/packs/pick', { method: 'POST', body: JSON.stringify({ kind: file ? 'file' : 'dir' }) });
      if (data.path) { packImportDraft.path = data.path; drawPackImportSheet(); }
    } catch (err) { toast((err && err.message) || '选择失败，请手动填路径', true); }
    return;
  }
  if (event.target.closest('[data-pack-import-identify]')) {
    const path = ($('#pack-import-path')?.value || '').trim();
    if (packImportDraft.token) { toast('拖入的内容已识别，直接导入即可'); return; }
    if (!path) { toast('先填来源路径', true); return; }
    packImportDraft.busy = true; packImportDraft.preview = null; packImportDraft.result = null;
    drawPackImportSheet();
    try {
      const { data } = await api('/api/packs/import/preview', { method: 'POST', body: JSON.stringify({ path }) });
      packImportDraft.preview = data;
    } catch (err) { toast((err && err.message) || '识别失败', true); }
    packImportDraft.busy = false;
    drawPackImportSheet();
    return;
  }
  if (event.target.closest('[data-pack-import-go]')) {
    const path = ($('#pack-import-path')?.value || '').trim();
    const token = packImportDraft.token;
    if (!token && !path) { toast('先拖入一个包，或填来源路径', true); return; }
    packImportDraft.busy = true;
    drawPackImportSheet();
    try {
      // 拖拽暂存走 commit；路径导入走原端点。成功后统一刷新并打开。
      const endpoint = token ? '/api/packs/import/commit' : '/api/packs/import';
      const { data } = await api(endpoint, { method: 'POST', body: JSON.stringify(token ? { token } : { path }) });
      if (!data.ok) {
        const msg = Array.isArray(data.issues) ? data.issues.map((i) => i.message || i).join(' · ') : '导入失败';
        throw new Error(msg);
      }
      if (token) packImportDraft.token = '';
      packImportDraft.result = data;
      const packs = await api('/api/packs');
      S.packs = (packs.data && packs.data.packs) || [];
      closeImport();
      S.open = null;
      S.page = 'edit';
      S.fromHome = false;
      await refresh();
      render();
      const notes = [...(data.refused || []), ...(data.differences || [])];
      toast(`已导入 ${data.name}${notes.length ? ' · 注意：' + notes.join('、') : ''}`);
    } catch (err) { toast((err && err.message) || '导入失败', true); }
    packImportDraft.busy = false;
    return;
  }

  const packForgetMissing = event.target.closest('[data-pack-forget-missing]');
  if (packForgetMissing) {
    await forgetMissingPacks();
    return;
  }
  const packMore = event.target.closest('[data-pack-more]');
  if (packMore) {
    const dir = esc(packMore.dataset.packMore);
    openPopover(`<div class="menu-list">
      <button type="button" class="menu-item" data-dir-copy="${dir}">复制目录路径</button>
      <button class="menu-item is-danger" type="button" data-pack-delete="${dir}">删除这个整合包…</button>
    </div>`, packMore);
    $('#popover button').focus();
    return;
  }
  const copy = event.target.closest('[data-dir-copy]');
  if (copy) {
    try { await navigator.clipboard.writeText(copy.dataset.dirCopy); toast('已复制目录路径'); }
    catch { toast('无法访问剪贴板', true); }
    closePopover();
    return;
  }
  const packDelete = event.target.closest('[data-pack-delete]');
  if (packDelete) {
    // 从「⋯」菜单点进删除时，菜单会被关掉；确认框改挂在仍然存在的「⋯」按钮上
    const fromPopover = packDelete.closest('#popover');
    const anchor = fromPopover ? ([...document.querySelectorAll('[data-pack-more]')].find(el => el.dataset.packMore === packDelete.dataset.packDelete) || fromPopover) : packDelete;
    closePopover();
    await askDeletePack(packDelete.dataset.packDelete, anchor);
    return;
  }
  const packDeleteGo = event.target.closest('[data-pack-delete-go]');
  if (packDeleteGo) {
    if (packDeleteGo.disabled) return;
    packDeleteGo.disabled = true;
    const dir = packDeleteGo.dataset.packDeleteGo;
    const name = packDeleteGo.dataset.packDeleteName || '';
    const { data } = await api('/api/packs/delete', { method: 'POST', body: JSON.stringify({ dir }) });
    if (!data.ok) {
      packDeleteGo.disabled = false;
      toast((data.issues && data.issues[0] && data.issues[0].message) || '删除失败', true);
      return;
    }
    closePopover();
    if (S.sheetOpen) closeImport();
    clearDrafts(name);
    S.noteDrafts.delete(`${dir}\u0000${name}`);
    const packs = await api('/api/packs');
    S.packs = (packs.data && packs.data.packs) || [];
    if (S.pack && S.pack.name === name) {
      S.pack = null;
      S.open = null;
      S.parts = [];
      S.selectedPart = '';
      S.page = 'home';
      if (location.hash === '#/' || !location.hash) render(); else location.hash = '#/';
    } else {
      render();
    }
    toast(`已删除「${name || dir}」`);
    return;
  }
  const packRow = event.target.closest('[data-pack-open]');
  if (packRow) {
    const { data } = await api('/api/packs/open', { method: 'POST', body: JSON.stringify({ dir: packRow.dataset.packOpen }) });
    if (!data.ok) { toast(data.issues?.[0]?.message || '打不开这个包', true); return; }
    closeImport();
    S.open = null;
    S.page = 'edit';
    S.fromHome = false;
    await refresh('已切换包');
    return;
  }
  if (event.target.closest('[data-pack-open-dir]')) {
    const dir = (document.querySelector('#pack-dir').value || '').trim();
    if (!dir) return toast('先填目录');
    const { data } = await api('/api/packs/open', { method: 'POST', body: JSON.stringify({ dir }) });
    if (!data.ok) { toast(data.issues?.[0]?.message || '打不开这个包', true); return; }
    track('pack_open', { dir });
    closeImport();
    S.open = null;
    S.page = 'edit';
    S.fromHome = false;
    await refresh('已打开');
    return;
  }
  if (event.target.closest('[data-pack-new]')) { await quickCreatePack(); return; }
  if (event.target.closest('[data-reset-library]')) {
    S.libFilter = 'all';
    S.libTag = '';
    S.importQuery = '';
    renderCanvas();
    $('#import-search')?.focus();
    return;
  }
  const libFilter = event.target.closest('[data-lib-filter]');
  if (libFilter) { S.libFilter = libFilter.dataset.libFilter; renderCanvas(); return; }
  const libTag = event.target.closest('[data-lib-tag],[data-lib-tag-filter]');
  if (libTag) {
    const tag = libTag.dataset.libTag ?? libTag.dataset.libTagFilter ?? '';
    const leaving = S.page === 'resource';
    S.libTag = tag;
    S.libSelection = [];
    if (leaving) { S.page = 'library'; S.libItem = null; S.fromHome = false; }
    if (leaving) render(); else renderCanvas();
    return;
  }
  const tagEdit = event.target.closest('[data-lib-tag-edit]');
  if (tagEdit) {
    const [kind, ...rest] = tagEdit.dataset.libTagEdit.split(':');
    const id = rest.join(':');
    const item = (S.library || []).find((i) => i.kind === kind && i.id === id);
    if (!item) return;
    openPopover(`<h3>标签 · ${esc(item.id)}</h3><div class="attr-hint">逗号分隔，最多 12 个。</div><input class="input" id="tag-edit-input" value="${esc((item.tags || []).join(', '))}" placeholder="例如：前端, 视觉" /><div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-tag-save="${esc(kind)}" data-tag-id="${esc(id)}">保存</button></div>`, tagEdit);
    return;
  }
  const tagSave = event.target.closest('[data-tag-save]');
  if (tagSave) {
    const kind = tagSave.dataset.tagSave;
    const id = tagSave.dataset.tagId;
    const tags = String(document.querySelector('#tag-edit-input')?.value || '').split(',').map((tag) => tag.trim()).filter(Boolean);
    const { data } = await api('/api/library/tags', { method: 'POST', body: JSON.stringify({ kind, id, tags }) });
    if (!data.ok) { toast(data.issues?.[0]?.message || '保存失败', true); return; }
    const item = (S.library || []).find((i) => i.kind === kind && i.id === id);
    if (item) item.tags = data.tags;
    closePopover();
    renderCanvas();
    return;
  }
  if (event.target.closest('[data-bulk-clear]')) { S.libSelection = []; renderCanvas(); return; }
  if (event.target.closest('[data-bulk-tag]')) {
    const add = String(document.querySelector('#bulk-tag')?.value || '').split(',').map((tag) => tag.trim()).filter(Boolean);
    if (!add.length) { toast('先填标签', true); return; }
    const items = S.libSelection.map((key) => { const at = key.indexOf(':'); return { kind: key.slice(0, at), id: key.slice(at + 1) }; });
    const { data } = await api('/api/library/tags/batch', { method: 'POST', body: JSON.stringify({ items, add }) });
    await refresh(data.ok ? `已给 ${data.updated} 个资源打标签` : '打标签失败');
    return;
  }
  if (event.target.closest('[data-bulk-remove]')) {
    const keys = [...S.libSelection];
    if (!keys.length) return;
    if (!window.confirm(`从资源库移除 ${keys.length} 个资源？不会动已经进包的文件。`)) return;
    for (const key of keys) {
      const at = key.indexOf(':');
      await api('/api/library/remove', { method: 'POST', body: JSON.stringify({ kind: key.slice(0, at), id: key.slice(at + 1) }) });
    }
    S.libSelection = [];
    await refresh('已从资源库移除');
    return;
  }
  if (event.target.closest('[data-import-any]')) { S.importKind = ''; S.importQuery = ''; openImport(); return; }
  if (event.target.closest('[data-lib-add-open]')) {
    S.sheetOpen = true;
    const sheet = document.querySelector('#sheet');
    sheet.hidden = false;
    resetImportDraft('library');
    document.querySelector('#sheet-panel').innerHTML = `<div class="packs-view">
      <div class="packs-head"><h2>添加资源</h2><button class="icon-btn" type="button" data-import-close aria-label="关闭">×</button></div>
      <div data-import-slot>${importCard('library')}</div>
    </div>`;
    setTimeout(() => document.querySelector('#import-source')?.focus(), 30);
    return;
  }
  if (event.target.closest('[data-trial]')) { if (S.trial) stopTrial(); else startTrial(); return; }
  const excludeBtn = event.target.closest('[data-exclude-part]');
  if (excludeBtn) {
    const id = excludeBtn.dataset.excludePart;
    if (adjustExcluded().has(id)) {
      const { data } = await api('/api/exclude', { method: 'POST', body: JSON.stringify({ part: id, exclude: false }) });
      await refresh(data.ok ? `已取消排除 ${id}` : (data.issues?.[0]?.message || '保存失败'));
      return;
    }
    const removedCount = patchesFor(id).length;
    const tuned = !!tuneFor(id);
    const extra = removedCount || tuned
      ? `排除会一并移除它的 ${removedCount ? `${removedCount} 条补丁` : ''}${removedCount && tuned ? '和' : ''}${tuned ? '调参' : ''}。`
      : '';
    openPopover(`<h3>排除 ${esc(id)}？</h3><div class="attr-hint">不装这个资源，但保留在包里。${extra}</div><input class="input" id="exclude-reason" placeholder="理由，可选" /><div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-exclude-go="${esc(id)}">排除</button></div>`, excludeBtn);
    return;
  }
  const excludeGo = event.target.closest('[data-exclude-go]');
  if (excludeGo) {
    const id = excludeGo.dataset.excludeGo;
    const reason = document.querySelector('#exclude-reason')?.value || '';
    const { data } = await api('/api/exclude', { method: 'POST', body: JSON.stringify({ part: id, reason }) });
    closePopover();
    const removed = data.removed || {};
    const extra = removed.patches || removed.tunes ? `（移除 ${removed.patches || 0} 条补丁、${removed.tunes || 0} 条调参）` : '';
    await refresh(data.ok ? `已排除 ${id}${extra}` : (data.issues?.[0]?.message || '保存失败'));
    return;
  }
  const tuneSave = event.target.closest('[data-tune-save]');
  if (tuneSave) {
    const id = tuneSave.dataset.tuneSave;
    const raw = document.querySelector('#tune-input')?.value || '';
    let config;
    try { config = JSON.parse(raw); } catch { toast('参数要写成 JSON 对象', true); return; }
    const { data } = await api('/api/tune', { method: 'POST', body: JSON.stringify({ part: id, config }) });
    await refresh(data.ok ? '已保存调参' : (data.issues?.[0]?.message || '保存失败'));
    return;
  }
  const tuneRemove = event.target.closest('[data-tune-remove]');
  if (tuneRemove) {
    const { data } = await api('/api/tune', { method: 'POST', body: JSON.stringify({ part: tuneRemove.dataset.tuneRemove, remove: true }) });
    await refresh(data.ok ? '已清除调参' : (data.issues?.[0]?.message || '保存失败'));
    return;
  }
  const openPatch = event.target.closest('[data-open-patch]');
  if (openPatch) { await openPartFile(openPatch.dataset.openPatch, openPatch.dataset.openPatchFile || ''); return; }
  if (event.target.closest('[data-open-manifest]')) { await openPlain('pack.yaml'); return; }
  const bookButton = event.target.closest('#pw-book button');
  if (bookButton) { await handleBookClick(bookButton); return; }
  if (event.target.closest('[data-save-notes]')) {
    const text = document.querySelector('#author-notes')?.value ?? '';
    const key = S.bookPackKey;
    const { data } = await api('/api/author-notes', { method: 'POST', body: JSON.stringify({ text }) });
    if (data.ok) {
      if (S.bookPackKey === key) S.authorNotes = text;
      if (S.noteDrafts.get(key) === text) S.noteDrafts.delete(key);
    }
    toast(data.ok ? '作者备注已保存' : '保存失败');
    return;
  }
  const section = event.target.closest('[data-section]');
  if (section) {
    S.section = section.dataset.section;
    $('.pw').dataset.active = S.section;
    for (const button of document.querySelectorAll('[data-section]')) button.setAttribute('aria-pressed', String(button === section));
    return;
  }
  const selectRow = event.target.closest('[data-select-part]');
  if (selectRow && !event.target.closest('button')) {
    selectPart(selectRow);
    if (compactPack.matches) {
      const side = $('.pw-side');
      selectRow.after(side);
      side.scrollIntoView({ block: 'nearest' });
    }
    return;
  }
  const renameBtn = event.target.closest('[data-rename]');
  if (renameBtn) {
    const [target, id] = renameBtn.dataset.rename.split(':');
    const part = target === 'pack' ? partOf(id) : (S.library || []).find((i) => i.kind === 'doc' && i.id === id);
    const current = target === 'pack' ? (part?.displayName || part?.id || id) : (part?.displayName || part?.description || id);
    openPopover(`<h3>改名</h3>
      <div class="field"><span>名字</span><input class="input" id="rename-name" aria-label="新名字" value="${esc(current || '')}" placeholder="给它起个名字" /></div>
      <div class="attr-hint">只改显示名，资源 id 不变。</div>
      <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-rename-go="${esc(target)}:${esc(id)}">保存</button></div>`, renameBtn);
    setTimeout(() => { const el = $('#rename-name'); el?.focus(); el?.select(); }, 30);
    return;
  }
  const renameGo = event.target.closest('[data-rename-go]');
  if (renameGo) {
    const [target, id] = renameGo.dataset.renameGo.split(':');
    const name = ($('#rename-name')?.value || '').trim();
    if (!name) { toast('名字不能为空', true); return; }
    const { data } = await api('/api/note/rename', { method: 'POST', body: JSON.stringify({ target, id, name }) });
    if (!data.ok) { toast((data.issues || []).map((i) => i.message).join(' · ') || '改名失败', true); return; }
    await refresh(`已改名为 ${name}`);
    return;
  }
  const resEdit = event.target.closest('[data-res-edit]');
  if (resEdit) {
    const row = resEdit.closest('[data-select-part]');
    if (row) selectPart(row);
    await openPart(resEdit.dataset.resEdit);
    return;
  }
  const resRemove = event.target.closest('[data-res-remove]');
  if (resRemove) {
    const id = resRemove.dataset.resRemove;
    openPopover(`<h3>从包中移除 ${esc(id)}？</h3><div class="attr-hint">从包里删掉这一条，pack.yaml 里不再有它；文件留在磁盘上。只是不想装的话，用「排除」。</div><div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-insp-remove-go="${esc(id)}">移除</button></div>`, resRemove);
    return;
  }
  if (event.target.closest('[data-simple-build]')) {
    const btn = event.target.closest('[data-simple-build]');
    await runAction(btn, '构建', () => runWay('build'));
    return;
  }
  if (event.target.closest('[data-simple-check]')) {
    const btn = event.target.closest('[data-simple-check]');
    await runAction(btn, '检查', () => runWay('check'));
    return;
  }
  if (event.target.closest('[data-upstream-check]')) {
    const btn = event.target.closest('[data-upstream-check]');
    await runAction(btn, '检查上游更新', async () => {
      const { data } = await api('/api/upstream/check', { method: 'POST', body: '{}' });
      S.upstream = data;
      toast(data.ok ? (data.outdated ? `${data.outdated} 个资源有上游新版` : '上游已是最新') : '检查失败', !data.ok);
    });
    return;
  }
  const upstreamPreview = event.target.closest('[data-upstream-preview]');
  if (upstreamPreview) {
    const id = upstreamPreview.dataset.upstreamPreview;
    await runAction(upstreamPreview, '预览上游', async () => {
      const { data } = await api('/api/upstream/preview', { method: 'POST', body: JSON.stringify({ id }) });
      if (!data.ok) return toast(data.issues?.[0]?.message || '预览失败', true);
      const rows = (data.changes || []).map((item) => `<div class="pw-up-line"><code>${esc(item.file)}</code><span>${item.action === 'add' ? '新增' : item.action === 'remove' ? '删除' : '修改'}</span></div>`).join('') || '<span class="pw-muted">文件没有变化</span>';
      const token = esc(data.token);
      openPopover(`<h3>更新资源 ${esc(id)}？</h3><p class="muted">上游将固定到 ${esc(data.nextOrigin)}。确认后替换包内资源与资源库副本，并立即构建新 .phub。</p><div class="pw-up-diff">${rows}</div><div class="row"><button class="btn btn-ghost" type="button" data-popover-close data-upstream-cancel="${token}">取消</button><button class="btn btn-primary" type="button" data-upstream-apply="${token}">应用并构建</button></div>`, upstreamPreview);
    });
    return;
  }
  const upstreamApply = event.target.closest('[data-upstream-apply]');
  if (upstreamApply) {
    await runAction(upstreamApply, '更新并构建', async () => {
      const { data } = await api('/api/upstream/apply', { method: 'POST', body: JSON.stringify({ token: upstreamApply.dataset.upstreamApply }) });
      if (!data.ok) return toast(data.issues?.[0]?.message || '更新失败', true);
      closePopover(); S.upstream = null; await refresh(`资源已更新并构建：${data.id}`);
    });
    return;
  }
  if (event.target.closest('[data-insp-close]')) { S.selectedPart = ''; render(); return; }
  const inspFile = event.target.closest('[data-insp-file]');
  if (inspFile && S.selectedPart) { await openPartFile(S.selectedPart, inspFile.dataset.inspFile); return; }
  if (event.target.closest('[data-insp-open]') && S.selectedPart) { await openPart(S.selectedPart); return; }
  if (event.target.closest('[data-insp-remove]') && S.selectedPart) {
    const id = S.selectedPart;
    openPopover(`<h3>从包中移除 ${esc(id)}？</h3><div class="attr-hint">从包里删掉这一条，pack.yaml 里不再有它；文件留在磁盘上。只是不想装的话，用「排除」。</div><div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-insp-remove-go="${esc(id)}">移除</button></div>`, event.target.closest('[data-insp-remove]'));
    return;
  }
  if (event.target.closest('[data-insp-remove-go]')) {
    const id = event.target.closest('[data-insp-remove-go]').dataset.inspRemoveGo;
    const { data } = await api('/api/part/remove', { method: 'POST', body: JSON.stringify({ id }) });
    closePopover();
    S.selectedPart = '';
    await refresh(data.ok ? `已移除 ${id}` : (data.issues?.[0]?.message || '移除失败'));
    render();
    return;
  }
  const packViewBtn = event.target.closest('[data-pack-view]');
  if (packViewBtn) { S.packView = packViewBtn.dataset.packView; render(); return; }
  const resChip = event.target.closest('[data-res-filter]');
  if (resChip) {
    S.resourceFilter = S.resourceFilter === resChip.dataset.resFilter ? '' : resChip.dataset.resFilter;
    for (const btn of document.querySelectorAll('[data-res-filter]')) btn.classList.toggle('is-on', btn.dataset.resFilter === S.resourceFilter);
    renderResourceList();
    return;
  }
  const agentTab = event.target.closest('[data-agent-tab]');
  if (agentTab) {
    S.agentTab = agentTab.dataset.agentTab;
    renderCanvas();
    return;
  }
  if (event.target.closest('[data-res-clear]')) {
    S.resourceQuery = '';
    S.resourceKind = 'all';
    S.resourceFilter = '';
    renderCanvas();
    return;
  }
  if (event.target.closest('[data-add-drawer]')) {
    S.addDrawer = !S.addDrawer;
    render();
    $('#drawer-search')?.focus();
    return;
  }
  if (event.target.closest('[data-drawer-close]')) { S.addDrawer = false; render(); return; }
  if (event.target.closest('[data-import-open]')) { S.addDrawer = false; render(); openImport(); return; }
  const noteOpen = event.target.closest('[data-note-open]');
  if (noteOpen) { S.addDrawer = false; render(); openNoteSheet(noteOpen.dataset.noteOpen); return; }
  if (event.target.closest('[data-note-save]')) {
    noteDraft.name = ($('#note-name')?.value || '').trim();
    noteDraft.content = $('#note-content')?.value || '';
    if (!noteDraft.name && !noteDraft.content.trim()) { noteDraft.error = '起个名字，或写点内容'; drawNoteSheet(); return; }
    noteDraft.busy = true; noteDraft.error = ''; drawNoteSheet();
    try {
      const { data } = await api('/api/note/create', {
        method: 'POST',
        body: JSON.stringify({ name: noteDraft.name, content: noteDraft.content, target: noteDraft.target }),
      });
      if (!data.ok) throw new Error((data.issues || []).map((i) => i.message).join(' · ') || '创建失败');
      const createdTarget = noteDraft.target;
      const createdId = data.id;
      closeImport();
      await refresh(`已创建：${data.name}`);
      if (createdTarget === 'pack' && createdId) await openPart(createdId);
      else if (createdTarget === 'library' && createdId) {
        highlightLibraryItem(`doc:${createdId}`);
      }
    } catch (err) {
      noteDraft.busy = false;
      noteDraft.error = (err && err.message) || '创建失败';
      drawNoteSheet();
    }
    return;
  }
  const drawerAdd = event.target.closest('[data-drawer-add]');
  if (drawerAdd) {
    const id = drawerAdd.dataset.drawerAdd;
    const kind = drawerAdd.dataset.libKind;
    if (drawerAdd.dataset.inPack) { S.addDrawer = false; await openPart(id); return; }
    const { data } = await api('/api/library/import', { method: 'POST', body: JSON.stringify({ kind, id }) });
    await refresh(data.ok ? `已加入 ${id}` : (data.issues?.[0]?.message || '加入失败'));
    S.addDrawer = false;
    render();
    return;
  }
  if (event.target.closest('[data-sheet-expand]')) { S.libSheet = false; S.page = 'resource'; render(); return; }
  if (event.target.closest('[data-sheet-close]')) { S.libSheet = false; S.libItem = null; render(); return; }
  const crumb = event.target.closest('[data-crumb]');
  if (crumb) {
    S.libItem = null;
    if (crumb.dataset.crumb === 'pack') {
      S.page = 'edit';
      S.fromHome = false;
    } else if (crumb.dataset.crumb === 'resources') {
      S.page = 'library';
      S.fromHome = false;
    } else {
      S.page = 'library';
      S.fromHome = true;
    }
    render();
    return;
  }
  const libOpen = event.target.closest('[data-lib-open]');
  if (libOpen && !event.target.closest('[data-lib-add],[data-lib-remove],[data-lib-select],[data-lib-tag],[data-lib-tag-filter],[data-lib-tag-edit]')) {
    const raw = libOpen.dataset.libOpen;
    const at = raw.indexOf(':');
    S.libReturn = S.fromHome ? 'library' : 'pack';
    await openLibraryItem(raw.slice(0, at), raw.slice(at + 1), undefined, S.fromHome);
    return;
  }
  const libFile = event.target.closest('[data-lib-file]');
  if (libFile && S.libItem) {
    await openLibraryItem(S.libItem.kind, S.libItem.id, libFile.dataset.libFile, S.libSheet);
    return;
  }
  const libRemove = event.target.closest('[data-lib-remove]');
  if (libRemove) {
    const id = libRemove.dataset.libRemove;
    const kind = libRemove.dataset.libKind;
    openPopover(`<h3>从资源库移除 ${esc(id)}？</h3>
      <div class="attr-hint">只删资源库里的这一份，包里的不受影响。</div>
      <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-lib-remove-go="${esc(id)}" data-lib-kind="${esc(kind)}">移除</button></div>`, libRemove);
    return;
  }
  if (event.target.closest('[data-lib-remove-go]')) {
    const el = event.target.closest('[data-lib-remove-go]');
    const { data } = await api('/api/library/remove', { method: 'POST', body: JSON.stringify({ id: el.dataset.libRemoveGo, kind: el.dataset.libKind }) });
    if (!data.ok) { toast(data.issues?.[0]?.message || '移除失败', true); return; }
    closePopover();
    if (S.libSheet && S.libItem && S.libItem.id === el.dataset.libRemoveGo && S.libItem.kind === el.dataset.libKind) { S.libSheet = false; S.libItem = null; }
    await refresh('已移除');
    return;
  }
  const libAdd = event.target.closest('[data-lib-add]');
  if (libAdd) {
    const id = libAdd.dataset.libAdd;
    const kind = libAdd.dataset.libKind;
    if (libAdd.dataset.inPack) { closeImport(); await openPart(id); return; }
    if (!S.fromHome) { await importToPack(null, kind, id); return; }
    addToPackPopover(libAdd, kind, id);
    return;
  }
  const libTarget = event.target.closest('[data-lib-target]');
  if (libTarget) {
    await importToPack(libTarget.dataset.libTarget, libTarget.dataset.libKind, libTarget.dataset.libId);
    return;
  }
  const openPack = event.target.closest('[data-open-pack]');
  if (openPack) {
    location.hash = `#/p/${openPack.dataset.openPack}`;
    return;
  }
  const importKind = event.target.closest('[data-import-kind]');
  if (importKind) { S.importKind = importKind.dataset.importKind; S.importQuery = ''; openImport(); return; }
  if (event.target.closest('[data-import-close]')) { closeImport(); return; }
  if (event.target.closest('[data-import-identify]')) {
    const source = ($('#import-source')?.value || '').trim();
    if (!source) return toast('先填本机路径、skills add 命令，或拖入压缩包');
    const d = S.importDraft;
    d.phase = 'busy'; d.error = ''; d.source = source;
    rerenderImportCard();
    // skills add 是远端命令：服务端会解析、锁 commit、取回文件，再走同一套「识别 → 确认」。
    const skillsAdd = /^(?:npx\s+)?(?:-y\s+)?skills\s+add\s+/i.test(source);
    const { data } = skillsAdd
      ? await api('/api/skills-add/preview', { method: 'POST', body: JSON.stringify({ source }) })
      : await api('/api/inspect', { method: 'POST', body: JSON.stringify({ paths: [source] }) });
    const hits = skillsAdd ? (data.candidates || []) : (data.results ? [data.results[0]] : []);
    const usable = hits.filter((h) => h && h.kind && !(h.issues || []).some((i) => i.severity === 'error'));
    if (!usable.length) {
      d.phase = 'idle';
      d.error = hits[0]?.issues?.[0]?.message || data.issues?.[0]?.message || '没认出这是什么资源；压缩包请直接拖进来';
      rerenderImportCard();
      return;
    }
    d.candidates = usable.map((h, i) => ({
      index: i, kind: h.kind, id: h.id, from: h.from, title: h.title, description: h.description,
      issues: h.issues, conflict: h.conflict, source, notes: h.notes || [],
    }));
    d.picks = usable.flatMap((h, i) => (!h.conflict && !(h.issues || []).some((x) => x.severity === 'error') ? [i] : []));
    d.token = skillsAdd ? data.token : '';
    d.fileCount = skillsAdd ? data.fileCount || 0 : 0;
    const hit = usable[0];
    if (skillsAdd) d.notes = data.notes || [];
    else d.notes = hit.notes || [];
    d.phase = 'ready';
    rerenderImportCard();
    return;
  }
  const pick = event.target.closest('[data-import-pick]');
  if (pick) {
    const i = Number(pick.dataset.importPick);
    const d = S.importDraft;
    d.picks = pick.checked ? [...new Set([...d.picks, i])] : d.picks.filter((x) => x !== i);
    rerenderImportCard();
    return;
  }
  if (event.target.closest('[data-import-cancel]')) {
    resetImportDraft(S.importDraft.target);
    rerenderImportCard();
    return;
  }
  if (event.target.closest('[data-import-confirm]')) {
    const d = S.importDraft;
    if (!d.picks.length) return;
    let data;
    if (d.token) {
      const res = await api('/api/archive/import', { method: 'POST', body: JSON.stringify({ token: d.token, picks: d.picks }) });
      data = { ok: res.data.ok, issues: res.data.issues, applied: res.data.applied || [] };
    } else if (d.target === 'library') {
      const hit = d.candidates[d.picks[0]];
      const added = await api('/api/library/add', { method: 'POST', body: JSON.stringify({ source: hit.source }) });
      if (!added.data.ok) data = { ok: false, issues: added.data.issues };
      else {
        const item = added.data.item;
        const imported = await api('/api/library/import', { method: 'POST', body: JSON.stringify({ kind: item.kind, id: item.id }) });
        data = { ok: imported.data.ok, issues: imported.data.issues, applied: imported.data.applied || [] };
      }
    } else {
      const paths = d.picks.map((i) => d.candidates[i].source);
      const res = await api('/api/import', { method: 'POST', body: JSON.stringify({ paths }) });
      data = { ok: res.data.ok, issues: res.data.results?.flatMap((r) => r.issues || []), applied: res.data.results?.flatMap((r) => r.applied || []) };
    }
    const token = d.token;
    resetImportDraft(d.target);
    closeImport();
    if (!data.ok) return toast(data.issues?.[0]?.message || '导入失败', true);
    const notice = data.applied?.length
      ? `${d.target === 'library' ? '已加入资源库' : '已导入'} ${data.applied.join('、')}${d.target === 'pack' ? ' · 已同步资源库' : ''}`
      : '已导入';
    await refresh(notice);
    const id = data.applied?.[0];
    if (id) {
      const part = partOf(id);
      if (d.target === 'library') {
        // 加进资源库：留在库页高亮刚加入的项。保留 fromHome——从首页进入时若强行改成包模式，
        // 会把「包侧栏 + 资源库两栏」拼成一个割裂页面。
        S.page = 'library';
        highlightLibraryItem(part ? `${part.kind}:${id}` : '');
      } else {
        // 导入当前包：留在包页并选中刚导入的部件。原先一律跳资源库，从包里导入后会被甩到一个
        // 半包半库的页面，既丢了当前包上下文，也看不到导入成果。
        S.page = 'edit'; S.fromHome = false;
        S.selectedPart = id;
        render();
      }
    }
    return;
  }
  const remoteRow = event.target.closest('[data-remote]');
  if (remoteRow) { await openPart(remoteRow.dataset.remote); return; }
  if (event.target.closest('[data-popover-close]')) {
    const cancel = event.target.closest('[data-upstream-cancel]');
    if (cancel) await api('/api/upstream/cancel', { method: 'POST', body: JSON.stringify({ token: cancel.dataset.upstreamCancel }) });
    closePopover(); return;
  }
  if (event.target.closest('[data-new-go]')) {
    const path = ($('#new-path').value || '').trim();
    if (!path) return;
    const kind = event.target.closest('[data-new-go]').dataset.kind;
    const { data } = kind === 'dir'
? await api('/api/fs/mkdir', { method: 'POST', body: JSON.stringify({ path }) })
: await api('/api/fs/write', { method: 'POST', body: JSON.stringify({ path, text: '' }) });
    closePopover();
    await refresh(data.ok ? `已创建 ${path}` : (data.issues?.[0]?.message || '创建失败'));
    if (data.ok && kind === 'file') await openPlain(path);
    return;
  }
  const del = event.target.closest('[data-remote-delete]');
  if (del) {
    const { data } = await api('/api/remotes/delete', { method: 'POST', body: JSON.stringify({ id: del.dataset.remoteDelete }) });
    await refresh(data.ok ? '已移除外部资源' : '移除失败');
    return;
  }
});

document.addEventListener('dragstart', (event) => {
  const item = event.target.closest('[data-lib-kind]');
  if (!item) return;
  if (item.dataset.inPack) { event.preventDefault(); return; }
  event.dataTransfer.setData('text/plain', JSON.stringify({ kind: item.dataset.libKind, id: item.dataset.libId }));
  event.dataTransfer.effectAllowed = 'copy';
  item.classList.add('dragging');
});
document.addEventListener('dragend', (event) => {
  event.target.closest('[data-lib-kind]')?.classList.remove('dragging');
  document.querySelectorAll('[data-drop]').forEach((el) => el.classList.remove('drop-over'));
});
function normalizeSource(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text.startsWith('npm:')) return text;
  const gh = /^https?:\/\/github\.com\/([^/]+)\/([^/?#]+)/i.exec(text);
  if (gh) return `github:${gh[1]}/${gh[2].replace(/\.git$/i, '')}`;
  if (/^https?:\/\/.+\.git$/i.test(text) || text.startsWith('git+')) return text;
  if (text.startsWith('github:')) return text;
  return '';
}
document.addEventListener('dragover', (event) => {
  if (event.dataTransfer && Array.from(event.dataTransfer.types).includes('text/uri-list')) event.preventDefault();
});
document.addEventListener('drop', async (event) => {
  const uri = event.dataTransfer?.getData('text/uri-list') || '';
  if (!uri) return;
  const source = normalizeSource(uri.split('\n')[0].trim());
  if (!source) return;
  event.preventDefault();
  const { data } = await api('/api/library/add', { method: 'POST', body: JSON.stringify({ source }) });
  await refresh(data.ok ? `已加入 ${data.item?.id || source}` : (data.issues?.[0]?.message || '添加失败'));
  if (!data.ok) toast(data.issues?.[0]?.message || '添加失败', true);
});
/* ---- 整包拖放：主页/资源库拖入 .zip/.rar/.phub 即整包导入并打开 ---- */
function wholePackPage() {
  // sheet（含「导入包」面板）打开时交给面板自己的拖放区处理，不触发背景整包导入
  if (S.sheetOpen) return false;
  return S.page === 'home' || S.page === 'library' || S.page === 'resource';
}
function dragHasFiles(event) {
  return !!(event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files'));
}
function setDropVeil(on, busy) {
  const veil = $('#pack-drop-veil');
  if (!veil) return;
  veil.classList.toggle('is-on', !!on);
  veil.classList.toggle('is-busy', !!busy);
}
function setDropVeilTitle(text) {
  const t = $('#pack-drop-veil .pvdrop-title');
  if (t) t.textContent = text;
}
/** 拖入归档 → 服务端整包导入并打开。不预览、不勾选。 */
async function dropWholePack(file) {
  setDropVeil(true, true);
  setDropVeilTitle('正在导入并打开…');
  try {
    const data = await readFileBase64(file);
    const { data: res } = await api('/api/packs/import-drop', {
      method: 'POST', body: JSON.stringify({ name: file.name, data }),
    });
    if (!res.ok) {
      const msg = (res.issues || []).map((i) => i.message || i).join(' · ') || '导入失败';
      throw new Error(msg);
    }
    const packs = await api('/api/packs');
    S.packs = (packs.data && packs.data.packs) || [];
    S.open = null;
    S.page = 'edit';
    S.fromHome = false;
    await refresh();
    render();
    const notes = [...(res.notes || []), ...(res.refused || []), ...(res.differences || [])];
    toast(`已导入并打开 ${res.name || res.title}${notes.length ? ' · ' + notes[0] : ''}`);
    track('pack_drop_ok');
  } catch (err) {
    toast((err && err.message) || '导入失败', true);
    track('pack_drop_fail');
  } finally {
    setDropVeil(false, false);
    setDropVeilTitle('松开即导入并打开');
  }
}
document.addEventListener('dragover', (event) => {
  const drop = event.target.closest('[data-drop]');
  if (drop) {
    event.preventDefault();
    drop.classList.add('drop-over');
    return;
  }
  // 主页/资源库等整包页面：拖文件进来就显示整包遮罩
  if (wholePackPage() && dragHasFiles(event)) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropVeil(true, false);
  }
});
document.addEventListener('dragleave', (event) => {
  const drop = event.target.closest('[data-drop]');
  if (drop && !drop.contains(event.relatedTarget)) drop.classList.remove('drop-over');
  if (!event.relatedTarget || !document.body.contains(event.relatedTarget)) setDropVeil(false, false);
});
function readFileBase64(file) {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => fail(new Error('读文件失败'));
    reader.readAsDataURL(file);
  });
}

/* ---- 导入包面板：拖文件夹 / 归档 → 暂存 → 预览 ---- */
/** 递归读 FileSystemDirectoryEntry，产出 [{path(相对), data(base64)}]。 */
function readEntryFiles(entry, prefix, out) {
  return new Promise((done, fail) => {
    if (entry.isFile) {
      entry.file((file) => {
        readFileBase64(file).then((data) => {
          out.push({ path: `${prefix}${entry.name}`, data });
          done();
        }, fail);
      }, fail);
      return;
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      const children = [];
      const readBatch = () => reader.readEntries(async (batch) => {
        if (!batch.length) {
          try {
            for (const child of children) await readEntryFiles(child, `${prefix}${entry.name}/`, out);
            done();
          } catch (err) { fail(err); }
          return;
        }
        children.push(...batch);
        readBatch();
      }, fail);
      readBatch();
      return;
    }
    done();
  });
}
/** 把 drop 的 files/items 解析成上传载荷：文件夹读内容，单文件读 base64。 */
async function collectDropPayload(dataTransfer) {
  const items = Array.from(dataTransfer?.items || []);
  const entries = items.map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null)).filter(Boolean);
  if (!entries.length) {
    const files = Array.from(dataTransfer?.files || []);
    if (files.length === 1) return { name: files[0].name, data: await readFileBase64(files[0]) };
    const out = [];
    for (const f of files) out.push({ path: f.name, data: await readFileBase64(f) });
    return { files: out, name: files.length > 1 ? `${files.length} 个文件` : '' };
  }
  if (entries.length === 1 && entries[0].isFile) {
    const file = await new Promise((res, rej) => entries[0].file(res, rej));
    return { name: file.name, data: await readFileBase64(file) };
  }
  const out = [];
  for (const entry of entries) await readEntryFiles(entry, '', out);
  const firstName = entries[0].name;
  return { files: out, name: entries.length === 1 && entries[0].isDirectory ? firstName : `${entries.length} 项` };
}
/** 面板拖入 → stage → 填预览。 */
async function stagePackDrop(dataTransfer) {
  const d = packImportDraft;
  d.busy = true; d.preview = null; d.result = null; d.dragName = '正在读取…';
  cancelPackStage();
  drawPackImportSheet();
  try {
    const payload = await collectDropPayload(dataTransfer);
    d.dragName = payload.name || '拖入的内容';
    drawPackImportSheet();
    const { data: res } = await api('/api/packs/import/stage', {
      method: 'POST', body: JSON.stringify(payload),
    });
    if (!res.ok && !(res.preview && res.preview.ok)) {
      const msg = (res.issues || (res.preview && res.preview.issues) || []).map((i) => i.message || i).join(' · ') || '识别失败';
      throw new Error(msg);
    }
    d.token = res.token || '';
    d.preview = res.preview;
    d.path = '';
  } catch (err) {
    d.dragName = '';
    toast((err && err.message) || '读取失败', true);
  } finally {
    d.busy = false;
    drawPackImportSheet();
  }
}
document.addEventListener('dragover', (event) => {
  const zone = event.target.closest('[data-pack-sheet-drop]');
  if (!zone) return;
  event.preventDefault();
  event.stopPropagation();
  zone.classList.add('drop-over');
});
document.addEventListener('dragleave', (event) => {
  const zone = event.target.closest('[data-pack-sheet-drop]');
  if (zone && !zone.contains(event.relatedTarget)) zone.classList.remove('drop-over');
});
document.addEventListener('drop', async (event) => {
  const zone = event.target.closest('[data-pack-sheet-drop]');
  if (!zone) return;
  event.preventDefault();
  event.stopPropagation();
  zone.classList.remove('drop-over');
  if (packImportDraft.busy) return;
  const dt = event.dataTransfer;
  const hasFiles = dt && (dt.files?.length || Array.from(dt.items || []).some((i) => i.kind === 'file'));
  if (!hasFiles) return;
  await stagePackDrop(dt);
});
/** 拖入压缩包：读成 base64 → 服务端解包并扫描 → 就地展开候选。 */
async function dropArchive(file, target) {
  const d = S.importDraft;
  d.phase = 'busy'; d.error = ''; d.name = file.name; d.source = file.name;
  rerenderImportCard();
  try {
    const data = await readFileBase64(file);
    const { data: res } = await api('/api/archive/preview', {
      method: 'POST',
      body: JSON.stringify({ name: file.name, data }),
    });
    if (!res.ok) { d.phase = 'idle'; d.error = res.issues?.[0]?.message || '解包失败'; rerenderImportCard(); return; }
    resetImportDraftKeepBusy(target, res);
  } catch (err) {
    d.phase = 'idle'; d.error = err?.message || '读文件失败'; rerenderImportCard();
  }
}
function resetImportDraftKeepBusy(target, res) {
  S.importDraft = {
    target,
    source: res.name || '', token: res.token, name: res.name,
    candidates: res.candidates || [], picks: (res.candidates || []).filter((c) => !(c.issues || []).some((i) => i.severity === 'error') && !c.conflict).map((c) => c.index),
    notes: res.notes || [], fileCount: res.fileCount || 0, phase: 'ready', error: '',
  };
  rerenderImportCard();
}
document.addEventListener('drop', async (event) => {
  const drop = event.target.closest('[data-drop]');
  const files = Array.from(event.dataTransfer?.files || []);
  // 主页/资源库背景：拖入整包归档就整包导入并打开（落在资源导入卡片上则走下面的拆资源逻辑）
  if (!drop && wholePackPage() && files.length) {
    const whole = files.find((f) => /\.(zip|rar|phub)$/i.test(f.name));
    if (whole) {
      event.preventDefault();
      setDropVeil(false, false);
      await dropWholePack(whole);
      return;
    }
  }
  if (!drop) { setDropVeil(false, false); return; }
  event.preventDefault();
  drop.classList.remove('drop-over');
  const archive = files.find((f) => /\.zip$/i.test(f.name) || /\.rar$/i.test(f.name));
  if (archive) {
    await dropArchive(archive, S.importDraft.target || 'pack');
    return;
  }
  let payload = null;
  try { payload = JSON.parse(event.dataTransfer.getData('text/plain')); } catch { payload = null; }
  if (!payload || !payload.kind || !payload.id) return;
  const { data } = await api('/api/library/import', { method: 'POST', body: JSON.stringify(payload) });
  const applied = data.applied && data.applied[0];
  await refresh(data.ok ? `已加入 ${applied || payload.id}` : (data.issues?.[0]?.message || '加入失败'));
});
document.addEventListener('dblclick', async (event) => {
  const row = event.target.closest('[data-select-part]');
  if (row) {
    if (!event.target.closest('button')) await openPart(row.dataset.selectPart);
    return;
  }
});

/* 资源说明：悬停时给作者看这个资源是什么 */
function hideTip() { const tip = $('#tip'); if (tip) tip.hidden = true; }
function showTip(anchor, title, kind, description) {
  if (!description) return;
  const tip = $('#tip');
  tip.innerHTML = `<b>${esc(title)}</b><span class="kind">${esc(kind)}</span><p>${esc(description)}</p>`;
  tip.hidden = false;
  const rect = anchor.getBoundingClientRect();
  const width = 280;
  tip.style.left = `${Math.min(rect.right + 10, window.innerWidth - width - 16)}px`;
  tip.style.top = `${Math.min(rect.top, window.innerHeight - 140)}px`;
}
document.addEventListener('mouseover', (event) => {
  const lib = event.target.closest('[data-lib-kind]:not(.library-card)');
  if (lib) {
    const item = (S.library || []).find((i) => i.id === lib.dataset.libId && i.kind === lib.dataset.libKind);
    if (item) showTip(lib, item.id, item.kind, item.description);
    return;
  }
  const partRow = event.target.closest('[data-part]');
  if (partRow) {
    const part = partOf(partRow.dataset.part);
    if (part) showTip(partRow, part.id, part.kind, part.description);
  }
});
document.addEventListener('mouseout', (event) => {
  if (event.target.closest('[data-lib-kind]') || event.target.closest('[data-part]')) hideTip();
});
document.addEventListener('click', () => hideTip(), true);
document.addEventListener('scroll', () => { const tip = $('#tip'); if (tip) tip.hidden = true; }, true);

// 建议值不是用户内容：聚焦即全选，第一次输入直接替换，不必先手动全选删除。
// 只有显式标了 data-suggestion 的框才这样；已有内容 / 保存过的草稿仍按普通编辑处理。
document.addEventListener('focusin', (event) => {
  const el = event.target;
  if (el && el.matches?.('input[data-suggestion], textarea[data-suggestion]')) el.select();
});

// 搜索只刷新结果，保留输入焦点、选区和中文输入法的组合过程。
function handleInput(event) {
  const target = event.target;
  if (target.id === 'author-notes') { S.noteDrafts.set(S.bookPackKey, target.value); return; }
  if (applyBookInput(target)) return;
  if (target.id === 'recent-search') { filterRecent(); return; }
  if (target.id === 'resource-search') { S.resourceQuery = target.value; renderResourceList(); return; }
  if (target.id === 'registry-search') {
    S.registryQuery = target.value;
    const entries = registryEntries();
    $('.reg-content-head h3 span').textContent = entries.length;
    $('.reg-content-head').nextElementSibling.outerHTML = registryList(entries);
    return;
  }
  if (target.id === 'drawer-search') {
    S.drawerQuery = target.value;
    const contents = document.createElement('template');
    contents.innerHTML = addResourceDrawer();
    $('.add-drawer .drawer-body').replaceWith(contents.content.querySelector('.drawer-body'));
    return;
  }
  if (target.id === 'tree-filter') { S.filter = target.value; renderTree(); }
  if (target.id === 'import-search') {
    S.importQuery = target.value;
    if (target.closest('.library-page')) {
      const visible = libraryItems();
      $('.library-count').textContent = `${visible.length} 个`;
      $('[data-lib-select-all]').checked = visible.length > 0 && visible.every(i => S.libSelection.includes(`${i.kind}:${i.id}`));
      $('.library-results').innerHTML = libraryCards(visible);
    } else {
      renderCanvas();
    }
  }
}
document.addEventListener('input', event => { if (!S.composing && !event.isComposing) handleInput(event); });
document.addEventListener('compositionstart', () => { S.composing = true; });
document.addEventListener('compositionend', event => { S.composing = false; handleInput(event); });

document.addEventListener('change', async (event) => {
  const target = event.target;
  if (target.closest('#pw-book')) { changeBookOption(target); return; }
  if (target.matches('.mobile-files') && S.open?.type === 'part') {
    await openPartFile(S.open.id, target.value);
    target.value = S.activeFile;
    return;
  }
  if (target.id === 'ship-registry-kind') {
    const path = $('#ship-registry');
    if (path) path.value = shipRegistryPath(target.value);
    try { localStorage.setItem('packhub-ship-registry-kind', target.value); } catch { /* 私密模式就不记 */ }
    return;
  }
  if (target.id === 'ship-registry-configured' && target.value) {
    const hit = (S.registryConfigs || []).find((r) => (r.root || String(r.url || '').replace(/\/index\.json$/, '')) === target.value);
    if (hit) {
      const kind = hit.visibility === 'private' ? 'private' : 'public';
      const kindEl = $('#ship-registry-kind');
      if (kindEl) kindEl.value = kind;
      const pathEl = $('#ship-registry');
      if (pathEl) pathEl.value = target.value;
      rememberShipRegistry(kind, target.value);
    }
    return;
  }
  if (target.id === 'registry-current' && target.value) {
    const hit = (S.registryConfigs || []).find((r) => registryRootOf(r) === target.value);
    const kind = hit && hit.visibility === 'private' ? 'private' : 'public';
    rememberShipRegistry(kind, target.value);
    try { localStorage.setItem('packhub-ship-registry-kind', kind); } catch { /* 忽略 */ }
    S.registryEntry = '';
    await loadRegistry();
    syncHash('replace');
    render();
    return;
  }
  if (target.id === 'resource-kind') { S.resourceKind = target.value; renderResourceList(); return; }
  if (target.id === 'agent-host') {
    S.agentHost = target.value;
    try { localStorage.setItem('packhub-agent-host', S.agentHost); } catch { /* 忽略 */ }
    const { data } = await api(`/api/preview?host=${encodeURIComponent(S.agentHost)}`);
    if (data.ok) S.preview = data;
    renderCanvas();
    return;
  }
  const pick = target.closest('[data-lib-select]');
  if (pick) {
    const key = pick.dataset.libSelect;
    S.libSelection = pick.checked ? [...new Set([...S.libSelection, key])] : S.libSelection.filter((item) => item !== key);
    renderCanvas();
    return;
  }
  if (event.target.closest('[data-lib-select-all]')) {
    const visible = libraryItems().map((i) => `${i.kind}:${i.id}`);
    S.libSelection = event.target.checked ? visible : [];
    renderCanvas();
    return;
  }
  if (target.id === 'lib-sort') { S.libSort = target.value; renderCanvas(); return; }
  const summaryInput = target.closest('[data-summary-input]');
  if (summaryInput) {
    const { data } = await api('/api/summary', { method: 'POST', body: JSON.stringify({ part: summaryInput.dataset.summaryInput, summary: summaryInput.value }) });
    await refresh(data.ok ? '已保存能力摘要' : (data.issues?.[0]?.message || '保存失败'));
    return;
  }
  const roleEl = target.closest('[data-part-role]');
  if (roleEl) {
    const { data } = await api('/api/part', { method: 'POST', body: JSON.stringify({ id: roleEl.dataset.partRole, role: roleEl.value }) });
    await refresh(data.ok ? '已保存' : (data.issues?.[0]?.message || '保存失败'));
    return;
  }
  const optionalEl = target.closest('[data-part-optional]');
  if (optionalEl) {
    const { data } = await api('/api/part', { method: 'POST', body: JSON.stringify({ id: optionalEl.dataset.partOptional, optional: target.checked }) });
    await refresh(data.ok ? '已保存' : (data.issues?.[0]?.message || '保存失败'));
    return;
  }
});

document.addEventListener('keydown', async (event) => {
  if (event.isComposing || S.composing) return;
  const input = event.target.matches('input,textarea,select,[contenteditable=true]');
  if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[data-edit-title],[data-edit-about]')) {
    event.preventDefault();
    event.target.click();
    return;
  }
  if (event.key === '/' && !input && !S.open && !S.sheetOpen && !S.libSheet && $('#popover').hidden) {
    const box = document.querySelector('#drawer-search, #recent-search, .pw[data-active="resources"] #resource-search, .library-page #import-search, #registry-search');
    if (box) { event.preventDefault(); box.focus(); box.select(); return; }
  }
  if (!S.open && !S.sheetOpen && !S.addDrawer && !S.libSheet && $('#popover').hidden) {
    const target = event.target;
    const resource = target.matches('[data-select-part],#resource-search');
    const directory = target.matches('.home-pack,#recent-search');
    if (resource || directory) {
      const rows = [...document.querySelectorAll(resource ? '[data-select-part]' : '.home-pack-wrap:not([hidden]) .home-pack')];
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const index = rows.indexOf(target);
        const next = index + (event.key === 'ArrowDown' ? 1 : -1);
        if (rows[next]) {
          rows[next].focus();
          if (resource) selectPart(rows[next]);
        } else if (next === -1) {
          $(resource ? '#resource-search' : '#recent-search')?.focus();
        }
        return;
      }
      if (event.key === 'Enter' && (resource || input)) {
        event.preventDefault();
        const row = input ? rows[0] : target;
        if (row && resource) { selectPart(row); await openPart(row.dataset.selectPart); }
        else row?.click();
        return;
      }
    }
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (!S.open && S.page === 'edit' && S.section === 'notes' && !S.sheetOpen) { $('[data-save-notes]')?.click(); return; }
    if (!S.open && S.page === 'edit' && S.bookEdit && event.target.closest?.('#pw-book')) {
      document.querySelector('[data-book-save]')?.click();
      return;
    }
    await saveOpen(true);
    return;
  }
  if (event.key === 'Escape') {
    if (S.sheetOpen) { closeImport(); return; }
    if (event.defaultPrevented || !event.target.isConnected) return; // 搜索面板已处理 / 节点已被摘掉
    if (document.querySelector('.cm-search')) return; // 搜索面板的 Esc 交给编辑器
    if (!$('#popover').hidden) { closePopover(); return; }
    if (S.addDrawer) { $('[data-drawer-close]')?.click(); return; }
    if (S.libSheet) { $('[data-sheet-close]')?.click(); return; }
    if (S.peek) { S.peek = ''; renderPeek(); cm?.focus(); return; }
    if (S.relation) { S.relation = false;
  S.originOpen = false; render(); return; }
    if (S.open) { await leaveEditor(); return; }
  }
  if (event.target.closest('#tree') && event.key.startsWith('Arrow')) {
    const tree = event.target.closest('#tree');
    const items = [...tree.querySelectorAll('.tree-node')];
    const cur = event.target.closest('.tree-node');
    const idx = items.indexOf(cur);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = items[Math.max(0, Math.min(items.length - 1, idx + (event.key === 'ArrowDown' ? 1 : -1)))];
      if (next) next.focus();
      return;
    }
    if (cur && event.key === 'ArrowRight' && cur.classList.contains('dir')) {
      const path = cur.dataset.path;
      if (!S.expanded.has(path)) { S.expanded.add(path); render(); document.querySelector(`#tree [data-path="${CSS.escape(path)}"]`)?.focus(); }
      return;
    }
    if (cur && event.key === 'ArrowLeft' && cur.classList.contains('dir')) {
      const path = cur.dataset.path;
      if (S.expanded.has(path)) { S.expanded.delete(path); render(); document.querySelector(`#tree [data-path="${CSS.escape(path)}"]`)?.focus(); }
      return;
    }
  }
  if (event.key === 'Enter' && event.target.matches('[data-part],[data-plain],[data-pack-root]')) event.target.click();
});

/* ---------- URL 路由 ---------- */
function currentRoute() {
  if (S.page === 'home') return '#/';
  if (S.page === 'registry') return S.registryEntry ? `#/registry/${encodeURIComponent(S.registryEntry)}` : '#/registry';
  if (S.page === 'library') return '#/library';
  if (S.page === 'resource' && S.libItem) {
    const kind = encodeURIComponent(S.libItem.kind);
    const id = encodeURIComponent(S.libItem.id);
    if (S.libReturn === 'pack' && S.pack) return `#/p/${S.pack.name}/resource/${kind}/${id}`;
    return `#/library/${kind}/${id}`;
  }
  if (S.pack) {
    const base = `#/p/${S.pack.name}`;
    if (S.page === 'resources') return `${base}/resources`;
    if (S.page === 'versions') return `${base}/versions`;
    return base;
  }
  return '#/';
}
function syncHash(mode) {
  if (!S.routeReady) return;
  const route = currentRoute();
  if (location.hash === route) return;
  if (mode === 'push') location.hash = route;
  else history.replaceState(null, '', route);
}
async function applyRoute() {
  const segments = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  if (segments[0] === 'registry') {
    S.page = 'registry';
    S.open = null;
    S.libItem = null;
    S.fromHome = false;
    S.registryEntry = segments[1] || '';
    await loadRegistryConfigs();
    await loadRegistry();
    render();
    return;
  }
  if (segments[0] === 'library' && segments[1] && segments[2]) {
    S.fromHome = true;
    S.libReturn = 'library';
    if (!(await openLibraryItem(segments[1], segments[2]))) { location.hash = '#/library'; }
    return;
  }
  if (segments[0] === 'library') {
    S.page = 'library';
    S.fromHome = true;
    S.open = null;
    S.libItem = null;
    render();
    return;
  }
  if (segments[0] === 'p' && segments[1] && segments[2]) {
    const name = `${segments[1]}/${segments[2]}`;
    if (!S.pack || S.pack.name !== name) {
      const pack = (S.packs || []).find((p) => p.name === name);
      if (!pack) { location.hash = '#/'; return; }
      const { data } = await api('/api/packs/open', { method: 'POST', body: JSON.stringify({ dir: pack.dir }) });
      if (!data.ok) { toast(data.issues?.[0]?.message || '打不开这个包', true); location.hash = '#/'; return; }
      await refresh();
    }
    S.open = null;
    S.fromHome = false;
    if (segments[3] === 'resource' && segments[4] && segments[5]) {
      S.libReturn = 'pack';
      await openLibraryItem(segments[4], segments[5]);
      return;
    }
    if (segments[3] === 'resources') { location.hash = '#/library'; return; }
    if (segments[3] === 'versions') { location.hash = `#/p/${name}`; return; }
    S.page = 'edit';
    render();
    return;
  }
  S.page = 'home';
  S.fromHome = false;
  S.open = null;
  S.libItem = null;
  render();
}
window.addEventListener('hashchange', () => { applyRoute(); });
window.addEventListener('popstate', () => { applyRoute(); });

(() => {
  let drag = null;
  let raf = 0;
  let cachedLetters = null;
  function setZip(hero, z) {
    const clamped = Math.max(0, Math.min(1, z));
    S.heroZip = clamped;
    hero.parentElement.style.setProperty('--zip', clamped.toFixed(3));
    hero.querySelector('[data-zip-track]').setAttribute('aria-valuenow', String(Math.round(clamped * 100)));
    const letters = cachedLetters || hero.querySelectorAll('.wm-letter[data-at]');
    letters.forEach((el) => {
      const at = Number(el.getAttribute('data-at') || 0);
      const on = clamped >= at;
      if (el.classList.contains('is-morphed') !== on) el.classList.toggle('is-morphed', on);
    });
  }
  document.addEventListener('keydown', (e) => {
    if (!e.target.matches('[data-zip-track]')) return;
    const value = { ArrowLeft: S.heroZip - .1, ArrowRight: S.heroZip + .1, Home: 0, End: 1, Enter: S.heroZip > .5 ? 0 : 1 }[e.key];
    if (typeof value !== 'number') return;
    e.preventDefault();
    setZip(e.target.closest('.hero-wordmark'), value);
  });
  document.addEventListener('pointerdown', (e) => {
    const track = e.target && e.target.closest ? e.target.closest('[data-zip-track]') : null;
    if (!track) return;
    const hero = track.closest('.hero-wordmark');
    const svg = track.closest('svg');
    if (!hero || !svg) return;
    e.preventDefault();
    const rect = svg.getBoundingClientRect();
    const trackLeft = rect.left + (4 / 320) * rect.width;
    const trackWidth = (250 / 320) * rect.width;
    cachedLetters = Array.from(hero.querySelectorAll('.wm-letter[data-at]'));
    drag = { hero, trackLeft, trackWidth, startX: e.clientX, moved: false };
    hero.classList.add('is-dragging');
    try { track.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (Math.abs(e.clientX - drag.startX) > 4) drag.moved = true;
    const z = (e.clientX - drag.trackLeft) / Math.max(drag.trackWidth, 1);
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      if (drag) setZip(drag.hero, z);
    });
  }, { passive: true });
  function finishDrag(event) {
    if (!drag) return;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    const { hero, moved, trackLeft, trackWidth } = drag;
    if (moved && event.type === 'pointerup') setZip(hero, (event.clientX - trackLeft) / Math.max(trackWidth, 1));
    drag = null;
    cachedLetters = null;
    hero.classList.remove('is-dragging');
    if (!moved) {
      setZip(hero, S.heroZip >= 0.5 ? 0 : 1);
    } else if (S.heroZip >= 0.9) {
      setZip(hero, 1);
    } else if (S.heroZip <= 0.1) {
      setZip(hero, 0);
    }
  }
  document.addEventListener('pointerup', finishDrag);
  document.addEventListener('pointercancel', finishDrag);

  const zones = [0.118, 0.232, 0.348, 0.470, 0.610, 0.730, 0.865];
  let touchRaf = 0;
  let lastTouchedHero = null;
  let lastTouchedIdx = -1;
  function clearTouch(hero) {
    if (!hero) return;
    hero.querySelectorAll('.wm-letter.is-touched').forEach((el) => el.classList.remove('is-touched'));
    lastTouchedIdx = -1;
  }
  const parcel = { active: false, y: 6, vy: 0, rot: 0, vrot: 0, lastHit: 0, lastTime: 0, raf: 0 };
  function tossParcel(hero) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const now = performance.now();
    if (now - parcel.lastHit < 95) return;
    const layer = hero.querySelector('.wm-parcel-layer');
    const yEl = layer && layer.querySelector('.wm-parcel-y');
    const spinEl = layer && layer.querySelector('.wm-parcel-spin');
    if (!layer || !yEl || !spinEl) return;
    parcel.lastHit = now;
    if (!parcel.active) {
      parcel.active = true;
      parcel.y = 4;
      parcel.vy = -245;
      parcel.rot = -12;
      parcel.vrot = 620;
      parcel.lastTime = now;
      layer.style.opacity = '1';
      const step = (t) => {
        const dt = Math.min(0.032, (t - parcel.lastTime) / 1000);
        parcel.lastTime = t;
        parcel.vy += 980 * dt;
        parcel.y += parcel.vy * dt;
        parcel.rot += parcel.vrot * dt;
        const heightNorm = Math.max(0, Math.min(1, -parcel.y / 42));
        const scale = 0.72 + heightNorm * 0.34;
        const opacity = parcel.y > 2 && parcel.vy > 0 ? Math.max(0, 1 - (parcel.y - 2) / 10) : 1;
        yEl.style.opacity = opacity.toFixed(3);
        yEl.style.transform = `translate3d(0, ${parcel.y.toFixed(2)}px, 0) scale(${scale.toFixed(3)})`;
        spinEl.style.transform = `rotate(${parcel.rot.toFixed(1)}deg)`;
        if (parcel.y >= 12 && parcel.vy > 0) {
          parcel.active = false;
          layer.style.opacity = '0';
          yEl.style.opacity = '0';
          return;
        }
        if (document.contains(layer)) parcel.raf = requestAnimationFrame(step);
        else parcel.active = false;
      };
      parcel.raf = requestAnimationFrame(step);
    } else {
      // 空中接力颠球：绝不重置位置，就在当前高度施加向上的真实物理冲量
      const ceilingGuard = parcel.y < -48 ? -120 : -215;
      parcel.vy = Math.min(ceilingGuard, parcel.vy * 0.15 + ceilingGuard);
      parcel.vrot = 540 + (Math.random() - 0.5) * 180;
    }
  }
  document.addEventListener('pointermove', (e) => {
    if (drag) return;
    const stage = e.target && e.target.closest ? e.target.closest('.wordmark-stage') : null;
    if (!stage) {
      if (lastTouchedHero) { clearTouch(lastTouchedHero); lastTouchedHero = null; }
      return;
    }
    const hero = stage.closest('.hero-wordmark');
    if (!hero) return;
    const rect = stage.getBoundingClientRect();
    const rx = (e.clientX - rect.left) / Math.max(rect.width, 1);
    const ry = (e.clientY - rect.top) / Math.max(rect.height, 1);
    if (touchRaf) cancelAnimationFrame(touchRaf);
    touchRaf = requestAnimationFrame(() => {
      if (ry < 0.05 || ry > 0.74 || rx < 0 || rx > 0.865) {
        clearTouch(hero);
        lastTouchedHero = null;
        return;
      }
      const idx = zones.findIndex((end) => rx <= end);
      if (idx !== lastTouchedIdx) {
        lastTouchedIdx = idx;
        const letters = hero.querySelectorAll('.wm-letter');
        letters.forEach((el, i) => el.classList.toggle('is-touched', i === idx));
        if (idx === 5) tossParcel(hero);
      }
      lastTouchedHero = hero;
    });
  }, { passive: true });
})();

(async () => {
  await refresh();
  S.routeReady = true;
  if (location.hash && location.hash !== '#/') await applyRoute();
  else syncHash('replace');
})();
