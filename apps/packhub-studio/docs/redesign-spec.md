# Packhub Studio v2 · 实现规格

> v2 历史。v3 见 [redesign-spec-v3.md](redesign-spec-v3.md)。

Status: 实现合约。所有参与者的产出必须符合这份文件；缺什么先改这里，再改代码。

方向来自 [design-review.md](design-review.md)：**包是对象，不是文件夹；作者看的是「这个包会成为什么」，不是「这个文件长什么样」。**

## 0. 不可协商

- 纯静态、零依赖、`file://` 直接打开可用。不能用 ES module（file:// 会拦），用 classic script。
- 生产者端的四个时刻：**立意 → 采集 → 编排 → 试装/出厂**。
- 屏幕的中心是包：名字、一句承诺、能力解剖、验证状态；文件编辑器是工具，不是默认房间。
- 不静默丢数据；删除带修订的资源必须确认。
- 不出现死控件、占位文案、假承诺。演示数据可以假，决定不能假。
- 不用 `div[role=button]`；可点的东西就是 `button` / `a`。
- 输入时不整页重绘；光标、滚动、焦点不能丢。
- 窄窗不是隐藏功能，是重排成一条能走完的路。
- 深浅色、键盘、减少动效、焦点管理、对比度，一次做完。

## 1. 文件与加载顺序

```
app/index.html      Lead
app/app.js          Lead
app/styles.css      Visual
app/icons.js        Visual
app/copy.js         Content
app/data.js         Content
```

`index.html` 末尾按顺序加载（`defer`）：

```html
<script src="icons.js" defer></script>
<script src="copy.js" defer></script>
<script src="data.js" defer></script>
<script src="app.js" defer></script>
```

- `icons.js` 暴露 `window.PH_ICONS` 与 `window.phIcon(name, cls)`。
- `copy.js` 暴露 `window.PH_COPY`。
- `data.js` 暴露 `window.PH_DATA = { catalog, samples }`。
- `app.js` 是一个 IIFE，读上面三者，渲染到 `#app`；浮层用 `#dialogRoot`；toast 用 `#toastRoot`。

## 2. 路由（hash）

| hash | 屏幕 |
|---|---|
| `#/` | 作品集（默认） |
| `#/pack/:id` | 工作台 |
| `#/pack/:id/content/:resourceId` | 内容编辑器 |
| `#/pack/:id/proof` | 试装 |
| `#/pack/:id/ship` | 出厂 |
| `#/sample/:id` | 只读示例工作台 |

- 路由变化时关闭浮层、滚到顶部、把焦点移到 `main` 或 `h1`（`tabindex="-1"`）。
- 浏览器后退必须可用；不把浮层状态写进路由。
- 找不到的 id：回到作品集，toast 说明。

## 3. 屏幕

### 3.1 作品集 `#/`

- 顶栏：品牌（组合标记）+ `Packhub Studio`；右侧主题切换。窄窗只留标记。
- Hero：小标签「你的作品集」、大标题「你的包」、一句说明、次按钮「先看一个例子」（滚到示例区）。**有包时** hero 给「新建包」主按钮；**无包时** hero 不再重复主按钮，空态是唯一主操作。
- 作品集管理栏（有包时）：搜索（包名 / 承诺 / 资源 / 宿主）、状态筛选、宿主筛选、排序（最近修改 / 名称 / 状态）、**列表 / 卡片视图切换**；视图与筛选持久化，搜索词不持久化；条目菜单：复制 / 导出草稿 / 删除。
- 「你的包」列表/卡片：按所选排序；条目含名字、承诺、状态 pill（草稿 / 已验证 / 已发布 / 需重新试装 / 有未发布改动）、宿主 chip、最近修改、资源 preview、打开入口与条目菜单。不显示无意义的计数。
- 无包：一个空态（组合标记 + 标题 + 一句邀请 + 一个主按钮「新建第一个包」）。不要用大块虚线框。
- 示例区：标题「示例」+「只读」说明；两张示例卡（文档验收 / 写作工作流），点击进只读工作台。
- 页脚：一句「演示数据只保存在这台机器」+「重置演示数据」文字按钮（确认后清 localStorage 并刷新）。
- 新建包浮层：标题、一句话承诺、目标宿主（多选：dsh / claude-code / codex / opencode，默认 dsh）。校验：标题必填、承诺必填、至少一个宿主。创建后进入空工作台，不塞样例。

### 3.2 工作台 `#/pack/:id`

布局（宽 ≥ 1000）：主列 + 右侧检查器 340px。主列：

```
包头
  面包屑 / 返回
  标题（display）
  承诺（lede）
  状态 pill · 已验证宿主 chips
  [ 去试装 / 去发布 ]  [ 更多 ]
下一步（仅在未完成时出现）
  1 添加资源 · 2 补全能力 · 3 试装 · 4 发布
它由什么组成
  能力
    token + 中文名 + 提供者 chips + 满足/断点
  断点（有才出现）
    「X 需要 token，还没有提供者」[ 去找一个 ]
  资源
    resource cards
```

- 包头主操作由 `nextStep` 决定：无资源 → 「添加资源」；有断点 → 「补全能力」；无新鲜通过证据 → 「去试装」；全部目标宿主通过 → 「去发布」；已发布且内容一致 → 「已发布」+ 下载；已发布且有改动 → 「去发布新版本」。
- 「更多」菜单：编辑包信息、复制一份、导出草稿、删除。删除必须确认；示例包不出现这些动作。
- 资源卡：类型图标 + 名称 + 类型中文 + 来源 kind + 已修订 badge（文字，不只圆点）+ 提供的第一个能力。点击选中检查器；卡内的「改内容」是次级按钮；不出现 hover 才可见的删除。
- 检查器默认：下一步清单 + 包事实（标识、版本、目标宿主、许可证、最近修改）+「编辑包信息」。
- 检查器选中资源：来源与钉版本、提供的能力、需要的能力（满足/断点）、你的修订（文件 + 行数 + 对比/撤销）、文件列表、`改内容` 主按钮、`从包里移除`（确认）。
- 空包：主列是一块安静的引导：「这个包还没有内容」+ 三个入口（从库 / 从本机 / 一个引用）。不是空白页。
- 1000px 以下：检查器变成从右侧/底部打开的 `dialog`；资源卡点击打开「资源详情」；包级「下一步」在包头下方保留。任何入口不能消失。
- 720px 以下：单列；主操作固定在底部条；标题缩小。

### 3.3 只读示例 `#/sample/:id`

- 与工作台同构，但包头下多一条横幅：「示例包 · 只读。复制一份，就能改。」+「复制成我的包」。
- 所有编辑、导入、试装、发布动作禁用或替换为「复制后可…」；不写 localStorage。
- 文档验收示例有一个新鲜通过的 dsh 证明，可以直接看证据（只读展示）。
- 写作工作流示例故意有一处断点，用来看「断点」长什么样。

### 3.4 添加资源浮层

三个来源，segmented control（`aria-pressed`，方向键可切）：

1. **从库**：搜索 + 类型筛选（全部 / 技能 / 工具服务 / 参考资料 / 提示词 / 命令行工具）。列表行：图标、名字、一句摘要、类型、提供的第一个能力、钉版本。点一行进入详情，不直接加入。
2. **从本机**：真实的 `<input type="file" multiple>` 与 `<input type="file" webkitdirectory>`。读文件内容（`file.text()`），推断类型：
   - 有 `SKILL.md` → skill；根级 `mcp.json` / 含 `transport` 的 JSON → mcp；`.md` 且名为 prompt → prompt；其余 `.md` → knowledge；`.mjs`/`.js`/`.sh` → tool2。
   推断结果可改（类型下拉）。名称默认取文件夹名/文件名，可改。没有文件时展示选择入口与一句说明，不塞假文件。
3. **一个引用**：输入 `npm:@scope/name@1.2.3` / `github:owner/repo/path@commit` / `https://…`；「解析」只在库里有同 ref 时命中，否则明确说「演示环境只解析示例引用」，给出可点的示例 ref。不假装联网。

详情步骤（三种来源共用）：这是什么（类型可改）、它给 agent 的、它需要的、会带进的文件、许可证、钉在哪个版本。若 needs 里有能力在包里没有提供者，当场提示「加入后会有 1 处断点」。主按钮「加入这个包」；已在包里则禁用并说明。

加入后：关闭浮层、选中新资源、若产生断点 toast 说明；不整页重绘（由 app.js 处理）。

### 3.5 内容编辑器 `#/pack/:id/content/:resourceId`

- 左侧：这个资源的文件列表（文件名 + 修订点）；点切换文件，焦点与滚动不丢。
- 宽 ≥ 900：左右两栏。左「上游原文」（只读、带行号、顶部说明钉在哪个版本）；右「你的版本」（可编辑 textarea + 行号）。顶部：返回、资源名 / 文件路径、`撤销这份修订`（有修订时）。
- 窄窗：segmented「原文 / 你的版本 / 对比」。对比是 unified diff（`+`/`-` + 语义色 + 行号）。
- 输入即时写入 `revisions[path]`；回到与原文完全一致时删掉修订；防抖保存。底部一行状态只说明「自动保存到草稿」，不重复解释 overlay。
- 没有修订时，右栏与左栏相同，顶部显示「未改动」。
- 不提供假语法高亮；行号、等宽、横向滚动、Tab 焦点正常即可。Esc 不劫持。

### 3.6 试装 `#/pack/:id/proof`

- 包头：返回、标题「试装」、一句「在干净目录里装一遍，再逐项检查。」目标宿主 chips（来自包的目标宿主）。
- 阻止条件（按钮禁用并说明）：
  - 没有资源 → 「先添加资源」
  - 有断点 → 「先补 1 处能力断点」+ 回工作台
  - 示例包 → 「复制后可试装」
- 开始前：列出会发生什么（解析清单 / 取回资源 / 按宿主落点写入 / 注册工具服务 / 运行检查），一个主按钮「开始试装」。
- 运行中：步骤逐条出现，`aria-live="polite"`，可取消。不要假百分比；用步骤状态。页面明确写着「演示环境：这一遍按包的数据模拟，不会启动真实宿主」。
- 通过：大标题「通过」+「在 dsh 上装好了」；检查项列表（label / detail / status）；「装好之后」列表（资源 → 落点）；证据块（内容指纹、计划指纹、时间、宿主、检查数）；`下载报告`；动作 `回到包` / `去发布`（全部宿主都通过时）/ `再试一次`。
- 未通过：大标题「没通过」+ 第一条失败原因 + 失败检查；`回到包` / `再试一次` / 删除建议。不要只给一个红叉。
- 每次运行结果写进 `pack.proofs[host]`，带当前内容指纹。内容一改，旧证据算 stale：工作台显示「上次试装后内容改过，需要重新试装」。
- 试装期间离开路由 = 取消；不把后半段结果写回。

### 3.7 出厂 `#/pack/:id/ship`

- 条件：每个目标宿主都有新鲜通过证据。否则显示「还差什么」清单（每项可点回试装），不显示发布按钮。
- 表单：版本（semver，默认 patch +1）、变更说明（必填）、许可证（只读展示；改许可证去包信息，改后要重新试装）、目标（只读列出已验证宿主）。
- 「发布」→ 确认浮层（版本、宿主、变更说明）→ 发布。
- 发布成功 = 回执全屏：大「已发布」、包名 + 版本、已验证宿主、证据摘要、`下载包文件`、`回到包`。回执里不出现文件大小。
- 下载：真实生成 JSON 文件 `<owner>-<name>-<version>.phub.json`，包含 `manifest` / `resources` / `revisions` / `proof` / `exportedAt`；Blob + `<a download>`。界面注明「演示环境：文件保存在本机；正式安装走 pal」。
- 已发布后再改：工作台显示「已发布 0.x.y · 有未发布改动」；出厂页允许发布新版本。
- 内容指纹用同步 FNV-1a 32 位十六进制（`fnv-...`），不冒充 SHA。

## 4. 数据合约

`data.js`：

```js
window.PH_DATA = {
  catalog: [{
    id: 'doc-review',              // 唯一
    name: 'doc-review',
    type: 'skill',                 // skill | mcp | knowledge | prompt | tool2 | config
    summary: '一句人话',
    source: {
      kind: 'github',              // library | local | npm | github | https
      label: 'lvlc233/skill-hub',
      ref:   'github:lvlc233/skill-hub/skills/doc-review@9f2c1ab',
      pinned: '9f2c1ab'
    },
    license: 'MIT',
    files: [{ path: 'SKILL.md', content: '...' }],   // 资源内相对路径
    provides: ['skill/doc-review@1'],
    needs: ['tool/lint@1', 'content/review-rubric@1', 'content/reader-brief@1']
  }],
  samples: [{
    id: 'sample-doc-review',
    sample: true,
    title: '文档验收',
    slug: 'lvlc233/doc-review',
    promise: '在交付前让 agent 自己跑一遍检查，再做一次冷读。',
    version: '0.1.0',
    license: 'MIT',
    hosts: ['dsh'],
    createdAt: '2026-11-22T10:00:00.000Z',
    updatedAt: '2026-11-22T10:00:00.000Z',
    resources: [{
      instanceId: 'r1',
      ...catalogItem,                // 展开
      revisions: { 'SKILL.md': { before: '...', after: '...', at: '...' } } // 可空
    }],
    proofs: {
      dsh: { host: 'dsh', ok: true, ranAt: '...', checks: [{ id, label, status: 'pass', detail }],
             outcomes: [{ resource: 'doc-review', detail: 'skill → skills/doc-review' }] }
    },
    shipped: null
  }]
};
```

运行期生成的包（persist）：

```js
{
  id, sample:false, title, slug, promise, version, license, hosts,
  createdAt, updatedAt,
  resources: [{ instanceId, id, name, type, summary, source, license, files, provides, needs,
                revisions: { [path]: { before, after, at } }, importedAt }],
  proofs: { [host]: { host, ok, ranAt, checks, outcomes } },  // app 补 fingerprint
  shipped: null | { version, summary, at, fingerprint, hosts, fileName }
}
```

派生：

- provider：资源 `provides` 包含 token。
- gap：消费者 `needs` 的 token 没有任何 provider。
- freshness：`fnv(signatureSource(pack)) === proof.fingerprint`。signatureSource 包含身份与承诺（slug / title / promise / license）+ 安装内容（hosts + 每个资源的 source.ref + files + revisions，稳定排序）；`version` 是发布标签，不进证据指纹——发布新版本不会让证据失效；改标题/承诺/许可证/内容会让它失效。发布是否「有未发布改动」另用 stateFingerprint（identity + 内容指纹 + version）判断。
- 状态：`shipped` 且 `stateFingerprint` 一致 → published；`shipped` 但证据已不新鲜 → 需重新试装；`shipped` 有改动但证据仍新鲜 → 有未发布改动；未发布时有任意目标宿主的 `ok && fresh` 证明 → verified；否则 draft。

## 5. 文案

`copy.js` 暴露 `window.PH_COPY`。键可以是扁平的 dotted key（`'home.title'`），也可以是嵌套对象；`app.js` 的 `t()` 两种都认。按屏幕分组。语气：短、具体、第二人称、不解释机制、不请。禁止「敬请期待」「即将上线」「TODO」「占位」。必要 key：

```
app.name, app.tagline
home.eyebrow, home.title, home.lede, home.newPack, home.exampleLink,
home.yourPacks, home.examplesTitle, home.examplesLede, home.emptyTitle,
home.emptyBody, home.emptyCta, home.footer, home.reset, home.resetConfirm
newPack.title, newPack.sub, newPack.name, newPack.nameHint, newPack.promise,
newPack.promiseHint, newPack.hosts, newPack.hostsHint, newPack.submit
workspace.back, workspace.promiseFallback, workspace.compose, workspace.capabilities,
workspace.gaps, workspace.noGaps, workspace.resources, workspace.noResources,
workspace.addResource, workspace.inspector, workspace.next, workspace.nextAdd,
workspace.nextGaps, workspace.nextProof, workspace.nextDone, workspace.verify,
workspace.ship, workspace.more, workspace.settings, workspace.duplicate,
workspace.delete, workspace.deleteConfirm, workspace.sampleBanner, workspace.copySample,
workspace.readOnly, workspace.selectResource, workspace.stale
import.title, import.sub, import.library, import.local, import.ref, import.search,
import.filterAll, import.empty, import.detail, import.files, import.provides,
import.needs, import.noNeeds, import.license, import.pinned, import.add,
import.already, import.localHint, import.pickFolder, import.pickFiles,
import.refHint, import.refExamples, import.resolve, import.resolveFail, import.added
inspector.source, inspector.pinned, inspector.revisions, inspector.noRevisions,
inspector.files, inspector.edit, inspector.remove, inspector.removeConfirm,
inspector.provides, inspector.needs, inspector.gap, inspector.satisfied
editor.back, editor.original, editor.mine, editor.diff, editor.unchanged,
editor.revert, editor.revertConfirm, editor.upstream, editor.yours, editor.saved
proof.title, proof.sub, proof.host, proof.start, proof.running, proof.cancel,
proof.pass, proof.fail, proof.blocked, proof.gaps, proof.noResources, proof.checks,
proof.installed, proof.evidence, proof.fingerprint, proof.copy, proof.copied,
proof.again, proof.back, proof.ship, proof.cancelled
ship.title, ship.sub, ship.blocked, ship.version, ship.summary, ship.summaryPlaceholder,
ship.license, ship.publish, ship.confirmTitle, ship.confirmBody, ship.published,
ship.publishedSub, ship.download, ship.back, ship.dirty, ship.newVersion,
ship.evidence, ship.demoNote
common.cancel, common.close, common.save, common.add, common.remove, common.delete,
common.copy, common.open, common.next, common.retry
```

## 6. 视觉系统

> 布局的专项架构（画布宽度、页面类型、断点契约）见 [layout-architecture.md](layout-architecture.md)；这一节只锁视觉语言。

- 同一只手，不同的房间：PAL 是仪器，Studio 是工作台。共用中性面、单一强调色、状态色；Studio 更安静、更编辑感。
- 字号五档：12 / 13 / 14 / 16 / 28；包标题可用 32。正文 14，次要 13，标签 12。中文不加负字距。
- 颜色：暖中性面；强调色只回答「下一步」；健康色只在验证/断点。状态不能只靠颜色。
- 线只用于分区和输入框；不要每行一条线。阴影只给浮层。禁止渐变与装饰插画。
- 圆角 6 / 10 / 14；按钮 6；卡片 10；浮层 14。
- 动效 160ms；只做状态变化；`prefers-reduced-motion` 全关。
- 焦点环 2px 强调色、offset 2px，永远可见。
- 图标 20 网格、stroke 1.5、圆角连接。品牌标记表达「部件 + 连接」。

## 7. 交互与可达性

- 原生 `<dialog>` 做浮层：焦点陷阱、Esc、还焦、`::backdrop`。不要自己造 trap。
- 所有可点元素是 `button` / `a`；图标按钮必须有 `aria-label`。
- 删除、发布、重置都要确认；确认框说明后果。
- 输入不重绘整页；编辑器输入只更新状态与状态行。
- 清单/列表变化用 `aria-live="polite"` 播报结论，不播报每个字符。
- 路由切换后焦点落在 `main` / `h1`。
- 对比度：正文 ≥ 4.5:1；次要文字 ≥ 4.5:1（12px 也一样）；占位符 ≥ 3:1。
- 键盘：Tab 顺序合理；对话框可用 Esc；segmented 控件支持左右箭头；菜单按钮可 Enter/Space。
- 窄窗不隐藏主操作；底部固定条只在 720 以下出现。
- 测试 id：

```
home, home-empty, new-pack, pack-list, pack-card, sample-card,
workspace, pack-title, promise, status-pill, primary-action,
next-steps, capability-list, capability-row, gap-callout,
resource-list, resource-card, inspector, import-open, import-dialog,
import-source-library, import-source-local, import-source-ref,
import-search, import-item, import-detail, import-add,
editor, editor-original, editor-mine, editor-diff, revision-badge,
revert-revision, verify-start, verify-progress, proof-result,
ship-form, ship-submit, ship-blocked, receipt, download-artifact,
theme-toggle, toast
```

## 8. 验收

- `file://` 打开无控制台错误；无外部请求。
- 新建 → 从库加入 → 断点出现 → 补能力 → 试装通过 → 发布 → 刷新后仍在。
- 从本机选真实文件能进包；类型可改；无文件时不假装导入。
- 改内容 → 修订 badge → 原文/你的版本/对比 → 撤销 → 回到未改动。
- 删除带修订资源会确认；取消不删。
- 内容改动后旧证据变 stale，发布被阻止。
- 只读示例不能改；复制后可改，副本不带示例身份。
- 1440×900、1100×720、720×900 三档：无横向滚动，主操作可达。
- 深浅色、键盘走完主流程、对话框焦点不逃逸。
- `node --check` 全部 js。

## 9. 分工

| 文件 | 所有者 | 不碰 |
|---|---|---|
| `app/index.html`、`app/app.js`、`README.md` | Lead | — |
| `app/styles.css`、`app/icons.js` | Visual | index/app/copy/data |
| `app/copy.js`、`app/data.js` | Content | index/app/styles/icons |
| `tmp/studio-qa/**`、`apps/packhub-studio/shots/**` | QA | 所有 app 代码 |
