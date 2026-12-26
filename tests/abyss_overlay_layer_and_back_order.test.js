// tests/abyss_overlay_layer_and_back_order.test.js
// 备考中心大厅 (#abyss-home-view) 层级、返回键消费顺序与弹窗守卫专项回归测试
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

function makeMockElement(id = '', tag = 'div') {
  const classes = new Set();
  const attrs = {};
  const listeners = {};
  return {
    id,
    tagName: tag.toUpperCase(),
    value: '',
    textContent: '',
    innerHTML: '',
    style: { display: '' },
    dataset: {},
    children: [],
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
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
      if (listeners[ev]) listeners[ev] = listeners[ev].filter((f) => f !== fn);
    },
    dispatch(ev, payload = {}) {
      (listeners[ev] || []).slice().forEach((fn) => fn(payload));
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() {}
  };
}

/** 从 CSS 文本中提取 :root 声明的 --z-* 层级令牌映射表。 */
function extractZTokens(cssText) {
  const map = Object.create(null);
  for (const m of cssText.matchAll(/(--z-[a-zA-Z0-9_-]+)\s*:\s*(\d+)\s*;/g)) {
    map[m[1]] = Number(m[2]);
  }
  return map;
}

/** 从 CSS 文本中提取指定选择器块内的 z-index 数值（支持数字及 var(--z-*, fallback) 令牌）。 */
function extractRuleZIndex(cssText, selectorPattern, tokenMap = {}) {
  const re = new RegExp(selectorPattern + '\\s*\\{([\\s\\S]*?)\\}', 'gm');
  const matches = Array.from(cssText.matchAll(re));
  assert.ok(matches.length > 0, `应找到样式规则: ${selectorPattern}`);
  for (let i = matches.length - 1; i >= 0; i--) {
    const body = matches[i][1];
    const numMatch = body.match(/z-index:\s*(\d+)/);
    if (numMatch) return Number(numMatch[1]);
    const varMatch = body.match(/z-index:\s*var\(\s*(--z-[a-zA-Z0-9_-]+)(?:\s*,\s*(\d+))?\s*\)/);
    if (varMatch) {
      if (Object.prototype.hasOwnProperty.call(tokenMap, varMatch[1])) {
        return tokenMap[varMatch[1]];
      }
      if (varMatch[2] != null) return Number(varMatch[2]);
    }
  }
  assert.fail(`样式规则 ${selectorPattern} 应声明 z-index`);
}

function createAppVmContext(domMap, extras = {}) {
  const docEl = makeMockElement('documentElement', 'html');
  const doc = {
    documentElement: docEl,
    body: makeMockElement('body', 'body'),
    readyState: 'complete',
    getElementById: (id) => domMap[id] || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Math,
    Date,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Map,
    Set,
    Promise,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: doc,
    window: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    __SHELL_BOOTSTRAP_MANAGED: true,
    ...extras
  };
  ctx.window = ctx;
  const appCode = readRoot('app.js');
  vm.runInNewContext(appCode, ctx, { filename: 'app.js' });
  return ctx;
}

test('备考大厅层级、返回键优先级与弹窗守卫回归测试', async (t) => {
  await t.test('1. CSS 层级：#abyss-home-view 低于所有功能弹窗与抽屉，#vp-word-dialog 高于生词本', () => {
    const styleCss = readRoot('style.css');
    const refineCss = readRoot('ui_refine.css');
    const zTokens = extractZTokens(styleCss);

    const zHome = extractRuleZIndex(refineCss, '#abyss-home-view', zTokens);
    const zHomeHeader = extractRuleZIndex(refineCss, '\\.abyss-shell-header', zTokens);
    const zHomeTabbar = extractRuleZIndex(refineCss, '\\.abyss-tabbar', zTokens);
    const zEmptyState = extractRuleZIndex(styleCss, '\\.shell-empty-state', zTokens);
    const zAppHeader = extractRuleZIndex(styleCss, '\\.app-header', zTokens);
    const zCornerDock = extractRuleZIndex(styleCss, '\\.corner-dock-ctrl', zTokens);

    const zDrawer = extractRuleZIndex(styleCss, '\\.drawer-overlay', zTokens);
    const zStats = extractRuleZIndex(styleCss, '\\.stats-screen', zTokens);
    const zExam = extractRuleZIndex(styleCss, '\\.exam-screen', zTokens);
    const zModal = extractRuleZIndex(styleCss, '\\.modal-overlay', zTokens);
    const zVocab = extractRuleZIndex(styleCss, '\\.vocab-modal-overlay', zTokens);
    const zVpWordDlg = extractRuleZIndex(styleCss, '#vp-word-dialog', zTokens);
    const zSheet = extractRuleZIndex(styleCss, '\\.sheet-fullscreen-overlay', zTokens);
    const zCloud = extractRuleZIndex(styleCss, '\\.bank-cloud-screen', zTokens);
    const zAiSettings = extractRuleZIndex(refineCss, '#ai-settings-screen', zTokens);
    const zCmdk = extractRuleZIndex(refineCss, '#abyss-cmdk-overlay', zTokens);

    assert.strictEqual(zHome, 145, '#abyss-home-view 的 z-index 应为 145');
    assert.ok(zHome > zAppHeader && zHome > zCornerDock && zHome > zEmptyState,
      '大厅应覆盖普通刷题页顶栏、角控、手写工具条与空状态引导层');
    assert.ok(zHomeHeader < 50 && zHomeTabbar < 50,
      '大厅内部顶栏与底栏只需局部层叠值，不应高于外部弹窗');
    assert.ok(zVpWordDlg > zVocab,
      `#vp-word-dialog (${zVpWordDlg}) 必须严格高于 .vocab-modal-overlay (${zVocab})`);

    for (const [name, zVal] of [
      ['drawer-overlay', zDrawer],
      ['stats-screen', zStats],
      ['exam-screen', zExam],
      ['modal-overlay', zModal],
      ['vocab-modal-overlay', zVocab],
      ['vp-word-dialog', zVpWordDlg],
      ['sheet-fullscreen-overlay', zSheet],
      ['bank-cloud-screen', zCloud],
      ['ai-settings-screen', zAiSettings],
      ['abyss-cmdk-overlay', zCmdk]
    ]) {
      assert.ok(zVal > zHome, `${name} (${zVal}) 必须严格高于 #abyss-home-view (${zHome})`);
    }
  });

  await t.test('2. 返回键消费顺序：大厅与叠层弹窗严格按视觉层级从高到低关闭', () => {
    const abyssHome = makeMockElement('abyss-home-view');
    const lanSyncModal = makeMockElement('lan-sync-modal');
    const backupExportModal = makeMockElement('backup-export-modal');
    const backupImportModal = makeMockElement('backup-import-modal');
    const appUpdateModal = makeMockElement('app-update-modal');
    const bankCloudScreen = makeMockElement('bank-cloud-screen');
    const settingsDrawer = makeMockElement('settings-drawer-overlay');
    const aiSetScreen = makeMockElement('ai-settings-screen');
    const examSetupModal = makeMockElement('exam-setup-modal');
    const confirmModal = makeMockElement('confirm-modal');
    const noteModal = makeMockElement('note-modal');

    const domMap = {
      'abyss-home-view': abyssHome,
      'lan-sync-modal': lanSyncModal,
      'backup-export-modal': backupExportModal,
      'backup-import-modal': backupImportModal,
      'app-update-modal': appUpdateModal,
      'bank-cloud-screen': bankCloudScreen,
      'settings-drawer-overlay': settingsDrawer,
      'ai-settings-screen': aiSetScreen,
      'exam-setup-modal': examSetupModal,
      'confirm-modal': confirmModal,
      'note-modal': noteModal
    };

    const ctx = createAppVmContext(domMap, {
      AbyssUI: { closeHome: () => abyssHome.classList.remove('open') },
      AppUpdater: { close: () => appUpdateModal.classList.remove('open') },
      BankCloud: { close: () => bankCloudScreen.classList.remove('open') },
      AIAssistant: { closeSettings: () => aiSetScreen.classList.remove('open') }
    });

    const app = Object.create(ctx.QuizApp.prototype);
    app.dom = {
      backupExportModal,
      backupImportModal,
      settingsDrawerOverlay: settingsDrawer,
      examSetupModal,
      confirmModal,
      noteModal
    };
    app.runHook = () => ({ handled: false });
    app.closeLanSyncModal = () => lanSyncModal.classList.remove('open');
    app.closeBackupExport = () => backupExportModal.classList.remove('open');
    app.closeBackupImport = () => backupImportModal.classList.remove('open');
    app.closeSettingsDrawer = () => settingsDrawer.classList.remove('open');
    app.closeExamSetup = () => examSetupModal.classList.remove('open');
    app.closeConfirmModal = () => confirmModal.classList.remove('open');
    app.closeNoteModal = () => noteModal.classList.remove('open');
    app.showExamResultScreen = () => { app.examSession.view = 'result'; };
    app.showToast = () => {};

    // 2a. 大厅上打开各类单层弹窗：先关弹窗再关大厅
    for (const [label, modalEl] of [
      ['lan-sync-modal', lanSyncModal],
      ['backup-export-modal', backupExportModal],
      ['backup-import-modal', backupImportModal],
      ['app-update-modal', appUpdateModal],
      ['bank-cloud-screen', bankCloudScreen],
      ['settings-drawer-overlay', settingsDrawer]
    ]) {
      abyssHome.classList.add('open');
      modalEl.classList.add('open');

      assert.strictEqual(app.handleBackAction(), true, `${label}: 第一次返回应被消费`);
      assert.strictEqual(modalEl.classList.contains('open'), false, `${label}: 第一次返回应关闭顶层弹窗`);
      assert.strictEqual(abyssHome.classList.contains('open'), true, `${label}: 第一次返回不应提前关闭大厅`);

      assert.strictEqual(app.handleBackAction(), true, `${label}: 第二次返回应被消费`);
      assert.strictEqual(abyssHome.classList.contains('open'), false, `${label}: 第二次返回应关闭大厅`);
    }

    // 2b. 高层叠层弹窗：ai-settings-screen(3100) 叠在 exam-setup-modal(180) 之上
    examSetupModal.classList.add('open');
    aiSetScreen.classList.add('open');
    assert.strictEqual(app.handleBackAction(), true);
    assert.strictEqual(aiSetScreen.classList.contains('open'), false, '应先关闭 ai-settings-screen');
    assert.strictEqual(examSetupModal.classList.contains('open'), true, '不应先关闭底层 exam-setup-modal');
    assert.strictEqual(app.handleBackAction(), true);
    assert.strictEqual(examSetupModal.classList.contains('open'), false);

    // 2c. 确认框叠在设置抽屉之上
    settingsDrawer.classList.add('open');
    confirmModal.classList.add('open');
    assert.strictEqual(app.handleBackAction(), true);
    assert.strictEqual(confirmModal.classList.contains('open'), false, '应先关闭 confirm-modal');
    assert.strictEqual(settingsDrawer.classList.contains('open'), true, '不应先关闭底层设置抽屉');
    assert.strictEqual(app.handleBackAction(), true);
    assert.strictEqual(settingsDrawer.classList.contains('open'), false);

    // 2d. 模考回看中打开 note-modal(180)：先关笔记弹窗，再退回模考成绩单
    app.examSession = { view: 'review' };
    noteModal.classList.add('open');
    assert.strictEqual(app.handleBackAction(), true);
    assert.strictEqual(noteModal.classList.contains('open'), false, '模考回看中打开笔记后应先关笔记');
    assert.strictEqual(app.examSession.view, 'review', '关笔记时不应退出模考回看');
    assert.strictEqual(app.handleBackAction(), true);
    assert.strictEqual(app.examSession.view, 'result', '再次返回再切回模考成绩单');
    app.examSession = null;
  });

  await t.test('3. isAnyModalOrDrawerOpen 识别 #vp-word-dialog，并支持 ignoreHome 豁免大厅自身', () => {
    const abyssHome = makeMockElement('abyss-home-view');
    const lanSyncModal = makeMockElement('lan-sync-modal');
    const vpWordDialog = makeMockElement('vp-word-dialog');
    const domMap = {
      'abyss-home-view': abyssHome,
      'lan-sync-modal': lanSyncModal,
      'vp-word-dialog': vpWordDialog
    };

    const ctx = createAppVmContext(domMap);
    const app = Object.create(ctx.QuizApp.prototype);
    app.dom = {};

    vpWordDialog.classList.add('open');
    assert.strictEqual(app.isAnyModalOrDrawerOpen(), true, '#vp-word-dialog 打开时应被识别');
    vpWordDialog.classList.remove('open');

    abyssHome.classList.add('open');
    assert.strictEqual(app.isAnyModalOrDrawerOpen(), true, '大厅打开时默认应拦截刷题快捷键');
    assert.strictEqual(app.isAnyModalOrDrawerOpen({ ignoreHome: true }), false, '传入 ignoreHome 时大厅不应阻塞内部唤起搜索');

    lanSyncModal.classList.add('open');
    assert.strictEqual(app.isAnyModalOrDrawerOpen({ ignoreHome: true }), true, '大厅之上若有其他弹窗打开，ignoreHome 仍应拦截');

    const refineJs = readRoot('ui_refine.js');
    assert.ok(
      refineJs.includes('app.isAnyModalOrDrawerOpen({ ignoreHome: true })'),
      'ui_refine.js 的 openAbyssCmdk 应使用 ignoreHome 豁免大厅自身'
    );
    assert.ok(
      !refineJs.includes('.drawer.open') && refineJs.includes('.drawer-overlay.open') && refineJs.includes('.bank-cloud-screen.open'),
      'ui_refine.js 键盘监听器应使用 .drawer-overlay.open 并覆盖 .bank-cloud-screen.open'
    );
  });

  await t.test('4. ai/ai_bootstrap.js: 点击设置入口前关闭设置抽屉，并同步更新大厅 AI 文案', () => {
    const aiBootJs = readRoot('ai/ai_bootstrap.js');
    const settingsBtn = makeMockElement('settings-act-ai', 'button');
    const settingsDesc = makeMockElement('settings-act-ai-desc', 'span');
    let drawerClosed = 0;
    let openedSettings = 0;

    const ctx = {
      console,
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {},
      document: {
        readyState: 'complete',
        addEventListener: () => {},
        removeEventListener: () => {},
        getElementById: (id) => ({
          'settings-act-ai': settingsBtn,
          'settings-act-ai-desc': settingsDesc
        }[id] || null),
        querySelector: () => null,
        querySelectorAll: () => []
      },
      window: null
    };
    ctx.window = ctx;
    ctx.app = { closeSettingsDrawer: () => { drawerClosed++; } };
    ctx.AIUI = { bindShellEvents: () => {} };
    vm.runInNewContext(aiBootJs, ctx, { filename: 'ai_bootstrap.js' });

    ctx.AIAssistant.openSettings = () => { openedSettings++; };
    settingsBtn.dispatch('click');
    assert.strictEqual(drawerClosed, 1, '点击 settings-act-ai 应关闭设置抽屉');
    assert.strictEqual(openedSettings, 1, '点击 settings-act-ai 应打开 AI 设置屏');

    ctx.AIAssistant.cfg = { enabled: true, providerMode: 'custom', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'gpt-4o', dailyLimit: 50, defaultMode: 'standard' };
    ctx.AIAssistant.updateSettingsEntry();
    assert.match(settingsDesc.textContent, /已启用/);

    ctx.AIAssistant.cfg.enabled = false;
    ctx.AIAssistant.updateSettingsEntry();
    assert.match(settingsDesc.textContent, /未配置/);
  });
});
