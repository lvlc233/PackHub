'use strict';

/**
 * PAL Desktop 主进程。
 *
 * 职责：单实例、无边框窗口与窗口控制、把 IPC 白名单转给 services/*、外部链接与导航策略。
 * 渲染进程拿不到 Node：contextIsolation + nodeIntegration:false + sandbox:true，
 * preload 只暴露 window.pal（CONTRACT §4）。
 *
 * IPC 设计：一个通道 `pal:call`(method, args) → { ok:true, value } | { ok:false, error:{code,message,hint} }。
 * 用信封而不是直接 throw，是为了让 {code,message,hint} 原样穿过 IPC 到渲染进程。
 */

const { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, systemPreferences } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const pal = require('./services/pal');
const records = require('./services/records');
const dataHome = require('./services/dataHome');
const core = require('./services/core');
const scan = require('./services/scan');
const logs = require('./services/logs');
const selfUpdate = require('./services/selfUpdate');
const registryPacks = require('./services/registryPacks');

const APP_ID = 'dev.pal.desktop';
const APP_TITLE = 'PAL';
const RENDERER_DIR = path.join(__dirname, 'renderer');
const INDEX_FILE = path.join(RENDERER_DIR, 'index.html');
const IPC_CHANNEL = 'pal:call';

/** 允许 shell.openExternal 的协议；其它一律拒绝（不把 file: / javascript: 交给系统）。 */
const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** name / id -> 实例根，logTail 这类按名字取路径的调用用它，省一次 pal show。 */
const instanceRoots = new Map();
let mainWindow = null;

/* ---------- 测试钩子（只在 gate 设了环境变量时写文件） ---------- */

function testLog(envName, payload) {
  const file = (process.env[envName] || '').trim();
  if (!file) return;
  try {
    fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...payload })}\n`, 'utf8');
  } catch {
    /* 测试日志写不进去不影响产品行为 */
  }
}

/* ---------- 外部链接 ---------- */

function normalizeExternalUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw));
  } catch {
    throw pal.palError('invalid-input', `不是合法的链接：${String(raw).slice(0, 200)}`, '只接受 http / https / mailto。');
  }
  if (!EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
    throw pal.palError('invalid-input', `拒绝打开 ${parsed.protocol} 链接`, '只允许 http / https / mailto；本地文件走 openPath。');
  }
  return parsed.href;
}

/**
 * 打开外部链接。顺序很重要：
 * 1. 先过协议白名单——不合法的链接在这里就抛，不写任何「已打开」记录；
 * 2. 门禁模式（PAL_TEST_OPEN_EXTERNAL_LOG 有值）：只记录「决定跳过」，绝不调用 shell.openExternal，
 *    否则每跑一次 gate 就会真的弹一个浏览器；
 * 3. 正常模式：先调用 shell.openExternal，成功/失败之后才写记录（记录是结果，不是意图）。
 */
async function openExternal(raw, source) {
  const href = normalizeExternalUrl(raw);
  const from = source || 'ipc';
  const testFile = (process.env.PAL_TEST_OPEN_EXTERNAL_LOG || '').trim();
  if (testFile) {
    testLog('PAL_TEST_OPEN_EXTERNAL_LOG', {
      url: href,
      source: from,
      opened: false,
      skipped: true,
      reason: 'PAL_TEST_OPEN_EXTERNAL_LOG 已设置：门禁只记录，不调用 shell.openExternal',
    });
    return { ok: true, skipped: true };
  }

  try {
    await shell.openExternal(href);
  } catch (err) {
    testLog('PAL_TEST_OPEN_EXTERNAL_LOG', {
      url: href,
      source: from,
      opened: false,
      skipped: false,
      result: 'error',
      error: String((err && err.message) || err),
    });
    throw err;
  }
  testLog('PAL_TEST_OPEN_EXTERNAL_LOG', { url: href, source: from, opened: true, skipped: false, result: 'ok' });
  return { ok: true };
}

/** 窗口里发生的外部打开：不阻塞导航策略；失败/拦截都只记一口，不再追加第二条「已打开」记录 */
function openExternalQuietly(raw, source) {
  openExternal(raw, source).catch(() => {
    /* 白名单拒绝等失败已在 openExternal 内部按失败路径处理，这里不重复写 */
  });
}

/* ---------- 导航策略 ---------- */

function isLocalRendererUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw));
  } catch {
    return false;
  }
  if (parsed.protocol !== 'file:') return false;
  let file;
  try {
    file = fileURLToPath(parsed);
  } catch {
    return false;
  }
  const rel = path.relative(RENDERER_DIR, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function installNavigationGuards(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    // 一律不开新 Electron 窗口：转系统浏览器（contract §2）
    openExternalQuietly(url, 'window.open');
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, url) => {
    if (isLocalRendererUrl(url)) return;
    event.preventDefault();
    // 外部链接改成系统浏览器打开；file:/javascript: 之类只拦不打开
    try {
      normalizeExternalUrl(url);
      openExternalQuietly(url, 'will-navigate');
    } catch {
      /* 不允许的协议：静默拦下 */
    }
  });

  contents.on('will-redirect', (event, url) => {
    if (!isLocalRendererUrl(url)) event.preventDefault();
  });

  // 渲染进程不需要摄像头/通知等任何权限
  contents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
}

/* ---------- 外观 ---------- */

/** 窗口底色必须与页面主题一致，否则启动/改主题时闪一帧旧色。 */
function windowBackground() {
  return nativeTheme.shouldUseDarkColors ? '#1b1b1d' : '#f6f6f7';
}

/**
 * 渲染进程要的系统外观：dark 让 JS 决定 system 偏好下的最终主题，
 * accent 是 Windows 强调色（systemPreferences.getAccentColor() 返回 rrggbbaa，只取前 6 位）。
 * 拿不到强调色的平台（如部分 Linux）返回空串，由渲染进程用设计 token 兜底。
 */
function uiPrefs() {
  let accent = '';
  try {
    if (systemPreferences && typeof systemPreferences.getAccentColor === 'function') {
      const raw = String(systemPreferences.getAccentColor() || '').replace(/^#/, '');
      const rgb = raw.slice(0, 6);
      if (/^[0-9a-f]{6}$/i.test(rgb)) accent = `#${rgb.toLowerCase()}`;
    }
  } catch {
    /* 平台不支持强调色：留空即可，不是错误 */
  }
  return { dark: nativeTheme.shouldUseDarkColors, accent };
}

/* ---------- 窗口 ---------- */

function focusMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 800,
    minHeight: 560,
    center: true,
    show: false,
    frame: false,
    backgroundColor: windowBackground(),
    title: APP_TITLE,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
    },
  });

  testLog('PAL_TEST_WINDOWS_LOG', { event: 'created' });
  installNavigationGuards(mainWindow.webContents);
  mainWindow.loadFile(INDEX_FILE);
  mainWindow.once('ready-to-show', () => mainWindow && mainWindow.show());
  mainWindow.on('closed', () => {
    testLog('PAL_TEST_WINDOWS_LOG', { event: 'closed' });
    mainWindow = null;
  });
  return mainWindow;
}

/** 窗口控制：把操作集中在这里，IPC 只调名字。 */
function windowOperation(op) {
  if (!mainWindow) return op === 'isMaximized' ? false : null;
  switch (op) {
    case 'minimize':
      mainWindow.minimize();
      return null;
    case 'maximize':
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
      return null;
    case 'close':
      mainWindow.close();
      return null;
    case 'isMaximized':
      return mainWindow.isMaximized();
    default:
      throw pal.palError('invalid-input', `不认识的窗口操作：${op}`);
  }
}

/* ---------- IPC 方法实现 ---------- */

function cacheRoots(instances) {
  for (const instance of instances) {
    if (instance.id) instanceRoots.set(instance.id, instance.root);
    if (instance.name) instanceRoots.set(instance.name, instance.root);
  }
}

async function list() {
  const data = await pal.list();
  const instances = data.instances.map(records.normalizeInstance);
  cacheRoots(instances);
  return { instances, broken: data.broken.map(records.normalizeBroken) };
}

async function refreshRootsQuietly() {
  try {
    const instances = (await pal.list()).instances.map(records.normalizeInstance);
    // 整表替换：移除 / 改名之后旧条目不能留着，否则 logTail 会去读已经删掉的根
    instanceRoots.clear();
    cacheRoots(instances);
  } catch {
    /* 刷新缓存失败不影响动作结果；logTail 还有 pal show 兜底 */
  }
}

async function start(name, options) {
  return pal.start(name, options);
}

async function stop(name) {
  return pal.stop(name);
}

async function restart(name) {
  return pal.restart(name);
}

/** 更新：`pal update --home <name>`（CONTRACT §5，超时与串行化在 services/pal.js）。 */
async function update(name) {
  return pal.update(name);
}

/** 移除：`pal remove <name> --yes [--keep-data]`；确认在 UI 做。 */
async function remove(name, options) {
  const result = await pal.remove(name, options);
  await refreshRootsQuietly();
  return result;
}

/** 接管：`pal adopt <dir> --host <host> [--name]`；接管后这个名字要能立刻被 logTail 找到。 */
async function adopt(dir, options) {
  const result = await pal.adopt(dir, options);
  await refreshRootsQuietly();
  return result;
}

/** 桌面端能呈现的界面表：`pal interfaces <name> --on desktop --json`（CONTRACT §3.3）。 */
async function interfaces(name) {
  return pal.interfaces(name);
}

/**
 * 任务书视图：`pal book --project <实例 root> --json`。
 * 没有任务书是常态，不是错误：CLI 的 not-found「这个目录里没有任务书」翻成 { exists:false }；
 * 实例找不到、书损坏、多本书要选一本等仍然抛统一错误 { code, message, hint, output }。
 */
async function book(name) {
  const root = await instanceRoot(name);
  try {
    const view = await pal.book(root);
    return { exists: true, view };
  } catch (err) {
    const error = pal.normalizeError(err);
    if (error.code === 'not-found' && /没有任务书/.test(error.message)) return { exists: false };
    throw err;
  }
}

/** 人工确认当前步：`pal book confirm <阶段 id> --project <实例 root> --json`；返回 { ok, view }。 */
async function bookConfirm(name, stage, options) {
  const root = await instanceRoot(name);
  const view = await pal.bookConfirm(root, stage, options);
  return { ok: true, view };
}

async function install(source, options) {
  // target / dir / root / profile 原样透传给 services/pal.js 的 buildPalArgs（§5 的拼参表）
  const result = await pal.install(source, options);
  // 装机后按名字找 root 的调用（logTail / 详情）要能立刻命中
  await refreshRootsQuietly();
  return result;
}

/** health 不可用时 resolve {ok:false, reason}（contract §4），UI 显示原因而不是整页报错。 */
async function health(name) {
  try {
    return await pal.health(name);
  } catch (err) {
    const error = pal.normalizeError(err);
    return {
      ok: false,
      reason: error.message,
      code: error.code,
      ...(error.hint ? { hint: error.hint } : {}),
    };
  }
}

/**
 * 宿主页数据：`pal hosts --json`。宿主表 / CLI 探测 / 桌面入口探测的单一来源是 CLI
 * （kernel 注册表 + launcher 平台探测层），桌面端不再维护第二张宿主表。
 */
async function hosts_() {
  const data = await pal.hosts();
  return data.hosts;
}

async function packs() {
  const data = await pal.list();
  const buckets = new Map();
  for (const raw of data.instances) {
    const instance = records.normalizeInstance(raw);
    if (!instance.pack) continue;
    const key = `${instance.pack.name}\u0000${instance.pack.version}`;
    const entry = buckets.get(key) || {
      name: instance.pack.name,
      version: instance.pack.version,
      count: 0,
      instances: [],
    };
    entry.count += 1;
    if (instance.name) entry.instances.push(instance.name);
    buckets.set(key, entry);
  }
  return [...buckets.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

/** 系统目录框。title 由调用方按场景传：安装落点 / 项目目录 / 数据目录说的不是一件事。 */
async function pickDirectory(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const title = typeof opts.title === 'string' && opts.title.trim() ? opts.title.trim() : '选择目录';
  const config = { title, properties: ['openDirectory', 'createDirectory'] };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, config)
    : await dialog.showOpenDialog(config);
  if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) return null;
  return result.filePaths[0];
}

/** 系统文件框：整合包默认只看 .phub；filters 由调用方给（形状不合法时退回默认）。 */
async function pickFile(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const title = typeof opts.title === 'string' && opts.title.trim() ? opts.title.trim() : '选择整合包文件';
  const filters =
    Array.isArray(opts.filters) && opts.filters.length > 0 ? opts.filters : [{ name: 'PAL 整合包', extensions: ['phub'] }];
  const config = { title, properties: ['openFile'], filters };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, config)
    : await dialog.showOpenDialog(config);
  if (result.canceled || !Array.isArray(result.filePaths) || result.filePaths.length === 0) return null;
  return result.filePaths[0];
}

function scanProject(dir) {
  return scan.scanDirectory(dir);
}

function dataHome_() {
  return dataHome.dataHomeInfo();
}

/**
 * core 状态：只回 running / pid / endpoint（contract §4）。token 只留在 core.json 与主进程内，
 * 永远不进渲染进程。core.json 不存在是常态，不是错误。
 */
function core_() {
  const status = core.coreStatus();
  const { running, pid, endpoint, reason, coreFile } = status;
  return {
    running,
    ...(pid !== undefined ? { pid } : {}),
    ...(endpoint !== undefined ? { endpoint } : {}),
    ...(reason ? { reason } : {}),
    coreFile,
  };
}

/** 上次自更新的结果：启动时消费一次（更新器写好后重启，这次启动读走并删掉）。 */
let lastSelfUpdateResult = null;
try {
  lastSelfUpdateResult = selfUpdate.takeResult(app.getPath('userData'));
} catch {
  lastSelfUpdateResult = null;
}

async function appInfo() {
  const palVersion = await pal.version();
  return {
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    ...(palVersion ? { palVersion } : {}),
  };
}

/** 自更新状态：源码对比 + 上次结果，设置页一次拿到。 */
function appUpdateStatus() {
  const scanResult = selfUpdate.scanChanges(__dirname);
  return {
    ...scanResult,
    updaterReady: fs.existsSync(path.join(path.dirname(__dirname), 'updater.js')),
    lastResult: lastSelfUpdateResult,
  };
}

/**
 * 投递自更新：写任务、拉起独立更新器后退出本进程。
 * 延迟一点退出，先把 IPC 成功响应送回渲染进程，避免用户点了没反馈。
 */
async function appUpdateApply() {
  const started = selfUpdate.applyUpdate(__dirname, process.execPath, process.pid, app.getPath('userData'));
  if (started.started) {
    setTimeout(() => app.exit(0), 300);
  }
  return started;
}

/**
 * 打开目录：成功 {ok:true, path}；失败必须抛（shell.openPath 返回非空字符串就是原因）。
 * 契约 §5：不许把 {ok:false} 交给渲染进程吞掉——点了没反应是最糟的反馈。
 */
async function openPath(target) {
  if (typeof target !== 'string' || !target.trim()) {
    throw pal.palError('invalid-input', 'openPath 需要一个路径', '从实例记录里的 root 或数据目录拿路径。');
  }
  const resolved = path.resolve(target.trim());
  const error = await shell.openPath(resolved);
  if (error) {
    throw pal.palError(
      'open-failed',
      `打不开 ${resolved}：${error}`,
      '路径可能已被删除或没有访问权限；复制路径后手动打开。',
    );
  }
  return { ok: true, path: resolved };
}

/** 打开日志目录：找到 logs/ 就打开它，否则打开数据目录；失败同样抛错。 */
async function revealLogs() {
  const home = dataHome.dataHomeInfo().path;
  const dir = fs.existsSync(path.join(home, 'logs')) ? path.join(home, 'logs') : home;
  const error = await shell.openPath(dir);
  if (error) {
    throw pal.palError(
      'open-failed',
      `打不开日志目录 ${dir}：${error}`,
      '数据目录可能已被移动或没有访问权限；到设置页复制路径后手动打开。',
    );
  }
  return { ok: true, path: dir };
}

/** 按名字/id 找实例根；缓存没有就 pal show 一次。 */
async function instanceRoot(name) {
  const key = typeof name === 'string' ? name.trim() : '';
  if (!key) {
    throw pal.palError('invalid-input', '需要一个实例名或 id', '从 pal list 的实例记录里取。');
  }
  const cached = instanceRoots.get(key);
  if (cached) return cached;
  try {
    const { data } = await pal.runPal('show', { name: key });
    if (data && typeof data.root === 'string' && data.root) {
      instanceRoots.set(key, data.root);
      return data.root;
    }
    throw pal.palError('not-found', `读不到 ${key} 的安装目录`, '这个实例没有记录根目录，日志与任务书可能读不到。');
  } catch (err) {
    const error = pal.normalizeError(err);
    if (error.code === 'exit') {
      throw pal.palError(
        'not-found',
        `找不到实例：${key}`,
        '实例可能已删除或改名；刷新列表再试。',
      );
    }
    const wrapped = new Error(error.message);
    wrapped.code = error.code;
    if (error.hint) wrapped.hint = error.hint;
    throw wrapped;
  }
}

async function logTail(name, requestedLines) {
  const root = await instanceRoot(name);
  const tail = logs.readLogTail(root, requestedLines);
  if (!tail) {
    throw pal.palError(
      'no-log',
      // 错误信息也会进 UI：路径里的用户目录先脱敏（与 logs 内容同一套规则）
      `${name} 还没有启动日志（${logs.redactText(logs.logFile(root))} 不存在）`,
      '启动一次实例后再看；日志写在实例根的 logs/start.log。',
    );
  }
  return { path: tail.path, lines: tail.lines, truncated: tail.truncated };
}

/** 本机已配置的 registry：与 @packhub/runtime/src/config.ts 的 configPath/listRegistries 同形。 */
function registries_() {
  const home = process.env.PACKHUB_HOME || path.join(os.homedir(), '.packhub');
  const file = path.join(home, 'config.json');
  if (!fs.existsSync(file)) return [];
  try {
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = Array.isArray(cfg.registries) ? cfg.registries : [];
    return list
      .filter((r) => r && typeof r.name === 'string' && typeof r.url === 'string')
      .map((r) => ({ ...r, default: cfg.defaultRegistry === r.name }));
  } catch {
    return [];
  }
}

/** IPC 方法表：key 是进来的 method 字符串，只认这里的名字（CONTRACT §5 一张表）。 */
const METHOD_TABLE = Object.freeze({
  list,
  start,
  stop,
  restart,
  update,
  remove,
  install,
  adopt,
  interfaces,
  book,
  bookConfirm,
  health,
  hosts: hosts_,
  packs,
  registries: registries_,
  registryPacks: (name) => registryPacks.listPacks(name),
  pickDirectory,
  pickFile,
  scanProject,
  dataHome: dataHome_,
  core: core_,
  appInfo,
  appUpdateStatus,
  appUpdateApply,
  uiPrefs,
  openPath,
  openExternal: (url) => openExternal(url, 'ipc'),
  revealLogs,
  logTail,
  'window.minimize': () => windowOperation('minimize'),
  'window.maximize': () => windowOperation('maximize'),
  'window.close': () => windowOperation('close'),
  'window.isMaximized': () => windowOperation('isMaximized'),
});

/** 只信任我们自己 loadFile 的 renderer 页面发来的调用。 */
function isTrustedSender(event) {
  try {
    const frame = event.senderFrame;
    const url = frame && frame.url ? frame.url : '';
    if (!url) return false;
    return isLocalRendererUrl(url);
  } catch {
    return false;
  }
}

function registerIpc() {
  ipcMain.handle(IPC_CHANNEL, async (event, method, args) => {
    if (!isTrustedSender(event)) {
      return { ok: false, error: { code: 'forbidden', message: '拒绝来自非本地页面的调用' } };
    }
    if (typeof method !== 'string' || !Object.prototype.hasOwnProperty.call(METHOD_TABLE, method)) {
      return {
        ok: false,
        error: { code: 'invalid-input', message: `不认识的 IPC 方法：${String(method)}` },
      };
    }
    try {
      const value = await METHOD_TABLE[method](...(Array.isArray(args) ? args : []));
      return { ok: true, value: value === undefined ? null : value };
    } catch (err) {
      // normalizeError 统一给 {code,message,hint?,output?}：output 是失败命令的完整输出，
      // 原样穿过 IPC，给 UI 的「完整输出」区用（不塞进 message、不在这里截断）。
      return { ok: false, error: pal.normalizeError(err, { method }) };
    }
  });
}

/* ---------- 应用生命周期 ---------- */

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  // 第二个进程：不建窗口、不注册 IPC，尽快退出（gate 断言只有一个窗口）
  app.quit();
} else {
  app.on('second-instance', () => {
    testLog('PAL_TEST_WINDOWS_LOG', { event: 'second-instance' });
    focusMainWindow();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID);
    registerIpc();
    createWindow();
    // 系统深浅色切换：窗口底色跟 nativeTheme 走，避免改主题时白/黑闪一帧。
    nativeTheme.on('updated', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(windowBackground());
    });
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

