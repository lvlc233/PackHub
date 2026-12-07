// v0 包 → 作者意图。能映射的映射，映射不了的显式拒绝（不静默丢）。

import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { loadPack, type Manifest, type ResourceSpec } from '@packhub/kernel';
import { fileNameOf } from './compile.ts';
import type { AuthorIssue } from './errors.ts';
import type { Intent, IntentPart } from './types.ts';

export interface ImportResult {
  ok: boolean;
  issues: AuthorIssue[];
  refused: string[];
  differences: string[];
  intent?: Intent;
  written?: string;
}

const REFUSED_VERIFY = new Set(['scenario', 'file-exists', 'config-key', 'knowledge-integrity', 'mcp-ready']);

export function importV0(dir: string, opts: { write?: boolean; to?: string } = {}): ImportResult {
  const packDir = resolve(dir);
  const ctx = loadPack(packDir);
  const errors = ctx.issues.filter((i) => i.severity === 'error');
  if (errors.length > 0 || !ctx.manifest) {
    return { ok: false, issues: errors.map((i) => ({ code: i.code, file: 'packhub.yaml', line: 1, field: '', message: i.message, severity: 'error' as const })), refused: [], differences: [] };
  }
  const manifest = ctx.manifest;
  const refused: string[] = [];
  const differences: string[] = [];

  if (manifest.vars && Object.keys(manifest.vars).length > 0) differences.push('vars 未被使用，已忽略');
  if ((manifest.install?.exec?.length ?? 0) > 0) refused.push('install.exec（安装期命令）');
  for (const check of manifest.verify ?? []) {
    if (REFUSED_VERIFY.has(check.type)) refused.push(`verify.${check.type}（旧检查类型）`);
    if (check.type === 'scenario') refused.push('verify.scenario（宿主真跑）');
  }
  const manifestText = JSON.stringify(manifest);
  if (manifestText.includes('${vars.')) refused.push('vars（被引用的变量）');
  if (refused.length > 0) {
    return {
      ok: false,
      issues: [{ code: 'import', file: 'packhub.yaml', line: 1, field: '', message: `这些内容 v1 不支持，需人工处理：${refused.join('、')}`, severity: 'error' }],
      refused,
      differences,
    };
  }

  const byId = new Map(manifest.resources.map((r) => [r.id, r]));
  const tokenProviders = new Map<string, string[]>();
  for (const resource of manifest.resources) {
    for (const token of resource.provides ?? []) {
      tokenProviders.set(token, [...(tokenProviders.get(token) ?? []), resource.id]);
    }
  }

  const parts: IntentPart[] = [];
  for (const resource of manifest.resources) {
    const part = toPart(resource, byId, tokenProviders, packDir, refused, differences);
    if (part) parts.push(part);
  }
  if (refused.length > 0) {
    return {
      ok: false,
      issues: [{ code: 'import', file: 'packhub.yaml', line: 1, field: '', message: `这些来源 v1 表达不了，需人工处理：${refused.join('、')}`, severity: 'error' }],
      refused,
      differences,
    };
  }

  const checks = (manifest.verify ?? []).map((check) => {
    if (check.type !== 'command') return null;
    const run = (check.run ?? []).map((arg) => toIntentArg(arg, manifest, differences, refused));
    return { run };
  }).filter((item): item is { run: string[] } => item !== null);

  const edits = (manifest.modify ?? []).map((item) => ({
    part: item.resource,
    ...(item.file ? { file: item.file } : {}),
    ...(item.at ? { at: item.at } : {}),
    ...(item.nth ? { nth: item.nth } : {}),
    ...(item.where ? { where: item.where } : {}),
    with: item.with,
  }));

  const intent: Intent = {
    apiVersion: 'packhub.dev/author/v0',
    pack: {
      name: manifest.metadata.name,
      version: manifest.metadata.version,
      ...(manifest.metadata.title ? { title: manifest.metadata.title } : {}),
      ...(manifest.metadata.description ? { description: manifest.metadata.description } : {}),
      ...(manifest.metadata.license ? { license: manifest.metadata.license } : {}),
      ...(manifest.metadata.visibility ? { visibility: manifest.metadata.visibility } : {}),
      ...(manifest.metadata.keywords ? { keywords: manifest.metadata.keywords } : {}),
      ...(manifest.metadata.authors ? { authors: manifest.metadata.authors } : {}),
      ...(manifest.metadata.homepage ? { homepage: manifest.metadata.homepage } : {}),
    },
    ...(manifest.context ? { about: manifest.context } : {}),
    parts,
    ...(manifest.state && manifest.state.length > 0
      ? {
          data: manifest.state.map((dir) => ({
            id: dir.id,
            ...(dir.path ? { path: dir.path } : {}),
            ...(dir.retain ? { retain: dir.retain } : {}),
            ...(dir.description ? { description: dir.description } : {}),
          })),
        }
      : {}),
    ...(checks.length > 0 ? { checks } : {}),
    ...(edits.length > 0 ? { edits } : {}),
  };

  const out = resolve(opts.to ?? packDir);
  const file = join(out, 'pack.yaml');
  if (opts.write !== false) {
    mkdirSync(out, { recursive: true });
    writeFileSync(file, stringifyYaml(intent as unknown as Record<string, unknown>, { lineWidth: 0 }), 'utf8');
    copyResources(packDir, out, manifest);
  }
  return { ok: true, issues: [], refused, differences, intent, written: file };
}

function toPart(
  resource: ResourceSpec,
  byId: Map<string, ResourceSpec>,
  tokenProviders: Map<string, string[]>,
  packDir: string,
  refused: string[],
  differences: string[],
): IntentPart | undefined {
  const needs = resolveNeeds(resource, tokenProviders, refused);
  const base: IntentPart = {
    id: resource.id,
    kind: 'doc',
    from: resource.source,
    provides: resource.provides ?? [],
    ...(needs.length > 0 ? { needs } : {}),
    ...(resource.optional ? { optional: true } : {}),
    ...(resource.integrity ? { integrity: resource.integrity } : {}),
  };
  if (resource.type === 'skill') {
    if (resource.source.startsWith('github:')) {
      differences.push(`技能 ${resource.id}：github 来源按原样保留（v1 也接受 github:）`);
      return { ...base, kind: 'skill' };
    }
    if (!resource.source.startsWith('./') && !resource.source.startsWith('https://')) {
      refused.push(`skill 来源 ${resource.source}`);
      return undefined;
    }
    return { ...base, kind: 'skill' };
  }
  if (resource.type === 'knowledge' || resource.type === 'prompt') {
    return { ...base, kind: 'doc', role: resource.type === 'prompt' ? 'prompt' : 'knowledge' };
  }
  if (resource.type === 'config') return { ...base, kind: 'config' };
  if (resource.type === 'mcp') {
    if (resource.source.startsWith('./')) {
      refused.push(`本地 MCP ${resource.id}（v1 不安装本地服务端脚本）`);
      return undefined;
    }
    const config = resource.config ?? {};
    const args = Array.isArray(config.args) ? config.args.map(String) : undefined;
    const env = isRecord(config.env) ? Object.fromEntries(Object.entries(config.env).map(([k, v]) => [k, String(v)])) : undefined;
    const part: IntentPart = {
      ...base,
      kind: 'mcp',
      ...(resource.transport ? { transport: resource.transport } : {}),
      ...(args ? { args } : {}),
      ...(env ? { env } : {}),
      ...(resource.auth?.env ? { token: resource.auth.env } : {}),
    };
    if (Array.isArray(config.command) || config.command) differences.push(`MCP ${resource.id}：启动命令由来源推导，config.command 不保留`);
    return part;
  }
  if (resource.type === 'tool2') {
    const parts = resource.source.replace(/^\.\//, '').split('/');
    const sourceDir = resource.source.startsWith('./') && parts.length > 1 ? `./${parts.slice(0, -1).join('/')}` : resource.source;
    if (!resource.source.startsWith('./')) {
      refused.push(`tool2 来源 ${resource.source}（v1 命令部件只支持包内目录）`);
      return undefined;
    }
    return {
      ...base,
      kind: 'command',
      from: sourceDir,
      commands: (resource.commands ?? []).map((cmd) => ({
        name: cmd.name,
        run: cmd.exec ?? cmd.name,
        usage: cmd.usage,
        ...(cmd.args ? { args: cmd.args } : {}),
        ...(cmd.env ? { env: cmd.env } : {}),
      })),
    };
  }
  refused.push(`资源类型 ${resource.type}`);
  return undefined;
}

function resolveNeeds(resource: ResourceSpec, tokenProviders: Map<string, string[]>, refused: string[]): string[] {
  const needs: string[] = [];
  for (const token of resource.needs ?? []) {
    const providers = (tokenProviders.get(token) ?? []).filter((id) => id !== resource.id);
    if (providers.length === 1) {
      needs.push(providers[0]!);
    } else if (providers.length === 0) {
      refused.push(`${resource.id} 的 needs ${token} 找不到提供者`);
    } else {
      refused.push(`${resource.id} 的 needs ${token} 有多个提供者（${providers.join('、')}），v1 只能按部件接线`);
    }
  }
  return [...new Set(needs)];
}

function toIntentArg(arg: string, manifest: Manifest, differences: string[], refused: string[]): string {
  return arg.replace(/\$\{layout\.(skillsDir|knowledgeDir|promptsDir|configDir|binDir|configFile)\}([^\s]*)?/g, (all, kind: string, rest: string | undefined) => {
    const tail = rest ?? '';
    if (kind === 'skillsDir') {
      const match = tail.match(/^\/([a-z][a-z0-9-]*)/);
      if (match) {
        differences.push(`检查命令：\${layout.skillsDir}${tail} → {{parts.${match[1]}.dir}}${tail.slice(match[0].length)}`);
        return `{{parts.${match[1]}.dir}}${tail.slice(match[0].length)}`;
      }
    }
    if (kind === 'knowledgeDir' || kind === 'promptsDir' || kind === 'configDir') {
      const file = tail.replace(/^\//, '');
      const type = kind === 'knowledgeDir' ? 'knowledge' : kind === 'promptsDir' ? 'prompt' : 'config';
      const hit = manifest.resources.find((r) => r.type === type && fileNameOf(r.source) === file);
      if (hit) {
        differences.push(`检查命令：\${layout.${kind}}${tail} → {{parts.${hit.id}.file}}`);
        return `{{parts.${hit.id}.file}}`;
      }
    }
    if (kind === 'binDir') {
      const commandName = tail.replace(/^\//, '');
      const hit = manifest.resources.find((r) => (r.commands ?? []).some((c) => c.name === commandName));
      if (hit) return `{{parts.${hit.id}.entry}}`;
    }
    if (kind === 'configFile') {
      const hit = manifest.resources.find((r) => r.type === 'mcp');
      if (hit) return `{{parts.${hit.id}.config}}`;
    }
    if (all.includes('${')) refused.push(`检查命令里的 ${all}（v1 没有对应变量）`);
    return all;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export { fileNameOf as importedFileNameOf };
export type { Manifest };



/** 把 v0 包里的本地来源按原相对路径复制到作者目录（import --to 后包要能直接跑）。 */
function copyResources(packDir: string, outDir: string, manifest: Manifest): void {
  if (resolve(packDir) === resolve(outDir)) return;
  for (const resource of manifest.resources) {
    if (!resource.source.startsWith('./')) continue;
    const rel = resource.source.slice(2);
    const from = join(packDir, rel);
    if (!existsSync(from)) continue;
    const to = join(outDir, rel);
    mkdirSync(to.endsWith('\\') || to.endsWith('/') ? to : join(to, '..'), { recursive: true });
    cpSync(from, to, { recursive: true });
  }
  if (manifest.context?.startsWith('./')) {
    const rel = manifest.context.slice(2);
    const from = join(packDir, rel);
    if (existsSync(from)) {
      const to = join(outDir, rel);
      mkdirSync(join(to, '..'), { recursive: true });
      cpSync(from, to, { recursive: true });
    }
  }
}
