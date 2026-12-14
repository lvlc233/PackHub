// skills.sh 的标准化安装命令 → 工作台可导入的本地暂存目录。
//
// 用户从 skills.sh / README 复制来的命令长这样：
//   npx skills add ditingdapeng/ThinkingLearning --skill chinese-pos-expression-audit
// 它的语义是「从 GitHub 仓库里取一个技能目录」。工作台不执行 npx（不跑第三方代码），
// 只解析命令，查仓库树，把目标目录锁到具体 commit 后取回文件，交给已有的 scanSources 识别。
// 这样导入的是可编辑的真实文件，来源也留了不可变的 github:...@<sha>。

import { fetchGithubSubdir, httpJson } from '@packhub/runtime';

export interface SkillsAddSpec {
  owner: string;
  repo: string;
  skill?: string;
  branch: string;
}

export interface SkillsAddIssue {
  code: string;
  message: string;
}

export interface StagedSkillsAdd {
  /** 暂存目录：交给 scanSources / importIntoPackViaLibrary，与压缩包走同一条确认链路。 */
  dir: string;
  files: string[];
  notes: string[];
  /** 给资源库备注用的不可变来源。 */
  name: string;
  sha: string;
  spec: SkillsAddSpec;
}

interface TreeNode {
  path: string;
  type: 'blob' | 'tree' | 'commit';
  mode?: string;
  size?: number;
}

interface TreePayload {
  tree?: TreeNode[];
  truncated?: boolean;
}

const MAX_FILES = 200;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SKILL_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

function issue(code: string, message: string): SkillsAddIssue {
  return { code, message };
}

function tokenize(raw: string): string[] {
  return (raw.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []).map((token) =>
    token.replace(/^(["'])(.*)\1$/, '$2'),
  );
}

function valueAfter(tokens: string[], index: number, flag: string): string {
  const value = tokens[index + 1];
  if (!value || value.startsWith('-')) throw new Error(`${flag} 后面要跟一个值`);
  return value;
}

/** 解析一条 skills add 命令；不是这条命令就返回 undefined，让调用方走原来的本地路径分支。 */
export function parseSkillsAdd(raw: string): SkillsAddSpec | undefined {
  const tokens = tokenize(raw.trim());
  if (!tokens.length) return undefined;
  let i = 0;
  if (tokens[i] === 'npx') {
    i += 1;
    while (tokens[i] === '-y' || tokens[i] === '--yes') i += 1;
  }
  if (tokens[i] !== 'skills' || tokens[i + 1] !== 'add') return undefined;
  i += 2;

  const positional: string[] = [];
  let skill: string | undefined;
  let branch = 'main';
  for (; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token === '--skill' || token === '-s') {
      skill = valueAfter(tokens, i, token);
      i += 1;
    } else if (token.startsWith('--skill=')) {
      skill = token.slice('--skill='.length);
    } else if (token === '--branch' || token === '-b') {
      branch = valueAfter(tokens, i, token);
      i += 1;
    } else if (token.startsWith('--branch=')) {
      branch = token.slice('--branch='.length);
    } else if (token === '-a' || token === '--agent' || token === '--agents') {
      i += 1; // 目标 agent 与工作台无关，跳过它的值
    } else if (token.startsWith('--agent=') || token.startsWith('--agents=')) {
      // 同上
    } else if (['-g', '--global', '-y', '--yes', '-f', '--force'].includes(token)) {
      // 工作台只取文件，不接受也不执行安装副作用
    } else if (token.startsWith('-')) {
      throw new Error(`skills add 不认识这个选项：${token}`);
    } else {
      positional.push(token);
    }
  }
  if (positional.length !== 1) throw new Error('skills add 只认一个仓库来源：owner/repo 或 GitHub URL');
  if (!skill || !SKILL_RE.test(skill)) throw new Error('skills add 要用 --skill 指定一个技能目录名');
  if (!branch || !NAME_RE.test(branch.replace(/\//g, '-'))) throw new Error('--branch 不是合法的分支名');

  const source = positional[0]!;
  const match =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i.exec(source) ??
    /^([^/\s]+)\/([^/\s#?]+)$/.exec(source);
  if (!match) throw new Error(`不是 GitHub 仓库来源：${source}`);
  const [, owner, repo] = match;
  if (!owner || !repo || !NAME_RE.test(owner) || !NAME_RE.test(repo)) {
    throw new Error(`不是 GitHub 仓库来源：${source}`);
  }
  return { owner, repo, skill, branch };
}

/**
 * 仓库树里找 --skill 指的那个目录。
 * 同名目录可能不止一个（如 md2wechat 既是 CLI 源码目录 cmd/md2wechat，
 * 又是技能目录 skills/md2wechat）。优先选直接含 SKILL.md 的那个，
 * 再按路径深度取最浅；否则会选中有源码却没 SKILL.md 的目录。
 */
export function selectSkillDir(tree: TreeNode[], skill: string): string | undefined {
  const dirs = tree.filter(
    (entry) => entry.type === 'tree' && (entry.path === skill || entry.path.endsWith(`/${skill}`)),
  );
  const withSkillMd = new Set(
    tree
      .filter((entry) => entry.type === 'blob' && entry.path.endsWith('/SKILL.md'))
      .map((entry) => entry.path.slice(0, -'/SKILL.md'.length)),
  );
  const rank = (path: string) => (withSkillMd.has(path) ? 0 : 1);
  dirs.sort(
    (a, b) =>
      rank(a.path) - rank(b.path) ||
      a.path.split('/').length - b.path.split('/').length ||
      a.path.localeCompare(b.path),
  );
  return dirs[0]?.path;
}

function headers(): Record<string, string> {
  const base: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': 'packhub-workbench',
    'x-github-api-version': '2022-11-28',
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) base.authorization = `Bearer ${token}`;
  return base;
}

export interface SkillsAddDeps {
  json?: <T>(url: string, requestHeaders?: Record<string, string>) => Promise<T>;
  subdir?: (source: string, subpath: string) => Promise<{ dir: string; files: string[] }>;
}

/** 取回技能目录到临时目录；失败时由调用方负责 removeUnpacked。 */
export async function stageSkillsAdd(raw: string, deps: SkillsAddDeps = {}): Promise<StagedSkillsAdd> {
  const spec = parseSkillsAdd(raw);
  if (!spec) throw new Error('不是 skills add 命令；本机路径请用 ./ 开头，或把压缩包拖进来');
  const json = deps.json ?? httpJson;
  const fetchSubdir =
    deps.subdir ?? ((source: string, subpath: string) => fetchGithubSubdir(source, subpath, { maxBytes: MAX_TOTAL_BYTES }));

  const gh = headers();
  const commit = await json<{ sha?: string }>(
    `https://api.github.com/repos/${spec.owner}/${spec.repo}/commits/${encodeURIComponent(spec.branch)}`,
    gh,
  );
  const sha = String(commit.sha ?? '').trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`没拿到 ${spec.owner}/${spec.repo}@${spec.branch} 的 commit`);

  const payload = await json<TreePayload>(
    `https://api.github.com/repos/${spec.owner}/${spec.repo}/git/trees/${sha}?recursive=1`,
    gh,
  );
  if (payload.truncated || !Array.isArray(payload.tree)) {
    throw new Error(`仓库 ${spec.owner}/${spec.repo} 的目录树太大或不完整，不能安全取回`);
  }
  const subpath = selectSkillDir(payload.tree, spec.skill!);
  if (!subpath) throw new Error(`仓库里没有找到技能目录：${spec.skill}`);

  const prefix = `${subpath}/`;
  const entries = payload.tree.filter(
    (entry) => entry.type === 'blob' && entry.mode !== '120000' && entry.path.startsWith(prefix),
  );
  if (!entries.length) throw new Error(`技能目录是空的：${subpath}`);
  if (entries.length > MAX_FILES) throw new Error(`技能目录超过 ${MAX_FILES} 个文件，先裁剪后再导入`);
  const total = entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
  if (total > MAX_TOTAL_BYTES) throw new Error(`技能目录超过 ${MAX_TOTAL_BYTES / 1024 / 1024}MB，先用压缩包导入`);
  if (!entries.some((entry) => entry.path === `${prefix}SKILL.md`)) {
    throw new Error(`技能目录里没有 SKILL.md：${subpath}`);
  }

  const pinnedSource = `github:${spec.owner}/${spec.repo}/${subpath}@${sha}`;
  let staged: { dir: string; files: string[] };
  try {
    staged = await fetchSubdir(pinnedSource, subpath);
    if (!staged.files.some((file) => file === 'SKILL.md')) throw new Error('取回的目录里没有 SKILL.md');
  } catch (err) {
    throw new Error(`取回技能文件失败：${(err as Error).message}`);
  }
  const source = `github:${spec.owner}/${spec.repo}/${subpath}@${sha}${spec.branch === 'main' ? '' : `|branch=${spec.branch.replace(/[^A-Za-z0-9._/-]/g, '-')}`}`;
  return {
    dir: staged.dir,
    files: staged.files,
    name: source,
    sha,
    spec: { ...spec, skill: subpath },
    notes: [
      `已从 skills add 命令规范化：${pinnedSource}`,
      `锁定到 commit ${sha.slice(0, 12)}；不是跟着 main 漂的分支`,
      '取回的是可编辑文件，导入后与本地资源走同一条编辑/发布链路',
    ],
  };
}

/** 便于服务端判断该走哪条识别路径。 */
export function isSkillsAddCommand(raw: string): boolean {
  return /^(?:npx\s+)?(?:-y\s+)?skills\s+add\s+/i.test(raw.trim());
}
