// pal book：任务书的唯一入口。agent 调一次就拿到状态 + 可点开的 HTML，不自己组织引导话术。
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineCommand } from 'citty';
import { loadState } from '@packhub/runtime';
import {
  advance as advanceBook,
  bookView,
  emptyState,
  findBookFile,
  readBook,
  readState,
  renderText,
  writeHtml,
  writeState,
  type BookState,
  type BookView,
} from '../book.ts';
import { PalError } from '../errors.ts';
import { confirm } from './shared.ts';

interface BookContext {
  root: string;
  book: ReturnType<typeof readBook>;
  label?: string;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() || fallback : fallback;
}

/**
 * 在 --project 指向的安装根里找唯一的 book.json。
 * 多份时明确拒绝：MVP 不猜"哪一本是当前任务书"，也不把多个包的进度混在一个状态文件里。
 */
function locate(project: unknown): BookContext {
  const root = resolve(text(project, '.'));
  const state = loadState(root);
  const found: { file: string; label: string }[] = [];
  for (const [key, record] of Object.entries(state.packs)) {
    const file = findBookFile(root, record.written, record.home);
    if (!file || !existsSync(file) || found.some((item) => item.file === file)) continue;
    found.push({ file, label: record.pack ? `${record.pack}@${record.version}` : key });
  }
  if (found.length === 0) {
    throw new PalError('not-found', `这个目录里没有任务书：${root}`, {
      hint: '先用 pal install 安装一个带 book.json 的包，再用 --project 指向那次安装的根目录。',
    });
  }
  if (found.length > 1) {
    throw new PalError('invalid-input', `找到 ${found.length} 份任务书，无法确定用哪一本`, {
      hint: '用 --project 指向其中一次安装的根目录；多个包各带一本任务书时，MVP 不支持自动选择。',
      details: { books: found.map((item) => item.file) },
    });
  }
  const hit = found[0]!;
  return { root, book: readBook(hit.file), label: hit.label };
}

/** 状态文件里没记包名时，用安装记录补一个展示标签；不写回磁盘，读命令保持只读。 */
function progressOf(ctx: BookContext): BookState {
  const state = readState(ctx.root);
  return !state.book && ctx.label ? { ...state, book: ctx.label } : state;
}

interface RenderOptions {
  json: boolean;
  html?: string;
}

/** HTML 与 --json 同源：都来自 bookView，不维护第二份状态说话。 */
function render(ctx: BookContext, state: BookState, opts: RenderOptions): void {
  const base = bookView(ctx.book, state);
  const file = writeHtml(ctx.root, base, opts.html);
  const view: BookView = { ...base, html: file };
  if (opts.json) {
    console.log(JSON.stringify(view, null, 2));
    return;
  }
  console.log(renderText(view));
  console.log(`\n进度页：${file}`);
}

function renderOptions(args: { json?: unknown; html?: unknown }): RenderOptions {
  const html = text(args.html);
  return { json: args.json === true, ...(html ? { html } : {}) };
}

export const book = defineCommand({
  meta: {
    name: 'book',
    description:
      '任务书：pal book 看进度并生成 HTML；pal book advance <stage-id> 推进；pal book reset 清空本机进度',
  },
  // 不用 citty 的 subCommands：它把 --project 后面的目录误认成子命令。
  // 动作做第一个位置参数，用户敲的形状仍是 pal book / pal book advance / pal book reset。
  args: {
    action: {
      type: 'positional',
      required: false,
      description: '缺省 status：看进度；advance 提交一步证据；reset 清空本机进度',
    },
    stage: { type: 'positional', required: false, description: 'advance 用的 stage id' },
    note: { type: 'string', description: 'advance 的可选备注，写进事件记录' },
    project: {
      type: 'string',
      description: '安装根目录；缺省用当前工作目录（agent 所在的项目目录）',
    },
    html: { type: 'string', description: '进度 HTML 的输出路径；缺省写到 <root>/.packhub/book.html' },
    json: { type: 'boolean', default: false, description: '输出结构化状态（harness 渲染层用）' },
    yes: { type: 'boolean', default: false, description: 'reset 的非交互确认' },
  },
  async run({ args }) {
    const action = text(args.action, 'status');
    if (action !== 'status' && action !== 'advance' && action !== 'reset') {
      throw new PalError('invalid-input', `未知的任务书动作：${action}`, {
        hint: 'pal book 看进度；pal book advance <stage-id> 推进；pal book reset 清空本机进度。',
      });
    }
    const ctx = locate(args.project);

    if (action === 'status') {
      render(ctx, progressOf(ctx), renderOptions(args));
      return;
    }

    if (action === 'advance') {
      const stage = text(args.stage);
      if (!stage) {
        throw new PalError('invalid-input', 'advance 要给 stage id', {
          hint: 'pal book advance <stage-id>；不知道有哪些 id 就先跑 pal book --json 看 stages。',
        });
      }
      const note = text(args.note);
      const result = advanceBook(ctx.root, ctx.book, progressOf(ctx), stage, note || undefined);
      if (!result.ok) {
        const details = result.failures.map((f) => `${f.path}：${f.reason}`).join('；');
        throw new PalError('invalid-input', `这一步的证据还没齐：${stage}`, {
          hint: `${details}。产物齐了再跑一次；状态没有改动。`,
          details: { failures: result.failures },
        });
      }
      writeState(ctx.root, result.state);
      render(ctx, result.state, renderOptions(args));
      return;
    }

    if (action === 'reset') {
      const ok = await confirm(
        `清空本机进度（${ctx.label ?? ctx.book.title ?? '任务书'}）？`,
        args.yes === true,
      );
      if (!ok) {
        console.log('已取消');
        return;
      }
      const state = emptyState(progressOf(ctx).book);
      writeState(ctx.root, state);
      render(ctx, state, renderOptions(args));
      return;
    }
  },
});
