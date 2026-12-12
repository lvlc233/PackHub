import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { join } from 'node:path';

/** kill 的结果要能回到 stop 的报错里：不是“没杀掉”三个字就没了。 */
export interface KillOutcome {
  ok: boolean;
  detail: string;
}

function spawnDetail(res: SpawnSyncReturns<string>): string {
  if (res.error) return `启动失败：${res.error.message}`;
  const stderr = (res.stderr ?? '').trim();
  const stdout = (res.stdout ?? '').trim();
  const text = stderr || stdout || '无输出';
  return `status=${String(res.status)} signal=${String(res.signal)} ${text}`;
}

/** 进程存活判断：只探一次，异常一律当“不在了”。 */
export function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM = 进程存在但没权限发信号；其余（ESRCH）当不存在
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * 结束进程树：Windows 要连子进程一起收，POSIX 用进程组。
 *
 * Windows 上 taskkill 必须走绝对路径：桌面端 / CLI 的 PATH 不一定带 System32
 * （尤其从 Electron 或包装 shell 启动时），按名字找会静默失败。
 * 失败时退回不带 /T 的单进程强杀，最后再用 process.kill 兜底。
 * 返回可见的结果，让 stop 能告诉用户到底是哪一步没成。
 */
export function killTree(pid: number): KillOutcome {
  if (!Number.isFinite(pid) || pid <= 0) return { ok: false, detail: 'pid 无效' };
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, 'SIGTERM');
      return { ok: true, detail: 'SIGTERM 进程组' };
    } catch {
      /* 退到单进程 */
    }
    try {
      process.kill(pid, 'SIGTERM');
      return { ok: true, detail: 'SIGTERM 单进程' };
    } catch (err) {
      return { ok: false, detail: `SIGTERM 失败：${(err as Error).message}` };
    }
  }

  const taskkill = join(process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows', 'System32', 'taskkill.exe');
  const run = (args: string[]) =>
    spawnSync(taskkill, args, { windowsHide: true, timeout: 15_000, encoding: 'utf8' });

  const tree = run(['/PID', String(pid), '/T', '/F']);
  if (!tree.error && tree.status === 0) {
    return { ok: true, detail: `taskkill /T /F：${(tree.stdout ?? '').trim() || '成功'}` };
  }
  const treeError = spawnDetail(tree);

  // /T 可能因为树里某个子进程失败而整体失败；至少把父进程收掉。
  const single = run(['/PID', String(pid), '/F']);
  if (!single.error && single.status === 0) {
    return { ok: true, detail: `taskkill /F（不带 /T）：${(single.stdout ?? '').trim() || '成功'}` };
  }
  try {
    process.kill(pid, 'SIGKILL');
    return { ok: true, detail: 'process.kill SIGKILL' };
  } catch (err) {
    return {
      ok: false,
      detail: `taskkill /T /F 失败（${treeError}）；/F 失败（${spawnDetail(single)}）；SIGKILL 失败（${(err as Error).message}）`,
    };
  }
}

export interface WaitExitOptions {
  timeoutMs?: number;
  intervalMs?: number;
  isAlive?: (pid: number) => boolean;
}

/** 等进程真正退出（被 taskkill 收掉也要等），超时返回 false。 */
export async function waitForExit(
  pid: number,
  opts: WaitExitOptions = {},
): Promise<boolean> {
  const isAlive = opts.isAlive ?? isPidAlive;
  const deadline = Date.now() + (opts.timeoutMs ?? 5_000);
  const interval = opts.intervalMs ?? 50;
  for (;;) {
    if (!isAlive(pid)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

export interface ProcInfo {
  pid?: number;
  name?: string;
  raw?: string;
}

/** 查一个 pid 的进程名；查不到返回 undefined。 */
export function processName(pid: number): string | undefined {
  try {
    if (process.platform === 'win32') {
      const res = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        timeout: 5_000,
        windowsHide: true,
      });
      const first = (res.stdout ?? '').split(/\r?\n/).find(Boolean);
      const name = first?.split('","')[0]?.replace(/^"/, '').trim();
      return name || undefined;
    }
    const res = spawnSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: 5_000 });
    return (res.stdout ?? '').trim() || undefined;
  } catch {
    return undefined;
  }
}
