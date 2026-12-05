// 语法自检：遍历仓库内的 .js / .mjs，逐个跑 `node --check`（CONTRACT §7.1）。
// 渲染进程、test/unit、build/*.mjs 是 ES modules，用 `node --input-type=module --check`（内容走 stdin）；
// 其余 .js 是 CommonJS，用 `node --check <file>`。
//
// 用法：npm run check:syntax   （或 node build/check-syntax.mjs）
// 排除：node_modules、dist、tmp、.git。
// 退出码 0 = 全部通过；1 = 有文件语法错误。

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const SKIP_DIRS = new Set(['node_modules', 'dist', 'tmp', '.git']);

function collect(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collect(path.join(dir, entry.name), out);
    } else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.mjs'))) {
      out.push(path.join(dir, entry.name));
    }
  }
}

function asModule(rel) {
  return rel.endsWith('.mjs') || rel.startsWith('renderer/') || rel.startsWith('test/unit/');
}

const files = [];
collect(ROOT, files);
files.sort();

let failed = 0;
for (const file of files) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const result = asModule(rel)
    ? spawnSync(process.execPath, ['--input-type=module', '--check'], {
        input: readFileSync(file),
        encoding: 'utf8',
      })
    : spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status === 0) {
    console.log(`ok   ${rel}`);
  } else {
    failed += 1;
    console.error(`FAIL ${rel}`);
    const detail = String(result.stderr || result.error?.message || '').trim();
    if (detail) console.error(detail);
  }
}

console.log(`\n${files.length - failed}/${files.length} passed`);
process.exit(failed === 0 ? 0 : 1);
