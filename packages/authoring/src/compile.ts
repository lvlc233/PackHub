// 意图 → v0 清单：来源检查、id 推导、整合层（排除 / 调参 / 补丁 / 指南）。
// 只产出内存里的 Manifest；写盘 / 锁 / 打包在 build 层。

import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { parseBook } from '@packhub/kernel';
import type {
  ExcludeSpec,
  AdjustSpec,
  Manifest,
  ModifySpec,
  PatchSpec,
  ResourceSpec,
  TuneSpec,
  VerifyCheck,
} from '@packhub/kernel';
import type { Intent, IntentPart, IntentPatch, PartKind, ResolvedPart } from './types.ts';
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
  /** 作者写的全部部件（含被排除的；explain / diff 用） */
  parts: ResolvedPart[];
  /** 真正装进包里的部件（排除之后；build / 计划用） */
  installed: ResolvedPart[];
  issues: IssueList;
  /** 作者可读的说明（id 被自动改、调参并进资源等） */
  notices: string[];
}

/** 整合层解析出来的东西：既是清单里的事实，也是编译资源时要用的输入。 */
interface AdjustFacts {
  excluded: Set<string>;
  excludeSpecs: ExcludeSpec[];
  tuneSpecs: TuneSpec[];
  tuneConfigs: Map<string, Record<string, unknown>>;
  patchSpecs: PatchSpec[];
  modify: ModifySpec[];
}

export function compileIntent(intent: Intent, opts: CompileOptions): CompileResult {
  const issues = new IssueList();
  const file = opts.file ?? 'pack.yaml';
  const notices: string[] = [];

  const parts = resolveParts(intent, issues, file, opts.line, notices);
  // 选择先解析：来源检查要知道哪些部件不装。
  const exclude = resolveExclude(intent.adjust?.exclude ?? [], parts, opts, issues, file);
  const installed = parts.filter((part) => !exclude.excluded.has(part.id));

  checkSources(parts, exclude.excluded, opts, issues, file);
  if (!issues.ok) return { parts, installed, issues, notices };

  // 调参与补丁：它们要按「已存在的部件」解释。
  const tune = resolveTune(intent.adjust?.tune ?? [], parts, exclude.excluded, opts, issues, file);
  const patch = resolvePatch(intent.adjust?.patch ?? [], parts, exclude.excluded, opts, issues, file);
  const facts: AdjustFacts = {
    excluded: exclude.excluded,
    excludeSpecs: exclude.specs,
    tuneSpecs: tune.specs,
    tuneConfigs: tune.configs,
    patchSpecs: patch.specs,
    modify: patch.modify,
  };

  const about = resolveAbout(intent.about, parts, issues, file, opts.line);
  const manifest = toManifest(intent, parts, installed, facts, about, opts, issues, file);
  return { manifest, parts, installed, issues, notices };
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
    return {
      ...part,
      id: finalId,
      vars: varsOf(part, finalId),
    };
  });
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
  if (part.kind === 'book') {
    const dir = '${layout.bookDir}';
    return { dir, file: `${dir}/${id}.json` };
  }
  if (part.kind === 'command') {
    const first = part.commands?.[0];
    return {
      dir: `\${layout.cacheDir}/tools/${id}`,
      ...(first ? { entry: `\${layout.binDir}/${first.name}` } : {}),
    };
  }
  if (part.kind === 'mcp') return { config: '${layout.configFile}' };
  // 未知标签：宿主没有为它声明落点时，包自己收着（knowledge 是默认落点）。
  const dir = '${layout.knowledgeDir}';
  return { dir, file: `${dir}/${fileNameOf(part.from)}` };
}

/** 与 kernel 的 fileNameOf 同口径：取定位符最后一段；没有点就补 .md。 */
function fileNameOf(locator: string): string {
  const withoutScheme = locator.replace(/^[a-z]+:\/\//, '');
  const last = withoutScheme.split('/').filter(Boolean).pop() ?? 'resource';
  return last.includes('.') ? last : `${slug(last)}.md`;
}

/** 选择：不装哪些部件。规则先于资源生成，装出来的清单里就没有它们。 */
function resolveExclude(
  list: ExcludeSpec[],
  parts: ResolvedPart[],
  opts: CompileOptions,
  issues: IssueList,
  file: string,
): { excluded: Set<string>; specs: ExcludeSpec[] } {
  const byId = new Map(parts.map((part) => [part.id, part]));
  const excluded = new Set<string>();
  const specs: ExcludeSpec[] = [];
  list.forEach((item, index) => {
    const line = opts.line(`adjust.exclude.${index}.part`);
    const field = `adjust.exclude[${index}].part`;
    const part = byId.get(item.part);
    if (!part) {
      issues.error({
        code: 'adjust', file, line, field,
        message: `排除指向不存在的部件：${item.part}`,
        fix: `可用的部件：${[...byId.keys()].join(' / ') || '（还没有部件）'}`,
      });
      return;
    }
    excluded.add(part.id);
    specs.push({ part: part.id, ...(item.reason ? { reason: item.reason } : {}) });
  });
  return { excluded, specs };
}

/** 调参：只并资源参数（ResourceSpec.config），不改正文。 */
function resolveTune(
  list: TuneSpec[],
  parts: ResolvedPart[],
  excluded: Set<string>,
  opts: CompileOptions,
  issues: IssueList,
  file: string,
): { specs: TuneSpec[]; configs: Map<string, Record<string, unknown>> } {
  const byId = new Map(parts.map((part) => [part.id, part]));
  const specs: TuneSpec[] = [];
  const configs = new Map<string, Record<string, unknown>>();
  list.forEach((item, index) => {
    const line = opts.line(`adjust.tune.${index}.part`);
    const field = `adjust.tune[${index}].part`;
    const part = byId.get(item.part);
    if (!part) {
      issues.error({
        code: 'adjust', file, line, field,
        message: `调参指向不存在的部件：${item.part}`,
        fix: `可用的部件：${[...byId.keys()].join(' / ') || '（还没有部件）'}`,
      });
      return;
    }
    if (excluded.has(part.id)) {
      issues.error({
        code: 'adjust', file, line, field,
        message: `部件 ${part.id} 已被排除，不用再调参`,
      });
      return;
    }
    if (part.kind !== 'mcp') {
      issues.error({
        code: 'adjust', file, line, field,
        message: `只有 MCP 部件能调参：${part.id} 是 ${part.kind}`,
        fix: '要改正文请写 adjust.patch',
      });
      return;
    }
    specs.push({
      part: part.id,
      config: { ...item.config },
      ...(item.note ? { note: item.note } : {}),
    });
    configs.set(part.id, { ...(configs.get(part.id) ?? {}), ...item.config });
  });
  return { specs, configs };
}

/** 补丁：改资源正文（整文件 / 一段 / 删掉）；参数不从这里走。 */
function resolvePatch(
  list: IntentPatch[],
  parts: ResolvedPart[],
  excluded: Set<string>,
  opts: CompileOptions,
  issues: IssueList,
  file: string,
): { specs: PatchSpec[]; modify: ModifySpec[] } {
  const byId = new Map(parts.map((part) => [part.id, part]));
  const specs: PatchSpec[] = [];
  const modify: ModifySpec[] = [];
  list.forEach((edit, index) => {
    const partId = edit.part;
    const line = opts.line(`adjust.patch.${index}.part`);
    const field = `adjust.patch[${index}].part`;
    const part = byId.get(partId);
    if (!part) {
      issues.error({
        code: 'adjust', file, line, field,
        message: `补丁指向不存在的部件：${partId}`,
        fix: `可用的部件：${[...byId.keys()].join(' / ') || '（还没有部件）'}`,
      });
      return;
    }
    if (excluded.has(part.id)) {
      issues.error({
        code: 'adjust', file, line, field,
        message: `部件 ${part.id} 已被排除，不用再补丁`,
      });
      return;
    }
    const value: unknown = edit.with;
    if (!(typeof value === 'string' || value === null)) {
      issues.error({
        code: 'adjust', file, line: opts.line(`adjust.patch.${index}.with`), field: `adjust.patch[${index}].with`,
        message: 'with 只能写文本或 null（删掉）：参数请写进 adjust.tune',
      });
      return;
    }
    if (!part.from.startsWith('./')) {
      issues.error({
        code: 'adjust', file, line, field,
        message: `远程来源不能覆盖修改：${part.id} 来自 ${part.from}`,
        fix: '要改正文就把它复制进包（from: ./resources/…）再改',
      });
      return;
    }
    const local = resolve(opts.dir, part.from);
    if (existsSync(local) && statSync(local).isDirectory() && !edit.file) {
      issues.error({
        code: 'adjust', file, line: opts.line(`adjust.patch.${index}.file`), field: `adjust.patch[${index}].file`,
        message: `${part.id} 是目录资源，要写 file 指明改哪个文件`,
        fix: '例如 file: SKILL.md',
      });
      return;
    }
    modify.push({
      resource: part.id,
      ...(edit.file ? { file: edit.file } : {}),
      ...(edit.at ? { at: edit.at } : {}),
      ...(edit.nth ? { nth: edit.nth } : {}),
      ...(edit.where ? { where: edit.where } : {}),
      with: value,
    });
    specs.push({
      part: part.id,
      ...(edit.file ? { file: edit.file } : {}),
      ...(edit.at ? { at: edit.at } : {}),
      ...(edit.note ? { note: edit.note } : {}),
    });
  });
  return { specs, modify };
}

function checkSources(
  parts: ResolvedPart[],
  excluded: Set<string>,
  opts: CompileOptions,
  issues: IssueList,
  file: string,
): void {
  parts.forEach((part, index) => {
    // 不装的部件不校验来源：它的字节不会进包，也不该拿摘要去卡作者。
    if (excluded.has(part.id)) return;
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
      if (part.kind === 'book') {
        if (isDir) {
          issues.error({ code: 'source', file, line: line(`${path}.from`), field: 'from', message: `任务书要指向一个 json 文件：${part.from} 是目录` });
        } else {
          try {
            const book = parseBook(readFileSync(abs, 'utf8'), part.from);
            const usable = new Set(parts.filter((p) => p.kind !== 'book' && !excluded.has(p.id)).map((p) => p.id));
            for (const task of book.stages) {
              for (const id of task.resources ?? []) {
                if (usable.has(id)) continue;
                issues.error({
                  code: 'shape', file, line: line(`${path}.from`), field: 'from',
                  message: `${part.from} 的任务「${task.title}」引用了不可用的资源 ${id}（未加入、已排除或是任务书）`,
                  fix: '在任务中改选可安装的资源，或恢复该部件',
                });
              }
            }
          } catch (err) {
            issues.error({ code: 'shape', file, line: line(`${path}.from`), field: 'from', message: (err as Error).message });
          }
        }
      }
      return;
    }
    if (part.kind === 'book') {
      issues.error({
        code: 'source', file, line: line(`${path}.from`), field: 'from',
        message: `任务书要来自包内文件：${part.from}`,
        fix: '把书放在包里，from 写 ./book.json',
      });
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

function toManifest(
  intent: Intent,
  parts: ResolvedPart[],
  installed: ResolvedPart[],
  adjust: AdjustFacts,
  about: string | undefined,
  opts: CompileOptions,
  issues: IssueList,
  file: string,
): Manifest | undefined {
  const resources: ResourceSpec[] = [];
  for (const part of installed) {
    const base: ResourceSpec = {
      id: part.id,
      type: 'knowledge',
      source: part.from,
      // 上游来源随资源进清单，只用于发现更新；不参与安装与 contentHash。
      ...(part.origin ? { origin: part.origin.trim() } : {}),
      // 标签随资源进清单：宿主适配器靠它认领「我能把这份资源用成什么面」；
      // type 仍是落点路由用的闭集，两者各管一件事。
      tags: [part.kind],
      ...(part.integrity ? { integrity: part.integrity } : {}),
      ...(part.summary ? { summary: part.summary } : {}),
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
    if (part.kind === 'book') {
      resources.push({
        ...base,
        type: 'book',
        ...(part.summary ? {} : { summary: bookSummary(part, opts) }),
      });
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
    if (part.kind === 'mcp') {
      // mcp：作者写的参数先铺上，再把整合层调的参数并进去
      const transport = part.transport ?? (part.from.startsWith('https://') ? 'http' : 'stdio');
      const config: Record<string, unknown> = {};
      if (part.args) config.args = part.args;
      if (part.env) config.env = part.env;
      Object.assign(config, adjust.tuneConfigs.get(part.id) ?? {});
      resources.push({
        ...base,
        type: 'mcp',
        transport,
        ...(Object.keys(config).length > 0 ? { config } : {}),
        ...(part.token ? { auth: { env: part.token } } : {}),
      });
      continue;
    }
    // 未知标签：编译成默认 knowledge 资源，落点由宿主决定；宿主不认就由包自己收着。
    resources.push(base);
  }

  const verify: VerifyCheck[] = [];
  for (const check of intent.checks ?? []) {
    const run = check.run.map((arg) => interpolateCheck(arg, parts, issues, file));
    verify.push({ type: 'command', run });
  }

  const adjustSpec: AdjustSpec = {
    ...(adjust.excludeSpecs.length > 0 ? { exclude: adjust.excludeSpecs } : {}),
    ...(adjust.tuneSpecs.length > 0 ? { tune: adjust.tuneSpecs } : {}),
    ...(adjust.patchSpecs.length > 0 ? { patch: adjust.patchSpecs } : {}),
  };
  const hasAdjust = Object.keys(adjustSpec).length > 0;

  return {
    apiVersion: 'packhub.dev/v0',
    kind: 'Pack',
    metadata: {
      name: intent.pack.name,
      version: intent.pack.version,
      ...(intent.pack.title ? { title: intent.pack.title } : {}),
      ...(about || intent.pack.description ? { description: about ?? intent.pack.description } : {}),
      ...(intent.pack.license ? { license: intent.pack.license } : {}),
      ...(intent.pack.visibility ? { visibility: intent.pack.visibility } : {}),
      ...(intent.pack.keywords ? { keywords: intent.pack.keywords } : {}),
      ...(intent.pack.authors ? { authors: intent.pack.authors } : {}),
      ...(intent.pack.homepage ? { homepage: intent.pack.homepage } : {}),
    },
    resources,
    ...(hasAdjust ? { adjust: adjustSpec } : {}),
    ...(adjust.modify.length > 0 ? { modify: adjust.modify } : {}),
    ...(verify.length > 0 ? { verify } : {}),
  } as Manifest;
}

/** 任务书没写 summary 时，从书定义里带出标题与一句说明，进说明块给 agent 看。 */
function bookSummary(part: ResolvedPart, opts: CompileOptions): string | undefined {
  if (!part.from.startsWith('./')) return undefined;
  const abs = resolve(opts.dir, part.from);
  if (!existsSync(abs) || statSync(abs).isDirectory()) return undefined;
  try {
    const book = parseBook(readFileSync(abs, 'utf8'), part.from);
    const text = `${book.title ?? part.id}${book.about ? `：${book.about}` : ''}`.trim();
    return text.length > 300 ? `${text.slice(0, 299)}…` : text || undefined;
  } catch {
    return undefined;
  }
}

function resolveAbout(
  about: string | undefined,
  parts: ResolvedPart[],
  issues: IssueList,
  file: string,
  line: (path: string) => number,
): string | undefined {
  if (!about) return undefined;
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
