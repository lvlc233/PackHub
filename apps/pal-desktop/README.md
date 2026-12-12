# PAL Desktop

PAL 启动器的 Windows 桌面端（Electron 44，无框架、无运行时 npm 依赖）。界面是「仪器」风格：中性表面、单一强调色（可跟随 Windows 强调色）、深色模式、状态用颜色说话；设计规则见 `docs/design-system.md`。数据与动作全部来自本机 PAL CLI 和 PAL 数据目录，界面里没有内置的假实例。

## 运行（开发态）

前置：Windows 10/11、Node.js 22 + npm、本机已安装可用的 `pal` 命令（见下）。

```powershell
cd G:\work\packhub\apps\pal-desktop
npm install     # 装 Electron 44.7.0；仓库里已装好时可跳过（这一步需要网络）
npm start       # 开发态启动
```

开发态不需要构建步骤：主进程是 CommonJS，渲染进程是原生 ES modules，直接 `loadFile`。

## 打包成 exe

```powershell
npm run pack
# → dist\PAL-win32-x64\PAL.exe（exe 约 235 MiB；整个 dist 目录约 368 MiB）
```

体积口径：`dist\PAL-win32-x64\` 整目录约 368 MiB = `PAL.exe` 约 235 MiB + `locales` 约 48 MiB（55 个语言包，未裁剪）+ `resources` 约 0.4 MiB + 其余 Electron 运行时文件。

## 自更新（退出并更新）

设置页「更新」区块显示当前状态：`已是最新` 或 `有更新 · N 处`。有更新时点「退出并更新」，PAL 会用**本机仓库源码**替换当前运行时代码，然后自动重新打开；数据目录、整合包和设置都不动。

- 新版本只来自本机 `apps\pal-desktop` 源码（上溯定位，可用 `PAL_SOURCE_ROOT` 覆盖），不是网络；没有线上更新源。换机器 / 拷走 dist 且旁边没有源码时会显示「未找到本机源码」，此时用 `npm run pack` 重新打包。
- 检测按内容 hash 比对白名单（`main.js`、`preload.js`、`package.json`、`renderer\**`、`services\**`），不看时间戳。
- 替换由独立更新器 `updater.js`（放在 `resources` 根）在主进程退出后完成：先备份、原子落盘、失败回滚、写结果标记、重启。用 `ELECTRON_RUN_AS_NODE=1 PAL.exe updater.js` 运行，不依赖系统装 node。
- 重启后设置页会提示上次更新结果。手动验证：`node --test test/unit/self-update.test.mjs`。

`pack.ps1` 做的事（全程离线、可重复）：

1. 需要时用 `build\make-icon.ps1`（System.Drawing + GDI+）重新生成 `build\icon.ico`（16/32/48/256）和 `build\icon.png`（512，窗口图标）。
2. 清空 `dist`，复制 `node_modules\electron\dist`，把 `electron.exe` 改名为 `PAL.exe`。
3. 把运行时文件放进 `resources\app`：`main.js`、`preload.js`、`package.json`、`renderer\**`、`services\**`、`build\icon.png`。不带 `node_modules`、`test`、`tools`、文档。
4. 用 `build/patch-exe.ps1` 通过 Win32 资源 API（`BeginUpdateResource` / `UpdateResource`）写入版本资源与图标，**不需要 rcedit、electron-builder 或 Windows SDK**。
5. 当场校验属性与四档图标（16/32/48/256 逐档用 `PrivateExtractIcons` 验证），任何一项不对就让打包失败，不产出“看起来成功”的包。

exe 属性实测值：

| 字段 | 值 |
|---|---|
| ProductName | PAL |
| FileDescription | PAL 启动器 |
| CompanyName | PAL |
| FileVersion / ProductVersion | 0.0.1 |
| OriginalFilename | PAL.exe |
| 图标 | 16/32/48/256 四档，Shell 可读取 |

`dist\PAL-win32-x64\` 整个目录拷到别处即可运行（已从临时目录启动验证）。打包后自测：

```powershell
npm run verify:pack
# 复制到临时目录 → 用临时 PACKHUB_HOME + 独立 --user-data-dir 启动 PAL.exe → CDP 断言页面标题 → 关闭并清理
```

注意：exe 没有数字签名（只写资源，不做代码签名），Windows SmartScreen 可能提示；也没有安装器或自动更新，分发方式是绿色目录。

## 前置：PAL CLI

主进程只通过子进程调用 PAL，不自己实现安装与启停。

- 定位顺序：`PAL_BIN` 环境变量 → `PATH` 里的 `pal`（Windows 按 `PATHEXT` 展开；支持 `.exe/.cmd/.bat/.ps1/.js/.cjs/.mjs`）。
- 找不到时报 `pal-missing`，提示装法：在仓库里 `pnpm build:local` 后 `npm i -g dist/local`，或用 `PAL_BIN` 指向 `pal.cmd` / `pal.exe` / `pal.cjs` 的绝对路径。
- 用到的命令：`pal list --json`、`start`、`stop`、`restart`、`update --home`、`remove --yes`、`install`（三种落点）、`adopt`、`health --json`、`start --list-modes --json`、`--version`。
- 所有调用带超时，超时先 `taskkill /T /F` 杀整棵进程树再报 `timeout`：

  | 命令 | 超时 |
  |---|---|
  | list | 10s |
  | start | 90s |
  | stop | 60s |
  | restart | 120s |
  | install / update | 180s |
  | remove / adopt | 120s |
  | health / modes | 30s |
  | version | 10s |

- 同一实例的 start/stop/restart/update/remove 在主进程串行化；动作进行中按钮禁用。
- 非零退出报 `exit` 并解析 stderr 末行 `code: <code>`；`--json` 解析失败报 `parse` 并附前 200 字输出。

## 数据来源

- **实例**：`pal list --json` 的 `{ instances, broken }`；保留后端状态 `installing/installed/running/stopped/broken/failed`，未知状态显示“状态未知”。`installing` 不再显示成“启动失败”；`lastError/lastExit` 显示在行内摘要与详情“最近失败”。
- **健康**：`pal health <name> --json`。CLI 实际返回数组，主进程收成单个对象；`checks` 含 `status` 项（failed/broken → fail），界面给“通过 / N 项留意 / N 项失败”的结论，原始 JSON 折叠。
- **启动方式**：`pal start <name> --list-modes --json`；详情里按宿主可用模式选择，启动时传 `--mode`。
- **记录**：实例根下的 `instance.json`（配置）与 `runtime.json`（运行态），只读展示记录字段、端口、`lastExit` 等；不直接改写记录。
- **日志**：实例根的 `logs/start.log`，详情 sheet 只读尾部 200 行；显示前按 CLI 同一套规则脱敏（Bearer、token/secret/password、query 凭据、用户目录与用户名），磁盘原文不改。设置页“打开日志目录”走 `revealLogs()`。
- **数据目录**（设置页显示完整决策链）：`PACKHUB_HOME` → `location.json` 指针（默认 `%LOCALAPPDATA%\PackHub\location.json`，可用 `PACKHUB_LOCATION_FILE` 覆盖，只认绝对路径）→ 便携 `data\`（仅当 `pal.cjs` 同级存在且程序目录可写）→ 默认 `%LOCALAPPDATA%\PackHub`。
- **core**：读数据目录里的 `core.json`，只把 `running / pid / endpoint / reason` 交给渲染进程；token 永远不进渲染进程。core.json 不存在是常态。
- **项目扫描**：选目录后按 2 层深只读扫描 `instance.json` / `packhub.yaml` / `.packhub\state.json`，跳过 `node_modules`、`.git`、`.hg`、`.svn`、`.packhub`；展示 scan 返回的 name/version/harness/pack 与 problems。
- **宿主**：探测七个宿主的可执行文件与 `--version`（每次 3s 超时）：dsh、claude-code、codex、opencode、workbody（可执行文件 `codebuddy`）、hermes、antigravity（可执行文件 `agy`）；可用 `PAL_DSH_BIN` / `PAL_CLAUDE_BIN` / `PAL_CODEX_BIN` / `PAL_OPENCODE_BIN` / `PAL_WORKBODY_BIN` / `PAL_HERMES_BIN` / `PAL_ANTIGRAVITY_BIN` 覆盖路径。不可用时展示后端 `reason` / `probeError`。

## 六个页面

- **实例**（默认）：清单优先（状态轨 + 对齐列，可切卡片视图）；整行点击打开详情，Enter/Space 同效；搜索/分组/排序；启动/停止/重启；失败行显示原因摘要。
- **安装**（`#/install`）：安装到（PAL 数据目录 / 指定目录 / 项目目录）→ 来源（本地目录 / `.phub` 文件 / registry 名）→ 宿主 → 实例名；输出逐行、离开不丢状态；完成后回执（名称/位置/包/宿主 + 启动/打开目录/再装一个），不自动跳走。
- **整合包**：按已装实例聚合包名/版本/使用实例；点一行到实例页按包过滤；`+N` 可展开；没有 registry 浏览。
- **项目**：选目录 → 扫描 → 按内容分“可安装的整合包 / 已装实例 / 可接管项目”；可“装进这个项目”“接管”“打开目录”；扫描失败不报 0 候选。
- **宿主**：六宿主短名、宿主版本、真实原因；可用宿主“装到这里”直达安装页；探测失败不报 6/6。
- **设置**：外观（跟随系统 / 浅色 / 深色，立即生效并记忆）、数据目录与来源、打开数据/日志目录、版本信息、诊断（core 原因、重启策略统计、解析链）。

## 详情与生命周期

- 详情是右侧 sheet：概览、最近失败、健康结论、启动日志 200 行、底部 打开页面 / 启动停止 / 更多（重启 / 更新 / 移除 / 打开目录）。
- 更新：`pal update --home <name>`；运行中先停止；确认后执行，结果显示在 sheet。
- 移除：`pal remove <name> --yes`；运行中先停止；确认文案区分 PAL 数据目录（整根删除）与指定目录（只摘记录，目录保留）。
- 启动方式：未启动实例可从宿主可用模式中选择；运行中只读显示上次启动模式。

## 错误码

所有 IPC 失败统一为 `{ code, message, hint?, output? }`；`output` 是完整输出（≤4MB），只用于“完整输出”区。界面按 `code` 给下一步：

| code | 含义 / 下一步 |
|---|---|
| `pal-missing` | 找不到 `pal`；按提示安装或用 `PAL_BIN` 指定 |
| `timeout` | CLI 超时（已杀进程树）；看日志/重试 |
| `parse` | `--json` 输出不是 JSON，或形状不对 |
| `exit` | PAL 非零退出；message 带结论与输出片段 |
| `spawn` | 子进程起不来（如 `.cmd` 垫片 EINVAL） |
| `invalid-input` | 参数不合法 |
| `not-found` / `unknown-instance` | 实例被删/改名；刷新 |
| `already-running` | 已在跑；刷新，按钮变停止 |
| `not-running` | 没在跑；刷新，按钮变启动 |
| `port-in-use` | 端口被占；换端口/停占用者 |
| `harness-missing` | 宿主缺失；去宿主页 |
| `record-corrupt` | 记录损坏；打开目录 |
| `busy` | 另一个操作进行中；等它结束 |
| `no-log` | 实例还没有 `logs/start.log` |
| `forbidden` | 非本地渲染页调用 IPC |
| `internal` | 其它未归一错误 |

## 已知限制

- exe 未签名，也没有安装器/自动更新；分发是绿色目录。
- 必须本机有 PAL CLI；界面不能代替安装 PAL，只能给出 `pal-missing` 提示。
- 项目页可以“装进这个项目/接管/打开目录”，但没有备份/恢复/克隆/迁移/导出/导入的界面入口（CLI 有），本轮不做。
- 整合包页只聚合已装实例的包，不浏览/搜索 registry；安装页会列本机已配置的仓库名，方便按名字安装，但不浏览仓库里的包。
- 自动重启由实例自己的 `instance.json` 决定，设置页只展示统计，不提供开关。
- 日志只读当前 `start.log` 尾部 200 行，不读轮转历史；core 状态只读，不能在界面里启停 core。
- 安装没有取消：后端没有取消协议；本轮提供进度、状态保持与失败重试。
- 打包不做 asar，`resources\app` 是明文目录（便于排查，不是防篡改形态）。
- `locales` 未裁剪（约 48 MiB，55 个 `.pak`）：需要更小的分发体积可以只保留 `zh-CN.pak` / `en-US.pak`，但当前打包脚本不做裁剪。
- 应用图标（exe / 任务栏 / 快捷方式）由 `build\make-icon.ps1` 程序化生成：墨色圆角方块 + 三条状态轨，与界面标题栏的品牌标记同一形状、同一比例（16px 下仍是三条可辨的线）。
- 如果启动环境里带着 `ELECTRON_RUN_AS_NODE=1`（部分 Electron 宿主会设），`PAL.exe` 会被当成 Node 解释器启动而不是开窗口；启动前清掉这个环境变量即可（`npm run verify:pack` 已处理）。
- 用 `--remote-debugging-port` 启动的实例，可被同机进程通过 CDP 执行任意页面 JS、调用 `window.pal` 的动作（`start` / `install` / `openPath` 等）。这是 Electron 调试端口的固有风险，不是实现缺陷；正常分发不要带这个参数启动。
- CSP 在 `default-src 'self'`、`script-src 'self'` 之外放开了 `style-src 'unsafe-inline'`（shadow DOM 内联样式需要）和 `img-src data:`（内联图需要）；没有放开 `unsafe-eval`。

## 开发自测

```powershell
npm run check:syntax                                      # node --check 全部 .js/.mjs
node --test test/unit                                     # 单元测试
node tools/gate.mjs                                       # CDP 质量门（需要真实 PAL 与 fixture）
npm run verify:pack                                       # 打包产物冒烟
```

`node tools/gate.mjs --exe` 可直接对 `dist\PAL-win32-x64\PAL.exe` 跑同一套门（会从临时 `PACKHUB_HOME` 起一个真实实例）。

`node tools/gate.mjs` 在 v3 覆盖：preload 契约、首页真实实例、五分区真实数据、启停 IPC、菜单/焦点/IME、溢出/对比度、单实例、外链、console 清洁，以及 v3 新增的行点击详情、失败原因、健康结论、包筛选、安装落点参数。

## 目录

```text
main.js                 主进程：单实例、无边框窗口、IPC 白名单、导航/外链策略
preload.js              contextBridge 暴露 window.pal（CONTRACT §4）
services/               pal / records / hosts / dataHome / core / scan / logs
renderer/               原生 ES modules：路由、六个页面、组件（tile/icon/sheet）、仪器样式
test/                   单元测试（test/unit）与 test/README.md
tools/                  CDP 客户端 cdp.mjs 与质量门 gate.mjs
docs/                   设计系统 design-system.md、独立复核报告
build/check-syntax.mjs  全部 .js/.mjs 的 node --check 入口
build/make-icon.ps1     生成 icon.ico（16/32/48/256）与 icon.png
build/patch-exe.ps1     写 exe 版本资源与图标（Win32 UpdateResource）
build/verify-pack.mjs   打包产物 CDP 冒烟
pack.ps1                npm run pack 的实现
```

