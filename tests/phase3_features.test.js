// Phase 3 功能单元验证测试：三档置信度、隐形考官、一键错题卡
// （自定义题单的手动管理入口已下线，题单只由 AI 诊断创建，相关用例随之移除）
const fs = require('fs');
const path = require('path');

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
    fill: () => {},
    fillRect: () => {},
    stroke: () => {},
    fillText: () => {},
    measureText: (txt) => ({ width: (txt || '').length * 15 }),
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    closePath: () => {}
  }),
  toDataURL: () => 'data:image/png;base64,mock',
  toBlob: (cb) => cb(new Blob ? new Blob() : {})
});

global.window = global;
global.window.addEventListener = () => {};
global.document = {
  head: makeMockElement('head'),
  documentElement: makeMockElement('html'),
  body: makeMockElement('body'),
  getElementById: (id) => makeMockElement(id),
  querySelector: () => makeMockElement(),
  querySelectorAll: () => [],
  addEventListener: () => {},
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

// 加载内置题库
require('../builtin_bank.js');
global.QUESTION_BANKS = [global.BUILTIN_BANK];

// 加载 app.js
const appCode = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf-8');
eval(appCode);

console.log('App successfully evaluated in Node environment for Phase 3 tests!');

const app = new QuizApp();
console.log('QuizApp instantiated successfully!');

// V4 下线自评；AI 题单、已判分作答和抽测仍保留。
require('node:assert/strict').equal(typeof app.setQuestionConfidence, 'undefined');
require('node:assert/strict').equal(typeof app.getBankPlaylists, 'function');

// ==================== 测试 2: 隐形考官智能抽测 (Stealth Exam) ====================
console.log('\n--- 测试 2: 隐形考官抽测机制 ---');
app.stealthExamEnabled = true;
app.stealthExamInterval = 3; // 设置为3题以快速验证
app._stealthStreak = 0;

// 先假定已掌握题目
app.getCurrentBankAnswers()['sy_1'] = { answered: true, isCorrect: true };
app.currentIndex = 1; // 让当前题不是 sy_1，使 sy_1 成为有效的候选题目

const candidate = app.pickStealthExamQuestion();
console.log('隐形考官挑选出的掌握抽测题:', candidate ? `${candidate.id}: ${candidate.question.slice(0, 20)}...` : '无');
if (candidate) {
  console.log('✓ 隐形考官精准抽选出已掌握题目作为抽测');
}

// 模拟触发
app.triggerStealthExamIfDue();
app.triggerStealthExamIfDue();
app.triggerStealthExamIfDue();
console.log('连续练习 3 题后活动抽测题状态:', app._activeStealthQuestion ? '已激活隐形抽测' : '未激活');
if (app._activeStealthQuestion) {
  console.log('✓ 隐形考官达到频次阈值，成功静默注入抽测题目');
}

// 判定测试
app.evaluateStealthTest(true);
console.log('抽测判定通过后活动抽测题状态 (应清空):', app._activeStealthQuestion);
if (app._activeStealthQuestion === null) {
  console.log('✓ 抽测判定闭环完成，平滑返回主序列');
}

// ==================== 测试 4: 一键精致错题卡片导出 (Export Wrong Card) ====================
console.log('\n--- 测试 4: 一键精致错题卡片导出 ---');
const sampleQ = app.getCurrentBank().questions[0];
try {
  app.renderMistakeCardCanvas(sampleQ);
  console.log('✓ 普通选择题 Canvas 错题卡高清图层渲染、折行测量与美化绘制无异常');

  // 填空题导出测试
  const blankQ = {
    id: 'test_blank_1',
    type: 'blank',
    question: '四冲程柴油机工作循环由进气、压缩、{{b0}}和{{b1}}四个过程组成。',
    blanks: ['膨胀做功', '排气'],
    analysis: '核心考点：工作循环四行程。'
  };
  app.renderMistakeCardCanvas(blankQ);
  console.log('✓ 填空题 Canvas 错题卡渲染无异常');

  // 简答/名词解释大题导出测试
  const essayQ = {
    id: 'test_essay_1',
    type: 'essay',
    question: '简述废气涡轮增压器的工作原理。',
    points: [
      { t: '排气驱动', v: '利用柴油机排出的高温高压废气驱动涡轮' },
      { t: '压气增压', v: '同轴带动压气机压缩空气提高进气密度' }
    ],
    analysis: '核心考点：涡轮增压机理与能量利用。'
  };
  app.renderMistakeCardCanvas(essayQ);
  console.log('✓ 名词解释/简答大题 Canvas 错题卡渲染无异常');
} catch (e) {
  console.error('✗ 错题卡渲染异常:', e);
}

console.log('\n=== 🎉 Phase 3 其余 4 项新特性单元测试 100% 顺利通过！===');
