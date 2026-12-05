// 项目页（CONTRACT §6.6）：选目录 → 扫描 → 按内容分三列（可安装的整合包 / 已装实例 / 可接管项目）。
// 契约 §5.1：export function render(ctx) → HTML 字符串；交互一律 data-action，由 app.js 委托。
//
// 读 ctx.state：project（{ dir, candidates, summary, problems, error? } | null）、loading、errors.projects
// 依赖 ctx.actions：pickProjectDir()、scanProject(dir)、openPath(path)、
//   install-project（data-dir / data-host）、adopt-candidate（data-dir / data-host）——后两个由 app.js 转成写动作。
//
// 硬约束：候选身份来自后端 scan（name / version / harness / pack / packs / problem），页面不拿文件名猜身份；
// 扫描失败只显示错误与 problems，不显示「0 个候选」；空目录与扫描失败分开渲染。

import {
  alertBlock,
  btnLabel,
  button,
  emptyState,
  errorParts,
  pageHead,
  resolveEsc
} from '../components/html.js';

const columns = [
  {
    key: 'pack',
    title: '可安装的整合包',
    hint: '目录里有 packhub.yaml，可以装进这个项目。',
    empty: '没有可安装的整合包。'
  },
  {
    key: 'instance',
    title: '已装实例',
    hint: '目录里有 instance.json，可以接管进 PAL。',
    empty: '没有已装实例。'
  },
  {
    key: 'environment',
    title: '可接管项目',
    hint: '目录里装过整合包（.packhub/state.json），可以接管。',
    empty: '没有可接管的项目。'
  }
];

/** 后端 scan 的 kind 是 pack / instance / environment；没有 kind 时按标记文件兜底，不猜别的。 */
function kindOf(candidate) {
  const kind = candidate && typeof candidate === 'object' && candidate.kind ? String(candidate.kind) : '';
  if (columns.some((col) => col.key === kind)) return kind;
  const path = String((candidate && (candidate.file || candidate.path)) || '');
  if (/(^|[\\/])packhub\.ya?ml$/i.test(path)) return 'pack';
  if (/(^|[\\/])instance\.json$/i.test(path)) return 'instance';
  if (/(^|[\\/])\.packhub[\\/]state\.json$/i.test(path)) return 'environment';
  return '';
}

const baseName = (p) =>
  String(p || '')
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .filter(Boolean)
    .pop() || '';

function harnessText(ctx, raw) {
  const fn = ctx && ctx.fmt && ctx.fmt.harnessLabel;
  if (typeof fn === 'function') {
    try {
      const value = fn(raw);
      if (value) return String(value);
    } catch {
      /* app.js 的本地化函数出错时退回原始值 */
    }
  }
  return raw ? String(raw) : '未知宿主';
}

/** 候选身份摘要：全部来自后端 scan，取不到的项不写。 */
function summaryParts(ctx, candidate) {
  const kind = kindOf(candidate);
  const parts = [];
  if (kind === 'pack') {
    parts.push(candidate.version ? `整合包 ${candidate.version}` : '未记录版本');
  } else if (kind === 'instance') {
    if (candidate.harness) parts.push(`宿主 ${harnessText(ctx, candidate.harness)}`);
    const pack = candidate.pack && typeof candidate.pack === 'object' ? candidate.pack : null;
    if (pack && pack.name) parts.push(`整合包 ${pack.name}${pack.version ? ` ${pack.version}` : ''}`);
  } else if (kind === 'environment') {
    const count = Number(candidate.packs);
    parts.push(Number.isFinite(count) ? `已装 ${count} 个整合包` : '装过整合包');
  }
  return parts;
}

function renderCandidate(esc, ctx, candidate, kind) {
  const path = String(candidate.path || '');
  const name = String(candidate.name || '').trim() || baseName(path) || '未命名目录';
  const parts = summaryParts(ctx, candidate);
  const problem = candidate.problem ? String(candidate.problem) : '';
  const broken = candidate.broken === true;

  const actions = [];
  // 扫描已经说明内容不完整（缺 metadata.name / 没有 packs 对象 …）时不给写动作：
  // 承诺了也做不成，只留「打开目录」让人自己看。
  if (!problem) {
    if (kind === 'pack' && !broken) {
      actions.push(
        button({
          label: btnLabel('install', '装进这个项目'),
          action: 'install-project',
          dir: path,
          host: candidate.harness ? String(candidate.harness) : '',
          kind: 'quiet',
          size: 'sm'
        })
      );
    } else if ((kind === 'instance' || kind === 'environment') && !broken) {
      actions.push(
        button({
          label: btnLabel('link', '接管'),
          action: 'adopt-candidate',
          dir: path,
          host: kind === 'instance' && candidate.harness ? String(candidate.harness) : '',
          kind: 'quiet',
          size: 'sm'
        })
      );
    }
  }
  actions.push(
    button({ label: btnLabel('folder', '打开目录'), action: 'open-path', path, kind: 'quiet', size: 'sm' })
  );

  return `<div class="cand" data-kind="${esc(kind)}">
    <div class="cand-body">
      <span class="cand-name">${esc(name)}</span>
      ${parts.length ? `<span class="cand-meta">${esc(parts.join(' · '))}</span>` : ''}
      ${problem ? `<span class="cand-problem${broken ? ' is-bad' : ''}">${esc(problem)}</span>` : ''}
    </div>
    <div class="cand-actions">${actions.join('')}</div>
  </div>`;
}

function renderColumn(esc, ctx, column, items) {
  return `<section class="scan-col" data-kind="${column.key}">
    <header class="scan-col-head">
      <h2 class="scan-title">${esc(column.title)}</h2>
      <span class="chip">${items.length} 个</span>
    </header>
    <p class="scan-hint">${esc(column.hint)}</p>
    ${
      items.length
        ? `<div class="scan-items">${items.map((item) => renderCandidate(esc, ctx, item, column.key)).join('')}</div>`
        : `<p class="scan-miss">${esc(column.empty)}</p>`
    }
  </section>`;
}

function problemsBlock(esc, problems) {
  if (!problems.length) return '';
  const lines = problems.slice(0, 4).map((item) => {
    const dir = String((item && item.dir) || '');
    const reason = String((item && item.reason) || '读不了');
    return `<span class="problem-line"><code class="mono">${esc(dir)}</code>${esc(reason)}</span>`;
  });
  const rest = problems.length - lines.length;
  return alertBlock({
    tone: 'warn',
    title: `${problems.length} 个目录读不了`,
    body: `<span class="problem-list">${lines.join('')}${
      rest > 0 ? `<span class="problem-line">还有 ${rest} 个目录</span>` : ''
    }</span>`
  });
}

export function render(ctx = {}) {
  const esc = resolveEsc(ctx);
  const state = (ctx && ctx.state) || {};
  const project = state.project && typeof state.project === 'object' ? state.project : null;
  const dir = project && project.dir ? String(project.dir) : '';
  const candidates = project && Array.isArray(project.candidates) ? project.candidates.filter(Boolean) : [];
  const problems = project && Array.isArray(project.problems) ? project.problems : [];
  const loading = Boolean(state.loading) || Boolean(project && project.loading);
  const pageErrors = state.errors && typeof state.errors === 'object' ? state.errors : {};
  const scanError = (project && project.error) || (!project ? pageErrors.projects : null) || null;

  const head = `<section class="page" data-page="projects" aria-labelledby="page-title-projects">
    ${pageHead('page-title-projects', '项目')}`;

  // 还没选目录：只给一个动作。
  if (!dir) {
    const errorBlock = scanError
      ? (() => {
          const info = errorParts(scanError);
          return alertBlock({
            tone: 'error',
            title: info.title || '选择目录失败',
            body: esc([info.detail].filter(Boolean).join(' · ')),
            action: button({ label: btnLabel('folder', '重新选择'), action: 'pick-project-dir', kind: 'quiet' })
          });
        })()
      : '';
    return `${head}
      ${errorBlock}
      ${emptyState({
        title: '还没有选择项目目录',
        hint: '选一个目录，看看里面能装什么、装了什么，再决定下一步。',
        mark: 'projects',
        testid: 'projects-empty',
        actions: button({ label: btnLabel('folder', '选择项目目录'), action: 'pick-project-dir', kind: 'primary' })
      })}
    </section>`;
  }

  const buckets = new Map(columns.map((col) => [col.key, []]));
  for (const candidate of candidates) {
    const kind = kindOf(candidate);
    if (kind) buckets.get(kind).push(candidate);
  }

  const errorBlock = scanError
    ? (() => {
        const info = errorParts(scanError);
        return alertBlock({
          tone: 'error',
          title: '扫描失败',
          body: esc([info.title, info.detail].filter(Boolean).join(' · ')),
          action: `${button({ label: btnLabel('refresh', '重试扫描'), action: 'scan-project', dir, kind: 'quiet' })}
            ${button({ label: btnLabel('folder', '换一个目录'), action: 'pick-project-dir', kind: 'quiet' })}`
        });
      })()
    : '';

  const countChip = loading
    ? '<span class="chip" data-testid="projects-loading" role="status">扫描中…</span>'
    : `<span class="chip">${candidates.length} 个候选</span>`;

  const toolbar = `<div class="toolbar">
    <div class="tool-left">
      <span class="chip chip--path" title="${esc(dir)}">${esc(dir)}</span>
    </div>
    <div class="tool-right">
      ${button({ label: btnLabel('folder', '选择目录'), action: 'pick-project-dir', kind: 'quiet' })}
      ${button({
        label: btnLabel('scan', '重新扫描'),
        action: 'scan-project',
        dir,
        kind: 'quiet',
        disabled: loading,
        reason: '正在扫描，等这次结束'
      })}
      ${button({ label: btnLabel('external', '打开目录'), action: 'open-path', path: dir, kind: 'quiet' })}
    </div>
  </div>`;

  // 扫描失败时不报「0 个候选」：右侧事实改成失败本身。
  const meta = scanError ? '<span class="chip chip--bad">扫描失败</span>' : countChip;
  const headWithMeta = `<section class="page" data-page="projects" aria-labelledby="page-title-projects">
    ${pageHead('page-title-projects', '项目', meta)}`;

  // 扫描失败：只给错误与下一步，不摆三列空表、不假装「0 个候选」。
  if (scanError) {
    return `${headWithMeta}
      ${toolbar}
      ${errorBlock}
      <p class="page-note">扫描不改动目录；「装进这个项目」和「接管」会写入你选择的位置。</p>
    </section>`;
  }

  if (loading && candidates.length === 0) {
    return `${headWithMeta}
      ${toolbar}
      <p class="loading-note" role="status">正在扫描目录…</p>
    </section>`;
  }

  if (candidates.length === 0) {
    return `${headWithMeta}
      ${toolbar}
      ${problemsBlock(esc, problems)}
      ${emptyState({
        title: '这个目录里没有可用的项目内容',
        hint: '整合包要有 packhub.yaml，项目要有 .packhub/state.json；换一个目录再扫。',
        mark: 'projects',
        testid: 'projects-no-candidates',
        actions: button({ label: btnLabel('folder', '换一个目录'), action: 'pick-project-dir', kind: 'primary' })
      })}
      <p class="page-note">扫描不改动目录；「装进这个项目」和「接管」会写入你选择的位置。</p>
    </section>`;
  }

  return `${headWithMeta}
    ${toolbar}
    ${problemsBlock(esc, problems)}
    <div class="scan-grid">
      ${columns.map((column) => renderColumn(esc, ctx, column, buckets.get(column.key))).join('')}
    </div>
    <p class="page-note">扫描不改动目录；「装进这个项目」和「接管」会写入你选择的位置。</p>
  </section>`;
}
