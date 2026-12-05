// 日志脱敏（详情「启动日志」显示前必须过一遍）：
// 规则与 packhub `packages/launcher/src/secrets.ts` 的 PATTERNS 同步——CLI `pal logs` 会脱敏，
// 桌面端直接读同一个文件，不脱就会把 query token / Bearer / 密钥原样显示出来。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { loadFirst, pick, tempDir, cleanup, writeTemp } from './_helpers.mjs';

async function logsApi() {
  const { mod, picked } = await loadFirst(['services/logs.js'], {
    hint: 'qa 期望 services/logs.js 导出 redactText(text) 与 readLogTail(root, lines)。'
  });
  return {
    mod,
    picked,
    redactText: pick(mod, ['redactText', 'redact', 'maskText'], { modulePath: picked }),
    readLogTail: pick(mod, ['readLogTail', 'tailLog', 'readTail'], { modulePath: picked })
  };
}

test('redactText：URL 查询参数里的凭据（token / access_token / auth / key / secret / password / session / sig）', async () => {
  const { redactText } = await logsApi();
  const line =
    'open http://127.0.0.1:5173/?token=5oT7AymcHoMXZz&sig=deadbeefcafe&auth=authvalue123&keep=1';
  const out = redactText(line);
  for (const secret of ['5oT7AymcHoMXZz', 'deadbeefcafe', 'authvalue123']) {
    assert.ok(!out.includes(secret), `查询参数里的 ${secret} 必须脱敏：${out}`);
  }
  assert.match(out, /token=\*\*\*/);
  assert.match(out, /sig=\*\*\*/);
  assert.match(out, /keep=1/, '非凭据参数要保留（端口/路径还能用）');
});

test('redactText：Bearer 头', async () => {
  const { redactText } = await logsApi();
  const out = redactText('Authorization: Bearer abcdefghijklmnop.qrstuvwx');
  assert.ok(!out.includes('abcdefghijklmnop'), `Bearer token 必须脱敏：${out}`);
  assert.match(out, /Bearer \*\*\*/);
});

test('redactText：sk- / ghp_ / xox 这些密钥前缀', async () => {
  const { redactText } = await logsApi();
  const cases = ['key: sk-abcdefghijklmnop123456', 'ghp_abcdefghijklmnopqrst', 'xoxb-1234567890-abcdefghij'];
  for (const line of cases) {
    const out = redactText(line);
    assert.match(out, /\*\*\*/, `应打码：${line} → ${out}`);
    assert.ok(!/sk-abcdefgh|ghp_abcdefgh|xoxb-1234567890/.test(out), `原始密钥不能留下：${out}`);
  }
});

test('redactText：--token= 与 key: value 形态', async () => {
  const { redactText } = await logsApi();
  const flag = redactText('run --token=supersecretvalue --port 5173');
  assert.ok(!flag.includes('supersecretvalue'), `--token= 必须脱敏：${flag}`);
  assert.match(flag, /--port 5173/, '无关参数保留');

  const yaml = redactText('password: hunter2secret');
  assert.ok(!yaml.includes('hunter2secret'), `key: value 必须脱敏：${yaml}`);
  assert.match(yaml, /password: \*\*\*/);
});

test('redactText：用户目录 → ~、用户名 → <user>（与 CLI 同一套）', async () => {
  const { redactText } = await logsApi();
  const home = homedir();
  assert.ok(home && home.length > 2, '测试机应能拿到 home');
  const plain = redactText(`log at ${path.join(home, 'AppData', 'Local', 'PackHub', 'start.log')}`);
  assert.ok(!plain.includes(home), `用户目录要替换成 ~：${plain}`);
  assert.match(plain, /^log at ~/);

  // JSON 里转义过的路径（双反斜杠）也要认
  const escaped = home.replace(/\\/g, '\\\\');
  const jsonLine = redactText(`{"path":"${escaped}\\\\logs\\\\start.log"}`);
  assert.ok(!jsonLine.includes(escaped), `转义路径也要脱：${jsonLine}`);

  const user = process.env.USERNAME ?? process.env.USER;
  if (user && user.length > 2) {
    const line = redactText(`user dir: C:${path.sep}Users${path.sep}${user}${path.sep}notes`);
    // home 命中就不剩用户名；home 不命中时用户名单独替换
    assert.ok(!line.includes(`${user}`), `用户名要替换成 <user>：${line}`);
  }
});

test('redactText：幂等（脱过一次的文本再脱不变）', async () => {
  const { redactText } = await logsApi();
  const once = redactText('GET /?token=5oT7AymcHoMXZz Authorization: Bearer abcdefghijklmnop');
  assert.equal(redactText(once), once);
});

/** 造一个实例根：<dir>/logs/start.log，写入未脱敏的日志。 */
async function withLog(lines, fn) {
  const root = await tempDir('pal-logs-');
  try {
    await writeTemp(root, 'logs/start.log', `${lines.join('\n')}\n`);
    return await fn(root);
  } finally {
    await cleanup(root);
  }
}

test('readLogTail：返回的 lines 已脱敏，磁盘上的日志不动', async () => {
  const { mod, readLogTail } = await logsApi();
  const secrets = [
    'token=5oT7AymcHoMXZz',
    'Authorization: Bearer abcdefghijklmnop',
    'key: sk-abcdefghijklmnop123456',
    'ghp_abcdefghijklmnopqrst',
    '--token=supersecretvalue'
  ];
  await withLog(
    [
      'PAL start demo',
      'open http://127.0.0.1:5173/?token=5oT7AymcHoMXZz&port=5173',
      'Authorization: Bearer abcdefghijklmnop',
      'key: sk-abcdefghijklmnop123456',
      `path ${path.join(homedir(), 'instances', 'demo')}`,
      'ghp_abcdefghijklmnopqrst',
      'run --token=supersecretvalue'
    ],
    async (root) => {
      const tail = readLogTail(root, 50);
      assert.ok(tail, '有日志时应返回尾部');
      const text = tail.lines.join('\n');
      assert.match(text, /token=\*\*\*/, 'query token 必须脱敏');
      assert.ok(!text.includes('5oT7AymcHoMXZz'), `token 原值不能出现在返回值里：${text}`);
      assert.ok(!text.includes('abcdefghijklmnop'));
      assert.ok(!text.includes('sk-abcdefghijklmnop123456'));
      assert.ok(!text.includes(homedir()), '用户目录要变 ~');
      assert.match(text, /port=5173/, '非凭据参数保留');

      // 只脱显示，不改盘：原始日志必须原样还在（日志是排障证据）
      const raw = fs.readFileSync(mod.logFile(root), 'utf8');
      for (const secret of secrets) assert.ok(raw.includes(secret), `磁盘日志不应被改写：缺 ${secret}`);
    }
  );
});

test('readLogTail：文件不存在返回 null（调用方转 no-log）', async () => {
  const { readLogTail } = await logsApi();
  const root = await tempDir('pal-logs-missing-');
  try {
    assert.equal(readLogTail(root, 20), null);
  } finally {
    await cleanup(root);
  }
});

test('readLogTail：只取最后 N 行，且每行都脱敏', async () => {
  const { readLogTail } = await logsApi();
  await withLog(['line 1 token=aaaaaaaaaaaa', 'line 2 ok', 'line 3 token=bbbbbbbbbbbb'], async (root) => {
    const tail = readLogTail(root, 2);
    assert.equal(tail.lines.length, 2);
    assert.match(tail.lines[0], /^line 2/);
    assert.ok(!tail.lines.join('\n').includes('bbbbbbbbbbbb'));
    assert.equal(tail.truncated, false);
  });
});
