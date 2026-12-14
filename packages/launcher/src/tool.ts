// 工具依赖与个人配置：包只声明「需要什么」，值只存在工具自己的原生配置里。
// pal 读声明做体检、引导录入；不另造配置目录、不劫持工具路径、不把秘密带进包。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { resolveOwnedPath } from '@packhub/runtime';
import { writeAtomic } from './atomic.ts';
import { whichSync } from './harness.ts';

export const TOOL_MANIFEST_NAME = 'tools.json';
export const TOOL_STATE_API_VERSION = 'packhub.dev/tools/v0';

/** 声明里一个可配置项：只描述"要填什么"，不含值。 */
export interface ToolField {
  key: string;
  label: string;
  secret: boolean;
  /** 哪些目标层需要它：format=排版预览，draft=推公众号草稿，image=图片生成。 */
  neededFor: string[];
  hint?: string;
}

export interface ToolDecl {
  id: string;
  label: string;
  /** CLI 可执行名；体检时查 PATH。没有 CLI 的工具（纯资源）留空。 */
  cli?: string;
  /** 配置文件的原生路径，~ 开头按用户目录展开。 */
  configFile?: string;
  /** 生成配置骨架的命令（如 md2wechat config init）；字段写入走 yaml。 */
  initCommand?: string;
  fields: ToolField[];
  /** 安装指引，仅在 CLI 缺失时展示，不由 pal 代跑安装。 */
  installHint?: string;
}

export interface ToolManifest {
  apiVersion: typeof TOOL_STATE_API_VERSION;
  tools: ToolDecl[];
}

export type FieldState = 'set' | 'unset' | 'placeholder';
export interface FieldStatus {
  key: string;
  label: string;
  secret: boolean;
  neededFor: string[];
  state: FieldState;
  hint?: string;
  /** 仅非秘密字段回显值；秘密字段永不回显。 */
  value?: string;
}

export interface ToolStatus {
  id: string;
  label: string;
  cli: { name: string; found: boolean; path?: string };
  configFile: string;
  configExists: boolean;
  fields: FieldStatus[];
  installHint?: string;
}

// 骨架里的占位值是 your_xxx / your-xxx 这类前缀形态，或通用占位词。
const PLACEHOLDER = /^(your[_-].+|xxx+|changeme|placeholder|replace[_-]?me|tbd|<.+>)$/i;

/** ~ 开头按 homedir 展开，其余按 cwd 绝对化。 */
export function expandHome(input: string): string {
  const text = input.trim();
  if (/^~[\\/]/.test(text)) return resolve(homedir(), `.${text.slice(1)}`);
  return resolve(text);
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function fieldList(value: unknown): ToolField[] {
  if (!Array.isArray(value)) return [];
  const out: ToolField[] = [];
  for (const item of value) {
    const obj = asObject(item);
    if (!obj) continue;
    const key = text(obj.key);
    if (!key) continue;
    out.push({
      key,
      label: text(obj.label, key),
      secret: obj.secret === true,
      neededFor: Array.isArray(obj.neededFor)
        ? obj.neededFor.filter((x): x is string => typeof x === 'string')
        : [],
      ...(text(obj.hint) ? { hint: text(obj.hint) } : {}),
    });
  }
  return out;
}

/** 读包内的工具声明；缺文件给空清单（不是错误：不是每个包都依赖外部工具）。 */
export function readToolManifest(file: string): ToolManifest {
  if (!existsSync(file)) return { apiVersion: TOOL_STATE_API_VERSION, tools: [] };
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`工具声明不是合法 JSON：${file}：${(err as Error).message}`);
  }
  const obj = asObject(data);
  if (!obj || !Array.isArray(obj.tools)) {
    throw new Error(`工具声明形状不对（缺 tools 数组）：${file}`);
  }
  const tools: ToolDecl[] = [];
  for (const item of obj.tools) {
    const t = asObject(item);
    if (!t) continue;
    const id = text(t.id);
    if (!id) continue;
    tools.push({
      id,
      label: text(t.label, id),
      ...(text(t.cli) ? { cli: text(t.cli) } : {}),
      ...(text(t.configFile) ? { configFile: text(t.configFile) } : {}),
      ...(text(t.initCommand) ? { initCommand: text(t.initCommand) } : {}),
      ...(text(t.installHint) ? { installHint: text(t.installHint) } : {}),
      fields: fieldList(t.fields),
    });
  }
  return { apiVersion: TOOL_STATE_API_VERSION, tools };
}

/** 在 --project 的安装根里找工具声明，与 book 同口径：用 runtime 的 OwnedPath 解析。 */
export function findToolFile(
  root: string,
  written: { path: string; base: 'root' | 'home' | 'absolute' }[],
  home?: string,
): string | undefined {
  const hit = written.find((w) => w.path.split(/[\\/]/).pop() === TOOL_MANIFEST_NAME);
  if (!hit) return undefined;
  return resolveOwnedPath(root, home, hit);
}

/** 按 dotted path 取 YAML 里的标量值。 */
function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    const map = asObject(cur);
    if (!map || !(part in map)) return undefined;
    cur = map[part];
  }
  return cur;
}

/** 按 dotted path 写一个标量，保留其他字段与顺序。 */
function setPath(obj: Record<string, unknown>, path: string, value: string): void {
  const parts = path.split('.');
  let cur = obj;
  for (const part of parts.slice(0, -1)) {
    const next = asObject(cur[part]);
    if (!next) {
      cur[part] = {};
    }
    cur = cur[part] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]!] = value;
}

/**
 * 体检一个工具：CLI 在不在、配置在不在、每个字段是已设/未设/占位符。
 * 绝不返回秘密值；非秘密字段可回显 value，秘密字段只给 state。
 */
export function inspectTool(decl: ToolDecl): ToolStatus {
  const cli = decl.cli
    ? (() => {
        const found = whichSync(decl.cli!);
        return { name: decl.cli!, found: Boolean(found), ...(found ? { path: found } : {}) };
      })()
    : { name: '', found: true };

  const configFile = decl.configFile ? expandHome(decl.configFile) : '';
  const configExists = Boolean(configFile && existsSync(configFile));
  let doc: Record<string, unknown> = {};
  if (configExists) {
    try {
      doc = asObject(parseYaml(readFileSync(configFile, 'utf8'))) ?? {};
    } catch {
      doc = {};
    }
  }

  const fields: FieldStatus[] = decl.fields.map((field) => {
    const raw = getPath(doc, field.key);
    const value = typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
    let state: FieldState = 'unset';
    if (value.trim() && !PLACEHOLDER.test(value.trim())) state = 'set';
    else if (value.trim()) state = 'placeholder';
    return {
      key: field.key,
      label: field.label,
      secret: field.secret,
      neededFor: field.neededFor,
      state,
      ...(!field.secret && state === 'set' ? { value } : {}),
      ...(field.hint ? { hint: field.hint } : {}),
    };
  });

  return {
    id: decl.id,
    label: decl.label,
    cli,
    configFile,
    configExists,
    fields,
    ...(decl.installHint ? { installHint: decl.installHint } : {}),
  };
}

/** 把一批字段值写进工具原生配置；只改这些键，权限 0o600。 */
export function writeConfigValues(file: string, values: Record<string, string>): void {
  const target = expandHome(file);
  let doc: Record<string, unknown> = {};
  if (existsSync(target)) {
    try {
      doc = asObject(parseYaml(readFileSync(target, 'utf8'))) ?? {};
    } catch (err) {
      throw new Error(`配置文件读不了或不是合法 YAML：${target}：${(err as Error).message}`);
    }
  }
  for (const [key, value] of Object.entries(values)) setPath(doc, key, value);
  mkdirSync(dirname(target), { recursive: true });
  writeAtomic(target, stringifyYaml(doc), { mode: 0o600, cleanupOnFailure: true });
}

/** 人读输出：只看状态，不看值。 */
export function renderToolStatus(statuses: ToolStatus[]): string {
  if (statuses.length === 0) return '这个包没有声明外部工具依赖。';
  const lines: string[] = [];
  for (const s of statuses) {
    const cliMark = s.cli.name
      ? s.cli.found
        ? `✓ ${s.cli.name}`
        : `✗ ${s.cli.name}（未安装）`
      : '· 无 CLI 依赖';
    lines.push(`\n${s.label} [${s.id}]`);
    lines.push(`  CLI：${cliMark}${s.cli.path ? ` — ${s.cli.path}` : ''}`);
    lines.push(`  配置：${s.configFile}${s.configExists ? '' : '（尚未生成）'}`);
    for (const f of s.fields) {
      const mark = f.state === 'set' ? '✓ 已设置' : f.state === 'placeholder' ? '! 占位符' : '✗ 未设置';
      const need = f.neededFor.length ? `（用于 ${f.neededFor.join(' / ')}）` : '';
      lines.push(`    ${mark}  ${f.label} · ${f.key}${need}${f.value ? ` = ${f.value}` : ''}`);
      if (f.state !== 'set' && f.hint) lines.push(`          ${f.hint}`);
    }
    if (s.cli.name && !s.cli.found && s.installHint) lines.push(`  安装：${s.installHint}`);
    if (s.fields.some((f) => f.state !== 'set')) {
      lines.push(`  录入：pal tool setup ${s.id}`);
    }
  }
  return lines.join('\n');
}
