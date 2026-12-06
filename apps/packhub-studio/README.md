# Packhub Studio · 生产者端

一个包 = **它给 agent 的能力** + **上游资源** + **你的修订** + **排练证据**。

打开 `app/index.html` 就能用，不用装东西（`file://` 即可，不需要起服务）。

## 四个空间

1. **库**：你的工作副本。搜索、筛选、列表/卡片、复制/导出/删除；发布过的版本只在右边显示引用，不混进库。
2. **新建**：独立屏，不是弹窗。owner / name / visibility 是一等字段；资源、排练、发布之后再说。
3. **工作副本**：能力、断点、资源、检查器；改内容、补能力、排练。屏幕中间只推进一步。
4. **仓库**：本机 registry 的只读视图。owner/name、latest、versions、trust、install；发布从这里拿到 `pal install`，不是一张下载回执。

## 屏幕

- **库**：空库只留“新建第一个包”；有包时给管理栏（搜索、状态/宿主筛选、排序、列表/卡片）与条目菜单。
- **新建**：归属、标题、承诺、可见性、目标宿主；创建后进入空工作副本。
- **工作副本**：标题、承诺、状态、可见性、宿主、能力、断点、资源、检查器；下一步只推进一步。
- **添加资源**：从库 / 从本机 / 一个引用；详情步骤先确认再加入。
- **内容**：上游原文与你的版本并排；窄窗切成原文 / 你的版本 / 对比；修订可撤销，刷新不丢。
- **排练**：不能排练时说明缺什么；运行中逐条推进；通过/没通过都给检查项、落点、指纹与时间。
- **发布**：缺证据时阻止；确认版本、可见性、变更说明；写入本机 registry；回执给 install、版本目录、`.phub` 和索引，下载是次要动作。
- **仓库**：已发布条目；点进去看版本、证据说明、install；没有编辑/删除已发布版本的入口。
- **只读示例**：可看结构和证据，不能改；复制一份才进入自己的工作区。

## 深链

```
app/index.html#/
app/index.html#/new
app/index.html#/registry
app/index.html#/registry/<owner>/<name>
app/index.html#/pack/<id>
app/index.html#/pack/<id>/content/<resourceId>
app/index.html#/pack/<id>/proof
app/index.html#/pack/<id>/ship
app/index.html#/sample/<id>
app/index.html?theme=light#/     # 预览用；正式切换用右上角按钮，会记忆
```

`shots/` 是真渲染的截图。

## 真的 / 演的

**真的**：包与资源、能力图与断点、修订与对比、能力编辑与成环拦截、排练指纹与新鲜度、发布状态与回执、本机 registry 条目与版本追加、版本冲突拦截、`localStorage` 持久化、深浅色、响应式、键盘与原生 dialog 焦点。

**演的**：库是本地演示数据；排练是确定性模拟（不启动真实宿主，不写用户目录）；发布只写本机 `localStorage` 里的 registry 记录，不联网、不写真实 `registry/`；本机导入只读文本文件。界面在这些地方会说清「演示环境」。

## 文件

```
app/index.html   壳（顶栏：库 / 仓库 / 新建包）
app/app.js       路由、状态、库 / 新建 / 工作副本 / 排练 / 发布 / 仓库
app/styles.css   视觉系统（工作台，不是控制台）
app/icons.js     20 网格图标
app/copy.js      文案
app/data.js      库、示例与本机 registry 种子
docs/redesign-spec.md   实现合约
docs/layout-architecture.md   布局架构（一张画布、四种页面、断点契约）
docs/design-review.md   v1/v2 的判决与重设计方向
docs/design-review-v3.md   v3 复审：骨架之后，从审批流到排练场
```

## 键盘与可达性

原生 `<dialog>` 负责焦点陷阱、Esc 与还焦；Tab 顺序按屏幕阅读顺序；分段控件支持左右箭头；所有图标按钮有 `aria-label`；状态不只靠颜色；`prefers-reduced-motion` 下动效关闭；正文与 12px 次要文字对比度按 4.5:1 校。

## 不做什么

不做依赖图画布（只露断点，不要求作者画线）、不做评分、不做版本历史、不做宿主矩阵、不写真实 registry、不在界面里启动真实宿主。这个界面只做一件事：把「一个包为什么存在、它由什么组成、它真的装得成吗、别人装到的是哪一版」放在同一条链上。
