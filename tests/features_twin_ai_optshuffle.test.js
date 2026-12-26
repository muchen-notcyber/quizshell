// tests/features_twin_ai_optshuffle.test.js
// 专项覆盖测试：
// 1. 易混辨析默认隐藏与按需展开（含与选项乱序联动）
// 2. 选项乱序（练习 + 背题 + 全真模考 + 豁免规则 + 存档兼容 + 错题卡）
// 3. AI 助教完整链路修复（URL/Key清洗、SSE末行、伪Content-Type、推理字段、200内嵌错误、
//    extractJson抗干扰、自由文本降级、上限提示、多选不误报冲突、8500%修正、防[object Object]、缓存维度）

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { TextEncoder, TextDecoder } = require('util');

console.log('=== 开始三项更新专项与回归验证测试 ===\n');

function createEl(id = '') {
  const listeners = {};
  const attrs = {};
  return {
    id,
    tagName: 'DIV',
    value: '',
    checked: false,
    disabled: false,
    dataset: {},
    style: {
      setProperty: () => {},
      display: '',
      width: ''
    },
    classList: {
      _set: new Set(),
      add(...xs) { xs.forEach(x => this._set.add(x)); },
      remove(...xs) { xs.forEach(x => this._set.delete(x)); },
      toggle(c, force) {
        if (typeof force !== 'undefined') {
          if (force) this._set.add(c); else this._set.delete(c);
          return Boolean(force);
        }
        if (this._set.has(c)) { this._set.delete(c); return false; }
        this._set.add(c); return true;
      },
      contains(c) { return this._set.has(c); }
    },
    _children: [],
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    click() {
      (listeners.click || []).forEach(fn => fn({ stopPropagation() {}, preventDefault() {} }));
    },
    querySelector(sel) {
      if (sel === 'span') return this._spanEl || (this._spanEl = createEl(id + ':span'));
      if (sel.startsWith('#')) return createEl(sel.slice(1));
      if (sel.startsWith('.')) {
        const cls = sel.slice(1).split('.')[0];
        const found = this._children.find(c => c.classList && c.classList.contains(cls));
        return found || null;
      }
      return null;
    },
    querySelectorAll: () => [],
    closest: () => createEl(),
    insertBefore: () => {},
    insertAdjacentHTML: () => {},
    appendChild(child) {
      if (child && child._children) {
        this._children.push(...child._children);
      } else if (child) {
        this._children.push(child);
      }
    },
    removeChild: () => {},
    remove: () => {},
    cloneNode() {
      const c = createEl(id);
      c.innerText = this.innerText || this.innerHTML.replace(/<[^>]*>/g, '');
      return c;
    },
    scrollIntoView: () => {},
    focus: () => {},
    blur: () => {},
    _innerHTML: '',
    get innerHTML() { return this._innerHTML; },
    set innerHTML(val) {
      this._innerHTML = String(val == null ? '' : val);
      if (this._innerHTML === '') this._children = [];
    },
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
    toDataURL: () => 'data:image/png;base64,mockImg',
    toBlob: (cb) => cb ? cb({}) : null
  };
}

const elMap = {};
global.window = global;
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;
global.window.addEventListener = () => {};
global.window.removeEventListener = () => {};
global.window.scrollTo = () => {};
global.window.devicePixelRatio = 2;
global.window.innerWidth = 1024;
global.window.innerHeight = 768;

global.document = {
  head: createEl('head'),
  documentElement: createEl('html'),
  body: createEl('body'),
  getElementById: (id) => {
    if (!elMap[id]) elMap[id] = createEl(id);
    return elMap[id];
  },
  querySelector: () => createEl(),
  querySelectorAll: () => [],
  addEventListener: () => {},
  removeEventListener: () => {},
  createElement: (tag) => createEl(tag),
  createDocumentFragment: () => ({
    _children: [],
    appendChild(node) { this._children.push(node); }
  })
};

global.localStorage = {
  _data: {},
  getItem(k) { return Object.prototype.hasOwnProperty.call(this._data, k) ? this._data[k] : null; },
  setItem(k, v) { this._data[k] = String(v); },
  removeItem(k) { delete this._data[k]; }
};
global.sessionStorage = global.localStorage;

// 模拟 Shell 提供的 safeStorage（AI 模块需要）
global.window.__safeStorage = {
  get(k) { return global.localStorage.getItem(k); },
  set(k, v) { global.localStorage.setItem(k, v); },
  remove(k) { global.localStorage.removeItem(k); },
  getJSON(k, defVal) {
    try {
      const s = global.localStorage.getItem(k);
      return s ? JSON.parse(s) : defVal;
    } catch (e) { return defVal; }
  },
  setJSON(k, val) { global.localStorage.setItem(k, JSON.stringify(val)); }
};

require('../builtin_bank.js');
global.QUESTION_BANKS = [global.BUILTIN_BANK];

// 装载 app.js
eval(fs.readFileSync(path.join(__dirname, '../app.js'), 'utf-8'));
const app = new QuizApp();
global.window.app = app;

// 装载 AI 模块
['ai_prompts.js', 'ai_cache.js', 'ai_client.js', 'ai_context.js', 'ai_ui.js', 'ai_bootstrap.js'].forEach(f => {
  eval(fs.readFileSync(path.join(__dirname, '../ai', f), 'utf-8'));
});

(async () => {
  // =========================================================================
  // 第一部分：HTML / VMP 静态锚点校验
  // =========================================================================
  console.log('--- 1. HTML 与 VMP 白名单静态校验 ---');
  const htmlText = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf-8');
  assert(htmlText.includes('id="toggle-twin-btn"'), 'index.html 应存在按需辨析按钮 #toggle-twin-btn');
  assert(htmlText.includes('id="option-shuffle-toggle"'), 'index.html 应存在选项乱序开关 #option-shuffle-toggle');
  assert(htmlText.includes('id="i-shuffle"'), 'index.html 应存在图标符号 #i-shuffle');
  assert(htmlText.includes('id="result-twin-wrap"'), 'index.html 应存在 #result-twin-wrap');

  const vmpText = fs.readFileSync(path.join(__dirname, '../tools/vmp_shield.js'), 'utf-8');
  ['AIAssistant', 'AIClient', 'AIContext', 'AIPrompts', 'AICache', 'AIScreen', 'AIUI'].forEach(sym => {
    assert(vmpText.includes(`'${sym}'`), `vmp_shield.js 保留白名单应包含真实全局名 ${sym}`);
  });
  console.log('✓ HTML 结构锚点与 VMP 白名单正确');

  // =========================================================================
  // 第二部分：易混辨析默认隐藏 & 按需展开
  // =========================================================================
  console.log('\n--- 2. 易混辨析默认隐藏与按需呼出测试 ---');
  const bank = app.getCurrentBank();
  const qTwinTarget = bank.questions.find(q => String(q.id) === 'sy_21');
  assert(qTwinTarget, '内置题库中应存在测试样本 sy_21');

  // 无孪生题样本（手工构造一题不配对题）
  const isolatedQ = {
    id: 'mock_isolated_q',
    type: 'single',
    question: '这是一道彻底唯一的电工基础补充原理测试题XYZ123456',
    options: [{ key: 'A', text: '甲方案' }, { key: 'B', text: '乙方案' }],
    answer: 'A'
  };
  app.renderResultBannerTwin(isolatedQ);
  assert.strictEqual(app.dom.toggleTwinBtn.style.display, 'none', '无孪生题时不显示辨析按钮');
  assert.strictEqual(app.dom.resultTwinWrap.style.display, 'none', '无孪生题时辨析区保持隐藏');

  // 有孪生题默认应隐藏区域，仅显示触发按钮
  app.renderResultBannerTwin(qTwinTarget);
  assert.strictEqual(app.dom.toggleTwinBtn.style.display, 'inline-flex', '匹配到孪生题后应显示 #toggle-twin-btn');
  assert.strictEqual(app.dom.resultTwinWrap.style.display, 'none', '默认必须隐藏易混辨析区域');
  assert.strictEqual(app.dom.toggleTwinBtn.getAttribute('aria-expanded'), 'false', '默认 aria-expanded 应为 false');

  // 用户主动点击展开
  app.toggleResultTwinPanel();
  assert.strictEqual(app.dom.resultTwinWrap.style.display, 'block', '点击按钮后易混辨析区应展开');
  assert.strictEqual(app.dom.toggleTwinBtn.getAttribute('aria-expanded'), 'true', '展开后 aria-expanded 应为 true');
  assert(app.dom.resultTwinWrap.innerHTML.includes('twin-embedded-box'), '展开后应渲染孪生对比卡片');

  // 同一题触发重绘（如收藏/笔记）仍保持已主动展开态；切到另一题则自动收起
  app.renderResultBannerTwin(qTwinTarget);
  assert.strictEqual(app.dom.resultTwinWrap.style.display, 'block', '同题原地重绘应保持用户刚展开的状态');
  const otherQ = bank.questions.find(q => String(q.id) === 'sy_53');
  app.renderResultBannerTwin(otherQ);
  assert.strictEqual(app.dom.resultTwinWrap.style.display, 'none', '切换题目后应自动折叠回默认隐藏状态');
  console.log('✓ 易混辨析默认隐藏、有孪生才出按钮、按需点击展开、切题自动收起均通过');

  // =========================================================================
  // 第三部分：选项乱序（练习 + 模考 + 豁免 + 备份）
  // =========================================================================
  console.log('\n--- 3. 选项乱序全链路功能与不变量测试 ---');
  assert.strictEqual(app.optionShuffle, false, '默认应关闭选项乱序');
  app.toggleOptionShuffle();
  assert.strictEqual(app.optionShuffle, true, '调用切换后应开启选项乱序');

  // 豁免规则校验
  assert.strictEqual(app.shouldShuffleQuestionOptions({
    id: 'j1', type: 'judge',
    options: [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }], answer: 'A'
  }), false, '判断题必须豁免不打乱');
  assert.strictEqual(app.shouldShuffleQuestionOptions({
    id: 'j2', type: 'single',
    options: [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }], answer: 'A'
  }), false, '单选外壳的“正确/错误”二选题必须自动豁免');
  assert.strictEqual(app.shouldShuffleQuestionOptions({
    id: 'dep1', type: 'single',
    options: [
      { key: 'A', text: '温度升高' },
      { key: 'B', text: '压力降低' },
      { key: 'C', text: '以上都是' }
    ], answer: 'C'
  }), false, '含“以上都是”依赖位置的题必须自动豁免');
  assert.strictEqual(app.shouldShuffleQuestionOptions({
    id: 'dep2', type: 'single',
    options: [
      { key: 'A', text: '甲' },
      { key: 'B', text: '乙' },
      { key: 'C', text: 'A和B都对' }
    ], answer: 'C'
  }), false, '含“A和B”引用字母的题必须自动豁免');

  // 普通单选题乱序映射 + 作答持久化原键不变量
  const sampleQ = {
    id: 'shuf_s1',
    type: 'single',
    question: '测试单选题乱序',
    options: [
      { key: 'A', text: '干扰项1' },
      { key: 'B', text: '干扰项2' },
      { key: 'C', text: '真正正确答案文本' },
      { key: 'D', text: '干扰项3' }
    ],
    answer: 'C',
    analysis: '解析内容'
  };
  const v1 = app.getQuestionDisplayView(sampleQ);
  assert.strictEqual(v1.shuffled, true, '4项常规单选题开启后应实际发生乱序');
  assert.notStrictEqual(v1.signature, 'orig', '乱序签名不能为 orig');
  assert.deepStrictEqual(v1.options.map(o => o.displayKey), ['A', 'B', 'C', 'D'], '屏幕标签必须永远按 A B C D 顺序排列');
  const v1Again = app.getQuestionDisplayView(sampleQ);
  assert.strictEqual(v1Again.signature, v1.signature, '同一题同一会话再次获取必须保持同一排序不变');

  const correctDispKey = v1.origToDisplay['C'];
  assert.strictEqual(v1.displayAnswer, correctDispKey, 'displayAnswer 必须精准对应原答案 C 的当前屏幕字母');
  assert.strictEqual(v1.displayToOrig[correctDispKey], 'C', '通过屏幕字母反查原键必须精确得 C');

  // 在 currentList 中注入并模拟点击屏幕看到的答案键作答
  app.currentList = [sampleQ];
  app.currentIndex = 0;
  app.renderCurrentQuestion();
  assert.strictEqual(app.dom.optionsList._children.length, 4, '练习页应渲染出 4 个选项节点');
  app.handleOptionClick(v1.displayToOrig[correctDispKey]);
  const savedRec = app.getCurrentBankAnswers()['shuf_s1'];
  assert(savedRec && savedRec.answered === true && savedRec.isCorrect === true, '按映射原键点击后应正确判对');
  assert.strictEqual(savedRec.selected, 'C', '存档记录必须持久化原始 canonical key (C)，绝不写屏幕字母');
  assert.strictEqual(app.dom.correctAnswerText.textContent, correctDispKey, '解析区显示的正确答案字母应为当前屏幕乱序字母');

  // 备份导出导入应保留 optionShuffle 设置
  const backup = app.buildBackupPayload();
  assert.strictEqual(backup.settings.optionShuffle, true, '备份导出必须包含 settings.optionShuffle');
  app.toggleOptionShuffle(); // 先切回 false
  assert.strictEqual(app.optionShuffle, false);
  app.applyBackupPayload(backup);
  assert.strictEqual(app.optionShuffle, true, '恢复备份后必须还原 optionShuffle 为 true');

  // 错题长图渲染兼容性
  app.renderMistakeCardCanvas(sampleQ);

  // 多选与全真模考乱序验证
  const sampleMulti = {
    id: 'shuf_m1',
    type: 'multiple',
    question: '测试模考多选乱序',
    options: [
      { key: 'A', text: '正确选项一' },
      { key: 'B', text: '错误项一' },
      { key: 'C', text: '正确选项二' },
      { key: 'D', text: '错误项二' }
    ],
    answer: 'AC'
  };
  app.examSession = {
    view: 'running',
    status: 'running',
    bankId: app.currentBankId,
    scopeName: '测试模考',
    questions: [sampleMulti],
    answers: {},
    optionOrderMap: {},
    currentIndex: 0
  };
  app.renderExamQuestion();
  const ev = app.getQuestionDisplayView(sampleMulti, { mode: 'exam' });
  assert.strictEqual(ev.shuffled, true, '全真模考应同步启用选项乱序');
  const expectedDispMulti = [ev.origToDisplay['A'], ev.origToDisplay['C']].sort().join('');
  assert.strictEqual(ev.displayAnswer, expectedDispMulti, '多选题映射答案必须按屏幕字母排序');
  // 模拟考生按屏幕看到的字母按键作答
  app.handleExamOptionClick(ev.displayToOrig[expectedDispMulti[0]]);
  app.handleExamOptionClick(ev.displayToOrig[expectedDispMulti[1]]);
  assert.strictEqual(app.examSession.answers['shuf_m1'], 'AC', '模考答题记录也必须存原始键 AC');
  assert.strictEqual(app.isExamAnswerCorrect(sampleMulti), true, '模考判分应对乱序后作答精准判对');
  // 验证回顾视图也能展示映射后正确答案
  app.examSession.view = 'review';
  app.examSession.reviewList = [sampleMulti];
  app.examSession.reviewIndex = 0;
  app.renderExamQuestion();
  assert.strictEqual(app.dom.examCorrectAnswer.textContent, expectedDispMulti, '模考回顾显示的正确答案必须与当前乱序一致');
  app.examSession = null;
  console.log('✓ 选项乱序、全真模考适配、智能豁免、存档不变量与备份恢复全部通过');

  // =========================================================================
  // 第四部分：AI 助教上下文 / 缓存维度 / 客户端 / UI 渲染全面校验
  // =========================================================================
  console.log('\n--- 4. AI 助教 Bug 修复专项验证 ---');
  // 4.1 AIContext 与 AICache 与乱序同步
  app.currentList = [sampleQ];
  app.currentIndex = 0;
  const vCurrent = app.getQuestionDisplayView(sampleQ);
  const ctx = window.AIContext.build();
  assert.strictEqual(ctx.correctAnswer, vCurrent.displayAnswer, 'AIContext 传给模型的答案必须对齐屏幕当前乱序字母');
  assert.strictEqual(ctx.optionOrderSig, vCurrent.signature, 'AIContext 必须携带 optionOrderSig');
  const kAns = window.AICache.key(ctx, 'standard');
  const kGuide = window.AICache.key(Object.assign({}, ctx, { answered: false }), 'standard');
  const kDiffBank = window.AICache.key(Object.assign({}, ctx, { bankId: 'another_bank' }), 'standard');
  // A random shuffle can itself be DCBA. Compare with a guaranteed different
  // valid order so the cache-isolation check does not fail by chance.
  const alternateOrder = ctx.optionOrderSig === 'DCBA' ? 'ABCD' : 'DCBA';
  const kDiffOrder = window.AICache.key(Object.assign({}, ctx, { optionOrderSig: alternateOrder }), 'standard');
  assert.notStrictEqual(kAns, kGuide, '缓存键必须区分已答/未答引导态');
  assert.notStrictEqual(kAns, kDiffBank, '缓存键必须区分 bankId 防止跨库串缓存');
  assert.notStrictEqual(kAns, kDiffOrder, '缓存键必须区分选项乱序签名');

  // 4.2 URL / API Key 规范化
  assert.strictEqual(window.AIClient.cleanApiKey('  Bearer sk-abc123\r\n '), 'sk-abc123', '应清洗重复 Bearer 与换行空格');
  assert.deepStrictEqual(
    window.AIClient.resolveCandidateUrls('https://api.example.com'),
    ['https://api.example.com/chat/completions', 'https://api.example.com/v1/chat/completions'],
    '缺省 /v1 时应提供自动补全候选地址'
  );
  assert.deepStrictEqual(
    window.AIClient.resolveCandidateUrls('https://api.example.com/v1/chat/completions'),
    ['https://api.example.com/v1/chat/completions'],
    '自带完整路径时不重复拼接'
  );

  // 4.3 extractJson 抗 <think> 标签、前后杂质与截断诊断
  const jsonWithThink = '<think>让我先思考 { 这里的花括号不能干扰 } </think>\n说明：\n```json\n{"summary":"ok","confidence":0.9}\n```\n补充：完成。';
  const parsedThink = window.AIClient.extractJson(jsonWithThink);
  assert.strictEqual(parsedThink.summary, 'ok', 'extractJson 应剥离含花括号的 <think> 与围栏后准确解析');
  assert.throws(() => window.AIClient.extractJson('{"summary":"被截断未闭合'), /截断/, '被截断的 JSON 应给出截断明确报错');

  // 4.4 模拟 fetch 测试：SSE 末行无换行符 + Content-Type 误报 + 200内嵌 error + 404自动补/v1 + reasoning_content 诊断
  const makeStream = (chunks) => {
    let i = 0;
    const enc = new TextEncoder();
    return {
      getReader() {
        return {
          async read() {
            if (i < chunks.length) return { done: false, value: enc.encode(chunks[i++]) };
            return { done: true, value: undefined };
          }
        };
      }
    };
  };

  // Case A: SSE 仅一块且无末尾 \n，且 Content-Type 错误地写成 text/plain
  global.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'text/plain; charset=utf-8' },
    body: makeStream(['data: {"choices":[{"delta":{"content":"{\\"summary\\":\\"末行抢救成功\\"}"}}]}'])
  });
  const sseRes = await window.AIClient.chat(
    { baseUrl: 'https://mock.api/v1', apiKey: 'Bearer sk-test', model: 'm' },
    [{ role: 'user', content: 'hi' }],
    { onDelta: () => {} }
  );
  assert.strictEqual(window.AIClient.extractJson(sseRes).summary, '末行抢救成功', '无末尾换行符且非 SSE Header 的流式末行应完整保留');

  // Case B: HTTP 200 内嵌 error 对象
  global.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify({ error: { message: '账户额度已用尽' } })
  });
  await assert.rejects(
    () => window.AIClient.chat({ baseUrl: 'https://mock.api/v1', apiKey: 'sk-1', model: 'm' }, []),
    /账户额度已用尽/,
    'HTTP 200 内嵌 error JSON 应提取真实错误信息而非报内容为空'
  );

  // Case C: 404 自动回退到 /v1/chat/completions + content parts 数组支持
  const hitUrls = [];
  global.fetch = async (url) => {
    hitUrls.push(url);
    if (!url.includes('/v1/chat/completions')) {
      return { ok: false, status: 404, headers: { get: () => '' }, text: async () => 'Not Found' };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({
        choices: [{ message: { content: [{ type: 'text', text: '连接成功' }] } }]
      })
    };
  };
  const fallbackRes = await window.AIClient.chat({ baseUrl: 'https://mock-relay.com', apiKey: 'sk-1', model: 'm' }, []);
  assert.strictEqual(fallbackRes, '连接成功', '404 自动补充 /v1 并兼容分片数组文本应成功返回');
  assert.strictEqual(hitUrls.length, 2, '应先请求根路径再自动重试 /v1');

  // Case D: 推理模型只产出 reasoning_content 且 content 为空
  global.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify({
      choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: '正在一步步分析原理...' } }]
    })
  });
  await assert.rejects(
    () => window.AIClient.chat({ baseUrl: 'https://mock.api/v1', apiKey: 'sk-1', model: 'r1' }, []),
    /思考过程/,
    '仅输出 reasoning_content 时应提示思考耗尽而非报“内容为空”'
  );
  const testOk = await window.AIClient.chat(
    { baseUrl: 'https://mock.api/v1', apiKey: 'sk-1', model: 'r1' },
    [],
    { allowReasoningFallback: true }
  );
  assert.strictEqual(testOk, '正在一步步分析原理...', '测试连接允许推理兜底验证连通性');

  // Case E: UI 渲染多选冲突不误报、8500% 修正、引导态提示、防 [object Object]、上限提醒
  window.AIAssistant.saveCfg({ enabled: true, baseUrl: 'https://mock.api/v1', apiKey: 'sk-1', model: 'gpt', dailyLimit: 50 });
  const multiCtx = {
    bankId: 'b1', bankName: 'test', questionId: 'm_ui_1', type: 'multiple',
    stem: '多选测试', options: [{ key: 'A', text: '1' }, { key: 'B', text: '2' }, { key: 'C', text: '3' }],
    answered: true, selected: 'AC', isCorrect: true, correctAnswer: 'AC'
  };
  const mockJson = {
    answerConflict: false,
    confidence: 85, // 模型常把 0.85 写成 85，不能渲染为 8500%
    examPoint: { tag: '多选验证', why: '测试', clues: '题眼字符串' }, // 刻意传字符串而非数组测容错
    summary: '结论 AC 正确',
    optionAnalysis: [
      { key: 'A', verdict: 'correct', reason: '对1' },
      { key: 'B', verdict: 'wrong', reason: '错1' },
      { key: 'C', verdict: 'correct', reason: '对2' }
    ],
    pitfalls: [{ title: '混淆项', detail: '注意区分' }],
    knowledgePoints: '单个知识点文本'
  };
  // 打开面板并注入测试结果（避免 renderResult 对 DOM 细节缺失异常）
  window.AIAssistant._lastCtx = multiCtx;
  const aiBody = document.getElementById('ai-body');
  aiBody.innerHTML = '';
  // 直接通过 mock 上下文调用 AIUI（先在 runExplain 测试 limitReached，再测 renderResult）
  // 测 limitReached 白屏拦截
  const todayStr = (() => {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `ai_usage_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  })();
  window.__safeStorage.set(todayStr, '50');
  await window.AIUI.runExplain('standard', { ctx: multiCtx });
  assert(aiBody.innerHTML.includes('已达今日上限'), '达到每日上限时必须展示明确上限提示而非空白面板');
  window.__safeStorage.set(todayStr, '0');

  // 测自由文本降级 + 多选UI渲染防8500%/防[object Object]/防冲突误报
  global.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockJson) } }] })
  });
  await window.AIUI.runExplain('standard', { ctx: multiCtx, force: true });
  const renderedHtml = aiBody.innerHTML;
  assert(!renderedHtml.includes('8500%'), 'confidence=85 绝不能显示为 8500%');
  assert(!renderedHtml.includes('ai-conf'), '新版讲解正文不显示模型自报的置信百分比');
  assert(!renderedHtml.includes('不一致'), '多选 A/C 均标 correct 与题库 AC 相等时绝不能误报答案冲突');
  assert(!renderedHtml.includes('[object Object]'), '对象型数组项绝不能渲染出 [object Object]');
  assert(renderedHtml.includes('混淆项：注意区分'), '对象型列表项应提取可读文本');

  // 引导模式下（未作答且 verdict: 'hint'）不全标红叉
  const guideCtx = Object.assign({}, multiCtx, { questionId: 'm_ui_guide', answered: false, selected: '' });
  const guideJson = {
    answerConflict: false,
    confidence: 0.9,
    summary: '先抓题眼关键词',
    optionAnalysis: [
      { key: 'A', verdict: 'hint', reason: '思考是否符合规范' },
      { key: 'B', verdict: 'wrong', reason: '可先排除的干扰项' }
    ]
  };
  global.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(guideJson) } }] })
  });
  await window.AIUI.runExplain('standard', { ctx: guideCtx, force: true });
  assert(aiBody.innerHTML.includes('💡 线索') && aiBody.innerHTML.includes('v-hint'), '引导模式 hint 态应渲染中性线索标签而非 ✕ 错误');
  assert(!aiBody.innerHTML.includes('不一致'), '引导模式不给 correct 时绝不能误报冲突');

  // 非 JSON 长文本自动降级展示而不崩
  const rawExplainCtx = Object.assign({}, multiCtx, { questionId: 'm_ui_rawtext' });
  global.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify({ choices: [{ message: { content: '这道题核心考察柴油机活塞环的密封原理，选项 C 符合规范要求，其余选项混淆了刮油环与气环的作用。' } }] })
  });
  await window.AIUI.runExplain('standard', { ctx: rawExplainCtx, force: true });
  assert(aiBody.innerHTML.includes('以下保留模型的原文讲解') && aiBody.innerHTML.includes('活塞环'), '纯文本回复应自动降级可读展示而非直接失败');

  // testConnection 直接读取实时输入框未保存内容
  document.getElementById('ai-set-baseurl').value = 'https://unsaved-live.api/v1';
  document.getElementById('ai-set-key').value = 'Bearer sk-live-unsaved';
  document.getElementById('ai-set-model').value = 'live-model';
  let requestedLiveUrl = '';
  global.fetch = async (url) => {
    requestedLiveUrl = url;
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ choices: [{ message: { content: '连接成功' } }] })
    };
  };
  await window.AIAssistant.testConnection();
  assert.strictEqual(requestedLiveUrl, 'https://unsaved-live.api/v1/chat/completions', '测试连接应读取页面实时未保存输入');
  assert(document.getElementById('ai-set-status').textContent.includes('✅ 连接成功'), '实时输入测通后应显示成功提示');

  console.log('✓ AI 助教 404/流式/推理字段/200错误/自由文本/限额/多选冲突/8500%/实时测通全部通过');
  console.log('\n🎉 全部三项专项功能测试 100% 通过！');
})().catch(err => {
  console.error('❌ 测试失败:', err);
  process.exit(1);
});
