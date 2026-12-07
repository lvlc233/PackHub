// 工作台启动器：esbuild 打包服务端与编辑器，再起服务。
// 用法：pnpm workbench <pack-dir>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const outDir = join(root, 'dist', 'workbench');
mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [join(root, 'apps', 'packhub-workbench', 'server.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: join(outDir, 'server.cjs'),
  logLevel: 'warning',
});

await build({
  entryPoints: [join(root, 'apps', 'packhub-workbench', 'editor.ts')],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  globalName: 'PackHubEditor',
  target: 'es2020',
  outfile: join(outDir, 'editor.js'),
  logLevel: 'warning',
});

const child = spawn(process.execPath, [join(outDir, 'server.cjs'), ...process.argv.slice(2)], { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
