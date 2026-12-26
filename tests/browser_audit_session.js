const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');

const ROOT = path.resolve(__dirname, '..');

function findBrowser() {
  return [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  ].find(file => fs.existsSync(file));
}

async function withBrowserAudit(out, run, sources = new Map()) {
  const browser = findBrowser();
  if (!browser) throw new Error('未找到 Edge 或 Chrome');
  fs.mkdirSync(out, { recursive: true });
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  const types = {
    '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.png': 'image/png', '.svg': 'image/svg+xml'
  };
  const server = http.createServer((req, res) => {
    const relative = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname).replace(/^\/+/, '');
    // Historical source files can be served from memory on the same loopback origin.
    if (sources.has(relative)) {
      res.writeHead(200, {
        'Content-Type': types[path.extname(relative)] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      res.end(sources.get(relative));
      return;
    }
    // Never fall back to the current plugins while running an older web client.
    const base = sources.get('@webRoot') || ROOT;
    const file = path.resolve(base, relative || 'index.html');
    if (!file.startsWith(base + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': types[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    const stream = fs.createReadStream(file);
    res.on('close', () => stream.destroy());
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });

  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    // Each stage gets a new process, retaining only this fixture's profile and origin.
    let result;
    for (const stage of Array.isArray(run) ? run : [run]) {
      result = await runBrowserProcess(browser, profile, server, stage);
    }
    return result;
  } finally {
    server.close();
    if (path.dirname(profile) === path.resolve(out)) {
      await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    }
  }
}

async function runBrowserProcess(browser, profile, server, run) {
  let proc, ws, exited, send;
  const pending = new Map();
  try {
    fs.rmSync(path.join(profile,'DevToolsActivePort'), {force:true});
    proc = spawn(browser, [
      '--headless=new', '--disable-gpu', '--disable-extensions', '--disable-background-networking',
      '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
      '--user-data-dir=' + profile, 'about:blank'
    ], { windowsHide: true, stdio: 'ignore' });
    exited = once(proc, 'exit').then(() => true, () => true);

    let endpoint;
    for (let i = 0; i < 100 && !endpoint; i++) {
      try {
        const [port, route] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
        if (port && route) endpoint = `ws://127.0.0.1:${port}${route}`;
      } catch (_) {}
      if (!endpoint) await delay(100);
    }
    if (!endpoint) throw new Error('浏览器未打开 CDP 端口');
    ws = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    const listeners = new Map();
    const pageErrors = [];
    let seq = 0;
    let sessionId;
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      const request = pending.get(message.id);
      if (request) {
        pending.delete(message.id);
        clearTimeout(request.timer);
        if (message.error) request.reject(new Error(message.error.message));
        else request.resolve(message.result);
      } else if (message.sessionId === sessionId) {
        listeners.get(message.method)?.forEach(listener => listener(message.params));
      }
    });
    send = (method, params, session, timeout = 20000) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('CDP timeout: ' + method));
      }, timeout);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params, sessionId: session }));
    });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
    const cdp = (method, params = {}) => send(method, params, sessionId);
    const on = (method, listener) => {
      if (!listeners.has(method)) listeners.set(method, new Set());
      listeners.get(method).add(listener);
      return () => listeners.get(method).delete(listener);
    };
    on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      pageErrors.push(exceptionDetails.exception?.description || exceptionDetails.text || 'Unknown exception');
    });
    const evaluate = async expression => {
      const reply = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description || reply.exceptionDetails.text);
      return reply.result?.value;
    };
    await cdp('Page.enable');
    await cdp('Runtime.enable');
    return await run({ cdp, evaluate, on, pageErrors, baseUrl: `http://127.0.0.1:${server.address().port}` });
  } finally {
    if (send && ws.readyState === WebSocket.OPEN) {
      await Promise.race([send('Browser.close', {}, undefined, 1500).catch(() => {}), exited]);
    }
    if (ws && ws.readyState < WebSocket.CLOSING) ws.close();
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error('浏览器已关闭'));
    }
    if (exited && !await Promise.race([exited, delay(3000, false, { ref: false })])) {
      proc.kill();
      await Promise.race([exited, delay(1500, false, { ref: false })]);
    }
  }
}

module.exports = { withBrowserAudit };
