// 整合层补丁的作者面：explain 列出补丁、diff 与上次 build 的 v0 modify 对比、
// 以及 IntentPatch / IntentIntegration 与 v0 清单的镜像（schema 是权威）。

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import ts from 'typescript';
import packhubSchema from '../../../schema/packhub.v0.schema.json' with { type: 'json' };
import { build } from '../src/build.ts';
import { compileIntent } from '../src/compile.ts';
import { diffPack } from '../src/diff.ts';
import { loadIntentFile } from '../src/intent.ts';
import { editPart, explainPack } from '../src/scaffold.ts';

const here = dirname(fileURLToPath(import.meta.url));
const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-integration-surface-'));
  temps.push(dir);
  return dir;
}

const HEAD = `apiVersion: packhub.dev/author/v0
pack:
  name: acme/surface
  version: "0.1.0"
parts:
  - id: doc
    kind: doc
    from: ./docs/a.md
`;

/** 一个只有本地 doc 的包；整合层直接从文本追加。 */
function makePack(extra = ''): string {
  const dir = temp();
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'a.md'), '# 标题\n\n正文\n', 'utf8');
  writeFileSync(join(dir, 'pack.yaml'), `${HEAD}${extra}`, 'utf8');
  return dir;
}

describe('explain 接补丁', () => {
  it('没有补丁时明说「没有补丁」，patch 是空数组', () => {
    const result = explainPack(makePack());
    expect(result.ok).toBe(true);
    expect(result.patch).toEqual([]);
    expect(result.lines.join('\n')).toContain('没有补丁');
  });

  it('有补丁时逐条列出 part/file/at/with 摘要，并原样给调用方', () => {
    const dir = makePack();
    expect(editPart({ dir, part: 'doc', at: '# 标题', with: '# 我的标题' }).ok).toBe(true);
    expect(editPart({ dir, part: 'doc', at: '正文', where: 'after', with: '补一句' }).ok).toBe(true);

    const result = explainPack(dir);
    const text = result.lines.join('\n');
    expect(text).toContain('入口指南：编译期生成');
    expect(text).toContain('补丁：2 条');
    expect(text).toContain('doc · # 标题 → 替换为 "# 我的标题"');
    expect(text).toContain('doc · 正文 → 替换为 "补一句"');
    expect(result.patch).toHaveLength(2);
    expect(result.patch[0]).toMatchObject({ part: 'doc', at: '# 标题', with: '# 我的标题' });
  });

  it('同一个 part/file/at 再写一次是替换，不是追加', () => {
    const dir = makePack();
    expect(editPart({ dir, part: 'doc', at: '# 标题', with: 'A' }).ok).toBe(true);
    expect(editPart({ dir, part: 'doc', at: '# 标题', with: 'B' }).ok).toBe(true);
    const patch = explainPack(dir).patch;
    expect(patch).toHaveLength(1);
    expect(patch[0]?.with).toBe('B');
  });

  it('被排除的部件在 explain 里标出来', () => {
    const dir = makePack(`integration:
  exclude:
    - part: doc
      reason: 有更好的入口指南
`);
    const result = explainPack(dir);
    expect(result.ok).toBe(true);
    expect(result.lines.join('\n')).toContain('已排除');
  });
});

describe('diff 接补丁：当前 integration.patch vs 上次 build 的 v0 modify', () => {
  it('build 后新增补丁 → added 有明细，removed/changed 为空', async () => {
    const dir = makePack();
    expect((await build({ dir })).ok).toBe(true);
    expect(editPart({ dir, part: 'doc', at: '# 标题', with: '# 新标题' }).ok).toBe(true);

    const result = diffPack(dir);
    expect(result.ok).toBe(true);
    expect(result.patch.added).toHaveLength(1);
    expect(result.patch.added[0]).toContain('doc · # 标题');
    expect(result.patch.removed).toEqual([]);
    expect(result.patch.changed).toEqual([]);
  });

  it('同一个定位改了 with → changed；删一条、加一条分别进 removed / added', async () => {
    const dir = makePack(`integration:
  patch:
    - part: doc
      at: "# 标题"
      with: "旧标题"
    - part: doc
      at: "正文"
      with: "旧正文"
`);
    expect((await build({ dir })).ok).toBe(true);

    writeFileSync(join(dir, 'pack.yaml'), `${HEAD}integration:
  patch:
    - part: doc
      at: "# 标题"
      with: "新标题"
    - part: doc
      at: "新段"
      where: after
      with: "新增"
`, 'utf8');

    const result = diffPack(dir);
    expect(result.ok).toBe(true);
    expect(result.patch.changed).toHaveLength(1);
    expect(result.patch.changed[0]).toContain('doc · # 标题');
    expect(result.patch.changed[0]).toContain('替换为 "旧标题"');
    expect(result.patch.changed[0]).toContain('替换为 "新标题"');
    expect(result.patch.removed).toHaveLength(1);
    expect(result.patch.removed[0]).toContain('doc · 正文');
    expect(result.patch.added).toHaveLength(1);
    expect(result.patch.added[0]).toContain('doc · 新段');
  });

  it('上次 build 没有补丁、当前也没有 → 三类都空（不误报）', async () => {
    const dir = makePack();
    expect((await build({ dir })).ok).toBe(true);
    const result = diffPack(dir);
    expect(result.patch).toEqual({ added: [], removed: [], changed: [] });
  });

  it('同一目标上的重复补丁按条数比较，不会互相覆盖', async () => {
    const dir = makePack(`integration:
  patch:
    - part: doc
      at: "# 标题"
      with: "v1"
`);
    expect((await build({ dir })).ok).toBe(true);

    writeFileSync(join(dir, 'pack.yaml'), `${HEAD}integration:
  patch:
    - part: doc
      at: "# 标题"
      with: "v1"
    - part: doc
      at: "# 标题"
      with: "v2"
`, 'utf8');
    const addedSecond = diffPack(dir);
    expect(addedSecond.patch.added).toHaveLength(1);
    expect(addedSecond.patch.added[0]).toContain('替换为 "v2"');
    expect(addedSecond.patch.changed).toEqual([]);

    writeFileSync(join(dir, 'pack.yaml'), `${HEAD}integration:
  patch:
    - part: doc
      at: "# 标题"
      with: "v2"
`, 'utf8');
    const changedOne = diffPack(dir);
    expect(changedOne.patch.changed).toHaveLength(1);
    expect(changedOne.patch.changed[0]).toContain('替换为 "v1"');
    expect(changedOne.patch.changed[0]).toContain('替换为 "v2"');
    expect(changedOne.patch.added).toEqual([]);
    expect(changedOne.patch.removed).toEqual([]);
  });

  it('没有 build/v0 清单时不失败，当前补丁按新增算', async () => {
    const dir = makePack();
    expect((await build({ dir })).ok).toBe(true);
    rmSync(join(dir, 'build', 'v0'), { recursive: true, force: true });
    expect(editPart({ dir, part: 'doc', at: '# 标题', with: '# 新' }).ok).toBe(true);
    const result = diffPack(dir);
    expect(result.ok).toBe(true);
    expect(result.patch.added).toHaveLength(1);
  });
});

/** 读 types.ts 里一个接口的直接属性：字段名 → 可选性 + 类型节点。 */
function interfaceFields(name: string): Map<string, { optional: boolean; node: ts.TypeNode | undefined }> {
  const source = ts.createSourceFile(
    join(here, '..', 'src', 'types.ts'),
    ts.sys.readFile(join(here, '..', 'src', 'types.ts')) ?? '',
    ts.ScriptTarget.Latest,
    true,
  );
  for (const statement of source.statements) {
    if (!ts.isInterfaceDeclaration(statement) || statement.name.text !== name) continue;
    const fields = new Map<string, { optional: boolean; node: ts.TypeNode | undefined }>();
    for (const member of statement.members) {
      if (!ts.isPropertySignature(member) || !member.name || !ts.isIdentifier(member.name)) {
        throw new Error(`${name} 里有非属性成员：${member.getText(source)}`);
      }
      fields.set(member.name.text, { optional: member.questionToken !== undefined, node: member.type });
    }
    return fields;
  }
  throw new Error(`types.ts 里找不到接口 ${name}`);
}

/** 一个类型节点上的字符串字面量集合（字面量联合）。 */
function literalsOf(node: ts.TypeNode | undefined): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.TypeNode | undefined): void => {
    if (!n) return;
    if (ts.isLiteralTypeNode(n) && ts.isStringLiteral(n.literal)) out.add(n.literal.text);
    if (ts.isUnionTypeNode(n)) for (const item of n.types) visit(item);
  };
  visit(node);
  return out;
}

/** 一个类型节点的大类：string / null / object（与 schema 的 type 词对齐）。 */
function categoriesOf(node: ts.TypeNode | undefined): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.TypeNode | undefined): void => {
    if (!n) return;
    if (ts.isUnionTypeNode(n)) { for (const item of n.types) visit(item); return; }
    if (ts.isLiteralTypeNode(n)) { if (n.literal.kind === ts.SyntaxKind.NullKeyword) out.add('null'); return; }
    if (n.kind === ts.SyntaxKind.StringKeyword) { out.add('string'); return; }
    out.add('object');
  };
  visit(node);
  return out;
}

describe('整合字段与 v0 清单的镜像（schema 是权威）', () => {
  type SchemaNode = Record<string, unknown> & {
    $ref?: string;
    properties?: Record<string, SchemaNode>;
    required?: string[];
  };
  const root = packhubSchema as unknown as SchemaNode & { definitions?: Record<string, SchemaNode> };

  /** 顺着 $ref 走到底：schema 把定义放在 definitions 还是就地写，都能取到。 */
  function deref(node: SchemaNode | undefined): SchemaNode {
    let current = node;
    while (current && typeof current.$ref === 'string') {
      const path = current.$ref.replace(/^#\//, '').split('/');
      current = path.reduce<SchemaNode | undefined>(
        (acc, key) => (acc?.[key] as SchemaNode | undefined),
        root,
      );
    }
    if (!current) throw new Error('schema 引用解析不到');
    return current;
  }

  const modify = (deref(root.definitions?.modify) as unknown as {
    items: { required: string[]; properties: Record<string, unknown> };
  }).items;

  it('IntentPatch 的字段（part 除外）与 modify 的属性一一对应', () => {
    const fields = interfaceFields('IntentPatch');
    const mapped = [...fields.keys()].map((key) => (key === 'part' ? 'resource' : key)).sort();
    expect(mapped).toEqual(Object.keys(modify.properties).sort());
    // required 归属：modify.required 正好是 IntentPatch 里没标 ? 的两个字段
    expect([...modify.required].sort()).toEqual(
      [...fields.entries()].filter(([, field]) => !field.optional).map(([key]) => (key === 'part' ? 'resource' : key)).sort(),
    );
  });

  it('where 的枚举两边一致；作者的 with 只写文本 / null（参数走 tune）', () => {
    const fields = interfaceFields('IntentPatch');
    const where = modify.properties.where as { enum: string[] };
    expect([...literalsOf(fields.get('where')?.node)].sort()).toEqual([...where.enum].sort());

    // 清单能表达对象参数（内核的 modify 支持），作者面不写：作者面的参数改动一律走 tune。
    const withValue = modify.properties.with as { oneOf: { type: string }[] };
    expect(new Set(withValue.oneOf.map((item) => item.type))).toEqual(new Set(['string', 'null', 'object']));
    expect([...categoriesOf(fields.get('with')?.node)].sort()).toEqual(['null', 'string']);
  });

  it('IntentIntegration 的三类事实与 schema 的 integration 对齐，bridge 不在其中', () => {
    const fields = interfaceFields('IntentIntegration');
    expect([...fields.keys()].sort()).toEqual(['exclude', 'patch', 'tune']);
    const integration = deref(root.properties?.integration);
    expect(Object.keys(integration.properties ?? {}).sort()).toEqual(['bridge', 'exclude', 'patch', 'tune']);
  });

  it('六种字段都能编译成 schema 接受的 modify（compiled keys ⊆ schema properties）', () => {
    const dir = temp();
    mkdirSync(join(dir, 'docs'), { recursive: true });
    mkdirSync(join(dir, 'tools'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'a.md'), '# 标题\n');
    writeFileSync(join(dir, 'tools', 'do.mjs'), 'console.log(1)\n');
    writeFileSync(join(dir, 'pack.yaml'), `apiVersion: packhub.dev/author/v0
pack: { name: acme/surface, version: "0.1.0" }
parts:
  - id: tool
    kind: command
    from: ./tools
    commands:
      - name: do
        run: do.mjs
        usage: do
integration:
  patch:
    - part: tool
      file: do.mjs
      at: "// anchor"
      nth: 2
      where: after
      with: "// patched"
`, 'utf8');
    const loaded = loadIntentFile(join(dir, 'pack.yaml'));
    const compiled = compileIntent(loaded.intent, { dir, mode: 'check', line: loaded.line });
    expect(compiled.issues.errors).toEqual([]);
    const item = compiled.manifest?.modify?.[0];
    expect(item).toBeTruthy();
    expect(Object.keys(item!).sort()).toEqual(['at', 'file', 'nth', 'resource', 'where', 'with']);
    for (const key of Object.keys(item!)) expect(Object.keys(modify.properties)).toContain(key);
    expect(item).toMatchObject({ resource: 'tool', file: 'do.mjs', at: '// anchor', nth: 2, where: 'after', with: '// patched' });
  });
});
