'use strict';

/**
 * 宿主发现：各宿主在不在 PATH 里、版本多少、命令路径在哪。
 *
 * 规则抄 PAL 自己的 harness.ts：PATH 里按 PATHEXT 找可执行文件；版本探测跑 `--version`，
 * 每次探测 3s 超时（CONTRACT §4 要求），超时/非零退出不影响「装没装」的结论，只记 probeError。
 * 环境变量覆盖与 PAL 一致：PAL_DSH_BIN / PAL_CLAUDE_BIN / PAL_CODEX_BIN …（另认 PACKHUB_CLAUDE_BIN）。
 * 只依赖 node:child_process / node:fs / node:path。
 */

const { spawnCapture, invocationFor, whichSync } = require('./pal');

/** 版本探测超时：任务书钉死 3s。 */
const VERSION_TIMEOUT_MS = 3000;

/**
 * 宿主表（与 kernel 的 harness 注册表一致）：id / 显示名 / 可执行文件 / 版本参数 / 覆盖变量。
 * workbody 的可执行文件叫 codebuddy（WorkBuddy / CodeBuddy 是同一个宿主）。
 */
const HOSTS = Object.freeze([
  { id: 'dsh', label: 'DeepSeek Harness', executable: 'dsh', versionArgs: ['--version'], envKeys: ['PAL_DSH_BIN'] },
  { id: 'claude-code', label: 'Claude Code', executable: 'claude', versionArgs: ['--version'], envKeys: ['PAL_CLAUDE_BIN', 'PACKHUB_CLAUDE_BIN'] },
  { id: 'codex', label: 'Codex', executable: 'codex', versionArgs: ['--version'], envKeys: ['PAL_CODEX_BIN'] },
  { id: 'opencode', label: 'opencode', executable: 'opencode', versionArgs: ['--version'], envKeys: ['PAL_OPENCODE_BIN'] },
  { id: 'workbody', label: 'WorkBuddy / CodeBuddy', executable: 'codebuddy', versionArgs: ['--version'], envKeys: ['PAL_WORKBODY_BIN'] },
  { id: 'hermes', label: 'Hermes Agent', executable: 'hermes', versionArgs: ['--version'], envKeys: ['PAL_HERMES_BIN'] },
  { id: 'antigravity', label: 'Google Antigravity', executable: 'agy', versionArgs: ['--version'], envKeys: ['PAL_ANTIGRAVITY_BIN'] },
]);

function binaryOverride(host) {
  for (const key of host.envKeys) {
    const value = (process.env[key] || '').trim();
    if (value) return value;
  }
  return undefined;
}

function firstLine(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
}

/** 跑 `--version`：3s 超时，拿不到就 undefined（原因写进 probeError，不给假版本）。 */
async function probeVersion(commandPath, versionArgs, timeoutMs = VERSION_TIMEOUT_MS) {
  const invoke = invocationFor(commandPath, versionArgs);
  const result = await spawnCapture(invoke.file, invoke.args, {
    timeoutMs,
    ...(invoke.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    ...(invoke.env ? { env: invoke.env } : {}),
  });
  if (result.timedOut) return { error: `版本探测超时（${timeoutMs}ms）` };
  if (result.error) {
    return { error: result.error.code === 'ENOENT' ? '命令不存在（ENOENT）' : result.error.message };
  }
  if (result.code !== 0) {
    const detail = `${result.stdout || ''}\n${result.stderr || ''}`.trim().slice(0, 160);
    return { error: `--version 退出码 ${result.code}${detail ? `：${detail}` : ''}` };
  }
  const line = firstLine(result.stdout) || firstLine(result.stderr);
  if (!line) return { error: '--version 没有输出' };
  return { version: line.replace(/^v/i, '').slice(0, 80) };
}

/**
 * 探测一个宿主。返回值是契约 §4 的形状 { id, label, available, version?, command? }，
 * 不可用时带 reason（给界面直接显示），版本探测失败带 probeError（不影响 available）。
 */
async function discover(host) {
  const binary = binaryOverride(host) || host.executable;
  const commandPath = whichSync(binary);
  const base = { id: host.id, label: host.label, available: false, command: binary };
  if (!commandPath) {
    return { ...base, reason: `PATH 里找不到 ${binary}（可用 ${host.envKeys[0]} 指定路径）` };
  }
  const info = { id: host.id, label: host.label, available: true, command: commandPath };
  const probed = await probeVersion(commandPath, host.versionArgs, VERSION_TIMEOUT_MS);
  if (probed.version) info.version = probed.version;
  else if (probed.error) info.probeError = probed.error;
  return info;
}

/** 各宿主并发探测；整体不会抛（单项失败就是 unavailable）。 */
async function discoverAll() {
  return Promise.all(
    HOSTS.map((host) =>
      discover(host).catch((err) => ({
        id: host.id,
        label: host.label,
        available: false,
        command: binaryOverride(host) || host.executable,
        reason: `探测失败：${err && err.message ? err.message : String(err)}`,
      })),
    ),
  );
}

module.exports = {
  VERSION_TIMEOUT_MS,
  HOSTS,
  discover,
  discoverAll,
};
