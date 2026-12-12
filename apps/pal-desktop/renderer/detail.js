// 实例详情（CONTRACT-v3 §6.3）：右侧 sheet 的完整 HTML + 分区片段。
//
// 只返回 HTML 字符串；不碰 DOM、不发 IPC。app.js 负责数据加载、部分重画与动作路由。
// 复用 components/html.js 的 statusPill/button/alertBlock/resolveEsc，不再另拼一套。
//
// 分区可按 data-region 单独替换（outerHTML）：
//   [data-region="detail-overview"] / ["detail-health"] / ["detail-log"]
// 状态词表按 CONTRACT-v3 §3：installed→未启动、stopped→已停止、installing→安装中、
// broken→记录损坏、其它字符串→状态未知；starting/stopping 只作为前端 pending，旧记录按运行/停止归类。

import { statusPill, button, alertBlock, resolveEsc } from './components/html.js';
import { icon } from './components/icons.js';
import { monogram } from './components/monogram.js';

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

  // 启动方式：运行中只读；stopped/installed 时给下拉（modes 只列 available !== false）。
  const running = isRunning(instance.status);
  const modesState = modal && modal.extras ? modal.extras.modes : null;
  const modes = modesState && modesState.status === 'ok' ? modesState.modes || [] : [];
  const selectedMode = String((modal && modal.mode) || instance.launchMode || '');
  const selectedKind = (modes.find((m) => m && m.id === selectedMode) || {}).kind;
  // 只有前台模式（tui）能指定工作目录；app / server 的工作区由宿主或 IDE 自己管。
  const workdirMode = modes.length ? selectedKind === 'foreground' : true;
  if (running) {
    const label = modeLabel(instance, modes) || '—';
    rows.push(fact('启动方式', `${e(label)}<span class="kv-hint">运行中不能切换</span>`));
  } else {
    const selectable = modes.filter((mode) => mode && mode.available !== false);
    const current = String((modal && modal.mode) || instance.launchMode || '');
    const options = [];
    if (!selectable.length) {
      options.push(`<option value="">默认（宿主决定）</option>`);
    } else {
      options.push(`<option value="">默认（宿主决定）</option>`);
      for (const mode of selectable) {
        const short =
          mode.id === 'web'
            ? 'Web（网页）'
            : mode.id === 'app'
              ? 'App（桌面）'
              : mode.id === 'tui'
                ? '终端（TUI）'
                : mode.label || mode.id;
        options.push(
          `<option value="${e(mode.id)}"${String(mode.id) === current ? ' selected' : ''} title="${e(
            mode.label || mode.id
          )}">${e(short)}</option>`
        );
      }
    }
    const hint = modesState && modesState.status === 'unsupported' ? '主进程未提供启动方式列表，按宿主默认启动' : '';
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
    // 只对前台模式有意义；app / server 模式下明确说明，不留一个填了没用的输入框。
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
          `<span class="kv-hint">${selectedMode === 'app' ? '桌面窗口由 IDE 自己管理' : '网页服务由实例目录提供'}</span>`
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
    disabled: busy,
    reason: busy ? '操作进行中' : ''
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
