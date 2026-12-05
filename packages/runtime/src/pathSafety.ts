import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

/**
 * 取 path 的真实路径：向上找到最近一个存在的祖先做 `fs.realpathSync`，
 * 不存在的尾段按原样拼回。整条路径都不存在时返回空串。
 */
function realPathWithTail(path: string): string {
  const tail: string[] = [];
  let current = path;
  for (;;) {
    if (existsSync(current)) {
      const real = realpathSync(current);
      return tail.length === 0 ? real : join(real, ...tail.slice().reverse());
    }
    const parent = dirname(current);
    if (parent === current) return '';
    tail.push(basename(current));
    current = parent;
  }
}

/** Windows 的文件系统大小写不敏感：比较前统一小写。 */
function comparable(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

function within(base: string, target: string): boolean {
  const b = comparable(base);
  const t = comparable(target);
  return t === b || t.startsWith(b + sep);
}

/**
 * 把 relPath 解析到 root 之内，越界抛错。
 *
 * install 的写入面与 verify 的读取面共用这一条规则：
 * 1. 先把 relPath 字符串解析到 root 下，`..` 这类纯字符串越界直接拒绝。
 * 2. 再对 root 与目标各取真实路径（最近存在祖先 realpath + 不存在的尾段）比较。
 *    只做字符串前缀查不出「root 里的符号链接指向 root 外」——写入会落到根外。
 * 3. root 本身不存在（或取不到真实路径）时没有可比对的基准，退回第 1 步的字符串比较。
 *
 * 返回值仍是第 1 步解析出的路径，不改调用方拿到的形状；`relPath` 为空或 `.` 时等于 base 本身。
 */
export function resolveWithin(root: string, relPath: string): string {
  const base = resolve(root);
  const target = resolve(base, relPath);
  const stringWithin = target === base || target.startsWith(base + sep);
  if (!stringWithin) {
    throw new Error(`路径越界：${relPath}`);
  }
  if (!existsSync(base)) return target;

  let realBase: string;
  try {
    realBase = realpathSync(base);
  } catch {
    return target;
  }
  const realTarget = realPathWithTail(target);
  if (!realTarget) return target;
  if (within(realBase, realTarget)) return target;
  throw new Error(`路径越界：${relPath}`);
}
