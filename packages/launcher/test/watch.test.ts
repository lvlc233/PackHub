import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InstanceRecord } from '../src/records.ts';
import { PalError } from '../src/errors.ts';
import { readRecord } from '../src/records.ts';
import { writeInstance } from '../src/recordWrite.ts';
import { readEvents } from '../src/logs.ts';
import { main } from '../src/cli.ts';
import { CORE_ENTRY } from '../src/coreEntry.ts';
import { parseCoreEntryArgs } from '../src/coreMain.ts';
import { DEFAULT_CORE_INTERVAL_MS } from '../src/core.ts';
import { attachSupervisor } from '../src/start.ts';
import { watchOnce } from '../src/watch.ts';

let tmp: string;
let instancesDir: string;

/** 一个一定已经死掉的 pid（不在活进程表里）。 */
const DEAD_PID = 2_147_483_647;

function writeRecord(id: string, overrides: Partial<InstanceRecord> = {}): string {
  const dir = join(instancesDir, id);
  mkdirSync(dir, { recursive: true });
  const record: InstanceRecord = {
    apiVersion: 'packhub.dev/instance/v0',
    id,
    name: id,
    harness: 'dsh',
    root: dir,
    pack: { name: 'demo/watch-pack', version: '0.1.0' },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'running',
    managed: true,
    ...overrides,
  };
  writeInstance(record);
  return dir;
}

function readRecordFile(id: string): InstanceRecord {
  // 记录拆成 instance.json + runtime.json 后，按合并视图读；不要再直接解析 instance.json 拿 status
  return readRecord(join(instancesDir, id))!;
}

function writeRunning(id: string, pid: number): void {
  const rec = readRecord(join(instancesDir, id))!;
  writeInstance({ ...rec, status: 'running', pid, port: 43001, url: `http://127.0.0.1:43001` });
}

function eventsOf(id: string): Array<Record<string, unknown>> {
  return readEvents(join(instancesDir, id), 50);
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'pal-watch-'));
  instancesDir = join(tmp, 'instances');
  process.env.PACKHUB_INSTANCES = instancesDir;
  process.env.PACKHUB_HOME = join(tmp, 'home');
});

afterEach(() => {
  delete process.env.PACKHUB_INSTANCES;
  delete process.env.PACKHUB_HOME;
  rmSync(tmp, { recursive: true, force: true });
});

describe('pal watch：headless 看护', () => {
  it('on-failure 死 pid → start 调用一次，lastExit.restarts+1，记录回到 running', async () => {
    const id = '20260101000000-aaaaaaaaaaaa';
    writeRecord(id, {
      pid: DEAD_PID,
      port: 43000,
      url: 'http://127.0.0.1:43000',
      restart: 'on-failure',
      maxRestarts: 3,
      lastExit: { code: 1, signal: null, at: '2026-01-01T00:00:00.000Z', restarts: 1 },
    });
    const start = vi.fn(async (target: string) => {
      writeRunning(target, 4242);
    });

    const stats = await watchOnce({ isAlive: (pid) => pid !== DEAD_PID, start });

    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(id);
    const rec = readRecordFile(id);
    expect(rec.status).toBe('running');
    expect(rec.pid).toBe(4242);
    expect(rec.lastExit?.restarts).toBe(2);
    expect(eventsOf(id).some((event) => event.event === 'watch-restart')).toBe(true);
    expect(stats).toEqual({ checked: 1, restarted: 1, broken: 0, stopped: 0, skipped: 0 });
  });

  it('restarts 已到 max → 写 broken，start 不调用', async () => {
    const id = '20260101000000-bbbbbbbbbbbb';
    writeRecord(id, {
      pid: DEAD_PID,
      port: 43010,
      url: 'http://127.0.0.1:43010',
      restart: 'on-failure',
      maxRestarts: 3,
      lastExit: { code: 1, signal: null, at: '2026-01-01T00:00:00.000Z', restarts: 3 },
    });
    const start = vi.fn();

    const stats = await watchOnce({ isAlive: (pid) => pid !== DEAD_PID, start });

    expect(start).not.toHaveBeenCalled();
    const rec = readRecordFile(id);
    expect(rec.status).toBe('broken');
    expect(rec.pid).toBeUndefined();
    expect(rec.port).toBeUndefined();
    expect(rec.url).toBeUndefined();
    expect(rec.lastExit?.restarts).toBe(3);
    expect(eventsOf(id).some((event) => event.event === 'watch-exit')).toBe(true);
    expect(stats).toEqual({ checked: 1, restarted: 0, broken: 1, stopped: 0, skipped: 0 });
  });

  it("restart='never' 的死 pid → 直接标 broken", async () => {
    const id = '20260101000000-cccccccccccc';
    writeRecord(id, {
      pid: DEAD_PID,
      port: 43020,
      url: 'http://127.0.0.1:43020',
      restart: 'never',
    });
    const start = vi.fn();

    const stats = await watchOnce({ isAlive: (pid) => pid !== DEAD_PID, start });

    expect(start).not.toHaveBeenCalled();
    const rec = readRecordFile(id);
    expect(rec.status).toBe('broken');
    expect(rec.pid).toBeUndefined();
    expect(rec.port).toBeUndefined();
    expect(rec.url).toBeUndefined();
    expect(stats).toEqual({ checked: 1, restarted: 0, broken: 1, stopped: 0, skipped: 0 });
  });

  it('活着的 running 与 stopped / installing 记录完全不动（内容与 mtime 不变）', async () => {
    const aliveId = '20260101000000-dddddddddddd';
    const stoppedId = '20260101000001-eeeeeeeeeeee';
    const installingId = '20260101000002-ffffffffffff';
    writeRecord(aliveId, { pid: 1111, port: 43030, url: 'http://127.0.0.1:43030' });
    writeRecord(stoppedId, { status: 'stopped', name: 'stopped' });
    writeRecord(installingId, { status: 'installing', name: 'installing' });

    const ids = [aliveId, stoppedId, installingId];
    const before = ids.map((id) => {
      const file = join(instancesDir, id, 'instance.json');
      return { text: readFileSync(file, 'utf8'), mtime: statSync(file).mtimeMs };
    });
    const start = vi.fn();

    const stats = await watchOnce({ isAlive: (pid) => pid === 1111, start });

    expect(start).not.toHaveBeenCalled();
    ids.forEach((id, index) => {
      const file = join(instancesDir, id, 'instance.json');
      expect(readFileSync(file, 'utf8')).toBe(before[index]!.text);
      expect(statSync(file).mtimeMs).toBe(before[index]!.mtime);
    });
    expect(stats).toEqual({ checked: 3, restarted: 0, broken: 0, stopped: 0, skipped: 3 });
  });

  it('已经被 core 按退出事件看护的 pid，轮询不再碰（一个实例只有一个监督者）', async () => {
    const id = '20260101000000-333333333333';
    writeRecord(id, {
      pid: 24681,
      port: 43060,
      url: 'http://127.0.0.1:43060',
      restart: 'on-failure',
      maxRestarts: 3,
    });
    attachSupervisor(readRecordFile(id), { peek: () => undefined, wait: () => new Promise(() => {}) });
    const start = vi.fn();

    const stats = await watchOnce({ isAlive: () => false, start });

    expect(start).not.toHaveBeenCalled();
    expect(stats).toEqual({ checked: 1, restarted: 0, broken: 0, stopped: 0, skipped: 1 });
  });

  it('正在被 stop 的实例（有停止标记）不重起，也不改记录', async () => {
    const id = '20260101000000-222222222222';
    const dir = writeRecord(id, {
      pid: 43210,
      port: 43050,
      url: 'http://127.0.0.1:43050',
      restart: 'on-failure',
      maxRestarts: 3,
    });
    writeFileSync(
      join(dir, '.pal-stopping'),
      JSON.stringify({ pid: 43210, at: new Date().toISOString() }),
      'utf8',
    );
    const start = vi.fn();

    const stats = await watchOnce({ isAlive: () => false, start });

    expect(start).not.toHaveBeenCalled();
    expect(readRecordFile(id).pid).toBe(43210);
    expect(stats).toEqual({ checked: 1, restarted: 0, broken: 0, stopped: 0, skipped: 1 });
  });
});

describe('pal watch：只重起 server 模式', () => {
  it("launchMode='app' 的死 pid → 不调 start，记为已停止，reason=app-exited，不消耗重起预算", async () => {
    const id = '20260101000000-4a4a4a4a4a4a';
    writeRecord(id, {
      launchMode: 'app',
      pid: DEAD_PID,
      restart: 'on-failure',
      maxRestarts: 3,
    });
    const start = vi.fn();

    const stats = await watchOnce({
      isAlive: (pid) => pid !== DEAD_PID,
      start,
      log: () => {},
    });

    expect(start).not.toHaveBeenCalled();
    const rec = readRecordFile(id);
    expect(rec.status).toBe('stopped');
    expect(rec.pid).toBeUndefined();
    expect(rec.port).toBeUndefined();
    expect(rec.url).toBeUndefined();
    expect(rec.lastExit?.restarts ?? 0).toBe(0);
    expect(eventsOf(id).find((event) => event.event === 'watch-exit')?.reason).toBe('app-exited');
    expect(stats).toEqual({ checked: 1, restarted: 0, broken: 0, stopped: 1, skipped: 0 });
  });

  it("launchMode='tui'（前台模式）的死 pid 同样不重起", async () => {
    const id = '20260101000000-5b5b5b5b5b5b';
    writeRecord(id, {
      harness: 'claude-code',
      launchMode: 'tui',
      pid: DEAD_PID,
      port: 43070,
      url: 'http://127.0.0.1:43070',
      restart: 'on-failure',
      maxRestarts: 3,
    });
    const start = vi.fn();

    const stats = await watchOnce({
      isAlive: (pid) => pid !== DEAD_PID,
      start,
      log: () => {},
    });

    expect(start).not.toHaveBeenCalled();
    const rec = readRecordFile(id);
    expect(rec.status).toBe('stopped');
    expect(rec.port).toBeUndefined();
    expect(eventsOf(id).find((event) => event.event === 'watch-exit')?.reason).toBe('app-exited');
    expect(stats).toEqual({ checked: 1, restarted: 0, broken: 0, stopped: 1, skipped: 0 });
  });

  it("launchMode='web'（server）维持原重起行为", async () => {
    const id = '20260101000000-6c6c6c6c6c6c';
    writeRecord(id, {
      launchMode: 'web',
      pid: DEAD_PID,
      restart: 'on-failure',
      maxRestarts: 2,
    });
    const start = vi.fn(async (target: string) => {
      writeRunning(target, 4343);
    });

    const stats = await watchOnce({
      isAlive: (pid) => pid !== DEAD_PID,
      start,
      log: () => {},
    });

    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(id);
    const rec = readRecordFile(id);
    expect(rec.status).toBe('running');
    expect(rec.pid).toBe(4343);
    expect(rec.launchMode).toBe('web');
    expect(rec.lastExit?.restarts).toBe(1);
    expect(eventsOf(id).some((event) => event.event === 'watch-restart')).toBe(true);
    expect(stats).toEqual({ checked: 1, restarted: 1, broken: 0, stopped: 0, skipped: 0 });
  });

  it('launchMode 未知（宿主没有这条 id）→ 维持现状，照旧尝试 server 重起', async () => {
    const id = '20260101000000-7d7d7d7d7d7d';
    writeRecord(id, {
      launchMode: 'nope',
      pid: DEAD_PID,
      restart: 'on-failure',
      maxRestarts: 2,
    });
    const start = vi.fn(async (target: string) => {
      writeRunning(target, 4545);
    });

    const stats = await watchOnce({
      isAlive: (pid) => pid !== DEAD_PID,
      start,
      log: () => {},
    });

    expect(start).toHaveBeenCalledTimes(1);
    expect(readRecordFile(id).status).toBe('running');
    expect(stats).toEqual({ checked: 1, restarted: 1, broken: 0, stopped: 0, skipped: 0 });
  });

  it('重起时 start 抛 already-running（别人已经起了）→ 计 skipped，记录与事件都不改', async () => {
    const id = '20260101000000-8e8e8e8e8e8e';
    const dir = writeRecord(id, {
      launchMode: 'web',
      pid: DEAD_PID,
      port: 43080,
      url: 'http://127.0.0.1:43080',
      restart: 'on-failure',
      maxRestarts: 3,
    });
    const before = readFileSync(join(dir, 'instance.json'), 'utf8');
    const start = vi.fn(async () => {
      throw new PalError('already-running', '实例已在运行：pid 4242');
    });

    const stats = await watchOnce({
      isAlive: (pid) => pid !== DEAD_PID,
      start,
      log: () => {},
    });

    expect(stats).toEqual({ checked: 1, restarted: 0, broken: 0, stopped: 0, skipped: 1 });
    const rec = readRecordFile(id);
    expect(rec.status).toBe('running');
    expect(rec.pid).toBe(DEAD_PID);
    expect(rec.port).toBe(43080);
    expect(readFileSync(join(dir, 'instance.json'), 'utf8')).toBe(before);
    expect(
      eventsOf(id).some(
        (event) => event.event === 'watch-exit' || event.event === 'watch-restart-failed',
      ),
    ).toBe(false);
  });
});

describe('pal core：已从命令面移除，只剩 bin 的内部入口', () => {
  interface CommandShape {
    args?: Record<string, { type?: string; default?: unknown } | undefined>;
    subCommands?: Record<string, CommandShape | undefined>;
  }

  const subCommands = (main as unknown as { subCommands?: Record<string, CommandShape | undefined> }).subCommands;

  it('watch / core 都不是命令，内部入口也不进 subCommands', () => {
    expect(subCommands?.['watch']).toBeUndefined();
    expect(subCommands?.['core']).toBeUndefined();
    expect(subCommands?.[CORE_ENTRY]).toBeUndefined();
  });

  it('内部入口的解析：run 的 interval 默认 2000、port 默认 0，多余动作与未知标志都报错', () => {
    expect(parseCoreEntryArgs(['run'])).toMatchObject({
      action: 'run',
      port: 0,
      intervalMs: DEFAULT_CORE_INTERVAL_MS,
      json: false,
    });
    expect(DEFAULT_CORE_INTERVAL_MS).toBe(2000);
    expect(parseCoreEntryArgs(['start', '--home', 'D:\\PackHubData']).home).toBe('D:\\PackHubData');
    expect(parseCoreEntryArgs(['status', '--json']).json).toBe(true);
    expect(() => parseCoreEntryArgs([])).toThrow(/需要动作/);
    expect(() => parseCoreEntryArgs(['nope'])).toThrow(/未知动作/);
    expect(() => parseCoreEntryArgs(['run', '--interval', '0'])).toThrow(/正整数/);
    expect(() => parseCoreEntryArgs(['run', '--bogus'])).toThrow(/未知参数/);
  });
});
