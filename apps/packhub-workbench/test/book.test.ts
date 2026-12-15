// 任务书作者面：模板创建 → pack.yaml 落部件 → 保存 → 读回；校验失败不写盘；包外路径拒绝写。
import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIntentFile, newPack, updateIntent } from '@packhub/authoring';
import { BOOK_API_VERSION, parseBook } from '@packhub/kernel';
import { bookPartEntries, createBookPart, saveBookPart, templateBook } from '../book.ts';

const tempDirs: string[] = [];

function makePack(): string {
  const root = mkdtempSync(join(tmpdir(), 'packhub-workbench-book-'));
  tempDirs.push(root);
  const dir = join(root, 'pack');
  const created = newPack({ dir, name: 'acme/book-test' });
  expect(created.ok).toBe(true);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('工作台任务书', () => {
  it('添加任务书：写模板 book.json，pack.yaml 出现 kind: book 部件，保存后可被 parseBook 解析', () => {
    const dir = makePack();
    const created = createBookPart(dir);
    expect(created.ok).toBe(true);
    expect(created.created).toBe(true);
    expect(created.partAdded).toBe(true);

    const loaded = loadIntentFile(join(dir, 'pack.yaml'));
    const part = (loaded.intent.parts ?? []).find((item) => item.kind === 'book');
    expect(part).toMatchObject({ id: 'book', kind: 'book', from: './book.json' });
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toContain('kind: book');

    const file = join(dir, 'book.json');
    expect(existsSync(file)).toBe(true);
    const template = parseBook(readFileSync(file, 'utf8'), './book.json');
    expect(template.stages.length).toBeGreaterThanOrEqual(3);
    expect(template.stages.some((stage) => (stage.evidence ?? []).length > 0)).toBe(true);
    expect(template.stages.some((stage) => (stage.evidence ?? []).length === 0)).toBe(true);

    const next = {
      apiVersion: BOOK_API_VERSION,
      title: '改过的任务书',
      about: '保存后能读回来',
      stages: [
        ...template.stages,
        { id: 'wrap-up', title: '收尾', purpose: '确认结果', next: '检查报告', track: '收尾', evidence: [{ path: 'out/report.md', minBytes: 10, contains: ['完成'] }] },
      ],
    };
    const saved = saveBookPart(dir, 'book', next);
    expect(saved.ok).toBe(true);
    const after = parseBook(readFileSync(file, 'utf8'), './book.json');
    expect(after.title).toBe('改过的任务书');
    expect(after.stages.map((stage) => stage.id)).toContain('wrap-up');
    expect(after.stages.at(-1)?.evidence?.[0]).toEqual({ path: 'out/report.md', minBytes: 10, contains: ['完成'] });

    const entries = bookPartEntries(dir);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.id).toBe('book');
    expect(entries[0]?.book?.title).toBe('改过的任务书');
    expect(entries[0]?.view?.stages[0]?.status).toBe('current');
  });

  it('保存校验拒绝重复 id，且不改动盘上的书', () => {
    const dir = makePack();
    expect(createBookPart(dir).ok).toBe(true);
    const file = join(dir, 'book.json');
    const before = readFileSync(file, 'utf8');
    const duplicated = {
      apiVersion: BOOK_API_VERSION,
      stages: [
        { id: 'same', title: '第一步' },
        { id: 'same', title: '第二步' },
      ],
    };
    const result = saveBookPart(dir, 'book', duplicated);
    expect(result.ok).toBe(false);
    expect(result.issues?.[0]?.code).toBe('book-invalid');
    expect(result.issues?.[0]?.message).toContain('重复');
    expect(readFileSync(file, 'utf8')).toBe(before);

    const badId = saveBookPart(dir, 'book', { apiVersion: BOOK_API_VERSION, stages: [{ id: 'Bad Id', title: '坏 id' }] });
    expect(badId.ok).toBe(false);
    expect(badId.issues?.[0]?.message).toContain('不合法');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('已有 book 部件：读回编辑并写回 part.from 指向的文件，不新建书', () => {
    const dir = makePack();
    mkdirSync(join(dir, 'tasks'), { recursive: true });
    const book = {
      apiVersion: BOOK_API_VERSION,
      title: '原书',
      stages: [{ id: 'one', title: '第一步', evidence: [{ path: 'out.md' }] }],
    };
    writeFileSync(join(dir, 'tasks', 'guide.json'), `${JSON.stringify(book, null, 2)}\n`, 'utf8');
    const added = updateIntent(dir, (intent) => {
      intent.parts = intent.parts ?? [];
      intent.parts.push({ id: 'guide', kind: 'book', from: './tasks/guide.json' });
    });
    expect(added.ok).toBe(true);

    const entries = bookPartEntries(dir);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: 'guide', path: 'tasks/guide.json' });
    expect(entries[0]?.book?.title).toBe('原书');

    const reopened = createBookPart(dir);
    expect(reopened.ok).toBe(true);
    expect(reopened.partAdded).toBe(false);
    expect(existsSync(join(dir, 'book.json'))).toBe(false);
    expect((loadIntentFile(join(dir, 'pack.yaml')).intent.parts ?? []).filter((item) => item.kind === 'book')).toHaveLength(1);

    const saved = saveBookPart(dir, 'guide', {
      ...book,
      title: '编辑后的书',
      stages: [
        { id: 'one', title: '第一步改' },
        { id: 'two', title: '第二步', purpose: '补一步' },
      ],
    });
    expect(saved.ok).toBe(true);
    expect(saved.path).toBe('tasks/guide.json');
    const after = parseBook(readFileSync(join(dir, 'tasks', 'guide.json'), 'utf8'), './tasks/guide.json');
    expect(after.title).toBe('编辑后的书');
    expect(after.stages.map((stage) => stage.id)).toEqual(['one', 'two']);
  });

  it('包外路径的任务书部件拒绝写盘', () => {
    const dir = makePack();
    const outside = join(dir, '..', 'outside.json');
    writeFileSync(outside, `${JSON.stringify(templateBook(), null, 2)}\n`, 'utf8');
    writeFileSync(join(dir, 'pack.yaml'), [
      'apiVersion: packhub.dev/author/v0',
      'pack:',
      '  name: acme/book-test',
      '  version: "0.1.0"',
      '  title: 未命名整合包',
      '  visibility: private',
      'parts:',
      '  - id: evil',
      '    kind: book',
      '    from: ./../outside.json',
      '',
    ].join('\n'), 'utf8');
    const before = readFileSync(outside, 'utf8');
    const result = saveBookPart(dir, 'evil', { ...templateBook(), title: '改包外文件' });
    expect(result.ok).toBe(false);
    expect(result.issues?.[0]?.code).toBe('book-outside');
    expect(readFileSync(outside, 'utf8')).toBe(before);
  });
});
