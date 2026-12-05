// 最小 CDP 客户端（Node 内置 WebSocket）。
// 只覆盖 gate 需要的能力：连浏览器/页面、evaluate、截图、等条件、键鼠/IME、窗口尺寸。
// 不引第三方依赖。

import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class CDPError extends Error {
  constructor(message, { method, code, data } = {}) {
    super(message);
    this.name = 'CDPError';
    this.method = method;
    this.code = code;
    this.data = data;
  }
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CDPError(message || `timeout after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function fetchJson(url, { timeout = 2000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new CDPError(`HTTP ${res.status} ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** 等 Chrome 的调试端口就绪，返回 /json/version 的 JSON。 */
export async function waitForDebugPort(port, { timeout = 30000, interval = 150 } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      return await fetchJson(`http://127.0.0.1:${port}/json/version`);
    } catch (err) {
      lastError = err;
      await sleep(interval);
    }
  }
  throw new CDPError(`调试端口 ${port} 在 ${timeout}ms 内未就绪: ${lastError?.message}`);
}

/** 列出当前调试端口上的目标（页面/worker/...）。 */
export async function listTargets(port) {
  const list = await fetchJson(`http://127.0.0.1:${port}/json/list`);
  return Array.isArray(list) ? list : [];
}

/** 等某个 page 目标出现。 */
export async function waitForPageTarget(port, { timeout = 30000, urlIncludes = '', predicate } = {}) {
  const deadline = Date.now() + timeout;
  let last = [];
  while (Date.now() < deadline) {
    try {
      const targets = await listTargets(port);
      last = targets;
      const match = targets.find(
        (t) =>
          t.type === 'page' &&
          !String(t.url || '').startsWith('devtools://') &&
          (urlIncludes ? String(t.url || '').includes(urlIncludes) : true) &&
          (predicate ? predicate(t) : true)
      );
      if (match) return match;
    } catch {
      /* 端口刚起，重试 */
    }
    await sleep(200);
  }
  throw new CDPError(
    `没等到页面目标${urlIncludes ? `（url 包含 ${urlIncludes}）` : ''}；现有目标: ${last
      .map((t) => `${t.type}:${t.url}`)
      .join(' | ') || '无'}`
  );
}

/** 连到浏览器级 endpoint（支持 Target.*，可 attach 每个页面）。 */
export async function attachBrowser(port, opts = {}) {
  const version = await waitForDebugPort(port, opts);
  if (!version.webSocketDebuggerUrl) throw new CDPError('调试端口没有 webSocketDebuggerUrl（是否被其它进程占用？）');
  return CDP.connect(version.webSocketDebuggerUrl, { label: 'browser', ...opts });
}

/** 连到某个页面的 endpoint（最简单，适合只测一个窗口）。 */
export async function attachPage(port, opts = {}) {
  const target = await waitForPageTarget(port, opts);
  if (!target.webSocketDebuggerUrl) throw new CDPError(`页面目标没有 webSocketDebuggerUrl: ${target.id}`);
  return CDP.connect(target.webSocketDebuggerUrl, { label: 'page', ...opts });
}

export class CDP {
  constructor(ws, { label = 'cdp', defaultTimeout = 15000 } = {}) {
    this.ws = ws;
    this.label = label;
    this.defaultTimeout = defaultTimeout;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.closed = false;
    this.lastError = null;
  }

  static connect(wsUrl, opts = {}) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        reject(new CDPError(`连接 CDP 超时: ${wsUrl}`));
      }, opts.timeout || 10000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        const cdp = new CDP(ws, opts);
        ws.addEventListener('message', (ev) => cdp.#onMessage(ev));
        ws.addEventListener('close', () => {
          cdp.closed = true;
          for (const { reject: rejectPending } of cdp.pending.values()) {
            rejectPending(new CDPError('CDP 连接已关闭'));
          }
          cdp.pending.clear();
        });
        ws.addEventListener('error', (ev) => {
          cdp.lastError = ev?.message || 'websocket error';
        });
        resolve(cdp);
      });
      ws.addEventListener('error', (ev) => {
        clearTimeout(timer);
        reject(new CDPError(`连接 CDP 失败: ${wsUrl} (${ev?.message || 'websocket error'})`));
      });
    });
  }

  #onMessage(ev) {
    let msg;
    try {
      msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
    } catch {
      return;
    }
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve, reject, method, timer } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(timer);
      if (msg.error) {
        reject(new CDPError(`${method}: ${msg.error.message}`, { method, code: msg.error.code, data: msg.error.data }));
      } else {
        resolve(msg.result);
      }
      return;
    }
    if (msg.method) this.#emit(msg.method, msg.params || {}, msg.sessionId);
  }

  #emit(method, params, sessionId) {
    for (const fn of this.handlers.get(method) || []) {
      try {
        fn(params, sessionId);
      } catch {
        /* 监听器异常不影响协议 */
      }
    }
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, new Set());
    this.handlers.get(method).add(fn);
    return () => this.handlers.get(method)?.delete(fn);
  }

  send(method, params = {}, { sessionId, timeoutMs = this.defaultTimeout } = {}) {
    if (this.closed) return Promise.reject(new CDPError(`CDP 已关闭，无法 ${method}`, { method }));
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CDPError(`${method} 超时 ${timeoutMs}ms`, { method }));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, method, timer });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new CDPError(`${method} 发送失败: ${err.message}`, { method }));
      }
    });
  }

  close() {
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }

  // ---------- 目标 ----------

  async targets() {
    const { targetInfos } = await this.send('Target.getTargets');
    return targetInfos;
  }

  async attachTo(targetId) {
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    return sessionId;
  }

  async attachPage({ urlIncludes = '', predicate } = {}) {
    const targets = await this.targets();
    const page = targets.find(
      (t) => t.type === 'page' && (urlIncludes ? String(t.url || '').includes(urlIncludes) : true) && (predicate ? predicate(t) : true)
    );
    if (!page) throw new CDPError(`没有匹配的页面目标: ${targets.map((t) => `${t.type}:${t.url}`).join(' | ')}`);
    return { targetId: page.targetId, sessionId: await this.attachTo(page.targetId), target: page };
  }

  // ---------- Runtime ----------

  async enable(sessionId) {
    await this.send('Runtime.enable', {}, { sessionId });
    await this.send('Page.enable', {}, { sessionId });
    await this.send('Log.enable', {}, { sessionId });
    return this;
  }

  /**
   * 页面内求值。表达式若是 Promise 会 await（awaitPromise）。
   * 抛异常时带页面堆栈。
   */
  async evaluate(expression, { sessionId, awaitPromise = true, returnByValue = true, userGesture = true, timeoutMs } = {}) {
    const res = await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise, returnByValue, userGesture },
      { sessionId, timeoutMs: timeoutMs ?? this.defaultTimeout }
    );
    if (res.exceptionDetails) {
      const detail =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        '页面求值异常';
      throw new CDPError(`evaluate 异常: ${detail}`, { method: 'Runtime.evaluate', data: res.exceptionDetails });
    }
    return res.result?.value;
  }

  /** 轮询页面表达式，直到为真；超时抛出带最后一次值/错误的异常。 */
  async waitFor(expression, { timeout = 10000, interval = 100, sessionId, label } = {}) {
    const deadline = Date.now() + timeout;
    let lastValue;
    let lastError;
    while (Date.now() < deadline) {
      try {
        lastValue = await this.evaluate(expression, { sessionId, timeoutMs: Math.min(5000, Math.max(1000, deadline - Date.now())) });
        if (lastValue) return lastValue;
      } catch (err) {
        lastError = err;
      }
      await sleep(interval);
    }
    throw new CDPError(
      `waitFor 超时 ${timeout}ms: ${label || expression}（最后值 ${JSON.stringify(lastValue)}${
        lastError ? `，最后错误 ${lastError.message}` : ''
      }）`
    );
  }

  /** 注入（每次文档加载前执行），用于捕获早期错误/CSP 违规。 */
  async addInitScript(source, { sessionId } = {}) {
    const { identifier } = await this.send('Page.addScriptToEvaluateOnNewDocument', { source }, { sessionId });
    return identifier;
  }

  async reload({ sessionId, ignoreCache = true, waitLoaded = 20000 } = {}) {
    await this.send('Page.reload', { ignoreCache }, { sessionId });
    await this.waitFor('document.readyState === "complete"', { timeout: waitLoaded, sessionId, label: '页面 reload 完成' });
  }

  async navigate(url, { sessionId } = {}) {
    await this.send('Page.navigate', { url }, { sessionId });
  }

  // ---------- 截图 ----------

  async screenshot({ path: file, format = 'png', quality, clip, fromSurface = true, sessionId } = {}) {
    const params = { format, fromSurface };
    if (quality !== undefined) params.quality = quality;
    if (clip) params.clip = clip;
    const { data } = await this.send('Page.captureScreenshot', params, { sessionId, timeoutMs: 20000 });
    const buf = Buffer.from(data, 'base64');
    if (file) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buf);
    }
    return buf;
  }

  // ---------- 输入 ----------

  async dispatchKey({
    type,
    key,
    code = key,
    text,
    windowsVirtualKeyCode,
    nativeVirtualKeyCode,
    modifiers = 0,
    unmodifiedText,
    sessionId
  }) {
    const params = {
      type,
      key,
      code,
      windowsVirtualKeyCode: windowsVirtualKeyCode ?? keyCode(key),
      nativeVirtualKeyCode: nativeVirtualKeyCode ?? windowsVirtualKeyCode ?? keyCode(key),
      modifiers
    };
    if (text !== undefined) params.text = text;
    if (unmodifiedText !== undefined) params.unmodifiedText = unmodifiedText;
    return this.send('Input.dispatchKeyEvent', params, { sessionId });
  }

  /** 按一次键（down+up）。 */
  async pressKey(key, { sessionId, modifiers = 0 } = {}) {
    const code = keyCode(key);
    const text = key.length === 1 ? key : undefined;
    await this.dispatchKey({ type: 'keyDown', key, code: key, text, windowsVirtualKeyCode: code, modifiers, sessionId });
    await this.dispatchKey({ type: 'keyUp', key, code: key, windowsVirtualKeyCode: code, modifiers, sessionId });
  }

  async insertText(text, { sessionId } = {}) {
    await this.send('Input.insertText', { text }, { sessionId });
  }

  async imeSetComposition({ text, selectionStart, selectionEnd, replacementStart = 0, replacementEnd = 0, sessionId }) {
    await this.send(
      'Input.imeSetComposition',
      { text, selectionStart, selectionEnd, replacementStart, replacementEnd },
      { sessionId }
    );
  }

  async mouseMove(x, y, { sessionId } = {}) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, { sessionId });
  }

  async mouseClick(x, y, { button = 'left', clickCount = 1, sessionId } = {}) {
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount }, { sessionId });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount }, { sessionId });
  }

  /** 点击页面内元素中心；元素不存在则抛错。返回 {x,y}。 */
  async clickElement(selector, { sessionId } = {}) {
    const rect = await this.evaluate(
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return { x: 0, y: 0, w: 0, h: 0 };
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
      })()`,
      { sessionId }
    );
    if (!rect) throw new CDPError(`点击失败，找不到元素: ${selector}`);
    if (rect.w === 0 || rect.h === 0) throw new CDPError(`点击失败，元素不可见: ${selector}`);
    await this.mouseClick(rect.x, rect.y, { sessionId });
    return rect;
  }

  /** 真实窗口尺寸（Electron 支持 Browser.*；失败抛错）。 */
  async setWindowSize(targetId, width, height) {
    const { windowId } = await this.send('Browser.getWindowForTarget', { targetId });
    await this.send('Browser.setWindowBounds', { windowId, bounds: { width, height, windowState: 'normal' } });
    return windowId;
  }

  /** 模拟视口（Emulation domain，页面内 CSS 宽度立刻变化）。 */
  async setViewport(width, height, { sessionId, deviceScaleFactor = 1, mobile = false } = {}) {
    await this.send(
      'Emulation.setDeviceMetricsOverride',
      { width, height, deviceScaleFactor, mobile },
      { sessionId }
    );
  }

  async clearViewport({ sessionId } = {}) {
    await this.send('Emulation.clearDeviceMetricsOverride', {}, { sessionId });
  }
}

function keyCode(key) {
  const map = {
    Tab: 9,
    Enter: 13,
    Escape: 27,
    Backspace: 8,
    Delete: 46,
    ArrowLeft: 37,
    ArrowUp: 38,
    ArrowRight: 39,
    ArrowDown: 40,
    Home: 36,
    End: 35,
    PageUp: 33,
    PageDown: 34,
    Space: 32,
    ' ': 32
  };
  if (map[key]) return map[key];
  if (key.length === 1) return key.toUpperCase().charCodeAt(0);
  return 0;
}

export const _test = { keyCode, withTimeout };
