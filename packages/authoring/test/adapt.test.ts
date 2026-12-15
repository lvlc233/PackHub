// 任务书是 v0 的 book 资源；入口那一行由内核说明块统一给所有宿主，适配器只加宿主自己的面。

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBook } from '@packhub/kernel';
import { parseIntent } from '../src/intent.ts';
import { compileIntent } from '../src/compile.ts';
import { planIntent } from '../src/preview.ts';
import { installPack, loadPack, removePack } from '@packhub/runtime';

const PACK = `apiVersion: packhub.dev/author/v0
pack: { name: acme/adapted, version: "0.1.0", title: 适配样例 }
about: 一本带 book 资源的包
parts:
  - id: book
    kind: book
    from: ./book.json
    summary: 先做什么、什么算做完
  - id: rules
    kind: doc
    from: ./rules.md
    summary: 读规则，产出结论
`;

const BOOK = JSON.stringify({
  apiVersion: 'packhub.dev/book/v0',
  title: '适配样例',
  about: '先做什么、什么算做完',
  stages: [{ id: 'start', title: '起步', next: '读 rules.md' }, { id: 'done', title: '收尾', next: '写结论' }],
});

function makePack(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-adapt-'));
  writeFileSync(join(dir, 'pack.yaml'), PACK, 'utf8');
  writeFileSync(join(dir, 'book.json'), BOOK, 'utf8');
  writeFileSync(join(dir, 'rules.md'), '# 规则\n', 'utf8');
  return dir;
}

function instructionOf(plan: NonNullable<ReturnType<typeof planIntent>['plan']>): string {
  const action = plan.actions.find((a) => a.op === 'instruction');
  return action?.op === 'instruction' ? action.content : '';
}

function writesOf(plan: NonNullable<ReturnType<typeof planIntent>['plan']>): string[] {
  return plan.actions.flatMap((a) => (a.op === 'write' ? [a.to] : []));
}

describe('任务书资源与宿主适配', () => {
  it('kind: book 编成 type: book 的 v0 资源，标签与摘要一起进清单', () => {
    const dir = makePack();
    try {
      const loaded = parseIntent(PACK, 'pack.yaml');
      const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line, file: 'pack.yaml' });
      expect(compiled.issues.errors).toEqual([]);
      const byId = Object.fromEntries((compiled.manifest?.resources ?? []).map((r) => [r.id, r]));
      expect(byId.book?.type).toBe('book');
      expect(byId.book?.tags).toEqual(['book']);
      expect(byId.rules?.type).toBe('knowledge');
      expect(parseBook(BOOK, 'book.json').stages).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('所有宿主（dsh / claude-code / codex）的说明块都有任务书入口，指到 pal book', () => {
    const dir = makePack();
    try {
      for (const harness of ['dsh', 'claude-code', 'codex'] as const) {
        const planned = planIntent({ dir, harness });
        expect(planned.issues.filter((i) => i.severity === 'error')).toEqual([]);
        const instruction = instructionOf(planned.plan!);
        expect(instruction).toContain('任务书（人机共用的进度页）');
        expect(instruction).toContain('pal book');
        expect(instruction).toContain('pal book advance <步骤id>');
        expect(instruction).toContain('pal book confirm <步骤id>');
        // 书不作为「可用的能力」重复列一次
        expect(instruction).not.toContain('`book`（book）');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('claude-code 多一个 /book 斜杠命令面，其他宿主没有这个文件', () => {
    const dir = makePack();
    try {
      const claude = planIntent({ dir, harness: 'claude-code' });
      expect(writesOf(claude.plan!)).toContain('.claude/commands/book.md');
      const cmd = claude.plan!.actions.find((a) => a.op === 'write' && a.to === '.claude/commands/book.md');
      const content = cmd?.op === 'write' ? cmd.content : '';
      expect(content).toContain('pal book');
      expect(content).toContain('pal book confirm');

      for (const harness of ['dsh', 'codex'] as const) {
        const planned = planIntent({ dir, harness });
        expect(writesOf(planned.plan!)).not.toContain('.claude/commands/book.md');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('端到端：装完书定义在 .packhub/books/<id>.json，卸载还原干净', async () => {
    const packDir = makePack();
    const project = mkdtempSync(join(tmpdir(), 'packhub-adapt-out-'));
    try {
      const planned = planIntent({ dir: packDir, harness: 'claude-code' });
      expect(planned.issues.filter((i) => i.severity === 'error')).toEqual([]);
      expect(writesOf(planned.plan!)).toContain('.packhub/books/book.json');
      await installPack(loadPack(packDir), planned.plan!, { root: project, packRoot: packDir });
      const file = join(project, '.packhub', 'books', 'book.json');
      expect(parseBook(readFileSync(file, 'utf8'), file).title).toBe('适配样例');
      const cmd = join(project, '.claude', 'commands', 'book.md');
      expect(readFileSync(cmd, 'utf8')).toContain('pal book');
      expect(readFileSync(join(project, 'CLAUDE.md'), 'utf8')).toContain('任务书（人机共用的进度页）');
      removePack(project);
      expect(existsSync(file)).toBe(false);
      expect(existsSync(cmd)).toBe(false);
    } finally {
      rmSync(packDir, { recursive: true, force: true });
      rmSync(project, { recursive: true, force: true });
    }
  });
});
