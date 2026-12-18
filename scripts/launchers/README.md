# 桌面启动入口

桌面上的两个快捷方式指向这里：

- `PAL 桌面端` → `scripts/launchers/pal-desktop.cmd`
  - `PAL_BIN` 指向 `pal-cli.cmd`，它跑的是**构建产物** `dist/local/pal.mjs`（与全局 `pal` 命令同一份 bundle；不是源码入口，没有 TypeScript 运行时改写与 `ExperimentalWarning`）。
  - 启动 `apps/pal-desktop/dist/PAL-win32-x64/PAL.exe`；exe 是打包产物。源码改动后一条命令即可：
    `pnpm release:local`（= `pnpm build:local` + `pnpm --dir apps/pal-desktop run pack`；打包前先关掉运行中的 PAL，打包脚本会拒绝覆盖正在运行的产物）。
  - 会清掉 `ELECTRON_RUN_AS_NODE`（否则 Electron 会以 Node 模式启动、窗口起不来）。
  - 这是生产者端的静态演示：不写盘、不启动真实宿主、不写真实 registry；导出的是 `packhub.dev/author/v0` 的 `pack.yaml` 草稿。

`pal-cli.cmd` 也可以单独用（先 `pnpm build:local`）：

```bat
scripts\launchers\pal-cli.cmd --help
scripts\launchers\pal-cli.cmd hosts --json
```
