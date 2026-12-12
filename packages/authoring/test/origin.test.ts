// origin：上游来源随资源进清单，只用于发现更新；不参与安装与 contentHash。

import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../src/intent.ts';
import { compileIntent } from '../src/compile.ts';

const SHA = '344e1265eb8e49525a91340dd59dd67fccfc031c';

function packWithOrigin(origin: string): string {
  return `apiVersion: packhub.dev/author/v0
pack: { name: acme/origin, version: "0.1.0" }
parts:
  - id: demo
    kind: skill
    from: ./resources/skills/demo
    origin: ${origin}
`;
}

function skillDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-origin-'));
  mkdirSync(join(dir, 'resources', 'skills', 'demo'), { recursive: true });
  writeFileSync(join(dir, 'resources', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\n---\n# Demo\n');
  return dir;
}

describe('origin 校验', () => {
  it('接受锁定到 commit 的 github 来源', () => {
    const loaded = parseIntent(packWithOrigin(`github:ditingdapeng/ThinkingLearning/chinese-pos-expression-audit@${SHA}`), 'pack.yaml');
    expect(loaded.issues.errors).toEqual([]);
    expect(loaded.intent.parts[0]!.origin).toBe(`github:ditingdapeng/ThinkingLearning/chinese-pos-expression-audit@${SHA}`);
  });

  it('schema 与 author parser 接受带子目录的 GitHub pin', () => {
    const origin = `github:owner/repo/skills/demo@${SHA}`;
    expect(parseIntent(packWithOrigin(origin), 'pack.yaml').issues.errors).toEqual([]);
    const schema = JSON.parse(readFileSync(new URL('../../../schema/packhub.v0.schema.json', import.meta.url), 'utf8')) as { definitions?: Record<string, { properties?: Record<string, { pattern?: string }> }> };
    const pattern = schema.definitions?.resource?.properties?.origin?.pattern;
    expect(pattern).toBeTruthy();
    expect(new RegExp(pattern!).test(origin)).toBe(true);
  });

  it('接受锁定到具体版本的 npm 来源', () => {
    const loaded = parseIntent(packWithOrigin('npm:@scope/pkg@1.2.3'), 'pack.yaml');
    expect(loaded.issues.errors).toEqual([]);
  });

  it('拒绝漂移的 pin、本地路径与 http 来源', () => {
    for (const bad of [
      'github:owner/repo@main',
      `github:owner/repo@${SHA.slice(0, 3)}`,
      './resources/skills/other',
      'https://example.com/skill',
      'npm:pkg@latest',
      'github:owner/repo',
    ]) {
      const loaded = parseIntent(packWithOrigin(bad), 'pack.yaml');
      expect(loaded.issues.errors.some((e) => e.field === 'origin'), `应拒绝 ${bad}`).toBe(true);
    }
  });
});

describe('origin 编译透传', () => {
  it('origin 进清单，不参与 type/source/contentHash', () => {
    const origin = `github:ditingdapeng/ThinkingLearning/chinese-pos-expression-audit@${SHA}`;
    const dir = skillDir();
    const loaded = parseIntent(packWithOrigin(origin), 'pack.yaml');
    expect(loaded.issues.errors).toEqual([]);
    const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line, file: 'pack.yaml' });
    expect(compiled.issues.errors).toEqual([]);
    const resource = compiled.manifest!.resources.find((r) => r.id === 'demo')!;
    expect(resource.type).toBe('skill');
    expect(resource.source).toBe('./resources/skills/demo');
    expect(resource.origin).toBe(origin);
  });

  it('没写 origin 的资源行为不变', () => {
    const dir = skillDir();
    const loaded = parseIntent(`apiVersion: packhub.dev/author/v0
pack: { name: acme/origin, version: "0.1.0" }
parts:
  - id: demo
    kind: skill
    from: ./resources/skills/demo
`, 'pack.yaml');
    const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line, file: 'pack.yaml' });
    expect(compiled.issues.errors).toEqual([]);
    expect(compiled.manifest!.resources[0]!.origin).toBeUndefined();
  });
});
