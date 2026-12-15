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
  completedBy,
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

function findStage(book: Book, stageId: string) {
  return book.stages.find((stage) => stage.id === stageId);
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
  const stage = findStage(book, stageId);
  if (!stage) {
    return { ok: false, state, failures: [{ path: stageId, reason: `书里没有这个步骤 id：${stageId}` }] };
  }
  if (progressOf(state, bookId).done.includes(stageId)) {
    return { ok: true, state, failures: [], already: true, by: completedBy(progressOf(state, bookId), stageId) };
  }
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
  const stage = findStage(book, stageId);
  if (!stage) {
    return { ok: false, state, failures: [{ path: stageId, reason: `书里没有这个步骤 id：${stageId}` }] };
  }
  if (progressOf(state, bookId).done.includes(stageId)) {
    return { ok: true, state, failures: [], already: true, by: completedBy(progressOf(state, bookId), stageId) };
  }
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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function bookTitle(view: BookView): string {
  return view.title ?? '任务书';
}

function statusLabel(status: string): string {
  return status === 'done' ? '已完成' : status === 'current' ? '当前' : '未开始';
}

function byLabel(by: BookBy | undefined): string {
  return by === 'confirm' ? '人工确认' : by === 'evidence' ? '证据核实' : '';
}

/** 自包含 HTML：内联样式、无外链、无时间戳（确定性）。 */
export function renderHtml(view: BookView): string {
  const doneCount = view.done.length;
  return `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(bookTitle(view))}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.65;color:var(--fg,#1f2328);background:var(--bg,#fff)}
h1{font-size:22px;margin:0 0 6px} h2{font-size:15px;margin:24px 0 10px;color:#57606a}
.about{color:#57606a;margin:0 0 18px}
.bar{height:8px;border-radius:4px;background:#e6e6e6;overflow:hidden;margin:10px 0 20px}
.bar>i{display:block;height:100%;background:#0969da}
.stage{border:1px solid #d0d7de;border-radius:10px;padding:14px 18px;margin:10px 0}
.stage.current{border-color:#0969da;box-shadow:0 0 0 2px rgba(9,105,218,.15)}
.stage.done{opacity:.72}
.stage header{display:flex;align-items:center;gap:10px}
.stage h3{font-size:15px;margin:0;font-weight:500}
.badge{font-size:11px;border-radius:999px;padding:2px 8px;border:1px solid #d0d7de;color:#57606a}
.stage.current .badge{border-color:#0969da;color:#0969da}
.stage.done .badge{border-color:#2da44e;color:#2da44e}
p{margin:8px 0 0} .next{color:#57606a;font-size:13px} .evidence{color:#57606a;font-size:12px}
.muted{color:#8c959f;font-size:12px;margin-top:28px}
.done-note{margin-top:18px;padding:10px 14px;border-radius:8px;background:#ddf4ff;color:#0969da}
@media(prefers-color-scheme:dark){body{color:#e6edf3;background:#0d1117}.bar{background:#30363d}.stage{border-color:#30363d}.badge{border-color:#30363d;color:#8b949e}.about,.next,.evidence{color:#8b949e}}
</style>
<div class="wrap">
<h1>${escapeHtml(bookTitle(view))}</h1>
${view.about ? `<p class="about">${escapeHtml(view.about)}</p>` : ''}
<div class="bar"><i style="width:${view.total === 0 ? 0 : Math.round((doneCount / view.total) * 100)}%"></i></div>
<div class="muted">${doneCount} / ${view.total} 步完成</div>
${groupsForHtml(view)}
${view.complete ? '<p class="done-note">全部阶段已完成：要不要开新会话，做下一轮体验？</p>' : ''}
<div class="muted">由 pal book 生成 · 进度存在本机 .packhub/book-state.json</div>
</div>`;
}

function groupsForHtml(view: BookView): string {
  const tracks = new Map<string, typeof view.stages>();
  for (const stage of view.stages) {
    const key = stage.track ?? 'main';
    if (!tracks.has(key)) tracks.set(key, []);
    tracks.get(key)!.push(stage);
  }
  return [...tracks.entries()]
    .map(([track, stages]) => {
      const name = track === 'main' ? '主线' : track === 'side' ? '支线' : track;
      return `<h2>${escapeHtml(name)}</h2>${stages
        .map((stage) => {
          const label = statusLabel(stage.status);
          const by = stage.status === 'done' ? ` · ${byLabel(stage.by)}` : '';
          const evidence = stage.evidence?.length
            ? `<p class="evidence">证据：${stage.evidence
                .map((e) => `${escapeHtml(e.path)}${e.minBytes ? `（至少 ${e.minBytes} 字节）` : ''}`)
                .join('；')}</p>`
            : '';
          return `<div class="stage ${stage.status}">
  <header><span class="badge">${escapeHtml(label)}${escapeHtml(by)}</span><h3>${escapeHtml(stage.title)}</h3></header>
  ${stage.purpose ? `<p>${escapeHtml(stage.purpose)}</p>` : ''}
  ${stage.next ? `<p class="next"><b>下一步</b> ${escapeHtml(stage.next)}</p>` : ''}
  ${evidence}
</div>`;
        })
        .join('\n')}`;
    })
    .join('\n');
}

/** 人读文本：CLI 默认输出。 */
export function renderText(view: BookView): string {
  const lines: string[] = [];
  lines.push(view.title ?? '任务书');
  if (view.about) lines.push(view.about);
  lines.push(`进度 ${view.done.length} / ${view.total}`);
  lines.push('');
  for (const stage of view.stages) {
    const mark = stage.status === 'done' ? '✓' : stage.status === 'current' ? '▶' : '·';
    const by = stage.status === 'done' ? `（${byLabel(stage.by)}）` : '';
    lines.push(`${mark} ${stage.title}${by}${stage.status === 'current' ? '  ← 当前' : ''}`);
    if (stage.status === 'current') {
      if (stage.purpose) lines.push(`  目的：${stage.purpose}`);
      if (stage.next) lines.push(`  下一步：${stage.next}`);
      if (stage.evidence && stage.evidence.length > 0) {
        for (const e of stage.evidence) {
          const extra = [e.minBytes ? `至少 ${e.minBytes} 字节` : '', e.contains?.length ? `含「${e.contains.join('」「')}」` : '']
            .filter(Boolean)
            .join('，');
          lines.push(`  证据：${e.path}${extra ? `（${extra}）` : ''}`);
        }
        lines.push(`  产物齐了：pal book advance ${stage.id} --note "..."`);
      } else {
        lines.push(`  这一步没有可核实的产物：pal book confirm ${stage.id} --note "..."`);
      }
    }
  }
  if (view.complete) lines.push('', '全部阶段已完成：要不要开新会话，做下一轮体验？');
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
