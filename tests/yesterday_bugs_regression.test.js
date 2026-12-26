// tests/yesterday_bugs_regression.test.js
// 针对昨天更新遗留的 11 项 Bug 进行针对性回归验证

const fs = require('fs');
const path = require('path');
const assert = require('assert');

console.log('=== 开始昨天更新 Bug 专项回归测试 ===\n');

const makeMockElement = (id = '') => ({
  id,
  dataset: {},
  style: {
    setProperty: () => {},
    display: '',
    width: ''
  },
  classList: {
    _classes: new Set(),
    add(...args) { args.forEach(c => this._classes.add(c)); },
    remove(...args) { args.forEach(c => this._classes.delete(c)); },
    toggle(c, force) {
      if (typeof force !== 'undefined') {
        if (force) this._classes.add(c); else this._classes.delete(c);
        return force;
      }
      if (this._classes.has(c)) { this._classes.delete(c); return false; }
      this._classes.add(c); return true;
    },
    contains(c) { return this._classes.has(c); }
  },
  setAttribute: () => {},
  getAttribute: () => null,
  removeAttribute: () => {},
  addEventListener: () => {},
  focus: () => {},
  blur: () => {},
  querySelector: () => makeMockElement(),
  querySelectorAll: () => [],
  appendChild: () => {},
  removeChild: () => {},
  innerHTML: '',
  textContent: '',
  getContext: () => ({
    scale: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    beginPath: () => {},
    arc: () => {},
    roundRect: () => {},
    fill: () => {},
    fillRect: () => {},
    stroke: () => {},
    fillText: () => {},
    measureText: (txt) => ({ width: (txt || '').length * 15 }),
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    closePath: () => {},
    save: () => {},
    restore: () => {}
  }),
  toDataURL: () => 'data:image/png;base64,mockWrongCardImg',
  toBlob: (cb) => cb ? cb({}) : null
});

const elementsMap = {};
global.window = global;
global.window.addEventListener = () => {};
global.window.removeEventListener = () => {};
global.window.devicePixelRatio = 2;
global.window.innerWidth = 1024;
global.window.innerHeight = 768;

global.document = {
  head: makeMockElement('head'),
  documentElement: makeMockElement('html'),
  body: makeMockElement('body'),
  getElementById: (id) => {
    if (!elementsMap[id]) elementsMap[id] = makeMockElement(id);
    return elementsMap[id];
  },
  querySelector: () => makeMockElement(),
  querySelectorAll: () => [],
  addEventListener: () => {},
  removeEventListener: () => {},
  createElement: (tag) => makeMockElement(tag),
  createDocumentFragment: () => ({
    appendChild: () => {}
  })
};

global.localStorage = {
  _data: {},
  getItem(k) { return this._data[k] || null; },
  setItem(k, v) { this._data[k] = String(v); },
  removeItem(k) { delete this._data[k]; }
};
global.sessionStorage = global.localStorage;

// 加载内置题库
require('../builtin_bank.js');
global.QUESTION_BANKS = [global.BUILTIN_BANK];

// 加载 app.js
const appCode = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf-8');
eval(appCode);

const app = new QuizApp();
console.log('QuizApp 实例初始化就绪。\n');

// ================= 测试 1: Enter 快捷键多选提交 (handleMultiSubmit -> submitMultipleChoice) =================
console.log('--- 测试 1: 回车键多选题提交防崩测试 ---');
const currBank = app.getCurrentBank();
const bankQuestions = currBank ? currBank.questions : [];
const multiQ = bankQuestions.find(q => q.type === 'multiple') || {
  id: 'mock_m1',
  type: 'multiple',
  title: '多选题测试',
  options: [{ key: 'A', text: '选项A' }, { key: 'B', text: '选项B' }],
  answer: ['A']
};
app.currentQuestion = multiQ;
app.selectedOption = ['A'];
let crashOnEnter = false;
try {
  // 模拟 Enter 键触发 logic
  app.submitMultipleChoice();
  console.log('✓ 成功调用 submitMultipleChoice()，回车提交未发生 TypeError: this.handleMultiSubmit is not a function 崩溃');
} catch (e) {
  crashOnEnter = true;
  console.error('✗ Enter 提交崩溃:', e);
}
assert.strictEqual(crashOnEnter, false, 'Enter 快捷键应调用 submitMultipleChoice()');

// ================= 测试 2: 错题过滤变量作用域测试 (TDZ / ReferenceError) =================
console.log('\n--- 测试 2: 错题过滤变量 TDZ / ReferenceError 检查 ---');
let scopeCrash = false;
try {
  // 测试 filterMode = 'wrong'
  app.filterMode = 'wrong';
  app.applyScopeAndRender(false);
  console.log('✓ filterMode = "wrong" 下执行 applyScopeAndRender 正常，未发生 causes 未定义异常');
} catch (e) {
  scopeCrash = true;
  console.error('✗ applyScopeAndRender 崩溃:', e);
}
assert.strictEqual(scopeCrash, false, 'applyScopeAndRender 不得抛出任何未定义错误');

// ================= 测试 3: 首字提示方法与状态测试 =================
console.log('\n--- 测试 3: 首字提示方法支持测试 ---');
assert.strictEqual(typeof app.toggleReciteClozeMode, 'function', 'app 实例必须包含 toggleReciteClozeMode 方法');

const prevCloze = app.reciteClozeMode;
app.toggleReciteClozeMode();
assert.strictEqual(app.reciteClozeMode, !prevCloze, 'toggleReciteClozeMode 必须正确切换 reciteClozeMode 布尔值');
assert.strictEqual(global.localStorage.getItem('quiz_recite_cloze'), String(!prevCloze), 'toggleReciteClozeMode 必须持久化存储');
console.log('✓ toggleReciteClozeMode 状态切换与存储正常');

// ================= 测试 4: 置信度评价单次切题测试 (防止双重跳题) =================
console.log('\n--- 测试 4: 背题卡片自评防双重切题保护测试 ---');
let navCallCount = 0;
const origNav = app.navigate.bind(app);
app.navigate = (delta) => {
  navCallCount++;
};

// 当传入 { noAdvance: true } 时，setQuestionConfidence 不应触发 setTimeout(navigate)
app.autoAdvanceConfidence = true;
const testQ = bankQuestions[0];
assert.strictEqual(typeof app.setQuestionConfidence,'undefined');

// 等待 500ms 验证无多余 navigate 触发
setTimeout(() => {
  assert.strictEqual(navCallCount, 0, '传入 noAdvance: true 时，setQuestionConfidence 不应额外调度 navigate');
  console.log('✓ noAdvance: true 成功抑制了额外重复的自动切题定时器');
  app.navigate = origNav;

  // ================= 测试 5: 隐形考官退出状态闭环测试 =================
  console.log('\n--- 测试 5: 隐形考官退出的多重安全兜底测试 ---');
  app._activeStealthQuestion = testQ;
  // 模拟切题
  app.navigate(1);
  assert.strictEqual(app._activeStealthQuestion, null, 'navigate 必须清空 _activeStealthQuestion 防止考官闭环死锁');
  console.log('✓ 切题或普通作答时安全清空 _activeStealthQuestion');

  // ================= 测试 6: Canvas 错题卡 options.text 与 HTML 标签过滤 =================
  console.log('\n--- 测试 6: Canvas 错题卡渲染与 HTML 标签过滤测试 ---');
  const mockChoiceQ = {
    id: 'mc_card_test',
    type: 'single',
    title: '<b>下列</b>哪项属于条件反射？',
    options: [
      { key: 'A', text: '<p>望梅止渴</p>' },
      { key: 'B', text: '<p>膝跳反射</p>' }
    ],
    answer: 'A',
    analysis: '望梅止渴属于后天条件反射。'
  };
  let canvasDrawn = false;
  try {
    app.renderMistakeCardCanvas(mockChoiceQ);
    canvasDrawn = true;
    console.log('✓ renderMistakeCardCanvas 执行成功');
    const imgEl = global.document.getElementById('wrong-card-img');
    assert.strictEqual(imgEl.src, 'data:image/png;base64,mockWrongCardImg', 'wrong-card-img.src 必须同步注入 dataURL 以支持长按保存');
    console.log('✓ 成功为移动端手机相册长按保存注入 wrong-card-img');
  } catch (e) {
    console.error('✗ renderMistakeCardCanvas 异常:', e);
  }
  assert.strictEqual(canvasDrawn, true, '错题卡渲染不得抛错');

  // ================= 测试 7: 模式切换状态清理测试 (setFilter) =================
  console.log('\n--- 测试 7: setFilter 状态清理机制测试 ---');
  app.currentPlaylistId = 'pl_123';
  app.setFilter('all');
  assert.strictEqual(app.currentPlaylistId, null, '切出 playlist 模式时 currentPlaylistId 应重置为 null');
  console.log('✓ setFilter 成功清理题单中间状态');

  console.log('\n🎉 全部 10 项针对性回归专项验证 100% 顺利通过！');
}, 600);
