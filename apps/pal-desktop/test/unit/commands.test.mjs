// 新增命令的参数拼装（CONTRACT-v3 §5）：update / remove / adopt / modes / install 三种落点。
// 纯函数 buildPalArgs，不启动进程；参数形状必须逐字对应 §5 的表，改了先改合约。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFirst, pick } from './_helpers.mjs';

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

test('modes：pal start <name> --list-modes --json（§4.3）', async () => {
  const { buildPalArgs } = await palApi();
  const args = buildPalArgs('modes', { name: 'demo' });
  assert.equal(args[0], 'start', '模式表挂在 start 命令上，不是新命令');
  assert.equal(args[1], 'demo');
  assert.ok(args.includes('--list-modes'));
  assert.ok(args.includes('--json'));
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

test('超时常量：update 180s / remove 120s / adopt 120s / modes 30s（§5）', async () => {
  const { timeouts, picked } = await palApi();
  assert.ok(timeouts, `${picked} 应导出 TIMEOUTS`);
  const get = (name) => timeouts[name] ?? timeouts[name.toUpperCase()];
  assert.equal(get('update'), 180000);
  assert.equal(get('remove'), 120000);
  assert.equal(get('adopt'), 120000);
  assert.equal(get('modes'), 30000);
  assert.equal(get('install'), 180000);
});
