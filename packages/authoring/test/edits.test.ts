import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileIntent, editPart, loadIntentFile, newPack, removeEdit } from '../src/index.ts';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'packhub-edits-'));
}

const BASE = `apiVersion: packhub.dev/author/v0
pack:
  name: acme/edits
  version: "0.1.0"
parts:
  - id: doc
    kind: doc
    from: ./docs/a.md
  - id: lint
    kind: mcp
    from: npm:lint@1.0.0
`;

function pack(text = BASE): string {
  const dir = tmp();
  newPack({ name: 'acme/edits', dir });
  writeFileSync(join(dir, 'pack.yaml'), text, 'utf8');
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'a.md'), '# 标题\n\n正文\n', 'utf8');
  return dir;
}

describe('覆盖修改：意图 → v0 modify', () => {
  it('edits 编译成 modify，原件不动', () => {
    const dir = pack(`${BASE}edits:
  - part: doc
    at: "# 标题"
    with: 换成我的标题
`);
    const loaded = loadIntentFile(join(dir, 'pack.yaml'));
    expect(loaded.issues.errors).toEqual([]);
    const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line });
    expect(compiled.issues.errors).toEqual([]);
    expect(compiled.manifest?.modify).toEqual([{ resource: 'doc', at: '# 标题', with: '换成我的标题' }]);
  });

  it('edits 指向不存在的部件：报错并给可用部件', () => {
    const dir = pack(`${BASE}edits:
  - part: nope
    with: x
`);
    const loaded = loadIntentFile(join(dir, 'pack.yaml'));
    const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line });
    const error = compiled.issues.errors.find((i) => i.code === 'edits');
    expect(error?.message).toContain('nope');
    expect(error?.fix).toContain('doc');
  });

  it('对象补丁只允许 mcp / command', () => {
    const dir = pack(`${BASE}edits:
  - part: doc
    with:
      args: [a]
`);
    const loaded = loadIntentFile(join(dir, 'pack.yaml'));
    const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line });
    expect(compiled.issues.errors.some((i) => i.code === 'edits' && i.message.includes('只有 mcp / command'))).toBe(true);
  });

  it('editPart 写进 pack.yaml，removeEdit 删掉', () => {
    const dir = pack();
    const added = editPart({ dir, part: 'doc', at: '# 标题', with: '我的' });
    expect(added.ok).toBe(true);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toContain('edits:');
    const removed = removeEdit({ dir, index: 1 });
    expect(removed.ok).toBe(true);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).not.toContain('edits:');
  });

  it('editPart 指向不存在的部件：不写盘', () => {
    const dir = pack();
    const before = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    const result = editPart({ dir, part: 'nope', with: 'x' });
    expect(result.ok).toBe(false);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toBe(before);
  });
});
