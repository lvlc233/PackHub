import { describe, expect, it } from 'vitest';
import { applyAnchor } from '../src/plan.ts';

describe('applyAnchor 换行处理', () => {
  it('纯 LF：按节替换', () => {
    const result = applyAnchor('a\n# 标题\nb\n', '# 标题', 'replace', 'X');
    expect(result).toEqual({ ok: true, text: 'a\nX\n' });
  });

  it('纯 CRLF：按节替换', () => {
    const result = applyAnchor('a\r\n# 标题\r\nb\r\n', '# 标题', 'replace', 'X');
    expect(result).toEqual({ ok: true, text: 'a\r\nX\r\n' });
  });

  it('混合换行（正文 LF、末尾 CRLF）：仍能命中', () => {
    const result = applyAnchor('a\n# 标题\nb\r\n', '# 标题', 'replace', 'X');
    expect(result.ok).toBe(true);
    expect(result.ok && result.text).toContain('X');
  });

  it('CRLF 原文 + LF 替换：不产生孤立 LF', () => {
    const result = applyAnchor('a\r\n# 标题\r\nb\r\n', '# 标题', 'replace', 'X\nY');
    expect(result).toEqual({ ok: true, text: 'a\r\nX\r\nY\r\n' });
  });
});
