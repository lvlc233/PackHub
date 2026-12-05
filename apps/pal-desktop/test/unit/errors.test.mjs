// 错误归一：所有失败都变成 {code, message, hint?}。
// 两类测试：
//  1) normalizeError 纯函数：Node errno / SyntaxError / 超时 → 契约错误码；
//  2) 用假 pal 真实跑 runPal：parse 必须带 stdout 前 200 字、exit 必须带 stderr、找不到 PAL → pal-missing。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFirst, pick, tempDir, cleanup, withEnv, writeTemp } from './_helpers.mjs';

async function palApi() {
  const { mod, picked } = await loadFirst(['services/pal.js', 'services/errors.js'], {
    hint: 'qa 期望 services/pal.js 导出 normalizeError(err, context) 与 runPal(command, input, options)。'
  });
  const normalizeError = pick(mod, ['normalizeError', 'toPalError', 'normalizePalError'], { modulePath: picked });
  const runPal = pick(mod, ['runPal', 'runPalCommand'], { modulePath: picked, required: false });
  return { normalizeError, runPal, picked };
}

function assertShape(result, label) {
  assert.ok(result && typeof result === 'object', `${label}: 应返回对象`);
  assert.equal(typeof result.code, 'string', `${label}: code 应是字符串`);
  assert.ok(result.code.length > 0, `${label}: code 不能为空`);
  assert.equal(typeof result.message, 'string', `${label}: message 应是字符串`);
  if (result.hint !== undefined) assert.equal(typeof result.hint, 'string', `${label}: hint 若存在应为字符串`);
}

const FAKE_PAL = String.raw`const mode = process.env.PAL_FAKE_MODE || 'ok';
if (mode === 'bad-json') {
  process.stdout.write('not-json-' + 'x'.repeat(400));
  process.exit(0);
}
if (mode === 'fail') {
  process.stderr.write('boom: instance not found');
  process.exit(1);
}
process.stdout.write(JSON.stringify({ instances: [], broken: [] }));
`;

// 假 pal：pal.cmd → node fake-pal.mjs，行为由 PAL_FAKE_MODE 控制；只用 win32（.cmd 垫片）。
async function withFakePal(mode, fn) {
  const dir = await tempDir('pal-fake-');
  try {
    await writeTemp(dir, 'fake-pal.mjs', FAKE_PAL);
    const cmd = await writeTemp(
      dir,
      'pal.cmd',
      `@echo off\r\n"${process.execPath}" "%~dp0fake-pal.mjs" %*\r\n`
    );
    return await withEnv({ PAL_BIN: cmd, PAL_FAKE_MODE: mode }, () => fn(cmd));
  } finally {
    await cleanup(dir);
  }
}

test('normalizeError：ENOENT → pal-missing，并给出安装提示', async () => {
  const { normalizeError } = await palApi();
  const err = Object.assign(new Error('spawn pal ENOENT'), { code: 'ENOENT', path: 'pal', syscall: 'spawn' });
  const out = normalizeError(err, { command: 'list' });
  assertShape(out, 'pal-missing');
  assert.equal(out.code, 'pal-missing');
  assert.ok(out.hint && out.hint.length > 0, 'pal-missing 必须带 hint（怎么装 PAL）');
});

test('normalizeError：ETIMEDOUT / TimeoutError → timeout', async () => {
  const { normalizeError } = await palApi();
  const errs = [
    Object.assign(new Error('killed after 90000ms'), { code: 'ETIMEDOUT' }),
    Object.assign(new Error('timed out'), { name: 'TimeoutError' })
  ];
  for (const err of errs) {
    const out = normalizeError(err, { command: 'start', timeoutMs: 90000 });
    assertShape(out, 'timeout');
    assert.equal(out.code, 'timeout', `超时错误应归一为 timeout，实际 ${out.code}`);
  }
});

test('normalizeError：SyntaxError → parse；普通 Error → 保留可读 message', async () => {
  const { normalizeError } = await palApi();
  const parseErr = normalizeError(new SyntaxError('Unexpected token n in JSON'), { command: 'list' });
  assertShape(parseErr, 'parse');
  assert.equal(parseErr.code, 'parse');

  const generic = normalizeError(new Error('boom'), { command: 'list' });
  assertShape(generic, 'generic');
  assert.equal(generic.code, 'internal');
  assert.match(generic.message, /boom/);
});

test('runPal：输出不是 JSON → parse，message 带 stdout 前 200 字', { skip: process.platform !== 'win32' }, async () => {
  const { runPal } = await palApi();
  assert.ok(runPal, 'pal 模块应导出 runPal');
  await withFakePal('bad-json', async () => {
    await assert.rejects(
      runPal('list', {}, { timeoutMs: 5000 }),
      (err) => {
        assertShape(err, 'runPal parse');
        assert.equal(err.code, 'parse');
        assert.match(err.message, /not-json-/, 'parse 错误应附 stdout 内容');
        return true;
      }
    );
  });
});

test('runPal：非零退出 → exit，message 带 stderr', { skip: process.platform !== 'win32' }, async () => {
  const { runPal } = await palApi();
  await withFakePal('fail', async () => {
    await assert.rejects(
      runPal('stop', { name: 'missing' }, { timeoutMs: 5000 }),
      (err) => {
        assertShape(err, 'runPal exit');
        assert.equal(err.code, 'exit');
        assert.match(err.message, /boom: instance not found/, 'exit 错误必须带上 stderr，不能只说 failed');
        return true;
      }
    );
  });
});

test('runPal：PAL_BIN 指向不存在的文件 → pal-missing + hint', { skip: process.platform !== 'win32' }, async () => {
  const { runPal } = await palApi();
  const dir = await tempDir('pal-missing-');
  try {
    await withEnv({ PAL_BIN: `${dir}\\does-not-exist.exe` }, async () => {
      await assert.rejects(
        runPal('list', {}, { timeoutMs: 3000 }),
        (err) => {
          assertShape(err, 'pal-missing');
          assert.equal(err.code, 'pal-missing');
          assert.ok(err.hint, 'pal-missing 必须带 hint');
          return true;
        }
      );
    });
  } finally {
    await cleanup(dir);
  }
});
