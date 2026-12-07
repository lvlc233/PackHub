// 工作台启动器：先 esbuild 打包服务端（TS → 单文件 CJS），再用当前 Node 起服务。
// 用法：pnpm workbench <pack-dir>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(root, 'dist', 'workbench', 'server.cjs');
mkdirSync(dirname(out), { recursive: true });

await build({
  entryPoints: [join(root, 'apps', 'packhub-workbench', 'server.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: out,
  logLevel: 'warning',
});

const child = spawn(process.execPath, [out, ...process.argv.slice(2)], { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
