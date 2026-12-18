/**
 * 任务书（book）在安装根上的读写与渲染。
 *
 * 书定义随包走，是 v0 的 book 资源，落在 `<root>/.packhub/books/<id>.json`；
 * 进度是用户数据，落在 `<root>/.packhub/book-state.json`，不随包走（升级、卸载保留）。
 * 完成只有两种来源：证据核实（advance）与人确认（confirm）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  BOOK_STATE_API_VERSION,
  bookView,
  emptyBookState,
  nowIso,
  parseBook,
  parseBookState,
  progressOf,
  type Book,
  type BookBy,
  type BookEvent,
  type BookProgress,
  type BookStateFile,
  type BookView,
} from '@packhub/kernel';

export const BOOK_STATE_FILE = '.packhub/book-state.json';
export const BOOK_HTML_FILE = '.packhub/book.html';

export interface LocatedBook {
  id: string;
  file: string;
  book: Book;
}

export function statePath(root: string): string {
  return join(root, BOOK_STATE_FILE);
}

export function booksDir(root: string): string {
  return join(root, '.packhub', 'books');
}

export function readState(root: string): BookStateFile {
  const file = statePath(root);
  if (!existsSync(file)) return emptyBookState();
  return parseBookState(readFileSync(file, 'utf8'), file);
}

export function writeState(root: string, state: BookStateFile): void {
  const file = statePath(root);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ apiVersion: BOOK_STATE_API_VERSION, books: state.books }, null, 2)}\n`, 'utf8');
}

/** 这份安装里装进来的书（`.packhub/books/*.json`，文件名就是资源 id）。 */
export function locateBooks(root: string): LocatedBook[] {
  const dir = booksDir(root);
  if (!existsSync(dir)) return [];
  const out: LocatedBook[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue;
    const file = join(dir, name);
    if (!statSync(file).isFile()) continue;
    const id = name.slice(0, -'.json'.length);
    out.push({ id, file, book: parseBook(readFileSync(file, 'utf8'), file) });
  }
  return out;
}

/** 已装的书里挑一本：给了 id 就用它，没给且只有一本就用那本；多本要求 --book。 */
export function pickBook(root: string, id?: string): LocatedBook {
  const books = locateBooks(root);
  if (books.length === 0) {
    throw new Error(`这个目录里没有任务书：${root}（装一个带任务书的包，或换个 --project）`);
  }
  if (id) {
    const hit = books.find((b) => b.id === id);
    if (!hit) throw new Error(`这个目录里没有 id 为 ${id} 的任务书（有：${books.map((b) => b.id).join('、')}）`);
    return hit;
  }
  if (books.length > 1) {
    throw new Error(`这个目录里有 ${books.length} 本任务书（${books.map((b) => b.id).join('、')}）；用 --book <id> 指定一本`);
  }
  return books[0]!;
}

export interface EvidenceFailure {
  path: string;
  reason: string;
}

export interface AdvanceResult {
  ok: boolean;
  state: BookStateFile;
  failures: EvidenceFailure[];
  /** 这一步之前已经完成：这次没有新增事件 */
  already?: boolean;
  by?: BookBy;
}

export function checkEvidence(root: string, evidence: { path: string; minBytes?: number; contains?: string[] }): EvidenceFailure | null {
  const file = isAbsolute(evidence.path) ? evidence.path : resolve(root, evidence.path);
  if (!existsSync(file)) return { path: evidence.path, reason: '文件不存在' };
  const size = statSync(file).size;
  const minBytes = evidence.minBytes ?? 1;
  if (size < minBytes) return { path: evidence.path, reason: `文件只有 ${size} 字节，要求至少 ${minBytes}` };
  if (evidence.contains && evidence.contains.length > 0) {
    const text = readFileSync(file, 'utf8');
    const missing = evidence.contains.filter((needle) => !text.includes(needle));
    if (missing.length > 0) {
      return { path: evidence.path, reason: `缺少关键字：${missing.join('、')}` };
    }
  }
  return null;
}

/** 两条写入路径都先查前置，旧进度优先，升级增加前置也不撤销已完成的任务。 */
function checkStage(book: Book, state: BookStateFile, bookId: string, stageId: string): AdvanceResult | undefined {
  const view = bookView(book, progressOf(state, bookId));
  const stage = view.stages.find((s) => s.id === stageId);
  if (!stage) return { ok: false, state, failures: [{ path: stageId, reason: `书里没有这个任务 id：${stageId}` }] };
  if (stage.status === 'done') return { ok: true, state, failures: [], already: true, by: stage.by };
  if (stage.blockedBy.length) {
    const failures = stage.blockedBy.map((id) => ({
      path: id,
      reason: `请先完成「${view.stages.find((s) => s.id === id)!.title}」`,
    }));
    return { ok: false, state, failures };
  }
}

function markDone(
  state: BookStateFile,
  bookId: string,
  stageId: string,
  by: BookBy,
  note: string | undefined,
  at: string,
): BookStateFile {
  const progress = progressOf(state, bookId);
  if (progress.done.includes(stageId)) return state;
  const event: BookEvent = { at, stage: stageId, by, ...(note ? { note } : {}) };
  return {
    ...state,
    books: {
      ...state.books,
      [bookId]: { done: [...progress.done, stageId], events: [...progress.events, event], updatedAt: at },
    },
  };
}

/** 证据核实推进：只有每一步的证据都过才写 done；没有证据的步骤要人确认。 */
export function advance(
  root: string,
  book: Book,
  state: BookStateFile,
  bookId: string,
  stageId: string,
  note?: string,
  at = nowIso(),
): AdvanceResult {
  const checked = checkStage(book, state, bookId, stageId);
  if (checked) return checked;
  const stage = book.stages.find((s) => s.id === stageId)!;
  const evidence = stage.evidence ?? [];
  if (evidence.length === 0) {
    return {
      ok: false,
      state,
      failures: [{ path: stageId, reason: `这一步没有可核实的产物，需要人确认：pal book confirm ${stageId} --note "..."` }],
    };
  }
  const failures = evidence.map((e) => checkEvidence(root, e)).filter((f): f is EvidenceFailure => f !== null);
  if (failures.length > 0) return { ok: false, state, failures };
  return { ok: true, state: markDone(state, bookId, stageId, 'evidence', note, at), failures: [], by: 'evidence' };
}

/** 人确认：这一步由人认定完成，不需要产物证据。 */
export function confirm(
  book: Book,
  state: BookStateFile,
  bookId: string,
  stageId: string,
  note?: string,
  at = nowIso(),
): AdvanceResult {
  const checked = checkStage(book, state, bookId, stageId);
  if (checked) return checked;
  return { ok: true, state: markDone(state, bookId, stageId, 'confirm', note, at), failures: [], by: 'confirm' };
}

/** 清空一本书的本机进度；别的书不动。 */
export function resetProgress(state: BookStateFile, bookId: string): BookStateFile {
  const books = { ...state.books };
  delete books[bookId];
  return { apiVersion: BOOK_STATE_API_VERSION, books };
}

export function viewOf(book: Book, progress: BookProgress, id: string, htmlPath?: string): BookView {
  return bookView(book, progress, { id, ...(htmlPath ? { html: htmlPath } : {}) });
}

export { bookView };

export { renderHtml } from './book-reader.ts';
import { renderHtml, chapterName, evidenceText } from './book-reader.ts';

export function renderText(view: BookView, focus?: string): string {
  const titles = new Map(view.stages.map((s) => [s.id, s.title]));
  const lines = [view.title ?? '任务书'];
  if (view.about) lines.push(view.about);
  const goals = view.goals.filter((id) => view.done.includes(id));
  lines.push(`进度 ${view.done.length} / ${view.total} · ${view.available.length} 项可做` +
    (view.goals.length ? ` · 关键目标 ${goals.length} / ${view.goals.length}` : ''));
  const groups = new Map<string, BookView['stages']>();
  for (const stage of view.stages) {
    if (focus && stage.id !== focus) continue;
    const name = chapterName(stage.track);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(stage);
  }
  for (const [name, stages] of groups) {
    lines.push('', `【${name}】`);
    for (const stage of stages) {
      const done = stage.status === 'done';
      const by = done ? `（${stage.by === 'confirm' ? '人工确认' : '证据核实'}）` : '';
      const state = done ? '' : stage.blockedBy.length ? `需先完成 ${stage.blockedBy.map(id => titles.get(id)).join('、')}`
        : stage.id === view.current ? '推荐 · 可做' : '可做';
      lines.push(`${done ? '✓' : stage.key ? '★' : '·'} ${stage.title}${by}  [${stage.id}] ${state}`.trim());
      if (!focus && (done || stage.blockedBy.length)) continue;
      if (stage.purpose) lines.push(`  目标  ${stage.purpose}`);
      if (stage.next) lines.push(`  做法  ${stage.next}`);
      if (stage.resources?.length) lines.push(`  包内资源  ${stage.resources.join('、')}`);
      if (stage.criterion) lines.push(`  验收  ${stage.criterion}`);
      for (const item of stage.evidence ?? []) lines.push(`  产物  ${evidenceText(item)}`);
      if (focus && stage.leadsTo.length) lines.push(`  后续  ${stage.leadsTo.map(id => titles.get(id)).join('、')}`);
      if (!done && !stage.blockedBy.length) {
        const action = stage.evidence?.length ? 'advance' : 'confirm';
        lines.push(`  ${action === 'advance' ? '核实产物' : '人工确认'}  pal book ${action} ${stage.id}${view.book ? ` --book ${view.book}` : ''}`);
      }
    }
  }
  if (view.complete) lines.push('', '全部阶段已完成。要不要开新会话，做下一轮体验？');
  return lines.join('\n');
}

/** 写 HTML 到指定路径（默认 root 下 .packhub/book.html）。 */
export function writeHtml(root: string, view: BookView, out?: string): string {
  const file = out ? resolve(out) : join(root, BOOK_HTML_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, renderHtml(view), 'utf8');
  return file;
}

export { progressOf };
