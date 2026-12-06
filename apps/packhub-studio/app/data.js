/* Packhub Studio · 库里有什么，两个示例长什么样。
   合约见 docs/redesign-spec.md 第 4 节：catalog 是资源，samples 是只读示例。
   文件路径都是资源内的相对路径（SKILL.md、scripts/check-links.mjs、mcp.json）。
   内容照真实清单和报告的形状写：Markdown 有 front matter，mcp 是真配置，脚本有 shebang。 */

(function () {
  'use strict';

  /* ---------- 资源内容 ---------- */

  const DOC_REVIEW_SKILL = `---
name: doc-review
description: 文档交付前的验收：先机械检查，再让一个没读过的人冷读。
version: 1
---

# 文档验收

文档写完、要交出去之前跑一遍。顺序不能反：先机械检查，再冷读。

## 1. 机械检查

在文档目录上跑这两条，都要退出码 0：

    node scripts/check-structure.mjs .
    node scripts/check-links.mjs .

## 2. 冷读

用 content/reader-brief@1 起一个只读过目的、没读过实现过程的读者。整份给对方，只让对方回答两件事：

- 目的里说的问题，文档答得出吗？
- 照着步骤走，会卡在哪一步？

## 3. 只修阻断项

按 content/review-rubric@1 判。走不通、答不出是阻断项；其他记下来，不改。

## 输出

一张表：位置 · 问题 · 是否阻断 · 怎么改。没有阻断项就写「可以交付」。
`;

  // 修订：第 3 步写清「别顺手改文风」，把「不算阻断」的范围说死。
  const DOC_REVIEW_SKILL_REVISED = DOC_REVIEW_SKILL
    .replace('## 3. 只修阻断项\n', '## 3. 只修阻断项，不顺手改文风\n')
    .replace('走不通、答不出是阻断项；其他记下来，不改。',
      '走不通、答不出才是阻断项；措辞、例子、版式都不算，只记下来。');

  const CHECK_STRUCTURE = [
    '#!/usr/bin/env node',
    '// 结构检查：一级标题、代码块语言、代码块收尾。',
    'import { readFileSync, readdirSync, statSync } from "node:fs";',
    'import { join } from "node:path";',
    '',
    'const root = process.argv[2] ?? ".";',
    'const files = [];',
    '',
    'function walk(dir) {',
    '  for (const name of readdirSync(dir)) {',
    '    const full = join(dir, name);',
    '    if (statSync(full).isDirectory()) walk(full);',
    '    else if (full.endsWith(".md")) files.push(full);',
    '  }',
    '}',
    '',
    'walk(root);',
    '',
    'const problems = [];',
    '',
    'for (const file of files) {',
    '  const lines = readFileSync(file, "utf8").split("\\n");',
    '  let inFence = false;',
    '  let h1 = 0;',
    '',
    '  lines.forEach((line, index) => {',
    '    if (line.startsWith("```")) {',
    '      if (!inFence && line.trim() === "```") problems.push(file + ":" + (index + 1) + " 代码块没写语言");',
    '      inFence = !inFence;',
    '      return;',
    '    }',
    '    if (inFence) return;',
    '    if (line.startsWith("# ")) h1 += 1;',
    '  });',
    '',
    '  if (h1 !== 1) problems.push(file + ": 一级标题 " + h1 + " 个，应当 1 个");',
    '  if (inFence) problems.push(file + ": 代码块没收尾");',
    '}',
    '',
    'if (problems.length) {',
    '  for (const problem of problems) console.error(problem);',
    '  process.exit(1);',
    '}',
    '',
    'console.log("ok · " + files.length + " 份文档");',
  ].join('\n') + '\n';

  const CHECK_LINKS = [
    '#!/usr/bin/env node',
    '// 链接检查：站内相对路径是否存在，锚点是否落在目标文件里。',
    'import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";',
    'import { dirname, join, resolve } from "node:path";',
    '',
    'const root = process.argv[2] ?? ".";',
    'const files = [];',
    '',
    'function walk(dir) {',
    '  for (const name of readdirSync(dir)) {',
    '    const full = join(dir, name);',
    '    if (statSync(full).isDirectory()) walk(full);',
    '    else if (full.endsWith(".md")) files.push(full);',
    '  }',
    '}',
    '',
    'walk(root);',
    '',
    'const problems = [];',
    'const heads = new Map();',
    '',
    'function anchorsOf(file) {',
    '  if (!heads.has(file)) {',
    '    const text = existsSync(file) ? readFileSync(file, "utf8") : "";',
    '    const anchors = text.split("\\n")',
    '      .filter((line) => line.startsWith("#"))',
    '      .map((line) => line.replace(/^#+\\s*/, "").trim());',
    '    heads.set(file, new Set(anchors));',
    '  }',
    '  return heads.get(file);',
    '}',
    '',
    'for (const file of files) {',
    '  const text = readFileSync(file, "utf8");',
    '  for (const line of text.split("\\n")) {',
    '    const hit = line.match(/\\]\\(([^)\\s]+)\\)/);',
    '    if (!hit) continue;',
    '    const href = hit[1];',
    '    if (/^(https?:|mailto:)/.test(href)) continue;',
    '    const [path, anchor] = href.split("#");',
    '    const target = path ? resolve(dirname(file), path) : file;',
    '    if (!existsSync(target)) problems.push(file + ": 找不到 " + href);',
    '    else if (anchor && !anchorsOf(target).has(anchor)) problems.push(file + ": 锚点不存在 #" + anchor);',
    '  }',
    '}',
    '',
    'if (problems.length) {',
    '  for (const problem of problems) console.error(problem);',
    '  process.exit(1);',
    '}',
    '',
    'console.log("ok · " + files.length + " 份文档的链接都通");',
  ].join('\n') + '\n';

  const MARKDOWNLINT_MCP = [
    '{',
    '  "mcpServers": {',
    '    "markdownlint": {',
    '      "transport": "stdio",',
    '      "command": "npx",',
    '      "args": ["-y", "@dougis/markdown-lint-mcp@1.0.5"],',
    '      "env": {}',
    '    }',
    '  }',
    '}',
  ].join('\n') + '\n';

  const REVIEW_RUBRIC = `---
title: 验收标准
kind: rubric
---

# 验收标准

只判一类问题算不算阻断。

## 阻断

- 照着步骤走，走不通（命令、路径、前置条件）。
- 目的里明说的问题，文档里答不出。

## 不算阻断

- 措辞、排版、例子多少。
- 更远的用法没写。

## 怎么写一条

位置 · 读者会卡在哪 · 怎么改。三件事写齐，别写「建议优化」。
`;

  // 修订：把「关键步骤没例子」升成阻断项，例子多少不再算无关。
  const REVIEW_RUBRIC_REVISED = REVIEW_RUBRIC
    .replace('- 目的里明说的问题，文档里答不出。\n',
      '- 目的里明说的问题，文档里答不出。\n- 关键步骤没有能照着抄的例子。\n')
    .replace('- 措辞、排版、例子多少。\n', '- 措辞、排版。\n');

  const READER_BRIEF = `你是一个第一次读这份文档的人。你只读过它的目的，没参与过它的实现。

只回答两件事：

1. 照着做，哪一步会卡住？写清第几步、卡在哪。
2. 目的里说的问题，这份文档答得出吗？

不要提改进建议，不要夸，也不要总结。答不出就写答不出。
`;

  const TEAM_CONVENTIONS = `---
title: 团队约定
kind: conventions
---

# 团队约定

## 提交

- 第一行写做了什么，正文写为什么。
- 一个提交只做一件事；顺手做的另开一个。

## 分支

- feature/ 或 fix/ 开头，后面跟短横线连的小写说明。

## 文档

- 行为变了，同一个提交里改文档。
- 过期的事实直接删，不留旧描述。
`;

  const STYLE_GUIDE = `---
title: 团队风格指南
kind: style
---

# 风格指南

## 句子

- 一句话说完一件事。
- 主语在前，动作在后。
- 不用「值得注意的是」「不难发现」「由此可见」。

## 段落

- 一段一个意思，不超过五行。
- 列表只用来并列，不用来藏段落。

## 用词

- 用具体的动词：跑、写、删、装。不用「进行」「处理」。
- 专有名词保留原文：dsh、MCP、skill、packhub。
`;

  const WRITING_COACH_SKILL = `---
name: writing-coach
description: 按团队的风格指南改稿：先砍，再说清楚。
version: 2
---

# 写作教练

拿到一份草稿，按 content/style-guide@1 和 content/team-conventions@1 改。别一次全改，先只做两件事。

## 1. 砍

- 一句话里塞了两件事，拆成两句。
- 两句话在说同一件事，留更短的那句。

## 2. 说清楚

- 每个「这个」「那个」，换成具体名词。
- 每个「进行」「处理」，换成动作：跑、写、删、装。

## 输出

- 改后的稿子。
- 三行以内：动了哪几处，为什么动。

风格拿不准时按 style-guide；团队约定优先于风格指南。
`;

  const RELEASE_NOTES = `---
title: 变更说明
kind: prompt
---

# 变更说明

写给要用这个包的人。一条一行，动词开头。

## 三条就够

- 新增：agent 现在多会做什么。
- 变了：旧做法会变成什么样。
- 要你做的：装完要重跑什么、要改什么。

## 不写

- 内部重构、测试、依赖升级，除非用法变了。
- 「优化了体验」这种话。

## 例子

- 新增：装完之后 agent 先跑结构和链接检查，再冷读。
- 变了：只有两类问题算阻断，建议项不再计入。
- 要你做的：重新试装一次，旧证据会过期。
`;

  /* ---------- 库 ---------- */

  const catalog = [
    {
      id: 'doc-review',
      name: 'doc-review',
      type: 'skill',
      summary: '跑完结构和链接检查，再让一个没读过的人冷读，只修阻断项。',
      source: {
        kind: 'github',
        label: 'lvlc233/skill-hub',
        ref: 'github:lvlc233/skill-hub/skills/doc-review@9f2c1ab',
        pinned: '9f2c1ab'
      },
      license: 'MIT',
      files: [
        { path: 'SKILL.md', content: DOC_REVIEW_SKILL },
        { path: 'scripts/check-structure.mjs', content: CHECK_STRUCTURE },
        { path: 'scripts/check-links.mjs', content: CHECK_LINKS }
      ],
      provides: ['skill/doc-review@1'],
      needs: ['tool/lint@1', 'content/review-rubric@1', 'content/reader-brief@1']
    },
    {
      id: 'markdownlint',
      name: 'markdownlint',
      type: 'mcp',
      summary: '在 agent 里跑 Markdown 格式检查，给出行号和规则名。',
      source: {
        kind: 'npm',
        label: '@dougis/markdown-lint-mcp',
        ref: 'npm:@dougis/markdown-lint-mcp@1.0.5',
        pinned: '1.0.5'
      },
      license: 'MIT',
      files: [
        { path: 'mcp.json', content: MARKDOWNLINT_MCP }
      ],
      provides: ['tool/lint@1'],
      needs: []
    },
    {
      id: 'review-rubric',
      name: 'review-rubric',
      type: 'knowledge',
      summary: '说明什么样的文档问题算阻断，什么样的不算。',
      source: {
        kind: 'local',
        label: '本机 · 验收笔记',
        ref: './resources/review-rubric.md',
        pinned: null
      },
      license: 'UNLICENSED',
      files: [
        { path: 'review-rubric.md', content: REVIEW_RUBRIC }
      ],
      provides: ['content/review-rubric@1'],
      needs: []
    },
    {
      id: 'reader-brief',
      name: 'reader-brief',
      type: 'prompt',
      summary: '给冷读者的一段话：只回答两个问题，不提建议。',
      source: {
        kind: 'local',
        label: '本机 · 冷读说明',
        ref: './resources/reader-brief.md',
        pinned: null
      },
      license: 'UNLICENSED',
      files: [
        { path: 'reader-brief.md', content: READER_BRIEF }
      ],
      provides: ['content/reader-brief@1'],
      needs: []
    },
    {
      id: 'team-conventions',
      name: 'team-conventions',
      type: 'knowledge',
      summary: '提交、分支、文档改动的团队约定。',
      source: {
        kind: 'library',
        label: '团队库',
        ref: 'library:team-conventions@1',
        pinned: '1.2.0'
      },
      license: 'UNLICENSED',
      files: [
        { path: 'team-conventions.md', content: TEAM_CONVENTIONS }
      ],
      provides: ['content/team-conventions@1'],
      needs: []
    },
    {
      id: 'style-guide',
      name: 'style-guide',
      type: 'knowledge',
      summary: '句子、段落、用词的规矩，给改稿的人当尺子。',
      source: {
        kind: 'local',
        label: '本机 · 风格指南',
        ref: './docs/style-guide.md',
        pinned: null
      },
      license: 'UNLICENSED',
      files: [
        { path: 'style-guide.md', content: STYLE_GUIDE }
      ],
      provides: ['content/style-guide@1'],
      needs: []
    },
    {
      id: 'writing-coach',
      name: 'writing-coach',
      type: 'skill',
      summary: '按风格指南和团队约定改稿：先砍，再说清楚。',
      source: {
        kind: 'library',
        label: '团队库',
        ref: 'library:writing-coach@1',
        pinned: '1.1.0'
      },
      license: 'Apache-2.0',
      files: [
        { path: 'writing-coach/SKILL.md', content: WRITING_COACH_SKILL }
      ],
      provides: ['skill/writing-coach@1'],
      needs: ['content/style-guide@1', 'content/team-conventions@1']
    },
    {
      id: 'release-notes',
      name: 'release-notes',
      type: 'prompt',
      summary: '写变更说明的三段：新增、变了、要你做什么。',
      source: {
        kind: 'library',
        label: '团队库',
        ref: 'library:release-notes@1',
        pinned: '0.4.0'
      },
      license: 'UNLICENSED',
      files: [
        { path: 'release-notes.md', content: RELEASE_NOTES }
      ],
      provides: ['content/release-notes@1'],
      needs: []
    }
  ];

  const pick = (id) => {
    const item = catalog.find((entry) => entry.id === id);
    if (!item) throw new Error('库里没有 ' + id);
    return item;
  };

  /* ---------- 示例 ---------- */

  const samples = [
    {
      id: 'sample-doc-review',
      sample: true,
      title: '文档验收',
      slug: 'lvlc233/doc-review',
      promise: '在交付前让 agent 自己跑一遍检查，再做一次冷读。',
      version: '0.1.0',
      license: 'MIT',
      hosts: ['dsh'],
      createdAt: '2026-11-22T08:40:00.000Z',
      updatedAt: '2026-11-22T09:41:12.000Z',
      resources: [
        {
          instanceId: 'r1',
          ...pick('doc-review'),
          importedAt: '2026-11-22T08:44:00.000Z',
          revisions: {
            'SKILL.md': {
              before: DOC_REVIEW_SKILL,
              after: DOC_REVIEW_SKILL_REVISED,
              at: '2026-11-22T09:12:40.000Z'
            }
          }
        },
        {
          instanceId: 'r2',
          ...pick('markdownlint'),
          importedAt: '2026-11-22T08:46:00.000Z',
          revisions: {}
        },
        {
          instanceId: 'r3',
          ...pick('review-rubric'),
          importedAt: '2026-11-22T08:47:30.000Z',
          revisions: {
            'review-rubric.md': {
              before: REVIEW_RUBRIC,
              after: REVIEW_RUBRIC_REVISED,
              at: '2026-11-22T09:18:05.000Z'
            }
          }
        },
        {
          instanceId: 'r4',
          ...pick('reader-brief'),
          importedAt: '2026-11-22T08:49:00.000Z',
          revisions: {}
        }
      ],
      proofs: {
        dsh: {
          host: 'dsh',
          ok: true,
          ranAt: '2026-11-22T09:41:12.000Z',
          checks: [
            {
              id: 'manifest',
              label: '清单',
              status: 'pass',
              detail: '解析清单 · 4 个资源，2 处修订'
            },
            {
              id: 'capabilities',
              label: '能力',
              status: 'pass',
              detail: '4 项需要都有提供者'
            },
            {
              id: 'resolve',
              label: '取回',
              status: 'pass',
              detail: '4 个资源都取到钉住的版本'
            },
            {
              id: 'layout',
              label: '落点',
              status: 'pass',
              detail: '按 dsh 的目录写入 skills/ 与 resources/'
            },
            {
              id: 'mcp',
              label: '工具服务',
              status: 'pass',
              detail: 'markdownlint 注册为 stdio 工具服务'
            },
            {
              id: 'revisions',
              label: '你的修订',
              status: 'pass',
              detail: '2 处修订写进文件，上游原文没动'
            },
            {
              id: 'integrity',
              label: '完整性',
              status: 'pass',
              detail: '内容指纹和计划指纹都能复算'
            },
            {
              id: 'command',
              label: '检查命令',
              status: 'pass',
              detail: '2 条自检退出码 0'
            }
          ],
          outcomes: [
            { resource: 'doc-review', detail: 'skill → skills/doc-review' },
            { resource: 'markdownlint', detail: 'mcp → 注册到 dsh 的工具服务' },
            { resource: 'review-rubric', detail: 'knowledge → resources/review-rubric.md' },
            { resource: 'reader-brief', detail: 'prompt → resources/reader-brief.md' }
          ]
        }
      },
      shipped: null
    },
    {
      id: 'sample-writing',
      sample: true,
      title: '写作工作流',
      slug: 'lvlc233/writing-workflow',
      promise: '把团队的写作规矩交给 agent，让它按同一套标准改稿。',
      version: '0.1.0',
      license: 'MIT',
      hosts: ['dsh'],
      createdAt: '2026-11-28T06:12:00.000Z',
      updatedAt: '2026-12-02T03:20:00.000Z',
      resources: [
        {
          instanceId: 'r1',
          ...pick('writing-coach'),
          importedAt: '2026-11-28T06:14:00.000Z',
          revisions: {}
        },
        {
          instanceId: 'r2',
          ...pick('style-guide'),
          importedAt: '2026-11-28T06:15:20.000Z',
          revisions: {}
        },
        {
          instanceId: 'r3',
          ...pick('release-notes'),
          importedAt: '2026-12-02T03:19:00.000Z',
          revisions: {}
        }
      ],
      proofs: {},
      shipped: null
    }
  ];

  const registry = [
    {
      name: 'lvlc233/doc-review',
      title: '文档验收',
      description: '文档写完后先跑结构、链接和 Markdown 格式检查，再让独立读者按“目的内是否答得出、路径是否走得通”做一次冷读，最后只修阻断项。',
      latest: '0.1.0',
      versions: [{ version: '0.1.0', at: '2026-11-22T20:09:14.984Z', checks: 2, outcomes: 4, trust: 'verified' }],
      trust: 'verified',
      visibility: 'public',
      resourceCount: 4,
      install: 'pal install lvlc233/doc-review',
      license: 'MIT'
    },
    {
      name: 'lvlc233/remote-demo',
      title: '远程资源示例',
      description: '一个只用远程资源的整合包：GitHub tarball 里的文档 + 固定 commit 上的一份 README。用来验证「别人能装」这条链路。',
      latest: '0.0.1',
      versions: [{ version: '0.0.1', at: '2026-11-22T18:51:03.760Z', checks: 2, outcomes: 2, trust: 'verified' }],
      trust: 'verified',
      visibility: 'public',
      resourceCount: 2,
      install: 'pal install lvlc233/remote-demo',
      license: 'MIT'
    },
    {
      name: 'lvlc233/team-conventions',
      title: '团队约定包',
      description: '一份团队代码规范、一套提交信息约定、一个 EditorConfig 片段。装完即可被 Agent 引用。',
      latest: '0.0.2',
      versions: [{ version: '0.0.2', at: '2026-11-22T18:51:03.793Z', checks: 0, outcomes: 3, trust: 'verified' }],
      trust: 'verified',
      visibility: 'public',
      resourceCount: 3,
      install: 'pal install lvlc233/team-conventions',
      license: 'CC-BY-4.0'
    }
  ];

  window.PH_DATA = { catalog, samples, registry };
})();
