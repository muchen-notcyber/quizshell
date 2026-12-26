/**
 * 专项验证：
 * 1. 错题板块优化：
 *    - 在错题里面按照错题的次数进行分类（全部 / 错 1 次 / 错 2 次 / 错 3 次及以上）
 *    - 错题选择答案的时候不自动移除这个错题
 * 2. 背题模式单独拿出来，放在工具左侧
 * 3. 左上角点开之后的导入题库和在线题库下载放入设置里面
 * 4. 左上角抽屉阶梯状折叠与排版降噪
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

// 1. 静态检查 HTML 结构
const htmlPath = path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');

console.log('=== 1. HTML 静态结构检查 ===');

// 检查错题做错频次分类容器与胶囊
assert(html.includes('id="wrong-filter-bar"'), '必须包含 wrong-filter-bar 错题分类容器');
assert(html.includes('data-count-filter="all"'), '必须包含全部错题分类按钮');
assert(html.includes('data-count-filter="1"'), '必须包含做错1次分类按钮');
assert(html.includes('data-count-filter="2"'), '必须包含做错2次分类按钮');
assert(html.includes('data-count-filter="3+"'), '必须包含做错3次及以上分类按钮');
console.log('✓ 错题做错频次分类二级条结构正确');

// 背题保留独立入口，工具位于顶部筛选胶囊。
const reciteIdx = html.indexOf('id="toggle-recite-btn"');
const capsuleIdx = html.indexOf('class="practice-header-capsule"');
const moreIdx = html.indexOf('id="practice-more"');
const progressIdx = html.indexOf('id="compact-progress-text"');
assert(reciteIdx !== -1, '必须包含独立的 toggle-recite-btn');
assert(capsuleIdx !== -1 && capsuleIdx < moreIdx && moreIdx < progressIdx, '工具入口必须在顶部筛选胶囊内');
// 检查下拉列表中不再有重复的 toggle-recite-btn
const dropdownStart = html.indexOf('id="question-more-dropdown"');
const dropdownEnd = html.indexOf('</div>', dropdownStart);
const dropdownHtml = html.substring(dropdownStart, dropdownEnd);
assert(!dropdownHtml.includes('id="toggle-recite-btn"'), '工具下拉列表中不能包含重复的 toggle-recite-btn');
console.log('✓ 背题模式保留独立入口，工具位于顶部筛选胶囊');

// 检查左上角抽屉结构：不应包含在线题库与导入题库按钮组 (drawer-import-group)
const bankDrawerStart = html.indexOf('id="bank-drawer-overlay"');
const bankDrawerEnd = html.indexOf('id="settings-drawer-overlay"');
const bankDrawerHtml = html.substring(bankDrawerStart, bankDrawerEnd);

assert(!bankDrawerHtml.includes('id="drawer-cloud-bank-btn"'), '左侧题库抽屉不得包含在线题库下载按钮');
assert(!bankDrawerHtml.includes('id="drawer-import-bank-btn"'), '左侧题库抽屉不得包含导入题库包按钮');
assert(!bankDrawerHtml.includes('id="drawer-import-group"'), '左侧题库抽屉不得包含导入按钮组');
assert(bankDrawerHtml.includes('class="drawer-step-accordion"'), '左侧抽屉必须包含阶梯状手风琴折叠栏');
console.log('✓ 左侧题库抽屉已移除导入和在线题库，并采用阶梯状折叠排版');

// 检查设置抽屉中包含在线题库与导入题库
const settingsDrawerStart = html.indexOf('id="settings-drawer-overlay"');
const settingsDrawerHtml = html.substring(settingsDrawerStart);
assert(settingsDrawerHtml.includes('id="settings-act-cloud-bank"'), '设置中心必须包含在线题库下载');
assert(settingsDrawerHtml.includes('id="settings-act-import-bank"'), '设置中心必须包含导入题库包');
console.log('✓ 设置中心包含置顶的在线题库下载与导入题库包');

// 检查生词本入口与词量统计。
assert(html.includes('id="filter-vocab-btn"'), '顶部胶囊栏必须包含生词本专属胶囊入口');
assert(!html.includes('id="question-vocab-btn"'), '生词本只在顶部保留一个常用入口');
assert(html.includes('id="vocab-total-pill"'), '生词本内应保留词量统计');
console.log('✓ 生词本集中在顶部，词量统计保留在面板内');

// 2. 模拟运行 App 逻辑检查
console.log('\n=== 2. App 运行与业务逻辑检查 ===');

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

// 加载内置题库与 app.js
require('../builtin_bank.js');
global.QUESTION_BANKS = [global.BUILTIN_BANK];
const appCode = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf-8');
eval(appCode);

const app = new QuizApp();
const bank = app.getCurrentBank();
assert(bank && bank.questions && bank.questions.length > 0, '当前题库应包含题目');

console.log(`当前测试题库: ${bank.name}, 共 ${bank.questions.length} 题`);

// 制造错题场景：让第 1 题做错 1 次，第 2 题做错 2 次，第 3 题做错 3 次
const q1 = bank.questions[0];
const q2 = bank.questions[1];
const q3 = bank.questions[2];

// 清除历史
app.wrongCountsMap[bank.id] = {};
app.userAnswersMap[bank.id] = {};

// q1 错 1 次
app.wrongCountsMap[bank.id][q1.id] = 1;
app.userAnswersMap[bank.id][q1.id] = { selected: 'B', answered: true, isCorrect: false };

// q2 错 2 次
app.wrongCountsMap[bank.id][q2.id] = 2;
app.userAnswersMap[bank.id][q2.id] = { selected: 'C', answered: true, isCorrect: false };

// q3 错 3 次
app.wrongCountsMap[bank.id][q3.id] = 3;
app.userAnswersMap[bank.id][q3.id] = { selected: 'D', answered: true, isCorrect: false };

// 切换到错题模式
app.filterMode = 'wrong';
app.wrongCountFilter = 'all';
app.applyScopeAndRender();

assert.strictEqual(app._wrongCountStats.all, 3, '错题总数应为 3');
assert.strictEqual(app._wrongCountStats.once, 1, '做错1次数量应为 1');
assert.strictEqual(app._wrongCountStats.twice, 1, '做错2次数量应为 1');
assert.strictEqual(app._wrongCountStats.multi, 1, '做错3次及以上数量应为 1');
assert.strictEqual(app.currentList.length, 3, '全部错题列表长度应为 3');
console.log('✓ 错题次数统计与全部错题列表正确');

// 测试错 1 次分类筛选
app.wrongCountFilter = '1';
app.applyScopeAndRender();
assert.strictEqual(app.currentList.length, 1, '错 1 次分类下应只有 1 题');
assert.strictEqual(app.currentList[0].id, q1.id, '应为 q1');
console.log('✓ 筛选【错 1 次】分类正确');

// 测试错 2 次分类筛选
app.wrongCountFilter = '2';
app.applyScopeAndRender();
assert.strictEqual(app.currentList.length, 1, '错 2 次分类下应只有 1 题');
assert.strictEqual(app.currentList[0].id, q2.id, '应为 q2');
console.log('✓ 筛选【错 2 次】分类正确');

// 测试错 3 次及以上分类筛选
app.wrongCountFilter = '3+';
app.applyScopeAndRender();
assert.strictEqual(app.currentList.length, 1, '错 3 次及以上分类下应只有 1 题');
assert.strictEqual(app.currentList[0].id, q3.id, '应为 q3');
console.log('✓ 筛选【错 3 次及以上】分类正确');

// 核心功能验证：在错题模式下选择正确答案，【不自动移除错题】！
console.log('\n--- 核心验证：做错题选对答案时不自动移除 ---');
app.wrongCountFilter = 'all';
app.applyScopeAndRender();
assert.strictEqual(app.currentList.length, 3);

// 模拟用户做第 1 题，并选择了正确答案
const correctAns = String(q1.answer).trim();
console.log(`对题目 ${q1.id} 提交正确答案: ${correctAns}`);
// 模拟答对：answers[q1.id].isCorrect = true
app.userAnswersMap[bank.id][q1.id] = {
  selected: correctAns,
  answered: true,
  isCorrect: true,
  wrongCount: 1 // 做错次数保留！
};

// 重新应用过滤（例如切换题目、刷新列表）
app.applyScopeAndRender();

// 核心断言：虽然刚刚选了正确答案，但这道题因为曾经做错过，依然保留在错题本中！
assert(app.currentList.some(q => q.id === q1.id), '选了正确答案后，该题目必须依然保留在错题列表中！');
assert.strictEqual(app.currentList.length, 3, '错题列表题数必须保持为 3，不得自动减少！');
console.log('✓ 验证成功：错题选择答案（哪怕做对）时，绝不自动移出错题本！');

// 验证只有手动清除才会移出
console.log('\n--- 核心验证：点击清除错题时才真正移出 ---');
app.clearQuestionWrongRecord(q1.id);
app.applyScopeAndRender();
assert.strictEqual(app.currentList.length, 2, '手动清除错题后，错题列表题数应减少为 2');
assert(!app.currentList.some(q => q.id === q1.id), 'q1 应该已被移出错题本');
console.log('✓ 验证成功：手动点击清除此错题后正确移出！');

console.log('\n--- 核心验证：生词本顶部常驻入口 ---');
app.applyScopeAndRender();
assert.strictEqual(app.dom.filterVocabBtn.style.display, 'inline-flex', '顶部生词本胶囊应常驻置顶显示');

// 切换至英语题库
bank.name = '轮机英语强化题库';
bank.isEnglish = true;
app.userVocabList = [
  { word: 'bearing', translation: '轴承' },
  { word: 'valve', translation: '阀件' }
];

app.applyScopeAndRender();
assert.strictEqual(app.dom.filterVocabBtn.style.display, 'inline-flex', '英语题库下顶部生词本胶囊必须直接显示');
assert.strictEqual(app.dom.vocabTotalPill.textContent, '2 词', '生词本内部数量必须实时同步');
console.log('✓ 英语题库下生词本入口常驻，面板词数正确');

console.log('\n🎉 所有新特性与需求专项验证全部 100% 通过！');
