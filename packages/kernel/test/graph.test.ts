import { describe, expect, it } from 'vitest';
import { parseManifest, validateGraph } from '../src/index.ts';
import type { Manifest } from '../src/index.ts';

const base = (patch: Partial<Manifest> = {}): string =>
  JSON.stringify({
    apiVersion: 'packhub.dev/v0',
    kind: 'Pack',
    metadata: { name: 'a/b', version: '0.0.1' },
    requires: { packhub: '>=0.0.1 <0.1' },
    resources: [
      { id: 'tool-a', type: 'mcp', source: 'npm:@x/y@1.0.0', transport: 'stdio' },
      { id: 'skill-b', type: 'skill', source: './skills/b' },
    ],
    ...patch,
  });

const load = (yamlOrJson: string): Manifest => {
  const res = parseManifest(yamlOrJson);
  if (!res.manifest) throw new Error(res.issues.map((i) => i.message).join('\n'));
  return res.manifest;
};

describe('validateGraph', () => {
  it('资源按清单顺序安装，彼此没有依赖', () => {
    const { graph, issues } = validateGraph(load(base()));
    expect(issues.filter((i) => i.severity === 'error')).toHaveLength(0);
    expect(graph.order).toEqual(['tool-a', 'skill-b']);
    expect([...graph.resources.keys()]).toEqual(['tool-a', 'skill-b']);
  });

  it('同一 locator 不同 pin 时报冲突', () => {
    const manifest = load(
      base({
        resources: [
          { id: 'a', type: 'mcp', source: 'npm:left-pad@1.0.0', transport: 'stdio' },
          { id: 'b', type: 'mcp', source: 'npm:left-pad@2.0.0', transport: 'stdio' },
        ],
      }),
    );
    expect(validateGraph(manifest).issues.map((i) => i.code)).toContain('pin-conflict');
  });

  it('重复 id 报错', () => {
    const manifest = load(
      base({
        resources: [
          { id: 'a', type: 'mcp', source: 'npm:x@1.0.0', transport: 'stdio' },
          { id: 'a', type: 'mcp', source: 'npm:y@1.0.0', transport: 'stdio' },
        ],
      }),
    );
    expect(validateGraph(manifest).issues.map((i) => i.code)).toContain('duplicate-resource-id');
  });

  it('exclude：资源不装，order 里没有它', () => {
    const manifest = load(`${base()}
`);
    manifest.integration = { exclude: [{ part: 'skill-b', reason: '不要' }] };
    const { graph, issues } = validateGraph(manifest);
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(graph.resources.has('skill-b')).toBe(false);
    expect(graph.order).toEqual(['tool-a']);
    expect(graph.excluded).toEqual([{ resource: 'skill-b', reason: 'integration-exclude: 不要' }]);
  });

  it('tune：参数并进 MCP', () => {
    const manifest = load(`${base()}
`);
    manifest.integration = { tune: [{ part: 'tool-a', config: { args: ['--new'] } }] };
    const { graph, issues } = validateGraph(manifest);
    expect(issues).toEqual([]);
    expect((graph.resources.get('tool-a')?.config as { args: string[] }).args).toEqual(['--new']);
  });
});
