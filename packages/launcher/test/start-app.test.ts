import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findLaunchMode, requireHarness, type LaunchMode } from '@packhub/kernel';
import { createInstance, requireInstance, writeInstance, type InstanceRecord } from '../src/index.ts';
import { isPalError, type PalError } from '../src/errors.ts';
import { isPidAlive, killTree } from '../src/process.ts';
import { psReport } from '../src/ps.ts';
import { checkInstance } from '../src/health.ts';
import { refreshStatuses, statusView, stopInstance, type SpawnFn } from '../src/start.ts';
import { startAppInstance } from '../src/startApp.ts';
import { resolveApp, resolveAppBin } from '../src/apps.ts';
import { readEvents } from '../src/logs.ts';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const BIN = join(ROOT, 'packages/launcher/src/bin.ts');
const FIXTURE = join(ROOT, 'test/fixtures/packs/doc-review');
/** doc-review 在 dsh 上的默认 home 名（与 dsh-profile.test.ts 同一份）。 */
const NAME = 'dsh-lvlc233-doc-review';
const OPENCODE_NAME = 'opencode-lvlc233-doc-review';
/** app 可执行文件名（dsh 的候选路径按它拼）。 */
const DSH_APP_NAME = 'DeepSeek Harness.exe';
const DSH_APP_ENV = 'PAL_DSH_APP_BIN';

let tmp: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'pal-app-'));
  process.env.PACKHUB_INSTANCES = join(tmp, 'instances');
  process.env.PACKHUB_HOME = join(tmp, 'home');
});

afterEach(() => {
  delete process.env.PACKHUB_INSTANCES;
  delete process.env.PACKHUB_HOME;
  delete process.env.PAL_DSH_APP_BIN;
  rmSync(tmp, { recursive: true, force: true });
});

/** 一份 attached dsh home：建好这些 profile 的 patch 文件（attached 安装要求它们已存在）。 */
function dshHome(base: string, profiles: string[]): string {
  const home = join(base, '.dsh');
  for (const name of profiles) {
    const dir = join(home, 'profiles', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'cordis.patch.yml'), '', 'utf8');
  }
  return home;
}

async function attachedDsh(name: string): Promise<InstanceRecord> {
  const home = dshHome(join(tmp, name), ['web', 'desktop']);
  return createInstance({ name, harness: 'dsh', packDir: FIXTURE, attachedHome: home });
}

/** 宿主的 app 模式（dsh 有 web / app 两条）。 */
function appMode(harness: string): LaunchMode {
  const mode = findLaunchMode(requireHarness(harness), 'app');
  expect(mode?.kind, `${harness} 应有 app 模式`).toBe('app');
  return mode!;
}

/** 临时改写 process.env 跑一段：候选路径从环境变量推导，测试不污染真实环境。 */
function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(env)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

interface Seen {
  file?: string;
  args?: string[];
  options?: Record<string, unknown>;
}

/** 假 app：只记下 spawn 参数，返回一个固定 pid。 */
function fakeSpawn(seen: Seen, pid: number | undefined = 4545): SpawnFn {
  return (file, args, options) => {
    seen.file = file;
    seen.args = args;
    seen.options = options as Record<string, unknown>;
    return { ...(pid === undefined ? {} : { pid }), unref: () => {}, once: () => {} };
  };
}

function codeOf(err: unknown): PalError | undefined {
  return isPalError(err) ? err : undefined;
}

describe('app 可执行文件解析（通用 · 身份声明 → 平台库存）', () => {
  const dshAt = (root: string): string => join(root, 'DeepSeek Harness', DSH_APP_NAME);
  const WIN_APP_ROOT = 'C:\\Program Files\\WindowsApps';

  it('模式声明的环境变量优先：装了身份来源也不用它，来源标成环境变量', () => {
    const local = join(tmp, 'local');
    const explicit = join(tmp, 'custom', 'custom.exe');
    const found = resolveApp(appMode('dsh').app!, {
      env: { [DSH_APP_ENV]: explicit, LOCALAPPDATA: local, ProgramFiles: join(tmp, 'pf') },
      platform: 'win32',
      exists: (file) => file === explicit || file === join(local, 'Programs', 'DeepSeek Harness', DSH_APP_NAME),
      label: '桌面窗口',
    });
    expect(found).toEqual({ path: explicit, source: `环境变量 ${DSH_APP_ENV}` });
  });

  it('没有变量时按声明的身份来源顺序找：Programs → ProgramFiles → ProgramFiles(x86) → LOCALAPPDATA，并带来源', () => {
    const env = {
      LOCALAPPDATA: join(tmp, 'local'),
      ProgramFiles: join(tmp, 'pf'),
      'ProgramFiles(x86)': join(tmp, 'pf86'),
    };
    const wanted = dshAt(join(tmp, 'pf'));
    const found = resolveApp(appMode('dsh').app!, {
      env,
      platform: 'win32',
      exists: (file) => file === wanted,
      label: '桌面窗口',
    });
    expect(found.path).toBe(wanted);
    expect(found.source).toContain('常见安装位置（%ProgramFiles%\\DeepSeek Harness）');
  });

  it('身份来源都找不到：退 2 的 invalid-input，文案提示设置覆盖变量', () => {
    let caught: unknown;
    try {
      withEnv({ LOCALAPPDATA: join(tmp, 'local'), ProgramFiles: join(tmp, 'pf'), 'ProgramFiles(x86)': undefined }, () =>
        resolveAppBin(appMode('dsh').app!, {
          env: { LOCALAPPDATA: join(tmp, 'local'), ProgramFiles: join(tmp, 'pf') },
          platform: 'win32',
          exists: () => false,
          label: '桌面窗口',
        }),
      );
    } catch (err) {
      caught = err;
    }
    const pal = codeOf(caught);
    expect(pal?.code).toBe('invalid-input');
    expect(pal?.message).toContain('找不到桌面窗口的可执行文件');
    expect(pal?.hint).toContain(DSH_APP_ENV);
  });

  it('变量指向不存在的文件：不静默回退自动探测，直接报错', () => {
    const missing = join(tmp, 'nope', DSH_APP_NAME);
    let caught: unknown;
    try {
      resolveAppBin(appMode('dsh').app!, {
        env: { [DSH_APP_ENV]: missing, LOCALAPPDATA: join(tmp, 'local') },
        platform: 'win32',
        exists: () => false,
        label: '桌面窗口',
      });
    } catch (err) {
      caught = err;
    }
    const pal = codeOf(caught);
    expect(pal?.code).toBe('invalid-input');
    expect(pal?.message).toContain(missing);
  });

  it('codex 的 app：按包身份 OpenAI.Codex 执行别名解析并带来源；改名别名也认；找不到提示 PAL_CODEX_APP_BIN', () => {
    const app = appMode('codex').app!;
    expect(app.env).toBe('PAL_CODEX_APP_BIN');
    const local = join(tmp, 'local');
    const aliasDir = join(local, 'Microsoft', 'WindowsApps');
    const alias = join(aliasDir, 'chatgpt-desktop.exe');
    const renamed = join(aliasDir, 'future-alias.exe');
    const env = { LOCALAPPDATA: local };
    const readDir = () => ['chatgpt-desktop.exe', 'future-alias.exe', 'codex-chrome-native-host.exe', 'readme.txt'];
    const readLink = (file: string) => {
      if (file.endsWith('chatgpt-desktop.exe') || file.endsWith('future-alias.exe')) {
        return `${WIN_APP_ROOT}\\OpenAI.Codex_26.1215.2850.0_x64__2p2nqsd0c76g0\\app\\ChatGPT.exe`;
      }
      if (file.endsWith('codex-chrome-native-host.exe')) {
        return `${WIN_APP_ROOT}\\OpenAI.Codex_26.1215.2850.0_x64__2p2nqsd0c76g0\\app\\resources\\codex-chrome-native-host.exe`;
      }
      return undefined;
    };

    const found = resolveApp(app, { env, platform: 'win32', readDir, readLink, exists: (f) => f === alias, label: '桌面 app' });
    expect(found.path).toBe(alias);
    expect(found.source).toContain('WindowsApps 执行别名 chatgpt-desktop.exe（包 OpenAI.Codex）');

    // 上游改执行别名名：不依赖别名名字，按读到的链接目标命中同一个包身份
    const onlyRenamed = resolveApp(app, {
      env,
      platform: 'win32',
      readDir,
      readLink,
      exists: (f) => f === renamed || f === alias,
      label: '桌面 app',
    });
    expect(onlyRenamed.source).toContain('WindowsApps 执行别名 chatgpt-desktop.exe');

    // 非 Windows 不按库存找
    let linuxErr: unknown;
    try {
      resolveApp(app, { env, platform: 'linux', exists: () => true, label: '桌面 app' });
    } catch (err) {
      linuxErr = err;
    }
    expect(codeOf(linuxErr)?.code).toBe('invalid-input');

    let caught: unknown;
    try {
      resolveApp(app, {
        env,
        platform: 'win32',
        readDir,
        readLink,
        exists: () => false,
        label: '桌面 app',
      });
    } catch (err) {
      caught = err;
    }
    expect(codeOf(caught)?.hint).toContain('PAL_CODEX_APP_BIN');
    expect(codeOf(caught)?.hint).toContain('常见安装位置');
    expect((codeOf(caught)?.details?.candidates as { path: string; source: string }[])?.map((c) => c.path)).toContain(alias);
  });
});

describe('生命周期归属：delegated（窗口 / app 界面）不按启动 pid 判存活', () => {
  it('pid 已死仍保持 running，不标 stale / broken；ps 不 stale；health 的 process 判 ok', async () => {
    const rec = await attachedDsh('delegated-dead-pid');
    const deadPid = 999999;
    writeInstance({
      ...requireInstance(rec.id),
      status: 'running',
      pid: deadPid,
      spawnPid: deadPid,
      launchMode: 'app',
      startedAt: new Date().toISOString(),
    });
    const cur = requireInstance(rec.id);

    // 纯函数状态视图：delegated 不拿 pid 论死活，也不派生 stale
    const view = statusView([cur], () => false)[0]!;
    expect(view.status).toBe('running');
    expect(view.stale).toBeUndefined();

    // refresh（写盘路径）同样不把它改成 broken
    const refreshed = refreshStatuses(() => false).find((item) => item.id === rec.id)!;
    expect(refreshed.status).toBe('running');
    expect(refreshed.pid).toBe(deadPid);

    // ps 账本：不标 stale
    const report = psReport({ isAlive: () => false });
    const row = report.instances.find((item) => item.id === rec.id)!;
    expect(row).toMatchObject({ status: 'running', stale: false });

    // health：process 不因启动 pid 已死判 fail
    const health = await checkInstance(rec.id);
    const processCheck = health.checks.find((check) => check.name === 'process')!;
    expect(processCheck.status).toBe('ok');
    expect(processCheck.detail).toContain('应用自己管理');
    expect(health.ok).toBe(true);
  });

  it('同一套 pid 判死规则对 managed 界面（server）仍然生效，不是一刀切', async () => {
    const rec = await attachedDsh('managed-dead-pid');
    const deadPid = 999998;
    writeInstance({
      ...requireInstance(rec.id),
      status: 'running',
      pid: deadPid,
      spawnPid: deadPid,
      launchMode: 'web',
      startedAt: new Date().toISOString(),
    });
    const cur = requireInstance(rec.id);
    const view = statusView([cur], () => false)[0]!;
    expect(view.status).toBe('broken');
    expect(view.stale).toBe(true);
  });
});

describe('app 模式的可用性与启动', () => {
  it('managed dsh 也能起 app：DSH_HOME 指到实例 home，父进程的 DSH_* 会话事实被清掉', async () => {
    const rec = await createInstance({ name: 'app-managed', harness: 'dsh', packDir: FIXTURE });
    const app = join(tmp, 'bin', DSH_APP_NAME);
    const seen: Seen = {};
    const started = startAppInstance(rec.id, {
      appBin: app,
      spawn: fakeSpawn(seen, 4646),
      isAlive: () => false,
      // 模拟「PAL 自己就在 dsh 的 web 会话里跑」：这一组描述的是父进程的 home / profile，不能带进窗口
      spawnEnv: {
        DSH_PROFILE: 'web',
        DSH_PROFILE_DIR: join(tmp, 'parent', 'profiles', 'web'),
        DSH_SESSION_ID: 'session-parent',
        DSH_WEB_URL: 'http://127.0.0.1:1',
        DSH_SHELL: '1',
        KEEP_ME: 'ok',
      },
    });

    expect(seen.file).toBe(app);
    // 每个实例一份独立的 Electron userData：DSH 是单实例锁，不分开就没法多开窗口
    expect(seen.args).toEqual([`--user-data-dir=${join(rec.root, '.packhub', 'app-data')}`]);
    const env = seen.options!.env as NodeJS.ProcessEnv;
    expect(env.DSH_HOME).toBe(rec.home);
    for (const name of ['DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_SESSION_ID', 'DSH_WEB_URL', 'DSH_SHELL']) {
      expect(env[name], `${name} 不该传给窗口`).toBeUndefined();
    }
    expect(env.KEEP_ME).toBe('ok');
    expect(started.status).toBe('running');
    expect(started.pid).toBe(4646);
    expect(started.launchMode).toBe('app');
    expect(requireInstance(rec.id).launchMode).toBe('app');
  });

  it('成功启动：pid=spawnPid、status/startedAt/launchMode 落盘，没有 port/url/listenPid', async () => {
    const rec = await attachedDsh('app-run');
    const app = join(tmp, 'bin', DSH_APP_NAME);
    const seen: Seen = {};
    const before = Date.now();

    const started = startAppInstance(rec.id, {
      appBin: app,
      spawn: fakeSpawn(seen, 4545),
      isAlive: () => false,
      // 模拟从带污染的父进程启动：这两个必须被清掉，否则桌面 Electron app 会秒退。
      spawnEnv: { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--require=bad.cjs', KEEP_ME: 'ok' },
    });

    // 直起可执行文件，带实例自己的 --user-data-dir；cwd 是实例根，home 环境变量指到记录里的 home
    expect(seen.file).toBe(app);
    expect(seen.args).toEqual([`--user-data-dir=${join(rec.root, '.packhub', 'app-data')}`]);
    const options = seen.options!;
    expect(options.cwd).toBe(rec.root);
    expect(options.detached).toBe(true);
    expect(options.stdio).toBe('ignore');
    expect((options.env as NodeJS.ProcessEnv).DSH_HOME).toBe(rec.home);
    // PAL 自己的 Electron/Node 环境变量不能传给桌面 app（会让 Electron app 当 Node 跑、秒退）。
    expect((options.env as NodeJS.ProcessEnv).ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect((options.env as NodeJS.ProcessEnv).NODE_OPTIONS).toBeUndefined();
    expect((options.env as NodeJS.ProcessEnv).KEEP_ME).toBe('ok');

    expect(started.status).toBe('running');
    expect(started.pid).toBe(4545);
    expect(started.spawnPid).toBe(4545);
    expect(started.listenPid).toBeUndefined();
    expect(started.port).toBeUndefined();
    expect(started.url).toBeUndefined();
    expect(started.launchMode).toBe('app');
    expect(Date.parse(started.startedAt!)).toBeGreaterThanOrEqual(before);

    const persisted = requireInstance(rec.id);
    expect(persisted.pid).toBe(4545);
    expect(persisted.spawnPid).toBe(4545);
    expect(persisted.port).toBeUndefined();
    expect(persisted.url).toBeUndefined();
    expect(readEvents(rec.root, 20).some((event) => event.event === 'app-start' && event.pid === 4545)).toBe(true);
  });

  it('已经在运行：already-running，不再 spawn', async () => {
    const rec = await attachedDsh('app-twice');
    writeInstance({ ...requireInstance(rec.id), status: 'running', pid: process.pid, spawnPid: process.pid });
    let spawned = false;

    let caught: unknown;
    try {
      startAppInstance(rec.id, {
        appBin: join(tmp, 'bin', DSH_APP_NAME),
        isAlive: () => true,
        spawn: (file, args, options) => {
          spawned = true;
          return fakeSpawn({}, 1111)(file, args, options);
        },
      });
    } catch (err) {
      caught = err;
    }

    expect(codeOf(caught)?.code).toBe('already-running');
    expect(spawned).toBe(false);
  });

  it('上一轮 pid 已死：先标 broken、收回运行态，再起新的 app', async () => {
    const rec = await attachedDsh('app-stale');
    writeInstance({ ...requireInstance(rec.id), status: 'running', pid: 987654, port: 51234, url: 'http://127.0.0.1:51234/' });

    const started = startAppInstance(rec.id, {
      appBin: join(tmp, 'bin', DSH_APP_NAME),
      spawn: fakeSpawn({}, 4546),
      isAlive: () => false,
    });

    expect(started.pid).toBe(4546);
    expect(started.port).toBeUndefined();
    expect(started.url).toBeUndefined();
    expect(readEvents(rec.root, 20).some((event) => event.event === 'stale-pid' && event.pid === 987654)).toBe(true);
  });

  it('传非 app 模式给 startAppInstance：退 2，不 spawn', async () => {
    const rec = await attachedDsh('app-wrong-mode');
    const web = findLaunchMode(requireHarness('dsh'), 'web')!;
    let caught: unknown;
    try {
      startAppInstance(rec.id, { mode: web, appBin: join(tmp, 'bin', DSH_APP_NAME), isAlive: () => false });
    } catch (err) {
      caught = err;
    }
    expect(codeOf(caught)?.code).toBe('invalid-input');
    expect(codeOf(caught)?.message).toContain('不是 app 模式');
  });

  it('stop 对 app 记录用 spawnPid 杀（没有端口也能杀），停完 pid 清空', async () => {
    const rec = await attachedDsh('app-stop');
    let alive = true;
    startAppInstance(rec.id, {
      appBin: join(tmp, 'bin', DSH_APP_NAME),
      spawn: fakeSpawn({}, 4711),
      isAlive: () => false,
    });

    const killed: number[] = [];
    const stopped = await stopInstance(rec.id, {
      kill: (pid) => {
        killed.push(pid);
        alive = false;
      },
      isAlive: (pid) => pid === 4711 && alive,
    });

    expect(killed).toEqual([4711]);
    expect(stopped.status).toBe('stopped');
    expect(stopped.pid).toBeUndefined();
    expect(stopped.spawnPid).toBeUndefined();
  });

  it('ps 对 app 记录：显示 pid，port/url 为空', async () => {
    const rec = await attachedDsh('app-ps');
    startAppInstance(rec.id, {
      appBin: join(tmp, 'bin', DSH_APP_NAME),
      spawn: fakeSpawn({}, process.pid),
      isAlive: () => false,
    });

    const row = psReport({ isAlive: () => true, now: Date.now() }).instances.find((item) => item.id === rec.id);
    expect(row).toMatchObject({ pid: process.pid, port: null, url: null, stale: false, status: 'running' });
  });

  it('health 对 app 记录：进程在就 ok，没有端口就不做端口检查', async () => {
    const rec = await attachedDsh('app-health');
    startAppInstance(rec.id, {
      appBin: join(tmp, 'bin', DSH_APP_NAME),
      spawn: fakeSpawn({}, process.pid),
      isAlive: () => false,
    });

    const report = await checkInstance(rec.id);
    expect(report.ok).toBe(true);
    expect(report.checks.find((check) => check.name === 'process')?.status).toBe('ok');
    expect(report.checks.some((check) => check.name === 'port')).toBe(false);
  });
});

describe('pal start --mode app（CLI）', () => {
  const CLEANUP: number[] = [];
  const DIRS: string[] = [];

  afterAll(() => {
    for (const pid of CLEANUP) {
      try {
        if (isPidAlive(pid)) killTree(pid);
      } catch {
        /* 已经退出 */
      }
    }
    for (const dir of DIRS) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* 还在被占用就留给系统 */
      }
    }
  });

  function tmpDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    DIRS.push(dir);
    return dir;
  }

  function palIn(home: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}): { status: number | null; out: string } {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.PACKHUB_INDEX;
    delete env.PAL_DSH_APP_BIN;
    const res = spawnSync(process.execPath, ['--experimental-strip-types', BIN, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 120_000,
      env: {
        ...env,
        PACKHUB_HOME: home,
        PACKHUB_INSTANCES: join(home, 'instances'),
        ...extraEnv,
      },
    });
    return { status: res.status, out: `${res.stdout ?? ''}${res.stderr ?? ''}` };
  }

  function packCopy(base: string): string {
    const pack = join(base, 'pack');
    cpSync(FIXTURE, pack, { recursive: true });
    return pack;
  }

  function showJson(home: string, name: string): InstanceRecord {
    const res = palIn(home, ['show', name]);
    expect(res.status, res.out).toBe(0);
    return jsonOut<InstanceRecord>(res.out);
  }

  /** 从命令输出里取 JSON：stderr 的 node 警告会跟 stdout 混在一起，只截第一对括号到最后一对。 */
  function jsonOut<T>(text: string): T {
    const starts = [text.indexOf('{'), text.indexOf('[')].filter((index) => index >= 0);
    const start = Math.min(...starts);
    const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
    return JSON.parse(text.slice(start, end + 1)) as T;
  }

  /** 假 app：Windows 用 .cmd（sleep 住），其它平台用 .sh。返回可执行文件路径。 */
  function fakeApp(dir: string): string {
    mkdirSync(dir, { recursive: true });
    if (process.platform === 'win32') {
      const file = join(dir, 'DeepSeek Harness.cmd');
      writeFileSync(file, ['@echo off', 'ping -n 60 127.0.0.1 >nul', ''].join('\r\n'), 'utf8');
      return file;
    }
    const file = join(dir, 'deepseek-harness.sh');
    writeFileSync(file, ['#!/bin/sh', 'sleep 60', ''].join('\n'), 'utf8');
    chmodSync(file, 0o755);
    return file;
  }

  it(
    'attached dsh：启动窗口并记 pid，ps/health 正常，stop 收掉；再启动报 already-running',
    () => {
      const palHome = tmpDir('pal-app-cli-');
      const base = tmpDir('pal-app-cli-base-');
      const home = dshHome(base, ['web', 'desktop']);
      const app = fakeApp(join(base, 'app'));
      const installed = palIn(palHome, ['install', packCopy(base), '--host', 'dsh', '--home', home]);
      expect(installed.status, installed.out).toBe(0);

      const started = palIn(palHome, ['start', NAME, '--mode', 'app'], { PAL_DSH_APP_BIN: app });
      try {
        expect(started.status, started.out).toBe(0);
        expect(started.out).toContain('app running');
        expect(started.out).toContain('窗口已启动');
        expect(started.out).not.toContain('http://');

        const record = showJson(palHome, NAME);
        expect(record.status).toBe('running');
        expect(typeof record.pid).toBe('number');
        expect(record.spawnPid).toBe(record.pid);
        expect(record.port).toBeUndefined();
        expect(record.url).toBeUndefined();
        expect(record.launchMode).toBe('app');
        const pid = record.pid!;
        CLEANUP.push(pid);
        expect(isPidAlive(pid)).toBe(true);

        // ps：pid 在，port/url 为空
        const ps = jsonOut<{ instances: { id: string; pid: number | null; port: number | null; url: string | null }[] }>(
          palIn(palHome, ['ps', '--json']).out,
        );
        const row = ps.instances.find((item) => item.id === record.id)!;
        expect(row).toMatchObject({ pid, port: null, url: null });

        // health：进程在 → ok，没有端口检查
        const health = jsonOut<{ ok: boolean; checks: { name: string; status: string }[] }[]>(
          palIn(palHome, ['health', NAME, '--json']).out,
        );
        expect(health[0]?.ok).toBe(true);
        expect(health[0]?.checks.some((check) => check.name === 'port')).toBe(false);

        // 已在运行：现有 already-running 逻辑，不再起第二个
        const again = palIn(palHome, ['start', NAME, '--mode', 'app'], { PAL_DSH_APP_BIN: app });
        expect(again.status, again.out).toBe(1);
        expect(again.out).toContain('已在运行');

        const stopped = palIn(palHome, ['stop', NAME]);
        expect(stopped.status, stopped.out).toBe(0);
        const after = showJson(palHome, NAME);
        expect(after.status).toBe('stopped');
        expect(after.pid).toBeUndefined();
        expect(isPidAlive(pid)).toBe(false);
      } finally {
        palIn(palHome, ['stop', NAME]);
      }
    },
    120_000,
  );

  it(
    'managed dsh：也能起窗口（DSH_HOME 指到实例 home），pid 落盘后可 stop',
    () => {
      const palHome = tmpDir('pal-app-cli-managed-');
      const base = tmpDir('pal-app-cli-managed-base-');
      expect(palIn(palHome, ['install', packCopy(base), '--host', 'dsh']).status).toBe(0);
      const app = fakeApp(join(base, 'app'));

      const started = palIn(palHome, ['start', NAME, '--mode', 'app'], { PAL_DSH_APP_BIN: app });
      try {
        expect(started.status, started.out).toBe(0);
        expect(started.out).toContain('app running');
        expect(started.out).not.toContain('http://');
        const record = showJson(palHome, NAME);
        expect(record.status).toBe('running');
        expect(record.launchMode).toBe('app');
        expect(record.port).toBeUndefined();
        expect(record.url).toBeUndefined();
        CLEANUP.push(record.pid!);
        expect(isPidAlive(record.pid!)).toBe(true);

        const stopped = palIn(palHome, ['stop', NAME]);
        expect(stopped.status, stopped.out).toBe(0);
        expect(showJson(palHome, NAME).status).toBe('stopped');
      } finally {
        palIn(palHome, ['stop', NAME]);
      }
    },
    120_000,
  );

  it(
    '非 dsh / 与 --profile 同给：都退 2，不 spawn；旧 --app 退 2 并提示 --mode app',
    () => {
      // 非 dsh：没有 app 模式
      const otherHome = tmpDir('pal-app-cli-other-');
      const otherBase = tmpDir('pal-app-cli-other-base-');
      expect(palIn(otherHome, ['install', packCopy(otherBase), '--host', 'opencode']).status).toBe(0);
      const other = palIn(otherHome, ['start', OPENCODE_NAME, '--mode', 'app']);
      expect(other.status, other.out).toBe(2);
      expect(other.out).toContain('没有这个界面「app」');
      expect(other.out).toContain('这个客户端能呈现：tui / web');

      // attached dsh + --profile：app 模式不支持 profile
      const profileHome = tmpDir('pal-app-cli-profile-');
      const profileBase = tmpDir('pal-app-cli-profile-base-');
      const attached = dshHome(profileBase, ['web', 'desktop']);
      expect(palIn(profileHome, ['install', packCopy(profileBase), '--host', 'dsh', '--home', attached]).status).toBe(0);
      const both = palIn(profileHome, ['start', NAME, '--mode', 'app', '--profile', 'web']);
      expect(both.status, both.out).toBe(2);
      expect(both.out).toContain('--profile 只对支持 profile 的模式有意义');
      // 没有拿到 pid：没起进程
      expect(showJson(profileHome, NAME).pid).toBeUndefined();

      // 旧参数整个删掉：提示改用 --mode app，退出 2
      const legacy = palIn(profileHome, ['start', NAME, '--app']);
      expect(legacy.status, legacy.out).toBe(2);
      expect(legacy.out).toContain('--app 已删除');
      expect(legacy.out).toContain('--mode app');
    },
    120_000,
  );
});
