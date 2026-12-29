// tests/step7_font_rheostat_and_desktop_shortcuts.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/**
 * 构造轻量级浏览器沙箱并加载 app.js，用于真实运行 QuizApp 字号与快捷键核心方法。
 * @param {{userAgent?: string, isDesktop?: boolean, isAndroid?: boolean, isTablet?: boolean}} env
 */
function createAppSandbox(env = {}) {
  const store = new Map();
  const rootVars = {};
  const bodyAttrs = {};
  const bodyClasses = new Set(env.isTablet ? ['is-tablet-edition'] : []);
  const toasts = [];

  const mockDomMap = {};
  const makeEl = (id) => ({
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    title: '',
    dataset: {},
    style: {
      setProperty(k, v) { this[k] = v; },
      fontSize: ''
    },
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() { return false; }
    },
    querySelector() { return null; },
    addEventListener() {}
  });

  ['font-slider-question', 'font-slider-option', 'font-slider-analysis', 'font-slider-translation',
   'font-val-question', 'font-val-option', 'font-val-analysis', 'font-val-translation',
   'font-scale-text', 'keyboard-shortcuts-grid'].forEach(id => {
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
      userAgent: env.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0'
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); }
    },
    document: {
      readyState: 'loading',
      documentElement: {
        style: {
          setProperty(k, v) { rootVars[k] = v; }
        }
      },
      body: {
        classList: {
          contains: (c) => bodyClasses.has(c),
          add: (c) => bodyClasses.add(c),
          remove: (c) => bodyClasses.delete(c),
          toggle: (c, f) => (f ? bodyClasses.add(c) : bodyClasses.delete(c))
        },
        setAttribute: (k, v) => { bodyAttrs[k] = v; },
        getAttribute: (k) => bodyAttrs[k] || null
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
  app.escapeHtml = (s) => String(s || '');
  app.fitQuestionFontSize = () => {};
  app.syncShortcutBadgesUI = () => {};

  return { app, store, rootVars, mockDomMap, toasts };
}

test('Step 7：三段独立滑动变阻器字号调节 & 电脑端专属自定义快捷键专项测试', async (t) => {
  const rootDir = path.join(__dirname, '..');
  const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const styleCss = fs.readFileSync(path.join(rootDir, 'style.css'), 'utf8');

  await t.test('1. HTML 与 CSS 具备四个独立滑动变阻器（题目 / 选项 / 解析 / 题目汉译）与电脑端专属门禁样式', () => {
    assert(indexHtml.includes('id="font-slider-question"'), '必须包含题目字号滑动变阻器');
    assert(indexHtml.includes('id="font-slider-option"'), '必须包含选项字号滑动变阻器');
    assert(indexHtml.includes('id="font-slider-analysis"'), '必须包含解析字号滑动变阻器');
    assert(indexHtml.includes('id="font-slider-translation"'), '必须包含题目汉译字号滑动变阻器');
    assert(indexHtml.includes('id="settings-shortcuts-group"'), '设置抽屉必须包含电脑端快捷键设置分组');
    assert(indexHtml.includes('id="keyboard-reset-defaults-btn"'), '快捷键弹窗必须包含恢复默认按钮');
    assert(/--question-font-scale:\s*1\.15\s*[;}]/.test(styleCss), 'style.css 必须声明 --question-font-scale');
    assert(/--option-font-scale:\s*1\.15\s*[;}]/.test(styleCss), 'style.css 必须声明 --option-font-scale');
    assert(/--analysis-font-scale:\s*1\.15\s*[;}]/.test(styleCss), 'style.css 必须声明 --analysis-font-scale');
    assert(/--translation-font-scale:\s*1\.15\s*[;}]/.test(styleCss), 'style.css 必须声明 --translation-font-scale');
    assert(styleCss.includes('body:not([data-desktop-shortcuts="true"]) .desktop-only-group'), '非电脑端必须隐藏电脑端专属快捷键入口');
  });

  await t.test('2. 四路字号独立调节互不干扰，且支持持久化与旧存储向后兼容', () => {
    const { app, store, rootVars, mockDomMap } = createAppSandbox({ isDesktop: true });
    // 模拟旧版用户曾设为 1.55
    store.set('quiz_content_font_scale', '1.55');
    app.fontScales = app.loadFontScales();
    assert.deepStrictEqual({ ...app.fontScales }, { question: 1.55, option: 1.55, analysis: 1.55, translation: 1.55 });

    // 分别独立拖动四个滑动变阻器
    app.setSingleFontScale('question', 1.80, true);
    app.setSingleFontScale('option', 1.25, true);
    app.setSingleFontScale('analysis', 0.90, true);
    app.setSingleFontScale('translation', 1.65, true);

    assert.strictEqual(rootVars['--question-font-scale'], '1.8');
    assert.strictEqual(rootVars['--option-font-scale'], '1.25');
    assert.strictEqual(rootVars['--analysis-font-scale'], '0.9');
    assert.strictEqual(rootVars['--translation-font-scale'], '1.65');
    assert.strictEqual(mockDomMap['font-val-question'].textContent, '180%');
    assert.strictEqual(mockDomMap['font-val-option'].textContent, '125%');
    assert.strictEqual(mockDomMap['font-val-analysis'].textContent, '90%');
    assert.strictEqual(mockDomMap['font-val-translation'].textContent, '165%');
    assert.strictEqual(store.get('quiz_font_scale_question'), '1.8');
    assert.strictEqual(store.get('quiz_font_scale_option'), '1.25');
    assert.strictEqual(store.get('quiz_font_scale_analysis'), '0.9');
    assert.strictEqual(store.get('quiz_font_scale_translation'), '1.65');

    // 重新加载应精准还原四路独立值
    const reloaded = app.loadFontScales();
    assert.deepStrictEqual({ ...reloaded }, { question: 1.8, option: 1.25, analysis: 0.9, translation: 1.65 });

    // 恢复默认（115%）
    app.setContentFontScale(1.15, true);
    assert.deepStrictEqual({ ...app.fontScales }, { question: 1.15, option: 1.15, analysis: 1.15, translation: 1.15 });
  });

  await t.test('3. 自定义快捷键严格仅针对电脑端启用（手机与平板端一律禁用自定义）', () => {
    const pc = createAppSandbox({ isDesktop: true });
    assert.strictEqual(pc.app.isDesktopShortcutEnv(), true, 'Windows 桌面壳必须判定为电脑端');

    const browserPc = createAppSandbox({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0'
    });
    assert.strictEqual(browserPc.app.isDesktopShortcutEnv(), true, 'PC 浏览器必须判定为电脑端');

    const androidApp = createAppSandbox({ isAndroid: true });
    assert.strictEqual(androidApp.app.isDesktopShortcutEnv(), false, 'Android 原生壳不得启用自定义快捷键');

    const tablet = createAppSandbox({ isTablet: true });
    assert.strictEqual(tablet.app.isDesktopShortcutEnv(), false, '平板版不得启用自定义快捷键');

    const phone = createAppSandbox({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36'
    });
    assert.strictEqual(phone.app.isDesktopShortcutEnv(), false, '手机端浏览器不得启用自定义快捷键');

    phone.app.isDesktopShortcuts = false;
    phone.app.customShortcuts = phone.app.loadCustomShortcuts();
    assert.strictEqual(phone.app.setCustomShortcut('nav_next', 'K'), false, '手机端调用改绑必须直接拒绝');
  });

  await t.test('4. 电脑端快捷键录制改绑、冲突自动互换、禁止系统键与恢复默认', () => {
    const { app, store, toasts } = createAppSandbox({ isDesktop: true });
    app.isDesktopShortcuts = true;
    app.customShortcuts = app.loadCustomShortcuts();

    // 禁止覆盖系统保留键
    assert.strictEqual(app.setCustomShortcut('nav_next', 'Escape'), false);
    assert.strictEqual(app.setCustomShortcut('nav_next', 'Ctrl+C'), false);
    assert.strictEqual(app.setCustomShortcut('nav_next', 'F12'), false);

    // 正常改绑为空闲键 J
    assert.strictEqual(app.setCustomShortcut('nav_next', 'J'), true);
    assert.strictEqual(app.getEffectiveShortcutKey('nav_next'), 'J');
    assert.strictEqual(app.matchShortcut({ key: 'j', code: 'KeyJ' }, 'nav_next'), true);
    assert.strictEqual(app.matchShortcut({ key: 'ArrowRight', code: 'ArrowRight' }, 'nav_next'), false);

    // 冲突自动互换：把 nav_prev (ArrowLeft) 绑定成已由 opt_a 占用的 A
    assert.strictEqual(app.setCustomShortcut('nav_prev', 'A'), true);
    assert.strictEqual(app.getEffectiveShortcutKey('nav_prev'), 'A');
    assert.strictEqual(app.getEffectiveShortcutKey('opt_a'), 'ArrowLeft');
    assert(toasts.some(m => m.includes('互换')), '冲突时应提示已自动互换键位');

    // 持久化校验
    assert(store.get('quiz_custom_shortcuts_v1').includes('"nav_next":"J"'));

    // 恢复默认校验
    app.resetCustomShortcuts();
    assert.strictEqual(app.getEffectiveShortcutKey('nav_next'), 'ArrowRight');
    assert.strictEqual(app.getEffectiveShortcutKey('nav_prev'), 'ArrowLeft');
    assert.strictEqual(app.getEffectiveShortcutKey('opt_a'), 'A');
  });
});
