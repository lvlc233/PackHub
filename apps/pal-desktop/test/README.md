# test / 质量门

这个目录和 `tools/` 是验收资产；产品代码与页面在 `renderer/`、`services/`、`main.js`。

## 单元测试

```powershell
node --test test/unit
```

覆盖：记录归一与状态词表（installing/installed/running/stopped/broken/failed，未知原样）、
`pal` 命令构造（list/start/stop/restart/update/remove/install/adopt/interfaces/health/book/bookConfirm）、
任务书 BookView 解析与详情区块渲染（书名/about/进度/当前步/证据/步骤完成来源、人工确认二次确认与失败提示、无任务书说明）、
错误码解析（stderr `code:` 行、health 非零退出、openPath 失败）、日志脱敏、
dataHome 优先级、契约静态检查（preload 27 方法、IPC 表、单实例锁、窗口策略、CSP、记录只归一一次）。

- 纯函数优先；需要真实进程的（runPal 错误路径）用临时目录里的假 `pal.cmd`，不碰真实数据目录。
- 产品侧缺少约定导出时测试直接失败，并在消息里列出实际导出与需要补的名字；不为变绿放宽断言。
- Node 22.15 的 `node --test <目录>` 有回归（会把目录当模块加载，见 nodejs/node#64637）。
  `test/unit/package.json` 把 `main` 指向 `index.js`，由它静态 import 所有测试文件，命令才可用。
  新增 `*.test.mjs` 时记得在 `index.js` 加一行。

## 端到端质量门

```powershell
node tools/gate.mjs                  # 开发态 electron .
node tools/gate.mjs --exe            # 打包态 dist\PAL-win32-x64\PAL.exe
node tools/gate.mjs --only=modal-focus,ime-search
node tools/gate.mjs --keep           # 保留临时目录（失败时默认保留）
node tools/gate.mjs --real-pal       # start/stop 用真实 CLI（默认用假 pal）
```

流程：

1. `%TEMP%\pal-gate-<随机>` 建临时 `PACKHUB_HOME` / user-data / 假 pal bin / artifacts。
2. 真实 CLI `pal install ...team-conventions --host dsh` 造实例，再 `pal list --json` 读回真实实例
   （这一步始终用真实 CLI）。
3. 动作层默认注入假 `pal.cmd`（`PAL_BIN`）：`list` 返回真实实例，`start/stop/restart/health/install`
   改状态/返回样本并把 argv 记到 JSONL；报告里写明用了「假 pal 注入」还是「真实 CLI」。
4. `electron.exe .` 或 `PAL.exe` 带 `--remote-debugging-port` / 独立 `--user-data-dir` 启动，
   CDP 连页面后注入错误/CSP 捕获，再 reload 一次保证从文档开头捕获。
5. 逐条断言，失败截图到 artifacts，输出 PASS/FAIL 与最小复跑命令，退出码非 0。

断言条目（dev 19 条；`--exe` 额外 `exe-metadata` 共 20 条）：

1. `preload-contract`：`window.pal` 27 个 key（契约 + 日志尾部 + 窗口控制 + v3 的 update/remove/adopt/interfaces/pickFile）
   全是函数；无 Node 全局泄漏；输出区分「实际 key 数」与「校验通过数」。
2. `home-one-card`：首页 1 张真实卡，data-instance-id / data-name / 卡内（含 shadow）文字对得上真实实例；
   `data-status` 只允许安装中/未启动/运行中/启动失败/记录损坏/状态未知六档。
3. `five-sections`：五分区有 `data-page` 根、文本与可交互元素检查递归 shadow DOM、无占位文案。
4. `sections-real-data`：整合包名+版本、七张宿主卡（`data-host` 七 id、状态 pill ∈ 可用/不可用/未探测、
   「探测到 N / 7」与 `pal.hosts()`（`pal hosts --json`）逐项对齐）、当前 PACKHUB_HOME 真实显示；等待信号是
   `loading` 消失 + 结论 chip 出现，不用固定 sleep。
5. `start-stop-ipc`：start/stop 走卡片主按钮，restart 走「⋯」菜单（运行中才启用），argv 与界面状态都验证；
   假 pal 注入时断言 start argv 带具体 `--mode`（桌面端不把空 mode 留给 CLI 默认）。
6. `menu-outside-click`（P1 回归）：菜单不得与启停按钮矩形重叠；点空白关闭；再点原坐标只出现一次 `stop`。
7. `ime-search`：两次 IME composition + insertText「中文」，不丢字、光标不跳、搜索框与页面根不重建。
8. `modal-focus`：菜单开详情 → aria-modal、焦点入弹层、Tab/Shift+Tab 不逃逸、Esc/关闭按钮关闭且还焦。
9. `overflow-1440x900` / 10. `overflow-1080x720`：五分区无横向溢出。
11. `contrast`：递归 shadow 计算正文 ≥4.5、次要 ≥3、字号 ≥12；装饰性/disabled/渐变/隐藏/透明分别计数跳过。
12. `single-instance`：第二进程退出、页面目标数不变、窗口 created 只 1 次。
13. `external-link`：window.open 返回 null、无新 CDP 目标；`PAL_TEST_OPEN_EXTERNAL_LOG` 存在时只记录不真开浏览器。
14. `console-clean`：遍历五分区后无 console.error/异常/CSP 违规。
15. `row-click-detail`：点实例行（host 元素）打开详情；行内启停按钮各点一次都不打开详情。
16. `failed-reason`：注入 failed 记录 → 行内 `row-reason` 有 lastError 摘要；详情 `detail-failure` 有原因+退出码+动作。
17. `pack-filter`：点整合包行 → 实例页搜索框=包名、只剩该包实例、页头「命中 K / 共 M」。
18. `health-conclusion`：假 pal health 返回 ok+warn+fail 的 `checks`（有 fail 时 exit 1）→ 详情显示
    「健康检查通过 / N 项留意 / N 项失败」+ 问题项 + 原始 JSON 折叠；退出码 1 不被吞成「检查不了」。
19. `install-target`：安装页选项目目录提交 → 假 pal argv 含 `--project <dir>`，输出区预览一致。
20. `detail-book`：详情任务书区块——无任务书显示「这个实例没有任务书」；有书显示书名/about/进度/当前步/步骤清单与完成来源；
    假 pal `book` argv 含 `--project <root> --json`；刷新重调不跳页；人工确认走二次确认并检查 `book confirm <stage> --project --json`；
    确认失败显示统一错误块；不跳页。
21. `exe-metadata`（仅 `--exe`）：ProductName=PAL、FileDescription=PAL 启动器、FileVersion=0.0.1；
    16/32/48/256 四档图标可从 Shell 提取。

## 已知边界

- 窗口尺寸：Electron 不总是支持 `Browser.setWindowBounds`；不支持时 gate 用 CDP
  `Emulation.setDeviceMetricsOverride` 模拟 1440×900 / 1080×720，报告里会标注是哪一种。
- 对比度：装饰性符号、disabled、渐变背景、隐藏、透明文字按口径豁免并分别计数，不为变绿放宽。
- 外部链接：门禁模式依赖 `PAL_TEST_OPEN_EXTERNAL_LOG` 的跳过约定；正常模式才真 `shell.openExternal`。
- 单实例用 `PAL_TEST_WINDOWS_LOG` 的 created 事件与 CDP 页面目标数双重验证。
- 假 pal 的日志/状态/health/任务书样本通过 `PAL_FAKE_LOG` / `PAL_FAKE_STATE` / `PAL_FAKE_HEALTH` / `PAL_FAKE_BOOK`（确认失败开关 `PAL_FAKE_BOOK_FAIL`）传给子进程。
- `--exe` 校验当前 `dist`；源码改动后必须先 `npm run pack`，否则跑的是旧包。
- gate 种子实例用 PATH 里的真实 `pal`；working-tree 后端行为由真实 E2E（`tmp/refactor/e2e-verify.mjs`）覆盖。
