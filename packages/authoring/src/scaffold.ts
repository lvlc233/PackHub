// 作者动作：new / add / wire / entry / patch。都改 pack.yaml 这一份真相源，写完立刻用编译校验。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseDocument, isMap, isSeq, type Document, type YAMLMap } from 'yaml';
import { loadIntentFile, parseIntent } from './intent.ts';
import { compileIntent, derivePartId } from './compile.ts';
import type { AuthorIssue } from './errors.ts';
import type { IntentPart, IntentPatch, PartKind } from './types.ts';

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
  entry?: boolean;
  bridge?: string[];
  note?: string;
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
    ...(opts.entry ? { entry: true } : {}),
    ...(opts.bridge ? { bridge: opts.bridge } : {}),
    ...(opts.note ? { note: opts.note } : {}),
    ...(opts.commands
      ? { commands: opts.commands.map((c) => ({ name: c.name, run: c.run, usage: c.usage ?? c.name })) }
      : {}),
  };

  const partsNode = doc.get('parts', true);
  if (!isSeq(partsNode)) {
    doc.set('parts', doc.createNode([part]));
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
  with: string | null;
  note?: string;
}

/** 覆盖式修改正文：记进 integration.patch，不碰原资源；参数改动走 integration.tune。 */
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
    return { ok: false, issues: [issue('integration', 'pack.yaml', 1, 'part', `没有部件叫 ${opts.part}（可用的：${ids.join(' / ') || '（还没有部件）'}）`)], notices: [], wrote: false };
  }
  const patch: IntentPatch = {
    part: opts.part,
    ...(opts.file ? { file: opts.file } : {}),
    ...(opts.at ? { at: opts.at } : {}),
    ...(opts.nth ? { nth: opts.nth } : {}),
    ...(opts.where ? { where: opts.where } : {}),
    with: opts.with,
    ...(opts.note ? { note: opts.note } : {}),
  };
  const integration = ensureMap(doc, 'integration');
  const patchNode = integration.get('patch', true);
  // 同一个定位（part/file/at/nth/where）只留最新一条：整文件覆盖保存替换旧补丁，
  // 不同锚点的补丁仍然共存。
  const sameLocator = (item: unknown): boolean => isMap(item)
    && String(item.get('part')) === opts.part
    && String(item.get('file') ?? '') === String(opts.file ?? '')
    && String(item.get('at') ?? '') === String(opts.at ?? '')
    && String(item.get('nth') ?? '') === String(opts.nth ?? '')
    && String(item.get('where') ?? '') === String(opts.where ?? '');
  if (!isSeq(patchNode)) {
    integration.set('patch', doc.createNode([patch]));
  } else {
    for (let i = patchNode.items.length - 1; i >= 0; i -= 1) {
      if (sameLocator(patchNode.items[i])) patchNode.items.splice(i, 1);
    }
    patchNode.items.push(doc.createNode(patch));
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

/** 删掉第 index 条补丁（从 1 起）；integration 空了就整个删掉。 */
export function removeEdit(opts: RemoveEditOptions): MutationResult {
  const dir = resolve(opts.dir);
  const file = join(dir, 'pack.yaml');
  if (!existsSync(file)) return { ok: false, issues: [missing()], notices: [], wrote: false };
  const text = readFileSync(file, 'utf8');
  const doc = parseDocument(text);
  const integration = doc.get('integration', true);
  const patchNode = isMap(integration) ? integration.get('patch', true) : undefined;
  if (!isMap(integration) || !Number.isInteger(opts.index) || opts.index < 1 || !isSeq(patchNode) || opts.index > patchNode.items.length) {
    return { ok: false, issues: [issue('integration', 'pack.yaml', 1, 'integration.patch', `没有第 ${String(opts.index)} 条补丁`)], notices: [], wrote: false };
  }
  patchNode.items.splice(opts.index - 1, 1);
  if (patchNode.items.length === 0) {
    integration.delete('patch');
    dropEmptyIntegration(doc);
  }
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
      item.set('needs', doc.createNode(merged));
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

/**
 * 删部件：同时清掉别处对它的引用——
 * needs 里的它、其它部件的 bridge 里的它、integration 的 exclude / tune / patch。
 * 桥接失去一端就凑不够两端，那个桥也一起删掉。
 */
export function removePart(opts: RemovePartOptions): MutationResult {
  const dir = resolve(opts.dir);
  const file = join(dir, 'pack.yaml');
  if (!existsSync(file)) return { ok: false, issues: [missing()], notices: [], wrote: false };
  const text = readFileSync(file, 'utf8');
  const doc = parseDocument(text);
  const partsNode = doc.get('parts', true);
  if (!isSeq(partsNode)) return { ok: false, issues: [issue('shape', 'pack.yaml', 1, '', '还没有部件')], notices: [], wrote: false };
  const idsOf = (): string[] => partsNode.items.filter(isMap).map((item) => String(item.get('id')));
  if (!idsOf().includes(opts.id)) {
    return { ok: false, issues: [issue('remove', 'pack.yaml', 1, 'id', `没有部件叫 ${opts.id}`)], notices: [], wrote: false };
  }

  const removed = new Set<string>([opts.id]);
  const notices: string[] = [];
  for (;;) {
    partsNode.items = partsNode.items.filter((item) => !(isMap(item) && removed.has(String(item.get('id')))));
    let again = false;
    for (const item of [...partsNode.items]) {
      if (!isMap(item)) continue;
      const id = String(item.get('id'));
      const needs = item.get('needs');
      if (isSeq(needs)) {
        const kept = needs.items.map((n) => String(n)).filter((n) => !removed.has(n));
        if (kept.length > 0) item.set('needs', doc.createNode(kept));
        else item.delete('needs');
      }
      const bridge = item.get('bridge');
      if (!isSeq(bridge)) continue;
      const kept = bridge.items.map((n) => String(n)).filter((n) => !removed.has(n));
      if (kept.length < 2) {
        // 端点不够两个，这个桥接就没意义了：一起删掉。
        removed.add(id);
        again = true;
        notices.push(`桥接部件 ${id} 的端点不完整了，一起删掉`);
        continue;
      }
      if (kept.length !== bridge.items.length) item.set('bridge', doc.createNode(kept));
    }
    if (!again) break;
  }

  const integration = doc.get('integration', true);
  if (isMap(integration)) {
    for (const key of ['exclude', 'tune', 'patch'] as const) {
      const seq = integration.get(key, true);
      if (!isSeq(seq)) continue;
      seq.items = seq.items.filter((item) => !(isMap(item) && removed.has(String(item.get('part')))));
      if (seq.items.length === 0) integration.delete(key);
    }
    dropEmptyIntegration(doc);
  }

  const next = String(doc);
  const issues = validate(dir, next);
  if (issues.some((i) => i.severity === 'error')) return { ok: false, issues, notices: [], wrote: false };
  writeFileSync(file, next, 'utf8');
  return { ok: true, issues: [], notices, wrote: true };
}

export interface SetEntryOptions {
  dir: string;
  part: string;
}

/** 入口指南：清掉别的部件的 entry，只给这一个 doc 设 entry: true。 */
export function setEntry(opts: SetEntryOptions): MutationResult {
  const dir = resolve(opts.dir);
  const file = join(dir, 'pack.yaml');
  if (!existsSync(file)) return { ok: false, issues: [missing()], notices: [], wrote: false };
  const doc = parseDocument(readFileSync(file, 'utf8'));
  const partsNode = doc.get('parts', true);
  if (!isSeq(partsNode)) return { ok: false, issues: [issue('shape', 'pack.yaml', 1, '', '还没有部件，先 add')], notices: [], wrote: false };
  const target = partsNode.items.find((item) => isMap(item) && String(item.get('id')) === opts.part);
  if (!isMap(target)) {
    const ids = partsNode.items.filter(isMap).map((item) => String(item.get('id')));
    return { ok: false, issues: [issue('integration', 'pack.yaml', 1, 'entry', `没有部件叫 ${opts.part}（可用的：${ids.join(' / ') || '（还没有部件）'}）`)], notices: [], wrote: false };
  }
  const kind = String(target.get('kind'));
  if (kind !== 'doc') {
    return { ok: false, issues: [issue('integration', 'pack.yaml', 1, 'entry', `入口指南只能是资料（doc）部件：${opts.part} 是 ${kind}`)], notices: [], wrote: false };
  }
  for (const item of partsNode.items) {
    if (!isMap(item)) continue;
    if (item === target) item.set('entry', true);
    else item.delete('entry');
  }
  const next = String(doc);
  const issues = validate(dir, next);
  if (issues.some((i) => i.severity === 'error')) return { ok: false, issues, notices: [], wrote: false };
  writeFileSync(file, next, 'utf8');
  return { ok: true, id: opts.part, issues: [], notices: [], wrote: true };
}

export interface ClearEntryOptions {
  dir: string;
}

/** 取消入口指南：所有部件的 entry 都去掉，指南改由编译期生成。 */
export function clearEntry(opts: ClearEntryOptions): MutationResult {
  const dir = resolve(opts.dir);
  const file = join(dir, 'pack.yaml');
  if (!existsSync(file)) return { ok: false, issues: [missing()], notices: [], wrote: false };
  const doc = parseDocument(readFileSync(file, 'utf8'));
  const partsNode = doc.get('parts', true);
  if (!isSeq(partsNode)) return { ok: false, issues: [issue('shape', 'pack.yaml', 1, '', '还没有部件')], notices: [], wrote: false };
  let cleared = 0;
  for (const item of partsNode.items) {
    if (isMap(item) && item.has('entry')) {
      item.delete('entry');
      cleared += 1;
    }
  }
  const next = String(doc);
  const issues = validate(dir, next);
  if (issues.some((i) => i.severity === 'error')) return { ok: false, issues, notices: [], wrote: false };
  writeFileSync(file, next, 'utf8');
  return {
    ok: true,
    issues: [],
    notices: cleared > 0 ? [`已取消入口指南（清掉 ${cleared} 个部件的 entry）`] : ['本来就没有入口指南'],
    wrote: true,
  };
}

export interface ExplainResult {
  ok: boolean;
  issues: AuthorIssue[];
  lines: string[];
  /** 整合层的补丁，原样给 --json 与调用方；没有就是空数组 */
  patch: IntentPatch[];
}

/** 一条补丁的人类可读摘要：`目标 → 动作`。explain / edit --list 共用这一份。 */
export function describeEdit(edit: IntentPatch): string {
  const target = [edit.part, edit.file, edit.at, edit.nth ? `第 ${edit.nth} 处` : ''].filter(Boolean).join(' · ');
  const value = edit.with === null ? '删除' : `替换为 ${JSON.stringify(edit.with).slice(0, 60)}`;
  const note = edit.note ? `（${edit.note}）` : '';
  return `${target} → ${value}${note}`;
}

export function explainPack(dir: string): ExplainResult {
  const loaded = loadIntentFile(join(resolve(dir), 'pack.yaml'));
  if (loaded.issues.errors.length > 0) return { ok: false, issues: loaded.issues.errors, lines: [], patch: [] };
  const compiled = compileIntent(loaded.intent, { dir: resolve(dir), mode: 'check', line: loaded.line, file: 'pack.yaml' });
  if (compiled.issues.errors.length > 0) return { ok: false, issues: compiled.issues.errors, lines: [], patch: [] };
  const patch = loaded.intent.integration?.patch ?? [];
  const excluded = new Set((loaded.intent.integration?.exclude ?? []).map((item) => item.part));
  const lines = [`${loaded.intent.pack.name}@${loaded.intent.pack.version}`];
  const guidePart = compiled.manifest?.guide?.part;
  lines.push(`  入口指南：${guidePart ? `部件 ${guidePart}` : '编译期生成'}`);
  for (const part of compiled.parts) {
    const state = excluded.has(part.id)
      ? '（已排除，不装）'
      : part.needs && part.needs.length > 0
        ? ` → 需要 ${part.needs.join('、')}`
        : '';
    lines.push(`  ${part.id}（${part.kind}）${state}  提供 ${part.tokens.join('、')}`);
  }
  if (patch.length === 0) {
    lines.push('  没有补丁');
  } else {
    lines.push(`  补丁：${patch.length} 条`);
    patch.forEach((edit, index) => lines.push(`    ${index + 1}. ${describeEdit(edit)}`));
  }
  return { ok: true, issues: [], lines, patch };
}

/** 取 integration 块；没有就建一个空对象。 */
function ensureMap(doc: Document, key: string): YAMLMap {
  const node = doc.get(key, true);
  if (isMap(node)) return node;
  const created = doc.createNode({}) as YAMLMap;
  doc.set(key, created);
  return created;
}

/** integration 里一个键都不剩时删掉整个块：不留 `integration: {}`。 */
function dropEmptyIntegration(doc: Document): void {
  const node = doc.get('integration', true);
  if (isMap(node) && node.items.length === 0) doc.delete('integration');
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
