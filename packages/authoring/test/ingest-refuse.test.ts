// B8：识别规则与编译规则同源——本地 mcp.json / 单文件脚本在识别阶段就拒，
// 且不复制、不写 pack.yaml（不留半写入状态）。

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ingest, ingestScan, newPack } from '../src/index.ts';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-ingest-refuse-'));
  temps.push(dir);
  return dir;
}

function pack(): string {
  const dir = temp();
  expect(newPack({ name: 'acme/ingest', dir }).ok).toBe(true);
  return dir;
}

function outside(): string {
  const dir = temp();
  writeFileSync(join(dir, 'mcp-local.json'), JSON.stringify({ mcpServers: { local: { command: 'node', args: ['server.js'] } } }), 'utf8');
  writeFileSync(join(dir, 'solo.mjs'), "console.log('solo')\n", 'utf8');
  writeFileSync(join(dir, 'notes.md'), '# 笔记\n', 'utf8');
  return dir;
}

describe('B8 本地 mcp.json / 单文件命令在识别阶段拒绝', () => {
  it('本地 mcp.json：报可执行的下一步，不复制、不写 pack.yaml', () => {
    const dir = pack();
    const before = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    const result = ingest({ dir, from: join(outside(), 'mcp-local.json'), apply: true });
    expect(result.ok).toBe(false);
    expect(result.applied).toEqual([]);
    expect(result.issues.some((issue) => issue.code === 'ingest-mcp-local' && issue.message.includes('npm:'))).toBe(true);
    expect(existsSync(join(dir, 'resources'))).toBe(false);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toBe(before);
  });

  it('单文件 .mjs：报「命令要指向目录」，不复制、不写 pack.yaml', () => {
    const dir = pack();
    const before = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    const result = ingest({ dir, from: join(outside(), 'solo.mjs'), apply: true });
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'ingest-command-file')).toBe(true);
    expect(existsSync(join(dir, 'resources'))).toBe(false);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toBe(before);
  });

  it('--scan 混合目录：合法资源照常导入，非法的跳过且不复制', () => {
    const dir = pack();
    const result = ingestScan({ dir, source: outside(), apply: true });
    expect(result.ok).toBe(false);
    expect(result.applied).toEqual(['notes']);
    const yaml = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    expect(yaml).toContain('notes');
    expect(yaml).not.toContain('mcp-local');
    expect(yaml).not.toContain('solo');
    expect(existsSync(join(dir, 'resources', 'docs', 'notes.md'))).toBe(true);
    expect(existsSync(join(dir, 'resources', 'mcp-local.json'))).toBe(false);
    expect(existsSync(join(dir, 'resources', 'solo.mjs'))).toBe(false);
  });
});
