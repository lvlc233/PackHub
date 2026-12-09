// 作者面的类型：只属于 @packhub/authoring，不进 kernel。
// 作者写的是「部件 + 整合 + 检查」，路径 / 令牌 / 宿主落点由编译器产出。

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

/** 补丁：改资源的正文（整文件 / 一段 / 删掉）。 */
export interface IntentPatch {
  /** 被修改的部件 id */
  part: string;
  /** 资源内的相对路径（目录资源才需要） */
  file?: string;
  /** 锚点：`#` 开头是整节，否则按整行匹配；必须唯一命中 */
  at?: string;
  /** 命中多处时取第几个（按文档顺序，从 1 起） */
  nth?: number;
  where?: 'replace' | 'before' | 'after';
  /** 文本替换 / null 删除；补丁不并参数（参数走 tune） */
  with: string | null;
  note?: string;
}

/** 排除：不装某个部件（删 mod），并记下理由。 */
export interface IntentExclude {
  part: string;
  reason?: string;
}

/** 调参：只并资源参数，不改正文。 */
export interface IntentTune {
  part: string;
  config: Record<string, unknown>;
  note?: string;
}

/** 整合层：选择（exclude）、调参（tune）、补丁（patch）。桥接写在部件上。 */
export interface IntentIntegration {
  exclude?: IntentExclude[];
  tune?: IntentTune[];
  patch?: IntentPatch[];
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
  /** 入口指南：整个包最多一个；不写就由编译期生成 */
  entry?: boolean;
  /** 桥接：这个部件把哪两个部件接起来（≥2 个 id），编译期自动加安装依赖 */
  bridge?: string[];
  /** 给人看的说明，写进指南 */
  note?: string;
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
  /** 整合层：对材料做的选择、调参与补丁 */
  integration?: IntentIntegration;
  parts: IntentPart[];
  data?: IntentDataDir[];
  checks?: IntentCheck[];
}

/** 编译期从意图推导出来的部件视图（含 id、能力令牌）。 */
export interface ResolvedPart extends IntentPart {
  id: string;
  form: CapabilityForm;
  tokens: string[];
  /** `{{parts.<id>.dir|file|entry|config}}` 的替换值（v0 的 `${layout.*}` 写法） */
  vars: Partial<Record<'dir' | 'file' | 'entry' | 'config', string>>;
}
