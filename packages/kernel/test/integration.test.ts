import { describe, expect, it } from 'vitest';
import { parseManifest, validateGraph } from '../src/index.ts';

function graphOf(yaml: string) {
  const loaded = parseManifest(
    `apiVersion: packhub.dev/v0
kind: Pack
metadata: { name: demo/integration, version: 0.0.1 }
requires: { packhub: ">=0.0.1 <0.1" }
${yaml}`,
  );
  expect(loaded.issues).toEqual([]);
  return validateGraph(loaded.manifest!);
}

const PARTS = `resources:
  - id: rules
    type: knowledge
    source: ./rules.md
    provides: [content/rules@1]
  - id: extra
    type: knowledge
    source: ./extra.md
    provides: [content/extra@1]
`;

describe('内核解释整合层', () => {
  it('exclude：资源不装，计划里带理由', () => {
    const { graph, issues } = graphOf(`${PARTS}integration:
  exclude:
    - part: extra
      reason: 和 rules 重复
`);
    expect(issues).toEqual([]);
    expect(graph.resources.has('extra')).toBe(false);
    expect(graph.excluded).toContainEqual({ resource: 'extra', reason: 'integration-exclude: 和 rules 重复' });
    expect(graph.order).toEqual(['rules']);
  });

  it('tune：参数并进 MCP，不改正文', () => {
    const { graph, issues } = graphOf(`resources:
  - id: lint
    type: mcp
    source: npm:@acme/lint@1.0.0
    transport: stdio
    config: { args: ["--old"] }
integration:
  tune:
    - part: lint
      config: { args: ["--new"] }
`);
    expect(issues).toEqual([]);
    expect((graph.resources.get('lint')?.config as { args: string[] }).args).toEqual(['--new']);
  });

  it('bridge：两端先装，桥后装；端点令牌进 needs', () => {
    const { graph, issues } = graphOf(`${PARTS}  - id: link
    type: knowledge
    source: ./link.md
    provides: [content/link@1]
integration:
  bridge:
    - part: link
      between: [rules, extra]
`);
    expect(issues).toEqual([]);
    expect(graph.resources.get('link')?.needs).toEqual(
      expect.arrayContaining(['content/rules@1', 'content/extra@1']),
    );
    const order = graph.order;
    expect(order.indexOf('link')).toBeGreaterThan(order.indexOf('rules'));
    expect(order.indexOf('link')).toBeGreaterThan(order.indexOf('extra'));
    expect(graph.edges.filter((e) => e.consumer === 'link')).toHaveLength(2);
  });

  it('指向不存在的部件、排除入口指南、补丁落在被排除资源上，都报错', () => {
    const { issues } = graphOf(`${PARTS}  - id: guide
    type: knowledge
    source: ./guide.md
    provides: [content/guide@1]
guide: { part: guide }
integration:
  exclude:
    - part: guide
    - part: nope
    - part: extra
  bridge:
    - part: nope
      between: [rules, extra]
  patch:
    - part: rules
modify:
  - resource: extra
    with: x
`);
    const codes = issues.map((i) => i.code);
    expect(codes).toContain('integration-invalid');
    expect(codes).toContain('integration-unknown-part');
  });
});
