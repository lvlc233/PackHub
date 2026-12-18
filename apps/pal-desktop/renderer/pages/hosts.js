// 宿主页（CONTRACT §6.7）：各宿主的状态 / 版本 / 命令 / 真实原因 / 装到这里。
// 契约 §5.1：export function render(ctx) → HTML 字符串。
//
// 读 ctx.state：hosts（[{ id, label, available, version, command, reason?, probeError? }]）、loading、errors.hosts
// 依赖 ctx.actions：refresh()（重新探测）、install-to-host（data-host，由 app.js 带到安装页）。
//
// 结构：page-head（h1 + 探测计数）→ toolbar（重新探测）→ .host-grid 3 列 .host-card[data-host] → 页脚一句。
// 硬不变量（gate 依赖）：6 张 .host-card[data-host]、每卡一枚文本为 可用/不可用/未探测 的 .status-pill、
// 探测成功时的「探测到 N / 6」chip、探测中才存在的 hosts-loading / hosts-loading-note。
// 探测失败不显示「探测到 6 / 6」：显示「探测失败」+ 重试，并给后端错误原文。
// 原因只用后端给的 reason / probeError，不换通用句；版本是宿主自己的版本。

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
import { monogram } from '../components/monogram.js';

// 宿主短名；顺序即展示顺序。标签只有这一处来源。
const HOSTS = [
  { id: 'dsh', label: 'DSH' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'workbody', label: 'Workbody' },
  { id: 'hermes', label: 'Hermes' },
  { id: 'antigravity', label: 'Antigravity' }
];

function hostIndex(state) {
  const map = new Map();
  const list = Array.isArray(state.hosts) ? state.hosts : [];
  for (const host of list) {
    if (host && host.id) map.set(String(host.id), host);
  }
  return map;
}

function hostState(probe) {
  if (!probe) return 'unknown';
  if (probe.available === true) return 'available';
  if (probe.available === false) return 'missing';
  return 'unknown';
}

const PILL = {
  available: { text: '可用', tone: 'ok' },
  missing: { text: '不可用', tone: 'bad' },
  unknown: { text: '未探测', tone: 'idle' }
};

/** 真实原因：后端 reason 原话；可用但有版本探测错误时给 probeError；都没有才用最小说法。 */
function reasonFor(probe, state) {
  if (!probe) return '探测失败，点「重新探测」再试。';
  if (state === 'available') return probe.probeError ? `版本探测失败：${probe.probeError}` : '';
  if (state === 'missing') return probe.reason ? String(probe.reason) : '未检测到命令';
  return probe.reason ? String(probe.reason) : '还没有探测结果，点「重新探测」。';
}

function cardAction(hostId, state, loading) {
  if (loading) {
    return button({
      label: '探测中…',
      action: 'refresh',
      kind: 'quiet',
      size: 'sm',
      disabled: true,
      reason: '正在探测各宿主，等这次结束'
    });
  }
  if (state === 'available') {
    return button({
      label: btnLabel('install', '装到这里'),
      action: 'install-to-host',
      host: hostId,
      kind: 'quiet',
      size: 'sm'
    });
  }
  return button({ label: btnLabel('refresh', '重新探测'), action: 'refresh', kind: 'quiet', size: 'sm' });
}

function renderHostCard(esc, entry, probe, loading) {
  const state = hostState(probe);
  const pill = PILL[state];
  const command = state === 'available' && probe && probe.command ? String(probe.command) : '';
  const version = probe && probe.version ? String(probe.version) : '';
  const reason = reasonFor(probe, state);
  const rows = [{ label: '版本', value: version ? esc(version) : txt('', '—'), mono: true }];
  if (command) rows.push({ label: '命令', value: esc(command), mono: true });
  // 桌面入口：CLI（`pal hosts --json`）探测的事实——找到就给发现来源与路径，找不到给原因；
  // 宿主只有终端模式时说明没有桌面入口。桌面端不再自己探测。
  const desktop = probe && probe.desktop && typeof probe.desktop === 'object' ? probe.desktop : null;
  if (desktop) {
    const app = Array.isArray(desktop.apps) ? desktop.apps[0] : null;
    if (app) {
      rows.push({
        label: '桌面入口',
        value: app.ok ? esc(app.source || '已发现') : txt('', '未发现'),
        hint: app.ok ? (app.path ? String(app.path) : '') : (app.reason || '')
      });
    } else {
      rows.push({ label: '桌面端', value: esc('无（仅终端模式）') });
    }
  }

  return `<article class="host-card" data-host="${esc(entry.id)}" data-state="${state}">
    <div class="host-head">
      ${monogram(entry.id, { size: 'md' })}
      <h2 class="host-name">${esc(entry.label)}</h2>
      ${statusPill(pill.text, pill.tone)}
    </div>
    ${kvRows(rows)}
    ${reason ? `<p class="host-reason${state === 'available' ? ' is-warn' : ''}">${esc(reason)}</p>` : ''}
    <div class="host-actions">${cardAction(entry.id, state, loading)}</div>
  </article>`;
}

export function render(ctx = {}) {
  const esc = resolveEsc(ctx);
  const state = (ctx && ctx.state) || {};
  const probes = hostIndex(state);
  const loading = Boolean(state.loading);
  const pageErrors = state.errors && typeof state.errors === 'object' ? state.errors : {};
  const error = pageErrors.hosts || null;
  const known = HOSTS.filter((entry) => probes.has(entry.id));
  const availableCount = HOSTS.filter((entry) => {
    const probe = probes.get(entry.id);
    return probe && probe.available === true;
  }).length;
  // 探测失败：没有任何结果，或六条全是「未探测」（app.js 的兜底形状）。
  const probeFailed = known.length === 0 || known.every((entry) => hostState(probes.get(entry.id)) === 'unknown');

  const errorBlock = error
    ? (() => {
        const info = errorParts(error);
        return alertBlock({
          tone: 'error',
          title: '宿主探测失败',
          body: esc([info.title, info.detail].filter(Boolean).join(' · ')),
          action: button({ label: btnLabel('refresh', '重试'), action: 'refresh', kind: 'quiet' })
        });
      })()
    : '';

  const chips = loading
    ? '<span class="chip" data-testid="hosts-loading" role="status">探测中…</span>'
    : probeFailed
      ? '<span class="chip chip--bad">探测失败</span>'
      : `<span class="chip">探测到 ${known.length} / ${HOSTS.length}</span><span class="chip">可用 ${availableCount}</span>`;

  const head = `<section class="page" data-page="hosts" aria-labelledby="page-title-hosts">
    ${pageHead('page-title-hosts', '宿主', chips)}`;

  const toolbar = `<div class="toolbar">
    <div class="tool-left"></div>
    <div class="tool-right">
      ${button({
        label: btnLabel('refresh', loading ? '探测中…' : '重新探测'),
        action: 'refresh',
        kind: 'quiet',
        disabled: loading,
        reason: '正在探测各宿主，等这次结束'
      })}
    </div>
  </div>`;

  return `${head}
    ${errorBlock}
    ${toolbar}
    ${
      loading && known.length === 0
        ? '<p class="loading-note" role="status" data-testid="hosts-loading-note">正在探测各宿主…</p>'
        : ''
    }
    <div class="host-grid">
      ${HOSTS.map((entry) => renderHostCard(esc, entry, probes.get(entry.id) || null, loading)).join('')}
    </div>
    <p class="page-note">只探测这台电脑上已有的宿主；「装到这里」会带着这个宿主去安装页。</p>
  </section>`;
}
