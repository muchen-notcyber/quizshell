// tests/p0_p1_worker_and_stream.test.js
// P0 Web Worker 大包解包 + VMP 加壳免疫 + P1 AI 流式逐字输出专项测试
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { webcrypto } = crypto;

const ROOT = path.resolve(__dirname, '..');

/**
 * 使用 structuredClone 构建还原浏览器原生结构化克隆（完整保留 Uint8Array 二进制）的内存 IndexedDB Mock。
 */
function createStructuredIndexedDB() {
  const databases = new Map();

  function cloneVal(v) {
    return v === undefined ? undefined : structuredClone(v);
  }

  function makeReq(executor) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      } catch (e) {
        req.error = e;
        if (typeof req.onerror === 'function') req.onerror({ target: req });
      }
    });
    return req;
  }

  return {
    _databases: databases,
    open(name, version = 1) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        let dbMeta = databases.get(name);
        const isNew = !dbMeta;
        if (isNew) {
          dbMeta = { version: 0, stores: new Map() };
          databases.set(name, dbMeta);
        }
        const needsUpgrade = isNew || (version > dbMeta.version);
        const makeHandle = () => ({
          name,
          version: dbMeta.version,
          close() {},
          objectStoreNames: { contains: s => dbMeta.stores.has(s) },
          createObjectStore(s, opts = {}) {
            if (!dbMeta.stores.has(s)) dbMeta.stores.set(s, { keyPath: opts.keyPath || null, data: new Map() });
            return { name: s };
          },
          transaction(storeNames, mode = 'readonly') {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            const tx = {
              mode, error: null, oncomplete: null, onerror: null, onabort: null,
              _pending: 0, _completeScheduled: false,
              _scheduleComplete() {
                if (tx._completeScheduled) return;
                tx._completeScheduled = true;
                const check = () => {
                  if (tx._pending > 0) return queueMicrotask(check);
                  if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
                };
                queueMicrotask(check);
              },
              objectStore(sName) {
                const sDef = dbMeta.stores.get(sName);
                if (!sDef) throw new Error('ObjectStore not found: ' + sName);
                tx._scheduleComplete();
                const wrapOp = (fn) => {
                  tx._pending++;
                  const opReq = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    try {
                      opReq.result = fn();
                      if (typeof opReq.onsuccess === 'function') opReq.onsuccess({ target: opReq });
                    } catch (e) {
                      opReq.error = e;
                      tx.error = e;
                      if (typeof opReq.onerror === 'function') opReq.onerror({ target: opReq });
                    } finally {
                      tx._pending--;
                    }
                  });
                  return opReq;
                };
                return {
                  put(val) {
                    return wrapOp(() => {
                      const c = cloneVal(val);
                      const k = sDef.keyPath ? c[sDef.keyPath] : undefined;
                      sDef.data.set(k, c);
                      return k;
                    });
                  },
                  get(key) {
                    return wrapOp(() => cloneVal(sDef.data.get(key)));
                  },
                  getAll() {
                    return wrapOp(() => Array.from(sDef.data.values()).map(cloneVal));
                  },
                  getAllKeys() {
                    return wrapOp(() => Array.from(sDef.data.keys()));
                  },
                  delete(key) {
                    return wrapOp(() => { sDef.data.delete(key); return undefined; });
                  }
                };
              }
            };
            if (!names.length) tx._scheduleComplete();
            return tx;
          }
        });

        const h = makeHandle();
        req.result = h;
        if (needsUpgrade) {
          dbMeta.version = version;
          if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
        }
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      });
      return req;
    }
  };
}

/**
 * 构造标准测试用 ZIP 包（同时支持 STORE 与 DEFLATE 压缩条目）。
 */
function buildZip(entries) {
  function crc32Buf(buf) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) {
      let c = (crc ^ buf[i]) & 0xFF;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      crc = (crc >>> 8) ^ c;
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const ent of entries) {
    const nameBuf = Buffer.from(ent.name, 'utf8');
    const rawBuf = Buffer.isBuffer(ent.data) ? ent.data : Buffer.from(ent.data, 'utf8');
    const crc = crc32Buf(rawBuf);
    const useDeflate = Boolean(ent.deflate);
    const compBuf = useDeflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const method = useDeflate ? 8 : 0;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);

    localParts.push(lh, nameBuf, compBuf);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);

    cdParts.push(cdh, nameBuf);
    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function packQzbkV3(zipBuf) {
  const key = Buffer.from('Qzbk_secure_2026', 'ascii');
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
  const enc = Buffer.concat([cipher.update(zipBuf), cipher.final()]);
  const header = Buffer.from([0x51, 0x5A, 0x42, 0x4B, 3, 0, 0, 0]);
  return new Uint8Array(Buffer.concat([header, iv, enc]));
}

function packQzbkV2(zipBuf) {
  const key = Buffer.from('sw!bank_v2_quizshell_2026_secure', 'ascii');
  const out = Buffer.alloc(8 + zipBuf.length);
  out[0] = 0x51; out[1] = 0x5A; out[2] = 0x42; out[3] = 0x4B; out[4] = 2;
  for (let i = 0; i < zipBuf.length; i++) {
    out[8 + i] = zipBuf[i] ^ key[i % 32] ^ ((i * 7) & 0xFF);
  }
  return new Uint8Array(out);
}

/**
 * 构建可在 Node vm 中真实运行 Blob Worker 脚本的 Mock 环境（支持 Transferable 检测与 ping/pong）。
 */
function createWorkerRuntime(opts = {}) {
  const blobRegistry = new Map();
  let urlSeq = 0;

  class MockBlob {
    constructor(parts, options) {
      this._parts = parts || [];
      this.type = (options && options.type) || '';
    }
    stream() {
      const chunks = this._parts.map(p => (p instanceof Uint8Array ? Buffer.from(p) : Buffer.from(p)));
      const joined = Buffer.concat(chunks);
      return {
        pipeThrough(ds) {
          return {
            _decompressed: zlib.inflateRawSync(joined)
          };
        }
      };
    }
  }

  class MockResponse {
    constructor(pipeRes) { this._buf = pipeRes._decompressed; }
    async arrayBuffer() { return this._buf.buffer.slice(this._buf.byteOffset, this._buf.byteOffset + this._buf.byteLength); }
  }

  class MockDecompressionStream {
    constructor(fmt) {
      if (fmt !== 'deflate-raw') throw new Error('unsupported fmt');
    }
  }

  class MockWorker {
    constructor(url) {
      if (opts.throwOnCreate) throw new Error('SecurityError: Blocked blob worker on file://');
      const code = blobRegistry.get(url);
      if (!code) throw new Error('Invalid worker URL');
      this.onmessage = null;
      this.onerror = null;
      this._terminated = false;

      const workerSelf = {
        crypto: opts.disableWorkerCrypto ? undefined : webcrypto,
        TextDecoder,
        Blob: MockBlob,
        Response: MockResponse,
        DecompressionStream: opts.disableWorkerDecompression ? undefined : MockDecompressionStream,
        Uint8Array, Uint32Array, DataView, ArrayBuffer, Map, Set, Date, Math, Error, JSON, Promise,
        console,
        onmessage: null,
        postMessage: (msg, transfer) => {
          // 模拟浏览器 Transferable 脱离原 ArrayBuffer 所有权
          const cloned = structuredClone(msg, transfer && transfer.length ? { transfer } : undefined);
          queueMicrotask(() => {
            if (!this._terminated && typeof this.onmessage === 'function') {
              this.onmessage({ data: cloned });
            }
          });
        }
      };
      workerSelf.self = workerSelf;
      vm.runInNewContext(code, workerSelf);
      this._workerSelf = workerSelf;
    }

    postMessage(msg, transfer) {
      const cloned = structuredClone(msg, transfer && transfer.length ? { transfer } : undefined);
      queueMicrotask(async () => {
        if (this._terminated) return;
        if (opts.failOnPing && cloned && cloned.type === 'ping') {
          if (typeof this.onerror === 'function') this.onerror({ message: 'Simulated CSP Worker block' });
          return;
        }
        try {
          if (typeof this._workerSelf.onmessage === 'function') {
            await this._workerSelf.onmessage({ data: cloned });
          }
        } catch (err) {
          if (typeof this.onerror === 'function') this.onerror({ message: err.message });
        }
      });
    }

    terminate() {
      this._terminated = true;
    }
  }

  return {
    Blob: MockBlob,
    Response: MockResponse,
    DecompressionStream: MockDecompressionStream,
    URL: {
      createObjectURL(blob) {
        const u = 'blob:null/' + (++urlSeq);
        blobRegistry.set(u, blob._parts.join(''));
        return u;
      },
      revokeObjectURL(u) { blobRegistry.delete(u); }
    },
    Worker: MockWorker
  };
}

function loadShellImporter(workerRuntime, idb, useObfuscated = false) {
  let code = fs.readFileSync(path.join(ROOT, 'shell_importer.js'), 'utf8');
  if (useObfuscated) {
    const obf = require('javascript-obfuscator');
    code = obf.obfuscate(code, {
      compact: true,
      controlFlowFlattening: true,
      controlFlowFlatteningThreshold: 0.7,
      deadCodeInjection: false,
      stringArray: true,
      stringArrayEncoding: ['rc4'],
      stringArrayThreshold: 0.85,
      stringArrayRotate: true,
      stringArrayShuffle: true,
      splitStrings: true,
      splitStringsChunkLength: 8,
      transformObjectKeys: false,
      identifierNamesGenerator: 'hexadecimal',
      identifiersPrefix: '_0x_vmp',
      reservedNames: ['ShellImporter', 'ShellUserStore', 'ShellImageStore'],
      reservedStrings: ['ShellImporter', 'ShellUserStore', 'ShellImageStore'],
      renameGlobals: false,
      selfDefending: false
    }).getObfuscatedCode();
  }

  const sandbox = {
    window: {},
    document: { readyState: 'loading', addEventListener: () => {} },
    console,
    indexedDB: idb,
    crypto: webcrypto,
    TextDecoder,
    Uint8Array, Uint32Array, DataView, ArrayBuffer, Map, Set, Promise, Date, Math, JSON, Error,
    setTimeout, clearTimeout,
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    Blob: workerRuntime.Blob,
    Response: workerRuntime.Response,
    DecompressionStream: workerRuntime.DecompressionStream,
    URL: workerRuntime.URL,
    Worker: workerRuntime.Worker
  };
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox);
  return sandbox;
}

test('P0 Web Worker: 解密 QZBK v3、DEFLATE 解压、零拷贝无损提图与 IndexedDB 落盘', async () => {
  const pngA = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 11, 22, 33, 44, 55, 66]);
  const jpgB = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0xFF, 0xD9]);
  const unusedPic = Buffer.from([1, 2, 3, 4, 5]);
  const bankObj = {
    name: 'Worker 实测题库',
    questions: [
      { id: 'q1', type: 'single', question: '看图选：<img src="images/a.png">', options: ['A.甲', 'B.乙'], answer: 'A', analysis: '配图：<img src="b.jpg">' }
    ]
  };
  const zipBuf = buildZip([
    { name: 'bank.json', data: JSON.stringify(bankObj), deflate: true },
    { name: 'images/a.png', data: pngA, deflate: true },
    { name: 'images/b.jpg', data: jpgB, deflate: false },
    { name: 'images/unused.png', data: unusedPic, deflate: true }
  ]);
  const qzbkV3 = packQzbkV3(zipBuf);

  const idb = createStructuredIndexedDB();
  const workerEnv = createWorkerRuntime();
  const sandbox = loadShellImporter(workerEnv, idb, false);

  const progressLog = [];
  const bank = await sandbox.ShellImporter.importBytes(qzbkV3, 'worker_v3.bank', (pct, text) => {
    progressLog.push({ pct, text });
  }, { transferable: true });

  assert.strictEqual(bank.name, 'Worker 实测题库');
  assert.strictEqual(bank.questions.length, 1);
  assert.ok(progressLog.some(p => /后台/.test(p.text)), '应触发后台 Web Worker 进度上报');
  assert.ok(bank.questions[0].question.includes('data-qzimg="'), '题目图片应接入 data-qzimg 占位符');

  // 原 Uint8Array 经 transferable: true 已转移至 Worker 释放主线程占用
  assert.strictEqual(qzbkV3.buffer.byteLength, 0, '启用 transferable 时原大包 buffer 应零拷贝脱离主线程');

  // 校验落盘 bank_images 的字节 100% 无损一致且未存入多余未引用图片
  const imgStore = idb._databases.get('quizshell_db').stores.get('bank_images').data;
  assert.strictEqual(imgStore.size, 2, '仅应存储被引用的 2 张图片');
  const storedA = imgStore.get(bank.id + '::images/a.png');
  const storedB = imgStore.get(bank.id + '::images/b.jpg');
  assert.ok(storedA && Buffer.from(storedA.bytes).equals(pngA), 'PNG 原图字节应逐字节 100% 无损一致');
  assert.ok(storedB && Buffer.from(storedB.bytes).equals(jpgB), 'JPG 原图字节应逐字节 100% 无损一致');

  // 验证 Worker 纯 JS AES 查表路径（关闭 Worker WebCrypto）+ QZBK v2 掩码流同样通过
  const workerNoCrypto = createWorkerRuntime({ disableWorkerCrypto: true });
  const sb2 = loadShellImporter(workerNoCrypto, createStructuredIndexedDB(), false);
  const bank2 = await sb2.ShellImporter.importBytes(packQzbkV2(zipBuf), 'worker_v2.bank');
  assert.strictEqual(bank2.name, 'Worker 实测题库');
});

test('P0 Web Worker 容错与 VMP 免疫: 握手拦截零损耗回退主线程 + 缺 DecompressionStream 归还缓冲区', async () => {
  const bankObj = { name: '降级测试库', questions: [{ id: '1', question: '测试', options: ['A.对', 'B.错'], answer: 'A' }] };
  const zipBuf = buildZip([{ name: 'bank.json', data: JSON.stringify(bankObj), deflate: true }]);
  const v3Bytes = packQzbkV3(zipBuf);

  // 场景 A：ping 阶段触发 worker.onerror（如 file:// CSP 禁用） -> 必须未 detach 原 buffer 且无缝走主线程成功导入
  const blockedEnv = createWorkerRuntime({ failOnPing: true });
  const sbBlocked = loadShellImporter(blockedEnv, createStructuredIndexedDB(), false);
  const resBlocked = await sbBlocked.ShellImporter.importBytes(v3Bytes, 'blocked.bank', null, { transferable: true });
  assert.strictEqual(resBlocked.name, '降级测试库');
  assert.ok(v3Bytes.buffer.byteLength > 0, '握手失败时绝不允许 detach 调用方的缓冲区');

  // 场景 B：Worker 无 DecompressionStream（先 ping 成功再 transfer，进入运行后抛 fallback） -> 零拷贝归还 origBuffer 给主线程完成导入
  const halfCapEnv = createWorkerRuntime({ disableWorkerDecompression: true });
  const sbHalf = loadShellImporter(halfCapEnv, createStructuredIndexedDB(), false);
  const v3Transfer = new Uint8Array(v3Bytes);
  const resHalf = await sbHalf.ShellImporter.importBytes(v3Transfer, 'fallback.bank', null, { transferable: true });
  assert.strictEqual(resHalf.name, '降级测试库');

  // 场景 C：经 VMP Shield 重度混淆后加载 ShellImporter，依然能启动 Worker 并正确解析 ZIP
  const vmpEnv = createWorkerRuntime();
  const sbVmp = loadShellImporter(vmpEnv, createStructuredIndexedDB(), true);
  const resVmp = await sbVmp.ShellImporter.importBytes(packQzbkV3(zipBuf), 'vmp_ok.bank');
  assert.strictEqual(resVmp.name, '降级测试库', 'VMP 加壳后 Worker 脚本源码应完全无损');
});

test('P1 AI 流式输出: 增量 JSON 状态解析、400 stream 不兼容自动降级与 UI 流式逐字渲染', async () => {
  const clientCode = fs.readFileSync(path.join(ROOT, 'ai/ai_client.js'), 'utf8');
  const sb = {
    window: {}, console, TextDecoder, URL, AbortController, setTimeout, clearTimeout,
    Promise, JSON, Math, Error, RegExp
  };
  sb.window = sb;
  vm.runInNewContext(clientCode, sb);
  const Client = sb.window.AIClient;

  // 1. 增量 JSON 预览器测试
  const pThink = Client.extractStreamingJsonPreview('<think>正在计算压缩比...');
  assert.strictEqual(pThink.thinkingOnly, true);

  const pHalf = Client.extractStreamingJsonPreview('```json\n{"examPoint":{"tag":"压缩比调控","why":"考调高喷油');
  assert.strictEqual(pHalf.isFreeText, false);
  assert.strictEqual(pHalf.data.examPoint.tag, '压缩比调控');
  assert.strictEqual(pHalf.data.examPoint.why, '考调高喷油');
  assert.strictEqual(pHalf.activeField, 'examPoint');

  const pDanglingEscape = Client.extractStreamingJsonPreview('{"summary":"第一句\\n第二句\\');
  assert.strictEqual(pDanglingEscape.data.summary, '第一句\n第二句');

  const pArr = Client.extractStreamingJsonPreview('{"summary":"结论","optionAnalysis":[{"key":"A","verdict":"correct","reason":"正');
  assert.strictEqual(pArr.data.optionAnalysis.length, 1);
  assert.strictEqual(pArr.data.optionAnalysis[0].reason, '正');
  assert.strictEqual(pArr.activeField, 'optionAnalysis');

  const pMidKey = Client.extractStreamingJsonPreview('{"summary":"结论","correctRea');
  assert.strictEqual(pMidKey.data.summary, '结论');

  const pFree = Client.extractStreamingJsonPreview('本题重点考核二冲程柴油机的扫气效率。');
  assert.strictEqual(pFree.isFreeText, true);

  // 2. 服务端 400 不支持 stream=true 时自动降级 stream=false 并触发 onDelta
  let reqBodies = [];
  sb.fetch = async (_url, init) => {
    reqBodies.push(JSON.parse(init.body));
    if (reqBodies.length === 1) {
      return {
        ok: false, status: 400,
        text: async () => JSON.stringify({ error: { message: "Unsupported parameter: 'stream' must be false for this model" } })
      };
    }
    return {
      ok: true, status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ choices: [{ message: { content: '{"summary":"非流式兜底成功"}' } }] })
    };
  };
  let deltaSeen = '';
  const chatRes = await Client.chat(
    { baseUrl: 'https://api.example.com/v1', apiKey: 'sk-123', model: 'm-nostream' },
    [{ role: 'user', content: 'hi' }],
    { onDelta: (_d, full) => { deltaSeen = full; } }
  );
  assert.strictEqual(reqBodies[0].stream, true);
  assert.strictEqual(reqBodies[1].stream, false);
  assert.strictEqual(chatRes, '{"summary":"非流式兜底成功"}');
  assert.strictEqual(deltaSeen, '{"summary":"非流式兜底成功"}');

  // 3. UI 精讲流式预览与完成切换测试（ai_ui.js）
  const domMap = {};
  const mkEl = (id) => {
    const listeners = {};
    const children = [];
    const el = {
      id, _tag: 'div', className: '', value: '', disabled: false, textContent: '', dataset: {}, style: { display: '' },
      scrollHeight: 200, clientHeight: 150, scrollTop: 0,
      _html: '',
      get innerHTML() {
        if (!children.length) return this._html;
        const childrenHtml = children.map(c => {
          if (!c) return '';
          const tag = c._tag || 'div';
          const idAttr = c.id ? ` id="${c.id}"` : '';
          const clsAttr = c.className ? ` class="${c.className}"` : '';
          return `<${tag}${idAttr}${clsAttr}>${c.innerHTML || c.textContent || ''}</${tag}>`;
        }).join('');
        return (this._html || '') + childrenHtml;
      },
      set innerHTML(v) {
        children.length = 0;
        this._html = String(v == null ? '' : v);
      },
      classList: {
        _s: new Set(),
        add(...a) { a.forEach(x => this._s.add(x)); },
        remove(...a) { a.forEach(x => this._s.delete(x)); },
        toggle(c, f) { if (f === undefined) f = !this._s.has(c); if (f) this._s.add(c); else this._s.delete(c); },
        contains(c) { return this._s.has(c); }
      },
      addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
      click() { (listeners.click || []).forEach(fn => fn({ preventDefault() {}, stopPropagation() {} })); },
      querySelector(sel) {
        if (sel === '.ai-followup-body') return this._body || (this._body = mkEl(''));
        if (sel === '.ai-followup-stop') return this._stop || (this._stop = mkEl(''));
        return null;
      },
      querySelectorAll: () => [],
      insertBefore(n) { children.push(n); },
      appendChild(n) { children.push(n); },
      get _children() { return children; },
      remove() {},
      scrollIntoView() {}
    };
    if (id) domMap[id] = el;
    return el;
  };
  ['ai-screen', 'ai-body', 'ai-ask-footer', 'ai-ask-btn', 'ai-ask-input'].forEach(mkEl);

  const uiSb = {
    window: {}, console, setTimeout, clearTimeout,
    document: {
      getElementById: id => domMap[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => { const c = mkEl(''); c._tag = tag || 'div'; return c; }
    }
  };
  uiSb.window = uiSb;
  uiSb.window.AIClient = Client;

  let resolveExplain;
  let abortedFollowup = false;
  let resolveFollowup;
  uiSb.window.AIAssistant = {
    cfg: { dailyLimit: 50, defaultMode: 'standard' },
    configured: () => true,
    usageToday: () => 1,
    abort() {},
    abortFollowup() { abortedFollowup = true; if (resolveFollowup) resolveFollowup(new Error('请求已取消')); },
    explain: (_mode, opts) => new Promise(resolve => {
      resolveExplain = resolve;
      opts.onStreamDelta('', '{"examPoint":{"tag":"增压系统","why":"实时吐', '');
    }),
    followup: (_q, onDelta) => new Promise((resolve, reject) => {
      resolveFollowup = reject;
      onDelta('分步', '分步追问回答文本', '');
      domMap._finishFollowup = () => resolve('分步追问回答文本（完整版）');
    })
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'ai/ai_ui.js'), 'utf8'), uiSb);

  const runPromise = uiSb.window.AIUI.runExplain('standard', { ctx: { bankId: 'b1', questionId: 'q1', answered: true, correctAnswer: 'A', selected: 'A' } });
  // 等待 50ms 节流刷新生效
  await new Promise(r => setTimeout(r, 80));
  const streamHtml = domMap['ai-body'].innerHTML;
  assert.ok(streamHtml.includes('ai-stream-bar'), '流式输出过程中应展示实时流状态栏');
  assert.ok(streamHtml.includes('增压系统'), '流式输出过程中应即时呈现已生成考点');
  assert.ok(streamHtml.includes('ai-stream-cursor'), '流式输出过程中应呈现光标动效');

  resolveExplain({
    json: { examPoint: { tag: '增压系统', why: '实时吐字完成' }, summary: '选 A', optionAnalysis: [{ key: 'A', verdict: 'correct', reason: '对' }] },
    ctx: { bankId: 'b1', questionId: 'q1', answered: true, correctAnswer: 'A', selected: 'A' }
  });
  await runPromise;
  const finalHtml = domMap['ai-body'].innerHTML;
  assert.strictEqual(finalHtml.includes('ai-stream-bar'), false, '流式结束后应移除临时流状态栏');
  assert.ok(finalHtml.includes('ai-regen-btn'), '流式结束后应切换到完整结果页');
  assert.ok(domMap['ai-body']._children.some(c => c._html && c._html.includes('ai-quick-save-note-btn')), '流式结束后应插入存笔记行');

  // 4. 追问流式节流与手动停止交互测试
  const askInput = domMap['ai-ask-input'];
  const askBtn = domMap['ai-ask-btn'];
  uiSb.window.AIUI.bindShellEvents();
  askInput.value = '为什么增压压力下降？';
  askBtn.click();
  await new Promise(r => setTimeout(r, 80));
  const fCards = domMap['ai-body']._children.filter(c => c.className === 'ai-card ai-followup-card');
  assert.strictEqual(fCards.length, 1, '应插入 1 张追问卡片');
  const fBody = fCards[0].querySelector('.ai-followup-body');
  assert.ok(fBody.innerHTML.includes('分步追问回答文本') && fBody.innerHTML.includes('ai-stream-cursor'), '追问流式应带节流渲染与光标');

  // 点击追问卡片停止按钮 -> 应中止并保留已生成内容而非删卡
  fCards[0].querySelector('.ai-followup-stop').click();
  await new Promise(r => setTimeout(r, 30));
  assert.strictEqual(abortedFollowup, true, '点击停止应触发 abortFollowup');
  assert.ok(fBody.innerHTML.includes('已手动停止生成') && fBody.innerHTML.includes('分步追问回答文本'), '手动停止时应保留已吐出的追问内容');
});
