// 作者面的类型：只属于 @packhub/authoring，不进 kernel。
// 作者写的是「部件 + 整合 + 检查」，路径 / 宿主落点由编译器产出。

export const AUTHOR_API_VERSION = 'packhub.dev/author/v0';

/**
 * 已知部件标签的词表：只是便于理解的注释，不是枚举、不是白名单。
 * 作者可以写任意标签；宿主按自己的落点声明决定怎么用它，认不出的由包自己收着。
 */
export const PART_KINDS = ['skill', 'mcp', 'doc', 'command', 'config', 'book'] as const;
/** 部件标签：类型上是字符串（与 HarnessId 同一套做法），不由编译期枚举限定。 */
export type PartKind = string;

/** 资料的角色：知识（默认）还是提示词。 */
export type DocRole = 'knowledge' | 'prompt';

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

/** 整合层：选择（exclude）、调参（tune）、补丁（patch）。 */
export interface IntentAdjust {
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
  /**
   * 不可变上游来源，例如 github:owner/repo/skills/x@<sha>、npm:pkg@1.2.3。
   * 只记来源与版本，不参与安装；随资源进清单，用来检查上游是否有新版。
   * 必须是可锁定的 pin（github commit / npm 具体版本），不收 main/latest。
   */
  origin?: string;
  role?: DocRole;
  integrity?: string;
  /** 给 agent 的能力摘要：读什么、写什么、什么时候有用；进说明块与指南 */
  summary?: string;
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

export interface Intent {
  apiVersion: typeof AUTHOR_API_VERSION;
  pack: IntentPack;
  about?: string;
  /** 整合层：对材料做的选择、调参与补丁 */
  adjust?: IntentAdjust;
  parts: IntentPart[];
  checks?: IntentCheck[];
}

/** 编译期从意图推导出来的部件视图（含 id、路径变量）。 */
export interface ResolvedPart extends IntentPart {
  id: string;
  /** `{{parts.<id>.dir|file|entry|config}}` 的替换值（v0 的 `${layout.*}` 写法） */
  vars: Partial<Record<'dir' | 'file' | 'entry' | 'config', string>>;
}
