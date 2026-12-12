// 整包导入：把一个外部做好的包接进工作台自己的包区，源目录/源文件一律不动。
// 三种来源形态：
//   author  —— 带 pack.yaml 的作者目录，整目录复制；
//   folder  —— 普通资源文件夹，新建包骨架后按 authoring 规则识别并加入资源；
//   archive —— .phub 归档，解包后用 authoring 的 importV0 反推作者意图，
//              不能表达的部分显式回报，不静默丢。
//
// 一律复制：导入产物落在工作台包区，之后改的是副本；原始来源保持原样。

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { importV0, ingestScan, newPack, scanSources } from '@packhub/authoring';
import { unpackArchive as unpackPhub } from '@packhub/runtime';
import { unpackArchive as unpackZipRar, removeUnpacked } from './archive.ts';

export type PackSourceKind = 'author' | 'folder' | 'archive';

export interface PackPreview {
  ok: boolean;
  kind?: PackSourceKind;
  source: string;
  name: string;
  title: string;
  /** 能认出的资源数（预览只读，不写盘） */
  parts: number;
  /** .phub 反推时不能还原的作者语义，必须让用户看到 */
  refused: string[];
  differences: string[];
  issues: string[];
}

function slug(text: string): string {
  return text.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'pack';
}

function field(file: string, key: string): string {
  try {
    const hit = readFileSync(file, 'utf8').split(/\r?\n/).find((line) => line.trimStart().startsWith(`${key}:`));
    return hit ? hit.slice(hit.indexOf(':') + 1).trim().replace(/^["']|["']$/g, '') : '';
  } catch { return ''; }
}

/** 预览：只读来源，判断形态、给出名字与能认出的资源数。 */
export function previewPackImport(sourceInput: string, destRoot: string): PackPreview {
  const source = resolve(String(sourceInput ?? '').trim());
  const base: PackPreview = { ok: false, source, name: '', title: '', parts: 0, refused: [], differences: [], issues: [] };
  if (!sourceInput || !source || source === resolve('.') || !existsSync(source)) {
    base.issues.push('找不到这个路径，或路径为空');
    return base;
  }
  const stat = statSync(source);
  if (stat.isFile()) {
    if (!source.toLowerCase().endsWith('.phub')) {
      base.issues.push('单个文件只支持 .phub 归档');
      return base;
    }
    const name = slug(basename(source).replace(/\.phub$/i, ''));
    base.ok = true;
    base.kind = 'archive';
    base.name = name;
    base.title = name;
    base.differences.push('归档是已发布包；作者私有备注不在归档里，导入后要重写');
    return base;
  }
  if (existsSync(join(source, 'pack.yaml'))) {
    const name = field(join(source, 'pack.yaml'), 'name') || slug(basename(source));
    base.ok = true;
    base.kind = 'author';
    base.name = name;
    base.title = field(join(source, 'pack.yaml'), 'title') || name;
    try { base.parts = readdirSync(join(source, 'resources')).length; } catch { base.parts = 0; }
    return base;
  }
  const probes = safeScan(destRoot, source);
  base.ok = true;
  base.kind = 'folder';
  base.name = slug(basename(source));
  base.title = basename(source);
  base.parts = probes;
  if (!probes) base.issues.push('这个文件夹里没有认得出的资源，导入后会是一个空包');
  return base;
}

function safeScan(dest: string, source: string): number {
  try { return scanSources(dest, source).length; } catch { return 0; }
}

export interface PackImportResult {
  ok: boolean;
  dir: string;
  name: string;
  title: string;
  kind: PackSourceKind;
  applied: string[];
  refused: string[];
  differences: string[];
  notes: string[];
  issues: string[];
}

function result(
  ok: boolean, dir: string, preview: PackPreview, extras: Partial<PackImportResult> = {},
): PackImportResult {
  return {
    ok, dir, name: preview.name, title: preview.title,
    kind: preview.kind ?? 'folder', applied: [], refused: [], differences: [], notes: [], issues: [], ...extras,
  };
}

/** 在包区里找不冲突的目录名：同名追加 -2 / -3，绝不覆盖已有的包。 */
function freeDir(root: string, wanted: string): string {
  let candidate = join(root, wanted);
  for (let n = 2; existsSync(candidate); n += 1) candidate = join(root, `${wanted}-${n}`);
  return candidate;
}

/** 把来源复制/导入到 packsRoot 下，返回可直接打开的包目录。 */
export async function importPackInto(sourceInput: string, packsRoot: string): Promise<PackImportResult> {
  const preview = previewPackImport(sourceInput, packsRoot);
  if (!preview.ok || !preview.kind) {
    return result(false, '', preview, { issues: preview.issues.length ? preview.issues : ['来源不合法'] });
  }
  mkdirSync(packsRoot, { recursive: true });

  if (preview.kind === 'author') {
    const wanted = slug((preview.name || basename(preview.source)).split('/').pop() || 'pack');
    const dest = freeDir(packsRoot, wanted);
    try {
      cpSync(preview.source, dest, { recursive: true, errorOnExist: true });
    } catch (err) {
      return result(false, '', preview, { issues: [`复制失败：${(err as Error).message}`] });
    }
    return result(true, dest, preview, {
      differences: ['整目录复制；原来的 build/ 归档也一并带过来了'],
    });
  }

  if (preview.kind === 'archive') {
    // .phub 是 tar.gz；runtime 的 unpackArchive 走 node-tar，带路径穿越/链接过滤。
    // 解到临时目录后交给现成的 importV0 反推作者意图——能表达的映射回来，
    // 不能表达的由 refused/differences 明确回报，不静默丢。
    const { mkdtempSync, rmSync: rmTemp } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const staged = mkdtempSync(join(tmpdir(), 'packhub-import-phub-'));
    try {
      await unpackPhub(preview.source, staged);
      const reverse = importV0(staged, { write: false });
      if (!reverse.ok || !reverse.intent) {
        return result(false, '', preview, {
          refused: reverse.refused, differences: reverse.differences,
          issues: reverse.issues.map((i) => i.message),
        });
      }
      const name = reverse.intent.pack.name || `local/${preview.name}`;
      const dest = freeDir(packsRoot, slug(name.split('/').pop() || preview.name));
      const written = importV0(staged, { write: true, to: dest });
      if (!written.ok) {
        return result(false, '', preview, {
          refused: written.refused, differences: written.differences,
          issues: written.issues.map((i) => i.message),
        });
      }
      return result(true, dest, preview, {
        name, title: reverse.intent.pack.title || name,
        applied: reverse.intent.parts.map((p) => p.id).filter((id): id is string => !!id),
        refused: reverse.refused, differences: reverse.differences,
      });
    } catch (err) {
      return result(false, '', preview, { issues: [`解包失败：${(err as Error).message}`] });
    } finally {
      rmTemp(staged, { recursive: true, force: true });
    }
  }

  // folder：新建包骨架，再把认得出的资源按 authoring 规则加入。
  const wanted = slug(preview.name || basename(preview.source));
  const dest = freeDir(packsRoot, wanted);
  const created = newPack({ name: `local/${wanted}`, dir: dest });
  if (!created.ok) {
    return result(false, '', preview, { issues: created.issues.map((i) => i.message) });
  }
  const ingested = ingestScan({ dir: dest, source: preview.source, apply: true });
  return result(ingested.ok, ingested.ok ? dest : '', preview, {
    name: `local/${wanted}`,
    applied: ingested.applied ?? [],
    issues: (ingested.issues ?? []).filter((i) => i.severity === 'error').map((i) => i.message),
  });
}

/**
 * 拖拽进来的归档，先安全地摊平到临时目录，再找出真正的"作者包根"。
 * 常见的两种外形都会认：pack.yaml 直接在根，或外面套了一层同名目录
 * （例如 agent-review-suite-0.1.0.zip 解开是 agent-review-suite/pack.yaml）。
 * 找不到 pack.yaml 就返回解包根，交给 folder 分支兜底，不让拖拽白费。
 */
export function locatePackRoot(dir: string): string {
  if (existsSync(join(dir, 'pack.yaml'))) return dir;
  try {
    const subs = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
    const only = subs.length === 1 ? subs[0] : undefined;
    if (only) {
      const candidate = join(dir, only.name);
      if (existsSync(join(candidate, 'pack.yaml'))) return candidate;
    }
  } catch { /* 读不到就按根目录兜底 */ }
  return dir;
}

/**
 * 归档整包导入：.zip / .rar 先解包并定位作者包根，再整目录复制进包区；
 * .phub 走既有的反推分支。一律返回可直接打开的包目录，源归档一律不动。
 */
export async function importArchiveInto(
  data: Uint8Array, filename: string, packsRoot: string,
): Promise<PackImportResult> {
  const lower = basename(String(filename || '')).toLowerCase();
  if (lower.endsWith('.phub')) {
    const stage = mkdtempSync(join(tmpdir(), 'packhub-drop-phub-'));
    try {
      const file = join(stage, basename(String(filename)));
      writeFileSync(file, data);
      return await importPackInto(file, packsRoot);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  let unpacked;
  try {
    unpacked = await unpackZipRar(data, filename);
  } catch (err) {
    const empty: PackPreview = { ok: false, source: filename, name: '', title: '', parts: 0, refused: [], differences: [], issues: [] };
    return result(false, '', empty, { issues: [`解包失败：${(err as Error).message}`] });
  }
  try {
    const root = locatePackRoot(unpacked.dir);
    const imported = await importPackInto(root, packsRoot);
    if (unpacked.notes.length) imported.notes.push(...unpacked.notes.map((n) => `解包：${n}`));
    return imported;
  } finally {
    removeUnpacked(unpacked.dir);
  }
}

/* ------------------------------------------------------------------ *
 * 暂存（stage）：拖拽进来的内容先安全落到一个临时目录，给出预览；
 * 用户点「导入并打开」时再凭暂存 token 走真正的 import。这样「先识别、
 * 再导入」的面板交互与一次性拖入直接导入可以共用同一套落盘/定位逻辑。
 * ------------------------------------------------------------------ */

const MAX_STAGE_BYTES = 20 * 1024 * 1024;
const MAX_STAGE_FILES = 400;

export interface StagedPack {
  /** 临时根，取消/提交后清理 */
  dir: string;
  /** 真正的包根（可能比 dir 深一层） */
  root: string;
  preview: PackPreview;
}

function safeRelative(raw: string): string | undefined {
  const name = String(raw || '').replace(/\\/g, '/');
  if (!name || name.endsWith('/') || name.includes('\0')) return undefined;
  if (/^[a-zA-Z]:/.test(name) || name.startsWith('/')) return undefined;
  const parts = name.split('/');
  if (parts.some((p) => p === '..' || p === '.' || p === '')) return undefined;
  return parts.join('/');
}

function within(root: string, file: string): boolean {
  const rel = relative(root, file);
  return rel !== '' && !isAbsolute(rel) && !rel.startsWith('..') && !rel.startsWith(sep);
}

/**
 * 把拖进来的内容落到临时目录并返回预览，不写工作台包区。
 * - files（拖文件夹）：逐文件按相对路径落盘，做穿越/大小/数量校验；
 * - data（单个 zip/rar/phub）：解包后定位包根。
 * 调用方负责在取消/提交/超时后 rmSync(dir) 清理。
 */
export async function stageDroppedPack(payload: {
  name?: string;
  data?: string;
  files?: { path: string; data: string }[];
}, packsRoot: string): Promise<StagedPack> {
  const files = Array.isArray(payload.files) ? payload.files : [];
  const name = String(payload.name ?? '');
  const dir = mkdtempSync(join(tmpdir(), 'packhub-stage-'));

  try {
    let root: string;
    if (files.length) {
      if (files.length > MAX_STAGE_FILES) throw new Error(`文件数超过 ${MAX_STAGE_FILES} 个上限，文件夹请改用「选择位置」`);
      let total = 0;
      for (const file of files) {
        const rel = safeRelative(String(file?.path ?? ''));
        if (!rel) throw new Error(`不安全的相对路径：${file?.path}`);
        let bytes: Uint8Array;
        try {
          const buf = Buffer.from(String(file?.data ?? ''), 'base64');
          bytes = new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
        } catch { throw new Error(`文件内容不是有效的 base64：${rel}`); }
        total += bytes.length;
        if (total > MAX_STAGE_BYTES) throw new Error('文件夹内容超过 20 MB 上限，请改用「选择位置」');
        const target = resolve(dir, rel);
        if (!within(dir, target)) throw new Error(`越界路径：${rel}`);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      }
      root = locatePackRoot(dir);
    } else {
      const raw = String(payload.data ?? '');
      if (!raw) throw new Error('没有收到文件内容');
      if (!/\.(zip|rar|phub)$/i.test(name)) throw new Error('拖拽只支持 .zip / .rar / .phub 或整个文件夹');
      let buf: Buffer;
      try { buf = Buffer.from(raw, 'base64'); } catch { throw new Error('文件内容不是有效的 base64'); }
      const data = new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
      if (/\.phub$/i.test(name)) {
        writeFileSync(join(dir, basename(name)), data);
        root = dir;
      } else {
        const unpacked = await unpackZipRar(data, name);
        // 解包结果已经在 dir 之外；把内容并入 dir，统一由一个 dir 负责清理。
        for (const file of unpacked.files) {
          const rel = relative(unpacked.dir, file);
          const target = resolve(dir, rel);
          if (!within(dir, target)) continue;
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, new Uint8Array(readFileSync(file)));
        }
        removeUnpacked(unpacked.dir);
        root = locatePackRoot(dir);
      }
    }
    const preview = previewPackImport(root, packsRoot);
    if (!preview.ok && !preview.issues.length) preview.issues.push('没有识别得出可导入的包');
    return { dir, root, preview };
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

/** 把暂存包提交为工作台包区里的真正副本（不删除暂存目录，由调用方清理）。 */
export async function commitStagedPack(root: string, packsRoot: string): Promise<PackImportResult> {
  return importPackInto(root, packsRoot);
}

