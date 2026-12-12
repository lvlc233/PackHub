// <pal-instance-card>：实例卡片（§4.1）——清单行（默认）与网格卡两种形态。
//
// 属性：pending="start|stop|restart|install"（或 true）→ 动作按钮禁用并说明原因
//       compact="true" → 清单行（默认形态，保留旧 app.js 的属性契约）
//       view="card"   → 网格卡（§4.1 卡片视图）
// 属性 data（JS）：{ id, name, harness, harnessId, pack, status, statusLabel, pid, port, url,
//                   modes, mode, pending }；app.js 传 data 但不再传 cover，身份用 monogram()
// 事件：card-action，detail = { action, id, mode }，action ∈ start | stop | restart | open | detail
// 设计约束：每个按钮要么有真实动作，要么 disabled + title 说明；不使用 window.open。
//
// 布局（固定 px）：清单行 52 高，grid 列 24 / 1fr / 104 / 88 / 88 / 84 / 32，左缘 3px 状态轨；
// 网格卡 96 高，无封面：tile + 名称 + 状态 + 元信息 + 动作。
//
// 菜单（§3.7）定位规则（P1 修复，原实现「永远先放上方」会盖住页标题与工具栏）：
//   1) 默认贴在「⋯」下方 4px；
//   2) 下方放不下才翻到上方；
//   3) 任何情况下 top ≥ 页面滚动容器顶 + 8，且不进入 .page-head / .toolbar 区域；
//   4) 右对齐「⋯」右缘，左右按视口夹住；
//   5) 与启停按钮矩形不相交（相交时先水平让位，仍相交再竖直让位）。
// 注意：整棵卡片树不得使用 transform / filter / contain，否则 position:fixed 的菜单
// 会被困在包含块里、坐标全部失准。

import { icon } from './icons.js';
import { monogram } from './monogram.js';
import { statusView, statusDataStatus, pendingLabel } from '../state.js';

/** 旧记录里的 starting 仍按运行中处理动作（显示走 state.js 的“状态未知”）。 */
function isRunning(raw) {
  const key = String(raw ?? '').trim().toLowerCase();
  return key === 'running' || key === 'starting';
}

const MODE_LABEL = {
  web: 'Web',
  app: 'App',
  tui: 'TUI',
  foreground: '前台',
  server: 'Web',
  desktop: 'App'
};

// 轮询会整张重建卡片：用模块级记忆把 shadow 内的焦点还回同一实例的同一按钮。
let focusMemory = null;

const css = `
:host{display:block;height:100%}
*,*::before,*::after{box-sizing:border-box}
button{font:inherit;color:inherit;border:0;background:none;cursor:pointer;padding:0}
button:disabled{cursor:not-allowed}
[hidden]{display:none!important}
svg{display:block;flex:none;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
h2{margin:0;font-family:inherit;font-weight:600;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button:focus-visible{outline:2px solid var(--focus,var(--accent));outline-offset:2px;border-radius:var(--r-sm,6px)}

.tile-slot{display:inline-grid;place-items:center;flex:none}
.tile{--tile-h:220;display:inline-grid;place-items:center;width:24px;height:24px;border-radius:var(--r-sm,6px);
  background:color-mix(in srgb,hsl(var(--tile-h) 45% 50%) 14%,var(--surface-3,#e8e8ea));
  color:var(--text-2);font-size:12px;font-weight:600;line-height:1;
  font-variant-numeric:tabular-nums;font-family:var(--sans,system-ui,sans-serif);letter-spacing:.02em}
.tile[data-size="sm"]{width:20px;height:20px}
.tile[data-size="md"]{width:24px;height:24px}
.tile[data-size="lg"]{width:32px;height:32px;font-size:13px}
/* 与 styles.css 的宿主色相同源：字母负责读，色相负责扫。 */
.tile[data-harness="dsh"]{--tile-h:212}
.tile[data-harness="claude-code"]{--tile-h:22}
.tile[data-harness="codex"]{--tile-h:168}
.tile[data-harness="opencode"]{--tile-h:268}
.tile[data-harness="workbody"]{--tile-h:330}
.tile[data-harness="hermes"]{--tile-h:92}
.tile[data-harness="antigravity"]{--tile-h:282}

.chip{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:var(--r-xs,4px);
  background:var(--surface-2);color:var(--text-2);font-size:12px;line-height:1;white-space:nowrap;
  max-width:160px;overflow:hidden;text-overflow:ellipsis}
.meta{display:flex;align-items:center;gap:4px;min-width:0;overflow:hidden}
.body{display:grid;gap:2px;min-width:0}

.status-pill{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;
  border-radius:var(--r-pill,999px);border:1px solid transparent;font-size:12px;line-height:1;
  white-space:nowrap;justify-self:start;transition:color var(--t-base,160ms) var(--ease,ease),
  background-color var(--t-base,160ms) var(--ease,ease),border-color var(--t-base,160ms) var(--ease,ease)}
.status-pill.is-ok{background:var(--ok-soft);border-color:var(--ok-line);color:var(--ok)}
.status-pill.is-warn{background:var(--warn-soft);border-color:var(--warn-line);color:var(--warn)}
.status-pill.is-bad{background:var(--bad-soft);border-color:var(--bad-line);color:var(--bad)}
.status-pill.is-idle{background:var(--surface-2);border-color:var(--line);color:var(--text-2)}
.status-pill.is-accent{background:var(--accent-soft);border-color:var(--accent-line);color:var(--accent)}
.dot{width:6px;height:6px;border-radius:var(--r-pill,999px);background:currentColor;flex:none}

.btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:32px;padding:0 12px;
  border-radius:var(--r-sm,6px);border:1px solid var(--line-strong);background:var(--surface);
  color:var(--text);font-size:13px;font-weight:500;white-space:nowrap;
  transition:background-color var(--t-fast,100ms) var(--ease,ease),border-color var(--t-fast,100ms) var(--ease,ease)}
.btn:hover:not(:disabled){background:var(--surface-2)}
.btn:disabled{opacity:.55}
.btn--sm{height:28px;padding:0 10px;font-size:12px}
.btn--sm svg{width:14px;height:14px}
.btn--danger{border-color:var(--bad-line);background:transparent;color:var(--bad)}
.btn--danger:hover:not(:disabled){background:var(--bad-soft)}

.icon-btn{display:grid;place-items:center;width:28px;height:28px;border-radius:var(--r-sm,6px);
  color:var(--text-2);transition:background-color var(--t-fast,100ms) var(--ease,ease),color var(--t-fast,100ms) var(--ease,ease)}
.icon-btn:hover{background:var(--surface-2);color:var(--text)}
.icon-btn svg{width:16px;height:16px}

/* ---------- 清单行 ---------- */
.row{position:relative;display:grid;
  grid-template-columns:24px minmax(0,1fr) 104px 88px 88px 84px 32px;
  column-gap:8px;align-items:center;min-height:52px;padding:6px 8px 6px 12px;
  background:var(--surface);border-bottom:1px solid var(--line);border-radius:var(--r-md,8px)}
.row::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;
  border-radius:var(--r-md,8px) 0 0 var(--r-md,8px);background:transparent;
  transition:background-color var(--t-base,160ms) var(--ease,ease)}
.row[data-status="running"]::before{background:var(--ok)}
.row[data-status="installing"]::before{background:var(--warn)}
.row[data-status="unknown"]::before{background:var(--text-3)}
.row[data-status="starting"]::before,
.row[data-status="stopping"]::before{background:var(--warn)}
.row[data-status="failed"]::before,
.row[data-status="broken"]::before{background:var(--bad)}
.row:hover{background:var(--surface-2)}
.row .name{font-size:13px;color:var(--text);min-width:0}
.row .body{max-width:100%}
.row .reason{font-size:12px;line-height:1.4;color:var(--text-2);min-width:0;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row .status-pill{justify-self:start}
.row .kv{display:flex;align-items:baseline;gap:4px;min-width:0;font-variant-numeric:tabular-nums}
.row .kv-key{flex:none;font-size:12px;color:var(--text-3)}
.row .kv-val{font-size:12px;color:var(--text-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row .kv-val.mono{font-family:var(--mono,"Cascadia Mono",Consolas,monospace)}
.row .actions{display:flex;align-items:center}
.row .launch{width:100%}
.row .more{justify-self:center}

/* ---------- 网格卡 ---------- */
.card{position:relative;display:flex;flex-direction:column;justify-content:space-between;
  min-height:96px;height:100%;padding:10px 12px;background:var(--surface);
  border:1px solid var(--line);border-radius:var(--r-md,8px);
  transition:border-color var(--t-fast,100ms) var(--ease,ease)}
.card:hover{border-color:var(--line-strong)}
.card-top{display:grid;grid-template-columns:32px minmax(0,1fr) auto;align-items:start;gap:8px;min-width:0}
.card .name{font-size:15px;color:var(--text)}
.card .status-pill{margin-top:0}
.card .actions{display:flex;align-items:center;justify-content:flex-end;gap:4px;margin-top:8px}
.card .launch{min-width:76px}
.card .more{margin-right:-4px}

/* ---------- 菜单（fixed，坐标由 positionMenu 计算） ---------- */
.menu{position:fixed;z-index:100;width:190px;padding:4px;background:var(--surface);
  border:1px solid var(--line);border-radius:var(--r-lg,10px);
  box-shadow:var(--shadow-overlay)}
.menu-item{display:flex;align-items:center;gap:8px;width:100%;height:32px;padding:0 8px;
  border-radius:var(--r-sm,6px);font-size:13px;color:var(--text);text-align:left}
.menu-item:hover:not(:disabled){background:var(--surface-2)}
.menu-item:disabled{opacity:.55}
.menu-ico{display:flex;color:var(--text-3)}
.menu-ico svg{width:16px;height:16px}
.menu-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.menu-reason{margin-left:auto;flex:none;font-size:12px;color:var(--text-3)}

@media (prefers-reduced-motion:reduce){
  .row::before,.status-pill,.btn,.icon-btn,.card{transition:none}
}
`;

const attrText = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const displayValue = (value) => (value === null || value === undefined || value === '' ? '—' : String(value));

/**
 * PID：spawnPid 是唯一允许 kill 的目标；只有 listenPid 时显示“监听 PID”并注明只作证据。
 * 返回 { label, value, hint }，行内用短标签，title 给完整说明。
 */
function pidInfo(value) {
  if (value && typeof value === 'object') {
    const spawn = Number(value.spawnPid);
    const listen = Number(value.listenPid);
    if (Number.isFinite(spawn) && spawn > 0) {
      return { label: 'PID', value: String(spawn), hint: `进程 PID ${spawn}` };
    }
    if (Number.isFinite(listen) && listen > 0) {
      return { label: '监听', value: String(listen), hint: `监听 PID ${listen}（只作证据，不可杀）` };
    }
    return { label: 'PID', value: '—', hint: '没有进程 ID' };
  }
  return { label: 'PID', value: displayValue(value), hint: '没有进程 ID' };
}

function chipsHtml() {
  return `<span class="chip chip-host"></span><span class="chip chip-ver" hidden></span><span class="chip chip-mode" hidden></span>`;
}

function menuHtml() {
  return `<div class="menu" data-testid="instance-menu" role="menu" aria-label="实例操作" hidden>
      <button class="menu-item" type="button" role="menuitem" data-testid="instance-detail">
        <span class="menu-ico">${icon('info', 16)}</span><span class="menu-label">实例详情</span>
      </button>
      <button class="menu-item" type="button" role="menuitem" data-testid="instance-open">
        <span class="menu-ico">${icon('external', 16)}</span><span class="menu-label">打开页面</span>
        <span class="menu-reason" hidden></span>
      </button>
      <button class="menu-item" type="button" role="menuitem" data-testid="instance-restart">
        <span class="menu-ico">${icon('restart', 16)}</span><span class="menu-label">重启实例</span>
        <span class="menu-reason" hidden></span>
      </button>
    </div>`;
}

export class PalInstanceCard extends HTMLElement {
  static get observedAttributes() {
    return ['pending', 'compact', 'view'];
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._data = {};
    this._menuOpen = false;
    this._onDocPointerDown = null;
    this._onViewportChange = null;
    // 整行可点（§6.2）：行内按钮/菜单自己 stopPropagation，其余点击都打开详情。
    // 宿主元素是 tabindex="0" + role="button"，Enter/Space 与鼠标等价。
    this.addEventListener('click', (event) => {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (path.some((node) => node && node.nodeType === 1 && node.matches && node.matches('button, a, input, select, textarea, [role="menuitem"], [role="menuitemradio"]'))) {
        return;
      }
      this.emit('detail');
    });
    this.addEventListener('keydown', (event) => {
      // 事件从 shadow 内部冒泡到宿主时 target 会被重定向成宿主；用 composedPath()[0] 认真正的按键位置，
      // 否则在行内按钮上按 Enter/Space 也会被当成「打开详情」。
      const origin = typeof event.composedPath === 'function' ? event.composedPath()[0] : event.target;
      if (origin !== this) return;
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault();
        this.emit('detail');
      }
    });
    // 焦点一进入卡片就记住目标，卡片被轮询整张替换后还回去（构造时挂一次，render 不累积）。
    this.shadowRoot.addEventListener('focusin', (event) => {
      const target = event.target;
      const testid = target && target.dataset ? target.dataset.testid : '';
      if (testid) focusMemory = { id: this._data.id, testid, at: Date.now() };
    });
  }

  set data(value) {
    this._data = { ...this._data, ...(value && typeof value === 'object' ? value : {}) };
    this.maybeRender();
  }

  get data() {
    return { ...this._data };
  }

  set pending(value) {
    this._pending = value || null;
    this.maybeRender();
  }

  get pending() {
    return this._pending || this._data.pending || this.getAttribute('pending') || null;
  }

  connectedCallback() {
    if (!this.hasAttribute('tabindex')) this.setAttribute('tabindex', '0');
    if (!this.hasAttribute('role')) this.setAttribute('role', 'button');
    this.maybeRender(true);
  }

  disconnectedCallback() {
    const active = this.shadowRoot && this.shadowRoot.activeElement;
    const testid = active && active.dataset ? active.dataset.testid : '';
    if (testid) focusMemory = { id: this._data.id, testid, at: Date.now() };
    this.unbindDismiss();
    this.closeMenu(false);
  }

  attributeChangedCallback() {
    this.maybeRender();
  }

  /**
   * 轮询每 2s 会重复写同样的 data / pending：内容没变就不重建 DOM，
   * 否则会把用户已打开的菜单关掉（P1 菜单回归的隐患）。
   */
  signature() {
    const d = this._data || {};
    const pack = d.pack && typeof d.pack === 'object' ? `${d.pack.name || ''}@${d.pack.version || ''}` : '';
    return JSON.stringify([
      d.id ?? this.getAttribute('data-instance-id') ?? '',
      d.name || this.getAttribute('data-name') || '',
      d.harness || this.getAttribute('data-harness') || '',
      d.harnessId || '',
      pack || this.getAttribute('data-pack') || '',
      d.status || this.getAttribute('data-status') || '',
      d.statusLabel || '',
      d.pid?.spawnPid ?? d.pid ?? null,
      d.pid?.listenPid ?? null,
      d.port ?? null,
      d.url || '',
      d.lastError || '',
      d.lastExit ?? null,
      Array.isArray(d.modes) ? d.modes.length : 0,
      d.mode || '',
      this._pending || d.pending || this.getAttribute('pending') || '',
      this.viewMode()
    ]);
  }

  maybeRender(force = false) {
    if (!this.isConnected) return;
    const sig = this.signature();
    if (!force && sig === this._renderedSignature) return;
    this._renderedSignature = sig;
    this.render();
  }

  /** 统一的动作出口：只在按钮确实能做事时调用。 */
  emit(action, extra = {}) {
    this.dispatchEvent(
      new CustomEvent('card-action', {
        detail: {
          action,
          id: this._data.id ?? this.getAttribute('data-instance-id') ?? '',
          mode: this._data.mode,
          ...extra
        },
        bubbles: true,
        composed: true
      })
    );
  }

  /** 清单行（默认）或网格卡：view="card" 切网格，其余一律清单行。 */
  viewMode() {
    return this.getAttribute('view') === 'card' ? 'card' : 'row';
  }

  /** CONTRACT §3 状态翻译（未知字符串 → 状态未知，不猜测）。 */
  statusInfo() {
    const raw = this._data.status || this.getAttribute('data-status') || 'stopped';
    return statusView(raw);
  }

  render() {
    const d = this._data || {};
    if (this._menuOpen) this.closeMenu(false);

    const cardView = this.viewMode() === 'card';
    const info = this.statusInfo();
    const rawStatus = String(d.status || this.getAttribute('data-status') || '').trim().toLowerCase();
    const running = isRunning(rawStatus);
    const broken = rawStatus === 'broken';
    const installing = rawStatus === 'installing';
    const pending = String(this._pending || d.pending || this.getAttribute('pending') || '');
    const busy = Boolean(pending);
    const tone = `is-${info.tone}`;
    const stateText = pending ? pendingLabel(pending) || '操作进行中…' : info.label;
    const name = String(d.name || this.getAttribute('data-name') || '未命名实例');
    const harness = String(d.harness || this.getAttribute('data-harness') || '未知宿主');
    const harnessId = String(d.harnessId || this.getAttribute('data-harness') || '');
    const pack = d.pack && typeof d.pack === 'object' ? d.pack : this.getAttribute('data-pack') ? { name: this.getAttribute('data-pack') } : null;
    const version = pack && pack.version ? String(pack.version) : '';
    const modes = Array.isArray(d.modes) ? d.modes : [];
    const modeId = String(d.mode || '');
    const modeEntry = modes.find((mode) => mode && mode.id === modeId) || null;
    const modeLabel = modeEntry
      ? String(modeEntry.label || modeEntry.id || '')
      : String(MODE_LABEL[modeId] || modeId || '');
    const pid = pidInfo(d.pid);
    const port = displayValue(d.port);
    const lastError = String(d.lastError || '').replace(/\s+/g, ' ').trim();
    const showReason = Boolean(lastError) && (rawStatus === 'failed' || broken);
    const reasonText = showReason ? `失败：${lastError}` : broken ? '失败：实例记录损坏' : '';
    const launchLabel = running ? '停止' : '启动';
    const launchDisabled = busy || broken || installing;
    const launchTitle = pending
      ? pendingLabel(pending) || '操作进行中…'
      : broken
        ? '记录损坏：先修复或移除'
        : installing
          ? '安装未完成，先等安装结束'
          : running
            ? '停止实例'
            : '启动实例';

    const launchBtn = `<button type="button" class="btn btn--sm launch${running ? ' btn--danger' : ''}"
        data-testid="${running ? 'instance-stop' : 'instance-start'}"
        aria-label="${attrText(launchTitle)}" title="${attrText(launchTitle)}"${launchDisabled ? ' disabled' : ''}>
        ${icon(running ? 'stop' : 'play', 14)}<span class="launch-label"></span>
      </button>`;

    const moreBtn = `<button type="button" class="icon-btn more" data-testid="instance-more"
        aria-haspopup="menu" aria-expanded="false" aria-label="更多操作" title="更多操作">${icon('more', 16)}</button>`;

    const rootClass = cardView ? 'card' : 'row';
    const reasonHtml = `<div class="reason" data-testid="row-reason"${showReason || broken ? '' : ' hidden'}></div>`;
    const body = cardView
      ? `<div class="card-top">
           <span class="tile-slot" aria-hidden="true"></span>
           <div class="body">
             <h2 class="name"></h2>
             <div class="meta">${chipsHtml()}</div>
             ${reasonHtml}
           </div>
           <span class="status-pill ${tone}"><i class="dot" aria-hidden="true"></i><span class="pill-text"></span></span>
         </div>
         <div class="actions">${launchBtn}${moreBtn}</div>`
      : `<span class="tile-slot" aria-hidden="true"></span>
         <div class="body">
           <h2 class="name"></h2>
           <div class="meta">${chipsHtml()}</div>
           ${reasonHtml}
         </div>
         <span class="status-pill ${tone}"><i class="dot" aria-hidden="true"></i><span class="pill-text"></span></span>
         <span class="kv kv-pid"><span class="kv-key"></span><span class="kv-val mono"></span></span>
         <span class="kv kv-port"><span class="kv-key">端口</span><span class="kv-val mono"></span></span>
         <div class="actions">${launchBtn}</div>
         ${moreBtn}`;

    this.shadowRoot.innerHTML = `<style>${css}</style>
      <article class="${rootClass}" data-status="${attrText(statusDataStatus(rawStatus))}"${busy ? ' aria-busy="true"' : ''}>
        ${body}
        ${menuHtml()}
      </article>`;

    const $ = (selector) => this.shadowRoot.querySelector(selector);
    const set = (selector, value) => {
      const el = $(selector);
      if (el) el.textContent = value ?? '';
    };

    this.setAttribute('aria-label', `打开 ${name} 的详情`);
    this.setAttribute('data-status', statusDataStatus(rawStatus));

    const tileSlot = $('.tile-slot');
    if (tileSlot) tileSlot.innerHTML = monogram(harnessId || harness, { size: cardView ? 'lg' : 'md' });

    set('.name', name);
    const h2 = $('.name');
    if (h2) h2.title = name;

    set('.reason', reasonText);
    const reasonEl = $('.reason');
    if (reasonEl) {
      reasonEl.title = reasonText;
      if (!reasonText) reasonEl.hidden = true;
    }

    set('.chip-host', harness);
    if (version) {
      const chip = $('.chip-ver');
      if (chip) {
        chip.textContent = `包 ${version}`;
        chip.hidden = false;
        chip.title = pack.name ? `整合包 ${pack.name} · ${version}` : `包版本 ${version}`;
      }
    }
    if (modeLabel) {
      const chip = $('.chip-mode');
      if (chip) {
        chip.textContent = modeLabel;
        chip.hidden = false;
        chip.title = modeEntry && modeEntry.available === false
          ? `${modeLabel}：${modeEntry.reason || '当前不可用'}`
          : `启动方式：${modeLabel}`;
      }
    }

    set('.pill-text', stateText);
    const pill = $('.status-pill');
    if (pill && !info.known) pill.title = `记录状态未知：${info.raw}`;
    set('.kv-pid .kv-key', pid.label);
    set('.kv-pid .kv-val', pid.value);
    set('.kv-port .kv-val', port);
    const pidEl = $('.kv-pid');
    if (pidEl) pidEl.title = pid.hint;
    const portEl = $('.kv-port .kv-val');
    if (portEl) portEl.title = port === '—' ? '没有当前端口' : `端口 ${port}`;

    const launch = $('.launch');
    if (launch) {
      set('.launch-label', launchLabel);
      launch.onclick = (event) => {
        event.stopPropagation();
        if (launch.disabled) return;
        this.closeMenu(false);
        this.emit(running ? 'stop' : 'start');
      };
    }

    const menu = $('[data-testid="instance-menu"]');
    const moreButton = $('[data-testid="instance-more"]');
    const detailButton = $('[data-testid="instance-detail"]');
    const openButton = $('[data-testid="instance-open"]');
    const restartButton = $('[data-testid="instance-restart"]');

    const setEntry = (button, disabled, reason) => {
      if (!button) return;
      button.disabled = Boolean(disabled);
      const reasonEl = button.querySelector('.menu-reason');
      if (disabled) {
        button.title = reason || '当前不可用';
        if (reasonEl) {
          reasonEl.textContent = reason || '';
          reasonEl.hidden = false;
        }
      } else {
        button.removeAttribute('title');
        if (reasonEl) reasonEl.hidden = true;
      }
      button.onclick = disabled
        ? null
        : (event) => {
            event.stopPropagation();
            this.closeMenu(true);
            this.emit(button.dataset.testid.replace(/^instance-/, ''));
          };
    };

    setEntry(detailButton, false, '');
    const hasUrl = Boolean(d.url);
    setEntry(openButton, !(running && hasUrl), running ? '没有页面地址' : '实例未运行');
    setEntry(restartButton, !running || busy, busy ? '操作进行中' : '先启动实例');

    if (moreButton && menu) {
      moreButton.onclick = (event) => {
        event.stopPropagation();
        this.toggleMenu(false);
      };
      moreButton.onkeydown = (event) => {
        if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          this.openMenu(true);
        }
      };
      menu.onkeydown = (event) => {
        const items = [...menu.querySelectorAll('.menu-item:not(:disabled)')];
        const index = items.indexOf(this.shadowRoot.activeElement);
        if (event.key === 'Escape') {
          event.preventDefault();
          this.closeMenu(true);
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!items.length) return;
          const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          items[next].focus();
        } else if (event.key === 'Tab') {
          this.closeMenu(false);
        }
      };
    }

    this.shadowRoot.onkeydown = (event) => {
      if (event.key === 'Escape' && this._menuOpen) {
        event.preventDefault();
        this.closeMenu(true);
      }
    };
    // 属性挂载：render() 反复调用不累积监听器。
    this.shadowRoot.onclick = (event) => {
      if (!this._menuOpen || !menu || !moreButton) return;
      const path = event.composedPath();
      if (!path.includes(menu) && !path.includes(moreButton)) this.closeMenu(false);
    };

    this.restoreFocusMaybe();
    this._renderedSignature = this.signature();
  }

  toggleMenu(focusFirst = false) {
    if (this._menuOpen) this.closeMenu(true);
    else this.openMenu(focusFirst);
  }

  /** focusFirst 只在键盘打开时为 true；鼠标打开不抢焦点。 */
  openMenu(focusFirst = false) {
    const menu = this.shadowRoot.querySelector('[data-testid="instance-menu"]');
    const moreButton = this.shadowRoot.querySelector('[data-testid="instance-more"]');
    if (!menu || !moreButton) return;
    menu.hidden = false;
    this._menuOpen = true;
    moreButton.setAttribute('aria-expanded', 'true');
    this.positionMenu();
    this.bindDismiss();
    if (focusFirst) {
      const first = menu.querySelector('.menu-item:not(:disabled)');
      if (first) first.focus({ preventScroll: true });
    }
  }

  /** 最近的纵向滚动容器（实例页是 .stage）；找不到就按视口算。 */
  scrollContainer() {
    let node = this.parentElement;
    while (node && node !== document.body) {
      const overflowY = getComputedStyle(node).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return node;
      node = node.parentElement;
    }
    return null;
  }

  /**
   * §3.7：默认下方，放不下才上方；top 不低于滚动容器顶 + 8 且不进页头/工具栏；
   * 右对齐「⋯」右缘并按视口夹住；任何情况下不与启停按钮相交。
   */
  positionMenu() {
    const menu = this.shadowRoot.querySelector('[data-testid="instance-menu"]');
    const moreButton = this.shadowRoot.querySelector('[data-testid="instance-more"]');
    const launch = this.shadowRoot.querySelector('.launch');
    if (!menu || !moreButton) return;

    const MARGIN = 8;
    const GAP = 4;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const anchor = moreButton.getBoundingClientRect();
    const width = menu.offsetWidth || 190;
    const height = menu.offsetHeight || 0;

    const scrollBox = this.scrollContainer();
    const boxTop = scrollBox ? scrollBox.getBoundingClientRect().top : 0;
    // 顶线下限：滚动容器顶 + 8；页头/工具栏还在视口里时，菜单不得进入它们的区域。
    let floor = boxTop + MARGIN;
    const page = this.closest('.page');
    if (page) {
      for (const selector of ['.page-head', '.toolbar']) {
        const el = page.querySelector(selector);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.height === 0 || rect.bottom <= boxTop) continue;
        floor = Math.max(floor, rect.bottom + MARGIN);
      }
    }

    const maxTop = vh - MARGIN - height;
    const belowTop = anchor.bottom + GAP;
    const aboveTop = anchor.top - GAP - height;
    // 1) 默认下方；2) 下方放不下才翻上方。
    let top = belowTop + height <= vh - MARGIN ? belowTop : aboveTop;
    top = Math.min(Math.max(top, floor), Math.max(floor, maxTop));
    let left = Math.min(Math.max(anchor.right - width, MARGIN), vw - MARGIN - width);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;

    if (!launch) return;
    const runRect = launch.getBoundingClientRect();
    const overlapsRun = () => {
      const box = menu.getBoundingClientRect();
      return box.left < runRect.right && box.right > runRect.left && box.top < runRect.bottom && box.bottom > runRect.top;
    };

    // 3) 与启停按钮相交：先水平让位（左 → 右），仍相交再竖直让位（上 → 下）。
    if (overlapsRun()) {
      const leftOfRun = runRect.left - GAP - width;
      if (leftOfRun >= MARGIN) left = leftOfRun;
      else if (runRect.right + GAP + width <= vw - MARGIN) left = runRect.right + GAP;
      menu.style.left = `${Math.round(left)}px`;
    }
    if (overlapsRun()) {
      let nextTop = runRect.top - GAP - height;
      if (nextTop < floor) nextTop = runRect.bottom + GAP;
      nextTop = Math.min(Math.max(nextTop, floor), Math.max(floor, vh - MARGIN - height));
      menu.style.top = `${Math.round(nextTop)}px`;
    }
  }

  /** 外部点击 / 滚动 / 改窗口尺寸都关菜单，并移除 document 上的监听。 */
  bindDismiss() {
    this.unbindDismiss();
    this._onDocPointerDown = (event) => {
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (path.includes(this)) return; // 卡片（含 shadow 内部）的点击交给内部逻辑
      this.closeMenu(false);
    };
    this._onViewportChange = () => this.closeMenu(false);
    document.addEventListener('pointerdown', this._onDocPointerDown, true);
    window.addEventListener('resize', this._onViewportChange);
    window.addEventListener('scroll', this._onViewportChange, true);
  }

  unbindDismiss() {
    if (this._onDocPointerDown) document.removeEventListener('pointerdown', this._onDocPointerDown, true);
    if (this._onViewportChange) {
      window.removeEventListener('resize', this._onViewportChange);
      window.removeEventListener('scroll', this._onViewportChange, true);
    }
    this._onDocPointerDown = null;
    this._onViewportChange = null;
  }

  /** 轮询重建后把断开的焦点还回同一实例的同一按钮（2s 内有效）。 */
  restoreFocusMaybe() {
    if (!focusMemory) return;
    if (Date.now() - focusMemory.at > 2000) {
      focusMemory = null;
      return;
    }
    if (focusMemory.id !== this._data.id) return;
    const current = document.activeElement;
    if (current && current !== document.body && current !== this) return; // 用户已经点到别处
    const target = [...this.shadowRoot.querySelectorAll('[data-testid]')].find(
      (el) => el.dataset.testid === focusMemory.testid
    );
    focusMemory = null;
    if (target) target.focus({ preventScroll: true });
  }

  closeMenu(restoreFocus) {
    this.unbindDismiss();
    const menu = this.shadowRoot && this.shadowRoot.querySelector('[data-testid="instance-menu"]');
    const moreButton = this.shadowRoot && this.shadowRoot.querySelector('[data-testid="instance-more"]');
    if (menu) menu.hidden = true;
    this._menuOpen = false;
    if (moreButton) moreButton.setAttribute('aria-expanded', 'false');
    if (restoreFocus && moreButton) moreButton.focus({ preventScroll: true });
  }
}

if (!customElements.get('pal-instance-card')) {
  customElements.define('pal-instance-card', PalInstanceCard);
}
