# 目标信号与查询配方

## 什么算「值得投奔」的信号

按可信度排：

1. **在持续做事**：最近 90 天有 commit/release，且提交者是 owner 本人（不是只 merge PR）。
2. **产品可见**：README 能一句话说清在做什么；有 demo、文档或 changelog。
3. **小团队**：owner 是个人或 10 人以下组织；issue 里创始人亲自回。
4. **有缺口**：issue/TODO/roadmap 里有具体没做完的事，且和你的强项对得上。
5. **可达**：公开邮箱、个人站、X 至少有一个；owner 最近在公开场合出现。

## 三个 MCP 各管什么

| MCP | 用它做什么 | 不要用它做什么 |
|---|---|---|
| `github`（`@fre4x/github`） | `search_repositories` 找仓库；`search_issues_and_prs` 找痛点与作者；`get_repository` / `list_issues` 补细节 | 不要 `create_issue` 去骚扰 |
| `leads`（`openleads`） | 用域名 / 姓名 / 公司找公开工作邮箱，标注 found / pattern / guessed | 不要拿 `guessed` 当已验证；不要群发 |
| `x`（Apify，默认未装） | 取消 `pack.yaml` 里 `x` 的注释后重新 build；用 X/Twitter Actor 搜公开推文 | 没配 `APIFY_TOKEN` 就不要绕；不要抓私密数据 |

## GitHub 查询配方

把 `<90d>` 换成「今天减 90 天」，例如 `2026-09-01`。一轮 4–6 条。

```text
topic:ai-agent pushed:> <90d>
topic:llm topic:developer-tools pushed:> <90d>
language:TypeScript topic:agents pushed:> <90d> stars:5..3000
language:Python topic:rag pushed:> <90d> stars:10..5000
"we are building" in:readme pushed:> <90d>
"hiring" in:readme pushed:> <90d>
```

找人不只靠仓库：

- 用 `search_issues_and_prs` 搜 `is:issue is:open "looking for" agent`，从 issue 作者与回复里找人。
- 对已选中的 login，用 `search_issues_and_prs` 加 `author:<login>` 看他最近在公开讨论里说什么。
- 顺藤摸瓜（**手动**）：看目标关注/star 了谁，一次不超过 10 个。

## X（Twitter）的正确用法

只通过 `x` MCP 的 Apify Actor，拿公开推文。查询示例：

```text
"building" (agents OR "AI agent") (hiring OR "looking for") since:<90d>
"we're hiring" agent since:<90d>
```

中文可搜：`招人 agent`、`正在做 agent`、`找合伙人`。看到抱怨具体技术问题的推文，比招聘帖更值得回——那是有痛点的信号。

没配 `APIFY_TOKEN` 时，直接说「X 这条线这轮没跑」，不要用记忆补。

## 不要用

- star 数当唯一标准。
- awesome-list / 教程仓库当团队。
- 抓关注列表、邮箱爆破、群发。
- 把「最近更新」当「还活着」——看 commit 作者与 release。
