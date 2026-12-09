import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadPack, planFor } from '../src/index.ts';

function pack(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-guide-'));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

const base = (extra: string): string => `apiVersion: packhub.dev/v0
kind: Pack
metadata: { name: demo/guide, version: 0.0.1 }
requires: { packhub: ">=0.0.1 <0.1" }
resources:
  - id: rules
    type: knowledge
    source: ./rules.md
    provides: [content/rules@1]
  - id: extra
    type: knowledge
    source: ./extra.md
    provides: [content/extra@1]
  - id: lint
    type: mcp
    source: npm:@acme/lint@1.0.0
    transport: stdio
    provides: [tool/lint@1]
  - id: bridge
    type: knowledge
    source: ./bridge.md
    provides: [content/bridge@1]
    needs: [content/rules@1, content/extra@1]
${extra}
`;

describe('整合事实与入口指南', () => {
  it('说明块从 integration 派生，不再接受作者手写的 context', () => {
    const dir = pack({
      'packhub.yaml': base(`integration:
  exclude: [{ part: old, reason: 和 rules 重复 }]
  tune: [{ part: lint, config: { level: 2 } }]
  bridge: [{ part: bridge, between: [rules, extra] }]
  patch: [{ part: rules, at: '## 规则', note: 收紧一段 }]
guide: { content: "# 入口\\n先读 rules。\\n" }
`),
      'rules.md': '# 规则\n',
      'extra.md': '# 额外\n',
      'bridge.md': '# 桥\n',
    });
    const { plan, issues } = planFor(loadPack(dir), { harness: 'dsh' });
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    const inst = plan!.actions.find((a) => a.op === 'instruction');
    const content = inst && inst.op === 'instruction' ? inst.content : '';
    expect(content).not.toContain('这个环境是给');
    expect(content).toContain('这个项目装了一个整合包');
    expect(content).toContain('排除：`old`（和 rules 重复）');
    expect(content).toContain('调整：`lint`（level）');
    expect(content).toContain('桥接：`bridge`（rules ↔ extra）');
    expect(content).toContain('补丁：`rules`（## 规则）');
    rmSync(dir, { recursive: true, force: true });
  });

  it('guide.part：说明块指向已安装的入口文件', () => {
    const dir = pack({
      'packhub.yaml': `${base('')}\nguide: { part: rules }\n`,
      'rules.md': '# 规则\n',
      'extra.md': '# 额外\n',
      'bridge.md': '# 桥\n',
    });
    const { plan } = planFor(loadPack(dir), { harness: 'dsh' });
    const inst = plan!.actions.find((a) => a.op === 'instruction');
    const content = inst && inst.op === 'instruction' ? inst.content : '';
    expect(content).toContain('入口指南：');
    expect(content).toContain('rules.md');
    rmSync(dir, { recursive: true, force: true });
  });

  it('guide.content：写一份指南文件，并让说明块指向它', () => {
    const dir = pack({
      'packhub.yaml': `${base('')}\nguide: { content: "# 入口\\n先读 rules。\\n" }\n`,
      'rules.md': '# 规则\n',
      'extra.md': '# 额外\n',
      'bridge.md': '# 桥\n',
    });
    const { plan } = planFor(loadPack(dir), { harness: 'dsh' });
    const guide = plan!.actions.find((a) => a.op === 'write' && a.resource === 'guide');
    expect(guide && guide.op === 'write' ? guide.content : '').toContain('先读 rules');
    const inst = plan!.actions.find((a) => a.op === 'instruction');
    const content = inst && inst.op === 'instruction' ? inst.content : '';
    expect(content).toContain('pack-guide-demo-guide.md');
    rmSync(dir, { recursive: true, force: true });
  });

  it('guide.part 指向没装的资源 → guide-part-missing', () => {
    const dir = pack({
      'packhub.yaml': `${base('')}\nguide: { part: nope }\n`,
      'rules.md': '# 规则\n',
      'extra.md': '# 额外\n',
      'bridge.md': '# 桥\n',
    });
    const { plan, issues } = planFor(loadPack(dir), { harness: 'dsh' });
    expect(issues.map((i) => i.code)).toContain('guide-part-missing');
    expect(plan).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it('旧 context 字段被点名删除', () => {
    const dir = pack({
      'packhub.yaml': `${base('')}\ncontext: 旧的前置散文\n`,
      'rules.md': '# 规则\n',
      'extra.md': '# 额外\n',
      'bridge.md': '# 桥\n',
    });
    const { issues } = planFor(loadPack(dir), { harness: 'dsh' });
    expect(issues.map((i) => i.code)).toContain('removed-field');
    expect(issues.map((i) => i.message).join('\n')).toContain('integration');
    rmSync(dir, { recursive: true, force: true });
  });
});
