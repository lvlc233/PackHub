---
kind: concept
summary: PackHub 的核心概念：Pack、资源、版本与工作台
verified: 2026-12-09
decay: 365
---

# PackHub 概念

### Pack（整合包）

一份可安装、可卸载、可版本化的 Agent 能力整合：把若干资源装进同一个实例，统一它们的输入输出约定。

Pack 不是资源的压缩包，也不是一份固定流程。资源之间没有依赖关系，按清单顺序安装；一次任务里用哪些能力、按什么顺序、组合几次，由 agent 按任务决定。包做的是让这种动态组合不需要额外准备：格式对得上、结果放得住、彼此找得到。

Pack 不是靠“写一段体验”成立的。体验是这些选择在运行时产生的结果，主观、不可评；内核只保证整合可表达、可执行、可检查、可还原。

一个包内包括：

1. 清单 `packhub.yaml`
2. 锁 `packhub.lock.json`
3. 随包资源与补丁文件
4. 说明与变更记录（`PACK.md` / `CHANGELOG.md`，可选）
5. 签名（旁挂 `packhub.signatures.json`，或在清单里，可选）

### Assembly（整合）

整合是 Pack 的创作过程：选择留哪些资源（排除）、调参、把资源正文改到同一套输入输出约定（补丁）。

整合不写执行顺序，也不写固定产物链。它写的是共同语言和共同场地：能力读什么、写什么、结果放在哪、别人能不能直接接着用。判断整合是否成立，看拿掉作者做的这些改动后能力还能不能直接组合，而不是看流程图或产物链画得对不对。

整合回答「装什么、怎么改、为什么这么改」，编译与打包只把结果变成可分发的形状。产物是作者目录里的意图 + 编译出的包目录，不是 `.phub`；安装只在目标环境里执行。

### Resource（资源）

Pack 里的一条能力声明，它相对于 Agent，而不是相对于整个 harness。所以它可以是 SKILL、工具、脚本、提示词……只要能让 Agent 稳定表现出某种能力；界面优化这类不算。

资源提供或需要的能力写成令牌，见 Composition 词条。

### Source（来源）

来源是资源对内容的引用：指向内容所在的位置，并且能取回来。

可以指向包内文件、代码仓库、包管理器或 URL。

### Composition（资源之间没有依赖）

Pack 不管理资源之间的依赖：没有 `provides` / `needs` / `optional`，也没有 `wire`。资源按清单顺序独立安装，装不装只由作者的选择决定。

某个资源在运行时需要另一个资源，是资源自身的打包问题；真要做依赖分析，是另一个工具的事，不进入 Pack 格式。Pack 只负责选择、调参、补丁。

### 不编码 Workflow（边界）

Pack 不编码运行顺序、固定产物链或循环。把「先 A 再 B 再 C」写进包，会把整合降级成 workflow：任务一变，流程就错；没写进流程的组合，agent 也不会去试。

内核保证的是另一组事情：资源装在同一实例里、安装与卸载可逆。组合的自由留给 agent；包不为没发生过的任务预先写死路径。

### Intent（意图）

意图是作者的书面声明（`pack.yaml`）：包身份、部件（skill / mcp / doc / command / config / book）、调整（`adjust`：排除 / 调参 / 补丁）、检查命令（`checks`）。作者不写宿主路径、不写 v0 字段：路径由编译器按宿主落点生成。

意图编译成 v0 清单与锁，再打包成 `.phub`；它只属于作者层（`packages/authoring`），消费侧（`pal` / kernel / runtime）只认 v0。格式见 [contract.md](contract.md) 的 §1.0。

### Book（任务书）

随包走的一份进度定义，加一份属于这台机器安装的进度。它是**人机共用的进度页**：包这一层能做什么、下一步是什么、走到哪了，人和 agent 读的是同一份。

- 定义是资源：作者面 `kind: book` 的部件（`book.json`：标题、说明、步骤；步骤可带产物证据、显式前置 `requires`、关键目标 `key`、人读验收 `criterion` 与要用的包内资源 `resources`），编译成 v0 的 `type: book` 资源，落到 `.packhub/books/<id>.json`。资源负责「书里写什么」，不负责流程编排。
- 进度是用户数据：`.packhub/book-state.json`，按书 id 记 `done` 与事件；升级、回滚、卸载、重装都保留，`pal remove` 删实例根时随之删。包更新只换书定义，删掉的步骤由视图忽略。
- 完成只有两种来源：产物经证据核实（`pal book advance <步骤id>`），或人确认（`pal book confirm <步骤id>`）；两者都要先完成显式前置 `requires`。可做任务由前置算出，`current` 只是推荐入口（优先关键目标），不按数组顺序强制推进。
- 入口：所有宿主的说明块都带「任务书」一节，指向 `pal book`（`--json` 看 `goals` / `available`）与 `pal book show <任务id>`；`claude-code` 另有 `/book` 命令。`pal book --json`、生成的 HTML、工作台与 PAL 桌面端读同一份 `BookView`。

### Manifest（清单）

v0 清单是**编译产物与消费契约**：有哪些资源、调整记录（排除 / 调参 / 补丁）与约束，是 `pal` 安装与 registry 分发读的那一份。作者正常情况下不手写它——手写 v0 清单是重建前的老做法，已删除。

它不声明装到哪个宿主——那属于安装参数，见 Harness 词条的安装目标段。

### Lock（锁）

锁是清单的一次解析结果：把引用钉死，并记下「清单 + pinned 引用」的内容哈希（`contentHash`），确保打包时的资源与版本一致，避免上游变动把包的功能弄坏。

锁只描述内容：不含安装宿主，也不含任何计划。装到哪个宿主、计划长什么样，是安装 / 检查那一刻按 `--host` / `--harness` 现算的（见下 Plan）。

### Packaging（打包）

打包把已经整合、锁定好的 Pack 目录收成一个可交付文件：让包离开作者工作目录后仍然完整，能装到别的 harness 上。

清单、锁和要随包带走的内容进同一个归档。它只负责把包送到；

打包不负责整合：不挑资源、不调参、不打补丁，也不生成安装计划。默认自包含；打包也不安装——产物交给 `pal install`（见 Install 词条）。

### Plan（计划）

计划是一次安装的动作安排：把 Pack 展开到某个落点上，列出要做哪些事、按什么顺序做。

计划是唯一描述副作用的东西，安装只是执行它。

计划是**按需现算**的产物：`planFor(ctx, { harness })` 在用到它的那一刻按宿主算（不传就是平铺目录）——`packhub check`、`pal install` / `pal update`、launcher 建/更新环境与发布门禁里的 runner 都各算一份；同一个 Pack 装到不同宿主会得到不同的计划与 `planHash`。锁和内容哈希都不含计划。

### Install（安装）

安装把 Pack 落进一个 home 或项目的过程。home 是宿主读的那份安装对象，分两类：

- **managed home**：PAL 在数据目录下按名字新建的 home，默认名 `<host>-<packSlug>`（`pack.name` 的 `owner/name` 小写、非字母数字压成 `-`：`lvlc233/doc-review` → `lvlc233-doc-review`，再加宿主前缀），整根归 PAL 管；同名已存在是用法错，提示 `pal update` / `pal run` / `--name`。
- **attached home**：宿主真实的全局目录（`--home <路径>`，例如 `~/.config/opencode`），PAL 只往里装文件、记录 `attached=true`，不拥有这个目录。默认名撞上已有 home 时自动改用 `<base>-attached`，两个名字都被占用才是用法错（显式 `--name` 冲突不退让，直接报错）；装成功后打印最终用的名字。

项目（`--project <目录> --host <宿主>`）只是文件落点：不写 PAL 记录、不可启动。

`pal install <来源>` 只有一个动词，target 三选一：不写（managed 命名 home）/ `--home <路径>`（attached home）/ `--project <目录>`（项目）。`--host` 三种都必填；`--name` 只配前两种。dsh 的 attached home 还可以加 `--profile <名字>`：只装那一个 profile（MCP 写进 `<home>/profiles/<名字>/cordis.patch.yml`）；不写 = 所有已有 profile，一个都没有就报错（先启动一次 dsh 生成 profile），不再自动造 `profiles/web`；profile 不存在同样报错、不创建。`--profile` 配 `--project`、managed home 或其它宿主都是用法错。内容展开到文件，登记写进 target 的 `.packhub/state.json`。装成功后打印下一步：managed / attached 都是 `pal run <名字>`（默认模式不是前台的宿主用 `pal start <名字>`），项目是「在宿主里打开 <目录>」。managed 想沿用已有全局凭据时加 `--from-home <路径>`：把该宿主 `credentialFiles` 登记的文件从那个目录复制到新 home 的对应位置（源不存在的跳过并提示，宿主没登记凭据文件就什么都不复制）；attached 直接就是宿主的全局目录，不需要也拒绝这个参数；`--project` 没有 home 段，同样不能用。

attached home 只对有已验证全局落点（`destination` 的 `scope: 'attached'` 分支）的宿主开放：opencode（`~/.config/opencode`，skills 在 `<home>/skills`、MCP 在 `<home>/opencode.json`）、claude-code（`~/.claude`，skills / knowledge / prompts / `CLAUDE.md` 相对 home，MCP 是 home 旁边的 `~/.claude.json`，绝对路径）、codex（`~/.codex`，skills / knowledge / prompts / `AGENTS.md` 相对 home，MCP 是 `<home>/config.toml` 的 TOML 托管块）、hermes（`~/.hermes`，MCP 是 `<home>/config.yaml` 的 `mcp_servers`）、workbody（`~/.codebuddy`，MCP 是 `<home>/mcp.json`）、dsh（`~/.dsh`，skills / knowledge / prompts / `AGENTS.md` 相对 home；MCP 是 per-profile 的：默认写进 `<home>/profiles/*/cordis.patch.yml` 里**已有**的每一个 profile，`--profile <名字>` 只装那一个，一个 profile 都没有（且没指定）时报错——不再回退建 `profiles/web`，先启动一次 dsh 生成 profile；装完再新建的 profile 不会被自动补上，但 `pal health` 会枚举**当前所有** profile：`all` 记录把缺条目的报进 `mcpMissing`（警告不阻断），单个 profile 的记录把其它 profile 显示成 scope 外「未安装」；`all` 记录跑一次 `pal update` 重新枚举 profile 就能补上，要装进某一个 profile 用 `pal update --profile <名字>`）。

`uninstall` / `update` / `rollback` / `verify` 收 `--home <路径|名字>`（managed 用名字，attached 用路径或名字）或 `--project <目录>`；都不给是用法错，提示二选一。home 的写操作（install / uninstall / update / rollback / remove）要求已停，`verify` 允许运行；attached 与 managed 同规则，且 attached 的 remove 不替用户杀进程——环境还在跑就退 2 提示 `pal stop`。

dsh attached 的 `--profile` 会被记录（`instance.json` 的可选 `profile`，缺省不写 = all）：`update` / `verify` / `health` / `uninstall` 不带 `--profile` 时沿用它。`update --profile <名字>` 可以换安装范围：旧 profile 的 `pal-mcp-*` 条目按上一版计划快照摘掉、新 profile 写入，用户自己的条目原样保留，记录与 state 一起换；`--profile all` 是显式的「全部已有 profile」（记录里删掉 `profile`），不需要先 uninstall。新 profile 不存在仍报 `profile-missing`（退 2、什么都不写）；`--profile` 仍只对 dsh attached home 有效，别的 target 退 2。`verify` / `uninstall` 的 `--profile` 只核对记录，漂移与摘除都按 `state.written` 走，不按 profile 收窄。`health` 对 attached dsh 枚举**当前磁盘上的所有 profile**：scope 内按 `pal-mcp-*` 条目查，缺的进 `mcpMissing`（警告，不阻断 `ok`）；scope 外、但当前存在的 profile 不算漂移，进 `mcp.outOfScope`（文本里一行「未安装（scope=web）：desktop」，提示 `pal update --profile <名字>`）。`all` 记录的 scope 覆盖所有当前 profile，安装后新出现的 profile 缺条目仍进 `mcpMissing`，跑一次 `pal update` 重新枚举就补上。

remove 对两类 home 不同：managed 删整根（默认直接删根，`--keep-data` 先按 state 卸包再把剩下的根归档）；attached 只摘记录——按 state 卸掉 PAL 装的内容，再删 `instance.json` / `runtime.json` / `baseline.json` 与 `.links` / active 指针，目录和用户自己的文件一概保留，输出 `detached <名字>（目录保留）`。clone / backup / restore / migrate 仍只对 managed 开放，因为目录不归 PAL；只卸包不摘记录用 `pal uninstall --home <路径>`。改名（`pal config <名字> --name`）对 attached 允许。

安装是事务性的：要么全部成功，要么按快照回到安装前，不留半套。

### State（状态）

状态记录这台机器上已经发生了什么：装了哪个包、改写了哪些文件、每个动作的结果。

回滚、卸载、升级清理、漂移检查都读它；它是「装了什么」的唯一真相。

### Harness（宿主）与安装目标

宿主是支持 Agent 运行的那一层，是整合包能够运行的底层。如果要比喻，就像 MC 的原版：不同的 harness 是不同实现或版本的 MC。

模型循环、工具执行、上下文、界面都在它那里。

`pal install` 的 `--host` 与 `packhub check` 的 `--host` 选的是宿主：写 = 某个宿主名（`dsh` / `claude-code` / `codex` / `opencode` / `workbody` / `hermes` / `antigravity`）；不写 = 平铺目录（中性落点，不属于任何宿主；pal 的 `--host` 必填，不存在「不写」）。`dir` 不是可写的取值，它只是平铺目录这一形态的名字。装到宿主上就是把文件、指令与 MCP 写法落到那个宿主自己声明的落点上：宿主实现 `destination(kind, ctx)`，逐类回答 skill / knowledge / prompt / mcp / instruction / bin / config / cache / book 落在哪（每条回答带 `path` 与可选的 `base`：`root` 相对安装根、`home` 相对宿主 home 段、`absolute` 必须是绝对路径；MCP 还可以给 `paths` 表示「同一份登记落到多个文件」，目前只有 dsh attached 用），范围只有 `project` / `home`（managed）/ `attached` 三种；dsh attached 的落点上下文还带可选的 `profile`（来自 `--profile`），给了就只回答那一个 profile 的 patch 文件。内核不持有任何「布局表」，只按类别问宿主。宿主对项目落点分三态：`full`（项目里注册技能、指令与 MCP）、`pointer`（dsh：项目里只写指路块，技能留在全局，安装时提示要装进命名 home）、`false`（hermes：没有项目级落点，拒绝项目安装，只能装进 home）。宿主还可以声明自己的 MCP 方言（条目挂在哪个键下面、什么格式、条目长什么样、文件是不是数组；配置文件在哪由 `destination('mcp')` 回答），以及是否已验证 attached 落点（`destination` 的 `scope: 'attached'` 分支可用，`pal install --home` 才允许指过去）；非 root 基准只允许适配器声明，清单不会因此拿到写任意路径的能力。

清单里的 `${layout.*}` 是这套落点回答的派生视图：`skillsDir` / `knowledgeDir` / `promptsDir` / `binDir` / `configDir` / `cacheDir` 分别等于对应 `destination(kind)`，`configFile` = `destination('mcp')`、`instructionFile` = `destination('instruction')`，`root` 是包自己的 `.packhub` 状态根（不是安装根）；没有指令面的形态（平铺目录）不派生 `instructionFile`，清单里写了就报未定义变量。带 `base: 'home'` 的落点给 home 下的相对路径，带 `base: 'absolute'` 的落点给绝对路径；宿主改掉自己的回答，插值跟着变。

它在 `pal install` 上是**安装参数**（`--host`）；`packhub check` 只拿 `--host` 在临时目录里真装，不写用户目录。它不是 Pack 属性：不进锁、不进内容哈希，作者面的 `add` / `edit` 都不接受它；同一个 Pack 装到不同宿主，锁与签名不变，变的只是落点与计划（`planFor` 现算）。清单与资源也都不声明安装形态——旧清单带 `targets` 会被判 schema error。

宿主的全部知识在 kernel 的宿主注册表里：`kernel/src/harness/contract.ts` 定义 `HarnessSpec` 与查表 API，`dsh` / `claude-code` / `codex` / `opencode` / `workbody` / `hermes` / `antigravity` 各自一个模块，在模块里 `registerHarness`——落点回答（`destination`）、环境 home 与环境变量、MCP 方言、可执行名与版本参数、凭据文件、启动模式表与探针配方都在各自文件里；`harness/index.ts` import 一遍完成注册。加一个宿主 = 新建 `harness/<id>.ts` + 在 index 加一行 import，launcher / runtime / 探针都从注册表查，不用改。`HarnessId` 是运行期字符串：编译期穷尽性没有了，靠 `isHarnessId()` 与 schema 的 pattern 兜底；注册是 import 副作用，重复 id 或非法 id 直接抛错。注册表在代码里、不在用户数据里，第三方宿主仍不能自己加（见 decisions）。

选到宿主只决定落点形态，不等于有了一份能跑的 home：managed home 的根、home 段与运行态由 PAL 建，attached home 就是宿主自己的全局目录；装完只得到文件，要跑起来用 `pal start`（按默认模式）或 `pal run`（前台模式）（见 Launcher 词条）。

antigravity 是「没有 home 段」的例子：它没有官方的全局目录重定向变量，PAL 不绑 HOME。项目与 managed 都用工作区布局（`.agents/` + `AGENTS.md`），attached home 才是真实的 `~/.gemini/config`；managed home 的 `pal run <home>` 默认从实例根起 `agy`，让它把实例根当工作区读（可用 `--dir` / launch.json 覆盖）。

home 的宿主形态用 `--host` 选：`install` 只接受宿主名（`dsh` / `claude-code` / `codex` / `opencode` / `workbody` / `hermes` / `antigravity`）；`dir` 只是包内项目目录形态，不是宿主。`instance.json` 仍记 `harness` 字段（值可能含 `dir`）。

### Adapter（适配）

适配是 Pack 与某个宿主之间的翻译：把通用声明换成那个宿主认得的说法。

它只回答这个 Pack 在它上面能落成什么样——每类资源落在哪（`destination`）、指令文件、MCP 写法、技能元数据。

### Environment（环境）

环境是 home 被启动之后的那份运行体：一个 home，加上跑起来的进程与端口。

它同时有三样东西：配置（用哪个 Pack、什么宿主、根与 home 在哪、attached 与否）、数据（home 下的 skills、知识、会话、凭据、缓存）、运行态（进程、端口、地址、最近一次退出）。三样分开存放，运行态不混进配置。

环境不是 Pack 的一份拷贝：同一个 Pack 可以建多个 home，各自装、各自跑；home 也可以完全脱离 Pack 存在（`pal adopt` 接管来的目录）。

### Environment Record（环境记录）

启动器对每个 home 维护两份记录：`instance.json` 只存配置，`runtime.json` 只存运行态。

配置里的 `attached` 标出这个 home 是 managed（缺省 `false`，PAL 数据目录下新建、整根归 PAL）还是 attached（`true`，宿主真实全局目录或 `adopt` 登记的目录，PAL 不拥有它）。`managed` 字段仍保留（`false` = 这个根不归 PAL 整根删；attached 一律 `false`）。dsh 的 attached 记录还可以带可选的 `profile`（那次安装选的 profile；缺省不写 = all），`update` / `verify` / `health` 不带 `--profile` 时沿用它；`update` 显式给 `--profile` 可以换范围，`--profile all` 回到全部已有 profile。记录里另有可选的 `launchProfile`：上一次 `pal start` 真正用的 profile（配置侧，与安装范围分开），重启与看护重起按它回到同一条。

两者之和才是「一份环境」；缺运行态就算坏记录。坏记录只在写命令解析记录时被移进 `.quarantine/`（`listInstances` 的默认）；只读命令（`list` / `ps` / `health` / `show` / `logs` / `run` / `current` / `stop`）只列现状、不搬（见 decisions「只读命令不隔离坏记录」）。

`instance.json` 的 `pack` 是可选字段：`pal uninstall` 成功卸干净（state 里已经没有包）后，记录里的 `pack` / `harnessVersion` / `profile` / `origin.kind='pack'` 一起摘掉，home 仍然存在。此后 `pal list` / `pal show` 不再给出 Pack 身份，`update` / `uninstall` 仍按 state 报「这个目录没有安装记录」；`pal install` 可以再往这份空 home 里装一个包。

### Isolation（隔离）

隔离描述环境的每一层是独有还是跟宿主共用，共五层：装配产物、会话、凭据、取包缓存、宿主运行时。

默认是装配 / 会话 / 凭据每环境一份，缓存 / 运行时共用。策略在**建环境那一刻**快照进记录，之后改全局默认不追溯已有环境。

### Launcher（启动器）

启动器（`pal`）管 home 与安装 target。安装类命令 `install` / `uninstall` / `verify` / `rollback` / `update` 的 target 是 `--home <路径|名字>`（managed / attached home）或 `--project <目录>`（项目）；`install` 不给 target 时在数据目录建 managed 命名 home（`--root <目录>` 可改根，把 home 放到别的盘），`--home` 装进宿主真实全局目录（attached），`--project` 只写项目。home 的写操作（install / uninstall / update / rollback / remove）要求 home 已停，`verify` 允许运行。启动方式由适配器声明为界面（`LaunchMode`，见 contract §0.5）：`pal start <home> --on cli|desktop [--mode <id>]` 选，不写用该客户端的默认界面（cli 即宿主默认）；`pal interfaces <home> --on cli|desktop` 只列这个客户端能呈现的界面（id / surface / ownership / 可用性或不可用原因）与默认，不启动。界面由执行机制 kind 决定固有呈现面与归属（foreground→terminal/handoff、server→web/managed、app→window/delegated），三种 kind 各走一条执行路径：`server`（dsh 的 web、opencode 的 web）交给 core 托管、等 URL，起来后默认用系统浏览器打开页面（`--no-open` 关闭；`--json` 或非 TTY 不打开）；`foreground`（claude-code / codex / opencode / workbody / hermes / antigravity 的 tui）由 PAL 设好该 home 的环境变量后前台 exec 宿主进程，退出即结束（不写 pid、不进 core；attached home 不注入 home 环境变量，工作目录不默认落到全局配置目录、没有 `launch.json` / `--dir` 就用当前目录；managed home 仍注入环境变量；默认 cwd 是当前目录；模式可声明 `cwd: 'home-root'`（antigravity 的 tui）让默认从 home 根起。要落到 home 根用 `--home-root`（只对前台模式），要指定别处用 `--dir`（优先级：`--dir` > `--home-root` > `launch.json` 的 `dir` > 模式的 `cwd` > 当前目录））；`app`（dsh 的 app、codex 的 app）detached spawn、没有 port / url、不归 core 看护：归属 `delegated`，应用自己管存在状态，启动 pid 不参与 `deriveStatus / ps / health` 的存活判断（pid 退场不标 broken / stale / fail）；可执行文件解析统一在 launcher（`apps.ts` / `platform.ts` / `inventory.ts`）：`PAL_DSH_APP_BIN` / `PAL_CODEX_APP_BIN` 等环境变量优先，否则由平台库存按宿主声明的身份数据（`app.sources`：商店包族 `appx` 或传统安装目录 `installDir`）解析候选（带来源）取第一条存在的——codex 只声明包族 `OpenAI.Codex` 与清单入口 `ChatGPT.exe` / `Codex.exe`，库存扫执行别名按 reparse point 目标命中包身份（不依赖别名名字），读不到别名时退到 `WindowsApps\OpenAI.Codex_*\app\` 包目录（上游改别名 / 换版本目录不失效）；存在性判断兼容 MSIX 执行别名（stat 失败退 lstat）。界面可以声明 `available`（当前 home 上能不能用）；客户端能力由 kernel 判（`servesClient` / `interfacesFor` / `defaultInterfaceFor`）：cli 能呈现 terminal/web/window，desktop 只能 web/window；`pal interfaces --on desktop` 只列桌面端能呈现的界面并给默认，桌面端启动一律带 `--on desktop`（不选界面时不带 `--mode`，默认由 CLI 回答）；`pal hosts --json` 给出宿主表与每个 app 模式的入口探测（来源 / 原因），是桌面端宿主页的唯一数据源；dsh 的 app 不按 attached 收窄——窗口的 home 走 `DSH_HOME`，managed 也能起。参数按 kind 收窄：`--port` / `--restart` 只对 server、`--dir` 只对前台模式、`--profile` 只对声明 `usesProfile` 的模式（dsh 的 web），配错都退 2；`--profile` 的解析按「命令行 > 记录里上次启动的 `launchProfile` > 安装记录 `profile`（非 all）> `web` 默认」，落到默认那次会在输出里说明本次用的是哪个（`--json` 不打这行提示），attached dsh 指定的 profile 必须已经存在（`<home>/profiles/<名字>`，由 dsh 第一次启动生成，PAL 不造），不存在退 2、不启动，managed 的实例 home 不核对。`pal run <home>` 是糖：等价于 `pal start <home> --mode <默认前台模式>`，宿主没有前台模式时（dsh 只有 web / app）报错并指向 `start --mode`。每个 home 可以在根下放 `launch.json`（`args` / `env` / `dir`）：`run <home>` 与前台模式会把它合并进去（宿主默认 < `launch.json` < `--dir`），`--init` 生成空模板，`--dry-run` 打印合并后的命令/env/cwd。`adopt` 把已有目录登记成 attached home，`adopt` 与 `install` 默认把新 home 设为它宿主的当前 home；`use` 改当前、`current` 看当前，`start` 不写目标时用当前 home（多个宿主各有当前 home 时要求显式指定）。`list` / `ps` 是纯读：`list` 把坏记录原样列出、不隔离，标出 managed / attached，并给 dsh attached 多一列 profile（记录里的值，缺省 `all`；其它宿主 / managed 是 `-`）；`ps` 默认只出账本（在跑、端口、运行时长、端口冲突、已死的 pid），加 `--refresh` 才按 pid 探测并写回记录。`health` 体检 home（`--hosts` 附带宿主发现；`--leftovers` 只读列出隔离区 / 失败现场 / 归档区，不移动、不删除）；attached dsh 的 MCP 条目会按记录里的 profile（没记就枚举当前磁盘上的所有 profile patch）读回 profile patch 检查，scope 内缺的进 `mcpMissing`，scope 外但当前存在的 profile 进 `mcp.outOfScope`（不是漂移，提示 `pal update --profile <名字>`）。`list --history` 看安装审计；`adopt --scan` 只读扫目录（不接管、不写记录）；`verify --home <名字|路径> --accept` 把当前磁盘状态认作基线；`config <home> --name <新名字>` 只给那份 home 改名。列、复制、迁移、备份、删除与起停看护都在这里：attached home 开放 install / uninstall / update / verify / run 与 remove（只摘记录，目录保留）；clone / backup / restore / migrate 拒绝，因为 PAL 不拥有那个目录。home 是运行入口：要跑起来，就在 home 上发生，不在项目目录里。


实现上分两层：常驻的 core 独占启停与看护（CLI 只是它的客户端；core 没有可发现的命令，进程入口只剩 bin 的内部参数）。core 被杀了由登录计划任务带回来（Windows 且注册过任务时）；其余情况由下一条 `pal` 命令按需拉起。轮询看护只重起 `server` 模式，`app` / 前台实例的进程死了只把记录标成 broken。

### Registry（仓库）

一个用来存 Pack、维护不同版本的目录树：以 Pack 为最基础的操作单元，提供发布与读取。

包版本发布后不可变，改动要发新版本。读端是只读接口，写端是发布流程。

仓库分公开与私有：根目录没有 `.packhub-registry.json` 就是公开仓库，只收 `visibility: public`；写了 `{"apiVersion":"packhub.dev/registry-policy/v0","visibility":"private"}` 才是私有仓库，可以收 private 包。私有不是靠隐藏索引字段实现的——它依赖仓库目录或 URL 本身的访问控制，安装时用 `pal install --index <仓库>/index.json` 指过去。

