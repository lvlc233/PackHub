---
kind: contract
summary: 格式 v0 的数据形状与格式层不变量
verified: 2026-12-05
decay: 365
review: 格式升版、字段增删、apiVersion 变化、命令输出形状变化时
---

# PackHub 契约

## 0 版本

三类版本：产品、api版本（格式）、包。apiVersion 的具体值见下面两张表。

| 类别 | 是什么 | 写法 | 唯一来源 |
|---|---|---|
| 产品 | 整个工具的版本，问「行为有没有承诺」 | `0.0.x`（范围）/ `0.0.1`（具体） | 仓库根 `package.json` |
| api版本（格式） | 带有 `apiVersion` 字段的文件所用的格式；所有契约现阶段统一为 v0 | 全串 `packhub.dev/<契约>/v0`；正文写「格式 v0」，不写单独的 `v0` | 下面两张表的 apiVersion 与 schema |
| 包 | 包内容的版本，问「这是哪一版内容」 | `scope/name@x.y.z` | 清单的 `metadata.version` |

**Pack 格式**：

| 契约 | apiVersion | 位置 |
|---|---|---|
| 作者意图 | `packhub.dev/author/v0` | `pack.yaml`（作者写；编译成 v0 清单与锁，见 §1.0） |
| manifest | `packhub.dev/v0` | `packhub.yaml` |
| plan | `packhub.dev/plan/v0` | 用到时现算（`--json` 输出；不进锁） |
| lock | `packhub.dev/lock/v0` | `packhub.lock.json`（形状见 §3：`resolved` + `contentHash`） |
| state | `packhub.dev/state/v0` | `.packhub/state.json` |
| index | `packhub.dev/index/v0` | `registry/index.json` |
| verify 报告 | `packhub.dev/verify/v0` | `verify.json` |
| 资源目录 | `packhub.dev/resources/v0` | `registry/resources.json` |
| 签名旁挂 | `packhub.dev/signatures/v0` | `packhub.signatures.json` |
| 版本记录 | `packhub.dev/version/v0` | `.packhub/versions/<pack>/<ver>/record.json` |
| 激活指针 | `packhub.dev/active/v0` | `.packhub/active.json` |

**PAL 本地记录**：

| 记录 | apiVersion | 定义 |
|---|---|---|
| home 配置与运行态 | `packhub.dev/instance/v0` | `packages/launcher/src/records.ts` |
| core 握手 | `packhub.dev/pal/core/v0` | `packages/launcher/src/core.ts` |
| home 基线 | `packhub.dev/baseline/v0` | `packages/launcher/src/baseline.ts` |
| home 备份 | `packhub.dev/instance-backup/v0` | `packages/launcher/src/backup.ts` |
| home 模板 | `packhub.dev/instance-template/v0` | `packages/launcher/src/template.ts` |
| 私有来源凭据 | `packhub.dev/credentials/v0` | `packages/runtime/src/credentials.ts` |
| 持久信任公钥 | `packhub.dev/trust/v0` | `packages/runtime/src/trust.ts` |


## 0.5 宿主启动模式（`LaunchMode`）

`HarnessSpec.modes` 是适配器声明的启动方式表（`packages/kernel/src/harness/contract.ts`），同时也是宿主能呈现给用户的**界面**清单（mode id = 界面 id）。CLI 用 `pal start <home> --on cli|desktop [--mode <id>]` 选；`pal interfaces <home> --on cli|desktop [--json]` 只列这个客户端能呈现的界面与默认（不启动、不要求 `--mode` 合法）。模式 id 在同一个宿主里唯一，注册时校验（重复 id、`defaultMode` 指向不存在的模式都直接抛错）。

| 字段 | 形 | 含义 |
|---|---|---|
| `id` | string | 模式 / 界面 id（`web` / `app` / `tui` …），`--mode` 收的值 |
| `label` | string | 人读名字（界面下拉、错误信息） |
| `kind` | `server` \| `foreground` \| `app` | 执行机制（core 托管 / 前台 exec / detached app）；它决定界面固有的 `surface` 与 `ownership`（见 `interfaceTraits`） |
| `command` | string? | 可执行文件名；不写用 `HarnessSpec.executable` |
| `args` | `(ctx: StartContext) => string[]`? | 参数拼法；不写 = 不带参数 |
| `url` / `readyTimeoutMs` | RegExp? / number? | 只有 `server` 用：从启动输出里认地址、等地址超时。地址只认本机服务（`127.0.0.1` / `localhost`）；多条候选时按「端口 = 本次端口 > 带 token > 最后出现」选，一条本机地址都没有就保持 `url` 为空，不拿日志里的 registry / npm 链接兜底 |
| `cwd` | `'home-root'`? | 前台模式默认从实例根启动；可被 `--dir` / `--home-root` / launch.json 的 `dir` 覆盖 |
| `usesProfile` | boolean? | 这条模式读 `StartContext.profile`；不写 = 给它 `--profile` 是用法错 |
| `available` | `(ctx: LaunchAvailability) => true \| string`? | 当前 home 上能不能用；string 是不可用原因 |
| `app` | `{ env: string; sources: AppSource[] }`? | 只有 `app` 用：先看环境变量 `env`；没有它时由平台库存（`launcher/src/inventory.ts`）按 `sources` 的**身份数据**解析入口（带来源，按优先级）：`appx { family, entries }` 按 Windows 商店包族 + 清单入口匹配（扫执行别名按 reparse point 目标命中包身份，不依赖别名名字；退到 `WindowsApps\<family>_*\app\<entry>` 包目录），`installDir { env, dir, exe }` 是传统安装器的环境变量根 + 产品目录 + 可执行名。宿主模块只写数据，不碰 fs / 路径拼法 |

**呈现界面模型：客户端能力 + 生命周期归属（单一权威，界面不猜）**

- `interfaceTraits(mode)`：由执行机制 `kind` 给出界面固有属性 `{ surface: 'terminal' | 'web' | 'window', ownership: 'managed' | 'handoff' | 'delegated' }`：foreground→terminal/handoff、server→web/managed、app→window/delegated。
- 客户端 `PresentationClient = 'cli' | 'desktop'`：`cli` 能呈现三种面；`desktop`（没有真终端的图形界面）只呈现 `web` / `window`。`servesClient(mode, client)` 判一条，`interfacesFor(spec, client)` 按声明顺序给列表，`defaultInterfaceFor(spec, client)` 给默认（宿主默认界面客户端能呈现就用它，否则第一条能呈现的；只有终端界面的宿主 → `undefined`）。**不再有 `desktopLaunchable` 这类桌面专用规则、模式上的 `desktop` 布尔或每个客户端一个 `xxxDefaultMode` 字段。**
- launcher 的 `resolveInterfaceFor(record, client, requested?)` 是唯一选择入口：显式 `--mode` 必须存在、这个客户端能呈现、当前 home 可用；不写用客户端默认（`defaultClientInterface`：宿主默认界面可呈现且可用就它，否则第一条可用的）；一条能呈现的都没有 → `invalid-input`（如“桌面端没有能呈现的界面（只有 terminal）”，提示 `pal run <实例>`）。`--on` 默认 `cli`；CLI 不写 `--mode` 的语义仍是“该客户端的默认界面”（cli 即宿主默认）。
- 桌面端**每个 `start` 都带 `--on desktop`**：不选界面时不带 `--mode`（由 CLI 回答默认），不自己判断 surface / 默认值、不做旧形状兜底；界面列表只读 `pal interfaces <home> --on desktop --json` → `{ harness, label, client: 'desktop', default, interfaces: [{ id, label, surface, ownership, default, available, reason? }] }`。
- 桌面应用入口解析统一在 `launcher/src/apps.ts`（`resolveApp`）：环境变量优先（显式指了就以它为准，不静默回退）→ 适配器 `locate` 的候选按存在性取第一条 → 带上来源（启动事件 `app-start.source`、`pal hosts --json` 的 `desktop.apps[].source`）；存在性判断走 `launcher/src/platform.ts`（`stat` 失败时退回 `lstat`，兼容 MSIX 执行别名这类 reparse point）。
- `pal hosts [--json]`：宿主发现（只读）——宿主表 / CLI 探测 / 版本 / 桌面端能呈现的界面与默认 / 桌面 app 入口解析的唯一来源（`desktop.modes` 只列桌面客户端能呈现的界面，每条带 `surface` / `ownership`）；`pal health --hosts` 打印同一份 `hostDiscovery()`。加宿主只需在 kernel 注册模块（含界面表与 `app.sources` 身份数据），桌面端宿主页经 `pal hosts --json` 自动拿到，不维护第二张表。
- `pal interfaces <home> --on <client> --json` 与 `pal hosts --json` 顶层带 `protocol`（CLI ↔ 桌面端 JSON 协议版本，当前 1）与 `build`（bundle 内容哈希，来自 `dist/local/build.json`；源码直跑 = `dev`）。`pal --version --json` 给 `{ version, protocol, buildId }`。桌面端 `services/pal.js` 只认相同的 `protocol`，不一致抛 `protocol-mismatch`（明确指去 `pnpm release:local`），不猜旧形状。
- **生命周期归属**：`managed`（server）由 core 看护；`handoff`（terminal）退出即结束；`delegated`（window / app）由应用自己管存在状态（单实例、再次呈现只是唤起）——启动 pid 只作启动记录 / `stop` 参考，`deriveStatus / statusView / ps / health` **不按它判死活**（pid 退场不标 broken / stale / fail）。

`StartContext` 是 `args(ctx)` 的入参，PAL 在 spawn 前构造：

| 字段 | 形 | 含义 |
|---|---|---|
| `port` | number | 本次分配的端口（server 模式必须监听它）；非 server 模式传 0 |
| `root` | string | 实例根 |
| `home` | string? | 实例自己的 home 段；没有 home 的宿主不写 |
| `patchFile` | string? | 额外补丁层（dsh 的 MCP 接线走 `--patch`） |
| `profile` | string? | 启动用的 profile；只有 `usesProfile` 的模式读它 |

`LaunchAvailability` 是 `available` 的入参：`attached`（这份 home 是不是宿主真实全局目录）、`home`、`profile`（记录里的值）。解析在 launcher 的 `launchModes.ts` → `resolveInterfaceFor(record, client, requested?)`：显式 `--mode`（界面 id）> 该客户端的默认界面（`defaultClientInterface` 结合 `available`）。不存在 / 这个客户端不能呈现 / 当前 home 不可用 / 一条能呈现的都没有，一律退 2，并给出适配该客户端的可选值或原因。

**`--mode` 的用法边界**（CLI 在拉起 core / spawn 之前核对，配错一律退 2）：

| 参数 | 只对哪种 kind 有效 | 配错时 |
|---|---|---|
| `--port` / `--restart` | `server` | 前台 / app 没有端口、不进 core 看护 |
| `--dir` | `foreground` | server / app 的 cwd 由 PAL 定在 home 根 |
| `--profile` | `usesProfile` 为 true 的模式（dsh 的 web） | app / 前台模式自己管状态 |

`profile` 现在只有 dsh 的 web 模式读。解析在 launcher，按 `pal start --mode web --profile <名字>` > 记录里的 `launchProfile`（上次启动真正用的那条）> 安装记录里的 `profile`（`all` = 没记，跳过）> 默认 `web`。`all` 不是可启动的 profile：记录是 `all` 时落回 `web`，显式 `--profile all` 退 2（一次只起一个）；kernel 的 dsh 参数对 `all` 同样落回 `web`。attached dsh 在 spawn 前核对 `<home>/profiles/<名字>` 存在，不存在报 `invalid-input`（退出 2）、不创建、不 spawn；managed 的实例 home 不核对（profile 由实例自己第一次启动生成）。

dsh 的 web 模式 argv 形状固定为 `--profile <名字> [--patch <文件>] --no-open --port <端口>`：`--profile` / `--patch` 必须在子命令参数之前，否则会被当成 web app 自己的参数。

三种 kind 的运行态：

| kind | 谁托管 | 落进记录的东西 | 起完默认动作 |
|---|---|---|---|
| `server` | core（等 URL、按 `--restart` 看护） | `pid` / `spawnPid` / `listenPid` / `port` / `url` / `launchMode` / `launchProfile`（模式有 profile 时） | 用系统浏览器打开 `url`（`--no-open` 关） |
| `foreground` | 当前终端（stdio 继承、退出码透传） | 不写运行记录（进程退出即结束） | 无 |
| `app` | PAL 只 spawn + 记 pid（spawn 时把宿主 home 环境变量指到记录里的 home） | `pid` / `spawnPid` / `launchMode`（**没有** `port` / `url` / `listenPid`） | 无（窗口由 app 自己开） |

`app` 模式没有 URL：`pal ps` 的 port / url 为空、`pal logs` 没有启动输出、`pal health` 只看进程在不在。`pal restart` 只走 `server` 模式（记录里的 `launchMode` 是 server 时回到那一条，是 app / 前台模式时退回默认 server 模式），不会把 app 重起成网页。

`app` 的 home 走环境变量：spawn 时把宿主的 home 变量（dsh 是 `DSH_HOME`）指到记录里的 home，attached 与 managed 实例用的是同一条启动方式，窗口读的就是这个实例的 home（技能、`AGENTS.md`、profile）。代价在 app 自己的状态上：dsh 的 `profiles/desktop` 由窗口第一次启动时生成、PAL 不写它；窗口认不了 `--patch` 那层 MCP 接线，要 MCP 用 server 模式。父进程的 `DSH_*` 会话事实（`DSH_PROFILE` / `DSH_PROFILE_DIR` / `DSH_SESSION_ID` / `DSH_WEB_URL` / `DSH_SHELL`）与 `ELECTRON_RUN_AS_NODE` / `NODE_OPTIONS` 都不传给窗口。dsh 的桌面 app 是 Electron 单实例（锁在 userData，与 `DSH_HOME` 无关）：PAL 给每个实例传自己的 `--user-data-dir=<root>/.packhub/app-data`，所以不同实例可以各开一个窗口；同一个实例已经在跑时 `pal start --mode app` 按 `already-running` 拒绝，手工用同一 userData 再起一份时新进程把焦点交回已有窗口后自己退出。

轮询看护只重起 `server` 模式：记录里的 `launchMode` 指向 `app` / `foreground` 时，进程死了只写 `broken`（清 pid / port / url），并追加 `watch-exit` 事件（`reason: 'not-restartable'`）；`launchMode` 没记或宿主没有这条模式时按 `server` 处理。


## 1.0 作者意图（`packhub.dev/author/v0`）

作者写 `pack.yaml`，形状在 `packages/authoring/src/types.ts`，加载与校验在 `src/intent.ts`。顶层字段：`apiVersion` / `pack` / `about` / `adjust` / `parts` / `checks`。

```yaml
apiVersion: packhub.dev/author/v0
pack:
  name: acme/review-kit
  version: "0.1.0"
  title: 评审工具包
  visibility: private
about: 这个包做什么
adjust:
  exclude:
    - part: stale-rules
      reason: 与 rubric 重复
  tune:
    - part: lint
      config: { args: ["--config", ".packhub/config/lint.json"] }
  patch:
    - part: rubric
      at: "# 评审标准"
      with: 换成团队自己的评审标准。
parts:
  - id: guide
    kind: doc
    from: ./GUIDE.md
    summary: 先读它
  - id: review
    kind: skill
    from: ./skills/doc-review
  - id: lint
    kind: mcp
    from: npm:@dougis/markdown-lint-mcp@1.0.5
  - id: rubric
    kind: doc
    from: ./docs/rubric.md
    role: knowledge
checks:
  - run: ["node", "{{parts.review.dir}}/scripts/check-structure.mjs"]
```

不变量：

1. 必填只有 `apiVersion` / `pack.name` / `pack.version`；`parts` 可以为空，未知字段报错，带文件名、行号、字段与修法。
2. `parts[].kind` 是**标签**（小写字母、数字、`-`），不是枚举：`skill` / `mcp` / `doc` / `command` / `config` 只是已知词表，便于理解，作者可以写任意标签。未知标签给一条 warning，编译成默认 `knowledge` 资源；标签原值随资源进 v0 的 `resources[].tags`，交给宿主适配器认领（§1 不变量 5）。宿主没有为它声明落点时由包自己收着（`destinations.ts` 的 `PACK_PATHS`）。`from` 只认 `./` / `npm:` / `https://` / `github:`（`github:` 只用于技能）。
3. 作者不写令牌，也不写资源之间的依赖：资源按清单顺序独立安装，装不装只由作者的选择决定。
4. `{{parts.<id>.dir|file|entry|config}}` 只允许出现在 `checks.run` 与 `about`；编译成 §2 里的 `${layout.*}`。
5. `https` 来源必须带 `integrity`，或 `build --fetch` 现算；`import` 保留作者写的摘要并校验。
6. 意图编译成 §1 的 v0 清单与 §3 的锁；`build` 产出 `build/v0` 与 `.phub`。同一意图两次 build 的 `build/v0/*`、`build/stamp.json` 与 `.phub` 字节一致（归档不写 mtime）。
7. **`adjust` 是作者对材料的调整**，只有三种：
   - `exclude`：不装某个部件，记 reason。
   - `tune`：只并 MCP 参数（`config`），不改正文。
   - `patch`：改正文，`part` + `file` / `at` / `nth` / `where` / `with`（文本替换或 `null` 删除）；对象参数不再接受，参数走 `tune`。编译成 v0 的 `modify`，原件不动。
8. `about` 只是一句描述，进 `metadata.description`；不再生成作者手写的前置上下文（`context` 已删除）。
9. `import` 只做它能做的：`install.exec` / `scenario` / 四种旧检查类型 / 被引用的 `vars` 显式拒绝；未知或推断的字段不静默映射。
10. **Pack 不管理资源依赖。** `provides` / `needs` / `optional` / `wire` 已从作者面与清单里删除；旧清单带这些字段会被点名拒绝。资源运行时需要另一个资源，是资源自身的打包问题，不属于 Pack。
11. **调整层不编码运行顺序、固定产物链或循环。** 运行期用哪些能力、按什么顺序、组合几次，由 agent 按任务决定。内核只保证安装与卸载可逆。
12. `AUTHOR_NOTES.md` 是作者私有备注：工作台里可编辑；不进 `.phub`、不安装、agent 看不到。它不是清单字段，也不是资源。

## 1 Manifest（`packhub.dev/v0`）

清单 `packhub.yaml` 的形状由 schema 给出（`schema/packhub.v0.schema.json`）。顶层字段是 `apiVersion` / `kind` / `metadata` / `requires` / `vars` / `adjust` / `resources` / `state` / `modify` / `signatures` / `install` / `verify`；资源之间没有依赖字段：

```yaml
resources:
  - id: markdownlint
    type: tool2
    source: npm:markdownlint-cli2@0.14.0
    commands:
      - name: markdownlint
        usage: 检查 Markdown
  - id: doc-review
    type: skill
    source: ./skills/doc-review
```

不变量：

1. 资源按清单顺序安装；没有 `provides` / `needs` / `optional`，也不存在依赖图、拓扑排序或成环检查。某个资源缺了什么，是它自己的问题，不是 Pack 负责补的。
2. 清单不声明「只装其中一个实现」：没有互斥组，也没有选择字段；`additionalProperties: false`，schema 没定义的字段判 schema error。
3. `adjust` 由内核自己解释，不只给人看：`exclude` 把资源从集合里拿掉（`plan.excluded` 带 `adjust-exclude: <理由>`），`tune` 把参数并进 MCP 的 `config`。手写清单与作者编译出的清单走同一套语义。
4. 每个部件可写一行 `summary`（≤300 字）：给 agent 的能力摘要——这个能力读什么、写什么、什么时候有用。它只进说明块与指南，内核不做语义检查；排除的部件不会出现在能力地图里。
5. `resources[].tags` 是作者面 `parts[].kind` 的原值，只给宿主适配器认领用：不决定 `type`、不决定落点、内核不解释它的含义。宿主用 `HarnessSpec.adapt(ctx)` 把认得的标签接成自己的面（`instruction` 段或一份文件），计划把面转成已有的 `instruction` / `write` 动作；没有适配、或不认这个标签时静默降级，资源照旧按 `type` 落点装进去。面要写的路径与已有动作冲突报 `adapt-conflict`。

### 清单插值

清单里会变成路径或命令的字符串支持 `${...}` 插值：`state[].path`、`install.exec` 的各字段与 `verify` 项。可用命名空间只有三个：

- `${vars.<键>}`：清单的 `vars`；
- `${layout.<字段>}`：这次安装的落点回答——落点由宿主自己声明（`destination(kind, ctx)`），插值是从它派生出来的视图：`skillsDir` / `knowledgeDir` / `promptsDir` / `binDir` / `configDir` / `cacheDir` 分别等于对应 `destination(kind)`，`configFile` = `destination('mcp')`、`instructionFile` = `destination('instruction')`，`root` 是包自己的 `.packhub` 状态根（不是安装根）；平铺目录与没有指令面的宿主不派生 `instructionFile`，写了会报 `undefined-variable`。带 `base: 'home'` 的落点给 home 段下的相对路径，带 `base: 'absolute'` 的落点给绝对路径；清单只能拿到这些字符串，不能反过来把动作的路径基准改成 absolute（见 §2 的安全边界）；
- `${state.<id>}`：清单 `state` 块声明的持久目录。

找不到的键报 `undefined-variable`。落点变量的命名空间是 `layout`，不留别名；旧命名空间下的写法会被当成找不到的键，计划期直接报错。

## 1.5 任务书（`packhub.dev/book/v0`）

任务书是随包走的进度定义，加上一份属于本机安装的进度。它是资源，不是读资源的编辑器；它是人机共用的进度页，不是流程引擎。

**定义**：作者面写 `parts[]` 的一个部件 `kind: book`、`from: ./book.json`（来源必须是包内文件）。编译后 v0 资源 `type: 'book'`、`tags: ['book']`，没有写 `summary` 时编译从书的标题与 `about` 生成。`book.json` 形状由 `packages/kernel/src/book.ts` 的 `parseBook` 校验：

```json
{
  "apiVersion": "packhub.dev/book/v0",
  "title": "公众号写作",
  "about": "从选题到发布复盘",
  "stages": [
    {
      "id": "topic",
      "title": "选题",
      "purpose": "定下写什么、写给谁",
      "next": "把主题、读者和素材写进 hunt/topic.md",
      "track": "main",
      "evidence": [{ "path": "hunt/topic.md", "minBytes": 20, "contains": ["读者"] }]
    },
    { "id": "intro", "title": "见客户", "next": "和用户确认交付形式" }
  ]
}
```

- `stages` 有序，`id` 小写字母开头、只含小写字母/数字/减号、不重复；`title` 缺省等于 id。`track` 只是展示分组，不编码依赖、解锁或分支。
- `requires` 是显式前置：id 必须在书内、不能自指、不可成环（可以后声明），只有前置全部完成的任务才可做；旧进度里已完成的任务不因新增前置被撤销。`key: true` 标关键目标（`goals`）。`current` 只是推荐入口（优先可做的关键任务，其次未完成关键任务的可做直接前置，并列按展示顺序），不是唯一可做项。
- `resources` 引用应用调整后仍可用的部件 id（未加入、已排除或是任务书自身在编译时报错）；`criterion` 是人读的验收标准，不参与机器判定。
- 一步的 `evidence` 缺省 = 这一步没有机器可核实的产物，只能人确认；有 `evidence` 时全部证据通过才算。
- **落点**：所有宿主统一落 `.packhub/books/<id>.json`（`destination('book')`，缺省 `.packhub/books`，`${layout.bookDir}` 是它的插值）；不进宿主的 knowledge / prompt 面，agent 不直接读协议，读的是 `pal book` 的渲染结果。
- **宿主入口**：内核说明块对所有带任务书的包单列「任务书（人机共用的进度页）」一节，指向 `pal book --json`（`goals` / `available`）与 `pal book show <任务id> --json`（做法、验收、资源、前置），产物齐了用 `pal book advance <步骤id>` 核实、人明确确认后才用 `pal book confirm <步骤id>`，不按数组顺序逐项执行；任务书资源不再重复列进「可用的能力」；`claude-code` 另经适配器写 `.claude/commands/book.md` 斜杠命令，其它宿主只靠说明块。

**进度**（`.packhub/book-state.json`，本机，不随包走）：

```json
{
  "apiVersion": "packhub.dev/book-state/v0",
  "books": {
    "book": {
      "done": ["topic"],
      "events": [{ "at": "2026-12-15T00:00:00.000Z", "stage": "topic", "by": "evidence", "note": "第一轮" }],
      "updatedAt": "2026-12-15T00:00:00.000Z"
    }
  }
}
```

- 书按资源 id 分；旧版「根上直接 `done` / `events`」的单书形状读时归到 id `book`，不为了读而重写磁盘。
- 完成只有两种来源：`advance` 先核对全部证据（文件存在、`minBytes`、`contains`），通过才写 `done`，事件 `by: 'evidence'`；`confirm` 由人确认，事件 `by: 'confirm'`。两条路径都先查前置：缺 `requires` 时失败且不改状态，不能用 confirm 跳过汇合条件。可做任务（`available`）由未完成且无缺前置算出，推荐任务（`current`）单独算出，都不写盘；阶段按 `track` 展示分组。
- **进度是用户数据，不是包产物**：只增不改，不在 `state.written` 里，升级（`pal update`）、回滚、卸载、重装、项目里重新安装都不动它；`pal remove` 删 managed 实例整根时随根一起删。包更新只换 `.packhub/books/` 里的书定义；`done` 里当前书已没有的 id 由视图忽略，事件保留；同 id 的阶段再来时进度继续生效。
- CLI：`pal book` 看进度、关键目标与可做任务（默认文本，`--json` 给 BookView）；`pal book show <任务id> [--json]` 只读所选任务的做法、验收、资源、前置与后续；`pal book advance <步骤id> [--note]` 证据推进；`pal book confirm <步骤id> [--note]` 人工确认；`pal book reset [--yes]` 只清这一本。`--book <id>` 指定多本书里的那一本；`--html <路径>` 改 HTML 输出位置（缺省 `<root>/.packhub/book.html`）。进度按书 id 存：改掉书的资源 id 等于另一本书，旧进度留着但不再挂到新书。
- 安装根解析：`--project` > 环境变量 `PACKHUB_INSTANCE_ROOT`（PAL 起宿主进程时注入实例根）> 从当前目录往上找含 `.packhub` 的目录。
- BookView（`--json` 与 HTML 同源）：`{ apiVersion, book, title?, about?, current?, available, goals, done, total, complete, stages: [{ ...stage, status: 'done'|'current'|'todo', blockedBy, leadsTo, by? }], html? }`；`done` 只列当前书里存在的阶段，`available` 是未完成且无缺前置的任务 id，`goals` 是 `key` 任务 id，`current` 是推荐入口；`blockedBy` 是尚未完成的前置、`leadsTo` 是直接依赖它的任务；`complete` 全部阶段完成时为 true。

## 2 Plan（`packhub.dev/plan/v0`）

内核算出的动作清单。负责确保包资源安装的正确性。计划是安装期现算的：`pal install` / `pal update`、launcher 建/更新 home 与 publish 门禁里的 runner 各算一份；`packhub check` 在临时目录里真装一遍，不写用户目录。

```jsonc
{
  "apiVersion": "packhub.dev/plan/v0",
  "pack": { "name": "lvlc233/team-conventions", "version": "0.0.1" },
  "harness": "dsh",
  "actions": [
    { "actionId": "write#1", "op": "write", "to": ".packhub/knowledge/style-guide.md", "from": "./resources/style-guide.md", "integrity": "sha256-…", "resource": "style-guide" }
  ],
  "verify": [{ "type": "command", "run": ["node", "scripts/self-test.mjs"] }],
  "excluded": [{ "resource": "tts-a", "reason": "adjust-exclude: 和 tts-b 重复" }],
  "planHash": "sha256-…"
}
```

1. `planHash` = 计划自身的哈希，用于确保版本一致性。
2. `harness` 可选：写 `dsh` / `claude-code` / `codex` / `opencode` / `workbody` / `hermes` / `antigravity` 时按该宿主的落点回答（`destination`）物化；不写就是平铺目录，计划里没有这个字段。

动作原语：`fetch`、`unpack`、`copy`、`write`、`delete`、`link.skill`、`link.exec`、`register.mcp`、`exec`、`instruction`、`state.dir`。

每个 op 的路径、来源基准、撤销方式、撤销载荷、共享判定与派生输出都在 `packages/kernel/src/plan-ops.ts` 的 `PLAN_OPS` 表里（单点；执行器与清理侧都从它派生）：

| op | `from` 基准 | 写到哪（`to` 的基准） | 撤销 | 撤销载荷 | 共享 | 备注 |
|---|---|---|---|---|---|---|
| `fetch` | 无（`uri`） | `dest`（`destBase`，缺省 root） | 删文件 | — | 否 | 下载物进缓存，进快照/版本镜像 |
| `unpack` | `fromBase`（缺省 root） | `to`（`toBase`，缺省 root） | 删文件 | — | 否 | 读 fetch 实际写盘的位置 |
| `copy` | Pack（`pack`） | `to`（`toBase`，缺省 root） | 删文件 | — | 否 | 本地工具执行体整份复制 |
| `write` | Pack（`pack`），内联内容可省 | `to`（`toBase`，缺省 root） | 删文件 | — | 否 | 二进制也走它；清单声明 `integrity` 时带上（verify 据此派生哈希校验） |
| `delete` | 无 | `to`（`toBase`，缺省 root） | 不撤销 | — | 否 | 目标不存在算 `noop`，不进 `written` |
| `link.skill` | 本地 `pack` / 远程缓存基准 | `to`（`toBase`，缺省 root） | 删文件 | — | 否 | codex 额外派生 `<to>/agents/openai.yaml` |
| `link.exec` | 无（`entry` / `module` 各带基准，缺省 root） | `to`（`toBase`，缺省 root）、`to.cmd` | 删文件 | — | 否 | `.cmd` 只在 win32 生成；`platforms` 不匹配由执行器 `skipped` |
| `register.mcp` | 无（`spec`） | `path`（`toBase`，缺省 root；缺省用 `destination('mcp')` 的落点）；多落点时是 `paths` 里的每一项（各自带基准） | 还原共享配置 | `{path, base?, key, paths?, configPath?, format?, list?}` | 是 | `configPath` / `format` / `list` 由宿主 MCP 方言决定；`.toml` 用托管块；数组文件按条目 `id` 认领；对象文件顶层或 `configPath` 上的父容器不是对象时拒绝覆盖、本次安装失败并按快照回滚 |
| `exec` | 无 | 无 | 不撤销 | — | 否 | 计划里永远 `approval: required` |
| `instruction` | 无（`content`） | `file`（`toBase`，缺省 root） | 摘托管块 | `{file, base?, blockId}` | 是 | 只动 `<!-- packhub:begin/end -->` 之间；摘块只删块与追加时写的那个换行，块外字节逐字节保留 |
| `state.dir` | 无 | 无（只建目录） | 不撤销 | — | 否 | 数据目录；`retain: keep`（缺省）不随升级/卸载删除，`retain: remove` 跟随卸载删除 |

**路径基准**：`Destination.base` 只有三个值——`root`（缺省，相对安装根）、`home`（相对宿主 home 段：managed 是 `<root>/home/<宿主>`，attached 就是 root）、`absolute`（原样使用，必须是绝对路径）。动作上对应可选的 `toBase`（`register.mcp` / `instruction` 也用同一个字段），默认 `root`，**默认值不写进 JSON**。撤销载荷里的 `base` 同理，只在非 root 时出现。

**多落点（只有 mcp）**：`Destination` 还可以给 `paths`——同一类落点对应的完整文件列表（含主文件 `path`，每项带自己的 `base`），用来表达 dsh 那种「MCP 是 per-profile、要写进所有已有 profile」的宿主。目录 enumeration 在适配器的 `destination` 里做（plan 期读 fs），计划里只留具体文件；`register.mcp` 动作对应地带 `paths`（完整列表）。**只有一个文件时不写 `paths`**：动作、撤销载荷与 `state.written` 都保持单文件形状。其余落点忽略 `paths`。

**dsh attached 的 profile（显式选择）**：`DestinationContext` 与 `PlanOptions` 都有可选的 `profile`，只有 dsh 的 attached MCP 读它——显式给了就只给 `<home>/profiles/<名字>/cordis.patch.yml` 一个落点（不写 `paths`）；不写就枚举所有已有 profile（多落点）。计划期在这三种情况下报 error、不出计划：显式 profile 不存在 → `profile-missing`（文案带绝对路径与「先启动一次 dsh 生成 profile」；不创建目录）；一个 profile 都没有且没指定 → `no-profiles`（不再回退 `profiles/web`）；profile 名不是单段目录名（含路径分隔符或 `..`）→ `bad-profile`。适配器自己的 plan 期问题放在 `Destination.issues`（可选），`buildPlan` 原样收进 `issues` 并按 code + message 去重。

安全边界：profile 名会拼进落点路径，所以只收 `[A-Za-z0-9][A-Za-z0-9._-]*` 一段；它不是清单字段，只能由安装参数（PAL 的 `--profile`）传进计划，清单没有能力指定它。

**安全边界**：

1. 非 root 基准只允许来自适配器的 `destination`；清单没有字段能声明路径基准，`${layout.*}` 插值也只会得到字符串，不能把某条动作的 `toBase` 改成 `absolute`。
2. 计划期检查：`base: 'absolute'` 的路径不是绝对路径 → `bad-destination-base`（error）；`base: 'home'` 但安装范围没有 home 段同样报 error。绝对路径落在安装根内也按绝对路径处理，不折回相对路径。
3. 不限制绝对路径的目录（例如 claude-code 的 `~/.claude.json` 在 home 的上一级）；卸载与漂移检查必须精确回退：`state.written` 记下 `{path, base}`，安装前按同一基准快照，rollback 原样恢复。

「共享」只由动作决定：`register.mcp` 按 key 合并、`instruction` 按托管块追加；落点路径（`.json` / `.yaml` / `.toml` / 根目录 `.md`）不改变共享性，私有 `.json` 照常进版本镜像、参与所有权冲突、升级时按普通文件删。

撤销载荷回答「撤销时要动哪一处」：`restore-shared` 给共享配置文件、条目挂的对象路径（`configPath`，缺省 `['mcpServers']`）与要摘的键，`format` 说明文件是 JSON 还是 YAML；多落点的动作再带 `paths`，每个文件按同一个 `key` 各摘一次。`list` 说明文件顶层是数组：条目放在某一条的 `field`（dsh 是 `insert`）列表里，`id` 以 `ownerPrefix`（dsh 是 `pal-mcp-`）开头的才是本工具写的，用户的条目不动。`strip-block` 给指令文件与托管块 id。执行器（`pruneRemoved` / `removePack`）只按 `undo` 的几种方式各做一次，不再按 op 猜路径与键；摘条目只清理由它自己摘空的容器，用户文档里别处的空对象不递归清理；`state.dir` 只建目录、不产出文件，所以不进文件冲突集合，同一目录挂两个 state id 另报 `duplicate-state-path`。

`register.mcp` 的落点与条目形状由宿主的 `destination('mcp')` 回答：`path` 是配置文件（按安装范围分叉，例如 managed 的 opencode 在实例 home 的 XDG 目录里；多文件时还有 `paths`），随落点一起给的 `mcp` 方言声明 `path`（条目挂哪个对象路径，缺省 `['mcpServers']`；数组文件不写）、`format`（缺省 `json`）、`list`（文件顶层是数组时的合并规则：`field` 放条目、`ownerPrefix` 认领条目 `id`）、`entry(spec, ctx)`（把通用 spec 转成该宿主的条目形状；`ctx.serverName` 是同一次安装里去过重的名字）与可选的 `file`（只覆盖文件名，覆盖不了「这个范围写哪个文件」——那属于落点）。计划动作上对应 `path` / `paths` / `entryId` / `configPath` / `format` / `list` 这些可选字段，`spec` 已经是转好的条目；`entryId` 是条目在文件里的标识（对象文件里是合并用的键，数组文件里是条目自己的 `id`），不写就用 `resource`。不写方言就是 JSON `mcpServers` + spec 原样。宿主注册项的 `project` 还可以是 `'full'`（缺省，项目里注册技能、指令与 MCP）/ `'pointer'`（项目里只写指路块，不注册 skill，安装时提示；dsh）/ `false`（没有项目级落点，`pal install --project` 直接拒绝，只能装进 home；hermes）。dsh attached 的 MCP 条目落到 `<home>/profiles/<profile>/cordis.patch.yml` 里已有的每一个 profile（见 concepts 的 attached 支持列表）。

派生输出是「install 期生成、计划动作里没有对行动作」的文件（codex 的 `agents/openai.yaml`、`link.exec` 的 `.cmd`）；它们由表的 `paths()` 声明，因此 `planPaths(plan)`、快照、版本镜像与升级清理都能覆盖到。

`copy` 把包内文件或目录整份复制到安装根（工具的执行体走这条）。
`link.exec` 在 binDir 生成入口：`runtime entry [module] [args…] "$@"`，posix 只有无后缀的 sh 脚本，`.cmd` 只在 Windows 生成；`route` 模式的 entry 是生成的通用 shim，module 是工具执行体。`platforms`（`platform-arch`）不匹配时执行器记 `skipped`，计划里仍保留这条动作。

- `delete` 只删单个文件（`modify` 用它删掉上游带的文件或整段命中的文件）；目标不存在算 `noop`，不失败，也不进 `written`——卸载不会去恢复它，回滚由快照负责。

- `register.mcp` 在 `.toml` 目标上写带标记的 `[mcp_servers.<id>]` 托管块，卸载只摘自己那段（同样逐字节保留块外内容）。
- `state.dir` 只建目录；清单里的 `state` 块决定路径与 `retain`，目录不参与 `written`、不随快照回滚删除。
- `exec` 带 `command/args/cwd/env/timeout` 与 `approval: required`：计划里永远标待批准，执行层必须显式 `--allow-exec` 才跑。退出码非零算失败，触发整次安装回滚。`undo` 目前只作记录，不自动执行。

`excluded` 记录没进计划的资源，`reason` 两种：`adjust-exclude: <理由>`（作者选择不装）、`host-managed`（调用方按资源类型跳过，不进安装计划）。它们不进动作列表，但必须在计划里可见。

## 3 Lock（`packhub.dev/lock/v0`）

把一个 Pack 的引用钉死并记下内容哈希，供复现与审查。锁只描述内容，不含任何安装形态与计划。

```jsonc
{
  "apiVersion": "packhub.dev/lock/v0",
  "pack": "lvlc233/team-conventions@0.0.1",
  "resolved": [
    { "id": "style-guide", "type": "knowledge", "source": "./resources/style-guide.md", "integrity": null, "resolvedAt": "2026-11-03T…" }
  ],
  "contentHash": "sha256-…",
  "generatedBy": "packhub/0.0.1"
}
```

不变量：

1. 锁只描述「引用了什么、内容是否完整」：`resolved` + `contentHash`，没有 `plan` / `plans` / `planHash`。装到哪个宿主、计划长什么样，由用到它的调用点（`packhub check`、`pal install` / `pal update`、launcher）在那一刻用 `planFor(ctx, { harness })` 现算。
2. `contentHash` = 清单 + `resolved` 的规范化 sha256；口径只写在 kernel 的 `contentHashOf(manifest, resolved)` 上，写端（`buildLock`）与所有校验端（`checkLockConsistency`、`contentHashFor`、registry 门禁）都调它，不各算一份：
   - 清单先去掉 `signatures`：签名不是内容，而且签名载荷就是这个哈希，含进来会自指；
   - 清单里的资源来源先按 `resolved` 归一（有 pin 过的 source / integrity 就用它），于是「作者清单 + 锁」和「pin 过的清单 + 锁」算出同一个哈希；
   - `resolved` 每项只取 `{id, type, source, integrity}`，丢掉 `resolvedAt`（生成时刻不是内容），并按 `id` 升序排列；
   - 序列化用 `canonicalize`（递归键排序、丢 undefined），sha256 写成 `sha256-<base64>`。
   - **安装宿主不进这个哈希**：同一份内容装到任何宿主，`contentHash` 相同。
3. `checkLockConsistency(lock, manifest)` 是「锁 ↔ 清单」的唯一判据，只返回 `ok` / `mismatch` / `missing` 三档。没有 `contentHash` 的锁按 `mismatch` 报（无效锁），要求重新生成锁（作者链路：`packhub build`）。
4. `resolved[].source` 是**解析后**的引用：github 分支 / tag 换成 40 位 commit，npm 范围 / tag 换成具体版本，pypi 换成具体版本。
5. `integrity` 来自清单、npm 的 `dist.integrity`、https 下载后的 sha256 或 PyPI 的 sha256；解析不出来就是 `null`，读方不得把 `null` 当「已验证」。
6. 安装时按 `resolved[]` 替换清单里的引用（`withLockPins`），保证「锁里写什么就装什么」。

## 4 State（`.packhub/state.json`）

安装结果，落在被安装的目录里，是「装了什么」的唯一真相。

```jsonc
{
  "apiVersion": "packhub.dev/state/v0",
  "generations": [
    {
      "id": "20261103-210954",
      "at": "2026-11-03T…",
      "pack": "lvlc233/team-conventions@0.0.1",
      "planHash": "sha256-…",
      "existed": [".packhub/knowledge/style-guide.md"],
      "created": [".packhub/prompts/commit-rules.md"],
      // 安装根之外的绝对路径另存一份：旧 generation 没有这两个字段
      "existedExternal": ["C:/Users/me/.claude.json"],
      "createdExternal": []
    }
  ],
  "packs": {
    "lvlc233/team-conventions@0.0.1": {
      "planHash": "sha256-…",
      "installedAt": "2026-11-03T…",
      "actions": [{ "actionId": "write#1", "op": "write", "status": "done", "target": ".packhub/knowledge/style-guide.md" }],
      "written": [
        { "path": ".packhub/knowledge/style-guide.md", "base": "root" },
        { "path": "skills/doc-review", "base": "home" },
        { "path": "C:/Users/me/.claude.json", "base": "absolute" }
      ],
      "home": "C:/Users/me/.claude",
      "stateDirs": [{ "id": "memory", "path": ".packhub/state/memory", "retain": "keep" }],
      "plan": { "harness": "dsh", "planHash": "sha256-…", "actions": [], "verify": [], "excluded": [] }
    }
  }
}
```

不变量：

1. 每个包一条记录，键是 `name@version`；升级时旧版本记录并入新 key，不留旧 key。
2. `written` 是这个包**拥有**的文件集合（跨多次安装取并集），每条是 `{ path, base }`：`root` 相对安装根、`home` 相对 `record.home`、`absolute` 原样（必须是绝对路径）。一个 `register.mcp` 落到多个文件时，每个文件各记一条（同一个 `key`，按 `paths` 展开）。卸载据此删除；共享文件（MCP 配置 / 指令块）按计划快照里的 key / 块 id 摘除，不整文件删。
3. `home` 是这次安装的宿主 home 段（绝对路径）。没有 home 的项目 / 平铺安装不写这个字段；解析 `base: 'home'` 的路径时缺它直接报错，不猜一个目录。
4. `plan` 是该次安装的计划快照，形如 `PlanSnapshot`：可选 `harness`（平铺目录时不出现）/ `planHash` / `actions` / `verify` / `excluded`，**没有** `apiVersion` 与 `pack`（那两个字段只属于完整 plan）；`diff`、`update`、`planOutputs` 只需要这一份。不参与任何哈希。升级时的旧产物清理（`pruneRemoved`）只按上一版这份快照算：私有的整份删、共享配置按 key / 块摘。旧 state 没有 `plan` 时**不做清理**，由调用方报一条 warning；那份 `written` 里的旧路径会留到下一次重装。
5. `stateDirs` 记录清单 `state` 块声明的目录；这些目录不进 `written`、不进版本镜像、不被快照回滚删除。
6. `generations` 每次安装追加一条，更早的会被裁掉（保留策略在 `install.ts`）；`existed` / `created` 是回退的依据。安装根之外的绝对路径记在 `existedExternal` / `createdExternal`（安装前复制进快照目录的 `external/`），rollback 与失败回滚同样恢复 / 删除它们。
7. **旧 state 兼容读**：更早的 `written` 是 `string[]`，读端按 `base: 'root'` 归一，不因为读而重写文件；只有下一次真正写 state 时才变成新形状。

dsh attached 的 profile 不进 state：它是安装参数，记在 PAL 的 `instance.json`（可选 `profile`，缺省不写 = all）。state 只按实际写过的路径记 `written`——`--profile web` 时只有 `profiles/web/cordis.patch.yml` 一条；卸载按 `written` 摘，不需要 profile。`update` / `verify` / `health` 不带 `--profile` 时用记录里的选择，`install` 不沿用（缺省语义仍是 all）。`update --profile <名字>` 可以换安装范围，`--profile all` 是显式回到全部已有 profile（记录里删掉 `profile`）：旧 profile 的 `pal-mcp-*` 条目按上一版计划快照摘掉、新 profile 写入，用户自己的条目留下，`instance.json` 与 state 的 `written` / 计划快照一起换，不需要重新 install；目标 profile 不存在仍报 `profile-missing`、什么都不写。`verify` / `uninstall` 的 `--profile` 只核对记录。`health` 对 attached dsh 枚举**当前磁盘上的所有** profile（`dshProfilePatches`）：scope 内缺条目的进 `mcpMissing`（警告，不阻断 `ok`）；scope 外、但当前存在的 profile 不进 `mcpMissing`，进 `mcp.outOfScope`（不是漂移，见 §5.6）。`all` 记录的 scope 覆盖所有当前 profile；`update` 重算计划时会重新枚举 profile，把这些条目补进去。

装好与否的判定、并发、回退、所有权与卸载顺序是行为，写在 `packages/runtime/src/install.ts`（`applyPlan` / `acquireLock` / `removePack` / `rollbackPack`）。

安装审计不写进 state：`pal install` / `pal update` 每次追加一行到本机 `$PACKHUB_HOME/audit.jsonl`（`at` / `action` / 包与版本 / `planHash` / `ok`），`pal list --history` 读它。审计是「这台机器上发生过什么」的旁挂记录，不进锁、不进内容哈希；记录字段见 `packages/runtime/src/audit.ts`。

## 5 Index（`packhub.dev/index/v0`）

registry 的索引，`search` / `install` / `update` 只读它。仓库根目录的 `.packhub-registry.json`（`packhub.dev/registry-policy/v0`）声明仓库类型：没有这份文件按公开仓库处理，只收 `visibility: public`；写了 `visibility: private` 才是私有仓库，可收 `public` / `unlisted` / `internal` / `private`。索引条目的 `visibility` 取最新版本的清单。私有仓库通常靠路径或 URL 权限控制访问，`pal install` 用 `--index` 指到它的 `index.json`。

```jsonc
{
  "apiVersion": "packhub.dev/index/v0",
  "generatedAt": "2026-11-03T…",
  "packs": [
    {
      "name": "lvlc233/team-conventions",
      "title": "团队约定包",
      "description": "…",
      "latest": "0.0.1",
      "versions": ["0.0.1"],
      "visibility": "public",
      "trust": "verified",
      "verifiedAt": "2026-11-03T…",
      "signers": [],
      "keywords": ["conventions"],
      "resourceCount": 3,
      "install": "pal install lvlc233/team-conventions",
      "license": "CC-BY-4.0",
      "homepage": "https://example.com/team-conventions",
      "authors": [{ "name": "…", "url": "https://example.com" }]
    }
  ]
}
```

`trust` 只有两档：

- `verified`：这个包的**每个**版本都有 `verify.json`、`ok: true` 且报告里的 `contentHash` 与按锁的 `resolved` 重算的 `contentHash` 一致（整包都 verified 才标 verified）。
- `community`：其余；有报告但对不上会给 warning，按 community 处理。

清单派生的展示字段（`title` / `description` / `license` / `homepage` / `authors` / `keywords`）取 `latest` 那个版本的清单；`signers` 只收该版本 `verify.json` 里 `ok: true` 的 key；清单没写的字段写 `null` 或空数组，读方不用猜。索引没有 `targets` 字段。

仓库是本机独立对象，登记在 `$PACKHUB_HOME/config.json`（默认 `~/.packhub/config.json`）的 `registries`：`{ name, url, mode?, root?, visibility? }`，`defaultRegistry` 指向其中一个 `name`。本地模式 `mode: local` 时 `root` 是仓库目录、`url` 是它下面的 `index.json`；远端模式当前只留字段不实现。工作台在用户显式选择仓库时写入这份配置，PAL 与其它读端只读它，工作台不驱动 PAL。

不变量：

1. 一个 `<name>@<version>` 一经发布，目录内容只增不改；要改就发新版本。
2. `install` 字段由生成器统一拼，不允许作者自定义。它假设使用者已配好默认 registry（`PACKHUB_INDEX` 或本机配置），否则需要自己加 `--index`。
3. `index.json` 是生成物：由 `pnpm registry:index` 重建，手改的改动会在下次重建时消失。

索引门禁怎么算、`verified` 凭什么给，见 `packages/registry/src/build.ts`。

## 5.5 Verify 报告（`packhub.dev/verify/v0`）

```jsonc
{
  "apiVersion": "packhub.dev/verify/v0",
  "contentHash": "sha256-…",
  "planHash": "sha256-…",
  "ok": true,
  "signatures": [{ "key": "…", "ok": true }],
  "checks": [{ "index": 0, "type": "knowledge-integrity", "status": "pass", "detail": "…" }],
  "outcomes": [{ "actionId": "write#1", "op": "write", "status": "done" }],
  "verifiedAt": "…",
  "env": { "node": "v22.15.0", "platform": "win32", "arch": "x64" }
}
```

- `ok`：每一步都是 `done` / `noop`，且每项检查都是 `pass`。`skipped`、`needs-approval`、`failed` 都算未完成。
- 报告与 `contentHash` 绑定：它证明的是「这份内容（清单 + 解析后的引用）」跑得通；内容变了报告不作数（索引会降为 `community`）。`planHash` 记的是 runner 实际跑的那份平铺目录计划的哈希，是安装期派生值，不是锁的内容。
- 检查类型与判定细节见 `packages/runtime/src/verify.ts`、`packages/runtime/src/derived-checks.ts` 与 `packages/runner/src/run.ts`。

检查从哪来：

- **漂移段（`pal verify`）**：在已装目录里按 state 里的安装记录查磁盘现状——写过的文件/链接在不在、指令托管块、配置里登记的 MCP 条目（按计划的 `configPath` / `format`）、宿主侧 MCP 登记、`state` 目录、激活指针。不读清单，也不需要作者声明。
- **自动派生**：检查段从计划自动生成——带 `integrity` 的 `write` 动作生成一条 `knowledge-integrity`；`--probe-mcp` 时每个 `register.mcp` 生成一条 `mcp-ready`。派生项排在作者 `verify` 项之后；`knowledge-integrity` 与作者写了同一 `resource` + `integrity` 的项不重复，`mcp-ready` 按 resource 去重。
- **作者声明**：清单 `verify` 数组只写计划推不出来的检查——`command`（脚本 self-test）与 `scenario`（宿主语义，要真跑一次）。`file-exists` / `config-key` 仍接受但不再推荐手写；`knowledge-integrity` / `mcp-ready` 由程序派生进报告。作者面（意图）只写 `command` / `scenario`——这 4 种在 v0 里保留读兼容。
- `scenario.harness` 是运行期注册的宿主 id，形状匹配 `^[a-z][a-z0-9-]*$`。schema 不静态列宿主名单；实际能选哪些由 kernel 的注册表决定，没注册的 id 在计划 / 检查期报错。
- `pal install` 装后自动复核包含派生项（只读）；`publish` 门禁在干净目录里跑清单检查 + 派生段（不受装后只读子集的限制）。
- `--probe-mcp` 只影响这一次检查：对计划里每个 MCP server 真发一次 `initialize`（stdio 起进程 / http 发请求），默认关闭。

## 5.6 Health 报告（`pal health --json`）

不是带 `apiVersion` 的文件，只是命令的输出形状；字段定义在 `packages/launcher/src/health.ts` 的 `InstanceHealth`。

```jsonc
[
  {
    "id": "…",
    "name": "…",
    "status": "installed",
    "ok": true,
    "checks": [
      { "name": "status", "status": "ok", "detail": "记录状态 未启动（installed）" },
      { "name": "mcp", "status": "warn", "detail": "…" }
    ],
    "mcp": { "servers": 1, "wired": false, "scope": "web", "file": "…", "outOfScope": ["desktop"] },
    "mcpMissing": ["profiles/web/cordis.patch.yml:pal-mcp-markdownlint"]
  }
]
```

- `ok`：没有任何 `checks[].status === 'fail'`；`warn` 不阻断。
- `status`：`checkInstance` 必推的一条，读记录自己的状态——`failed` / `broken` → `fail`（detail 用 `lastError.message`；没有就用 `lastExit` 的退出码与时间）、`installing` → `warn`（安装未完成）、其余 `ok`（未知字符串原样写进 detail，不猜）。`ok: false` 可能只来自这一条。
- 退出码：`pal health` 有任何一条不健康就退 1（多条实例时任意一条即 1）；stdout 形状不变（`--json` 仍是数组，带 `--hosts` 时是 `{...hostDiscovery, instances}`），解析方要允许非零退出、照常读 stdout。
- `mcp`：`servers` 是计划里登记过的 MCP 条目数（去重），`wired` 是 scope 内一个都不缺；`file` 单文件、`files` 多文件，都是查过的 profile patch。
- 只有 attached dsh 带 `scope` 与 `outOfScope`：`scope` 是记录里的 `profile`，没记就是 `"all"`；`outOfScope` 是当前磁盘上存在、但不在 scope 里的 profile 名，没有时不出现。scope 外的 profile **不参与** `mcpMissing`——它们只是还没装，不是漂移。
- `mcpMissing`：`<相对 home 的路径>:<条目 id>`，只在 scope 内缺 `pal-mcp-*` 条目时出现；对应 `checks` 里一条 `warn`，不把实例判成故障。

## 6 签名旁挂（`packhub.dev/signatures/v0`）

```jsonc
{
  "apiVersion": "packhub.dev/signatures/v0",
  "signatures": [{ "key": "<32 字节公钥 base64>", "sig": "<ed25519 base64>", "at": "…" }]
}
```

- 签的是 `{pack, contentHash}`：`pack` 是 `name@version`，`contentHash` 是清单 + 解析后引用的规范化哈希（口径见 §3 / kernel `lock.ts` 的 `contentHashOf`）。清单里任何影响内容的改动都会让签名失效，改注释不影响；安装宿主不在载荷里——同一份内容装到哪个宿主都是这个签名。
- 放独立文件，不写进 `packhub.yaml`。
- `.phub` 归档会带上这个文件；`verify.json` 里记录每个签名的校验结果。
- **verified 不证明是谁发的**，签名才回答来源。

## 7 归档（`.phub`）

`.phub` 是包离开作者目录后的样子：一个 tar.gz，解开就是 Pack 根目录。默认 `vendored`，自包含——清单、锁、签名（有的话）加上包目录下所有顶层条目都装进去，`.packhub`、`node_modules`、`.git`、`dist` 和旧归档不装。

除非作者有理由改写这条默认：`reference` 只装清单、锁和签名，安装时联网取制品。这种包不能有 `./` 来源——那些字节不在归档里，装到写文件那一步一定失败，所以打包时直接拒绝。

归档只能从版本目录打。发布、`registry:pack`、重锁都走 `packVersionArchive`，不从包源目录打。归档里的清单、锁和 `verify.json` 与版本目录是同一份发布内容；行尾 / 缩进可以不同——门禁只比 `contentHash` 与 `ok` 这几个值，不比字节。

发布前门禁会再核一遍：归档和版本目录的锁 `contentHash` 必须相等，报告的 `ok` 和 `contentHash` 必须相等，版本目录有报告时归档不能缺；对不上、缺锁、缺报告都是 error。只比这几个值，不比字节——行尾、缩进不同不算问题。

解包是最后一道：`..`、绝对路径（含 Windows 盘符）、符号链接、硬链接一律拒绝。

## 8 版本策略

- `author` / `plan` / `lock` / `state` / `index` 各自独立升版本；读方遇到不认识的 `apiVersion` 主版本必须拒绝，不得猜测。`index` 的版本号由 kernel 的 `INDEX_API_VERSION` 单点给出：`readIndex` 比它，遇到不认识的值拒绝。作者意图（`packhub.dev/author/v0`）由 `@packhub/authoring` 自己的读端校验；它编译出的 v0 清单/锁按本节其余契约处理。
- **格式 v0 期间没有任何兼容承诺**：字段可以增、可以改语义、可以删。读方按当前形状严格校验——缺字段、多出字段、缺 `apiVersion`、主版本不认识的文件一律判无效（锁判 `mismatch`；index / state / 签名 / 信任 / 凭据 / 版本记录按各自读端拒绝；`verify.json` 只按 `ok` 与 `contentHash` 判定，不校验 `apiVersion`），不做旧形状特判、不写迁移。唯一例外是 `state.written` 的旧 `string[]`：它按 `base: 'root'` 兼容读（见 §4 第 7 条）。
- 产品 0.0.2 起，registry 里的包**必须**有 lock；要 `verified` 还必须有对得上的 verify 报告。
