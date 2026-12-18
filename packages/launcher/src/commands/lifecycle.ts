// pal start / interfaces / stop / restart / ps / health / logs：实例的运行态与呈现界面。
import { defineCommand } from 'citty';
import { interfaceTraits, type LaunchMode, type PresentationClient } from '@packhub/kernel';
import { requireInstance, writeInstance, type InstanceRecord } from '../index.ts';
import { statusLabel } from '../catalog.ts';
import { activeEntries } from '../active.ts';
import { openInBrowser } from '../browser.ts';
import { coreCall } from '../coreClient.ts';
import { refreshStatuses, logFileOf } from '../start.ts';
import { startAppInstance } from '../startApp.ts';
import { resolveStartProfile } from '../startProfile.ts';
import { foregroundPlan, spawnForeground } from '../foreground.ts';
import { requireAdapter, type HarnessAdapter } from '../layout.ts';
import { availabilityOf, clientInterfaces, defaultClientInterface, resolveInterfaceFor } from '../launchModes.ts';
import { PAL_PROTOCOL, buildId } from '../protocol.ts';
import { psReport } from '../ps.ts';
import { checkAll, checkInstance } from '../health.ts';
import { listLogs, readEvents, readLog, tailLog } from '../logs.ts';
import { PalError } from '../errors.ts';
import { collectLeftovers, printLeftovers } from './carry.ts';
import { hostDiscovery, printHostDiscovery } from './hosts.ts';
import { requireTarget } from './shared.ts';

export const start = defineCommand({
  meta: {
    name: 'start',
    description:
      '起一个 home：在某个客户端上呈现一个界面（--on cli|desktop，--mode 选界面；都不写用该客户端的默认界面）。server 交给 core（崩了按 --restart 看护、起来默认开浏览器）；前台界面直接 exec（退出即结束、不写记录）；窗口界面 detached spawn、只记 pid。界面表用 pal interfaces。不写目标时用「当前 home」：install/adopt 默认会把它设为当前；多个宿主各有当前 home 时要求显式指定',
  },
  args: {
    target: {
      type: 'positional',
      required: false,
      description: 'home id 或名字；不写就用当前 home（install / adopt 默认已把它设为当前）',
    },
    on: {
      type: 'string',
      default: 'cli',
      description:
        '在哪个客户端上呈现：cli（默认：终端 / 脚本，可呈现终端、网页、窗口）或 desktop（只有图形界面，只能呈现网页、窗口；没有能呈现的界面退 2）',
    },
    mode: {
      type: 'string',
      description:
        '界面 id（web / app / tui …）：不写用这个客户端的默认界面；不存在 / 这个客户端不能呈现 / 当前 home 不可用都退 2；pal interfaces <home> --on <client> 看列表',
    },
    port: { type: 'string', description: '指定端口（只对 server 模式有意义）；被占时报告占用者' },
    profile: {
      type: 'string',
      description:
        '支持 profile 的模式（dsh 的 web）：不写用记录里的（记录是 all 时用 web）；指定了覆盖记录；attached home 下必须已存在；app / 前台模式传它退 2',
    },
    restart: {
      type: 'string',
      description: 'on-failure：崩了由 core 重起；never：不重起（只对 server 模式有意义）',
    },
    'no-open': { type: 'boolean', default: false, description: 'server 起来后不用浏览器打开' },
    dir: { type: 'string', description: '前台模式的工作目录（覆盖 launch.json）；只对前台模式有意义' },
    'home-root': {
      type: 'boolean',
      default: false,
      description: '前台模式在 home 根启动（默认在当前目录）；与 --dir 互斥',
    },
    json: { type: 'boolean', default: false },
  },
  async run({ args }) {
    let id = args.target ? String(args.target) : undefined;
    if (!id) {
      const actives = activeEntries().filter((entry) => entry.record);
      if (actives.length === 0) {
        throw new PalError('invalid-input', '没有指定实例，也没有当前实例；先 pal use <id>');
      }
      if (actives.length > 1) {
        throw new PalError(
          'invalid-input',
          `当前有 ${actives.length} 个宿主的实例：${actives.map((e) => `${e.harness}=${e.record!.id}`).join(', ')}；指定一个`,
          { hint: 'pal start <实例>；或先用 pal use <实例> 把某个宿主的当前实例选出来。' },
        );
      }
      id = actives[0]!.record!.id;
    }
    const client = parseClient(args.on === undefined ? 'cli' : String(args.on));
    const rec = requireInstance(id);
    const adapter = requireAdapter(rec.harness);

    // 呈现界面：显式 --mode 必须存在、能被这个客户端呈现、在这份 home 上可用；
    // 不写 → 这个客户端的默认界面。客户端自己的能力由 kernel 回答，命令层不猜。
    const mode = resolveInterfaceFor(rec, client, args.mode === undefined ? undefined : String(args.mode));
    const profile = resolveStartProfile(rec, mode, args.profile === undefined ? undefined : String(args.profile));
    assertModeArgs(mode, {
      restart: args.restart === undefined ? undefined : String(args.restart),
      port: args.port === undefined ? undefined : String(args.port),
      dir: args.dir === undefined ? undefined : String(args.dir),
      id: rec.id,
    });
    if (args['home-root'] && mode.kind !== 'foreground') {
      throw new PalError('invalid-input', '--home-root 只对前台模式有意义', {
        hint: `当前模式 ${mode.id} 是 ${mode.kind}；工作目录选项只影响前台模式`,
      });
    }
    if (args['home-root'] && args.dir !== undefined) {
      throw new PalError('invalid-input', '--home-root 与 --dir 只能给一个', {
        hint: '--home-root 在 home 根启动；--dir 指定别的工作目录',
      });
    }

    if (mode.kind === 'foreground') {
      // 前台模式：原 pal run 的行为，退出码透传，不写运行记录
      const plan = foregroundPlan(rec, adapter, mode, {
        ...(args.dir === undefined ? {} : { dir: String(args.dir) }),
        ...(args['home-root'] ? { homeRoot: true } : {}),
      });
      if (args.json) {
        console.log(JSON.stringify({ mode: mode.id, ...plan }, null, 2));
        return;
      }
      process.exitCode = (await spawnForeground(plan)) ?? 1;
      return;
    }

    if (mode.kind === 'app') {
      // app 不归 core：自己管状态、不监听端口，PAL 只 spawn + 记 pid
      const record = startAppInstance(rec.id, { mode });
      if (args.json) {
        console.log(JSON.stringify(record, null, 2));
        return;
      }
      console.log(`✓ ${record.name}  ${mode.id} running  pid ${record.pid ?? '-'}`);
      console.log(`  窗口已启动（${mode.label}）；停止用 pal stop ${record.name}`);
      return;
    }

    // server 模式：现有 core 路径
    if (args.restart) {
      const restart = String(args.restart);
      if (restart !== 'on-failure' && restart !== 'never') {
        throw new PalError('invalid-input', '--restart 只支持 on-failure / never');
      }
      rec.restart = restart;
      writeInstance(rec);
    }
    const record = await coreCall<InstanceRecord>('start', {
      id: rec.id,
      mode: mode.id,
      ...(args.port ? { port: Number(args.port) } : {}),
      ...(profile.name ? { profile: profile.name } : {}),
    });
    if (args.json) {
      console.log(JSON.stringify(record, null, 2));
      return;
    }
    console.log(`✓ ${record.id}  running  pid ${record.pid ?? '-'}`);
    console.log(`  ${record.url ?? ''}`);
    console.log(`  日志：${logFileOf(record)}`);
    // server 型宿主起来后默认用系统浏览器打开页面；--no-open / --json / 非 TTY 不打开
    if (!args['no-open'] && record.url && process.stdout.isTTY) {
      openInBrowser(record.url);
      console.log('  已用默认浏览器打开（--no-open 可关）');
    }
    // 记录是 all（dsh attached 的缺省）时启动没有可选的具体 profile：用宿主的默认 web，
    // 说清这一行，免得以为记录里的 all 被当成了某个 profile
    if (profile.source === 'default' && profile.name !== undefined && rec.attached === true) {
      console.log(`记录是 all，本次用 profile=${profile.name}；要指定用 pal start --profile <名字>`);
    }
  },
});

/** `--on` 取值：请求呈现的客户端只能是 cli / desktop；其它值退 2。 */
function parseClient(value: string): PresentationClient {
  if (value === 'cli' || value === 'desktop') return value;
  throw new PalError('invalid-input', `--on 只接受 cli / desktop：${value}`, {
    hint: 'cli = 终端 / 脚本（可以呈现终端会话）；desktop = 图形界面（只能呈现网页、窗口）',
    details: { on: value },
  });
}

/**
 * 一个实例在某个客户端上的界面表（**唯一**：桌面端与 `pal interfaces` 输出同一份）。
 * 只包含这个客户端能呈现的界面；`default` 是这个客户端在这份 home 上实际会用的那条（可用）。
 * 每条带固有的 surface / ownership：客户端据此只做展示，不再自己推导适配。
 */
function interfaceTable(rec: InstanceRecord, adapter: HarnessAdapter, client: PresentationClient) {
  const ctx = availabilityOf(rec);
  const entries = clientInterfaces(adapter, ctx, client);
  const preferred = defaultClientInterface(adapter, ctx, client);
  const defaultId = preferred?.id ?? null;
  return {
    protocol: PAL_PROTOCOL,
    build: buildId(),
    harness: rec.harness,
    label: adapter.label,
    client,
    default: defaultId,
    interfaces: entries.map(({ mode, available, reason }) => {
      const traits = interfaceTraits(mode);
      return {
        id: mode.id,
        label: mode.label,
        surface: traits.surface,
        ownership: traits.ownership,
        default: mode.id === defaultId,
        available,
        ...(reason === undefined ? {} : { reason }),
      };
    }),
  };
}

function printInterfaces(rec: InstanceRecord, adapter: HarnessAdapter, client: PresentationClient, json: boolean): void {
  const table = interfaceTable(rec, adapter, client);
  if (json) {
    console.log(JSON.stringify(table, null, 2));
    return;
  }
  if (table.interfaces.length === 0) {
    console.log(
      `${rec.harness} 没有 ${client} 能呈现的界面${adapter.noStartReason ? `：${adapter.noStartReason}` : ''}`,
    );
    return;
  }
  console.log(`${rec.harness} 的界面（on ${client}${table.default ? `，默认 ${table.default}` : ''}）：`);
  for (const item of table.interfaces) {
    const state = item.available ? '可用' : `不可用：${item.reason}`;
    const mark = item.default ? `默认  ${state}` : state;
    console.log(`  ${item.id.padEnd(6)} ${item.surface.padEnd(9)} ${item.ownership.padEnd(10)} ${mark}  ${item.label}`);
  }
}

export const interfaces = defineCommand({
  meta: {
    name: 'interfaces',
    description:
      '列出一个实例在某个客户端上能呈现的界面（只读）：--on cli|desktop；每条带 surface / ownership / 可用性与原因；default 是该客户端在这份 home 上实际会用的界面',
  },
  args: {
    target: { type: 'positional', required: true, description: '实例 id 或名字' },
    on: {
      type: 'string',
      default: 'cli',
      description: '请求呈现的客户端：cli（默认）或 desktop（只有图形界面）',
    },
    json: { type: 'boolean', default: false },
  },
  run({ args }) {
    const rec = requireInstance(String(args.target), { quarantine: false });
    const adapter = requireAdapter(rec.harness);
    printInterfaces(rec, adapter, parseClient(args.on === undefined ? 'cli' : String(args.on)), Boolean(args.json));
  },
});

/**
 * 参数与模式 kind 的匹配表：一条模式只接受它那条执行路径的参数，别的都退 2。
 * 不静默忽略——`--port` 传给 TUI 会让人以为端口生效了。
 */
function assertModeArgs(
  mode: LaunchMode,
  args: { restart?: string; port?: string; dir?: string; id: string },
): void {
  const use = `${mode.id} 模式是 ${mode.kind}`;
  if (args.restart !== undefined && mode.kind !== 'server') {
    throw new PalError('invalid-input', `--restart 只对 server 模式有意义：${use}，不进 core 看护`, {
      hint: `server 模式由 core 托管、崩了才需要重起；${mode.kind} 模式自己活着（app 用 pal stop 收回）`,
    });
  }
  if (args.port !== undefined && mode.kind !== 'server') {
    throw new PalError('invalid-input', `--port 只对 server 模式有意义：${use}，不监听端口`, {
      hint: `要指定端口就用 server 模式（例如 pal start ${args.id} --mode web --port <端口>）`,
    });
  }
  if (args.dir !== undefined && mode.kind !== 'foreground') {
    throw new PalError('invalid-input', `--dir 只对前台模式有意义：${use}，不在终端里跑`, {
      hint: `换工作目录是前台 exec 的事；app / server 的 cwd 由 PAL 定在 home 根`,
    });
  }
}

export const stop = defineCommand({
  meta: { name: 'stop', description: '停掉一个在跑的实例（只杀本实例 spawn 的进程；可疑 pid 默认拒杀）' },
  args: {
    target: { type: 'positional', required: true, description: '实例 id 或名字' },
    force: {
      type: 'boolean',
      default: false,
      description: '跳过「监听者不是本实例」的拒杀；记录缺 spawnPid 时仍拒杀，也仍不会杀 listenPid',
    },
    json: { type: 'boolean', default: false },
  },
  async run({ args }) {
    const rec = await coreCall<InstanceRecord>('stop', {
      id: requireTarget(args.target),
      ...(args.force ? { force: true } : {}),
    });
    if (args.json) {
      console.log(JSON.stringify(rec, null, 2));
      return;
    }
    console.log(`✓ 已停止 ${rec.id}`);
  },
});

export const restart = defineCommand({
  meta: { name: 'restart', description: '重起一个实例' },
  args: {
    target: { type: 'positional', required: true, description: '实例 id 或名字' },
    json: { type: 'boolean', default: false },
  },
  async run({ args }) {
    const rec = await coreCall<InstanceRecord>('restart', { id: requireTarget(args.target) });
    if (args.json) {
      console.log(JSON.stringify(rec, null, 2));
      return;
    }
    console.log(`✓ ${rec.id}  running  pid ${rec.pid ?? '-'}`);
    console.log(`  ${rec.url ?? ''}`);
  },
});

export const ps = defineCommand({
  meta: {
    name: 'ps',
    description:
      '并发账本：在跑的实例、端口、运行时长、端口冲突与已死的 pid。默认纯读（不写记录、不杀进程）；--refresh 先按 pid 探测刷新记录（会写盘）',
  },
  args: {
    refresh: {
      type: 'boolean',
      default: false,
      description: '先 refreshStatuses() 按 pid 探测并写回实例状态，再出账本；不带时只读',
    },
    json: { type: 'boolean', default: false },
  },
  run({ args }) {
    // 默认纯读；只有显式 --refresh 才写盘（原 status 的行为）
    if (args.refresh) refreshStatuses();
    const report = psReport();
    if (args.json) {
      // 结构只约定三段：坏记录不混进来，只在人读模式下单列。
      console.log(
        JSON.stringify(
          { instances: report.instances, conflicts: report.conflicts, total: report.total },
          null,
          2,
        ),
      );
      return;
    }
    if (report.instances.length === 0) console.log('没有在跑的实例');
    for (const item of report.instances) {
      // 状态列给人读用中文；stale 是 ps 派生的布尔，不在这张表里，原样打
      const state = item.stale ? 'stale' : statusLabel(item.status);
      console.log(
        `${state}\t${item.id}\t${item.name}\t${item.harness}\tpid ${item.pid ?? '-'}\tport ${item.port ?? '-'}\t${item.uptime}`,
      );
      if (item.startedAt) console.log(`  启动于 ${item.startedAt}`);
      if (item.url) console.log(`  ${item.url}`);
      if (item.stale) console.log(`  ! pid ${item.pid} 已经不在了（记录没改，pal ps --refresh 才会刷新）`);
    }
    for (const conflict of report.conflicts) {
      console.log(`! 端口冲突 ${conflict.port}：${conflict.names.join(', ')}（${conflict.ids.join(', ')}）`);
    }
    for (const bad of report.broken) console.log(`! 坏记录 ${bad.dir}\t${bad.reason}`);
    console.log(
      `共 ${report.total.running} 条在跑（账本 ${report.total.instances} 条），占 ${report.total.ports} 个端口` +
        `${report.total.stale ? `，${report.total.stale} 条 pid 已死` : ''}` +
        `${report.total.conflicts ? `，${report.total.conflicts} 处端口冲突` : ''}`,
    );
  },
});

export const health = defineCommand({
  meta: {
    name: 'health',
    description:
      '体检：默认查实例（状态、进程、端口、home、基线漂移、MCP 接线），有 fail 时退出码 1；--hosts 先打宿主发现；--leftovers 只列隔离区/失败现场/归档区',
  },
  args: {
    target: { type: 'positional', required: false, description: '实例 id 或名字；不写就全查' },
    hosts: {
      type: 'boolean',
      default: false,
      description: '先打宿主发现（原 pal doctor）：node 版本、宿主在不在、什么版本、能不能起；之后的实例体检照旧',
    },
    leftovers: {
      type: 'boolean',
      default: false,
      description:
        '只列遗留物（原 pal leftovers）：隔离区 / 失败现场 / 归档区里有什么，只读、不移动、不删除；不体检实例，不要求目标',
    },
    json: { type: 'boolean', default: false },
  },
  async run({ args }) {
    if (args.leftovers) {
      if (args.hosts || args.target !== undefined) {
        throw new PalError('invalid-input', '--leftovers 是全局的：不和 --hosts / 实例目标一起用', {
          hint: '看实例体检就 pal health <实例>，看宿主发现就 pal health --hosts，看遗留物就 pal health --leftovers。',
        });
      }
      printLeftovers(collectLeftovers(), Boolean(args.json));
      return;
    }
    const discovered = args.hosts ? hostDiscovery() : undefined;
    const reports = args.target ? [await checkInstance(String(args.target))] : await checkAll();
    // 有 fail 的检查就退 1（多条实例时汇总：任意一条不健康即 1）；stdout 形状不变，--json 照常打印
    if (reports.some((report) => !report.ok)) process.exitCode = 1;
    if (args.json) {
      console.log(
        JSON.stringify(discovered ? { ...discovered, instances: reports } : reports, null, 2),
      );
      return;
    }
    if (discovered) {
      console.log('宿主：');
      printHostDiscovery(discovered, (line) => console.log(`  ${line}`));
      console.log('');
      console.log('实例：');
    }
    if (reports.length === 0) {
      console.log('没有实例');
      return;
    }
    for (const report of reports) {
      console.log(`${report.ok ? '✓' : 'x'} ${report.name}\t${statusLabel(report.status)}`);
      for (const check of report.checks) console.log(`  [${check.status}] ${check.name}: ${check.detail}`);
      // 记录 scope 外的 profile 不是漂移：单独一行说明没装，并给装进它的下一步
      if (report.mcp?.outOfScope?.length) {
        console.log(
          `  未安装（scope=${report.mcp.scope ?? 'all'}）：${report.mcp.outOfScope.join(', ')}；` +
            '要装到该 profile：pal update --profile <名字>',
        );
      }
      if (report.drift && (report.drift.missing.length || report.drift.changed.length)) {
        for (const file of report.drift.missing) console.log(`    - 缺：${file}`);
        for (const file of report.drift.changed) console.log(`    ~ 改过：${file}`);
      }
    }
  },
});

export const logs = defineCommand({
  meta: { name: 'logs', description: '看启动日志（轮转、脱敏、尾部）' },
  args: {
    target: { type: 'positional', required: true, description: '实例 id 或名字' },
    file: { type: 'string', description: '看某一份归档日志（start.<时间>.log）' },
    events: { type: 'boolean', default: false, description: '看事件流而不是启动输出' },
    lines: { type: 'string', description: '只看最后几行' },
    json: { type: 'boolean', default: false },
  },
  run({ args }) {
    // 看日志是只读命令：坏记录只影响列表，不在 logs 路径隔离
    const rec = requireInstance(requireTarget(args.target), { quarantine: false });
    if (args.events) {
      const events = readEvents(rec.root, 100);
      console.log(args.json ? JSON.stringify(events, null, 2) : events.map((e) => JSON.stringify(e)).join('\n'));
      return;
    }
    const log = readLog(rec.root, args.file ? { file: String(args.file) } : {});
    if (args.json) {
      console.log(JSON.stringify({ ...log, files: listLogs(rec.root) }, null, 2));
      return;
    }
    if (args.lines) {
      const n = Number(args.lines);
      console.log(tailLog(rec.root, Number.isFinite(n) ? n : 20));
      return;
    }
    console.log(log.text || '还没有启动输出');
    if (log.files.length > 1) console.log(`\n归档：${log.files.map((f) => f.name).join(', ')}`);
  },
});
