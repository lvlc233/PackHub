// 新增命令的参数拼装（CONTRACT-v3 §5）：update / remove / adopt / interfaces / install 三种落点。
// 纯函数 buildPalArgs，不启动进程；参数形状必须逐字对应 §5 的表，改了先改合约。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFirst, pick } from './_helpers.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

async function palApi() {
  const { mod, picked } = await loadFirst(['services/pal.js'], {
    hint: 'qa 期望 services/pal.js 导出 buildPalArgs(command, input) 与 TIMEOUTS。'
  });
  const buildPalArgs = pick(mod, ['buildPalArgs', 'buildArgs', 'cliArgs'], { modulePath: picked });
  const timeouts = pick(mod, ['TIMEOUTS', 'TIMEOUT', 'timeouts'], { modulePath: picked, required: false });
  return { buildPalArgs, timeouts, picked };
}

const hasPair = (args, flag, value) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] === value;
};

/** buildPalArgs 抛错时取 code（PalCliError 的 code 是契约里的字符串）。 */
function codeOf(fn) {
  try {
    fn();
  } catch (err) {
    return err && err.code;
  }
  return undefined;
}

test('update：pal update --home <name>（§5）', async () => {
  const { buildPalArgs } = await palApi();
  const args = buildPalArgs('update', { name: 'demo' });
  assert.equal(args[0], 'update');
  assert.ok(hasPair(args, '--home', 'demo'), 'update 只认 --home <实例>');
  assert.ok(!args.includes('--json'), 'update 是动作命令，输出给人看');
});

test('remove：pal remove <name> --yes，keepData 时追加 --keep-data', async () => {
  const { buildPalArgs } = await palApi();
  const plain = buildPalArgs('remove', { name: 'demo' });
  assert.equal(plain[0], 'remove');
  assert.equal(plain[1], 'demo', '实例名是位置参数');
  assert.ok(plain.includes('--yes'), 'GUI 里已经确认过，命令层不能停下来等输入');
  assert.ok(!plain.includes('--keep-data'), '默认删根，不带 --keep-data');

  const kept = buildPalArgs('remove', { name: 'demo', keepData: true });
  assert.ok(kept.includes('--keep-data'), 'keepData 应映射成 --keep-data');
  assert.ok(kept.includes('--yes'));
});

test('adopt：pal adopt <dir> --host <host> [--name <name>]', async () => {
  const { buildPalArgs } = await palApi();
  const dir = 'G:\\work\\some project';
  const args = buildPalArgs('adopt', { dir, host: 'claude-code' });
  assert.equal(args[0], 'adopt');
  assert.equal(args[1], dir, '目录必须是独立 argv（带空格也不能被拆开）');
  assert.ok(hasPair(args, '--host', 'claude-code'));
  assert.ok(!args.includes('--name'));

  const named = buildPalArgs('adopt', { dir, host: 'claude-code', name: 'proj' });
  assert.ok(hasPair(named, '--name', 'proj'));
});

test('adopt：缺 host 或缺目录 → invalid-input（§4.4）', async () => {
  const { buildPalArgs } = await palApi();
  assert.equal(codeOf(() => buildPalArgs('adopt', { dir: 'C:\\x' })), 'invalid-input');
  assert.equal(codeOf(() => buildPalArgs('adopt', { host: 'dsh' })), 'invalid-input');
});

test('interfaces：pal interfaces <name> --on desktop --json（§3.3 / §4.3）', async () => {
  const { buildPalArgs } = await palApi();
  const args = buildPalArgs('interfaces', { name: 'demo' });
  assert.deepEqual(args, ['interfaces', 'demo', '--on', 'desktop', '--json']);
});

test('install：默认 managed（不带落点参数）', async () => {
  const { buildPalArgs } = await palApi();
  const args = buildPalArgs('install', { source: 'lvlc233/doc-review', host: 'dsh' });
  assert.equal(args[0], 'install');
  assert.ok(hasPair(args, '--host', 'dsh'));
  for (const flag of ['--home', '--project', '--root', '--profile']) {
    assert.ok(!args.includes(flag), `managed 默认落点不应带 ${flag}`);
  }
});

test('install：target=attached → --home <dir>', async () => {
  const { buildPalArgs } = await palApi();
  const args = buildPalArgs('install', {
    source: 'C:\\packs\\team',
    host: 'dsh',
    target: 'attached',
    dir: 'C:\\Users\\x\\.dsh'
  });
  assert.ok(hasPair(args, '--home', 'C:\\Users\\x\\.dsh'));
  assert.ok(!args.includes('--project'));
  assert.ok(!args.includes('--root'));
});

test('install：target=project → --project <dir>', async () => {
  const { buildPalArgs } = await palApi();
  const args = buildPalArgs('install', {
    source: 'C:\\packs\\team',
    host: 'codex',
    target: 'project',
    dir: 'G:\\work\\proj'
  });
  assert.ok(hasPair(args, '--project', 'G:\\work\\proj'));
  assert.ok(!args.includes('--home'));
  assert.ok(!args.includes('--root'));
});

test('install：root / profile / name 分别映射到 --root / --profile / --name', async () => {
  const { buildPalArgs } = await palApi();
  const args = buildPalArgs('install', {
    source: 'C:\\packs\\team',
    host: 'dsh',
    name: 'team-c',
    root: 'D:\\PAL',
    profile: 'web'
  });
  assert.ok(hasPair(args, '--name', 'team-c'));
  assert.ok(hasPair(args, '--root', 'D:\\PAL'));
  assert.ok(hasPair(args, '--profile', 'web'));
});

test('install：attached / project 缺目录或落点非法 → invalid-input', async () => {
  const { buildPalArgs } = await palApi();
  assert.equal(
    codeOf(() => buildPalArgs('install', { source: 's', host: 'dsh', target: 'attached' })),
    'invalid-input',
    'attached 没有 --home 就无从落盘'
  );
  assert.equal(
    codeOf(() => buildPalArgs('install', { source: 's', host: 'dsh', target: 'project' })),
    'invalid-input'
  );
  assert.equal(
    codeOf(() => buildPalArgs('install', { source: 's', host: 'dsh', target: 'somewhere', dir: 'C:\\x' })),
    'invalid-input',
    '落点只有 managed / attached / project 三个词'
  );
});

test('hosts：pal hosts --json（宿主发现单一来源）', async () => {
  const { buildPalArgs } = await palApi();
  const args = buildPalArgs('hosts', {});
  assert.deepEqual(args, ['hosts', '--json']);
});

test('shapeInterfaces：严格按 CLI 协议透传桌面界面表；旧/坏形状报 parse（协议不一致要显式暴露）', async () => {
  const { mod } = await loadFirst(['services/pal.js'], { hint: '期望 services/pal.js 导出 shapeInterfaces。' });
  const shaped = mod.shapeInterfaces({
    protocol: 1,
    build: 'build-1',
    harness: 'codex',
    label: 'Codex',
    client: 'desktop',
    default: 'app',
    interfaces: [
      {
        id: 'app',
        label: '桌面 app（ChatGPT）',
        surface: 'window',
        ownership: 'delegated',
        default: true,
        available: true
      }
    ]
  });
  assert.equal(shaped.protocol, 1);
  assert.equal(shaped.build, 'build-1');
  assert.equal(shaped.client, 'desktop');
  assert.equal(shaped.default, 'app');
  assert.deepEqual(shaped.interfaces, [
    {
      id: 'app',
      label: '桌面 app（ChatGPT）',
      surface: 'window',
      ownership: 'delegated',
      available: true
    }
  ]);

  // 旧形状（modes / desktopDefaultMode、缺 protocol）不再被兼容：按协议不一致报 protocol-mismatch
  assert.throws(
    () =>
      mod.shapeInterfaces({
        harness: 'codex',
        defaultMode: 'tui',
        desktopDefaultMode: 'app',
        modes: [{ id: 'app', label: 'x', kind: 'app', desktop: true }]
      }),
    (err) => err && err.code === 'protocol-mismatch'
  );
  assert.throws(
    () => mod.shapeInterfaces({ protocol: 1, harness: 'codex', interfaces: [] }),
    (err) => err && err.code === 'parse',
    '握手通过但缺 client：按形状坏报 parse'
  );
});

test('协议握手：protocol 版本不等于桌面端期望值时 protocol-mismatch；两端常量一致', async () => {
  const { mod } = await loadFirst(['services/pal.js'], { hint: '期望 services/pal.js 导出 EXPECTED_PROTOCOL / shapeInterfaces。' });
  assert.equal(typeof mod.EXPECTED_PROTOCOL, 'number');
  // 桌面端 EXPECTED_PROTOCOL 与 launcher protocol.ts 的 PAL_PROTOCOL 必须相等（改一处要两边一起改）
  const src = fs.readFileSync(path.join(repoRoot, 'packages/launcher/src/protocol.ts'), 'utf8');
  const match = src.match(/export const PAL_PROTOCOL\s*=\s*(\d+)\s*;/);
  assert.ok(match, 'protocol.ts 应有 export const PAL_PROTOCOL = <n>;');
  assert.equal(mod.EXPECTED_PROTOCOL, Number(match[1]), '桌面端与 CLI 的协议版本必须一致');

  assert.throws(
    () => mod.shapeInterfaces({ protocol: 99, build: 'x', harness: 'codex', client: 'desktop', interfaces: [] }),
    (err) => err && err.code === 'protocol-mismatch' && /协议版本不匹配/.test(err.message)
  );
  assert.throws(
    () => mod.shapeHosts({ protocol: 99, build: 'x', hosts: [] }),
    (err) => err && err.code === 'protocol-mismatch'
  );
});

test('shapeInterfaces：不可用界面带原因；CLI 的默认界面原样保留', async () => {
  const { mod } = await loadFirst(['services/pal.js'], { hint: '期望 services/pal.js 导出 shapeInterfaces。' });
  const shaped = mod.shapeInterfaces({
    protocol: 1,
    build: 'b',
    harness: 'dsh',
    label: 'DSH',
    client: 'desktop',
    default: 'web',
    interfaces: [
      { id: 'web', label: '网页', surface: 'web', ownership: 'managed', default: true, available: true },
      { id: 'app', label: '桌面', surface: 'window', ownership: 'delegated', default: false, available: false, reason: '这份 home 不支持' }
    ]
  });
  assert.equal(shaped.default, 'web');
  assert.equal(shaped.interfaces[1].available, false);
  assert.equal(shaped.interfaces[1].reason, '这份 home 不支持');
});

test('shapeHosts：映射 commandPath→command 并透传 desktop 能力；坏形状报 parse', async () => {
  const { mod } = await loadFirst(['services/pal.js'], { hint: '期望 services/pal.js 导出 shapeHosts。' });
  const shaped = mod.shapeHosts({
    protocol: 1,
    build: 'b1',
    runtime: { pal: '0.0.1' },
    hosts: [
      {
        id: 'codex',
        label: 'Codex',
        kind: 'host',
        available: true,
        commandPath: 'C:\\bin\\codex.cmd',
        version: 'codex-cli 0.153.4',
        desktop: {
          defaultMode: 'app',
          modes: [{ id: 'app', label: '桌面 app（ChatGPT）', kind: 'app', surface: 'window', ownership: 'delegated' }],
          apps: [{ mode: 'app', ok: true, path: 'C:\\alias\\chatgpt-desktop.exe', source: 'WindowsApps 执行别名' }]
        }
      }
    ]
  });
  assert.equal(shaped.hosts.length, 1);
  assert.equal(shaped.hosts[0].command, 'C:\\bin\\codex.cmd');
  assert.equal(shaped.hosts[0].desktop.apps[0].source, 'WindowsApps 执行别名');
  assert.equal(shaped.hosts[0].available, true);
  assert.throws(
    () => mod.shapeHosts({ protocol: 1, build: 'b', hosts: 'not-array' }),
    (err) => err && err.code === 'parse'
  );
});

test('超时常量：update 180s / remove 120s / adopt 120s / interfaces 30s / hosts 30s（§5）', async () => {
  const { timeouts, picked } = await palApi();
  assert.ok(timeouts, `${picked} 应导出 TIMEOUTS`);
  const get = (name) => timeouts[name] ?? timeouts[name.toUpperCase()];
  assert.equal(get('update'), 180000);
  assert.equal(get('remove'), 120000);
  assert.equal(get('adopt'), 120000);
  assert.equal(get('interfaces'), 30000);
  assert.equal(get('hosts'), 30000);
  assert.equal(get('install'), 180000);
});
