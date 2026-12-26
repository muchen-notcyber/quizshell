'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function readRoot(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function httpRequest(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const bodyBuf = opts.body != null
      ? (Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(String(opts.body), 'utf8'))
      : null;
    const headers = Object.assign({}, opts.headers || {});
    if (bodyBuf && !headers['Content-Length']) {
      headers['Content-Length'] = String(bodyBuf.length);
    }
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: opts.method || 'GET',
      headers
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (_) {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function waitForServer(port, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await httpRequest(`http://127.0.0.1:${port}/api/admin/stats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      if (r.status) return;
    } catch (_) {}
    await new Promise(r => setTimeout(r, 60));
  }
  throw new Error('Server did not start in time on port ' + port);
}

function createMemoryIndexedDB() {
  const dbs = new Map();
  const makeReq = (fn) => {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => {
      try {
        fn(req);
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      } catch (e) {
        req.error = e;
        if (typeof req.onerror === 'function') req.onerror({ target: req });
      }
    });
    return req;
  };
  return {
    _dbs: dbs,
    open(name) {
      return makeReq((req) => {
        let dbRec = dbs.get(name);
        const needUpgrade = !dbRec;
        if (!dbRec) {
          dbRec = { stores: new Map() };
          dbs.set(name, dbRec);
        }
        const dbApi = {
          objectStoreNames: { contains: (s) => dbRec.stores.has(s) },
          createObjectStore: (s, opts) => {
            if (!dbRec.stores.has(s)) {
              dbRec.stores.set(s, { keyPath: opts && opts.keyPath, data: new Map() });
            }
            return {};
          },
          transaction(storeNames) {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            const tx = { oncomplete: null, onerror: null, onabort: null, abort() {} };
            let pendingOps = 0;
            const maybeDone = () => {
              queueMicrotask(() => {
                if (pendingOps === 0 && typeof tx.oncomplete === 'function') tx.oncomplete();
              });
            };
            queueMicrotask(() => { if (pendingOps === 0 && typeof tx.oncomplete === 'function') tx.oncomplete(); });
            tx.objectStore = (sName) => {
              if (!names.includes(sName) && !dbRec.stores.has(sName)) {
                throw new Error('Unknown store: ' + sName);
              }
              const st = dbRec.stores.get(sName) || (() => {
                const created = { keyPath: null, data: new Map() };
                dbRec.stores.set(sName, created);
                return created;
              })();
              const wrap = (op) => {
                pendingOps++;
                return makeReq((r) => {
                  try {
                    r.result = op();
                  } finally {
                    pendingOps--;
                    maybeDone();
                  }
                });
              };
              return {
                get: (k) => wrap(() => st.data.get(k)),
                getAll: () => wrap(() => Array.from(st.data.values())),
                openCursor: () => wrap(() => null),
                put: (v, k) => wrap(() => {
                  const key = st.keyPath ? v[st.keyPath] : k;
                  st.data.set(key, v);
                  return key;
                }),
                delete: (k) => wrap(() => { st.data.delete(k); })
              };
            };
            return tx;
          },
          close() {}
        };
        req.result = dbApi;
        if (needUpgrade && typeof req.onupgradeneeded === 'function') {
          req.onupgradeneeded({ target: req });
        }
      });
    }
  };
}

function makeDomElement(id = '', tagName = 'DIV', domMap = null) {
  const listeners = {};
  const attrs = new Map();
  const el = {
    id,
    tagName: String(tagName || 'DIV').toUpperCase(),
    dataset: {},
    style: { display: '', width: '', height: '', setProperty() {} },
    _classes: new Set(),
    className: '',
    classList: {
      add(...a) { a.forEach(c => el._classes.add(c)); el.className = [...el._classes].join(' '); },
      remove(...a) { a.forEach(c => el._classes.delete(c)); el.className = [...el._classes].join(' '); },
      toggle(c, f) {
        const on = f !== undefined ? !!f : !el._classes.has(c);
        if (on) el._classes.add(c); else el._classes.delete(c);
        el.className = [...el._classes].join(' ');
        return on;
      },
      contains(c) { return el._classes.has(c); }
    },
    children: [],
    childNodes: [],
    parentElement: null,
    _html: '',
    value: '',
    disabled: false,
    textContent: '',
    scrollTop: 0,
    scrollHeight: 200,
    clientHeight: 150,
    clientWidth: 400,
    get innerHTML() {
      if (!el.children.length) return el._html;
      return (el._html || '') + el.children.map(c => {
        if (!c) return '';
        const t = String(c.tagName || 'DIV').toLowerCase();
        const idAttr = c.id ? ` id="${c.id}"` : '';
        const clsAttr = c.className ? ` class="${c.className}"` : '';
        return `<${t}${idAttr}${clsAttr}>${c.innerHTML || c.textContent || ''}</${t}>`;
      }).join('');
    },
    set innerHTML(v) {
      el.children.length = 0;
      el._html = String(v == null ? '' : v);
    },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    removeEventListener(ev, fn) {
      if (!listeners[ev]) return;
      listeners[ev] = listeners[ev].filter(f => f !== fn);
    },
    dispatchEvent(evObj) {
      const t = evObj && evObj.type;
      (listeners[t] || []).forEach(fn => fn(evObj));
    },
    click() {
      (listeners.click || []).forEach(fn => fn({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} }));
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') { el.id = String(v); if (domMap) domMap.set(el.id, el); }
      if (k === 'class') el.className = String(v);
      if (k.startsWith('data-')) {
        const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        el.dataset[dk] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(c) {
      if (!c) return c;
      if (c._fragChildren) {
        c._fragChildren.forEach(x => el.appendChild(x));
      } else {
        c.parentElement = el;
        el.children.push(c);
        el.childNodes.push(c);
      }
      return c;
    },
    insertBefore(c) { return el.appendChild(c); },
    remove() {},
    removeChild() {},
    scrollIntoView() {},
    focus() {},
    closest() { return null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; },
    getContext() {
      return {
        setTransform() {}, clearRect() {}, scale() {}, save() {}, restore() {},
        beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, stroke() {}, arc() {}, fill() {}
      };
    },
    querySelector(sel) {
      if (sel && sel.startsWith('#')) {
        const targetId = sel.slice(1);
        const stack = [...el.children];
        while (stack.length) {
          const cur = stack.shift();
          if (cur.id === targetId) return cur;
          if (Array.isArray(cur.children)) stack.push(...cur.children);
        }
        if (domMap && (el._html.includes(`id="${targetId}"`) || el._html.includes(`id='${targetId}'`))) {
          if (!domMap.has(targetId)) makeDomElement(targetId, 'DIV', domMap);
          return domMap.get(targetId);
        }
        return null;
      }
      if (sel && sel.startsWith('.')) {
        const cls = sel.slice(1);
        const stack = [...el.children];
        while (stack.length) {
          const cur = stack.shift();
          if (String(cur.className || '').split(/\s+/).includes(cls)) return cur;
          if (Array.isArray(cur.children)) stack.push(...cur.children);
        }
      }
      return null;
    },
    querySelectorAll() { return []; }
  };
  if (id && domMap) domMap.set(id, el);
  return el;
}

function createAppSandbox(opts = {}) {
  const domMap = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const lsData = Object.assign({}, opts.initialLs || {});
  const idb = opts.idb || createMemoryIndexedDB();

  const localStorageMock = {
    get length() { return Object.keys(lsData).length; },
    key(i) { return Object.keys(lsData)[i] ?? null; },
    getItem(k) { return Object.prototype.hasOwnProperty.call(lsData, k) ? lsData[k] : null; },
    setItem(k, v) { lsData[k] = String(v); },
    removeItem(k) { delete lsData[k]; },
    _raw: lsData
  };

  const getEl = (id) => {
    if (!domMap.has(id)) makeDomElement(id, 'DIV', domMap);
    return domMap.get(id);
  };

  const ctx = {
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    Promise, Map, Set, Array, Object, String, Number, Boolean,
    JSON, Math, Date, RegExp, Error, TypeError, URL, Uint8Array, DataView, ArrayBuffer,
    TextDecoder, TextEncoder, AbortController,
    btoa: s => Buffer.from(String(s), 'binary').toString('base64'),
    atob: s => Buffer.from(String(s), 'base64').toString('binary'),
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    indexedDB: idb,
    localStorage: localStorageMock,
    navigator: Object.assign({ userAgent: 'node-test', maxTouchPoints: 5, hardwareConcurrency: 4, platform: 'Win32' }, opts.navigator || {}),
    location: opts.location || { protocol: 'http:', hostname: 'localhost', host: 'localhost:8000', origin: 'http://localhost:8000', search: '', hash: '', href: 'http://localhost:8000/index.html' },
    QUESTION_BANKS: opts.banks || [],
    fetch: opts.fetch || (async () => ({ ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '{}' })),
    requestAnimationFrame: fn => fn(),
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ display: 'none', paddingTop: '0px', paddingBottom: '0px' }),
    screen: { width: 1080, height: 1920, colorDepth: 24 },
    devicePixelRatio: 2,
    DOMParser: opts.DOMParser,
    document: {
      readyState: 'complete',
      title: '尘的题库',
      head: getEl('head'),
      documentElement: getEl('html'),
      body: getEl('body'),
      scrollingElement: getEl('html'),
      visibilityState: 'visible',
      hidden: false,
      activeElement: null,
      getElementById: getEl,
      querySelector: sel => (sel === '.card-main-col' ? getEl('card-main-col') : makeDomElement('', 'DIV', domMap)),
      querySelectorAll: () => [],
      addEventListener(ev, fn) { (docListeners.get(ev) || docListeners.set(ev, []).get(ev)).push(fn); },
      removeEventListener() {},
      dispatchEvent(ev) { (docListeners.get(ev && ev.type) || []).forEach(fn => fn(ev)); },
      createElement(tag) { return makeDomElement('', tag, domMap); },
      createDocumentFragment() {
        return { _fragChildren: [], appendChild(c) { this._fragChildren.push(c); } };
      }
    },
    getEl,
    _docListeners: docListeners,
    _winListeners: winListeners
  };
  ctx.window = ctx;
  ctx.window.addEventListener = (ev, fn) => {
    if (!winListeners.has(ev)) winListeners.set(ev, []);
    winListeners.get(ev).push(fn);
  };
  ctx.window.removeEventListener = () => {};
  ctx.window.dispatchEvent = (ev) => {
    (winListeners.get(ev && ev.type) || []).forEach(fn => fn(ev));
    return true;
  };
  ctx.window.scrollTo = () => {};
  ctx.window.scrollBy = () => {};
  ctx.window.getSelection = () => ({ toString: () => '', removeAllRanges() {} });
  vm.createContext(ctx);
  return ctx;
}

test('1. DOM 与 XSS 防护：formatRichText/formatQuestionStem、displayKey', () => {
  // 提供可控 Mock DOMParser 以触发 serializeNode 真实序列化路径
  class MockDOMParser {
    parseFromString() {
      const textNode = { nodeType: 3, nodeValue: '____', textContent: '____' };
      const spanAttrs = [
        { name: 'title', value: 'x>y' },
        { name: 'onerror', value: 'alert(1)' }
      ];
      const attrMap = new Map(spanAttrs.map(a => [a.name, a.value]));
      const spanNode = {
        nodeType: 1,
        tagName: 'SPAN',
        childNodes: [textNode],
        get firstChild() { return this.childNodes[0] || null; },
        get attributes() {
          return Array.from(attrMap.entries()).map(([name, value]) => ({ name, value }));
        },
        setAttribute(k, v) { attrMap.set(k, String(v)); },
        removeAttribute(k) { attrMap.delete(k); },
        remove() {},
        replaceWith() {}
      };
      return {
        body: {
          nodeType: 1,
          tagName: 'BODY',
          childNodes: [spanNode],
          appendChild() {}
        },
        createDocumentFragment() { return { childNodes: [], appendChild() {} }; }
      };
    }
  }

  const banks = [
    {
      id: 'bank_xss',
      name: 'XSS回归测试库',
      chapters: [{ id: 'ch1', title: '第一章', sections: [] }],
      questions: [
        {
          id: 'qx1',
          chapterId: 'ch1',
          type: 'single',
          question: '<p>题干测试</p>',
          options: [
            { key: 'A"><img src=x onerror=alert(1)>', text: '选项A文本' },
            { key: 'B', text: '选项B文本' }
          ],
          answer: 'B',
          analysis: '解析'
        }
      ]
    }
  ];
  const ctx = createAppSandbox({ banks, DOMParser: MockDOMParser });
  vm.runInContext(readRoot('fsrs_engine.js'), ctx);
  vm.runInContext(readRoot('app.js'), ctx);
  const app = vm.runInContext('new QuizApp()', ctx);

  // 1a. formatRichText 通过 DOMParser 分支将属性值内 '>' 转义为 &gt; 并剥离 onerror
  const richOut = app.formatRichText('<span title="x>y" onerror="alert(1)">____</span>');
  assert.ok(richOut.includes('title="x&gt;y"'), `attribute > must escape to &gt;, got: ${richOut}`);
  assert.strictEqual(richOut.includes('onerror'), false, 'event handler attribute must be stripped');

  // 1b. formatQuestionStem 跳过带引号内 '>' 的属性，不破坏标签
  const stemOut = app.formatQuestionStem('<span title="1>2">____</span>');
  assert.strictEqual(stemOut, '<span title="x&gt;y"><span class="cloze-blank">____</span></span>');

  // 1c. renderCurrentQuestion & renderExamQuestion 转义恶意选项键 displayKey
  app.renderCurrentQuestion();
  const qOptHtml = app.dom.optionsList.innerHTML;
  assert.ok(qOptHtml.toLowerCase().includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'), 'practice option key must be HTML escaped');
  assert.strictEqual(/><img\b/i.test(qOptHtml), false, 'raw practice XSS tag must not exist');

  app.examConfig = { scope: 'bank', count: 'all', durationMin: 10 };
  app.startExam();
  app.renderExamQuestion();
  const examOptHtml = app.dom.examOptionsList.innerHTML;
  assert.ok(examOptHtml.toLowerCase().includes('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;'), 'exam option key must be HTML escaped');
  assert.strictEqual(/><img\b/i.test(examOptHtml), false, 'raw exam XSS tag must not exist');
  app.stopExamTimer();
});

test('2. 激活服务端 activation_server.js P0/P1 安全与容错矩阵', async (t) => {
  await t.test('2A. 损坏 data.json（非 ENOENT）启动即非零退出且绝不覆写原文件', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs_srv_corrupt_'));
    try {
      const dataFile = path.join(tmpDir, 'data.json');
      fs.writeFileSync(dataFile, '{broken-json', 'utf8');
      const port = await getFreePort();
      const res = spawnSync(
        process.execPath,
        [path.join(ROOT, 'tools', 'activation_server.js'), '--port', String(port), '--data', tmpDir, '--token', 'tok-corrupt'],
        { cwd: ROOT, encoding: 'utf8', timeout: 8000 }
      );
      assert.notStrictEqual(res.status, 0, '损坏数据库文件必须拒绝启动并非零退出');
      assert.strictEqual(fs.readFileSync(dataFile, 'utf8'), '{broken-json', '损坏文件绝不可被空白库覆盖');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('2B. OPTIONS 204/空体、非对象JSON 400、禁代理忽略XFF限流、unbind清过期、AI 5xx退额', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs_srv_matrix_'));
    let upstreamSrv = null;
    let proc = null;
    try {
      const expiredCodeRaw = 'QZEXP-11111-22222';
      const expiredNorm = expiredCodeRaw.replace(/[^A-Z0-9]/g, '').toUpperCase();
      const expiredHash = crypto.createHash('sha256').update(expiredNorm).digest('hex');
      const initDb = {
        version: 1,
        codes: {
          [expiredHash]: {
            codeHash: expiredHash,
            batch: 'exp-batch',
            note: 'expired-bound',
            createdAt: Date.now() - 200000,
            expiresAt: Date.now() - 10000,
            usedAt: Date.now() - 100000,
            usedBy: 'DEV_OLD_EXP'
          }
        },
        sync: {}
      };
      fs.writeFileSync(path.join(tmpDir, 'data.json'), JSON.stringify(initDb), 'utf8');

      // 模拟上游 AI 接口始终返回 HTTP 500
      upstreamSrv = http.createServer((req, res) => {
        req.resume();
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'upstream_500' }));
      });
      await new Promise(resolve => upstreamSrv.listen(0, '127.0.0.1', resolve));
      const upPort = upstreamSrv.address().port;
      const port = await getFreePort();
      const token = 'adm-deep-tok-2026';

      proc = spawn(
        process.execPath,
        [
          path.join(ROOT, 'tools', 'activation_server.js'),
          '--port', String(port),
          '--data', tmpDir,
          '--token', token,
          '--ai-url', `http://127.0.0.1:${upPort}/v1/chat/completions`,
          '--ai-key', 'sk-test-up',
          '--ai-quota', '3'
        ],
        { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      await waitForServer(port);
      const base = `http://127.0.0.1:${port}`;

      // 1) OPTIONS 返回 204 且响应体完全为空
      const optRes = await httpRequest(`${base}/api/verify`, { method: 'OPTIONS' });
      assert.strictEqual(optRes.status, 204);
      assert.strictEqual(optRes.text, '', 'OPTIONS 预检必须为空响应体');

      // 2) 非 plain object JSON ('null', '[1,2]') 返回 400
      const nullRes = await httpRequest(`${base}/api/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'null'
      });
      assert.strictEqual(nullRes.status, 400);
      assert.strictEqual(nullRes.json.error, 'invalid_json_object');

      const arrRes = await httpRequest(`${base}/api/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '[1,2]'
      });
      assert.strictEqual(arrRes.status, 400);
      assert.strictEqual(arrRes.json.error, 'invalid_json_object');

      // 3) unbind 清除已过期 code 的 expiresAt，使其可重新激活
      const unbindRes = await httpRequest(`${base}/api/admin/unbind`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
        body: JSON.stringify({ codeHash: expiredHash })
      });
      assert.strictEqual(unbindRes.status, 200);
      assert.strictEqual(unbindRes.json.ok, true);

      const listRes = await httpRequest(`${base}/api/admin/list`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
        body: '{}'
      });
      const recAfterUnbind = listRes.json.codes.find(c => c.codeHash === expiredHash);
      assert.ok(recAfterUnbind, '解绑后的记录应在 admin/list 中存在');
      assert.strictEqual(Boolean(recAfterUnbind.expiresAt), false, 'unbind 必须清除已过期的 expiresAt');

      // 4) 用刚解绑恢复的激活码激活并请求 /api/ai/chat 撞上游 500 -> 配额必须退回为 3
      const actRes = await httpRequest(`${base}/api/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codeHash: expiredHash, deviceId: 'DEV_AI_REFUND_1' })
      });
      assert.strictEqual(actRes.status, 200);
      assert.strictEqual(actRes.json.ok, true);

      const aiRes = await httpRequest(`${base}/api/ai/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Sync-Code-Hash': expiredHash,
          'X-Device-Id': 'DEV_AI_REFUND_1'
        },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], stream: false })
      });
      assert.strictEqual(aiRes.status, 500);
      assert.strictEqual(aiRes.headers['x-ai-quota-remaining'], '3', '上游 5xx 时必须退回本次扣减的 AI 配额');

      // 5) 未传 --trust-proxy 时伪造不同 X-Forwarded-For 仍归属 127.0.0.1 并触发管理员鉴权 429 限流
      let hit429 = false;
      for (let i = 0; i < 15; i++) {
        const badAdm = await httpRequest(`${base}/api/admin/stats`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Admin-Token': 'wrong-token-' + i,
            'X-Forwarded-For': `10.0.${Math.floor(i / 2)}.${i + 10}`
          },
          body: '{}'
        });
        if (badAdm.status === 429) {
          hit429 = true;
          break;
        }
      }
      assert.strictEqual(hit429, true, '未启用 --trust-proxy 时伪造不同 X-Forwarded-For 不得绕过限流');
    } finally {
      if (proc) {
        try { proc.kill('SIGTERM'); } catch (_) {}
      }
      if (upstreamSrv) {
        if (typeof upstreamSrv.closeAllConnections === 'function') upstreamSrv.closeAllConnections();
        await new Promise(resolve => upstreamSrv.close(() => resolve()));
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

test('3. 客户端 activation.js：公网禁用后门、getDeviceId 不写IDB、时钟回拨容差与 Fail-Closed', async () => {
  const configuredCode = readRoot('activation.js').replace("var ACT_DEFAULT_BASE = '';", "var ACT_DEFAULT_BASE = 'https://act.example.com';");

  // 3a. 公网 origin 下禁止 ?noact 与 quiz_act_dev_json，且 getDeviceId 不把临时 UUID 写入 IDB
  const idb1 = createMemoryIndexedDB();
  const seenUrls = [];
  const ctxPub = createAppSandbox({
    idb: idb1,
    location: { protocol: 'https:', hostname: 'quiz.example.com', host: 'quiz.example.com', origin: 'https://quiz.example.com', search: '?noact=1', hash: '', href: 'https://quiz.example.com/?noact=1' },
    initialLs: { quiz_act_dev_json: JSON.stringify({ base: 'https://evil.invalid' }) },
    fetch: async (url) => {
      seenUrls.push(String(url));
      return { ok: true, status: 200, json: async () => ({ ok: true, bound: true }) };
    }
  });
  vm.runInContext(configuredCode, ctxPub);

  const tempDevId = ctxPub.ShellActivation.getDeviceId();
  assert.ok(tempDevId && tempDevId.startsWith('DEV:'), 'init 前 getDeviceId 返回临时 DEV: 标识');
  assert.strictEqual(idb1._dbs.has('quizshell_act_meta'), false, 'getDeviceId 不得提前把临时 ID 写入持久化 IndexedDB');

  // 无激活状态时调用 gate()：即使有 ?noact=1 也绝不能跳过，且请求地址绝不能被 quiz_act_dev_json 劫持到 evil.invalid
  await Promise.race([ctxPub.ShellActivation.gate(), new Promise(r => setTimeout(r, 40))]);
  assert.strictEqual(ctxPub.__ACTIVATION_GATE_ACTIVE, true, '公网 origin 携带 ?noact=1 绝不能绕过激活门禁');
  assert.strictEqual(seenUrls.some(u => u.includes('evil.invalid')), false, '公网 origin 不得采信 quiz_act_dev_json 篡改后端');

  // 3b. verifyState 离线 -5 分钟时钟回拨放行 vs -20 分钟拒绝
  const devStable = 'DEV:AABBCCDDEEFF1122';
  const makeVerifyCtx = (skewMs) => {
    const state = {
      h: crypto.createHash('sha256').update('QZ12345').digest('hex'),
      d: devStable,
      t: Date.now() - 60000,
      v: Date.now() + skewMs
    };
    const ctx = createAppSandbox({
      initialLs: {
        quiz_device_uuid: devStable,
        quiz_activation_state: JSON.stringify(state)
      },
      location: { protocol: 'https:', hostname: 'quiz.example.com', host: 'quiz.example.com', origin: 'https://quiz.example.com', search: '', hash: '', href: 'https://quiz.example.com/' },
      fetch: async () => { throw new Error('network_down'); }
    });
    vm.runInContext(configuredCode, ctx);
    return ctx;
  };

  const ctxSkewOk = makeVerifyCtx(5 * 60 * 1000); // -5 分钟回拨（v 在未来 5 分钟 -> delta = -5m >= -10m）
  await ctxSkewOk.ShellActivation.gate();
  assert.strictEqual(ctxSkewOk.__ACTIVATION_GATE_ACTIVE, undefined, '时钟轻微回拨 5 分钟内离线宽限应放行');

  const ctxSkewBad = makeVerifyCtx(20 * 60 * 1000); // -20 分钟回拨（delta = -20m < -10m）
  await Promise.race([ctxSkewBad.ShellActivation.gate(), new Promise(r => setTimeout(r, 40))]);
  assert.strictEqual(ctxSkewBad.__ACTIVATION_GATE_ACTIVE, true, '时钟大幅回拨 20 分钟必须拦截');

  // 3c. Fail-Closed 兜底：已配置激活基座但读取状态抛出异常时必须拦下（触发激活门）
  const ctxFailClosed = createAppSandbox({
    location: { protocol: 'https:', hostname: 'quiz.example.com', host: 'quiz.example.com', origin: 'https://quiz.example.com', search: '', hash: '', href: 'https://quiz.example.com/' }
  });
  ctxFailClosed.localStorage.getItem = () => { throw new Error('storage_corrupt'); };
  vm.runInContext(configuredCode, ctxFailClosed);
  await Promise.race([ctxFailClosed.ShellActivation.gate(), new Promise(r => setTimeout(r, 40))]);
  assert.strictEqual(ctxFailClosed.__ACTIVATION_GATE_ACTIVE, true, '门禁已配置但初始化异常时必须走 Fail-Closed');
});

test('4. AI 助教全链路：pretty JSON/NDJSON、extractJson、gateway 脱敏、Variant/stripHtml/F选项/骨架/笔记', async () => {
  const fetchBodies = [];
  let fetchMode = 'pretty_json';
  const ctx = createAppSandbox({
    fetch: async (_url, init) => {
      const parsedBody = init && init.body ? JSON.parse(init.body) : {};
      fetchBodies.push(parsedBody);
      if (fetchMode === 'pretty_json') {
        const enc = new TextEncoder();
        const prettyLines = [
          'data: {"choices":[{"delta":{"content":"{\\n"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"  \\"summary\\": \\"pretty_ok\\"\\n"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"}"}}]}\n\n',
          'data: [DONE]\n\n'
        ];
        let idx = 0;
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'text/event-stream' },
          body: {
            getReader: () => ({
              async read() {
                if (idx >= prettyLines.length) return { done: true, value: undefined };
                return { done: false, value: enc.encode(prettyLines[idx++]) };
              },
              cancel() {}
            })
          }
        };
      }
      if (fetchMode === 'variant') {
        const bodyObj = {
          choices: [{
            message: {
              content: JSON.stringify({
                stem: '以下哪项符合要求？',
                options: ['A. 选项1', 'B. 选项2', 'C. 选项3', 'D. 正确选项'],
                answer: 'Answer: D',
                explanation: '选 D 的原因'
              })
            }
          }]
        };
        const bodyStr = JSON.stringify(bodyObj);
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => bodyObj,
          text: async () => bodyStr
        };
      }
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}), text: async () => '{}' };
    }
  });

  // 初始化 ai-body 等宿主页节点 + mock app + __safeStorage
  ['ai-screen', 'ai-body', 'ai-ask-footer', 'ai-ask-btn', 'ai-ask-input'].forEach(id => ctx.getEl(id));
  ctx.__safeStorage = {
    get: k => ctx.localStorage.getItem(k),
    set: (k, v) => ctx.localStorage.setItem(k, v)
  };
  const nowD = new Date();
  const todayDateStr = (nowD.getMonth() + 1) + '月' + nowD.getDate() + '日';
  const noteStore = {
    q_note: {
      text: `—— AI 精讲题眼 · ${todayDateStr} ——\n旧 AI 内容\n—— AI 笔记结束 ——\n我手写的备注`,
      updatedAt: 1000
    }
  };
  ctx.app = {
    currentBankId: 'bank_ai',
    getCurrentQuestion: () => ({ id: 'q_note', type: 'single', question: '测试题', options: [{ key: 'A', text: '1' }], answer: 'A' }),
    getCurrentBankNotes: () => noteStore,
    saveCurrentBankNotes() { ctx._notesSaved = true; },
    renderNotePreview() {},
    showToast() {}
  };

  vm.runInContext(readRoot('ai/ai_client.js'), ctx);
  vm.runInContext(readRoot('ai/ai_prompts.js'), ctx);
  vm.runInContext(readRoot('ai/ai_bootstrap.js'), ctx);
  vm.runInContext(readRoot('ai/ai_ui.js'), ctx);

  // 4a. 多行格式化 JSON 不误判为 NDJSON + gateway 模式下不发送隐藏 model
  fetchMode = 'pretty_json';
  const deltas = [];
  const chatOut = await ctx.AIClient.chat(
    { providerMode: 'gateway', gatewayUrl: 'https://act.example.com/api/ai/chat', codeHash: 'h1', deviceId: 'd1', model: 'secret-model' },
    [{ role: 'user', content: 'hi' }],
    { stream: true, onDelta: (_d, full) => deltas.push(full) }
  );
  assert.ok(chatOut.includes('"summary": "pretty_ok"'), 'pretty multiline JSON 流应完整保留换行与全部字段');
  assert.ok(!fetchBodies[0].model, 'AIClient gateway 请求绝不可泄露自建/隐藏 model');

  // 4b. extractJson 跳过前导空对象 {}
  const extObj = ctx.AIClient.extractJson('{}\n{"summary":"real_json"}');
  assert.strictEqual(extObj.summary, 'real_json', 'extractJson 应跳过前导 {} 提取后续非空 JSON');

  // 4c. getEffectiveCfg gateway 脱敏 & generateVariant 识别 Answer: D
  ctx.AIAssistant.cfg.enabled = true;
  ctx.AIAssistant.cfg.providerMode = 'gateway';
  ctx.AIAssistant.cfg.gatewayUrl = 'https://act.example.com/api/ai/chat';
  ctx.AIAssistant.cfg.model = 'gpt-4o-leaked';
  ctx.AIAssistant.cfg.visionModel = 'gpt-4o-vision-leaked';
  const eff = ctx.AIAssistant.getEffectiveCfg();
  assert.strictEqual(eff.model, '', 'gateway 模式 getEffectiveCfg 必须清空 model');
  assert.strictEqual(eff.visionModel, '', 'gateway 模式 getEffectiveCfg 必须清空 visionModel');

  fetchMode = 'variant';
  const variant = await ctx.AIAssistant.generateVariant({
    ctx: { bankId: 'bank_ai', questionId: 'q_note', type: 'single', stem: '原题干', options: [{ key: 'A', text: '1' }], answer: 'A' }
  });
  assert.strictEqual(variant.answer, 'D', 'generateVariant 应从 "Answer: D" 中精准提取出 D');

  // 4d. stripHtml 保留数学小于/大于表达式 & normAnswerKeys 对 F 的判断分流
  assert.strictEqual(ctx.AIPrompts.stripHtml('工作压力满足 P < 0.5 MPa 时正常'), '工作压力满足 P < 0.5 MPa 时正常');
  assert.strictEqual(ctx.AIUI.normAnswerKeys('F', { isJudge: false }), 'F', '非判断题选项 F 不得误转为错误');
  assert.strictEqual(ctx.AIUI.normAnswerKeys('F', { isJudge: true }), '错误', '判断题 F 应归一为错误');

  // 4e. 流式渲染骨架保持 #ai-stream-stop-btn 为同一 DOM 实例
  ctx.AIAssistant.explain = (_mode, opts) => {
    opts.onStreamDelta('', '{"examPoint":{"tag":"第一帧', '');
    opts.onStreamDelta('', '{"examPoint":{"tag":"第二帧完整"', '');
    return new Promise(() => {});
  };
  ctx.AIUI.runExplain('standard', { ctx: { bankId: 'bank_ai', questionId: 'q_note', answered: true, correctAnswer: 'A', selected: 'A' } });
  await new Promise(r => setTimeout(r, 65));
  const bodyEl = ctx.getEl('ai-body');
  const stopBtn1 = bodyEl.querySelector('#ai-stream-stop-btn');
  assert.ok(stopBtn1, '首帧必须建立 #ai-stream-stop-btn');
  await new Promise(r => setTimeout(r, 65));
  const stopBtn2 = bodyEl.querySelector('#ai-stream-stop-btn');
  assert.strictEqual(stopBtn1, stopBtn2, '跨帧流式刷新必须复用同一 #ai-stream-stop-btn 节点实例');

  // 4f. commitNoteToApp 保留 "—— AI 笔记结束 ——" 下方的手动笔记
  const saved = ctx.AIUI.commitNoteToApp('新 AI 精简要点');
  assert.strictEqual(saved, true);
  assert.ok(noteStore.q_note.text.includes('新 AI 精简要点'), '应写入新的 AI 笔记块');
  assert.ok(noteStore.q_note.text.includes('我手写的备注'), '必须保留分割线下方用户的手动笔记');
  assert.strictEqual(noteStore.q_note.text.includes('旧 AI 内容'), false, '旧 AI 块应被干净替换');
});

test('5. 核心刷题与插件：6选项 F键、recite_plus indefinite、False 判分、vocab_plus FSRS', () => {
  const banks = [
    {
      id: 'bank_core',
      name: '核心测试库',
      chapters: [{ id: 'ch1', title: '第一章', sections: [] }],
      questions: [
        {
          id: 'q1',
          chapterId: 'ch1',
          type: 'single',
          question: '第1题',
          options: [{ key: 'A', text: '1' }, { key: 'B', text: '2' }],
          answer: 'A'
        },
        {
          id: 'q6opt',
          chapterId: 'ch1',
          type: 'single',
          question: '六选项测试题',
          options: [
            { key: 'A', text: '1' }, { key: 'B', text: '2' }, { key: 'C', text: '3' },
            { key: 'D', text: '4' }, { key: 'E', text: '5' }, { key: 'F', text: '第六项' }
          ],
          answer: 'F'
        },
        {
          id: 'q_judge_false',
          chapterId: 'ch1',
          type: 'judge',
          question: '英文 False 判断题',
          options: [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }],
          answer: 'False'
        },
        {
          id: 'q_indef',
          chapterId: 'ch1',
          type: 'indefinite',
          question: '不定项测试题',
          options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }, { key: 'C', text: '丙' }],
          answer: ['A', 'C']
        }
      ]
    }
  ];

  const ctx = createAppSandbox({ banks });
  // 确保 ShellUserStore.set 可被 ink_plus 侦测调用次数
  let inkStoreSets = 0;
  ctx.ShellUserStore = {
    isAvailable: () => true,
    isPreloaded: () => true,
    getSync: () => null,
    set: () => { inkStoreSets++; return Promise.resolve(); },
    flush: () => Promise.resolve()
  };

  vm.runInContext(readRoot('fsrs_engine.js'), ctx);
  vm.runInContext(readRoot('app.js'), ctx);
  vm.runInContext(readRoot('recite_plus.js'), ctx);
  vm.runInContext(readRoot('vocab_plus.js'), ctx);
  const app = vm.runInContext('new QuizApp()', ctx);
  ctx.app = app;

  // 5b. 6 选项未作答题目按 F 键选择选项 F（而非触发收藏）
  if (app.dom.appNoticeScreen && app.dom.appNoticeScreen.classList) {
    app.dom.appNoticeScreen.classList.remove('notice-visible');
  }
  const q6Index = app.currentList.findIndex(q => q.id === 'q6opt');
  app.currentIndex = q6Index;
  app.renderCurrentQuestion();
  ctx._winListeners.get('keydown').forEach(fn => fn({
    key: 'f',
    target: { tagName: 'BODY', isContentEditable: false },
    preventDefault() {}
  }));
  assert.strictEqual(app.getCurrentBankAnswers().q6opt.selected, 'F', '6 选项题按 F 键应选择选项 F');
  assert.notStrictEqual(app.getCurrentBankFavorites().q6opt, true, '6 选项题未作答时按 F 键不得误触发收藏');

  // 5c. "False" 判断题判分（resolveCanonicalAnswerKeys + isExamAnswerCorrect）
  const qJudge = banks[0].questions.find(q => q.id === 'q_judge_false');
  assert.strictEqual(app.resolveCanonicalAnswerKeys(qJudge), 'B', 'answer="False" 应规范映射到选项 B(错误)');
  app.examSession = { view: 'running', answers: { [qJudge.id]: 'B' } };
  assert.strictEqual(app.isExamAnswerCorrect(qJudge), true, 'answer="False" 应与选项 B(错误) 判为正确');
  app.examSession.answers[qJudge.id] = 'A';
  assert.strictEqual(app.isExamAnswerCorrect(qJudge), false, 'answer="False" 选 A(正确) 应判为错误');
  app.examSession = null;

  // 5d. recite_plus 允许 indefinite 进入模考池（真实启动 startExam 验证）
  app.examConfig = { scope: 'bank', count: 'all', durationMin: 10 };
  app.startExam();
  assert.ok(app.examSession && app.examSession.questions.some(q => q.id === 'q_indef'), 'indefinite 不定项选择题必须保留在模考候选池内');
  app.stopExamTimer();
  app.examSession = null;

  // 5e. vocab_plus FSRS 复习同步写入 last 与 lastReview，且 Again 保持 interval = 0
  app.userVocabList = [{ word: 'governor', meaning: '调速器', srs: { stage: 2, interval: 6, last: 1000, next: 2000 } }];
  const reviewed = app.applyVocabReview('governor', 'again');
  assert.ok(reviewed && reviewed.srs.lastReview > 1000 && reviewed.srs.last === reviewed.srs.lastReview, 'applyVocabReview 必须同步更新 lastReview 与 last');
  assert.strictEqual(reviewed.srs.interval, 0, 'FSRS 选 Again 时复习间隔 interval 必须保持 0');


});

test('6. 导入、搜索、清洗与安卓桥：ShellSearchIndex/afterImport/bank_cleaner/MainActivity', async () => {
  const idb = createMemoryIndexedDB();
  const ctx = createAppSandbox({
    idb,
    banks: [
      {
        id: 'b_prev',
        name: '旧题库',
        chapters: [{ id: 'c1', title: '一' }],
        questions: [{ id: 'p1', chapterId: 'c1', type: 'single', question: '柴油机', options: ['A.对', 'B.错'], answer: 'A' }]
      }
    ]
  });
  ctx.eval = vm.runInContext('(s)=>s', ctx);
  vm.runInContext(readRoot('bank_cleaner.js'), ctx);
  vm.runInContext(readRoot('shell_importer.js'), ctx);
  vm.runInContext(readRoot('app.js'), ctx);
  const app = vm.runInContext('new QuizApp()', ctx);
  ctx.app = app;
  ctx.ShellImporter.initUI(app);

  // 6a. ShellSearchIndex 查询原型链保留字 'constructor' 不崩溃且返回 []
  const idxObj = ctx.ShellSearchIndex.buildIndexForBank(app.banks[0]);
  ctx.ShellSearchIndex.clearMemoryCache();
  await ctx.ShellSearchIndex.saveIndexForBank(app.banks[0]);
  assert.ok(idxObj);
  const protoHits = await ctx.ShellSearchIndex.search({ query: 'constructor', scope: 'current', bankId: 'b_prev', banks: app.banks });
  assert.strictEqual(JSON.stringify(protoHits), '[]', '查询原型键名 constructor 不得崩溃或污染命中');

  // 6b. afterImport 切库重置所有筛选与临时会话状态
  app.currentBankId = 'b_prev';
  app.causeFilterMode = 'concept';
  app.wrongCountFilter = 'ge2';
  app.multiTempSelection = ['A', 'B'];
  app.sessionRetriedMap = { p1: true };
  app.revealedRecordsMap = { p1: true };
  app._twinCache.set('p1', { stale: true });

  const newBankBytes = new TextEncoder().encode(JSON.stringify({
    name: '新切入题库',
    questions: [{ id: 'n1', question: '新题', options: ['A.1', 'B.2'], answer: 'A' }]
  }));
  await ctx.ShellImporter.importAndApply(newBankBytes, 'new.json', null, { useWorker: false });
  assert.strictEqual(app.causeFilterMode, 'all');
  assert.strictEqual(app.wrongCountFilter, 'all');
  assert.strictEqual(JSON.stringify(app.multiTempSelection), '[]');
  assert.strictEqual(JSON.stringify(app.sessionRetriedMap), '{}');
  assert.strictEqual(JSON.stringify(app.revealedRecordsMap), '{}');
  assert.strictEqual(app._twinCache.size, 0);

  // 6c. BankCleaner 保留数学公式与结论短句
  const dirtyBank = {
    questions: [
      {
        id: 'clean_math',
        vocabList: [{ word: 'A', meaning: 'B' }, { word: 'power', meaning: '功率' }],
        analysis:
          '<div class="analysis-original-box">' +
          '  <p>当 x < 5 且 A = 10 时选 A 正确</p>' +
          '  <p>power：功率</p>' +
          '</div>'
      }
    ]
  };
  ctx.BankCleaner.cleanBank(dirtyBank);
  const cleanedA = dirtyBank.questions[0].analysis;
  assert.ok(cleanedA.includes('x < 5 且 A = 10'), '数学不等式/公式不得被误删');
  assert.ok(cleanedA.includes('选 A 正确'), '结论短句不得被误删');
  assert.strictEqual(cleanedA.includes('power：功率'), false, '纯词对行仍应正常清洗');

  // 6d. MainActivity.java REQ_SAVE_FILE 包含 Base64 解码分支
  const mainJava = readRoot('android/app/src/main/java/com/quizshell/app/MainActivity.java');
  const reqIdx = mainJava.indexOf('requestCode == REQ_SAVE_FILE');
  assert.ok(reqIdx >= 0);
  const reqBlock = mainJava.slice(reqIdx, reqIdx + 900);
  assert.ok(reqBlock.includes('startsWith("data:")') && reqBlock.includes(';base64,') && reqBlock.includes('Base64.decode'),
    'MainActivity.java REQ_SAVE_FILE 必须先解码 data:;base64, 再写二进制字节');
});
