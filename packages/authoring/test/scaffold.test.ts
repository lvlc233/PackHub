// 作者动作：new / add / explain 与 ship / diff。

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { addPart, explainPack, newPack } from '../src/scaffold.ts';
import { build } from '../src/build.ts';
import { shipPack } from '../src/ship.ts';
import { diffPack } from '../src/diff.ts';

const here = dirname(fileURLToPath(import.meta.url));
const temps: string[] = [];

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-author-cli-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('new / add / explain', () => {
  it('new 创建的包不带演示 about：提示句只做占位，不写进数据', () => {
    const dir = temp();
    expect(newPack({ name: 'acme/blank', dir }).ok).toBe(true);
    const text = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    expect(text).not.toContain('一句话说清');
    expect(text).not.toMatch(/^about:/m);
  });

  it('new 创建 pack.yaml，add 成功后 explain 能列出部件', () => {
    const dir = temp();
    expect(newPack({ name: 'acme/kit', dir }).ok).toBe(true);
    mkdirSync(join(dir, 'skills/review'), { recursive: true });
    writeFileSync(join(dir, 'skills/review/SKILL.md'), '# review\n');
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs/rubric.md'), '# rubric\n');

    expect(addPart({ dir, kind: 'skill', from: './skills/review' }).ok).toBe(true);
    expect(addPart({ dir, kind: 'doc', from: './docs/rubric.md' }).ok).toBe(true);

    const explained = explainPack(dir);
    expect(explained.ok).toBe(true);
    expect(explained.lines.join('\n')).toContain('review（skill）');
    expect(explained.lines.join('\n')).toContain('rubric（doc）');
  });

  it('add 写坏条目不落盘：mcp 本地来源直接拒绝，文件保持原样', () => {
    const dir = temp();
    newPack({ name: 'acme/kit', dir });
    writeFileSync(join(dir, 'server.mjs'), 'console.log(1)\n');
    const before = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    const result = addPart({ dir, kind: 'mcp', from: './server.mjs' });
    expect(result.ok).toBe(false);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toBe(before);
  });
});

describe('ship / diff', () => {
  it('build → ship 给齐回执 5 项；改意图后 ship 因过期拒绝', async () => {
    const dir = temp();
    cpSync(join(here, 'fixtures/valid/ship'), dir, { recursive: true });
    const registry = temp();
    const built = await build({ dir });
    expect(built.ok).toBe(true);
    const shipped = await shipPack({ dir, registry });
    expect(shipped.ok).toBe(true);
    expect(shipped.receipt?.registry).toBe(registry);
    expect(shipped.receipt?.versionDir.replace(/\\/g, '/')).toContain('packs/acme/ship-kit/0.1.0');
    expect(shipped.receipt?.phub.endsWith('.phub')).toBe(true);
    expect(shipped.receipt?.contentHash).toMatch(/^sha256-/);
    expect(shipped.receipt?.index).toBe('created');
    expect(existsSync(join(registry, 'index.json'))).toBe(true);

    writeFileSync(join(dir, 'pack.yaml'), `${readFileSync(join(dir, 'pack.yaml'), 'utf8')}\n# touch\n`);
    const stale = await shipPack({ dir, registry });
    expect(stale.ok).toBe(false);
    expect(stale.issues[0]?.message).toContain('过期');
  });

  it('diff 能看出新增部件', async () => {
    const dir = temp();
    cpSync(join(here, 'fixtures/valid/ship'), dir, { recursive: true });
    await build({ dir });
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs/extra.md'), '# extra\n');
    expect(addPart({ dir, kind: 'doc', from: './docs/extra.md' }).ok).toBe(true);
    const result = diffPack(dir);
    expect(result.ok).toBe(true);
    expect(result.parts.added).toEqual(['extra']);
  });
});

