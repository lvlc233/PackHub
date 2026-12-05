// 实例页（CONTRACT-v3 §6.2）：页头计数随筛选、工具栏、清单/卡片、空态与损坏记录。
//
// 只返回 HTML 字符串，不碰 DOM、不发 IPC；交互一律 data-action / data-field，由 app.js 委托。
// app.js 只重画 #instanceList：renderList(ctx) 返回列表区片段，搜索框等节点永不重建（IME 安全）。
// 整行可点：卡片宿主 <pal-instance-card tabindex="0" role="button">，行内按钮在自己的 handler 里
// stopPropagation（components/card.js）；详情入口是行本身，行尾「⋯」仍保留。
//
// 数据形状 = renderer/state.js（CONTRACT §4.1）；状态文案/色调只从 renderer/detail.js 的 statusOf 取。
import * as html from '../components/html.js';
import { icon } from '../components/icons.js';
import { fmt, HARNESS_ORDER, STATUS_ORDER, statusView, statusDataStatus } from '../state.js';

const esc = fmt.esc;

const GROUP_ITEMS = [
  ['harness', '按宿主'],
  ['status', '按状态'],
  ['none', '不分组']
];
const GROUP_LABELS = { harness: '按宿主', status: '按状态', none: '不分组' };

/** 排序优先级：state.js 的 STATUS_ORDER（运行→安装中→失败→损坏→未启动→已停止→未知）。 */
function statusRank(raw) {
  const key = String(raw || '').trim().toLowerCase();
  const index = STATUS_ORDER.indexOf(key);
  return index === -1 ? STATUS_ORDER.length : index;
}

/** ctx.ui / ctx.state.ui / ctx.state 三种形状都认，view 只认 'card'，其余按清单。 */
function uiOf(ctx) {
  const st = ctx.state || {};
  const ui = ctx.ui || st.ui || st;
  const group = GROUP_LABELS[ui.group] ? ui.group : 'none';
  const filter = ui.filter ?? st.filter ?? '';
  return {
    view: ui.view === 'card' ? 'card' : 'list',
    group,
    filter: String(filter || '')
  };
}

/* ---------- 页面 ---------- */

export function render(ctx) {
  const ui = uiOf(ctx);
  const st = ctx.state || {};
  const groupLabel = GROUP_LABELS[ui.group];
  const list = Array.isArray(st.instances) ? st.instances : [];
  const broken = Array.isArray(st.broken) ? st.broken : [];
  // R12：一屏只有一个主操作。安装主按钮固定在工具栏；空态只给一句邀请，不再给第二个「安装」。
  const showInstall = !st.error;
  const count = summary(ctx);

  return `
    <section class="page" data-page="instances">
      ${html.pageHead(
        'instances-title',
        '实例',
        `<span data-region="instances-count">${esc(count)}</span>`
      )}

      <div class="toolbar">
        <div class="tool-left">
          <div class="search">
            ${icon('search', 16)}
            <input id="filter" type="text" data-field="filter" data-testid="instance-search"
              value="${esc(ui.filter)}" placeholder="搜索实例、整合包或宿主" autocomplete="off" spellcheck="false"
              aria-label="搜索实例" />
            <button type="button" class="icon-btn search-clear" data-action="clear-filter"
              aria-label="清除搜索" title="清除搜索"${ui.filter ? '' : ' hidden'}>${icon('close', 14)}</button>
          </div>
        </div>
        <div class="tool-right">
          <div class="group-wrap">
            <button type="button" class="btn btn--quiet" data-action="toggle-group" data-testid="group-btn"
              aria-haspopup="menu" aria-expanded="false" aria-label="分组方式：${esc(groupLabel)}"
              title="分组方式">
              ${icon('folder', 16)}<span>${esc(groupLabel)}</span>${icon('chevron-down', 16)}
            </button>
            <div class="menu" id="groupMenu" data-testid="group-menu" role="menu" aria-label="分组方式" hidden>
              ${GROUP_ITEMS.map(
                ([value, label]) => `<button type="button" class="menu-item" role="menuitemradio"
                  data-action="set-group" data-group="${value}" aria-checked="${ui.group === value}"
                  ><span class="menu-check" aria-hidden="true">${ui.group === value ? '✓' : ''}</span>${label}</button>`
              ).join('')}
            </div>
          </div>
          <div class="segmented" role="group" aria-label="布局">
            <button type="button" class="segmented-item${ui.view === 'list' ? ' is-active' : ''}" data-action="view" data-view="list"
              aria-pressed="${ui.view === 'list'}" title="清单">${icon('list', 16)}<span>清单</span></button>
            <button type="button" class="segmented-item${ui.view === 'card' ? ' is-active' : ''}" data-action="view" data-view="card"
              aria-pressed="${ui.view === 'card'}" title="卡片">${icon('grid', 16)}<span>卡片</span></button>
          </div>
          <button type="button" class="btn btn--primary" data-action="open-install" data-testid="create-instance"
            data-toolbar-install${showInstall ? '' : ' hidden'}>
            ${icon('plus', 16)}安装
          </button>
        </div>
      </div>

      <div id="instanceList" data-region="instances-list">${renderList(ctx)}</div>
    </section>
  `;
}

/** 页头右侧事实（§6.2）：默认「N 个运行中 · 共 M 个」；过滤时「命中 K / 共 M」。 */
export function summary(ctx) {
  const st = ctx.state || {};
  const ui = uiOf(ctx);
  const list = Array.isArray(st.instances) ? st.instances : [];
  if (ui.filter.trim()) {
    const hits = filterInstances(list, ui.filter).length;
    return `命中 ${hits} / 共 ${list.length}`;
  }
  const running = list.filter((inst) => inst.status === 'running' || inst.status === 'starting').length;
  return `${running} 个运行中 · 共 ${list.length} 个`;
}

/** 当前筛选命中的数量（app.js 更新计数时用不到，但保持纯函数可测）。 */
export function visibleCount(ctx) {
  const st = ctx.state || {};
  const ui = uiOf(ctx);
  return filterInstances(Array.isArray(st.instances) ? st.instances : [], ui.filter).length;
}

/** 只重画列表区（搜索 / 轮询 / 启停后），不动 toolbar 与输入框。 */
export function renderList(ctx) {
  const st = ctx.state || {};
  const ui = uiOf(ctx);
  const list = Array.isArray(st.instances) ? st.instances : [];
  const broken = Array.isArray(st.broken) ? st.broken : [];
  const parts = [];

  if (st.error) {
    return st.error.code === 'pal-missing' ? palMissingBox(st.error) : loadErrorBox(st.error);
  }

  const visible = sortInstances(filterInstances(list, ui.filter));

  if (st.loading && list.length === 0) {
    parts.push(`<div class="empty" data-testid="instances-loading">
      <p class="empty-hint" role="status">正在读取实例…</p>
    </div>`);
  } else if (list.length === 0 && broken.length === 0) {
    parts.push(noInstancesBox());
  } else if (list.length > 0 && visible.length === 0) {
    parts.push(noMatchBox(ui.filter));
  } else if (visible.length > 0) {
    parts.push(groupBlocks(ctx, visible));
  }
  // 损坏记录单独成块；不会被空态盖住、也不会和「还没有实例」同时出现。
  if (broken.length > 0) parts.push(brokenBlock(broken));

  return parts.join('');
}

/* ---------- 过滤 / 排序 / 分组 ---------- */

export function filterInstances(list, filter) {
  const query = String(filter || '').trim().toLowerCase();
  if (!query) return Array.isArray(list) ? list : [];
  return (Array.isArray(list) ? list : []).filter((inst) => {
    const info = statusView(inst.status);
    const haystack = [
      inst.name,
      inst.id,
      inst.pack?.name,
      inst.pack?.version,
      inst.harness,
      fmt.harnessLabel(inst.harness),
      info.label,
      inst.status,
      inst.url,
      inst.root
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });
}

function sortInstances(list) {
  return [...list].sort(
    (a, b) =>
      statusRank(a.status) - statusRank(b.status) ||
      String(a.name ?? '').localeCompare(String(b.name ?? ''), 'zh-Hans-CN')
  );
}

function groupBlocks(ctx, list) {
  const ui = uiOf(ctx);
  if (ui.group === 'none') return wall(ctx, list);

  const buckets = [];
  if (ui.group === 'status') {
    const keys = [...new Set(list.map((inst) => String(inst.status || '').toLowerCase()))];
    keys.sort((a, b) => statusRank(a) - statusRank(b));
    for (const key of keys) {
      const label = statusView(key).label;
      buckets.push({ key, label, items: list.filter((inst) => String(inst.status || '').toLowerCase() === key) });
    }
  } else {
    const keys = [...new Set(list.map((inst) => inst.harness || ''))].sort((a, b) => {
      const ai = HARNESS_ORDER.indexOf(a);
      const bi = HARNESS_ORDER.indexOf(b);
      return (ai === -1 ? HARNESS_ORDER.length : ai) - (bi === -1 ? HARNESS_ORDER.length : bi) || a.localeCompare(b);
    });
    for (const key of keys) {
      buckets.push({ key, label: fmt.harnessLabel(key), items: list.filter((inst) => (inst.harness || '') === key) });
    }
  }

  return buckets
    .map(
      (bucket) => `${bucket.label ? `<div class="group-head">${esc(bucket.label)}</div>` : ''}${wall(ctx, bucket.items)}`
    )
    .join('');
}

function wall(ctx, list) {
  const ui = uiOf(ctx);
  const cardView = ui.view === 'card';
  return `<div class="${cardView ? 'cards' : 'list'}">${list.map((inst) => cardTag(ctx, inst, cardView)).join('')}</div>`;
}

function cardTag(ctx, inst, cardView) {
  const st = ctx.state || {};
  const pending = (st.pending && st.pending[inst.id]) || '';
  const status = statusDataStatus(inst.status);
  return `<pal-instance-card
    data-instance-id="${esc(inst.id)}"
    data-testid="instance-card"
    data-status="${esc(status)}"
    data-name="${esc(inst.name)}"
    data-harness="${esc(inst.harness)}"
    data-pack="${esc(inst.pack?.name || '')}"
    data-focus-key="card:${esc(inst.id)}"
    tabindex="0"
    role="button"
    aria-label="打开 ${esc(inst.name)} 的详情"
    ${cardView ? 'view="card"' : 'compact="true"'}
    ${pending ? `pending="${esc(pending)}"` : ''}></pal-instance-card>`;
}

/* ---------- 空态 / 错误态（每种只留一个动作） ---------- */

function noInstancesBox() {
  return `<div data-testid="instances-empty">${html.emptyState({
    mark: 'instances',
    title: '还没有实例',
    hint: '安装第一个整合包，它会出现在这里。'
  })}</div>`;
}

function palMissingBox(error) {
  const hint = error?.message ? esc(error.message) : '无法定位 PAL。';
  const extra = error?.hint
    ? ` ${esc(error.hint)}`
    : ' 设置环境变量 PAL_BIN 指向 pal 可执行文件，或把 pal 加入 PATH 后重启应用。';
  return `<div data-testid="pal-missing" role="alert">${html.emptyState({
    mark: 'alert',
    title: '找不到 PAL',
    hint: `${hint}${extra}`,
    actions: html.button({ label: '重试', action: 'refresh' })
  })}</div>`;
}

function loadErrorBox(error) {
  const hint = error?.message ? esc(error.message) : '读取实例列表失败。';
  const extra = error?.hint ? ` ${esc(error.hint)}` : '';
  return `<div data-testid="instances-error" role="alert">${html.emptyState({
    mark: 'alert',
    title: '加载实例失败',
    hint: `${hint}${extra}`,
    actions: html.button({ label: '重试', action: 'refresh' })
  })}</div>`;
}

function noMatchBox(filter) {
  return `<div data-testid="instances-no-match">${html.emptyState({
    mark: 'search',
    title: '没有匹配的实例',
    hint: `「${esc(filter)}」没有命中实例名、整合包或宿主。`,
    actions: html.button({ label: '清空搜索', action: 'clear-filter' })
  })}</div>`;
}

/* ---------- 损坏的实例记录 ---------- */

function brokenBlock(broken) {
  const items = broken.map(brokenItem).join('');
  return `<div class="broken-records" data-testid="broken-records">
    <div class="group-head">损坏的实例记录 · ${broken.length}</div>
    ${items}
  </div>`;
}

function brokenItem(item) {
  const path = brokenPath(item);
  const reason = brokenReason(item);
  const extra = [];
  if (item && typeof item === 'object' && item.quarantined) extra.push('记录已被隔离，PAL 不再读取它。');
  if (item && typeof item === 'object' && item.link) extra.push(`关联记录：${String(item.link)}`);
  const body = `${esc(extra.join(' '))}${path ? `<span class="mono">${esc(path)}</span>` : ''}`;
  // 后端没有按目录安全删除坏记录的命令（pal.remove 解析不到坏记录），所以只给原因 + 打开目录。
  const actions = html.button({
    label: '打开目录',
    action: 'open-path',
    path,
    size: 'sm',
    disabled: !path,
    reason: '这条记录没有可用路径'
  });
  return html.alertBlock({ tone: 'warn', title: reason, body, action: actions });
}

function brokenPath(item) {
  if (!item || typeof item !== 'object') return '';
  return String(item.path || item.dir || item.root || item.file || '');
}

function brokenReason(item) {
  if (!item || typeof item !== 'object') return String(item ?? '记录无法解析');
  return String(item.reason || item.message || item.error || '记录无法解析');
}
