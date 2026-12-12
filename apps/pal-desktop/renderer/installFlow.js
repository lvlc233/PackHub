// 安装页（#/install）的页面与流程：CONTRACT-v3 §6.4。
//
// 为什么状态在这里而不在 state.js：安装是一次跨越路由的进行中动作。
// flow 与 draft 是模块级单例 —— 离开安装页再回来不丢、running 时 submitInstall() 直接返回、
// 完成后回执还在；app.js 只做两件事：把 #/install 交给 renderInstall(ctx)，把
// data-action="install-pick|submit-install" 转给本模块（install-again 由本模块自己委托）。
//
// 页面里会变的东西（「会发生什么」卡、条件字段、提交按钮、错误块、输出）都由 syncDom() 就地更新，
// 不整页重画：宿主探测完成、用户改选择、安装推进都不能抢走输入框焦点或已输入的内容。
//
// 唯一的数据来源：
// - 宿主：ctx.state.hosts（app.js 已探测）→ 没有时 ensureInstallData() 调一次 pal.hosts()
// - 默认位置：ctx.state.dataHome.path
// - 回执：pal.install() 的 CLI 输出（`✓ 名称` / 路径 / `pack 名@版本` / `next:`）+ 一次 pal.list() 补宿主

import { HARNESS_ORDER, harnessLabel } from './state.js';
import { icon } from './components/icons.js';
import { alertBlock, button, kvRows, pageHead, resolveEsc, statusPill } from './components/html.js';

/* ---------- 模块级状态（路由切换不重置） ---------- */

const DEFAULT_DRAFT = { target: 'managed', sourceKind: 'local', source: '', dir: '', host: '', name: '', registry: '' };

const TARGETS = ['managed', 'attached', 'project'];
const SOURCE_KINDS = ['local', 'phub', 'registry'];
const FORM_FIELDS = ['target', 'sourceKind', 'source', 'dir', 'host', 'name', 'registry'];
const TARGET_LABEL = { managed: 'PAL 数据目录', attached: '指定目录', project: '项目目录' };

// installPick(kind) 的入口名：app.js 传 data-kind，缺省（'directory'/'dir'）按来源目录处理。
const PICK_KIND = {
  directory: 'source-dir',
  dir: 'source-dir',
  'source-dir': 'source-dir',
  file: 'source-file',
  'source-file': 'source-file',
  target: 'target-dir',
  'target-dir': 'target-dir'
};

let draft = { ...DEFAULT_DRAFT };
let flow = { status: 'idle', output: '', error: null, receipt: null, startedAt: 0 };
let lastCtx = null;
let hostsCache = [];
let hostLoadError = null;
let dataHomeCache = null;
let hostsInflight = null;
let registryCache = [];
let registriesInflight = null;
let registryPackCache = [];
let registryPacksInflight = null;
let bound = false;

/* ---------- 转义 / 上下文工具 ---------- */

function esc(value) {
  return resolveEsc(lastCtx)(value);
}

function palOf(ctx) {
  return (ctx && ctx.pal) || (typeof window !== 'undefined' ? window.pal : null) || null;
}

function toast(ctx, message, tone) {
  try {
    if (ctx && ctx.actions && typeof ctx.actions.toast === 'function') ctx.actions.toast(message, tone);
  } catch {
    /* toast 失败不影响安装本身 */
  }
}

function onInstallPage() {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector('[data-page="install"]'));
}

function installRoot() {
  if (typeof document === 'undefined') return null;
  return document.querySelector('[data-page="install"]');
}

function mirror(ctx) {
  if (ctx && ctx.state && typeof ctx.state === 'object') ctx.state.install = flow;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ---------- 宿主列表 ---------- */

function hostId(host) {
  const record = host && typeof host === 'object' ? host : {};
  return String(record.id || record.harness || '');
}

function hostsOf(ctx) {
  const fromState = ctx && ctx.state && Array.isArray(ctx.state.hosts) ? ctx.state.hosts : [];
  const list = fromState.length ? fromState : hostsCache;
  return list.filter((host) => host && typeof host === 'object' && hostId(host));
}

function usableHosts(ctx) {
  return hostsOf(ctx).filter((host) => host.available !== false);
}

function hostError(ctx) {
  return (ctx && ctx.state && ctx.state.errors && ctx.state.errors.hosts) || hostLoadError;
}

function dataHomePath(ctx) {
  const home = ctx && ctx.state ? ctx.state.dataHome : null;
  const path = home && typeof home === 'object' ? String(home.path || '') : '';
  return path || (dataHomeCache && dataHomeCache.path ? String(dataHomeCache.path) : '');
}

/** 当前生效的宿主：已选且可用 → 保持；否则先到先得，没有可用宿主时是空串。 */
function effectiveHost(ctx) {
  const available = usableHosts(ctx).map(hostId);
  if (draft.host && available.includes(draft.host)) return draft.host;
  return available[0] || '';
}

/* ---------- 选择项与提示 ---------- */

function normalizeTarget(value) {
  const key = String(value ?? '').trim();
  return TARGETS.includes(key) ? key : '';
}

function normalizeSourceKind(value) {
  const key = String(value ?? '').trim();
  return SOURCE_KINDS.includes(key) ? key : '';
}

function normalizePickKind(kind) {
  const key = String(kind ?? '').trim();
  return PICK_KIND[key] || (PICK_KIND[key.toLowerCase()] || 'source-dir');
}

function dirLabel() {
  return draft.target === 'project' ? '项目目录' : '指定目录';
}

function dirPlaceholder() {
  return draft.target === 'project' ? 'C:\\work\\my-project' : 'C:\\pal-instances\\doc-review';
}

function dirHint() {
  return draft.target === 'project'
    ? '装进这个项目目录；项目页也能装到同一个目录。'
    : '实例落在这个目录里；移除实例时目录保留。';
}

function pickTitle(kind) {
  if (kind === 'source-file') return '选择 .phub 整合包文件';
  if (kind === 'target-dir') return draft.target === 'project' ? '选择项目目录' : '选择实例目录';
  return '选择整合包目录';
}

function sourcePlaceholder() {
  // 占位文案只提示格式，不写成看起来像真实包的例子（避免被当成已填的真实值）。
  if (draft.sourceKind === 'registry') return '先在上方选仓库，再选里面的包';
  if (draft.sourceKind === 'phub') return '选择 .phub 文件…';
  return '选择整合包目录…';
}

function sourceHint() {
  if (draft.sourceKind === 'registry') return '从已配置仓库里选一个包；仓库没登记时先到设置里添加。';
  if (draft.sourceKind === 'phub') return '选一个 .phub 整合包文件。';
  return '选一个含 packhub.yaml 的整合包目录。';
}

function defaultHomeLine(ctx) {
  const path = dataHomePath(ctx);
  return path
    ? `默认位置：<span class="mono">${esc(path)}</span>`
    : '默认位置：PAL 数据目录（首次安装时创建）';
}

/** 宿主提示：可用 / 探测失败 / 没有可用宿主，三种说法分开；「去宿主页」始终在。 */
function hostHint(ctx) {
  const link = `<button type="button" class="link" data-action="navigate" data-page="hosts">去宿主页</button>`;
  const list = hostsOf(ctx);
  const error = hostError(ctx);
  if (!list.length) {
    return error
      ? `宿主探测失败：${esc(errorText(error))}。${link}`
      : `正在探测宿主… ${link}`;
  }
  const usable = usableHosts(ctx);
  if (!usable.length) {
    const reasons = list
      .map((host) => `${esc(harnessLabel(hostId(host)))}：${esc(String(host.reason || host.probeError || '未检测到命令'))}`)
      .join('；');
    return `没有可用宿主。先到宿主页安装宿主。${link}<br />${reasons}`;
  }
  const selected = effectiveHost(ctx);
  const host = list.find((item) => hostId(item) === selected);
  const version = host && host.version ? ` ${esc(String(host.version))}` : '';
  const missing = list.length - usable.length;
  const note = missing > 0 ? `另有 ${missing} 个宿主不可用。` : '';
  return `${esc(harnessLabel(selected))}${version}${note ? ` ${esc(note)}` : ''} ${link}`;
}

function errorText(error) {
  if (!error) return '';
  if (typeof error === 'string') return error;
  return String(error.message || error.reason || error.code || '未知原因');
}

function baseName(path) {
  const text = String(path ?? '');
  const parts = text.split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : text;
}

/* ---------- 表单片段 ---------- */

function radio(field, value, label) {
  const checked = draft[field] === value ? ' checked' : '';
  return `<label class="segmented-item"><input type="radio" name="install-${esc(field)}" value="${esc(value)}"
    data-field="${esc(field)}" data-testid="install-${esc(field === 'target' ? 'target' : 'source')}-${esc(value)}"${checked} /><span>${esc(label)}</span></label>`;
}

function hostOptions(ctx) {
  const list = hostsOf(ctx);
  if (!list.length) {
    return `<option value="" selected disabled>${hostError(ctx) ? '宿主探测失败' : '正在探测宿主…'}</option>`;
  }
  const order = (host) => {
    const index = HARNESS_ORDER.indexOf(hostId(host));
    return index === -1 ? HARNESS_ORDER.length : index;
  };
  const sorted = [...list].sort((a, b) => order(a) - order(b));
  const selected = effectiveHost(ctx);
  const options = sorted
    .map((host) => {
      const id = hostId(host);
      const unavailable = host.available === false;
      const label = `${harnessLabel(id)}${unavailable ? '（不可用）' : ''}`;
      const selectedAttr = id === selected ? ' selected' : '';
      return `<option value="${esc(id)}"${selectedAttr}${unavailable ? ' disabled' : ''}>${esc(label)}</option>`;
    })
    .join('');
  const placeholder = selected
    ? ''
    : `<option value="" selected disabled>${usableHosts(ctx).length ? '选择宿主' : '没有可用宿主'}</option>`;
  return placeholder + options;
}

function submitState(ctx) {
  if (flow.status === 'running') {
    return { label: '安装中…', disabled: true, reason: '安装进行中，完成前不能重复提交' };
  }
  if (flow.status === 'done') {
    return { label: '安装完成', disabled: true, reason: '这次安装已完成；要再装一个用右侧回执里的「再装一个」' };
  }
  const list = hostsOf(ctx);
  if (!list.length) {
    return {
      label: '安装',
      disabled: true,
      reason: hostError(ctx) ? '宿主探测失败：先到宿主页重新探测' : '还在探测宿主'
    };
  }
  if (!usableHosts(ctx).length) {
    return { label: '安装', disabled: true, reason: '没有可用宿主：先到宿主页安装宿主' };
  }
  if (flow.status === 'error') return { label: '重试安装', disabled: false, reason: '' };
  return { label: '安装', disabled: false, reason: '' };
}

/* ---------- 右侧唯一的卡：会发生什么 / 安装回执 ---------- */

function whatHappensCard(ctx) {
  const target = draft.target;
  const dir = draft.dir.trim();

  let whereValue;
  let whereHint;
  if (target === 'managed') {
    const path = dataHomePath(ctx);
    whereValue = 'PAL 数据目录';
    whereHint = path || '安装时按数据目录创建实例目录';
  } else if (target === 'attached') {
    whereValue = dir ? esc(dir) : '还没选目录';
    whereHint = dir ? '实例落在这个目录里' : '选一个已有目录';
  } else {
    whereValue = dir ? esc(dir) : '还没选项目目录';
    whereHint = dir ? '装进这个项目目录' : '选一个项目目录';
  }

  let whatValue;
  let whatHint;
  if (draft.sourceKind === 'registry') {
    whatValue = draft.source.trim()
      ? `${esc(draft.source.trim())}${draft.registry ? `<br><span class="muted">来自 ${esc(draft.registry)}</span>` : ''}`
      : '还没选包';
    whatHint = '仓库里的包';
  } else if (draft.sourceKind === 'phub') {
    whatValue = draft.source.trim() ? esc(baseName(draft.source)) : '还没选文件';
    whatHint = '.phub 整合包文件';
  } else {
    whatValue = draft.source.trim() ? esc(draft.source.trim()) : '还没选目录';
    whatHint = '含 packhub.yaml 的整合包目录';
  }

  const host = effectiveHost(ctx);
  const steps = [
    draft.sourceKind === 'registry' ? '从 registry 解析整合包' : '读取来源里的整合包',
    target === 'managed' ? '写入 PAL 数据目录' : target === 'project' ? '写入项目目录' : '写入指定目录',
    host ? `交给 ${harnessLabel(host)}` : '先选宿主'
  ];

  return `<h2>会发生什么</h2>
    ${kvRows([
      { label: '装到哪', value: whereValue, hint: whereHint },
      { label: '装什么', value: whatValue, hint: whatHint },
      { label: '下一步', value: `完成回执里可以启动`, hint: '' }
    ])}
    <ol class="install-steps">${steps.map((step) => `<li class="install-step">${esc(step)}</li>`).join('')}</ol>`;
}

function receiptCard(ctx) {
  const receipt = flow.receipt || {};
  const name = receipt.name || '—';
  const root = receipt.root || '';
  const rows = kvRows([
    { label: '名称', value: esc(name) },
    { label: '位置', value: root ? esc(root) : '—', mono: true, hint: TARGET_LABEL[receipt.target] || '' },
    { label: '包', value: receipt.pack ? esc(receipt.pack) : '—', mono: true },
    { label: '宿主', value: receipt.harness ? esc(harnessLabel(receipt.harness)) : '—' }
  ]);
  const start = receipt.id
    ? button({
        label: `${icon('play', 15)}<span>启动</span>`,
        action: 'start',
        id: receipt.id,
        kind: 'primary',
        testid: 'install-receipt-start'
      })
    : button({
        label: `${icon('play', 15)}<span>启动</span>`,
        action: 'start',
        kind: 'primary',
        disabled: true,
        reason: '没有拿到实例 ID：刷新实例列表后再启动',
        testid: 'install-receipt-start'
      });
  const open = root
    ? button({
        label: `${icon('folder', 15)}<span>打开目录</span>`,
        action: 'open-path',
        path: root,
        kind: 'quiet',
        testid: 'install-receipt-open'
      })
    : button({
        label: '打开目录',
        action: 'open-path',
        kind: 'quiet',
        disabled: true,
        reason: '输出里没有位置',
        testid: 'install-receipt-open'
      });
  const again = `<button type="button" class="btn btn--quiet" data-action="install-again"
    data-testid="install-again">再装一个</button>`;
  return `<h2>安装完成</h2>${rows}<div class="form-actions">${start}${open}${again}</div>`;
}

function cardHtml(ctx) {
  return flow.status === 'done' && flow.receipt ? receiptCard(ctx) : whatHappensCard(ctx);
}

/* ---------- 错误块（失败必须给下一步） ---------- */

const NEXT_STEP = {
  'harness-missing': { text: '这个宿主没装好或找不到；到宿主页看原因。', hosts: true, logs: false },
  'pal-missing': { text: '找不到 PAL 命令行；在设置里确认 PAL 路径后重试。', hosts: false, logs: false },
  timeout: { text: '命令超过 180 秒没有返回；可以重试，输出保留在上面。', hosts: false, logs: true },
  busy: { text: '另一个 PAL 操作正在进行；等它结束后重试。', hosts: false, logs: false },
  'not-found': { text: '来源里没有找到整合包；检查路径或换一个来源。', hosts: false, logs: false },
  'invalid-input': { text: '来源或参数不合规；按输出里的提示改一下再重试。', hosts: false, logs: false },
  'install-failed': { text: '安装没有完成；输出保留在上面，可以重试。', hosts: false, logs: true },
  default: { text: '安装没有完成；输出保留在上面，可以重试。', hosts: false, logs: true }
};

function errorHtml(ctx) {
  if (flow.status !== 'error' || !flow.error) return '';
  const next = NEXT_STEP[flow.error.code] || NEXT_STEP.default;
  const body = [flow.error.message, flow.error.hint, next.text].filter(Boolean).map((part) => esc(part)).join(' ');
  const actions = [];
  if (next.hosts) {
    actions.push(
      button({ label: '去宿主页', action: 'navigate', page: 'hosts', kind: 'quiet', size: 'sm', testid: 'install-error-hosts' })
    );
  }
  if (next.logs) {
    actions.push(button({ label: '看日志', action: 'reveal-logs', kind: 'quiet', size: 'sm', testid: 'install-error-logs' }));
  }
  return alertBlock({ tone: 'error', title: '安装失败', body, action: actions.join('') });
}

/* ---------- 输出区 ---------- */

function outputMeta() {
  if (flow.status === 'running') return statusPill('安装中', 'warn');
  if (flow.status === 'error') return statusPill('失败', 'bad');
  if (flow.status === 'done') {
    const seconds = flow.startedAt ? Math.max(1, Math.round((Date.now() - flow.startedAt) / 1000)) : 0;
    return `${statusPill('已完成', 'ok')}${seconds ? `<span class="field-hint">用时 ${seconds} 秒</span>` : ''}`;
  }
  return '';
}

/* ---------- 页面 ---------- */

/** 安装页 HTML（app.js 的 renderStage 调这个）。 */
async function ensureRegistries(ctx) {
  const pal = palOf(ctx);
  if (!pal || typeof pal.registries !== 'function') return;
  if (registryCache.length || registriesInflight) return;
  registriesInflight = (async () => {
    try {
      const list = await pal.registries();
      if (Array.isArray(list)) registryCache = list;
    } catch {
      registryCache = [];
    }
    registriesInflight = null;
    if (lastCtx) {
      mirror(lastCtx);
      syncDom(lastCtx);
    }
  })();
  return registriesInflight;
}

/** 选中的仓库变了：拉这个仓库的包列表，清掉已选包。 */
async function ensureRegistryPacks(ctx, name) {
  const pal = palOf(ctx);
  const registry = String(name || '').trim();
  if (!pal || typeof pal.registryPacks !== 'function' || !registry) {
    registryPackCache = [];
    return;
  }
  if (registryPacksInflight) return registryPacksInflight;
  registryPacksInflight = (async () => {
    try {
      const list = await pal.registryPacks(registry);
      registryPackCache = Array.isArray(list) ? list : [];
    } catch {
      registryPackCache = [];
    }
    registryPacksInflight = null;
    if (lastCtx) {
      mirror(lastCtx);
      syncDom(lastCtx);
    }
  })();
  return registryPacksInflight;
}

export function renderInstall(ctx) {
  lastCtx = ctx || lastCtx;
  bind();
  mirror(ctx || lastCtx);
  void ensureRegistries(ctx);
  if (draft.sourceKind === 'registry' && draft.registry) void ensureRegistryPacks(ctx, draft.registry);
  return `<section class="page" data-page="install">${installInner(ctx)}</section>`;
}

/** 页面内部 HTML；syncDom() 只换这一段里会变的部分，不重画整页。 */
function installInner(ctx) {
  consumePrefill(ctx);
  const resolvedHost = effectiveHost(ctx);
  if (resolvedHost) draft.host = resolvedHost;
  const selectDisabled = usableHosts(ctx).length === 0 ? 'disabled' : '';
  const submit = submitState(ctx);
  const submitDisabled = submit.disabled ? ' disabled aria-disabled="true"' : '';
  const submitTitle = submit.reason ? ` title="${esc(submit.reason)}"` : '';

  return `${pageHead('install-title', '安装')}
    <div class="install-grid">
      <form class="install-form" data-form="install" data-testid="install-form" novalidate>
        <div class="fieldset">
          <p class="field-label" id="install-target-label">安装到</p>
          <div class="segmented" role="radiogroup" aria-labelledby="install-target-label" data-testid="install-target">
            ${radio('target', 'managed', 'PAL 数据目录')}
            ${radio('target', 'attached', '指定目录')}
            ${radio('target', 'project', '项目目录')}
          </div>
          <div data-install-row="target-dir"${draft.target === 'managed' ? ' hidden' : ''}>
            <div class="field">
              <label class="field-label" for="install-dir">${esc(dirLabel())}</label>
              <div class="input-row">
                <input id="install-dir" class="input" type="text" data-field="dir" data-testid="install-dir"
                  autocomplete="off" spellcheck="false" placeholder="${esc(dirPlaceholder())}"
                  aria-describedby="install-dir-hint" value="${esc(draft.dir)}" />
                <div>
                  <button type="button" class="btn" data-action="install-pick" data-kind="target-dir"
                    data-testid="install-pick-target" title="${esc(pickTitle('target-dir'))}">
                    ${icon('folder', 15)}<span>选择…</span>
                  </button>
                </div>
              </div>
              <p class="field-hint" id="install-dir-hint">${esc(dirHint())}</p>
            </div>
          </div>
          <p class="field-hint" data-install-row="target-managed"${draft.target === 'managed' ? '' : ' hidden'}>${defaultHomeLine(
            ctx
          )}</p>
        </div>

        <div class="fieldset">
          <p class="field-label" id="install-source-label">来源</p>
          <div class="segmented" role="radiogroup" aria-labelledby="install-source-label" data-testid="install-source-kind">
            ${radio('sourceKind', 'local', '本地目录')}
            ${radio('sourceKind', 'phub', '.phub 文件')}
            ${radio('sourceKind', 'registry', 'registry 名')}
          </div>
          ${draft.sourceKind === 'registry' ? `<div class="field">
            <label class="field-label" for="install-registry-pick">已配置仓库</label>
            <select id="install-registry-pick" class="input" data-field="registry" data-testid="install-registry">
              <option value="">选择仓库…</option>
              ${registryCache.map((r) => `<option value="${esc(r.name)}" ${draft.registry === r.name ? 'selected' : ''}>${esc(r.name)}${r.default ? ' · 默认' : ''}${r.visibility === 'private' ? ' · 私有' : ''}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label class="field-label" for="install-registry-pack">仓库里的包</label>
            <select id="install-registry-pack" class="input" data-field="source" data-testid="install-registry-pack">
              <option value="">${draft.registry ? (registryPackCache.length ? '选择包…' : '这个仓库里没有包') : '先选仓库'}</option>
              ${registryPackCache.map((p) => `<option value="${esc(p.name)}" ${draft.source === p.name ? 'selected' : ''}>${esc(p.title)}${p.latest ? ` · ${esc(p.latest)}` : ''}${p.visibility === 'private' ? ' · 私有' : ''}</option>`).join('')}
            </select>
            <p class="field-hint">选中的包从「${esc(draft.registry || '—')}」解析，安装时自动带上这个仓库的索引。</p>
          </div>` : `<div class="field">
            <label class="field-label" for="install-source">来源位置</label>
            <div class="input-row">
              <input id="install-source" class="input" type="text" data-field="source" data-testid="install-source"
                autocomplete="off" spellcheck="false" placeholder="${esc(sourcePlaceholder())}"
                aria-describedby="install-source-hint" value="${esc(draft.source)}" />
              <div data-install-row="source-pick-dir"${draft.sourceKind === 'local' ? '' : ' hidden'}>
                <button type="button" class="btn" data-action="install-pick" data-kind="source-dir"
                  data-testid="install-pick" title="${esc(pickTitle('source-dir'))}">
                  ${icon('folder', 15)}<span>选择目录…</span>
                </button>
              </div>
              <div data-install-row="source-pick-file"${draft.sourceKind === 'phub' ? '' : ' hidden'}>
                <button type="button" class="btn" data-action="install-pick" data-kind="source-file"
                  data-testid="install-pick-file" title="${esc(pickTitle('source-file'))}">
                  ${icon('file', 15)}<span>选择文件…</span>
                </button>
              </div>
            </div>
            <p class="field-hint" id="install-source-hint">${esc(sourceHint())}</p>
          </div>`}
        </div>

        <div class="field">
          <label class="field-label" for="install-host">宿主</label>
          <select id="install-host" class="input" data-field="host" data-testid="install-host" ${selectDisabled}>
            ${hostOptions(ctx)}
          </select>
          <p class="field-hint" id="install-host-hint">${hostHint(ctx)}</p>
        </div>

        <div class="field">
          <label class="field-label" for="install-name">实例名（可选）</label>
          <input id="install-name" class="input" type="text" data-field="name" data-testid="install-name"
            autocomplete="off" placeholder="留空则按整合包推导" value="${esc(draft.name)}" />
        </div>

        <div class="form-actions">
          <button type="button" class="btn btn--primary" data-action="submit-install" data-testid="install-submit"${submitDisabled}${submitTitle}>
            ${submit.label === '安装中…' ? '' : icon('install', 15)}<span>${esc(submit.label)}</span>
          </button>
        </div>

        <div data-install-error data-testid="install-error"${flow.status === 'error' && flow.error ? '' : ' hidden'}>${errorHtml(
          ctx
        )}</div>
        <div data-install-output-wrap${flow.output ? '' : ' hidden'}>
          <div class="output-head">
            <span>安装输出</span>
            <span data-output-head-meta>${outputMeta()}</span>
          </div>
          <pre class="output" data-field="output" data-testid="install-output" aria-live="polite">${esc(flow.output)}</pre>
        </div>
      </form>

      <aside class="install-asides">
        <section class="${flow.status === 'done' && flow.receipt ? 'install-receipt' : 'aside-card'}"
          data-install-card data-testid="${flow.status === 'done' && flow.receipt ? 'install-receipt' : 'install-card'}">
          ${cardHtml(ctx)}
        </section>
      </aside>
    </div>`;
}

/* ---------- 预选（宿主页「装到这里」/ 项目页「装进这个项目」） ---------- */

/** app.js 收到 install-to-host / install-project 后直接调它（比写 state 更直接）。 */
export function preselectInstall(prefill) {
  return applyPrefill(prefill);
}

/** 旧名，保留成薄包装（lead 的统一入口是 preselectInstall）。 */
export function setInstallPrefill(prefill) {
  return applyPrefill(prefill);
}

function applyPrefill(prefill) {
  const value = prefill && typeof prefill === 'object' ? prefill : {};
  const target = normalizeTarget(value.target);
  if (target) draft.target = target;
  if (typeof value.dir === 'string' && value.dir.trim()) draft.dir = value.dir.trim();
  if (typeof value.host === 'string' && value.host.trim()) draft.host = value.host.trim();
  // 仓库来源要走两级选择：仓库名进 draft.registry、包名进 draft.source；其余来源仍是本机路径。
  if (typeof value.registry === 'string' && value.registry.trim()) draft.registry = value.registry.trim();
  const sourceKind = normalizeSourceKind(value.sourceKind);
  if (sourceKind) draft.sourceKind = sourceKind;
  if (typeof value.source === 'string' && value.source.trim()) {
    draft.source = value.source.trim();
    if (!sourceKind && /[\\/]/.test(draft.source)) draft.sourceKind = 'local';
  } else if (sourceKind === 'registry') {
    // 从别的来源切过来时，旧路径不能留在 source 里当包名提交。
    draft.source = '';
  }
  if (draft.target === 'managed') draft.dir = '';
  return { ...draft };
}

/** 宿主页预选宿主的另一个入口（只要 id）。 */
export function preselectInstallHost(hostIdValue) {
  const id = String(hostIdValue ?? '').trim();
  if (id) draft.host = id;
  return { ...draft };
}

/** 读走 app.js / 其他页写进 state 的预选值（读完清掉，避免下次进来又预选一遍）。 */
function consumePrefill(ctx) {
  const state = ctx && ctx.state ? ctx.state : null;
  if (!state) return;
  const host = typeof state.installHost === 'string' ? state.installHost.trim() : '';
  const target = state.installTarget && typeof state.installTarget === 'object' ? state.installTarget : null;
  if (host) draft.host = host;
  if (target) {
    const wanted = normalizeTarget(target.target);
    if (wanted) draft.target = wanted;
    if (typeof target.dir === 'string' && target.dir.trim()) draft.dir = target.dir.trim();
    if (!host && typeof target.host === 'string' && target.host.trim()) draft.host = target.host.trim();
  }
  if (host) state.installHost = '';
  if (target) state.installTarget = null;
}

/* ---------- 提交 ---------- */

/** 提交一次安装。running 时直接返回（重复提交的第二道闸）。 */
export async function submitInstall(ctx) {
  const current = ctx || lastCtx || {};
  lastCtx = current;
  bind();
  if (flow.status === 'running') return;
  if (!onInstallPage()) return;
  readDraftFromDom(installRoot());
  mirror(current);

  if (!usableHosts(current).length) {
    toast(current, '没有可用宿主：先到宿主页安装宿主', 'error');
    return;
  }
  if (!draft.source.trim()) {
    const message =
      draft.sourceKind === 'registry'
      ? (!draft.registry ? '先选一个仓库' : !draft.source ? '先选仓库里的包' : '')
      : draft.sourceKind === 'phub' ? '先选 .phub 文件' : '先选整合包目录';
    toast(current, message, 'error');
    focusField('source');
    return;
  }
  if (draft.target !== 'managed' && !draft.dir.trim()) {
    toast(current, draft.target === 'project' ? '先选项目目录' : '先选指定目录', 'error');
    focusField('dir');
    return;
  }
  if (!draft.host) {
    toast(current, '先选宿主', 'error');
    focusField('host');
    return;
  }
  if (!usableHosts(current).some((host) => hostId(host) === draft.host)) {
    toast(current, '这个宿主现在不可用，换一个', 'error');
    focusField('host');
    return;
  }

  const source = draft.source.trim();
  const options = buildInstallOptions();
  Object.assign(flow, { status: 'running', output: '', error: null, receipt: null, startedAt: Date.now() });
  mirror(current);
  appendLine(`$ ${commandPreview(source, options)}`);
  syncDom(current);

  try {
    const pal = palOf(current);
    if (!pal || typeof pal.install !== 'function') {
      throw {
        code: 'unsupported',
        message: '主进程没有提供 pal.install()',
        hint: '等主进程的 install 接上后重试'
      };
    }
    const result = await pal.install(source, options);
    if (!result || result.ok === false) {
      const failed = result && typeof result === 'object' ? result : {};
      throw {
        code: failed.code || 'install-failed',
        message: failed.message || 'pal install 返回失败',
        hint: failed.hint,
        output: failed.output
      };
    }
    const output = String(result.output ?? '').trim();
    if (!output) {
      appendLine('安装完成。');
    } else {
      // IPC 只在命令返回时一次性给出输出：这里逐行追加，让 180 秒的等待有可读的过程。
      for (const line of output.split(/\r?\n/)) {
        appendLine(line);
        await delay(12);
      }
    }
    const receipt = await buildReceipt(current, output);
    Object.assign(flow, { status: 'done', receipt });
    mirror(current);
    syncDom(current);
    toast(current, `安装完成：${receipt.name || '整合包'}`, 'success');
  } catch (error) {
    const failed = toInstallError(error);
    Object.assign(flow, { status: 'error', error: failed });
    mirror(current);
    appendLine(`安装失败：${failed.message}`);
    if (failed.hint) appendLine(failed.hint);
    if (failed.output) {
      for (const line of String(failed.output).split(/\r?\n/)) appendLine(line);
    }
    syncDom(current);
    toast(current, `安装失败：${failed.message}`, 'error');
  }
}

function buildInstallOptions() {
  const options = { host: draft.host, target: draft.target };
  const name = draft.name.trim();
  if (name) options.name = name;
  const dir = draft.dir.trim();
  if (draft.target !== 'managed' && dir) options.dir = dir;
  if (draft.sourceKind === 'registry') {
    const reg = registryCache.find((r) => r && r.name === draft.registry);
    if (reg && typeof reg.url === 'string' && reg.url) options.index = reg.url;
  }
  return options;
}

/** 与实际下发的参数逐字一致（--home 用于指定目录，--project 用于项目目录）。 */
function commandPreview(source, options) {
  const parts = ['pal install', quote(source), '--host', options.host];
  if (options.name) parts.push('--name', quote(options.name));
  if (options.target === 'attached' && options.dir) parts.push('--home', quote(options.dir));
  if (options.target === 'project' && options.dir) parts.push('--project', quote(options.dir));
  if (options.index) parts.push('--index', quote(options.index));
  return parts.join(' ');
}

function quote(value) {
  const text = String(value ?? '');
  return /\s/.test(text) ? JSON.stringify(text) : text;
}

/* ---------- 回执 ---------- */

/** CLI 成功输出的形状：`✓ 名称` / 路径 / `pack 名@版本` / `next: …`（commands/dir.ts printInstalled）。 */
function parseInstallOutput(output) {
  const parsed = {};
  const lines = String(output || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/, ''));
  const nameLine = lines.find((line) => /^\s*✓/.test(line));
  if (nameLine) parsed.name = nameLine.replace(/^\s*✓\s*/, '').trim();
  const pathLine = lines.find((line) => /^\s*(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(line));
  if (pathLine) parsed.root = pathLine.trim();
  const pack = lines.map((line) => /^\s*pack\s+(.+?)@(\S+)\s*$/.exec(line)).find(Boolean);
  if (pack) {
    parsed.pack = pack[1].trim();
    parsed.packVersion = pack[2].trim();
  }
  const next = lines.map((line) => /^\s*next:\s*(.+)$/i.exec(line)).find(Boolean);
  if (next) parsed.next = next[1].trim();
  return parsed;
}

async function buildReceipt(ctx, output) {
  const parsed = parseInstallOutput(output);
  const wanted = (parsed.name || draft.name).trim();
  let instance = null;
  try {
    const pal = palOf(ctx);
    if (pal && typeof pal.list === 'function') {
      const data = await pal.list();
      const list = data && Array.isArray(data.instances) ? data.instances : [];
      instance = findInstance(list, wanted);
      if (instance && ctx && ctx.state && Array.isArray(ctx.state.instances)) {
        // 新实例先补进列表，回执的「启动」才能在 app.js 下一次 loadInstances 之前用。
        const id = String(instance.id || instance.name || '');
        if (id && !ctx.state.instances.some((item) => item && item.id === id)) ctx.state.instances.push(instance);
      }
    }
  } catch {
    // 列表拿不到不影响回执：名称 / 位置 / 包都能从 CLI 输出里解析。
  }
  const pack = packText(parsed, instance);
  return {
    name: (instance && (instance.name || instance.id)) || wanted || '—',
    id: (instance && (instance.id || instance.name)) || wanted || '',
    root: parsed.root || (instance && instance.root) || '',
    pack,
    harness: (instance && instance.harness) || draft.host || '',
    target: draft.target,
    next: parsed.next || ''
  };
}

function findInstance(list, wanted) {
  if (!wanted) return null;
  return (
    list.find((item) => {
      const record = item && typeof item === 'object' ? item : {};
      return String(record.name || '') === wanted || String(record.id || '') === wanted;
    }) || null
  );
}

function packText(parsed, instance) {
  if (parsed.pack) return parsed.packVersion ? `${parsed.pack} ${parsed.packVersion}` : parsed.pack;
  const pack = instance && instance.pack;
  if (pack && pack.name) return pack.version ? `${pack.name} ${pack.version}` : pack.name;
  return '';
}

/* ---------- 目录 / 文件选择 ---------- */

/** app.js 转 data-action="install-pick" 时调这个；kind 见 PICK_KIND。 */
export async function installPick(kind, ctx) {
  const current = ctx || lastCtx || {};
  lastCtx = current;
  bind();
  const pick = normalizePickKind(kind);
  const pal = palOf(current);
  if (!pal) {
    toast(current, '主进程不可用，选不了目录', 'error');
    return null;
  }
  const title = pickTitle(pick);
  let picked = null;
  try {
    if (pick === 'source-file') {
      if (typeof pal.pickFile !== 'function') {
        toast(current, '主进程还没有提供文件选择；先手动填路径', 'error');
        return null;
      }
      picked = await pal.pickFile({ title, filters: [{ name: 'PAL 整合包', extensions: ['phub'] }] });
    } else {
      if (typeof pal.pickDirectory !== 'function') {
        toast(current, '主进程还没有提供目录选择；先手动填路径', 'error');
        return null;
      }
      picked = await pal.pickDirectory({ title });
    }
  } catch (error) {
    toast(current, `选择失败：${errorText(error)}`, 'error');
    return null;
  }
  if (!picked) return null;
  const value = String(picked);
  if (pick === 'target-dir') draft.dir = value;
  else draft.source = value;
  syncDom(current);
  focusField(pick === 'target-dir' ? 'dir' : 'source');
  return value;
}

/* ---------- 数据准备 ---------- */

/** 宿主 / 默认位置：app.js 进安装页时调；拿不到不抛（页面自己显示原因）。 */
export async function ensureInstallData(ctx) {
  const current = ctx || lastCtx || {};
  lastCtx = current;
  bind();
  const stateHosts = current.state && Array.isArray(current.state.hosts) ? current.state.hosts : [];
  const stateHome =
    current.state && current.state.dataHome && typeof current.state.dataHome === 'object' ? current.state.dataHome : null;
  const needHosts = !(stateHosts.length || hostsCache.length);
  const needHome = !(stateHome && stateHome.path) && !(dataHomeCache && dataHomeCache.path);
  if (!needHosts && !needHome) return;
  if (hostsInflight) return hostsInflight;
  const pal = palOf(current);
  if (!pal) return;
  hostsInflight = (async () => {
    try {
      if (needHosts && typeof pal.hosts === 'function') {
        const hosts = await pal.hosts();
        if (Array.isArray(hosts)) {
          hostsCache = hosts;
          if (current.state && Array.isArray(current.state.hosts) && !current.state.hosts.length) {
            current.state.hosts = hosts;
          }
        }
      }
    } catch (error) {
      hostLoadError = error;
      if (current.state && current.state.errors) current.state.errors.hosts = error;
    }
    if (needHome && typeof pal.dataHome === 'function') {
      try {
        dataHomeCache = await pal.dataHome();
      } catch {
        dataHomeCache = null;
      }
    }
    hostsInflight = null;
    mirror(current);
    syncDom(current);
  })();
  return hostsInflight;
}

/* ---------- 重置（回执的「再装一个」） ---------- */

/** 清掉这次安装的状态与来源/名字；安装到（含目录）与宿主保留（连着装第二个通常同一处、同一宿主）。 */
export function resetInstall() {
  Object.assign(flow, { status: 'idle', output: '', error: null, receipt: null, startedAt: 0 });
  draft.source = '';
  draft.name = '';
  // 仓库保留（连着装第二个通常同一来源），但已选的包要清掉，避免误装上一个。
  mirror(lastCtx);
  syncDom(lastCtx || {});
}

export function isInstalling() {
  return flow.status === 'running';
}

/* ---------- 表单读取 / 局部重画 ---------- */

function readDraftFromDom(root) {
  if (!root) return;
  const value = (name) => {
    const el = root.querySelector(`[data-field="${name}"]`);
    return el && typeof el.value === 'string' ? el.value : null;
  };
  const checked = (name) => {
    const el = root.querySelector(`input[data-field="${name}"]:checked`);
    return el ? String(el.value) : '';
  };
  const target = normalizeTarget(checked('target'));
  if (target) draft.target = target;
  const sourceKind = normalizeSourceKind(checked('sourceKind'));
  if (sourceKind) draft.sourceKind = sourceKind;
  const source = value('source');
  if (source !== null) draft.source = source;
  const dir = value('dir');
  if (dir !== null) draft.dir = dir;
  const host = value('host');
  if (host !== null) draft.host = host;
  const name = value('name');
  if (name !== null) draft.name = name;
}

function focusField(name) {
  const root = installRoot();
  if (!root) return;
  const el = root.querySelector(`[data-field="${name}"]`);
  if (!el || typeof el.focus !== 'function') return;
  el.focus();
  if (typeof el.value === 'string' && typeof el.setSelectionRange === 'function') {
    try {
      el.setSelectionRange(el.value.length, el.value.length);
    } catch {
      // select 没有选区；聚焦就够
    }
  }
}

function setText(root, selector, text) {
  const el = root.querySelector(selector);
  if (el && el.textContent !== text) el.textContent = text;
}

function setHtml(root, selector, html) {
  const el = root.querySelector(selector);
  if (el && el.innerHTML !== html) el.innerHTML = html;
}

function toggleRow(root, name, visible) {
  const el = root.querySelector(`[data-install-row="${name}"]`);
  if (el) el.hidden = !visible;
}

function setFieldValue(root, name, value) {
  const el = root.querySelector(`[data-field="${name}"]`);
  if (!el || typeof el.value !== 'string' || el.value === value) return;
  if (typeof document !== 'undefined' && document.activeElement === el) return; // 正在输入时不抢光标
  el.value = value;
}

/** 把会变的部分同步到当前 DOM：条件字段、提示、提交按钮、右侧卡、错误块、输出。 */
function syncDom(ctx) {
  const root = installRoot();
  if (!root) return;
  const current = ctx && ctx.state ? ctx : lastCtx || ctx || {};
  bind();

  const host = effectiveHost(current);
  // 宿主列表还没到时不要清掉预选的宿主（探测完成后再归一）。
  if (host) draft.host = host;

  setFieldValue(root, 'source', draft.source);
  setFieldValue(root, 'dir', draft.dir);
  setFieldValue(root, 'name', draft.name);
  setFieldValue(root, 'registry', draft.registry);
  // registry 来源的包下拉要随加载结果重建；文本来源的 source 输入框仍由 setFieldValue 维护。
  if (draft.sourceKind === 'registry') {
    const packSel = root.querySelector('select[data-field="source"][data-testid="install-registry-pack"]');
    if (packSel) {
      const sig = `${draft.registry}|${registryPackCache.map((p) => p.name).join(',')}`;
      if (packSel.dataset.packSig !== sig) {
        packSel.innerHTML = `<option value="">${draft.registry ? (registryPackCache.length ? '选择包…' : '这个仓库里没有包') : '先选仓库'}</option>` +
          registryPackCache.map((p) => `<option value="${esc(p.name)}">${esc(p.title)}${p.latest ? ` · ${esc(p.latest)}` : ''}${p.visibility === 'private' ? ' · 私有' : ''}</option>`).join('');
        packSel.dataset.packSig = sig;
      }
      packSel.value = draft.source;
    }
  }

  const select = root.querySelector('select[data-field="host"]');
  if (select) {
    const signature = `${hostsOf(current).map(hostId).join(',')}|${host}`;
    if (select.dataset.hostSig !== signature) {
      select.innerHTML = hostOptions(current);
      if (host) select.value = host;
      select.dataset.hostSig = signature;
    }
    const canPick = usableHosts(current).length > 0;
    if (select.disabled === canPick) select.disabled = !canPick;
  }

  toggleRow(root, 'target-dir', draft.target !== 'managed');
  toggleRow(root, 'target-managed', draft.target === 'managed');
  toggleRow(root, 'source-pick-dir', draft.sourceKind === 'local');
  toggleRow(root, 'source-pick-file', draft.sourceKind === 'phub');

  setText(root, 'label[for="install-dir"]', dirLabel());
  const dirInput = root.querySelector('[data-field="dir"]');
  if (dirInput) dirInput.placeholder = dirPlaceholder();
  setText(root, '#install-dir-hint', dirHint());
  setHtml(root, '[data-install-row="target-managed"]', defaultHomeLine(current));
  const sourceInput = root.querySelector('[data-field="source"]');
  if (sourceInput) sourceInput.placeholder = sourcePlaceholder();
  setText(root, '#install-source-hint', sourceHint());
  setHtml(root, '#install-host-hint', hostHint(current));

  const submit = root.querySelector('[data-action="submit-install"]');
  if (submit) {
    const state = submitState(current);
    if (submit.disabled !== state.disabled) submit.disabled = state.disabled;
    if (state.disabled) submit.setAttribute('aria-disabled', 'true');
    else submit.removeAttribute('aria-disabled');
    const label = submit.querySelector('span');
    if (label) setText(submit, 'span', state.label);
    else if (submit.textContent.trim() !== state.label) submit.textContent = state.label;
    if (state.reason) submit.title = state.reason;
    else submit.removeAttribute('title');
  }

  const card = root.querySelector('[data-install-card]');
  if (card) {
    const receipt = flow.status === 'done' && Boolean(flow.receipt);
    const className = receipt ? 'install-receipt' : 'aside-card';
    if (card.className !== className) card.className = className;
    card.setAttribute('data-testid', receipt ? 'install-receipt' : 'install-card');
    const html = cardHtml(current);
    if (card.innerHTML !== html) card.innerHTML = html;
  }

  const errorEl = root.querySelector('[data-install-error]');
  if (errorEl) {
    const message = errorHtml(current);
    errorEl.hidden = !message;
    if (errorEl.innerHTML !== message) errorEl.innerHTML = message;
  }

  const wrap = root.querySelector('[data-install-output-wrap]');
  if (wrap) wrap.hidden = !flow.output;
  const pre = root.querySelector('[data-field="output"]');
  if (pre && pre.textContent !== flow.output) {
    pre.textContent = flow.output;
    pre.scrollTop = pre.scrollHeight;
  }
  setHtml(root, '[data-output-head-meta]', outputMeta());
}

/** 输出逐行追加：状态与 DOM 同时更新（离开页面时只更新状态）。 */
function appendLine(line) {
  const text = String(line ?? '');
  if (!text) return;
  flow.output = flow.output ? `${flow.output.replace(/\n$/, '')}\n${text}` : text;
  const root = installRoot();
  if (!root) return;
  const wrap = root.querySelector('[data-install-output-wrap]');
  if (wrap) wrap.hidden = false;
  const pre = root.querySelector('[data-field="output"]');
  if (pre) {
    pre.textContent = flow.output;
    pre.scrollTop = pre.scrollHeight;
  }
  setHtml(root, '[data-output-head-meta]', outputMeta());
}

function toInstallError(error) {
  if (!error) return { code: 'install-failed', message: '安装没有完成', hint: '', output: '' };
  if (typeof error === 'string') return { code: 'install-failed', message: error, hint: '', output: '' };
  const record = typeof error === 'object' ? error : {};
  return {
    code: record.code ? String(record.code) : 'install-failed',
    message: String(record.message || record.reason || '安装没有完成'),
    hint: record.hint ? String(record.hint) : '',
    output: typeof record.output === 'string' ? record.output : ''
  };
}

/* ---------- 本模块自己的事件委托 ---------- */

/**
 * 只委托三件 app.js 不该知道的事：
 * 1. 表单 change/input → 同步 draft、「会发生什么」卡与条件字段；
 * 2. 回执的「再装一个」（install-again）→ resetInstall()；
 * 3. 其它动作（install-pick / submit-install）仍由 app.js 路由，这里不抢。
 * 用捕获阶段，免得被上层的 stopPropagation 截掉。
 */
function bind() {
  if (bound || typeof document === 'undefined') return;
  bound = true;
  document.addEventListener('input', onFormEvent, true);
  document.addEventListener('change', onFormEvent, true);
  document.addEventListener('click', onPageClick, true);
}

function onFormEvent(event) {
  const target = event.target;
  if (!target || typeof target.closest !== 'function') return;
  const root = target.closest('[data-page="install"]');
  if (!root) return;
  const field = target.closest('[data-field]');
  if (!field) return;
  if (field.dataset.field === 'registry') {
    draft.registry = target.value;
    draft.source = ''; // 换仓库后旧包失效，必须重选
    registryPackCache = [];
    mirror(lastCtx || {});
    void ensureRegistryPacks(lastCtx || {}, draft.registry);
    syncDom(lastCtx || {});
    return;
  }
  if (!FORM_FIELDS.includes(field.dataset.field)) return;
  readDraftFromDom(root);
  syncDom(lastCtx || {});
}

function onPageClick(event) {
  const target = event.target;
  if (!target || typeof target.closest !== 'function') return;
  if (!target.closest('[data-page="install"]')) return;
  const trigger = target.closest('[data-action="install-again"]');
  if (!trigger) return;
  event.preventDefault();
  resetInstall();
}
