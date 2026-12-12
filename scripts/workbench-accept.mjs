// 工作台验收（G2 v1）：起临时包 → 起服务 → 按文件夹工作台的 9 步跑 API → 断言 → 清理。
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

const server = spawn(process.execPath, ['scripts/workbench.mjs', packDir], {
  cwd: root,
  env: { ...process.env, PACKHUB_STUDIO_STATE: join(work, 'studio.json') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let url = '';
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('服务 25s 内没起来')), 25000);
  server.stdout.on('data', (chunk) => {
    const hit = /http:\/\/127\.0\.0\.1:\d+\//.exec(String(chunk));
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

let result = await call('GET', '/api/tree');
check('树有 pack.yaml', result.status === 200 && result.data.nodes.some((n) => n.path === 'pack.yaml'));

result = await call('POST', '/api/fs/mkdir', { path: 'resources/skills/foo' });
check('建目录', result.status === 200 && result.data.ok);

result = await call('POST', '/api/fs/write', { path: 'resources/skills/foo/SKILL.md', text: '---\nname: foo\n---\n# Foo\n' });
check('新建技能文件', result.status === 200 && result.data.ok, JSON.stringify(result.data));
check('自动登记部件', result.data.role === 'skill' && result.data.partId === 'foo', JSON.stringify(result.data));

result = await call('GET', '/api/state');
const foo = result.data.parts.find((p) => p.id === 'foo');
check('state 有 foo skill', !!foo && foo.kind === 'skill');
check('新建默认 direct', !!foo && foo.mode === 'direct', foo && foo.mode);

result = await call('GET', '/api/file?path=resources/skills/foo/SKILL.md');
check('文件已写盘', result.status === 200 && result.data.text.includes('# Foo'));

result = await call('POST', '/api/import', { paths: [join(root, 'test', 'fixtures', 'workbench', 'skill')] });
check('导入上游技能', result.status === 200 && result.data.results[0].ok, JSON.stringify(result.data));
const importedOriginal = readFileSync(join(packDir, 'resources', 'skills', 'review', 'SKILL.md'), 'utf8');
result = await call('POST', '/api/edit', { part: 'review', file: 'SKILL.md', with: '---\nname: review\n---\n# 改稿\n\n改过。\n' });
check('叠加修改', result.status === 200 && result.data.ok, JSON.stringify(result.data));
check('导入默认 overlay', readFileSync(join(packDir, 'resources', 'skills', 'review', 'SKILL.md'), 'utf8') === importedOriginal);
result = await call('GET', '/api/state');
check('edits 1 条', result.data.edits.some((e) => e.part === 'review'));

result = await call('POST', '/api/fs/write', { path: 'resources/mcp.json', text: '{"mcpServers":{}}\n' });
check('本地 mcp.json 是 config', result.data.role === 'config' && result.data.partId === 'mcp');
result = await call('POST', '/api/build', {});
check('build 通过', result.status === 200 && result.data.ok, JSON.stringify(result.data.issues || []));

result = await call('POST', '/api/remotes/add', { kind: 'mcp', from: 'npm:@dougis/markdown-lint-mcp@1.0.5' });
check('加外部资源', result.status === 200 && result.data.ok, JSON.stringify(result.data));
result = await call('GET', '/api/state');
const remote = result.data.remotes.find((r) => r.from.startsWith('npm:'));
check('外部资源在 state', !!remote);
result = await call('POST', '/api/remotes/delete', { id: remote.id });
check('删外部资源', result.status === 200 && result.data.ok);

result = await call('POST', '/api/fs/write', { path: 'resources/skills/bar/SKILL.md', text: '---\nname: bar\n---\n# Bar\n' });
check('新建第二个技能', result.status === 200 && result.data.partId === 'bar');
result = await call('POST', '/api/fs/write', { path: 'resources/skills/bar/SKILL.md', text: '---\nname: bar\n---\n# Bar 2\n' });
check('直接改写盘', readFileSync(join(packDir, 'resources', 'skills', 'bar', 'SKILL.md'), 'utf8').includes('Bar 2'));

await call('POST', '/api/fs/mkdir', { path: 'resources/skills/cmd' });
await call('POST', '/api/fs/write', { path: 'resources/skills/cmd/package.json', text: JSON.stringify({ name: 'cmd', bin: { run: 'index.mjs' } }) });
result = await call('POST', '/api/fs/write', { path: 'resources/skills/cmd/index.mjs', text: 'console.log(1)\n' });
check('command 推导', result.status === 200 && result.data.role === 'command', JSON.stringify(result.data));

result = await call('GET', '/api/preview');
check('预览有 instruction', result.data.content.includes('可用的能力'));
check('预览含改后文件', result.data.files.some((f) => f.text.includes('改过')));

result = await call('POST', '/api/build', {});
check('最终 build', result.status === 200 && result.data.ok);
result = await call('POST', '/api/ship', { registry });
check('发版', result.status === 200 && result.data.ok, JSON.stringify(result.data.issues || []));
check('索引有 install', !!(result.data.index && result.data.index.install));

// 删除整合包：先看体量，再删目录；不在工作台里的路径必须拒绝
result = await call('GET', `/api/packs/inspect?dir=${encodeURIComponent(packDir)}`);
check('删除前 inspect 有内容', result.status === 200 && result.data.ok && result.data.pack.files > 0, JSON.stringify(result.data));
result = await call('POST', '/api/packs/delete', { dir: join(work, 'never-opened') });
check('拒绝删除没打开过的目录', result.status === 403, JSON.stringify(result.data));
result = await call('POST', '/api/packs/delete', { dir: packDir });
check('删除整合包', result.status === 200 && result.data.ok, JSON.stringify(result.data));
check('包目录已删除', !existsSync(packDir));
result = await call('GET', '/api/state');
check('删除后 state 报缺', result.data.ok === false && result.data.code === 'pack-missing');
result = await call('GET', '/api/packs');
check('最近列表不再有它', !result.data.packs.some((p) => p.dir === packDir) && result.data.current === '');

result = await call('POST', '/api/packs/create', {});
check('一键新建（不问名字）', result.status === 200 && String(result.data.name).endsWith('/untitled-1'), JSON.stringify(result.data));
check('新建目录存在', existsSync(result.data.dir));
const createdPack = readFileSync(join(result.data.dir, 'pack.yaml'), 'utf8');
check('新包没有把演示句写成 about', !createdPack.includes('一句话说清') && !/^about:/m.test(createdPack));

// 客户端静态约定：建议值（不是用户内容）必须显式标记，聚焦时整段选中，输入即替换。
const client = readFileSync(join(root, 'apps', 'packhub-workbench', 'app', 'app.js'), 'utf8');
check('新建路径标记为建议值', /id="new-path"[^>]*data-suggestion/.test(client));
check('发布版本标记为建议值', /id="ship-version"[^>]*data-suggestion/.test(client));
check('建议值聚焦即全选', client.includes("addEventListener('focusin'") && client.includes(".matches?.('input[data-suggestion], textarea[data-suggestion]')") && client.includes('.select()'));
check('默认标题是建议值、用户标题是真值', client.includes('const suggestedTitle = isTitle &&') && client.includes("suggestedTitle ? 'data-suggestion' : ''"));

server.kill();
rmSync(work, { recursive: true, force: true });
if (failures.length) {
  console.log(`\n不过：${failures.length} 条`);
  process.exit(1);
}
console.log('\n通过：文件夹工作台验收全过');
