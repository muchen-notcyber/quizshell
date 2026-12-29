// tests/dock_sheet_progress.test.js
// 底栏「答题卡」按钮当前题号读数回归测试（2026-12-18 刷题页反馈补丁）
// 覆盖：
// 1. index.html 静态标记：读数节点位于答题卡按钮内，初始占位 0/0，且对读屏隐藏
// 2. renderPracticeQuestionNumber 行为：读数、aria-label、title 与题号同步；读数节点缺失时不抛错
// 3. ui_refine.css：读数使用等宽数字，按钮保持触控尺寸，窄屏下收紧
// 4. app.js 合包与源码分片保持同一实现
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const SHARD = 'src/app/30_10_question_render_answer.js';
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const METHOD_RE = /\n  renderPracticeQuestionNumber\([^)]*\) \{[\s\S]*?\n  \}/;

/** 从分片中取出 renderPracticeQuestionNumber 的真实实现，在隔离上下文里执行。 */
function makeHarness(progressNode, source) {
  const nodes = {};
  if (progressNode) nodes['dock-sheet-progress'] = progressNode;
  const match = METHOD_RE.exec(source);
  assert.ok(match, '应能在分片中定位 renderPracticeQuestionNumber 方法');
  const fn = vm.runInNewContext(
    '(' + match[0].trim().replace(/^renderPracticeQuestionNumber/, 'function renderPracticeQuestionNumber') + ')',
    { document: { getElementById: (id) => nodes[id] || null } }
  );
  const attrs = {};
  const ctx = {
    currentList: new Array(120),
    dom: {
      idxTag: { textContent: '' },
      practiceShortNumber: { textContent: '' },
      openSheetViewBtn: {
        title: '打开答题卡速览',
        setAttribute(k, v) { attrs[k] = v; },
        getAttribute(k) { return attrs[k] ?? null; }
      }
    }
  };
  return { fn, ctx, attrs };
}

test('底栏「答题卡」按钮当前题号读数', async (t) => {
  const html = read('index.html');
  const css = read('ui_refine.css');
  const shard = read(SHARD);

  await t.test('1. index.html：读数节点位于答题卡按钮内，初始占位 0/0 且对读屏隐藏', () => {
    const button = /<button id="open-sheet-view-btn"[^>]*>([\s\S]*?)<\/button>/.exec(html);
    assert.ok(button, '应存在答题卡按钮');
    assert.match(button[0], /aria-label="答题卡，当前第 0 题，共 0 题"/, '按钮应带可被脚本更新的初始无障碍标签');
    assert.match(button[0], /aria-haspopup="dialog"/, '应保留弹窗语义');
    assert.match(button[1], /<span id="dock-sheet-progress" class="dock-sheet-progress" aria-hidden="true">0\/0<\/span>/, '读数应随初始标记渲染');
    assert.ok(button[1].indexOf('dock-sheet-progress') > button[1].indexOf('dock-sheet-text'), '读数应位于「答题卡」文字之后');
  });

  await t.test('2. renderPracticeQuestionNumber 同步读数、无障碍标签与悬停提示', () => {
    const progress = { textContent: '0/0' };
    const { fn, ctx, attrs } = makeHarness(progress, shard);
    fn.call(ctx, 7);
    assert.equal(progress.textContent, '7/120');
    assert.equal(ctx.dom.idxTag.textContent, '第 7 / 120 题');
    assert.equal(ctx.dom.practiceShortNumber.textContent, '7/120');
    assert.equal(attrs['aria-label'], '答题卡，当前第 7 题，共 120 题');
    assert.equal(ctx.dom.openSheetViewBtn.title, '打开答题卡 · 7/120');
  });

  await t.test('3. 读数节点缺失（旧缓存页面）时原有题号更新不受影响且不抛错', () => {
    const { fn, ctx, attrs } = makeHarness(null, shard);
    assert.doesNotThrow(() => fn.call(ctx, 3));
    assert.equal(ctx.dom.practiceShortNumber.textContent, '3/120');
    assert.equal(attrs['aria-label'], '答题卡，当前第 3 题，共 120 题');
  });

  await t.test('4. ui_refine.css：读数使用等宽数字，按钮保持触控尺寸，窄屏下收紧', () => {
    const buttonRule = /\.bottom-dock-inner #open-sheet-view-btn\s*\{[^}]*\}/.exec(css);
    assert.ok(buttonRule, '应存在答题卡按钮规则');
    assert.match(buttonRule[0], /min-height:\s*50px/, '按钮应满足核心操作触控高度');
    const progressRule = /#open-sheet-view-btn \.dock-sheet-progress\s*\{[^}]*\}/.exec(css);
    assert.ok(progressRule, '应存在读数样式规则');
    assert.match(progressRule[0], /font-family:\s*var\(--font-num\)/, '读数应使用数字字体');
    assert.match(progressRule[0], /font-variant-numeric:\s*tabular-nums/, '读数应使用等宽数字，翻题时不抖动');
    const narrow = /@media\s*\(max-width:\s*420px\)\s*\{(?:[^{}]*\{[^}]*\})*?[^{}]*#open-sheet-view-btn \.dock-sheet-progress\s*\{[^}]*\}/.exec(css);
    assert.ok(narrow, '窄屏下应单独收紧答题卡按钮与读数');
    assert.match(narrow[0], /\.bottom-dock-inner #open-sheet-view-btn\s*\{\s*min-width:\s*88px\s*[;}]/);
  });

  await t.test('5. app.js 合包与源码分片保持同一实现', () => {
    const method = METHOD_RE.exec(shard);
    assert.ok(method, '分片中应存在 renderPracticeQuestionNumber');
    assert.ok(read('app.js').includes(method[0].trim()), 'app.js 应包含与分片一致的 renderPracticeQuestionNumber');
  });
});
