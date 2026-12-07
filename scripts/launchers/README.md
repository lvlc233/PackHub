# 桌面启动入口

桌面上的两个快捷方式指向这里：

- `PAL 桌面端` → `scripts/launchers/pal-desktop.cmd`
  - 用仓库里的 `pal` CLI（`pal-cli.cmd`，直接跑 TypeScript 入口），不要求全局安装。
  - 启动 `apps/pal-desktop/dist/PAL-win32-x64/PAL.exe`；这个 exe 是打包产物，源码改动后要重新打包才会更新：
    `pnpm --dir apps/pal-desktop pack`
  - 会清掉 `ELECTRON_RUN_AS_NODE`（否则 Electron 会以 Node 模式启动、窗口起不来）。
- `PackHub Studio` → 用系统默认浏览器打开 `apps/packhub-studio/app/index.html`
  - 这是生产者端的静态演示：不写盘、不启动真实宿主、不写真实 registry；导出的是 `packhub.dev/author/v0` 的 `pack.yaml` 草稿。

`pal-cli.cmd` 也可以单独用：

```bat
scripts\launchers\pal-cli.cmd --help
scripts\launchers\pal-cli.cmd list
```
