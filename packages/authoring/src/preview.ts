// 意图预览与校验：不装进用户目录，只回答「会做什么、成不成立」。
// plan = 编译 + 计划；verify = 编译 + 装到临时目录 + 跑检查（平铺目录，不按宿主）。

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildPlan, harnessIds, isHarnessId, validateGraph, type HarnessId, type Issue, type Plan } from '@packhub/kernel';
import { applyPlan, verifyPack, type CheckResult } from '@packhub/runtime';
import { loadIntentFile } from './intent.ts';
import { compileIntent } from './compile.ts';
import type { AuthorIssue } from './errors.ts';

export interface PreviewOptions {
  dir: string;
  harness?: HarnessId;
}

export interface PreviewResult {
  plan?: Plan;
  issues: AuthorIssue[];
  notices: string[];
}

export interface VerifyIntentResult {
  ok: boolean;
  plan?: Plan;
  results?: CheckResult[];
  issues: AuthorIssue[];
}

function toAuthorIssue(issue: Issue): AuthorIssue {
  return {
    code: issue.code,
    file: 'pack.yaml',
    line: 1,
    field: issue.path ?? '',
    message: issue.message,
    severity: issue.severity,
  };
}

/** 编译意图并按宿主算计划（不写盘）。 */
export function planIntent(opts: PreviewOptions): PreviewResult {
  const dir = resolve(opts.dir);
  // 宿主名是输入：拼错要按「参数错」报（命令层落 2 + JSON），不能靠 buildPlan 抛异常。
  if (opts.harness !== undefined && !isHarnessId(opts.harness)) {
    return {
      issues: [{
        code: 'usage',
        file: 'pack.yaml',
        line: 1,
        field: 'harness',
        message: `未知宿主：${String(opts.harness)}（可选 ${harnessIds().join(' / ')}；不写 = 平铺目录）`,
        severity: 'error',
      }],
      notices: [],
    };
  }
  const loaded = loadIntentFile(join(dir, 'pack.yaml'));
  if (loaded.issues.errors.length > 0) return { issues: loaded.issues.errors, notices: [] };
  const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line });
  if (compiled.issues.errors.length > 0) return { issues: compiled.issues.errors, notices: compiled.notices };
  if (!compiled.manifest) return { issues: [{ code: 'compile', file: 'pack.yaml', line: 1, field: '', message: '编译没有产出清单', severity: 'error' }], notices: compiled.notices };

  const graph = validateGraph(compiled.manifest);
  const issues = [
    ...graph.issues.filter((i) => i.severity === 'error').map(toAuthorIssue),
  ];
  const built = buildPlan(compiled.manifest, graph.graph, {
    platform: `${process.platform}-${process.arch}`,
    packDir: dir,
    ...(opts.harness ? { harness: opts.harness } : {}),
  });
  issues.push(...built.issues.map(toAuthorIssue));
  return { plan: built.plan, issues, notices: compiled.notices };
}

/** 编译 + 装到临时目录 + 跑检查；不碰用户目录，也不按宿主。 */
export async function verifyIntent(opts: PreviewOptions): Promise<VerifyIntentResult> {
  const preview = planIntent(opts);
  if (!preview.plan) return { ok: false, issues: preview.issues };
  const root = mkdtempSync(join(tmpdir(), 'packhub-verify-'));
  try {
    const applied = await applyPlan(preview.plan, { root, packRoot: resolve(opts.dir) });
    const results = await verifyPack(root, preview.plan);
    const outcomesOk = applied.outcomes.every((o) => o.status === 'done' || o.status === 'noop');
    const checksOk = results.every((r) => r.status === 'pass');
    const issues = applied.outcomes
      .filter((o) => o.status !== 'done' && o.status !== 'noop')
      .map((o) => ({ code: 'verify', file: 'pack.yaml', line: 1, field: o.actionId, message: `${o.op} ${o.status}`, severity: 'error' as const }));
    return { ok: outcomesOk && checksOk, plan: preview.plan, results, issues: [...preview.issues, ...issues] };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
