// 编译：合法的意图包 → v0 清单。断言作者不写令牌 / 路径，编译后都补齐。

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../src/intent.ts';
import { compileIntent } from '../src/compile.ts';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, 'fixtures/valid/basic');

describe('compileIntent', () => {
  const loaded = parseIntent(readFileSync(join(dir, 'pack.yaml'), 'utf8'), 'pack.yaml');

  it('形状与来源都没有问题', () => {
    const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line, file: 'pack.yaml' });
    expect(compiled.issues.errors).toEqual([]);
    expect(compiled.manifest).toBeTruthy();
  });

  it('资源按部件种类映射，清单里不再有 provides / needs', () => {
    const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line, file: 'pack.yaml' });
    const manifest = compiled.manifest!;
    const review = manifest.resources.find((r) => r.id === 'review')!;
    expect(review.summary).toBe('读改动 → 产出评审意见');
    expect('provides' in review).toBe(false);
    expect('needs' in review).toBe(false);
  });

  it('没有部件也能编译成空资源清单', () => {
    const empty = parseIntent(`apiVersion: packhub.dev/author/v0
pack: { name: acme/empty, version: "0.1.0" }
parts: []
`, 'pack.yaml');
    const compiled = compileIntent(empty.intent, { dir, mode: 'check', line: empty.line, file: 'pack.yaml' });
    expect(compiled.issues.errors).toEqual([]);
    expect(compiled.manifest?.resources).toEqual([]);
    expect(compiled.manifest?.entry).toBeUndefined();
  });

  it('资源类型按部件种类映射', () => {
    const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line, file: 'pack.yaml' });
    const byId = new Map(compiled.manifest!.resources.map((r) => [r.id, r]));
    expect(byId.get('review')!.type).toBe('skill');
    expect(byId.get('lint')!.type).toBe('mcp');
    expect(byId.get('lint')!.transport).toBe('stdio');
    expect(byId.get('lint')!.source).toBe('npm:markdownlint-cli2@0.14.0');
    expect(byId.get('rubric')!.type).toBe('knowledge');
    expect(byId.get('tool')!.type).toBe('tool2');
    expect(byId.get('tool')!.commands).toEqual([{ name: 'do-it', exec: 'do-it.mjs', usage: 'do-it' }]);
  });

  it('检查命令里的 {{parts.<id>.dir}} 编译成 v0 的 layout 变量', () => {
    const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line, file: 'pack.yaml' });
    expect(compiled.manifest!.verify).toEqual([
      { type: 'command', run: ['node', '${layout.skillsDir}/review/s.mjs', '--self-test'] },
    ]);
  });

  it('远程来源在 build 模式要求摘要', () => {
    const text = readFileSync(join(here, 'fixtures/07-https-no-integrity/pack.yaml'), 'utf8');
    const local = parseIntent(text, 'pack.yaml');
    const compiled = compileIntent(local.intent, {
      dir: join(here, 'fixtures/07-https-no-integrity'),
      mode: 'build',
      line: local.line,
      file: 'pack.yaml',
    });
    expect(compiled.issues.errors.some((i) => i.message.includes('摘要'))).toBe(true);
  });
});

