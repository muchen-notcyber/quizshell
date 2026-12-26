// tests/release_audit_fixes_20261126.test.js
// QuizShell v1.0.22 发布前缺陷审计专项回归测试（覆盖 #02/#03/#05-#10/#18/#19/#21-#23/#26）
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function readRoot(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function makeMockElement(id = '', tag = 'div') {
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
    offsetTop: 0,
    offsetHeight: 200,
    offsetParent: {},
    clientWidth: 400,
    clientHeight: 500,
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
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    appendChild(child) { this.children.push(child); return child; },
    replaceWith(node) { this._replacedBy = node; },
    focus() {},
    setSelectionRange() {},
    getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: this.clientHeight || 500 }; },
    getContext() {
      const calls = [];
      return {
        _calls: calls,
        setTransform() {}, clearRect() {}, scale() {}, save() {}, restore() {},
        beginPath() {},
        moveTo(x, y) { calls.push(['moveTo', x, y]); },
        lineTo(x, y) { calls.push(['lineTo', x, y]); },
        quadraticCurveTo(cx, cy, x, y) { calls.push(['quad', cx, cy, x, y]); },
        arc(x, y) { calls.push(['arc', x, y]); },
        stroke() {}, fill() {}
      };
    }
  };
  return el;
}

test('1. #02/#03/#19 app_updater.js: 坏启动绝不触发 confirmUpdateHealthy，正常就绪触发一次且支持 pywebviewready 补刷', async () => {
  const code = readRoot('app_updater.js');

  async function runUpdaterEnv(opts = {}) {
    const winListeners = {};
    const docListeners = {};
    const store = new Map();
    const els = {
      'app-update-modal': makeMockElement('app-update-modal'),
      'au-cur-version': makeMockElement('au-cur-version'),
      'au-platform-tag': makeMockElement('au-platform-tag'),
      'au-mode-text': makeMockElement('au-mode-text'),
      'au-status': makeMockElement('au-status'),
      'au-progress-wrap': makeMockElement('au-progress-wrap'),
      'au-progress-bar': makeMockElement('au-progress-bar'),
      'au-progress-text': makeMockElement('au-progress-text'),
      'au-local-apply-btn': makeMockElement('au-local-apply-btn', 'button')
    };
    let confirmCalls = 0;
    let infoCalls = 0;
    const bridge = {
      getAppUpdateInfo: async () => {
        infoCalls++;
        if (opts.lateBridge && infoCalls === 1) {
          return { ok: false, error: 'pywebview.api unavailable' };
        }
        return {
          ok: true,
          platform: 'windows',
          builtinVersion: '1.0.22',
          activeVersion: '1.0.22',
          canHotPatch: true,
          canSetupUpgrade: true,
          canRelaunch: true
        };
      },
      confirmUpdateHealthy: async () => {
        confirmCalls++;
        return { ok: true };
      },
      consumePendingUpdateFile: async () => ''
    };
    const ctx = {
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      Promise,
      URL,
      navigator: { userAgent: 'Mozilla/5.0' },
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v))
      },
      document: {
        readyState: 'complete',
        body: makeMockElement('body', 'body'),
        getElementById: (id) => els[id] || null,
        addEventListener: (ev, fn) => { (docListeners[ev] || (docListeners[ev] = [])).push(fn); }
      },
      window: null,
      __SecurityEngine: bridge,
      __SHELL_BOOT_FAILED: Boolean(opts.bootFailed),
      __SHELL_BOOTSTRAPPING: Boolean(opts.bootstrapping),
      __ACTIVATION_GATE_ACTIVE: Boolean(opts.gateActive),
      ShellActivation: opts.gateActive ? { gate: async () => {} } : undefined,
      app: opts.appReady ? { renderCurrentQuestion: () => {}, showToast: () => {} } : undefined
    };
    ctx.window = ctx;
    ctx.addEventListener = (ev, fn) => { (winListeners[ev] || (winListeners[ev] = [])).push(fn); };
    ctx.removeEventListener = (ev, fn) => {
      if (winListeners[ev]) winListeners[ev] = winListeners[ev].filter(x => x !== fn);
    };

    vm.runInNewContext(code, ctx, { filename: 'app_updater.js' });
    await new Promise(r => setTimeout(r, 80));
    return {
      ctx,
      winListeners,
      getConfirmCalls: () => confirmCalls,
      getInfoCalls: () => infoCalls,
      fireWindow: (ev, payload) => {
        (winListeners[ev] || []).slice().forEach(fn => fn(payload || {}));
      }
    };
  }

  // Case A: 坏 app.js 导致 __SHELL_BOOT_FAILED = true 或脚本报错，等待 1s 绝不确认健康
  const bad1 = await runUpdaterEnv({ bootFailed: true, appReady: false });
  await new Promise(r => setTimeout(r, 900));
  assert.strictEqual(bad1.getConfirmCalls(), 0, '启动失败时绝不能调用 confirmUpdateHealthy');

  const bad2 = await runUpdaterEnv({ bootstrapping: true, appReady: false });
  bad2.fireWindow('error', { filename: 'https://app.quizshell.local/app.js' });
  await new Promise(r => setTimeout(r, 900));
  assert.strictEqual(bad2.getConfirmCalls(), 0, 'app.js 报错时绝不能调用 confirmUpdateHealthy');

  // Case B: 正常启动通过 quizshell:app-ready 触发一次健康确认
  const okEnv = await runUpdaterEnv({ appReady: false });
  okEnv.ctx.app = { renderCurrentQuestion: () => {}, showToast: () => {} };
  okEnv.fireWindow('quizshell:app-ready', {});
  await new Promise(r => setTimeout(r, 800));
  assert.strictEqual(okEnv.getConfirmCalls(), 1, '正常启动后应且仅应确认健康 1 次');

  // Case C: 激活门禁正常拦截时也允许确认健康 1 次
  const gateEnv = await runUpdaterEnv({ gateActive: true, appReady: false });
  await new Promise(r => setTimeout(r, 800));
  assert.strictEqual(gateEnv.getConfirmCalls(), 1, '正常处于激活门禁时应确认健康 1 次');

  // Case D: HTTP 回落模式 pywebviewready 晚到时自动补刷 env info 与健康确认
  const lateEnv = await runUpdaterEnv({ lateBridge: true, appReady: true });
  assert.strictEqual(lateEnv.getInfoCalls(), 1);
  lateEnv.fireWindow('pywebviewready', {});
  await new Promise(r => setTimeout(r, 800));
  assert.strictEqual(lateEnv.getInfoCalls(), 2, 'pywebviewready 晚到应自动补刷 getAppUpdateInfo');
  assert.strictEqual(lateEnv.getConfirmCalls(), 1, '补刷后应正常确认健康');
});

test('2. #05/#07/#21/#22 app.js 核心逻辑回归（更新弹窗调度/快捷键全量冲突交换/判断题答案归一化/就地笔记防丢稿）', () => {
  const appCode = readRoot('app.js');
  const store = new Map();
  const updateModal = makeMockElement('app-update-modal');
  const elements = {
    'app-update-modal': updateModal,
    'keyboard-shortcuts-grid': makeMockElement('keyboard-shortcuts-grid'),
    'toast-msg': makeMockElement('toast-msg')
  };
  let updaterClosed = 0;

  const ctx = {
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    document: {
      readyState: 'loading',
      body: makeMockElement('body', 'body'),
      documentElement: makeMockElement('html', 'html'),
      getElementById: (id) => elements[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    },
    window: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    __SHELL_BOOTSTRAP_MANAGED: true,
    AppUpdater: { close: () => { updaterClosed++; updateModal.classList.remove('open'); } }
  };
  ctx.window = ctx;
  vm.runInNewContext(appCode, ctx, { filename: 'app.js' });

  const QuizApp = ctx.QuizApp;
  assert.ok(QuizApp, 'QuizApp 应成功挂载');

  // 创建轻量化实例验证原型方法
  const fakeApp = Object.create(QuizApp.prototype);
  fakeApp.dom = { noteModal: makeMockElement('note-modal'), noteTextarea: makeMockElement('note-ta', 'textarea') };
  fakeApp.isDesktopShortcuts = true;
  fakeApp.customShortcuts = fakeApp.getDefaultShortcuts();
  fakeApp.showToast = () => {};
  fakeApp.syncShortcutBadgesUI = () => {};
  fakeApp.renderKeyboardShortcutsModal = () => {};
  fakeApp.flushSaveBankNotes = () => {};

  // #05: #app-update-modal 注册进 isAnyModalOrDrawerOpen 与 handleBackAction
  assert.strictEqual(fakeApp.isAnyModalOrDrawerOpen(), false);
  updateModal.classList.add('open');
  assert.strictEqual(fakeApp.isAnyModalOrDrawerOpen(), true, '#app-update-modal 打开时应被 isAnyModalOrDrawerOpen 识别');
  assert.strictEqual(fakeApp.handleBackAction(), true, 'handleBackAction 应拦截并关闭 #app-update-modal');
  assert.strictEqual(updaterClosed, 1);
  assert.strictEqual(fakeApp.isAnyModalOrDrawerOpen(), false);

  // #07: 将 nav_next 改绑为 E（与 opt_e、toggle_analysis 均冲突），opt_e 互换为 ArrowRight，toggle_analysis 置空且重载不回落 E
  assert.strictEqual(fakeApp.setCustomShortcut('nav_next', 'E'), true);
  assert.strictEqual(fakeApp.getEffectiveShortcutKey('nav_next'), 'E');
  assert.strictEqual(fakeApp.getEffectiveShortcutKey('opt_e'), 'ArrowRight');
  assert.strictEqual(fakeApp.getEffectiveShortcutKey('toggle_analysis'), '', '第二个冲突项应被解除绑定为 ""');
  const reloaded = fakeApp.loadCustomShortcuts();
  assert.strictEqual(reloaded.toggle_analysis, '', '重载自定义快捷键时 "" 不应回落到默认键 E');

  // #21: 判断题文本答案归一化（对齐错题海报导出）
  const qJudge = { type: 'judge', answer: '正确', options: [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }] };
  assert.strictEqual(fakeApp.resolveCanonicalAnswerKeys(qJudge), 'A');
  assert.strictEqual(fakeApp.extractAnswerKeySet(fakeApp.resolveCanonicalAnswerKeys(qJudge)).has('A'), true);

  // #22: 就地笔记 1.5s 防抖期切题/点全屏自动冲刷保存
  const notesBag = {};
  fakeApp.getCurrentBankNotes = () => notesBag;
  fakeApp.getQuestionNote = (qid) => notesBag[qid] || null;
  fakeApp.getCurrentQuestion = () => ({ id: 'q100' });
  fakeApp.renderCurrentQuestion = () => {};
  const draftTa = makeMockElement('', 'textarea');
  draftTa.value = '防抖窗口内未保存的笔记草稿';
  fakeApp._activeInlineNoteDraft = {
    qid: 'q100',
    ta: draftTa,
    getLastSaved: () => '',
    setLastSaved: () => {}
  };
  fakeApp.openNoteModal();
  assert.ok(notesBag['q100'], 'openNoteModal 前应自动保存防抖草稿');
  assert.strictEqual(notesBag['q100'].text, '防抖窗口内未保存的笔记草稿');
});

test('3. #06 ui_refine.js: 已锁题下按改绑到 A 的自定义动作不拦截，未改绑选项键仍防改选', () => {
  const refineCode = readRoot('ui_refine.js');
  // 静态断言已移除硬编码 'ABCDEF' 截断并动态检查 matchShortcut
  assert.strictEqual(refineCode.includes("'ABCDEF'.indexOf(k) === -1"), false, '不应硬编码 A-F 阻断入口');
  assert.ok(refineCode.includes('getShortcutSchema'), '应结合自定义快捷键 schema 放行非选项动作');

  // 真实运行捕获阶段 keydown 监听器
  let captureHandler = null;
  const lockedOpt = makeMockElement('', 'div');
  lockedOpt.classList.add('option-item', 'locked');
  const optList = makeMockElement('options-list');
  optList.querySelector = (sel) => (sel.includes('.option-item.locked') || sel.includes('data-key="A"') || sel.includes('data-key="B"')) ? lockedOpt : null;
  optList.querySelectorAll = () => [];

  const ctx = {
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => fn(),
    MutationObserver: class { observe() {} },
    document: {
      readyState: 'complete',
      body: makeMockElement('body', 'body'),
      getElementById: (id) => (id === 'options-list' ? optList : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    },
    window: null,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, addListener: () => {} }),
    QuizApp: { prototype: {} },
    app: {
      dom: { optionsList: optList },
      examSession: null,
      isReciteMode: false,
      getCurrentQuestion: () => ({ id: 'q1' }),
      getCurrentBankAnswers: () => ({ q1: { answered: true } }),
      isQuestionRecordHidden: () => false,
      getShortcutSchema: () => [
        { id: 'opt_a', defaultKey: 'A' },
        { id: 'opt_b', defaultKey: 'B' },
        { id: 'next_q', defaultKey: 'ArrowRight' }
      ],
      matchShortcut: (e, id) => {
        const k = String(e.key || '').toUpperCase();
        if (id === 'next_q') return k === 'A'; // 用户把下一题改绑到了 A
        if (id === 'opt_a') return k === 'A';
        if (id === 'opt_b') return k === 'B';
        return false;
      }
    }
  };
  ctx.window = ctx;
  ctx.addEventListener = (ev, fn, cap) => {
    if (ev === 'keydown' && cap === true) captureHandler = fn;
  };
  vm.runInNewContext(refineCode, ctx, { filename: 'ui_refine.js' });
  assert.ok(typeof captureHandler === 'function', '应注册捕获阶段 keydown 监听器');

  let stoppedA = false;
  captureHandler({ key: 'a', target: {}, stopImmediatePropagation: () => { stoppedA = true; } });
  assert.strictEqual(stoppedA, false, '改绑 A 为 next_q 时绝不能阻止事件传播');

  let stoppedB = false;
  captureHandler({ key: 'b', target: {}, stopImmediatePropagation: () => { stoppedB = true; } });
  assert.strictEqual(stoppedB, true, '普通已锁选项 B 仍应阻止重复改选');
});


test('5. #09 ai/ai_ui.js: openPanel 入口递增序列并中止旧流', () => {
  const aiUiCode = readRoot('ai/ai_ui.js');
  const openPanelBody = aiUiCode.split('function openPanel(mode, preset) {')[1].split('function renderSourcePicker()')[0];
  assert.ok(openPanelBody.includes('_reqSeq += 1;'), 'openPanel 应递增 _reqSeq');
  assert.ok(openPanelBody.includes('clearExplainStreamTimer();'), 'openPanel 应清理精讲流定时器');
  assert.ok(openPanelBody.includes('clearFollowupStreamTimer();'), 'openPanel 应清理追问流定时器');
  assert.ok(openPanelBody.includes('window.AIAssistant.abort()'), 'openPanel 应中止在途 AI 请求');
});

test('6. #10 shell_importer.js: 大题库与跨科目单汉字搜索正常命中', async () => {
  const impCode = readRoot('shell_importer.js');
  const ctx = {
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    Promise,
    TextEncoder,
    TextDecoder,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: { addEventListener: () => {}, getElementById: () => null },
    window: null,
    indexedDB: undefined
  };
  ctx.window = ctx;
  vm.runInNewContext(impCode, ctx, { filename: 'shell_importer.js' });

  const bankA = {
    id: 'b_pump',
    name: '辅机题库',
    questions: [
      { id: 'q1', chapterTitle: '第一章', question: '离心泵启动前为何需要引水灌泵？', options: ['排空气', '降温'], analysis: '' }
    ]
  };
  const bankB = {
    id: 'b_boiler',
    name: '锅炉题库',
    questions: [
      { id: 'q2', chapterTitle: '第二章', question: '锅炉安全阀开启压力如何整定？', options: ['1.05倍', '1.2倍'], analysis: '' }
    ]
  };
  ctx.ShellSearchIndex.buildIndexForBank(bankA);
  ctx.ShellSearchIndex.buildIndexForBank(bankB);

  const hitsPump = await ctx.ShellSearchIndex.search({ query: '泵', bankId: 'b_pump', scope: 'current', banks: [bankA, bankB], limit: 20 });
  assert.strictEqual(hitsPump.length, 1, '单汉字「泵」应命中包含「离心泵」的题目');
  assert.strictEqual(hitsPump[0].qid, 'q1');

  const hitsValve = await ctx.ShellSearchIndex.search({ query: '阀', scope: 'all', banks: [bankA, bankB], limit: 20 });
  assert.strictEqual(hitsValve.length, 1, '跨科目单汉字「阀」应命中包含「安全阀」的题目');
  assert.strictEqual(hitsValve[0].qid, 'q2');
});

test('7. #18/#23/#26 打包清单、手风琴滑块摘要、manifest 去重、build.gradle 版本及脚本换行检查', () => {
  const swText = readRoot('sw.js');
  assert.ok(swText.includes("'./app_updater.js'"), 'sw.js 必须预缓存 app_updater.js');

  const vmpText = readRoot('tools/vmp_shield.js');
  for (const sym of ['AppUpdater', 'AndroidBridge', '__onAppUpdateProgress', '__onPendingUpdateFile', '__QUIZSHELL_DESKTOP__', 'app_updater.js']) {
    assert.ok(vmpText.includes(sym), 'vmp_shield.js 缺少保护项/保留字: ' + sym);
  }

  const instExePy = readRoot('build_installer_exe.py');
  for (const f of ['desktop_updater.py', 'installer.py', 'recite_plus.js', 'ui_refine.js', 'shell_importer.js']) {
    assert.ok(instExePy.includes(f), 'build_installer_exe.py 监控文件列表缺少: ' + f);
  }

  const bootText = readRoot('shell_bootstrap.js');
  assert.ok(bootText.includes('当前：自定义（'), 'shell_bootstrap.js 应动态显示自定义字号滑块摘要');
  assert.ok(bootText.includes("body.addEventListener('input'"), 'shell_bootstrap.js 应监听滑块 input 事件刷新摘要');

  const manifestObj = JSON.parse(readRoot('manifest.json'));
  const names = manifestObj.banks.map(b => b.name);
  assert.strictEqual(new Set(names).size, names.length, 'manifest.json 中不应存在重复题库条目');

  const gradleText = readRoot('android/app/build.gradle');
  const releaseVersion = JSON.parse(readRoot('version.json'));
  assert.ok(gradleText.includes('versionCode ' + releaseVersion.versionCode), 'build.gradle versionCode 应对齐 version.json');
  assert.ok(gradleText.includes('versionName "' + releaseVersion.versionName + '"'), 'build.gradle versionName 应对齐 version.json');

  for (const bat of ['打包与推送/【双击打包平板激活版】.bat', '打包与推送/【双击打包手机激活版】.bat', '【双击打开】激活码生成器.bat', '启动题库服务器.bat']) {
    const raw = readRoot(bat);
    const lfOnly = raw.replace(/\r\n/g, '').includes('\n');
    assert.strictEqual(lfOnly, false, bat + ' 必须全部使用 CRLF 换行');
  }
});
