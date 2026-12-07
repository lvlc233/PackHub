/* PackHub 工作台 · 客户端（只 fetch + 渲染，不做引擎逻辑） */
'use strict';

const S = {
  pack: null, nodes: [], remotes: [], parts: [], edits: [], built: null,
  preview: { content: '', files: [], planHash: '' },
  path: '', partId: '', text: '', draft: null, mode: 'direct', tab: 'edit',
};

const $ = (sel) => document.querySelector(sel);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(message) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 2400);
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

function nodeOf(path) { return S.nodes.find((n) => n.path === path) || null; }
function partOf(id) { return S.parts.find((p) => p.id === id) || null; }
function isDirPart(part) { return part && (part.kind === 'skill' || part.kind === 'command'); }
function fileForPart(part) {
  if (!part || !isDirPart(part) || !S.path.startsWith(part.from.slice(2) + '/')) return undefined;
  return S.path.slice(part.from.slice(2).length + 1);
}
function originalText() { return S.text; }
function draftText() { return S.draft === null ? S.text : S.draft; }

function diffLines(before, after) {
  const a = String(before).replace(/\r\n/g, '\n').split('\n');
  const b = String(after).replace(/\r\n/g, '\n').split('\n');
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push([' ', a[i]]); i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(['-', a[i]]); i += 1; }
    else { out.push(['+', b[j]]); j += 1; }
  }
  while (i < n) { out.push(['-', a[i]]); i += 1; }
  while (j < m) { out.push(['+', b[j]]); j += 1; }
  return out;
}

const ROLE_LABEL = { skill: '技能', doc: '资料', config: '配置', command: '命令', plain: '文件', intent: '清单', dir: '目录' };

function renderTree() {
  const list = $('#tree');
  $('#tree-count').textContent = `${S.nodes.length} 项`;
  const rows = [...S.nodes].sort((a, b) => a.path.localeCompare(b.path));
  list.innerHTML = rows.map((node) => {
    const depth = node.path.split('/').length - 1;
    const isPart = !!node.partId;
    const edited = isPart && S.edits.some((e) => e.part === node.partId);
    return `<li class="tree-row ${node.type === 'dir' ? 'dir' : ''} ${S.path === node.path ? 'active' : ''}" data-file="${esc(node.path)}" style="padding-left:${8 + depth * 14}px" title="${esc(node.path)}">
      <span class="tree-name">${node.type === 'dir' ? '▸ ' : ''}${esc(node.path.split('/').pop())}</span>
      ${isPart ? `<span class="tag ${edited ? 'edited' : ''}">${ROLE_LABEL[node.role] || node.role}${edited ? ' · 已改' : ''}</span>` : (node.role !== 'plain' ? `<span class="tag">${ROLE_LABEL[node.role] || node.role}</span>` : '')}
    </li>`;
  }).join('') || '<li class="empty">还没有文件。</li>';
}

function renderRemotes() {
  $('#remotes').innerHTML = S.remotes.map((remote) => `<li class="remote-row"><span class="mono">${esc(remote.id)}</span><span class="muted">${esc(remote.kind)} · ${esc(remote.from)}</span><button class="btn btn-small" type="button" data-remote-delete="${esc(remote.id)}">删</button></li>`).join('') || '<li class="empty">没有外部资源。</li>';
}

function renderContent() {
  const head = $('#content-head');
  const tabs = $('#content-tabs');
  const body = $('#content-body');
  if (!S.path) {
    head.innerHTML = '<h2>内容</h2>';
    tabs.innerHTML = '';
    body.innerHTML = '<div class="empty">点左边一个文件开始；`pack.yaml` 也可以直接编辑。</div>';
    return;
  }
  const node = nodeOf(S.path);
  const part = partOf(S.partId);
  const role = node ? node.role : 'file';
  const isIntent = S.path === 'pack.yaml';
  head.innerHTML = `<h2 class="mono">${esc(S.path)} <span class="muted">${ROLE_LABEL[role] || role}</span></h2>
    <div class="head-actions">${part && !isIntent ? `<span class="seg"><button class="tab ${S.mode === 'direct' ? 'on' : ''}" type="button" data-mode="direct">直接改</button><button class="tab ${S.mode === 'overlay' ? 'on' : ''}" type="button" data-mode="overlay">叠加修改</button></span>` : ''}</div>`;
  tabs.innerHTML = isIntent ? '' : `<button class="tab ${S.tab === 'edit' ? 'on' : ''}" type="button" data-tab="edit">编辑</button><button class="tab ${S.tab === 'diff' ? 'on' : ''}" type="button" data-tab="diff">对比</button>`;
  if (S.tab === 'diff' && !isIntent) {
    body.innerHTML = `<pre class="pre">${diffLines(originalText(), draftText()).map(([sign, value]) => `<span class="diff-line ${sign === '+' ? 'add' : sign === '-' ? 'del' : ''}">${sign} ${esc(value)}</span>`).join('')}</pre>`;
  } else {
    body.innerHTML = `<textarea class="editor" data-draft spellcheck="false">${esc(draftText())}</textarea>`;
  }
  body.insertAdjacentHTML('beforeend', `<div class="content-actions">
    <button class="btn btn-primary" type="button" data-save>${isIntent ? '保存 pack.yaml' : S.mode === 'overlay' ? '保存叠加修改' : '保存文件'}</button>
    ${part && S.mode === 'overlay' ? `<button class="btn" type="button" data-undo>撤销叠加</button>` : ''}
    <span class="muted" style="align-self:center">${isIntent ? '保存前会先编译校验，失败不写盘' : S.mode === 'overlay' ? '原件不动，build 时叠加' : '直接写这个文件'}</span>
  </div>`);
}

function renderWiring() {
  const part = partOf(S.partId);
  const body = $('#wiring-body');
  if (!part) { body.innerHTML = '<div class="empty">选中一个部件文件看接线。</div>'; return; }
  const others = S.parts.filter((p) => p.id !== part.id);
  body.innerHTML = `
    <div class="wiring-section"><h3>提供</h3><div class="provides">${(part.provides || []).map((token) => `<span class="tag">${esc(token)}</span>`).join('') || '<span class="muted">—</span>'}</div></div>
    <div class="wiring-section"><h3>需要（本包部件）</h3><div class="checklist">${others.map((p) => `<label class="check"><input type="checkbox" data-need="${esc(p.id)}" ${(part.needs || []).includes(p.id) ? 'checked' : ''}/> ${esc(p.id)} <span class="muted">${esc(p.kind)}</span></label>`).join('') || '<span class="muted">没有别的部件</span>'}</div>
    <button class="btn" type="button" data-save-needs>保存接线</button>
    <p class="muted" style="margin:0;font-size:12px">needs 写部件 id；缺提供者 plan 会报。</p></div>`;
}

function renderPreview() {
  const body = $('#preview-body');
  $('#preview-hash').textContent = S.preview.planHash ? S.preview.planHash.slice(0, 22) : '';
  const pill = $('#status');
  pill.textContent = S.built ? `已构建 v${S.built.version}` : '未构建';
  pill.className = `pill ${S.built ? 'ok' : ''}`;
  const files = S.preview.files || [];
  body.innerHTML = `
    <div class="preview-text">${esc(S.preview.content || '（还没有预览：先建资源）')}</div>
    ${files.length ? `<details><summary>装出来的文件（${files.length}）</summary>${files.map((f) => `<div class="file-row"><span class="mono">${esc(f.path)}</span></div><pre class="preview-text">${esc(f.text)}</pre>`).join('')}</details>` : ''}
    ${(S.issues || []).length ? `<div class="issues">${S.issues.map((i) => `<span class="issue ${i.severity === 'warning' ? 'warn' : ''}">${esc(i.message)}</span>`).join('')}</div>` : ''}`;
}

function render() {
  renderTree();
  renderRemotes();
  renderContent();
  renderWiring();
  renderPreview();
}

async function refresh(notice) {
  const { data } = await api('/api/state');
  if (!data.ok) { toast('读不到包'); return; }
  S.pack = data.pack;
  S.nodes = data.nodes || [];
  S.remotes = data.remotes || [];
  S.parts = data.parts || [];
  S.edits = data.edits || [];
  S.built = data.built;
  S.preview = data.preview || { content: '', files: [] };
  S.issues = data.issues || [];
  $('#pack-title').textContent = data.pack.title || data.pack.name;
  $('#pack-id').textContent = `${data.pack.name}@${data.pack.version} · ${data.pack.visibility}`;
  const node = nodeOf(S.path);
  if (node) { S.partId = node.partId || ''; const part = partOf(S.partId); S.mode = part ? part.mode : 'direct'; }
  render();
  if (notice) toast(notice);
}

async function openFile(path) {
  const { status, data } = await api(`/api/file?path=${encodeURIComponent(path)}`);
  if (status !== 200 || !data.ok) { toast(data.issues?.[0]?.message || '打不开文件'); return; }
  S.path = path;
  S.text = data.text;
  S.draft = null;
  S.tab = 'edit';
  const node = nodeOf(path);
  S.partId = node && node.partId ? node.partId : '';
  const part = partOf(S.partId);
  S.mode = part ? part.mode : 'direct';
  render();
}

document.addEventListener('click', async (event) => {
  const fileRow = event.target.closest('[data-file]');
  if (fileRow) { await openFile(fileRow.dataset.file); return; }
  if (event.target.closest('[data-tab]')) { S.tab = event.target.closest('[data-tab]').dataset.tab; render(); return; }
  const modeBtn = event.target.closest('[data-mode]');
  if (modeBtn) {
    S.mode = modeBtn.dataset.mode;
    if (S.partId) {
      await api('/api/provenance', { method: 'POST', body: JSON.stringify({ part: S.partId, mode: S.mode }) });
    }
    render();
    return;
  }
  if (event.target.closest('[data-save]')) {
    const text = draftText();
    const isIntent = S.path === 'pack.yaml';
    let result;
    if (isIntent) result = await api('/api/intent/write', { method: 'POST', body: JSON.stringify({ text }) });
    else if (S.mode === 'overlay' && S.partId) {
      const part = partOf(S.partId);
      const file = fileForPart(part);
      result = await api('/api/edit', { method: 'POST', body: JSON.stringify({ part: S.partId, ...(file ? { file } : {}), with: text }) });
    } else result = await api('/api/fs/write', { method: 'POST', body: JSON.stringify({ path: S.path, text }) });
    const ok = result.status === 200 && result.data.ok;
    S.draft = null;
    await refresh(ok ? '已保存' : (result.data.issues?.[0]?.message || '保存失败'));
    return;
  }
  if (event.target.closest('[data-undo]')) {
    const { data } = await api('/api/undo', { method: 'POST', body: JSON.stringify({ part: S.partId }) });
    S.draft = null;
    await refresh(data.ok ? '已撤销叠加' : '撤销失败');
    return;
  }
  if (event.target.closest('[data-save-needs]')) {
    const checked = [...document.querySelectorAll('[data-need]:checked')].map((el) => el.dataset.need);
    const { data } = await api('/api/needs', { method: 'POST', body: JSON.stringify({ part: S.partId, needs: checked }) });
    await refresh(data.ok ? '已保存接线' : '接线失败');
    return;
  }
  if (event.target.closest('[data-new-file]')) {
    const path = (window.prompt('新文件路径（相对包目录）', 'resources/notes.md') || '').trim();
    if (!path) return;
    const { data } = await api('/api/fs/write', { method: 'POST', body: JSON.stringify({ path, text: '' }) });
    await refresh(data.ok ? `已建 ${path}` : (data.issues?.[0]?.message || '建文件失败'));
    if (data.ok) await openFile(path);
    return;
  }
  if (event.target.closest('[data-new-dir]')) {
    const path = (window.prompt('新目录（相对包目录）', 'resources/skills') || '').trim();
    if (!path) return;
    const { data } = await api('/api/fs/mkdir', { method: 'POST', body: JSON.stringify({ path }) });
    await refresh(data.ok ? `已建目录 ${path}` : (data.issues?.[0]?.message || '建目录失败'));
    return;
  }
  if (event.target.closest('[data-import]')) {
    const value = ($('#import-path').value || '').trim();
    if (!value) return toast('先填本机路径');
    const { data } = await api('/api/import', { method: 'POST', body: JSON.stringify({ paths: [value] }) });
    const first = data.results && data.results[0];
    await refresh(data.ok ? `已导入 ${first.applied.join('、')}` : (first?.issues?.[0]?.message || '导入失败'));
    return;
  }
  if (event.target.closest('[data-remote-add]')) {
    const kind = $('#remote-kind').value;
    const from = ($('#remote-from').value || '').trim();
    if (!from) return toast('填来源');
    const { data } = await api('/api/remotes/add', { method: 'POST', body: JSON.stringify({ kind, from }) });
    await refresh(data.ok ? '已加外部资源' : (data.issues?.[0]?.message || '添加失败'));
    return;
  }
  const del = event.target.closest('[data-remote-delete]');
  if (del) {
    const { data } = await api('/api/remotes/delete', { method: 'POST', body: JSON.stringify({ id: del.dataset.remoteDelete }) });
    await refresh(data.ok ? '已删外部资源' : '删除失败');
    return;
  }
  if (event.target.closest('[data-build]')) {
    const { data } = await api('/api/build', { method: 'POST', body: '{}' });
    await refresh(data.ok ? '构建完成' : (data.issues?.[0]?.message || '构建失败'));
    return;
  }
  if (event.target.closest('[data-ship]')) {
    const registry = (window.prompt('registry 目录（本机路径）', 'tmp/workbench-registry') || '').trim();
    if (!registry) return;
    const { data } = await api('/api/ship', { method: 'POST', body: JSON.stringify({ registry }) });
    const install = data.index && data.index.install ? `；安装：${data.index.install}` : '';
    await refresh(data.ok ? `已发布 v${S.pack.version}${install}` : (data.issues?.[0]?.message || '发布失败'));
    return;
  }
});

document.addEventListener('input', (event) => {
  if (event.target.matches('[data-draft]')) S.draft = event.target.value;
});

refresh();
