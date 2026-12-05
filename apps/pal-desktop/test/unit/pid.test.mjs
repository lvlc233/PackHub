// pid 归一：pal list --json 给的是 { spawnPid, listenPid }，本地 runtime.json 可能是数字。
// 两条路径都必须落到同一种 UI 形状，否则运行中的实例在界面上没有 PID（显示「—」）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFirst, pick } from './_helpers.mjs';

async function records() {
  const { mod, picked } = await loadFirst(['services/records.js']);
  return { pick: (name) => pick(mod, name, { modulePath: picked }), picked };
}

const base = {
  id: 'demo',
  name: 'demo',
  harness: 'dsh',
  root: 'C:\\demo',
  status: 'running'
};

test('normalizeInstance：pid 是对象时保留 spawn/listen', async () => {
  const { pick: get } = await records();
  const normalize = get('normalizeInstance');
  const out = normalize({ ...base, pid: { spawnPid: 1234, listenPid: 1234 } });
  assert.equal(out.pid.spawnPid, 1234);
  assert.equal(out.pid.listenPid, 1234);
});

test('normalizeInstance：pid 是数字时合成 spawnPid', async () => {
  const { pick: get } = await records();
  const normalize = get('normalizeInstance');
  const out = normalize({ ...base, pid: 4321 });
  assert.equal(out.pid.spawnPid, 4321);
});

test('normalizeInstance：扁平 spawnPid/listenPid 仍然可用', async () => {
  const { pick: get } = await records();
  const normalize = get('normalizeInstance');
  const out = normalize({ ...base, spawnPid: 11, listenPid: 22 });
  assert.deepEqual(out.pid, { spawnPid: 11, listenPid: 22 });
});

test('normalizeInstance：没有 pid 证据时不给假值', async () => {
  const { pick: get } = await records();
  const normalize = get('normalizeInstance');
  const out = normalize({ ...base, pid: null, spawnPid: 'x', listenPid: undefined });
  assert.equal(out.pid, undefined);
});
