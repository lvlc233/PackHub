// 记录归一：PAL 状态词表直通（§3）；Instance 字段与默认值；记录字段必须保留到界面层。
// 产品侧要暴露纯函数（normalizeInstance / normalizeStatus），否则这里会红——这是有意的接口契约。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFirst, pick } from './_helpers.mjs';

const CANDIDATES = ['services/records.js', 'services/pal.js'];

const BASE = {
  id: 'demo',
  name: 'Demo',
  harness: 'dsh',
  root: 'C:\\pal\\instances\\demo',
  attached: false,
  managed: true
};

async function recordsApi() {
  const { mod, picked } = await loadFirst(CANDIDATES, {
    hint: 'qa 期望 services/records.js 导出 normalizeInstance(record)（唯一归一化点，含 status 词表）。'
  });
  const normalizeInstance = pick(mod, ['normalizeInstance', 'normalizeRecord', 'toInstance'], { modulePath: picked });
  const normalizeStatus = pick(mod, ['normalizeStatus', 'mapStatus', 'toUiStatus'], { modulePath: picked, required: false });
  return { normalizeInstance, normalizeStatus, picked };
}

// §3：后端六个值原样保留（installing / broken 不能再被压成 failed）；
// starting / stopping / stale 这些旧记录里的词按 running / stopped 归类，不装成记录状态。
const CASES = [
  ['installing', 'installing'],
  ['installed', 'installed'],
  ['running', 'running'],
  ['stopped', 'stopped'],
  ['failed', 'failed'],
  ['broken', 'broken'],
  ['starting', 'running'],
  ['stopping', 'stopped'],
  ['stale', 'stopped']
];

test('状态词表：六个后端状态直通，旧别名归类（§3）', async () => {
  const { normalizeInstance, normalizeStatus, picked } = await recordsApi();
  for (const [raw, expected] of CASES) {
    if (normalizeStatus) {
      assert.equal(normalizeStatus(raw), expected, `${picked}: normalizeStatus(${raw}) 应为 ${expected}`);
    }
    const inst = normalizeInstance({ ...BASE, status: raw });
    assert.equal(inst.status, expected, `normalizeInstance(status=${raw}).status 应为 ${expected}`);
  }
});

test('状态词表：不认识的字符串原样带出去（由界面显示“状态未知”）', async () => {
  const { normalizeInstance, normalizeStatus } = await recordsApi();
  if (normalizeStatus) assert.equal(normalizeStatus('wat'), 'wat', '未知状态不能被改写成 failed');
  const inst = normalizeInstance({ ...BASE, status: 'wat' });
  assert.equal(inst.status, 'wat', '界面要显示原始值，records.js 不猜');
});

test('normalizeInstance：保留身份字段、补默认 ports、不修改入参', async () => {
  const { normalizeInstance } = await recordsApi();
  const raw = { ...BASE, status: 'installed' };
  const snapshot = JSON.parse(JSON.stringify(raw));
  const inst = normalizeInstance(raw);

  assert.equal(inst.id, 'demo');
  assert.equal(inst.name, 'Demo');
  assert.equal(inst.harness, 'dsh');
  assert.equal(inst.root, BASE.root);
  assert.deepEqual(inst.ports, [], '缺省 ports 应为 []');
  assert.equal(inst.attached, false);
  assert.equal(inst.managed, true);
  assert.deepEqual(raw, snapshot, 'normalizeInstance 不应修改调用方传入的记录');
});

test('normalizeInstance：端口/运行态字段按契约透传', async () => {
  const { normalizeInstance } = await recordsApi();
  const inst = normalizeInstance({
    ...BASE,
    status: 'running',
    ports: [5173, 5174],
    port: 5173,
    url: 'http://127.0.0.1:5173/',
    // 原始记录里 pid 证据是顶层 spawnPid/listenPid，归一后才是 §3 的 pid 对象
    spawnPid: 100,
    listenPid: 101,
    startedAt: '2026-12-04T10:00:00.000Z',
    pack: { name: 'team-conventions', version: '1.0.0' }
  });
  assert.deepEqual(inst.ports, [5173, 5174]);
  assert.equal(inst.port, 5173);
  assert.equal(inst.url, 'http://127.0.0.1:5173/');
  assert.deepEqual(inst.pid, { spawnPid: 100, listenPid: 101 });
  assert.equal(inst.startedAt, '2026-12-04T10:00:00.000Z');
  assert.deepEqual(inst.pack, { name: 'team-conventions', version: '1.0.0' });
});

test('normalizeInstance：缺 status 时按后端的 installed 处理', async () => {
  const { normalizeInstance } = await recordsApi();
  const inst = normalizeInstance({ ...BASE });
  assert.equal(inst.status, 'installed', '没有 status 的记录按 launcher 的默认值 installed');
});

test('normalizeInstance：详情要用的记录字段一个都不能丢', async () => {
  const { normalizeInstance } = await recordsApi();
  const raw = {
    ...BASE,
    status: 'failed',
    harnessVersion: '0.2.1-rc.2',
    home: 'C:\\Users\\x\\.dsh',
    profile: 'web',
    launchMode: 'web',
    launchProfile: 'web',
    restart: 'on-failure',
    maxRestarts: 3,
    isolation: { packs: 'instance' },
    origin: { kind: 'pack', ref: 'lvlc233/doc-review@1.4.2' },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-04T10:00:00.000Z',
    lastError: { code: 'port-in-use', message: '端口被占用', at: '2026-12-04T10:00:00.000Z' },
    lastExit: { code: 1, signal: null, at: '2026-12-04T10:00:00.000Z', restarts: 0 }
  };
  const inst = normalizeInstance(raw);
  for (const key of [
    'harnessVersion',
    'home',
    'profile',
    'launchMode',
    'launchProfile',
    'restart',
    'maxRestarts',
    'isolation',
    'origin',
    'createdAt',
    'updatedAt',
    'lastError',
    'lastExit'
  ]) {
    assert.ok(key in inst, `normalizeInstance 丢了字段 ${key}（§4.1 要求保留）`);
  }
  assert.equal(inst.harnessVersion, '0.2.1-rc.2');
  assert.equal(inst.restart, 'on-failure');
  assert.equal(inst.lastError.message, '端口被占用');
  assert.equal(inst.lastExit.code, 1);
  assert.equal(inst.origin.kind, 'pack');
});

test('normalizeInstance：只归一一次（对已归一的记录再归一，结果不变）', async () => {
  const { normalizeInstance } = await recordsApi();
  const once = normalizeInstance({
    ...BASE,
    status: 'running',
    spawnPid: 5,
    listenPid: 6,
    pack: { name: 'p', version: '1.0.0' },
    lastError: { message: 'x' }
  });
  const twice = normalizeInstance(once);
  assert.deepEqual(twice, once, 'records.js 是唯一归一化点；state.js 不许再改记录字段，重复归一不应改变形状');
});
