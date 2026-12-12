import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// 项目服务是 CJS；单测用 createRequire 从仓库根加载。
const requireFromRepo = createRequire(path.join(repoRoot, 'package.json'));
const selfUpdate = requireFromRepo(path.join(repoRoot, 'services/selfUpdate.js'));

function makeTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pal-selfupdate-'));
  const sourceRoot = path.join(root, 'pal-desktop');
  const appDir = path.join(sourceRoot, 'dist', 'PAL-win32-x64', 'resources', 'app');
  const userData = path.join(root, 'userdata');
  for (const dir of [
    path.join(sourceRoot, 'renderer', 'pages'),
    path.join(sourceRoot, 'services'),
    path.join(appDir, 'renderer', 'pages'),
    path.join(appDir, 'services'),
    userData,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const files = {
    'main.js': 'console.log("main v1");',
    'preload.js': '// preload v1',
    'package.json': JSON.stringify({ name: 'pal-desktop', version: '0.0.1' }),
    'renderer/index.html': '<html>v1</html>',
    'renderer/app.js': '// app v1',
    'renderer/pages/settings.js': '// settings v1',
    'services/pal.js': '// pal v1',
    'services/selfUpdate.js': '// selfupdate v1',
  };
  for (const [rel, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(sourceRoot, rel), content);
    fs.writeFileSync(path.join(appDir, rel), content);
  }
  return { root, sourceRoot, appDir, userData };
}

test('resolveSourceRoot：从产物 app 目录上溯到源码根，override 优先', () => {
  const { root, sourceRoot, appDir } = makeTree();
  assert.equal(selfUpdate.resolveSourceRoot(appDir), sourceRoot);
  const other = path.join(root, 'other');
  fs.mkdirSync(path.join(other, 'renderer'), { recursive: true });
  fs.mkdirSync(path.join(other, 'services'), { recursive: true });
  fs.writeFileSync(path.join(other, 'main.js'), '//');
  fs.writeFileSync(path.join(other, 'package.json'), '{}');
  fs.writeFileSync(path.join(other, 'renderer', 'index.html'), '');
  fs.writeFileSync(path.join(other, 'services', 'pal.js'), '');
  assert.equal(selfUpdate.resolveSourceRoot(appDir, { PAL_SOURCE_ROOT: other }), other);
  fs.rmSync(root, { recursive: true, force: true });
});

test('scanChanges：完全一致 → available=false；改一个文件 → 列出它', () => {
  const { root, sourceRoot, appDir } = makeTree();
  let scan = selfUpdate.scanChanges(appDir);
  assert.equal(scan.sourceRoot, sourceRoot);
  assert.equal(scan.available, false);
  assert.deepEqual(scan.changed, []);
  assert.deepEqual(scan.missing, []);

  fs.writeFileSync(path.join(sourceRoot, 'renderer', 'app.js'), '// app v2');
  scan = selfUpdate.scanChanges(appDir);
  assert.equal(scan.available, true);
  assert.deepEqual(scan.changed, ['renderer/app.js']);
  assert.deepEqual(scan.missing, []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('scanChanges：产物缺文件 → 记入 missing，也算可用更新', () => {
  const { root, sourceRoot, appDir } = makeTree();
  fs.rmSync(path.join(appDir, 'services', 'selfUpdate.js'));
  const scan = selfUpdate.scanChanges(appDir);
  assert.equal(scan.available, true);
  assert.deepEqual(scan.missing, ['services/selfUpdate.js']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('takeResult：读到结果后删除，第二次为 null', () => {
  const { root, userData } = makeTree();
  fs.writeFileSync(path.join(userData, 'update-result.json'), JSON.stringify({ ok: true, files: 3 }));
  assert.deepEqual(selfUpdate.takeResult(userData), { ok: true, files: 3 });
  assert.equal(selfUpdate.takeResult(userData), null);
  assert.equal(fs.existsSync(path.join(userData, 'update-result.json')), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('resolveSourceRoot：非源码布局返回 null（不猜路径）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pal-nosrc-'));
  assert.equal(selfUpdate.resolveSourceRoot(root), null);
  fs.rmSync(root, { recursive: true, force: true });
});
