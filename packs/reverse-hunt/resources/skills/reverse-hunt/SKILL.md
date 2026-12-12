---
name: reverse-hunt
description: Use when the user wants to find startups or small teams worth joining or collaborating with, starting from their own capability profile. Uses the pack's GitHub search MCP, OpenLeads MCP and optional Apify MCP; scores targets against evidence and writes a shortlist plus first-message drafts. Never sends messages, never guesses emails, never scrapes X by itself.
---

# Reverse hunt

这个包不自己搜数据。搜索、找人、找公开邮箱分别交给三个现成 MCP：

| 能力 | 用哪个 | 备注 |
|---|---|---|
| GitHub 仓库 / issue / PR 搜索 | `github` MCP（`@fre4x/github`） | 需要 `GITHUB_TOKEN`（或 `GITHUB_PAT`）；未配置就起不来 |
| 从公开来源找人 + 工作邮箱 | `leads` MCP（`openleads`） | 需要 Python 3.8+；标注 found / pattern / guessed |
| X/Twitter 公开推文 | 未默认安装 | 想接 X：取消 `pack.yaml` 里 `x` 那段的注释后重新 build，并配 `APIFY_TOKEN` |

工具名以宿主实际暴露为准。**任何一步工具不可用，就停下来告诉用户缺哪个，不要用记忆编数据。**

## 边界

- **不自动发送**：邮件、X DM、GitHub 评论只出草稿。
- **不猜邮箱**：`leads` 标了 `guessed` 的地址要原样保留标签，不能当已验证。
- **不抓 X**：X 只通过 `x` MCP 的 Apify Actor 拿公开数据；没配 token 就不碰。
- **不编证据**：每条判断至少一条链接；拿不到写「未知」。

## 0. 读画像

读包里的 `profile`（`profile.md`）。还有 `<...>` 占位符或「代表作品」为空，就先问，不要开扫。最少要：目标角色、最强技能、代表作品链接、想找的阶段/地点。

## 0.5 确认工具在

先列一次当前可用工具，确认这两个在：

- `github` MCP 的 `search_repositories`、`get_repository`、`list_issues`
- `leads` MCP 的 `find_leads`

任何一个不在，**停下**，告诉用户缺哪个、怎么补（`GITHUB_TOKEN` 配到宿主环境或 home 的 `launch.json`；`leads` 需要 Python 3.8+ 并首次运行装 venv），不要用记忆编数据。

## 1. 定查询

按 `targeting` 的配方，把日期算成「今天减 90 天」，准备 4–6 条：

```text
topic:ai-agent pushed:>2026-09-01
language:TypeScript topic:llm pushed:>2026-09-01 stars:5..3000
"we are building" in:readme pushed:>2026-09-01
```

## 2. 用 github MCP 扫

对每条查询调用 `search_repositories`（参数：`query`、可选 `limit`）。收下：

- `full_name`、`html_url`、`description`、`topics`、`language`
- `stargazers_count`、`pushed_at`、`archived`
- `owner.login`、`owner.type`、`owner.html_url`

不要一次拉 100 条；每轮 20–30 条，4 条查询封顶。

## 3. 粗筛（先扔掉）

1. `archived`
2. 最近推送早于 120 天
3. star > 5000 且用户没说要投大厂
4. 看不出在做什么产品
5. 纯 fork 收集号 / awesome-list / 教程仓库

剩下 10–20 个进评分。

## 4. 用 github MCP 补证据

对每个候选：

- `get_repository`：拿 README 摘要、homepage、默认分支。
- `list_issues`（最近 5–10 条）：找具体痛点、招聘信号、创始人亲自回复的痕迹。
- 需要看人：用 `search_issues_and_prs` 加 `author:<login>`，看这个 login 在公开 issue 里的发言；或让宿主自带的 web 搜索打开 `https://github.com/<login>`（如果宿主有 web 能力）。

## 5. 用 leads MCP 找公开联系方式

只对短名单候选调用 `find_leads`（一句自然语言，例如「<公司名> 的创始人和技术负责人」）。输入只能是你能确认的公开身份：个人站域名、公司域名、`login` 对应的姓名。

- 只用返回里带 `found` 或 `pattern` 的地址；`guessed` 必须保留标签。
- 找不到就写「无公开联系方式」，不要用 `login@users.noreply.github.com` 这类无效地址凑数。
- `leads` 不可用（没装 Python / MCP 起不来）时，联系方式一栏统一写「未查（leads 不可用）」。

## 6. 可选：X

这个包默认不装 X。用户明确要、并且已经把 `pack.yaml` 里 `x` 那段取消注释、配了 `APIFY_TOKEN` 之后才做：

- 用 Apify 的 X/Twitter actor 搜 `"building" (agents OR "AI agent") since:<90d>` 一类查询。
- 只收公开推文；把「抱怨具体问题」的推文当痛点证据，不把「求关注」当信号。
- 没装/没配就直接说「X 这条线这轮没跑」。

## 7. 评分与写信

用 `rubric` 六维表，每维给证据。**≥ 3.8** 进短名单，3.2–3.8 只做备选，< 3.2 丢弃。

每封信按 `outreach`：120–180 字，具体到他们最近做的一件事，给一个你的作品链接，提一个小请求。

## 8. 落盘

按 `report` 写：

```
hunt/<YYYY-MM-DD>/
  shortlist.md
  targets.json
  outreach/<login>.md
hunt/tracker.md
```

`shortlist.md` 里写清这轮用了哪些 MCP、哪些没跑（例如「X 未配置」）。

## 9. 复跑

先读 `tracker.md`：`contacted` 14 天内不重复，`closed` 不再出现；只有新证据才写第二封。

## 输出给用户

一句话结论（几个过线、先联系谁），再给短名单表，再给每封信的路径。不要把候选池全倒出来。
