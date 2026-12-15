// 资源导入：给一个路径或来源，系统自己判断它是什么、读它、校验它、归一成部件。
// 判定与读取都在这里；CLI 只排版，Studio 只展示（同一套规则另有一份浏览器实现）。

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseBook } from '@packhub/kernel';
import { derivePartId } from './compile.ts';
import type { AuthorIssue } from './errors.ts';
import { addPart } from './scaffold.ts';
import type { DocRole, IntentCommand, IntentPart, PartKind } from './types.ts';

export interface IngestProposal {
  kind: PartKind;
  id: string;
  from: string;
  title?: string;
  description?: string;
  role?: DocRole;
  transport?: 'stdio' | 'http';
  args?: string[];
  commands?: IntentCommand[];
  issues: AuthorIssue[];
  notes: string[];
  /** --fix 时会写回的文件（相对 pack 目录）与内容 */
  fixes: { file: string; content: string }[];
  /** 是否是从包外复制进来的 */
  copied: boolean;
  /** 原始绝对路径（apply 时用来复制） */
  source?: string;
}

export interface IngestOptions {
  dir: string;
  from: string;
  apply?: boolean;
  fix?: boolean;
  as?: string;
  /** 不可变上游来源（github:.../...@sha / npm:pkg@version），只写进 part.origin */
  origin?: string;
}

export interface IngestResult {
  ok: boolean;
  proposals: IngestProposal[];
  issues: AuthorIssue[];
  applied: string[];
}

export interface ScanOptions {
  dir: string;
  source: string;
  apply?: boolean;
  fix?: boolean;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'build', '.packhub', 'dist']);
const SCRIPT_EXT = new Set(['.mjs', '.cjs', '.js', '.py', '.sh', '.ps1']);
const CONFIG_EXT = new Set(['.yaml', '.yml', '.json']);
const MAX_SCAN_DEPTH = 6;

function readText(file: string): string {
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
}

function issue(code: string, message: string, severity: 'error' | 'warning' = 'error', field = ''): AuthorIssue {
  return { code, file: '', line: 1, field, message, severity };
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  // 跨盘符时 Windows 的 relative 会返回绝对路径（G:\…）：那不是「在里面」
  return rel === '' || (!isAbsolute(rel) && !rel.startsWith('..') && !rel.startsWith(sep));
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'part';
}

function firstHeading(text: string): string | undefined {
  const m = /^#\s+(.+)$/m.exec(text);
  return m?.[1]?.trim();
}

function firstParagraph(text: string): string | undefined {
  const body = text.replace(/^---[\s\S]*?---\s*/, '').split(/\n{2,}/).map((s) => s.trim()).find((s) => s && !s.startsWith('#'));
  const line = body?.split('\n')[0];
  return line ? line.slice(0, 200) : undefined;
}

function readSkillFrontmatter(skillFile: string): { name?: string; description?: string; body: string } {
  const text = readText(skillFile);
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { body: text };
  try {
    const meta = parseYaml(m[1] ?? '') as Record<string, unknown> | null;
    const name = typeof meta?.name === 'string' ? meta.name : undefined;
    const description = typeof meta?.description === 'string' ? meta.description : undefined;
    return { name, description, body: text.slice((m[0] ?? '').length) };
  } catch {
    return { body: text };
  }
}

function readMcpConfig(file: string): { transport?: 'stdio' | 'http'; command?: string; args?: string[]; url?: string; issues: AuthorIssue[] } {
  const issues: AuthorIssue[] = [];
  let data: unknown;
  try {
    data = JSON.parse(readText(file));
  } catch (err) {
    issues.push(issue('ingest-bad-json', `${basename(file)} 不是合法 JSON：${(err as Error).message}`));
    return { issues };
  }
  const record = data as Record<string, unknown>;
  const servers = record && typeof record.mcpServers === 'object' ? (record.mcpServers as Record<string, unknown>) : undefined;
  const entry = (servers ? Object.values(servers)[0] : record) as Record<string, unknown> | undefined;
  if (!entry || typeof entry !== 'object') {
    issues.push(issue('ingest-mcp-shape', `${basename(file)} 里没有 mcpServers 或服务器条目`));
    return { issues };
  }
  const url = typeof entry.url === 'string' ? entry.url : undefined;
  const command = typeof entry.command === 'string' ? entry.command : undefined;
  const args = Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === 'string') : undefined;
  if (!url && !command) issues.push(issue('ingest-mcp-no-start', `${basename(file)} 的 MCP 条目既没有 url 也没有 command`));
  return { transport: url ? 'http' : 'stdio', ...(command ? { command } : {}), ...(args ? { args } : {}), ...(url ? { url } : {}), issues };
}

function readCommandDir(dir: string): { entry?: string; runtime?: string; name?: string; issues: AuthorIssue[] } {
  const issues: AuthorIssue[] = [];
  const pkgFile = join(dir, 'package.json');
  if (existsSync(pkgFile)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as { bin?: string | Record<string, string>; name?: string };
      if (typeof pkg.bin === 'string') return { entry: pkg.bin, runtime: 'node', ...(pkg.name ? { name: pkg.name } : {}), issues };
      if (pkg.bin && typeof pkg.bin === 'object') {
        const [name, entry] = Object.entries(pkg.bin)[0] ?? [];
        if (name && entry) return { entry, runtime: 'node', name, issues };
      }
    } catch {
      issues.push(issue('ingest-bad-package', 'package.json 不是合法 JSON', 'warning'));
    }
  }
  for (const candidate of ['index.mjs', 'index.js', 'main.py', 'index.py', 'run.sh', 'main.sh']) {
    if (existsSync(join(dir, candidate))) return { entry: candidate, runtime: extname(candidate) === '.py' ? 'python' : extname(candidate) === '.sh' ? 'shell' : 'node', issues };
  }
  issues.push(issue('ingest-command-no-entry', `${basename(dir)} 里找不到命令入口（package.json 的 bin、index.mjs、main.py…）`));
  return { issues };
}

/** 判断一个路径是什么资源；认不出返回 undefined。 */
export function detectKind(path: string): PartKind | undefined {
  const stat = statSync(path);
  if (stat.isDirectory()) {
    if (existsSync(join(path, 'SKILL.md'))) return 'skill';
    if (existsSync(join(path, 'mcp.json')) || existsSync(join(path, '.mcp.json'))) return 'mcp';
    if (existsSync(join(path, 'package.json'))) return 'command';
    for (const name of ['index.mjs', 'index.js', 'main.py', 'index.py', 'run.sh', 'main.sh']) {
      if (existsSync(join(path, name))) return 'command';
    }
    return undefined;
  }
  const ext = extname(path).toLowerCase();
  if (basename(path).toLowerCase() === 'skill.md') return 'skill';
  if (ext === '.md') return 'doc';
  if (ext === '.json') {
    if (basename(path).toLowerCase().includes('mcp')) return 'mcp';
    try {
      const data = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      if (data && typeof data.mcpServers === 'object') return 'mcp';
      if (data && data.apiVersion === 'packhub.dev/book/v0') return 'book';
    } catch { /* 当配置 */ }
    return 'config';
  }
  if (ext === '.yaml' || ext === '.yml') return 'config';
  if (SCRIPT_EXT.has(ext)) return 'command';
  return undefined;
}

/** 把一个包外路径复制进 resources/，返回相对包目录的 from。 */
function targetOf(dir: string, source: string, id: string, kind: string): { from: string; copied: boolean } {
  if (isInside(source, dir)) {
    const rel = relative(dir, source).split(sep).join('/');
    return { from: `./${rel}`, copied: false };
  }
  const ext = statSync(source).isDirectory() ? '' : extname(source);
  const rel = kind === 'skill'
    ? `resources/skills/${id}`
    : kind === 'command'
      ? `resources/commands/${id}`
      : kind === 'doc'
        ? `resources/docs/${id}.md`
        : kind === 'book'
          ? `resources/books/${id}.json`
          : `resources/config/${id}${ext}`;
  return { from: `./${rel}`, copied: true };
}

/** apply 时把包外资源复制进 resources/。 */
function materialize(dir: string, proposal: IngestProposal): void {
  if (!proposal.copied || !proposal.source) return;
  const target = join(dir, proposal.from.replace(/^\.\//, ''));
  if (existsSync(target)) return;
  mkdirSync(dirname(target), { recursive: true });
  cpSync(proposal.source, target, { recursive: true });
}

/** 给一个路径做完整导入分析（不写盘）。 */
export function inspectSource(dir: string, source: string): { proposal?: IngestProposal; issues: AuthorIssue[] } {
  const packDir = resolve(dir);
  const abs = resolve(source);
  if (!existsSync(abs)) return { issues: [issue('ingest-missing', `找不到这个路径：${source}`)] };
  const kind = detectKind(abs);
  if (!kind) {
    return { issues: [issue('ingest-unknown', `认不出 ${source} 是什么资源（技能要有 SKILL.md；MCP 要有 mcp.json；命令要有 package.json 的 bin 或 index.mjs；资料是 .md；配置是 .yaml/.json）`)] };
  }

  const issues: AuthorIssue[] = [];
  const notes: string[] = [];
  const fixes: IngestProposal['fixes'] = [];
  let id = slug(basename(abs, extname(abs)));
  let title: string | undefined;
  let description: string | undefined;
  let role: DocRole | undefined;
  let transport: 'stdio' | 'http' | undefined;
  let args: string[] | undefined;
  let commands: IntentCommand[] | undefined;

  if (kind === 'skill') {
    const skillFile = join(abs, 'SKILL.md');
    if (!existsSync(skillFile)) issues.push(issue('ingest-skill-no-file', `${basename(abs)} 不是技能：缺少 SKILL.md`));
    else {
      const meta = readSkillFrontmatter(skillFile);
      title = meta.name ?? firstHeading(meta.body) ?? basename(abs);
      description = meta.description ?? firstParagraph(meta.body);
      id = slug(meta.name ?? basename(abs));
      if (!meta.name) {
        notes.push('SKILL.md 没有 name；--fix 会补 frontmatter');
        fixes.push({ file: 'SKILL.md', content: `---\nname: ${id}\ndescription: ${(description ?? title).replace(/\n/g, ' ')}\n---\n${meta.body}` });
      }
    }
  } else if (kind === 'mcp') {
    const configFile = existsSync(join(abs, 'mcp.json')) ? join(abs, 'mcp.json') : existsSync(join(abs, '.mcp.json')) ? join(abs, '.mcp.json') : abs;
    const mcp = readMcpConfig(configFile);
    issues.push(...mcp.issues);
    transport = mcp.transport;
    if (mcp.args) args = mcp.args;
    title = basename(abs, extname(abs));
    // v0 / 作者编译都不接受本地 MCP（mcp 只认 npm: / https:），识别出来也必须在这里拒，
    // 不能先复制进 resources/ 再让 compile 报错——那会留下半写入状态。
    issues.push(issue('ingest-mcp-local', `本地 MCP 不能直接做成部件：mcp 只认 npm: 包或 https:// 地址（v1 不安装本地服务端脚本）。改用 packhub add mcp npm:<包>@<版本> 或 https:// 来源；这份 ${basename(configFile)} 可以先留在包里当资料/配置`));
  } else if (kind === 'command') {
    if (statSync(abs).isDirectory()) {
      const cmd = readCommandDir(abs);
      issues.push(...cmd.issues);
      id = slug(cmd.name ?? basename(abs));
      title = cmd.name ?? basename(abs);
      if (cmd.entry) commands = [{ name: slug(cmd.name ?? basename(abs)), run: cmd.entry, usage: slug(cmd.name ?? basename(abs)) }];
    } else {
      const ext = extname(abs).toLowerCase();
      id = slug(basename(abs, ext));
      title = id;
      commands = [{ name: id, run: basename(abs), usage: id }];
      // 编译要求命令部件指向目录；单文件脚本在这里就拒，别等复制完再报「命令要用目录」。
      issues.push(issue('ingest-command-file', `单文件脚本不能直接做成命令部件：命令要指向目录（package.json 的 bin 或 index.mjs）。把 ${basename(abs)} 放进一个目录后再 add，或手动写 from: ./<目录>`));
    }
  } else if (kind === 'doc') {
    const text = readText(abs);
    title = firstHeading(text) ?? basename(abs, extname(abs));
    description = firstParagraph(text);
    role = 'knowledge';
    if (!text.trim()) issues.push(issue('ingest-empty-doc', `${basename(abs)} 是空文件`, 'warning'));
  } else if (kind === 'config') {
    title = basename(abs, extname(abs));
    notes.push('配置部件按文件原样带进包');
  } else if (kind === 'book') {
    id = slug(basename(abs, extname(abs)));
    try {
      const book = parseBook(readText(abs), basename(abs));
      title = book.title ?? id;
      description = book.about;
      notes.push(`任务书：${book.stages.length} 个步骤（作者在包里改，进度用 pal book 看）`);
      if (book.stages.length === 0) issues.push(issue('ingest-book-empty', '任务书还没有步骤', 'warning'));
    } catch (err) {
      issues.push(issue('ingest-book-shape', (err as Error).message));
    }
    title = title ?? id;
  }

  const target = targetOf(packDir, abs, id, kind);
  const from = target.from;
  if (target.copied) notes.push(`会复制到 ${from}`);
  const part: IntentPart = { id, kind, from, ...(role ? { role } : {}), ...(transport ? { transport } : {}), ...(args ? { args } : {}), ...(commands ? { commands } : {}) };
  const derived = derivePartId(part, 0);
  if (!derived) issues.push(issue('ingest-id', `推不出部件 id：${source}`));

  return {
    proposal: {
      kind,
      id: derived || id,
      from,
      source: abs,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(role ? { role } : {}),
      ...(transport ? { transport } : {}),
      ...(args ? { args } : {}),
      ...(commands ? { commands } : {}),
      issues,
      notes,
      fixes,
      copied: target.copied,
    },
    issues,
  };
}

/** 扫描一个目录，列出里面认得出的资源。 */
export function scanSources(packDir: string, source: string, depth = 0): IngestProposal[] {
  const abs = resolve(source);
  if (!existsSync(abs) || depth > MAX_SCAN_DEPTH) return [];
  const stat = statSync(abs);
  if (!stat.isDirectory()) {
    const one = inspectSource(packDir, abs);
    return one.proposal ? [one.proposal] : [];
  }
  if (SKIP_DIRS.has(basename(abs))) return [];
  const kind = depth === 0 && !existsSync(join(abs, 'SKILL.md')) ? undefined : detectKind(abs);
  if (kind) {
    const one = inspectSource(packDir, abs);
    return one.proposal ? [one.proposal] : [];
  }
  const out: IngestProposal[] = [];
  for (const entry of readdirSync(abs).sort()) {
    if (entry.startsWith('.')) continue;
    out.push(...scanSources(packDir, join(abs, entry), depth + 1));
  }
  return out;
}

function sameContent(a: string, b: string): boolean {
  try {
    const left = statSync(a);
    const right = statSync(b);
    if (left.isDirectory() !== right.isDirectory()) return false;
    if (!left.isDirectory()) return readFileSync(a).equals(readFileSync(b));
    const names = (dir: string): string[] => readdirSync(dir).filter((name) => name !== '.git').sort();
    const leftNames = names(a);
    const rightNames = names(b);
    if (leftNames.length !== rightNames.length) return false;
    return leftNames.every((name, index) => name === rightNames[index] && sameContent(join(a, name), join(b, name)));
  } catch {
    return false;
  }
}

function applyProposal(dir: string, proposal: IngestProposal, fix: boolean, issues: AuthorIssue[], origin?: string): string | undefined {
  // 识别阶段已经判死（本地 MCP / 单文件命令）就不落任何盘：复制与写 pack.yaml 都不做。
  if (proposal.issues.some((item) => item.severity === 'error')) return undefined;
  const target = join(dir, proposal.from.replace(/^\.\//, ''));
  // 文件已经在包里（例如先移除部件、文件还留在磁盘上，再加回来）：
  // 内容一致就复用；内容不同说明是另一个同名来源，仍然报冲突。
  const existing = proposal.copied && existsSync(target);
  const reuse = existing && proposal.source !== undefined && sameContent(proposal.source, target);
  if (existing && !reuse) {
    issues.push(issue('ingest-target-exists', `落点已存在：${proposal.from}；换一个 --as，或先删掉旧文件`));
    return undefined;
  }
  if (reuse) proposal.notes.push(`落点已存在且内容一致，复用包内文件：${proposal.from}`);
  else materialize(dir, proposal);
  if (fix) {
    for (const item of proposal.fixes) {
      const file = join(target, item.file);
      if (existsSync(file)) writeFileSync(file, item.content, 'utf8');
    }
  }
  const result = addPart({
    dir,
    kind: proposal.kind,
    from: proposal.from,
    as: proposal.id,
    ...(origin ? { origin } : {}),
    ...(proposal.role ? { role: proposal.role } : {}),
    ...(proposal.transport ? { transport: proposal.transport } : {}),
    ...(proposal.args ? { args: proposal.args } : {}),
    ...(proposal.commands ? { commands: proposal.commands } : {}),
  });
  if (!result.ok) issues.push(...result.issues);
  return result.ok ? result.id ?? proposal.id : undefined;
}

export function ingest(opts: IngestOptions): IngestResult {
  const dir = resolve(opts.dir);
  const inspected = inspectSource(dir, opts.from);
  if (!inspected.proposal) return { ok: false, proposals: [], issues: inspected.issues, applied: [] };
  const proposal = inspected.proposal;
  // 显式给了 --as：id 由作者决定，不再因为「推不出 id」拒绝（中文文件名常见）
  const issues = opts.as ? inspected.issues.filter((i) => i.code !== 'ingest-id') : inspected.issues;
  proposal.issues = issues;
  if (opts.as) {
    proposal.id = slug(opts.as);
    if (proposal.copied && proposal.source) {
      const ext = statSync(proposal.source).isDirectory() ? '' : extname(proposal.source);
      proposal.from = `./resources/${proposal.id}${ext}`;
    }
  }
  const allIssues = [...issues];
  const applied: string[] = [];
  if (opts.apply) {
    const id = applyProposal(dir, proposal, Boolean(opts.fix), allIssues, opts.origin);
    if (id) applied.push(id);
  }
  const ok = allIssues.every((i) => i.severity !== 'error') && (!opts.apply || applied.length > 0);
  return { ok, proposals: [proposal], issues: allIssues, applied };
}

export function ingestScan(opts: ScanOptions): IngestResult {
  const dir = resolve(opts.dir);
  const proposals = scanSources(dir, opts.source);
  const issues: AuthorIssue[] = [];
  const applied: string[] = [];
  if (proposals.length === 0) issues.push(issue('ingest-none', '这个目录里没有认得出的资源'));
  for (const proposal of proposals) issues.push(...proposal.issues);
  if (opts.apply) {
    for (const proposal of proposals) {
      const id = applyProposal(dir, proposal, Boolean(opts.fix), issues);
      if (id) applied.push(id);
    }
  }
  return { ok: issues.every((i) => i.severity !== 'error'), proposals, issues, applied };
}