import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import type { AppSource } from '@packhub/kernel';
import { inventoryAppCandidates } from '../src/inventory.ts';
import type { InventoryContext } from '../src/platform.ts';

/** 平台库存（inventory.ts）：按宿主声明的身份数据解析候选入口，带来源。纯函数，不碰真实 fs。 */

const WIN_APP_ROOT = 'C:\\Program Files\\WindowsApps';
const LOCAL = 'C:\\Users\\x\\AppData\\Local';
const ALIAS_DIR = join(LOCAL, 'Microsoft', 'WindowsApps');

function ctx(over: Partial<InventoryContext> = {}): InventoryContext {
  return {
    env: {},
    platform: 'win32',
    home: '',
    readDir: () => [],
    readLink: () => undefined,
    ...over,
  };
}

describe('平台库存：appx 身份（按包族 + 清单入口，不看别名名字）', () => {
  const source: AppSource = { kind: 'appx', family: 'OpenAI.Codex', entries: ['ChatGPT.exe', 'Codex.exe'] };

  it('扫执行别名：读 reparse point 目标，命中 <family>_<版本>\\app\\<入口> 才算；无关别名忽略', () => {
    const readDir = (dir: string) =>
      dir.includes('Microsoft') && dir.endsWith('WindowsApps')
        ? ['zz.exe', 'future-alias.exe', 'codex-chrome-native-host.exe', 'readme.txt']
        : [];
    const readLink = (file: string) => {
      if (file.endsWith('future-alias.exe')) {
        return `${WIN_APP_ROOT}\\OpenAI.Codex_26.1215.2850.0_x64__x\\app\\Codex.exe`;
      }
      if (file.endsWith('zz.exe')) {
        return `${WIN_APP_ROOT}\\OpenAI.Codex_26.1215.2850.0_x64__x\\app\\ChatGPT.exe`;
      }
      if (file.endsWith('codex-chrome-native-host.exe')) {
        return `${WIN_APP_ROOT}\\OpenAI.Codex_26.1215.2850.0_x64__x\\app\\resources\\codex-chrome-native-host.exe`;
      }
      return undefined;
    };
    const out = inventoryAppCandidates([source], ctx({ env: { LOCALAPPDATA: LOCAL }, readDir, readLink }));
    expect(out).toEqual([
      { path: join(ALIAS_DIR, 'future-alias.exe'), source: 'WindowsApps 执行别名 future-alias.exe（包 OpenAI.Codex）' },
      { path: join(ALIAS_DIR, 'zz.exe'), source: 'WindowsApps 执行别名 zz.exe（包 OpenAI.Codex）' },
    ]);
  });

  it('别名读不到时退到包目录：按版本目录倒序、只用声明的清单入口', () => {
    const readDir = (dir: string) =>
      dir.endsWith('WindowsApps')
        ? ['OpenAI.Codex_26.1215.2850.0_x64__x', 'OpenAI.Codex_26.1216.1.0_x64__x', 'OpenAI.Other_1.0_x64__y']
        : [];
    const out = inventoryAppCandidates([source], ctx({ env: { ProgramFiles: 'C:\\Program Files' }, readDir }));
    expect(out.map((item) => item.path)).toEqual([
      join('C:\\Program Files', 'WindowsApps', 'OpenAI.Codex_26.1216.1.0_x64__x', 'app', 'ChatGPT.exe'),
      join('C:\\Program Files', 'WindowsApps', 'OpenAI.Codex_26.1216.1.0_x64__x', 'app', 'Codex.exe'),
      join('C:\\Program Files', 'WindowsApps', 'OpenAI.Codex_26.1215.2850.0_x64__x', 'app', 'ChatGPT.exe'),
      join('C:\\Program Files', 'WindowsApps', 'OpenAI.Codex_26.1215.2850.0_x64__x', 'app', 'Codex.exe'),
    ]);
    expect(out[0]!.source).toBe('WindowsApps 包目录 OpenAI.Codex_26.1216.1.0_x64__x');
  });

  it('同名普通文件不是执行别名（读不到 reparse point 目标）时不按文件名猜', () => {
    const readDir = (dir: string) => (dir.includes('Microsoft') ? ['chatgpt-desktop.exe'] : []);
    const readLink = () => undefined;
    expect(
      inventoryAppCandidates([source], ctx({ env: { LOCALAPPDATA: LOCAL, ProgramFiles: 'C:\\PF' }, readDir, readLink })),
    ).toEqual([]);
  });

  it('非 Windows / 缺 LOCALAPPDATA / 目录读不了：返回空，不抛', () => {
    expect(inventoryAppCandidates([source], ctx({ platform: 'linux', env: { LOCALAPPDATA: LOCAL } }))).toEqual([]);
    expect(inventoryAppCandidates([source], ctx({ env: {} }))).toEqual([]);
  });
});

describe('平台库存：installDir 身份（环境变量根 + 产品目录 + 可执行名）', () => {
  const sources: AppSource[] = [
    { kind: 'installDir', env: 'LOCALAPPDATA', dir: 'Programs\\DeepSeek Harness', exe: 'DeepSeek Harness.exe' },
    { kind: 'installDir', env: 'ProgramFiles', dir: 'DeepSeek Harness', exe: 'DeepSeek Harness.exe' },
    { kind: 'installDir', env: 'ProgramFiles(x86)', dir: 'DeepSeek Harness', exe: 'DeepSeek Harness.exe' },
  ];

  it('按声明顺序产出候选并带来源；环境变量大小写不敏感，没设就跳过', () => {
    const out = inventoryAppCandidates(
      sources,
      ctx({ env: { LOCALAPPDATA: 'C:\\L', ProgramFiles: 'C:\\PF', 'programfiles(x86)': 'C:\\PF86' } }),
    );
    expect(out.map((item) => item.path)).toEqual([
      join('C:\\L', 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
      join('C:\\PF', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
      join('C:\\PF86', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
    ]);
    expect(out[0]!.source).toBe('常见安装位置（%LOCALAPPDATA%\\Programs\\DeepSeek Harness）');
    expect(inventoryAppCandidates(sources, ctx({ env: {} }))).toEqual([]);
    expect(
      inventoryAppCandidates(sources, ctx({ env: { LOCALAPPDATA: 'C:\\L' } })).map((item) => item.path),
    ).toEqual([join('C:\\L', 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe')]);
  });
});
