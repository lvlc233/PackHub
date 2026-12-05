// 打包产物自测：把 dist\PAL-win32-x64 复制到临时目录，用独立的
// PACKHUB_HOME + --user-data-dir 启动 PAL.exe（不碰本机数据、不受已有实例的单实例锁影响），
// 用 CDP 断言页面标题，最后关闭进程并清理。不联网。
//
// 用法：node build/verify-pack.mjs [dist 目录] [期望标题]
//   默认 dist\PAL-win32-x64 与 "PAL"。
// 退出码 0 = 通过；1 = 失败（打印原因）。

import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';

const source = path.resolve(process.argv[2] ?? 'dist/PAL-win32-x64');
const expectTitle = process.argv[3] ?? 'PAL';
let port = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function fail(message) {
  console.error(`FAIL ${message}`);
  process.exit(1);
}

if (!existsSync(path.join(source, 'PAL.exe'))) {
  fail(`找不到 ${path.join(source, 'PAL.exe')}，先 npm run pack`);
}

const work = mkdtempSync(path.join(tmpdir(), 'pal-pack-'));
const appDir = path.join(work, 'PAL-win32-x64');
const home = path.join(work, 'home');
const userData = path.join(work, 'user-data');
mkdirSync(home, { recursive: true });
mkdirSync(userData, { recursive: true });
const exe = path.join(appDir, 'PAL.exe');
let child = null;
let closed = false;

function killTree() {
  if (!child || child.exitCode !== null) return;
  spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
}

async function cdpJson(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error(`应用提前退出（exit ${child.exitCode}）`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(`等待 ${url} 超时${lastError ? `：${lastError.message}` : ''}`);
}

function evaluate(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error('CDP 求值超时'));
    }, 10000);
    ws.onopen = () => ws.send(JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: { expression, returnByValue: true }
    }));
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result?.result?.value);
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('CDP WebSocket 连接失败'));
    };
  });
}

async function closeApp() {
  if (closed) return;
  closed = true;
  try {
    const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
    if (version.webSocketDebuggerUrl) {
      await new Promise((resolve) => {
        const ws = new WebSocket(version.webSocketDebuggerUrl);
        const timer = setTimeout(() => {
          try { ws.close(); } catch {}
          resolve();
        }, 3000);
        ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
        ws.onmessage = () => { clearTimeout(timer); try { ws.close(); } catch {} resolve(); };
        ws.onerror = () => { clearTimeout(timer); resolve(); };
      });
    }
  } catch {}
  const deadline = Date.now() + 5000;
  while (child && child.exitCode === null && Date.now() < deadline) await sleep(100);
  killTree();
}

try {
  console.log(`copy ${source} -> ${appDir}`);
  cpSync(source, appDir, { recursive: true });
  port = await freePort();
  // 有些开发环境（含 Electron 自带 node 的宿主）会设 ELECTRON_RUN_AS_NODE=1；
  // 那会让 PAL.exe 当 node 解释器跑而不是启动窗口。测产品行为时必须清掉。
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.PACKHUB_HOME = home; // 临时数据目录：不读本机实例，不写用户数据
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userData}`, // 独立 userData：不受本机已有实例的单实例锁影响
    '--no-first-run',
    '--disable-background-networking',
  ];
  child = spawn(exe, args, { cwd: appDir, stdio: 'ignore', env });

  const targets = await cdpJson(`http://127.0.0.1:${port}/json/list`, 30000);
  const page = targets.find((t) => t.type === 'page');
  if (!page) fail('CDP 里没有页面目标');
  if (!page.webSocketDebuggerUrl) fail('页面目标没有 webSocketDebuggerUrl');

  let title = '';
  let lastError = null;
  for (let i = 0; i < 40; i++) {
    try {
      title = await evaluate(page.webSocketDebuggerUrl, 'document.title');
      if (title) break;
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  if (!title) fail(`读不到页面标题${lastError ? `：${lastError.message}` : ''}`);
  if (!title.includes(expectTitle)) fail(`页面标题是 "${title}"，期望包含 "${expectTitle}"`);

  console.log(`PASS exe 从临时目录启动，页面标题：${title}`);
  await closeApp();
  rmSync(work, { recursive: true, force: true });
  process.exit(0);
} catch (error) {
  console.error(`FAIL ${error.message}`);
  try { await closeApp(); } catch {}
  console.error(`临时目录保留：${work}`);
  process.exit(1);
}
