// 平台事实层：环境变量、可执行入口存在性、链接目标、PATH 查找都集中在这里。
//
// 为什么单独一层：Windows 上“能执行的东西”不都是普通文件——MSIX 执行别名是 reparse point
// （stat 会 EACCES、lstat 看得到、CreateProcess 能起），npm 垫片是 .cmd，PATH 按 PATHEXT 展开。
// 宿主适配器只声明「去哪找、怎么发现的（来源）」，执行与判断走这一套，别在各处复制。

import { lstatSync, readdirSync, readlinkSync, statSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join } from 'node:path';

/** 名字按大小写不敏感读环境变量：Windows 的 process.env 就是，测试给的对象照同一套规则。 */
export function envValue(env: Record<string, string | undefined>, name: string): string | undefined {
  const direct = env[name];
  if (direct !== undefined) return direct;
  const upper = name.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper) return value;
  }
  return undefined;
}

/**
 * 入口在不在磁盘上：stat 成功算存在；MSIX 执行别名（WindowsApps 下的 reparse point）
 * 目标是受保护目录，stat / existsSync 会 EACCES，退回 lstat 看目录项。
 */
export function existsOnDisk(file: string): boolean {
  try {
    statSync(file);
    return true;
  } catch {
    try {
      lstatSync(file);
      return true;
    } catch {
      return false;
    }
  }
}

/** 读目录直接子项；读不了（不存在 / 无权限）返回空数组。 */
export function readDirectory(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** 读链接 / reparse point 的目标；不是链接或读不了返回 undefined。 */
export function readLinkTarget(file: string): string | undefined {
  try {
    return readlinkSync(file);
  } catch {
    return undefined;
  }
}

/**
 * 平台库存（inventory）解析应用身份时拿到的本机事实（真实 fs；测试可注入同形状对象）。
 * 只提供原始事实（环境、目录项、链接目标），不包含任何宿主知识。
 */
export interface InventoryContext {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  home: string;
  readDir(dir: string): string[];
  readLink(file: string): string | undefined;
}

/** 真实 fs 的库存上下文；测试可自建同形状对象或用 opts 覆盖环境/平台。 */
export function inventoryContext(
  opts: { env?: Record<string, string | undefined>; platform?: NodeJS.Platform; home?: string } = {},
): InventoryContext {
  return {
    env: opts.env ?? process.env,
    platform: opts.platform ?? process.platform,
    home: opts.home ?? '',
    readDir: readDirectory,
    readLink: readLinkTarget,
  };
}

const WINDOWS_EXTS = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
  .split(';')
  .map((ext) => ext.trim().toLowerCase())
  .filter(Boolean);

/** 可执行文件判定：目录不行；非 Windows 还要求可执行位；reparse point / symlink 按其本身算。 */
function executableEntry(file: string): boolean {
  try {
    const stat = statSync(file);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32' && (stat.mode & 0o111) === 0) return false;
    return true;
  } catch {
    try {
      const stat = lstatSync(file);
      return stat.isFile() || stat.isSymbolicLink();
    } catch {
      return false;
    }
  }
}

/** 在 PATH 里找一个可执行文件；Windows 按 PATHEXT 展开。不调用 shell，不猜。 */
export function whichSync(command: string): string | undefined {
  const candidates: string[] = [];
  const hasSep = command.includes('/') || command.includes('\\');
  if (isAbsolute(command) || hasSep) {
    candidates.push(command);
  } else {
    const path = process.env.PATH ?? '';
    for (const dir of path.split(delimiter)) {
      if (!dir) continue;
      candidates.push(join(dir, command));
    }
  }
  // Windows 上同名文件可能同时有 .cmd 垫片和无扩展名的 bash 壳；先认 PATHEXT 里的可执行形式
  const exts = process.platform === 'win32' && extname(command) === '' ? [...WINDOWS_EXTS, ''] : [''];
  for (const candidate of candidates) {
    for (const ext of exts) {
      const file = candidate + ext;
      if (executableEntry(file)) return file;
    }
  }
  return undefined;
}
