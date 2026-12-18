'use strict';

/**
 * preload：唯一全局对象 window.pal（CONTRACT-v3 §5）。
 *
 * sandbox:true 下这里只能 require('electron')，不能碰 node 模块——所有系统访问都在主进程。
 * 主进程用信封回结果；这里把失败翻成普通对象 {code,message,hint,output?} 抛给页面（不是 Error 实例，
 * 跨 contextBridge 传递时自定义字段会丢，普通对象能原样过去）。
 */

const { contextBridge, ipcRenderer } = require('electron');

const CHANNEL = 'pal:call';

function call(method, ...args) {
  return ipcRenderer.invoke(CHANNEL, method, args).then(
    (result) => {
      if (!result || typeof result !== 'object') {
        return Promise.reject({ code: 'internal', message: '主进程返回了空结果' });
      }
      if (result.ok === true) return result.value === undefined ? null : result.value;
      const error = result.error && typeof result.error === 'object' ? result.error : {};
      return Promise.reject({
        code: typeof error.code === 'string' && error.code ? error.code : 'internal',
        message: typeof error.message === 'string' && error.message ? error.message : '调用失败（主进程没有给出原因）',
        ...(typeof error.hint === 'string' && error.hint ? { hint: error.hint } : {}),
        // 失败命令的完整输出（主进程已按上限截断）：UI 的「完整输出」区读它
        ...(typeof error.output === 'string' && error.output ? { output: error.output } : {}),
      });
    },
    (err) => Promise.reject({ code: 'internal', message: String(err && err.message ? err.message : err) }),
  );
}

const pal = {
  /* 数据与动作（§5 全表；方法名与主进程 METHOD_TABLE 逐字一致） */
  list: () => call('list'),
  start: (name, opts) => call('start', name, opts),
  stop: (name) => call('stop', name),
  restart: (name) => call('restart', name),
  update: (name) => call('update', name),
  remove: (name, opts) => call('remove', name, opts),
  install: (source, opts) => call('install', source, opts),
  adopt: (dir, opts) => call('adopt', dir, opts),
  interfaces: (name) => call('interfaces', name),
  book: (name) => call('book', name),
  bookConfirm: (name, stage, opts) => call('bookConfirm', name, stage, opts),
  health: (name) => call('health', name),
  hosts: () => call('hosts'),
  packs: () => call('packs'),
  registries: () => call('registries'),
  registryPacks: (name) => call('registryPacks', name),
  logTail: (name, lines) => call('logTail', name, lines),

  /* 目录、文件与扫描 */
  pickDirectory: (opts) => call('pickDirectory', opts),
  pickFile: (opts) => call('pickFile', opts),
  scanProject: (dir) => call('scanProject', dir),
  dataHome: () => call('dataHome'),

  /* 环境 */
  core: () => call('core'),
  appInfo: () => call('appInfo'),
  appUpdateStatus: () => call('appUpdateStatus'),
  appUpdateApply: () => call('appUpdateApply'),

  /* 外观（主进程 nativeTheme + 系统强调色；渲染进程据此决定最终主题） */
  uiPrefs: () => call('uiPrefs'),

  /* 系统：失败会抛（{code:'open-failed'}），不返回 {ok:false} 吞掉 */
  openPath: (target) => call('openPath', target),
  openExternal: (url) => call('openExternal', url),
  revealLogs: () => call('revealLogs'),

  /* 窗口控制（无边框窗口要真按钮） */
  minimize: () => call('window.minimize'),
  maximize: () => call('window.maximize'),
  close: () => call('window.close'),
  isMaximized: () => call('window.isMaximized'),
};

contextBridge.exposeInMainWorld('pal', pal);
