// tests/p0_storage_and_lazy_bank.test.js
// P0 存储架构升级（笔迹/笔记迁入 IndexedDB 解除 5MB 限制）与题库按需懒加载回归测试
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

/**
 * 构建符合浏览器事务语义的内存级 IndexedDB Mock，支持多库/多表、版本升级与游标遍历。
 */
function createMemoryIndexedDB() {
  const databases = new Map(); // name -> { version, stores: Map<storeName, { keyPath, data: Map }> }

  function cloneVal(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }

  function makeRequest(executor) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      } catch (err) {
        req.error = err;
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
            objectStoreNames: {
              contains(sName) { return dbMeta.stores.has(sName); }
            },
            createObjectStore(sName, opts = {}) {
              if (!dbMeta.stores.has(sName)) {
                dbMeta.stores.set(sName, { keyPath: opts.keyPath || null, data: new Map() });
              }
              return { name: sName };
            },
            transaction(storeNames, mode = 'readonly') {
              const names = Array.isArray(storeNames) ? storeNames : [storeNames];
              const tx = {
                mode,
                error: null,
                oncomplete: null,
                onerror: null,
                onabort: null,
                _pending: 0,
                _scheduleComplete() {
                  if (tx._completeScheduled) return;
                  tx._completeScheduled = true;
                  const tryFinish = () => {
                    if (tx._pending > 0) {
                      queueMicrotask(tryFinish);
                      return;
                    }
                    if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
                  };
                  queueMicrotask(tryFinish);
                },
                objectStore(sName) {
                  const sDef = dbMeta.stores.get(sName);
                  if (!sDef) throw new Error(`ObjectStore not found: ${sName}`);
                  tx._scheduleComplete();
                  const wrapOp = (fn) => {
                    tx._pending++;
                    const opReq = { result: undefined, error: null, onsuccess: null, onerror: null };
                    queueMicrotask(() => {
                      try {
                        opReq.result = fn();
                        if (typeof opReq.onsuccess === 'function') opReq.onsuccess({ target: opReq });
                      } catch (err) {
                        opReq.error = err;
                        tx.error = err;
                        if (typeof opReq.onerror === 'function') opReq.onerror({ target: opReq });
                        if (typeof tx.onerror === 'function') tx.onerror({ target: tx });
                      } finally {
                        tx._pending--;
                      }
                    });
                    return opReq;
                  };

                  return {
                    get(k) {
                      return wrapOp(() => {
                        const v = sDef.data.get(k);
                        return v !== undefined ? cloneVal(v) : undefined;
                      });
                    },
                    getAll() {
                      return wrapOp(() => Array.from(sDef.data.values()).map(cloneVal));
                    },
                    getAllKeys() {
                      return wrapOp(() => Array.from(sDef.data.keys()));
                    },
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
                      return wrapOp(() => {
                        sDef.data.delete(k);
                        return undefined;
                      });
                    },
                    openCursor() {
                      const entries = Array.from(sDef.data.entries());
                      let idx = 0;
                      const cReq = { result: null, error: null, onsuccess: null, onerror: null };
                      tx._pending++;
                      const emitNext = () => {
                        queueMicrotask(() => {
                          try {
                            if (idx >= entries.length) {
                              cReq.result = null;
                              if (typeof cReq.onsuccess === 'function') cReq.onsuccess({ target: cReq });
                              tx._pending--;
                              return;
                            }
                            const [k, v] = entries[idx++];
                            cReq.result = {
                              key: k,
                              value: cloneVal(v),
                              continue() { emitNext(); }
                            };
                            if (typeof cReq.onsuccess === 'function') cReq.onsuccess({ target: cReq });
                          } catch (err) {
                            cReq.error = err;
                            tx._pending--;
                            if (typeof cReq.onerror === 'function') cReq.onerror({ target: cReq });
                          }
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
            if (typeof req.onupgradeneeded === 'function') {
              req.onupgradeneeded({ target: req });
            }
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

function createMiniDom() {
  const domMap = new Map();
  function parseMiniHtml(html, makeElFn) {
    const rootChildren = [];
    const tagRe = /<(div|span|button|strong|svg|p|i|b)\b([^>]*)>/gi;
    let m;
    while ((m = tagRe.exec(html))) {
      const node = makeElFn('');
      node.tagName = m[1].toUpperCase();
      const attrs = m[2];
      const clsM = /class="([^"]*)"/.exec(attrs);
      if (clsM) clsM[1].split(/\s+/).filter(Boolean).forEach(c => node._classes.add(c));
      node.className = [...node._classes].join(' ');
      const idM = /id="([^"]*)"/.exec(attrs);
      if (idM) node.id = idM[1];
      const dataRe = /data-([a-z0-9-]+)="([^"]*)"/g;
      let dm;
      while ((dm = dataRe.exec(attrs))) {
        const dk = dm[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        node.dataset[dk] = dm[2];
      }
      rootChildren.push(node);
    }
    return rootChildren;
  }
  function matchSelector(node, sel) {
    if (!sel) return false;
    if (sel.startsWith('.')) {
      return (node._classes && node._classes.has(sel.slice(1))) ||
        (typeof node.className === 'string' && node.className.split(/\s+/).includes(sel.slice(1)));
    }
    if (sel.startsWith('#')) return node.id === sel.slice(1);
    return false;
  }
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
      click() {
        (el._listeners.click || []).forEach(fn =>
          fn({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} })
        );
      },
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
      removeChild() {},
      scrollIntoView() {},
      focus() {},
      querySelector(sel) { return el.querySelectorAll(sel)[0] || makeEl(); },
      querySelectorAll(sel) {
        const res = [];
        const seen = new Set();
        function walk(node) {
          for (const ch of (node.children || [])) {
            if (matchSelector(ch, sel) && !seen.has(ch)) { seen.add(ch); res.push(ch); }
            walk(ch);
          }
          if ((!node.children || node.children.length === 0) && node._htmlNodes) {
            for (const ch of node._htmlNodes) {
              if (matchSelector(ch, sel) && !seen.has(ch)) { seen.add(ch); res.push(ch); }
            }
          }
        }
        walk(el);
        return res;
      },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (matchSelector(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      _innerHTML: '',
      _htmlNodes: [],
      get innerHTML() { return el._innerHTML; },
      set innerHTML(v) {
        el._innerHTML = String(v || '');
        el._htmlNodes = parseMiniHtml(el._innerHTML, makeEl);
        el.children = [];
      },
      textContent: '',
      value: ''
    };
    return el;
  }
  const getEl = (id) => {
    if (!domMap.has(id)) domMap.set(id, makeEl(id));
    return domMap.get(id);
  };
  return { makeEl, getEl };
}

function createSandbox(idb, initialLs = {}) {
  const { makeEl, getEl } = createMiniDom();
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
    indexedDB: idb,
    localStorage: localStorageMock,
    navigator: { userAgent: 'node-test' },
    requestAnimationFrame: (fn) => fn(),
    matchMedia: () => ({ matches: false }),
    document: {
      readyState: 'complete',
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
  ctx.window.addEventListener = () => {};
  ctx.window.removeEventListener = () => {};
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

test('P0 存储架构与题库按需懒加载专项测试', async (t) => {
  await t.test('1. ShellUserStore 自动将 localStorage 旧笔记与单题/整库笔迹无损迁入 IndexedDB 并清理旧键', async () => {
    const idb = createMemoryIndexedDB();
    const oldInk1 = { v: 1, strokes: [{ t: 'pen', c: '#e5484d', w: 3, p: [0.1, 0.2, 0.3, 0.4] }] };
    const oldInkSingle = { v: 1, strokes: [{ t: 'hl', c: '#f5b301', w: 14, p: [0.2, 0.3, 0.5, 0.6] }] };
    const multiUnderInk = { v: 1, strokes: [{ t: 'pen', c: '#3b82f6', w: 3, p: [0.4, 0.4, 0.6, 0.6] }] };

    const ctx = createSandbox(idb, {
      'quiz_notes_v1_bank_1': JSON.stringify({ q1: { text: '老笔记1', updatedAt: 100 }, q2: { text: '会被覆盖的旧笔记', updatedAt: 100 } }),
      'quiz_ink_v1_bank_1': JSON.stringify({ q1: oldInk1 }),
      'ink_bank_1_q2': JSON.stringify(oldInkSingle),
      'quiz_answers_v2_imp_a_b': JSON.stringify({ q_x_y: { answered: true, isCorrect: true } }),
      'ink_imp_a_b_q_x_y': JSON.stringify(multiUnderInk),
      'quiz_theme_mode': 'eye'
    });

    loadScripts(ctx, ['bank_cleaner.js', 'shell_importer.js']);

    // 预置一条 user_kv 里已有的新笔记，确认迁移不会把新数据覆盖回旧数据
    await ctx.ShellUserStore.set('notes:bank_1', { q2: { text: 'IDB里的最新笔记', updatedAt: 999 } });
    await ctx.ShellUserStore.flush();

    const ok = await ctx.ShellUserStore.preloadAll();
    assert.strictEqual(ok, true);

    const notes1 = ctx.ShellUserStore.getSync('notes:bank_1', {});
    assert.strictEqual(notes1.q1.text, '老笔记1', '应自动补入 localStorage 里的历史笔记');
    assert.strictEqual(notes1.q2.text, 'IDB里的最新笔记', 'IDB 中已有的同 qid 新笔记必须保留不被旧数据覆盖');

    const ink1 = ctx.ShellUserStore.getSync('ink:bank_1', {});
    assert.strictEqual(ink1.q1.strokes.length, 1, '应迁入整库笔迹');
    assert.strictEqual(ink1.q2.strokes.length, 1, '应合并单题笔迹槽 ink_bank_1_q2');

    const inkMulti = ctx.ShellUserStore.getSync('ink:imp_a_b', {});
    assert.strictEqual(inkMulti.q_x_y.strokes.length, 1, '含多个下划线的 bankId 与 qid 必须精准拆分迁移');

    const lsRaw = ctx.localStorage._raw;
    assert.strictEqual(lsRaw['quiz_notes_v1_bank_1'], undefined, '迁移成功后应清理 quiz_notes_v1_*');
    assert.strictEqual(lsRaw['quiz_ink_v1_bank_1'], undefined, '迁移成功后应清理 quiz_ink_v1_*');
    assert.strictEqual(lsRaw['ink_bank_1_q2'], undefined, '迁移成功后应清理 ink_bank_1_q2');
    assert.strictEqual(lsRaw['ink_imp_a_b_q_x_y'], undefined, '迁移成功后应清理 ink_imp_a_b_q_x_y');
    assert.strictEqual(lsRaw['quiz_theme_mode'], 'eye', '普通轻量配置不得被误删');
  });

  await t.test('2. 笔记与手写笔迹写入直达 IndexedDB、零 localStorage 膨胀且支持跨机备份恢复', async () => {
    const idb = createMemoryIndexedDB();
    const ctx = createSandbox(idb);
    loadScripts(ctx, ['bank_cleaner.js', 'shell_importer.js']);

    const bankA = {
      id: 'b_a', name: '主机题库', shortName: '主机',
      chapters: [{ id: 'c1', title: '第一章' }],
      questions: [
        { id: 'q1', chapterId: 'c1', type: 'single', question: '题目1', options: ['A. 1', 'B. 2'], answer: 'A' },
        { id: 'q2', chapterId: 'c1', type: 'single', question: '题目2', options: ['A. 1', 'B. 2'], answer: 'B' }
      ]
    };
    await ctx.ShellImporter.importBankDirect(bankA);
    await ctx.ShellUserStore.preloadAll();
    ctx.QUESTION_BANKS = [bankA];

    loadScripts(ctx, ['app.js']);
    const app = vm.runInContext('new QuizApp()', ctx);
    ctx.app = app;

    // 1) 写题目笔记并立即冲盘
    app.getCurrentBankNotes()['q1'] = { text: '超长详细笔记'.repeat(50), updatedAt: Date.now() };
    app.saveBankNotes('b_a');
    app.flushAllPendingSaves();
    await ctx.ShellUserStore.flush();

    assert.strictEqual(ctx.localStorage.getItem('quiz_notes_v1_b_a'), null, '笔记绝不再写入 localStorage 占用 5MB 配额');
    assert.ok(ctx.ShellUserStore.getSync('notes:b_a').q1.text.includes('超长详细笔记'), '笔记应写入 ShellUserStore 内存并落盘 IDB');

    // Existing ink records remain inert until the bank is removed.
    await ctx.ShellUserStore.set('ink:b_a', { q1: { strokes: [] } });
    // 3) 备份导出应同时包含笔记与笔迹
    const payload = app.buildBackupPayload();
    assert.ok(payload.banks['b_a'].notes.q1, '备份必须包含 IndexedDB 里的笔记');
    assert.strictEqual(payload.banks.b_a.inks, undefined, '新备份不携带历史笔迹');

    // 4) 验证备份恢复清空与按题库名称跨机恢复笔迹
    app.applyBackupPayload({ version: 1, banks: { 'b_a': { name: '主机题库', answers: {}, favorites: {}, wrongCounts: {}, notes: {} } } });
    await ctx.ShellUserStore.flush();
    assert.ok(ctx.ShellUserStore.getSync('ink:b_a', null).q1, '恢复学习记录不触碰闲置旧笔迹');

    const crossPayload = {
      version: 1,
      banks: {
        'other_device_id': {
          name: '主机题库',
          answers: {}, favorites: {}, wrongCounts: {},
          notes: {},
          inks: { q2: { v: 1, strokes: [{ t: 'hl', c: '#f5b301', w: 14, p: [0.2, 0.2, 0.4, 0.4] }] } }
        }
      }
    };
    app.applyBackupPayload(crossPayload);
    await ctx.ShellUserStore.flush();
    const restoredInk = ctx.ShellUserStore.getSync('ink:b_a', {});
    assert.strictEqual(restoredInk.q2, undefined, '跨机旧备份笔迹不写入 IDB');
  });

  await t.test('3. 导入 3 门题库后冷启动仅加载当前激活题库，切库按需水合并卸载旧库内存', async () => {
    const idb = createMemoryIndexedDB();
    const ctx = createSandbox(idb);
    loadScripts(ctx, ['bank_cleaner.js', 'shell_importer.js']);

    const makeBank = (id, name, qPrefix, count) => ({
      id, name, shortName: name.slice(0, 2),
      chapters: [{ id: id + '_c1', title: '第一章' }],
      questions: Array.from({ length: count }, (_, idx) => ({
        id: `${qPrefix}_${idx + 1}`,
        chapterId: id + '_c1',
        type: 'single',
        question: `${name}-题目${idx + 1}`,
        options: ['A. 对', 'B. 错'],
        answer: 'A'
      }))
    });

    await ctx.ShellImporter.importBankDirect(makeBank('b1', '主推进动力', 'z', 4));
    await ctx.ShellImporter.importBankDirect(makeBank('b2', '船舶辅机', 'f', 6));
    await ctx.ShellImporter.importBankDirect(makeBank('b3', '船舶电气', 'd', 5));

    await ctx.ShellUserStore.preloadAll();
    const lazyList = await ctx.ShellImporter.loadBanksLazy('b2');
    assert.strictEqual(lazyList.length, 3);
    const b1 = lazyList.find(b => b.id === 'b1');
    const b2 = lazyList.find(b => b.id === 'b2');
    const b3 = lazyList.find(b => b.id === 'b3');

    assert.strictEqual(b2._lazyStub, false, '首选激活题库 b2 必须完整水合');
    assert.strictEqual(b2.questions.length, 6);
    assert.strictEqual(b1._lazyStub, true, '非激活题库 b1 必须处于 _lazyStub 占位态');
    assert.strictEqual(b1.questions.length, 0, '非激活题库 b1 正文必须为空以节省内存');
    assert.strictEqual(b1.questionCount, 4, 'b1 占位必须保留准确总题数');
    assert.strictEqual(b3._lazyStub, true);
    assert.strictEqual(b3.questions.length, 0);
    assert.strictEqual(b3.questionCount, 5);

    // 挂载主程序并校验题库抽屉题数展示、BankCloud 状态及切库懒水合+卸载
    ctx.QUESTION_BANKS = lazyList;
    ctx.localStorage.setItem('quiz_last_state_v5', JSON.stringify({ bankId: 'b2', chapterId: 'all', index: 0 }));
    loadScripts(ctx, ['app.js', 'bank_cloud.js']);
    const app = vm.runInContext('new QuizApp()', ctx);
    ctx.app = app;

    assert.strictEqual(app.getBankQuestionCount(b1), 4);
    assert.strictEqual(app.getBankQuestionCount(b2), 6);
    assert.strictEqual(app.getBankQuestionCount(b3), 5);
    app.renderBankDrawerContent();
    assert.ok(ctx.getEl('banks-tab-list').innerHTML.includes('4 题'), '抽屉列表必须显示未水合题库的真实题数 4 题');
    assert.ok(ctx.getEl('banks-tab-list').innerHTML.includes('5 题'), '抽屉列表必须显示未水合题库的真实题数 5 题');

    // 切库至未加载正文的 b3
    const switchRes = await app.switchBank('b3');
    assert.strictEqual(switchRes, true);
    assert.strictEqual(String(app.currentBankId), 'b3');
    assert.strictEqual(b3._lazyStub, false, '切库后目标题库 b3 必须已水合');
    assert.strictEqual(b3.questions.length, 5, '切库后 b3 题目列表必须完整加载');
    assert.strictEqual(String(app.getCurrentQuestion().id), 'd_1', '应立即展示新库第一题');
    assert.strictEqual(b2._lazyStub, true, '切走后旧激活大题库 b2 必须自动卸载回 _lazyStub');
    assert.strictEqual(b2.questions.length, 0, '旧激活大题库 b2 的 questions 必须清空释放内存');
    assert.strictEqual(b2.questionCount, 6, '卸载后 b2 总题数仍需精确保持 6');
  });

  await t.test('4. 模拟 v1 老数据库游标自动迁移提取 bank_meta 并单库加载', async () => {
    const idb = createMemoryIndexedDB();
    // 用 version 1 仅建立老表 banks 并写入两条记录
    await new Promise((resolve, reject) => {
      const req = idb.open('quizshell_db', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('banks', { keyPath: 'id' });
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('banks', 'readwrite');
        const store = tx.objectStore('banks');
        store.put({
          id: 'v1_a', name: '老版题库A', importedAt: 10, count: 2,
          bank: { id: 'v1_a', name: '老版题库A', imported: true, importedAt: 10, chapters: [], questions: [{ id: '1', question: 'Q1', options: ['A.1', 'B.2'], answer: 'A' }, { id: '2', question: 'Q2', options: ['A.1', 'B.2'], answer: 'B' }] }
        });
        store.put({
          id: 'v1_b', name: '老版题库B', importedAt: 20, count: 1,
          bank: { id: 'v1_b', name: '老版题库B', imported: true, importedAt: 20, chapters: [], questions: [{ id: '3', question: 'Q3', options: ['A.1', 'B.2'], answer: 'A' }] }
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    const ctx = createSandbox(idb);
    loadScripts(ctx, ['bank_cleaner.js', 'shell_importer.js']);
    await ctx.ShellUserStore.preloadAll();
    const banks = await ctx.ShellImporter.loadBanksLazy('v1_b');

    assert.strictEqual(banks.length, 2);
    const a = banks.find(b => b.id === 'v1_a');
    const b = banks.find(b => b.id === 'v1_b');
    assert.strictEqual(a._lazyStub, true, '老库升级后未选中题库必须处于占位态');
    assert.strictEqual(a.questionCount, 2);
    assert.strictEqual(b._lazyStub, false, '老库升级后选中题库必须完整水合');
    assert.strictEqual(b.questions.length, 1);

    // 确认 bank_meta 表已落盘
    const metaStore = idb._databases.get('quizshell_db').stores.get('bank_meta');
    assert.strictEqual(metaStore.data.size, 2, '游标扫描后必须自动写入 bank_meta 供下次秒级读取');
  });

  await t.test('5. clearPendingSaveTimers 定时器完整清理与 desktop_app.py 单实例协议校验', () => {
    const idb = createMemoryIndexedDB();
    const ctx = createSandbox(idb);
    loadScripts(ctx, ['app.js']);
    const app = vm.runInContext('new QuizApp()', ctx);

    const timerKeys = [
      '_saveAnswersTimer', '_saveFavTimer', '_saveWrongTimer', '_saveNotesTimer',
      '_saveCausesTimer', '_saveDailyStatsTimer', '_savePlaylistsTimer'
    ];
    timerKeys.forEach(k => {
      app[k] = setTimeout(() => {}, 10000);
    });
    app.clearPendingSaveTimers();
    timerKeys.forEach(k => {
      assert.strictEqual(app[k], null, `${k} 必须被 clearPendingSaveTimers 置空`);
    });

    const desktopPy = [
      path.join(ROOT, 'desktop_app.py'),
      ...fs.readdirSync(path.join(ROOT, 'desktop')).filter(f => f.endsWith('.py')).sort().map(f => path.join(ROOT, 'desktop', f))
    ].map(fp => fs.readFileSync(fp, 'utf8')).join('\n');
    assert.ok(desktopPy.includes("/__api/ping"), 'desktop_app.py 必须实现 /__api/ping 健康探测接口');
    assert.ok(desktopPy.includes("/__api/wakeup_import"), 'desktop_app.py 必须实现 /__api/wakeup_import 单实例唤醒导入接口');
    assert.ok(desktopPy.includes('def _try_handoff_to_running_instance('), 'desktop_app.py 必须实现运行中实例探测与移交函数');
  });
});
