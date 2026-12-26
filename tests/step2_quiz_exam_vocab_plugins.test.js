// tests/step2_quiz_exam_vocab_plugins.test.js
// Step 2 核心刷题、全真模考、生词本与增强插件（17 项 P1 + 11 项 P2）专项自动化回归测试
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { TextEncoder, TextDecoder } = require('util');

const ROOT = path.resolve(__dirname, '..');

function createDomSandbox(options = {}) {
  const domMap = new Map();
  const winCaptureListeners = new Map();
  const winBubbleListeners = new Map();
  const lsData = Object.assign({}, options.initialLs || {});
  let quotaExceeded = Boolean(options.quotaExceeded);

  function matchesSimpleSelector(el, sel) {
    if (!el || !sel) return false;
    sel = sel.trim();
    if (sel.includes(',')) {
      return sel.split(',').some(part => matchesSimpleSelector(el, part.trim()));
    }
    if (sel.startsWith('#')) {
      return el.id === sel.slice(1);
    }
    // 支持 .cls1.cls2 或 .cls[data-key="A"] 或 .cls .sub
    if (sel.includes(' ')) {
      const parts = sel.split(/\s+/).filter(Boolean);
      const last = parts[parts.length - 1];
      if (!matchesSimpleSelector(el, last)) return false;
      let p = el.parentElement;
      for (let i = parts.length - 2; i >= 0; i--) {
        while (p && !matchesSimpleSelector(p, parts[i])) p = p.parentElement;
        if (!p) return false;
        p = p.parentElement;
      }
      return true;
    }
    const attrMatch = sel.match(/\[data-([a-z0-9-]+)=["']([^"']*)["']\]/i);
    if (attrMatch) {
      const dk = attrMatch[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (String(el.dataset[dk] || '') !== attrMatch[2]) return false;
      sel = sel.replace(attrMatch[0], '');
    }
    if (sel.startsWith('.')) {
      const classes = sel.slice(1).split('.').filter(Boolean);
      return classes.every(c => el.classList && el.classList.contains(c));
    }
    if (sel && el.tagName && el.tagName.toLowerCase() === sel.toLowerCase()) return true;
    return false;
  }

  function makeEl(id = '', tag = 'DIV') {
    const el = {
      id,
      tagName: String(tag).toUpperCase(),
      dataset: {},
      style: {
        setProperty() {},
        display: (id === 'shell-empty-state' || id === 'onboarding-screen' || id === 'text-select-trans-card') ? 'none' : '',
        width: '',
        height: ''
      },
      _classes: new Set(),
      className: '',
      classList: {
        add(...a) { a.forEach(c => { if (c) el._classes.add(c); }); el.className = [...el._classes].join(' '); },
        remove(...a) { a.forEach(c => el._classes.delete(c)); el.className = [...el._classes].join(' '); },
        toggle(c, f) {
          const on = f !== undefined ? !!f : !el._classes.has(c);
          if (on) el._classes.add(c); else el._classes.delete(c);
          el.className = [...el._classes].join(' ');
          return on;
        },
        contains(c) { return el._classes.has(c); }
      },
      _attrs: {},
      _listeners: {},
      addEventListener(ev, fn) { (el._listeners[ev] = el._listeners[ev] || []).push(fn); },
      removeEventListener(ev, fn) {
        if (!el._listeners[ev]) return;
        el._listeners[ev] = el._listeners[ev].filter(f => f !== fn);
      },
      click() {
        const evt = { target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} };
        (el._listeners.click || []).forEach(fn => fn(evt));
      },
      dispatch(ev, extra = {}) {
        const evt = Object.assign({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} }, extra);
        (el._listeners[ev] || []).forEach(fn => fn(evt));
      },
      setAttribute(k, v) {
        el._attrs[k] = String(v);
        if (k.startsWith('data-')) {
          const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          el.dataset[dk] = String(v);
        }
        if (k === 'id') el.id = String(v);
        if (k === 'class') {
          el._classes = new Set(String(v).split(/\s+/).filter(Boolean));
          el.className = [...el._classes].join(' ');
        }
      },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(el._attrs, k) ? el._attrs[k] : null; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(el._attrs, k); },
      removeAttribute(k) { delete el._attrs[k]; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; },
      getContext() {
        return {
          setTransform() {}, clearRect() {}, scale() {}, save() {}, restore() {},
          beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, stroke() {}, arc() {}, fill() {},
          createLinearGradient() { return { addColorStop() {} }; },
          measureText(t) { return { width: String(t || '').length * 14 }; },
          fillText() {}, fillRect() {}, roundRect() {}, closePath() {}
        };
      },
      children: [],
      get childNodes() { return el.children; },
      get firstElementChild() { return el.children[0] || null; },
      get firstChild() { return el.children[0] || null; },
      get nextSibling() {
        if (!el.parentElement) return null;
        const idx = el.parentElement.children.indexOf(el);
        return idx >= 0 ? (el.parentElement.children[idx + 1] || null) : null;
      },
      get parentNode() { return el.parentElement; },
      clientWidth: 400,
      clientHeight: 400,
      offsetWidth: 400,
      parentElement: null,
      appendChild(c) {
        if (!c) return c;
        if (c._fragChildren) {
          c._fragChildren.slice().forEach(x => el.appendChild(x));
          return c;
        }
        c.parentElement = el;
        el.children.push(c);
        return c;
      },
      insertBefore(c, ref) {
        if (!c) return c;
        c.parentElement = el;
        const idx = ref ? el.children.indexOf(ref) : -1;
        if (idx >= 0) el.children.splice(idx, 0, c);
        else el.children.push(c);
        return c;
      },
      insertAdjacentHTML(_pos, html) { el._adjacentHtml = (el._adjacentHtml || '') + String(html || ''); },
      remove() {
        if (el.parentElement) {
          el.parentElement.children = el.parentElement.children.filter(x => x !== el);
          el.parentElement = null;
        }
      },
      removeChild(c) {
        el.children = el.children.filter(x => x !== c);
        if (c) c.parentElement = null;
      },
      scrollIntoView() {},
      scrollTo() {},
      focus() {},
      blur() {},
      cloneNode() {
        const c = makeEl('', el.tagName);
        c._innerHTML = el._innerHTML;
        c.textContent = el.textContent;
        c.children = el.children.map(ch => ch.cloneNode(true));
        return c;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const res = [];
        const walk = (node) => {
          (node.children || []).forEach(ch => {
            if (matchesSimpleSelector(ch, sel)) res.push(ch);
            walk(ch);
          });
        };
        walk(el);
        return res;
      },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (matchesSimpleSelector(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      _innerHTML: '',
      get innerHTML() { return el._innerHTML; },
      set innerHTML(v) {
        el._innerHTML = String(v == null ? '' : v);
        el.children = [];
        // 轻量解析常见嵌套子节点以支撑选项/题干空位/词汇自测DOM测试
        if (el._innerHTML.includes('option-key')) {
          const matches = el._innerHTML.matchAll(/class="option-key"[^>]*>([^<]*)</g);
          for (const m of matches) {
            const kEl = makeEl('', 'DIV');
            kEl.classList.add('option-key');
            kEl.textContent = m[1];
            el.appendChild(kEl);
          }
        }
        if (el._innerHTML.includes('cloze-blank')) {
          const matches = el._innerHTML.matchAll(/<span class="cloze-blank">([^<]*)<\/span>/g);
          for (const m of matches) {
            const bEl = makeEl('', 'SPAN');
            bEl.classList.add('cloze-blank');
            bEl.textContent = m[1];
            el.appendChild(bEl);
          }
        }
        if (el._innerHTML.includes('option-text')) {
          const m = el._innerHTML.match(/<div class="option-text">([\s\S]*?)<\/div>/);
          if (m) {
            const tEl = makeEl('', 'DIV');
            tEl.classList.add('option-text');
            tEl.textContent = m[1].replace(/<[^>]+>/g, '').trim();
            el.appendChild(tEl);
          }
        }
      },
      get innerText() { return el.textContent || el._innerHTML.replace(/<[^>]+>/g, ''); },
      set innerText(v) { el.textContent = String(v || ''); },
      textContent: '',
      value: ''
    };
    if (id) domMap.set(id, el);
    return el;
  }

  const getEl = (id) => {
    if (!domMap.has(id)) makeEl(id);
    return domMap.get(id);
  };

  // 预建键盘指南、空库页、引导页等关键节点，支持 document.querySelector 查询
  const bodyEl = makeEl('body', 'BODY');
  const rootIds = [
    'keyboard-help-btn', 'keyboard-modal', 'keyboard-modal-close',
    'shell-empty-state', 'onboarding-screen', 'vocab-tag-dialog',
    'text-select-trans-card', 'options-list', 'question-title',
    'question-ink-btn', 'ink-canvas', 'ink-toolbar', 'card-main-col',
    'mistake-cause-bar', 'wrong-filter-bar', 'wrong-cause-filter-bar',
    'wrong-count-pills', 'vocab-test-box', 'vocab-modal-overlay',
    'confirm-modal', 'confirm-btn-ok', 'confirm-btn-cancel', 'analysis-content'
  ];
  rootIds.forEach(id => bodyEl.appendChild(getEl(id)));

  const localStorageMock = {
    get length() { return Object.keys(lsData).length; },
    key(i) { return Object.keys(lsData)[i] ?? null; },
    getItem(k) { return Object.prototype.hasOwnProperty.call(lsData, k) ? lsData[k] : null; },
    setItem(k, v) {
      if (quotaExceeded) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      lsData[k] = String(v);
    },
    removeItem(k) { delete lsData[k]; },
    _raw: lsData,
    _setQuotaExceeded(v) { quotaExceeded = Boolean(v); }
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
    AbortController,
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    MutationObserver: class FakeMO {
      constructor(cb) {
        this.cb = cb;
        ctx.__moCallbacks.push(cb);
      }
      observe() {}
      disconnect() {}
    },
    __moCallbacks: [],
    localStorage: localStorageMock,
    navigator: { userAgent: 'node-test' },
    location: { search: '', hash: '', href: 'https://app.quizshell.local/index.html' },
    requestAnimationFrame: (fn) => fn(),
    matchMedia: () => ({ matches: false }),
    fetch: options.fetch || (async () => ({ ok: true, status: 200, text: async () => '{}' })),
    document: {
      readyState: 'complete',
      activeElement: null,
      title: '尘的题库',
      head: makeEl('head', 'HEAD'),
      documentElement: makeEl('html', 'HTML'),
      body: bodyEl,
      scrollingElement: makeEl('html', 'HTML'),
      getElementById: getEl,
      querySelector: (sel) => {
        if (sel.startsWith('#') && !sel.includes(' ')) return getEl(sel.slice(1));
        return bodyEl.querySelector(sel);
      },
      querySelectorAll: (sel) => bodyEl.querySelectorAll(sel),
      addEventListener() {},
      removeEventListener() {},
      createElement: (tag) => makeEl('', tag),
      createDocumentFragment: () => ({ _fragChildren: [], appendChild(c) { this._fragChildren.push(c); } })
    },
    getEl,
    makeEl,
    __lsMock: localStorageMock,
    __spokenWords: []
  };

  ctx.window = ctx;
  ctx.window.addEventListener = (ev, fn, useCapture = false) => {
    const map = useCapture ? winCaptureListeners : winBubbleListeners;
    if (!map.has(ev)) map.set(ev, []);
    map.get(ev).push(fn);
  };
  ctx.window.removeEventListener = (ev, fn, useCapture = false) => {
    const map = useCapture ? winCaptureListeners : winBubbleListeners;
    if (!map.has(ev)) return;
    map.set(ev, map.get(ev).filter(f => f !== fn));
  };
  ctx.window.dispatchEvent = (ev) => {
    let stoppedImmediate = false;
    const event = Object.assign({
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      stopImmediatePropagation() { stoppedImmediate = true; },
      target: bodyEl
    }, ev || {});
    const runList = (list) => {
      for (const fn of list) {
        if (stoppedImmediate) break;
        fn(event);
      }
    };
    runList(winCaptureListeners.get(event.type) || []);
    if (!stoppedImmediate) {
      runList(winBubbleListeners.get(event.type) || []);
    }
    return event;
  };
  ctx.window.scrollTo = () => {};
  ctx.window.scrollBy = () => {};
  ctx.window.getSelection = () => ({ isCollapsed: true, toString: () => '', removeAllRanges() {} });
  ctx.QUESTION_BANKS = options.banks || [];
  vm.createContext(ctx);
  return ctx;
}

function loadScripts(ctx, files) {
  for (const rel of files) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    vm.runInContext(code, ctx, { filename: rel });
    if (rel === 'app.js' && !ctx.app && typeof ctx.bootQuizApp === 'function') {
      ctx.bootQuizApp();
    }
  }
}

function makeTestBanks() {
  return [
    {
      id: 'bank_main',
      name: '主推进动力装置',
      shortName: '主推进',
      isEnglish: true,
      chapters: [
        { id: 'ch1', title: '第一章', sections: [{ id: 'sec_shared', title: '第一节(A)', questionCount: 1 }] },
        { id: 'ch2', title: '第二章', sections: [{ id: 'sec_shared', title: '第一节(B)', questionCount: 1 }] }
      ],
      questions: [
        {
          id: 'q1',
          type: 'single',
          chapterId: 'ch1',
          sectionId: 'sec_shared',
          question: '四冲程柴油机进气阀何时开启？',
          options: [
            { key: 'A', text: '上止点前' },
            { key: 'B', text: '下止点后' }
          ],
          answer: 'A',
          analysis: '进气阀在上止点前开启。'
        },
        {
          id: 'q2',
          type: 'single',
          chapterId: 'ch2',
          sectionId: 'sec_shared',
          question: '四冲程柴油机排气阀何时开启？',
          options: [
            { key: 'A', text: '上止点前' },
            { key: 'B', text: '下止点前' }
          ],
          answer: 'B',
          analysis: '排气阀在下止点前开启。'
        },
        {
          id: 'q3',
          type: 'multiple',
          chapterId: 'ch2',
          sectionId: null,
          question: '曲轴箱的组成包括 ____ 和 ____ 。',
          options: [
            { key: 'A', text: '机架' },
            { key: 'B', text: '错误项' },
            { key: 'C', text: '机座' }
          ],
          answer: 'AC',
          analysis: '包括机架与机座。'
        },
        {
          id: 'q4',
          chapterId: 'ch2',
          sectionId: null,
          question: '缺省type的多选测试（1/2）',
          options: [
            { key: 'A', text: '选项一' },
            { key: 'B', text: '选项二' },
            { key: 'C', text: '选项三' },
            { key: 'D', text: '选项四' },
            { key: 'F', text: '选项五' }
          ],
          answer: 'A,F',
          analysis: '选 A 和 F。'
        },
        {
          id: 'q5',
          type: 'judge',
          chapterId: 'ch2',
          sectionId: null,
          question: 'Is this statement true?',
          options: [
            { key: 'A', text: '正确' },
            { key: 'B', text: '错误' }
          ],
          answer: 'False',
          analysis: '判断为假。'
        },
        {
          id: 'q6',
          type: 'blank',
          chapterId: 'ch2',
          sectionId: null,
          question: '热效率公式为 {{b0}}',
          blanks: ['指示功 / 燃油热量'],
          answer: '指示功 / 燃油热量',
          analysis: '基础热力学定义。'
        }
      ]
    },
    {
      id: 'bank_aux',
      name: '船舶辅机',
      shortName: '辅机',
      isEnglish: true,
      chapters: [{ id: 'ch_aux', title: '泵类', sections: [] }],
      questions: [
        {
          id: 'a1',
          type: 'single',
          chapterId: 'ch_aux',
          question: '440V 岸电箱相序检查？',
          options: [{ key: 'A', text: '相序表' }, { key: 'B', text: '兆欧表' }],
          answer: 'A',
          analysis: '使用相序表。'
        }
      ]
    }
  ];
}

test('Step 2 全量 P1 与 P2 回归测试', async (t) => {
  await t.test('1. 重置与错题统计同步、隐形考官漏清、跨章同 sectionId 不串题', async () => {
    const ctx = createDomSandbox({ banks: makeTestBanks() });
    loadScripts(ctx, ['fsrs_engine.js', 'app.js']);
    const app = ctx.app;
    assert.ok(app, 'QuizApp 应成功实例化');

    // P2-6: 切到 ch2 + sec_shared，不应混入 ch1 的 q1
    app.currentChapterId = 'ch2';
    app.currentSectionId = 'sec_shared';
    app.applyScopeAndRender();
    assert.strictEqual(app.currentList.map(q => q.id).join(','), 'q2', '联合校验 chapterId 与 sectionId 不应跨章串题');

    // 切回全库，造错题与病因、FSRS
    app.currentChapterId = 'all';
    app.currentSectionId = null;
    app.applyScopeAndRender();
    app.handleOptionClick('B'); // q1 错
    app.setQuestionCause('q1', 'concept');
    assert.strictEqual(app.getQuestionWrongCount('q1'), 1);
    assert.strictEqual(app.getQuestionCause('q1'), 'concept');

    // 触发 P1-1: clearQuestionWrongRecord 同步清理 wrongCountsMap 与 userCausesMap
    app.clearQuestionWrongRecord('q1');
    assert.strictEqual(app.getQuestionWrongCount('q1'), 0);
    assert.strictEqual(app.getQuestionCause('q1'), null);

    // 重新制造错题、病因，验证 resetCurrentScope 同步清理
    app.handleOptionClick('B'); // q1 错
    app.setQuestionCause('q1', 'careless');
    app.createRecovery=async()=>({key:'synthetic'});
    app.resetCurrentScope();
    ctx.getEl('confirm-btn-ok').click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.strictEqual(app.getQuestionWrongCount('q1'), 0, 'resetCurrentScope 必须清零 wrongCountsMap');
    assert.strictEqual(app.getQuestionCause('q1'), null, 'resetCurrentScope 必须清零 userCausesMap');
    app.setFilter('wrong');
    assert.strictEqual(app.currentList.length, 0, '清空后错题本应为空');

    // 再次造错，验证 resetCurrentBank 清理
    app.setFilter('all');
    app.handleOptionClick('B');
    app.setQuestionCause('q1', 'unmemorized');
    app.resetCurrentBank();
    ctx.getEl('confirm-btn-ok').click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.strictEqual(app.getQuestionWrongCount('q1'), 0, 'resetCurrentBank 必须清零 wrongCountsMap');
    assert.strictEqual(app.getQuestionCause('q1'), null, 'resetCurrentBank 必须清零 userCausesMap');

    // P1-3: 错题本二级筛选切库重置，以及再答错后计数实时刷新
    app.setFilter('wrong');
    app.causeFilterMode = 'concept';
    app.wrongCountFilter = '2';
    app.setFilter('all');
    assert.strictEqual(app.causeFilterMode, 'all', 'setFilter 切换模式时应重置 causeFilterMode');
    assert.strictEqual(app.wrongCountFilter, 'all', 'setFilter 切换模式时应重置 wrongCountFilter');

    // P1-2: 隐形考官 _viewingStealthQuestion 在各路径全清
    const stealthQ = app.banks[0].questions[0];
    app._viewingStealthQuestion = stealthQ;
    app.jumpToQuestionById('q2');
    assert.strictEqual(app._viewingStealthQuestion, null, 'jumpToQuestionById 后必须清空 _viewingStealthQuestion');

    app._viewingStealthQuestion = stealthQ;
    app.clearCurrentWrongQuestion();
    ctx.getEl('confirm-btn-ok').click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.strictEqual(app._viewingStealthQuestion, null, 'clearCurrentWrongQuestion 后必须清空 _viewingStealthQuestion');

    app._viewingStealthQuestion = stealthQ;
    app.currentChapterId = 'ch2';
    app.currentSectionId = 'sec_shared';
    app.handleBackAction(); // 小节退大章
    assert.strictEqual(app._viewingStealthQuestion, null, '小节退大章后必须清空 _viewingStealthQuestion');

    app._viewingStealthQuestion = stealthQ;
    app.resetAllBanks();
    ctx.getEl('confirm-btn-ok').click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.strictEqual(app._viewingStealthQuestion, null, 'resetAllBanks 后必须清空 _viewingStealthQuestion');
  });

  await t.test('2. 快捷键穿透、Enter/E/F、#keyboard-help-btn 与删空题库', () => {
    const ctx = createDomSandbox({ banks: makeTestBanks() });
    loadScripts(ctx, ['fsrs_engine.js', 'app.js', 'ui_refine.js']);
    const app = ctx.app;

    // P1-5: 键盘快捷键弹窗开关绑定
    const kbModal = ctx.getEl('keyboard-modal');
    assert.strictEqual(kbModal.classList.contains('open'), false);
    ctx.getEl('keyboard-help-btn').click();
    assert.strictEqual(kbModal.classList.contains('open'), true, '点击 #keyboard-help-btn 应打开 #keyboard-modal');
    ctx.getEl('keyboard-modal-close').click();
    assert.strictEqual(kbModal.classList.contains('open'), false, '点击 #keyboard-modal-close 应关闭 #keyboard-modal');

    // P1-6: 新手引导页显示时拦截快捷键 A 与 m
    const onboard = ctx.getEl('onboarding-screen');
    onboard.classList.add('onboarding-visible');
    ctx.window.dispatchEvent({ type: 'keydown', key: 'a', code: 'KeyA' });
    assert.strictEqual(Boolean(app.getCurrentBankAnswers().q1), false, '新手引导可见时按键 A 不应触发答题');
    onboard.classList.remove('onboarding-visible');

    // P1-4: 隐藏记录模式下勾选多选题后按 Enter 成功提交
    app.jumpToQuestionById('q3');
    app.handleOptionClick('A');
    app.handleOptionClick('C');
    app.submitMultipleChoice();
    assert.strictEqual(app.getCurrentBankAnswers().q3.isCorrect, true);
    app.toggleHideRecords();
    assert.strictEqual(app.hideRecordsMode, true);
    app.handleOptionClick('A');
    ctx.window.dispatchEvent({ type: 'keydown', key: 'Enter', code: 'Enter' });
    assert.strictEqual(app.getCurrentBankAnswers().q3.isCorrect, false, '隐藏记录模式下按 Enter 应成功提交当前勾选的多选题');
    app.toggleHideRecords();

    // P1-4 & P1-17: 5选项乱序题 (q4 含 A/B/C/D/F，重排展示为 A..E) 按 E 未锁定作答、已锁定折叠解析、按 F 收藏
    app.optionShuffle = true;
    app.jumpToQuestionById('q4');
    const view4 = app.getQuestionDisplayView(app.getCurrentQuestion());
    assert.ok(view4.displayToOrig.E, '5选项乱序重排后应存在展示键 E');
    // 确认未锁定态按 E 走作答而不是折叠解析
    let collapsed = app._analysisCollapsed;
    ctx.window.dispatchEvent({ type: 'keydown', key: 'e', code: 'KeyE' });
    assert.ok(app.multiTempSelection.length === 1, '未锁定5选项题按 E 应选第5项');
    assert.strictEqual(app._analysisCollapsed, collapsed);
    // 手动设为已作答锁定态后，按 E 应放行折叠解析、按 F 应放行收藏
    app.multiTempSelection = ['A', 'F'];
    app.submitMultipleChoice();
    const beforeCollapse = app._analysisCollapsed;
    ctx.window.dispatchEvent({ type: 'keydown', key: 'e', code: 'KeyE' });
    assert.strictEqual(app._analysisCollapsed, !beforeCollapse, '已锁定5选项题按 E 应放行切换解析折叠');
    ctx.window.dispatchEvent({ type: 'keydown', key: 'f', code: 'KeyF' });
    assert.strictEqual(app.getCurrentBankFavorites().q4, true, '已锁定题按 F 应放行收藏');

    // P1-6: 删除最后一个题库后清空 currentList，且空库页按键不写 quiz_answers_v2_null
    app.banks.length = 0;
    app.currentBankId = null;
    app.applyScopeAndRender();
    assert.strictEqual(app.currentList.length, 0, '空库分支必须清空 currentList');
    ctx.getEl('shell-empty-state').style.display = 'flex';
    ctx.window.dispatchEvent({ type: 'keydown', key: 'a', code: 'KeyA' });
    assert.strictEqual(ctx.localStorage.getItem('quiz_answers_v2_null'), null, '空库页按键不得写入 quiz_answers_v2_null');
  });

  await t.test('3. 搜题高亮实体安全、孪生对偶词对称、语速缩放看门狗与悬浮汉译返回键', () => {
    const ctx = createDomSandbox({ banks: makeTestBanks() });
    loadScripts(ctx, ['app.js']);
    const app = ctx.app;

    // P1-7: highlightSnippetText 防破坏 HTML 实体
    const out = app.highlightSnippetText("A < B & 'C' LT amp 39", ['lt', 'amp', '39']);
    assert.ok(!out.includes('&<mark>'), '绝不能破坏 &lt;/&amp;/&#39; 实体: ' + out);
    assert.ok(out.includes('<mark>LT</mark>') && out.includes('<mark>amp</mark>') && out.includes('<mark>39</mark>'), '目标关键词必须正确高亮');

    // 长文本后段命中时居中窗口截取并高亮关键词
    const longText = '前'.repeat(150) + '涡轮增压器' + '后'.repeat(60);
    const longOut = app.highlightSnippetText(longText, ['涡轮增压器']);
    assert.ok(longOut.startsWith('…'), '后段命中应添加前置省略号: ' + longOut.slice(0, 20));
    assert.ok(longOut.includes('<mark>涡轮增压器</mark>'), '长文本后段命中关键词必须可见且高亮');

    // P2-2: diffStemTexts 双向对称赋值
    const d1 = app.diffStemTexts('四冲程进气阀定时提前', '四冲程排气阀定时提前');
    assert.ok(d1.stem1.includes('<mark class="twin-diff red">进气</mark>'));
    assert.ok(d1.stem2.includes('<mark class="twin-diff blue">排气</mark>'));
    const d2 = app.diffStemTexts('四冲程排气阀定时提前', '四冲程进气阀定时提前');
    assert.ok(d2.stem1.includes('<mark class="twin-diff red">排气</mark>'), '反向顺序 stem1 应高亮排气');
    assert.ok(d2.stem2.includes('<mark class="twin-diff blue">进气</mark>'), '反向顺序 stem2 应高亮进气');

    // P2-1: 跨科搜索模式下纯数字不截断进题号跳转
    let searchCalled = false;
    ctx.ShellSearchIndex = {
      search: async (opts) => {
        searchCalled = true;
        assert.strictEqual(opts.query, '440');
        assert.strictEqual(opts.scope, 'all');
        return [];
      }
    };
    app.sheetSearchScope = 'all';
    app.sheetSearchQuery = '440';
    app.renderSheetSearch();
    assert.strictEqual(searchCalled, true, '跨科搜索模式输入纯数字应走跨科搜索而非直接截断');

    // P2-8: markSpeaking 按语速缩放看门狗超时（真实捕获 setTimeout 传入时长）
    const capturedDelays = [];
    const origSetTimeout = ctx.setTimeout;
    ctx.setTimeout = (fn, ms) => {
      capturedDelays.push(Number(ms));
      return origSetTimeout(() => {}, 100000);
    };
    try {
      app.speechRate = 1.0;
      app.markSpeaking('test sentence for tts speed scaling', 'stem', 'web', ++app.speechToken);
      assert.ok(app.speechSafetyTimer);
      clearTimeout(app.speechSafetyTimer);

      app.speechRate = 0.5;
      app.markSpeaking('test sentence for tts speed scaling', 'stem', 'web', ++app.speechToken);
      assert.ok(app.speechSafetyTimer);
      clearTimeout(app.speechSafetyTimer);
    } finally {
      ctx.setTimeout = origSetTimeout;
    }
    assert.strictEqual(capturedDelays.length, 2, '应真实捕获 1.0x 与 0.5x 两次看门狗定时时长');
    assert.ok(capturedDelays[1] > capturedDelays[0], `0.5x 慢速真实看门狗(${capturedDelays[1]}ms) 必须大于 1.0x(${capturedDelays[0]}ms)`);

    // P2-3: 返回键优先收起可见的划词汉译卡
    const transCard = ctx.getEl('text-select-trans-card');
    transCard.style.display = 'block';
    assert.strictEqual(app.handleBackAction(), true);
    assert.strictEqual(transCard.style.display, 'none', 'handleBackAction 应先收起可见的划词汉译卡');
  });

  await t.test('4. 备份融合病因、LAN/云同步健壮性、存储配额阻断与模考 5 项联调', async () => {
    const fetchMock = async () => ({
      ok: true,
      status: 200,
      text: async () => '<html><body>502 Bad Gateway</body></html>'
    });
    const ctx = createDomSandbox({ banks: makeTestBanks(), fetch: fetchMock });
    loadScripts(ctx, ['fsrs_engine.js', 'app.js']);
    const app = ctx.app;

    // P1-9: 备份智能融合 Step 4 正确比较本地旧 updatedAt 与远端 updatedAt
    app.userAnswersMap.bank_main = {
      q1: { selected: 'B', answered: true, isCorrect: false, wrongCount: 1, updatedAt: 1000, confidence: 'fuzzy', confidenceTime: 1000 }
    };
    app.userCausesMap.bank_main = { q1: 'concept' };
    const payload = {
      banks: {
        bank_main: {
          name: '主推进动力装置',
          answers: {
            q1: { selected: 'B', answered: true, isCorrect: false, wrongCount: 1, updatedAt: 2000 }
          },
          wrongCauses: { q1: 'careless' },
          examHistory: [{ t: 'bad_ts', score: 85, total: 100 }]
        }
      },
      vocabByBank: { old_id: [{ word: 'camshaft', meaning: '凸轮轴' }] }
    };
    const res = app.applyBackupPayload(payload, { mode: 'merge' });
    assert.strictEqual(app.userCausesMap.bank_main.q1, 'careless', '远端较新病因 careless 必须成功覆盖本地旧病因');
    assert.strictEqual(res.storageFailed, false);

    // P1-11: applyBackupBankRemap 非数组 vocabByBank 不抛错
    const remapPayload = {
      banks: { legacy_1: { name: '主推进动力装置', answers: {} } },
      vocabByBank: { legacy_1: [{ word: 'piston', meaning: '活塞' }], bank_main: { corrupted: true } }
    };
    assert.doesNotThrow(() => {
      app.applyBackupBankRemap(remapPayload, { legacy_1: 'bank_main' });
    }, 'vocabByBank 损坏为非数组时 remap 不应抛 TypeError');
    assert.ok(Array.isArray(remapPayload.vocabByBank.bank_main));

    // P1-11: 存储配额异常时阻断关闭导入弹窗
    ctx.__lsMock._setQuotaExceeded(true);
    app.dom.backupImportModal.classList.add('open');
    const failRes = app.applyBackupPayload(payload, { mode: 'merge' });
    assert.strictEqual(failRes.storageFailed, true, '存储空间不足时必须标记 storageFailed');
    assert.strictEqual(app.dom.backupImportModal.classList.contains('open'), true, '写盘失败时不得关闭导入弹窗');
    ctx.__lsMock._setQuotaExceeded(false);
    app.dom.backupImportModal.classList.remove('open');

    // P1-10: startLanSyncHost 在 await 期间调用 stopLanSyncHost 后不建立定时器
    let resolveLanStart;
    ctx.__SecurityEngine = {
      lanSyncStart: () => new Promise(r => { resolveLanStart = r; }),
      lanSyncStop: () => {},
      lanSyncPoll: () => ''
    };
    const hostPromise = app.startLanSyncHost();
    app.stopLanSyncHost(false);
    resolveLanStart({ ok: true, pin: '1234', ip: '127.0.0.1', port: 9999 });
    await hostPromise;
    assert.strictEqual(app._lanSyncPollTimer || null, null, '关闭局域网弹窗后不得延迟创建轮询定时器');

    // P1-10: cloudSyncFetch 遇 HTTP 200 非 JSON 网页抛错而不降级为 {}
    await assert.rejects(
      () => app.cloudSyncFetch('https://example.com/api/sync/pull', {}, {}),
      /非 JSON 响应/,
      'HTTP 200 返回 HTML 网页时必须抛错阻断'
    );

    // P1-12: 模考 5 项联调（自动交卷关确认框 + 时钟回拨钳制 + 成绩单翻页保护 + False 不标绿 + 错题保留置信度）
    app.userAnswersMap.bank_main.q5 = {
      selected: 'A', answered: true, isCorrect: true, confidence: 'mastered', confidenceTime: 5555
    };
    app.examConfig = { scope: 'bank', count: 'all', durationMin: 30 };
    app.startExam();
    assert.ok(app.examSession && app.examSession.view === 'running');
    // 模拟时钟回拨：startStamp 在未来 500 秒，真实触发 startExamTimer 定时器回调
    let capturedExamTick = null;
    const origSetInterval = ctx.setInterval;
    ctx.setInterval = (fn, ms) => {
      capturedExamTick = fn;
      return origSetInterval(() => {}, 100000);
    };
    try {
      app.examSession.startStamp = Date.now() + 500000;
      app.startExamTimer();
      assert.strictEqual(typeof capturedExamTick, 'function', 'startExamTimer 应注册真实定时器回调');
      capturedExamTick();
      assert.ok(
        app.examSession.remainingSec <= app.examSession.durationSec &&
        app.examSession.remainingSec >= app.examSession.durationSec - 1,
        `时钟回拨触发定时器后 remainingSec(${app.examSession.remainingSec}) 应被钳制在总时长(${app.examSession.durationSec})内`
      );
      app.stopExamTimer();
    } finally {
      ctx.setInterval = origSetInterval;
    }

    // 选择 q5 错答 'A'（正确是 'False'），同时打开放弃考试确认框，然后触发自动交卷
    const q5Idx = app.examSession.questions.findIndex(q => q.id === 'q5');
    app.examSession.currentIndex = q5Idx;
    app.handleExamOptionClick('A');
    app.confirmQuitExam();
    assert.strictEqual(app.dom.confirmModal.classList.contains('open'), true);
    const staleQuitCb = app._confirmCallback;
    app.submitExam(true);
    assert.strictEqual(app.dom.confirmModal.classList.contains('open'), false, '自动交卷必须自动关闭未确认的 confirmModal');
    assert.strictEqual(app.examSession.view, 'result');
    // 即使在交卷后误点原放弃回调也不影响成绩单
    if (typeof staleQuitCb === 'function') staleQuitCb();
    assert.strictEqual(app.examSession && app.examSession.view, 'result', '交卷后旧 confirm 回调不得退出成绩单');

    // 成绩单页禁止翻题
    app.examNavigate(1);
    assert.strictEqual(app.examSession.currentIndex, q5Idx, 'result 视图下 examNavigate 必须被拦下');

    // 模考错题回写保留原有置信度
    assert.strictEqual(app.userAnswersMap.bank_main.q5.isCorrect, false);
    assert.strictEqual(app.userAnswersMap.bank_main.q5.confidence, 'mastered', '模考错题回写必须保留原有 confidence');
    assert.strictEqual(app.userAnswersMap.bank_main.q5.confidenceTime, 5555, '模考错题回写必须保留原有 confidenceTime');

    // 回顾模式渲染英文判断题 q5 (answer='False')，选项 A 不得同时标 correct（仅保留 userPick wrong）
    app.enterExamReview(false);
    const q5RevIdx = app.getExamActiveList().findIndex(q => q.id === 'q5');
    app.setExamActiveIndex(q5RevIdx);
    app.renderExamQuestion();
    const optA = app.dom.examOptionsList.children.find(c => c.dataset && c.dataset.key === 'A');
    assert.ok(optA, '应渲染出选项 A');
    assert.strictEqual(optA.classList.contains('correct'), false, '英文判断题 answer=False 不得把选项 A 误标绿');
  });

  await t.test('5. FSRS 边界、跨库防抖、生词本双轨与跨库撤销', () => {
    const ctx = createDomSandbox({ banks: makeTestBanks() });
    loadScripts(ctx, ['fsrs_engine.js', 'app.js', 'vocab_enrich.js', 'vocab_plus.js']);
    const app = ctx.app;

    // P1-14: FSRSEngine 显式 undefined opts & Infinity stability
    const cardOut = ctx.FSRSEngine.reviewCard({ stability: Infinity, state: 'review', lastReview: Date.now() - 86400000 }, 3, Date.now(), { maximumInterval: undefined, requestRetention: undefined });
    assert.ok(Number.isFinite(cardOut.stability) && cardOut.stability <= 36500, 'stability 必须过滤 Infinity 并钳制');
    assert.ok(Number.isFinite(cardOut.scheduledDays) && cardOut.scheduledDays >= 1, 'undefined opts 不得产出 NaN 间隔');

    const nowFixed = new Date('2026-11-25T09:00:00Z').getTime();
    const expiredPlan = ctx.FSRSEngine.planExamStudy({ now: nowFixed, totalQuestions: 100, answeredCount: 0, masteredCount: 0, dueCount: 0, wrongCount: 0, examDate: '2020-01-01' });
    assert.strictEqual(expiredPlan.isExpired, true, '过期考试日期必须标记 isExpired: true');

    // dailyReview === 0 且 unseen === 0 时，不额外加复习增益，预测掌握率保持在 currentMasteryPct
    const planZeroRev = ctx.FSRSEngine.planExamStudy({ now: nowFixed, totalQuestions: 100, answeredCount: 0, masteredCount: 0, dueCount: 0, wrongCount: 0, examDate: '2027-06-01' });
    assert.strictEqual(planZeroRev.isExpired, false);
    assert.strictEqual(planZeroRev.dailyReview, 0);
    const pt7 = planZeroRev.curve.find(p => p.dayOffset === 7) || planZeroRev.curve[1];
    // dailyNew = ceil(100 / floor(180 * 0.85)) = 1 -> clamp(1, 3, 120) = 3；第 7 天仅靠新增 new，不会再叠加 Math.max(2, ...) 复习增益
    const expectedMaxMastery = Math.round((pt7.dayOffset * planZeroRev.dailyNew * 0.95) / 100 * 100);
    assert.ok(pt7.masteryPct <= expectedMaxMastery, `dailyReview === 0 时不得虚增复习增益 (实际 ${pt7.masteryPct}%, 上限 ${expectedMaxMastery}%)`);

    // P1-14: 跨库防抖定时器按 bankId 独立存盘
    app.saveBankFsrs('bank_main');
    app.saveBankFsrs('bank_aux');
    assert.strictEqual(app._saveFsrsTimers.size, 2, 'saveBankFsrs 必须按 bankId 独立建 Map 定时');
    app.saveBankPlaylists('bank_main');
    app.saveBankPlaylists('bank_aux');
    assert.strictEqual(app._savePlaylistsTimers.size, 2, 'saveBankPlaylists 必须按 bankId 独立建 Map 定时');
    assert.equal(typeof app.saveBankConfidence,'undefined');
    app.clearPendingSaveTimers();

    // P1-13: 生词本词典增强读取与二维数组构词解析
    const enrich = app.getVocabEnrichment('cylinder liner');
    assert.ok(enrich && enrich.diagram && enrich.diagram.includes('<svg'), '通过 aliases/imageAliases 必须命中 SVG 图解');
    const enrichCam = app.getVocabEnrichment('camshaft');
    assert.ok(enrichCam && enrichCam.roots && Array.isArray(enrichCam.roots.parts[0]), 'roots.parts 为二维数组');

    // P1-13: 删词后切库点撤销，原库词绝不插入新库
    app.userVocabList = [
      { word: 'camshaft', meaning: '凸轮轴', srs: { stage: 0, due: 0 } },
      { word: 'piston', meaning: '活塞', srs: { stage: 0, due: 0 } },
      { word: 'valve', meaning: '气阀', srs: { stage: 0, due: 0 } },
      { word: 'boiler', meaning: '锅炉', srs: { stage: 0, due: 0 } }
    ];
    app.saveUserVocab();
    const snap = app.removeVocabWords(['camshaft']);
    app.switchBank('bank_aux');
    const restored = app.restoreVocabSnapshot(snap);
    assert.strictEqual(restored, false, '切库后原库删词快照必须拒绝恢复到新库');
    assert.ok(!app.userVocabList.some(v => v.word === 'camshaft'), '原库单词绝不能被插进新题库');

    // P1-13 & P2-10: renderVocabTestView 选择题答错同时渲染提示与例句卡，zh2en 答完触发朗读
    app.switchBank('bank_main');
    app.userVocabList = [
      { word: 'camshaft', meaning: '凸轮轴', srs: { stage: 0, due: 0 } },
      { word: 'piston', meaning: '活塞', srs: { stage: 0, due: 0 } },
      { word: 'valve', meaning: '气阀', srs: { stage: 0, due: 0 } },
      { word: 'boiler', meaning: '锅炉', srs: { stage: 0, due: 0 } }
    ];
    app.startVocabTest('en2zh');
    app.vocabTest.current = 'camshaft';
    app.vocabTest.options = { correct: '凸轮轴', list: ['凸轮轴', '活塞', '气阀', '锅炉'] };
    app.answerVocabTestChoice('活塞');
    const testHtml = ctx.getEl('vocab-test-box').innerHTML;
    assert.ok(testHtml.includes('vocab-test-hint'), '答错应渲染提示区');
    assert.ok(testHtml.includes('vocab-test-feedback'), '答错应同时渲染完整释义与例句反馈区');
    const camItem = app.findVocabItem('camshaft');
    assert.ok(camItem.fsrs && camItem.weakCount >= 1, '原生自测判分应同步走 applyVocabReview 维护 fsrs 与 weakCount');

    // P2-10: zh2en 答完后能进入朗读定时器分支
    app.startVocabTest('zh2en');
    app.vocabTest.current = 'camshaft';
    app.vocabTest.options = { correct: 'camshaft', list: ['camshaft', 'piston', 'valve', 'boiler'] };
    app.answerVocabTestChoice('camshaft');
    assert.ok(app._vocabTestSpeakTimer, 'zh2en 答完后必须安排朗读定时器');
    app.endVocabTest();

    // P1-13: vocab_plus 点击「结束」清理 _vpQuizTimer，防止 1.1s 后把结算页拉回做题页
    ctx.getEl('vocab-view-quiz');
    const vpBox = ctx.makeEl('vp-quiz-box', 'DIV');
    ctx.getEl('body').appendChild(vpBox);
    app.startVocabQuiz();
    app._vpAnswerQuiz(app.vocabQuiz.cur.answer);
    assert.ok(app._vpQuizTimer, 'vocab_plus 答对后应设 _vpQuizTimer');
    const exitBtn = ctx.getEl('vp-quiz-exit-btn');
    if (exitBtn) exitBtn.click();
    assert.strictEqual(app._vpQuizTimer, null, '点击结束按钮必须清理 _vpQuizTimer');
  });

  await t.test('6. ui_refine、recite_plus 联动与口径 A 连续打卡', async () => {
    const ctx = createDomSandbox({ banks: makeTestBanks() });
    loadScripts(ctx, ['fsrs_engine.js', 'app.js', 'recite_plus.js', 'ui_refine.js']);
    const app = ctx.app;

    // P1-17: 乱序多选题 syncBlanks 按 origKey (dataset.key) 排序回填，而非按 DOM 打乱顺序
    app.optionShuffle = true;
    app.jumpToQuestionById('q3');
    app.handleOptionClick('A');
    app.handleOptionClick('C');
    app.submitMultipleChoice();
    const optList = ctx.getEl('options-list');
    const itemC = ctx.makeEl('', 'DIV');
    itemC.classList.add('option-item', 'correct', 'locked');
    itemC.dataset.key = 'C';
    itemC.innerHTML = '<div class="option-text">机座</div>';
    const itemA = ctx.makeEl('', 'DIV');
    itemA.classList.add('option-item', 'correct', 'locked');
    itemA.dataset.key = 'A';
    itemA.innerHTML = '<div class="option-text">机架</div>';
    optList.children = [itemC, itemA];
    const qTitle = ctx.getEl('question-title');
    qTitle.innerHTML = '曲轴箱的组成包括 <span class="cloze-blank">____</span> 和 <span class="cloze-blank">____</span> 。';
    ctx.__moCallbacks.forEach(cb => cb([{ target: optList, type: 'childList' }]));
    const blanks = qTitle.querySelectorAll('.cloze-blank');
    assert.strictEqual(blanks.length, 2);
    assert.strictEqual(blanks[0].textContent, '机架', '乱序多选第1空位应严格按 origKey A 回填「机架」');
    assert.strictEqual(blanks[1].textContent, '机座', '乱序多选第2空位应严格按 origKey C 回填「机座」');

    // 阶段四：旧版连对计数不能自动删除错题，短期重做只进入待验证。
    app.optionShuffle = false;
    app.filterMode = 'all';
    app.jumpToQuestionById('q1');
    app.handleOptionClick('B'); // 错1次，进入错题计数
    assert.strictEqual(app.getQuestionWrongCount('q1'), 1);
    app.redoCurrentQuestion();
    ctx.localStorage.setItem('quiz_ur_wrong_streaks_v1_bank_main', JSON.stringify({ q1: 2 }));
    app.handleOptionClick('A');
    assert.strictEqual(app.getQuestionWrongCount('q1'), 1);
    assert.strictEqual(app.learningState('q1').status, '待验证');
    await new Promise(r => setTimeout(r, 600));
    assert.strictEqual(app.getQuestionWrongCount('q1'), 1, '不能由旧的斩题定时器清除记录');
    assert.strictEqual(app.learningState('q1').list.length, 2);

    // V4 移除三档自评，主观题揭示不会伪造作答或日统计。
    app.jumpToQuestionById('q6');
    const todayKey=app.getTodayKey();
    const beforeTodayA=app.dailyStatsMap[todayKey]?.a||0;
    assert.equal(typeof app._rpRate,'undefined');
    assert(!app.dom.optionsList.innerHTML.includes('rp-rate-row'));
    ctx.window.dispatchEvent({type:'keydown',key:'2',code:'Digit2'});
    assert.equal(app.dailyStatsMap[todayKey]?.a||0,beforeTodayA);
    assert.equal(app.getQuestionWrongCount('q6'),0);

    // P2-11: 口径 A 连续打卡：设目标 30 题时，今日做 10 题不计入连续打卡，达标 30 题才计入
    app.dailyGoal = 30;
    app.dailyStatsMap = { [todayKey]: { a: 10, c: 8 } };
    assert.strictEqual(app.calcStreak(), 0, '口径 A 下未达每日目标(10 < 30)不得计入连续打卡');
    app.dailyStatsMap[todayKey] = { a: 30, c: 25 };
    assert.strictEqual(app.calcStreak(), 1, '口径 A 下达到每日目标(30 >= 30)计入连续打卡');
  });
});

const { practiceBank } = require('./fixtures/practice');

test('历史备份 inks / dailyGoalToday 任意形状可忽略，合并与覆盖均保留有效记录', () => {
  for (const mode of ['merge', 'overwrite']) {
    for (const inks of [null, 'legacy', [], { q0: { strokes: [] } }, { q0: null }]) {
      const ctx = createDomSandbox({ banks: [practiceBank()] });
      loadScripts(ctx, ['app.js']);
      const app = ctx.app;
      const payload = app.buildBackupPayload();
      payload.banks.a.inks = inks;
      payload.banks.a.dailyGoalToday = inks;
      payload.banks.a.notes = { q0: { text: '保留的旧备份笔记', updatedAt: 1000 } };
      assert.doesNotThrow(() => app.inspectTransfer(payload));
      const plan = app.planTransfer(payload, { mode });
      assert.strictEqual(plan.out.banks.a.inks, undefined);
      assert(!plan.rows[0].writes.has('ink'));
      assert(!plan.rows[0].writes.has('daily_goal'));
      assert(!Object.hasOwn(plan.out.banks.a,'dailyGoalToday'));
      app.applyBackupPayload(payload, { mode, silent: true });
      assert.strictEqual(app.userNotesMap.a.q0.text, '保留的旧备份笔记');
      const exported = app.buildBackupPayload();
      assert.strictEqual(exported.banks.a.inks, undefined);
      assert(!Object.hasOwn(exported.banks.a,'dailyGoalToday'));
      assert.strictEqual(exported.transfer.ink, undefined);
      assert.strictEqual(app.transferFields().ink, undefined);
      assert.strictEqual(app.getBackupStats(payload).inks, undefined);
    }
  }
});

test('双库乱序练习按提交次数写入，隐藏重做不覆盖另一库', async () => {
  const ctx = createDomSandbox({ banks:[practiceBank(), practiceBank('b')] });
  loadScripts(ctx, ['fsrs_engine.js', 'app.js', 'ui_refine.js']);
  const a = ctx.app;
  const counts = {saveBankAnswers:0, recordDailyStat:0, recordFsrsReview:0};
  for (const name of Object.keys(counts)) {
    const original = a[name].bind(a);
    a[name] = (...args) => { counts[name]++; return original(...args); };
  }
  const events = [];
  a.on('answer:submitted', e => events.push(e));
  const check = n => {
    assert.strictEqual(events.length, n);
    assert.deepStrictEqual(Object.values(counts), [n,n,n>=2 ? n-1 : n], '即时重做正确只写作答，不能推迟到期');
    assert.strictEqual(a.learningBook('a').history.q0.length, Math.min(n,2));
  };
  a.setPracticeAnalysisMode('wrong');
  a.optionShuffle = true;
  const summary = a.getBankAnswerSummary(a.banks[0]);
  const view = a.getQuestionDisplayView(a.getCurrentQuestion());
  assert.ok(view.shuffled);
  a.handleOptionClick(view.displayToOrig[view.origToDisplay.B]);
  a.handleOptionClick('A');
  check(1);
  assert.strictEqual(a.getQuestionWrongCount('q0'),1);
  assert.strictEqual(a.getCurrentBankAnswers().q0.selected,'B');
  assert.deepStrictEqual([summary.done,summary.ok],[1,0]);
  assert.strictEqual(a._analysisCollapsed,false);
  a.toggleHideRecords();
  a.handleOptionClick('A');
  a.handleOptionClick('B');
  check(2);
  assert.ok(a.getCurrentBankAnswers().q0.isCorrect);
  a.navigate(1);
  for (const key of ['A','C','A','A']) a.handleOptionClick(key);
  check(2);
  a.submitMultipleChoice();
  a.submitMultipleChoice();
  check(3);
  assert.strictEqual(a.getCurrentBankAnswers().q1.selected,'AC');
  assert.ok(events[2].isMultiple && events[2].isCorrect);
  assert.strictEqual(a._analysisCollapsed,true);
  a.navigate(1);
  a.handleOptionClick('B');
  check(4);
  assert.ok(events[3].isCorrect);
  assert.deepStrictEqual([summary.done,summary.ok],[3,3]);
  a.saveNoteFromInline('q2','甲库笔记',{silent:true,rerender:false});
  await a.switchBank('b');
  a.handleOptionClick('B');
  check(5);
  assert.ok(events[4].isCorrect);
  await a.switchBank('a');
  assert.strictEqual(a.getCurrentQuestion().id,'q2');
  assert.strictEqual(a.getCurrentBankNotes().q2.text,'甲库笔记');
  assert.strictEqual(a.getQuestionWrongCount('q0'),1);
  await new Promise(r=>setTimeout(r,550));
  assert.strictEqual(a.currentIndex,2);
});

test('修订题库更新正确答案和题号，图文与缺图样本可独立渲染', () => {
  const original = practiceBank();
  const revised = practiceBank('a',10,'revised');
  assert.notStrictEqual(original.questions[1].id,revised.questions[1].id);
  const ctx = createDomSandbox({banks:[revised]});
  loadScripts(ctx,['app.js']);
  const a = ctx.app;
  a.handleOptionClick('D');
  assert.ok(a.getCurrentBankAnswers().q0.isCorrect);
  a.navigate(1);
  assert.strictEqual(a.getCurrentQuestion().id,'renumbered');
  assert.strictEqual(a.getCurrentBankAnswers().renumbered,undefined);
  ctx.Image = class Image {};
  a.banks[0] = original;
  a.applyScopeAndRender();
  for (const idx of [5,6,7,8,9]) {
    a.jumpToScopeIndex(idx);
    assert.strictEqual(a.getCurrentQuestion().id,'q'+idx);
    if (idx === 5) assert.match(a.dom.questionTitle.innerHTML,/data:image\/png;base64/);
    if (idx === 6) assert.match(a.dom.questionTitle.innerHTML,/missing-fixture/);
  }
});


test('自动切题只触发一次，返回和重做取消，摘要可在重做和恢复后重建', async () => {
  const ctx = createDomSandbox({banks:[practiceBank()]});
  loadScripts(ctx,['app.js']);
  const a = ctx.app;
  const summary = () => a.getBankAnswerSummary(a.banks[0]);
  a.isAnyModalOrDrawerOpen = () => false;
  a.setPracticeAnalysisMode('always');
  a.handleOptionClick('A');
  a.handleOptionClick('A');
  assert.ok(a._practiceAdvanceTimer, '答对切题开启时不受解析展开方式影响');
  assert.ok(!a.dom.optionsList.querySelector('.option-result'), '正确选项只有高亮');
  await new Promise(r=>setTimeout(r,1020));
  assert.strictEqual(a.currentIndex,1);
  assert.strictEqual(summary().ok,1);
  a.handleOptionClick('A');
  a.handleOptionClick('C');
  a.submitMultipleChoice();
  a.handleBackAction();
  assert.strictEqual(a._practiceAdvanceTimer,null);
  assert.strictEqual(summary().done,2);
  a.redoCurrentQuestion();
  assert.strictEqual(summary().done,1);
  a.handleOptionClick('A');
  a.handleOptionClick('C');
  a.submitMultipleChoice();
  assert.ok(a._practiceAdvanceTimer);
  a.redoCurrentQuestion();
  assert.strictEqual(a._practiceAdvanceTimer,null);
  a.userAnswersMap.a = {q0:{answered:true,isCorrect:false}};
  assert.deepStrictEqual([summary().done,summary().ok],[1,0]);
  ctx.ShellUserStore = {isAvailable:()=>true,isPreloaded:()=>false};
  assert.strictEqual(summary(),null);
});

test('相同题库简称保留版别，未识别名称不截断，显示不修改源数据', () => {
  const ctx = createDomSandbox({ banks:[practiceBank(), practiceBank('b')] });
  loadScripts(ctx, ['app.js']);
  const a = ctx.app;
  const banks = [
    {id:'a', name:'轮机英语（三管轮 · 2026 · 学习通版）'},
    {id:'b', name:'轮机英语（沈老师版）'},
    {id:'c', name:'名称很长而且不能可靠拆分的科目'}
  ];
  const raw = JSON.stringify(banks);
  const labels = banks.map(bank => a.getBankDisplayName(bank));
  assert.equal(labels[0].title, labels[1].title);
  assert.equal(labels[0].detail,'三管轮 · 2026 · 学习通版');
  assert.equal(labels[1].detail,'沈老师版');
  assert.equal(labels[2].title,banks[2].name);
  assert.equal(JSON.stringify(banks),raw);
});

test('今日打卡包含重做，其他题库的掌握标记不计入作答次数', () => {
  const ctx = createDomSandbox({ banks:[practiceBank('a', 5, 'objective'), practiceBank('b', 5, 'objective')] });
  loadScripts(ctx, ['fsrs_engine.js','app.js']);
  const a = ctx.app;
  a.setPracticeAnalysisMode('always');
  a.handleOptionClick('A');
  const id = a.getCurrentQuestion().id;
  assert.equal(typeof a.setQuestionConfidence,'undefined');
  const index = a.currentList.findIndex(q => q.type==='single' && q.id!=='q0');
  assert.ok(index>=0);
  a.jumpToScopeIndex(index);
  a.handleOptionClick('B');
  for (let i=0; i<2; i++) {
    a.redoCurrentQuestion();
    a.handleOptionClick('A');
  }
  assert.equal(a.dailyStatsMap[a.getTodayKey()].a,4);
  assert.equal(a.getBankAnswerSummary(a.getCurrentBank()).done,2);
});
