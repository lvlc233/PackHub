---
kind: decision
summary: 有意为之的取舍
verified: 2026-12-05
decay: 365
review: 任何一条的前提变了（跨包引用进格式 v0、清单字段增删、锁形状或签名载荷变化、接线规则再变、检查派生规则再变、安装参数或落点归属改名、dsh attached 的 profile 语义变化、升级清理的依据与撤销方式再变、patch 文件的编辑策略再变、路径基准或 state.written 形状再变、安装对象或命令族边界再变、命令层再出现例外、加 mac 门禁、命令面收缩、启动模式语义变化、dsh app 启动的适用范围变化、health 的判据或退出码变化、只读命令的隔离策略变化）
---

# PackHub 的取舍

### 格式 v0 不做跨包引用与继承

来源只指向内容本身：包内文件、代码仓库、包管理器、URL；

没选另一条：跨包引用要先定包身份、传递安装语义与锁的跨包表达——谁负责装被引用的包、两个包要不同版本怎么办、跨包的版本对齐怎么进计划。这些都得在格式 v0 的锁格式里留位置；格式没稳定之前先定，会把形状钉死。

代价：包只能自包含，或所有来源都能在安装时远程取到；reference 模式打包时含本地来源直接失败（`pack` 的 `LocalSourceNotVendoredError`）。复用只能靠重新发布成资源，或让多个包引同一份远程上游。

### 能力用接口令牌命名，接线从 needs 派生

能力名是接口，不是资源类别：`<form>/<name>@<major>`，`form` 闭集 `tool` / `skill` / `content` / `config`（消费形态：工具调用、技能、可读内容、配置），`name` 是 kebab-case 的功能名，`@major` 是接口主版本、从 1 起，不同主版本就是互不满足的两种能力。资源类型（`mcp` / `tool2` / `skill` / `prompt` / `knowledge` / `config`）继续管落点与执行，但不出现在能力名里。接线不再有单独的 `dependsOn`：`needs` 既是能力依赖也决定安装顺序（每个 provider 到 consumer 一条边，成环仍报 `dependency-cycle`）。清单仍是接线的唯一来源——`plan` 打印的接线图由 kernel 的 `describeComposition` 从清单现算，没有 `composition` 块，也不落盘。

没选另一条：继续用 `类型:名字`（`audio:speak`、`tool:repo_search`）；保留 `dependsOn`；给能力加语义命名空间（如 `docs/lint@1`）而不是 form。

`类型:名字` 把资源类型和功能分类混进同一个命名空间：`audio:speak` 的 `audio` 是功能，`tool:repo_search` 的 `tool` 是类型，读令牌的人分不清该按哪种契约匹配，schema 也只能放宽成自由字符串。form 是有限、正交于资源类型的维度，能进 schema 的枚举，读方还能按消费形态分组。保留 `dependsOn` 则纯顺序关系要作者再声明一遍，而能力依赖已经蕴含了这条边；两份声明冲突时还要定优先级，且没有东西检查它们一致。语义命名空间随功能无限分裂，形不成闭集，也没法在计划里按维度分组。

代价：主版本只有整数、没有范围匹配——`needs tool/lint@1` 不满足 `tool/lint@2`，接口升级要所有提供方与消费方同时改；删掉 `dependsOn` 后，两个没有能力关系但必须先写谁的资源没有表达方式，只能靠输出冲突在计划里暴露，或在 `needs` 里编一个假能力来拉边；`form` 让 `knowledge` / `prompt` 在能力层合并成 `content`，落点仍由资源类型决定，两者对不上（如 `prompt` 资源 provides `tool/*`）schema 不拦，靠作者自律；改名是破坏性变更，registry 里已发布的清单要原地迁移并重锁。

### 能力叠加，不做互斥

清单里只有两种接线关系：资源 `provides` 的令牌和资源 `needs` 的令牌。同一令牌有多个 provider 时全部安装——它们不互斥，也没有「这次只装其中一个」的选择；消费者的每个 `needs` 只要至少有一个 provider 就算满足，安装顺序仍是 provider 先于 consumer。中间试过用备选组（`alternatives`）+ `pick` 表达「组内只装一个」，因没有需求证据删除了：registry 里没有包声明过备选组（原先唯一需要选择语义的包也只有一个实现），用户侧也没人要求「装两个会冲突」的表达。

没选另一条：保留备选组 / `pick`（组内成员互斥，`pick` 或唯一成员决定装哪个）。互斥语义要维护组与成员校验、选中状态、排除原因、`--pick` 覆盖、local.yaml 与一组专用错误码；这些成本落在每个用不到互斥的人身上，而「能不能一起装」本应由计划与 verify 用输出冲突暴露，不该让清单预判。能力叠加还能直接表达「两个实现都装」（例如两个 skill 同时提供 `skill/review@1`），互斥模型反而装不下。

代价：清单表达不了「同一能力只装一个」——两个实现提供同一令牌、装一起又冲突时（例如写同一个工具入口），只能靠计划期的输出冲突（`output-conflict`）或运行时暴露，没有清单层的互斥开关。真出现这种需求时，按包拆（一个包只带一个实现）或将来在格式里加显式标记（资源级或能力级的「独占」），现在不预建。删除也是破坏性的：`alternatives` / `pick` 字段、配套错误码与排除原因一起删，已发布清单要迁移并重锁，格式 v0 不给过渡期。

### 安装宿主退出内容层，清单也不再声明支持集

锁只描述内容：`resolved` + `contentHash`（清单 + resolved 的规范化哈希，`lock.ts` 的 `contentHashOf`）。安装宿主是安装参数——`planFor(ctx, { harness })` 在用到它的那一刻现算计划，不传就是平铺目录；签名载荷是 `{pack, contentHash}`（`signature.ts` 的 `signablePayload`）。清单的支持集声明也一起删了：schema 的 `metadata.required` 只剩 `name` / `version`，`additionalProperties: false`，旧清单带 `targets` 判 schema error；registry 索引不再有 `targets` 字段（`build.ts` 的 `buildIndex`）；发布门禁不再要求清单声明支持集，直接按平铺目录干净安装并验证（`run.ts`）；launcher 建/更新环境、runtime 更新直接按选的宿主装——都不再读清单声明。

没选另一条：把每个宿主的计划快照留在锁里（`plan` / `plans` / `planHash`），签名覆盖计划哈希。宿主不是内容：同一份 Pack 装到平铺目录或任一宿主，装的是同一批字节，锁却会随宿主数量膨胀；每个宿主的快照都要在每次清单变化时重算、重核对，签名还要回答「签的是哪个宿主的计划」。把宿主收进安装期后，锁只有一份，内容哈希与宿主无关，`checkLockConsistency(lock, manifest)` 退化成「重算 contentHash」这一条判据。也没选「只把计划移出锁、保留清单的支持集声明」：声明是一份要单独维护的第二真相，每加一个宿主都要改清单、重锁、重签、重发版本，而它最终只用来在计划期拦一下；装不装得成，由落点表和安装结果说了算。

代价：装到不合适的宿主不再在计划期被拦——资源与清单都不声明安装形态，计划里没有任何声明可对。要么装完在 `verify` 暴露，要么按该宿主的落点表装出一份作者没验证过的结果。给已发布包加宿主不再需要发新版本：同一份内容、同一把锁、同一个签名可以按新宿主装（落点由该宿主的适配表决定）。索引和锁里都不再有「这包支持哪些宿主」，用户与读端只能直接按宿主试，无法先筛。签名只证明内容、不再证明某个宿主的安装结果——换宿主不会让签名失效；`diff` 没有锁里的旧计划可读，只能读 state 里安装时留下的 `PlanSnapshot`（没装过就没有旧计划，`diff` 要求先安装）；`verify` 在项目根也按 state 快照复核，包目录模式则现算；发布门禁只验平铺目录这一形态，其余宿主的安装行为只有单测；没有 `contentHash` 的锁是无效锁，registry 门禁报 error（`build.ts` 的 `buildIndex`），必须重跑 `packhub lock`（原来有签名的还要重签）。

### 宿主注册表：核 + 每宿主模块

一个宿主要回答的问题分散在几处：落点表（文件写到哪）、环境 home 与环境变量、可执行名与版本参数、凭据文件、指令文件名、启动模式表、探针配方。上一版把静态知识收进 kernel 的一张 `HARNESSES` 大表（`HARNESS_IDS` / `LAYOUT_VARS` 从表派生，加宿主 = 表里加一行、`Record` / `keyof` 编译期卡完备）。表变大之后，所有宿主的启动模板与探针逻辑挤在同一个文件里，改一个宿主也要在同一处翻，而探针配方还留在 runtime——「加宿主」的边界仍然不是一个模块。

现在改成运行期注册表：`kernel/src/harness/contract.ts` 定义 `HarnessSpec` / `ProbeRecipe` 与 `registerHarness` / `harnessIds` / `requireHarness` / `layoutFor` 等查表 API；每个宿主一个模块（`dsh.ts` / `claude-code.ts` / `codex.ts` / `opencode.ts` / `workbody.ts` / `hermes.ts`），在自己的文件里 `registerHarness({...})`，探针配方随模块走；`harness/index.ts` import 各模块完成注册。加宿主 = 新建 `harness/<id>.ts` + index 一行 import，launcher / runtime / 探针都从注册表查，不用改。注册是 import 副作用：重复 id 或非法 id 在注册时抛错。

没选另一条：保留一张大表，或把宿主描述做成 registry 下发数据 / runtime 插件。大表把一个宿主的全部知识挤在同一个文件里，加宿主改一处但同时改到所有人；数据描述把「怎么装」变成可远程改的输入，要配信任与钉版本，而启动模式、探针配方里还有只能写成代码的行为；runtime 插件要在 kernel 里再开一个执行面（加载时机、失败隔离、版本兼容与信任）。宿主是产品支持集，不是用户扩展点。

代价：`HarnessId` 从编译期联合类型变成运行期 `string`——穷尽性没了，靠 `isHarnessId()` 与 schema 的 `^[a-z][a-z0-9-]*$` pattern 兜底；schema 不能静态枚举宿主名，`scenario.harness` 也只能是 pattern。注册靠 import 副作用：`harness/index.ts` 漏 import 一个模块，那个宿主就不存在，错误只在运行期暴露。第三方宿主仍不能自己加——必须改代码并随 packhub / pal 发版；加宿主仍要动 barrel 的那一行 import。

### 启动模式归适配器

现状：一个宿主的启动方式由它的适配器声明成一张模式表（`HarnessSpec.modes` + `defaultMode`）。每条模式带 `kind`（`server` / `foreground` / `app`）、命令与参数拼法、认地址的正则与超时、要不要 profile、在当前 home 上能不能用（`available`），app 模式另带可执行文件解析（环境变量 + 候选路径）。CLI 只有 `pal start <home> --mode <id>`（不写用默认）与 `--list-modes`；执行路径按 kind 分派：server 进 core 等 URL，foreground 前台 exec，app detached spawn 只记 pid。`pal run` 退化成糖：等价于 `pal start --mode <默认前台模式>`。

没选另一条：继续在命令层硬编码（`--app` 一个布尔参数 + 每个 kind 一条命令：`run` 只跑 TUI、`start` 只跑 server、`--app` 只跑 dsh 桌面端）。硬编码的 `--app` 只对 dsh 有意义，第二个宿主有桌面端（codex）就得再加一个参数或让 `--app` 去猜宿主；「哪种启动方式存在、在什么 home 上成立」是宿主的能力，放在命令层就得每加一个宿主改一次 CLI 与错误文案，同一份知识也会散在 `start` / `run` / `install` 的提示里。也没选「每个 kind 一条命令」（`pal serve` / `pal tui` / `pal app`）：命令面多三倍，`--port` / `--restart` / `--dir` / `--profile` 的适用范围还得在每条命令里各讲一遍，而「这个 home 能不能用这种启动方式」本来就该由适配器回答。

代价：`pal start` 一个命令有三种执行语义（core 看护 / 前台 exec / detached pid），读命令名看不出它会不会阻塞终端，得看 `--mode` 或 `--list-modes`；`--restart` 与 `--port` 只适用于 server、`--dir` 只适用于前台、`--profile` 只适用于声明了 `usesProfile` 的模式，配错都退 2——用法错比命令多；`run` 只是糖，宿主没有前台模式时（dsh 只有 web / app）要指向 `start --mode`；实际启动的模式写进记录（`launchMode`），重启与看护重起靠它回到同一条模式，记录里没这个字段、或者记的是 app / 前台模式时退回「第一条 server 模式」（重启回到 server，不会把窗口重起成网页）。

### MCP 配置按宿主方言

同样是登记一个 MCP server，各宿主放的地方不一样：默认方言是 JSON 的 `mcpServers`（claude-code 的 `.mcp.json`、workbody 的 `.mcp.json` 都走它）；opencode 是 `opencode.json` 里的 `mcp.servers`，条目要转成 `{type:'local',command:[...]}` / `{type:'remote',url}`；hermes 是 `config.yaml` 里的 YAML `mcp_servers`。以前安装期只认一种写法（`layout.configFile` + JSON `mcpServers` + 原样 spec），别的宿主装完 MCP 不生效。

现在宿主注册项可以声明 `mcp` 方言：`file`（写哪个文件，缺省 `layout.configFile`）、`path`（条目挂哪个对象路径，如 `['mcp','servers']`）、`format`（`json` / `yaml`）、`entry(spec)`（条目形状）。计划里的 `register.mcp` 动作带 `path` / `configPath` / `format`，`spec` 已经是转好的条目；安装、卸载、漂移检查都按同一份方言读写。不写方言 = 默认 JSON `mcpServers` + spec 原样。

没选另一条：继续只支持 JSON `mcpServers`，或让每个宿主在 runtime 里各写一套读写分支。只支持一种写法等于把 claude 的形状当成所有宿主的形状；每个宿主一套分支则把「条目挂哪、什么格式」散回各处，卸载和漂移检查还得再对一遍。方言是数据，读写只有一套。

代价：YAML 写回是重新序列化——hermes 的 `config.yaml` 里原有注释与键顺序不保留；workbody 的环境级 MCP 路径（`<home>/mcp.json`）是推断的，没有官方文档确认，真机不对时要改注册项。

### 宿主的项目落点有三态：full / pointer / false

宿主注册项原来隐含「每个宿主都能装进项目目录」：`pal install --project` 只要给了宿主就按落点表物化。实际有两种例外：dsh 的技能与 MCP 挂在 profile（全局），项目里只能写指路块；hermes 只有全局目录（`~/.hermes`，Windows `%LOCALAPPDATA%\hermes`，`HERMES_HOME` 可改），技能在 `<home>/skills`、MCP 在 `<home>/config.yaml`，没有项目级落点，硬装进项目只会写出一份宿主不会读的文件。

现在 `HarnessSpec.project` 是三态：`full`（缺省，项目里注册技能、指令与 MCP）、`pointer`（项目里只写指路块，技能留在全局，安装时提示「要注册用默认 target 建 managed home」；dsh）、`false`（没有项目级落点，`--project` 直接拒绝，提示用 `pal install <来源> --host <id>` 建 managed home；hermes）。

没选另一条：把 dsh 当 full 硬注册技能，或让 `pal install` 也能装进全局 home / 强制所有宿主都提供项目落点。dsh 的技能与 MCP 在 profile 里，项目里注册一份是第二真相，宿主要么不读、要么两处打架；让 install 装全局 home 则把「装进一个目录」的对象扩大到 home，安装 / 卸载 / 回滚都要处理「没有 state 的全局目录」，和 PAL 的环境边界打架；给 hermes 编造项目落点，装出来的东西没人读。

代价：同一个包在项目里与在 home 里能力不同——dsh 的 `--project` 只有指路块，技能要注册得建 managed home，用户得知道 `pointer` 存在；hermes 用不了项目工作流（`--project` / `pal verify --project` / `pal update --project` 都不适用），只能在 home 上装和跑，项目内联调得先建 home。三态是新字段，文档与 `--help` 都要解释「哪些宿主只能建环境」；这轮三个新宿主还没登记凭据清单（`credentialFiles` 为空），备份 / 归档不会剥离它们的凭据，是已知欠账。

### 资源级 targets 与 requires.agent 删除

`resources[].targets` 与清单的 `requires.agent` 都删了：schema 里资源条目不接受 `targets`，`requires` 只剩 `packhub`；registry 索引的 `requiresAgent` 展示字段一起删，`target-mismatch` 与 `agent-target-mismatch` / `unknown-agent` 三个码也不再出现。

删之前，registry 里没有包写这两个字段；仓库里唯一的用例是 `target-trim` 测试里给「桌面版」专用的资源裁剪（那个测试随字段一起删），而桌面版（Electron 壳）已经删了。资源级 `targets` 也和上一条冲突：宿主是安装参数，资源再声明「我只在哪些宿主上装」等于让内容层再管一次安装形态，同一个落点有两处说了算。`requires.agent` 同理：作者写的 agent 偏好只在计划期换一句 warning，装不装得成仍由落点表决定。

没选另一条：留着字段等以后真有人用。空字段要一直进 schema、类型、索引和文档；有人写错时还得解释「为什么写了不生效」，比没有这个字段更贵。

代价：真出现宿主专用资源时，只能按宿主拆包发布；格式 v0 不做跨包引用，共享内容只能在每个包里各带一份。将来若这种需求真的出现，在能力层表达：`host` 作为一个 form，由宿主提供 `host/<harness>@1`，资源用 `optional` 需要它——让「这条资源要哪个宿主」成为接线的一部分，而不是给内容加支持集。

### 命令层是薄壳，例外只剩一处

`apps/local` 的命令只做三件事：解析参数、调一次 runtime / kernel、把结果排版输出。`verify` 的模式分叉（项目根读 state 里的已装包、包目录读清单）已经下沉到 runtime 的 `verifyAt`：命令层不再自己判目录。

没选另一条：把这处判断留在命令层（或让每个调用方各写一遍）。runner 与发布门禁走同一个 runtime，入口选择若由调用方各判一次，同一目录在 CLI 与 runner 里会得出不同结论；收成 `verifyAt` 后只有一处判。

例外：`install` 成功后的审计写入（`appendAudit`）仍在命令里，写失败只 warn，不回滚也不改退出码。

没选另一条：把审计写进 `installPack`。runner 的干净安装与发布门禁都经过它，机器验包的那次安装会写进用户审计，与「用户跑了一次命令」混在一条流里。

代价：审计写入点分散在命令层，每条新命令要自己记得写，不经 CLI 的安装不写审计。

### 检查由程序派生，作者只写推不出来的

`verify` 的检查不再靠作者在清单里写全。漂移段由程序按 state 里的安装记录查磁盘：写过的文件/链接在不在、指令托管块、配置里的 `mcpServers` 条目、宿主侧 MCP 登记、`state` 目录、激活指针。检查段从计划自动派生：带 `integrity` 的 `write` 动作自动生成 `knowledge-integrity`（作者不用写），`verify --probe-mcp` 时每个 `register.mcp` 自动生成 `mcp-ready`（作者不用写）；派生项与作者写的同 `resource` + `integrity` 项去重。作者清单里的 `verify` 只写计划推不出来的两类：`command`（脚本 self-test）与 `scenario`（宿主语义，要真跑一次）。`file-exists` / `config-key` 仍支持，但属于重复兜底，不再推荐。`install` 装后自动复核带派生项，`publish` 门禁在干净目录跑清单检查 + 派生段。

没选另一条：继续让作者写全量检查（每条路径、每个哈希、每个 MCP 都手写）。这些期望值全都能从计划算出来，手写一遍只是把计划里的路径与哈希抄进清单；漏写时验证少查一项，写错时验证会「通过」一份作者其实没要求的内容，比不写更糟。自动段跟着计划走，资源落点或哈希变了，检查自动跟着变。

代价：自动段只知道计划里的事，看不到业务语义——脚本能不能真跑、文档结构是否符合团队约定、宿主有没有真读懂指令，仍只能靠作者的 `command` / `scenario` 或真机探针。`--probe-mcp` 默认关：给每个 MCP 起进程或联网有副作用与耗时，普通 `verify` 与装后复核都不做，要显式加 flag。包内 `checks` 少了以后，验证报告的信息量下降：报告里现在多是自动项，读报告的人不能只按项数判断覆盖度，得知道自动段覆盖的是什么。

### macOS 与 Electron 壳不在当前承诺内

仓库里没有 CI 矩阵（`.github/` 已删），Windows 专属用例只在 `pnpm check` 里跑；Electron 壳与打包脚本已删（PAL-37）。

没选另一条：加一份 macOS 矩阵，或留着壳等以后打包。mac 上的差异是路径分隔符与权限位，Linux 与 Windows 的用例没喂出第三种行为；多一条矩阵要一直有人管，换不到验证（没有使用方）。壳没有使用者、也打包不起来，留着只是一份会腐烂的代码。

代价：mac 上的路径、权限位（私钥 0600 之类）、宿主落点都没有门禁，出问题只能靠人真跑；要桌面壳时从头做。

### 安装归 PAL：packhub 只做生产

`packhub` 与 `pal` 按「生产 / 安装与运行」分：`packhub` 只碰 Pack 的生产面——清单、锁、打包、发布、签名，以及 Pack 目录里的预览（`plan` / `verify`），不写用户目录；装进项目、卸载、回滚、更新已装目录、建 home 与起停看护都归 `pal`，项目安装与 home 安装都在它这里。`pal install` 不写 target 就建 managed 命名 home，`--home` 装进宿主全局目录（attached），`--project` 只写项目；接管已有目录走 `pal adopt`；`pal audit`（现在并进 `pal list --history`）看安装审计（审计由 `pal install` / `pal update` 写），`pal health --hosts` 兼职宿主发现（装没装、版本、能不能起）。`packhub verify` 只验 Pack 目录（检查段）；`pal verify` 验已装目录（漂移 + 检查）。一条命令仍只对一个对象动手：`packhub` 的对象是 Pack，`pal` 的对象是项目或环境。

原来 `packhub install` / `uninstall` / `update` / `rollback` / `diff` 都挂在 `packhub` 下面（它也吃项目目录）。现在项目侧与 home 侧的 `install` / `uninstall` / `verify` / `rollback` / `update` 都由 `pal` 承接，且都收同一组 target（`--project <目录>` 项目 / `--home <路径|名字>` home）：`--project` 只写文件与 `.packhub/state.json`，不建 home 记录；`--home` 写 home 根，要求 home 已停（verify 除外）。`create` 已删，建 home 并装包走不写 target 的 `install`，目录形态走 `adopt`。`diff` 直接删掉——装了什么在 state 里，要和清单比就重新 `plan` / `pal verify`。`packhub audit` 也删了，改成 `pal audit`（审计是 pal 写的东西，看也归 pal；现在并进 `pal list --history`）；`pal doctor` 并入 `pal health --hosts`，health 默认查环境，加 flag 才附带宿主发现。`publish` 门禁里的干净安装仍由 runner 内部做，不走 CLI：它是发布流程的一步，不是用户装包。

没选另一条：`packhub` 保留 `install`，按「项目 vs 环境」分两套入口，或让 `pal` 只做环境。前者要维持两份安装参数、两套退出码与两份文档，而「装进项目」会同时出现在两个命令族的帮助里；后者则让项目侧没有安装入口，`pal install --project` 这种「先装项目、再决定要不要建环境」的用法无处安放。分界线换成「生产 vs 安装与运行」后，用户只需要记：做包找 `packhub`，装和跑找 `pal`。

代价：`pal` 的命令面变大——项目四件套、home 管理与起停看护、`audit` 与宿主体检挤在一个 CLI 里，`pal --help` 要同时讲项目、home、本机状态三类事；README 的承诺从「一条命令装进新项目」改成「packhub 做包、pal 装和跑」，老用户得改习惯。`create` 消失：建 home 并装包走不写 target 的 `install`；要目录形态的 home 仍得先有目录再 `pal adopt`，比一步建多一步。`publish` 与 `pal` 各有一条安装路径：前者是门禁里的内部干净安装，后者是用户可见的安装，两条路径的检查范围不同（发布跑全部清单检查，`pal install` 装后复核只跑只读项），解释成本落在文档上。`packhub` 用户想装包还得多学一个 `pal` 入口。

### 命名 home：managed 与 attached

安装对象从「环境 / 项目」改成「home / 项目」。home 是宿主读的那份安装对象，分两类：**managed home** 由 PAL 在数据目录下按名字新建（默认名 `<host>-<packSlug>`，`lvlc233/doc-review` → `lvlc233-doc-review`），整根归 PAL 管；**attached home** 是宿主真实的全局目录（`--home <路径>`），PAL 只往里装、不拥有它。`install` 的 target 三选一：不写 = managed 命名 home，`--home <路径>` = attached，`--project <目录>` = 项目（不变）；`--host` 三种都必填，`--name` 只配前两种，managed 还可以用 `--from-home <路径>` 沿用宿主全局凭据。`uninstall` / `update` / `rollback` / `verify` 收 `--home <路径|名字>` 或 `--project`。记录里 `attached?: boolean`（缺省 `false` = managed），`list` / `show` 标出来。旧的 `--new` / `--environment` / `--kind` / PAL 的 `--harness` 都删掉。

没选另一条：继续用 `--environment <名字>`（先建/接管一个环境，再往里装），或只做 managed home。`--environment` 是「记录里的名字」，home 落在哪由记录决定；用户要先回答「建一个环境」再回答「装什么」，而 `--new --kind <宿主> --name` 又把同一件事拆成三个词。它装不进宿主真实的全局目录：模型凭据、用户已有配置、宿主的全局 MCP 都在 `~/.config/opencode` 这类位置，环境只能另起一份空 home，用户得手动拷。只做 managed 等于承认「装不进宿主自己的位置」，`adopt` 也只能登记一个空目录，无法承载「宿主本来就在用的 home」。

代价：

- attached 只对已验证全局布局的宿主开放：opencode（`~/.config/opencode`）、hermes（`~/.hermes`）、workbody（`~/.codebuddy`）、claude-code（`~/.claude`，MCP 在 home 旁的 `~/.claude.json`）、codex（`~/.codex`，MCP 是 `config.toml`）、dsh（`~/.dsh`，MCP 是每个已有 profile 的 `cordis.patch.yml`，见「dsh attached 的 MCP 走多 profile patch」）；没验证过的宿主继续拒绝，以后验证一个才加一个 `attached: true`。拒绝发生在写盘之前。
- 危险操作只对 managed，remove 例外地分成两种语义：managed 删整根；attached 只摘记录——按 state 卸包，删 `instance.json` / `runtime.json` / `baseline.json` 与 `.links` / active 指针，目录与用户文件保留（`detached <名字>（目录保留）`），并且要求先 `pal stop`，PAL 不替用户杀进程。clone / backup / restore / migrate 仍对 attached 直接拒绝（`attached home 不归 PAL`），因为 PAL 不拥有那个目录、也不整根搬它；只卸包不摘记录用 `pal uninstall --home <路径>`。代价是 attach 之后仍有两条退出路径（卸包 / 摘记录），用户得知道 remove 与 uninstall 不是一回事。
- 默认名是约定，不是用户起的：managed 默认名冲突仍是用法错（`<host>-<packSlug>`），只能 `--name` 换名、`pal update <名字>` 换版本或 `pal run <名字>` 直接跑。attached 没有 PAL 自己的数据目录可退，默认名又最容易撞上同一宿主的前一份记录，所以冲突时自动尝试 `<base>-attached`，再冲突才退 2 提示 `--name`，并在输出里打印最终用的名字；显式 `--name` 冲突不退让（不替用户改名）。`--name` 与 `--project` 互斥（项目没有 home 名）。
- 全局写盘要有所有权：attached 安装会在宿主全局目录里写 skills、配置（如 `opencode.json` / `config.yaml`）、`instance.json` / `runtime.json` / `baseline.json` 与 `.packhub/`；宿主与别的工具会看到这些多出来的文件。PAL 因此把它们当「宿主的目录」：不删根、不整根备份、不迁移；remove 只把 PAL 自己的记录摘掉。
- attached 的 `run` 不注入 home 环境变量（宿主本来就用它的全局位置），只按 `launch.json` / `--dir` 决定 cwd；`--home` 指到非默认位置时，`run` 不会把宿主指过去，得宿主自己的环境变量或配置生效。
- managed home 想沿用已有全局凭据，加 `--from-home <路径>`：只复制宿主 `credentialFiles` 里登记的文件（相对 home），源不存在就跳过并提示，宿主没登记就什么都不复制；`--from-home` 只配默认 target——attached 的 home 就是全局目录、不需要，`--project` 没有 home 段。PAL 不整目录搬全局配置（会话、缓存、用户自己的配置各归各的）；代价是新 managed home 的凭据是复制而不是共享，宿主那边换了登录状态后要重新带一次。

### 读命令不写盘，动作显式

`pal list` 原来调 `listInstances()`，顺手把坏记录挪进隔离区；`pal ps` 原来叫 `pal status`，一跑就刷新状态写盘。读命令带写副作用，用户只是想看一眼也会改机器状态，脚本里更不敢随便调。现在 `list` 与 `ps` 都是纯读：`list` 把坏记录原样列出来（`坏记录 <目录> <原因>`），不动文件；`ps` 只出账本（在跑、端口、运行时长、端口冲突、已死的 pid），要看最新状态得显式 `pal ps --refresh`——它才按 pid 探测并写回记录。

同一原则落到另外两处：`pal recover` 改名 `pal leftovers`，只读列出隔离区 / 失败现场 / 归档区里的东西，不移动、不删除（原来「recover」听起来像会做恢复，实际只是看；后来 leftovers 并进 `pal health --leftovers`，见「命令面收缩」）；`pal update` 也不再按位置参数猜作用域（现在收 `--project` / `--home`）。

没选另一条：让 `list` / `ps` 继续顺手整理（list 隔离坏记录、status 刷新状态），或让 `update <目录>` 按参数形状猜。读命令的副作用只在「记录坏了 / 进程死了」时发生，那恰恰是用户最不敢让它自动改的时候；猜目录则让一个位置参数同时表示环境与路径，报错信息也得两边解释。显式 flag 多打几个字，换来「看到什么就是什么」。

代价：`list` 不再自动清理坏记录，坏记录会一直出现在列表里，直到人工搬走或修好；`ps` 不刷新时可能显示 `stale`（pid 已死但记录没改），得记得加 `--refresh` 才是最新。`recover` 的老用户要改记 `leftovers`（现在是 `health --leftovers`），且这个名字不再暗示能恢复；`update <目录>` 的老习惯要改成 `--project`，否则会因缺少 target 报用法错。`pal --help` 的参数更多了（`--refresh`、`--project` / `--home`），但每个写操作都只在显式 flag 后面发生。

### health 把记录状态算作体检结论

`pal health` 原来只判 `checks` 里有没有 `fail`：一份 `status=failed` 的记录七项全 `ok`，体检打 ✓、退出码 0，用户得自己把 `pal list` 与 `pal show --json` 两处拼起来才看得到「它失败了、为什么」。现在 `checkInstance` 先推一条 `status` 检查：`failed` / `broken` → `fail`，detail 用 `lastError.message`，没有就退回 `lastExit` 的退出码与时间；`installing` → `warn`（安装没跑完，不是故障）；其余 `ok`；未知字符串按原样报。`pal health` 有任何一条不健康（单条或全部实例汇总）就退 1，stdout 与 `--json` 的形状不变。

没选另一条：继续让 health 只看进程/端口/文件，把状态留给 `pal list`；或把 failed / broken 塞进 `process` / `record` 两条已有检查。前一条让「体检」对失败的实例继续说它挺好，用户得自己拼两个命令；后一条改的是那两条检查各自的语义（`process` 回答进程在不在、`record` 回答记录读不读得了），读端已经按名字盯它们，混进状态后「进程还活着但上次启动失败」只剩一条 fail，说不清是哪件事。

代价：`pal health` 不再恒 0——CI 与脚本里它的成功与否变成「实例是否健康」；只想要数据仍可 `--json` 并按非零退出处理（解析方允许非零退出、照常读 stdout）。`installing` 是 warn 不是 fail，装到一半查体检会得到「N 项需要留意」，得等装完再查才是最终结论。

### 只读命令不隔离坏记录

`listInstances` / `requireInstance` 的默认行为是把扫到的坏记录整根搬进 `.quarantine/`。`pal list` / `pal ps` 早改成纯读，但 `health` / `show` / `logs` / `run` / `current` / `stop` 仍走默认：查一份正常实例时，实例根里另一条坏记录会从 `instances/` 消失，命令输出一个字都不提。现在只读命令显式传 `{ quarantine: false }`，跑完 `instances/` 内容不变；写命令继续用默认（`pal use` / `pal remove` / `pal start` 等仍会把坏记录移走）。`stop` 的记录查询在 core 的 `stopInstance` 里，锁外、锁内、收尾回读三处都显式 opt-out。

没选另一条：把默认反过来（`listInstances` 默认不隔离、写命令各自 opt-in）。那样 `create` / `update` / `remove` 这些写路径都要逐个加参数，漏一个就永久停在「坏记录再也没人清理」，而隔离区没有显式入口；读命令漏传参数的代价只是「坏记录多留一会儿」，两种漏法的代价不对等。

代价：新增只读命令要记得传 `{ quarantine: false }`，漏了就退回旧行为；`pal start` 不带目标时通过 `activeEntries()` 找当前实例，这条路径也按只读走（不再顺手清理坏记录），带显式目标的 `start` 才用写默认。坏记录仍只能人工搬回来——隔离区没有恢复命令。

### 命令面大于 README 的承诺

README 只承诺分工：「packhub 做包与发版，pal 安装与运行」；CLI 的实际面宽得多，覆盖到哪些环节以 `packhub --help` / `pal --help` 为准。

没选另一条：把命令面裁到只留 README 提到的那几个入口，或让 README 逐条承诺命令。裁掉等于砍能力入口（发布、trust 都有测试）；逐个承诺则每加一条命令都要改 README 并保证说明跟得上，而说明在格式稳定前一定会和代码对不上——README 自己的话：错的说明比没有说明更贵。

代价：README 那句分工不构成对任意命令的承诺，命令面每条都得有人核（`--help` 是唯一被测试盯着的出口）；对外解释得靠 `--help`，不能只看 README。

### 命令面收缩：运维命令并进 flag

一级命令里去掉 7 条运维命令：`core` 整条移除（常驻 core 与 coreClient 照旧内部使用，进程入口只剩 bin 的内部参数）；`cache` 移除（取包缓存的代码留在模块里给内部调用，不再有 CLI 入口）；`leftovers` → `pal health --leftovers`，`audit` → `pal list --history`，`scan` → `pal adopt --scan`，`rebaseline` → `pal verify --accept`，`rename` → `pal config <环境> --name <新名字>`。功能都还在，只是从「一个动词」改成「现有命令上的显式 flag」；命令总数由测试与 `--help` 的分组盯，别处不抄数字。

没选另一条：保留这 7 条独立命令，只把帮助里归到「其它」分组。命令数不减少，`pal --help` 仍要把每个运维动作都讲成一个动词；这些动作用的对象又都是现有命令已经管的同一个对象（health 管本机状态、list 管记录、adopt 管接管、verify 管环境体检、config 管环境记录），再各占一个动词等于把「同一个对象」的操作分裂成两处入口。

代价：flag 变多——`health` / `list` / `adopt` / `verify` / `config` 的参数表更长，得读 `--help` 才看得全；发现性降低——原来一眼能看到的 `leftovers` / `audit` 现在要记得挂在哪个命令后面；`core` 不再可手管——`status` / `stop` / `install` / `uninstall` 从命令面消失，进程入口只剩 bin 的内部参数（登录计划任务仍按它拉起），出问题时不能再用 `pal core …` 手动查或停；`cache` 的清理动作没有 CLI 入口，只剩内部 API。

### 路径基准显式化：root / home / absolute

现状：`Destination` 多了可选的 `base`（`root` 缺省 / `home` / `absolute`），计划动作带对应的 `toBase`，`${layout.*}` 按基准给值；`state.written` 从 `string[]` 变成 `[{ path, base }]`。`root` 相对安装根，`home` 相对宿主 home 段（managed 是 `<root>/home/<宿主>`，attached 就是 root），`absolute` 原样使用。默认 root 不写字段，所以同一份清单在现有宿主 / scope 下的动作与改造前逐字节一致。

它解决的问题：claude-code 的全局 MCP 配置是 `~/.claude.json`，在 home（`~/.claude`）的上一级；codex 的全局配置是 `~/.codex/config.toml`。只允许相对安装根的路径时，这两个宿主没法在不伪造目录结构的前提下把 MCP 写到宿主真正读取的位置，`--home` 只能一直拒绝。

没选另一条：只允许 root（维持「计划路径都相对安装根」的单一假设），或让 `claude-code` / `codex` 把配置文件写进 home 再让用户自己做外链。只允许 root 等于把「宿主全局配置可能不在 home 里」这个事实挡在适配器之外，两个宿主永远不可用；写进 home 则是把资源放到宿主不读的位置，装完不生效比拒绝更贵。也没给清单开「任意路径」口子：清单仍然只能相对安装根，`${layout.*}` 插值也只会拿到字符串，不能把动作的基准改成 absolute。

代价：

- **状态形状变化**：`state.written` 从字符串数组变成 `{ path, base }`；旧 state 在读取时按 `root` 归一（不为了读而重写文件），所有用 `written` 的地方（install / uninstall / rollback / doctor / pruneRemoved / baseline）都要按基准解析。`state` 记录新增可选 `home`；`base: 'home'` 缺它直接报错，不猜目录。
- **绝对路径要快照与回滚**：安装根之外的文件不能只靠相对路径重建。generation 增加 `existedExternal` / `createdExternal`，安装前复制到快照的 `external/`，rollback 与失败回滚按绝对路径恢复 / 删除；版本镜像仍只覆盖安装根内（绝对路径不镜像）。卸载按 `written` 删除，共享文件（MCP 配置 / 指令块）按计划里的 key / 块 id 摘除，用户已有内容保留。
- **只允许适配器声明**：非 root 基准只来自 `destination`；计划期校验 `absolute` 必须是绝对路径、`home` 必须有 home 段（`bad-destination-base`）。不限制具体目录，但所有权只认 `state.written` 与计划快照——写错位置时医生与卸载会按记录精确回退，不会「猜一个常见位置」。
- 每个宿主可以按范围给出不同基准（claude-code 的 attached MCP 是绝对路径、codex 的 attached MCP 是 home 下的 `config.toml`），同一份计划快照不再能用「路径字符串本身」判断落点，读端必须先看 `base`。


### 落点归适配器，内核不持有布局

现状：内核里没有布局变量表了。宿主注册项的 `destination(kind, ctx)` 逐类回答 skill / knowledge / prompt / mcp / instruction / bin / config / cache 落在哪（路径相对安装根），`ctx` 只说装到哪种范围（`project` / `home`（managed）/ `attached`）与安装根、home 段。计划按资源类别现问宿主，`destination('mcp')` 连 MCP 方言一起给；`${layout.*}` 插值是这些回答的派生视图（`root` 仍是包自己的 `.packhub` 状态根，不是安装根），平铺目录用内核内置的一份回答。`planFor` 不再收落点覆盖：调用方只传 `harness` / `scope` / `root` / `home`。PAL 不再自己算 skillsDir 一类值，`layout.ts` 只留实例形态与 home 段的查表；host 的 `attached: true` 标出「全局落点已验证」，代替以前「写了 `attachedLayout` 就算支持」的隐式判据。

没选另一条：保留一张 `LayoutVars` 当默认（平铺那份表 + 每宿主叠差量，`layoutFor()` 算出最终值，`instanceLayout` / `attachedLayout` 再按范围覆盖）。那张表把「宿主落在哪」变成内核的数据：某个宿主的全局目录多一层、或某个范围的配置文件在 home 里，就得在内核表上再加一层覆盖；落到哪个范围由调用方拼 `Partial<LayoutVars>` 决定，内核判断不了「这个覆盖对这个宿主成立吗」。attached 的能力也藏在 `attachedLayout` 有没有写里，launcher 只能靠派生结果反推。

代价：每个宿主必须实现 `destination`——加宿主多一个必填函数，八类落点与指令面要按范围自己写清（opencode 的 XDG 多一层、hermes 的 YAML 配置、workbody 的 home 内 `mcp.json` 各在模块里）；`${layout.*}` 不再读一张表，而是每个键现问一次 destination（与动作落点同源，但少了「把全部键摆在一起看」的那份结构）；改落点的成本从内核一张表上移到某个宿主的模块，同一处能看到项目 / managed / attached 三份答案，也更容易只改一份忘了另一份——靠单测按范围逐一对一断言兜住。attached 从「写了 `attachedLayout` 就是支持」变成 `attached: true` 加 `destination` 的 attached 分支，两处要一起改。

### dsh attached 的 MCP 走多 profile patch

现状：dsh 的 MCP 不是一份 `mcp.json`，而是每个 profile 的 `cordis.patch.yml` 里一条 loader 条目（`id: pal-mcp-<server>`、`name: '@deepseek-ai/dsh-mcp-client'`、`config` 里写 serverName / transport / 启动参数）。attached 安装时 `destination('mcp')` 在 plan 期枚举 `<home>/profiles/*/cordis.patch.yml` 里**已存在**的文件（字典序，第一个当主文件；带 `--profile` 时只给那一个），`Destination.paths` / `register.mcp.paths` 带上完整列表；每个文件顶层是 YAML 数组，条目塞进 `insert` 列表，按 `id` 的 `pal-mcp-` 前缀认领所有权，用户自己的 loader 条目原样保留。一个 profile 都没有时不再回退 `profiles/web`：plan 期报 `no-profiles`，让用户先启动一次 dsh 生成 profile（见「dsh attached 的 profile：默认 all，显式选择才收窄」）。

没选另一条：只写 web（最常用的 profile）一份，或按 managed 的做法另生成一份 `pal-mcp.patch.yml` 让每个 profile 引用，或干脆不支持 dsh attached。只写 web 等于「装完在 desktop / headless 里看不到 MCP」，同一个 home 里能力不一致且没有提示；另生成一份共享 patch 需要每个 profile 启动时带 `--patch`，而 attached home 的启动方式不归 PAL（用户直接跑 `dsh`），接线会悄悄失效；不支持 dsh attached 则 `~/.dsh` 里那些本来为它准备的内容（skills / AGENTS.md）装不进去。

代价：

- **profile 事后新增不补**：写的是安装那一刻已存在的 profile。之后 `dsh --profile new` 新建的 profile 没有条目，得重装或手工补。`pal health` 会枚举当前所有 profile 并把缺条目的报进 `mcpMissing`（警告），`pal update` 重算计划时重新枚举 profile，`all` 记录跑一次就能补上；`verify` 只报漂移，不替用户补。
- **多文件所有权**：一个 `register.mcp` 动作对应多个文件，`state.written` 每个文件记一条，撤销载荷带 `paths`（每个文件同一个 `key`）；卸载、升级清理、`pal verify` 的漂移段都要按文件逐个摘 / 逐个查，任一处漏掉就会有一份 profile 静默保留条目。只有一个 profile 时整条链路仍按单文件走（不写 `paths`），旧形状的字节不变。
- **用户文件只动自己的块**：patch 文件是用户可能手写过的 YAML。写 / 摘 `pal-mcp-*` 走文本级编辑：只在文件末尾追加自己的 `- insert:` 项、只摘以 `- id: pal-mcp-…` 起始的那一行块，用户的行、注释、空行与缩进逐字节不动；结构不是预期的顶层块数组（解析失败、锚点 / 流式写法）时退回整份重写并报一条提示（见「dsh patch 按文本编辑，不整份重排」）。managed 那份整份生成的 patch 不受影响。
- **同一份条目要两边一致**：launcher 生成 managed 实例的 `pal-mcp.patch.yml` 与 kernel 生成 attached 的 loader 条目必须同形（serverName 合法化 / 截断、transport 归一、env/headers 字符串化）。纯函数抽到 kernel 的 `mcp.ts`，两边共用；以后改 dsh 的条目形状只改一处。

### dsh attached 的 profile：默认 all，显式选择才收窄

现状：`pal install` / `pal update --home <dsh home>` 支持 `--profile <名字>`。不写 = 枚举 `<home>/profiles/*/cordis.patch.yml`，所有已存在 profile 都装；一个都没有 → plan 期 error `no-profiles`，不再替安装造 `profiles/web`。写 = 只装那一个（`<home>/profiles/<名字>/cordis.patch.yml`），profile 不存在报 `profile-missing`、不创建；名字不是单段目录名报 `bad-profile`；配 `--project`、managed home 或其它宿主是用法错（退 2）。记录（`instance.json`）记 `profile`（缺省不写 = all），`update` / `verify` / `health` 不带 flag 时沿用；`install` 不沿用（缺省语义仍是 all）。`update --profile <名字>` 可以换安装范围，`--profile all` 回到全部已有 profile：旧 scope 的 `pal-mcp-*` 条目按上一版计划快照摘掉，不需要先 uninstall（见「update 可以换 profile」）。`health` 按记录里的 profile（没记就枚举**当前磁盘上的所有** profile patch）读回 `pal-mcp-*` 条目，scope 内缺的进 `mcpMissing`（警告，不阻断 `ok`）；scope 外、但当前存在的 profile 进 `mcp.outOfScope`（不是漂移，见「health 的 outOfScope」）。`verify` 仍只按 state 里的安装记录查漂移，不枚举新 profile。

没选另一条：一个 profile 都没有时继续自动造 `profiles/web`（原行为），或让 `--profile` 顺手创建缺失的 profile。

自动造 web 等于 PAL 替 dsh 编一份默认 profile：dsh 的 profile（web / desktop / headless）由它自己启动时生成，内容与 PAL 造出来的空壳不是一回事，装完 `dsh web` 会拿到这份空壳而不是宿主原本的配置；失败还会被藏起来——用户以为装好了，实际只多了一个 PAL 编的 profile。顺手创建同样越界：profile 是宿主的状态，创建它要写宿主管理的目录与默认内容。

代价：新机器第一次装 dsh attached home 前必须先跑一次 `dsh`（或 `dsh --profile <名字>`）生成 profile，否则 install 退 2；`--profile` 不能用来「先建后装」。装完再新建的 profile 不会在安装时被补，但 `pal health` 枚举当前 profile 时会把缺条目的报出来（warn），`all` 记录跑一次 `pal update` 就补（要装进某一个新 profile 也可以带 `--profile` 换过去）。`profile` 是记录字段、不是 state 字段：`update --profile` 换范围时摘旧条目靠上一版计划快照，没有快照的旧 state 只报 warning、旧范围的条目会留下（与升级清理同一条件）。`verify --profile` 只核对记录（漂移仍按 state 里的安装记录走），不能拿它去验一个没装过的 profile。

### update 的旧产物清理只走计划快照

现状：`pal update` 先按新清单装新版（`installPack`，同名旧 `state.written` 并入新 key），再清「上一版有、这一版没有」的产物。清理交给 runtime 的 `pruneRemoved(root, previous, next)`：`previous` 取 state 里这个包上一版的计划快照（`state.packs[name@version].plan`），删什么由计划动作决定——私有文件整份删、共享配置（MCP 配置 / 指令块）按 key / 块摘，用户自己的条目留下。`--force` 与本地改动检测不变。报告由计划输出推导：`removedFiles` 是上一版产物里这一版不再产出的路径（删除失败的也报），`addedFiles` 是这一版新增的产物。

没选另一条：沿用改造前的做法——把「旧 `written` 里、新计划不再产出」的路径直接 `rmSync`。共享配置文件（`.claude.json` / `cordis.patch.yml` / `opencode.json` / `.mcp.json` 等）本来是多包、多工具与用户共写的：整文件删掉会连用户自己的条目一起没，而且清理逻辑与卸载走两套（按 key 摘 vs 整份删），一处改了另一处不跟。收成 `pruneRemoved` 后升级清理与卸载共用同一份撤销表（`PLAN_OPS` 的 `undo` 与撤销载荷）。

代价：清理的依据从「`written` 并集」变成「上一版计划快照」。旧 state 没有 `plan` 时更新不做任何旧文件清理，只报一条 warning（「旧 state 没有计划快照，跳过旧文件清理；重装一次可恢复完整清理」）——本包旧条目会留在共享文件里、旧私有文件也会留到下一次重装才清；这是刻意的：没有快照时唯一能算出的集合是 `written`，按它整文件删正是要修掉的行为。快照来自安装时写下的计划，Pack 的旧版本必须是由这一版代码（或至少写了 `state.packs[*].plan` 的版本）装的，否则第一次 update 拿不到快照。删除失败的文件不再从 `state.written` 里摘掉（记录「真的删掉了什么」），会留到下一次 update 再试。

### update 可以换 profile：清理安全后才放开

现状：`pal update --profile <名字>` 能把 attached dsh 的安装范围从一个 profile 换到另一个，`--profile all` 回到全部已有 profile。旧范围的 `pal-mcp-*` 条目随旧产物清理一起摘掉（用户自己的条目逐字节保留），`instance.json` 的 `profile` 与 state 的 `written` / 计划快照一起换；不需要先 uninstall。目标 profile 不存在仍是 `profile-missing` 用法错，什么都不写。

没选另一条：继续要求「换 profile 先 uninstall 再 install」，或换范围时按 `written` 整文件删旧 profile 的 patch。

在旧产物清理还是「按 written 整文件删」的年代，这条限制是必要的：换范围≈摘旧范围写的条目，而整文件删会把用户写在同一份 patch 里的 loader 条目一起带走。清理改走 `pruneRemoved(previousPlanSnapshot, nextPlan)` 之后，摘旧范围与升级清理用的是同一份撤销表（共享配置按 key / 块摘），换 profile 的风险与一次普通升级相同，限制失去依据。继续禁止只让人多跑两条命令，还容易忘掉重新 install 新范围。

代价：换范围仍要求目标 profile 已存在（PAL 不创建 profile）；旧 state 没有计划快照时摘不掉旧范围的条目，只报一条 warning（与升级清理同一条件）；`all` 是 `--profile` 的保留值，真有名为 `all` 的 profile 时没法用它指那一个。

### health 的 outOfScope：scope 外不是漂移

现状：`pal health` 对 attached dsh 枚举当前磁盘上的所有 profile。记录 scope 内的 profile 缺 `pal-mcp-*` 条目进 `mcpMissing`（`warn`，不阻断 `ok`）；scope 外、但当前存在的 profile 不进 `mcpMissing`，只进 `mcp.outOfScope`，文本里一行「未安装（scope=web）：desktop」，并提示 `pal update --profile <名字>`。

没选另一条：把 scope 外缺条目的 profile 也报成 `mcpMissing`，或干脆不列它们。

报成漂移等于说「按这个 scope 装的东西坏了」，而按 web 装的记录本来就没动过 desktop——没有漂移可言；每次都报还会把真正的漂移（scope 内条目被删）淹掉。完全不列则让人看不出同一个 home 里别的 profile 还没接线，`pal health` 作为「这台机器现在什么样」的入口就缺一块。

代价：`mcp.outOfScope` 只在 profile-scoped 记录上出现（all 记录没有 scope 外），`--json` 的消费者要知道缺这个字段代表「没有 scope 外的 profile」；文本里那一行是提示不是检查项，不进 `checks`、不影响 `ok`。

### dsh patch 按文本编辑，不整份重排

现状：写 / 摘 dsh `cordis.patch.yml` 里的 `pal-mcp-*` 条目时尽量做文本级编辑——插入时在文件末尾追加一个 `- insert:` 列表项块（顶层缩进按文件现有写法，换行符跟文件走），删除时把 `- id: pal-mcp-…` 起始的那一行块摘掉、包着它的 `- insert:` 项只剩空壳时一并摘掉，用户的行、注释、空行与缩进逐字节不动。前提是文件顶层是块式数组、没有锚点 / 别名 / 显式标签：结构不是预期形状（解析失败、流式数组、复杂锚点）时退回按文档树整份重写，并通过 `onNote` 报一条提示（安装写进动作的 `message`、升级清理与卸载进 `warnings`），不静默。对象配置文件（JSON / YAML 对象）仍按解析-合并-序列化走。

没选另一条：继续用 `parseDocument` 读入再整份写出。它对用户的缩进 / 引号 / 注释位置一律重排，而 patch 文件是用户自己也会写的配置；`[]` 这种流式空数组还会被写成跨行流式结构，越改越难看。

代价：文本级编辑只能认少数形状——顶层不是块式数组、或者用户把我们的条目写成了流式 / 锚点形式，就走回退路径（排版会被重写，提示里说清楚）。追加时新建一条自己的 `- insert:` 项，而不是并进用户已有的 `insert` 列表（`insert` 里可能还有用户的 loader 条目）；同一文件里多个 Pack 各写一条，dsh 会把每条 patch 项都应用，条目按 `id` 认领，行为不变但文件里会出现多条 `- insert:`。替换已有条目时只重建那个 loader 行块（内部缩进用 `yaml` 的默认两空格步长），行首缩进沿用原行。

### app 启动只对 attached dsh

现状：`pal start <dsh home> --mode app` 直接 spawn dsh 的 Electron app（模式声明的 `PAL_DSH_APP_BIN` 优先，其次 Windows 常见安装位置），只对 attached dsh 开放——`available` 在 managed 记录上返回原因，选 app 模式退 2；app 模式不声明 `usesProfile`，也不接受 `--port` / `--restart` / `--dir`（都退 2）。app 不进 core、不分配端口、不等 URL、不打开浏览器，运行态只记 `pid = spawnPid`、`startedAt` 与 `launchMode`，`pal stop` 按 spawnPid 杀，`pal health` 只看进程在不在。

没选另一条：让 managed 也能选 app 模式（把实例 home 用 `DSH_HOME` 指过去），或让 app 走 core 的启动 / 看护。

managed 的 home 是 PAL 数据目录下自己那一段，dsh app 认不认 `DSH_HOME`、认了之后会不会把 desktop profile 写到别处，都还没在真机上确认；未确认就开放，等于把「装进 PAL 数据目录」和「app 读写宿主全局状态」混在一起，出问题时分不清是谁改的。app 也不该由 core 看护：core 的重起走的是记录里那条 server 模式（`--profile` + `--port`），拿它重起 app 会起出一份 web 页面，而不是窗口；所以 app 模式不接 `--restart`，`--port` 也没有落点。

代价：managed 记录暂时没有 app 入口，只能用 `--home` 的 attached dsh，或先 `pal start` 起 web；app 没有 URL / 端口，`pal ps` 的 port / url 为空、`pal logs` 没有启动输出（app 的输出不经过 PAL）、`pal health` 只能看进程在不在，连没连上 provider 看不到；app 的退出事件没有人收，记录要等 `pal ps --refresh` 或下一轮 core 看护才会从 running 变成 broken；`pal restart` 仍按 server 模式重起，不会回到窗口。

### 安装不做可关的校验（没有 `--no-verify` / `--allow-stale-lock`）

现状：`pal install` 只有一条安装路径——锁与清单对不上就直接报错、要求重跑 `packhub lock`；装完总是复核（只读的 `SAFE_CHECK_TYPES` + 计划派生项）。旧 CLI 的 `--no-verify` 与 `--allow-stale-lock` 都不提供。

没选另一条：把「跳过校验」做成安装参数。安装是唯一把外部内容落进用户目录的动作，安装期放行等于把失败推到运行期才暴露；锁过期是内容层的信号，应该回到 `lock` 解决，而不是在安装时绕过。

代价：本地调试一份刚改过清单、还没重锁的包时，必须先跑一次 `lock`；上游变动导致的锁过期也只能重锁。runtime 内部仍有 `allowStaleLock` 选项（`updatePack` 这类调用点用），CLI 不暴露。

### core 走回环 HTTP，不共享内存或命名管道

现状：core 是单例常驻进程，抢 `<PAL home>/core.lock`，把地址与 token 写进 `core.json`；CLI 用 `GET /health` 与 `POST /rpc` 发 start / stop / restart / watch / status / shutdown。

没选另一条：命名管道（Windows 上要另一套读法）或进程内共享。这里只需要本机进程之间说几句 JSON，HTTP 足够；换 transport 也只动一处。

代价：多一个回环端口和一份明文 token；同机能读 `core.json` 的进程就能发命令。

### core 由登录计划任务拉起，不靠父进程看护

现状：Windows 上注册当前用户的登录任务（InteractiveToken），异常退出按 `PT1M` 重起；非 Windows 没有自动拉起，靠下一次 `pal start/stop/restart` 的 `ensureCore` 按需起。

没选另一条：父进程看着。父进程自己就是客户端，它退出正是 core 要活下来的原因。

代价：Windows 只在登录后存在任务；非 Windows 有崩溃空窗，看护要等下一条命令。注册入口是隐藏的 `__core install`，`pal core` 已从命令面移除。

### 宿主环境变量走白名单

现状：`hostEnv` 只保留白名单（PATH / PATHEXT / SystemRoot / ComSpec / TEMP / USERPROFILE / 代理 / LANG / LC_*），再叠 homeEnv 与显式 extra。

没选另一条：整份继承 `process.env` 再剔敏感键。黑名单要一直追新凭据名，漏一个就把密钥带进宿主。

代价：白名单没列的变量传不进去（宿主新加的、厂商自定义的），只能改代码或让宿主从自己的配置读。

### 旧格式不做兼容：读端不认就报错或按缺省处理

现状：`apiVersion` 不是 v0 直接拒绝；`state.written` 的旧 `string[]` 是唯一兼容读（按 `base: 'root'`）；PAL 记录、版本记录、旧计划快照里的 `target`、旧数据目录路径都不迁移——读端当没有、当平铺或当全私有。

没选另一条：给每个旧形状写迁移与特判。格式 v0 期间字段还在变，迁移代码会随格式一起烂；错读比不读更贵。

代价：升级后旧安装要重装或重建记录；旧数据目录不被认出来，用户要重新 `pal adopt` 或搬数据。

### 签名与归档的位置：旁挂文件、从版本目录打

现状：签名写 `packhub.signatures.json` 旁挂文件，不写进 `packhub.yaml`；registry 的归档只从版本目录打（发布、`registry:pack`、重锁都走 `packVersionArchive`）。

没选另一条：签名内联进清单；从包源目录打归档。内联会让「补一个签名」改掉清单哈希；源目录的锁可能还没刷新，打出来的东西和索引对不上。

代价：多一个文件要随包带走；`packhub pack` 仍能从源目录打（作者本地产物，不是 registry 分发物）。

### 未指定宿主时沿用上次安装的宿主

现状：`pal update` 不写宿主时沿用记录里的；runtime 的 `updatePack` 按上一版计划快照的 `harness` 兜底，旧快照没有 `harness` 时当平铺目录。

没选另一条：每次更新都要求显式宿主，或默认平铺。要求显式让「只换版本」多打一个参数；默认平铺会把 claude-code 的投影换掉。

代价：记录或快照丢了就退回平铺，旧宿主安装要重装成带 `harness` 的快照。

### 没有计划快照时按全私有处理，宁报冲突

现状：老 state 没有 `plan` 快照时，升级清理不做（只报 warning）；判断文件归属时按「全私有」——宁可报所有权冲突，也不按 `written` 整文件删。

没选另一条：按 `written` 整文件删。共享配置里还有用户与别的包的条目，整文件删正是要修掉的行为。

代价：老 state 第一次 update 清不掉旧文件，可能看到冲突提示，重装一次才有完整清理。

### runtime 保留两个 kernel 符号的再导出

现状：`@packhub/runtime` 显式再导出 `loadManifest` / `loadPack`（来自 kernel），新代码应直接从 `@packhub/kernel` 导入。

没选另一条：删掉这两个再导出。launcher 的调用点还从 runtime 取，删了要同时改调用点。

代价：同一函数有两个导入路径，读代码时要确认拿到的是同一个实现。

### 不写面向使用者的说明，直到行为稳定

现状：`docs/` 只留概念、契约、决策三份；怎么装、参数什么意思、怎么写包，看 `--help`，不写说明文档。

没选另一条：先写用户文档再随行为改。行为还在变，说明一定会和代码对不上；错的说明比没有说明更贵。

代价：用户只能靠 `--help` 与源码；命令的解释成本落在帮助文案上。

### 看护只重起 server 模式

现状：轮询看护只对 `server` 模式重起；记录里 `launchMode` 指向 `app` / 前台模式时，进程死了只写 `broken`，`watch-exit` 记 `not-restartable`。`launchMode` 缺失或宿主没有这条模式时按 server 处理。

没选另一条：沿用「记录里不是 server 就退回第一条 server 模式」。dsh 的窗口实例（app）与终端实例（前台）由用户自己启停，看护按 server 重起会把窗口换成一个 web 服务，还会把 `launchMode` 改成 web，用户下次看到的是一份没请求过的服务。

代价：「app / 前台实例崩了」不再被自动带回来，用户要自己重起；旧记录没有 `launchMode` 时仍可能按 server 重起（无法区分）。

### 重起预算按连续崩溃算

现状：成功启动时把 `lastExit.restarts` 归零，`maxRestarts` 只数连续崩溃次数。

没选另一条：让 `restarts` 终身累计。那样一次历史故障会把预算永久吃掉，`on-failure` 的实例最终不再重起，而记录上看不出原因。

代价：频繁崩溃但每次都能短暂起来的实例会一直重启（预算每次成功都被清零），要靠日志或 `pal ps` 观察。

### 配置形状不对就失败，摘除按字节还原

现状：写 MCP 对象配置时，文件顶层或 `configPath` 上的父容器不是对象（数组 / 字符串 / 数字）就报错、本次安装按快照回滚，不静默替换成 `{}`；摘条目只清理由自己摘空的容器；指令块与 TOML 托管块只删块本身和追加时写的那个换行，块外字节逐字节保留。

没选另一条：覆盖 / 跳过坏形状，或整份重排。用户的配置文件可能与别的工具共用，静默覆盖或递归清空对象会吞掉不属于本工具的内容；整份重排（折叠空行、trim、丢注释）会让「装一次再卸」回不到原文。

代价：用户必须先手动修好形状不正确的配置才能装；本次修复之前写入的托管块，卸载后可能留下一个换行（v0 无兼容承诺，不做迁移）。

### start / stop 在实例根上串行

现状：同一实例的 start 与 stop 先按实例根进进程内互斥，再进 `.pal-lock.json`；进锁后重新读记录再判 pid / 端口 / profile。两条并发 `pal start` 只有一个 spawn，第二个稳定得到 `already-running`；start 进行中的 stop 排队等它收尾。

没选另一条：只靠 `.pal-lock.json`。CLI 只是 core 的客户端，start / stop 都在 core 这一个进程里执行；文件锁在本进程已持有时按嵌套放行，拦不住同一进程里的两条并发 RPC。

代价：长启动（等 URL 最多 30s）期间同一实例的 stop / remove 要排队或得到 `busy`；跨进程锁的持有面从「install / update / remove / migrate」扩到「start / stop」。

### launchProfile 记在运行侧

现状：`pal start` 成功后把本次解析出的 profile 写进记录的可选 `launchProfile`（配置侧，与 `launchMode` 同级）；重启与看护重起按 `--profile > launchProfile > 安装 profile（非 all）> web` 解析。

没选另一条：复用安装记录里的 `profile`。`profile` 是安装范围（可能是 `all`），写进启动选择会改掉 `update` / `verify` / `health` 沿用的安装语义，让「上次用哪个 profile 起」和「装到了哪些 profile」变成同一个字段。

代价：记录多一个字段、解析多一层；`pal start` 的人读提示「本次用 profile=web」只在第一次落到默认时出现，之后记录里已有 `launchProfile`，不再打印。

### 下载有超时与上限

现状：`runtime` 的下载默认整个请求 + 读取 60s 超时、响应体上限 512MB；超时、超限、完整性不匹配、写盘失败都不留半份目标文件。`resolveWithin` 在字符串越界检查之外再做真实路径比较，根内指向根外的符号链接一律拒绝。

没选另一条：不限时、不限量，失败后留着半份文件。慢服务器会把安装挂住，超大响应会吃满磁盘；半份文件会被后续的 unpack / verify 当成有效内容。

代价：慢网或超大制品（超过 512MB）需要调大 `DownloadOptions`；真实路径比较在根不存在时退回字符串比较（没有可比对的基准）。

### 门禁与退出码按错误来源分档

现状：registry 的不可变核对只在「非 git 工作树 / 没有 HEAD / 文件不在 HEAD」时降级为 warning；在 git 工作树里、文件在 HEAD 却读不出内容（对象损坏或权限问题）是 error，索引不写盘。`packhub publish` 的前置条件错（清单 / 包名 / visibility / 版本已存在 / 锁过期）退 2，runner 校验不过、网络、写盘退 1；`packhub lock` 的网络与写盘错退 1，清单 / 锁 / 用法错退 2。

没选另一条：不可变核对读不到就一律 warning；或把 publish 的所有失败都归一类。前者会让「对象损坏」与「新版本没提交」看起来一样；后者让脚本无法区分「改输入能过」与「重跑就好」。

代价：退出码的分档要在 registry 的 `PublishError` 与 CLI 的映射两处保持一致；git 对象损坏这类分支只能靠注入探针测试。

### Studio 不伪造 registry 的 verify 报告

现状：`apps/packhub-studio` 交出的 zip 里写 `rehearsal.json`（`packhub.dev/studio-rehearsal/v0`，`provenance: packhub-studio`，`authoritative: false`，含 Studio 口径的 `contentHash` / `studioPlanHash` / 检查 / 落点），不写 `verify.json`，也不写 `planHash`。registry 收包后重新验证、生成自己的 `verify.json`；Studio 只显示自己的排练记录。

没选另一条：在浏览器里复刻内核的 `buildPlan`，让 `planHash` 与 `pnpm packhub plan` 逐字节一致。Studio 是 `file://` 静态页，没有内核；复刻等于把 core 的计划算法在 app 里再实现一份，两份一旦漂移就是更贵的假绿。

代价：zip 里的证据不是权威报告，安装者 / registry 需要重新验证；界面、README 与复跑 QA 都要把这条边界说清。

