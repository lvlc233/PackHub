---
kind: contract
summary: PackHub 与 PAL 双端统一视觉语言与美术资源规范
verified: 2026-12-12
decay: 365
---

# PackHub & PAL 统一视觉语言与美术资源规范

> 定位：苹果级克制、精密且有温度的产品级设计语言。
> 原则：**80% 共享秩序（精密、克制、可读） + 20% 风格化记忆点（品牌印记、定制排版、物理微光与触感动效）**。

---

## 1. 双端统一与主题包架构（Theme Pack Architecture）

PackHub 生态包含两个定位互补的客户端，共享同一套结构语法与工艺标准，同时通过**可插拔主题变量层（Theme Tokens）**表达各自的工作心智：

| 维度 | PackHub 工作台 (`apps/packhub-workbench`) | PAL Desktop (`apps/pal-desktop`) |
|---|---|---|
| **产品隐喻** | **Atelier（创作室）** — 围绕“包”进行编排、打磨、发版 | **Instrument（精密仪器）** — 围绕“实例”进行安装、启停、诊断 |
| **默认皮肤** | `atelier-warm`（暖纸白 `#f7f5f0` / 象牙面 `#fbfaf6` / 墨黑 `#141414`） | `instrument-cool`（冷中性灰 `#f6f6f7` / 纯白面 `#ffffff` / 系统强调色） |
| **可扩展性** | 所有表面色、材质纹理、强调色均收敛于 `:root` / `[data-skin]` Token，后续支持以 Pack/Plugin 形式注入自定义主题 | 同左（含 `[data-theme="dark"]` 与系统强调色映射） |

### 共享硬约束（双端通用）
0. **形态优先原则**：设计讨论与 Review 聚焦**产品形态、心智表达与整体比例节奏**，绝不把 80% 精力消耗在底层 `px` 参数微调上；具体尺寸只服从既定比例尺与视觉自洽。
1. **空间基准**：4px 微距 / 8px 节奏栅格；内容区有明确最大宽度与呼吸留白。
2. **发丝边框**：主分割线使用 1px 低对比度发丝线（`--hairline` / `--line`），不靠厚重阴影堆砌层次；阴影仅用于浮层（Popover / Sheet / Modal / Toast）。
3. **圆角体系**：仅使用 `4 / 6 / 8 / 10 / 12 / 999px`（微标签 4、按钮/输入 6、行与卡片 8~12、浮层 10~12、胶囊 999）。
4. **对比度**：正文 ≥ 4.5:1，次要信息 ≥ 3:1；数字（版本、计数、PID、端口）强制 `font-variant-numeric: tabular-nums`。
5. **动态克制**：所有微交互遵循 `prefers-reduced-motion: reduce` 降级，只对 `transform`、`opacity`、`background-position` 等合成层属性做过渡。

---

## 2. 20% 风格化记忆点（Product Signature）

为了摆脱“开发者草稿 / 通用后台模板”的平庸感，全站确立以下独立设计特征：

### 2.1 品牌印记：叠层棱镜（The Nested Pack Mark）
- **几何构成**：14×14（顶栏）与 36×36（首页徽标）双精度网格，外层为圆角矩形容器，内部为双层错位/嵌套的精密核块，象征“将分散的技能、规则与 MCP 封装成确定性的交付包”。
- **交互态**：悬停或激活时，内核产生微小的光学位移与高光扫掠（Specular Sheen），传达“精密机械咬合”的触感。

### 2.2 PackHub 首页定制字标与主视觉（Signature Hero）
- **排版张力**：
  - 首页主标题使用定制字标锁合（`PackHub` 几何徽标 + `Pack Studio` 光学字距排版）：大号标题收紧字距（`-0.045em`）、启用 `font-feature-settings: "ss01", "cv01"` 与平滑抗锯齿，副标题与操作区形成清晰的 3 层阅读节奏。
  - 专属**微光文字扫掠（Specular Text & Emblem Sheen）**：标题与品牌徽标带有极低饱和度的纸面高光层，随指针移动产生柔和的局部光泽响应（无廉价霓虹、无刺眼渐变，纯靠明度差与混合模式营造实体压纹质感）。
  - 入口入场动效：Hero 区域采用错峰微位移淡入（staggered spring settle，`cubic-bezier(0.22, 1, 0.36, 1)`，总时长 ≤ 420ms），不阻塞首屏交互。

### 2.3 实体材质与微交互（Tactile Surfaces）
- **首页近期包列表**：摒弃生硬的 `box-shadow` 外扩补丁，改用内聚的平滑圆角卡片/行高亮、右侧隐藏式微箭头引导（hover 时轻盈浮现）、以及克制的按压缩放（`scale(0.992)`）。
- **按钮工艺**：主按钮拥有极细微的顶部内高光（`inset 0 1px 0 rgba(255,255,255,.16)`）与底部压感，模拟物理按键回弹；次级按钮采用透明磨砂/发丝框，悬停时精确提亮。

---

## 3. 美术资源管理与 CSS 分层规范

1. **禁止补丁式叠加**：严禁在同一份样式表尾部用同名选择器覆盖前文（如旧版 v3/v4 混写）。样式表必须按 `Tokens → Reset & Base → Shell → Signature Hero → Components → Pages → Motion & Reduced-Motion` 单向流动。
2. **SVG 资产内联规范**：品牌图形与核心状态图标统一使用 `viewBox` 整数网格、`currentColor` 继承色值、`aria-hidden="true"`，确保在 1x/2x/3x Retina 屏与不同主题皮肤下零锯齿、零失真。
3. **状态词表与色彩隔离**：绿色（`--ok`）、琥珀（`--warn`）、朱红（`--danger`）、焦点蓝（`--focus`）仅用于语义状态与焦点环，绝不滥用于装饰性背景。
