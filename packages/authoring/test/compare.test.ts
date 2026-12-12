// compare-v0：三个旧版 v0 包（从 registry 移出的 fixture）在"v0 安装计划"与"导入/作者意图再编译后的计划"上一致。

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareV0 } from '../src/compare.ts';
import { importV0 } from '../src/import.ts';

const here = dirname(fileURLToPath(import.meta.url));
const registry = join(here, '../../..', 'test/fixtures/v0-packs/lvlc233');

describe('compareV0（已发布包）', () => {
  it('doc-review：落点与接线一致', () => {
    const result = compareV0(join(registry, 'doc-review/0.1.0'));
    expect(result.differences, result.differences.join('\n')).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('team-conventions：落点与接线一致', () => {
    const result = compareV0(join(registry, 'team-conventions/0.0.2'));
    expect(result.differences, result.differences.join('\n')).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('导入到作者目录后，与 v0 比对仍一致', () => {
    const work = mkdtempSync(join(tmpdir(), 'packhub-compare-'));
    try {
      const imported = importV0(join(registry, 'doc-review/0.1.0'), { to: work });
      expect(imported.ok).toBe(true);
      const result = compareV0(join(registry, 'doc-review/0.1.0'), work);
      expect(result.differences, result.differences.join('\n')).toEqual([]);
      expect(result.ok).toBe(true);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('remote-demo：落点与接线一致', () => {
    const result = compareV0(join(registry, 'remote-demo/0.0.1'));
    expect(result.differences, result.differences.join('\n')).toEqual([]);
    expect(result.ok).toBe(true);
  });
});
