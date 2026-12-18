// 桌面端看到的界面表来自 CLI：`pal interfaces <name> --on desktop --json`。
//
// 桌面端能呈现哪些界面、默认是哪一条，全部由 CLI（内核能力模型 + launcher）回答；
// 这里不做任何表面/机制判断（不认识 tui、foreground、desktop 属性），只整理 CLI 给的列表：
// - `usableInterfaces`：这份 home 上可用的界面（`available !== false`）；
// - `selectedInterfaceId`：界面当前选中的 id —— 用户在下拉里明确选的 > 记录里上次用过的
//   （仍可用时）> CLI 给的默认（仍可用时）> 第一条可用的；
// - `hasNoDesktopInterface`：CLI 说桌面端一条能用的都没有（例如宿主只有终端界面）。

function interfaceList(info) {
  return info && info.status === 'ok' && Array.isArray(info.interfaces) ? info.interfaces : [];
}

export function usableInterfaces(info) {
  return interfaceList(info).filter(
    (item) => item && typeof item.id === 'string' && item.available !== false
  );
}

export function selectedInterfaceId(info, preferred, launchMode) {
  const usable = usableInterfaces(info);
  if (usable.length === 0) return '';
  for (const id of [preferred, launchMode, info && info.default]) {
    if (typeof id === 'string' && id && usable.some((item) => item.id === id)) return id;
  }
  return usable[0].id;
}

export function hasNoDesktopInterface(info) {
  return Boolean(info && info.status === 'ok' && usableInterfaces(info).length === 0);
}
