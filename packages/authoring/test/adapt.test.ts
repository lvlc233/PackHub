// 宿主适配器：同一份带标签的资源，装到不同宿主由各自适配器接成不同的面。
// 内核只递资源与标签，不认识「书」、不裁剪能力、不新增动作种类。

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../src/intent.ts';
import { compileIntent } from '../src/compile.ts';
import { planIntent } from '../src/preview.ts';
import { installPack, loadPack, removePack } from '@packhub/runtime';

const PACK = `apiVersion: packhub.dev/author/v0
pack: { name: acme/adapted, version: "0.1.0", title: 适配样例 }
about: 一份带 book 标签的资源
parts:
  - id: book
    kind: book
    from: ./book.md
    summary: 先做什么、什么算做完
  - id: rules
    kind: doc
    from: ./rules.md
    summary: 读规则，产出结论
`;

function makePack(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-adapt-'));
  writeFileSync(join(dir, 'pack.yaml'), PACK, 'utf8');
  writeFileSync(join(dir, 'book.md'), '# 书\n\n先填画像，再开扫。\n', 'utf8');
  writeFileSync(join(dir, 'rules.md'), '# 规则\n', 'utf8');
  return dir;
}

/** 指令托管块的内容；一个宿主只有一块。 */
function instructionOf(plan: NonNullable<ReturnType<typeof planIntent>['plan']>): string {
  const action = plan.actions.find((a) => a.op === 'instruction');
  return action?.op === 'instruction' ? action.content : '';
}

function writesOf(plan: NonNullable<ReturnType<typeof planIntent>['plan']>): string[] {
  return plan.actions.flatMap((a) => (a.op === 'write' ? [a.to] : []));
}

describe('宿主适配器', () => {
  it('标签随资源进清单，已知标签与未知标签同样带到消费侧', () => {
    const dir = makePack();
    try {
      const loaded = parseIntent(PACK, 'pack.yaml');
      const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line, file: 'pack.yaml' });
      expect(compiled.issues.errors).toEqual([]);
      const byId = Object.fromEntries((compiled.manifest?.resources ?? []).map((r) => [r.id, r]));
      expect(byId.book?.tags).toContain('book');
      expect(byId.rules?.tags).toContain('doc');
      // 标签不改变落点路由：两者仍是 knowledge 类型
      expect(byId.book?.type).toBe('knowledge');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('claude-code：指令面 + 斜杠命令面，两处指向同一份正文', () => {
    const dir = makePack();
    try {
      const planned = planIntent({ dir, harness: 'claude-code' });
      expect(planned.issues.filter((i) => i.severity === 'error')).toEqual([]);
      const plan = planned.plan!;
      const instruction = instructionOf(plan);
      expect(instruction).toContain('.packhub/knowledge/book.md');
      expect(instruction).toContain('动手前先读它');
      expect(writesOf(plan)).toContain('.claude/commands/book.md');
      const cmd = plan.actions.find((a) => a.op === 'write' && a.to === '.claude/commands/book.md');
      expect(cmd?.op === 'write' ? cmd.content : '').toContain('.packhub/knowledge/book.md');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('dsh：只有指令面，措辞与命令产物都不同', () => {
    const dir = makePack();
    try {
      const planned = planIntent({ dir, harness: 'dsh' });
      expect(planned.issues.filter((i) => i.severity === 'error')).toEqual([]);
      const plan = planned.plan!;
      const instruction = instructionOf(plan);
      expect(instruction).toContain('每轮开工前读一次');
      expect(instruction).not.toContain('动手前先读它');
      expect(writesOf(plan)).not.toContain('.claude/commands/book.md');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('没声明适配的宿主：静默降级，动作与文案都不带适配产物', () => {
    const dir = makePack();
    try {
      const planned = planIntent({ dir, harness: 'codex' });
      expect(planned.issues.filter((i) => i.severity === 'error')).toEqual([]);
      const plan = planned.plan!;
      expect(instructionOf(plan)).not.toContain('动手前先读它');
      expect(instructionOf(plan)).not.toContain('每轮开工前读一次');
      expect(writesOf(plan).some((p) => p.includes('commands/book.md'))).toBe(false);
      // 资源本身照旧装进去
      expect(writesOf(plan).some((p) => p.endsWith('book.md'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('端到端：claude-code 装完两处都在位，还原干净', async () => {
    const packDir = makePack();
    const project = mkdtempSync(join(tmpdir(), 'packhub-adapt-out-'));
    try {
      const planned = planIntent({ dir: packDir, harness: 'claude-code' });
      expect(planned.issues.filter((i) => i.severity === 'error')).toEqual([]);
      await installPack(loadPack(packDir), planned.plan!, { root: project, packRoot: packDir });
      const book = join(project, '.packhub', 'knowledge', 'book.md');
      const cmd = join(project, '.claude', 'commands', 'book.md');
      expect(readFileSync(book, 'utf8')).toContain('先填画像');
      expect(readFileSync(cmd, 'utf8')).toContain('.packhub/knowledge/book.md');
      expect(readFileSync(join(project, 'CLAUDE.md'), 'utf8')).toContain('动手前先读它');
      removePack(project);
      expect(existsSync(book)).toBe(false);
      expect(existsSync(cmd)).toBe(false);
    } finally {
      rmSync(packDir, { recursive: true, force: true });
      rmSync(project, { recursive: true, force: true });
    }
  });
});
