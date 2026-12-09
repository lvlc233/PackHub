// 整合层：patch（改正文）/ exclude（不装）/ tune（调参）/ bridge（跨资源桥接）/ entry（入口指南）。
// 作者只写「选了什么、调了什么、接到哪」，清单里的资源、依赖、指南由编译期补齐。

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearEntry,
  compileIntent,
  editPart,
  loadIntentFile,
  newPack,
  removeEdit,
  removePart,
  setEntry,
} from '../src/index.ts';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-integration-'));
  temps.push(dir);
  return dir;
}

const HEAD = `apiVersion: packhub.dev/author/v0
pack: { name: acme/integration, version: "0.1.0", title: 整合样例 }
about: 把起步指南、审阅技能、检查命令整合成一个包
parts:
  - id: guide
    kind: doc
    from: ./docs/guide.md
  - id: review
    kind: skill
    from: ./skills/review
  - id: lint
    kind: mcp
    from: npm:lint@1.0.0
    args: ["--stdin"]
  - id: tool
    kind: command
    from: ./tools
    commands:
      - name: do-it
        run: do-it.mjs
        usage: do-it --check
`;

/** 一个四部件的包；extra 直接接在 HEAD 后面（整合层 / data 之类）。 */
function pack(extra = ''): string {
  const dir = temp();
  newPack({ name: 'acme/integration', dir });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  mkdirSync(join(dir, 'skills/review'), { recursive: true });
  mkdirSync(join(dir, 'tools'), { recursive: true });
  writeFileSync(join(dir, 'docs/guide.md'), '# 指南\n\n正文\n', 'utf8');
  writeFileSync(join(dir, 'docs/a.md'), '# 标题\n\n正文\n', 'utf8');
  writeFileSync(join(dir, 'skills/review/SKILL.md'), '# review\n', 'utf8');
  writeFileSync(join(dir, 'tools/do-it.mjs'), 'console.log(1)\n', 'utf8');
  writeFileSync(join(dir, 'pack.yaml'), `${HEAD}${extra}`, 'utf8');
  return dir;
}

function compile(dir: string) {
  const loaded = loadIntentFile(join(dir, 'pack.yaml'));
  const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line, file: 'pack.yaml' });
  return { loaded, compiled };
}

/** 在 pack.yaml 里做一处文本替换（给部件加 entry / needs 用）。 */
function patchText(dir: string, from: string, to: string): void {
  const text = readFileSync(join(dir, 'pack.yaml'), 'utf8');
  writeFileSync(join(dir, 'pack.yaml'), text.replace(from, to), 'utf8');
}

describe('integration.patch', () => {
  it('编译成 v0 的 modify，并在 integration.patch 里留摘要；原件不动', () => {
    const dir = pack(`integration:
  patch:
    - part: guide
      at: "# 标题"
      with: "# 我的标题"
      note: 换成团队习惯的标题
`);
    const { loaded, compiled } = compile(dir);
    expect([...loaded.issues.errors, ...compiled.issues.errors]).toEqual([]);
    expect(compiled.manifest?.modify).toEqual([{ resource: 'guide', at: '# 标题', with: '# 我的标题' }]);
    expect(compiled.manifest?.integration?.patch).toEqual([
      { part: 'guide', at: '# 标题', note: '换成团队习惯的标题' },
    ]);
    expect(readFileSync(join(dir, 'docs/guide.md'), 'utf8')).toContain('# 指南');
  });

  it('指向不存在的部件：报错并给可用部件', () => {
    const dir = pack(`integration:
  patch:
    - part: nope
      with: x
`);
    const { compiled } = compile(dir);
    const error = compiled.issues.errors.find((i) => i.code === 'integration');
    expect(error?.message).toContain('nope');
    expect(error?.fix).toContain('guide');
  });

  it('with 写对象：意图层就拒绝，并指向 tune', () => {
    const dir = pack(`integration:
  patch:
    - part: lint
      with:
        args: [--fix]
`);
    const { loaded } = compile(dir);
    const error = loaded.issues.errors.find((i) => i.field === 'integration.patch[0].with');
    expect(error?.message).toContain('integration.tune');
  });

  it('目录资源要写 file；远程来源不能补丁', () => {
    const dir = pack(`integration:
  patch:
    - part: review
      with: x
    - part: lint
      with: y
`);
    const { compiled } = compile(dir);
    const messages = compiled.issues.errors.map((i) => i.message).join('\n');
    expect(messages).toContain('要写 file');
    expect(messages).toContain('远程来源不能覆盖修改');
  });

  it('editPart 写进 integration.patch，removeEdit 删掉', () => {
    const dir = pack();
    expect(editPart({ dir, part: 'guide', at: '# 标题', with: '我的' }).ok).toBe(true);
    const text = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    expect(text).toContain('integration:');
    expect(text).toContain('patch:');
    expect(removeEdit({ dir, index: 1 }).ok).toBe(true);
    const after = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    expect(after).not.toContain('integration:');
    expect(after).not.toContain('patch:');
  });

  it('editPart 指向不存在的部件：不写盘', () => {
    const dir = pack();
    const before = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    const result = editPart({ dir, part: 'nope', with: 'x' });
    expect(result.ok).toBe(false);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toBe(before);
  });
});

describe('integration.exclude', () => {
  it('被排除的部件不进 resources，但记录留在 integration.exclude', () => {
    const dir = pack(`integration:
  exclude:
    - part: review
      reason: 与 guide 重复
`);
    const { compiled } = compile(dir);
    expect(compiled.issues.errors).toEqual([]);
    expect(compiled.manifest?.resources.map((r) => r.id)).toEqual(['guide', 'lint', 'tool']);
    expect(compiled.installed.map((p) => p.id)).toEqual(['guide', 'lint', 'tool']);
    expect(compiled.manifest?.integration?.exclude).toEqual([{ part: 'review', reason: '与 guide 重复' }]);
  });

  it('指向不存在的部件：报错', () => {
    const dir = pack(`integration:
  exclude:
    - part: nope
`);
    const { compiled } = compile(dir);
    expect(compiled.issues.errors.some((i) => i.message.includes('排除指向不存在的部件'))).toBe(true);
  });

  it('被 needs 引用的部件不能排除', () => {
    const dir = pack(`integration:
  exclude:
    - part: lint
`);
    patchText(dir, '    from: ./skills/review\n', '    from: ./skills/review\n    needs: [lint]\n');
    const { compiled } = compile(dir);
    expect(compiled.issues.errors.some((i) => i.message.includes('不能排除'))).toBe(true);
  });

  it('入口部件不能排除：先去掉 entry', () => {
    const dir = pack(`integration:
  exclude:
    - part: guide
`);
    patchText(dir, '    from: ./docs/guide.md\n', '    from: ./docs/guide.md\n    entry: true\n');
    const { compiled } = compile(dir);
    expect(compiled.issues.errors.some((i) => i.message.includes('入口指南不能排除'))).toBe(true);
  });

  it('同一个部件排除两次：意图层报错', () => {
    const dir = pack(`integration:
  exclude:
    - part: review
    - part: review
`);
    const { loaded } = compile(dir);
    expect(loaded.issues.errors.some((i) => i.message.includes('不能排除两次'))).toBe(true);
  });
});

describe('integration.tune', () => {
  it('config 并进 MCP 资源参数，并在 manifest.integration.tune 里记录', () => {
    const dir = pack(`integration:
  tune:
    - part: lint
      config: { args: ["--fix", "--format", "json"] }
      note: 固定成 CI 用法
`);
    const { compiled } = compile(dir);
    expect(compiled.issues.errors).toEqual([]);
    const lint = compiled.manifest?.resources.find((r) => r.id === 'lint');
    expect(lint?.config).toEqual({ args: ['--fix', '--format', 'json'] });
    expect(compiled.manifest?.integration?.tune).toEqual([
      { part: 'lint', config: { args: ['--fix', '--format', 'json'] }, note: '固定成 CI 用法' },
    ]);
  });

  it('只有 MCP 能调参：别的部件报错', () => {
    const dir = pack(`integration:
  tune:
    - part: tool
      config: { args: [a] }
`);
    const { compiled } = compile(dir);
    expect(compiled.issues.errors.some((i) => i.message.includes('只有 MCP 部件能调参'))).toBe(true);
  });

  it('指向不存在的部件报错；同一部件写两条在意图层报错', () => {
    const nope = pack(`integration:
  tune:
    - part: ghost
      config: {}
`);
    expect(compile(nope).compiled.issues.errors.some((i) => i.message.includes('调参指向不存在的部件'))).toBe(true);

    const dup = pack(`integration:
  tune:
    - part: lint
      config: { args: [a] }
    - part: lint
      config: { args: [b] }
`);
    expect(compile(dup).loaded.issues.errors.some((i) => i.message.includes('只写一条调参'))).toBe(true);
  });

  it('config 不是对象：意图层报错', () => {
    const dir = pack(`integration:
  tune:
    - part: lint
      config: "args"
`);
    const { loaded } = compile(dir);
    expect(loaded.issues.errors.some((i) => i.field === 'integration.tune[0].config')).toBe(true);
  });
});

describe('部件的 bridge', () => {
  const BRIDGED = `  - id: link
    kind: doc
    from: ./docs/a.md
    bridge: [review, lint]
    note: 把审阅结论喂给检查命令
`;

  it('桥接自动给这个部件加上两端的安装依赖，并记进 manifest.integration.bridge', () => {
    const dir = pack(BRIDGED);
    const { compiled } = compile(dir);
    expect(compiled.issues.errors).toEqual([]);
    const link = compiled.manifest?.resources.find((r) => r.id === 'link');
    expect(link?.needs).toEqual(['skill/review@1', 'tool/lint@1']);
    expect(compiled.manifest?.integration?.bridge).toEqual([
      { part: 'link', between: ['review', 'lint'], note: '把审阅结论喂给检查命令' },
    ]);
    expect(compiled.notices.join('\n')).toContain('桥接');
  });

  it('端点不存在：报错并给可用部件', () => {
    const dir = pack(`  - id: link
    kind: doc
    from: ./docs/a.md
    bridge: [review, ghost]
`);
    const { compiled } = compile(dir);
    const error = compiled.issues.errors.find((i) => i.message.includes('ghost'));
    expect(error?.message).toContain('桥接');
    expect(error?.fix).toContain('review');
  });

  it('端点被排除：报错（桥接需要两端都装）', () => {
    const dir = pack(`${BRIDGED}integration:
  exclude:
    - part: lint
`);
    const { compiled } = compile(dir);
    expect(compiled.issues.errors.some((i) => i.message.includes('已被排除'))).toBe(true);
  });

  it('桥接部件本身不能排除', () => {
    const dir = pack(`${BRIDGED}integration:
  exclude:
    - part: link
`);
    const { compiled } = compile(dir);
    expect(compiled.issues.errors.some((i) => i.message.includes('桥接部件不能排除'))).toBe(true);
  });

  it('把自己当端点、少于两个端点、重复端点都报错', () => {
    const self = pack(`  - id: link
    kind: doc
    from: ./docs/a.md
    bridge: [link, review]
`);
    expect(compile(self).compiled.issues.errors.some((i) => i.message.includes('不能把自己当端点'))).toBe(true);

    const one = pack(`  - id: link
    kind: doc
    from: ./docs/a.md
    bridge: [review]
`);
    expect(compile(one).loaded.issues.errors.some((i) => i.message.includes('至少写两个'))).toBe(true);

    const dup = pack(`  - id: link
    kind: doc
    from: ./docs/a.md
    bridge: [review, review]
`);
    expect(compile(dup).loaded.issues.errors.some((i) => i.message.includes('重复'))).toBe(true);
  });
});

describe('部件的 entry 与 manifest.guide', () => {
  it('entry 部件编译成 guide.part', () => {
    const dir = pack();
    patchText(dir, '    from: ./docs/guide.md\n', '    from: ./docs/guide.md\n    entry: true\n');
    const { compiled } = compile(dir);
    expect(compiled.issues.errors).toEqual([]);
    expect(compiled.manifest?.guide).toEqual({ part: 'guide' });
  });

  it('没有 entry 时编译期生成 guide.content：部件清单 + 整合事实 + 状态目录', () => {
    const dir = pack(`integration:
  exclude:
    - part: review
      reason: 与 guide 重复
  tune:
    - part: lint
      config: { args: ["--fix"] }
      note: 固定成 CI 用法
data:
  - id: memory
    description: 审阅记录
`);
    const { compiled } = compile(dir);
    expect(compiled.issues.errors).toEqual([]);
    const content = compiled.manifest?.guide?.content ?? '';
    expect(content).toContain('# 整合样例');
    expect(content).toContain('把起步指南、审阅技能、检查命令整合成一个包');
    expect(content).toContain('先读');
    expect(content).toContain('`guide`（资料）');
    expect(content).toContain('`tool`（命令）');
    expect(content).toContain('命令 `do-it --check`');
    expect(content).toContain('排除 `review`：与 guide 重复');
    expect(content).toContain('调参 `lint`');
    expect(content).toContain('固定成 CI 用法');
    expect(content).toContain('状态目录');
    expect(content).toContain('.packhub/state/memory');
    // 被排除的部件不该出现在「装了什么」里
    expect(content).not.toContain('`review`（技能）');
  });

  it('entry 只能用在 doc 上', () => {
    const dir = pack(`  - id: lint2
    kind: mcp
    from: npm:lint@1.0.0
    entry: true
`);
    const { loaded } = compile(dir);
    expect(loaded.issues.errors.some((i) => i.field === 'entry')).toBe(true);
  });

  it('全包最多一个入口指南', () => {
    const dir = temp();
    newPack({ name: 'acme/integration', dir });
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs/guide.md'), '# 指南\n', 'utf8');
    writeFileSync(join(dir, 'docs/a.md'), '# a\n', 'utf8');
    writeFileSync(join(dir, 'pack.yaml'), `apiVersion: packhub.dev/author/v0
pack: { name: acme/integration, version: "0.1.0" }
parts:
  - id: one
    kind: doc
    from: ./docs/guide.md
    entry: true
  - id: two
    kind: doc
    from: ./docs/a.md
    entry: true
`, 'utf8');
    expect(compile(dir).loaded.issues.errors.some((i) => i.message.includes('入口指南只能有一个'))).toBe(true);
  });
});

describe('顶层字段', () => {
  it('experience / edits / context 都报不认识的字段', () => {
    for (const [key, extra] of [
      ['experience', 'experience: 很顺\n'],
      ['edits', 'edits:\n  - part: guide\n    with: x\n'],
      ['context', 'context: 一段上下文\n'],
    ] as const) {
      const dir = pack(extra);
      const { loaded } = compile(dir);
      const hit = loaded.issues.errors.find((i) => i.field === key);
      expect(hit, key).toBeTruthy();
      expect(hit?.message).toContain('不认识的字段');
    }
  });
});

describe('scaffold 的整合动作', () => {
  it('setEntry 清掉其它 entry，clearEntry 全部清空', () => {
    const dir = pack();
    expect(setEntry({ dir, part: 'guide' }).ok).toBe(true);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).toContain('entry: true');

    expect(setEntry({ dir, part: 'guide' }).ok).toBe(true);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8').match(/entry: true/g)).toHaveLength(1);

    expect(clearEntry({ dir }).ok).toBe(true);
    expect(readFileSync(join(dir, 'pack.yaml'), 'utf8')).not.toContain('entry: true');
  });

  it('setEntry 拒绝非 doc 部件与不存在的部件', () => {
    const dir = pack();
    expect(setEntry({ dir, part: 'lint' }).ok).toBe(false);
    expect(setEntry({ dir, part: 'nope' }).ok).toBe(false);
  });

  it('removePart 清掉 patch / exclude 里的引用，以及其他部件的 bridge', () => {
    const dir = pack(`  - id: link
    kind: doc
    from: ./docs/a.md
    bridge: [review, tool]
integration:
  exclude:
    - part: lint
  patch:
    - part: review
      file: SKILL.md
      with: x
    - part: guide
      at: "# 标题"
      with: "# 我的标题"
`);
    const result = removePart({ dir, id: 'review' });
    expect(result.ok).toBe(true);
    const text = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    expect(text).not.toContain('part: review');
    expect(text).toContain('part: guide');
    // 桥接只剩 tool 一个端点 → 桥部件也删掉
    expect(text).not.toContain('id: link');
    expect(result.notices.join('\n')).toContain('桥接部件 link');
  });

  it('removePart 删掉被排除的部件，exclude 记录跟着清', () => {
    const dir = pack(`integration:
  exclude:
    - part: review
      reason: 重复
`);
    expect(removePart({ dir, id: 'review' }).ok).toBe(true);
    const text = readFileSync(join(dir, 'pack.yaml'), 'utf8');
    expect(text).not.toContain('part: review');
    expect(text).not.toContain('integration:');
  });
});
