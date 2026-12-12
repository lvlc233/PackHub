import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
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
import { join } from 'node:path';
import { packArchive } from '@packhub/runtime';
import { buildIndex, publishPack, writeIndex, writeRegistryPolicy } from '../src/index.ts';
import { readHeadFile, type GitProbe } from '../src/build.ts';
import { PublishError, isPublishPrecondition } from '../src/publish.ts';

function makePack(
  overrides: {
    version?: string;
    visibility?: string;
    verifyFail?: boolean;
  } = {},
): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-pub-pack-'));
  writeFileSync(join(dir, 'rules.md'), '# r\n', 'utf8');
  writeFileSync(
    join(dir, 'packhub.yaml'),
    `apiVersion: packhub.dev/v0
kind: Pack
metadata:
  name: demo/published
  version: ${overrides.version ?? '0.1.0'}
  title: 发布会用
  description: 发布流程测试。
  license: MIT
  homepage: https://example.com/demo
  authors: [{ name: 测试作者 }]
  visibility: ${overrides.visibility ?? 'public'}
requires: { packhub: ">=0.0.1 <0.1" }
resources:
  - id: rules
    type: knowledge
    source: ./rules.md
verify:
  - type: file-exists
    path: \${layout.skillsDir}/../knowledge/${overrides.verifyFail ? 'nope.md' : 'rules.md'}
`,
    'utf8',
  );
  return dir;
}

function registry(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-pub-reg-'));
  mkdirSync(join(dir, 'packs'), { recursive: true });
  return dir;
}

/** 临时 registry 里的 git 操作：不读用户的全局 git 配置。 */
function gitRun(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=ci@example.com', '-c', 'user.name=ci', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

describe('publish', () => {
  it('干净安装通过后写版本目录、归档与索引，索引标 verified', async () => {
    const pack = makePack();
    const reg = registry();
    const res = await publishPack(pack, { registry: reg });

    expect(res.version).toBe('0.1.0');
    expect(existsSync(join(res.dir, 'packhub.yaml'))).toBe(true);
    expect(existsSync(join(res.dir, 'packhub.lock.json'))).toBe(true);
    expect(existsSync(join(res.dir, 'verify.json'))).toBe(true);
    expect(existsSync(join(reg, 'packs/demo/published/0.1.0.phub'))).toBe(true);

    // 本地发布流程：版本目录还没提交，门禁只给 warning
    const idx = writeIndex(reg);
    expect(idx.ok).toBe(true);
    const index = JSON.parse(readFileSync(join(reg, 'index.json'), 'utf8')) as {
      packs: {
        name: string;
        trust: string;
        latest: string;
        license: string | null;
        homepage: string | null;
        authors: { name: string }[];
        install?: string;
      }[];
    };
    expect(index.packs[0]!.name).toBe('demo/published');
    expect(index.packs[0]!.trust).toBe('verified');
    expect(index.packs[0]!.latest).toBe('0.1.0');
    expect(index.packs[0]!.license).toBe('MIT');
    expect(index.packs[0]!.homepage).toBe('https://example.com/demo');
    expect(index.packs[0]!.authors[0]!.name).toBe('测试作者');
    // 安装归 pal：索引里的安装提示必须指向 pal，不能还写着 packhub 的旧命令
    expect(index.packs[0]!.install).toBe('pal install demo/published');
    rmSync(pack, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
  });

  it('校验不过时拒绝发布', async () => {
    const pack = makePack({ verifyFail: true });
    const reg = registry();
    await expect(publishPack(pack, { registry: reg })).rejects.toThrow(/未通过|阻止发布/);
    expect(existsSync(join(reg, 'packs/demo/published/0.1.0'))).toBe(false);
    rmSync(pack, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
  });

  it('同一版本重复发布会拒绝（不可变），--force 才覆盖', async () => {
    const pack = makePack();
    const reg = registry();
    await publishPack(pack, { registry: reg });
    await expect(publishPack(pack, { registry: reg })).rejects.toThrow(/已存在/);
    await expect(publishPack(pack, { registry: reg, force: true })).resolves.toBeTruthy();
    rmSync(pack, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
  });

  it('版本目录里的锁与归档被改过，索引门禁都会指出（只在 git 里有历史时）', async () => {
    const pack = makePack();
    const reg = registry();
    const res = await publishPack(pack, { registry: reg });

    const git = (...args: string[]): string =>
      execFileSync('git', ['-c', 'user.email=ci@example.com', '-c', 'user.name=ci', ...args], {
        cwd: reg,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    git('init');
    git('add', '-A');
    git('commit', '-m', 'publish');
    expect(buildIndex(reg).errors).toEqual([]);

    const lockFile = join(res.dir, 'packhub.lock.json');
    const lockText = readFileSync(lockFile, 'utf8');
    writeFileSync(lockFile, `${lockText}\n`, 'utf8');

    const after = buildIndex(reg);
    expect(after.errors.length).toBeGreaterThan(0);
    expect(after.errors.join('\n')).toContain('packhub.lock.json 已被修改');

    // 锁归位，改归档：归档字节也要核
    writeFileSync(lockFile, lockText, 'utf8');
    expect(buildIndex(reg).errors).toEqual([]);

    const archive = join(reg, 'packs/demo/published/0.1.0.phub');
    writeFileSync(archive, Buffer.concat([readFileSync(archive), Buffer.from('x')]));
    expect(buildIndex(reg).errors.join('\n')).toContain('0.1.0.phub 已被修改');

    rmSync(pack, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
  });

  it('dry-run 只跑校验，不落盘', async () => {
    const pack = makePack();
    const reg = registry();
    const res = await publishPack(pack, { registry: reg, dryRun: true });
    expect(res.report.ok).toBe(true);
    expect(existsSync(res.dir)).toBe(false);
    expect(existsSync(join(reg, 'index.json'))).toBe(false);
    rmSync(pack, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
  });

  it('private 的包进不了公共 registry', async () => {
    const pack = makePack({ visibility: 'private' });
    const reg = registry();
    await expect(publishPack(pack, { registry: reg })).rejects.toThrow(/visibility=private/);
    expect(existsSync(join(reg, 'packs/demo/published/0.1.0'))).toBe(false);
    rmSync(pack, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
  });

  it('private 的包可以进私有仓库并写进索引', async () => {
    const pack = makePack({ visibility: 'private' });
    const reg = registry();
    writeRegistryPolicy(reg, 'private');
    const res = await publishPack(pack, { registry: reg });
    expect(existsSync(join(res.dir, 'packhub.yaml'))).toBe(true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(writeIndex(reg).ok).toBe(true);
    warn.mockRestore();
    const index = JSON.parse(readFileSync(join(reg, 'index.json'), 'utf8')) as {
      packs: { visibility: string; install: string }[];
    };
    expect(index.packs[0]!.visibility).toBe('private');
    expect(index.packs[0]!.install).toBe('pal install demo/published');
    rmSync(pack, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
  });

  it('旧口径的锁（没有 contentHash）：索引门禁报错，提示重锁', async () => {
    const pack = makePack();
    const reg = registry();
    const res = await publishPack(pack, { registry: reg });

    const lockPath = join(res.dir, 'packhub.lock.json');
    const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as Record<string, unknown>;
    delete lock.contentHash;
    writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');

    const errors = buildIndex(reg).errors.join('\n');
    expect(errors).toContain('锁没有 contentHash');
    expect(errors).toContain('重新生成锁');
    rmSync(pack, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
  });

  it('归档里缺锁：索引门禁报错', async () => {
    const pack = makePack();
    const reg = registry();
    const res = await publishPack(pack, { registry: reg });

    // 从版本目录的副本重打归档，但去掉锁——模拟「归档与版本目录不同源」
    const staged = mkdtempSync(join(tmpdir(), 'packhub-pub-stage-'));
    cpSync(res.dir, staged, { recursive: true });
    rmSync(join(staged, 'packhub.lock.json'));
    await packArchive(staged, { vendored: true, out: join(reg, 'packs/demo/published/0.1.0.phub') });

    const errors = buildIndex(reg).errors.join('\n');
    expect(errors).toContain('归档里缺 packhub.lock.json');
    rmSync(pack, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
    rmSync(staged, { recursive: true, force: true });
  });

  it('归档里的锁与版本目录不一致：索引门禁报错（比 contentHash，不比字节）', async () => {
    const pack = makePack();
    const reg = registry();
    const res = await publishPack(pack, { registry: reg });

    const staged = mkdtempSync(join(tmpdir(), 'packhub-pub-stage-'));
    cpSync(res.dir, staged, { recursive: true });
    const stagedLock = JSON.parse(readFileSync(join(staged, 'packhub.lock.json'), 'utf8')) as {
      contentHash?: string;
    };
    stagedLock.contentHash = 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
    writeFileSync(join(staged, 'packhub.lock.json'), `${JSON.stringify(stagedLock, null, 2)}\n`, 'utf8');
    await packArchive(staged, { vendored: true, out: join(reg, 'packs/demo/published/0.1.0.phub') });

    const errors = buildIndex(reg).errors.join('\n');
    expect(errors).toContain('归档里的锁与版本目录不一致');
    rmSync(pack, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
    rmSync(staged, { recursive: true, force: true });
  });
});

describe('版本不可变门禁：跳过必须可见', () => {
  /** 发一个干净的版本，返回版本目录；包源目录用完就删。 */
  async function published(reg: string): Promise<string> {
    const pack = makePack();
    const res = await publishPack(pack, { registry: reg });
    rmSync(pack, { recursive: true, force: true });
    return res.dir;
  }

  async function committed(): Promise<{ reg: string; dir: string }> {
    const reg = registry();
    const dir = await published(reg);
    gitRun(reg, 'init');
    gitRun(reg, 'add', '-A');
    gitRun(reg, 'commit', '-m', 'publish');
    return { reg, dir };
  }

  const skipped = '取不到 git 历史';

  it('已提交且未改：没有不可变性错误，也没有跳过警告', async () => {
    const { reg } = await committed();

    const res = buildIndex(reg);
    expect(res.errors).toEqual([]);
    expect(res.warnings.filter((w) => w.includes(skipped))).toEqual([]);

    rmSync(reg, { recursive: true, force: true });
  });

  it('已提交后改动：error 指名被改的文件', async () => {
    const { reg, dir } = await committed();
    const manifest = join(dir, 'packhub.yaml');
    writeFileSync(manifest, `${readFileSync(manifest, 'utf8')}# 改一行\n`, 'utf8');

    const errors = buildIndex(reg).errors.join('\n');
    expect(errors).toContain('版本目录不可变，packhub.yaml 已被修改');

    rmSync(reg, { recursive: true, force: true });
  });

  it('未跟踪：只 warning 且带路径，不阻断', async () => {
    const reg = registry();
    await published(reg);
    gitRun(reg, 'init');
    // 有 HEAD，但版本目录没进提交：git show 取不到
    gitRun(reg, 'commit', '--allow-empty', '-m', 'init');

    const res = buildIndex(reg);
    expect(res.errors).toEqual([]);
    const skips = res.warnings.filter((w) => w.includes(skipped)).join('\n');
    expect(skips).toContain('packs/demo/published/0.1.0/packhub.yaml');
    expect(skips).toContain('packs/demo/published/0.1.0.phub');

    rmSync(reg, { recursive: true, force: true });
  });

  it('非 git 目录：本地 warning 不阻断，registry:index 照样能写', async () => {
    const reg = registry();
    await published(reg);

    const local = buildIndex(reg);
    expect(local.errors).toEqual([]);
    expect(local.warnings.filter((w) => w.includes(skipped)).join('\n')).toContain(
      'packs/demo/published/0.1.0/packhub.yaml',
    );

    // writeIndex 会把 warning 打到 console；这里只关心落盘结果
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const written = writeIndex(reg);
    warn.mockRestore();
    expect(written.ok).toBe(true);
    expect(existsSync(join(reg, 'index.json'))).toBe(true);

    rmSync(reg, { recursive: true, force: true });
  });
});

describe('不可变性：HEAD 读不出来的三种来源', () => {
  /** 只回答「问 git 得到什么」；怎么判定在 readHeadFile 里。 */
  const probe = (over: Partial<GitProbe> = {}): GitProbe => ({
    insideWorkTree: () => true,
    hasHead: () => true,
    inHead: () => true,
    show: () => 'x',
    showBytes: () => Buffer.from('x'),
    ...over,
  });

  it('非工作树 / 没有 HEAD → missing-history（warning 分支）', () => {
    const rel = 'packs/a/1/packhub.yaml';
    expect(readHeadFile(probe({ insideWorkTree: () => false }), rel, 'text')).toEqual({ kind: 'missing-history' });
    expect(readHeadFile(probe({ hasHead: () => false }), rel, 'text')).toEqual({ kind: 'missing-history' });
  });

  it('工作树里、HEAD 还没有这个路径 → new-file（warning 分支）', () => {
    expect(readHeadFile(probe({ inHead: () => false }), 'packs/a/1/packhub.yaml', 'text')).toEqual({
      kind: 'new-file',
    });
  });

  it('在 HEAD 里但 git show 读不出来 → unreadable（error 分支）', () => {
    expect(readHeadFile(probe({ show: () => null }), 'packs/a/1/packhub.yaml', 'text')).toEqual({
      kind: 'unreadable',
    });
    expect(readHeadFile(probe({ showBytes: () => null }), 'packs/a/1.0.0.phub', 'bytes')).toEqual({
      kind: 'unreadable',
    });
  });

  it('读得到时给原文 / 字节，交给调用方比对', () => {
    expect(readHeadFile(probe(), 'f', 'text')).toEqual({ kind: 'text', text: 'x' });
    expect(readHeadFile(probe(), 'f', 'bytes')).toEqual({ kind: 'bytes', bytes: Buffer.from('x') });
  });

  it('buildIndex：在 HEAD 里却读不出来是 error，索引不写盘，也不再当「跳过」重复报', async () => {
    const pack = makePack();
    const reg = registry();
    await publishPack(pack, { registry: reg });

    const broken = probe({ show: () => null, showBytes: () => null });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = buildIndex(reg, { git: broken });
    const checked = writeIndex(reg, { checkOnly: true, git: broken }).ok;
    quiet.mockRestore();

    const errors = res.errors.join('\n');
    expect(errors).toContain('在 git 工作树里');
    expect(errors).toContain('git show 读不出来');
    expect(errors).toContain('packs/demo/published/0.1.0/packhub.yaml');
    expect(errors).toContain('packs/demo/published/0.1.0.phub');
    expect(res.warnings.filter((w) => w.includes('取不到 git 历史'))).toEqual([]);
    expect(checked).toBe(false);
    expect(existsSync(join(reg, 'index.json'))).toBe(false);

    rmSync(pack, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
  });

  it('buildIndex：HEAD 里没有这个路径时仍是 warning（未提交的新版本不阻断）', async () => {
    const pack = makePack();
    const reg = registry();
    await publishPack(pack, { registry: reg });

    const untracked = probe({ inHead: () => false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = buildIndex(reg, { git: untracked });
    const ok = writeIndex(reg, { checkOnly: true, git: untracked }).ok;
    warn.mockRestore();

    expect(res.errors).toEqual([]);
    expect(res.warnings.join('\n')).toContain('packs/demo/published/0.1.0/packhub.yaml');
    expect(ok).toBe(true);

    rmSync(pack, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
  });
});

describe('发布失败的类型化 code（退出码判据不靠文案）', () => {
  it('前置条件错分别带 visibility / version-exists / manifest', async () => {
    const reg = registry();

    const priv = makePack({ visibility: 'private' });
    await expect(publishPack(priv, { registry: reg })).rejects.toMatchObject({
      name: 'PublishError',
      code: 'visibility',
    });

    const pub = makePack();
    await publishPack(pub, { registry: reg });
    await expect(publishPack(pub, { registry: reg })).rejects.toMatchObject({
      name: 'PublishError',
      code: 'version-exists',
    });

    // 没有清单：loadPack 报 manifest-missing，归「清单问题」而不是运行错
    const empty = mkdtempSync(join(tmpdir(), 'packhub-pub-empty-'));
    await expect(publishPack(empty, { registry: reg })).rejects.toMatchObject({
      name: 'PublishError',
      code: 'manifest',
    });

    rmSync(priv, { recursive: true, force: true });
    rmSync(pub, { recursive: true, force: true });
    rmSync(empty, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
  });

  it('runner 没过带 code=verify-failed（运行错，不是前置条件）', async () => {
    const reg = registry();
    const failing = makePack({ verifyFail: true });
    await expect(publishPack(failing, { registry: reg })).rejects.toMatchObject({
      name: 'PublishError',
      code: 'verify-failed',
    });
    expect(existsSync(join(reg, 'packs/demo/published/0.1.0'))).toBe(false);
    rmSync(failing, { recursive: true, force: true });
    rmSync(reg, { recursive: true, force: true });
  });

  it('isPublishPrecondition：只有前置条件码算「2 类」，其余错误一律不是', () => {
    for (const code of ['manifest', 'name', 'visibility', 'version-exists', 'stale-lock'] as const) {
      expect(isPublishPrecondition(new PublishError(code, 'x')), code).toBe(true);
    }
    expect(isPublishPrecondition(new PublishError('verify-failed', 'x'))).toBe(false);
    expect(isPublishPrecondition(new Error('x'))).toBe(false);
    expect(isPublishPrecondition(undefined)).toBe(false);
  });
});
