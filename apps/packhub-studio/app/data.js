/* Packhub Studio · 库里有什么，两个示例长什么样。
   合约见 docs/redesign-spec-v3.md 第 4 节：catalog 是资源，samples 是只读示例，labels 是令牌的中文兜底。
   文件路径都是资源内的相对路径（SKILL.md、scripts/check-links.mjs、mcp.json）。
   内容照真实清单和报告的形状写：Markdown 有 front matter，mcp 是真配置，脚本有 shebang 和 --self-test。 */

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

先用 tool/lint@1 跑 Markdown 格式检查，再在文档目录上跑这两条，都要退出码 0：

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
    '// Usage: node check-structure.mjs <dir> | --self-test',
    'import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";',
    'import { tmpdir } from "node:os";',
    'import { join } from "node:path";',
    '',
    'function collect(root) {',
    '  const files = [];',
    '',
    '  function walk(dir) {',
    '    for (const name of readdirSync(dir)) {',
    '      const full = join(dir, name);',
    '      if (statSync(full).isDirectory()) walk(full);',
    '      else if (full.endsWith(".md")) files.push(full);',
    '    }',
    '  }',
    '',
    '  walk(root);',
    '  return files;',
    '}',
    '',
    'function check(root) {',
    '  const files = collect(root);',
    '  const problems = [];',
    '',
    '  for (const file of files) {',
    '    const lines = readFileSync(file, "utf8").split("\\n");',
    '    let inFence = false;',
    '    let h1 = 0;',
    '',
    '    lines.forEach((line, index) => {',
    '      if (line.startsWith("```")) {',
    '        if (!inFence && line.trim() === "```") problems.push(file + ":" + (index + 1) + " 代码块没写语言");',
    '        inFence = !inFence;',
    '        return;',
    '      }',
    '      if (inFence) return;',
    '      if (line.startsWith("# ")) h1 += 1;',
    '    });',
    '',
    '    if (h1 !== 1) problems.push(file + ": 一级标题 " + h1 + " 个，应当 1 个");',
    '    if (inFence) problems.push(file + ": 代码块没收尾");',
    '  }',
    '',
    '  return { files, problems };',
    '}',
    '',
    'if (process.argv.includes("--self-test")) {',
    '  const dir = mkdtempSync(join(tmpdir(), "check-structure-"));',
    '  writeFileSync(join(dir, "ok.md"), "# 标题\\n\\n```js\\nconst a = 1;\\n```\\n", "utf8");',
    '  writeFileSync(join(dir, "bad.md"), "# 标题\\n\\n```\\n没有语言\\n", "utf8");',
    '  const good = check(dir).problems.filter((problem) => problem.includes("ok.md"));',
    '  const bad = check(dir).problems.filter((problem) => problem.includes("bad.md"));',
    '  rmSync(dir, { recursive: true, force: true });',
    '  if (good.length || !bad.length) {',
    '    console.error("self-test failed", { good, bad });',
    '    process.exit(1);',
    '  }',
    '  console.log("self-test ok");',
    '  process.exit(0);',
    '}',
    '',
    'const root = process.argv[2] ?? ".";',
    'const { files, problems } = check(root);',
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
    '// Usage: node check-links.mjs <dir> | --self-test',
    'import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";',
    'import { dirname, join, resolve } from "node:path";',
    'import { tmpdir } from "node:os";',
    '',
    'function collect(root) {',
    '  const files = [];',
    '',
    '  function walk(dir) {',
    '    for (const name of readdirSync(dir)) {',
    '      const full = join(dir, name);',
    '      if (statSync(full).isDirectory()) walk(full);',
    '      else if (full.endsWith(".md")) files.push(full);',
    '    }',
    '  }',
    '',
    '  walk(root);',
    '  return files;',
    '}',
    '',
    'function check(root) {',
    '  const files = collect(root);',
    '  const problems = [];',
    '  const heads = new Map();',
    '',
    '  function anchorsOf(file) {',
    '    if (!heads.has(file)) {',
    '      const text = existsSync(file) ? readFileSync(file, "utf8") : "";',
    '      const anchors = text.split("\\n")',
    '        .filter((line) => line.startsWith("#"))',
    '        .map((line) => line.replace(/^#+\\s*/, "").trim());',
    '      heads.set(file, new Set(anchors));',
    '    }',
    '    return heads.get(file);',
    '  }',
    '',
    '  for (const file of files) {',
    '    const text = readFileSync(file, "utf8");',
    '    for (const line of text.split("\\n")) {',
    '      const hit = line.match(/\\]\\(([^)\\s]+)\\)/);',
    '      if (!hit) continue;',
    '      const href = hit[1];',
    '      if (/^(https?:|mailto:)/.test(href)) continue;',
    '      const [path, anchor] = href.split("#");',
    '      const target = path ? resolve(dirname(file), path) : file;',
    '      if (!existsSync(target)) problems.push(file + ": 找不到 " + href);',
    '      else if (anchor && !anchorsOf(target).has(anchor)) problems.push(file + ": 锚点不存在 #" + anchor);',
    '    }',
    '  }',
    '',
    '  return { files, problems };',
    '}',
    '',
    'if (process.argv.includes("--self-test")) {',
    '  const dir = mkdtempSync(join(tmpdir(), "check-links-"));',
    '  writeFileSync(join(dir, "b.md"), "# B\\n", "utf8");',
    '  writeFileSync(join(dir, "a.md"), "# A\\n\\n[ok](./b.md)\\n[bad](./nope.md)\\n", "utf8");',
    '  const problems = check(dir).problems;',
    '  rmSync(dir, { recursive: true, force: true });',
    '  const ok = problems.length === 1 && problems[0].includes("nope.md");',
    '  if (!ok) {',
    '    console.error("self-test failed", problems);',
    '    process.exit(1);',
    '  }',
    '  console.log("self-test ok");',
    '  process.exit(0);',
    '}',
    '',
    'const root = process.argv[2] ?? ".";',
    'const { files, problems } = check(root);',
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

拿到一份草稿，按 content/style-guide@1 改。别一次全改，先只做两件事。

## 1. 砍

- 一句话里塞了两件事，拆成两句。
- 两句话在说同一件事，留更短的那句。

## 2. 说清楚

- 每个「这个」「那个」，换成具体名词。
- 每个「进行」「处理」，换成动作：跑、写、删、装。拿不准去查 content/team-conventions@1。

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
- 要你做的：重新排一次，旧记录会过期。
`;

  /* ---------- 库 ---------- */

  const catalog = [
    {
      id: 'doc-review',
      name: 'doc-review',
      label: '文档验收',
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
      label: 'lint 检查',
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
      label: '验收标准',
      type: 'knowledge',
      summary: '说明什么样的文档问题算阻断，什么样的不算。',
      source: {
        kind: 'library',
        label: '团队库',
        ref: 'library:review-rubric@1.0.0',
        pinned: '1.0.0'
      },
      license: 'MIT',
      files: [
        { path: 'review-rubric.md', content: REVIEW_RUBRIC }
      ],
      provides: ['content/review-rubric@1'],
      needs: []
    },
    {
      id: 'reader-brief',
      name: 'reader-brief',
      label: '读者简报',
      type: 'prompt',
      summary: '给冷读者的一段话：只回答两个问题，不提建议。',
      source: {
        kind: 'library',
        label: '团队库',
        ref: 'library:reader-brief@1.0.0',
        pinned: '1.0.0'
      },
      license: 'MIT',
      files: [
        { path: 'reader-brief.md', content: READER_BRIEF }
      ],
      provides: ['content/reader-brief@1'],
      needs: []
    },
    {
      id: 'team-conventions',
      name: 'team-conventions',
      label: '团队约定',
      type: 'knowledge',
      summary: '提交、分支、文档改动的团队约定。',
      source: {
        kind: 'library',
        label: '团队库',
        ref: 'library:team-conventions@1.2.0',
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
      label: '风格指南',
      type: 'knowledge',
      summary: '句子、段落、用词的规矩，给改稿的人当尺子。',
      source: {
        kind: 'library',
        label: '团队库',
        ref: 'library:style-guide@1.0.0',
        pinned: '1.0.0'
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
      label: '写作教练',
      type: 'skill',
      summary: '按风格指南和团队约定改稿：先砍，再说清楚。',
      source: {
        kind: 'library',
        label: '团队库',
        ref: 'library:writing-coach@1.1.0',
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
      label: '变更说明',
      type: 'prompt',
      summary: '写变更说明的三段：新增、变了、要你做什么。',
      source: {
        kind: 'library',
        label: '团队库',
        ref: 'library:release-notes@0.4.0',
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

  /* 令牌没有提供者、或拿不到资源 label 时的中文兜底。 */
  const labels = {
    'content/reader-brief@1': '读者简报',
    'content/review-rubric@1': '验收标准',
    'tool/lint@1': 'lint 检查',
    'content/style-guide@1': '风格指南',
    'content/team-conventions@1': '团队约定',
    'content/release-notes@1': '变更说明',
    'skill/doc-review@1': '文档验收',
    'skill/writing-coach@1': '写作教练'
  };

  const pick = (id) => {
    const item = catalog.find((entry) => entry.id === id);
    if (!item) throw new Error('库里没有 ' + id);
    return item;
  };

  /* 示例是只读的完整包。本机的三个资源在示例里当作团队库的钉版副本，
     这样 dsh 上的排练能全过；用户自己从本机加的资源仍然没有 pinned，排练会失败。 */
  const fromLibrary = (id, pinned) => ({
    kind: 'library',
    label: '团队库',
    ref: 'library:' + id + '@' + pinned,
    pinned: pinned
  });

  const put = (id, instanceId, importedAt, revisions, sourcePatch) => {
    const item = pick(id);
    const resource = {
      instanceId: instanceId,
      ...item,
      importedAt: importedAt,
      revisions: revisions || {}
    };
    if (sourcePatch) resource.source = { ...item.source, ...sourcePatch };
    return resource;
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
        put('doc-review', 'r1', '2026-11-22T08:44:00.000Z', {
          'SKILL.md': {
            before: DOC_REVIEW_SKILL,
            after: DOC_REVIEW_SKILL_REVISED,
            at: '2026-11-22T09:12:40.000Z'
          }
        }),
        put('markdownlint', 'r2', '2026-11-22T08:46:00.000Z', {}),
        put('review-rubric', 'r3', '2026-11-22T08:47:30.000Z', {
          'review-rubric.md': {
            before: REVIEW_RUBRIC,
            after: REVIEW_RUBRIC_REVISED,
            at: '2026-11-22T09:18:05.000Z'
          }
        }, fromLibrary('review-rubric', '1.0.0')),
        put('reader-brief', 'r4', '2026-11-22T08:49:00.000Z', {}, fromLibrary('reader-brief', '1.0.0'))
      ],
      verify: [
        { type: 'command', run: ['node', 'scripts/check-structure.mjs', '--self-test'] },
        { type: 'command', run: ['node', 'scripts/check-links.mjs', '--self-test'] }
      ],
      rehearsals: {
        dsh: {
          host: 'dsh',
          ok: true,
          ranAt: '2026-11-22T09:41:12.000Z',
          contentHash: 'sha256-zr3ftn/RbXzttZN6qgDegAMjKaDfqNpcZ6ozxj0EARk=',
          planHash: 'sha256-fq5Dhy5TVBh6h4nz0jCh65COGznxED0QmcNYO4YjC4c=',
          checks: [
            { id: 'manifest', type: 'manifest', label: '清单', status: 'pass', detail: '标题、承诺、标识、版本、许可证、宿主都齐' },
            { id: 'closure', type: 'closure', label: '能力', status: 'pass', detail: 'doc-review 要的三样都接上了：lint 检查、验收标准、读者简报' },
            { id: 'skill-frontmatter', type: 'skill-frontmatter', label: '技能说明', status: 'pass', detail: 'doc-review 的 SKILL.md 有 name 和 description' },
            { id: 'pinned', type: 'pinned', label: '钉版本', status: 'pass', detail: '4 个资源都钉在具体版本' },
            { id: 'references', type: 'references', label: '引用', status: 'pass', detail: '正文引用的令牌都在声明里：tool/lint@1、content/reader-brief@1、content/review-rubric@1' },
            { id: 'layout', type: 'layout', label: '落点', status: 'pass', detail: '技能 → skills/doc-review；其余写进 resources/' },
            { id: 'command', type: 'command', label: '自检', status: 'pass', detail: '2 条自检退出码 0' },
            { id: 'license', type: 'license', label: '许可证', status: 'pass', detail: 'MIT' }
          ],
          outcomes: [
            { resource: 'doc-review', op: 'link.skill', detail: '技能 → skills/doc-review' },
            { resource: 'markdownlint', op: 'register.mcp', detail: '工具服务 → dsh 的 markdownlint' },
            { resource: 'review-rubric', op: 'write', detail: '参考资料 → resources/review-rubric.md' },
            { resource: 'reader-brief', op: 'write', detail: '提示词 → resources/reader-brief.md' }
          ],
          steps: [
            { index: 1, title: '机械检查', status: 'pass', detail: 'lint、结构、链接都过，退出码 0' },
            { index: 2, title: '冷读', status: 'pass', detail: '读者只回答了两个问题，没有提建议' },
            { index: 3, title: '只修阻断项，不顺手改文风', status: 'pass', detail: '改了 1 处阻断项，措辞和版式没动' },
            { index: 4, title: '输出', status: 'pass', detail: '一张表：位置 · 问题 · 是否阻断 · 怎么改' }
          ],
          env: {
            runtime: 'packhub-studio',
            platform: 'win32',
            arch: 'x64'
          }
        }
      },
      submitted: null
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
        put('writing-coach', 'r1', '2026-11-28T06:14:00.000Z', {}),
        put('style-guide', 'r2', '2026-11-28T06:15:20.000Z', {}, fromLibrary('style-guide', '1.0.0')),
        put('release-notes', 'r3', '2026-12-02T03:19:00.000Z', {})
      ],
      verify: [],
      rehearsals: {},
      submitted: null
    }
  ];

  window.PH_DATA = { catalog: catalog, samples: samples, labels: labels };
})();
