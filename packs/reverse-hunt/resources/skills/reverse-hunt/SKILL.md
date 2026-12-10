---
name: reverse-hunt
description: Use when the user wants to find startups or small teams worth joining or collaborating with, starting from their own capability profile. Scans GitHub activity, scores targets against evidence, and produces a shortlist plus first-message drafts. Never sends messages, never guesses emails, never scrapes X.
---

# Reverse hunt

把「找值得投奔的团队」做成一条可复跑的流程。产出是**短名单 + 证据 + 第一封信草稿**，不是海投名单。

## 边界（先读）

- **不自动发送**：邮件、X DM、GitHub 评论都只出草稿，由用户自己发。
- **不猜邮箱**：只用 GitHub 公开资料里出现的邮箱/博客/X；没有就写「无公开联系方式」。
- **不抓 X**：X 只做手动只读搜索（见 `targeting`），不写爬虫、不绕登录。
- **不编证据**：每个「为什么是它」都要有链接；拿不到就标记「未知」。
- **不凑数**：过线不足 3 个就直说，不拿弱目标填满。

## 0. 读画像

读本包安装后的 `profile`（知识文档，文件名 `profile.md`）。里面还有 `<...>` 占位符，或「代表作品」为空，就先问用户，不要开扫。最少需要：

1. 目标角色（例如：Agent 工程 / 全栈 / FDE）
2. 技术栈与最强的一项
3. 代表作品（链接 + 你做了什么 + 结果）
4. 想找的阶段/规模/地点或远程
5. 不能接受什么

画像里如果有简历原文或链接，读它，但不要照抄成自夸。

## 1. 定查询

按 `targeting` 的配方写 `hunt/plan.json`（4–6 条查询，80% 给仓库，20% 给用户）。日期不要写死，用「今天减 90 天」算。

```json
{
  "queries": [
    { "q": "topic:ai-agent pushed:>2026-09-01", "sort": "updated", "perPage": 30 },
    { "q": "language:TypeScript topic:llm pushed:>2026-09-01 stars:5..3000", "perPage": 30 },
    { "q": "\"we are building\" in:readme pushed:>2026-09-01", "perPage": 20 }
  ]
}
```

## 2. 扫

在技能目录（本 `SKILL.md` 所在目录）执行：

```bash
node "<技能目录>/scripts/scan.mjs" --plan hunt/plan.json --out hunt/raw.json --enrich 12
```

- 需要 `GITHUB_TOKEN`（只读公开数据即可）。没有就先停下来，让用户配一个；未认证只有 10 次搜索/分钟，不够一轮。
- 脚本只输出公开字段：仓库、owner 的 name/blog/twitter/email（GitHub 公开的才有）。不抓关注列表、不猜邮箱。
- 结果按最近推送排序；`authenticated: false` 时告诉用户这轮结果不完整。

## 3. 粗筛（先扔掉，别评分）

按顺序删掉：

1. `archived: true`
2. 最近推送早于 120 天
3. star > 5000 且不是用户明确想投的大厂/明星项目
4. README 与 issue 都看不出「在做什么产品」的
5. owner 是纯 fork 收集号、教程仓库、awesome-list

剩下的进评分，通常 15–30 个。

## 4. 评分

用 `rubric` 的六维表。每个维度 1–5 分，必须给一条证据（链接 + 一句原文/事实）。总分加权后：

- **≥ 3.8**：进短名单
- **3.2–3.8**：备选，只在用户要求时展开
- **< 3.2**：丢弃

硬淘汰不看分数：无公开联系方式且 owner 也不活跃 → 丢弃。

## 5. 每个目标收证据

对短名单里每个目标，收集**不超过 2 条**最能说明问题的链接：

- 他们在做什么：README 的第一段 / 最近一次 release / 最近 commit
- 为什么是现在：最近 90 天的 commit、issue、roadmap、招聘帖
- 痛点：一条具体 issue 或 TODO（引用原文，别转述）
- 匹配：用户的哪个作品/技能对应他们的哪个缺口（一一对应，不写形容词）

## 6. 写第一封信

按 `outreach` 的三条原则和模板，每个目标一份草稿：`hunt/<日期>/outreach/<owner-login>.md`。

长度 120–180 字；结构固定：

1. 你最近看到的、具体到仓库/issue 的一件事
2. 你做过的一个对应东西（链接），一句话说清它解决了什么
3. 一个很小的请求（10 分钟看看 / 一个反馈 / 一次 15 分钟聊）

不要附件、不要简历 PDF、不要「求收留」。

## 7. 落盘

按 `report` 的形状写：

```
hunt/<YYYY-MM-DD>/
  plan.json
  raw.json
  shortlist.md      # 人读：排名、证据、匹配、联系方式、分数
  targets.json      # 机读：同样的内容，字段见 report
  outreach/<login>.md
hunt/tracker.md     # 追加：日期、目标、状态（new/contacted/replied/closed）、下一动作
```

## 8. 复跑

下一轮先读 `hunt/tracker.md`：

- `contacted` 且 14 天内没有回复的，不重复写第二封，除非有新证据。
- `closed` 的不再出现，除非用户要求。
- 新目标才进本轮短名单。

## 输出给用户

先给一句结论（这轮找到几个过线的、分别是谁、最值得先联系谁），再给短名单表，再给每封信的路径。不要把 30 个候选全倒出来。
