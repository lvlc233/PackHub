'use strict';

/**
 * 实例记录：读 <root>/instance.json + <root>/runtime.json，合并成一条，再归一成 UI 用的 Instance。
 * 形状与 PAL 的 packages/launcher/src/records.ts 一致（同一份磁盘格式，不另立口径）：
 *   - instance.json 只存配置，必须有 apiVersion / id / name；
 *   - runtime.json 只存运行态，缺它算坏记录（PAL 自己也是这么判的）；
 *   - 运行态字段按存在性带，不凭空补 undefined。
 * 只依赖 node:fs / node:path，不碰 Electron。
 */

const { existsSync, readFileSync, statSync } = require('node:fs');
const path = require('node:path');

const RECORD_FILE = 'instance.json';
const RUNTIME_FILE = 'runtime.json';
const API_VERSION = 'packhub.dev/instance/v0';

/** §3 状态词表：后端定义，前端只翻译。这里是唯一的归一化点，state.js 不再改写 status。 */
const KNOWN_STATUSES = new Set(['installing', 'installed', 'running', 'stopped', 'broken', 'failed']);

/**
 * 旧记录里出现过的中间态（launcher 源码里没有写入点）按 §3 归类：
 * starting → running、stopping → stopped、stale（ps 的词）→ stopped。
 */
const STATUS_ALIASES = Object.freeze({
  starting: 'running',
  stopping: 'stopped',
  stale: 'stopped',
});

/** 归一化状态：后端六个值原样保留，旧别名归类，其它字符串原样带出去（UI 显示“状态未知”）。 */
function normalizeStatus(rawStatus) {
  const text = typeof rawStatus === 'string' ? rawStatus.trim() : '';
  if (!text) return 'installed';
  const key = text.toLowerCase();
  if (KNOWN_STATUSES.has(key)) return key;
  return STATUS_ALIASES[key] || text;
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 记录里的 Pack 身份：只认带 name 的对象；缺版本按 0.0.0（与 PAL 一致，不编假身份）。 */
function packFrom(value) {
  if (!isObject(value)) return undefined;
  if (typeof value.name !== 'string' || !value.name.trim()) return undefined;
  return {
    name: value.name,
    version: typeof value.version === 'string' ? value.version : '0.0.0',
    ...(typeof value.ref === 'string' && value.ref ? { ref: value.ref } : {}),
  };
}

/** 运行态归一：status 缺省 installed，ports 缺省 []，pid 证据只认有限数字。
 *  pid 兼容两种写法：数字（runtime 早期格式）与 { spawnPid, listenPid }（pal list --json 的形状）。 */
function runtimeFrom(data) {
  const runtime = {
    status: typeof data.status === 'string' && data.status.trim() ? data.status : 'installed',
    ports: Array.isArray(data.ports) ? data.ports.filter(isFiniteNumber) : [],
  };
  const nested = isObject(data.pid) ? data.pid : null;
  if (isFiniteNumber(data.pid)) runtime.pid = data.pid;
  const spawnPid = isFiniteNumber(data.spawnPid) ? data.spawnPid : nested && isFiniteNumber(nested.spawnPid) ? nested.spawnPid : null;
  const listenPid = isFiniteNumber(data.listenPid) ? data.listenPid : nested && isFiniteNumber(nested.listenPid) ? nested.listenPid : null;
  if (spawnPid !== null) runtime.spawnPid = spawnPid;
  if (listenPid !== null) runtime.listenPid = listenPid;
  if (isFiniteNumber(data.port)) runtime.port = data.port;
  if (typeof data.url === 'string' && data.url) runtime.url = data.url;
  if (typeof data.startedAt === 'string' && data.startedAt) runtime.startedAt = data.startedAt;
  if (isObject(data.lastExit)) runtime.lastExit = data.lastExit;
  if (isObject(data.lastError)) runtime.lastError = data.lastError;
  return runtime;
}

const RUNTIME_KEYS = ['status', 'pid', 'spawnPid', 'listenPid', 'port', 'ports', 'url', 'startedAt', 'lastExit', 'lastError'];

/** 把 instance.json 的原始对象归一成配置半份：运行态字段剔除，缺省字段补默认。 */
function normalizeConfigData(root, data) {
  if (!isObject(data)) throw new Error('内容不是对象');
  if (data.apiVersion !== API_VERSION) {
    throw new Error(`记录版本不认识：${String(data.apiVersion)}（只认 ${API_VERSION}）`);
  }
  if (typeof data.id !== 'string' || typeof data.name !== 'string') throw new Error('记录缺字段');

  const config = { ...data };
  for (const key of RUNTIME_KEYS) delete config[key];
  delete config.pack;
  delete config.launchProfile;

  const pack = packFrom(data.pack);
  return {
    ...config,
    apiVersion: API_VERSION,
    harness: typeof data.harness === 'string' && data.harness ? data.harness : 'dir',
    root: typeof data.root === 'string' && data.root ? data.root : root,
    managed: typeof data.managed === 'boolean' ? data.managed : true,
    attached: data.attached === true,
    ...(typeof data.profile === 'string' && data.profile.trim() ? { profile: data.profile.trim() } : {}),
    ...(typeof data.launchMode === 'string' && data.launchMode.trim() ? { launchMode: data.launchMode.trim() } : {}),
    ...(typeof data.launchProfile === 'string' && data.launchProfile.trim()
      ? { launchProfile: data.launchProfile.trim() }
      : {}),
    ...(pack ? { pack } : {}),
    ...(isObject(data.isolation) ? { isolation: data.isolation } : {}),
  };
}

/**
 * 读一份记录的配置半份（instance.json）；坏记录抛 Error（readRecord 会转成 error 文本）。
 * 运行态即使混进来也会被剔除。
 */
function readConfigFile(root) {
  const file = path.join(root, RECORD_FILE);
  if (!existsSync(file)) throw new Error('没有 instance.json');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`instance.json 读不了：${err.message}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`instance.json 读不了：${err.message}`);
  }
  return normalizeConfigData(root, data);
}

/** 读一份记录的运行态半份（runtime.json）；缺文件/坏 JSON 都抛。 */
function readRuntimeFile(root) {
  const file = path.join(root, RUNTIME_FILE);
  if (!existsSync(file)) throw new Error('没有 runtime.json（记录不完整）');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`runtime.json 读不了：${err.message}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`runtime.json 读不了：${err.message}`);
  }
  if (!isObject(data)) throw new Error('runtime.json 读不了：内容不是对象');
  return runtimeFrom(data);
}

/**
 * 读一份完整记录。坏记录不抛，返回 { error }：调用方可以当 broken 展示。
 * 返回的 record 是合并后的原始形状（还没做 UI 归一）。
 */
function readRecord(root) {
  if (typeof root !== 'string' || !root.trim()) return { error: '实例根为空' };
  const dir = path.resolve(root);
  try {
    const stat = statSync(dir);
    if (!stat.isDirectory()) return { error: `实例根不是目录：${dir}` };
  } catch {
    return { error: `实例根不存在：${dir}` };
  }

  let config;
  try {
    config = readConfigFile(dir);
  } catch (err) {
    return { error: err.message };
  }

  try {
    const runtime = readRuntimeFile(dir);
    return { record: { ...config, ...runtime } };
  } catch (err) {
    return { error: err.message };
  }
}

/**
 * UI Instance 归一（CONTRACT §4.1）：这里是一次也是唯一一次归一化。
 * - status 保留后端词表（installing / broken 不再被压成 failed）；
 * - pid 由 spawnPid/listenPid 合成对象，两者分开保留（spawnPid 才是可杀目标）；
 * - 详情要用的记录字段（harnessVersion / lastError / lastExit / origin / profile /
 *   launchMode / launchProfile / isolation / restart / maxRestarts …）原样保留，缺就是没有。
 * state.js 只做显示映射，不再二次改写这里给出的字段。
 */
function normalizeInstance(record) {
  const source = isObject(record) ? record : {};
  const status = normalizeStatus(source.status);

  // pal list --json 的 pid 是 { spawnPid, listenPid }；本地 runtime.json 可能是数字。
  // 两种都要认，否则 CLI 路径过来的运行实例会丢掉 pid（界面 PID 列永远是「—」）。
  const nested = isObject(source.pid) ? source.pid : null;
  const spawnPid = isFiniteNumber(source.spawnPid)
    ? source.spawnPid
    : nested && isFiniteNumber(nested.spawnPid)
      ? nested.spawnPid
      : isFiniteNumber(source.pid)
        ? source.pid
        : undefined;
  const listenPid = isFiniteNumber(source.listenPid)
    ? source.listenPid
    : nested && isFiniteNumber(nested.listenPid)
      ? nested.listenPid
      : undefined;
  const pid =
    spawnPid !== undefined || listenPid !== undefined
      ? {
          ...(spawnPid !== undefined ? { spawnPid } : {}),
          ...(listenPid !== undefined ? { listenPid } : {}),
        }
      : undefined;

  const pack = packFrom(source.pack);

  return {
    id: typeof source.id === 'string' ? source.id : '',
    name: typeof source.name === 'string' ? source.name : '',
    harness: typeof source.harness === 'string' && source.harness ? source.harness : 'dir',
    ...(typeof source.harnessVersion === 'string' && source.harnessVersion.trim()
      ? { harnessVersion: source.harnessVersion.trim() }
      : {}),
    root: typeof source.root === 'string' ? source.root : '',
    ...(typeof source.home === 'string' && source.home ? { home: source.home } : {}),
    attached: source.attached === true,
    managed: source.managed !== false,
    status,
    ports: Array.isArray(source.ports) ? source.ports.filter(isFiniteNumber) : [],
    ...(pack ? { pack } : {}),
    ...(typeof source.restart === 'string' && source.restart.trim() ? { restart: source.restart.trim() } : {}),
    ...(isFiniteNumber(source.maxRestarts) ? { maxRestarts: source.maxRestarts } : {}),
    ...(isObject(source.isolation) ? { isolation: source.isolation } : {}),
    ...(isObject(source.origin) ? { origin: source.origin } : {}),
    ...(pid ? { pid } : {}),
    ...(isFiniteNumber(source.port) ? { port: source.port } : {}),
    ...(typeof source.url === 'string' && source.url ? { url: source.url } : {}),
    ...(typeof source.startedAt === 'string' && source.startedAt ? { startedAt: source.startedAt } : {}),
    ...(isObject(source.lastExit) ? { lastExit: source.lastExit } : {}),
    ...(isObject(source.lastError) ? { lastError: source.lastError } : {}),
    ...(typeof source.profile === 'string' && source.profile ? { profile: source.profile } : {}),
    ...(typeof source.launchMode === 'string' && source.launchMode ? { launchMode: source.launchMode } : {}),
    ...(typeof source.launchProfile === 'string' && source.launchProfile
      ? { launchProfile: source.launchProfile }
      : {}),
    ...(typeof source.createdAt === 'string' && source.createdAt ? { createdAt: source.createdAt } : {}),
    ...(typeof source.updatedAt === 'string' && source.updatedAt ? { updatedAt: source.updatedAt } : {}),
  };
}

/**
 * `pal list --json` 的 broken 元素是 { dir, reason, quarantined?, link? }（PAL catalog.ts）。
 * 界面要的是可点击/可展示的一条：补一个 path 别名，其余原样透传。
 */
function normalizeBroken(bad) {
  const source = isObject(bad) ? bad : { reason: String(bad ?? '记录读不了') };
  const dir = typeof source.dir === 'string' ? source.dir : typeof source.path === 'string' ? source.path : '';
  return {
    path: dir,
    dir,
    reason: typeof source.reason === 'string' && source.reason ? source.reason : '记录读不了',
    ...(typeof source.link === 'string' && source.link ? { link: source.link } : {}),
    ...(typeof source.quarantined === 'string' && source.quarantined ? { quarantined: source.quarantined } : {}),
  };
}

module.exports = {
  RECORD_FILE,
  RUNTIME_FILE,
  API_VERSION,
  KNOWN_STATUSES,
  normalizeStatus,
  normalizeInstance,
  normalizeBroken,
  readRecord,
};
