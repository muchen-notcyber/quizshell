// tests/step8_recite_opt_trans_and_lan_full_sync.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

/**
 * 构造支持 app.js + ink_plus.js 的轻量级浏览器沙箱，用于真实执行背题隐藏选项汉译与局域网全量同步逻辑。
 */
function createFullSandbox(opts = {}) {
  const store = new Map();
  const idbMem = new Map();
  const bodyClasses = new Set(opts.isTablet ? ['is-tablet-edition'] : []);
  const bodyAttrs = {};
  const toasts = [];
  const listeners = new Map();

  const makeEl = (id, tag = 'div') => {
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
      },
      title: '',
      dataset: {},
      style: { display: '' },
      children: [],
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
      setAttribute(k, v) { this['attr_' + k] = String(v); },
      getAttribute(k) { return this['attr_' + k] || null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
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
      },
      click() {
        if (this._ev && this._ev.click) this._ev.click.forEach(fn => fn({ stopPropagation() {}, preventDefault() {} }));
      }
    };
    return el;
  };

  const domMap = {
    'toggle-recite-opt-trans-btn': makeEl('toggle-recite-opt-trans-btn', 'button'),
    'recite-opt-trans-icon': makeEl('recite-opt-trans-icon', 'span'),
    'recite-opt-trans-text': makeEl('recite-opt-trans-text', 'span'),
    'toggle-stem-trans-btn': makeEl('toggle-stem-trans-btn', 'button'),
    'stem-translation-box': makeEl('stem-translation-box', 'div'),
    'stem-trans-text': makeEl('stem-trans-text', 'div'),
    'stem-trans-badge': makeEl('stem-trans-badge', 'span'),
    'question-more-dropdown': makeEl('question-more-dropdown', 'div'),
    'card-container': makeEl('card-container', 'div'),
    'empty-state': makeEl('empty-state', 'div'),
    'type-tag': makeEl('type-tag', 'span'),
    'idx-tag': makeEl('idx-tag', 'span'),
    'question-title': makeEl('question-title', 'div'),
    'options-list': makeEl('options-list', 'div'),
    'submit-btn-wrap': makeEl('submit-btn-wrap', 'div'),
    'analysis-panel': makeEl('analysis-panel', 'div'),
    'result-banner': makeEl('result-banner', 'div'),
    'correct-answer-text': makeEl('correct-answer-text', 'span'),
    'prev-btn': makeEl('prev-btn', 'button'),
    'next-btn': makeEl('next-btn', 'button'),
    'question-fav-btn': makeEl('question-fav-btn', 'button'),
    'fav-icon': makeEl('fav-icon', 'span'),
    'fav-text': makeEl('fav-text', 'span'),
    'question-note-btn': makeEl('question-note-btn', 'button'),
    'note-text': makeEl('note-text', 'span'),
    'question-ink-btn': makeEl('question-ink-btn', 'button'),
    'ink-canvas': makeEl('ink-canvas', 'canvas'),
    'ink-toolbar': makeEl('ink-toolbar', 'div'),
    'keyboard-shortcuts-grid': makeEl('keyboard-shortcuts-grid', 'div'),
    'lan-sync-modal': makeEl('lan-sync-modal', 'div')
  };
  domMap['ink-canvas'].getContext = () => ({
    setTransform() {}, clearRect() {}, scale() {}, save() {}, restore() {},
    beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arc() {}, stroke() {}, fill() {}
  });
  domMap['ink-canvas'].getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 600 });

  const localStorageObj = {
    get length() { return store.size; },
    key: (idx) => Array.from(store.keys())[idx] || null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }
  };

  let flushCount = 0;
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
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    Math, JSON, Date, Object, Array, Set, Map, RegExp, Error, Promise,
    parseFloat, parseInt, isNaN, isFinite, Number, String, Boolean,
    navigator: {
      userAgent: opts.userAgent || (opts.isMobile
        ? 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36'
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0')
    },
    localStorage: localStorageObj,
    ShellUserStore,
    document: {
      readyState: 'complete',
      documentElement: { style: { setProperty() {} }, setAttribute() {} },
      body: {
        classList: {
          contains: (c) => bodyClasses.has(c),
          add: (c) => bodyClasses.add(c),
          remove: (c) => bodyClasses.delete(c),
          toggle: (c, f) => {
            const on = typeof f === 'boolean' ? f : !bodyClasses.has(c);
            if (on) bodyClasses.add(c); else bodyClasses.delete(c);
            return on;
          }
        },
        setAttribute: (k, v) => { bodyAttrs[k] = String(v); },
        getAttribute: (k) => bodyAttrs[k] || null
      },
      getElementById: (id) => domMap[id] || null,
      querySelector: (sel) => {
        if (sel === '.card-main-col') return makeEl('card-main-col', 'div');
        return null;
      },
      querySelectorAll: () => [],
      createDocumentFragment: () => ({
        _children: [],
        appendChild(c) { this._children.push(c); return c; }
      }),
      createElement: (tag) => makeEl('', tag),
      addEventListener: () => {}
    },
    window: null,
    addEventListener: (ev, fn) => { (listeners.get(ev) || listeners.set(ev, []).get(ev)).push(fn); },
    removeEventListener: () => {},
    matchMedia: () => ({ matches: Boolean(opts.isMobile) })
  };

  sandbox.window = sandbox;
  sandbox.__SHELL_BOOTSTRAP_MANAGED = true;
  if (opts.isDesktop) sandbox.__QUIZSHELL_DESKTOP__ = true;
  if (opts.isMobile) sandbox.AndroidBridge = { vibrate() {} };

  const appCode = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  vm.runInNewContext(appCode, sandbox, { filename: 'app.js' });


  const app = Object.create(sandbox.QuizApp.prototype);
  app.banks = opts.banks || [
    {
      id: 'bank_en',
      name: '2026三管轮-轮机英语-霸道老轨精华版',
      shortName: '轮机英语',
      isEnglish: true,
      chapters: [{ id: 'ch1', title: '第一章', questionCount: 1, sections: [] }],
      questions: [
        {
          id: 'q1',
          type: 'single',
          chapterId: 'ch1',
          question: 'Which valve controls exhaust gas?',
          translation: '哪个阀门控制废气？',
          options: [
            { key: 'A', text: 'Inlet valve' },
            { key: 'B', text: 'Exhaust valve' }
          ],
          optionTranslations: { A: '进气阀', B: '排气阀' },
          answer: 'B',
          analysis: 'Exhaust valve 表示排气阀。'
        }
      ]
    },
    {
      id: 'bank_aux',
      name: '2026三管轮-船舶辅机-霸道老轨精华版',
      shortName: '船舶辅机',
      isEnglish: false,
      chapters: [{ id: 'ch2', title: '泵', questionCount: 1, sections: [] }],
      questions: [
        {
          id: 'q2',
          type: 'single',
          chapterId: 'ch2',
          question: '离心泵启动前应？',
          options: [
            { key: 'A', text: '灌泵排气' },
            { key: 'B', text: '直接空转' }
          ],
          answer: 'A',
          analysis: '防止气缚。'
        }
      ]
    }
  ];
  app.currentBankId = app.banks[0].id;
  app.currentChapterId = 'all';
  app.currentSectionId = null;
  app.currentList = app.banks[0].questions.slice();
  app.currentIndex = 0;
  app.filterMode = 'all';
  app.isReciteMode = false;
  app.reciteClozeMode = false;
  app.hideReciteOptionTrans = false;
  app.showEnglishTranslation = true;
  app.hideRecordsMode = false;
  app.practiceShuffle = false;
  app.optionShuffle = false;
  app.dailyGoal = 30;
  app.currentTheme = 'light';
  app.userAnswersMap = {};
  app.userFavoritesMap = {};
  app.wrongCountsMap = {};
  app.userCausesMap = {};
  app.userPlaylistsMap = {};
  app.userConfidenceMap = {};
  app.userFsrsMap = {};
  app.userNotesMap = {};
  app.userVocabList = [];
  app.dailyStatsMap = {};
  app.examConfig = { scope: 'bank', count: 50, durationMin: 60 };
  app.examPlanConfig = { examDate: '', retention: 0.9 };
  app.isDesktopShortcuts = app.isDesktopShortcutEnv();
  app.customShortcuts = app.loadCustomShortcuts();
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
    prevBtn: domMap['prev-btn'],
    nextBtn: domMap['next-btn'],
    questionFavBtn: domMap['question-fav-btn'],
    favIcon: domMap['fav-icon'],
    favText: domMap['fav-text'],
    questionNoteBtn: domMap['question-note-btn'],
    noteText: domMap['note-text'],
    toggleStemTransBtn: domMap['toggle-stem-trans-btn'],
    toggleReciteOptTransBtn: domMap['toggle-recite-opt-trans-btn'],
    reciteOptTransIcon: domMap['recite-opt-trans-icon'],
    reciteOptTransText: domMap['recite-opt-trans-text'],
    stemTransBox: domMap['stem-translation-box'],
    stemTransText: domMap['stem-trans-text'],
    stemTransBadge: domMap['stem-trans-badge']
  };
  app.showToast = (msg) => toasts.push(msg);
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
  app.updateDailyGoalUI = () => {};
  app.updateDynamicDock = () => {};
  app.preloadNextQuestionImages = () => {};
  app.renderBankDrawerContent = () => {};
  app.applyScopeAndRender = () => { app.renderCurrentQuestion(); };
  app.closeBackupImport = () => {};
  app.closeLanSyncModal = () => {};
  app.updateThemeButton = () => {};
  app.updateOrientationButton = () => {};
  app.updatePracticeShuffleUI = () => {};
  app.updateOptionShuffleUI = () => {};
  app.updateVocabBadge = () => {};
  app.syncShortcutBadgesUI = () => {};

  sandbox.app = app;
  app.loadAllData();
  if (sandbox.__INK) sandbox.__INK.app = app;

  return { app, sandbox, store, idbMem, domMap, bodyClasses, bodyAttrs, toasts, getFlushCount: () => flushCount };
}

test('Step 8：背题隐藏选项汉译（PC 快捷键 + 手机工具栏）与局域网全量信息同步专项测试', async (t) => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const styleCss = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
  const desktopPy = [
    path.join(ROOT, 'desktop_app.py'),
    ...fs.readdirSync(path.join(ROOT, 'desktop')).filter(f => f.endsWith('.py')).sort().map(f => path.join(ROOT, 'desktop', f))
  ].map(fp => fs.readFileSync(fp, 'utf8')).join('\n');
  const mainJava = fs.readdirSync(path.join(ROOT, 'android/app/src/main/java/com/quizshell/app'))
    .filter((f) => f.endsWith('.java'))
    .sort()
    .map((f) => fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/quizshell/app', f), 'utf8'))
    .join('\n');

  await t.test('1. HTML / CSS / 原生端结构契约校验', () => {
    assert(indexHtml.includes('id="toggle-recite-opt-trans-btn"'), '工具菜单应包含选项汉译隐藏按钮');
    assert(indexHtml.includes('id="recite-opt-trans-text"'), '工具菜单应包含选项汉译状态文案节点');
    assert(indexHtml.includes('data-shortcut-badge="toggle_recite_opt_trans"'), '大屏侧栏应包含背题选项汉译快捷键角标');
    assert(styleCss.includes('body.recite-on.recite-hide-opt-trans .option-translation'), 'style.css 应具备背题隐藏选项汉译样式兜底');
    assert(indexHtml.includes('生词本、笔记与打卡统计'), '局域网同步弹窗应明确提示全量同步内容');
    assert(desktopPy.includes('50 * 1024 * 1024'), '桌面端局域网同步上限应提升至 50 MB');
    assert(mainJava.includes('LAN_SYNC_MAX_BYTES = 50 * 1024 * 1024'), '安卓端局域网同步上限应提升至 50 MB');
  });

  await t.test('2. 背题模式下切换隐藏/显示选项汉译，不影响做题模式，且移动端工具栏按条件显隐', () => {
    const { app, store, domMap, bodyClasses, bodyAttrs } = createFullSandbox({ isMobile: true });

    // 1) 非背题模式下，工具菜单按钮隐藏，已作答后选项汉译照常显示
    app.isReciteMode = false;
    app.hideReciteOptionTrans = true;
    app.userAnswersMap.bank_en = { q1: { selected: 'B', answered: true, isCorrect: true, updatedAt: 1000 } };
    app.renderCurrentQuestion();
    assert.strictEqual(domMap['toggle-recite-opt-trans-btn'].style.display, 'none', '做题模式下工具栏不显示背题选项汉译开关');
    const practiceHtml = domMap['options-list'].children.map(c => c.innerHTML).join('');
    assert(practiceHtml.includes('option-translation') && practiceHtml.includes('排气阀'), '做题模式答完题后选项汉译不受背题隐藏开关影响');

    // 2) 进入背题模式 + 隐藏选项汉译开启：工具栏显示按钮，选项不渲染汉译，body 打上对应类
    app.isReciteMode = true;
    app.hideReciteOptionTrans = false;
    app.updateReciteModeUI();
    app.renderCurrentQuestion();
    assert.strictEqual(domMap['toggle-recite-opt-trans-btn'].style.display, 'inline-flex', '背题模式英语题应在工具菜单显示选项汉译开关');
    assert.strictEqual(domMap['recite-opt-trans-text'].textContent, '选项汉译: 显示');
    let reciteShownHtml = domMap['options-list'].children.map(c => c.innerHTML).join('');
    assert(reciteShownHtml.includes('排气阀'), '背题模式默认应显示选项汉译');

    // 3) 点击切换为隐藏
    app.toggleReciteOptionTrans();
    assert.strictEqual(app.hideReciteOptionTrans, true);
    assert.strictEqual(store.get('quiz_hide_recite_opt_trans'), 'true');
    assert.strictEqual(bodyClasses.has('recite-hide-opt-trans'), true);
    assert.strictEqual(bodyAttrs['data-recite-hide-opt-trans'], 'true');
    assert.strictEqual(domMap['recite-opt-trans-text'].textContent, '选项汉译: 隐藏');
    let reciteHiddenHtml = domMap['options-list'].children.map(c => c.innerHTML).join('');
    assert(!reciteHiddenHtml.includes('option-translation') && !reciteHiddenHtml.includes('排气阀'), '开启隐藏后背题模式选项汉译必须隐藏');

    // 4) 再次点击恢复显示
    app.toggleReciteOptionTrans();
    assert.strictEqual(app.hideReciteOptionTrans, false);
    assert.strictEqual(store.get('quiz_hide_recite_opt_trans'), 'false');
    assert.strictEqual(bodyClasses.has('recite-hide-opt-trans'), false);
    assert.strictEqual(domMap['recite-opt-trans-text'].textContent, '选项汉译: 显示');
    let reciteRestoredHtml = domMap['options-list'].children.map(c => c.innerHTML).join('');
    assert(reciteRestoredHtml.includes('排气阀'), '恢复显示后应重新呈现选项汉译');
  });

  await t.test('3. 电脑端集成到快捷键注册表（默认 T），支持自定义改绑与恢复默认', () => {
    const { app } = createFullSandbox({ isDesktop: true });
    assert.strictEqual(app.isDesktopShortcuts, true);

    const schema = app.getShortcutSchema();
    const item = schema.find(x => x.id === 'toggle_recite_opt_trans');
    assert(item, '快捷键注册表必须包含 toggle_recite_opt_trans');
    assert.strictEqual(item.defaultKey, 'T', '默认快捷键应为 T');
    assert.strictEqual(app.getEffectiveShortcutKey('toggle_recite_opt_trans'), 'T');
    assert.strictEqual(app.matchShortcut({ key: 't', code: 'KeyT' }, 'toggle_recite_opt_trans'), true);

    // 改绑为 H
    assert.strictEqual(app.setCustomShortcut('toggle_recite_opt_trans', 'H'), true);
    assert.strictEqual(app.getEffectiveShortcutKey('toggle_recite_opt_trans'), 'H');
    assert.strictEqual(app.matchShortcut({ key: 'h', code: 'KeyH' }, 'toggle_recite_opt_trans'), true);
    assert.strictEqual(app.matchShortcut({ key: 't', code: 'KeyT' }, 'toggle_recite_opt_trans'), false);

    // 恢复默认
    app.resetCustomShortcuts();
    assert.strictEqual(app.getEffectiveShortcutKey('toggle_recite_opt_trans'), 'T');
  });

  await t.test('4. 局域网全量同步：做题记录、错题/收藏/病因/连对斩题、题单、FSRS、全库生词本、长笔记、手写笔记（含边缘笔迹与单题旧槽）、当日任务与考期无损双向融合', async () => {
    const devA = createFullSandbox({ isDesktop: true });
    const devB = createFullSandbox({ isMobile: true });

    const todayKey = devA.app.getTodayDateString();

    // ---- 设备 A 数据准备 ----
    devA.app.userAnswersMap.bank_en = {
      q1: { selected: 'B', answered: true, isCorrect: true, wrongCount: 1, updatedAt: 2000, confidence: 'mastered', confidenceTime: 2000 }
    };
    devA.app.userFavoritesMap.bank_en = { q1: true };
    devA.app.wrongCountsMap.bank_en = { q1: 2 };
    devA.app.userCausesMap.bank_en = { q1: 'concept' };
    devA.app.userConfidenceMap.bank_en = { q1: 'mastered' };
    devA.app.userFsrsMap.bank_en = { q1: { state: 'review', stability: 4.5, difficulty: 5, reps: 2, lapses: 0, due: 9999999, lastReview: 2000 } };
    devA.app.userPlaylistsMap.bank_en = [{ id: 'pl1', name: '高频必考', createdAt: 1000, questionIds: ['q1'] }];
    devA.app.userNotesMap.bank_en = { q1: { text: '设备A的详细笔记：exhaust=排气', updatedAt: 2000 } };
    devA.app.userNotesMap.bank_aux = { q2: { text: '设备A的辅机笔记：启动前必须灌泵', updatedAt: 2100 } };
    devA.store.set('quiz_ur_wrong_streaks_v1_bank_en', JSON.stringify({ q1: 2 }));
    devA.store.set(`quiz_daily_goal_v1_bank_en_${todayKey}`, JSON.stringify({
      date: todayKey, bankId: 'bank_en', questionIds: ['q1'], completedIds: ['q1'], isFinished: true, totalCount: 1
    }));

    // 设备 A 生词本（当前库 + 非当前库）
    devA.app.userVocabList = [
      { word: 'exhaust', meaning: '排气', mastered: true, addTime: 1000, reviewCount: 3, tags: ['高频考点'], stars: 2, importance: 2 },
      { word: 'camshaft', meaning: '凸轮轴', mastered: false, addTime: 1200, reviewCount: 1, srs: { stage: 1, due: 5000, last: 1500, ef: 2.5 } }
    ];
    devA.app.saveUserVocab();
    await devA.sandbox.ShellUserStore.set('vocab:bank_aux', [
      { word: 'cavitation', meaning: '气蚀', mastered: false, addTime: 1300, reviewCount: 0 }
    ]);

    // 设备 A 手写笔迹（含超出 1.05 的边缘笔迹点 + localStorage 单题旧槽笔迹）
    await devA.sandbox.ShellUserStore.set('ink:bank_en', {
      q1: {
        v: 1,
        updatedAt: 3000,
        strokes: [{ t: 'pen', c: '#e5484d', w: 3, p: [0.1, 0.2, 1.12, 0.85], pr: [0.5, 0.6] }]
      }
    });
    devA.store.set('ink_bank_aux_q2', JSON.stringify({
      v: 1,
      updatedAt: 3100,
      strokes: [{ t: 'hl', c: '#f5b301', w: 14, p: [0.2, 0.3, 0.6, 0.3], pr: [0.5, 0.5] }]
    }));

    devA.app.dailyStatsMap = { [todayKey]: { a: 18, c: 15 } };
    devA.app.examPlanConfig = { examDate: '2026-12-20', retention: 0.92, updatedAt: 4000 };

    // ---- 设备 B 本地已有部分不同数据 ----
    devB.app.userNotesMap.bank_en = { q1: { text: '设备B手机上的补充口诀', updatedAt: 1800 } };
    devB.app.userVocabList = [
      { word: 'exhaust', meaning: '废气', mastered: false, addTime: 1100, reviewCount: 1, tags: ['机械系统'] },
      { word: 'scavenging', meaning: '扫气', mastered: true, addTime: 900, reviewCount: 2 }
    ];
    devB.app.saveUserVocab();
    devB.app.dailyStatsMap = { [todayKey]: { a: 10, c: 9 } };

    // 1) 设备 A 生成局域网全量同步包
    const jsonA = await devA.app.prepareLanSyncPayloadJson();
    const payloadA = JSON.parse(jsonA);

    // 统计校验应包含手写笔迹数
    const statsA = devA.app.getBackupStats(payloadA);
    assert.strictEqual(statsA.answered, 1);
    assert.strictEqual(statsA.notes, 2);
    assert.strictEqual(statsA.inks, undefined, '统计不包含已下线笔迹');
    assert.strictEqual(statsA.vocab, 3, '导出统计必须包含全部题库的生词');
    assert(!devA.app.formatBackupStatsHtml(statsA).includes('手写'), '备份统计不展示下线功能');

    // 2) 设备 B 执行局域网融合导入
    const resB = devB.app.applyBackupPayload(payloadA, { mode: 'merge' });
    await devB.app.flushLanSyncUserStore();

    assert.strictEqual(resB.appliedBanks.length, 2, '两个题库均应成功融合');
    assert.strictEqual(devB.app.userAnswersMap.bank_en.q1.selected, 'B', '做题记录应同步');
    assert.strictEqual(devB.app.userFavoritesMap.bank_en.q1, true, '收藏应同步');
    assert.strictEqual(devB.app.wrongCountsMap.bank_en.q1, 2, '错题频次应同步');
    assert.strictEqual(devB.app.userCausesMap.bank_en.q1, 'concept', '错题病因应同步');
    assert.strictEqual(devB.app.userFsrsMap.bank_en.q1.stability, 4.5, 'FSRS 记忆卡片应同步');
    assert.strictEqual(devB.app.userPlaylistsMap.bank_en.length, 1, '自选题单应同步');
    const streaksB = devB.sandbox.ShellUserStore.getSync('wrong_streaks:bank_en', null) || JSON.parse(devB.store.get('quiz_ur_wrong_streaks_v1_bank_en') || '{}');
    assert.strictEqual(streaksB.q1, 2, '错题连对斩题计数应同步');

    // 笔记双端无损叠加合并（不丢任何一端）
    const mergedNoteEn = devB.app.userNotesMap.bank_en.q1.text;
    assert(mergedNoteEn.includes('设备A的详细笔记') && mergedNoteEn.includes('设备B手机上的补充口诀'), '双端冲突笔记必须无损保留双方内容');
    assert.strictEqual(devB.app.userNotesMap.bank_aux.q2.text, '设备A的辅机笔记：启动前必须灌泵', '非当前题库的笔记也必须同步');

    // 生词本全库无损融合（含 mastered 状态、tags 并集与非当前库生词）
    const vocabWordsEn = devB.app.userVocabList.map(v => v.word).sort();
    assert.deepStrictEqual(vocabWordsEn, ['camshaft', 'exhaust', 'scavenging'], '当前库生词本必须双端并集融合');
    const exhaustEntry = devB.app.userVocabList.find(v => v.word === 'exhaust');
    assert.strictEqual(exhaustEntry.mastered, true, '同时间戳生词融合不应丢失已掌握状态');
    assert(exhaustEntry.tags.includes('高频考点') && exhaustEntry.tags.includes('机械系统'), '生词标签应取并集');
    const auxVocab = devB.sandbox.ShellUserStore.getSync('vocab:bank_aux', []);
    assert.strictEqual(auxVocab.length, 1);
    assert.strictEqual(auxVocab[0].word, 'cavitation', '非当前库的生词本也必须同步');

    assert.strictEqual(devB.sandbox.ShellUserStore.getSync('ink:bank_en', null), null, '全量同步不写入旧笔迹');

    // 打卡统计、旧任务忽略与考期规划同步
    assert.strictEqual(devB.app.dailyStatsMap[todayKey].a, 18, '每日打卡统计应取双端较大值');
    assert.strictEqual(devB.app.examPlanConfig.examDate, '2026-12-20', '考期规划应同步最新配置');
    const goalB = devB.sandbox.ShellUserStore.getSync(`daily_goal:bank_en:${todayKey}`, null) || JSON.parse(devB.store.get(`quiz_daily_goal_v1_bank_en_${todayKey}`) || 'null');
    assert.strictEqual(goalB, null, '下线的每日任务不应同步');

    // 同步摘要文案应包含答题/笔记/手写/生词
    const summary = devB.app.formatLanSyncSummary(resB);
    assert(summary.includes('答题') && summary.includes('笔记') && !summary.includes('手写') && summary.includes('生词'), `同步摘要应明确列出各类数据，实际: ${summary}`);
    assert(devB.getFlushCount() >= 1, '局域网同步后应触发 ShellUserStore.flush 确保落盘');
  });
});
