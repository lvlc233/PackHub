// 部件标签不是枚举：未知标签不该被格式挡住，按默认落点收着。

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../src/intent.ts';
import { compileIntent } from '../src/compile.ts';
import { planIntent } from '../src/preview.ts';
import { installPack, loadPack, removePack } from '@packhub/runtime';

const PACK = `apiVersion: packhub.dev/author/v0
pack: { name: acme/tagged, version: "0.1.0", title: 标签样例 }
about: 一份带自定义标签的资料
parts:
  - id: guide
    kind: dossier
    from: ./guide.md
    summary: 先做什么、什么算做完
`;

function makePack(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-tag-'));
  writeFileSync(join(dir, 'pack.yaml'), PACK, 'utf8');
  writeFileSync(join(dir, 'guide.md'), '# 指南\n\n先填画像，再开扫。\n', 'utf8');
  return dir;
}

describe('未知部件标签', () => {
  it('不报错，只给一条 warning，词表不是可选值', () => {
    const loaded = parseIntent(PACK, 'pack.yaml');
    expect(loaded.issues.errors).toEqual([]);
    expect(loaded.issues.warnings.map((w) => w.code)).toContain('unknown-tag');
    expect(loaded.issues.warnings[0]?.message).toContain('只是便于理解的词表');
  });

  it('标签只受 id 形状约束，非法写法仍报错', () => {
    const bad = PACK.replace('kind: dossier', 'kind: Dossier_1');
    const loaded = parseIntent(bad, 'pack.yaml');
    expect(loaded.issues.errors.map((e) => e.field)).toContain('kind');
  });

  it('编成默认 knowledge 资源，落点在 knowledgeDir', () => {
    const dir = makePack();
    try {
      const loaded = parseIntent(PACK, 'pack.yaml');
      const compiled = compileIntent(loaded.intent, {
        dir, mode: 'check', line: loaded.line, file: 'pack.yaml',
      });
      expect(compiled.issues.errors).toEqual([]);
      const guide = compiled.manifest?.resources.find((r) => r.id === 'guide');
      expect(guide?.type).toBe('knowledge');
      expect(guide?.tags).toEqual(['dossier']);
      expect(guide?.summary).toBe('先做什么、什么算做完');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('端到端：能出计划、能装进去、正文在位、能还原', async () => {
    const packDir = makePack();
    const project = mkdtempSync(join(tmpdir(), 'packhub-tag-out-'));
    try {
      const planned = planIntent({ dir: packDir, harness: 'dsh' });
      expect(planned.issues.filter((i) => i.severity === 'error')).toEqual([]);
      await installPack(loadPack(packDir), planned.plan!, { root: project, packRoot: packDir });
      const knowledge = join(project, '.packhub', 'knowledge');
      expect(readFileSync(join(knowledge, 'guide.md'), 'utf8')).toContain('先填画像');
      removePack(project);
      expect(existsSync(join(knowledge, 'guide.md'))).toBe(false);
    } finally {
      rmSync(packDir, { recursive: true, force: true });
      rmSync(project, { recursive: true, force: true });
    }
  });
});
