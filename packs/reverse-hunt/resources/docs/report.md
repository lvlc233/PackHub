# 产物形状

## 目录

```
hunt/
  tracker.md
  <YYYY-MM-DD>/
    shortlist.md
    targets.json
    outreach/
      <owner-login>.md
```

`shortlist.md` 与 `targets.json` 是结论；`outreach/` 是草稿；`tracker.md` 是跨轮状态。这轮用过哪些 MCP、哪些没跑（例如 X 未配置）写在 `shortlist.md` 顶部。

## shortlist.md

```markdown
# 短名单 · 2026-12-10

画像：profile.md（2026-12-10）
工具：github MCP 已用 · leads MCP 已用 · x MCP 未配置
查询：4 条 · 命中 27 个仓库 · 过线 4 个

| # | 团队 | 在做什么 | 为什么是现在 | 匹配点 | 触达 | 分数 |
|---|---|---|---|---|---|---|
| 1 | owner/repo | 一句话 | 最近 commit/issue + 链接 | 你的作品 ↔ 他们的缺口 | email/x/github | 4.3 |

## 1. owner/repo

- 在做什么：`<一句话>`（[链接](...)）
- 为什么是现在：`<事实>`（[链接](...)）
- 痛点：`<issue 原文引用>`（[链接](...)）
- 匹配：`<你的作品>` ↔ `<他们缺的>`
- 风险：`<一句话或「无」>`
- 触达：`<公开邮箱/博客/X/GitHub；没有就写「无公开联系方式」>`
- 分数：需求 4 · 重叠 5 · 杠杆 4 · 阶段 3 · 可达 4 · 风险 5 → **4.3**
- 第一封信：`outreach/<login>.md`
```

## targets.json

```json
[
  {
    "rank": 1,
    "repo": "owner/name",
    "url": "https://github.com/owner/name",
    "owner": { "login": "owner", "url": "https://github.com/owner" },
    "what": "一句话",
    "whyNow": "一句话 + 日期",
    "evidence": ["https://...", "https://..."],
    "pain": "issue 原文引用",
    "match": [{ "need": "他们缺的", "proof": "你的作品链接" }],
    "risks": ["..."],
    "contact": { "kind": "email|github|x|none", "value": "..." },
    "score": { "pain": 4, "overlap": 5, "leverage": 4, "stage": 3, "reach": 4, "risk": 5, "total": 4.3 }
  }
]
```

## tracker.md（追加，不重写历史）

```markdown
| 日期 | 目标 | 状态 | 下一动作 |
|---|---|---|---|
| 2026-12-10 | owner/name | contacted | 等回复到 2026-12-24 |
```

状态只有：`new` / `contacted` / `replied` / `closed`。

## 证据规则

- 每个「为什么是它」至少一条链接；链接打不开就标「链接失效」，不要编。
- 引用 issue/README 时保留原文，不转述成自己的话。
- 「无公开联系方式」是合法结论；不要用猜的邮箱补位。
- 分数改变时，在 shortlist 里写清是哪条新证据让分数变了。
