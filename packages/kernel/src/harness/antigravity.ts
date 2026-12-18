// Google Antigravity（agy）的宿主描述与探针配方。
//
// 项目里：技能 `.agents/skills/<id>/`、MCP `.agents/mcp_config.json`、指令 `AGENTS.md`；
// 全局 attached home 是 `~/.gemini/config`，同一套布局去掉 `.agents/` 前缀。
// 官方没有可重定向全局目录的主命令参数/环境变量，所以这里不声明 home 段，
// 也不改 HOME：managed home 用项目布局落在实例根，`pal run <home>` 默认就从实例根
// 启动 agy，Antigravity 把这份 home 当成工作区读（`--dir` / launch.json 仍可覆盖）。
//
// MCP 方言：JSON `mcpServers.<name>`；本地条目 {command,args,env}，
// 远程条目用 `serverUrl`（不是通用的 `url`）。

import { destinationsOf } from '../destinations.ts';
import { registerHarness, type McpDialect } from './contract.ts';

/** 探针输出可能带 ANSI 颜色码，取最终回答前先剥掉。 */
function stripAnsi(text: string): string {
  return text.replace(/\x1B\[[0-9;]*[A-Za-z]/g, '');
}

// Antigravity 桌面 IDE：传统安装器，产品目录与可执行名作为身份数据声明；
// 解析与来源在平台库存统一处理。

/** Antigravity 的 MCP 方言：`mcpServers`，远程地址键是 `serverUrl`。 */
const MCP: McpDialect = {
  path: ['mcpServers'],
  entry: (spec) => {
    if (typeof spec.url === 'string') return { serverUrl: spec.url };
    return {
      ...(spec.command !== undefined ? { command: spec.command } : {}),
      ...(Array.isArray(spec.args) ? { args: spec.args } : {}),
      ...(spec.env && typeof spec.env === 'object' ? { env: spec.env } : {}),
    };
  },
};

/** 项目 / managed：Antigravity 从工作区根的 `.agents/` 与 `AGENTS.md` 读自定义项。 */
const WORKSPACE = destinationsOf(
  { skill: '.agents/skills', mcp: '.agents/mcp_config.json', instruction: 'AGENTS.md' },
  MCP,
);

/** attached home = 真实的 `~/.gemini/config`：全局自定义项不带 `.agents/` 前缀。 */
const GLOBAL = destinationsOf(
  { skill: 'skills', mcp: 'mcp_config.json', instruction: 'AGENTS.md' },
  MCP,
);

registerHarness({
  id: 'antigravity',
  label: 'Google Antigravity',
  destination: (kind, ctx) => (ctx.scope === 'attached' ? GLOBAL(kind) : WORKSPACE(kind)),
  // 没有可声明的全局目录重定向：managed home 不注入环境变量，也不碰 HOME。
  attached: true,
  executable: 'agy',
  versionArgs: ['--version'],
  modes: [
    {
      id: 'tui',
      label: '终端 TUI',
      kind: 'foreground',
      command: 'agy',
      args: () => [],
      // 这份 home 就是 Antigravity 读的工作区；不写 --home-root 也会从实例根启动。
      cwd: 'home-root',
    },
    {
      id: 'app',
      label: '桌面窗口（Antigravity IDE）',
      kind: 'app',
      // 反重力没有全局 home 概念：技能靠工作区里的 .agents/ 读。managed 实例的根就是
      // 一份带 .agents/skills 的工作区，IDE 以它为工作目录打开，整合包的技能就在里面。
      // 注意 IDE 自己管会话，这条只把窗口拉起来（spawn + 记 pid），不接 --dir：
      // 要「在指定项目目录里跑」用 tui + 工作目录；要图形界面用这条，工作区是实例目录。
      app: {
        env: 'PAL_ANTIGRAVITY_APP_BIN',
        sources: [
          { kind: 'installDir', env: 'LOCALAPPDATA', dir: 'Programs\\antigravity', exe: 'Antigravity.exe' },
          { kind: 'installDir', env: 'LOCALAPPDATA', dir: 'Programs\\Antigravity', exe: 'Antigravity.exe' },
          { kind: 'installDir', env: 'ProgramFiles', dir: 'Google\\Antigravity', exe: 'Antigravity.exe' },
        ],
      },
    },
  ],
  defaultMode: 'tui',
  probe: {
    executable: 'agy',
    args: (ctx) => ['-p', ctx.prompt],
    preview: () => 'agy -p "<prompt>"',
    answer: (stdout) => stripAnsi(stdout).trim(),
  },
});
