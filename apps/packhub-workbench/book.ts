// 任务书（book）在工作台里的读写：模板创建、把部件写进 pack.yaml、按 part.from 写回书文件。
// 书定义是 v0 资源（kind: book），形状与校验只认 kernel 的 parseBook；这里只负责工作台这一层的
// 定位、路径边界和 intent 落盘。
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, extname, relative, resolve, sep } from 'node:path';
import { loadIntentFile, updateIntent } from '@packhub/authoring';
import { emptyProgress, bookView, parseBook, type Book, type BookView } from '@packhub/kernel';

export const BOOK_TEMPLATE_ID = 'book';
export const BOOK_TEMPLATE_FILE = 'book.json';

export interface WorkbenchBookIssue {
  code: string;
  message: string;
  severity: 'error';
}

/** 包页需要的书部件信息：读得出来就带 book / view，读不出来带 error。 */
export interface BookPartEntry {
  id: string;
  from: string;
  /** part.from 对应的包内相对路径（/ 分隔）；from 不是 ./ 本地文件时为空 */
  path: string;
  exists: boolean;
  book?: Book;
  /** 新读者首次打开时的任务图 */
  view?: BookView;
  error?: string;
}

export interface CreateBookResult {
  ok: boolean;
  created?: boolean;
  partAdded?: boolean;
  id?: string;
  from?: string;
  path?: string;
  book?: Book;
  issues?: WorkbenchBookIssue[];
  status?: number;
}

export interface SaveBookResult {
  ok: boolean;
  book?: Book;
  path?: string;
  /** 这次保存新建了书文件（工作台 provenance 要记成作者创建） */
  created?: boolean;
  issues?: WorkbenchBookIssue[];
  status?: number;
}

function issue(code: string, message: string): WorkbenchBookIssue {
  return { code, message, severity: 'error' };
}

function fail(code: string, message: string, status: number): { ok: false; issues: WorkbenchBookIssue[]; status: number } {
  return { ok: false, issues: [issue(code, message)], status };
}

/** part.from 必须是包内相对路径；越出包目录的一律不认。 */
function localAbs(dir: string, from: string): string | null {
  if (typeof from !== 'string' || !from.startsWith('./')) return null;
  const root = resolve(dir);
  const abs = resolve(root, from);
  if (abs === root || !abs.startsWith(root + sep)) return null;
  return abs;
}

function relOf(dir: string, abs: string): string {
  return relative(resolve(dir), abs).split(sep).join('/');
}

export function templateBook(): Book {
  return {
    apiVersion: 'packhub.dev/book/v0',
    title: '第一次上手',
    about: '带一件手头的小事来试试。你可以直接动手，也可以先看看示例。',
    stages: [
      {
        id: 'try-it', title: '做出第一份成果', track: '动手试试', key: true,
        purpose: '用自己的材料拿到一份可以检查的结果。',
        next: '给出一份材料，说清结果要给谁用。把第一次尝试留在 output/first-result.md。',
        criterion: '结果中有一段能直接用的内容。',
        evidence: [{ path: 'output/first-result.md' }],
      },
      {
        id: 'first-look', title: '找一个参考案例', track: '自由探索',
        purpose: '找到值得借鉴的做法。', next: '挑一个同类案例，记下你喜欢的地方。', criterion: '能描述一个想借用的细节。',
      },
      {
        id: 'improve', title: '换一种表达', track: '动手试试', requires: ['try-it'],
        next: '保留事实，换成另一种语气，对照两版选出更适合读者的一版。', criterion: '说得出选择理由。',
      },
      {
        id: 'compare', title: '对照参考找差距', track: '自由探索', requires: ['first-look', 'try-it'],
        next: '把你的结果与参考并排放，找一处值得改进的地方。', criterion: '列出一条具体修改建议。',
      },
    ],
  };
}

function inspectBook(dir: string, id: string, from: string): BookPartEntry {
  if (typeof from !== 'string' || !from.startsWith('./')) {
    return { id, from, path: '', exists: false, error: `任务书要来自包内文件：${from}` };
  }
  const abs = localAbs(dir, from);
  if (!abs) {
    return { id, from, path: '', exists: false, error: `任务书路径在包外：${from}` };
  }
  const path = relOf(dir, abs);
  if (!existsSync(abs)) {
    return { id, from, path, exists: false, error: `找不到任务书文件：${from}` };
  }
  if (!statSync(abs).isFile()) {
    return { id, from, path, exists: true, error: `任务书要指向一个 JSON 文件：${from}` };
  }
  try {
    const book = parseBook(readFileSync(abs, 'utf8'), from);
    return { id, from, path, exists: true, book, view: bookView(book, emptyProgress(), { id }) };
  } catch (err) {
    return { id, from, path, exists: true, error: (err as Error).message };
  }
}

/** 包里所有 kind: book 的部件，按 pack.yaml 里的顺序；读不出来也列出来，带 error。 */
export function bookPartEntries(dir: string): BookPartEntry[] {
  const root = resolve(dir);
  const file = resolve(root, 'pack.yaml');
  if (!existsSync(file)) return [];
  const loaded = loadIntentFile(file);
  const entries: BookPartEntry[] = [];
  for (const part of loaded.intent.parts ?? []) {
    if (!part || part.kind !== 'book') continue;
    const from = part.from;
    if (typeof from !== 'string') continue;
    entries.push(inspectBook(dir, part.id ?? '', from));
  }
  return entries;
}

/**
 * 「添加任务书」：没有书部件时写一份模板 book.json，并通过 updateIntent 在 pack.yaml 里
 * 追加 `id: book, kind: book, from: ./book.json`。已经有书部件就原样返回第一本，不重复加。
 */
export function createBookPart(dir: string): CreateBookResult {
  const root = resolve(dir);
  const packFile = resolve(root, 'pack.yaml');
  if (!existsSync(packFile)) return fail('book-pack-missing', `没有 pack.yaml：${root}`, 404);
  const loaded = loadIntentFile(packFile);
  const parts = loaded.intent.parts ?? [];
  const existing = parts.find((part) => part.kind === 'book' && typeof part.from === 'string');
  if (existing) {
    return {
      ok: true,
      created: false,
      partAdded: false,
      id: existing.id,
      from: existing.from,
    };
  }
  if (parts.some((part) => part.id === BOOK_TEMPLATE_ID)) {
    return fail('book-conflict', `部件 id 已被占用：${BOOK_TEMPLATE_ID}`, 409);
  }
  const from = `./${BOOK_TEMPLATE_FILE}`;
  const abs = resolve(root, BOOK_TEMPLATE_FILE);
  let book: Book;
  let fileCreated = false;
  if (existsSync(abs)) {
    if (!statSync(abs).isFile()) return fail('book-exists', `已有同名目录，不能建 ${BOOK_TEMPLATE_FILE}`, 409);
    try {
      book = parseBook(readFileSync(abs, 'utf8'), from);
    } catch (err) {
      return fail('book-invalid', `${BOOK_TEMPLATE_FILE} 已存在，但不是合法任务书：${(err as Error).message}`, 422);
    }
  } else {
    book = templateBook();
    // 模板也要过一遍 parseBook，保证工作台写出去的示例永远是合法形状。
    parseBook(JSON.stringify(book), from);
    writeFileSync(abs, `${JSON.stringify(book, null, 2)}\n`, 'utf8');
    fileCreated = true;
  }
  const result = updateIntent(root, (intent) => {
    intent.parts = intent.parts ?? [];
    intent.parts.push({ id: BOOK_TEMPLATE_ID, kind: 'book', from });
  });
  if (!result.ok) {
    // pack.yaml 没写成功，把这次新建的书文件收回，不留下没有部件认领的散文件。
    if (fileCreated) {
      try { unlinkSync(abs); } catch { /* 已经没了就算了 */ }
    }
    return { ok: false, issues: result.issues.map((item) => issue(item.code, item.message)), status: 422 };
  }
  return {
    ok: true,
    created: fileCreated,
    partAdded: true,
    id: BOOK_TEMPLATE_ID,
    from,
    path: BOOK_TEMPLATE_FILE,
    book,
  };
}

/**
 * 保存任务书内容：按书部件找到 part.from 指向的本地 JSON 文件，parseBook 校验通过才写盘。
 * 不认包外路径、非 ./ 来源、非 .json 文件；内容写 parseBook 归一后的形状（未知键不落盘）。
 */
export function saveBookPart(dir: string, id: string, value: unknown): SaveBookResult {
  const root = resolve(dir);
  const packFile = resolve(root, 'pack.yaml');
  if (!existsSync(packFile)) return fail('book-pack-missing', `没有 pack.yaml：${root}`, 404);
  if (!id) return fail('book-id-missing', '缺少任务书部件 id', 400);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return fail('book-shape', '任务书内容要是一个对象', 400);
  }
  const loaded = loadIntentFile(packFile);
  const part = (loaded.intent.parts ?? []).find((item) => item.id === id && item.kind === 'book');
  if (!part) return fail('book-part-missing', `没有这个任务书部件：${id}`, 404);
  const abs = localAbs(root, part.from);
  if (!abs) return fail('book-outside', `任务书路径在包外：${part.from}`, 422);
  if (extname(abs).toLowerCase() !== '.json') {
    return fail('book-file', `任务书要写在 JSON 文件里：${part.from}`, 422);
  }
  if (existsSync(abs) && !statSync(abs).isFile()) {
    return fail('book-file', `任务书路径不是文件：${part.from}`, 409);
  }
  let book: Book;
  try {
    book = parseBook(JSON.stringify(value), part.from);
  } catch (err) {
    return fail('book-invalid', (err as Error).message, 422);
  }
  const created = !existsSync(abs);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, `${JSON.stringify(book, null, 2)}\n`, 'utf8');
  return { ok: true, book, path: relOf(root, abs), ...(created ? { created: true } : {}) };
}
