#!/usr/bin/env node
// GitHub 候选扫描器（零依赖）：按 plan.json 的查询拉仓库，拉 owner 的公开资料，输出归一化 JSON。
//
// 用法：
//   node scan.mjs --plan plan.json --out candidates.json [--enrich 10]
//
// plan.json：
//   { "queries": [
//       { "q": "topic:ai-agent pushed:>2026-09-01", "sort": "updated", "perPage": 20 },
//       { "q": "language:TypeScript topic:llm pushed:>2026-09-01", "perPage": 20 }
//     ] }
//
// 环境变量：GITHUB_TOKEN 或 GH_TOKEN（可选；未认证 search 只有 10 次/分钟，脚本会在快用完时停）。
// 输出只含公开字段：不抓邮箱猜测，不抓关注列表，不写任何私有数据。

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const API = (process.env.GITHUB_API_BASE || 'https://api.github.com').replace(/\/+$/, '');
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';

/** GitHub 仓库搜索 URL；q 原样编码，不拼接额外逻辑。 */
export function buildSearchUrl(query, options = {}) {
  const params = new URLSearchParams({
    q: String(query),
    sort: String(options.sort ?? 'updated'),
    order: String(options.order ?? 'desc'),
    per_page: String(options.perPage ?? 20),
  });
  return `${API}/search/repositories?${params.toString()}`;
}

function text(value) {
  return typeof value === 'string' ? value : '';
}

/** 仓库 → 稳定形状。owner 先只放身份，公开资料由 mergeOwner 补。 */
export function normalizeRepo(item) {
  const owner = item && typeof item === 'object' && item.owner && typeof item.owner === 'object' ? item.owner : {};
  return {
    fullName: text(item && item.full_name),
    url: text(item && item.html_url),
    description: text(item && item.description),
    topics: Array.isArray(item && item.topics) ? item.topics.filter((topic) => typeof topic === 'string') : [],
    language: item && typeof item.language === 'string' ? item.language : null,
    stars: Number((item && item.stargazers_count) ?? 0),
    forks: Number((item && item.forks_count) ?? 0),
    openIssues: Number((item && item.open_issues_count) ?? 0),
    pushedAt: (item && item.pushed_at) ?? null,
    createdAt: (item && item.created_at) ?? null,
    archived: Boolean(item && item.archived),
    homepage: text(item && item.homepage),
    owner: {
      login: text(owner.login),
      type: text(owner.type) || 'User',
      url: text(owner.html_url),
      name: '',
      company: '',
      blog: '',
      twitter: '',
      email: '',
      bio: '',
      location: '',
      followers: null,
      publicRepos: null,
    },
  };
}

/** 把 /users/{login} 的公开资料并进 owner；只收公开字段，不做任何推断。 */
export function mergeOwner(owner, user) {
  const merged = { ...owner };
  if (!user || typeof user !== 'object') return merged;
  merged.name = text(user.name);
  merged.company = text(user.company);
  merged.blog = text(user.blog);
  merged.twitter = text(user.twitter_username);
  merged.email = text(user.email); // GitHub 上公开的 email 才可能有值
  merged.bio = text(user.bio);
  merged.location = text(user.location);
  merged.followers = Number.isFinite(Number(user.followers)) ? Number(user.followers) : null;
  merged.publicRepos = Number.isFinite(Number(user.public_repos)) ? Number(user.public_repos) : null;
  return merged;
}

/** 同一仓库被多个查询命中时合并成一份：保留已有信息，缺的用后命中的补。 */
export function dedupeRepos(repos) {
  const map = new Map();
  for (const repo of repos) {
    if (!repo || !repo.fullName) continue;
    const key = repo.fullName.toLowerCase();
    const previous = map.get(key);
    if (!previous) {
      map.set(key, repo);
      continue;
    }
    map.set(key, {
      ...previous,
      description: previous.description || repo.description,
      topics: previous.topics.length >= repo.topics.length ? previous.topics : repo.topics,
      homepage: previous.homepage || repo.homepage,
      owner: { ...previous.owner },
    });
  }
  return [...map.values()];
}

export function validatePlan(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('plan 要是对象');
  if (!Array.isArray(value.queries) || value.queries.length === 0) throw new Error('plan.queries 要是非空数组');
  value.queries.forEach((query, index) => {
    if (!query || typeof query !== 'object') throw new Error(`plan.queries[${index}] 要是对象`);
    if (typeof query.q !== 'string' || !query.q.trim()) throw new Error(`plan.queries[${index}].q 要是非空字符串`);
    if (query.perPage !== undefined && (!Number.isInteger(query.perPage) || query.perPage < 1 || query.perPage > 100)) {
      throw new Error(`plan.queries[${index}].perPage 要是 1-100 的整数`);
    }
  });
  return value;
}

async function request(url) {
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'packhub-reverse-hunt/0.1',
  };
  if (TOKEN) headers.authorization = `Bearer ${TOKEN}`;
  const response = await fetch(url, { headers });
  const rate = {
    limit: response.headers.get('x-ratelimit-limit'),
    remaining: response.headers.get('x-ratelimit-remaining'),
    reset: response.headers.get('x-ratelimit-reset'),
  };
  if (!response.ok) {
    const body = await response.text();
    const hint = response.status === 403 || response.status === 429
      ? `（多半是限流：配 GITHUB_TOKEN，或等到 reset=${rate.reset}）`
      : '';
    throw new Error(`GitHub ${response.status} ${url}${hint}\n${body.slice(0, 300)}`);
  }
  return { data: await response.json(), rate };
}

async function fetchUser(login) {
  const { data } = await request(`${API}/users/${encodeURIComponent(login)}`);
  return data;
}

function argValue(argv, name) {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
}

async function main() {
  const argv = process.argv.slice(2);
  const planPath = argValue(argv, 'plan');
  const outPath = argValue(argv, 'out');
  const enrich = Number(argValue(argv, 'enrich') ?? 10);
  if (!planPath || !outPath) {
    console.error('用法：node scan.mjs --plan plan.json --out candidates.json [--enrich 10]');
    process.exit(2);
  }

  const plan = validatePlan(JSON.parse(readFileSync(planPath, 'utf8').replace(/^\uFEFF/, '')));
  const collected = [];
  const rate = { limit: null, remaining: null, reset: null };

  for (const query of plan.queries) {
    const { data, rate: current } = await request(buildSearchUrl(query.q, query));
    rate.limit = current.limit ?? rate.limit;
    rate.remaining = current.remaining ?? rate.remaining;
    rate.reset = current.reset ?? rate.reset;
    const items = Array.isArray(data.items) ? data.items : [];
    console.error(`query ok: ${query.q} → ${items.length}`);
    collected.push(...items.map(normalizeRepo));
    if (rate.remaining !== null && Number(rate.remaining) <= 1) {
      console.error('rate limit 快用完了，停止抓取；下面的结果不完整');
      break;
    }
  }

  const repos = dedupeRepos(collected)
    .sort((a, b) => String(b.pushedAt ?? '').localeCompare(String(a.pushedAt ?? '')));

  const top = Math.max(0, Math.min(Number.isFinite(enrich) ? enrich : 0, repos.length));
  const cache = new Map();
  for (let index = 0; index < top; index += 1) {
    const login = repos[index].owner.login;
    if (!login) continue;
    if (!cache.has(login)) {
      try {
        cache.set(login, await fetchUser(login));
      } catch (err) {
        console.error(`owner 资料没拉到 ${login}: ${err.message}`);
        cache.set(login, null);
      }
    }
    repos[index] = { ...repos[index], owner: mergeOwner(repos[index].owner, cache.get(login)) };
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    authenticated: Boolean(TOKEN),
    rate,
    queries: plan.queries.map((query) => query.q),
    repos,
  };
  writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.error(`wrote ${repos.length} repos → ${outPath}`);
  if (!TOKEN) console.error('没配 GITHUB_TOKEN：只适合一次小查询；正式跑请配 token');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err && err.message ? err.message : err);
    process.exit(2);
  });
}
