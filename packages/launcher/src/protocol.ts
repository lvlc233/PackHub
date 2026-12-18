// CLI ↔ 桌面端的协议版本与构建身份。
//
// 桌面端和 CLI 是同一仓库的两个产物，但不共享进程：桌面端通过 JSON（--json）读 CLI 的回答。
// 协议只在字段形状 / 语义有破坏性变化时 +1；桌面端只认同版本的协议，
// 不一致时报 protocol-mismatch（明确指去 `pnpm release:local`），而不是悄悄猜旧形状。
//
// 构建身份：`build-local` 把 bundle 的内容哈希写进 dist/local/build.json；
// 源码直跑（`pal` 开发态 / 测试）没有 build.json，显示 `dev`。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };

/** 桌面端 services/pal.js 的 EXPECTED_PROTOCOL 必须与它相等（改一处就两边一起改，测试会锁）。 */
export const PAL_PROTOCOL = 1;

/** 读取自身构建身份：dist/local/build.json 的 buildId；源码直跑 / 读不到 = dev / unknown。 */
export function buildId(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const file = join(here, 'build.json');
    if (!existsSync(file)) return 'dev';
    const data = JSON.parse(readFileSync(file, 'utf8')) as { buildId?: unknown };
    return typeof data.buildId === 'string' && data.buildId ? data.buildId : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** `pal --version --json` 的形状：CLI 的身份（版本 / 协议 / 构建）。 */
export function identity(): { version: string; protocol: number; buildId: string } {
  return { version: pkg.version, protocol: PAL_PROTOCOL, buildId: buildId() };
}

/** 命令行预览里用的短构建描述。 */
export function buildHash(files: string[]): string {
  const hash = createHash('sha256');
  for (const file of files) hash.update(readFileSync(file));
  return hash.digest('hex').slice(0, 16);
}
