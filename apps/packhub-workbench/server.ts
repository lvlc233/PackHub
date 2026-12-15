// PackHub Workbench · 本机服务（G2 v1：文件夹工作台）
// 浏览器只 fetch + 渲染；树、写盘、导入、预览、构建、发版都走服务端与 @packhub/authoring。
// 运行：pnpm workbench <pack-dir>

import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { unpackArchive, removeUnpacked } from './archive.ts';
import { previewPackImport, importPackInto, importArchiveInto, stageDroppedPack, commitStagedPack } from './pack-import.ts';
import { newNote, renameNoteText } from './notes.ts';
import { inspectNpmCli } from './npm-cli.ts';
import { isSkillsAddCommand, stageSkillsAdd } from './skills-add.ts';
import { bookPartEntries, createBookPart, saveBookPart } from './book.ts';
import { checkUpstream, githubDefaultBranch, githubOriginParts, originAtCommit, type OriginSpec } from './upstream.ts';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  addPart,
  removePart,
  build,
  checkPack,
  compileIntent,
  editPart,
  hashText,
  ingest,
  inspectSource,
  loadIntentFile,
  newPack,
  planIntent,
  removeEdit,
  scanSources,
  shipPack,
  updateIntent,
  type AuthorIssue,
} from '@packhub/authoring';
import { configPath, listRegistries, upsertRegistry } from '@packhub/runtime';
import { fetchGithubSubdir, httpJson } from '@packhub/runtime';

const ROOT = process.cwd();
/** 工作台自己的包区：外部包导入后复制到这里，和来源解耦。 */
const IMPORTS_ROOT = resolve(process.env.PACKHUB_IMPORTS_ROOT ?? join(ROOT, 'tmp', 'workbench-packs'));
const AUTHOR_NOTES = 'AUTHOR_NOTES.md';
const APP_DIR = join(ROOT, 'apps', 'packhub-workbench', 'app');
let packDir = resolve(process.argv[2] ?? join(ROOT, 'tmp', 'workbench-pack'));
const PORT = Number(process.env.WORKBENCH_PORT ?? 4520);
const LIBRARY = resolve(process.env.PACKHUB_LIBRARY ?? join(ROOT, 'tmp', 'library'));
const STUDIO_STATE = resolve(process.env.PACKHUB_STUDIO_STATE ?? join(homedir(), '.packhub', 'studio.json'));

function readRecents(): string[] {
  try {
    const raw = JSON.parse(readFileSync(STUDIO_STATE, 'utf8')) as { recent?: unknown };
    return Array.isArray(raw.recent) ? raw.recent.filter((d): d is string => typeof d === 'string') : [];
  } catch { return []; }
}
function writeRecents(list: string[]): void {
  mkdirSync(dirname(STUDIO_STATE), { recursive: true });
  writeFileSync(STUDIO_STATE, `${JSON.stringify({ recent: list.slice(0, 10) }, null, 2)}\n`, 'utf8');
}
function rememberPack(dir: string): void {
  const list = readRecents().filter((d) => d !== dir);
  list.unshift(dir);
  writeRecents(list);
}
rememberPack(packDir);
function packInfo(dir: string): { dir: string; exists: boolean; name?: string; title?: string; version?: string } {
  const file = join(dir, 'pack.yaml');
  if (!existsSync(file)) return { dir, exists: false };
  try {
    const loaded = loadIntentFile(file);
    return { dir, exists: true, name: loaded.intent.pack.name, title: loaded.intent.pack.title ?? loaded.intent.pack.name, version: loaded.intent.pack.version };
  } catch { return { dir, exists: false }; }
}

/** 工作台只允许操作自己打开过的包：当前包，或最近列表里的目录。 */
function deletablePack(dir: string): boolean {
  const target = resolve(dir);
  return target === packDir || readRecents().includes(target);
}

/** 删除前给人看的体量：整个目录里有多少文件、多少字节。 */
function dirStats(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const abs = join(current, entry.name);
      if (entry.isDirectory()) { walk(abs); continue; }
      try { files += 1; bytes += statSync(abs).size; } catch { /* 扫描期间消失的文件不计 */ }
    }
  };
  try { walk(dir); } catch { /* 读不动的目录按已统计的算 */ }
  return { files, bytes };
}

// 「导入包」面板的拖拽暂存会话：拖进来的内容落到临时目录，先给预览，确认才真正导入。
interface PackStageSession { dir: string; root: string; at: number }
const PACK_STAGE_SESSIONS = new Map<string, PackStageSession>();
const PACK_STAGE_TTL = 10 * 60 * 1000;
function packStageSweep(): void {
  const now = Date.now();
  for (const [token, session] of PACK_STAGE_SESSIONS) {
    if (now - session.at > PACK_STAGE_TTL) {
      rmSync(session.dir, { recursive: true, force: true });
      PACK_STAGE_SESSIONS.delete(token);
    }
  }
}
function packStageGet(token: string): PackStageSession | undefined {
  packStageSweep();
  const session = PACK_STAGE_SESSIONS.get(token);
  if (session) session.at = Date.now();
  return session;
}

// 压缩包预览会话：解到临时目录后先把候选交给用户勾选，确认或超时才落盘。
interface ArchiveSession { dir: string; files: string[]; at: number; name: string; origin?: string }
const ARCHIVE_SESSIONS = new Map<string, ArchiveSession>();
interface UpstreamSession { dir: string; files: string[]; at: number; id: string; origin: string; pin: string }
const UPSTREAM_SESSIONS = new Map<string, UpstreamSession>();
const ARCHIVE_TTL = 10 * 60 * 1000;
function upstreamSweep(): void {
  const now = Date.now();
  for (const [token, session] of UPSTREAM_SESSIONS) {
    if (now - session.at > ARCHIVE_TTL) { rmSync(session.dir, { recursive: true, force: true }); UPSTREAM_SESSIONS.delete(token); }
  }
}
function archiveSweep(): void {
  const now = Date.now();
  for (const [token, session] of ARCHIVE_SESSIONS) {
    if (now - session.at > ARCHIVE_TTL) {
      removeUnpacked(session.dir);
      ARCHIVE_SESSIONS.delete(token);
    }
  }
}
function archiveGet(token: string): ArchiveSession | undefined {
  archiveSweep();
  const session = ARCHIVE_SESSIONS.get(token);
  if (session) session.at = Date.now();
  return session;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

function json(res: import('node:http').ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}
function text(res: import('node:http').ServerResponse, status: number, value: string, type = 'text/plain; charset=utf-8'): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(value);
}
function body(req: import('node:http').IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((done, fail) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; if (raw.length > 4_000_000) fail(new Error('请求太大')); });
    req.on('end', () => { try { done(raw ? JSON.parse(raw) as Record<string, unknown> : {}); } catch (err) { fail(new Error(`请求不是 JSON：${(err as Error).message}`)); } });
    req.on('error', fail);
  });
}
function fail(res: import('node:http').ServerResponse, status: number, code: string, message: string): void {
  json(res, status, { ok: false, issues: [{ code, message, severity: 'error' }] });
}
function remoteId(from: string): string {
  let value = from.replace(/^(npm:|github:|https?:\/\/)/, '');
  value = value.replace(/@[^/]*$/, '');
  value = value.split(/[/#?]/).filter(Boolean).pop() ?? '';
  value = value.replace(/\.git$/, '');
  return slug(value) || 'remote';
}
function slug(value: string): string {
  return String(value).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'part';
}

const SKIP = new Set(['node_modules', '.git', 'build', '.packhub', '.workbench']);
const TEXT_EXT = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.mjs', '.cjs', '.js', '.py', '.sh', '.ps1', '.toml', '.cfg', '.ini']);
const ROOT_PLAIN = new Set(['readme.md', 'license', 'license.md', 'changelog.md', 'contributing.md', 'security.md']);
const ENTRY_FILES = ['index.mjs', 'index.js', 'index.cjs', 'main.py', 'run.sh', 'run.ps1'];

function isPackYaml(rel: string): boolean {
  const abs = resolve(packDir, rel);
  return abs.toLowerCase() === resolve(packDir, 'pack.yaml').toLowerCase();
}
function validateFormat(abs: string, text: string): string | null {
  if (extname(abs).toLowerCase() !== '.json') return null;
  try { JSON.parse(text); return null; }
  catch (err) { return `JSON 解析失败：${(err as Error).message}`; }
}
function safeRel(rel: string): string | null {
  if (!rel || isAbsolute(rel)) return null;
  const abs = resolve(packDir, rel);
  return abs === packDir || abs.startsWith(packDir + sep) ? abs : null;
}
function toRel(abs: string): string {
  return abs.slice(packDir.length + 1).split(sep).join('/');
}

// ---------- 资源库（用户自己的资源） ----------
interface LibraryItem { kind: string; id: string; path: string; name: string; description: string; source?: string; addedAt?: string; displayName?: string; tags?: string[]; usedBy?: { name: string; title: string }[] }

function describeSource(abs: string): string {
  const candidates = [join(abs, 'SKILL.md'), join(abs, 'README.md'), abs];
  for (const file of candidates) {
    try {
      if (!existsSync(file) || !statSync(file).isFile()) continue;
      const text = readFileSync(file, 'utf8');
      const fm = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
      if (fm) {
        const line = /^description:\s*(.+)$/m.exec(fm[1] ?? '');
        if (line) return line[1]!.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
      }
      if (file.endsWith('.json')) {
        try {
          const data = JSON.parse(text) as { description?: unknown; note?: unknown };
          if (typeof data.description === 'string') return data.description;
          if (typeof data.note === 'string') return data.note;
        } catch { /* fallthrough */ }
      }
      const body = text.replace(/^---[\s\S]*?---\s*/, '');
      const para = body.split(/\n{2,}/).map((s) => s.trim()).find((s) => s && !s.startsWith('#'));
      if (para) return para.split('\n')[0]!.slice(0, 140);
    } catch { /* skip */ }
  }
  return '';
}

function libraryMetaFile(): string { return join(LIBRARY, '.packhub-library.json'); }
function fetchRemoteSource(raw: string): { dir: string; cleanup: () => void } {
  const tmp = mkdtempSync(join(tmpdir(), 'packhub-library-'));
  const cleanup = () => { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* 已清理 */ } };
  if (raw.startsWith('npm:')) {
    const spec = raw.slice(4).trim();
    if (!/^[a-z0-9@/._-]+$/i.test(spec)) throw new Error('npm 包名不合法');
    const npmArgs = ['pack', spec, '--pack-destination', tmp];
    if (process.platform === 'win32') {
      const npmBin = join(dirname(process.execPath), 'npm.cmd');
      execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/c', npmBin, ...npmArgs], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000 });
    } else {
      execFileSync('npm', npmArgs, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000 });
    }
    const tgz = readdirSync(tmp).find((f) => f.endsWith('.tgz'));
    if (!tgz) throw new Error('npm pack 没有产出');
    execFileSync('tar', ['-xzf', join(tmp, tgz), '-C', tmp], { stdio: ['ignore', 'pipe', 'pipe'] });
    return { dir: join(tmp, 'package'), cleanup };
  }
  const url = raw.startsWith('github:')
    ? `https://github.com/${raw.slice(7).replace(/^\/+/, '')}.git`
    : raw.startsWith('git+')
      ? raw.slice(4)
      : raw;
  if (!/^https?:\/\//.test(url) && !/^git@/.test(url)) throw new Error('只支持 npm:包名、github:owner/repo 或 https 地址');
  const target = join(tmp, 'repo');
  execFileSync('git', ['clone', '--depth', '1', url, target], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000 });
  return { dir: target, cleanup };
}
function normalizeTags(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  return [...new Set(list.map((tag) => String(tag).replace(/^#/, '').trim().toLowerCase()).filter(Boolean).map((tag) => tag.slice(0, 24)))].slice(0, 12);
}
interface LibraryMeta { source?: string; addedAt?: string; description?: string; displayName?: string; tags?: string[] }
function readLibraryMeta(): Record<string, LibraryMeta> {
  try { return JSON.parse(readFileSync(libraryMetaFile(), 'utf8')); } catch { return {}; }
}
function writeLibraryMeta(meta: Record<string, LibraryMeta>): void {
  mkdirSync(LIBRARY, { recursive: true });
  writeFileSync(libraryMetaFile(), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
}
function libraryUsage(): Map<string, { name: string; title: string }[]> {
  const usage = new Map<string, { name: string; title: string }[]>();
  const packs = [packDir, ...readRecents()];
  for (const dir of packs) {
    try {
      const loaded = loadIntentFile(join(dir, 'pack.yaml'));
      const label = { name: loaded.intent.pack.name, title: loaded.intent.pack.title ?? loaded.intent.pack.name };
      for (const part of loaded.intent.parts ?? []) {
        const key = `${part.kind}:${part.id}`;
        const list = usage.get(key) ?? [];
        if (!list.some((u) => u.name === label.name)) list.push(label);
        usage.set(key, list);
      }
    } catch { /* 不是包就跳过 */ }
  }
  return usage;
}
function scanLibrary(): LibraryItem[] {
  const items: LibraryItem[] = [];
  if (!existsSync(LIBRARY)) return items;
  const walk = (dir: string, depth: number): void => {
    if (depth > 2) return;
    for (const entry of readdirSync(dir).sort()) {
      if (entry.startsWith('.') || entry === 'node_modules') continue;
      const abs = join(dir, entry);
      const stat = statSync(abs);
      if (stat.isDirectory()) {
        if (existsSync(join(abs, 'SKILL.md'))) {
          items.push({ kind: 'skill', id: slug(entry), path: abs, name: entry, description: describeSource(abs) });
          continue;
        }
        if (existsSync(join(abs, 'package.json')) || ENTRY_FILES.some((f) => existsSync(join(abs, f)))) {
          items.push({ kind: 'command', id: slug(entry), path: abs, name: entry, description: describeSource(abs) });
          continue;
        }
        const hasFiles = readdirSync(abs).some((child) => { try { return statSync(join(abs, child)).isFile(); } catch { return false; } });
        if (hasFiles && depth > 0) {
          items.push({ kind: 'other', id: slug(entry), path: abs, name: entry, description: describeSource(abs) });
          continue;
        }
        walk(abs, depth + 1);
        continue;
      }
      const ext = extname(entry).toLowerCase();
      if (ext === '.md') items.push({ kind: 'doc', id: slug(entry.replace(/\.md$/i, '')), path: abs, name: entry, description: describeSource(abs) });
      else if (ext === '.json' || ext === '.yaml' || ext === '.yml') items.push({ kind: 'config', id: slug(entry.replace(/\.[^.]+$/, '')), path: abs, name: entry, description: describeSource(abs) });
    }
  };
  walk(LIBRARY, 0);
  const meta = readLibraryMeta();
  const usage = libraryUsage();
  return items.map((item) => ({ ...item, ...(meta[`${item.kind}:${item.id}`] ?? {}), description: meta[`${item.kind}:${item.id}`]?.description ?? item.description, usedBy: usage.get(`${item.kind}:${item.id}`) ?? [] }));
}

/** 包内导入也先落到资源库：一次导入的资源，其它包也要能直接引用。 */
interface LibraryStage { ok: boolean; item?: LibraryItem; created?: boolean; issues: AuthorIssue[] }
function libraryIssue(code: string, message: string): AuthorIssue {
  return { code, message, severity: 'error' } as AuthorIssue;
}
function libraryRel(kind: string, id: string, ext: string): string {
  if (kind === 'skill') return `skills/${id}`;
  if (kind === 'command') return `commands/${id}`;
  if (kind === 'doc') return `docs/${id}.md`;
  if (kind === 'config') return `config/${id}${ext}`;
  return `other/${id}`;
}
function samePath(a: string, b: string): boolean {
  return resolve(a).toLowerCase() === resolve(b).toLowerCase();
}
function stageIntoLibrary(source: string, origin = source, preferredId?: string): LibraryStage {
  let actual = source;
  let cleanup = () => { /* 本地来源不用清理 */ };
  if (/^(npm:|github:|git\+|https?:\/\/)/.test(source)) {
    try {
      const fetched = fetchRemoteSource(source);
      actual = fetched.dir;
      cleanup = fetched.cleanup;
    } catch (err) {
      return { ok: false, issues: [libraryIssue('library-fetch', `取不到这个来源：${(err as Error).message}`)] };
    }
  } else {
    actual = resolve(source);
  }
  try {
    if (!existsSync(actual)) return { ok: false, issues: [libraryIssue('library-source', '这个路径不存在')] };
    const current = scanLibrary();
    const byPath = current.find((item) => samePath(item.path, actual));
    if (byPath) return { ok: true, item: byPath, created: false, issues: [] };
    const inspected = inspectSource(LIBRARY, actual);
    const proposal = inspected.proposal;
    if (!proposal) return { ok: false, issues: inspected.issues.length ? inspected.issues : [libraryIssue('library-add', '认不出这个资源')] };
    let itemId = preferredId || proposal.id;
    if (!preferredId && source.startsWith('npm:')) {
      try {
        const pkg = JSON.parse(readFileSync(join(actual, 'package.json'), 'utf8')) as { name?: string };
        if (pkg.name) itemId = slug(String(pkg.name).split('/').pop() ?? itemId);
      } catch { /* 没有 package.json 就用目录名 */ }
    }
    const existing = current.find((item) => item.kind === proposal.kind && item.id === itemId);
    if (existing) return { ok: true, item: existing, created: false, issues: [] };
    const ext = statSync(actual).isDirectory() ? '' : extname(actual);
    const dest = join(LIBRARY, libraryRel(proposal.kind, itemId, ext));
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(actual, dest, { recursive: true });
    const key = `${proposal.kind}:${itemId}`;
    const meta = readLibraryMeta();
    meta[key] = { source: origin, addedAt: new Date().toISOString() };
    writeLibraryMeta(meta);
    const item: LibraryItem = { kind: proposal.kind, id: itemId, path: dest, name: basename(actual), description: describeSource(dest), source: origin, addedAt: meta[key]!.addedAt };
    return { ok: true, item, created: true, issues: [] };
  } finally {
    cleanup();
  }
}
function unstageLibraryItem(item: LibraryItem): void {
  try { rmSync(item.path, { recursive: true, force: true }); } catch { /* 已清理 */ }
  const meta = readLibraryMeta();
  delete meta[`${item.kind}:${item.id}`];
  writeLibraryMeta(meta);
}
/** 老包里已经落地的资源也补进库，避免"包里有、库里没有"的历史遗留。 */
function backfillPackIntoLibrary(dir: string): void {
  try {
    const loaded = loadIntentFile(join(dir, 'pack.yaml'));
    const label = loaded.intent.pack.name;
    for (const part of loaded.intent.parts ?? []) {
      if (!part.from.startsWith('./')) continue;
      const source = resolve(dir, part.from.slice(2));
      if (!existsSync(source)) continue;
      const staged = stageIntoLibrary(source, `来自包：${label}`, part.id);
      if (staged.ok && staged.created && staged.item) {
        const key = `${staged.item.kind}:${staged.item.id}`;
        const meta = readLibraryMeta();
        meta[key] = { ...(meta[key] ?? {}), source: `来自包：${label}`, addedAt: meta[key]?.addedAt ?? new Date().toISOString() };
        writeLibraryMeta(meta);
      }
    }
  } catch { /* 不是包就跳过 */ }
}
/** 随手记：把一段文字落成一个 md。library=进资源库；pack=直接进当前包并登记成 doc part。 */
interface NoteResult { ok: boolean; id?: string; path?: string; target: string; name: string; issues: AuthorIssue[]; item?: LibraryItem }
function createNoteResource(name: string, content: string, target: 'library' | 'pack'): NoteResult {
  const origin = '创建资源';
  const stamp = new Date().toISOString();
  let note = newNote(name, content);
  // 极端情况下的撞名保护：换盐重算，绝不覆盖已有文件。
  for (let attempt = 0; attempt < 5; attempt++) {
    const taken = target === 'library'
      ? existsSync(join(LIBRARY, 'docs', note.file))
      : existsSync(join(packDir, 'notes', note.file));
    if (!taken) break;
    note = newNote(name, content, Date.now(), Math.random().toString(36).slice(2));
  }
  if (target === 'library') {
    const dest = join(LIBRARY, 'docs', note.file);
    if (existsSync(dest)) return { ok: false, target, name: note.name, issues: [libraryIssue('note-exists', '已经有一条同名资源')] };
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, note.text, 'utf8');
    const meta = readLibraryMeta();
    meta[`doc:${note.id}`] = { source: origin, addedAt: stamp, description: note.name, displayName: note.name };
    writeLibraryMeta(meta);
    const item: LibraryItem = { kind: 'doc', id: note.id, path: dest, name: note.name, description: note.name, displayName: note.name, source: origin, addedAt: stamp };
    return { ok: true, id: note.id, path: dest, target, name: note.name, issues: [], item };
  }
  // pack：写到 notes/ 下，scanTree 会把它推导成 doc part；再同步进 pack.yaml，并把显示名写进 summary。
  const dest = join(packDir, 'notes', note.file);
  if (!existsSync(join(packDir, 'pack.yaml'))) return { ok: false, target, name: note.name, issues: [libraryIssue('note-nopack', '当前没有打开的包')] };
  if (existsSync(dest)) return { ok: false, target, name: note.name, issues: [libraryIssue('note-exists', '已经有一条同名资源')] };
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, note.text, 'utf8');
  const rel = toRel(dest);
  const derived = scanTree().parts.filter((p) => p.from === `./${rel}`);
  const sync = syncDerived(derived);
  if (!sync.ok) {
    try { unlinkSync(dest); } catch { /* 已清 */ }
    return { ok: false, target, name: note.name, issues: 'issues' in sync ? sync.issues : [libraryIssue('note-sync', sync.message)] };
  }
  updateIntent(packDir, (intent) => {
    const part = intent.parts?.find((p) => p.from === `./${rel}`);
    if (part) part.summary = note.name;
  });
  const prov = readProv();
  if (!prov.created.includes(rel)) { prov.created.push(rel); saveProv(prov); }
  // 和包内其它资源一样回填资源库：下次打开包也会补，这里立刻补上保持一致。
  backfillPackIntoLibrary(packDir);
  return { ok: true, id: note.id, path: rel, target, name: note.name, issues: [] };
}
interface PackImportResult { ok: boolean; applied: string[]; issues: AuthorIssue[]; library?: LibraryItem }
/** origin 只接受可锁定的远端来源；「压缩包：…」这类备注不当作 origin。 */
function lockableOrigin(origin: string): string | undefined {
  return /^(github:[^\s@]+@[0-9a-f]{7,40}|npm:@?[^\s@]+@\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/.test(origin)
    ? origin
    : undefined;
}

function importIntoPackViaLibrary(source: string, origin = source): PackImportResult {
  const staged = stageIntoLibrary(source, origin);
  if (!staged.ok || !staged.item) return { ok: false, applied: [], issues: staged.issues };
  const result = ingest({ dir: packDir, from: staged.item.path, apply: true, ...(lockableOrigin(origin) ? { origin: lockableOrigin(origin) } : {}) });
  if (!result.ok) {
    if (staged.created) unstageLibraryItem(staged.item);
    return { ok: result.ok, applied: result.applied ?? [], issues: result.issues };
  }
  return { ok: true, applied: result.applied ?? [], issues: [], library: staged.item };
}

// ---------- 目录树与推导 ----------
interface Node {
  path: string; type: 'file' | 'dir' | 'part'; role: string;
  partId?: string; virtual?: boolean; editable: boolean; installs: boolean; size?: number;
}
interface Derived { id: string; kind: string; from: string; commands?: { name: string; run: string; usage: string }[] }

function readText(abs: string): string {
  return readFileSync(abs, 'utf8').replace(/^\uFEFF/, '');
}
function hasSkillDir(abs: string): boolean {
  return existsSync(join(abs, 'SKILL.md'));
}
function commandOf(abs: string): Derived | null {
  const pkgFile = join(abs, 'package.json');
  if (existsSync(pkgFile)) {
    try {
      const pkg = JSON.parse(readText(pkgFile)) as { bin?: Record<string, string> };
      const bin = pkg.bin && typeof pkg.bin === 'object' ? Object.entries(pkg.bin).filter(([, run]) => typeof run === 'string') : [];
      if (bin.length) {
        return {
          id: slug(abs.split(sep).pop() ?? 'cmd'),
          kind: 'command',
          from: `./${toRel(abs)}`,
          commands: bin.map(([name, run]) => ({ name, run, usage: name })),
        };
      }
    } catch { /* 无效 package.json 当普通目录 */ }
  }
  const entry = ENTRY_FILES.find((name) => existsSync(join(abs, name)));
  if (entry) {
    const id = slug(abs.split(sep).pop() ?? 'cmd');
    return { id, kind: 'command', from: `./${toRel(abs)}`, commands: [{ name: id, run: entry, usage: id }] };
  }
  return null;
}

function walk(abs: string, rel: string, parentPart: string | undefined, nodes: Node[], parts: Derived[]): void {
  if (!existsSync(abs)) return;
  for (const entry of readdirSync(abs).sort()) {
    if (entry.startsWith('.') || SKIP.has(entry)) continue;
    const childAbs = join(abs, entry);
    const childRel = rel ? `${rel}/${entry}` : entry;
    let stat;
    try { stat = statSync(childAbs); } catch { continue; }
    if (stat.isDirectory()) {
      const dirRel = childRel;
      if (!parentPart) {
        const skill = hasSkillDir(childAbs);
        const command = skill ? null : commandOf(childAbs);
        if (skill) {
          const id = slug(entry);
          parts.push({ id, kind: 'skill', from: `./${dirRel}` });
          nodes.push({ path: dirRel, type: 'dir', role: 'skill', partId: id, editable: false, installs: true });
          walk(childAbs, dirRel, id, nodes, parts);
          continue;
        }
        if (command) {
          parts.push(command);
          nodes.push({ path: dirRel, type: 'dir', role: 'command', partId: command.id, editable: false, installs: true });
          walk(childAbs, dirRel, command.id, nodes, parts);
          continue;
        }
      }
      nodes.push({ path: dirRel, type: 'dir', role: 'dir', editable: false, installs: !!parentPart });
      walk(childAbs, dirRel, parentPart, nodes, parts);
      continue;
    }
    if (entry === 'pack.yaml') {
      nodes.push({ path: 'pack.yaml', type: 'file', role: 'intent', editable: true, installs: true, size: stat.size });
      continue;
    }
    if (!rel && entry === AUTHOR_NOTES) {
      nodes.push({ path: AUTHOR_NOTES, type: 'file', role: 'plain', editable: true, installs: false, size: stat.size });
      continue;
    }
    if (entry === 'package.json') {
      nodes.push({ path: childRel, type: 'file', role: 'plain', editable: true, installs: !!parentPart, size: stat.size });
      continue;
    }
    const ext = extname(entry).toLowerCase();
    const editable = TEXT_EXT.has(ext) && stat.size <= 256 * 1024;
    if (parentPart) {
      nodes.push({ path: childRel, type: 'file', role: 'plain', partId: parentPart, editable, installs: true, size: stat.size });
      continue;
    }
    const rootPlain = !rel && ROOT_PLAIN.has(entry.toLowerCase());
    if (rootPlain) {
      nodes.push({ path: childRel, type: 'file', role: 'plain', editable, installs: false, size: stat.size });
      continue;
    }
    if (ext === '.md') {
      const id = slug(entry.replace(/\.md$/i, ''));
      parts.push({ id, kind: 'doc', from: `./${childRel}` });
      nodes.push({ path: childRel, type: 'file', role: 'doc', partId: id, editable, installs: true, size: stat.size });
      continue;
    }
    if (ext === '.json' || ext === '.yaml' || ext === '.yml') {
      const id = slug(entry.replace(/\.[^.]+$/, ''));
      parts.push({ id, kind: 'config', from: `./${childRel}` });
      nodes.push({ path: childRel, type: 'file', role: 'config', partId: id, editable, installs: true, size: stat.size });
      continue;
    }
    nodes.push({ path: childRel, type: 'file', role: 'plain', editable, installs: false, size: stat.size });
  }
}

function scanTree(): { nodes: Node[]; parts: Derived[] } {
  const nodes: Node[] = [];
  const parts: Derived[] = [];
  walk(packDir, '', undefined, nodes, parts);
  return { nodes, parts };
}

// ---------- 本地 provenance（包外） ----------
interface Provenance { created: string[]; imported: string[]; mode: Record<string, 'direct' | 'overlay'> }
function provFile(): string {
  const hash = createHash('sha1').update(packDir).digest('hex').slice(0, 12);
  return join(tmpdir(), 'packhub-workbench', `${hash}.json`);
}
function readProv(): Provenance {
  try { return JSON.parse(readFileSync(provFile(), 'utf8')) as Provenance; }
  catch { return { created: [], imported: [], mode: {} }; }
}
function saveProv(prov: Provenance): void {
  mkdirSync(dirname(provFile()), { recursive: true });
  writeFileSync(provFile(), JSON.stringify(prov, null, 2), 'utf8');
}
function rememberCreated(rel: string): void {
  if (!rel) return;
  const prov = readProv();
  if (prov.created.includes(rel)) return;
  prov.created.push(rel);
  saveProv(prov);
}
function modeOf(partId: string | undefined, rel: string): 'direct' | 'overlay' {
  const prov = readProv();
  if (partId && prov.mode[partId]) return prov.mode[partId];
  if (rel && (prov.created.includes(rel) || prov.created.some((p) => p.startsWith(rel + '/')))) return 'direct';
  if (rel && (prov.imported.includes(rel) || prov.imported.some((p) => p.startsWith(rel + '/')))) return 'overlay';
  return partId ? 'overlay' : 'direct';
}

// ---------- 推导 parts 同步 ----------
function syncDerived(derived: Derived[]): { ok: true; added: string[] } | { ok: false; code: 'conflict'; message: string } | { ok: false; code: 'invalid'; issues: AuthorIssue[] } {
  if (!derived.length) return { ok: true, added: [] };
  const added: string[] = [];
  let conflict: string | undefined;
  let invalid: AuthorIssue[] | undefined;
  const result = updateIntent(packDir, (intent) => {
    for (const item of derived) {
      const exists = (intent.parts ?? []).find((p) => p.from === item.from);
      if (exists) continue;
      if ((intent.parts ?? []).some((p) => p.id === item.id)) { conflict = item.id; return; }
      intent.parts = intent.parts ?? [];
      intent.parts.push({
        id: item.id, kind: item.kind as never, from: item.from,
        ...(item.commands ? { commands: item.commands } : {}),
      });
      added.push(item.id);
    }
  });
  if (conflict) return { ok: false, code: 'conflict', message: `部件 id 已存在：${conflict}` };
  if (!result.ok) { invalid = result.issues; return { ok: false, code: 'invalid', issues: invalid }; }
  return { ok: true, added };
}

// ---------- 状态 / 预览 ----------
function filesFor(from: string): { path: string; text: string }[] {
  if (!from.startsWith('./')) return [];
  const abs = resolve(packDir, from);
  if (!existsSync(abs)) return [];
  const stat = statSync(abs);
  if (!stat.isDirectory()) {
    if (!TEXT_EXT.has(extname(abs).toLowerCase()) || stat.size > 256 * 1024) return [];
    return [{ path: abs.split(/[\\/]/).pop() ?? 'file', text: readText(abs) }];
  }
  const out: { path: string; text: string }[] = [];
  const collect = (dir: string, base: string, depth = 0): void => {
    if (depth > 6) return;
    for (const entry of readdirSync(dir).sort()) {
      if (entry.startsWith('.') || SKIP.has(entry)) continue;
      const child = join(dir, entry);
      const st = statSync(child);
      if (st.isDirectory()) { collect(child, base, depth + 1); continue; }
      if (!TEXT_EXT.has(extname(entry).toLowerCase()) || st.size > 256 * 1024) continue;
      out.push({ path: child.slice(base.length + 1).split(sep).join('/'), text: readFileSync(child, 'utf8') });
    }
  };
  collect(abs, abs);
  return out;
}

interface PreviewFile { path: string; text: string; patched?: boolean }
interface PreviewSkill { id: string; name: string; description: string; path: string }
interface PreviewDestination { kind: string; label: string; path: string }
interface Preview {
  content: string;
  files: PreviewFile[];
  skills: PreviewSkill[];
  destinations: PreviewDestination[];
  planHash?: string;
  issues: (AuthorIssue & { partId?: string })[];
  host: string;
}

const PREVIEW_HOSTS = ['dsh', 'claude-code', 'codex', 'opencode', 'workbody', 'hermes', 'antigravity'];

function frontmatterOf(text: string): { name?: string; description?: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const out: { name?: string; description?: string } = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^(name|description):\s*(.*)$/.exec(line);
    if (kv) out[kv[1] as 'name' | 'description'] = kv[2]!.replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

function skillMeta(packRoot: string, id: string, from: string): { name: string; description: string } {
  try {
    const file = join(packRoot, from, 'SKILL.md');
    if (!existsSync(file)) return { name: id, description: '' };
    const fm = frontmatterOf(readFileSync(file, 'utf8'));
    return { name: fm.name || id, description: fm.description || '' };
  } catch { return { name: id, description: '' }; }
}

function preview(host: string = 'dsh'): Preview {
  const result = planIntent({ dir: packDir, harness: host as never });
  let patchParts: string[] = [];
  try { patchParts = (loadIntentFile(join(packDir, 'pack.yaml')).intent.adjust?.patch ?? []).map((item) => item.part); } catch { /* 清单坏了就映射不到 */ }
  const issues = result.issues.map((issue) => {
    const m = /^modify\[(\d+)\]/.exec(issue.message || '');
    const partId = m ? patchParts[Number(m[1])] : undefined;
    return partId ? { ...issue, partId } : issue;
  });
  if (!result.plan) return { content: '', files: [], skills: [], destinations: [], issues, host };
  const instruction = result.plan.actions.find((a) => a.op === 'instruction');
  const content = instruction && 'content' in instruction ? String(instruction.content ?? '') : '';
  const files: PreviewFile[] = [];
  const skills: PreviewSkill[] = [];
  const destinations: PreviewDestination[] = [];
  const seen = new Set<string>();
  const pushDest = (kind: string, label: string, path?: string): void => {
    if (!path) return;
    const key = `${kind}:${path}`;
    if (seen.has(key)) return;
    seen.add(key);
    destinations.push({ kind, label, path });
  };
  for (const action of result.plan.actions) {
    if (action.op === 'write') {
      const write = action as { to?: string; content?: string; from?: string; resource?: string };
      let text = typeof write.content === 'string' ? write.content : undefined;
      if (text === undefined && write.from) {
        try { text = readFileSync(join(packDir, write.from), 'utf8'); } catch { /* 读不到就不列 */ }
      }
      if (write.to && typeof text === 'string') {
        files.push({ path: write.to, text, patched: String(write.resource ?? '').startsWith('modify#') });
        pushDest('file', '文件', write.to);
      }
    }
    if (action.op === 'link.skill') {
      const a = action as { to?: string; resource?: string; from?: string };
      const meta = a.resource && a.from ? skillMeta(packDir, a.resource, a.from) : { name: a.resource ?? '', description: '' };
      if (a.to) skills.push({ id: a.resource ?? '', path: a.to, ...meta });
      pushDest('skill', '技能', a.to);
    }
    if (action.op === 'register.mcp') {
      const a = action as { path?: string; paths?: { path: string }[] };
      if (a.path) pushDest('mcp', 'MCP 配置', a.path);
      for (const p of a.paths ?? []) pushDest('mcp', 'MCP 配置', p.path);
    }
    if (action.op === 'instruction') {
      const a = action as { file?: string; to?: string };
      pushDest('instruction', '指令文件', a.file ?? a.to);
    }
    if (action.op === 'link.exec') {
      const a = action as { to?: string };
      pushDest('command', '命令入口', a.to);
    }
    if (action.op === 'state.dir') {
      const a = action as { to?: string };
      pushDest('state', '数据目录', a.to);
    }
  }
  return { content, files, skills, destinations, issues, planHash: result.plan.planHash, host };
}

function partIdAtLine(yaml: string, line: number): string | undefined {
  const lines = yaml.split(/\r?\n/);
  const starts: { id: string; start: number }[] = [];
  lines.forEach((text, i) => {
    const m = /^\s*-\s*id:\s*([A-Za-z0-9._-]+)/.exec(text);
    if (m) starts.push({ id: m[1]!, start: i + 1 });
  });
  for (let i = 0; i < starts.length; i++) {
    const end = i + 1 < starts.length ? starts[i + 1]!.start - 1 : lines.length;
    if (line >= starts[i]!.start && line <= end) return starts[i]!.id;
  }
  return undefined;
}

function scanReferences(
  parts: { id: string; kind: string; files: { path: string; text: string }[] }[],
  excluded: Set<string>,
): { part: string; refs: { target: string; kind: string; excluded: boolean }[] }[] {
  const out: { part: string; refs: { target: string; kind: string; excluded: boolean }[] }[] = [];
  for (const part of parts) {
    if (part.kind !== 'skill') continue;
    const text = part.files.map((file) => file.text).join('\n');
    const refs: { target: string; kind: string; excluded: boolean }[] = [];
    for (const other of parts) {
      if (other.id === part.id) continue;
      const escaped = other.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(^|[^A-Za-z0-9_-])${escaped}([^A-Za-z0-9_-]|$)`, 'i').test(text)) {
        refs.push({ target: other.id, kind: other.kind, excluded: excluded.has(other.id) });
      }
    }
    if (refs.length) out.push({ part: part.id, refs });
  }
  return out;
}

function state() {
  if (!existsSync(join(packDir, 'pack.yaml'))) {
    return {
      ok: false,
      code: 'pack-missing',
      issues: [{ code: 'pack-missing', severity: 'error', message: '包目录不在了：可能已被删除或移走' }],
    };
  }
  const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
  const intent = loaded.intent;
  const parts = (intent.parts ?? []).filter((part) => part && typeof part.from === 'string').map((part) => ({
    id: part.id ?? '', kind: part.kind, from: part.from,
    // 创建资源流程写下的短名作为显示名；其它资源仍显示 id，外观不变。
    ...(part.summary && part.from.startsWith('./notes/') ? { displayName: part.summary } : {}),
    ...(part.role ? { role: part.role } : {}),
    ...(part.summary ? { summary: part.summary } : {}),
    files: filesFor(part.from),
    description: part.from.startsWith('./') ? describeSource(resolve(packDir, part.from)) : '',
    mode: part.from.startsWith('./') ? modeOf(part.id, part.from.slice(2)) : 'overlay',
    ...(part.commands ? { commands: part.commands } : {}),
  }));
  let built: { version: string; at: string } | null = null;
  let dirty = false;
  const latestMtime = (() => {
    let max = 0;
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        if (entry === 'build' || entry === '.git' || entry === 'node_modules') continue;
        const abs = join(dir, entry);
        const st = statSync(abs);
        if (st.isDirectory()) walk(abs);
        else max = Math.max(max, st.mtimeMs);
      }
    };
    try { walk(packDir); } catch { /* 目录读不到就不比 */ }
    return max;
  })();
  const stamp = join(packDir, 'build', 'stamp.json');
  if (existsSync(stamp)) {
    try {
      const value = JSON.parse(readFileSync(stamp, 'utf8')) as { version?: string; at?: string; intentHash?: string };
      built = { version: String(value.version ?? ''), at: String(value.at ?? '') };
      const builtAt = Date.parse(String(value.at ?? ''));
      if (Number.isFinite(builtAt) && latestMtime > builtAt + 1000) dirty = true;
      if (value.intentHash) dirty = value.intentHash !== hashText(readFileSync(join(packDir, 'pack.yaml'), 'utf8'));
    } catch { built = null; }
  }
  const { nodes: rawNodes } = scanTree();
  // 磁盘上还在、但已经不在 pack.yaml 里的文件：取消它的部件身份，按普通文件打开。
  const partIds = new Set(parts.map((p) => p.id));
  const nodes = rawNodes.map((node) => node.partId && !partIds.has(node.partId)
    ? { ...node, partId: undefined, role: node.type === 'dir' ? 'dir' : 'plain', installs: false }
    : node);
  const yaml = readFileSync(join(packDir, 'pack.yaml'), 'utf8');
  const excluded = new Set((intent.adjust?.exclude ?? []).map((item) => item.part));
  const issues = loaded.issues.errors.map((issue) => ({ ...issue, partId: partIdAtLine(yaml, issue.line) }));
  return {
    ok: true,
    pack: {
      dir: packDir,
      name: intent.pack.name, title: intent.pack.title ?? intent.pack.name,
      about: intent.about ?? intent.pack.description ?? '', visibility: intent.pack.visibility ?? 'private', version: intent.pack.version,
      license: intent.pack.license ?? '', homepage: intent.pack.homepage ?? '', keywords: intent.pack.keywords ?? [],
    },
    parts, edits: intent.adjust?.patch ?? [], adjust: intent.adjust ?? {}, built, dirty, preview: preview(), nodes,
    books: bookPartEntries(packDir),
    references: scanReferences(parts, excluded),
    remotes: (intent.parts ?? []).filter((p) => typeof p.from === 'string' && !p.from.startsWith('./')).map((p) => ({ id: p.id, kind: p.kind, from: p.from })),
    issues,
  };
}

// ---------- 版本（git 是记录，registry 是不可变版本） ----------
function gitInfo(): { cwd: string; rel: string } | null {
  try {
    const top = execFileSync('git', ['-C', packDir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const rel = relative(top, packDir).split(sep).join('/') || '.';
    if (rel.startsWith('..')) return null;
    return { cwd: top, rel };
  } catch { return null; }
}
function gitLog(): { hash: string; short: string; date: string; subject: string; version: string }[] {
  const info = gitInfo();
  if (!info) return [];
  try {
    const out = execFileSync('git', ['-C', info.cwd, 'log', '--format=%H%x09%h%x09%ad%x09%s', '--date=short', '-n', '40', '--', info.rel], { encoding: 'utf8' });
    const packPath = info.rel === '.' ? 'pack.yaml' : `${info.rel}/pack.yaml`;
    return out.trim().split('\n').filter(Boolean).map((line) => {
      const [hash = '', short = '', date = '', ...rest] = line.split('\t');
      let version = '';
      try {
        const raw = execFileSync('git', ['-C', info.cwd, 'show', `${hash}:${packPath}`], { encoding: 'utf8' });
        version = /^\s*version:\s*"?([^"\n]+)"?/m.exec(raw)?.[1]?.trim() ?? '';
      } catch { version = ''; }
      return { hash, short, date, subject: rest.join('\t'), version };
    });
  } catch { return []; }
}
function registryVersions(registry = join(ROOT, 'tmp', 'workbench-registry')): string[] {
  try {
    const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
    const [owner = '', name = ''] = loaded.intent.pack.name.split('/');
    if (!owner || !name) return [];
    const dir = join(registry, 'packs', owner, name);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((v) => statSync(join(dir, v)).isDirectory()).sort().reverse();
  } catch { return []; }
}

/** 仓库页的只读视图：读 index.json 和仓库策略，不写盘、不解析归档。 */
function registryView(registryInput: string) {
  const path = resolve(registryInput || join(ROOT, 'tmp', 'workbench-registry'));
  const policyFile = join(path, '.packhub-registry.json');
  let visibility: 'public' | 'private' = 'public';
  let policyError = '';
  if (existsSync(policyFile)) {
    try {
      const policy = JSON.parse(readFileSync(policyFile, 'utf8')) as { apiVersion?: string; visibility?: string };
      if (policy.apiVersion !== 'packhub.dev/registry-policy/v0') policyError = '仓库策略版本不认识，按公开仓库显示';
      else if (policy.visibility === 'private') visibility = 'private';
      else if (policy.visibility !== 'public') policyError = '仓库策略的 visibility 不合法，按公开仓库显示';
    } catch { policyError = '仓库策略不是合法 JSON，按公开仓库显示'; }
  }
  const indexFile = join(path, 'index.json');
  let generatedAt: string | null = null;
  let entries: Record<string, unknown>[] = [];
  let error = '';
  if (!existsSync(indexFile)) {
    error = '这个仓库还没有 index.json；发布一个包之后就能在这里看到。';
  } else {
    try {
      const raw = JSON.parse(readFileSync(indexFile, 'utf8')) as { packs?: unknown; generatedAt?: unknown };
      entries = Array.isArray(raw.packs) ? raw.packs.filter((v): v is Record<string, unknown> => !!v && typeof v === 'object') : [];
      if (typeof raw.generatedAt === 'string') generatedAt = raw.generatedAt;
    } catch (err) {
      error = `index.json 读不出来：${(err as Error).message}`;
    }
  }
  return { ok: true, path, visibility, policyError, generatedAt, entries, error };
}

function versionFiles(commit: string): string[] {
  const info = gitInfo();
  if (!info) return [];
  try {
    const args = info.rel === '.'
      ? ['-C', info.cwd, 'ls-tree', '-r', '--name-only', commit]
      : ['-C', info.cwd, 'ls-tree', '-r', '--name-only', commit, '--', info.rel];
    const out = execFileSync('git', args, { encoding: 'utf8' }).trim();
    return out.split('\n').filter(Boolean).map((p) => (info.rel === '.' ? p : p.slice(info.rel.length + 1)));
  } catch { return []; }
}
function versionBlob(commit: string, path: string): Buffer {
  const info = gitInfo();
  if (!info) throw new Error('这个包不在 git 仓库里');
  const full = info.rel === '.' ? path : `${info.rel}/${path}`;
  return execFileSync('git', ['-C', info.cwd, 'show', `${commit}:${full}`]);
}

function snapshotWorkingTree(): string | null {
  const info = gitInfo();
  if (!info) return null;
  try {
    const isRoot = info.rel === '.';
    const pathArgs = isRoot ? [] : ['--', info.rel];
    execFileSync('git', ['-C', info.cwd, 'add', ...(isRoot ? ['-A'] : ['--', info.rel])]);
    const status = execFileSync('git', ['-C', info.cwd, 'status', '--porcelain', ...pathArgs], { encoding: 'utf8' }).trim();
    if (status) {
      execFileSync('git', [
        '-C', info.cwd, '-c', 'user.name=PackHub', '-c', 'user.email=packhub@local',
        'commit', '-m', `snapshot before restore ${new Date().toISOString()}`, ...pathArgs,
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    }
    return execFileSync('git', ['-C', info.cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch { return null; }
}

function mirrorToCommit(commit: string): void {
  const files = versionFiles(commit);
  if (!files.length) throw new Error('这一版没有文件');
  const keep = new Set(files.map((f) => resolve(packDir, f)));
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (entry === '.git' || entry === 'build' || entry === 'node_modules') continue;
      const abs = join(dir, entry);
      const st = statSync(abs);
      if (st.isDirectory()) {
        walk(abs);
        try { if (readdirSync(abs).length === 0) rmdirSync(abs); } catch { /* 目录可能刚被删 */ }
      } else if (!keep.has(abs)) {
        unlinkSync(abs);
      }
    }
  };
  walk(packDir);
  for (const file of files) {
    const abs = join(packDir, file);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, versionBlob(commit, file));
  }
}

function recordRelease(version: string): { commit?: string; tag?: string; error?: string } {
  try {
    let info = gitInfo();
    if (!info) {
      execFileSync('git', ['-C', packDir, 'init', '-q']);
      info = gitInfo();
      if (!info) return { error: '这个目录不是 git 仓库，发布记录没有落盘' };
    }
    const isRoot = info.rel === '.';
    const pathArgs = isRoot ? [] : ['--', info.rel];
    execFileSync('git', ['-C', info.cwd, 'add', ...(isRoot ? ['-A'] : ['--', info.rel])]);
    const status = execFileSync('git', ['-C', info.cwd, 'status', '--porcelain', ...pathArgs], { encoding: 'utf8' }).trim();
    if (status) {
      execFileSync('git', [
        '-C', info.cwd, '-c', 'user.name=PackHub', '-c', 'user.email=packhub@local',
        'commit', '-m', `release v${version}`, ...pathArgs,
      ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    }
    const commit = execFileSync('git', ['-C', info.cwd, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    try {
      execFileSync('git', ['-C', info.cwd, 'tag', '-a', `v${version}`, '-m', `release v${version}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch { /* tag 已存在就跳过 */ }
    return { commit, tag: `v${version}` };
  } catch (err) { return { error: (err as Error).message }; }
}

// ---------- 服务 ----------
const server = createServer(async (req, res) => {
  upstreamSweep();
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  try {
    if (url.pathname === '/api/library' && req.method === 'GET') { json(res, 200, { ok: true, items: scanLibrary() }); return; }
    if (url.pathname === '/api/note/create' && req.method === 'POST') {
      const input = await body(req);
      const name = String(input.name ?? input.title ?? '').trim();
      const content = String(input.content ?? '');
      const target = input.target === 'pack' ? 'pack' : 'library';
      if (!name && !content.trim()) return fail(res, 422, 'note-empty', '名字和内容至少写一个');
      const result = createNoteResource(name, content, target);
      if (!result.ok) return json(res, 422, { ok: false, issues: result.issues });
      json(res, 200, { ok: true, id: result.id, path: result.path, target: result.target, name: result.name, item: result.item ?? null });
      return;
    }
    if (url.pathname === '/api/note/rename' && req.method === 'POST') {
      const input = await body(req);
      const name = String(input.name ?? '').trim().slice(0, 120) || '未命名资料';
      const target = input.target === 'pack' ? 'pack' : 'library';
      const id = String(input.id ?? '');
      if (!id || !/^[a-z][a-z0-9-]*$/.test(id)) return fail(res, 400, 'note-id', '资源 id 不合法');
      if (target === 'library') {
        const item = scanLibrary().find((i) => i.kind === 'doc' && i.id === id);
        if (!item || !item.path.endsWith('.md')) return fail(res, 404, 'note-missing', '没有这条资源');
        const text = readFileSync(item.path, 'utf8');
        writeFileSync(item.path, renameNoteText(text, name), 'utf8');
        const meta = readLibraryMeta();
        const key = `doc:${id}`;
        meta[key] = { ...(meta[key] ?? {}), description: name, displayName: name };
        writeLibraryMeta(meta);
        json(res, 200, { ok: true, id, name, target });
        return;
      }
      const part = loadIntentFile(join(packDir, 'pack.yaml')).intent.parts?.find((p) => p.id === id);
      if (!part || !part.from.startsWith('./')) return fail(res, 404, 'note-missing', '没有这条资源');
      const abs = resolve(packDir, part.from.slice(2));
      if (!existsSync(abs) || extname(abs).toLowerCase() !== '.md') return fail(res, 404, 'note-missing', '没有这个文件');
      writeFileSync(abs, renameNoteText(readFileSync(abs, 'utf8'), name), 'utf8');
      const result = updateIntent(packDir, (intent) => {
        const p = intent.parts?.find((x) => x.id === id);
        if (p) p.summary = name;
      });
      if (!result.ok) return json(res, 422, { ok: false, issues: result.issues });
      json(res, 200, { ok: true, id, name, target });
      return;
    }
    if (url.pathname === '/api/library/add' && req.method === 'POST') {
      const input = await body(req);
      const raw = String(input.source ?? input.path ?? '').trim();
      let source = resolve(raw);
      let origin = raw;
      let cleanup = () => { /* 本地源不用清理 */ };
      if (raw.startsWith('npm:') || raw.startsWith('github:') || raw.startsWith('git+') || /^https?:\/\//.test(raw)) {
        try {
          const fetched = fetchRemoteSource(raw);
          source = fetched.dir;
          origin = raw;
          cleanup = fetched.cleanup;
        } catch (err) {
          return fail(res, 400, 'library-fetch', `取不到这个来源：${(err as Error).message}`);
        }
      } else if (!existsSync(source)) {
        return fail(res, 400, 'library-source', '这个路径不存在');
      }
      try {
        const inspected = inspectSource(LIBRARY, source);
        const proposal = inspected.proposal;
        if (!proposal) return fail(res, 400, 'library-add', inspected.issues[0]?.message || '认不出这个资源');
        let itemId = proposal.id;
        if (raw.startsWith('npm:')) {
          try {
            const pkg = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')) as { name?: string };
            if (pkg.name) itemId = slug(String(pkg.name).split('/').pop() ?? itemId);
          } catch { /* 没有 package.json 就用目录名 */ }
        }
        const ext = statSync(source).isDirectory() ? '' : extname(source);
        const rel = proposal.kind === 'skill' ? `skills/${itemId}`
          : proposal.kind === 'command' ? `commands/${itemId}`
            : proposal.kind === 'doc' ? `docs/${itemId}.md`
              : `config/${itemId}${ext}`;
        const dest = join(LIBRARY, rel);
        if (existsSync(dest)) return fail(res, 409, 'library-exists', '资源库里已经有同名资源');
        mkdirSync(dirname(dest), { recursive: true });
        cpSync(source, dest, { recursive: true });
        const meta = readLibraryMeta();
        meta[`${proposal.kind}:${itemId}`] = { source: origin, addedAt: new Date().toISOString() };
        writeLibraryMeta(meta);
        json(res, 200, { ok: true, item: { kind: proposal.kind, id: itemId, path: dest } });
        return;
      } finally {
        cleanup();
      }
    }
    if (url.pathname === '/api/library/remove' && req.method === 'POST') {
      const input = await body(req);
      const kind = String(input.kind ?? '');
      const id = String(input.id ?? '');
      const item = scanLibrary().find((i) => i.id === id && i.kind === kind);
      if (!item) return fail(res, 404, 'library-missing', '资源库里没有这个资源');
      if (!item.path.startsWith(LIBRARY + sep) && item.path !== LIBRARY) return fail(res, 400, 'library-outside', '不在资源库里');
      rmSync(item.path, { recursive: true, force: true });
      const meta = readLibraryMeta();
      delete meta[`${kind}:${id}`];
      writeLibraryMeta(meta);
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/api/library/item' && req.method === 'GET') {
      const kind = String(url.searchParams.get('kind') ?? '');
      const id = String(url.searchParams.get('id') ?? '');
      const item = scanLibrary().find((i) => i.id === id && i.kind === kind);
      if (!item) return fail(res, 404, 'library-missing', '资源库里没有这个资源');
      const files: string[] = [];
      const walk = (dir: string, prefix: string): void => {
        for (const entry of readdirSync(dir).sort()) {
          if (entry.startsWith('.')) continue;
          const abs = join(dir, entry);
          const rel = prefix ? `${prefix}/${entry}` : entry;
          if (statSync(abs).isDirectory()) walk(abs, rel);
          else files.push(rel);
        }
      };
      if (statSync(item.path).isDirectory()) walk(item.path, '');
      else files.push(item.name);
      json(res, 200, { ok: true, item: { kind: item.kind, id: item.id, path: item.path, source: item.source, addedAt: item.addedAt, usedBy: item.usedBy, description: item.description }, files });
      return;
    }
    if (url.pathname === '/api/library/file' && req.method === 'GET') {
      const kind = String(url.searchParams.get('kind') ?? '');
      const id = String(url.searchParams.get('id') ?? '');
      const rel = String(url.searchParams.get('path') ?? '');
      const item = scanLibrary().find((i) => i.id === id && i.kind === kind);
      if (!item) return fail(res, 404, 'library-missing', '资源库里没有这个资源');
      const abs = resolve(item.path, rel || '.');
      if (abs !== item.path && !abs.startsWith(item.path + sep)) return fail(res, 400, 'library-outside', '路径不在这个资源里');
      if (!existsSync(abs) || !statSync(abs).isFile()) return fail(res, 404, 'library-file', '没有这个文件');
      const buf = readFileSync(abs);
      if (buf.includes(0)) return fail(res, 415, 'binary', '二进制文件不能在这里看');
      json(res, 200, { ok: true, text: buf.toString('utf8').replace(/^\uFEFF/, '') });
      return;
    }
    if (url.pathname === '/api/library/file' && req.method === 'POST') {
      const input = await body(req);
      const kind = String(input.kind ?? '');
      const id = String(input.id ?? '');
      const rel = String(input.path ?? '');
      const item = scanLibrary().find((i) => i.id === id && i.kind === kind);
      if (!item) return fail(res, 404, 'library-missing', '资源库里没有这个资源');
      const abs = resolve(item.path, rel || '.');
      if (abs !== item.path && !abs.startsWith(item.path + sep)) return fail(res, 400, 'library-outside', '路径不在这个资源里');
      if (!existsSync(abs) || !statSync(abs).isFile()) return fail(res, 404, 'library-file', '没有这个文件');
      writeFileSync(abs, String(input.text ?? ''), 'utf8');
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/api/library/description' && req.method === 'POST') {
      const input = await body(req);
      const kind = String(input.kind ?? '');
      const id = String(input.id ?? '');
      const description = String(input.description ?? '').trim();
      const item = scanLibrary().find((i) => i.id === id && i.kind === kind);
      if (!item) return fail(res, 404, 'library-missing', '资源库里没有这个资源');
      const quoted = JSON.stringify(description);
      const writeFrontMatter = (file: string): boolean => {
        if (!existsSync(file)) return false;
        const raw = readFileSync(file, 'utf8');
        const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
        const body = bom ? raw.slice(1) : raw;
        const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(body);
        if (fm) {
          const inner = fm[1] ?? '';
          const next = /^description:.*$/m.test(inner)
            ? inner.replace(/^description:.*$/m, `description: ${quoted}`)
            : `${inner}\ndescription: ${quoted}`;
          writeFileSync(file, `${bom}---\n${next}\n---${body.slice(fm[0].length)}`, 'utf8');
          return true;
        }
        writeFileSync(file, `${bom}---\ndescription: ${quoted}\n---\n\n${body}`, 'utf8');
        return true;
      };
      if (kind === 'skill' && statSync(item.path).isDirectory()) {
        if (writeFrontMatter(join(item.path, 'SKILL.md'))) { json(res, 200, { ok: true }); return; }
      }
      if (kind === 'doc' && statSync(item.path).isFile()) {
        if (writeFrontMatter(item.path)) { json(res, 200, { ok: true }); return; }
      }
      if (kind === 'command' && statSync(item.path).isDirectory()) {
        const pkgFile = join(item.path, 'package.json');
        if (existsSync(pkgFile)) {
          try {
            const pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as Record<string, unknown>;
            pkg.description = description;
            writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
            json(res, 200, { ok: true });
            return;
          } catch { /* 不是合法 JSON 就落 meta */ }
        }
      }
      const meta = readLibraryMeta();
      meta[`${kind}:${id}`] = { ...(meta[`${kind}:${id}`] ?? {}), description };
      writeLibraryMeta(meta);
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/api/library/tags' && req.method === 'POST') {
      const input = await body(req);
      const kind = String(input.kind ?? '');
      const id = String(input.id ?? '');
      const item = scanLibrary().find((i) => i.id === id && i.kind === kind);
      if (!item) return fail(res, 404, 'library-missing', '资源库里没有这个资源');
      const tags = normalizeTags(input.tags);
      const meta = readLibraryMeta();
      meta[`${kind}:${id}`] = { ...(meta[`${kind}:${id}`] ?? {}), tags };
      writeLibraryMeta(meta);
      json(res, 200, { ok: true, tags });
      return;
    }
    if (url.pathname === '/api/library/tags/batch' && req.method === 'POST') {
      const input = await body(req);
      const items = Array.isArray(input.items) ? input.items : [];
      const add = normalizeTags(input.add);
      const remove = new Set(normalizeTags(input.remove));
      const meta = readLibraryMeta();
      let updated = 0;
      for (const raw of items) {
        if (!raw || typeof raw !== 'object') continue;
        const kind = String(raw.kind ?? '');
        const id = String(raw.id ?? '');
        const item = scanLibrary().find((i) => i.id === id && i.kind === kind);
        if (!item) continue;
        const key = `${kind}:${id}`;
        const current = normalizeTags(meta[key]?.tags);
        const next = [...new Set([...current.filter((tag) => !remove.has(tag)), ...add])];
        meta[key] = { ...(meta[key] ?? {}), tags: next };
        updated += 1;
      }
      writeLibraryMeta(meta);
      json(res, 200, { ok: true, updated });
      return;
    }
    if (url.pathname === '/api/library/import' && req.method === 'POST') {
      const input = await body(req);
      const item = scanLibrary().find((i) => i.id === String(input.id ?? '') && i.kind === String(input.kind ?? ''));
      if (!item) return fail(res, 404, 'library-missing', '资源库里没有这个资源');
      const target = input.dir ? resolve(String(input.dir)) : packDir;
      if (!existsSync(join(target, 'pack.yaml'))) return fail(res, 400, 'pack-missing', '目标目录里没有 pack.yaml');
      const result = ingest({ dir: target, from: item.path, apply: true });
      if (result.ok) packDir = target;
      json(res, result.ok ? 200 : 400, { ok: result.ok, applied: result.applied, issues: result.issues, pack: target });
      return;
    }
    if (url.pathname === '/api/versions' && req.method === 'GET') {
      const info = gitInfo();
      const registry = String(url.searchParams.get('registry') ?? '');
      json(res, 200, { ok: true, tracked: !!info, git: gitLog(), registry: registryVersions(registry ? resolve(registry) : undefined) });
      return;
    }
    if (url.pathname === '/api/registry' && req.method === 'GET') {
      json(res, 200, registryView(String(url.searchParams.get('registry') ?? '')));
      return;
    }
    if (url.pathname === '/api/registry/configured' && req.method === 'GET') {
      json(res, 200, { ok: true, configPath: configPath(), registries: listRegistries() });
      return;
    }
    if (url.pathname === '/api/registry/pick' && req.method === 'POST') {
      if (process.platform !== 'win32') return fail(res, 400, 'pick-unsupported', '本地目录选择只支持 Windows；可以直接填路径');
      try {
        const script = [
          "Add-Type -AssemblyName System.Windows.Forms",
          "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
          "$dialog.Description = '选择本地仓库目录'",
          "$dialog.ShowNewFolderButton = $true",
          "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.SelectedPath }",
        ].join('\n');
        const picked = execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { encoding: 'utf8', timeout: 120000 }).trim();
        if (!picked) return fail(res, 400, 'pick-canceled', '没有选择目录');
        json(res, 200, { ok: true, path: picked });
      } catch (err) {
        fail(res, 400, 'pick-failed', `选择目录失败：${(err as Error).message}；可以直接填路径`);
      }
      return;
    }
    if (url.pathname === '/api/registry/register' && req.method === 'POST') {
      const input = await body(req);
      const rawPath = String(input.path ?? '').trim();
      if (!rawPath) return fail(res, 400, 'usage', '先填仓库目录');
      const visibility = input.kind === 'private' ? 'private' : 'public';
      const root = resolve(rawPath);
      const fallbackName = `local-${basename(root).replace(/[^A-Za-z0-9._-]+/g, '-') || 'registry'}`;
      const name = String(input.name ?? '').trim() || fallbackName;
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return fail(res, 400, 'usage', '仓库名只能用字母、数字、点、横线和下划线，且以字母或数字开头');
      try {
        mkdirSync(root, { recursive: true });
        if (visibility === 'private' && !existsSync(join(root, '.packhub-registry.json'))) {
          writeFileSync(
            join(root, '.packhub-registry.json'),
            `${JSON.stringify({ apiVersion: 'packhub.dev/registry-policy/v0', visibility: 'private' }, null, 2)}\n`,
            'utf8',
          );
        }
        const indexUrl = join(root, 'index.json').replace(/\\/g, '/');
        upsertRegistry(
          { name, url: indexUrl, mode: 'local', root: root.replace(/\\/g, '/'), visibility },
          { setDefault: input.setDefault === true },
        );
        json(res, 200, { ok: true, name, root: root.replace(/\\/g, '/'), url: indexUrl, visibility, configPath: configPath() });
      } catch (err) {
        fail(res, 400, 'registry-register-failed', `登记仓库失败：${(err as Error).message}`);
      }
      return;
    }
    if (url.pathname === '/api/restore' && req.method === 'POST') {
      const input = await body(req);
      const commit = String(input.commit ?? '');
      if (!/^[0-9a-f]{7,40}$/i.test(commit)) return fail(res, 400, 'usage', 'commit 不合法');
      const info = gitInfo();
      if (!info) return fail(res, 400, 'no-git', '这个包不在 git 仓库里');
      const snapshot = snapshotWorkingTree();
      try {
        mirrorToCommit(commit);
      } catch (err) {
        return fail(res, 400, 'restore-failed', `切回失败：${(err as Error).message}`);
      }
      const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
      json(res, 200, { ok: true, version: loaded.intent.pack.version, snapshot });
      return;
    }
    if (url.pathname === '/api/version/tree' && req.method === 'GET') {
      const commit = String(url.searchParams.get('commit') ?? '');
      if (!/^[0-9a-f]{7,40}$/i.test(commit)) return fail(res, 400, 'usage', 'commit 不合法');
      json(res, 200, { ok: true, files: versionFiles(commit) });
      return;
    }
    if (url.pathname === '/api/version/file' && req.method === 'GET') {
      const commit = String(url.searchParams.get('commit') ?? '');
      const path = String(url.searchParams.get('path') ?? '');
      if (!/^[0-9a-f]{7,40}$/i.test(commit) || !path || path.includes('..')) return fail(res, 400, 'usage', '参数不合法');
      try {
        const buf = versionBlob(commit, path);
        if (buf.includes(0)) return fail(res, 415, 'binary', '二进制文件不能在这里看');
        json(res, 200, { ok: true, text: buf.toString('utf8').replace(/^\uFEFF/, '') });
      } catch (err) {
        return fail(res, 404, 'version-file', `读不到：${(err as Error).message}`);
      }
      return;
    }
    if (url.pathname === '/api/version/fork' && req.method === 'POST') {
      const input = await body(req);
      const commit = String(input.commit ?? '');
      if (!/^[0-9a-f]{7,40}$/i.test(commit)) return fail(res, 400, 'usage', 'commit 不合法');
      const files = versionFiles(commit);
      if (!files.length) return fail(res, 400, 'version-files', '这一版没有可复制的文件');
      const base = `${packDir}-from-${commit.slice(0, 7)}`;
      let dest = base;
      for (let i = 2; existsSync(dest); i += 1) dest = `${base}-${i}`;
      try {
        for (const file of files) {
          const abs = join(dest, file);
          mkdirSync(dirname(abs), { recursive: true });
          writeFileSync(abs, versionBlob(commit, file));
        }
        const loaded = loadIntentFile(join(dest, 'pack.yaml'));
        const current = loaded.intent.pack.version;
        const next = current.replace(/(\d+)$/, (m) => String(Number(m) + 1));
        const bumped = updateIntent(dest, (intent) => { intent.pack.version = next; });
        if (!bumped.ok) return fail(res, 422, 'fork-version', bumped.issues[0]?.message ?? '版本号改写失败');
        json(res, 200, { ok: true, dir: dest, version: next });
      } catch (err) {
        return fail(res, 500, 'fork-failed', `复制失败：${(err as Error).message}`);
      }
      return;
    }
    if (url.pathname === '/api/packs' && req.method === 'GET') {
      const recents = readRecents();
      const currentExists = existsSync(join(packDir, 'pack.yaml'));
      const packs = [...(currentExists ? [packDir] : []), ...recents.filter((d) => d !== packDir)].map(packInfo);
      json(res, 200, { ok: true, current: currentExists ? packDir : '', packs });
      return;
    }
    if (url.pathname === '/api/packs/forget' && req.method === 'POST') {
      // 只把「最近」里的一条摘掉，不碰磁盘：目录已经不在时用它清列表。
      const input = await body(req);
      const dir = resolve(String(input.dir ?? ''));
      writeRecents(readRecents().filter((item) => item !== dir));
      json(res, 200, { ok: true, dir });
      return;
    }
    if (url.pathname === '/api/packs/inspect' && req.method === 'GET') {
      const dir = resolve(String(url.searchParams.get('dir') ?? ''));
      if (!deletablePack(dir)) return fail(res, 403, 'pack-outside', '只能操作工作台里打开过的包');
      if (!existsSync(join(dir, 'pack.yaml'))) return fail(res, 404, 'pack-missing', '这个目录里没有 pack.yaml');
      const info = packInfo(dir);
      const loaded = loadIntentFile(join(dir, 'pack.yaml'));
      const stats = dirStats(dir);
      json(res, 200, {
        ok: true,
        pack: {
          dir,
          name: info.name,
          title: info.title,
          version: info.version,
          resources: (loaded.intent.parts ?? []).length,
          files: stats.files,
          bytes: stats.bytes,
          built: existsSync(join(dir, 'build', 'stamp.json')),
        },
      });
      return;
    }
    if (url.pathname === '/api/packs/delete' && req.method === 'POST') {
      const input = await body(req);
      const dir = resolve(String(input.dir ?? ''));
      if (!deletablePack(dir)) return fail(res, 403, 'pack-outside', '只能删除工作台里打开过的包');
      if (!existsSync(join(dir, 'pack.yaml'))) return fail(res, 404, 'pack-missing', '这个目录里没有 pack.yaml');
      // 目录级删除的边界：盘符根、用户主目录、仓库根都不删（这三个删了不是「删一个包」）
      if (dirname(dir) === dir || dir === resolve(homedir()) || dir === ROOT) {
        return fail(res, 400, 'delete-refused', '不能删除这个目录');
      }
      const info = packInfo(dir);
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch (err) {
        return fail(res, 500, 'delete-failed', `删不掉：${(err as Error).message}`);
      }
      writeRecents(readRecents().filter((item) => item !== dir));
      json(res, 200, { ok: true, dir, name: info.name, title: info.title });
      return;
    }
    if (url.pathname === '/api/packs/open' && req.method === 'POST') {
      const input = await body(req);
      const dir = resolve(String(input.dir ?? ''));
      if (!existsSync(join(dir, 'pack.yaml'))) return fail(res, 400, 'pack-missing', '这个目录里没有 pack.yaml');
      packDir = dir;
      rememberPack(dir);
      backfillPackIntoLibrary(dir);
      json(res, 200, { ok: true, current: packDir });
      return;
    }
    if (url.pathname === '/api/packs/create' && req.method === 'POST') {
      const input = await body(req);
      let name = String(input.name ?? '').trim();
      let dir = String(input.dir ?? '').trim() ? resolve(String(input.dir)) : '';
      let untitled = 0;
      if (!name) {
        // 一键新建：名字与位置都自动，落在当前包的旁边（沿用它的 owner）
        const owner = (packInfo(packDir).name ?? '').split('/')[0] || 'local';
        const parent = dirname(packDir);
        for (let n = 1; n < 1000; n += 1) {
          const candidate = join(parent, `untitled-${n}`);
          if (existsSync(candidate)) continue;
          name = `${owner}/untitled-${n}`;
          dir = candidate;
          untitled = n;
          break;
        }
        if (!untitled) return fail(res, 409, 'untitled-full', '旁边已经有太多未命名包，先整理一下');
      }
      if (!name.includes('/')) return fail(res, 400, 'usage', '包名要写成 owner/name');
      if (!dir) dir = resolve(join(ROOT, 'tmp', name.split('/').pop() ?? 'pack'));
      const created = newPack({ name, dir });
      if (!created.ok) return json(res, 422, { ok: false, issues: created.issues });
      const title = String(input.title ?? '').trim() || (untitled ? `未命名整合包 ${untitled}` : '');
      const about = String(input.about ?? '').trim();
      if (title || about) {
        updateIntent(dir, (intent) => {
          if (title) intent.pack.title = title;
          if (about) intent.about = about;
        });
      }
      packDir = dir;
      rememberPack(dir);
      json(res, 200, { ok: true, current: packDir, name, dir });
      return;
    }
    if (url.pathname === '/api/packs/import/preview' && req.method === 'POST') {
      const input = await body(req);
      json(res, 200, previewPackImport(String(input.path ?? ''), IMPORTS_ROOT));
      return;
    }
    // 拖拽暂存：把拖进来的文件夹文件列表 / 单个归档落到临时目录，只给预览，不写包区。
    if (url.pathname === '/api/packs/import/stage' && req.method === 'POST') {
      const input = await body(req);
      try {
        const staged = await stageDroppedPack({
          name: String(input.name ?? ''),
          data: String(input.data ?? ''),
          files: Array.isArray(input.files) ? input.files as { path: string; data: string }[] : undefined,
        }, IMPORTS_ROOT);
        const token = `pst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        PACK_STAGE_SESSIONS.set(token, { dir: staged.dir, root: staged.root, at: Date.now() });
        json(res, 200, { ok: staged.preview.ok, token, preview: staged.preview });
      } catch (err) {
        fail(res, 422, 'pack-stage-failed', (err as Error).message);
      }
      return;
    }
    // 暂存提交：凭 token 把暂存包复制进工作台包区并打开；成功后清理临时目录。
    if (url.pathname === '/api/packs/import/commit' && req.method === 'POST') {
      const input = await body(req);
      const token = String(input.token ?? '');
      const session = packStageGet(token);
      if (!session) return fail(res, 410, 'stage-expired', '暂存已过期，请重新拖入');
      try {
        const imported = await commitStagedPack(session.root, IMPORTS_ROOT);
        if (!imported.ok) return json(res, 422, { ...imported, ok: false });
        packDir = imported.dir;
        rememberPack(imported.dir);
        backfillPackIntoLibrary(imported.dir);
        json(res, 200, { ...imported, ok: true, current: imported.dir });
      } catch (err) {
        fail(res, 400, 'pack-commit-failed', `导入失败：${(err as Error).message}`);
      } finally {
        rmSync(session.dir, { recursive: true, force: true });
        PACK_STAGE_SESSIONS.delete(token);
      }
      return;
    }
    if (url.pathname === '/api/packs/import/stage-cancel' && req.method === 'POST') {
      const input = await body(req);
      const token = String(input.token ?? '');
      const session = PACK_STAGE_SESSIONS.get(token);
      if (session) { rmSync(session.dir, { recursive: true, force: true }); PACK_STAGE_SESSIONS.delete(token); }
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/api/packs/import' && req.method === 'POST') {
      const input = await body(req);
      const source = String(input.path ?? '').trim();
      if (!source) return fail(res, 400, 'usage', '先填来源目录或 .phub 文件');
      try {
        const imported = await importPackInto(source, IMPORTS_ROOT);
        if (!imported.ok) return json(res, 422, { ...imported, ok: false });
        // 导入产物登记进最近并直接打开：用户看到的是新副本，不是外部来源。
        packDir = imported.dir;
        rememberPack(imported.dir);
        backfillPackIntoLibrary(imported.dir);
        json(res, 200, { ...imported, ok: true, current: imported.dir });
      } catch (err) {
        fail(res, 400, 'pack-import-failed', `导入失败：${(err as Error).message}`);
      }
      return;
    }
    // 拖进来就导入：接 base64 归档（.zip/.rar/.phub），解压定位包根后整包复制进包区，
    // 成功后直接打开。这个端点刻意不做预览/勾选——拖拽场景用户要的是"别让我选"。
    if (url.pathname === '/api/packs/import-drop' && req.method === 'POST') {
      const input = await body(req);
      const name = String(input.name ?? '');
      const raw = String(input.data ?? '');
      if (!raw) return fail(res, 400, 'usage', '没有收到文件内容');
      if (!/\.(zip|rar|phub)$/i.test(name)) return fail(res, 400, 'usage', '只支持 .zip / .rar / .phub 整包');
      let data: Uint8Array;
      try {
        const buf = Buffer.from(raw, 'base64');
        data = new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      } catch { return fail(res, 400, 'usage', '文件内容不是有效的 base64'); }
      try {
        const imported = await importArchiveInto(data, name, IMPORTS_ROOT);
        if (!imported.ok) return json(res, 422, { ...imported, ok: false });
        packDir = imported.dir;
        rememberPack(imported.dir);
        backfillPackIntoLibrary(imported.dir);
        json(res, 200, { ...imported, ok: true, current: imported.dir });
      } catch (err) {
        fail(res, 400, 'pack-drop-failed', `导入失败：${(err as Error).message}`);
      }
      return;
    }
    if (url.pathname === '/api/packs/pick' && req.method === 'POST') {
      if (process.platform !== 'win32') return fail(res, 400, 'pick-unsupported', '本地选择只支持 Windows；可以直接填路径');
      try {
        const input = await body(req).catch(() => ({}) as Record<string, unknown>);
        const wantFile = input.kind === 'file';
        const resultProp = wantFile ? '$dialog.FileName' : '$dialog.SelectedPath';
        const script = [
          'Add-Type -AssemblyName System.Windows.Forms',
          wantFile
            ? "$dialog = New-Object System.Windows.Forms.OpenFileDialog; $dialog.Filter = 'Pack 归档 (*.phub)|*.phub'"
            : '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog; $dialog.ShowNewFolderButton = $true',
          `if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output ${resultProp} }`,
        ].join('\n');
        const picked = execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { encoding: 'utf8', timeout: 120000 }).trim();
        if (!picked) return fail(res, 400, 'pick-canceled', '没有选择');
        json(res, 200, { ok: true, path: picked });
      } catch (err) {
        fail(res, 400, 'pick-failed', `选择失败：${(err as Error).message}；可以直接填路径`);
      }
      return;
    }
    if (url.pathname === '/api/author-notes' && req.method === 'GET') {
      const file = join(packDir, AUTHOR_NOTES);
      json(res, 200, { ok: true, text: existsSync(file) ? readFileSync(file, 'utf8') : '' });
      return;
    }
    if (url.pathname === '/api/author-notes' && req.method === 'POST') {
      const input = await body(req);
      const text = String(input.text ?? '');
      writeFileSync(join(packDir, AUTHOR_NOTES), text.endsWith('\n') ? text : `${text}\n`, 'utf8');
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/api/book/init' && req.method === 'POST') {
      const result = createBookPart(packDir);
      if (!result.ok) return json(res, result.status ?? 400, { ok: false, issues: result.issues ?? [] });
      if (result.created && result.path) rememberCreated(result.path);
      json(res, 200, result);
      return;
    }
    if (url.pathname === '/api/book/save' && req.method === 'POST') {
      const input = await body(req);
      const result = saveBookPart(packDir, String(input.id ?? ''), input.book);
      if (!result.ok) return json(res, result.status ?? 400, { ok: false, issues: result.issues ?? [] });
      if (result.created && result.path) rememberCreated(result.path);
      json(res, 200, result);
      return;
    }
    if (url.pathname === '/api/state' && req.method === 'GET') { json(res, 200, state()); return; }
    if (url.pathname === '/api/preview' && req.method === 'GET') {
      const host = url.searchParams.get('host') || 'dsh';
      if (!PREVIEW_HOSTS.includes(host)) { fail(res, 400, 'preview-host', `未知宿主：${host}`); return; }
      json(res, 200, { ok: true, ...preview(host) });
      return;
    }
    if (url.pathname === '/api/tree' && req.method === 'GET') {
      const { nodes, parts } = scanTree();
      const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
      const remotes = (loaded.intent.parts ?? []).filter((p) => !p.from.startsWith('./')).map((p) => ({ id: p.id, kind: p.kind, from: p.from }));
      json(res, 200, { ok: true, nodes, derived: parts.length, remotes });
      return;
    }
    if (url.pathname === '/api/file' && req.method === 'GET') {
      const rel = url.searchParams.get('path') ?? '';
      if (rel === 'pack.yaml') { json(res, 200, { ok: true, path: rel, text: readFileSync(join(packDir, 'pack.yaml'), 'utf8') }); return; }
      const abs = safeRel(rel);
      if (!abs) return fail(res, 400, 'fs-outside', `路径在包外：${rel}`);
      if (!existsSync(abs) || !statSync(abs).isFile()) return fail(res, 404, 'fs-missing', `没有这个文件：${rel}`);
      if (!TEXT_EXT.has(extname(abs).toLowerCase())) return fail(res, 400, 'fs-binary', `不是文本文件：${rel}`);
      json(res, 200, { ok: true, path: rel, text: readText(abs) });
      return;
    }
    if (url.pathname === '/api/fs/write' && req.method === 'POST') {
      const input = await body(req);
      const rel = String(input.path ?? '');
      if (isPackYaml(rel)) return fail(res, 400, 'fs-protected', 'pack.yaml 只能走 /api/intent/write');
      const abs = safeRel(rel);
      if (!abs) return fail(res, 400, 'fs-outside', `路径在包外：${rel}`);
      const rawText = String(input.text ?? '').replace(/^\\uFEFF/, '');
      const writeText = rawText === '' && extname(abs).toLowerCase() === '.json' ? '{}' : rawText;
      const formatError = validateFormat(abs, writeText);
      if (formatError) return fail(res, 422, 'invalid-format', formatError);
      const existed = existsSync(abs);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, writeText, 'utf8');
      const prov = readProv();
      if (!existed && !prov.created.includes(rel)) { prov.created.push(rel); saveProv(prov); }
      const { parts } = scanTree();
      const derived = parts.filter((p) => p.from === `./${rel}` || p.from === `./${rel.split('/').slice(0, -1).join('/')}`);
      const sync = syncDerived(derived);
      if (!sync.ok && sync.code === 'conflict') return fail(res, 409, 'part-conflict', sync.message);
      if (!sync.ok) return json(res, 422, { ok: false, issues: sync.issues });
      const node = scanTree().nodes.find((n) => n.path === rel);
      const role = derived.length > 0 ? derived[0]!.kind : (node ? node.role : 'plain');
      json(res, 200, { ok: true, role, partId: node?.partId ?? null, mode: modeOf(node?.partId, rel), added: sync.ok ? sync.added : [] });
      return;
    }
    if (url.pathname === '/api/fs/mkdir' && req.method === 'POST') {
      const input = await body(req);
      const rel = String(input.path ?? '');
      if (isPackYaml(rel)) return fail(res, 400, 'fs-protected', '不能建这个路径');
      const abs = safeRel(rel);
      if (!abs) return fail(res, 400, 'fs-outside', `路径在包外：${rel}`);
      if (existsSync(abs) && !statSync(abs).isDirectory()) return fail(res, 409, 'fs-exists', `已有同名文件：${rel}`);
      mkdirSync(abs, { recursive: true });
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/api/intent/write' && req.method === 'POST') {
      const input = await body(req);
      const next = String(input.text ?? '');
      const tmp = join(packDir, `pack.yaml.tmp-${process.pid}`);
      writeFileSync(tmp, next, 'utf8');
      try {
        const loaded = loadIntentFile(tmp);
        if (!loaded.issues.ok) return json(res, 422, { ok: false, issues: loaded.issues.errors });
        const compiled = compileIntent(loaded.intent, { dir: packDir, mode: 'check', line: loaded.line });
        if (!compiled.issues.ok) return json(res, 422, { ok: false, issues: compiled.issues.errors });
        writeFileSync(join(packDir, 'pack.yaml'), next, 'utf8');
        json(res, 200, { ok: true });
      } finally {
        try { unlinkSync(tmp); } catch { /* 已清 */ }
      }
      return;
    }
    if (url.pathname === '/api/part' && req.method === 'POST') {
      const input = await body(req);
      const id = String(input.id ?? '');
      const role = input.role === undefined ? undefined : String(input.role);
      const exists = loadIntentFile(join(packDir, 'pack.yaml')).intent.parts?.some((p) => p.id === id);
      if (!exists) return fail(res, 404, 'part-missing', '没有这个资源');
      const result = updateIntent(packDir, (intent) => {
        const part = intent.parts?.find((p) => p.id === id);
        if (!part) return;
        if (role !== undefined) part.role = role as 'knowledge' | 'prompt';
      });
      if (!result.ok) return json(res, 422, { ok: false, issues: result.issues });
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/api/meta' && req.method === 'POST') {
      const input = await body(req);
      const title = input.title === undefined ? undefined : String(input.title);
      const about = input.about === undefined ? undefined : String(input.about);
      const name = input.name === undefined ? undefined : String(input.name);
      const version = input.version === undefined ? undefined : String(input.version);
      const visibility = input.visibility === undefined ? undefined : String(input.visibility);
      const license = input.license === undefined ? undefined : String(input.license);
      const homepage = input.homepage === undefined ? undefined : String(input.homepage);
      const keywords = Array.isArray(input.keywords) ? input.keywords.map(String) : undefined;
      const result = updateIntent(packDir, (intent) => {
        if (title !== undefined) intent.pack.title = title;
        if (about !== undefined) intent.about = about;
        if (name !== undefined) intent.pack.name = name;
        if (version !== undefined) intent.pack.version = version;
        if (visibility !== undefined) intent.pack.visibility = visibility as 'public' | 'unlisted' | 'internal' | 'private';
        if (license !== undefined) { if (license === '') delete intent.pack.license; else intent.pack.license = license; }
        if (homepage !== undefined) { if (homepage === '') delete intent.pack.homepage; else intent.pack.homepage = homepage; }
        if (keywords !== undefined) { const list = keywords.filter((k) => k.trim() !== ''); if (list.length) intent.pack.keywords = list; else delete intent.pack.keywords; }
      });
      if (!result.ok) return json(res, 422, { ok: false, issues: result.issues });
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/api/remotes/add' && req.method === 'POST') {
      const input = await body(req);
      const kind = String(input.kind ?? '');
      const from = String(input.from ?? '');
      const kinds = ['skill', 'mcp', 'doc', 'command', 'config'];
      const scheme = /^(npm:|https?:\/\/|github:)/.exec(from)?.[1] ?? '';
      const okKind = kinds.includes(kind);
      const okSource = kind === 'mcp' ? (scheme === 'npm:' || scheme === 'https://') : kind === 'skill' ? (scheme === 'npm:' || scheme === 'https://' || scheme === 'github:') : (scheme === 'npm:' || scheme === 'https://');
      if (!okKind || !okSource) return fail(res, 400, 'remote-invalid', `不支持的 kind 或来源：${kind} ${from}`);
      const id = remoteId(from);
      const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
      if ((loaded.intent.parts ?? []).some((p) => p.id === id || p.from === from)) return fail(res, 409, 'remote-conflict', `已存在：${id}`);
      const result = updateIntent(packDir, (intent) => {
        intent.parts = intent.parts ?? [];
        intent.parts.push({ id, kind: kind as never, from });
      });
      if (!result.ok) return json(res, 422, { ok: false, issues: result.issues });
      json(res, 200, { ok: true, id });
      return;
    }
    if (url.pathname === '/api/remotes/delete' && req.method === 'POST') {
      const input = await body(req);
      const result = removePart({ dir: packDir, id: String(input.id ?? '') });
      json(res, result.ok ? 200 : 400, { ok: result.ok, issues: result.issues });
      return;
    }
    if (url.pathname === '/api/provenance' && req.method === 'POST') {
      const input = await body(req);
      const part = String(input.part ?? '');
      const mode = String(input.mode ?? '');
      if (!part || (mode !== 'direct' && mode !== 'overlay')) return fail(res, 400, 'usage', 'part 与 mode 必填');
      const prov = readProv();
      prov.mode[part] = mode;
      saveProv(prov);
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/api/archive/preview' && req.method === 'POST') {
      const input = await body(req);
      const name = String(input.name ?? '');
      const raw = String(input.data ?? '');
      if (!raw) return fail(res, 400, 'usage', '没有收到压缩包内容');
      let data: Uint8Array;
      try {
        const buf = Buffer.from(raw, 'base64');
        data = new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      } catch { return fail(res, 400, 'usage', '压缩包内容不是有效的 base64'); }
      let unpacked;
      try {
        unpacked = await unpackArchive(data, name);
      } catch (err) {
        return fail(res, 422, 'archive-unpack', (err as Error).message);
      }
      const candidates = scanSources(packDir, unpacked.dir).map((p, index) => ({
        index,
        kind: p.kind,
        id: p.id,
        from: p.from,
        title: p.title,
        description: p.description,
        notes: p.notes,
        issues: p.issues,
        conflict: existsSync(resolve(packDir, p.from.replace(/^\.\//, ''))),
      }));
      if (!candidates.length) {
        removeUnpacked(unpacked.dir);
        return fail(res, 422, 'archive-empty', '压缩包里没有识别得出的资源');
      }
      const token = `arc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      ARCHIVE_SESSIONS.set(token, { dir: unpacked.dir, files: unpacked.files, at: Date.now(), name });
      json(res, 200, { ok: true, token, name, candidates, notes: unpacked.notes, fileCount: unpacked.files.length });
      return;
    }
    if (url.pathname === '/api/archive/import' && req.method === 'POST') {
      const input = await body(req);
      const token = String(input.token ?? '');
      const session = archiveGet(token);
      if (!session) return fail(res, 410, 'archive-expired', '预览已过期，请重新拖入压缩包');
      const wanted = Array.isArray(input.picks) ? input.picks.map(Number) : [];
      if (!wanted.length) { json(res, 200, { ok: true, applied: [] }); return; }
      const proposals = scanSources(packDir, session.dir);
      const picked = proposals.filter((_, i) => wanted.includes(i));
      const applied: string[] = [];
      const issues: AuthorIssue[] = [];
      const library: LibraryItem[] = [];
      try {
        for (const proposal of picked) {
          // skills add 的 session.origin 是可锁定的 GitHub 来源，原样透传让它写进 part.origin；
          // 普通压缩包没有 origin，保留「压缩包：…」备注（不匹配 lockableOrigin，不会当来源）。
          const origin = lockableOrigin(session.origin ?? '') ? session.origin! : `压缩包：${session.name}`;
          const result = importIntoPackViaLibrary(proposal.source ?? proposal.from, origin);
          if (result.ok) {
            applied.push(...result.applied);
            if (result.library) library.push(result.library);
          } else issues.push(...result.issues);
        }
      } finally {
        removeUnpacked(session.dir);
        ARCHIVE_SESSIONS.delete(token);
      }
      if (issues.length) { json(res, 400, { ok: false, applied, issues }); return; }
      const prov = readProv();
      for (const id of applied) {
        const part = (loadIntentFile(join(packDir, 'pack.yaml')).intent.parts ?? []).find((p) => p.id === id);
        if (part && part.from.startsWith('./') && !prov.imported.includes(part.from.slice(2))) prov.imported.push(part.from.slice(2));
      }
      saveProv(prov);
      json(res, 200, { ok: true, applied, library });
      return;
    }
    if (url.pathname === '/api/archive/cancel' && req.method === 'POST') {
      const input = await body(req);
      const token = String(input.token ?? '');
      const session = ARCHIVE_SESSIONS.get(token);
      if (session) { removeUnpacked(session.dir); ARCHIVE_SESSIONS.delete(token); }
      json(res, 200, { ok: true });
      return;
    }
    if (url.pathname === '/api/skills-add/preview' && req.method === 'POST') {
      const input = await body(req);
      const source = String(input.source ?? '').trim();
      if (!isSkillsAddCommand(source)) return fail(res, 422, 'skills-add-source', '不是 skills add 命令');
      let staged;
      try {
        staged = await stageSkillsAdd(source);
      } catch (err) {
        return fail(res, 422, 'skills-add-fetch', (err as Error).message);
      }
      const candidates = scanSources(packDir, staged.dir).map((p, index) => ({
        index,
        kind: p.kind,
        id: p.id,
        from: p.from,
        title: p.title,
        description: p.description,
        notes: p.notes,
        issues: p.issues,
        conflict: existsSync(resolve(packDir, p.from.replace(/^\.\//, ''))),
      }));
      if (!candidates.length) {
        removeUnpacked(staged.dir);
        return fail(res, 422, 'skills-add-empty', '这条命令指向的内容里没有识别得出资源');
      }
      const token = `arc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      ARCHIVE_SESSIONS.set(token, { dir: staged.dir, files: staged.files, at: Date.now(), name: staged.name, origin: staged.name });
      json(res, 200, {
        ok: true,
        token,
        name: staged.name,
        candidates,
        notes: staged.notes,
        fileCount: staged.files.length,
      });
      return;
    }
    if (url.pathname === '/api/inspect' && req.method === 'POST') {
      const input = await body(req);
      const paths = Array.isArray(input.paths) ? input.paths.map(String) : [];
      const results = await Promise.all(paths.map(async (path) => {
        if (path.startsWith('npm:')) {
          const inspected = await inspectNpmCli(path);
          const proposal = inspected.proposal;
          return {
            path,
            kind: proposal?.kind,
            id: proposal?.id,
            from: proposal?.from,
            commands: proposal?.commands,
            notes: proposal?.notes ?? [],
            issues: inspected.issues,
            conflict: proposal ? (loadIntentFile(join(packDir, 'pack.yaml')).intent.parts ?? []).some((p) => p.id === proposal.id || p.from === proposal.from) : false,
          };
        }
        const inspected = inspectSource(packDir, path);
        const proposal = inspected.proposal;
        const conflict = proposal ? existsSync(resolve(packDir, proposal.from.slice(2))) : false;
        return { path, kind: proposal?.kind, id: proposal?.id, from: proposal?.from, notes: proposal?.notes ?? [], issues: inspected.issues, conflict };
      }));
      json(res, 200, { ok: true, results });
      return;
    }
    if (url.pathname === '/api/import' && req.method === 'POST') {
      const input = await body(req);
      const paths = Array.isArray(input.paths) ? input.paths.map(String) : [];
      const prov = readProv();
      const library: LibraryItem[] = [];
      const results = await Promise.all(paths.map(async (path) => {
        if (path.startsWith('npm:')) {
          const inspected = await inspectNpmCli(path);
          const proposal = inspected.proposal;
          if (!proposal) return { path, ok: false, applied: [] as string[], issues: inspected.issues };
          const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
          if ((loaded.intent.parts ?? []).some((p) => p.id === proposal.id || p.from === proposal.from)) {
            return {
              path,
              ok: false,
              applied: [] as string[],
              issues: [{ code: 'remote-conflict', message: `已存在：${proposal.id}`, severity: 'error' as const }],
            };
          }
          const result = updateIntent(packDir, (intent) => {
            intent.parts = intent.parts ?? [];
            intent.parts.push({
              id: proposal.id,
              kind: 'command' as never,
              from: proposal.from,
              commands: proposal.commands,
              summary: proposal.summary,
            });
          });
          return {
            path,
            ok: result.ok,
            applied: result.ok ? [proposal.id] : [],
            issues: [...inspected.issues, ...(result.issues ?? [])],
          };
        }
        const result = importIntoPackViaLibrary(path, path);
        if (result.ok) {
          for (const id of result.applied) {
            const part = (loadIntentFile(join(packDir, 'pack.yaml')).intent.parts ?? []).find((p) => p.id === id);
            if (part && part.from.startsWith('./') && !prov.imported.includes(part.from.slice(2))) prov.imported.push(part.from.slice(2));
          }
          if (result.library) library.push(result.library);
        }
        return { path, ok: result.ok, applied: result.applied, issues: result.issues, library: result.library ? { kind: result.library.kind, id: result.library.id } : undefined };
      }));
      saveProv(prov);
      const ok = results.every((r) => r.ok);
      json(res, ok ? 200 : 400, { ok, results, library });
      return;
    }
    if (url.pathname === '/api/edit' && req.method === 'POST') {
      const input = await body(req);
      if (typeof input.with === 'string') input.with = input.with.replace(/^\\uFEFF/, '');
      if (typeof input.with === 'string') {
        const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
        const part = (loaded.intent.parts ?? []).find((p) => p.id === input.part);
        if (part && part.from.startsWith('./')) {
          const base = resolve(packDir, part.from);
          const target = existsSync(base) && statSync(base).isDirectory() ? join(base, String(input.file ?? '')) : base;
          const formatError = validateFormat(target, input.with);
          if (formatError) return fail(res, 422, 'invalid-format', formatError);
        }
      }
      const result = editPart({
        dir: packDir, part: String(input.part ?? ''),
        ...(input.file ? { file: String(input.file) } : {}),
        ...(input.at ? { at: String(input.at) } : {}),
        ...(input.nth ? { nth: Number(input.nth) } : {}),
        ...(input.where ? { where: String(input.where) as 'replace' | 'before' | 'after' } : {}),
        with: input.with as string | null,
      });
      if (!result.ok) { json(res, 400, { ok: false, issues: result.issues }); return; }
      const check = planIntent({ dir: packDir });
      const anchorIssues = check.issues.filter((i) => i.code.startsWith('modify-anchor'));
      if (anchorIssues.length > 0) {
        const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
        const edits = loaded.intent.adjust?.patch ?? [];
        let index = -1;
        for (let i = edits.length - 1; i >= 0; i -= 1) {
          const edit = edits[i]!;
          if (edit.part === input.part && (input.file ? edit.file === input.file : !edit.file) && edit.with === input.with) { index = i; break; }
        }
        if (index >= 0) removeEdit({ dir: packDir, index: index + 1 });
        json(res, 422, { ok: false, issues: anchorIssues });
        return;
      }
      json(res, 200, { ok: true, issues: [] });
      return;
    }
    if (url.pathname === '/api/undo' && req.method === 'POST') {
      const input = await body(req);
      const part = String(input.part ?? '');
      const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
      const indexes = (loaded.intent.adjust?.patch ?? []).map((e, i) => (e.part === part ? i + 1 : 0)).filter(Boolean).sort((a, b) => b - a);
      for (const index of indexes) removeEdit({ dir: packDir, index });
      json(res, 200, { ok: true, removed: indexes.length });
      return;
    }
    if (url.pathname === '/api/part/remove' && req.method === 'POST') {
      const input = await body(req);
      const result = removePart({ dir: packDir, id: String(input.id ?? '') });
      json(res, result.ok ? 200 : 400, { ok: result.ok, issues: result.issues });
      return;
    }
    if (url.pathname === '/api/summary' && req.method === 'POST') {
      const input = await body(req);
      const part = String(input.part ?? '');
      const summary = String(input.summary ?? '').trim();
      if (!loadIntentFile(join(packDir, 'pack.yaml')).intent.parts?.some((p) => p.id === part)) {
        return fail(res, 404, 'part-missing', '没有这个资源');
      }
      const result = updateIntent(packDir, (intent) => {
        const target = (intent.parts ?? []).find((p) => p.id === part);
        if (!target) return;
        if (summary) target.summary = summary;
        else delete target.summary;
      });
      json(res, result.ok ? 200 : 400, { ok: result.ok, issues: result.issues });
      return;
    }
    if (url.pathname === '/api/exclude' && req.method === 'POST') {
      const input = await body(req);
      const part = String(input.part ?? '');
      const excluded = input.exclude !== false;
      const reason = String(input.reason ?? '').trim();
      let removedPatches = 0;
      let removedTunes = 0;
      const result = updateIntent(packDir, (intent) => {
        const adjust = intent.adjust ?? {};
        const list = (adjust.exclude ?? []).filter((item) => item.part !== part);
        if (excluded) list.push({ part, ...(reason ? { reason } : {}) });
        if (list.length > 0) adjust.exclude = list;
        else delete adjust.exclude;
        if (excluded) {
          // 排除和补丁/调参互斥：留着它们会让下一次编译直接拒绝。
          const patches = (adjust.patch ?? []).filter((item) => item.part !== part);
          removedPatches = (adjust.patch ?? []).length - patches.length;
          if (patches.length > 0) adjust.patch = patches;
          else delete adjust.patch;
          const tunes = (adjust.tune ?? []).filter((item) => item.part !== part);
          removedTunes = (adjust.tune ?? []).length - tunes.length;
          if (tunes.length > 0) adjust.tune = tunes;
          else delete adjust.tune;
        }
        if (Object.keys(adjust).length > 0) intent.adjust = adjust;
        else delete intent.adjust;
      });
      json(res, result.ok ? 200 : 400, { ok: result.ok, issues: result.issues, removed: { patches: removedPatches, tunes: removedTunes } });
      return;
    }
    if (url.pathname === '/api/tune' && req.method === 'POST') {
      const input = await body(req);
      const part = String(input.part ?? '');
      const remove = input.remove === true;
      const config = input.config;
      if (!remove && (!config || typeof config !== 'object' || Array.isArray(config))) {
        return fail(res, 400, 'usage', 'config 要写成对象');
      }
      const result = updateIntent(packDir, (intent) => {
        const adjust = intent.adjust ?? {};
        const list = (adjust.tune ?? []).filter((item) => item.part !== part);
        if (!remove) list.push({ part, config: config as Record<string, unknown> });
        if (list.length > 0) adjust.tune = list;
        else delete adjust.tune;
        if (Object.keys(adjust).length > 0) intent.adjust = adjust;
        else delete intent.adjust;
      });
      json(res, result.ok ? 200 : 400, { ok: result.ok, issues: result.issues });
      return;
    }
    if (url.pathname === '/api/build' && req.method === 'POST') {
      const result = await build({ dir: packDir });
      json(res, result.ok ? 200 : 400, { ok: result.ok, artifact: result.artifact, stamp: result.stamp, issues: result.issues });
      return;
    }
    if (url.pathname === '/api/check' && req.method === 'POST') {
      const input = await body(req);
      const result = await checkPack({ dir: packDir, ...(Array.isArray(input.hosts) ? { hosts: input.hosts as never } : {}) });
      json(res, 200, { ok: result.ok, hosts: result.hosts, issues: result.issues });
      return;
    }
    if (url.pathname === '/api/upstream/check' && req.method === 'POST') {
      const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
      const origins: OriginSpec[] = (loaded.intent.parts ?? [])
        .filter((p) => p.origin)
        .filter((p) => p.origin?.startsWith('github:'))
        .map((p) => ({ id: p.id ?? p.from, origin: p.origin! }));
        const results = await checkUpstream(origins, { token: process.env.GITHUB_TOKEN });
      const outdated = results.filter((r) => r.outdated).length;
      json(res, 200, { ok: true, results, outdated, total: results.length });
      return;
    }
    if (url.pathname === '/api/upstream/preview' && req.method === 'POST') {
      const input = await body(req);
      const id = String(input.id ?? '');
      const part = (loadIntentFile(join(packDir, 'pack.yaml')).intent.parts ?? []).find((p) => p.id === id);
      if (!part?.origin || !part.from.startsWith('./')) return fail(res, 422, 'upstream-resource', '该资源没有可更新的 GitHub 来源或本地目录');
      const source = githubOriginParts(part.origin);
      if (!source) return fail(res, 422, 'upstream-source', '目前仅支持 GitHub 子目录资源更新');
      try {
        const headers = { accept: 'application/vnd.github+json', 'user-agent': 'packhub-workbench', ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) };
        const branch = githubDefaultBranch(part.origin)?.branch ?? 'main';
        const commit = await httpJson<{ sha?: string }>(`https://api.github.com/repos/${source.owner}/${source.repo}/commits/${encodeURIComponent(branch)}`, headers);
        const sha = String(commit.sha ?? '');
        if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('GitHub 没有返回完整 commit SHA');
        const tree = await httpJson<{ tree?: { path: string; type: string; mode?: string; size?: number }[]; truncated?: boolean }>(`https://api.github.com/repos/${source.owner}/${source.repo}/git/trees/${sha}?recursive=1`, headers);
        if (!Array.isArray(tree.tree) || tree.truncated) throw new Error('GitHub 目录树不完整，不能安全更新');
        let subpath = source.subpath;
        if (!subpath) {
          const skill = tree.tree.find((entry) => entry.type === 'blob' && /(?:^|\/)SKILL\.md$/i.test(entry.path));
          subpath = skill?.path.replace(/\/SKILL\.md$/i, '');
        }
        if (!subpath) throw new Error('来源里找不到技能目录');
        const prefix = `${subpath}/`;
        const blobs = tree.tree.filter((entry) => entry.type === 'blob' && entry.mode !== '120000' && entry.path.startsWith(prefix));
        if (!blobs.length || blobs.length > 200 || blobs.reduce((sum, entry) => sum + (entry.size ?? 0), 0) > 20 * 1024 * 1024) throw new Error('资源文件数或体积超出安全上限');
        const staged = await fetchGithubSubdir(`github:${source.owner}/${source.repo}/${subpath}@${sha}`, subpath, { maxBytes: 20 * 1024 * 1024 });
        const localRoot = resolve(packDir, part.from.slice(2));
        if (localRoot !== packDir && !localRoot.startsWith(packDir + sep)) throw new Error('资源路径越出了当前整合包目录');
        const readTree = (root: string): Map<string, string> => {
          const out = new Map<string, string>();
          const walk = (dir: string): void => { for (const entry of readdirSync(dir, { withFileTypes: true })) { const abs = join(dir, entry.name); if (entry.isDirectory()) walk(abs); else if (entry.isFile()) out.set(relative(root, abs).split(sep).join('/'), readFileSync(abs).toString('base64')); } };
          walk(root); return out;
        };
        const before = readTree(localRoot); const after = readTree(staged.dir);
        const changes = [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((file) => before.get(file) === after.get(file) ? [] : [{ file, action: !before.has(file) ? 'add' : !after.has(file) ? 'remove' : 'change' }]);
        const token = `up-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        UPSTREAM_SESSIONS.set(token, { ...staged, at: Date.now(), id, origin: part.origin, pin: sha });
        json(res, 200, { ok: true, token, id, origin: part.origin, nextOrigin: originAtCommit(part.origin, sha), changes });
      } catch (err) { fail(res, 422, 'upstream-preview', (err as Error).message); }
      return;
    }
    if (url.pathname === '/api/upstream/apply' && req.method === 'POST') {
      const input = await body(req); const token = String(input.token ?? ''); const session = UPSTREAM_SESSIONS.get(token);
      if (!session || Date.now() - session.at > ARCHIVE_TTL) { if (session) rmSync(session.dir, { recursive: true, force: true }); UPSTREAM_SESSIONS.delete(token); return fail(res, 410, 'upstream-expired', '预览已过期，请重新检查上游'); }
      const loaded = loadIntentFile(join(packDir, 'pack.yaml')); const part = (loaded.intent.parts ?? []).find((p) => p.id === session.id);
      if (!part || part.origin !== session.origin) { rmSync(session.dir, { recursive: true, force: true }); UPSTREAM_SESSIONS.delete(token); return fail(res, 409, 'upstream-stale', '资源来源已变化，请重新预览'); }
      if (part.kind !== 'skill') return fail(res, 422, 'upstream-kind', '当前只支持更新 GitHub skill 资源');
      if (part.from !== `./resources/skills/${part.id}`) return fail(res, 422, 'upstream-layout', '此资源使用自定义路径，当前更新流程不支持安全替换');
      const dest = resolve(packDir, part.from.slice(2)); const library = scanLibrary().find((item) => item.kind === part.kind && item.id === part.id);
      if (dest !== packDir && !dest.startsWith(packDir + sep)) return fail(res, 422, 'upstream-path', '资源路径越出了当前整合包目录');
      if (!existsSync(dest)) return fail(res, 404, 'upstream-missing', '包内资源目录不存在，不能安全替换');
      if (library && resolve(library.path) === dest) return fail(res, 409, 'upstream-library-alias', '资源库路径与包内路径相同，不能安全替换');
      const manifestBackup = readFileSync(join(packDir, 'pack.yaml'));
      const metadataBackup = readLibraryMeta();
      const libBackup = library ? mkdtempSync(join(tmpdir(), 'packhub-up-old-')) : undefined; const packBackup = mkdtempSync(join(tmpdir(), 'packhub-up-pack-'));
      if (library && libBackup) cpSync(library.path, join(libBackup, 'resource'), { recursive: true }); cpSync(dest, join(packBackup, 'resource'), { recursive: true });
      try {
        rmSync(dest, { recursive: true, force: true }); cpSync(session.dir, dest, { recursive: true });
        if (library) { rmSync(library.path, { recursive: true, force: true }); cpSync(session.dir, library.path, { recursive: true }); }
        const updated = updateIntent(packDir, (intent) => { const target = intent.parts?.find((p) => p.id === session.id); if (target) target.origin = originAtCommit(session.origin, session.pin); });
        if (!updated.ok) throw new Error(updated.issues[0]?.message ?? '更新清单失败');
        const built = await build({ dir: packDir }); if (!built.ok) throw new Error(built.issues[0]?.message ?? '构建失败');
        json(res, 200, { ok: true, id: session.id, origin: originAtCommit(session.origin, session.pin), artifact: built.artifact, changes: input.changes ?? [] });
      } catch (err) {
        rmSync(dest, { recursive: true, force: true }); cpSync(join(packBackup, 'resource'), dest, { recursive: true });
        if (library && libBackup) { rmSync(library.path, { recursive: true, force: true }); cpSync(join(libBackup, 'resource'), library.path, { recursive: true }); }
        writeFileSync(join(packDir, 'pack.yaml'), manifestBackup);
        writeLibraryMeta(metadataBackup);
        throw err;
      } finally { rmSync(packBackup, { recursive: true, force: true }); if (libBackup) rmSync(libBackup, { recursive: true, force: true }); rmSync(session.dir, { recursive: true, force: true }); UPSTREAM_SESSIONS.delete(token); }
      return;
    }
    if (url.pathname === '/api/upstream/cancel' && req.method === 'POST') {
      const input = await body(req); const token = String(input.token ?? ''); const session = UPSTREAM_SESSIONS.get(token);
      if (session) rmSync(session.dir, { recursive: true, force: true });
      UPSTREAM_SESSIONS.delete(token); json(res, 200, { ok: true }); return;
    }
    if (url.pathname === '/api/ship' && req.method === 'POST') {
      const input = await body(req);
      const registry = String(input.registry ?? '');
      if (!registry) return fail(res, 400, 'usage', 'registry 必填');
      const result = await shipPack({
        dir: packDir,
        registry: resolve(registry),
        ...(input.registryVisibility === 'private' || input.registryKind === 'private' ? { registryVisibility: 'private' as const } : {}),
        ...(input.out ? { out: resolve(String(input.out)) } : {}),
      });
      if (!result.ok) { json(res, 400, { ok: false, issues: result.issues }); return; }
      const indexPath = join(resolve(registry), 'index.json');
      let install: string | undefined;
      if (existsSync(indexPath)) {
        try {
          const index = JSON.parse(readFileSync(indexPath, 'utf8')) as { packs?: { name?: string; install?: string }[] };
          const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
          install = index.packs?.find((p) => p.name === loaded.intent.pack.name)?.install;
        } catch { install = undefined; }
      }
      const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
      const record = recordRelease(loaded.intent.pack.version);
      json(res, 200, { ok: true, receipt: result.receipt, index: install ? { install } : {}, record });
      return;
    }
    if (url.pathname.startsWith('/api/')) { fail(res, 404, 'not-found', `没有这个接口：${url.pathname}`); return; }
    if (url.pathname === '/vendor/editor.js') {
      const editor = join(ROOT, 'dist', 'workbench', 'editor.js');
      if (!existsSync(editor)) { text(res, 404, 'editor bundle missing（先 pnpm workbench 构建）'); return; }
      text(res, 200, readFileSync(editor, 'utf8'), 'text/javascript; charset=utf-8');
      return;
    }
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const file = resolve(APP_DIR, rel);
    if (!file.startsWith(APP_DIR) || !existsSync(file) || !statSync(file).isFile()) { text(res, 404, 'not found'); return; }
    text(res, 200, readFileSync(file, 'utf8'), MIME[extname(file).toLowerCase()] ?? 'application/octet-stream');
  } catch (err) {
    json(res, 500, { ok: false, issues: [{ code: 'server', message: (err as Error).message }] });
  }
});

for (const dir of [packDir, ...readRecents()]) backfillPackIntoLibrary(dir);

function listen(port: number, attempt = 0): void {
  server.once('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE' && attempt < 20) { listen(port + 1, attempt + 1); return; }
    console.error(`workbench 起不来：${err.message}`);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    const actual = typeof address === 'object' && address ? address.port : port;
    console.log(`workbench ${packDir}`);
    console.log(`http://127.0.0.1:${actual}/`);
  });
}
listen(PORT);
