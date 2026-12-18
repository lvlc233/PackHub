import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { discoverAll, discoverHarness, requireHarness, resetHarnessCache, whichSync } from '../src/harness.ts';
import { isPalError } from '../src/errors.ts';

beforeEach(() => {
  process.env.PAL_DSH_BIN = process.execPath;
  resetHarnessCache();
});

afterEach(() => {
  delete process.env.PAL_DSH_BIN;
  resetHarnessCache();
});

describe('宿主发现', () => {
  it('探测到的版本在跳过探测的调用里也保留', () => {
    const probed = discoverHarness('dsh');
    expect(probed.available).toBe(true);
    expect(probed.version).toMatch(/^\d+\.\d+/);
    const skipped = discoverHarness('dsh', { probeVersion: false });
    expect(skipped.version).toBe(probed.version);
  });

  it('前台宿主可启动；dir 给能力说明，不是只说不支持', () => {
    const claude = discoverHarness('claude-code', { probeVersion: false });
    expect(claude.startable).toBe(true);
    const dir = discoverHarness('dir', { probeVersion: false });
    expect(dir.kind).toBe('project');
    expect(dir.startable).toBe(false);
    expect(dir.reason).toContain('dir');
  });

  it('八个形态（dir + 七宿主）的顺序稳定，未知宿主给可选值', () => {
    expect(discoverAll({ probeVersion: false }).map((info) => info.id)).toEqual([
      'dir',
      'dsh',
      'claude-code',
      'codex',
      'opencode',
      'workbody',
      'hermes',
      'antigravity',
    ]);
    let caught: unknown;
    try {
      requireHarness('nope');
    } catch (err) {
      caught = err;
    }
    expect(isPalError(caught) && caught.code).toBe('unknown-harness');
    expect((caught as { details?: { choices?: string[] } }).details?.choices).toContain('dsh');
    expect((caught as { details?: { choices?: string[] } }).details?.choices).toContain('hermes');
  });

  it('PATH 里找不到就是找不到，不猜', () => {
    expect(whichSync('definitely-not-a-real-command-xyz')).toBeUndefined();
    expect(whichSync(process.execPath)).toBe(process.execPath);
  });

  it('宿主发现带桌面端界面与 app 入口探测（来源 / 原因），不只是 CLI 版本', () => {
    // codex：桌面客户端只能呈现 web / window → 界面表只剩 app，默认 app；入口探测给出 ok + path/source 或 false + reason
    const codex = discoverHarness('codex', { probeVersion: false });
    expect(codex.desktop?.defaultMode).toBe('app');
    expect(codex.desktop?.modes.map((mode) => mode.id)).toEqual(['app']);
    expect(codex.desktop?.modes[0]).toMatchObject({ surface: 'window', ownership: 'delegated' });
    const codexApp = codex.desktop?.apps[0];
    expect(codexApp?.mode).toBe('app');
    expect(typeof codexApp?.ok).toBe('boolean');
    if (codexApp?.ok) {
      expect(typeof codexApp.path).toBe('string');
      expect(typeof codexApp.source).toBe('string');
    } else {
      expect(typeof codexApp?.reason).toBe('string');
      expect(Array.isArray(codexApp?.tried)).toBe(true);
    }

    // dsh：默认 web 是 server，桌面默认仍是 web；app 入口可能没装，但探测结果形状必须在
    const dsh = discoverHarness('dsh', { probeVersion: false });
    expect(dsh.desktop?.defaultMode).toBe('web');
    expect(dsh.desktop?.apps.map((app) => app.mode)).toEqual(['app']);

    // 只有终端界面的宿主：桌面端能呈现的界面为空、默认 null、没有 app 入口；dir 没有桌面能力块
    const claude = discoverHarness('claude-code', { probeVersion: false });
    expect(claude.desktop?.defaultMode).toBeNull();
    expect(claude.desktop?.modes).toEqual([]);
    expect(claude.desktop?.apps).toEqual([]);
    expect(discoverHarness('dir', { probeVersion: false }).desktop).toBeUndefined();
  });
});
