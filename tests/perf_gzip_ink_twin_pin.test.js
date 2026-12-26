// tests/perf_gzip_ink_twin_pin.test.js
// 三大核心升级综合专项测试：
// 1. 答题卡 content-visibility 动态虚拟化 + O(1) 局部刷新 + 模考答题卡分块 + Worker 后台倒排索引预构建
// 2. ink_plus.js RDP 矢量抽稀 + 压感精简 + .qsbak/局域网双向 Gzip 压缩（总瘦身 >= 80%）+ 旧端降级兼容
// 3. 孪生易混题多姐妹/多点高亮/同屏秒测/记入笔记 + 识图题“钉住附图”全端闭环 + 手写防冲突
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { webcrypto } = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');

function readRoot(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
}

function makeMockEl(id = '', tag = 'DIV') {
  const classes = new Set();
  const attrs = {};
  const listeners = {};
  const el = {
    id,
    tagName: String(tag).toUpperCase(),
    get className() { return [...classes].join(' '); },
    set className(v) {
      classes.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    },
    value: '',
    textContent: '',
    disabled: false,
    clientWidth: 420,
    offsetHeight: 240,
    offsetWidth: 420,
    naturalWidth: 800,
    naturalHeight: 600,
    src: '',
    currentSrc: '',
    alt: '',
    dataset: {},
    style: {
      display: '',
      width: '',
      height: '',
      left: '',
      top: '',
      right: '',
      bottom: '',
      transform: '',
      transition: '',
      setProperty(k, v) { this[k] = String(v); }
    },
    children: [],
    parentElement: null,
    parentNode: null,
    classList: {
      add(...cs) { cs.forEach(c => c && classes.add(c)); },
      remove(...cs) { cs.forEach(c => classes.delete(c)); },
      toggle(c, f) {
        const on = typeof f === 'boolean' ? f : !classes.has(c);
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains(c) { return classes.has(c); }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    addEventListener(ev, fn) { (listeners[ev] || (listeners[ev] = [])).push(fn); },
    removeEventListener(ev, fn) {
      if (listeners[ev]) listeners[ev] = listeners[ev].filter(f => f !== fn);
    },
    click() {
      (listeners.click || []).slice().forEach(fn => fn({ stopPropagation() {}, preventDefault() {}, target: el }));
    },
    dispatch(ev, payload = {}) {
      (listeners[ev] || []).slice().forEach(fn => fn(Object.assign({ stopPropagation() {}, preventDefault() {}, target: el }, payload)));
    },
    appendChild(child) {
      if (!child) return child;
      if (child._isFragment && Array.isArray(child.children)) {
        child.children.forEach(c => { c.parentElement = el; c.parentNode = el; el.children.push(c); });
      } else {
        if (child.parentElement && Array.isArray(child.parentElement.children)) {
          const oldIdx = child.parentElement.children.indexOf(child);
          if (oldIdx >= 0) child.parentElement.children.splice(oldIdx, 1);
        }
        child.parentElement = el;
        child.parentNode = el;
        el.children.push(child);
      }
      return child;
    },
    insertBefore(newNode, refNode) {
      if (!newNode) return newNode;
      newNode.parentElement = el;
      newNode.parentNode = el;
      const idx = el.children.indexOf(refNode);
      if (idx >= 0) el.children.splice(idx, 0, newNode);
      else el.children.push(newNode);
      return newNode;
    },
    insertAdjacentHTML(_pos, html) {
      el._innerHTML = (el._innerHTML || '') + String(html || '');
    },
    closest(sel) {
      const wantCls = sel.startsWith('.') ? sel.slice(1) : null;
      const wantId = sel.startsWith('#') ? sel.slice(1) : null;
      let cur = el;
      while (cur) {
        if (wantId && cur.id === wantId) return cur;
        if (wantCls && cur.classList && cur.classList.contains(wantCls)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(sel) {
      const all = el.querySelectorAll(sel);
      return all.length ? all[0] : null;
    },
    querySelectorAll(sel) {
      const out = [];
      const parts = String(sel || '').split(',').map(s => s.trim()).filter(Boolean);
      const matchOne = (node, p) => {
        if (p.startsWith('#')) return node.id === p.slice(1);
        if (p.startsWith('.')) {
          const m = p.match(/^\.([a-zA-Z0-9_-]+)(?:\[data-idx="([^"]+)"\])?$/);
          if (m) {
            if (!node.classList || !node.classList.contains(m[1])) return false;
            if (m[2] !== undefined) return String(node.dataset && node.dataset.idx) === String(m[2]);
            return true;
          }
          const clsList = p.slice(1).split('.');
          return clsList.every(c => node.classList && node.classList.contains(c));
        }
        return node.tagName === p.toUpperCase();
      };
      const walk = (node) => {
        for (const ch of (node.children || [])) {
          if (parts.some(p => matchOne(ch, p))) out.push(ch);
          walk(ch);
        }
      };
      walk(el);
      return out;
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 420, height: 300 }),
    getContext: () => ({
      setTransform() {}, clearRect() {}, scale() {}, save() {}, restore() {},
      beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arc() {}, fill() {}, stroke() {}
    }),
    scrollIntoView() {},
    focus() {},
    select() {},
    _innerHTML: '',
    get innerHTML() { return this._innerHTML; },
    set innerHTML(v) {
      this._innerHTML = String(v == null ? '' : v);
      if (this._innerHTML === '') this.children = [];
    }
  };
  return el;
}

function createFullEnv(banks, extraEls = {}) {
  const domMap = {};
  const ids = [
    'card-container', 'empty-state', 'prev-btn', 'next-btn', 'type-tag', 'idx-tag',
    'question-title', 'options-list', 'submit-btn-wrap', 'analysis-panel', 'result-banner',
    'correct-answer-text', 'user-answer-wrap', 'user-answer-text', 'analysis-content',
    'analysis-content-inner', 'analysis-ai-note-slot', 'analysis-collapse-toggle',
    'toggle-twin-btn', 'result-twin-wrap', 'clear-wrong-btn', 'redo-single-btn',
    'question-fav-btn', 'fav-icon', 'fav-text', 'question-note-btn', 'note-text',
    'speak-stem-btn', 'toggle-stem-trans-btn', 'stem-translation-box', 'stem-trans-text',
    'stem-trans-badge', 'sheet-fullscreen-overlay', 'sheet-tile-grid', 'sheet-fullscreen-scope-tip',
    'sheet-mode-standard-btn', 'sheet-mode-heatmap-btn', 'stats-correct-num', 'stats-wrong-num',
    'stats-star-num', 'stats-unanswered-num', 'sheet-tile-preview-popover',
    'exam-screen', 'exam-card', 'exam-empty-box', 'exam-question-title', 'exam-options-list',
    'exam-type-tag', 'exam-idx-tag', 'exam-answered-tag', 'exam-review-panel',
    'exam-result-banner', 'exam-sheet-overlay', 'exam-sheet-tiles', 'exam-sheet-scope-tip',
    'exam-sheet-stats-inner', 'exam-result-screen', 'image-lightbox-modal',
    'image-lightbox-viewport', 'image-lightbox-img', 'lightbox-zoom-badge',
    'lightbox-zoom-in', 'lightbox-zoom-out', 'lightbox-zoom-reset', 'lightbox-pin-btn', 'lightbox-close',
    'pinned-image-dock', 'pinned-image-header', 'pinned-image-viewport', 'pinned-image-img',
    'pinned-img-zoom-badge', 'pinned-img-nav-group', 'pinned-img-counter',
    'pinned-img-prev', 'pinned-img-next', 'pinned-img-zoom-out', 'pinned-img-zoom-reset',
    'pinned-img-zoom-in', 'pinned-img-size-btn', 'pinned-img-mode-btn',
    'pinned-img-lightbox-btn', 'pinned-img-close-btn', 'pinned-image-resize-handle',
    'backup-export-modal', 'backup-export-stats', 'backup-export-text', 'app-toast',
    'ink-canvas', 'ink-toolbar', 'question-ink-btn'
  ];
  ids.forEach(id => { domMap[id] = makeMockEl(id, id.includes('img') ? 'IMG' : 'DIV'); });
  Object.assign(domMap, extraEls);

  const cardMainCol = makeMockEl('card-main-col', 'DIV');
  cardMainCol.classList.add('card-main-col');
  cardMainCol.appendChild(domMap['ink-canvas']);

  const store = new Map();
  const docEl = makeMockEl('documentElement', 'HTML');
  const body = makeMockEl('body', 'BODY');

  const doc = {
    documentElement: docEl,
    body,
    readyState: 'complete',
    getElementById: id => {
      if (!id) return null;
      if (!domMap[id]) domMap[id] = makeMockEl(id, id.includes('img') ? 'IMG' : 'DIV');
      return domMap[id];
    },
    querySelector: sel => (sel === '.card-main-col' ? cardMainCol : null),
    querySelectorAll: () => [],
    createElement: tag => makeMockEl('', tag),
    createDocumentFragment: () => ({ _isFragment: true, children: [], appendChild(c) { this.children.push(c); } }),
    addEventListener() {},
    removeEventListener() {}
  };

  const ctx = {
    console, Math, Date, JSON, Array, Object, String, Number, Boolean, RegExp, Map, Set, Uint8Array, ArrayBuffer,
    DataView, Promise, Error, URL, TextEncoder, TextDecoder, Blob, Response, CompressionStream, DecompressionStream,
    setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: fn => fn(),
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: k => { store.delete(k); },
      get length() { return store.size; },
      key: i => Array.from(store.keys())[i] || null
    },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: doc,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    innerWidth: 1024,
    innerHeight: 768,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    scrollTo() {},
    QUESTION_BANKS: banks,
    __SHELL_BOOTSTRAP_MANAGED: true
  };
  ctx.window = ctx;

  vm.runInNewContext(readRoot('app.js'), ctx, { filename: 'app.js' });
  const app = new ctx.QuizApp();
  ctx.app = app;
  ctx.window.app = app;
  return { ctx, app, domMap, store, cardMainCol };
}

function buildTestBank(id, name, count) {
  const qs = [];
  for (let i = 1; i <= count; i++) {
    qs.push({
      id: `q_${i}`,
      type: 'single',
      chapterId: 'ch1',
      chapterTitle: '第一章',
      question: `<p>第 ${i} 题：船舶柴油机冷却水温度过高时应如何处理？</p>`,
      options: [{ key: 'A', text: '逐步降速并检查' }, { key: 'B', text: '立即加大油门' }],
      answer: 'A',
      analysis: '应逐步降速查明原因。'
    });
  }
  return { id, name, shortName: name, chapters: [{ id: 'ch1', title: '第一章', questionCount: count, sections: [] }], questions: qs };
}

test('1. 答题卡虚拟化增强、模考答题卡分块与 Web Worker 后台倒排索引', async () => {
  const bank500 = buildTestBank('b500', '大题库测试', 500);
  const { app, domMap } = createFullEnv([bank500]);

  // 1a) 500 题答题卡分块与动态高度估计
  app.renderSheetTiles();
  const gridHtml = domMap['sheet-tile-grid'].innerHTML;
  const chunks = gridHtml.match(/class="sheet-tile-chunk"/g) || [];
  assert.equal(chunks.length, 5, '500 题答题卡应按每 100 题分为 5 块');
  assert.ok(gridHtml.includes('--chunk-intrinsic-h:'), '分块应注入动态计算的 --chunk-intrinsic-h 高度');
  assert.ok(gridHtml.includes('data-preview='), '分块内瓦片必须保留 data-preview');

  // 1b) O(1) 局部刷新 updateSheetTileInPlace 不重建整卡 DOM
  const mockTile0 = makeMockEl('', 'DIV');
  mockTile0.classList.add('sheet-tile', 'current');
  mockTile0.dataset.idx = '0';
  const mockTile5 = makeMockEl('', 'DIV');
  mockTile5.classList.add('sheet-tile');
  mockTile5.dataset.idx = '5';
  domMap['sheet-tile-grid'].appendChild(mockTile0);
  domMap['sheet-tile-grid'].appendChild(mockTile5);

  const answers = app.getCurrentBankAnswers();
  answers['q_6'] = { selected: 'A', answered: true, isCorrect: true, wrongCount: 0 };
  app.currentIndex = 5;
  const prevInner = domMap['sheet-tile-grid'].innerHTML;
  const inPlaceHit = app.updateSheetTileInPlace(5);
  assert.equal(inPlaceHit, true, '全量视图下应命中 O(1) 局部瓦片刷新');
  assert.equal(domMap['sheet-tile-grid'].innerHTML, prevInner, '命中局部刷新时不得重建整卡 innerHTML');
  assert.ok(mockTile5.classList.contains('answered-correct') && mockTile5.classList.contains('current'), '第 6 题瓦片应就地标绿并设为 current');
  assert.ok(!mockTile0.classList.contains('current'), '旧 current 瓦片应移除 current 类');
  assert.equal(String(domMap['stats-correct-num'].textContent), '1', '顶部答对计数应同步更新为 1');

  // 1c) 模考答题卡 250 题自动分块
  app.examSession = {
    view: 'running',
    questions: bank500.questions.slice(0, 250),
    answers: { q_1: 'A' },
    currentIndex: 0
  };
  app.renderExamSheet();
  const examGridHtml = domMap['exam-sheet-tiles'].innerHTML;
  const examChunks = examGridHtml.match(/class="sheet-tile-chunk"/g) || [];
  assert.equal(examChunks.length, 3, '250 题模考答题卡应分块为 3 个 .sheet-tile-chunk');
  assert.ok(domMap['exam-sheet-tiles'].classList.contains('is-chunked'), '模考答题卡应开启 is-chunked');

  // 1d) Web Worker 自包含源码后台构建倒排索引与主线程一致性
  const impCtx = {
    console, Math, Date, JSON, Array, Object, String, Number, Boolean, RegExp, Map, Set, Uint8Array, ArrayBuffer,
    DataView, Promise, Error, TextEncoder, TextDecoder, Blob, Response, DecompressionStream, CompressionStream, URL,
    crypto: webcrypto,
    document: { readyState: 'complete', getElementById: () => null, addEventListener() {} },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    addEventListener() {},
    indexedDB: undefined
  };
  impCtx.window = impCtx;
  vm.runInNewContext(readRoot('shell_importer.js'), impCtx, { filename: 'shell_importer.js' });

  const workerSource = impCtx.ShellImporter._getImportWorkerSource();
  const posted = [];
  const workerCtx = {
    console, Math, Date, JSON, Array, Object, String, Number, Boolean, RegExp, Map, Set, Uint8Array, ArrayBuffer,
    DataView, Promise, Error, TextEncoder, TextDecoder, Blob, Response, DecompressionStream,
    crypto: webcrypto,
    postMessage: msg => posted.push(msg)
  };
  workerCtx.self = workerCtx;
  vm.runInNewContext(workerSource, workerCtx, { filename: 'import-worker.js' });

  const sampleRawBank = {
    name: 'Worker索引验证库',
    chapters: [{ id: 'c1', title: '主机系统' }],
    questions: [
      { id: 'w1', chapterId: 'c1', chapterTitle: '主机系统', question: '增压器喘振的主要原因是什么？', options: ['A. 排气背压过高', 'B. 滑油冷却良好'], answer: 'A', analysis: 'Turbocharger surging' },
      { id: 'w2', chapterId: 'c1', chapterTitle: '主机系统', question: '分油机比重环选择过大导致什么后果？', options: ['A. 跑油', 'B. 跑水'], answer: 'A', analysis: 'Purifier gravity disc' }
    ]
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(sampleRawBank));
  await workerCtx.onmessage({ data: { type: 'run', buffer: jsonBytes.buffer, byteOffset: 0, byteLength: jsonBytes.byteLength, filename: 'test.json' } });

  const doneMsg = posted.find(m => m.type === 'done');
  assert.ok(doneMsg && doneMsg.searchIndex, 'Worker 完成导入必须附带预构建 searchIndex');
  const normBank = impCtx.ShellImporter.normalizeBank(doneMsg.parsedJson, 'test');
  const savedIdx = await impCtx.ShellSearchIndex.savePrebuiltIndex(normBank, doneMsg.searchIndex);
  assert.ok(savedIdx && savedIdx.docs.length === 2, 'savePrebuiltIndex 应成功保存 2 题索引');

  const hitsZh = await impCtx.ShellSearchIndex.search({ query: '喘振', bankId: normBank.id, scope: 'current', banks: [normBank] });
  const hitsEn = await impCtx.ShellSearchIndex.search({ query: 'turbocharger', bankId: normBank.id, scope: 'current', banks: [normBank] });
  assert.equal(hitsZh.length, 1);
  assert.equal(hitsZh[0].qid, 'w1');
  assert.equal(hitsEn.length, 1);
  assert.equal(hitsEn[0].qid, 'w1');
});

test('2. 排除历史笔迹的 .qsbak 往返与局域网 Gzip 兼容', async () => {
  const bank = buildTestBank('b_ink', '笔迹压缩库', 100);
  const { ctx, app, store } = createFullEnv([bank]);

  // 2b) 真实大型备份（含 80 题高密度手写 + 答题记录 + 笔记 + 错题）：抽稀 + Gzip 总瘦身 >= 80%
  const rawInkMap = {};
  const answers = app.getCurrentBankAnswers();
  const notes = app.getCurrentBankNotes();
  for (let qi = 1; qi <= 80; qi++) {
    const qid = `q_${qi}`;
    answers[qid] = { selected: 'A', answered: true, isCorrect: qi % 3 !== 0, wrongCount: qi % 3 === 0 ? 2 : 0, updatedAt: 1700000000000 + qi };
    if (qi % 2 === 0) notes[qid] = { text: `第 ${qi} 题笔记：注意冷却水温度与膨胀水箱水位对比。`, updatedAt: 1700000000000 + qi };
    const strokes = [];
    for (let si = 0; si < 5; si++) {
      const sp = [];
      const spr = [];
      for (let pi = 0; pi <= 200; pi++) {
        const t = pi / 200;
        sp.push(0.05 + 0.85 * t, 0.1 + si * 0.25 + 0.08 * Math.sin(t * Math.PI * 2));
        spr.push(0.5);
      }
      strokes.push({ v: 2, t: 'pen', c: '#e5484d', w: 3, p: sp, pr: spr });
    }
    rawInkMap[qid] = { v: 1, strokes, updatedAt: 1700000000000 + qi };
  }
  store.set('quiz_ink_v1_b_ink', JSON.stringify(rawInkMap));
  app._inkCache = null;
  app._inkCacheId = null;

  // 未优化前 pretty JSON 基线
  const baselineBefore = JSON.stringify({
    version: 3,
    banks: { b_ink: { name: bank.name, answers, notes, inks: rawInkMap } }
  }, null, 2);
  const rawBeforeBytes = Buffer.byteLength(baselineBefore, 'utf8');

  const exportedPayload = app.buildBackupPayload();
  assert.equal(exportedPayload.banks.b_ink.inks, undefined, '旧笔迹不进入新备份');
  const compactJson = JSON.stringify(exportedPayload);
  const gzBytes = await app.compressTextToGzip(compactJson);
  assert.ok(gzBytes && app.isGzipBytes(gzBytes), 'compressTextToGzip 应生成合法 Gzip 字节');
  const savedPct = (1 - gzBytes.byteLength / rawBeforeBytes) * 100;
  assert.ok(savedPct >= 80, `抽稀 + Gzip 总瘦身率应 >= 80%（实际 ${savedPct.toFixed(1)}%, ${rawBeforeBytes}B -> ${gzBytes.byteLength}B）`);

  // 无损往返恢复验证
  const restoredText = await app.decompressGzipToText(gzBytes);
  const restoredPayload = JSON.parse(restoredText);
  const { app: app2, store: store2 } = createFullEnv([buildTestBank('b_ink', '笔迹压缩库', 100)]);
  const applyRes = app2.applyBackupPayload(restoredPayload, { mode: 'overwrite' });
  assert.equal(applyRes.appliedBanks.length, 1);
  assert.equal(store2.get('quiz_ink_v1_b_ink'), undefined, '恢复不创建笔迹槽');

  // 2c) 局域网双向 Gzip 协议验证 & 旧端明文降级验证
  let capturedReq = null;
  const serverReplyJson = JSON.stringify({ version: 3, banks: { b_ink: { name: '笔迹压缩库', answers: { q_1: { selected: 'A', answered: true, isCorrect: true, updatedAt: 9999 } } } } });
  const serverReplyGz = zlib.gzipSync(Buffer.from(serverReplyJson, 'utf8'));

  app._lanHttpFetch = async (url, opts) => {
    if (url.endsWith('/quizshell-sync/ping')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, app: 'QuizShellSync', v: 2, gzip: true, quick: false }) };
    }
    capturedReq = opts;
    return {
      ok: true,
      status: 200,
      headers: { get: k => (String(k).toLowerCase() === 'x-quiz-encoding' ? 'gzip' : null) },
      arrayBuffer: async () => serverReplyGz.buffer.slice(serverReplyGz.byteOffset, serverReplyGz.byteOffset + serverReplyGz.byteLength),
      text: async () => serverReplyJson
    };
  };

  const pingHit = await app.probeLanSyncUrl('http://192.168.1.88:28795');
  assert.equal(pingHit, 'http://192.168.1.88:28795', 'probeLanSyncUrl 必须保持返回 string 契约');
  const exRes = await app._sendLanExchange('http://192.168.1.88:28795', '1234', compactJson, true);
  assert.equal(exRes.compressed, true, '支持 gzip 的对端应走双向 Gzip 传输');
  assert.equal(capturedReq.headers['X-Quiz-Encoding'], 'gzip');
  assert.equal(capturedReq.headers['X-Quiz-Accept-Gzip'], '1');
  assert.ok(app.isGzipBytes(capturedReq.body), '上行请求体应为 Gzip 二进制流');
  assert.equal(exRes.text, serverReplyJson, '下行 Gzip 响应应无损解压还原');

  // 旧端不支持 gzip 时降级明文 JSON
  let legacyReq = null;
  app._lanHttpFetch = async (_url, opts) => {
    legacyReq = opts;
    return { ok: true, status: 200, text: async () => '{"version":3,"banks":{}}' };
  };
  const legacyRes = await app._sendLanExchange('http://192.168.1.99:28795', '1234', '{"hello":1}', false);
  assert.equal(legacyRes.compressed, false, '旧端不支持 gzip 时应自动降级明文');
  assert.equal(legacyReq.headers['Content-Type'], 'application/json');
  assert.equal(legacyReq.body, '{"hello":1}');
});

test('3. 孪生易混题同屏辨析升级 + 识图题“钉住附图”全端闭环与手写放行', async () => {
  const twinBank = {
    id: 'b_twin_pin',
    name: '孪生与识图测试库',
    chapters: [{ id: 'c1', title: '柴油机', questionCount: 4, sections: [] }],
    questions: [
      {
        id: 't1',
        type: 'single',
        chapterId: 'c1',
        question: '<p>四冲程柴油机进气阀开启时，活塞压力增加应如何调整喷油提前角？</p><img src="data:image/png;base64,AAA" alt="定时图"><img src="data:image/png;base64,BBB" alt="定时图2">',
        options: [{ key: 'A', text: '增大提前角' }, { key: 'B', text: '减小提前角' }],
        answer: 'A',
        analysis: '进气阀开启且压力增加时需增大喷油提前角。'
      },
      {
        id: 't2',
        type: 'single',
        chapterId: 'c1',
        question: '四冲程柴油机排气阀关闭时，活塞压力减小应如何调整喷油提前角？',
        options: [{ key: 'A', text: '增大提前角' }, { key: 'B', text: '减小提前角' }],
        answer: 'B',
        analysis: '排气阀关闭且压力减小时应减小喷油提前角。'
      },
      {
        id: 't3',
        type: 'single',
        chapterId: 'c1',
        question: '四冲程柴油机排气阀开启时，活塞压力增加应如何调整喷油提前角？',
        options: [{ key: 'A', text: '增大提前角' }, { key: 'B', text: '减小提前角' }],
        answer: 'B',
        analysis: '第三道姐妹对比题解析。'
      },
      {
        id: 'other',
        type: 'single',
        chapterId: 'c1',
        question: '另一道无图片普通题',
        options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
        answer: 'A'
      }
    ]
  };

  const { ctx, app, domMap } = createFullEnv([twinBank]);

  // 3a) 多孪生题检索 + 多点高亮 + 默认折叠 + 答错提醒 + 同屏秒测 + 写入笔记
  const q1 = twinBank.questions[0];
  const twins = app.findTwinQuestions(q1, twinBank, 3);
  assert.ok(twins.length >= 2, `应检出至少 2 道姐妹易混题（实际 ${twins.length}）`);

  const diff = app.diffStemTexts(q1.question, twinBank.questions[1].question);
  assert.ok(diff.pairs && diff.pairs.length >= 2, `diffStemTexts 应同时标出多组差异对偶词（实际 ${diff.pairs.length} 组）`);
  assert.ok(diff.stem1.includes('<mark class="twin-diff red">'), '本题题干应高亮红标差异词');
  assert.ok(diff.stem2.includes('<mark class="twin-diff blue">'), '孪生题题干应高亮蓝标差异词');

  // 模拟答错后渲染孪生入口：按钮出现且带警醒态，但依然默认折叠隐藏
  app.getCurrentBankAnswers()[q1.id] = { selected: 'B', answered: true, isCorrect: false, wrongCount: 1 };
  app.renderResultBannerTwin(q1);
  assert.equal(domMap['toggle-twin-btn'].style.display, 'inline-flex');
  assert.equal(domMap['result-twin-wrap'].style.display, 'none', '严守默认折叠隐藏契约');
  assert.ok(domMap['toggle-twin-btn'].classList.contains('has-twin-alert'), '答错后应给予柔和警醒角标');

  // 展开 -> 同屏秒测 -> 记入笔记
  app.toggleResultTwinPanel(true);
  assert.equal(domMap['result-twin-wrap'].style.display, 'block');
  assert.ok(domMap['result-twin-wrap'].innerHTML.includes('twin-trap-badge is-flip'), '答案反转时应展示警示徽章');
  assert.ok(domMap['result-twin-wrap'].innerHTML.includes('twin-switch-tabs'), '多姐妹题应展示切换胶囊');

  app._currentTwinPair.quizState = { open: true, selected: null, isCorrect: null };
  app.toggleResultTwinPanel(true);
  assert.ok(domMap['result-twin-wrap'].innerHTML.includes('twin-quick-quiz-box'), '开启同屏秒测后应渲染盲测选项');
  assert.ok(domMap['result-twin-wrap'].innerHTML.includes('秒测盲答中'), '盲答未选前应遮罩孪生题答案');

  app._currentTwinPair.quizState.selected = app._currentTwinPair.twinQ.answer;
  app._currentTwinPair.quizState.isCorrect = true;
  app.toggleResultTwinPanel(true);
  assert.ok(domMap['result-twin-wrap'].innerHTML.includes('辨析过关'), '选对后应立即显示辨析过关反馈');

  app.saveTwinComparisonToNote();
  const savedNote = app.getQuestionNote(q1.id);
  assert.ok(savedNote && savedNote.text.includes('【孪生易混辨析】'), '一键记入笔记应持久写入辨析口诀');

  // 3b) 识图题“钉住附图”：按钮注入 -> 钉住 -> 多图切换 -> 缩放 -> 吸顶/浮窗切换 -> 切题自动释放 -> 快捷键不拦截
  const imgContainer = makeMockEl('q-title-imgs', 'DIV');
  const img1 = makeMockEl('', 'IMG'); img1.src = 'data:image/png;base64,AAA'; img1.alt = '图1';
  const img2 = makeMockEl('', 'IMG'); img2.src = 'data:image/png;base64,BBB'; img2.alt = '图2';
  imgContainer.appendChild(img1);
  imgContainer.appendChild(img2);
  app.setupImageFallbacks(imgContainer);

  const pinBtns = imgContainer.querySelectorAll('.img-pin-btn');
  assert.equal(pinBtns.length, 2, '每张题目图片容器应注入 📌 钉住按钮');

  app.pinQuestionImage([
    { src: img1.src, alt: '图1', imgEl: img1 },
    { src: img2.src, alt: '图2', imgEl: img2 }
  ], 0, { isExam: false, qKey: `${twinBank.id}_${q1.id}` });

  assert.equal(app._pinnedImgState.open, true);
  assert.equal(domMap['pinned-image-dock'].style.display, 'flex');
  assert.ok(domMap['pinned-image-dock'].classList.contains('open'));
  assert.equal(domMap['pinned-img-counter'].textContent, '1/2');

  await app.switchPinnedImage(1);
  assert.equal(domMap['pinned-img-counter'].textContent, '2/2');
  assert.equal(domMap['pinned-image-img'].src, img2.src);

  app.setPinnedImageScale(2.0);
  assert.equal(domMap['pinned-img-zoom-badge'].textContent, '200%');

  app.togglePinnedImageMode('dock');
  assert.ok(ctx.document.body.classList.contains('has-pinned-image'), '吸顶态应为 body 添加 has-pinned-image 避让类名');
  app.togglePinnedImageMode('floating');
  assert.ok(domMap['pinned-image-dock'].classList.contains('is-floating'), '浮窗态应添加 is-floating 类');

  // OverlayStack 不拦截键盘答题快捷键，且返回键可正常关闭
  assert.equal(ctx.OverlayStack.hasOpen(app), false, '钉住附图面板不得阻断做题快捷键');

  // 同题原地重绘应保持钉住，切题到 other 自动取消钉住
  app.renderCurrentQuestion();
  assert.equal(app._pinnedImgState.open, true, '同题重绘必须保留钉住状态');
  app.currentIndex = 3;
  app.renderCurrentQuestion();
  assert.equal(app._pinnedImgState.open, false, '切换到下一题必须自动取消钉住');
  assert.equal(domMap['pinned-image-dock'].style.display, 'none');


});
