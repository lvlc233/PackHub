// 任务书（book）：CLI 参数、BookView 解析、详情区块渲染（纯函数，不启动 Electron）。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadFirst, pick, repoRoot, withFakePal } from './_helpers.mjs';
import { escapeHtml } from '../../renderer/components/html.js';

const WIN_ONLY = { skip: process.platform !== 'win32' };

async function palApi() {
  const { mod, picked } = await loadFirst(['services/pal.js'], {
    hint: '桌面端任务书能力在 services/pal.js 的 buildPalArgs / shapeBook / book / bookConfirm。'
  });
  return {
    buildPalArgs: pick(mod, ['buildPalArgs'], { modulePath: picked }),
    shapeBook: pick(mod, ['shapeBook'], { modulePath: picked }),
    timeouts: pick(mod, ['TIMEOUTS'], { modulePath: picked }),
    book: mod.book,
    bookConfirm: mod.bookConfirm,
    picked
  };
}

async function detailApi() {
  const mod = await import(pathToFileURL(path.join(repoRoot, 'renderer/detail.js')).href);
  return { bookSection: mod.bookSection };
}

const hasPair = (args, flag, value) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] === value;
};

function codeOf(fn) {
  try {
    fn();
  } catch (err) {
    return err && err.code;
  }
  return undefined;
}

const ROOT = 'G:\\work\\proj with space';

const VIEW = {
  apiVersion: 'packhub.dev/book-state/v0',
  book: 'guide',
  title: '上手指南',
  about: '从零到一走一遍',
  current: 'c',
  done: ['a', 'b'],
  total: 4,
  complete: false,
  stages: [
    { id: 'a', title: '准备', status: 'done', by: 'evidence' },
    { id: 'b', title: '认领', status: 'done', by: 'confirm' },
    {
      id: 'c',
      title: '起草',
      purpose: '写出初稿',
      next: '运行生成器',
      track: 'main',
      evidence: [{ path: 'out/draft.md', minBytes: 10, contains: ['标题', '结论'] }],
      status: 'current'
    },
    { id: 'd', title: '收尾', status: 'todo' }
  ],
  html: 'G:\\work\\proj with space\\.packhub\\book.html'
};

const ctx = {
  pal: { bookConfirm: () => {} },
  fmt: { esc: escapeHtml }
};

test('book：pal book --project <root> --json（显式安装根）', async () => {
  const { buildPalArgs } = await palApi();
  const args = buildPalArgs('book', { root: ROOT });
  assert.deepEqual(args, ['book', '--project', ROOT, '--json']);
  assert.equal(args[2], ROOT, '安装根必须是独立 argv，带空格也不能被拆开');
});

test('book：缺安装根 → invalid-input', async () => {
  const { buildPalArgs } = await palApi();
  assert.equal(codeOf(() => buildPalArgs('book', {})), 'invalid-input');
  assert.equal(codeOf(() => buildPalArgs('book', { root: '  ' })), 'invalid-input');
});

test('bookConfirm：pal book confirm <stage> --project <root> [--note] --json', async () => {
  const { buildPalArgs } = await palApi();
  const plain = buildPalArgs('bookConfirm', { root: ROOT, stage: 'c' });
  assert.deepEqual(plain, ['book', 'confirm', 'c', '--project', ROOT, '--json']);
  const noted = buildPalArgs('bookConfirm', { root: ROOT, stage: 'c', note: '人工确认过了' });
  assert.ok(noted.includes('--note'));
  assert.ok(hasPair(noted, '--note', '人工确认过了'));
  assert.ok(hasPair(noted, '--project', ROOT));
  assert.equal(codeOf(() => buildPalArgs('bookConfirm', { root: ROOT })), 'invalid-input');
  assert.equal(codeOf(() => buildPalArgs('bookConfirm', { stage: 'c' })), 'invalid-input');
});

test('book：桌面端只拼 status / confirm，不暴露 advance / reset', async () => {
  const { buildPalArgs } = await palApi();
  for (const opts of [
    { root: ROOT, action: 'advance', stage: 'c' },
    { root: ROOT, action: 'reset' }
  ]) {
    const args = buildPalArgs('book', opts);
    assert.ok(!args.includes('advance'), 'advance 是 agent 的证据推进，桌面端不调');
    assert.ok(!args.includes('reset'), 'reset 不暴露给桌面端');
  }
  assert.equal(codeOf(() => buildPalArgs('advance', {})), 'invalid-input');
});

test('超时常量：book / bookConfirm 30s', async () => {
  const { timeouts } = await palApi();
  assert.equal(timeouts.book, 30000);
  assert.equal(timeouts.bookConfirm, 30000);
});

test('shapeBook：解析 BookView 并只保留安全字段（未知字段不透传）', async () => {
  const { shapeBook } = await palApi();
  const shaped = shapeBook({
    ...VIEW,
    extra: 'drop-me',
    stages: [
      { id: 'a', title: '准备', status: 'done', by: 'evidence', hack: 1 },
      { id: 'b', title: '认领', status: 'done', by: 'confirm' },
      {
        id: 'c',
        title: '起草',
        purpose: '写出初稿',
        next: '运行生成器',
        track: 'main',
        evidence: [{ path: 'out/draft.md', minBytes: 10, contains: ['标题'], extra: true }],
        status: 'current'
      },
      { id: 'd', title: '收尾', status: 'todo', by: 'evidence' }
    ]
  });
  assert.equal(shaped.title, '上手指南');
  assert.equal(shaped.about, '从零到一走一遍');
  assert.equal(shaped.current, 'c');
  assert.deepEqual(shaped.done, ['a', 'b']);
  assert.equal(shaped.total, 4);
  assert.equal(shaped.complete, false);
  assert.equal(shaped.book, 'guide');
  assert.equal(shaped.html, VIEW.html);
  assert.equal(shaped.stages.length, 4);
  assert.equal(shaped.stages[0].by, 'evidence');
  assert.equal(shaped.stages[2].evidence[0].path, 'out/draft.md');
  assert.deepEqual(shaped.stages[2].evidence[0].contains, ['标题']);
  assert.equal(shaped.stages[3].by, undefined, '未完成步骤不带完成来源');
  assert.equal(shaped.extra, undefined);
  assert.equal(shaped.stages[0].hack, undefined);
  assert.equal(shaped.stages[2].evidence[0].extra, undefined);
});

test('shapeBook：坏形状 → parse', async () => {
  const { shapeBook } = await palApi();
  for (const bad of [
    null,
    [],
    'text',
    {},
    { stages: [], done: [] },
    { stages: 'x', done: [], total: 0 },
    { stages: [{}], done: [], total: 1 },
    { stages: [{ id: 'a', status: 'weird' }], done: [], total: 1 },
    { stages: [], done: [], total: 'many' }
  ]) {
    assert.equal(codeOf(() => shapeBook(bad)), 'parse', `应报 parse：${JSON.stringify(bad)}`);
  }
});

test('services.book / bookConfirm：真实调假 pal 并解析返回 JSON', WIN_ONLY, async () => {
  const { book, bookConfirm } = await palApi();
  const script = String.raw`import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'book' && args[1] === 'confirm') {
  process.stdout.write(JSON.stringify({
    apiVersion: 'packhub.dev/book-state/v0', book: 'guide', title: '上手指南', current: 'd',
    done: ['a', 'b', 'c'], total: 4, complete: false,
    stages: [
      { id: 'a', title: '准备', status: 'done', by: 'evidence' },
      { id: 'b', title: '认领', status: 'done', by: 'confirm' },
      { id: 'c', title: '起草', status: 'done', by: 'confirm' },
      { id: 'd', title: '收尾', status: 'current' }
    ]
  }));
  process.exit(0);
}
if (args[0] === 'book') {
  process.stdout.write(JSON.stringify({
    apiVersion: 'packhub.dev/book-state/v0', book: 'guide', title: '上手指南', current: 'c',
    done: ['a', 'b'], total: 4, complete: false,
    stages: [
      { id: 'a', title: '准备', status: 'done', by: 'evidence' },
      { id: 'b', title: '认领', status: 'done', by: 'confirm' },
      { id: 'c', title: '起草', status: 'current' },
      { id: 'd', title: '收尾', status: 'todo' }
    ]
  }));
  process.exit(0);
}
process.stderr.write('x 没预料到的命令\ncode: invalid-input\n');
process.exit(1);
`;
  await withFakePal(script, {}, async () => {
    const view = await book(ROOT);
    assert.equal(view.current, 'c');
    assert.equal(view.stages.length, 4);
    const after = await bookConfirm(ROOT, 'c', { note: '确认了' });
    assert.equal(after.current, 'd');
    assert.deepEqual(after.done, ['a', 'b', 'c']);
    assert.equal(after.stages[2].by, 'confirm');
  });
});

test('services.book：CLI 报「没有任务书」→ not-found（原本的 PalError 码）', WIN_ONLY, async () => {
  const { book } = await palApi();
  const script = String.raw`process.stderr.write('x 这个目录里没有任务书：' + process.cwd() + '\n  hint\ncode: not-found\n');
process.exit(1);
`;
  await withFakePal(script, {}, async () => {
    await assert.rejects(book(ROOT), (err) => {
      assert.equal(err.code, 'not-found');
      assert.match(err.message, /没有任务书/);
      return true;
    });
  });
});

test('detail.bookSection：加载中 / 不支持的提示', async () => {
  const { bookSection } = await detailApi();
  const loading = bookSection(ctx, { status: 'loading' }, { extras: {} });
  assert.match(loading, /正在读取任务书/);
  assert.match(loading, /data-region="detail-book"/);
  assert.match(loading, /data-testid="detail-book-refresh"/);
  const unsupported = bookSection(ctx, { status: 'unsupported', reason: '主进程未提供 pal.book(name)。' }, { extras: {} });
  assert.match(unsupported, /主进程未提供 pal\.book\(name\)/);
});

test('detail.bookSection：没有任务书显示说明而不是错误', async () => {
  const { bookSection } = await detailApi();
  const html = bookSection(ctx, { status: 'ok', exists: false }, { extras: {} });
  assert.match(html, /data-testid="detail-book-empty"/);
  assert.ok(html.includes('这个实例没有任务书'));
  assert.doesNotMatch(html, /alert--error|role="alert"/, '没有任务书不是报错');
  assert.doesNotMatch(html, /人工确认当前步/, '没有任务书时不给确认按钮');
});

test('detail.bookSection：读取失败走统一错误块', async () => {
  const { bookSection } = await detailApi();
  const html = bookSection(ctx, { status: 'error', reason: 'boom', hint: '检查书文件' }, { extras: {} });
  assert.match(html, /alert--error/);
  assert.ok(html.includes('读取任务书失败'));
  assert.ok(html.includes('boom'));
  assert.ok(html.includes('检查书文件'));
});

test('detail.bookSection：书名 / about / 进度 / 当前步 / 步骤清单与完成来源', async () => {
  const { bookSection } = await detailApi();
  const html = bookSection(ctx, { status: 'ok', exists: true, view: VIEW }, { extras: {} });
  assert.ok(html.includes('上手指南'));
  assert.ok(html.includes('从零到一走一遍'));
  assert.ok(html.includes('2 / 4'), '进度应显示 done/total');
  assert.match(html, /data-testid="detail-book-current"/);
  assert.ok(html.includes('当前步'));
  assert.ok(html.includes('写出初稿'));
  assert.ok(html.includes('运行生成器'));
  assert.ok(html.includes('out/draft.md'));
  assert.ok(html.includes('至少 10 字节'));
  assert.ok(html.includes('含「标题」「结论」'));
  assert.match(html, /data-testid="detail-book-stages"/);
  assert.equal((html.match(/data-testid="detail-book-stage"/g) || []).length, 4);
  assert.ok(html.includes('data-status="done"'));
  assert.ok(html.includes('data-status="current"'));
  assert.ok(html.includes('data-status="todo"'));
  assert.ok(html.includes('已完成'));
  assert.ok(html.includes('当前'));
  assert.ok(html.includes('未开始'));
  assert.ok(html.includes('证据核实'));
  assert.ok(html.includes('人工确认'));
  assert.match(html, /data-action="detail-book-confirm"/);
  assert.match(html, /data-testid="detail-book-confirm"/);
  assert.match(html, /<progress[^>]*max="4"[^>]*value="2"/);
  assert.doesNotMatch(html, /\sstyle="/, '不得出现内联 style');
  assert.doesNotMatch(html, /advance|reset|清空进度/, '桌面端不暴露 agent 语义');
});

test('detail.bookSection：当前步无证据时提示需人工确认', async () => {
  const { bookSection } = await detailApi();
  const view = {
    ...VIEW,
    current: 'd',
    done: ['a', 'b', 'c'],
    total: 4,
    stages: [
      { id: 'a', title: '准备', status: 'done', by: 'evidence' },
      { id: 'b', title: '认领', status: 'done', by: 'confirm' },
      { id: 'c', title: '起草', status: 'done', by: 'confirm' },
      { id: 'd', title: '收尾', status: 'current' }
    ]
  };
  const html = bookSection(ctx, { status: 'ok', exists: true, view }, { extras: {} });
  assert.ok(html.includes('这一步没有可核实的产物，完成需人工确认。'));
});

test('detail.bookSection：人工确认二次确认面板与动作中禁用', async () => {
  const { bookSection } = await detailApi();
  const open = bookSection(ctx, { status: 'ok', exists: true, view: VIEW }, {
    extras: { bookConfirm: 'c', bookBusy: false }
  });
  assert.match(open, /data-testid="detail-book-confirm-panel"/);
  assert.ok(open.includes('确认把当前步「起草」记为完成'));
  assert.match(open, /data-action="confirm-book"/);
  assert.match(open, /data-action="detail-book-confirm-cancel"/);
  assert.doesNotMatch(open, /data-testid="detail-book-confirm"/, '已展开确认面板时不再显示触发按钮');

  const busy = bookSection(ctx, { status: 'ok', exists: true, view: VIEW }, {
    extras: { bookConfirm: 'c', bookBusy: true }
  });
  assert.match(busy, /data-testid="detail-book-confirm-submit"[^>]*disabled/);
  assert.match(busy, /data-testid="detail-book-confirm-cancel"[^>]*disabled/);
  assert.match(busy, /data-testid="detail-book-refresh"[^>]*disabled/);
  assert.ok(busy.includes('确认中…'));
});

test('detail.bookSection：确认失败显示统一错误信息与完整输出', async () => {
  const { bookSection } = await detailApi();
  const html = bookSection(ctx, { status: 'ok', exists: true, view: VIEW }, {
    extras: {
      bookAction: {
        status: 'error',
        message: '确认不了这一步：c',
        hint: '步骤 id 不存在',
        output: 'stderr 原文'
      }
    }
  });
  assert.match(html, /alert--error/);
  assert.ok(html.includes('确认失败'));
  assert.ok(html.includes('确认不了这一步：c'));
  assert.ok(html.includes('步骤 id 不存在'));
  assert.ok(html.includes('完整输出'));
  assert.ok(html.includes('stderr 原文'));
});

test('detail.bookSection：主进程没有 bookConfirm 时不显示确认按钮', async () => {
  const { bookSection } = await detailApi();
  const html = bookSection({ pal: {}, fmt: { esc: escapeHtml } }, { status: 'ok', exists: true, view: VIEW }, {
    extras: {}
  });
  assert.doesNotMatch(html, /data-testid="detail-book-confirm"/);
  assert.match(html, /data-testid="detail-book-refresh"/);
});

test('detail.bookSection：HTML 转义书名 / about / 步骤文本', async () => {
  const { bookSection } = await detailApi();
  const view = {
    ...VIEW,
    title: '<b>书</b>',
    about: 'a & b',
    stages: [{ id: 'x', title: '<img src=x onerror=1>', status: 'current', purpose: 'p<script>' }]
  };
  const html = bookSection(ctx, { status: 'ok', exists: true, view }, { extras: {} });
  assert.ok(html.includes('&lt;b&gt;书&lt;/b&gt;'));
  assert.ok(html.includes('a &amp; b'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('<script>'));
});
