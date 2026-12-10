#!/usr/bin/env node
// 离线自检：不联网，只验扫描器的纯函数与技能文件本身。
// 装好后由 packhub check / pal verify 执行：node <skill>/scripts/self-test.mjs

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSearchUrl, dedupeRepos, mergeOwner, normalizeRepo, validatePlan } from './scan.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const failures = [];
const check = (label, condition, detail = '') => {
  if (condition) {
    console.log(`ok   ${label}`);
    return;
  }
  failures.push(label);
  console.log(`FAIL ${label} ${detail}`);
};

const url = buildSearchUrl('topic:ai-agent pushed:>2026-09-01', { perPage: 5 });
check('搜索 URL 带 per_page', url.includes('per_page=5'), url);
check('搜索 URL 编码 q', url.includes('q=topic%3Aai-agent'), url);

const repo = normalizeRepo({
  full_name: 'acme/agent',
  html_url: 'https://github.com/acme/agent',
  description: 'agent runtime',
  topics: ['ai-agent', 42],
  language: 'TypeScript',
  stargazers_count: 42,
  forks_count: 3,
  open_issues_count: 7,
  pushed_at: '2026-12-01T00:00:00Z',
  created_at: '2026-06-01T00:00:00Z',
  archived: false,
  homepage: 'https://acme.dev',
  owner: { login: 'acme', type: 'User', html_url: 'https://github.com/acme' },
});
check('normalizeRepo 映射字段', repo.fullName === 'acme/agent' && repo.stars === 42 && repo.language === 'TypeScript');
check('normalizeRepo 过滤非字符串 topic', repo.topics.length === 1 && repo.topics[0] === 'ai-agent');
check('normalizeRepo owner 初始为空资料', repo.owner.name === '' && repo.owner.email === '');

const merged = mergeOwner(repo.owner, {
  name: 'A C',
  company: 'Acme',
  blog: 'https://acme.dev',
  twitter_username: 'acme',
  email: 'a@acme.dev',
  bio: 'building agents',
  location: 'Shanghai',
  followers: 120,
  public_repos: 9,
});
check('mergeOwner 只并公开资料', merged.name === 'A C' && merged.email === 'a@acme.dev' && merged.followers === 120);

const deduped = dedupeRepos([repo, { ...repo }, normalizeRepo({ full_name: 'other/x', owner: { login: 'other' } })]);
check('dedupeRepos 按 fullName 去重', deduped.length === 2, String(deduped.length));

const richer = normalizeRepo({
  full_name: 'acme/agent',
  description: 'from second hit',
  topics: ['ai-agent'],
  owner: { login: 'acme' },
});
const mergedRepo = dedupeRepos([{ ...repo, topics: [] }, richer])[0];
check('dedupe 合并时保留信息', mergedRepo.topics.length === 1 && mergedRepo.topics[0] === 'ai-agent', JSON.stringify(mergedRepo.topics));

let rejected = false;
try {
  validatePlan({ queries: [] });
} catch {
  rejected = true;
}
check('validatePlan 拒绝空查询', rejected);

let badQuery = false;
try {
  validatePlan({ queries: [{ q: '' }] });
} catch {
  badQuery = true;
}
check('validatePlan 拒绝空 q', badQuery);

const skillFile = join(here, '..', 'SKILL.md');
check('SKILL.md 存在', existsSync(skillFile));
if (existsSync(skillFile)) {
  const skill = readFileSync(skillFile, 'utf8');
  check('SKILL.md 有 frontmatter name', /^---[\s\S]*?\nname:\s*\S+/m.test(skill));
  check('SKILL.md 有 frontmatter description', /^---[\s\S]*?\ndescription:\s*\S+/m.test(skill));
  check('SKILL.md 声明不自动发送', skill.includes('不自动发送'));
}

if (failures.length) {
  console.error(`\n${failures.length} 项不过`);
  process.exit(1);
}
console.log('\n自检通过');
