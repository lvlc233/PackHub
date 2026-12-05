import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveWithin } from '../src/pathSafety.ts';

let work = '';
let root = '';
let outside = '';
let linked = false;

/** Windows 建目录符号链接要特权；退回 junction 仍是一条指向根外的链接。 */
function linkDir(target: string, linkPath: string): void {
  try {
    symlinkSync(target, linkPath, 'dir');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EPERM') {
      symlinkSync(target, linkPath, 'junction');
      return;
    }
    throw err;
  }
}

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'packhub-safety-'));
  root = join(work, 'root');
  outside = join(work, 'outside');
  mkdirSync(join(root, 'a'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(root, 'plain.txt'), 'x');
  try {
    linkDir(outside, join(root, 'link'));
    linked = true;
  } catch {
    linked = false;
  }
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('resolveWithin', () => {
  it('root 内普通路径放行', () => {
    expect(resolveWithin(root, 'plain.txt')).toBe(join(root, 'plain.txt'));
  });

  it('父目录存在、目标文件不存在的新建路径放行', () => {
    expect(resolveWithin(root, 'a/b')).toBe(join(root, 'a', 'b'));
  });

  it('不存在的深层路径放行', () => {
    expect(resolveWithin(root, 'x/y/z.txt')).toBe(join(root, 'x', 'y', 'z.txt'));
  });

  it('符号链接指向 root 外时报路径越界', () => {
    expect(linked).toBe(true);
    expect(() => resolveWithin(root, 'link/x')).toThrow(/路径越界/);
  });

  it('符号链接本身也指向 root 外，同样越界', () => {
    expect(linked).toBe(true);
    expect(() => resolveWithin(root, 'link')).toThrow(/路径越界/);
  });

  it('root 不存在时退回字符串比较：越界仍报错', () => {
    const missingRoot = join(work, 'no-such-root');
    expect(() => resolveWithin(missingRoot, '../escape')).toThrow(/路径越界/);
  });

  it('root 不存在时退回字符串比较：根内路径放行', () => {
    const missingRoot = join(work, 'no-such-root');
    expect(resolveWithin(missingRoot, 'a/b')).toBe(resolve(missingRoot, 'a/b'));
  });
});
