import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { PACKHUB_ENV } from '@packhub/kernel';

export interface RegistryEntry {
  name: string;
  url: string;
  /** 本地目录仓库或远端索引；远端只为未来留位，当前只实现 local。 */
  mode?: 'local' | 'remote';
  /** 本地仓库根目录；url 是它下面的 index.json。 */
  root?: string;
  /** 仓库自身的可见性策略；没有就是公开。 */
  visibility?: 'public' | 'private';
}

export interface PackhubConfig {
  apiVersion?: string;
  registries?: RegistryEntry[];
  defaultRegistry?: string;
}

/**
 * 本机配置：`$PACKHUB_HOME/config.json`（默认 ~/.packhub/config.json）。
 * 以读为主；写入只经 upsertRegistry()，且必须由用户显式确认（选择仓库 / 设为默认）。
 * 仓库是本机独立对象，工作台与 PAL 都只读这份配置，彼此不互相驱动。
 */
export function configPath(): string {
  return join(process.env[PACKHUB_ENV.home] ?? join(homedir(), '.packhub'), 'config.json');
}

export function readConfig(): PackhubConfig {
  const file = configPath();
  if (!existsSync(file)) return {};
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as PackhubConfig;
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

/**
 * 默认 registry 索引：PACKHUB_INDEX > config.defaultRegistry > 唯一的那一个 registry。
 * 都没有就返回 undefined，由调用方给出「怎么配」的提示。
 */
/**
 * 解析一个 registry 引用：名字（config.registries[].name）或 URL/路径。
 * 不传就按默认顺序取；这让 `--index prod` 与 `--index https://…` 用同一条路。
 */
export function resolveRegistry(input?: string): string | undefined {
  if (!input) return defaultRegistryIndex();
  const cfg = readConfig();
  const hit = (cfg.registries ?? []).find((r) => r.name === input || r.url === input);
  return hit?.url ?? input;
}

/** 所有可用 registry 的索引（PACKHUB_INDEX 排最前），用于 --all 搜索。 */
export function registryIndexes(): string[] {
  const out = new Set<string>();
  const env = process.env[PACKHUB_ENV.index];
  if (env) out.add(env);
  for (const r of readConfig().registries ?? []) out.add(r.url);
  return [...out];
}

export function defaultRegistryIndex(): string | undefined {
  const fromEnv = process.env[PACKHUB_ENV.index];
  if (fromEnv) return fromEnv;

  const cfg = readConfig();
  const list = Array.isArray(cfg.registries) ? cfg.registries.filter((r) => r?.url) : [];
  if (cfg.defaultRegistry) {
    return list.find((r) => r.name === cfg.defaultRegistry)?.url;
  }
  if (list.length === 1) return list[0]!.url;
  return undefined;
}

/** 已登记的仓库；default 标记来自 defaultRegistry，不靠顺序猜。 */
export function listRegistries(): (RegistryEntry & { default: boolean })[] {
  const cfg = readConfig();
  return (cfg.registries ?? [])
    .filter((r): r is RegistryEntry => !!r && typeof r.name === 'string' && typeof r.url === 'string')
    .map((r) => ({ ...r, default: cfg.defaultRegistry === r.name }));
}

/**
 * 登记一个仓库到本机配置。按 name（或同 url）覆盖，保留其它字段与已有的默认仓库。
 * 只有显式 setDefault 才改默认仓库；读配置的一方（PAL / 工作台）无需知道是谁写的。
 */
export function upsertRegistry(entry: RegistryEntry, opts: { setDefault?: boolean } = {}): PackhubConfig {
  const cfg = readConfig();
  const list: RegistryEntry[] = Array.isArray(cfg.registries) ? [...cfg.registries] : [];
  const index = list.findIndex((r) => r?.name === entry.name || r?.url === entry.url);
  const merged: RegistryEntry = { ...(index >= 0 ? list[index] : {}), ...entry };
  if (index >= 0) list[index] = merged;
  else list.push(merged);
  const next: PackhubConfig = { ...cfg, registries: list };
  if (opts.setDefault) next.defaultRegistry = entry.name;
  const file = configPath();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}
