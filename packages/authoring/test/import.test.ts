// import：3 个已发布包能导入；不支持的三类显式拒绝。

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { importV0 } from '../src/import.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '../../..');
const registry = join(repo, 'registry/packs/lvlc233');

describe('import v0 → 意图', () => {
  it('doc-review：needs 解析成部件 id，检查命令映射成 {{parts.*}}', () => {
    const result = importV0(join(registry, 'doc-review/0.1.0'), { write: false });
    expect(result.ok).toBe(true);
    const intent = result.intent!;
    const docReview = intent.parts.find((p) => p.id === 'doc-review')!;
    expect(docReview.needs).toEqual(['markdownlint', 'review-rubric', 'reader-brief']);
    expect(intent.checks?.[0]?.run[1]).toBe('{{parts.doc-review.dir}}/scripts/check-structure.mjs');
    expect(result.differences.join('\n')).toContain('{{parts.doc-review.dir}}');
  });

  it('team-conventions：vars 未被引用，导入成功', () => {
    const result = importV0(join(registry, 'team-conventions/0.0.2'), { write: false });
    expect(result.ok).toBe(true);
    expect(result.intent?.parts.map((p) => p.id)).toEqual(['style-guide', 'commit-rules', 'editor-config']);
  });

  it('remote-demo：github 技能保留，https 资料带摘要', () => {
    const result = importV0(join(registry, 'remote-demo/0.0.1'), { write: false });
    expect(result.ok).toBe(true);
    const skill = result.intent?.parts.find((p) => p.id === 'repo-docs')!;
    const doc = result.intent?.parts.find((p) => p.id === 'readme')!;
    expect(skill.from.startsWith('github:')).toBe(true);
    expect(doc.integrity).toMatch(/^sha256-/);
  });

  it('modify 映射成 integration.patch，不拒绝', () => {
    const result = importV0(join(here, 'fixtures/import', 'modify'), { write: false });
    expect(result.ok).toBe(true);
    expect(result.intent?.integration?.patch?.length).toBeGreaterThan(0);
    expect(result.intent?.integration?.patch?.[0]?.part).toBeTruthy();
  });

  it('含 install.exec / scenario 的包被拒绝并列出', () => {
    for (const [dir, needle] of [
      ['install-exec', 'install.exec'],
      ['scenario', 'verify.scenario'],
    ] as const) {
      const result = importV0(join(here, 'fixtures/import', dir), { write: false });
      expect(result.ok).toBe(false);
      expect(result.refused.join('\n')).toContain(needle);
    }
  });
});
