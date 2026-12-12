import { describe, it, expect } from 'vitest';
import { newNote } from '../notes.ts';

describe('随手记 newNote', () => {
  it('标题+内容生成 md 文本，标题进 H1，内容保留', () => {
    const note = newNote('微信写作要点', '第一条链接\n第二条', 1, 'fixed');
    expect(note.title).toBe('微信写作要点');
    expect(note.text).toContain('# 微信写作要点');
    expect(note.text).toContain('第一条链接');
    expect(note.text.endsWith('\n')).toBe(true);
    expect(note.file.endsWith('.md')).toBe(true);
  });

  it('标题为空时用「随手记」，内容照存', () => {
    const note = newNote('', 'https://example.com/a', 2, 'fixed');
    expect(note.title).toBe('随手记');
    expect(note.text).toContain('# 随手记');
    expect(note.text).toContain('https://example.com/a');
    expect(note.id).toMatch(/^note-/);
  });

  it('同标题同内容不同时刻得到不同 id，不覆盖', () => {
    const a = newNote('x', 'y', 1, 's1');
    const b = newNote('x', 'y', 2, 's2');
    expect(a.id).not.toBe(b.id);
  });

  it('id 文件名安全：只含小写字母数字与连字符', () => {
    const note = newNote('我的 / 链接: A&B?', '内容', 3, 'fixed');
    expect(note.id).toMatch(/^[a-z0-9-]+$/);
    expect(note.file).toBe(`${note.id}.md`);
  });
});
