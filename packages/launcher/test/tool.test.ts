import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  expandHome,
  inspectTool,
  readToolManifest,
  renderToolStatus,
  writeConfigValues,
  type ToolDecl,
} from '../src/tool.ts';

const dirs: string[] = [];
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), 'pal-tool-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function decl(configFile: string, cli = ''): ToolDecl {
  return {
    id: 'md2wechat',
    label: 'md2wechat CLI',
    ...(cli ? { cli } : {}),
    configFile,
    fields: [
      { key: 'api.md2wechat_key', label: 'API Key', secret: true, neededFor: ['format'] },
      { key: 'wechat.appid', label: 'AppID', secret: false, neededFor: ['draft'] },
    ],
  };
}

describe('工具声明', () => {
  it('缺文件给空清单，不是错误', () => {
    const m = readToolManifest(join(temp(), 'nope.json'));
    expect(m.tools).toEqual([]);
  });

  it('坏 JSON 明确报错', () => {
    const dir = temp();
    const file = join(dir, 'tools.json');
    writeFileSync(file, '{bad', 'utf8');
    expect(() => readToolManifest(file)).toThrow(/合法 JSON/);
  });

  it('声明字段保留 secret / neededFor / hint', () => {
    const dir = temp();
    const file = join(dir, 'tools.json');
    writeFileSync(
      file,
      JSON.stringify({
        apiVersion: 'packhub.dev/tools/v0',
        tools: [
          {
            id: 'md2wechat',
            label: 'md2wechat',
            fields: [
              {
                key: 'api.md2wechat_key',
                label: 'Key',
                secret: true,
                neededFor: ['format'],
                hint: '去找作者',
              },
            ],
          },
        ],
      }),
      'utf8',
    );
    const m = readToolManifest(file);
    expect(m.tools[0]!.fields[0]).toEqual({
      key: 'api.md2wechat_key',
      label: 'Key',
      secret: true,
      neededFor: ['format'],
      hint: '去找作者',
    });
  });
});

describe('体检', () => {
  it('占位符算 placeholder，空值算 unset，真值算 set', () => {
    const dir = temp();
    const file = join(dir, 'config.yaml');
    writeFileSync(
      file,
      'api:\n  md2wechat_key: your_md2wechat_api_key\nwechat:\n  appid: wx_real_123\n',
      'utf8',
    );
    const s = inspectTool(decl(file));
    expect(s.fields.map((f) => f.state)).toEqual(['placeholder', 'set']);
  });

  it('秘密值永不出现在人读输出与 --json 结构里', () => {
    const dir = temp();
    const file = join(dir, 'config.yaml');
    const secret = 'sk-super-secret-value-123456';
    writeFileSync(file, `api:\n  md2wechat_key: ${secret}\nwechat:\n  appid: wx_real_123\n`, 'utf8');
    const s = inspectTool(decl(file));
    const text = renderToolStatus([s]);
    expect(text).not.toContain(secret);
    expect(JSON.stringify(s)).not.toContain(secret);
    expect(s.fields[0]!.value).toBeUndefined();
    // 非秘密字段仍可回显
    expect(s.fields[1]!.value).toBe('wx_real_123');
  });

  it('CLI 缺失时体检如实报 found=false 且带安装指引', () => {
    const dir = temp();
    const d = decl(join(dir, 'config.yaml'), 'definitely-not-a-real-binary-xyz');
    const s = inspectTool(d);
    expect(s.cli.found).toBe(false);
    expect(renderToolStatus([{ ...s, installHint: 'npm i -g xxx' }])).toContain('npm i -g xxx');
  });

  it('expandHome 展开 ~ 到用户目录', () => {
    expect(expandHome('~/.config/md2wechat/config.yaml')).toMatch(/[\\/](\.config)[\\/]md2wechat/);
  });
});

describe('配置写入', () => {
  it('只改声明的字段，保留其他键与注释无关的段落', () => {
    const dir = temp();
    const file = join(dir, 'config.yaml');
    writeFileSync(
      file,
      'api:\n  md2wechat_key: old\n  default_theme: elegant-gold\nwechat:\n  appid: old\n  secret: keepme\nimage:\n  compress: true\n',
      'utf8',
    );
    writeConfigValues(file, { 'api.md2wechat_key': 'new-key', 'wechat.appid': 'wx-new' });
    const doc = parseYaml(readFileSync(file, 'utf8')) as Record<string, any>;
    expect(doc.api.md2wechat_key).toBe('new-key');
    expect(doc.wechat.appid).toBe('wx-new');
    // 其他字段一个没动
    expect(doc.api.default_theme).toBe('elegant-gold');
    expect(doc.wechat.secret).toBe('keepme');
    expect(doc.image.compress).toBe(true);
  });

  it('文件不存在时也能写入（直写，不依赖 init 先跑）', () => {
    const dir = temp();
    const file = join(dir, 'nested', 'config.yaml');
    writeConfigValues(file, { 'api.md2wechat_key': 'abc' });
    const doc = parseYaml(readFileSync(file, 'utf8')) as Record<string, any>;
    expect(doc.api.md2wechat_key).toBe('abc');
  });

  it('坏 YAML 明确报错，不覆盖原文件', () => {
    const dir = temp();
    const file = join(dir, 'config.yaml');
    const original = 'api: [unclosed\n';
    writeFileSync(file, original, 'utf8');
    expect(() => writeConfigValues(file, { 'api.md2wechat_key': 'x' })).toThrow(/合法 YAML/);
    expect(readFileSync(file, 'utf8')).toBe(original);
  });
});
