// tests/desktop_layout_and_translation_slider.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/**
 * 构造轻量沙箱环境验证电脑端三模式布局与题目汉译第四个滑动变阻器。
 * @param {{userAgent?: string, isDesktop?: boolean, isAndroid?: boolean, isTablet?: boolean}} env
 */
function createLayoutSandbox(env = {}) {
  const store = new Map();
  const rootVars = {};
  const bodyAttrs = {};
  const bodyClasses = new Set(env.isTablet ? ['is-tablet-edition'] : []);
  const toasts = [];
  const segBtns = ['full', 'split-analysis', 'split-options', 'portrait'].map(opt => {
    const classes = new Set();
    return {
      dataset: { desktopLayoutOpt: opt },
      classList: {
        toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c)
      },
      setAttribute() {},
      addEventListener() {}
    };
  });

  const makeEl = (id) => ({
    id,
    value: '',
    textContent: '',
    title: '',
    dataset: {},
    style: { setProperty(k, v) { this[k] = v; } },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    querySelectorAll: (sel) => (id === 'settings-desktop-layout-seg' && sel === '[data-desktop-layout-opt]' ? segBtns : []),
    addEventListener() {}
  });

  const mockDomMap = {};
  [
    'font-slider-question', 'font-slider-option', 'font-slider-analysis', 'font-slider-translation',
    'font-val-question', 'font-val-option', 'font-val-analysis', 'font-val-translation',
    'font-scale-text', 'desktop-layout-btn', 'desktop-layout-btn-text', 'settings-desktop-layout-seg'
  ].forEach(id => {
    mockDomMap[id] = makeEl(id);
  });

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    Math,
    JSON,
    Date,
    Object,
    Array,
    Set,
    Map,
    RegExp,
    Error,
    Promise,
    parseFloat,
    parseInt,
    isNaN,
    Number,
    String,
    Boolean,
    navigator: {
      userAgent: env.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0'
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); }
    },
    document: {
      readyState: 'loading',
      documentElement: {
        style: { setProperty(k, v) { rootVars[k] = v; } }
      },
      body: {
        classList: {
          contains: (c) => bodyClasses.has(c),
          add: (c) => bodyClasses.add(c),
          remove: (c) => bodyClasses.delete(c),
          toggle: (c, f) => (f ? bodyClasses.add(c) : bodyClasses.delete(c))
        },
        setAttribute: (k, v) => { bodyAttrs[k] = v; },
        getAttribute: (k) => bodyAttrs[k] || null,
        removeAttribute: (k) => { delete bodyAttrs[k]; }
      },
      getElementById: (id) => mockDomMap[id] || null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    },
    window: null
  };

  sandbox.window = sandbox;
  sandbox.__SHELL_BOOTSTRAP_MANAGED = true;
  if (env.isDesktop) sandbox.__QUIZSHELL_DESKTOP__ = true;
  if (env.isAndroid) sandbox.AndroidBridge = { vibrate() {} };
  sandbox.addEventListener = () => {};
  sandbox.matchMedia = () => ({ matches: false });

  const appCode = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  vm.runInNewContext(appCode, sandbox, { filename: 'app.js' });

  const app = Object.create(sandbox.QuizApp.prototype);
  app.dom = {};
  app.showToast = (msg) => toasts.push(msg);
  app.fitQuestionFontSize = () => {};

  return { app, store, rootVars, bodyAttrs, mockDomMap, segBtns, toasts };
}

test('电脑端三模式布局与题目汉译第四个滑动变阻器专项测试', async (t) => {
  const rootDir = path.join(__dirname, '..');
  const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const styleCss = fs.readFileSync(path.join(rootDir, 'style.css'), 'utf8');

  await t.test('1. HTML 与 CSS 完整包含三模式布局区块、按钮及第四个滑动变阻器', () => {
    assert(indexHtml.includes('id="desktop-layout-btn"'), '顶栏应包含布局与横竖屏切换按钮');
    assert(indexHtml.includes('id="desktop-layout-menu"'), '顶栏应包含布局与横竖屏弹出菜单');
    assert(indexHtml.includes('id="settings-desktop-layout-group"'), '设置抽屉应包含刷题布局分组');
    assert(indexHtml.includes('data-desktop-layout-opt="full"'), '应包含专注纵向选项');
    assert(indexHtml.includes('data-desktop-layout-opt="split-analysis"'), '应包含左题选右解析选项');
    assert(indexHtml.includes('data-desktop-layout-opt="split-options"'), '应包含左题目右选解选项');
    assert(indexHtml.includes('data-desktop-layout-opt="portrait"'), '应包含竖屏样式选项');
    assert(indexHtml.includes('class="dl-workspace"'), '主体应包含 .dl-workspace 布局容器');
    assert(indexHtml.includes('class="dl-pane-stem"') && indexHtml.includes('class="dl-pane-options"') && indexHtml.includes('class="dl-pane-analysis"'), '应包含三块语义窗格');
    assert(indexHtml.includes('id="font-slider-translation"'), '设置抽屉应包含第四个滑动变阻器 font-slider-translation');
    assert(indexHtml.includes('data-font-target="translation"'), '第四个滑块应绑定 translation 目标');

    assert(/--translation-font-scale:\s*1\.15\s*[;}]/.test(styleCss), 'CSS 根变量应声明 --translation-font-scale');
    assert(/var\(--translation-font-scale,\s*1\.15\)/.test(styleCss), '题目汉译样式应绑定 --translation-font-scale');
    assert(styleCss.includes('body[data-desktop-layout="full"]'), 'CSS 应包含专注纵向布局规则');
    assert(styleCss.includes('body[data-desktop-layout="split-analysis"]'), 'CSS 应包含左题选右解析布局规则');
    assert(styleCss.includes('body[data-desktop-layout="split-options"]'), 'CSS 应包含左题目右选解布局规则');
    assert(styleCss.includes('body[data-desktop-layout="portrait"]'), 'CSS 应包含竖屏样式规则');
    assert(styleCss.includes('body:not([data-wide-layout="true"]):not([data-desktop-shortcuts="true"]) #desktop-layout-btn'), '非宽屏手机端应隐藏顶部布局按钮');
  });

  await t.test('2. 第四个滑动变阻器（题目汉译）支持独立调节、预设同步与持久化', () => {
    const { app, store, rootVars, mockDomMap } = createLayoutSandbox({ isDesktop: true });
    app.fontScales = app.loadFontScales();
    assert.strictEqual(app.fontScales.translation, 1.15);

    app.setSingleFontScale('translation', 1.75, true);
    assert.strictEqual(rootVars['--translation-font-scale'], '1.75');
    assert.strictEqual(rootVars['--question-font-scale'], '1.15');
    assert.strictEqual(mockDomMap['font-val-translation'].textContent, '175%');
    assert.strictEqual(store.get('quiz_font_scale_translation'), '1.75');
    assert(mockDomMap['font-scale-text'].textContent.includes('175%'), '顶部字号摘要应反映独立汉译字号');

    app.setContentFontScale(1.55, true);
    assert.strictEqual(rootVars['--translation-font-scale'], '1.55');
    assert.strictEqual(app.fontScales.translation, 1.55);
  });

  await t.test('3. 电脑端三模式布局支持默认专注、循环切换、直接设置与持久化', () => {
    const { app, store, rootVars, bodyAttrs, mockDomMap, segBtns, toasts } = createLayoutSandbox({ isDesktop: true });
    app.initDesktopLayoutUI();
    assert.strictEqual(bodyAttrs['data-desktop-layout'], 'full', '电脑端默认应使用已有的 full 布局键');
    assert.strictEqual(mockDomMap['desktop-layout-btn-text'].textContent, '专注');
    assert.strictEqual(segBtns[0].classList.contains('active'), true);

    const next1 = app.cycleDesktopLayout();
    assert.strictEqual(next1, 'split-analysis');
    assert.strictEqual(bodyAttrs['data-desktop-layout'], 'split-analysis');
    assert.strictEqual(mockDomMap['desktop-layout-btn-text'].textContent, '左题右解');
    assert.strictEqual(segBtns[1].classList.contains('active'), true);
    assert.strictEqual(store.get('quiz_desktop_layout'), 'split-analysis');
    assert.strictEqual(rootVars['--dl-left-width'], '53.5fr');
    store.set('quiz_desktop_width_split-analysis', String(app.syncDesktopSplitWidth(68)));

    const next2 = app.cycleDesktopLayout();
    assert.strictEqual(next2, 'split-options');
    assert.strictEqual(bodyAttrs['data-desktop-layout'], 'split-options');
    assert.strictEqual(mockDomMap['desktop-layout-btn-text'].textContent, '左题右选');
    assert.strictEqual(segBtns[2].classList.contains('active'), true);
    assert.strictEqual(rootVars['--dl-left-width'], '46.5fr');
    assert.strictEqual(app.syncDesktopSplitWidth(91), 60);

    const next3 = app.cycleDesktopLayout();
    assert.strictEqual(next3, 'portrait');
    assert.strictEqual(bodyAttrs['data-desktop-layout'], 'portrait');
    assert.strictEqual(mockDomMap['desktop-layout-btn-text'].textContent, '竖屏');
    assert.strictEqual(segBtns[3].classList.contains('active'), true);

    const next4 = app.cycleDesktopLayout();
    assert.strictEqual(next4, 'full');
    assert.strictEqual(bodyAttrs['data-desktop-layout'], 'full');
    assert(toasts.length >= 4, '每次切换应给出明确提示');
    app.setDesktopLayout('split-analysis', false);
    assert.strictEqual(rootVars['--dl-left-width'], '60fr');
    assert.strictEqual(rootVars['--dl-right-width'], '40fr');
  });

  await t.test('4. 平板端与电脑端一致激活布局并联动横竖屏，手机端不激活', () => {
    const phone = createLayoutSandbox({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36'
    });
    phone.app.initDesktopLayoutUI();
    assert.strictEqual(phone.bodyAttrs['data-desktop-layout'], undefined);
    assert.strictEqual(phone.app.setDesktopLayout('split-analysis', false), false);

    const tablet = createLayoutSandbox({ isTablet: true });
    const oriented = [];
    tablet.app.currentOrientation = 'landscape';
    tablet.app.applyOrientation = (mode) => { oriented.push(mode); tablet.app.currentOrientation = mode; };
    tablet.app.initDesktopLayoutUI();
    assert.strictEqual(tablet.bodyAttrs['data-wide-layout'], 'true');
    assert.strictEqual(tablet.bodyAttrs['data-desktop-layout'], 'full');
    assert.strictEqual(tablet.app.cycleDesktopLayout(), 'split-analysis');
    assert.strictEqual(tablet.app.setDesktopLayout('portrait', false), true);
    assert.strictEqual(tablet.bodyAttrs['data-desktop-layout'], 'portrait');
    assert.strictEqual(oriented[oriented.length - 1], 'portrait');
    assert.strictEqual(tablet.app.setDesktopLayout('split-options', false), true);
    assert.strictEqual(oriented[oriented.length - 1], 'landscape');
  });

  await t.test('5. 英文孪生题词级索引剪枝、英语左上角按钮默认收敛与鸿蒙/Android 折射降级', () => {
    const { app, store } = createLayoutSandbox({ isTablet: true });
    const e1 = app._buildTwinEntry({ id: '1', question: 'Which valve controls the cooling fresh water temperature in the main engine?' });
    const e2 = app._buildTwinEntry({ id: '2', question: 'When operating an auxiliary boiler, how should burner flame failure be handled?' });
    assert(e1.charSet && e2.charSet, '英文题干应构建词级集合');
    let overlap = 0;
    e1.charSet.forEach(w => { if (e2.charSet.has(w)) overlap++; });
    const ratio = overlap / Math.max(e1.charSize, e2.charSize);
    assert(ratio < 0.2, `无关英文题词级重合度应显著低于字符级阈值，实际为 ${ratio}`);

    // 验证 #lesson-bar 默认不渲染冗余按钮，仅显式开启 quiz_lesson_bar=on 时渲染
    let cassetteRendered = 0;
    app._tool = (id) => (id === 'lesson-bar' ? { replaceChildren() {}, appendChild() {} } : null);
    app.dom = { questionTitle: {}, optionsList: { querySelectorAll: () => [], classList: { remove() {}, toggle() {} } }, submitBtnWrap: { classList: { remove() {}, toggle() {} } } };
    app.objectiveQuestion = () => true;
    app.getCurrentBank = () => ({ id: 'en', isEnglish: true, name: '轮机英语' });
    app.studyElement = () => ({ setAttribute() {}, add() {}, className: '' });
    app.renderLessonCassette = () => { cassetteRendered++; };
    app._practiceContext = { q: { id: 'q1', question: 'The diesel engine runs normally.', options: [{ key: 'A', text: 'OK' }], translation: '柴油机正常运转。' }, lesson: { mode: 'solo', plays: 0, level: 0, translated: false, read: false } };
    app.renderLesson(app._practiceContext.q, true);
    assert.strictEqual(cassetteRendered, 0, '默认情况下不应在英语题库左上角渲染冗余磁带模式条');
    store.set('quiz_lesson_bar', 'on');
    app.renderLesson(app._practiceContext.q, true);
    assert.strictEqual(cassetteRendered, 1, '用户显式开启 quiz_lesson_bar=on 后应正常渲染');

    // 验证 ui_refine.js 在 Android/HarmonyOS 下禁用 SVG 折射
    const refineSrc = fs.readFileSync(path.join(rootDir, 'src/ui_refine/45_liquid_glass_engine.js'), 'utf8');
    assert(refineSrc.includes('/Android|HarmonyOS|OpenHarmony/i.test(ua)'), '应显式识别 Android/HarmonyOS 并回落纯 CSS 渲染');
  });

  await t.test('6. 鸿蒙/移动端全方位流畅度优化契约（首屏分级、末尾降级样式、精准观察器、防抖写盘、按需触控）', () => {
    const uiRefineCss = fs.readFileSync(path.join(rootDir, 'ui_refine.css'), 'utf8');
    assert(indexHtml.includes("document.documentElement.setAttribute('data-perf-tier', 'mobile')"), 'index.html 首屏应提前写入 data-perf-tier=mobile');
    const perfIdx = uiRefineCss.lastIndexOf('html[data-perf-tier="mobile"]');
    const v4Idx = uiRefineCss.indexOf('.v4-ai-trace .v4-trace-content');
    assert(perfIdx > v4Idx && v4Idx > 0, '移动端降级样式必须位于 ui_refine.css 末尾以防被 200/260 分片覆盖');

    const preludeSrc = fs.readFileSync(path.join(rootDir, 'src/app/00_prelude_eventbus.js'), 'utf8');
    assert(!preludeSrc.includes("subtree: true,\n        attributes: true"), 'OverlayStack 不得对 document.body 挂载全子树属性监听');
    assert(preludeSrc.includes('observeEntryNode(entry)'), 'OverlayStack 应仅对已注册浮层节点挂载监听');

    const selSrc = fs.readFileSync(path.join(rootDir, 'src/app/45_selection_dictionary.js'), 'utf8');
    assert(selSrc.includes('_syncSelectionTapListener'), '划词点哪查哪应仅在选区激活时按需挂载非 passive touchend');

    // 验证 saveLearningBook({ defer: true }) 走防抖调度，flushAllPendingSaves 立即落盘
    const { app } = createLayoutSandbox({ isTablet: true });
    let flushed = 0;
    app._books = new Map([['b1', { history: {}, deleted: {}, clearedAt: 0, prefs: {} }]]);
    app.banks = [{ id: 'b1' }];
    app.flushSaveLearningBook = () => { flushed++; return true; };
    app.flushSaveBankAnswers = () => {};
    app.flushSaveBankFavorites = () => {};
    app.flushSaveBankWrongCounts = () => {};
    app.flushSaveBankNotes = () => {};
    app.flushSaveBankCauses = () => {};
    app.flushSaveBankPlaylists = () => {};
    app.flushSaveBankFsrs = () => {};
    app.flushLastState = () => {};
    app.flushSaveDailyStats = () => {};
    app.saveLearningBook('b1', { defer: true });
    assert.strictEqual(flushed, 0, 'defer:true 时不应在当前帧同步写盘');
    app.flushAllPendingSaves();
    assert.strictEqual(flushed, 1, 'flushAllPendingSaves 必须刷出挂起的 learningBook');
  });

  await t.test('7. 第二轮流畅度修复契约（鸿蒙触控平板识别、passive 滑屏、单层轻动效、无回流、增量进度、去毛玻璃）', () => {
    assert(indexHtml.includes('HMSCore|HuaweiBrowser'), 'index.html 应覆盖华为 HMSCore/HuaweiBrowser UA');
    assert(indexHtml.includes('maxTouchPoints > 1') && indexHtml.includes("['reduced','off'].includes(ml) ? ml : 'full'"), 'index.html 应兜底触控平板桌面 UA 且默认保留 full 动效档位');

    const swipeSrc = fs.readFileSync(path.join(rootDir, 'src/app/21_swipe.js'), 'utf8');
    assert(swipeSrc.includes('isMobilePerf') && swipeSrc.includes("addEventListener('touchmove', onTouchMove, { passive: true })"), '21_swipe.js 移动端应启用 passive touchmove 以解锁合成线程垂直滚动');

    const navSrc = fs.readFileSync(path.join(rootDir, 'src/app/22_practice_navigation.js'), 'utf8');
    assert(navSrc.includes('isMobilePerf') && navSrc.includes('duration: isMobilePerf ? 150 : 190'), '22_practice_navigation.js 移动端应保留单层轻量 150ms 切题滑入');

    const bootSrc = fs.readFileSync(path.join(rootDir, 'src/ui_refine/50_settings_and_boot.js'), 'utf8');
    const transBlock = bootSrc.slice(bootSrc.indexOf('function triggerAbyssQuestionTransition('), bootSrc.indexOf('function detectPerfTier('));
    assert(transBlock.includes("dataset?.perfTier === 'mobile'"), 'triggerAbyssQuestionTransition 在移动端应跳过以防叠加两套切题动画');

    const enhSrc = fs.readFileSync(path.join(rootDir, 'src/ui_refine/10_practice_enhancements.js'), 'utf8');
    const streakBlock = enhSrc.slice(enhSrc.indexOf('function loadWrongStreaks('), enhSrc.indexOf('function saveWrongStreaks('));
    assert(!streakBlock.includes('JSON.stringify(map)'), 'loadWrongStreaks 走 bridge 时不得每题 JSON.stringify');

    const uiRefineCss = fs.readFileSync(path.join(rootDir, 'ui_refine.css'), 'utf8');
    const tailCss = uiRefineCss.slice(uiRefineCss.lastIndexOf('html[data-perf-tier="mobile"] #practice-main #card-container #options-list .option-item'));
    assert(tailCss.includes('#sheet-fullscreen-overlay .sheet-fullscreen-header') &&
      tailCss.includes('#bank-drawer-overlay .drawer-header') &&
      tailCss.includes('#stats-screen .stats-header') &&
      tailCss.includes('#ai-screen .ai-header'), '移动端末尾性能块应关闭答题卡/题库抽屉/统计页/AI 页头部毛玻璃');

    // 验证 updateCompactProgress 增量 delta 路径与全量扫描结果一致
    const { app } = createLayoutSandbox({ isTablet: true });
    app.currentList = [{ id: 'q1' }, { id: 'q2' }, { id: 'q3' }, { id: 'q4' }];
    app.dom.compactProgressText = { innerHTML: '' };
    app.dom.compactProgressBar = { style: { width: '' } };
    const answers = { q1: { answered: true, isCorrect: true }, q2: { answered: true, isCorrect: false } };
    app.getCurrentBankAnswers = () => answers;
    app.updateCompactProgress();
    assert.strictEqual(app.dom.compactProgressBar.style.width, '50%');
    assert(app.dom.compactProgressText.innerHTML.includes('已答 <b>2</b>/4') && app.dom.compactProgressText.innerHTML.includes('<b>50%</b>'));
    // 增量新增答对 q3：即使 getCurrentBankAnswers 返回空也不全量重扫
    app.getCurrentBankAnswers = () => ({});
    app.updateCompactProgress({ delta: { previous: undefined, current: { answered: true, isCorrect: true } } });
    assert.strictEqual(app.dom.compactProgressBar.style.width, '75%');
    assert(app.dom.compactProgressText.innerHTML.includes('已答 <b>3</b>/4') && app.dom.compactProgressText.innerHTML.includes('<b>67%</b>'));
    // 增量修改 q2 错->对
    app.updateCompactProgress({ delta: { previous: { answered: true, isCorrect: false }, current: { answered: true, isCorrect: true } } });
    assert.strictEqual(app.dom.compactProgressBar.style.width, '75%');
    assert(app.dom.compactProgressText.innerHTML.includes('已答 <b>3</b>/4') && app.dom.compactProgressText.innerHTML.includes('<b>100%</b>'));
  });
});
