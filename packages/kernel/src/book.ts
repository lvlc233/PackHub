// 任务书（book）：一份随包走的「能做什么 / 走到哪了」，加一份属于本机的进度。
//
// 书定义是包资源（type: 'book'，落点 `.packhub/books/<id>.json`），只读，随包走；
// 进度是用户数据（`.packhub/book-state.json`），不随包走，包升级/重装都保留。
// 这一步完成只有两种来源：产物被证据核实（by: 'evidence'）或人确认（by: 'confirm'）。
// 章节用于阅读，只有显式前置约束完成。current 是兼容旧调用方的推荐入口。

export const BOOK_API_VERSION = 'packhub.dev/book/v0';
export const BOOK_STATE_API_VERSION = 'packhub.dev/book-state/v0';

/** 一条完成证据：相对安装根的产物文件，存在且非空（可再加大小与关键字）。 */
export interface BookEvidence {
  path: string;
  /** 产物至少多少字节；缺省 1（存在且非空） */
  minBytes?: number;
  /** 这些子串要全部出现在产物里；缺省不检查内容 */
  contains?: string[];
}

export interface BookStage {
  id: string;
  title: string;
  /** 走到这一步的目的：给人看的核心 */
  purpose?: string;
  /** 下一步怎么做：给 agent 与人的提示 */
  next?: string;
  /** 分组标签（main / side / 自定义），只做展示分组，不是流程语义 */
  track?: string;
  /** 作者标出的核心目标，独立于章节、依赖和全书收集进度。 */
  key?: boolean;
  /** 在记录完成前，需要全部完成的任务。 */
  requires?: string[];
  /** 组合包内资源，引用应用调整后的部件 id。 */
  resources?: string[];
  /** 人能读懂的验收标准，与机器可检查的文件条件互补。 */
  criterion?: string;
  /** 证据缺省 = 这一步没有机器可核实的产物，完成靠人确认 */
  evidence?: BookEvidence[];
}

export interface Book {
  apiVersion: typeof BOOK_API_VERSION;
  title?: string;
  about?: string;
  stages: BookStage[];
}

/** 这一步完成事件的来源：证据核实，还是人确认。 */
export type BookBy = 'evidence' | 'confirm';

export interface BookEvent {
  at: string;
  stage: string;
  by?: BookBy;
  note?: string;
}

export interface BookProgress {
  done: string[];
  events: BookEvent[];
  updatedAt: string;
}

/** `.packhub/book-state.json`：本机所有书的进度，按书 id 分。 */
export interface BookStateFile {
  apiVersion: typeof BOOK_STATE_API_VERSION;
  books: Record<string, BookProgress>;
}

export type StageStatus = 'done' | 'current' | 'todo';

export interface BookStageView extends BookStage {
  status: StageStatus;
  blockedBy: string[];
  leadsTo: string[];
  /** 已完成阶段的来源；未完成不出现 */
  by?: BookBy;
}

/** 渲染契约：--json、HTML 与进度页共用这一份。 */
export interface BookView {
  apiVersion: typeof BOOK_STATE_API_VERSION;
  /** 书的资源 id（`.packhub/books/<id>.json` 的文件名） */
  book?: string;
  title?: string;
  about?: string;
  current?: string;
  available: string[];
  goals: string[];
  done: string[];
  total: number;
  complete: boolean;
  stages: BookStageView[];
  html?: string;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function emptyProgress(at = nowIso()): BookProgress {
  return { done: [], events: [], updatedAt: at };
}

export function emptyBookState(): BookStateFile {
  return { apiVersion: BOOK_STATE_API_VERSION, books: {} };
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function parseEvidence(value: unknown, source: string, at: string): BookEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${source} 的 ${at} 要是对象`);
  }
  const raw = value as Record<string, unknown>;
  const path = str(raw.path);
  if (!path) throw new Error(`${source} 的 ${at} 缺少 path`);
  const out: BookEvidence = { path };
  if (raw.minBytes !== undefined) {
    if (typeof raw.minBytes !== 'number' || !Number.isFinite(raw.minBytes) || raw.minBytes < 0) {
      throw new Error(`${source} 的 ${at}.minBytes 要是非负数`);
    }
    out.minBytes = raw.minBytes;
  }
  if (raw.contains !== undefined) {
    if (!Array.isArray(raw.contains) || raw.contains.some((item) => typeof item !== 'string' || item === '')) {
      throw new Error(`${source} 的 ${at}.contains 要是非空字符串数组`);
    }
    out.contains = [...raw.contains] as string[];
  }
  return out;
}

function parseStage(value: unknown, source: string, index: number): BookStage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${source} 的第 ${index + 1} 个 stage 要是对象`);
  }
  const raw = value as Record<string, unknown>;
  const id = str(raw.id);
  if (!id) throw new Error(`${source} 的第 ${index + 1} 个 stage 没有 id`);
  if (!/^[a-z][a-z0-9-]*$/.test(id)) {
    throw new Error(`${source} 的 stage id 不合法：${id}（小写字母开头，只含小写字母、数字、减号）`);
  }
  const stage: BookStage = { id, title: str(raw.title) ?? id };
  const purpose = str(raw.purpose);
  const next = str(raw.next);
  const track = str(raw.track);
  if (purpose) stage.purpose = purpose;
  if (next) stage.next = next;
  if (track) stage.track = track;
  const criterion = str(raw.criterion);
  if (criterion) stage.criterion = criterion;
  if (raw.key !== undefined && typeof raw.key !== 'boolean') throw new Error(`${source} 的 ${id}.key 要是布尔值`);
  if (raw.key) stage.key = true;
  for (const field of ['requires', 'resources'] as const) {
    const items = raw[field];
    if (items === undefined) continue;
    if (!Array.isArray(items) || items.some((item) => !str(item))) {
      throw new Error(`${source} 的 ${id}.${field} 要是非空字符串组成的数组`);
    }
    const ids = items.map((item: string) => item.trim());
    if (new Set(ids).size !== ids.length) throw new Error(`${source} 的 ${id}.${field} 有重复引用`);
    if (ids.length) stage[field] = ids;
  }
  if (raw.evidence !== undefined) {
    if (!Array.isArray(raw.evidence)) throw new Error(`${source} 的 stage ${id} 的 evidence 要是数组`);
    const evidence = raw.evidence.map((item, i) => parseEvidence(item, source, `stage ${id} 的 evidence[${i}]`));
    if (evidence.length > 0) stage.evidence = evidence;
  }
  return stage;
}

/** 解析并校验书定义；坏文件明确报错，不静默当空。 */
export function parseBook(text: string, source: string): Book {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`${source} 不是合法 JSON：${(err as Error).message}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${source} 要是 JSON 对象`);
  }
  const raw = value as Record<string, unknown>;
  if (raw.apiVersion !== BOOK_API_VERSION) {
    throw new Error(`${source} 的 apiVersion 不认识：${String(raw.apiVersion)}（只认 ${BOOK_API_VERSION}）`);
  }
  if (!Array.isArray(raw.stages)) throw new Error(`${source} 缺少 stages 数组`);
  const seen = new Set<string>();
  const stages = raw.stages.map((stage, i) => {
    const parsed = parseStage(stage, source, i);
    if (seen.has(parsed.id)) throw new Error(`${source} 的 stage id 重复：${parsed.id}`);
    seen.add(parsed.id);
    return parsed;
  });
  for (const stage of stages) {
    for (const id of stage.requires ?? []) {
      if (!seen.has(id)) throw new Error(`${source} 的 ${stage.id} 引用了不存在的前置任务 ${id}`);
      if (id === stage.id) throw new Error(`${source} 的 ${stage.id} 不能依赖自己`);
    }
  }
  // 按前置数量剥去可达任务，避免深链耗尽调用栈。
  const pending = new Map(stages.map((s) => [s.id, s.requires?.length ?? 0]));
  const children = dependents(stages);
  const queue = stages.filter((s) => !pending.get(s.id)).map((s) => s.id);
  for (const id of queue) {
    pending.delete(id);
    for (const child of children.get(id)!) {
      const left = pending.get(child)! - 1;
      pending.set(child, left);
      if (!left) queue.push(child);
    }
  }
  if (pending.size) throw new Error(`${source} 有循环依赖，受影响的任务：${[...pending.keys()].join('、')}`);
  const book: Book = { apiVersion: BOOK_API_VERSION, stages };
  const title = str(raw.title);
  const about = str(raw.about);
  if (title) book.title = title;
  if (about) book.about = about;
  return book;
}

export function parseProgress(value: unknown, source: string, fallbackAt?: string): BookProgress {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (!raw) throw new Error(`${source} 的进度要是对象`);
  const done = Array.isArray(raw.done) ? raw.done.filter((id): id is string => typeof id === 'string') : [];
  const events: BookEvent[] = [];
  if (Array.isArray(raw.events)) {
    for (const item of raw.events) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Record<string, unknown>;
      if (typeof e.at !== 'string' || typeof e.stage !== 'string') continue;
      const event: BookEvent = { at: e.at, stage: e.stage };
      if (e.by === 'evidence' || e.by === 'confirm') event.by = e.by;
      if (typeof e.note === 'string' && e.note) event.note = e.note;
      events.push(event);
    }
  }
  return {
    done: [...new Set(done)],
    events,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : (fallbackAt ?? nowIso()),
  };
}

/**
 * 解析进度文件。兼容早先的「根上直接 done / events」单书形状（归到 id 为 book 的那本），
 * 读的时候归一，不为了读而重写磁盘。
 */
export function parseBookState(text: string, source: string): BookStateFile {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`${source} 不是合法 JSON：${(err as Error).message}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${source} 要是 JSON 对象`);
  }
  const raw = value as Record<string, unknown>;
  if (raw.apiVersion !== BOOK_STATE_API_VERSION) {
    throw new Error(`${source} 的 apiVersion 不认识：${String(raw.apiVersion)}（只认 ${BOOK_STATE_API_VERSION}）`);
  }
  if (raw.books && typeof raw.books === 'object' && !Array.isArray(raw.books)) {
    const books: Record<string, BookProgress> = {};
    for (const [id, progress] of Object.entries(raw.books as Record<string, unknown>)) {
      books[id] = parseProgress(progress, `${source} 的 ${id}`);
    }
    return { apiVersion: BOOK_STATE_API_VERSION, books };
  }
  if (Array.isArray(raw.done)) {
    return { apiVersion: BOOK_STATE_API_VERSION, books: { book: parseProgress(raw, source) } };
  }
  throw new Error(`${source} 缺少 books（或旧的 done 数组）`);
}

export function progressOf(stateFile: BookStateFile, bookId: string): BookProgress {
  return stateFile.books[bookId] ?? emptyProgress();
}

function dependents(stages: BookStage[]): Map<string, string[]> {
  const children = new Map(stages.map((stage) => [stage.id, [] as string[]]));
  for (const stage of stages) {
    for (const id of stage.requires ?? []) children.get(id)?.push(stage.id);
  }
  return children;
}

/** 先推荐可做的关键任务，其次推荐能通往关键目标的入口。并列时沿用作者的展示顺序。 */
export function currentStage(book: Book, done: readonly string[]): string | undefined {
  const finished = new Set(done);
  const open = book.stages.filter((s) => !finished.has(s.id) && s.requires?.every((id) => finished.has(id)) !== false);
  const key = open.find((s) => s.key);
  if (key) return key.id;
  const stages = new Map(book.stages.map((s) => [s.id, s]));
  const needed = new Set(book.stages.filter((s) => s.key && !finished.has(s.id)).map((s) => s.id));
  for (const id of needed) {
    for (const parent of stages.get(id)?.requires ?? []) if (!finished.has(parent)) needed.add(parent);
  }
  return (open.find((s) => needed.has(s.id)) ?? open[0])?.id;
}

/** 某个已完成阶段是由什么完成的；旧事件没有 by 时按证据核实算。 */
export function completedBy(progress: BookProgress, stageId: string): BookBy | undefined {
  if (!progress.done.includes(stageId)) return undefined;
  for (let i = progress.events.length - 1; i >= 0; i--) {
    const event = progress.events[i];
    if (event?.stage === stageId) return event.by ?? 'evidence';
  }
  return 'evidence';
}

/** 渲染契约：HTML 与 --json 共用。done 只算书里仍存在的阶段。 */
export function bookView(
  book: Book,
  progress: BookProgress,
  opts: { id?: string; html?: string } = {},
): BookView {
  const known = new Set(book.stages.map((stage) => stage.id));
  const done = progress.done.filter((id) => known.has(id));
  const current = currentStage(book, done);
  const finished = new Set(done);
  const children = dependents(book.stages);
  const stages = book.stages.map((stage): BookStageView => {
    const by = completedBy(progress, stage.id);
    return {
      ...stage,
      status: finished.has(stage.id) ? 'done' : stage.id === current ? 'current' : 'todo',
      blockedBy: finished.has(stage.id) ? [] : (stage.requires ?? []).filter((id) => !finished.has(id)),
      leadsTo: children.get(stage.id)!,
      ...(by ? { by } : {}),
    };
  });
  return {
    apiVersion: BOOK_STATE_API_VERSION,
    ...(opts.id ? { book: opts.id } : {}),
    ...(book.title ? { title: book.title } : {}),
    ...(book.about ? { about: book.about } : {}),
    ...(current ? { current } : {}),
    done,
    total: book.stages.length,
    complete: book.stages.length > 0 && done.length === book.stages.length,
    available: stages.filter((s) => s.status !== 'done' && !s.blockedBy.length).map((s) => s.id),
    goals: stages.filter((s) => s.key).map((s) => s.id),
    stages,
    ...(opts.html ? { html: opts.html } : {}),
  };
}
