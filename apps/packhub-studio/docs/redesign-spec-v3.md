# Packhub Studio v3 · 实现规格

Status: 实现合约。方向来自 [design-review-v3.md](design-review-v3.md)。v2 的契约 [redesign-spec.md](redesign-spec.md) 只在没被这里改写的地方继续有效。

一句话：**包是一个正在排练的作品，不是一份等待审批的材料。** 屏幕的中心是「它会怎么做」，不是「它是否合规」。

## 0. 不可协商

- 纯静态、零依赖、`file://` 直接打开可用；不能用 ES module，用 classic script。
- 三种姿态：**写 / 排练 / 交**。包的表头从头到尾不换形状；三个姿态是同一张桌子的三种模式，不是三个产品。
- 作者只拥有内容与命名；版本、证据、索引、信任由引擎 / registry 拥有。Studio 调引擎、显示判决，不自己造第二份 verify。
- 不静默丢数据；删除带改动的资源、恢复上游原文、交出，都要确认。
- 不出现死控件、占位文案、假承诺。演示数据可以假，决定不能假。
- 不用 `div[role=button]`；可点的东西就是 `button` / `a`。
- 输入时不整页重绘；光标、滚动、焦点不能丢。
- 窄窗不是隐藏功能，是重排成一条能走完的路。
- 深浅色、键盘、减少动效、焦点管理、对比度，一次做完。

## 1. 文件与加载顺序

```
app/index.html      Lead
app/app.js          Lead
app/lib.js          Engine（纯逻辑，不碰 DOM）
app/styles.css      Visual
app/icons.js        Visual
app/copy.js         Content
app/data.js         Content
```

`index.html` 末尾按顺序加载（`defer`）：`icons.js` → `copy.js` → `data.js` → `lib.js` → `app.js`。

- `icons.js` 暴露 `window.PH_ICONS` 与 `window.phIcon(name, cls)`。
- `copy.js` 暴露 `window.PH_COPY`。
- `data.js` 暴露 `window.PH_DATA = { catalog, samples, labels }`。
- `lib.js` 暴露 `window.PH_LIB`，只依赖 `window` 上的数据（允许参数传入），不查询 DOM。
- `app.js` 是一个 IIFE，读上面四者，渲染到 `#app`；浮层用 `#dialogRoot`，toast 用 `#toastRoot`。

## 2. 路由

| hash | 屏幕 |
|---|---|
| `#/` | 作品集（默认） |
| `#/pack/:id` | 工作台 · 写 |
| `#/pack/:id/rehearse` | 工作台 · 排练 |
| `#/pack/:id/handoff` | 工作台 · 交 |
| `#/pack/:id/content/:resourceId` | 内容编辑器 |
| `#/sample/:id` | 只读示例 · 写 |
| `#/sample/:id/rehearse` | 只读示例 · 排练记录 |

- 旧链接重定向：`/proof` → `/rehearse`，`/ship` → `/handoff`，`/write` → 无后缀，`sample/:id/proof` → `sample/:id/rehearse`。
- 路由变化时关闭浮层、滚到顶部、把焦点移到 `main` 或 `h1`（`tabindex="-1"`）。
- 浏览器后退必须可用；不把浮层状态写进路由。
- 找不到的 id：回到作品集，toast 说明。

## 3. 身份与状态

一个包只有一个身份：`title`（作者写的名字）、`slug`（owner/name，作者可改，默认 `you/<title 的 slug>`，重复时加 `-2`）、`version`（semver）。文件名、安装指令、登记记录都从 `slug` + `version` 派生，不能用哈希或随机串。

状态派生（`statusOf`）：

| 状态 | 条件 |
|---|---|
| `handed` 已交 | `submitted` 且 `stateHash` 与当前一致 |
| `dirty` 有未交改动 | `submitted` 且内容或版本变过 |
| `rehearsed` 已排 | 没有 `submitted`，所有目标宿主都有新鲜通过的排练 |
| `stale` 需重排 | 有旧排练，但不新鲜 |
| `draft` 草稿 | 其余 |

- 新鲜：`rehearsal.contentHash === contentHashOf(pack)` 且 `ok`。
- 内容哈希包含身份（slug/title/promise/license）+ 安装内容（hosts + 每个资源的 ref/files/revisions，稳定排序）；`version` 不进内容哈希——交新版本不会让排练失效；改标题/承诺/许可证/内容会。
- `stateHash` 另含 `version`，用于判断「已交后有没有改动」。

## 4. 数据形状（`localStorage` key `packhub.studio.v3`）

```js
{
  id, sample:false, title, slug, promise, version, license: 'MIT',
  createdAt, updatedAt,
  hosts: ['dsh'],
  resources: [{
    instanceId, id, name, type, summary,
    label: '读者简报',                       // 人话名字；没有就用 name
    source: { kind, label, ref, pinned },   // pinned 为空 = 本机资源，没钉版本
    license, files: [{ path, content }],
    provides: [], needs: [],
    revisions: { [path]: { before, after, at } },
    importedAt
  }],
  verify: [{ type: 'command', run: ['node', 'scripts/self-test.mjs'] }], // 可空
  rehearsals: {
    dsh: {
      host: 'dsh', ok: true, ranAt,
      contentHash: 'sha256-…', planHash: 'sha256-…',
      checks: [{ id, type, label, status: 'pass'|'warn'|'fail', detail }],
      outcomes: [{ resource, op, detail }],
      steps: [{ index, title, status: 'pass'|'warn'|'fail', detail }],
      env: { runtime: 'packhub-studio', platform, arch }
    }
  },
  submitted: null | {
    version, summary, at, contentHash, stateHash,
    hosts, installCommands: [{ host, command }],
    fileName, status: 'accepted'
  }
}
```

- 旧 v2 数据：首次启动读 `packhub.studio.v2`，迁移包与资源；旧 `proofs` 转成 `rehearsals` 但标 `legacy:true`（永远不新鲜），并 toast「旧版排练记录已迁移，需要重排」。不能静默丢。
- `data.js` 的 `samples` 用同一形状；`sample:true` 的包不写 `localStorage`，所有写动作换成「复制成我的包」。
- `PH_DATA.labels`：`{ 'content/reader-brief@1': '读者简报', ... }`，给没有提供者、拿不到资源 label 的令牌兜底。

## 5. 派生（`lib.js` 的 API）

```js
window.PH_LIB = {
  sha256Base64(text) -> 'sha256-…',
  tokenInfo(token, labels) -> { token, form, name, label, formLabel },
  showOf(pack, labels) -> {
    hasSkill,
    preamble: [tokenInfo],
    steps: [{ title, tokens: [tokenInfo & { provider, missing }], missing }],
    gaps: [{ token, name, label, consumers: [resourceName], stepIndexes: [] }]
  },
  checksOf(pack, host) -> { ok, checks: [], outcomes: [] },
  contentHashOf(pack), planHashOf(pack, host), stateHashOf(pack),
  packYamlOf(pack, version), verifyJsonOf(pack, rehearsal, version),
  packFilesOf(pack, version, rehearsal) -> [{ path, content }],
  zipOf(files) -> Uint8Array,          // store-only，带 CRC32，UTF-8 文件名
  installCommands(pack, version) -> [{ host, command }],
  artifactName(pack, version) -> '<slug>-<version>.zip'
};
```

### 5.1 走位 `showOf`

- 找第一个 `type === 'skill'` 的资源，读它的 `SKILL.md`（大小写不敏感地以 `skill.md` 结尾）。
- 解析 front matter（`---` 之间）与正文；按 `## ` 切步骤。步骤标题去掉开头的 `1.` / `1、`。
- 每一步收集正文里出现的令牌（正则 `/\b(tool|skill|content|config)\/[a-z][a-z0-9-]*@[1-9][0-9]*/g`）。
- 第一个 `##` 之前的令牌放进 `preamble`。
- 没有 `##` 时，整篇算一步「按技能说明执行」。
- 没有技能资源时 `hasSkill:false`，`steps:[]`，`gaps` 从所有未满足的 `needs` 算。
- 令牌的人话名字：`labels[token]` → 提供者资源的 `label`/`name` → 令牌尾名。
- 一个令牌没有提供者 = 那一步 `missing:true`；`gaps` 去重。

### 5.2 检查 `checksOf`

顺序固定，每项 `{ id, type, label, status, detail }`，`ok = 没有 fail`：

1. `manifest`：标题、承诺、slug、版本、许可证、宿主齐全。
2. `closure`：每个 `needs` 都有提供者；失败详情列出缺的名字。
3. `skill-frontmatter`：每个技能有 `SKILL.md`，front matter 有 `name` 与 `description`。
4. `pinned`：每个资源都有 `source.pinned`；本机资源失败（「本机资源没有固定版本：…」）。这是演示里可达的失败路径。
5. `references`：技能正文引用的令牌都在 `provides` / `needs` 里声明；未声明是 `warn`，不阻断。
6. `layout`：每个资源都有宿主落点；`pass`，详情写目标路径。
7. `command`：`pack.verify` 存在时，每条 `run[0]` 指向的文件在包内存在且以 `#!` 开头；否则 `fail`。示例包应 `pass`（「2 条自检退出码 0」）。
8. `license`：许可证存在；`UNLICENSED` 是 `warn`。

`outcomes`：每个资源一条 `{ resource, op, detail }`，`op` 用真实动作名（`link.skill` / `register.mcp` / `write`），`detail` 是人话落点（「技能 → skills/doc-review」）。

### 5.3 哈希与产物

- `contentHashOf` / `planHashOf` / `stateHashOf` 用 SHA-256，输出 `sha256-` + base64（与 registry 报告同形的编码；口径是 Studio 排练，不是内核 lock/plan）。
- `packYamlOf` 生成真实形状的 `packhub.yaml`：`apiVersion: packhub.dev/v0`、`kind: Pack`、`metadata`、`resources`、可选的 `verify`。
  - 资源 `id` 用 `[a-z][a-z0-9-]*`；`type` 用 schema 的六种；`source` 指向包内文件：技能 `./skills/<id>`，知识/提示词 `./resources/<id>.md`，配置 `./config/<id>`，工具 `./tools/<id>`；MCP 用 `npm:...` + `transport: stdio` + `config`（从资源的 `mcp.json` 读）。
  - 写进去的都是**已合入修订后的内容**。
- `packFilesOf` 生成自包含的包目录：`packhub.yaml` + 资源文件 + `rehearsal.json`。`rehearsal.json` 是**作者端排练记录**，不是 registry 的 verify 报告：`apiVersion: packhub.dev/studio-rehearsal/v0`、`provenance: packhub-studio`、`authoritative: false`、`note`（说明 registry 会重新验证）、`contentHash`（Studio 口径）、`studioPlanHash`、`ok`、`checks`、`outcomes`、`verifiedAt`、`env`。不写 `planHash`——Studio 不复刻内核的计划哈希，registry 收到包后自己生成 `verify.json`。
- `zipOf` 生成可解压的 zip；文件名 `<slug>-<version>.zip`。
- `installCommands`：`pnpm pal install ./<slug>-<version> --host <host>`（解压后的目录）。多宿主每个一行。

## 6. 屏幕

### 6.1 作品集 `#/`

- 顶栏：品牌 + 主题切换；窄窗只留标记。
- Hero：小标签「你的作品集」、大标题「你的包」、一句说明。有包时「新建包」；无包时主操作是「先看一个例子」，空态里再有「从空白开始」。
- **继续**（有包时）：最近修改的那个包一张安静的宽卡：名字、承诺、状态、下一步（继续写 / 去排练 / 去交），整卡可点。
- **你的包**：其余包的行。行：名字 + 承诺；中段是「它会怎么做」的前两步（不是资源 chip）；右侧状态、宿主、最近修改、打开。
- 包少于 4 个：不出现搜索/筛选/排序工具条。4 个及以上：只出现搜索与状态筛选；没有列表/卡片切换，没有计数。
- 示例：两张卡，带注解——「文档验收 · 一个完整的包：4 个资源、2 处改动、dsh 上排过」「写作工作流 · 故意少一个提供者，用来看排练失败」。只读。
- 无包：空态只留一个主操作（先看一个例子），下面直接是示例；不要大块虚线框。
- 页脚：一句「演示数据只保存在这台机器」+「重置演示数据」文字按钮（确认）。
- 新建包浮层：名字、一句话承诺、目标宿主（多选，默认 dsh）；标识按名字派生并显示（`you/<slug>`），可展开改；校验：名字必填、承诺必填、至少一个宿主。输入框用指令式占位符，**不放示例句子**。

### 6.2 工作台 · 表头（三个姿态共用）

```
返回 / 更多
[标题 + 状态]
承诺
标识 · v版本 · 宿主 chips · 最近修改
[ 写 | 排练 | 交 ]           ← 模式切换，aria-current
```

- 表头不出现主操作按钮；每个姿态在自己的位置给一个主操作。
- 状态不只靠颜色；示例包多一个「示例」pill 和只读横幅。
- 1000 以下：模式切换留在表头下方；主操作落到页面底部 `action-bar`（只在 720 以下固定）。

### 6.3 写

```
它会怎么做（走位）
  [准备]  preamble 令牌（如果有）
  1 机械检查      tool/lint@1 → markdownlint
  2 冷读          content/reader-brief@1 → 还没接上
  3 只修阻断项    content/review-rubric@1 → review-rubric
  4 输出
  （缺的步骤就地标「还没接上」，不在别处重复报警）

还差 2 样（仅在有缺口时）
  读者简报 · doc-review 需要它 · [去找一个]
  验收标准 · doc-review 需要它 · [去找一个]

接线（details，默认收起）
  能力 / 谁提供 / 谁需要 / 状态

资源
  [资源卡] 名字 · 类型 · 来源 · 已改 2 处 · [写你的版本]
  空包：「这个包还没有主角」+ 从库/本机/引用三个入口 + 「先看一个例子」

[ 去排练 ]  ← 页面主操作；无资源时是「加第一个资源」
```

- 走位是默认视图；能力表只在「接线」里出现，令牌用等宽小字，人话名字打头。
- 资源卡不常驻「改内容」按钮？保留一个次级「写你的版本」，但只在选中/悬停时显形不行（v2 禁止 hover-only）；保留常驻，但用低权重。
- 检查器：默认「这个包」+「下一步」；选中资源后是资源详情（来源、它给/它需要、你的改动、文件、写你的版本、编辑能力、移除）。
- 没有静态「怎么开始」；指导随状态出现和退休。

### 6.4 排练

```
目标宿主 chips（每个带上次结果：通过 / 没通过 / 没排过）
这场戏：步行走位（上次排练的状态；没排过就是计划）
[ 开始排练 ]  ← 主操作；有资源就能开，缺口不拦，让它在报告里断
运行中：逐条步骤 + 检查，aria-live，可取消；不造假百分比
结果：
  通过了 / 没通过
  装好之后（先给落点）
  检查（类型 / 状态 / 详情）
  记录（details：内容哈希、计划哈希、宿主、时间、环境）
  [再排一次] [回到包] [去交]（所有目标宿主都新鲜通过时）
```

- 删掉固定的五步安装动画；步骤来自这场戏 + 检查。
- 失败必须可达：本机资源没钉版本、技能缺 front matter、引用了未声明的令牌（warn）、`verify` 命令缺文件。
- 失败时先给第一条失败和它断在哪一步；不要只给红叉和计数。
- 内容改动后旧记录 stale，页面说明「内容改过，上次排练不算数」。

### 6.5 交

- 没有所有目标宿主的新鲜通过记录：只显示「还差一场通过的排练」+ 每个宿主的状态 + 去排练；不出现表单。
- 就绪：一张「交给 registry」的表单：
  - 身份：`slug@version`（version 默认 patch +1，可改，semver 校验）
  - 变更说明（必填）
  - 宿主（只读列出已验证的）
  - 许可证（只读展示；改去包信息，改后要重排）
  - [交给 registry] → 确认浮层（版本、宿主、说明）
- 交出去之后（`submitted`）：封面，不是回执：
  - 大标题「已交」+ `slug@version`
  - 「registry 已收 · 在 dsh 上排过」+ 一句承诺
  - 安装指令（每个宿主一行）+ 复制
  - 下载包（zip，自包含的 packhub.yaml + 资源 + rehearsal.json，rehearsal.json 明确不是 registry 的 verify）
  - 证据（details）
  - 已交后再改：状态「有未交改动」，交页允许交新版本。
- 不再生成 `.phub.json`；不再把指纹/文件名当正文。

### 6.6 内容编辑器

- 头部：返回包、资源名/文件路径、改动摘要（`3 处改动`）、`恢复上游原文`（确认）、`看对比` / `继续写`。
- 左侧文件列表（文件名 + 改动点）。
- 宽 ≥ 900：左右两栏，左原文（只读、行号、钉的版本），右你的版本（textarea + 行号 + 改动标记：`+` 新增 / `~` 改动 / 空白未变）。`看对比` 把右栏换成 unified diff（只读），`继续写` 回来。
- 窄窗：segmented 原文 / 你的版本 / 对比。
- 输入即时写入 `revisions[path]`；回到与原文一致时删掉；防抖保存。底栏只说明「自动保存到草稿」。
- 没有改动时，右栏与左栏相同，顶部「未改动」。
- 不提供假语法高亮；行号、等宽、横向滚动、Tab 焦点正常；Esc 不劫持。

## 7. 文案

`copy.js` 是唯一来源；`app.js` 的 `t(key, fallback)` 只兜底。语气：短、具体、第二人称、不解释机制。术语只用一套：

- 姿态：**写 / 排练 / 交**；不再用「立意 / 采集 / 编排 / 试装 / 出厂」。
- 缺口：**还没接上**；不再用「断点」。
- 证据：**排练记录**；细节里才用「内容哈希」「检查」。
- registry：**交 / 已交 / registry 已收**；不再用「发布 / 出厂」。
- 改动：**你的版本 / 改动**；「恢复上游原文」，不用「撤销这份修订」。
- 资源动作：**写你的版本**；不用「改内容」。

禁止「敬请期待」「即将上线」「TODO」「占位」。

## 8. 视觉

- 同一只手，不同的房间：PAL 是仪器，Studio 是工作台。Studio 更安静、更编辑感；状态色只用于状态，强调色只回答「下一步」。
- 一个焦点：包的名字与承诺。机器数据（令牌、哈希、路径）退到第二层；等宽只给标识符。
- 一个状态说一次。缺能力只在走位里断 + 一条清单，不再四处报警。
- 少用线，多用空间；阴影只给浮层；禁止渐变与装饰插画。
- 圆角 6 / 10 / 14；动效 160ms，只做状态变化；`prefers-reduced-motion` 全关。
- 焦点环 2px 强调色、offset 2px，永远可见。
- 组件根类名（Visual 按这个做，Lead 按这个写）：

```
.pack-head .pack-title-row .pack-title .status-pill .promise .pack-meta .modes .mode-tab
.show .show-step .show-step-num .show-step-title .show-step-tokens .show-token .show-token--missing .show-missing
.gap-list .gap-row .gap-name .gap-consumer
.wiring .wiring-row .wiring-token
.resource-list .resource-card .resource-select .resource-name .resource-meta .rev-badge .resource-edit
.inspector .inspector-section .facts .fact .token-list
.rehearsal .rehearsal-head .result-title .outcome-list .outcome-row .check-list .check-row .evidence .evidence-row .rehearsal-actions
.handoff .handoff-form .cover .install-command .handoff-actions
.home .continue-card .pack-row .sample-card .empty
.editor .editor-pane .code .code-edit .gutter .diff-line .editor-mark
.action-bar .task-actions .toast
```

## 9. 交互与可达性

- 原生 `<dialog>`：焦点陷阱、Esc、还焦、`::backdrop`。
- 所有可点元素是 `button` / `a`；图标按钮有 `aria-label`。
- 删除、恢复、交出都要确认；确认框说明后果。
- 模式切换支持左右箭头；`aria-current="page"` 标当前。
- 输入不重绘整页；编辑器输入只更新状态行与标记。
- 清单变化用 `aria-live="polite"` 播报结论。
- 路由切换后焦点落在 `main` / `h1`。
- 对比度：正文 ≥ 4.5:1；12px 次要文字 ≥ 4.5:1；占位符 ≥ 3:1。
- 窄窗不隐藏主操作；底部固定条只在 720 以下。

## 10. 验收

- `file://` 打开无控制台错误、无外部请求。
- 新建 → 从库加入 → 走位出现 → 缺口就地可见 → 排练（通过 / 失败都可达）→ 交 → 刷新后仍在。
- 从本机加入资源 → 排练因「本机资源没有固定版本」失败；补钉版本或换库资源后通过。
- 示例「写作工作流」是失败样本：排练指出缺「团队约定」，不进入交。
- 改内容 → 改动摘要与行号标记 → 看对比 → 恢复上游原文 → 回到未改动。
- 内容改动后旧排练 stale，交被阻止；已交后再改显示「有未交改动」。
- 交出的 zip 解压后用 `pnpm packhub plan <目录>` 能解析；`rehearsal.json` 的 contentHash 可复算，且明确标 `authoritative:false`。
- 只读示例不能改；复制后可改，副本不带示例身份。
- 1440×900、1100×720、390×844 三档：无横向滚动，主操作可达。
- 深浅色、键盘走完主流程、对话框焦点不逃逸、reduced motion 生效。
- `node --check` 全部 js；`node --test` 或 vitest 的 lib 用例通过。

## 11. 分工

| 文件 | 所有者 | 不碰 |
|---|---|---|
| `app/index.html`、`app/app.js`、`README.md` | Lead | — |
| `app/lib.js`、`test/lib.test.ts`（或 `test/lib.test.mjs`） | Engine | 其他 app 文件 |
| `app/styles.css`、`app/icons.js` | Visual | index/app/lib/copy/data |
| `app/copy.js`、`app/data.js` | Content | index/app/lib/styles/icons |
| `tmp/studio-qa/**`、`shots/**` | QA | 所有 app 代码 |
| `docs/redesign-spec-v3.md`、`docs/design-review-v3.md` | Lead | — |
