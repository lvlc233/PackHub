// compare-v0：v0 包 vs（作者的意图，或从它导入的意图）。比对资源、接线与落点。

import { loadPack, planFor, validateGraph, type Manifest, type PackContext } from '@packhub/kernel';
import { loadIntentFile } from './intent.ts';
import { compileIntent } from './compile.ts';
import { importV0 } from './import.ts';
import type { AuthorIssue } from './errors.ts';

export interface CompareResult {
  ok: boolean;
  issues: AuthorIssue[];
  differences: string[];
}

/**
 * @param v0Dir 旧 v0 包目录
 * @param authorDir 作者的意图目录；不传则用"从 v0 导入的意图"（自洽检查）
 */
export function compareV0(v0Dir: string, authorDir?: string): CompareResult {
  const original = loadPack(v0Dir);
  const errors = original.issues.filter((i) => i.severity === 'error');
  if (errors.length > 0 || !original.manifest) {
    return { ok: false, differences: [], issues: errors.map((i) => issue(`${i.code}: ${i.message}`)) };
  }

  const compiled = authorDir ? compileAuthor(authorDir) : compileImported(v0Dir);
  if ('issues' in compiled) return { ok: false, differences: [], issues: compiled.issues };
  const next = compiled.manifest;
  const differences: string[] = [];

  const originalResources = new Map(original.manifest.resources.map((r) => [r.id, r]));
  const nextResources = new Map(next.resources.map((r) => [r.id, r]));
  for (const id of new Set([...originalResources.keys(), ...nextResources.keys()])) {
    const a = originalResources.get(id);
    const b = nextResources.get(id);
    if (!a) {
      differences.push(`多出部件：${id}`);
      continue;
    }
    if (!b) {
      differences.push(`少了部件：${id}`);
      continue;
    }
    if (a.type !== b.type) differences.push(`部件 ${id} 类型变了：${a.type} → ${b.type}`);
    if (a.source !== b.source) differences.push(`部件 ${id} 来源变了：${a.source} → ${b.source}`);
    if (!sameSet(a.needs, b.needs)) differences.push(`部件 ${id} 的连线变了：${(a.needs ?? []).join(',')} → ${(b.needs ?? []).join(',')}`);
    if (!sameSet(a.provides, b.provides)) differences.push(`部件 ${id} 的能力变了：${(a.provides ?? []).join(',')} → ${(b.provides ?? []).join(',')}`);
  }

  const originalTargets = flatTargets(original);
  const nextTargets = flatTargets({ dir: authorDir ?? v0Dir, manifest: next, graph: validateGraph(next).graph, issues: [] });
  for (const target of nextTargets) if (!originalTargets.has(target)) differences.push(`新计划多写：${target}`);
  for (const target of originalTargets) if (!nextTargets.has(target)) differences.push(`新计划少写：${target}`);

  return { ok: differences.length === 0, differences, issues: [] };
}

function compileAuthor(dir: string): { manifest: Manifest } | { issues: AuthorIssue[] } {
  const loaded = loadIntentFile(`${dir.replace(/[\\/]+$/, '')}/pack.yaml`);
  if (loaded.issues.errors.length > 0) return { issues: loaded.issues.errors };
  const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line, file: 'pack.yaml' });
  if (compiled.issues.errors.length > 0) return { issues: compiled.issues.errors };
  return { manifest: compiled.manifest! };
}

function compileImported(v0Dir: string): { manifest: Manifest } | { issues: AuthorIssue[] } {
  const imported = importV0(v0Dir, { write: false });
  if (!imported.ok || !imported.intent) return { issues: imported.issues };
  const compiled = compileIntent(imported.intent, { dir: v0Dir, mode: 'check', line: () => 1, file: 'pack.yaml' });
  if (compiled.issues.errors.length > 0) return { issues: compiled.issues.errors };
  return { manifest: compiled.manifest! };
}

function flatTargets(ctx: PackContext): Set<string> {
  const planned = planFor(ctx, {});
  const targets = new Set<string>();
  for (const action of planned.plan?.actions ?? []) {
    // 入口指南是作者管线新加的产物（v0 包可能根本没有），不算「落点变了」。
    if ('resource' in action && action.resource === 'guide') continue;
    const from = 'from' in action && typeof action.from === 'string' ? action.from : '';
    const to = 'to' in action && typeof action.to === 'string' ? action.to : '';
    if (to) targets.add(`${action.op}:${to}`);
    else if (from) targets.add(`${action.op}:${from}`);
    else targets.add(`${action.op}:${'path' in action && typeof action.path === 'string' ? action.path : ''}`);
  }
  return targets;
}

function sameSet(a: string[] | undefined, b: string[] | undefined): boolean {
  const left = [...new Set(a ?? [])].sort();
  const right = [...new Set(b ?? [])].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function issue(message: string): AuthorIssue {
  return { code: 'compare', file: 'packhub.yaml', line: 1, field: '', message, severity: 'error' };
}
