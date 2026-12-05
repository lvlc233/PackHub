// 单元测试共用工具：模块定位、导出取值、临时目录、环境变量切换。
// 故意不叫 *.test.mjs，node --test 不会把它当测试文件跑。

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const repoRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

/** 按顺序找模块，第一个存在的加载。返回 { mod, picked, candidates }。 */
export async function loadFirst(candidates, { hint = '' } = {}) {
  const tried = [];
  for (const rel of candidates) {
    const abs = path.join(repoRoot, rel);
    tried.push(rel);
    if (!fs.existsSync(abs)) continue;
    try {
      const mod = await import(pathToFileURL(abs).href);
      return { mod, picked: rel, candidates: tried };
    } catch (err) {
      throw new Error(`模块存在但加载失败：${rel}\n${err?.stack || err}`);
    }
  }
  throw new Error(
    `找不到模块：${tried.join(' / ')}${hint ? `\n提示：${hint}` : ''}\n` +
      `（qa 测试按 CONTRACT.md 约定的路径查找；如产品侧换了位置，请通知 qa 更新测试契约。）`
  );
}

/** 从模块里取导出（兼容 CJS 的 default 对象与 ESM 命名导出）。缺失时给出明确的失败消息。 */
export function pick(mod, names, { modulePath = '未知模块', required = true } = {}) {
  const list = Array.isArray(names) ? names : [names];
  for (const name of list) {
    if (mod && mod[name] !== undefined) return mod[name];
    if (mod?.default && mod.default[name] !== undefined) return mod.default[name];
  }
  if (!required) return undefined;
  const found = Object.keys(mod || {})
    .concat(Object.keys(mod?.default || {}))
    .filter((k) => k !== 'default');
  throw new Error(
    `${modulePath} 缺少导出 ${list.join(' / ')}。实际导出：${found.length ? found.join(', ') : '（无）'}\n` +
      `qa 需要这个纯函数级接口才能做单元测试；请补导出，或通知 qa 修改测试契约。`
  );
}

/** 创建一个测试用临时目录，调用方负责清理。 */
export async function tempDir(prefix = 'pal-unit-') {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function cleanup(dir) {
  if (!dir) return;
  await fsp.rm(dir, { recursive: true, force: true });
}

/** 临时设置环境变量，跑完恢复（undefined 表示删除）。 */
export async function withEnv(vars, fn) {
  const saved = new Map();
  for (const [key, value] of Object.entries(vars)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = String(value);
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** 写一个临时文件（自动建目录）。 */
export async function writeTemp(dir, name, content) {
  const file = path.join(dir, name);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, content, 'utf8');
  return file;
}

/**
 * 建一个假 pal：pal.cmd → node fake-pal.mjs，设置 PAL_BIN 后执行 fn；
 * env 里的变量（PAL_FAKE_*）用来切换假 pal 的行为。仅 win32 有效（.cmd 垫片）。
 */
export async function withFakePal(script, env, fn) {
  const dir = await tempDir('pal-fake-');
  try {
    await writeTemp(dir, 'fake-pal.mjs', script);
    const cmd = await writeTemp(dir, 'pal.cmd', `@echo off\r\n"${process.execPath}" "%~dp0fake-pal.mjs" %*\r\n`);
    return await withEnv({ PAL_BIN: cmd, ...env }, () => fn(cmd, dir));
  } finally {
    await cleanup(dir);
  }
}

export function readRepoFile(rel) {
  return fs.readFileSync(path.join(repoRoot, rel), 'utf8');
}
