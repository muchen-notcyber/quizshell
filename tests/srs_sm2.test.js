// ==========================================================================
// 生词本 SM-2 自适应记忆调度算法单元测试
// 运行命令: node --test tests/srs_sm2.test.js
// ==========================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Mock 宿主环境
global.window = {};
function fakeEl() {
  return {
    appendChild: () => {},
    setAttribute: () => {},
    style: {},
    classList: { add: () => {}, remove: () => {} },
    addEventListener: () => {}
  };
}
global.document = {
  readyState: 'complete',
  addEventListener: () => {},
  getElementById: () => fakeEl(),
  querySelector: () => fakeEl(),
  querySelectorAll: () => [],
  createElement: fakeEl,
  body: fakeEl()
};
global.QuizApp = function () {
  this.userVocabList = [];
  this.saveUserVocab = () => {};
};
window.QuizApp = global.QuizApp;

// 载入 vocab_plus.js
const code = fs.readFileSync(path.join(__dirname, '..', 'vocab_plus.js'), 'utf-8');
eval(code);

test('SM-2 调度：初次记忆与首次答对 (间隔 1 天)', () => {
  const app = new global.QuizApp();
  app.userVocabList = [{ word: 'camshaft', trans: '凸轮轴' }];

  const res = app.applyVocabReview('camshaft', true);
  assert.ok(res);
  assert.equal(res.srs.stage, 1);
  assert.equal(res.mastered, true);
  const diffDays = Math.round((res.srs.due - res.srs.last) / 86400000);
  assert.equal(diffDays, 1);
});

test('SM-2 调度：连续二次答对 (间隔顺延至 3 天)', () => {
  const app = new global.QuizApp();
  app.userVocabList = [{ word: 'injector', trans: '喷油器' }];

  app.applyVocabReview('injector', true); // 第 1 次
  const res2 = app.applyVocabReview('injector', true); // 第 2 次

  assert.equal(res2.srs.stage, 2);
  const diffDays = Math.round((res2.srs.due - res2.srs.last) / 86400000);
  assert.equal(diffDays, 3);
});

test('SM-2 调度：答错需强化 (阶段归零，计入顽固词，EF 下调，次日必须重背)', () => {
  const app = new global.QuizApp();
  app.userVocabList = [{ word: 'crankcase', trans: '曲轴箱' }];

  app.applyVocabReview('crankcase', true); // 先答对一次
  const res = app.applyVocabReview('crankcase', false); // 答错

  assert.equal(res.srs.stage, 0);
  assert.equal(res.mastered, false);
  assert.equal(res.weakCount, 1);
  assert.ok(res.srs.ef < 2.5, '答错后 Ease Factor 应下降');
  const diffDays = Math.round((res.srs.due - res.srs.last) / 86400000);
  assert.equal(diffDays, 1, '答错后次日必须再次安排复习');
});
