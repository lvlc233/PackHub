import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `pal hosts --json`：宿主发现是单一来源（宿主表 / CLI / 桌面端能力 / 桌面 app 入口探测）。
 * 走真 CLI（spawn）验证对外形状；桌面 app 探测用临时 LOCALAPPDATA / PAL_CODEX_APP_BIN 隔离。
 */
const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const BIN = join(ROOT, 'packages/launcher/src/bin.ts');
const HOME = mkdtempSync(join(tmpdir(), 'pal-hosts-home-'));

afterAll(() => {
  rmSync(HOME, { recursive: true, force: true });
});

interface HostEntry {
  id: string;
  label: string;
  kind: string;
  available: boolean;
  commandPath?: string;
  version?: string;
  desktop?: {
    defaultMode: string | null;
    modes: { id: string; label: string; kind: string; surface: string; ownership: string }[];
    apps: { mode: string; ok: boolean; path?: string; source?: string; reason?: string; tried?: { path: string; source: string }[] }[];
  };
}

interface HostsPayload {
  protocol: number;
  build: string;
  runtime: { node: string; platform: string; arch: string; pal: string; home: string };
  hosts: HostEntry[];
}

function hosts(args: string[], env: Record<string, string | undefined> = {}): { status: number | null; out: string; json?: HostsPayload } {
  const merged: NodeJS.ProcessEnv = {
    ...process.env,
    PACKHUB_HOME: HOME,
    PACKHUB_INSTANCES: join(HOME, 'instances'),
    ...env,
  };
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete merged[key];
  const res = spawnSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', BIN, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120_000,
    env: merged,
  });
  const out = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  let json: HostsPayload | undefined;
  try {
    json = JSON.parse(String(res.stdout ?? '')) as HostsPayload;
  } catch {
    json = undefined;
  }
  return { status: res.status, out, ...(json ? { json } : {}) };
}

describe('pal hosts：宿主发现单一来源', () => {
  it('--json：形态完整，含宿主表、运行时与每个宿主的桌面能力；退出 0 不要求实例', () => {
    const res = hosts(['hosts', '--json']);
    expect(res.status, res.out).toBe(0);
    const body = res.json!;
    // 协议握手与构建身份：桌面端只认同版本 protocol；源码直跑 build=dev
    expect(body.protocol).toBe(1);
    expect(typeof body.build).toBe('string');
    expect(body.build.length).toBeGreaterThan(0);
    expect(body.runtime.pal).toBeTruthy();
    expect(body.runtime.node).toBe(process.version);
    expect(body.hosts.map((h) => h.id)).toEqual([
      'dir',
      'dsh',
      'claude-code',
      'codex',
      'opencode',
      'workbody',
      'hermes',
      'antigravity',
    ]);
    for (const id of ['dsh', 'claude-code', 'codex', 'opencode', 'workbody', 'hermes', 'antigravity']) {
      const host = body.hosts.find((h) => h.id === id)!;
      expect(host.desktop, `${id} 应有 desktop 能力块`).toBeTruthy();
      expect(Array.isArray(host.desktop!.modes)).toBe(true);
      expect(Array.isArray(host.desktop!.apps)).toBe(true);
      // 桌面端能呈现的界面：有 web / window 界面的宿主非空；只有终端界面的为空
      const expected = ['claude-code', 'workbody', 'hermes'].includes(id) ? 0 : 1;
      expect(host.desktop!.modes.length, `${id} 的桌面界面数`).toBeGreaterThanOrEqual(expected);
    }
    // 桌面端的界面表只含桌面能呈现的（codex 只有 app：surface=window / ownership=delegated）
    const codex = body.hosts.find((h) => h.id === 'codex')!;
    expect(codex.desktop!.defaultMode).toBe('app');
    expect(codex.desktop!.modes.map((m) => m.id)).toEqual(['app']);
    expect(codex.desktop!.modes[0]).toMatchObject({ surface: 'window', ownership: 'delegated' });

    // 只有终端界面的宿主：桌面端界面表为空、默认 null
    const claude = body.hosts.find((h) => h.id === 'claude-code')!;
    expect(claude.desktop!.defaultMode).toBeNull();
    expect(claude.desktop!.modes).toEqual([]);
    expect(claude.desktop!.apps).toEqual([]);
  });

  it('环境变量覆盖优先并把来源标成环境变量；指向不存在文件时如实报 ok:false', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pal-hosts-bin-'));
    try {
      const explicit = join(dir, 'custom-chatgpt.exe');
      writeFileSync(explicit, '', 'utf8');
      const ok = hosts(['hosts', '--json'], { PAL_CODEX_APP_BIN: explicit });
      expect(ok.status, ok.out).toBe(0);
      const appOk = ok.json!.hosts.find((h) => h.id === 'codex')!.desktop!.apps[0]!;
      expect(appOk).toMatchObject({ ok: true, path: explicit, source: '环境变量 PAL_CODEX_APP_BIN' });

      const missing = join(dir, 'nope.exe');
      const bad = hosts(['hosts', '--json'], { PAL_CODEX_APP_BIN: missing });
      expect(bad.status, bad.out).toBe(0);
      const appBad = bad.json!.hosts.find((h) => h.id === 'codex')!.desktop!.apps[0]!;
      expect(appBad.ok).toBe(false);
      expect(appBad.reason).toContain(missing);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('人读输出与 --json 同源；health --hosts --json 的宿主块与 hosts 一致', () => {
    const text = hosts(['hosts']);
    expect(text.status, text.out).toBe(0);
    expect(text.out).toContain('codex');
    expect(text.out).toContain('桌面端界面：');
    expect(text.out).toContain('默认 app');

    const json = hosts(['hosts', '--json']);
    const fromHealth = hosts(['health', '--hosts', '--json']);
    expect(fromHealth.status, fromHealth.out).toBe(0);
    expect(fromHealth.json!.hosts.map((h) => h.id)).toEqual(json.json!.hosts.map((h) => h.id));
    const codex = fromHealth.json!.hosts.find((h) => h.id === 'codex')!;
    expect(codex.desktop?.defaultMode).toBe('app');
  });
});
