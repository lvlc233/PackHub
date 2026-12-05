# test / 质量门（qa）

这个目录和 `tools/` 是 qa 的写权限范围（CONTRACT §8）。产品代码一律只读。

## 单元测试

```powershell
node --test test/unit
```

覆盖：封面确定性（同种子字节一致 / 不同种子不同 / 不联网）、记录归一与状态映射、
pal CLI 参数构造、错误归一（pal-missing / timeout / parse / exit，parse 带 stdout 前 200 字、
exit 带 stderr）、dataHome 优先级、契约静态检查（单实例锁、窗口策略、CSP、window.pal 方法表）。

- 纯函数优先；需要真实进程的（runPal 错误路径）用临时目录里的假 `pal.cmd`，不碰真实数据目录。
- 产品侧缺少约定导出时测试直接失败，并在消息里列出实际导出与需要补的名字；不要为了变绿放宽断言。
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
2. 真实 CLI `pal install G:\work\packhub\test\fixtures\packs\team-conventions --host dsh` 造实例，
   再 `pal list --json` 读回真实实例（这一步始终用真实 CLI）。
3. 动作层默认注入假 `pal.cmd`（`PAL_BIN`）：`list` 返回真实实例，`start/stop/restart` 改状态并把 argv
   记到 JSONL；报告里会写清用了「假 pal 注入」还是「真实 CLI」。
4. `electron.exe .` 或 `PAL.exe` 带 `--remote-debugging-port` / 独立 `--user-data-dir` 启动，
   CDP 连页面后注入错误/CSP 捕获，再 reload 一次保证从文档开头捕获。
5. 逐条断言，失败截图到 artifacts，输出 PASS/FAIL 与最小复跑命令，退出码非 0。

断言条目（dev 14 条；`--exe` 额外第 15 条）：

1. `preload-contract`：window.pal 21 个 key（契约 16 + logTail/窗口控制 5）都是函数；无 Node 全局泄漏；
   输出区分「实际 key 数」与「校验通过数」。
2. `home-one-card`：首页 1 张真实卡，data-instance-id / data-name / 卡内（含 shadow）文字都对得上真实实例。
3. `five-sections`：五分区有 `data-page` 根、文本与可交互元素检查递归 shadow DOM、无占位文案。
4. `sections-real-data`：整合包名+版本、六张宿主卡（`data-host` 固定六 id、每张状态 pill ∈ 可用/不可用/未探测、
   工具栏「探测到 N / 6」计数）、当前 PACKHUB_HOME 都真实显示；页面计数与 `window.pal.hosts()` 返回逐项对齐
   （不写死本机可用数）。等待信号：`<page>-loading` 消失 + 数据条件（六卡 / 包名 / PACKHUB_HOME），
   不用固定 sleep，也不拿「页面出现 dsh 文本」当完成信号（卡名是常量，首帧就有）。
5. `start-stop-ipc`：start/stop 走卡片主按钮，restart 走「⋯」菜单（运行中才启用），argv 与界面状态都验证。
6. `menu-outside-click`（P1 回归）：运行实例打开「⋯」菜单 → 菜单不得与启停按钮矩形重叠 → 点页面空白 →
   菜单必须关闭 → 再点原启停按钮坐标只能出现一次 `stop`，出现 `restart` 即失败。
7. `ime-search`：两次 IME composition + insertText「中文」，不丢字、光标不跳、搜索框与页面根不重建。
8. `modal-focus`：菜单开详情 → aria-modal、焦点入弹层、Tab×8/Shift+Tab×3 不逃逸、Esc/关闭按钮关闭且
   deepActive 回到 opener（shadow DOM）。
9. `overflow-1440x900` / 10. `overflow-1080x720`：五分区 documentElement/body 无横向溢出。
11. `contrast`：遍历五个分区（递归 shadow root）计算正文 ≥4.5、次要 ≥3、字号 ≥11，输出每页样本数；
    跳过口径分别计数并打印：**装饰性**（纯符号 `·`、`×`、`⋯` 等不含字母/数字/CJK 的文本）、
    **disabled 态**、渐变背景（无法可靠取底色）、隐藏（display/visibility/aria-hidden/零尺寸）、透明文字。
    这些不计入阈值，也不假装达标。
12. `single-instance`：第二进程退出、页面目标数不变、窗口 created 只 1 次。
13. `external-link`：window.open 返回 null、无新 CDP 目标；`PAL_TEST_OPEN_EXTERNAL_LOG` 存在时主进程只记录
    （断言记录 `skipped:true`、`opened:false`）**不调用 shell.openExternal**，因此不会每次跑门禁都弹浏览器；
    浏览器进程快照只作证据记录（系统已有浏览器会自行起后台进程，不归因于本次调用）。
14. `console-clean`：遍历五分区后无 console.error/异常/CSP 违规。
15. `exe-metadata`（仅 `--exe`）：ProductName=PAL、FileDescription=PAL 启动器、FileVersion=0.0.1；
    图标组含 16/32/48/256 四档，且四档都能从 Shell 提取出来（PowerShell `PrivateExtractIcons` 实测）。

## 已知边界

- 窗口尺寸：Electron 不总是支持 `Browser.setWindowBounds`；不支持时 gate 用 CDP
  `Emulation.setDeviceMetricsOverride` 模拟 1440×900 / 1080×720，报告里会标注是哪一种。
- 对比度：装饰性符号与 disabled 态按上面口径豁免并分别计数；渐变背景、隐藏、透明文字也计数跳过，
  不会为了变绿把「取不到底色」当成达标。
- 外部链接：门禁模式下依赖 `PAL_TEST_OPEN_EXTERNAL_LOG` 的跳过约定；正常模式（不设 env）才是真实
  `shell.openExternal`。
- 单实例用 `PAL_TEST_WINDOWS_LOG` 的 created 事件与 CDP 页面目标数双重验证。
- 假 pal 的日志/状态文件通过 `PAL_FAKE_LOG` / `PAL_FAKE_STATE` 传给子进程，测试环境变量只在
  gate 启动的应用进程里设置。prepend PATH 时按不区分大小写找真实键（Windows 的 `Path`），
  只注入假 pal 目录并保留真实 PATH，所以宿主探测结果与真实环境一致。
- `--exe` 校验的是当前 `dist`；源码改动后必须先让 packaging 重新 pack，否则跑的是旧包。
