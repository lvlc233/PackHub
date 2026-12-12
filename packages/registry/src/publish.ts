import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { LOCK_FILE, MANIFEST_FILE, loadPack } from '@packhub/kernel';
import { lockPack, packArchive, vendoredEntries } from '@packhub/runtime';
import { runPack, type VerifyReport } from '@packhub/runner';
import { REGISTRY_POLICY_FILE, readRegistryPolicy, registryAccepts } from './policy.ts';

export interface PublishOptions {
  registry: string;
  /** 只打印将写入什么，不落盘 */
  dryRun?: boolean;
  /** 写到另一个目录（PR 模式：只产出要提交的那部分） */
  out?: string;
  /** 允许覆盖已存在的版本目录（默认拒绝：已发布版本不可变） */
  force?: boolean;
  /** 不联网解析引用（CI 没网时用；锁里会保留未解析的引用） */
  offline?: boolean;
  /** 允许 runner 执行清单里的 install.exec（默认不执行） */
  allowExec?: boolean;
  /** 允许发布 unlisted/internal（默认只发 public） */
  allowNonPublic?: boolean;
  log?: (line: string) => void;
}

export interface PublishResult {
  name: string;
  version: string;
  /** 版本目录（registry 里或 --out 指的地方） */
  dir: string;
  report: VerifyReport;
  wrote: string[];
  /** 索引门禁失败时调用：把本次写入的版本目录与归档撤掉（force 时恢复旧版本） */
  rollback: () => void;
  /** 索引写成功后调用：清掉 force 覆盖时留的临时备份 */
  finalize: () => void;
}

/** 发布失败的类型化 code：CLI 按 code 落退出码，不看文案。 */
export type PublishErrorCode =
  /** 清单不合法，改清单就能重试 */
  | 'manifest'
  /** 包名不是 scope/name */
  | 'name'
  /** visibility 非 public 且没 --allow-non-public */
  | 'visibility'
  /** 版本目录已存在且没 --force */
  | 'version-exists'
  /** runner 装出来的内容与锁对不上：锁过期，重新生成锁（作者链路：packhub build） */
  | 'stale-lock'
  /** 干净安装或校验没过：运行错，不是改参数能过的 */
  | 'verify-failed';

export class PublishError extends Error {
  readonly code: PublishErrorCode;

  constructor(code: PublishErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'PublishError';
  }
}

/** 前置条件错（改清单/包名/版本/锁就能重试）；`verify-failed` 是运行错。 */
export function isPublishPrecondition(err: unknown): boolean {
  return err instanceof PublishError && err.code !== 'verify-failed';
}

const FILES = [MANIFEST_FILE, LOCK_FILE, 'packhub.signatures.json', 'PACK.md', 'CHANGELOG.md'];

/**
 * 从**版本目录**打 `.phub`：归档里的清单、锁、verify 与 vendored 条目就是版本目录那一份。
 *
 * 不要直接从包源目录打：源目录的锁可能还没刷新（或只锁了主计划），归档里的锁就会和
 * 版本目录不一致，装的人拿到的基准和 registry 里的不是同一个。发布与重锁共用这一条。
 */
export async function packVersionArchive(versionDir: string, archiveOut: string): Promise<void> {
  await packArchive(versionDir, { vendored: true, out: archiveOut });
}

/**
 * 发布一个包：先跑 runner（干净安装 + 校验），再把版本目录与 .phub 写进 registry。
 * 校验不过就不发布——这是 "发布即验证" 的唯一入口。
 */
export async function publishPack(packDir: string, opts: PublishOptions): Promise<PublishResult> {
  const log = opts.log ?? (() => {});
  const dir = resolve(packDir);
  const registryRoot = resolve(opts.out ?? opts.registry);

  const ctx = loadPack(dir);
  const errors = ctx.issues.filter((i) => i.severity === 'error');
  if (errors.length > 0) {
    throw new PublishError('manifest', `清单有问题，不能发布：${errors.map((e) => e.message).join('; ')}`);
  }
  const name = ctx.manifest.metadata.name;
  const version = ctx.manifest.metadata.version;
  const [scope] = name.split('/');
  if (!name.includes('/') || !scope) throw new PublishError('name', `包名必须是 scope/name：${name}`);

  const visibility = ctx.manifest.metadata.visibility ?? 'private';
  const policy = readRegistryPolicy(registryRoot);
  if (!policy.ok) throw new PublishError('manifest', policy.errors.join('; '));
  if (!registryAccepts(policy.policy, visibility) && opts.allowNonPublic !== true) {
    throw new PublishError(
      'visibility',
      `visibility=${visibility}；公开仓库只收 public。要发非 public，请用私有仓库（仓库根放 ${REGISTRY_POLICY_FILE} 并写 visibility: private），或显式加 --allow-non-public`,
    );
  }
  const versionDir = join(registryRoot, 'packs', scope, name.split('/')[1]!, version);
  if (existsSync(versionDir) && !opts.force) {
    throw new PublishError(
      'version-exists',
      `版本目录已存在：${versionDir}（已发布版本不可变；要发新版本请改 metadata.version）`,
    );
  }

  // 1) 干净环境跑一遍
  const { report } = await runPack(dir, { log, allowExec: opts.allowExec === true });
  if (!report.ok) {
    throw new PublishError('verify-failed', '干净安装或校验未通过，已阻止发布（先修问题，别发布一个装不上的包）');
  }

  // 2) 解析引用并生成/刷新锁。锁只记引用与完整性（resolved + contentHash），
  //    不含任何 target 的计划；计划由安装 / 校验在那一刻现算。
  const { lock, warnings } = await lockPack(ctx, {
    offline: opts.offline === true,
  });
  for (const w of warnings) log(`warn ${w}`);
  // runner 报告与锁绑定的是同一份内容：都按 contentHash 比，target 不进比较。
  // 对不上说明源目录的锁 / 清单和真正装出来的东西不是同一版，别发布。
  if (report.contentHash !== lock.contentHash) {
    throw new PublishError(
      'stale-lock',
      'runner 装出来的内容与解析后的锁不一致：先重新生成锁（作者链路：`packhub build`）把引用钉死（或检查清单是否在锁定后又改过），再发布',
    );
  }

  const wrote: string[] = [];
  const archive = join(registryRoot, 'packs', scope, name.split('/')[1]!, `${version}.phub`);
  let backup: string | undefined;
  const removeWritten = (): void => {
    rmSync(versionDir, { recursive: true, force: true });
    rmSync(archive, { force: true });
  };
  const restoreBackup = (): void => {
    if (!backup) return;
    const oldVersion = join(backup, 'version');
    const oldArchive = join(backup, 'archive.phub');
    if (existsSync(oldVersion)) {
      rmSync(versionDir, { recursive: true, force: true });
      cpSync(oldVersion, versionDir, { recursive: true });
    }
    if (existsSync(oldArchive)) {
      mkdirSync(dirname(archive), { recursive: true });
      cpSync(oldArchive, archive);
    }
  };
  const rollback = (): void => {
    removeWritten();
    restoreBackup();
    if (backup) rmSync(backup, { recursive: true, force: true });
  };
  const finalize = (): void => {
    if (backup) rmSync(backup, { recursive: true, force: true });
  };

  if (!opts.dryRun) {
    // force 覆盖时先把旧版本留一份，索引门禁失败可以还原，不会留下「新目录 + 旧索引」
    if (existsSync(versionDir) || existsSync(archive)) {
      backup = mkdtempSync(join(tmpdir(), 'packhub-publish-backup-'));
      if (existsSync(versionDir)) cpSync(versionDir, join(backup, 'version'), { recursive: true });
      if (existsSync(archive)) cpSync(archive, join(backup, 'archive.phub'));
    }
    try {
      mkdirSync(versionDir, { recursive: true });
      for (const file of FILES) {
        const src = join(dir, file);
        if (!existsSync(src)) continue;
        writeFileSync(join(versionDir, file), readFileSync(src));
        wrote.push(file);
      }
      // vendored 资源也要进版本目录：清单、锁、报告都在这里，别人克隆 registry 后能直接复核。
      // 条目与 .phub 用同一份清单（vendoredEntries），避免「归档里有、版本目录没有」这类只在 CI 才炸的偏差。
      for (const entry of vendoredEntries(dir)) {
        if (FILES.includes(entry)) continue;
        const src = join(dir, entry);
        cpSync(src, join(versionDir, entry), { recursive: true });
        wrote.push(entry);
      }
      writeFileSync(join(versionDir, LOCK_FILE), JSON.stringify(lock, null, 2) + '\n', 'utf8');
      wrote.push(LOCK_FILE);
      writeFileSync(join(versionDir, 'verify.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
      wrote.push('verify.json');

      // 3) 归档（vendored，离线可装）：从刚写好的版本目录打，归档里的锁 / verify 就是上面这份
      await packVersionArchive(versionDir, archive);
      wrote.push(`${version}.phub`);
    } catch (err) {
      rollback();
      throw err;
    }
  } else {
    wrote.push(...FILES.filter((f) => existsSync(join(dir, f))), LOCK_FILE, 'verify.json');
  }

  for (const w of wrote) log(`→ ${w}`);
  return { name, version, dir: versionDir, report, wrote, rollback, finalize };
}

/** PR 模式：把要提交的文件复制到一个干净目录，方便直接开分支。 */
export function stageForPr(packDir: string, registryRoot: string, outDir: string): string[] {
  const ctx = loadPack(packDir);
  const name = ctx.manifest.metadata.name;
  const version = ctx.manifest.metadata.version;
  const [scope] = name.split('/');
  const rel = join('packs', scope!, name.split('/')[1]!, version);
  const target = join(outDir, rel);
  mkdirSync(target, { recursive: true });
  for (const file of [MANIFEST_FILE, LOCK_FILE, 'packhub.signatures.json', 'verify.json']) {
    const src = join(registryRoot, rel, file);
    if (existsSync(src)) cpSync(src, join(target, file));
  }
  const archive = join(registryRoot, 'packs', scope!, name.split('/')[1]!, `${version}.phub`);
  if (existsSync(archive)) cpSync(archive, join(outDir, 'packs', scope!, name.split('/')[1]!, `${version}.phub`));
  return [rel];
}
