import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PalError } from './errors.ts';
import { isPidAlive } from './process.ts';
import { nowIso } from './time.ts';

/**
 * 实例的两把锁：
 * - `withInstanceLock`：跨进程的 `.pal-lock.json`，一个实例一次只允许一个写操作（安装、启停、删除、改名、迁移）；
 * - `withRootMutex`：进程内按实例根排队，防同一进程里两条并发 RPC 各走一段窗口。
 * 顺序统一：先 `withRootMutex`（外层），再 `withInstanceLock`（内层）。
 * 依赖只有 fs/path/async_hooks、PalError、isPidAlive、nowIso；不依赖 index.ts。
 */

/** 锁文件名，放在实例根里。 */
export const LOCK = '.pal-lock.json';

export interface LockInfo {
  pid: number;
  op: string;
  at: string;
}

export class InstanceBusy extends PalError {
  constructor(root: string, holder: LockInfo) {
    super('busy', `实例正在被另一个 PAL 进程操作：${holder.op}（pid ${holder.pid}）`, {
      hint: '等它结束；确认那个进程已经不在了就删掉实例根里的 .pal-lock.json',
      details: { root, holder },
    });
  }
}

export function readLock(root: string): LockInfo | undefined {
  const file = join(root, LOCK);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as LockInfo;
  } catch {
    return undefined;
  }
}

/**
 * 抢实例锁：拿到返回 true；本进程已持有返回 false（嵌套直接执行，不再写锁）。
 * 锁里记 pid：持有者已经不在了当陈旧锁清掉，不让崩溃永久锁死实例。
 */
export function acquireInstanceLock(root: string, op: string): boolean {
  const holder = readLock(root);
  if (holder) {
    if (holder.pid === process.pid) return false;
    if (isPidAlive(holder.pid)) throw new InstanceBusy(root, holder);
  }
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, LOCK),
    JSON.stringify({ pid: process.pid, op, at: nowIso() }, null, 2) + '\n',
    'utf8',
  );
  return true;
}

export function releaseInstanceLock(root: string): void {
  try {
    rmSync(join(root, LOCK), { force: true });
  } catch {
    /* 锁文件删不掉不影响结果 */
  }
}

/**
 * 同步版锁：给必须保持同步签名的调用方（migrateInstance，CLI 直接同步调用）用。
 * 锁文件、陈旧锁判定与 withInstanceLock 共用同一套协议，只是不经过 Promise。
 */
export function withInstanceLockSync<T>(root: string, op: string, fn: (owned: boolean) => T): T {
  const owned = acquireInstanceLock(root, op);
  try {
    return fn(owned);
  } finally {
    if (owned) releaseInstanceLock(root);
  }
}

/**
 * 一个实例一次只允许一个写操作（安装、启停、删除）。
 */
export function withInstanceLock<T>(root: string, op: string, fn: () => Promise<T> | T): Promise<T> {
  const run = async (): Promise<T> => {
    if (!acquireInstanceLock(root, op)) return fn();
    try {
      return await fn();
    } finally {
      releaseInstanceLock(root);
    }
  };
  return run();
}

/** 读锁信息（排障用，不改变状态）。 */
export function instanceLock(root: string): LockInfo | undefined {
  return readLock(root);
}

/* ---------- 进程内互斥：按实例根排队 ---------- */

/**
 * 同一实例根的临界区一次只进一个：第二条调用按到达顺序排队，前一条结束（成功或抛错）才进。
 *
 * 为什么进程内还要一把：CLI 只是 core 的客户端，start/stop 都在 core 这一个进程里执行；
 * 两条并发 RPC（两次 `pal start`，或 start 与 stop 交错）会各自 await 出一段窗口，
 * 只靠 `.pal-lock.json` 拦不住——那个锁在本进程已持有时直接放行（嵌套安全），跨进程才报 busy。
 *
 * 可重入：同一条异步调用链里已经持有该 root 时直接执行，不再排队（否则会等自己）。
 * 只在本进程内有效；跨进程仍靠 withInstanceLock。
 */
const mutexTails = new Map<string, Promise<void>>();
const mutexHeld = new AsyncLocalStorage<ReadonlySet<string>>();

/** 队列键：Windows 路径大小写不敏感，统一分隔符，免得同一个根两种写法排成两条队。 */
function mutexKey(root: string): string {
  const full = resolve(root).replace(/\\/g, '/');
  return process.platform === 'win32' ? full.toLowerCase() : full;
}

export function withRootMutex<T>(root: string, fn: () => Promise<T> | T): Promise<T> {
  const key = mutexKey(root);
  if (mutexHeld.getStore()?.has(key)) return Promise.resolve().then(fn);

  const previous = mutexTails.get(key) ?? Promise.resolve();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolveGate) => {
    release = resolveGate;
  });
  const tail = previous.then(() => gate);
  mutexTails.set(key, tail);

  return previous.then(async () => {
    const held = new Set(mutexHeld.getStore() ?? []);
    held.add(key);
    try {
      return await mutexHeld.run(held, fn);
    } finally {
      release();
      if (mutexTails.get(key) === tail) mutexTails.delete(key);
    }
  });
}
