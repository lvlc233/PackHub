import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectKind, ingest, ingestScan, inspectSource, newPack, removePart, scanSources } from '../src/index.ts';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'packhub-ingest-'));
}

function packWithParts(parts: string): string {
  const dir = tmp();
  newPack({ name: 'acme/ingest', dir });
  writeFileSync(join(dir, 'pack.yaml'), parts, 'utf8');
  return dir;
}

describe('资源导入：识别', () => {
  it('技能目录：有 SKILL.md，读 name 与 description', () => {
    const source = tmp();
    writeFileSync(join(source, 'SKILL.md'), '---\nname: doc-review\ndescription: 文档验收\n---\n# 文档验收\n\n正文\n');
    expect(detectKind(source)).toBe('skill');
    const { proposal } = inspectSource(tmp(), source);
    expect(proposal?.kind).toBe('skill');
    expect(proposal?.id).toBe('doc-review');
    expect(proposal?.title).toBe('doc-review');
    expect(proposal?.description).toBe('文档验收');
    expect(proposal?.copied).toBe(true);
    expect(proposal?.from.startsWith('./resources/')).toBe(true);
  });

  it('技能缺 frontmatter：给 --fix 用的补写内容', () => {
    const source = tmp();
    writeFileSync(join(source, 'SKILL.md'), '# 冷读\n\n按目的读一遍。\n');
    const { proposal } = inspectSource(tmp(), source);
    expect(proposal?.id).toBe(join(source).split(/[\\/]/).pop()?.toLowerCase());
    expect(proposal?.notes.join(' ')).toContain('没有 name');
    expect(proposal?.fixes[0]?.content).toContain('name:');
  });

  it('资料：.md 读标题与首段', () => {
    const source = join(tmp(), 'rubric.md');
    writeFileSync(source, '# 评审标准\n\n先看目的。\n');
    const { proposal } = inspectSource(tmp(), source);
    expect(proposal?.kind).toBe('doc');
    expect(proposal?.role).toBe('knowledge');
    expect(proposal?.title).toBe('评审标准');
    expect(proposal?.from.endsWith('.md')).toBe(true);
  });

  it('MCP：读 mcp.json 的 command/args 与 transport', () => {
    const source = join(tmp(), 'mcp.json');
    writeFileSync(source, JSON.stringify({ mcpServers: { lint: { command: 'npx', args: ['-y', 'lint'] } } }));
    const { proposal } = inspectSource(tmp(), source);
    expect(proposal?.kind).toBe('mcp');
    expect(proposal?.transport).toBe('stdio');
    expect(proposal?.args).toEqual(['-y', 'lint']);
  });

  it('MCP：url 条目判 http，缺 command/url 报错', () => {
    const good = join(tmp(), 'mcp.json');
    writeFileSync(good, JSON.stringify({ mcpServers: { remote: { url: 'https://example.com/mcp' } } }));
    expect(inspectSource(tmp(), good).proposal?.transport).toBe('http');
    const bad = join(tmp(), 'mcp.json');
    writeFileSync(bad, JSON.stringify({ mcpServers: { broken: {} } }));
    expect(inspectSource(tmp(), bad).issues.some((i) => i.code === 'ingest-mcp-no-start')).toBe(true);
  });

  it('命令：目录里的 package.json bin', () => {
    const source = tmp();
    writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'do-it', bin: { 'do-it': 'cli.mjs' } }));
    const { proposal } = inspectSource(tmp(), source);
    expect(proposal?.kind).toBe('command');
    expect(proposal?.commands?.[0]).toMatchObject({ name: 'do-it', run: 'cli.mjs' });
  });

  it('认不出：目录里没有标记文件', () => {
    const { proposal, issues } = inspectSource(tmp(), tmp());
    expect(proposal).toBeUndefined();
    expect(issues[0]?.code).toBe('ingest-unknown');
  });
});

describe('资源导入：落库与扫描', () => {
  it('apply 复制进 resources/ 并写进 pack.yaml', () => {
    const dir = packWithParts('apiVersion: packhub.dev/author/v0\npack:\n  name: acme/ingest\n  version: "0.1.0"\nparts: []\n');
    const source = join(tmp(), 'guide.md');
    writeFileSync(source, '# 指南\n\n正文\n');
    const result = ingest({ dir, from: source, apply: true });
    expect(result.ok).toBe(true);
    expect(result.applied).toHaveLength(1);
    const yaml = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    expect(yaml).toContain('guide');
    expect(existsSync(join(dir, 'resources', 'docs', 'guide.md'))).toBe(true);
  });

  it('移除后再导入同一个来源：复用包内文件，不报落点已存在', () => {
    const dir = packWithParts('apiVersion: packhub.dev/author/v0\npack:\n  name: acme/ingest\n  version: "0.1.0"\nparts: []\n');
    const source = join(tmp(), 'guide.md');
    writeFileSync(source, '# 指南\n\n正文\n');
    const first = ingest({ dir, from: source, apply: true });
    expect(first.ok).toBe(true);
    expect(removePart({ dir, id: first.applied[0]! }).ok).toBe(true);
    const second = ingest({ dir, from: source, apply: true });
    expect(second.ok).toBe(true);
    expect(second.applied).toHaveLength(1);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toContain('guide');
  });

  it('dry-run 不写盘', () => {
    const dir = packWithParts('apiVersion: packhub.dev/author/v0\npack:\n  name: acme/ingest\n  version: "0.1.0"\nparts: []\n');
    const before = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    const source = join(tmp(), 'guide.md');
    writeFileSync(source, '# 指南\n');
    ingest({ dir, from: source, apply: false });
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toBe(before);
  });

  it('scan 一个目录里的技能与资料', () => {
    const root = tmp();
    const skill = join(root, 'skill');
    mkdirSync(skill);
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: review\n---\n# 评审\n');
    writeFileSync(join(root, 'guide.md'), '# 指南\n');
    const proposals = scanSources(tmp(), root);
    expect(proposals.map((p) => p.kind).sort()).toEqual(['doc', 'skill']);
  });

  it('scan apply 一次写入两个部件', () => {
    const dir = packWithParts('apiVersion: packhub.dev/author/v0\npack:\n  name: acme/ingest\n  version: "0.1.0"\nparts: []\n');
    const root = tmp();
    const skill = join(root, 'skill');
    mkdirSync(skill);
    writeFileSync(join(skill, 'SKILL.md'), '---\nname: review\n---\n# 评审\n');
    writeFileSync(join(root, 'guide.md'), '# 指南\n');
    const result = ingestScan({ dir, source: root, apply: true });
    expect(result.applied).toHaveLength(2);
    const yaml = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    expect(yaml).toContain('review');
    expect(yaml).toContain('guide');
  });

  it('中文文件名推不出 id 时，--as 仍能导入', () => {
    const dir = packWithParts('apiVersion: packhub.dev/author/v0\npack:\n  name: acme/ingest\n  version: "0.1.0"\nparts: []\n');
    const source = join(tmp(), '中文资料.md');
    writeFileSync(source, '# 中文资料\n\n正文\n', 'utf8');
    const result = ingest({ dir, from: source, as: 'zh-doc', apply: true });
    expect(result.ok).toBe(true);
    expect(result.applied).toEqual(['zh-doc']);
  });

  it('包内中文文件名 + --as：不复制、from 保持包内路径', () => {
    const dir = packWithParts('apiVersion: packhub.dev/author/v0\npack:\n  name: acme/ingest\n  version: "0.1.0"\nparts: []\n');
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', '中文资料.md'), '# 中文资料\n\n正文\n', 'utf8');
    const result = ingest({ dir, from: join(dir, 'docs', '中文资料.md'), as: 'zh-doc', apply: true });
    expect(result.ok).toBe(true);
    expect(result.applied).toEqual(['zh-doc']);
    const yaml = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    expect(yaml).toContain('from: ./docs/中文资料.md');
  });

  it('两个包外中文文件不显式 --as：第二个落点冲突要报错，不能静默写部件', () => {
    const dir = packWithParts('apiVersion: packhub.dev/author/v0\npack:\n  name: acme/ingest\n  version: "0.1.0"\nparts: []\n');
    const outside = tmp();
    const a = join(outside, '中文甲.md');
    const b = join(outside, '中文乙.md');
    writeFileSync(a, '# 甲\n', 'utf8');
    writeFileSync(b, '# 乙\n', 'utf8');
    const first = ingest({ dir, from: a, apply: true });
    expect(first.ok).toBe(true);
    const second = ingest({ dir, from: b, apply: true });
    expect(second.ok).toBe(false);
    expect(second.applied).toEqual([]);
    expect(second.issues.some((issue) => issue.code === 'ingest-target-exists')).toBe(true);
  });
});
