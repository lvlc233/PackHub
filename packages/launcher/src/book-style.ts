export const readerStyle = `
.qb { --paper:#f6f5ef; --rule:#dfddd1; --muted:#66685d; --pine:#255c4a; --gold:#8d5a11;
  border:1px solid var(--rule); border-radius:10px; overflow:hidden; background:#fffef9; color:#20251f;
  container:quest / inline-size; font-size:13px; line-height:1.55; }
.qb *, .qb *::before {box-sizing:border-box}
.qb button {font:inherit;cursor:pointer;color:inherit}
.qb button:focus-visible {outline:2px solid #2465bf; outline-offset:2px}
.qb-tabs {display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:10px 14px;border-bottom:1px solid var(--rule)}
.qb-tabs button,.qb-links button,.qb-actions button {border:1px solid transparent;border-radius:6px;background:none;padding:5px 9px;font-size:12px}
.qb-tabs small {font-size:11px;margin-left:4px;font-variant-numeric:tabular-nums;color:var(--muted)}
.qb-tabs button[aria-pressed=true] {background:#273c32;color:white}
.qb-tabs button[aria-pressed=true] small {color:#cee0d7}
.qb-tabs button:hover,.qb-links button:hover,.qb-actions button:hover {background:#e6ece3;color:#23362d}
.qb-layout {display:grid;grid-template-columns:minmax(0,1fr) minmax(294px,31%);align-items:stretch}
.qb-board {min-width:0;background:radial-gradient(circle,#deded2 .85px,transparent 1px) 0 0/16px 16px,var(--paper)}
.qb-map {padding:18px 20px;overflow:auto;max-height:510px;scroll-padding:18px}
.qb-graph {position:relative;margin:0 auto}
.qb-graph svg {position:absolute;inset:0;fill:none;stroke:#b9b8a7;stroke-width:1.6;stroke-linejoin:round}
.qb-graph path.active {stroke:var(--pine);stroke-width:2.4}
.qb-free {display:grid;grid-template-columns:repeat(auto-fill,minmax(min(144px,100%),1fr));gap:12px}
.qb-independent {margin:14px 0 10px;font-size:12px;color:var(--muted);font-weight:600}
.qb-graph .qb-node {position:absolute}
.qb .qb-node {border:1px solid #c3c9bb;border-radius:9px;background:#fffef9;padding:9px 11px;text-align:left;box-shadow:0 2px 2px #3d43320b;display:flex;gap:5px;flex-direction:column;justify-content:center;min-height:76px;min-width:0}
.qb .qb-node:hover {border-color:var(--pine);box-shadow:0 2px 6px #273a2921}
.qb .qb-node[data-state=locked] {background:#f0efe8;border-style:dashed;border-color:#bab8a9}
.qb .qb-node[data-state=done] {background:#e5efe6;border-color:#96b39c}
.qb .qb-node[aria-pressed=true] {outline:2px solid var(--pine);outline-offset:2px;border-color:var(--pine);background:#fffef9}
.qb .qb-node:focus-visible {outline-color:#2465bf}
.qb-node strong,.qb-caption {display:flex;gap:6px;align-items:center;width:100%;min-width:0}
.qb-caption {font-size:11px;color:var(--muted);justify-content:space-between}
.qb-caption span {overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.qb-caption small {flex:none;font-size:11px;font-weight:600;color:var(--pine)}
[data-state=locked] .qb-caption small {color:var(--muted)}
.qb-node strong {font-size:14px;line-height:1.35}
.qb-node strong span {display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.qb-node i {font:normal 18px/1 system-ui;color:var(--pine)}
.qb-node i[aria-label="关键目标"] {color:var(--gold)}
.qb-side {min-width:0;overflow:auto;max-height:550px;border-left:1px solid var(--rule);overflow-wrap:anywhere;background:#fffef9}
.qb-info {padding:20px}
.qb-kicker {font-size:12px;color:var(--pine);font-weight:600}
.qb-info h3 {font-size:19px;line-height:1.4;margin:5px 0}
.qb-info h4 {font-size:12px;margin:15px 0 4px;color:var(--muted)}
.qb-info p {margin:4px 0;white-space:pre-wrap}
.qb-links,.qb-actions {display:flex;gap:5px;flex-wrap:wrap}
.qb-links code,.qb-links button,.qb-actions button {border:1px solid var(--rule);background:var(--paper);border-radius:6px;padding:4px 7px}
.qb-info code {font:12px/1.6 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.qb-actions {margin:18px 0 8px}
.qb-actions button {padding:6px 12px}
.qb-actions .qb-primary {background:var(--pine);color:white}
@container quest (max-width:780px) {
  .qb-layout {grid-template-columns:minmax(0,1fr)}
  .qb-map {max-height:310px}
  .qb-side {border-left:0;border-top:1px solid var(--rule)}
}
`;
