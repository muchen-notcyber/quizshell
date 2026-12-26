/**
 * 题库切换、目录章节点击与题号跳转回归测试。
 * 覆盖：
 * 1. applyScopeAndRender 在隐形考官抽测状态下不得抛出 ReferenceError
 * 2. 目录点击题库卡片立即关闭抽屉、刷新题目与进度，并弹出跳转提示
 * 3. 在错题/收藏/章节/盲区/题单等子范围状态下点击 switchBank 或当前题库卡片可正确恢复全库
 * 4. 目录点击章节（练整章 / 无小节大章 / 小节）可正确退出盲区/题单并立即跳转
 * 5. 答题卡点击序号瓦片、jumpToScopeIndex、jumpToBankQuestion、jumpToQuestionById 立即退出隐形考官并显示目标题目
 * 6. 选择题库与背诵卡题库（recite_plus）互切后选项排版与角落进度角标同步正常
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

function parseMiniHtml(html, makeElFn) {
  const rootChildren = [];
  const tagRe = /<(div|span|button|strong|svg|p|i|b)\b([^>]*)>/gi;
  let m;
  while ((m = tagRe.exec(html))) {
    const node = makeElFn('');
    node.tagName = m[1].toUpperCase();
    const attrs = m[2];
    const clsM = /class="([^"]*)"/.exec(attrs);
    if (clsM) clsM[1].split(/\s+/).filter(Boolean).forEach(c => node._classes.add(c));
    node.className = [...node._classes].join(' ');
    const idM = /id="([^"]*)"/.exec(attrs);
    if (idM) node.id = idM[1];
    const dataRe = /data-([a-z0-9-]+)="([^"]*)"/g;
    let dm;
    while ((dm = dataRe.exec(attrs))) {
      const dk = dm[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      node.dataset[dk] = dm[2];
    }
    rootChildren.push(node);
  }
  return rootChildren;
}

function matchSelector(node, sel) {
  if (!sel) return false;
  if (sel.startsWith('.')) {
    return (node._classes && node._classes.has(sel.slice(1))) ||
      (typeof node.className === 'string' && node.className.split(/\s+/).includes(sel.slice(1)));
  }
  if (sel.startsWith('#')) return node.id === sel.slice(1);
  return false;
}

function makeEl(id = '') {
  const el = {
    id,
    tagName: 'DIV',
    dataset: {},
    style: { setProperty() {}, display: '', width: '' },
    _classes: new Set(),
    className: '',
    classList: {
      add(...a) { a.forEach(c => el._classes.add(c)); el.className = [...el._classes].join(' '); },
      remove(...a) { a.forEach(c => el._classes.delete(c)); el.className = [...el._classes].join(' '); },
      toggle(c, f) {
        const on = f !== undefined ? !!f : !el._classes.has(c);
        if (on) el._classes.add(c); else el._classes.delete(c);
        el.className = [...el._classes].join(' ');
        return on;
      },
      contains(c) { return el._classes.has(c); }
    },
    _listeners: {},
    addEventListener(ev, fn) { (el._listeners[ev] = el._listeners[ev] || []).push(fn); },
    click() {
      (el._listeners.click || []).forEach(fn =>
        fn({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} })
      );
    },
    setAttribute(k, v) {
      if (k.startsWith('data-')) {
        const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        el.dataset[dk] = String(v);
      }
    },
    getAttribute() { return null; },
    removeAttribute() {},
    children: [],
    parentElement: null,
    appendChild(c) {
      if (c && c._fragChildren) {
        c._fragChildren.forEach(x => el.appendChild(x));
      } else if (c) {
        c.parentElement = el;
        el.children.push(c);
      }
      return c;
    },
    insertBefore(c) { return el.appendChild(c); },
    removeChild() {},
    scrollIntoView() {},
    focus() {},
    querySelector(sel) { return el.querySelectorAll(sel)[0] || makeEl(); },
    querySelectorAll(sel) {
      const res = [];
      const seen = new Set();
      function walk(node) {
        for (const ch of (node.children || [])) {
          if (matchSelector(ch, sel) && !seen.has(ch)) {
            seen.add(ch);
            res.push(ch);
          }
          walk(ch);
        }
        if ((!node.children || node.children.length === 0) && node._htmlNodes) {
          for (const ch of node._htmlNodes) {
            if (matchSelector(ch, sel) && !seen.has(ch)) {
              seen.add(ch);
              res.push(ch);
            }
          }
        }
      }
      walk(el);
      return res;
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (matchSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    _innerHTML: '',
    _htmlNodes: [],
    get innerHTML() { return el._innerHTML; },
    set innerHTML(v) {
      el._innerHTML = String(v || '');
      el._htmlNodes = parseMiniHtml(el._innerHTML, makeEl);
      el.children = [];
    },
    textContent: '',
    value: ''
  };
  return el;
}

const domMap = new Map();
const getEl = (id) => {
  if (!domMap.has(id)) domMap.set(id, makeEl(id));
  return domMap.get(id);
};

// 创建可区分的 filter pills 以校验重置状态
const sheetFilterAll = makeEl();
sheetFilterAll.dataset.filter = 'all';
sheetFilterAll.classList.add('sheet-filter-pill', 'active');
const sheetFilterWrong = makeEl();
sheetFilterWrong.dataset.filter = 'wrong';
sheetFilterWrong.classList.add('sheet-filter-pill');

global.window = global;
global.window.addEventListener = () => {};
global.window.scrollTo = () => {};
global.requestAnimationFrame = (fn) => fn();
global.document = {
  head: makeEl('head'),
  documentElement: makeEl('html'),
  body: makeEl('body'),
  getElementById: getEl,
  querySelector: () => makeEl(),
  querySelectorAll: (sel) => {
    if (sel === '.sheet-filter-pill') return [sheetFilterAll, sheetFilterWrong];
    return [];
  },
  addEventListener: () => {},
  createElement: (tag) => {
    const e = makeEl();
    e.tagName = String(tag || 'div').toUpperCase();
    return e;
  },
  createDocumentFragment: () => ({
    _fragChildren: [],
    appendChild(c) { this._fragChildren.push(c); }
  })
};

global.localStorage = {
  _data: {},
  getItem(k) { return Object.prototype.hasOwnProperty.call(this._data, k) ? this._data[k] : null; },
  setItem(k, v) { this._data[k] = String(v); },
  removeItem(k) { delete this._data[k]; }
};

require('../builtin_bank.js');
require('../builtin_banks_extra.js');
eval(fs.readFileSync(path.join(__dirname, '../shell_importer.js'), 'utf8'));
const rawBanks = [global.BUILTIN_BANK, ...(global.BUILTIN_BANKS || [])].filter(Boolean);
const normBanks = rawBanks.map((b, i) => global.ShellImporter.normalizeBank(b, 'builtin_' + i));
global.QUESTION_BANKS = normBanks;

eval(fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8'));
eval(fs.readFileSync(path.join(__dirname, '../recite_plus.js'), 'utf8'));

console.log('=== 开始题库切换、目录跳转与序号直达回归测试 ===');

// 1. 隐形考官模式下调用 applyScopeAndRender 不得崩溃
{
  const app = new QuizApp();
  app._activeStealthQuestion = normBanks[0].questions[0];
  let err1 = null;
  try {
    app.applyScopeAndRender(false, { freshScope: true });
  } catch (e) {
    err1 = e;
  }
  assert.strictEqual(err1, null, '隐形考官激活时 applyScopeAndRender 不得抛出 ReferenceError');
  assert.strictEqual(app._activeStealthQuestion, null, 'freshScope 重建范围时应清除残留隐形抽测题');

  console.log('✓ 测试 1 通过: 隐形考官下 applyScopeAndRender 稳定无异常');
}

// 2. 目录点击题库卡片：立即关闭抽屉、更新题目/进度/角标，并展示跳转提示
{
  const app = new QuizApp();
  app.setFilter('wrong'); // 制造空错题过滤态 + 打开抽屉
  app._activeStealthQuestion = normBanks[0].questions[0];
  app.multiTempSelection = ['A'];
  app.openBankDrawer();
  assert.strictEqual(getEl('bank-drawer-overlay').classList.contains('open'), true, '打开目录抽屉后应处于 open 状态');

  const tabs = getEl('banks-tab-list').querySelectorAll('.bank-tab-item');
  assert.ok(tabs.length >= 2, '目录中应渲染至少 2 个题库项');

  const targetBankId = tabs[1].dataset.bankId;
  const targetBank = normBanks.find(b => String(b.id) === String(targetBankId));
  tabs[1].click();

  assert.strictEqual(String(app.currentBankId), String(targetBankId), '点击目录题库项必须切换 currentBankId');
  assert.strictEqual(app.filterMode, 'all', '切库应退出旧库的 wrong 过滤态');
  assert.strictEqual(app._activeStealthQuestion, null, '切库必须清空隐形抽测锁定');
  assert.deepStrictEqual(app.multiTempSelection, [], '切库必须清空未提交多选草稿');
  assert.strictEqual(getEl('bank-drawer-overlay').classList.contains('open'), false, '点击目录题库跳转后应立即关闭抽屉露出题面');
  assert.strictEqual(getEl('current-bank-name-tag').textContent, app.getBankShortName(targetBank), '顶部题库名称应立即同步更新');
  assert.ok(getEl('idx-tag').textContent.includes('/ ' + targetBank.questions.length + ' 题'), '题头总题数应立即更新为新题库题数');
  const toastEl = getEl('app-toast');
  const toastMsgEl = toastEl.querySelector('.app-toast-msg');
  assert.strictEqual(toastEl.classList.contains('show'), true, '切库后应显示 Toast 提示框');
  assert.ok(toastMsgEl && toastMsgEl.textContent.includes('已切换至'), '切库后应展示明确跳转提示');
  console.log('✓ 测试 2 通过: 目录点击题库立即跳转、关闭抽屉并提示:', toastMsgEl.textContent);

  // 子范围下再次点击当前题库，应回到该库全库并关闭抽屉
  app.openBankDrawer();
  app.currentChapterId = targetBank.chapters[0].id;
  app.applyScopeAndRender();
  app.openBankDrawer();
  const updatedTabs = getEl('banks-tab-list').querySelectorAll('.bank-tab-item');
  const activeTab = updatedTabs.find(t => String(t.dataset.bankId) === String(targetBankId));
  activeTab.click();
  assert.strictEqual(app.currentChapterId, 'all', '子范围下点击当前题库卡片应回到全库');
  assert.strictEqual(getEl('bank-drawer-overlay').classList.contains('open'), false, '再次点击当前题库也应关闭抽屉');
  console.log('✓ 测试 2b 通过: 子范围下点击当前题库卡片回到全库并关闭抽屉');
}

// 3. 目录点击「练整章」/「无小节大章」在题单模式下也能立即跳转章节（盲区练习已下线）
{
  const app = new QuizApp();
  const bank0 = normBanks[0];
  app.switchBank(bank0.id);

  app.openBankDrawer();
  const actionBtns = getEl('tree-chapters-list').querySelectorAll('.tree-chapter-action-btn');
  assert.ok(actionBtns.length >= 2, '应渲染章节「练整章」按钮');
  actionBtns[1].click();

  assert.strictEqual(String(app.currentChapterId), String(bank0.chapters[1].id), '必须立即切换到目标大章');
  assert.strictEqual(getEl('bank-drawer-overlay').classList.contains('open'), false, '点击章节跳转后应关闭目录抽屉');
  assert.ok(app.currentList.length < bank0.questions.length, '题目列表应立即更新为该章节范围');

  // 题单模式（题单现由 AI 诊断创建，没有手动入口）下点击章节同样不得停留在旧题单
  app.filterMode = 'playlist';
  app.currentPlaylistId = 'pl_tmp';
  app.openBankDrawer();
  const actionBtns2 = getEl('tree-chapters-list').querySelectorAll('.tree-chapter-action-btn');
  actionBtns2[0].click();
  assert.strictEqual(app.filterMode, 'all', '题单模式下点击目录章节必须退出 playlist 过滤');
  assert.strictEqual(app.currentPlaylistId, null, '必须清空 currentPlaylistId');
  assert.strictEqual(String(app.currentChapterId), String(bank0.chapters[0].id), '应立即跳转到目标大章');
  console.log('✓ 测试 3 通过: 题单模式下点击目录章节立即切换并渲染');
}

// 4. 答题卡点击序号瓦片、jumpToScopeIndex、jumpToBankQuestion、jumpToQuestionById 在隐形考官激活时也可立即跳转目标题
{
  const app = new QuizApp();
  const bank0 = normBanks[0];
  app.switchBank(bank0.id);

  // 4a. #sheet-tile-grid 点击序号瓦片
  app._activeStealthQuestion = bank0.questions[0];
  app.openSheetFullscreen();
  const tileGrid = getEl('sheet-tile-grid');
  const m = tileGrid.innerHTML.match(/data-idx="9"/);
  assert.ok(m, '答题卡应包含序号 10 (data-idx="9") 的瓦片');
  const fakeTile = makeEl();
  fakeTile.classList.add('sheet-tile');
  fakeTile.dataset.idx = '9';
  (tileGrid._listeners.click || []).forEach(fn => fn({ target: fakeTile }));

  assert.strictEqual(app._activeStealthQuestion, null, '点击答题卡序号跳转后必须清除隐形考官题');
  assert.strictEqual(app.currentIndex, 9, 'currentIndex 应立即变为 9');
  assert.strictEqual(String(app.getCurrentQuestion().id), String(bank0.questions[9].id), '当前题必须立即切换为第 10 题本体');
  assert.strictEqual(getEl('sheet-fullscreen-overlay').classList.contains('open'), false, '跳转后应关闭答题卡浮层');
  assert.ok(getEl('idx-tag').textContent.includes('10 /'), '题头序号应立即显示第 10 题');
  assert.strictEqual(getEl('corner-idx-text').textContent, `10/${bank0.questions.length}`, '角标序号应立即显示 10/总数');

  // 4b. jumpToScopeIndex / jumpToBankQuestion / jumpToQuestionById
  app._activeStealthQuestion = bank0.questions[0];
  app.jumpToScopeIndex(15);
  assert.strictEqual(app._activeStealthQuestion, null);
  assert.strictEqual(String(app.getCurrentQuestion().id), String(bank0.questions[15].id));

  const jumpTarget = bank0.questions[Math.min(120, bank0.questions.length - 1)];
  app.getCurrentBankAnswers()[jumpTarget.id] = { answered: true, isCorrect: true, selectedIndex: 0 };
  app._activeStealthQuestion = bank0.questions[0];
  app.jumpToBankQuestion(jumpTarget);
  assert.strictEqual(app._activeStealthQuestion, null);
  assert.strictEqual(String(app.getCurrentQuestion().id), String(jumpTarget.id));

  app._activeStealthQuestion = bank0.questions[0];
  app.jumpToQuestionById(bank0.questions[5].id);
  assert.strictEqual(app._activeStealthQuestion, null);
  assert.strictEqual(String(app.getCurrentQuestion().id), String(bank0.questions[5].id));
  console.log('✓ 测试 4 通过: 答题卡序号点击、jumpToScopeIndex、jumpToBankQuestion、jumpToQuestionById 全部即时跳转');
}

// 5. 选择题库与背诵卡题库（recite_plus）互切后，角标进度与 optionsList 展示恢复正常
{
  const app = new QuizApp();
  const choiceBank = normBanks[0];
  app.switchBank(choiceBank.id);

  const reciteBank = normBanks.find(
    b => String(b.id) !== String(choiceBank.id) &&
      b.questions[0] &&
      (b.questions[0].type === 'blank' || b.questions[0].type === 'essay')
  );
  assert.ok(reciteBank, '内置题库应包含纯背诵卡题库');

  app.jumpToScopeIndex(7);
  const savedChoiceId = app.getCurrentQuestion().id;
  app.switchBank(reciteBank.id);
  assert.strictEqual(getEl('options-list').style.display, 'block', '切换到背诵卡题库后应按 recite_plus 展示卡片容器');
  assert.strictEqual(
    getEl('corner-idx-text').textContent,
    `1/${reciteBank.questions.length}`,
    '切换到背诵卡题库后悬浮角标序号必须同步更新'
  );

  app.switchBank(choiceBank.id);
  assert.strictEqual(getEl('options-list').style.display, '', '从背诵卡题库切回选择题库时应重置 optionsList.style.display');
  assert.strictEqual(app.getCurrentQuestion().id, savedChoiceId, '切回选择题库后应接着做离开时的题');
  assert.strictEqual(
    getEl('corner-idx-text').textContent,
    `8/${choiceBank.questions.length}`,
    '切回选择题库后悬浮角标序号应同步更新'
  );
  app.switchBank(reciteBank.id);
  const progress = app.getPracticeProgress(choiceBank.id);
  assert.strictEqual(progress.last.index, 7);
  progress.positions = {};
  app.switchBank(choiceBank.id, { resetScopeIfSame: false, showToast: false });
  assert.strictEqual(app.getCurrentQuestion().id, savedChoiceId, '旧记录只有题号时，切库仍应续到上次位置');
  console.log('✓ 测试 5 通过: 背诵卡题库与选择题库互切后序号展示与选项容器样式一致');
}

// 6. 章节和错题分级独立记忆，刷新后仍按题目 ID 恢复。
{
  const app = new QuizApp();
  const bank = normBanks[0];
  app.switchBank(bank.id);
  app.currentChapterId = 'all';
  app.currentSectionId = null;
  app.setFilter('all', { fresh: true });
  app.jumpToScopeIndex(10);
  const fullQuestionId = app.getCurrentQuestion().id;

  const chapter = bank.chapters.find(ch => bank.questions.filter(q => String(q.chapterId) === String(ch.id)).length > 8);
  assert.ok(chapter, '题库需要一个能够保存独立进度的章节');
  app.openBankDrawer();
  const chapterIndex = bank.chapters.indexOf(chapter);
  getEl('tree-chapters-list').querySelectorAll('.tree-chapter-action-btn')[chapterIndex].click();
  app.jumpToScopeIndex(5);
  const chapterQuestionId = app.getCurrentQuestion().id;
  app.openBankDrawer();
  getEl('quick-all-btn').click();
  assert.strictEqual(app.getCurrentQuestion().id, fullQuestionId, '返回全库时应恢复原题');
  app.openBankDrawer();
  getEl('tree-chapters-list').querySelectorAll('.tree-chapter-action-btn')[chapterIndex].click();
  assert.strictEqual(app.getCurrentQuestion().id, chapterQuestionId, '返回章节时应恢复原题');

  app.currentList.slice(0, 4).forEach((q, index) => { app.getCurrentBankWrongCounts()[q.id] = index < 2 ? 1 : 3; });
  app.flushSaveBankWrongCounts();
  app.setFilter('wrong', { fresh: true, wrongCountFilter: '3+' });
  assert.strictEqual(app.currentList.length, 2, '只应显示错 3 次及以上的两题');
  app.jumpToScopeIndex(1);
  const wrongQuestionId = app.getCurrentQuestion().id;
  app.setFilter('all');
  assert.strictEqual(app.getCurrentQuestion().id, chapterQuestionId, '退出错题时应恢复章节原题');
  app.setFilter('wrong');
  assert.strictEqual(app.wrongCountFilter, '3+');
  assert.strictEqual(app.getCurrentQuestion().id, wrongQuestionId);

  const reopened = new QuizApp();
  assert.strictEqual(reopened.currentChapterId, chapter.id);
  assert.strictEqual(reopened.filterMode, 'wrong');
  assert.strictEqual(reopened.wrongCountFilter, '3+');
  assert.strictEqual(reopened.getCurrentQuestion().id, wrongQuestionId, '重新打开应续上先前的错题');
  console.log('✓ 测试 6 通过: 全库、章节和错题分别记录上次浏览的题目');
}

console.log('\n🎉 全部 6 项题库/目录/序号跳转回归测试通过！');
