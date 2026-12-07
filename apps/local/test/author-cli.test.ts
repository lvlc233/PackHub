// CLI 冒烟：新作者命令真的能跑通（new → add → check → build → ship）。

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '../src/bin.ts');
const temps: string[] = [];

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-cli-'));
  temps.push(dir);
  return dir;
}

function packhub(args: string[], cwd: string): { code: number; out: string; err: string } {
  try {
    const out = execFileSync(process.execPath, ['--experimental-strip-types', bin, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out, err: '' };
  } catch (err) {
    const failure = err as { status?: number; stdout?: string; stderr?: string };
    return { code: failure.status ?? 1, out: String(failure.stdout ?? ''), err: String(failure.stderr ?? '') };
  }
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('作者 CLI', () => {
  it('new → add → wire → explain', () => {
    const dir = temp();
    expect(packhub(['new', 'acme/kit', '.'], dir).code).toBe(0);
    mkdirSync(join(dir, 'skills/review'), { recursive: true });
    writeFileSync(join(dir, 'skills/review/SKILL.md'), '# review\n');
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs/rubric.md'), '# rubric\n');

    expect(packhub(['add', 'skill', './skills/review', '--dir', '.'], dir).code).toBe(0);
    expect(packhub(['add', 'doc', './docs/rubric.md', '--dir', '.'], dir).code).toBe(0);
    const wired = packhub(['wire', 'review', '--needs', 'rubric', '--dir', '.'], dir);
    expect(wired.code).toBe(0);
    const explained = packhub(['explain'], dir);
    expect(explained.code).toBe(0);
    expect(explained.out).toContain('skill/review@1');
    expect(explained.out).toContain('需要 rubric');
  });

  it('check 给矩阵；--require 不满足时退 1', () => {
    const dir = prepared();
    const ok = packhub(['check', '--host', 'claude-code', '--json'], dir);
    expect(ok.code).toBe(0);
    const parsed = JSON.parse(ok.out) as { ok: boolean; hosts: { host: string; project: { status: string } }[] };
    expect(parsed.ok).toBe(true);
    expect(parsed.hosts[0]?.project.status).toBe('可安装');

    const dsh = packhub(['check', '--host', 'dsh', '--json'], dir);
    expect(dsh.code).toBe(0);
    expect((JSON.parse(dsh.out) as { hosts: { project?: { status: string } }[] }).hosts[0]?.project?.status).toBe('不完整');

    const strict = packhub(['check', '--host', 'dsh', '--require', 'dsh:project'], dir);
    expect(strict.code).toBe(1);
  });

  it('build → ship：产物与回执', () => {
    const dir = prepared();
    const built = packhub(['build', '--no-check'], dir);
    expect(built.code).toBe(0);
    expect(existsSync(join(dir, 'build', 'v0', 'packhub.yaml'))).toBe(true);
    const registry = temp();
    const shipped = packhub(['ship', '--to', registry], dir);
    expect(shipped.code).toBe(0);
    expect(shipped.out).toContain('内容指纹');
    expect(existsSync(join(registry, 'index.json'))).toBe(true);
  });

  it('用法错退 2：不认识的部件种类', () => {
    const dir = prepared();
    expect(packhub(['add', 'tool2', './x', '--dir', '.'], dir).code).toBe(2);
  });
});

function prepared(): string {
  const dir = temp();
  expect(packhub(['new', 'acme/kit', '.'], dir).code).toBe(0);
  mkdirSync(join(dir, 'skills/review'), { recursive: true });
  writeFileSync(join(dir, 'skills/review/SKILL.md'), '# review\n');
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs/rubric.md'), '# rubric\n');
  expect(packhub(['add', 'skill', './skills/review', '--dir', '.'], dir).code).toBe(0);
  expect(packhub(['add', 'doc', './docs/rubric.md', '--dir', '.'], dir).code).toBe(0);
  expect(packhub(['wire', 'review', '--needs', 'rubric', '--dir', '.'], dir).code).toBe(0);
  const pack = readFileSync(join(dir, 'pack.yaml'), 'utf8').replace('visibility: private', 'visibility: public');
  writeFileSync(join(dir, 'pack.yaml'), pack);
  return dir;
}
