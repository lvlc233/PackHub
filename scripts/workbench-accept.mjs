// 工作台验收（G2 v1）：起临时包 → 起服务 → 按文件夹工作台的 9 步跑 API → 断言 → 清理。
// 用法：node scripts/workbench-accept.mjs
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'packhub-workbench-accept-'));
const packDir = join(work, 'pack');
const registry = join(work, 'registry');
const privateRegistry = join(work, 'private-registry');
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
  env: { ...process.env, PACKHUB_HOME: join(work, 'home'), PACKHUB_STUDIO_STATE: join(work, 'studio.json'), PACKHUB_LIBRARY: join(work, 'library'), PACKHUB_IMPORTS_ROOT: join(work, 'imports') },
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
result = await call('GET', '/api/library');
check('包内路径导入同步进资源库', result.status === 200 && result.data.items.some((i) => i.kind === 'skill' && i.id === 'review'), JSON.stringify(result.data.items?.map((i) => i.id)));
check('资源库显示被当前包使用', result.data.items.find((i) => i.id === 'review')?.usedBy?.some((p) => p.name === 'acme/accept'));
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
result = await call('GET', `/api/registry?registry=${encodeURIComponent(registry)}`);
check('仓库页接口可读公开仓库', result.status === 200 && result.data.visibility === 'public' && result.data.entries.some((p) => p.name === 'acme/accept' && p.install), JSON.stringify(result.data.entries?.map((p) => p.name)));

// 私有仓库：同一套 build → ship 链路，私有包应先声明仓库类型，再入私有索引。
result = await call('POST', '/api/meta', { version: '0.1.1', visibility: 'private' });
check('发版信息可写 private', result.status === 200 && result.data.ok);
result = await call('POST', '/api/build', {});
check('私有包构建', result.status === 200 && result.data.ok, JSON.stringify(result.data.issues || []));
result = await call('POST', '/api/ship', { registry: privateRegistry, registryKind: 'private' });
check('私有包发到私有仓库', result.status === 200 && result.data.ok, JSON.stringify(result.data.issues || []));
check('私有仓库写入策略声明', existsSync(join(privateRegistry, '.packhub-registry.json')));
const privateIndex = JSON.parse(readFileSync(join(privateRegistry, 'index.json'), 'utf8'));
check('私有仓库索引收 private 并写 visibility', privateIndex.packs.some((p) => p.name === 'acme/accept' && p.visibility === 'private'), JSON.stringify(privateIndex.packs));
result = await call('GET', `/api/registry?registry=${encodeURIComponent(privateRegistry)}`);
check('仓库页接口可读私有仓库', result.status === 200 && result.data.visibility === 'private' && result.data.entries.some((p) => p.name === 'acme/accept' && p.visibility === 'private' && p.install), JSON.stringify(result.data.entries?.map((p) => `${p.name}:${p.visibility}`)));

// 本地仓库登记到共享配置：工作台与 PAL 通过 ~/.packhub/config.json 解耦，互不驱动。
result = await call('POST', '/api/registry/register', { path: privateRegistry, kind: 'private', name: 'accept-local', setDefault: true });
check('登记本地仓库', result.status === 200 && result.data.name === 'accept-local' && result.data.visibility === 'private', JSON.stringify(result.data));
const sharedConfig = join(work, 'home', 'config.json');
check('共享配置写在 PACKHUB_HOME', existsSync(sharedConfig));
const sharedCfg = JSON.parse(readFileSync(sharedConfig, 'utf8'));
check('共享配置按名字登记并设默认', sharedCfg.registries?.some((r) => r.name === 'accept-local' && r.mode === 'local' && r.visibility === 'private') && sharedCfg.defaultRegistry === 'accept-local', JSON.stringify(sharedCfg));
result = await call('GET', '/api/registry/configured');
check('工作台能发现已配置仓库', result.status === 200 && result.data.registries.some((r) => r.name === 'accept-local' && r.default), JSON.stringify(result.data.registries));

// 压缩包导入：现场造一个最小 skill ZIP，走完整 preview → import → 落盘链路。
// 用 fflate 在内存里 zip，测试不依赖用户机器上的附件，也不写临时文件。
const workbenchRequire = createRequire(join(root, 'apps', 'packhub-workbench', 'package.json'));
const { zipSync, strToU8 } = workbenchRequire('fflate');
const skillZip = zipSync({
  'demo-skill/SKILL.md': strToU8('---\nname: demo-skill\ndescription: 验收用的最小技能。\n---\n\n# Demo\n'),
  'demo-skill/references/intro.md': strToU8('# 简介\n'),
});
let b64 = '';
for (const byte of skillZip) b64 += String.fromCharCode(byte);
b64 = Buffer.from(b64, 'binary').toString('base64');
result = await call('POST', '/api/archive/preview', { name: 'demo-skill.zip', data: b64 });
check('压缩包 preview 识别为 skill', result.status === 200 && result.data.ok && result.data.candidates.some((c) => c.kind === 'skill'), JSON.stringify(result.data.issues || []));
const arcToken = result.data.token;
check('preview 给出会话 token 与文件名', !!arcToken && result.data.name === 'demo-skill.zip');
result = await call('POST', '/api/archive/import', { token: arcToken, picks: [0] });
check('压缩包 import 落盘', result.status === 200 && result.data.ok && result.data.applied.includes('demo-skill'), JSON.stringify(result.data));
check('导入的技能文件真实存在', existsSync(join(packDir, 'resources', 'skills', 'demo-skill', 'SKILL.md')));
result = await call('GET', '/api/library');
check('压缩包导入同步进资源库', result.status === 200 && result.data.items.some((i) => i.kind === 'skill' && i.id === 'demo-skill'), JSON.stringify(result.data.items?.map((i) => i.id)));
check('资源库里保留了压缩包来源', String(result.data.items.find((i) => i.id === 'demo-skill')?.source || '').includes('demo-skill.zip'));
result = await call('POST', '/api/archive/import', { token: arcToken, picks: [0] });
check('用过的 token 立即失效', result.status === 410 && result.data.issues?.[0]?.code === 'archive-expired');

// cancel 清理临时目录：preview 后取消，再次使用应 410。
result = await call('POST', '/api/archive/preview', { name: 'demo-skill.zip', data: b64 });
const cancelToken = result.data.token;
result = await call('POST', '/api/archive/cancel', { token: cancelToken });
check('取消压缩包预览', result.status === 200 && result.data.ok);
result = await call('POST', '/api/archive/import', { token: cancelToken, picks: [0] });
check('取消后的 token 失效', result.status === 410);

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

// 客户端静态约定：三入口共用同一卡片、拖入文件走 archive 预览、候选可勾选。
check('共享导入卡片存在', client.includes('function importCard(') && (client.match(/importCard\(/g) || []).length >= 3);
check('拖放文件走压缩包预览', client.includes('event.dataTransfer?.files') && client.includes("dropArchive(") && client.includes('/api/archive/preview'));
check('候选可勾选后统一导入', client.includes('data-import-pick') && client.includes('picks: d.picks'));
check('导入到包后留在包页并选中部件，不跳资源库', /S\.page = 'edit'; S\.fromHome = false;\s*\n\s*S\.selectedPart = id;/.test(client) && client.includes("d.target === 'library'") && client.includes('S.highlightLib = part ?'));
check('导入卡片说明会同步资源库', client.includes('先入资源库，再用进这个包') && client.includes('已同步资源库'));
check('发布面板有仓库类型', client.includes('id="ship-registry-kind"') && client.includes('私有仓库（可收 private）'));
check('发布请求带仓库类型', client.includes('registry, registryKind'));

// 客户端静态约定：首页有仓库入口，仓库页是独立只读视图。
check('首页有仓库入口', client.includes('data-home-registry'));
check('仓库页走独立路由', client.includes("if (segments[0] === 'registry')") && client.includes("S.page === 'registry'"));
check('仓库页显示 install、版本与证据', client.includes('function registryInstall(') && client.includes('data-reg-copy') && client.includes('这份证据说明什么'));
check('私有仓库 install 带 index', client.includes('--index'));
check('私有仓库发布提示也带 index', client.includes('function withRegistryIndex(') && client.includes('withRegistryIndex(data.index.install, registryKind, registry)'));
check('仓库页可添加本地仓库', client.includes('data-reg-setup-open') && client.includes('/api/registry/register'));
// 档案视图：围着一个当前仓库，类型是属性；配置表单不预填、不预勾；空态给发布动作。
check('仓库页是单仓库档案视图', client.includes('function registryDossier(') && client.includes('id="registry-current"') && !client.includes('data-reg-kind'));
check('仓库名与类型不预填', client.includes('placeholder="例如 my-packs"') && client.includes('<option value="">请选择类型</option>') && !client.includes('value="${esc(suggestedName)}"'));
check('默认仓库不预勾', /id="reg-setup-default"\s*\/?>/.test(client) && !client.includes('configs.every((r) => !r.default)'));
check('空仓库引导去发布', client.includes('data-reg-publish') && !client.includes('工作副本排练通过'));
check('浮层用实际高度定位不截断', client.includes('const height = el.offsetHeight'));
check('发布面板可选已配置仓库', client.includes('id="ship-registry-configured"'));

// 整包导入：作者目录 / 资源文件夹 / .phub 三种形态，复制进工作台包区，源不动。
const importRoot = join(work, 'imports');
const sourcePack = join(work, 'source-author-pack');
mkdirSync(join(sourcePack, 'resources', 'skills', 'from-ai'), { recursive: true });
writeFileSync(join(sourcePack, 'pack.yaml'), ['apiVersion: packhub.dev/author/v0', 'pack:', '  name: other/ai-pack', '  version: 0.1.0', '  title: 外部 AI 做的包', '  visibility: private', 'parts:', '  - id: from-ai', '    kind: skill', '    from: ./resources/skills/from-ai', ''].join('\n'));
writeFileSync(join(sourcePack, 'resources', 'skills', 'from-ai', 'SKILL.md'), '---\nname: from-ai\ndescription: 来自外部 AI\n---\n# 外部技能\n');
result = await call('POST', '/api/packs/import/preview', { path: sourcePack });
check('整包预览识别作者目录', result.status === 200 && result.data.kind === 'author' && result.data.name === 'other/ai-pack', JSON.stringify(result.data));
result = await call('POST', '/api/packs/import', { path: sourcePack });
check('作者目录导入为副本', result.status === 200 && result.data.ok && result.data.kind === 'author' && existsSync(join(result.data.dir, 'pack.yaml')), JSON.stringify(result.data));
check('导入落在工作台包区', result.data.dir.startsWith(importRoot), result.data.dir);
check('来源目录没有被改动', existsSync(join(sourcePack, 'pack.yaml')));
check('导入后可打开', result.data.current === result.data.dir && existsSync(join(result.data.dir, 'resources', 'skills', 'from-ai', 'SKILL.md')));

// 导入两次不覆盖：第二次生成 -2 目录。
const again = await call('POST', '/api/packs/import', { path: sourcePack });
check('同名导入不覆盖', again.status === 200 && again.data.dir !== result.data.dir && again.data.dir.endsWith('-2'), again.data.dir);

// 普通资源文件夹：新建包并识别资源。
const looseDir = join(work, 'loose-skills');
mkdirSync(join(looseDir, 'notes'), { recursive: true });
writeFileSync(join(looseDir, 'notes', 'SKILL.md'), '---\nname: notes\ndescription: 随手记\n---\n# 笔记\n');
result = await call('POST', '/api/packs/import', { path: looseDir });
check('资源文件夹导入成新包', result.status === 200 && result.data.ok && result.data.kind === 'folder' && result.data.applied.includes('notes'), JSON.stringify(result.data));

// .phub：走现成的 importV0 反向转换，能表达的还原，不能的显式回报。
const phubSource = join(registry, 'packs', 'acme', 'accept', '0.1.0.phub');
check('发版留下了 .phub 归档', existsSync(phubSource), phubSource);
result = await call('POST', '/api/packs/import', { path: phubSource });
check('.phub 导入还原为可编辑包', result.status === 200 && result.data.ok && result.data.kind === 'archive' && existsSync(join(result.data.dir, 'pack.yaml')), JSON.stringify(result.data));

check('首页有导入包入口', client.includes('data-pack-import-open') && client.includes('/api/packs/import/preview') && client.includes('/api/packs/import'));
check('导入先识别再确认', client.includes('data-pack-import-identify') && client.includes('data-pack-import-go'));
check('导入说明会复制不移动来源', client.includes('工作台会复制一份到自己的包区，原来的文件不动'));

const serverSource = readFileSync(join(root, 'apps', 'packhub-workbench', 'server.ts'), 'utf8');
check('启动回填包内已有资源到资源库', serverSource.includes('for (const dir of [packDir, ...readRecents()]) backfillPackIntoLibrary(dir);'));
check('包内导入走资源库中转', (serverSource.match(/importIntoPackViaLibrary\(/g) || []).length >= 3);
check('npm CLI 识别为命令部件', serverSource.includes("path.startsWith('npm:')") && serverSource.includes('inspectNpmCli(') && client.includes("d.notes = hit.notes || []"));

server.kill();
rmSync(work, { recursive: true, force: true });
if (failures.length) {
  console.log(`\n不过：${failures.length} 条`);
  process.exit(1);
}
console.log('\n通过：文件夹工作台验收全过');
