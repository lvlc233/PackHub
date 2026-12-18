// pal hosts：宿主发现（只读）——宿主事实的单一来源。
//
// 宿主表、CLI 可执行文件探测、版本、桌面端模式与桌面 app 入口解析都由 kernel 注册表 +
// launcher 的平台探测层（platform.ts / apps.ts）给出。`pal health --hosts` 与桌面端宿主页
// 读的是同一份，不再在前端抄一张宿主表 / 一套 PATH 探测。

import { defineCommand } from 'citty';
import pkg from '../../package.json' with { type: 'json' };
import { discoverAll, type HarnessInfo } from '../harness.ts';
import { palHomeInfo } from '../paths.ts';
import { PAL_PROTOCOL, buildId } from '../protocol.ts';

export interface HostRuntimeInfo {
  node: string;
  platform: string;
  arch: string;
  pal: string;
  home: string;
}

export interface HostDiscovery {
  /** CLI ↔ 桌面端 JSON 协议版本（桌面端只认同版本） */
  protocol: number;
  /** 这次回答来自哪份构建：dist/local/build.json 的 buildId（源码直跑 = dev） */
  build: string;
  runtime: HostRuntimeInfo;
  hosts: HarnessInfo[];
}

/** 发现本机全部宿主：协议/构建身份、运行时、数据目录、每个宿主的 CLI / 版本 / 桌面端能力。 */
export function hostDiscovery(): HostDiscovery {
  return {
    protocol: PAL_PROTOCOL,
    build: buildId(),
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      pal: pkg.version,
      home: palHomeInfo().home,
    },
    hosts: discoverAll({ probeVersion: true }),
  };
}

/** 宿主发现的人读段落（`pal hosts` 与 `pal health --hosts` 共用；write 由调用方决定缩进）。 */
export function printHostDiscovery(data: HostDiscovery, write: (line: string) => void = console.log): void {
  const { runtime, hosts } = data;
  write(
    `运行时：node ${runtime.node} (${runtime.platform}-${runtime.arch})，pal ${runtime.pal}` +
      `（协议 v${data.protocol}，build ${data.build}）`,
  );
  write(`数据目录：${runtime.home}`);
  for (const info of hosts) {
    const state =
      info.kind === 'project' ? '项目目录' : !info.available ? '未安装' : info.startable ? '可启动' : '只装配 home';
    const detail = info.kind === 'project' ? '-' : info.version ?? info.probeError ?? '-';
    write(`${info.id}\t${state}\t${detail}`);
    if (info.commandPath) write(`  ${info.commandPath}`);
    if (info.reason) write(`  ${info.reason}`);
    if (info.desktop) {
      const desktopModes = info.desktop.modes.map((mode) => mode.id);
      write(`  桌面端界面：${desktopModes.join(' / ') || '无'}；默认 ${info.desktop.defaultMode ?? '无'}`);
      for (const app of info.desktop.apps) {
        write(
          app.ok
            ? `  桌面入口 ${app.mode}：${app.path}（${app.source}）`
            : `  桌面入口 ${app.mode}：未找到（${app.reason}）`,
        );
      }
    }
  }
}

export const hosts = defineCommand({
  meta: {
    name: 'hosts',
    description:
      '宿主发现（只读）：各宿主 CLI 在不在、版本、桌面端能呈现的界面与默认界面、桌面 app 入口（路径 + 来源 / 不可用原因）；--json 给同一份事实的结构',
  },
  args: {
    json: { type: 'boolean', default: false },
  },
  run({ args }) {
    const data = hostDiscovery();
    if (args.json) {
      console.log(JSON.stringify(data, null, 2));
      return;
    }
    printHostDiscovery(data, (line) => console.log(line));
  },
});
