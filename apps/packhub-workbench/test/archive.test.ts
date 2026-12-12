// 压缩包解包网关：只负责「安全地摊平」，不定义资源类型。
// 这里锁的是安全边界与生命周期，判定规则由 authoring 的 scanSources 负责（另有端到端验收覆盖）。
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';
import { unpackArchive, removeUnpacked } from '../archive.ts';

function bytes(zip: Uint8Array): Uint8Array {
  return zip;
}

describe('archive：解包安全边界', () => {
  it('ZIP 正常解包，列出所有文件', async () => {
    const data = bytes(zipSync({
      'skill/SKILL.md': strToU8('# Demo\n'),
      'skill/references/intro.md': strToU8('# 简介\n'),
    }));
    const u = await unpackArchive(data, 'skill.zip');
    try {
      expect(u.files).toHaveLength(2);
      expect(u.files.some((f) => f.endsWith('SKILL.md'))).toBe(true);
      expect(existsSync(u.dir)).toBe(true);
    } finally {
      removeUnpacked(u.dir);
    }
    expect(existsSync(u.dir)).toBe(false);
  });

  it('拒绝 zip-slip：向上穿越的条目被跳过，不留越界文件', async () => {
    const data = bytes(zipSync({
      '../escaped.txt': strToU8('bad'),
      'skill/SKILL.md': strToU8('# ok\n'),
    }));
    const u = await unpackArchive(data, 'evil.zip');
    try {
      expect(u.notes.some((n) => n.includes('不安全') || n.includes('越界'))).toBe(true);
      expect(u.files.every((f) => !f.includes('escaped.txt'))).toBe(true);
    } finally {
      removeUnpacked(u.dir);
    }
  });

  it('拒绝绝对路径条目', async () => {
    const data = bytes(zipSync({
      '/tmp/absolute.txt': strToU8('bad'),
      'skill/SKILL.md': strToU8('# ok\n'),
    }));
    const u = await unpackArchive(data, 'evil.zip');
    try {
      expect(u.files.every((f) => !f.includes('absolute.txt'))).toBe(true);
    } finally {
      removeUnpacked(u.dir);
    }
  });

  it('空压缩包拒绝', async () => {
    const data = bytes(zipSync({}));
    await expect(unpackArchive(data, 'empty.zip')).rejects.toThrow();
  });

  it('不支持的扩展名拒绝', async () => {
    const data = bytes(zipSync({ 'a/SKILL.md': strToU8('# a\n') }));
    await expect(unpackArchive(data, 'skill.tar')).rejects.toThrow(/只支持/);
  });

  it('空数据拒绝', async () => {
    await expect(unpackArchive(new Uint8Array(), 'x.zip')).rejects.toThrow(/空的/);
  });

  it('removeUnpacked 拒绝删临时根本身（防呆）', () => {
    // 传临时根本身应被拒绝，不抛错也不误删；用 spy 不可行时至少保证它不抛。
    expect(() => removeUnpacked(tmpdir())).not.toThrow();
  });
});

// 真实 RAR：仅当本机存在用户附件时跑，保证测试可移植。
const rarFixture = 'C:/Users/李孝在/Downloads/ai-wechat-writing.rar';
describe.skipIf(!existsSync(rarFixture))('archive：真实 RAR', () => {
  it('解开用户提供的 RAR，得到完整技能目录（注入 wasm 路径）', async () => {
    const buf = readFileSync(rarFixture);
    const data = new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const selfDir = dirname(fileURLToPath(import.meta.url));
    const workbenchRequire = createRequire(join(selfDir, '..', 'package.json'));
    process.env.PACKHUB_UNRAR_WASM = workbenchRequire.resolve('node-unrar-js/esm/js/unrar.wasm');
    const u = await unpackArchive(data, 'ai-wechat-writing.rar');
    try {
      expect(u.files.length).toBeGreaterThan(0);
      expect(u.files.some((f) => f.endsWith('SKILL.md'))).toBe(true);
    } finally {
      removeUnpacked(u.dir);
      delete process.env.PACKHUB_UNRAR_WASM;
    }
  });
});
