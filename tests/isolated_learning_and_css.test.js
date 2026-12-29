'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { extractRuleSelectors } = require('../tools/audit_css_debt');
const load = (file, expression) => vm.runInNewContext(
  fs.readFileSync(path.join(__dirname, '../src/app', file), 'utf8') + '\n' + expression
);
const TwinIndex = load('06_10_twin_index.js', 'TwinQuestionIndex');
const { bankRecord, stats } = load('06_20_learning_records.js', '({ bankRecord, stats: DailyLearningStats })');

test('易混题索引不修改题库，切换同 ID 题库或替换题目数组不会复用旧答案', () => {
  const index = new TwinIndex([]);
  const first = { id: 'a', question: 'which condition is correct', twins: ['b'] };
  const old = Object.freeze({ id: 'same', questions: [first, { id: 'b', question: 'old' }] });
  const bank = { id: 'same', questions: [first, { id: 'b', question: 'new' }] };
  assert.equal(index.findTwinQuestions(first, old)[0].question, 'old');
  assert.equal(index.findTwinQuestions(first, bank)[0].question, 'new');
  bank.questions = [first, { id: 'b', question: 'revision' }];
  assert.equal(index.hasIndex(bank), false);
  assert.equal(index.findTwinQuestions(first, bank)[0].question, 'revision');
  index.clear();
  assert.equal(index.size, 0);
  assert.equal(index.hasIndex(old), false);
});

test('题库懒加载支持整表替换、空库与特殊键名', () => {
  let map = {}, count = 0;
  const get = key => bankRecord(() => map, key, id => {
    count++;
    if (id === 'a') map = { a: { value: 1 } };
  });
  assert.equal(get('a').value, 1);
  assert.equal(get('a'), map.a);
  assert.equal(get('__proto__'), get('__proto__'));
  assert.ok(Object.hasOwn(map, '__proto__'));
  assert.equal(get(''), get(''));
  assert.equal(count, 2);
});

test('每日统计合并支持重放、跨会话累计以及跨年连续打卡', () => {
  const left = {}, right = {}, day = '2026-01-01';
  stats.record(left, day, 'session-a', true);
  stats.record(right, day, 'session-b', false);
  const before = JSON.stringify(left);
  const merged = stats.mergeDailyStats(left, right);
  assert.equal(merged[day].a, 2);
  assert.equal(merged[day].c, 1);
  assert.deepEqual(stats.mergeDailyStats(merged, left), merged);
  assert.equal(JSON.stringify(left), before);
  merged['2025-12-31'] = { a: 2, c: 1 };
  assert.equal(stats.calcStreak(merged, 2, new Date(2026, 0, 2)), 2);
});

test('CSS 审计保留函数与属性内的逗号，排除关键帧', () => {
  const input = '@layer a { @media (width > 1px) { :is(.a,.b), [data-x="a,b"] { color:red } } }' +
    '@keyframes pulse { from { opacity:0 } 50%, to { opacity:1 } }' +
    '[data-x="dark"], [data-x="light"] { content:"{" }';
  assert.deepEqual(extractRuleSelectors(input), [':is(.a,.b)', '[data-x="a,b"]', '[data-x="dark"]', '[data-x="light"]']);
});

test('领域状态与旧插件双向同步，备份预览与多实例写入相互隔离', () => {
  const store = load('06_30_state_store.js', 'QuizStateStore');
  const a = {}, b = {};
  const first = store.attach(a);
  store.attach(b);
  first.bank.currentBankId = 'one';
  first.practice.currentIndex = 4;
  assert.equal(a.currentBankId, 'one');
  a.examSession = { answers: [] };
  assert.equal(first.exam.examSession, a.examSession);
  assert.equal(b.examSession, undefined);
  const preview = Object.create(a);
  store.attach(preview, first);
  preview.currentIndex = 0;
  preview._bankSyncMeta = { updated: true };
  assert.equal(a.currentIndex, 4);
  assert.equal(first.sync._bankSyncMeta, undefined);
  const legacy = Object.create(a);
  legacy.currentBankId = 'temporary';
  assert.equal(a.currentBankId, 'one');
  assert.equal(legacy.stateStore.bank.currentBankId, 'temporary');
  assert.ok(!Object.keys(a).includes('stateStore'));
});

test('装配按需加载，保留静态访问器、实例接收者和插件覆盖能力', () => {
  const features = load('07_10_features.js', 'QuizFeatures');
  class Speech {
    static get voice() { return this.voiceId; }
    static enabled = false;
    play() { return this.word; }
  }
  class Other { stop() {} }
  class Host {}
  features.define(Speech, {state:'word'});
  features.define(Other);
  features.install(Host, ['Speech']);
  Host.voiceId = 'local';
  assert.equal(Host.voice, 'local');
  assert.equal(Host.enabled, false);
  assert.equal(features.ownerOf('play'), 'Speech');
  assert.equal(Host.prototype.stop, undefined);
  assert.deepEqual(Object.keys(Host.prototype), []);
  const instance = Object.assign(new Host(), { word: 'example' });
  assert.equal(instance.play(), 'example');
  Host.prototype.play = () => 'plugin';
  assert.equal(instance.play(), 'plugin');
  assert.throws(() => features.define(class Duplicate { play() {} }), /冲突/);
  assert.throws(() => features.install(Host, ['Other', 'Speech']), /覆盖/);
  assert.equal(Host.prototype.stop, undefined);
});

test('独立的答案规则和进度模块兼容原有按章节、错题次数和题单保存的位置', () => {
  const rules = load('07_20_answer_rules.js', 'new AnswerRules()');
  assert.equal(rules.normalizeAnswerKeys('c，A、a'), 'AC');
  assert.equal(rules.isMultipleQuestion({answer:'A,B'}), true);
  assert.deepEqual([...rules.extractAnswerKeySet('False')], ['FALSE']);
  const progress = load('07_30_practice_progress.js', 'PracticeProgress');
  const scope = progress.restore({chapters:[{id:1, sections:[{id:2}]}]},
    {chapterId:'1', sectionId:'2', filterMode:'wrong', wrongCountFilter:'3+', index:-1});
  assert.equal(scope.currentIndex, 0);
  assert.equal(progress.chapterKey(scope), '["1","2"]');
  assert.equal(progress.key({...scope,currentBankId:7,currentPlaylistId:'p'}), '["7","1","2","wrong","3+","p",false]');
  const cache = new Map();
  const first = progress.read(cache, {read:()=>({positions:{q:4}})}, 7);
  assert.equal(progress.read(cache, null, '7'), first);
  assert.equal(first.positions.q, 4);
});

test('语音、检索、练习范围在预览与主实例间独立', () => {
  const store = load('06_30_state_store.js', 'QuizStateStore');
  const app = {};
  store.attach(app);
  app.speechToken = 5;
  app._searchSeq = 7;
  app.filterMode = 'favorite';
  const preview = Object.create(app);
  preview.speechToken++;
  preview._searchSeq++;
  preview.filterMode = 'all';
  assert.equal(preview.stateStore.speech.speechToken, 6);
  assert.equal(app.stateStore.speech.speechToken, 5);
  assert.equal(app.stateStore.search._searchSeq, 7);
  assert.equal(app.stateStore.practice.filterMode, 'favorite');
});
