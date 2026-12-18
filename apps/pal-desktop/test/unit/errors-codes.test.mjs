// 错误码与新增命令的真实调用（CONTRACT-v3 §4.4 / §5）：
// 后端 fail() 在 stderr 末行给 `code: <id>`，核心层解析它；解析不到才退回 exit。
// 用假 pal 跑真子进程：既验证解析，也验证 health 允许非零退出、新命令参数真的传给了 CLI。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadFirst, pick, withFakePal } from './_helpers.mjs';

const WIN_ONLY = { skip: process.platform !== 'win32' };

async function palApi() {
  const { mod, picked } = await loadFirst(['services/pal.js'], {
    hint: 'qa 期望 services/pal.js 导出 runPal / health / buildPalArgs / parseStderrCode。'
  });
  return {
    mod,
    picked,
    get: (names, opts) => pick(mod, names, { modulePath: picked, ...(opts || {}) })
  };
}

/** 假 pal：把收到的 argv 追加到 PAL_FAKE_LOG，再按环境变量决定成败。 */
const FAKE_PAL = String.raw`
import fs from 'node:fs';
const args = process.argv.slice(2);
if (process.env.PAL_FAKE_LOG) fs.appendFileSync(process.env.PAL_FAKE_LOG, JSON.stringify(args) + '\n');
const cmd = args[0];

if (cmd === 'health') {
  const mode = process.env.PAL_FAKE_HEALTH || 'fails';
  const report = (id, ok) => ({
    id,
    name: id,
    status: ok ? 'running' : 'failed',
    ok,
    checks: [
      { name: 'record', status: 'ok', detail: '记录可读' },
      ...(ok ? [] : [{ name: 'status', status: 'fail', detail: '上次启动失败：端口被占用' }])
    ]
  });
  if (mode === 'fails') {
    // §4.2：有 fail 检查时退出码 1，stdout 仍是 JSON
    process.stdout.write(JSON.stringify(report('demo', false)));
    process.exit(1);
  }
  if (mode === 'unknown') {
    process.stderr.write('x 找不到实例 demo\n  用 pal list 看现有 home\ncode: unknown-instance\n');
    process.exit(1);
  }
  // 真实 pal 的形状：--json 输出的是报告数组
  if (mode === 'array-fails') {
    process.stdout.write(JSON.stringify([report('demo', false)]));
    process.exit(1);
  }
  if (mode === 'array') {
    process.stdout.write(JSON.stringify([report('demo', true)]));
    process.exit(0);
  }
  if (mode === 'array-mismatch') {
    // 只有一条报告、名字写法不同：仍然认它（就是这次查的那一个）
    process.stdout.write(JSON.stringify([report('DEMO', true)]));
    process.exit(0);
  }
  if (mode === 'array-multi') {
    process.stdout.write(JSON.stringify([report('other-1', true), report('other-2', true)]));
    process.exit(0);
  }
  if (mode === 'array-empty') {
    process.stdout.write('[]');
    process.exit(0);
  }
  process.stdout.write(JSON.stringify({ ok: true, checks: [{ name: 'record', status: 'ok', detail: '记录可读' }] }));
  process.exit(0);
}

if (cmd === 'interfaces') {
  process.stdout.write(JSON.stringify({
    protocol: 1,
    build: 'fake',
    harness: 'dsh',
    label: 'DSH',
    client: 'desktop',
    default: 'web',
    interfaces: [
      { id: 'web', label: 'Web', surface: 'web', ownership: 'managed', default: true, available: true },
      { id: 'app', label: '桌面', surface: 'window', ownership: 'delegated', default: false, available: false, reason: '这个 home 不支持' }
    ]
  }));
  process.exit(0);
}

if (cmd === 'start') {
  process.stderr.write('x 端口 5173 被占用\n  换一个端口：pal start demo --port 5174\ncode: port-in-use\n');
  process.exit(1);
}
if (cmd === 'install' && process.env.PAL_FAKE_OUTPUT === 'long') {
  // 多行输出 + 退出码 1：验证 error.output 保留完整输出，而 message 只带结论
  const lines = [];
  for (let i = 0; i < 40; i += 1) lines.push('step ' + i + ' ' + 'y'.repeat(40));
  fs.writeSync(2, lines.join('\n') + '\ncode: install-failed\n');
  process.exit(1);
}
if (cmd === 'stop') {
  // 老格式：没有 code 行，只能退回 exit
  process.stderr.write('boom: instance not found\n');
  process.exit(1);
}
if (cmd === 'update' || cmd === 'remove' || cmd === 'adopt') {
  process.stdout.write('ok ' + cmd + '\n');
  process.exit(0);
}
process.stdout.write(JSON.stringify({ instances: [], broken: [] }));
`;

function readLog(file) {
  if (!file || !fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test('parseStderrCode：只认单独一行的 `code: <id>`，末行优先', async () => {
  const { get } = await palApi();
  const parseStderrCode = get(['parseStderrCode', 'stderrCode']);
  assert.equal(parseStderrCode('x 端口被占用\ncode: port-in-use\n'), 'port-in-use');
  assert.equal(parseStderrCode('code: busy\r\n'), 'busy');
  assert.equal(parseStderrCode('x 一句话里提到 code: busy 但不在独立行'), undefined);
  assert.equal(parseStderrCode('boom: no code here'), undefined);
  assert.equal(parseStderrCode(''), undefined);
});

test('normalizeError：PalCliError 与后端稳定码原样透传，不吞成 internal', async () => {
  const { mod } = await palApi();
  const plain = mod.normalizeError({ code: 'already-running', message: '已经在跑' });
  assert.equal(plain.code, 'already-running');
  const recordCorrupt = mod.normalizeError({ code: 'record-corrupt', message: '记录坏了' });
  assert.equal(recordCorrupt.code, 'record-corrupt');
  // 后端比桌面端先加码时也不能丢：形状合法（小写 kebab）就透传
  const future = mod.normalizeError({ code: 'name-taken', message: '名字重复' });
  assert.equal(future.code, 'name-taken');
});

test('normalizeError：失败命令的完整输出原样透传（error.output）', async () => {
  const { mod } = await palApi();
  const out = mod.normalizeError({
    code: 'install-failed',
    message: '装包失败',
    output: 'step 0 …\nstep 39 …',
  });
  assert.equal(out.code, 'install-failed');
  assert.equal(out.output, 'step 0 …\nstep 39 …', 'UI 的「完整输出」区读这个字段');
  const plain = mod.normalizeError({ code: 'internal', message: 'x' });
  assert.equal('output' in plain, false, '没有输出时不要凭空补 output');
});

test('失败命令：error.output 带完整 stdout+stderr，不接受 600 字截断', WIN_ONLY, async () => {
  const { mod } = await palApi();
  await withFakePal(FAKE_PAL, { PAL_FAKE_OUTPUT: 'long' }, async () => {
    await assert.rejects(
      mod.runPal('install', { source: 'C:\\packs\\big', host: 'dsh' }, { timeoutMs: 10000 }),
      (err) => {
        assert.equal(err.code, 'install-failed', '有 code 行时用 code');
        assert.equal(typeof err.output, 'string', '失败必须带 output');
        assert.ok(err.output.length > 1500, `output 应是完整输出，实际 ${err.output.length} 字`);
        assert.match(err.output, /^step 0 /, '从第一行开始');
        assert.match(err.output, /step 39 /, '最后一行也在');
        assert.match(err.output, /code: install-failed/, '机器码也在完整输出里（UI 折叠区可以看）');
        assert.doesNotMatch(err.message, /step 39 /, 'message 只带结论/片段，完整输出不塞进 toast');
        assert.ok(err.message.length < err.output.length, 'message 比 output 短');
        return true;
      }
    );
  });
});

test('成功命令：返回形状不变，错误才带 output', WIN_ONLY, async () => {
  const { mod } = await palApi();
  await withFakePal(FAKE_PAL, {}, async () => {
    const result = await mod.runPal('update', { name: 'demo' }, { timeoutMs: 10000 });
    assert.equal('output' in result, false, '成功路径不应该多出 output 字段');
    assert.equal(typeof result.stdout, 'string');
    const high = await mod.update('demo');
    assert.deepEqual(Object.keys(high).sort(), ['ok', 'output'], '高层命令成功仍是 {ok,output}（CLI 回执）');
  });
});

test('runPal：非零退出按 stderr 的 code 归一（不是一律 exit）', WIN_ONLY, async () => {
  const { mod } = await palApi();
  await withFakePal(FAKE_PAL, {}, async () => {
    await assert.rejects(
      mod.runPal('start', { name: 'demo' }, { timeoutMs: 10000 }),
      (err) => {
        assert.equal(err.code, 'port-in-use', '有 code 行时必须用它，而不是 exit');
        assert.match(err.message, /端口 5173 被占用/, 'message 用 `x ` 那行的人话结论');
        assert.doesNotMatch(err.message, /code: port-in-use/, 'stderr 的机器码不进 message');
        assert.match(err.hint || '', /换一个端口/, '`x` 下面缩进的行是 hint');
        return true;
      }
    );
  });
});

test('runPal：stderr 没有 code 行时退回 exit（并保留退出码作证据）', WIN_ONLY, async () => {
  const { mod } = await palApi();
  await withFakePal(FAKE_PAL, {}, async () => {
    await assert.rejects(
      mod.runPal('stop', { name: 'demo' }, { timeoutMs: 10000 }),
      (err) => {
        assert.equal(err.code, 'exit');
        assert.match(err.message, /boom: instance not found/);
        assert.match(err.message, /退出码 1/, '解析不到 code 时保留退出码，方便定位');
        return true;
      }
    );
  });
});

test('health：有 fail 检查 → 退出码 1 但 stdout 的 JSON 照常返回 checks', WIN_ONLY, async () => {
  const { mod } = await palApi();
  await withFakePal(FAKE_PAL, { PAL_FAKE_HEALTH: 'fails' }, async () => {
    const health = await mod.health('demo');
    assert.ok(Array.isArray(health.checks), '退出码 1 不能把 checks 丢掉');
    assert.equal(health.status, 'failed');
    const statusCheck = health.checks.find((check) => check.name === 'status');
    assert.equal(statusCheck.status, 'fail');
  });
});

test('health：数组形状（真实 pal）→ 收成一个报告对象，§4.2', WIN_ONLY, async () => {
  const { mod } = await palApi();
  await withFakePal(FAKE_PAL, { PAL_FAKE_HEALTH: 'array' }, async () => {
    const health = await mod.health('demo');
    assert.ok(!Array.isArray(health), '§4.2 要单个对象，不能把数组直接交给 detail');
    assert.equal(health.id, 'demo');
    assert.equal(health.ok, true);
    assert.ok(Array.isArray(health.checks));
  });
});

test('health：数组 + 退出码 1（有 fail 检查）→ 仍收成对象并保留 checks', WIN_ONLY, async () => {
  const { mod } = await palApi();
  await withFakePal(FAKE_PAL, { PAL_FAKE_HEALTH: 'array-fails' }, async () => {
    const health = await mod.health('demo');
    assert.ok(!Array.isArray(health));
    assert.equal(health.ok, false);
    assert.equal(health.checks.find((check) => check.name === 'status').status, 'fail');
  });
});

test('health：单条报告名字写法不同也认它（按 id/name 匹配不到时的收敛规则）', WIN_ONLY, async () => {
  const { mod } = await palApi();
  await withFakePal(FAKE_PAL, { PAL_FAKE_HEALTH: 'array-mismatch' }, async () => {
    const health = await mod.health('demo');
    assert.equal(health.id, 'DEMO', '只查了一个实例时，报告就是它（大小写差异不算找不到）');
  });
});

test('health：空数组 → parse；多条又匹配不到 → not-found', WIN_ONLY, async () => {
  const { mod } = await palApi();
  await withFakePal(FAKE_PAL, { PAL_FAKE_HEALTH: 'array-empty' }, async () => {
    await assert.rejects(mod.health('demo'), (err) => {
      assert.equal(err.code, 'parse', '空数组没有可显示的报告，不能静默返回 undefined');
      return true;
    });
  });
  await withFakePal(FAKE_PAL, { PAL_FAKE_HEALTH: 'array-multi' }, async () => {
    await assert.rejects(mod.health('demo'), (err) => {
      assert.equal(err.code, 'not-found', '多条报告里挑不出这个实例时，不能把别人的体检安到它头上');
      return true;
    });
  });
});

test('health：命令本身失败（stderr 有 code）→ 抛出该错误码', WIN_ONLY, async () => {
  const { mod } = await palApi();
  await withFakePal(FAKE_PAL, { PAL_FAKE_HEALTH: 'unknown' }, async () => {
    await assert.rejects(mod.health('demo'), (err) => {
      assert.equal(err.code, 'unknown-instance');
      return true;
    });
  });
});

test('pal health --json 仍是 JSON 时照常解析（退出码 0）', WIN_ONLY, async () => {
  const { mod } = await palApi();
  await withFakePal(FAKE_PAL, { PAL_FAKE_HEALTH: 'ok' }, async () => {
    const health = await mod.health('demo');
    assert.equal(health.ok, true);
  });
});

test('interfaces：pal interfaces <name> --on desktop --json → §3.3 形状', WIN_ONLY, async () => {
  const { mod } = await palApi();
  const log = path.join(process.env.TEMP || '.', `pal-fake-args-${process.pid}-${Date.now()}.log`);
  try {
    await withFakePal(FAKE_PAL, { PAL_FAKE_LOG: log }, async () => {
      const table = await mod.interfaces('demo');
      assert.equal(table.harness, 'dsh');
      assert.equal(table.client, 'desktop');
      assert.equal(table.default, 'web');
      assert.deepEqual(
        table.interfaces.map((item) => item.id),
        ['web', 'app']
      );
      assert.equal(table.interfaces[1].available, false);
      assert.equal(table.interfaces[1].reason, '这个 home 不支持');
    });
    const calls = readLog(log);
    assert.deepEqual(calls.at(-1), ['interfaces', 'demo', '--on', 'desktop', '--json'], '桌面端走 interfaces --on desktop');
  } finally {
    fs.rmSync(log, { force: true });
  }
});

test('update / remove / adopt：参数真的传给了 CLI（§5）', WIN_ONLY, async () => {
  const { mod } = await palApi();
  const log = path.join(process.env.TEMP || '.', `pal-fake-args-${process.pid}-${Date.now()}-2.log`);
  try {
    await withFakePal(FAKE_PAL, { PAL_FAKE_LOG: log }, async () => {
      const updated = await mod.update('demo');
      assert.equal(updated.ok, true);
      assert.match(updated.output, /ok update/);

      const removed = await mod.remove('demo', { keepData: true });
      assert.equal(removed.ok, true);

      const adopted = await mod.adopt('G:\\work\\proj', { host: 'codex', name: 'proj' });
      assert.equal(adopted.ok, true);
    });
    const calls = readLog(log);
    assert.deepEqual(calls[0], ['update', '--home', 'demo']);
    assert.deepEqual(calls[1], ['remove', 'demo', '--yes', '--keep-data']);
    assert.deepEqual(calls[2], ['adopt', 'G:\\work\\proj', '--host', 'codex', '--name', 'proj']);
  } finally {
    fs.rmSync(log, { force: true });
  }
});
