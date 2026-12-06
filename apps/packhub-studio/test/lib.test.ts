// app/lib.js 的单元测试：纯逻辑层（哈希 / 走位 / 检查 / 产物）。
//
// lib.js 是 classic script，不是模块：测试用 node:vm 把它当浏览器脚本加载，只给一个
// `window`。这样测的就是 file:// 下真跑的那份代码，而不是另导一份。
//
// 验收口径：SHA-256 用 node:crypto 与公开向量两头夹；生成的包交给真实内核
// （parseManifest 的 schema 校验 + `packhub plan`）解析；zip 用独立实现的读端 + Windows 解压验。

import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { afterAll, describe, expect, it } from 'vitest';

import { parseManifest } from '../../../packages/kernel/src/manifest.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const STUDIO = join(HERE, '..');
const APP = join(STUDIO, 'app');
const REPO = join(STUDIO, '..', '..');
const SCRATCH = mkdtempSync(join(tmpdir(), 'packhub-studio-lib-'));

afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

type Lib = Record<string, any>;

interface TokenInfo {
  token: string;
  form: string;
  name: string;
  label: string;
  formLabel: string;
  provider: string | null;
  providerLabel: string | null;
  missing: boolean;
}

interface Show {
  hasSkill: boolean;
  preamble: TokenInfo[];
  steps: { index: number; title: string; tokens: TokenInfo[]; missing: boolean }[];
  gaps: { token: string; name: string; label: string; consumers: string[]; stepIndexes: number[] }[];
}

interface CheckItem {
  id: string;
  type: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

interface Checks {
  ok: boolean;
  checks: CheckItem[];
  outcomes: { resource: string; op: string; detail: string }[];
}

/** 按浏览器里的顺序加载 data.js → lib.js，返回 PH_LIB 与 PH_DATA。 */
function boot(): { lib: Lib; data: any } {
  const window: Record<string, any> = {};
  const context = vm.createContext({ window, console });
  vm.runInContext(readFileSync(join(APP, 'data.js'), 'utf8'), context, { filename: 'data.js' });
  vm.runInContext(readFileSync(join(APP, 'lib.js'), 'utf8'), context, { filename: 'lib.js' });
  return { lib: window.PH_LIB as Lib, data: window.PH_DATA };
}

const { lib, data } = boot();
const LABELS = data.labels as Record<string, string>;
const docReview = data.samples[0];
const writing = data.samples[1];

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 改了 sample 又不想污染下一轮：先深拷贝。 */
function sample(index = 0): any {
  return clone(data.samples[index]);
}

function packWithSkill(body: string, resources: any[] = []): any {
  return {
    id: 'test-pack',
    title: '测试包',
    slug: 'you/test-pack',
    promise: '测一个包。',
    version: '0.1.0',
    license: 'MIT',
    hosts: ['dsh'],
    resources: [
      {
        instanceId: 'r1',
        id: 'demo-skill',
        name: 'demo-skill',
        type: 'skill',
        label: '演示技能',
        source: { kind: 'library', label: '团队库', ref: 'library:demo-skill@1.0.0', pinned: '1.0.0' },
        files: [{ path: 'SKILL.md', content: body }],
        provides: ['skill/demo-skill@1'],
        needs: [],
        revisions: {}
      },
      ...resources
    ],
    verify: []
  };
}

function checkOf(checks: Checks, id: string): CheckItem {
  const hit = checks.checks.find((item) => item.id === id);
  if (!hit) throw new Error('没有这条检查：' + id);
  return hit;
}

function writeFiles(dir: string, files: { path: string; content: string }[]): void {
  for (const file of files) {
    const target = join(dir, file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content, 'utf8');
  }
}

/** 走真实 CLI：`pnpm packhub <命令>` 等价于 node --experimental-strip-types apps/local/src/bin.ts。 */
function runPackhub(args: string[]): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(process.execPath, ['--experimental-strip-types', join(REPO, 'apps/local/src/bin.ts'), ...args], {
    cwd: REPO,
    encoding: 'utf8',
  });
}

/** 六种资源各来一个：验证 source / commands / mcp 配置这些分支能被真实内核接受。 */
function mixedPack(): any {
  return {
    id: 'mixed',
    title: '混合包',
    slug: 'you/mixed',
    promise: '各种资源都走一遍。',
    version: '0.2.0',
    license: 'MIT',
    hosts: ['dsh'],
    verify: [{ type: 'command', run: ['node', 'scripts/check.mjs'] }],
    resources: [
      {
        instanceId: 'r1',
        id: 'fmt',
        name: 'fmt',
        type: 'tool2',
        label: '格式化',
        source: { kind: 'library', label: '团队库', ref: 'library:fmt@1.0.0', pinned: '1.0.0' },
        files: [
          { path: 'fmt.mjs', content: '#!/usr/bin/env node\nconsole.log("fmt");\n' },
          { path: 'scripts/check.mjs', content: '#!/usr/bin/env node\n' },
        ],
        provides: ['tool/fmt@1'],
        needs: [],
        revisions: {},
      },
      {
        instanceId: 'r2',
        id: 'team',
        name: 'team',
        type: 'config',
        label: '团队配置',
        source: { kind: 'library', label: '团队库', ref: 'library:team@1.0.0', pinned: '1.0.0' },
        files: [{ path: 'team.yaml', content: 'team: yes\n' }],
        provides: [],
        needs: ['tool/fmt@1'],
        revisions: {},
      },
      {
        instanceId: 'r3',
        id: 'notes',
        name: 'notes',
        type: 'knowledge',
        label: '笔记',
        source: { kind: 'library', label: '团队库', ref: 'library:notes@1.0.0', pinned: '1.0.0' },
        files: [{ path: 'notes.md', content: '# 笔记\n' }],
        provides: [],
        needs: [],
        revisions: {},
      },
      {
        instanceId: 'r4',
        id: 'greet',
        name: 'greet',
        type: 'prompt',
        label: '打招呼',
        source: { kind: 'library', label: '团队库', ref: 'library:greet@1.0.0', pinned: '1.0.0' },
        files: [{ path: 'greet.md', content: '打个招呼。\n' }],
        provides: [],
        needs: [],
        revisions: {},
      },
      {
        instanceId: 'r5',
        id: 'local-mcp',
        name: 'local-mcp',
        type: 'mcp',
        label: '本机工具服务',
        source: { kind: 'local', label: '本机 · mcp.json', ref: './mcp.json', pinned: '1.0.0' },
        files: [
          {
            path: 'mcp.json',
            content: JSON.stringify({
              mcpServers: { local: { transport: 'stdio', command: 'npx', args: ['-y', 'local-mcp@1.0.0'], env: {} } },
            }),
          },
        ],
        provides: ['tool/local@1'],
        needs: [],
        revisions: {},
      },
    ],
  };
}

/* ============================================================== SHA-256 */

describe('sha256Base64', () => {
  // 公开向量：不依赖 node:crypto，先把算法钉死。
  it('公开向量：空串、abc、fox', () => {
    expect(lib.sha256Base64('')).toBe('sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=');
    expect(lib.sha256Base64('abc')).toBe('sha256-ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=');
    expect(lib.sha256Base64('The quick brown fox jumps over the lazy dog')).toBe(
      'sha256-16j7swfXgJRpypq8sAguT41WUeRtPNt2LQLQvzfJ5ZI=',
    );
  });

  it('与 node:crypto 一致：块边界（55/56/63/64/65/119/120）', () => {
    const lengths = [0, 1, 2, 3, 54, 55, 56, 57, 63, 64, 65, 119, 120, 128, 200, 1000];
    for (const length of lengths) {
      const text = 'a'.repeat(length);
      const want = 'sha256-' + createHash('sha256').update(text, 'utf8').digest('base64');
      expect(lib.sha256Base64(text), `length ${length}`).toBe(want);
    }
  });

  it('UTF-8：中文、emoji、代理对', () => {
    for (const text of ['文档验收：先机械检查，再冷读。', '冷读 → 只修阻断项', '🜁emoji🙂', 'a\u0000b']) {
      const want = 'sha256-' + createHash('sha256').update(text, 'utf8').digest('base64');
      expect(lib.sha256Base64(text)).toBe(want);
    }
  });

  it('大文本（64KB）也一致', () => {
    const text = '冷读一遍再交。'.repeat(8192);
    const want = 'sha256-' + createHash('sha256').update(text, 'utf8').digest('base64');
    expect(lib.sha256Base64(text)).toBe(want);
  });

  it('同输入同输出', () => {
    expect(lib.sha256Base64('doc-review')).toBe(lib.sha256Base64('doc-review'));
  });
});

/* ============================================================== 令牌 */

describe('tokenInfo', () => {
  it('拆 form / name，人话名字用 labels', () => {
    const info = lib.tokenInfo('content/reader-brief@1', { 'content/reader-brief@1': '读者简报' }) as TokenInfo;
    expect(info).toMatchObject({
      token: 'content/reader-brief@1',
      form: 'content',
      name: 'reader-brief',
      label: '读者简报',
      formLabel: '内容',
    });
  });

  it('没有 labels 就用令牌尾名', () => {
    const info = lib.tokenInfo('tool/lint@1', {}) as TokenInfo;
    expect(info.label).toBe('lint');
    expect(info.formLabel).toBe('工具');
  });

  it('labels 缺省时读 window.PH_DATA.labels', () => {
    expect((lib.tokenInfo('content/team-conventions@1') as TokenInfo).label).toBe('团队约定');
  });

  it('不是令牌也给出可用的名字，不抛', () => {
    const info = lib.tokenInfo('乱七八糟', {}) as TokenInfo;
    expect(info).toMatchObject({ form: '', name: '乱七八糟', label: '乱七八糟', formLabel: '' });
  });
});

/* ============================================================== 走位 */

describe('showOf', () => {
  it('doc-review：四步，修订盖过原文，令牌都接上了', () => {
    const show = lib.showOf(docReview, LABELS) as Show;
    expect(show.hasSkill).toBe(true);
    expect(show.steps.map((step) => step.title)).toEqual([
      '机械检查',
      '冷读',
      '只修阻断项，不顺手改文风',
      '输出',
    ]);
    const brief = show.steps[1]!.tokens.find((token) => token.token === 'content/reader-brief@1');
    expect(brief).toMatchObject({ provider: 'reader-brief', missing: false });
    const lint = show.steps[0]!.tokens.find((token) => token.token === 'tool/lint@1');
    expect(lint).toMatchObject({ provider: 'markdownlint', missing: false });
    expect(show.gaps).toEqual([]);
  });

  it('写作工作流：缺团队约定，一步都没断错', () => {
    const show = lib.showOf(writing, LABELS) as Show;
    expect(show.hasSkill).toBe(true);
    expect(show.gaps).toHaveLength(1);
    expect(show.gaps[0]).toMatchObject({
      token: 'content/team-conventions@1',
      name: 'team-conventions',
      label: '团队约定',
      consumers: ['writing-coach'],
    });
    expect(show.gaps[0]!.stepIndexes).toEqual([2]);
  });

  it('preamble 单独：第一个 ## 之前的令牌不进步骤', () => {
    const body = `---
name: demo
description: 演示。
---

先读 content/preface@1 再动手。

## 1. 做事

用 tool/lint@1 扫一遍。

## 2. 收尾

写结论。
`;
    const show = lib.showOf(packWithSkill(body), {}) as Show;
    expect(show.preamble.map((token) => token.token)).toEqual(['content/preface@1']);
    expect(show.preamble[0]!.missing).toBe(true);
    expect(show.steps).toHaveLength(2);
    expect(show.steps[0]!.tokens.map((token) => token.token)).toEqual(['tool/lint@1']);
    expect(show.steps[0]!.missing).toBe(true);
  });

  it('没有 ## 时整篇算一步', () => {
    const show = lib.showOf(packWithSkill('---\nname: x\ndescription: y\n---\n\n直接做，用 tool/lint@1。\n'), {}) as Show;
    expect(show.steps).toHaveLength(1);
    expect(show.steps[0]!.title).toBe('按技能说明执行');
    expect(show.steps[0]!.tokens.map((token) => token.token)).toEqual(['tool/lint@1']);
  });

  it('围栏代码块里的 ## 不算步骤', () => {
    const body = '---\nname: x\ndescription: y\n---\n\n## 1. 写例子\n\n```md\n## 这是例子里的标题\n```\n\n## 2. 交\n';
    const show = lib.showOf(packWithSkill(body), {}) as Show;
    expect(show.steps.map((step) => step.title)).toEqual(['写例子', '交']);
  });

  it('没有技能资源：hasSkill:false，缺口从 needs 算', () => {
    const pack = {
      id: 'k',
      title: '只有知识',
      slug: 'you/k',
      promise: 'x',
      version: '0.1.0',
      license: 'MIT',
      hosts: ['dsh'],
      resources: [
        {
          instanceId: 'r1',
          id: 'notes',
          name: 'notes',
          type: 'knowledge',
          label: '笔记',
          source: { kind: 'library', label: '库', ref: 'library:notes@1', pinned: '1.0.0' },
          files: [{ path: 'notes.md', content: '# 笔记\n' }],
          provides: [],
          needs: ['content/missing-note@1'],
          revisions: {},
        },
      ],
      verify: [],
    };
    const show = lib.showOf(pack, {}) as Show;
    expect(show.hasSkill).toBe(false);
    expect(show.steps).toEqual([]);
    expect(show.gaps).toHaveLength(1);
    expect(show.gaps[0]!.consumers).toEqual(['notes']);
    expect(show.gaps[0]!.stepIndexes).toEqual([]);
  });

  it('缺口去重：两个技能引用同一个没接上的令牌，只出一条', () => {
    const pack = packWithSkill('---\nname: x\ndescription: y\n---\n\n## 1. 做\n\n用 content/none@1。\n');
    pack.resources.push({
      instanceId: 'r2',
      id: 'second-skill',
      name: 'second-skill',
      type: 'skill',
      label: '第二个技能',
      source: { kind: 'library', label: '库', ref: 'library:second-skill@1', pinned: '1.0.0' },
      files: [{ path: 'SKILL.md', content: '---\nname: second\ndescription: y\n---\n\n## 1. 也做\n\n也用 content/none@1。\n' }],
      provides: [],
      needs: ['content/none@1'],
      revisions: {},
    });
    const show = lib.showOf(pack, {}) as Show;
    expect(show.gaps).toHaveLength(1);
    expect(show.gaps[0]!.consumers).toEqual(['second-skill']);
  });
});

/* ============================================================== 检查 */

describe('checksOf', () => {
  it('八项，顺序固定，示例 doc-review 全过', () => {
    const result = lib.checksOf(docReview, 'dsh') as Checks;
    expect(result.checks.map((item) => item.id)).toEqual([
      'manifest',
      'closure',
      'skill-frontmatter',
      'pinned',
      'references',
      'layout',
      'command',
      'license',
    ]);
    expect(result.checks.every((item) => item.status !== 'fail')).toBe(true);
    expect(result.ok).toBe(true);
    expect(result.outcomes.map((item) => item.op)).toContain('link.skill');
    expect(result.outcomes.map((item) => item.op)).toContain('register.mcp');
  });

  it('写作工作流：能力断在团队约定，不进入交', () => {
    const result = lib.checksOf(writing, 'dsh') as Checks;
    expect(result.ok).toBe(false);
    const closure = checkOf(result, 'closure');
    expect(closure.status).toBe('fail');
    expect(closure.detail).toContain('content/team-conventions@1');
  });

  it('本机资源没有 pinned：fail 并点名', () => {
    const pack = sample(0);
    pack.resources[2].source = { kind: 'local', label: '本机 · 验收笔记', ref: './notes.md', pinned: null };
    const result = lib.checksOf(pack, 'dsh') as Checks;
    expect(result.ok).toBe(false);
    const pinned = checkOf(result, 'pinned');
    expect(pinned.status).toBe('fail');
    expect(pinned.detail).toContain('本机资源没有固定版本');
    expect(pinned.detail).toContain(pack.resources[2].label);
  });

  it('verify 命令缺文件：fail 并写出文件名', () => {
    const pack = sample(0);
    pack.verify = [{ type: 'command', run: ['node', 'scripts/self-test.mjs'] }];
    const result = lib.checksOf(pack, 'dsh') as Checks;
    expect(result.ok).toBe(false);
    const command = checkOf(result, 'command');
    expect(command.status).toBe('fail');
    expect(command.detail).toContain('scripts/self-test.mjs');
  });

  it('verify 命令的脚本没有 shebang：fail', () => {
    const pack = sample(0);
    pack.resources[0].files.push({ path: 'scripts/bare.mjs', content: 'console.log(1);\n' });
    pack.verify = [{ type: 'command', run: ['node', 'scripts/bare.mjs'] }];
    const command = checkOf(lib.checksOf(pack, 'dsh') as Checks, 'command');
    expect(command.status).toBe('fail');
    expect(command.detail).toContain('shebang');
  });

  it('技能缺 front matter：fail', () => {
    const pack = sample(0);
    pack.resources[0].files = [{ path: 'SKILL.md', content: '# 没有 front matter\n' }];
    pack.resources[0].revisions = {};
    const frontMatter = checkOf(lib.checksOf(pack, 'dsh') as Checks, 'skill-frontmatter');
    expect(frontMatter.status).toBe('fail');
    expect(frontMatter.detail).toContain('name');
  });

  it('正文引用了没声明的令牌：warn，不阻断', () => {
    const pack = sample(0);
    pack.resources[0].needs = ['tool/lint@1'];
    const result = lib.checksOf(pack, 'dsh') as Checks;
    const references = checkOf(result, 'references');
    expect(references.status).toBe('warn');
    expect(references.detail).toContain('content/reader-brief@1');
    expect(result.ok).toBe(true);
  });

  it('缺少身份：manifest fail；没有宿主：layout fail', () => {
    const pack = sample(0);
    pack.promise = '';
    pack.hosts = [];
    const result = lib.checksOf(pack, undefined) as Checks;
    expect(checkOf(result, 'manifest').status).toBe('fail');
    expect(checkOf(result, 'manifest').detail).toContain('承诺');
    expect(checkOf(result, 'layout').status).toBe('fail');
  });

  it('许可证缺失 fail，UNLICENSED warn', () => {
    const noLicense = clone(sample(0));
    noLicense.license = '';
    expect(checkOf(lib.checksOf(noLicense, 'dsh') as Checks, 'license').status).toBe('fail');
    const unlicensed = clone(sample(0));
    unlicensed.license = 'UNLICENSED';
    expect(checkOf(lib.checksOf(unlicensed, 'dsh') as Checks, 'license').status).toBe('warn');
  });

  it('落点写的是人话路径', () => {
    const layout = checkOf(lib.checksOf(docReview, 'dsh') as Checks, 'layout');
    expect(layout.status).toBe('pass');
    expect(layout.detail).toContain('skills/doc-review');
    expect(layout.detail).toContain('resources/review-rubric.md');
  });
});

/* ============================================================== 哈希 */

describe('哈希', () => {
  it('都是 sha256- + base64', () => {
    for (const hash of [lib.contentHashOf(docReview), lib.planHashOf(docReview, 'dsh'), lib.stateHashOf(docReview)]) {
      expect(hash).toMatch(/^sha256-[A-Za-z0-9+/]+={0,2}$/);
    }
  });

  it('内容哈希与资源顺序无关，但改承诺 / 改文件会变', () => {
    const base = lib.contentHashOf(docReview);
    const reversed = sample(0);
    reversed.resources.reverse();
    expect(lib.contentHashOf(reversed)).toBe(base);

    const renamed = sample(0);
    renamed.promise = '换一句承诺。';
    expect(lib.contentHashOf(renamed)).not.toBe(base);

    const edited = sample(0);
    edited.resources[0].revisions = {};
    edited.resources[0].files[0].content = edited.resources[0].files[0].content + '\n补一句。\n';
    expect(lib.contentHashOf(edited)).not.toBe(base);
  });

  it('版本不进内容哈希，但进状态哈希', () => {
    const base = lib.contentHashOf(docReview);
    const bumped = sample(0);
    bumped.version = '0.2.0';
    expect(lib.contentHashOf(bumped)).toBe(base);
    expect(lib.stateHashOf(bumped)).not.toBe(lib.stateHashOf(docReview));
  });

  it('计划哈希按宿主分开，等于同一份计划重复算的结果', () => {
    const dsh = lib.planHashOf(docReview, 'dsh');
    expect(lib.planHashOf(docReview, 'dsh')).toBe(dsh);
    expect(lib.planHashOf(docReview, 'claude-code')).not.toBe(dsh);
  });
});

/* ============================================================== packhub.yaml */

describe('packYamlOf', () => {
  it('能被真实 schema 解析', () => {
    const yaml = lib.packYamlOf(docReview, '0.1.0') as string;
    const loaded = parseManifest(yaml, 'packhub.yaml');
    expect(loaded.issues).toEqual([]);
    const manifest = loaded.manifest as any;
    expect(manifest.metadata).toMatchObject({
      name: 'lvlc233/doc-review',
      version: '0.1.0',
      license: 'MIT',
    });
    const byId = new Map<string, any>(manifest.resources.map((item: any) => [item.id, item]));
    expect(byId.get('doc-review')).toMatchObject({ type: 'skill', source: './skills/doc-review' });
    expect(byId.get('markdownlint')).toMatchObject({
      type: 'mcp',
      source: 'npm:@dougis/markdown-lint-mcp@1.0.5',
      transport: 'stdio',
    });
    expect(byId.get('review-rubric')).toMatchObject({ type: 'knowledge', source: './resources/review-rubric.md' });
    expect(byId.get('reader-brief')).toMatchObject({ type: 'prompt', source: './resources/reader-brief.md' });
    // 自检脚本改写成安装后的位置，plan 的 ${layout.*} 才插得上
    expect(manifest.verify[0].run[1]).toBe('${layout.skillsDir}/doc-review/scripts/check-structure.mjs');
  });

  it('写的是合入修订后的内容', () => {
    const yaml = lib.packYamlOf(docReview, '0.1.0') as string;
    expect(yaml).not.toContain('只修阻断项\n');
    expect(yaml).toContain('lvlc233/doc-review');
  });

  it('tool2 带 commands，config / prompt / knowledge 的 source 指向包内文件', () => {
    const pack = {
      id: 'mixed',
      title: '混合包',
      slug: 'you/mixed',
      promise: '各种资源都走一遍。',
      version: '0.2.0',
      license: 'MIT',
      hosts: ['dsh'],
      verify: [],
      resources: [
        {
          instanceId: 'r1',
          id: 'fmt',
          name: 'fmt',
          type: 'tool2',
          label: '格式化',
          source: { kind: 'local', label: '本机', ref: './fmt.mjs', pinned: '1.0.0' },
          files: [{ path: 'fmt.mjs', content: '#!/usr/bin/env node\nconsole.log("fmt");\n' }],
          provides: ['tool/fmt@1'],
          needs: [],
          revisions: {},
        },
        {
          instanceId: 'r2',
          id: 'team',
          name: 'team',
          type: 'config',
          label: '团队配置',
          source: { kind: 'library', label: '库', ref: 'library:team@1', pinned: '1.0.0' },
          files: [{ path: 'team.yaml', content: 'team: yes\n' }],
          provides: [],
          needs: ['tool/fmt@1'],
          revisions: {},
        },
        {
          instanceId: 'r3',
          id: 'notes',
          name: 'notes',
          type: 'knowledge',
          label: '笔记',
          source: { kind: 'library', label: '库', ref: 'library:notes@1', pinned: '1.0.0' },
          files: [{ path: 'notes.md', content: '# 笔记\n' }],
          provides: [],
          needs: [],
          revisions: {},
        },
      ],
    };
    const yaml = lib.packYamlOf(pack, '0.2.0') as string;
    const loaded = parseManifest(yaml, 'packhub.yaml');
    expect(loaded.issues).toEqual([]);
    const byId = new Map<string, any>((loaded.manifest as any).resources.map((item: any) => [item.id, item]));
    expect(byId.get('fmt')).toMatchObject({ type: 'tool2', source: './tools/fmt' });
    expect(byId.get('fmt').commands[0]).toMatchObject({ name: 'fmt', exec: 'fmt.mjs', runtime: 'node' });
    expect(byId.get('team')).toMatchObject({ type: 'config', source: './config/team' });
    expect(byId.get('team').needs).toEqual(['tool/fmt@1']);
    expect(byId.get('notes')).toMatchObject({ type: 'knowledge', source: './resources/notes.md' });
  });

  it('本机 MCP：source 指向包内 mcp.json，verify 指向 tool2 的执行体位置', () => {
    const yaml = lib.packYamlOf(mixedPack(), '0.2.0') as string;
    const loaded = parseManifest(yaml, 'packhub.yaml');
    expect(loaded.issues).toEqual([]);
    const manifest = loaded.manifest as any;
    const byId = new Map<string, any>(manifest.resources.map((item: any) => [item.id, item]));
    expect(byId.get('local-mcp')).toMatchObject({ type: 'mcp', source: './mcp/local-mcp/mcp.json', transport: 'stdio' });
    expect(byId.get('local-mcp').config).toMatchObject({ command: 'npx' });
    expect(manifest.verify[0].run[1]).toBe('${layout.cacheDir}/tools/fmt/scripts/check.mjs');
  });

  it('资源标识不是 kebab-case 时 manifest fail', () => {
    const pack = clone(docReview);
    pack.resources[0].id = 'DocReview';
    const manifest = checkOf(lib.checksOf(pack, 'dsh') as Checks, 'manifest');
    expect(manifest.status).toBe('fail');
    expect(manifest.detail).toContain('DocReview');
  });

  it('标识不是 owner/name 时清单会报出来（schema 兜底）', () => {
    const pack = clone(docReview);
    pack.slug = 'doc review';
    const loaded = parseManifest(lib.packYamlOf(pack, '0.1.0') as string, 'packhub.yaml');
    expect(loaded.issues.length).toBeGreaterThan(0);
    expect(checkOf(lib.checksOf(pack, 'dsh') as Checks, 'manifest').status).toBe('fail');
  });
});

/* ============================================================== 包文件 + 真计划 */

describe('packFilesOf', () => {
  it('自包含：packhub.yaml + 资源文件 + rehearsal.json', () => {
    const files = lib.packFilesOf(docReview, '0.1.0') as { path: string; content: string }[];
    const paths = files.map((file) => file.path);
    expect(paths).toContain('packhub.yaml');
    expect(paths).toContain('skills/doc-review/SKILL.md');
    expect(paths).toContain('skills/doc-review/scripts/check-structure.mjs');
    expect(paths).toContain('resources/review-rubric.md');
    expect(paths).toContain('resources/reader-brief.md');
    expect(paths).toContain('rehearsal.json');

    const skill = files.find((file) => file.path === 'skills/doc-review/SKILL.md')!;
    expect(skill.content).toContain('只修阻断项，不顺手改文风');
    const rubric = files.find((file) => file.path === 'resources/review-rubric.md')!;
    expect(rubric.content).toContain('关键步骤没有能照着抄的例子');
  });

  it('rehearsal.json 是 Studio 排练记录，不冒充 registry 的 verify，contentHash 可复算', () => {
    const files = lib.packFilesOf(docReview, '0.1.0') as { path: string; content: string }[];
    const report = JSON.parse(files.find((file) => file.path === 'rehearsal.json')!.content);
    expect(report.apiVersion).toBe('packhub.dev/studio-rehearsal/v0');
    expect(report.provenance).toBe('packhub-studio');
    expect(report.authoritative).toBe(false);
    expect(report.note).toContain('registry');
    expect(report.contentHash).toBe(lib.contentHashOf(docReview));
    expect(report.studioPlanHash).toBe(lib.planHashOf(docReview, 'dsh'));
    expect(report.planHash).toBeUndefined();
    expect(report.ok).toBe(true);
    expect(report.pack).toBe('lvlc233/doc-review@0.1.0');
    expect(report.checks).toHaveLength(8);
    expect(report.checks[0]).toMatchObject({ index: 0, status: 'pass' });
    expect(report.outcomes[0]).toMatchObject({ op: 'link.skill', status: 'done' });
    expect(report.env.runtime).toBe('packhub-studio');
    expect(typeof report.verifiedAt).toBe('string');
  });

  it('混合资源包：六种类型都写盘后 plan 认它', () => {
    const pack = mixedPack();
    const dir = join(SCRATCH, 'mixed-pack');
    mkdirSync(dir, { recursive: true });
    writeFiles(dir, lib.packFilesOf(pack, '0.2.0') as { path: string; content: string }[]);
    expect(existsSync(join(dir, 'mcp/local-mcp/mcp.json'))).toBe(true);
    expect(existsSync(join(dir, 'tools/fmt/scripts/check.mjs'))).toBe(true);
    const run = runPackhub(['plan', dir]);
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(run.stdout).toContain('you/mixed@0.2.0');
    expect(run.stdout).toContain('register.mcp');
    expect(run.stdout).toContain('link.exec');
    expect(run.stdout).toContain('copy');
  });

  it('真实内核：pnpm packhub plan 能解析生成的包', () => {
    const dir = join(SCRATCH, 'doc-review-pack');
    mkdirSync(dir, { recursive: true });
    for (const file of lib.packFilesOf(docReview, '0.1.0') as { path: string; content: string }[]) {
      const target = join(dir, file.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file.content, 'utf8');
    }
    const run = spawnSync(
      process.execPath,
      ['--experimental-strip-types', join(REPO, 'apps/local/src/bin.ts'), 'plan', dir],
      { cwd: REPO, encoding: 'utf8' },
    );
    expect(run.stderr).not.toContain('error');
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(run.stdout).toContain('lvlc233/doc-review@0.1.0');
    expect(run.stdout).toContain('link.skill');
    expect(run.stdout).toContain('register.mcp');
  });

  it('生成的 rehearsal.json 写盘后 relock / plan 仍认这个包', () => {
    const dir = join(SCRATCH, 'doc-review-relock');
    mkdirSync(dir, { recursive: true });
    for (const file of lib.packFilesOf(docReview, '0.1.0') as { path: string; content: string }[]) {
      const target = join(dir, file.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, file.content, 'utf8');
    }
    const run = spawnSync(
      process.execPath,
      ['--experimental-strip-types', join(REPO, 'apps/local/src/bin.ts'), 'lock', dir, '--offline'],
      { cwd: REPO, encoding: 'utf8' },
    );
    expect(run.status, run.stdout + run.stderr).toBe(0);
    const lock = JSON.parse(readFileSync(join(dir, 'packhub.lock.json'), 'utf8'));
    expect(lock.contentHash).toMatch(/^sha256-[A-Za-z0-9+/]+={0,2}$/);
    expect(lock.resolved).toHaveLength(4);
  });
});

/* ============================================================== zip */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]!;
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  method: number;
  utf8: boolean;
  crc: number;
  data: Uint8Array;
}

/** 独立实现的 zip 读端：从中央目录读条目，按本地头定位数据（不碰 lib.js 的写出逻辑）。 */
function readZip(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('没有 EOCD，不是 zip');
  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const entries: ZipEntry[] = [];
  let cursor = cdOffset;
  for (let i = 0; i < count; i++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error('中央目录签名不对');
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const size = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(cursor + 46, cursor + 46 + nameLength),
    );
    if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error('本地头签名不对：' + name);
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    entries.push({ name, method, utf8: (flags & 0x800) !== 0, crc, data: bytes.subarray(dataStart, dataStart + size) });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

describe('zipOf', () => {
  it('store-only + 正确的 CRC32 + UTF-8 文件名，内容逐字节一致', () => {
    const files = [
      { path: 'packhub.yaml', content: 'apiVersion: packhub.dev/v0\n' },
      { path: 'skills/文档验收/SKILL.md', content: '# 文档验收\n\n冷读。\n' },
      { path: 'resources/reader-brief.md', content: '只回答两个问题。\n' },
    ];
    const bytes = lib.zipOf(files) as Uint8Array;
    const entries = readZip(bytes);
    expect(entries.map((entry) => entry.name)).toEqual(files.map((file) => file.path));
    for (const entry of entries) {
      expect(entry.method).toBe(0);
      expect(entry.utf8).toBe(true);
      expect(crc32(entry.data)).toBe(entry.crc);
      const original = files.find((file) => file.path === entry.name)!;
      expect(new TextDecoder().decode(entry.data)).toBe(original.content);
    }
  });

  it('同一份文件打两次字节一样', () => {
    const files = [{ path: 'a.txt', content: '同一个包。' }];
    expect(Array.from(lib.zipOf(files) as Uint8Array)).toEqual(Array.from(lib.zipOf(files) as Uint8Array));
  });

  it('Windows 解压：Expand-Archive 能解开整个包', () => {
    const powershell = join(
      process.env.SystemRoot ?? 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    if (process.platform !== 'win32' || !existsSync(powershell)) return; // 没有这个工具就没法这样验

    const files = lib.packFilesOf(docReview, '0.1.0') as { path: string; content: string }[];
    const zipPath = join(SCRATCH, 'doc-review.zip');
    writeFileSync(zipPath, lib.zipOf(files) as Uint8Array);
    const outDir = join(SCRATCH, 'unzipped');
    mkdirSync(outDir, { recursive: true });
    const run = spawnSync(
      powershell,
      ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${outDir}' -Force`],
      { encoding: 'utf8' },
    );
    expect(run.status, run.stderr).toBe(0);
    for (const file of files) {
      const extracted = readFileSync(join(outDir, file.path), 'utf8');
      expect(extracted).toBe(file.content);
    }
    expect(existsSync(join(outDir, 'packhub.yaml'))).toBe(true);
    expect(existsSync(join(outDir, 'rehearsal.json'))).toBe(true);
  });

  it('文件名由 artifactName 决定，安装指令按宿主各一行', () => {
    expect(lib.artifactName(docReview, '0.1.0')).toBe('lvlc233-doc-review-0.1.0.zip');
    expect(lib.artifactName(docReview)).toBe('lvlc233-doc-review-0.1.0.zip');
    expect(lib.installCommands(docReview, '0.1.0')).toEqual([
      { host: 'dsh', command: 'pnpm pal install ./lvlc233-doc-review-0.1.0 --host dsh' },
    ]);
    const twoHosts = clone(docReview);
    twoHosts.hosts = ['dsh', 'claude-code'];
    expect((lib.installCommands(twoHosts, '0.2.0') as any[]).map((item) => item.host)).toEqual(['dsh', 'claude-code']);
  });
});
