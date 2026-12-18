# PAL Desktop — 工程契约 v3.0

这份文件是团队协作的接口约定。任何模块间接口、数据形状、页面动作、质量门以本文件为准；改契约先改这里并在报告里说明。

v3 相对 v2 的变化：状态词表与 CLI 对齐、health 返回对象、错误信封带 code/output、安装支持三种落点与三种来源、新增 update/remove/adopt/modes/pickFile IPC、详情/项目/整合包/宿主/设置按任务重做、门禁扩展。

---

## 1. 目标

把 PAL Desktop 做成**能操作的本机 agent 环境控制面**，不是 CLI 的只读译本：

- 数据来自真实 PAL：`pal list --json`、`pal health --json`、`pal interfaces <name> --on desktop --json`、实例根记录。
- 动作走真实 CLI：`install / start / stop / restart / update / remove / adopt`，全部经主进程子进程。
- 六个页面都有写动作；没有“只能看”的一级页。
- 找不到 PAL / 没有实例 / 命令失败时，界面给可行动的原因与下一步，不装成功、不假装。

---

## 2. 技术边界

- Electron 44.7.0；无打包器、无框架、无运行时 npm 依赖。
- 主进程 CommonJS；渲染进程原生 ES modules；渲染进程禁用 Node。
- CSP：`default-src 'self'`；`style-src 'unsafe-inline'`（shadow DOM 内联样式）与 `img-src 'self' data:` 是已知放宽；不放开 `unsafe-eval`。
- 单实例锁；外部链接只走 `shell.openExternal`；`window.open` 被拒绝。

---

## 3. 数据模型

### 3.1 Instance（`pal list --json` → `services/records.js` 归一一次）

```
{ id, name, harness, harnessVersion?, root, home?, attached, managed,
  status, ports:[number], port?, url?,
  pack?: { name, version, ref? },
  pid?: { spawnPid?, listenPid? },
  restart?: 'never'|'on-failure', maxRestarts?: number,
  isolation?, origin?, profile?, launchMode?, launchProfile?,
  startedAt?, lastExit?: { code?, at?, ... }, lastError?: { message?, at?, ... },
  createdAt?, updatedAt? }
```

- 后端 `InstanceStatus`：`installing | installed | running | stopped | broken | failed`。**不得把 installing 压成 failed**；未知字符串原样带出，界面显示“状态未知”+原始值。
- `starting/stopping` 只用于前端 pending，不是记录状态；旧记录由 records.js 归为 running/stopped。
- `harnessVersion` 与 `pack.version` 分开显示：宿主版本只出现在“宿主”字段，包版本必须带“包”上下文。
- `pid.spawnPid` 是唯一可杀目标；`listenPid` 只是监听证据，显示为“监听 PID”。

### 3.2 Health（`pal health <name> --json`）

CLI 的实际输出是数组 `[ {id,name,status,ok,checks,...} ]`；`services/pal.js` 负责收成单个对象：

```
{ ok: boolean,
  checks: [{ name, status: 'ok'|'warn'|'fail', detail }],
  ... }
```

- `checks` 必须包含 `name:"status"` 一项：failed/broken → fail（detail 用 lastError/lastExit），installing → warn。
- `pal health` 有 fail 时退出码 1；主进程允许非零退出但只认 stdout JSON。
- 界面结论：全 ok → “健康检查通过”；有 warn → “N 项需要留意”；有 fail → “N 项失败”；命令跑不起来才显示“检查不了”。

### 3.3 Interfaces（`pal interfaces <name> --on desktop --json`）

```
{ protocol, build, harness, label, client: "desktop", default,
  interfaces: [{ id, label, surface, ownership, default, available, reason? }] }
```

- 握手：`protocol` 必须等于桌面端 `services/pal.js` 的 `EXPECTED_PROTOCOL`（= launcher `protocol.ts` 的 `PAL_PROTOCOL`）；不一致抛 `protocol-mismatch`（不猜旧形状）；`build` 是 CLI 构建哈希（诊断用）。
- CLI 是唯一权威：列表只含桌面客户端（没有终端）能呈现的界面（`web` / `window`），每条带固有的 `surface` / `ownership`；`default` 是这台 home 上桌面端实际会用的界面（没有 = null）。桌面端不判断 surface、不推导默认、不做旧形状兜底（缺 `client: "desktop"` 或 `interfaces` 报 `parse`，提示跑 `release:local`）。
- 详情 sheet 的“启动方式”列 CLI 给的可用界面；启动时只在用户明确选过界面时把 id 传给 `pal.start(name, { mode })`，否则不发 `--mode`。
- 卡片上的“启动”不预读界面表：一律发 `pal start <name> --on desktop`（由 CLI 选桌面默认界面）；宿主只有终端界面时 CLI 退 2 并给 `pal run <实例>` 的修法；详情页读到空界面表时禁用启动并显示同一修法。

### 3.4 任务书（`pal book --project <root> --json`）

```
BookView = { apiVersion, book?, title?, about?, current?, done: string[], total, complete,
  stages: [{ id, title, purpose?, next?, track?, evidence?: [{ path, minBytes?, contains? }],
             status: 'done'|'current'|'todo', by?: 'evidence'|'confirm' }],
  html? }
```

- 书定义随包走（`<root>/.packhub/books/<id>.json`），进度在本机 `<root>/.packhub/book-state.json`。
- 桌面端只读视图 + 人工确认当前步（`pal book confirm <阶段 id> --project <root>`）；**不暴露** `advance`（agent 证据推进）与 `reset`。
- 没有任务书是常态：`pal.book(name)` 返回 `{ exists: false }`，界面显示「这个实例没有任务书」，不是错误。
- 多本书、坏书记录、实例不存在等仍按统一错误 `{ code, message, hint, output }` 返回。
- 确认完成后用返回的 BookView 更新该区块；失败显示统一错误块（含 `output` 时折叠为完整输出）；刷新/确认都不自动跳页。

### 3.5 Error

```
{ code, message, hint?, output? }
```

- 后端 `fail()` 在 stderr 末尾追加 `code: <PalError.code>`；`services/pal.js` 解析该行，解析不到才退回 `exit`。
- `output` 是完整 stdout+stderr（≤4MB），只用于“完整输出”区，不进 toast。
- 错误码与下一步：already-running → 刷新/按钮变停止；not-running → 刷新/按钮变启动；port-in-use → 换端口/停占用者；harness-missing → 去宿主页；unknown-instance/not-found → 刷新；record-corrupt → 打开目录；busy → 等当前操作；timeout → 看日志/重试；pal-missing → 装 PAL/指定 PAL_BIN。

### 3.6 宿主发现（`pal hosts --json`）

```
{ protocol, build,
  runtime: { node, platform, arch, pal, home },
  hosts: [{ id, label, kind, homeDir?, homeEnv?, executable?, available, commandPath?, version?,
            reason?, probeError?, startable,
            desktop?: { defaultMode: string|null,
                        modes: [{ id, label, kind, surface, ownership }],
                        apps: [{ mode, ok, path?, source?, reason?, tried?: [{path, source}] }] } }] }
```

- `protocol` / `build` 与 interfaces 同一套握手（`protocol-mismatch`）；`build` 是 CLI 构建哈希。
- 宿主表、CLI 探测、桌面端能力与桌面 app 入口探测的**唯一来源是 CLI**（kernel 注册表 + launcher 平台探测层）；桌面端不再维护第二张宿主表和自己的 PATH 探测。
- `hosts()` 把 `commandPath` 映射成 `command` 给界面；`desktop` 原样透传。宿主页卡片的「桌面入口」行显示 `apps[0]` 的发现来源（`source`，路径放在 hint 里）或未发现原因；没有 app 模式的宿主显示「无（仅终端模式）」。
- `pal health --hosts --json` 与它同源（`hostDiscovery()`）；`pal hosts` 不体检实例、始终退出 0。

---

## 4. 主进程 / IPC（`window.pal` 唯一全局对象）

| 方法 | CLI | 返回 |
|---|---|---|
| `list()` | `pal list --json` | `{instances, broken}` |
| `start(name, {mode?})` | `pal start <name> [--mode]` | `{ok, output}` / 抛 error |
| `stop(name)` | `pal stop <name>` | 同上 |
| `restart(name)` | `pal restart <name>` | 同上 |
| `update(name)` | `pal update --home <name>` | 同上；超时 180s |
| `remove(name, {keepData?})` | `pal remove <name> --yes [--keep-data]` | 同上；超时 120s |
| `install(source, {host, name?, target?, dir?, root?, profile?})` | 默认 managed；`attached` → `--home <dir>`；`project` → `--project <dir>`；`root`/`profile` 按需 | `{ok, output}`；超时 180s |
| `interfaces(name)` | `pal interfaces <name> --on desktop --json` | §3.3 |
| `book(name)` | `pal book --project <实例 root> --json` | `{exists:true, view: BookView} \| {exists:false}`；超时 30s |
| `bookConfirm(name, stage, {note?})` | `pal book confirm <stage> --project <实例 root> [--note] --json` | `{ok, view: BookView}`；超时 30s |
| `adopt(dir, {host, name?})` | `pal adopt <dir> --host <host> [--name]` | `{ok, output}`；超时 120s |
| `health(name)` | `pal health <name> --json` | §3.2（对象） |
| `hosts()` | `pal hosts --json` | `[{id,label,kind,available,version?,command?,reason?,probeError?,desktop?}]`；§3.6 |
| `packs()` | 由 list 聚合 | `[{name,version,count,instances}]` |
| `pickDirectory({title?})` / `pickFile({title?, filters?})` | 系统对话框 | `string \| null` |
| `scanProject(dir)` | 本地扫描 | `{candidates, summary, problems}` |
| `openPath` / `openExternal` / `revealLogs` | — | 失败抛错（不得返回 `{ok:false}` 吞掉） |
| `logTail(name, lines?)` | 本地读 | `{path, lines, truncated}` |
| `dataHome()` / `core()` / `appInfo()` / `uiPrefs()` | — | 现状 |
| 窗口控制 | — | 现状 |

实现要求：

- CLI 定位：`PAL_BIN` → PATH 的 `pal` → `pal-missing`（hint 含装法）。
- 超时：list 10s、start 90s、stop 60s、restart 120s、install/update 180s、remove/adopt 120s、health 30s、interfaces 30s、hosts 30s、book/bookConfirm 30s、version 10s。
- 任务书调用必须显式 `--project <实例 root>`（实例名/id → root 由主进程按实例记录解析）；同一安装根的 book/bookConfirm 在主进程串行化。
- 同一实例的 start/stop/restart/update/remove 串行化；安装按来源/名字串行化。
- 解析 JSON 失败报 `parse`；不得把 stderr 当成功结果。

---

## 5. 页面结构

每个页面只返回 HTML 字符串（`render(ctx)`）；交互一律 `data-action` / `data-field`，由 `renderer/app.js` 唯一动作路由器委托。页面不碰 DOM、不发 IPC。

### 5.1 实例（默认）

- 行整行可点打开详情（鼠标 + Tab/Enter）；行内按钮/菜单 stopPropagation。
- 工具栏：搜索（有内容显示清除，Esc 清空）、分组、视图、**安装**（唯一主按钮）。
- 页头：`N 个运行中 · 共 M 个`；筛选时 `命中 K / 共 M`。
- 失败行显示 `row-reason`（lastError 摘要）；installing 显示“安装中”；broken 显示“记录损坏”。
- 空态/错误/PAL 缺失互斥，不叠加；空态与工具栏不重复安装入口。
- 损坏记录单独区块：原因 + 打开目录（不提供删除，见 §8）。

### 5.2 详情（右侧 sheet，480px）

- 概览：实例 ID（只出现一次）、宿主 + 宿主版本、整合包 + 包版本、根目录（单行 + 打开）、进程/监听 PID、端口、URL、启动方式、重启策略、记录来源、启动时间。
- 最近失败：lastError.message + 退出码 + 时间 + [重新启动]；没有则整段不出现。
- 任务书：书名 + about + 进度（done/total）+ 当前步（目的/下一步/证据）+ 步骤清单（已完成/当前/未开始；完成来源标「证据核实 / 人工确认」）+ [刷新] + [人工确认当前步]（二次确认、动作中禁用、失败显示统一错误、不跳页）；没有任务书显示「这个实例没有任务书」；不提供 advance/reset。
- 健康检查：结论（通过 / N 项留意 / N 项失败）+ 失败项列表 + 原始 JSON 折叠 + [重新检查]。
- 启动日志：尾部 200 行 + [刷新][打开日志文件]；没有日志时给原因与下一步。读取后按 `services/logs.js` 的 `redactText` 显示（与 `packages/launcher/src/secrets.ts` 的 PATTERNS 保持同步，改一处同批改另一处）；`path` 保留真实路径供打开文件。
- 底部：[打开页面] [启动/停止] [更多]；更多 = 重启 / 更新 / 移除 / 打开目录。
- 更新/移除：确认后执行；运行中先停止；结果显示在 sheet（含完整输出），不跳走。移除按 attached/managed 区分文案。
- 启动方式：stopped/installed 时下拉（modes），启动传 mode；running 时只读显示 launchMode。

### 5.3 安装

- 顺序：安装到（PAL 数据目录 / 指定目录 / 项目目录）→ 来源（本地目录 / `.phub` 文件 / registry 名）→ 宿主 → 实例名（可选）。
- 目录/文件选择走 `pickDirectory({title})` / `pickFile`；右侧只留一张随选择变化的“会发生什么”。
- 安装中：按钮禁用 + 输出逐行；状态在 `installFlow` 模块级，切页不丢、不能重复提交。
- 完成：回执（名称/位置/包/宿主 + 启动/打开目录/再装一个），不自动跳走；失败：保留完整输出 + 按 code 给下一步。
- 无可用宿主：禁用提交 + 去宿主页；不得出现“仍可尝试安装”。

### 5.4 整合包

- 表：整合包 + 包版本 / 使用它的实例（状态点 + 名字，最多 3，`+N` 可展开）。
- 行点击 `filter-by-pack` → 实例页按包名过滤；不显示“覆盖 N/M”与“使用实例数”。
- 空态：[去安装]。

### 5.5 项目

- 选择目录 → 扫描 → 按内容分三列：可安装的整合包 / 已装实例 / 可接管项目。
- 候选显示 scan 的 name/version/harness/pack 摘要；动作：装进这个项目（target=project）/ 接管（adopt）/ 打开目录。
- 扫描失败只显示错误，不显示“0 个候选”；problems 逐条列出。

### 5.6 宿主

- 六卡短名：DSH / Claude Code / Codex / OpenCode / Workbody / Hermes；显示宿主版本与后端真实原因（reason / probeError）。
- 可用卡 [装到这里] → 安装页预选宿主；不可用卡 [重新探测]。
- 探测中按钮禁用；探测失败不得显示“探测到 6/6”。

### 5.7 设置

- 外观（跟随系统/浅色/深色，即时生效并记忆）。
- 数据与日志：当前目录 + 来源人话 + 打开数据/日志目录；打开失败 toast。
- 关于：应用/PAL/Electron 版本。
- 诊断（折叠）：core 状态 + 原因 + 端点、重启策略按 never/on-failure 统计、数据目录解析链。
- 不提供“默认启动模式”（由详情页启动方式取代）。

---

## 6. 质量门（全部必须通过）

1. `node build/check-syntax.mjs` 覆盖全部 `.js`。
2. `node --test test/unit` 全绿。
3. `node tools/gate.mjs`：现有 14 项 + v3 新增至少 5 项：
   - `row-click-detail`：点行打开 sheet；点行内启停不打开。
   - `failed-reason`：failed 实例行有 row-reason，详情 detail-failure 有原因。
   - `health-conclusion`：详情健康区显示结论（通过/留意/失败），不是只有 JSON。
   - `pack-filter`：点 pack-row → 实例页过滤值 = 包名。
   - `install-target`：安装页提交 project/attached 时 fake pal argv 含 `--project`/`--home`。
   - `preload-contract` 覆盖新方法 update/remove/adopt/modes/pickFile/book/bookConfirm；`data-status` 允许 installing/broken/unknown。
   - `detail-book`：详情显示任务书区块（书名/进度/当前步/步骤清单与完成来源）、假 pal `book` argv 含 `--project <root>`、无任务书显示「这个实例没有任务书」、`bookConfirm` 走二次确认且失败给统一错误提示；刷新后不跳页。
4. 真实 PAL E2E：临时 `PACKHUB_HOME` + working-tree `pal`，覆盖安装 → 实例 → 行点详情 → 失败原因 → 健康结论 → 包筛选 → 深浅/720 → 移除；截图留档。
5. 截图：1440×900 光/暗、1100×642、720×560；六个页面 + 详情 + 安装回执。
6. 静态检查：页面无内联 `style="`；无“点一行看详情 / 仍可尝试安装 / 覆盖 ”；无占位词。

---

## 7. 文件归属（写权限）

| 角色 | 可写 |
|---|---|
| lead | `docs/design-system.md`、`CONTRACT.md`、`README.md`、`tmp/refactor/**`、最终集成 |
| desktop-core | `main.js`、`preload.js`、`services/**`、`renderer/state.js`、`test/unit/**` |
| desktop-shell | `renderer/app.js`、`renderer/pages/instances.js`、`renderer/components/card.js`、`renderer/detail.js` |
| desktop-install | `renderer/pages/install.js`、`renderer/installFlow.js` |
| desktop-pages | `renderer/pages/{packs,projects,hosts,settings}.js`、`renderer/components/{html,dock}.js`、`renderer/styles.css` |
| backend | `packages/launcher/src/{health,catalog,bin,active,start,commands/*}.ts`、对应 test、`docs/{decisions,contract,concepts}.md` |
| verifier | 只读；`tools/gate.mjs` 与 `tmp/refactor/verify-*` |

---

## 8. 本轮不做

备份/恢复、克隆/迁移、导出/导入、registry 里的包浏览/搜索、自动更新检查、TUI 前台运行、多窗口、安装取消、坏记录删除。安装页只列本机已配置的仓库名（来自 `~/.packhub/config.json`），不浏览仓库内容；需要单独产品决策的仍不写进 UI、不假装存在。

---

## 9. 验收证据

- 质量门报告与截图：`tmp/refactor/shots/`、`tmp/refactor/shots-verify/`。
- 真实 PAL E2E 报告与命令输出：`tmp/refactor/e2e.mjs` 产物、`tmp/refactor/verify-report.md`。
- 变更报告：`tmp/refactor/{core,backend,shell,install,pages,verify}-report.md`。
