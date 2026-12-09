// B5：--with 的正文以 `TODO:` / `Note:` / `https://` 开头时不能被当成路径。
// 路径判定收紧到显式包内路径（./ ../ 绝对/盘符/UNC）；scheme 形式只有在包内真存在时才当路径。

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { planIntent } from '../src/index.ts';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-modify-text-'));
  temps.push(dir);
  return dir;
}

function pack(patch: string): string {
  const dir = temp();
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'a.md'), '# 标题\n\n正文\n\n其它\n', 'utf8');
  writeFileSync(join(dir, 'patch.md'), '来自文件的内容\n', 'utf8');
  const indented = patch.split('\n').map((line) => (line.trim() === '' ? line : `  ${line}`)).join('\n');
  writeFileSync(join(dir, 'pack.yaml'), `apiVersion: packhub.dev/author/v0
pack: { name: acme/text, version: "0.1.0" }
parts:
  - id: doc
    kind: doc
    from: ./docs/a.md
integration:
  patch:
${indented}`, 'utf8');
  return dir;
}

function contents(result: ReturnType<typeof planIntent>): string[] {
  return (result.plan?.actions ?? [])
    .map((action) => ('content' in action && typeof action.content === 'string' ? action.content : undefined))
    .filter((value): value is string => typeof value === 'string');
}

describe('B5 modify 的 with 是正文还是路径', () => {
  it('以 TODO: / Note: / https:// 开头的正文按内联文本写，不报找不到文件', () => {
    const cases: [string, string][] = [
      ['# 标题', 'TODO: y'],
      ['正文', 'Note: 说明'],
      ['其它', 'https://example.com/x'],
    ];
    for (const [anchor, text] of cases) {
      const result = planIntent({
        dir: pack(`  - part: doc
    at: "${anchor}"
    with: "${text}"
`),
      });
      expect(result.issues.filter((i) => i.severity === 'error'), text).toEqual([]);
      expect(contents(result).join('\n'), text).toContain(text);
    }
  });

  it('显式 ./patch.md 仍按文件读，写进去的是文件内容', () => {
    const result = planIntent({
      dir: pack(`  - part: doc
    at: "正文"
    with: "./patch.md"
`),
    });
    expect(result.issues.filter((i) => i.severity === 'error')).toEqual([]);
    const text = contents(result).join('\n');
    expect(text).toContain('来自文件的内容');
    expect(text).not.toContain('./patch.md');
  });

  it('原件不动：plan 只读，不把替换结果写回源文件', () => {
    const dir = pack(`  - part: doc
    at: "正文"
    with: "TODO: y"
`);
    planIntent({ dir });
    expect(readFileSync(join(dir, 'docs', 'a.md'), 'utf8')).toContain('正文');
    expect(readFileSync(join(dir, 'docs', 'a.md'), 'utf8')).not.toContain('TODO: y');
  });
});
