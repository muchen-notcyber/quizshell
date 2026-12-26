'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { runDesignAudit, checkBraceBalance } = require('../tools/check_design_rules');

const ROOT = path.resolve(__dirname, '..');

/** 在隔离沙盒中加载 00_prelude_eventbus.js 以验证 FloatingAnchor 与 OverlayStack。 */
function loadPreludeSandbox(opts = {}) {
  const vw = opts.width || 390;
  const vh = opts.height || 844;
  const listeners = {};
  const elements = opts.elements || {};
  const doc = {
    body: { tagName: 'BODY' },
    documentElement: { clientWidth: vw, clientHeight: vh },
    activeElement: opts.activeElement || null,
    getElementById(id) { return elements[id] || null; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); }
  };
  const win = {
    innerWidth: vw,
    innerHeight: vh,
    document: doc,
    app: null,
    addEventListener() {},
    removeEventListener() {},
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    getComputedStyle: () => ({
      getPropertyValue(name) {
        if (name === '--safe-top') return opts.safeTop || '0px';
        if (name === '--safe-bottom') return opts.safeBottom || '0px';
        if (name === '--keyboard-inset-bottom') return opts.kbInset || '0px';
        return '0px';
      }
    }),
    console
  };
  win.window = win;
  win.self = win;
  win.globalThis = win;
  const src = fs.readFileSync(path.join(ROOT, 'src', 'app', '00_prelude_eventbus.js'), 'utf8');
  vm.runInNewContext(src, win, { filename: '00_prelude_eventbus.js' });
  return { win, doc, listeners };
}

test('DESIGN.md 与核心样式满足确定性审美规范、零未定义变量与防回归基线', () => {
  const report = runDesignAudit();
  assert.equal(
    report.ok,
    true,
    '设计规范审计失败:\n' + report.errors.join('\n')
  );
  assert.equal(report.metrics.totalTransitionAll, 0, '全站不应残留 transition: all');
  assert.equal(report.metrics.undefinedCssVars.length, 0, '不应存在未定义且无回退值的 CSS 变量');
  assert.equal(report.metrics.nonStandardSymbolCount, 0, 'index.html SVG symbol 应全部使用 24x24 网格');
  assert.ok(report.metrics.totalReducedMotion >= 4, '应保留 prefers-reduced-motion 无障碍兜底');
});

test('CSS 花括号平衡检测工具可正确拦截异常语法', () => {
  assert.equal(checkBraceBalance('.a { color: red; }').balanced, true);
  assert.equal(checkBraceBalance('.a { color: red; ').balanced, false);
  assert.equal(checkBraceBalance('.a { content: "}"; }').balanced, true);
  assert.equal(checkBraceBalance('.a }').balanced, false);
});

test('FloatingAnchor.positionRect 在 390×844 窄屏边缘自动左右夹取并上下翻转', () => {
  const { win } = loadPreludeSandbox({ width: 390, height: 844, kbInset: '260px' });
  const floatingEl = { offsetWidth: 300, offsetHeight: 160, style: {} };

  // 选区靠右且靠底部（加软键盘 260px 避让）：应自动翻转到上方，并向左夹入屏内
  const pos = win.FloatingAnchor.positionRect(
    { left: 330, right: 380, top: 460, bottom: 486, width: 50, height: 26 },
    floatingEl,
    { offset: 8, padding: 10, bottomClear: 84 }
  );
  assert.equal(pos.placement, 'top', '底部空间不足时应自动翻转至选区上方');
  assert.ok(pos.left >= 10 && pos.left + 300 <= 380, `水平位置应夹在屏内: left=${pos.left}`);
  assert.ok(pos.top >= 10 && pos.top + 160 <= 844 - 84 - 260, `垂直位置应避开底栏与软键盘: top=${pos.top}`);
  assert.ok(floatingEl.style.transformOrigin.endsWith('100%'), '翻转到上方时 transformOrigin 纵轴应锚定 100%');
});

test('OverlayStack 支持模态层 Focus Trap 循环与关闭时归还焦点', () => {
  let focusedEl = null;
  function makeFocusNode(id) {
    return {
      id,
      hidden: false,
      isConnected: true,
      style: {},
      getClientRects: () => [{ width: 40, height: 24 }],
      focus() { focusedEl = this; doc.activeElement = this; }
    };
  }
  const triggerBtn = makeFocusNode('trigger-btn');
  const firstBtn = makeFocusNode('modal-first');
  const lastBtn = makeFocusNode('modal-last');
  const modalEl = {
    id: 'test-focus-modal',
    _open: true,
    classList: { contains: (c) => c === 'open' && modalEl._open },
    contains: (node) => node === firstBtn || node === lastBtn || node === modalEl,
    querySelectorAll: () => [firstBtn, lastBtn]
  };
  const { win, doc, listeners } = loadPreludeSandbox({
    elements: { 'test-focus-modal': modalEl },
    activeElement: triggerBtn
  });
  win.OverlayStack.register({
    id: 'test-focus-modal',
    domId: 'test-focus-modal',
    z: 9999,
    blocksShortcuts: true,
    isOpen: () => modalEl._open,
    close: () => { modalEl._open = false; return true; }
  });
  win.OverlayStack.installAutoObserver();
  win.OverlayStack.markOpen('test-focus-modal');

  // 焦点位于最后一项时按 Tab，应回绕到第一项
  doc.activeElement = lastBtn;
  let prevented = false;
  (listeners.keydown || []).forEach((fn) => fn({ key: 'Tab', shiftKey: false, preventDefault() { prevented = true; } }));
  assert.equal(prevented, true, '顶层模态框末项按 Tab 应拦截默认行为');
  assert.equal(focusedEl, firstBtn, '末项按 Tab 应循环回绕至首项');

  // 焦点位于首项时按 Shift+Tab，应回绕到最后一项
  doc.activeElement = firstBtn;
  prevented = false;
  (listeners.keydown || []).forEach((fn) => fn({ key: 'Tab', shiftKey: true, preventDefault() { prevented = true; } }));
  assert.equal(prevented, true);
  assert.equal(focusedEl, lastBtn, '首项按 Shift+Tab 应回绕至末项');

  // 关闭模态框后焦点自动归还触发按钮
  modalEl._open = false;
  win.OverlayStack.markClosed('test-focus-modal');
  assert.equal(focusedEl, triggerBtn, '关闭顶层模态框后应自动将焦点归还触发按钮');
});
