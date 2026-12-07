// B7：import 往返保真——命令部件的 from 是目录本身（不是父目录），planHash 不变。

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { build, importV0, planIntent } from '../src/index.ts';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-import-command-'));
  temps.push(dir);
  return dir;
}

function pack(): string {
  const dir = temp();
  mkdirSync(join(dir, 'tools', 'tool'), { recursive: true });
  writeFileSync(join(dir, 'tools', 'tool', 'run.mjs'), "console.log('ok')\n", 'utf8');
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'a.md'), '# 文档\n', 'utf8');
  writeFileSync(join(dir, 'pack.yaml'), `apiVersion: packhub.dev/author/v0
pack: { name: acme/command-import, version: "0.1.0" }
parts:
  - id: tool
    kind: command
    from: ./tools/tool
    commands:
      - name: do
        run: run.mjs
        usage: do
  - id: doc
    kind: doc
    from: ./docs/a.md
`, 'utf8');
  return dir;
}

describe('B7 import 命令部件往返', () => {
  it('导入后的 from 仍是 ./tools/tool，planHash 与原意图一致', async () => {
    const source = pack();
    const built = await build({ dir: source });
    expect(built.ok).toBe(true);
    expect(built.v0Dir).toBeTruthy();

    const before = planIntent({ dir: source });
    expect(before.plan?.planHash).toBeTruthy();

    const out = temp();
    const imported = importV0(built.v0Dir!, { to: out, write: true });
    expect(imported.ok).toBe(true);
    expect(imported.refused).toEqual([]);

    const yaml = readFileSync(join(out, 'pack.yaml'), 'utf8');
    expect(yaml).toContain('from: ./tools/tool');
    expect(yaml).not.toMatch(/from: \.\/tools\s*$/m);

    const after = planIntent({ dir: out });
    expect(after.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    expect(after.plan?.planHash).toBe(before.plan?.planHash);
  });
});
