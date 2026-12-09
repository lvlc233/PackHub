import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planIntent, verifyIntent } from '../src/index.ts';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'packhub-preview-'));
}

function pack(): string {
  const dir = tmp();
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'a.md'), '# 标题\n\n正文\n', 'utf8');
  writeFileSync(join(dir, 'pack.yaml'), `apiVersion: packhub.dev/author/v0
pack:
  name: acme/preview
  version: "0.1.0"
parts:
  - id: doc
    kind: doc
    from: ./docs/a.md
integration:
  patch:
    - part: doc
      at: "# 标题"
      with: "# 我的标题"
`, 'utf8');
  return dir;
}

describe('意图预览', () => {
  it('plan 编译出计划，补丁变成写动作', () => {
    const result = planIntent({ dir: pack() });
    expect(result.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(result.plan).toBeTruthy();
    const write = result.plan?.actions.find((a) => a.op === 'write' && 'content' in a);
    expect(write && 'content' in write ? write.content : '').toContain('我的标题');
  });

  it('verify 装到临时目录并跑检查', async () => {
    const result = await verifyIntent({ dir: pack() });
    expect(result.ok).toBe(true);
    expect(result.results).toEqual([]);
  });

  it('plan 对不存在的部件报错', () => {
    const dir = pack();
    writeFileSync(join(dir, 'pack.yaml'), `apiVersion: packhub.dev/author/v0
pack:
  name: acme/preview
  version: "0.1.0"
parts:
  - id: doc
    kind: doc
    from: ./docs/a.md
integration:
  patch:
    - part: nope
      with: x
`, 'utf8');
    const result = planIntent({ dir });
    expect(result.plan).toBeUndefined();
    expect(result.issues.some((i) => i.message.includes('nope'))).toBe(true);
  });
});
