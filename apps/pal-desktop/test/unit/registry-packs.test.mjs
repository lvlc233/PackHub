// 仓库包列表：只读本机 config.json 与仓库 index.json，不启动 Electron。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const registryPacks = require(path.join(repoRoot, 'services/registryPacks.js'));

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pal-reg-packs-'));
}

function writeRegistry(home, registries) {
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ registries }), 'utf8');
}

test('listPacks：从仓库 index.json 读出包，补默认标题与版本', () => {
  const home = tempHome();
  const root = path.join(home, 'repo');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'index.json'),
    JSON.stringify({
      packs: [
        { name: 'acme/alpha', title: 'Alpha', latest: '1.2.0' },
        { name: 'acme/beta', description: 'no title', visibility: 'private' },
      ],
    }),
    'utf8',
  );
  writeRegistry(home, [{ name: 'mine', url: path.join(root, 'index.json'), mode: 'local' }]);
  const packs = registryPacks.listPacks('mine', home);
  assert.equal(packs.length, 2);
  assert.deepEqual(packs[0], {
    name: 'acme/alpha',
    title: 'Alpha',
    description: '',
    latest: '1.2.0',
    visibility: 'public',
  });
  assert.equal(packs[1].title, 'acme/beta', '没标题时用包名兜底');
  assert.equal(packs[1].visibility, 'private');
});

test('listPacks：仓库不存在 / 索引损坏 / 空名字都返回 []，不抛', () => {
  const home = tempHome();
  writeRegistry(home, [{ name: 'broken', url: path.join(home, 'missing.json') }]);
  assert.deepEqual(registryPacks.listPacks('broken', home), []);
  assert.deepEqual(registryPacks.listPacks('not-registered', home), []);
  assert.deepEqual(registryPacks.listPacks('', home), []);
});

test('listPacks：配置缺失不抛', () => {
  const home = tempHome();
  assert.deepEqual(registryPacks.listPacks('whatever', home), []);
});
