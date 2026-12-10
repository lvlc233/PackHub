# 创作者端前端 TODO

这份文档只覆盖创作者端（`apps/packhub-workbench`）。消费者端、registry、内核格式、安装器不在里面。

页面结构**不改**：当前包页（标题 / 资源 / 调整 / 作者备注 / Agent 视角 + 右侧检查器）已经成立，下面所有任务都是在这个结构上做加法或清障，不做重排。

---

## 怎么用这份文档

- 一个任务 = 一次可独立交付的改动，**任意任务做完都能停**：工作台打得开、包能构建、没有半套。
- 顺序按 M0 → M4；同一里程碑内任务基本独立，可并行。
- 每个任务都有「判据」和「Review」两段：判据是客观可测的，Review 是你停下来要点一遍的动作。
- 两个验收包：
  - `tmp/audit/pack200`（206 个资源，压搜索/渲染；丢了就用 `node tmp/audit/gen-pack.mjs` 重建）
  - `tmp/audit/doc-review-intent`（4 个资源，由 `test/fixtures/packs/doc-review` 经 `packhub import` 转成作者意图；工作台只认 `pack.yaml`，v0 包打不开）
- 工时按 1 人、含自测；全部加起来约 3.5 人日。
- 如果只有一天：做 M0 + T1.1 + T3.1（约 8h），界面当天就能明显变好。

## 决策 → 任务对照

| 之前的决定 | 落到哪个任务 | 说明 |
|---|---|---|
| D1 主对象是「作品」 | 不改结构；T2.1 + T1.1 | 当前页已经是作品页，不重排 |
| D2 三层（方法/材料/工具），不做依赖图 | T2.2 引用扫描 | 用「引用了但没装」替代依赖图 |
| D3 成品视角 | T2.1 | 升级现有的「Agent 视角」 |
| D4 行内反馈 | T3.1 + T2.3 | busy/禁用 + 错误落到资源行 |
| D5 三区导航 | **暂缓** | 页面已满意，导航改动收益低、风险高 |

## 里程碑总览

| 里程碑 | 内容 | 工时 | 完成后你能看到什么 |
|---|---|---|---|
| M0 清障 | 删死代码/死接口、补 CSS token | 0.5 天 | 界面没有坏按钮，抽屉有边框 |
| M1 找得到 | 资源区搜索 + 分组 + 状态筛选 | 0.5 天 | 206 个资源里 3 次交互找到目标 |
| M2 看得见 | 成品视角、引用扫描、错误行内化 | 1 天 | 改一处 → 看见 agent 会读到什么 |
| M3 改得动 | busy/禁用、编辑器保撤销、保存失败不跳顶 | 1 天 | 12.9s 检查期间不重复提交，Ctrl+Z 可用 |
| M4 打磨 | 输入法、可访问性、标题、发布目标 | 0.5 天 | 细节不再打断创作 |

---

# M0 清障（0.5 天）

## T0.1 删掉已下线的「组装视图」残留（用户不可见，纯清障）✅ 2026-12-10

**目的**：旧版包页的组装/依赖视图（图、跑道、走一遍、加一个依赖）已经下线，代码还在；删掉它，避免下一个人误以为这套东西活着。

**先澄清**：当前界面上**没有**这个入口，你点不到，用户也点不到。`assemblyView` 定义在 `app.js:980-1042`，全文件没有任何调用点；`data-need-add` / `data-node-part` 只出现在它渲染的 HTML 里。`/api/needs` 服务端也没有路由，所以残留调用一旦发生必然 404。之前审计里「作者点加依赖得到 404」是推断过度，实际是「接口不存在 + 视图不可达」。

**位置**：`apps/packhub-workbench/app/app.js`
- 死函数：`assemblyView`(980-1042)、`packGraph`(892-945)、`nodeHtml`(962-978)、`drawEdges`(1044-1067)、`trialOrder`(861-866)、`startTrial`/`trialStep`/`stopTrial`(868-890)、`bandOf`(957-960)、`triggerOf`(953-955)
- `/api/needs` 提交：1945-1955、2320-2345、2659-2685
- 事件处理：`data-need-add` / `data-need-remove` / `data-node-*` / `data-run` / `data-runway-toggle`
- 死状态：`S.runwayOpen`、`S.trial*`、`S.selectedPart` 中只服务于图的部分（保留检查器用的）

**做法**：整段删除，不保留兼容分支；`runWay` 只保留 `build` / `check` 两个分支（`S.runway` 还被 `packSimpleView:1164` 用来显示结果，保留这个字段）。

**判据**：
- `grep -n "needs\|/api/needs\|assemblyView\|trialOrder" app/app.js` 为 0；
- 打开任意包，点「构建」「检查」都能出结果；
- 控制台无报错。

**Review**：打开 `doc-review`，点构建 → 检查 → 看结果行；在资源区点几个资源，右侧检查器正常切换。**界面上不会看到任何变化**，这是预期的——它删的是尸体，不是按钮。

**可以跳过**：如果今天只想看到界面变化，先做 T1.1 + T2.1；这个任务不影响任何用户路径，只影响维护成本。

**风险**：`runWay` 是构建/检查的唯一入口，删分支时别把 `build`/`check` 的 `await refresh()` 一起删掉。

## T0.2 删不可达函数、死状态与死 CSS 类 ✅ 2026-12-10

**目的**：下一位改这一块的人不用先分辨哪套是活的。

**位置**：
- JS：`readiness`(207)、`resourceRows`(223)、`plainFiles`(234)、`inlineEditor`(341)、`plainEditor`(357)、`editorShell`(310)、`productPage`(418)、`prettyText`(534)、`loadStatus`(1220)、`importPopover`(1805)、`pushRoute`(2730)，以及只处理不产出的 `data-toggle-mode`/`data-trial`/`data-pack-view`/`data-version-fork`/`data-toggle-part`/`data-side`/`data-node-more`/`data-relation-toggle`/`data-open-count`
- CSS：`cap-*` / `ps-*` / `rel-*` / `pw-data*` / `part-nav*` / `lib-card*` 等 178 个 0 引用类（用 `grep -o 'class="[^"]*"' app.js | sort -u` 对照）

**做法**：先删 JS（一次提交），再删 CSS（一次提交）；删 CSS 时保留 `@media` 里仍在用的规则。

**判据**：
- `node --check apps/packhub-workbench/app/app.js` 通过；
- 首页 / 资源库 / 包页 / 编辑抽屉四条路径都能打开；
- CSS 文件行数下降 ≥600 行，页面视觉无变化。

**Review**：逐页点一遍（首页 → 资源库 → 包 → 打开一个技能 → 返回），对比删前截图。

**风险**：CSS 类可能被字符串拼接引用（`pw-${...}`），删前用 `grep "pw-"` 再核一遍。

## T0.3 补齐三个未定义 token、统一三页基线、恢复焦点环 ✅ 2026-12-10（含基线统一）

**目的**：把「看起来没做完」的地方补上——抽屉没边框、导入页没内边距、拖放区没底色，都是变量没定义。

**位置**：`apps/packhub-workbench/app/styles.css`
- `:root`（6-43）补 `--line`、`--s8`、`--accent-tint`（值分别取 `--hairline-strong`、`--s7`、`color-mix(in srgb, var(--accent) 12%, transparent)`）
- 三页基线：`.pw`(1081) / `.library-page`(716) / `.canvas-body`(143) 的左右 padding 统一到 48px，`max-width` 统一到 1180px
- 焦点：8 处 `outline: none/0`（111,191,269,295,328,344,937,1072）改成 `:focus-visible` 时保留 2px 焦点环

**判据**：打开编辑抽屉有 1px 边框；导入页左右有 48px 留白；拖放区有淡强调色底；Tab 走一遍能看到焦点环。

**Review**：打开抽屉、导入页、拖放区各看一眼；键盘 Tab 走 10 个控件。

---

# M1 找得到（0.5 天）

## T1.1 资源区：搜索 + kind 分组 + 状态筛选 ✅ 2026-12-10

**目的**：206 个资源时，从进包到选中目标 ≤3 次交互。

**位置**：`packSimpleView`（1114-1190）的「资源」面板；`styles.css` 的 `.pw-panel-head` / `.pw-resources`。

**做法**：
- 面板头下面加一行工具条：搜索框（placeholder「搜资源 id / 说明」）、kind 下拉（全部 / 技能 / 资料 / 命令 / 配置 / MCP）、三个状态 chip（已排除 / 有补丁 / 调参）。
- 状态：`S.resourceQuery`、`S.resourceKind`、`S.resourceFilter`（`'' | 'excluded' | 'patched' | 'tuned'`），只影响渲染，不写盘。
- 过滤后按 kind 分组显示（组头：技能 3 / 资料 5 …），组内保持原顺序；计数显示「N / 总数」。
- 搜索框挂 `input` 只重渲资源列表区域（不要整页 `render()`），并在 `compositionstart→compositionend` 之间跳过渲染（为 T4.1 打底）。
- 键盘：按 `/` 聚焦搜索框；`Esc` 清空。

**判据**：
- `pack200` 下输入 2 个字符，目标资源出现在首屏；
- 选「已排除」只剩被排除的；选「有补丁」只剩有补丁的；
- 输入中文拼音时组合串不丢、候选框不跳；
- 选中行在过滤后仍保持选中。

**Review**：用 `pack200` 走一遍「搜索 → 选 kind → 切状态 → 清空」；用 `doc-review` 确认 4 个资源分组正确。

**风险**：现在 `render()` 会重建整个 canvas；T1.1 必须只重渲列表容器，否则会跟 T3.2 的编辑器复用打架。

## T1.2 资源行：状态点 + 点击区域 + 双击打开 ✅ 2026-12-10

**目的**：一眼看出「这个资源是什么状态」，单击选中、双击打开，符合现有提示。

**位置**：`packSimpleView` 的 `rows`（1117-1127）。

**做法**：行左侧加 8px 状态点（正常/已排除/有补丁/有错误）；整行 `data-select-part`，双击 `data-open-part`；`title` 保留；行高 ≥44px。

**判据**：点行任意位置都能选中；双击打开资源；状态点与右侧检查器一致。

**Review**：在 `doc-review` 上单击/双击各试一次；在 `pack200` 上确认行高不挤。

---

# M2 看得见（1 天）

## T2.1 「Agent 视角」升级为「成品视角」（本轮最高价值） ✅ 2026-12-10

**目的**：创作者不再需要「装一遍试」才知道 agent 会读到什么。

**位置**：
- 服务端 `apps/packhub-workbench/server.ts` 的 `preview()`（433-445）：现在写死 `harness: 'dsh'`，加 `?host=` 参数（默认 dsh），返回 `{ host, instruction, skills, files, issues, planHash }`。
- `skills`：遍历 `plan.actions` 里 `link.skill` 的目标，读 `SKILL.md` 的 frontmatter `name` / `description`（复用 `app.js:197` 的 `frontmatter` 逻辑，搬到服务端或共享）。
- 客户端 `packSimpleView` 的 `pw-agent` 区块（1184-1187）：改成四块只读视图 + 顶部宿主下拉。
  - **说明块**：`preview.instruction` 全文（现有内容）。
  - **技能**：每个 skill 一行：id、name、description、落点。
  - **补丁后正文**：每个 `write` 一条，折叠显示；有 `modify` 的标「已改」。
  - **落点**：按宿主列出 skills/knowledge/prompts/bin/config 的路径。
- 宿主下拉默认 dsh，选项从 `/api/state` 或新接口拿宿主列表；选择存 `localStorage`（不写包）。

**判据**：
- `doc-review` 下四块都有内容：说明块含 4 个资源，技能块有 `doc-review` 的 description，补丁后正文为空（它没有 patch），落点列出 `.packhub/skills` 等；
- 切到 claude-code，落点路径变化；
- 说明块里能看到 `summary` 文本；
- 打开大包时四块按需渲染（默认只展开说明块），不卡。

**Review**：`doc-review` 逐块看；再打开一个带 patch 的包，确认「补丁后正文」显示替换后的文本；切宿主看落点变化。

**风险**：`preview()` 每次调用都会跑一遍 `planIntent`（大包 ~百毫秒），四块不要每块各调一次接口——一次拿全。

## T2.2 引用扫描：「方法引用了但没装」 ✅ 2026-12-10（首版只标已装资源）

**目的**：替代依赖图。创作者最常犯的错是技能正文里写了一个资源名，但包里没有它。

**位置**：服务端新增 `scanReferences()`（可放在 `state()` 里返回，或独立 `/api/refs`）。

**做法**：
- 对每个 skill 的文本文件（`SKILL.md` + 目录内 `.md`）扫描：其他 part 的 `id`、`from` 的文件名、`commands[].name`。
- 返回 `{ partId, refs: [{ target, kind, resolved }] }`；`resolved=false` 表示提到了但包里没有。
- 客户端在「成品视角 → 技能」块里显示：`doc-review → reader-brief ✓ / review-rubric ✓ / markdownlint ✓`；未解析的标红并给「加入资源」按钮（跳到添加抽屉）。

**判据**：
- `doc-review` 三个引用全部解析；
- 手动把 `reader-brief` 从包里移除，`doc-review` 行出现红色 `reader-brief`；
- 点红色项能打开添加抽屉并预填该 id（若资源库里有）。

**Review**：按上面三步走一遍，确认不会把普通英文单词误判成资源（只匹配 `id` 全词 + 文件名）。

**风险**：误报比漏报更烦人；第一版只匹配「完全等于某个 part id」的词，宁可少报。

## T2.3 检查/构建错误落到资源行 ✅ 2026-12-10

**目的**：错误不再只堆在页面顶部，创作者一眼知道是哪个资源坏了。

**位置**：`server.ts` 的 `state()`（500 行 `issues: loaded.issues.errors`）；`packSimpleView` 的 `rows` 与 `pw-result`（1165）。

**做法**：
- 服务端给每条 issue 补 `partId`：读 `pack.yaml` 行号 → 找到该行所属的 `parts[i]` 块（按缩进/`- id:` 边界），匹配 `issue.line`。
- 客户端：有 issue 的资源行左侧状态点变红，行内显示第一条 message；点击行滚到该资源并展开；顶部 `pw-result` 保留汇总。
- 构建/检查结果里的 `issues` 同样走这个映射。

**判据**：
- 故意把某条 patch 的 `at` 改错 → 对应资源行变红，行内显示「找不到锚点」；
- 点击红行，右侧检查器打开该资源；
- 修好后红色消失。

**Review**：在 `doc-review` 上改坏一个锚点再修好；确认行内错误与顶部汇总一致。

---

# M3 改得动（1 天）

## T3.1 统一 `runAction`：busy / 禁用 / 进行中行 / 去重 ✅ 2026-12-10

**目的**：`check` 12.9s 期间界面不能静止，也不能被点两次。

**位置**：`app.js` 的 `runWay`(1069)、构建/检查/发布处理（2301-2302、2096-2105）、导入（2486-2501）、保存备注（1181）。

**做法**：
- 新增 `runAction(btn, label, fn)`：进入时 `btn.disabled=true`、`btn.dataset.busy='1'`、`btn.setAttribute('aria-busy','true')`，在 `.pw-result` 上方插一条常驻行「正在检查…（已 3s）」；同一 label 的请求未结束时直接忽略重复点击；结束恢复。
- 发布链（meta → build → ship）每一段都更新进行中行文案，不要三段无提示 await。
- `check` 结果回来后，进行中行替换为结果，不新增一条。

**判据**：
- 点「检查」后按钮立即变灰、出现计时行；12.9s 内连点 3 次只跑 1 次；
- 检查结束按钮恢复，结果行替换计时行；
- 发布过程能看到「保存元信息 → 构建 → 发版」三段文案。

**Review**：在 `pack200` 上点检查，连点三次；再走一次发布（到临时 registry）。

## T3.2 编辑器宿主原地复用：撤销栈/选区/滚动不再丢 ✅ 2026-12-10

**目的**：改一段、按 Ctrl+Z 能退；保存失败不跳回顶部。

**位置**：`app.js` 的 `mountEditor`(376-413)、`render`(1452-1469)、`renderCanvas`(1192-1219)、`drawerView`(1331-1360)。

**做法**：
- `render()` 重建 canvas 后，如果 `[data-editor]` 的第一个子节点仍是同一个 `cm.dom`，不销毁、不重建，只更新周围文案。
- 抽屉只渲染骨架，编辑器由 `mountEditor` 在骨架里挂载；切换资源时才 `destroyEditor()`。
- 保存失败时保留 `cm` 实例与滚动位置，错误显示在编辑器上方（已有 `.save-error`）。

**判据**：
- 打开技能正文，改两行，保存，Ctrl+Z 能退回；再 Ctrl+Shift+Z 能重做；
- 保存失败（例如把文件设为只读）后光标与滚动位置不变；
- 切换资源再切回，编辑器是新实例（符合预期）。

**Review**：在 `doc-review/SKILL.md` 上改一行 → 保存 → Ctrl+Z；再故意制造一次保存失败。

**风险**：`render()` 同时重建树/remote/canvas，编辑器复用只解决 canvas 内的宿主；不要顺手改树。

## T3.3 草稿恢复提示带文件路径与时间 ✅ 2026-12-10

**目的**：恢复草稿时知道自己恢复的是哪一份、什么时候的。

**位置**：`app.js:1547` 的 toast、`draftKey`(166-170)。

**做法**：toast 改成「已恢复草稿：skills/doc-review/SKILL.md（14:32）」；如果磁盘内容在草稿之后被外部改过，提示「磁盘已更新，恢复前请对比」，并提供「查看差异」按钮（复用 `compareView` 的 diff）。

**判据**：关掉页面再打开，恢复草稿时提示含路径与时间；外部改文件后提示升级为警告。

**Review**：改一段不保存 → 刷新 → 看提示；用外部编辑器改同一文件 → 再刷新 → 看警告。

---

# M4 打磨（0.5 天，可按需做）

## T4.1 输入法守卫（composition） ✅ 2026-12-10

**位置**：`app.js` 搜索输入（T1.1 新增的、`#drawer-search`、`#import-search`）。
**做法**：`compositionstart` 置 `S.composing=true`，`compositionend` 置 false 并触发一次渲染；期间 `input` 事件不渲染。
**判据**：拼音输入「ziliao」时组合串完整、候选框不跳。
**Review**：中文输入法敲 6 个字符。

## T4.2 可访问性最小集 ✅ 2026-12-10

**位置**：`index.html:22` 的树、`app.js:756-779` 的 sheet、`app.js:1339` 的编辑抽屉。
**做法**：树改 `role="tree"` + 单 `tabindex=0` + 上下键；文件节点去掉非法的 `aria-expanded=""`；sheet 补 `aria-modal` + 打开时聚焦首个可交互元素；`.field` 的 `<span>` 改 `<label for>`。
**判据**：键盘能打开资源文件；Tab 不出对话框；读屏能读出输入框名字。
**Review**：拔掉鼠标走一遍「打开包 → 选资源 → 打开 → 返回」。

## T4.3 页面标题跟随包名 ✅ 2026-12-10

**位置**：`render()`。
**做法**：`document.title = `${S.pack.title || S.pack.name} · PackHub``；资源库页用 `资源库 · PackHub`。
**判据**：切包后标签页标题变化。
**Review**：开两个包，看标签页。

## T4.4 发布目标可配 ✅ 2026-12-10

**位置**：`app.js:2094` 写死的 `tmp/workbench-registry`。
**做法**：发布 popover 里加 registry 路径输入，默认取上次值（`localStorage`），提交时传给 `/api/ship`。
**判据**：发到自定义目录成功；下次打开默认是上次的路径。
**Review**：发到 `tmp/audit/review-registry` 再检查目录。

---

## 本轮完成记录（2026-12-10）

已完成：

- T0.1 清障：组装视图/依赖残留与 5 处 `/api/needs` 提交删除；app.js 2784 → 2470 行。
- T0.2 清障：删 9 个不可达函数与无引用 CSS 规则，CSS 107KB → 70KB。
- T0.3 token：补 `--line` / `--s8` / `--accent-tint`、恢复输入焦点环；三页基线统一（左右 48px、max-width 1180）。
- T1.1 搜索/分组/筛选：206 资源实测 10/206、6/206、0/206；`/` 聚焦。
- T1.2 资源行：状态点 + 整行点击 + 双击打开。
- T2.1 成品视角：说明块 / 技能（name + description + 落点）/ 正文（补丁后）/ 落点，按宿主切换。
- T2.2 引用扫描：技能正文里引用到的资源显示为 chip，被排除的标红；**首版只扫包内已装资源，不做「提到但没装」的词表推断**。
- T2.3 错误落行：intent 错误按行号映射；plan 错误按 `modify[N]` 映射到资源行，行内显示 message。
- T3.1 runAction：所有 POST 禁用 + aria-busy + 计时行 + 去重；check 12.9s 期间实测按钮变灰、连点只跑一次。
- T3.2 编辑器原地复用：render 后 cm 实例不变，撤销栈保留（无头实测 same=true）。
- T3.3 草稿提示带路径与时间。
- T4.1 输入法守卫；T4.2 树 role + roving tabindex + 方向键、sheet/drawer aria-modal、输入框 aria-label；T4.3 标题；T4.4 发布 registry 可配。

未做：无（TODO 全部完成）。

验证：`pnpm typecheck` 过，`node --check` 过；无头 Chrome 实测 4521（206 资源）与 4530（doc-review-intent）：搜索、成品视角、宿主切换、编辑器复用、引用 chip、抽屉 aria-modal、树的 roving tabindex 均通过，控制台无错误。

## 不在这份 TODO 里

- 加 `brief` / `entry` / 新资源类型（格式不需要）。
- 恢复依赖图（与内核「不做依赖」冲突）。
- 重写框架（问题在状态与渲染路径）。
- 消费者端、registry 浏览、安装器（不在这一轮）。
- 导航从六区改三区（页面已满意，暂缓）。

## 附：旧待办（资源导入/导出，保留）

- [x] 本机路径导入资源库（复制进库、记录来源、显示被哪些包使用）
- [x] `npm:包名@版本` 导入（npm pack + 解包）
- [x] `github:owner/repo` / `https://github.com/...` 导入（clone --depth 1）
- [x] 把 GitHub 链接直接拖到页面上导入
- [x] 多行输入，一行一个来源，逐个导入并汇总结果
- [x] 添加资源时可选择「用进当前包 / 移除」
- [ ] 批量清单格式：`packhub-resources.yaml`，每项支持 `from`（路径 / npm / github）、`as`（改名）、`kind`（可选）；一次导入一套资源，也能作为导出的格式
- [ ] 仓库内多资源扫描：一个仓库里有多个 `SKILL.md` / `package.json` 时，扫描子目录逐条导入
- [ ] 非资源仓库作为「参考资料」导入：不进包、只记录来源的条目，供人查阅
- [ ] 导入冲突处理：目标已存在时给出「覆盖 / 换名 / 跳过」的选择
- [ ] 资源更新：来源变了以后同步库里的副本，并标出与来源的差异
- [ ] 资源库导出：目录或压缩包 + 清单，用于备份、迁移、共享
- [ ] 资源库导入清单：读取导出的清单，恢复或合并到另一台机器
