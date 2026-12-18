'use strict';

/**
 * PAL CLI 封装：定位可执行文件、拼参数、跑子进程、把失败归一成 {code,message,hint}。
 *
 * 这一层只依赖 node:child_process / node:fs / node:path，不碰 Electron，便于在纯 node 里自测。
 * 所有调用都带超时；超时先 taskkill /T /F（Windows）杀整棵进程树，再报 timeout。
 * 同一实例的写动作（start/stop/restart/update/remove/modes）由 serialize() 串行化；
 * 命令名与参数形状以 tmp/refactor/CONTRACT-v3.md §5 为准，改动先改合约。
 */

const { spawn } = require('node:child_process');
const { existsSync, readFileSync, statSync } = require('node:fs');
const path = require('node:path');

/** 各命令的超时（毫秒）。契约 §5：install/update 180s、remove/adopt 120s、interfaces 30s。 */
const TIMEOUTS = Object.freeze({
  list: 10000,
  start: 90000,
  stop: 60000,
  restart: 120000,
  install: 180000,
  update: 180000,
  remove: 120000,
  adopt: 120000,
  interfaces: 30000,
  hosts: 30000,
  health: 30000,
  book: 30000,
  bookConfirm: 30000,
  version: 10000,
});

const DEFAULT_TIMEOUT_MS = 30000;
/** 一次 CLI 的输出保留上限；超过就截断，避免把整个日志塞进 IPC。 */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

const PAL_MISSING_HINT =
  '装 PAL：在仓库里 pnpm build:local，再 npm i -g dist/local；或用 PAL_BIN 指向 pal.cmd / pal.exe / pal.cjs 的绝对路径。';

const PAL_COMMANDS = new Set([
  'list',
  'start',
  'stop',
  'restart',
  'install',
  'update',
  'remove',
  'adopt',
  'interfaces',
  'hosts',
  'health',
  'version',
  'show',
  'book',
  'bookConfirm',
]);

/** 安装落点（CONTRACT §2/§5）：managed = PAL 数据目录，attached = 指定目录，project = 项目目录。 */
const INSTALL_TARGETS = new Set(['managed', 'attached', 'project']);

/**
 * 可归一化并透传给渲染进程的错误码：
 * 前一段是核心层自己的（找不到 PAL / 超时 / 打开失败…），后一段是后端 PalError 的稳定码
 * （CONTRACT §4.4）。两边同码，前端不用按来源分支。
 */
const ERROR_CODES = new Set([
  'pal-missing',
  'timeout',
  'parse',
  'exit',
  'spawn',
  'invalid-input',
  'not-found',
  'fs',
  'no-log',
  'open-failed',
  'forbidden',
  'busy',
  'internal',
  'already-running',
  'not-running',
  'port-in-use',
  'harness-missing',
  'unknown-instance',
  'unknown-harness',
  'record-corrupt',
  'start-failed',
  'install-failed',
  'name-taken',
  'root-occupied',
  'not-startable',
  'core-unavailable',
  'protocol-mismatch',
]);

/**
 * 核心层的错误对象：{ code, message, hint?, output? }。
 * output 是一次失败命令的完整 stdout+stderr（受 MAX_OUTPUT_BYTES 约束），
 * 只在失败时出现；message 里不放整段输出，UI 的「完整输出」区读 output。
 */
class PalCliError extends Error {
  constructor(code, message, hint, output) {
    super(message);
    this.name = 'PalCliError';
    this.code = code;
    if (hint) this.hint = hint;
    if (output) this.output = output;
  }
}

function palError(code, message, hint) {
  return new PalCliError(code, message, hint);
}

/* ---------- 定位 PAL ---------- */

const WINDOWS_EXTS = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
  .split(';')
  .map((ext) => ext.trim().toLowerCase())
  .filter(Boolean);

/**
 * 在 PATH 里找一个可执行文件；Windows 按 PATHEXT 展开。不调用 shell，不猜。
 * 与 PAL 自己的 whichSync 同一套规则：绝对路径/带分隔符的按原样，否则逐目录拼。
 */
function whichSync(command) {
  const candidates = [];
  const hasSep = command.includes('/') || command.includes('\\');
  if (path.isAbsolute(command) || hasSep) {
    candidates.push(command);
  } else {
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      if (!dir) continue;
      candidates.push(path.join(dir, command));
    }
  }
  // 同名文件可能同时有 .cmd 垫片和无扩展名的 bash 壳；先认 PATHEXT 里的可执行形式
  const exts = process.platform === 'win32' && path.extname(command) === '' ? [...WINDOWS_EXTS, ''] : [''];
  for (const candidate of candidates) {
    for (const ext of exts) {
      const file = candidate + ext;
      try {
        const stat = statSync(file);
        if (!stat.isFile()) continue;
        if (process.platform !== 'win32' && (stat.mode & 0o111) === 0) continue;
        return file;
      } catch {
        /* 下一个 */
      }
    }
  }
  return undefined;
}

/** 解析 PAL 命令路径；找不到返回 undefined（不抛），给 dataHome 这类只读判断用。 */
function resolvePalPath() {
  const override = (process.env.PAL_BIN || '').trim();
  if (override) return whichSync(override);
  return whichSync('pal');
}

/** 定位 PAL；找不到抛 pal-missing（带装法 hint）。 */
function locatePal() {
  const override = (process.env.PAL_BIN || '').trim();
  const file = resolvePalPath();
  if (file) return file;
  if (override) {
    throw palError('pal-missing', `PAL_BIN 指向的命令不存在：${override}`, PAL_MISSING_HINT);
  }
  throw palError('pal-missing', '找不到 pal 命令（PAL_BIN 没设，PATH 里也没有）', PAL_MISSING_HINT);
}

/* ---------- 参数与调用方式 ---------- */

function requireName(value, what) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) {
    throw palError('invalid-input', `${what} 需要一个非空的实例名/id`, '实例名或 id 从 pal list 里取；不要传空串。');
  }
  return name;
}

/** 与 requireName 同样的校验，但用于目录/路径：错误文案说的是路径。 */
function requirePath(value, what) {
  const dir = typeof value === 'string' ? value.trim() : '';
  if (!dir) {
    throw palError('invalid-input', `${what} 需要一个非空路径`, '从目录选择框拿绝对路径；不要传空串。');
  }
  return dir;
}

function optionValue(opts, key, flag) {
  const value = opts && typeof opts[key] === 'string' ? opts[key].trim() : '';
  return value ? [flag, value] : [];
}

/** 安装落点：缺省 managed；不认识的落点直接失败，不退化成"随便装到哪"。 */
function installTarget(value) {
  if (value === undefined || value === null || value === '') return 'managed';
  const target = String(value).trim();
  if (!INSTALL_TARGETS.has(target)) {
    throw palError(
      'invalid-input',
      `不认识的安装落点：${target}`,
      '安装落点只有 managed（PAL 数据目录）/ attached（指定目录）/ project（项目目录）。',
    );
  }
  return target;
}

/**
 * 纯函数：把一次 CLI 调用拼成参数数组（qa 的单元测试直接断言这个）。
 * 不 spawn、不读环境；只做形状与必填校验。形状逐字对应 CONTRACT §5。
 */
function buildPalArgs(command, input = {}) {
  const opts = input && typeof input === 'object' ? input : {};
  const cmd = String(command || '');
  if (!PAL_COMMANDS.has(cmd)) {
    throw palError('invalid-input', `不认识的 PAL 命令：${cmd || '(空)'}`, `可用：${[...PAL_COMMANDS].join(' / ')}`);
  }
  switch (cmd) {
    case 'list':
      return ['list', '--json'];
    case 'start': {
      // 桌面端只发意图：`--on desktop` 说明「在桌面呈现」。用哪种界面 / 默认是哪条由 CLI 解析；
      // 用户在界面上明确选了一条时才带 --mode（界面 id）。桌面端不自己挑模式、不省略客户端类型。
      const name = requireName(opts.name, 'start');
      return [
        'start',
        name,
        '--on',
        'desktop',
        ...optionValue(opts, 'mode', '--mode'),
        ...optionValue(opts, 'profile', '--profile'),
        ...optionValue(opts, 'restart', '--restart'),
        ...optionValue(opts, 'dir', '--dir'),
      ];
    }
    case 'stop':
      return ['stop', requireName(opts.name, 'stop')];
    case 'restart':
      return ['restart', requireName(opts.name, 'restart')];
    case 'update':
      // §5：pal update --home <name>（home 目标一律走 --home，不带位置参数）
      return ['update', '--home', requireName(opts.name, 'update')];
    case 'remove':
      // §5：pal remove <name> --yes [--keep-data]
      return [
        'remove',
        requireName(opts.name, 'remove'),
        '--yes',
        ...(opts.keepData === true ? ['--keep-data'] : []),
      ];
    case 'adopt': {
      // §5：pal adopt <dir> --host <host> [--name <name>]
      const dir = requirePath(opts.dir, 'adopt 的目录');
      const host = requireName(opts.host, 'adopt 的 opts.host');
      return ['adopt', dir, '--host', host, ...optionValue(opts, 'name', '--name')];
    }
    case 'interfaces':
      // §4.3：pal interfaces <name> --on desktop --json（只看桌面端能呈现的界面，不启动）
      return ['interfaces', requireName(opts.name, 'interfaces'), '--on', 'desktop', '--json'];
    case 'hosts':
      // 宿主发现（只读）：CLI 是宿主表与探测的唯一来源，桌面端不再自己抄一份宿主表
      return ['hosts', '--json'];
    case 'install': {
      const source = requireName(opts.source, 'install');
      const host = requireName(opts.host, 'install');
      const target = installTarget(opts.target);
      // managed 不需要目录（PAL 数据目录下按名字建）；attached / project 必须给目录
      const dir = target === 'managed' ? '' : requirePath(opts.dir, `install（落点是 ${target}）的目录`);
      return [
        'install',
        source,
        '--host',
        host,
        ...optionValue(opts, 'name', '--name'),
        ...(target === 'attached' ? ['--home', dir] : []),
        ...(target === 'project' ? ['--project', dir] : []),
        ...optionValue(opts, 'root', '--root'),
        ...optionValue(opts, 'profile', '--profile'),
        ...optionValue(opts, 'index', '--index'),
      ];
    }
    case 'health':
      return ['health', requireName(opts.name, 'health'), '--json'];
    case 'show':
      return ['show', requireName(opts.name, 'show'), '--json'];
    case 'book': {
      // 桌面端必须显式 --project：不靠 PACKHUB_INSTANCE_ROOT / cwd 上溯猜安装根。
      const root = requirePath(opts.root, 'book 的安装根');
      return ['book', '--project', root, '--json'];
    }
    case 'bookConfirm': {
      // 只暴露「人工确认当前步」：advance（agent 证据推进）与 reset 不在桌面端接口里。
      const stage = requireName(opts.stage, 'bookConfirm 的步骤');
      const root = requirePath(opts.root, 'bookConfirm 的安装根');
      return [
        'book',
        'confirm',
        stage,
        '--project',
        root,
        ...optionValue(opts, 'note', '--note'),
        '--json',
      ];
    }
    case 'version':
      return ['--version'];
    default:
      throw palError('invalid-input', `不认识的 PAL 命令：${cmd}`);
  }
}

/** cmd.exe 垫片：带空格/符号的参数包起来，整条命令再包一层引号（/s 会剥掉外层）。 */
function cmdQuote(token) {
  if (!/[\s"&|<>^]/.test(token)) return token;
  return `"${token.replace(/"/g, '\\"')}"`;
}

/**
 * npm 生成的 .cmd 垫片里写着真实入口（`"%dp0%\node_modules\...\pal.mjs" %*`）。
 * 能抠出入口就走 node 直接跑：参数不经过 cmd，名字里带 & | % 也不会被 shell 解释，安全且更快。
 */
function shimEntry(file) {
  if (process.platform !== 'win32') return undefined;
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  const dir = path.dirname(file);
  const relatives = [];
  for (const pattern of [/"%~dp0\\([^"%]+?\.(?:mjs|js|cjs))"/i, /"%dp0%\\([^"%]+?\.(?:mjs|js|cjs))"/i]) {
    const match = text.match(pattern);
    if (match) relatives.push(match[1]);
  }
  const generic = text.match(/([^"\s]*node_modules[\\/][^"%\s]+?\.(?:mjs|js|cjs))/i);
  if (generic) relatives.push(generic[1]);
  for (const relative of relatives) {
    const entry = path.resolve(dir, relative.replace(/^[\\/]+/, ''));
    if (existsSync(entry)) return entry;
  }
  return undefined;
}

/** 通过 node 跑一个 JS 入口（Electron 主进程里用 ELECTRON_RUN_AS_NODE）。 */
function nodeInvocation(entry, args) {
  const env = { ...process.env };
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  return { file: process.execPath, args: [entry, ...args], env };
}

/** cmd 兜底路径只对普通字符安全：参数里有 shell 元字符就明确报错，不拼一条会被解释的命令。 */
const CMD_UNSAFE = /["&|<>^%!\r\n]/;

/**
 * 把一个命令路径翻译成实际 spawn 的 file/args：
 * - npm 的 .cmd/.bat 垫片：先抠出真实 JS 入口，用 node 直接跑（参数不经过 shell）；
 * - 其它 .cmd/.bat：过 cmd.exe（Node 22+ 不允许 shell:false 直接跑 .cmd），参数逐项包引号并走
 *   windowsVerbatimArguments；含 cmd 元字符时拒绝，避免命令注入；
 * - .ps1：过 PowerShell（-File，参数由 PowerShell 自己解析，不经过 cmd）；
 * - .js / .mjs / .cjs：用当前可执行文件的 node 模式跑；
 * - 其余（含 .exe）：直接跑。
 */
function invocationFor(file, args) {
  const ext = process.platform === 'win32' ? path.extname(file).toLowerCase() : '';
  if (ext === '.cmd' || ext === '.bat') {
    const entry = shimEntry(file);
    if (entry) return nodeInvocation(entry, args);
    const unsafe = [file, ...args].find((arg) => CMD_UNSAFE.test(arg));
    if (unsafe) {
      throw palError(
        'invalid-input',
        `参数里有 cmd 不安全的字符（${JSON.stringify(unsafe.slice(0, 80))}），不拼命令启动 ${path.basename(file)}`,
        '把 PAL 装成 .exe，或用 PAL_BIN 指向真实入口（pal.mjs / pal.cjs）；npm 垫片会走 node 直启，不会碰到这条。',
      );
    }
    const inner = [cmdQuote(file), ...args.map(cmdQuote)].join(' ');
    return {
      file: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${inner}"`],
      windowsVerbatimArguments: true,
    };
  }
  if (ext === '.ps1') {
    const ps = process.env.PAL_POWERSHELL || 'powershell.exe';
    return { file: ps, args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...args] };
  }
  if (ext === '.mjs' || ext === '.js' || ext === '.cjs') {
    return nodeInvocation(file, args);
  }
  return { file, args };
}

/* ---------- 跑进程 ---------- */

/**
 * 杀整棵进程树。Windows 用 taskkill /PID <pid> /T /F 并**等它跑完**再兜底 kill：
 * 不能先 kill 父进程，否则孙进程会被过继，taskkill /T 就找不到树了（实测会漏杀）。
 * 非 Windows 用进程组 kill，失败再 kill 单进程。返回 Promise，超时分支等它结束再报错。
 */
function killTree(pid) {
  if (!pid) return Promise.resolve();
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* 已经退出 */
      }
    }
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (killParent) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (killParent) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* 已经退出 */
        }
      }
      resolve();
    };
    let child;
    try {
      child = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch {
      finish(true);
      return;
    }
    const timer = setTimeout(() => finish(true), 3000);
    child.on('error', () => finish(true));
    child.on('close', () => finish(false));
  });
}

function appendCapped(current, chunk) {
  if (current.length >= MAX_OUTPUT_BYTES) return current;
  const text = String(chunk);
  return current.length + text.length > MAX_OUTPUT_BYTES
    ? current + text.slice(0, MAX_OUTPUT_BYTES - current.length) + '\n…（输出超过 4MB，已截断）'
    : current + text;
}

/**
 * 跑一个命令并收集输出，永不 reject（spawn 失败也放进 error）。
 * 超时会杀掉整棵进程树；调用方自己决定把结果翻译成什么错误。
 */
function spawnCapture(file, args, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let child;
    try {
      child = spawn(file, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(options.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        ...(options.env ? { env: options.env } : {}),
        ...(options.cwd ? { cwd: options.cwd } : {}),
      });
    } catch (err) {
      resolve({ code: null, signal: null, stdout, stderr, timedOut: false, error: err });
      return;
    }

    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      // 先杀整棵树再返回：CLI 超时不该再等 close。taskkill 最多等 500ms，避免超时响应被它拖长；
      // taskkill 在后台继续把树杀干净（不能先 kill 父进程，否则孙进程会被过继漏杀）。
      const killed = killTree(child.pid);
      const timeout = new Promise((resolve) => setTimeout(resolve, 500));
      Promise.race([killed, timeout]).then(() => {
        finish({ code: null, signal: 'SIGKILL', stdout, stderr, timedOut: true });
      });
    }, Math.max(1, timeoutMs));

    child.stdout?.on('data', (chunk) => {
      stdout = appendCapped(stdout, chunk);
    });
    child.stderr?.on('data', (chunk) => {
      stderr = appendCapped(stderr, chunk);
    });
    child.on('error', (err) => {
      if (timedOut) return;
      finish({ code: null, signal: null, stdout, stderr, timedOut: false, error: err });
    });
    child.on('close', (code, signal) => {
      if (timedOut) return;
      finish({ code, signal, stdout, stderr, timedOut: false });
    });
  });
}

function outputText(stdout, stderr) {
  return [String(stdout || '').trim(), String(stderr || '').trim()].filter(Boolean).join('\n');
}

/**
 * 失败时要交给 UI 的完整输出：stdout + stderr 合并，仍受 MAX_OUTPUT_BYTES 约束。
 * message 只带结论，完整输出挂在错误的 output 上——UI 的「完整输出」区读这个字段。
 */
function capturedOutput(result) {
  const text = outputText(result.stdout, result.stderr);
  if (!text) return '';
  return text.length > MAX_OUTPUT_BYTES
    ? `${text.slice(0, MAX_OUTPUT_BYTES)}\n…（输出超过 4MB，已截断）`
    : text;
}

function attachOutput(error, result) {
  const output = capturedOutput(result);
  if (output) error.output = output;
  return error;
}

const DEFAULT_FAILURE_HINT = '这是 PAL 自己的报错：先看 stderr；实例相关操作可以再用 pal health / pal logs 定位。';

/** fail() 的稳定格式：单独一行 `code: <id>`（CONTRACT §4.4）。 */
const STDERR_CODE_LINE = /^code:\s*([a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/;

/**
 * 从 stderr 里取出 `code: <id>`（契约 §4.4）。从末行往前找，只认单独一行的稳定格式；
 * 解析不到返回 undefined，调用方退回 exit。
 */
function parseStderrCode(stderr) {
  const lines = String(stderr || '').split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = lines[index].trim().match(STDERR_CODE_LINE);
    if (match) return match[1];
  }
  return undefined;
}

/**
 * 解析 fail() 的整段 stderr → { code?, message?, hint? }：
 * `x <结论>` 是给人看的那句（不含退出码），它下面缩进的行是修法，末行 `code: <id>` 是机器码。
 * 形状不符的部分不猜：缺什么就不带什么。
 */
function parseFailureStderr(stderr) {
  const lines = String(stderr || '').split(/\r?\n/);
  let message;
  let messageAt = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^\s*x\s+(\S.*?)\s*$/);
    if (match) {
      message = match[1];
      messageAt = index;
      break;
    }
  }
  let hint;
  if (messageAt >= 0) {
    const parts = [];
    for (let index = messageAt + 1; index < lines.length; index += 1) {
      const line = lines[index];
      if (!line.trim()) continue;
      if (/^\s*code:/.test(line)) break;
      if (!/^\s+/.test(line)) break; // 非缩进行 = 另一条独立输出，不当 hint
      parts.push(line.trim());
    }
    if (parts.length) hint = parts.join(' ');
  }
  const code = parseStderrCode(stderr);
  return {
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
    ...(hint ? { hint } : {}),
  };
}

/**
 * 非零退出 → PalCliError：先用 stderr 的 `code: <id>` 与 `x <结论>`，
 * 解析不到才退回 exit（消息里带退出码与输出片段，留作证据）。
 * message 里的输出只截 600 字做上下文；完整 stdout+stderr 挂在 error.output（UI 的「完整输出」）。
 */
function cliFailure(result, display) {
  const parsed = parseFailureStderr(result.stderr);
  const detail = parsed.message || outputText(result.stdout, result.stderr).slice(0, 600) || '没有输出';
  if (parsed.code) {
    return attachOutput(
      palError(parsed.code, `${display} 失败：${detail}`, parsed.hint || DEFAULT_FAILURE_HINT),
      result,
    );
  }
  const how =
    result.code === null || result.code === undefined
      ? `被信号终止（${result.signal || 'unknown'}）`
      : `退出码 ${result.code}${result.signal ? `，信号 ${result.signal}` : ''}`;
  return attachOutput(palError('exit', `${display} 失败（${how}）：${detail}`, DEFAULT_FAILURE_HINT), result);
}

/**
 * 把 Node 的 spawn 错误翻译成错误码：ENOENT 就是找不到 PAL。
 * 超时也保留已经收到的输出（超时的时候那半截输出通常正是线索）。
 */
function spawnFailure(result, display) {
  if (result.timedOut) {
    return attachOutput(
      palError('timeout', `${display} 超时，已杀进程树`, 'CLI 没在超时内返回；用 pal ps / pal logs 看现场，再重试。'),
      result,
    );
  }
  const err = result.error;
  if (err) {
    if (err.code === 'ENOENT') return attachOutput(palError('pal-missing', `找不到可执行文件：${display}`, PAL_MISSING_HINT), result);
    if (err.code === 'EINVAL' && process.platform === 'win32') {
      return attachOutput(
        palError('spawn', `${display} 无法直接启动（EINVAL）`, 'Windows 上 .cmd 垫片要过 cmd.exe；检查 PAL_BIN 指向的是 .exe 还是 .cmd。'),
        result,
      );
    }
    return attachOutput(palError('spawn', `启动 ${display} 失败：${err.message}`, PAL_MISSING_HINT), result);
  }
  return cliFailure(result, display);
}

/**
 * 跑一条 PAL 命令。带 --json 的命令返回 { data, stdout, stderr, args, exitCode }；否则返回原始输出。
 * 非零退出 -> 解析 stderr 的 code（§4.4）；超时 -> timeout；JSON 解析失败 -> parse。
 * options.allowNonZeroExit：`pal health` 有 fail 检查时退出码就是 1，stdout 仍是 JSON；
 * 这种命令只有 stdout 真能解析成 JSON 才算成功，否则按 stderr 的错误码失败。
 */
async function runPal(command, input = {}, options = {}) {
  const args = buildPalArgs(command, input);
  const file = locatePal();
  const display = `pal ${args.join(' ')}`;
  const invoke = invocationFor(file, args);
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : TIMEOUTS[command] ?? DEFAULT_TIMEOUT_MS;
  const result = await spawnCapture(invoke.file, invoke.args, {
    timeoutMs,
    ...(invoke.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    ...(invoke.env ? { env: invoke.env } : {}),
    ...(options.cwd ? { cwd: options.cwd } : {}),
  });
  if (result.timedOut || result.error) throw spawnFailure(result, display);

  const wantsJson = args.includes('--json');
  // 非 --json 命令的非零退出一律失败；--json 命令只有显式允许时（health）才往下走
  if (result.code !== 0 && (!wantsJson || !options.allowNonZeroExit)) {
    throw cliFailure(result, display);
  }
  if (!wantsJson) {
    return { stdout: result.stdout, stderr: result.stderr, args, exitCode: result.code };
  }
  const text = String(result.stdout || '').trim();
  try {
    return { data: JSON.parse(text), stdout: result.stdout, stderr: result.stderr, args, exitCode: result.code };
  } catch {
    if (result.code !== 0) throw cliFailure(result, display);
    throw palError(
      'parse',
      `pal ${command} --json 的输出不是 JSON：${text.slice(0, 200)}`,
      '把完整原始输出贴出来；stderr 里通常有真正的原因（不要拿 stderr 当成功结果）。',
    );
  }
}

/**
 * 归一化任意错误：保留我们自己的错误码，把 Node errno / SyntaxError / 超时翻成契约里的码。
 * 纯函数，qa 直接断言。
 */
function normalizeError(err, context = {}) {
  const ctx = context && typeof context === 'object' ? context : {};
  if (!err) return { code: 'internal', message: '未知错误' };
  if (typeof err === 'string') return withContext({ code: 'internal', message: err }, ctx);

  const rawCode = typeof err.code === 'string' ? err.code : typeof err.code === 'number' ? String(err.code) : '';
  let code;
  if (rawCode && ERROR_CODES.has(rawCode)) {
    code = rawCode;
  } else if (rawCode && /^E[A-Z]+$/.test(rawCode)) {
    code = rawCode === 'ENOENT' ? 'pal-missing' : rawCode === 'ETIMEDOUT' ? 'timeout' : 'spawn';
  } else if (err.name === 'TimeoutError' || rawCode === 'ETIMEDOUT') {
    code = 'timeout';
  } else if (err instanceof SyntaxError) {
    code = 'parse';
  } else if (rawCode && /^\d+$/.test(rawCode) && rawCode !== '0') {
    code = 'exit';
  } else if (rawCode && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(rawCode)) {
    // 后端 PalError 的稳定码形状（§4.4）：后端比前端先加码时不吞成 internal，原样透传
    code = rawCode;
  } else {
    code = 'internal';
  }

  let message;
  if (typeof err === 'string' && err) message = err;
  else if (typeof err.message === 'string' && err.message) message = err.message;
  else message = '未知错误';
  const out = { code, message };
  if (typeof err.hint === 'string' && err.hint) out.hint = err.hint;
  else if (code === 'pal-missing') out.hint = PAL_MISSING_HINT;
  // 完整输出去 UI 的「完整输出」区；截断策略在 capturedOutput 里统一做，这里只透传
  if (typeof err.output === 'string' && err.output) out.output = err.output;
  return withContext(out, ctx);
}

function withContext(error, ctx) {
  if (ctx.command && !error.hint) error.hint = `命令：pal ${ctx.command}`;
  return error;
}

/* ---------- 串行化 ---------- */

const queues = new Map();

/**
 * 同一个 key（实例名/id）的调用排队执行；前一个失败不影响后一个。
 * 只对会改状态的命令用；list 这类纯读不排队。
 */
function serialize(key, task) {
  const previous = queues.get(key) || Promise.resolve();
  const current = previous.then(task, task);
  const tail = current.then(
    () => {},
    () => {},
  );
  queues.set(key, tail);
  tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return current;
}

/* ---------- 高层调用（返回契约里的形状） ---------- */

function shapeList(data) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.instances) || !Array.isArray(data.broken)) {
    throw palError('parse', 'pal list --json 的形状不对：缺 instances / broken 数组', 'PAL 版本可能不匹配；先跑 pal --version 核对。');
  }
  return data;
}

async function list() {
  const { data } = await runPal('list', {}, { timeoutMs: TIMEOUTS.list });
  return shapeList(data);
}

async function start(name, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const target = requireName(name, 'start');
  const result = await serialize(`instance:${target}`, () =>
    runPal('start', { name: target, mode: opts.mode, profile: opts.profile, dir: opts.dir }, { timeoutMs: TIMEOUTS.start }),
  );
  return { ok: true, output: outputText(result.stdout, result.stderr) };
}

async function stop(name) {
  const target = requireName(name, 'stop');
  const result = await serialize(`instance:${target}`, () =>
    runPal('stop', { name: target }, { timeoutMs: TIMEOUTS.stop }),
  );
  return { ok: true, output: outputText(result.stdout, result.stderr) };
}

async function restart(name) {
  const target = requireName(name, 'restart');
  const result = await serialize(`instance:${target}`, () =>
    runPal('restart', { name: target }, { timeoutMs: TIMEOUTS.restart }),
  );
  return { ok: true, output: outputText(result.stdout, result.stderr) };
}

async function install(source, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const host = requireName(opts.host, 'install 的 opts.host');
  // 落点三选一（§5）：managed 默认；attached/project 的目录与 --root/--profile 由 buildPalArgs 拼
  const key = `install:${opts.name ? String(opts.name) : String(source || '')}`;
  const result = await serialize(key, () =>
    runPal(
      'install',
      {
        source,
        host,
        name: opts.name,
        target: opts.target,
        dir: opts.dir,
        root: opts.root,
        profile: opts.profile,
      },
      { timeoutMs: TIMEOUTS.install },
    ),
  );
  return { ok: true, output: outputText(result.stdout, result.stderr) };
}

/** 更新：`pal update --home <name>`（home 必须已停；运行中的下一步由 UI 提示先停止）。 */
async function update(name) {
  const target = requireName(name, 'update');
  const result = await serialize(`instance:${target}`, () =>
    runPal('update', { name: target }, { timeoutMs: TIMEOUTS.update }),
  );
  return { ok: true, output: outputText(result.stdout, result.stderr) };
}

/** 移除：`pal remove <name> --yes [--keep-data]`；确认在 UI 做，命令层不交互。 */
async function remove(name, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const target = requireName(name, 'remove');
  const result = await serialize(`instance:${target}`, () =>
    runPal('remove', { name: target, keepData: opts.keepData === true }, { timeoutMs: TIMEOUTS.remove }),
  );
  return { ok: true, output: outputText(result.stdout, result.stderr) };
}

/** 接管：把一个已有目录登记成 attached home（只写记录，不装包、不动文件）。 */
async function adopt(dir, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const host = requireName(opts.host, 'adopt 的 opts.host');
  const target = requirePath(dir, 'adopt 的目录');
  const result = await serialize(`adopt:${target}`, () =>
    runPal('adopt', { dir: target, host, name: opts.name }, { timeoutMs: TIMEOUTS.adopt }),
  );
  return { ok: true, output: outputText(result.stdout, result.stderr) };
}

/**
 * 桌面端认的 CLI JSON 协议版本。必须与 `packages/launcher/src/protocol.ts` 的 `PAL_PROTOCOL` 相等
 * （contract-static 单测会从源码抓常量比对，改一处两边一起改）。
 */
const EXPECTED_PROTOCOL = 1;

/**
 * 协议握手：带 protocol 的 CLI JSON 回答必须和桌面端同版本；不一致抛 `protocol-mismatch`，
 * 明确指向 `pnpm release:local`，不猜旧形状。`build` 是 CLI 的构建哈希（诊断用）。
 */
function assertProtocol(data, label) {
  if (!data || typeof data !== 'object' || data.protocol !== EXPECTED_PROTOCOL) {
    const got = data && typeof data === 'object' ? data.protocol : undefined;
    throw palError(
      'protocol-mismatch',
      `${label}：PAL CLI 协议版本不匹配（桌面端要 v${EXPECTED_PROTOCOL}，CLI 给 ${
        got === undefined ? '缺 protocol' : JSON.stringify(got)
      }）`,
      '在仓库里跑 pnpm release:local 后重开 PAL；核对两边身份：pal --version --json。',
    );
  }
  return data;
}

/**
 * `pal interfaces <name> --on desktop --json` 的形状（§4.3 / §3.3）：先握手 protocol，再校验形状。
 * CLI 已经回答了「桌面端能呈现哪些界面、默认是哪条」——这里只校验并透传，
 * 不在桌面端重新推导 surface/ownership 或默认值；形状不对就是协议不一致（parse）。
 */
function shapeInterfaces(data) {
  assertProtocol(data, 'pal interfaces');
  if (data.client !== 'desktop' || !Array.isArray(data.interfaces)) {
    throw palError(
      'parse',
      'pal interfaces --on desktop --json 的形状不对：需要 { client: "desktop", interfaces: [...] }',
      'PAL 与桌面端协议不一致：在仓库里跑 pnpm release:local 后重开 PAL。',
    );
  }
  const list = data.interfaces
    .filter((item) => item && typeof item.id === 'string')
    .map((item) => ({
      id: item.id,
      label: typeof item.label === 'string' ? item.label : item.id,
      surface: typeof item.surface === 'string' ? item.surface : '',
      ownership: typeof item.ownership === 'string' ? item.ownership : '',
      available: item.available !== false,
      ...(typeof item.reason === 'string' ? { reason: item.reason } : {}),
    }));
  return {
    protocol: data.protocol,
    build: typeof data.build === 'string' ? data.build : '',
    harness: typeof data.harness === 'string' ? data.harness : '',
    label: typeof data.label === 'string' ? data.label : '',
    client: 'desktop',
    default: typeof data.default === 'string' ? data.default : null,
    interfaces: list,
  };
}

/**
 * `pal hosts --json` 的形状：宿主表、CLI 探测与桌面入口探测都来自 CLI 的同一份事实。
 * 只保留界面会用到的字段；未知字段不往前带，坏形状报 parse。
 */
function shapeHosts(data) {
  assertProtocol(data, 'pal hosts');
  if (!Array.isArray(data.hosts)) {
    throw palError(
      'parse',
      'pal hosts --json 的形状不对：缺 hosts 数组',
      'PAL 版本可能不匹配；先跑 pal --version --json 核对。',
    );
  }
  const hosts = data.hosts
    .filter((host) => host && typeof host.id === 'string')
    .map((host) => ({
      id: host.id,
      label: typeof host.label === 'string' ? host.label : host.id,
      kind: host.kind === 'project' ? 'project' : 'host',
      available: host.available === true,
      ...(typeof host.homeDir === 'string' ? { homeDir: host.homeDir } : {}),
      ...(typeof host.homeEnv === 'string' ? { homeEnv: host.homeEnv } : {}),
      ...(typeof host.commandPath === 'string' ? { command: host.commandPath } : {}),
      ...(typeof host.version === 'string' ? { version: host.version } : {}),
      ...(typeof host.reason === 'string' ? { reason: host.reason } : {}),
      ...(typeof host.probeError === 'string' ? { probeError: host.probeError } : {}),
      ...(host.desktop && typeof host.desktop === 'object' ? { desktop: host.desktop } : {}),
    }));
  return {
    protocol: data.protocol,
    build: typeof data.build === 'string' ? data.build : '',
    ...(data.runtime && typeof data.runtime === 'object' ? { runtime: data.runtime } : {}),
    hosts,
  };
}

/** 宿主发现：`pal hosts --json`（单一来源；桌面端宿主页读它）。 */
async function hosts() {
  const { data } = await runPal('hosts', {}, { timeoutMs: TIMEOUTS.hosts });
  return shapeHosts(data);
}

/** 桌面端能呈现的界面表：纯读，和同一实例的启停排队，避免在启动过程里读到半张表。 */
async function interfaces(name) {
  const target = requireName(name, 'interfaces');
  const { data } = await serialize(`instance:${target}`, () =>
    runPal('interfaces', { name: target }, { timeoutMs: TIMEOUTS.interfaces }),
  );
  return shapeInterfaces(data);
}

/** 书视图（`pal book --json`）的形状：只认同名字段，坏形状报 parse（不把半截数据画进详情）。 */
function shapeBook(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw palError('parse', 'pal book --json 的输出形状不对：需要 BookView 对象', 'PAL 版本可能不匹配；先跑 pal --version 核对。');
  }
  if (!Array.isArray(data.stages) || !Array.isArray(data.done) || !Number.isFinite(data.total)) {
    throw palError(
      'parse',
      'pal book --json 的形状不对：缺 stages / done / total',
      'PAL 版本可能不匹配；先跑 pal --version 核对。',
    );
  }
  const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  const stages = data.stages.map((stage, index) => {
    if (!stage || typeof stage !== 'object' || typeof stage.id !== 'string' || !stage.id) {
      throw palError('parse', `pal book --json 的第 ${index + 1} 个步骤缺 id`, 'PAL 版本可能不匹配；先跑 pal --version 核对。');
    }
    if (stage.status !== 'done' && stage.status !== 'current' && stage.status !== 'todo') {
      throw palError('parse', `pal book --json 的步骤 ${stage.id} 状态不认识：${String(stage.status)}`, 'PAL 版本可能不匹配；先跑 pal --version 核对。');
    }
    const evidence = Array.isArray(stage.evidence)
      ? stage.evidence
          .filter((item) => item && typeof item === 'object' && typeof item.path === 'string' && item.path)
          .map((item) => ({
            path: item.path,
            ...(Number.isFinite(item.minBytes) ? { minBytes: item.minBytes } : {}),
            ...(Array.isArray(item.contains)
              ? { contains: item.contains.filter((part) => typeof part === 'string' && part) }
              : {}),
          }))
      : undefined;
    const out = {
      id: stage.id,
      title: typeof stage.title === 'string' && stage.title ? stage.title : stage.id,
      status: stage.status,
    };
    for (const key of ['purpose', 'next', 'track', 'criterion']) {
      if (text(stage[key])) out[key] = text(stage[key]);
    }
    if (stage.key === true) out.key = true;
    for (const key of ['requires', 'resources', 'blockedBy', 'leadsTo']) {
      if (stage[key] === undefined) continue;
      if (!Array.isArray(stage[key]) || stage[key].some((id) => !text(id))) {
        throw palError('parse', `任务 ${stage.id} 的 ${key} 格式错误`);
      }
      out[key] = stage[key].map(text);
    }
    if (evidence && evidence.length) out.evidence = evidence;
    if (stage.status === 'done' && (stage.by === 'evidence' || stage.by === 'confirm')) out.by = stage.by;
    return out;
  });
  const view = {
    apiVersion: typeof data.apiVersion === 'string' ? data.apiVersion : '',
    done: data.done.filter((id) => typeof id === 'string'),
    total: Math.max(0, data.total),
    complete: data.complete === true,
    stages,
  };
  for (const key of ['available', 'goals']) {
    if (Array.isArray(data[key])) view[key] = data[key].filter((id) => typeof id === 'string');
  }
  const book = text(data.book);
  if (book) view.book = book;
  const title = text(data.title);
  if (title) view.title = title;
  const about = text(data.about);
  if (about) view.about = about;
  const current = text(data.current);
  if (current) view.current = current;
  const html = text(data.html);
  if (html) view.html = html;
  return view;
}

/**
 * `pal book --project <root> --json`：读这个安装根下任务书的进度视图。
 * 没有任务书时 CLI 以 not-found（「这个目录里没有任务书」）失败，由主进程翻成 exists:false。
 * 与同一安装根的确认写动作排队，避免确认进行中读到旧进度。
 */
async function book(root) {
  const project = requirePath(root, 'book 的安装根');
  const { data } = await serialize(`book:${project}`, () =>
    runPal('book', { root: project }, { timeoutMs: TIMEOUTS.book }),
  );
  return shapeBook(data);
}

/** 人工确认当前步：`pal book confirm <stage> --project <root> [--note] --json`；返回确认后的视图。 */
async function bookConfirm(root, stage, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const project = requirePath(root, 'bookConfirm 的安装根');
  const step = requireName(stage, 'bookConfirm 的步骤');
  const { data } = await serialize(`book:${project}`, () =>
    runPal(
      'bookConfirm',
      { root: project, stage: step, note: opts.note },
      { timeoutMs: TIMEOUTS.bookConfirm },
    ),
  );
  return shapeBook(data);
}

/**
 * `pal health <name> --json` 的真实输出是一组实例报告（数组），§4.2 要的是单个对象：
 * 按 id/name 匹配目标取那一条；只查了一个实例时即使名字写法不同也认它（报告就是它）；
 * 空数组 → parse（没东西可显示）；多条又匹配不到 → not-found（不能把别人的体检安到这个实例上）。
 */
function shapeHealth(data, target) {
  if (Array.isArray(data)) {
    if (data.length === 0) {
      throw palError(
        'parse',
        'pal health --json 没有返回任何实例报告',
        'PAL 版本可能不匹配；先跑 pal list 核对实例还在不在。',
      );
    }
    const key = String(target || '').trim();
    const same = (value) => typeof value === 'string' && value.trim() === key;
    const sameLoose = (value) => typeof value === 'string' && value.trim().toLowerCase() === key.toLowerCase();
    const hit =
      data.find((report) => report && (same(report.id) || same(report.name))) ||
      data.find((report) => report && (sameLoose(report.id) || sameLoose(report.name)));
    if (hit) return hit;
    if (data.length === 1) return data[0];
    throw palError(
      'not-found',
      `pal health --json 里没有 ${key} 的报告（返回了 ${data.length} 条）`,
      '刷新列表再试；实例可能已改名或被移除。',
    );
  }
  if (!data || typeof data !== 'object') {
    throw palError(
      'parse',
      'pal health --json 的输出形状不对：既不是对象也不是数组',
      '把完整原始输出贴出来；PAL 版本可能不匹配。',
    );
  }
  return data;
}

/**
 * health 故意不抛：实例体检失败是常态（没起、宿主缺），UI 要显示原因而不是整页报错。
 * 有 fail 检查时 CLI 退出码是 1（§4.2）：允许非零退出，只要 stdout 还是 JSON 就照常返回 checks。
 * 返回单个报告对象（数组形状在这里收敛，§4.2）。
 */
async function health(name) {
  const target = requireName(name, 'health');
  const { data } = await runPal(
    'health',
    { name: target },
    { timeoutMs: TIMEOUTS.health, allowNonZeroExit: true },
  );
  return shapeHealth(data, target);
}

let versionCache;

/** PAL 版本：`pal --version` 的第一行；失败返回 undefined。 */
async function version() {
  if (versionCache !== undefined) return versionCache;
  try {
    const result = await runPal('version', {}, { timeoutMs: TIMEOUTS.version });
    const line = String(result.stdout || '')
      .split(/\r?\n/)
      .map((item) => item.trim())
      .find(Boolean);
    versionCache = line ? line.replace(/^v/i, '').slice(0, 80) : undefined;
  } catch {
    versionCache = undefined;
  }
  return versionCache;
}

module.exports = {
  TIMEOUTS,
  EXPECTED_PROTOCOL,
  assertProtocol,
  PAL_MISSING_HINT,
  PalCliError,
  palError,
  buildPalArgs,
  normalizeError,
  parseStderrCode,
  parseFailureStderr,
  whichSync,
  resolvePalPath,
  locatePal,
  shimEntry,
  invocationFor,
  spawnCapture,
  killTree,
  runPal,
  serialize,
  list,
  start,
  stop,
  restart,
  install,
  update,
  remove,
  adopt,
  interfaces,
  shapeInterfaces,
  hosts,
  shapeHosts,
  shapeBook,
  book,
  bookConfirm,
  health,
  version,
};

