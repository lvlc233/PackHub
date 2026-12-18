import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type {
  Issue,
  Manifest,
  PathBase,
  Plan,
  PlanAction,
  PlanActionInput,
  ResourceSpec,
  ResourceType,
  VerifyCheck,
} from './types.ts';
import type {
  AdaptFace,
  Destination,
  DestinationContext,
  DestinationKind,
  HarnessId,
} from './harness/contract.ts';
import { requireHarness } from './harness/contract.ts';
import { interpolate, isPlainObject, canonicalize, sha256 } from './util.ts';
import { STATE_DIR } from './files.ts';
import { actionOutputs, actionTargetPath, actionToBase, actionUndo, ownedKey } from './plan-ops.ts';
import { destinationFor, layoutNamespace, PACK_ROOT } from './destinations.ts';
import type { Graph } from './graph.ts';
import { RESOURCE_KINDS, fileNameOf, type InstalledResource, type KindContext } from './kinds.ts';
import { ISSUE_CODES } from './issueCodes.ts';

export interface PlanOptions {
  /** 装到哪个宿主；不写 = 平铺到项目里 */
  harness?: HarnessId;
  /** 安装范围：项目目录 / managed home / attached home（缺省 project） */
  scope?: DestinationContext['scope'];
  /** 安装根（目标目录的绝对路径）：宿主拼绝对落点时才用得上 */
  root?: string;
  /** 宿主的 home 段（managed / attached 有） */
  home?: string;
  /**
   * 显式选中的宿主子空间（目前只有 dsh 的 profile）：给了就只装这一个。
   * 只对声明了 attached 落点的宿主有意义；不写 = 宿主自己的默认（dsh 是枚举所有已有 profile）。
   */
  profile?: string;
  packDir?: string;
  /** 这些类型的资源交给宿主/外部适配器处理，不进计划（例如全局同步时的 MCP） */
  skipResourceTypes?: ResourceType[];
  /**
   * 目标平台（`platform-arch`），由调用方注入——计划生成不读 `process.platform`。
   * 只用于给「这个平台跑不了」的警告；动作集合与 planHash 不随平台变化。
   */
  platform: string;
}

export function buildPlan(
  manifest: Manifest,
  graph: Graph,
  opts: PlanOptions,
): { plan?: Plan; issues: Issue[] } {
  const issues: Issue[] = [];
  // 落点由宿主自己回答（没有宿主就是平铺目录）；内核只按类别问「这类资源落在哪」
  const harnessSpec = opts.harness === undefined ? undefined : requireHarness(opts.harness);
  const destCtx: DestinationContext = {
    root: opts.root ?? '.',
    ...(opts.home ? { home: opts.home } : {}),
    scope: opts.scope ?? 'project',
    ...(opts.profile ? { profile: opts.profile } : {}),
  };
  const dest = destinationFor(harnessSpec, destCtx);
  // 清单插值命名空间：`${layout.skillsDir}` 之类；全部从宿主的 destination 派生
  const layout = layoutNamespace(dest);
  const scope: Record<string, unknown> = {
    vars: manifest.vars ?? {},
    layout,
  };

  const missing: string[] = [];
  const interp = (value: unknown): unknown => interpolate(value, scope, missing);

  // 持久状态目录先算出来：resources 与 verify 都可能用 ${state.<id>}
  const statePaths: Record<string, string> = {};
  const stateIds = new Set<string>();
  for (const [i, spec] of (manifest.state ?? []).entries()) {
    if (stateIds.has(spec.id)) {
      issues.push({
        code: ISSUE_CODES.duplicateStateId,
        severity: 'error',
        message: `state.id 重复：${spec.id}`,
      });
      continue;
    }
    stateIds.add(spec.id);
    const rawPath = spec.path ?? `${PACK_ROOT}/state/${spec.id}`;
    const resolvedPath = interp(rawPath);
    const rel = typeof resolvedPath === 'string' ? resolvedPath : String(rawPath);
    const normalized = normalizeStatePath(rel);
    if (!normalized) {
      issues.push({
        code: ISSUE_CODES.badStatePath,
        severity: 'error',
        message: `state[${i}].path 必须是安装根内的相对路径：${rel}`,
      });
      continue;
    }
    statePaths[spec.id] = normalized;
  }
  scope.state = statePaths;

  const actions: PlanAction[] = [];
  const counters = new Map<string, number>();
  const push = (action: PlanActionInput): PlanAction => {
    const n = (counters.get(action.op) ?? 0) + 1;
    counters.set(action.op, n);
    const next = { ...action, actionId: action.actionId ?? `${action.op}#${n}` } as PlanAction;
    actions.push(next);
    return next;
  };

  // 资源装到哪儿、本地来源在哪；文件类补丁要按这个落点算目标、按来源读上游内容
  const installed = new Map<string, InstalledResource>();

  const packBase = resolve(opts.packDir ?? '.');
  const shimEmitted = new Map<string, string>();
  /** route 用的通用 shim：导入模块、按名字取函数、把后面的参数原样传过去。每种运行时一份。 */
  const pushRouteShim = (runtime: 'node' | 'python'): string => {
    const existing = shimEmitted.get(runtime);
    if (existing) return existing;
    const rel = `${PACK_ROOT}/shim/route.${runtime === 'node' ? 'mjs' : 'py'}`;
    push({ op: 'write', to: rel, content: ROUTE_SHIM[runtime], resource: `shim:${runtime}` });
    shimEmitted.set(runtime, rel);
    return rel;
  };

  // 类型特有的物化全在 RESOURCE_KINDS 里；循环只把计划上下文递进去，不再按类型分叉
  const kindCtx: KindContext = {
    issues,
    installed,
    dest,
    packBase,
    platform: opts.platform,
    push,
    interp,
    pushRouteShim,
    usedMcpServerNames: new Set<string>(),
  };

  // 状态目录：建目录，不写文件。放在最前面，后续动作引用 ${state.x} 时目录已经存在。
  for (const spec of manifest.state ?? []) {
    const to = statePaths[spec.id];
    if (!to) continue;
    push({
      op: 'state.dir',
      to,
      retain: spec.retain ?? 'keep',
      resource: `state:${spec.id}`,
    });
  }

  const excluded = [...graph.excluded];
  for (const id of graph.order) {
    const res = graph.resources.get(id);
    if (!res) continue;
    if (opts.skipResourceTypes?.includes(res.type)) {
      excluded.push({ resource: id, reason: 'host-managed' });
      continue;
    }
    RESOURCE_KINDS[res.type].materialize(kindCtx, res);
  }

  // 二次修改：按资源定位到文件或段落，排在资源动作之后，才盖得住刚装好的东西。
  const claimed = new Map<string, string>();
  const claim = (path: string, label: string): boolean => {
    const prev = claimed.get(path);
    if (prev) {
      issues.push({
        code: ISSUE_CODES.modifyConflict,
        severity: 'error',
        message: `${path} 被两条补丁同时改：${prev}、${label}`,
      });
      return false;
    }
    claimed.set(path, label);
    return true;
  };
  const insidePack = (abs: string): boolean => abs === packBase || abs.startsWith(packBase + sep);

  for (const [i, m] of (manifest.modify ?? []).entries()) {
    const label = `modify[${i}]`;
    const resourceId = `modify#${i + 1}`;
    const info = installed.get(m.resource);
    if (!info) {
      // 未知资源由 graph 报；这里只补「资源在、但没有文件可改」这一类（mcp / config / tool）
      const res = manifest.resources.find((r) => r.id === m.resource);
      if (res && !isPlainObject(m.with)) {
        issues.push({
          code: ISSUE_CODES.modifyNotFile,
          severity: 'error',
          message: `${label}：${m.resource} 是 ${res.type}，没有可改的文件`,
        });
      }
      continue; // 参数补丁由 graph 合并
    }
    if (isPlainObject(m.with)) continue;

    const value = m.with;
    const where = m.where ?? 'replace';
    const isPath = typeof value === 'string' && isPackPath(value, packBase);
    const fileRel = m.file ? normalizeRel(m.file) : undefined;
    if (m.file && !fileRel) {
      issues.push({ code: ISSUE_CODES.modifyInvalid, severity: 'error', message: `${label}：file 必须是包内的相对路径：${m.file}` });
      continue;
    }
    if (info.kind === 'file' && fileRel && fileRel !== fileNameOf(info.to)) {
      issues.push({
        code: ISSUE_CODES.modifyInvalid,
        severity: 'error',
        message: `${label}：${m.resource} 是单文件资源，file 只能是 ${fileNameOf(info.to)}`,
      });
      continue;
    }

    const absWith = isPath ? resolve(packBase, value) : undefined;
    if (absWith) {
      if (!insidePack(absWith)) {
        issues.push({ code: ISSUE_CODES.modifyOutsidePack, severity: 'error', message: `${label}：指向包目录之外：${value}` });
        continue;
      }
      if (!existsSync(absWith)) {
        issues.push({ code: ISSUE_CODES.modifySourceMissing, severity: 'error', message: `${label}：找不到 ${value}` });
        continue;
      }
    }
    const withIsDir = absWith ? statSync(absWith).isDirectory() : false;

    // 目标文件（相对安装根）：目录资源必须写 file，单文件资源就是它自己
    const targetPath = info.kind === 'file' ? info.to : fileRel ? `${info.to}/${fileRel}` : undefined;

    if (withIsDir) {
      if (m.file || m.at || where !== 'replace') {
        issues.push({
          code: ISSUE_CODES.modifyInvalid,
          severity: 'error',
          message: `${label}：目录补丁不带 file / at / where——整目录逐个文件叠上去`,
        });
        continue;
      }
      const relDir = String(value).replace(/^\.\//, '').replace(/\/+$/, '');
      const files = walkFiles(absWith!);
      if (files.length === 0) {
        issues.push({ code: ISSUE_CODES.modifyEmpty, severity: 'warning', message: `${label}：目录是空的：${value}` });
      }
      for (const rel of files) {
        const to = `${info.to}/${rel}`;
        if (!claim(to, label)) continue;
        push({
          op: 'write',
          from: `${relDir}/${rel}`,
          to,
          ...baseField(info.base),
          resource: resourceId,
        });
      }
      continue;
    }

    if (!targetPath) {
      issues.push({
        code: ISSUE_CODES.modifyNeedsFile,
        severity: 'error',
        message: `${label}：${m.resource} 是目录资源，要写 file 指明改哪个文件`,
      });
      continue;
    }

    // 按锚点改一段 / 删一段：要读上游正文，只有本地来源读得到
    if (m.at) {
      if (info.from === undefined) {
        issues.push({
          code: ISSUE_CODES.modifyRemoteUnsupported,
          severity: 'error',
          message: `${label}：${m.resource} 是远程资源，正文要等安装时才取回；只能整文件替换或删除`,
        });
        continue;
      }
      const upstreamAbs = info.kind === 'file' ? resolve(packBase, info.from) : resolve(packBase, info.from, fileRel ?? '');
      if (!existsSync(upstreamAbs)) {
        issues.push({
          code: ISSUE_CODES.modifyFileMissing,
          severity: 'error',
          message: `${label}：上游没有这个文件：${m.file ?? info.from}`,
        });
        continue;
      }
      const upstream = readFileSync(upstreamAbs, 'utf8');
      const replacement = value === null ? null : isPath ? readFileSync(absWith!, 'utf8') : value;
      const applied = applyAnchor(upstream, m.at, where, replacement, m.nth);
      if (!applied.ok) {
        if (applied.reason === 'missing') {
          issues.push({
            code: ISSUE_CODES.modifyAnchorMissing,
            severity: 'error',
            message: `${label}：找不到锚点「${m.at}」`,
          });
        } else if (applied.reason === 'out-of-range') {
          issues.push({
            code: ISSUE_CODES.modifyNthOutOfRange,
            severity: 'error',
            message: `${label}：锚点「${m.at}」只有 ${applied.count} 处，nth: ${m.nth} 超出范围（1..${applied.count}）`,
          });
        } else {
          const list = applied.candidates
            .map((c, i) => `  ${i + 1}. 第 ${c.line} 行${c.parent ? `（上面最近的标题：${c.parent}）` : ''}`)
            .join('\n');
          issues.push({
            code: ISSUE_CODES.modifyAnchorAmbiguous,
            severity: 'error',
            message: `${label}：锚点「${m.at}」命中 ${applied.candidates.length} 处，补丁不知道改哪个：\n${list}\n用 nth 指定第几个：at: '${m.at}', nth: 1`,
          });
        }
        continue;
      }
      if (applied.text === upstream) {
        issues.push({ code: ISSUE_CODES.modifyNoop, severity: 'warning', message: `${label}：改完和原文一样，这条补丁可能过期了` });
        continue;
      }
      if (!claim(targetPath, label)) continue;
      push({
        op: 'write',
        to: targetPath,
        ...baseField(info.base),
        content: applied.text,
        resource: resourceId,
      });
      continue;
    }

    if (where !== 'replace') {
      issues.push({ code: ISSUE_CODES.modifyInvalid, severity: 'error', message: `${label}：where 要配合 at 用` });
      continue;
    }
    if (!claim(targetPath, label)) continue;
    if (value === null) {
      push({ op: 'delete', to: targetPath, ...baseField(info.base), resource: resourceId });
    } else if (isPath) {
      push({
        op: 'write',
        from: value.replace(/^\.\//, ''),
        to: targetPath,
        ...baseField(info.base),
        resource: resourceId,
      });
    } else {
      push({
        op: 'write',
        to: targetPath,
        ...baseField(info.base),
        content: value,
        resource: resourceId,
      });
    }
  }

  // 宿主适配器：把带标签的资源接到宿主自己的面上。
  // 内核只递资源、标签与落点，不判断标签含义、不裁剪能力；不认的标签返回空数组，静默降级。
  const adaptFaces: { face: AdaptFace; resource: string }[] = [];
  if (harnessSpec?.adapt) {
    // 适配器读正文的能力由计划给，边界也在这里：只能读包目录内的文件
    const read = (rel: string): string | undefined => {
      const abs = resolve(packBase, rel.replace(/^\.\//, ''));
      if (abs !== packBase && !abs.startsWith(packBase + sep)) return undefined;
      if (!existsSync(abs) || !statSync(abs).isFile()) return undefined;
      return readFileSync(abs, 'utf8');
    };
    for (const res of manifest.resources) {
      if (!graph.resources.has(res.id)) continue;
      const info = installed.get(res.id);
      const faces = harnessSpec.adapt({
        resource: res,
        tags: res.tags ?? [],
        layout,
        scope: destCtx.scope,
        ...(info ? { installed: info } : {}),
        read,
      });
      for (const face of faces) adaptFaces.push({ face, resource: res.id });
    }
  }

  // 面不是动作：file 面转成已有的 write，路径与资源动作同等参与冲突检测
  const adaptedPaths = new Set<string>();
  for (const { face, resource } of adaptFaces) {
    if (face.kind !== 'file') continue;
    const claimedBy = actions.find((a) => actionTargetPath(a) === face.path);
    if (claimedBy || adaptedPaths.has(face.path)) {
      issues.push({
        code: ISSUE_CODES.adaptConflict,
        severity: 'error',
        message: `适配器要写的 ${face.path} 已被占用（${resource}）；宿主适配器不能覆盖资源与补丁的产物`,
      });
      continue;
    }
    adaptedPaths.add(face.path);
    push({
      op: 'write',
      to: face.path,
      ...baseField(face.base),
      content: face.content,
      resource: `adapt:${resource}`,
    });
  }

  // 宿主的指令面：由清单里的资源和调整事实派生，不写作者手写的前置散文。
  // 适配器给的 instruction 面并进同一块，位置在 capability 清单之前——常驻注入，只收短句。
  const adaptLines = adaptFaces
    .filter((f): f is { face: Extract<AdaptFace, { kind: 'instruction' }>; resource: string } => f.face.kind === 'instruction')
    .map((f) => f.face.text.trim())
    .filter(Boolean);
  const instructionDest = dest('instruction');
  if (instructionDest.path) {
    push({
      op: 'instruction',
      file: instructionDest.path,
      ...baseField(instructionDest.base),
      blockId: manifest.metadata.name,
      content: instructionBlock(manifest, graph, layout, statePaths, adaptLines),
    });
  }

  for (const [i, spec] of (manifest.install?.exec ?? []).entries()) {
    push({
      op: 'exec',
      command: interp(spec.command) as string,
      args: interp(spec.args ?? []) as string[],
      ...(spec.cwd ? { cwd: interp(spec.cwd) as string } : {}),
      ...(spec.env ? { env: interp(spec.env) as Record<string, string> } : {}),
      ...(spec.timeout ? { timeout: spec.timeout } : {}),
      approval: 'required',
      actionId: `exec#${i + 1}`,
    });
  }

  const verify = (manifest.verify ?? []).map((check) => {
    const resolved = interp(check) as VerifyCheck;
    if (resolved.type === 'knowledge-integrity') {
      // 计划里带上期望哈希，校验时才能核对「装进来的字节」而不是只看文件在不在
      const integrity =
        graph.resources.get(resolved.resource)?.integrity ??
        manifest.resources.find((r) => r.id === resolved.resource)?.integrity;
      if (integrity) resolved.integrity = integrity;
    }
    return resolved;
  });
  for (const key of new Set(missing)) {
    issues.push({
      code: ISSUE_CODES.undefinedVariable,
      severity: 'error',
      message: `模板变量未定义：\${${key}}`,
    });
  }

  // 基准校验：只有适配器能给 home / absolute；absolute 必须是绝对路径（写错比拒绝更贵）
  issues.push(...destinationBaseIssues(dest, destCtx));
  // 适配器在 plan 期自己发现的问题（例如 dsh 的 profile 不存在 / 一个都没有）
  issues.push(...destinationIssues(dest));
  issues.push(...actionBaseIssues(actions));

  issues.push(...detectConflicts(actions, opts.harness));

  if (issues.some((i) => i.severity === 'error')) return { issues };

  const plan: Omit<Plan, 'planHash'> = {
    apiVersion: 'packhub.dev/plan/v0',
    pack: { name: manifest.metadata.name, version: manifest.metadata.version },
    // 平铺目录时字段不出现：计划 JSON 里有没有 harness 就是「装没装到某个宿主」
    ...(opts.harness ? { harness: opts.harness } : {}),
    actions,
    excluded,
    verify,
  };
  return { plan: { ...plan, planHash: sha256(canonicalize(plan)) }, issues };
}

/* ---------- 覆盖与冲突 ---------- */

/** 动作上的 `toBase`：默认 root 不写字段（旧计划 JSON 逐字节不变）。 */
function baseField(base: PathBase | undefined): { toBase?: PathBase } {
  return base && base !== 'root' ? { toBase: base } : {};
}

const DESTINATION_KINDS: DestinationKind[] = [
  'skill',
  'knowledge',
  'prompt',
  'mcp',
  'instruction',
  'bin',
  'config',
  'cache',
  'book',
];

/**
 * 适配器声明的落点先自检：absolute 必须是绝对路径；home 必须有 home 段。
 * 这是「绝对路径只来自适配器」的第一道门：清单没有字段能改 base，插值也只会拿到字符串。
 */
function destinationBaseIssues(
  dest: (kind: DestinationKind) => { path: string; base?: PathBase; paths?: { path: string; base?: PathBase }[] },
  ctx: DestinationContext,
): Issue[] {
  const issues: Issue[] = [];
  for (const kind of DESTINATION_KINDS) {
    const { path, base, paths } = dest(kind);
    // 多落点（dsh attached 的每个 profile patch）逐个查：每一项都能带自己的基准
    const items = paths && paths.length > 0 ? paths : [{ path, base }];
    for (const item of items) {
      if (!item.path) continue;
      if (item.base === 'absolute' && !isAbsolute(item.path)) {
        issues.push({
          code: ISSUE_CODES.badDestinationBase,
          severity: 'error',
          message: `destination('${kind}') 声明 base: absolute，但路径不是绝对路径：${item.path}`,
          path: `destination.${kind}`,
        });
      }
      if (item.base === 'home' && !ctx.home) {
        issues.push({
          code: ISSUE_CODES.badDestinationBase,
          severity: 'error',
          message: `destination('${kind}') 声明 base: home，但这个安装范围没有 home 段：${item.path}`,
          path: `destination.${kind}`,
        });
      }
    }
  }
  return issues;
}

/**
 * 适配器自己报的 plan 期问题（`Destination.issues`）：八类落点各收一次，按 code + message 去重。
 * 适配器可能被多次调用（base 校验、插值），同一条问题不该在输出里重复。
 */
function destinationIssues(dest: (kind: DestinationKind) => Destination): Issue[] {
  const out: Issue[] = [];
  const seen = new Set<string>();
  for (const kind of DESTINATION_KINDS) {
    for (const issue of dest(kind).issues ?? []) {
      const key = `${issue.code}\u0000${issue.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(issue);
    }
  }
  return out;
}

/** 动作落点兜底：即使适配器把 base 带到了动作上，absolute 仍必须是绝对路径。 */
function actionBaseIssues(actions: readonly PlanAction[]): Issue[] {
  const issues: Issue[] = [];
  for (const action of actions) {
    const base = actionToBase(action);
    const target = actionTargetPath(action);
    if (target && base === 'absolute' && !isAbsolute(target)) {
      issues.push({
        code: ISSUE_CODES.badDestinationBase,
        severity: 'error',
        message: `动作 ${action.actionId} 的落点是 absolute，但路径不是绝对路径：${target}`,
      });
    }
    // 多落点的动作每个文件各自的基准也要查
    if (action.op !== 'register.mcp' || !action.paths) continue;
    for (const item of action.paths) {
      if ((item.base ?? 'root') !== 'absolute' || isAbsolute(item.path)) continue;
      issues.push({
        code: ISSUE_CODES.badDestinationBase,
        severity: 'error',
        message: `动作 ${action.actionId} 的落点是 absolute，但路径不是绝对路径：${item.path}`,
      });
    }
  }
  return issues;
}

/** 递归列出目录下所有文件（posix 相对路径）。 */
function walkFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      // 覆盖层经常要改 .packhub/ 下的文件，不能把点目录一律跳过
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const abs = resolve(dir, entry.name);
      if (entry.isDirectory()) walk(abs, rel);
      else if (statSync(abs).isFile()) out.push(rel);
    }
  };
  walk(root, '');
  return out.sort();
}

function normalizeRel(p: string): string {
  return p.replace(/^\.\//, '').replace(/\/+$/, '') || '.';
}

/** 状态目录路径：安装根内的相对 POSIX 路径；绝对路径、盘符与 .. 一律拒绝。 */
function normalizeStatePath(value: string): string | null {
  const rel = value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!rel || rel === '.') return null;
  if (/^([a-zA-Z]:\/|\/)/.test(rel)) return null;
  if (rel.split('/').some((part) => part === '..')) return null;
  return rel;
}

function flattenKeys(value: unknown, prefix = ''): string[] {
  if (!isPlainObject(value)) return prefix ? [prefix] : [];
  const keys: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    const next = prefix ? `${prefix}.${k}` : k;
    if (isPlainObject(v)) keys.push(...flattenKeys(v, next));
    else keys.push(next);
  }
  return keys;
}

function readStructured(packDir: string, rel: string): unknown {
  const abs = resolve(packDir, rel);
  if (!existsSync(abs)) return {};
  const text = readFileSync(abs, 'utf8');
  return /\.json$/i.test(rel) ? JSON.parse(text) : (parseYaml(text) ?? {});
}

/**
 * 同一个目标被两个来源写、或者同一个配置键被两处改，都算冲突。
 * 参与冲突的路径全部由 `PLAN_OPS.paths` 派生（与快照 / 版本镜像 / 所有权同口径）：
 * `fetch` 的落点算产出，`state.dir` 只是目录声明、不产出文件，因此不进文件冲突集合。
 * 共享文件的改动按键合并（`register.mcp` 的 `duplicate-mcp-server`、`instruction` 的块 id），
 * 不按整文件判；其余 op 的落点都是真文件产出，撞了就算冲突。
 * 状态目录另判：同一目录挂两个 id 是清单错误（卸载时 retain 会打架），单独报
 * `duplicate-state-path`，不塞回输出路径集合。
 */
function detectConflicts(actions: PlanAction[], harness: HarnessId | undefined): Issue[] {
  const issues: Issue[] = [];
  const fsPaths = new Map<string, { id: string; modify: boolean }[]>();
  const configKeys = new Map<string, string[]>();
  const stateDirs = new Map<string, { id: string; retain: string }[]>();
  const shape = { harness, actions };

  for (const a of actions) {
    if (a.op === 'state.dir') {
      const id = (a.resource ?? a.actionId).replace(/^state:/, '');
      stateDirs.set(a.to, [...(stateDirs.get(a.to) ?? []), { id, retain: a.retain }]);
      continue;
    }
    const undo = actionUndo(a);
    if (undo === 'restore-shared' || undo === 'strip-block') continue;
    const isModify = (a.resource ?? '').startsWith('modify#');
    for (const output of actionOutputs(a, shape)) {
      const key = ownedKey(output);
      const list = fsPaths.get(key) ?? [];
      list.push({ id: a.actionId, modify: isModify });
      fsPaths.set(key, list);
    }
    if (a.op === 'register.mcp') {
      const path = ownedKey({ path: a.path ?? `${STATE_DIR}/config.json`, base: actionToBase(a) });
      // 条目挂在哪个对象路径下由宿主的 MCP 方言决定（缺省 mcpServers）；
      // 数组文件（dsh patch）里按条目 id 认领，键就是 entryId
      const configPath = (a.configPath ?? ['mcpServers']).join('.');
      const key = a.entryId ?? a.resource ?? 'mcp';
      const composite = `${path}::${configPath}.${key}`;
      configKeys.set(composite, [...(configKeys.get(composite) ?? []), a.actionId]);
    }
  }

  for (const [path, entries] of stateDirs) {
    if (entries.length < 2) continue;
    const who = entries.map((e) => `state:${e.id}（retain: ${e.retain}）`).join('、');
    const retains = new Set(entries.map((e) => e.retain));
    issues.push({
      code: ISSUE_CODES.duplicateStatePath,
      severity: 'error',
      message:
        retains.size > 1
          ? `状态目录 ${path} 被多个 state 声明且 retain 不一致：${who}；卸载时删还是留没有唯一答案`
          : `状态目录 ${path} 被多个 state 声明：${who}；同一目录只能挂一个 id`,
    });
  }

  for (const [path, entries] of fsPaths) {
    const producers = entries.filter((e) => !e.modify);
    if (producers.length > 1) {
      issues.push({
        code: ISSUE_CODES.outputConflict,
        severity: 'error',
        message: `${path} 被多个动作同时写：${producers.map((p) => p.id).join(', ')}`,
      });
    }
  }

  for (const [composite, ids] of configKeys) {
    if (ids.length > 1) {
      const [path, key] = composite.split('::');
      issues.push({
        code: ISSUE_CODES.duplicateMcpServer,
        severity: 'error',
        message: `${path} 的 ${key} 被多处登记：${ids.join(', ')}（后写的会静默赢，必须显式定夺）`,
      });
    }
  }

  return issues;
}

/**
 * `with` / `context` 是路径还是内联文本。
 *
 * 只认显式包内路径：`./`、`../`、POSIX 绝对、盘符、UNC。历史清单里可能写成
 * `scheme:` 形式（旧注释说 scheme 也算路径），但作者面的 `--with` 常以「TODO:」「Note:」
 * 开头——按 scheme 一律当路径会把正文读成文件（issue: modify-source-missing）。
 * 折中：scheme 形式只有包内真的存在这个文件时才算路径，其余按内联文本。
 */
const EXPLICIT_PACK_PATH_RE = /^(\.\.?[\\/]|\/|[A-Za-z]:[\\/]|\\\\)/;
const LEGACY_SCHEME_PATH_RE = /^[a-z][a-z0-9+.-]*:\//i;

function isPackPath(value: string, packBase: string): boolean {
  if (EXPLICIT_PACK_PATH_RE.test(value)) return true;
  return LEGACY_SCHEME_PATH_RE.test(value) && existsSync(resolve(packBase, value));
}

/**
 * route 模式的通用 shim：argv 是 `<模块> <函数> <参数…>`，
 * 导入模块、取函数、把后面的参数原样传过去。不解析参数、不做 schema。
 */
const ROUTE_SHIM: Record<'node' | 'python', string> = {
  python: `import importlib.util, json, sys
module_path, fn = sys.argv[1], sys.argv[2]
spec = importlib.util.spec_from_file_location("packhub_tool", module_path)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
result = getattr(mod, fn)(*sys.argv[3:])
if result is not None:
    sys.stdout.write(result if isinstance(result, str) else json.dumps(result, ensure_ascii=False))
    sys.stdout.write("\\n")
`,
  node: `import { pathToFileURL } from 'node:url';
const [modulePath, fn, ...rest] = process.argv.slice(2);
const mod = await import(pathToFileURL(modulePath).href);
const out = await mod[fn](...rest);
if (out !== undefined) {
  process.stdout.write(typeof out === 'string' ? out : JSON.stringify(out));
  process.stdout.write('\\n');
}
`,
};

export interface AnchorCandidate {
  /** 1 起的行号 */
  line: number;
  /** 这行上面最近的标题，给人认位置用 */
  parent?: string;
}

/**
 * 在正文里定位 `at` 并替换 / 插入 / 删除。
 * - `at` 以 `#` 开头：整节，从这行到下一个同级或更高级标题
 * - 否则：按整行匹配
 * 命中多处时用 `nth` 指定第几个；不给就要求唯一，不猜。
 */
export function applyAnchor(
  text: string,
  at: string,
  where: 'replace' | 'before' | 'after',
  replacement: string | null,
  nth?: number,
):
  | { ok: true; text: string }
  | { ok: false; reason: 'missing' }
  | { ok: false; reason: 'ambiguous'; candidates: AnchorCandidate[] }
  | { ok: false; reason: 'out-of-range'; count: number } {
  const firstEol = /\r\n|\n/.exec(text);
  const eol = firstEol ? firstEol[0] : '\n';
  const trailing = /\r?\n$/.test(text);
  const lines = text.split(/\r?\n/);
  if (trailing) lines.pop();
  const needle = at.trim();
  const hits: number[] = [];
  lines.forEach((line, i) => {
    if (line.trim() === needle) hits.push(i);
  });
  if (hits.length === 0) return { ok: false, reason: 'missing' };

  let start: number;
  if (nth !== undefined) {
    if (!Number.isInteger(nth) || nth < 1 || nth > hits.length) {
      return { ok: false, reason: 'out-of-range', count: hits.length };
    }
    start = hits[nth - 1]!;
  } else {
    if (hits.length > 1) {
      return {
        ok: false,
        reason: 'ambiguous',
        candidates: hits.map((i) => ({ line: i + 1, parent: nearestHeading(lines, i) })),
      };
    }
    start = hits[0]!;
  }

  let end = start + 1;
  if (needle.startsWith('#')) {
    const level = (needle.match(/^#+/) ?? ['#'])[0]!.length;
    while (end < lines.length) {
      const m = (lines[end] ?? '').match(/^(#{1,6})\s/);
      if (m && m[1]!.length <= level) break;
      end += 1;
    }
  }
  const block = replacement === null ? [] : splitBlock(replacement, eol);
  if (where === 'before') lines.splice(start, 0, ...block);
  else if (where === 'after') lines.splice(end, 0, ...block);
  else lines.splice(start, end - start, ...block);
  return { ok: true, text: lines.join(eol) + (trailing ? eol : '') };
}

/** 这一行上面最近的标题：报错时让人认出是哪个块。 */
function nearestHeading(lines: string[], index: number): string | undefined {
  for (let i = index - 1; i >= 0; i--) {
    if (/^#{1,6}\s+/.test(lines[i] ?? '')) return (lines[i] ?? '').trim();
  }
  return undefined;
}

/** 替换内容自带结尾换行时，按行切开不要多出空行。 */
function splitBlock(text: string, eol: string): string[] {
  // 替换文本的换行可能与原文不同（CRLF 原文 + LF 文件）：统一按行切，再由调用方用原文 eol 拼回
  const normalized = text.replace(/\r\n/g, '\n');
  const body = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return body.split('\n');
}

/**
 * 给宿主的说明块：这个包调整了什么、能力与文件在哪儿。
 *
 * 不写作者手写的体验散文。调整事实从 `manifest.adjust` 派生：
 * 排除了谁、调了什么、补了哪段。模型读到的是装完的真实状态，
 * 不是一个可以原样搬进 AGENTS.md 的段落。
 */
function instructionBlock(
  manifest: Manifest,
  graph: Graph,
  layout: Record<string, string>,
  statePaths: Record<string, string>,
  adaptLines: string[],
): string {
  const active = manifest.resources.filter((r) => graph.resources.has(r.id));
  // 任务书是进度层，不是可调用的能力：单列一节，所有宿主同一条入口。
  const books = active.filter((r) => r.type === 'book');
  const stateLines = (manifest.state ?? [])
    .filter((spec) => statePaths[spec.id])
    .map((spec) => {
      const keep = (spec.retain ?? 'keep') === 'keep' ? '卸载保留' : '卸载删除';
      const note = spec.description ? `：${spec.description}` : '';
      return `- \`${spec.id}\` → \`${statePaths[spec.id]}\`（${keep}）${note}`;
    });
  const adjustLines: string[] = [];
  for (const item of manifest.adjust?.exclude ?? []) {
    adjustLines.push(`- 排除：\`${item.part}\`${item.reason ? `（${item.reason}）` : ''}`);
  }
  for (const item of manifest.adjust?.tune ?? []) {
    const keys = Object.keys(item.config).join('、');
    adjustLines.push(
      `- 调整：\`${item.part}\`${keys ? `（${keys}）` : ''}${item.note ? ` · ${item.note}` : ''}`,
    );
  }
  for (const item of manifest.adjust?.patch ?? []) {
    const where = [item.file, item.at].filter(Boolean).join(' · ');
    adjustLines.push(
      `- 补丁：\`${item.part}\`${where ? `（${where}）` : ''}${item.note ? ` · ${item.note}` : ''}`,
    );
  }
  const commands = active.flatMap((r) =>
    (r.commands ?? []).map((c) => {
      const first = c.usage.split('\n').find((l) => l.trim())?.trim() ?? c.usage.trim();
      return `- \`${c.name}\`${c.async ? '（异步调度）' : ''}：${first}`;
    }),
  );
  const lines: string[] = [
    `这个项目装了一个整合包：**${manifest.metadata.title ?? manifest.metadata.name}**（${manifest.metadata.version}）。`,
    '',
    manifest.metadata.description ?? '',
    ...(adaptLines.length > 0 ? ['', ...adaptLines] : []),
    ...(adjustLines.length > 0 ? ['', '这个包对材料做了什么：', ...adjustLines] : []),
    ...(books.length > 0
      ? [
          '',
          '任务书（人机共用的进度页）：',
          ...books.map((r) => {
            const sum = (r.summary ?? '').replace(/[。.!！;；]\s*$/, '');
            return `- \`${r.id}\`${sum ? `：${sum}` : ''}。用 \`pal book --json\` 看关键目标 goals 和可做任务 available，多本书时各命令加 \`--book ${r.id}\`。按用户想要的结果选任务，用 \`pal book show <任务id> --json\` 读做法、验收、前置和本包调整后的资源。缺前置时说明原因，不按数组顺序逐项执行。产物齐了用 \`pal book advance <步骤id>\` 核实。仅在人明确确认后用 \`pal book confirm <步骤id>\`。`;
          }),
        ]
      : []),
    '',
    '可用的能力：',
    ...active
      .filter((r) => r.type !== 'book')
      .map((r) => `- \`${r.id}\`（${r.type}）${r.summary ? `：${r.summary}` : ''}`),
    ...(commands.length > 0 ? ['', '可用的命令：', ...commands] : []),
    '',
    '文件位置：',
    `- skills：\`${layout.skillsDir}\``,
    `- 知识：\`${layout.knowledgeDir}\``,
    `- 提示词：\`${layout.promptsDir}\``,
    `- 工具入口：\`${layout.binDir}\``,
    `- 配置片段：\`${layout.configDir}\``,
    `- MCP 配置：\`${layout.configFile}\``,
    ...(stateLines.length > 0 ? ['', '持久状态（数据，不是包产物）：', ...stateLines] : []),
  ];
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
}
