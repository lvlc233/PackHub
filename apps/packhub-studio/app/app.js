/* PackHub Studio v4 — 一个对象，一条线：写完 → 检查 → 发布 */
(() => {
  'use strict';

  const KEY = 'packhub.studio.v4';

  const KINDS = {
    skill: { label: '技能', icon: 'spark' },
    mcp: { label: '工具服务', icon: 'plug' },
    doc: { label: '资料', icon: 'file' },
    command: { label: '命令', icon: 'terminal' },
    config: { label: '配置', icon: 'sliders' },
  };
  const STATUS = {
    draft: { label: '草稿', cls: 'draft' },
    checked: { label: '已检查', cls: 'checked' },
    shipped: { label: '已发布', cls: 'shipped' },
  };

  const S = { packs: [], filter: 'all', query: '' };

  // ---------- utils ----------
  const $ = (sel, el = document) => el.querySelector(sel);

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }
  function uid() { return Math.random().toString(36).slice(2, 9); }
  function nowIso() { return new Date().toISOString(); }
  function fmtDate(iso) {
    try { return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)); }
    catch { return ''; }
  }
  function q(value) { return JSON.stringify(String(value)); }

  const ICONS = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    arrow: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    spark: '<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/>',
    plug: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v3a6 6 0 0 1-12 0V8Z"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
    terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
    sliders: '<path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M2 14h4"/><path d="M10 8h4"/><path d="M18 16h4"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
    box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  };
  function icon(name, size = 16) {
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  }

  // ---------- storage ----------
  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const data = JSON.parse(raw);
        S.packs = (Array.isArray(data.packs) ? data.packs : []).map(sanitizePack).filter(Boolean);
        return;
      }
    } catch { /* 坏数据当空 */ }
    S.packs = seed();
    save();
  }

  function sanitizePack(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const owner = typeof raw.owner === 'string' && raw.owner ? raw.owner : 'you';
    const name = typeof raw.name === 'string' && raw.name ? raw.name : 'pack';
    const visibility = ['private', 'unlisted', 'public'].includes(raw.visibility) ? raw.visibility : 'private';
    const parts = (Array.isArray(raw.parts) ? raw.parts : [])
      .filter((p) => p && typeof p.id === 'string' && p.id)
      .map((p) => ({
        id: p.id,
        kind: KINDS[p.kind] ? p.kind : 'doc',
        source: typeof p.source === 'string' ? p.source : '',
        needs: Array.isArray(p.needs) ? p.needs.filter((n) => typeof n === 'string') : [],
        ...(Array.isArray(p.commands) ? { commands: p.commands.filter((c) => c && c.name) } : {}),
        ...(typeof p.original === 'string' ? { original: p.original } : {}),
        ...(Array.isArray(p.files)
          ? { files: p.files.filter((f) => f && typeof f.path === 'string').map((f) => ({ path: f.path, text: String(f.text || '') })) }
          : {}),
      }));
    const edits = (Array.isArray(raw.edits) ? raw.edits : [])
      .filter((e) => e && typeof e.part === 'string' && e.part)
      .map((e) => ({
        part: e.part,
        ...(e.file ? { file: e.file } : {}),
        ...(e.at ? { at: e.at } : {}),
        ...(e.nth ? { nth: e.nth } : {}),
        ...(e.where ? { where: e.where } : {}),
        with: e.with,
      }));
    const versions = (Array.isArray(raw.versions) ? raw.versions : [])
      .filter((v) => v && typeof v.version === 'string' && v.version)
      .map((v) => ({ version: v.version, at: String(v.at || nowIso()), install: String(v.install || `pal install ${owner}/${name}`) }));
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
      owner, name,
      title: typeof raw.title === 'string' && raw.title ? raw.title : name,
      about: typeof raw.about === 'string' ? raw.about : '',
      visibility,
      sample: !!raw.sample,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso(),
      parts,
      edits,
      checks: raw.checks && typeof raw.checks === 'object'
        ? { at: String(raw.checks.at || nowIso()), ok: !!raw.checks.ok, issues: Array.isArray(raw.checks.issues) ? raw.checks.issues : [] }
        : null,
      versions,
    };
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify({ packs: S.packs })); }
    catch { toast('保存失败：本地存储不可用，刷新会丢'); }
  }
  function seed() {
    const at = nowIso();
    return [
      {
        id: 'doc-review', owner: 'lvlc233', name: 'doc-review', title: '文档验收',
        about: '文档写完后先跑结构、链接和 Markdown 格式检查，再让独立读者按目的做一次冷读。',
        visibility: 'public', sample: true, updatedAt: at,
        parts: [
          { id: 'lint', kind: 'mcp', source: 'npm:@dougis/markdown-lint-mcp@1.0.5', needs: [] },
          {
            id: 'rubric', kind: 'doc', source: './docs/review-rubric.md', needs: [],
            original: '# 评审标准\n\n先看目的：这篇文档要回答的问题答了吗？\n\n再走路径：读者按目录能不能走到答案？\n',
          },
          {
            id: 'doc-review', kind: 'skill', source: './skills/doc-review', needs: ['lint', 'rubric'],
            files: [{
              path: 'SKILL.md',
              text: '---\nname: doc-review\ndescription: 文档验收：先机械检查，再冷读。\n---\n# 文档验收\n\n先跑结构、链接和 Markdown 检查，再按目的冷读一遍。\n\n## 步骤\n\n1. 结构检查\n2. 链接检查\n3. 冷读\n',
            }],
          },
        ],
        edits: [],
        checks: { at, ok: true, issues: [] },
        versions: [{ version: '0.1.0', at, install: 'pal install lvlc233/doc-review' }],
      },
      {
        id: 'writing-workflow', owner: 'you', name: 'writing-workflow', title: '写作工作流',
        about: '把团队的写作规矩交给 agent，让它按同一套标准改稿。',
        visibility: 'private', sample: true, updatedAt: at,
        parts: [
          { id: 'guide', kind: 'doc', source: './docs/guide.md', needs: [], original: '# 写作指南\n\n先写结论，再给理由。\n' },
          {
            id: 'review', kind: 'skill', source: './skills/review', needs: ['guide'],
            files: [{ path: 'SKILL.md', text: '---\nname: review\ndescription: 按团队标准改稿。\n---\n# 改稿\n\n按写作指南逐条对照。\n' }],
          },
        ],
        edits: [],
        checks: null,
        versions: [],
      },
    ];
  }
  function toast(message) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // ---------- model ----------
  function status(pack) {
    if (pack.versions && pack.versions.length) return 'shipped';
    if (pack.checks && pack.checks.ok) return 'checked';
    return 'draft';
  }
  function findPack(id) { return S.packs.find((p) => p.id === id); }
  function slugOf(pack) { return `${pack.owner}/${pack.name}`; }
  function installOf(pack) { return `pal install ${slugOf(pack)}`; }
  function nextVersion(pack) {
    const last = pack.versions[0] && pack.versions[0].version;
    if (!last) return '0.1.0';
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(last);
    return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : '0.1.0';
  }

  function runCheck(pack) {
    const issues = [];
    if (!pack.parts.length) issues.push({ level: 'error', text: '还没有部件', hint: '先加一个技能、资料或工具服务。' });
    const seen = new Set();
    pack.parts.forEach((part, index) => {
      const at = part.id ? `部件 ${part.id}` : `第 ${index + 1} 个部件`;
      if (!/^[a-z][a-z0-9-]*$/.test(part.id || '')) issues.push({ level: 'error', text: `${at}：id 只能用小写字母、数字和连字符` });
      if (seen.has(part.id)) issues.push({ level: 'error', text: `${at}：id 重复` });
      seen.add(part.id);
      if (!KINDS[part.kind]) issues.push({ level: 'error', text: `${at}：类型不认识` });
      if (!part.source) issues.push({ level: 'error', text: `${at}：没有来源` });
      else if (!/^(\.\/|https?:\/\/|npm:|pypi:|github:)/.test(part.source)) {
        issues.push({ level: 'error', text: `${at}：来源要以 ./、https://、npm:、pypi: 或 github: 开头` });
      }
      (part.needs || []).forEach((need) => {
        if (need === part.id) issues.push({ level: 'error', text: `${at}：不能依赖自己` });
        else if (!pack.parts.some((p) => p.id === need)) issues.push({ level: 'error', text: `${at}：依赖的 ${need} 不在这个包里`, hint: '依赖只能指向本包的部件。' });
      });
      if (part.kind === 'command' && !(part.commands && part.commands.length)) {
        issues.push({ level: 'error', text: `${at}：命令类要写命令名和入口` });
      }
      if (part.kind === 'mcp' && /^\.\//.test(part.source || '')) {
        issues.push({ level: 'warn', text: `${at}：本地 MCP 需要写启动命令`, hint: '建议用 npm: 或 https:// 来源。' });
      }
      if (/^https?:\/\//.test(part.source || '') && !part.integrity) {
        issues.push({ level: 'error', text: `${at}：https 来源要写 integrity`, hint: '导出后补 integrity，或改用 npm: / github: 来源。' });
      }
    });
    (pack.edits || []).forEach((edit) => {
      const part = pack.parts.find((p) => p.id === edit.part);
      if (!part) {
        issues.push({ level: 'error', text: `修改指向不存在的部件：${edit.part}` });
        return;
      }
      if (typeof edit.with === 'object' && edit.with !== null && part.kind !== 'mcp' && part.kind !== 'command') {
        issues.push({ level: 'error', text: `只有 mcp / command 能按参数改；${part.id} 是 ${part.kind}` });
      }
      if ((part.kind === 'skill' || part.kind === 'command') && !edit.file) {
        issues.push({ level: 'error', text: `目录资源 ${part.id} 的修改要写 file` });
      }
    });
    const errors = issues.filter((i) => i.level === 'error');
    return { at: nowIso(), ok: errors.length === 0, issues };
  }

  function yamlOf(pack) {
    const version = pack.versions[0] ? pack.versions[0].version : '0.0.1';
    const lines = [
      'apiVersion: packhub.dev/author/v0',
      'pack:',
      `  name: ${q(slugOf(pack))}`,
      `  version: ${q(version)}`,
      `  title: ${q(pack.title)}`,
      `  visibility: ${q(pack.visibility)}`,
    ];
    if (pack.about) lines.push(`about: ${q(pack.about)}`);
    lines.push('parts:');
    pack.parts.forEach((part) => {
      lines.push(`  - id: ${part.id}`);
      lines.push(`    kind: ${part.kind}`);
      lines.push(`    from: ${q(part.source)}`);
      if (part.needs && part.needs.length) lines.push(`    needs: [${part.needs.join(', ')}]`);
      if (part.kind === 'doc') lines.push('    role: knowledge');
      if (part.commands && part.commands.length) {
        lines.push('    commands:');
        part.commands.forEach((c) => {
          lines.push(`      - name: ${c.name}`);
          lines.push(`        run: ${q(c.run)}`);
          lines.push(`        usage: ${q(c.usage || c.name)}`);
        });
      }
    });
    if (pack.edits && pack.edits.length) {
      lines.push('edits:');
      pack.edits.forEach((edit) => {
        lines.push(`  - part: ${edit.part}`);
        if (edit.file) lines.push(`    file: ${q(edit.file)}`);
        if (edit.at) lines.push(`    at: ${q(edit.at)}`);
        if (edit.nth) lines.push(`    nth: ${edit.nth}`);
        if (edit.where) lines.push(`    where: ${edit.where}`);
        if (edit.with === null) lines.push('    with: null');
        else if (typeof edit.with === 'string') lines.push(`    with: ${q(edit.with)}`);
        else lines.push(`    with: ${JSON.stringify(edit.with)}`);
      });
    }
    return lines.join('\n') + '\n';
  }

  // ---------- router ----------
  function route() {
    const hash = location.hash.replace(/^#\/?/, '');
    const parts = hash.split('/').filter(Boolean);
    if (parts[0] === 'new') return { view: 'new' };
    if (parts[0] === 'import') return { view: 'import' };
    if (parts[0] === 'p' && parts[1] && parts[2] === 'part' && parts[3]) return { view: 'part', id: parts[1], part: parts[3] };
    if (parts[0] === 'p' && parts[1]) return { view: 'pack', id: parts[1], section: parts[2] };
    return { view: 'list' };
  }

  function render() {
    const r = route();
    const main = $('#main');
    if (r.view === 'new') main.innerHTML = viewNew();
    else if (r.view === 'import') main.innerHTML = viewImport();
    else if (r.view === 'part') {
      if (EDITOR.partId !== r.part) { EDITOR.partId = r.part; EDITOR.tab = 'mine'; EDITOR.file = ''; EDITOR.draft = null; }
      const pack = findPack(r.id);
      const part = pack && pack.parts.find((p) => p.id === r.part);
      main.innerHTML = pack && part ? viewPart(pack, part) : viewMissing();
    }
    else if (r.view === 'pack') {
      const pack = findPack(r.id);
      main.innerHTML = pack ? viewPack(pack) : viewMissing();
      if (pack && r.section) requestAnimationFrame(() => {
        const el = document.getElementById(r.section);
        if (el) el.scrollIntoView({ block: 'start' });
      });
    } else main.innerHTML = viewList();
    document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === 'packs'));
  }

  function listBodyHTML() {
    const counts = { all: S.packs.length, draft: 0, checked: 0, shipped: 0 };
    S.packs.forEach((p) => { counts[status(p)] += 1; });
    const filter = S.filter;
    const query = S.query.trim().toLowerCase();
    const rows = S.packs
      .filter((p) => filter === 'all' || status(p) === filter)
      .filter((p) => !query || `${p.title} ${slugOf(p)} ${p.about || ''}`.toLowerCase().includes(query))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return rows.length
      ? `<ul class="list">${rows.map(rowHTML).join('')}</ul>`
      : `<div class="empty">${icon('box', 28)}<strong>${S.packs.length ? '没有符合条件的包' : '还没有包'}</strong><span>${S.packs.length ? '换个筛选或搜索词。' : '写清楚它替谁做什么，再一步步检查、发布。'}</span>${S.packs.length ? '' : '<a class="btn btn--primary" href="#/new">新建第一个包</a>'}</div>`;
  }

  function viewList() {
    const counts = { all: S.packs.length, draft: 0, checked: 0, shipped: 0 };
    S.packs.forEach((p) => { counts[status(p)] += 1; });
    const filter = S.filter;

    const filters = [
      ['all', '全部'], ['draft', '草稿'], ['checked', '已检查'], ['shipped', '已发布'],
    ].map(([value, label]) => `<button class="chip" type="button" data-action="filter" data-value="${value}" aria-pressed="${filter === value}">${label}<span class="count">${counts[value]}</span></button>`).join('');

    const samples = S.packs.some((p) => p.sample)
      ? `<button class="btn btn--ghost" type="button" data-action="remove-samples">移除示例</button>` : '';

    return `<div class="page-head">
        <div><h1>包</h1><p class="lede">一个包，一条线：写完、检查、发布。</p></div>
      </div>
      <div class="toolbar">
        <div class="filters" role="group" aria-label="筛选">${filters}</div>
        <a class="btn" href="#/import">${icon('box')}导入资源</a>
        <label class="search">${icon('search')}<span class="sr-only">搜索包</span><input id="q" type="search" placeholder="搜索包名或说明" value="${esc(S.query)}" autocomplete="off"></label>
        ${samples}
      </div>
      <div id="list-root">${listBodyHTML()}</div>`;
  }

  function rowHTML(pack) {
    const st = STATUS[status(pack)];
    const shipped = pack.versions.length > 0;
    const when = shipped ? `v${esc(pack.versions[0].version)}` : fmtDate(pack.updatedAt);
    return `<li class="row" data-open="${esc(pack.id)}" tabindex="0" role="button" aria-label="打开 ${esc(pack.title)}">
      <div class="row-main">
        <div class="row-title"><span class="row-title-text">${esc(pack.title)}</span>${pack.sample ? '<span class="sample-tag">示例</span>' : ''}<span class="name">${esc(slugOf(pack))}</span></div>
        <div class="row-sub">${esc(pack.about || '还没有写说明')}</div>
      </div>
      <div><span class="pill pill--${st.cls}" title="演示数据：只在本机">${st.label}</span></div>
      <div class="row-parts">${pack.parts.length} 个部件</div>
      <div class="row-updated">${when}</div>
      <div class="row-install">${shipped ? `<code class="install-code">${esc(installOf(pack))}</code><button class="icon-btn" type="button" data-action="copy" data-copy="${esc(installOf(pack))}" aria-label="复制安装命令">${icon('copy')}</button>` : `<span class="muted">—</span>`}<span class="row-go">${icon('chevron')}</span></div>
    </li>`;
  }

  function viewNew() {
    return `<div class="breadcrumb"><a href="#/">包</a>${icon('chevron', 14)}<span>新建</span></div>
      <div class="page-head"><div><h1>新建包</h1><p class="lede">先把身份和一句话说明写清楚；部件、检查、发布在包页里继续。</p></div></div>
      <form class="ship-box" data-form="new" style="margin-top:24px">
        <div class="form-grid" style="grid-template-columns:1fr 1fr">
          <div class="field"><label for="np-owner">归属</label><input class="input" id="np-owner" name="owner" placeholder="you" required pattern="[a-z0-9][a-z0-9-]*"></div>
          <div class="field"><label for="np-name">名字</label><input class="input" id="np-name" name="name" placeholder="review-kit" required pattern="[a-z0-9][a-z0-9-]*"></div>
        </div>
        <div class="form-grid" style="grid-template-columns:1fr">
          <div class="field"><label for="np-title">标题</label><input class="input" id="np-title" name="title" placeholder="评审工具包" required maxlength="80"></div>
        </div>
        <div class="form-grid" style="grid-template-columns:1fr">
          <div class="field"><label for="np-about">一句话说明</label><input class="input" id="np-about" name="about" placeholder="它替使用者完成了哪几件事" maxlength="200"></div>
        </div>
        <div class="form-grid" style="grid-template-columns:200px 1fr">
          <div class="field"><label for="np-visibility">可见性</label><select class="select" id="np-visibility" name="visibility"><option value="private">私有</option><option value="unlisted">直链</option><option value="public">公开</option></select></div>
        </div>
        <div class="form-error" data-error hidden></div>
        <div class="actions" style="margin-top:18px"><button class="btn btn--primary" type="submit">${icon('plus')}创建</button><a class="btn" href="#/">取消</a></div>
      </form>`;
  }

  const IMPORT = { items: [], target: 'new', name: '', error: '' };

  function viewImport() {
    const targets = S.packs.map((p) => `<option value="${esc(p.id)}" ${IMPORT.target === p.id ? 'selected' : ''}>${esc(p.title)}（${esc(slugOf(p))}）</option>`).join('');
    const items = IMPORT.items.map((item, index) => `<li class="import-item">
        <span class="kind-tag">${icon((KINDS[item.kind] || {}).icon || 'box', 14)}${esc((KINDS[item.kind] || {}).label || item.kind)}</span>
        <div class="import-main">
          <div class="import-title">${esc(item.title || item.id)}${item.title && item.title !== item.id ? `<span class="mono muted">${esc(item.id)}</span>` : ''}</div>
          <div class="import-sub">${esc(item.from)}${item.description ? ` · ${esc(item.description)}` : ''}</div>
          ${item.notes.length ? `<div class="import-notes">${item.notes.map((n) => `<span>· ${esc(n)}</span>`).join('')}</div>` : ''}
        </div>
        <button class="icon-btn" type="button" data-action="import-remove" data-index="${index}" aria-label="移除 ${esc(item.id)}">${icon('trash')}</button>
      </li>`).join('');

    return `<div class="breadcrumb"><a href="#/">包</a>${icon('chevron', 14)}<span>导入资源</span></div>
      <div class="page-head"><div><h1>导入资源</h1><p class="lede">把已有的技能、MCP、资料、命令拖进来；系统识别它是什么、读它、校验它，再决定放进哪个包。</p></div></div>
      <div class="dropzone" id="dropzone" tabindex="0" role="button" aria-label="拖入文件夹或文件">
        ${icon('box', 26)}
        <strong>拖入文件夹或文件</strong>
        <span class="muted">支持：技能目录（含 SKILL.md）、.md、mcp.json、脚本、.yaml/.json</span>
        <div class="actions" style="margin-top:10px">
          <label class="btn">${icon('plus')}选择文件夹<input type="file" webkitdirectory multiple hidden data-file-input></label>
          <label class="btn">${icon('file')}选择文件<input type="file" multiple hidden data-file-input></label>
        </div>
      </div>
      ${IMPORT.error ? `<p class="form-error">${esc(IMPORT.error)}</p>` : ''}
      ${IMPORT.items.length ? `<section class="section">
        <div class="section-head"><h2>识别结果</h2><span class="hint">${IMPORT.items.length} 个资源</span></div>
        <ul class="import-list">${items}</ul>
        <div class="ship-box" style="margin-top:16px">
          <div class="ship-row">
            <div class="field"><label for="import-target">放进哪个包</label><select class="select" id="import-target" name="target">
              <option value="new" ${IMPORT.target === 'new' ? 'selected' : ''}>新建一个包</option>${targets}
            </select></div>
            ${IMPORT.target === 'new' ? `<div class="field"><label for="import-name">包名（owner/name）</label><input class="input" id="import-name" name="name" value="${esc(IMPORT.name)}" placeholder="you/review-kit"></div>` : ''}
            <button class="btn btn--primary" type="button" data-action="import-apply">${icon('arrow')}加入包</button>
          </div>
          <p class="section-note">浏览器里只登记部件；文件要按 from 放进包目录（CLI 的 <span class="mono">packhub add &lt;路径&gt;</span> 会自动复制并校验）。</p>
        </div>
      </section>` : ''}`;
  }

  function slugify(value) {
    return String(value).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'part';
  }
  function frontmatter(text) {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text.replace(/^\uFEFF/, ''));
    if (!m) return { body: text, meta: {} };
    const meta = {};
    for (const line of m[1].split(/\r?\n/)) {
      const hit = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
      if (hit) meta[hit[1]] = hit[2].replace(/^["']|["']$/g, '');
    }
    return { body: text.slice(m[0].length), meta };
  }
  function headingOf(text) {
    const m = /^#\s+(.+)$/m.exec(text);
    return m ? m[1].trim() : undefined;
  }
  function paragraphOf(text) {
    const body = text.replace(/^---[\s\S]*?---\s*/, '');
    const block = body.split(/\n{2,}/).map((s) => s.trim()).find((s) => s && !s.startsWith('#'));
    return block ? block.split('\n')[0].slice(0, 200) : undefined;
  }

  function detectFiles(files) {
    const proposals = [];
    const byDir = new Map();
    for (const file of files) {
      const dir = file.path.split('/').slice(0, -1).join('/');
      if (!byDir.has(dir)) byDir.set(dir, []);
      byDir.get(dir).push(file);
    }
    const consumed = new Set();
    for (const [dir, list] of byDir) {
      const skill = list.find((f) => f.name.toLowerCase() === 'skill.md');
      if (!skill) continue;
      const meta = frontmatter(skill.text).meta;
      const id = slugify(meta.name || dir.split('/').pop() || 'skill');
      const dirFiles = list.map((f) => ({ path: f.path.slice(dir.length + 1), text: f.text }));
      proposals.push({ kind: 'skill', id, from: `./resources/${id}`, title: meta.name || headingOf(skill.text) || id, description: meta.description || paragraphOf(skill.text), notes: [`SKILL.md 来自 ${dir || '.'}`, ...(meta.name ? [] : ['SKILL.md 没有 name；CLI 导入时可用 --fix 补'])], files: dirFiles, content: skill.text });
      for (const file of list) consumed.add(file.path);
    }
    for (const file of files) {
      if (consumed.has(file.path)) continue;
      const ext = (file.name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
      if (ext === '.md') {
        const id = slugify(file.name.replace(/\.md$/i, ''));
        proposals.push({ kind: 'doc', id, from: `./resources/${id}.md`, title: headingOf(file.text) || id, description: paragraphOf(file.text), notes: [], content: file.text });
      } else if (ext === '.json' || ext === '.yaml' || ext === '.yml') {
        let kind = 'config';
        let notes = [];
        if (ext === '.json') {
          try {
            const data = JSON.parse(file.text.replace(/^\uFEFF/, ''));
            if (data && typeof data.mcpServers === 'object') {
              kind = 'mcp';
              const entry = Object.values(data.mcpServers)[0] || {};
              notes = [entry.url ? `HTTP：${entry.url}` : `启动：${entry.command || '缺 command'} ${(entry.args || []).join(' ')}`];
            }
          } catch { notes = ['JSON 解析失败，按配置登记']; }
        }
        const id = slugify(file.name.replace(/\.[^.]+$/, ''));
        proposals.push({ kind, id, from: `./resources/${id}${ext}`, title: id, notes, content: file.text });
      } else if (['.mjs', '.cjs', '.js', '.py', '.sh', '.ps1'].includes(ext)) {
        const id = slugify(file.name.replace(/\.[^.]+$/, ''));
        proposals.push({ kind: 'command', id, from: `./resources/${id}${ext}`, title: id, notes: [`入口：${file.name}`], commands: [{ name: id, run: file.name, usage: id }], content: file.text });
      }
    }
    return proposals;
  }

  function collectFromInput(input) {
    const files = [];
    for (const file of input.files) {
      const path = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
      if (file.size > 1024 * 1024) continue;
      files.push(file);
      files[files.length - 1].path = path;
    }
    return Promise.all(files.map(async (file) => ({ path: file.path, name: file.name || file.path.split('/').pop(), text: await file.text() })));
  }

  function readEntry(entry, prefix, out) {
    return new Promise((resolve) => {
      if (entry.isFile) {
        entry.file((file) => {
          if (file.size <= 1024 * 1024) out.push({ file, path: `${prefix}${file.name}` });
          resolve();
        }, resolve);
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const read = () => reader.readEntries(async (entries) => {
          if (!entries.length) return resolve();
          for (const child of entries) await readEntry(child, `${prefix}${entry.name}/`, out);
          read();
        }, resolve);
        read();
      } else resolve();
    });
  }

  async function collectFromDrop(dataTransfer) {
    const entries = [];
    for (const item of dataTransfer.items) {
      const entry = item.webkitGetAsEntry && item.webkitGetAsEntry();
      if (entry) entries.push(entry);
    }
    if (!entries.length) {
      return Promise.all(Array.from(dataTransfer.files).map(async (file) => ({ path: file.name, name: file.name, text: await file.text() })));
    }
    const collected = [];
    for (const entry of entries) await readEntry(entry, '', collected);
    return Promise.all(collected.map(async ({ file, path }) => ({ path, name: file.name, text: await file.text() })));
  }

  async function handleImportFiles(promise) {
    IMPORT.error = '';
    try {
      const files = await promise;
      if (!files.length) { IMPORT.error = '没有读到文件（空文件夹或都超过 1MB）'; render(); return; }
      const proposals = detectFiles(files);
      if (!proposals.length) { IMPORT.error = '认不出这些文件（技能要有 SKILL.md；资料是 .md；MCP 是 mcp.json；命令是脚本）'; render(); return; }
      IMPORT.items = proposals;
      if (IMPORT.target === 'new' && !IMPORT.name) {
        const firstDir = files[0].path.split('/')[0];
        IMPORT.name = `you/${slugify(firstDir === files[0].path ? 'imported' : firstDir)}`;
      }
      render();
    } catch (err) {
      IMPORT.error = `读取失败：${err.message}`;
      render();
    }
  }

  function applyImport() {
    const items = IMPORT.items;
    if (!items.length) return;
    let pack;
    if (IMPORT.target === 'new') {
      const name = IMPORT.name.trim();
      const m = /^([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)$/.exec(name);
      if (!m) { IMPORT.error = '包名要写成 owner/name（小写字母、数字、连字符）'; render(); return; }
      pack = { id: uid(), owner: m[1], name: m[2], title: m[2], about: '从导入的资源开始。', visibility: 'private', sample: false, updatedAt: nowIso(), parts: [], edits: [], checks: null, versions: [] };
      S.packs.unshift(pack);
    } else {
      pack = findPack(IMPORT.target);
      if (!pack) return;
    }
    for (const item of items) {
      if (pack.parts.some((p) => p.id === item.id)) continue;
      pack.parts.push({
        id: item.id, kind: item.kind, source: item.from, needs: [],
        ...(item.commands ? { commands: item.commands } : {}),
        ...(item.files ? { files: item.files } : {}),
        ...(item.content !== undefined ? { original: item.content } : {}),
      });
    }
    pack.checks = null;
    pack.updatedAt = nowIso();
    save();
    IMPORT.items = [];
    location.hash = `#/p/${pack.id}`;
    toast(`已导入 ${items.length} 个资源`);
  }

  const EDITOR = { partId: '', tab: 'mine', file: '', draft: null };

  function editFor(pack, part, file) {
    return (pack.edits || []).find((e) => e.part === part.id && (file ? e.file === file : !e.file));
  }
  function filesOf(part) {
    if (part.files && part.files.length) return part.files;
    return part.original !== undefined ? [{ path: `${part.id}.md`, text: part.original }] : [];
  }
  function activeFile(part) {
    const files = filesOf(part);
    if (!files.length) return null;
    return files.find((f) => f.path === EDITOR.file) || files[0];
  }
  function originalOf(part) {
    const file = activeFile(part);
    return file ? file.text : '';
  }
  function draftOf(pack, part) {
    if (EDITOR.partId === part.id && EDITOR.draft !== null) return EDITOR.draft;
    const edit = editFor(pack, part, fileKey(part));
    if (edit && typeof edit.with === 'string') return edit.with;
    return originalOf(part);
  }
  function isDirPart(part) { return part.kind === 'skill' || part.kind === 'command'; }
  function fileKey(part) {
    const file = activeFile(part);
    return isDirPart(part) && file ? file.path : '';
  }
  function saveEdit(pack, part) {
    const original = originalOf(part);
    const draft = EDITOR.draft !== null && EDITOR.partId === part.id ? EDITOR.draft : draftOf(pack, part);
    const key = fileKey(part);
    pack.edits = pack.edits || [];
    const index = pack.edits.findIndex((e) => e.part === part.id && (key ? e.file === key : !e.file));
    if (draft === original) {
      if (index >= 0) pack.edits.splice(index, 1);
      toast('已恢复原文');
    } else {
      const edit = { part: part.id, ...(key ? { file: key } : {}), with: draft };
      if (index >= 0) pack.edits[index] = edit;
      else pack.edits.push(edit);
      toast('已记录修改');
    }
    pack.checks = null;
    pack.updatedAt = nowIso();
    save();
    EDITOR.draft = null;
    render();
  }
  function undoEdit(pack, part) {
    pack.edits = (pack.edits || []).filter((e) => e.part !== part.id);
    pack.checks = null;
    pack.updatedAt = nowIso();
    save();
    EDITOR.draft = null;
    render();
    toast('已撤销这个部件的修改');
  }
  function diffLines(before, after) {
    const a = before.replace(/\r\n/g, '\n').split('\n');
    const b = after.replace(/\r\n/g, '\n').split('\n');
    // LCS：只标出真正增删的行，避免「插入一行导致后面全变」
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
      if (a[i] === b[j]) {
        out.push({ sign: ' ', text: a[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ sign: '-', text: a[i] });
        i += 1;
      } else {
        out.push({ sign: '+', text: b[j] });
        j += 1;
      }
    }
    while (i < n) { out.push({ sign: '-', text: a[i] }); i += 1; }
    while (j < m) { out.push({ sign: '+', text: b[j] }); j += 1; }
    return out;
  }

  function viewPart(pack, part) {
    const kind = KINDS[part.kind] || { label: part.kind, icon: 'box' };
    const files = filesOf(part);
    const file = activeFile(part);
    const original = originalOf(part);
    const draft = draftOf(pack, part);
    const tab = EDITOR.tab;
    const diff = diffLines(original, draft);
    const changed = diff.some((d) => d.sign !== ' ');
    const hasOriginal = files.length > 0;
    const filePicker = files.length > 1
      ? `<label class="field" style="min-width:200px"><span>文件</span><select class="select" data-action="edit-file">${files.map((f) => `<option value="${esc(f.path)}" ${f.path === file.path ? 'selected' : ''}>${esc(f.path)}</option>`).join('')}</select></label>`
      : file ? `<span class="mono muted">${esc(file.path)}</span>` : '';
    const panel = !hasOriginal
      ? `<div class="empty">${icon('file', 26)}<strong>还没有原文</strong><span>这个部件没有带内容；从导入资源进来，或直接粘贴原文。</span><textarea class="editor-area" data-edit-draft placeholder="把原文贴进来…" style="margin-top:12px">${esc(draft)}</textarea></div>`
      : tab === 'original'
        ? `<pre class="editor-pre">${esc(original)}</pre>`
        : tab === 'diff'
          ? `<pre class="editor-pre diff-view">${diff.map((d) => `<span class="diff-line ${d.sign === '+' ? 'add' : d.sign === '-' ? 'del' : ''}">${d.sign} ${esc(d.text)}</span>`).join('')}</pre>`
          : `<textarea class="editor-area" data-edit-draft spellcheck="false">${esc(draft)}</textarea>`;

    return `<div class="breadcrumb"><a href="#/">包</a>${icon('chevron', 14)}<a href="#/p/${esc(pack.id)}">${esc(pack.title)}</a>${icon('chevron', 14)}<span>${esc(part.id)}</span></div>
      <header class="pack-head">
        <div>
          <h1 class="pack-title">${esc(part.id)}</h1>
          <div class="pack-meta">
            <span class="kind-tag">${icon(kind.icon, 14)}${esc(kind.label)}</span>
            <span class="mono muted">${esc(part.source)}</span>
            ${filePicker}
            ${changed ? '<span class="pill pill--checked">有改动</span>' : ''}
          </div>
        </div>
        <div class="actions">
          <button class="btn" type="button" data-action="edit-save" data-id="${esc(pack.id)}" data-part="${esc(part.id)}">${icon('check')}保存修改</button>
          <button class="btn" type="button" data-action="edit-undo" data-id="${esc(pack.id)}" data-part="${esc(part.id)}" ${changed ? '' : 'disabled'}>${icon('trash')}撤销修改</button>
          <a class="btn" href="#/p/${esc(pack.id)}">${icon('arrow')}回包页</a>
        </div>
      </header>
      <div class="editor-tabs" role="tablist">
        ${[['original', '原文'], ['mine', '我的版本'], ['diff', '对比']].map(([key, label]) => `<button class="chip" type="button" role="tab" aria-selected="${tab === key}" data-action="edit-tab" data-value="${key}">${label}</button>`).join('')}
      </div>
      <div class="editor-panel">${panel}</div>
      <p class="section-note">覆盖式修改：只记录「改了哪一段」，原件不动；保存后写进 <span class="mono">edits</span>，build 时编译成 v0 的 <span class="mono">modify</span>。这里只在本机演示，不写盘。</p>`;
  }

  function viewMissing() {
    return `<div class="empty">${icon('box', 28)}<strong>找不到这个包</strong><span>它可能已被删除，或链接来自旧版本。</span><a class="btn" href="#/">回到包列表</a></div>`;
  }

  function viewPack(pack) {
    const st = status(pack);
    const stMeta = STATUS[st];
    const done = { content: pack.parts.length > 0, check: !!(pack.checks && pack.checks.ok), ship: pack.versions.length > 0 };
    const current = !done.content ? 'content' : !done.check ? 'check' : !done.ship ? 'ship' : '';
    const step = (key, index, label, state) => `<div class="step ${done[key] ? 'step--done' : current === key ? 'step--current' : ''}">
        <span class="step-dot">${done[key] ? icon('check', 12) : index}</span>
        <span><span class="step-label">${label}</span><br><span class="step-state">${state}</span></span>
      </div>`;
    const line = (key) => `<div class="step-line ${done[key] ? 'done' : ''}"></div>`;

    return `<div class="breadcrumb"><a href="#/">包</a>${icon('chevron', 14)}<span>${esc(pack.title)}</span></div>
      <header class="pack-head">
        <div>
          <h1 class="pack-title">${esc(pack.title)}</h1>
          <div class="pack-meta">
            <span class="mono">${esc(slugOf(pack))}</span>
            <span class="pill pill--${stMeta.cls}" title="演示数据：只在本机">${stMeta.label}</span>
            <span class="mono">${esc(pack.visibility)}</span>
            ${pack.sample ? '<span class="sample-tag">示例</span>' : ''}
          </div>
          ${pack.about ? `<p class="pack-about">${esc(pack.about)}</p>` : ''}
        </div>
        <div class="actions">
          <button class="btn" type="button" data-action="run-check" data-id="${esc(pack.id)}">${icon('check')}${pack.checks ? '重新检查' : '检查'}</button>
          <a class="btn" href="#/p/${esc(pack.id)}/ship">${icon('arrow')}去发布</a>
          <button class="btn" type="button" data-action="export" data-id="${esc(pack.id)}">${icon('download')}导出 pack.yaml</button>
          <button class="btn btn--ghost" type="button" data-action="delete-pack" data-id="${esc(pack.id)}">删除</button>
        </div>
      </header>

      <div class="lifecycle" aria-label="包的状态">
        ${step('content', 1, '内容', done.content ? `${pack.parts.length} 个部件` : '还没有部件')}
        ${line('content')}
        ${step('check', 2, '检查', done.check ? '结构通过' : '未检查')}
        ${line('check')}
        ${step('ship', 3, '发布', done.ship ? `v${esc(pack.versions[0].version)}` : '未发布')}
      </div>

      <section class="section" id="content">
        <div class="section-head"><h2>内容</h2><span class="hint">${pack.parts.length} 个部件</span></div>
        <div class="parts">
          <div class="parts-head"><span>类型</span><span>部件</span><span>来源</span><span>依赖</span><span></span></div>
          ${pack.parts.length ? pack.parts.map((part) => partHTML(pack, part)).join('') : `<div class="part"><span class="muted">还没有部件</span><span></span><span></span><span></span><span></span></div>`}
        </div>
        <form class="form-grid" data-form="add-part" data-id="${esc(pack.id)}">
          <div class="field"><label for="ap-kind">类型</label><select class="select" id="ap-kind" name="kind">${Object.entries(KINDS).map(([value, k]) => `<option value="${value}">${k.label}</option>`).join('')}</select></div>
          <div class="field"><label for="ap-id">部件 id</label><input class="input" id="ap-id" name="id" placeholder="doc-review" required></div>
          <div class="field"><label for="ap-source">来源</label><input class="input" id="ap-source" name="source" placeholder="./skills/doc-review 或 npm:…" required></div>
          <div class="field"><label for="ap-needs">依赖（逗号分隔）</label><input class="input" id="ap-needs" name="needs" placeholder="lint"></div>
          <div class="field"><label for="ap-cmd-name">命令名（仅命令类）</label><input class="input" id="ap-cmd-name" name="cmd-name" placeholder="do-it"></div>
          <div class="field"><label for="ap-cmd-run">入口文件（仅命令类）</label><input class="input" id="ap-cmd-run" name="cmd-run" placeholder="do-it.mjs"></div>
          <button class="btn" type="submit">${icon('plus')}添加</button>
        </form>
        <p class="section-note">依赖写部件 id；命令类填命令名与入口文件，其余类型留空。</p>
      </section>

      <section class="section" id="check">
        <div class="section-head"><h2>检查</h2><span class="hint">结构检查，不启动宿主</span></div>
        ${checkHTML(pack)}
      </section>

      <section class="section" id="ship">
        <div class="section-head"><h2>发布</h2><span class="hint">${pack.versions.length ? `已发布 ${pack.versions.length} 个版本` : '还没有发布'}</span></div>
        ${shipHTML(pack)}
      </section>`;
  }

  function partHTML(pack, part) {
    const kind = KINDS[part.kind] || { label: part.kind, icon: 'box' };
    const needs = (part.needs || []).length ? part.needs.join('、') : '—';
    return `<div class="part part--link" data-open-part="${esc(pack.id)}" data-part="${esc(part.id)}" tabindex="0" role="button" aria-label="编辑部件 ${esc(part.id)}">
      <span class="kind-tag">${icon(kind.icon, 14)}${esc(kind.label)}</span>
      <span class="part-id">${esc(part.id)}${(pack.edits || []).some((e) => e.part === part.id) ? '<span class="sample-tag" style="margin-left:6px">已改</span>' : ''}</span>
      <span class="part-src" title="${esc(part.source)}">${esc(part.source)}</span>
      <span class="part-needs">${esc(needs)}</span>
      <button class="icon-btn" type="button" data-action="remove-part" data-id="${esc(pack.id)}" data-part="${esc(part.id)}" aria-label="删除部件 ${esc(part.id)}">${icon('trash')}</button>
    </div>`;
  }

  function checkHTML(pack) {
    if (!pack.checks) {
      return `<div class="check-panel">
        <p class="muted" style="margin:0 0 14px">还没有检查。检查会看 id、来源、依赖与类型，不会启动宿主。</p>
        <button class="btn" type="button" data-action="run-check" data-id="${esc(pack.id)}">${icon('check')}开始检查</button>
      </div>`;
    }
    if (pack.checks.ok) {
      const warns = (pack.checks.issues || []).filter((i) => i.level !== 'error');
      return `<div class="check-panel">
        <div class="check-ok">${icon('check', 18)}结构检查通过</div>
        ${warns.length ? warns.map((issue) => `<div class="issue">${icon('alert', 15)}<div class="issue-text">${esc(issue.text)}${issue.hint ? `<br><span class="muted">${esc(issue.hint)}</span>` : ''}</div></div>`).join('') : ''}
        <p class="section-note">${esc(fmtDate(pack.checks.at))} · 宿主落点由 <span class="mono">packhub check</span> 决定，这里不假装。</p>
        <div style="margin-top:14px"><button class="btn btn--sm" type="button" data-action="run-check" data-id="${esc(pack.id)}">重新检查</button></div>
      </div>`;
    }
    return `<div class="check-panel">
      ${pack.checks.issues.map((issue) => `<div class="issue ${issue.level === 'error' ? 'issue--error' : ''}">${icon('alert', 15)}<div class="issue-text">${esc(issue.text)}${issue.hint ? `<br><span class="muted">${esc(issue.hint)}</span>` : ''}</div></div>`).join('')}
      <div style="margin-top:14px"><button class="btn btn--sm" type="button" data-action="run-check" data-id="${esc(pack.id)}">重新检查</button></div>
    </div>`;
  }

  function shipHTML(pack) {
    const ready = pack.checks && pack.checks.ok;
    const versions = pack.versions.length
      ? `<div class="versions">
          <div class="section-head" style="margin-bottom:6px"><h2 style="font-size:15px">版本</h2><span class="hint">不可变</span></div>
          ${pack.versions.map((v) => `<div class="version-row"><span class="version-tag">v${esc(v.version)}</span><span class="muted">${esc(fmtDate(v.at))}</span><span class="mono muted">${esc(v.install)}</span></div>`).join('')}
        </div>` : '';
    const receipt = pack.versions.length ? `<div class="receipt">
        <h3>已发布 v${esc(pack.versions[0].version)}（演示）</h3>
        <p class="muted" style="margin:0;font-size:13px">别人这样装：</p>
        <div class="install-box"><code>${esc(installOf(pack))}</code><button class="btn btn--sm" type="button" data-action="copy" data-copy="${esc(installOf(pack))}">${icon('copy')}复制</button></div>
        <dl class="meta">
          <dt>真实发布</dt><dd>packhub build</dd>
          <dt>发版</dt><dd>packhub ship --to &lt;registry&gt;</dd>
          <dt>时间</dt><dd>${esc(fmtDate(pack.versions[0].at))}</dd>
        </dl>
        <p class="demo-note">演示发布：只写本机 localStorage，不写 registry，不产生可安装产物。</p>
      </div>` : '';

    return `<div class="ship-box">
      ${receipt}
      <div class="section-head" style="margin:${pack.versions.length ? '24px 0 10px' : '0 0 10px'}"><h2 style="font-size:15px">发一个新版本</h2><span class="hint">${ready ? '结构已通过' : '先通过检查'}</span></div>
      <form class="ship-row" data-form="ship" data-id="${esc(pack.id)}">
        <div class="field"><label for="ship-version">版本</label><input class="input" id="ship-version" name="version" value="${esc(nextVersion(pack))}" required pattern="\\d+\\.\\d+\\.\\d+"></div>
        <div class="field"><label for="ship-visibility">可见性</label><select class="select" id="ship-visibility" name="visibility">${['private', 'unlisted', 'public'].map((v) => `<option value="${v}" ${pack.visibility === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <button class="btn btn--primary" type="submit" ${ready ? '' : 'disabled'}>${icon('arrow')}发布（演示）</button>
      </form>
      ${versions}
    </div>`;
  }

  // ---------- actions ----------
  function createPack(form) {
    const data = new FormData(form);
    const owner = String(data.get('owner') || '').trim();
    const name = String(data.get('name') || '').trim();
    const title = String(data.get('title') || '').trim();
    const about = String(data.get('about') || '').trim();
    const visibility = String(data.get('visibility') || 'private');
    const error = $('[data-error]', form);
    const fail = (msg) => { if (error) { error.hidden = false; error.textContent = msg; } };
    if (!/^[a-z0-9][a-z0-9-]*$/.test(owner) || !/^[a-z0-9][a-z0-9-]*$/.test(name)) return fail('归属和名字只能用小写字母、数字和连字符。');
    if (S.packs.some((p) => p.owner === owner && p.name === name)) return fail('这个归属下已经有同名包。');
    if (!title) return fail('标题不能为空。');
    const pack = { id: uid(), owner, name, title, about, visibility, sample: false, updatedAt: nowIso(), parts: [], edits: [], checks: null, versions: [] };
    S.packs.unshift(pack);
    save();
    location.hash = `#/p/${pack.id}`;
  }

  function addPart(pack, form) {
    const data = new FormData(form);
    const id = String(data.get('id') || '').trim();
    const kind = String(data.get('kind') || '');
    const source = String(data.get('source') || '').trim();
    const needs = String(data.get('needs') || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!id) return toast('部件 id 不能为空');
    if (pack.parts.some((p) => p.id === id)) return toast(`部件 ${id} 已存在`);
    const part = { id, kind, source, needs };
    if (kind === 'command') {
      const name = String(data.get('cmd-name') || '').trim();
      const run = String(data.get('cmd-run') || '').trim();
      part.commands = name && run ? [{ name, run, usage: name }] : [];
    }
    pack.parts.push(part);
    pack.checks = null;
    pack.updatedAt = nowIso();
    save();
    render();
    toast(`已添加 ${id}`);
  }

  function ship(pack, form) {
    if (!pack.checks || !pack.checks.ok) return toast('先通过检查再发布');
    const data = new FormData(form);
    const version = String(data.get('version') || '').trim();
    const visibility = String(data.get('visibility') || pack.visibility);
    if (!/^\d+\.\d+\.\d+$/.test(version)) return toast('版本要写成 x.y.z');
    if (pack.versions.some((v) => v.version === version)) return toast(`v${version} 已发布过，版本不可变`);
    pack.visibility = visibility;
    pack.versions.unshift({ version, at: nowIso(), install: installOf(pack) });
    pack.updatedAt = nowIso();
    save();
    render();
    toast(`已发布 v${version}（演示）`);
  }

  function exportPack(pack) {
    const blob = new Blob([yamlOf(pack)], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${pack.owner}-${pack.name}-${pack.versions[0] ? pack.versions[0].version : '0.0.1'}.pack.yaml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已导出 pack.yaml');
  }

  function copyText(text) {
    const done = () => toast('已复制');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
    } else fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch { toast('复制失败'); }
    ta.remove();
  }


  // ---------- events ----------
  document.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (actionEl) {
      event.preventDefault();
      const action = actionEl.dataset.action;
      if (action === 'filter') { S.filter = actionEl.dataset.value; render(); return; }
      if (action === 'copy') { copyText(actionEl.dataset.copy || ''); return; }
      if (action === 'run-check') {
        const pack = findPack(actionEl.dataset.id);
        if (!pack) return;
        pack.checks = runCheck(pack);
        pack.updatedAt = nowIso();
        save(); render();
        toast(pack.checks.ok ? '结构检查通过' : '检查发现问题，按提示改');
        return;
      }
      if (action === 'export') { const pack = findPack(actionEl.dataset.id); if (pack) exportPack(pack); return; }
      if (action === 'import-remove') { IMPORT.items.splice(Number(actionEl.dataset.index), 1); render(); return; }
      if (action === 'import-apply') { applyImport(); return; }
      if (action === 'edit-tab') { EDITOR.tab = actionEl.dataset.value; render(); return; }
      if (action === 'edit-save') {
        const pack = findPack(actionEl.dataset.id);
        const part = pack && pack.parts.find((p) => p.id === actionEl.dataset.part);
        if (pack && part) saveEdit(pack, part);
        return;
      }
      if (action === 'edit-undo') {
        const pack = findPack(actionEl.dataset.id);
        const part = pack && pack.parts.find((p) => p.id === actionEl.dataset.part);
        if (pack && part) undoEdit(pack, part);
        return;
      }
      if (action === 'remove-part') {
        const pack = findPack(actionEl.dataset.id);
        if (!pack) return;
        pack.parts = pack.parts.filter((p) => p.id !== actionEl.dataset.part);
        pack.checks = null;
        pack.updatedAt = nowIso();
        save(); render(); toast('已删除部件');
        return;
      }
      if (action === 'remove-samples') {
        S.packs = S.packs.filter((p) => !p.sample);
        save(); render(); toast('示例已移除');
        return;
      }
      if (action === 'delete-pack') {
        const pack = findPack(actionEl.dataset.id);
        if (!pack) return;
        if (!window.confirm(`删除「${pack.title}」？本机记录会一起删掉。`)) return;
        S.packs = S.packs.filter((p) => p.id !== pack.id);
        save();
        location.hash = '#/';
        render();
        toast('已删除');
        return;
      }
      return;
    }
    const partRow = event.target.closest('[data-open-part]');
    if (partRow) {
      location.hash = `#/p/${partRow.dataset.openPart}/part/${partRow.dataset.part}`;
      return;
    }
    const row = event.target.closest('[data-open]');
    if (row) location.hash = `#/p/${row.dataset.open}`;
  });

  document.addEventListener('submit', (event) => {
    const form = event.target.closest('form[data-form]');
    if (!form) return;
    event.preventDefault();
    const type = form.dataset.form;
    if (type === 'new') return createPack(form);
    const pack = findPack(form.dataset.id);
    if (!pack) return;
    if (type === 'add-part') return addPart(pack, form);
    if (type === 'ship') return ship(pack, form);
  });

  document.addEventListener('dragover', (event) => {
    const zone = event.target.closest('#dropzone');
    if (!zone) return;
    event.preventDefault();
    zone.classList.add('drag');
  });

  document.addEventListener('dragleave', (event) => {
    const zone = event.target.closest('#dropzone');
    if (zone) zone.classList.remove('drag');
  });

  document.addEventListener('drop', (event) => {
    const zone = event.target.closest('#dropzone');
    if (!zone) return;
    event.preventDefault();
    zone.classList.remove('drag');
    handleImportFiles(collectFromDrop(event.dataTransfer));
  });

  document.addEventListener('change', (event) => {
    const pick = event.target.closest('[data-action="edit-file"]');
    if (pick) {
      EDITOR.file = pick.value;
      EDITOR.draft = null;
      render();
      return;
    }
    const input = event.target.closest('[data-file-input]');
    if (input) handleImportFiles(collectFromInput(input));
  });

  document.addEventListener('input', (event) => {
    if (event.target.matches('[data-edit-draft]')) {
      EDITOR.draft = event.target.value;
      return;
    }
    if (event.target.id !== 'q') return;
    S.query = event.target.value;
    const root = $('#list-root');
    if (root) root.innerHTML = listBodyHTML();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = event.target.closest('[data-open]');
    if (!row || event.target !== row) return;
    event.preventDefault();
    location.hash = `#/p/${row.dataset.open}`;
  });

  window.addEventListener('hashchange', render);

  // ---------- init ----------
  load();
  let palette = 'ink';
  try {
    const chosen = new URLSearchParams(location.search).get('palette');
    if (chosen === 'paper' || chosen === 'ink' || chosen === 'graphite') palette = chosen;
  } catch { /* 忽略 */ }
  document.documentElement.dataset.palette = palette;
  document.documentElement.dataset.theme = 'light';
  // 调试钩子：给无头验证与手工排查用（不影响正常使用）
  window.__studio = {
    detect: detectFiles,
    preview(items) { IMPORT.items = items; IMPORT.target = 'new'; IMPORT.name = 'you/imported'; render(); },
    state() { return { EDITOR: { ...EDITOR }, packs: S.packs }; },
    yaml(id) { const pack = findPack(id); return pack ? yamlOf(pack) : ''; },
  };
  render();
})();