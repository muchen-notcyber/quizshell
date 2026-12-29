// tests/stage0_hardening.test.js
// 阶段 0（立竿见影）全量加固专项回归测试：
// 1) .bank HTML 白名单消毒（入库 + 渲染双保险）
// 2) OverlayStack 浮层栈（LIFO 同层退栈、高 z 优先、z-index CSS 令牌一致性）
// 3) 全真模考断点续考（防闪退丢卷、剩余时间冻结与恢复、交卷/放弃清草稿、过期清理）
// 4) sw.js 移出 1.6MB 词典阻塞 + ShellUserStore 全量收口与零 localStorage 膨胀
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function readRoot(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
}

function makeMockEl(id = '', tag = 'div') {
  const classes = new Set();
  const attrs = {};
  const listeners = {};
  const el = {
    id,
    tagName: tag.toUpperCase(),
    value: '',
    checked: false,
    hidden: false,
    disabled: false,
    textContent: '',
    _innerHTML: '',
    get innerHTML() { return this._innerHTML; },
    set innerHTML(v) { this._innerHTML = String(v || ''); },
    style: {
      display: '',
      width: '',
      setProperty() {},
      removeProperty() {}
    },
    dataset: {},
    children: [],
    scrollTop: 0,
    offsetWidth: 360,
    className: '',
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, f) => {
        const on = typeof f === 'boolean' ? f : !classes.has(c);
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains: c => classes.has(c)
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    addEventListener(ev, fn) { (listeners[ev] || (listeners[ev] = [])).push(fn); },
    removeEventListener(ev, fn) {
      if (listeners[ev]) listeners[ev] = listeners[ev].filter(f => f !== fn);
    },
    dispatch(ev, payload = {}) {
      (listeners[ev] || []).slice().forEach(fn => fn(payload));
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    remove() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() {}
  };
  return el;
}

function createFakeIndexedDb() {
  const stores = new Map([
    ['banks', new Map()],
    ['bank_meta', new Map()],
    ['user_kv', new Map()],
    ['bank_images', new Map()],
    ['search_index', new Map()]
  ]);
  const makeReq = (executor) => {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (req.onsuccess) req.onsuccess({ target: req });
      } catch (e) {
        req.error = e;
        if (req.onerror) req.onerror({ target: req });
      }
    });
    return req;
  };
  const dbObj = {
    version: 4,
    objectStoreNames: { contains: name => stores.has(name) },
    createObjectStore(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      return { createIndex() {} };
    },
    transaction(name) {
      const tx = { oncomplete: null, onerror: null, onabort: null };
      const names = Array.isArray(name) ? name : [name];
      const getMap = (n) => {
        if (!stores.has(n)) stores.set(n, new Map());
        return stores.get(n);
      };
      const wrapStoreFor = (n) => {
        const map = getMap(n);
        return {
          get: (k) => makeReq(() => map.get(k)),
          getAll: () => makeReq(() => Array.from(map.values())),
          getAllKeys: () => makeReq(() => Array.from(map.keys())),
          put: (val, k) => makeReq(() => {
            const key = k !== undefined ? k : (val && (val.key != null ? val.key : val.id));
            map.set(key, JSON.parse(JSON.stringify(val)));
            return key;
          }),
          delete: (k) => makeReq(() => { map.delete(k); }),
          clear: () => makeReq(() => { map.clear(); })
        };
      };
      queueMicrotask(() => {
        queueMicrotask(() => {
          if (tx.oncomplete) tx.oncomplete({ target: tx });
        });
      });
      return Object.assign(tx, { objectStore: (n) => wrapStoreFor(n || names[0]) });
    },
    close() {}
  };
  return {
    _stores: stores,
    open() {
      const req = { result: dbObj, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => {
        if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
        if (req.onsuccess) req.onsuccess({ target: req });
      });
      return req;
    }
  };
}

function createBaseCtx(initialLs = {}, extra = {}) {
  const domMap = Object.create(null);
  const getEl = (id) => {
    if (!id) return null;
    if (!domMap[id]) domMap[id] = makeMockEl(id);
    return domMap[id];
  };
  const lsData = Object.assign({}, initialLs);
  const localStorage = {
    get length() { return Object.keys(lsData).length; },
    key: i => Object.keys(lsData)[i] ?? null,
    getItem: k => (Object.prototype.hasOwnProperty.call(lsData, k) ? lsData[k] : null),
    setItem: (k, v) => { lsData[k] = String(v); },
    removeItem: k => { delete lsData[k]; },
    _raw: lsData
  };
  const idb = extra.indexedDB || createFakeIndexedDb();
  const docEl = makeMockEl('documentElement', 'html');
  const bodyEl = makeMockEl('body', 'body');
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
    TextDecoder,
    TextEncoder,
    URL,
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
    indexedDB: idb,
    localStorage,
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    requestAnimationFrame: fn => fn(),
    matchMedia: () => ({ matches: false }),
    document: {
      readyState: 'complete',
      hidden: false,
      visibilityState: 'visible',
      documentElement: docEl,
      body: bodyEl,
      head: makeMockEl('head', 'head'),
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      createElement: tag => makeMockEl('', tag),
      createDocumentFragment: () => ({ children: [], appendChild(c) { this.children.push(c); } })
    },
    __SHELL_BOOTSTRAP_MANAGED: true,
    _domMap: domMap,
    _idb: idb,
    ...extra
  };
  ctx.window = ctx;
  ctx.window.getSelection = () => ({ toString: () => '', removeAllRanges: () => {} });
  ctx.addEventListener = () => {};
  ctx.removeEventListener = () => {};
  ctx.dispatchEvent = () => {};
  vm.createContext(ctx);
  return ctx;
}

test('阶段 0 全量加固专项回归测试', async (t) => {
  await t.test('1. .bank HTML 白名单消毒：入库即剔除 XSS 向量，保留安全富文本与相对路径图片', () => {
    const ctx = createBaseCtx();
    vm.runInContext(readRoot('shell_importer.js'), ctx, { filename: 'shell_importer.js' });

    const maliciousBank = {
      id: 'xss_bank',
      name: '安全测试题库',
      description: '<p>正常简介</p><script>alert(1)</script><iframe src="javascript:alert(2)"></iframe>',
      questions: [
        {
          id: 'q_xss_1',
          type: 'single',
          question: '<p>题干<strong>重点</strong></p><img src="images/diagram.png" onerror="alert(1)"><svg onload="alert(2)"><circle r="10"/></svg><scr<script>ipt>evil()</scr</script>ipt>',
          options: [
            { key: 'A', text: '<span style="color:red;background:url(javascript:alert(3))">选项A</span>' },
            { key: 'B', text: '<a href="javascript:alert(4)" target="_blank">危险链接</a><a href="http://example.com/doc" target="_blank">正常外链</a>' }
          ],
          answer: 'A',
          analysis: '<p>解析正文</p><img src="data:image/svg+xml;base64,PHN2Zz4="><img src="data:image/png;base64,AAAA">',
          deepAnalysis: {
            summary: '<b>核心摘要</b><script>steal()</script>'
          }
        },
        {
          id: 'q_xss_essay',
          type: 'essay',
          question: '简述安全原则',
          answer: '标准答案',
          points: [
            { t: '要点1<script>x()</script>', v: '内容<img src="x" onload="y()">' }
          ]
        }
      ]
    };

    const norm = ctx.ShellImporter.normalizeBank(maliciousBank);
    const q1 = norm.questions[0];
    const q2 = norm.questions[1];

    assert.ok(norm.description.includes('<p>正常简介</p>'), '正常简介标签应保留');
    assert.ok(!/<script|<iframe/i.test(norm.description), '简介中 script/iframe 必须剥离');

    assert.ok(q1.question.includes('<strong>重点</strong>'), '题干安全加粗标签应保留');
    assert.ok(q1.question.includes('src="images/diagram.png"'), '相对路径图片 src 必须保留以便 inlineImages 处理');
    assert.ok(!/onerror|onload|<script|<svg|evil\(\)/i.test(q1.question), '题干事件属性、script/svg 与嵌套绕过脚本必须全部移除');

    const optAText = q1.options[0].text;
    const optBText = q1.options[1].text;
    assert.ok(!/url\(|javascript:/i.test(optAText), '包含 url() 的危险内联 style 必须剔除');
    assert.ok(!/javascript:/i.test(optBText), 'javascript: 伪协议链接必须剔除');
    assert.ok(optBText.includes('href="https://example.com/doc"') && optBText.includes('rel="noopener noreferrer"'), 'http 外链应自动升级为 https 并强制加 rel="noopener noreferrer"');

    assert.ok(!/data:image\/svg\+xml/i.test(q1.analysis), 'SVG data URI 必须拦截');
    assert.ok(q1.analysis.includes('data:image/png;base64,AAAA'), '合法 PNG base64 图片应保留');
    assert.ok(!/<script/i.test(q1.deepAnalysis.summary) && q1.deepAnalysis.summary.includes('<b>核心摘要</b>'), 'deepAnalysis 富文本应完成消毒');

    assert.ok(!/<script/i.test(q2.points[0].t) && !/onload/i.test(q2.points[0].v), '大题采分点 points 必须完成消毒');
  });

  await t.test('2. OverlayStack 统一浮层栈：z-index 令牌一致、高 z 优先且同 z 层严格 LIFO 后开先关', () => {
    const styleCss = readRoot('style.css');
    const ctx = createBaseCtx();
    vm.runInContext(readRoot('app.js'), ctx, { filename: 'app.js' });

    const { OverlayStack } = ctx;
    assert.ok(OverlayStack && OverlayStack.Z, 'OverlayStack.Z 必须挂载至全局');

    // 验证 style.css :root 中每个 --z-* 变量与 OverlayStack.Z 一一对应
    const cssTokens = Object.create(null);
    for (const m of styleCss.matchAll(/(--z-[a-zA-Z0-9_-]+)\s*:\s*(\d+)\s*;/g)) {
      cssTokens[m[1]] = Number(m[2]);
    }
    const tokenPairs = [
      ['--z-home', OverlayStack.Z.HOME],
      ['--z-drawer', OverlayStack.Z.DRAWER],
      ['--z-stats', OverlayStack.Z.STATS],
      ['--z-exam', OverlayStack.Z.EXAM],
      ['--z-exam-result', OverlayStack.Z.EXAM_RESULT],
      ['--z-modal', OverlayStack.Z.MODAL],
      ['--z-vocab', OverlayStack.Z.VOCAB],
      ['--z-vocab-sub', OverlayStack.Z.VOCAB_SUB],
      ['--z-sheet', OverlayStack.Z.SHEET],
      ['--z-exam-sheet', OverlayStack.Z.EXAM_SHEET],
      ['--z-bank-cloud', OverlayStack.Z.BANK_CLOUD],
      ['--z-organizer', OverlayStack.Z.ORGANIZER],
      ['--z-ai-screen', OverlayStack.Z.AI_SCREEN],
      ['--z-ai-settings', OverlayStack.Z.AI_SETTINGS],
      ['--z-lightbox', OverlayStack.Z.LIGHTBOX],
      ['--z-ai-note-picker', OverlayStack.Z.AI_NOTE_PICKER],
      ['--z-confirm', OverlayStack.Z.CONFIRM],
      ['--z-cmdk', OverlayStack.Z.CMDK],
      ['--z-toast', OverlayStack.Z.TOAST],
      ['--z-onboarding', OverlayStack.Z.ONBOARDING],
      ['--z-notice', OverlayStack.Z.NOTICE],
      ['--z-splash', OverlayStack.Z.SPLASH]
    ];
    tokenPairs.forEach(([cssVar, expectedVal]) => {
      assert.strictEqual(cssTokens[cssVar], expectedVal, `CSS 令牌 ${cssVar} 应与 OverlayStack.Z 保持一致 (${expectedVal})`);
    });

    // 构建一个轻量 QuizApp 实例验证 LIFO 退栈顺序
    const app = Object.create(ctx.QuizApp.prototype);
    const noteModal = ctx.document.getElementById('note-modal');
    const backupExportModal = ctx.document.getElementById('backup-export-modal');
    const confirmModal = ctx.document.getElementById('confirm-modal');
    const abyssHome = ctx.document.getElementById('abyss-home-view');
    app.dom = { noteModal, backupExportModal, confirmModal };
    app.runHook = () => ({ handled: false });
    app.closeNoteModal = () => { noteModal.classList.remove('open'); OverlayStack.markClosed('note-modal'); };
    app.closeBackupExport = () => { backupExportModal.classList.remove('open'); OverlayStack.markClosed('backup-export-modal'); };
    app.closeConfirmModal = () => { confirmModal.classList.remove('open'); OverlayStack.markClosed('confirm-modal'); };
    app.showToast = () => {};

    // 先开 backup-export-modal(180, static priority 40)，再开 note-modal(180, static priority 20)
    abyssHome.classList.add('open'); OverlayStack.markOpen('abyss-home-view');
    backupExportModal.classList.add('open'); OverlayStack.markOpen('backup-export-modal');
    noteModal.classList.add('open'); OverlayStack.markOpen('note-modal');
    // 再叠加高层 confirm-modal(3500)
    confirmModal.classList.add('open'); OverlayStack.markOpen('confirm-modal');

    assert.strictEqual(app.isAnyModalOrDrawerOpen({ ignoreHome: true }), true, '有弹窗打开时 ignoreHome 仍应返回 true');

    // 第 1 次返回：先关最高 z 层 confirm-modal
    assert.strictEqual(app.handleBackAction(), true);
    assert.strictEqual(confirmModal.classList.contains('open'), false);
    assert.strictEqual(noteModal.classList.contains('open'), true);

    // 第 2 次返回：同 180 层下，后打开的 note-modal（尽管静态优先级更低）必须先关闭（LIFO）
    assert.strictEqual(app.handleBackAction(), true);
    assert.strictEqual(noteModal.classList.contains('open'), false, '同 z 层弹窗应遵循后开先关（LIFO）');
    assert.strictEqual(backupExportModal.classList.contains('open'), true);

    // 第 3 次返回：关闭先打开的 backup-export-modal
    assert.strictEqual(app.handleBackAction(), true);
    assert.strictEqual(backupExportModal.classList.contains('open'), false);
    assert.strictEqual(abyssHome.classList.contains('open'), true);
    assert.strictEqual(app.isAnyModalOrDrawerOpen({ ignoreHome: true }), false, '仅剩大厅时 ignoreHome 应为 false');
  });

  await t.test('3. 全真模考断点续考：进度冻结、重开恢复、交卷/放弃自动清草稿与超期清理', async () => {
    let fakeNow = 1700000000000;
    const RealDate = Date;
    class MockDate extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fakeNow])); }
      static now() { return fakeNow; }
    }

    const idb = createFakeIndexedDb();
    const bank = {
      id: 'exam_bank_1',
      name: '模考测试题库',
      chapters: [{ id: 'c1', title: '第一章', questionCount: 3, sections: [] }],
      questions: [
        { id: 'eq1', chapterId: 'c1', type: 'single', question: 'Q1', options: [{ key: 'A', text: 'A1' }, { key: 'B', text: 'B1' }], answer: 'A', analysis: '' },
        { id: 'eq2', chapterId: 'c1', type: 'multiple', question: 'Q2', options: [{ key: 'A', text: 'A2' }, { key: 'B', text: 'B2' }, { key: 'C', text: 'C2' }], answer: ['A', 'C'], analysis: '' },
        { id: 'eq3', chapterId: 'c1', type: 'single', question: 'Q3', options: [{ key: 'A', text: 'A3' }, { key: 'B', text: 'B3' }], answer: 'B', analysis: '' }
      ]
    };

    const ctx1 = createBaseCtx({}, { indexedDB: idb, Date: MockDate, QUESTION_BANKS: [bank] });
    vm.runInContext(readRoot('shell_importer.js'), ctx1, { filename: 'shell_importer.js' });
    await ctx1.ShellUserStore.preloadAll();
    vm.runInContext(readRoot('app.js'), ctx1, { filename: 'app.js' });

    const app1 = new ctx1.QuizApp();
    app1.examConfig = { scope: 'bank', count: 50, durationMin: 60, instantFeedback: false, autoNextCorrect: false };
    app1.startExam();

    // 模拟已答 1 题并翻到第 2 题，经过 125 秒后触发切后台冲盘
    const firstQ = app1.examSession.questions[0];
    app1.handleExamOptionClick(firstQ.id === 'eq3' ? 'B' : 'A');
    app1.examNavigate(1);
    fakeNow += 125 * 1000;
    app1.flushAllPendingSaves();
    await ctx1.ShellUserStore.flush();
    app1.stopExamTimer();

    const savedDraft = ctx1.ShellUserStore.getSync('exam_draft:exam_bank_1', null);
    assert.ok(savedDraft && Array.isArray(savedDraft.questionIds), '冲盘后应写入轻量 exam_draft 至 ShellUserStore');
    assert.strictEqual(savedDraft.currentIndex, 1, '草稿应记录当前题号索引');
    assert.strictEqual(savedDraft.remainingSec, 3600 - 125, '草稿应精确冻结剩余秒数');
    assert.strictEqual(ctx1.localStorage.getItem('quiz_exam_draft_v1_exam_bank_1'), null, '草稿不得写入 localStorage 占用配额');

    // 模拟应用闪退重启：经过 1 小时（3600s），使用全新上下文与同一 IDB 重建实例
    fakeNow += 3600 * 1000;
    const ctx2 = createBaseCtx(Object.assign({}, ctx1.localStorage._raw), { indexedDB: idb, Date: MockDate, QUESTION_BANKS: [bank] });
    vm.runInContext(readRoot('shell_importer.js'), ctx2, { filename: 'shell_importer.js' });
    await ctx2.ShellUserStore.preloadAll();
    vm.runInContext(readRoot('app.js'), ctx2, { filename: 'app.js' });

    const app2 = new ctx2.QuizApp();
    assert.strictEqual(app2.resumeExamFromDraft(), true, '重启后应成功从草稿恢复模考');
    assert.strictEqual(app2.examSession.view, 'result', '锁定开考时间的新卷超时后应自动交卷');
    assert.strictEqual(app2.examSession.currentIndex, 1, '恢复后应停留在中断时的第 2 题');
    assert.strictEqual(app2.examSession.remainingSec, 0);
    assert.strictEqual(app2.getExamHistory(bank.id).length, 1);
    assert.strictEqual(app2.examSession.answers[firstQ.id], firstQ.id === 'eq3' ? 'B' : 'A', '恢复后已作答选项必须保留');

    // 交卷后必须自动清除草稿
    app2.submitExam(false);
    assert.strictEqual(app2.getExamHistory(bank.id).length, 1, '重复交卷不得重复计分');
    await ctx2.ShellUserStore.flush();
    assert.strictEqual(ctx2.ShellUserStore.getSync('exam_draft:exam_bank_1', null), null, '交卷后必须自动清除模考草稿');

    // 重新开考后主动放弃考试，也必须自动清除草稿
    app2.startExam();
    await ctx2.ShellUserStore.flush();
    assert.ok(ctx2.ShellUserStore.getSync('exam_draft:exam_bank_1', null), '新开考应生成新草稿');
    app2.exitExam();
    await ctx2.ShellUserStore.flush();
    assert.strictEqual(ctx2.ShellUserStore.getSync('exam_draft:exam_bank_1', null), null, '放弃退出模考后必须清除草稿');

    // 写入过期草稿（超过 7 天），读取时应自动作废清理
    await ctx2.ShellUserStore.set('exam_draft:exam_bank_1', {
      v: 1,
      bankId: 'exam_bank_1',
      questionIds: ['eq1'],
      answers: {},
      durationSec: 3600,
      remainingSec: 2000,
      savedAt: fakeNow - (8 * 24 * 60 * 60 * 1000)
    });
    assert.strictEqual(app2.getExamDraft('exam_bank_1'), null, '超过 7 天的模考草稿应自动失效');
    await ctx2.ShellUserStore.flush();
    assert.strictEqual(ctx2.ShellUserStore.getSync('exam_draft:exam_bank_1', null), null, '过期草稿应顺带从存储中清除');
  });

  await t.test('4. sw.js 移出词典阻塞 + ShellUserStore 全量迁移与零 localStorage 膨胀', async () => {
    // 4a. sw.js 预缓存排除 dictionary.js，但支持运行时按需缓存与离线命中
    const cachesMap = new Map();
    const preCachedUrls = [];
    const fetchedUrls = [];
    let networkOnline = true;
    const swCtx = {
      URL,
      Response: class MockResponse {
        constructor(body, init = {}) {
          this._body = body;
          this.status = init.status || 200;
          this.type = 'basic';
          this.headers = { get: () => '' };
        }
        clone() { return new MockResponse(this._body, { status: this.status }); }
        async text() { return String(this._body); }
      },
      Request: class { constructor(url, opts) { this.url = url; this.cache = opts.cache; } },
      Headers: class MockHeaders { constructor() {} has() { return false; } },
      Promise,
      setTimeout,
      clearTimeout,
      location: { origin: 'https://quiz.example' },
      registration: { scope: 'https://quiz.example/' },
      _listeners: {},
      addEventListener(name, fn) { this._listeners[name] = fn; },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
      caches: {
        keys: async () => Array.from(cachesMap.keys()),
        delete: async k => cachesMap.delete(k),
        open: async name => {
          if (!cachesMap.has(name)) cachesMap.set(name, new Map());
          const store = cachesMap.get(name);
          const keyOf = req => new URL(typeof req === 'string' ? req : req.url, 'https://quiz.example/').href;
          return {
            addAll: async urls => { urls.forEach(u => preCachedUrls.push(u)); },
            match: async req => store.get(keyOf(req)),
            put: async (req, resp) => { store.set(keyOf(req), resp); }
          };
        }
      },
      fetch: async req => {
        const u = typeof req === 'string' ? req : req.url;
        fetchedUrls.push(u);
        if (!networkOnline) throw new Error('offline');
        return new swCtx.Response('window.MARINE_DICT = { ok: true };', { status: 200 });
      }
    };
    swCtx.self = swCtx;
    vm.createContext(swCtx);
    vm.runInContext(readRoot('sw.js'), swCtx, { filename: 'sw.js' });

    let installTask;
    swCtx._listeners.install({ waitUntil: p => { installTask = p; } });
    await installTask;
    assert.ok(preCachedUrls.length && preCachedUrls.every(r => r.cache === 'reload'));
    assert.ok(!preCachedUrls.some(r => /dictionary\.js/i.test(r.url)), 'PRECACHE_ASSETS 绝不能包含 1.6MB dictionary.js');

    let respPromise;
    const bgTasks = [];
    swCtx._listeners.fetch({
      request: { url: 'https://quiz.example/dictionary.js', method: 'GET', mode: 'no-cors', cache: 'default', headers: new swCtx.Headers() },
      respondWith: p => { respPromise = p; },
      waitUntil: p => bgTasks.push(p)
    });
    const firstResp = await respPromise;
    await Promise.all(bgTasks);
    assert.strictEqual(await firstResp.text(), 'window.MARINE_DICT = { ok: true };');
    assert.strictEqual(fetchedUrls.length, 1, '首次按需请求 dictionary.js 应走网络并写入缓存');

    networkOnline = false;
    let offlineRespPromise;
    const offlineBg = [];
    swCtx._listeners.fetch({
      request: { url: 'https://quiz.example/dictionary.js', method: 'GET', mode: 'no-cors', cache: 'default', headers: new swCtx.Headers() },
      respondWith: p => { offlineRespPromise = p; },
      waitUntil: p => offlineBg.push(p)
    });
    const offlineResp = await offlineRespPromise;
    await Promise.all(offlineBg);
    assert.strictEqual(await offlineResp.text(), 'window.MARINE_DICT = { ok: true };', '断网后二次请求 dictionary.js 应命中按需缓存');

    // 4b. ShellUserStore 全量迁移全部剩余业务键并清理 localStorage
    const todayD = new Date();
    const todayStr = `${todayD.getFullYear()}-${String(todayD.getMonth() + 1).padStart(2, '0')}-${String(todayD.getDate()).padStart(2, '0')}`;
    const legacyLs = {
      'quiz_favorites_v2_b1': JSON.stringify({ q1: true }),
      'quiz_wrong_counts_v1_b1': JSON.stringify({ q1: 3 }),
      'quiz_wrong_causes_v1_b1': JSON.stringify({ q1: 'concept' }),
      'quiz_playlists_v1_b1': JSON.stringify([{ id: 'pl_1', name: '冲刺单', questionIds: ['q1'] }]),
      'quiz_confidence_v1_b1': JSON.stringify({ q1: 'fuzzy' }),
      'quiz_sync_meta_v1_b1': JSON.stringify({ favorites: { q1: { updatedAt: 100, deleted: false } }, notes: {} }),
      'quiz_exam_history_v1_b1': JSON.stringify([{ id: 'eh1', t: 1000, score: 80, total: 10 }]),
      'quiz_ur_wrong_streaks_v1_b1': JSON.stringify({ q1: 2 }),
      'quiz_search_recent_v1_b1': JSON.stringify(['q1']),
      'quiz_practice_progress_v1_b1': JSON.stringify({ last: { index: 2 }, positions: {}, wrongFilters: {} }),
      'quiz_daily_stats_v1': JSON.stringify({ [todayStr]: { a: 5, c: 4 } }),
      [`quiz_daily_goal_v1_b1_${todayStr}`]: JSON.stringify({ date: todayStr, bankId: 'b1', questionIds: ['q1'], completedIds: [] }),
      'quiz_daily_goal_v1_b1_2020-01-01': JSON.stringify({ date: '2020-01-01', bankId: 'b1', questionIds: ['q1'], completedIds: [] }),
      'ai_feedback_v1': JSON.stringify([{ questionId: 'q1', rating: 'up', t: 123 }])
    };
    const idb = createFakeIndexedDb();
    const migCtx = createBaseCtx(legacyLs, { indexedDB: idb });
    vm.runInContext(readRoot('shell_importer.js'), migCtx, { filename: 'shell_importer.js' });
    const ok = await migCtx.ShellUserStore.preloadAll();
    assert.strictEqual(ok, true);

    assert.strictEqual(migCtx.ShellUserStore.getSync('favorites:b1').q1, true);
    assert.strictEqual(migCtx.ShellUserStore.getSync('wrong_counts:b1').q1, 3);
    assert.strictEqual(migCtx.ShellUserStore.getSync('wrong_causes:b1').q1, 'concept');
    assert.strictEqual(migCtx.ShellUserStore.getSync('playlists:b1')[0].name, '冲刺单');
    assert.strictEqual(migCtx.ShellUserStore.getSync('confidence:b1',null), null, 'V4 旧置信度不迁入活跃存储');
    assert.strictEqual(migCtx.ShellUserStore.getSync('exam_history:b1').length, 1);
    assert.strictEqual(migCtx.ShellUserStore.getSync('wrong_streaks:b1').q1, 2);
    assert.strictEqual(migCtx.ShellUserStore.getSync('daily_stats:global')[todayStr].a, 5);
    assert.strictEqual(migCtx.ShellUserStore.getSync(`daily_goal:b1:${todayStr}`, null), null, '已下线任务快照不应迁入 IDB');
    assert.strictEqual(migCtx.ShellUserStore.getSync('daily_goal:b1:2020-01-01', null), null, '超期 30 天以上的陈旧每日任务快照不应迁入 IDB');
    assert.strictEqual(migCtx.ShellUserStore.getSync('ai_feedback:global').length, 1);

    // 验证迁移完成后所有旧键均已从 localStorage 清理释放空间
    for (const oldKey of Object.keys(legacyLs)) {
      assert.strictEqual(migCtx.localStorage.getItem(oldKey), null, `旧 localStorage 键 ${oldKey} 应在迁移提交后清理`);
    }

    // 4c. 验证 ui_refine.js 已修复 quiz_answers_v1_ 误读问题
    const uiRefineJs = readRoot('ui_refine.js');
    assert.ok(uiRefineJs.includes('app.getCurrentBankAnswers()'), 'ui_refine.js 应通过 app 的持久化访问器读取当前答题记录');
    assert.ok(!uiRefineJs.includes("localStorage.getItem('quiz_answers_v1_'"), '禁止读取过期 v1 答题键');
  });
});
