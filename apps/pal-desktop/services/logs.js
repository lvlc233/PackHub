'use strict';

/**
 * 实例启动日志的尾部（详情弹层用）：<root>/logs/start.log。
 *
 * 这个文件是 PAL 自己 `pal logs` 读的那一份（packages/launcher/src/logs.ts：当前 start.log，
 * 上一次启动的会轮转成 start.<时间戳>.log；这里只读当前那份）。
 * 大于 256KB 只读最后 256KB，避免把整份日志塞进 IPC —— truncated=true 表示前面还有内容没读。
 *
 * 显示前必须脱敏：`pal logs` 打印前会过 launcher 的 redactText，桌面端直接读文件，
 * 所以这里用同一套规则再脱一遍（否则 query token / Bearer / 密钥会原样出现在详情里）。
 * 只依赖 node:fs / node:os / node:path。
 */

const { closeSync, existsSync, openSync, readFileSync, readSync, statSync } = require('node:fs');
const { homedir } = require('node:os');
const path = require('node:path');

const LOG_DIR = 'logs';
const LOG_FILE = 'start.log';
const MAX_TAIL_BYTES = 256 * 1024;

/**
 * 出现这些形态的值一律当凭据（日志、错误信息都过一遍）。
 * 与 packhub 的 `packages/launcher/src/secrets.ts` 的 PATTERNS **保持同步**：
 * CLI 的 `pal logs` 用的是那一份，桌面端读同一份日志文件，两边必须脱出同样的结果。
 * 改这里就要同步改那边（以及那边的测试），否则同一个日志在 CLI 与 GUI 里长相不同。
 */
const PATTERNS = [
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***'],
  [/\b(sk|pk|rk|ghp|gho|ghu|ghs|ghr|xox[baprs])[-_][A-Za-z0-9_-]{10,}/g, '***'],
  [/([?&](?:token|access_token|auth|key|api_key|apikey|secret|password|session|sig)=)[^&\s"'<>]+/gi, '$1***'],
  [/(["']?(?:token|access_token|api[_-]?key|apikey|secret|password|passwd)["']?\s*[:=]\s*["']?)[^"'\s,;&}]+/gi, '$1***'],
  [/(--(?:token|password|secret|api-key)[= ]+)[^\s"']+/gi, '$1***'],
];

/**
 * 脱敏：用户目录 → ~、用户名 → <user>，再按 PATTERNS 打码。
 * 与 launcher/secrets.ts 的 redactText 同规则、同顺序（先路径后凭据），
 * 拿不到 home/user 时跳过那一步，不影响凭据打码。
 */
function redactText(text) {
  let out = String(text ?? '');
  try {
    const home = homedir();
    if (home && home.length > 2) {
      out = out.split(home).join('~');
      // JSON 里转义过的路径（C:\\Users\\x）也要认
      out = out.split(home.replace(/\\/g, '\\\\')).join('~');
    }
    const user = process.env.USERNAME ?? process.env.USER;
    if (user && user.length > 2) out = out.split(user).join('<user>');
  } catch {
    /* 拿不到 home 就算了 */
  }
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

function logDir(root) {
  return path.join(root, LOG_DIR);
}

function logFile(root) {
  return path.join(logDir(root), LOG_FILE);
}

/**
 * 读日志尾部。返回 { path, lines, truncated, size? }。
 * lines 已脱敏（redactText），可以直接交给渲染进程；path 保持真实路径（打开文件要用）。
 * 文件不存在时返回 null，由调用方转成 no-log（这里不抛，保持纯读）。
 */
function readLogTail(root, requestedLines = 20) {
  const file = logFile(root);
  let size;
  try {
    const stat = statSync(file);
    if (!stat.isFile()) return null;
    size = stat.size;
  } catch {
    return null;
  }

  const limit = Math.max(1, Math.min(500, Number.isFinite(requestedLines) ? Math.floor(requestedLines) : 20));
  let text = '';
  let truncated = false;
  try {
    if (size > MAX_TAIL_BYTES) {
      truncated = true;
      const buffer = Buffer.alloc(MAX_TAIL_BYTES);
      const fd = openSync(file, 'r');
      try {
        readSync(fd, buffer, 0, MAX_TAIL_BYTES, size - MAX_TAIL_BYTES);
      } finally {
        closeSync(fd);
      }
      text = buffer.toString('utf8');
      // 从中间截断可能切在多字节字符上：去掉第一行残片
      const firstBreak = text.indexOf('\n');
      if (firstBreak >= 0) text = text.slice(firstBreak + 1);
    } else {
      text = readFileSync(file, 'utf8');
    }
  } catch (err) {
    const bad = new Error(redactText(`日志读不了：${err.message}`));
    bad.code = 'fs';
    throw bad;
  }

  // 先脱敏再切行：脱敏是行内替换，不会跨行；切完再取尾部，避免把截断点算错
  const lines = redactText(text)
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
  return { path: file, lines: lines.slice(-limit), truncated, size };
}

module.exports = { LOG_DIR, LOG_FILE, MAX_TAIL_BYTES, logDir, logFile, PATTERNS, redactText, readLogTail };
