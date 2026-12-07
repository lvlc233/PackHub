// 作者命令：new / add / wire / explain / check / build / ship / import / diff。
// 命令只解析参数、调 authoring、排版输出；判定逻辑都在 @packhub/authoring。

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { EXIT, command, json, problemRaw, say, stop } from '../emit.ts';
import {
  addPart,
  build,
  checkPack,
  compareV0,
  describeEdit,
  diffPack,
  editPart,
  explainPack,
  importV0,
  planIntent,
  verifyIntent,
  removeEdit,
  ingest,
  ingestScan,
  loadIntentFile,
  newPack,
  shipPack,
  wirePart,
  type CheckResult,
  type AuthorIssue,
  type IngestProposal,
  type IntentEdit,
  type PartKind,
} from '@packhub/authoring';

const KINDS = ['skill', 'mcp', 'doc', 'command', 'config'] as const;
const KIND_LABEL: Record<string, string> = { skill: '技能', mcp: '工具服务', doc: '资料', command: '命令', config: '配置' };
const API = {
  new: 'packhub.dev/author-new/v0',
  add: 'packhub.dev/author-add/v0',
  wire: 'packhub.dev/author-wire/v0',
  explain: 'packhub.dev/author-explain/v0',
  check: 'packhub.dev/author-check/v0',
  build: 'packhub.dev/author-build/v0',
  plan: 'packhub.dev/author-plan/v0',
  verify: 'packhub.dev/author-verify/v0',
  ship: 'packhub.dev/author-ship/v0',
  import: 'packhub.dev/author-import/v0',
  diff: 'packhub.dev/author-diff/v0',
  edit: 'packhub.dev/author-edit/v0',
};

/**
 * 退出码单点：清单/参数/前置条件错 = 2，动作/校验/外部失败 = 1。
 * 按 issue code 分类；同一组 issues 在人读与 JSON 两种模式下都走这里，避免同错不同码。
 */
const RUNTIME_CODES = new Set(['check', 'require', 'verify', 'lock', 'compare', 'import', 'build']);

function exitFor(issues: AuthorIssue[]): 1 | 2 {
  const errors = issues.filter((issue) => issue.severity === 'error');
  if (errors.length === 0) return EXIT.RUNTIME;
  return errors.every((issue) => RUNTIME_CODES.has(issue.code)) ? EXIT.RUNTIME : EXIT.USAGE;
}

function fail(issues: AuthorIssue[], jsonMode: boolean, code: 1 | 2 = EXIT.RUNTIME, apiVersion = 'packhub.dev/author-cli/v0'): never {
  if (jsonMode) json({ apiVersion, ok: false, issues });
  else for (const issue of issues) printIssue(issue);
  stop(code);
}

function printIssue(issue: AuthorIssue): void {
  const where = issue.file ? `${issue.file}${issue.line ? `:${issue.line}` : ''}${issue.field ? ` [${issue.field}]` : ''}` : '';
  problemRaw(`x ${where ? `${where} ` : ''}${issue.message}`);
}

function packVersion(dir: string): string | undefined {
  try {
    return loadIntentFile(`${dir.replace(/[\\/]+$/, '')}/pack.yaml`).intent.pack.version;
  } catch {
    return undefined;
  }
}

function stampVersion(dir: string): string | undefined {
  try {
    const stamp = JSON.parse(readFileSync(`${dir.replace(/[\\/]+$/, '')}/build/stamp.json`, 'utf8'));
    return typeof stamp.version === 'string' ? stamp.version : undefined;
  } catch {
    return undefined;
  }
}

function list(value: unknown): string[] {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 写完 pack.yaml 后重读 edits；调用方已经确认过文件可解析，读失败也降级成空数组。 */
function readEdits(dir: string): IntentEdit[] {
  try {
    return loadIntentFile(join(dir, 'pack.yaml')).intent.edits ?? [];
  } catch {
    return [];
  }
}

export const newCommand = command({
  meta: { name: 'new', description: '新建一个整合包（写 pack.yaml 与 .gitignore）' },
  args: {
    name: { type: 'positional', required: true, description: 'owner/name' },
    dir: { type: 'positional', required: false, default: '.', description: '写到哪个目录' },
    json: { type: 'boolean', default: false },
  },
  run({ args }) {
    const result = newPack({ name: String(args.name), dir: resolve(String(args.dir)) });
    if (!result.ok) fail(result.issues, Boolean(args.json), exitFor(result.issues), API.new);
    if (args.json) {
      json({ apiVersion: API.new, ok: true, file: result.file });
      return;
    }
    say(`创建 ${result.file}`);
    say('下一步：packhub add <路径>（自动识别资源），然后 packhub check');
  },
});

export const addCommand = command({
  meta: { name: 'add', description: '追加一个部件；给路径时自动识别资源（技能 / MCP / 资料 / 命令 / 配置），先预览再 --yes 写入' },
  args: {
    kind: { type: 'positional', required: false, description: `部件种类（${KINDS.join(' | ')}），或直接给一个路径让系统识别` },
    from: { type: 'positional', required: false, description: './路径、npm:包@版本、https://… 或 github:作者/仓库@ref' },
    dir: { type: 'string', default: '.', description: 'Pack 目录' },
    scan: { type: 'string', description: '扫描一个目录，列出里面认得出的资源（配合 --yes 一次导入）' },
    yes: { type: 'boolean', default: false, description: '确认写入 pack.yaml（默认只预览）' },
    fix: { type: 'boolean', default: false, description: '补写技能 SKILL.md 的 frontmatter（只对技能）' },
    json: { type: 'boolean', default: false },
    as: { type: 'string', description: '部件 id（默认从来源推导）' },
    role: { type: 'string', description: '资料角色：knowledge（默认）| prompt' },
    args: { type: 'string', description: 'mcp 的启动参数，空格分隔（覆盖默认）' },
    token: { type: 'string', description: '凭证环境变量名' },
    transport: { type: 'string', description: 'stdio | http' },
    integrity: { type: 'string', description: '远程来源的摘要' },
    needs: { type: 'string', description: '需要的部件 id，逗号分隔' },
    command: { type: 'string', description: '命令部件的 name=run[,name=run]（usage 默认等于 name）' },
  },
  run({ args }) {
    const dir = resolve(String(args.dir));
    const jsonMode = Boolean(args.json);

    if (args.scan) {
      const result = ingestScan({ dir, source: resolve(String(args.scan)), apply: Boolean(args.yes), fix: Boolean(args.fix) });
      if (jsonMode) {
        json({ apiVersion: API.add, ok: result.ok, proposals: result.proposals, applied: result.applied, issues: result.issues });
        if (!result.ok) stop(exitFor(result.issues));
        return;
      }
      for (const proposal of result.proposals) printProposal(proposal);
      if (!result.ok) fail(result.issues, false, exitFor(result.issues), API.add);
      say(result.applied.length ? `已导入 ${result.applied.length} 个部件` : '未写入；加 --yes 写入');
      return;
    }

    const first = args.kind ? String(args.kind) : '';
    const second = args.from ? String(args.from) : '';
    const looksLikePath = first !== '' && (existsSync(resolve(first)) || first.startsWith('./') || first.startsWith('../') || /^[A-Za-z]:[\\/]/.test(first));
    if (!KINDS.includes(first as PartKind) && (looksLikePath || (first !== '' && second === ''))) {
      const result = ingest({
        dir,
        from: first,
        apply: Boolean(args.yes),
        fix: Boolean(args.fix),
        ...(args.as ? { as: String(args.as) } : {}),
      });
      if (jsonMode) {
        json({ apiVersion: API.add, ok: result.ok, proposals: result.proposals, applied: result.applied, issues: result.issues });
        if (!result.ok) stop(exitFor(result.issues));
        return;
      }
      if (result.proposals[0]) printProposal(result.proposals[0]);
      if (!result.ok) fail(result.issues, false, exitFor(result.issues), API.add);
      say(result.applied.length ? `已导入 ${result.applied[0]}` : '未写入；加 --yes 写入');
      return;
    }

    const kind = first as PartKind;
    if (!KINDS.includes(kind)) fail([{ code: 'usage', file: '', line: 1, field: 'kind', message: `不认识的部件种类：${kind}（可选 ${KINDS.join(' / ')}）`, severity: 'error' }], jsonMode, EXIT.USAGE, API.add);
    if (!second) fail([{ code: 'usage', file: '', line: 1, field: 'from', message: '缺来源：给一个路径让系统识别，或写 <kind> <来源>', severity: 'error' }], jsonMode, EXIT.USAGE, API.add);
    const commands = list(args.command).map((pair) => {
      const [name, run, usage] = pair.split('=');
      return { name: name ?? '', run: run ?? name ?? '', ...(usage ? { usage } : {}) };
    });
    const result = addPart({
      dir,
      kind,
      from: second,
      ...(args.as ? { as: String(args.as) } : {}),
      ...(args.role ? { role: String(args.role) as 'knowledge' | 'prompt' } : {}),
      ...(args.args ? { args: String(args.args).split(' ').filter(Boolean) } : {}),
      ...(args.token ? { token: String(args.token) } : {}),
      ...(args.transport ? { transport: String(args.transport) as 'stdio' | 'http' } : {}),
      ...(args.integrity ? { integrity: String(args.integrity) } : {}),
      ...(args.needs ? { needs: list(args.needs) } : {}),
      ...(commands.length > 0 ? { commands } : {}),
    });
    if (!result.ok) fail(result.issues, jsonMode, exitFor(result.issues), API.add);
    if (jsonMode) {
      json({ apiVersion: API.add, ok: true, id: result.id, kind });
      return;
    }
    say(`+ ${result.id}（${KIND_LABEL[kind] ?? kind}）`);
    if (result.id) say(`  接线用部件 id：packhub wire <消费方> --needs ${result.id}`);
  },
});

function printProposal(proposal: IngestProposal): void {
  const label = KIND_LABEL[proposal.kind] ?? proposal.kind;
  say(`+ 识别为${label} · id=${proposal.id} · from=${proposal.from}`);
  if (proposal.title) say(`  标题：${proposal.title}`);
  if (proposal.description) say(`  说明：${proposal.description}`);
  if (proposal.transport) say(`  传输：${proposal.transport}${proposal.args ? ` · args=${proposal.args.join(' ')}` : ''}`);
  if (proposal.commands) for (const cmd of proposal.commands) say(`  命令：${cmd.name} → ${cmd.run}`);
  for (const note of proposal.notes) say(`  · ${note}`);
  for (const fix of proposal.fixes) say(`  · 可补写 ${fix.file} 的 frontmatter（--fix）`);
  for (const issue of proposal.issues) say(`  ${issue.severity === 'error' ? 'x' : 'warn'} ${issue.message}`);
}

export const wireCommand = command({
  meta: { name: 'wire', description: '按部件 id 接线：某个部件需要另外几个部件' },
  args: {
    consumer: { type: 'positional', required: true, description: '消费方部件 id' },
    needs: { type: 'string', required: true, description: '提供方部件 id，逗号分隔' },
    dir: { type: 'string', default: '.', description: 'Pack 目录' },
    json: { type: 'boolean', default: false },
  },
  run({ args }) {
    const result = wirePart({ dir: resolve(String(args.dir)), consumer: String(args.consumer), needs: list(args.needs) });
    if (!result.ok) fail(result.issues, Boolean(args.json), exitFor(result.issues), API.wire);
    if (args.json) {
      json({ apiVersion: API.wire, ok: true, consumer: String(args.consumer), needs: list(args.needs) });
      return;
    }
    say(`已接线：${String(args.consumer)} 用到 ${list(args.needs).join('、')}`);
  },
});

export const editCommand = command({
  meta: { name: 'edit', description: '覆盖式修改：改某个资源的一段，不改原件；--list 看已有修改' },
  args: {
    part: { type: 'positional', required: false, description: '被修改的部件 id' },
    dir: { type: 'string', default: '.', description: 'Pack 目录' },
    file: { type: 'string', description: '资源内的相对路径（目录资源才需要）' },
    at: { type: 'string', description: '锚点：# 开头是整节，否则按整行匹配' },
    nth: { type: 'string', description: '命中多处时取第几个（从 1 起）' },
    where: { type: 'string', description: 'replace（默认）/ before / after' },
    with: { type: 'string', description: '替换成的文本' },
    'with-file': { type: 'string', description: '从文件读替换文本' },
    patch: { type: 'string', description: '并参数：JSON 对象（只对 mcp / command）' },
    delete: { type: 'boolean', default: false, description: '删掉命中的一段' },
    list: { type: 'boolean', default: false, description: '列出已有修改' },
    remove: { type: 'string', description: '删掉第几条修改（从 1 起）' },
    json: { type: 'boolean', default: false },
  },
  run({ args }) {
    const dir = resolve(String(args.dir));
    const jsonMode = Boolean(args.json);
    if (args.list) {
      const loaded = loadIntentFile(`${dir}/pack.yaml`);
      if (loaded.issues.errors.length > 0) fail(loaded.issues.errors, jsonMode, EXIT.USAGE, API.edit);
      const edits = loaded.intent.edits ?? [];
      if (jsonMode) {
        json({ apiVersion: API.edit, ok: true, edits });
        return;
      }
      if (edits.length === 0) say('没有覆盖修改');
      edits.forEach((edit, index) => say(`${index + 1}. ${describeEdit(edit)}`));
      return;
    }
    if (args.remove) {
      const index = Number(args.remove);
      if (!Number.isInteger(index) || index < 1) {
        fail([{ code: 'usage', file: '', line: 1, field: 'remove', message: `--remove 要写从 1 起的整数（现在是 ${String(args.remove)}）`, severity: 'error' }], jsonMode, EXIT.USAGE, API.edit);
      }
      const result = removeEdit({ dir, index });
      if (!result.ok) fail(result.issues, jsonMode, EXIT.USAGE, API.edit);
      if (jsonMode) {
        json({ apiVersion: API.edit, ok: true, removed: index, edits: readEdits(dir) });
        return;
      }
      say(`已删除第 ${index} 条修改`);
      return;
    }
    const part = args.part ? String(args.part) : '';
    if (!part) fail([{ code: 'usage', file: '', line: 1, field: 'part', message: '要写被修改的部件 id（先 packhub explain 看有哪些）', severity: 'error' }], jsonMode, EXIT.USAGE, API.edit);
    let value: string | null | Record<string, unknown>;
    if (args.delete) value = null;
    else if (args['with-file']) {
      try { value = readFileSync(resolve(String(args['with-file'])), 'utf8'); }
      catch (err) { fail([{ code: 'usage', file: '', line: 1, field: 'with-file', message: `读不了 --with-file：${(err as Error).message}`, severity: 'error' }], jsonMode, EXIT.USAGE, API.edit); }
    }
    else if (args.patch) {
      try { value = JSON.parse(String(args.patch)) as Record<string, unknown>; }
      catch (err) { fail([{ code: 'usage', file: '', line: 1, field: 'patch', message: `--patch 要是 JSON 对象：${(err as Error).message}`, severity: 'error' }], jsonMode, EXIT.USAGE, API.edit); }
    } else if (args.with !== undefined) value = String(args.with);
    else fail([{ code: 'usage', file: '', line: 1, field: 'with', message: '给 --with <文本>、--with-file <路径>、--patch <json> 或 --delete', severity: 'error' }], jsonMode, EXIT.USAGE, API.edit);
    const result = editPart({
      dir,
      part,
      ...(args.file ? { file: String(args.file) } : {}),
      ...(args.at ? { at: String(args.at) } : {}),
      ...(args.nth ? { nth: Number(args.nth) } : {}),
      ...(args.where ? { where: String(args.where) as 'replace' | 'before' | 'after' } : {}),
      with: value,
    });
    if (!result.ok) fail(result.issues, jsonMode, EXIT.USAGE, API.edit);
    if (jsonMode) {
      json({ apiVersion: API.edit, ok: true, id: result.id ?? part, edits: readEdits(dir) });
      return;
    }
    say(`已记录修改：${part}${args.at ? ` @ ${args.at}` : ''}（原件不动，build 时编译成 v0 的 modify）`);
  },
});

export const explainCommand = command({
  meta: { name: 'explain', description: '列部件、能力与接线' },
  args: {
    dir: { type: 'positional', required: false, default: '.', description: 'Pack 目录' },
    json: { type: 'boolean', default: false },
  },
  run({ args }) {
    const jsonMode = Boolean(args.json);
    const result = explainPack(resolve(String(args.dir)));
    if (!result.ok) fail(result.issues, jsonMode, exitFor(result.issues), API.explain);
    if (jsonMode) json({ apiVersion: API.explain, ok: true, lines: result.lines, edits: result.edits });
    else for (const line of result.lines) say(line);
  },
});

export const checkCommand = command({
  meta: { name: 'check', description: '在目标宿主上真装一遍，给逐宿主结论（可安装 / 需启动 / 不完整 / 未验证 / 不可）' },
  args: {
    dir: { type: 'positional', required: false, default: '.', description: 'Pack 目录' },
    host: { type: 'string', description: '只查这些宿主，逗号分隔（默认全部）' },
    require: { type: 'string', description: '严格门：这些 <宿主>:<project|home> 必须可安装，逗号分隔' },
    fetch: { type: 'boolean', default: false, description: '取回远程来源并校验摘要' },
    against: { type: 'string', description: '与一个 v0 包比对落点（--compare-v0 的入口）' },
    json: { type: 'boolean', default: false },
  },
  async run({ args }) {
    if (args.against) {
      const compared = compareV0(resolve(String(args.against)), resolve(String(args.dir)));
      if (args.json) json({ apiVersion: API.check, ok: compared.ok, version: packVersion(resolve(String(args.dir))), differences: compared.differences, issues: compared.issues });
      else {
        for (const item of compared.differences) say(`差异：${item}`);
        say(compared.ok ? '与 v0 一致：落点与接线没有差异' : `有 ${compared.differences.length} 处差异`);
      }
      if (!compared.ok) stop(EXIT.RUNTIME);
      return;
    }
    const dir = resolve(String(args.dir));
    const jsonMode = Boolean(args.json);
    const result = await checkPack({
      dir,
      ...(args.host ? { hosts: list(args.host) as never } : {}),
      ...(args.require ? { require: list(args.require) } : {}),
      ...(args.fetch ? { fetch: true } : {}),
    });
    if (jsonMode) {
      json({ apiVersion: API.check, ok: result.ok, version: packVersion(dir), hosts: result.hosts, issues: result.issues });
    } else if (result.hosts.length > 0) {
      printCheck(result);
    } else {
      for (const issue of result.issues) printIssue(issue);
    }
    if (!result.ok) stop(exitFor(result.issues));
  },
});

export const buildCommand = command({
  meta: { name: 'build', description: '生成 build/v0 与 .phub；默认先在全部宿主上 check 一遍' },
  args: {
    dir: { type: 'positional', required: false, default: '.', description: 'Pack 目录' },
    fetch: { type: 'boolean', default: false, description: '取回远程来源并校验摘要' },
    check: { type: 'boolean', default: true, description: '先在全部宿主上 check（--no-check 跳过）' },
    reference: { type: 'boolean', default: false, description: '只打清单与锁（reference 模式，安装时按 source 取内容）' },
    json: { type: 'boolean', default: false },
  },
  async run({ args }) {
    const dir = resolve(String(args.dir));
    const jsonMode = Boolean(args.json);
    // --no-check 只跳过逐宿主真装；意图/计划校验（锚点、nth、冲突）不能被跳过，
    // 否则 build 会产出一个到 pal install 才炸的包。
    const planned = planIntent({ dir });
    if (planned.issues.some((issue) => issue.severity === 'error')) {
      fail(planned.issues, jsonMode, exitFor(planned.issues), API.build);
    }
    if (args.check) {
      const checked = await checkPack({ dir, ...(args.fetch ? { fetch: true } : {}) });
      if (!checked.ok) {
        if (jsonMode) json({ apiVersion: API.build, ok: false, issues: checked.issues });
        else printCheck(checked);
        stop(exitFor(checked.issues));
      }
      if (!jsonMode) say(`check：${summarize(checked)}；在 ${checked.hosts.length} 个宿主上检查过\n`);
    }
    let result;
    try {
      result = await build({ dir, ...(args.fetch ? { fetch: true } : {}), ...(args.reference ? { reference: true } : {}) });
    } catch (err) {
      fail([{ code: 'build', file: '', line: 1, field: '', message: (err as Error).message, severity: 'error' }], jsonMode, EXIT.RUNTIME, API.build);
    }
    if (!result.ok) fail(result.issues, jsonMode, exitFor(result.issues), API.build);
    if (jsonMode) {
      json({
        apiVersion: API.build,
        ok: true,
        artifact: result.artifact,
        bytes: result.artifact ? statSync(result.artifact).size : 0,
        hostsVerified: 0,
        stamp: result.stamp,
        issues: [],
      });
      return;
    }
    say(`✓ ${result.v0Dir}`);
    say(`  归档 ${result.artifact}`);
    say(`  内容指纹 ${result.stamp?.manifestHash}`);
  },
});

export const planCommand = command({
  meta: { name: 'plan', description: '编译意图并按宿主算计划（不写盘）' },
  args: {
    dir: { type: 'positional', required: false, default: '.', description: 'Pack 目录' },
    harness: { type: 'string', description: '按哪个宿主的落点算（dsh / claude-code / codex / opencode / workbody / hermes）；不写 = 平铺目录' },
    json: { type: 'boolean', default: false },
  },
  run({ args }) {
    const jsonMode = Boolean(args.json);
    const result = planIntent({
      dir: resolve(String(args.dir)),
      ...(args.harness ? { harness: String(args.harness) as never } : {}),
    });
    if (!result.plan) fail(result.issues, jsonMode, exitFor(result.issues), API.plan);
    const plan = result.plan;
    if (jsonMode) {
      json({ apiVersion: API.plan, ok: true, plan, issues: result.issues });
      return;
    }
    for (const notice of result.notices) say(`· ${notice}`);
    say(`${plan.pack.name}@${plan.pack.version} → ${plan.harness ?? '平铺目录'}`);
    say(`planHash ${plan.planHash}`);
    for (const action of plan.actions) {
      const target = 'to' in action && action.to ? action.to : 'file' in action && action.file ? action.file : '';
      say(`  ${String(action.actionId).padEnd(14)} ${String(action.op).padEnd(14)} ${target}`);
    }
    if (plan.verify.length > 0) say(`verify: ${plan.verify.length} 项`);
    if (plan.excluded.length > 0) for (const item of plan.excluded) say(`未装：${item.resource}（${item.reason}）`);
  },
});

export const verifyCommand = command({
  meta: { name: 'verify', description: '编译意图并装到临时目录跑检查（不碰用户目录）' },
  args: {
    dir: { type: 'positional', required: false, default: '.', description: 'Pack 目录' },
    harness: { type: 'string', description: '按哪个宿主的落点装（不写 = 平铺目录）' },
    json: { type: 'boolean', default: false },
  },
  async run({ args }) {
    const jsonMode = Boolean(args.json);
    const result = await verifyIntent({
      dir: resolve(String(args.dir)),
      ...(args.harness ? { harness: String(args.harness) as never } : {}),
    });
    if (jsonMode) {
      json({ apiVersion: API.verify, ok: result.ok, planHash: result.plan?.planHash, results: result.results ?? [], issues: result.issues });
      if (!result.ok) stop(exitFor(result.issues));
      return;
    }
    if (!result.plan) fail(result.issues, false, exitFor(result.issues), API.verify);
    say(`计划 ${result.plan.planHash}`);
    const results = result.results ?? [];
    results.forEach((item, index) => {
      const mark = item.status === 'pass' ? '✓' : item.status === 'skipped' ? '-' : 'x';
      say(`${mark} [${index}] ${String(item.type).padEnd(20)} ${item.detail ?? ''}`);
    });
    const passed = results.filter((r) => r.status === 'pass').length;
    const failed = results.filter((r) => r.status !== 'pass' && r.status !== 'skipped').length;
    say(`${results.length} 项：${passed} 通过 / ${failed} 失败`);
    if (!result.ok) {
      for (const issue of result.issues) printIssue(issue);
      stop(exitFor(result.issues));
    }
  },
});

export const shipCommand = command({
  meta: { name: 'ship', description: '把 build 产物发进 registry；发完给落点与内容指纹' },
  args: {
    dir: { type: 'positional', required: false, default: '.', description: 'Pack 目录' },
    to: { type: 'string', required: true, description: 'registry 根目录' },
    out: { type: 'string', description: 'PR 模式：写到别处，不写索引（非 public 包用这条）' },
    'dry-run': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
  async run({ args }) {
    const result = await shipPack({
      dir: resolve(String(args.dir)),
      registry: String(args.to),
      ...(args.out ? { out: String(args.out) } : {}),
      ...(args['dry-run'] ? { dryRun: true } : {}),
    });
    if (!result.ok) fail(result.issues, Boolean(args.json), result.usage ? EXIT.USAGE : EXIT.RUNTIME, API.ship);
    if (args.json) {
      json({
        apiVersion: API.ship,
        ok: true,
        version: stampVersion(resolve(String(args.dir))),
        contentHash: result.receipt?.contentHash,
        signature: existsSync(resolve(String(args.dir), "packhub.signatures.json")) ? "present" : "none",
        receipt: result.receipt,
      });
      return;
    }
    const receipt = result.receipt!;
    say(`发布完成：${receipt.versionDir}`);
    say(`  归档     ${receipt.phub}`);
    say(`  内容指纹 ${receipt.contentHash}`);
    say(`  索引     ${receipt.index === 'created' ? '新建' : receipt.index === 'appended' ? '追加' : receipt.index === 'out' ? 'PR 模式（未写索引）' : 'dry-run'}`);
  },
});

export const importCommand = command({
  meta: { name: 'import', description: '把一个 v0 包导入成意图（pack.yaml）；不支持的显式拒绝' },
  args: {
    source: { type: 'positional', required: true, description: 'v0 包目录' },
    to: { type: 'string', description: '写到哪个目录（默认源目录，registry 里的包必须显式指定）' },
    'dry-run': { type: 'boolean', default: false, description: '只报告，不写文件' },
    json: { type: 'boolean', default: false },
  },
  run({ args }) {
    const write = !args['dry-run'];
    const result = importV0(String(args.source), { write, ...(args.to ? { to: resolve(String(args.to)) } : {}) });
    if (args.json) {
      json({
        apiVersion: API.import,
        ok: result.ok,
        pack: result.intent ? { name: result.intent.pack.name, version: result.intent.pack.version } : null,
        refused: result.refused,
        differences: result.differences,
        written: result.written,
        issues: result.issues,
      });
    } else {
      if (result.differences.length > 0) {
        say('从旧格式带来的差异：');
        for (const item of result.differences) say(`  ${item}`);
      }
      if (!result.ok) for (const issue of result.issues) printIssue(issue);
      else say(`已导入：${result.written ?? '(dry-run)'}`);
    }
    if (!result.ok) stop(EXIT.RUNTIME);
  },
});

export const diffCommand = command({
  meta: { name: 'diff', description: '当前意图 vs 上次 build 的部件与接线' },
  args: {
    dir: { type: 'positional', required: false, default: '.', description: 'Pack 目录' },
    json: { type: 'boolean', default: false },
  },
  run({ args }) {
    const jsonMode = Boolean(args.json);
    const result = diffPack(resolve(String(args.dir)));
    if (!result.ok) fail(result.issues, jsonMode, exitFor(result.issues), API.diff);
    if (jsonMode) {
      json({ apiVersion: API.diff, ok: true, parts: result.parts, wiring: result.wiring, files: result.targets, edits: result.edits });
      return;
    }
    say(`部件：+${result.parts.added.length} / -${result.parts.removed.length}`);
    for (const id of result.parts.added) say(`  + ${id}`);
    for (const id of result.parts.removed) say(`  - ${id}`);
    say(`接线：+${result.wiring.added.length} / -${result.wiring.removed.length}`);
    for (const edge of result.wiring.added) say(`  + ${edge}`);
    for (const edge of result.wiring.removed) say(`  - ${edge}`);
    say(`覆盖修改：+${result.edits.added.length} / -${result.edits.removed.length} / ~${result.edits.changed.length}`);
    for (const line of result.edits.added) say(`  + ${line}`);
    for (const line of result.edits.removed) say(`  - ${line}`);
    for (const line of result.edits.changed) say(`  ~ ${line}`);
  },
});

function printCheck(result: CheckResult): void {
  for (const host of result.hosts) {
    if (host.project) say(`${pad(host.host)} 项目      ${host.project.status}  ${host.project.why}`);
    if (host.home) say(`${pad(host.host)} 独立环境  ${host.home.status}  ${host.home.why}`);
  }
  say(`\n结论：${summarize(result)}`);
  for (const issue of result.issues) if (issue.severity === 'error') printIssue(issue);
}

function summarize(result: CheckResult): string {
  const counts = new Map<string, number>();
  for (const host of result.hosts) {
    for (const target of [host.project, host.home]) {
      if (!target) continue;
      counts.set(target.status, (counts.get(target.status) ?? 0) + 1);
    }
  }
  return [...counts.entries()].map(([status, count]) => `${status} ${count}`).join('、') || '没有可检查的宿主';
}

function pad(value: string): string {
  return value.length >= 12 ? value : value + ' '.repeat(12 - value.length);
}





