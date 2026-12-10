// 在作者目录上原子地改 pack.yaml：先校验，再写盘。
// 只给本机工具用（工作台）；CLI 仍走各自命令。
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { compileIntent } from './compile.ts';
import { loadIntentFile, parseIntent } from './intent.ts';
import type { AuthorIssue } from './errors.ts';
import type { Intent } from './types.ts';

export interface UpdateIntentResult {
  ok: boolean;
  issues: AuthorIssue[];
  intent?: Intent;
}

function issue(code: string, message: string): AuthorIssue {
  return { code, file: 'pack.yaml', line: 1, field: '', message, severity: 'error' };
}

/** 读 pack.yaml → mutate → 校验 → 写回。校验失败不写盘。 */
export function updateIntent(dir: string, mutate: (intent: Intent) => void): UpdateIntentResult {
  const file = join(dir, 'pack.yaml');
  if (!existsSync(file)) return { ok: false, issues: [issue('manifest-missing', `没有 pack.yaml：${dir}`)] };
  const loaded = loadIntentFile(file);
  // 空 parts 的骨架也能改：先改再编译，编译不过才拒绝（否则「新建第一个部件」永远写不进去）
  const intent = JSON.parse(JSON.stringify(loaded.intent)) as Intent;
  mutate(intent);
  const compiled = compileIntent(intent, { dir, mode: 'check', line: () => 1 });
  if (!compiled.issues.ok) return { ok: false, issues: compiled.issues.errors };
  const text = stringifyYaml(intent as unknown as Record<string, unknown>, { lineWidth: 0 });
  // compileIntent 只看语义；summary 长度、data id 正则、path 越界这类结构规则在 parseIntent 里。
  // 先按最终要写入的文本再解析一次，避免把 loadIntentFile 判死的状态写进 pack.yaml。
  const reparsed = parseIntent(text, 'pack.yaml');
  if (reparsed.issues.errors.length > 0) return { ok: false, issues: reparsed.issues.errors };
  const tmp = join(dirname(file), `pack.yaml.tmp-${process.pid}`);
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
  return { ok: true, issues: [], intent };
}
