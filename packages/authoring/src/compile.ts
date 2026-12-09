// 意图 → v0 清单：来源检查、id 推导、接线解析、资源映射、检查命令里的路径变量。
// 只产出内存里的 Manifest；写盘 / 锁 / 打包在 build 层。

import { existsSync, statSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import type { Manifest, ResourceSpec, StateDirSpec, VerifyCheck } from '@packhub/kernel';
import type { CapabilityForm, Intent, IntentPart, ResolvedPart } from './types.ts';
import { IssueList } from './errors.ts';

const ID_PATTERN = /^[a-z][a-z0-9-]*$/;
const VAR_PATTERN = /\{\{parts\.([a-z][a-z0-9-]*)\.(dir|file|entry|config)\}\}/g;

export interface CompileOptions {
  /** 包目录的绝对路径（本地来源按它解析） */
  dir: string;
  /** build 模式对远程内容要求摘要；check 模式允许缺摘要（标未验证） */
  mode: 'check' | 'build';
  /** build --fetch：远程内容在 build 期取回并现算摘要 */
  fetch?: boolean;
  /** 取行号（来自 loadIntent 的 line） */
  line: (path: string) => number;
  file?: string;
}

export interface CompileResult {
  manifest?: Manifest;
  parts: ResolvedPart[];
  issues: IssueList;
  /** 作者可读的说明（id 被自动改、令牌推导结果等） */
  notices: string[];
}

export function compileIntent(intent: Intent, opts: CompileOptions): CompileResult {
  const issues = new IssueList();
  const file = opts.file ?? 'pack.yaml';
  const notices: string[] = [];

  const parts = resolveParts(intent, issues, file, opts.line, notices);
  checkSources(parts, opts, issues, file);
  checkWiring(parts, issues, file, opts.line);

  if (!issues.ok) return { parts, issues, notices };
  const about = resolveAbout(intent.about, parts, issues, file, opts.line);
  const manifest = toManifest(intent, parts, opts, issues, file, about);
  return { manifest, parts, issues, notices };
}

function resolveParts(
  intent: Intent,
  issues: IssueList,
  file: string,
  line: (path: string) => number,
  notices: string[],
): ResolvedPart[] {
  const used = new Set<string>();
  return intent.parts.map((part, index) => {
    const path = `parts.${index}`;
    const id = part.id ?? derivePartId(part, index);
    let finalId = id;
    if (used.has(finalId)) {
      let n = 2;
      while (used.has(`${id}-${n}`)) n++;
      finalId = `${id}-${n}`;
      notices.push(`部件 id ${id} 已被占用，自动改成 ${finalId}（可用 --as 指定）`);
    }
    if (!ID_PATTERN.test(finalId)) {
      issues.error({
        code: 'shape', file, line: line(`${path}.from`), field: 'from',
        message: `从来源推导出的 id 不合法：${finalId}；用 --as 指定一个 id`,
      });
    }
    used.add(finalId);
    const form = formOf(part);
    const tokens = part.provides ? part.provides : [`${form}/${finalId}@1`];
    return {
      ...part,
      id: finalId,
      form,
      tokens,
      vars: varsOf(part, finalId),
    };
  });
}

function formOf(part: IntentPart): CapabilityForm {
  if (part.kind === 'skill') return 'skill';
  if (part.kind === 'doc') return 'content';
  if (part.kind === 'config') return 'config';
  return 'tool';
}

export function derivePartId(part: IntentPart, index: number): string {
  const from = part.from.trim();
  if (part.kind === 'command' && part.commands?.[0]?.name) return slug(part.commands[0].name);
  if (from.startsWith('npm:')) {
    const rest = from.slice(4).replace(/@[^/]*$/, '');
    const name = rest.includes('/') ? rest.slice(rest.lastIndexOf('/') + 1) : rest;
    return slug(name.replace(/-mcp$/, ''));
  }
  if (from.startsWith('https://')) {
    const last = from.split('/').filter(Boolean).pop() ?? `part-${index + 1}`;
    return slug(last.replace(/\.[a-z0-9]+$/i, ''));
  }
  const clean = from.replace(/^\.\//, '').replace(/\/$/, '');
  const base = basename(clean);
  return slug(part.kind === 'skill' || part.kind === 'command' ? base : base.replace(extname(base), ''));
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function varsOf(part: IntentPart, id: string): ResolvedPart['vars'] {
  if (part.kind === 'skill') return { dir: `\${layout.skillsDir}/${id}` };
  if (part.kind === 'doc') {
    const dir = part.role === 'prompt' ? '${layout.promptsDir}' : '${layout.knowledgeDir}';
    return { dir, file: `${dir}/${fileNameOf(part.from)}` };
  }
  if (part.kind === 'config') {
    const dir = '${layout.configDir}';
    return { dir, file: `${dir}/${fileNameOf(part.from)}` };
  }
  if (part.kind === 'command') {
    const first = part.commands?.[0];
    return {
      dir: `\${layout.cacheDir}/tools/${id}`,
      ...(first ? { entry: `\${layout.binDir}/${first.name}` } : {}),
    };
  }
  return { config: '${layout.configFile}' };
}

/** 与 kernel 的 fileNameOf 同口径：取定位符最后一段；没有点就补 .md。 */
function fileNameOf(locator: string): string {
  const withoutScheme = locator.replace(/^[a-z]+:\/\//, '');
  const last = withoutScheme.split('/').filter(Boolean).pop() ?? 'resource';
  return last.includes('.') ? last : `${slug(last)}.md`;
}

function checkSources(parts: ResolvedPart[], opts: CompileOptions, issues: IssueList, file: string): void {
  parts.forEach((part, index) => {
    const path = `parts.${index}`;
    const line = (p: string): number => opts.line(p);
    if (part.from.startsWith('./')) {
      // 本地 MCP 服务端脚本 v0 不会安装，先拒绝，免得作者以为是"文件找不到"。
      if (part.kind === 'mcp') {
        issues.error({
          code: 'source', file, line: line(`${path}.from`), field: 'from',
          message: 'mcp 要写启动方式：用 npm: 包或 https:// 地址（本地服务端脚本 v1 不支持）',
        });
        return;
      }
      const abs = resolve(opts.dir, part.from);
      if (!existsSync(abs)) {
        issues.error({ code: 'source', file, line: line(`${path}.from`), field: 'from', message: `找不到 ${part.from}：路径不存在` });
        return;
      }
      const isDir = statSync(abs).isDirectory();
      if (part.kind === 'skill' && !isDir) {
        issues.error({ code: 'source', file, line: line(`${path}.from`), field: 'from', message: `技能要指向目录：${part.from} 是文件` });
      }
      if ((part.kind === 'doc' || part.kind === 'config') && isDir) {
        issues.error({ code: 'source', file, line: line(`${path}.from`), field: 'from', message: `资料要指向文件：${part.from} 是目录` });
      }
      if (part.kind === 'command' && !isDir) {
        issues.error({ code: 'source', file, line: line(`${path}.from`), field: 'from', message: `命令要用目录：${part.from} 是文件` });
      }
      return;
    }
    if (part.from.startsWith('github:')) {
      if (part.kind !== 'skill') {
        issues.error({ code: 'source', file, line: line(`${path}.from`), field: 'from', message: 'github 来源只用于技能；其它部件用 https:// 或 npm:' });
      }
      return;
    }
    if (part.from.startsWith('npm:')) {
      const rest = part.from.slice(4);
      const pinned = rest.lastIndexOf('@') > rest.lastIndexOf('/');
      if (!pinned) {
        issues.error({
          code: 'source', file, line: line(`${path}.from`), field: 'from',
          message: `npm 包要写 @版本：${part.from} → ${part.from}@1.2.3`,
          fix: '在包名后写 @<版本>，例如 npm:markdownlint-cli2@0.14.0',
        });
      }
      if (part.transport === 'http') {
        issues.error({
          code: 'source', file, line: line(`${path}.transport`), field: 'transport',
          message: 'npm 包只能起 stdio 服务：transport 改成 stdio，或换 https:// 地址',
        });
      }
      return;
    }
    if (part.from.startsWith('https://')) {
      if (part.transport === 'stdio') {
        issues.error({
          code: 'source', file, line: line(`${path}.transport`), field: 'transport',
          message: 'https 地址要配 transport: http（远端服务不是本地进程）',
        });
      }
      if (!part.integrity && opts.mode === 'build' && !opts.fetch) {
        issues.error({
          code: 'source', file, line: line(`${path}.from`), field: 'from',
          message: '远程内容没有摘要：写 integrity 或 build --fetch 现算',
        });
      }
    }
  });
}

function checkWiring(parts: ResolvedPart[], issues: IssueList, file: string, line: (path: string) => number): void {
  const byId = new Map(parts.map((p) => [p.id, p]));
  parts.forEach((part, index) => {
    for (const needId of part.needs ?? []) {
      if (!byId.has(needId)) {
        issues.error({
          code: 'wiring', file, line: line(`parts.${index}.needs`), field: 'needs',
          message: `部件 ${part.id} 需要 ${needId}，但没有部件叫 ${needId}`,
        });
      }
    }
  });
  // 成环：只沿 needs 走；报第一条环路
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const visit = (id: string): boolean => {
    const st = state.get(id) ?? 0;
    if (st === 2) return false;
    if (st === 1) {
      const at = stack.indexOf(id);
      const chain = [...stack.slice(at), id].join(' → ');
      const index = parts.findIndex((p) => p.id === id);
      issues.error({
        code: 'wiring', file, line: line(`parts.${index}.needs`), field: 'needs',
        message: `接线成环：${chain}`,
      });
      return true;
    }
    state.set(id, 1);
    stack.push(id);
    for (const needId of byId.get(id)?.needs ?? []) {
      if (visit(needId)) return true;
    }
    stack.pop();
    state.set(id, 2);
    return false;
  };
  for (const part of parts) {
    if (visit(part.id)) break;
  }
}

function toManifest(
  intent: Intent,
  parts: ResolvedPart[],
  opts: CompileOptions,
  issues: IssueList,
  file: string,
  about: string | undefined,
): Manifest | undefined {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const resources: ResourceSpec[] = [];
  for (const part of parts) {
    const needs = [...new Set((part.needs ?? []).flatMap((id) => byId.get(id)?.tokens ?? []))];
    const base: ResourceSpec = {
      id: part.id,
      type: 'knowledge',
      source: part.from,
      ...(part.integrity ? { integrity: part.integrity } : {}),
      provides: part.tokens,
      ...(needs.length > 0 ? { needs } : {}),
      ...(part.optional ? { optional: true } : {}),
    };
    if (part.kind === 'skill') {
      resources.push({ ...base, type: 'skill' });
      continue;
    }
    if (part.kind === 'doc') {
      resources.push({ ...base, type: part.role === 'prompt' ? 'prompt' : 'knowledge' });
      continue;
    }
    if (part.kind === 'config') {
      resources.push({ ...base, type: 'config' });
      continue;
    }
    if (part.kind === 'command') {
      const commands = (part.commands ?? []).map((cmd) => ({
        name: cmd.name,
        exec: cmd.run,
        usage: cmd.usage,
        ...(cmd.args ? { args: cmd.args } : {}),
        ...(cmd.env ? { env: cmd.env } : {}),
      }));
      resources.push({
        ...base,
        type: 'tool2',
        commands,
      });
      continue;
    }
    // mcp
    const transport = part.transport ?? (part.from.startsWith('https://') ? 'http' : 'stdio');
    const config: Record<string, unknown> = {};
    if (part.args) config.args = part.args;
    if (part.env) config.env = part.env;
    resources.push({
      ...base,
      type: 'mcp',
      transport,
      ...(Object.keys(config).length > 0 ? { config } : {}),
      ...(part.token ? { auth: { env: part.token } } : {}),
    });
  }

  const verify: VerifyCheck[] = [];
  for (const check of intent.checks ?? []) {
    const run = check.run.map((arg) => interpolateCheck(arg, parts, issues, file));
    verify.push({ type: 'command', run });
  }

  const modify = [];
  for (const [index, edit] of (intent.edits ?? []).entries()) {
    const part = byId.get(edit.part);
    if (!part) {
      issues.error({
        code: 'edits',
        file,
        line: opts.line(`edits.${index}.part`),
        field: `edits[${index}].part`,
        message: `edits 指向不存在的部件：${edit.part}`,
        fix: `可用的部件：${[...byId.keys()].join(' / ') || '（还没有部件）'}`,
      });
      continue;
    }
    const isParamPatch = typeof edit.with === 'object' && edit.with !== null;
    if (isParamPatch && part.kind !== 'mcp' && part.kind !== 'command') {
      issues.error({
        code: 'edits',
        file,
        line: opts.line(`edits.${index}.with`),
        field: `edits[${index}].with`,
        message: `只有 mcp / command 能按参数改；${part.id} 是 ${part.kind}，改正文请用 file / at`,
      });
      continue;
    }
    if (!isParamPatch) {
      if (!part.from.startsWith('./')) {
        issues.error({
          code: 'edits',
          file,
          line: opts.line(`edits.${index}.part`),
          field: `edits[${index}].part`,
          message: `远程来源不能覆盖修改：${part.id} 来自 ${part.from}`,
          fix: '要改正文就把它复制进包（from: ./resources/…）再改',
        });
        continue;
      }
      const local = resolve(opts.dir, part.from);
      if (existsSync(local) && statSync(local).isDirectory() && !edit.file) {
        issues.error({
          code: 'edits',
          file,
          line: opts.line(`edits.${index}.file`),
          field: `edits[${index}].file`,
          message: `${part.id} 是目录资源，要写 file 指明改哪个文件`,
          fix: '例如 file: SKILL.md',
        });
        continue;
      }
    }
    modify.push({
      resource: edit.part,
      ...(edit.file ? { file: edit.file } : {}),
      ...(edit.at ? { at: edit.at } : {}),
      ...(edit.nth ? { nth: edit.nth } : {}),
      ...(edit.where ? { where: edit.where } : {}),
      with: edit.with,
    });
  }

  const state: StateDirSpec[] | undefined = intent.data?.map((d) => ({
    id: d.id,
    ...(d.path ? { path: d.path } : {}),
    ...(d.retain ? { retain: d.retain } : {}),
    ...(d.description ? { description: d.description } : {}),
  }));

  return {
    apiVersion: 'packhub.dev/v0',
    kind: 'Pack',
    metadata: {
      name: intent.pack.name,
      version: intent.pack.version,
      ...(intent.pack.title ? { title: intent.pack.title } : {}),
      ...(about || intent.pack.description ? { description: about ?? intent.pack.description } : {}),
      ...(intent.experience ? { experience: intent.experience } : {}),
      ...(intent.pack.license ? { license: intent.pack.license } : {}),
      ...(intent.pack.visibility ? { visibility: intent.pack.visibility } : {}),
      ...(intent.pack.keywords ? { keywords: intent.pack.keywords } : {}),
      ...(intent.pack.authors ? { authors: intent.pack.authors } : {}),
      ...(intent.pack.homepage ? { homepage: intent.pack.homepage } : {}),
    },
    ...(about ? { context: about } : {}),
    resources,
    ...(modify.length > 0 ? { modify } : {}),
    ...(state && state.length > 0 ? { state } : {}),
    ...(verify.length > 0 ? { verify } : {}),
  } as Manifest;
}

function resolveAbout(
  about: string | undefined,
  parts: ResolvedPart[],
  issues: IssueList,
  file: string,
  line: (path: string) => number,
): string | undefined {
  if (!about) return undefined;
  if (about.startsWith('./')) return about;
  return about.replace(VAR_PATTERN, (_all, id: string, key: 'dir' | 'file' | 'entry' | 'config') => {
    const part = parts.find((p) => p.id === id);
    if (!part) {
      issues.error({ code: 'about', file, line: line('about'), field: 'about', message: `about 引用了不存在的部件：${id}` });
      return _all;
    }
    const value = part.vars[key];
    if (!value) {
      issues.error({ code: 'about', file, line: line('about'), field: 'about', message: `部件 ${id}（${part.kind}）没有 ${key}：about 里只能用部件真正有的路径` });
      return _all;
    }
    return value;
  });
}

function interpolateCheck(
  arg: string,
  parts: ResolvedPart[],
  issues: IssueList,
  file: string,
): string {
  return arg.replace(VAR_PATTERN, (_all, id: string, key: 'dir' | 'file' | 'entry' | 'config') => {
    const part = parts.find((p) => p.id === id);
    if (!part) {
      issues.error({
        code: 'checks', file, line: 1, field: 'checks',
        message: `检查命令引用了不存在的部件：${id}`,
      });
      return _all;
    }
    const value = part.vars[key];
    if (!value) {
      issues.error({
        code: 'checks', file, line: 1, field: 'checks',
        message: `部件 ${id}（${part.kind}）没有 ${key}：检查命令里只能用部件真正有的路径`,
      });
      return _all;
    }
    return value;
  });
}

export { fileNameOf };






