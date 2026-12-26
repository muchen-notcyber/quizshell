// tests/step1_p0_safety_and_persistence.test.js
// Step 1 核心 P0 数据防清零与安全止血专项回归测试套件 (覆盖 14 项 P0 修复)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const net = require('net');
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

/** 构建内存级 IndexedDB Mock（支持可选操作延迟，用于模拟慢速 preloadAll） */
function createMemoryIndexedDB(options = {}) {
  const databases = new Map();
  let getAllDelayMs = Number(options.getAllDelayMs) || 0;

  function cloneVal(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }

  return {
    _databases: databases,
    setGetAllDelay(ms) { getAllDelayMs = Number(ms) || 0; },
    open(name, version = 1) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        try {
          let dbMeta = databases.get(name);
          const isNew = !dbMeta;
          if (isNew) {
            dbMeta = { version: 0, stores: new Map() };
            databases.set(name, dbMeta);
          }
          const needsUpgrade = isNew || (version > dbMeta.version);

          const makeDbHandle = () => ({
            name,
            version: dbMeta.version,
            close() {},
            objectStoreNames: { contains(sName) { return dbMeta.stores.has(sName); } },
            createObjectStore(sName, opts = {}) {
              if (!dbMeta.stores.has(sName)) {
                dbMeta.stores.set(sName, { keyPath: opts.keyPath || null, data: new Map() });
              }
              return { name: sName };
            },
            transaction(storeNames, mode = 'readonly') {
              const tx = {
                mode,
                error: null,
                oncomplete: null,
                onerror: null,
                onabort: null,
                _pending: 0,
                _completeScheduled: false,
                _scheduleComplete() {
                  if (tx._completeScheduled || tx._pending > 0) return;
                  tx._completeScheduled = true;
                  queueMicrotask(() => {
                    if (tx._pending === 0 && typeof tx.oncomplete === 'function') {
                      tx.oncomplete({ target: tx });
                    } else {
                      tx._completeScheduled = false;
                    }
                  });
                },
                objectStore(sName) {
                  const sDef = dbMeta.stores.get(sName);
                  if (!sDef) throw new Error(`ObjectStore not found: ${sName}`);
                  const wrapOp = (fn, extraDelay = 0) => {
                    tx._pending++;
                    const opReq = { result: undefined, error: null, onsuccess: null, onerror: null };
                    const run = () => {
                      try {
                        opReq.result = fn();
                        if (typeof opReq.onsuccess === 'function') opReq.onsuccess({ target: opReq });
                      } catch (err) {
                        opReq.error = err;
                        tx.error = err;
                        if (typeof opReq.onerror === 'function') opReq.onerror({ target: opReq });
                        if (typeof tx.onerror === 'function') tx.onerror({ target: opReq });
                      } finally {
                        tx._pending--;
                        if (tx._pending === 0) tx._scheduleComplete();
                      }
                    };
                    if (extraDelay > 0) setTimeout(run, extraDelay);
                    else queueMicrotask(run);
                    return opReq;
                  };
                  return {
                    get(k) { return wrapOp(() => { const v = sDef.data.get(k); return v !== undefined ? cloneVal(v) : undefined; }); },
                    getAll() { return wrapOp(() => Array.from(sDef.data.values()).map(cloneVal), getAllDelayMs); },
                    getAllKeys() { return wrapOp(() => Array.from(sDef.data.keys())); },
                    put(val) {
                      if (mode !== 'readwrite') throw new Error('ReadOnlyError');
                      return wrapOp(() => {
                        const key = sDef.keyPath ? val[sDef.keyPath] : undefined;
                        sDef.data.set(key, cloneVal(val));
                        return key;
                      });
                    },
                    delete(k) {
                      if (mode !== 'readwrite') throw new Error('ReadOnlyError');
                      return wrapOp(() => { sDef.data.delete(k); return undefined; });
                    },
                    openCursor() {
                      const entries = Array.from(sDef.data.entries());
                      let idx = 0;
                      const cReq = { result: null, error: null, onsuccess: null, onerror: null };
                      tx._pending++;
                      const emitNext = () => {
                        queueMicrotask(() => {
                          if (idx >= entries.length) {
                            cReq.result = null;
                            if (typeof cReq.onsuccess === 'function') cReq.onsuccess({ target: cReq });
                            tx._pending--;
                            if (tx._pending === 0) tx._scheduleComplete();
                            return;
                          }
                          const [k, v] = entries[idx++];
                          cReq.result = { key: k, value: cloneVal(v), continue() { emitNext(); } };
                          if (typeof cReq.onsuccess === 'function') cReq.onsuccess({ target: cReq });
                        });
                      };
                      emitNext();
                      return cReq;
                    }
                  };
                }
              };
              return tx;
            }
          });

          const handle = makeDbHandle();
          req.result = handle;
          if (needsUpgrade) {
            dbMeta.version = version;
            handle.version = version;
            if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
          }
          if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
        } catch (err) {
          req.error = err;
          if (typeof req.onerror === 'function') req.onerror({ target: req });
        }
      });
      return req;
    }
  };
}

function createSandbox(idb, initialLs = {}) {
  const domMap = new Map();
  const winListeners = new Map();
  function makeEl(id = '') {
    const el = {
      id,
      tagName: 'DIV',
      dataset: {},
      style: { setProperty() {}, display: '', width: '', height: '' },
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
      _listeners: {},
      addEventListener(ev, fn) { (el._listeners[ev] = el._listeners[ev] || []).push(fn); },
      removeEventListener() {},
      click() { (el._listeners.click || []).forEach(fn => fn({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} })); },
      setAttribute(k, v) {
        if (k.startsWith('data-')) {
          const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          el.dataset[dk] = String(v);
        }
      },
      getAttribute() { return null; },
      removeAttribute() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; },
      getContext() {
        return {
          setTransform() {}, clearRect() {}, scale() {}, save() {}, restore() {},
          beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, stroke() {}, arc() {}, fill() {}
        };
      },
      children: [],
      clientWidth: 400,
      clientHeight: 400,
      parentElement: null,
      appendChild(c) {
        if (c && c._fragChildren) c._fragChildren.forEach(x => el.appendChild(x));
        else if (c) { c.parentElement = el; el.children.push(c); }
        return c;
      },
      insertBefore(c) { return el.appendChild(c); },
      insertAdjacentHTML(_pos, html) { el._adjacentHtml = (el._adjacentHtml || '') + String(html || ''); },
      remove() {},
      removeChild() {},
      scrollIntoView() {},
      focus() {},
      querySelector() { return makeEl(); },
      querySelectorAll() { return []; },
      closest() { return null; },
      _innerHTML: '',
      get innerHTML() { return el._innerHTML; },
      set innerHTML(v) { el._innerHTML = String(v || ''); },
      textContent: '',
      value: ''
    };
    return el;
  }
  const getEl = (id) => {
    if (!domMap.has(id)) domMap.set(id, makeEl(id));
    return domMap.get(id);
  };

  const lsData = Object.assign({}, initialLs);
  const localStorageMock = {
    get length() { return Object.keys(lsData).length; },
    key(i) { return Object.keys(lsData)[i] ?? null; },
    getItem(k) { return Object.prototype.hasOwnProperty.call(lsData, k) ? lsData[k] : null; },
    setItem(k, v) { lsData[k] = String(v); },
    removeItem(k) { delete lsData[k]; },
    _raw: lsData
  };

  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    JSON,
    Math,
    Date,
    RegExp,
    Error,
    Uint8Array,
    DataView,
    TextDecoder,
    TextEncoder,
    URL,
    Blob: class FakeBlob { constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; } },
    AbortController,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    indexedDB: idb,
    localStorage: localStorageMock,
    navigator: { userAgent: 'node-test' },
    location: { search: '', hash: '', href: 'https://app.quizshell.local/index.html' },
    requestAnimationFrame: (fn) => fn(),
    matchMedia: () => ({ matches: false }),
    document: {
      readyState: 'complete',
      title: '尘的题库',
      head: makeEl('head'),
      documentElement: makeEl('html'),
      body: makeEl('body'),
      scrollingElement: makeEl('html'),
      getElementById: getEl,
      querySelector: (sel) => sel === '.card-main-col' ? getEl('card-main-col') : makeEl(),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      createElement: (tag) => { const e = makeEl(); e.tagName = String(tag || 'div').toUpperCase(); return e; },
      createDocumentFragment: () => ({ _fragChildren: [], appendChild(c) { this._fragChildren.push(c); } })
    },
    getEl
  };
  ctx.window = ctx;
  ctx.window.addEventListener = (ev, fn) => {
    if (!winListeners.has(ev)) winListeners.set(ev, []);
    winListeners.get(ev).push(fn);
  };
  ctx.window.removeEventListener = () => {};
  ctx.window.dispatchEvent = (ev) => {
    const list = winListeners.get(ev && ev.type) || [];
    list.forEach(fn => fn(ev));
    return true;
  };
  ctx.window.scrollTo = () => {};
  ctx.window.scrollBy = () => {};
  ctx.window.getSelection = () => ({ toString: () => '' });
  vm.createContext(ctx);
  return ctx;
}

function loadScripts(ctx, files) {
  for (const rel of files) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

test('Step 1 P0 数据防清零与安全止血全量回归测试', async (t) => {
  await t.test('P0-1: 新导题库懒加载历史记录，flushAllPendingSaves 不覆写清空且保护未加载题库', async () => {
    const idb = createMemoryIndexedDB();
    const ctx = createSandbox(idb);
    loadScripts(ctx, ['bank_cleaner.js', 'shell_importer.js']);

    // 预置 b_new 与 b_unloaded 的历史答题记录到 ShellUserStore（模拟先导备份后导题库）
    const existingNewAns = {
      q1: { selected: 'A', answered: true, isCorrect: true, wrongCount: 0 },
      q2: { selected: 'B', answered: true, isCorrect: false, wrongCount: 2 }
    };
    const existingUnloadedAns = {
      u1: { selected: 'C', answered: true, isCorrect: true, wrongCount: 0 }
    };
    await ctx.ShellUserStore.set('answers:b_new', existingNewAns);
    await ctx.ShellUserStore.set('answers:b_unloaded', existingUnloadedAns);
    await ctx.ShellUserStore.flush();
    await ctx.ShellUserStore.preloadAll();

    const bankInit = {
      id: 'b_init', name: '初始题库', shortName: '初始',
      chapters: [{ id: 'c1', title: '第一章' }],
      questions: [{ id: 'i1', chapterId: 'c1', type: 'single', question: '初始题', options: ['A.1', 'B.2'], answer: 'A' }]
    };
    await ctx.ShellImporter.importBankDirect(bankInit);
    ctx.QUESTION_BANKS = [bankInit];

    loadScripts(ctx, ['app.js']);
    const app = vm.runInContext('new QuizApp()', ctx);
    ctx.app = app;
    ctx.ShellImporter.initUI(app);

    // 1. 往 banks 里塞入一个尚未 loadBankData 的库 b_unloaded，验证 flushAllPendingSaves 不应写入 {}
    app.banks.push({ id: 'b_unloaded', name: '未加载库', chapters: [], questions: [], _lazyStub: true, questionCount: 1 });
    app.flushAllPendingSaves();
    await ctx.ShellUserStore.flush();
    assert.deepStrictEqual(ctx.ShellUserStore.getSync('answers:b_unloaded'), existingUnloadedAns, '未加载进内存的题库绝不能被 flushAllPendingSaves 覆写为空');

    // 2. 通过 ShellImporter 导入 b_new（触发 afterImport）再 flushAllPendingSaves
    const bankNew = {
      id: 'b_new', name: '后导入题库', shortName: '后导',
      chapters: [{ id: 'c1', title: '第一章' }],
      questions: [
        { id: 'q1', chapterId: 'c1', type: 'single', question: '题1', options: ['A.1', 'B.2'], answer: 'A' },
        { id: 'q2', chapterId: 'c1', type: 'single', question: '题2', options: ['A.1', 'B.2'], answer: 'B' }
      ]
    };
    await ctx.ShellImporter.importAndApply(new TextEncoder().encode(JSON.stringify(bankNew)), 'b_new.json');
    app.flushAllPendingSaves();
    await ctx.ShellUserStore.flush();

    const afterStore = ctx.ShellUserStore.getSync('answers:b_new');
    assert.strictEqual(Object.keys(afterStore).length, 2, 'afterImport + flushAllPendingSaves 后历史答题条数必须零丢失');
    assert.strictEqual(afterStore.q1.selected, 'A');
    assert.strictEqual(afterStore.q2.wrongCount, 2);
  });

  await t.test('P0-2: 读取未缓存题库保留历史作答，旧自评入口下线', async () => {
    const idb = createMemoryIndexedDB();
    const ctx = createSandbox(idb);
    loadScripts(ctx, ['bank_cleaner.js', 'shell_importer.js']);

    const b2History = {};
    for (let i = 1; i <= 10; i++) {
      b2History['q' + i] = { selected: 'A', answered: true, isCorrect: true, wrongCount: 0 };
    }
    await ctx.ShellUserStore.set('answers:b2', b2History);
    await ctx.ShellUserStore.flush();
    await ctx.ShellUserStore.preloadAll();

    const b1 = { id: 'b1', name: '库1', chapters: [{ id: 'c1', title: '一' }], questions: [{ id: 'x1', chapterId: 'c1', type: 'single', question: 'Q', options: ['A.1', 'B.2'], answer: 'A' }] };
    const b2 = { id: 'b2', name: '库2', chapters: [{ id: 'c1', title: '一' }], questions: [{ id: 'q11', chapterId: 'c1', type: 'single', question: 'Q11', options: ['A.1', 'B.2'], answer: 'A' }] };
    ctx.QUESTION_BANKS = [b1, b2];
    loadScripts(ctx, ['fsrs_engine.js', 'app.js']);
    const app = vm.runInContext('new QuizApp()', ctx);
    ctx.app = app;

    // 模拟内存里尚未缓存 b2
    delete app.userAnswersMap['b2'];
    assert.equal(typeof app.setQuestionConfidence,'undefined');
    app.loadBankData('b2');
    app.userAnswersMap.b2.q11={selected:'A',answered:true,isCorrect:true,updatedAt:Date.now()};
    app.flushSaveBankAnswers('b2');
    await ctx.ShellUserStore.flush();

    const saved = ctx.ShellUserStore.getSync('answers:b2', {});
    assert.strictEqual(Object.keys(saved).length, 11, 'setQuestionConfidence 写回后必须保留原有 10 题并新增 q11 共 11 题');
    assert.strictEqual(saved.q1.selected, 'A');
    assert.strictEqual(saved.q11.selected, 'A');
  });

  await t.test('P0-3: preloadAll 未完成前调用 ShellUserStore.set 不销毁持久化数据且完成后自动同步', async () => {
    const idb = createMemoryIndexedDB();
    // 先写入一批历史记录到 IDB
    {
      const seedCtx = createSandbox(idb);
      loadScripts(seedCtx, ['bank_cleaner.js', 'shell_importer.js']);
      await seedCtx.ShellUserStore.set('answers:b1', {
        q1: { selected: 'A', answered: true, isCorrect: true },
        q2: { selected: 'B', answered: true, isCorrect: false }
      });
      await seedCtx.ShellUserStore.flush();
    }

    // 场景 A：新会话 preloadAll 尚未完成（_preloaded === false）且尚未启动，直接 set 单题
    {
      const ctx = createSandbox(idb);
      loadScripts(ctx, ['bank_cleaner.js', 'shell_importer.js']);
      assert.strictEqual(ctx.ShellUserStore.isPreloaded(), false);
      await ctx.ShellUserStore.set('answers:b1', { q3: { selected: 'C', answered: true, isCorrect: true } });
      await ctx.ShellUserStore.flush();
      const merged = ctx.ShellUserStore.getSync('answers:b1', {});
      assert.strictEqual(Object.keys(merged).length, 3, 'preloadAll 未开始时 set 不得销毁 IDB 原有 2 题');
      assert.strictEqual(merged.q1.selected, 'A');
      assert.strictEqual(merged.q3.selected, 'C');
    }

    // 场景 B：preloadAll 正在慢速执行中，前端超时先放行后作答 q4，等待 preloadAll 完成事件后融合
    {
      idb.setGetAllDelay(40);
      const ctx = createSandbox(idb);
      loadScripts(ctx, ['bank_cleaner.js', 'shell_importer.js']);
      const preloadPromise = ctx.ShellUserStore.preloadAll();
      assert.strictEqual(ctx.ShellUserStore.isPreloaded(), false);

      const b1 = { id: 'b1', name: '库1', chapters: [{ id: 'c1', title: '一' }], questions: [{ id: 'q4', chapterId: 'c1', type: 'single', question: 'Q4', options: ['A.1', 'B.2'], answer: 'A' }] };
      ctx.QUESTION_BANKS = [b1];
      loadScripts(ctx, ['app.js']);
      const app = vm.runInContext('new QuizApp()', ctx);
      ctx.app = app;

      // 在 preloadAll 完成前作答 1 题并落盘
      await ctx.ShellUserStore.set('answers:b1', { q4: { selected: 'D', answered: true, isCorrect: true } });
      const ok = await preloadPromise;
      await ctx.ShellUserStore.flush();

      assert.strictEqual(ok, true);
      assert.strictEqual(ctx.ShellUserStore.isPreloaded(), true);
      const finalAns = ctx.ShellUserStore.getSync('answers:b1', {});
      assert.strictEqual(Object.keys(finalAns).length, 4, '慢速 preloadAll 期间写入的 q4 应与原有 3 题无损融合为 4 题');
      assert.strictEqual(finalAns.q1.selected, 'A');
      assert.strictEqual(finalAns.q4.selected, 'D');
      assert.ok(app.userAnswersMap['b1'].q1, 'ShellUserStore:preloaded 事件必须把历史记录同步回 QuizApp 内存');
    }
  });


  await t.test('P0-6: sanitizeBackupVocabEntry 完整清洗保留合法 fsrs 并过滤 Infinity/NaN', async () => {
    const idb = createMemoryIndexedDB();
    const ctx = createSandbox(idb);
    loadScripts(ctx, ['app.js']);
    const app = vm.runInContext('new QuizApp()', ctx);

    const validCleaned = app.sanitizeBackupVocabEntry({
      word: 'governor',
      meaning: '调速器',
      fsrs: {
        state: 'review',
        stability: 12.5,
        difficulty: 4.8,
        elapsedDays: 3,
        scheduledDays: 12,
        reps: 4,
        lapses: 1,
        due: 1700000000000,
        lastReview: 1699000000000
      }
    });
    assert.ok(validCleaned && validCleaned.fsrs, '合法 fsrs 字段必须被保留');
    assert.strictEqual(validCleaned.fsrs.state, 'review');
    assert.strictEqual(validCleaned.fsrs.stability, 12.5);
    assert.strictEqual(validCleaned.fsrs.difficulty, 4.8);
    assert.strictEqual(validCleaned.fsrs.reps, 4);

    const dirtyCleaned = app.sanitizeBackupVocabEntry({
      word: 'turbocharger',
      meaning: '涡轮增压器',
      fsrs: {
        state: 2,
        stability: Infinity,
        difficulty: NaN,
        elapsedDays: -5,
        scheduledDays: 7,
        reps: 2.9,
        lapses: Infinity,
        due: 1700000000000,
        lastReview: NaN
      }
    });
    assert.ok(dirtyCleaned && dirtyCleaned.fsrs);
    assert.strictEqual(dirtyCleaned.fsrs.state, 2);
    assert.strictEqual(dirtyCleaned.fsrs.stability, undefined, 'Infinity stability 必须被过滤');
    assert.strictEqual(dirtyCleaned.fsrs.difficulty, undefined, 'NaN difficulty 必须被过滤');
    assert.strictEqual(dirtyCleaned.fsrs.elapsedDays, undefined, '负数 elapsedDays 必须被过滤');
    assert.strictEqual(dirtyCleaned.fsrs.lapses, undefined, 'Infinity lapses 必须被过滤');
    assert.strictEqual(dirtyCleaned.fsrs.lastReview, undefined, 'NaN lastReview 必须被过滤');
    assert.strictEqual(dirtyCleaned.fsrs.scheduledDays, 7);
    assert.strictEqual(dirtyCleaned.fsrs.reps, 2);
    assert.strictEqual(dirtyCleaned.fsrs.due, 1700000000000);
  });

  await t.test('P0-7 & P0-9: formatRichText XSS 消毒、renderSherpaVoices 转义与异步 saveFile 桥接', async () => {
    const idb = createMemoryIndexedDB();
    const ctx = createSandbox(idb);
    loadScripts(ctx, ['app.js']);
    const app = vm.runInContext('new QuizApp()', ctx);

    // 1. P0-9 formatRichText XSS 消毒
    const xssInput = '<img src="http://a.com/1.png" data-img-key="k1" onerror="alert(1)"><svg onload=alert(2)><circle/></svg><a href="javascript:evil()">x</a><b>安全</b><script>alert(3)</script>';
    const clean = app.formatRichText(xssInput);
    assert.ok(!/onerror/i.test(clean), '必须剥离 onerror 事件');
    assert.ok(!/<svg/i.test(clean), '必须剥离 svg 标签');
    assert.ok(!/<script/i.test(clean), '必须剥离 script 标签');
    assert.ok(!/javascript:/i.test(clean), '必须阻断 javascript: 协议');
    assert.ok(clean.includes('https://a.com/1.png'), 'http:// 图片链接必须升级为 https://');
    assert.ok(clean.includes('data-img-key="k1"'), '必须保留 data-img-key 安全属性');
    assert.ok(clean.includes('<b>安全</b>'), '必须保留安全排版标签 <b>');

    // 2. P0-9 renderSherpaVoices 转义
    const listEl = ctx.getEl('sherpa-voice-list');
    ctx.__SecurityEngine = {
      sherpaStatus: () => JSON.stringify({
        ready: false,
        voice: 'v1',
        engineError: '<img src=x onerror=alert(1)>',
        voices: [{ id: 'v1" onclick="alert(1)', name: '<script>x</script>女声', sizeMB: 20, installed: true, builtin: true }]
      }),
      saveFile: async (name, content) => {
        if (String(name).includes('cancel')) return { ok: false, canceled: true };
        return { ok: true, canceled: false, path: 'D:\\export\\' + name };
      }
    };
    app.renderSherpaVoices();
    assert.ok(!listEl.innerHTML.includes('<script>x</script>'), 'renderSherpaVoices 必须转义音色名称中的 script');
    assert.ok(!listEl.innerHTML.includes('" onclick="'), 'renderSherpaVoices 必须转义属性中的引号');
    assert.ok(listEl._adjacentHtml && !listEl._adjacentHtml.includes('<img src=x'), 'engineError 必须转义 HTML');

    // 3. P0-7 downloadBackupJson / exportDiagnostics / downloadWrongCardImage 异步桥兼容
    let lastToast = '';
    app.showToast = (m) => { lastToast = m; };
    app.dom.backupExportText = { value: '{"version":1}' };
    await app.downloadBackupJson();
    assert.ok(lastToast.includes('已保存'), 'Promise {ok:true} 应提示已保存: ' + lastToast);

    await app.exportDiagnostics();
    assert.ok(lastToast.includes('已导出诊断信息'), 'exportDiagnostics 异步保存应成功提示: ' + lastToast);

    app.dom.wrongCardCanvas = { toDataURL: () => 'data:image/png;base64,iVBORw0KGgo=' };
    await app.downloadWrongCardImage();
    assert.ok(lastToast.includes('已保存'), 'downloadWrongCardImage 异步保存应成功提示: ' + lastToast);
  });

  await t.test('P0-11, P0-12, P0-13: activation_server 畸形 URL 防崩、AI 模型白名单/真 IP 限额、管理端暴破退避', async () => {
    const serverPort = await getFreePort();
    const mockUpstreamPort = await getFreePort();
    const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qs_act_srv_'));

    const receivedModels = [];
    const mockUpstream = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          receivedModels.push(parsed.model);
        } catch (_) {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
      });
    });
    await new Promise(r => mockUpstream.listen(mockUpstreamPort, '127.0.0.1', r));

    const adminToken = 'test_admin_secret_12345';
    const child = spawn(process.execPath, [
      path.join(ROOT, 'tools', 'activation_server.js'),
      '--port', String(serverPort),
      '--data', tmpDataDir,
      '--token', adminToken,
      '--trust-proxy'
    ], {
      cwd: ROOT,
      env: Object.assign({}, process.env, {
        AI_UPSTREAM_URL: `http://127.0.0.1:${mockUpstreamPort}`,
        AI_UPSTREAM_KEY: 'sk-mock-key',
        AI_DEFAULT_MODEL: 'deepseek-chat',
        AI_ALLOWED_MODELS: 'deepseek-chat',
        AI_DAILY_QUOTA: '1',
        AI_ALLOW_ANON: '1'
      }),
      stdio: ['ignore', 'pipe', 'pipe']
    });

    try {
      // 等待端口就绪
      await new Promise((resolve, reject) => {
        const deadline = Date.now() + 5000;
        const probe = () => {
          http.get(`http://127.0.0.1:${serverPort}/api/health`, (res) => {
            res.resume();
            resolve();
          }).on('error', () => {
            if (Date.now() > deadline) return reject(new Error('activation_server 启动超时'));
            setTimeout(probe, 60);
          });
        };
        probe();
      });

      // 1. P0-11: 发送原始畸形请求行 GET //[::1 HTTP/1.1
      const malformedResp = await new Promise((resolve, reject) => {
        const sock = net.connect(serverPort, '127.0.0.1', () => {
          sock.write('GET //[::1 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
        });
        let raw = '';
        sock.on('data', d => { raw += d.toString('utf8'); });
        sock.on('end', () => resolve(raw));
        sock.on('error', reject);
      });
      assert.ok(malformedResp.startsWith('HTTP/1.1 400'), '畸形 URL 应返回 400 而非打崩进程: ' + malformedResp.split('\r\n')[0]);

      // 确认进程仍在健康服务
      const healthRes = await fetch(`http://127.0.0.1:${serverPort}/api/health`);
      assert.strictEqual(healthRes.status, 200, '收到畸形 URL 后服务端进程必须存活');

      // 2. P0-13: 未授权 model 拒绝
      const badModelRes = await fetch(`http://127.0.0.1:${serverPort}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Id': 'DEV_A', 'X-Real-IP': '10.0.0.1' },
        body: JSON.stringify({ model: 'expensive-reasoning-model', messages: [{ role: 'user', content: 'hi' }] })
      });
      assert.strictEqual(badModelRes.status, 400, '未在白名单的 model 必须返回 400 拒绝');
      const badModelJson = await badModelRes.json();
      assert.strictEqual(badModelJson.error, 'model_not_allowed');

      // 3. P0-13: 匿名模式第 1 次正常模型消耗额度（AI_DAILY_QUOTA=1），换 X-Device-Id 但同 IP 第 2 次必须被 429 拦截
      const okModelRes = await fetch(`http://127.0.0.1:${serverPort}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Id': 'DEV_FAKE_1', 'X-Real-IP': '10.0.0.2' },
        body: JSON.stringify({ model: 'deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
      });
      assert.strictEqual(okModelRes.status, 200);
      assert.deepStrictEqual(receivedModels, ['deepseek-chat']);

      const spoofDevRes = await fetch(`http://127.0.0.1:${serverPort}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Device-Id': 'DEV_FAKE_2', 'X-Real-IP': '10.0.0.2' },
        body: JSON.stringify({ model: 'deepseek-chat', messages: [{ role: 'user', content: 'hi' }] })
      });
      assert.strictEqual(spoofDevRes.status, 429, '匿名模式伪造新 X-Device-Id 不能绕过同 IP 每日配额');

      // 4. P0-12: 管理端连续 5 次错口令后第 6 次触发 429 锁定
      for (let i = 0; i < 5; i++) {
        const failAdm = await fetch(`http://127.0.0.1:${serverPort}/api/admin/stats`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Admin-Token': 'wrong', 'X-Real-IP': '10.0.0.9' },
          body: '{}'
        });
        assert.strictEqual(failAdm.status, 401);
      }
      const lockedAdm = await fetch(`http://127.0.0.1:${serverPort}/api/admin/stats`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': 'wrong', 'X-Real-IP': '10.0.0.9' },
        body: '{}'
      });
      assert.strictEqual(lockedAdm.status, 429, '管理端连续 5 次鉴权失败后必须触发 429 锁定');
    } finally {
      child.kill();
      if (typeof mockUpstream.closeAllConnections === 'function') mockUpstream.closeAllConnections();
      mockUpstream.close();
      try { fs.rmSync(tmpDataDir, { recursive: true, force: true }); } catch (_) {}
    }
  });

  await t.test('P0-14: activation.js 遇 502/429 JSON 错误走 14 天离线宽限而不清空激活状态', async () => {
    const idb = createMemoryIndexedDB();
    const devId = 'DEV:WIN_DEV_TEST_001';
    const validState = {
      h: crypto.createHash('sha256').update('QZ1234567890').digest('hex'),
      d: devId,
      t: Date.now() - 10000,
      v: Date.now() - 3600 * 1000 // 1 小时前刚验证过，在 14 天宽限期内
    };
    const ctx = createSandbox(idb, {
      quiz_act_dev_json: JSON.stringify({ base: 'https://act.example.com' }),
      quiz_device_uuid: devId,
      quiz_activation_state: JSON.stringify(validState)
    });
    // 本地 http://localhost 且不挂原生桥（hasBridge() === false），强制走真实 fetch -> apiVerify -> verifyState
    ctx.location = {
      search: '',
      hash: '',
      protocol: 'http:',
      hostname: 'localhost',
      host: 'localhost:8000',
      origin: 'http://localhost:8000',
      href: 'http://localhost:8000/index.html'
    };
    let fetchCalls = 0;
    ctx.fetch = async () => {
      fetchCalls++;
      return {
        ok: false,
        status: 502,
        json: async () => ({ ok: false, error: 'bad_gateway' })
      };
    };

    loadScripts(ctx, ['activation.js']);
    await ctx.ShellActivation.gate();

    assert.ok(fetchCalls >= 1, '必须真实触发 /api/verify 请求而非因 hasBridge/假键名直接跳过');
    assert.ok(ctx.localStorage.getItem('quiz_activation_state'), 'HTTP 502 JSON 时绝不能清空 localStorage 激活状态');
    assert.strictEqual(ctx.__ACTIVATION_GATE_ACTIVE, undefined, '在 14 天宽限期内应直接放行而不弹出激活门');
  });

  await t.test('P0-7, P0-8, P0-10: Python 桌面端静态路径拦截、迁移端口锁死与 save_file 桥接测试', () => {
    const pyRes = spawnSync('python', [path.join(ROOT, 'tests', 'test_desktop_step1_security.py')], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30000
    });
    assert.strictEqual(pyRes.status, 0, 'Python 桌面端安全单测失败:\n' + (pyRes.stderr || '') + '\n' + (pyRes.stdout || ''));
  });
});
