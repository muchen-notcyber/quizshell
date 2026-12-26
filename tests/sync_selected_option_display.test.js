// tests/sync_selected_option_display.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function makeEl(id, tag = 'DIV') {
  const classes = new Set();
  let _innerHtml = '';
  const el = {
    id,
    tagName: tag.toUpperCase(),
    value: '',
    textContent: '',
    get innerHTML() { return _innerHtml; },
    set innerHTML(v) {
      _innerHtml = String(v == null ? '' : v);
      if (_innerHtml === '') this.children = [];
      else if (this.id === 'options-list') this.children = [];
    },
    title: '',
    dataset: {},
    style: { display: '' },
    children: [],
    classList: {
      add: (...cs) => cs.forEach(c => { if (c) { classes.add(c); el.className = Array.from(classes).join(' '); } }),
      remove: (...cs) => cs.forEach(c => { classes.delete(c); el.className = Array.from(classes).join(' '); }),
      toggle: (c, f) => {
        const on = typeof f === 'boolean' ? f : !classes.has(c);
        if (on) classes.add(c); else classes.delete(c);
        el.className = Array.from(classes).join(' ');
        return on;
      },
      contains: (c) => classes.has(c)
    },
    get className() { return Array.from(classes).join(' '); },
    set className(v) {
      classes.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    },
    setAttribute(k, v) { this['attr_' + k] = String(v); },
    getAttribute(k) { return this['attr_' + k] || null; },
    querySelector(sel) {
      if (sel === '.option-item.locked') {
        return this.children.find(c => c.classList && c.classList.contains('option-item') && c.classList.contains('locked')) || null;
      }
      if (sel === '.option-user-badge') {
        if ((this._innerHtml || '').includes('option-user-badge')) return {};
        return this.children.find(c => c.classList && c.classList.contains('option-user-badge')) || null;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.option-item') {
        return this.children.filter(c => c.classList && c.classList.contains('option-item'));
      }
      return [];
    },
    remove() {},
    removeChild(c) {
      this.children = this.children.filter(x => x !== c);
    },
    appendChild(child) {
      if (child && child._children) {
        child._children.forEach(c => this.children.push(c));
      } else if (child) {
        this.children.push(child);
      }
      return child;
    },
    addEventListener(ev, fn) {
      if (!this._ev) this._ev = {};
      (this._ev[ev] || (this._ev[ev] = [])).push(fn);
    }
  };
  return el;
}

function createSandbox() {
  const store = new Map();
  const idbMem = new Map();
  let flushCount = 0;

  const domMap = {
    'card-container': makeEl('card-container', 'div'),
    'empty-state': makeEl('empty-state', 'div'),
    'type-tag': makeEl('type-tag', 'span'),
    'idx-tag': makeEl('idx-tag', 'span'),
    'question-title': makeEl('question-title', 'div'),
    'options-list': makeEl('options-list', 'div'),
    'submit-btn-wrap': makeEl('submit-btn-wrap', 'div'),
    'analysis-panel': makeEl('analysis-panel', 'div'),
    'result-banner': makeEl('result-banner', 'div'),
    'correct-answer-text': makeEl('correct-answer-text', 'strong'),
    'user-answer-wrap': makeEl('user-answer-wrap', 'span'),
    'user-answer-text': makeEl('user-answer-text', 'strong'),
    'prev-btn': makeEl('prev-btn', 'button'),
    'next-btn': makeEl('next-btn', 'button'),
    'question-fav-btn': makeEl('question-fav-btn', 'button'),
    'fav-icon': makeEl('fav-icon', 'span'),
    'fav-text': makeEl('fav-text', 'span'),
    'question-note-btn': makeEl('question-note-btn', 'button'),
    'note-text': makeEl('note-text', 'span'),
    'toggle-hide-records-btn': makeEl('toggle-hide-records-btn', 'button'),
    'hide-records-icon': makeEl('hide-records-icon', 'span'),
    'hide-records-text': makeEl('hide-records-text', 'span'),
    'hide-records-banner': makeEl('hide-records-banner', 'div'),
    'hide-records-banner-msg': makeEl('hide-records-banner-msg', 'span'),
    'hide-records-restore-btn': makeEl('hide-records-restore-btn', 'button'),
    'question-more-btn': makeEl('question-more-btn', 'button'),
    'sheet-fullscreen-overlay': makeEl('sheet-fullscreen-overlay', 'div')
  };

  const ShellUserStore = {
    isAvailable: () => true,
    isPreloaded: () => true,
    preloadAll: async () => true,
    getSync: (k, fb) => (idbMem.has(k) ? idbMem.get(k) : fb),
    keys: () => Array.from(idbMem.keys()),
    set: (k, v) => { idbMem.set(k, JSON.parse(JSON.stringify(v))); return Promise.resolve(); },
    remove: (k) => { idbMem.delete(k); return Promise.resolve(); },
    flush: async () => { flushCount++; }
  };

  const sandbox = {
    console, setTimeout, clearTimeout,
    setInterval: () => 0, clearInterval: () => {},
    Math, JSON, Date, Object, Array, Set, Map, RegExp, Error, Promise,
    parseFloat, parseInt, isNaN, isFinite, Number, String, Boolean,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    localStorage: {
      get length() { return store.size; },
      key: (i) => Array.from(store.keys())[i] || null,
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); }
    },
    ShellUserStore,
    document: {
      readyState: 'complete',
      documentElement: { style: { setProperty() {} }, setAttribute() {} },
      body: {
        classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
        setAttribute() {}, getAttribute: () => null
      },
      getElementById: (id) => domMap[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createDocumentFragment: () => ({
        _children: [],
        appendChild(c) { this._children.push(c); return c; }
      }),
      createElement: (tag) => makeEl('', tag),
      addEventListener: () => {}
    },
    window: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false }),
    __SHELL_BOOTSTRAP_MANAGED: true,
    __QUIZSHELL_DESKTOP__: true
  };
  sandbox.window = sandbox;

  const appCode = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  vm.runInNewContext(appCode, sandbox, { filename: 'app.js' });

  const app = Object.create(sandbox.QuizApp.prototype);
  app.banks = [{
    id: 'bank_1',
    name: '船舶辅机',
    shortName: '辅机',
    chapters: [{ id: 'ch1', title: '第一章', questionCount: 2, sections: [] }],
    questions: [
      {
        id: 'q1',
        type: 'single',
        chapterId: 'ch1',
        question: '离心泵启动前应？',
        options: [
          { key: 'A', text: '关闭吸入阀' },
          { key: 'B', text: '灌泵排气' },
          { key: 'C', text: '全开排出阀' },
          { key: 'D', text: '直接空转' }
        ],
        answer: 'B',
        analysis: '防止气缚。'
      },
      {
        id: 'q2',
        type: 'single',
        chapterId: 'ch1',
        question: '齿轮泵属于？',
        options: [
          { key: 'A', text: '叶轮式泵' },
          { key: 'B', text: '容积式泵' },
          { key: 'C', text: '喷射泵' },
          { key: 'D', text: '离心泵' }
        ],
        answer: 'B',
        analysis: '容积式回转泵。'
      }
    ]
  }];
  app.currentBankId = 'bank_1';
  app.currentChapterId = 'all';
  app.currentSectionId = null;
  app.currentList = app.banks[0].questions.slice();
  app.currentIndex = 0;
  app.filterMode = 'all';
  app.isReciteMode = false;
  app.hideRecordsMode = false;
  app.optionShuffle = false;
  app.showEnglishTranslation = true;
  app.userAnswersMap = { bank_1: {} };
  app.userFavoritesMap = { bank_1: {} };
  app.wrongCountsMap = { bank_1: {} };
  app.userCausesMap = { bank_1: {} };
  app.userPlaylistsMap = { bank_1: [] };
  app.userConfidenceMap = { bank_1: {} };
  app.userFsrsMap = { bank_1: {} };
  app.userNotesMap = { bank_1: {} };
  app.userVocabList = [];
  app.dailyStatsMap = {};
  app.sessionRetriedMap = {};
  app.revealedRecordsMap = {};
  app.dom = {
    cardContainer: domMap['card-container'],
    emptyState: domMap['empty-state'],
    typeTag: domMap['type-tag'],
    idxTag: domMap['idx-tag'],
    questionTitle: domMap['question-title'],
    optionsList: domMap['options-list'],
    submitBtnWrap: domMap['submit-btn-wrap'],
    analysisPanel: domMap['analysis-panel'],
    resultBanner: domMap['result-banner'],
    correctAnswerText: domMap['correct-answer-text'],
    userAnswerWrap: domMap['user-answer-wrap'],
    userAnswerText: domMap['user-answer-text'],
    prevBtn: domMap['prev-btn'],
    nextBtn: domMap['next-btn'],
    questionFavBtn: domMap['question-fav-btn'],
    favIcon: domMap['fav-icon'],
    favText: domMap['fav-text'],
    questionNoteBtn: domMap['question-note-btn'],
    noteText: domMap['note-text'],
    toggleHideRecordsBtn: domMap['toggle-hide-records-btn'],
    hideRecordsIcon: domMap['hide-records-icon'],
    hideRecordsText: domMap['hide-records-text'],
    hideRecordsBanner: domMap['hide-records-banner'],
    hideRecordsBannerMsg: domMap['hide-records-banner-msg'],
    hideRecordsRestoreBtn: domMap['hide-records-restore-btn'],
    questionMoreBtn: domMap['question-more-btn'],
    sheetFullscreenOverlay: domMap['sheet-fullscreen-overlay']
  };
  app.showToast = () => {};
  app.stopSpeaking = () => {};
  app.clearTextSelection = () => {};
  app.hideTextTransCard = () => {};
  app.resetCardScroll = () => {};
  app.setupImageFallbacks = () => {};
  app.renderAnalysisDetails = () => {};
  app.setAnalysisCollapsed = () => {};
  app.renderCauseBadge = () => {};
  app.renderMistakeCauseBar = () => {};
  app.renderConfidenceBadge = () => {};
  app.renderConfidenceBar = () => {};
  app.updateDynamicDock = () => {};
  app.preloadNextQuestionImages = () => {};
  app.renderBankDrawerContent = () => {};
  app.applyScopeAndRender = () => { app.renderCurrentQuestion(); };
  app.closeBackupImport = () => {};
  app.triggerHaptic = () => {};
  app.updateCompactProgress = () => {};
  app.recordDailyStat = () => {};
  app.saveBankAnswers = () => {};

  return { app, sandbox, store, idbMem, domMap, getFlushCount: () => flushCount };
}

test('普通刷题页已答题明确展示「你的选择」（含乱序映射、就地作答、背题隐藏、标记生疏提示）', () => {
  const { app, domMap } = createSandbox();

  // 1) 答错回显：选项带 .user-selected 与 .option-user-badge，摘要栏显示「你的选择」
  app.userAnswersMap.bank_1.q1 = { selected: 'C', answered: true, isCorrect: false, wrongCount: 1, updatedAt: 2000 };
  app.renderCurrentQuestion();
  const opts1 = domMap['options-list'].children;
  const picked1 = opts1.find(el => el.dataset.key === 'C');
  assert(picked1.classList.contains('wrong') && picked1.classList.contains('user-selected'), '错选选项应带有 wrong 和 user-selected');
  assert(picked1.innerHTML.includes('option-user-badge') && picked1.innerHTML.includes('你的选择'), '错选选项应带「你的选择」徽标');
  assert.strictEqual(domMap['user-answer-wrap'].style.display, 'inline-flex');
  assert.strictEqual(domMap['user-answer-text'].textContent, 'C');
  assert(domMap['user-answer-wrap'].classList.contains('is-wrong'));

  // 2) 开启选项乱序时，#user-answer-text 应映射为当前屏幕显示字母
  app.optionShuffle = true;
  app._practiceOptionOrderCache = new Map([['bank_1_q1', ['C', 'D', 'A', 'B']]]);
  app.renderCurrentQuestion();
  const optView = app.getQuestionDisplayView(app.banks[0].questions[0]);
  assert.strictEqual(domMap['user-answer-text'].textContent, optView.origToDisplay['C'], '乱序时你的选择字母必须与当前屏幕选项字母一致');
  assert.strictEqual(domMap['correct-answer-text'].textContent, optView.origToDisplay['B'], '乱序时正确答案字母也必须一致');

  // 3) 背题模式下隐藏「你的选择」与选项徽标
  app.isReciteMode = true;
  app.renderCurrentQuestion();
  assert.strictEqual(domMap['user-answer-wrap'].style.display, 'none');
  assert(domMap['options-list'].children.every(el => !el.innerHTML.includes('option-user-badge')), '背题模式不得渲染你的选择徽标');

  // 4) 仅标记完全生疏导致 selected=null 时给出明确文字说明
  app.isReciteMode = false;
  app.userAnswersMap.bank_1.q1 = { selected: null, answered: true, isCorrect: false, confidence: 'unfamiliar', confidenceTime: 3000 };
  app.renderCurrentQuestion();
  assert.strictEqual(domMap['user-answer-wrap'].style.display, 'inline-flex');
  assert.strictEqual(domMap['user-answer-text'].textContent, '未作答（标记生疏）');
  assert(domMap['user-answer-wrap'].classList.contains('is-empty'));

  // 5) 单选就地作答 handleOptionClick 也同步注入「你的选择」徽标与摘要栏
  app.currentIndex = 1; // q2 未作答
  app.optionShuffle = false;
  app.renderCurrentQuestion();
  assert.strictEqual(domMap['user-answer-wrap'].style.display, 'none');
  const optsBefore = domMap['options-list'].children;
  assert.strictEqual(optsBefore.length, 4, 'renderCurrentQuestion 后应有 4 个选项, children=' + optsBefore.length);
  app.handleOptionClick('A');
  const opts2 = domMap['options-list'].children;
  const picked2 = opts2.find(el => el.dataset.key === 'A');
  assert.strictEqual(app.userAnswersMap.bank_1.q2 && app.userAnswersMap.bank_1.q2.selected, 'A', 'q2 应保存选中项 A');
  assert(picked2.classList.contains('user-selected'), '就地作答后应给选中项加 user-selected');
  assert(picked2.children.some(c => c.classList && c.classList.contains('option-user-badge')), '就地作答后应追加 option-user-badge');
  assert.strictEqual(domMap['user-answer-wrap'].style.display, 'inline-flex');
  assert.strictEqual(domMap['user-answer-text'].textContent, 'A');
});

test('同步融合保护 selected 不被仅标记置信度覆盖、兼容数组多选、云端同步触发 flush', async () => {
  const { app, store, idbMem, getFlushCount } = createSandbox();

  // 1) sanitizeBackupAnswers 兼容数组格式的多选 selected
  const sanitized = app.sanitizeBackupAnswers({
    q1: { selected: ['C', 'A'], answered: true, isCorrect: false, updatedAt: 1000 }
  });
  assert.strictEqual(sanitized.q1.selected, 'AC', '数组格式 selected 应规范化保留为 AC');

  // 2) 仅点过完全生疏（selected: null）且时间较新，不得抹掉另一端真实选过的 selected
  app.userAnswersMap.bank_1 = {
    q1: { selected: 'C', answered: true, isCorrect: false, wrongCount: 1, updatedAt: 1000 },
    q2: { selected: null, answered: true, isCorrect: false, confidence: 'unfamiliar', confidenceTime: 9000 }
  };
  app.applyBackupPayload({
    version: 2,
    banks: {
      bank_1: {
        name: '船舶辅机',
        answers: {
          q1: { selected: null, answered: true, isCorrect: false, confidence: 'unfamiliar', confidenceTime: 5000 },
          q2: { selected: 'D', answered: true, isCorrect: false, wrongCount: 2, updatedAt: 2000 }
        }
      }
    }
  }, { mode: 'merge' });

  assert.strictEqual(app.userAnswersMap.bank_1.q1.selected, 'C', '远端 selected:null 的生疏标记不得覆盖本地真实选项 C');
  assert.strictEqual(app.userAnswersMap.bank_1.q1.confidence, undefined, 'V4 忽略自评字段，仍保留真实选项');
  assert.strictEqual(app.userAnswersMap.bank_1.q2.selected, 'D', '本地 selected:null 应被远端真实选项 D 补回');
  assert.strictEqual(app.userAnswersMap.bank_1.q2.confidence, undefined);

  // 3) readPlainObj 在 IDB 为空对象时兜底读取 localStorage 非空答题记录
  idbMem.set('answers:bank_1', {});
  store.set('quiz_answers_v2_bank_1', JSON.stringify({ q1: { selected: 'A', answered: true, isCorrect: false, updatedAt: 3000 } }));
  app.loadBankData('bank_1', { force: true });
  assert.strictEqual(app.userAnswersMap.bank_1.q1.selected, 'A', 'IDB 为空对象时应兜底读取 localStorage 非空作答记录');

  // 4) cloudSyncPullAndMerge 合并后触发 flush 持久化
  const beforeFlush = getFlushCount();
  app.getCloudSyncRequestContext = () => ({ serverUrl: 'http://127.0.0.1:9999', headers: {} });
  app.cloudSyncFetch = async () => ({
    status: 200,
    data: {
      exists: true,
      rev: 5,
      payload: {
        version: 2,
        banks: {
          bank_1: {
            name: '船舶辅机',
            answers: { q1: { selected: 'B', answered: true, isCorrect: true, updatedAt: 6000 } }
          }
        }
      }
    }
  });
  await app.cloudSyncPullAndMerge();
  assert(getFlushCount() > beforeFlush, 'cloudSyncPullAndMerge 合并后必须触发 ShellUserStore.flush');
});

test('style.css 宽屏样式不再覆盖错选选项的红色文字且包含「你的选择」与隐藏记录横幅样式', () => {
  const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
  assert(css.includes('.option-item:not(.correct):not(.wrong) .option-text'), '宽屏样式不得全局覆盖 .wrong 选项文字颜色');
  assert(css.includes('.option-item.wrong .option-text'), '宽屏样式应明确保留 .wrong 选项红色文字');
  assert(css.includes('.option-user-badge'), 'style.css 应定义 .option-user-badge 样式');
  assert(css.includes('.user-answer-group.is-wrong'), 'style.css 应定义 .user-answer-group.is-wrong 样式');
  assert(css.includes('.hide-records-banner'), 'style.css 应定义 .hide-records-banner 样式');
  assert(css.includes('.zen-more-btn.has-hide-records'), 'style.css 应定义 .zen-more-btn.has-hide-records 样式');
});

test('全局隐藏记录开启时：未答题可见横幅与关闭入口、就地作答保留激活态、一键恢复立即回显、融合同步自动解除', () => {
  const { app, store, domMap } = createSandbox();
  app.renderSheetTiles = () => {};

  // 1) 未答题上全局 hideRecordsMode=true 时，按钮与横幅都必须可见（不能被隐藏掉找不到关闭入口）
  app.hideRecordsMode = true;
  app.currentIndex = 1; // q2 未作答
  app.userAnswersMap.bank_1 = {
    q1: { selected: 'C', answered: true, isCorrect: false, wrongCount: 1, updatedAt: 2000 }
  };
  app.renderCurrentQuestion();
  assert.strictEqual(domMap['toggle-hide-records-btn'].style.display, 'inline-flex', '全局隐藏记录开启时，未答题上也必须显示「显示全部记录」按钮');
  assert(domMap['toggle-hide-records-btn'].classList.contains('active'));
  assert.strictEqual(domMap['hide-records-text'].textContent, '显示全部记录');
  assert.strictEqual(domMap['hide-records-banner'].style.display, 'flex', '主界面必须展示全局隐藏记录提示横幅');
  assert(domMap['question-more-btn'].classList.contains('has-hide-records'), '工具按钮应带激活提示类');

  // 2) 在开启隐藏记录的状态下就地作答未答题 q2，不应把菜单按钮重置成未激活的「隐藏记录」
  app.handleOptionClick('A');
  assert.strictEqual(domMap['toggle-hide-records-btn'].style.display, 'inline-flex');
  assert(domMap['toggle-hide-records-btn'].classList.contains('active'), '就地作答后仍处于全局隐藏记录模式，按钮应保持 active');
  assert.strictEqual(domMap['hide-records-text'].textContent, '显示全部记录', '就地作答后按钮文案不得误重置为「隐藏记录」');

  // 3) 切到已有历史作答的 q1，横幅提示存在历史记录，调用 restoreHiddenRecords() 后立即恢复高亮与「你的选择」
  app.currentIndex = 0; // q1 已有 C 作答
  app.renderCurrentQuestion();
  assert.strictEqual(domMap['hide-records-banner'].style.display, 'flex');
  assert(domMap['hide-records-banner-msg'].textContent.includes('本题已有历史作答记录'));
  assert.strictEqual(domMap['user-answer-wrap'].style.display, 'none', '隐藏模式下历史作答摘要栏暂时隐藏');

  app.restoreHiddenRecords();
  assert.strictEqual(app.hideRecordsMode, false);
  assert.strictEqual(store.get('quiz_hide_records_mode'), 'false');
  assert.strictEqual(domMap['hide-records-banner'].style.display, 'none');
  assert(!domMap['question-more-btn'].classList.contains('has-hide-records'));
  assert.strictEqual(domMap['user-answer-wrap'].style.display, 'inline-flex');
  assert.strictEqual(domMap['user-answer-text'].textContent, 'C', '一键恢复后应立刻显示历史选择的 C');

  // 4) 融合同步合并入新答题记录且远端 settings.hideRecords === false 时，自动解除本机残留的 hideRecordsMode
  app.hideRecordsMode = true;
  store.set('quiz_hide_records_mode', 'true');
  app.applyBackupPayload({
    version: 2,
    settings: { hideRecords: false },
    banks: {
      bank_1: {
        name: '船舶辅机',
        answers: {
          q2: { selected: 'B', answered: true, isCorrect: true, updatedAt: 5000 }
        }
      }
    }
  }, { mode: 'merge' });
  assert.strictEqual(app.hideRecordsMode, false, '双机融合合并入答题记录且远端未隐藏时应自动解除本机隐藏记录状态');
  assert.strictEqual(store.get('quiz_hide_records_mode'), 'false');
});

test('错题显示/隐藏记录统一作用于全部题目，翻题和切换范围保持生效且不改写历史', () => {
  const { app, domMap } = createSandbox();
  app.filterMode = 'wrong';
  app.hideRecordsMode = true;
  app.userAnswersMap.bank_1 = {
    q1: { selected: 'C', answered: true, isCorrect: false, wrongCount: 1 },
    q2: { selected: 'B', answered: true, isCorrect: true, wrongCount: 2 },
    q3: { selected: 'AD', answered: true, isCorrect: false, wrongCount: 3 }
  };
  const third = { ...app.banks[0].questions[1], id: 'q3', chapterId: 'ch2', type: 'multiple', answer: 'BC' };
  app.banks[0].questions.push(third);
  // q3 初始不在当前范围中，显示全部后切换范围才进入列表。
  const originalAnswers = JSON.stringify(app.userAnswersMap);
  app.renderCurrentQuestion();
  assert.strictEqual(domMap['hide-records-text'].textContent, '显示全部记录');
  assert.strictEqual(domMap['user-answer-wrap'].style.display, 'none');

  app.toggleHideRecords();
  assert.strictEqual(domMap['hide-records-text'].textContent, '隐藏全部记录');
  assert.strictEqual(domMap['user-answer-text'].textContent, 'C');
  app.setFilter('wrong', { fresh: true });
  app.currentList = app.banks[0].questions.slice();
  for (let i = 0; i < app.currentList.length; i++) {
    app.currentIndex = i;
    app.renderCurrentQuestion();
    const record = app.userAnswersMap.bank_1[app.getCurrentQuestion().id];
    assert.strictEqual(app.isQuestionRecordHidden(app.getCurrentQuestion().id), false);
    assert.strictEqual(domMap['user-answer-wrap'].style.display, 'inline-flex');
    assert.strictEqual(domMap['user-answer-text'].textContent, record.selected);
    assert(domMap['analysis-panel'].classList.contains('show'));
    assert.strictEqual(domMap['options-list'].children.filter(el => el.classList.contains('user-selected')).length, record.selected.length);
  }

  app.sessionRetriedMap.q1 = true;
  app.revealedRecordsMap.q2 = true;
  app.multiTempSelection = ['A'];
  app.toggleHideRecords();
  assert.strictEqual(app.multiTempSelection.length, 0);
  for (let i = 0; i < app.currentList.length; i++) {
    app.currentIndex = i;
    app.renderCurrentQuestion();
    assert.strictEqual(app.isQuestionRecordHidden(app.getCurrentQuestion().id), true);
    assert.strictEqual(domMap['user-answer-wrap'].style.display, 'none');
    assert(!domMap['analysis-panel'].classList.contains('show'));
    assert.strictEqual(domMap['hide-records-text'].textContent, '显示全部记录');
  }
  assert.strictEqual(JSON.stringify(app.userAnswersMap), originalAnswers);
});

test('错题重答后显示全部仍开启整组记录，恢复入口生效且保留隐形考官强制隐藏', () => {
  const { app, domMap } = createSandbox();
  app.filterMode = 'wrong';
  app.userAnswersMap.bank_1 = {
    q1: { selected: 'C', answered: true, isCorrect: false, wrongCount: 1 },
    q2: { selected: 'A', answered: true, isCorrect: false, wrongCount: 1 }
  };
  app.sessionRetriedMap.q1 = true;
  app.renderCurrentQuestion();
  assert.strictEqual(domMap['user-answer-wrap'].style.display, 'inline-flex');
  assert.strictEqual(domMap['hide-records-text'].textContent, '显示全部记录');
  app.toggleHideRecords();
  assert.strictEqual(app.isQuestionRecordHidden('q1'), false);
  assert.strictEqual(app.isQuestionRecordHidden('q2'), false);
  app._activeStealthQuestion = { id: 'q2' };
  assert.strictEqual(app.isQuestionRecordHidden('q2'), true);
  app._activeStealthQuestion = null;

  app.toggleHideRecords();
  app.restoreHiddenRecords();
  assert.strictEqual(app.isQuestionRecordHidden('q1'), false);
  assert.strictEqual(app.isQuestionRecordHidden('q2'), false);
  app.setFilter('all');
  app.renderCurrentQuestion();
  assert.strictEqual(domMap['hide-records-text'].textContent, '隐藏记录');
  app.setFilter('wrong');
  assert.strictEqual(app.isQuestionRecordHidden('q1'), true, '重新进入错题模式仍默认可重做');
});
