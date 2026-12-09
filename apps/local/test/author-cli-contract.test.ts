// B1–B4 + B6/B8 的 CLI 契约：未知宿主不假绿、--remove 只收正整数、
// new/add/wire/plan/build 的 --json 与失败信封、清单类错统一退 2（人读与 JSON 同码）、
// build --no-check 仍做锚点校验、本地 mcp.json 拒绝且不复制。

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '../src/bin.ts');
const temps: string[] = [];

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-contract-'));
  temps.push(dir);
  return dir;
}

function packhub(args: string[], cwd: string): { code: number; out: string; err: string } {
  try {
    const out = execFileSync(process.execPath, ['--experimental-strip-types', bin, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out, err: '' };
  } catch (err) {
    const failure = err as { status?: number; stdout?: string; stderr?: string };
    return { code: failure.status ?? 1, out: String(failure.stdout ?? ''), err: String(failure.stderr ?? '') };
  }
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** new + 一个 doc 部件（id=d），返回包目录。 */
function prepared(): string {
  const dir = temp();
  expect(packhub(['new', 'acme/kit', '.'], dir).code).toBe(0);
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'd.md'), '# 文档\n\n正文\n', 'utf8');
  expect(packhub(['add', 'doc', './docs/d.md', '--dir', '.'], dir).code).toBe(0);
  return dir;
}

describe('B1 check 未知宿主不假绿', () => {
  it('--host 拼错退 2，JSON ok:false 且 issues 指出可选宿主', () => {
    const dir = prepared();
    const json = packhub(['check', '--host', 'dshx', '--json'], dir);
    expect(json.code).toBe(2);
    const parsed = JSON.parse(json.out) as { ok: boolean; hosts: unknown[]; issues: { code: string; message: string }[] };
    expect(parsed.ok).toBe(false);
    expect(parsed.hosts).toEqual([]);
    expect(parsed.issues[0]?.code).toBe('usage');
    expect(parsed.issues[0]?.message).toContain('dshx');
    expect(parsed.issues[0]?.message).toContain('dsh');

    expect(packhub(['check', '--host', 'dshx'], dir).code).toBe(2);
  });
});

describe('B2 edit --remove 只收正整数', () => {
  it('abc / 1.5 都退 2，两条补丁原样保留', () => {
    const dir = temp();
    packhub(['new', 'acme/edits', '.'], dir);
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'a.md'), '# 标题\n\n正文\n', 'utf8');
    writeFileSync(join(dir, 'pack.yaml'), `apiVersion: packhub.dev/author/v0
pack: { name: acme/edits, version: "0.1.0" }
parts:
  - id: doc
    kind: doc
    from: ./docs/a.md
integration:
  patch:
    - part: doc
      at: "# 标题"
      with: "一"
    - part: doc
      at: "正文"
      with: "二"
`, 'utf8');
    const before = readFileSync(join(dir, 'pack.yaml'), 'utf8');

    const abc = packhub(['edit', '--remove', 'abc', '--json'], dir);
    expect(abc.code).toBe(2);
    expect(JSON.parse(abc.out).ok).toBe(false);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toBe(before);

    const float = packhub(['edit', '--remove', '1.5', '--json'], dir);
    expect(float.code).toBe(2);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toBe(before);
  });
});

describe('B3 new / add / wire / plan 的 --json', () => {
  it('new --json 有信封与 file', () => {
    const dir = temp();
    const result = packhub(['new', 'acme/nj', '.', '--json'], dir);
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.out) as { apiVersion: string; ok: boolean; file: string };
    expect(parsed.apiVersion).toBe('packhub.dev/author-new/v0');
    expect(parsed.ok).toBe(true);
    expect(parsed.file).toContain('pack.yaml');
  });

  it('add（显式 kind 分支）--json 不再被人读覆盖', () => {
    const dir = temp();
    packhub(['new', 'acme/add', '.'], dir);
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'a.md'), '# a\n', 'utf8');
    writeFileSync(join(dir, 'docs', 'b.md'), '# b\n', 'utf8');
    const a = packhub(['add', 'doc', './docs/a.md', '--dir', '.', '--json'], dir);
    expect(a.code).toBe(0);
    expect((JSON.parse(a.out) as { apiVersion: string; ok: boolean; id: string }).id).toBe('a');
    const b = packhub(['add', 'doc', './docs/b.md', '--dir', '.', '--json'], dir);
    expect((JSON.parse(b.out) as { id: string }).id).toBe('b');

    const wired = packhub(['wire', 'b', '--needs', 'a', '--dir', '.', '--json'], dir);
    expect(wired.code).toBe(0);
    const wiredJson = JSON.parse(wired.out) as { apiVersion: string; ok: boolean; consumer: string; needs: string[] };
    expect(wiredJson.apiVersion).toBe('packhub.dev/author-wire/v0');
    expect(wiredJson.consumer).toBe('b');
    expect(wiredJson.needs).toEqual(['a']);
  });

  it('plan --harness 拼错退 2 且带 JSON（不再是空 stdout）', () => {
    const dir = prepared();
    const result = packhub(['plan', '--harness', 'dshx', '--json'], dir);
    expect(result.code).toBe(2);
    const parsed = JSON.parse(result.out) as { apiVersion: string; ok: boolean; issues: { code: string }[] };
    expect(parsed.ok).toBe(false);
    expect(parsed.apiVersion).toBe('packhub.dev/author-plan/v0');
    expect(parsed.issues[0]?.code).toBe('usage');
  });
});

describe('B4 清单类错统一退 2，人读与 JSON 同码', () => {
  function broken(): string {
    const dir = temp();
    writeFileSync(join(dir, 'pack.yaml'), `apiVersion: packhub.dev/author/v0
pack:
  name: acme/broken
  version: 1.0
parts: []
`, 'utf8');
    return dir;
  }

  it('explain 人读与 --json 都退 2', () => {
    const dir = broken();
    expect(packhub(['explain'], dir).code).toBe(2);
    const json = packhub(['explain', '--json'], dir);
    expect(json.code).toBe(2);
    expect((JSON.parse(json.out) as { ok: boolean }).ok).toBe(false);
  });

  it('verify 人读与 --json 同码（都是 2）', () => {
    const dir = broken();
    const human = packhub(['verify'], dir);
    const json = packhub(['verify', '--json'], dir);
    expect(human.code).toBe(2);
    expect(json.code).toBe(2);
    expect(JSON.parse(json.out).ok).toBe(false);
  });

  it('缺 pack.yaml 也走 issue + 2，不再抛 ENOENT', () => {
    const dir = temp();
    const json = packhub(['explain', '--json'], dir);
    expect(json.code).toBe(2);
    const parsed = JSON.parse(json.out) as { ok: boolean; issues: { code: string }[] };
    expect(parsed.ok).toBe(false);
    expect(parsed.issues[0]?.code).toBe('manifest-missing');
  });

  it('verify 对锚点错误：人读与 JSON 同码（都 2）', () => {
    const dir = prepared();
    expect(packhub(['edit', 'd', '--at', 'NOPE', '--with', 'x', '--dir', '.'], dir).code).toBe(0);
    expect(packhub(['verify'], dir).code).toBe(2);
    expect(packhub(['verify', '--json'], dir).code).toBe(2);
  });
});

describe('B6 build --no-check 仍做锚点校验', () => {
  it('坏锚点：build --no-check 退 2、不产 build/v0', () => {
    const dir = prepared();
    expect(packhub(['edit', 'd', '--at', 'NOPE', '--with', 'x', '--dir', '.'], dir).code).toBe(0);
    const json = packhub(['build', '--no-check', '--json'], dir);
    expect(json.code).toBe(2);
    const parsed = JSON.parse(json.out) as { ok: boolean; issues: { code: string }[] };
    expect(parsed.ok).toBe(false);
    expect(parsed.issues.some((issue) => issue.code === 'modify-anchor-missing')).toBe(true);
    expect(existsSync(join(dir, 'build', 'v0', 'packhub.yaml'))).toBe(false);
    expect(packhub(['build', '--no-check'], dir).code).toBe(2);
  });
});

describe('B8 本地 mcp.json 拒绝且不复制', () => {
  it('add <本地 mcp.json> --yes --json 退 2，resources 不存在', () => {
    const dir = temp();
    packhub(['new', 'acme/mcp', '.'], dir);
    const outside = temp();
    writeFileSync(join(outside, 'mcp-local.json'), JSON.stringify({ mcpServers: { local: { command: 'node' } } }), 'utf8');
    const result = packhub(['add', join(outside, 'mcp-local.json'), '--yes', '--json'], dir);
    expect(result.code).toBe(2);
    const parsed = JSON.parse(result.out) as { ok: boolean; issues: { code: string }[] };
    expect(parsed.ok).toBe(false);
    expect(parsed.issues.some((issue) => issue.code === 'ingest-mcp-local')).toBe(true);
    expect(existsSync(join(dir, 'resources'))).toBe(false);
  });
});

describe('B9 / B12 edit 失败：退 2 + JSON + author-edit 信封', () => {
  it('--with-file 不存在：不吐 ENOENT，退 2 且 stdout 有 JSON', () => {
    const dir = prepared();
    const result = packhub(['edit', 'd', '--with-file', './nope.txt', '--json'], dir);
    expect(result.code).toBe(2);
    const parsed = JSON.parse(result.out) as { apiVersion: string; ok: boolean; issues: { code: string; message: string }[] };
    expect(parsed.ok).toBe(false);
    expect(parsed.apiVersion).toBe('packhub.dev/author-edit/v0');
    expect(parsed.issues[0]?.code).toBe('usage');
    expect(parsed.issues[0]?.message).toContain('with-file');
  });

  it('部件不存在：同样 author-edit 信封', () => {
    const dir = prepared();
    const result = packhub(['edit', 'nope', '--with', 'x', '--json'], dir);
    expect(result.code).toBe(2);
    const parsed = JSON.parse(result.out) as { apiVersion: string; ok: boolean };
    expect(parsed.ok).toBe(false);
    expect(parsed.apiVersion).toBe('packhub.dev/author-edit/v0');
  });
});
