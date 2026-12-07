/* PackHub 工作台 · 客户端（只 fetch + 渲染，不做引擎逻辑） */
'use strict';

const S = {
  pack: null,
  parts: [],
  edits: [],
  built: null,
  preview: { content: '', files: [], planHash: '' },
  selectedId: '',
  tab: 'mine',
  file: '',
  draft: null,
  needs: [],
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
  if (!response.ok && !data.issues) data.ok = false;
  return { status: response.status, data };
}

function selected() { return S.parts.find((p) => p.id === S.selectedId) || null; }
function fileOf(part) {
  if (!part) return null;
  return (part.files || []).find((f) => f.path === S.file) || (part.files || [])[0] || null;
}
function isDir(part) { return part && (part.kind === 'skill' || part.kind === 'command'); }
function originalOf(part) { const file = fileOf(part); return file ? file.text : ''; }
function editFor(part) {
  if (!part) return null;
  const key = isDir(part) && fileOf(part) ? fileOf(part).path : '';
  return S.edits.find((e) => e.part === part.id && (key ? e.file === key : !e.file)) || null;
}
function draftOf(part) {
  if (!part) return '';
  if (S.draft !== null) return S.draft;
  const edit = editFor(part);
  return edit && typeof edit.with === 'string' ? edit.with : originalOf(part);
}
function editedSet() { return new Set(S.edits.map((e) => e.part)); }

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

function renderResources() {
  const list = $('#resource-list');
  const edited = editedSet();
  $('#part-count').textContent = `${S.parts.length} 个`;
  list.innerHTML = S.parts.map((part) => {
    const file = fileOf(part);
    return `<li class="resource" role="option" aria-selected="${part.id === S.selectedId}" data-select="${esc(part.id)}" tabindex="0">
      <span class="resource-id">${esc(part.id)}</span>
      <span class="tag ${edited.has(part.id) ? 'edited' : ''}">${edited.has(part.id) ? '已改' : (part.kind || '')}</span>
      <span class="resource-meta"><span class="mono">${esc(part.from)}</span>${file ? `<span>${esc(file.path)}</span>` : ''}${part.needs && part.needs.length ? `<span>needs ${esc(part.needs.join('、'))}</span>` : ''}</span>
    </li>`;
  }).join('') || '<li class="empty">还没有资源。左边底部导入一个技能目录或 npm: 引用。</li>';
}

function renderContent() {
  const part = selected();
  const head = $('#content-head');
  const tabs = $('#content-tabs');
  const body = $('#content-body');
  if (!part) {
    head.innerHTML = '<h2>内容</h2>';
    tabs.innerHTML = '';
    body.innerHTML = '<div class="empty">点左边一个资源开始改。</div>';
    return;
  }
  const files = part.files || [];
  const file = fileOf(part);
  head.innerHTML = `<h2>${esc(part.id)} <span class="muted">${esc(part.kind)}</span></h2>
    <span class="mono muted">${esc(part.from)}</span>`;
  tabs.innerHTML = (files.length > 1
    ? `<label class="field" style="min-width:160px"><span>文件</span><select data-file>${files.map((f) => `<option value="${esc(f.path)}" ${f.path === file.path ? 'selected' : ''}>${esc(f.path)}</option>`).join('')}</select></label>`
    : '') + `
    ${[['original', '原文'], ['mine', '我的版本'], ['diff', '对比']].map(([key, label]) => `<button class="tab" type="button" aria-selected="${S.tab === key}" data-tab="${key}">${label}</button>`).join('')}`;
  const draft = draftOf(part);
  if (S.tab === 'original') body.innerHTML = `<pre class="pre">${esc(originalOf(part))}</pre>`;
  else if (S.tab === 'diff') body.innerHTML = `<pre class="pre">${diffLines(originalOf(part), draft).map(([sign, text]) => `<span class="diff-line ${sign === '+' ? 'add' : sign === '-' ? 'del' : ''}">${sign} ${esc(text)}</span>`).join('')}</pre>`;
  else body.innerHTML = `<textarea class="editor" data-draft spellcheck="false">${esc(draft)}</textarea>`;
  body.insertAdjacentHTML('beforeend', `<div class="content-actions">
    <button class="btn btn-primary" type="button" data-save>保存修改</button>
    <button class="btn" type="button" data-undo ${editFor(part) ? '' : 'disabled'}>撤销修改</button>
    <span class="muted" style="align-self:center">${editFor(part) ? '已记录一条覆盖修改（原件不动）' : '保存后写 edits'}</span>
  </div>`);
}

function renderWiring() {
  const part = selected();
  const body = $('#wiring-body');
  if (!part) { body.innerHTML = '<div class="empty">选一个资源看接线。</div>'; return; }
  const others = S.parts.filter((p) => p.id !== part.id);
  S.needs = (part.needs || []).slice();
  body.innerHTML = `
    <div class="wiring-section"><h3>提供（编译结果）</h3><div class="provides">${(part.provides || []).map((token) => `<span class="tag">${esc(token)}</span>`).join('') || '<span class="muted">—</span>'}</div></div>
    <div class="wiring-section"><h3>需要（本包部件）</h3><div class="checklist">${others.map((p) => `<label class="check"><input type="checkbox" data-need="${esc(p.id)}" ${S.needs.includes(p.id) ? 'checked' : ''}/> ${esc(p.id)} <span class="muted">${esc(p.kind)}</span></label>`).join('') || '<span class="muted">没有别的部件</span>'}</div>
    <button class="btn" type="button" data-save-needs>保存接线</button>
    <p class="muted" style="margin:0;font-size:12px">needs 写部件 id；缺提供者时 plan 会报。</p></div>`;
}

function renderPreview() {
  const body = $('#preview-body');
  $('#preview-hash').textContent = S.preview.planHash ? S.preview.planHash.slice(0, 22) : '';
  const status = S.built ? `已构建 v${S.built.version}` : '未构建';
  const pill = $('#status');
  pill.textContent = status;
  pill.className = `pill ${S.built ? 'ok' : ''}`;
  const files = S.preview.files || [];
  body.innerHTML = `
    <div class="preview-text">${esc(S.preview.content || '（还没有预览：先导入资源）')}</div>
    ${files.length ? `<details><summary>装出来的文件（${files.length}）</summary>${files.map((f) => `<div class="file-row"><span class="mono">${esc(f.path)}</span></div><pre class="preview-text">${esc(f.text)}</pre>`).join('')}</details>` : ''}
    ${(S.issues || []).length ? `<div class="issues">${S.issues.map((i) => `<span class="issue ${i.severity === 'warning' ? 'warn' : ''}">${esc(i.message)}</span>`).join('')}</div>` : ''}`;
}

function render() {
  renderResources();
  renderContent();
  renderWiring();
  renderPreview();
}

async function refresh(keepNotice) {
  const { data } = await api('/api/state');
  if (!data.ok) { toast('读不到包：' + (data.issues && data.issues[0] ? data.issues[0].message : '未知错误')); return; }
  S.pack = data.pack;
  S.parts = data.parts || [];
  S.edits = data.edits || [];
  S.built = data.built;
  S.preview = data.preview || { content: '', files: [] };
  S.issues = data.issues || [];
  if (!S.parts.some((p) => p.id === S.selectedId)) S.selectedId = S.parts[0] ? S.parts[0].id : '';
  $('#pack-title').textContent = data.pack.title || data.pack.name;
  $('#pack-id').textContent = `${data.pack.name}@${data.pack.version} · ${data.pack.visibility}`;
  render();
  if (keepNotice) toast(keepNotice);
}

document.addEventListener('click', async (event) => {
  const select = event.target.closest('[data-select]');
  if (select) {
    S.selectedId = select.dataset.select;
    S.tab = 'mine';
    S.file = '';
    S.draft = null;
    render();
    return;
  }
  const tab = event.target.closest('[data-tab]');
  if (tab) { S.tab = tab.dataset.tab; S.draft = null; render(); return; }
  if (event.target.closest('[data-save]')) {
    const part = selected();
    if (!part) return;
    const draft = draftOf(part);
    const file = isDir(part) ? fileOf(part) : null;
    const { status, data } = await api('/api/edit', {
      method: 'POST',
      body: JSON.stringify({
        part: part.id,
        ...(file ? { file: file.path } : {}),
        with: draft,
      }),
    });
    if (status === 422 || !data.ok) {
      const issue = data.issues && data.issues[0] ? data.issues[0].message : '保存失败';
      toast(issue);
      await refresh();
      return;
    }
    S.draft = null;
    await refresh('已记录修改');
    return;
  }
  if (event.target.closest('[data-undo]')) {
    const part = selected();
    if (!part) return;
    const { data } = await api('/api/undo', { method: 'POST', body: JSON.stringify({ part: part.id }) });
    S.draft = null;
    await refresh(data.ok ? '已撤销修改' : '撤销失败');
    return;
  }
  if (event.target.closest('[data-save-needs]')) {
    const part = selected();
    if (!part) return;
    const checked = [...document.querySelectorAll('[data-need]:checked')].map((el) => el.dataset.need);
    const { data } = await api('/api/needs', { method: 'POST', body: JSON.stringify({ part: part.id, needs: checked }) });
    await refresh(data.ok ? '已保存接线' : '接线失败');
    return;
  }
  if (event.target.closest('[data-import]')) {
    const value = ($('#import-path').value || '').trim();
    if (!value) { toast('先填本机路径或 npm: 引用'); return; }
    if (/^(npm:|github:|https?:\/\/)/.test(value)) {
      const kind = (window.prompt('来源类型（skill/mcp/doc/command/config）', 'mcp') || 'mcp').trim();
      const { status, data } = await api('/api/add', { method: 'POST', body: JSON.stringify({ kind, from: value }) });
      await refresh(status === 200 && data.ok ? `已添加 ${data.id}` : (data.issues && data.issues[0] ? data.issues[0].message : '添加失败'));
      return;
    }
    const { status, data } = await api('/api/import', { method: 'POST', body: JSON.stringify({ paths: [value] }) });
    const first = data.results && data.results[0];
    await refresh(status === 200 && first && first.ok ? `已导入 ${first.applied.join('、')}` : (first && first.issues && first.issues[0] ? first.issues[0].message : '导入失败'));
    return;
  }
  if (event.target.closest('[data-build]')) {
    const { data } = await api('/api/build', { method: 'POST', body: '{}' });
    await refresh(data.ok ? '构建完成' : (data.issues && data.issues[0] ? data.issues[0].message : '构建失败'));
    return;
  }
  if (event.target.closest('[data-ship]')) {
    const version = (window.prompt('版本（x.y.z）', '0.1.0') || '').trim();
    if (!version) return;
    const registry = (window.prompt('registry 目录（本机路径）', 'tmp/workbench-registry') || '').trim();
    if (!registry) return;
    const { data } = await api('/api/ship', { method: 'POST', body: JSON.stringify({ version, registry }) });
    const install = data.index && data.index.install ? `；安装：${data.index.install}` : '';
    await refresh(data.ok ? `已发布 v${version}${install}` : (data.issues && data.issues[0] ? data.issues[0].message : '发布失败'));
    return;
  }
});

document.addEventListener('input', (event) => {
  if (event.target.matches('[data-draft]')) { S.draft = event.target.value; return; }
});

document.addEventListener('change', (event) => {
  if (event.target.matches('[data-file]')) { S.file = event.target.value; S.draft = null; render(); return; }
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.target.matches('textarea,input,select')) return;
  const row = event.target.closest('[data-select]');
  if (row) row.click();
});

refresh();
