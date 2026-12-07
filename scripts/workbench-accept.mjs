// 工作台验收：起临时包 → 起服务 → 按 G1 的步骤跑 API → 断言 → 清理。
// 用法：node scripts/workbench-accept.mjs
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'packhub-workbench-accept-'));
const packDir = join(work, 'pack');
const registry = join(work, 'registry');
const failures = [];
const check = (label, condition, detail = '') => {
  if (condition) { console.log(`ok   ${label}`); return; }
  failures.push(label);
  console.log(`FAIL ${label} ${detail}`);
};

const created = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', 'apps/local/src/bin.ts', 'new', 'acme/accept', packDir], { cwd: root, encoding: 'utf8' });
check('new 建包', created.status === 0, created.stderr);
writeFileSync(join(packDir, 'pack.yaml'), readFileSync(join(packDir, 'pack.yaml'), 'utf8').replace('visibility: private', 'visibility: public'), 'utf8');

const server = spawn(process.execPath, ['scripts/workbench.mjs', packDir], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let url = '';
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('服务 20s 内没起来')), 20000);
  server.stdout.on('data', (chunk) => {
    const text = String(chunk);
    const hit = /http:\/\/127\.0\.0\.1:\d+\//.exec(text);
    if (hit) { url = hit[0]; clearTimeout(timer); resolve(); }
  });
  server.stderr.on('data', (chunk) => process.stderr.write(chunk));
});
console.log(`服务：${url}`);

async function call(method, path, body) {
  const response = await fetch(url.replace(/\/$/, '') + path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, data: await response.json() };
}

const skill = join(root, 'test', 'fixtures', 'workbench', 'skill');
const mcp = join(root, 'test', 'fixtures', 'workbench', 'mcp.json');

let result = await call('GET', '/api/state');
check('初始空包', result.status === 200 && result.data.parts.length === 0);

result = await call('POST', '/api/import', { paths: [skill] });
check('导入技能目录', result.status === 200 && result.data.results[0].ok, JSON.stringify(result.data));
check('资源落盘', existsSync(join(packDir, 'resources', 'review', 'SKILL.md')));

result = await call('GET', '/api/state');
const part = result.data.parts.find((p) => p.id === 'review');
check('state 有原文', !!part && part.files[0].text.includes('# 改稿'));

result = await call('POST', '/api/import', { paths: [mcp] });
check('本地 mcp.json 被拒', result.status === 400 && result.data.results[0].issues[0].code === 'ingest-mcp-local');
check('被拒不落盘', !existsSync(join(packDir, 'resources', 'mcp.json')));

result = await call('POST', '/api/add', { kind: 'mcp', from: 'npm:@dougis/markdown-lint-mcp@1.0.5' });
check('npm MCP 走 add', result.status === 200 && result.data.ok);

result = await call('POST', '/api/edit', { part: 'review', file: 'SKILL.md', with: '---\nname: review\n---\n# 改稿\n\n按团队标准逐条对照。\n' });
check('保存覆盖修改', result.status === 200 && result.data.ok);

result = await call('GET', '/api/state');
check('edits 1 条', result.data.edits.length === 1);

result = await call('POST', '/api/needs', { part: 'review', needs: [result.data.parts.find((p) => p.kind === 'mcp').id] });
check('接线', result.status === 200 && result.data.ok);

result = await call('GET', '/api/preview');
check('预览有 instruction', result.data.content.includes('可用的能力'));
check('预览含改后文件', result.data.files.some((f) => f.text.includes('按团队标准逐条对照')));

result = await call('POST', '/api/build', {});
check('构建', result.status === 200 && result.data.ok, JSON.stringify(result.data.issues || []));
check('build/v0 存在', existsSync(join(packDir, 'build', 'v0', 'packhub.yaml')));

result = await call('POST', '/api/ship', { registry });
check('发版', result.status === 200 && result.data.ok, JSON.stringify(result.data.issues || []));
check('索引有 install', !!(result.data.index && result.data.index.install));

server.kill();
rmSync(work, { recursive: true, force: true });
if (failures.length) {
  console.log(`\n不过：${failures.length} 条`);
  process.exit(1);
}
console.log('\n通过：工作台验收 13 步全过');
