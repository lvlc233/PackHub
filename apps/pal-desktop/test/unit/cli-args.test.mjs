// pal CLI 参数构造：纯函数，不启动进程；防止 shell 拼接/漏参数/路径被空格拆开。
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

test('list：构造 pal list --json', async () => {
  const { buildPalArgs, picked } = await palApi();
  const args = buildPalArgs('list');
  assert.ok(Array.isArray(args), `${picked}: buildPalArgs 应返回数组`);
  assert.equal(args[0], 'list');
  assert.ok(args.includes('--json'), 'list 必须要求 JSON 输出');
  for (const a of args) assert.equal(typeof a, 'string');
});

test('start：必带 --on desktop（呈现意图），界面 id / profile / dir 可选', async () => {
  const { buildPalArgs } = await palApi();
  const plain = buildPalArgs('start', { name: 'demo' });
  assert.equal(plain[0], 'start');
  assert.ok(plain.includes('demo'), 'start 必须带实例名');
  // 桌面端永远声明自己在哪个客户端上呈现；不给 --mode 时由 CLI 选桌面默认界面
  assert.ok(hasPair(plain, '--on', 'desktop'), '桌面端 start 必须带 --on desktop');
  assert.ok(!plain.includes('--mode'), '没选界面时不带 --mode，默认界面由 CLI 回答');

  const withOpts = buildPalArgs('start', { name: 'demo', mode: 'app', profile: 'all' });
  assert.ok(withOpts.includes('demo'));
  assert.ok(hasPair(withOpts, '--on', 'desktop'));
  assert.ok(hasPair(withOpts, '--mode', 'app'), '显式选的界面应作为 --mode <id> 传入');
  assert.ok(hasPair(withOpts, '--profile', 'all'), 'profile 应作为 --profile all 传入');

  // 工作目录：一处装、多处干——前台模式的启动目录透传给 CLI。
  const withDir = buildPalArgs('start', { name: 'demo', mode: 'tui', dir: 'C:\\work\\my-project' });
  assert.ok(hasPair(withDir, '--dir', 'C:\\work\\my-project'), 'dir 应作为 --dir 传入');
});

test('stop / restart：命令 + 实例名', async () => {
  const { buildPalArgs } = await palApi();
  for (const cmd of ['stop', 'restart']) {
    const args = buildPalArgs(cmd, { name: 'demo' });
    assert.equal(args[0], cmd);
    assert.ok(args.includes('demo'), `${cmd} 必须带实例名`);
    assert.ok(!args.includes('--json'), `${cmd} 是动作命令，不应要求 JSON 输出（输出给人看）`);
  }
});

test('install：source + 必填 --host + 可选 --name', async () => {
  const { buildPalArgs } = await palApi();
  const source = 'G:\\work\\packhub\\test\\fixtures\\packs\\team-conventions';
  const args = buildPalArgs('install', { source, host: 'dsh' });
  assert.equal(args[0], 'install');
  assert.equal(args[1], source, 'source 必须是独立参数（带空格/反斜杠也不能被拆开）');
  assert.ok(hasPair(args, '--host', 'dsh'), 'install 必须带 --host dsh');
  assert.ok(!args.includes('--name'));

  const named = buildPalArgs('install', { source, host: 'dsh', name: 'team-c' });
  assert.ok(hasPair(named, '--name', 'team-c'), '可选 name 应作为 --name 传入');
});

test('install：registry 来源带 --index（私有仓库解析必需）', async () => {
  const { buildPalArgs } = await palApi();
  const indexRef = 'F:/packhub-register-pri/index.json';
  const args = buildPalArgs('install', {
    source: 'lvlc233/untitled-1',
    host: 'antigravity',
    index: indexRef,
  });
  assert.ok(hasPair(args, '--index', indexRef), '仓库安装必须把索引透传给 pal install');
  assert.ok(hasPair(args, '--host', 'antigravity'), '宿主仍要正确传入');
  const plain = buildPalArgs('install', { source: 'G:\\packs\\team-conventions', host: 'dsh' });
  assert.ok(!plain.includes('--index'), '本地来源不应凭空多出 --index');
});

test('health：实例名 + --json', async () => {
  const { buildPalArgs } = await palApi();
  const args = buildPalArgs('health', { name: 'demo' });
  assert.equal(args[0], 'health');
  assert.ok(args.includes('demo'));
  assert.ok(args.includes('--json'), 'health 需要 JSON 输出');
});

test('参数里不含 shell 元字符拼接（纯数组，不拼字符串）', async () => {
  const { buildPalArgs } = await palApi();
  const weird = 'C:\\tmp\\a b & calc.exe';
  const args = buildPalArgs('install', { source: weird, host: 'dsh' });
  assert.ok(args.includes(weird), '带空格与 & 的路径必须保持为单个 argv，不能提前拼成 shell 字符串');
  assert.equal(args.filter((a) => a === weird).length, 1);
});

test('超时常量符合契约（list 10s / start 90s / install 180s）', async () => {
  const { timeouts, picked } = await palApi();
  assert.ok(timeouts, `${picked} 应导出 TIMEOUTS`);
  const get = (name) => timeouts[name] ?? timeouts[name.toUpperCase()];
  assert.equal(get('list'), 10000);
  assert.equal(get('start'), 90000);
  assert.equal(get('install'), 180000);
});
