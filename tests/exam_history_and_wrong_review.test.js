// tests/exam_history_and_wrong_review.test.js
// 专项回归测试：模拟考试保存每次模考记录、题目与错题回看、跨卷错题汇总、备份保留与旧版兼容
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { TextEncoder, TextDecoder } = require('util');

const ROOT = path.resolve(__dirname, '..');

function createDomSandbox(options = {}) {
  const domMap = new Map();
  const lsData = Object.assign({}, options.initialLs || {});
  let quotaExceeded = Boolean(options.quotaExceeded);

  function makeEl(id = '', tag = 'DIV') {
    const el = {
      id,
      tagName: String(tag).toUpperCase(),
      dataset: {},
      style: {
        setProperty() {},
        display: (id === 'shell-empty-state' || id === 'onboarding-screen' || id === 'text-select-trans-card') ? 'none' : ''
      },
      _classes: new Set(),
      className: '',
      classList: {
        add(...a) { a.forEach(c => { if (c) el._classes.add(c); }); el.className = [...el._classes].join(' '); },
        remove(...a) { a.forEach(c => el._classes.delete(c)); el.className = [...el._classes].join(' '); },
        toggle(c, f) {
          const on = f !== undefined ? !!f : !el._classes.has(c);
          if (on) el._classes.add(c); else el._classes.delete(c);
          el.className = [...el._classes].join(' ');
          return on;
        },
        contains(c) { return el._classes.has(c); }
      },
      _attrs: {},
      _listeners: {},
      addEventListener(ev, fn) { (el._listeners[ev] = el._listeners[ev] || []).push(fn); },
      removeEventListener(ev, fn) {
        if (!el._listeners[ev]) return;
        el._listeners[ev] = el._listeners[ev].filter(f => f !== fn);
      },
      click() {
        const evt = { target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} };
        (el._listeners.click || []).forEach(fn => fn(evt));
      },
      setAttribute(k, v) {
        el._attrs[k] = String(v);
        if (k.startsWith('data-')) {
          const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          el.dataset[dk] = String(v);
        }
        if (k === 'id') el.id = String(v);
        if (k === 'class') {
          el._classes = new Set(String(v).split(/\s+/).filter(Boolean));
          el.className = [...el._classes].join(' ');
        }
      },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(el._attrs, k) ? el._attrs[k] : null; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(el._attrs, k); },
      removeAttribute(k) { delete el._attrs[k]; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; },
      getContext() {
        return {
          setTransform() {}, clearRect() {}, scale() {}, save() {}, restore() {},
          beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc() {}, fill() {},
          createLinearGradient() { return { addColorStop() {} }; },
          measureText(t) { return { width: String(t || '').length * 14 }; },
          fillText() {}, fillRect() {}, closePath() {}
        };
      },
      children: [],
      parentElement: null,
      appendChild(c) {
        if (c && c._isFragment) {
          c.children.forEach(sc => { sc.parentElement = el; el.children.push(sc); });
        } else if (c) {
          c.parentElement = el;
          el.children.push(c);
        }
        return c;
      },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
      focus() {},
      blur() {},
      scrollIntoView() {},
      scrollTo() {},
      value: '',
      textContent: '',
      _innerHTML: '',
      get innerHTML() { return el._innerHTML; },
      set innerHTML(v) { el._innerHTML = String(v || ''); if (!v) el.children = []; },
      disabled: false,
      checked: false,
      offsetWidth: 400,
      offsetHeight: 300,
      scrollHeight: 300,
      clientWidth: 400,
      clientHeight: 300
    };
    return el;
  }

  function getEl(id) {
    if (!domMap.has(id)) domMap.set(id, makeEl(id));
    return domMap.get(id);
  }

  const localStorage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(lsData, k) ? lsData[k] : null; },
    setItem(k, v) {
      if (quotaExceeded) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      lsData[k] = String(v);
    },
    removeItem(k) { delete lsData[k]; },
    key(i) { return Object.keys(lsData)[i] || null; },
    get length() { return Object.keys(lsData).length; }
  };

  const doc = {
    readyState: 'complete',
    body: makeEl('body', 'BODY'),
    documentElement: makeEl('html', 'HTML'),
    getElementById: getEl,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeEl('', tag),
    createDocumentFragment: () => ({ _isFragment: true, children: [], appendChild(c) { this.children.push(c); return c; } }),
    addEventListener() {},
    removeEventListener() {},
    hidden: false
  };
  doc.body.setAttribute('data-theme', 'light');

  const ctx = {
    window: null,
    document: doc,
    localStorage,
    navigator: { userAgent: 'node-test', clipboard: { writeText: async () => {} } },
    location: { protocol: 'http:', hostname: 'localhost', href: 'http://localhost/' },
    TextEncoder,
    TextDecoder,
    URL,
    Blob: class {},
    CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    Event: class { constructor(type) { this.type = type; } },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout, clearTimeout, setInterval, clearInterval,
    console,
    QUESTION_BANKS: options.banks || [],
    BUILTIN_BANKS: options.banks || [],
    BUILTIN_BANK: (options.banks && options.banks[0]) || { id: 'empty', name: 'empty', chapters: [], questions: [] },
    MARINE_DICT: {},
    alert() {},
    confirm: () => true
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.window.addEventListener = () => {};
  ctx.window.removeEventListener = () => {};
  ctx.window.dispatchEvent = () => true;
  ctx.window.scrollTo = () => {};
  ctx.window.scrollBy = () => {};
  ctx.window.getSelection = () => ({ isCollapsed: true, toString: () => '', removeAllRanges() {} });
  ctx.__setQuotaExceeded = (flag) => { quotaExceeded = Boolean(flag); };
  ctx.__lsData = lsData;
  return ctx;
}

function makeTestBanks() {
  return [
    {
      id: 'bank_exam',
      name: '轮机工程测试题库',
      shortName: '轮机工程',
      chapters: [
        { id: 'c1', title: '第一章 船舶柴油机', questionCount: 4 },
        { id: 'c2', title: '第二章 船舶辅机', questionCount: 2 }
      ],
      questions: [
        {
          id: 'q1',
          chapterId: 'c1',
          chapterTitle: '第一章 船舶柴油机',
          type: 'single',
          question: '四冲程柴油机一个工作循环曲轴转角为（ ）。',
          options: [{ key: 'A', text: '180°' }, { key: 'B', text: '360°' }, { key: 'C', text: '720°' }, { key: 'D', text: '540°' }],
          answer: 'C',
          analysis: '四冲程柴油机曲轴旋转两圈即 720° 完成一次循环。'
        },
        {
          id: 'q2',
          chapterId: 'c1',
          chapterTitle: '第一章 船舶柴油机',
          type: 'single',
          question: '柴油机气缸套冷却水一般采用（ ）。',
          options: [{ key: 'A', text: '海水' }, { key: 'B', text: '淡水' }, { key: 'C', text: '润滑油' }, { key: 'D', text: '重油' }],
          answer: 'B',
          analysis: '闭式淡水冷却可防结垢与腐蚀。'
        },
        {
          id: 'q3',
          chapterId: 'c1',
          chapterTitle: '第一章 船舶柴油机',
          type: 'multiple',
          question: '柴油机燃油喷射系统的主要组成包括（ ）。',
          options: [{ key: 'A', text: '喷油泵' }, { key: 'B', text: '喷油器' }, { key: 'C', text: '高压油管' }, { key: 'D', text: '空气瓶' }],
          answer: 'ABC',
          analysis: '喷油泵、高压油管和喷油器是燃油喷射系统三大核心部件。'
        },
        {
          id: 'q4',
          chapterId: 'c1',
          chapterTitle: '第一章 船舶柴油机',
          type: 'single',
          question: '用于衡量柴油机机械负荷的重要参数是（ ）。',
          options: [{ key: 'A', text: '最高爆发压力' }, { key: 'B', text: '排气温度' }, { key: 'C', text: '滑油温度' }, { key: 'D', text: '扫气压力' }],
          answer: 'A',
          analysis: '最高爆发压力 pz 决定曲柄连杆机构承受的机械负荷。'
        },
        {
          id: 'q5',
          chapterId: 'c2',
          chapterTitle: '第二章 船舶辅机',
          type: 'single',
          question: '往复泵启动前必须（ ）。',
          options: [{ key: 'A', text: '关闭排出阀' }, { key: 'B', text: '开启吸入与排出阀' }, { key: 'C', text: '全关吸入阀' }, { key: 'D', text: '抽真空' }],
          answer: 'B',
          analysis: '容积式泵绝不允许憋压启动，排出阀必须开启。'
        },
        {
          id: 'q6',
          chapterId: 'c2',
          chapterTitle: '第二章 船舶辅机',
          type: 'single',
          question: '离心泵调节流量最常用且经济的方法是调节（ ）。',
          options: [{ key: 'A', text: '吸入阀' }, { key: 'B', text: '排出阀' }, { key: 'C', text: '安全阀' }, { key: 'D', text: '空气阀' }],
          answer: 'B',
          analysis: '离心泵通过节流排出阀调节工况点，不可关小吸入阀以免汽蚀。'
        }
      ]
    }
  ];
}

function bootApp(ctx) {
  const code = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  vm.runInNewContext(code, ctx, { filename: 'app.js' });
  ctx.bootQuizApp();
  if (ctx._bootCheckTimer) ctx.clearInterval(ctx._bootCheckTimer);
  return ctx.app;
}

test('模考记录保存、单次错题/整卷回看、历次汇总、删除、旧版兼容与备份同步', async (t) => {
  const ctx = createDomSandbox({ banks: makeTestBanks() });
  const app = bootApp(ctx);
  assert.ok(app, 'QuizApp 应成功启动');

  // 预置两条同题库不同章节的模考，验证每次记录完整落盘
  await t.test('1. 交卷后保存完整模考记录快照（题序、作答、错题、未答）并同步更新统计', () => {
    app.examConfig = { scope: 'custom', count: 'all', durationMin: 30 };
    app.examSelectedChapters = ['c1'];
    app.startExam();
    assert.strictEqual(app.examSession.view, 'running');
    assert.strictEqual(app.examSession.questions.length, 4);

    // 按题 ID 精确作答：q1 答对，q2 答错，q3 多选答对，q4 留空未答
    const qs = app.examSession.questions;
    const idxOf = (id) => qs.findIndex(q => q.id === id);

    app.examSession.currentIndex = idxOf('q1');
    app.handleExamOptionClick('C');

    app.examSession.currentIndex = idxOf('q2');
    app.handleExamOptionClick('A'); // 正解 B，错选 A

    app.examSession.currentIndex = idxOf('q3');
    app.handleExamOptionClick('A');
    app.handleExamOptionClick('B');
    app.handleExamOptionClick('C');

    app.submitExam(false);
    assert.strictEqual(app.examSession.view, 'result');
    assert.strictEqual(app.examSession.result.correct, 2);
    assert.strictEqual(app.examSession.result.wrong, 1);
    assert.strictEqual(app.examSession.result.blank, 1);
    assert.strictEqual(app.examSession.result.score, 50);

    const hist = app.getExamHistory();
    assert.strictEqual(hist.length, 1, '第 1 次模考后应保存 1 条记录');
    const rec1 = hist[0];
    assert.ok(rec1.id && rec1.id.startsWith('exam_'), '记录必须包含唯一 id');
    assert.ok(rec1.scopeName.includes('船舶柴油机'), '记录必须包含范围名称');
    assert.strictEqual(rec1.questionIds.length, 4);
    assert.deepStrictEqual(Array.from(rec1.wrongIds), ['q2']);
    assert.deepStrictEqual(Array.from(rec1.blankIds), ['q4']);
    assert.strictEqual(rec1.answers.q2, 'A');
    assert.strictEqual(rec1.answers.q4, undefined);

    // 成绩单清单 HTML 应展示错题 q2 和未答 q4
    assert.ok(app.dom.examResultQList.innerHTML.includes('data-exam-qid="q2"'));
    assert.ok(app.dom.examResultQList.innerHTML.includes('data-exam-qid="q4"'));
    assert.strictEqual(app.dom.examResultQList.innerHTML.includes('data-exam-qid="q1"'), false, '默认错题筛选下不应包含答对题 q1');

    // 从成绩单点击第 2 题直达错题解析
    app.jumpToExamReviewQuestion('q2', true);
    assert.strictEqual(app.examSession.view, 'review');
    assert.strictEqual(app.examSession.reviewWrongOnly, true);
    assert.strictEqual(app.getExamActiveList()[app.getExamActiveIndex()].id, 'q2');
    assert.strictEqual(app.dom.examUserAnswer.textContent, 'A');
    assert.strictEqual(app.dom.examCorrectAnswer.textContent, 'B');

    // 在回顾态下切换「整卷回顾」，应保留当前所在题 q2
    app.toggleExamReviewFilter(false);
    assert.strictEqual(app.examSession.reviewWrongOnly, false);
    assert.strictEqual(app.examSession.reviewList.length, 4);
    assert.strictEqual(app.getExamActiveList()[app.getExamActiveIndex()].id, 'q2');

    app.exitExam();
  });

  await t.test('2. 第二次模考后可回看任意一次记录的错题/整卷，并支持跨卷汇总全部模考错题', () => {
    app.examConfig = { scope: 'custom', count: 'all', durationMin: 60 };
    app.examSelectedChapters = ['c2'];
    app.startExam();
    const qs2 = app.examSession.questions;
    const idxOf = (id) => qs2.findIndex(q => q.id === id);

    app.examSession.currentIndex = idxOf('q5');
    app.handleExamOptionClick('A'); // 正解 B，错选 A

    app.examSession.currentIndex = idxOf('q6');
    app.handleExamOptionClick('B'); // 正解 B，答对

    app.submitExam(false);
    app.exitExam();

    const hist = app.getExamHistory();
    assert.strictEqual(hist.length, 2, '两次模考应累计保存 2 条记录');
    const [rec1, rec2] = hist;

    // 回看第 1 次模考的错题与未答
    const okOpen = app.openExamRecord(rec1.id, 'wrong');
    assert.strictEqual(okOpen, true);
    assert.strictEqual(app.examSession.view, 'review');
    assert.strictEqual(app.examSession.isHistoryReplay, true);
    assert.strictEqual(app.examSession.reviewWrongOnly, true);
    const revIds1 = app.getExamActiveList().map(q => q.id).sort();
    assert.deepStrictEqual(Array.from(revIds1), ['q2', 'q4']);

    // 回看第 2 次模考的成绩单与整卷
    app.openExamRecord(rec2.id, 'result');
    assert.strictEqual(app.examSession.view, 'result');
    assert.strictEqual(app.examSession.result.score, 50);
    app.openExamRecord(rec2.id, 'all');
    assert.strictEqual(app.getExamActiveList().length, 2);

    // 跨次汇总全部模考错题：q2, q4, q5（去重共 3 题）
    const okAgg = app.openAllHistoryWrongReview();
    assert.strictEqual(okAgg, true);
    assert.strictEqual(app.examSession.isHistoryAggregate, true);
    const aggIds = app.getExamActiveList().map(q => q.id).sort();
    assert.deepStrictEqual(Array.from(aggIds), ['q2', 'q4', 'q5']);
    assert.strictEqual(app.examSession.answers.q5, 'A');
    assert.strictEqual(app.examSession.answers.q2, 'A');

    app.exitExam();
  });

  await t.test('3. 模考记录界面渲染、旧版无快照记录兼容与删除记录', () => {
    // 注入一条旧版格式记录（不含 id/questionIds）
    const raw = app.getExamHistory();
    raw.unshift({ t: 1700000000000, score: 80, total: 10, correct: 8, wrong: 2, blank: 0, usedSec: 300 });
    app.saveExamHistory(raw);

    app.openExamSetup('history');
    assert.strictEqual(app.examSetupActiveTab, 'history');
    const html = app.dom.examHistoryList.innerHTML;
    assert.ok(html.includes('旧版记录仅保留成绩与时间'), '旧版无快照记录应平滑渲染提示');
    assert.ok(html.includes('看错题 (2)'), '第1次完整记录应显示看错题按钮');
    assert.ok(html.includes('看错题 (1)'), '第2次完整记录应显示看错题按钮');
    assert.ok(app.dom.examHistorySummary.innerHTML.includes('集中回顾全部模考错题'), '汇总区应显示集中回顾错题按钮');

    // 删除最新一条完整记录
    const latestRec = app.getExamHistory().find(r => r && r.id && r.wrongIds && r.wrongIds.includes('q5'));
    assert.ok(latestRec);
    const deleted = app.deleteExamHistoryRecord(latestRec.id);
    assert.strictEqual(deleted, true);
    assert.strictEqual(app.getExamHistory().some(r => r.id === latestRec.id), false);

    app.closeExamSetup();
  });

  await t.test('4. 备份导出与恢复/融合完整保留模考记录与错题快照', () => {
    const payload = app.buildBackupPayload();
    const bankData = payload.banks && payload.banks.bank_exam;
    assert.ok(bankData && Array.isArray(bankData.examHistory));
    const detailed = bankData.examHistory.find(h => Array.isArray(h.questionIds) && h.questionIds.length > 0);
    assert.ok(detailed, '备份数据应包含完整 questionIds 快照');
    assert.deepStrictEqual(Array.from(detailed.wrongIds), ['q2']);
    assert.strictEqual(detailed.answers.q2, 'A');

    // 在新沙箱中导入该备份并验证可立即回看历史错题
    const ctx2 = createDomSandbox({ banks: makeTestBanks() });
    const app2 = bootApp(ctx2);
    const res = app2.applyBackupPayload(payload, { mode: 'replace' });
    assert.strictEqual(res.appliedBanks.includes('bank_exam'), true);

    const restored = app2.getExamHistory('bank_exam').find(h => Array.isArray(h.questionIds));
    assert.ok(restored, '导入后应完整恢复模考题目快照');
    const opened = app2.openExamRecord(restored.id, 'wrong');
    assert.strictEqual(opened, true);
    assert.deepStrictEqual(Array.from(app2.getExamActiveList().map(q => q.id).sort()), ['q2', 'q4']);
  });
});
