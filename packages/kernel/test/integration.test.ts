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
  - id: extra
    type: knowledge
    source: ./extra.md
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

  it('排除入口指南、调参指向不存在的资源、补丁落在被排除资源上，都报错', () => {
    const { issues } = graphOf(`${PARTS}  - id: guide
    type: knowledge
    source: ./guide.md
guide: { part: guide }
integration:
  exclude:
    - part: guide
    - part: extra
  tune:
    - part: nope
      config: { x: 1 }
modify:
  - resource: extra
    with: x
`);
    const codes = issues.map((i) => i.code);
    expect(codes).toContain('integration-invalid');
    expect(codes).toContain('integration-unknown-part');
  });
});
