import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSkillsAdd, selectSkillDir, stageSkillsAdd } from '../skills-add.ts';

const SHA = '344e1265eb8e49525a91340dd59dd67fccfc031c';

describe('skills add 命令识别', () => {
  it('解析用户从 skills.sh 复制来的标准命令', () => {
    expect(
      parseSkillsAdd('npx skills add ditingdapeng/ThinkingLearning --skill chinese-pos-expression-audit'),
    ).toEqual({
      owner: 'ditingdapeng',
      repo: 'ThinkingLearning',
      skill: 'chinese-pos-expression-audit',
      branch: 'main',
    });
  });

  it('认 GitHub URL、分支和 agent 选项，agent 不影响来源', () => {
    expect(
      parseSkillsAdd(
        'npx -y skills add https://github.com/ditingdapeng/ThinkingLearning --skill demo --branch feature/x -a claude-code',
      ),
    ).toEqual({ owner: 'ditingdapeng', repo: 'ThinkingLearning', skill: 'demo', branch: 'feature/x' });
  });

  it('不是 add 命令就交给原来的本地路径分支', () => {
    expect(parseSkillsAdd('./skills/demo')).toBeUndefined();
    expect(parseSkillsAdd('npx skills find demo')).toBeUndefined();
  });

  it('缺 --skill 要明确报错，不静默导入整仓库', () => {
    expect(() => parseSkillsAdd('npx skills add ditingdapeng/ThinkingLearning')).toThrow('--skill');
  });
});

describe('取回技能目录', () => {
  it('在仓库树里按目录名定位，优先最浅路径', () => {
    const tree = [
      { path: 'examples/chinese-pos-expression-audit', type: 'tree' as const },
      { path: 'chinese-pos-expression-audit', type: 'tree' as const },
    ];
    expect(selectSkillDir(tree, 'chinese-pos-expression-audit')).toBe('chinese-pos-expression-audit');
  });

  it('同名目录里优先含 SKILL.md 的那个（md2wechat：cmd/ 是源码，skills/ 才是技能）', () => {
    const tree = [
      { path: 'cmd/md2wechat', type: 'tree' as const },
      { path: 'cmd/md2wechat/main.go', type: 'blob' as const },
      { path: 'platforms/openclaw/md2wechat', type: 'tree' as const },
      { path: 'platforms/openclaw/md2wechat/SKILL.md', type: 'blob' as const },
      { path: 'skills/md2wechat', type: 'tree' as const },
      { path: 'skills/md2wechat/SKILL.md', type: 'blob' as const },
    ];
    // 两个含 SKILL.md 的候选里，skills/md2wechat 更浅
    expect(selectSkillDir(tree, 'md2wechat')).toBe('skills/md2wechat');
  });

  it('锁到 commit，只取目标目录的文件，并留下不可变来源', async () => {
    const sha = SHA;
    const tree = [
      { path: 'chinese-pos-expression-audit', type: 'tree' as const },
      { path: 'chinese-pos-expression-audit/SKILL.md', type: 'blob' as const, size: 20 },
      { path: 'chinese-pos-expression-audit/references/notes.md', type: 'blob' as const, size: 10 },
      { path: 'first-principles-skills/SKILL.md', type: 'blob' as const, size: 10 },
    ];
    const staged = await stageSkillsAdd(
      'npx skills add ditingdapeng/ThinkingLearning --skill chinese-pos-expression-audit',
      {
        json: async <T>(url: string): Promise<T> => {
          const payload = url.includes('/git/trees/')
            ? { tree, truncated: false }
            : { sha };
          return payload as T;
        },
        subdir: async () => {
          const dir = mkdtempSync(join(tmpdir(), 'packhub-skills-test-'));
          mkdirSync(join(dir, 'references'), { recursive: true });
          writeFileSync(join(dir, 'SKILL.md'), '# skill\n');
          writeFileSync(join(dir, 'references', 'notes.md'), '# notes\n');
          return { dir, files: ['SKILL.md', join('references', 'notes.md')] };
        },
      },
    );
    try {
      expect(staged.sha).toBe(sha);
      expect(staged.name).toBe(`github:ditingdapeng/ThinkingLearning/chinese-pos-expression-audit@${sha}`);
      expect(staged.files.sort()).toEqual(['SKILL.md', join('references', 'notes.md')]);
      expect(readFileSync(join(staged.dir, 'SKILL.md'), 'utf8')).toBe('# skill\n');
      expect(staged.notes.join(' ')).toContain(sha.slice(0, 12));
    } finally {
      rmSync(staged.dir, { recursive: true, force: true });
    }
  });

  it('目录里没有 SKILL.md 时拒绝，不留下半截暂存', async () => {
    let caught: unknown;
    try {
      await stageSkillsAdd('npx skills add o/r --skill s', {
        json: async <T>(url: string): Promise<T> => {
          const payload = url.includes('/git/trees/')
            ? {
                tree: [
                  { path: 's', type: 'tree' as const },
                  { path: 's/readme.md', type: 'blob' as const, size: 4 },
                ],
                truncated: false,
              }
            : { sha: SHA };
          return payload as T;
        },
        subdir: async () => {
          const dir = mkdtempSync(join(tmpdir(), 'packhub-skills-test-'));
          return { dir, files: [] };
        },
      });
    } catch (err) {
      caught = err;
    }
    expect((caught as Error).message).toContain('SKILL.md');
  });
});
