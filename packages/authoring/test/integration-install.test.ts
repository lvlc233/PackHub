// 端到端：整合层编进清单、装到目录、能还原。
// 这里验的是「装完之后项目确实被改了」，不是体验评分。

import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { planIntent } from '../src/preview.ts';
import { installPack, loadPack, removePack } from '@packhub/runtime';

const PACK = `apiVersion: packhub.dev/author/v0
pack:
  name: demo/integrated
  version: "0.1.0"
  title: 整合示范
about: 把三份材料接成一套
adjust:
  exclude:
    - part: skipped
      reason: 与 rules 重复
  tune:
    - part: lint
      config: { args: ["--tuned"] }
      note: 换成本项目的规则
  patch:
    - part: guide
      at: "# 入口"
      with: "# 入口（已改）"
parts:
  - id: guide
    kind: doc
    from: ./GUIDE.md
    entry: true
  - id: rules
    kind: doc
    from: ./rules.md
    summary: 读规则 → 产出结论
  - id: extra
    kind: doc
    from: ./extra.md
    summary: 额外材料，按需读
  - id: skipped
    kind: doc
    from: ./skipped.md
  - id: lint
    kind: mcp
    from: npm:@acme/lint-mcp@1.0.0
`;

function makePack(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-integrated-'));
  const files: Record<string, string> = {
    'pack.yaml': PACK,
    'GUIDE.md': '# 入口\n\n先读规则。\n',
    'rules.md': '# 规则\n',
    'extra.md': '# 额外\n',
  };
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

describe('整合层端到端', () => {
  it('排除的不装、参数被调、指南与说明块指向整合事实', async () => {
    const packDir = makePack();
    const project = mkdtempSync(join(tmpdir(), 'packhub-integrated-out-'));
    try {
      const planned = planIntent({ dir: packDir, harness: 'dsh' });
      expect(planned.issues.filter((i) => i.severity === 'error')).toEqual([]);
      const plan = planned.plan!;

      await installPack(loadPack(packDir), plan, { root: project, packRoot: packDir });

      const knowledge = join(project, '.packhub', 'knowledge');
      expect(existsSync(join(knowledge, 'skipped.md'))).toBe(false);
      expect(readFileSync(join(knowledge, 'GUIDE.md'), 'utf8')).toContain('# 入口（已改）');

      const config = readFileSync(join(project, '.packhub', 'config.json'), 'utf8');
      expect(config).toContain('--tuned');
      expect(config).toContain('lint');

      const agents = readFileSync(join(project, 'AGENTS.md'), 'utf8');
      expect(agents).toContain('排除：`skipped`（与 rules 重复）');
      expect(agents).toContain('调整：`lint`（args）');
      expect(agents).toContain('`rules`（knowledge）：读规则 → 产出结论');
      expect(agents).toContain('`extra`（knowledge）：额外材料，按需读');
      expect(agents).toMatch(/(^|\n)入口：/);
      expect(agents).toContain('GUIDE.md');
      expect(agents).toContain('（资料）');

      removePack(project);
      expect(existsSync(join(knowledge, 'GUIDE.md'))).toBe(false);
      expect(existsSync(join(project, 'AGENTS.md'))).toBe(false);
    } finally {
      rmSync(packDir, { recursive: true, force: true });
      rmSync(project, { recursive: true, force: true });
    }
  });
});

