// 显示映射与本地 ui 状态（CONTRACT-v3 §3 / §4.1 / §6）。
//
// 这一层不碰 DOM、不发 IPC、不读系统，**也不再改写实例记录**：
// 记录归一化只在 services/records.js 做一次，state.js 只把后端词表翻成中文标签 / 颜色 tone /
// data-status，并给详情页推导它要显示的句子（PID 文案、重启策略、最近失败、健康结论）。
// app.js 持有唯一 state 实例；页面通过 ctx.state 读快照。

export const ROUTES = ['instances', 'install', 'packs', 'projects', 'hosts', 'settings'];

export const PAGE_TITLE = {
  instances: '实例',
  install: '安装',
  packs: '整合包',
  projects: '项目',
  hosts: '宿主',
  settings: '设置'
};

/* ---------- 外观偏好（pal.theme 的取值域） ---------- */

export const THEMES = ['system', 'light', 'dark'];

/** 任意输入 → 'system' | 'light' | 'dark'；不认识的一律回 'system'。 */
export function normalizeTheme(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  return THEMES.includes(value) ? value : 'system';
}

/* ---------- 宿主名（这里只是前端短名标签；宿主表与探测事实来自 CLI `pal hosts --json`） ---------- */

export const HARNESS_LABEL = {
  dsh: 'DSH',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  workbody: 'Workbody',
  hermes: 'Hermes',
  antigravity: 'Antigravity'
};

// 宿主名单与顺序：顺序用于分组与表单选项。
export const HARNESS_ORDER = ['dsh', 'claude-code', 'codex', 'opencode', 'workbody', 'hermes', 'antigravity'];

export function harnessLabel(raw) {
  const key = String(raw ?? '').trim();
  return HARNESS_LABEL[key] || key || '未知宿主';
}

/* ---------- 状态（CONTRACT §3）：后端定义，这里只翻译 ---------- */

/**
 * 后端 InstanceStatus → 界面三件事：中文标签、颜色 tone、data-status。
 * installed 的 data-status 是 stopped（已装好还没启动），broken 保持 broken（不与 failed 合并）。
 */
export const STATUS_VIEW = Object.freeze({
  installing: { label: '安装中', tone: 'warn', data: 'installing' },
  installed: { label: '未启动', tone: 'idle', data: 'stopped' },
  stopped: { label: '已停止', tone: 'idle', data: 'stopped' },
  running: { label: '运行中', tone: 'ok', data: 'running' },
  failed: { label: '启动失败', tone: 'bad', data: 'failed' },
  broken: { label: '记录损坏', tone: 'bad', data: 'broken' }
});

/** 不在词表里的字符串：不猜，标“状态未知”，原始值由调用方用 statusView().raw 显示。 */
const UNKNOWN_VIEW = Object.freeze({ label: '状态未知', tone: 'idle', data: 'unknown' });

/**
 * status → { label, tone, data, key, raw, known }。
 * tone 是契约里的词（ok / warn / bad / idle）；class 名用 statusPillClass/toneClass 取。
 */
export function statusView(raw) {
  const text = String(raw ?? '').trim();
  const key = text.toLowerCase();
  const view = STATUS_VIEW[key];
  if (view) return { ...view, key, raw: text, known: true };
  return { ...UNKNOWN_VIEW, key, raw: text, known: false };
}

export function statusLabel(raw) {
  return statusView(raw).label;
}

export function statusTone(raw) {
  return statusView(raw).tone;
}

/** 状态药丸的 class（styles.css：.status-pill.is-ok / is-warn / is-bad / is-idle）。 */
export function statusPillClass(raw) {
  return `is-${statusView(raw).tone}`;
}

/** 宿主元素上的 data-status（gate 与 CSS 都读它）。 */
export function statusDataStatus(raw) {
  return statusView(raw).data;
}

/** 分组/排序用：运行中 → 安装中 → 失败 → 损坏 → 未启动 → 已停止 → 未知。 */
export const STATUS_ORDER = ['running', 'installing', 'failed', 'broken', 'installed', 'stopped', 'unknown'];

/** 操作进行中的 pending 标签（§3）：只改标签，不改 data-status。 */
export const PENDING_LABEL = Object.freeze({
  start: '正在启动…',
  stop: '正在停止…',
  restart: '正在重启…',
  install: '安装中…'
});

export function pendingLabel(action) {
  return PENDING_LABEL[String(action ?? '').trim()] || null;
}

/* ---------- 详情/列表要的文案推导（纯函数，不改记录） ---------- */

/**
 * 重启策略（§3）：'never' → 不自动重启；'on-failure' → 失败时自动重启（最多 N 次）。
 * 记录里没有这个字段返回 null——详情页“空字段不占行”，不要显示一个含义不明的破折号。
 */
export function restartLabel(restart, maxRestarts) {
  const key = String(restart ?? '').trim();
  if (key === 'never') return '不自动重启';
  if (key === 'on-failure') {
    const max = Number(maxRestarts);
    return Number.isFinite(max) && max > 0 ? `失败时自动重启（最多 ${max} 次）` : '失败时自动重启';
  }
  return null;
}

function positiveInt(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

/**
 * PID 文案（§3）：有 spawnPid 就是“进程 PID”（唯一可杀目标）；
 * 只有 listenPid 时是“监听 PID”，并用 hint 说清“只作证据，不可杀”。没有证据返回 null。
 */
export function pidView(pid) {
  const spawnPid = positiveInt(pid && pid.spawnPid);
  if (spawnPid !== null) return { label: '进程 PID', value: String(spawnPid), hint: null };
  const listenPid = positiveInt(pid && pid.listenPid);
  if (listenPid !== null) return { label: '监听 PID', value: String(listenPid), hint: '只作证据，不可杀' };
  return null;
}

/**
 * 最近失败（§4.1 lastError / lastExit）：detail 用 message + 时间 + exit code，
 * 列表行用 summary 摘要。没有失败证据返回 null（整段不出现）。
 */
export function failureView(instance) {
  const source = instance && typeof instance === 'object' ? instance : {};
  const error = source.lastError && typeof source.lastError === 'object' ? source.lastError : null;
  const exit = source.lastExit && typeof source.lastExit === 'object' ? source.lastExit : null;
  const message = error && typeof error.message === 'string' && error.message.trim() ? error.message.trim() : null;
  const exitCode = exit && Number.isFinite(Number(exit.code)) ? Number(exit.code) : null;
  const at =
    (error && typeof error.at === 'string' && error.at ? error.at : null) ||
    (exit && typeof exit.at === 'string' && exit.at ? exit.at : null);
  if (!message && exitCode === null) return null;
  const summary = message
    ? message.length > 60
      ? `${message.slice(0, 60)}…`
      : message
    : `退出码 ${exitCode}`;
  return { message, exitCode, at, summary };
}

/**
 * 端口：只认记录里的当前端口（runtime.json 的 port）。
 * ports 是“启动时分配过的端口（旧到新）”，拿它的第一个当现状是错的，历史值只在诊断里看。
 */
export function currentPort(instance) {
  const port = positiveInt(instance && instance.port);
  return port;
}

/* ---------- 健康检查结论（CONTRACT §4.2） ---------- */

/** 检查项英文名 → 中文标签（后端给名字，前端只翻译）。 */
export const CHECK_LABEL = {
  record: '实例记录',
  lock: '锁',
  process: '进程',
  port: '端口',
  home: '目录',
  baseline: '基线',
  runtime: '运行时',
  mcp: 'MCP',
  status: '状态'
};

export function checkLabel(name) {
  const key = String(name ?? '').trim();
  return CHECK_LABEL[key] || key || '检查项';
}

/**
 * 健康检查结论：全 ok → “健康检查通过”；有 warn → “N 项需要留意”；有 fail → “N 项失败”。
 * health.ok === false（main.js 在命令跑不起来时给的退化形状）→ 用它的 reason 说“检查不了”。
 */
export function healthConclusion(health) {
  const source = health && typeof health === 'object' ? health : null;
  if (!source) return { tone: 'idle', text: '没有检查结果', reason: null };
  if (source.ok === false && !Array.isArray(source.checks)) {
    return { tone: 'bad', text: '检查不了', reason: typeof source.reason === 'string' ? source.reason : null };
  }
  const checks = Array.isArray(source.checks) ? source.checks : [];
  if (checks.length === 0) return { tone: 'idle', text: '没有检查项', reason: null };
  const count = (status) => checks.filter((check) => check && check.status === status).length;
  const failed = count('fail');
  const warned = count('warn');
  if (failed > 0) return { tone: 'bad', text: `${failed} 项失败`, reason: null };
  if (warned > 0) return { tone: 'warn', text: `${warned} 项需要留意`, reason: null };
  return { tone: 'ok', text: '健康检查通过', reason: null };
}

/** 需要展示的检查项（warn / fail），按后端顺序；全 ok 返回 []。 */
export function healthIssues(health) {
  const checks = health && typeof health === 'object' && Array.isArray(health.checks) ? health.checks : [];
  return checks
    .filter((check) => check && (check.status === 'warn' || check.status === 'fail'))
    .map((check) => ({
      name: typeof check.name === 'string' ? check.name : '',
      label: checkLabel(check.name),
      status: check.status,
      tone: check.status === 'fail' ? 'bad' : 'warn',
      detail: typeof check.detail === 'string' ? check.detail : ''
    }));
}

/* ---------- 小工具 ---------- */

export function esc(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  );
}

/** 记录里的时间戳（ISO 字符串 / 秒 / 毫秒）→ 本地可读；未知返回 —。 */
export function time(value) {
  if (value === null || value === undefined || value === '') return '—';
  let date;
  if (value instanceof Date) date = value;
  else if (typeof value === 'number') date = new Date(value < 1e12 ? value * 1000 : value);
  else {
    const asNumber = Number(value);
    date = Number.isFinite(asNumber) && String(value).length <= 13 ? new Date(asNumber < 1e12 ? asNumber * 1000 : asNumber) : new Date(value);
  }
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function bytes(value) {
  const size = Number(value);
  if (!Number.isFinite(size) || size < 0) return '—';
  if (size < 1024) return `${size} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let amount = size / 1024;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  return `${amount.toFixed(amount >= 10 ? 0 : 1)} ${units[unit]}`;
}

export const fmt = {
  esc,
  time,
  bytes,
  statusLabel,
  statusTone,
  statusView,
  statusPillClass,
  statusDataStatus,
  pendingLabel,
  restartLabel,
  pidView,
  failureView,
  currentPort,
  healthConclusion,
  healthIssues,
  checkLabel,
  harnessLabel
};

/* ---------- 全局状态（ui 与页面快照；记录原样放，不改写） ---------- */

/** CONTRACT §6 的 state 形状；errors 是按页面记录的加载失败。 */
export function createState() {
  return {
    page: 'instances',
    instances: [],
    broken: [],
    hosts: [],
    packs: [],
    project: null,
    dataHome: null,
    core: null,
    appInfo: null,
    // 自更新（本地源码重建）：由 pal.appUpdateStatus() 填充，含 lastResult。
    appUpdate: null,
    updateNoticeShown: false,
    filter: '',
    view: 'list',
    group: 'none',
    loading: false,
    error: null,
    modal: null,
    pending: {},
    // 外观：theme 是用户选择（system|light|dark）；systemDark / accent 是主进程 uiPrefs() 的最近快照。
    // 默认启动模式已删除（§4.3/§6.8：模式属于实例，不属于全局设置）。
    ui: { theme: 'system', systemDark: false, accent: '' },
    // 安装页的提交状态（§6.4：放全局 state，离开页面不丢）：输出逐行追加，完成后给回执。
    install: { status: 'idle', output: '', error: null, receipt: null },
    errors: { packs: null, projects: null, hosts: null, settings: null }
  };
}

export const state = createState();

export function instanceById(id) {
  return state.instances.find((inst) => inst.id === id) || null;
}
