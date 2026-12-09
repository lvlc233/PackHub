// 意图文件的加载与结构校验：只回答「形状对不对」，来源存在性 / 接线在 compile.ts。
// 每条错误必须能指到作者的 pack.yaml 的某一行；行号从 YAML 节点拿，不靠字符串搜索。

import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { LineCounter, isMap, parseDocument, type Document } from 'yaml';
import { AUTHOR_API_VERSION, PART_KINDS } from './types.ts';
import type {
  Intent, IntentCheck, IntentCommand, IntentDataDir, IntentIntegration, IntentPart, IntentPack,
} from './types.ts';
import { IssueList } from './errors.ts';

const TOP_KEYS = new Set(['apiVersion', 'pack', 'about', 'integration', 'parts', 'data', 'checks']);
const PACK_KEYS = new Set([
  'name', 'version', 'title', 'description', 'license', 'visibility', 'keywords', 'authors', 'homepage',
]);
const PART_KEYS = new Set([
  'id', 'kind', 'from', 'role', 'integrity', 'provides', 'needs', 'optional', 'entry', 'bridge', 'note',
  'args', 'env', 'token', 'transport', 'commands',
]);
const COMMAND_KEYS = new Set(['name', 'run', 'usage', 'args', 'env']);
const INTEGRATION_KEYS = new Set(['exclude', 'tune', 'patch']);
const EXCLUDE_KEYS = new Set(['part', 'reason']);
const TUNE_KEYS = new Set(['part', 'config', 'note']);
const PATCH_KEYS = new Set(['part', 'file', 'at', 'nth', 'where', 'with', 'note']);
const VISIBILITY = new Set(['public', 'unlisted', 'internal', 'private']);
const TOKEN_PATTERN = /^(tool|skill|content|config)\/[a-z][a-z0-9-]*@[1-9][0-9]*$/;
const ID_PATTERN = /^[a-z][a-z0-9-]*$/;
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;

export interface LoadedIntent {
  intent: Intent;
  issues: IssueList;
  /** 按语法路径取行号，例如 line('parts.0.from') */
  line: (path: string) => number;
  raw: string;
}

export function loadIntentFile(file: string): LoadedIntent {
  // 缺文件是「前置条件错」，必须是 issue 而不是 ENOENT 异常：否则 explain/plan/verify
  // 会落成运行失败（1）且 --json 拿不到任何输出（契约：清单类错 = 2，人读/JSON 同形）。
  if (!existsSync(file)) {
    const issues = new IssueList();
    issues.error({
      code: 'manifest-missing',
      file: basename(file),
      line: 1,
      field: '',
      message: `没有 pack.yaml：${resolve(file)}（先跑 packhub new）`,
    });
    return { intent: emptyIntent(), issues, line: () => 1, raw: '' };
  }
  return parseIntent(readFileSync(file, 'utf8'), basename(file));
}

export function parseIntent(text: string, file = 'pack.yaml'): LoadedIntent {
  const issues = new IssueList();
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc });
  if (doc.errors.length > 0) {
    for (const err of doc.errors) {
      issues.error({
        code: 'yaml-syntax',
        file,
        line: err.linePos?.[0]?.line ?? 1,
        field: '',
        message: `YAML 读不了：${err.message}`,
      });
    }
    return { intent: emptyIntent(), issues, line: () => 1, raw: text };
  }
  return validate(doc, file, text, lc);
}

function validate(doc: Document.Parsed, file: string, raw: string, lc: LineCounter): LoadedIntent {
  const issues = new IssueList();
  const lineAt = (offset: number): number => lc.linePos(offset).line;
  const lineOf = (path: string): number => {
    const node = doc.getIn(path.split('.').flatMap(splitPath), true) as { range?: [number, number, number] } | undefined;
    return node?.range ? lineAt(node.range[0]) : 1;
  };
  const data = doc.toJS() as Record<string, unknown> | null;
  if (!isObject(data)) {
    issues.error({ code: 'shape', file, line: 1, field: '', message: '清单要是一个对象（key: value 的块）' });
    return { intent: emptyIntent(), issues, line: lineOf, raw };
  }

  unknownKeys(doc, [], TOP_KEYS, file, issues, lineAt);
  const apiVersion = data.apiVersion;
  if (apiVersion !== AUTHOR_API_VERSION) {
    issues.error({
      code: 'shape',
      file,
      line: lineOf('apiVersion'),
      field: 'apiVersion',
      message: `apiVersion 要写 ${AUTHOR_API_VERSION}（现在是 ${String(apiVersion)}）`,
    });
  }

  const pack = isObject(data.pack) ? (data.pack as Record<string, unknown>) : undefined;
  if (!pack) {
    issues.error({ code: 'shape', file, line: 1, field: 'pack', message: '缺 pack 块：至少写 pack.name 与 pack.version' });
  } else {
    unknownKeys(doc, ['pack'], PACK_KEYS, file, issues, lineAt);
    if (typeof pack.name !== 'string' || !NAME_PATTERN.test(pack.name)) {
      issues.error({
        code: 'shape', file, line: lineOf('pack.name'), field: 'name',
        message: '包名要写成 owner/name，例如 acme/review-kit',
      });
    }
    if (typeof pack.version !== 'string') {
      issues.error({
        code: 'shape', file, line: lineOf('pack.version'), field: 'version',
        message: `版本要写成字符串：1.0 会被 YAML 读成数字，改成 "1.0"（现在是 ${JSON.stringify(pack.version)}）`,
        fix: '给版本加引号，例如 version: "1.0"',
      });
    } else if (!VERSION_PATTERN.test(pack.version)) {
      issues.error({
        code: 'shape', file, line: lineOf('pack.version'), field: 'version',
        message: `版本要写成 x.y.z（现在是 ${pack.version}）`,
      });
    }
    if (pack.visibility !== undefined && !VISIBILITY.has(String(pack.visibility))) {
      issues.error({
        code: 'shape', file, line: lineOf('pack.visibility'), field: 'visibility',
        message: 'visibility 只能是 public / unlisted / internal / private',
      });
    }
    if (pack.title !== undefined && (typeof pack.title !== 'string' || [...pack.title].length > 80)) {
      issues.error({
        code: 'shape', file, line: lineOf('pack.title'), field: 'title',
        message:
          typeof pack.title === 'string'
            ? `标题最多 80 字（现在 ${[...pack.title].length} 字）`
            : '标题要写文本',
      });
    }
    if (pack.description !== undefined && (typeof pack.description !== 'string' || [...pack.description].length > 600)) {
      issues.error({
        code: 'shape', file, line: lineOf('pack.description'), field: 'description',
        message:
          typeof pack.description === 'string'
            ? `描述最多 600 字（现在 ${[...pack.description].length} 字）`
            : '描述要写文本',
      });
    }
    if (pack.license !== undefined && typeof pack.license !== 'string') {
      issues.error({
        code: 'shape', file, line: lineOf('pack.license'), field: 'license',
        message: 'license 要写文本（SPDX 标识，例如 MIT）',
      });
    }
    if (pack.authors !== undefined) {
      const okAuthors =
        Array.isArray(pack.authors) &&
        pack.authors.every((author) => isObject(author) && typeof author.name === 'string');
      if (!okAuthors) {
        issues.error({
          code: 'shape', file, line: lineOf('pack.authors'), field: 'authors',
          message: 'authors 要写 [{ name, url? }]，name 必填',
        });
      }
    }
    if (pack.keywords !== undefined) {
      const keywords = pack.keywords;
      const okKeywords =
        isStringArray(keywords) &&
        keywords.length <= 12 &&
        keywords.every((k) => /^[a-z0-9][a-z0-9-]{0,23}$/.test(k)) &&
        new Set(keywords).size === keywords.length;
      if (!okKeywords) {
        issues.error({
          code: 'shape', file, line: lineOf('pack.keywords'), field: 'keywords',
          message: 'keywords 要写 12 个以内、不重复的小写词（a-z0-9-）',
        });
      }
    }
    if (pack.homepage !== undefined && (typeof pack.homepage !== 'string' || !/^https?:\/\//.test(pack.homepage))) {
      issues.error({ code: 'shape', file, line: lineOf('pack.homepage'), field: 'homepage', message: 'homepage 要写 http(s) 地址' });
    }
  }

  if (data.about !== undefined && typeof data.about !== 'string') {
    const hint = isObject(data.about) ? '：以 {{ 开头的文本要加引号（YAML 会把开头的 { 当作对象）' : '';
    issues.error({ code: 'shape', file, line: lineOf('about'), field: 'about', message: `about 要写一句话，说明这个包整合了什么${hint}` });
  }

  const parts = Array.isArray(data.parts) ? data.parts : undefined;
  if (!parts || parts.length === 0) {
    issues.error({ code: 'shape', file, line: lineOf('parts'), field: 'parts', message: '至少写一个部件（parts）' });
  } else {
    const seenIds = new Set<string>();
    parts.forEach((rawPart, index) => {
      validatePart(doc, rawPart, index, file, issues, lineOf, lineAt, seenIds);
    });
    reportEntryCount(parts, file, issues, lineOf);
  }

  if (data.integration !== undefined) {
    validateIntegration(doc, data.integration, file, issues, lineOf, lineAt);
  }

  const checks = data.checks;
  if (checks !== undefined) {
    if (!Array.isArray(checks)) {
      issues.error({ code: 'shape', file, line: lineOf('checks'), field: 'checks', message: 'checks 要是数组' });
    } else {
      checks.forEach((raw, i) => {
        const check = isObject(raw) ? raw : undefined;
        if (!check) {
          issues.error({ code: 'shape', file, line: lineOf(`checks.${i}`), field: `checks[${i}]`, message: '一条检查要是对象：{ run: [...] }' });
          return;
        }
        unknownKeys(doc, ['checks', String(i)], new Set(['run']), file, issues, lineAt);
        if (!isStringArray(check.run) || check.run.length === 0) {
          issues.error({
            code: 'shape', file, line: lineOf(`checks.${i}.run`), field: `checks[${i}].run`,
            message: '检查要写 run：一个命令数组，例如 ["node", "{{parts.doc.dir}}/check.mjs"]',
          });
        }
      });
    }
  }

  if (data.data !== undefined) {
    if (!Array.isArray(data.data)) {
      issues.error({ code: 'shape', file, line: lineOf('data'), field: 'data', message: 'data 要是数组' });
    } else {
      const seen = new Set<string>();
      data.data.forEach((raw, i) => {
        const dir = isObject(raw) ? raw : undefined;
        if (!dir) {
          issues.error({ code: 'shape', file, line: lineOf(`data.${i}`), field: `data[${i}]`, message: '一条 data 要是对象：{ id, path?, retain? }' });
          return;
        }
        for (const key of Object.keys(dir)) {
          if (!['id', 'path', 'retain', 'description'].includes(key)) {
            issues.error({ code: 'shape', file, line: lineOf(`data.${i}.${key}`), field: key, message: `不认识的字段：${key}` });
          }
        }
        if (typeof dir.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(dir.id)) {
          issues.error({ code: 'shape', file, line: lineOf(`data.${i}.id`), field: `data[${i}].id`, message: 'data 的 id 只能用小写字母、数字、-' });
        } else if (seen.has(dir.id)) {
          issues.error({ code: 'shape', file, line: lineOf(`data.${i}.id`), field: `data[${i}].id`, message: `data id 重复：${dir.id}` });
        } else {
          seen.add(dir.id);
        }
        if (dir.path !== undefined) {
          if (typeof dir.path !== 'string') {
            issues.error({ code: 'shape', file, line: lineOf(`data.${i}.path`), field: `data[${i}].path`, message: 'data 的 path 要写文本' });
          } else {
            const path = dir.path;
            if (path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.split(/[\\/]/).includes('..')) {
              issues.error({ code: 'shape', file, line: lineOf(`data.${i}.path`), field: `data[${i}].path`, message: 'data 的 path 要是相对安装根的路径（不能绝对、不能 ..）' });
            }
          }
        }
        if (dir.description !== undefined && typeof dir.description !== 'string') {
          issues.error({ code: 'shape', file, line: lineOf(`data.${i}.description`), field: `data[${i}].description`, message: 'data 的 description 要写文本' });
        }
        if (dir.retain !== undefined && dir.retain !== 'keep' && dir.retain !== 'remove') {
          issues.error({ code: 'shape', file, line: lineOf(`data.${i}.retain`), field: `data[${i}].retain`, message: 'retain 只能是 keep 或 remove' });
        }
      });
    }
  }
  return { intent: toIntent(data), issues, line: lineOf, raw };
}

function validatePart(
  doc: Document.Parsed,
  rawPart: unknown,
  index: number,
  file: string,
  issues: IssueList,
  lineOf: (path: string) => number,
  lineAt: (offset: number) => number,
  seenIds: Set<string>,
): void {
  const path = `parts.${index}`;
  const part = isObject(rawPart) ? rawPart : undefined;
  if (!part) {
    issues.error({ code: 'shape', file, line: lineOf(path), field: `parts[${index}]`, message: '部件要是一个对象' });
    return;
  }
  unknownKeys(doc, ['parts', String(index)], PART_KEYS, file, issues, lineAt);

  const kind = part.kind;
  if (typeof kind !== 'string' || !(PART_KINDS as readonly string[]).includes(kind)) {
    issues.error({
      code: 'shape', file, line: lineOf(`${path}.kind`), field: 'kind',
      message: `不认识的部件种类：${String(kind)}（可选 ${PART_KINDS.join(' / ')}）`,
    });
    return;
  }

  if (part.id !== undefined) {
    if (typeof part.id !== 'string' || !ID_PATTERN.test(part.id)) {
      issues.error({
        code: 'shape', file, line: lineOf(`${path}.id`), field: 'id',
        message: `部件 id 只能用小写字母、数字、-（现在是 ${String(part.id)}）`,
      });
    } else if (seenIds.has(part.id)) {
      issues.error({
        code: 'shape', file, line: lineOf(`${path}.id`), field: 'id',
        message: `部件 id 重复：${part.id}`,
      });
    } else {
      seenIds.add(part.id);
    }
  }

  if (typeof part.from !== 'string' || part.from.trim() === '') {
    issues.error({
      code: 'shape', file, line: lineOf(`${path}.from`), field: 'from',
      message: '部件要写 from：./相对路径、npm:包@版本、https:// 或 github:地址',
    });
  } else {
    const from = part.from.trim();
    if (from.includes('{{')) {
      issues.error({
        code: 'shape', file, line: lineOf(`${path}.from`), field: 'from',
        message: '模板变量只能出现在 checks.run 与 about，不能写在 from',
      });
    } else if (!/^(\.\/|npm:|https:\/\/|github:)/.test(from)) {
      issues.error({
        code: 'shape', file, line: lineOf(`${path}.from`), field: 'from',
        message: '来源要写成 ./相对路径、npm:包@版本、https:// 或 github:地址',
      });
    }
  }

  if (part.role !== undefined) {
    if (kind !== 'doc') {
      issues.warn({
        code: 'shape', file, line: lineOf(`${path}.role`), field: 'role',
        message: 'role 只对资料（doc）有意义，其它部件忽略',
      });
    } else if (part.role !== 'knowledge' && part.role !== 'prompt') {
      issues.error({
        code: 'shape', file, line: lineOf(`${path}.role`), field: 'role',
        message: '资料的 role 只能是 knowledge 或 prompt',
      });
    }
  }

  for (const key of ['transport', 'args', 'env', 'token', 'commands'] as const) {
    if (part[key] === undefined) continue;
    if (kind !== 'mcp' && key !== 'commands') {
      issues.error({
        code: 'shape', file, line: lineOf(`${path}.${key}`), field: key,
        message: `${key} 只对 mcp 有意义，${kind} 不能用它`,
      });
    }
    if (key === 'transport' && part.transport !== 'stdio' && part.transport !== 'http') {
      issues.error({ code: 'shape', file, line: lineOf(`${path}.transport`), field: 'transport', message: 'transport 只能是 stdio 或 http' });
    }
    if (key === 'token' && (typeof part.token !== 'string' || !ENV_NAME_PATTERN.test(part.token))) {
      issues.error({ code: 'shape', file, line: lineOf(`${path}.token`), field: 'token', message: 'token 要写环境变量名，例如 GITHUB_TOKEN' });
    }
  }

  if (part.provides !== undefined) {
    if (!isStringArray(part.provides)) {
      issues.error({ code: 'shape', file, line: lineOf(`${path}.provides`), field: 'provides', message: 'provides 要是能力数组' });
    } else {
      for (const token of part.provides) {
        if (!TOKEN_PATTERN.test(token)) {
          issues.error({
            code: 'shape', file, line: lineOf(`${path}.provides`), field: 'provides',
            message: `能力要写成 <form>/<name>@1，例如 tool/lint@1（现在是 ${token}）`,
          });
        }
      }
    }
  }
  if (part.args !== undefined && isStringArray(part.args) && part.args.some((a) => a.includes('{{'))) {
    issues.error({
      code: 'shape', file, line: lineOf(`${path}.args`), field: 'args',
      message: '模板变量只能出现在 checks.run 与 about，不能写在 args',
    });
  }
  if (part.env && Object.values(part.env).some((value) => String(value).includes('{{'))) {
    issues.error({
      code: 'shape', file, line: lineOf(`${path}.env`), field: 'env',
      message: '模板变量只能出现在 checks.run 与 about，不能写在 env',
    });
  }
  const templateCommands = (part.commands ?? []) as IntentCommand[];
  for (const [ci, cmd] of templateCommands.entries()) {
    const hasTemplate =
      (cmd.args ?? []).some((value) => value.includes('{{')) ||
      Object.values(cmd.env ?? {}).some((value) => String(value).includes('{{'));
    if (hasTemplate) {
      issues.error({
        code: 'shape', file, line: lineOf(`${path}.commands.${ci}`), field: `commands[${ci}].args`,
        message: '模板变量只能出现在 checks.run 与 about，不能写在命令参数 / 环境变量里',
      });
    }
  }
  if (part.needs !== undefined && !isStringArray(part.needs)) {
    issues.error({ code: 'shape', file, line: lineOf(`${path}.needs`), field: 'needs', message: 'needs 要是部件 id 数组' });
  }

  if (part.entry !== undefined) {
    if (typeof part.entry !== 'boolean') {
      issues.error({
        code: 'shape', file, line: lineOf(`${path}.entry`), field: 'entry',
        message: 'entry 只能写 true；不写就是不选它当入口指南',
      });
    } else if (part.entry && kind !== 'doc') {
      issues.error({
        code: 'shape', file, line: lineOf(`${path}.entry`), field: 'entry',
        message: `entry 只对资料（doc）部件有效：${kind} 不能当入口指南`,
        fix: '把入口指南换成一份 doc 部件，或删掉 entry',
      });
    }
  }

  if (part.note !== undefined) {
    if (typeof part.note !== 'string') {
      issues.error({ code: 'shape', file, line: lineOf(`${path}.note`), field: 'note', message: 'note 要写一句话，说明这个部件在这里做什么' });
    } else if ([...part.note].length > 300) {
      issues.error({ code: 'shape', file, line: lineOf(`${path}.note`), field: 'note', message: `note 最多 300 字（现在 ${[...part.note].length} 字）` });
    }
  }

  if (part.bridge !== undefined) {
    if (!isStringArray(part.bridge)) {
      issues.error({ code: 'shape', file, line: lineOf(`${path}.bridge`), field: 'bridge', message: 'bridge 要是部件 id 数组' });
    } else {
      if (part.bridge.length < 2) {
        issues.error({
          code: 'shape', file, line: lineOf(`${path}.bridge`), field: 'bridge',
          message: 'bridge 至少写两个部件 id：这个部件把哪两端接起来',
        });
      }
      const seen = new Set<string>();
      for (const id of part.bridge) {
        if (!ID_PATTERN.test(id)) {
          issues.error({
            code: 'shape', file, line: lineOf(`${path}.bridge`), field: 'bridge',
            message: `bridge 里要写部件 id（小写字母、数字、-）：${id}`,
          });
        } else if (seen.has(id)) {
          issues.error({
            code: 'shape', file, line: lineOf(`${path}.bridge`), field: 'bridge',
            message: `bridge 里的部件 id 重复：${id}`,
          });
        }
        seen.add(id);
      }
    }
  }

  if (kind === 'command') {
    const commands = part.commands;
    if (!Array.isArray(commands) || commands.length === 0) {
      issues.error({
        code: 'shape', file, line: lineOf(`${path}.commands`), field: 'commands',
        message: '命令部件要写 commands：每条至少 name、run、usage',
      });
    } else {
      commands.forEach((rawCmd, ci) => {
        const cmd = isObject(rawCmd) ? rawCmd : undefined;
        const cmdPath = `${path}.commands.${ci}`;
        if (!cmd) {
          issues.error({ code: 'shape', file, line: lineOf(cmdPath), field: `commands[${ci}]`, message: '一条命令要是对象' });
          return;
        }
        unknownKeys(doc, ['parts', String(index), 'commands', String(ci)], COMMAND_KEYS, file, issues, lineAt);
        for (const key of ['name', 'run', 'usage'] as const) {
          if (typeof cmd[key] !== 'string' || String(cmd[key]).trim() === '') {
            issues.error({
              code: 'shape', file, line: lineOf(cmdPath), field: `commands[${ci}].${key}`,
              message: `命令缺 ${key}：每条命令要写 name、run（from 目录内的执行体）、usage`,
            });
          }
        }
      });
    }
  } else if (part.commands !== undefined) {
    issues.error({ code: 'shape', file, line: lineOf(`${path}.commands`), field: 'commands', message: 'commands 只对命令部件有意义' });
  }


}

/** 入口指南全包最多一个：多写就说不清从哪开始。 */
function reportEntryCount(
  parts: unknown[],
  file: string,
  issues: IssueList,
  lineOf: (path: string) => number,
): void {
  const entries = parts
    .map((raw, index) => ({ index, part: isObject(raw) ? raw : undefined }))
    .filter((item) => item.part?.entry === true && item.part.kind === 'doc');
  if (entries.length <= 1) return;
  const second = entries[1]!;
  issues.error({
    code: 'shape', file, line: lineOf(`parts.${second.index}.entry`), field: 'entry',
    message: `入口指南只能有一个：第 ${entries.map((item) => item.index + 1).join('、')} 个部件都写了 entry: true`,
    fix: '只留一个最该先读的 doc，其余删掉 entry',
  });
}

/** 整合层：exclude（选择）/ tune（调参）/ patch（补丁）。桥接写在部件上，不在这里。 */
function validateIntegration(
  doc: Document.Parsed,
  raw: unknown,
  file: string,
  issues: IssueList,
  lineOf: (path: string) => number,
  lineAt: (offset: number) => number,
): void {
  if (!isObject(raw)) {
    issues.error({
      code: 'shape', file, line: lineOf('integration'), field: 'integration',
      message: '整合要写成对象：exclude（不装哪些）/ tune（调参）/ patch（改正文）',
    });
    return;
  }
  unknownKeys(doc, ['integration'], INTEGRATION_KEYS, file, issues, lineAt);

  if (raw.exclude !== undefined) {
    if (!Array.isArray(raw.exclude)) {
      issues.error({ code: 'shape', file, line: lineOf('integration.exclude'), field: 'integration.exclude', message: 'integration.exclude 要是数组' });
    } else {
      const seen = new Set<string>();
      raw.exclude.forEach((item, i) => {
        const path = `integration.exclude.${i}`;
        const field = `integration.exclude[${i}]`;
        if (!isObject(item)) {
          issues.error({ code: 'shape', file, line: lineOf(path), field, message: '一条排除要是对象：{ part, reason? }' });
          return;
        }
        unknownKeys(doc, ['integration', 'exclude', String(i)], EXCLUDE_KEYS, file, issues, lineAt);
        const part = item.part;
        if (typeof part !== 'string' || !ID_PATTERN.test(part)) {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.part`), field: `${field}.part`, message: 'exclude 要写 part：不装哪个部件' });
        } else if (seen.has(part)) {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.part`), field: `${field}.part`, message: `同一个部件不能排除两次：${part}` });
        } else {
          seen.add(part);
        }
        if (item.reason !== undefined && typeof item.reason !== 'string') {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.reason`), field: `${field}.reason`, message: 'reason 要写一句话：为什么不要这个部件' });
        }
      });
    }
  }

  if (raw.tune !== undefined) {
    if (!Array.isArray(raw.tune)) {
      issues.error({ code: 'shape', file, line: lineOf('integration.tune'), field: 'integration.tune', message: 'integration.tune 要是数组' });
    } else {
      const seen = new Set<string>();
      raw.tune.forEach((item, i) => {
        const path = `integration.tune.${i}`;
        const field = `integration.tune[${i}]`;
        if (!isObject(item)) {
          issues.error({ code: 'shape', file, line: lineOf(path), field, message: '一条调参要是对象：{ part, config, note? }' });
          return;
        }
        unknownKeys(doc, ['integration', 'tune', String(i)], TUNE_KEYS, file, issues, lineAt);
        const part = item.part;
        if (typeof part !== 'string' || !ID_PATTERN.test(part)) {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.part`), field: `${field}.part`, message: 'tune 要写 part：给哪个部件调参' });
        } else if (seen.has(part)) {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.part`), field: `${field}.part`, message: `同一个部件只写一条调参：${part}` });
        } else {
          seen.add(part);
        }
        if (!isObject(item.config)) {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.config`), field: `${field}.config`, message: 'config 要写成对象：{ 参数: 值 }' });
        }
        if (item.note !== undefined && typeof item.note !== 'string') {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.note`), field: `${field}.note`, message: 'note 要写一句话：为什么这么调' });
        }
      });
    }
  }

  if (raw.patch !== undefined) {
    if (!Array.isArray(raw.patch)) {
      issues.error({ code: 'shape', file, line: lineOf('integration.patch'), field: 'integration.patch', message: 'integration.patch 要是数组' });
    } else {
      raw.patch.forEach((item, i) => {
        const path = `integration.patch.${i}`;
        const field = `integration.patch[${i}]`;
        if (!isObject(item)) {
          issues.error({ code: 'shape', file, line: lineOf(path), field, message: '一条补丁要是对象：{ part, at?, with }' });
          return;
        }
        unknownKeys(doc, ['integration', 'patch', String(i)], PATCH_KEYS, file, issues, lineAt);
        if (typeof item.part !== 'string' || !ID_PATTERN.test(item.part)) {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.part`), field: `${field}.part`, message: 'patch 要写 part：被修改的部件 id' });
        }
        const value = item.with;
        if (!(typeof value === 'string' || value === null)) {
          issues.error({
            code: 'shape', file, line: lineOf(`${path}.with`), field: `${field}.with`,
            message: 'with 只能写文本或 null（删掉）；要改资源参数请写 integration.tune',
            fix: '把 { 参数: 值 } 搬到 integration.tune，patch 只负责改正文',
          });
        }
        if (item.where !== undefined && !['replace', 'before', 'after'].includes(String(item.where))) {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.where`), field: `${field}.where`, message: 'where 只能是 replace / before / after' });
        }
        if (item.nth !== undefined && (!Number.isInteger(item.nth) || (item.nth as number) < 1)) {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.nth`), field: `${field}.nth`, message: 'nth 是从 1 起的整数' });
        }
        if (item.file !== undefined && typeof item.file !== 'string') {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.file`), field: `${field}.file`, message: 'file 要写资源内的相对路径' });
        }
        if (item.at !== undefined && typeof item.at !== 'string') {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.at`), field: `${field}.at`, message: 'at 要写锚点（# 开头是整节，否则整行匹配）' });
        }
        if (item.note !== undefined && typeof item.note !== 'string') {
          issues.error({ code: 'shape', file, line: lineOf(`${path}.note`), field: `${field}.note`, message: 'note 要写一句话：这条补丁改了什么' });
        }
      });
    }
  }
}

/** 未知键：报 key 名 + 行号。这是 e2e 审计里最常被抱怨的一类错误。 */
function unknownKeys(
  doc: Document.Parsed,
  prefix: string[],
  allowed: Set<string>,
  file: string,
  issues: IssueList,
  lineAt: (offset: number) => number,
): void {
  const node = prefix.length === 0 ? doc.contents : doc.getIn(prefix, true);
  if (!isMap(node)) return;
  for (const pair of node.items) {
    const key = pair.key as { value?: unknown; range?: [number, number, number] } | undefined;
    const name = String(key?.value);
    if (allowed.has(name)) continue;
    issues.error({
      code: 'shape',
      file,
      line: key?.range ? lineAt(key.range[0]) : 1,
      field: name,
      message: `不认识的字段：${name}`,
      fix: `删掉它，或从可用字段里选：${[...allowed].join(' / ')}`,
    });
  }
}

function splitPath(segment: string): (string | number)[] {
  const out: (string | number)[] = [];
  for (const match of segment.matchAll(/([^.\[\]]+)|\[(\d+)\]/g)) {
    if (match[2] !== undefined) out.push(Number(match[2]));
    else out.push(match[1]!);
  }
  return out;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

function emptyIntent(): Intent {
  return { apiVersion: AUTHOR_API_VERSION, pack: { name: '', version: '0.0.0' }, parts: [] };
}

function toIntent(data: Record<string, unknown>): Intent {
  const pack = data.pack as IntentPack;
  return {
    apiVersion: AUTHOR_API_VERSION,
    pack: {
      name: pack.name,
      version: pack.version,
      ...(pack.title !== undefined ? { title: pack.title } : {}),
      ...(pack.description !== undefined ? { description: pack.description } : {}),
      ...(pack.license !== undefined ? { license: pack.license } : {}),
      ...(pack.visibility !== undefined ? { visibility: pack.visibility } : {}),
      ...(pack.keywords !== undefined ? { keywords: pack.keywords } : {}),
      ...(pack.authors !== undefined ? { authors: pack.authors } : {}),
      ...(pack.homepage !== undefined ? { homepage: pack.homepage } : {}),
    },
    ...(typeof data.about === 'string' ? { about: data.about } : {}),
    ...(isObject(data.integration) ? { integration: toIntegration(data.integration) } : {}),
    parts: (data.parts as IntentPart[] | undefined) ?? [],
    ...(Array.isArray(data.data) ? { data: data.data as IntentDataDir[] } : {}),
    ...(Array.isArray(data.checks) ? { checks: data.checks as IntentCheck[] } : {}),
  };
}

/** 只挑校验过的键，作者写的原样交给 compile；空整合层不留下 `integration: {}`。 */
function toIntegration(raw: Record<string, unknown>): IntentIntegration {
  const integration: IntentIntegration = {
    ...(Array.isArray(raw.exclude) ? { exclude: raw.exclude as IntentIntegration['exclude'] } : {}),
    ...(Array.isArray(raw.tune) ? { tune: raw.tune as IntentIntegration['tune'] } : {}),
    ...(Array.isArray(raw.patch) ? { patch: raw.patch as IntentIntegration['patch'] } : {}),
  };
  return integration;
}

export { AUTHOR_API_VERSION };










