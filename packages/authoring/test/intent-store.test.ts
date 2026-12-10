import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { updateIntent } from '../src/intent-store.ts';
import { loadIntentFile } from '../src/intent.ts';

function skeleton(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-intent-store-'));
  writeFileSync(join(dir, 'pack.yaml'), 'apiVersion: packhub.dev/author/v0\npack:\n  name: acme/store\n  version: "0.1.0"\nparts: []\n');
  return dir;
}

describe('updateIntent', () => {
  it('空 parts 骨架也能先改再校验', () => {
    const dir = skeleton();
    mkdirSync(join(dir, 'resources', 'skills', 'foo'), { recursive: true });
    writeFileSync(join(dir, 'resources', 'skills', 'foo', 'SKILL.md'), '---\nname: foo\n---\n# Foo\n');
    const result = updateIntent(dir, (intent) => {
      intent.parts = intent.parts ?? [];
      intent.parts.push({ id: 'foo', kind: 'skill', from: './resources/skills/foo' });
    });
    expect(result.ok).toBe(true);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toContain('id: foo');
  });

  it('校验不过不写盘', () => {
    const dir = skeleton();
    const before = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    const result = updateIntent(dir, (intent) => {
      intent.parts = intent.parts ?? [];
      intent.parts.push({ id: 'nope', kind: 'skill', from: './resources/nope' });
    });
    expect(result.ok).toBe(false);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toBe(before);
  });

  it('summary 超长不写盘：结构校验看的是最终文本', () => {
    const dir = skeleton();
    writeFileSync(join(dir, 'a.md'), '# a\n');
    const before = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    const result = updateIntent(dir, (intent) => {
      intent.parts = [{ id: 'a', kind: 'doc', from: './a.md', summary: 'x'.repeat(301) }];
    });
    expect(result.ok).toBe(false);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toBe(before);
  });

  it('data id 不合法不写盘', () => {
    const dir = skeleton();
    const before = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    const result = updateIntent(dir, (intent) => {
      intent.data = [{ id: '共享' }];
    });
    expect(result.ok).toBe(false);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toBe(before);
  });

  it('缺 pack 块的清单也能读出 issues，不抛异常', () => {
    const dir = mkdtempSync(join(tmpdir(), 'packhub-intent-store-'));
    writeFileSync(join(dir, 'pack.yaml'), 'apiVersion: packhub.dev/author/v0\nparts: []\n');
    const loaded = loadIntentFile(join(dir, 'pack.yaml'));
    expect(loaded.issues.errors.length).toBeGreaterThan(0);
    expect(loaded.intent.parts).toEqual([]);
  });
});

