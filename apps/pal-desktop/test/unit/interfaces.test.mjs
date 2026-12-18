// 桌面端界面表的展示映射（renderer/components/interfaces.js）：
// 能呈现哪些界面、默认是哪条由 CLI 的 `pal interfaces --on desktop --json` 回答；
// 这里只做「可用列表 / 当前选中 / 有没有可用界面」的整理，不含任何 surface / 机制判断。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const mod = await import(pathToFileURL(path.join(repoRoot, 'renderer/components/interfaces.js')).href);
const { usableInterfaces, selectedInterfaceId, hasNoDesktopInterface } = mod;

const codexDesktop = {
  status: 'ok',
  default: 'app',
  interfaces: [
    { id: 'app', label: '桌面 app（ChatGPT）', surface: 'window', ownership: 'delegated', available: true }
  ]
};

test('usableInterfaces：只留 available !== false 的界面；非 ok 状态返回空', () => {
  assert.deepEqual(usableInterfaces(codexDesktop).map((item) => item.id), ['app']);
  assert.deepEqual(
    usableInterfaces({
      status: 'ok',
      default: 'web',
      interfaces: [
        { id: 'web', surface: 'web', ownership: 'managed', available: true },
        { id: 'app', surface: 'window', ownership: 'delegated', available: false, reason: '这份 home 不支持' }
      ]
    }).map((item) => item.id),
    ['web']
  );
  assert.deepEqual(usableInterfaces({ status: 'error' }), []);
  assert.deepEqual(usableInterfaces(null), []);
});

test('selectedInterfaceId：显式选的 > 记录里上次用的 > CLI 给的默认 > 第一条可用的', () => {
  const info = {
    status: 'ok',
    default: 'web',
    interfaces: [
      { id: 'web', available: true },
      { id: 'app', available: true }
    ]
  };
  assert.equal(selectedInterfaceId(info, '', ''), 'web');
  assert.equal(selectedInterfaceId(info, 'app', ''), 'app');
  assert.equal(selectedInterfaceId(info, '', 'app'), 'app');
  assert.equal(selectedInterfaceId(info, 'gone', 'gone'), 'web');
  // 记录里是桌面端看不到的界面（或已不可用）→ 回 CLI 默认
  assert.equal(
    selectedInterfaceId({ status: 'ok', default: 'app', interfaces: [{ id: 'app', available: true }] }, '', 'tui'),
    'app'
  );
  assert.equal(selectedInterfaceId({ status: 'ok', default: null, interfaces: [] }, '', 'app'), '');
});

test('hasNoDesktopInterface：CLI 说桌面端没有可用界面（例如宿主只有终端界面）', () => {
  assert.equal(hasNoDesktopInterface({ status: 'ok', interfaces: [] }), true);
  assert.equal(hasNoDesktopInterface({ status: 'ok', interfaces: [{ id: 'app', available: true }] }), false);
  assert.equal(hasNoDesktopInterface({ status: 'loading' }), false);
  assert.equal(hasNoDesktopInterface({ status: 'error' }), false);
});
