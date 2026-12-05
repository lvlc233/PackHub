import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  API_VERSION,
  mergeRecord,
  partitionRecord,
  readRecordResult,
  recordFile,
  runtimeFile,
  type InstanceConfig,
  type InstanceRecord,
  type RuntimeState,
} from '../src/records.ts';
import { writeInstance } from '../src/recordWrite.ts';

/**
 * 记录的类型分层与持久化拆分：配置（InstanceConfig）进 instance.json，运行态（RuntimeState）进 runtime.json。
 * 这里守：往返不丢字段、拆文件不混字段、缺 runtime.json 算坏记录、runtime.json 坏了也算坏记录。
 */

const RUNTIME_KEYS = [
  'status',
  'pid',
  'spawnPid',
  'listenPid',
  'port',
  'ports',
  'url',
  'startedAt',
  'lastExit',
  'lastError',
];

function minimalRecord(): InstanceRecord {
  return {
    apiVersion: API_VERSION,
    id: '20260101000000-abcdef123456',
    name: 'demo',
    harness: 'dsh',
    root: 'G:/tmp/pal/demo',
    pack: { name: 'demo/pack', version: '1.0.0' },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:01.000Z',
    managed: true,
    status: 'installed',
    ports: [],
  };
}

function fullRecord(): InstanceRecord {
  return {
    ...minimalRecord(),
    harnessVersion: '0.9.0',
    home: 'G:/tmp/pal/demo/home',
    isolation: {
      version: 1,
      layers: {
        assembly: 'instance',
        session: 'instance',
        credentials: 'instance',
        cache: 'shared',
        runtime: 'shared',
      },
    },
    origin: { kind: 'pack', ref: 'demo/pack@1.0.0', dir: 'G:/packs/demo' },
    launchMode: 'web',
    launchProfile: 'desktop',
    restart: 'on-failure',
    maxRestarts: 5,
    status: 'running',
    pid: 4321,
    spawnPid: 9999,
    listenPid: 4321,
    port: 5123,
    ports: [5000, 5123],
    url: 'http://127.0.0.1:5123/',
    startedAt: '2026-01-01T00:01:00.000Z',
    lastExit: { code: 1, signal: null, at: '2026-01-01T00:02:00.000Z', restarts: 2 },
    lastError: { code: 'start-failed', message: '宿主退出', at: '2026-01-01T00:02:00.000Z' },
  };
}

describe('记录分层：partitionRecord / mergeRecord', () => {
  it('可选字段缺省：往返后与原记录相等，运行态不会补出空键', () => {
    const rec = minimalRecord();
    const { config, runtime } = partitionRecord(rec);

    expect(mergeRecord(config, runtime)).toEqual(rec);
    expect(runtime.status).toBe('installed');
    expect(runtime.ports).toEqual([]);
    for (const key of ['pid', 'spawnPid', 'listenPid', 'port', 'url', 'startedAt', 'lastExit', 'lastError']) {
      expect(key in runtime).toBe(false);
    }
    for (const key of ['harnessVersion', 'home', 'isolation', 'origin', 'restart', 'maxRestarts', 'launchMode', 'launchProfile']) {
      expect(key in config).toBe(false);
    }
  });

  it('没有 ports：往返保持缺省，不凭空补字段', () => {
    const { ports: _ports, ...sparse } = minimalRecord();

    const { config, runtime } = partitionRecord(sparse);

    expect('ports' in runtime).toBe(false);
    expect(mergeRecord(config, runtime)).toEqual(sparse);
  });

  it('字段齐全：往返后与原记录相等', () => {
    const rec = fullRecord();
    const { config, runtime } = partitionRecord(rec);

    expect(mergeRecord(config, runtime)).toEqual(rec);
    // launchMode / launchProfile 都是配置侧：上次启动用的模式与 profile，重启按它回来
    expect(config.launchMode).toBe('web');
    expect(config.launchProfile).toBe('desktop');
    expect('launchProfile' in runtime).toBe(false);
    expect(runtime).toEqual({
      status: 'running',
      pid: 4321,
      spawnPid: 9999,
      listenPid: 4321,
      port: 5123,
      ports: [5000, 5123],
      url: 'http://127.0.0.1:5123/',
      startedAt: '2026-01-01T00:01:00.000Z',
      lastExit: { code: 1, signal: null, at: '2026-01-01T00:02:00.000Z', restarts: 2 },
      lastError: { code: 'start-failed', message: '宿主退出', at: '2026-01-01T00:02:00.000Z' },
    });
  });

  it('配置侧不残留运行态字段，运行态侧不混进配置字段', () => {
    const { config, runtime } = partitionRecord(fullRecord());

    for (const key of ['status', 'pid', 'spawnPid', 'listenPid', 'port', 'ports', 'url', 'startedAt', 'lastExit', 'lastError']) {
      expect(key in config).toBe(false);
    }
    expect('root' in runtime).toBe(false);
    expect('updatedAt' in runtime).toBe(false);
    expect('launchMode' in runtime).toBe(false);
    expect('launchProfile' in runtime).toBe(false);
  });

  it('未知/未来字段走展开保留，往返不丢', () => {
    const rec = {
      ...fullRecord(),
      futureConfigField: { enabled: true },
      futureRuntimeField: ['a', 'b'],
    } as unknown as InstanceRecord;

    const { config, runtime } = partitionRecord(rec);
    const merged = mergeRecord(config, runtime) as unknown as Record<string, unknown>;

    expect(merged.futureConfigField).toEqual({ enabled: true });
    // 运行态字段清单是显式的：未登记的新字段留在 config 侧，也照样不丢
    expect(merged.futureRuntimeField).toEqual(['a', 'b']);
  });

  it('纯函数：不改入参，且可以单独换掉运行态', () => {
    const rec = fullRecord();
    const snapshot = structuredClone(rec);
    const { config, runtime } = partitionRecord(rec);
    expect(rec).toEqual(snapshot);

    const stopped: RuntimeState = { ...runtime, status: 'stopped' };
    delete stopped.pid;
    delete stopped.spawnPid;
    delete stopped.listenPid;
    delete stopped.port;
    delete stopped.url;
    const merged = mergeRecord(config, stopped);

    expect(merged.status).toBe('stopped');
    expect('pid' in merged).toBe(false);
    expect('url' in merged).toBe(false);
    expect(merged.ports).toEqual([5000, 5123]);
    expect(merged.id).toBe(rec.id);
    expect(merged.updatedAt).toBe(rec.updatedAt);
  });

  it('config / runtime 可独立构造后合回一条记录', () => {
    const config: InstanceConfig = {
      apiVersion: API_VERSION,
      id: 'id-1',
      name: 'n',
      harness: 'dir',
      root: 'G:/tmp/n',
      pack: { name: 'p', version: '0.0.0' },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      managed: false,
    };

    const runtime: RuntimeState = { status: 'broken', ports: [1], lastError: { code: 'x', message: 'y', at: 'z' } };
    const merged = mergeRecord(config, runtime);

    expect(merged.status).toBe('broken');
    expect(merged.ports).toEqual([1]);
    expect(merged.managed).toBe(false);
  });

  it('launchProfile 与 launchMode 同级（配置侧）：可单给、往返不丢', () => {
    const config: InstanceConfig = { ...partitionRecord(fullRecord()).config, launchProfile: 'desk-top_2' };
    const { config: again, runtime } = partitionRecord(mergeRecord(config, partitionRecord(fullRecord()).runtime));

    expect(again.launchProfile).toBe('desk-top_2');
    expect('launchProfile' in runtime).toBe(false);
  });
});

describe('持久化拆分：instance.json（配置）+ runtime.json（运行态）', () => {
  let tmp: string;
  let root: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'pal-records-'));
    process.env.PACKHUB_HOME = join(tmp, 'home');
    process.env.PACKHUB_INSTANCES = join(tmp, 'instances');
    root = join(tmp, 'instances', 'demo');
  });

  afterEach(() => {
    delete process.env.PACKHUB_HOME;
    delete process.env.PACKHUB_INSTANCES;
    rmSync(tmp, { recursive: true, force: true });
  });

  function readJson(file: string): Record<string, unknown> {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  }

  it('新记录：instance.json 只有配置，status/ports 在 runtime.json', () => {
    const rec = { ...minimalRecord(), root };
    writeInstance(rec);

    const config = readJson(recordFile(root));
    const runtime = readJson(runtimeFile(root));
    for (const key of RUNTIME_KEYS) expect(key in config).toBe(false);
    expect(runtime.status).toBe('installed');
    expect(runtime.ports).toEqual([]);
    expect('id' in runtime).toBe(false);
    expect('root' in runtime).toBe(false);
    expect(config).toMatchObject({ id: rec.id, name: 'demo', root, managed: true });

    const back = readRecordResult(root);
    expect(back.error).toBeUndefined();
    expect(back.record).toMatchObject({ id: rec.id, name: 'demo', root, status: 'installed', ports: [] });
  });

  it('attached：缺省读成 false（managed），写下的 true 原样保留', () => {
    writeInstance({ ...minimalRecord(), root });
    const managed = readRecordResult(root).record!;
    expect(managed.attached).toBe(false);

    writeInstance({ ...minimalRecord(), root, attached: true });
    const attached = readRecordResult(root).record!;
    expect(attached.attached).toBe(true);
    // instance.json 里也留着这个字段（名单 / JSON 输出不丢）
    expect(readJson(recordFile(root)).attached).toBe(true);
  });

  it('launchProfile 落在 instance.json（配置侧），runtime.json 里没有', () => {
    const rec = { ...fullRecord(), root, launchProfile: 'desktop' };
    writeInstance(rec);

    expect(readJson(recordFile(root)).launchProfile).toBe('desktop');
    expect('launchProfile' in readJson(runtimeFile(root))).toBe(false);
    expect(readRecordResult(root).record?.launchProfile).toBe('desktop');
  });

  it('空串 / 非字符串的 launchProfile 读成缺省（不补假值）', () => {
    writeInstance({ ...minimalRecord(), root });
    const raw = { ...readJson(recordFile(root)) } as Record<string, unknown>;

    writeFileSync(recordFile(root), JSON.stringify({ ...raw, launchProfile: '' }, null, 2) + '\n', 'utf8');
    expect(readRecordResult(root).record?.launchProfile).toBeUndefined();

    writeFileSync(recordFile(root), JSON.stringify({ ...raw, launchProfile: 42 }, null, 2) + '\n', 'utf8');
    expect(readRecordResult(root).record?.launchProfile).toBeUndefined();
  });

  it('缺 runtime.json：算坏记录，不再从 instance.json 读运行态', () => {
    const rec = { ...fullRecord(), root };
    mkdirSync(root, { recursive: true });
    writeFileSync(recordFile(root), JSON.stringify(rec, null, 2) + '\n', 'utf8');
    expect(existsSync(runtimeFile(root))).toBe(false);

    const read = readRecordResult(root);
    expect(read.record).toBeUndefined();
    expect(read.error).toContain('runtime.json');
  });

  it('runtime.json 损坏 → 记录算坏（problem），不静默丢运行态', () => {
    writeInstance({ ...minimalRecord(), root });
    writeFileSync(runtimeFile(root), '{ not json', 'utf8');

    const read = readRecordResult(root);
    expect(read.record).toBeUndefined();
    expect(read.error).toContain('runtime.json');
  });

  it('runtime.json 不是对象也算坏记录；缺 instance.json 仍报没有记录', () => {
    writeInstance({ ...minimalRecord(), root });
    writeFileSync(runtimeFile(root), '[]', 'utf8');
    expect(readRecordResult(root).error).toContain('runtime.json');

    rmSync(recordFile(root));
    expect(readRecordResult(root).error).toContain('没有 instance.json');
  });
});
