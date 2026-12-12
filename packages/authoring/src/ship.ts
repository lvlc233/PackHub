// ship：把 build/v0 发进 registry；过期产物拒绝；回执给齐 5 个字段。

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadPack } from '@packhub/kernel';
import {
  REGISTRY_POLICY_API_VERSION,
  REGISTRY_POLICY_FILE,
  isPublishPrecondition,
  publishPack,
  readRegistryPolicy,
  registryAccepts,
  writeIndex,
  writeRegistryPolicy,
  type RegistryVisibility,
} from '@packhub/registry';
import { hashText } from './build.ts';
import type { AuthorIssue } from './errors.ts';

export interface ShipOptions {
  dir: string;
  registry: string;
  /** 工作台显式选择仓库类型时，写入仓库自身策略；不传就按仓库已有声明。 */
  registryVisibility?: RegistryVisibility;
  dryRun?: boolean;
  /** PR 模式：写到别处，不碰索引（公开仓库发非 public 时的退路） */
  out?: string;
}

export interface Receipt {
  registry: string;
  versionDir: string;
  phub: string;
  contentHash: string;
  index: 'created' | 'appended' | 'dry-run' | 'out';
}

export interface ShipResult {
  ok: boolean;
  issues: AuthorIssue[];
  receipt?: Receipt;
  /** publish 前置条件错（版本已存在、visibility 等）：CLI 退 2 */
  usage?: boolean;
}

export async function shipPack(opts: ShipOptions): Promise<ShipResult> {
  const dir = resolve(opts.dir);
  const stampPath = join(dir, 'build', 'stamp.json');
  if (!existsSync(stampPath)) {
    return { ok: false, issues: [issue('build-missing', '先跑 packhub build：没有 build/stamp.json')] };
  }
  const stamp = JSON.parse(readFileSync(stampPath, 'utf8')) as { intentHash: string };
  const packPath = join(dir, 'pack.yaml');
  if (!existsSync(packPath)) return { ok: false, issues: [issue('manifest-missing', '没有 pack.yaml')] };
  if (hashText(readFileSync(packPath, 'utf8')) !== stamp.intentHash) {
    return { ok: false, issues: [issue('stale', '产物过期：pack.yaml 改过但还没 build；先跑 packhub build')] };
  }

  const packed = loadPack(join(dir, 'build', 'v0'));
  const visibility = packed.manifest?.metadata.visibility ?? 'private';
  const registry = resolve(opts.registry);
  let policy = readRegistryPolicy(registry);
  if (opts.registryVisibility === 'private') {
    if (opts.dryRun) {
      policy = { ok: true, policy: { apiVersion: REGISTRY_POLICY_API_VERSION, visibility: 'private' }, errors: [] };
    } else {
      mkdirSync(registry, { recursive: true });
      writeRegistryPolicy(registry, 'private');
      policy = readRegistryPolicy(registry);
    }
  }
  if (!policy.ok) {
    return { ok: false, issues: policy.errors.map((message) => issue('registry-policy', message)) };
  }
  if (!registryAccepts(policy.policy, visibility) && !opts.out) {
    return {
      ok: false,
      usage: true,
      issues: [
        issue(
          'visibility',
          `visibility=${visibility}；公开仓库只收 public。改成 public，改发到私有仓库（仓库根放 ${REGISTRY_POLICY_FILE} 并写 visibility: private），或用 ship --out <目录> 走 PR 模式（不写索引）`,
        ),
      ],
    };
  }

  const indexExisted = existsSync(join(registry, 'index.json'));
  let published;
  try {
    published = await publishPack(join(dir, 'build', 'v0'), {
      registry,
      ...(opts.dryRun ? { dryRun: true } : {}),
      ...(opts.out ? { out: resolve(opts.out) } : {}),
      allowNonPublic: true,
      log: () => {},
    });
  } catch (err) {
    return {
      ok: false,
      usage: isPublishPrecondition(err),
      issues: [issue('publish', (err as Error).message)],
    };
  }

  const phub = published.wrote.find((file) => file.endsWith('.phub')) ?? '';
  if (opts.dryRun || opts.out) {
    return {
      ok: true,
      issues: [],
      receipt: {
        registry,
        versionDir: published.dir,
        phub,
        contentHash: published.report.contentHash,
        index: opts.out ? 'out' : 'dry-run',
      },
    };
  }

  const index = writeIndex(registry);
  if (!index.ok) {
    published.rollback();
    return { ok: false, issues: [issue('index', '索引门禁没过，已撤回本次版本目录与归档')] };
  }
  published.finalize();
  return {
    ok: true,
    issues: [],
    receipt: {
      registry,
      versionDir: published.dir,
      phub,
      contentHash: published.report.contentHash,
      index: indexExisted ? 'appended' : 'created',
    },
  };
}

function issue(code: string, message: string): AuthorIssue {
  return { code, file: 'pack.yaml', line: 1, field: '', message, severity: 'error' };
}
