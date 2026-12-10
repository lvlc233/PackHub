# 目标信号与查询配方

## 什么算「值得投奔」的信号

按可信度排：

1. **在持续做事**：最近 90 天有 commit/release，且提交者是 owner 本人（不是只 merge PR）。
2. **产品可见**：README 能一句话说清在做什么；有 demo、文档或 changelog。
3. **小团队**：owner 是个人或 10 人以下组织；issue 里创始人亲自回。
4. **有缺口**：issue/TODO/roadmap 里有具体没做完的事，且和你的强项对得上。
5. **可达**：GitHub 公开邮箱、博客、X 至少有一个；owner 最近在公开场合出现。

## GitHub 查询配方

把 `<90d>` 换成「今天减 90 天」的日期，例如 `2026-09-01`。一轮 4–6 条，别贪多。

```text
topic:ai-agent pushed:> <90d>
topic:llm topic:developer-tools pushed:> <90d>
language:TypeScript topic:agents pushed:> <90d> stars:5..3000
language:Python topic:rag pushed:> <90d> stars:10..5000
"we are building" in:readme pushed:> <90d>
"hiring" in:readme pushed:> <90d>
```

用户搜索（找个人创始人，不找仓库）：

```text
type:user followers:>100 location:China
type:user "building" agent in:bio
```

补充查询（按需，别全用）：

- 顺着目标组织看 `org:<name>/repos?sort=updated`，找他们最活跃的仓库。
- 看目标仓库的 recent issues：`repo:<owner>/<name> is:issue is:open sort:updated`，找具体痛点。
- 看 owner 的关注/star（**手动**，一次不超过 10 个）：不是抓取，是人工顺藤摸瓜。

## X（Twitter）的正确用法

只做**手动只读搜索**，不写爬虫、不绕登录、不批量抓取。在浏览器里用这些查询，看到合适的再手动记到 `hunt/notes.md`：

```text
"building" (agents OR "AI agent") (hiring OR "looking for") since:<90d>
"we're hiring" agent since:<90d>
"DM me" agent founder since:<90d>
```

中文可搜：`招人 agent`、`正在做 agent`、`找合伙人`。看到抱怨具体技术问题的推文，比招聘帖更值得回——那是有痛点的信号。

## 不要用

- star 数当唯一标准（star 高不等于适合你）。
- 只看 awesome-list / 教程仓库（那不是团队）。
- 抓取用户关注列表、邮箱爆破、群发。
- 把「最近更新」当成「还活着」——看 commit 作者与 release，不看 star。
