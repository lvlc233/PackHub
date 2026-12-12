// 整合包页（CONTRACT §6.5）：只列本机实例里用到的包（pal.packs() 聚合），不联网、不做 registry 搜索。
// 契约 §5.1：export function render(ctx) → HTML 字符串；交互一律 data-action，由 app.js 委托。
//
// 读 ctx.state：packs（[{ name, version, count, instances }] | null）、instances、loading、errors.packs
// 依赖 ctx.actions：refresh()；行点击发 filter-by-pack（data-pack），由 app.js 跳到实例页并按包过滤。
// 「从仓库装」发 install-from-registry（无参数），由 app.js 预选 registry 来源再跳安装页；本页不联网。
//
// 结构：page-head（h1 + 右侧计数）→ toolbar（N 个整合包 / 刷新）→ 行式列表
// （整合包 + 包版本 / 使用它的实例，最多 3 个 + 「另有 N 个」可展开）→ 页脚一句话。
// 不做双方都能算出的覆盖比例这类没有动作的数字，也不做与下一列重复的计数列。

import {
  alertBlock,
  btnLabel,
  button,
  emptyState,
  errorParts,
  icon,
  pageHead,
  resolveEsc,
  statusMeta
} from '../components/html.js';

const MAX_USES = 3;

/** 使用它的实例：优先后端聚合给的 instances（CONTRACT §5：名字数组或 [{id,name,status}]），
 *  没有再退回实例列表按包名匹配。两边都拿不到就是空，不编造「记录在 N 个实例里」。 */
function usersOf(pack, instances) {
  const declared = Array.isArray(pack.instances) ? pack.instances : [];
  const byName = new Map();
  for (const inst of instances) {
    const key = String(inst && inst.name ? inst.name : '').trim();
    if (key) byName.set(key.toLowerCase(), inst);
  }
  if (declared.length > 0) {
    return declared
      .map((item) => {
        if (typeof item === 'string') {
          const fresh = byName.get(item.toLowerCase());
          return { name: item, status: fresh ? String(fresh.status || '') : '' };
        }
        if (item && typeof item === 'object') {
          return { name: String(item.name || item.id || ''), status: String(item.status || '') };
        }
        return { name: '', status: '' };
      })
      .filter((item) => item.name);
  }
  const name = String((pack && pack.name) || '').trim();
  if (!name) return [];
  return instances
    .filter((inst) => String((inst && inst.pack && inst.pack.name) || '').trim() === name)
    .map((inst) => ({ name: String(inst.name || inst.id || ''), status: String(inst.status || '') }));
}

function renderUse(esc, use) {
  const meta = statusMeta(use.status);
  return `<span class="use" title="${esc(meta.label)}"><span class="dot is-${esc(meta.tone)}" aria-hidden="true"></span><span class="use-name">${esc(
    use.name
  )}</span></span>`;
}

/** 行 + （可选）展开行：行本身点开实例页并按包过滤；「+N 个实例」是原生 details，不嵌套在可点行里。 */
function renderRow(esc, pack, users) {
  const name = String(pack.name || '').trim();
  const version = pack.version ? String(pack.version) : '';
  const shown = users.slice(0, MAX_USES);
  const rest = Math.max(users.length - shown.length, 0);
  const uses = users.length
    ? `<span class="pack-uses">${shown.map((use) => renderUse(esc, use)).join('')}</span>`
    : '<span class="use-more">没有实例记录</span>';

  const row = `<div class="row pack-row" data-action="filter-by-pack" data-pack="${esc(name)}" data-testid="pack-row">
    <span class="cell cell--name">
      <button type="button" class="pack-open" data-action="filter-by-pack" data-pack="${esc(name)}"
        title="在实例页查看用它做的实例">
        <b class="pack-name">${esc(name)}</b>
        <span class="chip">${version ? esc(version) : '未记录版本'}</span>
      </button>
    </span>
    <span class="cell cell--uses">${uses}</span>
    <span class="cell cell--actions" aria-hidden="true">${icon('chevron-right', 16)}</span>
  </div>`;

  if (rest === 0) return row;
  const more = users.slice(MAX_USES).map((use) => renderUse(esc, use)).join('');
  return `${row}
  <details class="row-more">
    <summary>+${rest} 个实例</summary>
    <div class="pack-uses pack-uses--more">${more}</div>
  </details>`;
}

function renderTable(esc, packs, instances) {
  return `<div class="table table--packs">
    <div class="row row--head">
      <span class="cell">整合包</span>
      <span class="cell">使用它的实例</span>
      <span class="cell cell--actions" aria-hidden="true"></span>
    </div>
    ${packs.map((pack) => renderRow(esc, pack, usersOf(pack, instances))).join('')}
  </div>`;
}

export function render(ctx = {}) {
  const esc = resolveEsc(ctx);
  const state = (ctx && ctx.state) || {};
  const rawPacks = Array.isArray(state.packs) ? state.packs : null;
  const instances = Array.isArray(state.instances) ? state.instances : [];
  const loading = Boolean(state.loading);
  const pageErrors = state.errors && typeof state.errors === 'object' ? state.errors : {};
  const error = pageErrors.packs || null;
  const packs = (rawPacks || [])
    .filter((pack) => pack && String(pack.name || '').trim())
    .map((pack) => ({
      name: String(pack.name).trim(),
      version: pack.version ? String(pack.version) : '',
      instances: pack.instances,
      count: Number.isFinite(Number(pack.count)) ? Number(pack.count) : undefined
    }));

  const head = `<section class="page" data-page="packs" aria-labelledby="page-title-packs">
    ${pageHead('page-title-packs', '整合包')}`;

  const errorBlock = error
    ? (() => {
        const info = errorParts(error);
        return alertBlock({
          tone: 'error',
          title: info.title || '读取整合包失败',
          body: esc([info.detail].filter(Boolean).join(' · ')),
          action: button({ label: btnLabel('refresh', '重试'), action: 'refresh', kind: 'quiet' })
        });
      })()
    : '';

  const countChip = loading
    ? '<span class="chip" role="status">读取中…</span>'
    : `<span class="chip">${packs.length} 个整合包</span>`;

  const toolbar = `<div class="toolbar">
    <div class="tool-left">${countChip}</div>
    <div class="tool-right">
      ${button({ label: btnLabel('db', '从仓库装'), action: 'install-from-registry', kind: 'primary' })}
      ${button({ label: btnLabel('refresh', '刷新'), action: 'refresh', kind: 'quiet', disabled: loading, reason: '正在读取' })}
    </div>
  </div>`;

  // 第一次读、还没拿到数据：只给加载提示（testid 供 gate 等它消失），不提前说「没有整合包」。
  if (loading && packs.length === 0) {
    return `${head}
      <div class="toolbar"><div class="tool-left">${countChip}</div></div>
      <p class="loading-note" role="status" data-testid="packs-loading">正在读取已安装的整合包…</p>
    </section>`;
  }

  // 读取失败且没有可用数据：只说失败与下一步，不冒充「0 个」空列表。
  if (error && packs.length === 0) {
    return `${head}
      ${toolbar}
      ${errorBlock}
    </section>`;
  }

  if (packs.length === 0) {
    return `${head}
      ${toolbar}
      ${errorBlock}
      ${emptyState({
        title: '还没有整合包',
        hint: '整合包跟着实例走：从本机仓库挑一个装成实例，用到的包会出现在这里。也可以装本地整包或 .phub 文件。',
        mark: 'packs',
        testid: 'packs-empty',
        actions: button({ label: btnLabel('db', '从仓库装'), action: 'install-from-registry', kind: 'primary' })
      })}
    </section>`;
  }

  return `${head}
    ${toolbar}
    ${errorBlock}
    ${renderTable(esc, packs, instances)}
    <p class="page-note">点一行到实例页筛选出用它做的实例。</p>
  </section>`;
}
