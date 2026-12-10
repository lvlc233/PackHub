/* PackHub 工作台 · 客户端 v3
 * 包页是常驻画布：资源在包页里就地展开，关系面板按需出现。
 * 只 fetch + 渲染；写盘与推导在服务端。
 */
'use strict';

const S = {
  pack: null, nodes: [], remotes: [], parts: [], edits: [], adjust: {}, built: null,
  preview: { content: '', files: [] }, issues: [], authorNotes: '', peek: '',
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
  trial: null,
  selectedPart: '',
  runway: null,
  runwayOpen: false,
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
  page: 'home',
  fromHome: false,
  routeReady: false,
  packs: [],
  sheetOpen: false,
  importQuery: '',
  libFilter: 'all',
  compareOn: false,
  originOn: false,
  activeFile: '',
  lastEdited: '',
  lastEditedAt: 0,
  saveFailed: false,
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
const ROLE = { skill: '技能', doc: '资料', config: '配置', command: '命令', mcp: 'MCP', plain: '文件', intent: '清单', dir: '目录' };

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
  const resList = S.parts.length ? `<div class="side-res"><div class="side-res-head"><span>资源</span><button type="button" data-add-drawer title="添加资源">+</button></div>${S.parts.map((p) => `<div class="side-res-row" data-part="${esc(p.id)}" tabindex="0" role="button"><span>${esc(p.id)}</span><i>${esc(ROLE[p.kind] || p.kind)}</i></div>`).join('')}</div>` : '';
  if (S.page === 'edit' && S.open) { $('#tree').innerHTML = resList || '<div class="sg-empty">还没有资源</div>'; return; }
  if (S.page === 'edit' && !S.open) { $('#tree').innerHTML = resList || '<div class="sg-empty">还没有资源</div>'; return; }
  const lines = [];
  const current = openPath();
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
lines.push(`<div class="tree-node ${dir ? 'dir' : ''} ${selected ? 'selected' : ''} ${ancestor ? 'ancestor' : ''}" data-path="${esc(node.path)}" tabindex="0" role="treeitem" aria-expanded="${dir ? open : ''}" style="padding-left:${8 + depth * 14}px">
  <span class="twist ${open ? 'open' : ''}">${dir ? '›' : ''}</span>
  <span class="label">${esc(node.path.split('/').pop())}</span>
  ${part && dir ? `<span class="role">${ROLE[part.kind] || part.kind}</span>` : ''}
  ${modified ? '<span class="mod-dot" title="有本地改动"></span>' : ''}
</div>`);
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

function readiness() {
  const ready = [
    { ok: !!S.pack.about, what: '一句话说明', val: S.pack.about ? '已写' : '还没有', fix: 'about', cta: '去写一句' },
    { ok: S.parts.length > 0, what: '资源', val: `${S.parts.length} 个`, fix: 'parts', cta: '去建一个' },
    { ok: !!S.built && !S.dirty, what: '构建', val: S.built ? (S.dirty ? '有改动未构建' : `v${S.built.version}`) : '未构建', fix: 'build', cta: '构建并发布' },
  ];
  const missing = ready.filter((r) => !r.ok);
  const action = missing.length
    ? `<button class="btn btn-primary btn-small" type="button" data-fix="${missing[0].fix}">${missing[0].cta}</button>`
    : '<button class="btn btn-primary btn-small" type="button" data-ship>发布</button>';
  return `<div class="readiness">
    ${ready.map((r) => `<div class="ready-row ${r.ok ? '' : 'missing'}"><span class="dot ${r.ok ? 'ok' : 'warn'}"></span><span class="what">${esc(r.what)}</span><span class="val">${esc(r.val)}</span></div>`).join('')}
    <div class="ready-row action"><span class="what">${missing.length ? `还差：${missing.map((r) => r.what).join('、')}` : '可以发布了'}</span>${action}</div>
  </div>`;
}

function resourceRows() {
  return S.parts.map((part) => {
    const needs = part.needs || [];
    return `<div class="row" data-part="${esc(part.id)}" tabindex="0" role="button" title="点开编辑 ${esc(part.id)}">
<span class="caret">›</span><span class="name">${esc(part.id)}</span><span class="kind">${ROLE[part.kind] || part.kind}</span>
${needs.length ? `<span class="needs">需要 ${needs.map((id) => esc(id)).join('、')}</span>` : ''}
<span class="row-action">编辑 ›</span>
    </div>`;
  }).join('');
}

function plainFiles() {
  return S.nodes.filter((n) => n.type === 'file' && !n.partId && n.path !== 'pack.yaml' && n.installs === false);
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

function editorShell(opts) {
  const { label, path, draft, attrs, overlay, hint, original } = opts;
  const lines = draft.split('\n').length;
  const lang = langOf(path);
  const diff = S.tab === 'diff' && typeof original === 'string'
    ? `<div class="diff">${diffLines(original, draft).map(([s, t]) => `<div class="${s === '+' ? 'add' : s === '-' ? 'del' : ''}">${s} ${esc(t)}</div>`).join('')}</div>`
    : null;
  return `<div class="inline" data-inline>
    <div class="edit-head">
<span class="label">${esc(label)}</span>
<span class="lang">${lang}</span>
<span class="saved" data-saved>已保存</span>
    </div>
    ${attrs && attrs.length ? `<div class="attrs">${attrs.map(([k, v]) => `<span class="attr"><b>${esc(k)}</b> ${esc(v)}</span>`).join('')}</div>` : ''}
    ${diff || `<div class="edit-split ${lang === 'Markdown' ? '' : 'single'}">
<div class="source">
  <div class="gutter" data-gutter aria-hidden="true">${Array.from({ length: lines }, (_, i) => i + 1).join('\n')}</div>
  <textarea class="code" data-draft spellcheck="false" aria-label="文件内容">${esc(draft)}</textarea>
</div>
${lang === 'Markdown' ? `<div class="preview" data-preview aria-label="预览">${mdRender(draft)}</div>` : ''}
    </div>`}
    <div class="inline-foot">
<button class="btn btn-primary btn-small" type="button" data-save>${overlay ? '保存叠加修改' : '保存文件'}</button>
<div class="seg" style="margin-left:auto"><button type="button" data-tab="edit" class="${S.tab === 'edit' ? 'on' : ''}">编辑</button><button type="button" data-tab="diff" class="${S.tab === 'diff' ? 'on' : ''}">对比</button></div>
<span class="pos" data-pos>行 1 · 列 1</span>
<button class="btn btn-ghost btn-small" type="button" data-relation-toggle>关系</button>
<span class="hint">${hint}</span>
    </div>
  </div>`;
}

function inlineEditor(part) {
  const file = part.files && part.files.length ? part.files[0] : null;
  const raw = S.open && S.open.type === 'part' ? S.text : (file ? file.text : '');
  const parsed = frontmatter(raw);
  const draft = S.draft === null ? parsed.body : S.draft;
  return editorShell({
    label: file ? file.path : part.id,
    path: file ? file.path : part.id,
    draft,
    original: parsed.body,
    attrs: parsed.attrs,
    overlay: part.mode === 'overlay',
    hint: part.mode === 'overlay' ? '原件不动，构建时叠加' : '直接写这个文件',
  });
}

function plainEditor() {
  if (!S.open || S.open.type !== 'plain') return '';
  const draft = S.draft === null ? S.text : S.draft;
  return editorShell({ label: S.open.path, path: S.open.path, draft, original: S.text, attrs: [], overlay: false, hint: '这个文件不会被装进包' });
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
  if (cm && key === S.editorKey && host.contains(cm.dom)) return; // 同一文件且宿主还在，不重建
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

function productPage() {
  return `<div class="product">
    <h3>${esc(S.pack.title || S.pack.name)}</h3>
    <p class="p-about">${esc(S.pack.about || '还没有一句话说明。')}</p>
    <div class="p-caps">${S.parts.map((p) => `<div class="p-cap"><span class="name">${esc(p.id)}</span><span class="kind">${ROLE[p.kind] || p.kind}</span></div>`).join('')}</div>
    <div class="p-install">pal install ${esc(S.pack.name)}</div>
  </div>`;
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

function importView() {
  return `<div class="import-view">
    <div class="import-head">
      <div><h1>导入资源</h1><p class="tagline">从资源库拿，或从本机拿。选中的会落到这个包的规范位置。</p></div>
      <button class="btn btn-ghost btn-small" type="button" data-import-close>关闭</button>
    </div>
    <div class="import-cols">
      <section class="import-col">
        <div class="import-col-head"><h2>资源库</h2><span class="section-note">${(S.library || []).length} 个</span></div>
        <input id="import-search" class="input" type="search" placeholder="搜资源" value="${esc(S.importQuery)}" />
        <div class="lib-list">${libraryGroups(S.importKind, S.importQuery) || '<div class="attr-hint">资源库是空的，或没有匹配。</div>'}</div>
      </section>
      <section class="import-col">
        <div class="import-col-head"><h2>从本机</h2><span class="section-note">拖进来，或填路径</span></div>
        <div class="drop-zone" data-drop="import"><span>把资源库里的资源拖到这里，或填下面的路径</span></div>
        <input id="import-path" class="input" placeholder="C:\\… 或 resources/…" />
        <div id="import-preview" class="import-preview"></div>
        <div class="row"><button class="btn btn-ghost" type="button" data-import-check>识别</button><button class="btn btn-primary" type="button" data-import-go disabled>导入</button></div>
      </section>
    </div>
  </div>`;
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
    && (!q || i.id.toLowerCase().includes(q) || String(i.source || '').toLowerCase().includes(q)
      || String(i.description || '').toLowerCase().includes(q) || (i.tags || []).some((tag) => tag.includes(q))));
  const byName = (a, b) => a.id.localeCompare(b.id);
  const byUsed = (a, b) => (b.usedBy || []).length - (a.usedBy || []).length || byName(a, b);
  if (S.libSort === 'name') items.sort(byName);
  else if (S.libSort === 'used') items.sort(byUsed);
  else items.sort((a, b) => String(b.addedAt || '').localeCompare(String(a.addedAt || '')) || byName(a, b));
  return items;
}

function libraryCards() {
  const items = libraryItems();
  if (!items.length) {
    return `<div class="library-empty"><p>这里还没有资源。</p><button class="btn btn-primary" type="button" data-lib-add-open>添加资源</button><span>本机文件夹、npm 包或 GitHub 仓库都可以。</span></div>`;
  }
  return `<div class="library-grid">${items.map((i) => {
    const desc = String(i.description || '').replace(/^---\s*/, '').trim();
    const hit = S.highlightLib === `${i.kind}:${i.id}`;
    const key = `${i.kind}:${i.id}`;
    const picked = S.libSelection.includes(key);
    return `<article class="library-card ${hit ? 'hit' : ''}${picked ? ' selected' : ''}" data-lib-open="${esc(key)}" data-lib-kind="${esc(i.kind)}" data-lib-id="${esc(i.id)}">
      <div class="library-card-top"><label class="lib-check"><input type="checkbox" data-lib-select="${esc(key)}" ${picked ? 'checked' : ''} aria-label="选择 ${esc(i.id)}" /></label><span class="library-kind">${LIB_KINDS[i.kind] || i.kind}</span><span class="library-used">${i.usedBy && i.usedBy.length ? `用于 ${i.usedBy.length} 个包` : '未使用'}</span></div>
      <h3 class="library-name">${esc(i.id)}</h3>
      <p class="library-desc">${esc(desc || '没有说明')}</p>
      <div class="library-tags">${(i.tags || []).map((tag) => `<button type="button" class="lib-tag" data-lib-tag-filter="${esc(tag)}">${esc(tag)}</button>`).join('')}<button type="button" class="lib-tag-add" data-lib-tag-edit="${esc(key)}" aria-label="编辑标签">+</button></div>
      <div class="library-card-foot">
        <span class="library-source mono" title="${esc(i.source || '')}">${esc(i.source || '本机')}</span>
        <span class="library-open-hint">查看</span>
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

function prettyText(text, file) {
  if (/\.json$/i.test(file || '')) {
    try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
  }
  return text;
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
  const scroll = document.querySelector('.canvas')?.scrollTop ?? 0;
  const entry = await api(`/api/library/item?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`);
  if (!entry.data.ok) { toast(entry.data.issues?.[0]?.message || '打不开这个资源', true); return false; }
  const item = { ...entry.data.item, files: entry.data.files || [] };
  const files = orderedFiles(item);
  const target = path || files[0] || '';
  const read = async (file) => {
    if (!file) return '';
    const res = await api(`/api/library/file?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}&path=${encodeURIComponent(file)}`);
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
  requestAnimationFrame(() => { const c = document.querySelector('.canvas'); if (c) c.scrollTop = scroll; });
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
    S.highlightLib = `${kind}:${id}`;
    render();
    setTimeout(() => { S.highlightLib = ''; render(); }, 4200);
  }
}

function libraryPage() {
  const counts = (S.library || []).reduce((acc, i) => { acc[i.kind] = (acc[i.kind] || 0) + 1; return acc; }, {});
  const kinds = [...new Set((S.library || []).map((i) => i.kind))].sort();
  const filters = [['all', '全部', (S.library || []).length], ...kinds.map((k) => [k, LIB_KINDS[k] || k, counts[k] || 0])];
  const usedPacks = new Set((S.library || []).flatMap((i) => i.usedBy || [])).size;
  const tags = libraryTags();
  const visible = libraryItems();
  const allPicked = visible.length > 0 && visible.every((i) => S.libSelection.includes(`${i.kind}:${i.id}`));
  return `<div class="library-page">
    <aside class="library-rail">
      <h1>资源库</h1>
      <p class="tagline">这台机器上能拿到的资源。</p>
      <button class="btn btn-primary library-add" type="button" data-lib-add-open>导入资源</button>
      <nav class="library-filters">${filters.map(([k, label, n]) => `<button type="button" class="${S.libFilter === k ? 'on' : ''}" data-lib-filter="${k}"><span class="filter-label">${label}</span><span class="filter-count">${n}</span></button>`).join('')}</nav>
      ${tags.length ? `<div class="library-rail-head">标签</div><div class="library-tag-filters"><button type="button" class="${!S.libTag ? 'on' : ''}" data-lib-tag="">全部</button>${tags.map((tag) => `<button type="button" class="${S.libTag === tag ? 'on' : ''}" data-lib-tag="${esc(tag)}">${esc(tag)}</button>`).join('')}</div>` : ''}
      <div class="library-rail-meta">${(S.library || []).length} 个资源<br />${usedPacks} 个包在用</div>
    </aside>
    <main class="library-main">
      <div class="library-tools">
        <label class="lib-select-all"><input type="checkbox" data-lib-select-all ${allPicked ? 'checked' : ''} aria-label="全选当前结果" /></label>
        <input id="import-search" class="input" type="search" placeholder="搜资源、来源或标签" value="${esc(S.importQuery)}" />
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
      ${libraryCards()}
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

async function openPacksSheet() {
  const { data } = await api('/api/packs');
  const packs = data.packs || [];
  S.sheetOpen = true;
  const sheet = document.querySelector('#sheet');
  sheet.hidden = false;
  document.querySelector('#sheet-panel').innerHTML = `<div class="packs-view">
    <div class="packs-head"><h2>切换包</h2><button class="icon-btn" type="button" data-import-close aria-label="关闭">×</button></div>
    <div class="pack-list">${packs.map((p) => `<button type="button" class="pack-row ${p.dir === data.current ? 'on' : ''}" data-pack-open="${esc(p.dir)}">
      <span class="pack-title">${esc(p.title || p.name || '（读不到）')}</span>
      <span class="pack-meta">${p.exists ? `v${esc(p.version || '?')} · ${esc(p.name || '')}` : '目录不存在或不是包'}</span>
      <span class="pack-dir mono">${esc(p.dir)}</span>
    </button>`).join('') || '<div class="attr-hint">还没有打开过包。</div>'}</div>
    <div class="packs-foot">
      <div class="field"><span>打开目录</span><input class="input" id="pack-dir" placeholder="C:\\…\\my-pack" /></div>
      <div class="row"><button class="btn btn-ghost" type="button" data-pack-open-dir>打开</button></div>
      <div class="packs-sep">新建包</div>
      <div class="field"><span>名字（owner/name）</span><input class="input" id="pack-name" placeholder="acme/my-pack" /></div>
      <div class="field"><span>标题</span><input class="input" id="pack-title" /></div>
      <div class="field"><span>一句话</span><input class="input" id="pack-about" /></div>
      <div class="row"><button class="btn btn-primary" type="button" data-pack-create>创建</button></div>
    </div>
  </div>`;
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
}
function openImport() {
  S.sheetOpen = true;
  const sheet = document.querySelector('#sheet');
  if (!sheet) return;
  sheet.hidden = false;
  document.querySelector('#sheet-panel').innerHTML = importView();
}
function closeImport() {
  S.sheetOpen = false;
  const sheet = document.querySelector('#sheet');
  if (sheet) sheet.hidden = true;
  const panel = document.querySelector('#sheet-panel');
  if (panel) panel.innerHTML = '';
}
function homePage() {
  const recent = (S.packs || []).filter((p) => p.exists);
  return `<div class="home">
    <div class="home-hero">
      <h1>Pack Studio</h1>
      <p class="tagline">把团队的规矩做成 agent 能装的包。</p>
      <div class="home-actions"><button class="btn btn-primary" type="button" data-packs>打开 / 新建包</button><button class="btn btn-ghost" type="button" data-home-library>资源库</button><button class="btn btn-ghost" type="button" data-metrics>指标</button></div>
    </div>
    <div class="home-recent">
      <div class="home-recent-head"><h2>最近</h2><span class="section-note">${recent.length} 个</span></div>
      ${recent.length ? `<div class="home-grid">${recent.map((p) => `<button type="button" class="home-pack ${p.exists ? '' : 'missing'}" data-pack-open="${esc(p.dir)}">
        <span class="home-pack-title">${esc(p.title || p.name || '（读不到）')}</span>
        <span class="home-pack-meta">${p.exists ? `${esc(p.name || '')} · v${esc(p.version || '?')}` : '目录不存在或不是包'}</span>
        <span class="home-pack-dir mono">${esc(p.dir)}</span>
      </button>`).join('')}</div>` : '<div class="empty">还没有包。打开一个目录，或新建一个。</div>'}
    </div>
  </div>`;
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
        <input class="input" id="drawer-source" placeholder="本机路径，或 npm:包 / github:owner/repo" />
        <button class="btn btn-primary btn-small" type="button" data-drawer-import>导入</button>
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

let trialTimer = null;

function trialOrder() {
  const graph = packGraph();
  return [...graph.columns.entries()]
    .sort(([a], [b]) => a - b)
    .flatMap(([, list]) => list.map((part) => part.id));
}

function startTrial() {
  stopTrial();
  const order = trialOrder();
  if (!order.length) return;
  S.trial = { order, index: 0 };
  render();
  trialTimer = setTimeout(trialStep, 700);
}

function trialStep() {
  if (!S.trial) return;
  S.trial.index += 1;
  if (S.trial.index >= S.trial.order.length) { S.trial.done = true; render(); return; }
  render();
  trialTimer = setTimeout(trialStep, 700);
}

function stopTrial() {
  if (trialTimer) clearTimeout(trialTimer);
  trialTimer = null;
  S.trial = null;
  render();
}

function packGraph() {
  const parts = S.parts || [];
  const byId = new Map(parts.map((p) => [p.id, p]));
  const depth = new Map();
  const visiting = new Set();
  let cycle = null;
  const visit = (id, stack) => {
    if (depth.has(id)) return depth.get(id);
    if (visiting.has(id)) { cycle = [...stack.slice(stack.indexOf(id)), id]; return 0; }
    visiting.add(id);
    const part = byId.get(id);
    const needs = (part?.needs || []).filter((n) => byId.has(n));
    const values = needs.map((n) => visit(n, [...stack, id]));
    visiting.delete(id);
    const value = values.length ? Math.max(...values) + 1 : 0;
    depth.set(id, value);
    return value;
  };
  parts.forEach((p) => visit(p.id, []));
  const columns = new Map();
  for (const part of parts) {
    const d = depth.get(part.id) || 0;
    const list = columns.get(d) || [];
    list.push(part);
    columns.set(d, list);
  }
  const cardW = 230;
  const cardH = 96;
  const gapX = 96;
  const gapY = 24;
  const pad = 28;
  const positions = new Map();
  let maxRows = 0;
  for (const [d, list] of [...columns.entries()].sort(([a], [b]) => a - b)) {
    maxRows = Math.max(maxRows, list.length);
    list.forEach((part, index) => {
      positions.set(part.id, { x: pad + d * (cardW + gapX), y: pad + index * (cardH + gapY) });
    });
  }
  const edges = [];
  for (const part of parts) {
    for (const need of part.needs || []) {
      if (!positions.has(need)) continue;
      const from = positions.get(need);
      const to = positions.get(part.id);
      edges.push({ from, to, key: `${need}->${part.id}` });
    }
  }
  const width = pad * 2 + Math.max(0, columns.size - 1) * (cardW + gapX) + cardW;
  const height = pad * 2 + Math.max(1, maxRows) * (cardH + gapY) - gapY;
  return { parts, positions, edges, width, height, columns, cycle, cardW, cardH };
}

function landingPath(part) {
  if (part.kind === 'skill') return `.packhub/skills/${part.id}`;
  if (part.kind === 'command') return `.packhub/commands/${part.id}`;
  if (part.kind === 'doc') return `.packhub/docs/${part.id}.md`;
  if (part.kind === 'config') return `.packhub/config/${part.id}`;
  return `.packhub/${part.kind}/${part.id}`;
}

function triggerOf(part) {
  return String(part.description || (part.commands && part.commands[0] && part.commands[0].usage) || '').trim();
}

function bandOf(part) {
  if (part.kind === 'skill' || part.kind === 'command' || part.kind === 'mcp') return 'call';
  return 'supply';
}

function nodeHtml(part, outgoing) {
  const needs = (part.needs || []).filter((id) => partOf(id));
  const consumers = S.parts.filter((p) => (p.needs || []).includes(part.id)).map((p) => p.id);
  const broken = (part.needs || []).filter((id) => !partOf(id));
  const trigger = triggerOf(part);
  return `<div class="node" role="button" tabindex="0" data-node-part="${esc(part.id)}">
    <span class="node-role">${esc(ROLE[part.kind] || part.kind)}${part.optional ? ' · 可选' : ''}</span>
    <span class="node-id">${esc(part.id)}</span>
    <span class="node-trigger ${trigger ? '' : 'empty'}">${esc(trigger || '没有触发句')}</span>
    <span class="node-ports">
      <span class="port-in">${needs.length ? needs.map((id) => `<i>${esc(id)}</i>`).join('') : '<i class="muted">无入</i>'}${broken.map((id) => `<i class="broken">${esc(id)}</i>`).join('')}</span>
      <span class="port-out">${consumers.length ? consumers.map((id) => `<i>${esc(id)}</i>`).join('') : '空缰绳'}</span>
    </span>
    <span class="node-foot mono">${esc(landingPath(part))}</span>
    <span class="node-actions"><button type="button" data-node-open="${esc(part.id)}">编辑</button><button type="button" class="danger" data-node-ask-remove="${esc(part.id)}">移除</button></span>
  </div>`;
}

function assemblyView() {
  const graph = packGraph();
  const outgoing = new Map();
  for (const part of S.parts) for (const need of part.needs || []) outgoing.set(need, (outgoing.get(need) || 0) + 1);
  const evidence = [
    S.evidence && S.evidence.trial,
    !!S.built,
    S.evidence && S.evidence.check,
    S.evidence && S.evidence.published,
  ];
  const selected = S.selectedPart ? partOf(S.selectedPart) : null;
  const runway = S.runway;
  return `<div class="assembly">
    <div class="object-bar">
      <div class="obj-main"><h1 data-edit-title tabindex="0" role="button">${esc(S.pack.title || S.pack.name)}</h1><span class="obj-about" data-edit-about tabindex="0" role="button">${esc(S.pack.about || '还没有一句话说明')}</span></div>
      <div class="obj-meta">
        <button class="ver-chip" type="button" data-versions>v${esc(S.pack.version)} ⌄</button>
        <span class="evidence" title="证据阶梯">${evidence.map((on) => `<i class="${on ? 'on' : ''}"></i>`).join('')}</span>
        <span class="obj-name mono">${esc(S.pack.name)}</span>
        <button class="btn btn-primary btn-small" type="button" data-publish>发布</button>
      </div>
    </div>
    <div class="assembly-flow">
      <aside class="flow-entry">
        <header>入口 <span>安装后写进 AGENTS.md</span></header>
        <div class="node entry-node"><span class="node-role">托管块</span><span class="node-id">AGENTS.md</span><span class="node-trigger">${esc(S.pack.about || '写一句话，agent 睁开眼先读到它')}</span><span class="node-foot mono">.packhub/AGENTS.md</span></div>
        <p class="flow-note">提供方在左，索取方在右；同时被依赖又依赖别人的资源落在中间。</p>
      </aside>
      <div class="flow-scroll">
        ${graph.parts.length ? `<div class="flow-canvas" style="width:${graph.width}px;height:${graph.height}px">
          <svg class="edge-layer" data-edge-layer></svg>
          ${graph.parts.map((part) => {
            const pos = graph.positions.get(part.id);
            return `<div class="flow-slot" style="left:${pos.x}px;top:${pos.y}px">${nodeHtml(part, outgoing.get(part.id) || 0)}</div>`;
          }).join('')}
        </div>` : '<div class="flow-empty">还没有资源。从左侧「导入资源」添加第一个。</div>'}
      </div>
    </div>
    <div class="runway ${S.runwayOpen ? 'open' : ''}">
      <div class="runway-bar">
        <button class="runway-toggle" type="button" data-runway-toggle>${S.runwayOpen ? '收起跑道' : '跑道'}</button>
        <div class="runway-actions"><button type="button" data-run="walk">走一遍</button><button type="button" data-run="build">装一次</button><button type="button" data-run="check">验一次</button></div>
        <span class="runway-note">${runway ? esc(runway.title) : '演练不写盘 · 构建才写世界'}</span>
      </div>
      ${S.runwayOpen && runway ? `<div class="runway-panel">${runway.lines.map((line) => `<div>${esc(line)}</div>`).join('')}</div>` : ''}
    </div>
    ${selected ? `<aside class="inspector">
      <button class="insp-close" type="button" data-insp-close>×</button>
      <div class="insp-role">${esc(ROLE[selected.kind] || selected.kind)}</div>
      <h2>${esc(selected.id)}</h2>
      <p class="insp-trigger">${esc(triggerOf(selected) || '没有触发句')}</p>
      <div class="insp-block"><h3>需要</h3>
        <div class="need-list">${(selected.needs || []).length ? (selected.needs || []).map((id) => `<span class="need-chip">${esc(id)}<button type="button" data-need-remove="${esc(id)}" aria-label="删除">×</button></span>`).join('') : '<span class="muted">不依赖其他资源</span>'}</div>
        <select class="input" data-need-add><option value="">加一个依赖…</option>${S.parts.filter((p) => p.id !== selected.id && !(selected.needs || []).includes(p.id)).map((p) => `<option value="${esc(p.id)}">${esc(p.id)}</option>`).join('')}</select>
      </div>
      <div class="insp-block"><h3>文件</h3>${(selected.files || []).map((f) => `<button class="insp-file" type="button" data-insp-file="${esc(f)}">${esc(f)}</button>`).join('') || '<span class="muted">没有文件</span>'}</div>
      <div class="insp-block"><h3>落地</h3><div class="mono insp-path">${esc(landingPath(selected))}</div></div>
      <button class="btn btn-ghost btn-small" type="button" data-insp-open>打开编辑</button>
      <button class="insp-remove" type="button" data-insp-remove>从包中移除</button>
    </aside>` : ''}
    ${S.addDrawer ? addResourceDrawer() : ''}
  </div>`;
}

function drawEdges() {
  const layer = document.querySelector('[data-edge-layer]');
  if (!layer) return;
  const host = layer.parentElement;
  const rect = host.getBoundingClientRect();
  layer.setAttribute('width', String(rect.width));
  layer.setAttribute('height', String(rect.height));
  const nodes = new Map([...document.querySelectorAll('[data-node-part]')].map((el) => [el.dataset.nodePart, el.getBoundingClientRect()]));
  let paths = '';
  for (const part of S.parts) {
    for (const need of part.needs || []) {
      const a = nodes.get(need);
      const b = nodes.get(part.id);
      if (!a || !b) continue;
      const x1 = a.right - rect.left;
      const y1 = a.top + a.height / 2 - rect.top;
      const x2 = b.left - rect.left;
      const y2 = b.top + b.height / 2 - rect.top;
      const mid = (x1 + x2) / 2;
      paths += `<path d="M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}" class="edge" />`;
    }
  }
  layer.innerHTML = `<defs><marker id="edge-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="var(--ink-4)"></path></marker></defs>${paths}`;
}

async function runWay(kind) {
  if (kind === 'walk') {
    const order = trialOrder();
    S.runway = {
      title: `走一遍 · ${order.length} 步 · 演练不写盘`,
      lines: order.map((id, i) => {
        const part = partOf(id);
        const needs = (part?.needs || []).filter((n) => partOf(n));
        return `${i + 1}. ${id}${needs.length ? ` · 需要 ${needs.join('、')}` : ''}`;
      }),
    };
    S.runwayOpen = true;
    S.evidence = { ...S.evidence, trial: true };
    render();
    return;
  }
  if (kind === 'build') {
    const { data } = await api('/api/build', { method: 'POST', body: '{}' });
    S.runway = {
      title: data.ok ? '装一次 · 成功' : '装一次 · 失败',
      lines: data.ok
        ? [`产物 ${data.artifact || ''}`, `版本 ${data.stamp?.version || ''}`]
        : (data.issues || []).map((i) => i.message),
    };
    S.runwayOpen = true;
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
    S.runwayOpen = true;
    S.evidence = { ...S.evidence, check: !!data.ok };
    render();
  }
}

const adjustExcluded = () => new Set((S.adjust.exclude || []).map((item) => item.part));
const patchesFor = (id) => (S.adjust.patch || []).filter((item) => item.part === id);
const tuneFor = (id) => (S.adjust.tune || []).find((item) => item.part === id);

function packSimpleView() {
  const state = S.dirty ? '有改动未构建' : (S.built ? `v${S.built.version} 已构建` : '未构建');
  const excluded = adjustExcluded();
  const rows = S.parts.map((part) => {
    const isExcluded = excluded.has(part.id);
    const patches = patchesFor(part.id);
    const tune = tuneFor(part.id);
    return `<div class="pw-row${isExcluded ? ' is-excluded' : ''}${S.selectedPart === part.id ? ' is-selected' : ''}" data-select-part="${esc(part.id)}" tabindex="0" role="button" title="单击选中，双击打开资源">
      <div class="pw-row-main">
        <div class="pw-row-title"><strong>${esc(part.id)}</strong><span class="pw-kind">${esc(ROLE[part.kind] || part.kind)}</span>${isExcluded ? '<span class="pw-tag is-danger">已排除</span>' : ''}${patches.length ? `<span class="pw-tag">补丁 ${patches.length}</span>` : ''}${tune ? '<span class="pw-tag">调参</span>' : ''}</div>
        <div class="pw-row-note">${esc(part.summary || '没有说明')}</div>
      </div>
    </div>`;
  }).join('');
  const selected = partOf(S.selectedPart);
  const selectedPatches = selected ? patchesFor(selected.id) : [];
  const selectedTune = selected ? tuneFor(selected.id) : undefined;
  const selectedExcluded = selected ? excluded.has(selected.id) : false;
  const inspector = selected ? `<div class="pw-inspector">
    <div class="pw-panel-head"><h2>${esc(selected.id)}</h2><span class="pw-kind">${esc(ROLE[selected.kind] || selected.kind)}</span></div>
    <div class="pw-field"><label>来源</label><code>${esc(selected.from)}</code></div>
    <div class="pw-field"><label for="summary-input">能力摘要（会进 agent 视角）</label><input id="summary-input" class="input" data-summary-input="${esc(selected.id)}" value="${esc(selected.summary || '')}" placeholder="读什么 → 写什么" /></div>
    <div class="pw-inline">
      <button class="btn btn-ghost btn-small" type="button" data-res-edit="${esc(selected.id)}">打开资源</button>
      <button class="btn btn-ghost btn-small" type="button" data-exclude-part="${esc(selected.id)}" title="${selectedExcluded ? '重新装回这个资源' : '不装这个资源，但保留在包里'}">${selectedExcluded ? '取消排除' : '排除'}</button>
      <button class="btn btn-ghost btn-small" type="button" data-res-remove="${esc(selected.id)}" title="从包里删掉这一条，文件仍留在磁盘">从包中移除</button>
    </div>
    ${selected.kind === 'mcp' ? `<div class="pw-field"><label for="tune-input">MCP 参数（JSON）</label><textarea id="tune-input" class="pw-textarea" data-tune-input="${esc(selected.id)}" spellcheck="false" placeholder='{ "args": ["--fix"] }'>${esc(selectedTune ? JSON.stringify(selectedTune.config, null, 2) : '')}</textarea><div class="pw-inline"><button class="btn btn-ghost btn-small" type="button" data-tune-save="${esc(selected.id)}">保存调参</button>${selectedTune ? `<button class="btn btn-ghost btn-small" type="button" data-tune-remove="${esc(selected.id)}">清除</button>` : ''}</div></div>` : ''}
    <div class="pw-field"><label>补丁</label>${selectedPatches.length ? `<div class="pw-mini-list">${selectedPatches.map((p) => `<button type="button" class="pw-mini" data-open-patch="${esc(p.part)}" data-open-patch-file="${esc(p.file || '')}">${esc(p.file || '正文')}${p.at ? ` · ${esc(p.at)}` : ''}</button>`).join('')}</div>` : '<span class="pw-muted">没有补丁</span>'}</div>
  </div>` : '<div class="pw-inspector"><div class="pw-muted">选中一个资源</div></div>';

  const exclusions = (S.adjust.exclude || []).map((item) => `<div class="pw-adjust-line"><span>排除</span><code>${esc(item.part)}</code><span class="pw-muted">${esc(item.reason || '')}</span></div>`).join('');
  const tunes = (S.adjust.tune || []).map((item) => `<div class="pw-adjust-line"><span>调参</span><code>${esc(item.part)}</code><span class="pw-muted">${esc(Object.keys(item.config || {}).join('、'))}</span></div>`).join('');
  const patches = (S.adjust.patch || []).map((item) => `<div class="pw-adjust-line"><button type="button" class="pw-link" data-open-patch="${esc(item.part)}" data-open-patch-file="${esc(item.file || '')}">补丁</button><code>${esc(item.part)}</code><span class="pw-muted">${esc([item.file, item.at].filter(Boolean).join(' · '))}</span></div>`).join('');
  const hasAdjust = Boolean((S.adjust.exclude || []).length || (S.adjust.tune || []).length || (S.adjust.patch || []).length);
  const adjustLines = `${exclusions}${tunes}${patches}`;

  return `<div class="pw">
    <header class="pw-head">
      <div class="pw-head-main">
        <h1 data-edit-title tabindex="0" role="button">${esc(S.pack.title || S.pack.name)}</h1>
        <p class="pw-about" data-edit-about tabindex="0" role="button">${esc(S.pack.about || '还没有一句话说明')}</p>
        <div class="pw-meta"><span class="pw-name">${esc(S.pack.name)}</span><button class="ver-chip" type="button" data-versions>v${esc(S.pack.version)}</button><span class="pw-state">${esc(state)}</span></div>
      </div>
      <div class="pw-head-actions">
        <button class="btn btn-primary btn-small" type="button" data-simple-build>构建</button>
        <button class="btn btn-ghost btn-small" type="button" data-simple-check>检查</button>
        <button class="btn btn-ghost btn-small" type="button" data-publish>发布</button>
      </div>
    </header>
    ${S.runway ? `<div class="pw-result"><strong>${esc(S.runway.title)}</strong>${S.runway.lines.map((line) => `<div>${esc(line)}</div>`).join('')}</div>` : ''}
    ${S.issues.length ? `<div class="pw-result is-error">${S.issues.map((issue) => `<div>${esc(issue.message || issue.code)}</div>`).join('')}<button class="pw-link" type="button" data-open-manifest>打开 pack.yaml</button></div>` : ''}
    <div class="pw-grid">
      <main class="pw-main">
        <section class="pw-panel">
          <div class="pw-panel-head"><h2>资源</h2><span class="pw-muted">${S.parts.length} 个</span><button class="btn btn-ghost btn-small" type="button" data-add-drawer>添加资源</button></div>
          <div class="pw-legend">排除：不装，但留在包里 · 移除：从 pack.yaml 删掉，文件仍在磁盘</div>
          ${rows ? `<div class="pw-resources">${rows}</div>` : '<div class="pw-empty">还没有资源。<button class="pw-link" type="button" data-add-drawer>添加第一个</button></div>'}
        </section>
        ${hasAdjust ? `<section class="pw-panel">
          <div class="pw-panel-head"><h2>调整</h2><span class="pw-muted">排除 ${(S.adjust.exclude || []).length} · 调参 ${(S.adjust.tune || []).length} · 补丁 ${(S.adjust.patch || []).length}</span></div>
          <div class="pw-adjust">${adjustLines}</div>
        </section>` : ''}
      </main>
      <aside class="pw-side">${inspector}</aside>
    </div>
    <section class="pw-panel pw-notes">
      <div class="pw-panel-head"><h2>作者备注</h2><span class="pw-muted">只给自己看，不进包，agent 看不到</span><button class="btn btn-ghost btn-small" type="button" data-save-notes>保存备注</button></div>
      <textarea id="author-notes" class="pw-textarea pw-notes-text" data-author-notes spellcheck="false" placeholder="写给自己：为什么选它、踩过什么坑、下次注意什么">${esc(S.authorNotes || '')}</textarea>
    </section>
    <section class="pw-panel pw-agent">
      <div class="pw-panel-head"><h2>Agent 视角</h2><span class="pw-muted">装完后 AGENTS.md 里的内容</span></div>
      <pre class="pw-agent-pre">${esc(S.preview.content || '还没有可预览的说明块。')}</pre>
    </section>
    ${S.addDrawer ? addResourceDrawer() : ''}
  </div>`;
}

function renderCanvas() {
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

async function loadStatus() {
  const el = document.querySelector('#status-body');
  if (!el) return;
  const [check, versions] = await Promise.all([
    api('/api/check', { method: 'POST', body: '{}' }),
    api('/api/versions'),
  ]);
  const issues = (check.data && check.data.issues) || [];
  const hosts = (check.data && check.data.hosts) || [];
  const registry = (versions.data && versions.data.registry) || [];
  const rows = [
    { label: '内容检查', value: check.data && check.data.ok ? '通过' : `${issues.length} 个问题`, ok: !!(check.data && check.data.ok) },
    { label: '构建', value: S.built ? (S.dirty ? '有改动未构建' : `v${S.built.version}`) : '未构建', ok: !!S.built && !S.dirty },
    { label: '发布', value: registry.includes(S.pack.version) ? `v${S.pack.version} 已发布` : '还没发布', ok: registry.includes(S.pack.version) },
  ];
  const hostRow = (h) => {
    const targets = [['项目', h.project], ['独立环境', h.home]];
    return `<div class="host-row"><span class="host">${esc(h.host)}</span>${targets.map(([label, r]) => {
      const status = r ? r.status : '未验证';
      const cls = status === '可安装' ? 'ok' : (status === '不可' || status === '不完整') ? 'bad' : 'warn';
      return `<span class="host-target ${cls}" title="${esc(r && r.why ? r.why : '')}">${esc(label)} · ${esc(status)}</span>`;
    }).join('')}</div>`;
  };
  el.innerHTML = `${rows.map((r) => `<div class="status-row"><span class="dot ${r.ok ? 'ok' : 'warn'}"></span><span class="what">${esc(r.label)}</span><span class="val">${esc(r.value)}</span></div>`).join('')}
    ${hosts.length ? `<div class="host-title">宿主</div>${hosts.map(hostRow).join('')}` : ''}
    ${issues.length ? `<div class="attr-hint">${issues.slice(0, 3).map((i) => esc(i.message)).join(' · ')}</div>` : ''}`;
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
    <aside class="editor-drawer" role="dialog" aria-label="${esc(part.id)}">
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
        ${files.length > 1 ? `<nav class="drawer-files">${resourceFileTree(files, active, new Set(patches.map((item) => item.file || '')))}${patches.length ? `<div class="drawer-patches"><div class="drawer-dir">补丁</div>${patches.map((item) => `<button type="button" class="drawer-patch" data-part-file="${esc(item.file || active)}"><code>${esc(item.file || '正文')}</code>${item.at ? `<span>${esc(item.at)}</span>` : ''}</button>`).join('')}</div>` : ''}</nav>` : ''}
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
  } else if (S.page === 'home' || (S.page === 'library' && S.fromHome)) {
    main.innerHTML = '<strong id="pack-title">Pack Studio</strong>';
  } else {
    const state = S.dirty ? '有改动未构建' : (S.built ? '已构建' : '未构建');
    main.innerHTML = `<strong id="pack-title">${esc(S.pack.title || S.pack.name)}</strong>
      <button class="ver-chip" type="button" data-versions title="版本记录">v${esc(S.pack.version)} ⌄</button>
      <span class="meta">${esc(S.pack.name)} · ${esc(S.pack.visibility)} · ${state}</span>`;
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
  if (!S.pack) return;
  hideTip();
  document.body.classList.toggle('editing-mode', !!S.open);
  document.body.classList.toggle('home-mode', (S.page === 'home' || ((S.page === 'library' || S.page === 'resource') && S.fromHome)) && !S.open);
  document.body.classList.toggle('resource-mode', S.page === 'resource' && !S.open);
  document.body.classList.toggle('pack-mode', S.page === 'edit' && (!S.open || S.open.type === 'part'));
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
  if (!data.ok) { toast('读不到包', true); return; }
  S.pack = data.pack;
  S.nodes = data.nodes || [];
  S.remotes = data.remotes || [];
  S.parts = data.parts || [];
  if (!S.selectedPart || !S.parts.some((p) => p.id === S.selectedPart)) S.selectedPart = S.parts[0]?.id || '';
  S.edits = data.edits || [];
  S.adjust = data.adjust || {};
  S.built = data.built;
  S.dirty = !!data.dirty;
  S.preview = data.preview || { content: '', files: [] };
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
    try {
      const savedDraft = localStorage.getItem(draftKey());
      if (savedDraft !== null) { S.draft = savedDraft; toast('已恢复未保存的草稿'); }
    } catch { /* 忽略 */ }
    const next = S.draft !== null ? S.draft : frontmatter(text).body;
    S.suppressChange = true;
    cm.setValue(next);
    S.suppressChange = false;
    cm.scrollToTop();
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
  try {
    const savedDraft = localStorage.getItem(draftKey());
    if (savedDraft !== null) { S.draft = savedDraft; toast('已恢复未保存的草稿'); }
  } catch { /* 忽略 */ }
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
  S.lastEdited = last;
  S.lastEditedAt = Date.now();
  render();
  requestAnimationFrame(() => {
    const row = [...document.querySelectorAll('[data-part]')].find((el) => el.dataset.part === last);
    row?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
  setTimeout(() => { S.lastEdited = ''; render(); }, 4200);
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
    try { localStorage.setItem(draftKey(), body); } catch { /* 私密模式就不存 */ }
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
    try { localStorage.setItem(draftKey(), body); } catch { /* 私密模式就不存 */ }
    if (savedEl) { savedEl.textContent = '保存失败'; savedEl.classList.add('failed'); }
    toast(message, true);
    render();
    return false;
  }
  const current = S.open ? (S.open.type === 'part' ? `part:${S.open.id}` : `plain:${S.open.path}`) : '';
  if (current !== target) return true; // 已经切到别的文件，不把旧内容写进新状态
  S.text = full;
  if (S.draft === body) S.draft = null;
  try { localStorage.removeItem(draftKey()); } catch { /* 忽略 */ }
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
  if (S.open.type === 'part') { S.lastEdited = S.open.id; S.lastEditedAt = Date.now(); }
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
  const rect = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { right: window.innerWidth - 24, top: 64 };
  const width = 300;
  let left = Math.min(rect.right - width, window.innerWidth - width - 16);
  left = Math.max(264, left);
  let top = rect.bottom + 8;
  if (top + 220 > window.innerHeight) top = Math.max(64, rect.top - 220);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.visibility = '';
}
function openPopover(html, anchor) { $('#popover').innerHTML = html; placePopover(anchor); }
function metaPopover(kind, anchor) {
  const isTitle = kind === 'title';
  const value = isTitle ? S.pack.title || '' : S.pack.about || '';
  openPopover(`<h3>${isTitle ? '包名' : '一句话说明'}</h3>
    <div class="field"><span>${isTitle ? '别人怎么称呼这个包' : '这个包替使用者做完了什么'}</span>
${isTitle ? `<input class="input" id="meta-value" value="${esc(value)}" />` : `<textarea class="input" id="meta-value" rows="4">${esc(value)}</textarea>`}
    </div>
    <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-meta-go="${kind}">保存</button></div>`, anchor);
  setTimeout(() => $('#meta-value')?.focus(), 30);
}
async function shipPopover(anchor) {
  let published = [];
  try {
    const { data } = await api('/api/versions');
    published = data.registry || [];
  } catch { published = []; }
  const current = S.pack.version;
  const suggested = published.includes(current) ? current.replace(/(\d+)$/, (m) => String(Number(m) + 1)) : current;
  const hint = suggested !== current ? `<div class="attr-hint">v${esc(current)} 已经发布过，这里先填 v${esc(suggested)}。</div>` : '';
  openPopover(`<h3>发布 ${esc(S.pack.title || S.pack.name)}</h3>
    <div class="field"><span>版本</span><input class="input" id="ship-version" value="${esc(suggested)}" />${hint}</div>
    <div class="field"><span>可见性</span><select class="input" id="ship-visibility">
      ${['public', 'unlisted', 'internal', 'private'].map((v) => `<option value="${v}" ${S.pack.visibility === v ? 'selected' : ''}>${v}</option>`).join('')}
    </select></div>
    <details class="ship-more"><summary>发布信息（可选）</summary>
      <div class="field"><span>许可证</span><input class="input" id="ship-license" value="${esc(S.pack.license ?? '')}" /></div>
      <div class="field"><span>主页</span><input class="input" id="ship-homepage" value="${esc(S.pack.homepage ?? '')}" /></div>
      <div class="field"><span>关键词（逗号）</span><input class="input" id="ship-keywords" value="${esc((S.pack.keywords || []).join(', '))}" /></div>
    </details>
    <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-ship-go>发布 v${esc(suggested)}</button></div>`, anchor);
}
function newFilePopover(kind, anchor) {
  openPopover(`<h3>${kind === 'dir' ? '新建目录' : '新建文件'}</h3>
    <div class="field"><span>路径（相对包目录）</span><input class="input" id="new-path" value="${kind === 'dir' ? 'resources/skills/' : 'resources/notes.md'}" /></div>
    <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-new-go data-kind="${kind}">创建</button></div>`, anchor);
  setTimeout(() => $('#new-path')?.focus(), 30);
}

function importPopover(kind, anchor) {
  S.importKind = kind || '';
  const groups = [['skill', '技能'], ['doc', '资料'], ['command', '命令'], ['config', '配置']];
  const libHtml = groups.map(([k, label]) => {
    const list = (S.library || []).filter((i) => i.kind === k && (!kind || k === kind));
    if (!list.length) return '';
    return `<div class="lib-group"><div class="lib-head">${label}</div>
      ${list.map((i) => {
        const inPack = S.parts.some((p) => p.id === i.id && p.kind === i.kind);
        return `<button type="button" class="lib-item ${inPack ? 'in-pack' : ''}" data-lib-add="${esc(i.id)}" data-lib-kind="${esc(i.kind)}" ${inPack ? 'data-in-pack="1"' : ''}>
          <span class="lib-name">${esc(i.id)}</span><span class="lib-act">${inPack ? '已在包内' : '加入'}</span>
        </button>`;
      }).join('')}</div>`;
  }).join('');
  openPopover(`<h3>导入${kind ? ROLE[kind] || kind : '资源'}</h3>
    ${libHtml ? `<div class="lib-list">${libHtml}</div><div class="lib-sep">或从本机路径</div>` : '<div class="attr-hint">资源库是空的；直接填本机路径。</div>'}
    <div class="field"><span>本机路径</span><input class="input" id="import-path" placeholder="C:\\… 或 resources/…" /></div>
    <div id="import-preview" class="import-preview"></div>
    <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-ghost" type="button" data-import-check>识别</button><button class="btn btn-primary" type="button" data-import-go disabled>导入</button></div>`, anchor);
  setTimeout(() => $('#import-path')?.focus(), 30);
}

/* ---------- 事件 ---------- */
document.addEventListener('click', async (event) => {
  if (!event.target.closest('#popover')) closePopover();
  if (event.target.closest('[data-home]')) { if (S.open) await leaveEditor(); if (location.hash === '#/' || !location.hash) { S.page = 'home'; S.fromHome = false; render(); } else location.hash = '#/'; return; }
  if (event.target.closest('[data-home-library]')) { if (S.open) await leaveEditor(); if (location.hash === '#/library') { S.page = 'library'; S.fromHome = true; render(); } else location.hash = '#/library'; return; }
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
  const removeNeed = event.target.closest('[data-remove-need]');
  if (removeNeed) {
    const part = partOf(S.open.id);
    const needs = (part.needs || []).filter((id) => id !== removeNeed.dataset.removeNeed);
    const { data } = await api('/api/needs', { method: 'POST', body: JSON.stringify({ part: part.id, needs }) });
    await refresh(data.ok ? '已断开' : '断开失败');
    return;
  }
  if (event.target.closest('[data-add-need]')) {
    const pick = $('#need-pick');
    if (!pick || !pick.value) return;
    const part = partOf(S.open.id);
    const needs = [...(part.needs || []), pick.value];
    const { data } = await api('/api/needs', { method: 'POST', body: JSON.stringify({ part: part.id, needs }) });
    await refresh(data.ok ? '已连接' : '连接失败');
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
    try { localStorage.removeItem(draftKey()); } catch { /* 忽略 */ }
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
    const version = ($('#ship-version').value || '').trim();
    const visibility = $('#ship-visibility').value;
    const license = ($('#ship-license').value || '').trim();
    const homepage = ($('#ship-homepage').value || '').trim();
    const keywords = ($('#ship-keywords').value || '').split(',').map((k) => k.trim()).filter(Boolean);
    const registry = 'tmp/workbench-registry';
    if (!version) return toast('版本不能空', true);
    const meta = await api('/api/meta', { method: 'POST', body: JSON.stringify({ version, visibility, license, homepage, keywords }) });
    if (!(meta.status === 200 && meta.data.ok)) { toast(meta.data.issues?.[0]?.message || '发布信息保存失败', true); return; }
    const built = await api('/api/build', { method: 'POST', body: '{}' });
    if (!(built.status === 200 && built.data.ok)) { toast(built.data.issues?.[0]?.message || '构建失败', true); return; }
    S.dirty = false;
    const { data } = await api('/api/ship', { method: 'POST', body: JSON.stringify({ registry }) });
    const install = data.index && data.index.install ? ` · ${data.index.install}` : '';
    const recordError = data.record && data.record.error ? ` · 版本记录失败：${data.record.error}` : '';
    if (data.ok) closePopover();
    await refresh(data.ok ? `已发布 v${version}${install}${recordError}` : (data.issues?.[0]?.message || '发布失败'));
       return;
  }
  if (event.target.closest('[data-new-file]')) { newFilePopover('file', event.target.closest('[data-new-file]')); return; }
  if (event.target.closest('[data-new-dir]')) { newFilePopover('dir', event.target.closest('[data-new-dir]')); return; }
  if (event.target.closest('[data-packs]')) { await openPacksSheet(); return; }
  if (event.target.closest('[data-metrics]')) { openMetricsSheet(); return; }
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
  if (event.target.closest('[data-pack-create]')) {
    const name = (document.querySelector('#pack-name').value || '').trim();
    const title = (document.querySelector('#pack-title').value || '').trim();
    const about = (document.querySelector('#pack-about').value || '').trim();
    if (!name) return toast('先填包名', true);
    const { data } = await api('/api/packs/create', { method: 'POST', body: JSON.stringify({ name, title, about }) });
    if (!data.ok) { toast(data.issues?.[0]?.message || '创建失败', true); return; }
    track('pack_open', { dir: data.current });
    closeImport();
    S.open = null;
    S.page = 'edit';
    S.fromHome = false;
    await refresh('已创建');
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
    document.querySelector('#sheet-panel').innerHTML = `<div class="packs-view">
      <div class="packs-head"><h2>添加资源</h2><button class="icon-btn" type="button" data-import-close aria-label="关闭">×</button></div>
      <div class="field"><span>来源（一行一个）</span><textarea class="input" id="lib-add-path" rows="4" placeholder="C:\\…\\my-skill&#10;npm:left-pad@1.3.0&#10;github:owner/repo"></textarea></div>
      <div class="attr-hint">本机文件夹 / 文件、npm:包名@版本、github:owner/repo、https 仓库地址。也可以把 GitHub 链接直接拖到资源库页。</div>
      <div class="row"><button class="btn btn-primary" type="button" data-lib-add-go>添加</button></div>
    </div>`;
    setTimeout(() => document.querySelector('#lib-add-path')?.focus(), 30);
    return;
  }
  if (event.target.closest('[data-lib-add-go]')) {
    const raw = (document.querySelector('#lib-add-path').value || '').trim();
    if (!raw) return toast('先填来源', true);
    const sources = raw.split('\n').map((s) => s.trim()).filter(Boolean);
    const added = [];
    const failed = [];
    for (const source of sources) {
      const { data } = await api('/api/library/add', { method: 'POST', body: JSON.stringify({ source }) });
      if (data.ok) added.push({ kind: data.item.kind, id: data.item.id });
      else failed.push(`${source}：${data.issues?.[0]?.message || '失败'}`);
    }
    closeImport();
    await refresh(added.length ? `已加入 ${added.map((a) => a.id).join('、')}` : '没有加入任何资源');
    if (failed.length) toast(failed.slice(0, 2).join('；'), true);
    if (added.length === 1) await openLibraryItem(added[0].kind, added[0].id);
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
  if (event.target.closest('[data-save-notes]')) {
    const text = document.querySelector('#author-notes')?.value ?? '';
    const { data } = await api('/api/author-notes', { method: 'POST', body: JSON.stringify({ text }) });
    S.authorNotes = text;
    toast(data.ok ? '作者备注已保存' : '保存失败');
    return;
  }
  const selectRow = event.target.closest('[data-select-part]');
  if (selectRow && !event.target.closest('button')) { S.selectedPart = selectRow.dataset.selectPart; renderCanvas(); return; }
  const resEdit = event.target.closest('[data-res-edit]');
  if (resEdit) { await openPart(resEdit.dataset.resEdit); return; }
  const resRemove = event.target.closest('[data-res-remove]');
  if (resRemove) {
    const id = resRemove.dataset.resRemove;
    openPopover(`<h3>从包中移除 ${esc(id)}？</h3><div class="attr-hint">从包里删掉这一条，pack.yaml 里不再有它；文件留在磁盘上。只是不想装的话，用「排除」。</div><div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-insp-remove-go="${esc(id)}">移除</button></div>`, resRemove);
    return;
  }
  if (event.target.closest('[data-simple-build]')) { await runWay('build'); return; }
  if (event.target.closest('[data-simple-check]')) { await runWay('check'); return; }
  const nodeMore = event.target.closest('[data-node-more]');
  if (nodeMore) {
    const id = nodeMore.dataset.nodeMore;
    openPopover(`<div class="node-menu"><button type="button" data-node-open="${esc(id)}">打开编辑</button><button class="danger" type="button" data-node-ask-remove="${esc(id)}">从包中移除</button></div>`, nodeMore);
    return;
  }
  const nodeOpen = event.target.closest('[data-node-open]');
  if (nodeOpen) { await openPart(nodeOpen.dataset.nodeOpen); return; }
  const nodeAsk = event.target.closest('[data-node-ask-remove]');
  if (nodeAsk) {
    const id = nodeAsk.dataset.nodeAskRemove;
    openPopover(`<h3>从包中移除 ${esc(id)}？</h3><div class="attr-hint">从包里删掉这一条，pack.yaml 里不再有它；文件留在磁盘上。只是不想装的话，用「排除」。</div><div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-insp-remove-go="${esc(id)}">移除</button></div>`, nodeAsk);
    return;
  }
  const nodeEl = event.target.closest('[data-node-part]');
  if (nodeEl) { S.selectedPart = nodeEl.dataset.nodePart; render(); return; }
  if (event.target.closest('[data-insp-close]')) { S.selectedPart = ''; render(); return; }
  const needRemove = event.target.closest('[data-need-remove]');
  if (needRemove && S.selectedPart) {
    const part = partOf(S.selectedPart);
    const needs = (part?.needs || []).filter((n) => n !== needRemove.dataset.needRemove);
    const { data } = await api('/api/needs', { method: 'POST', body: JSON.stringify({ part: S.selectedPart, needs, mode: 'set' }) });
    await refresh(data.ok ? '已断开' : (data.issues?.[0]?.message || '断开失败'));
    render();
    return;
  }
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
  if (event.target.closest('[data-runway-toggle]')) { S.runwayOpen = !S.runwayOpen; render(); return; }
  const runBtn = event.target.closest('[data-run]');
  if (runBtn) { await runWay(runBtn.dataset.run); return; }
  const packViewBtn = event.target.closest('[data-pack-view]');
  if (packViewBtn) { S.packView = packViewBtn.dataset.packView; render(); return; }
  if (event.target.closest('[data-add-drawer]')) { S.addDrawer = !S.addDrawer; render(); return; }
  if (event.target.closest('[data-drawer-close]')) { S.addDrawer = false; render(); return; }
  if (event.target.closest('[data-import-open]')) { S.addDrawer = false; render(); openImport(); return; }
  const drawerImport = event.target.closest('[data-drawer-import]');
  if (drawerImport) {
    const source = (document.querySelector('#drawer-source')?.value || '').trim();
    if (!source) { toast('先填本机路径，或 npm:/github: 来源', true); return; }
    drawerImport.disabled = true;
    drawerImport.textContent = '导入中…';
    const fail = (data) => {
      drawerImport.disabled = false;
      drawerImport.textContent = '导入';
      toast(data?.issues?.[0]?.message || '导入失败', true);
    };
    const remote = normalizeSource(source);
    let applied = '';
    if (remote) {
      const added = await api('/api/library/add', { method: 'POST', body: JSON.stringify({ source }) });
      if (!added.data.ok) return fail(added.data);
      const item = added.data.item;
      const imported = await api('/api/library/import', { method: 'POST', body: JSON.stringify({ kind: item.kind, id: item.id }) });
      if (!imported.data.ok) return fail(imported.data);
      applied = imported.data.applied?.[0] || item.id;
    } else {
      const imported = await api('/api/import', { method: 'POST', body: JSON.stringify({ paths: [source] }) });
      if (!imported.data.ok) return fail(imported.data);
      applied = imported.data.results?.[0]?.applied?.[0] || '';
    }
    S.addDrawer = false;
    await refresh(applied ? `已导入 ${applied}` : '已导入');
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
  if (event.target.closest('[data-import-check]')) {
    const path = ($('#import-path').value || '').trim();
    if (!path) return toast('先填本机路径');
    const { data } = await api('/api/inspect', { method: 'POST', body: JSON.stringify({ paths: [path] }) });
    const hit = data.results && data.results[0];
    if (!hit) return toast('识别失败', true);
    const kindLabel = ROLE[hit.kind] || hit.kind;
    const issues = (hit.issues || []).filter((i) => i.severity === 'error');
    const bad = issues.length > 0 || (S.importKind && hit.kind !== S.importKind) || hit.conflict;
    $('#import-preview').innerHTML = `<div class="hit ${bad ? 'bad' : ''}">
<div>${esc(kindLabel)} · ${esc(hit.id || '?')}</div>
<div class="mono">${esc(hit.from || '')}</div>
${hit.conflict ? '<div>落点已存在：会替换或失败</div>' : ''}
${S.importKind && hit.kind !== S.importKind ? `<div>这是 ${esc(hit.kind)}，不是 ${esc(S.importKind)}</div>` : ''}
${issues.map((i) => `<div>${esc(i.message)}</div>`).join('')}
    </div>`;
    S.importPath = path;
    const go = document.querySelector('[data-import-go]');
    if (go) go.disabled = bad;
    return;
  }
  if (event.target.closest('[data-import-go]')) {
    if (!S.importPath) return;
    const { data } = await api('/api/import', { method: 'POST', body: JSON.stringify({ paths: [S.importPath] }) });
    const first = data.results && data.results[0];
    closeImport();
    await refresh(data.ok ? `已导入 ${first.applied.join('、')}` : (first?.issues?.[0]?.message || '导入失败'));
    const id = first && first.applied && first.applied[0];
    if (data.ok && id) {
      const part = partOf(id);
      S.page = 'library';
      S.fromHome = false;
      S.highlightLib = part ? `${part.kind}:${id}` : '';
      render();
      setTimeout(() => { S.highlightLib = ''; render(); }, 4200);
    }
    return;
  }
  const remoteRow = event.target.closest('[data-remote]');
  if (remoteRow) { await openPart(remoteRow.dataset.remote); return; }
  if (event.target.closest('[data-popover-close]')) { closePopover(); return; }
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
document.addEventListener('dragover', (event) => {
  const drop = event.target.closest('[data-drop]');
  if (!drop) return;
  event.preventDefault();
  drop.classList.add('drop-over');
});
document.addEventListener('dragleave', (event) => {
  const drop = event.target.closest('[data-drop]');
  if (drop && !drop.contains(event.relatedTarget)) drop.classList.remove('drop-over');
});
document.addEventListener('drop', async (event) => {
  const drop = event.target.closest('[data-drop]');
  if (!drop) return;
  event.preventDefault();
  drop.classList.remove('drop-over');
  let payload = null;
  try { payload = JSON.parse(event.dataTransfer.getData('text/plain')); } catch { payload = null; }
  if (!payload || !payload.kind || !payload.id) return;
  const { data } = await api('/api/library/import', { method: 'POST', body: JSON.stringify(payload) });
  const applied = data.applied && data.applied[0];
  await refresh(data.ok ? `已加入 ${applied || payload.id}` : (data.issues?.[0]?.message || '加入失败'));
});
document.addEventListener('dblclick', async (event) => {
  const row = event.target.closest('[data-select-part]');
  if (row) { await openPart(row.dataset.selectPart); return; }
  const item = event.target.closest('[data-lib-kind]');
  if (!item) return;
  if (item.dataset.inPack) { await openPart(item.dataset.libId); return; }
  const { data } = await api('/api/library/import', { method: 'POST', body: JSON.stringify({ kind: item.dataset.libKind, id: item.dataset.libId }) });
  const applied = data.applied && data.applied[0];
  await refresh(data.ok ? `已加入 ${applied || item.dataset.libId}` : (data.issues?.[0]?.message || '加入失败'));
  if (data.ok && applied) await openPart(applied);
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
  const lib = event.target.closest('[data-lib-kind]');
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

document.addEventListener('input', (event) => {
  if (event.target.id === 'drawer-search') { S.drawerQuery = event.target.value; render(); document.querySelector('#drawer-search')?.focus(); return; }
  if (event.target.id === 'tree-filter') { S.filter = event.target.value; renderTree(); }
  if (event.target.id === 'import-search') {
    S.importQuery = event.target.value;
    renderCanvas();
    const el = document.querySelector('#import-search');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }
});

document.addEventListener('change', async (event) => {
  const target = event.target;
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
  const needAdd = target.closest('[data-need-add]');
  if (needAdd && target.value && S.selectedPart) {
    const part = partOf(S.selectedPart);
    const needs = [...new Set([...(part?.needs || []), target.value])];
    const { data } = await api('/api/needs', { method: 'POST', body: JSON.stringify({ part: S.selectedPart, needs, mode: 'set' }) });
    await refresh(data.ok ? '已接上' : (data.issues?.[0]?.message || '接线失败'));
    render();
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
  if (target.id !== 'need-pick' || !target.value) return;
  const part = partOf(S.open.id);
  const needs = [...(part.needs || []), target.value];
  const { data } = await api('/api/needs', { method: 'POST', body: JSON.stringify({ part: part.id, needs }) });
  await refresh(data.ok ? '已连接' : '连接失败');
});

document.addEventListener('keydown', async (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    await saveOpen(true);
    return;
  }
  if (event.key === 'Escape') {
    if (S.sheetOpen) { closeImport(); return; }
    if (event.defaultPrevented || !event.target.isConnected) return; // 搜索面板已处理 / 节点已被摘掉
    if (document.querySelector('.cm-search')) return; // 搜索面板的 Esc 交给编辑器
    closePopover();
    if (S.relation) { S.relation = false;
  S.originOpen = false; render(); return; }
    if (S.open) { await leaveEditor(); return; }
  }
  if (event.key === 'Enter' && event.target.matches('[data-part],[data-plain],[data-pack-root]')) event.target.click();
});

/* ---------- URL 路由 ---------- */
function currentRoute() {
  if (S.page === 'home') return '#/';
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
function pushRoute() { syncHash('push'); }

async function applyRoute() {
  const segments = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map((s) => decodeURIComponent(s));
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

(async () => {
  await refresh();
  S.routeReady = true;
  if (location.hash && location.hash !== '#/') await applyRoute();
  else syncHash('replace');
})();
