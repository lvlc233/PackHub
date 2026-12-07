// diff：当前意图 vs 上次 build 的部件/接线；不做 git（--since 留给 G4）。

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadIntentFile } from './intent.ts';
import { compileIntent } from './compile.ts';
import type { AuthorIssue } from './errors.ts';

export interface DiffResult {
  ok: boolean;
  issues: AuthorIssue[];
  parts: { added: string[]; removed: string[] };
  wiring: { added: string[]; removed: string[] };
  targets: { added: string[]; removed: string[] };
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
    };
  }
  const stamp = JSON.parse(readFileSync(stampPath, 'utf8')) as { parts?: { id: string; needs: string[] }[] };
  const previous = new Map((stamp.parts ?? []).map((p) => [p.id, p]));
  const loaded = loadIntentFile(join(root, 'pack.yaml'));
  if (loaded.issues.errors.length > 0) return { ok: false, issues: loaded.issues.errors, parts: { added: [], removed: [] }, wiring: { added: [], removed: [] }, targets: { added: [], removed: [] } };
  const compiled = compileIntent(loaded.intent, { dir: root, mode: 'check', line: loaded.line, file: 'pack.yaml' });
  if (compiled.issues.errors.length > 0) return { ok: false, issues: compiled.issues.errors, parts: { added: [], removed: [] }, wiring: { added: [], removed: [] }, targets: { added: [], removed: [] } };

  const current = new Map(compiled.parts.map((p) => [p.id, p]));
  const parts = {
    added: [...current.keys()].filter((id) => !previous.has(id)),
    removed: [...previous.keys()].filter((id) => !current.has(id)),
  };
  const oldWiring = new Set<string>();
  for (const part of previous.values()) for (const need of part.needs ?? []) oldWiring.add(`${need} → ${part.id}`);
  const newWiring = new Set<string>();
  for (const part of compiled.parts.values()) for (const need of part.needs ?? []) newWiring.add(`${need} → ${part.id}`);
  return {
    ok: true,
    issues: [],
    parts,
    wiring: {
      added: [...newWiring].filter((edge) => !oldWiring.has(edge)),
      removed: [...oldWiring].filter((edge) => !newWiring.has(edge)),
    },
    targets: { added: [], removed: [] },
  };
}
