// verify 对带 command 检查的包真跑：装进临时目录、执行 checks.run，再按退出码判 pass/fail。

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { verifyIntent } from '../src/index.ts';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-verify-checks-'));
  temps.push(dir);
  return dir;
}

/** 一个本地 doc + 一条作者写的 command 检查。 */
function pack(run: string[]): string {
  const dir = temp();
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'a.md'), '# 标题\n\n正文\n', 'utf8');
  writeFileSync(join(dir, 'pack.yaml'), `apiVersion: packhub.dev/author/v0
pack: { name: acme/checks, version: "0.1.0" }
parts:
  - id: doc
    kind: doc
    from: ./docs/a.md
checks:
  - run: ${JSON.stringify(run)}
`, 'utf8');
  return dir;
}

describe('verify 真跑 command 检查', () => {
  it('退出码 0 → command 检查 pass，verify 整体 ok', async () => {
    const result = await verifyIntent({ dir: pack(['node', '-e', 'process.exit(0)']) });
    expect(result.ok).toBe(true);
    expect(result.plan?.planHash).toBeTruthy();
    expect(result.results).toHaveLength(1);
    expect(result.results?.[0]).toMatchObject({ type: 'command', status: 'pass' });
    expect(result.results?.[0]?.detail).toContain('退出码 0');
  });

  it('命令真被执行：stdout 出现在 detail 里', async () => {
    const result = await verifyIntent({ dir: pack(['node', '-e', "console.log('verify-ran')"]) });
    expect(result.ok).toBe(true);
    expect(result.results?.[0]?.status).toBe('pass');
    expect(result.results?.[0]?.detail).toContain('verify-ran');
  });

  it('退出码 7 → command 检查 fail，verify 整体 not ok（不是跳过）', async () => {
    const result = await verifyIntent({ dir: pack(['node', '-e', 'process.exit(7)']) });
    expect(result.ok).toBe(false);
    expect(result.results?.[0]).toMatchObject({ type: 'command', status: 'fail' });
    expect(result.results?.[0]?.detail).toContain('退出码 7');
  });
});
