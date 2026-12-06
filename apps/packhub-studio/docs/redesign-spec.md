# Packhub Studio v3 · 实现规格

Status: 实现合约。所有参与者的产出必须符合这份文件；缺什么先改这里，再改代码。

方向来自 [design-review.md](design-review.md) 与 [layout-architecture.md](layout-architecture.md)：**包是对象，不是文件夹；库是草稿，仓库是已发布版本，新建是独立任务。**

## 0. 不可协商

- 纯静态、零依赖、`file://` 直接打开可用。不能用 ES module（file:// 会拦），用 classic script。
- 四个空间：**库 / 仓库 / 新建 / 工作副本**。空间由用户任务决定，不由存储结构决定。
- 屏幕的中心是包：名字、一句承诺、能力解剖、排练状态；文件编辑器是工具，不是默认房间。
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
- `data.js` 暴露 `window.PH_DATA = { catalog, samples, registry }`。
- `app.js` 是一个 IIFE，读上面三者，渲染到 `#main`；浮层用 `#dialogRoot`；toast 用 `#toastRoot`。

## 2. 路由（hash）

| hash | 屏幕 |
|---|---|
| `#/` | 库（默认） |
| `#/new` | 新建包 |
| `#/registry` | 仓库 |
| `#/registry/:owner/:name` | 仓库条目 |
| `#/pack/:id` | 工作副本 |
| `#/pack/:id/content/:resourceId` | 内容编辑器 |
| `#/pack/:id/proof` | 排练 |
| `#/pack/:id/ship` | 发布 / 回执 |
| `#/sample/:id` | 只读示例工作台 |

- 路由变化时关闭浮层、滚到顶部、把焦点移到 `main` 或 `h1`（`tabindex="-1"`）。
- 浏览器后退必须可用；不把浮层状态写进路由。
- 找不到的 id：回到库，toast 说明。

## 3. 屏幕

### 3.1 顶栏

- 左：品牌；**库 / 仓库** 两个空间；右侧 **新建包** + 主题。
- 当前空间有 `is-active`；包/条目/新建在 crumb 里显示上下文，不重复当前空间名。
- 新建包是全局动作，不是库首屏的 hero。

### 3.2 库 `#/`

- 空库：标题「库」、说明、「新建第一个包」一个主操作；不显示管理栏。
- 有包：管理栏（搜索 / 状态筛选 / 宿主筛选 / 排序 / 列表↔卡片）+ 工作副本行；条目菜单：复制 / 导出草稿 / 删除。
- 状态只说草稿侧：草稿 / 已排练 / 已发布 / 有未发布改动；`trust` 不在库里解释。
- 示例 = 只读卡；示例不是你的资产。

### 3.3 新建 `#/new`

- 独立 720 阅读面；字段：owner、name、标题、承诺、可见性（内部/公开）、目标宿主。
- owner 是命名空间；visibility 是发布门禁；两者在创建时可见，不写死 `you`。
- 校验：owner/name 小写连字符；标识不能与库里重复；至少一个宿主。
- 创建后进入空工作副本。

### 3.4 工作副本 `#/pack/:id`

- 标题 + 状态 + 主操作（去排练 / 去发布 / 在仓库里查看）；承诺；宿主 / 可见性 / 版本 / 已发布。
- 主列：能力 / 断点 / 资源；检查器：身份 / 已发布版本 / 上次排练。
- 下一步只推进一步；断点不是阻塞，排练会失败并说明。
- 已发布版本只作为引用；草稿改了要说“有未发布改动”。

### 3.5 排练 `#/pack/:id/proof`

- 选宿主，跑干净安装与检查；通过/没通过都给检查项、落点、指纹与时间。
- 内容改过，旧证据失效；不能拿旧绿去发布。
- 720 以下用 `task-actions` 固定底栏。

### 3.6 发布 `#/pack/:id/ship`

- 缺资源/断点/排练证据时阻止，并说明缺什么。
- 表单：版本、可见性、变更说明；发布目标「本机仓库 · registry/」。
- 版本已存在时拒绝；发布后写 `S.registry`：版本、checks/outcomes、trust、install。
- 回执：install 命令、版本目录、`.phub`、索引更新；主操作「在仓库里查看」，下载是次要动作。

### 3.7 仓库 `#/registry`

- 1120 宽；搜索；条目行：`owner/name`、title、latest、versions、trust、install。
- 条目详情：install、版本列表、证据说明；不提供编辑/删除已发布版本。
- 只显示本机 registry 的判决；远端未接通前不承诺“已推送”。

### 3.8 只读示例

- 可看结构、证据；不能改；复制一份才进入自己的工作区。

## 4. 状态与持久化

- `localStorage` key `packhub.studio.v2`：packs、registry、theme、home 视图/筛选/排序。
- `registry` 种子来自 `data.js` 的 `PH_DATA.registry`；发布追加版本，不覆盖已有版本。
- 草稿状态由 `statusOf` 派生；`shipped` 与 `stateFingerprint` 决定是否有未发布改动。
- 搜索词不持久化；视图/筛选/排序持久化。

## 5. 文案

- 库 / 仓库 / 新建 / 工作副本 / 排练 / 发布；不用「作品集 / 试装 / 出厂」。
- 具体、第二人称；不解释机制；状态不只靠颜色。

## 6. 验收

- `node --check app/app.js`。
- 真实 Chrome `file://` 走通：空库 → 新建 → 工作副本；示例复制 → 排练 → 发布 → 回执 → 仓库条目；版本冲突被拦；刷新持久化。
- 720 无横向滚动；键盘可达；0 console error。
- 截图放 `shots/`；QA 报告放 `tmp/studio-qa/`。
