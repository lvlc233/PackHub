'use strict';

/**
 * PAL 自身的「本地源码重建式」更新：检测 / 任务投递 / 结果读取。
 *
 * 边界（负责人视角）：
 * - 新版本只来自「本机仓库源码」，不是网络。所以不会有「官网拉包」「签名校验」
 *   这类属于分发式更新的东西；这台机器上也没有更新服务器。
 * - 只覆盖 WHITELIST 里的运行时代码；数据目录、用户配置、整合包一律不碰。
 * - 检测用内容 hash，不看 mtime：同步会保留时间戳，看时间会漏报。
 * - 真正的替换必须在主进程退出后进行（Windows 会锁正在运行的 js），
 *   所以这里只写任务文件并拉起独立更新器，替换由 updater.js 完成。
 *
 * 本文件刻意不 require('electron')，纯 node 可跑，便于单测。
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

/** 参与同步的白名单：与 pack.ps1 的复制范围一致。updater.js 在 resources 根，不在此列。 */
const FILES = Object.freeze(['main.js', 'preload.js', 'package.json']);
const DIRS = Object.freeze(['renderer', 'services']);
/** 结果 / 任务文件名（放在 resources 根或 userData，不进白名单）。 */
const TASK_FILE = '.update-task.json';
const RESULT_FILE = 'update-result.json';

/** 源码根上溯的默认层数：resources/app → resources → PAL-win32-x64 → dist → pal-desktop。 */
const SOURCE_UP_LEVELS = 4;

/** 从 app 目录定位源码根。可用 PAL_SOURCE_ROOT 覆盖（测试 / 自定义布局）。 */
function resolveSourceRoot(appDir, env = process.env) {
  const override = String(env.PAL_SOURCE_ROOT || '').trim();
  const candidates = override ? [path.resolve(override)] : [];
  if (!override) {
    let cur = path.resolve(appDir);
    for (let i = 0; i < SOURCE_UP_LEVELS; i += 1) {
      cur = path.dirname(cur);
      candidates.push(cur);
    }
  }
  for (const dir of candidates) {
    if (isSourceRoot(dir, appDir)) return dir;
  }
  return null;
}

function isSourceRoot(dir, appDir) {
  if (path.resolve(dir) === path.resolve(appDir)) return false;
  return (
    fs.existsSync(path.join(dir, 'package.json')) &&
    fs.existsSync(path.join(dir, 'main.js')) &&
    fs.existsSync(path.join(dir, 'renderer', 'index.html')) &&
    fs.existsSync(path.join(dir, 'services', 'pal.js'))
  );
}

/** 收集白名单下的所有文件，返回相对路径（正斜杠）→ 绝对路径。 */
function collectFiles(root) {
  const out = new Map();
  for (const rel of FILES) {
    const abs = path.join(root, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) out.set(rel, abs);
  }
  for (const rel of DIRS) {
    const base = path.join(root, rel);
    if (!fs.existsSync(base)) continue;
    const walk = (dir) => {
      for (const name of fs.readdirSync(dir).sort()) {
        const abs = path.join(dir, name);
        const relPath = path.relative(root, abs).split(path.sep).join('/');
        const stat = fs.statSync(abs);
        if (stat.isDirectory()) walk(abs);
        else if (stat.isFile()) out.set(relPath, abs);
      }
    };
    walk(base);
  }
  return out;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * 对比源码与产物。返回：
 * { available, sourceRoot, currentVersion, sourceVersion, changed:[相对路径], missing:[相对路径] }
 * changed 是内容不同，missing 是产物缺失（同样算需要更新）。
 */
function scanChanges(appDir) {
  const sourceRoot = resolveSourceRoot(appDir);
  const base = { available: false, sourceRoot, currentVersion: '', sourceVersion: '', changed: [], missing: [] };
  if (!sourceRoot) return base;
  try {
    base.currentVersion = versionOf(path.join(appDir, 'package.json'));
    base.sourceVersion = versionOf(path.join(sourceRoot, 'package.json'));
    const source = collectFiles(sourceRoot);
    const app = collectFiles(appDir);
    for (const [rel, srcFile] of source) {
      const appFile = app.get(rel);
      if (!appFile) {
        base.missing.push(rel);
        continue;
      }
      if (sha256(srcFile) !== sha256(appFile)) base.changed.push(rel);
    }
    // 产物多出来的文件不算「更新」：可能是旧版残留，交给清理流程，不在这里制造噪音。
    base.available = base.changed.length > 0 || base.missing.length > 0;
    return base;
  } catch (err) {
    return { ...base, error: err && err.message ? err.message : String(err) };
  }
}

function versionOf(pkgFile) {
  try {
    return String(JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version || '');
  } catch {
    return '';
  }
}

/**
 * 投递更新任务：写任务文件 + 拉起独立更新器进程。
 * 更新器自己等本进程退出后再替换，所以这里返回后主进程就可以安全 app.exit()。
 */
function applyUpdate(appDir, exePath, pid, userDataDir) {
  const sourceRoot = resolveSourceRoot(appDir);
  if (!sourceRoot) {
    throw Object.assign(new Error('找不到本机源码目录，无法自动更新'), {
      code: 'source-not-found',
      hint: '设置了 PAL_SOURCE_ROOT 时请确认它指向含 main.js / renderer / services 的目录。',
    });
  }
  const scan = scanChanges(appDir);
  if (!scan.available) {
    return { started: false, reason: 'already-current' };
  }

  const resourcesDir = path.dirname(appDir);
  const updater = path.join(resourcesDir, 'updater.js');
  if (!fs.existsSync(updater)) {
    throw Object.assign(new Error('更新器缺失，无法完成更新'), {
      code: 'updater-missing',
      hint: 'PAL 安装不完整：resources/updater.js 不在。请用完整包 reinstall。',
    });
  }

  const task = {
    sourceRoot,
    appDir,
    exePath,
    pid,
    // 结果写到 userData：不在替换白名单内，重启后由主进程读走。
    resultFile: path.join(userDataDir, RESULT_FILE),
    at: new Date().toISOString(),
    files: [...scan.changed, ...scan.missing],
  };
  const taskFile = path.join(resourcesDir, TASK_FILE);
  fs.writeFileSync(taskFile, `${JSON.stringify(task, null, 2)}\n`, 'utf8');

  // ELECTRON_RUN_AS_NODE=1 让 PAL.exe 以纯 node 运行更新器——不依赖系统装了 node。
  const child = spawn(exePath, [updater], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  child.on('error', () => {
    /* 子进程起不来时任务文件还在；下次启动会提示失败，不静默吞掉 */
  });
  child.unref();
  return { started: true, files: task.files.length, sourceRoot };
}

/** 读取并消费上次更新结果（读后删除），主进程启动时调一次。 */
function takeResult(userDataDir) {
  const file = path.join(userDataDir, RESULT_FILE);
  if (!fs.existsSync(file)) return null;
  try {
    const result = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.rmSync(file, { force: true });
    return result && typeof result === 'object' ? result : null;
  } catch {
    fs.rmSync(file, { force: true });
    return null;
  }
}

module.exports = {
  FILES,
  DIRS,
  TASK_FILE,
  RESULT_FILE,
  SOURCE_UP_LEVELS,
  resolveSourceRoot,
  isSourceRoot,
  collectFiles,
  sha256,
  scanChanges,
  versionOf,
  applyUpdate,
  takeResult,
};
