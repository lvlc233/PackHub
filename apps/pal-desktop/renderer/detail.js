// 实例详情（CONTRACT-v3 §6.3）：右侧 sheet 的完整 HTML + 分区片段。
//
// 只返回 HTML 字符串；不碰 DOM、不发 IPC。app.js 负责数据加载、部分重画与动作路由。
// 复用 components/html.js 的 statusPill/button/alertBlock/resolveEsc，不再另拼一套。
//
// 分区可按 data-region 单独替换（outerHTML）：
//   [data-region="detail-overview"] / ["detail-book"] / ["detail-health"] / ["detail-log"]
// 状态词表按 CONTRACT-v3 §3：installed→未启动、stopped→已停止、installing→安装中、
// broken→记录损坏、其它字符串→状态未知；starting/stopping 只作为前端 pending，旧记录按运行/停止归类。

import { statusPill, button, alertBlock, resolveEsc } from './components/html.js';
import { icon } from './components/icons.js';
import { monogram } from './components/monogram.js';
import { hasNoDesktopInterface, selectedInterfaceId, usableInterfaces } from './components/interfaces.js';

// 状态/文案映射统一在 renderer/state.js（desktop-core 维护，一处实现）：
// statusView 翻状态、pendingLabel 翻进行中、restartLabel/pidView/failureView 推详情文案、
// healthConclusion/healthIssues 给健康结论。这里只负责把它们拼成 HTML。
import {
  statusView,
  pendingLabel,
  restartLabel,
  pidView,
  failureView,
  currentPort,
  healthConclusion,
  healthIssues
} from './state.js';

/** 旧记录里的 starting 仍按运行中处理动作（显示仍走 state.js 的“状态未知”，不伪造状态）。 */
function isRunning(raw) {
  const key = String(raw ?? '').trim().toLowerCase();
  return key === 'running' || key === 'starting';
}


/* ---------- 小工具 ---------- */

function ctxEsc(ctx) {
  return resolveEsc(ctx || {});
}

function harnessName(ctx, id) {
  try {
    return ctx?.fmt?.harnessLabel ? ctx.fmt.harnessLabel(id) : String(id || '未知宿主');
  } catch {
    return String(id || '未知宿主');
  }
}

function stamp(ctx, value) {
  try {
    return ctx?.fmt?.time ? ctx.fmt.time(value) : value ? String(value) : '—';
  } catch {
    return value ? String(value) : '—';
  }
}

function pidFacts(instance) {
  const view = pidView(instance?.pid);
  if (!view) return '';
  return fact(view.label, `<span class="mono">${view.value}</span>`, false, view.hint || '');
}

function fact(label, valueHtml, wide = false, hint = '') {
  return `<div class="fact${wide ? ' fact--wide' : ''}"><dt>${label}</dt><dd>${valueHtml}${
    hint ? `<span class="kv-hint">${hint}</span>` : ''
  }</dd></div>`;
}

function modeLabel(instance, modes) {
  const current = String(instance?.launchMode || '');
  const list = Array.isArray(modes) ? modes : [];
  const hit = list.find((mode) => mode && String(mode.id) === current);
  if (hit) return String(hit.label || hit.id);
  return current || '';
}

/* ---------- 概览 ---------- */

export function overviewSection(ctx, instance, modal) {
  const e = ctxEsc(ctx);
  const busy = Boolean(ctx?.state?.pending?.[instance.id]);
  const rows = [];

  // 实例名与 ID 在概览里只占一行（sheet 标题已有名字；这里保留可复制的 ID）。
  rows.push(fact('实例', `${e(instance.name)}<span class="mono kv-hint">${e(instance.id)}</span>`));

  rows.push(
    fact(
      '宿主',
      e(harnessName(ctx, instance.harness)),
      false,
      instance.harnessVersion ? `宿主版本 ${e(instance.harnessVersion)}` : ''
    )
  );

  if (instance.pack && instance.pack.name) {
    const version = String(instance.pack.version || '');
    rows.push(
      fact(
        '整合包',
        `${e(instance.pack.name)}${version ? ` <span class="mono">· ${e(version)}</span>` : ''}`
      )
    );
  }

  const root = String(instance.root || instance.home || '');
  const origin = instance.attached ? '指定目录' : instance.managed === false ? '指定目录' : 'PAL 数据目录';
  rows.push(fact('记录来源', `${e(origin)}${instance.attached ? `<span class="kv-hint">移除只摘记录，目录保留</span>` : ''}`));
  rows.push(
    root
      ? fact(
          '根目录',
          `<span class="mono" title="${e(root)}">${e(root)}</span>${button({
            label: '打开',
            action: 'open-path',
            path: root,
            kind: 'quiet',
            size: 'sm'
          })}`,
          true
        )
      : fact('根目录', '—', true)
  );

  rows.push(pidFacts(instance));

  const port = currentPort(instance);
  if (port !== null) rows.push(fact('端口', `<span class="mono">${port}</span>`));
  if (instance.url) {
    rows.push(
      fact(
        'URL',
        `<button type="button" class="link mono" data-action="detail-open-url" data-id="${e(instance.id)}">${e(
          instance.url
        )}</button>`,
        true
      )
    );
  }

  // 启动方式：CLI 给的桌面端可呈现界面（`pal interfaces --on desktop`）。桌面端不判断表面与机制，
  // 只展示 CLI 说可用的列表；一条都没有时给终端里的修法。不填界面就交给 CLI 选桌面默认（`--on desktop`）。
  const running = isRunning(instance.status);
  const interfacesState = modal && modal.extras ? modal.extras.interfaces : null;
  const allInterfaces = interfacesState && interfacesState.status === 'ok' ? interfacesState.interfaces || [] : [];
  const selectable = usableInterfaces(interfacesState);
  const selectedMode =
    selectedInterfaceId(interfacesState, modal && modal.mode, instance.launchMode) ||
    String((modal && modal.mode) || instance.launchMode || '');
  const selectedItem = allInterfaces.find((item) => item && item.id === selectedMode) || null;
  // 终端界面才要工作目录输入；桌面端正常只会拿到 web / window 界面，由宿主或 IDE 自己管工作区。
  const workdirMode =
    interfacesState && interfacesState.status === 'ok'
      ? Boolean(selectedItem && selectedItem.surface === 'terminal')
      : true;
  const onlyTerminal = Boolean(
    interfacesState && interfacesState.status === 'ok' && allInterfaces.length > 0 && selectable.length === 0
  );
  if (running) {
    const label = modeLabel(instance, allInterfaces) || '—';
    rows.push(fact('启动方式', `${e(label)}<span class="kv-hint">运行中不能切换</span>`));
  } else {
    const current = selectedMode;
    const options = [];
    if (selectable.length === 0) {
      options.push(`<option value="" disabled selected>没有桌面端可用的界面</option>`);
    } else {
      for (const item of selectable) {
        // 界面名由 CLI 的 label 给；这里只给常见 id 一个更短的显示名，不推断机制
        const short =
          item.id === 'web' ? 'Web（网页）' : item.id === 'app' ? 'App（桌面）' : item.label || item.id;
        options.push(
          `<option value="${e(item.id)}"${String(item.id) === current ? ' selected' : ''} title="${e(
            item.label || item.id
          )}">${e(short)}</option>`
        );
      }
    }
    const hint = onlyTerminal
      ? `这个宿主只有终端界面（TUI）：在终端里运行 pal run ${e(instance.name)}`
      : interfacesState && interfacesState.status === 'unsupported'
        ? '主进程未提供界面列表，启动由 CLI 决定默认界面'
        : '';
    rows.push(
      fact(
        '启动方式',
        `<select class="input" data-action="detail-set-mode" data-testid="detail-mode" aria-label="启动方式"${
          busy ? ' disabled' : ''
        }>${options.join('')}</select>`,
        false,
        hint
      )
    );

    // 工作目录：一处装、多处干——启动时让宿主在指定目录里干活，不改实例装在哪。
    // 只对终端界面有意义；网页 / 窗口界面下明确说明，不留一个填了没用的输入框。
    const dirValue = String((modal && modal.startDir) || '');
    if (workdirMode) {
      rows.push(
        fact(
          '工作目录',
          `<input class="input mono" type="text" data-action="detail-start-dir" data-testid="detail-start-dir" aria-label="启动工作目录" placeholder="留空 = 实例目录" autocomplete="off" spellcheck="false" value="${e(
            dirValue
          )}"${busy ? ' disabled' : ''} />`,
          false,
          '从哪个目录启动宿主；留空就从实例目录起'
        )
      );
    } else {
      rows.push(
        fact(
          '工作目录',
          `<span class="kv-hint">${
            onlyTerminal
              ? '终端界面的工作目录请在终端里用 --dir 指定'
              : selectedItem && selectedItem.surface === 'window'
                ? '桌面窗口由应用自己管理'
                : '网页服务由实例目录提供'
          }</span>`
        )
      );
    }
  }

  const policy = restartLabel(instance.restart, instance.maxRestarts);
  if (policy) rows.push(fact('重启策略', e(policy)));
  if (instance.startedAt) rows.push(fact('启动时间', e(stamp(ctx, instance.startedAt))));

  return `<section class="sheet-section" data-region="detail-overview" data-testid="detail-overview">
    <h3 class="sheet-section-title">概览</h3>
    <dl class="facts">${rows.join('')}</dl>
  </section>`;
}

/* ---------- 最近失败 ---------- */

export function failureSection(ctx, instance) {
  const e = ctxEsc(ctx);
  const failure = failureView(instance);
  if (!failure) return '';

  const running = isRunning(instance.status);
  const action = button({
    label: running ? '查看日志' : '重新启动',
    action: running ? 'detail-focus-log' : 'start',
    ...(running ? {} : { id: instance.id }),
    kind: 'quiet',
    size: 'sm'
  });
  const actionHtml = action;

  const bits = [];
  if (failure.message) bits.push(e(failure.message));
  if (failure.exitCode !== null) bits.push(`退出码 ${e(failure.exitCode)}`);

  return `<section class="sheet-section" data-testid="detail-failure">
    <h3 class="sheet-section-title">最近失败</h3>
    ${alertBlock({ tone: 'error', title: '上次启动失败', body: bits.join(' · '), action: actionHtml })}
    ${failure.at ? `<p class="empty-hint">记录时间：${e(stamp(ctx, failure.at))}</p>` : ''}
  </section>`;
}

/* ---------- 任务书 ---------- */

// 步骤状态只认 CLI 的三档；颜色只给状态（已完成=ok、当前=强调、未开始=idle）。
const BOOK_STATUS = Object.freeze({
  done: { label: '已完成', tone: 'ok' },
  current: { label: '当前', tone: 'accent' },
  todo: { label: '未开始', tone: 'idle' }
});

const BOOK_BY_LABEL = Object.freeze({
  evidence: '证据核实',
  confirm: '人工确认'
});

function bookEvidenceHtml(e, evidence) {
  const items = Array.isArray(evidence)
    ? evidence.filter((item) => item && typeof item.path === 'string' && item.path)
    : [];
  if (!items.length) return '<span class="empty-hint">这一步没有可核实的产物，完成需人工确认。</span>';
  const rows = items.map((item) => {
    const extras = [];
    if (Number.isFinite(Number(item.minBytes))) extras.push(`至少 ${Number(item.minBytes)} 字节`);
    if (Array.isArray(item.contains) && item.contains.length) {
      extras.push(`含「${item.contains.join('」「')}」`);
    }
    return `<li><span class="mono">${e(item.path)}</span>${
      extras.length ? `<span class="book-evidence-note">（${e(extras.join('；'))}）</span>` : ''
    }</li>`;
  });
  return `<ul class="book-evidence">${rows.join('')}</ul>`;
}

export function selectedBookTask(view, id) {
  return view?.stages?.find((s) => s.id === id) || view?.stages?.find((s) => s.id === view.current) || null;
}

export function canCompleteTask(view, task) {
  return Boolean(task && task.status !== 'done' && !task.blockedBy?.length &&
    (view.available ? view.available.includes(task.id) : task.id === view.current));
}

function bookCurrentHtml(e, stage, view, busy) {
  const rows = [];
  const line = (label, body) => rows.push(`<div class="book-line"><dt>${label}</dt><dd>${body}</dd></div>`);
  function links(label, ids) {
    if (!ids?.length) return;
    line(label, ids.map((id) => {
      const other = view.stages.find((s) => s.id === id);
      if (!other) return '';
      return `<button type="button" class="book-link" data-action="detail-book-pick" data-stage-id="${e(id)}" ${busy ? 'disabled' : ''}>${other.status === 'done' ? '✓ ' : ''}${e(other.title)} ↗</button>`;
    }).join(' '));
  }
  if (stage.purpose) line('目标', e(stage.purpose));
  links('还缺', stage.blockedBy);
  if (stage.next) line('做法', e(stage.next));
  if (stage.resources?.length) line('资源', e(stage.resources.join('、')));
  if (stage.criterion) line('验收', e(stage.criterion));
  line('完成', bookEvidenceHtml(e, stage.evidence));
  links('前置', stage.requires?.filter((id) => view.done.includes(id)));
  links('后续', stage.leadsTo);
  const label = !view.available && stage.id === view.current ? '当前步'
    : stage.status === 'done' ? '已完成' : stage.blockedBy?.length ? '待解锁' : stage.id === view.current ? '推荐' : '所选任务';
  return `<div class="book-current" data-testid="detail-book-current">
    <div class="book-current-head">
      <span class="book-current-label">${stage.key ? '★ 关键目标 · ' : ''}${label}</span>
      <span class="book-current-title">${e(stage.title || stage.id)}</span>
    </div>
    <dl class="book-lines">${rows.join('')}</dl>
  </div>`;
}

export function bookSection(ctx, book, modal) {
  const e = ctxEsc(ctx);
  const extras = (modal && modal.extras) || {};
  const busy = Boolean(extras.bookBusy);
  const confirmStage = String(extras.bookConfirm || '');
  const view = book && book.status === 'ok' && book.exists ? book.view : null;
  const stages = view && Array.isArray(view.stages) ? view.stages : [];
  const current = selectedBookTask(view, extras.bookSelected);
  const canComplete = canCompleteTask(view, current);
  const confirmOpen = canComplete && confirmStage === current.id;
  const canConfirmApi = Boolean(ctx && ctx.pal && typeof ctx.pal.bookConfirm === 'function');
  const headActions = [
    button({
      label: '刷新',
      action: 'detail-refresh-book',
      kind: 'quiet',
      size: 'sm',
      testid: 'detail-book-refresh',
      disabled: busy,
      reason: '正在确认当前步'
    })
  ];
  if (canComplete && view.available) {
    headActions.push(button({
      label: '复制给 AI', action: 'detail-book-copy', kind: 'quiet', size: 'sm', disabled: busy
    }));
  }
  if (canComplete && canConfirmApi && !confirmOpen) {
    headActions.push(
      button({
        label: view.available ? '人工确认此任务' : '人工确认当前步',
        action: 'detail-book-confirm',
        kind: 'quiet',
        size: 'sm',
        testid: 'detail-book-confirm',
        disabled: busy,
        reason: busy ? '正在确认当前步' : ''
      })
    );
  }
  return `<section class="sheet-section" data-region="detail-book" data-testid="detail-book">
    <div class="sheet-section-head">
      <h3 class="sheet-section-title">任务书</h3>
      <span class="log-actions form-actions">${headActions.join('')}</span>
    </div>
    ${bookSectionInner(e, book, {
      view,
      stages,
      current,
      confirmOpen,
      busy,
      canConfirmApi,
      action: extras.bookAction || null
    })}
  </section>`;
}

function bookSectionInner(e, book, ui) {
  switch (book?.status) {
    case 'loading':
      return '<p class="empty-hint" role="status">正在读取任务书…</p>';
    case 'unsupported':
      return `<p class="notice notice--hint">${e(book.reason || '主进程未提供 pal.book(name)。')}</p>`;
    case 'error':
      return alertBlock({
        tone: 'error',
        title: '读取任务书失败',
        body: `${e(book.reason || '未知原因')}${book.hint ? ` · ${e(book.hint)}` : ''}`
      });
    case 'ok':
      break;
    default:
      return '<p class="empty-hint">没有任务书数据。</p>';
  }
  if (!book.exists) {
    return `<p class="empty-hint" data-testid="detail-book-empty">这个实例没有任务书</p>
      <p class="empty-hint">装一个带任务书的包后，再刷新或重新打开详情。</p>`;
  }
  const view = ui.view && typeof ui.view === 'object' ? ui.view : {};
  const stages = Array.isArray(ui.stages) ? ui.stages : [];
  const title = String(view.title || view.book || '任务书');
  const bookId = String(view.book || '');
  const done = Array.isArray(view.done) ? view.done : [];
  const total = Number.isFinite(Number(view.total)) ? Math.max(0, Number(view.total)) : stages.length;
  const complete = view.complete === true;
  const shownDone = Math.min(done.length, total || done.length);
  const about = view.about ? `<p class="book-about">${e(view.about)}</p>` : '';
  const head = `<div class="book-head">
      <h4 class="book-title">${e(title)}</h4>
      ${bookId && bookId !== title ? `<span class="chip chip--mono">${e(bookId)}</span>` : ''}
    </div>`;
  const progress = `<div class="book-progress" data-testid="detail-book-progress">
      <div class="book-progress-head">
        <span class="book-progress-label">进度</span>
        <span class="mono">${e(shownDone)} / ${e(total)}</span>
        ${complete ? statusPill('全部完成', 'ok') : ''}
      </div>
      <progress class="book-progress-bar" max="${Math.max(1, total)}" value="${shownDone}" aria-label="任务书进度"></progress>
    </div>`;
  const current = ui.current
    ? bookCurrentHtml(e, ui.current, view, ui.busy)
    : complete
      ? '<p class="empty-hint" data-testid="detail-book-complete">全部步骤已完成。</p>'
      : '';
  const confirm = ui.confirmOpen && ui.current
    ? `<div class="book-confirm" data-testid="detail-book-confirm-panel">
        <p class="empty-hint">确认把${view.available ? '任务' : '当前步'}「${e(ui.current.title || ui.current.id)}」记为完成？人工确认不检查产物证据，完成来源记为「人工确认」。</p>
        <div class="form-actions">
          ${button({
            label: '取消',
            action: 'detail-book-confirm-cancel',
            kind: 'quiet',
            size: 'sm',
            testid: 'detail-book-confirm-cancel',
            disabled: ui.busy,
            reason: '正在确认当前步'
          })}
          ${button({
            label: ui.busy ? '确认中…' : '确认完成',
            action: 'confirm-book',
            kind: 'default',
            size: 'sm',
            testid: 'detail-book-confirm-submit',
            disabled: ui.busy,
            reason: ui.busy ? '正在确认当前步' : ''
          })}
        </div>
      </div>`
    : '';
  const action = ui.action;
  const actionError =
    action && action.status === 'error'
      ? alertBlock({
          tone: 'error',
          title: '确认失败',
          body: `${e(action.message || '未知原因')}${action.hint ? ` · ${e(action.hint)}` : ''}`
        }) +
        (action.output
          ? `<details class="raw"><summary>完整输出</summary><pre class="output-box mono">${e(
              truncateText(String(action.output), 12000)
            )}</pre></details>`
          : '')
      : '';
  const groups = new Map();
  for (const task of stages) {
    const name = !task.track || task.track === 'main' ? '主线' : task.track === 'side' ? '支线' : task.track;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(task);
  }
  const stageItems = [...groups].map(([name, tasks]) => {
    const finished = tasks.filter((s) => s.status === 'done').length;
    return `<div class="book-chapter"><strong>${e(name)} · ${finished} / ${tasks.length}</strong>
      <div class="book-choices">${tasks.map((stage) => {
        const status = stage.status;
        const selected = stage.id === ui.current?.id;
        const meta = BOOK_STATUS[status] || BOOK_STATUS.todo;
        const label = !view.available || status === 'done' ? meta.label
          : stage.blockedBy?.length ? `缺 ${stage.blockedBy.length} 项` : status === 'current' ? '推荐' : '可做';
        const by = status === 'done' && BOOK_BY_LABEL[stage.by]
          ? `<span class="book-stage-by">${e(BOOK_BY_LABEL[stage.by])}</span>` : '';
        return `<button type="button" class="book-stage" data-action="detail-book-pick" data-status="${e(status)}"
          aria-pressed="${selected}" data-stage-id="${e(stage.id)}" data-testid="detail-book-stage" ${ui.busy ? 'disabled' : ''}>
          ${statusPill(label, meta.tone)}<span class="book-stage-title">${stage.key ? '★ ' : ''}${e(stage.title || stage.id)}</span>${by}</button>`;
      }).join('')}</div></div>`;
  }).join('');
  const stagesHtml = stages.length
    ? `<div class="book-stages" data-testid="detail-book-stages">${stageItems}</div>`
    : '<p class="empty-hint">任务书里没有任务。</p>';
  const goals = view.goals?.length ? `<div class="book-goals">关键目标 ${view.goals.filter((id) => done.includes(id)).length} / ${view.goals.length} · 现在可做 ${view.available?.length ?? 0} 项</div>` : '';
  return `${head}${about}${progress}${goals}${current}${confirm}${actionError}${stagesHtml}`;
}

/* ---------- 健康检查 ---------- */

export function healthSection(ctx, health) {
  const e = ctxEsc(ctx);
  return `<section class="sheet-section" data-region="detail-health" data-testid="detail-health">
    <div class="sheet-section-head">
      <h3 class="sheet-section-title">健康检查</h3>
      ${button({
        label: '重新检查',
        action: 'detail-refresh-health',
        kind: 'quiet',
        size: 'sm',
        testid: 'detail-health-refresh'
      })}
    </div>
    ${healthSectionInner(e, health)}
  </section>`;
}

function healthSectionInner(e, health) {
  switch (health?.status) {
    case 'loading':
      return '<p class="empty-hint" role="status">正在检查…</p>';
    case 'unsupported':
      return `<p class="notice notice--hint">${e(health.reason || '主进程未提供 pal.health(name)。')}</p>`;
    case 'error':
      return alertBlock({
        tone: 'error',
        title: '检查不了',
        body: `${e(health.reason || '未知原因')}${health.hint ? ` · ${e(health.hint)}` : ''}`
      });
    case 'ok': {
      const data = health.data && typeof health.data === 'object' ? health.data : {};
      // 结论与问题项都在 state.js 推导（health.ok===false 且没有 checks 时给「检查不了」+ reason）。
      const conclusion = healthConclusion(data);
      const issues = healthIssues(data);
      const checks = Array.isArray(data.checks) ? data.checks : [];
      const list = issues.length
        ? `<ul class="check-list">${issues
            .map(
              (issue) =>
                `<li class="check-item" data-status="${e(issue.status)}">${statusPill(
                  issue.status === 'fail' ? '失败' : '留意',
                  issue.tone
                )}<span class="mono">${e(issue.label)}</span><span>${e(issue.detail || '')}</span></li>`
            )
            .join('')}</ul>`
        : '';
      const reason =
        conclusion.reason && conclusion.tone === 'bad'
          ? `<p class="empty-hint">${e(conclusion.reason)}</p>`
          : '';
      const raw = `<details class="raw"><summary>原始 JSON</summary><pre class="output-box mono">${e(
        truncateText(JSON.stringify(data, null, 2), 12000)
      )}</pre></details>`;
      return `<div class="health-conclusion" data-testid="detail-health-conclusion">${statusPill(
        conclusion.text,
        conclusion.tone
      )}<span class="empty-hint">共 ${checks.length} 项检查</span></div>${reason}${list}${raw}`;
    }
    default:
      return '<p class="empty-hint">没有健康数据。</p>';
  }
}

/* ---------- 启动日志 ---------- */

export function logSection(ctx, log) {
  const e = ctxEsc(ctx);
  const path = log && log.path ? String(log.path) : '';
  const openButton = path
    ? button({ label: '打开日志文件', action: 'detail-open-log', kind: 'quiet', size: 'sm', path })
    : button({ label: '打开日志文件', action: 'detail-open-log', kind: 'quiet', size: 'sm', disabled: true, reason: '还没有日志文件路径' });
  return `<section class="sheet-section" data-region="detail-log" data-testid="detail-log">
    <div class="sheet-section-head">
      <h3 class="sheet-section-title">启动日志</h3>
      <span class="log-actions form-actions">
        ${button({ label: '刷新', action: 'detail-refresh-log', kind: 'quiet', size: 'sm', testid: 'detail-log-refresh' })}
        ${openButton}
      </span>
    </div>
    ${path ? `<span class="detail-path" title="${e(path)}">${e(path)}</span>` : ''}
    ${logSectionInner(e, log)}
  </section>`;
}

function logSectionInner(e, log) {
  switch (log?.status) {
    case 'loading':
      return '<p class="empty-hint" role="status">正在读取日志…</p>';
    case 'unsupported':
      return `<p class="notice notice--hint">${e(log.reason || '主进程未提供 pal.logTail(name, lines)。')}</p>`;
    case 'error':
      return alertBlock({
        tone: 'error',
        title: '读取日志失败',
        body: `${e(log.reason || '未知原因')}${log.hint ? ` · ${e(log.hint)}` : ''}`
      });
    case 'ok': {
      const lines = Array.isArray(log.lines) ? log.lines : [];
      if (lines.length === 0) return '<p class="empty-hint">日志文件为空或还没有写入。</p>';
      return `<pre class="log-tail mono" data-testid="detail-log-tail">${e(lines.join('\n'))}</pre>${
        log.truncated ? '<p class="empty-hint">只显示最后 200 行；可打开日志文件查看全部。</p>' : ''
      }`;
    }
    default:
      return '<p class="empty-hint">没有日志数据。</p>';
  }
}

/* ---------- 最近一次操作 / 确认 ---------- */

export function actionSection(ctx, modal) {
  const e = ctxEsc(ctx);
  const action = modal && modal.extras ? modal.extras.action : null;
  if (!action) return '';
  const label = action.kind === 'update' ? '更新' : action.kind === 'remove' ? '移除' : action.kind === 'stop' ? '停止' : '启动';
  let body;
  if (action.status === 'running') {
    body = `<p class="empty-hint" role="status">正在${e(label)}…</p>`;
  } else if (action.status === 'error') {
    body = alertBlock({
      tone: 'error',
      title: `${label}失败`,
      body: `${e(action.message || '未知原因')}${action.hint ? ` · ${e(action.hint)}` : ''}`
    });
  } else {
    body = alertBlock({ tone: 'info', title: `${label}完成`, body: e(action.message || '') });
  }
  const output = action.output
    ? `<pre class="output-box mono" data-testid="detail-action-output">${e(truncateText(String(action.output), 12000))}</pre>`
    : '';
  return `<section class="sheet-section" data-testid="detail-action-result">
    <h3 class="sheet-section-title">最近一次操作</h3>
    ${body}${output}
  </section>`;
}

export function confirmSection(ctx, instance, modal) {
  const e = ctxEsc(ctx);
  const kind = modal && modal.extras ? modal.extras.confirm : '';
  if (kind !== 'update' && kind !== 'remove') return '';
  const running = String(instance.status) === 'running';
  let text;
  let confirmAction;
  let confirmLabel;
  if (kind === 'update') {
    text = running
      ? '实例正在运行。更新会先停止实例，换好文件后按原来的启动方式和工作目录自动重启；当前会话需要重新打开才能看到新资源。'
      : '从整合包来源更新到可用版本，不会改动实例记录，也不会启动实例。';
    confirmAction = 'confirm-update';
    confirmLabel = '更新';
  } else {
    const managed = !instance.attached;
    text = managed
      ? '会删除 PAL 数据目录的整根（实例记录与数据都不可恢复）。'
      : '只摘除实例记录，指定目录里的内容保留。';
    if (running) text += ' 实例正在运行，移除前会先停止。';
    confirmAction = 'confirm-remove';
    confirmLabel = '移除';
  }
  return `<section class="sheet-section" data-testid="detail-confirm">
    <h3 class="sheet-section-title">${kind === 'update' ? '更新实例' : '移除实例'}</h3>
    <p class="empty-hint">${e(text)}</p>
    <div class="form-actions">
      ${button({ label: '取消', action: 'cancel-confirm', kind: 'quiet', size: 'sm' })}
      ${button({ label: confirmLabel, action: confirmAction, kind: 'danger', size: 'sm' })}
    </div>
  </section>`;
}

/* ---------- 整张 sheet ---------- */

export function sheetSignature(instance) {
  return [
    instance.status,
    instance.port,
    instance.url,
    instance.pid?.spawnPid,
    instance.pid?.listenPid,
    instance.pack?.name,
    instance.pack?.version,
    instance.launchMode,
    instance.lastError?.message,
    instance.lastError?.at,
    instance.lastExit?.code,
    instance.startedAt,
    instance.harnessVersion,
    instance.restart,
    instance.maxRestarts
  ].join('|');
}

/** 详情 sheet 的完整 HTML。ctx 只用来取 fmt（文案/时间/宿主名）。 */
export function renderSheet(ctx, instance, modal) {
  const e = ctxEsc(ctx);
  if (!instance) {
    return `<div class="modal-layer" data-modal="backdrop">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modalTitle" data-testid="detail-modal">
        <header class="modal-head">
          <h2 id="modalTitle">实例详情</h2>
          <button type="button" class="icon-btn btn btn--quiet modal-close" data-modal="cancel"
            data-action="close-modal" data-testid="modal-close" aria-label="关闭详情" title="关闭">×</button>
        </header>
        <div class="modal-body"><p class="empty-hint">实例已不在列表中。</p></div>
        <footer class="modal-footer"><button type="button" class="btn" data-action="close-modal">关闭</button></footer>
      </div>
    </div>`;
  }

  const info = statusView(instance.status);
  const pending = (ctx && ctx.state && ctx.state.pending && ctx.state.pending[instance.id]) || (modal && modal.pending) || '';
  const running = isRunning(instance.status);
  const busy = Boolean(pending);
  const url = String(instance.url || '');
  const root = String(instance.root || instance.home || '');
  const pillTitle = info.known ? '' : `记录状态未知：${info.raw}`;
  const pendingStateText = pending ? pendingLabel(pending) || '操作进行中…' : '';
  // 界面表读到了但桌面端没有能用的界面（宿主只有终端等）：启动按钮禁用并说明修法，不让人点了才失败。
  const detailInterfaces = modal && modal.extras && modal.extras.interfaces;
  const noDesktopStart = hasNoDesktopInterface(detailInterfaces);

  const openUrl = button({
    label: '打开页面',
    action: 'open-instance',
    id: instance.id,
    kind: 'quiet',
    testid: 'detail-open-url',
    disabled: !(running && url),
    reason: running ? '实例没有可打开的服务地址' : '实例未运行'
  });

  const launch = button({
    label: pendingStateText || (running ? '停止' : '启动'),
    action: running ? 'stop' : 'start',
    id: instance.id,
    kind: running ? 'danger' : 'primary',
    testid: running ? 'detail-stop' : 'detail-start',
    disabled: busy || (!running && noDesktopStart),
    reason: busy ? '操作进行中' : !running && noDesktopStart ? `只有终端界面（TUI）：在终端里运行 pal run ${instance.name}` : ''
  }).replace(/^<button /, '<button data-autofocus ');

  const menuItem = ({ action, testid, iconName, label, disabled, reason }) =>
    `<button type="button" class="menu-item" role="menuitem"
      data-action="${e(action)}" data-id="${e(instance.id)}" data-testid="${e(testid)}"
      ${disabled ? `disabled title="${e(reason || '当前不可用')}"` : ''}>
      <span class="menu-ico">${icon(iconName, 16)}</span><span class="menu-label">${e(label)}</span>
    </button>`;

  const menu = `<div class="menu sheet-menu" role="menu" data-testid="detail-menu" aria-label="更多操作" hidden>
    ${menuItem({
      action: 'restart',
      testid: 'detail-restart',
      iconName: 'restart',
      label: '重启',
      disabled: !running || busy,
      reason: busy ? '操作进行中' : '先启动实例才能重启'
    })}
    ${menuItem({
      action: 'detail-update',
      testid: 'detail-update',
      iconName: 'refresh',
      label: '更新',
      disabled: busy || !(ctx && ctx.pal && typeof ctx.pal.update === 'function'),
      reason: busy ? '操作进行中' : '主进程未提供更新命令'
    })}
    ${menuItem({
      action: 'detail-remove',
      testid: 'detail-remove',
      iconName: 'close',
      label: '移除',
      disabled: busy || !(ctx && ctx.pal && typeof ctx.pal.remove === 'function'),
      reason: busy ? '操作进行中' : '主进程未提供移除命令'
    })}
    ${menuItem({
      action: 'detail-open-path',
      testid: 'detail-open-path',
      iconName: 'folder',
      label: '打开目录',
      disabled: !root,
      reason: '记录里没有根目录'
    })}
  </div>`;

  const body = [
    overviewSection(ctx, instance, modal),
    failureSection(ctx, instance),
    bookSection(ctx, modal?.extras?.book, modal),
    healthSection(ctx, modal?.extras?.health),
    logSection(ctx, modal?.extras?.log),
    actionSection(ctx, modal),
    confirmSection(ctx, instance, modal)
  ]
    .filter(Boolean)
    .join('');

  return `<div class="sheet-layer" data-modal="backdrop">
    <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title"
      data-testid="detail-modal" data-instance-id="${e(instance.id)}"${busy ? ' aria-busy="true"' : ''}>
      <header class="sheet-head">
        ${monogram(instance.harness, { size: 'md' })}
        <h2 class="sheet-title" id="sheet-title" title="${e(instance.name)}">${e(instance.name)}</h2>
        ${statusPill(pendingStateText || info.label, pending ? 'warn' : info.tone, pillTitle)}
        <button type="button" class="icon-btn sheet-close" data-action="close-modal" data-modal="cancel"
          data-testid="modal-close" aria-label="关闭详情" title="关闭">${icon('close', 16)}</button>
      </header>
      <div class="sheet-body">${body}</div>
      <footer class="sheet-foot">
        ${openUrl}
        ${launch}
        <div class="sheet-more">
          <button type="button" class="btn btn--quiet" data-action="toggle-sheet-menu" aria-haspopup="menu"
            aria-expanded="false" data-testid="detail-more" ${busy ? 'disabled title="操作进行中"' : ''}>更多</button>
          ${menu}
        </div>
      </footer>
    </div>
  </div>`;
}

function truncateText(text, max) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max)}\n…（已截断）` : value;
}
