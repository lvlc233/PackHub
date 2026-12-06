/* Packhub Studio v2 — producer workbench. No dependencies, no modules. */
(function () {
  'use strict';

  const C = window.PH_COPY || {};
  const D = window.PH_DATA || { catalog: [], samples: [], registry: [] };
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

  const STORE_KEY = 'packhub.studio.v2';
  const TOKEN_RE = /^(tool|skill|content|config)\/[a-z][a-z0-9-]*@[1-9][0-9]*$/;
  const SLUG_RE = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;
  const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

  const S = {
    packs: [],
    samples: [],
    registry: [],
    theme: 'light',
    route: { name: 'home', key: 'home' },
    lastKey: '',
    selected: null,
    editorPath: null,
    editorMode: 'mine',
    proofHost: null,
    verify: null,
    dialog: null,
    importState: null,
    confirm: null,
    saveTimer: 0,
    toastSeq: 0,
    focusSegmented: false,
    proofResultHost: null,
    registryQuery: '',
    home: { view: 'list', query: '', status: 'all', host: 'all', sort: 'updated' }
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

  function fmtRelative(iso) {
    const time = Date.parse(iso);
    if (Number.isNaN(time)) return '';
    const delta = Date.now() - time;
    if (delta < 0) return '刚刚';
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

  function fnv(value) {
    let hash = 0x811c9dc5;
    const text = String(value);
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return 'fnv-' + (hash >>> 0).toString(16).padStart(8, '0');
  }

  function signatureSource(pack) {
    const resources = (pack.resources || []).map(function (r) {
      const files = (r.files || []).map(function (f) {
        return { path: f.path, content: f.content };
      }).sort(function (a, b) { return a.path.localeCompare(b.path); });
      const revisions = Object.keys(r.revisions || {}).sort().map(function (path) {
        return { path: path, after: r.revisions[path].after };
      });
      return {
        instanceId: r.instanceId,
        id: r.id,
        type: r.type,
        ref: r.source && r.source.ref ? r.source.ref : '',
        files: files,
        revisions: revisions
      };
    }).sort(function (a, b) { return String(a.instanceId).localeCompare(String(b.instanceId)); });
    return JSON.stringify({
      slug: pack.slug || '',
      title: pack.title || '',
      promise: pack.promise || '',
      license: pack.license || '',
      hosts: (pack.hosts || []).slice().sort(),
      resources: resources
    });
  }

  function fingerprint(pack) { return fnv(signatureSource(pack)); }

  function stateFingerprint(pack) {
    return fnv(JSON.stringify({
      slug: pack.slug || '',
      title: pack.title || '',
      promise: pack.promise || '',
      version: pack.version || '',
      license: pack.license || '',
      visibility: pack.visibility || '',
      content: fingerprint(pack)
    }));
  }

  function findPack(id) {
    return S.packs.find(function (p) { return p.id === id; }) || S.samples.find(function (p) { return p.id === id; }) || null;
  }

  function currentPack() {
    return S.route.id ? findPack(S.route.id) : null;
  }

  function findRegistryEntry(name) {
    return S.registry.find(function (entry) { return entry.name === name; }) || null;
  }

  function isWide() { return window.matchMedia('(min-width: 1000px)').matches; }
  function isEditorWide() { return window.matchMedia('(min-width: 900px)').matches; }

  function typeLabel(type) { return (TYPES[type] || TYPES.knowledge).label; }
  function typeIcon(type) { return (TYPES[type] || TYPES.knowledge).icon; }

  function capForm(token) { return String(token || '').split('/')[0] || ''; }
  function capFormLabel(token) {
    return { tool: '工具调用', skill: '技能', content: '内容', config: '配置' }[capForm(token)] || '能力';
  }
  function capName(token) {
    const tail = String(token || '').split('/')[1] || token || '';
    return tail.split('@')[0];
  }

  function capabilityModel(pack) {
    const map = new Map();
    const resources = pack.resources || [];
    resources.forEach(function (r) {
      (r.provides || []).forEach(function (token) {
        if (!map.has(token)) map.set(token, { token: token, providers: [], consumers: [] });
        map.get(token).providers.push(r);
      });
      (r.needs || []).forEach(function (token) {
        if (!map.has(token)) map.set(token, { token: token, providers: [], consumers: [] });
        map.get(token).consumers.push(r);
      });
    });
    const tokens = Array.from(map.values()).sort(function (a, b) { return a.token.localeCompare(b.token); });
    const gaps = tokens.filter(function (item) { return item.consumers.length > 0 && item.providers.length === 0; });
    return { tokens: tokens, gaps: gaps };
  }

  function resourceById(pack, instanceId) {
    return (pack.resources || []).find(function (r) { return r.instanceId === instanceId; }) || null;
  }

  function revisionsOf(resource) {
    return resource && resource.revisions ? Object.keys(resource.revisions).sort() : [];
  }

  function effectiveContent(resource, path) {
    if (!resource) return '';
    const revision = resource.revisions && resource.revisions[path];
    if (revision) return revision.after;
    const file = (resource.files || []).find(function (f) { return f.path === path; });
    return file ? file.content : '';
  }

  function originalContent(resource, path) {
    if (!resource) return '';
    const file = (resource.files || []).find(function (f) { return f.path === path; });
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

  function verifiedHosts(pack) {
    const fp = fingerprint(pack);
    return (pack.hosts || []).filter(function (host) {
      const proof = pack.proofs && pack.proofs[host];
      return proof && proof.ok && proof.fingerprint === fp;
    });
  }

  function staleProofs(pack) {
    const fp = fingerprint(pack);
    return Object.keys(pack.proofs || {}).filter(function (host) {
      const proof = pack.proofs[host];
      return proof && proof.ok && proof.fingerprint !== fp;
    });
  }

  function isDirty(pack) {
    return !!(pack.shipped && pack.shipped.stateFingerprint !== stateFingerprint(pack));
  }

  function nextStep(pack) {
    if (!(pack.resources || []).length) return { kind: 'add' };
    const model = capabilityModel(pack);
    if (model.gaps.length) return { kind: 'gaps', gaps: model.gaps };
    if (pack.shipped && !isDirty(pack)) return { kind: 'published' };
    const fresh = verifiedHosts(pack);
    if (fresh.length < (pack.hosts || []).length) {
      return { kind: 'verify', missing: (pack.hosts || []).filter(function (h) { return fresh.indexOf(h) < 0; }) };
    }
    if (!pack.shipped || isDirty(pack)) return { kind: 'ship' };
    return { kind: 'published' };
  }

  function statusOf(pack) {
    const fresh = verifiedHosts(pack);
    if (pack.shipped) {
      if (!isDirty(pack)) return { key: 'published', label: '已发布', tone: 'published' };
      if (!fresh.length) return { key: 'stale', label: '需重新排练', tone: 'warn' };
      return { key: 'dirty', label: '有未发布改动', tone: 'warn' };
    }
    if (fresh.length) return { key: 'verified', label: '已验证', tone: 'ok' };
    if (staleProofs(pack).length) return { key: 'stale', label: '需重新排练', tone: 'warn' };
    return { key: 'draft', label: '草稿', tone: 'draft' };
  }

  function statusPill(pack) {
    const status = statusOf(pack);
    return '<span class="status-pill status-pill--' + status.tone + '" data-testid="status-pill">' + esc(status.label) + '</span>';
  }

  function hostChips(pack, verified) {
    const ok = verified || verifiedHosts(pack);
    return (pack.hosts || []).map(function (host) {
      const isOk = ok.indexOf(host) >= 0;
      return '<span class="chip chip--host' + (isOk ? ' chip--ok' : '') + '">' +
        (isOk ? phIcon('check') : '') + esc(host) + '</span>';
    }).join('');
  }

  function downloads(name, text, mime) {
    try {
      const blob = new Blob([text], { type: mime || 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    } catch (error) {
      toast('下载失败：' + error.message, 'error');
    }
  }

  function copyText(text) {
    const done = function () { toast(t('proof.copied', '已复制')); };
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
        toast('复制失败', 'error');
      }
    }
  }

  function delay(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

  /* ---------------------------------------------------------------- persistence */

  function save() {
    clearTimeout(S.saveTimer);
    S.saveTimer = setTimeout(saveNow, 180);
  }

  function saveNow() {
    clearTimeout(S.saveTimer);
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        version: 2,
        theme: S.theme,
        packs: S.packs,
        registry: S.registry,
        home: { view: S.home.view, status: S.home.status, host: S.home.host, sort: S.home.sort }
      }));
    } catch (error) {
      /* localStorage can be unavailable on locked-down file:// setups. */
    }
  }

  function sanitizePack(pack) {
    if (!pack || typeof pack !== 'object' || !pack.id) return null;
    return {
      id: String(pack.id),
      sample: false,
      title: pack.title || '未命名包',
      slug: pack.slug || 'you/untitled',
      promise: pack.promise || '',
      version: pack.version || '0.1.0',
      license: pack.license || 'MIT',
      visibility: pack.visibility === 'public' ? 'public' : 'internal',
      hosts: Array.isArray(pack.hosts) && pack.hosts.length ? pack.hosts.filter(function (h) { return HOSTS.some(function (x) { return x.id === h; }); }) : ['dsh'],
      createdAt: pack.createdAt || nowIso(),
      updatedAt: pack.updatedAt || pack.createdAt || nowIso(),
      resources: Array.isArray(pack.resources) ? pack.resources.filter(function (r) { return r && r.id; }).map(function (r) {
        return Object.assign({}, r, {
          instanceId: r.instanceId || uid('r'),
          revisions: r.revisions && typeof r.revisions === 'object' ? r.revisions : {},
          files: Array.isArray(r.files) ? r.files : [],
          provides: Array.isArray(r.provides) ? r.provides : [],
          needs: Array.isArray(r.needs) ? r.needs : [],
          source: r.source || { kind: 'local', label: '本机', ref: 'local:unknown', pinned: '本机文件' }
        });
      }) : [],
      proofs: pack.proofs && typeof pack.proofs === 'object' ? pack.proofs : {},
      shipped: pack.shipped || null
    };
  }

  function loadState() {
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (error) { stored = null; }
    if (stored && stored.theme === 'dark') S.theme = 'dark';
    else if (stored && stored.theme === 'light') S.theme = 'light';
    else S.theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    if (stored && Array.isArray(stored.packs)) {
      S.packs = stored.packs.map(sanitizePack).filter(Boolean);
    }
    if (stored && Array.isArray(stored.registry)) {
      S.registry = stored.registry;
    } else {
      S.registry = clone(Array.isArray(D.registry) ? D.registry : []);
    }
    if (stored && stored.home && typeof stored.home === 'object') {
      if (stored.home.view === 'list' || stored.home.view === 'grid') S.home.view = stored.home.view;
      if (['all', 'draft', 'verified', 'published', 'dirty', 'stale'].indexOf(stored.home.status) >= 0) S.home.status = stored.home.status;
      if (stored.home.host === 'all' || HOSTS.some(function (host) { return host.id === stored.home.host; })) S.home.host = stored.home.host;
      if (['updated', 'title', 'status'].indexOf(stored.home.sort) >= 0) S.home.sort = stored.home.sort;
    }
  }

  function hydrateSamples() {
    S.samples = clone(Array.isArray(D.samples) ? D.samples : []);
    S.samples.forEach(function (pack) {
      pack.sample = true;
      pack.proofs = pack.proofs && typeof pack.proofs === 'object' ? pack.proofs : {};
      pack.resources = (pack.resources || []).map(function (r, index) {
        return Object.assign({}, r, {
          instanceId: r.instanceId || ('sample_' + index),
          revisions: r.revisions && typeof r.revisions === 'object' ? r.revisions : {},
          files: Array.isArray(r.files) ? r.files : [],
          provides: Array.isArray(r.provides) ? r.provides : [],
          needs: Array.isArray(r.needs) ? r.needs : [],
          source: r.source || { kind: 'library', label: '示例', ref: 'sample:' + r.id, pinned: '示例' }
        });
      });
      Object.keys(pack.proofs).forEach(function (host) {
        const proof = pack.proofs[host];
        if (proof && proof.ok) proof.fingerprint = fingerprint(pack);
      });
    });
  }

  /* ---------------------------------------------------------------- chrome + shell */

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
    const active = S.route.name === 'registry' || S.route.name === 'registryEntry' ? 'registry' : S.route.name === 'new' ? 'new' : 'library';
    $$('[data-nav]').forEach(function (link) {
      link.classList.toggle('is-active', link.getAttribute('data-nav') === active);
    });
  }

  function setCrumb(pack, route) {
    const crumb = document.getElementById('crumb');
    if (!crumb) return;
    if (!pack) {
      if (route.name === 'registryEntry') crumb.textContent = route.id;
      else crumb.textContent = '';
      return;
    }
    let suffix = '';
    if (route.name === 'proof' || route.name === 'sampleProof') suffix = '排练';
    if (route.name === 'ship') suffix = '发布';
    if (route.name === 'editor') {
      const resource = resourceById(pack, route.rid);
      suffix = resource ? resource.name : '内容';
    }
    crumb.textContent = suffix ? pack.title + ' / ' + suffix : pack.title;
  }

  function render() {
    updateChrome();
    const route = S.route;
    const pack = route.id ? findPack(route.id) : null;
    const packRoute = route.name === 'workspace' || route.name === 'sample' || route.name === 'editor' || route.name === 'proof' || route.name === 'sampleProof' || route.name === 'ship';
    if (packRoute && !pack) {
      location.hash = '#/';
      return;
    }
    let html = '';
    if (route.name === 'home') html = renderHome();
    else if (route.name === 'new') html = renderNewPack();
    else if (route.name === 'registry') html = renderRegistry();
    else if (route.name === 'registryEntry') html = renderRegistryEntry(route.id);
    else if (route.name === 'workspace' || route.name === 'sample') html = renderWorkspace(pack);
    else if (route.name === 'editor') html = renderEditorView(pack);
    else if (route.name === 'proof' || route.name === 'sampleProof') html = renderProofView(pack, route.name === 'sampleProof');
    else if (route.name === 'ship') html = renderShipView(pack);
    else html = renderHome();

    const main = document.getElementById('main');
    main.innerHTML = html;
    setCrumb(pack, route);
    document.title = pack ? pack.title + ' · Packhub Studio' : (route.name === 'registry' ? '仓库 · Packhub Studio' : route.name === 'new' ? '新建包 · Packhub Studio' : 'Packhub Studio');
    updateChrome();
    if (route.key !== S.lastKey) {
      S.lastKey = route.key;
      window.scrollTo(0, 0);
      /* focus is intentionally deferred; main is a landmark, not a form control. */
    }
  }

  /* ---------------------------------------------------------------- home */

  function renderHome() {
    const samples = S.samples;
    const hasPacks = S.packs.length > 0;
    const visible = visiblePacks();
    return '<section class="home" data-testid="home">' +
      '<header class="hero">' +
        '<p class="eyebrow">工作副本</p>' +
        '<h1 class="display">库</h1>' +
        '<p class="lede">你的草稿。可以反复改、反复排练；发布之后，版本才进入仓库。</p>' +
      '</header>' +
      '<section class="section" data-testid="pack-list" aria-labelledby="yourPacksTitle">' +
        '<div class="section-head portfolio-head">' +
          '<h2 class="section-title" id="yourPacksTitle">你的工作副本</h2>' +
          (hasPacks ? '<span class="portfolio-count" data-testid="home-count">' + homeCountText(visible.length) + '</span>' : '') +
        '</div>' +
        (hasPacks ? portfolioBar() : '') +
        '<div id="packList">' + packListHTML(visible) + '</div>' +
      '</section>' +
      (samples.length ? '<section class="section examples" id="examples" aria-labelledby="examplesTitle">' +
        '<div class="section-head">' +
          '<div><h2 class="section-title" id="examplesTitle">' + esc(t('home.examplesTitle', '示例')) + '</h2>' +
          '<p class="section-note">' + esc(t('home.examplesLede', '只读。看一个包可以长成什么样。')) + '</p></div>' +
        '</div>' +
        '<div class="sample-list">' + samples.map(sampleCard).join('') + '</div>' +
      '</section>' : '') +
      '<footer class="page-foot">' +
        '<span class="muted">' + esc(t('home.footer', '演示数据只保存在这台机器。')) + '</span>' +
        '<button class="link-btn" type="button" data-action="reset-demo">' + esc(t('home.reset', '重置演示数据')) + '</button>' +
      '</footer>' +
    '</section>';
  }

  var HOME_STATUS = [
    ['all', '全部'],
    ['draft', '草稿'],
    ['verified', '已验证'],
    ['published', '已发布'],
    ['dirty', '有改动'],
    ['stale', '需重新排练']
  ];

  function visiblePacks() {
    let packs = S.packs.slice();
    const query = S.home.query.trim().toLowerCase();
    if (query) {
      packs = packs.filter(function (pack) {
        const haystack = [
          pack.title, pack.promise, pack.slug, (pack.hosts || []).join(' '),
          (pack.resources || []).map(function (resource) { return resource.name; }).join(' ')
        ].join(' ').toLowerCase();
        return haystack.indexOf(query) >= 0;
      });
    }
    if (S.home.status !== 'all') {
      packs = packs.filter(function (pack) { return statusOf(pack).key === S.home.status; });
    }
    if (S.home.host !== 'all') {
      packs = packs.filter(function (pack) { return (pack.hosts || []).indexOf(S.home.host) >= 0; });
    }
    const statusOrder = { draft: 0, stale: 1, verified: 2, dirty: 3, published: 4 };
    packs.sort(function (a, b) {
      if (S.home.sort === 'title') return String(a.title).localeCompare(String(b.title), 'zh-CN');
      if (S.home.sort === 'status') {
        const orderOf = function (pack) {
          const key = statusOf(pack).key;
          return Object.prototype.hasOwnProperty.call(statusOrder, key) ? statusOrder[key] : 9;
        };
        return orderOf(a) - orderOf(b)
          || String(a.title).localeCompare(String(b.title), 'zh-CN');
      }
      return String(b.updatedAt).localeCompare(String(a.updatedAt));
    });
    return packs;
  }

  function homeCountText(visible) {
    if (visible === S.packs.length) return String(S.packs.length);
    return visible + ' / ' + S.packs.length;
  }

  function portfolioBar() {
    const statusOptions = HOME_STATUS.map(function (item) {
      return '<option value="' + item[0] + '"' + (S.home.status === item[0] ? ' selected' : '') + '>' + esc(item[1]) + '</option>';
    }).join('');
    const hostOptions = [['all', '全部宿主']].concat(HOSTS.map(function (host) { return [host.id, host.name]; })).map(function (item) {
      return '<option value="' + item[0] + '"' + (S.home.host === item[0] ? ' selected' : '') + '>' + esc(item[1]) + '</option>';
    }).join('');
    const sortOptions = [['updated', '最近修改'], ['title', '名称'], ['status', '状态']].map(function (item) {
      return '<option value="' + item[0] + '"' + (S.home.sort === item[0] ? ' selected' : '') + '>' + esc(item[1]) + '</option>';
    }).join('');
    return '<div class="portfolio-bar" data-testid="portfolio-bar">' +
      '<div class="portfolio-search">' + phIcon('search') +
        '<input class="input" id="homeSearch" type="search" data-testid="home-search" aria-label="搜索包" placeholder="搜索包、资源、宿主" value="' + esc(S.home.query) + '">' +
      '</div>' +
      '<select class="select" id="homeStatus" data-testid="home-status" aria-label="按状态筛选">' + statusOptions + '</select>' +
      '<select class="select" id="homeHost" data-testid="home-host" aria-label="按宿主筛选">' + hostOptions + '</select>' +
      '<select class="select" id="homeSort" data-testid="home-sort" aria-label="排序">' + sortOptions + '</select>' +
      '<div class="segmented portfolio-view" role="group" aria-label="视图">' +
        '<button class="segmented-btn" type="button" aria-pressed="' + (S.home.view === 'list') + '" data-action="home-view" data-view="list" data-testid="home-view-list">' + phIcon('layers') + '<span>列表</span></button>' +
        '<button class="segmented-btn" type="button" aria-pressed="' + (S.home.view === 'grid') + '" data-action="home-view" data-view="grid" data-testid="home-view-grid">' + phIcon('box') + '<span>卡片</span></button>' +
      '</div>' +
    '</div>';
  }

  function packListHTML(visible) {
    if (!S.packs.length) return emptyHome();
    if (!visible.length) return emptyFiltered();
    if (S.home.view === 'grid') return '<div class="pack-grid">' + visible.map(packTile).join('') + '</div>';
    return '<div class="pack-list">' + visible.map(packRow).join('') + '</div>';
  }

  function resourceChips(pack, limit) {
    const resources = pack.resources || [];
    const max = limit || 3;
    if (!resources.length) return '<span class="pack-row-empty">还没有资源</span>';
    return resources.slice(0, max).map(function (resource) {
      return '<span class="pack-row-chip">' + esc(resource.name) + '</span>';
    }).join('') + (resources.length > max ? '<span class="pack-row-chip">+' + (resources.length - max) + '</span>' : '');
  }

  function packMenu(pack) {
    return '<details class="pack-item-menu" data-menu>' +
      '<summary class="icon-btn" aria-label="管理 ' + esc(pack.title) + '" title="管理">' + phIcon('more') + '</summary>' +
      '<div class="menu" role="menu">' +
        '<button class="menu-item" role="menuitem" type="button" data-action="duplicate-pack" data-pack-id="' + esc(pack.id) + '">' + phIcon('copy') + '<span>复制一份</span></button>' +
        '<button class="menu-item" role="menuitem" type="button" data-action="export-draft" data-pack-id="' + esc(pack.id) + '">' + phIcon('download') + '<span>导出草稿</span></button>' +
        '<button class="menu-item menu-item--danger" role="menuitem" type="button" data-action="delete-pack" data-pack-id="' + esc(pack.id) + '">' + phIcon('trash') + '<span>删除这个包</span></button>' +
      '</div>' +
    '</details>';
  }

  function packRow(pack) {
    const fresh = verifiedHosts(pack);
    return '<div class="pack-row" data-testid="pack-card" data-pack="' + esc(pack.id) + '">' +
      '<a class="pack-row-link" href="#/pack/' + encodeURIComponent(pack.id) + '">' +
        '<div class="pack-row-main">' +
          '<span class="pack-row-name pack-card-name">' + esc(pack.title) + '</span>' +
          '<p class="pack-row-promise pack-card-promise">' + esc(pack.promise || t('workspace.promiseFallback', '还没有写这句承诺。')) + '</p>' +
        '</div>' +
        '<div class="pack-row-preview" aria-label="包里的资源">' + resourceChips(pack) + '</div>' +
        '<div class="pack-row-side">' +
          statusPill(pack) +
          '<span class="host-row">' + hostChips(pack, fresh) + '</span>' +
          (pack.shipped ? '<span class="muted">仓库版本 ' + esc(pack.shipped.version) + '</span>' : '') +
          '<span class="muted">' + esc(fmtRelative(pack.updatedAt)) + '</span>' +
          '<span class="pack-row-open">' + phIcon('arrowRight') + '<span>打开</span></span>' +
        '</div>' +
      '</a>' +
      packMenu(pack) +
    '</div>';
  }

  function packTile(pack) {
    const fresh = verifiedHosts(pack);
    return '<article class="pack-tile" data-testid="pack-card" data-pack="' + esc(pack.id) + '">' +
      '<a class="pack-tile-link" href="#/pack/' + encodeURIComponent(pack.id) + '">' +
        '<div class="pack-tile-head"><span class="pack-tile-name pack-card-name">' + esc(pack.title) + '</span></div>' +
        '<p class="pack-tile-promise pack-card-promise">' + esc(pack.promise || t('workspace.promiseFallback', '还没有写这句承诺。')) + '</p>' +
        '<div class="pack-row-preview" aria-label="包里的资源">' + resourceChips(pack) + '</div>' +
        '<div class="pack-tile-foot">' +
          statusPill(pack) +
          '<span class="host-row">' + hostChips(pack, fresh) + '</span>' +
          (pack.shipped ? '<span class="muted">仓库版本 ' + esc(pack.shipped.version) + '</span>' : '') +
          '<span class="muted">' + esc(fmtRelative(pack.updatedAt)) + '</span>' +
          '<span class="pack-row-open">' + phIcon('arrowRight') + '<span>打开</span></span>' +
        '</div>' +
      '</a>' +
      packMenu(pack) +
    '</article>';
  }

  function sampleCard(pack) {
    return '<a class="pack-card sample-card" href="#/sample/' + encodeURIComponent(pack.id) + '" data-testid="sample-card">' +
      '<div class="pack-card-head">' +
        '<span class="pack-card-name">' + esc(pack.title) + '</span>' +
        '<span class="status-pill status-pill--sample">示例 · 只读</span>' +
      '</div>' +
      '<p class="pack-card-promise">' + esc(pack.promise) + '</p>' +
      '<div class="pack-card-foot">' +
        '<span class="host-row">' + hostChips(pack, verifiedHosts(pack)) + '</span>' +
        '<span class="muted">' + ((pack.proofs && Object.keys(pack.proofs).length) ? '含排练证据' : '含一处断点') + '</span>' +
      '</div>' +
    '</a>';
  }

  function emptyFiltered() {
    return '<div class="empty empty--filtered" data-testid="home-filtered-empty">' +
      '<span class="empty-icon">' + phIcon('search') + '</span>' +
      '<h3>' + esc(t('home.filteredTitle', '没有匹配的包')) + '</h3>' +
      '<p>' + esc(t('home.filteredBody', '换一个搜索词，或者把筛选清掉。')) + '</p>' +
      '<button class="btn" type="button" data-action="clear-home-filters">' + esc(t('home.clearFilters', '清除筛选')) + '</button>' +
    '</div>';
  }

  function renderHomeList() {
    const root = document.getElementById('packList');
    if (!root) return;
    const visible = visiblePacks();
    root.innerHTML = packListHTML(visible);
    const count = document.querySelector('.portfolio-count');
    if (count) count.textContent = homeCountText(visible.length);
    $$('.portfolio-view .segmented-btn').forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-view') === S.home.view));
    });
  }

  function clearHomeFilters() {
    S.home.query = '';
    S.home.status = 'all';
    S.home.host = 'all';
    save();
    render();
  }

  function emptyHome() {
    return '<div class="empty empty--home" data-testid="home-empty">' +
      '<span class="empty-icon">' + phIcon('mark') + '</span>' +
      '<h3>库里还没有包</h3>' +
      '<p>先把“它让 agent 多会做什么”写下来；资源、排练、发布都在后面。</p>' +
      '<a class="btn btn--primary" href="#/new" data-testid="new-pack">' +
        phIcon('plus') + '<span>' + esc(t('home.emptyCta', '新建第一个包')) + '</span>' +
      '</a>' +
    '</div>';
  }

  /* ---------------------------------------------------------------- registry */

  function renderRegistry() {
    const query = (S.registryQuery || '').trim().toLowerCase();
    let entries = S.registry.slice();
    if (query) {
      entries = entries.filter(function (entry) {
        return [entry.name, entry.title, entry.description, entry.install].join(' ').toLowerCase().indexOf(query) >= 0;
      });
    }
    entries.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
    return '<section class="home registry-page" data-testid="registry">' +
      '<header class="hero registry-head">' +
        '<p class="eyebrow">本机 registry</p>' +
        '<h1 class="display">仓库</h1>' +
        '<p class="lede">已发布、不可变的版本。别人从这里拿到 install 命令。</p>' +
      '</header>' +
      (S.registry.length ? '<div class="portfolio-bar">' +
        '<div class="portfolio-search">' + phIcon('search') +
          '<input class="input" id="registrySearch" type="search" aria-label="搜索仓库" placeholder="搜索包名、说明、install" value="' + esc(S.registryQuery || '') + '">' +
        '</div>' +
        '<span class="portfolio-count">' + (entries.length === S.registry.length ? S.registry.length : entries.length + ' / ' + S.registry.length) + '</span>' +
      '</div>' : '') +
      (entries.length ? '<div class="registry-list">' + entries.map(registryRow).join('') + '</div>' :
        (S.registry.length ? '<div class="empty"><h2>没有匹配的条目</h2><p>换一个搜索词。</p></div>' :
          '<div class="empty empty--home"><span class="empty-icon">' + phIcon('box') + '</span><h3>仓库里还没有包</h3><p>工作副本排练通过、发布之后，版本会出现在这里。</p><a class="btn" href="#/">回库</a></div>')) +
    '</section>';
  }

  function registryRow(entry) {
    const latest = (entry.versions || []).find(function (item) { return item.version === entry.latest; }) || (entry.versions || [])[0] || {};
    return '<a class="registry-row" href="#/registry/' + encodeURIComponent(entry.name) + '" data-testid="registry-row">' +
      '<div class="registry-main"><div class="registry-name mono">' + esc(entry.name) + '</div>' +
        '<div class="registry-title">' + esc(entry.title) + '</div>' +
        '<div class="registry-desc">' + esc(entry.description) + '</div></div>' +
      '<div class="registry-cell"><strong>' + esc(entry.latest) + '</strong><span>' + (entry.versions || []).length + ' 个版本</span></div>' +
      '<div class="registry-cell"><strong>' + (entry.trust === 'verified' ? '已验证' : '社区') + '</strong><span>' + (latest.checks != null ? latest.checks + ' 项检查' : '') + '</span></div>' +
      '<div class="install mono">' + esc(entry.install) + '</div>' +
      phIcon('chevronRight') +
    '</a>';
  }

  function renderRegistryEntry(name) {
    const entry = findRegistryEntry(name);
    if (!entry) return '<section class="home"><div class="empty"><h3>仓库里没有这个包</h3><a class="btn" href="#/registry">回仓库</a></div></section>';
    const draft = S.packs.find(function (pack) { return pack.slug === entry.name; });
    return '<section class="home registry-entry" data-testid="registry-entry">' +
      '<a class="back-link" href="#/registry">' + phIcon('chevronLeft') + '<span>仓库</span></a>' +
      '<header class="registry-entry-head">' +
        '<div><div class="registry-name mono">' + esc(entry.name) + '</div>' +
        '<h1 class="display">' + esc(entry.title) + '</h1>' +
        '<p class="lede">' + esc(entry.description) + '</p>' +
        '<div class="pack-sub"><span class="status-pill status-pill--' + (entry.trust === 'verified' ? 'ok' : 'draft') + '">' + (entry.trust === 'verified' ? '已验证' : '社区') + '</span>' +
          '<span class="pill">' + esc(entry.visibility) + '</span><span class="pill">' + esc(entry.license) + '</span></div></div>' +
        (draft ? '<a class="btn" href="#/pack/' + encodeURIComponent(draft.id) + '">打开工作副本</a>' : '') +
      '</header>' +
      '<section class="section"><div class="section-head"><h2 class="section-title">安装</h2><span class="section-note">别人只需要这一条</span></div>' +
        '<div class="install-box"><code>' + esc(entry.install) + '</code><button class="btn btn--sm" type="button" data-action="copy-install" data-copy="' + esc(entry.install) + '">复制</button></div>' +
        '<p class="section-note" style="margin-top:8px">install 命令由索引生成；Studio 不负责安装与运行。</p></section>' +
      '<section class="section"><div class="section-head"><h2 class="section-title">版本</h2><span class="section-note">' + (entry.versions || []).length + ' 个</span></div>' +
        '<div class="version-list">' + (entry.versions || []).slice().reverse().map(function (version) {
          return '<div class="version-row"><span class="version-tag mono">' + esc(version.version) + '</span>' +
            '<span class="section-note">' + esc(fmtDate(version.at)) + '</span>' +
            '<span class="version-facts">' + (version.checks != null ? esc(version.checks) + ' 项检查 · ' + esc(version.outcomes) + ' 个动作' : '') + '</span></div>';
        }).join('') + '</div></section>' +
      '<section class="section"><div class="section-head"><h2 class="section-title">这份证据证明什么</h2></div>' +
        '<div class="callout"><p>trust 是索引判决：每个版本都有 verify.json、ok: true、contentHash 对得上。它证明发布门禁在平铺目录里装得成；不证明某个宿主上的安装结果，也不证明是谁发的。</p></div></section>' +
    '</section>';
  }



  function renderWorkspace(pack) {
    const sample = !!pack.sample;
    const hasResources = (pack.resources || []).length > 0;
    const model = capabilityModel(pack);
    const step = nextStep(pack);
    const fresh = verifiedHosts(pack);
    const stale = staleProofs(pack);
    const primary = primaryAction(pack, step, sample, fresh);
    return '<section class="workspace" data-testid="workspace">' +
      '<header class="pack-head">' +
        '<div class="pack-head-top">' +
          '<a class="back-link" href="#/">' + phIcon('chevronLeft') + '<span>' + esc(t('workspace.back', '库')) + '</span></a>' +
          (!sample ? moreMenu() : '') +
        '</div>' +
        '<div class="pack-title-row">' +
          '<div class="pack-title-main">' +
            '<h1 class="pack-title" data-testid="pack-title" tabindex="-1">' + esc(pack.title) + '</h1>' +
            (sample ? '<span class="status-pill status-pill--sample">示例</span>' : statusPill(pack)) +
          '</div>' +
          (primary ? '<div class="head-actions" data-testid="primary-action">' + primary + '</div>' : '') +
        '</div>' +
        '<p class="promise" data-testid="promise">' + esc(pack.promise || t('workspace.promiseFallback', '还没有写这句承诺。')) + '</p>' +
        '<div class="pack-sub">' +
          '<span class="host-row">' + hostChips(pack, fresh) + '</span>' +
          '<span class="pill">' + esc(pack.visibility === 'public' ? '公开' : '内部') + '</span>' +
          (pack.shipped
            ? '<span class="muted">已发布 ' + esc(pack.shipped.version) + (isDirty(pack) ? ' · 有未发布改动' : '') + '</span>' +
              (findRegistryEntry(pack.slug) ? '<a class="link-btn" href="#/registry/' + encodeURIComponent(pack.slug) + '">在仓库里查看</a>' : '')
            : '<span class="muted mono">v' + esc(pack.version) + '</span>') +
          (stale.length && !(pack.shipped && !isDirty(pack)) ? '<span class="stale-note">' + phIcon('alert') + '上次排练后内容改过</span>' : '') +
        '</div>' +
        (sample ? sampleBanner(pack) : '') +
      '</header>' +
      (!sample && hasResources && step.kind !== 'published' ? nextStepsCard(pack, step, fresh) : '') +
      '<div class="workspace-layout">' +
        '<div class="workspace-main">' +
          capabilitiesSection(pack, model) +
          gapsSection(pack, model) +
          resourcesSection(pack, sample, hasResources) +
        '</div>' +
        '<aside class="inspector" data-testid="inspector">' + inspector(pack, sample) + '</aside>' +
      '</div>' +
      (primary ? '<div class="action-bar" aria-label="主要操作" data-testid="primary-action-bar">' + primary + '</div>' : '') +
    '</section>';
  }

  function primaryAction(pack, step, sample, fresh) {
    const id = encodeURIComponent(pack.id);
    if (sample) {
      const proofHost = Object.keys(pack.proofs || {}).find(function (host) { return pack.proofs[host] && pack.proofs[host].ok; });
      return '<button class="btn btn--primary" type="button" data-action="copy-sample" data-id="' + esc(pack.id) + '">' +
          phIcon('copy') + '<span>' + esc(t('workspace.copySample', '复制成我的包')) + '</span></button>' +
        (proofHost ? '<a class="btn btn--quiet" href="#/sample/' + id + '/proof">' + phIcon('shield') + '<span>查看证据</span></a>' : '') +
        '<span class="hint-inline">' + esc(t('workspace.readOnly', '只读示例')) + '</span>';
    }
    if (step.kind === 'add') {
      return '';
    }
    if (step.kind === 'gaps') {
      return '<button class="btn btn--primary" type="button" data-action="focus-gaps">' +
        phIcon('alert') + '<span>' + esc(t('workspace.nextGaps', '补全能力')) + '</span></button>';
    }
    if (step.kind === 'verify') {
      return '<a class="btn btn--primary" href="#/pack/' + id + '/proof">' +
        phIcon('play') + '<span>' + esc(t('workspace.verify', '去排练')) + '</span></a>';
    }
    if (step.kind === 'ship') {
      return '<a class="btn btn--primary" href="#/pack/' + id + '/ship">' +
        phIcon('shield') + '<span>' + (pack.shipped ? '去发布新版本' : esc(t('workspace.ship', '去发布'))) + '</span></a>';
    }
    return '<a class="btn btn--primary" href="#/pack/' + id + '/ship">' +
      phIcon('check') + '<span>查看发布</span></a>';
  }

  function sampleBanner(pack) {
    return '<div class="banner" role="note">' +
      '<span>' + phIcon('info') + esc(t('workspace.sampleBanner', '示例包 · 只读。复制一份，就能改。')) + '</span>' +
    '</div>';
  }

  function moreMenu() {
    return '<details class="more" data-menu>' +
      '<summary class="icon-btn" aria-label="更多操作" title="更多">' + phIcon('more') + '</summary>' +
      '<div class="menu" role="menu">' +
        '<button class="menu-item" role="menuitem" type="button" data-action="edit-pack">' + phIcon('edit') + '<span>编辑包信息</span></button>' +
        '<button class="menu-item" role="menuitem" type="button" data-action="duplicate-pack">' + phIcon('copy') + '<span>复制一份</span></button>' +
        '<button class="menu-item" role="menuitem" type="button" data-action="export-draft">' + phIcon('download') + '<span>导出草稿</span></button>' +
        '<button class="menu-item menu-item--danger" role="menuitem" type="button" data-action="delete-pack">' + phIcon('trash') + '<span>删除这个包</span></button>' +
      '</div>' +
    '</details>';
  }

  function nextStepsCard(pack, step, fresh) {
    const model = capabilityModel(pack);
    const items = [
      { done: (pack.resources || []).length > 0, label: '添加资源', action: 'import-open' },
      { done: model.gaps.length === 0 && (pack.resources || []).length > 0, label: '补全能力', action: 'focus-gaps' },
      { done: fresh.length === (pack.hosts || []).length && fresh.length > 0, label: '在干净目录里排练', href: '#/pack/' + encodeURIComponent(pack.id) + '/proof' },
      { done: !!pack.shipped && !isDirty(pack), label: '发布', href: '#/pack/' + encodeURIComponent(pack.id) + '/ship' }
    ];
    return '<section class="next-steps" data-testid="next-steps" aria-labelledby="nextTitle">' +
      '<h2 class="section-title" id="nextTitle">' + esc(t('workspace.next', '下一步')) + '</h2>' +
      '<ol>' + items.map(function (item, index) {
        const content = '<span class="step-num">' + (item.done ? phIcon('check') : String(index + 1)) + '</span><span>' + esc(item.label) + '</span>';
        return '<li class="step' + (item.done ? ' is-done' : '') + '">' +
          (item.href ? '<a class="step-link" href="' + item.href + '">' + content + '</a>' :
            '<button class="step-link" type="button" data-action="' + item.action + '">' + content + '</button>') +
        '</li>';
      }).join('') + '</ol>' +
    '</section>';
  }

  function capabilitiesSection(pack, model) {
    return '<section class="section" data-testid="capability-list" aria-labelledby="capTitle">' +
      '<div class="section-head">' +
        '<div><h2 class="section-title" id="capTitle">' + esc(t('workspace.capabilities', '能力')) + '</h2>' +
        '<p class="section-note">装好之后，agent 会多出来的东西。</p></div>' +
      '</div>' +
      (model.tokens.length ? '<ul class="capability-list">' + model.tokens.map(capRow).join('') + '</ul>' :
        '<p class="empty-inline">还没有能力。加入第一个资源后，这里会长出它给 agent 的东西。</p>') +
    '</section>';
  }

  function capRow(item) {
    const gap = item.consumers.length > 0 && item.providers.length === 0;
    const providerNames = item.providers.map(function (r) { return r.name; });
    const consumerNames = item.consumers.map(function (r) { return r.name; });
    const form = capForm(item.token);
    const iconName = form === 'skill' ? 'skill' : form === 'content' ? 'knowledge' : form === 'config' ? 'config' : 'tool2';
    const state = gap ? '还没有提供者' : (item.providers.length > 1 ? item.providers.length + ' 个提供者' : '由 ' + providerNames.join('、') + ' 提供');
    return '<li class="capability-row' + (gap ? ' is-gap' : '') + '" data-testid="capability-row">' +
      '<span class="cap-icon">' + phIcon(gap ? 'alert' : iconName) + '</span>' +
      '<span class="cap-main">' +
        '<span class="cap-token mono">' + esc(item.token) + '</span>' +
        '<span class="cap-name">' + esc(capFormLabel(item.token)) + ' · ' + esc(state) +
          (consumerNames.length ? ' · 被 ' + esc(consumerNames.join('、')) + ' 需要' : '') +
        '</span>' +
      '</span>' +
      '<span class="cap-state' + (gap ? ' is-gap' : '') + '">' + (gap ? '断点' : '已满足') + '</span>' +
    '</li>';
  }

  function gapsSection(pack, model) {
    if (!model.gaps.length) return '';
    return '<section class="section" data-testid="gap-callout" aria-labelledby="gapTitle">' +
      '<h2 class="section-title" id="gapTitle">' + esc(t('workspace.gaps', '断点')) + '</h2>' +
      model.gaps.map(function (gap) {
        const consumers = gap.consumers.map(function (r) { return r.name; }).join('、');
        return '<div class="gap-callout callout callout--warn">' +
          '<div class="callout-head">' + phIcon('alert') + '<strong>' + esc(gap.token) + '</strong></div>' +
          '<p>' + esc(consumers) + ' 需要它，还没有提供者。</p>' +
          '<button class="btn btn--sm" type="button" data-action="import-open" data-need="' + esc(gap.token) + '">去找一个</button>' +
        '</div>';
      }).join('') +
    '</section>';
  }

  function resourcesSection(pack, sample, hasResources) {
    const resources = pack.resources || [];
    return '<section class="section" data-testid="resource-list" aria-labelledby="resTitle">' +
      '<div class="section-head">' +
        '<div><h2 class="section-title" id="resTitle">' + esc(t('workspace.resources', '资源')) + '</h2>' +
        '<p class="section-note">上游原文 + 你的修订。原件不会被改。</p></div>' +
        (!sample && hasResources ? '<button class="btn btn--sm" type="button" data-action="import-open" data-source="library">' +
          phIcon('plus') + '<span>' + esc(t('workspace.addResource', '添加资源')) + '</span></button>' : '') +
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
          '<span class="resource-name">' + esc(resource.name) + '</span>' +
          '<span class="resource-meta">' + esc(typeLabel(resource.type)) + ' · ' + esc(resource.source.label) + '</span>' +
        '</span>' +
        (revisions.length ? '<span class="rev-badge" data-testid="revision-badge">' + phIcon('edit') + '已修订</span>' : '') +
      '</button>' +
      (!sample ? '<button class="btn btn--sm btn--quiet resource-edit" type="button" data-action="open-editor" data-res="' + esc(resource.instanceId) + '">' +
        phIcon('edit') + '<span>改内容</span>' +
      '</button>' : '') +
    '</li>';
  }

  function emptyResources(sample) {
    if (sample) return '<p class="empty-inline">这个示例没有资源。</p>';
    return '<div class="empty empty--resources">' +
      '<span class="empty-icon">' + phIcon('layers') + '</span>' +
      '<h3 class="empty-title">这个包还没有内容</h3>' +
      '<p class="empty-body">从库、本机，或者一个引用开始。</p>' +
      '<div class="empty-actions">' +
        '<button class="btn btn--primary" type="button" data-action="import-open" data-source="library">从库导入</button>' +
        '<button class="btn" type="button" data-action="import-open" data-source="local">从本机导入</button>' +
        '<button class="btn" type="button" data-action="import-open" data-source="ref">从一个引用导入</button>' +
      '</div>' +
    '</div>';
  }

  function inspector(pack, sample) {
    const selected = S.selected ? resourceById(pack, S.selected) : null;
    return selected ? resourceInspector(pack, selected, sample) : packInspector(pack, sample);
  }

  function packInspector(pack, sample) {
    const empty = !(pack.resources || []).length;
    const entry = findRegistryEntry(pack.slug);
    const help = sample
      ? '这是示例。复制成自己的包后，就可以改内容、补能力、排练。'
      : empty
        ? '先加一个资源。加入后，下一步会出现在这里。'
        : '先加资源，再补能力，最后排练。屏幕中间会一直告诉你下一步。';
    return '<div class="inspector-section">' +
      '<h2 class="section-title">这个包</h2>' +
      '<dl class="facts">' +
        '<div class="fact"><dt>标识</dt><dd class="mono">' + esc(pack.slug) + '</dd></div>' +
        '<div class="fact"><dt>可见性</dt><dd>' + esc(pack.visibility === 'public' ? '公开' : '内部') + '</dd></div>' +
        '<div class="fact"><dt>版本</dt><dd class="mono">' + esc(pack.version) + '</dd></div>' +
        '<div class="fact"><dt>目标宿主</dt><dd><span class="host-row">' + hostChips(pack, verifiedHosts(pack)) + '</span></dd></div>' +
        '<div class="fact"><dt>许可证</dt><dd>' + esc(pack.license) + '</dd></div>' +
        '<div class="fact"><dt>最近修改</dt><dd>' + esc(fmtRelative(pack.updatedAt)) + '</dd></div>' +
      '</dl>' +
      (!sample ? '<button class="btn btn--sm" type="button" data-action="edit-pack">' + phIcon('edit') + '<span>编辑包信息</span></button>' : '') +
    '</div>' +
    (!sample ? '<div class="inspector-section" data-testid="published-versions">' +
      '<h3>已发布版本</h3>' +
      (entry ? '<ul class="published-list">' + (entry.versions || []).slice().reverse().map(function (version) {
        return '<li><span class="mono">' + esc(version.version) + '</span><span class="muted">' + esc(fmtDate(version.at)) + '</span></li>';
      }).join('') + '</ul><a class="link" href="#/registry/' + encodeURIComponent(entry.name) + '">打开仓库条目</a>' :
        '<p class="muted">还没有发布。发布后，版本会出现在仓库里。</p>') +
    '</div>' : '') +
    '<div class="inspector-section">' +
      '<h3>' + (sample ? '只读' : '怎么开始') + '</h3>' +
      '<p class="muted">' + esc(help) + '</p>' +
    '</div>';
  }

  function resourceInspector(pack, resource, sample, options) {
    const opts = options || {};
    const revisions = revisionsOf(resource);
    const providers = capabilityModel(pack).tokens;
    const provides = resource.provides || [];
    const needs = resource.needs || [];
    const pin = resource.source.pinned ? '钉在 ' + resource.source.pinned : t('inspector.unpinned', '本机文件，不钉版本');
    return (opts.hideHead ? '' : '<div class="inspector-head">' +
        '<span class="resource-icon">' + phIcon(typeIcon(resource.type)) + '</span>' +
        '<div><h2>' + esc(resource.name) + '</h2><p class="muted">' + esc(typeLabel(resource.type)) + ' · ' + esc(resource.source.label) + '</p></div>' +
      '</div>') +
      '<div class="inspector-section">' +
        '<h3>' + esc(t('inspector.source', '来源')) + '</h3>' +
        '<p class="mono source-ref">' + esc(resource.source.ref) + '</p>' +
        '<p class="muted">' + esc(pin) + ' · ' + esc(resource.license || '—') + '</p>' +
        '<button class="link" type="button" data-action="copy-ref" data-ref="' + esc(resource.source.ref) + '">复制引用</button>' +
      '</div>' +
      '<div class="inspector-section">' +
        '<h3>' + esc(t('inspector.provides', '它给 agent 的')) + '</h3>' +
        (provides.length ? '<ul class="token-list">' + provides.map(function (token) {
          return '<li><span class="mono">' + esc(token) + '</span></li>';
        }).join('') + '</ul>' : '<p class="muted">还没有声明它给什么。</p>') +
      '</div>' +
      '<div class="inspector-section">' +
        '<h3>' + esc(t('inspector.needs', '它需要的')) + '</h3>' +
        (needs.length ? '<ul class="token-list">' + needs.map(function (token) {
          const matched = providers.find(function (item) { return item.token === token && item.providers.length; });
          return '<li><span class="mono">' + esc(token) + '</span>' +
            (matched ? '<span class="chip chip--ok">已满足</span>' : '<span class="chip chip--warn">断点</span>') +
            '</li>';
        }).join('') + '</ul>' : '<p class="muted">不需要其它能力。</p>') +
      '</div>' +
      '<div class="inspector-section">' +
        '<h3>' + esc(t('inspector.revisions', '你的修订')) + '</h3>' +
        (revisions.length ? '<ul class="revision-list">' + revisions.map(function (path) {
          const revision = resource.revisions[path];
          const delta = lineDelta(revision.before, revision.after);
          return '<li class="revision-row">' +
            '<span class="revision-path mono">' + esc(path) + '</span>' +
            '<span class="revision-delta">+' + delta.add + ' −' + delta.del + '</span>' +
            (sample ? '<span class="chip">只读</span>' :
              '<button class="link" type="button" data-action="open-editor" data-res="' + esc(resource.instanceId) + '" data-path="' + esc(path) + '" data-mode="diff">对比</button>' +
              '<button class="link" type="button" data-action="revert-revision" data-res="' + esc(resource.instanceId) + '" data-path="' + esc(path) + '">撤销</button>') +
          '</li>';
        }).join('') + '</ul>' : '<p class="muted">还没有修订。改内容不会动上游原文。</p>') +
      '</div>' +
      '<div class="inspector-section">' +
        '<h3>' + esc(t('inspector.files', '文件')) + '</h3>' +
        '<ul class="file-list">' + resource.files.map(function (file) {
          const revised = resource.revisions && resource.revisions[file.path];
          const body = phIcon('file') + '<span class="mono">' + esc(file.path) + '</span>' + (revised ? '<span class="rev-dot" aria-label="已修订"></span>' : '');
          return '<li>' + (sample ? '<span class="file-row static">' + body + '</span>' :
            '<button class="file-row" type="button" data-action="open-editor" data-res="' + esc(resource.instanceId) + '" data-path="' + esc(file.path) + '">' + body + '</button>') + '</li>';
        }).join('') + '</ul>' +
      '</div>' +
      '<div class="inspector-actions">' +
        (!sample ? '<button class="btn btn--primary" type="button" data-action="open-editor" data-res="' + esc(resource.instanceId) + '">' + phIcon('edit') + '<span>' + esc(t('inspector.edit', '改内容')) + '</span></button>' : '') +
        (!sample ? '<button class="btn btn--sm" type="button" data-action="edit-capabilities" data-res="' + esc(resource.instanceId) + '">编辑能力</button>' : '') +
        (!sample ? '<button class="btn btn--sm btn--quiet" type="button" data-action="remove-resource" data-res="' + esc(resource.instanceId) + '">' + esc(t('inspector.remove', '从包里移除')) + '</button>' : '') +
      '</div>';
  }

  /* ---------------------------------------------------------------- dialogs + toast */

  function toast(message, tone) {
    const root = document.getElementById('toastRoot');
    if (!root) return;
    const element = document.createElement('div');
    element.className = 'toast' + (tone === 'error' ? ' toast--error' : '');
    element.setAttribute('data-testid', 'toast');
    element.innerHTML = phIcon(tone === 'error' ? 'alert' : 'check') + '<span></span>';
    const text = element.querySelector('span');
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
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
        dialog.close();
      }
    });
    dialog.showModal();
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
        '<button class="btn ' + (opts.danger ? 'btn--danger' : 'btn--primary') + '" type="button" data-confirm>' + esc(opts.confirmLabel || '确认') + '</button>'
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

  function renderNewPack() {
    const hosts = HOSTS.map(function (host) {
      return '<label class="check"><input type="checkbox" name="hosts" value="' + esc(host.id) + '"' + (host.id === 'dsh' ? ' checked' : '') + '><span>' + esc(host.name) + '</span></label>';
    }).join('');
    return '<section class="page--reading" data-testid="new-pack-page">' +
      '<a class="back-link" href="#/">' + phIcon('chevronLeft') + '<span>库</span></a>' +
      '<header class="page-head"><p class="eyebrow">创建</p><h1 class="display">新建包</h1>' +
        '<p class="lede">先把身份和承诺说清楚。资源、排练、发布都在工作副本里继续。</p></header>' +
      '<form class="form" id="newPackForm" data-form="new-pack" novalidate>' +
        '<div class="field"><span class="field-label">归属</span>' +
          '<div class="identity">' +
            '<input class="input mono" id="npOwner" name="owner" value="you" aria-label="owner" autocomplete="off">' +
            '<span class="identity-slash">/</span>' +
            '<input class="input mono" id="npName" name="name" placeholder="writing-workflow" aria-label="name" autocomplete="off" autofocus>' +
          '</div>' +
          '<p class="field-hint">owner 是你的个人或团队命名空间；它决定 registry 里的目录。name 用小写和连字符。</p></div>' +
        '<div class="field"><label class="field-label" for="npTitle">标题</label>' +
          '<input class="input" id="npTitle" name="title" autocomplete="off" placeholder="写作工作流"><p class="field-hint">作者看到的名字。</p></div>' +
        '<div class="field"><label class="field-label" for="npPromise">一句话承诺</label>' +
          '<input class="input" id="npPromise" name="promise" autocomplete="off" placeholder="把团队的写作规矩交给 agent，让它按同一套标准改稿。"><p class="field-hint">它让 agent 多会做什么。</p></div>' +
        '<div class="field"><label class="field-label" for="npVisibility">可见性</label>' +
          '<select class="select" id="npVisibility" name="visibility"><option value="internal">内部</option><option value="public">公开</option></select>' +
          '<p class="field-hint">公开才会进公共索引；内部只给团队。发布时还会再确认一次。</p></div>' +
        '<div class="field"><span class="field-label">目标宿主</span><div class="check-row">' + hosts + '</div>' +
          '<p class="field-hint">宿主是安装参数；同一个包可以装到多个宿主。</p></div>' +
      '</form>' +
      '<div class="form-actions"><button class="btn btn--primary" type="submit" form="newPackForm" data-testid="new-pack-submit">创建</button>' +
        '<a class="btn btn--quiet" href="#/">取消</a></div>' +
    '</section>';
  }

  function editPackDialog(pack) {
    const hosts = HOSTS.map(function (host) {
      return '<label class="check"><input type="checkbox" name="hosts" value="' + esc(host.id) + '"' + ((pack.hosts || []).indexOf(host.id) >= 0 ? ' checked' : '') + '><span>' + esc(host.name) + '</span></label>';
    }).join('');
    const body = '<form class="form" id="editPackForm" data-form="edit-pack" novalidate>' +
      '<div class="field"><label class="field-label" for="epTitle">标题</label><input class="input" id="epTitle" name="title" autofocus value="' + esc(pack.title) + '"></div>' +
      '<div class="field"><label class="field-label" for="epPromise">一句话承诺</label><input class="input" id="epPromise" name="promise" value="' + esc(pack.promise) + '"></div>' +
      '<div class="field"><label class="field-label" for="epSlug">标识</label><input class="input mono" id="epSlug" name="slug" value="' + esc(pack.slug) + '"><p class="field-hint">owner/name，小写、连字符。</p></div>' +
      '<div class="field"><span class="field-label">目标宿主</span><div class="check-row">' + hosts + '</div></div>' +
      '<div class="field"><label class="field-label" for="epVisibility">可见性</label>' +
        '<select class="select" id="epVisibility" name="visibility">' +
          '<option value="internal"' + (pack.visibility !== 'public' ? ' selected' : '') + '>内部</option>' +
          '<option value="public"' + (pack.visibility === 'public' ? ' selected' : '') + '>公开</option>' +
        '</select><p class="field-hint">公开才会进公共索引。</p></div>' +
      '<div class="field"><label class="field-label" for="epLicense">许可证</label><select class="select" id="epLicense" name="license">' +
        ['MIT', 'Apache-2.0', 'UNLICENSED'].map(function (value) { return '<option value="' + value + '"' + (pack.license === value ? ' selected' : '') + '>' + value + '</option>'; }).join('') +
      '</select></div>' +
    '</form>';
    openDialog({
      title: '编辑包信息',
      body: body,
      foot: '<span class="grow"></span><button class="btn btn--quiet" type="button" data-close>' + esc(t('common.cancel', '取消')) + '</button>' +
        '<button class="btn btn--primary" type="submit" form="editPackForm">' + esc(t('common.save', '保存')) + '</button>'
    });
  }

  function editCapabilitiesDialog(pack, resource) {
    if (pack.sample) return;
    const body = '<form class="form" id="capForm" data-form="capabilities" novalidate data-res="' + esc(resource.instanceId) + '">' +
      '<div class="field"><label class="field-label" for="capProvides">它给 agent 的</label>' +
        '<textarea class="textarea mono" id="capProvides" name="provides" rows="3" autofocus>' + esc((resource.provides || []).join('\n')) + '</textarea>' +
        '<p class="field-hint">一行一个能力令牌，例如 tool/lint@1。</p></div>' +
      '<div class="field"><label class="field-label" for="capNeeds">它需要的</label>' +
        '<textarea class="textarea mono" id="capNeeds" name="needs" rows="3">' + esc((resource.needs || []).join('\n')) + '</textarea>' +
        '<p class="field-hint">缺的提供者会成为断点；成环会被拦下。</p></div>' +
    '</form>';
    openDialog({
      title: '编辑能力 · ' + resource.name,
      sub: '这是这个包怎么接线的唯一入口。',
      body: body,
      foot: '<span class="grow"></span><button class="btn btn--quiet" type="button" data-close>' + esc(t('common.cancel', '取消')) + '</button>' +
        '<button class="btn btn--primary" type="submit" form="capForm">' + esc(t('common.save', '保存')) + '</button>'
    });
  }

  function parseTokens(text) {
    return Array.from(new Set(String(text || '').split(/[\s,，]+/).map(function (item) { return item.trim(); }).filter(Boolean)));
  }

  function validateTokens(tokens) {
    for (const token of tokens) {
      if (!TOKEN_RE.test(token)) return '能力令牌写法不对：' + token;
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
      refError: ''
    };
    const dialog = openDialog({
      title: t('import.title', '添加资源'),
      sub: t('import.sub', '先看清它是什么、给了什么、钉在哪个版本，再加入。'),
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
      foot.innerHTML = '<button class="btn btn--quiet" type="button" data-action="import-back">' + phIcon('chevronLeft') + '<span>返回</span></button>' +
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
        if (S.focusSegmented) {
          S.focusSegmented = false;
          const segment = body.querySelector('[data-action="import-source"][aria-pressed="true"]');
          if (segment) { segment.focus(); return; }
        }
        const target = body.querySelector('#importSearch') || body.querySelector('#refInput') || body.querySelector('[data-action="pick-folder"]');
        if (target) target.focus();
      });
    }
  }

  function importSourceBar() {
    const state = S.importState;
    const sources = [
      ['library', t('import.library', '从库'), 'import-source-library'],
      ['local', t('import.local', '从本机'), 'import-source-local'],
      ['ref', t('import.ref', '一个引用'), 'import-source-ref']
    ];
    return '<div class="segmented" role="group" aria-label="来源">' + sources.map(function (item) {
      return '<button class="segmented-btn" type="button" aria-pressed="' + (state.source === item[0]) + '" data-action="import-source" data-source="' + item[0] + '" data-testid="' + item[2] + '">' + esc(item[1]) + '</button>';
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
    const types = [['all', t('import.filterAll', '全部')], ['skill', '技能'], ['mcp', '工具服务'], ['knowledge', '参考资料'], ['prompt', '提示词'], ['tool2', '命令行工具']];
    return '<div class="import-tools">' +
        '<input class="input" id="importSearch" type="search" data-testid="import-search" aria-label="' + esc(t('import.search', '搜索名字或它做的事')) + '" placeholder="' + esc(t('import.search', '搜索名字或它做的事')) + '" value="' + esc(state.query) + '">' +
        '<select class="select" id="importType" aria-label="按类型筛选">' + types.map(function (item) {
          return '<option value="' + item[0] + '"' + (state.type === item[0] ? ' selected' : '') + '>' + esc(item[1]) + '</option>';
        }).join('') + '</select>' +
      '</div>' +
      (state.need ? '<div class="callout callout--warn"><div class="callout-head">' + phIcon('alert') + '<strong>补 ' + esc(state.need) + '</strong></div>' +
        '<p>下面只列出提供这个能力的资源。</p><button class="link" type="button" data-action="import-clear-need">看全部资源</button></div>' : '') +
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
        return (item.name + ' ' + item.summary + ' ' + (item.provides || []).join(' ')).toLowerCase().indexOf(query) >= 0;
      });
    }
    if (!items.length) {
      return '<p class="empty-inline">' + (state.need ? '库里没有能补这个断点的资源。' : '没有匹配的资源。') + '</p>';
    }
    return items.map(function (item) {
      const added = pack && (pack.resources || []).some(function (resource) { return resource.source && resource.source.ref === item.source.ref; });
      return '<button class="import-item' + (added ? ' is-added' : '') + '" type="button" data-action="import-item" data-id="' + esc(item.id) + '"' + (added ? ' disabled' : '') + ' data-testid="import-item">' +
        '<span class="import-icon">' + phIcon(typeIcon(item.type)) + '</span>' +
        '<span class="import-body">' +
          '<span class="import-name">' + esc(item.name) + '</span>' +
          '<span class="import-summary">' + esc(item.summary) + '</span>' +
        '</span>' +
        '<span class="import-side">' +
          '<span class="muted">' + esc(typeLabel(item.type)) + '</span>' +
          '<span class="mono">' + esc((item.provides || [])[0] || '—') + '</span>' +
        '</span>' +
        (added ? '<span class="chip">已在包里</span>' : '') +
      '</button>';
    }).join('');
  }

  function importLocalHTML() {
    return '<div class="import-local">' +
      '<p class="lede">' + esc(t('import.localHint', '选一个文件夹或几个文件。只读取文本文件，类型会先猜一次，你可以改。')) + '</p>' +
      '<div class="row">' +
        '<button class="btn btn--primary" type="button" data-action="pick-folder">' + phIcon('folder') + '<span>' + esc(t('import.pickFolder', '选择文件夹')) + '</span></button>' +
        '<button class="btn" type="button" data-action="pick-files">' + phIcon('file') + '<span>' + esc(t('import.pickFiles', '选择文件')) + '</span></button>' +
      '</div>' +
      '<input type="file" id="localFolder" webkitdirectory multiple hidden>' +
      '<input type="file" id="localFiles" multiple hidden>' +
      '<p class="field-hint">不会上传。内容只留在这个包里。</p>' +
    '</div>';
  }

  function importRefHTML() {
    const state = S.importState;
    const examples = (D.catalog || []).slice(0, 3);
    return '<div class="import-ref">' +
      '<div class="field"><label class="field-label" for="refInput">引用</label>' +
        '<input class="input mono" id="refInput" autocomplete="off" placeholder="npm:@scope/name@1.2.3" autofocus value="' + esc(state.refValue || '') + '">' +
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
    const files = item.files || [];
    const needs = parseTokens(editable ? (document.getElementById('importNeeds') ? document.getElementById('importNeeds').value : (item.needs || []).join('\n')) : (item.needs || []).join('\n'));
    const availableTokens = new Set((pack.resources || []).reduce(function (all, resource) {
      return all.concat(resource.provides || []);
    }, []).concat(item.provides || []));
    const gaps = needs.filter(function (token) { return !availableTokens.has(token); });
    return '<div class="import-detail" data-testid="import-detail">' +
      '<div class="import-detail-head">' +
        '<span class="import-icon">' + phIcon(typeIcon(item.type)) + '</span>' +
        '<div><h3>' + esc(item.name) + '</h3><p class="muted">' + esc(item.summary) + '</p></div>' +
      '</div>' +
      '<div class="field"><label class="field-label" for="importName">名字</label>' +
        (editable ? '<input class="input" id="importName" value="' + esc(item.name) + '">' : '<p class="mono">' + esc(item.name) + '</p>') + '</div>' +
      '<div class="field"><label class="field-label" for="importType">类型</label>' +
        (editable ? '<select class="select" id="importType">' + typeOptions + '</select>' : '<p>' + esc(typeLabel(item.type)) + '</p>') + '</div>' +
      '<div class="field"><span class="field-label">来源</span><p class="mono">' + esc(item.source.ref) + '</p>' +
        '<p class="field-hint">' + esc(item.source.pinned ? '钉在 ' + item.source.pinned : t('inspector.unpinned', '本机文件，不钉版本')) + ' · ' + esc(item.license || '—') + '</p></div>' +
      '<div class="field"><span class="field-label">' + esc(t('import.provides', '它给 agent 的')) + '</span>' +
        (editable ? '<textarea class="textarea mono" id="importProvides" aria-label="' + esc(t('import.provides', '它给 agent 的')) + '" rows="2">' + esc((item.provides || []).join('\n')) + '</textarea>' :
          ((item.provides || []).length ? '<p class="mono">' + item.provides.map(esc).join('<br>') + '</p>' : '<p class="muted">还没有能力声明。</p>')) +
      '</div>' +
      '<div class="field"><span class="field-label">' + esc(t('import.needs', '它需要的')) + '</span>' +
        (editable ? '<textarea class="textarea mono" id="importNeeds" aria-label="' + esc(t('import.needs', '它需要的')) + '" rows="2">' + esc((item.needs || []).join('\n')) + '</textarea>' :
          ((item.needs || []).length ? '<p class="mono">' + item.needs.map(esc).join('<br>') + '</p>' : '<p class="muted">不需要其它能力。</p>')) +
      '</div>' +
      (gaps.length ? '<div class="callout callout--warn"><div class="callout-head">' + phIcon('alert') + '<strong>加入后会有 ' + gaps.length + ' 处断点</strong></div>' +
        '<p>' + esc(gaps.join('、')) + ' 还没有提供者。</p></div>' : '') +
      '<div class="field"><span class="field-label">' + esc(t('import.files', '会带进的文件')) + '</span>' +
        '<ul class="file-list">' + files.map(function (file) {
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
    if (!entries.length) { toast('没有可读取的文本文件。', 'error'); return; }
    const first = files[0];
    const root = first.webkitRelativePath ? first.webkitRelativePath.split('/')[0] : first.name.replace(/\.[^.]+$/, '');
    const type = inferLocalType(entries);
    S.importState.selected = {
      id: 'local-' + (slugify(root) || 'files'),
      name: root,
      type: type,
      summary: '从本机加入 · ' + entries.length + ' 个文件',
      source: { kind: 'local', label: '本机 · ' + root, ref: 'local:' + root, pinned: '本机文件' },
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
    if (names.some(function (name) { return name.endsWith('skill.md'); }) || names.some(function (name) { return name.endsWith('skill.md'); })) return 'skill';
    if (json.indexOf('"transport"') >= 0 || json.indexOf('"mcpServers"') >= 0) return 'mcp';
    if (names.some(function (name) { return name.indexOf('prompt') >= 0; }) && names.some(function (name) { return name.endsWith('.md'); })) return 'prompt';
    if (names.some(function (name) { return /\.(mjs|cjs|js|sh|ps1)$/.test(name); })) return 'tool2';
    return 'knowledge';
  }

  function resolveRefValue(value) {
    const ref = String(value || '').trim();
    if (!ref) return null;
    return (D.catalog || []).find(function (item) {
      return item.source.ref === ref || item.id === ref || item.name === ref;
    }) || null;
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
    if (!name) { toast('给它一个名字。', 'error'); return; }
    const tokenError = validateTokens(provides) || validateTokens(needs);
    if (tokenError) { toast(tokenError, 'error'); return; }
    if ((pack.resources || []).some(function (resource) { return resource.source.ref === state.selected.source.ref; })) {
      toast('这个已经在包里了。', 'error');
      return;
    }
    const resource = {
      instanceId: uid('r'),
      id: state.selected.id || slugify(name),
      name: name,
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
    const model = capabilityModel(pack);
    toast(model.gaps.length ? '已加入 · 还有 ' + model.gaps.length + ' 处断点' : '已加入');
  }

  /* ---------------------------------------------------------------- editor */

  function renderEditorView(pack) {
    if (!pack || pack.sample) return '';
    const resource = resourceById(pack, S.route.rid);
    if (!resource) return '';
    if (!S.editorPath || !(resource.files || []).some(function (file) { return file.path === S.editorPath; })) {
      S.editorPath = resource.files && resource.files[0] ? resource.files[0].path : null;
    }
    const file = (resource.files || []).find(function (item) { return item.path === S.editorPath; });
    if (!file) return '';
    const revision = resource.revisions && resource.revisions[file.path];
    const original = file.content;
    const mine = revision ? revision.after : original;
    const wide = isEditorWide();
    const mode = wide ? 'split' : (S.editorMode || 'mine');
    const fileButtons = (resource.files || []).map(function (item) {
      const revised = resource.revisions && resource.revisions[item.path];
      return '<li><button class="file-row' + (item.path === file.path ? ' is-current' : '') + '" type="button" data-action="editor-file" data-path="' + esc(item.path) + '">' +
        phIcon('file') + '<span class="mono">' + esc(item.path) + '</span>' + (revised ? '<span class="rev-dot" aria-label="已修订"></span>' : '') +
      '</button></li>';
    }).join('');
    const revAction = revision ?
      '<button class="btn btn--sm" type="button" data-action="revert-revision" data-res="' + esc(resource.instanceId) + '" data-path="' + esc(file.path) + '" data-testid="revert-revision">' + phIcon('undo') + '<span>撤销这份修订</span></button>' :
      '<span class="chip">未改动</span>';
    const segmented = wide ? '' :
      '<div class="segmented editor-segmented" role="group" aria-label="查看方式">' +
        ['original', 'mine', 'diff'].map(function (value) {
          const label = value === 'mine' ? t('editor.mine', '你的版本') : value === 'original' ? t('editor.original', '原文') : t('editor.diff', '对比');
          return '<button class="segmented-btn" type="button" aria-pressed="' + (mode === value) + '" data-action="editor-mode" data-mode="' + value + '">' + esc(label) + '</button>';
        }).join('') +
      '</div>';
    const originalPane = '<section class="editor-pane"' + (wide || mode === 'original' ? '' : ' hidden') + '>' +
        '<div class="pane-head"><span>' + esc(t('editor.original', '上游原文')) + '</span><span class="mono">' + esc(resource.source.pinned || resource.source.ref) + '</span></div>' +
        '<div class="code" data-testid="editor-original">' + codeHTML(original) + '</div>' +
      '</section>';
    const minePane = '<section class="editor-pane editor-pane--edit"' + (wide || mode === 'mine' ? '' : ' hidden') + '>' +
        '<div class="pane-head"><span>' + esc(t('editor.mine', '你的版本')) + '</span><span class="muted">' + esc(t('editor.saved', '自动保存到草稿')) + '</span></div>' +
        '<div class="code-edit">' +
          '<div class="gutter" id="mineGutter" aria-hidden="true">' + gutterHTML(mine) + '</div>' +
          '<textarea class="code-input" id="editorMine" data-testid="editor-mine" data-res="' + esc(resource.instanceId) + '" data-path="' + esc(file.path) + '" spellcheck="false" wrap="off" aria-label="' + esc(t('editor.mine', '你的版本')) + '">' + esc(mine) + '</textarea>' +
        '</div>' +
      '</section>';
    const diffPane = '<section class="editor-pane editor-pane--diff"' + (!wide && mode === 'diff' ? '' : ' hidden') + '>' +
        '<div class="pane-head"><span>' + esc(t('editor.diff', '对比')) + '</span><span class="muted">上游原文 ↔ 你的版本</span></div>' +
        '<div class="code diff-code" data-testid="editor-diff">' + diffHTML(original, mine) + '</div>' +
      '</section>';
    return '<section class="editor" data-testid="editor">' +
      '<header class="editor-head">' +
        '<a class="back-link" href="#/pack/' + encodeURIComponent(pack.id) + '">' + phIcon('chevronLeft') + '<span>返回工作副本</span></a>' +
        '<div class="editor-title"><h1>' + esc(resource.name) + '</h1><p class="mono">' + esc(file.path) + '</p></div>' +
        '<div class="head-actions"><span id="editorRevAction">' + revAction + '</span></div>' +
      '</header>' +
      '<div class="editor-body">' +
        '<aside class="editor-files" aria-label="资源文件"><ul>' + fileButtons + '</ul></aside>' +
        '<div class="editor-main">' + segmented + '<div class="editor-panes">' + originalPane + minePane + diffPane + '</div>' +
          '<div class="editor-status" id="editorStatus">' + (revision ? '已修订 · 自动保存到草稿' : '未改动 · 自动保存到草稿') + '</div>' +
        '</div>' +
      '</div>' +
    '</section>';
  }

  function codeHTML(text) {
    const lines = String(text == null ? '' : text).split('\n');
    return '<div class="code-lines">' + lines.map(function (line, index) {
      return '<div class="ln"><span class="no">' + (index + 1) + '</span><span class="tx">' + (line ? esc(line) : '&nbsp;') + '</span></div>';
    }).join('') + '</div>';
  }

  function gutterHTML(text) {
    const lines = String(text == null ? '' : text).split('\n');
    return lines.map(function (_, index) { return '<span>' + (index + 1) + '</span>'; }).join('');
  }

  function diffHTML(before, after) {
    const lines = diffLines(before, after);
    if (!lines.some(function (line) { return line.type !== 'eq'; })) {
      return '<p class="empty-inline">没有改动。</p>';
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
    if (gutter) gutter.innerHTML = gutterHTML(value);
    const status = document.getElementById('editorStatus');
    if (status) status.textContent = (value === before ? '未改动' : '已修订') + ' · 自动保存到草稿';
    const action = document.getElementById('editorRevAction');
    if (action) {
      action.innerHTML = value === before ? '<span class="chip">未改动</span>' :
        '<button class="btn btn--sm" type="button" data-action="revert-revision" data-res="' + esc(resource.instanceId) + '" data-path="' + esc(path) + '" data-testid="revert-revision">' + phIcon('undo') + '<span>撤销这份修订</span></button>';
    }
  }

  /* ---------------------------------------------------------------- proof */

  function renderProofView(pack, readonly) {
    if (!pack) return '';
    if (pack.sample || readonly) {
      const host = Object.keys(pack.proofs || {})[0];
      const proof = host ? pack.proofs[host] : null;
      if (!proof) return '<section class="proof"><header class="proof-head"><a class="back-link" href="#/sample/' + encodeURIComponent(pack.id) + '">' + phIcon('chevronLeft') + '<span>返回示例</span></a><h1 class="proof-title">排练</h1></header><p class="empty-inline">这个示例还没有排练证据。</p></section>';
      return '<section class="proof">' +
        '<header class="proof-head"><a class="back-link" href="#/sample/' + encodeURIComponent(pack.id) + '">' + phIcon('chevronLeft') + '<span>返回示例</span></a><h1 class="proof-title">排练</h1></header>' +
        proofResultHTML(pack, proof, true) +
      '</section>';
    }
    if (S.verify && S.verify.packId === pack.id) return proofRunningHTML(pack);
    if (S.proofResultHost && pack.proofs && pack.proofs[S.proofResultHost]) {
      return '<section class="proof">' +
        '<header class="proof-head"><a class="back-link" href="#/pack/' + encodeURIComponent(pack.id) + '">' + phIcon('chevronLeft') + '<span>返回工作副本</span></a><h1 class="proof-title">排练</h1></header>' +
        proofResultHTML(pack, pack.proofs[S.proofResultHost], false) +
      '</section>';
    }
    return proofSetupHTML(pack);
  }

  function proofBlockerList(pack) {
    const out = [];
    if (!(pack.resources || []).length) out.push('这个包还没有资源。');
    if (!(pack.hosts || []).length) out.push('还没有目标宿主。');
    return out;
  }

  function proofSetupHTML(pack) {
    if (!S.proofHost || (pack.hosts || []).indexOf(S.proofHost) < 0) S.proofHost = (pack.hosts || [])[0] || 'dsh';
    const host = S.proofHost;
    const blockers = proofBlockerList(pack);
    const last = pack.proofs && pack.proofs[host];
    const fresh = last && last.ok && last.fingerprint === fingerprint(pack);
    const hostChipsHTML = (pack.hosts || []).map(function (item) {
      const proof = pack.proofs && pack.proofs[item];
      const ok = proof && proof.ok && proof.fingerprint === fingerprint(pack);
      return '<button class="chip' + (ok ? ' chip--ok' : '') + '" type="button" aria-pressed="' + (item === host) + '" data-action="proof-host" data-host="' + esc(item) + '">' +
        (ok ? phIcon('check') : '') + esc(item) + '</button>';
    }).join('');
    const plan = ['解析清单', '取回资源', '按宿主落点写入', '注册工具服务', '运行检查'];
    return '<section class="proof">' +
      '<header class="proof-head">' +
        '<a class="back-link" href="#/pack/' + encodeURIComponent(pack.id) + '">' + phIcon('chevronLeft') + '<span>返回工作副本</span></a>' +
        '<h1 class="proof-title">' + esc(t('proof.title', '排练')) + '</h1>' +
        '<p class="lede">' + esc(t('proof.sub', '在干净目录里装一遍，再逐项检查。')) + '</p>' +
      '</header>' +
      '<div class="proof-body">' +
        '<section class="proof-block"><h2 class="section-title">' + esc(t('proof.host', '目标宿主')) + '</h2><div class="host-row">' + hostChipsHTML + '</div></section>' +
        (blockers.length ?
          '<div class="callout callout--warn" data-testid="proof-blocked"><div class="callout-head">' + phIcon('alert') + '<strong>现在还不能排练</strong></div>' +
            '<ul class="blocked-list">' + blockers.map(function (line) { return '<li>' + esc(line) + '</li>'; }).join('') + '</ul>' +
            '<a class="btn btn--sm" href="#/pack/' + encodeURIComponent(pack.id) + '">回工作台</a></div>' :
          '<section class="proof-block"><h2 class="section-title">会发生什么</h2><ol class="plan-list">' +
            plan.map(function (line, index) { return '<li class="plan-row"><span class="step-num">' + (index + 1) + '</span><span>' + esc(line) + '</span></li>'; }).join('') +
          '</ol><div class="task-actions"><button class="btn btn--primary" type="button" data-action="start-proof" data-testid="verify-start">' + phIcon('play') + '<span>' + esc(t('proof.start', '开始排练')) + '</span></button></div></section>') +
        (last ? '<div class="callout ' + (fresh ? 'callout--ok' : 'callout--warn') + '">' +
          '<div class="callout-head">' + phIcon(fresh ? 'check' : 'alert') + '<strong>' + (fresh ? '上次通过' : '上次结果已经不算数') + '</strong></div>' +
          '<p>' + esc(last.ranAt ? fmtDate(last.ranAt) : '') + ' · ' + esc(host) + (fresh ? '' : ' · 内容改过，需要重新排练') + '</p></div>' : '') +
        '<p class="demo-note">演示环境：这一遍按包的数据模拟，不会启动真实宿主。</p>' +
      '</div>' +
    '</section>';
  }

  function proofRunningHTML(pack) {
    const run = S.verify;
    return '<section class="proof">' +
      '<header class="proof-head"><a class="back-link" href="#/pack/' + encodeURIComponent(pack.id) + '">' + phIcon('chevronLeft') + '<span>返回工作副本</span></a>' +
        '<h1 class="proof-title">' + esc(t('proof.running', '正在排练')) + '</h1>' +
        '<p class="lede">' + esc(run.host) + ' · ' + esc(t('proof.running', '正在排练')) + '</p></header>' +
      '<div class="proof-body"><div id="proofRun" data-testid="verify-progress" role="status" aria-live="polite" aria-atomic="true">' + runStepsHTML(run) + '</div>' +
        '<button class="btn btn--quiet" type="button" data-action="cancel-proof">' + esc(t('proof.cancel', '取消')) + '</button>' +
      '</div>' +
    '</section>';
  }

  function runStepsHTML(run) {
    return '<ol class="run-steps">' + run.steps.map(function (step, index) {
      const done = index < run.index;
      const active = index === run.index;
      return '<li class="run-step' + (done ? ' is-done' : '') + (active ? ' is-active' : '') + '">' +
        '<span class="run-icon">' + (done ? phIcon('check') : active ? '<span class="spinner" aria-hidden="true"></span>' : String(index + 1)) + '</span>' +
        '<span>' + esc(step) + '</span></li>';
    }).join('') + '</ol>';
  }

  function updateProofRun(run) {
    const target = document.getElementById('proofRun');
    if (target) target.innerHTML = runStepsHTML(run);
  }

  function startProof() {
    const pack = currentPack();
    if (!pack || pack.sample) return;
    const blockers = proofBlockerList(pack);
    if (blockers.length) { toast(blockers[0], 'error'); return; }
    const host = S.proofHost || (pack.hosts || [])[0];
    const run = {
      packId: pack.id,
      host: host,
      cancelled: false,
      index: 0,
      steps: ['解析清单', '取回资源', '按宿主落点写入', '注册工具服务', '运行检查']
    };
    S.proofResultHost = null;
    S.verify = run;
    render();
    void executeProof(run, pack, host);
  }

  async function executeProof(run, pack, host) {
    for (let index = 0; index < run.steps.length; index += 1) {
      if (run.cancelled || S.verify !== run) return;
      run.index = index;
      updateProofRun(run);
      await delay(460);
      if (run.cancelled || S.verify !== run) return;
    }
    run.index = run.steps.length;
    updateProofRun(run);
    await delay(240);
    if (run.cancelled || S.verify !== run) return;
    const proof = makeProof(pack, host);
    const target = findPack(pack.id);
    if (!target) return;
    target.proofs = target.proofs || {};
    target.proofs[host] = proof;
    target.updatedAt = nowIso();
    saveNow();
    S.verify = null;
    S.proofResultHost = host;
    render();
    toast(proof.ok ? '排练通过' : '排练没通过', proof.ok ? undefined : 'error');
  }

  function cancelProof() {
    if (!S.verify) return;
    S.verify.cancelled = true;
    S.verify = null;
    render();
    toast('已取消排练');
  }

  function makeProof(pack, host) {
    const model = capabilityModel(pack);
    const checks = [];
    const fail = model.gaps.length > 0;
    checks.push({ id: 'manifest', label: '清单结构', status: 'pass', detail: (pack.resources || []).length + ' 个资源 · ' + pack.slug });
    checks.push({ id: 'capabilities', label: '能力接线', status: fail ? 'fail' : 'pass', detail: fail ? model.gaps.length + ' 处断点' : model.tokens.length + ' 个能力都有提供者' });
    checks.push({ id: 'resolve', label: '取回资源', status: 'pass', detail: (pack.resources || []).length + ' 个资源已钉在具体版本' });
    const fileCount = (pack.resources || []).reduce(function (total, resource) { return total + (resource.files || []).length; }, 0);
    checks.push({ id: 'layout', label: '宿主落点', status: 'pass', detail: '按 ' + host + ' 写入 ' + fileCount + ' 个文件' });
    const mcpCount = (pack.resources || []).filter(function (resource) { return resource.type === 'mcp'; }).length;
    if (mcpCount) checks.push({ id: 'mcp', label: '工具服务', status: 'pass', detail: mcpCount + ' 个工具服务已注册' });
    const revisionCount = (pack.resources || []).reduce(function (total, resource) { return total + revisionsOf(resource).length; }, 0);
    if (revisionCount) checks.push({ id: 'revisions', label: '修订合并', status: 'pass', detail: revisionCount + ' 份修订已合入' });
    checks.push({ id: 'integrity', label: '内容完整性', status: 'pass', detail: '知识文件与上游内容一致' });
    const outcomes = (pack.resources || []).map(function (resource) {
      return { resource: resource.name, detail: typeLabel(resource.type) + ' → ' + destinationFor(host, resource) };
    });
    return {
      host: host,
      ok: !fail,
      ranAt: nowIso(),
      fingerprint: fingerprint(pack),
      planFingerprint: fnv(JSON.stringify({ host: host, resources: (pack.resources || []).map(function (resource) { return resource.instanceId; }), version: pack.version })),
      checks: checks,
      outcomes: outcomes
    };
  }

  function destinationFor(host, resource) {
    if (resource.type === 'mcp') {
      if (host === 'dsh') return 'profiles/web/cordis.patch.yml';
      if (host === 'claude-code') return '~/.claude.json';
      if (host === 'codex') return 'config.toml';
      if (host === 'opencode') return 'opencode.json';
      return 'mcp.json';
    }
    if (resource.type === 'skill') return 'skills/' + resource.name;
    if (resource.type === 'prompt') return 'prompts/' + ((resource.files || [])[0] ? resource.files[0].path : resource.name + '.md');
    if (resource.type === 'tool2') return 'bin/' + resource.name;
    return 'knowledge/' + ((resource.files || [])[0] ? resource.files[0].path : resource.name + '.md');
  }

  function proofResultHTML(pack, proof, readonly) {
    const failed = (proof.checks || []).filter(function (check) { return check.status === 'fail'; });
    const ready = verifiedHosts(pack).length === (pack.hosts || []).length;
    const back = pack.sample ? '#/sample/' + encodeURIComponent(pack.id) : '#/pack/' + encodeURIComponent(pack.id);
    return '<div class="proof-result' + (proof.ok ? ' is-ok' : ' is-bad') + '" data-testid="proof-result">' +
      '<div class="result-head">' +
        '<span class="result-icon">' + phIcon(proof.ok ? 'check' : 'alert') + '</span>' +
        '<div><h2 class="result-title">' + (proof.ok ? esc(t('proof.pass', '通过')) : esc(t('proof.fail', '没通过'))) + '</h2>' +
        '<p class="muted">' + (proof.ok ? '在 ' + esc(proof.host) + ' 上装好了。' : (failed[0] ? esc(failed[0].detail) : '有检查没过。')) + '</p></div>' +
      '</div>' +
      '<section class="proof-block"><h3>检查</h3><ul class="check-list">' +
        (proof.checks || []).map(function (check) {
          return '<li class="check-row ' + (check.status === 'pass' ? 'is-pass' : 'is-fail') + '">' +
            '<span class="check-icon">' + phIcon(check.status === 'pass' ? 'check' : 'alert') + '</span>' +
            '<span class="check-label">' + esc(check.label) + '</span>' +
            '<span class="check-detail">' + esc(check.detail) + '</span></li>';
        }).join('') +
      '</ul></section>' +
      '<section class="proof-block"><h3>装好之后</h3><ul class="outcome-list">' +
        (proof.outcomes || []).map(function (outcome) {
          return '<li><span class="outcome-name">' + esc(outcome.resource) + '</span><span class="mono">' + esc(outcome.detail) + '</span></li>';
        }).join('') +
      '</ul></section>' +
      '<section class="proof-block"><h3>' + esc(t('proof.evidence', '证据')) + '</h3><dl class="evidence">' +
        '<div class="evidence-row"><dt>' + esc(t('proof.fingerprint', '内容指纹')) + '</dt><dd><span class="mono">' + esc(proof.fingerprint || '') + '</span>' +
          '<button class="link" type="button" data-action="copy-fingerprint" data-fp="' + esc(proof.fingerprint || '') + '">' + esc(t('proof.copy', '复制')) + '</button></dd></div>' +
        '<div class="evidence-row"><dt>计划指纹</dt><dd class="mono">' + esc(proof.planFingerprint || '') + '</dd></div>' +
        '<div class="evidence-row"><dt>宿主</dt><dd>' + esc(proof.host) + '</dd></div>' +
        '<div class="evidence-row"><dt>时间</dt><dd>' + esc(proof.ranAt ? fmtDate(proof.ranAt) : '') + '</dd></div>' +
      '</dl></section>' +
      '<div class="receipt-actions">' +
        '<a class="btn" href="' + back + '">' + esc(t('proof.back', '回到包')) + '</a>' +
        (!readonly && ready ? '<a class="btn btn--primary" href="#/pack/' + encodeURIComponent(pack.id) + '/ship">' + phIcon('shield') + '<span>' + esc(t('proof.ship', '去发布')) + '</span></a>' : '') +
        (!readonly ? '<button class="btn" type="button" data-action="proof-again">' + esc(t('proof.again', '再试一次')) + '</button>' : '') +
        '<button class="btn btn--quiet" type="button" data-action="download-report" data-host="' + esc(proof.host) + '">' + esc(t('proof.downloadReport', '下载报告')) + '</button>' +
      '</div>' +
      (readonly ? '<p class="demo-note">示例证据 · 只读。复制成自己的包后可以重新排练。</p>' : '<p class="demo-note">演示环境：证据由本地数据生成；真实安装由 pal 执行。</p>') +
    '</div>';
  }

  /* ---------------------------------------------------------------- ship */

  function renderShipView(pack) {
    if (!pack || pack.sample) return '';
    const header = '<header class="proof-head"><a class="back-link" href="#/pack/' + encodeURIComponent(pack.id) + '">' + phIcon('chevronLeft') + '<span>返回工作副本</span></a>' +
      '<h1 class="proof-title">' + esc(t('ship.title', '发布')) + '</h1><p class="lede">' + esc(t('ship.sub', '把工作副本快照成仓库里的一个不可变版本。')) + '</p></header>';
    if (pack.shipped && !isDirty(pack)) {
      return '<section class="ship">' + header + shipReceiptHTML(pack) + '</section>';
    }
    const blockers = shipBlockerList(pack);
    if (blockers.length) {
      return '<section class="ship">' + header +
        '<div class="ship-blocked" data-testid="ship-blocked"><div class="callout callout--warn"><div class="callout-head">' + phIcon('alert') + '<strong>还差一点</strong></div>' +
          '<ul class="blocked-list">' + blockers.map(function (line) { return '<li>' + esc(line) + '</li>'; }).join('') + '</ul>' +
          '<a class="btn btn--sm" href="#/pack/' + encodeURIComponent(pack.id) + '/proof">去排练</a></div></div></section>';
    }
    return '<section class="ship">' + header +
      '<form class="ship-form" id="shipForm" data-form="ship" novalidate data-testid="ship-form">' +
        '<div class="ship-summary"><div class="callout callout--ok"><div class="callout-head">' + phIcon('check') + '<strong>干净目录排练通过</strong></div>' +
          '<p>' + esc((pack.hosts || []).join('、')) + ' · 内容指纹 ' + esc(fingerprint(pack)) + '</p></div></div>' +
        '<div class="field"><label class="field-label" for="shipVersion">' + esc(t('ship.version', '版本')) + '</label>' +
          '<input class="input mono" id="shipVersion" name="version" value="' + esc(bumpPatch(pack.version)) + '"><p class="field-hint">语义化版本，例如 0.2.0；已存在的版本不能覆盖。</p></div>' +
        '<div class="field"><label class="field-label" for="shipVisibility">可见性</label>' +
          '<select class="select" id="shipVisibility" name="visibility">' +
            '<option value="internal"' + (pack.visibility !== 'public' ? ' selected' : '') + '>内部</option>' +
            '<option value="public"' + (pack.visibility === 'public' ? ' selected' : '') + '>公开</option>' +
          '</select><p class="field-hint">公开才会进公共索引。</p></div>' +
        '<div class="field"><label class="field-label" for="shipSummary">' + esc(t('ship.summary', '变更说明')) + '</label>' +
          '<textarea class="textarea" id="shipSummary" name="summary" rows="3" placeholder="' + esc(t('ship.summaryPlaceholder', '这次发布改了什么？')) + '"></textarea></div>' +
        '<div class="field"><span class="field-label">' + esc(t('ship.license', '许可证')) + '</span>' +
          '<p class="mono">' + esc(pack.license) + '</p>' +
          '<p class="field-hint">在「编辑包信息」里改；改许可证要重新排练。</p></div>' +
        '<div class="ship-target"><span>发布到</span><strong>本机仓库 · registry/</strong></div>' +
        '<div class="head-actions task-actions"><button class="btn btn--primary" type="submit" data-testid="ship-submit">' + phIcon('shield') + '<span>' + esc(t('ship.publish', '发布')) + '</span></button></div>' +
        '<p class="demo-note">' + esc(t('ship.demoNote', '演示环境：版本写入本机 registry；正式安装走 pal。')) + '</p>' +
      '</form>' +
    '</section>';
  }

  function shipBlockerList(pack) {
    const out = [];
    if (!(pack.resources || []).length) out.push('这个包还没有资源。');
    const model = capabilityModel(pack);
    if (model.gaps.length) out.push('还有 ' + model.gaps.length + ' 处能力断点。');
    const fresh = verifiedHosts(pack);
    const missing = (pack.hosts || []).filter(function (host) { return fresh.indexOf(host) < 0; });
    if (missing.length) out.push('还没在 ' + missing.join('、') + ' 上排练通过。');
    return out;
  }

  function shipReceiptHTML(pack) {
    const shipped = pack.shipped;
    const hosts = shipped.hosts && shipped.hosts.length ? shipped.hosts : verifiedHosts(pack);
    const entry = findRegistryEntry(pack.slug);
    const install = entry ? entry.install : 'pal install ' + pack.slug;
    return '<div class="receipt" data-testid="receipt">' +
      '<div class="result-head"><span class="result-icon">' + phIcon('check') + '</span>' +
        '<div><h2 class="receipt-title">' + esc(t('ship.published', '已发布')) + '</h2><p class="muted">' + esc(pack.slug) + ' ' + esc(shipped.version) + ' · 本机仓库</p></div></div>' +
      '<div class="install-box"><code>' + esc(install) + '</code><button class="btn btn--sm" type="button" data-action="copy-install" data-copy="' + esc(install) + '">复制</button></div>' +
      '<div class="ship-summary"><div class="callout callout--ok"><div class="callout-head">' + phIcon('shield') + '<strong>' + esc(hosts.join('、')) + '</strong></div>' +
        '<p>' + esc(shipped.summary || '') + '</p></div></div>' +
      '<dl class="evidence">' +
        '<div class="evidence-row"><dt>版本目录</dt><dd class="mono">packs/' + esc(pack.slug) + '/' + esc(shipped.version) + '/</dd></div>' +
        '<div class="evidence-row"><dt>归档</dt><dd class="mono">packs/' + esc(pack.slug) + '/' + esc(shipped.version) + '.phub</dd></div>' +
        '<div class="evidence-row"><dt>索引</dt><dd>index.json 已更新，trust = verified</dd></div>' +
        '<div class="evidence-row"><dt>内容指纹</dt><dd class="mono">' + esc(shipped.fingerprint) + '</dd></div>' +
        '<div class="evidence-row"><dt>发布时间</dt><dd>' + esc(shipped.at ? fmtDate(shipped.at) : '') + '</dd></div>' +
      '</dl>' +
      '<div class="receipt-actions">' +
        (entry ? '<a class="btn btn--primary" href="#/registry/' + encodeURIComponent(pack.slug) + '" data-testid="view-in-registry">在仓库里查看</a>' : '') +
        '<a class="btn" href="#/pack/' + encodeURIComponent(pack.id) + '">' + esc(t('ship.back', '回工作副本')) + '</a>' +
        '<button class="btn btn--quiet" type="button" data-action="download-artifact" data-testid="download-artifact">' + phIcon('download') + '<span>' + esc(t('ship.download', '下载包文件')) + '</span></button>' +
      '</div>' +
      '<p class="demo-note">' + esc(t('ship.demoNote', '演示环境：版本写入本机 registry；正式安装走 pal。')) + '</p>' +
    '</div>';
  }

  function artifactName(pack, version) {
    const slug = String(pack.slug || 'pack').replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '');
    return slug + '-' + String(version || pack.version) + '.phub.json';
  }

  function artifactOf(pack) {
    const revisions = {};
    (pack.resources || []).forEach(function (resource) {
      Object.keys(resource.revisions || {}).forEach(function (path) {
        revisions[resource.id + '/' + path] = resource.revisions[path];
      });
    });
    return {
      apiVersion: 'packhub.dev/studio-preview/v0',
      exportedAt: nowIso(),
      manifest: {
        name: pack.slug,
        version: pack.version,
        title: pack.title,
        description: pack.promise,
        license: pack.license,
        hosts: pack.hosts
      },
      resources: (pack.resources || []).map(function (resource) {
        return {
          id: resource.id,
          type: resource.type,
          source: resource.source,
          provides: resource.provides || [],
          needs: resource.needs || [],
          files: (resource.files || []).map(function (file) {
            return { path: file.path, content: effectiveContent(resource, file.path) };
          })
        };
      }),
      revisions: revisions,
      proof: pack.proofs ? (Object.values(pack.proofs)[0] || null) : null,
      shipped: pack.shipped || null
    };
  }

  /* ---------------------------------------------------------------- actions */

  function go(hash) {
    if (location.hash === hash) applyRoute();
    else location.hash = hash;
  }

  function selectResource(id) {
    const pack = currentPack();
    if (!pack) return;
    S.selected = id;
    const aside = document.querySelector('.inspector');
    if (aside) aside.innerHTML = inspector(pack, !!pack.sample);
    $$('.resource-card').forEach(function (card) {
      card.classList.toggle('is-selected', card.getAttribute('data-res') === S.selected);
    });
    if (!isWide()) {
      const resource = resourceById(pack, id);
      if (resource) openResourceDialog(pack, resource);
    }
  }

  function openResourceDialog(pack, resource) {
    const sample = !!pack.sample;
    openDialog({
      title: resource.name,
      sub: typeLabel(resource.type) + ' · ' + resource.source.label,
      body: '<div class="inspector inspector--dialog">' + resourceInspector(pack, resource, sample, { hideHead: true }) + '</div>',
      foot: '<span class="grow"></span><button class="btn btn--quiet" type="button" data-close>' + esc(t('common.close', '关闭')) + '</button>'
    });
  }

  function focusGaps() {
    const target = document.querySelector('[data-testid="gap-callout"]');
    if (!target) { toast('现在没有断点。'); return; }
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const button = target.querySelector('button');
    if (button) button.focus();
  }

  function openEditor(resourceId, path, mode) {
    const pack = currentPack();
    if (!pack || pack.sample) return;
    if (resourceId) S.selected = resourceId;
    S.editorPath = path || null;
    S.editorMode = mode || 'mine';
    closeDialog();
    go('#/pack/' + encodeURIComponent(pack.id) + '/content/' + encodeURIComponent(resourceId));
    requestAnimationFrame(function () { const area = document.getElementById('editorMine'); if (area) area.focus(); });
  }

  function revertRevision(resourceId, path) {
    const pack = currentPack();
    if (!pack || pack.sample) return;
    const resource = resourceById(pack, resourceId);
    if (!resource || !resource.revisions) return;
    delete resource.revisions[path];
    pack.updatedAt = nowIso();
    saveNow();
    render();
    toast('已撤销这份修订');
  }

  function duplicatePack(pack, stay) {
    const copy = clone(pack);
    copy.id = uid('pack');
    copy.sample = false;
    copy.title = pack.title + ' 副本';
    copy.slug = uniqueSlug('you/' + (slugify(pack.title) || 'pack'));
    copy.proofs = {};
    copy.shipped = null;
    copy.createdAt = nowIso();
    copy.updatedAt = nowIso();
    copy.resources = (copy.resources || []).map(function (resource) {
      return Object.assign({}, resource, { instanceId: uid('r'), revisions: resource.revisions || {} });
    });
    S.packs.push(copy);
    saveNow();
    clearToasts();
    if (stay) {
      render();
      toast('已复制一份');
      return;
    }
    go('#/pack/' + encodeURIComponent(copy.id));
    toast('已复制一份');
  }

  function deletePack(pack) {
    confirmDialog({
      title: '删除 ' + pack.title + '？',
      body: '这个包和它的修订会从这台机器上删除。示例不受影响。',
      confirmLabel: '删除',
      danger: true,
      onConfirm: function () {
        S.packs = S.packs.filter(function (item) { return item.id !== pack.id; });
        saveNow();
        clearToasts();
        if (S.route.id === pack.id) go('#/');
        else render();
        toast('已删除');
      }
    });
  }

  function exportDraft(pack) {
    downloads(artifactName(pack, pack.version).replace(/\.phub\.json$/, '.draft.json'), JSON.stringify(artifactOf(pack), null, 2));
    clearToasts();
    toast('草稿已导出');
  }

  function copySample(sampleId) {
    const sample = S.samples.find(function (item) { return item.id === sampleId; });
    if (!sample) return;
    const copy = clone(sample);
    copy.id = uid('pack');
    copy.sample = false;
    copy.slug = uniqueSlug('you/' + (String(sample.slug || 'sample').split('/').pop() || 'sample'));
    copy.proofs = {};
    copy.shipped = null;
    copy.createdAt = nowIso();
    copy.updatedAt = nowIso();
    copy.resources = (copy.resources || []).map(function (resource) {
      return Object.assign({}, resource, { instanceId: uid('r'), revisions: resource.revisions || {} });
    });
    S.packs.push(copy);
    saveNow();
    go('#/pack/' + encodeURIComponent(copy.id));
    toast('已复制，可以开始改');
  }

  function uniqueSlug(base) {
    let slug = base;
    let index = 2;
    while (S.packs.some(function (pack) { return pack.slug === slug; })) {
      slug = base + '-' + index;
      index += 1;
    }
    return slug;
  }

  function resetDemo() {
    try { localStorage.removeItem(STORE_KEY); } catch (error) { /* ignore */ }
    S.packs = [];
    S.registry = clone(Array.isArray(D.registry) ? D.registry : []);
    hydrateSamples();
    S.selected = null;
    if (location.hash !== '#/') location.hash = '#/';
    else render();
    toast('演示数据已重置');
  }

  function resolveRef() {
    const state = S.importState;
    if (!state) return;
    const input = document.getElementById('refInput');
    const value = (input && input.value.trim()) || state.refValue || '';
    state.refValue = value;
    const item = resolveRefValue(value);
    if (!item) {
      state.refError = '演示环境只解析示例引用。';
      renderImport(S.dialog);
      return;
    }
    state.selected = clone(item);
    state.editable = true;
    state.step = 'detail';
    state.refError = '';
    renderImport(S.dialog);
  }

  /* ---------------------------------------------------------------- events */

  function closeMenus() {
    $$('details[data-menu][open]').forEach(function (details) { details.open = false; });
  }

  function onClick(event) {
    const close = event.target.closest('[data-close]');
    if (close) { event.preventDefault(); closeDialog(); return; }
    const confirm = event.target.closest('[data-confirm]');
    if (confirm) {
      event.preventDefault();
      const action = S.confirm;
      closeDialog();
      if (action) action();
      return;
    }
    const element = event.target.closest('[data-action]');
    if (!element) {
      if (!event.target.closest('details[data-menu]')) closeMenus();
      return;
    }
    const action = element.getAttribute('data-action');
    if (action === 'scroll-examples') {
      event.preventDefault();
      const examples = document.getElementById('examples');
      if (examples) examples.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (element.tagName === 'BUTTON' || element.tagName === 'SUMMARY') event.preventDefault();
    const pack = currentPack();
    const id = element.getAttribute('data-id');
    const packId = element.getAttribute('data-pack-id');
    const targetPack = packId ? findPack(packId) : pack;
    const resourceId = element.getAttribute('data-res');
    const path = element.getAttribute('data-path');
    const host = element.getAttribute('data-host');
    switch (action) {
      case 'toggle-theme':
        S.theme = S.theme === 'dark' ? 'light' : 'dark';
        if (new URLSearchParams(location.search).has('theme')) {
          const url = new URL(location.href);
          url.searchParams.delete('theme');
          history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
        }
        saveNow();
        updateChrome();
        break;
      case 'new-pack':
        go('#/new');
        break;
      case 'reset-demo':
        confirmDialog({ title: '重置演示数据？', body: '本机的包和修订会清空，示例会重新加载。', confirmLabel: '重置', danger: true, onConfirm: resetDemo });
        break;
      case 'select-resource':
        if (id) selectResource(id);
        break;
      case 'open-editor':
        openEditor(resourceId || (pack && S.selected), path, element.getAttribute('data-mode'));
        break;
      case 'import-open':
        openImport({ source: element.getAttribute('data-source') || 'library', need: element.getAttribute('data-need') || null });
        break;
      case 'focus-gaps':
        focusGaps();
        break;
      case 'home-view':
        S.home.view = element.getAttribute('data-view') === 'grid' ? 'grid' : 'list';
        save();
        renderHomeList();
        break;
      case 'clear-home-filters':
        clearHomeFilters();
        break;
      case 'edit-pack':
        if (pack) editPackDialog(pack);
        break;
      case 'duplicate-pack':
        if (targetPack) duplicatePack(targetPack, S.route.name === 'home');
        break;
      case 'delete-pack':
        if (targetPack) deletePack(targetPack);
        break;
      case 'export-draft':
        if (targetPack) exportDraft(targetPack);
        break;
      case 'copy-sample':
        copySample(id || (pack && pack.id));
        break;
      case 'revert-revision':
        if (resourceId && path) revertRevision(resourceId, path);
        break;
      case 'editor-file':
        if (path) { S.editorPath = path; render(); focusEditor(); }
        break;
      case 'editor-mode':
        S.editorMode = element.getAttribute('data-mode') || 'mine';
        render();
        requestAnimationFrame(function () {
          const button = document.querySelector('.editor-segmented [data-mode="' + S.editorMode + '"]');
          if (button) button.focus();
          else focusEditor();
        });
        break;
      case 'proof-host':
        if (host) { S.proofHost = host; S.proofResultHost = null; render(); }
        break;
      case 'start-proof':
      case 'proof-again':
        startProof();
        break;
      case 'cancel-proof':
        cancelProof();
        break;
      case 'download-report':
        if (pack) {
          const proof = host && pack.proofs ? pack.proofs[host] : (pack.proofs ? Object.values(pack.proofs)[0] : null);
          if (proof) downloads(artifactName(pack, pack.version).replace(/\.phub\.json$/, '-' + (proof.host || 'proof') + '.json'), JSON.stringify(proof, null, 2));
        }
        break;
      case 'copy-fingerprint':
        copyText(element.getAttribute('data-fp') || '');
        break;
      case 'copy-install':
        copyText(element.getAttribute('data-copy') || '');
        break;
      case 'copy-ref':
        copyText(element.getAttribute('data-ref') || '');
        break;
      case 'edit-capabilities':
        if (pack && !pack.sample && resourceId) {
          const resource = resourceById(pack, resourceId);
          if (resource) editCapabilitiesDialog(pack, resource);
        }
        break;
      case 'remove-resource':
        if (pack && !pack.sample && resourceId) {
          const resource = resourceById(pack, resourceId);
          if (!resource) break;
          const revisions = revisionsOf(resource).length;
          confirmDialog({
            title: '移除 ' + resource.name + '？',
            body: revisions ? '这个资源上的 ' + revisions + ' 份修订会一起移除。' : '这个资源会从包里移除。',
            confirmLabel: '移除',
            danger: true,
            onConfirm: function () {
              pack.resources = (pack.resources || []).filter(function (item) { return item.instanceId !== resource.instanceId; });
              pack.updatedAt = nowIso();
              S.selected = null;
              saveNow();
              render();
              toast('已移除 ' + resource.name);
            }
          });
        }
        break;
      case 'download-artifact':
        if (pack) {
          const version = pack.shipped ? pack.shipped.version : pack.version;
          downloads(artifactName(pack, version), JSON.stringify(artifactOf(pack), null, 2));
          toast('包文件已生成');
        }
        break;
      case 'import-source':
        if (S.importState) {
          S.importState.source = element.getAttribute('data-source') || 'library';
          S.importState.step = 'list';
          S.importState.selected = null;
          renderImport(S.dialog);
        }
        break;
      case 'import-item':
        if (S.importState) {
          const item = (D.catalog || []).find(function (entry) { return entry.id === element.getAttribute('data-id'); });
          if (item) {
            S.importState.selected = clone(item);
            S.importState.editable = false;
            S.importState.step = 'detail';
            renderImport(S.dialog);
          }
        }
        break;
      case 'import-back':
        if (S.importState) {
          S.importState.step = 'list';
          S.importState.selected = null;
          renderImport(S.dialog);
        }
        break;
      case 'import-add':
        addImportedResource();
        break;
      case 'import-clear-need':
        if (S.importState) { S.importState.need = null; renderImport(S.dialog); }
        break;
      case 'pick-folder':
        { const input = document.getElementById('localFolder'); if (input) input.click(); }
        break;
      case 'pick-files':
        { const input = document.getElementById('localFiles'); if (input) input.click(); }
        break;
      case 'resolve-ref':
        resolveRef();
        break;
      case 'ref-example':
        if (S.importState) {
          S.importState.refValue = element.getAttribute('data-ref') || '';
          const input = document.getElementById('refInput');
          if (input) input.value = S.importState.refValue;
          resolveRef();
        }
        break;
      default:
        break;
    }
    closeMenus();
  }

  function onSubmit(event) {
    const form = event.target.closest('form[data-form]');
    if (!form) return;
    event.preventDefault();
    const kind = form.getAttribute('data-form');
    if (kind === 'new-pack') submitNewPack(form);
    else if (kind === 'edit-pack') submitEditPack(form);
    else if (kind === 'capabilities') submitCapabilities(form);
    else if (kind === 'ship') submitShip(form);
  }

  function submitNewPack(form) {
    clearFormError(form);
    const data = new FormData(form);
    const owner = String(data.get('owner') || '').trim().toLowerCase();
    const name = String(data.get('name') || '').trim().toLowerCase();
    const title = String(data.get('title') || '').trim();
    const promise = String(data.get('promise') || '').trim();
    const visibility = String(data.get('visibility') || 'internal');
    const hosts = data.getAll('hosts');
    if (!/^[a-z0-9][a-z0-9-]*$/.test(owner)) { setFormError(form, 'owner 只能用小写字母、数字和连字符。'); const input = form.querySelector('#npOwner'); if (input) input.focus(); return; }
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) { setFormError(form, 'name 只能用小写字母、数字和连字符。'); const input = form.querySelector('#npName'); if (input) input.focus(); return; }
    if (!title) { setFormError(form, '给它一个名字。'); const input = form.querySelector('#npTitle'); if (input) input.focus(); return; }
    if (!promise) { setFormError(form, '写一句它让 agent 多会做什么。'); const input = form.querySelector('#npPromise'); if (input) input.focus(); return; }
    if (!hosts.length) { setFormError(form, '至少选一个宿主。'); return; }
    const slug = owner + '/' + name;
    if (S.packs.some(function (item) { return item.slug === slug; })) { setFormError(form, '这个标识已经在库里了。'); return; }
    const pack = {
      id: uid('pack'),
      sample: false,
      title: title,
      slug: slug,
      promise: promise,
      version: '0.1.0',
      license: 'MIT',
      visibility: visibility,
      hosts: hosts,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      resources: [],
      proofs: {},
      shipped: null
    };
    S.packs.push(pack);
    saveNow();
    closeDialog();
    go('#/pack/' + encodeURIComponent(pack.id));
    toast('包已创建');
  }

  function submitEditPack(form) {
    const pack = currentPack();
    if (!pack) return;
    clearFormError(form);
    const data = new FormData(form);
    const title = String(data.get('title') || '').trim();
    const promise = String(data.get('promise') || '').trim();
    const slug = String(data.get('slug') || '').trim();
    const hosts = data.getAll('hosts');
    const license = String(data.get('license') || 'MIT');
    const visibility = String(data.get('visibility') || 'internal');
    if (!title) { setFormError(form, '标题不能空。'); return; }
    if (!promise) { setFormError(form, '承诺不能空。'); return; }
    if (!SLUG_RE.test(slug)) { setFormError(form, '标识要写成 owner/name，小写和连字符。'); return; }
    if (S.packs.some(function (item) { return item.id !== pack.id && item.slug === slug; })) { setFormError(form, '这个标识已经被另一个包用了。'); return; }
    if (!hosts.length) { setFormError(form, '至少选一个宿主。'); return; }
    pack.title = title;
    pack.promise = promise;
    pack.slug = slug;
    pack.hosts = hosts;
    pack.license = license;
    pack.visibility = visibility;
    pack.updatedAt = nowIso();
    saveNow();
    closeDialog();
    render();
    toast('已保存');
  }

  function submitCapabilities(form) {
    const pack = currentPack();
    if (!pack || pack.sample) return;
    const resource = resourceById(pack, form.getAttribute('data-res'));
    if (!resource) return;
    clearFormError(form);
    const data = new FormData(form);
    const provides = parseTokens(data.get('provides'));
    const needs = parseTokens(data.get('needs'));
    const tokenError = validateTokens(provides) || validateTokens(needs);
    if (tokenError) { setFormError(form, tokenError); return; }
    if (wouldCycle(pack, resource.instanceId, provides, needs)) {
      setFormError(form, '这组接线会成环。先拆掉一条需要。');
      return;
    }
    resource.provides = provides;
    resource.needs = needs;
    pack.updatedAt = nowIso();
    saveNow();
    closeDialog();
    render();
    const gaps = capabilityModel(pack).gaps.length;
    toast(gaps ? '已保存 · 还有 ' + gaps + ' 处断点' : '已保存');
  }

  function submitShip(form) {
    const pack = currentPack();
    if (!pack) return;
    clearFormError(form);
    const data = new FormData(form);
    const version = String(data.get('version') || '').trim();
    const summary = String(data.get('summary') || '').trim();
    const license = String(data.get('license') || pack.license);
    const visibility = String(data.get('visibility') || pack.visibility || 'internal');
    if (!SEMVER_RE.test(version)) { setFormError(form, '版本要写成 0.2.0 这样。'); return; }
    if (!summary) { setFormError(form, '写一句这次发布改了什么。'); return; }
    const existing = findRegistryEntry(pack.slug);
    if (existing && (existing.versions || []).some(function (item) { return item.version === version; })) {
      setFormError(form, '这个版本已经在仓库里；已发布版本不可覆盖。');
      return;
    }
    const fresh = verifiedHosts(pack);
    if (fresh.length !== (pack.hosts || []).length) { setFormError(form, '还有宿主没有排练通过。'); return; }
    confirmDialog({
      title: '发布 ' + pack.title + ' ' + version + '？',
      body: '目标宿主：' + (pack.hosts || []).join('、') + '。\n版本：' + version + '。\n变更说明：' + summary,
      confirmLabel: '发布',
      onConfirm: function () {
        pack.version = version;
        pack.license = license;
        pack.visibility = visibility;
        pack.updatedAt = nowIso();
        pack.shipped = {
          version: version,
          summary: summary,
          at: nowIso(),
          fingerprint: fingerprint(pack),
          stateFingerprint: stateFingerprint(pack),
          hosts: fresh,
          fileName: artifactName(pack, version),
          install: 'pal install ' + pack.slug
        };
        addRegistryVersion(pack, version);
        saveNow();
        render();
        toast('已发布 ' + version);
      }
    });
  }

  function addRegistryVersion(pack, version) {
    let entry = findRegistryEntry(pack.slug);
    const proof = (pack.proofs && Object.values(pack.proofs).find(function (item) { return item && item.ok; })) || null;
    const checks = proof && proof.checks ? proof.checks.length : 0;
    const outcomes = proof && proof.outcomes ? proof.outcomes.length : 0;
    if (!entry) {
      entry = {
        name: pack.slug,
        title: pack.title,
        description: pack.promise,
        latest: version,
        versions: [],
        trust: 'verified',
        visibility: pack.visibility,
        resourceCount: (pack.resources || []).length,
        install: 'pal install ' + pack.slug,
        license: pack.license
      };
      S.registry.push(entry);
    }
    entry.title = pack.title;
    entry.description = pack.promise;
    entry.latest = version;
    entry.visibility = pack.visibility;
    entry.resourceCount = (pack.resources || []).length;
    entry.install = 'pal install ' + pack.slug;
    entry.license = pack.license;
    entry.trust = 'verified';
    entry.versions = (entry.versions || []).filter(function (item) { return item.version !== version; });
    entry.versions.push({ version: version, at: nowIso(), checks: checks, outcomes: outcomes, trust: 'verified' });
  }

  function onInput(event) {
    const target = event.target;
    if (target.id === 'homeSearch') {
      S.home.query = target.value;
      renderHomeList();
    } else if (target.id === 'registrySearch') {
      S.registryQuery = target.value;
      const scroll = window.scrollY;
      render();
      window.scrollTo(0, scroll);
      const input = document.getElementById('registrySearch');
      if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    } else if (target.id === 'editorMine') onEditorInput(target);
    else if (target.id === 'importSearch' && S.importState) {
      S.importState.query = target.value;
      const list = document.getElementById('importList');
      if (list) list.innerHTML = importListHTML();
    } else if (target.id === 'refInput' && S.importState) {
      S.importState.refValue = target.value;
    }
  }

  function onChange(event) {
    const target = event.target;
    if (target.id === 'homeStatus') {
      S.home.status = target.value;
      save();
      renderHomeList();
    } else if (target.id === 'homeHost') {
      S.home.host = target.value;
      save();
      renderHomeList();
    } else if (target.id === 'homeSort') {
      S.home.sort = target.value;
      save();
      renderHomeList();
    } else if (target.id === 'localFolder' || target.id === 'localFiles') {
      void readLocalFiles(target.files);
      target.value = '';
    } else if (target.id === 'importType' && S.importState && document.getElementById('importList')) {
      S.importState.type = target.value;
      const list = document.getElementById('importList');
      if (list) list.innerHTML = importListHTML();
    }
  }

  function onKeydown(event) {
    if (event.key === 'Tab' && S.dialog && S.dialog.open) {
      const focusable = $$('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', S.dialog)
        .filter(function (element) { return element.getClientRects().length > 0; });
      if (focusable.length) {
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        if (!S.dialog.contains(active)) {
          event.preventDefault();
          first.focus();
          return;
        }
        if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
          return;
        }
        if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
          return;
        }
      }
    }
    if (event.key === 'Escape') { closeMenus(); return; }
    const segmented = event.target.closest('.segmented');
    if (!segmented) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const buttons = $$('button', segmented).filter(function (button) { return !button.disabled; });
    const index = buttons.indexOf(event.target);
    event.preventDefault();
    const next = index < 0
      ? buttons[0]
      : buttons[(index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length];
    if (next) { if (segmented.closest('.dialog')) S.focusSegmented = true; next.focus(); next.click(); }
  }

  function focusEditor() {
    requestAnimationFrame(function () { const area = document.getElementById('editorMine'); if (area) area.focus(); });
  }

  /* ---------------------------------------------------------------- router + boot */

  function parseRoute() {
    const raw = (location.hash || '#/').replace(/^#\/?/, '');
    const parts = raw.split('/').filter(Boolean).map(function (part) {
      try { return decodeURIComponent(part); } catch (error) { return part; }
    });
    if (!parts.length) return { name: 'home', key: 'home' };
    if (parts[0] === 'new') return { name: 'new', key: 'new' };
    if (parts[0] === 'registry' && parts.length > 1) return { name: 'registryEntry', id: parts.slice(1).join('/'), key: 'registry:' + parts.slice(1).join('/') };
    if (parts[0] === 'registry') return { name: 'registry', key: 'registry' };
    if (parts[0] === 'pack' && parts[1]) {
      const id = parts[1];
      if (parts[2] === 'content' && parts[3]) return { name: 'editor', id: id, rid: parts[3], key: 'editor:' + id + ':' + parts[3] };
      if (parts[2] === 'proof') return { name: 'proof', id: id, key: 'proof:' + id };
      if (parts[2] === 'ship') return { name: 'ship', id: id, key: 'ship:' + id };
      return { name: 'workspace', id: id, key: 'pack:' + id };
    }
    if (parts[0] === 'sample' && parts[1]) {
      const id = parts[1];
      if (parts[2] === 'proof') return { name: 'sampleProof', id: id, key: 'sample-proof:' + id };
      return { name: 'sample', id: id, key: 'sample:' + id };
    }
    return { name: 'home', key: 'home' };
  }

  function applyRoute() {
    if (S.verify) { S.verify.cancelled = true; S.verify = null; }
    closeDialog();
    clearToasts();
    saveNow();
    S.route = parseRoute();
    if (S.route.name !== 'editor') S.editorMode = 'mine';
    S.selected = null;
    S.proofHost = null;
    S.proofResultHost = null;
    render();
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

  function boot() {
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
    window.addEventListener('resize', function () { clearTimeout(S.resizeTimer); S.resizeTimer = setTimeout(resize, 140); });
    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
