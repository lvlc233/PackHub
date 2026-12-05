'use strict';

/**
 * PAL core 状态：读 <数据目录>/core.json。
 *
 * core.json 里有 token（本机凭据）；CONTRACT §4 只允许把 running / pid / endpoint 交给渲染进程，
 * 所以这个模块永远不返回 token，也不把整份 JSON 透传出去。
 * 形状与 PAL 的 core.ts 一致：apiVersion = packhub.dev/pal/core/v0，pid/port 必须是正整数。
 * 只依赖 node:fs / node:path。
 */

const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');

const CORE_FILE = 'core.json';
const CORE_API_VERSION = 'packhub.dev/pal/core/v0';

function coreFilePath(home) {
  const dir = typeof home === 'string' && home ? home : require('./dataHome').dataHomeInfo().path;
  return path.join(dir, CORE_FILE);
}

/** pid 还活着吗：process.kill(pid, 0) 是 Windows / POSIX 都认的存在性探测（EPERM 也算活着）。 */
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

/**
 * 读 core.json 并校验；坏 JSON / 版本不符 / 缺字段都返回 { error }，不抛。
 * 成功时返回完整信息（含 token，只在本进程内部用）。
 */
function readCoreFile(home) {
  const file = coreFilePath(home);
  if (!existsSync(file)) return { error: '没有 core.json' };
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    return { error: `core.json 读不了：${err.message}` };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: 'core.json 内容不是对象' };
  if (data.apiVersion !== CORE_API_VERSION) {
    return { error: `core.json 版本不认识：${String(data.apiVersion)}` };
  }
  if (!Number.isInteger(data.pid) || data.pid <= 0) return { error: 'core.json 里的 pid 不合法' };
  if (!Number.isInteger(data.port) || data.port <= 0) return { error: 'core.json 里的 port 不合法' };
  if (typeof data.url !== 'string' || !data.url) return { error: 'core.json 里的 url 不合法' };
  if (typeof data.token !== 'string' || !data.token) return { error: 'core.json 里的 token 不合法' };
  return {
    info: {
      pid: data.pid,
      host: typeof data.host === 'string' ? data.host : '127.0.0.1',
      port: data.port,
      url: data.url,
      startedAt: typeof data.startedAt === 'string' ? data.startedAt : undefined,
      version: typeof data.version === 'string' ? data.version : undefined,
      home: typeof home === 'string' ? home : undefined,
    },
  };
}

/**
 * 给渲染进程的 core 状态（CONTRACT §4）：{ running, pid?, endpoint? }。
 * core.json 存在但 pid 已死 -> running:false 且带 pid/endpoint 和 reason（界面可以解释「上次的 core」）；
 * 没有 core.json 是常态，只回 running:false。
 */
function coreStatus(options = {}) {
  const home = options && typeof options.home === 'string' ? options.home : undefined;
  const file = coreFilePath(home);
  if (!existsSync(file)) {
    return { running: false, coreFile: file };
  }
  const read = readCoreFile(home);
  if (!read.info) {
    return { running: false, coreFile: file, reason: read.error };
  }
  const { pid, url } = read.info;
  if (!isPidAlive(pid)) {
    return { running: false, pid, endpoint: url, coreFile: file, reason: `core 进程已经不在了（pid ${pid}），core.json 是上次留下的` };
  }
  return { running: true, pid, endpoint: url, coreFile: file };
}

module.exports = {
  CORE_FILE,
  CORE_API_VERSION,
  coreFilePath,
  isPidAlive,
  readCoreFile,
  coreStatus,
};
