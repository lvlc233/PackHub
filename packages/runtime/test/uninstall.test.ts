import { describe, expect, it } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { actionUndoPayload, planFor } from '@packhub/kernel';
import { installPack, loadPack, removePack } from '../src/index.ts';

const EXAMPLE = fileURLToPath(new URL('../../../test/fixtures/packs/team-conventions/', import.meta.url));

function work(): string {
  const dir = mkdtempSync(join(tmpdir(), 'packhub-rm-'));
  cpSync(EXAMPLE, dir, { recursive: true });
  rmSync(join(dir, '.packhub'), { recursive: true, force: true });
  return dir;
}

describe('卸载', () => {
  it('按 state 删掉装过的文件，state 一起清空', async () => {
    const dir = work();
    const ctx = loadPack(dir);
    const { plan } = planFor(ctx);
    await installPack(ctx, plan!);
    expect(existsSync(join(dir, '.packhub/knowledge/style-guide.md'))).toBe(true);

    const res = removePack(dir);
    expect(res.removed.length).toBeGreaterThan(0);
    expect(existsSync(join(dir, '.packhub/knowledge/style-guide.md'))).toBe(false);
    expect(existsSync(join(dir, '.packhub/state.json'))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });

  it('没有记录时是空操作', () => {
    const dir = work();
    const res = removePack(dir);
    expect(res.removed).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });

  it('安装锁存在时拒绝并发安装，并指出持有者', async () => {
    const dir = work();
    const ctx = loadPack(dir);
    const { plan } = planFor(ctx);
    mkdirSync(join(dir, '.packhub'), { recursive: true });
    // 活着的持有者才该挡住并发；崩溃留下的死 pid 会被自动收回（见 guards.test）
    writeFileSync(join(dir, '.packhub/installing.lock'), String(process.pid), 'utf8');
    await expect(installPack(ctx, plan!)).rejects.toThrow(
      new RegExp(`另一个安装正在进行.*${process.pid}`),
    );
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('卸载不破坏共享配置', () => {
  it('只摘掉自己登记的 server 条目，用户自己的保留', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'packhub-rmcfg-'));
    writeFileSync(
      join(dir, 'packhub.yaml'),
      `apiVersion: packhub.dev/v0
kind: Pack
metadata: { name: demo/share, version: 0.0.1 }
requires: { packhub: ">=0.0.1 <0.1" }
resources:
  - id: pack-search
    type: mcp
    source: npm:@scope/x@1.0.0
    transport: stdio
`,
      'utf8',
    );
    writeFileSync(
      join(dir, '.mcp.json'),
      JSON.stringify({ mcpServers: { mine: { command: 'my-server' } } }, null, 2) + '\n',
      'utf8',
    );

    const ctx = loadPack(dir);
    const { plan } = planFor(ctx, { harness: 'claude-code' });
    await installPack(ctx, plan!);

    const installed = JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(Object.keys(installed.mcpServers).sort()).toEqual(['mine', 'pack-search']);

    removePack(dir);
    const after = JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(Object.keys(after.mcpServers)).toEqual(['mine']);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('撤销负载只在 PLAN_OPS 表里定义一次', () => {
  it('register.mcp 与 instruction 的撤销字段与安装实际用的键/块逐字一致', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'packhub-undo-payload-'));
    writeFileSync(
      join(dir, 'packhub.yaml'),
      `apiVersion: packhub.dev/v0
kind: Pack
metadata: { name: demo/share, version: 0.0.1 }
requires: { packhub: ">=0.0.1 <0.1" }
resources:
  - id: pack-search
    type: mcp
    source: npm:@scope/x@1.0.0
    transport: stdio
`,
      'utf8',
    );
    writeFileSync(
      join(dir, '.mcp.json'),
      JSON.stringify({ mcpServers: { mine: { command: 'my-server' } } }, null, 2) + '\n',
      'utf8',
    );
    writeFileSync(join(dir, 'CLAUDE.md'), '用户自己的说明\n', 'utf8');

    const ctx = loadPack(dir);
    const { plan } = planFor(ctx, { harness: 'claude-code' });
    await installPack(ctx, plan!);

    // mcp：撤销要摘的键与安装写进配置的键是同一个
    const mcp = plan!.actions.find((a) => a.op === 'register.mcp');
    expect(mcp).toBeTruthy();
    const mcpPayload = actionUndoPayload(mcp!);
    expect(mcpPayload?.undo).toBe('restore-shared');
    if (mcpPayload?.undo !== 'restore-shared') throw new Error('register.mcp 的撤销负载应由表给出');
    expect(mcpPayload).toEqual({ undo: 'restore-shared', path: '.mcp.json', key: 'pack-search' });
    const config = JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(config.mcpServers[mcpPayload.key]).toBeTruthy();

    // instruction：撤销要摘的块与安装写进文件的块是同一个
    const instruction = plan!.actions.find((a) => a.op === 'instruction');
    expect(instruction).toBeTruthy();
    const blockPayload = actionUndoPayload(instruction!);
    expect(blockPayload?.undo).toBe('strip-block');
    if (blockPayload?.undo !== 'strip-block') throw new Error('instruction 的撤销负载应由表给出');
    expect(blockPayload).toEqual({ undo: 'strip-block', file: 'CLAUDE.md', blockId: 'demo/share' });
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toContain(
      `<!-- packhub:begin ${blockPayload.blockId} -->`,
    );

    // 卸载按同一份负载撤销：只摘自己的键与块，用户内容留下
    removePack(dir);
    const servers = (JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8')) as {
      mcpServers?: Record<string, unknown>;
    }).mcpServers;
    expect(Object.keys(servers ?? {})).toEqual(['mine']);
    const claude = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
    expect(claude).toContain('用户自己的说明');
    expect(claude).not.toContain('packhub:begin');
    rmSync(dir, { recursive: true, force: true });
  });
});

/** 一个 MCP 资源：claude-code 的项目落点是 `.mcp.json` + `CLAUDE.md` 指令块。 */
const MCP_MANIFEST = `apiVersion: packhub.dev/v0
kind: Pack
metadata: { name: demo/strip, version: 0.0.1 }
requires: { packhub: ">=0.0.1 <0.1" }
resources:
  - id: pack-search
    type: mcp
    source: npm:@scope/x@1.0.0
    transport: stdio
`;

describe('卸载还原指令文件：块外字节逐字节不变', () => {
  it('装一次再卸载，文件回到安装前逐字节（首尾空行、行尾都不重排）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'packhub-strip-'));
    writeFileSync(join(dir, 'packhub.yaml'), MCP_MANIFEST, 'utf8');
    // 首行空行 + 连续多个空行：旧实现会 trim / 折叠换行，装一次再卸就回不到原文
    const before = '\n# 我的项目\n\n\n\n用户自己的说明。\n';
    writeFileSync(join(dir, 'CLAUDE.md'), before, 'utf8');

    const ctx = loadPack(dir);
    const { plan } = planFor(ctx, { harness: 'claude-code' });
    await installPack(ctx, plan!);
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toContain('packhub:begin');

    removePack(dir);
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toBe(before);
    rmSync(dir, { recursive: true, force: true });
  });

  it('原文末尾有多个空行：装一次再卸，末尾空行一个不少', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'packhub-strip-tail-'));
    writeFileSync(join(dir, 'packhub.yaml'), MCP_MANIFEST, 'utf8');
    const before = '# 我的项目\n\n用户自己的说明。\n\n\n';
    writeFileSync(join(dir, 'CLAUDE.md'), before, 'utf8');

    const ctx = loadPack(dir);
    const { plan } = planFor(ctx, { harness: 'claude-code' });
    await installPack(ctx, plan!);
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toContain('packhub:begin');

    removePack(dir);
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toBe(before);
    rmSync(dir, { recursive: true, force: true });
  });

  it('原文末尾没有换行：装一次再卸，末尾不多也不缺字节', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'packhub-strip-nonl-'));
    writeFileSync(join(dir, 'packhub.yaml'), MCP_MANIFEST, 'utf8');
    const before = '# 我的项目\n\n用户自己的说明。';
    writeFileSync(join(dir, 'CLAUDE.md'), before, 'utf8');

    const ctx = loadPack(dir);
    const { plan } = planFor(ctx, { harness: 'claude-code' });
    await installPack(ctx, plan!);
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toContain('packhub:begin');

    removePack(dir);
    expect(readFileSync(join(dir, 'CLAUDE.md'), 'utf8')).toBe(before);
    rmSync(dir, { recursive: true, force: true });
  });

  it('文件里只有我们的块：卸载后整份删掉，不留空壳', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'packhub-strip-only-'));
    writeFileSync(join(dir, 'packhub.yaml'), MCP_MANIFEST, 'utf8');

    const ctx = loadPack(dir);
    const { plan } = planFor(ctx, { harness: 'claude-code' });
    await installPack(ctx, plan!);
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(true);

    removePack(dir);
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('用户 MCP 配置形状不对：安装失败并按快照回滚', () => {
  it('mcpServers 是字符串：拒绝写入，state 不落盘，已写的文件回滚', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'packhub-mcp-shape-'));
    writeFileSync(
      join(dir, 'packhub.yaml'),
      `apiVersion: packhub.dev/v0
kind: Pack
metadata: { name: demo/shape, version: 0.0.1 }
requires: { packhub: ">=0.0.1 <0.1" }
resources:
  - id: rules
    type: skill
    source: ./skills/rules
  - id: pack-search
    type: mcp
    source: npm:@scope/x@1.0.0
    transport: stdio
`,
      'utf8',
    );
    mkdirSync(join(dir, 'skills/rules'), { recursive: true });
    writeFileSync(join(dir, 'skills/rules/SKILL.md'), '# rules\n', 'utf8');
    const bad = JSON.stringify({ mcpServers: 'oops' }, null, 2) + '\n';
    writeFileSync(join(dir, '.mcp.json'), bad, 'utf8');

    const ctx = loadPack(dir);
    const { plan } = planFor(ctx, { harness: 'claude-code' });
    const res = await installPack(ctx, plan!);

    expect(res.rolledBack).toBe(true);
    const failed = res.outcomes.find((o) => o.status === 'failed');
    expect(failed?.message).toContain('不是对象');
    expect(existsSync(join(dir, '.packhub/state.json'))).toBe(false);
    // 用户的配置文件一个字节没动，失败前写下的产物也被快照收回
    expect(readFileSync(join(dir, '.mcp.json'), 'utf8')).toBe(bad);
    expect(existsSync(join(dir, '.claude/skills/rules/SKILL.md'))).toBe(false);
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });

  it('配置文件顶层是数组：同样拒绝写入并回滚，不整份替换', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'packhub-mcp-root-'));
    writeFileSync(
      join(dir, 'packhub.yaml'),
      `apiVersion: packhub.dev/v0
kind: Pack
metadata: { name: demo/root, version: 0.0.1 }
requires: { packhub: ">=0.0.1 <0.1" }
resources:
  - id: pack-search
    type: mcp
    source: npm:@scope/x@1.0.0
    transport: stdio
`,
      'utf8',
    );
    const bad = '[{"id":"user-entry"}]\n';
    writeFileSync(join(dir, '.mcp.json'), bad, 'utf8');

    const ctx = loadPack(dir);
    const { plan } = planFor(ctx, { harness: 'claude-code' });
    const res = await installPack(ctx, plan!);

    expect(res.rolledBack).toBe(true);
    const failed = res.outcomes.find((o) => o.status === 'failed');
    expect(failed?.message).toContain('顶层不是对象');
    expect(existsSync(join(dir, '.packhub/state.json'))).toBe(false);
    expect(readFileSync(join(dir, '.mcp.json'), 'utf8')).toBe(bad);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('卸载还原 codex 的 config.toml：块外字节逐字节不变', () => {
  it('装一次再卸载，TOML 回到安装前逐字节（末尾空行也保留）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'packhub-codex-pack-'));
    writeFileSync(join(dir, 'packhub.yaml'), MCP_MANIFEST, 'utf8');
    const home = mkdtempSync(join(tmpdir(), 'packhub-codex-home-'));
    // codex 的 MCP 落点是 attached home 里的 config.toml（TOML 托管块）
    const before = '# 用户自己的 codex 配置\nmodel = "gpt-5"\n\n\n';
    writeFileSync(join(home, 'config.toml'), before, 'utf8');

    const ctx = loadPack(dir);
    const { plan } = planFor(ctx, { harness: 'codex', scope: 'attached', root: home, home });
    expect(plan!.actions.some((a) => a.op === 'register.mcp' && a.path === 'config.toml')).toBe(true);
    await installPack(ctx, plan!, { root: home, home });
    const installed = readFileSync(join(home, 'config.toml'), 'utf8');
    expect(installed).toContain('[mcp_servers.');
    expect(installed).toContain('packhub:begin mcp pack-search');

    removePack(home);
    expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe(before);
    rmSync(home, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  });
});
