// 书的真实链路：作者意图 → v0 资源 → 装进宿主 → agent 入口 → pal book 推进 → 包更新/卸载进度继承。

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { planFor } from '@packhub/kernel';
import { installPack, loadPack, removePack } from '@packhub/runtime';
import { materialize } from '../src/build.ts';

const PAL_BIN = fileURLToPath(new URL('../../launcher/src/bin.ts', import.meta.url));
const HOME = mkdtempSync(join(tmpdir(), 'packhub-book-flow-home-'));
const dirs: string[] = [];
afterAll(() => {
  rmSync(HOME, { recursive: true, force: true });
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function bookJson(stages: unknown[]): string {
  return JSON.stringify({ apiVersion: 'packhub.dev/book/v0', title: '写作任务书', about: '从选题到初稿', stages }, null, 2);
}

const STAGES_V1 = [
  { id: 'topic', title: '选题', purpose: '定下写什么', next: '写 topic.md', evidence: [{ path: 'topic.md', minBytes: 10 }] },
  { id: 'confirm-who', title: '定读者', purpose: '问清写给谁', next: '问用户' },
];

const STAGES_V2 = [
  { id: 'topic', title: '选题', next: '写 topic.md', evidence: [{ path: 'topic.md', minBytes: 10 }] },
  { id: 'draft', title: '初稿', next: '写 draft.md', evidence: [{ path: 'draft.md', minBytes: 10 }] },
];

function packYaml(version: string): string {
  return `apiVersion: packhub.dev/author/v0
pack: { name: acme/book-flow, version: "${version}", title: 任务书样例 }
about: 验证任务书链路
parts:
  - id: book
    kind: book
    from: ./book.json
  - id: rules
    kind: doc
    from: ./rules.md
    summary: 读规则
`;
}

/** 把意图包写到临时目录，materialize 成 v0，返回 v0 目录（materialize 已检查/复制/算锁）。 */
async function buildPack(stages: unknown[], version: string): Promise<string> {
  const dir = tmp('packhub-book-flow-pack-');
  writeFileSync(join(dir, 'pack.yaml'), packYaml(version), 'utf8');
  writeFileSync(join(dir, 'book.json'), bookJson(stages), 'utf8');
  writeFileSync(join(dir, 'rules.md'), '# 规则\n', 'utf8');
  const out = join(dir, 'out');
  const result = await materialize({ dir, outDir: out });
  expect(result.issues.filter((i) => i.severity === 'error')).toEqual([]);
  expect(result.ok).toBe(true);
  return out;
}

async function installInto(v0Dir: string, root: string, harness = 'codex'): Promise<void> {
  const ctx = loadPack(v0Dir);
  const planned = planFor(ctx, { harness });
  expect(planned.issues.filter((i) => i.severity === 'error')).toEqual([]);
  await installPack(ctx, planned.plan!, { root, packRoot: v0Dir });
}

function pal(args: string[], cwd: string): { status: number | null; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PACKHUB_HOME: HOME,
    PACKHUB_INSTANCES: join(HOME, 'instances'),
  };
  delete env.NODE_ENV;
  delete env.TEST;
  delete env.PAL_DEBUG;
  delete env.PACKHUB_INSTANCE_ROOT;
  const res = spawnSync(process.execPath, ['--experimental-strip-types', PAL_BIN, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    env,
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

function currentOf(root: string, cwd: string): { current?: string; total: number; done: string[] } {
  const res = pal(['book', '--json', '--project', root], cwd);
  expect(res.status, res.stderr).toBe(0);
  return JSON.parse(res.stdout) as { current?: string; total: number; done: string[] };
}

describe('任务书：作者→安装→宿主→pal book', () => {
  it('任务引用的是整合后的资源，排除、缺失或引用任务书会挡住构建', async () => {
    const dir = tmp('packhub-book-resource-');
    writeFileSync(join(dir, 'rules.md'), '规则');
    writeFileSync(join(dir, 'book.json'), bookJson([{ id: 'check', title: '检查', resources: ['rules', 'unknown', 'book'] }]));
    writeFileSync(join(dir, 'pack.yaml'), packYaml('0.1.0') + '\nadjust:\n  exclude:\n    - part: rules\n');
    const result = await materialize({ dir, outDir: join(dir, 'out') });
    expect(result.ok).toBe(false);
    for (const id of ['rules', 'unknown', 'book']) {
      expect(result.issues.some((i) => i.message.includes(`不可用的资源 ${id}`))).toBe(true);
    }
  });

  it('说明块有任务书入口；pal book 在安装目录直接可用；证据与人工确认两条路；更新与卸载继承进度', async () => {
    const project = tmp('packhub-book-flow-proj-');
    const v1 = await buildPack(STAGES_V1, '0.1.0');
    const manifest = readFileSync(join(v1, 'packhub.yaml'), 'utf8');
    expect(manifest).toContain('type: book');
    expect(existsSync(join(v1, 'book.json'))).toBe(true);

    await installInto(v1, project, 'codex');

    // 宿主说明块：所有宿主都拿到的任务书入口（codex 没有 adapter）。
    const agents = readFileSync(join(project, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('任务书（人机共用的进度页）');
    expect(agents).toContain('pal book advance');
    expect(agents).toContain('pal book confirm');
    // 书定义按资源落点放在包自己的目录，文件名用资源 id。
    expect(existsSync(join(project, '.packhub', 'books', 'book.json'))).toBe(true);

    // agent 在安装根里直接跑 `pal book`（不给 --project），必须找得到。
    const first = pal(['book', '--json'], project);
    expect(first.status, first.stderr).toBe(0);
    expect((JSON.parse(first.stdout) as { current?: string }).current).toBe('topic');

    // 证据没齐：状态不动。
    const blocked = pal(['book', 'advance', 'topic'], project);
    expect(blocked.status).toBe(2);
    expect(currentOf(project, project).current).toBe('topic');

    writeFileSync(join(project, 'topic.md'), '写给用户的选题记录，足够长的一段。', 'utf8');
    const advanced = pal(['book', 'advance', 'topic'], project);
    expect(advanced.status, advanced.stderr).toBe(0);
    expect(currentOf(project, project).current).toBe('confirm-who');

    // 没有产物的步骤要人确认。
    const needConfirm = pal(['book', 'advance', 'confirm-who'], project);
    expect(needConfirm.status).toBe(2);
    const confirmed = pal(['book', 'confirm', 'confirm-who', '--note', '问过用户'], project);
    expect(confirmed.status, confirmed.stderr).toBe(0);
    expect(currentOf(project, project).done).toEqual(['topic', 'confirm-who']);

    // 包更新：新书删了 confirm-who、加了 draft；进度文件保留、当前步按新书算。
    const v2 = await buildPack(STAGES_V2, '0.1.1');
    await installInto(v2, project, 'codex');
    const stateText = readFileSync(join(project, '.packhub', 'book-state.json'), 'utf8');
    expect(stateText).toContain('"confirm-who"');
    const afterUpdate = currentOf(project, project);
    expect(afterUpdate.total).toBe(2);
    expect(afterUpdate.done).toEqual(['topic']);
    expect(afterUpdate.current).toBe('draft');
    // 新书定义替换旧书，内容是新版本的。
    expect(readFileSync(join(project, '.packhub', 'books', 'book.json'), 'utf8')).toContain('"draft"');

    // 卸载：书定义走，本机进度留；重装后同一 id 的 done 继续生效。
    removePack(project);
    expect(existsSync(join(project, '.packhub', 'books', 'book.json'))).toBe(false);
    expect(existsSync(join(project, '.packhub', 'book-state.json'))).toBe(true);
    await installInto(v2, project, 'codex');
    const afterReinstall = currentOf(project, project);
    expect(afterReinstall.done).toEqual(['topic']);
    expect(afterReinstall.current).toBe('draft');
  });

  it('书定义不合法的 pack 在作者面就报错（不让坏书进包）', async () => {
    const dir = tmp('packhub-book-flow-bad-');
    writeFileSync(
      join(dir, 'pack.yaml'),
      `apiVersion: packhub.dev/author/v0
pack: { name: acme/bad-book, version: "0.1.0", title: 坏书 }
parts:
  - id: book
    kind: book
    from: ./book.json
`,
      'utf8',
    );
    writeFileSync(join(dir, 'book.json'), JSON.stringify({ apiVersion: 'packhub.dev/book/v0', stages: [{ id: 'a' }, { id: 'a' }] }), 'utf8');
    const result = await materialize({ dir, outDir: join(dir, 'out') });
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.message).join('')).toContain('重复');
  });
});
