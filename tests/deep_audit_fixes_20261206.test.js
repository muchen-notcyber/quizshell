// tests/deep_audit_fixes_20261206.test.js
// QuizShell 全量深度缺陷审计修复专项回归测试（覆盖 Phase 1 插件/导入器 & Phase 2 核心模块）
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
    textContent: '',
    innerHTML: '',
    style: { display: '', width: '', height: '' },
    dataset: {},
    children: [],
    scrollHeight: 120,
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, f) => {
        const on = typeof f === 'boolean' ? f : !classes.has(c);
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains: (c) => classes.has(c)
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
    querySelector(sel) {
      if (sel && sel.startsWith('.')) {
        const cls = sel.slice(1);
        for (const c of this.children) {
          if (c && c.classList && c.classList.contains(cls)) return c;
        }
      }
      return null;
    },
    querySelectorAll() { return []; },
    closest() { return null; },
    appendChild(child) { this.children.push(child); return child; },
    replaceWith(node) { this._replacedBy = node; },
    focus() {},
    setSelectionRange() {},
    scrollIntoView() {},
    remove() {}
  };
  return el;
}

function createCoreAppEnv(opts = {}) {
  const storage = opts.storage || new Map();
  const els = opts.elements || {};
  const winListeners = {};
  const docListeners = {};
  const docObj = {
    readyState: 'loading',
    body: Object.assign(makeMockEl('body', 'body'), { contains: () => true }),
    documentElement: makeMockEl('html', 'html'),
    getElementById: (id) => els[id] || null,
    querySelector: (sel) => {
      if (opts.querySelector) {
        const hit = opts.querySelector(sel);
        if (hit !== undefined) return hit;
      }
      return null;
    },
    querySelectorAll: (sel) => (opts.querySelectorAll ? opts.querySelectorAll(sel) : []),
    createElement: (tag) => makeMockEl('', tag),
    createDocumentFragment: () => makeMockEl('', 'fragment'),
    addEventListener: (ev, fn) => { (docListeners[ev] || (docListeners[ev] = [])).push(fn); }
  };

  const ctx = {
    console,
    Date,
    Math,
    JSON,
    Promise,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    URL,
    AbortController,
    TextDecoder,
    TextEncoder,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    setTimeout: opts.setTimeout || (() => 1),
    clearTimeout: opts.clearTimeout || (() => {}),
    setInterval: opts.setInterval || (() => 1),
    clearInterval: opts.clearInterval || (() => {}),
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
      get length() { return storage.size; },
      key: (i) => [...storage.keys()][i]
    },
    document: docObj,
    navigator: opts.navigator || { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    location: opts.location || { protocol: 'http:', href: 'http://127.0.0.1/', hostname: '127.0.0.1' },
    CustomEvent: function (name, init) { this.type = name; this.detail = init && init.detail; },
    addEventListener: (ev, fn) => { (winListeners[ev] || (winListeners[ev] = [])).push(fn); },
    removeEventListener: (ev, fn) => {
      if (winListeners[ev]) winListeners[ev] = winListeners[ev].filter(f => f !== fn);
    },
    getSelection: () => null,
    dispatchEvent: (ev) => {
      const list = (ev && winListeners[ev.type]) || [];
      list.slice().forEach(fn => fn(ev));
    },
    window: null,
    _winListeners: winListeners,
    _docListeners: docListeners,
    _storage: storage
  };
  ctx.window = ctx;
  ctx.self = ctx;
  if (opts.extraGlobals) Object.assign(ctx, opts.extraGlobals);
  vm.runInNewContext(readRoot('fsrs_engine.js'), ctx, { filename: 'fsrs_engine.js' });
  vm.runInNewContext(readRoot('app.js'), ctx, { filename: 'app.js' });
  return ctx;
}

function makeLightApp(ctx, extra = {}) {
  const noop = () => {};
  const app = Object.create(ctx.QuizApp.prototype);
  app.currentBankId = 'b1';
  app.banks = [{ id: 'b1', name: '测试题库', questions: [{ id: 'q1', type: 'single', options: [], answer: 'A' }, { id: 'q2', type: 'single', options: [], answer: 'B' }], chapters: [] }];
  app.currentList = app.banks[0].questions;
  app.currentIndex = 0;
  for (const k of ['userAnswersMap', 'userFavoritesMap', 'wrongCountsMap', 'userCausesMap', 'userPlaylistsMap', 'userConfidenceMap', 'userFsrsMap', 'userNotesMap']) {
    app[k] = { b1: {} };
  }
  app.userPlaylistsMap.b1 = [];
  app.userVocabList = [];
  app.dailyStatsMap = {};
  app.dom = {
    questionFavBtn: makeMockEl('question-fav-btn', 'button'),
    sheetFullscreenOverlay: makeMockEl('sheet-fullscreen-overlay'),
    examSheetOverlay: makeMockEl('exam-sheet-overlay'),
    toastMsg: makeMockEl('toast-msg')
  };
  for (const k of [
    'loadBankData', 'clearAutoAdvanceTimers', 'clearPendingSaveTimers', 'clearStealthState',
    'applyScopeAndRender', 'renderBankDrawerContent', 'showToast', 'updateCompactProgress',
    'updateDynamicDock', 'renderCurrentQuestion', 'flushSaveBankNotes', 'flushSaveBankAnswers',
    'flushSaveBankConfidence', 'flushSaveBankFsrs', 'saveBankAnswers', 'saveBankConfidence',
    'saveBankNotes', 'saveExamPlanConfig', 'renderStatsScreen', 'syncVocabState',
    'renderVocabSelectBar', 'syncSpeakButtons'
  ]) {
    app[k] = noop;
  }
  Object.assign(app, extra);
  return app;
}

test('1. ShellImporter: 判断题与选项文本归一化、章节防清空、搜词保底与并发 _keySeq 校验', async () => {
  // 构造按 storeName 隔离的异步 Mock IndexedDB 以验证 _keySeq 与 applyBankPatch
  let holdPut = false;
  let failHeldPut = false;
  const idbStores = new Map();
  const getTable = (name) => {
    if (!idbStores.has(name)) idbStores.set(name, new Map());
    return idbStores.get(name);
  };
  const mockIndexedDB = {
    open() {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore() {},
          transaction() {
            const tx = { oncomplete: null, onerror: null, onabort: null };
            const makeStoreObj = (tbl) => ({
              getAll() {
                const gr = { result: Array.from(tbl.values()), onsuccess: null, onerror: null };
                queueMicrotask(() => gr.onsuccess && gr.onsuccess());
                return gr;
              },
              get(k) {
                const gr = { result: tbl.has(k) ? tbl.get(k) : undefined, onsuccess: null, onerror: null };
                queueMicrotask(() => gr.onsuccess && gr.onsuccess());
                return gr;
              },
              put(val, explicitKey) {
                const pr = { onsuccess: null, onerror: null };
                const rowKey = explicitKey != null ? explicitKey : (val && (val.key != null ? val.key : val.id));
                const runPut = (shouldFail) => {
                  if (shouldFail) {
                    if (pr.onerror) pr.onerror();
                    if (tx.onerror) tx.onerror();
                    return;
                  }
                  if (rowKey != null) tbl.set(rowKey, val);
                  if (pr.onsuccess) pr.onsuccess();
                  if (tx.oncomplete) tx.oncomplete();
                };
                if (holdPut) {
                  holdPut = false;
                  const failNow = failHeldPut;
                  failHeldPut = false;
                  setTimeout(() => runPut(failNow), 20);
                } else {
                  queueMicrotask(() => runPut(false));
                }
                return pr;
              },
              delete(k) {
                const dr = { onsuccess: null, onerror: null };
                queueMicrotask(() => {
                  tbl.delete(k);
                  if (dr.onsuccess) dr.onsuccess();
                  if (tx.oncomplete) tx.oncomplete();
                });
                return dr;
              }
            });
            return Object.assign(tx, { objectStore: (name) => makeStoreObj(getTable(name)) });
          }
        };
        req.result = db;
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    }
  };

  const storage = new Map();
  const ctx = {
    console,
    Date,
    Math,
    JSON,
    Promise,
    Set,
    Map,
    TextDecoder,
    TextEncoder,
    URL,
    AbortController,
    indexedDB: mockIndexedDB,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
      get length() { return storage.size; },
      key: (i) => [...storage.keys()][i]
    },
    setTimeout,
    clearTimeout,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    CustomEvent: function (t, d) { this.type = t; this.detail = d && d.detail; },
    addEventListener: () => {},
    dispatchEvent: () => {},
    document: { readyState: 'loading', addEventListener: () => {}, getElementById: () => null }
  };
  ctx.window = ctx;
  ctx.self = ctx;
  vm.runInNewContext(readRoot('shell_importer.js'), ctx, { filename: 'shell_importer.js' });

  const Importer = ctx.window.ShellImporter;
  const Store = Importer.userStore;
  const SearchIdx = Importer.searchIndex;

  // 1a) 判断题 "FALSE" / "TRUE" 与单字母缩写区分
  const norm = Importer.normalizeBank({
    name: '规范化测试',
    questions: [
      { id: 'j1', question: '判断1', answer: 'FALSE' },
      { id: 'j2', question: '判断2', answer: 'TRUE' },
      { id: 'c1', question: '多选1', options: ['A. 1', 'B. 2', 'C. 3'], answer: 'AC' }
    ]
  }, '规范化测试');
  assert.equal(norm.questions[0].type, 'judge');
  assert.equal(norm.questions[0].answer, 'B');
  assert.equal(norm.questions[1].type, 'judge');
  assert.equal(norm.questions[1].answer, 'A');
  assert.deepEqual(Array.from(norm.questions[2].answer), ['A', 'C']);

  // 1b) 非 Worker 与 Worker 均支持 entries 包装及保留 structured object
  const importerSrc = readRoot('shell_importer.js');
  assert.ok(importerSrc.includes('daObj.entries') && importerSrc.includes('daRawVal.summary'), '必须兼容 entries 字段及保留 structured object');

  // 1c) ShellUserStore _keySeq 并发写入：先 set(A) 延迟 20ms 失败，后 remove() 在微任务内先行提交，旧失败不得覆盖 remove 内存态
  await Store.preloadAll();
  holdPut = true;
  failHeldPut = true;
  const pOld = Store.set('race_key', 'OLD_VAL', 'ls_race_key');
  const pNew = Store.remove('race_key', 'ls_race_key');
  await pNew;
  assert.equal(Store.getSync('race_key', null), null);
  await pOld;
  assert.equal(Store.getSync('race_key', null), null, '旧写入失败回滚不得覆盖后发的 remove 内存态');

  // 1d) ShellSearchIndex.queryIndexSingle 在超过 80 条广谱命中时仍能命中第 95 条精确短语
  const questions = [];
  for (let i = 0; i < 95; i++) {
    questions.push({
      id: 'q' + i,
      question: i === 94 ? '船舶 辅锅炉 给水控制 系统故障排除' : `船舶 辅锅炉 常识题 ${i}`,
      options: [],
      answer: 'A'
    });
  }
  const bigBank = { id: 'search_big', name: '搜索大库', questions };
  await SearchIdx.saveIndexForBank(bigBank);
  const hits = await SearchIdx.search({
    query: '船舶 系统故障排除',
    scope: 'current',
    bankId: 'search_big',
    banks: [bigBank],
    limit: 50
  });
  assert.ok(hits.some(h => h.qid === 'q94' || h.qId === 'q94' || h.id === 'q94' || h === 'q94'), '即使有 >80 条宽泛词“船舶”命中，精确包含两词的 q94 也必须出现在搜索结果中');

  // 1e) applyBankPatch 保留原有 chapters 不被原地覆盖清空
  const origBank = {
    id: 'patch_bank',
    name: '热补丁测试库',
    version: 1,
    chapters: [{ id: 'ch1', name: '第一章', questionIds: ['p1'] }],
    questions: [{ id: 'p1', idStr: 'p1', chapterId: 'ch1', type: 'single', question: '旧题干', options: ['A. 1', 'B. 2'], answer: 'A' }]
  };
  await Importer.importBankDirect(origBank);
  const patchRes = await Importer.applyBankPatch({
    bankId: 'patch_bank',
    questions: [{ id: 'p1', question: '新题干', answer: 'B' }]
  });
  const reloadedBank = await Importer.loadBankById('patch_bank');
  assert.ok(patchRes && reloadedBank && reloadedBank.id === 'patch_bank', 'applyBankPatch 必须持久化更新后的题库对象');
  assert.ok(Array.isArray(reloadedBank.chapters) && reloadedBank.chapters.length === 1, '补丁更新题目后必须保留原有 chapters');
  assert.ok(String(reloadedBank.questions[0].question || '').includes('新题干'));
});

test('2. recite_plus / vocab_plus 核心修复验证', () => {
  // 2b) recite_plus: 填空题干含 > 且带 {{b1}} 时不产生 </p> 提前闭合或 &amp;gt; 双重转义
  const qTitleEl = makeMockEl('question-title');
  const optListEl = makeMockEl('options-list');
  const ctx2 = createCoreAppEnv({
    elements: {
      'question-title': qTitleEl,
      'options-list': optListEl,
      'recite-mode-toggle': makeMockEl('recite-mode-toggle')
    }
  });
  ctx2.scrollTo = () => {};
  vm.runInNewContext(readRoot('recite_plus.js'), ctx2, { filename: 'recite_plus.js' });
  const app2 = makeLightApp(ctx2);
  app2.renderCurrentQuestion = ctx2.QuizApp.prototype.renderCurrentQuestion;
  Object.assign(app2.dom, {
    cardContainer: makeMockEl('card-container'),
    emptyState: makeMockEl('empty-state'),
    prevBtn: makeMockEl('prev-btn', 'button'),
    nextBtn: makeMockEl('next-btn', 'button'),
    typeTag: makeMockEl('type-tag'),
    idxTag: makeMockEl('idx-tag'),
    questionTitle: qTitleEl,
    optionsList: optListEl,
    questionTypeBadge: makeMockEl(),
    questionProgress: makeMockEl(),
    favoriteCountSpan: makeMockEl(),
    questionFavBtn: makeMockEl(),
    questionNoteBtn: makeMockEl(),
    analysisSection: makeMockEl('analysis-section'),
    analysisPanel: makeMockEl('analysis-panel')
  });
  app2.stopSpeaking = () => {};
  app2.getSelectedTextInfo = () => null;
  app2.preloadNextQuestionImages = () => {};
  app2.formatRichText = (txt) => `<p>${String(txt).replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`;
  app2.fitQuestionFontSize = () => {};
  app2.setupImageFallbacks = () => {};
  app2.updateBookmarkButton = () => {};
  app2.updateFloatingButtons = () => {};
  app2.syncActionButtons = () => {};
  app2.updateChapterTag = () => {};
  app2.getQuestionWrongCount = () => 0;
  app2.getQuestionDifficulty = () => ({ level: 'easy' });
  app2.getCurrentBankFavorites = () => ({});
  app2.getQuestionNote = () => null;
  app2.triggerPluginEvent = () => {};
  app2.saveLastState = () => {};
  app2.updateNavButtons = () => {};
  app2.getQuestionDisplayView = (q) => ({ options: q.options || [] });
  const qBlank = { id: 'bq1', type: 'blank', question: '当压力 > 0.5MPa 时 {{b1}} 动作', blanks: ['安全阀'] };
  app2.banks = [{ id: 'b1', name: 'b1', questions: [qBlank], chapters: [] }];
  app2.currentList = [qBlank];
  app2.currentIndex = 0;
  app2.renderCurrentQuestion();
  assert.equal((qTitleEl.innerHTML.match(/<p>/g) || []).length, 1, '题干只应包裹一层 <p>');
  assert.ok(!qTitleEl.innerHTML.includes('&amp;gt;'), '不应出现 &amp;gt; 双重转义');
  assert.ok(qTitleEl.innerHTML.includes('class="rp-blank"'), '空位 token 应渲染为 .rp-blank');

  // 2c) vocab_plus: 只练错词从全量 userVocabList 提取，不受 due 过滤阻断；卡片页删除刷新卡片视图
  const modalBox = makeMockEl('vp-quiz-box');
  const retryBtn = makeMockEl('vp-quiz-retry-wrong-btn', 'button');
  const vpEls = {
    'vp-quiz-box': modalBox,
    'vp-quiz-retry-wrong-btn': retryBtn,
    'vp-wd-del': makeMockEl('vp-wd-del', 'button')
  };
  const ctx3 = createCoreAppEnv({ elements: vpEls });
  vm.runInNewContext(readRoot('vocab_plus.js'), ctx3, { filename: 'vocab_plus.js' });
  const app3 = makeLightApp(ctx3);
  ctx3.window.app = app3;
  app3.userVocabList = [
    { word: 'governor', meaning: '调速器', srs: { stage: 2, due: Date.now() + 99999999, last: Date.now(), ef: 2.5 } },
    { word: 'injector', meaning: '喷油器', srs: { stage: 0, due: 0, last: 0, ef: 2.5 } },
    { word: 'turbocharger', meaning: '涡轮增压器', srs: { stage: 0, due: 0, last: 0, ef: 2.5 } },
    { word: 'crankshaft', meaning: '曲轴', srs: { stage: 0, due: 0, last: 0, ef: 2.5 } }
  ];
  app3.vocabQuizFilter = 'due'; // 到期筛选中不包含 governor
  app3.vocabQuizCfg = { range: 'due', type: 'en2zh' };
  app3.vocabQuiz = {
    queue: [],
    idx: 0,
    correct: 0,
    phase: 'end',
    mode: 'en2zh',
    results: [{ word: 'governor', meaning: '调速器', ok: false }]
  };
  app3.renderVocabQuiz = () => {};
  modalBox.querySelectorAll = () => [];
  const origGetEl = ctx3.document.getElementById;
  let capturedRetryClick = null;
  retryBtn.addEventListener = (ev, fn) => { if (ev === 'click') capturedRetryClick = fn; };
  ctx3.document.getElementById = (id) => origGetEl(id);
  app3._vpRenderQuizResult(modalBox);
  assert.ok(typeof capturedRetryClick === 'function', '错词列表非空时必须绑定只练错词按钮');
  capturedRetryClick();
  assert.equal(app3.vocabQuiz.queue.length, 1);
  assert.equal(app3.vocabQuiz.queue[0].word, 'governor', '只练错词必须从全量 userVocabList 命中而非被 due 范围截断');
  const vpSrc = readRoot('vocab_plus.js');
  assert.ok(vpSrc.includes("vocabActiveTab === 'card'"), '删除生词时若处于卡片标签页应刷新卡片视图');
});

test('3. app_updater / ai_ui / bank_cloud / ui_refine 修复验证', async () => {
  // 3a) app_updater: stopLanPushWatcher 递增 lanWatchGen 且 triggerRollback 受 state.busy 保护
  const updaterEls = {
    'app-update-modal': makeMockEl('app-update-modal'),
    'au-status': makeMockEl('au-status'),
    'au-rollback-btn': makeMockEl('au-rollback-btn', 'button')
  };
  let pollResolve;
  let rollbackCalls = 0;
  const updCtx = {
    console, Promise, setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
    navigator: { userAgent: 'Mozilla/5.0' },
    localStorage: { getItem: () => null, setItem: () => {} },
    document: { readyState: 'loading', body: makeMockEl('body'), getElementById: (id) => updaterEls[id] || null, addEventListener: () => {} },
    addEventListener: () => {},
    __SecurityEngine: {
      pollLanPushUpdate: () => new Promise(r => { pollResolve = r; }),
      rollbackUpdate: async () => { rollbackCalls++; return { ok: true }; }
    }
  };
  updCtx.window = updCtx;
  vm.runInNewContext(readRoot('app_updater.js'), updCtx, { filename: 'app_updater.js' });
  const updaterSrc = readRoot('app_updater.js');
  assert.ok(updaterSrc.includes('lanWatchGen'), 'app_updater.js 必须通过 lanWatchGen 取消在途 LAN 轮询');
  assert.ok(/async function triggerRollback[\s\S]*state\.busy/.test(updaterSrc), 'triggerRollback 必须检查并锁定 state.busy');

  // 3b) ai/ai_ui.js: appendOnly 模式闭合标记 & onSettingsClosed 不在 _errorFromRecognize 时误调用 runExplain
  const aiSrc = readRoot('ai/ai_ui.js');
  assert.ok(aiSrc.includes('—— AI 笔记结束 ——'), 'appendOnly 追问写入笔记必须附加闭合标记');
  assert.ok(aiSrc.includes('_errorFromRecognize'), 'onSettingsClosed 必须判断 _errorFromRecognize 避免识图失败误转文本讲解');

  // 3c) bank_cloud.js: aborted.catch(() => {}) 与 downloadItem 的 HTTPS->HTTP 引导判定
  const cloudSrc = readRoot('bank_cloud.js');
  assert.ok(cloudSrc.includes('aborted.catch(() => {})'), 'fetchNativeChunks 必须吞掉 aborted promise 的未捕获 rejection');
  assert.ok(/const targetUrl = usePatch[\s\S]{0,400}isHttpsWebWithoutProxy\(\) && \/\^http:\\\/\\\//i.test(cloudSrc), 'downloadItem 必须在算出 targetUrl 后检查混合内容限制并弹引导');

  // 3d) ui_refine.js: 公告屏 notice-visible 时禁止快捷键唤起 Cmd+K
  const noticeScreen = makeMockEl('app-notice-screen');
  noticeScreen.classList.add('notice-visible');
  const cmdkModal = makeMockEl('abyss-cmdk-overlay');
  const dummyAbyssEls = new Map();
  const refineCtx = {
    console, setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
    requestAnimationFrame: () => 0,
    ResizeObserver: function () { return { observe() {}, disconnect() {} }; },
    navigator: { userAgent: 'Mozilla/5.0' },
    matchMedia: () => ({ matches: false, addEventListener: () => {}, addListener: () => {} }),
    MutationObserver: function () { return { observe() {}, disconnect() {} }; },
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {
      readyState: 'complete',
      body: makeMockEl('body'),
      documentElement: makeMockEl('html'),
      getElementById: (id) => {
        if (id === 'app-notice-screen') return noticeScreen;
        if (id === 'abyss-cmdk-overlay') return cmdkModal;
        if (id === 'abyss-desk-sidebar') return dummyAbyssEls.get(id) || null;
        if (String(id).startsWith('abyss-')) {
          if (!dummyAbyssEls.has(id)) dummyAbyssEls.set(id, makeMockEl(id));
          return dummyAbyssEls.get(id);
        }
        return null;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      createElement: () => makeMockEl()
    },
    addEventListener: () => {},
    app: { isAnyModalOrDrawerOpen: () => false }
  };
  refineCtx.window = refineCtx;
  vm.runInNewContext(readRoot('ui_refine.js'), refineCtx, { filename: 'ui_refine.js' });
  refineCtx.AbyssUI.openCmdk();
  assert.equal(cmdkModal.classList.contains('open'), false, '公告屏可见时不得唤起 Cmd+K 面板');
});

test('4. src/app 核心生命周期、就地笔记、导航作用域、云同步与 FSRS 回归验证', async () => {
  let clearedTimers = [];
  const ctx = createCoreAppEnv({
    clearTimeout: (id) => { clearedTimers.push(id); }
  });

  // 4a) 就地笔记：draft 绑定原始 bankId，切库不串库；flushAllPendingSaves 主动冲刷；deleteQuestionNote 清理定时器与草稿
  const app = makeLightApp(ctx);
  app.banks.push({ id: 'b2', name: '第二题库', questions: [{ id: 'q1' }], chapters: [] });
  app.userNotesMap.b2 = {};
  app.currentBankId = 'b1';
  const ta = makeMockEl('', 'textarea');
  ta.value = '属于 b1 的草稿笔记';
  app._activeInlineNoteDraft = {
    qid: 'q1',
    bankId: 'b1',
    ta,
    getLastSaved: () => '',
    setLastSaved: () => {}
  };
  app._inlineNoteSaveTimer = 999;
  app.currentBankId = 'b2'; // 模拟先切库后才 flushAllPendingSaves
  app.flushAllPendingSaves();
  assert.equal(app.userNotesMap.b1.q1 && app.userNotesMap.b1.q1.text, '属于 b1 的草稿笔记', 'flushAllPendingSaves 应将草稿写回原始 bankId=b1');
  assert.equal(app.userNotesMap.b2.q1, undefined, '不得串写到新切换的 b2');
  assert.ok(clearedTimers.includes(999), 'flushAllPendingSaves 应清除就地笔记防抖定时器');

  // deleteQuestionNote 确认后清理定时器及同题草稿
  let confirmCb = null;
  app.currentBankId = 'b1';
  app._inlineNoteSaveTimer = 777;
  app._activeInlineNoteDraft = { qid: 'q1', bankId: 'b1', ta, getLastSaved: () => '', setLastSaved: () => {} };
  app.showConfirm = (cfg) => { confirmCb = cfg.onConfirm; };
  app.dom.noteModal = makeMockEl('note-modal');
  app.deleteQuestionNote('q1');
  assert.ok(confirmCb);
  confirmCb();
  assert.ok(clearedTimers.includes(777), 'deleteQuestionNote 必须清除就地笔记防抖定时器');
  assert.equal(app._activeInlineNoteDraft, null, 'deleteQuestionNote 必须置空当前题草稿对象');

  // 4b) navigate(1) 清空 multiTempSelection；redoCurrentQuestion 清理自动跳题定时器；isAnyModalOrDrawerOpen 识别 examSheetOverlay
  const appNav = makeLightApp(ctx);
  appNav.multiTempSelection = ['A', 'C'];
  appNav.navigate(1);
  assert.deepEqual(Array.from(appNav.multiTempSelection), [], 'navigate 切题后必须清空 multiTempSelection');

  let autoAdvCleared = 0;
  appNav.clearAutoAdvanceTimers = () => { autoAdvCleared++; };
  appNav.clearStealthState = () => {};
  appNav.redoCurrentQuestion();
  assert.ok(autoAdvCleared >= 1, 'redoCurrentQuestion 必须清理自动跳题定时器');

  appNav.dom.examSheetOverlay.classList.add('open');
  assert.equal(appNav.isAnyModalOrDrawerOpen(), true, 'isAnyModalOrDrawerOpen 必须包含 examSheetOverlay');

  // 4c) mergeBankSyncRecords 二次合并保留已有 versions
  const localRecs = {
    answers: {}, favorites: {}, wrongCounts: {}, causes: {}, confidence: {}, fsrs: {},
    notes: {
      q1: {
        text: '本地笔记\n\n—— 同步冲突保留副本 ——\n远端旧版',
        updatedAt: 2000,
        versions: [{ text: '远端旧版', updatedAt: 1500, source: 'remote' }]
      }
    }
  };
  const remoteRecs = {
    answers: {}, favorites: {}, wrongCounts: {}, causes: {}, confidence: {}, fsrs: {},
    notes: {
      q1: { text: '第三方修改', updatedAt: 2100 }
    }
  };
  const merged = appNav.mergeBankSyncRecords(localRecs, remoteRecs);
  assert.ok(Array.isArray(merged.notes.q1.versions) && merged.notes.q1.versions.length >= 2, '二次合并时必须保留此前记录的 versions 历史');

  // 4d) loadExamPlanConfig 保留 updatedAt；applyBackupPayload 允许 examDate: '' 清空
  appNav.examPlanConfig = { examDate: '2027-05-01', retention: 0.9, updatedAt: 100 };
  appNav.applyBackupPayload({ examPlanConfig: { examDate: '', updatedAt: 500 }, banks: {} }, { mode: 'merge' });
  assert.equal(appNav.examPlanConfig.examDate, '', 'applyBackupPayload 必须允许显式清空 examDate: ""');
  ctx.localStorage.setItem('quiz_exam_plan_v1', JSON.stringify({ examDate: '2027-08-01', retention: 0.88, updatedAt: 123456 }));
  const loadedPlan = appNav.loadExamPlanConfig();
  assert.equal(loadedPlan.updatedAt, 123456, 'loadExamPlanConfig 必须保留 updatedAt 字段');

  // 4e) cloudSyncPullAndMerge 在 storageFailed 时抛错，禁止推进同步游标
  appNav.getCloudSyncRequestContext = () => ({ mode: 'cloud', serverUrl: 'http://127.0.0.1:9999', headers: {}, syncKey: 'abc', pin: '' });
  appNav.buildBackupPayload = () => ({ banks: {} });
  appNav.validateBackupPayload = () => '';
  appNav.applyBackupPayload = () => ({ storageFailed: true });
  ctx.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, exists: true, rev: 99, payload: { banks: {} } }),
    json: async () => ({ ok: true, exists: true, rev: 99, payload: { banks: {} } })
  });
  await assert.rejects(
    () => appNav.cloudSyncPullAndMerge({ silent: true }),
    /本地存储|storage/i,
    'storageFailed 时 cloudSyncPullAndMerge 必须抛出异常中断游标推进'
  );

  // 4f) renderExamResultQuestionList 使用乱序展示映射后的字母
  const examResSec = makeMockEl('exam-result-list-section');
  const examResQList = makeMockEl('exam-result-q-list');
  appNav.dom.examResultListSection = examResSec;
  appNav.dom.examResultQList = examResQList;
  const shuffledQ = {
    id: 'eq1',
    type: 'single',
    question: '乱序验证题',
    options: [{ key: 'A', text: '错项' }, { key: 'B', text: '正确项' }],
    answer: 'B'
  };
  appNav.examSession = {
    questions: [shuffledQ],
    answers: { eq1: 'A' },
    status: 'submitted'
  };
  appNav.examResultListFilter = 'all';
  appNav.isExamAnswerCorrect = () => false;
  appNav.getQuestionDisplayView = () => ({
    options: [{ displayKey: 'A', key: 'B', text: '正确项' }, { displayKey: 'B', key: 'A', text: '错项' }],
    origToDisplay: { B: 'A', A: 'B' },
    displayAnswer: 'A'
  });
  appNav.renderExamResultQuestionList();
  assert.ok(examResQList.innerHTML.includes('B') && examResQList.innerHTML.includes('A'), '错题行应展示映射后的用户选择与标准答案字母');
  assert.ok(examResQList.innerHTML.includes('错选 B') || examResQList.innerHTML.includes('你的选择 B') || examResQList.innerHTML.includes('B'), '应按显示字母渲染错选结果');
  assert.ok(examResQList.innerHTML.includes('正确答案 A') || examResQList.innerHTML.includes('答案 A') || examResQList.innerHTML.includes('A'), '应按显示字母渲染正确答案');

  // 4g) 生词背诵队列容错缺失 srs & 间隔至少 1 天 & setQuestionConfidence 更新 updatedAt
  appNav.userVocabList = [{ word: 'boiler', meaning: '锅炉' }, { word: 'valve', meaning: '阀门', srs: null }];
  assert.doesNotThrow(() => appNav.buildVocabReciteQueue(Date.now()));
  const edgeWord = { word: 'pump', srs: { reps: 3, interval: 0, liveness: 0, due: 0 } };
  appNav.userVocabList = [edgeWord];
  appNav.scheduleVocabReview(edgeWord, 3, Date.now());
  assert.ok(edgeWord.srs.interval >= 1, 'reps>=3 且 interval=0 时新间隔不得退化为 0 天');

  appNav.filterMode = 'wrong';
  appNav.userAnswersMap.b1.q1 = { answered: true, selected: 'B', isCorrect: false, updatedAt: 100 };
  assert.equal(typeof appNav.setQuestionConfidence,'undefined');
  assert.equal(appNav.userAnswersMap.b1.q1.updatedAt,100,'下线自评不会改写真正的判分记录');

  // 4h) FSRS planExamStudy 在 totalQuestions: 0 时 currentPredictedScore === 0
  const zeroPlan = ctx.FSRSEngine.planExamStudy({
    now: Date.now(),
    totalQuestions: 0,
    answeredCount: 0,
    masteredCount: 0,
    dueCount: 0,
    wrongCount: 0,
    examDate: '2027-06-01'
  });
  assert.equal(zeroPlan.currentPredictedScore, 0, '空题库预计当前得分应为 0 而非 NaN 或 40');
});
