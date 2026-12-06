/* Packhub Studio · 图标
 * 一套 20 网格的线性图标，同一只手，同一把尺：
 *   stroke:currentColor · stroke-width:1.5 · fill:none · 圆角连接
 * 暴露 window.PH_ICONS（名称 → 内部标记）与 window.phIcon(name, cls)。
 * 未知名称不抛错、不画东西；名字可以用 camelCase、kebab-case 或大写。
 */
(function (global) {
  'use strict';

  var PATHS = {
    /* 品牌：包的身（盒 + 盖缝）+ 一个接进来的部件（节点）+ 一段短连接 */
    mark: '<rect x="2.25" y="4.75" width="9.5" height="9.5" rx="2"/>' +
          '<path d="M2.25 8.1h9.5"/>' +
          '<path d="M11.75 9.5H14"/>' +
          '<circle cx="15.6" cy="9.5" r="1.6"/>',

    plus: '<path d="M10 4.25v11.5"/><path d="M4.25 10h11.5"/>',
    minus: '<path d="M4.25 10h11.5"/>',
    x: '<path d="m5.5 5.5 9 9"/><path d="m14.5 5.5-9 9"/>',
    check: '<path d="m4.25 10.25 3.75 3.75 7.75-8"/>',
    alert: '<path d="M10 3.25 17.35 16.5H2.65L10 3.25Z"/>' +
           '<path d="M10 7.75v3.75"/><path d="M10 14.1v.01"/>',

    chevronLeft: '<path d="M12.25 4.75 6.5 10l5.75 5.25"/>',
    chevronRight: '<path d="M7.75 4.75 13.5 10l-5.75 5.25"/>',
    chevronDown: '<path d="M4.75 7.75 10 13l5.25-5.25"/>',
    chevronUp: '<path d="M4.75 12.25 10 7l5.25 5.25"/>',
    arrowLeft: '<path d="M16 10H4.5"/><path d="m9 5.5-4.5 4.5L9 14.5"/>',
    arrowRight: '<path d="M4 10h11.5"/><path d="m11 5.5 4.5 4.5-4.5 4.5"/>',
    arrowUp: '<path d="M10 16V4.5"/><path d="m5.5 9 4.5-4.5L14.5 9"/>',
    arrowDown: '<path d="M10 4v11.5"/><path d="m5.5 11 4.5 4.5 4.5-4.5"/>',
    send: '<path d="M17.25 2.75 9.1 10.9"/>' +
          '<path d="M17.25 2.75 12.4 17.25l-3.3-6.35L2.75 7.6 17.25 2.75Z"/>',
    stop: '<rect x="5.75" y="5.75" width="8.5" height="8.5" rx="1.5"/>',
    dot: '<circle cx="10" cy="10" r="2.25" fill="currentColor" stroke="none"/>',

    search: '<circle cx="8.9" cy="8.9" r="4.65"/><path d="m12.4 12.4 4.1 4.1"/>',

    skill: '<path d="M10 2.5c0 4.6 2.9 7.5 7.5 7.5-4.6 0-7.5 2.9-7.5 7.5' +
           ' 0-4.6-2.9-7.5-7.5-7.5 4.6 0 7.5-2.9 7.5-7.5Z"/>',
    mcp: '<path d="M7 3.25v3"/><path d="M13 3.25v3"/>' +
         '<path d="M4.75 6.25h10.5v3.5a5.25 5.25 0 0 1-10.5 0v-3.5Z"/>' +
         '<path d="M10 15v2.75"/>',
    knowledge: '<path d="M3.75 3.75h8.25A2.25 2.25 0 0 1 14.25 6v10.25H6' +
               'A2.25 2.25 0 0 1 3.75 14V3.75Z"/>' +
               '<path d="M3.75 14a2 2 0 0 1 2-2h8.5"/>',
    prompt: '<path d="M3.5 5.25h13v7.5h-7.25l-3.5 3v-3H3.5v-7.5Z"/>',
    tool2: '<rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2"/>' +
           '<path d="m6.75 8 2.25 2-2.25 2"/><path d="M11 12h2.75"/>',
    config: '<path d="M3.5 6.75h6.25"/><path d="M13.25 6.75h3.25"/>' +
            '<circle cx="11.5" cy="6.75" r="1.75"/>' +
            '<path d="M3.5 13.25h2.25"/><path d="M9.25 13.25h7.25"/>' +
            '<circle cx="7.5" cy="13.25" r="1.75"/>',
    code: '<path d="m7.25 6.5-3.5 3.5 3.5 3.5"/><path d="m12.75 6.5 3.5 3.5-3.5 3.5"/>',

    file: '<path d="M5.25 3.5h5.5l4 4v9h-9.5v-13Z"/><path d="M10.75 3.5v4h4"/>',
    folder: '<path d="M3 6.5A1.75 1.75 0 0 1 4.75 4.75h2.65l1.6 2.1h6.25' +
            'A1.75 1.75 0 0 1 17 8.6v6.15a1.75 1.75 0 0 1-1.75 1.75H4.75' +
            'A1.75 1.75 0 0 1 3 14.75V6.5Z"/>',
    edit: '<path d="M3.5 16.5 4.75 12.6 13.95 3.4a2.1 2.1 0 0 1 2.95 2.95' +
          'L7.7 15.55 3.5 16.5Z"/>',
    undo: '<path d="M4.75 9.25h6.5a3.75 3.75 0 0 1 0 7.5H8.25"/>' +
          '<path d="M7.75 5.75 4.25 9.25l3.5 3.5"/>',
    refresh: '<path d="M17.1 12.5a7.5 7.5 0 1 1-1.8-7.8L19.2 8.3"/>' +
             '<path d="M19.2 3.3v5H14.2"/>',

    download: '<path d="M10 3.5v9.75"/>' +
              '<path d="m6.15 9.55 3.85 3.85 3.85-3.85"/>' +
              '<path d="M4 16.5h12"/>',
    upload: '<path d="M10 13.75V3.5"/><path d="m6.15 7.4 3.85-3.85 3.85 3.85"/>' +
            '<path d="M4 16.5h12"/>',

    shield: '<path d="M10 3.25 16.25 5.5v4.6c0 3.5-2.7 5.6-6.25 6.9' +
            'C6.45 15.7 3.75 13.6 3.75 10.1V5.5L10 3.25Z"/>' +
            '<path d="m7.5 10.1 1.75 1.75 3.5-3.6"/>',
    play: '<path d="M6.75 4.5 16 10 6.75 15.5V4.5Z"/>',
    more: '<path d="M5.25 10h.01"/><path d="M10 10h.01"/><path d="M14.75 10h.01"/>',
    trash: '<path d="M4.25 6.25h11.5"/>' +
           '<path d="M7.75 6.25V4.5h4.5v1.75"/>' +
           '<path d="M5.9 6.25l.6 9.4a1.6 1.6 0 0 0 1.6 1.6h3.8' +
           'a1.6 1.6 0 0 0 1.6-1.6l.6-9.4"/>' +
           '<path d="M8.5 9.25v5"/><path d="M11.5 9.25v5"/>',
    copy: '<rect x="6.75" y="6.75" width="9.5" height="9.5" rx="1.75"/>' +
          '<path d="M13.25 6.75V5.5a1.75 1.75 0 0 0-1.75-1.75h-6' +
          'A1.75 1.75 0 0 0 3.75 5.5v6A1.75 1.75 0 0 0 5.5 13.25h1.25"/>',
    external: '<path d="M11.25 3.75h5v5"/><path d="M16.25 3.75 9.75 10.25"/>' +
              '<path d="M13.75 11.75v3.75a1.75 1.75 0 0 1-1.75 1.75H4.75' +
              'a1.75 1.75 0 0 1-1.75-1.75V8.5a1.75 1.75 0 0 1 1.75-1.75h3.75"/>',
    clock: '<circle cx="10" cy="10" r="6.5"/><path d="M10 6.25v4.1l2.75 1.65"/>',

    link: '<path d="M8.33 10.83a4.17 4.17 0 0 0 6.28.45l2.5-2.5' +
          'a4.17 4.17 0 0 0-5.89-5.89L9.79 4.32"/>' +
          '<path d="M11.67 9.17a4.17 4.17 0 0 0-6.28-.45l-2.5 2.5' +
          'a4.17 4.17 0 0 0 5.89 5.89l1.43-1.43"/>',

    layers: '<path d="M10 3.25 16.75 7 10 10.75 3.25 7 10 3.25Z"/>' +
            '<path d="m3.25 10.5 6.75 3.75 6.75-3.75"/>' +
            '<path d="m3.25 14 6.75 3.75 6.75-3.75"/>',
    box: '<path d="M3.25 6.9 10 3.5l6.75 3.4v6.2L10 16.5l-6.75-3.4V6.9Z"/>' +
         '<path d="M3.25 6.9 10 10.3l6.75-3.4"/><path d="M10 10.3v6.2"/>',

    sun: '<circle cx="10" cy="10" r="3.25"/>' +
         '<path d="M10 2.5v1.75"/><path d="M10 15.75v1.75"/>' +
         '<path d="M2.5 10h1.75"/><path d="M15.75 10h1.75"/>' +
         '<path d="m4.7 4.7 1.23 1.23"/><path d="m14.07 14.07 1.23 1.23"/>' +
         '<path d="m15.3 4.7-1.23 1.23"/><path d="m5.93 14.07-1.23 1.23"/>',
    moon: '<path d="M10 2.5a5 5 0 0 0 7.5 7.5 7.5 7.5 0 1 1-7.5-7.5Z"/>',
    gap: '<circle cx="4.75" cy="10" r="1.5"/><path d="M6.25 10h2.75"/>' +
         '<circle cx="15.25" cy="10" r="1.5"/><path d="M11 10h2.75"/>',

    info: '<circle cx="10" cy="10" r="6.75"/><path d="M10 9.1v4.15"/>' +
          '<path d="M10 6.5v.01"/>',
    lock: '<rect x="4.75" y="9" width="10.5" height="7.5" rx="1.75"/>' +
          '<path d="M7.25 9V6.75a2.75 2.75 0 0 1 5.5 0V9"/>'
  };

  /* 允许口语名字、kebab-case、旧名 */
  var ALIASES = {
    'chevron-left': 'chevronLeft', 'chev-left': 'chevronLeft', 'chevL': 'chevronLeft',
    'back': 'chevronLeft', 'left': 'chevronLeft', 'prev': 'chevronLeft',
    'chevron-right': 'chevronRight', 'chev-right': 'chevronRight', 'chevR': 'chevronRight',
    'forward': 'chevronRight', 'next': 'chevronRight', 'right': 'chevronRight',
    'chevron-down': 'chevronDown', 'chev-down': 'chevronDown', 'chevD': 'chevronDown',
    'down': 'chevronDown', 'expand': 'chevronDown',
    'arrow-left': 'arrowLeft', 'arrow-right': 'arrowRight',
    'arrow-up': 'arrowUp', 'arrow-down': 'arrowDown',
    'chevron-up': 'chevronUp', 'chev-up': 'chevronUp',
    'paper-plane': 'send', 'plane': 'send', 'handoff': 'send', 'submit': 'send',
    'square': 'stop', 'cancel': 'stop', 'halt': 'stop',
    'rehearse': 'play', 'preview': 'play',
    'write': 'edit', 'handed': 'check',
    'close': 'x', 'dismiss': 'x',
    'warning': 'alert', 'warn': 'alert', 'alert-triangle': 'alert', 'error': 'alert',
    'spark': 'skill', 'sparkle': 'skill', 'sparkles': 'skill', 'skill-md': 'skill',
    'book': 'knowledge', 'docs': 'knowledge', 'doc': 'knowledge',
    'terminal': 'tool2', 'command': 'tool2', 'tool': 'tool2', 'tool-2': 'tool2',
    'settings': 'config', 'gear': 'config', 'sliders': 'config',
    'pencil': 'edit', 'pen': 'edit',
    'revert': 'undo', 'rotate-ccw': 'undo', 'rotate-left': 'undo',
    'reload': 'refresh', 'retry': 'refresh', 'again': 'refresh', 'refresh-cw': 'refresh',
    'verified': 'shield', 'verify': 'shield', 'evidence': 'shield', 'proof': 'shield',
    'run': 'play', 'start': 'play',
    'ellipsis': 'more', 'dots': 'more', 'more-horizontal': 'more',
    'delete': 'trash', 'remove': 'trash', 'bin': 'trash',
    'duplicate': 'copy',
    'external-link': 'external', 'open': 'external', 'export': 'external',
    'time': 'clock', 'history': 'clock', 'recent': 'clock',
    'ref': 'link', 'reference': 'link', 'chain': 'link', 'plug': 'mcp',
    'server': 'mcp',
    'stack': 'layers', 'capabilities': 'layers', 'compose': 'layers',
    'package': 'box', 'pack': 'box', 'phub': 'box', 'artifact': 'box',
    'upload': 'upload', 'import': 'upload',
    'light': 'sun', 'theme-light': 'sun', 'dark': 'moon', 'theme-dark': 'moon',
    'break': 'gap', 'broken': 'gap', 'disconnect': 'gap', 'missing': 'gap',
    'info-circle': 'info', 'lock-closed': 'lock', 'chat': 'prompt',
    'message': 'prompt', 'message-square': 'prompt'
  };

  var INDEX = {};
  var name;
  for (name in PATHS) {
    if (Object.prototype.hasOwnProperty.call(PATHS, name)) INDEX[name.toLowerCase()] = name;
  }
  for (name in ALIASES) {
    if (Object.prototype.hasOwnProperty.call(ALIASES, name)) {
      var target = ALIASES[name];
      if (PATHS[target]) INDEX[String(name).toLowerCase()] = target;
    }
  }

  function resolve(name) {
    if (name === null || name === undefined) return '';
    var raw = String(name).trim();
    if (!raw) return '';
    if (Object.prototype.hasOwnProperty.call(PATHS, raw)) return raw;
    var key = raw.replace(/[\s_]+/g, '-').toLowerCase();
    return INDEX[key] || '';
  }

  function phIcon(name, cls) {
    var body = PATHS[resolve(name)] || '';
    if (!body) {
      if (global.PH_ICONS_DEBUG) {
        try { console.warn('[phIcon] 未知图标：' + String(name)); } catch (e) { /* 无控制台也不炸 */ }
      }
      return '';
    }
    var className = 'ico';
    if (cls !== null && cls !== undefined) {
      var extra = String(cls).replace(/[^\w\s-]/g, ' ').trim().replace(/\s+/g, ' ');
      if (extra) className += ' ' + extra;
    }
    return '<svg class="' + className + '" viewBox="0 0 20 20" width="20" height="20"' +
      ' fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"' +
      ' stroke-linejoin="round" aria-hidden="true" focusable="false">' + body + '</svg>';
  }

  global.PH_ICONS = PATHS;
  global.phIcon = phIcon;
})(typeof window !== 'undefined' ? window : this);
