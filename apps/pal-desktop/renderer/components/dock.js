// <pal-dock>：左侧主导航（docs/design-system.md §2 sidebar）。
// 契约：元素名仍是 pal-dock；属性 active（instances|install|packs|projects|hosts|settings）
//       与 running（数字，显示在「实例」右侧）；导航只发 navigate 事件。
//
// 结构是 light DOM（类名由 renderer/styles.css 统一控制）：Tab 进入、↑/↓ 移动焦点、
// Home/End 跳首尾、Enter/空格触发（真 <button> 的原生行为）。
// 选中态只有一处：aria-current="page"（不另加 is-active 类，避免与焦点环叠成两层装饰）；
// 焦点环在 styles.css 里改成内偏移，选中底色与环互不遮挡。
// 窄窗（<1080px）只留图标：文字由 CSS 隐藏，title/aria-label 保证仍可读。

import { icon } from './icons.js';

const ITEMS = [
  { id: 'instances', label: '实例', glyph: 'instances', group: 'main', count: true },
  { id: 'install', label: '安装', glyph: 'install', group: 'main' },
  { id: 'packs', label: '整合包', glyph: 'packs', group: 'env', sub: true },
  { id: 'projects', label: '项目', glyph: 'projects', group: 'env', sub: true },
  { id: 'hosts', label: '宿主', glyph: 'hosts', group: 'env', sub: true },
  { id: 'settings', label: '设置', glyph: 'settings', group: 'foot' }
];

const ORDER = ITEMS.map((item) => item.id);

function itemHtml(item) {
  const cls = ['nav-item', item.sub ? 'nav-item--sub' : ''].filter(Boolean).join(' ');
  const count = item.count ? '<span class="nav-count" hidden></span>' : '';
  // 导航项用 data-nav，不用 data-page：页面根的 [data-page] 是全局唯一标识，不能被导航项抢。
  return `<button type="button" class="${cls}" data-action="navigate" data-nav="${item.id}" data-testid="nav-${item.id}" aria-label="${item.label}" title="${item.label}">${icon(item.glyph, 18, 'nav-ico')}<span class="nav-label">${item.label}</span>${count}</button>`;
}

const NAV_HTML = `<nav class="nav" aria-label="主导航">
  <div class="nav-main">
    ${ITEMS.filter((item) => item.group === 'main').map(itemHtml).join('\n    ')}
  </div>
  <div class="nav-group">
    <p class="nav-group-label muted">环境</p>
    ${ITEMS.filter((item) => item.group === 'env').map(itemHtml).join('\n    ')}
  </div>
  <div class="nav-foot">
    ${ITEMS.filter((item) => item.group === 'foot').map(itemHtml).join('\n    ')}
  </div>
</nav>`;

class PalDock extends HTMLElement {
  static get observedAttributes() {
    return ['active', 'running'];
  }

  constructor() {
    super();
    this._built = false;
    this._buttons = [];
    this._count = null;
  }

  connectedCallback() {
    if (!this._built) this.build();
    this.sync();
  }

  attributeChangedCallback() {
    if (this._built) this.sync();
  }

  build() {
    this._built = true;
    this.innerHTML = NAV_HTML;
    const nav = this.querySelector('.nav');
    this._nav = nav;
    this._buttons = [...this.querySelectorAll('.nav-item')];
    this._count = this.querySelector('.nav-count');

    nav.addEventListener('click', (event) => {
      const button = event.target.closest('.nav-item');
      if (!button || !this.contains(button)) return;
      this.activate(button.dataset.nav);
    });

    nav.addEventListener('keydown', (event) => {
      const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
      if (!keys.includes(event.key)) return;
      const current = this._buttons.indexOf(document.activeElement);
      if (current < 0) return;
      event.preventDefault();
      const last = this._buttons.length - 1;
      let next = current;
      if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = last;
      else if (event.key === 'ArrowDown') next = current >= last ? 0 : current + 1;
      else next = current <= 0 ? last : current - 1;
      this._buttons[next].focus();
    });
  }

  /** 选中并（默认）发出导航事件。 */
  activate(page) {
    const id = ORDER.includes(page) ? page : 'instances';
    if (this.getAttribute('active') !== id) this.setAttribute('active', id);
    this.sync();
    const index = ORDER.indexOf(id);
    this.dispatchEvent(
      new CustomEvent('navigate', {
        detail: { id, label: ITEMS[index].label, index },
        bubbles: true,
        composed: true
      })
    );
  }

  sync() {
    const active = ORDER.includes(this.getAttribute('active')) ? this.getAttribute('active') : 'instances';
    for (const button of this._buttons) {
      if (button.dataset.nav === active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    const running = Number.parseInt(this.getAttribute('running') ?? '0', 10);
    const count = Number.isFinite(running) && running > 0 ? running : 0;
    if (this._count) {
      this._count.textContent = count ? String(count) : '';
      this._count.hidden = count === 0;
      this._count.title = count ? `${count} 个运行中` : '';
    }
  }

  get active() {
    const value = this.getAttribute('active');
    return ORDER.includes(value) ? value : 'instances';
  }

  set active(value) {
    const id = ORDER.includes(value) ? value : 'instances';
    if (this.getAttribute('active') !== id) this.setAttribute('active', id);
    else this.sync();
  }

  get running() {
    const value = Number.parseInt(this.getAttribute('running') ?? '0', 10);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  set running(value) {
    const count = Number.parseInt(value, 10);
    const next = String(Number.isFinite(count) && count > 0 ? count : 0);
    if (this.getAttribute('running') !== next) this.setAttribute('running', next);
    else this.sync();
  }
}

if (!customElements.get('pal-dock')) {
  customElements.define('pal-dock', PalDock);
}
