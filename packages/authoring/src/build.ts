// 编译产物 → v0 包目录（+ 锁）。build 与 check 共用 materialize，保证"检查的就是要发的"。

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { loadPack, type Manifest } from '@packhub/kernel';
import { lockPack, packArchive } from '@packhub/runtime';
import { loadIntentFile } from './intent.ts';
import { compileIntent } from './compile.ts';
import type { AuthorIssue } from './errors.ts';
import type { IntentPart } from './types.ts';

export interface MaterializeOptions {
  dir: string;
  /** 远程来源在 build 期取回并现算摘要 */
  fetch?: boolean;
  /** 写到哪；缺省 <dir>/build/v0 */
  outDir?: string;
}

export interface MaterializeResult {
  ok: boolean;
  issues: AuthorIssue[];
  notices: string[];
  /** 生成的 v0 包目录 */
  v0Dir?: string;
  manifest?: Manifest;
  intentHash?: string;
  manifestHash?: string;
  lockHash?: string;
  version?: string;
  parts?: { id: string; needs: string[] }[];
}

export interface BuildResult extends MaterializeResult {
  artifact?: string;
  stamp?: BuildStamp;
}

export interface BuildStamp {
  apiVersion: 'packhub.dev/build-stamp/v0';
  intentHash: string;
  manifestHash: string;
  lockHash: string;
  version: string;
  files: string[];
  parts: { id: string; needs: string[] }[];
}

export function hashText(text: string): string {
  return `sha256-${createHash('sha256').update(text).digest('base64')}`;
}

/** 读意图、编译、复制本地来源、算锁；只写 v0 目录，不写 stamp / 归档。 */
export async function materialize(opts: MaterializeOptions): Promise<MaterializeResult> {
  const dir = resolve(opts.dir);
  const intentPath = join(dir, 'pack.yaml');
  if (!existsSync(intentPath)) {
    return { ok: false, issues: [missingIntent(intentPath)], notices: [] };
  }
  const raw = readFileSync(intentPath, 'utf8');
  const loaded = loadIntentFile(intentPath);
  const loadIssues = loaded.issues.items;
  if (loadIssues.some((i) => i.severity === 'error')) {
    return { ok: false, issues: loadIssues, notices: [] };
  }

  const parts: IntentPart[] = structuredClone(loaded.intent.parts);
  if (opts.fetch) {
    const integrities = await fetchIntegrities(parts);
    integrities.forEach((value, index) => {
      if (value && parts[index]) parts[index]!.integrity = value;
    });
  }

  const compiled = compileIntent({ ...loaded.intent, parts }, {
    dir,
    mode: 'build',
    ...(opts.fetch ? { fetch: true } : {}),
    line: loaded.line,
    file: 'pack.yaml',
  });
  const issues = [...loadIssues, ...compiled.issues.items];
  if (issues.some((i) => i.severity === 'error')) {
    return { ok: false, issues, notices: compiled.notices };
  }
  const manifest = compiled.manifest!;
  const intentHash = hashText(raw);

  const v0Dir = resolve(opts.outDir ?? join(dir, 'build', 'v0'));
  rmSync(v0Dir, { recursive: true, force: true });
  mkdirSync(v0Dir, { recursive: true });

  const manifestText = stringifyYaml(manifest, { lineWidth: 0 });
  writeFileSync(join(v0Dir, 'packhub.yaml'), manifestText, 'utf8');

  const files: string[] = ['packhub.yaml'];
  for (const part of compiled.installed) {
    if (!part.from.startsWith('./')) continue;
    const abs = resolve(dir, part.from);
    const rel = relative(dir, abs).split(sep).join('/');
    if (rel.startsWith('..') || rel === '' || rel === '.') {
      return {
        ok: false,
        issues: [{ code: 'source', file: 'pack.yaml', line: 1, field: 'from', message: `来源必须在本包目录内：${part.from}`, severity: 'error' }],
        notices: compiled.notices,
      };
    }
    const to = join(v0Dir, rel);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(abs, to, { recursive: true });
    files.push(rel);
  }

  // 用 v0 目录本身算锁：与 pal install 读的是同一份
  const ctx = loadPack(v0Dir);
  const ctxErrors = ctx.issues.filter((i) => i.severity === 'error');
  if (ctxErrors.length > 0) {
    return {
      ok: false,
      issues: ctxErrors.map((i) => ({
        code: i.code, file: 'build/v0/packhub.yaml', line: 1, field: '', message: i.message, severity: 'error' as const,
      })),
      notices: compiled.notices,
    };
  }
  let locked;
  try {
    locked = await lockPack(ctx, {});
  } catch (err) {
    return { ok: false, issues: [{ code: 'lock', file: 'pack.yaml', line: 1, field: '', message: `算锁失败：${(err as Error).message}`, severity: 'error' }], notices: compiled.notices };
  }
  const lock = structuredClone(locked.lock);
  for (const entry of lock.resolved ?? []) entry.resolvedAt = '1970-01-01T00:00:00.000Z';
  const lockText = `${JSON.stringify(lock, null, 2)}\n`;
  writeFileSync(join(v0Dir, 'packhub.lock.json'), lockText, 'utf8');
  files.push('packhub.lock.json');

  return {
    ok: true,
    issues: [],
    notices: compiled.notices,
    v0Dir,
    manifest,
    intentHash,
    manifestHash: hashText(manifestText),
    lockHash: hashText(lockText),
    version: manifest.metadata.version,
    parts: compiled.installed.map((p) => ({ id: p.id, needs: p.needs ?? [] })),
  };
}

/** materialize + stamp + 归档。归档名 <owner>-<name>-<version>.phub。 */
export async function build(opts: MaterializeOptions & { reference?: boolean }): Promise<BuildResult> {
  const dir = resolve(opts.dir);
  const result = await materialize({ ...opts, outDir: join(dir, 'build', 'v0') });
  if (!result.ok || !result.v0Dir || !result.manifest) return result;

  const stamp: BuildStamp = {
    apiVersion: 'packhub.dev/build-stamp/v0',
    intentHash: result.intentHash!,
    manifestHash: result.manifestHash!,
    lockHash: result.lockHash!,
    version: result.manifest.metadata.version,
    files: ['packhub.yaml', 'packhub.lock.json'],
    parts: result.parts ?? [],
  };
  writeFileSync(join(dir, 'build', 'stamp.json'), `${JSON.stringify(stamp, null, 2)}\n`, 'utf8');

  const artifact = join(dir, 'build', `${result.manifest.metadata.name.replace('/', '-')}-${result.manifest.metadata.version}.phub`);
  await packArchive(result.v0Dir, { out: artifact, ...(opts.reference ? { vendored: false } : {}) });
  return { ...result, artifact, stamp };
}

/** 临时 v0 目录（check 用）：调用方负责 cleanup。 */
export async function materializeTemp(opts: Omit<MaterializeOptions, 'outDir'>): Promise<{
  result: MaterializeResult;
  cleanup: () => void;
}> {
  const work = mkdtempSync(join(tmpdir(), 'packhub-author-'));
  const result = await materialize({ ...opts, outDir: join(work, 'v0') });
  return { result, cleanup: () => rmSync(work, { recursive: true, force: true }) };
}

function missingIntent(path: string): AuthorIssue {
  return { code: 'manifest-missing', file: path, line: 1, field: '', message: `没有 pack.yaml：${path}（先跑 packhub new）`, severity: 'error' };
}

async function fetchIntegrities(parts: IntentPart[]): Promise<(string | undefined)[]> {
  const out: (string | undefined)[] = [];
  for (const part of parts) {
    if (!part.from.startsWith('https://') || part.integrity) {
      out.push(undefined);
      continue;
    }
    const res = await fetch(part.from);
    if (!res.ok) throw new Error(`取不回 ${part.from}：HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    out.push(`sha256-${createHash('sha256').update(buf).digest('base64')}`);
  }
  return out;
}
