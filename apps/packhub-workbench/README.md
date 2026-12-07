# PackHub 工作台

本机服务 + 浏览器：入口是**包目录的文件树**，`parts` 是从目录结构推导出来的结果。

```bash
pnpm workbench <pack-dir>
# 打开它打印的 http://127.0.0.1:<port>/
```

## 四区

- **文件树**：真实目录（`pack.yaml`、`resources/`、`skills/`、`docs/`…），可新建文件/目录；点文件就打开文件。
- **内容**：直接编辑（写盘）或「叠加修改」（写 `edits`，原件不动，可撤销）；`pack.yaml` 可直接编辑，保存前先编译校验。
- **接线**：选中文件推导出的部件，看 provides / needs。
- **预览 + 验收**：`plan` 的 instruction 与改后文件；构建 / 发版。

## 推导规则（与服务端编译一致）

目录含 `SKILL.md` → skill；`.md` → doc（根目录 README/LICENSE 等除外）；`.json/.yaml` → config（本地 mcp.json 不会被当成 mcp）；目录含 `package.json` 的 `bin` 或入口文件 → command；`npm:` / `https:` / `github:` 来源进「外部资源」，没有磁盘节点。

## 范围（v1）

- 做：读树 / 新建文件与目录 / 直接编辑 / 叠加修改 / 导入 / 外部资源增删 / 预览 / 构建 / 发版。
- 不做：树上删除与重命名（级联 `edits`、`needs` 与 id 迁移单独做，避免半套规则写坏 `pack.yaml`）。

## 本地状态

「哪些文件是新建的、哪些 part 用叠加」存在包外 `%TEMP%/packhub-workbench/<hash>.json`，不进包、不进归档、不写 `pack.yaml`。

## 验收

```bash
node scripts/workbench-accept.mjs
```

起临时包 → 起服务 → 建技能、导入上游、叠加修改、建 config/command、外部资源增删、预览、构建、发版，全过才算通过。
