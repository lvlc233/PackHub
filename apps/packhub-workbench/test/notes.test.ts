import { describe, it, expect } from 'vitest';
import { newNote, renameNoteText } from '../notes.ts';

describe('创建 md：显示名与 id 分层', () => {
  it('中文显示名原样进正文 H1，id 是合法 ASCII slug', () => {
    const note = newNote('微信写作要点', '第一条链接\n第二条', 1, 'fixed');
    expect(note.name).toBe('微信写作要点');
    expect(note.text).toContain('# 微信写作要点');
    expect(note.text).toContain('第一条链接');
    expect(note.id).toMatch(/^[a-z][a-z0-9-]*$/);
    expect(note.id).toMatch(/^note-/); // 中文压不出 slug，回退 note
    expect(note.file).toBe(`${note.id}.md`);
  });

  it('英文显示名进 slug，名字原样保留', () => {
    const note = newNote('Review Tips', 'content', 2, 'fixed');
    expect(note.id).toMatch(/^review-tips-/);
    expect(note.name).toBe('Review Tips');
    expect(note.text).toContain('# Review Tips');
  });

  it('名字为空时用「未命名资料」', () => {
    const note = newNote('', 'https://example.com/a', 3, 'fixed');
    expect(note.name).toBe('未命名资料');
    expect(note.text).toContain('# 未命名资料');
    expect(note.text).toContain('https://example.com/a');
  });

  it('同名字同内容不同时刻得到不同 id，不覆盖', () => {
    const a = newNote('x', 'y', 1, 's1');
    const b = newNote('x', 'y', 2, 's2');
    expect(a.id).not.toBe(b.id);
  });

  it('改名只重写 H1，保留正文与 id 文件名', () => {
    const note = newNote('旧名', '正文第一行\n正文第二行', 4, 'fixed');
    const renamed = renameNoteText(note.text, '新名字');
    expect(renamed.startsWith('# 新名字\n')).toBe(true);
    expect(renamed).toContain('正文第一行');
    expect(renamed).toContain('正文第二行');
    expect(renamed).not.toContain('# 旧名');
  });
});
