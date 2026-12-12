// 设置页（CONTRACT §6.8）：外观、数据与日志、关于、诊断（折叠）。
// 契约 §5.1：export function render(ctx) → HTML 字符串；交互一律 data-action / data-field，由 app.js 委托。
//
// 读 ctx.state：ui（{ theme }）、dataHome（{ path, source, chain }）、core（{ running, endpoint, reason, coreFile }）、
//   appInfo、instances、loading、errors.settings
// 依赖 ctx.actions：openPath / reveal-logs（失败由 app.js toast，页面只发动作）、set-theme。
//
// 硬不变量：正文必须出现当前数据目录路径或 PACKHUB_HOME（gate 依赖）。
// 「默认启动模式」已删除（后端没有全局模式，启动方式在详情页按实例选）；
// 主题是 role=radiogroup + button[role=radio] 的单选组，方向键由 app.js 接，重画后还焦。
// 文案只写人话：不出现机制词（指针文件、状态文件名、PATH 之类）。

import {
  alertBlock,
  btnLabel,
  button,
  errorParts,
  kvRows,
  pageHead,
  resolveEsc,
  statusPill,
  txt
} from '../components/html.js';

const THEMES = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' }
];

// 数据目录来源只保留人话；指针文件等机制不往界面上搬。
const SOURCE_LABEL = {
  env: '环境变量 PACKHUB_HOME',
  pointer: '上次选定的目录',
  portable: '程序所在目录的 data 文件夹',
  default: '系统默认位置'
};

const sourceLabel = (source) => (source ? SOURCE_LABEL[source] || '应用记录的位置' : '还没有读到来源');

/** 实例记录里的重启策略：只认后端写入的 never / on-failure（旧记录里的布尔/数字也只翻译，不猜）。 */
function restartStats(instances) {
  const stats = { onFailure: 0, never: 0, unset: 0 };
  for (const inst of instances) {
    const restart = inst && inst.restart;
    if (restart === 'on-failure' || restart === true) stats.onFailure += 1;
    else if (restart === 'never' || restart === false) stats.never += 1;
    else stats.unset += 1;
  }
  return stats;
}

function section(id, title, body) {
  return `<section class="section" aria-labelledby="${id}">
    <h2 class="section-title" id="${id}">${title}</h2>
    ${body}
  </section>`;
}

/** 单选组：checked 项 tabindex=0，其余 -1（roving tabindex）；方向键由 app.js 处理。 */
function themeSection(theme) {
  return `<div class="segmented" role="radiogroup" aria-label="外观">
    ${THEMES.map(
      (item) => `<button type="button" class="segmented-item" role="radio"
        aria-checked="${theme === item.value}" tabindex="${theme === item.value ? 0 : -1}"
        data-action="set-theme" data-value="${item.value}">${item.label}</button>`
    ).join('')}
  </div>`;
}

function dataSection(esc, dataHome, loading) {
  if (!dataHome) {
    return loading
      ? '<p class="loading-note" role="status" data-testid="settings-loading">正在读取数据目录…</p>'
      : '<p class="kv-empty">数据目录还没读出来；点下面的「刷新」再读一次。</p>';
  }
  const rows = kvRows([
    {
      label: '当前数据目录',
      value: dataHome.path ? `<code class="mono">${esc(dataHome.path)}</code>` : txt('', '未知'),
      mono: true
    },
    { label: '来源', value: esc(sourceLabel(dataHome.source)) }
  ]);
  const actions = `<div class="section-actions">
    ${button({
      label: btnLabel('folder', '打开数据目录'),
      action: 'open-path',
      path: dataHome.path ? String(dataHome.path) : '',
      kind: 'quiet',
      disabled: !dataHome.path,
      reason: '还不知道数据目录'
    })}
    ${button({ label: btnLabel('logs', '打开日志目录'), action: 'reveal-logs', kind: 'quiet' })}
  </div>`;
  return `${rows}${actions}`;
}

/**
 * 自更新区块（本地源码重建）：状态由主进程扫描给出，不做前端猜版本。
 * 文案只说人话：不搬 resources / hash / 白名单这些机制词。
 */
function updateSection(esc, updateState, loading) {
  const u = updateState && typeof updateState === 'object' ? updateState : null;
  const last = u && u.lastResult && typeof u.lastResult === 'object' ? u.lastResult : null;
  const rows = [];

  if (last) {
    rows.push({
      label: '上次更新',
      value: last.ok
        ? statusPill(`完成 · ${Number(last.files) || 0} 个文件`, 'ok')
        : statusPill('未完成', 'bad', last.error ? String(last.error) : ''),
      hint: last.ok ? '已更新到本机最新代码' : esc(String(last.error || '请重试')),
    });
  }

  let status;
  if (!u) {
    status = loading
      ? statusPill('检查中…', 'idle')
      : statusPill('未检查', 'idle');
  } else if (!u.sourceRoot) {
    status = statusPill('未找到本机源码', 'idle', 'PAL 从打包目录运行，旁边没有源码时无法自动更新');
  } else if (u.error) {
    status = statusPill('检查失败', 'bad', String(u.error));
  } else if (u.available) {
    const count = (u.changed?.length || 0) + (u.missing?.length || 0);
    status = statusPill(`有更新 · ${count} 处`, 'accent');
  } else {
    status = statusPill('已是最新', 'ok');
  }
  rows.push({ label: '更新状态', value: status });

  if (u && u.sourceVersion) {
    rows.push({ label: '本机版本', value: `<code class="mono">${esc(String(u.sourceVersion))}</code>`, mono: true });
  }

  const ready = Boolean(u && u.available && u.updaterReady);
  const actions = `<div class="section-actions">
    ${button({ label: btnLabel('refresh', '检查更新'), action: 'check-update', kind: 'quiet', disabled: loading })}
    ${button({
      label: btnLabel('restart', '退出并更新'),
      action: 'request-app-update',
      kind: 'primary',
      disabled: !ready,
      reason: u && u.available && !u.updaterReady ? '更新器缺失，请重新安装 PAL' : ready ? '' : '当前没有可用的更新',
      testid: 'app-update-apply',
    })}
  </div>`;
  const note = u && u.available
    ? '<p class="muted">更新会用本机仓库里的 PAL 代码替换当前版本，然后自动重新打开。你的数据、整合包和设置不受影响。</p>'
    : '';

  return section('settings-update', '更新', `${kvRows(rows)}${note}${actions}`);
}

function aboutSection(esc, appInfo) {
  return kvRows([
    {
      label: '应用版本',
      value: appInfo && appInfo.appVersion ? esc(String(appInfo.appVersion)) : txt('', '未读取'),
      mono: true
    },
    {
      label: 'PAL 版本',
      value: appInfo && appInfo.palVersion ? esc(String(appInfo.palVersion)) : '<span class="muted">未检测到</span>',
      mono: true
    },
    {
      label: 'Electron',
      value: appInfo && appInfo.electron ? esc(String(appInfo.electron)) : txt('', '未读取'),
      mono: true
    }
  ]);
}

/** 数据目录解析链：四条候选，命中项标「正在使用」，其余只写「未采用 / 不可用」，不搬机制词。 */
function chainBlock(esc, dataHome) {
  const chain = Array.isArray(dataHome && dataHome.chain) ? dataHome.chain : [];
  if (!chain.length) return '';
  const rows = chain.map((item) => ({
    label: sourceLabel(item.source) === '还没有读到来源' ? String(item.label || '候选目录') : sourceLabel(item.source),
    value: item.path ? `<code class="mono">${esc(item.path)}</code>` : txt('', '—'),
    mono: true,
    hint: item.used ? '正在使用' : item.path ? '未采用' : '不可用'
  }));
  return `<div class="chain">${kvRows(rows)}</div>`;
}

function diagnosticsSection(esc, dataHome, core, instances, loading) {
  const corePill = core
    ? statusPill(core.running ? '运行中' : '未运行', core.running ? 'ok' : 'idle')
    : loading
      ? '<span class="muted">读取中…</span>'
      : '<span class="muted">未读取</span>';
  const coreRows = [{ label: 'core', value: corePill }];
  if (core && core.running === false) {
    coreRows.push({
      label: '原因',
      value: esc(core.reason ? String(core.reason) : '没有在运行；不影响实例的启动与停止。')
    });
  }
  if (core && core.endpoint) {
    coreRows.push({ label: '端点', value: `<code class="mono">${esc(String(core.endpoint))}</code>`, mono: true });
  }
  if (core && core.coreFile) {
    coreRows.push({ label: '状态文件', value: `<code class="mono">${esc(String(core.coreFile))}</code>`, mono: true });
  }

  const stats = restartStats(instances);
  const restartRows =
    instances.length > 0
      ? [
          { label: '失败时自动重启', value: `${stats.onFailure} 个实例` },
          { label: '不自动重启', value: `${stats.never} 个实例` },
          { label: '记录里没写', value: `${stats.unset} 个实例` }
        ]
      : [];

  return `<div class="diagnostics">
    ${kvRows(coreRows)}
    ${
      restartRows.length
        ? `<h3 class="section-subtitle">重启策略</h3>${kvRows(restartRows)}`
        : '<p class="kv-empty">还没有实例记录，重启策略无数据。</p>'
    }
    <h3 class="section-subtitle">数据目录解析</h3>
    ${chainBlock(esc, dataHome) || '<p class="kv-empty">没有读到解析链。</p>'}
  </div>`;
}

export function render(ctx = {}) {
  const esc = resolveEsc(ctx);
  const state = (ctx && ctx.state) || {};
  const ui = state.ui && typeof state.ui === 'object' ? state.ui : {};
  const theme = ['system', 'light', 'dark'].includes(ui.theme) ? ui.theme : 'system';
  const dataHome = state.dataHome && typeof state.dataHome === 'object' ? state.dataHome : null;
  const core = state.core && typeof state.core === 'object' ? state.core : null;
  const appInfo = state.appInfo && typeof state.appInfo === 'object' ? state.appInfo : null;
  const instances = Array.isArray(state.instances) ? state.instances : [];
  const loading = Boolean(state.loading);
  const pageErrors = state.errors && typeof state.errors === 'object' ? state.errors : {};
  const error = pageErrors.settings || null;

  const errorBlock = error
    ? (() => {
        const info = errorParts(error);
        return alertBlock({
          tone: 'error',
          title: info.title || '设置数据读取失败',
          body: esc([info.detail].filter(Boolean).join(' · ')),
          action: button({ label: btnLabel('refresh', '刷新'), action: 'refresh', kind: 'quiet' })
        });
      })()
    : '';

  return `<section class="page" data-page="settings" aria-labelledby="page-title-settings">
    ${pageHead('page-title-settings', '设置')}
    ${errorBlock}
    <div class="settings-stack">
      ${section('settings-appearance', '外观', themeSection(theme))}
      ${section('settings-data', '数据与日志', dataSection(esc, dataHome, loading))}
      ${updateSection(esc, state.appUpdate, loading)}
      ${section('settings-about', '关于', aboutSection(esc, appInfo))}
      <details class="section">
        <summary class="section-title">诊断</summary>
        ${diagnosticsSection(esc, dataHome, core, instances, loading)}
      </details>
    </div>
  </section>`;
}
