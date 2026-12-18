import { isPalError } from './errors.ts';
import { scanInstances } from './catalog.ts';
import { adapterFor } from './layout.ts';
import { withInstanceLock } from './lock.ts';
import { appendEvent } from './logs.ts';
import { isPidAlive } from './process.ts';
import { isDelegatedLaunch } from './launchModes.ts';
import { readRecord, type InstanceRecord } from './records.ts';
import { writeInstance } from './recordWrite.ts';
import { isSupervisedPid, startInstance } from './start.ts';
import { isStopping } from './stopMark.ts';
import { nowIso } from './time.ts';

/**
 * 轮询看护：不依赖子进程句柄，只扫 `scanInstances()`（坏记录只略过，不隔离），
 * 对「记录说 running、pid 其实已经死了」的实例：
 *  - restart='on-failure'、还有重起预算、且上次启动的模式是 server → startInstance 重起，
 *    并补写 lastExit.restarts+1；
 *  - 模式明确是 app / 前台（用户自己开关的窗口、终端）→ 进程消失就是正常关窗，写 stopped
 *    清运行态，**不算故障**；这类 pid 本来就没人按退出事件看护，只能靠轮询收尾。
 *  - 其余（server 模式、或不知道上次怎么起的）→ 写 broken、清掉 pid/port/url。
 *
 * 只重起 server 模式：记录里的 `launchMode` 指向 app / 前台模式时，进程死了不交给
 * startInstance——它走 resolveServerMode，会把窗口 / 终端实例按宿主的第一条 server 模式
 * 起成一份新服务。这类退出是用户主动关的，落 stopped 而不是 broken（`watch-exit` 的 reason
 * 记 `app-exited`）。`launchMode` 缺失、宿主没注册、或宿主没有这条 id 时不知道上次是怎么起的，
 * 仍按原来的 server 重起 / broken 路径走。
 *
 * 重起时 startInstance 报 already-running（别人已经把这份实例起来了）不是失败：按 skipped 返回、
 * 不写记录。那边刚写好的 running 记录会被 broken 盖掉，下一轮还会再起一次。
 *
 * 由 core 按间隔调用。它管的是「没人拿到退出事件」的那批：接管来的实例、core 上次退出前起的实例。
 * 已经被 core 按退出事件看护的 pid（isSupervisedPid）、正在被 stop 的实例一概跳过——
 * 同一个实例只能有一个监督者，否则两边各重起一次就是双实例。
 */

export interface WatchStats {
  /** 这一轮扫到的记录数（坏记录不在 records 里，不计） */
  checked: number;
  /** 成功调用 startInstance 重起的数 */
  restarted: number;
  /** 写成 broken 的数（server 预算用完、restart=never、重起失败） */
  broken: number;
  /** app / 前台模式正常关窗、收尾成 stopped 的数 */
  stopped: number;
  /** 不需要动或动不了的数（活着、已停、安装中、无 pid、锁被占、已有监督者、已被别人重起等） */
  skipped: number;
}

export interface WatchOptions {
  /** 探活函数；测试可注入。默认 process.ts 的 isPidAlive。 */
  isAlive?: (pid: number) => boolean;
  /** 重起函数；测试可注入。默认 start.ts 的 startInstance。只给实例 id。 */
  start?: (id: string) => Promise<unknown>;
  /** 诊断日志；默认 console.error。单条失败只打日志，不中断整轮。 */
  log?: (line: string) => void;
}

type Outcome = 'restarted' | 'broken' | 'stopped' | 'skipped';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function emptyExit(): NonNullable<InstanceRecord['lastExit']> {
  return { code: null, signal: null, at: nowIso(), restarts: 0 };
}

/** `watch-exit` 的原因：正常关窗、预算用完、本来就不重起。 */
type WatchExitReason = 'app-exited' | 'restart-budget-exhausted' | 'restart-never';

/**
 * `launchMode` 指向的那条模式。缺失、宿主不在注册表里、或宿主没有这条 id 时返回 undefined：
 * 这三种情况都不知道上次实际是怎么起来的，调用方按「可重起」处理（与改造前一致）。
 */
function recordedMode(rec: InstanceRecord) {
  if (rec.launchMode === undefined) return undefined;
  return adapterFor(rec.harness)?.modes.find((mode) => mode.id === rec.launchMode);
}

/**
 * 轮询看护能不能替它重起：只有 server（core 托管的那类）可以。
 * app / 前台模式没有「重新拉起」这回事——startInstance 只会按 server 模式起，等于换了一份服务。
 */
function restartable(rec: InstanceRecord): boolean {
  const mode = recordedMode(rec);
  return mode === undefined || mode.kind === 'server';
}

/**
 * 「死了且不该 / 不能再重起」的唯一出口：写 broken、清运行态三件（pid / port / url）、
 * 追加一条 `watch-exit`。不递增 `lastExit.restarts`——没有真的重起过，预算不算用掉。
 */
/**
 * 「进程正常消失」的收尾：写 stopped、清运行态三件（pid / port / url），追加一条 watch-exit。
 * 用于 app / 前台模式——用户关掉窗口 / 终端就是结束使用，不是实例故障。
 * lastExit 保留原样：轮询本来就看不到退出码，不要伪造一个。
 */
function markStopped(root: string, current: InstanceRecord, restarts: number): void {
  const next: InstanceRecord = {
    ...current,
    status: 'stopped',
    lastExit: current.lastExit ?? emptyExit(),
  };
  delete next.pid;
  delete next.port;
  delete next.url;
  writeInstance(next);
  appendEvent(root, {
    event: 'watch-exit',
    id: current.id,
    pid: current.pid,
    restarts,
    reason: 'app-exited',
  });
}

function markBroken(
  root: string,
  current: InstanceRecord,
  restarts: number,
  reason: WatchExitReason,
): void {
  const next: InstanceRecord = {
    ...current,
    status: 'broken',
    lastExit: current.lastExit ?? emptyExit(),
  };
  delete next.pid;
  delete next.port;
  delete next.url;
  writeInstance(next);
  appendEvent(root, {
    event: 'watch-exit',
    id: current.id,
    pid: current.pid,
    restarts,
    reason,
  });
}

/**
 * 这条记录该不该由轮询动：只碰「running、有 pid、pid 已死、没人按事件看护、也不在停止中」。
 * 其余只算 skipped，绝不覆盖别人的状态。
 */
function reapable(rec: InstanceRecord, isAlive: (pid: number) => boolean): boolean {
  if (rec.status !== 'running' || typeof rec.pid !== 'number') return false;
  // 归属 delegated（窗口 / app 界面）：存在状态归应用自己管（单实例、再次呈现只是唤起），
  // 启动 pid 退场不是 PAL 该「收尾」的退出——不标 stopped / broken，也不重起。
  if (isDelegatedLaunch(rec)) return false;
  if (isSupervisedPid(rec.pid)) return false;
  if (isStopping(rec.root, rec.pid)) return false;
  return !isAlive(rec.pid);
}

/**
 * 处理一条「记录说 running、pid 已死」的候选。进了锁之后还要再核一次：
 * 已被别的进程改掉（不再是 running、pid 变了、其实还活着、刚被 stop）就按 skipped 返回。
 */
async function reapDead(
  rec: InstanceRecord,
  isAlive: (pid: number) => boolean,
  start: (id: string) => Promise<unknown>,
  log: (line: string) => void,
): Promise<Outcome> {
  return withInstanceLock(rec.root, 'watch', async (): Promise<Outcome> => {
    const current = readRecord(rec.root);
    if (!current || !reapable(current, isAlive)) return 'skipped';

    const restarts = current.lastExit?.restarts ?? 0;
    const maxRestarts = current.maxRestarts ?? 3;
    if (current.restart === 'on-failure' && restarts < maxRestarts) {
      // app / 前台实例死了不能交给 startInstance：它按 server 模式起，会把窗口或终端实例
      // 换成一份新的 web 服务。这类退出是用户关窗，落 stopped，不消耗重起预算、也不算故障。
      if (!restartable(current)) {
        markStopped(rec.root, current, restarts);
        log(
          `看护：${current.name} 上次按 ${current.launchMode ?? '(未记录)'} 模式起的（不是 server），进程已退出，记为已停止`,
        );
        return 'stopped';
      }
      const id = current.id;
      const oldPid = current.pid;
      try {
        await start(id);
      } catch (err) {
        // 别人已经把这实例起来了（例如手工 pal start、另一个 core）：记录是健康的，不能盖成
        // broken，也不算一次失败重起——否则下一轮还会再起一次。
        if (isPalError(err) && err.code === 'already-running') {
          log(`看护：${current.name} 已被别的进程重起（already-running），跳过`);
          return 'skipped';
        }
        // 重起也算用掉一次预算：否则起不来会每 2s 无限重试。
        const failed = readRecord(rec.root) ?? current;
        const next: InstanceRecord = {
          ...failed,
          status: 'broken',
          lastExit: { ...(current.lastExit ?? emptyExit()), restarts: restarts + 1 },
        };
        delete next.pid;
        delete next.port;
        delete next.url;
        writeInstance(next);
        appendEvent(rec.root, {
          event: 'watch-restart-failed',
          id,
          pid: oldPid,
          restarts: restarts + 1,
          message: errorText(err),
        });
        log(`看护：${current.name} 重起失败，已标 broken（第 ${restarts + 1} 次）：${errorText(err)}`);
        return 'broken';
      }

      // startInstance 已经写好 running/pid/port/url；这里只补上这次重起的计数来源。
      const fresh = readRecord(rec.root) ?? current;
      writeInstance({
        ...fresh,
        lastExit: { ...(current.lastExit ?? emptyExit()), restarts: restarts + 1 },
      });
      appendEvent(rec.root, {
        event: 'watch-restart',
        id,
        pid: oldPid,
        newPid: fresh.pid,
        restarts: restarts + 1,
      });
      return 'restarted';
    }

    // 走到这里有两种：restart=never，或 server 模式的重起预算用完。
    // app / 前台模式两种都一样——进程消失就是关窗，不是故障。
    if (!restartable(current)) {
      markStopped(rec.root, current, restarts);
      log(
        `看护：${current.name} 上次按 ${current.launchMode ?? '(未记录)'} 模式起的（不是 server），进程已退出，记为已停止`,
      );
      return 'stopped';
    }
    markBroken(
      rec.root,
      current,
      restarts,
      current.restart === 'on-failure' ? 'restart-budget-exhausted' : 'restart-never',
    );
    return 'broken';
  });
}

/** 只跑一轮看护，返回这一轮的分类统计。 */
export async function watchOnce(opts: WatchOptions = {}): Promise<WatchStats> {
  const isAlive = opts.isAlive ?? isPidAlive;
  const start = opts.start ?? ((id: string) => startInstance(id));
  const log = opts.log ?? ((line: string) => console.error(line));
  const stats: WatchStats = { checked: 0, restarted: 0, broken: 0, stopped: 0, skipped: 0 };

  for (const rec of scanInstances().records) {
    stats.checked += 1;
    // 已经被 core 按退出事件看护 / 正在被 stop / 活着 / 不是 running / 没有 pid：完全不碰。
    if (!reapable(rec, isAlive)) {
      stats.skipped += 1;
      continue;
    }
    try {
      stats[await reapDead(rec, isAlive, start, log)] += 1;
    } catch (err) {
      // 锁被占、写记录失败等都只影响这一条，不中断整轮。
      stats.skipped += 1;
      log(`看护：跳过 ${rec.name || rec.id}：${errorText(err)}`);
    }
  }
  return stats;
}
