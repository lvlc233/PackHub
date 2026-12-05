// 显示映射（CONTRACT-v3 §3 / §4.2 / §6）：状态标签 / data-status / tone / PID 文案 / 重启策略 / 健康结论。
// state.js 只翻译，不改写记录；这些纯函数是详情与列表的唯一文案来源。
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadFirst, pick } from './_helpers.mjs';

async function stateApi() {
  const { mod, picked } = await loadFirst(['renderer/state.js'], {
    hint: 'qa 期望 renderer/state.js 导出 statusView / statusLabel / restartLabel / pidView / healthConclusion。'
  });
  return { mod, picked };
}

test('状态映射：六个后端状态 → 中文标签 / data-status / tone（§3 表）', async () => {
  const { mod, picked } = await stateApi();
  const rows = [
    ['installing', '安装中', 'installing', 'warn'],
    ['installed', '未启动', 'stopped', 'idle'],
    ['stopped', '已停止', 'stopped', 'idle'],
    ['running', '运行中', 'running', 'ok'],
    ['failed', '启动失败', 'failed', 'bad'],
    ['broken', '记录损坏', 'broken', 'bad']
  ];
  for (const [status, label, data, tone] of rows) {
    const view = mod.statusView(status);
    assert.equal(view.label, label, `${picked}: ${status} 的标签`);
    assert.equal(view.data, data, `${picked}: ${status} 的 data-status`);
    assert.equal(view.tone, tone, `${picked}: ${status} 的 tone`);
    assert.equal(view.known, true);
    assert.equal(mod.statusLabel(status), label);
    assert.equal(mod.statusDataStatus(status), data);
    assert.equal(mod.statusTone(status), tone);
  }
});

test('状态映射：installing 不许显示成“启动失败”，broken 不许并进 failed（§1.2）', async () => {
  const { mod } = await stateApi();
  assert.notEqual(mod.statusLabel('installing'), '启动失败');
  assert.notEqual(mod.statusDataStatus('broken'), 'failed');
});

test('状态映射：不认识的字符串 → 状态未知 / unknown / 保留原始值', async () => {
  const { mod } = await stateApi();
  for (const raw of ['wat', 'starting', '', undefined, null]) {
    const view = mod.statusView(raw);
    assert.equal(view.label, '状态未知', `${String(raw)} 应显示状态未知`);
    assert.equal(view.data, 'unknown');
    assert.equal(view.tone, 'idle');
    assert.equal(view.known, false);
  }
  assert.equal(mod.statusView('wat').raw, 'wat', '详情要能显示后端给的原始值');
});

test('pending 文案：只改标签，四种动作各有说法（§3）', async () => {
  const { mod } = await stateApi();
  assert.equal(mod.pendingLabel('start'), '正在启动…');
  assert.equal(mod.pendingLabel('stop'), '正在停止…');
  assert.equal(mod.pendingLabel('restart'), '正在重启…');
  assert.equal(mod.pendingLabel('install'), '安装中…');
  assert.equal(mod.pendingLabel('nope'), null);
});

test('PID 文案：spawnPid 是进程 PID，只有 listenPid 时说明不可杀（§3）', async () => {
  const { mod } = await stateApi();
  const spawn = mod.pidView({ spawnPid: 1234 });
  assert.equal(spawn.label, '进程 PID');
  assert.equal(spawn.value, '1234');
  assert.equal(spawn.hint, null);

  const listen = mod.pidView({ listenPid: 5678 });
  assert.equal(listen.label, '监听 PID');
  assert.equal(listen.value, '5678');
  assert.match(listen.hint || '', /不可杀/, '只拿到监听者时必须说明它不能杀');

  assert.equal(mod.pidView({}), null, '没有 PID 证据就不占一行');
  assert.equal(mod.pidView(null), null);
});

test('重启策略文案：never / on-failure（最多 N 次）/ 没记录', async () => {
  const { mod } = await stateApi();
  assert.equal(mod.restartLabel('never'), '不自动重启');
  assert.equal(mod.restartLabel('on-failure', 3), '失败时自动重启（最多 3 次）');
  assert.equal(mod.restartLabel('on-failure'), '失败时自动重启');
  assert.equal(mod.restartLabel(undefined), null, '没有策略就不占一行');
});

test('最近失败：lastError 摘要 + exit code；没有失败证据返回 null', async () => {
  const { mod } = await stateApi();
  const view = mod.failureView({
    lastError: { message: 'dsh.cmd 退出码 1：端口被占用', at: '2026-12-04T10:00:00.000Z' },
    lastExit: { code: 1, at: '2026-12-04T10:00:00.000Z' }
  });
  assert.match(view.summary, /端口被占用/);
  assert.equal(view.exitCode, 1);
  assert.equal(view.at, '2026-12-04T10:00:00.000Z');
  assert.equal(view.message, 'dsh.cmd 退出码 1：端口被占用');
  assert.match(mod.failureView({ lastError: { message: 'x'.repeat(200) } }).summary, /…$/, '列表行要摘要');

  assert.equal(mod.failureView({}), null);
  assert.equal(mod.failureView(null), null);
});

test('端口：只认当前端口，不拿历史 ports[0] 当现状', async () => {
  const { mod } = await stateApi();
  assert.equal(mod.currentPort({ port: 5173, ports: [5000, 5173] }), 5173);
  assert.equal(mod.currentPort({ ports: [5000] }), null, 'ports 是历史端口，不能冒充当前端口');
  assert.equal(mod.currentPort({}), null);
});

test('健康结论：通过 / N 项需要留意 / N 项失败（§4.2）', async () => {
  const { mod } = await stateApi();
  const ok = mod.healthConclusion({ ok: true, checks: [{ name: 'record', status: 'ok', detail: '' }] });
  assert.equal(ok.text, '健康检查通过');
  assert.equal(ok.tone, 'ok');

  const warn = mod.healthConclusion({
    ok: true,
    checks: [
      { name: 'record', status: 'ok', detail: '' },
      { name: 'baseline', status: 'warn', detail: '没有 baseline.json' }
    ]
  });
  assert.equal(warn.text, '1 项需要留意');
  assert.equal(warn.tone, 'warn');

  const fail = mod.healthConclusion({
    ok: false,
    checks: [
      { name: 'status', status: 'fail', detail: '上次启动失败' },
      { name: 'port', status: 'warn', detail: '没在监听' }
    ]
  });
  assert.equal(fail.text, '1 项失败');
  assert.equal(fail.tone, 'bad');
});

test('健康检查跑不起来：ok:false + reason → “检查不了”+ 原因', async () => {
  const { mod } = await stateApi();
  const view = mod.healthConclusion({ ok: false, code: 'pal-missing', reason: '找不到 pal 命令' });
  assert.equal(view.text, '检查不了');
  assert.equal(view.reason, '找不到 pal 命令');
});

test('需要展示的检查项：只留 warn/fail，带中文标签，不猜 detail', async () => {
  const { mod } = await stateApi();
  const issues = mod.healthIssues({
    ok: false,
    checks: [
      { name: 'record', status: 'ok', detail: '记录可读' },
      { name: 'status', status: 'fail', detail: '上次启动失败：端口被占用' },
      { name: 'baseline', status: 'warn', detail: '没有 baseline.json' }
    ]
  });
  assert.equal(issues.length, 2);
  assert.deepEqual(
    issues.map((issue) => issue.name),
    ['status', 'baseline']
  );
  assert.equal(issues[0].label, '状态');
  assert.equal(issues[0].tone, 'bad');
  assert.equal(issues[1].tone, 'warn');
  assert.match(issues[0].detail, /端口被占用/);
  assert.deepEqual(mod.healthIssues({ ok: true, checks: [] }), []);
});
