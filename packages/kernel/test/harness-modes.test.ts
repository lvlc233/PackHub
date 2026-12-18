import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  defaultInterfaceFor,
  defaultLaunchMode,
  findLaunchMode,
  harnessIds,
  interfaceTraits,
  interfacesFor,
  registerHarness,
  requireHarness,
  servesClient,
  type HarnessSpec,
  type LaunchMode,
} from '../src/index.ts';

/**
 * 各宿主的启动模式表：cli 的 `--mode` 就选这里的 id，执行路径由 kind 决定。
 * 这里锁的是「每个宿主声明了什么」，launcher 的行为测试在 packages/launcher/test。
 */
const DEFAULTS: Record<string, string> = {
  dsh: 'web',
  'claude-code': 'tui',
  codex: 'tui',
  opencode: 'tui',
  workbody: 'tui',
  hermes: 'tui',
  antigravity: 'tui',
};

function modeOf(harness: string, id: string): LaunchMode {
  const mode = findLaunchMode(requireHarness(harness), id);
  expect(mode, `${harness} 应有 ${id} 模式`).toBeTruthy();
  return mode!;
}

describe('七宿主的启动模式表', () => {
  it('每个宿主都有模式表与默认模式；id 唯一、label 非空、kind 是三种之一', () => {
    for (const id of harnessIds()) {
      const spec = requireHarness(id);
      expect(spec.modes.length, `${id} 应有启动模式`).toBeGreaterThan(0);
      expect(spec.defaultMode ?? spec.modes[0]!.id).toBe(DEFAULTS[id] ?? spec.modes[0]!.id);
      expect(defaultLaunchMode(spec)).toBeTruthy();
      const ids = spec.modes.map((mode) => mode.id);
      expect(new Set(ids).size, `${id} 的模式 id 重复`).toBe(ids.length);
      for (const mode of spec.modes) {
        expect(mode.label.length, `${id}/${mode.id} 缺人读名字`).toBeGreaterThan(0);
        expect(['server', 'foreground', 'app']).toContain(mode.kind);
        // server 要能从输出里认地址；前台 / app 不认
        if (mode.kind === 'server') expect(mode.url, `${id}/${mode.id} 是 server 却没有 url`).toBeInstanceOf(RegExp);
        else expect(mode.url, `${id}/${mode.id} 不是 server 却有 url`).toBeUndefined();
        if (mode.kind === 'app') expect(mode.app, `${id}/${mode.id} 是 app 却没有 app 解析`).toBeTruthy();
      }
    }
  });

  it('默认模式：dsh=web，其余=tui（codex 默认 tui，不是 app）', () => {
    for (const [id, expected] of Object.entries(DEFAULTS)) {
      expect(requireHarness(id).defaultMode, `${id} 的默认模式`).toBe(expected);
    }
  });

  it('dsh：web 是 server（usesProfile，--profile web 缺省），app 是桌面窗口且 attached / managed 都能用', () => {
    const web = modeOf('dsh', 'web');
    expect(web).toMatchObject({ kind: 'server', usesProfile: true });
    expect(web.args!({ port: 51_234, root: '/tmp/x' })).toEqual(['--profile', 'web', '--no-open', '--port', '51234']);

    const app = modeOf('dsh', 'app');
    expect(app.kind).toBe('app');
    expect(app.usesProfile).toBeUndefined();
    expect(app.url).toBeUndefined();
    expect(app.app!.env).toBe('PAL_DSH_APP_BIN');
    // 不按 attached 收窄：窗口的 home 由 launcher 用 DSH_HOME 指到记录里的实例
    expect(app.available).toBeUndefined();
    // 每个实例一份自己的 Electron userData，多实例才能各开窗口（单实例锁在 userData）
    expect(app.args!({ port: 0, root: '/tmp/x' })).toEqual([
      `--user-data-dir=${join('/tmp/x', '.packhub', 'app-data')}`,
    ]);
  });

  it('claude-code：只有 tui（前台 claude，不带参数）', () => {
    const spec = requireHarness('claude-code');
    expect(spec.modes.map((mode) => mode.id)).toEqual(['tui']);
    expect(modeOf('claude-code', 'tui')).toMatchObject({ kind: 'foreground', command: 'claude' });
    expect(modeOf('claude-code', 'tui').args!({ port: 1, root: '/tmp/x' })).toEqual([]);
  });

  it('codex：tui（前台 codex）+ app（声明 Windows 商店包 OpenAI.Codex 的身份，不写别名/路径）', () => {
    expect(requireHarness('codex').modes.map((mode) => mode.id)).toEqual(['tui', 'app']);
    expect(modeOf('codex', 'tui')).toMatchObject({ kind: 'foreground', command: 'codex' });
    const app = modeOf('codex', 'app');
    expect(app.kind).toBe('app');
    expect(app.app!.env).toBe('PAL_CODEX_APP_BIN');
    // 适配器只声明身份数据（包族 + 清单入口）；执行别名名、版本目录、解析都在平台库存里
    expect(app.app!.sources).toEqual([
      { kind: 'appx', family: 'OpenAI.Codex', entries: ['ChatGPT.exe', 'Codex.exe'] },
    ]);
  });

  it('opencode：tui（前台）+ web（local serve，url 认 http）', () => {
    expect(requireHarness('opencode').modes.map((mode) => mode.id)).toEqual(['tui', 'web']);
    expect(modeOf('opencode', 'tui')).toMatchObject({ kind: 'foreground', command: 'opencode' });
    const web = modeOf('opencode', 'web');
    expect(web.kind).toBe('server');
    expect(web.command).toBe('opencode');
    expect(web.args!({ port: 4242, root: '/tmp/x' })).toEqual([
      'serve',
      '--port',
      '4242',
      '--hostname',
      '127.0.0.1',
    ]);
    expect('http://127.0.0.1:4242/'.match(web.url!)).toBeTruthy();
  });

  it('workbody / hermes：只有 tui，命令分别是 codebuddy / hermes', () => {
    for (const [id, command] of [
      ['workbody', 'codebuddy'],
      ['hermes', 'hermes'],
    ] as const) {
      const spec = requireHarness(id);
      expect(spec.modes.map((mode) => mode.id), `${id} 只有 tui`).toEqual(['tui']);
      expect(modeOf(id, 'tui')).toMatchObject({ kind: 'foreground', command });
    }
  });

  it('antigravity：tui（home-root）+ app（桌面 IDE：传统安装器身份数据，环境变量可覆盖）', () => {
    expect(requireHarness('antigravity').modes.map((mode) => mode.id)).toEqual(['tui', 'app']);
    expect(modeOf('antigravity', 'tui')).toMatchObject({ kind: 'foreground', command: 'agy' });
    // 没有 home 段：managed home 就是工作区，tui 默认从实例根起。
    expect(modeOf('antigravity', 'tui').cwd).toBe('home-root');
    const app = modeOf('antigravity', 'app');
    expect(app.kind).toBe('app');
    expect(app.app!.env).toBe('PAL_ANTIGRAVITY_APP_BIN');
    // 身份数据：产品目录 + 可执行名；解析与来源由平台库存负责（不在宿主模块里拼路径）
    expect(app.app!.sources).toEqual([
      { kind: 'installDir', env: 'LOCALAPPDATA', dir: 'Programs\\antigravity', exe: 'Antigravity.exe' },
      { kind: 'installDir', env: 'LOCALAPPDATA', dir: 'Programs\\Antigravity', exe: 'Antigravity.exe' },
      { kind: 'installDir', env: 'ProgramFiles', dir: 'Google\\Antigravity', exe: 'Antigravity.exe' },
    ]);
    // 反重力没有全局 home 概念：managed 实例根本身就是带 .agents/ 的工作区，IDE 打开它即可用上技能。
    expect(app.available).toBeUndefined();
  });
});

describe('呈现界面模型：客户端能力 + 生命周期归属', () => {
  it('interfaceTraits：呈现面与归属是界面固有属性（由执行机制 kind 决定）', () => {
    expect(interfaceTraits({ kind: 'foreground' })).toEqual({ surface: 'terminal', ownership: 'handoff' });
    expect(interfaceTraits({ kind: 'server' })).toEqual({ surface: 'web', ownership: 'managed' });
    expect(interfaceTraits({ kind: 'app' })).toEqual({ surface: 'window', ownership: 'delegated' });
  });

  it('servesClient：cli 能呈现三种面；desktop 只能呈现 web / window，不能呈现终端界面', () => {
    for (const kind of ['server', 'foreground', 'app'] as const) {
      expect(servesClient({ kind }, 'cli'), `cli 应能呈现 ${kind}`).toBe(true);
    }
    expect(servesClient({ kind: 'foreground' }, 'desktop')).toBe(false);
    expect(servesClient({ kind: 'server' }, 'desktop')).toBe(true);
    expect(servesClient({ kind: 'app' }, 'desktop')).toBe(true);
  });

  it('interfacesFor / defaultInterfaceFor：按客户端给界面表与默认（宿主默认能被呈现就用它，否则第一条）', () => {
    expect(interfacesFor(requireHarness('codex'), 'cli').map((m) => m.id)).toEqual(['tui', 'app']);
    expect(interfacesFor(requireHarness('codex'), 'desktop').map((m) => m.id)).toEqual(['app']);
    expect(interfacesFor(requireHarness('dsh'), 'desktop').map((m) => m.id)).toEqual(['web', 'app']);

    expect(defaultInterfaceFor(requireHarness('dsh'), 'desktop')?.id).toBe('web');
    expect(defaultInterfaceFor(requireHarness('codex'), 'desktop')?.id).toBe('app');
    expect(defaultInterfaceFor(requireHarness('codex'), 'cli')?.id).toBe('tui');
    expect(defaultInterfaceFor(requireHarness('opencode'), 'desktop')?.id).toBe('web');
    expect(defaultInterfaceFor(requireHarness('antigravity'), 'desktop')?.id).toBe('app');

    for (const id of ['claude-code', 'workbody', 'hermes']) {
      expect(interfacesFor(requireHarness(id), 'desktop'), `${id} 只有终端界面`).toEqual([]);
      expect(defaultInterfaceFor(requireHarness(id), 'desktop')).toBeUndefined();
    }
  });
});

describe('模式表的注册期校验', () => {
  function spec(id: string, over: Partial<HarnessSpec> = {}): HarnessSpec {
    return {
      id,
      label: id,
      destination: () => ({ path: '' }),
      modes: [{ id: 'tui', label: 'TUI', kind: 'foreground' }],
      probe: {
        executable: 'echo',
        args: (ctx) => [ctx.prompt],
        preview: () => 'echo "<prompt>"',
        answer: (stdout) => stdout.trim(),
      },
      ...over,
    };
  }

  it('重复的模式 id 在注册时抛错', () => {
    expect(() =>
      registerHarness(
        spec('temp-dup-mode', {
          modes: [
            { id: 'tui', label: 'a', kind: 'foreground' },
            { id: 'tui', label: 'b', kind: 'foreground' },
          ],
        }),
      ),
    ).toThrow(/启动模式重复：tui/);
  });

  it('defaultMode 指向不存在的模式在注册时抛错', () => {
    expect(() => registerHarness(spec('temp-bad-default', { defaultMode: 'nope' }))).toThrow(
      /默认模式不存在：nope/,
    );
  });

  it('findLaunchMode：没写 id / 不存在都返回 undefined；defaultLaunchMode 缺省第一条', () => {
    registerHarness(spec('temp-modes'));
    const registered = requireHarness('temp-modes');
    expect(defaultLaunchMode(registered)?.id).toBe('tui');
    expect(findLaunchMode(registered, 'tui')?.kind).toBe('foreground');
    expect(findLaunchMode(registered, undefined)).toBeUndefined();
    expect(findLaunchMode(registered, 'nope')).toBeUndefined();
  });
});
