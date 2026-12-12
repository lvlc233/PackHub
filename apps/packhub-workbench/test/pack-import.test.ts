// 整包导入：单元层只锁三条不变量——识别形态、复制不移动源、同名不覆盖。
// 完整链路（含 .phub 反推）由 workbench-accept 端到端覆盖。
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { previewPackImport, importPackInto, locatePackRoot, importArchiveInto, stageDroppedPack, commitStagedPack } from '../pack-import.ts';

/** 造一个和真实下载包同形的 zip：外层套一层同名目录 + pack.yaml + resources。 */
function authorZip(wrapped = true): Uint8Array {
  const prefix = wrapped ? 'agent-review-suite/' : '';
  const files: Record<string, Uint8Array> = {};
  files[`${prefix}pack.yaml`] = strToU8([
    'apiVersion: packhub.dev/author/v0',
    'pack:',
    '  name: lvlc233/agent-review-suite',
    '  version: "0.1.0"',
    '  title: Agent Review Suite',
    '  visibility: private',
    'parts:',
    '  - id: review-contract',
    '    kind: doc',
    '    from: ./resources/knowledge/review-contract.md',
    '    role: knowledge',
    '',
  ].join('\n'));
  files[`${prefix}resources/knowledge/review-contract.md`] = strToU8('# 审查契约\n\n一条规则。\n');
  return zipSync(files);
}

function work() {
  const root = mkdtempSync(join(tmpdir(), 'packhub-pack-import-'));
  return { root, source: join(root, 'source'), dest: join(root, 'packs') };
}

function authorSource(root: string): string {
  const dir = join(root, 'source');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'pack.yaml'), [
    'apiVersion: packhub.dev/author/v0',
    'pack:',
    '  name: other/demo',
    '  version: 0.1.0',
    '  title: 外部包',
    '  visibility: private',
    'parts: []',
    '',
  ].join('\n'));
  return dir;
}

describe('pack-import：整包导入', () => {
  it('识别作者目录，导入后是副本且源不动', async () => {
    const w = work();
    const source = authorSource(w.root);
    try {
      const preview = previewPackImport(source, w.dest);
      expect(preview.ok).toBe(true);
      expect(preview.kind).toBe('author');
      expect(preview.name).toBe('other/demo');

      const imported = await importPackInto(source, w.dest);
      expect(imported.ok).toBe(true);
      expect(imported.dir.startsWith(w.dest)).toBe(true);
      expect(existsSync(join(imported.dir, 'pack.yaml'))).toBe(true);
      expect(existsSync(source)).toBe(true);
      expect(imported.dir).not.toBe(source);
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });

  it('同名包重复导入不覆盖，追加 -2', async () => {
    const w = work();
    const source = authorSource(w.root);
    try {
      const first = await importPackInto(source, w.dest);
      const second = await importPackInto(source, w.dest);
      expect(first.ok && second.ok).toBe(true);
      expect(second.dir).toBe(`${first.dir}-2`);
      expect(readFileSync(join(first.dir, 'pack.yaml'), 'utf8')).toContain('other/demo');
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });

  it('普通资源文件夹识别为 folder，导入建出新包', async () => {
    const w = work();
    try {
      mkdirSync(w.source, { recursive: true });
      writeFileSync(join(w.source, 'SKILL.md'), '---\nname: solo\ndescription: 单个技能\n---\n# 单个技能\n');
      const preview = previewPackImport(w.source, w.dest);
      expect(preview.kind).toBe('folder');
      expect(preview.parts).toBeGreaterThanOrEqual(1);
      const imported = await importPackInto(w.source, w.dest);
      expect(imported.ok).toBe(true);
      expect(imported.applied).toContain('solo');
      expect(existsSync(join(imported.dir, 'pack.yaml'))).toBe(true);
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });

  it('不存在的路径与不支持的单文件明确拒绝', async () => {
    const w = work();
    try {
      expect(previewPackImport('', w.dest).ok).toBe(false);
      expect(previewPackImport(join(w.root, 'nope'), w.dest).issues[0]).toMatch(/找不到/);
      const txt = join(w.root, 'notes.txt');
      writeFileSync(txt, 'hello');
      const preview = previewPackImport(txt, w.dest);
      expect(preview.ok).toBe(false);
      expect(preview.issues[0]).toMatch(/只支持 \.phub/);
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });

  it('归档整包导入：外层套一层同名目录也能定位到作者包根', async () => {
    const w = work();
    try {
      const imported = await importArchiveInto(authorZip(true), 'agent-review-suite-0.1.0.zip', w.dest);
      expect(imported.ok).toBe(true);
      expect(imported.kind).toBe('author');
      expect(imported.dir.startsWith(w.dest)).toBe(true);
      expect(existsSync(join(imported.dir, 'pack.yaml'))).toBe(true);
      expect(readFileSync(join(imported.dir, 'pack.yaml'), 'utf8')).toContain('lvlc233/agent-review-suite');
      expect(existsSync(join(imported.dir, 'resources/knowledge/review-contract.md'))).toBe(true);
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });

  it('归档整包导入：pack.yaml 直接在根也认，重复导入不覆盖', async () => {
    const w = work();
    try {
      const first = await importArchiveInto(authorZip(false), 'review.zip', w.dest);
      const second = await importArchiveInto(authorZip(false), 'review.zip', w.dest);
      expect(first.ok && second.ok).toBe(true);
      expect(second.dir).toBe(`${first.dir}-2`);
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });

  it('locatePackRoot：多个顶层目录不猜，回退到解包根交给 folder 兜底', async () => {
    const w = work();
    try {
      mkdirSync(join(w.source, 'a'), { recursive: true });
      mkdirSync(join(w.source, 'b'), { recursive: true });
      writeFileSync(join(w.source, 'a', 'pack.yaml'), 'apiVersion: packhub.dev/author/v0\n');
      // 两个顶层目录，即使其中一个有 pack.yaml 也不猜，回退根
      expect(locatePackRoot(w.source)).toBe(w.source);
      // 只剩一个目录且它带 pack.yaml，才下钻
      rmSync(join(w.source, 'b'), { recursive: true, force: true });
      expect(locatePackRoot(w.source)).toBe(join(w.source, 'a'));
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });

  it('归档整包导入：非 zip/rar 明确拒绝，不留半成品', async () => {
    const w = work();
    try {
      const imported = await importArchiveInto(strToU8('not a zip'), 'readme.txt', w.dest);
      expect(imported.ok).toBe(false);
      expect(imported.issues[0]).toMatch(/解包失败|只支持/);
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });


  it('暂存：拖文件夹的文件列表落盘并定位到作者包根，提交后成包', async () => {
    const w = work();
    try {
      const yaml = [
        'apiVersion: packhub.dev/author/v0',
        'pack:',
        '  name: lvlc233/agent-review-suite',
        '  version: "0.1.0"',
        '  title: Agent Review Suite',
        'parts:',
        '  - id: review-contract',
        '    kind: doc',
        '    from: ./resources/knowledge/review-contract.md',
        '    role: knowledge',
        '',
      ].join('\n');
      const b64 = (t: string) => Buffer.from(t, 'utf8').toString('base64');
      const files = [
        { path: 'agent-review-suite/pack.yaml', data: b64(yaml) },
        { path: 'agent-review-suite/resources/knowledge/review-contract.md', data: b64('# 审查契约\n') },
      ];
      const staged = await stageDroppedPack({ files, name: 'agent-review-suite' }, w.dest);
      expect(staged.preview.ok).toBe(true);
      expect(staged.preview.kind).toBe('author');
      expect(existsSync(join(staged.root, 'pack.yaml'))).toBe(true);
      const committed = await commitStagedPack(staged.root, w.dest);
      expect(committed.ok).toBe(true);
      expect(existsSync(join(committed.dir, 'resources/knowledge/review-contract.md'))).toBe(true);
      rmSync(staged.dir, { recursive: true, force: true });
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });

  it('暂存：拒绝目录穿越等不安全相对路径', async () => {
    const w = work();
    try {
      const b64 = (t: string) => Buffer.from(t, 'utf8').toString('base64');
      await expect(stageDroppedPack({ files: [{ path: '../evil.txt', data: b64('x') }] }, w.dest))
        .rejects.toThrow(/不安全/);
      await expect(stageDroppedPack({ files: [{ path: 'C:/windows/evil.txt', data: b64('x') }] }, w.dest))
        .rejects.toThrow(/不安全/);
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });

  it('暂存：单个 zip 归档落盘后定位包根并给出 author 预览', async () => {
    const w = work();
    try {
      const staged = await stageDroppedPack({
        name: 'agent-review-suite-0.1.0.zip',
        data: Buffer.from(authorZip(true)).toString('base64'),
      }, w.dest);
      expect(staged.preview.ok).toBe(true);
      expect(staged.preview.kind).toBe('author');
      expect(existsSync(join(staged.root, 'pack.yaml'))).toBe(true);
      rmSync(staged.dir, { recursive: true, force: true });
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });
});
