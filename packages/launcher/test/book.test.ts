import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BOOK_API_VERSION,
  advance,
  bookView,
  emptyState,
  parseBook,
  readState,
  renderHtml,
  renderText,
  type Book,
  type BookView,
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
        { id: 'draft', title: '初稿', next: '写进 drafts/draft.md', track: 'side' },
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
function pal(args: string[], cwd: string): Outcome {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PACKHUB_HOME: HOME,
    PACKHUB_INSTANCES: join(HOME, 'instances'),
  };
  delete env.NODE_ENV;
  delete env.TEST;
  delete env.PAL_DEBUG;
  const res = spawnSync(process.execPath, ['--experimental-strip-types', BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    env,
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** 造一个"已安装"的根：state 指向 config part 里的 book.json。 */
function installedRoot(book: Book): string {
  const root = temp();
  mkdirSync(join(root, '.packhub', 'config'), { recursive: true });
  writeFileSync(join(root, '.packhub', 'config', 'book.json'), JSON.stringify(book), 'utf8');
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
          written: [{ path: '.packhub/config/book.json', base: 'root' }],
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

  it('证据没齐不改状态；齐了才推进，current 由 done 算出', () => {
    const book = fixtureBook();
    const root = temp();
    const before = emptyState('demo@1');
    const missing = advance(root, book, before, 'topic');
    expect(missing.ok).toBe(false);
    expect(missing.failures[0]?.reason).toBe('文件不存在');
    expect(missing.state.done).toEqual([]);

    mkdirSync(join(root, 'hunt'), { recursive: true });
    writeFileSync(join(root, 'hunt', 'topic.md'), '', 'utf8');
    // 空文件里即使补上关键词也不够：minBytes 也要过，不能靠关键词蒙混。
    const short = advance(root, book, before, 'topic');
    expect(short.ok).toBe(false);
    expect(short.failures[0]?.reason).toContain('字节');

    writeFileSync(join(root, 'hunt', 'topic.md'), '写给读者的一份足够长的选题记录，已经补齐了内容', 'utf8');
    const after = advance(root, book, before, 'topic', '第一轮选题');
    expect(after.ok).toBe(true);
    expect(after.state.done).toEqual(['topic']);
    expect(after.state.events).toEqual([
      { at: expect.any(String), stage: 'topic', note: '第一轮选题' },
    ]);

    const view = bookView(book, after.state);
    expect(view.current).toBe('draft');
    expect(view.stages.map((s) => s.status)).toEqual(['done', 'current']);
    expect(view.total).toBe(2);
  });

  it('HTML 自包含、按 track 分组、转义输入，且同一状态输出一致', () => {
    const book = fixtureBook();
    const state = emptyState('demo@1');
    const view = bookView(book, state);
    const html = renderHtml(view);
    expect(html).toContain('主线');
    expect(html).toContain('支线');
    expect(html).toContain('当前');
    expect(html).toContain('<!doctype html>');
    expect(renderHtml(bookView(book, state))).toBe(html);

    const done = bookView(book, { ...emptyState('demo@1'), done: ['topic', 'draft'] });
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
    const escaped = renderHtml(bookView(evil, emptyState()));
    expect(escaped).toContain('&lt;script&gt;');
    expect(escaped).not.toContain('<script>');
  });
});

describe('pal book（CLI 级）', () => {
  it('一条命令给出结构化状态和一个能点开的 HTML；证据驱动推进', () => {
    const root = installedRoot(fixtureBook());

    const status = pal(['book', '--json', '--project', root], root);
    expect(status.status, status.stderr).toBe(0);
    const view = JSON.parse(status.stdout) as BookView;
    expect(view.current).toBe('topic');
    expect(view.html).toBe(join(root, '.packhub', 'book.html'));
    expect(existsSync(view.html!)).toBe(true);
    expect(readFileSync(view.html!, 'utf8')).toContain('测试任务书');

    const blocked = pal(['book', 'advance', 'topic', '--project', root], root);
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain('文件不存在');
    expect(readState(root).done).toEqual([]);

    mkdirSync(join(root, 'hunt'), { recursive: true });
    writeFileSync(join(root, 'hunt', 'topic.md'), '写给读者的一件足够长的事，用来证明证据已经齐了', 'utf8');
    const advanced = pal(['book', 'advance', 'topic', '--project', root], root);
    expect(advanced.status, advanced.stderr).toBe(0);
    expect(advanced.stdout).toContain('进度页');
    expect(readState(root).done).toEqual(['topic']);
    expect(readState(root).events).toHaveLength(1);

    const plain = pal(['book', '--project', root], root);
    expect(plain.status, plain.stderr).toBe(0);
    expect(plain.stdout).toContain('✓ 选题');
    expect(plain.stdout).toContain('▶ 初稿');
  });
});
