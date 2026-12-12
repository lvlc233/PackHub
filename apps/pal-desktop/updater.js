'use strict';

/**
 * PAL 自更新器：独立进程，在主进程退出后替换运行时代码并重新启动 PAL。
 *
 * 用 `ELECTRON_RUN_AS_NODE=1 PAL.exe updater.js` 启动——不依赖系统装了 node。
 * 为什么必须独立进程：Windows 会锁住正在运行的 main.js / renderer 文件，
 * 主进程自己改不了自己；必须它先退出，更新器再落盘。
 *
 * 安全边界：
 * - 只替换 selfUpdate.js 白名单里的文件（main/preload/package + renderer/ + services/）。
 * - 替换前把原文件备份到 resources/.update-backup；任一步失败就回滚。
 * - YAML/数据目录/整合包一个不碰。
 * - 任务文件里记 PID，等它真的退出才动手，避免半替换。
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

// __dirname / __filename 在 ELECTRON_RUN_AS_NODE 下就是脚本所在目录。
const RES_DIR = path.dirname(__filename);
const TASK_FILE = path.join(RES_DIR, '.update-task.json');
const BACKUP_DIR = path.join(RES_DIR, '.update-backup');
const STAGE_DIR = path.join(RES_DIR, '.update-stage');

const WHITELIST_FILES = ['main.js', 'preload.js', 'package.json'];
const WHITELIST_DIRS = ['renderer', 'services'];

const log = [];
function note(msg) {
  log.push(`${new Date().toISOString()} ${msg}`);
  try {
    fs.appendFileSync(path.join(RES_DIR, 'updater.log'), `${log[log.length - 1]}\n`, 'utf8');
  } catch {
    /* 日志写不进去不能阻止更新 */
  }
}

let resultFile = path.join(RES_DIR, 'update-result.json'); // 任务里会给正式路径

function writeResult(result) {
  try {
    fs.mkdirSync(path.dirname(resultFile), { recursive: true });
    fs.writeFileSync(resultFile, `${JSON.stringify({ ...result, at: new Date().toISOString(), log }, null, 2)}\n`, 'utf8');
  } catch {
    /* 结果写不进去：启动时没有提示，但代码已替换，至少软件能用 */
  }
}

function waitForExit(pid, timeoutMs = 30000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      let alive = false;
      try {
        process.kill(pid, 0);
        alive = true;
      } catch {
        alive = false;
      }
      if (!alive) return resolve();
      if (Date.now() - started > timeoutMs) {
        return reject(new Error(`主进程 ${pid} 在 ${timeoutMs}ms 内未退出`));
      }
      setTimeout(check, 150);
    };
    check();
  });
}

function rm(target) {
  fs.rmSync(target, { recursive: true, force: true });
}

function copyInto(srcRoot, dstRoot) {
  for (const rel of WHITELIST_FILES) {
    const src = path.join(srcRoot, rel);
    if (!fs.existsSync(src)) throw new Error(`源码缺少 ${rel}`);
    fs.copyFileSync(src, path.join(dstRoot, rel));
  }
  for (const rel of WHITELIST_DIRS) {
    const src = path.join(srcRoot, rel);
    if (!fs.existsSync(src)) throw new Error(`源码缺少 ${rel}/`);
    fs.cpSync(src, path.join(dstRoot, rel), { recursive: true });
  }
}

/** 把当前产物备份到 BACKUP_DIR（只备份白名单）。 */
function backup(appDir) {
  rm(BACKUP_DIR);
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  copyInto(appDir, BACKUP_DIR);
}

/** 回滚：从 BACKUP_DIR 拷回 appDir。 */
function rollback(appDir) {
  if (!fs.existsSync(BACKUP_DIR)) return;
  try {
    copyInto(BACKUP_DIR, appDir);
    note('已回滚到更新前的代码');
  } catch (err) {
    note(`回滚失败：${err.message}`);
  }
}

function stage(sourceRoot) {
  rm(STAGE_DIR);
  fs.mkdirSync(STAGE_DIR, { recursive: true });
  copyInto(sourceRoot, STAGE_DIR);
}

/** 从 STAGE_DIR 原子落盘到 appDir：先写 .new，再逐个 rename。 */
function install(appDir) {
  const moves = [];
  // 文件
  for (const rel of WHITELIST_FILES) {
    const src = path.join(STAGE_DIR, rel);
    const dst = path.join(appDir, rel);
    const tmp = `${dst}.new`;
    fs.copyFileSync(src, tmp);
    moves.push([tmp, dst]);
  }
  // 目录：逐个文件先写 .new 再 rename，保留目录结构
  for (const rel of WHITELIST_DIRS) {
    const walk = (dir) => {
      for (const name of fs.readdirSync(dir)) {
        const abs = path.join(dir, name);
        const stat = fs.statSync(abs);
        if (stat.isDirectory()) {
          walk(abs);
        } else {
          const relPath = path.relative(STAGE_DIR, abs).split(path.sep).join('/');
          const dst = path.join(appDir, relPath);
          const tmp = `${dst}.new`;
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(abs, tmp);
          moves.push([tmp, dst]);
        }
      }
    };
    walk(path.join(STAGE_DIR, rel));
  }
  for (const [tmp, dst] of moves) fs.renameSync(tmp, dst);
  note(`已落盘 ${moves.length} 个文件`);
}

function relaunch(exePath) {
  if (!exePath || !fs.existsSync(exePath)) {
    note(`重启失败：找不到 ${exePath}`);
    return;
  }
  const env = { ...process.env };
  // 关键：去掉 ELECTRON_RUN_AS_NODE，否则重启出来的是 node 而不是 GUI。
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(exePath, [], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    cwd: path.dirname(exePath),
    env,
  });
  child.on('error', (err) => note(`重启进程失败：${err.message}`));
  child.unref();
  note('已拉起新进程');
}

async function main() {
  note('更新器启动');
  if (!fs.existsSync(TASK_FILE)) {
    note('没有任务文件，退出');
    return;
  }
  let task;
  try {
    task = JSON.parse(fs.readFileSync(TASK_FILE, 'utf8'));
  } catch (err) {
    note(`任务文件损坏：${err.message}`);
    fs.rmSync(TASK_FILE, { force: true });
    writeResult({ ok: false, error: '更新任务损坏，请重试' });
    return;
  }
  fs.rmSync(TASK_FILE, { force: true });
  if (task.resultFile) resultFile = task.resultFile;
  note(`任务：${task.files.length} 个文件，来源 ${task.sourceRoot}`);

  try {
    await waitForExit(task.pid);
    note('主进程已退出');
  } catch (err) {
    note(`等待主进程退出失败：${err.message}`);
    writeResult({ ok: false, error: err.message });
    return;
  }

  try {
    backup(task.appDir);
    note('已备份当前代码');
    stage(task.sourceRoot);
    note('已暂存新代码');
    install(task.appDir);
    rm(STAGE_DIR);
    rm(BACKUP_DIR);
    writeResult({ ok: true, files: task.files.length });
    note('更新完成');
  } catch (err) {
    note(`更新失败：${err.message}`);
    rollback(task.appDir);
    rm(STAGE_DIR);
    writeResult({ ok: false, error: err.message });
  }

  // 无论成功失败都重启：失败时至少回到能用的旧版本，用户能看到结果提示。
  relaunch(task.exePath);
}

main().catch((err) => {
  note(`致命错误：${err && err.stack ? err.stack : String(err)}`);
  writeResult({ ok: false, error: String(err && err.message ? err.message : err) });
});
