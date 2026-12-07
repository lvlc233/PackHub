// 作者面门禁（G3）：旧作者命令必须真的消失；新命令必须在帮助里。
// 这是 gate1–5 的可执行版：删除前计数冻结在 tmp/rebuild/10-g2-architecture.md，
// 删除后这里要求全部为 0；任何一条不过就退 1。

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const failures = [];

function read(rel) {
  return readFileSync(join(root, rel), 'utf8');
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(relative(root, full).split('\\').join('/'));
  }
  return out;
}

// gate1：subCommands 里不能有旧作者命令（裸标识符）
const cli = read('apps/local/src/cli.ts');
const bareOld = [...cli.matchAll(/^\s+(init|plan|lock|pack|publish|resource),/gm)].map((m) => m[1]);
if (bareOld.length > 0) failures.push(`gate1 cli.ts 仍注册旧命令：${bareOld.join('、')}`);

// gate2：不能再 import 已删的命令文件
const sourceFiles = walk(join(root, 'apps/local/src'));
for (const file of sourceFiles) {
  const text = read(file);
  const hit = text.match(/commands\/(plan-install|pack|misc)\.ts/);
  if (hit) failures.push(`gate2 ${file} 仍 import ${hit[1]}`);
}

// gate3：文档里不能出现旧命令的写法
const docFiles = ['README.md', ...walk(join(root, 'docs')).filter((f) => f.endsWith('.md'))];
const oldVerbs = /packhub (init|plan|lock|pack|publish|resource|verify)\b/;
for (const file of docFiles) {
  if (oldVerbs.test(read(file))) failures.push(`gate3 ${file} 仍写旧命令（packhub <旧动词>）`);
}

// gate4：apps/local 的测试里不能再调用包模式 verify（verify-sig 不算）
for (const file of walk(join(root, 'apps/local/test'))) {
  if (!file.endsWith('.test.ts')) continue;
  const text = read(file);
  if (/run\(\['verify'|args: \(?\w*\)? => \['verify'/.test(text)) failures.push(`gate4 ${file} 仍调用 packhub verify`);
}

// gate5：内核 / runtime / registry / trust-auth 的提示不能再指向 packhub lock
for (const file of [
  ...walk(join(root, 'packages/kernel/src')),
  ...walk(join(root, 'packages/runtime/src')),
  ...walk(join(root, 'packages/registry/src')),
  'apps/local/src/commands/trust-auth.ts',
]) {
  if (read(file).includes('packhub lock')) failures.push(`gate5 ${file} 仍提示 packhub lock`);
}

// gate5b：UI / 脚本里也不能出现旧作者命令（studio / pal-desktop / scripts）
for (const file of [
  ...walk(join(root, 'apps/packhub-studio/app')),
  ...walk(join(root, 'apps/pal-desktop/renderer')),
  ...walk(join(root, 'apps/pal-desktop/services')),
  ...walk(join(root, 'scripts')).filter((f) => f.endsWith('.mjs') && f !== 'scripts/check-author-surface.mjs'),
]) {
  if (oldVerbs.test(read(file))) failures.push(`gate5b ${file} 仍写旧作者命令`);
}

// gate5c：Studio 的导出必须是新作者格式，不能再造 preview 格式或假回执
const studio = read('apps/packhub-studio/app/app.js');
if (!studio.includes('packhub.dev/author/v0')) failures.push('gate5c Studio 导出不是 packhub.dev/author/v0 意图');
for (const lie of ['studio-preview/v0', 'index.json 已更新', 'trust = verified']) {
  if (studio.includes(lie)) failures.push(`gate5c Studio 仍有假回执/旧格式：${lie}`);
}

// gate6：帮助里必须是新命令面
const help = execFileSync(process.execPath, ['--experimental-strip-types', 'apps/local/src/bin.ts', '--help'], {
  cwd: root,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
});
for (const name of ['new', 'add', 'wire', 'explain', 'check', 'build', 'ship', 'import', 'diff']) {
  if (!new RegExp(`\\b${name}\\b`).test(help)) failures.push(`gate6 帮助里没有新命令 ${name}`);
}
for (const name of ['init', 'lock', 'publish', 'resource']) {
  if (new RegExp(`^\\s+${name}\\s`, 'm').test(help)) failures.push(`gate6 帮助里仍有旧命令 ${name}`);
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`x ${failure}`);
  process.exit(1);
}
console.log('author surface: 旧作者命令已清零，新命令面完整');


