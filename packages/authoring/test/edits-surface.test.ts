// 覆盖修改的作者面：explain 列出 edits、diff 与上次 build 的 v0 modify 对比、
// 以及 edits 字段与 v0 清单 modify 的镜像（schema 是权威）。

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
  const dir = mkdtempSync(join(tmpdir(), 'packhub-edits-surface-'));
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

/** 一个只有本地 doc 的包；edits 直接从文本追加。 */
function makePack(extra = ''): string {
  const dir = temp();
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'a.md'), '# 标题\n\n正文\n', 'utf8');
  writeFileSync(join(dir, 'pack.yaml'), `${HEAD}${extra}`, 'utf8');
  return dir;
}

describe('explain 接覆盖修改', () => {
  it('没有 edits 时明说「没有覆盖修改」，edits 是空数组', () => {
    const result = explainPack(makePack());
    expect(result.ok).toBe(true);
    expect(result.edits).toEqual([]);
    expect(result.lines.join('\n')).toContain('没有覆盖修改');
  });

  it('有 edits 时逐条列出 part/file/at/with 摘要，并原样给调用方', () => {
    const dir = makePack();
    expect(editPart({ dir, part: 'doc', at: '# 标题', with: '# 我的标题' }).ok).toBe(true);
    expect(editPart({ dir, part: 'doc', at: '正文', where: 'after', with: '补一句' }).ok).toBe(true);

    const result = explainPack(dir);
    const text = result.lines.join('\n');
    expect(text).toContain('覆盖修改：2 条');
    expect(text).toContain('doc · # 标题 → 替换为 "# 我的标题"');
    expect(text).toContain('doc · 正文 → 替换为 "补一句"');
    expect(result.edits).toHaveLength(2);
    expect(result.edits[0]).toMatchObject({ part: 'doc', at: '# 标题', with: '# 我的标题' });
  });

  it('同一个 part/file/at 再写一次是替换，不是追加', () => {
    const dir = makePack();
    expect(editPart({ dir, part: 'doc', at: '# 标题', with: 'A' }).ok).toBe(true);
    expect(editPart({ dir, part: 'doc', at: '# 标题', with: 'B' }).ok).toBe(true);
    const edits = explainPack(dir).edits;
    expect(edits).toHaveLength(1);
    expect(edits[0]?.with).toBe('B');
  });

  it('对象补丁在 explain 里显示成「并参数」', () => {
    const dir = temp();
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', 'a.md'), '# 标题\n');
    writeFileSync(join(dir, 'pack.yaml'), `apiVersion: packhub.dev/author/v0
pack: { name: acme/surface, version: "0.1.0" }
parts:
  - id: lint
    kind: mcp
    from: npm:lint@1.0.0
edits:
  - part: lint
    with:
      args: [--fix]
`, 'utf8');
    const result = explainPack(dir);
    expect(result.lines.join('\n')).toContain('并参数 {"args":["--fix"]}');
  });
});

describe('diff 接覆盖修改：当前 edits vs 上次 build 的 v0 modify', () => {
  it('build 后新增 edits → added 有明细，removed/changed 为空', async () => {
    const dir = makePack();
    expect((await build({ dir })).ok).toBe(true);
    expect(editPart({ dir, part: 'doc', at: '# 标题', with: '# 新标题' }).ok).toBe(true);

    const result = diffPack(dir);
    expect(result.ok).toBe(true);
    expect(result.edits.added).toHaveLength(1);
    expect(result.edits.added[0]).toContain('doc · # 标题');
    expect(result.edits.removed).toEqual([]);
    expect(result.edits.changed).toEqual([]);
  });

  it('同一个定位改了 with → changed；删一条、加一条分别进 removed / added', async () => {
    const dir = makePack(`edits:
  - part: doc
    at: "# 标题"
    with: "旧标题"
  - part: doc
    at: "正文"
    with: "旧正文"
`);
    expect((await build({ dir })).ok).toBe(true);

    writeFileSync(join(dir, 'pack.yaml'), `${HEAD}edits:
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
    expect(result.edits.changed).toHaveLength(1);
    expect(result.edits.changed[0]).toContain('doc · # 标题');
    expect(result.edits.changed[0]).toContain('替换为 "旧标题"');
    expect(result.edits.changed[0]).toContain('替换为 "新标题"');
    expect(result.edits.removed).toHaveLength(1);
    expect(result.edits.removed[0]).toContain('doc · 正文');
    expect(result.edits.added).toHaveLength(1);
    expect(result.edits.added[0]).toContain('doc · 新段');
  });

  it('上次 build 没有 edits、当前也没有 → 三类都空（不误报）', async () => {
    const dir = makePack();
    expect((await build({ dir })).ok).toBe(true);
    const result = diffPack(dir);
    expect(result.edits).toEqual({ added: [], removed: [], changed: [] });
  });

  it('同一目标上的重复修改按条数比较，不会互相覆盖', async () => {
    const dir = makePack(`edits:
  - part: doc
    at: "# 标题"
    with: "v1"
`);
    expect((await build({ dir })).ok).toBe(true);

    writeFileSync(join(dir, 'pack.yaml'), `${HEAD}edits:
  - part: doc
    at: "# 标题"
    with: "v1"
  - part: doc
    at: "# 标题"
    with: "v2"
`, 'utf8');
    const addedSecond = diffPack(dir);
    expect(addedSecond.edits.added).toHaveLength(1);
    expect(addedSecond.edits.added[0]).toContain('替换为 "v2"');
    expect(addedSecond.edits.changed).toEqual([]);

    writeFileSync(join(dir, 'pack.yaml'), `${HEAD}edits:
  - part: doc
    at: "# 标题"
    with: "v2"
`, 'utf8');
    const changedOne = diffPack(dir);
    expect(changedOne.edits.changed).toHaveLength(1);
    expect(changedOne.edits.changed[0]).toContain('替换为 "v1"');
    expect(changedOne.edits.changed[0]).toContain('替换为 "v2"');
    expect(changedOne.edits.added).toEqual([]);
    expect(changedOne.edits.removed).toEqual([]);
  });

  it('没有 build/v0 清单时不失败，当前 edits 按新增算', async () => {
    const dir = makePack();
    expect((await build({ dir })).ok).toBe(true);
    rmSync(join(dir, 'build', 'v0'), { recursive: true, force: true });
    expect(editPart({ dir, part: 'doc', at: '# 标题', with: '# 新' }).ok).toBe(true);
    const result = diffPack(dir);
    expect(result.ok).toBe(true);
    expect(result.edits.added).toHaveLength(1);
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

describe('edits 字段与 v0 modify 的镜像（schema 是权威）', () => {
  const schema = packhubSchema as unknown as {
    definitions: { modify: { items: { required: string[]; properties: Record<string, unknown> } } };
  };
  const modify = schema.definitions.modify.items;

  it('IntentEdit 的字段（part 除外）与 modify 的属性一一对应，note 是 v0 独有', () => {
    const fields = interfaceFields('IntentEdit');
    const mapped = [...fields.keys()].map((key) => (key === 'part' ? 'resource' : key)).sort();
    expect(mapped).toEqual(Object.keys(modify.properties).filter((key) => key !== 'note').sort());
    // required 归属：modify.required 正好是 IntentEdit 里没标 ? 的两个字段
    expect([...modify.required].sort()).toEqual(
      [...fields.entries()].filter(([, field]) => !field.optional).map(([key]) => (key === 'part' ? 'resource' : key)).sort(),
    );
  });

  it('where 的枚举两边一致；with 都允许 string / null / object', () => {
    const fields = interfaceFields('IntentEdit');
    const where = modify.properties.where as { enum: string[] };
    expect([...literalsOf(fields.get('where')?.node)].sort()).toEqual([...where.enum].sort());

    const withValue = modify.properties.with as { oneOf: { type: string }[] };
    expect(new Set(withValue.oneOf.map((item) => item.type))).toEqual(new Set(['string', 'null', 'object']));
    expect([...categoriesOf(fields.get('with')?.node)].sort()).toEqual(['null', 'object', 'string']);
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
edits:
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
