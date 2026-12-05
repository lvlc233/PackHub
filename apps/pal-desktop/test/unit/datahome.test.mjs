// 数据目录优先级：PACKHUB_HOME → location 指针 → 便携 data → 系统默认。
// 纯函数 chooseDataHome(input) 优先；环境变量版本 dataHomeInfo() 做一次冒烟。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadFirst, pick, tempDir, cleanup, withEnv } from './_helpers.mjs';

async function dataHomeApi() {
  const { mod, picked } = await loadFirst(['services/dataHome.js', 'services/data-home.js', 'services/paths.js'], {
    hint: 'qa 期望 services/dataHome.js 导出 chooseDataHome(input) -> {path, source, chain?}。'
  });
  const chooseDataHome = pick(mod, ['chooseDataHome', 'chooseHome', 'resolveDataHome', 'pickDataHome'], {
    modulePath: picked
  });
  const dataHomeInfo = pick(mod, ['dataHomeInfo', 'resolveDataHomeInfo', 'dataHome'], {
    modulePath: picked,
    required: false
  });
  return { chooseDataHome, dataHomeInfo, picked };
}

const SOURCES = new Set(['env', 'pointer', 'portable', 'default']);

test('优先级 1：PACKHUB_HOME 覆盖一切', async () => {
  const { chooseDataHome } = await dataHomeApi();
  const out = chooseDataHome({
    env: 'C:\\custom\\pal-home',
    pointer: 'C:\\pointer\\home',
    portable: 'C:\\portable\\data',
    portableWritable: true,
    fallback: 'C:\\fallback\\PackHub'
  });
  assert.equal(out.source, 'env');
  assert.equal(path.resolve(out.path), path.resolve('C:\\custom\\pal-home'));
});

test('优先级 2：没有 env 时用 location 指针（必须绝对路径）', async () => {
  const { chooseDataHome } = await dataHomeApi();
  const out = chooseDataHome({
    env: undefined,
    pointer: 'C:\\pointer\\home',
    portable: 'C:\\portable\\data',
    portableWritable: true,
    fallback: 'C:\\fallback\\PackHub'
  });
  assert.equal(out.source, 'pointer');
  assert.equal(path.resolve(out.path), path.resolve('C:\\pointer\\home'));
});

test('指针是相对路径时忽略，落到便携/默认', async () => {
  const { chooseDataHome } = await dataHomeApi();
  const out = chooseDataHome({
    env: undefined,
    pointer: 'relative\\home',
    portable: undefined,
    portableWritable: false,
    fallback: 'C:\\fallback\\PackHub'
  });
  assert.equal(out.source, 'default', '相对路径指针不能作为数据目录');
  assert.equal(path.resolve(out.path), path.resolve('C:\\fallback\\PackHub'));
});

test('优先级 3：便携目录仅在可写时生效', async () => {
  const { chooseDataHome } = await dataHomeApi();
  const writable = chooseDataHome({
    env: undefined,
    pointer: undefined,
    portable: 'C:\\app\\data',
    portableWritable: true,
    fallback: 'C:\\fallback\\PackHub'
  });
  assert.equal(writable.source, 'portable');

  const readonly = chooseDataHome({
    env: undefined,
    pointer: undefined,
    portable: 'C:\\app\\data',
    portableWritable: false,
    fallback: 'C:\\fallback\\PackHub'
  });
  assert.equal(readonly.source, 'default', '便携目录不可写时必须回退到系统默认');
});

test('优先级 4：都没有时用系统默认', async () => {
  const { chooseDataHome } = await dataHomeApi();
  const out = chooseDataHome({ fallback: 'C:\\Users\\x\\AppData\\Local\\PackHub' });
  assert.equal(out.source, 'default');
  assert.equal(path.resolve(out.path), path.resolve('C:\\Users\\x\\AppData\\Local\\PackHub'));
});

test('source 只允许 env / pointer / portable / default', async () => {
  const { chooseDataHome, picked } = await dataHomeApi();
  const inputs = [
    { env: 'C:\\a', pointer: 'C:\\b', portable: 'C:\\c', portableWritable: true, fallback: 'C:\\d' },
    { pointer: 'C:\\b', portable: 'C:\\c', portableWritable: true, fallback: 'C:\\d' },
    { portable: 'C:\\c', portableWritable: true, fallback: 'C:\\d' },
    { fallback: 'C:\\d' }
  ];
  for (const input of inputs) {
    const out = chooseDataHome(input);
    assert.ok(SOURCES.has(out.source), `${picked}: 非法 source: ${out.source}`);
    assert.equal(typeof out.path, 'string');
    assert.ok(path.isAbsolute(out.path), '返回的数据目录必须是绝对路径');
  }
});

test('环境变量版本：设置 PACKHUB_HOME 后 source=env', async () => {
  const { dataHomeInfo, picked } = await dataHomeApi();
  if (!dataHomeInfo) return; // 只暴露纯函数也合格；gate 会覆盖真实环境
  const dir = await tempDir('pal-datahome-');
  try {
    await withEnv({ PACKHUB_HOME: dir }, async () => {
      const info = await dataHomeInfo();
      assert.equal(info.source, 'env', `${picked}: PACKHUB_HOME 生效时 source 应为 env`);
      assert.equal(path.resolve(info.path), path.resolve(dir));
    });
  } finally {
    await cleanup(dir);
  }
});
