// 作者面的类型：只属于 @packhub/authoring，不进 kernel。
// 作者写的是「部件 + 接线 + 检查」，路径 / 令牌 / 宿主落点由编译器产出。

export const AUTHOR_API_VERSION = 'packhub.dev/author/v0';

/** 部件种类：作者只认这 5 个词。 */
export const PART_KINDS = ['skill', 'mcp', 'doc', 'command', 'config'] as const;
export type PartKind = (typeof PART_KINDS)[number];

/** 资料的角色：知识（默认）还是提示词。 */
export type DocRole = 'knowledge' | 'prompt';

/** 能力的消费形态（与 v0 的令牌 form 同源，但作者默认不写）。 */
export type CapabilityForm = 'tool' | 'skill' | 'content' | 'config';

export interface IntentPack {
  name: string;
  version: string;
  title?: string;
  description?: string;
  license?: string;
  visibility?: 'public' | 'unlisted' | 'internal' | 'private';
  keywords?: string[];
  authors?: { name: string; url?: string }[];
  homepage?: string;
}

export interface IntentEdit {
  /** 被修改的部件 id */
  part: string;
  /** 资源内的相对路径（目录资源才需要） */
  file?: string;
  /** 锚点：`#` 开头是整节，否则按整行匹配；必须唯一命中 */
  at?: string;
  /** 命中多处时取第几个（从 1 起） */
  nth?: number;
  where?: 'replace' | 'before' | 'after';
  /** 文本替换 / null 删除 / 对象并参数 */
  with: string | null | Record<string, unknown>;
}

export interface IntentCommand {
  name: string;
  /** from 目录内的执行体文件名 */
  run: string;
  usage: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface IntentPart {
  id?: string;
  kind: PartKind;
  /** ./相对路径 | npm:包@版本 | https://地址 */
  from: string;
  role?: DocRole;
  integrity?: string;
  provides?: string[];
  needs?: string[];
  optional?: boolean;
  // mcp
  args?: string[];
  env?: Record<string, string>;
  token?: string;
  transport?: 'stdio' | 'http';
  // command
  commands?: IntentCommand[];
}

export interface IntentCheck {
  run: string[];
}

export interface IntentDataDir {
  id: string;
  path?: string;
  retain?: 'keep' | 'remove';
  description?: string;
}

export interface Intent {
  apiVersion: typeof AUTHOR_API_VERSION;
  pack: IntentPack;
  about?: string;
  /** 作者写下的体验：这个包要让人/agent 经历什么 */
  experience?: string;
  parts: IntentPart[];
  data?: IntentDataDir[];
  checks?: IntentCheck[];
  /** 覆盖式修改：不碰原资源，只记录改了哪一段 */
  edits?: IntentEdit[];
}

/** 编译期从意图推导出来的部件视图（含 id、能力令牌）。 */
export interface ResolvedPart extends IntentPart {
  id: string;
  form: CapabilityForm;
  tokens: string[];
  /** `{{parts.<id>.dir|file|entry|config}}` 的替换值（v0 的 `${layout.*}` 写法） */
  vars: Partial<Record<'dir' | 'file' | 'entry' | 'config', string>>;
}

