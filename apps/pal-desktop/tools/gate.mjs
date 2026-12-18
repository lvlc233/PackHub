#!/usr/bin/env node
// PAL Desktop 端到端质量门（CONTRACT.md §7）。
//
// 用法：
//   node tools/gate.mjs                 # 开发态：electron .（默认）
//   node tools/gate.mjs --exe           # 打包态：dist\PAL-win32-x64\PAL.exe
//   node tools/gate.mjs --only=ime-search,modal-focus   # 只跑部分条目
//   node tools/gate.mjs --keep          # 保留临时目录（默认失败时保留）
//
// 流程：临时 PACKHUB_HOME → 真实 pal install 造实例 → 注入假 pal（记录 argv，可控
// start/stop/restart）→ 启动应用 → CDP 连页面 → 逐条断言 → PASS/FAIL 清单。
// 假 pal 的注入和真实 CLI 的用途都会打印在报告里（契约要求记录用了哪种）。

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { attachBrowser } from './cdp.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXTURE = 'G:\\work\\packhub\\test\\fixtures\\packs\\team-conventions';

const PAGES = ['instances', 'packs', 'projects', 'hosts', 'settings'];
const PAGE_LABEL = { instances: '实例', packs: '整合包', projects: '项目', hosts: '宿主', settings: '设置' };
const PAL_METHODS = [
  'list',
  'start',
  'stop',
  'restart',
  'install',
  'health',
  'hosts',
  'packs',
  'pickDirectory',
  'scanProject',
  'dataHome',
  'core',
  'appInfo',
  'openPath',
  'openExternal',
  'revealLogs',
  // 以下 5 个是 preload 实际提供、页面依赖的（窗口控制 + 日志尾部），一并校验
  'logTail',
  'uiPrefs',
  'minimize',
  'maximize',
  'close',
  'isMaximized',
  // v3：生命周期 / 模式 / 文件选择（CONTRACT-v3 §5）
  'update',
  'remove',
  'adopt',
  'interfaces',
  'pickFile',
  'registries',
  // 任务书（CONTRACT §3.4）
  'book',
  'bookConfirm'
];
const PLACEHOLDER = /还没接|占位|敬请期待|即将上线|coming\s*soon|尚未实现|TODO|FIXME/i;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- 参数 ----------

function printHelp() {
  console.log(`PAL Desktop 质量门

  node tools/gate.mjs [选项]

  --exe                跑打包后的 exe（默认 dist\\PAL-win32-x64\\PAL.exe）
  --exe-path <path>    指定 exe 路径
  --keep               保留临时目录
  --only <ids>         只跑指定条目（逗号分隔）
  --real-pal           start/stop/restart 用真实 CLI（默认用假 pal 注入）
  --port <n>           指定 CDP 端口（默认自动选空闲端口）
  --startup-timeout <ms>  启动超时（默认 45000）
  --verbose            打印应用 stdout/stderr
`);
}

function parseArgs(argv) {
  const opts = {
    exe: false,
    exePath: path.join(ROOT, 'dist', 'PAL-win32-x64', 'PAL.exe'),
    keep: false,
    only: null,
    realPal: false,
    port: null,
    startupTimeout: 45000,
    verbose: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    const eq = raw.startsWith('--') ? raw.indexOf('=') : -1;
    const arg = eq > 0 ? raw.slice(0, eq) : raw;
    const inline = eq > 0 ? raw.slice(eq + 1) : undefined;
    const need = () => {
      if (inline !== undefined) return inline;
      const value = argv[i + 1];
      if (value === undefined) {
        console.error(`参数 ${arg} 缺少值`);
        process.exit(2);
      }
      i += 1;
      return value;
    };
    switch (arg) {
      case '--exe':
        opts.exe = true;
        break;
      case '--exe-path':
        opts.exePath = path.resolve(need());
        opts.exe = true;
        break;
      case '--keep':
        opts.keep = true;
        break;
      case '--only':
        opts.only = new Set(need().split(',').map((s) => s.trim()).filter(Boolean));
        break;
      case '--real-pal':
        opts.realPal = true;
        break;
      case '--port':
        opts.port = Number(need());
        break;
      case '--startup-timeout':
        opts.startupTimeout = Number(need());
        break;
      case '--verbose':
        opts.verbose = true;
        break;
      case '--help':
      case '-h':
        printHelp();
        process.exit(0);
        break;
      default:
        if (arg.startsWith('--')) {
          console.error(`未知参数: ${arg}（--help 看用法）`);
          process.exit(2);
        }
    }
  }
  return opts;
}

// ---------- 小工具 ----------

function rel(p) {
  const r = path.relative(ROOT, p);
  return r && !r.startsWith('..') ? r : p;
}

function quoteForCmd(value) {
  const s = String(value);
  return /[\s"&|<>^]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

function run(file, args, { env, cwd = ROOT, timeout = 60000, shell = false, label = '' } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, args, {
        cwd,
        env,
        shell,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err.message), timedOut: false, error: err, label });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeout);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${err.message}`, timedOut, error: err, label });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, label });
    });
  });
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function readJsonFile(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function readLines(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim());
  } catch {
    return [];
  }
}

function tail(text, n = 4000) {
  const s = String(text || '');
  return s.length > n ? s.slice(-n) : s;
}

/**
 * Windows 的 process.env 键是 `Path` 而不是 `PATH`；直接 `env.PATH = ...` 会造出第二个键，
 * 子进程拿到的可能仍是原来的 Path（或被空串覆盖）。按不区分大小写找真实键，只保留一个。
 */
function prependEnvPath(env, dir) {
  const keys = Object.keys(env).filter((key) => key.toUpperCase() === 'PATH');
  const key = keys[0] || 'PATH';
  for (const extra of keys.slice(1)) delete env[extra];
  const current = env[key] || '';
  env[key] = current ? `${dir};${current}` : String(dir);
  return key;
}

// ---------- CDP 页面脚本 ----------

// 在每次文档加载前注入：捕获早期错误/CSP/未处理 Promise，并提供 shadow DOM 内查询。
const INIT_SCRIPT = String.raw`
(() => {
  const win = window;
  win.__gateErrors = win.__gateErrors || [];
  win.__gateCsp = win.__gateCsp || [];
  win.addEventListener('error', (e) => {
    win.__gateErrors.push('error: ' + (e.message || String(e.error || '')));
  });
  win.addEventListener('unhandledrejection', (e) => {
    win.__gateErrors.push('unhandledrejection: ' + String(e.reason && e.reason.message ? e.reason.message : e.reason));
  });
  document.addEventListener('securitypolicyviolation', (e) => {
    win.__gateCsp.push((e.violatedDirective || 'csp') + ' ' + (e.blockedURI || ''));
  });
  const deepAll = (sel, root) => {
    const out = [];
    const walk = (r) => {
      for (const el of r.querySelectorAll(sel)) out.push(el);
      for (const el of r.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
    };
    walk(root || document);
    return out;
  };
  const pathOf = (el) => {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 5) {
      let s = node.tagName.toLowerCase();
      if (node.id) { parts.unshift(s + '#' + node.id); break; }
      const cls = typeof node.className === 'string' ? node.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
      if (cls) s += '.' + cls;
      const testid = node.getAttribute && node.getAttribute('data-testid');
      if (testid) s += '[' + testid + ']';
      parts.unshift(s);
      node = node.parentElement || (node.getRootNode && node.getRootNode().host);
    }
    return parts.join(' > ');
  };
  win.__gate = {
    deepAll,
    deepOne(sel, root) { return deepAll(sel, root)[0] || null; },
    deepActive() {
      let el = document.activeElement;
      while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
      return el;
    },
    textOf(root) {
      let out = '';
      const walk = (node) => {
        if (!node) return;
        if (node.shadowRoot) walk(node.shadowRoot);
        for (const child of node.childNodes || []) {
          if (child.nodeType === 3) out += child.nodeValue + ' ';
          else if (child.nodeType === 1) {
            if (/^(STYLE|SCRIPT|TEMPLATE)$/.test(child.tagName)) continue;
            walk(child);
          }
        }
      };
      walk(root);
      return out.replace(/\s+/g, ' ').trim();
    },
    visible(el) {
      if (!el) return false;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05 && r.width > 0 && r.height > 0;
    },
    path: pathOf,
    describe(el) {
      if (!el) return 'null';
      return pathOf(el) + (el.innerText ? ' text=' + JSON.stringify(el.innerText.slice(0, 60)) : '');
    }
  };
})();
`;

// ---------- 环境准备 ----------

function resolvePalBin() {
  if (process.env.PAL_BIN && fs.existsSync(process.env.PAL_BIN)) return process.env.PAL_BIN;
  const where = spawnSync('where.exe', ['pal'], { encoding: 'utf8', windowsHide: true });
  const candidates = String(where.stdout || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((p) => /\.(cmd|exe)$/i.test(p));
  if (candidates.length) return candidates[0];
  const whereCmd = spawnSync('where.exe', ['pal.cmd'], { encoding: 'utf8', windowsHide: true });
  const cmdCandidates = String(whereCmd.stdout || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (cmdCandidates.length) return cmdCandidates[0];
  throw new Error('PATH 里找不到 pal（pal.cmd / pal.exe）。先确认 `pal --version` 可用，或设置 PAL_BIN。');
}

async function prepare(ctx) {
  ctx.work = await fsp.mkdtemp(path.join(os.tmpdir(), 'pal-gate-'));
  ctx.home = path.join(ctx.work, 'home');
  ctx.userData = path.join(ctx.work, 'userdata');
  ctx.bin = path.join(ctx.work, 'bin');
  ctx.artifacts = path.join(ctx.work, 'artifacts');
  ctx.logs = {
    install: path.join(ctx.work, 'install.log'),
    list: path.join(ctx.work, 'list.log'),
    appOut: path.join(ctx.work, 'app.stdout.log'),
    appErr: path.join(ctx.work, 'app.stderr.log'),
    fake: path.join(ctx.work, 'fake-pal-calls.jsonl'),
    state: path.join(ctx.work, 'fake-state.json'),
    health: path.join(ctx.work, 'fake-health.json'),
    book: path.join(ctx.work, 'fake-book.json'),
    bookFail: path.join(ctx.work, 'fake-book-fail'),
    openExternal: path.join(ctx.work, 'open-external.jsonl'),
    windows: path.join(ctx.work, 'windows.jsonl')
  };
  for (const dir of [ctx.home, ctx.userData, ctx.bin, ctx.artifacts]) {
    await fsp.mkdir(dir, { recursive: true });
  }

  ctx.pal = resolvePalBin();
  console.log(`[setup] PAL CLI: ${ctx.pal}`);
  console.log(`[setup] PACKHUB_HOME: ${ctx.home}`);

  const env = { ...process.env, PACKHUB_HOME: ctx.home };
  delete env.PAL_BIN;
  delete env.ELECTRON_RUN_AS_NODE;

  console.log(`[setup] 真实 CLI 安装实例: pal install ${FIXTURE} --host dsh`);
  const install = await run(ctx.pal, ['install', FIXTURE, '--host', 'dsh'], {
    env,
    cwd: ROOT,
    timeout: 180000,
    shell: true,
    label: 'pal install'
  });
  fs.writeFileSync(
    ctx.logs.install,
    `$ pal install ${FIXTURE} --host dsh\n(exit ${install.code}${install.timedOut ? ', timed out' : ''})\n--- stdout ---\n${install.stdout}\n--- stderr ---\n${install.stderr}\n`
  );
  if (install.timedOut) throw new Error(`pal install 超时（180s）。日志: ${ctx.logs.install}`);
  if (install.code !== 0) {
    throw new Error(`pal install 失败（exit ${install.code}）\n复跑: set PACKHUB_HOME=${ctx.home} && pal install "${FIXTURE}" --host dsh\n${tail(install.stderr || install.stdout)}`);
  }

  console.log('[setup] 真实 CLI 读取 pal list --json');
  const list = await run(ctx.pal, ['list', '--json'], {
    env,
    cwd: ROOT,
    timeout: 30000,
    shell: true,
    label: 'pal list'
  });
  fs.writeFileSync(
    ctx.logs.list,
    `$ pal list --json\n(exit ${list.code})\n--- stdout ---\n${list.stdout}\n--- stderr ---\n${list.stderr}\n`
  );
  if (list.code !== 0) throw new Error(`pal list 失败（exit ${list.code}）：${tail(list.stderr || list.stdout)}`);
  let parsed;
  try {
    parsed = JSON.parse(list.stdout);
  } catch {
    throw new Error(`pal list --json 输出不是 JSON。前 200 字：${String(list.stdout).slice(0, 200)}`);
  }
  if (!Array.isArray(parsed.instances) || parsed.instances.length === 0) {
    throw new Error(`pal install 之后 pal list 没有实例。输出：${tail(list.stdout)}`);
  }
  ctx.realInstances = parsed.instances;
  ctx.realBroken = parsed.broken || [];
  ctx.instance = parsed.instances[0];
  console.log(`[setup] 实例: ${ctx.instance.name} (${ctx.instance.id}) status=${ctx.instance.status}`);

  if (!ctx.opts.realPal) {
    await setupFakePal(ctx);
    console.log(`[setup] 动作注入假 pal: ${ctx.fakePalCmd}（start/stop/restart 记录 argv；list 返回真实实例）`);
  } else {
    ctx.fakePalCmd = null;
    console.log('[setup] 动作走真实 CLI（注意：真实 start 可能起不了 dsh，失败即门禁失败）');
  }
}

// 假 pal：list 返回真实实例；start/stop/restart 改 fake state 并记录 argv。
// 结构模拟真实 CLI：JSON 只写 stdout，调用记录写 JSONL。
const FAKE_PAL_SOURCE = String.raw`import fs from 'node:fs';

const stateFile = process.env.PAL_FAKE_STATE;
const logFile = process.env.PAL_FAKE_LOG;
const argv = process.argv.slice(2);
const command = argv[0] || '';
const rest = argv.slice(1);

function appendLog(extra) {
  try {
    fs.appendFileSync(logFile, JSON.stringify({ command, argv, at: new Date().toISOString(), ...extra }) + '\n');
  } catch {}
}

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return { instances: [], broken: [] }; }
}
function writeState(state) {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
}
function emit(value) {
  process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value));
}
function fail(message) {
  process.stderr.write(message + '\n');
  process.exit(1);
}
function find(name) {
  const state = readState();
  return { state, inst: state.instances.find((i) => i.name === name || i.id === name) };
}
function setRuntime(inst, status, runtime) {
  inst.status = status;
  Object.assign(inst, runtime);
  if (status === 'running') {
    inst.ports = [5173];
    inst.port = 5173;
    inst.url = 'http://127.0.0.1:5173/';
    inst.startedAt = new Date().toISOString();
    inst.pid = { spawnPid: 4242, listenPid: 4242 };
  } else {
    inst.ports = [];
    delete inst.port;
    delete inst.url;
    delete inst.pid;
    delete inst.startedAt;
  }
}

if (command === '--version' || command === '-v' || command === 'version') {
  emit('0.0.1');
  process.exit(0);
}

if (command === 'list') {
  const state = readState();
  appendLog({ ok: true });
  emit({ instances: state.instances, broken: state.broken || [] });
  process.exit(0);
}

// 桌面端界面表：pal interfaces <name> --on desktop --json（CLI 是唯一权威，fake 只按契约回形状）。
if (command === 'interfaces') {
  const name = rest.find((a) => !a.startsWith('--')) || '';
  appendLog({ ok: true, name, listInterfaces: true, command: 'interfaces' });
  emit({
    protocol: 1,
    build: 'gate',
    harness: 'dsh',
    label: 'DSH',
    client: 'desktop',
    default: 'web',
    interfaces: [
      { id: 'web', label: '网页（web profile）', surface: 'web', ownership: 'managed', default: true, available: true },
      { id: 'app', label: '桌面窗口（Electron app）', surface: 'window', ownership: 'delegated', default: false, available: true }
    ]
  });
  process.exit(0);
}

// 宿主发现：pal hosts --json（桌面端宿主页的唯一数据源；七张卡与可用状态都来自这里）。
if (command === 'hosts') {
  appendLog({ ok: true });
  const pairs = [
    ['dsh', 'DSH'], ['claude-code', 'Claude Code'], ['codex', 'Codex'], ['opencode', 'OpenCode'],
    ['workbody', 'Workbody'], ['hermes', 'Hermes'], ['antigravity', 'Antigravity']
  ];
  emit({
    protocol: 1,
    build: 'gate',
    runtime: { node: process.version, platform: process.platform, arch: process.arch, pal: '0.0.1', home: '' },
    hosts: pairs.map((pair) => ({
      id: pair[0],
      label: pair[1],
      kind: 'host',
      available: true,
      commandPath: '/fake/bin/' + pair[0],
      version: '1.0.0',
      startable: true,
      ...(pair[0] === 'codex'
        ? {
            desktop: {
              defaultMode: 'app',
              modes: [
                { id: 'app', label: '桌面 app（ChatGPT）', kind: 'app', surface: 'window', ownership: 'delegated' }
              ],
              apps: [{ mode: 'app', ok: true, path: '/fake/chatgpt-desktop.exe', source: 'WindowsApps 执行别名 chatgpt-desktop.exe' }]
            }
          }
        : {}),
      ...(pair[0] === 'claude-code'
        ? {
            desktop: {
              defaultMode: null,
              modes: [],
              apps: []
            }
          }
        : {})
    }))
  });
  process.exit(0);
}

if (command === 'start' || command === 'restart') {
  const name = rest.find((a) => !a.startsWith('--')) || '';
  const { state, inst } = find(name);
  if (!inst) fail('fake-pal: instance not found: ' + name);
  setRuntime(inst, 'running');
  writeState(state);
  appendLog({ ok: true, name });
  emit('started ' + name);
  process.exit(0);
}

if (command === 'stop') {
  const name = rest.find((a) => !a.startsWith('--')) || '';
  const { state, inst } = find(name);
  if (!inst) fail('fake-pal: instance not found: ' + name);
  setRuntime(inst, 'installed');
  writeState(state);
  appendLog({ ok: true, name });
  emit('stopped ' + name);
  process.exit(0);
}

if (command === 'health') {
  const name = rest.find((a) => !a.startsWith('--')) || '';
  // QA 可写一份覆盖样本（PAL_FAKE_HEALTH）：用来验证「有 fail 时退出码 1、核心层仍解析 checks」。
  const override = process.env.PAL_FAKE_HEALTH;
  if (override && fs.existsSync(override)) {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(override, 'utf8'));
    } catch (err) {
      fail('fake-pal: PAL_FAKE_HEALTH 不是 JSON: ' + err.message);
    }
    appendLog({ ok: data.ok !== false, name, healthOverride: true });
    emit(data);
    process.exit(data.ok === false ? 1 : 0);
  }
  const { inst } = find(name);
  // 形状与 CONTRACT-v3 §4.2 一致：checks 是 [{ name, status: ok|warn|fail, detail }]。
  const checks = [
    { name: 'record', status: 'ok', detail: 'instance.json 可读' },
    { name: 'baseline', status: 'warn', detail: '没有 baseline.json（老实例）' }
  ];
  if (inst && inst.lastError && inst.lastError.message) {
    checks.push({ name: 'status', status: 'fail', detail: '启动失败：' + inst.lastError.message });
  }
  const failed = checks.some((c) => c.status === 'fail');
  appendLog({ ok: !failed, name, checks: checks.length });
  emit({
    id: inst ? inst.id : undefined,
    name,
    status: inst ? inst.status : 'unknown',
    ok: !failed,
    checks
  });
  process.exit(failed ? 1 : 0);
}

if (command === 'book') {
  const projectAt = argv.indexOf('--project');
  const project = projectAt >= 0 ? (argv[projectAt + 1] || '') : '';
  const override = process.env.PAL_FAKE_BOOK;
  const failFile = process.env.PAL_FAKE_BOOK_FAIL;
  const readBook = function () {
    try {
      return override && fs.existsSync(override) ? JSON.parse(fs.readFileSync(override, 'utf8')) : null;
    } catch {
      return null;
    }
  };
  const noBook = function () {
    // 无任务书也是合法的“查过一次”：先记调用再按 CLI 的 not-found 退 1（门禁据此核对 --project 参数）
    appendLog({ ok: false, action: 'status', project: project, code: 'not-found' });
    process.stderr.write('x 这个目录里没有任务书：' + project + '\n  装一个带任务书的包\ncode: not-found\n');
    process.exit(1);
  };
  if (rest[0] === 'confirm') {
    const stage = rest[1] || '';
    if (failFile && fs.existsSync(failFile)) {
      process.stderr.write('x 确认不了这一步：' + stage + '\n  这一步现在不能确认\ncode: invalid-input\n');
      process.exit(1);
    }
    const view = readBook();
    if (!view) noBook();
    const done = Array.isArray(view.done) ? view.done.slice() : [];
    if (!done.includes(stage)) done.push(stage);
    const stages = (Array.isArray(view.stages) ? view.stages : []).map(function (s) {
      if (!done.includes(s.id)) return Object.assign({}, s, { status: 'todo', by: undefined });
      return Object.assign({}, s, {
        status: 'done',
        by: s.id === stage ? 'confirm' : (s.by || 'evidence')
      });
    });
    const next = stages.find(function (s) { return !done.includes(s.id); });
    const normalized = stages.map(function (s) {
      if (done.includes(s.id)) return s;
      return Object.assign({}, s, { status: next && s.id === next.id ? 'current' : 'todo' });
    });
    const updated = Object.assign({}, view, {
      done: done,
      stages: normalized,
      available: normalized.filter(function(s) { return s.status !== 'done'; }).map(function(s) { return s.id; }),
      complete: !next && normalized.length > 0
    });
    if (next) updated.current = next.id;
    else delete updated.current;
    try {
      if (override) fs.writeFileSync(override, JSON.stringify(updated, null, 2));
    } catch {}
    appendLog({ ok: true, action: 'confirm', stage: stage, project: project });
    emit(updated);
    process.exit(0);
  }
  const view = readBook();
  if (!view) noBook();
  appendLog({ ok: true, action: 'status', project: project });
  emit(view);
  process.exit(0);
}

if (command === 'install') {
  appendLog({ ok: true });
  emit('installed (fake)');
  process.exit(0);
}

appendLog({ ok: true, unknown: true });
emit('');
`;

async function setupFakePal(ctx) {
  const stateFile = ctx.logs.state;
  fs.writeFileSync(
    stateFile,
    JSON.stringify({ instances: ctx.realInstances, broken: ctx.realBroken }, null, 2)
  );
  const script = path.join(ctx.bin, 'fake-pal.mjs');
  fs.writeFileSync(script, FAKE_PAL_SOURCE);
  ctx.fakePalCmd = path.join(ctx.bin, 'pal.cmd');
  fs.writeFileSync(ctx.fakePalCmd, `@echo off\r\n"${process.execPath}" "%~dp0fake-pal.mjs" %*\r\n`);
}

// ---------- 应用启动 / CDP ----------

function electronExe(opts) {
  if (opts.exe) return opts.exePath;
  return path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
}

async function waitPageTarget(browser, timeout) {
  const deadline = Date.now() + timeout;
  let seen = [];
  while (Date.now() < deadline) {
    try {
      const { targetInfos } = await browser.send('Target.getTargets');
      seen = targetInfos;
      const page = targetInfos.find((t) => t.type === 'page' && !String(t.url || '').startsWith('devtools://'));
      if (page) return page;
    } catch {
      /* 还没就绪 */
    }
    await sleep(200);
  }
  throw new Error(
    `等待页面目标超时。现有目标: ${seen.map((t) => `${t.type}:${t.url}`).join(' | ') || '无'}`
  );
}

async function launchApp(ctx) {
  const port = ctx.opts.port || (await freePort());
  const exe = electronExe(ctx.opts);
  if (!fs.existsSync(exe)) {
    throw new Error(
      `${ctx.opts.exe ? '打包产物' : 'Electron'} 不存在: ${exe}\n` +
        (ctx.opts.exe ? '先跑 `npm run pack`（packaging 负责），或传 --exe-path。' : '先 `npm install`。')
    );
  }
  ctx.port = port;
  ctx.appExe = exe;

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_ENABLE_LOGGING;
  Object.assign(env, {
    PACKHUB_HOME: ctx.home,
    PAL_TEST_OPEN_EXTERNAL_LOG: ctx.logs.openExternal,
    PAL_TEST_WINDOWS_LOG: ctx.logs.windows,
    ELECTRON_DISABLE_SECURITY_WARNINGS: '1'
  });
  if (!ctx.opts.realPal) {
    env.PAL_BIN = ctx.fakePalCmd;
    env.PAL_FAKE_STATE = ctx.logs.state;
    env.PAL_FAKE_LOG = ctx.logs.fake;
    env.PAL_FAKE_HEALTH = ctx.logs.health;
    env.PAL_FAKE_BOOK = ctx.logs.book;
    env.PAL_FAKE_BOOK_FAIL = ctx.logs.bookFail;
    prependEnvPath(env, ctx.bin);
  }

  const appArgs = [
    ...(ctx.opts.exe ? [] : ['.']),
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${ctx.userData}`,
    '--no-first-run',
    '--disable-background-networking'
  ];
  console.log(`[setup] 启动应用: ${rel(exe)} ${appArgs.join(' ')}`);
  const proc = spawn(exe, appArgs, {
    cwd: ctx.opts.exe ? path.dirname(exe) : ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false
  });
  ctx.appProc = proc;
  ctx.appExit = null;
  proc.on('exit', (code) => {
    ctx.appExit = code;
  });
  proc.stdout?.on('data', (chunk) => {
    fs.appendFileSync(ctx.logs.appOut, chunk);
    if (ctx.opts.verbose) process.stdout.write(chunk);
  });
  proc.stderr?.on('data', (chunk) => {
    fs.appendFileSync(ctx.logs.appErr, chunk);
    if (ctx.opts.verbose) process.stderr.write(chunk);
  });

  const browser = await attachBrowser(port, { timeout: ctx.opts.startupTimeout });
  ctx.cdp = browser;
  const target = await waitPageTarget(browser, ctx.opts.startupTimeout);
  ctx.targetId = target.targetId;
  ctx.sessionId = await browser.attachTo(target.targetId);

  const consoleErrors = [];
  const consoleWarnings = [];
  const exceptions = [];
  const cspViolations = [];
  const logErrors = [];
  ctx.console = { errors: consoleErrors, warnings: consoleWarnings, exceptions, csp: cspViolations, logErrors };

  browser.on('Runtime.consoleAPICalled', (params, sessionId) => {
    if (sessionId !== ctx.sessionId) return;
    const text = (params.args || [])
      .map((a) => a.value ?? a.description ?? a.preview?.description ?? '')
      .join(' ')
      .trim();
    if (params.type === 'error') consoleErrors.push(text);
    else if (params.type === 'warning') consoleWarnings.push(text);
  });
  browser.on('Runtime.exceptionThrown', (params, sessionId) => {
    if (sessionId !== ctx.sessionId) return;
    const d = params.exceptionDetails || {};
    exceptions.push(d.exception?.description || d.text || 'unknown exception');
  });
  browser.on('Log.entryAdded', (params, sessionId) => {
    if (sessionId !== ctx.sessionId) return;
    const entry = params.entry || {};
    const text = entry.text || '';
    if (entry.source === 'security' || /Content Security Policy/i.test(text)) cspViolations.push(text);
    else if (entry.level === 'error') logErrors.push(text);
  });

  await browser.send('Runtime.enable', {}, { sessionId: ctx.sessionId });
  await browser.send('Page.enable', {}, { sessionId: ctx.sessionId });
  await browser.send('Log.enable', {}, { sessionId: ctx.sessionId });
  await browser.addInitScript(INIT_SCRIPT, { sessionId: ctx.sessionId });

  // 重新加载一次，让 console/CSP 捕获从文档开头生效。
  await browser.send('Page.reload', { ignoreCache: true }, { sessionId: ctx.sessionId });
  await browser.waitFor('document.readyState === "complete"', {
    timeout: Math.min(30000, ctx.opts.startupTimeout),
    sessionId: ctx.sessionId,
    label: '页面加载完成'
  });
  await browser.waitFor('!!window.__gate', { timeout: 10000, sessionId: ctx.sessionId, label: '注入脚本就绪' });
}

// ---------- 页面操作 ----------

async function evaluate(ctx, expression, opts = {}) {
  return ctx.cdp.evaluate(expression, { sessionId: ctx.sessionId, ...opts });
}

async function waitFor(ctx, expression, { timeout = 15000, label = '' } = {}) {
  return ctx.cdp.waitFor(expression, { timeout, sessionId: ctx.sessionId, label });
}

async function gotoPage(ctx, page) {
  await evaluate(ctx, `location.hash = '#/${page}'`);
  await waitFor(ctx, `!!document.querySelector('[data-page="${page}"]')`, {
    timeout: 12000,
    label: `路由到 ${page}`
  });
  // 不用 requestAnimationFrame 等渲染：窗口被遮挡时 rAF 会被节流，evaluate 会挂到超时。
  await sleep(40);
}

/** 等实例列表加载完（有卡或明确的空/错状态），供 --only 单跑时也不抢跑。 */
async function waitForInstanceCards(ctx, { timeout = 20000 } = {}) {
  await waitFor(
    ctx,
    `__gate.deepAll('[data-testid="instance-card"]').length > 0 ||
     !!document.querySelector('[data-testid="instances-empty"],[data-testid="pal-missing"],[data-testid="instances-error"]')`,
    { timeout, label: '实例列表加载' }
  );
}

/** 等懒加载页面进入确定状态：指定 loading testid 消失 + 页面有内容（宿主页等探测结束且六张卡都在）。 */
async function waitPageReady(ctx, page, { timeout = 20000 } = {}) {
  // 先给 ensurePageData() 一个启动窗口：它在 gotoPage 之后异步触发，会先把页面画成 loading。
  // 不等这一下，下面的「没有 loading」可能赶在 loading 出现之前通过，抓到刷新瞬间的半成品状态。
  await sleep(250);
  // 1) 页面自己的 loading testid（ui-pages 统一为 <page>-loading；没有时 catch 不影响）。
  await waitFor(ctx, `!document.querySelector('[data-testid="${page}-loading"]')`, { timeout }).catch(() => {});
  await waitFor(ctx, `!__gate.deepAll('[data-testid*="loading"]').some(__gate.visible)`, { timeout }).catch(() => {});
  // 2) 数据就绪条件：不依赖固定 sleep，--only 单跑任何一条也能等到真实内容。
  const packName = ctx.instance?.pack?.name || '';
  const packShort = packName.split('/').pop();
  const conditions = {
    instances: `__gate.deepAll('[data-testid="instance-card"]').length > 0 ||
      !!document.querySelector('[data-testid="instances-empty"],[data-testid="pal-missing"],[data-testid="instances-error"]')`,
    packs: packName
      ? `(() => { const t = __gate.textOf(document.querySelector('[data-page="packs"]')); return t.includes(${JSON.stringify(
          packShort
        )}) || t.includes(${JSON.stringify(packName)}); })()`
      : `__gate.textOf(document.querySelector('[data-page="packs"]')).length > 40`,
    projects: `!!document.querySelector('[data-page="projects"]')`,
    hosts: `__gate.deepAll('.host-card[data-host]').length === 7`,
    settings: `(() => { const t = __gate.textOf(document.querySelector('[data-page="settings"]')); return t.includes(${JSON.stringify(
      ctx.home
    )}) || t.includes('PACKHUB_HOME'); })()`
  };
  if (conditions[page]) {
    await waitFor(ctx, conditions[page], { timeout, label: `${PAGE_LABEL[page]}数据就绪` }).catch(() => {});
  }
  if (page === 'hosts') {
    // 宿主页的卡名是固定常量（DSH/…），首帧就有：不能用「出现 dsh 文本」判完成。
    // 探测结果是异步回来的：等到 loading 消失**并且**页头给出结论 chip（探测到 N/6 或 探测失败），
    // 才算这个页面进入确定状态；只看 loading 消失会撞上探测还没开始的那一帧。
    await waitFor(
      ctx,
      `(() => {
        const root = document.querySelector('[data-page="hosts"]');
        if (!root) return false;
        if (document.querySelector('[data-testid="hosts-loading"],[data-testid="hosts-loading-note"]')) return false;
        const chips = [...root.querySelectorAll('.chip')].map((el) => el.textContent.trim());
        return chips.some((text) => /探测到\\s*\\d+\\s*\\/\\s*7/.test(text) || /探测失败/.test(text));
      })()`,
      { timeout, label: '宿主探测结束（loading 消失 + 结论 chip 出现）' }
    ).catch(() => {});
  }
}

const BROWSER_PROCESS_NAMES = ['msedge.exe', 'chrome.exe', 'firefox.exe', 'brave.exe', 'opera.exe', 'iexplore.exe'];

/** 当前浏览器进程 PID 快照；用于外链门禁断言“没有新开系统浏览器”。 */
function browserProcessSnapshot() {
  const pids = new Map();
  if (process.platform !== 'win32') return pids;
  const out = spawnSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true });
  for (const line of String(out.stdout || '').split(/\r?\n/)) {
    const m = line.match(/^"([^"]+)","(\d+)"/);
    if (!m) continue;
    const name = m[1].toLowerCase();
    if (BROWSER_PROCESS_NAMES.includes(name)) pids.set(m[2], name);
  }
  return pids;
}

// 读取 exe 的版本资源与图标组（16/32/48/256 四档都从 Shell 真取一次）。
const EXE_METADATA_PS = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$exe = '__EXE__'
$vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
if (-not ('PalGateIconCheck' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PalGateIconCheck {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern int ExtractIconEx(string file, int index, IntPtr[] large, IntPtr[] small, int count);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern IntPtr LoadLibraryEx(string fileName, IntPtr hFile, uint flags);
  [DllImport("kernel32.dll")] public static extern bool FreeLibrary(IntPtr module);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr FindResource(IntPtr module, IntPtr name, IntPtr type);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr LoadResource(IntPtr module, IntPtr resource);
  [DllImport("kernel32.dll")] public static extern IntPtr LockResource(IntPtr data);
  [DllImport("kernel32.dll")] public static extern uint SizeofResource(IntPtr module, IntPtr resource);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern uint PrivateExtractIcons(string file, int index, int cx, int cy, IntPtr[] icons, uint[] ids, uint count, uint flags);
  [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr handle);
  public static int GroupCount(string file) { return ExtractIconEx(file, -1, null, null, 0); }
  public static int[] GroupWidths(string file) {
    IntPtr module = LoadLibraryEx(file, IntPtr.Zero, 2);
    if (module == IntPtr.Zero) throw new Exception("LoadLibraryEx 失败");
    try {
      IntPtr res = FindResource(module, new IntPtr(1), new IntPtr(14));
      if (res == IntPtr.Zero) throw new Exception("找不到 RT_GROUP_ICON 1");
      uint size = SizeofResource(module, res);
      IntPtr data = LockResource(LoadResource(module, res));
      if (data == IntPtr.Zero || size < 6) throw new Exception("RT_GROUP_ICON 读取失败");
      byte[] buffer = new byte[size];
      Marshal.Copy(data, buffer, 0, (int)size);
      int count = BitConverter.ToUInt16(buffer, 4);
      int[] widths = new int[count];
      for (int i = 0; i < count; i++) widths[i] = buffer[6 + i * 14];
      return widths;
    } finally { FreeLibrary(module); }
  }
  public static string Render(string file, int size) {
    IntPtr[] icons = new IntPtr[1];
    uint[] ids = new uint[1];
    uint got = PrivateExtractIcons(file, 0, size, size, icons, ids, 1, 0);
    if (got == 0 || icons[0] == IntPtr.Zero) return null;
    try { using (System.Drawing.Icon ico = System.Drawing.Icon.FromHandle(icons[0])) return ico.Width + "x" + ico.Height; }
    finally { DestroyIcon(icons[0]); }
  }
}
'@ -ReferencedAssemblies System.Drawing
}
$widths = @([PalGateIconCheck]::GroupWidths($exe))
$rendered = @{}
foreach ($size in 16, 32, 48, 256) { $rendered["$size"] = [PalGateIconCheck]::Render($exe, $size) }
[pscustomobject]@{
  productName = $vi.ProductName
  fileDescription = $vi.FileDescription
  fileVersion = $vi.FileVersion
  iconCount = [PalGateIconCheck]::GroupCount($exe)
  widths = $widths
  rendered = $rendered
} | ConvertTo-Json -Compress
`;

function readExeMetadata(exe) {
  const winPs = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const ps = fs.existsSync(winPs) ? winPs : 'powershell.exe';
  const script = EXE_METADATA_PS.replace('__EXE__', String(exe).replace(/'/g, "''"));
  const result = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000
  });
  if (result.error) throw new Error(`PowerShell 启动失败: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`读取 exe 元数据失败（exit ${result.status}）: ${tail(result.stderr || result.stdout, 2000)}`);
  }
  const lines = String(result.stdout || '')
    .split(/\r?\n/)
    .filter(Boolean);
  try {
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    throw new Error(`exe 元数据输出不是 JSON: ${tail(result.stdout, 1200)}`);
  }
}

async function clickDeep(ctx, selector) {
  const rect = await evaluate(
    ctx,
    `(() => {
      const el = __gate.deepOne(${JSON.stringify(selector)});
      if (!el) return { missing: true };
      if (el.disabled) return { disabled: true };
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, desc: __gate.describe(el) };
    })()`
  );
  if (rect.missing) {
    const available = await evaluate(
      ctx,
      `__gate.deepAll('[data-action],[data-testid],button').slice(0, 40).map(__gate.describe)`
    );
    throw new Error(`找不到可点击元素: ${selector}\n页面现有动作/测试钩子:\n  ${available.join('\n  ') || '（无）'}`);
  }
  if (rect.disabled) throw new Error(`元素处于 disabled，不能点击: ${selector}（${rect.desc}）`);
  if (rect.w === 0 || rect.h === 0) throw new Error(`元素不可见: ${selector}（${rect.desc}）`);
  await ctx.cdp.mouseClick(rect.x, rect.y, { sessionId: ctx.sessionId });
  return rect;
}

async function waitEnabled(ctx, selector, timeout = 15000) {
  await waitFor(
    ctx,
    `(() => { const el = __gate.deepOne(${JSON.stringify(selector)}); return !!el && !el.disabled; })()`,
    { timeout, label: `${selector} 可点击` }
  );
}

/** 打开实例卡的溢出菜单（重启/详情在里面），等菜单项可见。 */
async function openCardMenu(ctx) {
  const moreSel = '[data-testid="instance-more"]';
  await waitEnabled(ctx, moreSel);
  await clickDeep(ctx, moreSel);
  await waitFor(
    ctx,
    `(() => { const el = __gate.deepOne('[data-testid="instance-detail"]'); return !!el && __gate.visible(el); })()`,
    { timeout: 5000, label: '卡片菜单打开' }
  );
}

function fakeCalls(ctx) {
  return readLines(ctx.logs.fake).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return { raw: line };
    }
  });
}

async function waitFakeCall(ctx, predicate, { timeout = 20000, label = '' } = {}) {
  const deadline = Date.now() + timeout;
  let calls = [];
  while (Date.now() < deadline) {
    calls = fakeCalls(ctx);
    if (calls.some(predicate)) return calls;
    await sleep(120);
  }
  throw new Error(
    `假 pal 没收到期望调用${label ? `（${label}）` : ''}，超时 ${timeout}ms。已记录: ${JSON.stringify(
      calls.map((c) => c.argv)
    )}`
  );
}

function windowsEvents(ctx) {
  return readLines(ctx.logs.windows).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return {};
    }
  });
}

// ---------- 假 pal 状态（供失败实例 / health 样本这类检查临时改盘） ----------

function readFakeState(ctx) {
  const state = readJsonFile(ctx.logs.state, null);
  if (!state || !Array.isArray(state.instances)) throw new Error(`假 pal 状态文件不可读: ${ctx.logs.state}`);
  return state;
}

/** 原子写（tmp + rename）：应用在轮询 list，不能让它读到半份 JSON。 */
function writeFakeState(ctx, state) {
  const target = ctx.logs.state;
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(state, null, 2));
  fs.renameSync(temp, target);
}

const FAILED_INSTANCE_ID = 'gate-failed-0001';
const FAILED_INSTANCE_NAME = 'gate-failed';
const FAILED_MESSAGE = 'dsh.cmd 退出码 1：端口被占用';

/** 一条合规的 failed 记录（形状对齐真实 pal list --json 的实例字段）。 */
function failedInstanceRecord(ctx) {
  const at = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  return {
    apiVersion: 'packhub.dev/instance/v0',
    id: FAILED_INSTANCE_ID,
    name: FAILED_INSTANCE_NAME,
    harness: 'dsh',
    root: path.join(ctx.home, 'instances', FAILED_INSTANCE_NAME),
    createdAt: at,
    updatedAt: at,
    managed: true,
    attached: false,
    status: 'failed',
    ports: [],
    lastExit: { code: 1, signal: null, at, restarts: 0 },
    lastError: { code: 'start-failed', message: FAILED_MESSAGE, at }
  };
}

function injectFailedInstance(ctx) {
  const state = readFakeState(ctx);
  state.instances = state.instances.filter((item) => item && item.id !== FAILED_INSTANCE_ID);
  state.instances.push(failedInstanceRecord(ctx));
  writeFakeState(ctx, state);
  return state.instances.length;
}

function removeFailedInstance(ctx) {
  const state = readFakeState(ctx);
  state.instances = state.instances.filter((item) => item && item.id !== FAILED_INSTANCE_ID);
  writeFakeState(ctx, state);
}

/** 清空搜索框（前面检查可能留下过滤），不动焦点逻辑，直接派 input。 */
async function clearInstanceFilter(ctx) {
  await evaluate(
    ctx,
    `(() => {
      const el = __gate.deepOne('[data-testid="instance-search"]');
      if (!el) return false;
      if (el.value !== '') {
        el.value = '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return true;
    })()`
  );
  await sleep(200);
}

/** 卡片（host 元素）名称区的点：避开行尾启停按钮/菜单。 */
async function cardBodyPoint(ctx, instanceId) {
  const point = await evaluate(
    ctx,
    `(() => {
      const card = __gate.deepAll('[data-testid="instance-card"]')
        .find((el) => el.getAttribute('data-instance-id') === ${JSON.stringify(instanceId)});
      if (!card) return { missing: true };
      card.scrollIntoView({ block: 'center', inline: 'center' });
      const r = card.getBoundingClientRect();
      const x = r.x + Math.min(Math.max(r.width * 0.3, 48), r.width - 56);
      const y = r.y + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { missing: false, x, y, w: r.width, h: r.height, desc: hit ? __gate.describe(hit) : null };
    })()`
  );
  if (point.missing) throw new Error(`找不到实例卡 data-instance-id=${instanceId}（现有: ${await evaluate(ctx, `__gate.deepAll('[data-instance-id]').map((el) => el.getAttribute('data-instance-id')).join(', ')`)}）`);
  return point;
}

function detailSheetSelector() {
  return '#modalRoot [data-testid="detail-modal"]';
}

async function waitSheetVisible(ctx, timeout = 10000) {
  await waitFor(ctx, `(() => { const d = __gate.deepOne('${detailSheetSelector()}'); return !!d && __gate.visible(d); })()`, {
    timeout,
    label: '详情 sheet 打开'
  });
}

async function closeSheetIfOpen(ctx) {
  const open = await evaluate(ctx, `(() => { const d = __gate.deepOne('${detailSheetSelector()}'); return !!d && __gate.visible(d); })()`);
  if (!open) return false;
  await ctx.cdp.pressKey('Escape', { sessionId: ctx.sessionId });
  await waitFor(ctx, `!__gate.deepOne('${detailSheetSelector()}')`, { timeout: 5000, label: 'Esc 关闭详情' }).catch(() => {});
  return true;
}

/** 从假 pal 的调用记录里找最近一次命令。 */
function lastFakeCall(ctx, command) {
  const calls = fakeCalls(ctx).filter((call) => call.command === command);
  return calls.length ? calls[calls.length - 1] : null;
}

/** 切走再回到实例页（用户刷新路径）：让应用重新读 list，不是直接改内存。 */
async function reloadInstancesPage(ctx) {
  await evaluate(ctx, `location.hash = '#/settings'`);
  await sleep(120);
  await gotoPage(ctx, 'instances');
  await waitForInstanceCards(ctx, { timeout: 20000 });
}

async function pageTargetCount(ctx) {
  const { targetInfos } = await ctx.cdp.send('Target.getTargets');
  return targetInfos.filter((t) => t.type === 'page' && !String(t.url || '').startsWith('devtools://')).length;
}

async function screenshot(ctx, name) {
  try {
    await ctx.cdp.screenshot({ path: path.join(ctx.artifacts, `${name}.png`), sessionId: ctx.sessionId });
  } catch {
    /* 截图失败不掩盖原断言 */
  }
}

// ---------- 断言 ----------

function createChecks() {
  const checks = [];
  const add = (id, title, fn, options = {}) => checks.push({ id, title, fn, modes: options.modes || null });
  return { checks, add };
}

function registerChecks({ add }) {
  add('preload-contract', 'window.pal 契约与渲染进程隔离', async (ctx) => {
    await waitFor(ctx, '!!window.pal', { timeout: 15000, label: 'window.pal 出现' }).catch(() => {});
    const info = await evaluate(
      ctx,
      `(() => {
        const api = window.pal;
        const missing = ${JSON.stringify(PAL_METHODS)}.filter((m) => typeof api?.[m] !== 'function');
        return {
          hasPal: !!api,
          methods: api ? Object.keys(api) : [],
          missing,
          nodeLeak: {
            require: typeof window.require,
            process: typeof window.process,
            buffer: typeof window.Buffer,
            palDesktop: typeof window.palDesktop
          }
        };
      })()`
    );
    if (!info.hasPal) throw new Error('window.pal 不存在（preload 未按 §4 暴露）');
    if (info.missing.length) throw new Error(`window.pal 缺少方法: ${info.missing.join(', ')}`);
    if (info.nodeLeak.require !== 'undefined' || info.nodeLeak.process !== 'undefined' || info.nodeLeak.buffer !== 'undefined') {
      throw new Error(`渲染进程泄漏 Node 全局: ${JSON.stringify(info.nodeLeak)}`);
    }
    if (info.nodeLeak.palDesktop !== 'undefined') {
      throw new Error('window.palDesktop 仍存在（契约要求只暴露 window.pal）');
    }
    const extra = info.methods.filter((name) => !PAL_METHODS.includes(name));
    return (
      `实际 key 数 ${info.methods.length}；校验通过 ${PAL_METHODS.length - info.missing.length}/${PAL_METHODS.length}` +
      (extra.length ? `；额外 key: ${extra.join(', ')}` : '；无额外 key')
    );
  });

  add('home-one-card', '首页出现 1 张真实实例卡', async (ctx) => {
    await gotoPage(ctx, 'instances');
    await waitFor(ctx, `document.querySelector('[data-page="instances"]')`, { timeout: 10000 }).catch(() => {});
    // 等列表加载（轮询/异步 IPC）
    await waitFor(
      ctx,
      `__gate.deepAll('[data-testid="instance-card"]').length > 0 ||
       !!document.querySelector('[data-testid="instances-empty"],[data-testid="pal-missing"],[data-testid="instances-error"]')`,
      { timeout: 20000, label: '实例卡或空状态出现' }
    );
    const cards = await evaluate(
      ctx,
      `__gate.deepAll('[data-testid="instance-card"]').map((el) => ({
        id: el.getAttribute('data-instance-id'),
        name: el.getAttribute('data-name'),
        status: el.getAttribute('data-status'),
        text: __gate.textOf(el).slice(0, 300)
      }))`
    );
    if (cards.length !== 1) {
      const state = await evaluate(
        ctx,
        `(() => ({
          empty: !!document.querySelector('[data-testid="instances-empty"]'),
          palMissing: !!document.querySelector('[data-testid="pal-missing"]'),
          error: document.querySelector('[data-testid="instances-error"]')?.innerText || '',
          toasts: [...document.querySelectorAll('[data-testid="toast"]')].map((t) => t.innerText),
          body: document.body.innerText.slice(0, 600)
        }))()`
      );
      throw new Error(
        `首页实例卡数量应为 1，实际 ${cards.length}。页面状态: ${JSON.stringify(state)}\n` +
          `真实实例: ${ctx.instance.name} (${ctx.instance.id})`
      );
    }
    const card = cards[0];
    if (card.id !== ctx.instance.id) {
      throw new Error(`卡片 data-instance-id=${card.id}，真实实例 id=${ctx.instance.id}（疑似假数据）`);
    }
    if (card.name !== null && card.name !== ctx.instance.name) {
      throw new Error(`卡片 data-name=${card.name}，真实实例 name=${ctx.instance.name}`);
    }
    if (!card.text.includes(ctx.instance.name)) {
      throw new Error(`卡片文字没有真实实例名 ${ctx.instance.name}：${card.text}`);
    }
    // CONTRACT §3：data-status 只允许这六档（starting/stopping 只能是 pending 文案，不能出现在 data-status）。
    if (!['installing', 'stopped', 'running', 'failed', 'broken', 'unknown'].includes(card.status)) {
      throw new Error(`卡片 data-status 非法: ${card.status}（允许 installing/stopped/running/failed/broken/unknown）`);
    }
    return `1 张卡: ${ctx.instance.name}，status=${card.status}`;
  });

  add('five-sections', '五个分区可达且不是占位页', async (ctx) => {
    const failures = [];
    const details = [];
    for (const page of PAGES) {
      try {
        await gotoPage(ctx, page);
        await waitPageReady(ctx, page);
        const info = await evaluate(
          ctx,
          `(() => {
            const root = document.querySelector('[data-page="${page}"]');
            if (!root) return { missing: true };
            // 卡片是 Web Component，innerText 读不到 shadow 内容：统一用 __gate.textOf 递归。
            const text = __gate.textOf(root);
            const r = root.getBoundingClientRect();
            const interactive = __gate.deepAll(
              'button,input,select,textarea,a,[data-testid],[data-action],table,li',
              root
            ).length;
            return {
              missing: false,
              len: text.length,
              interactive,
              height: Math.round(r.height),
              placeholder: ${PLACEHOLDER}.test(text),
              text: text.slice(0, 300)
            };
          })()`
        );
        if (info.missing) throw new Error(`没有 [data-page="${page}"] 根元素`);
        if (info.placeholder) throw new Error(`出现占位文案: ${info.text.slice(0, 120)}`);
        if (info.height < 50) throw new Error(`页面高度只有 ${info.height}px，疑似空页`);
        if (info.len < 40 && info.interactive < 3) throw new Error(`内容过少（文字 ${info.len} 字，可交互元素 ${info.interactive} 个）`);
        details.push(`${PAGE_LABEL[page]}(${info.len}字/${info.interactive}项)`);
      } catch (err) {
        failures.push(`${PAGE_LABEL[page]}: ${err.message}`);
      }
    }
    if (failures.length) throw new Error(`分区失败:\n  ${failures.join('\n  ')}`);
    return details.join('，');
  });

  add('sections-real-data', '分区显示真实数据（包/宿主/数据目录）', async (ctx) => {
    const failures = [];
    const timings = {};
    const tick = () => Date.now();
    let at = tick();
    const mark = (label) => {
      timings[label] = tick() - at;
      at = tick();
    };

    // 整合包：实例里有包，页面必须出现包名/版本（不是空状态）。
    await gotoPage(ctx, 'packs');
    mark('gotoPacks');
    await waitPageReady(ctx, 'packs');
    mark('waitPacks');
    const packsText = await evaluate(ctx, `__gate.textOf(document.querySelector('[data-page="packs"]'))`);
    mark('evalPacks');
    const packName = ctx.instance.pack?.name || '';
    const packVersion = ctx.instance.pack?.version || '';
    if (!packName) {
      failures.push('测试实例没有 pack 字段，无法验证整合包页');
    } else {
      const hitName = packsText.includes(packName) || packsText.includes(packName.split('/').pop());
      const hitVersion = !packVersion || packsText.includes(packVersion);
      if (!hitName) failures.push(`整合包页没有出现包名 ${packName}（页面文字: ${packsText.slice(0, 120)}）`);
      if (!hitVersion) failures.push(`整合包页没有出现版本 ${packVersion}（页面文字: ${packsText.slice(0, 120)}）`);
    }

    // 宿主：七张固定卡 + 状态 pill + 「探测到 N / 7」chip；loading 必须结束。
    // 是否真的探测到取决于本机 PATH，不作为硬断言；结构/状态与计数必须真实渲染。
    await gotoPage(ctx, 'hosts');
    mark('gotoHosts');
    await waitPageReady(ctx, 'hosts');
    mark('waitHosts');
    const hostsInfo = await evaluate(
      ctx,
      `(() => {
        const root = document.querySelector('[data-page="hosts"]');
        const cards = __gate.deepAll('.host-card[data-host]');
        const chips = root ? [...root.querySelectorAll('.chip')].map((el) => el.textContent.trim()) : [];
        return {
          count: cards.length,
          ids: cards.map((card) => card.getAttribute('data-host')),
          pills: cards.map((card) => {
            const pill = card.querySelector('.status-pill');
            return pill ? pill.textContent.trim() : null;
          }),
          chip: chips.find((text) => /探测到/.test(text)) || '',
          chips,
          loading: !!document.querySelector('[data-testid="hosts-loading"]'),
          loadingNote: !!document.querySelector('[data-testid="hosts-loading-note"]'),
          visibility: document.visibilityState,
          page: root ? root.dataset.page : null
        };
      })()`
    );
    mark('sampleHosts');
    const EXPECTED_HOSTS = ['dsh', 'claude-code', 'codex', 'opencode', 'workbody', 'hermes', 'antigravity'];
    if (hostsInfo.count !== EXPECTED_HOSTS.length) {
      failures.push(`宿主页应有 ${EXPECTED_HOSTS.length} 张 host-card，实际 ${hostsInfo.count}（ids: ${hostsInfo.ids.join(', ')}）`);
    } else {
      const missingHosts = EXPECTED_HOSTS.filter((id) => !hostsInfo.ids.includes(id));
      if (missingHosts.length) failures.push(`宿主页缺少卡片: ${missingHosts.join(', ')}`);
      const badPills = hostsInfo.pills
        .map((pill, i) => ({ id: hostsInfo.ids[i], pill }))
        .filter((item) => !['可用', '不可用', '未探测'].includes(item.pill));
      if (badPills.length) failures.push(`宿主状态 pill 非法: ${JSON.stringify(badPills)}`);
    }
    if (hostsInfo.loading) failures.push('宿主页仍有 hosts-loading（探测未结束）');
    if (hostsInfo.loadingNote) failures.push('宿主页仍有 hosts-loading-note（探测未结束）');
    if (!/探测到\s*\d+\s*\/\s*7/.test(hostsInfo.chip)) {
      failures.push(
        `宿主页缺少「探测到 N / 7」计数 chip（实际: ${JSON.stringify(hostsInfo.chip)}；全部 chip=${JSON.stringify(hostsInfo.chips)}）`
      );
    }
    if (hostsInfo.count !== 7 || hostsInfo.loading || hostsInfo.loadingNote || !/探测到\s*\d+\s*\/\s*7/.test(hostsInfo.chip)) {
      failures.push(
        `宿主页采样快照: ${JSON.stringify({
          page: hostsInfo.page,
          visibility: hostsInfo.visibility,
          pills: hostsInfo.pills,
          chips: hostsInfo.chips
        })}；各步耗时(ms): ${JSON.stringify(timings)}`
      );
    }

    // 页面计数必须与 pal.hosts() 的真实返回一致（不写死本机可用数）。
    let apiHosts = null;
    try {
      apiHosts = await evaluate(ctx, 'window.pal.hosts()', { timeoutMs: 45000 });
    } catch (err) {
      failures.push(`pal.hosts() 调用失败: ${err.message}`);
    }
    mark('apiHosts');
    if (Array.isArray(apiHosts) && hostsInfo.count === 7) {
      const byId = new Map(apiHosts.map((host) => [String(host?.id ?? ''), host]));
      const pageById = new Map(hostsInfo.ids.map((id, index) => [id, hostsInfo.pills[index]]));
      const expected = EXPECTED_HOSTS.map((id) => {
        const host = byId.get(id);
        const pill = !host ? '未探测' : host.available === true ? '可用' : host.available === false ? '不可用' : '未探测';
        return { id, pill };
      });
      const mismatches = expected
        .filter((item) => pageById.get(item.id) !== item.pill)
        .map((item) => ({ id: item.id, page: pageById.get(item.id), api: item.pill }));
      if (mismatches.length) failures.push(`宿主状态与 pal.hosts() 不一致: ${JSON.stringify(mismatches)}`);

      const expectedKnown = EXPECTED_HOSTS.filter((id) => byId.has(id)).length;
      const chipNumber = Number((hostsInfo.chip.match(/探测到\s*(\d+)\s*\/\s*7/) || [])[1]);
      if (Number.isFinite(chipNumber) && chipNumber !== expectedKnown) {
        failures.push(`「探测到 ${chipNumber} / 7」与 pal.hosts() 返回的 ${expectedKnown} 个已知宿主不一致`);
      }
      const expectedAvailable = EXPECTED_HOSTS.filter((id) => byId.get(id)?.available === true).length;
      const pageAvailable = hostsInfo.pills.filter((pill) => pill === '可用').length;
      if (expectedAvailable !== pageAvailable) {
        failures.push(`可用数不一致：页面 ${pageAvailable}，pal.hosts() ${expectedAvailable}`);
      }
    }

    // 设置：数据目录链要显示当前 PACKHUB_HOME。
    await gotoPage(ctx, 'settings');
    await waitPageReady(ctx, 'settings');
    const settingsText = await evaluate(ctx, `__gate.textOf(document.querySelector('[data-page="settings"]'))`);
    const homeShown = settingsText.includes(ctx.home) || settingsText.includes('PACKHUB_HOME');
    if (!homeShown) failures.push(`设置页没有显示数据目录（PACKHUB_HOME=${ctx.home}；页面文字: ${settingsText.slice(0, 160)}）`);

    if (failures.length) throw new Error(`${failures.join('\n')}\n各步耗时(ms): ${JSON.stringify(timings)}`);
    const pillCount = (label) => hostsInfo.pills.filter((pill) => pill === label).length;
    const apiAvailable = Array.isArray(apiHosts) ? apiHosts.filter((host) => host?.available === true).length : null;
    return (
      `整合包: ${packName}@${packVersion}；宿主: 6 卡（${hostsInfo.chip}，页面可用 ${pillCount('可用')}/` +
      `不可用 ${pillCount('不可用')}/未探测 ${pillCount('未探测')}；pal.hosts() 可用 ${apiAvailable}，已对齐）；设置: 数据目录已显示`
    );
  });

  add('start-stop-ipc', '启动/停止/重启走 IPC（点击卡片动作）', async (ctx) => {
    await gotoPage(ctx, 'instances');
    await waitForInstanceCards(ctx);
    const name = ctx.instance.name;
    const startSel = '[data-testid="instance-start"]';
    const stopSel = '[data-testid="instance-stop"]';
    const restartSel = '[data-testid="instance-restart"]';
    const present = await evaluate(
      ctx,
      `({ start: __gate.deepAll('${startSel}').length, menu: __gate.deepAll('[data-testid="instance-more"]').length })`
    );
    if (!present.start) {
      throw new Error(`卡片上没有 ${startSel}。现有 testid: ${await evaluate(ctx, `__gate.deepAll('[data-testid]').map((e) => e.getAttribute('data-testid')).join(', ')`)}`);
    }
    const mode = ctx.opts.realPal ? '真实 CLI' : '假 pal 注入';
    await waitEnabled(ctx, startSel);
    await clickDeep(ctx, startSel);
    if (!ctx.opts.realPal) {
      const calls = await waitFakeCall(ctx, (c) => c.command === 'start' && (c.name === name || (c.argv || []).includes(name)), { label: `start ${name}` });
      const startCall = calls
        .filter((c) => c.command === 'start' && (c.name === name || (c.argv || []).includes(name)))
        .pop();
      const argv = (startCall && startCall.argv) || [];
      // 桌面端只发意图：start 必须带 --on desktop（用哪种界面 / 默认哪条由 CLI 回答）。
      // 没选界面时可以不传 --mode；传了就必须是具体界面 id（不能是空串）。
      const onAt = argv.indexOf('--on');
      if (onAt < 0 || argv[onAt + 1] !== 'desktop') {
        throw new Error(`桌面端启动必须带 --on desktop（呈现意图交给 CLI 解析）：${JSON.stringify(argv)}`);
      }
      const modeAt = argv.indexOf('--mode');
      if (modeAt >= 0 && !argv[modeAt + 1]) {
        throw new Error(`--mode 不能是空串（不给就不传，由 CLI 选桌面默认界面）：${JSON.stringify(argv)}`);
      }
    }
    await waitFor(
      ctx,
      `(() => { const c = __gate.deepOne('[data-testid="instance-card"]'); return c && c.getAttribute('data-status') === 'running'; })()`,
      { timeout: 20000, label: '状态变 running' }
    );

    // 重启在卡片溢出菜单里，且只有运行中才可用；先重启再停止。
    let restarted = false;
    if (present.menu) {
      await openCardMenu(ctx);
      const restartInfo = await evaluate(
        ctx,
        `(() => { const b = __gate.deepOne('${restartSel}'); return b ? { exists: true, disabled: b.disabled, visible: __gate.visible(b) } : { exists: false }; })()`
      );
      if (restartInfo.exists && !restartInfo.disabled && restartInfo.visible) {
        await clickDeep(ctx, restartSel);
        if (!ctx.opts.realPal) await waitFakeCall(ctx, (c) => c.command === 'restart' && (c.name === name || (c.argv || []).includes(name)), { label: `restart ${name}` });
        await waitFor(
          ctx,
          `(() => { const c = __gate.deepOne('[data-testid="instance-card"]'); return c && ['running','starting'].includes(c.getAttribute('data-status')); })()`,
          { timeout: 20000, label: '重启后状态 running/starting' }
        );
        restarted = true;
      } else {
        throw new Error(
          `运行中的实例，重启菜单项应可见且可用，实际 ${JSON.stringify(restartInfo)}（现有菜单项: ${await evaluate(
            ctx,
            `__gate.deepAll('[data-testid^="instance-"]').map((e) => e.getAttribute('data-testid') + ':' + (e.disabled ? 'disabled' : 'enabled')).join(', ')`
          )}）`
        );
      }
    }

    await waitEnabled(ctx, stopSel);
    await clickDeep(ctx, stopSel);
    if (!ctx.opts.realPal) await waitFakeCall(ctx, (c) => c.command === 'stop' && (c.name === name || (c.argv || []).includes(name)), { label: `stop ${name}` });
    await waitFor(
      ctx,
      `(() => { const c = __gate.deepOne('[data-testid="instance-card"]'); return c && ['stopped','failed'].includes(c.getAttribute('data-status')); })()`,
      { timeout: 20000, label: '状态变 stopped' }
    );
    return `${mode}；start${restarted ? '/restart' : ''}/stop 均到达 CLI 且界面状态更新`;
  });

  add('menu-outside-click', '菜单点外部关闭，且不遮挡启停按钮（P1 回归）', async (ctx) => {
    await gotoPage(ctx, 'instances');
    await waitForInstanceCards(ctx);
    const name = ctx.instance.name;
    const statusOf = () =>
      evaluate(ctx, `__gate.deepOne('[data-testid="instance-card"]')?.getAttribute('data-status') || ''`);

    if ((await statusOf()) !== 'running') {
      const startSel = '[data-testid="instance-start"]';
      await waitEnabled(ctx, startSel);
      await clickDeep(ctx, startSel);
      if (!ctx.opts.realPal) {
        await waitFakeCall(ctx, (c) => c.command === 'start' && (c.name === name || (c.argv || []).includes(name)), {
          label: `start ${name}`
        });
      }
      await waitFor(
        ctx,
        `(() => { const c = __gate.deepOne('[data-testid="instance-card"]'); return c && c.getAttribute('data-status') === 'running'; })()`,
        { timeout: 20000, label: '实例运行中' }
      );
    }

    const runSel = '[data-testid="instance-stop"]';
    await waitEnabled(ctx, runSel);
    // 打开菜单前记录启停按钮中心：菜单关闭后再点同一坐标，验证命中的是 stop 而不是菜单里的 restart。
    const runRect = await evaluate(
      ctx,
      `(() => {
        const el = __gate.deepOne(${JSON.stringify(runSel)});
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, desc: __gate.describe(el) };
      })()`
    );
    if (!runRect || runRect.w === 0) throw new Error('找不到运行中的启停按钮（instance-stop）');
    const baseline = fakeCalls(ctx).length;

    await openCardMenu(ctx);
    const menuState = await evaluate(
      ctx,
      `(() => {
        const more = __gate.deepOne('[data-testid="instance-more"]');
        const menu = __gate.deepOne('[data-testid="instance-menu"]');
        const run = __gate.deepOne(${JSON.stringify(runSel)});
        if (!more || !menu || !run) return { missing: true, more: !!more, menu: !!menu, run: !!run };
        const m = menu.getBoundingClientRect();
        const r = run.getBoundingClientRect();
        const ox = Math.max(0, Math.min(m.right, r.right) - Math.max(m.left, r.left));
        const oy = Math.max(0, Math.min(m.bottom, r.bottom) - Math.max(m.top, r.top));
        return {
          missing: false,
          expanded: more.getAttribute('aria-expanded'),
          menuVisible: __gate.visible(menu),
          overlapArea: Math.round(ox * oy),
          menuRect: { x: Math.round(m.x), y: Math.round(m.y), w: Math.round(m.width), h: Math.round(m.height) },
          runRect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
        };
      })()`
    );
    if (menuState.missing) throw new Error(`菜单结构不完整: ${JSON.stringify(menuState)}`);
    if (!menuState.menuVisible) throw new Error('点「⋯」后菜单没有显示');
    if (menuState.expanded !== 'true') throw new Error(`菜单打开后 aria-expanded 应为 true，实际 ${menuState.expanded}`);
    if (menuState.overlapArea > 0) {
      throw new Error(
        `菜单与启停按钮矩形重叠 ${menuState.overlapArea}px²（P1：点启停按钮坐标会命中菜单）` +
          ` 菜单=${JSON.stringify(menuState.menuRect)} 按钮=${JSON.stringify(menuState.runRect)}`
      );
    }

    const blank = await evaluate(
      ctx,
      `(() => {
        const points = [
          [innerWidth - 40, 160],
          [innerWidth / 2, innerHeight - 120],
          [40, innerHeight - 140],
          [innerWidth - 30, innerHeight - 30]
        ];
        for (const [x, y] of points) {
          const el = document.elementFromPoint(x, y);
          if (!el) continue;
          if (el.closest('pal-instance-card,[role="menu"],pal-dock,.dock,button,input,a,textarea,select')) continue;
          return { x, y, desc: __gate.describe(el) };
        }
        return null;
      })()`
    );
    if (!blank) throw new Error('找不到卡片/菜单/按钮之外的空白点，无法验证“点外部关闭”');
    await ctx.cdp.mouseClick(blank.x, blank.y, { sessionId: ctx.sessionId });
    await waitFor(
      ctx,
      `(() => {
        const more = __gate.deepOne('[data-testid="instance-more"]');
        const menu = __gate.deepOne('[data-testid="instance-menu"]');
        return !!more && more.getAttribute('aria-expanded') === 'false' && (!menu || !__gate.visible(menu));
      })()`,
      { timeout: 5000, label: '点页面空白后菜单关闭' }
    ).catch(async () => {
      const state = await evaluate(
        ctx,
        `(() => {
          const more = __gate.deepOne('[data-testid="instance-more"]');
          const menu = __gate.deepOne('[data-testid="instance-menu"]');
          return { expanded: more && more.getAttribute('aria-expanded'), menuVisible: menu ? __gate.visible(menu) : null };
        })()`
      );
      throw new Error(`点击空白 (${blank.x},${blank.y}) 后菜单未关闭：${JSON.stringify(state)}`);
    });

    // 再点原启停按钮坐标：只允许 stop，出现 restart 就说明点击被菜单接走（P1 回归）。
    await ctx.cdp.mouseClick(runRect.x, runRect.y, { sessionId: ctx.sessionId });
    let commands = [];
    if (!ctx.opts.realPal) {
      const deadline = Date.now() + 15000;
      let newCalls = [];
      while (Date.now() < deadline) {
        newCalls = fakeCalls(ctx).slice(baseline);
        if (newCalls.some((c) => c.command === 'stop' || c.command === 'restart')) break;
        await sleep(120);
      }
      commands = newCalls.map((c) => c.command).filter(Boolean);
      if (!commands.includes('stop')) {
        throw new Error(`点原启停按钮坐标后没有 stop 调用。新调用: ${JSON.stringify(commands)}`);
      }
      if (commands.includes('restart')) {
        throw new Error(`点原启停按钮坐标触发了 restart（菜单未关闭或盖住按钮）。新调用: ${JSON.stringify(commands)}`);
      }
      const stops = commands.filter((c) => c === 'stop').length;
      if (stops !== 1) throw new Error(`点一次启停按钮应恰好 1 次 stop，实际 ${stops} 次。新调用: ${JSON.stringify(commands)}`);
    }
    await waitFor(
      ctx,
      `(() => { const c = __gate.deepOne('[data-testid="instance-card"]'); return c && ['stopped','failed'].includes(c.getAttribute('data-status')); })()`,
      { timeout: 20000, label: '状态回到 stopped' }
    );
    return (
      `菜单与启停按钮无重叠；点空白 (${blank.x},${blank.y}) 后菜单关闭；` +
      (ctx.opts.realPal ? '点原坐标后界面回到 stopped（真实 CLI 模式不校验 argv）' : `点原坐标只触发 stop（新调用: ${commands.join(',')}）`)
    );
  });

  add('ime-search', '中文 IME 搜索不丢字、光标不跳、页面不重建', async (ctx) => {
    await gotoPage(ctx, 'instances');
    const sel = '[data-testid="instance-search"]';
    const exists = await evaluate(ctx, `!!__gate.deepOne(${JSON.stringify(sel)})`);
    if (!exists) {
      throw new Error(`没有 ${sel}（现有输入框: ${await evaluate(ctx, `__gate.deepAll('input').map((e) => e.id || e.getAttribute('data-testid') || e.type).join(', ')`)}）`);
    }
    await evaluate(
      ctx,
      `(() => {
        const el = __gate.deepOne(${JSON.stringify(sel)});
        el.focus();
        el.value = '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
        window.__gateSearchEl = el;
        window.__gateSearchMark = (el.__gateMark = 'kept');
        window.__gatePageRoot = document.querySelector('[data-page="instances"]');
        return true;
      })()`
    );
    // 拼音组合 → 选词提交；两次 setComposition 模拟真实输入法逐键更新
    await ctx.cdp.imeSetComposition({ text: 'zhong', selectionStart: 5, selectionEnd: 5, sessionId: ctx.sessionId });
    await sleep(180);
    await ctx.cdp.imeSetComposition({ text: '中文', selectionStart: 2, selectionEnd: 2, sessionId: ctx.sessionId });
    await sleep(180);
    await ctx.cdp.insertText('中文', { sessionId: ctx.sessionId });
    await sleep(450); // 等 120ms 防抖 + 渲染

    const state = await evaluate(
      ctx,
      `(() => {
        const el = __gate.deepOne(${JSON.stringify(sel)});
        return {
          exists: !!el,
          value: el ? el.value : null,
          selectionStart: el ? el.selectionStart : null,
          selectionEnd: el ? el.selectionEnd : null,
          sameEl: el === window.__gateSearchEl && el.__gateMark === 'kept',
          active: __gate.deepActive() === el,
          samePageRoot: window.__gatePageRoot === document.querySelector('[data-page="instances"]'),
          listText: (document.querySelector('#instanceList') || {}).innerText || ''
        };
      })()`
    );
    if (!state.exists) throw new Error('搜索框在输入过程中被销毁（页面被重建）');
    if (state.value !== '中文') throw new Error(`输入法提交后值应为“中文”，实际 ${JSON.stringify(state.value)}（丢字/被覆盖）`);
    if (!state.sameEl) throw new Error('搜索框 DOM 被替换（绑定标记丢失）——违反“输入不得重建页面”');
    if (!state.active) throw new Error('输入后焦点不在搜索框（光标跳走）');
    if (!state.samePageRoot) throw new Error('输入导致页面根节点被重建');
    if (state.selectionStart !== 2) throw new Error(`光标应在末尾（selectionStart=2），实际 ${state.selectionStart}`);
    // 清空，避免影响后续检查
    await evaluate(ctx, `(() => { const el = __gate.deepOne(${JSON.stringify(sel)}); el.value = ''; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(300);
    return '两次 composition + insertText 提交“中文”，值/光标/DOM 身份均保持';
  });

  add('modal-focus', '弹层焦点陷阱 / Esc / 焦点返回', async (ctx) => {
    await gotoPage(ctx, 'instances');
    await waitForInstanceCards(ctx);
    await waitFor(ctx, `!!__gate.deepOne('[data-testid="instance-more"]')`, { timeout: 10000, label: '实例卡操作菜单就绪' });
    const openerSel = '[data-testid="instance-more"]';
    const detailSel = '[data-testid="instance-detail"]';
    const hasOpener = await evaluate(ctx, `!!__gate.deepOne(${JSON.stringify(openerSel)})`);
    if (!hasOpener) {
      throw new Error(
        `没有卡片溢出菜单入口 ${openerSel}。现有: ${await evaluate(ctx, `__gate.deepAll('[data-action],[data-testid]').map(__gate.describe).slice(0, 30).join(' | ')`)}`
      );
    }
    // 菜单打开时焦点在「实例详情」上；点它后卡片先 closeMenu(true) 把焦点还给「更多」，
    // 所以弹层的“打开元素”是更多按钮（菜单项随后随菜单隐藏）。
    await evaluate(ctx, `window.__gateOpener = __gate.deepOne(${JSON.stringify(openerSel)})`);
    await openCardMenu(ctx);
    await clickDeep(ctx, detailSel);
    await waitFor(ctx, `!!__gate.deepOne('#modalRoot [role="dialog"], #modalRoot [data-testid$="-modal"]')`, {
      timeout: 10000,
      label: '弹层出现'
    });
    const dialogSel = '#modalRoot [role="dialog"], #modalRoot [data-testid$="-modal"]';
    const opened = await evaluate(
      ctx,
      `(() => {
        const d = __gate.deepOne(${JSON.stringify(dialogSel)});
        const active = __gate.deepActive();
        return {
          visible: __gate.visible(d),
          ariaModal: d.getAttribute('aria-modal'),
          focusInside: d.contains(active) || d === active,
          active: __gate.describe(active),
          title: d.getAttribute('aria-label') || d.getAttribute('aria-labelledby') || ''
        };
      })()`
    );
    if (!opened.visible) throw new Error('弹层不可见');
    if (!opened.focusInside) throw new Error(`弹层打开后焦点不在弹层内：${opened.active}`);
    if (opened.ariaModal !== 'true') throw new Error(`弹层缺少 aria-modal="true"（实际 ${opened.ariaModal}）`);

    for (let i = 0; i < 8; i += 1) {
      await ctx.cdp.pressKey('Tab', { sessionId: ctx.sessionId });
      const probe = await evaluate(
        ctx,
        `(() => {
          const d = __gate.deepOne(${JSON.stringify(dialogSel)});
          if (!d) return { missing: true, modalHtml: (document.getElementById('modalRoot') || {}).innerHTML || '' };
          const a = __gate.deepActive();
          return { missing: false, inside: d.contains(a) || d === a, active: __gate.describe(a) };
        })()`
      );
      if (probe.missing) {
        throw new Error(`第 ${i + 1} 次 Tab 后弹层消失（modalRoot 长度 ${probe.modalHtml.length}）`);
      }
      if (!probe.inside) throw new Error(`第 ${i + 1} 次 Tab 后焦点逃出弹层：${probe.active}`);
    }
    for (let i = 0; i < 3; i += 1) {
      await ctx.cdp.pressKey('Tab', { sessionId: ctx.sessionId, modifiers: 8 }); // Shift
      const probe = await evaluate(
        ctx,
        `(() => {
          const d = __gate.deepOne(${JSON.stringify(dialogSel)});
          if (!d) return { missing: true };
          const a = __gate.deepActive();
          return { missing: false, inside: d.contains(a) || d === a, active: __gate.describe(a) };
        })()`
      );
      if (probe.missing) throw new Error(`Shift+Tab 第 ${i + 1} 次后弹层消失`);
      if (!probe.inside) throw new Error(`Shift+Tab 第 ${i + 1} 次后焦点逃出弹层：${probe.active}`);
    }

    await ctx.cdp.pressKey('Escape', { sessionId: ctx.sessionId });
    await waitFor(ctx, `!__gate.deepOne(${JSON.stringify(dialogSel)})`, { timeout: 5000, label: 'Esc 关闭弹层' });
    await waitFor(ctx, `__gate.deepActive() === window.__gateOpener`, { timeout: 5000, label: '焦点返回打开元素' }).catch(async () => {
      throw new Error(
        `Esc 关闭后焦点没有回到打开元素。期望: ${await evaluate(ctx, '__gate.describe(window.__gateOpener)')}；实际: ${await evaluate(ctx, '__gate.describe(__gate.deepActive())')}`
      );
    });

    // 再开一次，用关闭按钮验证焦点返回
    await openCardMenu(ctx);
    await clickDeep(ctx, detailSel);
    await waitFor(ctx, `!!__gate.deepOne(${JSON.stringify(dialogSel)})`, { timeout: 10000 });
    const closeSel = '#modalRoot [data-testid="modal-close"], #modalRoot [data-action="close-modal"], #modalRoot [data-modal="cancel"]';
    await clickDeep(ctx, closeSel);
    await waitFor(ctx, `!__gate.deepOne(${JSON.stringify(dialogSel)})`, { timeout: 5000, label: '关闭按钮关闭弹层' });
    await waitFor(ctx, `__gate.deepActive() === window.__gateOpener`, { timeout: 5000, label: '焦点再次返回' });
    return `Tab×8 / Shift+Tab×3 焦点未逃逸；Esc 与关闭按钮都关闭并返回焦点`;
  });

  add('overflow-1440x900', '1440×900 无横向溢出', async (ctx) => measureOverflow(ctx, 1440, 900));

  add('overflow-1080x720', '1080×720 无横向溢出', async (ctx) => measureOverflow(ctx, 1080, 720));

  add('contrast', '五个分区正文/次要文字对比度与字号', async (ctx) => {
    const samples = [];
    const skipped = { decorative: 0, disabled: 0, gradient: 0, hidden: 0, transparent: 0 };
    const perPage = [];
    for (const page of PAGES) {
      await gotoPage(ctx, page);
      await waitPageReady(ctx, page);
      const result = await evaluate(ctx, CONTRAST_SCRIPT);
      if (!result || !Array.isArray(result.samples)) throw new Error(`对比度脚本在 ${PAGE_LABEL[page]} 没有返回样本`);
      for (const sample of result.samples) samples.push({ ...sample, page });
      for (const key of Object.keys(skipped)) skipped[key] += Number(result.skipped?.[key] || 0);
      perPage.push(`${PAGE_LABEL[page]} ${result.samples.length} 个`);
    }
    if (samples.length < 20) {
      throw new Error(`对比度样本不足（五分区合计 ${samples.length} 个文本节点），无法证明达标`);
    }
    const violations = samples.filter((s) => (s.secondary ? s.ratio < 3 : s.ratio < 4.5) || s.size < 11);
    if (violations.length) {
      const lines = violations
        .slice(0, 15)
        .map(
          (v) =>
            `- [${PAGE_LABEL[v.page]}] ${v.ratio}:1（${v.secondary ? '次要' : '正文'}，${v.size}px，${v.color} on ${v.bg}）${v.selector} " ${v.text} "`
        );
      throw new Error(
        `对比度/字号不达标 ${violations.length} 处（五分区共 ${samples.length} 个文本节点）:\n${lines.join('\n')}`
      );
    }
    const skippedText =
      `装饰性 ${skipped.decorative}、disabled 态 ${skipped.disabled}、渐变背景 ${skipped.gradient}、` +
      `隐藏 ${skipped.hidden}、透明文字 ${skipped.transparent}`;
    return `五分区 ${samples.length} 个文本节点全部达标（${perPage.join('，')}）；跳过口径：${skippedText}`;
  });

  add('single-instance', '第二次启动不产生第二个窗口', async (ctx) => {
    const before = await pageTargetCount(ctx);
    if (before !== 1) throw new Error(`当前页面目标数应为 1，实际 ${before}`);
    const exe = ctx.appExe;
    const port = await freePort();
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    Object.assign(env, { PACKHUB_HOME: ctx.home, PAL_TEST_WINDOWS_LOG: ctx.logs.windows });
    if (!ctx.opts.realPal) {
      env.PAL_BIN = ctx.fakePalCmd;
      env.PAL_FAKE_STATE = ctx.logs.state;
      env.PAL_FAKE_LOG = ctx.logs.fake;
      prependEnvPath(env, ctx.bin);
    }
    // 必须与第一个实例共用 user-data-dir：requestSingleInstanceLock 的锁按 userData 路径。
    const args = [
      ...(ctx.opts.exe ? [] : ['.']),
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${ctx.userData}`,
      '--no-first-run'
    ];
    const second = spawn(exe, args, {
      cwd: ctx.opts.exe ? path.dirname(exe) : ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let secondOut = '';
    second.stdout?.on('data', (c) => (secondOut += c));
    second.stderr?.on('data', (c) => (secondOut += c));
    const exited = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 20000);
      second.on('exit', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    if (!exited) {
      killTree(second.pid);
      throw new Error('第二个进程 20s 内没有退出（单实例锁失效，可能开了第二个窗口）');
    }
    await sleep(1000);
    const after = await pageTargetCount(ctx);
    if (after !== before) throw new Error(`第二个进程退出后页面目标数从 ${before} 变 ${after}（产生了额外窗口）`);
    const events = windowsEvents(ctx);
    const created = events.filter((e) => e.event === 'created').length;
    const hookNote = events.length ? `；窗口钩子 created=${created}` : '；窗口钩子未写入（PAL_TEST_WINDOWS_LOG 无事件）';
    if (events.length && created > 1) throw new Error(`窗口 created 事件出现 ${created} 次（应只有 1 次）`);
    return `第二次进程已退出，页面目标仍为 ${after}${hookNote}`;
  });

  add('external-link', 'window.open 被拦截并转 shell.openExternal（测试不真开浏览器）', async (ctx) => {
    const before = await pageTargetCount(ctx);
    const beforeProcs = browserProcessSnapshot();
    const url = 'https://pal-gate.invalid/should-be-intercepted';
    const opened = await evaluate(ctx, `window.open(${JSON.stringify(url)})`);
    await sleep(1200);
    if (opened !== null) throw new Error(`window.open 返回值应为 null（被拦截），实际 ${JSON.stringify(opened)}`);
    const after = await pageTargetCount(ctx);
    if (after !== before) throw new Error(`window.open 产生了新窗口（目标数 ${before}→${after}）`);

    const afterProcs = browserProcessSnapshot();
    const newProcs = [...afterProcs.entries()].filter(([pid]) => !beforeProcs.has(pid));

    const log = readLines(ctx.logs.openExternal)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return { raw: line };
        }
      })
      .filter((entry) => JSON.stringify(entry).includes('pal-gate.invalid'));
    if (!log.length) {
      throw new Error(`没有观察到 openExternal 记录（${ctx.logs.openExternal} 无该 URL；检查 PAL_TEST_OPEN_EXTERNAL_LOG 钩子）`);
    }
    const entry = log.find((item) => String(item.url || '').includes('pal-gate.invalid'));
    if (!entry) {
      throw new Error(`没有观察到 openExternal 记录（${ctx.logs.openExternal} 无该 URL；检查 PAL_TEST_OPEN_EXTERNAL_LOG 钩子）`);
    }
    if (entry.skipped !== true || entry.opened === true) {
      throw new Error(
        `钩子语义不符：PAL_TEST_OPEN_EXTERNAL_LOG 存在时应只记录、不真开浏览器（期望 skipped:true、opened:false），` +
          `实际 ${JSON.stringify(entry)}`
      );
    }
    // 进程快照只作证据记录：系统里已开着浏览器时，Edge/Chrome 会自行起后台进程，不能归因到本次调用；
    // skipped:true 已经证明主进程没有调用 shell.openExternal，页面目标数不变证明没有新窗口。
    const procNote = newProcs.length
      ? `；浏览器进程 ${beforeProcs.size}→${afterProcs.size}（新增 ${newProcs
          .map(([pid, name]) => `${name}#${pid}`)
          .join(', ')}，属系统浏览器后台进程，skipped:true 已证明未由本次调用拉起）`
      : `；浏览器进程 ${beforeProcs.size}→${afterProcs.size}（无新增）`;
    return (
      `window.open→null，页面目标数仍为 ${after}；openExternal 钩子记录 skipped:true（${entry.reason || '只记录不拉起'}）` +
      procNote
    );
  });

  add(
    'exe-metadata',
    '打包 exe 品牌元数据与四档图标（仅 --exe）',
    async (ctx) => {
      const exe = ctx.opts.exePath || ctx.appExe;
      if (!exe || !fs.existsSync(exe)) throw new Error(`找不到打包产物: ${exe}`);
      const data = readExeMetadata(exe);
      const failures = [];
      if (String(data.productName || '').trim() !== 'PAL') {
        failures.push(`ProductName 应为 PAL，实际 ${JSON.stringify(data.productName)}`);
      }
      if (String(data.fileDescription || '').trim() !== 'PAL 启动器') {
        failures.push(`FileDescription 应为「PAL 启动器」，实际 ${JSON.stringify(data.fileDescription)}`);
      }
      if (String(data.fileVersion || '').trim() !== '0.0.1') {
        failures.push(`FileVersion 应为 0.0.1，实际 ${JSON.stringify(data.fileVersion)}`);
      }
      const widths = (data.widths || []).map(Number);
      for (const size of [16, 32, 48]) {
        if (!widths.includes(size)) failures.push(`图标组缺少 ${size} 档（实际宽度: ${widths.join(', ') || '无'}）`);
      }
      if (!widths.includes(0) && !widths.includes(256)) {
        failures.push(`图标组缺少 256 档（实际宽度: ${widths.join(', ') || '无'}）`);
      }
      const rendered = data.rendered || {};
      for (const size of [16, 32, 48, 256]) {
        const got = String(rendered[String(size)] ?? rendered[size] ?? '');
        if (got !== `${size}x${size}`) {
          failures.push(`图标 ${size} 档从 Shell 取不出来（得到 ${got || 'null'}）`);
        }
      }
      if (Number(data.iconCount) < 1) failures.push('exe 里读不到图标资源');
      if (failures.length) throw new Error(failures.join('\n'));
      return (
        `ProductName=PAL，FileDescription=PAL 启动器，FileVersion=0.0.1；` +
        `图标组 ${widths.length} 档（${widths.join('/')}），16/32/48/256 均可从 Shell 提取`
      );
    },
    { modes: ['packaged-exe'] }
  );

  add('row-click-detail', '点实例行（host 元素）打开详情；行内启停按钮不打开', async (ctx) => {
    await gotoPage(ctx, 'instances');
    await waitForInstanceCards(ctx);
    await clearInstanceFilter(ctx);
    await closeSheetIfOpen(ctx);
    const id = ctx.instance.id;
    const name = ctx.instance.name;
    const cardStatus = () =>
      evaluate(
        ctx,
        `(() => { const c = __gate.deepAll('[data-testid="instance-card"]').find((el) => el.getAttribute('data-instance-id') === ${JSON.stringify(
          id
        )}); return c ? c.getAttribute('data-status') : null; })()`
      );

    // 1) 鼠标点行名称区 → sheet 打开
    const point = await cardBodyPoint(ctx, id);
    await ctx.cdp.mouseClick(point.x, point.y, { sessionId: ctx.sessionId });
    await waitSheetVisible(ctx);
    const opened = await evaluate(
      ctx,
      `(() => {
        const d = __gate.deepOne('${detailSheetSelector()}');
        const title = d ? d.querySelector('#sheet-title, .sheet-title') : null;
        return { id: d ? d.getAttribute('data-instance-id') : null, title: title ? __gate.textOf(title) : '', text: d ? __gate.textOf(d).slice(0, 800) : '' };
      })()`
    );
    if (opened.id !== id) throw new Error(`点行后打开的不是该实例：sheet data-instance-id=${opened.id}，期望 ${id}`);
    // 契约 §6.3：实例名/ID 只显示一次（名字在 sheet 头部，概览里是 ID）。
    if (opened.title.trim() !== name) throw new Error(`sheet 头部标题应为实例名 ${name}，实际 ${JSON.stringify(opened.title)}`);
    if (!opened.text.includes(name)) throw new Error(`sheet 全文没有实例名 ${name}：${JSON.stringify(opened.text.slice(0, 160))}`);
    await closeSheetIfOpen(ctx);

    // 2) 键盘：焦点在行宿主上按 Enter → 同样打开
    await evaluate(
      ctx,
      `(() => { const c = __gate.deepAll('[data-testid="instance-card"]').find((el) => el.getAttribute('data-instance-id') === ${JSON.stringify(
        id
      )}); if (c) c.focus(); return !!c; })()`
    );
    await ctx.cdp.pressKey('Enter', { sessionId: ctx.sessionId });
    await waitSheetVisible(ctx);
    await closeSheetIfOpen(ctx);

    // 3) 行内启停按钮不打开 sheet
    if ((await cardStatus()) === 'running') {
      await waitEnabled(ctx, '[data-testid="instance-stop"]');
      await clickDeep(ctx, '[data-testid="instance-stop"]');
      await waitFor(ctx, `(() => { const c = __gate.deepAll('[data-testid="instance-card"]').find((el) => el.getAttribute('data-instance-id') === ${JSON.stringify(id)}); return c && ['stopped','failed'].includes(c.getAttribute('data-status')); })()`, { timeout: 20000, label: '先停到可启动状态' });
    }
    await waitEnabled(ctx, '[data-testid="instance-start"]');
    await clickDeep(ctx, '[data-testid="instance-start"]');
    await sleep(700);
    if (await evaluate(ctx, `!!__gate.deepOne('${detailSheetSelector()}')`)) {
      throw new Error('点行内「启动」按钮打开了详情 sheet（行内按钮必须 stopPropagation）');
    }
    await waitFor(ctx, `(() => { const c = __gate.deepAll('[data-testid="instance-card"]').find((el) => el.getAttribute('data-instance-id') === ${JSON.stringify(id)}); return c && c.getAttribute('data-status') === 'running'; })()`, { timeout: 20000, label: '启动后 running' });
    await waitEnabled(ctx, '[data-testid="instance-stop"]');
    await clickDeep(ctx, '[data-testid="instance-stop"]');
    await sleep(700);
    if (await evaluate(ctx, `!!__gate.deepOne('${detailSheetSelector()}')`)) {
      throw new Error('点行内「停止」按钮打开了详情 sheet');
    }
    await waitFor(ctx, `(() => { const c = __gate.deepAll('[data-testid="instance-card"]').find((el) => el.getAttribute('data-instance-id') === ${JSON.stringify(id)}); return c && ['stopped','failed'].includes(c.getAttribute('data-status')); })()`, { timeout: 20000, label: '停止后回到 stopped' });
    return '鼠标点行 + 焦点行内 Enter 都打开详情；行内启停按钮各点一次都没打开 sheet';
  });

  add('failed-reason', '失败实例：列表行给原因，详情给上次失败 + 下一步', async (ctx) => {
    if (ctx.opts.realPal) {
      return '跳过断言：--real-pal 模式不往真实 PACKHUB_HOME 塞失败记录（health-conclusion 已用真实 health checks 覆盖）';
    }
    await gotoPage(ctx, 'instances');
    await waitForInstanceCards(ctx);
    await clearInstanceFilter(ctx);
    await closeSheetIfOpen(ctx);
    const beforeCount = await evaluate(ctx, `__gate.deepAll('[data-testid="instance-card"]').length`);
    injectFailedInstance(ctx);
    try {
      await reloadInstancesPage(ctx);
      await waitFor(
        ctx,
        `__gate.deepAll('[data-testid="instance-card"]').some((el) => el.getAttribute('data-instance-id') === ${JSON.stringify(
          FAILED_INSTANCE_ID
        )})`,
        { timeout: 20000, label: '失败实例出现在列表' }
      );
      const rowInfo = await evaluate(
        ctx,
        `(() => {
          const card = __gate.deepAll('[data-testid="instance-card"]').find((el) => el.getAttribute('data-instance-id') === ${JSON.stringify(
            FAILED_INSTANCE_ID
          )});
          const reason = __gate.deepAll('[data-testid="row-reason"]').find((el) => __gate.visible(el) && __gate.textOf(el).includes('端口被占用'));
          return {
            status: card ? card.getAttribute('data-status') : null,
            reason: reason ? __gate.textOf(reason) : '',
            cardText: card ? __gate.textOf(card).slice(0, 300) : ''
          };
        })()`
      );
      if (rowInfo.status !== 'failed') throw new Error(`失败实例 data-status 应为 failed，实际 ${rowInfo.status}`);
      if (!rowInfo.reason.includes(FAILED_MESSAGE)) {
        throw new Error(`失败行没有原因摘要（row-reason 不可见/无文字）：${JSON.stringify(rowInfo.reason)}；卡片文字 ${JSON.stringify(rowInfo.cardText)}`);
      }
      const point = await cardBodyPoint(ctx, FAILED_INSTANCE_ID);
      await ctx.cdp.mouseClick(point.x, point.y, { sessionId: ctx.sessionId });
      await waitSheetVisible(ctx);
      const failure = await evaluate(
        ctx,
        `(() => {
          const sec = __gate.deepOne('#modalRoot [data-testid="detail-failure"]');
          if (!sec) return { present: false, actions: [], text: '' };
          return {
            present: true,
            visible: __gate.visible(sec),
            text: __gate.textOf(sec),
            actions: __gate.deepAll('button[data-action]', sec).map((b) => b.dataset.action)
          };
        })()`
      );
      if (!failure.present || !failure.visible) throw new Error('详情没有可见的「最近失败」区（detail-failure）');
      if (!failure.text.includes(FAILED_MESSAGE)) throw new Error(`最近失败没有给出原因：${JSON.stringify(failure.text.slice(0, 200))}`);
      if (!/退出码\s*1/.test(failure.text)) throw new Error(`最近失败没有给出退出码：${JSON.stringify(failure.text.slice(0, 200))}`);
      if (!failure.actions.length) throw new Error('最近失败没有给下一步动作（期望 重新启动 / 查看日志）');
      await closeSheetIfOpen(ctx);
      return `行 data-status=failed，row-reason=「${rowInfo.reason.slice(0, 40)}」；detail-failure 含原因 + 退出码 1 + 动作 ${failure.actions.join('/')}`;
    } finally {
      await closeSheetIfOpen(ctx).catch(() => {});
      removeFailedInstance(ctx);
      await reloadInstancesPage(ctx).catch(() => {});
      const afterCount = await evaluate(ctx, `__gate.deepAll('[data-testid="instance-card"]').length`).catch(() => null);
      if (afterCount !== null && beforeCount !== null && afterCount !== beforeCount) {
        console.warn(`[warn] failed-reason 清理后实例数 ${afterCount}，注入前为 ${beforeCount}（其它检查可能被污染）`);
      }
    }
  });

  add('pack-filter', '整合包页点行 → 实例页按包过滤（搜索框=包名，只剩该包实例）', async (ctx) => {
    await closeSheetIfOpen(ctx);
    const packName = ctx.instance.pack?.name || '';
    if (!packName) throw new Error('测试实例没有 pack 字段，无法验证整合包筛选');
    await gotoPage(ctx, 'packs');
    await waitPageReady(ctx, 'packs');
    await waitFor(ctx, `__gate.deepAll('[data-testid="pack-row"]').length > 0`, { timeout: 20000, label: '整合包行出现' });
    const rows = await evaluate(
      ctx,
      `__gate.deepAll('[data-testid="pack-row"]').map((el) => ({ pack: el.getAttribute('data-pack'), text: __gate.textOf(el).slice(0, 200) }))`
    );
    const row = rows.find((item) => item.pack === packName);
    if (!row) throw new Error(`整合包页没有 data-pack=${packName} 的行（现有: ${rows.map((r) => r.pack).join(', ') || '无'}）`);
    const point = await evaluate(
      ctx,
      `(() => {
        const el = __gate.deepAll('[data-testid="pack-row"]').find((n) => n.getAttribute('data-pack') === ${JSON.stringify(packName)});
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        return { x: r.x + Math.min(r.width * 0.35, 240), y: r.y + r.height / 2 };
      })()`
    );
    if (!point) throw new Error(`找不到 data-pack=${packName} 的可点击行`);
    await ctx.cdp.mouseClick(point.x, point.y, { sessionId: ctx.sessionId });
    await waitFor(ctx, `location.hash === '#/instances'`, { timeout: 8000, label: '跳到实例页' });
    await waitForInstanceCards(ctx);
    await waitFor(
      ctx,
      `(() => { const s = __gate.deepOne('[data-testid="instance-search"]'); return !!s && s.value === ${JSON.stringify(packName)}; })()`,
      { timeout: 8000, label: '搜索框被包名填充' }
    );
    const filtered = await evaluate(
      ctx,
      `(() => ({
        packs: __gate.deepAll('[data-testid="instance-card"]').map((el) => el.getAttribute('data-pack')),
        count: __gate.textOf(document.querySelector('[data-region="instances-count"]')) || ''
      }))()`
    );
    if (!filtered.packs.length) throw new Error(`按包过滤后列表为空（count=${JSON.stringify(filtered.count)}）`);
    const wrong = filtered.packs.filter((value) => value !== packName);
    if (wrong.length) throw new Error(`按包过滤后混入其它包实例: ${wrong.join(', ')}`);
    if (!/命中\s*\d+/.test(filtered.count)) throw new Error(`过滤后页头计数应为「命中 K / 共 M」，实际 ${JSON.stringify(filtered.count)}`);
    await clickDeep(ctx, '[data-action="clear-filter"]');
    await waitFor(ctx, `(() => { const s = __gate.deepOne('[data-testid="instance-search"]'); return !!s && s.value === ''; })()`, { timeout: 5000, label: '清除筛选' });
    const restored = await evaluate(ctx, `__gate.deepAll('[data-testid="instance-card"]').length`);
    if (restored < filtered.packs.length) throw new Error(`清除筛选后实例数反而减少：${filtered.packs.length} → ${restored}`);
    return `点 pack-row(${packName}) → #/instances，搜索框值=包名，${filtered.packs.length} 行全部属于该包，页头「${filtered.count.trim()}」；清空后恢复 ${restored} 行`;
  });

  add('health-conclusion', '详情健康区给结论（通过 / N 项留意 / N 项失败）与问题项，不是只给 JSON', async (ctx) => {
    await gotoPage(ctx, 'instances');
    await waitForInstanceCards(ctx);
    await clearInstanceFilter(ctx);
    await closeSheetIfOpen(ctx);
    const id = ctx.instance.id;
    const openSheet = async () => {
      const point = await cardBodyPoint(ctx, id);
      await ctx.cdp.mouseClick(point.x, point.y, { sessionId: ctx.sessionId });
      await waitSheetVisible(ctx);
      await waitFor(
        ctx,
        `(() => { const c = __gate.deepOne('#modalRoot [data-testid="detail-health-conclusion"]'); return !!c && __gate.visible(c); })()`,
        { timeout: 25000, label: '健康结论出现' }
      );
    };
    const readHealth = () =>
      evaluate(
        ctx,
        `(() => {
          const c = __gate.deepOne('#modalRoot [data-testid="detail-health-conclusion"]');
          const sec = __gate.deepOne('#modalRoot [data-testid="detail-health"]');
          const issues = sec ? __gate.deepAll('.check-item', sec) : [];
          return {
            text: c ? __gate.textOf(c) : '',
            section: sec ? __gate.textOf(sec).slice(0, 500) : '',
            issues: issues.map((el) => __gate.textOf(el)),
            raw: !!(sec && sec.querySelector('details.raw'))
          };
        })()`
      );

    // 第一阶段：全 ok → 结论「健康检查通过」（假 pal 自定义样本；真实模式走真实 health）
    if (!ctx.opts.realPal) {
      fs.writeFileSync(
        ctx.logs.health,
        JSON.stringify({
          ok: true,
          checks: [
            { name: 'record', status: 'ok', detail: 'instance.json 可读' },
            { name: 'process', status: 'ok', detail: '没有托管进程' }
          ]
        })
      );
    }
    await openSheet();
    const okHealth = await readHealth();
    const okText = okHealth.text.replace(/\s+/g, ' ').trim();
    if (okText.startsWith('{')) throw new Error(`健康结论区直接渲染了 JSON，没有结论：${JSON.stringify(okText.slice(0, 120))}`);
    if (ctx.opts.realPal) {
      if (!/健康检查通过|项需要留意|项失败/.test(okText)) {
        throw new Error(`真实 health 的结论不是三档之一：${JSON.stringify(okText.slice(0, 120))}（健康区 ${JSON.stringify(okHealth.section.slice(0, 160))}）`);
      }
    } else {
      if (!okText.includes('健康检查通过')) throw new Error(`全部 ok 时结论应为「健康检查通过」，实际 ${JSON.stringify(okText)}`);
      if (okHealth.issues.length) throw new Error(`全部 ok 时不应列问题项：${JSON.stringify(okHealth.issues)}`);
    }
    if (!okHealth.raw) throw new Error('健康区没有把原始 JSON 收进折叠详情');
    await closeSheetIfOpen(ctx);

    // 第二阶段（仅假 pal）：warn + fail → 「1 项失败」；health 退出码 1 不能被当成命令失败吞掉
    if (!ctx.opts.realPal) {
      fs.writeFileSync(
        ctx.logs.health,
        JSON.stringify({
          ok: false,
          checks: [
            { name: 'record', status: 'ok', detail: 'instance.json 可读' },
            { name: 'baseline', status: 'warn', detail: '没有 baseline.json（老实例）' },
            { name: 'status', status: 'fail', detail: `启动失败：${FAILED_MESSAGE}` }
          ]
        })
      );
      await openSheet();
      await clickDeep(ctx, '#modalRoot [data-testid="detail-health-refresh"]');
      await waitFor(
        ctx,
        `(() => { const c = __gate.deepOne('#modalRoot [data-testid="detail-health-conclusion"]'); return !!c && __gate.textOf(c).includes('1 项失败'); })()`,
        { timeout: 25000, label: '失败结论出现' }
      );
      const badHealth = await readHealth();
      if (badHealth.issues.length !== 2) {
        throw new Error(`warn + fail 时问题项应列出 2 条，实际 ${badHealth.issues.length}: ${JSON.stringify(badHealth.issues)}`);
      }
      if (!badHealth.section.includes('端口被占用')) {
        throw new Error(`问题项没有给出后端 detail：${JSON.stringify(badHealth.section.slice(0, 240))}`);
      }
      if (/检查不了/.test(badHealth.section)) {
        throw new Error('health 退出码 1 被当成命令失败：详情显示「检查不了」而不是 checks 结论（CONTRACT §4.2 要求解析 stdout JSON）');
      }
      const healthCall = lastFakeCall(ctx, 'health');
      if (!healthCall || healthCall.healthOverride !== true) throw new Error('假 pal 没收到 health 覆盖样本（PAL_FAKE_HEALTH 未生效）');
      await closeSheetIfOpen(ctx);
      fs.rmSync(ctx.logs.health, { force: true });
      return `全 ok →「${okText}」；warn+fail（health exit 1）→「1 项失败」+ 2 条问题项（含后端 detail），原始 JSON 折叠`;
    }
    return `真实 health 结论：${okText}；原始 JSON 折叠`;
  });

  add('detail-book', '详情任务书：无任务书说明、视图/进度/步骤、刷新与人工确认（假 pal）', async (ctx) => {
    if (ctx.opts.realPal) return '跳过断言：--real-pal 模式不注入假任务书';
    const root = ctx.instance.root;
    const bookFile = ctx.logs.book;
    const failFile = ctx.logs.bookFail;
    const bookSections = () =>
      evaluate(
        ctx,
        `(() => {
          const sec = __gate.deepOne('#modalRoot [data-testid="detail-book"]');
          if (!sec) return { present: false, text: '', stages: [], current: '', hash: location.hash, sheetOpen: false };
          const stages = __gate.deepAll('[data-testid="detail-book-stage"]', sec).map((el) => ({
            id: el.getAttribute('data-stage-id'),
            status: el.getAttribute('data-status'),
            text: __gate.textOf(el)
          }));
          const cur = sec.querySelector('[data-testid="detail-book-current"]');
          return {
            present: true,
            visible: __gate.visible(sec),
            text: __gate.textOf(sec),
            stages,
            current: cur ? __gate.textOf(cur) : '',
            empty: !!sec.querySelector('[data-testid="detail-book-empty"]'),
            refresh: !!sec.querySelector('[data-testid="detail-book-refresh"]'),
            confirm: !!sec.querySelector('[data-testid="detail-book-confirm"]'),
            hash: location.hash,
            sheetOpen: !!__gate.deepOne('#modalRoot [data-testid="detail-modal"]')
          };
        })()`
      );
    const openInstances = async () => {
      await gotoPage(ctx, 'instances');
      await waitForInstanceCards(ctx);
      await clearInstanceFilter(ctx);
      await closeSheetIfOpen(ctx);
    };
    const openSheet = async () => {
      const point = await cardBodyPoint(ctx, ctx.instance.id);
      await ctx.cdp.mouseClick(point.x, point.y, { sessionId: ctx.sessionId });
      await waitSheetVisible(ctx);
    };
    const fromRoot = (calls) => {
      const call = [...calls].reverse().find((item) => item.command === 'book');
      if (!call) throw new Error('假 pal 没收到 book 调用');
      const argv = call.argv || [];
      const at = argv.indexOf('--project');
      const project = at >= 0 ? argv[at + 1] : '';
      if (argv[0] !== 'book') throw new Error(`book argv 第一项应为 book：${JSON.stringify(argv)}`);
      if (!argv.includes('--json')) throw new Error(`book 必须带 --json：${JSON.stringify(argv)}`);
      if (path.resolve(project) !== path.resolve(root)) {
        throw new Error(`book 的 --project 应为实例 root ${root}，实际 ${JSON.stringify(project)}（argv=${JSON.stringify(argv)}）`);
      }
      return { call, argv };
    };

    fs.rmSync(bookFile, { force: true });
    fs.rmSync(failFile, { force: true });
    try {
      // 1) 没有任务书：明确说明，不是错误；book 调用显式 --project <root> --json
      await openInstances();
      await openSheet();
      await waitFor(
        ctx,
        `(() => {
          const el = __gate.deepOne('#modalRoot [data-testid="detail-book-empty"]');
          return !!el && __gate.visible(el) && __gate.textOf(el).includes('这个实例没有任务书');
        })()`,
        { timeout: 20000, label: '详情出现「这个实例没有任务书」' }
      );
      const noBook = await bookSections();
      if (!noBook.present || /读取任务书失败|alert--error/.test(noBook.text)) {
        throw new Error(`没有任务书应是说明而不是错误：${JSON.stringify(noBook.text.slice(0, 240))}`);
      }
      const noBookCalls = await waitFakeCall(
        ctx,
        (call) => call.command === 'book' && call.action === 'status' && call.project === root,
        { timeout: 15000, label: 'book --project <root>（无任务书）' }
      );
      fromRoot(noBookCalls);
      await closeSheetIfOpen(ctx);

      // 2) 有任务书：书名/about/进度/当前步/步骤清单与完成来源
      const view = {
        apiVersion: 'packhub.dev/book-state/v0',
        book: 'guide',
        title: '上手指南',
        about: '从零到一走一遍',
        current: 'd',
        goals: ['d'],
        available: ['d', 'c'],
        done: ['a', 'b'],
        total: 4,
        complete: false,
        stages: [
          { id: 'a', title: '准备', status: 'done', by: 'evidence' },
          { id: 'b', title: '认领', status: 'done', by: 'confirm' },
          {
            id: 'c',
            title: '起草',
            purpose: '写出初稿',
            next: '运行生成器',
            track: 'main',
            evidence: [{ path: 'out/draft.md', minBytes: 10, contains: ['标题'] }],
            status: 'todo'
          },
          { id: 'd', title: '收尾', track: '交付', key: true, status: 'current' }
        ],
        html: path.join(root, '.packhub', 'book.html')
      };
      fs.writeFileSync(bookFile, JSON.stringify(view, null, 2));
      await openSheet();
      await waitFor(
        ctx,
        `(() => { const el = __gate.deepOne('#modalRoot [data-testid="detail-book-current"]'); return !!el && __gate.visible(el); })()`,
        { timeout: 20000, label: '任务书当前步出现' }
      );
      // 先选择另一章的非推荐任务，之后刷新和确认均应作用于用户选择。
      await clickDeep(ctx, '#modalRoot [data-testid="detail-book-stage"][data-stage-id="c"]');
      const shown = await bookSections();
      for (const needle of [
        '上手指南',
        '从零到一走一遍',
        '2 / 4',
        '所选任务',
        '关键目标',
        '交付',
        '写出初稿',
        '运行生成器',
        'out/draft.md',
        '至少 10 字节',
        '含「标题」',
        '证据核实',
        '人工确认'
      ]) {
        if (!shown.text.includes(needle)) {
          throw new Error(`任务书区块缺少「${needle}」：${JSON.stringify(shown.text.slice(0, 320))}`);
        }
      }
      const statuses = shown.stages.map((s) => `${s.id}:${s.status}`).join(',');
      if (shown.stages.length !== 4 || statuses !== 'a:done,b:done,c:todo,d:current') {
        throw new Error(`步骤状态不对：${statuses || '（无步骤）'}`);
      }
      if (!shown.stages[0].text.includes('证据核实')) throw new Error(`已完成步骤 a 缺「证据核实」：${shown.stages[0].text}`);
      if (!shown.stages[1].text.includes('人工确认')) throw new Error(`已完成步骤 b 缺「人工确认」：${shown.stages[1].text}`);
      if (!shown.refresh || !shown.confirm) throw new Error('任务书缺刷新或人工确认按钮');
      if (shown.hash !== '#/instances' || !shown.sheetOpen) throw new Error('打开任务书后跳页/关 sheet 了');
      const shownCalls = await waitFakeCall(
        ctx,
        (call) => call.command === 'book' && call.action === 'status' && call.project === root,
        { timeout: 15000, label: 'book --project <root>（有任务书）' }
      );
      fromRoot(shownCalls);

      // 3) 刷新：重新调 CLI，不跳页
      const statusBefore = fakeCalls(ctx).filter((call) => call.command === 'book' && call.action === 'status').length;
      await clickDeep(ctx, '#modalRoot [data-testid="detail-book-refresh"]');
      const refreshDeadline = Date.now() + 15000;
      let refreshed = false;
      while (Date.now() < refreshDeadline) {
        const statusNow = fakeCalls(ctx).filter((call) => call.command === 'book' && call.action === 'status').length;
        if (statusNow > statusBefore) {
          refreshed = true;
          break;
        }
        await sleep(120);
      }
      if (!refreshed) throw new Error('点任务书刷新后假 pal 没收到新的 book --json 调用');
      await waitFor(
        ctx,
        `(() => { const el = __gate.deepOne('#modalRoot [data-testid="detail-book-current"]'); return !!el && __gate.visible(el); })()`,
        { timeout: 15000, label: '刷新后任务书仍在' }
      );
      if ((await bookSections()).hash !== '#/instances') throw new Error('刷新任务书后跳页了');

      // 4) 人工确认当前步：二次确认 → pal book confirm <stage> --project <root> --json → 视图更新
      await clickDeep(ctx, '#modalRoot [data-testid="detail-book-confirm"]');
      await waitFor(
        ctx,
        `(() => { const el = __gate.deepOne('#modalRoot [data-testid="detail-book-confirm-panel"]'); return !!el && __gate.visible(el) && __gate.textOf(el).includes('起草'); })()`,
        { timeout: 8000, label: '人工确认面板出现' }
      );
      await clickDeep(ctx, '#modalRoot [data-testid="detail-book-confirm-submit"]');
      const confirmCalls = await waitFakeCall(
        ctx,
        (call) => call.command === 'book' && call.action === 'confirm' && call.stage === 'c' && call.project === root,
        { timeout: 15000, label: 'book confirm c --project <root>' }
      );
      const confirmCall = [...confirmCalls].reverse().find((call) => call.command === 'book' && call.action === 'confirm');
      const cargv = confirmCall.argv || [];
      if (cargv[1] !== 'confirm' || cargv[2] !== 'c' || !cargv.includes('--json')) {
        throw new Error(`book confirm argv 不对：${JSON.stringify(cargv)}`);
      }
      await waitFor(
        ctx,
        `(() => {
          const sec = __gate.deepOne('#modalRoot [data-testid="detail-book"]');
          if (!sec) return false;
          const cur = sec.querySelector('[data-testid="detail-book-current"]');
          const stages = __gate.deepAll('[data-testid="detail-book-stage"]', sec);
          const c = stages.find((el) => el.getAttribute('data-stage-id') === 'c');
          return !!cur && __gate.textOf(cur).includes('收尾')
            && !!c && c.getAttribute('data-status') === 'done' && __gate.textOf(c).includes('人工确认')
            && __gate.textOf(sec).includes('3 / 4');
        })()`,
        { timeout: 15000, label: '确认后任务书进度更新为 3 / 4、当前步收尾' }
      );
      const afterConfirm = await bookSections();
      if (afterConfirm.hash !== '#/instances' || !afterConfirm.sheetOpen) {
        throw new Error('确认当前步后跳页/关 sheet 了');
      }

      // 5) 失败：统一错误提示（code/message/hint），不跳页
      fs.writeFileSync(failFile, '1');
      await clickDeep(ctx, '#modalRoot [data-testid="detail-book-confirm"]');
      await waitFor(
        ctx,
        `(() => { const el = __gate.deepOne('#modalRoot [data-testid="detail-book-confirm-panel"]'); return !!el && __gate.visible(el); })()`,
        { timeout: 8000, label: '第二次确认面板出现' }
      );
      await clickDeep(ctx, '#modalRoot [data-testid="detail-book-confirm-submit"]');
      await waitFor(
        ctx,
        `(() => {
          const sec = __gate.deepOne('#modalRoot [data-testid="detail-book"]');
          if (!sec) return false;
          const text = __gate.textOf(sec);
          return text.includes('确认失败') && text.includes('确认不了这一步：d') && text.includes('这一步现在不能确认');
        })()`,
        { timeout: 15000, label: '确认失败显示统一错误块' }
      );
      const failed = await bookSections();
      if (failed.hash !== '#/instances' || !failed.sheetOpen) throw new Error('确认失败后跳页/关 sheet 了');
      return `无任务书 →「这个实例没有任务书」（book argv 含 --project ${root} --json）；有书 → 书名/about/2 / 4/当前步/4 步与完成来源；刷新重调不跳页；确认 c → 3 / 4、当前步收尾（argv 含 confirm c --project --json）；失败显示「确认失败」不跳页`;
    } finally {
      fs.rmSync(bookFile, { force: true });
      fs.rmSync(failFile, { force: true });
      await closeSheetIfOpen(ctx).catch(() => {});
    }
  });

  add('install-target', '安装页 target=project → 假 pal argv 含 --project <dir>', async (ctx) => {
    if (ctx.opts.realPal) return '跳过断言：--real-pal 模式不驱动安装表单（会真写盘）';
    await closeSheetIfOpen(ctx);
    await gotoPage(ctx, 'install');
    await waitFor(ctx, `!!document.querySelector('[data-testid="install-form"]')`, { timeout: 15000, label: '安装表单出现' });
    await waitFor(
      ctx,
      `(() => {
        const sel = document.querySelector('[data-testid="install-host"]');
        const submit = document.querySelector('[data-testid="install-submit"]');
        return !!sel && !sel.disabled && [...sel.options].some((o) => o.value && !o.disabled) && !!submit && !submit.disabled;
      })()`,
      { timeout: 30000, label: '安装表单可用（宿主探测完成）' }
    );
    const projectDir = path.join(ctx.work, 'project-dir');
    await fsp.mkdir(projectDir, { recursive: true });
    const host = await evaluate(
      ctx,
      `(() => { const sel = document.querySelector('[data-testid="install-host"]'); const option = [...sel.options].find((o) => o.value && !o.disabled); return option ? option.value : ''; })()`
    );
    if (!host) throw new Error('安装页没有可用宿主，无法提交 target=project');

    await clickDeep(ctx, 'label:has(input[data-testid="install-target-project"])');
    await waitFor(
      ctx,
      `(() => { const row = document.querySelector('[data-install-row="target-dir"]'); return !!row && !row.hidden; })()`,
      { timeout: 5000, label: '项目目录输入出现' }
    );
    const setValue = async (selector, value) => {
      await evaluate(
        ctx,
        `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return false;
          const proto = Object.getPrototypeOf(el);
          const desc = Object.getOwnPropertyDescriptor(proto, 'value');
          if (desc && desc.set) desc.set.call(el, ${JSON.stringify(value)});
          else el.value = ${JSON.stringify(value)};
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`
      );
      await sleep(150);
    };
    await setValue('[data-testid="install-dir"]', projectDir);
    await setValue('[data-testid="install-source"]', FIXTURE);
    await evaluate(
      ctx,
      `(() => {
        const sel = document.querySelector('[data-testid="install-host"]');
        sel.value = ${JSON.stringify(host)};
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return sel.value;
      })()`
    );
    await sleep(150);
    const form = await evaluate(
      ctx,
      `(() => ({
        target: document.querySelector('input[data-field="target"]:checked') ? document.querySelector('input[data-field="target"]:checked').value : '',
        dir: document.querySelector('[data-testid="install-dir"]') ? document.querySelector('[data-testid="install-dir"]').value : '',
        source: document.querySelector('[data-testid="install-source"]') ? document.querySelector('[data-testid="install-source"]').value : '',
        host: document.querySelector('[data-testid="install-host"]') ? document.querySelector('[data-testid="install-host"]').value : '',
        submitDisabled: document.querySelector('[data-testid="install-submit"]') ? document.querySelector('[data-testid="install-submit"]').disabled : true
      }))()`
    );
    if (form.target !== 'project') throw new Error(`「安装到」没有切到项目目录：${JSON.stringify(form)}`);
    if (path.resolve(form.dir) !== path.resolve(projectDir)) throw new Error(`目录输入值不对：${JSON.stringify(form)}`);
    if (!form.source) throw new Error(`来源没有填进去：${JSON.stringify(form)}`);
    if (form.host !== host) throw new Error(`宿主没有选中：${JSON.stringify(form)}`);
    if (form.submitDisabled) throw new Error(`安装按钮仍禁用，无法提交：${JSON.stringify(form)}`);
    await clickDeep(ctx, '[data-testid="install-submit"]');
    const calls = await waitFakeCall(ctx, (call) => call.command === 'install' && (call.argv || []).includes('--project'), {
      timeout: 25000,
      label: 'install --project'
    });
    const call = [...calls].reverse().find((item) => item.command === 'install' && (item.argv || []).includes('--project'));
    const argv = call.argv || [];
    const index = argv.indexOf('--project');
    const gotDir = argv[index + 1] || '';
    if (path.resolve(gotDir) !== path.resolve(projectDir)) {
      throw new Error(`--project 后应为 ${projectDir}，实际 ${JSON.stringify(gotDir)}（argv=${JSON.stringify(argv)}）`);
    }
    if (argv.includes('--home')) throw new Error(`target=project 不应出现 --home（argv=${JSON.stringify(argv)}）`);
    const hostIndex = argv.indexOf('--host');
    if (hostIndex === -1 || argv[hostIndex + 1] !== host) {
      throw new Error(`argv 的 --host 应与表单一致（期望 ${host}；argv=${JSON.stringify(argv)}）`);
    }
    await waitFor(
      ctx,
      `(() => { const pre = document.querySelector('[data-testid="install-output"]'); return !!pre && pre.textContent.includes('--project'); })()`,
      { timeout: 10000, label: '安装输出显示 --project 预览' }
    ).catch(() => {});
    const ui = await evaluate(
      ctx,
      `(() => {
        const pre = document.querySelector('[data-testid="install-output"]');
        const err = document.querySelector('[data-testid="install-error"]');
        return { output: pre ? pre.textContent : '', errorHidden: !err || err.hidden };
      })()`
    );
    if (!ui.output.includes('--project')) throw new Error(`安装输出没有显示实际参数 --project：${JSON.stringify(ui.output.slice(0, 200))}`);
    if (!ui.errorHidden) throw new Error(`提交后安装错误区可见：${JSON.stringify(ui.output.slice(-200))}`);
    await evaluate(ctx, `(() => { const b = document.querySelector('[data-testid="install-again"]'); if (b) b.click(); return !!b; })()`);
    return `argv=${JSON.stringify(argv)}；源=${FIXTURE}；输出区含 --project 预览；安装错误区隐藏`;
  });

  add('console-clean', '无 console 异常 / CSP 违规 / 未处理 Promise', async (ctx) => {
    for (const page of PAGES) {
      await gotoPage(ctx, page).catch(() => {});
    }
    await gotoPage(ctx, 'instances').catch(() => {});
    await sleep(800);
    const pageState = await evaluate(
      ctx,
      `({ errors: (window.__gateErrors || []).slice(0, 20), csp: (window.__gateCsp || []).slice(0, 20) })`
    );
    const errors = [
      ...ctx.console.errors.map((text) => `console.error: ${text}`),
      ...ctx.console.exceptions.map((text) => `exception: ${text}`),
      ...ctx.console.logErrors.map((text) => `log: ${text}`),
      ...pageState.errors.map((text) => `window: ${text}`)
    ];
    const csp = [...ctx.console.csp, ...pageState.csp];
    if (csp.length) throw new Error(`CSP 违规 ${csp.length} 条:\n  ${csp.slice(0, 6).join('\n  ')}`);
    if (errors.length) throw new Error(`console/异常 ${errors.length} 条:\n  ${errors.slice(0, 8).join('\n  ')}`);
    return `遍历五分区后无 console.error / 异常 / CSP 违规（warnings=${ctx.console.warnings.length}）`;
  });
}

// 对比度：遍历当前页所有元素（递归 shadow root），只对有直接文本节点的元素算；
// 背景取最近的 composed 不透明祖先；跳过「装饰性 / disabled / 渐变 / 隐藏 / 透明」并分别计数。
const CONTRAST_SCRIPT = String.raw`
(() => {
  const parse = (value) => {
    const m = String(value).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const parts = m[1].split(',').map((v) => Number(v.trim()));
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const linear = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const lum = (c) => 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b);
  const ratio = (a, b) => {
    const l1 = lum(a);
    const l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const parentOf = (node) => node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
  const composedClosest = (el, selector) => {
    let node = el;
    while (node && node.nodeType === 1) {
      if (node.matches && node.matches(selector)) return node;
      node = parentOf(node);
    }
    return null;
  };
  const deepElements = (root) => {
    const out = [];
    const walk = (r) => {
      for (const el of r.querySelectorAll('*')) {
        out.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(root || document);
    return out;
  };
  const bgOf = (el) => {
    let node = el;
    let sawGradient = false;
    while (node && node.nodeType === 1) {
      const cs = getComputedStyle(node);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') sawGradient = true;
      const c = parse(cs.backgroundColor);
      if (c && c.a >= 0.95) return { color: c, sawGradient };
      node = parentOf(node);
    }
    const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
    return { color: bodyBg && bodyBg.a >= 0.95 ? bodyBg : { r: 255, g: 255, b: 255, a: 1 }, sawGradient };
  };
  const secondaryClass = /(^|\s)(muted|hint|subtle|meta|secondary|caption|tertiary|dim)(\s|$)/;
  const meaningful = (text) => /[\p{L}\p{N}]/u.test(text);
  const samples = [];
  const skipped = { decorative: 0, disabled: 0, gradient: 0, hidden: 0, transparent: 0 };
  for (const el of deepElements(document.body)) {
    if (el instanceof SVGElement) continue;
    if (/^(STYLE|SCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
    const ownText = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent.trim())
      .join(' ')
      .trim();
    if (!ownText) continue;
    if (composedClosest(el, '[aria-hidden="true"]')) { skipped.hidden += 1; continue; }
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.1) { skipped.hidden += 1; continue; }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') { skipped.disabled += 1; continue; }
    if (!meaningful(ownText)) { skipped.decorative += 1; continue; }
    const fg = parse(cs.color);
    if (!fg || fg.a < 0.9) { skipped.transparent += 1; continue; }
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) { skipped.hidden += 1; continue; }
    const bg = bgOf(el);
    const size = parseFloat(cs.fontSize);
    const secondary = secondaryClass.test(typeof el.className === 'string' ? el.className : '');
    let bgColor = bg.color;
    if (bg.sawGradient) {
      const flat = parse(getComputedStyle(el).backgroundColor);
      if (!flat || flat.a < 0.95) { skipped.gradient += 1; continue; }
      bgColor = flat;
    }
    samples.push({
      text: ownText.slice(0, 40),
      selector: __gate.path(el),
      size: Math.round(size * 10) / 10,
      secondary,
      ratio: Math.round(ratio(fg, bgColor) * 100) / 100,
      color: cs.color,
      bg: 'rgb(' + bgColor.r + ',' + bgColor.g + ',' + bgColor.b + ')'
    });
  }
  return { samples, skipped };
})()`;

async function measureOverflow(ctx, width, height) {
  let actual = false;
  let resizeError = '';
  try {
    await ctx.cdp.setWindowSize(ctx.targetId, width, height);
    await sleep(500);
    const inner = await evaluate(ctx, '({ w: window.innerWidth, h: window.innerHeight })');
    actual = Math.abs(inner.w - width) <= 40 && Math.abs(inner.h - height) <= 60;
    if (!actual) resizeError = `窗口尺寸实际为 ${inner.w}×${inner.h}`;
  } catch (err) {
    resizeError = String(err?.message || err).split('\n')[0];
  }
  if (!actual) {
    await ctx.cdp.setViewport(width, height, { sessionId: ctx.sessionId });
    await sleep(250);
  }
  const failures = [];
  const details = [];
  try {
    for (const page of PAGES) {
      await gotoPage(ctx, page);
      const info = await evaluate(
        ctx,
        `(() => {
          const doc = document.documentElement;
          const body = document.body;
          const cw = window.innerWidth;
          const offenders = [...document.querySelectorAll('body *')]
            .filter((el) => {
              const cs = getComputedStyle(el);
              if (cs.display === 'none' || cs.visibility === 'hidden') return false;
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && r.right > cw + 1 && cs.position !== 'fixed';
            })
            .slice(0, 8)
            .map((el) => __gate.describe(el) + ' right=' + Math.round(el.getBoundingClientRect().right));
          return {
            docOverflow: doc.scrollWidth - doc.clientWidth,
            bodyOverflow: body.scrollWidth - body.clientWidth,
            innerWidth: cw,
            innerHeight: window.innerHeight,
            offenders
          };
        })()`
      );
      if (info.docOverflow > 1 || info.bodyOverflow > 1) {
        failures.push(
          `${PAGE_LABEL[page]}: 文档横向溢出 ${info.docOverflow}px / body ${info.bodyOverflow}px（视口 ${info.innerWidth}px）` +
            (info.offenders.length ? `\n    越界元素: ${info.offenders.join(' | ')}` : '')
        );
      }
      details.push(`${PAGE_LABEL[page]}(视口${info.innerWidth}px)`);
    }
  } finally {
    if (!actual) await ctx.cdp.clearViewport({ sessionId: ctx.sessionId }).catch(() => {});
  }
  if (failures.length) throw new Error(`${width}×${height} 横向溢出:\n  ${failures.join('\n  ')}`);
  const modeNote = actual ? '真实窗口' : `CDP 视口模拟${resizeError ? `，真实 resize 不可用：${resizeError}` : ''}`;
  return `${width}×${height}（${modeNote}）: ${details.join('，')} 均无横向溢出`;
}

// ---------- 运行 / 报告 ----------

async function runChecks(ctx) {
  const { checks } = (() => {
    const registry = createChecks();
    registerChecks(registry);
    return registry;
  })();
  const selected = (() => {
    const mode = ctx.opts.exe ? 'packaged-exe' : 'dev-electron';
    const byMode = checks.filter((check) => !check.modes || check.modes.includes(mode));
    if (!ctx.opts.only) return byMode;
    return byMode.filter((check) => ctx.opts.only.has(check.id));
  })();
  if (!selected.length) {
    const available = checks.filter((check) => !check.modes || check.modes.includes(ctx.opts.exe ? 'packaged-exe' : 'dev-electron'));
    throw new Error(`--only 没有匹配的条目（当前模式可用: ${available.map((c) => c.id).join(', ')}）`);
  }

  const results = [];
  for (const check of selected) {
    const started = Date.now();
    process.stdout.write(`[RUN ] ${check.id} ${check.title} ... `);
    try {
      const detail = await check.fn(ctx);
      const ms = Date.now() - started;
      results.push({ id: check.id, title: check.title, status: 'PASS', detail, ms });
      console.log(`PASS (${ms}ms)`);
      if (detail) console.log(`       ${String(detail).replace(/\n/g, '\n       ')}`);
    } catch (err) {
      const ms = Date.now() - started;
      results.push({
        id: check.id,
        title: check.title,
        status: 'FAIL',
        error: err?.message || String(err),
        stack: err?.stack || '',
        ms
      });
      console.log(`FAIL (${ms}ms)`);
      console.log(`       ${String(err?.message || err).replace(/\n/g, '\n       ')}`);
      await screenshot(ctx, check.id);
    }
  }
  return results;
}

function writeReport(ctx, results) {
  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL');
  const summary = {
    mode: ctx.opts.exe ? 'packaged-exe' : 'dev-electron',
    app: rel(ctx.appExe || ''),
    palCli: ctx.pal,
    actions: ctx.opts.realPal ? 'real-cli' : 'fake-pal-injection',
    fakePal: ctx.fakePalCmd,
    home: ctx.home,
    port: ctx.port,
    passed,
    failed: failed.length,
    results,
    artifacts: ctx.artifacts,
    logs: ctx.logs
  };
  const reportFile = path.join(ctx.work, 'report.json');
  fs.writeFileSync(reportFile, JSON.stringify(summary, null, 2));
  return { reportFile, summary, passed, failed };
}

function printSummary(ctx, report) {
  console.log('\n================ PAL Desktop 质量门 ================');
  console.log(`模式      : ${ctx.opts.exe ? '打包 exe' : '开发态 electron .'}`);
  console.log(`应用      : ${ctx.appExe}`);
  console.log(`PAL CLI   : ${ctx.pal}`);
  console.log(`造实例    : 真实 CLI（pal install ${FIXTURE} --host dsh）`);
  console.log(`真实数据  : 实例字段来自真实 pal list --json 快照（${ctx.instance.name} / ${ctx.instance.id}）`);
  console.log(
    `运行时数据: ${ctx.opts.realPal ? '真实 CLI（pal list 直接读）' : '假 pal 转发上述真实快照；start/stop/restart 只改 status/pid/ports'}` 
  );
  console.log(`动作层    : ${ctx.opts.realPal ? '真实 CLI（pal start/stop/restart）' : `假 pal 注入（argv 记录：${ctx.logs.fake}）`}`);
  console.log(`数据目录  : ${ctx.home}`);
  console.log(`CDP 端口  : ${ctx.port}`);
  console.log('--------------------------------------------------');
  for (const result of report.summary.results) {
    const mark = result.status === 'PASS' ? 'PASS' : 'FAIL';
    console.log(`[${mark}] ${result.id.padEnd(20)} ${result.title}`);
    if (result.status === 'FAIL') {
      console.log(`       原因: ${String(result.error).split('\n')[0]}`);
    }
  }
  console.log('--------------------------------------------------');
  console.log(`汇总: ${report.passed} 通过 / ${report.failed.length} 失败 / ${report.summary.results.length} 总计`);
  if (report.failed.length) {
    console.log(`失败截图: ${ctx.artifacts}`);
  }
  console.log(`报告: ${report.reportFile}`);
  console.log(`临时目录: ${ctx.work}${ctx.opts.keep || report.failed.length ? '（已保留）' : '（成功后删除，--keep 可保留）'}`);
  if (report.failed.length) {
    console.log('\n失败项最小复现:');
    console.log('  node tools/gate.mjs' + (ctx.opts.exe ? ' --exe' : '') + (ctx.opts.only ? ` --only=${[...ctx.opts.only].join(',')}` : ''));
    console.log(`  报告: ${report.reportFile}`);
  }
  console.log('==================================================');
}

async function cleanup(ctx) {
  if (ctx.appProc && ctx.appExit === null) {
    killTree(ctx.appProc.pid);
    await sleep(300);
  }
  if (ctx.cdp) ctx.cdp.close();
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const ctx = { opts };
  try {
    await prepare(ctx);
    await launchApp(ctx);
    const results = await runChecks(ctx);
    const report = writeReport(ctx, results);
    printSummary(ctx, report);
    await cleanup(ctx);
    const keep = opts.keep || report.failed.length > 0;
    if (!keep) {
      await fsp.rm(ctx.work, { recursive: true, force: true }).catch(() => {});
    }
    process.exitCode = report.failed.length ? 1 : 0;
  } catch (err) {
    console.error('\n[FATAL] 质量门未能完成启动/准备：');
    console.error(err?.stack || err);
    if (ctx.work) {
      console.error(`\n临时目录: ${ctx.work}`);
      if (ctx.logs) {
        for (const [name, file] of Object.entries(ctx.logs)) {
          if (fs.existsSync(file)) console.error(`  ${name}: ${file}`);
        }
      }
    }
    await cleanup(ctx).catch(() => {});
    process.exitCode = 1;
  }
}

main();
