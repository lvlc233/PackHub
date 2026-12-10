import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadPack, planFor } from '../src/index.ts';

function pack(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-entry-'));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

const base = (extra: string): string => `apiVersion: packhub.dev/v0
kind: Pack
metadata: { name: demo/entry, version: 0.0.1 }
requires: { packhub: ">=0.0.1 <0.1" }
resources:
  - id: rules
    type: knowledge
    source: ./rules.md
    summary: 读规则 → 产出结论
  - id: extra
    type: knowledge
    source: ./extra.md
  - id: lint
    type: mcp
    source: npm:@acme/lint@1.0.0
    transport: stdio
${extra}
`;

describe('调整事实与入口指针', () => {
  it('说明块从 adjust 派生，不再接受作者手写的 context', () => {
    const dir = pack({
      'packhub.yaml': base(`adjust:
  exclude: [{ part: old, reason: 和 rules 重复 }]
  tune: [{ part: lint, config: { level: 2 } }]
  patch: [{ part: rules, at: '## 规则', note: 收紧一段 }]
`),
      'rules.md': '# 规则\n',
      'extra.md': '# 额外\n',
    });
    const { plan, issues } = planFor(loadPack(dir), { harness: 'dsh' });
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    const inst = plan!.actions.find((a) => a.op === 'instruction');
    const content = inst && inst.op === 'instruction' ? inst.content : '';
    expect(content).not.toContain('这个环境是给');
    expect(content).toContain('这个项目装了一个整合包');
    expect(content).toContain('`rules`（knowledge）：读规则 → 产出结论');
    expect(content).toContain('排除：`old`（和 rules 重复）');
    expect(content).toContain('调整：`lint`（level）');
    expect(content).toContain('补丁：`rules`（## 规则）');
    rmSync(dir, { recursive: true, force: true });
  });

  it('entry 指向 doc：说明块给出已安装的路径', () => {
    const dir = pack({
      'packhub.yaml': `${base('')}\nentry: rules\n`,
      'rules.md': '# 规则\n',
      'extra.md': '# 额外\n',
    });
    const { plan } = planFor(loadPack(dir), { harness: 'dsh' });
    const inst = plan!.actions.find((a) => a.op === 'instruction');
    const content = inst && inst.op === 'instruction' ? inst.content : '';
    expect(content).toContain('入口：');
    expect(content).toContain('rules.md');
    expect(content).toContain('（资料）');
    rmSync(dir, { recursive: true, force: true });
  });

  it('entry 指向 MCP：说明块给资源名', () => {
    const dir = pack({
      'packhub.yaml': `${base('')}\nentry: lint\n`,
      'rules.md': '# 规则\n',
      'extra.md': '# 额外\n',
    });
    const { plan } = planFor(loadPack(dir), { harness: 'dsh' });
    const inst = plan!.actions.find((a) => a.op === 'instruction');
    const content = inst && inst.op === 'instruction' ? inst.content : '';
    expect(content).toContain('入口：MCP `lint`');
    rmSync(dir, { recursive: true, force: true });
  });

  it('entry 指向不存在的资源 → entry-part-missing', () => {
    const dir = pack({
      'packhub.yaml': `${base('')}\nentry: nope\n`,
      'rules.md': '# 规则\n',
      'extra.md': '# 额外\n',
    });
    const { plan, issues } = planFor(loadPack(dir), { harness: 'dsh' });
    expect(issues.map((i) => i.code)).toContain('entry-part-missing');
    expect(plan).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it('入口资源被排除：不报错，只是没有入口行', () => {
    const dir = pack({
      'packhub.yaml': `${base('')}\nentry: extra\nadjust:\n  exclude:\n    - part: extra\n`,
      'rules.md': '# 规则\n',
      'extra.md': '# 额外\n',
    });
    const { plan, issues } = planFor(loadPack(dir), { harness: 'dsh' });
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    const inst = plan!.actions.find((a) => a.op === 'instruction');
    const content = inst && inst.op === 'instruction' ? inst.content : '';
    expect(content).not.toMatch(/(^|\n)入口：/);
    rmSync(dir, { recursive: true, force: true });
  });

  it('空资源清单也能出计划：没有资源、没有入口', () => {
    const dir = pack({
      'packhub.yaml': `apiVersion: packhub.dev/v0
kind: Pack
metadata: { name: demo/empty, version: 0.0.1 }
requires: { packhub: ">=0.0.1 <0.1" }
resources: []
`,
    });
    const { plan, issues } = planFor(loadPack(dir), { harness: 'dsh' });
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    const inst = plan!.actions.find((a) => a.op === 'instruction');
    const content = inst && inst.op === 'instruction' ? inst.content : '';
    expect(content).toContain('这个项目装了一个整合包');
    expect(content).not.toMatch(/(^|\n)入口：/);
    rmSync(dir, { recursive: true, force: true });
  });

  it('旧 context 字段被点名删除', () => {
    const dir = pack({
      'packhub.yaml': `${base('')}\ncontext: 旧的前置散文\n`,
      'rules.md': '# 规则\n',
      'extra.md': '# 额外\n',
    });
    const { issues } = planFor(loadPack(dir), { harness: 'dsh' });
    expect(issues.map((i) => i.code)).toContain('removed-field');
    expect(issues.map((i) => i.message).join('\n')).toContain('adjust');
    rmSync(dir, { recursive: true, force: true });
  });
});

