/* Packhub Studio v3 — producer workbench. No dependencies, no modules.
   方向：apps/packhub-studio/docs/design-review-v3.md
   合约：apps/packhub-studio/docs/redesign-spec-v3.md */
(function () {
  'use strict';

  const C = window.PH_COPY || {};
  const D = window.PH_DATA || { catalog: [], samples: [], labels: {} };
  const L = window.PH_LIB || {};
  const phIcon = typeof window.phIcon === 'function' ? window.phIcon : function () { return ''; };

  const HOSTS = [
    { id: 'dsh', name: 'dsh' },
    { id: 'claude-code', name: 'claude-code' },
    { id: 'codex', name: 'codex' },
    { id: 'opencode', name: 'opencode' }
  ];

  const TYPES = {
    skill: { label: '技能', icon: 'skill' },
    mcp: { label: '工具服务', icon: 'mcp' },
    knowledge: { label: '参考资料', icon: 'knowledge' },
    prompt: { label: '提示词', icon: 'prompt' },
    tool2: { label: '命令行工具', icon: 'tool2' },
    config: { label: '配置', icon: 'config' }
  };

  const STORE_KEY = 'packhub.studio.v3';
  const LEGACY_KEY = 'packhub.studio.v2';
  const TOKEN_RE = /^(tool|skill|content|config)\/[a-z][a-z0-9-]*@[1-9][0-9]*$/;
  const TOKEN_SCAN_RE = /\b(tool|skill|content|config)\/[a-z][a-z0-9-]*@[1-9][0-9]*/g;
  const SLUG_RE = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;
  const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
  const LABELS = D.labels || {};

  const S = {
    packs: [],
    samples: [],
    theme: 'light',
    route: { name: 'home', key: 'home' },
    lastKey: '',
    selected: null,
    editorPath: null,
    editorMode: 'edit',
    rehearsalHost: null,
    rehearsalResultHost: null,
    dryRehearsal: null,
    run: null,
    dialog: null,
    importState: null,
    confirm: null,
    saveTimer: 0,
    focusNext: null,
    home: { query: '', status: 'all' },
    wide: true,
    editorWide: true
  };

  /* ---------------------------------------------------------------- utilities */

  function t(key, fallback) {
    if (Object.prototype.hasOwnProperty.call(C, key)) {
      const flat = C[key];
      if (typeof flat === 'string' && flat.trim()) return flat;
    }
    let node = C;
    for (const part of String(key).split('.')) {
      if (!node || typeof node !== 'object' || !(part in node)) return fallback;
      node = node[part];
    }
    return typeof node === 'string' && node.trim() ? node : fallback;
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  let seq = 0;
  function uid(prefix) {
    seq += 1;
    return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + seq.toString(36) + Math.random().toString(36).slice(2, 5);
  }

  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function nowIso() { return new Date().toISOString(); }
  function delay(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

  function fmtRelative(iso) {
    const time = Date.parse(iso);
    if (Number.isNaN(time)) return '';
    const delta = Date.now() - time;
    if (delta < 60e3) return '刚刚';
    if (delta < 3600e3) return Math.max(1, Math.floor(delta / 60e3)) + ' 分钟前';
    if (delta < 86400e3) return Math.floor(delta / 3600e3) + ' 小时前';
    if (delta < 7 * 86400e3) return Math.floor(delta / 86400e3) + ' 天前';
    return new Date(time).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
  }

  function fmtDate(iso) {
    const time = Date.parse(iso);
    if (Number.isNaN(time)) return '';
    return new Date(time).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function slugify(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }

  function bumpPatch(version) {
    const m = String(version || '0.1.0').match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!m) return '0.1.0';
    return m[1] + '.' + m[2] + '.' + (Number(m[3]) + 1);
  }

  function uniqueSlugFrom(base, packs, ignoreId) {
    if (!base) return '';
    let candidate = 'you/' + base;
    let n = 2;
    while ((packs || []).some(function (pack) { return pack.id !== ignoreId && pack.slug === candidate; })) {
      candidate = 'you/' + base + '-' + n;
      n += 1;
    }
    return candidate;
  }

  function slugBase(title, sourceSlug) {
    return slugify(title) || slugify(String(sourceSlug || '').split('/').pop()) || '';
  }

  function uniqueSlug(title, packs, ignoreId) {
    const base = slugify(title);
    if (base) return uniqueSlugFrom(base, packs, ignoreId);
    let n = 1;
    let candidate = 'you/pack-' + n;
    while ((packs || []).some(function (pack) { return pack.id !== ignoreId && pack.slug === candidate; })) {
      n += 1;
      candidate = 'you/pack-' + n;
    }
    return candidate;
  }

  function hostName(id) {
    const found = HOSTS.filter(function (host) { return host.id === id; })[0];
    return found ? found.name : id;
  }

  function typeLabel(type) { return (TYPES[type] || TYPES.knowledge).label; }
  function typeIcon(type) { return (TYPES[type] || TYPES.knowledge).icon; }

  function tokenLabel(token, pack) {
    const known = LABELS[token];
    if (known) return known;
    const resource = ((pack && pack.resources) || []).filter(function (item) {
      return (item.provides || []).indexOf(token) >= 0;
    })[0];
    if (resource && (resource.label || resource.name)) return resource.label || resource.name;
    const tail = String(token || '').split('/')[1] || token || '';
    return tail.split('@')[0];
  }

  function findPack(id) {
    return S.packs.filter(function (pack) { return pack.id === id; })[0] ||
      S.samples.filter(function (pack) { return pack.id === id; })[0] || null;
  }

  function currentPack() { return S.route.id ? findPack(S.route.id) : null; }

  function isWide() { return window.matchMedia('(min-width: 1000px)').matches; }
  function isEditorWide() { return window.matchMedia('(min-width: 900px)').matches; }
  function isNarrow() { return window.matchMedia('(max-width: 720px)').matches; }

  function resourceById(pack, instanceId) {
    return (pack.resources || []).filter(function (resource) { return resource.instanceId === instanceId; })[0] || null;
  }

  function revisionsOf(resource) {
    return resource && resource.revisions ? Object.keys(resource.revisions).sort() : [];
  }

  function revisionCount(pack) {
    return (pack.resources || []).reduce(function (total, resource) {
      return total + revisionsOf(resource).length;
    }, 0);
  }

  function effectiveContent(resource, path) {
    if (!resource) return '';
    const revision = resource.revisions && resource.revisions[path];
    if (revision) return revision.after;
    const file = (resource.files || []).filter(function (item) { return item.path === path; })[0];
    return file ? file.content : '';
  }

  function originalContent(resource, path) {
    if (!resource) return '';
    const file = (resource.files || []).filter(function (item) { return item.path === path; })[0];
    return file ? file.content : '';
  }

  function lineDelta(before, after) {
    const a = String(before == null ? '' : before).split('\n');
    const b = String(after == null ? '' : after).split('\n');
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
    let endA = a.length - 1;
    let endB = b.length - 1;
    while (endA >= start && endB >= start && a[endA] === b[endB]) { endA -= 1; endB -= 1; }
    return { del: Math.max(0, endA - start + 1), add: Math.max(0, endB - start + 1) };
  }

  function diffLines(before, after) {
    const a = String(before == null ? '' : before).split('\n');
    const b = String(after == null ? '' : after).split('\n');
    const n = a.length;
    const m = b.length;
    const dp = [];
    for (let i = 0; i <= n; i += 1) dp.push(new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { out.push({ type: 'eq', text: a[i] }); i += 1; j += 1; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: a[i] }); i += 1; }
      else { out.push({ type: 'add', text: b[j] }); j += 1; }
    }
    while (i < n) { out.push({ type: 'del', text: a[i] }); i += 1; }
    while (j < m) { out.push({ type: 'add', text: b[j] }); j += 1; }
    return out;
  }

  function changeMap(before, after) {
    const lines = diffLines(before, after);
    const marks = {};
    let newNo = 0;
    let pendingDel = false;
    lines.forEach(function (line) {
      if (line.type === 'eq') {
        newNo += 1;
        pendingDel = false;
      } else if (line.type === 'del') {
        pendingDel = true;
      } else {
        newNo += 1;
        marks[newNo] = pendingDel ? 'change' : 'add';
        pendingDel = false;
      }
    });
    return marks;
  }

  /* ---------------------------------------------------------------- identity + state */

  function contentHashOf(pack) { return L.contentHashOf ? L.contentHashOf(pack) : ''; }
  function stateHashOf(pack) { return L.stateHashOf ? L.stateHashOf(pack) : ''; }
  function planHashOf(pack, host) { return L.planHashOf ? L.planHashOf(pack, host) : ''; }

  function rehearsalOf(pack, host) {
    return (pack.rehearsals && pack.rehearsals[host]) || null;
  }

  function freshRehearsal(pack, host) {
    const rehearsal = rehearsalOf(pack, host);
    if (!rehearsal || !rehearsal.ok || rehearsal.legacy) return null;
    return rehearsal.contentHash === contentHashOf(pack) ? rehearsal : null;
  }

  function freshHosts(pack) {
    return (pack.hosts || []).filter(function (host) { return !!freshRehearsal(pack, host); });
  }

  function staleHosts(pack) {
    const hash = contentHashOf(pack);
    return Object.keys(pack.rehearsals || {}).filter(function (host) {
      const rehearsal = pack.rehearsals[host];
      return rehearsal && rehearsal.ok && rehearsal.contentHash !== hash;
    });
  }

  function isDirty(pack) {
    return !!(pack.submitted && pack.submitted.stateHash !== stateHashOf(pack));
  }

  function statusOf(pack) {
    if (pack.submitted) {
      return isDirty(pack)
        ? { key: 'dirty', label: t('status.dirty', '有未交改动'), tone: 'warn' }
        : { key: 'handed', label: t('status.handed', '已交'), tone: 'ok' };
    }
    const fresh = freshHosts(pack);
    if (fresh.length && fresh.length === (pack.hosts || []).length) {
      return { key: 'rehearsed', label: t('status.rehearsed', '已排'), tone: 'ok' };
    }
    if (staleHosts(pack).length) return { key: 'stale', label: t('status.stale', '需重排'), tone: 'warn' };
    return { key: 'draft', label: t('status.draft', '草稿'), tone: 'draft' };
  }

  function statusPill(pack) {
    const status = statusOf(pack);
    return '<span class="status-pill status-pill--' + status.tone + '" data-testid="status-pill">' + esc(status.label) + '</span>';
  }

  function hostChips(pack, fresh) {
    const ok = fresh || freshHosts(pack);
    return (pack.hosts || []).map(function (host) {
      const isOk = ok.indexOf(host) >= 0;
      return '<span class="chip chip--host' + (isOk ? ' chip--ok' : '') + '">' +
        (isOk ? phIcon('check') : '') + esc(host) + '</span>';
    }).join('');
  }

  function nextAction(pack) {
    const id = encodeURIComponent(pack.id);
    if (!(pack.resources || []).length) {
      return { label: t('next.addFirst', '加第一个资源'), href: '#/pack/' + id, action: 'import-open' };
    }
    const fresh = freshHosts(pack);
    if (fresh.length < (pack.hosts || []).length) {
      return { label: t('next.rehearse', '去排练'), href: '#/pack/' + id + '/rehearse' };
    }
    if (!pack.submitted) {
      return { label: t('next.handoff', '去交'), href: '#/pack/' + id + '/handoff' };
    }
    if (isDirty(pack)) {
      return { label: t('next.handoffNew', '交新版本'), href: '#/pack/' + id + '/handoff' };
    }
    return { label: t('next.viewHandoff', '查看登记'), href: '#/pack/' + id + '/handoff' };
  }

  function canHandoff(pack) {
    const fresh = freshHosts(pack);
    return fresh.length > 0 && fresh.length === (pack.hosts || []).length;
  }

  /* ---------------------------------------------------------------- persistence */

  function save() {
    clearTimeout(S.saveTimer);
    S.saveTimer = setTimeout(saveNow, 180);
  }

  function saveNow() {
    clearTimeout(S.saveTimer);
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        version: 3,
        theme: S.theme,
        packs: S.packs,
        home: { query: S.home.query, status: S.home.status }
      }));
    } catch (error) {
      /* localStorage can be unavailable on locked-down file:// setups. */
    }
  }

  function sanitizeResource(resource) {
    if (!resource || !resource.id) return null;
    return {
      instanceId: resource.instanceId || uid('r'),
      id: String(resource.id),
      name: resource.name || resource.id,
      label: resource.label || resource.name || resource.id,
      type: TYPES[resource.type] ? resource.type : 'knowledge',
      summary: resource.summary || '',
      source: resource.source || { kind: 'local', label: '本机', ref: 'local:' + (resource.name || resource.id), pinned: '' },
      license: resource.license || '',
      files: Array.isArray(resource.files) ? resource.files.filter(function (file) { return file && file.path; }).map(function (file) {
        return { path: String(file.path), content: String(file.content == null ? '' : file.content) };
      }) : [],
      provides: Array.isArray(resource.provides) ? resource.provides.filter(Boolean) : [],
      needs: Array.isArray(resource.needs) ? resource.needs.filter(Boolean) : [],
      revisions: resource.revisions && typeof resource.revisions === 'object' ? resource.revisions : {},
      importedAt: resource.importedAt || nowIso()
    };
  }

  function sanitizePack(pack, sample) {
    if (!pack || typeof pack !== 'object' || !pack.id) return null;
    const resources = (Array.isArray(pack.resources) ? pack.resources : []).map(sanitizeResource).filter(Boolean);
    const hostList = Array.isArray(pack.hosts) && pack.hosts.length
      ? pack.hosts.filter(function (host) { return HOSTS.some(function (item) { return item.id === host; }); })
      : ['dsh'];
    return {
      id: String(pack.id),
      sample: !!sample,
      title: pack.title || '未命名包',
      slug: pack.slug || 'you/untitled',
      promise: pack.promise || '',
      version: pack.version || '0.1.0',
      license: pack.license || 'MIT',
      hosts: hostList.length ? hostList : ['dsh'],
      createdAt: pack.createdAt || nowIso(),
      updatedAt: pack.updatedAt || pack.createdAt || nowIso(),
      resources: resources,
      verify: Array.isArray(pack.verify) ? pack.verify.filter(function (item) { return item && item.type && item.run; }) : [],
      rehearsals: pack.rehearsals && typeof pack.rehearsals === 'object' ? pack.rehearsals : {},
      submitted: pack.submitted && typeof pack.submitted === 'object' ? pack.submitted : null
    };
  }

  function loadState() {
    let stored = null;
    let legacy = null;
    try { stored = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (error) { stored = null; }
    try { legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null'); } catch (error) { legacy = null; }

    if (stored && stored.theme === 'dark') S.theme = 'dark';
    else if (stored && stored.theme === 'light') S.theme = 'light';
    else S.theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

    if (stored && Array.isArray(stored.packs)) {
      S.packs = stored.packs.map(function (pack) { return sanitizePack(pack, false); }).filter(Boolean);
    } else if (legacy && Array.isArray(legacy.packs)) {
      S.packs = legacy.packs.map(function (pack) {
        const migrated = sanitizePack(pack, false);
        if (!migrated) return null;
        const oldProofs = (pack && pack.proofs && typeof pack.proofs === 'object') ? pack.proofs : {};
        migrated.rehearsals = {};
        Object.keys(oldProofs).forEach(function (host) {
          const proof = oldProofs[host];
          if (!proof || typeof proof !== 'object') return;
          migrated.rehearsals[host] = {
            host: host,
            ok: !!proof.ok,
            ranAt: proof.ranAt || '',
            contentHash: 'legacy',
            planHash: proof.planFingerprint || '',
            checks: Array.isArray(proof.checks) ? proof.checks : [],
            outcomes: Array.isArray(proof.outcomes) ? proof.outcomes : [],
            steps: [],
            env: { runtime: 'packhub-studio-v2', platform: '', arch: '' },
            legacy: true
          };
        });
        migrated.submitted = null;
        return migrated;
      }).filter(Boolean);
      if (S.packs.length) {
        setTimeout(function () { toast(t('migrate.legacy', '旧版数据已迁移；旧的排练和发布记录不能沿用，需要重排。')); }, 400);
      }
    }

    if (stored && stored.home && typeof stored.home === 'object') {
      if (typeof stored.home.query === 'string') S.home.query = stored.home.query;
      if (['all', 'draft', 'rehearsed', 'handed', 'dirty'].indexOf(stored.home.status) >= 0) S.home.status = stored.home.status;
    }
  }

  function hydrateSamples() {
    S.samples = (Array.isArray(D.samples) ? D.samples : []).map(function (sample) {
      const pack = sanitizePack(sample, true);
      if (!pack) return null;
      pack.sample = true;
      Object.keys(pack.rehearsals || {}).forEach(function (host) {
        const rehearsal = pack.rehearsals[host];
        if (!rehearsal) return;
        if (rehearsal.ok && !rehearsal.legacy) {
          rehearsal.contentHash = L.contentHashOf ? L.contentHashOf(pack) : rehearsal.contentHash;
          rehearsal.planHash = L.planHashOf ? L.planHashOf(pack, host) : rehearsal.planHash;
        }
      });
      return pack;
    }).filter(Boolean);
  }

  /* ---------------------------------------------------------------- router + chrome */

  function parseRoute() {
    const raw = (location.hash || '#/').replace(/^#\/?/, '');
    const parts = raw.split('/').filter(Boolean).map(function (part) {
      try { return decodeURIComponent(part); } catch (error) { return part; }
    });
    if (!parts.length) return { name: 'home', key: 'home' };
    if (parts[0] === 'pack' && parts[1]) {
      const id = parts[1];
      if (parts[2] === 'content' && parts[3]) {
        return { name: 'editor', id: id, rid: parts[3], key: 'editor:' + id + ':' + parts[3] };
      }
      if (parts[2] === 'rehearse' || parts[2] === 'proof') {
        return { name: 'workspace', id: id, mode: 'rehearse', key: 'pack:' + id + ':rehearse' };
      }
      if (parts[2] === 'handoff' || parts[2] === 'ship') {
        return { name: 'workspace', id: id, mode: 'handoff', key: 'pack:' + id + ':handoff' };
      }
      return { name: 'workspace', id: id, mode: 'write', key: 'pack:' + id + ':write' };
    }
    if (parts[0] === 'sample' && parts[1]) {
      const id = parts[1];
      if (parts[2] === 'rehearse' || parts[2] === 'proof') {
        return { name: 'sample', id: id, mode: 'rehearse', key: 'sample:' + id + ':rehearse' };
      }
      return { name: 'sample', id: id, mode: 'write', key: 'sample:' + id + ':write' };
    }
    return { name: 'home', key: 'home' };
  }

  function canonicalHash() {
    const raw = (location.hash || '').replace(/^#\/?/, '');
    const parts = raw.split('/').filter(Boolean);
    if (parts[0] !== 'pack' || !parts[1]) return null;
    const id = parts[1];
    if (parts[2] === 'proof') return '#/pack/' + encodeURIComponent(id) + '/rehearse';
    if (parts[2] === 'ship') return '#/pack/' + encodeURIComponent(id) + '/handoff';
    if (parts[2] === 'write') return '#/pack/' + encodeURIComponent(id);
    return null;
  }

  function go(hash) {
    if (location.hash === hash) applyRoute();
    else location.hash = hash;
  }

  function applyRoute() {
    if (S.run) { S.run.cancelled = true; S.run = null; }
    closeDialog();
    clearToasts();
    saveNow();
    const canonical = canonicalHash();
    if (canonical) history.replaceState(null, '', canonical);
    S.route = parseRoute();
    if (S.route.name !== 'editor') S.editorMode = 'edit';
    S.selected = null;
    S.rehearsalHost = null;
    S.rehearsalResultHost = null;
    render();
  }

  function setCrumb(pack, route) {
    const crumb = document.getElementById('crumb');
    if (!crumb) return;
    if (!pack) { crumb.textContent = ''; return; }
    let suffix = '';
    if (route.mode === 'rehearse') suffix = t('mode.rehearse', '排练');
    if (route.mode === 'handoff') suffix = t('mode.handoff', '交');
    if (route.name === 'editor') {
      const resource = resourceById(pack, route.rid);
      suffix = resource ? resource.name : t('editor.title', '内容');
    }
    crumb.textContent = pack.title + (suffix ? ' / ' + suffix : '');
  }

  function updateChrome() {
    const mark = document.getElementById('brandMark');
    if (mark) mark.innerHTML = phIcon('mark');
    const themeButton = document.getElementById('themeToggle');
    const themeIcon = document.getElementById('themeIcon');
    if (themeIcon) themeIcon.innerHTML = phIcon(S.theme === 'dark' ? 'sun' : 'moon');
    if (themeButton) {
      themeButton.setAttribute('aria-label', S.theme === 'dark' ? '切换到浅色模式' : '切换到深色模式');
      themeButton.setAttribute('title', S.theme === 'dark' ? '浅色' : '深色');
    }
    document.documentElement.dataset.theme = S.theme;
  }

  function render() {
    updateChrome();
    const route = S.route;
    const pack = route.id ? findPack(route.id) : null;
    if (route.name !== 'home' && !pack) {
      location.hash = '#/';
      return;
    }
    let html = '';
    if (route.name === 'home') html = renderHome();
    else if (route.name === 'editor') html = renderEditorView(pack);
    else if (route.name === 'sample') html = renderPack(pack, route.mode, true);
    else html = renderPack(pack, route.mode || 'write', false);

    const main = document.getElementById('main');
    main.innerHTML = html;
    setCrumb(pack, route);
    document.title = pack ? pack.title + ' · Packhub Studio' : 'Packhub Studio';
    updateChrome();
    if (S.focusNext) {
      const target = $(S.focusNext);
      S.focusNext = null;
      if (target) target.focus({ preventScroll: true });
    }
    if (route.key !== S.lastKey) {
      S.lastKey = route.key;
      window.scrollTo(0, 0);
      requestAnimationFrame(function () { main.focus({ preventScroll: true }); });
    }
  }

  /* ---------------------------------------------------------------- home */

  function visiblePacks() {
    let packs = S.packs.slice();
    const query = S.home.query.trim().toLowerCase();
    if (query) {
      packs = packs.filter(function (pack) {
        const show = L.showOf ? L.showOf(pack, LABELS) : { steps: [] };
        return [
          pack.title, pack.promise, pack.slug,
          (pack.hosts || []).join(' '),
          (show.steps || []).map(function (step) { return step.title; }).join(' '),
          (pack.resources || []).map(function (resource) { return resource.name + ' ' + (resource.label || ''); }).join(' ')
        ].join(' ').toLowerCase().indexOf(query) >= 0;
      });
    }
    if (S.home.status !== 'all') {
      packs = packs.filter(function (pack) { return statusOf(pack).key === S.home.status; });
    }
    return packs.sort(function (a, b) { return Date.parse(b.updatedAt) - Date.parse(a.updatedAt); });
  }

  function sortedPacks() {
    return S.packs.slice().sort(function (a, b) { return Date.parse(b.updatedAt) - Date.parse(a.updatedAt); });
  }

  function renderHome() {
    const hasPacks = S.packs.length > 0;
    const visible = visiblePacks();
    const recent = sortedPacks()[0];
    const samples = S.samples;
    return '<section class="home" data-testid="home">' +
      '<header class="hero">' +
        '<p class="eyebrow">' + esc(t('home.eyebrow', '你的作品集')) + '</p>' +
        '<h1 class="display">' + esc(t('home.title', '你的包')) + '</h1>' +
        '<p class="lede">' + esc(t('home.lede', '一个包就是一次交付：它让 agent 多会做什么、装到哪、排过没有。')) + '</p>' +
        '<div class="hero-actions">' +
          (hasPacks
            ? '<button class="btn btn--primary" type="button" data-action="new-pack" data-testid="new-pack">' + phIcon('plus') + '<span>' + esc(t('home.newPack', '新建包')) + '</span></button>'
            : '<a class="btn btn--primary" href="#examples" data-action="scroll-examples">' + esc(t('home.emptyCta', '先看一个例子')) + '</a>' +
              '<button class="btn" type="button" data-action="new-pack" data-testid="new-pack">' + esc(t('home.emptyStart', '从空白开始')) + '</button>') +
        '</div>' +
      '</header>' +
      (hasPacks ? renderContinue(recent) : '') +
      (hasPacks && S.packs.length > 1 ? '<section class="section" data-testid="pack-list" aria-labelledby="yourPacksTitle">' +
        '<div class="section-head"><div><h2 class="section-title" id="yourPacksTitle">' + esc(t('home.yourPacks', '你的包')) + '</h2>' +
        '<p class="section-note">' + esc(t('home.yourPacksNote', '按最近修改排。')) + '</p></div></div>' +
        (S.packs.length >= 4 ? portfolioBar() : '') +
        '<div id="packList">' + packListHTML(visible) + '</div>' +
      '</section>' : '') +
      (hasPacks ? '' : '<section class="empty empty--home" data-testid="home-empty">' +
        '<h2>' + esc(t('home.emptyTitle', '还没有包')) + '</h2>' +
        '<p>' + esc(t('home.emptyNext', '先看一个完整的包怎么走，或者从空白开始。')) + '</p>' +
      '</section>') +
      (samples.length ? '<section class="section examples" id="examples" aria-labelledby="examplesTitle">' +
        '<div class="section-head"><div><h2 class="section-title" id="examplesTitle">' + esc(t('home.examplesTitle', '示例')) + '</h2>' +
        '<p class="section-note">' + esc(t('home.examplesLede', '只读。看结构，复制一份就能改。')) + '</p></div></div>' +
        '<div class="sample-list">' + samples.map(sampleCard).join('') + '</div>' +
      '</section>' : '') +
      '<footer class="page-foot">' +
        '<span class="muted">' + esc(t('home.footer', '演示数据只保存在这台机器。')) + '</span>' +
        '<button class="link-btn" type="button" data-action="reset-demo">' + esc(t('home.reset', '重置演示数据')) + '</button>' +
      '</footer>' +
    '</section>';
  }

  function renderContinue(pack) {
    const action = nextAction(pack);
    return '<section class="continue" data-testid="continue-card" aria-labelledby="continueTitle">' +
      '<h2 class="section-title" id="continueTitle">' + esc(t('home.continue', '继续')) + '</h2>' +
      '<a class="continue-card" href="' + esc(action.href) + '">' +
        '<div class="continue-main">' +
          '<span class="continue-kicker">' + esc(t('home.continueKicker', '上次写到')) + ' · ' + esc(fmtRelative(pack.updatedAt)) + '</span>' +
          '<span class="continue-name">' + esc(pack.title) + '</span>' +
          '<span class="continue-promise">' + esc(pack.promise || t('workspace.promiseFallback', '还没写承诺。')) + '</span>' +
          '<span class="continue-meta">' + statusPill(pack) + '<span class="muted mono">' + esc(pack.slug) + '</span></span>' +
        '</div>' +
        '<span class="continue-side"><span class="continue-next">' + esc(action.label) + phIcon('chevronRight') + '</span></span>' +
      '</a>' +
    '</section>';
  }

  function portfolioBar() {
    return '<div class="portfolio-bar" data-testid="portfolio-bar">' +
      '<label class="portfolio-search">' + phIcon('search') +
        '<input class="input input--search" type="search" id="homeSearch" aria-label="' + esc(t('home.searchLabel', '搜索包')) + '" placeholder="' + esc(t('home.searchPlaceholder', '搜索包')) + '" value="' + esc(S.home.query) + '">' +
      '</label>' +
      '<select class="select" id="homeStatus" aria-label="' + esc(t('home.filterStatus', '按状态筛选')) + '">' +
        [['all', t('home.filterAll', '全部状态')], ['draft', t('status.draft', '草稿')], ['rehearsed', t('status.rehearsed', '已排')], ['handed', t('status.handed', '已交')], ['dirty', t('status.dirty', '有未交改动')]]
          .map(function (item) { return '<option value="' + item[0] + '"' + (S.home.status === item[0] ? ' selected' : '') + '>' + esc(item[1]) + '</option>'; }).join('') +
      '</select>' +
    '</div>';
  }

  function packListHTML(packs) {
    if (!packs.length) {
      return '<div class="empty empty--filtered" data-testid="home-filtered-empty">' +
        '<p>' + esc(t('home.filtered', '没有匹配的包。换一个搜索词，或者清掉筛选。')) + '</p>' +
        '<button class="btn btn--sm" type="button" data-action="clear-home-filters">' + esc(t('home.clearFilters', '清除筛选')) + '</button>' +
      '</div>';
    }
    return '<ul class="pack-list">' + packs.map(packRow).join('') + '</ul>';
  }

  function showSummary(pack) {
    const show = L.showOf ? L.showOf(pack, LABELS) : { steps: [] };
    const steps = (show.steps || []).map(function (step) { return step.title; });
    if (!steps.length) return t('home.noShow', '还没有走位。');
    const head = steps.slice(0, 2).join(' · ');
    return steps.length > 2 ? head + ' …' : head;
  }

  function packRow(pack) {
    const status = statusOf(pack);
    return '<li class="pack-row" data-testid="pack-row">' +
      '<a class="pack-row-link" href="#/pack/' + encodeURIComponent(pack.id) + '">' +
        '<span class="pack-row-main">' +
          '<span class="pack-row-name">' + esc(pack.title) + '</span>' +
          '<span class="pack-row-promise">' + esc(pack.promise || t('workspace.promiseFallback', '还没写承诺。')) + '</span>' +
        '</span>' +
      '</a>' +
      '<span class="pack-row-preview">' + esc(showSummary(pack)) + '</span>' +
      '<span class="pack-row-side">' +
        '<span class="status-pill status-pill--' + status.tone + '">' + esc(status.label) + '</span>' +
        '<span class="host-row">' + hostChips(pack) + '</span>' +
        '<span class="muted">' + esc(fmtRelative(pack.updatedAt)) + '</span>' +
      '</span>' +
      '<a class="pack-row-open" href="#/pack/' + encodeURIComponent(pack.id) + '">' + esc(t('common.open', '打开')) + phIcon('chevronRight') + '</a>' +
    '</li>';
  }

  function sampleNote(pack) {
    if (pack.note) return pack.note;
    let note = '';
    if (pack.id === 'sample-doc-review') note = t('home.exampleDocNote', '一个完整的包：有改动、有排练记录。');
    else if (pack.id === 'sample-writing') note = t('home.exampleWritingNote', '故意缺一个提供者，用来看排练失败。');
    if (note.indexOf(pack.title + ' · ') === 0) note = note.slice((pack.title + ' · ').length);
    if (note) return note;
    const show = L.showOf ? L.showOf(pack, LABELS) : { gaps: [] };
    if (show.gaps && show.gaps.length) return t('sample.failNote', '故意缺一个提供者，用来看排练失败。');
    if (freshHosts(pack).length) return t('sample.passNote', '一个完整的包：有改动、有排练记录。');
    return t('sample.structureNote', '看结构，也看它缺什么。');
  }

  function sampleCard(pack) {
    return '<a class="sample-card" href="#/sample/' + encodeURIComponent(pack.id) + '" data-testid="sample-card">' +
      '<span class="sample-card-head"><span class="sample-card-name">' + esc(pack.title) + '</span>' +
        '<span class="chip chip--sample">' + esc(t('sample.readonly', '示例 · 只读')) + '</span></span>' +
      '<span class="sample-card-promise">' + esc(pack.promise) + '</span>' +
      '<span class="sample-card-note">' + esc(sampleNote(pack)) + '</span>' +
      '<span class="sample-card-foot">' + '<span class="host-row">' + hostChips(pack) + '</span>' +
        '<span class="muted">' + esc(fmtRelative(pack.updatedAt)) + '</span></span>' +
    '</a>';
  }

  /* ---------------------------------------------------------------- new pack + edit pack */

  function newPackDialog() {
    const hostChecks = HOSTS.map(function (host) {
      return '<label class="check"><input type="checkbox" name="hosts" value="' + esc(host.id) + '"' + (host.id === 'dsh' ? ' checked' : '') + '><span>' + esc(host.name) + '</span></label>';
    }).join('');
    const body = '<form class="form" id="newPackForm" data-form="new-pack" novalidate>' +
      '<div class="field"><label class="field-label" for="npTitle">' + esc(t('newPack.name', '名字')) + '</label>' +
        '<input class="input" id="npTitle" name="title" autocomplete="off" autofocus placeholder="' + esc(t('newPack.namePlaceholder', '给这个包起个名字')) + '">' +
        '<p class="field-hint">' + esc(t('newPack.nameHint', '作者看到的名字，随时能改。')) + '</p></div>' +
      '<div class="field"><label class="field-label" for="npPromise">' + esc(t('newPack.promise', '一句话承诺')) + '</label>' +
        '<input class="input" id="npPromise" name="promise" autocomplete="off" placeholder="' + esc(t('newPack.promisePlaceholder', '它让 agent 多会做什么')) + '">' +
        '<p class="field-hint">' + esc(t('newPack.promiseHint', '说清结果，不写机制。')) + '</p></div>' +
      '<div class="field"><span class="field-label">' + esc(t('newPack.hosts', '给谁用')) + '</span><div class="check-row">' + hostChecks + '</div>' +
        '<p class="field-hint">' + esc(t('newPack.hostsHint', '至少一个。装到哪，就在哪排。')) + '</p></div>' +
      '<div class="field"><label class="field-label" for="npSlug">' + esc(t('newPack.slug', '标识')) + '</label>' +
        '<input class="input mono" id="npSlug" name="slug" autocomplete="off" value="' + esc(uniqueSlug('', S.packs)) + '" placeholder="you/your-pack">' +
        '<p class="field-hint">' + esc(t('newPack.slugHint', '会出现在安装指令里；中文名字可以用默认，之后再改。')) + '</p></div>' +
    '</form>';
    openDialog({
      title: t('newPack.title', '新建一个包'),
      sub: t('newPack.sub', '先写下它为什么存在，内容之后再加。'),
      body: body,
      foot: '<span class="grow"></span><button class="btn btn--quiet" type="button" data-close>' + esc(t('common.cancel', '取消')) + '</button>' +
        '<button class="btn btn--primary" type="submit" form="newPackForm" data-testid="new-pack-submit">' + esc(t('newPack.submit', '创建')) + '</button>',
      onMount: function (dialog) {
        const title = $('#npTitle', dialog);
        const slug = $('#npSlug', dialog);
        let touched = false;
        if (slug) slug.addEventListener('input', function () { touched = true; });
        if (title) title.addEventListener('input', function () {
          if (!touched && slug) slug.value = uniqueSlug(title.value, S.packs);
        });
      }
    });
  }

  function createPack(form) {
    const title = (form.querySelector('#npTitle').value || '').trim();
    const promise = (form.querySelector('#npPromise').value || '').trim();
    const hosts = $$('input[name="hosts"]:checked', form).map(function (input) { return input.value; });
    let slug = (form.querySelector('#npSlug').value || '').trim();
    if (!title) { setFormError(form, t('newPack.errName', '给它一个名字。')); return; }
    if (!promise) { setFormError(form, t('newPack.errPromise', '写一句它让 agent 多会做什么。')); return; }
    if (!hosts.length) { setFormError(form, t('newPack.errHosts', '至少选一个宿主。')); return; }
    if (!SLUG_RE.test(slug)) { setFormError(form, t('newPack.errSlug', '标识要像 owner/name，小写字母、数字、连字符；中文名字请补一个英文标识。')); return; }
    if (S.packs.some(function (pack) { return pack.slug === slug; })) {
      setFormError(form, t('newPack.errSlugTaken', '这个标识已经有人在用了。'));
      return;
    }
    const pack = {
      id: uid('pack'), sample: false, title: title, slug: slug, promise: promise,
      version: '0.1.0', license: 'MIT', hosts: hosts,
      createdAt: nowIso(), updatedAt: nowIso(),
      resources: [], verify: [], rehearsals: {}, submitted: null
    };
    S.packs.push(pack);
    saveNow();
    closeDialog();
    go('#/pack/' + encodeURIComponent(pack.id));
    toast(t('newPack.created', '建好了。'));
  }

  function editPackDialog(pack) {
    if (pack.sample) return;
    const hostChecks = HOSTS.map(function (host) {
      return '<label class="check"><input type="checkbox" name="hosts" value="' + esc(host.id) + '"' + ((pack.hosts || []).indexOf(host.id) >= 0 ? ' checked' : '') + '><span>' + esc(host.name) + '</span></label>';
    }).join('');
    const body = '<form class="form" id="editPackForm" data-form="edit-pack" novalidate>' +
      '<div class="field"><label class="field-label" for="epTitle">' + esc(t('newPack.name', '名字')) + '</label><input class="input" id="epTitle" name="title" autofocus value="' + esc(pack.title) + '"></div>' +
      '<div class="field"><label class="field-label" for="epPromise">' + esc(t('newPack.promise', '一句话承诺')) + '</label><input class="input" id="epPromise" name="promise" value="' + esc(pack.promise) + '"></div>' +
      '<div class="field"><label class="field-label" for="epSlug">' + esc(t('newPack.slug', '标识')) + '</label><input class="input mono" id="epSlug" name="slug" value="' + esc(pack.slug) + '"><p class="field-hint">' + esc(t('newPack.slugHint', 'owner/name，小写连字符。')) + '</p></div>' +
      '<div class="field"><span class="field-label">' + esc(t('newPack.hosts', '给谁用')) + '</span><div class="check-row">' + hostChecks + '</div></div>' +
      '<div class="field"><label class="field-label" for="epLicense">' + esc(t('newPack.license', '许可证')) + '</label><select class="select" id="epLicense" name="license">' +
        ['MIT', 'Apache-2.0', 'UNLICENSED'].map(function (value) { return '<option value="' + value + '"' + (pack.license === value ? ' selected' : '') + '>' + value + '</option>'; }).join('') +
      '</select><p class="field-hint">' + esc(t('newPack.licenseHint', '改许可证会让旧排练失效。')) + '</p></div>' +
    '</form>';
    openDialog({
      title: t('packInfo.title', '包信息'),
      body: body,
      foot: '<span class="grow"></span><button class="btn btn--quiet" type="button" data-close>' + esc(t('common.cancel', '取消')) + '</button>' +
        '<button class="btn btn--primary" type="submit" form="editPackForm">' + esc(t('common.save', '保存')) + '</button>'
    });
  }

  function updatePack(form, pack) {
    const title = (form.querySelector('#epTitle').value || '').trim();
    const promise = (form.querySelector('#epPromise').value || '').trim();
    const slug = (form.querySelector('#epSlug').value || '').trim();
    const hosts = $$('input[name="hosts"]:checked', form).map(function (input) { return input.value; });
    const license = form.querySelector('#epLicense').value;
    if (!title) { setFormError(form, t('newPack.errName', '给它一个名字。')); return; }
    if (!promise) { setFormError(form, t('newPack.errPromise', '写一句它让 agent 多会做什么。')); return; }
    if (!hosts.length) { setFormError(form, t('newPack.errHosts', '至少选一个宿主。')); return; }
    if (!SLUG_RE.test(slug)) { setFormError(form, t('newPack.errSlug', '标识要像 owner/name，小写字母、数字、连字符；中文名字请补一个英文标识。')); return; }
    if (S.packs.some(function (item) { return item.id !== pack.id && item.slug === slug; })) {
      setFormError(form, t('newPack.errSlugTaken', '这个标识已经有人在用了。'));
      return;
    }
    pack.title = title;
    pack.promise = promise;
    pack.slug = slug;
    pack.hosts = hosts;
    pack.license = license;
    pack.updatedAt = nowIso();
    saveNow();
    closeDialog();
    render();
    toast(t('packInfo.saved', '已保存。'));
  }

  /* ---------------------------------------------------------------- pack shell */

  function renderPack(pack, mode, sample) {
    const safeMode = sample && mode === 'handoff' ? 'write' : mode;
    const body = safeMode === 'rehearse'
      ? rehearsalView(pack, sample)
      : safeMode === 'handoff'
        ? handoffView(pack)
        : writeView(pack, sample);
    return '<section class="workspace" data-testid="workspace">' +
      packHead(pack, safeMode, sample) +
      '<div class="workspace-body">' + body + '</div>' +
    '</section>';
  }

  function packHead(pack, mode, sample) {
    const status = statusOf(pack);
    const stale = staleHosts(pack);
    return '<header class="pack-head">' +
      '<div class="pack-head-top">' +
        '<a class="back-link" href="#/">' + phIcon('chevronLeft') + '<span>' + esc(t('workspace.back', '返回')) + '</span></a>' +
        (!sample ? moreMenu() : '<span class="chip chip--sample">' + esc(t('workspace.readOnly', '只读')) + '</span>') +
      '</div>' +
      '<div class="pack-title-row">' +
        '<div class="pack-title-main">' +
          '<h1 class="pack-title" data-testid="pack-title" tabindex="-1">' + esc(pack.title) + '</h1>' +
          (sample ? '<span class="status-pill status-pill--sample">' + esc(t('workspace.samplePill', '示例')) + '</span>' : statusPill(pack)) +
        '</div>' +
      '</div>' +
      '<p class="promise" data-testid="promise">' + esc(pack.promise || t('workspace.promiseFallback', '还没写承诺。')) + '</p>' +
      '<div class="pack-meta">' +
        '<span class="mono">' + esc(pack.slug) + '</span>' +
        '<span class="meta-dot" aria-hidden="true">·</span>' +
        '<span class="mono">v' + esc(pack.version) + '</span>' +
        '<span class="meta-dot" aria-hidden="true">·</span>' +
        '<span class="host-row">' + hostChips(pack) + '</span>' +
        '<span class="meta-dot" aria-hidden="true">·</span>' +
        '<span class="muted">' + esc(t('workspace.meta', '最近修改')) + ' ' + esc(fmtRelative(pack.updatedAt)) + '</span>' +
        (stale.length ? '<span class="stale-note">' + phIcon('alert') + esc(t('workspace.stale', '内容改过，上次排练不算数。')) + '</span>' : '') +
      '</div>' +
      modeNav(pack, mode, sample) +
      (sample ? sampleBanner(pack) : '') +
    '</header>';
  }

  function modeNav(pack, mode, sample) {
    const base = sample ? '#/sample/' + encodeURIComponent(pack.id) : '#/pack/' + encodeURIComponent(pack.id);
    const items = [
      ['write', t('workspace.modes.write', '写'), base],
      ['rehearse', t('workspace.modes.rehearse', '排练'), base + '/rehearse']
    ];
    if (!sample) items.push(['handoff', t('workspace.modes.handoff', '交'), base + '/handoff']);
    return '<nav class="modes" aria-label="' + esc(t('workspace.modesLabel', '包的三种姿态')) + '" data-testid="mode-nav">' +
      items.map(function (item) {
        return '<a class="mode-tab' + (mode === item[0] ? ' is-active' : '') + '" href="' + item[2] + '"' +
          (mode === item[0] ? ' aria-current="page"' : '') + ' data-mode="' + item[0] + '">' + esc(item[1]) + '</a>';
      }).join('') +
    '</nav>';
  }

  function moreMenu() {
    return '<details class="more">' +
      '<summary class="icon-btn" aria-label="' + esc(t('workspace.more', '更多')) + '" title="' + esc(t('workspace.more', '更多')) + '">' + phIcon('more') + '</summary>' +
      '<div class="menu" role="menu">' +
        '<button class="menu-item" role="menuitem" type="button" data-action="edit-pack">' + phIcon('edit') + '<span>' + esc(t('workspace.settings', '编辑包信息')) + '</span></button>' +
        '<button class="menu-item" role="menuitem" type="button" data-action="duplicate-pack">' + phIcon('copy') + '<span>' + esc(t('workspace.duplicate', '复制一份')) + '</span></button>' +
        '<button class="menu-item menu-item--danger" role="menuitem" type="button" data-action="delete-pack">' + phIcon('trash') + '<span>' + esc(t('workspace.delete', '删除')) + '</span></button>' +
      '</div>' +
    '</details>';
  }

  function sampleBanner(pack) {
    return '<div class="banner" role="note">' +
      '<span>' + phIcon('info') + esc(t('workspace.sampleBanner', '示例包 · 只读。复制一份，就能改。')) + '</span>' +
      '<button class="btn btn--sm" type="button" data-action="copy-sample" data-id="' + esc(pack.id) + '">' + esc(t('workspace.copySample', '复制成我的包')) + '</button>' +
    '</div>';
  }

  /* ---------------------------------------------------------------- write */

  function writeView(pack, sample) {
    const show = L.showOf ? L.showOf(pack, LABELS) : { hasSkill: false, steps: [], preamble: [], gaps: [] };
    const primary = writePrimary(pack, sample);
    return '<div class="workspace-layout">' +
      '<div class="workspace-main">' +
        showSection(pack, show, sample) +
        gapsSection(show) +
        wiringSection(pack) +
        resourcesSection(pack, sample) +
        '<div class="action-bar task-actions" data-testid="primary-action">' + primary + '</div>' +
      '</div>' +
      '<aside class="inspector" data-testid="inspector">' + inspector(pack, sample) + '</aside>' +
    '</div>';
  }

  function writePrimary(pack, sample) {
    if (sample) {
      return '<button class="btn btn--primary" type="button" data-action="copy-sample" data-id="' + esc(pack.id) + '">' +
        phIcon('copy') + '<span>' + esc(t('workspace.copySample', '复制成我的包')) + '</span></button>' +
        (Object.keys(pack.rehearsals || {}).length ? '<a class="btn" href="#/sample/' + encodeURIComponent(pack.id) + '/rehearse">' + esc(t('workspace.viewRecord', '看排练记录')) + '</a>' : '');
    }
    if (!(pack.resources || []).length) {
      return '<button class="btn btn--primary" type="button" data-action="import-open" data-testid="primary-add">' +
        phIcon('plus') + '<span>' + esc(t('workspace.actionAddFirst', '加第一个资源')) + '</span></button>';
    }
    const action = nextAction(pack);
    if (action.action === 'import-open') {
      return '<button class="btn btn--primary" type="button" data-action="import-open">' + phIcon('plus') + '<span>' + esc(action.label) + '</span></button>';
    }
    return '<a class="btn btn--primary" href="' + esc(action.href) + '" data-testid="primary-action-link">' + phIcon(action.href.indexOf('rehearse') >= 0 ? 'play' : 'shield') + '<span>' + esc(action.label) + '</span></a>' +
      (showGapsHint(pack) ? '<span class="hint-inline">' + esc(t('rehearse.canRun', '有缺口也能排；让它断在报告里。')) + '</span>' : '');
  }

  function showGapsHint(pack) {
    const show = L.showOf ? L.showOf(pack, LABELS) : { gaps: [] };
    return !!(show.gaps && show.gaps.length);
  }

  function showSection(pack, show, sample) {
    const hasSteps = show.hasSkill && show.steps.length;
    return '<section class="show" data-testid="show" aria-labelledby="showTitle">' +
      '<div class="section-head"><div><h2 class="section-title" id="showTitle">' + esc(t('show.title', '它会怎么做')) + '</h2>' +
        '<p class="section-note">' + esc(t('show.sub', '按技能的步骤，和每一步要用的东西。')) + '</p></div></div>' +
      (!show.hasSkill
        ? '<p class="empty-inline">' + esc(t('show.noSkill', '这个包还没有主角。加一个技能，才知道它会怎么做。')) + '</p>'
        : (hasSteps ? '<ol class="show-list">' +
            (show.preamble.length ? showPrepare(show.preamble) : '') +
            show.steps.map(function (step, index) { return showStep(step, index, sample); }).join('') +
          '</ol>'
          : '<p class="empty-inline">' + esc(t('show.noSteps', '这个技能还没写出步骤。')) + '</p>')) +
    '</section>';
  }

  function showPrepare(tokens) {
    return '<li class="show-step show-step--prepare">' +
      '<span class="show-step-num">' + phIcon('layers') + '</span>' +
      '<span class="show-step-body">' +
        '<span class="show-step-title">' + esc(t('show.prepareTitle', '先拿到这些东西')) + '</span>' +
        '<span class="show-step-tokens">' + tokens.map(function (token) { return showToken(token); }).join('') + '</span>' +
      '</span>' +
    '</li>';
  }

  function showStep(step, index, sample) {
    const missing = step.tokens.filter(function (token) { return token.missing; });
    return '<li class="show-step' + (step.missing ? ' is-missing' : '') + '">' +
      '<span class="show-step-num">' + (step.missing ? phIcon('alert') : String(index + 1)) + '</span>' +
      '<span class="show-step-body">' +
        '<span class="show-step-title">' + esc(step.title) + '</span>' +
        (step.tokens.length ? '<span class="show-step-tokens">' + step.tokens.map(function (token) {
          return showToken(token);
        }).join('') + '</span>' : '') +
        (missing.length ? '<span class="show-missing">' + phIcon('alert') + esc(t('show.missing', '还没接上')) +
          missing.map(function (token) {
            if (sample) return '';
            return '<button class="link" type="button" data-action="import-open" data-need="' + esc(token.token) + '">' + esc(t('gaps.find', '去找一个')) + '</button>';
          }).join('') + '</span>' : '') +
      '</span>' +
    '</li>';
  }

  function showToken(token) {
    return '<span class="show-token' + (token.missing ? ' show-token--missing' : '') + '">' +
      '<span class="show-token-name">' + esc(token.label || token.name) + '</span>' +
      '<span class="show-token-ref mono">' + esc(token.token) + '</span>' +
    '</span>';
  }

  function gapsSection(show) {
    const gaps = show.gaps || [];
    if (!gaps.length) return '';
    return '<section class="gaps" data-testid="gap-list" aria-labelledby="gapsTitle">' +
      '<h2 class="section-title" id="gapsTitle">' + esc(t('gaps.title', '还差')) + ' ' + gaps.length + ' ' + esc(t('gaps.unit', '样')) + '</h2>' +      '<ul class="gap-list">' + gaps.map(function (gap) {
        return '<li class="gap-row">' +
          '<span class="gap-icon">' + phIcon('alert') + '</span>' +
          '<span class="gap-name">' + esc(gap.label || gap.name) + '</span>' +
          '<span class="gap-consumer">' + esc(t('gaps.consumer', '需要它')) + ' · ' + esc((gap.consumers || []).join('、')) + '</span>' +
          '<button class="btn btn--sm" type="button" data-action="import-open" data-need="' + esc(gap.token) + '">' + esc(t('gaps.find', '去找一个')) + '</button>' +
        '</li>';
      }).join('') + '</ul>' +
    '</section>';
  }

  function capabilityRows(pack) {
    const map = {};
    (pack.resources || []).forEach(function (resource) {
      (resource.provides || []).forEach(function (token) {
        if (!map[token]) map[token] = { token: token, providers: [], consumers: [] };
        map[token].providers.push(resource);
      });
      (resource.needs || []).forEach(function (token) {
        if (!map[token]) map[token] = { token: token, providers: [], consumers: [] };
        map[token].consumers.push(resource);
      });
    });
    return Object.keys(map).map(function (token) {
      const row = map[token];
      return {
        token: token,
        label: tokenLabel(token, pack),
        providers: row.providers.map(function (resource) { return resource.label || resource.name; }),
        consumers: row.consumers.map(function (resource) { return resource.label || resource.name; }),
        missing: row.consumers.length > 0 && row.providers.length === 0
      };
    }).sort(function (a, b) { return a.label.localeCompare(b.label); });
  }

  function wiringSection(pack) {
    const rows = capabilityRows(pack);
    return '<details class="wiring" data-testid="wiring">' +
      '<summary>' + phIcon('chevronRight') + '<span>' + esc(t('wiring.title', '接线')) + '</span><span class="muted">' + rows.length + ' ' + esc(t('wiring.unit', '项')) + '</span></summary>' +
      (rows.length ? '<ul class="wiring-list">' + rows.map(function (row) {
        return '<li class="wiring-row">' +
          '<span class="wiring-token">' +
            '<span class="wiring-name">' + esc(row.label) + '</span>' +
            '<span class="mono">' + esc(row.token) + '</span>' +
          '</span>' +
          '<span class="wiring-provider">' + esc(t('wiring.provider', '谁提供') + '：' + (row.providers.join('、') || t('wiring.missing', '还没接上'))) + '</span>' +
          '<span class="wiring-consumer">' + esc(t('wiring.consumer', '谁需要') + '：' + (row.consumers.join('、') || '—')) + '</span>' +
          '<span class="chip ' + (row.missing ? 'chip--warn' : 'chip--ok') + '">' + esc(row.missing ? t('wiring.missing', '还没接上') : t('wiring.satisfied', '已接上')) + '</span>' +
        '</li>';
      }).join('') + '</ul>' : '<p class="empty-inline">' + esc(t('wiring.empty', '还没有要接的东西。')) + '</p>') +
    '</details>';
  }

  function resourcesSection(pack, sample) {
    const resources = pack.resources || [];
    return '<section class="resources" data-testid="resource-list" aria-labelledby="resourcesTitle">' +
      '<div class="section-head"><div><h2 class="section-title" id="resourcesTitle">' + esc(t('resources.title', '资源')) + '</h2>' +
        '<p class="section-note">' + esc(t('resources.sub', '上游原文 + 你的改动。原件不会被改。')) + '</p></div>' +
        (!sample ? '<button class="btn btn--sm" type="button" data-action="import-open" data-source="library">' + phIcon('plus') + '<span>' + esc(t('resources.add', '添加资源')) + '</span></button>' : '') +
      '</div>' +
      (resources.length ? '<ul class="resource-list">' + resources.map(function (resource) { return resourceCard(resource, sample); }).join('') + '</ul>' : emptyResources(sample)) +
    '</section>';
  }

  function resourceCard(resource, sample) {
    const revisions = revisionsOf(resource);
    const selected = S.selected === resource.instanceId;
    return '<li class="resource-card' + (selected ? ' is-selected' : '') + '" data-testid="resource-card" data-res="' + esc(resource.instanceId) + '">' +
      '<button class="resource-select" type="button" data-action="select-resource" data-id="' + esc(resource.instanceId) + '">' +
        '<span class="resource-icon">' + phIcon(typeIcon(resource.type)) + '</span>' +
        '<span class="resource-body">' +
          '<span class="resource-name">' + esc(resource.label || resource.name) + '</span>' +
          '<span class="resource-meta">' + esc(typeLabel(resource.type)) + ' · ' + esc(resource.source.label) + '</span>' +
        '</span>' +
        (revisions.length ? '<span class="rev-badge" data-testid="revision-badge">' + phIcon('edit') + esc(t('resources.revisions', '已改')) + ' ' + revisions.length + ' ' + esc(t('resources.revisionsUnit', '处')) + '</span>' : '') +
      '</button>' +
      (!sample ? '<button class="btn btn--sm btn--quiet resource-edit" type="button" data-action="open-editor" data-res="' + esc(resource.instanceId) + '">' + phIcon('edit') + '<span>' + esc(t('resources.edit', '写你的版本')) + '</span></button>' : '') +
    '</li>';
  }

  function emptyResources(sample) {
    if (sample) return '<p class="empty-inline">' + esc(t('resources.sampleEmpty', '这个示例没有资源。')) + '</p>';
    return '<div class="empty empty--resources">' +
      '<h3 class="empty-title">' + esc(t('resources.emptyTitle', '这个包还没有主角')) + '</h3>' +
      '<p class="empty-body">' + esc(t('resources.emptyBody', '从库、本机或者一个引用加一个进来。')) + '</p>' +
      '<div class="empty-actions">' +
        '<button class="btn btn--primary" type="button" data-action="import-open" data-source="library">' + esc(t('resources.fromLibrary', '从库')) + '</button>' +
        '<button class="btn" type="button" data-action="import-open" data-source="local">' + esc(t('resources.fromLocal', '从本机')) + '</button>' +
        '<button class="btn" type="button" data-action="import-open" data-source="ref">' + esc(t('resources.fromRef', '一个引用')) + '</button>' +
      '</div>' +
    '</div>';
  }

  /* ---------------------------------------------------------------- inspector */

  function inspector(pack, sample) {
    const selected = S.selected ? resourceById(pack, S.selected) : null;
    return selected ? resourceInspector(pack, selected, sample) : packInspector(pack, sample);
  }

  function packInspector(pack, sample) {
    const status = statusOf(pack);
    const records = Object.keys(pack.rehearsals || {});
    return '<div class="inspector-section">' +
      '<h2 class="section-title">' + esc(t('inspector.packTitle', '这个包')) + '</h2>' +
      '<dl class="facts">' +
        '<div class="fact"><dt>' + esc(t('newPack.slug', '标识')) + '</dt><dd class="mono">' + esc(pack.slug) + '</dd></div>' +
        '<div class="fact"><dt>' + esc(t('handoff.version', '版本')) + '</dt><dd class="mono">' + esc(pack.version) + '</dd></div>' +
        '<div class="fact"><dt>' + esc(t('newPack.hosts', '目标宿主')) + '</dt><dd><span class="host-row">' + hostChips(pack) + '</span></dd></div>' +
        '<div class="fact"><dt>' + esc(t('handoff.license', '许可证')) + '</dt><dd>' + esc(pack.license) + '</dd></div>' +
        '<div class="fact"><dt>' + esc(t('workspace.meta', '最近修改')) + '</dt><dd>' + esc(fmtRelative(pack.updatedAt)) + '</dd></div>' +
      '</dl>' +
      (!sample ? '<button class="btn btn--sm" type="button" data-action="edit-pack">' + phIcon('edit') + '<span>' + esc(t('workspace.settings', '编辑包信息')) + '</span></button>' : '') +
    '</div>' +
    '<div class="inspector-section">' +
      '<h3>' + esc(t('inspector.stateTitle', '状态')) + '</h3>' +
      '<p class="inspector-state"><span class="status-pill status-pill--' + status.tone + '">' + esc(status.label) + '</span></p>' +
      (pack.submitted
        ? '<p class="muted">' + esc(t('inspector.submitted', '已交')) + ' ' + esc(pack.submitted.version) + ' · ' + esc(t('handoff.received', 'registry 已收')) + '</p>'
        : (records.length
          ? '<p class="muted">' + esc(t('inspector.records', '排练记录')) + '：' + records.map(function (host) {
            const rehearsal = pack.rehearsals[host];
            return host + ' · ' + (freshRehearsal(pack, host) ? t('rehearse.lastPass', '通过') : t('rehearse.lastFail', '需重排'));
          }).join('，') + '</p>'
          : '<p class="muted">' + esc(t('inspector.noRecords', '还没排过。')) + '</p>')) +
      (sample ? '<p class="muted">' + esc(t('workspace.sampleBanner', '示例包 · 只读。')) + '</p>' : '') +
    '</div>';
  }

  function resourceInspector(pack, resource, sample, options) {
    const opts = options || {};
    const revisions = revisionsOf(resource);
    const provides = resource.provides || [];
    const needs = resource.needs || [];
    return (opts.hideHead ? '' : '<div class="inspector-head">' +
        '<span class="resource-icon">' + phIcon(typeIcon(resource.type)) + '</span>' +
        '<div><h2>' + esc(resource.label || resource.name) + '</h2><p class="muted">' + esc(typeLabel(resource.type)) + ' · ' + esc(resource.source.label) + '</p></div>' +
      '</div>') +
      '<div class="inspector-section">' +
        '<h3>' + esc(t('inspector.source', '来源')) + '</h3>' +
        '<p class="muted">' + esc(resource.source.label || resource.source.kind) + '</p>' +
        '<p class="mono source-ref">' + esc(resource.source.ref) + '</p>' +
        '<p class="muted">' + esc(resource.source.pinned ? t('inspector.pinned', '钉住的版本') + ' ' + resource.source.pinned : t('inspector.unpinned', '本机资源，没钉版本。')) + ' · ' + esc(resource.license || '—') + '</p>' +
        '<button class="link" type="button" data-action="copy-ref" data-ref="' + esc(resource.source.ref) + '">' + esc(t('inspector.copyRef', '复制引用')) + '</button>' +
      '</div>' +
      '<div class="inspector-section">' +
        '<h3>' + esc(t('inspector.provides', '它给 agent 的')) + '</h3>' +
        (provides.length ? '<ul class="token-list">' + provides.map(function (token) {
          return '<li><span>' + esc(tokenLabel(token, pack)) + '</span><span class="mono">' + esc(token) + '</span></li>';
        }).join('') + '</ul>' : '<p class="muted">' + esc(t('inspector.noProvides', '还没有声明它给什么。')) + '</p>') +
      '</div>' +
      '<div class="inspector-section">' +
        '<h3>' + esc(t('inspector.needs', '它需要的')) + '</h3>' +
        (needs.length ? '<ul class="token-list">' + needs.map(function (token) {
          const satisfied = capabilityRows(pack).some(function (row) { return row.token === token && !row.missing; });
          return '<li><span>' + esc(tokenLabel(token, pack)) + '</span><span class="mono">' + esc(token) + '</span>' +
            '<span class="chip ' + (satisfied ? 'chip--ok' : 'chip--warn') + '">' + esc(satisfied ? t('inspector.satisfied', '已接上') : t('inspector.gap', '还没接上')) + '</span></li>';
        }).join('') + '</ul>' : '<p class="muted">' + esc(t('inspector.noNeeds', '不需要其它能力。')) + '</p>') +
      '</div>' +
      '<div class="inspector-section">' +
        '<h3>' + esc(t('inspector.revisions', '你的改动')) + '</h3>' +
        (revisions.length ? '<ul class="revision-list">' + revisions.map(function (path) {
          const revision = resource.revisions[path];
          const delta = lineDelta(revision.before, revision.after);
          return '<li class="revision-row">' +
            '<span class="revision-path mono">' + esc(path) + '</span>' +
            '<span class="revision-delta">+' + delta.add + ' −' + delta.del + '</span>' +
            (sample ? '<span class="chip">' + esc(t('workspace.readOnly', '只读')) + '</span>' :
              '<button class="link" type="button" data-action="open-editor" data-res="' + esc(resource.instanceId) + '" data-path="' + esc(path) + '" data-mode="diff">' + esc(t('inspector.viewDiff', '看改动')) + '</button>' +
              '<button class="link" type="button" data-action="revert-revision" data-res="' + esc(resource.instanceId) + '" data-path="' + esc(path) + '">' + esc(t('inspector.revert', '恢复')) + '</button>') +
          '</li>';
        }).join('') + '</ul>' : '<p class="muted">' + esc(t('inspector.noRevisions', '还没改过。')) + '</p>') +
      '</div>' +
      '<div class="inspector-section">' +
        '<h3>' + esc(t('inspector.files', '文件')) + '</h3>' +
        '<ul class="file-list">' + (resource.files || []).map(function (file) {
          const revised = resource.revisions && resource.revisions[file.path];
          const body = phIcon('file') + '<span class="mono">' + esc(file.path) + '</span>' + (revised ? '<span class="rev-dot" aria-label="' + esc(t('resources.revisions', '已改')) + '"></span>' : '');
          return '<li>' + (sample ? '<span class="file-row static">' + body + '</span>' :
            '<button class="file-row" type="button" data-action="open-editor" data-res="' + esc(resource.instanceId) + '" data-path="' + esc(file.path) + '">' + body + '</button>') + '</li>';
        }).join('') + '</ul>' +
      '</div>' +
      '<div class="inspector-actions">' +
        (!sample ? '<button class="btn btn--primary" type="button" data-action="open-editor" data-res="' + esc(resource.instanceId) + '">' + phIcon('edit') + '<span>' + esc(t('inspector.edit', '写你的版本')) + '</span></button>' : '') +
        (!sample ? '<button class="btn btn--sm" type="button" data-action="edit-capabilities" data-res="' + esc(resource.instanceId) + '">' + esc(t('inspector.editCapabilities', '编辑能力')) + '</button>' : '') +
        (!sample ? '<button class="btn btn--sm btn--quiet" type="button" data-action="remove-resource" data-res="' + esc(resource.instanceId) + '">' + esc(t('inspector.remove', '从包里移除')) + '</button>' : '') +
      '</div>';
  }

  /* ---------------------------------------------------------------- rehearsal */

  function rehearsalView(pack, sample) {
    if (!(pack.resources || []).length) {
      return '<div class="rehearsal">' +
        '<div class="callout callout--quiet" data-testid="rehearsal-blocked">' +
          '<p>' + esc(t('rehearse.noResources', '先加一个资源。')) + '</p>' +
          '<a class="btn btn--sm" href="#/' + (sample ? 'sample/' : 'pack/') + encodeURIComponent(pack.id) + '">' + esc(t('rehearse.back', '回到包')) + '</a>' +
        '</div>' +
      '</div>';
    }
    const host = S.rehearsalHost || (pack.hosts || [])[0] || 'dsh';
    const resultHost = S.rehearsalResultHost || (rehearsalOf(pack, host) ? host : null);
    const dry = S.dryRehearsal && S.dryRehearsal.packId === pack.id ? S.dryRehearsal.rehearsal : null;
    const rehearsal = dry || (resultHost ? rehearsalOf(pack, resultHost) : null);
    if (S.run) return rehearsalRunning(pack, sample);
    if (rehearsal) return rehearsalResult(pack, rehearsal, sample);
    return rehearsalSetup(pack, host, sample);
  }

  function rehearsalHostChips(pack, selected) {
    return '<div class="host-row" data-testid="rehearsal-hosts">' + (pack.hosts || []).map(function (host) {
      const fresh = freshRehearsal(pack, host);
      const last = rehearsalOf(pack, host);
      let state = 'none';
      let label = t('rehearse.notRun', '没排过');
      if (fresh) { state = 'pass'; label = t('rehearse.lastPass', '通过'); }
      else if (last) { state = last.ok ? 'stale' : 'fail'; label = last.ok ? t('rehearse.stale', '需重排') : t('rehearse.lastFail', '没通过'); }
      return '<button class="chip chip--host chip--' + state + '" type="button" aria-pressed="' + (host === selected) + '" data-action="rehearsal-host" data-host="' + esc(host) + '">' +
        (state === 'pass' ? phIcon('check') : state === 'fail' ? phIcon('alert') : '') + esc(host) + ' · ' + esc(label) + '</button>';
    }).join('') + '</div>';
  }

  function rehearsalSetup(pack, host, sample) {
    const show = L.showOf ? L.showOf(pack, LABELS) : { steps: [], gaps: [] };
    const last = rehearsalOf(pack, host);
    const stale = last && !freshRehearsal(pack, host);
    return '<div class="rehearsal" data-testid="rehearsal">' +
      '<header class="rehearsal-head">' +
        '<h2 class="section-title">' + esc(t('rehearse.title', '排练')) + '</h2>' +
        '<p class="section-note">' + esc(t('rehearse.sub', '按宿主装一遍，看它断在哪。')) + '</p>' +
        rehearsalHostChips(pack, host) +
      '</header>' +
      (stale ? '<div class="callout callout--quiet"><p>' + esc(t('rehearse.stale', '内容改过，上次排练不算数。')) + '</p></div>' : '') +
      '<section class="rehearsal-plan">' +
        '<h3>' + esc(t('rehearse.planTitle', '这场戏')) + '</h3>' +
        (show.steps.length ? '<ol class="show-list show-list--compact">' + show.steps.map(function (step, index) {
          return '<li class="show-step' + (step.missing ? ' is-missing' : '') + '">' +
            '<span class="show-step-num">' + (index + 1) + '</span>' +
            '<span class="show-step-body"><span class="show-step-title">' + esc(step.title) + '</span>' +
              (step.missing ? '<span class="show-missing">' + phIcon('alert') + esc(t('show.missing', '还没接上')) + '</span>' : '') +
            '</span></li>';
        }).join('') + '</ol>' : '<p class="empty-inline">' + esc(t('show.noSkill', '这个包还没有主角。')) + '</p>') +
      '</section>' +
      (show.gaps && show.gaps.length ? '<p class="hint-inline">' + esc(t('rehearse.canRun', '有缺口也能排；让它断在报告里。')) + '</p>' : '') +
      '<div class="action-bar task-actions">' +
        '<button class="btn btn--primary" type="button" data-action="start-rehearsal" data-testid="rehearse-start">' + phIcon('play') + '<span>' + esc(sample ? t('rehearse.sampleStart', '排练一次（不改示例）') : t('rehearse.start', '开始排练')) + '</span></button>' +
      '</div>' +
      '<p class="demo-note">' + esc(t('rehearse.demoNote', '演示环境：这一遍按包的数据排练，不会启动真实宿主。')) + '</p>' +
    '</div>';
  }

  function rehearsalRunning(pack, sample) {
    const run = S.run;
    return '<div class="rehearsal">' +
      '<header class="rehearsal-head">' +
        '<h2 class="section-title">' + esc(t('rehearse.running', '正在排练')) + '</h2>' +
        '<p class="section-note">' + esc(run.host) + ' · ' + esc(t('rehearse.running', '正在排练')) + '</p>' +
      '</header>' +
      '<ol class="run-list" id="runSteps" data-testid="rehearse-progress" role="status" aria-live="polite" aria-atomic="true">' + runStepsHTML(run) + '</ol>' +
      '<div class="task-actions"><button class="btn btn--quiet" type="button" data-action="cancel-rehearsal">' + esc(t('rehearse.cancel', '取消')) + '</button></div>' +
    '</div>';
  }

  function runStepsHTML(run) {
    return run.labels.map(function (label, index) {
      const done = index < run.index;
      const active = index === run.index;
      return '<li class="run-row' + (done ? ' is-done' : '') + (active ? ' is-active' : '') + '">' +
        '<span class="run-icon">' + (done ? phIcon('check') : active ? '<span class="spinner" aria-hidden="true"></span>' : String(index + 1)) + '</span>' +
        '<span>' + esc(label) + '</span></li>';
    }).join('');
  }

  function startRehearsal() {
    const pack = currentPack();
    if (!pack) return;
    if (!(pack.resources || []).length) { toast(t('rehearse.noResources', '先加一个资源。'), 'error'); return; }
    const host = S.rehearsalHost || (pack.hosts || [])[0];
    if (!host) { toast(t('rehearse.noHost', '先选一个目标宿主。'), 'error'); return; }
    let outcome;
    try {
      outcome = L.checksOf ? L.checksOf(pack, host) : null;
    } catch (error) {
      toast(t('rehearse.libError', '排练没起来：') + (error && error.message ? error.message : '未知错误'), 'error');
      return;
    }
    if (!outcome) { toast(t('rehearse.libError', '排练没起来：') + 'lib.js 未加载', 'error'); return; }
    const show = L.showOf ? L.showOf(pack, LABELS) : { steps: [] };
    const run = {
      packId: pack.id,
      host: host,
      cancelled: false,
      index: 0,
      labels: show.steps.map(function (step) { return step.title; }).concat(outcome.checks.map(function (check) { return check.label; })),
      checks: outcome
    };
    S.rehearsalResultHost = null;
    S.run = run;
    render();
    void executeRun(run, pack, host);
  }

  async function executeRun(run, pack, host) {
    for (let index = 0; index < run.labels.length; index += 1) {
      if (run.cancelled || S.run !== run) return;
      run.index = index;
      updateRun(run);
      await delay(190);
    }
    if (run.cancelled || S.run !== run) return;
    run.index = run.labels.length;
    updateRun(run);
    await delay(160);
    if (run.cancelled || S.run !== run) return;
    const target = findPack(pack.id);
    if (!target) return;
    const rehearsal = makeRehearsal(target, host, run.checks);
    if (target.sample) {
      S.run = null;
      S.rehearsalHost = host;
      S.rehearsalResultHost = null;
      S.dryRehearsal = { packId: target.id, rehearsal: rehearsal };
      render();
      toast(rehearsal.ok ? t('toast.rehearsedPass', '排练通过了。') : t('toast.rehearsedFail', '没通过，看第一条。'), rehearsal.ok ? undefined : 'error');
      return;
    }
    target.rehearsals = target.rehearsals || {};
    target.rehearsals[host] = rehearsal;
    target.updatedAt = nowIso();
    saveNow();
    S.run = null;
    S.rehearsalHost = host;
    S.rehearsalResultHost = host;
    render();
    toast(rehearsal.ok ? t('toast.rehearsedPass', '排练通过了。') : t('toast.rehearsedFail', '没通过，看第一条。'), rehearsal.ok ? undefined : 'error');
  }

  function updateRun(run) {
    const target = document.getElementById('runSteps');
    if (target) target.innerHTML = runStepsHTML(run);
  }

  function cancelRehearsal() {
    if (!S.run) return;
    S.run.cancelled = true;
    S.run = null;
    render();
    toast(t('rehearse.cancelled', '这次排练作废，什么都没写进去。'));
  }

  function makeRehearsal(pack, host, checksResult) {
    const show = L.showOf ? L.showOf(pack, LABELS) : { steps: [] };
    return {
      host: host,
      ok: !!checksResult.ok,
      ranAt: nowIso(),
      contentHash: L.contentHashOf(pack),
      planHash: L.planHashOf(pack, host),
      checks: checksResult.checks || [],
      outcomes: checksResult.outcomes || [],
      steps: (show.steps || []).map(function (step, index) {
        return {
          index: index,
          title: step.title,
          status: step.missing ? 'fail' : 'pass',
          detail: step.missing ? (step.tokens || []).filter(function (token) { return token.missing; }).map(function (token) { return token.label; }).join('、') + ' ' + t('show.missing', '还没接上') : ''
        };
      }),
      env: {
        runtime: 'packhub-studio',
        platform: (navigator.platform || '') + '',
        arch: ''
      }
    };
  }

  function rehearsalResult(pack, rehearsal, sample) {
    const checks = rehearsal.checks || [];
    const failedCheck = checks.filter(function (check) { return check.status === 'fail'; })[0];
    const failedStep = (rehearsal.steps || []).filter(function (step) { return step.status === 'fail'; })[0];
    const contentChanged = rehearsal.contentHash !== contentHashOf(pack) || !!rehearsal.legacy;
    const sub = rehearsal.ok
      ? t('rehearse.passSub', '在 ' + rehearsal.host + ' 上，都走通了。')
      : (failedStep ? t('rehearse.firstFailure', '先看这条：') + failedStep.title + (failedStep.detail ? ' · ' + failedStep.detail : '') : (failedCheck ? failedCheck.detail : t('rehearse.failSub', '有检查没过。')));
    return '<div class="rehearsal" data-testid="rehearsal-result">' +
      '<header class="rehearsal-head">' +
        '<h2 class="section-title">' + esc(t('rehearse.title', '排练')) + '</h2>' +
        rehearsalHostChips(pack, rehearsal.host) +
      '</header>' +
      (contentChanged ? '<div class="callout callout--quiet"><p>' + esc(t('workspace.stale', '内容改过，上次排练不算数。')) + '</p></div>' : '') +
      '<div class="result-head ' + (rehearsal.ok ? 'is-ok' : 'is-bad') + '">' +        '<span class="result-icon">' + phIcon(rehearsal.ok ? 'check' : 'alert') + '</span>' +
        '<div><h3 class="result-title">' + esc(rehearsal.ok ? t('rehearse.pass', '通过了') : t('rehearse.fail', '没通过')) + '</h3>' +
        '<p class="result-sub">' + esc(sub) + '</p></div>' +
      '</div>' +
      ((rehearsal.steps || []).length ? '<section class="rehearsal-steps"><h3>' + esc(t('rehearse.showTitle', '这场戏')) + '</h3>' +
        '<ol class="show-list show-list--compact">' + rehearsal.steps.map(function (step) {
          return '<li class="show-step is-' + esc(step.status) + '">' +
            '<span class="show-step-num">' + (step.status === 'pass' ? phIcon('check') : phIcon('alert')) + '</span>' +
            '<span class="show-step-body"><span class="show-step-title">' + esc(step.title) + '</span>' +
              (step.detail ? '<span class="show-missing">' + esc(step.detail) + '</span>' : '') +
            '</span></li>';
        }).join('') + '</ol></section>' : '') +
      '<section class="rehearsal-outcomes"><h3>' + esc(t('rehearse.installed', '装好之后')) + '</h3>' +
        ((rehearsal.outcomes || []).length ? '<ul class="outcome-list">' + rehearsal.outcomes.map(function (outcome) {
          const resource = (pack.resources || []).filter(function (item) { return item.id === outcome.resource || item.name === outcome.resource; })[0];
          const name = resource ? (resource.label || resource.name) : outcome.resource;
          return '<li class="outcome-row"><span class="outcome-name">' + esc(name) + '</span><span class="mono">' + esc(outcome.detail) + '</span></li>';
        }).join('') + '</ul>' : '<p class="muted">' + esc(t('rehearse.noOutcomes', '没有落点可展示。')) + '</p>') +
      '</section>' +
      '<section class="rehearsal-checks"><h3>' + esc(t('rehearse.checksTitle', '检查')) + '</h3>' +
        '<ul class="check-list">' + checks.map(function (check) {
          return '<li class="check-row is-' + esc(check.status || 'pass') + '">' +
            '<span class="check-icon">' + phIcon(check.status === 'pass' ? 'check' : 'alert') + '</span>' +
            '<span class="check-label">' + esc(check.label) + '</span>' +
            '<span class="check-detail">' + esc(check.detail) + '</span></li>';
        }).join('') + '</ul>' +
      '</section>' +
      '<details class="evidence">' +
        '<summary>' + esc(t('rehearse.record', '排练记录')) + '</summary>' +
        '<dl>' +
          '<div class="evidence-row"><dt>' + esc(t('rehearse.contentHash', '内容哈希')) + '</dt><dd><span class="mono">' + esc(rehearsal.contentHash) + '</span>' +
            '<button class="link" type="button" data-action="copy-value" data-value="' + esc(rehearsal.contentHash) + '">' + esc(t('rehearse.copy', '复制')) + '</button></dd></div>' +
          '<div class="evidence-row"><dt>' + esc(t('rehearse.planHash', '计划哈希')) + '</dt><dd class="mono">' + esc(rehearsal.planHash) + '</dd></div>' +
          '<div class="evidence-row"><dt>' + esc(t('rehearse.hostLabel', '宿主')) + '</dt><dd>' + esc(rehearsal.host) + '</dd></div>' +
          '<div class="evidence-row"><dt>' + esc(t('rehearse.ranAt', '时间')) + '</dt><dd>' + esc(fmtDate(rehearsal.ranAt)) + '</dd></div>' +
          '<div class="evidence-row"><dt>' + esc(t('rehearse.env', '环境')) + '</dt><dd>' + esc((rehearsal.env && (rehearsal.env.runtime + ' · ' + rehearsal.env.platform)) || '—') + '</dd></div>' +
        '</dl>' +
      '</details>' +
      '<div class="action-bar task-actions rehearsal-actions">' +
        '<button class="btn' + (contentChanged || !rehearsal.ok ? ' btn--primary' : '') + '" type="button" data-action="start-rehearsal">' + phIcon('play') + '<span>' + esc(t('rehearse.again', '再排一次')) + '</span></button>' +
        '<a class="btn btn--quiet" href="#/' + (sample ? 'sample/' : 'pack/') + encodeURIComponent(pack.id) + '">' + esc(t('rehearse.back', '回到包')) + '</a>' +
        (!sample && canHandoff(pack) ? '<a class="btn btn--primary" href="#/pack/' + encodeURIComponent(pack.id) + '/handoff">' + phIcon('shield') + '<span>' + esc(t('rehearse.handoff', '去交')) + '</span></a>' : '') +
      '</div>' +
      (sample ? '<p class="demo-note">' + esc(t('rehearse.sampleNote', '示例记录 · 只读。复制成自己的包后可以重新排练。')) + '</p>' : '<p class="demo-note">' + esc(t('rehearse.demoNote', '演示环境：这一遍按包的数据排练，不会启动真实宿主。')) + '</p>') +
    '</div>';
  }

  /* ---------------------------------------------------------------- handoff */

  function handoffView(pack) {
    if (pack.submitted && !isDirty(pack)) return handoffCover(pack);
    if (!canHandoff(pack)) return handoffBlocked(pack);
    return handoffForm(pack);
  }

  function handoffBlocked(pack) {
    const fresh = freshHosts(pack);
    return '<div class="handoff" data-testid="handoff-blocked">' +
      '<div class="callout callout--quiet">' +
        '<h2 class="section-title">' + esc(t('handoff.notReady', '还差一场通过的排练')) + '</h2>' +
        '<p>' + esc(t('handoff.notReadyBody', '每个目标宿主都要有一次通过的排练，才能交。')) + '</p>' +
        '<ul class="blocked-list">' + (pack.hosts || []).map(function (host) {
          const ok = fresh.indexOf(host) >= 0;
          return '<li>' + (ok ? phIcon('check') : phIcon('alert')) + '<span>' + esc(host) + ' · ' + esc(ok ? t('rehearse.lastPass', '通过') : t('rehearse.notRun', '没排过')) + '</span></li>';
        }).join('') + '</ul>' +
        '<a class="btn btn--primary" href="#/pack/' + encodeURIComponent(pack.id) + '/rehearse">' + esc(t('handoff.goRehearse', '去排练')) + '</a>' +
      '</div>' +
    '</div>';
  }

  function handoffForm(pack) {
    const baseVersion = pack.submitted ? pack.submitted.version : pack.version;
    const hosts = freshHosts(pack);
    return '<div class="handoff" data-testid="handoff">' +
      (pack.submitted ? '<div class="callout callout--quiet"><p>' + esc(t('handoff.dirty', '有未交改动')) + ' · ' + esc(t('handoff.newVersion', '交新版本')) + '</p></div>' : '') +
      '<form class="handoff-form" id="handoffForm" data-form="handoff" novalidate data-testid="handoff-form">' +
        '<div class="section-head"><div><h2 class="section-title">' + esc(t('handoff.formTitle', '交给 registry')) + '</h2>' +
          '<p class="section-note">' + esc(t('handoff.formSub', 'registry 收下它，装的人拿到的是这份记录。')) + '</p></div></div>' +
        '<div class="field"><span class="field-label">' + esc(t('handoff.identity', '身份')) + '</span>' +
          '<p class="handoff-id"><span class="mono">' + esc(pack.slug) + '</span><span class="mono">@</span><span class="mono" id="handoffIdVersion">' + esc(bumpPatch(baseVersion)) + '</span></p></div>' +
        '<div class="field"><label class="field-label" for="handoffVersion">' + esc(t('handoff.version', '版本')) + '</label>' +
          '<input class="input mono" id="handoffVersion" name="version" value="' + esc(bumpPatch(baseVersion)) + '" autocomplete="off">' +
          '<p class="field-hint">' + esc(t('handoff.versionHint', '默认 patch +1，可以改。')) + '</p></div>' +
        '<div class="field"><label class="field-label" for="handoffSummary">' + esc(t('handoff.summary', '变更说明')) + '</label>' +
          '<textarea class="textarea" id="handoffSummary" name="summary" rows="3" placeholder="' + esc(t('handoff.summaryPlaceholder', '这次改了什么，装的人要知道什么')) + '"></textarea>' +
          '<p class="field-hint">' + esc(t('handoff.summaryHint', '必填。一条一行，动词开头。')) + '</p></div>' +
        '<div class="field"><span class="field-label">' + esc(t('handoff.hosts', '宿主')) + '</span>' +
          '<p>' + hosts.map(function (host) { return '<span class="chip chip--ok">' + phIcon('check') + esc(host) + '</span>'; }).join(' ') + '</p>' +
          '<p class="field-hint">' + esc(t('handoff.hostsHint', '这些都是排练通过的目标。')) + '</p></div>' +
        '<div class="field"><span class="field-label">' + esc(t('handoff.license', '许可证')) + '</span>' +
          '<p class="mono">' + esc(pack.license) + '</p>' +
          '<p class="field-hint">' + esc(t('handoff.licenseHint', '要改许可证，回包信息改；改完要重排。')) + '</p></div>' +
        '<div class="action-bar task-actions"><button class="btn btn--primary" type="submit" data-testid="handoff-submit">' + phIcon('shield') + '<span>' + esc(t('handoff.submit', '交给 registry')) + '</span></button></div>' +
        '<p class="demo-note">' + esc(t('handoff.demoNote', '演示环境：包只写到这台机器；正式安装走 pal。')) + '</p>' +
      '</form>' +
    '</div>';
  }

  function handoffCover(pack) {
    const submitted = pack.submitted;
    const commands = submitted.installCommands && submitted.installCommands.length
      ? submitted.installCommands
      : (L.installCommands ? L.installCommands(pack, submitted.version) : []);
    return '<div class="handoff" data-testid="handoff-cover">' +
      '<div class="cover">' +
        '<p class="cover-kicker">' + esc(t('handoff.submitted', '已交')) + '</p>' +
        '<h2 class="cover-id mono">' + esc(pack.slug) + '@' + esc(submitted.version) + '</h2>' +
        '<p class="cover-promise">' + esc(pack.promise) + '</p>' +
        '<p class="cover-received">' + phIcon('check') + esc(t('handoff.received', 'registry 已收')) + ' · ' + esc((submitted.hosts || []).join('、')) + ' ' + esc(t('handoff.pastTense', '排过。')) + '</p>' +
      '</div>' +
      '<section class="handoff-install"><h3>' + esc(t('handoff.install', '安装指令')) + '</h3>' +
        commands.map(function (item) {
          return '<div class="install-command"><code>' + esc(item.command) + '</code>' +
            '<button class="btn btn--sm" type="button" data-action="copy-value" data-value="' + esc(item.command) + '">' + esc(t('handoff.copy', '复制')) + '</button></div>';
        }).join('') +
        '<p class="field-hint">' + esc(t('handoff.installHint', '先把包解压，再在解压后的目录里运行。')) + '</p>' +
      '</section>' +
      '<div class="action-bar task-actions handoff-actions">' +
        '<button class="btn btn--primary" type="button" data-action="download-artifact" data-testid="download-artifact">' + phIcon('download') + '<span>' + esc(t('handoff.download', '下载包')) + '</span></button>' +
        '<a class="btn" href="#/pack/' + encodeURIComponent(pack.id) + '">' + esc(t('handoff.back', '回到包')) + '</a>' +
      '</div>' +
      '<details class="evidence"><summary>' + esc(t('handoff.evidence', '排练记录')) + '</summary>' +
        '<dl>' +
          '<div class="evidence-row"><dt>' + esc(t('rehearse.contentHash', '内容哈希')) + '</dt><dd class="mono">' + esc(submitted.contentHash) + '</dd></div>' +
          '<div class="evidence-row"><dt>' + esc(t('handoff.submittedAt', '交出时间')) + '</dt><dd>' + esc(fmtDate(submitted.at)) + '</dd></div>' +
          '<div class="evidence-row"><dt>' + esc(t('handoff.file', '包文件')) + '</dt><dd class="mono">' + esc(submitted.fileName) + '</dd></div>' +
        '</dl>' +
      '</details>' +
      '<p class="demo-note">' + esc(t('handoff.demoNote', '演示环境：包只写到这台机器；正式安装走 pal。')) + '</p>' +
    '</div>';
  }

  function submitHandoff(form) {
    const pack = currentPack();
    if (!pack || pack.sample) return;
    const version = (form.querySelector('#handoffVersion').value || '').trim();
    const summary = (form.querySelector('#handoffSummary').value || '').trim();
    if (!SEMVER_RE.test(version)) { setFormError(form, t('handoff.errVersion', '版本要像 0.2.0。')); return; }
    if (!summary) { setFormError(form, t('handoff.errSummary', '写一句这次交的是什么。')); return; }
    if (!canHandoff(pack)) { setFormError(form, t('handoff.notReady', '还差一场通过的排练。')); return; }
    confirmDialog({
      title: t('handoff.confirmTitle', '交这个版本？'),
      body: t('handoff.confirmBody', '确认版本、宿主和说明。交出去之后，registry 会收下它。') + '\n' +
        pack.slug + '@' + version + ' · ' + freshHosts(pack).join('、') + '\n' + summary,
      confirmLabel: t('handoff.submit', '交给 registry'),
      onConfirm: function () {
        const current = findPack(pack.id);
        if (!current) return;
        current.version = version;
        current.submitted = {
          version: version,
          summary: summary,
          at: nowIso(),
          contentHash: L.contentHashOf(current),
          stateHash: L.stateHashOf(current),
          hosts: freshHosts(current),
          installCommands: L.installCommands ? L.installCommands(current, version) : [],
          fileName: L.artifactName ? L.artifactName(current, version) : (current.slug + '-' + version + '.zip'),
          status: 'accepted'
        };
        current.updatedAt = nowIso();
        saveNow();
        render();
        toast(t('toast.submitted', 'registry 已收。'));
      }
    });
  }

  function downloadArtifact() {
    const pack = currentPack();
    if (!pack || !pack.submitted) return;
    const host = (pack.submitted.hosts || [])[0];
    const rehearsal = freshRehearsal(pack, host) || rehearsalOf(pack, host);
    try {
      const files = L.packFilesOf ? L.packFilesOf(pack, pack.submitted.version, rehearsal) : null;
      if (!files) { toast(t('handoff.downloadError', '包还没生成：lib.js 未加载。'), 'error'); return; }
      const bytes = L.zipOf(files);
      const blob = new Blob([bytes], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = pack.submitted.fileName || (pack.slug + '-' + pack.submitted.version + '.zip');
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    } catch (error) {
      toast(t('handoff.downloadError', '下载失败：') + (error && error.message ? error.message : '未知错误'), 'error');
    }
  }

  function copyValue(value) {
    copyText(value, t('common.copied', '已复制'));
  }

  /* ---------------------------------------------------------------- editor */

  function renderEditorView(pack) {
    if (!pack || pack.sample) return '';
    const resource = resourceById(pack, S.route.rid);
    if (!resource) return '';
    if (!S.editorPath || !(resource.files || []).some(function (file) { return file.path === S.editorPath; })) {
      S.editorPath = resource.files && resource.files[0] ? resource.files[0].path : null;
    }
    const file = (resource.files || []).filter(function (item) { return item.path === S.editorPath; })[0];
    if (!file) return '';
    const revision = resource.revisions && resource.revisions[file.path];
    const original = file.content;
    const mine = revision ? revision.after : original;
    const changed = Object.keys(changeMap(original, mine)).length;
    const wide = isEditorWide();
    const mode = wide ? (S.editorMode === 'diff' ? 'diff' : 'edit') : (S.editorMode || 'mine');
    const fileButtons = (resource.files || []).map(function (item) {
      const revised = resource.revisions && resource.revisions[item.path];
      return '<li><button class="file-row' + (item.path === file.path ? ' is-current' : '') + '" type="button" data-action="editor-file" data-path="' + esc(item.path) + '">' +
        phIcon('file') + '<span class="mono">' + esc(item.path) + '</span>' + (revised ? '<span class="rev-dot" aria-label="' + esc(t('resources.revisions', '已改')) + '"></span>' : '') +
      '</button></li>';
    }).join('');
    const revAction = revision
      ? '<button class="btn btn--sm" type="button" data-action="revert-revision" data-res="' + esc(resource.instanceId) + '" data-path="' + esc(file.path) + '" data-testid="revert-revision">' + phIcon('undo') + '<span>' + esc(t('editor.revert', '恢复上游原文')) + '</span></button>'
      : '<span class="chip">' + esc(t('editor.unchanged', '未改动')) + '</span>';
    const segmented = wide ? '' :
      '<div class="segmented editor-segmented" role="group" aria-label="' + esc(t('editor.viewMode', '查看方式')) + '">' +
        [['original', t('editor.original', '原文')], ['mine', t('editor.mine', '你的版本')], ['diff', t('editor.diff', '对比')]].map(function (item) {
          return '<button class="segmented-btn" type="button" aria-pressed="' + (mode === item[0]) + '" data-action="editor-mode" data-mode="' + item[0] + '">' + esc(item[1]) + '</button>';
        }).join('') +
      '</div>';
    const originalPane = '<section class="editor-pane"' + (wide || mode === 'original' ? '' : ' hidden') + '>' +
        '<div class="pane-head"><span>' + esc(t('editor.upstream', '上游原文')) + '</span><span class="mono">' + esc(resource.source.pinned || resource.source.ref) + '</span></div>' +
        '<div class="code" data-testid="editor-original">' + codeHTML(original) + '</div>' +
      '</section>';
    const minePane = '<section class="editor-pane editor-pane--edit"' + ((wide && mode === 'edit') || (!wide && mode === 'mine') ? '' : ' hidden') + '>' +
        '<div class="pane-head"><span>' + esc(t('editor.yours', '你的版本')) + '</span><span class="muted" id="editorStatus">' + esc(changed ? t('editor.changed', '已改') + ' ' + changed + ' ' + t('editor.changes', '处改动') : t('editor.unchanged', '未改动')) + ' · ' + esc(t('editor.saved', '自动保存到草稿')) + '</span></div>' +
        '<div class="code-edit">' +
          '<div class="gutter" id="mineGutter" aria-hidden="true">' + gutterHTML(mine, original) + '</div>' +
          '<textarea class="code-input" id="editorMine" data-testid="editor-mine" data-res="' + esc(resource.instanceId) + '" data-path="' + esc(file.path) + '" spellcheck="false" wrap="off" aria-label="' + esc(t('editor.yours', '你的版本')) + '">' + esc(mine) + '</textarea>' +
        '</div>' +
      '</section>';
    const diffPane = '<section class="editor-pane editor-pane--diff"' + ((wide && mode === 'diff') || (!wide && mode === 'diff') ? '' : ' hidden') + '>' +
        '<div class="pane-head"><span>' + esc(t('editor.diff', '对比')) + '</span><span class="muted">' + esc(t('editor.diffSub', '上游原文 ↔ 你的版本')) + '</span></div>' +
        '<div class="code diff" data-testid="editor-diff">' + diffHTML(original, mine) + '</div>' +
      '</section>';
    return '<section class="editor" data-testid="editor">' +
      '<header class="editor-head">' +
        '<a class="back-link" href="#/pack/' + encodeURIComponent(pack.id) + '">' + phIcon('chevronLeft') + '<span>' + esc(t('editor.back', '返回包')) + '</span></a>' +
        '<div class="editor-title"><h1>' + esc(resource.label || resource.name) + '</h1><p class="mono">' + esc(file.path) + '</p></div>' +
        '<div class="head-actions">' +
          '<span class="editor-changed" id="editorChanged">' + (changed ? changed + ' ' + esc(t('editor.changes', '处改动')) : esc(t('editor.unchanged', '未改动'))) + '</span>' +
          (wide ? '<button class="btn btn--sm" type="button" data-action="editor-mode" data-mode="' + (mode === 'diff' ? 'edit' : 'diff') + '">' + esc(mode === 'diff' ? t('editor.keepWriting', '继续写') : t('editor.viewDiff', '看对比')) + '</button>' : '') +
          '<span id="editorRevAction">' + revAction + '</span>' +
        '</div>' +
      '</header>' +
      '<div class="editor-body">' +
        '<aside class="editor-files" aria-label="' + esc(t('editor.filesLabel', '资源文件')) + '"><ul>' + fileButtons + '</ul></aside>' +
        '<div class="editor-main">' + segmented + '<div class="editor-panes">' + originalPane + minePane + diffPane + '</div></div>' +
      '</div>' +
    '</section>';
  }

  function codeHTML(text) {
    const lines = String(text == null ? '' : text).split('\n');
    return '<div class="code-lines">' + lines.map(function (line, index) {
      return '<div class="ln"><span class="no">' + (index + 1) + '</span><span class="tx">' + (line ? esc(line) : '&nbsp;') + '</span></div>';
    }).join('') + '</div>';
  }

  function gutterHTML(text, original) {
    const marks = changeMap(original, text);
    const lines = String(text == null ? '' : text).split('\n');
    return lines.map(function (_, index) {
      const type = marks[index + 1] || '';
      return '<span class="gutter-line">' +
        '<span class="editor-mark' + (type ? ' editor-mark--' + type : '') + '" aria-hidden="true">' + (type === 'add' ? '+' : type === 'change' ? '~' : '') + '</span>' +
        '<span class="gutter-no">' + (index + 1) + '</span>' +
      '</span>';
    }).join('');
  }

  function diffHTML(before, after) {
    const lines = diffLines(before, after);
    if (!lines.some(function (line) { return line.type !== 'eq'; })) {
      return '<p class="empty-inline">' + esc(t('editor.noDiff', '没有改动。')) + '</p>';
    }
    let oldNo = 0;
    let newNo = 0;
    return lines.map(function (line) {
      if (line.type === 'eq') { oldNo += 1; newNo += 1; }
      else if (line.type === 'del') oldNo += 1;
      else newNo += 1;
      const sign = line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' ';
      const no = line.type === 'add' ? newNo : oldNo;
      return '<div class="diff-line is-' + line.type + '"><span class="diff-no">' + no + '</span><span class="diff-sign">' + sign + '</span><span class="diff-text">' + (line.text ? esc(line.text) : '&nbsp;') + '</span></div>';
    }).join('');
  }

  function changedCount(resource, path) {
    const before = originalContent(resource, path);
    const after = effectiveContent(resource, path);
    return Object.keys(changeMap(before, after)).length;
  }

  function onEditorInput(textarea) {
    const pack = currentPack();
    if (!pack || pack.sample) return;
    const resource = resourceById(pack, textarea.dataset.res);
    if (!resource) return;
    const path = textarea.dataset.path;
    const before = originalContent(resource, path);
    const value = textarea.value;
    resource.revisions = resource.revisions || {};
    if (value === before) delete resource.revisions[path];
    else resource.revisions[path] = { before: before, after: value, at: nowIso() };
    pack.updatedAt = nowIso();
    save();
    const gutter = document.getElementById('mineGutter');
    if (gutter) gutter.innerHTML = gutterHTML(value, before);
    const changed = Object.keys(changeMap(before, value)).length;
    const status = document.getElementById('editorStatus');
    if (status) status.textContent = (changed ? t('editor.changed', '已改') + ' ' + changed + ' ' + t('editor.changes', '处改动') : t('editor.unchanged', '未改动')) + ' · ' + t('editor.saved', '自动保存到草稿');
    const summary = document.getElementById('editorChanged');
    if (summary) summary.textContent = changed ? changed + ' ' + t('editor.changes', '处改动') : t('editor.unchanged', '未改动');
    const action = document.getElementById('editorRevAction');
    if (action) {
      action.innerHTML = changed
        ? '<button class="btn btn--sm" type="button" data-action="revert-revision" data-res="' + esc(resource.instanceId) + '" data-path="' + esc(path) + '" data-testid="revert-revision">' + phIcon('undo') + '<span>' + esc(t('editor.revert', '恢复上游原文')) + '</span></button>'
        : '<span class="chip">' + esc(t('editor.unchanged', '未改动')) + '</span>';
    }
  }

  function openEditor(resourceId, path, mode) {
    const pack = currentPack();
    if (!pack || pack.sample) return;
    if (resourceId) S.selected = resourceId;
    S.editorPath = path || null;
    S.editorMode = mode === 'diff' ? 'diff' : 'edit';
    closeDialog();
    go('#/pack/' + encodeURIComponent(pack.id) + '/content/' + encodeURIComponent(resourceId));
    requestAnimationFrame(function () {
      const area = document.getElementById('editorMine');
      if (area && S.editorMode !== 'diff') area.focus();
    });
  }

  function revertRevision(resourceId, path) {
    const pack = currentPack();
    if (!pack || pack.sample) return;
    const resource = resourceById(pack, resourceId);
    if (!resource || !resource.revisions) return;
    confirmDialog({
      title: t('editor.revert', '恢复上游原文'),
      body: t('editor.revertConfirm', '这份文件回到上游原文，你改的会消失。'),
      danger: true,
      confirmLabel: t('editor.revertConfirmLabel', '恢复'),
      onConfirm: function () {
        delete resource.revisions[path];
        pack.updatedAt = nowIso();
        saveNow();
        render();
        toast(t('toast.reverted', '已恢复上游原文。'));
      }
    });
  }

  /* ---------------------------------------------------------------- dialogs + toast */

  function toast(message, tone) {
    const root = document.getElementById('toastRoot');
    if (!root) return;
    const element = document.createElement('div');
    element.className = 'toast' + (tone === 'error' ? ' toast--error' : '');
    element.setAttribute('data-testid', 'toast');
    element.innerHTML = phIcon(tone === 'error' ? 'alert' : 'check') + '<span class="toast-text"></span>';
    const text = element.querySelector('.toast-text');
    if (text) text.textContent = message;
    element.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    root.appendChild(element);
    while (root.children.length > 2) root.firstElementChild.remove();
    setTimeout(function () { element.remove(); }, 3600);
  }

  function clearToasts() {
    const root = document.getElementById('toastRoot');
    if (root) root.innerHTML = '';
  }

  function openDialog(opts) {
    closeDialog();
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog' + (opts.className ? ' ' + opts.className : '');
    if (opts.testid) dialog.setAttribute('data-testid', opts.testid);
    dialog.setAttribute('aria-labelledby', 'dialogTitle');
    dialog.innerHTML = '<div class="dialog-head">' +
        '<div><h2 class="dialog-title" id="dialogTitle">' + esc(opts.title || '') + '</h2>' +
        (opts.sub ? '<p class="dialog-sub">' + esc(opts.sub) + '</p>' : '') + '</div>' +
        '<button class="icon-btn dialog-close" type="button" data-close aria-label="' + esc(t('common.close', '关闭')) + '">' + phIcon('x') + '</button>' +
      '</div>' +
      '<div class="dialog-body">' + (opts.body || '') + '</div>' +
      (opts.foot ? '<div class="dialog-foot">' + opts.foot + '</div>' : '');
    document.getElementById('dialogRoot').appendChild(dialog);
    S.dialog = dialog;
    dialog.addEventListener('close', function () {
      dialog.remove();
      if (S.dialog === dialog) S.dialog = null;
    });
    dialog.addEventListener('click', function (event) {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
    dialog.showModal();
    dialog.addEventListener('keydown', function (event) {
      if (event.key !== 'Tab') return;
      const selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      const focusables = Array.prototype.slice.call(dialog.querySelectorAll(selector)).filter(function (element) {
        return element.getClientRects().length > 0;
      });
      if (!focusables.length) { event.preventDefault(); return; }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const inside = dialog.contains(active);
      if (event.shiftKey && (!inside || active === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    });
    if (opts.onMount) opts.onMount(dialog);
    return dialog;
  }

  function closeDialog() {
    if (S.dialog && S.dialog.open) S.dialog.close();
    S.dialog = null;
    S.confirm = null;
  }

  function confirmDialog(opts) {
    const dialog = openDialog({
      title: opts.title,
      body: '<p class="confirm-body">' + esc(opts.body).replace(/\n/g, '<br>') + '</p>',
      className: 'dialog--confirm',
      foot: '<span class="grow"></span>' +
        '<button class="btn btn--quiet" type="button" data-close>' + esc(t('common.cancel', '取消')) + '</button>' +
        '<button class="btn ' + (opts.danger ? 'btn--danger' : 'btn--primary') + '" type="button" data-confirm>' + esc(opts.confirmLabel || t('common.confirm', '确认')) + '</button>'
    });
    S.confirm = opts.onConfirm || null;
    dialog.addEventListener('close', function () { S.confirm = null; });
  }

  function setFormError(form, message) {
    let element = form.querySelector('.form-error');
    if (!element) {
      element = document.createElement('p');
      element.className = 'form-error';
      element.setAttribute('role', 'alert');
      form.appendChild(element);
    }
    element.textContent = message;
  }

  function clearFormError(form) {
    const element = form.querySelector('.form-error');
    if (element) element.textContent = '';
  }

  /* ---------------------------------------------------------------- import */

  function openImport(opts) {
    const pack = currentPack();
    if (!pack || pack.sample) return;
    S.importState = {
      packId: pack.id,
      source: opts.source || 'library',
      need: opts.need || null,
      step: 'list',
      query: '',
      type: 'all',
      selected: null,
      editable: false,
      refValue: '',
      refError: ''
    };
    const dialog = openDialog({
      title: t('import.title', '添加资源'),
      sub: t('import.sub', '先看清它给什么能力，再加。'),
      body: '',
      foot: '<span class="grow"></span>',
      className: 'dialog--wide',
      testid: 'import-dialog'
    });
    renderImport(dialog);
  }

  function renderImport(dialog) {
    const state = S.importState;
    if (!state || !dialog) return;
    const body = dialog.querySelector('.dialog-body');
    const foot = dialog.querySelector('.dialog-foot');
    if (!body || !foot) return;
    if (state.step === 'detail' && state.selected) {
      body.innerHTML = importDetailHTML();
      foot.innerHTML = '<button class="btn btn--quiet" type="button" data-action="import-back">' + phIcon('chevronLeft') + '<span>' + esc(t('common.back', '返回')) + '</span></button>' +
        '<span class="grow"></span>' +
        '<button class="btn btn--primary" type="button" data-action="import-add" data-testid="import-add">' + esc(t('import.add', '加入这个包')) + '</button>';
      requestAnimationFrame(function () {
        const first = body.querySelector('#importName') || foot.querySelector('[data-testid="import-add"]');
        if (first) first.focus();
      });
    } else {
      body.innerHTML = importSourceBar() + importViewHTML();
      foot.innerHTML = '<span class="grow"></span><button class="btn btn--quiet" type="button" data-close>' + esc(t('common.cancel', '取消')) + '</button>';
      requestAnimationFrame(function () {
        const target = body.querySelector('#importSearch') || body.querySelector('#refInput') || body.querySelector('[data-action="pick-folder"]');
        if (target) target.focus();
      });
    }
  }

  function importSourceBar() {
    const state = S.importState;
    const sources = [['library', t('import.library', '从库')], ['local', t('import.local', '从本机')], ['ref', t('import.ref', '一个引用')]];
    return '<div class="segmented" role="group" aria-label="' + esc(t('import.sourceLabel', '来源')) + '">' + sources.map(function (item) {
      return '<button class="segmented-btn" type="button" aria-pressed="' + (state.source === item[0]) + '" data-action="import-source" data-source="' + item[0] + '">' + esc(item[1]) + '</button>';
    }).join('') + '</div>';
  }

  function importViewHTML() {
    const state = S.importState;
    if (state.source === 'local') return importLocalHTML();
    if (state.source === 'ref') return importRefHTML();
    return importLibraryHTML();
  }

  function importLibraryHTML() {
    const state = S.importState;
    const types = [['all', t('import.filterAll', '全部')], ['skill', typeLabel('skill')], ['mcp', typeLabel('mcp')], ['knowledge', typeLabel('knowledge')], ['prompt', typeLabel('prompt')], ['tool2', typeLabel('tool2')]];
    return '<div class="import-tools">' +
        '<input class="input" id="importSearch" type="search" aria-label="' + esc(t('import.search', '搜索名字或能力')) + '" placeholder="' + esc(t('import.search', '搜索名字或能力')) + '" value="' + esc(state.query) + '">' +
        '<select class="select" id="importType" aria-label="' + esc(t('import.filterType', '按类型筛选')) + '">' + types.map(function (item) {
          return '<option value="' + item[0] + '"' + (state.type === item[0] ? ' selected' : '') + '>' + esc(item[1]) + '</option>';
        }).join('') + '</select>' +
      '</div>' +
      (state.need ? '<div class="callout callout--quiet"><p>' + esc(t('import.need', '补')) + ' <strong>' + esc(tokenLabel(state.need, findPack(state.packId))) + '</strong> · ' + esc(t('import.needBody', '下面只列能提供它的资源。')) + '</p>' +
        '<button class="link" type="button" data-action="import-clear-need">' + esc(t('import.clearNeed', '看全部资源')) + '</button></div>' : '') +
      '<div id="importList" class="import-list">' + importListHTML() + '</div>';
  }

  function importListHTML() {
    const state = S.importState;
    const pack = findPack(state.packId);
    let items = (D.catalog || []).slice();
    if (state.need) items = items.filter(function (item) { return (item.provides || []).indexOf(state.need) >= 0; });
    if (state.type !== 'all') items = items.filter(function (item) { return item.type === state.type; });
    if (state.query) {
      const query = state.query.toLowerCase();
      items = items.filter(function (item) {
        return (item.name + ' ' + (item.label || '') + ' ' + item.summary + ' ' + (item.provides || []).join(' ')).toLowerCase().indexOf(query) >= 0;
      });
    }
    if (!items.length) {
      return '<p class="empty-inline">' + esc(state.need ? t('import.noneForNeed', '库里没有能补这个的资源。试试本机或一个引用。') : t('import.empty', '没有匹配的资源。')) + '</p>';
    }
    return items.map(function (item) {
      const added = pack && (pack.resources || []).some(function (resource) { return resource.source && resource.source.ref === item.source.ref; });
      const firstProvide = (item.provides || [])[0];
      return '<button class="import-item' + (added ? ' is-added' : '') + '" type="button" data-action="import-item" data-id="' + esc(item.id) + '"' + (added ? ' disabled' : '') + ' data-testid="import-item">' +
        '<span class="import-icon">' + phIcon(typeIcon(item.type)) + '</span>' +
        '<span class="import-body">' +
          '<span class="import-name">' + esc(item.label || item.name) + '</span>' +
          '<span class="import-summary">' + esc(item.summary) + '</span>' +
        '</span>' +
        '<span class="import-side">' +
          '<span class="muted">' + esc(typeLabel(item.type)) + '</span>' +
          '<span class="muted">' + esc(firstProvide ? t('import.gives', '给') + ' ' + tokenLabel(firstProvide, pack) : '') + '</span>' +
        '</span>' +
        (added ? '<span class="chip">' + esc(t('import.already', '已在包里')) + '</span>' : '') +
      '</button>';
    }).join('');
  }

  function importLocalHTML() {
    return '<div class="import-local">' +
      '<p class="lede">' + esc(t('import.localHint', '选一个文件夹或几个文件。只读文本，类型先猜一次，你可以改。')) + '</p>' +
      '<div class="row">' +
        '<button class="btn btn--primary" type="button" data-action="pick-folder">' + phIcon('folder') + '<span>' + esc(t('import.pickFolder', '选择文件夹')) + '</span></button>' +
        '<button class="btn" type="button" data-action="pick-files">' + phIcon('file') + '<span>' + esc(t('import.pickFiles', '选择文件')) + '</span></button>' +
      '</div>' +
      '<input type="file" id="localFolder" webkitdirectory multiple hidden>' +
      '<input type="file" id="localFiles" multiple hidden>' +
      '<p class="field-hint">' + esc(t('import.localPrivacy', '不会上传。内容只留在这个包里。')) + '</p>' +
    '</div>';
  }

  function importRefHTML() {
    const state = S.importState;
    const examples = (D.catalog || []).slice(0, 3);
    return '<div class="import-ref">' +
      '<div class="field"><label class="field-label" for="refInput">' + esc(t('import.refLabel', '引用')) + '</label>' +
        '<input class="input mono" id="refInput" autocomplete="off" placeholder="npm:@scope/name@1.2.3" value="' + esc(state.refValue || '') + '">' +
        '<p class="field-hint">' + esc(t('import.refHint', 'npm:名字@版本 · github:作者/仓库/路径@commit')) + '</p></div>' +
      '<div class="row"><button class="btn btn--primary" type="button" data-action="resolve-ref">' + esc(t('import.resolve', '解析')) + '</button></div>' +
      (state.refError ? '<p class="form-error" role="alert">' + esc(state.refError) + '</p>' : '') +
      '<div class="field"><span class="field-label">' + esc(t('import.refExamples', '演示环境能解析的引用')) + '</span>' +
        '<div class="ref-examples">' + examples.map(function (item) {
          return '<button class="chip chip--mono" type="button" data-action="ref-example" data-ref="' + esc(item.source.ref) + '">' + esc(item.source.ref) + '</button>';
        }).join('') + '</div>' +
      '</div>' +
    '</div>';
  }

  function importDetailHTML() {
    const state = S.importState;
    const item = state.selected;
    if (!item) return '';
    const pack = findPack(state.packId);
    const editable = !!state.editable;
    const typeOptions = Object.keys(TYPES).map(function (type) {
      return '<option value="' + type + '"' + (item.type === type ? ' selected' : '') + '>' + esc(TYPES[type].label) + '</option>';
    }).join('');
    const needs = editable && document.getElementById('importNeeds')
      ? parseTokens(document.getElementById('importNeeds').value)
      : (item.needs || []);
    const available = new Set((pack.resources || []).reduce(function (all, resource) { return all.concat(resource.provides || []); }, []).concat(item.provides || []));
    const gaps = needs.filter(function (token) { return !available.has(token); });
    return '<div class="import-detail" data-testid="import-detail">' +
      '<div class="import-detail-head">' +
        '<span class="import-icon">' + phIcon(typeIcon(item.type)) + '</span>' +
        '<div><h3>' + esc(item.label || item.name) + '</h3><p class="muted">' + esc(item.summary) + '</p></div>' +
      '</div>' +
      '<div class="field"><label class="field-label" for="importName">' + esc(t('import.name', '名字')) + '</label>' +
        (editable ? '<input class="input" id="importName" value="' + esc(item.name) + '">' : '<p>' + esc(item.label || item.name) + '</p>') + '</div>' +
      '<div class="field"><label class="field-label" for="importType">' + esc(t('import.type', '类型')) + '</label>' +
        (editable ? '<select class="select" id="importType">' + typeOptions + '</select>' : '<p>' + esc(typeLabel(item.type)) + '</p>') + '</div>' +
      '<div class="field"><span class="field-label">' + esc(t('inspector.source', '来源')) + '</span><p class="mono">' + esc(item.source.ref) + '</p>' +
        '<p class="field-hint">' + esc(item.source.pinned ? t('inspector.pinned', '钉住的版本') + ' ' + item.source.pinned : t('inspector.unpinned', '本机资源，没钉版本。')) + ' · ' + esc(item.license || '—') + '</p></div>' +
      '<div class="field"><span class="field-label">' + esc(t('inspector.provides', '它给 agent 的')) + '</span>' +
        (editable ? '<textarea class="textarea mono" id="importProvides" aria-label="' + esc(t('inspector.provides', '它给 agent 的')) + '" rows="2">' + esc((item.provides || []).join('\n')) + '</textarea>' :
          ((item.provides || []).length ? '<ul class="token-list">' + item.provides.map(function (token) {
            return '<li><span>' + esc(tokenLabel(token, pack)) + '</span><span class="mono">' + esc(token) + '</span></li>';
          }).join('') + '</ul>' : '<p class="muted">' + esc(t('import.noProvides', '还没有能力声明。')) + '</p>')) +
      '</div>' +
      '<div class="field"><span class="field-label">' + esc(t('inspector.needs', '它需要的')) + '</span>' +
        (editable ? '<textarea class="textarea mono" id="importNeeds" aria-label="' + esc(t('inspector.needs', '它需要的')) + '" rows="2">' + esc((item.needs || []).join('\n')) + '</textarea>' :
          ((item.needs || []).length ? '<ul class="token-list">' + item.needs.map(function (token) {
            return '<li><span>' + esc(tokenLabel(token, pack)) + '</span><span class="mono">' + esc(token) + '</span></li>';
          }).join('') + '</ul>' : '<p class="muted">' + esc(t('import.noNeeds', '不需要其它能力。')) + '</p>')) +
      '</div>' +
      (gaps.length ? '<div class="callout callout--quiet"><p>' + esc(t('import.gapWarn', '加入后会有')) + ' ' + gaps.length + ' ' + esc(t('gaps.unit', '样')) + ' ' + esc(t('show.missing', '还没接上')) + '：' + esc(gaps.map(function (token) { return tokenLabel(token, pack); }).join('、')) + '</p></div>' : '') +
      '<div class="field"><span class="field-label">' + esc(t('import.files', '会带进的文件')) + '</span>' +
        '<ul class="file-list">' + (item.files || []).map(function (file) {
          return '<li><span class="file-row static">' + phIcon('file') + '<span class="mono">' + esc(file.path) + '</span></span></li>';
        }).join('') + '</ul>' +
      '</div>' +
    '</div>';
  }

  async function readLocalFiles(fileList) {
    const files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    const entries = [];
    for (const file of files) {
      if (!/\.(md|markdown|json|mjs|cjs|js|ts|sh|ps1|txt|ya?ml)$/i.test(file.name)) continue;
      if (file.size > 400000) continue;
      let content = '';
      try { content = await file.text(); } catch (error) { continue; }
      const relative = file.webkitRelativePath ? file.webkitRelativePath.split('/').slice(1).join('/') : file.name;
      entries.push({ path: relative || file.name, content: content });
    }
    if (!entries.length) { toast(t('import.noText', '没有可读取的文本文件。'), 'error'); return; }
    const first = files[0];
    const root = first.webkitRelativePath ? first.webkitRelativePath.split('/')[0] : first.name.replace(/\.[^.]+$/, '');
    S.importState.selected = {
      id: 'local-' + (slugify(root) || 'files'),
      name: root,
      label: root,
      type: inferLocalType(entries),
      summary: t('import.localSummary', '从本机加入') + ' · ' + entries.length + ' ' + t('import.filesUnit', '个文件'),
      source: { kind: 'local', label: t('source.local', '本机') + ' · ' + root, ref: 'local:' + root, pinned: '' },
      license: 'UNLICENSED',
      files: entries,
      provides: [],
      needs: []
    };
    S.importState.editable = true;
    S.importState.step = 'detail';
    renderImport(S.dialog);
  }

  function inferLocalType(files) {
    const names = files.map(function (file) { return file.path.toLowerCase(); });
    const json = files.filter(function (file) { return file.path.toLowerCase().endsWith('.json'); }).map(function (file) { return file.content; }).join('\n');
    if (names.some(function (name) { return name.endsWith('skill.md'); })) return 'skill';
    if (json.indexOf('"transport"') >= 0 || json.indexOf('"mcpServers"') >= 0) return 'mcp';
    if (names.some(function (name) { return name.indexOf('prompt') >= 0; }) && names.some(function (name) { return name.endsWith('.md'); })) return 'prompt';
    if (names.some(function (name) { return /\.(mjs|cjs|js|sh|ps1)$/.test(name); })) return 'tool2';
    return 'knowledge';
  }

  function resolveRefValue(value) {
    const ref = String(value || '').trim();
    if (!ref) return null;
    return (D.catalog || []).filter(function (item) {
      return item.source.ref === ref || item.id === ref || item.name === ref;
    })[0] || null;
  }

  function parseTokens(text) {
    return Array.from(new Set(String(text || '').split(/[\s,，]+/).map(function (item) { return item.trim(); }).filter(Boolean)));
  }

  function validateTokens(tokens) {
    for (const token of tokens) {
      if (!TOKEN_RE.test(token)) return t('import.badToken', '能力令牌写法不对：') + token;
    }
    return '';
  }

  function wouldCycle(pack, targetId, provides, needs) {
    const all = (pack.resources || []).map(function (resource) {
      return {
        id: resource.instanceId,
        provides: resource.instanceId === targetId ? provides : (resource.provides || []),
        needs: resource.instanceId === targetId ? needs : (resource.needs || [])
      };
    });
    const adjacency = new Map();
    all.forEach(function (item) { adjacency.set(item.id, []); });
    all.forEach(function (consumer) {
      consumer.needs.forEach(function (token) {
        all.forEach(function (provider) {
          if (provider.provides.indexOf(token) >= 0) adjacency.get(provider.id).push(consumer.id);
        });
      });
    });
    const state = new Map();
    function visit(node) {
      state.set(node, 1);
      const next = adjacency.get(node) || [];
      for (const child of next) {
        if (state.get(child) === 1) return true;
        if (!state.get(child) && visit(child)) return true;
      }
      state.set(node, 2);
      return false;
    }
    for (const node of adjacency.keys()) {
      if (!state.get(node) && visit(node)) return true;
    }
    return false;
  }

  function addImportedResource() {
    const state = S.importState;
    const pack = findPack(state.packId);
    if (!pack || !state.selected || pack.sample) return;
    const editable = !!state.editable;
    const nameInput = document.getElementById('importName');
    const typeInput = document.getElementById('importType');
    const providesInput = document.getElementById('importProvides');
    const needsInput = document.getElementById('importNeeds');
    const name = (editable && nameInput ? nameInput.value.trim() : state.selected.name) || state.selected.name;
    const type = editable && typeInput ? typeInput.value : state.selected.type;
    const provides = editable && providesInput ? parseTokens(providesInput.value) : (state.selected.provides || []);
    const needs = editable && needsInput ? parseTokens(needsInput.value) : (state.selected.needs || []);
    if (!name) { toast(t('import.needName', '给它一个名字。'), 'error'); return; }
    const tokenError = validateTokens(provides) || validateTokens(needs);
    if (tokenError) { toast(tokenError, 'error'); return; }
    if ((pack.resources || []).some(function (resource) { return resource.source.ref === state.selected.source.ref; })) {
      toast(t('toast.already', '已经在包里了。'), 'error');
      return;
    }
    const resource = {
      instanceId: uid('r'),
      id: state.selected.id || slugify(name),
      name: name,
      label: state.selected.label || name,
      type: type,
      summary: state.selected.summary,
      source: state.selected.source,
      license: state.selected.license,
      files: (state.selected.files || []).map(function (file) { return { path: file.path, content: file.content }; }),
      provides: provides,
      needs: needs,
      revisions: {},
      importedAt: nowIso()
    };
    pack.resources.push(resource);
    pack.updatedAt = nowIso();
    saveNow();
    closeDialog();
    S.selected = resource.instanceId;
    render();
    requestAnimationFrame(function () {
      const card = document.querySelector('[data-res="' + resource.instanceId + '"]');
      if (card) { card.scrollIntoView({ block: 'nearest' }); card.focus({ preventScroll: true }); }
    });
    toast(t('toast.imported', '加进来了。'));
  }

  function editCapabilitiesDialog(pack, resource) {
    if (!pack || pack.sample) return;
    const body = '<form class="form" id="capForm" data-form="capabilities" novalidate data-res="' + esc(resource.instanceId) + '">' +
      '<div class="field"><label class="field-label" for="capProvides">' + esc(t('inspector.provides', '它给 agent 的')) + '</label>' +
        '<textarea class="textarea mono" id="capProvides" name="provides" rows="3" autofocus>' + esc((resource.provides || []).join('\n')) + '</textarea>' +
        '<p class="field-hint">' + esc(t('cap.hintProvides', '一行一个令牌，例如 tool/lint@1。')) + '</p></div>' +
      '<div class="field"><label class="field-label" for="capNeeds">' + esc(t('inspector.needs', '它需要的')) + '</label>' +
        '<textarea class="textarea mono" id="capNeeds" name="needs" rows="3">' + esc((resource.needs || []).join('\n')) + '</textarea>' +
        '<p class="field-hint">' + esc(t('cap.hintNeeds', '缺的提供者会变成还没接上；成环会被拦下。')) + '</p></div>' +
    '</form>';
    openDialog({
      title: t('cap.title', '编辑能力') + ' · ' + (resource.label || resource.name),
      sub: t('cap.sub', '这是这个包怎么接线的唯一入口。'),
      body: body,
      foot: '<span class="grow"></span><button class="btn btn--quiet" type="button" data-close>' + esc(t('common.cancel', '取消')) + '</button>' +
        '<button class="btn btn--primary" type="submit" form="capForm">' + esc(t('common.save', '保存')) + '</button>'
    });
  }

  function updateCapabilities(form, pack, resource) {
    const provides = parseTokens(form.querySelector('#capProvides').value);
    const needs = parseTokens(form.querySelector('#capNeeds').value);
    const tokenError = validateTokens(provides) || validateTokens(needs);
    if (tokenError) { setFormError(form, tokenError); return; }
    if (wouldCycle(pack, resource.instanceId, provides, needs)) {
      setFormError(form, t('cap.cycle', '这样接会成环。'));
      return;
    }
    resource.provides = provides;
    resource.needs = needs;
    pack.updatedAt = nowIso();
    saveNow();
    closeDialog();
    render();
    toast(t('cap.saved', '能力已保存。'));
  }

  /* ---------------------------------------------------------------- selection + actions */

  function selectResource(id) {
    const pack = currentPack();
    if (!pack) return;
    S.selected = id;
    if (isWide()) {
      const aside = document.querySelector('.inspector');
      if (aside) aside.innerHTML = inspector(pack, !!pack.sample);
      $$('.resource-card').forEach(function (card) {
        card.classList.toggle('is-selected', card.getAttribute('data-res') === S.selected);
      });
    } else {
      const resource = resourceById(pack, id);
      if (resource) openResourceDialog(pack, resource);
    }
  }

  function openResourceDialog(pack, resource) {
    openDialog({
      title: resource.label || resource.name,
      sub: typeLabel(resource.type) + ' · ' + resource.source.label,
      body: '<div class="inspector inspector--dialog">' + resourceInspector(pack, resource, !!pack.sample, { hideHead: true }) + '</div>',
      foot: '<span class="grow"></span><button class="btn btn--quiet" type="button" data-close>' + esc(t('common.close', '关闭')) + '</button>'
    });
  }

  function copyText(text, message) {
    const done = function () { toast(message || t('common.copied', '已复制')); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else {
      fallback();
    }
    function fallback() {
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', 'readonly');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
        done();
      } catch (error) {
        toast(t('common.copyFail', '复制失败'), 'error');
      }
    }
  }

  function copyRef(ref) { copyText(ref, t('common.copied', '已复制')); }

  function duplicatePack(pack) {
    if (!pack || pack.sample) return;
    const copy = clone(pack);
    copy.id = uid('pack');
    copy.sample = false;
    copy.title = pack.title + ' 副本';
    copy.slug = uniqueSlugFrom(slugBase(pack.title, pack.slug), S.packs, copy.id);
    copy.resources = (copy.resources || []).map(function (resource) {
      return Object.assign({}, resource, { instanceId: uid('r'), revisions: clone(resource.revisions || {}) });
    });
    copy.rehearsals = {};
    copy.submitted = null;
    copy.createdAt = nowIso();
    copy.updatedAt = nowIso();
    S.packs.push(copy);
    saveNow();
    go('#/pack/' + encodeURIComponent(copy.id));
    toast(t('toast.duplicated', '复制了一份。'));
  }

  function copySample(sampleId) {
    const sample = S.samples.filter(function (item) { return item.id === sampleId; })[0] || (S.route.name === 'sample' ? findPack(sampleId) : null);
    if (!sample) return;
    const pack = clone(sample);
    pack.id = uid('pack');
    pack.sample = false;
    pack.title = sample.title;
    pack.slug = uniqueSlugFrom(slugBase(sample.title, sample.slug), S.packs, pack.id);
    pack.resources = (pack.resources || []).map(function (resource) {
      return Object.assign({}, resource, { instanceId: uid('r'), revisions: clone(resource.revisions || {}) });
    });
    pack.rehearsals = {};
    pack.submitted = null;
    pack.createdAt = nowIso();
    pack.updatedAt = nowIso();
    S.packs.push(pack);
    saveNow();
    go('#/pack/' + encodeURIComponent(pack.id));
    toast(t('toast.copiedSample', '已复制，可以开始改。'));
  }

  function deletePack(pack) {
    if (!pack || pack.sample) return;
    confirmDialog({
      title: t('workspace.delete', '删除'),
      body: t('workspace.deleteConfirm', '删掉这个包、它的资源和改动、排练记录。不能撤销。'),
      danger: true,
      confirmLabel: t('common.delete', '删除'),
      onConfirm: function () {
        S.packs = S.packs.filter(function (item) { return item.id !== pack.id; });
        saveNow();
        go('#/');
        toast(t('toast.deleted', '已删除。'));
      }
    });
  }

  function removeResource(pack, resource) {
    if (!pack || pack.sample || !resource) return;
    confirmDialog({
      title: t('inspector.remove', '从包里移除'),
      body: t('inspector.removeConfirm', '移除它，连同你在这个资源上的改动。'),
      danger: true,
      confirmLabel: t('common.remove', '移除'),
      onConfirm: function () {
        pack.resources = (pack.resources || []).filter(function (item) { return item.instanceId !== resource.instanceId; });
        pack.updatedAt = nowIso();
        if (S.selected === resource.instanceId) S.selected = null;
        saveNow();
        render();
        toast(t('toast.removed', '已移除。'));
      }
    });
  }

  function resetDemo() {
    confirmDialog({
      title: t('home.reset', '重置演示数据'),
      body: t('home.resetConfirm', '所有包、改动和排练记录都会清掉，回到初始状态。不能撤销。'),
      danger: true,
      confirmLabel: t('home.reset', '重置'),
      onConfirm: function () {
        try { localStorage.removeItem(STORE_KEY); } catch (error) { /* ignore */ }
        S.packs = [];
        hydrateSamples();
        saveNow();
        go('#/');
        toast(t('toast.reset', '演示数据已重置。'));
      }
    });
  }

  function clearHomeFilters() {
    S.home.query = '';
    S.home.status = 'all';
    save();
    render();
  }

  function renderHomeList() {
    const root = document.getElementById('packList');
    if (!root) return;
    root.innerHTML = packListHTML(visiblePacks());
  }

  function scrollExamples() {
    const target = document.getElementById('examples');
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const first = target.querySelector('.sample-card');
    if (first) first.focus({ preventScroll: true });
  }

  function toggleTheme() {
    S.theme = S.theme === 'dark' ? 'light' : 'dark';
    updateChrome();
    saveNow();
  }

  /* ---------------------------------------------------------------- events */

  function onClick(event) {
    const closeButton = event.target.closest('[data-close]');
    if (closeButton) { closeDialog(); return; }
    const confirmButton = event.target.closest('[data-confirm]');
    if (confirmButton) {
      const run = S.confirm;
      closeDialog();
      if (run) run();
      return;
    }
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const action = target.getAttribute('data-action');
    const pack = currentPack();

    if (action === 'scroll-examples') {
      event.preventDefault();
      scrollExamples();
      return;
    }
    if (action === 'toggle-theme') { toggleTheme(); return; }
    if (action === 'new-pack') { newPackDialog(); return; }
    if (action === 'reset-demo') { resetDemo(); return; }
    if (action === 'clear-home-filters') { clearHomeFilters(); return; }
    if (action === 'copy-value') { copyValue(target.getAttribute('data-value') || ''); return; }

    if (!pack) return;

    if (action === 'edit-pack') { editPackDialog(pack); return; }
    if (action === 'duplicate-pack') { duplicatePack(pack); return; }
    if (action === 'delete-pack') { deletePack(pack); return; }
    if (action === 'copy-sample') { copySample(target.getAttribute('data-id') || pack.id); return; }
    if (action === 'select-resource') { selectResource(target.getAttribute('data-id')); return; }
    if (action === 'copy-ref') { copyRef(target.getAttribute('data-ref') || ''); return; }

    if (action === 'open-editor') {
      openEditor(target.getAttribute('data-res'), target.getAttribute('data-path'), target.getAttribute('data-mode'));
      return;
    }
    if (action === 'editor-file') { S.editorPath = target.getAttribute('data-path'); render(); requestAnimationFrame(function () { const area = document.getElementById('editorMine'); if (area) area.focus(); }); return; }
    if (action === 'editor-mode') {
      S.editorMode = target.getAttribute('data-mode') || 'edit';
      render();
      requestAnimationFrame(function () { const area = document.getElementById('editorMine'); if (area && S.editorMode !== 'diff') area.focus(); });
      return;
    }
    if (action === 'revert-revision') { revertRevision(target.getAttribute('data-res'), target.getAttribute('data-path')); return; }
    if (action === 'edit-capabilities') {
      const resource = resourceById(pack, target.getAttribute('data-res'));
      if (resource) editCapabilitiesDialog(pack, resource);
      return;
    }
    if (action === 'remove-resource') {
      const resource = resourceById(pack, target.getAttribute('data-res'));
      if (resource) removeResource(pack, resource);
      return;
    }

    if (action === 'import-open') {
      openImport({ source: target.getAttribute('data-source') || 'library', need: target.getAttribute('data-need') || null });
      return;
    }
    if (action === 'import-source') {
      S.importState.source = target.getAttribute('data-source');
      S.importState.step = 'list';
      S.importState.selected = null;
      S.importState.editable = false;
      S.importState.refError = '';
      renderImport(S.dialog);
      return;
    }
    if (action === 'import-item') {
      const item = (D.catalog || []).filter(function (entry) { return entry.id === target.getAttribute('data-id'); })[0];
      if (!item) return;
      S.importState.selected = item;
      S.importState.editable = false;
      S.importState.step = 'detail';
      renderImport(S.dialog);
      return;
    }
    if (action === 'import-back') {
      S.importState.step = 'list';
      S.importState.selected = null;
      S.importState.editable = false;
      renderImport(S.dialog);
      return;
    }
    if (action === 'import-add') { addImportedResource(); return; }
    if (action === 'import-clear-need') { S.importState.need = null; renderImport(S.dialog); return; }
    if (action === 'pick-folder') { const input = document.getElementById('localFolder'); if (input) input.click(); return; }
    if (action === 'pick-files') { const input = document.getElementById('localFiles'); if (input) input.click(); return; }
    if (action === 'resolve-ref') {
      const input = document.getElementById('refInput');
      const value = input ? input.value : S.importState.refValue;
      const item = resolveRefValue(value);
      if (!item) { S.importState.refError = t('import.resolveFail', '演示环境只解析示例引用。'); renderImport(S.dialog); return; }
      S.importState.selected = item;
      S.importState.editable = false;
      S.importState.step = 'detail';
      renderImport(S.dialog);
      return;
    }
    if (action === 'ref-example') {
      const ref = target.getAttribute('data-ref');
      S.importState.refValue = ref;
      const item = resolveRefValue(ref);
      if (item) {
        S.importState.selected = item;
        S.importState.editable = false;
        S.importState.step = 'detail';
      }
      renderImport(S.dialog);
      return;
    }

    if (action === 'start-rehearsal') { startRehearsal(); return; }
    if (action === 'cancel-rehearsal') { cancelRehearsal(); return; }
    if (action === 'rehearsal-host') {
      const host = target.getAttribute('data-host');
      S.rehearsalHost = host;
      S.rehearsalResultHost = rehearsalOf(pack, host) ? host : null;
      render();
      return;
    }
    if (action === 'download-artifact') { downloadArtifact(); return; }
  }

  function onSubmit(event) {
    const form = event.target;
    if (!form || !form.matches || !form.matches('form')) return;
    if (form.id === 'newPackForm') { event.preventDefault(); createPack(form); return; }
    if (form.id === 'editPackForm') {
      event.preventDefault();
      const pack = currentPack();
      if (pack) updatePack(form, pack);
      return;
    }
    if (form.id === 'handoffForm') { event.preventDefault(); submitHandoff(form); return; }
    if (form.id === 'capForm') {
      event.preventDefault();
      const pack = currentPack();
      const resource = pack ? resourceById(pack, form.getAttribute('data-res')) : null;
      if (pack && resource) updateCapabilities(form, pack, resource);
      return;
    }
  }

  function onInput(event) {
    const target = event.target;
    if (!target || !target.id) return;
    if (target.id === 'editorMine') { onEditorInput(target); return; }
    if (target.id === 'homeSearch') { S.home.query = target.value; renderHomeList(); return; }
    if (target.id === 'importSearch') {
      if (!S.importState) return;
      S.importState.query = target.value;
      renderImport(S.dialog);
      return;
    }
    if (target.id === 'refInput') { if (S.importState) S.importState.refValue = target.value; return; }
    if (target.id === 'handoffVersion') {
      const id = document.getElementById('handoffIdVersion');
      if (id) id.textContent = target.value;
      return;
    }
  }

  function onChange(event) {
    const target = event.target;
    if (!target || !target.id) return;
    if (target.id === 'homeStatus') {
      S.home.status = target.value;
      save();
      S.focusNext = '#homeStatus';
      render();
      return;
    }
    if (target.id === 'importType') {
      if (!S.importState) return;
      S.importState.type = target.value;
      renderImport(S.dialog);
      return;
    }
    if (target.id === 'localFolder' || target.id === 'localFiles') {
      readLocalFiles(target.files);
      return;
    }
  }

  function onKeydown(event) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const nav = event.target.closest ? event.target.closest('.modes') : null;
    if (!nav) return;
    const tabs = $$('.mode-tab', nav);
    const current = tabs.filter(function (tab) { return tab.getAttribute('aria-current') === 'page'; })[0] || tabs[0];
    const index = tabs.indexOf(current);
    const next = event.key === 'ArrowLeft' ? index - 1 : index + 1;
    if (next < 0 || next >= tabs.length) return;
    event.preventDefault();
    S.focusNext = '.mode-tab[data-mode="' + tabs[next].getAttribute('data-mode') + '"]';
    go(tabs[next].getAttribute('href'));
  }

  function resize() {
    const wide = isWide();
    const editorWide = isEditorWide();
    if (wide !== S.wide || editorWide !== S.editorWide) {
      S.wide = wide;
      S.editorWide = editorWide;
      render();
    }
  }

  /* ---------------------------------------------------------------- boot */

  function boot() {
    const main = document.getElementById('main');
    if (!window.PH_LIB || typeof window.PH_LIB.contentHashOf !== 'function') {
      console.error('Packhub Studio: lib.js 未加载');
      if (main) main.innerHTML = '<section class="fatal"><h1>Studio 没起来</h1><p>lib.js 没有加载。检查 app/lib.js 是否存在。</p></section>';
      return;
    }
    loadState();
    const themeParam = new URLSearchParams(location.search).get('theme');
    if (themeParam === 'light' || themeParam === 'dark') S.theme = themeParam;
    hydrateSamples();
    S.theme = S.theme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    S.wide = isWide();
    S.editorWide = isEditorWide();
    S.route = parseRoute();
    if (!location.hash) history.replaceState(null, '', '#/');
    updateChrome();
    document.addEventListener('click', onClick);
    document.addEventListener('submit', onSubmit);
    document.addEventListener('input', onInput);
    document.addEventListener('change', onChange);
    document.addEventListener('keydown', onKeydown);
    document.addEventListener('scroll', function (event) {
      if (event.target && event.target.id === 'editorMine') {
        const gutter = document.getElementById('mineGutter');
        if (gutter) gutter.scrollTop = event.target.scrollTop;
      }
    }, true);
    document.addEventListener('visibilitychange', function () { if (document.hidden) saveNow(); });
    window.addEventListener('beforeunload', saveNow);
    window.addEventListener('hashchange', applyRoute);
    let resizeTimer = 0;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resize, 140);
    });
    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
