// build：v0 目录 + 锁 + 归档；同一意图构建两次字节一致。

import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPack } from '@packhub/kernel';
import { afterEach, describe, expect, it } from 'vitest';
import { build } from '../src/build.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures/valid/basic');
const temps: string[] = [];

function copyFixture(): string {
  const work = mkdtempSync(join(tmpdir(), 'packhub-build-test-'));
  cpSync(fixture, work, { recursive: true });
  temps.push(work);
  return work;
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('build', () => {
  it('产出合法的 v0 包目录、锁与归档', async () => {
    const dir = copyFixture();
    const result = await build({ dir });
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    const v0 = join(dir, 'build', 'v0');
    expect(existsSync(join(v0, 'packhub.yaml'))).toBe(true);
    expect(existsSync(join(v0, 'packhub.lock.json'))).toBe(true);
    expect(existsSync(join(v0, 'skills/review/SKILL.md'))).toBe(true);
    expect(result.artifact && existsSync(result.artifact)).toBe(true);
    expect(result.stamp?.intentHash).toMatch(/^sha256-/);

    const ctx = loadPack(v0);
    expect(ctx.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(ctx.manifest?.resources.map((r) => r.id)).toEqual(['review', 'lint', 'rubric', 'tool']);
  });

  it('同一意图构建两次，manifest / 锁 / stamp 字节一致', async () => {
    const dir = copyFixture();
    const first = await build({ dir });
    const read = (name: string) => readFileSync(join(dir, 'build', 'v0', name), 'utf8');
    const snapshot = {
      manifest: read('packhub.yaml'),
      lock: read('packhub.lock.json'),
      stamp: readFileSync(join(dir, 'build', 'stamp.json'), 'utf8'),
    };
    await build({ dir });
    expect(read('packhub.yaml')).toBe(snapshot.manifest);
    expect(read('packhub.lock.json')).toBe(snapshot.lock);
    expect(readFileSync(join(dir, 'build', 'stamp.json'), 'utf8')).toBe(snapshot.stamp);
    expect(first.stamp).toEqual(secondStamp(dir));
  });
});

function secondStamp(dir: string) {
  return JSON.parse(readFileSync(join(dir, 'build', 'stamp.json'), 'utf8'));
}
