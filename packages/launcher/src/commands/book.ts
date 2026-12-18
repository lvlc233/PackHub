// pal book：任务书的唯一入口。agent 调一次就拿到「可选任务、依赖、进度与 HTML」。
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { defineCommand } from 'citty';
import {
  advance as advanceBook,
  bookView,
  confirm as confirmBook,
  pickBook,
  progressOf,
  readState,
  renderText,
  resetProgress,
  writeHtml,
  writeState,
  type LocatedBook,
} from '../book.ts';
import { PalError } from '../errors.ts';
import { confirm } from './shared.ts';
import type { BookView } from '@packhub/kernel';

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() || fallback : fallback;
}

/**
 * 安装根从哪来：显式 --project > PAL 拉起宿主时注入的 PACKHUB_INSTANCE_ROOT >
 * 从当前目录往上找（某个祖先目录里有 .packhub）。agent 在宿主会话里直接跑 `pal book` 不用带参数。
 */
function resolveRoot(project: unknown): string {
  const explicit = text(project);
  if (explicit) return resolve(explicit);
  const envRoot = text(process.env.PACKHUB_INSTANCE_ROOT);
  if (envRoot && existsSync(join(envRoot, '.packhub'))) return resolve(envRoot);
  let dir = process.cwd();
  for (;;) {
    if (existsSync(join(dir, '.packhub', 'state.json')) || existsSync(join(dir, '.packhub', 'books'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new PalError('not-found', `找不到安装根：${process.cwd()}`, {
    hint: '用 --project <安装根> 指过去；在装过包的项目里直接跑 pal book 也行。',
  });
}

function locate(root: string, id: unknown): LocatedBook {
  try {
    return pickBook(root, text(id) || undefined);
  } catch (err) {
    const message = (err as Error).message;
    throw new PalError(message.startsWith('这个目录里没有 id') ? 'invalid-input' : 'not-found', message, {
      hint: '装一个带任务书的包（pack.yaml 里 kind: book 的部件），或用 --book <id> 指定一本。',
    });
  }
}

interface RenderOptions {
  json: boolean;
  html?: string;
}

function render(root: string, hit: LocatedBook, opts: RenderOptions): BookView {
  const progress = progressOf(readState(root), hit.id);
  const base = bookView(hit.book, progress, { id: hit.id });
  const file = writeHtml(root, base, opts.html);
  const view: BookView = { ...base, html: file };
  if (opts.json) {
    console.log(JSON.stringify(view, null, 2));
    return view;
  }
  console.log(renderText(view));
  console.log(`\n进度页：${file}`);
  return view;
}

function renderOptions(args: { json?: unknown; html?: unknown }): RenderOptions {
  const html = text(args.html);
  return { json: args.json === true, ...(html ? { html } : {}) };
}

export const book = defineCommand({
  meta: {
    name: 'book',
    description:
      '任务书：pal book 看可做任务；show <任务id> 看详情；advance <步骤id> 按证据推进；confirm <步骤id> 人工确认；reset 清空本机进度',
  },
  // 不用 citty 的 subCommands：它把 --project 后面的目录误认成子命令。
  // 动作做第一个位置参数，用户敲的形状仍是 pal book / pal book advance / pal book confirm / pal book reset。
  args: {
    action: {
      type: 'positional',
      required: false,
      description: '缺省 status：看进度；show 看指定任务；advance 提交一步证据；confirm 人确认完成；reset 清空本机进度',
    },
    stage: { type: 'positional', required: false, description: 'show / advance / confirm 用的任务 id' },
    note: { type: 'string', description: 'advance / confirm 的可选备注，写进事件记录' },
    project: {
      type: 'string',
      description: '安装根目录；缺省用 PACKHUB_INSTANCE_ROOT 或从当前目录往上找',
    },
    book: { type: 'string', description: '这个安装里有多本任务书时指定资源 id' },
    html: { type: 'string', description: '进度 HTML 的输出路径；缺省写到 <root>/.packhub/book.html' },
    json: { type: 'boolean', default: false, description: '输出结构化状态' },
    yes: { type: 'boolean', default: false, description: 'reset 的非交互确认' },
  },
  async run({ args }) {
    const action = text(args.action, 'status');
    if (action !== 'status' && action !== 'show' && action !== 'advance' && action !== 'confirm' && action !== 'reset') {
      throw new PalError('invalid-input', `未知的任务书动作：${action}`, {
        hint: 'pal book 看进度；pal book show <任务id>；pal book advance <步骤id>；pal book confirm <步骤id>；pal book reset。',
      });
    }
    const root = resolveRoot(args.project);
    const hit = locate(root, args.book);

    if (action === 'show') {
      const view = bookView(hit.book, progressOf(readState(root), hit.id), { id: hit.id });
      const stage = view.stages.find((s) => s.id === text(args.stage));
      if (!stage) throw new PalError('invalid-input', '请指定书内任务 id', { hint: 'pal book 看所有任务及 id。' });
      if (args.json) {
        const related = new Set([...(stage.requires ?? []), ...stage.leadsTo]);
        console.log(JSON.stringify({
          book: hit.id, title: view.title, stage, available: view.available.includes(stage.id),
          related: view.stages.filter((s) => related.has(s.id)).map(({ id, title, track, status, blockedBy }) =>
            ({ id, title, track, status, blockedBy })),
        }, null, 2));
      } else console.log(renderText(view, stage.id));
      return;
    }

    if (action === 'status') {
      render(root, hit, renderOptions(args));
      return;
    }

    if (action === 'advance') {
      const stage = text(args.stage);
      if (!stage) {
        throw new PalError('invalid-input', 'advance 要给步骤 id', {
          hint: 'pal book advance <步骤id>；不知道有哪些步骤就先跑 pal book 看可做任务。',
        });
      }
      const state = readState(root);
      const note = text(args.note);
      const result = advanceBook(root, hit.book, state, hit.id, stage, note || undefined);
      if (!result.ok) {
        const details = result.failures.map((f) => `${f.path}：${f.reason}`).join('；');
        throw new PalError('invalid-input', `暂时无法完成任务：${stage}`, {
          hint: `${details}。产物齐了再跑一次；状态没有改动。`,
          details: { failures: result.failures },
        });
      }
      if (!result.already) writeState(root, result.state);
      const view = render(root, hit, renderOptions(args));
      if (!args.json) {
        console.log(result.already ? `\n这一步之前已经完成：${stage}` : `\n已完成：${stage}（证据核实）`);
        if (view.current) console.log(`推荐任务：${view.current}`);
      }
      return;
    }

    if (action === 'confirm') {
      const stage = text(args.stage);
      if (!stage) {
        throw new PalError('invalid-input', 'confirm 要给步骤 id', {
          hint: 'pal book confirm <步骤id>；这一步由人认定完成，不需要产物证据。',
        });
      }
      const state = readState(root);
      const note = text(args.note);
      const result = confirmBook(hit.book, state, hit.id, stage, note || undefined);
      if (!result.ok) {
        const details = result.failures.map((f) => `${f.path}：${f.reason}`).join('；');
        throw new PalError('invalid-input', `确认不了这一步：${stage}`, {
          hint: details,
          details: { failures: result.failures },
        });
      }
      if (!result.already) writeState(root, result.state);
      const view = render(root, hit, renderOptions(args));
      if (!args.json) {
        console.log(result.already ? `\n这一步之前已经完成：${stage}` : `\n已完成：${stage}（人工确认）`);
        if (view.current) console.log(`推荐任务：${view.current}`);
      }
      return;
    }

    if (action === 'reset') {
      const ok = await confirm(
        `清空本机进度（${hit.book.title ?? hit.id}）？`,
        args.yes === true,
      );
      if (!ok) {
        console.log('已取消');
        return;
      }
      writeState(root, resetProgress(readState(root), hit.id));
      render(root, hit, renderOptions(args));
      return;
    }
  },
});
