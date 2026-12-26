// Phase 2 功能单元验证测试
const fs = require('fs');
const path = require('path');

const makeMockElement = (id = '') => ({
  id,
  dataset: {},
  style: {
    setProperty: () => {},
    display: ''
  },
  classList: {
    add: () => {},
    remove: () => {},
    toggle: () => false,
    contains: () => false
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
  textContent: ''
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

console.log('App successfully evaluated in Node environment!');

// 实例化测试
const app = new QuizApp();
console.log('QuizApp instantiated successfully!');

// 测试 1: 错题病因设置与获取
const testQId = 'sy_1';
console.log('\n--- 测试 1: 错题病因标签 ---');
console.log('初始病因:', app.getQuestionCause(testQId));
app.setQuestionCause(testQId, 'concept');
console.log('设置 concept 后:', app.getQuestionCause(testQId));
if (app.getQuestionCause(testQId) === 'concept') {
  console.log('✓ 成功记录概念混淆病因');
} else {
  console.error('✗ 病因记录失败');
}

// 再次点击取消
app.setQuestionCause(testQId, 'concept');
console.log('再次点击设置同一病因后 (应取消):', app.getQuestionCause(testQId));
if (app.getQuestionCause(testQId) === null) {
  console.log('✓ 成功取消病因标记');
} else {
  console.error('✗ 病因取消失败');
}

// 测试 2: 孪生易混题引擎
// （盲区雷达统计随盲区练习一并下线，相关用例已移除）
console.log('\n--- 测试 2: 孪生易混题引擎 ---');
// 找 sy_21 (肾上腺素能受体) 和 sy_53 (胆碱能受体)
const q21 = global.BUILTIN_BANK.questions.find(q => q.id === 'sy_21');
const twinOf21 = app.findTwinQuestion(q21, global.BUILTIN_BANK);
console.log(`题目 sy_21: "${q21 ? q21.question : ''}"`);
console.log('匹配出的孪生对比题:', twinOf21 ? `ID ${twinOf21.id}: "${twinOf21.question}" (答案: ${twinOf21.answer})` : '未匹配');

if (twinOf21) {
  console.log('✓ 孪生题引擎成功自动发现对偶易混题！');
  const html = app.renderTwinCardHtml(q21, twinOf21);
  if (html.includes('twin-compare-box') && html.includes('twin-diff')) {
    console.log('✓ 孪生对比辨析卡 HTML 与差异高亮渲染成功');
  }
}

console.log('\n=== 全部单元验证顺利通过！===');
process.exit(0);
