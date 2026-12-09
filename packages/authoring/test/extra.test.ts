// 编译的边角：id 推导与冲突、about/data、https 摘要、transport 与来源的匹配。

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseIntent } from '../src/intent.ts';
import { compileIntent } from '../src/compile.ts';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, 'fixtures/valid/basic');

function compile(text: string, mode: 'check' | 'build' = 'check') {
  const loaded = parseIntent(text, 'pack.yaml');
  return { loaded, compiled: compileIntent(loaded.intent, { dir, mode, line: loaded.line, file: 'pack.yaml' }) };
}

const header = (parts: string): string =>
  `apiVersion: packhub.dev/author/v0\npack: { name: acme/x, version: "0.1.0" }\n` + parts;

describe('id 推导与冲突', () => {
  it('npm 包名去 scope 与 -mcp 后缀', () => {
    const { compiled } = compile(
      header(`parts:\n  - kind: mcp\n    from: npm:@scope/foo-mcp@1.0.0\n`),
    );
    expect(compiled.parts[0]!.id).toBe('foo');
    expect(compiled.parts[0]!.tokens).toEqual(['tool/foo@1']);
  });

  it('同名 id 自动加 -2，并给作者一条说明', () => {
    const { compiled } = compile(
      header(`parts:\n  - kind: doc\n    from: ./docs/rubric.md\n  - kind: doc\n    from: ./docs/rubric.md\n`),
    );
    expect(compiled.parts.map((p) => p.id)).toEqual(['rubric', 'rubric-2']);
    expect(compiled.notices.join('\n')).toContain('rubric-2');
  });
});

describe('about 与 data', () => {
  it('about 编译成 metadata.description，data 编译成 state', () => {
    const { compiled } = compile(
      header(`about: 这个包做什么\nparts:\n  - kind: doc\n    from: ./docs/rubric.md\ndata:\n  - id: memory\n    retain: keep\n`),
    );
    expect(compiled.issues.errors).toEqual([]);
    expect(compiled.manifest!.metadata.description).toBe('这个包做什么');
    expect(compiled.manifest!.state).toEqual([{ id: 'memory', retain: 'keep' }]);
  });
});

describe('远程与 transport', () => {
  it('https + integrity 在 build 模式可编译成 http', () => {
    const { compiled } = compile(
      header(`parts:\n  - kind: doc\n    from: https://example.com/x.md\n    integrity: sha256-AAAA\n`),
      'build',
    );
    expect(compiled.issues.errors).toEqual([]);
    const doc = compiled.manifest!.resources[0]!;
    expect(doc.type).toBe('knowledge');
    expect(doc.integrity).toBe('sha256-AAAA');
  });

  it('npm 来源配 transport: http 报错', () => {
    const { compiled } = compile(
      header(`parts:\n  - kind: mcp\n    from: npm:foo@1.0.0\n    transport: http\n`),
    );
    expect(compiled.issues.errors.some((i) => i.message.includes('stdio'))).toBe(true);
  });
});

describe('G2 回填：about 模板、data 校验、元数据上限', () => {
  it('about 内联文本里的 {{parts.*}} 会被替换', () => {
    const { loaded, compiled } = compile(
      header(`about: 资料在 {{parts.rubric.file}}\nparts:\n  - id: rubric\n    kind: doc\n    from: ./docs/rubric.md\n`),
    );
    expect([...loaded.issues.errors, ...compiled.issues.errors]).toEqual([]);
    expect(compiled.manifest!.metadata.description).toBe('资料在 ${layout.knowledgeDir}/rubric.md');
  });

  it('about 引用不存在的部件会报错', () => {
    const { loaded, compiled } = compile(
      header(`about: "{{parts.nope.dir}}"\nparts:\n  - kind: doc\n    from: ./docs/rubric.md\n`),
    );
    expect([...loaded.issues.errors, ...compiled.issues.errors].some((i) => i.field === 'about' && i.code === 'about')).toBe(true);
  });

  it('data 的未知键 / 绝对路径 / 非法 retain 都报错', () => {
    const { loaded, compiled } = compile(
      header(`parts:\n  - kind: doc\n    from: ./docs/rubric.md\ndata:\n  - id: mem\n    bogus: 1\n    path: /abs\n    retain: maybe\n`),
    );
    const fields = [...loaded.issues.errors, ...compiled.issues.errors].map((i) => i.field);
    expect(fields).toContain('bogus');
    expect(fields).toContain('data[0].path');
    expect(fields).toContain('data[0].retain');
  });

  it('env / commands 参数里的模板在意图层报错', () => {
    const { loaded } = compile(
      header(
        'parts:\n  - kind: mcp\n    from: npm:foo@1.0.0\n    env: { X: "{{parts.doc.dir}}" }\n  - kind: command\n    from: ./tools\n    commands:\n      - name: t\n        run: t.mjs\n        usage: t\n        args: ["{{parts.doc.dir}}"]\n',
      ),
    );
    const fields = loaded.issues.errors.map((i) => i.field);
    expect(fields).toContain('env');
    expect(fields).toContain('commands[0].args');
  });

  it('标题超长在意图层报错', () => {
    const { loaded, compiled } = compile(
      `apiVersion: packhub.dev/author/v0\npack:\n  name: acme/x\n  version: "0.1.0"\n  title: ${'长'.repeat(81)}\nparts:\n  - kind: doc\n    from: ./docs/rubric.md\n`,
    );
    expect([...loaded.issues.errors, ...compiled.issues.errors].some((i) => i.field === 'title')).toBe(true);
  });

  it('keywords 重复与 license 类型在意图层报错', () => {
    const { loaded, compiled } = compile(
      `apiVersion: packhub.dev/author/v0\npack:\n  name: acme/x\n  version: "0.1.0"\n  license: 42\n  keywords: [aa, aa]\nparts:\n  - kind: doc\n    from: ./docs/rubric.md\n`,
    );
    const fields = [...loaded.issues.errors, ...compiled.issues.errors].map((i) => i.field);
    expect(fields).toContain('keywords');
    expect(fields).toContain('license');
  });
});


