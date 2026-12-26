'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createDomStub() {
  const byId = new Map();
  function makeNode(tag = 'div', id = '') {
    const node = {
      tagName: String(tag).toUpperCase(),
      id,
      className: '',
      innerHTML: '',
      textContent: '',
      children: [],
      attrs: {},
      listeners: {},
      style: {},
      _streamSkel: null,
      classList: {
        _set: new Set(),
        add(...cs) { cs.forEach(c => this._set.add(c)); },
        remove(...cs) { cs.forEach(c => this._set.delete(c)); },
        toggle(c, f) { const on = typeof f === 'boolean' ? f : !this._set.has(c); if (on) this._set.add(c); else this._set.delete(c); return on; },
        contains(c) { return this._set.has(c); }
      },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
      addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
      appendChild(child) {
        this.children.push(child);
        if (child && child.id) byId.set(child.id, child);
        return child;
      },
      querySelector(sel) {
        if (sel === '[data-ai-twin-id]') {
          return this.children.find(c => c && c.innerHTML && c.innerHTML.includes('data-ai-twin-id')) || null;
        }
        return null;
      },
      querySelectorAll() { return []; }
    };
    if (id) byId.set(id, node);
    return node;
  }
  const document = {
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => makeNode(tag),
    querySelector: () => null,
    querySelectorAll: () => []
  };
  return { byId, makeNode, document };
}

function loadAiUi(appMock, opts = {}) {
  const dom = createDomStub();
  dom.makeNode('div', 'ai-screen');
  const body = dom.makeNode('div', 'ai-body');
  dom.makeNode('div', 'ai-ask-footer');
  dom.makeNode('button', 'ai-ask-btn');
  dom.makeNode('textarea', 'ai-ask-input');

  const ctx = {
    console,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    setTimeout: () => 1,
    clearTimeout: () => {},
    document: dom.document,
    app: appMock,
    MARINE_DICT: opts.marineDict || undefined,
    AIAssistant: {
      configured: () => Boolean(opts.configured),
      openSettings: () => {},
      abort: () => {},
      cfg: { defaultMode: 'standard' }
    },
    AIContext: {
      build: () => opts.ctx || null
    },
    AIPrompts: {
      stripHtml: (s) => String(s == null ? '' : s).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    },
    AIClient: opts.aiClient || undefined
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('ai/ai_ui.js'), ctx, { filename: 'ai/ai_ui.js' });
  return { ctx, body, byId: dom.byId };
}

test('1. 首屏脚本加载优化与离线/打包清单保持完整', () => {
  const html = read('index.html');
  assert.equal(/<script\b[^>]*src="vocab_enrich\.js"/.test(html), false, 'vocab_enrich.js 必须移出首屏同步加载');

  const aiScripts = [
    'ai/ai_prompts.js',
    'ai/ai_cache.js',
    'ai/ai_client.js',
    'ai/ai_context.js',
    'ai/ai_screen.js',
    'ai/ai_ui.js',
    'ai/ai_diagnosis.js',
    'ai/ai_bootstrap.js'
  ];
  let prevIdx = -1;
  for (const s of aiScripts) {
    const re = new RegExp(`<script\\s+defer\\s+src="${s.replace('/', '\\/')}"><\\/script>`);
    const match = html.match(re);
    assert.ok(match, `${s} 必须使用 defer 非阻塞加载`);
    assert.ok(match.index > prevIdx, `${s} 必须保持原有执行顺序`);
    prevIdx = match.index;
  }

  const sw = read('sw.js');
  assert.ok(sw.includes("'./vocab_enrich.js'"), 'sw.js 离线预缓存必须保留 vocab_enrich.js');
  for (const s of aiScripts) {
    assert.ok(sw.includes(`'./${s}'`), `sw.js 离线预缓存必须保留 ${s}`);
  }

  const rawAssets = execFileSync('python', [path.join(ROOT, 'tools/web_assets.py')], { cwd: ROOT, encoding: 'utf8' });
  const assets = JSON.parse(rawAssets);
  for (const bucket of ['native', 'apple', 'scripts', 'hot']) {
    assert.ok(assets[bucket].includes('vocab_enrich.js'), `web_assets.${bucket} 必须保留 vocab_enrich.js`);
    for (const s of aiScripts) {
      assert.ok(assets[bucket].includes(s), `web_assets.${bucket} 必须保留 ${s}`);
    }
  }
});

test('2. buildLocalFallbackData: 模考与外部识题不显示兜底', () => {
  const { ctx } = loadAiUi({});
  assert.equal(ctx.AIUI.buildLocalFallbackData({ blocked: 'exam', questionId: 'q1' }), null);
  assert.equal(ctx.AIUI.buildLocalFallbackData({ external: true, questionId: 'ext_1', analysis: '外部题' }), null);
});

test('3. buildLocalFallbackData: 未作答且非背题严格防剧透，仅返回笔记/错因/词典', () => {
  const bank = { id: 'b1', questions: [{ id: 'q1', question: 'Check the turbocharger piston clearance.', answer: 'A', analysis: '秘密解析内容' }] };
  const app = {
    getCurrentBank: () => bank,
    getCurrentQuestion: () => bank.questions[0],
    getQuestionWrongCount: () => 2,
    getQuestionCause: () => '概念混淆',
    userNotesMap: { b1: { q1: { text: '我的复习笔记', updatedAt: 100 } } },
    findTwinQuestion: () => ({ score: 88, q: { id: 'q2', question: 'Check the injector valve clearance.', answer: 'B' } }),
    lookupMarineDict: (w) => {
      const m = { turbocharger: { marine: '涡轮增压器' }, piston: { marine: '活塞' }, clearance: { marine: '间隙' } };
      return m[w.toLowerCase()] ? { main: m[w.toLowerCase()] } : null;
    },
    composeDictMeaning: (e) => e.marine
  };
  const ctxData = {
    bankId: 'b1',
    questionId: 'q1',
    stem: 'Check the turbocharger piston clearance.',
    options: [{ key: 'A', text: '0.2 mm' }],
    answered: false,
    correctAnswer: 'A',
    analysis: '秘密解析内容',
    wrongCount: 2
  };
  const { ctx } = loadAiUi(app, { marineDict: { turbocharger: 1 }, ctx: ctxData });
  const fb = ctx.AIUI.buildLocalFallbackData(ctxData);
  assert.ok(fb);
  assert.equal(fb.canReveal, false);
  assert.equal(fb.correctAnswer, '');
  assert.equal(fb.analysis, '');
  assert.equal(fb.twin, null);
  assert.equal(fb.wrongCount, 2);
  assert.equal(fb.wrongCause, '概念混淆');
  assert.equal(fb.noteText, '我的复习笔记');
  assert.equal(fb.terms.length, 3);
});

test('4. buildLocalFallbackData: 已作答完整聚合解析、孪生题与词典（上限 5 条且过滤停用词）', () => {
  const bank = { id: 'b1', questions: [{ id: 'q1', question: 'Which valve controls piston pressure cylinder cooling injector bearing?', answer: 'C', analysis: '<b>因为</b>喷油阀控制压力' }] };
  const app = {
    getCurrentBank: () => bank,
    getCurrentQuestion: () => bank.questions[0],
    userNotesMap: { b1: { q1: '旧版字符串笔记' } },
    findTwinQuestion: () => ({ score: 92, q: { id: 'q2', question: 'Which valve releases cylinder pressure?', answer: 'B' } }),
    cleanStemForTwin: (s) => s,
    diffStemTexts: () => ({ focusA: 'controls', focusB: 'releases' }),
    getOptionFullText: (_q, ans) => `${ans}. 泄压阀`,
    lookupMarineDict: (w) => ({ main: { marine: `${w}释义` } }),
    composeDictMeaning: (e) => e.marine
  };
  const ctxData = {
    bankId: 'b1',
    questionId: 'q1',
    stem: bank.questions[0].question,
    options: [],
    answered: true,
    correctAnswer: 'C',
    analysis: bank.questions[0].analysis
  };
  const { ctx } = loadAiUi(app, { marineDict: { loaded: true }, ctx: ctxData });
  const fb = ctx.AIUI.buildLocalFallbackData(ctxData);
  assert.ok(fb);
  assert.equal(fb.canReveal, true);
  assert.equal(fb.correctAnswer, 'C');
  assert.equal(fb.analysis, '因为 喷油阀控制压力');
  assert.equal(fb.noteText, '旧版字符串笔记');
  assert.equal(fb.twin.id, 'q2');
  assert.equal(fb.twin.focusA, 'controls');
  assert.equal(fb.twin.focusB, 'releases');
  assert.equal(fb.twin.answer, 'B. 泄压阀');
  assert.equal(fb.terms.length, 5, '词典术语最多保留 5 条');
  assert.ok(!fb.terms.some(t => t.word.toLowerCase() === 'which'), '停用词 which 必须被过滤');
});

test('5. UI 挂载点与 XSS 防护：unconfigured/limit/error 渲染本地锦囊，blockedExam 不渲染', () => {
  const xss = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const bank = { id: 'b1', questions: [{ id: 'q1', question: 'test', answer: 'A', analysis: xss }] };
  const app = {
    getCurrentBank: () => bank,
    getCurrentQuestion: () => bank.questions[0],
    userNotesMap: { b1: { q1: { text: xss } } },
    findTwinQuestion: () => ({ score: 85, q: { id: 'q2', question: xss, answer: 'B' } }),
    diffStemTexts: () => ({ focusA: xss, focusB: 'safe' }),
    getOptionFullText: () => xss,
    lookupMarineDict: () => ({ main: { marine: xss } }),
    composeDictMeaning: (e) => e.marine
  };
  const ctxData = {
    bankId: 'b1',
    questionId: 'q1',
    stem: 'piston valve',
    options: [],
    answered: true,
    correctAnswer: 'A',
    analysis: xss,
    wrongCount: 1,
    wrongCause: xss
  };
  const { ctx, body } = loadAiUi(app, { marineDict: { piston: 1 }, ctx: ctxData });

  for (const render of [
    () => ctx.AIUI.renderUnconfigured(),
    () => ctx.AIUI.renderLimit({ used: 50, limit: 50 }),
    () => ctx.AIUI.renderError('网络异常')
  ]) {
    body.children = [];
    render();
    const fb = body.children.find(c => c && c.id === 'ai-local-fallback');
    assert.ok(fb, '必须挂载 #ai-local-fallback 节点');
    assert.ok(!fb.innerHTML.includes('<script>'), '不得渲染未转义的 <script>');
    assert.ok(!fb.innerHTML.includes('<img '), '不得渲染未转义的 <img>');
    assert.ok(fb.innerHTML.includes('&lt;script&gt;'), 'XSS 字符串应被转义展示');
  }

  body.children = [];
  ctx.AIUI.renderBlockedExam();
  assert.equal(body.children.find(c => c && c.id === 'ai-local-fallback'), undefined, '模考禁用视图严禁挂载本地锦囊');
});
