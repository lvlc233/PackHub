// v0 读兼容的镜像：schema 是权威，kernel/src/types.ts 是读端那份。
// 这里只钉三处会悄悄漂移、又直接影响旧包读取的字段：
//   - modify ↔ ModifySpec（字段、required、where 枚举、with 的三种形态）
//   - shim ↔ ToolCommand / ResourceSpec 的 'auto' | 'route'
//   - verify[].type ↔ VerifyCheck 的 6 个值
// 这几项比 schema-mirror.test.ts 的通用比对更窄，但会把「旧包里合法的值被读端删掉」单独钉出来。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import packhubSchema from '../../../schema/packhub.v0.schema.json' with { type: 'json' };

const TYPES = fileURLToPath(new URL('../src/types.ts', import.meta.url));
const source = ts.createSourceFile(TYPES, readFileSync(TYPES, 'utf8'), ts.ScriptTarget.Latest, true);

interface TypeField {
  optional: boolean;
  node: ts.TypeNode | undefined;
}

/** types.ts 里某个接口的直接属性。 */
function interfaceFields(name: string): Map<string, TypeField> {
  for (const statement of source.statements) {
    if (!ts.isInterfaceDeclaration(statement) || statement.name.text !== name) continue;
    const fields = new Map<string, TypeField>();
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

/** 字面量联合里的字符串值。 */
function literalsOf(node: ts.TypeNode | undefined): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.TypeNode | undefined): void => {
    if (!n) return;
    if (ts.isUnionTypeNode(n)) { for (const item of n.types) visit(item); return; }
    if (ts.isLiteralTypeNode(n) && ts.isStringLiteral(n.literal)) out.add(n.literal.text);
  };
  visit(node);
  return out;
}

/** 类型节点的大类：string / null / object（与 schema 的 type 词对齐）。 */
function categoriesOf(node: ts.TypeNode | undefined): string[] {
  const out = new Set<string>();
  const visit = (n: ts.TypeNode | undefined): void => {
    if (!n) return;
    if (ts.isUnionTypeNode(n)) { for (const item of n.types) visit(item); return; }
    if (ts.isLiteralTypeNode(n)) { if (n.literal.kind === ts.SyntaxKind.NullKeyword) out.add('null'); return; }
    if (n.kind === ts.SyntaxKind.StringKeyword) { out.add('string'); return; }
    out.add('object');
  };
  visit(node);
  return [...out].sort();
}

/** `type X = | { type: 'a' } | { type: 'b' } …` 里每个成员的 type 字面量。 */
function unionTagLiterals(name: string): string[] {
  for (const statement of source.statements) {
    if (!ts.isTypeAliasDeclaration(statement) || statement.name.text !== name) continue;
    const union = statement.type;
    if (!ts.isUnionTypeNode(union)) throw new Error(`${name} 不是字面量联合`);
    const tags: string[] = [];
    for (const member of union.types) {
      if (!ts.isTypeLiteralNode(member)) throw new Error(`${name} 的成员不是对象类型：${member.getText(source)}`);
      for (const property of member.members) {
        if (!ts.isPropertySignature(property) || !property.name || !ts.isIdentifier(property.name)) continue;
        if (property.name.text !== 'type' || !property.type) continue;
        if (!ts.isLiteralTypeNode(property.type) || !ts.isStringLiteral(property.type.literal)) {
          throw new Error(`${name} 的 type 不是字符串字面量`);
        }
        tags.push(property.type.literal.text);
      }
    }
    return tags;
  }
  throw new Error(`types.ts 里找不到类型 ${name}`);
}

const schema = packhubSchema as unknown as {
  properties: { modify: { $ref: string }; verify: { items: { $ref: string } } };
  definitions: {
    resource: { properties: { shim: { enum: string[] } } };
    toolCommand: { properties: { shim: { enum: string[] } } };
    modify: {
      items: {
        required: string[];
        properties: Record<string, { enum?: string[]; oneOf?: { type?: string }[] }>;
      };
    };
    check: { properties: { type: { enum: string[] } } };
  };
};

describe('v0 读兼容：schema ↔ kernel types', () => {
  it('顶层 modify / verify 指向各自定义（读端按这两个 ref 找形状）', () => {
    expect(schema.properties.modify.$ref).toBe('#/definitions/modify');
    expect(schema.properties.verify.items.$ref).toBe('#/definitions/check');
  });

  it('modify 字段、required、where 枚举、with 形态与 ModifySpec 一致', () => {
    const fields = interfaceFields('ModifySpec');
    const modify = schema.definitions.modify.items;
    expect([...fields.keys()].sort()).toEqual(Object.keys(modify.properties).sort());
    expect([...modify.required].sort()).toEqual(
      [...fields.entries()].filter(([, field]) => !field.optional).map(([key]) => key).sort(),
    );
    expect([...literalsOf(fields.get('where')?.node)].sort()).toEqual([...modify.properties.where!.enum!].sort());

    const oneOf = modify.properties.with!.oneOf ?? [];
    expect(new Set(oneOf.map((item) => item.type)).size).toBe(3);
    expect([...new Set(oneOf.map((item) => item.type))].sort()).toEqual(categoriesOf(fields.get('with')?.node));
  });

  it("shim 只有 auto / route：资源级与命令级都和 schema 一致", () => {
    const expected = ['auto', 'route'];
    const resourceShim = literalsOf(interfaceFields('ResourceSpec').get('shim')?.node);
    expect([...resourceShim].sort()).toEqual(expected);
    expect([...schema.definitions.resource.properties.shim.enum].sort()).toEqual(expected);

    const commandShim = literalsOf(interfaceFields('ToolCommand').get('shim')?.node);
    expect([...commandShim].sort()).toEqual(expected);
    expect([...schema.definitions.toolCommand.properties.shim.enum].sort()).toEqual(expected);
  });

  it('verify 的 type 仍是 6 个值：VerifyCheck 联合与 schema 枚举逐个对齐', () => {
    const schemaTypes = schema.definitions.check.properties.type.enum;
    const readTypes = unionTagLiterals('VerifyCheck');
    expect(readTypes).toHaveLength(6);
    expect([...readTypes].sort()).toEqual([...schemaTypes].sort());
    expect([...readTypes].sort()).toEqual([
      'command',
      'config-key',
      'file-exists',
      'knowledge-integrity',
      'mcp-ready',
      'scenario',
    ]);
  });
});
