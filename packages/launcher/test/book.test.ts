import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BOOK_API_VERSION,
  emptyBookState as emptyState,
  parseBook,
  type Book,
  type BookView,
} from '@packhub/kernel';
import {
  advance,
  bookView,
  confirm,
  renderHtml,
  renderText,
} from '../src/book.ts';

const BIN = fileURLToPath(new URL('../src/bin.ts', import.meta.url));
const HOME = mkdtempSync(join(tmpdir(), 'pal-book-home-'));
const dirs: string[] = [];
afterAll(() => {
  rmSync(HOME, { recursive: true, force: true });
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pal-book-'));
  dirs.push(dir);
  return dir;
}

function fixtureBook(): Book {
  return parseBook(
    JSON.stringify({
      apiVersion: BOOK_API_VERSION,
      title: '测试任务书',
      about: '从选题到初稿',
      stages: [
        {
          id: 'topic',
          title: '选题',
          purpose: '定下写什么',
          next: '写进 hunt/topic.md',
          evidence: [{ path: 'hunt/topic.md', minBytes: 20, contains: ['读者'] }],
        },
        { id: 'people', title: '定人选', next: '问用户要写给谁' },
      ],
    }),
    'fixture',
  );
}

interface Outcome {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** 真起 CLI：agent 实际就是这么调的。PACKHUB_HOME 指到临时目录，不碰用户数据。 */
function pal(args: string[], cwd: string, extraEnv: Record<string, string> = {}): Outcome {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PACKHUB_HOME: HOME,
    PACKHUB_INSTANCES: join(HOME, 'instances'),
    ...extraEnv,
  };
  delete env.NODE_ENV;
  delete env.TEST;
  delete env.PAL_DEBUG;
  if (!('PACKHUB_INSTANCE_ROOT' in extraEnv)) delete env.PACKHUB_INSTANCE_ROOT;
  const res = spawnSync(process.execPath, ['--experimental-strip-types', BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    env,
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** 造一个"已安装"的根：书定义在 `.packhub/books/book.json`，外加 state.json 让根可被认出来。 */
function installedRoot(book: Book): string {
  const root = temp();
  mkdirSync(join(root, '.packhub', 'books'), { recursive: true });
  writeFileSync(join(root, '.packhub', 'books', 'book.json'), JSON.stringify(book), 'utf8');
  writeFileSync(
    join(root, '.packhub', 'state.json'),
    `${JSON.stringify({
      apiVersion: 'packhub.dev/state/v0',
      packs: {
        demo: {
          pack: 'demo',
          version: '1',
          planHash: 'x',
          installedAt: '2026-01-01T00:00:00.000Z',
          actions: [],
          written: [{ path: '.packhub/books/book.json', base: 'root' }],
        },
      },
    })}\n`,
    'utf8',
  );
  return root;
}

describe('任务书状态机（纯逻辑）', () => {
  it('拒绝不认识的版本与重复 stage id', () => {
    expect(() => parseBook('{"apiVersion":"x","stages":[]}', 'bad')).toThrow(/apiVersion/);
    expect(() =>
      parseBook(
        JSON.stringify({
          apiVersion: BOOK_API_VERSION,
          stages: [
            { id: 'a', title: 'A' },
            { id: 'a', title: 'A2' },
          ],
        }),
        'bad',
      ),
    ).toThrow(/重复/);
  });

  it('跨章节前置可以后声明，关键目标优先推荐，两种完成方式都不能跳过汇合条件', () => {
    const book = parseBook(JSON.stringify({ apiVersion: BOOK_API_VERSION, stages: [
      { id: 'bonus', title: '自由探索' },
      { id: 'ship', title: '交付', key: true, requires: ['write', 'cover'], evidence: [{ path: 'ready' }] },
      { id: 'write', track: '文案' }, { id: 'cover', track: '视觉' },
    ] }), 'book');
    const root = temp();
    writeFileSync(join(root, 'ready'), 'ok');
    const state = emptyState();
    const first = bookView(book, { done: [], events: [], updatedAt: '' });
    expect(first).toMatchObject({ goals: ['ship'], current: 'write', available: ['bonus', 'write', 'cover'] });
    expect(first.stages[3]?.leadsTo).toEqual(['ship']);
    const cover = confirm(book, state, 'book', 'cover').state;
    expect(bookView(book, cover.books.book!).stages[1]?.blockedBy).toEqual(['write']);
    for (const attempt of [confirm(book, cover, 'book', 'ship'), advance(root, book, cover, 'book', 'ship')]) {
      expect(attempt.ok).toBe(false);
      expect(attempt.state).toBe(cover);
      expect(attempt.failures[0]?.path).toBe('write');
    }
    const written = confirm(book, cover, 'book', 'write').state;
    expect(bookView(book, written.books.book!).current).toBe('ship');
    const shipped = advance(root, book, written, 'book', 'ship').state;
    expect(bookView(book, shipped.books.book!)).toMatchObject({ complete: false, available: ['bonus'] });
    expect(confirm(book, shipped, 'book', 'ship').already).toBe(true);
    const old = { done: ['ship'], events: [], updatedAt: '' };
    expect(bookView(book, old).stages[1]).toMatchObject({ status: 'done', blockedBy: [] });
  });

  it('拒绝无效依赖和错误资源引用形状', () => {
    const check = (stages: unknown[]) => parseBook(JSON.stringify({ apiVersion: BOOK_API_VERSION, stages }), 'book');
    expect(() => check([{ id: 'a', requires: ['a'] }])).toThrow(/自己/);
    expect(() => check([{ id: 'a', requires: ['b'] }])).toThrow(/不存在/);
    expect(() => check([{ id: 'a', requires: ['b'] }, { id: 'b', requires: ['a'] }])).toThrow(/循环/);
    expect(() => check([{ id: 'a', resources: ['x', ' x '] }])).toThrow(/重复/);
    expect(() => check([{ id: 'a', key: 'true' }])).toThrow(/布尔/);
    expect(() => check([{ id: 'a', requires: 'b' }])).toThrow(/数组/);
  });

  it('证据没齐不改状态；齐了才推进，current 由 done 算出', () => {
    const book = fixtureBook();
    const root = temp();
    const before = emptyState();
    const missing = advance(root, book, before, 'book', 'topic');
    expect(missing.ok).toBe(false);
    expect(missing.failures[0]?.reason).toBe('文件不存在');
    expect(missing.state.books.book).toBeUndefined();

    mkdirSync(join(root, 'hunt'), { recursive: true });
    writeFileSync(join(root, 'hunt', 'topic.md'), '', 'utf8');
    // 空文件里即使补上关键词也不够：minBytes 也要过，不能靠关键词蒙混。
    const short = advance(root, book, before, 'book', 'topic');
    expect(short.ok).toBe(false);
    expect(short.failures[0]?.reason).toContain('字节');

    writeFileSync(join(root, 'hunt', 'topic.md'), '写给读者的一份足够长的选题记录，已经补齐了内容', 'utf8');
    const after = advance(root, book, before, 'book', 'topic', '第一轮选题');
    expect(after.ok).toBe(true);
    expect(after.state.books.book?.done).toEqual(['topic']);
    expect(after.state.books.book?.events).toEqual([
      { at: expect.any(String), stage: 'topic', by: 'evidence', note: '第一轮选题' },
    ]);

    const view = bookView(book, after.state.books.book!);
    expect(view.current).toBe('people');
    expect(view.stages.map((s) => s.status)).toEqual(['done', 'current']);
    expect(view.stages[0]?.by).toBe('evidence');
    expect(view.total).toBe(2);
  });

  it('没有证据的步骤走人确认：advance 报要 confirm，confirm 写成 by=confirm', () => {
    const book = fixtureBook();
    const root = temp();
    const before = emptyState();
    const refused = advance(root, book, before, 'book', 'people');
    expect(refused.ok).toBe(false);
    expect(refused.failures[0]?.reason).toContain('pal book confirm');

    const done = confirm(book, before, 'book', 'people', '问过了');
    expect(done.ok).toBe(true);
    expect(done.state.books.book?.done).toEqual(['people']);
    expect(done.state.books.book?.events?.[0]).toMatchObject({ stage: 'people', by: 'confirm', note: '问过了' });
  });

  it('HTML 自包含、按 track 分组、转义输入，且同一状态输出一致', () => {
    const book = fixtureBook();
    const state = emptyState();
    const view = bookView(book, state.books.book ?? { done: [], events: [], updatedAt: '' });
    const html = renderHtml(view);
    expect(html).toContain('主线');
    expect(html).toContain('当前');
    expect(html).toContain('<!doctype html>');
    expect(renderHtml(bookView(book, { done: [], events: [], updatedAt: '' }))).toBe(html);

    const done = bookView(book, {
      done: ['topic', 'people'],
      events: [
        { at: '2026-01-01T00:00:00.000Z', stage: 'topic', by: 'evidence' },
        { at: '2026-01-01T00:00:01.000Z', stage: 'people', by: 'confirm' },
      ],
      updatedAt: '2026-01-01T00:00:01.000Z',
    });
    expect(done.complete).toBe(true);
    expect(renderHtml(done)).toContain('要不要开新会话');
    expect(renderText(done)).toContain('要不要开新会话');

    const evil = parseBook(
      JSON.stringify({
        apiVersion: BOOK_API_VERSION,
        stages: [{ id: 'a', title: '<script>alert(1)</script>' }],
      }),
      'evil',
    );
    const escaped = renderHtml(bookView(evil, { done: [], events: [], updatedAt: '' }));
    expect(escaped).toContain('&lt;script&gt;');
    expect(escaped).not.toContain('<script>');
  });
});

describe('pal book（CLI 级）', () => {
  it('一条命令给出结构化状态和一个能点开的 HTML；证据与人工确认两条路都通', () => {
    const root = installedRoot(fixtureBook());

    const status = pal(['book', '--json', '--project', root], root);
    expect(status.status, status.stderr).toBe(0);
    const view = JSON.parse(status.stdout) as BookView;
    expect(view.book).toBe('book');
    expect(view.current).toBe('topic');
    expect(view.html).toBe(join(root, '.packhub', 'book.html'));
    expect(existsSync(view.html!)).toBe(true);
    expect(readFileSync(view.html!, 'utf8')).toContain('测试任务书');

    const blocked = pal(['book', 'advance', 'topic', '--project', root], root);
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain('文件不存在');

    mkdirSync(join(root, 'hunt'), { recursive: true });
    writeFileSync(join(root, 'hunt', 'topic.md'), '写给读者的一件足够长的事，用来证明证据已经齐了', 'utf8');
    const advanced = pal(['book', 'advance', 'topic', '--project', root], root);
    expect(advanced.status, advanced.stderr).toBe(0);
    expect(advanced.stdout).toContain('进度页');
    expect(advanced.stdout).toContain('证据核实');

    const confirmed = pal(['book', 'confirm', 'people', '--project', root, '--note', '问过用户'], root);
    expect(confirmed.status, confirmed.stderr).toBe(0);
    expect(confirmed.stdout).toContain('人工确认');

    const plain = pal(['book', '--project', root], root);
    expect(plain.status, plain.stderr).toBe(0);
    expect(plain.stdout).toContain('✓ 选题（证据核实）');
    expect(plain.stdout).toContain('✓ 定人选（人工确认）');
    expect(plain.stdout).toContain('全部阶段已完成');

    const state = readFileSync(join(root, '.packhub', 'book-state.json'), 'utf8');
    expect(state).toContain('"people"');
    expect(state).toContain('"by": "confirm"');
  });

  it('show 只读所选任务和相邻关系，未解锁时不写进度', () => {
    const book = fixtureBook();
    book.stages.push({
      id: 'ship', title: '交付', key: true, criterion: '完成核对', resources: ['a', 'b'], requires: ['people'],
    });
    const root = installedRoot(book);
    const focus = pal(['book', 'show', 'ship', '--json'], root);
    expect(focus.status, focus.stderr).toBe(0);
    expect(JSON.parse(focus.stdout)).toMatchObject({
      available: false, stage: { id: 'ship', resources: ['a', 'b'], criterion: '完成核对', blockedBy: ['people'] },
      related: [{ id: 'people' }],
    });
    expect(focus.stdout).not.toContain('hunt/topic.md');
    expect(pal(['book', 'confirm', 'ship'], root).status).toBe(2);
    expect(existsSync(join(root, '.packhub', 'book-state.json'))).toBe(false);
    expect(pal(['book', 'confirm', 'people'], root).status).toBe(0);
    expect(JSON.parse(pal(['book', 'show', 'ship', '--json'], root).stdout).available).toBe(true);
  });

  it('不给 --project：从当前目录往上找，或用 PACKHUB_INSTANCE_ROOT', () => {
    const root = installedRoot(fixtureBook());
    const inner = join(root, 'work', 'sub');
    mkdirSync(inner, { recursive: true });

    const walked = pal(['book', '--json'], inner);
    expect(walked.status, walked.stderr).toBe(0);
    expect((JSON.parse(walked.stdout) as BookView).current).toBe('topic');

    const elsewhere = temp();
    const byEnv = pal(['book', '--json'], elsewhere, { PACKHUB_INSTANCE_ROOT: root });
    expect(byEnv.status, byEnv.stderr).toBe(0);
    expect((JSON.parse(byEnv.stdout) as BookView).book).toBe('book');
  });

  it('reset 只清这一本的进度，确认后生效', () => {
    const root = installedRoot(fixtureBook());
    writeFileSync(
      join(root, '.packhub', 'book-state.json'),
      JSON.stringify({
        apiVersion: 'packhub.dev/book-state/v0',
        books: {
          book: { done: ['topic'], events: [], updatedAt: '2026-01-01T00:00:00.000Z' },
          other: { done: ['x'], events: [], updatedAt: '2026-01-01T00:00:00.000Z' },
        },
      }),
      'utf8',
    );
    const reset = pal(['book', 'reset', '--yes', '--project', root], root);
    expect(reset.status, reset.stderr).toBe(0);
    const after = JSON.parse(readFileSync(join(root, '.packhub', 'book-state.json'), 'utf8')) as {
      books: Record<string, { done: string[] }>;
    };
    expect(after.books.book).toBeUndefined();
    expect(after.books.other?.done).toEqual(['x']);
  });
});
