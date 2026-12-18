// 契约的静态检查：主进程/预加载/页面结构必须满足 CONTRACT §2/§4/§5。
// 这些检查不启动 Electron，作为 gate（端到端）的前置；代码结构不合规时这里先红。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, readRepoFile } from './_helpers.mjs';

const PAL_METHODS = [
  'list',
  'start',
  'stop',
  'restart',
  'update',
  'remove',
  'install',
  'adopt',
  'interfaces',
  'book',
  'bookConfirm',
  'health',
  'hosts',
  'packs',
  'registries',
  'registryPacks',
  'pickDirectory',
  'pickFile',
  'scanProject',
  'dataHome',
  'core',
  'appInfo',
  'openPath',
  'openExternal',
  'revealLogs'
];

function exists(rel) {
  return fs.existsSync(path.join(repoRoot, rel));
}

test('main.js：单实例锁、窗口打开策略、安全 webPreferences', () => {
  const src = readRepoFile('main.js');
  assert.match(src, /requestSingleInstanceLock\s*\(/, 'main.js 必须调用 app.requestSingleInstanceLock()');
  assert.match(src, /setWindowOpenHandler\s*\(/, 'main.js 必须用 setWindowOpenHandler 拒绝新窗口');
  assert.match(src, /shell\.openExternal\s*\(/, 'main.js 外部链接必须走 shell.openExternal');
  assert.match(src, /contextIsolation\s*:\s*true/, 'contextIsolation 必须为 true');
  assert.match(src, /nodeIntegration\s*:\s*false/, 'nodeIntegration 必须为 false');
  assert.match(src, /sandbox\s*:\s*true/, 'sandbox 必须为 true');
});

test('自更新：主进程 / preload / 更新器 / 设置页四方接线齐全', () => {
  const main = readRepoFile('main.js');
  const pre = readRepoFile('preload.js');
  const settings = readRepoFile('renderer/pages/settings.js');
  const appjs = readRepoFile('renderer/app.js');
  for (const name of ['appUpdateStatus', 'appUpdateApply', 'selfUpdate']) {
    assert.ok(main.includes(name), `main.js 缺少自更新接线 ${name}`);
  }
  for (const name of ['appUpdateStatus', 'appUpdateApply']) {
    assert.match(pre, new RegExp(`\\b${name}\\s*:`), `preload 缺少 ${name}`);
    assert.ok(appjs.includes(`'${name === 'appUpdateStatus' ? 'check-update' : 'confirm-app-update'}'`), `app.js 缺少 ${name} 对应动作`);
  }
  assert.ok(settings.includes('退出并更新'), '设置页缺少「退出并更新」入口');
  assert.ok(exists('updater.js'), '缺少独立更新器 updater.js');
  assert.ok(exists('services/selfUpdate.js'), '缺少自更新检测模块');
  assert.match(readRepoFile('pack.ps1'), /updater\.js/, 'pack.ps1 未把更新器打进产物');
});

test('preload：新方法逐个出现在 §5 表里，且仍只暴露 window.pal（v3）', () => {
  const src = readRepoFile('preload.js');
  const added = ['update', 'remove', 'adopt', 'interfaces', 'pickFile'];
  const missing = added.filter((name) => !new RegExp(`\\b${name}\\s*:`).test(src));
  assert.deepEqual(missing, [], `preload.js 缺少这些新方法: ${missing.join(', ')}`);
  assert.match(src, /pickDirectory:\s*\(opts\)\s*=>/, 'pickDirectory 必须能收到 {title}');
  assert.match(src, /error\.output/, '失败的 reject 对象必须透传 output（UI 的「完整输出」区）');
  const exposed = [...src.matchAll(/exposeInMainWorld\s*\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual(exposed, ['pal'], 'preload 只能暴露 window.pal');
});

test('state.js：只做显示映射，不再归一化/改写记录字段（§4.1）', () => {
  const src = readRepoFile('renderer/state.js');
  assert.doesNotMatch(src, /export\s+function\s+normalizeInstance/, '状态归一化在 services/records.js，state.js 不许再有第二层');
  assert.doesNotMatch(src, /normalizeDefaultMode|DEFAULT_MODES/, '全局默认启动模式已删除（§4.3/§6.8：模式属于实例）');
  assert.doesNotMatch(src, /status\s*:\s*normalize\w*\(/, 'state.js 不许重写记录里的 status 字段');
  for (const name of ['statusView', 'statusLabel', 'restartLabel', 'pidView', 'healthConclusion']) {
    assert.match(src, new RegExp(`export\\s+(async\\s+)?function\\s+${name}\\b`), `state.js 应导出 ${name}`);
  }
});

test('main.js：IPC 表包含 v3 新命令；openPath/revealLogs 失败要抛不吞（§5）', () => {
  const src = readRepoFile('main.js');
  const missing = ['update', 'remove', 'adopt', 'interfaces', 'pickFile', 'book', 'bookConfirm'].filter(
    (name) => !new RegExp(`^\\s*${name},`, 'm').test(src)
  );
  assert.deepEqual(missing, [], `main.js 的 METHOD_TABLE 缺少: ${missing.join(', ')}`);
  assert.doesNotMatch(src, /return\s*\{\s*ok:\s*!error/, 'openPath/revealLogs 不许再把 shell 的错误静默翻成 {ok:false}');
  assert.match(src, /open-failed/, '打开失败要抛 PalCliError("open-failed")');
});

test('services/records.js 是唯一记录归一化点（main.js 只调它）', () => {
  const main = readRepoFile('main.js');
  assert.match(main, /records\.normalizeInstance/, 'main.js 应通过 records.normalizeInstance 归一化');
  const records = readRepoFile('services/records.js');
  for (const field of ['harnessVersion', 'lastError', 'lastExit', 'origin', 'launchMode', 'launchProfile']) {
    assert.match(records, new RegExp(`source\\.${field}\\b`), `records.js 必须在归一化里保留 ${field}（§4.1）`);
  }
});

test('preload + services：§5 全表的方法名都有实现', () => {
  const src = readRepoFile('preload.js');
  const serviceSrc = fs.existsSync(path.join(repoRoot, 'services'))
    ? fs
        .readdirSync(path.join(repoRoot, 'services'))
        .filter((f) => f.endsWith('.js'))
        .map((f) => fs.readFileSync(path.join(repoRoot, 'services', f), 'utf8'))
        .join('\n')
    : '';
  const joined = `${src}\n${serviceSrc}`;
  assert.match(joined, /exposeInMainWorld\s*\(\s*['"]pal['"]/, 'preload 必须 exposeInMainWorld("pal", ...)');
  const missing = PAL_METHODS.filter((name) => !new RegExp(`\\b${name}\\b`).test(joined));
  assert.deepEqual(missing, [], `preload/services 里缺少这些 pal 方法: ${missing.join(', ')}`);
});

test('任务书：preload/main/contract 同步，详情有区块，桌面端不暴露 advance/reset', () => {
  const main = readRepoFile('main.js');
  const pre = readRepoFile('preload.js');
  const pal = readRepoFile('services/pal.js');
  const detail = readRepoFile('renderer/detail.js');
  const app = readRepoFile('renderer/app.js');
  const contract = readRepoFile('CONTRACT.md');

  for (const name of ['book', 'bookConfirm']) {
    assert.match(pre, new RegExp(`\\b${name}\\s*:`), `preload 缺少 ${name}`);
    assert.match(main, new RegExp(`^\\s*${name},`, 'm'), `main METHOD_TABLE 缺少 ${name}`);
    assert.ok(contract.includes(`\`${name}(`), `CONTRACT §4 方法表缺少 ${name}()`);
  }
  assert.match(pre, /book:\s*\(name\)\s*=>\s*call\('book',\s*name\)/, 'book(name) 走白名单调用');
  assert.match(pre, /bookConfirm:\s*\(name,\s*stage,\s*opts\)\s*=>\s*call\('bookConfirm',\s*name,\s*stage,\s*opts\)/);

  // 主进程：从实例记录解析 root，再显式 --project 调 CLI；没有任务书翻成 exists:false
  assert.match(main, /async function book\(name\)\s*\{[\s\S]*?instanceRoot\(name\)[\s\S]*?pal\.book\(root\)/, 'book 必须经 instanceRoot 取安装根');
  assert.match(main, /没有任务书/);
  assert.match(main, /exists:\s*false/);
  assert.match(pal, /\['book',\s*'--project',\s*root,\s*'--json'\]/, 'book 必须显式 --project <root> --json');
  assert.match(pal, /'book',\s*'confirm',\s*stage,\s*'--project',\s*root/, 'confirm 必须走 pal book confirm <stage> --project <root>');
  assert.doesNotMatch(pal, /'book',\s*'advance'/, '桌面端不拼 advance');
  assert.doesNotMatch(pal, /'book',\s*'reset'/, '桌面端不拼 reset');

  // 渲染层：详情任务书区块、动作路由、无内联样式
  assert.match(detail, /data-region="detail-book"/);
  assert.match(detail, /data-testid="detail-book-empty"/);
  assert.ok(detail.includes('这个实例没有任务书'));
  assert.ok(detail.includes('人工确认当前步'));
  assert.ok(detail.includes('证据核实') && detail.includes('人工确认'));
  assert.doesNotMatch(detail, /\sstyle="/, '任务书区块不得出现内联 style');
  for (const action of ['detail-refresh-book', 'detail-book-confirm', 'confirm-book', 'detail-book-confirm-cancel']) {
    assert.match(app, new RegExp(`case '${action}':`), `app.js 缺少动作 ${action}`);
  }
  assert.match(app, /pal\.bookConfirm\(instanceRef\(instance\),\s*stageId\)/);
});

test('index.html：CSP 保持 default-src self，无 unsafe-eval', () => {
  const src = readRepoFile('renderer/index.html');
  assert.match(src, /Content-Security-Policy/i, 'index.html 必须有 CSP');
  assert.match(src, /default-src\s+'self'/, "CSP 必须包含 default-src 'self'");
  assert.doesNotMatch(src, /unsafe-eval/, 'CSP 不允许 unsafe-eval');
  assert.match(src, /script-src\s+'self'/, "CSP script-src 应为 'self'");
});

test('pages：五个分区各有 render(ctx)，与 CONTRACT §5 一致', () => {
  const pages = ['instances', 'packs', 'projects', 'hosts', 'settings'];
  const missingFiles = pages.filter((p) => !exists(`renderer/pages/${p}.js`));
  assert.deepEqual(missingFiles, [], `缺少页面模块: ${missingFiles.map((p) => `renderer/pages/${p}.js`).join(', ')}`);
  for (const p of pages) {
    const src = readRepoFile(`renderer/pages/${p}.js`);
    assert.match(src, /export\s+(async\s+)?function\s+render\b/, `renderer/pages/${p}.js 必须导出 render(ctx)`);
  }
});

test('整合包页有「从仓库装」触点，跳安装页预选 registry 来源', () => {
  const packs = readRepoFile('renderer/pages/packs.js');
  assert.match(packs, /action:\s*'install-from-registry'/, '整合包页工具条与空状态都要发 install-from-registry');
  assert.ok((packs.match(/install-from-registry/g) || []).length >= 2, '工具条与空状态各一个触点');

  const app = readRepoFile('renderer/app.js');
  assert.match(app, /case\s*'install-from-registry'/, 'app.js 必须处理 install-from-registry');
  assert.match(app, /sourceKind:\s*prefill\?\.sourceKind/, 'presetInstall 必须透传 sourceKind');
  assert.match(app, /registry:\s*prefill\?\.registry/, 'presetInstall 必须透传 registry');

  const flow = readRepoFile('renderer/installFlow.js');
  assert.match(flow, /value\.registry/, 'applyPrefill 必须接住 registry 字段');
});

test('详情启动区工作目录只对终端界面（surface=terminal）开放；桌面端只透传 surface', () => {
  const detail = readRepoFile('renderer/detail.js');
  assert.match(detail, /data-action="detail-start-dir"/, '详情要渲染工作目录输入框');
  assert.match(detail, /selectedItem\.surface === 'terminal'/, '工作目录只对终端界面开放');

  const app = readRepoFile('renderer/app.js');
  assert.match(app, /modal\.startDir = target\.value/, '输入要存进 modal.startDir');
  assert.match(app, /params\.dir = dir/, '启动时把工作目录透传给 pal.start');

  const pal = readRepoFile('services/pal.js');
  assert.match(pal, /optionValue\(opts, 'dir', '--dir'\)/, 'start 要把 dir 拼成 CLI 的 --dir');
});

test('呈现界面单一权威：桌面端不选模式、不认机制；start 必带 --on desktop；列表走 interfaces', () => {
  const app = readRepoFile('renderer/app.js');
  const detail = readRepoFile('renderer/detail.js');
  const helper = readRepoFile('renderer/components/interfaces.js');
  const pal = readRepoFile('services/pal.js');
  const main = readRepoFile('main.js');
  const preload = readRepoFile('preload.js');

  // 桌面端源码里不再有客户端能力 / 默认模式推导、旧命令、或对机制 kind 的判断
  for (const [name, src] of [
    ['renderer/app.js', app],
    ['renderer/detail.js', detail],
    ['renderer/components/interfaces.js', helper]
  ]) {
    assert.doesNotMatch(
      src,
      /desktopDefaultMode|desktopLaunchable|desktopStartMode|desktopUsable|--list-modes|pal\.modes\(/,
      `${name} 不应再出现旧的模式策略 / 命令`
    );
    assert.doesNotMatch(
      src,
      /kind\s*:\s*['"](?:foreground|server|app)['"]/,
      `${name} 不应判断宿主机制 kind`
    );
  }
  assert.ok(!fs.existsSync(path.join(repoRoot, 'renderer/components/desktopModes.js')), '旧桌面端模式策略模块应已删除');

  // 桌面端只发意图：start 一律 --on desktop；不指定界面就不带 --mode（由 CLI 选桌面默认）
  assert.match(pal, /'start',\s*name,\s*'--on',\s*'desktop'/, 'start 必带 --on desktop');
  assert.match(
    pal,
    /'interfaces',\s*requireName\(opts\.name, 'interfaces'\),\s*'--on',\s*'desktop',\s*'--json'/,
    '界面表走 interfaces --on desktop --json'
  );
  // 旧协议形状不再兜底：shapeInterfaces 要求 client === 'desktop'
  assert.match(pal, /data\.client !== 'desktop'/);
  assert.doesNotMatch(pal, /legacy|旧 CLI/);

  // IPC 面：interfaces（不是旧的 modes）
  assert.match(preload, /\binterfaces:\s*\(name\)\s*=>\s*call\('interfaces', name\)/);
  assert.doesNotMatch(preload, /\bmodes\s*:/);
  assert.match(main, /^\s*interfaces,\s*$/m);
});

test('更新是真·一键：运行中实例更新后按原启动方式/工作目录自动重启', () => {
  const app = readRepoFile('renderer/app.js');
  assert.match(app, /confirmUpdate\(\)/, '确认更新走 confirmUpdate');
  assert.match(app, /const wasRunning = isRunning\(instance\.status\)/, '更新前记住是否在运行');
  assert.match(app, /const resumeMode = String\(modal\.mode \|\| instance\.launchMode/, '记住原启动方式');
  assert.match(app, /const resumeDir = String\(modal\.startDir \|\| ''\)\.trim\(\)/, '记住工作目录');
  assert.match(app, /if \(wasRunning && !isRunning\(fresh\.status\)\)/, '仅原本运行的实例自动重启');
  assert.match(app, /pal\.start\(instanceRef\(fresh\), params\)/, '更新后调用 pal.start 重启');
  assert.match(app, /params\.mode = resumeMode/, '重启沿用原启动方式');
  assert.match(app, /params\.dir = resumeDir/, '重启沿用工作目录');

  const detail = readRepoFile('renderer/detail.js');
  assert.match(detail, /自动重启/, '确认弹层要说明会自动重启');
});

test('renderer 不直接使用 Node API（无 require/process 全局）', () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith('.js')) files.push(rel);
    }
  };
  if (exists('renderer')) walk('renderer');
  for (const rel of files) {
    const src = readRepoFile(rel);
    assert.doesNotMatch(src, /(^|[^.\w])require\s*\(\s*['"]/, `${rel} 不应在渲染进程 require()`);
    assert.doesNotMatch(src, /ipcRenderer/, `${rel} 不应直接使用 ipcRenderer（走 preload 白名单）`);
  }
});
