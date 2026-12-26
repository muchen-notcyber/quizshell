// tests/ai_deep_audit_20261122.test.js
// 专项回归测试：验证 2026-11-22 全局与 AI 助教深度 Bug 修复
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { TextEncoder, TextDecoder } = require('util');

const ROOT = path.resolve(__dirname, '..');

function loadScript(rel) {
  const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  eval.call(global, code);
}

// 轻量 DOM 模拟
const domMap = {};
function mkEl(id) {
  const listeners = {};
  const attrs = {};
  const el = {
    id,
    value: '',
    checked: false,
    disabled: false,
    dataset: {},
    style: { display: '' },
    textContent: '',
    _innerHTML: '',
    get innerHTML() { return this._innerHTML; },
    set innerHTML(v) { this._innerHTML = String(v == null ? '' : v); },
    classList: {
      _s: new Set(),
      add(...xs) { xs.forEach(x => this._s.add(x)); },
      remove(...xs) { xs.forEach(x => this._s.delete(x)); },
      toggle(c, f) { if (f === undefined) { if (this._s.has(c)) { this._s.delete(c); return false; } this._s.add(c); return true; } if (f) this._s.add(c); else this._s.delete(c); return !!f; },
      contains(c) { return this._s.has(c); }
    },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    dispatch(t, ev) { (listeners[t] || []).forEach(fn => fn(ev || { preventDefault() {}, stopPropagation() {} })); },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    querySelector: () => null,
    querySelectorAll: () => [],
    insertBefore: () => {},
    appendChild: () => {},
    remove: () => {},
    scrollIntoView: () => {},
    closest: () => null
  };
  if (id) domMap[id] = el;
  return el;
}

const memStore = {};
global.window = global;
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;
global.localStorage = {
  getItem: k => (k in memStore ? memStore[k] : null),
  setItem: (k, v) => { memStore[k] = String(v); },
  removeItem: k => { delete memStore[k]; }
};
global.__safeStorage = {
  get: k => (k in memStore ? memStore[k] : null),
  set: (k, v) => { memStore[k] = String(v); },
  getJSON: (k, d) => { try { return k in memStore ? JSON.parse(memStore[k]) : d; } catch { return d; } },
  setJSON: (k, v) => { memStore[k] = JSON.stringify(v); }
};
global.document = {
  readyState: 'complete',
  body: mkEl('body'),
  getElementById: id => domMap[id] || mkEl(id),
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => mkEl(''),
  addEventListener: () => {}
};
global.addEventListener = () => {};
global.removeEventListener = () => {};
global.indexedDB = undefined;

['ai-screen', 'ai-body', 'ai-ask-footer', 'ai-ask-btn', 'ai-ask-input', 'ai-settings-screen',
  'ai-set-enabled', 'ai-set-enabled-state', 'ai-set-baseurl', 'ai-set-key', 'ai-set-model',
  'ai-set-vmodel', 'ai-set-limit', 'ai-set-mode', 'ai-set-status', 'ai-set-test'].forEach(mkEl);

loadScript('ai/ai_prompts.js');
loadScript('ai/ai_cache.js');
loadScript('ai/ai_client.js');
loadScript('ai/ai_context.js');
loadScript('ai/ai_screen.js');
loadScript('ai/ai_ui.js');
loadScript('ai/ai_bootstrap.js');

(async () => {
  // 1. extractJson 修复 JSON 字符串内未转义换行符与 BOM
  const rawWithNewline = '\uFEFF{"summary":"第一行\n第二行","confidence":0.85}';
  const parsedNl = window.AIClient.extractJson(rawWithNewline);
  assert.strictEqual(parsedNl.summary, '第一行\n第二行', 'extractJson 应自动修复字符串内未转义换行与 BOM');

  // 2. stripThinkTags 剥离完整与未闭合 <think> 标签
  assert.strictEqual(window.AIClient.stripThinkTags('<think>思考过程</think>最终结论'), '最终结论');
  assert.strictEqual(window.AIClient.stripThinkTags('部分回复<think>未闭合思考'), '部分回复');

  // 3. HTTP 400 temperature / max_tokens 推理模型自动降级重试
  let callCount = 0;
  let lastReqBody = null;
  global.fetch = async (url, init) => {
    callCount++;
    lastReqBody = JSON.parse(init.body);
    if (callCount === 1) {
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported, use 'max_completion_tokens'. temperature is not supported." } })
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ choices: [{ message: { content: '连接成功' } }] })
    };
  };
  const reply400 = await window.AIClient.chat(
    { baseUrl: 'https://mock.api/v1', apiKey: 'sk-test', model: 'o3-mini' },
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 200, temperature: 0.3 }
  );
  assert.strictEqual(reply400, '连接成功', '400 参数不兼容后应自动适配并重试成功');
  assert.strictEqual(callCount, 2, '应精确重试 1 次');
  assert.strictEqual('temperature' in lastReqBody, false, '重试时应移除 temperature');
  assert.strictEqual(lastReqBody.max_completion_tokens, 200, '重试时应转换为 max_completion_tokens');
  assert.strictEqual('max_tokens' in lastReqBody, false, '重试时应移除 max_tokens');

  // 4. 追问引导模式不泄露题库答案
  const guideFollowupPrompt = window.AIPrompts.followupUser(
    { stem: '题干', options: [{ key: 'A', text: '甲' }], answered: false, correctAnswer: 'A' },
    '',
    '给个提示'
  );
  assert.strictEqual(guideFollowupPrompt.includes('【题库答案】'), false, '未作答引导模式下追问绝不可把题库答案发给模型');
  assert.ok(guideFollowupPrompt.includes('禁止直接说出或暗示正确答案'), '引导模式追问应包含防泄答案约束');

  // 5. 判断题“错误”不因中文排序变成“误错”触发误报冲突，且未作答引导模式绝不渲染冲突横幅
  window.AIAssistant.saveCfg({ enabled: true, baseUrl: 'https://mock.api/v1', apiKey: 'sk-12345678', model: 'm1', dailyLimit: 1 });
  window.AIUI.renderResult({
    json: {
      answerConflict: false,
      summary: '该说法错误',
      optionAnalysis: [{ key: '错误', verdict: 'correct', reason: '符合规范' }]
    },
    ctx: { bankId: 'b1', questionId: 'j1', type: 'judge', answered: true, correctAnswer: '错误', selected: '错误', isCorrect: true }
  });
  assert.strictEqual(domMap['ai-body'].innerHTML.includes('ai-conflict'), false, '判断题答案“错误”不应误报答案冲突');

  // 判断题 A/B 选项与题库答案“错误”等价映射不误报冲突
  window.AIUI.renderResult({
    json: {
      answerConflict: false,
      summary: '选 B',
      optionAnalysis: [{ key: 'B', verdict: 'correct', reason: '错误项' }]
    },
    ctx: {
      bankId: 'b1', questionId: 'j2', type: 'judge', answered: true,
      options: [{ key: 'A', text: '正确' }, { key: 'B', text: '错误' }],
      correctAnswer: '错误', selected: 'B', isCorrect: true
    }
  });
  assert.strictEqual(domMap['ai-body'].innerHTML.includes('ai-conflict'), false, '判断题 B.错误 与题库答案“错误”等价，不应误报冲突');

  // 外部识题不显示“存入本题笔记”按钮
  window.AIUI.renderResult({
    json: { summary: '外部题结论' },
    ctx: { external: true, bankName: '拍照识题', answered: true, correctAnswer: '' }
  });
  assert.strictEqual(domMap['ai-body'].innerHTML.includes('ai-quick-save-note-btn'), false, '外部识题不应展示存入题库笔记按钮');

  // 6. 达到每日上限后，命中本地缓存的题目依然可以直接读取（不拦截）
  const cachedCtx = {
    bankId: 'b1', questionId: 'q_cached', type: 'single', stem: '测试缓存命中',
    options: [{ key: 'A', text: '1' }], answered: true, selected: 'A', isCorrect: true, correctAnswer: 'A', optionOrderSig: 'orig'
  };
  const ck = window.AICache.key(cachedCtx, 'standard');
  await window.AICache.put(ck, { json: { summary: '来自缓存' }, raw: '{}', promptVersion: window.AIPrompts.VERSION, createdAt: Date.now() });
  // 把今日用量打满（dailyLimit=1）
  window.AIAssistant.incrUsage();
  const hitRes = await window.AIAssistant.explain('standard', { ctx: cachedCtx });
  assert.strictEqual(hitRes.fromCache, true, '达到每日上限后，已缓存题目仍应正常返回缓存');
  assert.strictEqual(hitRes.json.summary, '来自缓存');

  // 7. 模考进行中追问必须拦截
  global.window.app = { examSession: { view: 'running' }, getCurrentQuestion: () => ({ id: '1' }) };
  let examBlocked = false;
  try {
    await window.AIAssistant.followup('答案是什么？');
  } catch (e) {
    examBlocked = /模考/.test(e.message);
  }
  assert.strictEqual(examBlocked, true, '模考进行中调用 followup 必须拦截');

  console.log('✓ 2026-11-22 AI 助教深度 Bug 修复专项测试全部通过！');
})().catch(err => {
  console.error('❌ 测试失败:', err);
  process.exit(1);
});
