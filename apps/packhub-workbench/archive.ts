// 压缩包入口：把用户拖进来的 ZIP / RAR 解到临时目录，交给 @packhub/authoring 的 scanSources 识别。
// 这里只做「安全地摊平」，不定义资源类型：判定规则仍然只有 authoring 一份。

import { mkdtempSync, mkdirSync, readFileSync, readdirSync as readDir, rmSync as rmDir, statSync as statDir, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { unzipSync } from 'fflate';
import { createExtractorFromData } from 'node-unrar-js';

export interface UnpackedArchive {
  dir: string;
  files: string[];
  /** 解包过程中的非致命提示（跳过了什么） */
  notes: string[];
}

const MAX_ARCHIVE_BYTES = 20 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 40 * 1024 * 1024;
const MAX_ENTRIES = 400;

function safeName(raw: string): string | undefined {
  // 统一分隔符后逐段校验：拒绝盘符、绝对路径、向上穿越、空段。
  const name = String(raw || '').replace(/\\/g, '/');
  if (!name || name.endsWith('/') || name.includes('\0')) return undefined;
  if (/^[a-zA-Z]:/.test(name) || name.startsWith('/') || name.startsWith('//')) return undefined;
  const parts = name.split('/');
  if (parts.some((p) => p === '..' || p === '.' || p === '')) return undefined;
  return parts.join('/');
}

function within(root: string, file: string): boolean {
  const rel = relative(root, file);
  return rel !== '' && !isAbsolute(rel) && !rel.startsWith('..') && !rel.startsWith(sep);
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(data.length);
  copy.set(data);
  return copy.buffer;
}

/**
 * 找 unrar 的 wasm。工作台 server 被 esbuild 打成 CJS，import.meta.url 在 bundle 里是 undefined，
 * createRequire(undefined) 会报 "filename must be ... undefined"；此时用启动脚本注入的绝对路径。
 * 独立跑 .ts（测试/探测）没有环境变量，回退到 import.meta.url 锚点。
 */
function resolveWasmPath(): string {
  const injected = process.env.PACKHUB_UNRAR_WASM;
  if (injected) return injected;
  const url = (import.meta as ImportMeta | undefined)?.url;
  if (!url) throw new Error('无法确定 unrar wasm 路径：请在 PACKHUB_UNRAR_WASM 指定');
  return createRequire(url).resolve('node-unrar-js/esm/js/unrar.wasm');
}

/** 解 ZIP：fflate 一次解完再逐条校验落点，避免 zip-slip。 */
async function unpackZip(data: Uint8Array, root: string, notes: string[]): Promise<void> {
  const entries = unzipSync(data, { filter: (f) => !f.name.endsWith('/') });
  let total = 0;
  for (const [raw, content] of Object.entries(entries)) {
    const name = safeName(raw);
    if (!name) { notes.push(`跳过不安全路径：${raw}`); continue; }
    total += content.length;
    if (total > MAX_UNPACKED_BYTES) throw new Error('解压后内容超过 40 MB 上限');
    if (Object.keys(entries).length > MAX_ENTRIES) throw new Error('压缩包条目超过 400 个上限');
    const target = resolve(root, name);
    if (!within(root, target)) { notes.push(`跳过越界路径：${raw}`); continue; }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

/** 解 RAR：wasm Extract 里的 generator 逐条取，fileNameTransform 不用——自己校验更可控。 */
async function unpackRar(data: Uint8Array, root: string, notes: string[]): Promise<void> {
  // 显式给 wasm：从任意 cwd 启动、或 server 被打包成 CJS 时，wasm 自动定位都会失败。
  const wasmBinary = toArrayBuffer(new Uint8Array(readFileSync(resolveWasmPath())));
  const extractor = await createExtractorFromData({ data: toArrayBuffer(data), wasmBinary });
  const headers = [...extractor.getFileList().fileHeaders];
  if (headers.length > MAX_ENTRIES) throw new Error('压缩包条目超过 400 个上限');
  const extracted = extractor.extract({ files: headers.filter((h) => !h.flags.directory).map((h) => h.name) });
  let total = 0;
  for (const file of extracted.files) {
    const name = safeName(file.fileHeader.name);
    if (!name) { notes.push(`跳过不安全路径：${file.fileHeader.name}`); continue; }
    if (file.fileHeader.flags.encrypted) { notes.push(`跳过加密文件：${file.fileHeader.name}`); continue; }
    const content = file.extraction;
    if (!content) { notes.push(`跳过读不出的文件：${file.fileHeader.name}`); continue; }
    total += content.length;
    if (total > MAX_UNPACKED_BYTES) throw new Error('解压后内容超过 40 MB 上限');
    const target = resolve(root, name);
    if (!within(root, target)) { notes.push(`跳过越界路径：${file.fileHeader.name}`); continue; }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

/** 解到系统临时目录；调用方负责在预览取消或导入完成后 removeUnpacked()。 */
export async function unpackArchive(data: Uint8Array, filename: string): Promise<UnpackedArchive> {
  if (!data.length) throw new Error('压缩包是空的');
  if (data.length > MAX_ARCHIVE_BYTES) throw new Error('压缩包超过 20 MB 上限');
  const kind = ext(filename);
  if (!kind) throw new Error('只支持 .zip 与 .rar 压缩包');
  const root = mkdtempSync(join(tmpdir(), 'packhub-archive-'));
  const notes: string[] = [];
  try {
    if (kind === 'zip') await unpackZip(data, root, notes);
    else await unpackRar(data, root, notes);
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readDir(dir)) {
        const full = join(dir, entry);
        if (statDir(full).isDirectory()) walk(full);
        else files.push(full);
      }
    };
    walk(root);
    if (!files.length) throw new Error('压缩包里没有可用文件');
    return { dir: root, files, notes };
  } catch (err) {
    rmDir(root, { recursive: true, force: true });
    throw err;
  }
}

function ext(name: string): 'zip' | 'rar' | undefined {
  const lower = basename(String(name || '')).toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.rar')) return 'rar';
  return undefined;
}

/** 清理解包临时目录；防呆拒绝删临时根本身。 */
export function removeUnpacked(dir: string): void {
  const root = resolve(dir);
  if (root === tmpdir() || root === resolve('/')) return;
  rmDir(root, { recursive: true, force: true });
}
