// 12 个错误 fixture 的可执行断言：文件 + 行号 + 字段 + 消息必须命中。
// 断言数据在 test/fixtures/probes.json（与 tmp/rebuild/fixtures/probes.json 同源）。

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../src/intent.ts';
import { compileIntent } from '../src/compile.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, 'fixtures');

interface ProbeCase {
  id: string;
  cmd: 'check' | 'build' | 'import';
  exit: number;
  expect?: { file: string; line: number; field: string; messageContains: string[] }[];
  refusedContains?: string[];
}

const probes = JSON.parse(readFileSync(join(fixtures, 'probes.json'), 'utf8')) as {
  cases: ProbeCase[];
};

const cases = probes.cases.filter((c) => c.cmd === 'check' || c.cmd === 'build');

describe('意图错误探针（12 例错误 + 4 类反例）', () => {
  it('探针数量是冻结的 12 条', () => {
    // 04-unknown-kind 已删：未知标签合法后它由 unknown-tag.test.ts 守门，不再属于错误探针
    expect(cases.length).toBe(12);
  });

  for (const c of cases) {
    it(c.id, () => {
      const dir = join(fixtures, c.id);
      const loaded = parseIntent(readFileSync(join(dir, 'pack.yaml'), 'utf8'), 'pack.yaml');
      const compiled = compileIntent(loaded.intent, {
        dir,
        mode: c.cmd === 'build' ? 'build' : 'check',
        line: loaded.line,
        file: 'pack.yaml',
      });
      const errors = [...loaded.issues.items, ...compiled.issues.items].filter((i) => i.severity === 'error');
      expect(errors.length, `应当有错误，实际 0 条`).toBeGreaterThan(0);
      for (const expected of c.expect ?? []) {
        const hit = errors.find(
          (issue) =>
            issue.file === expected.file &&
            issue.line === expected.line &&
            issue.field === expected.field &&
            expected.messageContains.every((part) => issue.message.includes(part)),
        );
        expect(
          hit,
          `找不到期望的问题：${expected.file}:${expected.line} ${expected.field} 含 ${expected.messageContains.join(' / ')}；实际：${JSON.stringify(errors, null, 2)}`,
        ).toBeTruthy();
      }
    });
  }
});
