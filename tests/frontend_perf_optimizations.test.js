'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function extractBlock(src, startMarker) {
  const start = src.indexOf(startMarker);
  assert.notEqual(start, -1, `未找到源码片段: ${startMarker}`);
  const braceStart = src.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`括号未闭合: ${startMarker}`);
}

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...names) { names.forEach(n => n && set.add(n)); },
    remove(...names) { names.forEach(n => set.delete(n)); },
    toggle(name, force) {
      if (force === undefined) {
        if (set.has(name)) { set.delete(name); return false; }
        set.add(name); return true;
      }
      if (force) { set.add(name); return true; }
      set.delete(name); return false;
    },
    contains(name) { return set.has(name); },
    toString() { return Array.from(set).join(' '); }
  };
}

test('1. ShellImageStore 观察器：修复 data-qzimg 属性并过滤无图子树与高频文本节点', async () => {
  const src = read('src/shell_importer/10_30_image_store.js');
  assert.match(src, /hasAttribute\('data-qzimg'\)/, '应检测真实水合属性 data-qzimg');
  assert.doesNotMatch(src, /hasAttribute\('data-shell-img'\)/, '不应再保留错误的 data-shell-img');
  const fnSrc = extractBlock(src, 'function installDomObserver()');

  let moCallback = null;
  const hydrated = [];
  let _observerInstalled = false;
  const document = { body: {}, addEventListener() {} };
  class MockMutationObserver {
    constructor(cb) { moCallback = cb; }
    observe() {}
  }
  const ctx = vm.createContext({
    Set, Array, Promise, queueMicrotask, document,
    MutationObserver: MockMutationObserver,
    _observerInstalled,
    hydrateRoot(root) { hydrated.push(root); }
  });
  vm.runInContext(`${fnSrc}; installDomObserver();`, ctx);
  assert.equal(typeof moCallback, 'function');
  hydrated.length = 0;

  const qzImg = { nodeType: 1, tagName: 'IMG', isConnected: true, parentNode: null, hasAttribute: (a) => a === 'data-qzimg' };
  const plainImg = { nodeType: 1, tagName: 'IMG', isConnected: true, parentNode: null, hasAttribute: () => false };
  const textDiv = {
    nodeType: 1, tagName: 'DIV', childElementCount: 2, isConnected: true, parentNode: null,
    classList: makeClassList(['question-title']),
    getElementsByTagName: (t) => (t === 'img' ? [] : [])
  };
  const cmdkItem = {
    nodeType: 1, tagName: 'DIV', childElementCount: 2, isConnected: true, parentNode: null,
    classList: makeClassList(['abyss-cmdk-item']),
    getElementsByTagName: () => [qzImg]
  };
  const imgBox = {
    nodeType: 1, tagName: 'DIV', childElementCount: 1, isConnected: true, parentNode: null,
    classList: makeClassList(['stem-wrap']),
    getElementsByTagName: (t) => (t === 'img' ? [qzImg] : [])
  };

  moCallback([{ addedNodes: [qzImg, plainImg, textDiv, cmdkItem, imgBox] }]);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(hydrated, [qzImg, imgBox]);
});

test('2. 桌面侧边栏：定时器按需启停 + 同窗口切题 O(1) 原地切换 + 章节渲染键短路', () => {
  const sidebarSrc = read('src/ui_refine/20_abyss_core_sidebar.js');
  const bootSrc = read('src/ui_refine/50_settings_and_boot.js');
  assert.match(bootSrc, /syncAbyssSidebarTimer\(\)/, '50_settings_and_boot 应在状态变化时停启侧栏定时器');

  const timerSrc = extractBlock(sidebarSrc, 'function updateAbyssSidebarTimerText()');
  const syncTimerSrc = extractBlock(sidebarSrc, 'function syncAbyssSidebarTimer()');
  const refreshSrc = extractBlock(sidebarSrc, 'function refreshAbyssDesktopSidebar(force)');

  let activeIntervals = 0;
  let nextTimerId = 1;
  const timers = new Map();
  let computeCalls = 0;
  let sheetInnerWrites = 0;

  const timerEl = { textContent: '' };
  const bodyCls = makeClassList(['abyss-sidebar-expanded']);
  const chBox = {
    _abyssHtml: '',
    _abyssChapterKey: '',
    childElementCount: 0,
    querySelector: () => null,
    appendChild() {}
  };
  const cellMap = new Map();
  const makeCell = (idx, cls) => ({
    idx,
    classList: makeClassList(cls),
    dataset: { abyssQidx: String(idx) }
  });
  const sheetBox = {
    _abyssHtml: '',
    _abyssWin: null,
    classList: makeClassList(),
    set innerHTML(html) {
      sheetInnerWrites++;
      cellMap.clear();
      const re = /class="([^"]+)" data-abyss-qidx="(\d+)"/g;
      let m;
      while ((m = re.exec(html))) {
        const idx = Number(m[2]);
        cellMap.set(idx, makeCell(idx, m[1].split(/\s+/).filter(Boolean)));
      }
    },
    querySelector(sel) {
      if (sel === '.abyss-sb-cell.is-cur') {
        for (const c of cellMap.values()) if (c.classList.contains('is-cur')) return c;
        return null;
      }
      const m = sel.match(/\[data-abyss-qidx="(\d+)"\]/);
      if (m) return cellMap.get(Number(m[1])) || null;
      return null;
    }
  };
  const elements = { 'abyss-sb-timer': timerEl, 'abyss-sb-chapters': chBox, 'abyss-sb-sheet': sheetBox };
  const questions = Array.from({ length: 10 }, (_, i) => ({ id: 'q' + i, chapterId: 'c1' }));
  const answers = { q0: { answered: true, isCorrect: true }, q1: { answered: true, isCorrect: false } };
  const app = {
    currentBankId: 'b1',
    currentChapterId: 'all',
    currentList: questions,
    currentIndex: 0,
    getCurrentBank: () => ({ id: 'b1', questions }),
    getCurrentBankAnswers: () => answers
  };
  const document = { hidden: false, body: { classList: bodyCls } };
  const ctx = vm.createContext({
    document,
    ABYSS_DESKTOP_MQ: { matches: true },
    abyssSessionStart: Date.now() - 65000,
    abyssTimerId: null,
    abyssDataRevision: 1,
    $: (id) => elements[id] || null,
    getApp: () => app,
    invalidateAbyssData() { ctx.abyssDataRevision++; },
    syncAbyssSidebarToggle() {},
    ensureAbyssDesktopSidebar() {},
    computeChapterStats() {
      computeCalls++;
      return [{ id: 'c1', title: '第一章', total: 10, answered: 2, mastered: 1, coverage: 20, accuracy: 50 }];
    },
    chapterAccuracyText: () => '50%',
    escHtml: (s) => String(s),
    replaceAbyssHtml(el, html) {
      if (el._abyssHtml === html) return;
      el._abyssHtml = html;
      el.innerHTML = html;
      if (el === chBox) chBox.childElementCount = 1;
    },
    filterAbyssChapters() {},
    setInterval(fn) {
      const id = nextTimerId++;
      timers.set(id, fn);
      activeIntervals = timers.size;
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
      activeIntervals = timers.size;
    },
    Date, Math, String, Number, Array, Boolean
  });

  vm.runInContext(`${timerSrc}\n${syncTimerSrc}\n${refreshSrc}`, ctx);

  ctx.refreshAbyssDesktopSidebar(false);
  assert.equal(activeIntervals, 1, '展开可见时应启动定时器');
  assert.equal(computeCalls, 1, '首次应计算章节统计');
  assert.equal(sheetInnerWrites, 1, '首次应构建微型答题卡');
  const cell0Ref = cellMap.get(0);
  const cell1Ref = cellMap.get(1);

  // 同窗口切题：不应重算章节，也不应重建答题卡 innerHTML
  app.currentIndex = 1;
  ctx.refreshAbyssDesktopSidebar(false);
  assert.equal(computeCalls, 1, '章节键未变时应跳过统计与重拼');
  assert.equal(sheetInnerWrites, 1, '同窗口切题不应重写答题卡 innerHTML');
  assert.equal(cellMap.get(0), cell0Ref, '原 DOM 单元格引用应保持不变');
  assert.equal(cellMap.get(1), cell1Ref, '目标 DOM 单元格引用应保持不变');
  assert.equal(cell0Ref.classList.contains('is-cur'), false);
  assert.equal(cell0Ref.classList.contains('is-ok'), true, '切走后应恢复答对态');
  assert.equal(cell1Ref.classList.contains('is-cur'), true);
  assert.equal(cell1Ref.classList.contains('is-bad'), false);

  // 切入后台 / 沉浸 / 收起：应立即清除定时器
  document.hidden = true;
  ctx.syncAbyssSidebarTimer();
  assert.equal(activeIntervals, 0, '页面隐藏时应停止定时器');

  document.hidden = false;
  ctx.syncAbyssSidebarTimer();
  assert.equal(activeIntervals, 1, '恢复可见时应重启定时器');

  bodyCls.add('is-immersive-mode');
  ctx.syncAbyssSidebarTimer();
  assert.equal(activeIntervals, 0, '沉浸模式下应停止定时器');
});

test('3. 全屏答题卡：O(1) 增量计数与打开态翻题原地刷新', () => {
  const sheetSrc = read('src/app/30_20_sheet_drawers_reset.js');
  const navSrc = read('src/app/22_practice_navigation.js');

  assert.match(navSrc, /this\.updateSheetTileInPlace\(this\.currentIndex\)/, 'navigate 打开答题卡时应优先走就地刷新');

  const metaSrc = extractBlock(sheetSrc, '\n  _computeSheetTileMeta(q, idx, answers, favorites, isHeatmap)');
  const updateSrc = extractBlock(sheetSrc, '\n  updateSheetTileInPlace(targetIdx)');
  const renderSrc = extractBlock(sheetSrc, '\n  renderSheetTiles()');

  const questions = Array.from({ length: 8 }, (_, i) => ({ id: 'q' + i, question: '题目' + i, chapterId: 'c1', chapterTitle: '一' }));
  const answers = {};
  const favorites = {};
  const tileEls = new Map();

  const makeTileEl = (idx, className) => ({
    className,
    classList: makeClassList(className.split(/\s+/).filter(Boolean)),
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; }
  });
  // 让 className 赋值同步 classList，模拟真实 DOM
  function wrapTile(idx, cls) {
    const el = makeTileEl(idx, cls);
    let _cls = cls;
    Object.defineProperty(el, 'className', {
      get() { return _cls; },
      set(v) {
        _cls = String(v);
        el.classList = makeClassList(_cls.split(/\s+/).filter(Boolean));
      }
    });
    return el;
  }

  let gridWrites = 0;
  const grid = {
    classList: makeClassList(),
    set innerHTML(html) {
      gridWrites++;
      tileEls.clear();
      const re = /class="([^"]+)" data-idx="(\d+)"/g;
      let m;
      while ((m = re.exec(html))) {
        tileEls.set(Number(m[2]), wrapTile(Number(m[2]), m[1]));
      }
    },
    querySelector(sel) {
      if (sel === '.sheet-tile.current') {
        for (const t of tileEls.values()) if (t.classList.contains('current')) return t;
        return null;
      }
      const m = sel.match(/\.sheet-tile\[data-idx="(\d+)"\]/);
      if (m) return tileEls.get(Number(m[1])) || null;
      return null;
    }
  };

  const dom = {
    sheetTileGrid: grid,
    sheetFullscreenScopeTip: { textContent: '' },
    statsCorrectNum: { textContent: '' },
    statsWrongNum: { textContent: '' },
    statsStarNum: { textContent: '' },
    statsUnansweredNum: { textContent: '' }
  };

  const fakeApp = vm.runInNewContext(`(class {
    ${metaSrc}
    ${updateSrc}
    ${renderSrc}
    escapeHtml(s) { return String(s); }
    getCurrentBankAnswers() { return this._answers; }
    getCurrentBankFavorites() { return this._favorites; }
    getQuestionWrongCount(id) { return this._answers[id] && !this._answers[id].isCorrect ? 1 : 0; }
    syncSheetTileFocus() {}
    syncSheetStatusBar() {}
    _estimateSheetChunkHeight() { return 100; }
  })`, {
    safeStorage: { get: () => null, set() {} },
    document: { getElementById: () => null },
    Boolean, Number, String, Array, Map, Math, Object
  });

  const app = new fakeApp();
  app.dom = dom;
  app.currentList = questions;
  app.currentIndex = 0;
  app.sheetFilter = 'all';
  app.sheetViewMode = 'standard';
  app._answers = answers;
  app._favorites = favorites;

  app.renderSheetTiles();
  assert.equal(gridWrites, 1);

  const readCounts = () => ({
    ok: Number(dom.statsCorrectNum.textContent),
    bad: Number(dom.statsWrongNum.textContent),
    star: Number(dom.statsStarNum.textContent),
    un: Number(dom.statsUnansweredNum.textContent)
  });

  const steps = [
    () => { answers.q0 = { answered: true, isCorrect: true }; app.currentIndex = 0; },
    () => { answers.q1 = { answered: true, isCorrect: false }; app.currentIndex = 1; },
    () => { favorites.q1 = true; app.currentIndex = 1; },
    () => { favorites.q2 = true; app.currentIndex = 2; },
    () => { answers.q1 = { answered: true, isCorrect: true }; app.currentIndex = 1; },
    () => { delete favorites.q1; app.currentIndex = 1; },
    () => { delete answers.q0; app.currentIndex = 0; },
    () => { app.currentIndex = 3; }
  ];

  for (const [si, step] of steps.entries()) {
    step();
    const okInPlace = app.updateSheetTileInPlace(app.currentIndex);
    assert.equal(okInPlace, true, `步骤 ${si} 应命中原地刷新`);
    assert.equal(gridWrites, 1, `步骤 ${si} 不应重建网格`);
    const incCounts = readCounts();
    const savedWrites = gridWrites;
    app.renderSheetTiles();
    assert.deepEqual(incCounts, readCounts(), `步骤 ${si} 增量计数应与全量一致`);
    gridWrites = savedWrites;
  }
});

test('4. Ctrl+K 大题库搜索：3000 题 showingRecent 快路径、笔记命中、筛选与事件委托', () => {
  const cmdkSrc = read('src/ui_refine/30_abyss_cmdk.js');
  const idxSrc = read('src/app/40_search_notes_tts.js');
  assert.match(idxSrc, /\bstem,/, 'getBankSearchIndex 应复用并返回 stem 字段');
  assert.match(cmdkSrc, /listEl\.addEventListener\('click'/, 'ensureAbyssCmdk 应使用事件委托绑定点击');

  const renderSrc = extractBlock(cmdkSrc, 'function renderAbyssCmdk(rawQuery)');
  const total = 3000;
  const questions = Array.from({ length: total }, (_, i) => ({
    id: 'q' + i,
    chapterId: i % 2 === 0 ? 'c1' : 'c2',
    question: `<p>第${i}题 离心泵扬程参数测试</p>`,
    options: [{ text: '选项A' }],
    analysis: ''
  }));
  questions[2500].question = '<p>特种液压系统泄压阀</p>';
  const answers = {
    q10: { answered: true, isCorrect: true },
    q20: { answered: true, isCorrect: false }
  };
  const favorites = { q20: true };
  const notes = { q1500: { text: '独一无二秘籍笔记词' } };

  let wrongCalls = 0;
  let noteCalls = 0;
  const listEl = { innerHTML: '', scrollTop: 0, querySelectorAll: () => [] };
  const summaryEl = { textContent: '' };
  const clearBtn = { hidden: true };
  const searchIndex = questions.map((q, idx) => ({
    q, idx, stem: q.question.replace(/<[^>]+>/g, ''),
    text: q.question.replace(/<[^>]+>/g, '').toLowerCase()
  }));
  const searchIndexMap = new Map(questions.map((q, idx) => [q.id, idx]));

  const app = {
    currentBankId: 'big',
    _searchIndexBankId: 'big',
    _searchIndexMap: searchIndexMap,
    getCurrentBank: () => ({ id: 'big', questions }),
    getCurrentBankAnswers: () => answers,
    getCurrentBankFavorites: () => favorites,
    getBankSearchIndex: () => searchIndex,
    getQuestionWrongCount: (id) => { wrongCalls++; return id === 'q20' ? 2 : 0; },
    getQuestionNote: (id) => { noteCalls++; return notes[id] || null; },
    highlightSnippetText: (s) => s
  };
  const ctx = vm.createContext({
    $: (id) => ({ 'abyss-cmdk-list': listEl, 'abyss-cmdk-summary': summaryEl, 'abyss-cmdk-clear-recent': clearBtn }[id] || null),
    getApp: () => app,
    abyssCmdkFilter: 'all',
    abyssCmdkChapter: 'all',
    abyssCmdkLimit: 40,
    abyssCmdkItems: [],
    abyssCmdkIdx: 0,
    window: { __userStoreBridge: { read: () => ['q20', 'q10'] } },
    localStorage: { getItem: () => '[]', setItem() {} },
    buildCmdkDisplaySnippet: (_q, stem) => stem,
    escHtml: (s) => String(s),
    svgIc: () => '',
    highlightCmdkActive() {},
    closeAbyssHome() {},
    openAbyssHome() {},
    openAbyssStats() {},
    Set, Array, Map, String, Number, Boolean
  });
  vm.runInContext(renderSrc, ctx);

  // showingRecent 快路径：只应处理 2 条最近题，不应扫 3000 次错题/笔记
  ctx.renderAbyssCmdk('');
  assert.equal(wrongCalls, 0);
  assert.equal(noteCalls, 2);
  assert.deepEqual(Array.from(ctx.abyssCmdkItems.slice(0, 2), it => it.questionId), ['q20', 'q10']);

  // 关键词命中题干
  ctx.renderAbyssCmdk('泄压阀');
  assert.equal(ctx.abyssCmdkItems[0].questionId, 'q2500');

  // 纯数字题号直达置顶
  ctx.renderAbyssCmdk('2501');
  assert.equal(ctx.abyssCmdkItems[0].questionId, 'q2500');
  assert.equal(ctx.abyssCmdkItems[0].direct, true);

  // 仅命中笔记
  ctx.renderAbyssCmdk('独一无二秘籍笔记词');
  assert.equal(ctx.abyssCmdkItems[0].questionId, 'q1500');

  // 筛选错题
  ctx.abyssCmdkFilter = 'wrong';
  ctx.renderAbyssCmdk('离心泵');
  assert.equal(ctx.abyssCmdkItems.length, 1);
  assert.equal(ctx.abyssCmdkItems[0].questionId, 'q20');

  // 筛选章节 + 收藏
  ctx.abyssCmdkFilter = 'favorite';
  ctx.abyssCmdkChapter = 'c1';
  ctx.renderAbyssCmdk('离心泵');
  assert.equal(ctx.abyssCmdkItems.length, 1);
  assert.equal(ctx.abyssCmdkItems[0].questionId, 'q20');
});

test('5. 动效层节流：Aurora / Liquid Glass / MicroMotion 使用 rAF 合并与 Rect 缓存', () => {
  const auroraSrc = read('src/ui_refine/44_abyss_aurora_gl.js');
  const lgSrc = read('src/ui_refine/45_liquid_glass_engine.js');
  const mmSrc = read('src/ui_refine/46_micro_motion_craft.js');

  assert.match(auroraSrc, /var AURORA_FINE_MQ =/, 'Aurora 应缓存 matchMedia 查询');
  assert.match(auroraSrc, /s\.ptrRaf = requestAnimationFrame\(flushAuroraPointer\)/, 'Aurora pointermove 应使用 rAF 节流');
  assert.match(auroraSrc, /if \(s\.ptrRaf\) cancelAnimationFrame\(s\.ptrRaf\)/, 'stopAurora 应取消挂起 ptrRaf');
  assert.match(auroraSrc, /s\.rect \|\| \(s\.rect = s\.cv\.getBoundingClientRect\(\)\)/, 'EmptyWave 应缓存 canvas rect');

  assert.match(lgSrc, /function scheduleLiquidTravelPillSync\(\)/, 'Liquid Glass 应提供 rAF 合并调度');
  assert.match(mmSrc, /var mmSegResizeRaf = 0;/, 'MicroMotion ResizeObserver 应使用 rAF 合并');
});

test('6. 预览实测缺陷修复：错题计数读取、侧栏高亮、Header ResizeObserver rAF、晚间日间极光亮度', () => {
  const mmSrc = read('src/ui_refine/46_micro_motion_craft.js');
  const sidebarCss = read('src/ui_refine_style/140_lobby_sidebar_cmdk_drawers.css');
  const bootSrc = read('src/ui_refine/50_settings_and_boot.js');
  const auroraSrc = read('src/ui_refine/44_abyss_aurora_gl.js');

  // 6a. readCurrentWrongCount 准确读取有效错题数
  const fnSrc = extractBlock(mmSrc, 'function readCurrentWrongCount(app)');
  const readWrong = vm.runInNewContext(`(${fnSrc})`, { Object, Array, Number });
  assert.equal(readWrong({
    getCurrentBank: () => ({ id: 'b1', questions: [{}] }),
    getCurrentBankWrongCounts: () => ({ q1: 2, q2: 0, q3: 1 })
  }), 2, '应仅统计大于 0 的错题键');
  assert.equal(readWrong({
    getCurrentBank: () => ({ id: 'b1', questions: [{}] }),
    wrongCountsMap: { b1: { q1: 0, q2: 0 } }
  }), 0, '全部清零后应返回 0');

  // 6b. 侧栏答题卡状态高亮
  assert.match(sidebarCss, /#abyss-desk-sidebar \.abyss-sb-cell\.is-cur,\s*#abyss-desk-sidebar \.abyss-sb-cell\.is-current\s*\{[\s\S]*?background:\s*var\(--primary\)/);
  assert.match(sidebarCss, /#abyss-desk-sidebar \.abyss-sb-cell\.is-ok\s*\{/);
  assert.match(sidebarCss, /#abyss-desk-sidebar \.abyss-sb-cell\.is-bad\s*\{/);

  // 6c. Header ResizeObserver 经 rAF 调度
  assert.match(bootSrc, /headerResizeRaf = requestAnimationFrame\(/);

  // 6d. 晚间日间极光底色亮度足够支撑深墨文字
  const stopsSrc = auroraSrc.slice(auroraSrc.indexOf('var AURORA_STOPS ='), auroraSrc.indexOf('var abyssAurora ='));
  const sampleSrc = extractBlock(auroraSrc, 'function sampleAuroraPalette(hour)');
  const updateSrc = extractBlock(auroraSrc, 'function updateAuroraPalette(s)');
  const vars = {};
  const FakeDate = class extends Date { getHours() { return 23; } getMinutes() { return 15; } };
  const ctx = vm.createContext({
    Date: FakeDate,
    Math,
    document: { body: { dataset: { theme: 'light' } } },
    window: { matchMedia: () => ({ matches: false }) },
    abyssTimeGreeting: () => '夜深了',
    loadAbyssProfile: () => ({ nickname: '航行者' })
  });
  vm.runInContext(`${stopsSrc}\n${sampleSrc}\n${updateSrc}`, ctx);
  ctx.updateAuroraPalette({
    lux: null,
    view: {
      style: { setProperty: (k, v) => { vars[k] = v; } },
      querySelector: () => null
    }
  });
  for (const key of ['--aurora-c1', '--aurora-c2', '--aurora-c3']) {
    const m = String(vars[key]).match(/rgb\((\d+),(\d+),(\d+)\)/);
    assert.ok(m, `应设置 ${key}`);
    const avg = (Number(m[1]) + Number(m[2]) + Number(m[3])) / 3;
    assert.ok(avg >= 200, `${key} 日间晚间均值亮度应 >= 200，实际 ${avg}`);
  }
});
