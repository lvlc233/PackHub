/* PackHub 工作台 · 客户端
 * 一个包是主角：画布上放「这个包」，导航与检查器退到后面。
 * 只 fetch + 渲染；所有写盘与推导在服务端。
 */
'use strict';

const S = {
  pack: null,
  nodes: [],
  remotes: [],
  parts: [],
  edits: [],
  built: null,
  preview: { content: '', files: [] },
  issues: [],
  path: '',
  partId: '',
  text: '',
  draft: null,
  tab: 'edit',
  dirty: false,
  expanded: new Set(),
  filter: '',
  inspector: false,
  popover: null,
};

const $ = (sel) => document.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(message, error) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('error', !!error);
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 2600);
}

async function api(path, options) {
  const response = await fetch(path, {
    ...(options || {}),
    headers: { 'content-type': 'application/json', ...(options && options.headers ? options.headers : {}) },
  });
  let data = {};
  try { data = await response.json(); } catch { data = {}; }
  return { status: response.status, data };
}

const nodeOf = (path) => S.nodes.find((n) => n.path === path) || null;
const partOf = (id) => S.parts.find((p) => p.id === id) || null;
const isDirPart = (part) => part && (part.kind === 'skill' || part.kind === 'command');
const edited = (id) => S.edits.some((e) => e.part === id);

const ROLE = { skill: '技能', doc: '资料', config: '配置', command: '命令', plain: '文件', intent: '清单', dir: '目录' };

/* ---------- 树模型 ---------- */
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
function visible(node) {
  if (!S.filter) return true;
  const needle = S.filter.toLowerCase();
  if (node.path.toLowerCase().includes(needle)) return true;
  return node.children.some(visible);
}

function renderTree() {
  const roots = treeModel();
  const lines = [];
  const walk = (nodes, depth) => {
    for (const node of nodes) {
      if (!visible(node)) continue;
      const dir = node.type === 'dir';
      const open = S.expanded.has(node.path);
      const name = node.path.split('/').pop();
      const part = node.partId ? partOf(node.partId) : null;
      const dot = node.partId && edited(node.partId);
      lines.push(`<div class="tree-node ${dir ? 'dir' : ''} ${S.path === node.path ? 'selected' : ''}" data-path="${esc(node.path)}" tabindex="0" role="treeitem" aria-expanded="${dir ? open : ''}">
        <span class="twist ${open ? 'open' : ''}">${dir ? '›' : ''}</span>
        <span class="label">${esc(name)}</span>
        ${part && dir ? `<span class="role">${ROLE[part.kind] || part.kind}</span>` : ''}
        ${dot ? '<span class="dirty-dot" title="有叠加修改"></span>' : ''}
      </div>`);
      if (dir && open) walk(node.children, depth + 1);
    }
  };
  walk(roots, 0);
  $('#tree').innerHTML = lines.join('') || '<div class="empty" style="padding: var(--s4) 0">没有匹配的文件。</div>';
}

function renderRemotes() {
  $('#remotes').innerHTML = S.remotes.map((r) => `<div class="remote">
    <span class="mono">${esc(r.id)}</span>
    <span class="muted">${esc(r.kind)}</span>
    <button class="icon-btn" type="button" data-remote-delete="${esc(r.id)}" aria-label="移除 ${esc(r.id)}">×</button>
  </div>`).join('');
}

/* ---------- 画布 ---------- */
function packPage() {
  const p = S.pack;
  const parts = S.parts;
  const tagline = p.about || '还没有一句话说明。点这里写一句，让人知道这个包能替他做完什么。';
  return `<div class="packpage">
    <div class="pack-hero">
      <h2 data-edit-title tabindex="0" role="button" title="改包名">${esc(p.title || p.name)}</h2>
      <p class="tagline" data-edit-about tabindex="0" role="button" title="改一句话说明">${esc(tagline)}</p>
      <div class="meta-line">
        <span class="chip">${esc(p.visibility)}</span>
        <span class="chip">v${esc(p.version)}</span>
        <span class="chip ${S.built ? 'accent' : ''}">${S.built ? `已构建 v${esc(S.built.version)}` : '未构建'}</span>
        <span class="chip">${parts.length} 个部件</span>
      </div>
    </div>
    <section class="section">
      <h3>包含</h3>
      <div class="capabilities">
        ${parts.length ? parts.map((part) => `<div class="capability" data-open-part="${esc(part.id)}" role="button" tabindex="0">
          <span class="name">${esc(part.id)}</span>
          <span class="kind">${ROLE[part.kind] || part.kind}</span>
          <span class="tokens">${(part.provides || []).slice(0, 2).map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</span>
        </div>`).join('') : '<div class="empty">这个包还是空的。左边新建一个技能，或导入一个资源。</div>'}
      </div>
    </section>
    <section class="section">
      <h3>他人会看到</h3>
      ${p.about ? `<pre class="diff" style="background:var(--chrome);border-radius:var(--radius-sm);color:var(--ink-2)">${esc(S.preview.content || '（还没有可预览的内容）')}</pre>` : '<div class="empty">写好一句说明后，这里会是别人看到的样子。</div>'}
    </section>
  </div>`;
}

function fileView() {
  const node = nodeOf(S.path);
  const part = partOf(S.partId);
  const name = S.path.split('/').pop();
  const body = S.tab === 'diff' && !isIntent()
    ? `<div class="editor-wrap"><div class="diff">${diffLines(S.text, draftText()).map(([sign, line]) => `<div class="${sign === '+' ? 'add' : sign === '-' ? 'del' : ''}">${sign} ${esc(line)}</div>`).join('')}</div></div>`
    : `<div class="editor-wrap"><textarea class="editor" data-draft spellcheck="false" aria-label="文件内容">${esc(draftText())}</textarea></div>`;
  return `<div class="editor-head">
      <div class="canvas-tools" style="margin-left:auto">
        ${part ? '<div class="seg"><button type="button" data-tab="edit" class="' + (S.tab === 'edit' ? 'on' : '') + '">编辑</button><button type="button" data-tab="diff" class="' + (S.tab === 'diff' ? 'on' : '') + '">对比</button></div>' : ''}
        ${part ? '<button class="btn btn-ghost" type="button" data-inspector-open>检查</button>' : ''}
      </div>
    </div>
    ${body}
    <div class="canvas-foot">
      <button class="btn btn-primary" type="button" data-save>${S.path === 'pack.yaml' ? '保存清单' : part && part.mode === 'overlay' ? '保存叠加修改' : '保存文件'}</button>
      ${part && part.mode === 'overlay' ? '<button class="btn btn-ghost" type="button" data-undo>撤销叠加</button>' : ''}
      <span>${S.path === 'pack.yaml' ? '保存前会编译校验，失败不写盘' : part && part.mode === 'overlay' ? '原件不动，构建时叠加' : '直接写这个文件'}</span>
    </div>`;
}

const isIntent = () => S.path === 'pack.yaml';
const draftText = () => (S.draft === null ? S.text : S.draft);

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

function renderCanvas() {
  const head = $('#canvas-head');
  const body = $('#canvas-body');
  if (!S.path) {
    head.innerHTML = `<div class="crumbs">整理中的包</div>
      <div class="canvas-tools"><button class="btn btn-ghost" type="button" data-inspector-open ${S.parts.length ? '' : 'disabled'}>检查这个包</button></div>`;
    body.innerHTML = packPage();
    return;
  }
  const node = nodeOf(S.path);
  const part = partOf(S.partId);
  head.innerHTML = `<div><div class="crumbs"><span>${esc(S.pack.name)}</span><span class="muted">/</span><span class="mono">${esc(S.path)}</span></div>
      <h1>${esc(S.path.split('/').pop())}</h1>
      <div class="sub">${part ? `${ROLE[part.kind] || part.kind} · ${part.id}` : node ? ROLE[node.role] || node.role : ''}</div></div>`;
  body.innerHTML = fileView();
}

/* ---------- 检查器 ---------- */
function renderInspector() {
  const panel = $('#inspector');
  panel.classList.toggle('open', S.inspector);
  panel.setAttribute('aria-hidden', String(!S.inspector));
  if (!S.inspector) return;
  const part = partOf(S.partId);
  if (!part) {
    $('#inspector-body').innerHTML = '<div class="empty">这个文件还没有推导成部件。给它一个名字规则（如 SKILL.md），或从外部资源添加。</div>';
    return;
  }
  const others = S.parts.filter((p) => p.id !== part.id);
  $('#inspector-body').innerHTML = `
    <section>
      <h4>角色</h4>
      <div class="meta-line"><span class="chip accent">${ROLE[part.kind] || part.kind}</span><span class="mono">${esc(part.from)}</span></div>
    </section>
    <section>
      <h4>修改方式</h4>
      <div class="switch-row">
        <div><div>叠加修改</div><div class="muted" style="font-size:12px">${part.mode === 'overlay' ? '原件不动，构建时叠加' : '直接写这个文件'}</div></div>
        <button class="switch ${part.mode === 'overlay' ? 'on' : ''}" type="button" data-toggle-mode aria-label="切换修改方式" aria-pressed="${part.mode === 'overlay'}"></button>
      </div>
    </section>
    <section>
      <h4>提供</h4>
      <div class="tokens">${(part.provides || []).map((t) => `<span class="chip">${esc(t)}</span>`).join('') || '<span class="muted">—</span>'}</div>
    </section>
    <section>
      <h4>需要</h4>
      <div class="checklist">${others.map((p) => `<label class="check"><input type="checkbox" data-need="${esc(p.id)}" ${(part.needs || []).includes(p.id) ? 'checked' : ''}/> ${esc(p.id)} <span class="muted">${ROLE[p.kind] || p.kind}</span></label>`).join('') || '<span class="muted">没有别的部件</span>'}</div>
      <button class="btn btn-ghost btn-small" type="button" data-save-needs style="margin-top:var(--s2)">保存接线</button>
    </section>
    <section>
      <h4>来源</h4>
      <div class="mono">${esc(part.from)}</div>
    </section>`;
}

/* ---------- 状态栏 ---------- */
function renderStatus() {
  const text = S.dirty ? '有未构建改动' : S.built ? '已构建' : '就绪';
  $('#status-text').textContent = text;
  const pill = $('#build-state');
  pill.textContent = S.built ? `已构建 v${S.built.version}` : '未构建';
  pill.className = `state ${S.dirty ? 'dirty' : S.built ? 'ok' : ''}`;
  $('#status-detail').textContent = S.pack ? `${S.pack.name} · ${S.pack.version}${S.preview.planHash ? ` · ${S.preview.planHash.slice(0, 18)}` : ''}` : '';
}

function render() {
  if (!S.pack) return;
  $('#pack-title').textContent = S.pack.title || S.pack.name;
  $('#pack-meta').textContent = `${S.pack.name} · ${S.pack.visibility}`;
  renderTree();
  renderRemotes();
  renderCanvas();
  renderInspector();
  renderStatus();
}

/* ---------- 数据 ---------- */
async function refresh(notice) {
  const { data } = await api('/api/state');
  if (!data.ok) { toast('读不到包', true); return; }
  S.pack = data.pack;
  S.nodes = data.nodes || [];
  S.remotes = data.remotes || [];
  S.parts = data.parts || [];
  S.edits = data.edits || [];
  S.built = data.built;
  S.preview = data.preview || { content: '', files: [] };
  S.issues = data.issues || [];
  if (S.expanded.size === 0) {
    for (const node of S.nodes) if (node.type === 'dir') S.expanded.add(node.path);
  }
  if (S.path && !nodeOf(S.path)) S.path = '';
  const node = nodeOf(S.path);
  S.partId = node && node.partId ? node.partId : '';
  render();
  if (notice) toast(notice);
}

async function openFile(path) {
  const { status, data } = await api(`/api/file?path=${encodeURIComponent(path)}`);
  if (status !== 200 || !data.ok) { toast(data.issues?.[0]?.message || '打不开文件', true); return; }
  S.path = path;
  S.text = data.text;
  S.draft = null;
  S.tab = 'edit';
  const node = nodeOf(path);
  S.partId = node && node.partId ? node.partId : '';
  render();
}

/* ---------- 浮层 ---------- */
function closePopover() {
  S.popover = null;
  $('#popover').hidden = true;
  $('#popover').innerHTML = '';
}
function openPopover(html) {
  const el = $('#popover');
  el.innerHTML = html;
  el.hidden = false;
}
function shipPopover() {
  openPopover(`<h3>发布 ${esc(S.pack.title || S.pack.name)}</h3>
    <div class="field"><span>版本</span><div class="mono">${esc(S.pack.version)}</div></div>
    <div class="field"><span>registry 目录</span><input class="input" id="ship-registry" value="tmp/workbench-registry" /></div>
    <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-ship-go>发布</button></div>`);
  setTimeout(() => $('#ship-registry')?.focus(), 30);
}
function metaPopover(kind) {
  const isTitle = kind === 'title';
  const value = isTitle ? S.pack.title || '' : S.pack.about || '';
  openPopover(`<h3>${isTitle ? '包名' : '一句话说明'}</h3>
    <div class="field"><span>${isTitle ? '别人怎么称呼这个包' : '这个包替使用者做完了什么'}</span>
      ${isTitle
        ? `<input class="input" id="meta-value" value="${esc(value)}" />`
        : `<textarea class="input" id="meta-value" rows="4">${esc(value)}</textarea>`}
    </div>
    <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-meta-go="${kind}">保存</button></div>`);
  setTimeout(() => $('#meta-value')?.focus(), 30);
}
function newFilePopover(kind) {
  openPopover(`<h3>${kind === 'dir' ? '新建目录' : '新建文件'}</h3>
    <div class="field"><span>路径（相对包目录）</span><input class="input" id="new-path" value="${kind === 'dir' ? 'resources/skills/' : 'resources/notes.md'}" /></div>
    <div class="row"><button class="btn btn-ghost" type="button" data-popover-close>取消</button><button class="btn btn-primary" type="button" data-new-go data-kind="${kind}">创建</button></div>`);
  setTimeout(() => $('#new-path')?.focus(), 30);
}

/* ---------- 动作 ---------- */
async function saveFile() {
  if (!S.path) return;
  const text = draftText();
  let result;
  if (isIntent()) result = await api('/api/intent/write', { method: 'POST', body: JSON.stringify({ text }) });
  else if (S.partId && partOf(S.partId) && partOf(S.partId).mode === 'overlay') {
    const part = partOf(S.partId);
    const file = isDirPart(part) && S.path.startsWith(part.from.slice(2) + '/') ? S.path.slice(part.from.slice(2).length + 1) : undefined;
    result = await api('/api/edit', { method: 'POST', body: JSON.stringify({ part: S.partId, ...(file ? { file } : {}), with: text }) });
  } else result = await api('/api/fs/write', { method: 'POST', body: JSON.stringify({ path: S.path, text }) });
  const ok = result.status === 200 && result.data.ok;
  if (!ok) {
    toast(result.data.issues?.[0]?.message || '保存失败', true);
    return; // 保留草稿：失败不等于删除
  }
  S.draft = null;
  S.dirty = true;
  await refresh('已保存');
}

document.addEventListener('click', async (event) => {
  if (!event.target.closest('#popover') && !event.target.closest('[data-ship]') && !event.target.closest('[data-new-file]') && !event.target.closest('[data-new-dir]')) closePopover();

  const treeNode = event.target.closest('[data-path]');
  if (treeNode) {
    const path = treeNode.dataset.path;
    const node = nodeOf(path);
    if (node && node.type === 'dir') {
      if (S.expanded.has(path)) S.expanded.delete(path); else S.expanded.add(path);
      renderTree();
    } else {
      await openFile(path);
    }
    return;
  }
  const partLink = event.target.closest('[data-open-part]');
  if (partLink) {
    const part = partOf(partLink.dataset.openPart);
    if (part) {
      const node = S.nodes.find((n) => n.partId === part.id && n.type === 'file');
      if (node) await openFile(node.path);
      else { S.partId = part.id; S.inspector = true; render(); }
    }
    return;
  }
  if (event.target.closest('[data-tab]')) { S.tab = event.target.closest('[data-tab]').dataset.tab; render(); return; }
  if (event.target.closest('[data-save]')) { await saveFile(); return; }
  if (event.target.closest('[data-undo]')) {
    const { data } = await api('/api/undo', { method: 'POST', body: JSON.stringify({ part: S.partId }) });
    S.draft = null; S.dirty = true;
    await refresh(data.ok ? '已撤销叠加' : '撤销失败');
    return;
  }
  if (event.target.closest('[data-inspector-open]')) { S.inspector = true; render(); return; }
  if (event.target.closest('[data-inspector-close]')) { S.inspector = false; render(); return; }
  if (event.target.closest('[data-toggle-mode]')) {
    const part = partOf(S.partId);
    if (!part) return;
    const next = part.mode === 'overlay' ? 'direct' : 'overlay';
    await api('/api/provenance', { method: 'POST', body: JSON.stringify({ part: part.id, mode: next }) });
    await refresh(next === 'overlay' ? '改为叠加修改' : '改为直接修改');
    return;
  }
  if (event.target.closest('[data-save-needs]')) {
    const checked = [...document.querySelectorAll('[data-need]:checked')].map((el) => el.dataset.need);
    const { data } = await api('/api/needs', { method: 'POST', body: JSON.stringify({ part: S.partId, needs: checked }) });
    await refresh(data.ok ? '已保存接线' : '接线失败');
    return;
  }
  if (event.target.closest('[data-new-file]')) { newFilePopover('file'); return; }
  if (event.target.closest('[data-new-dir]')) { newFilePopover('dir'); return; }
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
    if (data.ok && kind === 'file') await openFile(path);
    return;
  }
  if (event.target.closest('[data-edit-title]')) { metaPopover('title'); return; }
  if (event.target.closest('[data-edit-about]')) { metaPopover('about'); return; }
  if (event.target.closest('[data-meta-go]')) {
    const kind = event.target.closest('[data-meta-go]').dataset.metaGo;
    const value = ($('#meta-value').value || '').trim();
    closePopover();
    const { data } = await api('/api/meta', { method: 'POST', body: JSON.stringify(kind === 'title' ? { title: value } : { about: value }) });
    await refresh(data.ok ? '已保存' : (data.issues?.[0]?.message || '保存失败'));
    return;
  }
  if (event.target.closest('[data-ship]')) { shipPopover(); return; }
  if (event.target.closest('[data-ship-go]')) {
    const registry = ($('#ship-registry').value || '').trim();
    if (!registry) return;
    closePopover();
    const { data } = await api('/api/ship', { method: 'POST', body: JSON.stringify({ registry }) });
    const install = data.index && data.index.install ? ` · ${data.index.install}` : '';
    await refresh(data.ok ? `已发布 v${S.pack.version}${install}` : (data.issues?.[0]?.message || '发布失败'));
    return;
  }
  if (event.target.closest('[data-build]')) {
    const { data } = await api('/api/build', { method: 'POST', body: '{}' });
    if (data.ok) S.dirty = false;
    await refresh(data.ok ? '构建完成' : (data.issues?.[0]?.message || '构建失败'));
    return;
  }
  const del = event.target.closest('[data-remote-delete]');
  if (del) {
    const { data } = await api('/api/remotes/delete', { method: 'POST', body: JSON.stringify({ id: del.dataset.remoteDelete }) });
    await refresh(data.ok ? '已移除外部资源' : '移除失败');
    return;
  }
});

document.addEventListener('input', (event) => {
  if (event.target.matches('[data-draft]')) S.draft = event.target.value;
  if (event.target.id === 'tree-filter') { S.filter = event.target.value; renderTree(); }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { closePopover(); if (S.inspector) { S.inspector = false; render(); } return; }
  if (event.key === 'Enter' && event.target.closest('[data-tree]')) {
    event.target.click();
  }
});

refresh();
