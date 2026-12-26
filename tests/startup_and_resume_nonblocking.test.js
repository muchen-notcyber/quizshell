'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('1. security_crypto 纯 JS 回退：查表加速、分片让出主线程、正确性与错键拒绝', async () => {
  const src = read('security_crypto.js');
  const savedCrypto = globalThis.crypto;
  let yieldCount = 0;

  const ctx = vm.createContext({
    console,
    Uint8Array,
    Uint32Array,
    Int32Array,
    DataView,
    ArrayBuffer,
    TextEncoder,
    TextDecoder,
    btoa,
    atob,
    crypto: {
      getRandomValues: (arr) => savedCrypto.getRandomValues(arr)
    },
    setTimeout: (fn, ms) => {
      yieldCount++;
      return setTimeout(fn, ms);
    },
    clearTimeout,
    Promise,
    Date,
    Math,
    JSON,
    Map,
    Error,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    parseInt,
    isNaN,
    escape,
    unescape,
    decodeURIComponent,
    encodeURIComponent
  });
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.runInContext(src, ctx);
  const qc = ctx.QuizCrypto;

  // 1) 大载荷 (>128KB) 往返一致性 + 分片让出事件循环验证
  const bigBank = {
    id: 'perf_bank',
    questions: Array.from({ length: 1100 }, (_, i) => ({
      id: i + 1,
      stem: '船舶柴油机气缸起动阀故障分析与检修测试题干第 ' + i + ' 题，包含足够文本以构造多块加密载荷',
      options: [
        { key: 'A', text: '选项A描述文字内容较长用于模拟真实题库体积' },
        { key: 'B', text: '选项B描述文字内容较长用于模拟真实题库体积' }
      ],
      answer: 'A',
      analysis: '解析说明工作原理与故障排查方法，模拟真实题库中每道题的解析长度约一百余字，用于检验查表解密与异步分片让出性能。'
    }))
  };
  const approxBytes = Buffer.byteLength(JSON.stringify(bigBank));
  assert.ok(approxBytes > 450 * 1024, '测试载荷应超过 450KB，实际: ' + approxBytes);

  yieldCount = 0;
  const enc = await qc.encryptVaultJson(bigBank, 'DEV_TEST_A');
  const encYields = yieldCount;
  assert.equal(qc.isVaultPayload(enc), true);
  assert.ok(encYields > 0, '大载荷纯 JS 加密必须分片让出事件循环');

  yieldCount = 0;
  const t0 = Date.now();
  const dec = await qc.decryptVaultJson(enc, 'DEV_TEST_A');
  const decryptMs = Date.now() - t0;
  const decYields = yieldCount;

  assert.equal(dec.questions.length, bigBank.questions.length);
  assert.equal(dec.questions[0].stem, bigBank.questions[0].stem);
  assert.equal(dec.questions[1099].analysis, bigBank.questions[1099].analysis);
  assert.ok(decYields > 0, '大载荷纯 JS 解密必须分片让出事件循环');
  assert.ok(decryptMs < 500, `~500KB 纯 JS 查表解密应远低于 500ms，实际 ${decryptMs}ms`);

  // 2) 错设备密钥解密仍应拒绝
  await assert.rejects(() => qc.decryptVaultJson(enc, 'DEV_TEST_B'));
});

test('2. security_crypto 优先调用 Android 原生异步 AES 桥，BAD_PADDING 直接拒绝', async () => {
  const src = read('security_crypto.js');
  const savedCrypto = globalThis.crypto;
  const calls = [];

  const ctx = vm.createContext({
    console,
    Uint8Array,
    Uint32Array,
    Int32Array,
    DataView,
    ArrayBuffer,
    TextEncoder,
    TextDecoder,
    btoa,
    atob,
    crypto: {
      getRandomValues: (arr) => savedCrypto.getRandomValues(arr)
    },
    setTimeout,
    clearTimeout,
    Promise,
    Date,
    Math,
    JSON,
    Map,
    Error,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    parseInt,
    isNaN,
    escape,
    unescape,
    decodeURIComponent,
    encodeURIComponent
  });
  ctx.globalThis = ctx;
  ctx.window = ctx;

  const nodeCrypto = require('node:crypto');
  ctx.__SecurityEngine = {
    vaultAesCbcAsync(reqId, mode, dataB64, keyHex, ivHex) {
      calls.push({ mode, keyLen: keyHex.length, ivLen: ivHex.length });
      queueMicrotask(() => {
        try {
          const buf = Buffer.from(dataB64, 'base64');
          const key = Buffer.from(keyHex, 'hex');
          const iv = Buffer.from(ivHex, 'hex');
          const c = mode === 'encrypt'
            ? nodeCrypto.createCipheriv('aes-128-cbc', key, iv)
            : nodeCrypto.createDecipheriv('aes-128-cbc', key, iv);
          const out = Buffer.concat([c.update(buf), c.final()]);
          ctx.__onVaultCryptoDone(reqId, true, out.toString('base64'));
        } catch (_) {
          ctx.__onVaultCryptoDone(reqId, false, 'BAD_PADDING');
        }
      });
      return true;
    }
  };

  vm.runInContext(src, ctx);
  const sample = { id: 'native_b1', questions: [{ id: 1, stem: '原生异步加密测试' }] };
  const enc = await ctx.QuizCrypto.encryptVaultJson(sample, 'DEV_OK');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, 'encrypt');

  const dec = await ctx.QuizCrypto.decryptVaultJson(enc, 'DEV_OK');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].mode, 'decrypt');
  assert.deepEqual(dec, sample);

  await assert.rejects(
    () => ctx.QuizCrypto.decryptVaultJson(enc, 'DEV_WRONG'),
    /解密校验失败/
  );
  assert.equal(calls.length, 3, 'BAD_PADDING 时应直接拒绝，不得回退纯 JS 重算');
});

test('3. WebDAV _webdavRequest 优先走异步原生桥、支持超时拒绝并兼容旧同步桥', async () => {
  const src = read('src/app/55_10_webdav_config_request.js');
  const start = src.indexOf('  async _webdavRequest(');
  const end = src.indexOf('  async _ensureWebdavRemoteDir(');
  assert.ok(start !== -1 && end > start, '应能定位 _webdavRequest 方法');
  const methodSrc = src.slice(start, end);

  const makeHost = (bridge, timerImpl) => {
    const ctx = vm.createContext({
      console,
      Map,
      Promise,
      Date,
      JSON,
      Error,
      Object,
      Array,
      String,
      Number,
      Boolean,
      Set,
      AbortController,
      setTimeout: timerImpl?.setTimeout || setTimeout,
      clearTimeout: timerImpl?.clearTimeout || clearTimeout,
      fetch: async () => { throw new Error('should not fetch'); }
    });
    ctx.window = ctx;
    ctx.globalThis = ctx;
    ctx.__SecurityEngine = bridge;
    const Cls = vm.runInContext('class MockApp { _utf8ToBase64(s){ return s; } ' + methodSrc + ' }; MockApp', ctx);
    return { app: new Cls(), ctx };
  };

  // 1) 存在 webdavHttpRequestAsync 时不得调用同步 webdavHttpRequest
  let syncCalled = false;
  let asyncCalled = 0;
  const h1 = makeHost({
    webdavHttpRequest() { syncCalled = true; throw new Error('sync bridge forbidden'); },
    webdavHttpRequestAsync(reqId, method, url, headersJson, bodyText, timeoutMs) {
      asyncCalled++;
      assert.equal(method, 'GET');
      assert.equal(timeoutMs, 1500);
      queueMicrotask(() => {
        h1.ctx.__onWebdavHttpDone(reqId, JSON.stringify({
          ok: true,
          status: 200,
          text: '{"hello":"async"}',
          headers: { etag: '"v1"' }
        }));
      });
      return true;
    }
  });
  const res = await h1.app._webdavRequest('GET', 'https://dav.example.com/test.json', { timeoutMs: 1500 });
  assert.equal(syncCalled, false);
  assert.equal(asyncCalled, 1);
  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(res.text, '{"hello":"async"}');

  // 2) 回调丢失时安全超时应 reject
  const timers = [];
  const h2 = makeHost({
    webdavHttpRequestAsync() { return true; }
  }, {
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {}
  });
  const pendingP = h2.app._webdavRequest('GET', 'https://dav.example.com/hang.json', { timeoutMs: 1000 });
  assert.equal(timers.length, 1);
  timers[0]();
  await assert.rejects(() => pendingP, /超时/);

  // 3) 无异步桥时仍兼容旧同步桥
  let legacySyncCalled = 0;
  const h3 = makeHost({
    webdavHttpRequest() {
      legacySyncCalled++;
      return JSON.stringify({ ok: true, status: 204, text: '', headers: {} });
    }
  });
  const res3 = await h3.app._webdavRequest('HEAD', 'https://dav.example.com/legacy.json');
  assert.equal(legacySyncCalled, 1);
  assert.equal(res3.status, 204);
});

test('4. Android MainActivity 与 VMP 白名单静态契约检查', () => {
  const javaDir = path.join(ROOT, 'android/app/src/main/java/com/quizshell/app');
  const java = fs.readdirSync(javaDir)
    .filter((f) => f.endsWith('.java'))
    .sort()
    .map((f) => read('android/app/src/main/java/com/quizshell/app/' + f))
    .join('\n');
  assert.ok(java.includes('private final ExecutorService webdavExecutor = Executors.newFixedThreadPool(2);'));
  assert.ok(java.includes('private final ExecutorService vaultCryptoExecutor = Executors.newSingleThreadExecutor();'));
  assert.ok(java.includes('public boolean webdavHttpRequestAsync('));
  assert.ok(java.includes('public boolean vaultAesCbcAsync('));
  assert.ok(java.includes('webdavExecutor.shutdownNow();'));
  assert.ok(java.includes('vaultCryptoExecutor.shutdownNow();'));
  assert.ok(java.includes('if(!r||!r.style)return;'));

  const vmp = read('tools/vmp_shield.js');
  for (const sym of ['__onWebdavHttpDone', 'webdavHttpRequestAsync', '__onVaultCryptoDone', 'vaultAesCbcAsync']) {
    assert.ok(vmp.includes("'" + sym + "'"), 'VMP RESERVED_NAMES 必须保留 ' + sym);
  }
});

test('5. maybeWarmMarineDict 移动端必须真正等待 9s 后才进入 requestIdleCallback', () => {
  const src = read('src/app/10_10_state_core_init.js');
  const start = src.indexOf('  maybeWarmMarineDict() {');
  const end = src.indexOf('  /**\n   * 统一判断题目是否为多选题');
  assert.ok(start !== -1 && end > start);
  const methodSrc = src.slice(start, end);

  const scheduledTimers = [];
  let idleCalls = 0;
  let ensureCalls = 0;
  const ctx = vm.createContext({
    window: {
      __SecurityEngine: {},
      requestIdleCallback: (fn) => { idleCalls++; fn(); }
    },
    document: {
      hidden: false,
      body: { classList: { contains: () => false } },
      addEventListener() {},
      removeEventListener() {}
    },
    navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 11)' },
    MarineDictLoader: { ensure: () => { ensureCalls++; } },
    setTimeout: (fn, ms) => { scheduledTimers.push({ fn, ms }); return scheduledTimers.length; }
  });
  const Cls = vm.runInContext('class App {' + methodSrc + '}; App', ctx);
  const app = new Cls();
  app.currentList = [{ stem: 'What is the main function of a diesel engine governor?' }];
  app.maybeWarmMarineDict();

  assert.equal(idleCalls, 0, '刚进入页面时不得立刻调用 requestIdleCallback');
  assert.equal(ensureCalls, 0, '刚进入页面时不得立刻加载 dictionary.js');
  assert.equal(scheduledTimers.length, 1);
  assert.equal(scheduledTimers[0].ms, 9000);

  scheduledTimers[0].fn();
  assert.equal(idleCalls, 1, '9 秒延迟到期后才进入 requestIdleCallback');
  assert.equal(ensureCalls, 1);
});

test('6. decodeBankRecord 旧明文库升级使用 setTimeout 延后而非立即微任务', () => {
  const src = read('src/shell_importer/50_20_import_main_flow.js');
  const start = src.indexOf('  async function decodeBankRecord(');
  const end = src.indexOf('  /**\n   * 按需从 IndexedDB 单条读取并水合指定 ID 的完整题库。');
  assert.ok(start !== -1 && end > start);
  const fnSrc = src.slice(start, end);

  assert.equal(fnSrc.includes('Promise.resolve().then('), false, '不得在冷启动微任务阶段立即执行 Vault 加密升级');
  assert.ok(fnSrc.includes('_pendingVaultUpgrades'), '应去重避免重复排队升级');
  assert.ok(fnSrc.includes('}, 10000);'), '应延后 10 秒再触发旧明文库升级');
});

test('7. shell_bootstrap withTimeout 在任务提前完成时必须 clearTimeout', async () => {
  const src = read('shell_bootstrap.js');
  const start = src.indexOf('  function withTimeout(');
  const end = src.indexOf('  // T2 双 Origin 无损迁移恢复逻辑');
  assert.ok(start !== -1 && end > start);
  const fnSrc = src.slice(start, end);

  let cleared = 0;
  let warned = 0;
  const ctx = vm.createContext({
    Promise,
    console: { warn: () => { warned++; } },
    setTimeout: () => 42,
    clearTimeout: (id) => { if (id === 42) cleared++; }
  });
  const withTimeout = vm.runInContext(fnSrc + '; withTimeout', ctx);
  const res = await withTimeout(Promise.resolve('ok'), 8000, 'fallback', '测试任务');
  assert.equal(res, 'ok');
  assert.equal(cleared, 1, 'Promise 提前完成时必须清除超时定时器');
  assert.equal(warned, 0);
});
