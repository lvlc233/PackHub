// pal tool：工具依赖体检与个人配置录入。值只写工具原生路径，不进包、不进日志、不回显。
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { emitKeypressEvents } from 'node:readline';
import { defineCommand } from 'citty';
import { loadState } from '@packhub/runtime';
import { PalError } from '../errors.ts';
import {
  findToolFile,
  inspectTool,
  readToolManifest,
  renderToolStatus,
  writeConfigValues,
  type ToolDecl,
  type ToolManifest,
  type ToolStatus,
} from '../tool.ts';

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() || fallback : fallback;
}

interface ToolContext {
  root: string;
  manifest: ToolManifest;
  label?: string;
}

/** 与 book 同口径：在 --project 的安装根里找唯一一份工具声明。 */
function locate(project: unknown): ToolContext {
  const root = resolve(text(project, '.'));
  const state = loadState(root);
  const found: { file: string; label: string }[] = [];
  for (const [key, record] of Object.entries(state.packs)) {
    const file = findToolFile(root, record.written, record.home);
    if (!file || !existsSync(file) || found.some((item) => item.file === file)) continue;
    found.push({ file, label: record.pack ? `${record.pack}@${record.version}` : key });
  }
  if (found.length === 0) {
    throw new PalError('not-found', `这个目录里没有工具依赖声明：${root}`, {
      hint: '先安装一个带 tools.json 的包，再用 --project 指向那次安装的根目录。',
    });
  }
  if (found.length > 1) {
    throw new PalError('invalid-input', `找到 ${found.length} 份工具声明，无法确定用哪一份`, {
      hint: '用 --project 指向其中一次安装的根目录；MVP 不支持多个包各带声明时自动选择。',
      details: { files: found.map((item) => item.file) },
    });
  }
  return { root, manifest: readToolManifest(found[0]!.file), label: found[0]!.label };
}

function statuses(ctx: ToolContext): ToolStatus[] {
  return ctx.manifest.tools.map(inspectTool);
}

function render(ctx: ToolContext, list: ToolStatus[], json: boolean): void {
  if (json) {
    console.log(JSON.stringify({ project: ctx.label ?? ctx.root, tools: list }, null, 2));
    return;
  }
  if (ctx.label) console.log(`包：${ctx.label}`);
  console.log(renderToolStatus(list));
}

/**
 * 隐藏输入一行：readline 的 keypress + stdout 改写，只在同一个字符范围回退，
 * 不回显内容。非 TTY 直接拒绝——CI 里没有终端，也不该把 key 从参数传进来。
 */
async function promptSecret(label: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new PalError(
      'invalid-input',
      `${label} 需要交互输入，但当前不是终端`,
      {
        hint: '请在真实终端里跑 pal tool setup；不要用 --key 传值（会进 shell history 与进程列表）。',
      },
    );
  }
  const chars: string[] = [];
  const stdin = process.stdin as NodeJS.ReadStream & { setRawMode?: (on: boolean) => void };
  emitKeypressEvents(stdin);
  stdin.setRawMode?.(true);
  process.stdout.write(`${label}（输入不回显）：`);
  try {
    await new Promise<void>((done, fail) => {
      let onKeypress: (_str: string, key: { name?: string; ctrl?: boolean; sequence?: string }) => void;
      const finish = (fn: () => void) => {
        stdin.off('keypress', onKeypress);
        stdin.off('end', onEnd);
        fn();
      };
      const onEnd = () => finish(() => { process.stdout.write('\n'); done(); });
      onKeypress = (_str, key) => {
        if (key.ctrl && key.name === 'c') {
          finish(() => { process.stdout.write('\n'); fail(new PalError('invalid-input', '已取消录入')); });
          return;
        }
        if (key.name === 'return' || key.name === 'enter') {
          finish(() => { process.stdout.write('\n'); done(); });
          return;
        }
        if (key.name === 'backspace' || key.name === 'delete') {
          if (chars.length) { chars.pop(); process.stdout.write('\b \b'); }
          return;
        }
        if (key.sequence && !key.ctrl && key.name !== 'escape' && /^[\x20-\x7e]$/.test(key.sequence)) {
          chars.push(key.sequence);
          process.stdout.write('*');
        }
      };
      stdin.on('keypress', onKeypress);
      stdin.once('end', onEnd);
    });
    return chars.join('');
  } finally {
    stdin.setRawMode?.(false);
  }
}

function findDecl(ctx: ToolContext, id: string): ToolDecl {
  const decl = ctx.manifest.tools.find((t) => t.id === id);
  if (!decl) {
    throw new PalError('not-found', `这个包没有声明工具：${id}`, {
      hint: `声明里有：${ctx.manifest.tools.map((t) => t.id).join(' / ') || '（空）'}。`,
    });
  }
  return decl;
}

export const tool = defineCommand({
  meta: {
    name: 'tool',
    description:
      '工具依赖体检与个人配置录入：pal tool check 看缺什么；pal tool setup <id> 交互式填值，写工具原生路径',
  },
  args: {
    action: {
      type: 'positional',
      required: false,
      description: '缺省 check：体检；setup 录入某个工具的配置；init 生成包内声明骨架',
    },
    id: { type: 'positional', required: false, description: 'setup 用的工具 id' },
    project: { type: 'string', description: '安装根目录；缺省用当前工作目录' },
    json: { type: 'boolean', default: false, description: '体检结果用结构化输出（仍脱敏）' },
    'target': {
      type: 'string',
      description: 'setup 只录入某一层：format / draft / image；缺省录全部未设置的字段',
    },
  },
  async run({ args }) {
    const action = text(args.action, 'check');
    if (action !== 'check' && action !== 'setup' && action !== 'init') {
      throw new PalError('invalid-input', `未知的工具动作：${action}`, {
        hint: 'pal tool check 体检；pal tool setup <id> 录入；pal tool init 生成包内声明骨架。',
      });
    }

    if (action === 'init') {
      throw new PalError('invalid-input', 'pal tool init 尚未实现', {
        hint: 'MVP 阶段先用安装包里已有的 tools.json；生成骨架会在下一轮补上。',
      });
    }

    const ctx = locate(args.project);

    if (action === 'check') {
      render(ctx, statuses(ctx), args.json === true);
      return;
    }

    const id = text(args.id);
    if (!id) {
      throw new PalError('invalid-input', 'setup 要给工具 id', {
        hint: `先跑 pal tool check 看有哪些：${ctx.manifest.tools.map((t) => t.id).join(' / ') || '（空）'}。`,
      });
    }
    const decl = findDecl(ctx, id);
    const before = inspectTool(decl);
    const target = text(args.target);
    if (target && !['format', 'draft', 'image'].includes(target)) {
      throw new PalError('invalid-input', `未知的录入层：${target}`, {
        hint: 'target 只能是 format / draft / image。',
      });
    }
    const pending = before.fields.filter(
      (f) =>
        (f.state !== 'set' || !f.secret) &&
        (!target || f.neededFor.includes(target)),
    );
    const missing = pending.filter((f) => f.state !== 'set');
    if (missing.length === 0) {
      console.log(`${decl.label}：没有需要录入的项。`);
      render(ctx, [before], args.json === true);
      return;
    }

    if (!decl.configFile) {
      throw new PalError('invalid-input', `${decl.label} 没有声明配置文件路径`, {
        hint: '工具声明里缺 configFile，pal 不知道把值写到哪里。',
      });
    }

    const values: Record<string, string> = {};
    for (const field of missing) {
      const value = await promptSecret(field.label);
      if (!value) {
        console.log(`· 跳过 ${field.label}`);
        continue;
      }
      values[field.key] = value;
    }
    if (Object.keys(values).length === 0) {
      console.log('没有录入任何值，未写盘。');
      return;
    }

    writeConfigValues(decl.configFile, values);
    console.log(`\n✓ 已写入 ${decl.configFile}（权限 600，值不回显、不进日志）`);
    render(ctx, [inspectTool(decl)], args.json === true);
  },
});
