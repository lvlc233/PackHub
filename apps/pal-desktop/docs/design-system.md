# PAL Desktop 设计系统 v3 ·「仪器」

> 这份文件是视觉与结构合约。所有页面、组件、样式只能实现这里的类名与结构；缺什么先在这里加，再改代码。
> 主张：PAL 是**仪器**（instrument），不是器物。中性面、单一强调色跟随系统、状态是唯一的颜色故事。
> v3 相对 v2：状态词表对齐后端、失败与健康有落点、页面按任务重做（项目/宿主/整合包不再只读）、安装三种落点、详情承担生命周期、删除默认模式死设置。

---

## 0. 硬不变量（不许破）

| 钩子 | 位置 |
|---|---|
| 路由 `#/instances` `#/install` `#/packs` `#/projects` `#/hosts` `#/settings` | app.js |
| 五个页面根 `<section class="page" data-page="…">` + 安装页 | pages/*.js |
| `[data-testid="instance-card"]` 带 `data-status`（running/starting/stopping/stopped/installing/broken/unknown/failed） | card.js |
| `[data-testid="instance-more"|"instance-menu"|"instance-start"|"instance-stop"|"instance-restart"|"instance-search"]` | card.js、instances.js |
| `#instanceList`、`[data-testid="instances-empty"|"pal-missing"|"instances-error"]` | instances.js |
| 详情 `[data-testid="detail-modal"]`、`modal-close`、`detail-overview`、`detail-failure`、`detail-health`、`detail-health-conclusion`、`detail-log`、`detail-update`、`detail-remove`、`detail-mode` | detail.js |
| 安装 `install-form/target/source/source-kind/host/name/pick/submit/output/receipt/error` | installFlow.js |
| 整合包 `pack-row`（data-pack）、`packs-loading` | packs.js |
| 项目 `project-candidate`（data-kind）、`projects-loading` | projects.js |
| 宿主 `.host-card[data-host]` × 7（含「桌面入口」来源行）、`hosts-loading`、`hosts-loading-note`、`host-install` | hosts.js（数据来自 `pal hosts --json`） |
| 弹层在 `#modalRoot` 内、`role="dialog"` `aria-modal="true"`、焦点陷阱/Esc/还焦 | app.js |
| 正文对比度 ≥4.5，次要 ≥3，字号 ≥12px；1440×900 与 1080×720 无横向溢出 | styles.css |

禁止出现：`还没接`、`占位`、`敬请期待`、`即将上线`、`coming soon`、`尚未实现`、`TODO`、`FIXME`、页面内联 `style="…"`。

---

## 1. Token

```css
:root{
  /* 面 */
  --bg:#f6f6f7; --surface:#ffffff; --surface-2:#f0f0f2; --surface-3:#e8e8ea;
  --line:#e2e2e5; --line-strong:#c9c9cf;
  /* 字 */
  --text:#1a1a1c; --text-2:#4b4b52; --text-3:#71717a;
  /* 强调（JS 用系统强调色覆盖 --accent） */
  --accent:#0f6cbd; --accent-fg:#fff; --accent-soft:#e7f0fa; --accent-line:#b9d3ee;
  /* 状态（只用于状态） */
  --ok:#1c7a3a; --ok-soft:#e6f3e9; --ok-line:#b9dcc2;
  --warn:#8a5a00; --warn-soft:#fbf0dc; --warn-line:#ead6ad;
  --bad:#b3261e; --bad-soft:#fbe9e7; --bad-line:#e8c2bd;
  /* 焦点 */
  --focus:var(--accent);
  /* 尺寸与节奏（唯一一把尺） */
  --r-xs:4px; --r-sm:6px; --r-md:8px; --r-lg:10px; --r-pill:999px;
  --sp-1:4px; --sp-2:8px; --sp-3:12px; --sp-4:16px; --sp-5:20px; --sp-6:24px; --sp-8:32px;
  --t-fast:100ms; --t-base:160ms; --ease:cubic-bezier(.2,0,0,1);
  /* 字体 */
  --sans:"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif;
  --mono:"Cascadia Mono",Consolas,monospace;
  /* 层级 */
  --titlebar-h:40px; --nav-w:216px; --content-max:1120px;
}
[data-theme="dark"]{
  --bg:#1b1b1d; --surface:#232326; --surface-2:#2a2a2e; --surface-3:#323237;
  --line:#35353a; --line-strong:#4a4a51;
  --text:#f2f2f3; --text-2:#c2c2c8; --text-3:#94949c;
  --accent:#4c9bea; --accent-fg:#0b0b0c; --accent-soft:#1d2a38; --accent-line:#2f4a66;
  --ok:#5fce7f; --ok-soft:#1b2a20; --ok-line:#2e4a36;
  --warn:#e0b25a; --warn-soft:#2a2317; --warn-line:#4a3f28;
  --bad:#f2857a; --bad-soft:#2b1d1c; --bad-line:#4c2f2c;
  --focus:#6db2f2;
}
```

规则：
- 字号只用 5 档：`12 / 13 / 15 / 22 / 28`。正文 13，次要 12，区块标题 15，页面标题 22。
- 字重只用 400 / 500 / 600。中文**不加负字距**。
- 数字（PID/端口/版本/计数）用 `font-variant-numeric: tabular-nums`；路径、ID、日志用 `--mono`。
- 行高：正文 1.5，标题 1.3，行式列表 1.4。
- 圆角只用 4/6/8/10/999；按钮 6，输入 6，行/卡 8，浮层 10，药丸 999。
- 阴影只给浮层；边框只有 1px `--line`；禁止渐变与装饰插画。
- 身份 tint（monogram 底色）允许六档低饱和色相区分宿主；不得占用强调色/状态色，暗色同样成立。

---

## 2. 外壳

```html
<body>
  <header class="titlebar">…<span class="titlebar-name">PAL</span>…</header>
  <div class="shell"><pal-dock id="dock" aria-label="主导航"></pal-dock><main class="stage" id="stage"></main></div>
  <div id="modalRoot"></div>
  <div id="toastRoot" class="toast-root"></div>
</body>
```

- `.shell`：左 nav 216px + 内容；窄窗 <1080 收成 64px 图标 + title/aria-label。
- 内容 `max-width:1120px`，左对齐；页面标题只放 h1 + 右侧事实，**不放解释性副标**。
- 一级导航：**实例 / 安装 / 整合包 / 项目 / 宿主 / 设置**；每页至少一个写动作。
- 选中态只由 `aria-current="page"` 驱动（底色 + 左 3px 强调条）；焦点环内偏移，不与选中条叠两层。

---

## 3. 组件

### 3.1 图标

单一 20 网格、`stroke:currentColor`、`stroke-width:1.5`、`fill:none`、圆角连接；一个概念一个图标。外壳品牌/窗口按钮可用自己的网格（系统字形），但不得复制概念图标。

### 3.2 身份标记 `monogram`

- 首字母：dsh→DS、claude-code→CC、codex→CX、opencode→OC、workbody→WB、hermes→HM、antigravity→AG；未知取前两字符，空→`?`。
- 确定性、不联网、不随机；尺寸 sm=20 / md=24 / lg=32。
- 七宿主七档低饱和 tint；同一宿主在列表、详情、宿主页颜色一致。

### 3.3 按钮（四种）

`.btn` 默认 / `.btn--primary` 当前视图唯一主操作 / `.btn--danger` 破坏性 / `.btn--quiet` 行内。高 32、圆角 6、字号 13；`.btn--sm` 高 28 字 12。主按钮一屏一个（实例页“安装”、安装页“开始安装”；设置页无主按钮）。disabled `opacity:.55`，title 说原因。

### 3.4 状态 `.status-pill`

后端状态 → 唯一翻译（`state.js statusView`）：

| 后端 | 标签 | tone | data-status |
|---|---|---|---|
| installing | 安装中 | warn | installing |
| installed | 未启动 | idle | stopped |
| stopped | 已停止 | idle | stopped |
| running | 运行中 | ok | running |
| failed | 启动失败 | bad | failed |
| broken | 记录损坏 | bad | broken |
| 其它 | 状态未知 | idle | unknown |

`starting/stopping` 只做 pending（正在启动…/正在停止…），不改 data-status。失败行名称下必须有 `row-reason`（lastError 摘要）。

### 3.5 元数据 `.chip`

只放可枚举短值（版本、数量、模式、路径）；同一屏同一种信息只出现一次；版本必须能看出属于谁（包版本带“包”上下文，宿主版本只在宿主字段）。

### 3.6 空态 `.empty`

图标 + 标题 + 一句说明 + **最多一个动作**；无边框、无虚线、无背景。若页头/工具栏已有主操作，空态用次级 `.btn`；否则可用 `.btn--primary`。空态不得与错误态/损坏记录块同时叠加。

### 3.7 菜单

浮层：surface + 1px 线 + 圆角 10 + 阴影；默认按钮下方，放不下翻上方，绝不进页头；右对齐并夹在视口内；打开时焦点第一项（键盘）或不抢焦点（鼠标）；Esc/点空白/Tab 出去关闭并还焦。

### 3.8 详情 sheet

- 右侧 480px（窄窗 min(480px,100vw)），从标题栏下沿开始；遮罩 `rgba(0,0,0,.3)` / 暗色 `.55`，无模糊。
- 无入场动画；焦点陷阱、Esc、关闭还焦；头部唯一关闭入口。
- 分区：概览 / 最近失败（无则不出现）/ 健康检查（结论 + 失败项 + 原始 JSON 折叠）/ 启动日志（200 行、刷新、打开文件）。
- 底部：打开页面 / 启动停止 / 更多（重启、更新、移除、打开目录）；确认类操作在 sheet 内处理，不跳走。
- 长值（根目录/URL）单行，打开按钮不掉行。

### 3.9 Toast

surface + 1px 线 + 阴影，右下 16，最多 3 条，12px；成功/失败只靠左侧 3px 色条与图标；不装 stderr 全文。

### 3.10 品牌标记与应用图标

标题栏 14px 内联标记（墨色圆角方块 + 三条状态轨）；应用图标同一形状；`build/make-icon.ps1` 只依赖 System.Drawing，打包时校验 16/32/48/256。

---

## 4. 页面

### 4.1 实例（默认清单）

- 页头 h1 + 右侧事实：`N 个运行中 · 共 M 个`；筛选时 `命中 K / 共 M`。
- 工具栏：搜索（有内容显示 ×、Esc 清空）/ 分组 / 视图 / **安装**（唯一主按钮）。
- 清单行：身份 tile + 名称（+失败原因行）/ 宿主·包版本 / 状态 / PID / 端口 / 启动停止 / 更多；整行可点打开详情（鼠标 + Tab/Enter），行内按钮 stopPropagation。
- 排序：running → installing → starting → stopping → failed → broken → installed/stopped；同级按名称。
- 卡片视图：auto-fill minmax(260px,1fr)，卡片只有 tile + 名称 + 宿主/包版本 + 状态 + 动作，信息不多于清单行。
- 损坏记录单独区块：原因 + 打开目录（本轮不提供删除）。

### 4.2 安装

- 安装到：PAL 数据目录 / 指定目录 / 项目目录；来源：本地目录 / `.phub` 文件 / registry 名；宿主；实例名（可选）。
- 右侧只留一张“会发生什么”，随选择变化（装到哪/装什么/下一步）；不重复字段提示。
- 安装中：按钮“安装中…” + 禁用；输出逐行；状态跨路由保持；完成后回执（名称/位置/包/宿主 + 启动/打开目录/再装一个），不自动跳走。
- 无可用宿主：禁用提交 + “先到宿主页安装宿主”。

### 4.3 整合包

- 工具栏：`N 个整合包` + 刷新。
- 表：整合包 + 包版本 / 使用它的实例（状态点 + 名字，最多 3，`+N` 展开）。
- 行点击 → 实例页按包过滤；不出现“覆盖 N/M”“使用实例数”。
- 空态：[去安装]。

### 4.4 项目

- 选目录 → 扫描 → 三列按内容：可安装的整合包 / 已装实例 / 可接管项目。
- 候选显示 name/version/harness/pack 摘要；动作 装进这个项目 / 接管 / 打开目录。
- 扫描失败只显示错误与重试，不显示 0 候选；problems 逐条列出。

### 4.5 宿主

- 六卡短名（DSH/Claude Code/Codex/OpenCode/Workbody/Hermes）、宿主版本、真实原因/probeError；可用 [装到这里]，不可用 [重新探测]。
- 探测中动作禁用、按钮“探测中…”；探测失败显示“探测失败”，不显示 6/6。

### 4.6 设置

- 外观（跟随系统/浅色/深色；即时生效并记忆；radio 组，方向键切换，重画后还焦）。
- 数据与日志：当前目录 + 来源人话 + 打开目录/日志；失败 toast。
- 关于：应用/PAL/Electron 版本。
- 诊断（折叠）：core 状态 + 原因 + 端点、重启策略按 never/on-failure 统计、数据目录解析链。
- 不提供“默认启动模式”（由详情页启动方式取代）。

---

## 5. 交互与文案

- 动作名（data-action）：navigate / refresh / open-install / filter-by-pack / install-to-host / install-project / adopt-candidate / start / stop / restart / detail-update / detail-remove / detail-refresh-health / detail-refresh-log / detail-set-mode / open-path / open-external / set-theme / 安装相关。
- 文案：中文；专有名词保留原文（DSH / Claude Code / Codex / OpenCode / Workbody / Hermes / Web / App / PID / URL）；**不写机制词**（PATH、location 指针、core.json、managed/attached 裸词）。
- 一个动作一个动词（安装/启动/停止/重启/打开/更新/移除/接管）；宿主名只用 §4.5 短名。
- 页头不解释自己；空态给一句邀请；失败给原因 + 下一步；toast 只放结论。
- 动效：hover 100ms、状态变化 160ms、sheet 无入场；`prefers-reduced-motion:reduce` 全关。

---

## 6. 验收（全绿才算完）

1. `node build/check-syntax.mjs`。
2. `node --test test/unit`。
3. `node tools/gate.mjs`：14 项基础 + 行点击详情、失败原因、健康结论、包筛选、安装落点参数。
4. 真实 PAL E2E：安装 → 实例 → 行点详情 → 失败原因 → 健康结论 → 包筛选 → 深浅/720 → 移除；截图留档。
5. 截图：1440×900 光/暗、1100×642、720×560；六页 + 详情 + 安装回执。
6. 静态检查：无内联样式、无假承诺文案、无占位词、无死类。
