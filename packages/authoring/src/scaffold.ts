// 作者动作：new / add / wire。都改 pack.yaml 这一份真相源，写完立刻用编译校验。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseDocument, isMap, isSeq, type Document } from 'yaml';
import { loadIntentFile, parseIntent } from './intent.ts';
import { compileIntent, derivePartId } from './compile.ts';
import type { AuthorIssue } from './errors.ts';
import type { IntentEdit, IntentPart, PartKind } from './types.ts';

export interface NewPackOptions {
  name: string;
  dir: string;
}

export interface NewPackResult {
  ok: boolean;
  file?: string;
  issues: AuthorIssue[];
}

const TEMPLATE = (name: string): string => `apiVersion: packhub.dev/author/v0
pack:
  name: ${name}
  version: "0.1.0"
  title: 未命名整合包
  visibility: private
about: 一句话说清这个 Pack 替使用者完成了哪些整合工作。
parts: []
`;

export function newPack(opts: NewPackOptions): NewPackResult {
  const dir = resolve(opts.dir);
  const file = join(dir, 'pack.yaml');
  if (existsSync(file)) {
    return { ok: false, issues: [issue('exists', 'pack.yaml', 1, '', '这个目录已经有 pack.yaml，不再覆盖')] };
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, TEMPLATE(opts.name), 'utf8');
  const gitignore = join(dir, '.gitignore');
  if (!existsSync(gitignore)) writeFileSync(gitignore, 'build/\n', 'utf8');
  return { ok: true, file, issues: [] };
}

export interface AddPartOptions {
  dir: string;
  kind: PartKind;
  from: string;
  as?: string;
  role?: 'knowledge' | 'prompt';
  args?: string[];
  env?: Record<string, string>;
  token?: string;
  transport?: 'stdio' | 'http';
  integrity?: string;
  needs?: string[];
  commands?: { name: string; run: string; usage?: string }[];
}

export interface MutationResult {
  ok: boolean;
  id?: string;
  issues: AuthorIssue[];
  notices: string[];
  wrote: boolean;
}

export function addPart(opts: AddPartOptions): MutationResult {
  const dir = resolve(opts.dir);
  const file = join(dir, 'pack.yaml');
  if (!existsSync(file)) return { ok: false, issues: [missing()], notices: [], wrote: false };
  const text = readFileSync(file, 'utf8');
  const doc = parseDocument(text);
  if (!isMap(doc.contents)) return { ok: false, issues: [issue('shape', 'pack.yaml', 1, '', 'pack.yaml 要是对象')], notices: [], wrote: false };

  const id = opts.as ?? derivePartId(
    { kind: opts.kind, from: opts.from, ...(opts.role ? { role: opts.role } : {}), ...(opts.commands ? { commands: opts.commands.map((c) => ({ name: c.name, run: c.run, usage: c.usage ?? c.name })) } : {}) },
    0,
  );
  const part: IntentPart = {
    id,
    kind: opts.kind,
    from: opts.from,
    ...(opts.role ? { role: opts.role } : {}),
    ...(opts.args ? { args: opts.args } : {}),
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.token ? { token: opts.token } : {}),
    ...(opts.transport ? { transport: opts.transport } : {}),
    ...(opts.integrity ? { integrity: opts.integrity } : {}),
    ...(opts.needs ? { needs: opts.needs } : {}),
    ...(opts.commands
      ? { commands: opts.commands.map((c) => ({ name: c.name, run: c.run, usage: c.usage ?? c.name })) }
      : {}),
  };

  const partsNode = doc.get('parts', true);
  if (!isSeq(partsNode)) {
    doc.set('parts', [part]);
  } else {
    partsNode.items.push(doc.createNode(part));
  }
  const next = String(doc);
  const issues = validate(dir, next);
  if (issues.some((i) => i.severity === 'error')) {
    return { ok: false, id, issues, notices: [], wrote: false };
  }
  writeFileSync(file, next, 'utf8');
  return { ok: true, id, issues: [], notices: [], wrote: true };
}

export interface EditPartOptions {
  dir: string;
  part: string;
  file?: string;
  at?: string;
  nth?: number;
  where?: 'replace' | 'before' | 'after';
  with: string | null | Record<string, unknown>;
}

/** 覆盖式修改：把「改了哪个资源的哪一段」记进 edits，不碰原资源。 */
export function editPart(opts: EditPartOptions): MutationResult {
  const dir = resolve(opts.dir);
  const file = join(dir, 'pack.yaml');
  if (!existsSync(file)) return { ok: false, issues: [missing()], notices: [], wrote: false };
  const text = readFileSync(file, 'utf8');
  const doc = parseDocument(text);
  if (!isMap(doc.contents)) return { ok: false, issues: [issue('shape', 'pack.yaml', 1, '', 'pack.yaml 要是对象')], notices: [], wrote: false };
  const partsNode = doc.get('parts', true);
  const ids = isSeq(partsNode) ? partsNode.items.filter(isMap).map((item) => String(item.get('id'))) : [];
  if (!ids.includes(opts.part)) {
    return { ok: false, issues: [issue('edits', 'pack.yaml', 1, 'part', `没有部件叫 ${opts.part}（可用的：${ids.join(' / ') || '（还没有部件）'}）`)], notices: [], wrote: false };
  }
  const edit = {
    part: opts.part,
    ...(opts.file ? { file: opts.file } : {}),
    ...(opts.at ? { at: opts.at } : {}),
    ...(opts.nth ? { nth: opts.nth } : {}),
    ...(opts.where ? { where: opts.where } : {}),
    with: opts.with,
  };
  const editsNode = doc.get('edits', true);
  // 同一个定位（part/file/at/nth/where）只留最新一条：整文件覆盖保存替换旧补丁，
  // 不同锚点的补丁仍然共存。
  const sameLocator = (item: unknown): boolean => isMap(item)
    && String(item.get('part')) === opts.part
    && String(item.get('file') ?? '') === String(opts.file ?? '')
    && String(item.get('at') ?? '') === String(opts.at ?? '')
    && String(item.get('nth') ?? '') === String(opts.nth ?? '')
    && String(item.get('where') ?? '') === String(opts.where ?? '');
  if (!isSeq(editsNode)) doc.set('edits', [edit]);
  else {
    for (let i = editsNode.items.length - 1; i >= 0; i -= 1) {
      if (sameLocator(editsNode.items[i])) editsNode.items.splice(i, 1);
    }
    editsNode.items.push(doc.createNode(edit));
  }
  const next = String(doc);
  const issues = validate(dir, next);
  if (issues.some((i) => i.severity === 'error')) return { ok: false, issues, notices: [], wrote: false };
  writeFileSync(file, next, 'utf8');
  return { ok: true, id: opts.part, issues: [], notices: [], wrote: true };
}

export interface RemoveEditOptions {
  dir: string;
  index: number;
}

export function removeEdit(opts: RemoveEditOptions): MutationResult {
  const dir = resolve(opts.dir);
  const file = join(dir, 'pack.yaml');
  if (!existsSync(file)) return { ok: false, issues: [missing()], notices: [], wrote: false };
  const text = readFileSync(file, 'utf8');
  const doc = parseDocument(text);
  const editsNode = doc.get('edits', true);
  if (!Number.isInteger(opts.index) || opts.index < 1 || !isSeq(editsNode) || opts.index > editsNode.items.length) {
    return { ok: false, issues: [issue('edits', 'pack.yaml', 1, 'edits', `没有第 ${String(opts.index)} 条修改`)], notices: [], wrote: false };
  }
  editsNode.items.splice(opts.index - 1, 1);
  if (editsNode.items.length === 0) doc.delete('edits');
  const next = String(doc);
  const issues = validate(dir, next);
  if (issues.some((i) => i.severity === 'error')) return { ok: false, issues, notices: [], wrote: false };
  writeFileSync(file, next, 'utf8');
  return { ok: true, issues: [], notices: [], wrote: true };
}

export interface WireOptions {
  dir: string;
  consumer: string;
  needs: string[];
  mode?: 'merge' | 'set';
}

export function wirePart(opts: WireOptions): MutationResult {
  const dir = resolve(opts.dir);
  const file = join(dir, 'pack.yaml');
  if (!existsSync(file)) return { ok: false, issues: [missing()], notices: [], wrote: false };
  const text = readFileSync(file, 'utf8');
  const doc = parseDocument(text);
  const partsNode = doc.get('parts', true);
  if (!isSeq(partsNode)) return { ok: false, issues: [issue('shape', 'pack.yaml', 1, '', '还没有部件，先 add')], notices: [], wrote: false };
  let found = false;
  for (const item of partsNode.items) {
    if (isMap(item) && String(item.get('id')) === opts.consumer) {
      found = true;
      const current = item.get('needs');
      const values = isSeq(current) ? current.items.map((n) => String(n)) : [];
      const merged = opts.mode === 'set' ? [...new Set(opts.needs)] : [...new Set([...values, ...opts.needs])];
      item.set('needs', merged);
    }
  }
  if (!found) {
    return { ok: false, issues: [issue('wiring', 'pack.yaml', 1, 'needs', `没有部件叫 ${opts.consumer}`)], notices: [], wrote: false };
  }
  const next = String(doc);
  const issues = validate(dir, next);
  if (issues.some((i) => i.severity === 'error')) return { ok: false, issues, notices: [], wrote: false };
  writeFileSync(file, next, 'utf8');
  return { ok: true, issues: [], notices: [], wrote: true };
}

export interface RemovePartOptions {
  dir: string;
  id: string;
}

export function removePart(opts: RemovePartOptions): MutationResult {
  const dir = resolve(opts.dir);
  const file = join(dir, 'pack.yaml');
  if (!existsSync(file)) return { ok: false, issues: [missing()], notices: [], wrote: false };
  const text = readFileSync(file, 'utf8');
  const doc = parseDocument(text);
  const partsNode = doc.get('parts', true);
  if (!isSeq(partsNode)) return { ok: false, issues: [issue('shape', 'pack.yaml', 1, '', '还没有部件')], notices: [], wrote: false };
  const before = partsNode.items.length;
  partsNode.items = partsNode.items.filter((item) => !(isMap(item) && String(item.get('id')) === opts.id));
  if (partsNode.items.length === before) {
    return { ok: false, issues: [issue('remove', 'pack.yaml', 1, 'id', `没有资源叫 ${opts.id}`)], notices: [], wrote: false };
  }
  for (const item of partsNode.items) {
    if (!isMap(item)) continue;
    const needs = item.get('needs');
    if (!isSeq(needs)) continue;
    const kept = needs.items.map((n) => String(n)).filter((n) => n !== opts.id);
    if (kept.length) item.set('needs', kept);
    else item.delete('needs');
  }
  const editsNode = doc.get('edits', true);
  if (isSeq(editsNode)) {
    editsNode.items = editsNode.items.filter((item) => !(isMap(item) && String(item.get('part')) === opts.id));
    if (editsNode.items.length === 0) doc.delete('edits');
  }
  const next = String(doc);
  const issues = validate(dir, next);
  if (issues.some((i) => i.severity === 'error')) return { ok: false, issues, notices: [], wrote: false };
  writeFileSync(file, next, 'utf8');
  return { ok: true, issues: [], notices: [], wrote: true };
}

export interface SetExperienceOptions {
  dir: string;
  text: string;
}

export function setExperience(opts: SetExperienceOptions): MutationResult {
  const dir = resolve(opts.dir);
  const file = join(dir, 'pack.yaml');
  if (!existsSync(file)) return { ok: false, issues: [missing()], notices: [], wrote: false };
  const doc = parseDocument(readFileSync(file, 'utf8'));
  const text = String(opts.text ?? '').trim();
  if (text) doc.set('experience', text);
  else doc.delete('experience');
  const next = String(doc);
  const issues = validate(dir, next);
  if (issues.some((i) => i.severity === 'error')) return { ok: false, issues, notices: [], wrote: false };
  writeFileSync(file, next, 'utf8');
  return { ok: true, issues: [], notices: [], wrote: true };
}

export interface ExplainResult {
  ok: boolean;
  issues: AuthorIssue[];
  lines: string[];
  /** 覆盖修改，原样给 --json 与调用方；没有就是空数组 */
  edits: IntentEdit[];
}

/** 一条覆盖修改的人类可读摘要：`目标 → 动作`。explain / edit --list 共用这一份。 */
export function describeEdit(edit: IntentEdit): string {
  const target = [edit.part, edit.file, edit.at, edit.nth ? `第 ${edit.nth} 处` : ''].filter(Boolean).join(' · ');
  const value = edit.with === null
    ? '删除'
    : typeof edit.with === 'object'
      ? `并参数 ${JSON.stringify(edit.with)}`
      : `替换为 ${JSON.stringify(edit.with).slice(0, 60)}`;
  return `${target} → ${value}`;
}

export function explainPack(dir: string): ExplainResult {
  const loaded = loadIntentFile(join(resolve(dir), 'pack.yaml'));
  if (loaded.issues.errors.length > 0) return { ok: false, issues: loaded.issues.errors, lines: [], edits: [] };
  const compiled = compileIntent(loaded.intent, { dir: resolve(dir), mode: 'check', line: loaded.line, file: 'pack.yaml' });
  if (compiled.issues.errors.length > 0) return { ok: false, issues: compiled.issues.errors, lines: [], edits: [] };
  const lines = [`${loaded.intent.pack.name}@${loaded.intent.pack.version}`];
  for (const part of compiled.parts) {
    const target = part.needs && part.needs.length > 0 ? ` → 需要 ${part.needs.join('、')}` : '';
    lines.push(`  ${part.id}（${part.kind}）${target}  提供 ${part.tokens.join('、')}`);
  }
  const edits = loaded.intent.edits ?? [];
  if (edits.length === 0) {
    lines.push('  没有覆盖修改');
  } else {
    lines.push(`  覆盖修改：${edits.length} 条`);
    edits.forEach((edit, index) => lines.push(`    ${index + 1}. ${describeEdit(edit)}`));
  }
  return { ok: true, issues: [], lines, edits };
}

function validate(dir: string, text: string): AuthorIssue[] {
  const loaded = parseIntent(text, 'pack.yaml');
  const issues = [...loaded.issues.errors];
  const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line, file: 'pack.yaml' });
  issues.push(...compiled.issues.errors);
  return issues;
}

function issue(code: string, file: string, line: number, field: string, message: string): AuthorIssue {
  return { code, file, line, field, message, severity: 'error' };
}

function missing(): AuthorIssue {
  return issue('manifest-missing', 'pack.yaml', 1, '', '没有 pack.yaml（先跑 packhub new）');
}
