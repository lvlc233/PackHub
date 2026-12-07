// PackHub Workbench · 本机服务（从零新写）
// 浏览器只做展示与编辑；导入 / 预览 / 检查 / 构建都调 @packhub/authoring 的真实实现。
// 运行：pnpm workbench <pack-dir>（先 esbuild 打包到 dist/workbench/server.mjs）

import { createServer } from 'node:http';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import {
  addPart,
  build,
  checkPack,
  compileIntent,
  editPart,
  ingest,
  loadIntentFile,
  planIntent,
  removeEdit,
  shipPack,
  wirePart,
  type AuthorIssue,
} from '../../packages/authoring/src/index.ts';

const ROOT = process.cwd();
const APP_DIR = join(ROOT, 'apps', 'packhub-workbench', 'app');
const packDir = resolve(process.argv[2] ?? join(ROOT, 'tmp', 'workbench-pack'));
const PORT = Number(process.env.WORKBENCH_PORT ?? 0);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(res: import('node:http').ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}
function sendText(res: import('node:http').ServerResponse, status: number, text: string, type = 'text/plain; charset=utf-8'): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(text);
}
function readBody(req: import('node:http').IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody, reject) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; if (raw.length > 2_000_000) reject(new Error('请求太大')); });
    req.on('end', () => {
      try { resolveBody(raw ? JSON.parse(raw) as Record<string, unknown> : {}); }
      catch (err) { reject(new Error(`请求不是 JSON：${(err as Error).message}`)); }
    });
    req.on('error', reject);
  });
}

const TEXT_EXT = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.mjs', '.cjs', '.js', '.py', '.sh', '.ps1', '.toml', '.cfg', '.ini']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'build', '.packhub']);

function walkFiles(dir: string, base = dir, depth = 0): { path: string; text: string }[] {
  if (depth > 6 || !existsSync(dir)) return [];
  const out: { path: string; text: string }[] = [];
  for (const entry of readdirSync(dir).sort()) {
    if (entry.startsWith('.') || SKIP_DIRS.has(entry)) continue;
    const abs = join(dir, entry);
    const stat = statSync(abs);
    if (stat.isDirectory()) { out.push(...walkFiles(abs, base, depth + 1)); continue; }
    if (!TEXT_EXT.has(extname(entry).toLowerCase()) || stat.size > 256 * 1024) continue;
    out.push({ path: abs.slice(base.length + 1).split(sep).join('/'), text: readFileSync(abs, 'utf8') });
  }
  return out;
}

function filesFor(part: { from: string }): { path: string; text: string }[] {
  if (!part.from.startsWith('./')) return [];
  const abs = resolve(packDir, part.from);
  if (!existsSync(abs)) return [];
  const stat = statSync(abs);
  if (stat.isDirectory()) return walkFiles(abs);
  if (!TEXT_EXT.has(extname(abs).toLowerCase()) || stat.size > 256 * 1024) return [];
  return [{ path: abs.split(/[\\/]/).pop() ?? 'file', text: readFileSync(abs, 'utf8') }];
}

interface PartView {
  id: string;
  kind: string;
  from: string;
  needs: string[];
  provides: string[];
  files: { path: string; text: string }[];
  commands?: unknown;
}
interface StateView {
  pack: { name: string; title: string; about: string; visibility: string; version: string };
  parts: PartView[];
  edits: unknown[];
  built: { version: string; at: string } | null;
  issues: AuthorIssue[];
}

function readState(): StateView {
  const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
  const intent = loaded.intent;
  const compiled = compileIntent(intent, { dir: packDir, mode: 'check', line: loaded.line });
  const providesOf = new Map((compiled.parts ?? []).map((p) => [p.id, p.tokens]));
  const parts: PartView[] = (intent.parts ?? []).map((part) => ({
    id: part.id ?? '',
    kind: part.kind,
    from: part.from,
    needs: part.needs ?? [],
    provides: providesOf.get(part.id ?? '') ?? [],
    files: filesFor(part as { from: string }),
    ...(part.commands ? { commands: part.commands } : {}),
  }));
  let built: { version: string; at: string } | null = null;
  const stampFile = join(packDir, 'build', 'stamp.json');
  if (existsSync(stampFile)) {
    try {
      const stamp = JSON.parse(readFileSync(stampFile, 'utf8')) as { version?: string; at?: string; manifestHash?: string };
      built = { version: String(stamp.version ?? ''), at: String(stamp.at ?? '') };
    } catch { built = null; }
  }
  return {
    pack: {
      name: `${intent.pack.name}`,
      title: intent.pack.title ?? intent.pack.name,
      about: intent.about ?? '',
      visibility: intent.pack.visibility ?? 'private',
      version: intent.pack.version,
    },
    parts,
    edits: intent.edits ?? [],
    built,
    issues: loaded.issues.errors,
  };
}

function preview(): { content: string; files: { path: string; text: string }[]; issues: AuthorIssue[]; planHash?: string } {
  const result = planIntent({ dir: packDir, harness: 'dsh' as never });
  if (!result.plan) return { content: '', files: [], issues: result.issues };
  const instruction = result.plan.actions.find((a) => a.op === 'instruction');
  const content = instruction && 'content' in instruction ? String(instruction.content ?? '') : '';
  const files = result.plan.actions.flatMap((action) => {
    if (action.op !== 'write' || !('content' in action)) return [];
    const write = action as { to?: string; content?: string };
    return write.to && typeof write.content === 'string' ? [{ path: write.to, text: write.content }] : [];
  });
  return { content, files, issues: result.issues, planHash: result.plan.planHash };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  try {
    if (url.pathname === '/api/state' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, ...readState(), preview: preview() });
      return;
    }
    if (url.pathname === '/api/preview' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, ...preview() });
      return;
    }
    if (url.pathname === '/api/import' && req.method === 'POST') {
      const body = await readBody(req);
      const paths = Array.isArray(body.paths) ? body.paths.map(String) : [];
      const results = paths.map((path) => {
        const result = ingest({ dir: packDir, from: path, apply: true });
        return { path, ok: result.ok, applied: result.applied, issues: result.issues };
      });
      const ok = results.every((r) => r.ok);
      sendJson(res, ok ? 200 : 400, { ok, results });
      return;
    }
    if (url.pathname === '/api/add' && req.method === 'POST') {
      const body = await readBody(req);
      const kind = String(body.kind ?? '');
      const from = String(body.from ?? '');
      if (!kind || !from) {
        sendJson(res, 400, { ok: false, issues: [{ code: 'usage', message: 'kind 与 from 都必填' }] });
        return;
      }
      const result = addPart({ dir: packDir, kind: kind as never, from });
      sendJson(res, result.ok ? 200 : 400, { ok: result.ok, id: result.id, kind, issues: result.issues });
      return;
    }
    if (url.pathname === '/api/edit' && req.method === 'POST') {
      const body = await readBody(req);
      const result = editPart({
        dir: packDir,
        part: String(body.part ?? ''),
        ...(body.file ? { file: String(body.file) } : {}),
        ...(body.at ? { at: String(body.at) } : {}),
        ...(body.nth ? { nth: Number(body.nth) } : {}),
        ...(body.where ? { where: String(body.where) as 'replace' | 'before' | 'after' } : {}),
        with: body.with as string | null | Record<string, unknown>,
      });
      if (!result.ok) {
        sendJson(res, 400, { ok: false, issues: result.issues });
        return;
      }
      // 锚点错在 plan 期才暴露：这里补一次 plan，坏锚点回滚该条 edit
      const anchorCheck = planIntent({ dir: packDir });
      const anchorIssues = anchorCheck.issues.filter((i) => i.code.startsWith('modify-anchor'));
      if (anchorIssues.length > 0) {
        const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
        const edits = loaded.intent.edits ?? [];
        let index = -1;
        for (let i = edits.length - 1; i >= 0; i -= 1) {
          const edit = edits[i]!;
          if (edit.part === body.part && (body.file ? edit.file === body.file : !edit.file) && edit.with === body.with) { index = i; break; }
        }
        if (index >= 0) removeEdit({ dir: packDir, index: index + 1 });
        sendJson(res, 422, { ok: false, issues: anchorIssues });
        return;
      }
      sendJson(res, 200, { ok: true, issues: [] });
      return;
    }
    if (url.pathname === '/api/undo' && req.method === 'POST') {
      const body = await readBody(req);
      const part = String(body.part ?? '');
      const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
      const indexes = (loaded.intent.edits ?? []).map((e, i) => (e.part === part ? i + 1 : 0)).filter(Boolean).sort((a, b) => b - a);
      for (const index of indexes) removeEdit({ dir: packDir, index });
      sendJson(res, 200, { ok: true, removed: indexes.length });
      return;
    }
    if (url.pathname === '/api/needs' && req.method === 'POST') {
      const body = await readBody(req);
      const needs = Array.isArray(body.needs) ? body.needs.map(String) : [];
      const result = wirePart({ dir: packDir, consumer: String(body.part ?? ''), needs });
      sendJson(res, result.ok ? 200 : 400, { ok: result.ok, issues: result.issues });
      return;
    }
    if (url.pathname === '/api/build' && req.method === 'POST') {
      const result = await build({ dir: packDir });
      sendJson(res, result.ok ? 200 : 400, { ok: result.ok, issues: result.issues, artifact: result.artifact });
      return;
    }
    if (url.pathname === '/api/check' && req.method === 'POST') {
      const body = await readBody(req);
      const result = await checkPack({ dir: packDir, ...(Array.isArray(body.hosts) ? { hosts: body.hosts as never } : {}) });
      sendJson(res, 200, { ok: result.ok, hosts: result.hosts, issues: result.issues });
      return;
    }
    if (url.pathname === '/api/ship' && req.method === 'POST') {
      const body = await readBody(req);
      const registry = String(body.registry ?? '');
      if (!registry) {
        sendJson(res, 400, { ok: false, issues: [{ code: 'usage', message: 'registry 必填（发到哪个 registry 目录）' }] });
        return;
      }
      const result = await shipPack({
        dir: packDir,
        registry: resolve(registry),
        ...(body.out ? { out: resolve(String(body.out)) } : {}),
      });
      if (!result.ok) {
        sendJson(res, 400, { ok: false, issues: result.issues });
        return;
      }
      const indexPath = join(resolve(registry), 'index.json');
      let install: string | undefined;
      if (existsSync(indexPath)) {
        try {
          const index = JSON.parse(readFileSync(indexPath, 'utf8')) as { packs?: { name?: string; install?: string }[] };
          const loaded = loadIntentFile(join(packDir, 'pack.yaml'));
          install = index.packs?.find((p) => p.name === loaded.intent.pack.name)?.install;
        } catch { install = undefined; }
      }
      sendJson(res, 200, { ok: true, receipt: result.receipt, index: install ? { install } : {} });
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      sendJson(res, 404, { ok: false, error: `没有这个接口：${url.pathname}` });
      return;
    }
    // 静态文件
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const file = resolve(APP_DIR, rel);
    if (!file.startsWith(APP_DIR) || !existsSync(file) || !statSync(file).isFile()) {
      sendText(res, 404, 'not found');
      return;
    }
    sendText(res, 200, readFileSync(file, 'utf8'), MIME[extname(file).toLowerCase()] ?? 'application/octet-stream');
  } catch (err) {
    sendJson(res, 500, { ok: false, error: (err as Error).message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : PORT;
  console.log(`workbench ${packDir}`);
  console.log(`http://127.0.0.1:${port}/`);
});
