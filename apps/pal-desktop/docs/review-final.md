# PAL Desktop v1.0 独立复核（adversary / final，第三轮）

- 复核对象：`G:\work\pal-desktop`（当时无 git 仓库；现位于 `apps\pal-desktop`；三轮复核：首轮 2026-12-04 18:53–19:44，第二轮 20:01–20:23，第三轮 20:36–20:44）
- 环境：Windows 10/11，Node v22.15.0，Electron 44.7.0，PAL CLI 0.0.1，显示 DPI 144
- 方法：不采信任何「已修复/已通过」声明。自建临时 `PACKHUB_HOME` 跑真实 `pal install` / `pal list --json`；用 CDP 连应用逐页读 DOM、截图、点按钮；独立脚本复跑服务层与界面层。除本文件外未改任何产品代码/测试/脚本。
- 证据目录（临时，可复跑）：`%TEMP%\pal-adversary\`。截图是临时文件，按本文「复跑」段重跑即可再生。

## 结论：**PASS**

- P0：0
- **P1：0**（首轮 P1 已修复，首轮最小复现已独立重放通过）
- **P2：0**（上一轮报告的两项门禁缺陷均已修复，本轮独立复验关闭）
- P3（低）：1（渐变背景文字仍未做像素级对比度验证；门禁已按文档口径计数跳过）
- 签字依据：① 首轮 P1 用同一复现脚本重放通过（1440/1080）；② 本轮 `node tools/gate.mjs` 14/14、`--exe` 15/15、`--only=sections-real-data` 1/1；③ 三处门禁修复逐项独立复验（PATH、等待条件、exe 元数据）；④ 真实 PAL 数据、真实窗口、真实 UI install、单实例、外链、IME、焦点均由我自己的脚本独立跑过；⑤ 源码与 dist 载荷 SHA 一致（12 个文件逐一比对），exe 元数据/四档图标/体积与 README 一致。
- 保留意见：真实 `pal start/stop/restart` 仍无实机执行证据（README 自认，门禁用假 pal），见「存疑」。

## 本轮四项修复的独立复验

### 1. P2-1 PATH bug —— 已关闭
- 修复：`tools/gate.mjs:244-255` 新增 `prependEnvPath(env, dir)`，按 `key.toUpperCase()==='PATH'` 找真实键、删重复键、保留原值；launch（`:609`）与单实例第二进程（`:1591`）都改用它。
- 复验：`node tools/gate.mjs --keep` 本轮 **14/14**；`sections-real-data` 输出「宿主: 6 卡（探测到 6 / 6，**页面可用 4/不可用 2/未探测 0；pal.hosts() 可用 4，已对齐**）」——不再是上一轮的「可用 0 / 不可用 6」。
- gate 现在逐 id 对比页面 pill 与 `window.pal.hosts().available`（`gate.mjs:1142-1172`），并对账可用数与「探测到 N/6」；不再写死本机数字。
- 结论：P2-1 关闭。

### 2. P2-2 `--only=sections-real-data` 稳定失败 —— 已关闭
- 修复：packs/projects/settings 补齐 loading testid（`packs.js:160` / `projects.js:199` / `settings.js:194`）；`waitPageReady`（`gate.mjs:708+`）改为「loading testid 消失 + 页面数据条件（packs 等包名、settings 等 home、instances 等卡/空态、hosts 等 6 卡并等探测结束）」。
- 复验：`node tools/gate.mjs --only=sections-real-data --keep` → **1 通过 / 0 失败**（`C:\Temp\pal-gate-nNt6p6`）；不再读到「正在读取已安装的整合包…」。
- 完整 gate 里 five-sections 的整合包页也从上一轮 63 字（loading）变为 231 字（真实数据）。
- 结论：P2-2 关闭。

### 3. 新增 exe-metadata 门禁 —— 已关闭
- 修复：`gate.mjs:1678-1717` 新增 `exe-metadata`，仅 `packaged-exe` 模式注册；断言 ProductName=PAL、FileDescription=PAL 启动器、FileVersion=0.0.1，并通过 RT_GROUP_ICON + Shell 提取校验 16/32/48/256 四档。
- 复验：`node tools/gate.mjs --exe --keep` → **15/15**；该项 detail「ProductName=PAL，FileDescription=PAL 启动器，FileVersion=0.0.1；图标组 4 档（16/32/48/0），16/32/48/256 均可从 Shell 提取」。
- 我另行用 `FileVersionInfo` 与 `PrivateExtractIcons` 复核：四档各 got=1，签名 NotSigned，dist 368 MB。
- 结论：关闭。

### 4. 对比度豁免口径写入文档 —— 已关闭
- `CONTRACT.md:98`：对比度检查「遍历五个分区并进入 shadow DOM」；装饰符号与 disabled 态单列豁免并计数。
- `test/README.md:60-61,75`：逐项列出装饰性（纯符号）、disabled、渐变、隐藏、透明的跳过口径。
- 复验：gate 对比度输出明确打印「跳过口径：装饰性 9-12、disabled 0、渐变 25、隐藏 39、透明 0」，与文档一致。
- 结论：关闭；仅剩「渐变背景文字未做像素级验证」为 P3/存疑。

## 第三轮独立跑出的数字

| 项 | 结果 |
|---|---|
| `npm run check:syntax` | 33/33 通过 |
| `node --test test/unit` | 35/35（本轮 1 次；前两轮共 4 次均 35/35） |
| `node tools/gate.mjs --keep` | **14/14 PASS**（`C:\Temp\pal-gate-kOEYpR`，dev-electron，`actions=fake-pal-injection`） |
| `node tools/gate.mjs --exe --keep` | **15/15 PASS**（`C:\Temp\pal-gate-MMIGtR`，`app=dist\PAL-win32-x64\PAL.exe`） |
| `node tools/gate.mjs --only=sections-real-data` | **1/1 PASS**（`C:\Temp\pal-gate-nNt6p6`） |
| `node build/verify-pack.mjs` | PASS（临时 home + 独立 userData；标题「实例 · PAL」） |
| exe 时间/属性 | 20:33:20 重打包；ProductName=PAL / FileDescription=PAL 启动器 / CompanyName=PAL / FileVersion=ProductVersion=0.0.1 / OriginalFilename=PAL.exe / NotSigned |
| exe 图标 | 16/32/48/256 四档可提取；`pack.ps1` + gate `exe-metadata` 双重复核 |
| dist 体积 | 368 MB |
| 源码 vs dist | 12 个文件 SHA256 全等（main/preload/app/styles/card/packs/projects/settings/hosts/index/pal/hosts-service） |
| gate 宿主对账 | 页面「可用 4/不可用 2」与 `pal.hosts()`「可用 4」逐 id 对齐（dev 与 exe 两轮都是 4/2） |
| gate 对比度 | 五分区 104（dev）/107（exe）个文本节点全达标；跳过：装饰 9-12、disabled 0、渐变 25、隐藏 39 |
| 首轮 P1 重放 | 菜单打开→点空白→menuHidden=true→点原 stop 坐标只发 `stop`（1440 与 1080；`result-menu-click.json`） |
| 真实实例 | `dsh-lvlc233-team-conventions` / `20261204121841-e1cccac41cc9`，pack `lvlc233/team-conventions@0.0.2`（上一轮真实 run；UI install 一致） |
| 真实宿主页 | 「探测到 6 / 6，可用 4」；dsh/claude/codex/opencode 可用，workbody/hermes 不可用带原因 |
| 外链测试模式 | `window.open(https)`→null、无新窗口、钩子 `{skipped:true, opened:false}`；file:/javascript:/ftp: 全 `invalid-input`；浏览器进程 11→11 |
| 单实例 | 第二进程 exit=0，页面目标 1→1，created=1 |
| 安全 | window.pal 21 方法且 frozen；Node 全局 undefined；file:/javascript: 导航拦截；通知权限 denied |

## P0 / P1 / P2
- P0：无。
- P1：无。
- P2：无（上一轮 P2-1/P2-2 均已关闭）。

## P3（低，不阻塞）
1. **渐变背景文字仍未逐像素验证**：gate 对 25 个渐变背景文本节点按口径跳过（`test/README.md:60-61` 已写明）；按调色板推算 `#6d5a46 on #f2e6d6=5.33`、`#7b6650=4.42`、`#8c5730=4.85` 应达标，其中 4.42 接近 4.5。属「已声明跳过、未像素级证明」，不是已证伪的违规。

## 存疑但无法证伪
1. **真实中文 IME**：仍用 CDP `imeSetComposition`+`insertText` 合成，非微软拼音真实输入；真实 IME 的 compositionend/候选窗未验证。
2. **真实 `pal start/stop/restart`**：README 仍自认未逐条实测；门禁与我的复核都用假 pal（`report.json` 记录 `actions=fake-pal-injection`）。真实启停可能因宿主/权限失败，属未证伪。
3. **项目页「选择目录→扫描→接管」完整交互**：原生目录框无法自动化；只验证 `window.pal.scanProject` 真实返回与代码级按钮动作/禁用原因。
4. **窗口前台焦点**：只验证 second-instance 事件与第二进程退出，未断言第一窗口真的被激活到前台。
5. **渐变底文字对比度**：见 P3-1。
6. **打包 exe 在无 PAL 机器上的表现**：dev 态覆盖 pal-missing；exe 与 dev 共用 main/services，但未在无 PAL 的干净机器上跑。

## 首轮/第二轮问题关闭记录
| 问题 | 修复点 | 结论 |
|---|---|---|
| P1 卡片菜单点外部不关 + 盖住启停 | card.js `position:fixed` + `positionMenu` 两级避让 + document pointerdown/resize/scroll；gate `menu-outside-click` | 关闭（两轮重放） |
| 对比度只测一页、不进 shadow | gate 五分区 + 递归 shadow；本轮 104/107 节点；我独立逐页含 shadow 最小 5.23 | 关闭 |
| 实例页占位检查读不到 shadow | five-sections 改用 `textOf`（实例 157 字） | 关闭 |
| 宿主无确定性等待 | `hosts-loading`/`hosts-loading-note` + waitPageReady；本轮已停止输出 0/6 | 关闭 |
| packs/projects/settings 无 loading testid | 新增 `<page>-loading`；`--only=sections-real-data` 1/1 | 关闭 |
| 门禁 PATH 被写坏 → 宿主全不可用 | `prependEnvPath` 按大小写无关键处理；逐 id 对账 pill 与 `pal.hosts()` | 关闭 |
| 外链钩子写在调用前/真开浏览器 | main.js 门禁模式 skipped:true；gate 进程快照 11→11；我独立复测 | 关闭 |
| CSP 放宽未说明 | README:127 | 关闭 |
| README 体积/probeError/check:syntax/目录清单 | README:21,24,120,132-155 | 关闭 |
| CONTRACT logTail 形状 | CONTRACT:59 | 关闭 |
| CDP 风险未写 | README:126 | 关闭 |
| gate preload 方法表漏 5 个 | gate.mjs:28-51，输出 21/21 | 关闭 |
| pack.ps1 四档图标自检弱 | pack.ps1 RT_GROUP_ICON 逐档 + Shell 提取；gate `exe-metadata` | 关闭 |
| verify-pack 不隔离 | 临时 home + `--user-data-dir`；`npm run verify:pack` PASS | 关闭 |
| 设置页 restart 文案误导 | 实测「不自动重启（restart: never；记录里另有上限 3）」 | 关闭 |
| 轮询焦点恢复 | card.js focusMemory；代码级确认，未做轮询压力行为复测 | 关闭（代码级） |
| 对比度豁免口径未文档化 | CONTRACT:98、test/README:60-61,75 | 关闭 |

## 复跑方法
```powershell
cd G:\work\packhub\apps\pal-desktop
npm run check:syntax
node --test test/unit
node tools/gate.mjs --keep
node tools/gate.mjs --exe --keep
node tools/gate.mjs --only=sections-real-data --keep
node build/verify-pack.mjs

# 首轮 P1 最小复现（任选）
# 手动：running 实例 → 点「⋯」→ 点页面空白 → 菜单关闭 → 点右下「停止」→ 只发 stop
# 脚本：node %TEMP%\pal-adversary\menu-click.mjs（1440）/ menu-click-1080.mjs（1080）
# 读 %TEMP%\pal-adversary\result-menu-click.json

# PATH 修复核对
node -e "const e={...process.env}; console.log(Object.keys(e).filter(k=>k.toUpperCase()==='PATH'))"
node tools/gate.mjs --keep      # sections-real-data 应打印「页面可用 N / pal.hosts() 可用 N，已对齐」
```

## 证据索引（`%TEMP%\pal-adversary\`）
- `review3-gate-dev.txt`、`review3-gate-exe.txt`、`review3-only-sections.txt`：本轮三次门禁原始输出
- `result-main.json`：真实数据/详情/五分区/对比度/安全/IME/焦点/单实例
- `result-menu-click.json`、`menu-open-geom.png`：首轮 P1 修复重放（1440/1080）
- `result-review2-external.json`：门禁模式外链不真开浏览器 + 协议白名单
- 历史证据：`result-node.json`、`result-faults.json`、`result-final.json`、`artifacts\*.png`
- gate 报告：`C:\Temp\pal-gate-kOEYpR`（dev 14/14）、`C:\Temp\pal-gate-MMIGtR`（exe 15/15）、`C:\Temp\pal-gate-nNt6p6`（only 1/1）
