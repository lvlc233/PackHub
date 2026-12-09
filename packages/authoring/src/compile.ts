// 意图 → v0 清单：来源检查、id 推导、接线解析、整合层（排除 / 调参 / 桥接 / 补丁 / 指南）。
// 只产出内存里的 Manifest；写盘 / 锁 / 打包在 build 层。

import { existsSync, statSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import type {
  BridgeSpec,
  ExcludeSpec,
  GuideSpec,
  IntegrationSpec,
  Manifest,
  ModifySpec,
  PatchSpec,
  ResourceSpec,
  StateDirSpec,
  TuneSpec,
  VerifyCheck,
} from '@packhub/kernel';
import type { CapabilityForm, Intent, IntentPart, IntentPatch, PartKind, ResolvedPart } from './types.ts';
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
  /** 作者可读的说明（id 被自动改、桥接自动加的依赖等） */
  notices: string[];
}

/** 整合层解析出来的东西：既是清单里的事实，也是编译资源时要用的输入。 */
interface IntegrationFacts {
  excluded: Set<string>;
  excludeSpecs: ExcludeSpec[];
  tuneSpecs: TuneSpec[];
  tuneConfigs: Map<string, Record<string, unknown>>;
  bridges: BridgeSpec[];
  patchSpecs: PatchSpec[];
  modify: ModifySpec[];
}

export function compileIntent(intent: Intent, opts: CompileOptions): CompileResult {
  const issues = new IssueList();
  const file = opts.file ?? 'pack.yaml';
  const notices: string[] = [];

  const parts = resolveParts(intent, issues, file, opts.line, notices);
  // 选择与桥接先解析：来源检查要知道哪些部件不装，接线要知道桥接补了哪些依赖。
  const exclude = resolveExclude(intent.integration?.exclude ?? [], parts, opts, issues, file);
  const bridges = resolveBridge(parts, exclude.excluded, opts, issues, file, notices);
  const installed = parts.filter((part) => !exclude.excluded.has(part.id));

  checkSources(parts, exclude.excluded, opts, issues, file);
  if (!issues.ok) return { parts, installed, issues, notices };
  checkWiring(parts, issues, file, opts.line);
  if (!issues.ok) return { parts, installed, issues, notices };

  // 调参与补丁放在接线之后：它们要按「已存在的部件」解释。
  const tune = resolveTune(intent.integration?.tune ?? [], parts, exclude.excluded, opts, issues, file);
  const patch = resolvePatch(intent.integration?.patch ?? [], parts, exclude.excluded, opts, issues, file);
  const facts: IntegrationFacts = {
    excluded: exclude.excluded,
    excludeSpecs: exclude.specs,
    tuneSpecs: tune.specs,
    tuneConfigs: tune.configs,
    bridges,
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

/** 选择：不装哪些部件。规则先于资源生成，装出来的清单里就没有它们。 */
function resolveExclude(
  list: ExcludeSpec[],
  parts: ResolvedPart[],
  opts: CompileOptions,
  issues: IssueList,
  file: string,
): { excluded: Set<string>; specs: ExcludeSpec[] } {
  const byId = new Map(parts.map((part) => [part.id, part]));
  const neededBy = new Map<string, string[]>();
  for (const part of parts) {
    for (const need of part.needs ?? []) {
      neededBy.set(need, [...(neededBy.get(need) ?? []), part.id]);
    }
  }
  const excluded = new Set<string>();
  const specs: ExcludeSpec[] = [];
  list.forEach((item, index) => {
    const line = opts.line(`integration.exclude.${index}.part`);
    const field = `integration.exclude[${index}].part`;
    const part = byId.get(item.part);
    if (!part) {
      issues.error({
        code: 'integration', file, line, field,
        message: `排除指向不存在的部件：${item.part}`,
        fix: `可用的部件：${[...byId.keys()].join(' / ') || '（还没有部件）'}`,
      });
      return;
    }
    if (part.entry) {
      issues.error({
        code: 'integration', file, line, field,
        message: `入口指南不能排除：${part.id}（先把它的 entry 去掉）`,
      });
      return;
    }
    if ((part.bridge ?? []).length > 0) {
      issues.error({
        code: 'integration', file, line, field,
        message: `桥接部件不能排除：${part.id}（它把 ${(part.bridge ?? []).join('、')} 接在一起）`,
      });
      return;
    }
    const users = neededBy.get(part.id) ?? [];
    if (users.length > 0) {
      issues.error({
        code: 'integration', file, line, field,
        message: `部件 ${part.id} 还被 ${users.join('、')} 需要，不能排除`,
        fix: '先改掉那些部件的 needs，再来排除',
      });
      return;
    }
    excluded.add(part.id);
    specs.push({ part: part.id, ...(item.reason ? { reason: item.reason } : {}) });
  });
  return { excluded, specs };
}

/**
 * 桥接：桥自己是一份材料，`bridge` 指出它接的是哪两端。
 * 编译期给桥加上两端的能力依赖，保证「两端先装、桥后装」。
 */
function resolveBridge(
  parts: ResolvedPart[],
  excluded: Set<string>,
  opts: CompileOptions,
  issues: IssueList,
  file: string,
  notices: string[],
): BridgeSpec[] {
  const byId = new Map(parts.map((part) => [part.id, part]));
  const bridges: BridgeSpec[] = [];
  parts.forEach((part, index) => {
    const between = part.bridge;
    if (!between || between.length < 2) return;
    const line = opts.line(`parts.${index}.bridge`);
    const field = `parts[${index}].bridge`;
    const ends: string[] = [];
    for (const id of between) {
      if (id === part.id) {
        issues.error({
          code: 'integration', file, line, field,
          message: `桥接 ${part.id} 不能把自己当端点`,
        });
        continue;
      }
      const end = byId.get(id);
      if (!end) {
        issues.error({
          code: 'integration', file, line, field,
          message: `桥接 ${part.id} 指向不存在的部件：${id}`,
          fix: `可用的部件：${[...byId.keys()].join(' / ')}`,
        });
        continue;
      }
      if (excluded.has(id)) {
        issues.error({
          code: 'integration', file, line, field,
          message: `桥接 ${part.id} 的端点 ${id} 已被排除：桥接需要两端都装`,
        });
        continue;
      }
      ends.push(id);
    }
    if (ends.length < 2) return;
    part.needs = [...new Set([...(part.needs ?? []), ...ends])];
    bridges.push({ part: part.id, between: ends, ...(part.note ? { note: part.note } : {}) });
    notices.push(`部件 ${part.id} 是桥接：自动把 ${ends.join('、')} 记进它的安装依赖`);
  });
  return bridges;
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
    const line = opts.line(`integration.tune.${index}.part`);
    const field = `integration.tune[${index}].part`;
    const part = byId.get(item.part);
    if (!part) {
      issues.error({
        code: 'integration', file, line, field,
        message: `调参指向不存在的部件：${item.part}`,
        fix: `可用的部件：${[...byId.keys()].join(' / ') || '（还没有部件）'}`,
      });
      return;
    }
    if (excluded.has(part.id)) {
      issues.error({
        code: 'integration', file, line, field,
        message: `部件 ${part.id} 已被排除，不用再调参`,
      });
      return;
    }
    if (part.kind !== 'mcp') {
      issues.error({
        code: 'integration', file, line, field,
        message: `只有 MCP 部件能调参：${part.id} 是 ${part.kind}`,
        fix: '要改正文请写 integration.patch',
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
    const line = opts.line(`integration.patch.${index}.part`);
    const field = `integration.patch[${index}].part`;
    const part = byId.get(partId);
    if (!part) {
      issues.error({
        code: 'integration', file, line, field,
        message: `补丁指向不存在的部件：${partId}`,
        fix: `可用的部件：${[...byId.keys()].join(' / ') || '（还没有部件）'}`,
      });
      return;
    }
    if (excluded.has(part.id)) {
      issues.error({
        code: 'integration', file, line, field,
        message: `部件 ${part.id} 已被排除，不用再补丁`,
      });
      return;
    }
    const value: unknown = edit.with;
    if (!(typeof value === 'string' || value === null)) {
      issues.error({
        code: 'integration', file, line: opts.line(`integration.patch.${index}.with`), field: `integration.patch[${index}].with`,
        message: 'with 只能写文本或 null（删掉）：参数请写进 integration.tune',
      });
      return;
    }
    if (!part.from.startsWith('./')) {
      issues.error({
        code: 'integration', file, line, field,
        message: `远程来源不能覆盖修改：${part.id} 来自 ${part.from}`,
        fix: '要改正文就把它复制进包（from: ./resources/…）再改',
      });
      return;
    }
    const local = resolve(opts.dir, part.from);
    if (existsSync(local) && statSync(local).isDirectory() && !edit.file) {
      issues.error({
        code: 'integration', file, line: opts.line(`integration.patch.${index}.file`), field: `integration.patch[${index}].file`,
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
  installed: ResolvedPart[],
  integration: IntegrationFacts,
  about: string | undefined,
  opts: CompileOptions,
  issues: IssueList,
  file: string,
): Manifest | undefined {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const resources: ResourceSpec[] = [];
  for (const part of installed) {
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
    // mcp：作者写的参数先铺上，再把整合层调的参数并进去
    const transport = part.transport ?? (part.from.startsWith('https://') ? 'http' : 'stdio');
    const config: Record<string, unknown> = {};
    if (part.args) config.args = part.args;
    if (part.env) config.env = part.env;
    Object.assign(config, integration.tuneConfigs.get(part.id) ?? {});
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

  const state: StateDirSpec[] | undefined = intent.data?.map((d) => ({
    id: d.id,
    ...(d.path ? { path: d.path } : {}),
    ...(d.retain ? { retain: d.retain } : {}),
    ...(d.description ? { description: d.description } : {}),
  }));

  const integrationSpec: IntegrationSpec = {
    ...(integration.excludeSpecs.length > 0 ? { exclude: integration.excludeSpecs } : {}),
    ...(integration.tuneSpecs.length > 0 ? { tune: integration.tuneSpecs } : {}),
    ...(integration.bridges.length > 0 ? { bridge: integration.bridges } : {}),
    ...(integration.patchSpecs.length > 0 ? { patch: integration.patchSpecs } : {}),
  };
  const hasIntegration = Object.keys(integrationSpec).length > 0;

  const entry = parts.find((part) => part.entry === true);
  const guide: GuideSpec = entry
    ? { part: entry.id }
    : { content: renderGuide(intent, installed, integration, about) };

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
    ...(hasIntegration ? { integration: integrationSpec } : {}),
    guide,
    ...(integration.modify.length > 0 ? { modify: integration.modify } : {}),
    ...(state && state.length > 0 ? { state } : {}),
    ...(verify.length > 0 ? { verify } : {}),
  } as Manifest;
}

const KIND_LABELS: Record<PartKind, string> = {
  skill: '技能',
  mcp: 'MCP',
  doc: '资料',
  command: '命令',
  config: '配置',
};

/**
 * 没有入口部件时生成的指南正文。
 * 只写「装了什么、怎么用、整合时做了哪些取舍」；不评体验，也不写评分。
 */
function renderGuide(
  intent: Intent,
  installed: ResolvedPart[],
  integration: IntegrationFacts,
  about: string | undefined,
): string {
  const lines: string[] = [`# ${intent.pack.title ?? intent.pack.name}`, ''];
  const lead = about ?? intent.pack.description;
  if (lead) lines.push(lead, '');
  lines.push('从这里开始：先读这份指南——它先说清这个包整合了什么，再列出装了哪些部件、各部件怎么用。', '');
  lines.push('## 部件', '');
  for (const part of installed) {
    lines.push(`- \`${part.id}\`（${KIND_LABELS[part.kind]}）${part.note ? `：${part.note}` : ''}`);
    for (const cmd of part.commands ?? []) lines.push(`  - 命令 \`${cmd.usage}\``);
  }
  const facts: string[] = [];
  for (const item of integration.excludeSpecs) {
    facts.push(`- 排除 \`${item.part}\`${item.reason ? `：${item.reason}` : '（不装这个部件）'}`);
  }
  for (const item of integration.tuneSpecs) {
    facts.push(`- 调参 \`${item.part}\`：${JSON.stringify(item.config)}${item.note ? `（${item.note}）` : ''}`);
  }
  for (const item of integration.bridges) {
    const ends = item.between.map((id) => `\`${id}\``).join(' 与 ');
    facts.push(`- 桥接 \`${item.part}\`：把 ${ends} 接起来${item.note ? `（${item.note}）` : ''}`);
  }
  for (const item of integration.patchSpecs) {
    const target = [item.file, item.at ? `锚点 \`${item.at}\`` : ''].filter(Boolean).join(' · ');
    facts.push(`- 补丁 \`${item.part}\`${target ? `（${target}）` : ''}${item.note ? `：${item.note}` : ''}`);
  }
  if (facts.length > 0) lines.push('', '## 整合事实', '', ...facts);
  const dirs = intent.data ?? [];
  if (dirs.length > 0) {
    lines.push('', '## 状态目录', '');
    for (const dir of dirs) {
      const path = dir.path ?? `.packhub/state/${dir.id}`;
      const retain = dir.retain === 'remove' ? '卸载时一起删除' : '卸载时保留';
      lines.push(`- \`${dir.id}\`：${path}（${retain}）${dir.description ? `——${dir.description}` : ''}`);
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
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
