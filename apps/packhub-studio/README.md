# Packhub Studio · 生产者端

一个包 = **它让 agent 多会做什么** + **上游资源** + **你的改动** + **一场排练**。

打开 `app/index.html` 就能用，不用装东西（`file://` 即可，不需要起服务）。

## 三个姿态

1. **写**：写标题与一句承诺；从库、本机、一个引用加资源；走位（SKILL.md 的步骤 + 每步要用的东西）是默认视图，缺的提供者就地断在那一步；能力图退到「接线」里。
2. **排练**：按目标宿主装一遍、跑八项检查；有缺口也能排，让它断在报告里；通过 / 没通过都给这场戏、装好之后、检查与记录。
3. **交**：每个目标宿主都有新鲜通过的排练，才交给 registry；填版本与变更说明，拿到封面、安装指令与自包含的包。

## 屏幕

- **作品集**：最近一个包是「继续」；一两个包不出现搜索/筛选工具条；示例带注解，只读。
- **工作台**：表头（标题、状态、承诺、标识/版本/宿主、写|排练|交）三个姿态共用；写页主列 + 右侧检查器，窄窗检查器进 dialog。
- **添加资源**：从库 / 从本机 / 一个引用；先看它给什么、钉在哪个版本，再加入。
- **内容**：上游原文与你的版本并排；改动行有 `+` / `~` 标记；`看对比` 是 unified diff；可恢复上游原文。
- **排练**：失败先说断在哪一步；通过先给「装好之后」，再给检查；记录里有内容哈希、计划哈希、宿主、时间、环境。
- **交**：缺排练时只给阻断与去路；就绪后填版本/说明；封面给安装指令、下载包与记录。
- **只读示例**：能看结构与排练记录，能空跑一次排练，不能改；复制一份才进入自己的工作区。

## 深链

```
app/index.html#/
app/index.html#/pack/<id>                  # 写
app/index.html#/pack/<id>/rehearse          # 排练
app/index.html#/pack/<id>/handoff           # 交
app/index.html#/pack/<id>/content/<resourceId>
app/index.html#/sample/<id>
app/index.html#/sample/<id>/rehearse
app/index.html?theme=light#/                # 预览用；正式切换用右上角按钮，会记忆
```

旧链接 `/proof` → `/rehearse`、`/ship` → `/handoff` 会自动改写到新路由。

`shots/` 是真渲染的截图。

## 真的 / 演的

**真的**：包与资源、走位、接线、你的改动与 diff、八项检查、排练新鲜度、zip（`packhub.yaml` + 资源 + `rehearsal.json`）能被 `pnpm packhub plan` 解析、`localStorage` 持久化、深浅色、响应式、键盘与原生 dialog 焦点。

**演的**：库是本地演示数据；排练是确定性模拟（不启动真实宿主、不写用户目录）；registry 收包与「已交」是本机模拟，不联网、不写真实 registry；本机导入只读文本文件。界面在这些地方会说清「演示环境」。

zip 里的 `rehearsal.json` 是**作者端排练记录**（`packhub.dev/studio-rehearsal/v0`，`authoritative:false`），不是 registry 的 `verify.json`；registry 收到包后会重新验证并生成自己的报告。Studio 不伪造内核的计划哈希。

## 文件

```
app/index.html   壳
app/app.js       路由、状态、三个姿态、编辑器、排练、交
app/lib.js       纯逻辑：SHA-256、走位、检查、哈希、packhub.yaml、zip
app/styles.css   视觉系统（工作台，不是控制台）
app/icons.js     20 网格图标
app/copy.js      文案
app/data.js      库与两个示例
test/lib.test.ts 纯逻辑用例（vitest）
docs/redesign-spec-v3.md        v3 实现合约
docs/design-review-v3.md        v3 复审与方向
docs/layout-architecture.md     布局架构（v2 起沿用）
docs/redesign-spec.md           v2 实现合约（历史）
docs/design-review.md           v1/v2 的判决（历史）
```

## 验证

```bash
node --check apps/packhub-studio/app/app.js
pnpm vitest run apps/packhub-studio/test
pnpm typecheck
```

浏览器验收走 `file://`：首启 → 新建（中文名自动给 `you/pack-1`，可改）→ 从库加 doc-review → 走位与三处「还没接上」→ 排练失败 → 补三个库资源 → 排练通过 → 编辑器改动/看对比/恢复 → 交 → 下载 zip → 解压后 `pnpm packhub plan <目录>`。

## 键盘与可达性

原生 `<dialog>` + 自补的 Tab 环负责焦点陷阱、Esc 与还焦；模式切换支持左右箭头；所有图标按钮有 `aria-label`；状态不只靠颜色；`prefers-reduced-motion` 下动效关闭；正文与 12px 次要文字对比度按 4.5:1 校。

## 不做什么

不做依赖图画布（只把走位讲成步骤，不要求作者画线）、不做评分、不做版本历史、不做宿主矩阵、不浏览/发布真实 registry、不在界面里启动真实宿主。这个界面只做一件事：把「这个包会成为什么、它在这里做不做到、怎么交给别人」放在同一张工作台上。
