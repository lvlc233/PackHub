// renderer/app.js — 外壳：路由 / 全局状态 / 2s 轮询 / 主题 / 唯一动作路由器 / 详情 sheet。
//
// 约定（CONTRACT-v3 §6/§7）：
// - 页面模块只返回 HTML 字符串；交互一律 data-action / data-field，由本文件委托。
// - 实例列表只在 #instanceList 内重画，搜索框本身永不重建（IME / 光标安全）。
// - 2s 轮询只在实例页可见时跑；数据签名没变就不重画。
// - 实例详情是右侧 sheet（renderer/detail.js），渲染进 #modalRoot：焦点陷阱、Esc、关闭后还焦。
// - app.js 是唯一动作路由器：页面只发 data-action；安装动作委托 renderer/installFlow.js。
// - 主题：localStorage 'pal.theme' + 主进程 uiPrefs()（系统深浅 + 强调色）→ <html data-theme> 与 --accent。
//   整页重画（切主题/筛选/页面刷新）后按 testid/focus-key/action 把焦点还回去。
//
// 页面模块全部按需动态引入：单个分区模块加载失败只降级该分区（真实错误 + 重试），不会整窗白屏。
import { ROUTES, PAGE_TITLE, fmt, normalizeTheme, state, instanceById } from './state.js';
import * as html from './components/html.js';
import * as detail from './detail.js';
import { selectedInterfaceId, usableInterfaces } from './components/interfaces.js';
import './components/dock.js';
import './components/card.js';

const POLL_MS = 2000;
const SEARCH_DEBOUNCE_MS = 120;
const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
const ACTION_LABEL = { start: '启动', stop: '停止', restart: '重启', update: '更新', remove: '移除', install: '安装' };

const THEME_KEY = 'pal.theme';

const els = {
  dock: document.getElementById('dock'),
  stage: document.getElementById('stage'),
  modalRoot: document.getElementById('modalRoot'),
  toastRoot: document.getElementById('toastRoot')
};

const pal = window.pal && typeof window.pal === 'object' ? window.pal : null;

const pageLoaders = {
  instances: () => import('./pages/instances.js'),
  install: () => import('./pages/install.js'),
  packs: () => import('./pages/packs.js'),
  projects: () => import('./pages/projects.js'),
  hosts: () => import('./pages/hosts.js'),
  settings: () => import('./pages/settings.js')
};
const pageModules = new Map();

let installFlowPromise = null;

let renderToken = 0;
let listSignature = '';
let listInflight = false;
let hostsInflight = null;
let pollTimer = null;
let searchTimer = null;
let lastFocus = null;
let prefsInflight = null;
let themeMedia = null;

// 菜单只在键盘操作时把焦点送进第一项；鼠标打开不画焦点环。
let keyboardIntent = false;
// 整页重画前记下的焦点描述；渲染后按描述找回同一个元素。
let pendingFocus = null;
let focusRestoreTimer = null;

const actions = {
  navigate,
  toast,
  openModal,
  closeModal,
  refresh: refreshCurrentPage,
  refreshInstances: () => loadInstances({ silent: false }),
  startInstance: (instance) => runInstanceAction('start', instance),
  stopInstance: (instance) => runInstanceAction('stop', instance),
  restartInstance: (instance) => runInstanceAction('restart', instance),
  setFilter: applyFilter,
  openDetailById: (id) => {
    const instance = instanceById(id);
    if (instance) openDetail(instance);
  },
  pickProjectDir,
  scanProject,
  openPath,
  openExternal,
  revealLogs,
  adoptCandidate,
  presetInstall
};

function buildCtx() {
  return {
    state,
    pal,
    fmt,
    actions,
    ui: {
      view: state.view,
      group: state.group,
      filter: state.filter,
      theme: state.ui.theme
    }
  };
}

/* ---------- 主题（localStorage + 主进程 uiPrefs） ---------- */

function readPref(key, normalize, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : normalize(raw);
  } catch {
    // 存储不可用（隐私模式 / file:// 限制）时用默认值，不影响主题渲染。
    return fallback;
  }
}

function writePref(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* 写不进去只影响下次启动的默认值，不弹错 */
  }
}

/** '#rrggbb' → 相对亮度（WCAG），用来选强调色上的字色。 */
function luminance(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!match) return 0;
  const value = parseInt(match[1], 16);
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((part) => {
    const c = part / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/**
 * 强调色上的文字色：与白、与近黑各算一次对比度，取高的那个。
 * 等价于「浅色强调色用深字、深色强调色用白字」，Windows 默认蓝（#0078d4）会得到 #fff。
 */
function accentForeground(hex) {
  const lum = luminance(hex);
  if (!lum) return '#fff';
  const withWhite = 1.05 / (lum + 0.05);
  const withInk = (lum + 0.05) / (0.0055 + 0.05);
  return withInk > withWhite ? '#111' : '#fff';
}

/**
 * 系统强调色能不能当界面强调色用。
 * Windows 的强调色可能来自壁纸自动取色：可能是近灰、近黑、近白。
 * 这种颜色一旦成为主按钮底色，"主操作"就消失了 —— 所以只接受有明确色相、
 * 且亮度落在可用区间的系统色，其余交回设计 token。
 */
function accentUsable(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!match) return false;
  const value = parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const saturation = max === 0 ? 0 : (max - min) / max;
  const lum = luminance(hex);
  return saturation >= 0.22 && lum >= 0.14 && lum <= 0.86;
}

function applyTheme() {
  const root = document.documentElement;
  const pref = state.ui.theme;
  const dark = pref === 'dark' ? true : pref === 'light' ? false : Boolean(state.ui.systemDark);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.style.colorScheme = dark ? 'dark' : 'light';
  const accent = accentUsable(state.ui.accent) ? state.ui.accent : '';
  if (accent) {
    root.style.setProperty('--accent', accent);
    root.style.setProperty('--accent-fg', accentForeground(accent));
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-fg');
  }
}

/** 拉一次主进程外观快照（系统深浅 + 强调色）；失败时保留 matchMedia 的结果。 */
function refreshUiPrefs() {
  if (prefsInflight) return prefsInflight;
  if (!pal || typeof pal.uiPrefs !== 'function') return Promise.resolve();
  prefsInflight = (async () => {
    try {
      const prefs = await pal.uiPrefs();
      if (prefs && typeof prefs === 'object') {
        if (typeof prefs.dark === 'boolean') state.ui.systemDark = prefs.dark;
        const accent = typeof prefs.accent === 'string' ? prefs.accent.trim().toLowerCase() : '';
        state.ui.accent = /^#[0-9a-f]{6}$/.test(accent) ? accent : '';
      }
    } catch {
      // 主进程没接上 uiPrefs：沿用 matchMedia / 设计 token，不打扰用户。
    } finally {
      prefsInflight = null;
      applyTheme();
    }
  })();
  return prefsInflight;
}

function onSystemThemeChange(event) {
  state.ui.systemDark = Boolean(event.matches);
  applyTheme();
  refreshUiPrefs();
}

function initTheme() {
  state.ui.theme = readPref(THEME_KEY, normalizeTheme, 'system');
  themeMedia = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  state.ui.systemDark = themeMedia ? themeMedia.matches : false;
  applyTheme();
  if (themeMedia) {
    if (typeof themeMedia.addEventListener === 'function') themeMedia.addEventListener('change', onSystemThemeChange);
    else if (typeof themeMedia.addListener === 'function') themeMedia.addListener(onSystemThemeChange);
  }
  // 系统强调色改了不会触发 matchMedia；窗口重新获焦时补一次。
  window.addEventListener('focus', () => {
    refreshUiPrefs();
  });
  refreshUiPrefs();
}

function setTheme(value) {
  const theme = normalizeTheme(value);
  if (state.ui.theme === theme) return;
  state.ui.theme = theme;
  writePref(THEME_KEY, theme);
  applyTheme();
  if (state.page === 'settings') renderStage();
}

/* ---------- 焦点保持（整页重画 / 筛选重画） ---------- */

function deepActiveElement() {
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement) {
    element = element.shadowRoot.activeElement;
  }
  return element;
}

/** 把「当前焦点」描述成可重新定位的键：testid > data-focus-key > action 组合 > id。 */
function focusDescriptorOf(element) {
  if (!element || element.nodeType !== 1 || element === document.body) return null;
  const ds = element.dataset || {};
  if (ds.testid) return { kind: 'testid', testid: ds.testid };
  if (ds.focusKey) return { kind: 'focusKey', focusKey: ds.focusKey };
  if (ds.action) {
    return {
      kind: 'action',
      action: ds.action,
      value: ds.value ?? '',
      view: ds.view ?? '',
      group: ds.group ?? '',
      page: ds.page ?? '',
      kindAttr: ds.kind ?? '',
      path: ds.path ?? ''
    };
  }
  if (element.id) return { kind: 'id', id: element.id };
  return null;
}

function captureFocus() {
  return focusDescriptorOf(deepActiveElement());
}

function findFocusTarget(scope, descriptor) {
  if (!descriptor || !scope) return null;
  if (descriptor.kind === 'testid') return scope.querySelector(`[data-testid="${cssEscape(descriptor.testid)}"]`);
  if (descriptor.kind === 'focusKey') return scope.querySelector(`[data-focus-key="${cssEscape(descriptor.focusKey)}"]`);
  if (descriptor.kind === 'id') return scope.querySelector(`#${cssEscape(descriptor.id)}`);
  if (descriptor.kind === 'action') {
    const candidates = [...scope.querySelectorAll('[data-action]')];
    return (
      candidates.find(
        (el) =>
          el.dataset.action === descriptor.action &&
          (el.dataset.value ?? '') === descriptor.value &&
          (el.dataset.view ?? '') === descriptor.view &&
          (el.dataset.group ?? '') === descriptor.group &&
          (el.dataset.page ?? '') === descriptor.page &&
          (el.dataset.kind ?? '') === descriptor.kindAttr &&
          (el.dataset.path ?? '') === descriptor.path
      ) || null
    );
  }
  return null;
}

function cssEscape(value) {
  const text = String(value ?? '');
  if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(text);
  return text.replace(/["\\]/g, '\\$&');
}

function restoreFocusDescriptor(descriptor) {
  if (!descriptor) return false;
  const target = findFocusTarget(els.stage, descriptor) || findFocusTarget(els.modalRoot, descriptor);
  if (!target) return false;
  if (target.disabled || target.getClientRects().length === 0) return false;
  target.focus({ preventScroll: true });
  return true;
}

/* ---------- 路由 ---------- */

function readHash() {
  const raw = String(location.hash || '')
    .replace(/^#\/?/, '')
    .replace(/\/+$/, '')
    .trim();
  return ROUTES.includes(raw) ? raw : 'instances';
}

function navigate(page) {
  if (!ROUTES.includes(page)) return;
  if (readHash() === page) {
    setDockActive(page);
    return;
  }
  location.hash = `#/${page}`;
}

function setDockActive(page) {
  if (!els.dock) return;
  try {
    els.dock.active = page;
    els.dock.setAttribute('active', page);
  } catch {
    /* 自定义元素还没升级时退回属性 */
    els.dock.setAttribute?.('active', page);
  }
  syncDockRunning();
}

function syncDockRunning() {
  if (!els.dock) return;
  const running = state.instances.filter((instance) => ['running', 'starting'].includes(String(instance.status))).length;
  const value = String(running);
  try {
    els.dock.running = running;
  } catch {
    /* 属性兜底在下一行 */
  }
  if (els.dock.getAttribute('running') !== value) els.dock.setAttribute('running', value);
}

async function goPage(page) {
  const target = ROUTES.includes(page) ? page : 'instances';
  if (state.modal) closeModal({ restoreFocus: false });
  state.page = target;
  // 安装状态由 renderer/installFlow.js 模块级持有：切走再回来不重置（CONTRACT §6.4）。
  if (target === 'instances' && state.instances.length === 0 && !state.error) state.loading = true;
  setDockActive(target);
  document.title = `${PAGE_TITLE[target]} · PAL`;
  syncPolling();
  await renderStage();
  ensurePageData(target);
}

window.addEventListener('hashchange', () => {
  const page = readHash();
  if (location.hash !== `#/${page}`) history.replaceState(null, '', `#/${page}`);
  if (page !== state.page) goPage(page);
  else setDockActive(page);
});

/* ---------- 渲染 ---------- */

async function loadInstallFlow() {
  if (!installFlowPromise) {
    installFlowPromise = import('./installFlow.js').catch(() => null);
  }
  return installFlowPromise;
}

async function loadPage(page) {
  if (pageModules.has(page)) return pageModules.get(page);
  const loader = pageLoaders[page];
  if (typeof loader !== 'function') {
    throw { code: 'bad-page', message: `没有页面 ${page} 的加载器` };
  }
  const mod = await loader();
  pageModules.set(page, mod);
  return mod;
}

/** 渲染当前页：install 由 installFlow.renderInstall(ctx) 负责（缺失时临时回退 pages/install.js）。 */
async function renderPageHtml(page) {
  if (page === 'install') {
    const flow = await loadInstallFlow();
    if (flow && typeof flow.renderInstall === 'function') return flow.renderInstall(buildCtx());
  }
  const mod = await loadPage(page);
  return mod.render(buildCtx());
}

async function renderStage() {
  const token = ++renderToken;
  const page = state.page;
  pendingFocus = captureFocus();
  let markup;
  try {
    markup = await renderPageHtml(page);
    if (typeof markup !== 'string' || !markup.trim()) {
      throw { code: 'bad-page', message: `页面 ${page} 的 render(ctx) 没有返回 HTML 字符串` };
    }
  } catch (error) {
    if (token !== renderToken) return;
    console.error('[pal] 页面渲染失败', page, error);
    markup = pageErrorHtml(page, normalizeError(error));
  }
  if (token !== renderToken || !els.stage) return;
  els.stage.innerHTML = markup;
  paintCards();
  syncToolbar();
  syncDockRunning();
  restorePendingFocus();
}

function pageErrorHtml(page, error) {
  return `
    <section class="page" data-page="${fmt.esc(page)}">
      <header class="page-head"><h1>${fmt.esc(PAGE_TITLE[page] || page)}</h1></header>
      <div class="notice notice--error" data-testid="page-error" role="alert">
        <b>页面加载失败</b>
        <p>${fmt.esc(error.message || '未知错误')}</p>
        ${error.hint ? `<p>${fmt.esc(error.hint)}</p>` : ''}
        <div class="empty-actions">
          <button type="button" class="btn" data-action="refresh-page" data-page="${fmt.esc(page)}">重试</button>
        </div>
      </div>
    </section>`;
}

async function retryPage(page) {
  const target = ROUTES.includes(page) ? page : state.page;
  pageModules.delete(target);
  if (target === state.page) {
    await renderStage();
    ensurePageData(target);
  }
}

/** 整页重画后还焦：描述找不到就不抢焦点（焦点回到 body 也不算错）。 */
function restorePendingFocus() {
  const descriptor = pendingFocus;
  pendingFocus = null;
  if (!descriptor) return;
  clearTimeout(focusRestoreTimer);
  // 页面里的异步内容（installFlow 可能二次渲染）晚一帧再试一次。
  if (!restoreFocusDescriptor(descriptor)) {
    focusRestoreTimer = setTimeout(() => restoreFocusDescriptor(descriptor), 60);
  }
}

/* ---------- 列表区域（只换 #instanceList，输入框永不重建） ---------- */

function listRegion() {
  return els.stage.querySelector('#instanceList') || els.stage.querySelector('[data-region="instances-list"]');
}

function refreshListRegion() {
  if (state.page !== 'instances') return;
  const region = listRegion();
  if (!region) return;
  const mod = pageModules.get('instances');
  if (!mod || typeof mod.renderList !== 'function') return;
  const descriptor = captureFocus();
  region.innerHTML = mod.renderList(buildCtx());
  paintCards();
  syncToolbar();
  updateCountRegion();
  if (descriptor) restoreFocusDescriptor(descriptor);
}

/** 页头事实跟着列表刷新：默认「N 个运行中 · 共 M 个」，过滤时「命中 K / 共 M」。 */
function updateCountRegion() {
  const node = els.stage.querySelector('[data-region="instances-count"]');
  if (!node) return;
  const mod = pageModules.get('instances');
  if (!mod || typeof mod.summary !== 'function') return;
  try {
    node.textContent = mod.summary(buildCtx());
  } catch {
    /* 聚合文字是装饰，不因它失败影响列表 */
  }
}

/** 工具栏里的安装主按钮与搜索清除按钮：随列表状态就地显隐，不重建输入框。 */
function syncToolbar() {
  const install = els.stage.querySelector('[data-toolbar-install]');
  if (install) install.hidden = !shouldShowToolbarInstall();
  const clear = els.stage.querySelector('[data-action="clear-filter"]');
  if (clear) clear.hidden = !state.filter;
}

function shouldShowToolbarInstall() {
  // 安装主按钮固定在工具栏（空态只给一句说明），一屏唯一主操作；错误态由空态给重试。
  return state.page === 'instances' && !state.error;
}

/* ---------- 卡片数据 ---------- */

function cardData(instance) {
  const port = instance.port ?? null;
  return {
    id: instance.id,
    name: instance.name,
    harness: fmt.harnessLabel(instance.harness),
    harnessId: instance.harness,
    pack: instance.pack,
    status: String(instance.status || ''),
    pid: instance.pid || null,
    port,
    url: instance.url || '',
    modes: Array.isArray(instance.modes) ? instance.modes : [],
    mode: instance.launchMode || instance.mode || '',
    lastError: instance.lastError?.message || '',
    lastExit: instance.lastExit?.code ?? null,
    pending: state.pending[instance.id] || null
  };
}

function paintCards() {
  els.stage.querySelectorAll('pal-instance-card[data-instance-id]').forEach((card) => {
    const instance = instanceById(card.dataset.instanceId);
    if (!instance) return;
    const pending = state.pending[instance.id] || null;
    try {
      card.data = { ...cardData(instance), pending };
    } catch (error) {
      console.error('[pal] 卡片数据设置失败', instance.id, error);
    }
    if (pending) card.setAttribute('pending', pending);
    else card.removeAttribute('pending');
    card.setAttribute('data-status', fmt.statusDataStatus(instance.status));
    card.setAttribute('data-name', instance.name);
    card.setAttribute('data-harness', instance.harness);
    card.setAttribute('data-pack', instance.pack?.name || '');
  });
}

/* ---------- 数据 ---------- */

function ensurePageData(page) {
  if (page === 'instances') {
    loadInstances({ silent: state.instances.length > 0 });
    return;
  }
  if (page === 'install') {
    ensureInstallData();
    return;
  }
  if (page === 'packs') {
    loadInstances({ silent: true });
    loadPacks();
    return;
  }
  if (page === 'hosts') {
    loadHosts();
    return;
  }
  if (page === 'settings') {
    loadInstances({ silent: true });
    loadSettingsData();
  }
}

async function loadInstances({ silent = false } = {}) {
  if (!pal || typeof pal.list !== 'function') {
    state.loading = false;
    state.error = pal
      ? { code: 'unsupported', message: '主进程未提供 pal.list()', hint: '检查 preload.js 暴露的 window.pal。' }
      : palMissingError();
    if (state.page === 'instances') refreshListRegion();
    return;
  }
  if (listInflight) return;
  listInflight = true;
  if (!silent) {
    state.loading = true;
    if (state.page === 'instances') refreshListRegion();
  }
  try {
    const data = await pal.list();
    if (!data || typeof data !== 'object') {
      throw { code: 'parse', message: 'pal.list() 没有返回 { instances, broken }' };
    }
    const instances = Array.isArray(data.instances) ? data.instances : [];
    const broken = Array.isArray(data.broken) ? data.broken : [];
    const signature = JSON.stringify([instances, broken]);
    state.instances = instances;
    state.broken = broken;
    state.error = null;
    state.loading = false;
    syncDockRunning();
    if (signature !== listSignature) {
      listSignature = signature;
      if (state.page === 'instances') refreshListRegion();
    } else if (state.page === 'instances') {
      syncToolbar();
      paintCards();
    }
    syncDetailSheet();
    if (state.page === 'packs' || state.page === 'settings') await renderStage();
  } catch (error) {
    state.loading = false;
    state.error = normalizeError(error);
    listSignature = '';
    if (state.page === 'instances') refreshListRegion();
  } finally {
    listInflight = false;
  }
}

async function loadPacks() {
  if (state.page === 'packs') {
    state.loading = true;
    await renderStage();
  }
  try {
    if (!pal || typeof pal.packs !== 'function') {
      throw { code: 'unsupported', message: '主进程未提供 pal.packs()' };
    }
    const packs = await pal.packs();
    state.packs = Array.isArray(packs) ? packs : [];
    state.errors.packs = null;
  } catch (error) {
    state.errors.packs = normalizeError(error);
  }
  state.loading = false;
  if (state.page === 'packs') await renderStage();
}

/**
 * 宿主探测：只负责把数据放进 state；安装页的宿主下拉由 installFlow 自己消费。
 * 失败时 state.hosts 为空 + errors.hosts 真实原因（不伪造 6/6）。
 */
async function loadHosts({ render = true } = {}) {
  const painting = () => render && (state.page === 'hosts' || state.page === 'install');
  // 早退也要等探测结束并重绘：boot 的预探测（render:false）还在 inflight 时进宿主页，
  // 如果直接 return hostsInflight，调用方等完不会再 renderStage，页面就永远停在“未探测/探测中”。
  if (hostsInflight) {
    if (painting()) {
      state.loading = true;
      await renderStage();
    }
    try {
      await hostsInflight;
    } finally {
      state.loading = false;
    }
    if (painting()) await renderStage();
    return;
  }
  const paintingNow = painting();
  if (paintingNow) state.loading = true;
  // 先把 inflight 挂上再 await 首次重绘，避免重绘期间的重入再发一次探测。
  const task = (async () => {
    try {
      if (!pal || typeof pal.hosts !== 'function') {
        throw { code: 'unsupported', message: '主进程未提供 pal.hosts()' };
      }
      const hosts = await pal.hosts();
      state.hosts = Array.isArray(hosts) ? hosts : [];
      state.errors.hosts = null;
    } catch (error) {
      // 探测失败不伪造「6/6」：保留空列表 + 真实错误，页面显示探测失败与重试。
      state.hosts = [];
      state.errors.hosts = normalizeError(error);
    } finally {
      state.loading = false;
    }
  })();
  hostsInflight = task;
  if (paintingNow) await renderStage();
  try {
    await task;
  } finally {
    hostsInflight = null;
    state.loading = false;
  }
  if (painting()) await renderStage();
}

async function loadSettingsData() {
  if (state.page === 'settings') {
    state.loading = true;
    await renderStage();
  }
  const load = async (key, method) => {
    try {
      if (!pal || typeof pal[method] !== 'function') {
        throw { code: 'unsupported', message: `主进程未提供 pal.${method}()` };
      }
      state[key] = await pal[method]();
      return null;
    } catch (error) {
      return normalizeError(error);
    }
  };
  const [dataHomeError, coreError, appInfoError, updateError] = await Promise.all([
    load('dataHome', 'dataHome'),
    load('core', 'core'),
    load('appInfo', 'appInfo'),
    load('appUpdate', 'appUpdateStatus')
  ]);
  const failed = [
    ['数据目录', dataHomeError],
    ['core 状态', coreError],
    ['版本信息', appInfoError],
    ['更新状态', updateError]
  ].filter(([, error]) => error);
  state.errors.settings = failed.length
    ? {
        code: 'partial',
        message: failed.map(([label, error]) => `${label}：${error.message}`).join('；'),
        hint: '设置页部分数据读取失败，可点「刷新」重试。'
      }
    : null;
  state.loading = false;

  // 更新器重启后主进程会带回来一次结果；只在设置页可见时提示一次，然后清掉。
  const u = state.appUpdate;
  if (u && u.lastResult && !state.updateNoticeShown) {
    state.updateNoticeShown = true;
    if (u.lastResult.ok) toast(`更新完成 · ${Number(u.lastResult.files) || 0} 个文件已更新`, 'success');
    else toast(`更新未完成：${shortText(String(u.lastResult.error || '未知原因'))}`, 'error');
  }

  if (state.page === 'settings') await renderStage();
}

async function refreshCurrentPage() {
  if (state.page === 'instances') return loadInstances({ silent: false });
  if (state.page === 'install') {
    const flow = await loadInstallFlow();
    if (flow && typeof flow.ensureInstallData === 'function') return flow.ensureInstallData(buildCtx());
    return loadHosts();
  }
  if (state.page === 'packs') return loadPacks();
  if (state.page === 'hosts') return loadHosts();
  if (state.page === 'settings') return loadSettingsData();
  return undefined;
}

/* ---------- 实例动作 ---------- */

function instanceRef(instance) {
  return instance.name || instance.id;
}

/** 旧记录里的 starting 仍按运行中处理（显示走 state.js 的「状态未知」，不伪造状态）。 */
function isRunning(status) {
  const key = String(status ?? '').trim().toLowerCase();
  return key === 'running' || key === 'starting';
}

function normalizeResult(result, fallbackCode = 'action-failed') {
  if (!result || result.ok === false) {
    throw normalizeError({
      code: result?.code || fallbackCode,
      message: result?.message || 'PAL 操作失败',
      hint: result?.hint,
      output: result?.output
    });
  }
  return result;
}

function shortText(text, max = 120) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

const NEXT_STEP = {
  'already-running': '已刷新列表，按钮会变成停止。',
  'not-running': '已刷新列表，按钮会变成启动。',
  'port-in-use': '换一个端口，或先停止占用端口的程序后重试。',
  'harness-missing': '去宿主页看看这个宿主为什么不可用。',
  'unknown-instance': '记录可能已被移除，列表已刷新。',
  'not-found': '记录可能已被移除，列表已刷新。',
  busy: '另一个操作进行中，等它结束再试。',
  timeout: '操作超时；完整输出在详情里，可查看日志后重试。',
  'pal-missing': '先按空态说明配置 PAL_BIN，再重试。'
};

/** 启停失败：按错误码给下一步（§4.4），副作用尽量静默。 */
async function applyErrorNextStep(normalized, instance) {
  const code = normalized.code;
  if (code === 'already-running' || code === 'not-running' || code === 'unknown-instance' || code === 'not-found') {
    await loadInstances({ silent: true });
    return;
  }
  if (code === 'harness-missing') {
    toast(NEXT_STEP[code], 'info');
    navigate('hosts');
  }
}

function modeForStart(instance) {
  const modal = sheetModal();
  if (modal && modal.instId === instance.id && modal.mode) return String(modal.mode);
  return '';
}



function clearActionRecord(instanceId) {
  const modal = sheetModal();
  if (!modal || modal.instId !== instanceId) return;
  modal.extras.action = null;
}

function recordAction(kind, status, payload, instanceId) {
  const modal = sheetModal();
  if (!modal || modal.instId !== instanceId) return false;
  modal.extras.action = { kind, status, ...payload };
  return true;
}

async function runInstanceAction(kind, instance, opts = {}) {
  const label = ACTION_LABEL[kind] || kind;
  if (!instance || state.pending[instance.id]) return;
  const fn = pal && typeof pal[kind] === 'function' ? pal[kind] : null;
  if (!fn) {
    toast(`主进程未提供 pal.${kind}()，无法${label}`, 'error');
    return;
  }
  state.pending[instance.id] = kind;
  paintCards();
  repaintSheet();
  try {
    const modal = sheetModal();
    // 桌面端只发意图：`pal.start` 一律带 `--on desktop`，不指定界面时由 CLI 选桌面默认界面；
    // 用户在详情里明确选过界面才带 --mode（界面 id）。这里不读模式表、不判断哪一种界面能不能起。
    // 工作目录只对终端界面有意义；桌面端拿到的界面都是 web / window，正常不会带 --dir。
    const mode = kind === 'start' ? opts.mode ?? modeForStart(instance) : '';
    const interfaceInfo = modal && modal.extras ? modal.extras.interfaces : null;
    const chosen =
      mode && interfaceInfo && interfaceInfo.status === 'ok'
        ? usableInterfaces(interfaceInfo).find((item) => item && item.id === mode)
        : null;
    const dir =
      kind === 'start' && chosen && chosen.surface === 'terminal' && modal
        ? String(modal.startDir || '').trim()
        : '';
    const params = {};
    if (mode) params.mode = mode;
    if (dir) params.dir = dir;
    const result = Object.keys(params).length
      ? await fn.call(pal, instanceRef(instance), params)
      : await fn.call(pal, instanceRef(instance));
    normalizeResult(result, `${kind}-failed`);
    const nextStep = NEXT_STEP[normalizeError(result).code];
    toast(`${label}成功：${instance.name}`, 'success');
    clearActionRecord(instance.id);
    if (kind === 'start' && result?.url) toast(`地址：${result.url}`, 'info');
    if (nextStep) toast(nextStep, 'info');
  } catch (error) {
    const normalized = normalizeError(error);
    const nextStep = NEXT_STEP[normalized.code];
    toast(
      `${label}失败：${shortText(normalized.message)}${nextStep && !normalized.hint ? `（${nextStep}）` : ''}`,
      'error'
    );
    const recorded = recordAction(kind, 'error', {
      message: normalized.message,
      hint: normalized.hint,
      output: normalized.output
    }, instance.id);
    if (recorded) repaintSheet();
    await applyErrorNextStep(normalized, instance);
  } finally {
    delete state.pending[instance.id];
    paintCards();
    repaintSheet();
    await loadInstances({ silent: true });
  }
}

/** 更新/移除前先停止（CONTRACT §6.3「运行中先停止」）。失败则抛出，调用方进错误态。 */
async function stopBeforeWrite(instance) {
  if (!isRunning(instance.status)) return;
  if (!pal || typeof pal.stop !== 'function') throw { code: 'unsupported', message: '主进程未提供 pal.stop()' };
  const result = await pal.stop(instanceRef(instance));
  normalizeResult(result, 'stop-failed');
  await loadInstances({ silent: true });
}

/* ---------- 详情 sheet ---------- */

function sheetModal() {
  return state.modal && state.modal.kind === 'sheet' ? state.modal : null;
}

function openDetail(instance) {
  if (!instance) return;
  // 必须用 openModal 返回的 state.modal 同一个对象：openModal 会复制成新对象，
  // 若把局部对象传给 loadDetailExtras，`state.modal !== modal` 恒真，三个分区永远停在 loading。
  const modal = openModal({
    kind: 'sheet',
    instId: instance.id,
    sig: detail.sheetSignature(instance),
    mode: '',
    startDir: instance.startDir || '',
    extras: {
      health: { status: 'loading' },
      log: { status: 'loading', root: instance.root || '' },
      interfaces: { status: 'loading' },
      book: { status: 'loading' },
      bookConfirm: '',
      bookSelected: '',
      bookBusy: false,
      bookAction: null,
      bookSeq: 0,
      action: null,
      confirm: ''
    }
  });
  if (modal) loadDetailExtras(modal);
}

function sheetHtml(modal) {
  const instance = instanceById(modal.instId);
  return detail.renderSheet(buildCtx(), instance, modal);
}

/** 健康 / 日志 / 启动方式 / 任务书并行加载，谁先到先画（健康 30s 不再堵日志）。 */
async function loadDetailExtras(modal) {
  if (!modal || !modal.instId) return;
  const instance = instanceById(modal.instId);
  if (!instance) return;
  const ref = instanceRef(instance);
  const root = instance.root || '';

  // 四个请求同时发出（不是串行等待）：健康检查慢/超时不会堵住日志与任务书，谁读到就画。
  const healthTask = fetchHealth(ref).then((health) => {
    if (state.modal !== modal) return;
    modal.extras.health = health;
    paintDetailRegion('detail-health', detail.healthSection(buildCtx(), health));
  });
  const logTask = fetchLog(ref, root).then((log) => {
    if (state.modal !== modal) return;
    modal.extras.log = log;
    paintDetailRegion('detail-log', detail.logSection(buildCtx(), log));
  });
  const interfacesTask = fetchInterfaces(ref).then((interfaces) => {
    if (state.modal !== modal) return;
    modal.extras.interfaces = interfaces;
    if (!modal.mode && interfaces.status === 'ok') {
      // CLI 已给出桌面默认界面；记录里上次用过的界面可用时优先显示它
      modal.mode = selectedInterfaceId(interfaces, '', instance.launchMode);
    }
    const current = instanceById(modal.instId);
    if (current && state.modal === modal) {
      paintDetailRegion('detail-overview', detail.overviewSection(buildCtx(), current, modal));
    }
  });
  const bookTask = loadBookInto(modal);
  await Promise.all([healthTask, logTask, interfacesTask, bookTask]);
}

function paintDetailRegion(name, markup) {
  const node = els.modalRoot.querySelector(`[data-region="${name}"]`);
  if (!node || typeof markup !== 'string') return;
  const holder = document.createElement('div');
  holder.innerHTML = markup.trim();
  const next = holder.firstElementChild;
  if (next) node.replaceWith(next);
}

async function fetchHealth(ref) {
  if (!pal || typeof pal.health !== 'function') {
    return { status: 'unsupported', reason: '主进程未提供 pal.health(name)。' };
  }
  try {
    const data = await pal.health(ref);
    return { status: 'ok', data: data && typeof data === 'object' ? data : {} };
  } catch (error) {
    const normalized = normalizeError(error);
    return { status: 'error', reason: normalized.message, hint: normalized.hint };
  }
}

async function fetchLog(ref, root) {
  if (!pal || typeof pal.logTail !== 'function') {
    return { status: 'unsupported', root, reason: '主进程未提供 pal.logTail(name, lines)。' };
  }
  try {
    const result = await pal.logTail(ref, 200);
    const lines = Array.isArray(result?.lines) ? result.lines.map((line) => String(line)) : [];
    return {
      status: 'ok',
      root,
      path: result?.path ? String(result.path) : '',
      lines: lines.slice(-200),
      truncated: Boolean(result?.truncated) || lines.length > 200
    };
  } catch (error) {
    const normalized = normalizeError(error);
    return { status: 'error', root, reason: normalized.message, hint: normalized.hint };
  }
}

/** 桌面端能呈现的界面表：CLI `pal interfaces <name> --on desktop --json` 的唯一答案。 */
async function fetchInterfaces(ref) {
  if (!pal || typeof pal.interfaces !== 'function') {
    return { status: 'unsupported', interfaces: [], default: null, reason: '主进程未提供 pal.interfaces(name)。' };
  }
  try {
    const data = await pal.interfaces(ref);
    return {
      status: 'ok',
      interfaces: Array.isArray(data?.interfaces) ? data.interfaces : [],
      default: typeof data?.default === 'string' ? data.default : null
    };
  } catch (error) {
    return { status: 'error', interfaces: [], default: null, reason: normalizeError(error).message };
  }
}

async function refreshDetailHealth() {
  const modal = sheetModal();
  if (!modal) return;
  const instance = instanceById(modal.instId);
  if (!instance) return;
  modal.extras.health = { status: 'loading' };
  paintDetailRegion('detail-health', detail.healthSection(buildCtx(), modal.extras.health));
  const health = await fetchHealth(instanceRef(instance));
  if (state.modal !== modal) return;
  modal.extras.health = health;
  paintDetailRegion('detail-health', detail.healthSection(buildCtx(), health));
}

/* ---------- 详情 · 任务书 ---------- */

async function fetchBook(ref) {
  if (!pal || typeof pal.book !== 'function') {
    return { status: 'unsupported', reason: '主进程未提供 pal.book(name)。' };
  }
  try {
    const result = await pal.book(ref);
    if (!result || typeof result !== 'object') {
      return { status: 'error', reason: 'pal.book() 没有返回任务书状态。' };
    }
    if (result.exists !== true) return { status: 'ok', exists: false };
    const view =
      result.view && typeof result.view === 'object' && Array.isArray(result.view.stages)
        ? result.view
        : null;
    if (!view) return { status: 'error', reason: 'pal.book() 返回的任务书形状不对。' };
    return { status: 'ok', exists: true, view };
  } catch (error) {
    const normalized = normalizeError(error);
    return { status: 'error', reason: normalized.message, hint: normalized.hint };
  }
}

/** 读取任务书并只替换 detail-book 区域；seq 防止旧请求覆盖刷新后的新结果。 */
async function loadBookInto(modal) {
  if (!modal || !modal.instId) return;
  const instance = instanceById(modal.instId);
  if (!instance) return;
  const seq = (modal.extras.bookSeq = (modal.extras.bookSeq || 0) + 1);
  modal.extras.book = { status: 'loading' };
  paintDetailRegion('detail-book', detail.bookSection(buildCtx(), modal.extras.book, modal));
  const book = await fetchBook(instanceRef(instance));
  if (state.modal !== modal || modal.extras.bookSeq !== seq) return;
  modal.extras.book = book;
  paintDetailRegion('detail-book', detail.bookSection(buildCtx(), modal.extras.book, modal));
}

async function refreshDetailBook() {
  const modal = sheetModal();
  if (!modal || modal.extras.bookBusy) return;
  modal.extras.bookConfirm = '';
  modal.extras.bookAction = null;
  await loadBookInto(modal);
}

function pickBookTask(id) {
  const modal = sheetModal();
  if (!modal || modal.extras.bookBusy) return;
  const book = modal.extras.book;
  if (!book?.view?.stages.some((s) => s.id === id)) return;
  modal.extras.bookSelected = id;
  modal.extras.bookConfirm = '';
  modal.extras.bookAction = null;
  paintDetailRegion('detail-book', detail.bookSection(buildCtx(), book, modal));
  const panel = els.modalRoot.querySelector('[data-testid="detail-book-current"]');
  panel?.scrollIntoView({ block: 'nearest' });
}

async function copyBookTask() {
  const modal = sheetModal();
  if (!modal || modal.extras.bookBusy) return;
  const view = modal.extras.book?.view;
  const task = detail.selectedBookTask(view, modal.extras.bookSelected);
  if (!detail.canCompleteTask(view, task)) return;
  const bookArg = /^[a-z][a-z0-9-]*$/.test(view.book || '') ? ` --book ${view.book}` : '';
  try {
    await navigator.clipboard.writeText(`请协助我完成「${task.title}」。先用 pal book show ${task.id}${bookArg} --json 查看任务要求，按本包的做法和资源处理。只做这项任务，缺少材料先问我，人工确认由我决定。`);
    toast('已复制任务说明', 'success');
  } catch {
    toast('无法写入剪贴板', 'error');
  }
}

function requestBookConfirm() {
  const modal = sheetModal();
  if (!modal || modal.extras.bookBusy) return;
  const view = modal.extras.book?.view;
  const current = detail.selectedBookTask(view, modal.extras.bookSelected);
  if (!detail.canCompleteTask(view, current)) return;
  modal.extras.bookConfirm = current.id;
  modal.extras.bookAction = null;
  repaintSheet();
}

function cancelBookConfirm() {
  const modal = sheetModal();
  if (!modal || modal.extras.bookBusy) return;
  modal.extras.bookConfirm = '';
  repaintSheet();
}

function bookStageTitle(view, stageId) {
  const stages = view && Array.isArray(view.stages) ? view.stages : [];
  const hit = stages.find((stage) => stage && stage.id === stageId);
  return hit && hit.title ? String(hit.title) : stageId;
}

/** 人工确认当前步：调 pal.bookConfirm(name, stage)；失败进 detail 内统一错误块，不跳页。 */
async function confirmBookStep() {
  const modal = sheetModal();
  if (!modal || modal.extras.bookBusy) return;
  const instance = instanceById(modal.instId);
  if (!instance) return;
  const book = modal.extras.book;
  const view = book && book.status === 'ok' && book.exists ? book.view : null;
  const stageId = modal.extras.bookConfirm;
  const selected = detail.selectedBookTask(view, modal.extras.bookSelected);
  if (!stageId || stageId !== selected?.id || !detail.canCompleteTask(view, selected)) return;
  if (!pal || typeof pal.bookConfirm !== 'function') {
    modal.extras.bookAction = { status: 'error', message: '主进程未提供 pal.bookConfirm()' };
    modal.extras.bookConfirm = '';
    repaintSheet();
    return;
  }
  modal.extras.bookBusy = true;
  modal.extras.bookAction = null;
  repaintSheet();
  try {
    const result = await pal.bookConfirm(instanceRef(instance), stageId);
    normalizeResult(result, 'book-confirm-failed');
    const nextView =
      result && result.view && typeof result.view === 'object' && Array.isArray(result.view.stages)
        ? result.view
        : null;
    if (!nextView) {
      throw { code: 'parse', message: 'pal.bookConfirm() 没有返回确认后的任务书', hint: '刷新任务书再试。' };
    }
    if (state.modal === modal) {
      modal.extras.book = { status: 'ok', exists: true, view: nextView };
      modal.extras.bookSelected = '';
      modal.extras.bookConfirm = '';
      modal.extras.bookAction = null;
    }
    const unlocked = nextView.stages.filter((s) => nextView.available?.includes(s.id) && !view.available?.includes(s.id));
    toast(`已确认「${bookStageTitle(view, stageId)}」${unlocked.length ? `，可以开始${unlocked.map((s) => s.title).join('、')}` : ''}`, 'success');
  } catch (error) {
    const normalized = normalizeError(error);
    if (state.modal === modal) {
      modal.extras.bookConfirm = '';
      modal.extras.bookAction = {
        status: 'error',
        message: normalized.message,
        hint: normalized.hint,
        output: normalized.output
      };
    }
    toast(`确认失败：${shortText(normalized.message)}`, 'error');
  } finally {
    modal.extras.bookBusy = false;
    if (state.modal === modal) repaintSheet();
  }
}

async function refreshDetailLog() {
  const modal = sheetModal();
  if (!modal) return;
  const instance = instanceById(modal.instId);
  if (!instance) return;
  modal.extras.log = { status: 'loading', root: instance.root || '' };
  paintDetailRegion('detail-log', detail.logSection(buildCtx(), modal.extras.log));
  const log = await fetchLog(instanceRef(instance), instance.root || '');
  if (state.modal !== modal) return;
  modal.extras.log = log;
  paintDetailRegion('detail-log', detail.logSection(buildCtx(), log));
}

/** 整张 sheet 重画（状态/待办/确认段变了）：保持 .sheet-body 滚动位置，焦点按 testid 还回去。 */
function repaintSheet() {
  const modal = sheetModal();
  if (!modal) return;
  const body = els.modalRoot.querySelector('.sheet-body');
  const scrollTop = body ? body.scrollTop : 0;
  const active = deepActiveElement();
  const hadFocus = Boolean(active && els.modalRoot.contains(active));
  const key = hadFocus ? active.getAttribute('data-testid') || '' : '';
  renderModal();
  const nextBody = els.modalRoot.querySelector('.sheet-body');
  if (nextBody) nextBody.scrollTop = scrollTop;
  if (!hadFocus) return;
  const target = key ? findByTestid(els.modalRoot, key) : null;
  if (target && !target.disabled && target.getClientRects().length > 0) target.focus({ preventScroll: true });
  else if (active && !active.isConnected) focusFirstInModal();
  else if (!els.modalRoot.contains(document.activeElement)) focusFirstInModal();
}

function findByTestid(scope, id) {
  return [...scope.querySelectorAll('[data-testid]')].find((el) => el.getAttribute('data-testid') === id) || null;
}

function syncDetailSheet() {
  const modal = sheetModal();
  if (!modal) return;
  const instance = instanceById(modal.instId);
  if (!instance) {
    closeModal({ restoreFocus: false });
    toast('该实例已不在列表中', 'error');
    return;
  }
  if (detail.sheetSignature(instance) === modal.sig) return;
  modal.sig = detail.sheetSignature(instance);
  repaintSheet();
}

/* ---------- 更新 / 移除 ---------- */

async function confirmUpdate() {
  const modal = sheetModal();
  if (!modal) return;
  const instance = instanceById(modal.instId);
  if (!instance) return;
  // 一键更新：停 → 换文件 → 用原来的启动方式/工作目录自动起。
  // 只在更新前就运行的实例上自动起；本来停着的更新完保持停着。
  const wasRunning = isRunning(instance.status);
  const resumeMode = String(modal.mode || instance.launchMode || instance.mode || '');
  const resumeDir = String(modal.startDir || '').trim();
  modal.extras.confirm = '';
  modal.extras.action = { kind: 'update', status: 'running' };
  repaintSheet();
  try {
    await stopBeforeWrite(instance);
    if (!pal || typeof pal.update !== 'function') throw { code: 'unsupported', message: '主进程未提供 pal.update()' };
    const result = await pal.update(instanceRef(instance));
    normalizeResult(result, 'update-failed');
    // 先刷新列表拿到更新后的实例对象，再启动，避免用旧状态判定。
    await loadInstances({ silent: true });
    const fresh = instanceById(modal.instId) || instance;
    let restarted = false;
    if (wasRunning && !isRunning(fresh.status)) {
      const params = {};
      if (resumeMode) params.mode = resumeMode;
      if (resumeDir) params.dir = resumeDir;
      const startResult = await pal.start(instanceRef(fresh), params);
      normalizeResult(startResult, 'start-failed');
      restarted = true;
    }
    modal.extras.action = {
      kind: 'update',
      status: 'ok',
      message: restarted ? `已更新并重新启动 ${instance.name}` : `已更新 ${instance.name}`,
      output: typeof result?.output === 'string' ? result.output : ''
    };
    toast(restarted ? `更新完成并重启：${instance.name}` : `更新完成：${instance.name}`, 'success');
  } catch (error) {
    const normalized = normalizeError(error);
    modal.extras.action = {
      kind: 'update',
      status: 'error',
      message: normalized.message,
      hint: normalized.hint,
      output: normalized.output
    };
    toast(`更新失败：${shortText(normalized.message)}`, 'error');
  } finally {
    await loadInstances({ silent: true });
    if (state.modal === modal) repaintSheet();
  }
}

/** 自更新：确认后投递任务，应用随即退出，更新器替换完会自动重开。 */
function requestAppUpdate() {
  const u = state.appUpdate;
  if (!u || !u.available) {
    toast('当前没有可用的更新', 'info');
    return;
  }
  const count = (u.changed?.length || 0) + (u.missing?.length || 0);
  openModal({
    title: '退出并更新',
    kind: 'confirm',
    testid: 'app-update-confirm',
    body: `<p>将用本机仓库里的 PAL 代码替换当前版本（${fmt.esc(String(count))} 处），然后自动重新打开。</p>
      <p class="muted">数据目录、整合包和设置不会改动。更新期间窗口会关闭。</p>`,
    footer: `<button type="button" class="btn btn--quiet" data-action="close-modal">取消</button>
      <button type="button" class="btn btn--primary" data-action="confirm-app-update" data-testid="confirm-app-update">退出并更新</button>`,
  });
}

async function confirmAppUpdate() {
  if (!pal || typeof pal.appUpdateApply !== 'function') {
    toast('主进程不支持自动更新', 'error');
    return;
  }
  try {
    const result = await pal.appUpdateApply();
    if (result && result.reason === 'already-current') {
      closeModal({ restoreFocus: false });
      toast('已经是最新版本', 'info');
      await loadSettingsData();
      return;
    }
    // 投递成功：主进程会退出；界面停在「正在退出」直到窗口消失。
    const modal = state.modal;
    if (modal) {
      modal.body = '<p>更新已开始，PAL 即将退出并在完成后自动重新打开。</p>';
      modal.footer = '';
      renderModal();
    }
  } catch (error) {
    const normalized = normalizeError(error);
    toast(`无法开始更新：${shortText(normalized.message)}`, 'error');
    if (state.modal) {
      state.modal.body = `<p>${fmt.esc(normalized.message)}</p>${normalized.hint ? `<p class="muted">${fmt.esc(normalized.hint)}</p>` : ''}`;
      state.modal.footer = '<button type="button" class="btn btn--quiet" data-action="close-modal">关闭</button>';
      renderModal();
    }
  }
}

async function confirmRemove() {
  const modal = sheetModal();
  if (!modal) return;
  const instance = instanceById(modal.instId);
  if (!instance) return;
  modal.extras.confirm = '';
  modal.extras.action = { kind: 'remove', status: 'running' };
  repaintSheet();
  try {
    await stopBeforeWrite(instance);
    if (!pal || typeof pal.remove !== 'function') throw { code: 'unsupported', message: '主进程未提供 pal.remove()' };
    const result = await pal.remove(instanceRef(instance));
    normalizeResult(result, 'remove-failed');
    closeModal({ restoreFocus: false });
    toast(`已移除：${instance.name}`, 'success');
  } catch (error) {
    const normalized = normalizeError(error);
    const message = `移除失败：${shortText(normalized.message)}`;
    toast(message, 'error');
    if (state.modal === modal) {
      modal.extras.action = { kind: 'remove', status: 'error', message: normalized.message, hint: normalized.hint, output: normalized.output };
      repaintSheet();
    }
  } finally {
    await loadInstances({ silent: true });
  }
}

function requestUpdate() {
  const modal = sheetModal();
  if (!modal) return;
  modal.extras.confirm = 'update';
  modal.extras.action = null;
  repaintSheet();
}

function requestRemove() {
  const modal = sheetModal();
  if (!modal) return;
  modal.extras.confirm = 'remove';
  modal.extras.action = null;
  repaintSheet();
}

function cancelConfirm() {
  const modal = sheetModal();
  if (!modal) return;
  modal.extras.confirm = '';
  repaintSheet();
}

/* ---------- sheet 里的「更多」菜单 ---------- */

function closeSheetMenu({ restoreFocus = false } = {}) {
  const menu = els.modalRoot.querySelector('.sheet-menu');
  const trigger = els.modalRoot.querySelector('[data-action="toggle-sheet-menu"]');
  if (menu && !menu.hidden) menu.hidden = true;
  if (trigger) trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus && trigger) trigger.focus({ preventScroll: true });
}

function toggleSheetMenu() {
  const menu = els.modalRoot.querySelector('.sheet-menu');
  const trigger = els.modalRoot.querySelector('[data-action="toggle-sheet-menu"]');
  if (!menu || !trigger) return;
  if (!menu.hidden) {
    closeSheetMenu({ restoreFocus: true });
    return;
  }
  menu.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  if (keyboardIntent) {
    const first = menu.querySelector('[role="menuitem"]:not(:disabled)');
    if (first) first.focus();
  }
}

/* ---------- 安装页（#/install，renderer/installFlow.js） ---------- */

async function ensureInstallData() {
  const flow = await loadInstallFlow();
  const ctx = buildCtx();
  if (flow && typeof flow.ensureInstallData === 'function') return flow.ensureInstallData(ctx);
  return loadHosts();
}

async function delegateInstallPick(element) {
  const flow = await loadInstallFlow();
  if (!flow || typeof flow.installPick !== 'function') {
    toast('安装流程还没接上（renderer/installFlow.js 未提供 installPick）', 'error');
    return;
  }
  try {
    await flow.installPick(element.dataset.kind || element.dataset.field || 'directory', buildCtx());
  } catch (error) {
    toast(`选择失败：${shortText(normalizeError(error).message)}`, 'error');
  }
}

async function delegateSubmitInstall() {
  const flow = await loadInstallFlow();
  if (!flow || typeof flow.submitInstall !== 'function') {
    toast('安装流程还没接上（renderer/installFlow.js 未提供 submitInstall）', 'error');
    return;
  }
  try {
    await flow.submitInstall(buildCtx());
  } catch (error) {
    toast(`安装失败：${shortText(normalizeError(error).message)}`, 'error');
  }
}

/** 各页的「去安装」入口：预选落点、宿主与来源，再跳安装页（状态由 installFlow 持有）。 */
async function presetInstall(prefill) {
  const payload = {
    target: prefill?.target || 'managed',
    dir: prefill?.dir || '',
    host: prefill?.host || '',
    source: prefill?.source || prefill?.dir || '',
    sourceKind: prefill?.sourceKind || '',
    registry: prefill?.registry || ''
  };
  const flow = await loadInstallFlow();
  if (flow && typeof flow.preselectInstall === 'function') {
    flow.preselectInstall(payload);
  } else {
    state.installHost = payload.host;
    state.installTarget = payload;
  }
  if (state.page === 'install') await renderStage();
  else navigate('install');
}

async function installAgain() {
  const flow = await loadInstallFlow();
  if (flow && typeof flow.resetInstall === 'function') flow.resetInstall();
  if (state.page === 'install') await renderStage();
}

/* ---------- 弹层基础设施 ---------- */

function openModal(modal) {
  if (!modal || typeof modal !== 'object') return;
  // 触发元素可能在 shadow DOM 里（卡片菜单）；document.activeElement 只会给出宿主，
  // 对宿主 focus() 无效，所以取真正深层的 focused 元素，关闭时才能把焦点还回去。
  const active = deepActiveElement();
  lastFocus = active instanceof HTMLElement && active !== document.body ? active : null;
  state.modal = { kind: 'generic', title: '', body: '', footer: '', testid: 'modal', ...modal };
  renderModal();
  focusFirstInModal();
  return state.modal;
}

function closeModal(options = {}) {
  const { restoreFocus = true } = options;
  if (!state.modal) return;
  state.modal = null;
  els.modalRoot.innerHTML = '';
  if (restoreFocus && lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
  lastFocus = null;
}

function genericModalHtml(modal) {
  return `
    <div class="modal-layer" data-modal="backdrop">
      <div class="modal modal--${fmt.esc(modal.kind || 'generic')}" role="dialog" aria-modal="true"
        aria-labelledby="modalTitle" data-testid="${fmt.esc(modal.testid || 'modal')}">
        <header class="modal-head">
          <h2 id="modalTitle">${fmt.esc(modal.title || '')}</h2>
          <button type="button" class="icon-btn btn btn--quiet modal-close" data-modal="cancel"
            data-action="close-modal" data-testid="modal-close" aria-label="关闭弹层" title="关闭弹层">×</button>
        </header>
        <div class="modal-body">${modal.body || ''}</div>
        <footer class="modal-footer" data-modal-footer>${modal.footer || ''}</footer>
      </div>
    </div>`;
}

function renderModal() {
  const modal = state.modal;
  if (!modal || !els.modalRoot) {
    if (els.modalRoot) els.modalRoot.innerHTML = '';
    return;
  }
  els.modalRoot.innerHTML = modal.kind === 'sheet' ? sheetHtml(modal) : genericModalHtml(modal);
}

function modalFocusables() {
  const dialog = els.modalRoot.querySelector('[role="dialog"]');
  if (!dialog) return [];
  return [...dialog.querySelectorAll(FOCUSABLE)].filter(
    (el) => !el.disabled && el.tabIndex !== -1 && el.getClientRects().length > 0
  );
}

function focusFirstInModal() {
  const preferred = els.modalRoot.querySelector('[data-autofocus]');
  const target =
    preferred && !preferred.disabled
      ? preferred
      : modalFocusables()[0] || els.modalRoot.querySelector('[data-testid="modal-close"]');
  if (target) target.focus({ preventScroll: true });
}

function trapTab(event) {
  const items = modalFocusables();
  if (items.length === 0) {
    event.preventDefault();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = deepActiveElement();
  if (!els.modalRoot.contains(active)) {
    event.preventDefault();
    first.focus();
    return;
  }
  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

/* ---------- 事件委托 ---------- */

function onClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  const group = groupMenu();
  if (group && !group.hidden && !target.closest('#groupMenu') && !target.closest('[data-action="toggle-group"]')) {
    closeGroupMenu();
  }
  const sheetMenu = els.modalRoot.querySelector('.sheet-menu');
  if (
    sheetMenu &&
    !sheetMenu.hidden &&
    !target.closest('.sheet-menu') &&
    !target.closest('[data-action="toggle-sheet-menu"]')
  ) {
    closeSheetMenu();
  }

  const actionEl = target.closest('[data-action]');
  if (actionEl) {
    handleAction(actionEl, event).catch((error) => {
      console.error('[pal] 动作失败', actionEl.dataset.action, error);
    });
    return;
  }
  const modalEl = target.closest('[data-modal]');
  if (modalEl) handleModalClick(modalEl, event);
}

function handleModalClick(element, event) {
  const kind = element.dataset.modal;
  if (kind === 'backdrop') {
    if (event.target === element) closeModal();
    return;
  }
  if (kind === 'cancel') closeModal();
}

async function handleAction(element, event) {
  const action = element.dataset.action;
  switch (action) {
    case 'navigate':
      navigate(element.dataset.nav || element.dataset.page);
      return;
    case 'view':
      setView(element.dataset.view);
      return;
    case 'toggle-group':
      toggleGroupMenu(keyboardIntent);
      return;
    case 'set-group':
      setGroup(element.dataset.group);
      return;
    case 'create':
    case 'open-install':
      navigate('install');
      return;
    case 'refresh':
      await refreshCurrentPage();
      return;
    case 'refresh-page':
      await retryPage(element.dataset.page);
      return;
    case 'clear-filter':
      clearFilter();
      return;
    case 'filter-by-pack':
      filterByPack(element.dataset.pack);
      return;
    case 'start':
    case 'stop':
    case 'restart': {
      const instance = instanceById(element.dataset.id);
      if (instance) await runInstanceAction(action, instance);
      return;
    }
    case 'detail': {
      const instance = instanceById(element.dataset.id);
      if (instance) openDetail(instance);
      return;
    }
    case 'open-instance': {
      const instance = element.dataset.id ? instanceById(element.dataset.id) : null;
      if (instance) await openInstanceUrl(instance);
      else if (element.dataset.url) await openExternal(element.dataset.url);
      return;
    }
    case 'open-external':
      await openExternal(element.dataset.url);
      return;
    case 'open-path':
      await openPath(element.dataset.path);
      return;
    case 'reveal-logs':
      await revealLogs();
      return;
    case 'detail-refresh-health':
      await refreshDetailHealth();
      return;
    case 'detail-refresh-log':
      await refreshDetailLog();
      return;
    case 'detail-refresh-book':
      await refreshDetailBook();
      return;
    case 'detail-book-pick':
      pickBookTask(element.dataset.stageId);
      return;
    case 'detail-book-copy':
      await copyBookTask();
      return;
    case 'detail-book-confirm':
      requestBookConfirm();
      return;
    case 'detail-book-confirm-cancel':
      cancelBookConfirm();
      return;
    case 'confirm-book':
      await confirmBookStep();
      return;
    case 'detail-open-url': {
      const instance = instanceById(element.dataset.id);
      if (instance) await openInstanceUrl(instance);
      return;
    }
    case 'detail-open-path': {
      const instance = instanceById(element.dataset.id);
      await openPath(instance?.root || instance?.home || element.dataset.path);
      return;
    }
    case 'detail-open-log': {
      const modal = sheetModal();
      const path = element.dataset.path || modal?.extras?.log?.path || '';
      if (!path) {
        toast('还没有日志文件路径，先刷新日志', 'info');
        return;
      }
      await openPath(path);
      return;
    }
    case 'detail-focus-log': {
      const section = els.modalRoot.querySelector('[data-testid="detail-log"]');
      if (section) section.scrollIntoView({ block: 'nearest' });
      const refresh = els.modalRoot.querySelector('[data-testid="detail-log-refresh"]');
      if (refresh) refresh.focus({ preventScroll: true });
      return;
    }
    case 'detail-set-mode':
      // <select data-action="detail-set-mode"> 的变更在 onChange 里记；点击本身不做事。
      return;
    case 'detail-update':
      requestUpdate();
      return;
    case 'detail-remove':
      requestRemove();
      return;
    case 'confirm-update':
      await confirmUpdate();
      return;
    case 'confirm-remove':
      await confirmRemove();
      return;
    case 'check-update':
      await loadSettingsData();
      return;
    case 'request-app-update':
      requestAppUpdate();
      return;
    case 'confirm-app-update':
      await confirmAppUpdate();
      return;
    case 'cancel-confirm':
      cancelConfirm();
      return;
    case 'toggle-sheet-menu':
      toggleSheetMenu();
      return;
    case 'close-modal':
      closeModal();
      return;
    case 'set-theme':
      setTheme(element.dataset.value ?? element.value);
      return;
    case 'install-pick':
      await delegateInstallPick(element);
      return;
    case 'submit-install':
    case 'install-submit':
      await delegateSubmitInstall();
      return;
    case 'install-again':
      await installAgain();
      return;
    case 'install-to-host':
      await presetInstall({ target: 'managed', host: element.dataset.host || '' });
      return;
    case 'install-from-registry':
      // 整合包页/空状态的入口：预选「仓库」来源直接跳安装页，仓库与包留给安装页的两级下拉。
      await presetInstall({ target: 'managed', sourceKind: 'registry' });
      return;
    case 'install-project':
      await presetInstall({
        target: 'project',
        dir: element.dataset.dir || '',
        host: element.dataset.host || '',
        source: element.dataset.dir || ''
      });
      return;
    case 'adopt-candidate':
      await adoptCandidate(element.dataset.dir || '', element.dataset.host || '');
      return;
    case 'probe-hosts':
      await probeHosts();
      return;
    case 'pick-project-dir':
      await pickProjectDir();
      return;
    case 'scan-project':
      await scanProject(element.dataset.dir);
      return;
    case 'window-minimize':
      await windowAction('minimize');
      return;
    case 'window-maximize':
      await windowAction('maximize');
      return;
    case 'window-close':
      await windowAction('close');
      return;
    default:
      console.warn('[pal] 未处理的 data-action:', action);
  }
}

function setView(view) {
  const value = String(view || '');
  if (!value || state.view === value) return;
  state.view = value;
  els.stage.querySelectorAll('[data-action="view"]').forEach((button) => {
    const active = button.dataset.view === value;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  refreshListRegion();
}

function filterByPack(pack) {
  const value = String(pack || '').trim();
  if (!value) return;
  applyFilter(value);
  if (state.page !== 'instances') navigate('instances');
}

function applyFilter(value) {
  state.filter = String(value ?? '');
  if (state.page !== 'instances') return;
  const input = els.stage.querySelector('#filter, [data-testid="instance-search"]');
  if (input && input.value !== state.filter) input.value = state.filter;
  syncToolbar();
  refreshListRegion();
}

function clearFilter() {
  applyFilter('');
  const input = els.stage.querySelector('#filter, [data-testid="instance-search"]');
  if (input) input.focus();
}

/* ---------- 分组菜单（「按宿主 / 按状态 / 不分组」） ---------- */

const GROUP_VALUES = new Set(['harness', 'status', 'none']);
const GROUP_LABELS = { harness: '按宿主', status: '按状态', none: '不分组' };

function trackInputIntent() {
  document.addEventListener(
    'pointerdown',
    () => {
      keyboardIntent = false;
    },
    true
  );
  document.addEventListener(
    'keydown',
    (event) => {
      if (['Tab', 'Enter', ' ', 'Spacebar', 'ArrowDown', 'ArrowUp'].includes(event.key)) keyboardIntent = true;
    },
    true
  );
}

function groupMenu() {
  return els.stage ? els.stage.querySelector('#groupMenu, [data-testid="group-menu"]') : null;
}

function groupTrigger() {
  return els.stage ? els.stage.querySelector('[data-action="toggle-group"]') : null;
}

function toggleGroupMenu(focusFirst = false) {
  const menu = groupMenu();
  const button = groupTrigger();
  if (!menu || !button) return;
  if (!menu.hidden) {
    closeGroupMenu({ restoreFocus: true });
    return;
  }
  menu.hidden = false;
  button.setAttribute('aria-expanded', 'true');
  if (focusFirst) {
    const checked = menu.querySelector('[aria-checked="true"]') || menu.querySelector('.menu-item');
    checked?.focus();
  }
}

function closeGroupMenu({ restoreFocus = false } = {}) {
  const menu = groupMenu();
  const button = groupTrigger();
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  button?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) button?.focus();
}

function setGroup(value) {
  if (!GROUP_VALUES.has(value)) return;
  state.group = value;
  // 工具栏只在整页渲染时更新，所以这里把触发按钮的当前值就地改掉（菜单随列表一起刷新）。
  const trigger = groupTrigger();
  const label = GROUP_LABELS[value] || '';
  if (trigger) {
    trigger.setAttribute('aria-label', `分组方式：${label}`);
    trigger.setAttribute('title', '分组方式');
    const text = trigger.querySelector('span');
    if (text) text.textContent = label;
  }
  groupMenu()
    ?.querySelectorAll('.menu-item')
    .forEach((item) => {
      const active = item.dataset.group === value;
      item.setAttribute('aria-checked', String(active));
      const check = item.querySelector('.menu-check');
      if (check) check.textContent = active ? '✓' : '';
    });
  closeGroupMenu({ restoreFocus: true });
  refreshListRegion();
}

/* ---------- 输入 / 提交 ---------- */

function onInput(event) {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  if (target.matches('[data-action="detail-start-dir"]')) {
    const modal = sheetModal();
    if (modal) modal.startDir = target.value;
    return;
  }
  if (!target.matches('[data-field="filter"], [data-testid="instance-search"]')) return;
  state.filter = target.value;
  syncToolbar();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (state.page === 'instances') refreshListRegion();
  }, SEARCH_DEBOUNCE_MS);
}

function onChange(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.matches('[data-action="detail-set-mode"]')) {
    const modal = sheetModal();
    if (modal) {
      modal.mode = target.value || '';
      // 切模式会改变「工作目录」行是否可用（tui 可填 / app、web 不可填），重绘一次让 UI 跟上。
      repaintSheet();
    }
  }
}

function onSubmit(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const isInstallForm =
    target.matches('form') &&
    (target.dataset.form === 'install' || Boolean(target.querySelector?.('[data-testid="install-submit"]')));
  if (!isInstallForm) return;
  // 回车提交也要走 installFlow；页面不刷新。
  event.preventDefault();
  if (state.page === 'install') {
    delegateSubmitInstall().catch((error) => console.error('[pal] 安装提交失败', error));
  }
}

function onCardAction(event) {
  const data = event.detail || {};
  const instance = instanceById(data.id);
  if (!instance) return;
  switch (data.action) {
    case 'start':
    case 'stop':
    case 'restart':
      runInstanceAction(data.action, instance);
      return;
    case 'open':
      openInstanceUrl(instance);
      return;
    case 'detail':
      openDetail(instance);
      return;
    default:
      console.warn('[pal] 未处理的 card-action:', data.action);
  }
}

function onKeydown(event) {
  // 输入法组合期间不抢 Esc / 快捷键，避免取消组字时误关弹层。
  if (event.isComposing) return;

  // 搜索框 Esc：清空筛选（§6.2），不清空就不抢。
  const target = event.target;
  const isSearch =
    target instanceof Element && target.matches('#filter, [data-testid="instance-search"]');
  if (event.key === 'Escape' && isSearch && state.filter) {
    event.preventDefault();
    clearFilter();
    return;
  }

  if (event.key === 'Escape') {
    const sheetMenu = els.modalRoot.querySelector('.sheet-menu');
    if (sheetMenu && !sheetMenu.hidden) {
      event.preventDefault();
      closeSheetMenu({ restoreFocus: true });
      return;
    }
    const menu = groupMenu();
    if (menu && !menu.hidden) {
      event.preventDefault();
      closeGroupMenu({ restoreFocus: true });
      return;
    }
    if (state.modal) {
      event.preventDefault();
      closeModal();
    }
    return;
  }

  // 分组菜单：Tab 出去就关（不阻止默认 Tab 行为）。
  const menu = groupMenu();
  if (menu && !menu.hidden && menu.contains(target)) {
    if (event.key === 'Tab') {
      closeGroupMenu();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = [...menu.querySelectorAll('.menu-item')];
      const index = items.indexOf(target);
      if (items.length) {
        event.preventDefault();
        const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items[next].focus();
      }
      return;
    }
  }

  if (event.key === 'Tab' && state.modal) {
    trapTab(event);
    return;
  }

  // 设置页主题单选组：ArrowLeft/Right/Home/End 在选项间移动并选中（重画后靠焦点描述还焦）。
  const themeRadio = target instanceof Element ? target.closest('[data-action="set-theme"][role="radio"]') : null;
  if (themeRadio && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
    const group = [...els.stage.querySelectorAll('[data-action="set-theme"][role="radio"]')];
    const index = group.indexOf(themeRadio);
    if (group.length && index >= 0) {
      event.preventDefault();
      let next = index;
      if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = group.length - 1;
      else next = (index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) + group.length) % group.length;
      group[next].focus();
      group[next].click();
      return;
    }
  }

  const sheetMenu = els.modalRoot.querySelector('.sheet-menu');
  if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && sheetMenu && sheetMenu.contains(target)) {
    const items = [...sheetMenu.querySelectorAll('[role="menuitem"]:not(:disabled)')];
    const index = items.indexOf(target);
    if (items.length && index >= 0) {
      event.preventDefault();
      const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next].focus();
      return;
    }
  }

  if (event.key === '/' && !state.modal && state.page === 'instances' && !isTyping(target)) {
    const input = els.stage.querySelector('#filter, [data-testid="instance-search"]');
    if (input) {
      event.preventDefault();
      input.focus();
    }
  }
}

function onFocusIn(event) {
  // 分组菜单/详情菜单：焦点离开菜单（Tab 或点到别处）就关闭（§7）。
  const menu = groupMenu();
  if (menu && !menu.hidden && !menu.contains(event.target)) {
    const trigger = groupTrigger();
    if (!trigger || !trigger.contains(event.target)) closeGroupMenu();
  }
  const sheetMenu = els.modalRoot.querySelector('.sheet-menu');
  if (sheetMenu && !sheetMenu.hidden) {
    const trigger = els.modalRoot.querySelector('[data-action="toggle-sheet-menu"]');
    if (!sheetMenu.contains(event.target) && !(trigger && trigger.contains(event.target))) closeSheetMenu();
  }
  if (!state.modal) return;
  if (els.modalRoot.contains(event.target)) return;
  // 弹层打开时焦点不允许落到背景。
  focusFirstInModal();
}

function isTyping(target) {
  const tag = target?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target?.isContentEditable);
}

/* ---------- 其余 IPC 动作 ---------- */

async function openInstanceUrl(instance) {
  if (!instance.url) {
    toast('实例没有可打开的服务地址（可能未运行）', 'info');
    return;
  }
  await openExternal(instance.url);
}

async function openExternal(url) {
  if (!url) return;
  if (!pal || typeof pal.openExternal !== 'function') {
    toast('主进程未提供 pal.openExternal()', 'error');
    return;
  }
  try {
    await pal.openExternal(String(url));
  } catch (error) {
    toast(`打开链接失败：${shortText(normalizeError(error).message)}`, 'error');
  }
}

async function openPath(path) {
  if (!path) {
    toast('没有可打开的路径', 'info');
    return;
  }
  if (!pal || typeof pal.openPath !== 'function') {
    toast('主进程未提供 pal.openPath()', 'error');
    return;
  }
  try {
    await pal.openPath(String(path));
  } catch (error) {
    toast(`打开目录失败：${shortText(normalizeError(error).message)}`, 'error');
  }
}

async function revealLogs() {
  if (!pal || typeof pal.revealLogs !== 'function') {
    toast('主进程未提供 pal.revealLogs()', 'error');
    return;
  }
  try {
    await pal.revealLogs();
  } catch (error) {
    toast(`打开日志目录失败：${shortText(normalizeError(error).message)}`, 'error');
  }
}

/* ---------- 项目 / 宿主动作 ---------- */

async function adoptCandidate(dir, host) {
  const target = String(dir || '').trim();
  if (!target) {
    toast('先选择一个项目目录', 'error');
    return;
  }
  if (!pal || typeof pal.adopt !== 'function') {
    toast('主进程未提供 pal.adopt()', 'error');
    return;
  }
  try {
    const result = await pal.adopt(target, host ? { host } : {});
    normalizeResult(result, 'adopt-failed');
    toast(`已接管：${target}`, 'success');
  } catch (error) {
    toast(`接管失败：${shortText(normalizeError(error).message)}`, 'error');
  }
  await loadInstances({ silent: true });
  if (state.page === 'projects') await renderStage();
}

async function probeHosts() {
  if (state.loading) return;
  state.loading = true;
  state.errors.hosts = null;
  if (state.page === 'hosts') await renderStage();
  try {
    await loadHosts({ render: false });
  } finally {
    state.loading = false;
    if (state.page === 'hosts') await renderStage();
  }
}

async function pickProjectDir() {
  if (!pal || typeof pal.pickDirectory !== 'function') {
    toast('主进程未提供 pal.pickDirectory()', 'error');
    return null;
  }
  try {
    const dir = await pal.pickDirectory({ title: '选择项目目录' });
    if (!dir) return null;
    const target = String(dir);
    state.project = { dir: target, candidates: [], summary: '', problems: [], scanning: false };
    state.errors.projects = null;
    if (state.page === 'projects') {
      state.loading = true;
      await renderStage();
      try {
        await scanProject(target);
      } finally {
        state.loading = false;
      }
      if (state.page === 'projects') await renderStage();
    }
    return target;
  } catch (error) {
    const normalized = normalizeError(error);
    state.errors.projects = normalized;
    toast(`选择目录失败：${shortText(normalized.message)}`, 'error');
    return null;
  }
}

async function scanProject(dir) {
  const target = String(dir || state.project?.dir || '').trim();
  if (!target) {
    toast('先选择一个项目目录', 'error');
    return null;
  }
  if (!pal || typeof pal.scanProject !== 'function') {
    const error = { code: 'unsupported', message: '主进程未提供 pal.scanProject()', hint: 'CONTRACT §4 要求 scanProject(dir)。' };
    state.errors.projects = error;
    state.project = { ...(state.project || {}), dir: target, candidates: [], summary: '', problems: [], error };
    if (state.page === 'projects') await renderStage();
    toast('主进程未提供 pal.scanProject()', 'error');
    return null;
  }
  try {
    const result = await pal.scanProject(target);
    state.project = {
      dir: target,
      candidates: Array.isArray(result?.candidates) ? result.candidates : [],
      summary: result?.summary ?? '',
      problems: Array.isArray(result?.problems) ? result.problems : [],
      error: null
    };
    state.errors.projects = null;
    if (state.page === 'projects') await renderStage();
    return state.project;
  } catch (error) {
    const normalized = normalizeError(error);
    state.project = { ...(state.project || {}), dir: target, candidates: [], summary: '', problems: [], error: normalized };
    state.errors.projects = normalized;
    if (state.page === 'projects') await renderStage();
    toast(`扫描失败：${shortText(normalized.message)}`, 'error');
    return null;
  }
}

async function windowAction(kind) {
  const fn = pal && typeof pal[kind] === 'function' ? pal[kind] : null;
  if (!fn) {
    toast('主进程未提供窗口控制接口', 'error');
    return;
  }
  try {
    await fn.call(pal);
  } catch (error) {
    // 关窗后 Promise 可能因窗口销毁而 reject，不是用户可见错误。
    console.warn('[pal] 窗口操作失败', kind, error);
  }
}

function wireWindowButtons() {
  document.querySelectorAll('[data-action^="window-"]').forEach((button) => {
    const kind = button.dataset.action.slice('window-'.length);
    if (!pal || typeof pal[kind] !== 'function') {
      button.disabled = true;
      button.title = '主进程未提供窗口控制接口';
    }
  });
}

/* ---------- 轮询 ---------- */

function syncPolling() {
  const shouldPoll = state.page === 'instances' && document.visibilityState === 'visible';
  if (shouldPoll && !pollTimer) {
    pollTimer = setInterval(() => {
      if (state.page === 'instances' && document.visibilityState === 'visible') loadInstances({ silent: true });
    }, POLL_MS);
  } else if (!shouldPoll && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/* ---------- toast ---------- */

function toast(message, tone = 'info') {
  if (!els.toastRoot) return;
  const node = document.createElement('div');
  const modifier = tone === 'error' ? ' toast--error' : tone === 'success' ? ' toast--ok' : '';
  node.className = `toast${modifier}`;
  node.dataset.testid = 'toast';
  node.dataset.tone = tone;
  node.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  node.innerHTML = `<span>${fmt.esc(message)}</span><button type="button" class="toast-close" aria-label="关闭提示" title="关闭提示">×</button>`;
  const close = () => {
    clearTimeout(timer);
    node.remove();
  };
  const timer = setTimeout(close, tone === 'error' ? 7000 : 4200);
  node.querySelector('button')?.addEventListener('click', close);
  els.toastRoot.append(node);
  while (els.toastRoot.children.length > 3) els.toastRoot.firstElementChild.remove();
}

/* ---------- 错误归一 ---------- */

function normalizeError(error) {
  if (!error) return { code: 'unknown', message: '未知错误' };
  if (typeof error === 'string') return { code: 'unknown', message: error };
  return {
    code: String(error.code || error.name || 'unknown'),
    message: String(error.message || error.reason || '未知错误'),
    hint: error.hint ? String(error.hint) : undefined,
    output: typeof error.output === 'string' ? error.output : undefined
  };
}

function palMissingError() {
  return {
    code: 'pal-missing',
    message: '找不到 window.pal：主进程接口没有注入。',
    hint: '确认 preload.js 暴露了 window.pal，并从 Electron 启动应用（不要在普通浏览器里直接打开 index.html）。'
  };
}

/* ---------- 启动 ---------- */

function boot() {
  if (!pal) state.error = palMissingError();
  initTheme();
  wireWindowButtons();
  trackInputIntent();
  els.dock?.addEventListener('navigate', (event) => {
    const page = event.detail?.id;
    if (ROUTES.includes(page)) navigate(page);
  });
  document.addEventListener('click', onClick);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  document.addEventListener('submit', onSubmit);
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('card-action', onCardAction);
  document.addEventListener('focusin', onFocusIn);
  document.addEventListener('visibilitychange', syncPolling);

  const initial = readHash();
  if (location.hash !== `#/${initial}`) history.replaceState(null, '', `#/${initial}`);
  goPage(initial);
  // 后台预探测宿主：宿主页与安装页都要这份数据，先拿好，进页面就不用等。
  loadHosts({ render: false }).catch(() => {});
}

boot();
