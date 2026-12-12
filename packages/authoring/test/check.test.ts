// check：真装 + L1 断言 + L2 表 → 五档结论。

import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { checkPack } from '../src/check.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures/valid/basic');
const temps: string[] = [];

function copyFixture(name = 'valid/basic'): string {
  const work = mkdtempSync(join(tmpdir(), 'packhub-check-test-'));
  cpSync(join(here, 'fixtures', name), work, { recursive: true });
  temps.push(work);
  return work;
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('checkPack', () => {
  it('dsh 项目不完整、dsh 独立环境需启动、claude 项目可安装', async () => {
    const dir = copyFixture();
    const result = await checkPack({ dir, hosts: ['dsh', 'claude-code'] });
    expect(result.ok).toBe(true);
    const dsh = result.hosts.find((h) => h.host === 'dsh')!;
    const claude = result.hosts.find((h) => h.host === 'claude-code')!;
    expect(dsh.project?.status).toBe('不完整');
    expect(dsh.home?.status).toBe('需启动');
    expect(claude.project?.status).toBe('可安装');
    expect(claude.home?.status).toBe('需启动');
  });

  it('antigravity 项目与独立环境都可安装：工作区布局与读取依据对上', async () => {
    const dir = copyFixture();
    const result = await checkPack({ dir, hosts: ['antigravity'] });
    expect(result.ok).toBe(true);
    const host = result.hosts.find((h) => h.host === 'antigravity')!;
    expect(host.project?.status).toBe('可安装');
    expect(host.home?.status).toBe('可安装');
  });

  it('坏包（本地 mcp）check 直接失败', async () => {
    const dir = copyFixture('05-mcp-missing-start');
    const result = await checkPack({ dir, hosts: ['dsh'] });
    expect(result.ok).toBe(false);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('--require claude-code:project 通过，require dsh:project 因不完整而失败', async () => {
    const dir = copyFixture();
    const ok = await checkPack({ dir, hosts: ['claude-code'], require: ['claude-code:project'] });
    expect(ok.ok).toBe(true);
    const bad = await checkPack({ dir, hosts: ['dsh'], require: ['dsh:project'] });
    expect(bad.ok).toBe(false);
  });
});
