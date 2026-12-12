# @packhub/launcher（PAL）

把 Pack 装进一个命名 home，并按宿主把它跑起来：`建 home → 起 dsh → 停进程`。home 分两类：managed home 由 PAL 在数据目录下新建（名字 `<host>-<packSlug>`），有自己的 home、端口、日志和基线；attached home 是宿主真实的全局目录，PAL 只往里装。同一台机器上可以并存多个互不干扰的 agent home。

用户面的入口是 `pal` 命令。启停与看护归常驻 core（它不是一条命令，CLI 只是它的客户端）。

## 上手

```bash
pnpm pal health --hosts                              # 宿主装没装、什么版本、能不能起
pnpm pal install test/fixtures/v0-packs/lvlc233/doc-review/0.1.0 --host dsh
pnpm pal start dsh-lvlc233-doc-review                # 起 dsh web，端口自动分配
pnpm pal health dsh-lvlc233-doc-review               # 进程、端口、home、基线、MCP 接线
pnpm pal update --home dsh-lvlc233-doc-review --version 0.2.0  # 换版本（本地改过要 --force）
pnpm pal verify --home dsh-lvlc233-doc-review --accept          # 本地改动被接受
pnpm pal install test/fixtures/v0-packs/lvlc233/doc-review/0.1.0 --host opencode --home ~/.config/opencode
pnpm pal uninstall --home ~/.config/opencode         # attached home 卸包
pnpm pal list --history                              # install / update 写的审计
pnpm pal health --leftovers                          # 隔离区 / 失败现场 / 归档区里有什么（只读）
pnpm pal stop dsh-lvlc233-doc-review
pnpm pal remove dsh-lvlc233-doc-review --keep-data   # 先卸包，再把剩下的根挪进归档区
```

`update` 默认不覆盖：Pack 写过的文件被本地改过时整次拒绝、一个文件都不写，确认覆盖要加 `--force`（API 是 `body.force`）。普通 `remove` 只删 managed home 的根，不单独卸包（删不动就整根归档）；attached home 拒绝 remove / clone / backup / restore / migrate，卸包只能用 `uninstall --home`。

## 常驻 core

实例的启停与看护只有一个执行者：常驻 core。它在 `<数据目录>/core.json` 写回环地址与 token，`core.lock` 保证单例；CLI 经 `coreCall` 把命令转给它。没有 core 时，任何一条启动/停止命令都会按需把它拉起来。

core 不是一条 pal 命令：进程入口是 `bin.ts` 的内部参数（`src/coreMain.ts`），由 `coreClient` 与登录计划任务按需拉起，所以它没有可手管的子命令。要看它在不在，看 `<数据目录>/core.json` 里的 pid 与地址；排障看 `core.log`；要停掉它，就结束 core.json 里那个 pid（实例进程不动，下一条命令会拉起新 core 接管）。

core 崩溃或被结束后由计划任务带回来；起来的第一轮看护就是接管：活着的 running 实例继续跑，pid 已死的按重启预算处理，不会出现双实例。

数据默认放在哪：先看 `PACKHUB_HOME`，再看 `pal config --home` 记下的选择；打包后的 `pal.cjs` 默认用程序目录旁的 `data/`，否则用系统默认（Windows `%LOCALAPPDATA%\PackHub`）。`pal config` 会显示当前目录与来源，`pal config --home D:\PackHubData` 改选择（不搬已有数据）。PAL 自己的配置在 `<数据目录>/pal.json`；`config.json` 归 PackHub CLI 的 registry 配置，两者不共用。

## 代码在哪

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 门面：按原名 re-export；实现已拆到下面各模块 |
| `src/create.ts` / `src/remove.ts` / `src/update.ts` | 建 home（managed / attached、含 adopt）、删 managed home、换 Pack 版本 |
| `src/migrate.ts` / `src/template.ts` | 复制/改名/迁移（同盘 rename、跨盘复制）、模板导入导出 |
| `src/records.ts` / `src/recordWrite.ts` | 记录类型与解析（config/runtime 两份）、原子写与 `.links` |
| `src/catalog.ts` / `src/quarantine.ts` | 列表/查找/当前实例、坏记录隔离 |
| `src/cache.ts` / `src/scan.ts` / `src/ps.ts` / `src/backup.ts` | 取包缓存、目录扫描、并发账本、备份恢复 |
| `src/start.ts` / `src/watch.ts` | 起停、就绪探测、退出码与看护；`watch.ts` 是 core 的轮询看护（接管来的实例） |
| `src/core.ts` / `src/coreClient.ts` / `src/coreTask.ts` | 常驻 core（单例、HTTP 面、看护循环）、客户端（发现/按需拉起/发命令）、用户任务计划 |
| `src/coreEntry.ts` / `src/coreMain.ts` | core 的内部入口（隐藏动词与参数解析）：不再是命令，只给 coreClient 与计划任务用 |
| `src/harness.ts` | 宿主发现与版本探测（含 Windows `.cmd` 垫片） |
| `src/layout.ts` | 实例形态与 home 段查表、启动参数模板、落点上下文（`destinationContext`；落点本身由宿主模块回答） |
| `src/mcp.ts` | 把 Pack 的 mcp 资源写成 dsh 的 `--patch` 层 |
| `src/health.ts` | 实例体检 |
| `src/logs.ts` / `src/secrets.ts` | 日志归档、脱敏、凭据落盘 |
| `src/port.ts` / `src/process.ts` | 端口分配与占用者、进程存活与回收 |
| `src/paths.ts` | 数据目录、实例根、缓存、隔离区、归档区、失败现场 |
| `src/config.ts` / `src/isolation.ts` | 全局配置（数据目录/默认隔离）、隔离五层模型 |

## 约定

- 危险动作先保护现场：不删别人的目录，不删没停干净的实例，坏记录挪进隔离区而不是丢掉。
- 失败给原因和下一步，`PalError` 的 code 决定 HTTP 状态。
- 凭据不落记录、不进 API、不进日志；打开实例走服务端 302。
- 取包缓存按来源 + 版本分目录，重取先清空。

## 测试与冒烟

```bash
pnpm check          # 类型检查 + 全量测试
```
