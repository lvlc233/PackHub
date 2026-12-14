/**
 * 任务书（book）：随包走的一份「能做什么 / 走到哪了」，由 CLI 渲染给人和 agent。
 *
 * 两份数据：
 * - 书定义（manifest 的 config part `book.json`，只读，随包走）：stages + 每步的证据。
 * - 进度状态（`<root>/.packhub/book-state.json`，本机，不随包走）：done + events。
 *
 * 状态机的唯一权威是 done；current 由 stages 顺序算出，agent 不直接改 current。
 * 判据是产物（路径存在、非空、contains 全命中），contains 只是辅助信号。
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { resolveOwnedPath } from '@packhub/runtime';

export const BOOK_API_VERSION = 'packhub.dev/book/v0';
export const BOOK_STATE_API_VERSION = 'packhub.dev/book-state/v0';
/** 书定义在包里的约定文件名（作为 config part 随包走）。 */
export const BOOK_PART_NAME = 'book.json';
/** 进度状态文件：安装根下固定位置，属于用户，不属于包。 */
export const BOOK_STATE_FILE = '.packhub/book-state.json';
/** 默认渲染产物。 */
export const BOOK_HTML_FILE = '.packhub/book.html';

export interface BookEvidence {
  /** 相对安装根的路径；绝对路径按绝对路径读（仅测试与显式场景）。 */
  path: string;
  /** 产物至少要有多少字节；缺省 1（存在且非空）。 */
  minBytes?: number;
  /** 这些子串要全部出现在产物里；缺省不检查内容。 */
  contains?: string[];
}

export interface BookStage {
  id: string;
  title: string;
  /** 走到这一步的目的：给人看的核心。 */
  purpose?: string;
  /** 下一步怎么做：给 agent 与人的提示。 */
  next?: string;
  /** 分组标签（main / side / 自定义），只做展示分组，不是流程语义。 */
  track?: string;
  evidence?: BookEvidence[];
}

export interface Book {
  apiVersion: typeof BOOK_API_VERSION;
  title?: string;
  about?: string;
  stages: BookStage[];
}

export interface BookEvent {
  at: string;
  stage: string;
  note?: string;
}

export interface BookState {
  apiVersion: typeof BOOK_STATE_API_VERSION;
  /** 这本书属于哪个包（name@version）；仅作展示，不参与判定。 */
  book?: string;
  done: string[];
  events: BookEvent[];
  updatedAt: string;
}

export type StageStatus = 'done' | 'current' | 'todo';

/** 渲染契约：--json 与 HTML 共用这一份，harness 插件将来只读它。 */
export interface BookView {
  apiVersion: typeof BOOK_STATE_API_VERSION;
  book?: string;
  title?: string;
  about?: string;
  current?: string;
  done: string[];
  total: number;
  /** 所有阶段都完成：提示用户开新会话，而不是在同一个上下文里叠下一轮体验。 */
  complete: boolean;
  stages: (BookStage & { status: StageStatus })[];
  html?: string;
}

export function emptyState(book?: string, at = nowIso()): BookState {
  return { apiVersion: BOOK_STATE_API_VERSION, ...(book ? { book } : {}), done: [], events: [], updatedAt: at };
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** 解析 apiVersion：只认当前代际，坏文件明确拒绝，不静默当空。 */
export function parseBook(text: string, source: string): Book {
  const value = JSON.parse(text) as Partial<Book>;
  if (value?.apiVersion !== BOOK_API_VERSION) {
    throw new Error(
      `${source} 的 apiVersion 不认识：${String(value?.apiVersion)}（只认 ${BOOK_API_VERSION}）`,
    );
  }
  if (!Array.isArray(value.stages)) throw new Error(`${source} 缺少 stages 数组`);
  const seen = new Set<string>();
  for (const [i, stage] of value.stages.entries()) {
    if (!stage || typeof stage.id !== 'string' || !stage.id) {
      throw new Error(`${source} 的第 ${i + 1} 个 stage 没有 id`);
    }
    if (seen.has(stage.id)) throw new Error(`${source} 的 stage id 重复：${stage.id}`);
    seen.add(stage.id);
  }
  return value as Book;
}

export function parseState(text: string, source: string): BookState {
  const value = JSON.parse(text) as Partial<BookState>;
  if (value?.apiVersion !== BOOK_STATE_API_VERSION) {
    throw new Error(
      `${source} 的 apiVersion 不认识：${String(value?.apiVersion)}（只认 ${BOOK_STATE_API_VERSION}）`,
    );
  }
  if (!Array.isArray(value.done)) throw new Error(`${source} 缺少 done 数组`);
  return {
    apiVersion: BOOK_STATE_API_VERSION,
    ...(typeof value.book === 'string' ? { book: value.book } : {}),
    done: value.done.filter((id): id is string => typeof id === 'string'),
    events: Array.isArray(value.events) ? (value.events as BookEvent[]) : [],
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : nowIso(),
  };
}

export function statePath(root: string): string {
  return join(root, BOOK_STATE_FILE);
}

export function readState(root: string): BookState {
  const file = statePath(root);
  if (!existsSync(file)) return emptyState();
  return parseState(readFileSync(file, 'utf8'), file);
}

export function writeState(root: string, state: BookState): void {
  const file = statePath(root);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

/**
 * 从 state.written 里找书定义：按 part 约定名 book.json 匹配 OwnedPath，
 * 再用 base（root / home）+ 可选 home 段解析。不写死宿主落点。
 */
export function findBookFile(
  root: string,
  written: { path: string; base: 'root' | 'home' | 'absolute' }[],
  home?: string,
): string | undefined {
  const hit = written.find((w) => (w.path.split(/[\\/]/).pop() ?? '') === BOOK_PART_NAME);
  if (!hit) return undefined;
  // 基准解析与 runtime 的安装/卸载共用一份实现，不在这里猜 home / root。
  return resolveOwnedPath(root, home, hit);
}

export function readBook(file: string): Book {
  return parseBook(readFileSync(file, 'utf8'), file);
}

/** 当前阶段：stages 里第一个不在 done 的 id；全做完返回 undefined。 */
export function currentStage(book: Book, done: readonly string[]): string | undefined {
  return book.stages.find((stage) => !done.includes(stage.id))?.id;
}

export interface EvidenceFailure {
  path: string;
  reason: string;
}

/** 核对一条证据；返回 null 表示通过。 */
export function checkEvidence(root: string, evidence: BookEvidence): EvidenceFailure | null {
  const file = isAbsolute(evidence.path) ? evidence.path : resolve(root, evidence.path);
  if (!existsSync(file)) return { path: evidence.path, reason: '文件不存在' };
  const minBytes = evidence.minBytes ?? 1;
  const size = statSync(file).size;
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

export interface AdvanceResult {
  ok: boolean;
  state: BookState;
  failures: EvidenceFailure[];
}

/** 提交一步的完成事件：先核实证据，通过才写 done（current 由 done 算出，不直接改）。 */
export function advance(root: string, book: Book, state: BookState, stageId: string, note?: string, at = nowIso()): AdvanceResult {
  const stage = book.stages.find((s) => s.id === stageId);
  if (!stage) {
    return { ok: false, state, failures: [{ path: stageId, reason: '书里没有这个 stage id' }] };
  }
  const failures = (stage.evidence ?? []).map((e) => checkEvidence(root, e)).filter((f): f is EvidenceFailure => f !== null);
  if (failures.length > 0) return { ok: false, state, failures };
  const done = state.done.includes(stageId) ? state.done : [...state.done, stageId];
  return {
    ok: true,
    failures: [],
    state: {
      apiVersion: BOOK_STATE_API_VERSION,
      ...(state.book ?? book.title ? { book: state.book ?? book.title } : {}),
      done,
      events: [...state.events, { at, stage: stageId, ...(note ? { note } : {}) }],
      updatedAt: at,
    },
  };
}

/** 渲染契约：HTML 与 --json 共用。 */
export function bookView(book: Book, state: BookState, htmlPath?: string): BookView {
  const current = currentStage(book, state.done);
  return {
    apiVersion: BOOK_STATE_API_VERSION,
    ...(state.book ? { book: state.book } : {}),
    ...(book.title ? { title: book.title } : {}),
    ...(book.about ? { about: book.about } : {}),
    ...(current ? { current } : {}),
    done: [...state.done],
    total: book.stages.length,
    complete: book.stages.length > 0 && book.stages.every((stage) => state.done.includes(stage.id)),
    stages: book.stages.map((stage) => ({
      ...stage,
      status: state.done.includes(stage.id) ? 'done' : stage.id === current ? 'current' : 'todo',
    })),
    ...(htmlPath ? { html: htmlPath } : {}),
  };
}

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

/** 自包含 HTML：内联样式、无外链、无时间戳（确定性）。 */
export function renderHtml(view: BookView): string {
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
p{margin:8px 0 0} .next{color:#57606a;font-size:13px}
.muted{color:#8c959f;font-size:12px;margin-top:28px}
.done-note{margin-top:18px;padding:10px 14px;border-radius:8px;background:#ddf4ff;color:#0969da}
@media(prefers-color-scheme:dark){body{color:#e6edf3;background:#0d1117}.bar{background:#30363d}.stage{border-color:#30363d}.badge{border-color:#30363d;color:#8b949e}.about,.next{color:#8b949e}}
</style>
<div class="wrap">
<h1>${escapeHtml(bookTitle(view))}</h1>
${view.about ? `<p class="about">${escapeHtml(view.about)}</p>` : ''}
<div class="bar"><i style="width:${view.total === 0 ? 0 : Math.round((view.done.filter((id) => view.stages.some((s) => s.id === id)).length / view.total) * 100)}%"></i></div>
<div class="muted">${view.done.filter((id) => view.stages.some((s) => s.id === id)).length} / ${view.total} 步完成</div>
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
          const label = stage.status === 'done' ? '已完成' : stage.status === 'current' ? '当前' : '未开始';
          return `<div class="stage ${stage.status}">
  <header><span class="badge">${label}</span><h3>${escapeHtml(stage.title)}</h3></header>
  ${stage.purpose ? `<p>${escapeHtml(stage.purpose)}</p>` : ''}
  ${stage.next ? `<p class="next"><b>下一步</b> ${escapeHtml(stage.next)}</p>` : ''}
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
  lines.push(`进度 ${view.done.filter((id) => view.stages.some((s) => s.id === id)).length} / ${view.total}`);
  lines.push('');
  for (const stage of view.stages) {
    const mark = stage.status === 'done' ? '✓' : stage.status === 'current' ? '▶' : '·';
    lines.push(`${mark} ${stage.title}${stage.status === 'current' ? '  ← 当前' : ''}`);
    if (stage.status === 'current' && stage.next) lines.push(`  下一步：${stage.next}`);
  }
  if (view.complete) lines.push('', '全部阶段已完成：要不要开新会话，做下一轮体验？');
  return lines.join('\n');
}

/** 写 HTML 到指定路径（默认 root 下 .packhub/book.html），返回是否新建目录。 */
export function writeHtml(root: string, view: BookView, out?: string): string {
  const file = out ? resolve(out) : join(root, BOOK_HTML_FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, renderHtml(view), 'utf8');
  return file;
}
