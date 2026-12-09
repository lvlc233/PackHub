// diff：当前意图 vs 上次 build 的部件/接线/补丁；不做 git（--since 留给 G4）。

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { loadIntentFile } from './intent.ts';
import { compileIntent } from './compile.ts';
import type { AuthorIssue } from './errors.ts';
import type { IntentPatch } from './types.ts';

export interface DiffResult {
  ok: boolean;
  issues: AuthorIssue[];
  parts: { added: string[]; removed: string[] };
  wiring: { added: string[]; removed: string[] };
  targets: { added: string[]; removed: string[] };
  /** 补丁的差异：added / removed / changed 都是人类可读摘要，空数组表示这类没变 */
  patch: { added: string[]; removed: string[]; changed: string[] };
}

function emptyPatch(): DiffResult['patch'] {
  return { added: [], removed: [], changed: [] };
}

export function diffPack(dir: string): DiffResult {
  const root = resolve(dir);
  const stampPath = join(root, 'build', 'stamp.json');
  if (!existsSync(stampPath)) {
    return {
      ok: false,
      issues: [{ code: 'build-missing', file: 'pack.yaml', line: 1, field: '', message: '没有 build/stamp.json，先跑 packhub build', severity: 'error' }],
      parts: { added: [], removed: [] },
      wiring: { added: [], removed: [] },
      targets: { added: [], removed: [] },
      patch: emptyPatch(),
    };
  }
  const stamp = JSON.parse(readFileSync(stampPath, 'utf8')) as { parts?: { id: string; needs: string[] }[] };
  const previous = new Map((stamp.parts ?? []).map((p) => [p.id, p]));
  const loaded = loadIntentFile(join(root, 'pack.yaml'));
  if (loaded.issues.errors.length > 0) return { ok: false, issues: loaded.issues.errors, parts: { added: [], removed: [] }, wiring: { added: [], removed: [] }, targets: { added: [], removed: [] }, patch: emptyPatch() };
  const compiled = compileIntent(loaded.intent, { dir: root, mode: 'check', line: loaded.line, file: 'pack.yaml' });
  if (compiled.issues.errors.length > 0) return { ok: false, issues: compiled.issues.errors, parts: { added: [], removed: [] }, wiring: { added: [], removed: [] }, targets: { added: [], removed: [] }, patch: emptyPatch() };

  // 只比「装了的」部件：被排除的不算新增，也不算少了。
  const current = new Map(compiled.installed.map((p) => [p.id, p]));
  const parts = {
    added: [...current.keys()].filter((id) => !previous.has(id)),
    removed: [...previous.keys()].filter((id) => !current.has(id)),
  };
  const oldWiring = new Set<string>();
  for (const part of previous.values()) for (const need of part.needs ?? []) oldWiring.add(`${need} → ${part.id}`);
  const newWiring = new Set<string>();
  for (const part of compiled.installed.values()) for (const need of part.needs ?? []) newWiring.add(`${need} → ${part.id}`);
  return {
    ok: true,
    issues: [],
    parts,
    wiring: {
      added: [...newWiring].filter((edge) => !oldWiring.has(edge)),
      removed: [...oldWiring].filter((edge) => !newWiring.has(edge)),
    },
    targets: { added: [], removed: [] },
    patch: diffPatch(previousModify(root), loaded.intent.integration?.patch ?? []),
  };
}

/**
 * 上次 build 的 v0 清单里的 modify。build/v0 不在（旧 build 或已删）时按空算：
 * 那样当前补丁会显示成「新增」，不会让 diff 整个失败——diff 的主判据仍是 stamp。
 */
function previousModify(root: string): Record<string, unknown>[] {
  const manifestPath = join(root, 'build', 'v0', 'packhub.yaml');
  if (!existsSync(manifestPath)) return [];
  try {
    const doc = parse(readFileSync(manifestPath, 'utf8')) as { modify?: unknown } | null;
    return Array.isArray(doc?.modify)
      ? doc.modify.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      : [];
  } catch {
    return [];
  }
}

/** 一条补丁的定位键：part/resource + file + at + nth。where 与 with 算「改动」，不算新对象。 */
function editKey(part: string, file: unknown, at: unknown, nth: unknown): string {
  return [
    part,
    typeof file === 'string' ? file : '',
    typeof at === 'string' ? at : '',
    typeof nth === 'number' ? String(nth) : '',
  ].join('\u0000');
}

function targetLabel(part: string, file: unknown, at: unknown, nth: unknown): string {
  return [part, typeof file === 'string' ? file : '', typeof at === 'string' ? at : '', typeof nth === 'number' ? `第 ${nth} 处` : '']
    .filter(Boolean)
    .join(' · ');
}

function valueLabel(value: unknown): string {
  if (value === null) return '删除';
  if (typeof value === 'string') return `替换为 ${JSON.stringify(value).slice(0, 60)}`;
  return `并参数 ${JSON.stringify(value)}`;
}

function signature(where: unknown, withValue: unknown): string {
  return JSON.stringify([typeof where === 'string' ? where : 'replace', withValue]);
}

interface EditEntry {
  /** 定位的人类可读写法（part · file · at · 第 n 处） */
  place: string;
  /** 定位键：同一 target 上的多条补丁共享它 */
  target: string;
  /** 动作签名（where + with），用来区分「同一目标的哪一条」 */
  sig: string;
  /** `目标 → 动作` 的整行摘要 */
  label: string;
  /** 只取动作部分，给 changed 行用 */
  value: string;
}

function entryOf(place: string, target: string, sig: string, value: string): EditEntry {
  return { place, target, sig, value, label: `${place} → ${value}` };
}

/**
 * 多集合对比：同一目标上的重复补丁按条数计数（不会被 Map 吃掉）。
 * 定位相同、签名不同的配对算「改动」，多出来的算新增 / 删除。
 */
function diffPatch(previous: Record<string, unknown>[], current: IntentPatch[]): DiffResult['patch'] {
  const oldEntries: EditEntry[] = [];
  for (const item of previous) {
    const part = String(item.resource ?? '');
    if (!part) continue;
    const place = targetLabel(part, item.file, item.at, item.nth);
    oldEntries.push(entryOf(place, editKey(part, item.file, item.at, item.nth), signature(item.where, item.with), valueLabel(item.with)));
  }
  const newEntries: EditEntry[] = current.map((edit) => {
    const place = targetLabel(edit.part, edit.file, edit.at, edit.nth);
    return entryOf(place, editKey(edit.part, edit.file, edit.at, edit.nth), signature(edit.where, edit.with), valueLabel(edit.with));
  });

  const pairKey = (entry: EditEntry): string => `${entry.target}\u0001${entry.sig}`;
  const oldPool = new Map<string, number>();
  for (const entry of oldEntries) oldPool.set(pairKey(entry), (oldPool.get(pairKey(entry)) ?? 0) + 1);
  const newPool = new Map<string, number>();
  for (const entry of newEntries) newPool.set(pairKey(entry), (newPool.get(pairKey(entry)) ?? 0) + 1);

  const extraNew: EditEntry[] = [];
  for (const entry of newEntries) {
    const left = oldPool.get(pairKey(entry)) ?? 0;
    if (left > 0) oldPool.set(pairKey(entry), left - 1);
    else extraNew.push(entry);
  }
  const extraOld: EditEntry[] = [];
  for (const entry of oldEntries) {
    const left = newPool.get(pairKey(entry)) ?? 0;
    if (left > 0) newPool.set(pairKey(entry), left - 1);
    else extraOld.push(entry);
  }

  // 同一目标上「只在旧里」和「只在新里」的条目两两配对 → 改动；剩下的算新增 / 删除。
  const removedByTarget = new Map<string, EditEntry[]>();
  for (const entry of extraOld) {
    const bucket = removedByTarget.get(entry.target);
    if (bucket) bucket.push(entry);
    else removedByTarget.set(entry.target, [entry]);
  }
  const added: string[] = [];
  const changed: string[] = [];
  const addedByTarget = new Map<string, EditEntry[]>();
  for (const entry of extraNew) {
    const bucket = addedByTarget.get(entry.target);
    if (bucket) bucket.push(entry);
    else addedByTarget.set(entry.target, [entry]);
  }
  for (const [target, entries] of addedByTarget) {
    const oldBucket = removedByTarget.get(target) ?? [];
    const pairs = Math.min(entries.length, oldBucket.length);
    if (pairs > 0) {
      changed.push(`${entries[0]!.place}：${oldBucket.slice(0, pairs).map((e) => e.value).join(' / ')} → ${entries.slice(0, pairs).map((e) => e.value).join(' / ')}`);
    }
    for (const entry of entries.slice(pairs)) added.push(entry.label);
    removedByTarget.set(target, oldBucket.slice(pairs));
  }
  const removed: string[] = [];
  for (const entries of removedByTarget.values()) for (const entry of entries) removed.push(entry.label);
  return { added, removed, changed };
}
