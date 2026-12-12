// 工作台启动器：esbuild 打包服务端与编辑器，再起服务。
// 用法：pnpm workbench <pack-dir>
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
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

// server 打成 CJS 后 import.meta.url 失效，RAR 解包用的 wasm 走环境变量传绝对路径。
// 锚定到 workbench 子包的 package.json，确保能从它的 node_modules 解析到 wasm。
const workbenchRequire = createRequire(join(root, 'apps', 'packhub-workbench', 'package.json'));
const env = { ...process.env };
try {
  env.PACKHUB_UNRAR_WASM = workbenchRequire.resolve('node-unrar-js/esm/js/unrar.wasm');
} catch {
  // 没装 RAR 依赖时留空，archive.ts 会在用到 RAR 时给出明确错误；ZIP 不受影响。
}

const child = spawn(process.execPath, [join(outDir, 'server.cjs'), ...process.argv.slice(2)], { stdio: 'inherit', env });
child.on('exit', (code) => process.exit(code ?? 0));
