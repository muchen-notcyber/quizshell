// tests/step3_ai_full_audit.test.js
// Step 3 AI 助教全链路专项治理回归测试（覆盖 P0-1~P0-4、P1-1~P1-8、P2-1~P2-6）
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { TextEncoder, TextDecoder } = require('util');

const ROOT = path.resolve(__dirname, '..');

function mkEl(id, tagName = 'DIV') {
  const listeners = {};
  const attrs = {};
  const children = [];
  const el = {
    id,
    tagName,
    value: '',
    checked: false,
    disabled: false,
    dataset: {},
    style: { display: '' },
    textContent: '',
    scrollHeight: 300,
    clientHeight: 200,
    scrollTop: 0,
    _innerHTML: '',
    get innerHTML() { return this._innerHTML; },
    set innerHTML(v) { this._innerHTML = String(v == null ? '' : v); },
    classList: {
      _s: new Set(),
      add(...xs) { xs.forEach(x => this._s.add(x)); },
      remove(...xs) { xs.forEach(x => this._s.delete(x)); },
      toggle(c, f) {
        if (f === undefined) {
          if (this._s.has(c)) { this._s.delete(c); return false; }
          this._s.add(c);
          return true;
        }
        if (f) this._s.add(c); else this._s.delete(c);
        return !!f;
      },
      contains(c) { return this._s.has(c); }
    },
    addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
    click() { (listeners.click || []).forEach(fn => fn({ preventDefault() {}, stopPropagation() {} })); },
    dispatch(t, ev) { (listeners[t] || []).forEach(fn => fn(ev || { preventDefault() {}, stopPropagation() {} })); },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    querySelector(sel) {
      if (sel === '.ai-followup-body') return children.find(c => c.className === 'ai-followup-body') || mkEl('');
      if (sel === '.ai-followup-stop') return children.find(c => c.className === 'ai-followup-stop') || null;
      if (sel.startsWith('#')) return domMap[sel.slice(1)] || null;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.ai-entry-row, .ai-deep-card') return children.filter(c => /ai-entry-row|ai-deep-card/.test(c.className || ''));
      if (sel === '.ai-entry-btn') return [];
      return [];
    },
    insertBefore(newNode, refNode) {
      if (!refNode) { children.push(newNode); return newNode; }
      const idx = children.indexOf(refNode);
      if (idx === -1) children.push(newNode);
      else children.splice(idx, 0, newNode);
      return newNode;
    },
    appendChild(child) { children.push(child); return child; },
    get _children() { return children; },
    get firstChild() { return children[0] || null; },
    get nextSibling() { return null; },
    remove() {},
    scrollIntoView() {},
    closest: () => null
  };
  if (id) domMap[id] = el;
  return el;
}

const domMap = {};
const modeBtns = ['quick', 'standard', 'deep'].map(m => {
  const b = mkEl('tab-' + m, 'BUTTON');
  b.dataset.aiMode = m;
  return b;
});
const presetBtns = ['zhipu', 'deepseek'].map(p => {
  const b = mkEl('preset-' + p, 'BUTTON');
  b.dataset.aiPreset = p;
  return b;
});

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
  querySelector: sel => (sel === '[data-ai-mode]' ? modeBtns[0] : null),
  querySelectorAll: sel => {
    if (sel === '[data-ai-mode]') return modeBtns;
    if (sel === '[data-ai-preset]') return presetBtns;
    return [];
  },
  createElement: tag => mkEl('', tag),
  addEventListener: () => {}
};
global.addEventListener = () => {};
global.removeEventListener = () => {};
global.indexedDB = undefined;

[
  'ai-screen', 'ai-body', 'ai-ask-footer', 'ai-ask-btn', 'ai-ask-input',
  'ai-settings-screen', 'ai-set-enabled', 'ai-set-enabled-state',
  'ai-set-provider-mode', 'ai-set-gateway-url', 'ai-set-baseurl', 'ai-set-key',
  'ai-set-model', 'ai-set-vmodel', 'ai-set-limit', 'ai-set-mode', 'ai-set-status',
  'ai-set-test', 'ai-set-save', 'ai-set-clear', 'ai-set-scanpack',
  'ai-settings-close-btn', 'ai-close-btn', 'ai-shot-btn', 'ai-load-progress'
].forEach(id => mkEl(id));

function loadScript(rel) {
  const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  eval.call(global, code);
}

global.window.app = { currentBankId: 'default', getCurrentQuestion: () => null };

loadScript('ai/ai_prompts.js');
loadScript('ai/ai_cache.js');
loadScript('ai/ai_client.js');
loadScript('ai/ai_context.js');
loadScript('ai/ai_screen.js');
loadScript('ai/ai_ui.js');
loadScript('ai/ai_bootstrap.js');

// 构建完整内存 IndexedDB Mock（支持 count / openCursor / delete / clear / 失败注入）
function createMockIdb() {
  const stores = new Map();
  let failOpen = false;
  let clearCompleted = false;
  return {
    setFailOpen(v) { failOpen = v; },
    wasClearCompleted() { return clearCompleted; },
    resetClearFlag() { clearCompleted = false; },
    _getStore(name) { return stores.get(name); },
    open(name) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => {
        if (failOpen) {
          req.error = new Error('IDB temporarily unavailable');
          if (typeof req.onerror === 'function') req.onerror({ target: req });
          return;
        }
        if (!stores.has(name)) stores.set(name, new Map());
        const map = stores.get(name);
        const db = {
          name,
          close() {},
          objectStoreNames: { contains: s => s === 'cache' },
          createObjectStore() { return { name: 'cache' }; },
          transaction() {
            const tx = {
              mode: 'readwrite', oncomplete: null, onerror: null, onabort: null, _pending: 0, _scheduled: false,
              objectStore() {
                return {
                  get: k => wrap(() => map.get(k)),
                  put: (v, k) => wrap(() => { map.set(k, structuredClone(v)); return k; }),
                  delete: k => wrap(() => { map.delete(k); }),
                  clear: () => wrap(() => { map.clear(); }, () => { clearCompleted = true; }),
                  count: () => wrap(() => map.size),
                  getAllKeys: () => wrap(() => Array.from(map.keys())),
                  openCursor: () => {
                    tx._pending++;
                    schedule();
                    const curReq = { result: null, onsuccess: null, onerror: null };
                    const entries = Array.from(map.entries());
                    let idx = 0;
                    const emitNext = () => {
                      queueMicrotask(() => {
                        if (idx < entries.length) {
                          const [k, v] = entries[idx++];
                          curReq.result = { key: k, value: v, continue: emitNext };
                        } else {
                          curReq.result = null;
                          tx._pending--;
                        }
                        if (typeof curReq.onsuccess === 'function') curReq.onsuccess({ target: curReq });
                      });
                    };
                    emitNext();
                    return curReq;
                  }
                };
              }
            };
            const schedule = (onDone) => {
              if (tx._scheduled) return;
              tx._scheduled = true;
              const tick = () => {
                if (tx._pending > 0) return queueMicrotask(tick);
                if (onDone) onDone();
                if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
              };
              queueMicrotask(tick);
            };
            const wrap = (fn, onDone) => {
              tx._pending++;
              schedule(onDone);
              const opReq = { result: undefined, error: null, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                try {
                  opReq.result = fn();
                  if (typeof opReq.onsuccess === 'function') opReq.onsuccess({ target: opReq });
                } catch (e) {
                  opReq.error = e;
                  if (typeof opReq.onerror === 'function') opReq.onerror({ target: opReq });
                } finally {
                  tx._pending--;
                }
              });
              return opReq;
            };
            return tx;
          }
        };
        req.result = db;
        if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      });
      return req;
    }
  };
}

function makeStreamFromChunks(chunks) {
  let idx = 0;
  const enc = new TextEncoder();
  return {
    getReader() {
      return {
        async read() {
          if (idx < chunks.length) return { done: false, value: enc.encode(chunks[idx++]) };
          return { done: true, value: undefined };
        },
        async cancel() {}
      };
    }
  };
}

(async () => {
  console.log('=== Step 3 AI 助教全链路专项治理回归测试 ===\n');

  // -------------------------------------------------------------------------
  // 1. P0-1: 离线精讲包结构化对象解析、跨库隔离与 UI 渲染
  // -------------------------------------------------------------------------
  const packJson = JSON.stringify({
    format: 'deep_analysis',
    bankId: 'bank_engine',
    entries: {
      '1': {
        examPoint: { tag: '二冲程扫气', why: '考扫气过程原理', clues: ['扫气口'] },
        summary: '扫气压力需高于排气管背压',
        correctReason: '只有进气压力高于背压才能顺利完成扫气',
        optionAnalysis: [{ key: 'A', verdict: 'correct', reason: '符合扫气原理' }],
        pitfalls: ['混淆直流扫气与回流扫气'],
        knowledgePoints: ['二冲程柴油机'],
        principle: '压差驱动扫气',
        mnemonic: '高进低排才顺畅'
      },
      'bank_elec:1': {
        summary: '电气库专用离线精讲'
      }
    }
  });
  const parsedPack = window.AILocal.parseDeepPack(packJson);
  assert(parsedPack && typeof parsedPack.entries['1'] === 'object', 'parseDeepPack 应完整保留结构化精讲对象，不能转为 [object Object]');
  assert.strictEqual(parsedPack.meta.bankId, 'bank_engine', 'parseDeepPack 应解析包顶层 bankId');

  const bankA = { id: 'bank_engine', questions: [{ id: 1, answer: 'A' }] };
  const bankB = { id: 'bank_elec', questions: [{ id: 1, answer: 'B' }] };
  const appliedCount = window.AILocal.applyDeepPack([bankA, bankB], parsedPack.entries, parsedPack.meta);
  assert.strictEqual(appliedCount, 1, '带 meta.bankId 的离线包应只挂载匹配题库');
  assert.strictEqual(bankA.questions[0].deepAnalysis.summary, '扫气压力需高于排气管背压');
  assert.strictEqual(bankB.questions[0].deepAnalysis, undefined, '不同 bankId 的同题号题目绝不可串挂');

  // 无顶层 bankId 但使用 bankId:qid 复合键时也应精准隔离
  const scopedOnly = window.AILocal.parseDeepPack(JSON.stringify({
    'bank_elec:1': { summary: '电气独立精讲' }
  }));
  const appliedScoped = window.AILocal.applyDeepPack([bankA, bankB], scopedOnly.entries, scopedOnly.meta);
  assert.strictEqual(appliedScoped, 1);
  assert.strictEqual(bankB.questions[0].deepAnalysis.summary, '电气独立精讲');

  // AIUI.attachEntry 渲染结构化对象不出现 [object Object]
  const attachBox = mkEl('attach-box');
  window.AIUI.attachEntry(bankA.questions[0], attachBox);
  const deepEl = attachBox._children.find(c => /ai-deep-card/.test(c.className || ''));
  assert(deepEl && deepEl.innerHTML.includes('二冲程扫气') && !deepEl.innerHTML.includes('[object Object]'), '结构化 deepAnalysis 应渲染为可读精讲卡片');
  console.log('✓ [P0-1] 离线精讲包对象解析、跨库隔离与结构化渲染通过');

  // -------------------------------------------------------------------------
  // 2. P0-2 & P0-3 & P1-1: 异步缓存竞态取消、_followupBusy 解锁与变式题取消
  // -------------------------------------------------------------------------
  window.AIAssistant.saveCfg({
    enabled: true, providerMode: 'custom', baseUrl: 'https://mock.api/v1',
    apiKey: 'sk-test-key', model: 'deepseek-chat', dailyLimit: 50
  });
  const origCacheGet = window.AICache.get;
  let fetchCalls = 0;
  global.fetch = async () => {
    fetchCalls++;
    return {
      ok: true, status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summary: '来自新请求' }) } }] })
    };
  };
  window.AICache.get = async () => {
    await new Promise(r => setTimeout(r, 40));
    return null;
  };

  const raceCtx1 = { bankId: 'b1', questionId: 'race1', type: 'single', stem: '题1', options: [{ key: 'A', text: '甲' }], answered: true, selected: 'A', correctAnswer: 'A' };
  const raceCtx2 = { bankId: 'b1', questionId: 'race2', type: 'single', stem: '题2', options: [{ key: 'A', text: '乙' }], answered: true, selected: 'A', correctAnswer: 'A' };
  const usageBeforeAbort = window.AIAssistant.usageToday();

  const abortedExplain = window.AIAssistant.explain('quick', { ctx: raceCtx1 });
  setTimeout(() => window.AIAssistant.abort(), 15);
  await assert.rejects(() => abortedExplain, /取消/, '在 AICache.get() 窗口内调用 abort() 必须中断且抛出取消错误');
  assert.strictEqual(fetchCalls, 0, 'abort() 后旧请求绝不能发出 fetch');
  assert.strictEqual(window.AIAssistant.usageToday(), usageBeforeAbort, 'abort() 后绝不能消耗每日额度');

  // 连续切换 mode：quick -> deep
  const pQuick = window.AIAssistant.explain('quick', { ctx: raceCtx1 });
  const pDeep = window.AIAssistant.explain('deep', { ctx: raceCtx2 });
  await assert.rejects(() => pQuick, /取消/, '连点切换模式时旧请求在缓存返回后应中止');
  const resDeep = await pDeep;
  assert.strictEqual(resDeep.json.summary, '来自新请求');
  assert.strictEqual(fetchCalls, 1, '连点切换只应实际发送 1 次网络请求');

  // 追问缓存窗口内被 abortFollowup() 中断
  fetchCalls = 0;
  const usageBeforeFollowupAbort = window.AIAssistant.usageToday();
  const pFollowupAbort = window.AIAssistant.followup('追问测试', null, 'standard', null);
  setTimeout(() => window.AIAssistant.abortFollowup(), 15);
  await assert.rejects(() => pFollowupAbort, /取消/, 'followup() 在缓存窗口内中止时不能继续发请求');
  assert.strictEqual(fetchCalls, 0);
  assert.strictEqual(window.AIAssistant.usageToday(), usageBeforeFollowupAbort);

  window.AICache.get = origCacheGet;

  // P0-3: 追问进行中切模式 -> 再取消回 renderIntro() 后 _followupBusy 必须解锁
  let resolveSlowFollowup;
  const origFollowup = window.AIAssistant.followup.bind(window.AIAssistant);
  window.AIAssistant.followup = () => new Promise((_res, rej) => { resolveSlowFollowup = rej; });
  const origExplain = window.AIAssistant.explain.bind(window.AIAssistant);
  let resolveSlowExplain;
  window.AIAssistant.explain = () => new Promise(res => { resolveSlowExplain = res; });

  window.AIUI.bindShellEvents();
  const askBtn = document.getElementById('ai-ask-btn');
  const askInput = document.getElementById('ai-ask-input');
  const pF = (async () => {
    askInput.value = '先问一个问题';
    askBtn.dispatch('click');
  })();
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(askBtn.disabled, true, '追问进行中按钮应为禁用态');
  // 用户点击顶部模式 Tab 切换 -> 触发 runExplain()，随后点取消回到 intro
  const pRun = window.AIUI.runExplain('deep', { ctx: raceCtx1 });
  assert.strictEqual(askBtn.disabled, false, 'runExplain() 开头必须立即重置 _followupBusy');
  window.AIAssistant.abort();
  window.AIUI.renderIntro();
  assert.strictEqual(askBtn.disabled, false, 'renderIntro() 必须保证提问按钮处于可点击状态');
  // 校验可继续发起新的追问而非被 _followupBusy 死锁吞掉
  let followupTriggered = false;
  window.AIAssistant.followup = async () => { followupTriggered = true; return '新追问回答'; };
  askInput.value = '恢复后再次提问';
  askBtn.click();
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(followupTriggered, true, '解除 _followupBusy 死锁后输入新追问必须正常发出');
  if (resolveSlowFollowup) resolveSlowFollowup(new Error('请求已取消'));
  if (resolveSlowExplain) resolveSlowExplain({ json: { summary: 'x' }, ctx: raceCtx1 });
  await Promise.allSettled([pF, pRun]);
  window.AIAssistant.followup = origFollowup;
  window.AIAssistant.explain = origExplain;

  // P1-1: generateVariant() 支持 abort() 中断且不扣用量
  const usageBeforeVariantAbort = window.AIAssistant.usageToday();
  global.fetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      const e = new Error('The operation was aborted');
      e.name = 'AbortError';
      reject(e);
    });
  });
  const pVar = window.AIAssistant.generateVariant({ ctx: raceCtx1 });
  setTimeout(() => window.AIAssistant.abort(), 15);
  await assert.rejects(() => pVar, /取消/, 'abort() 应能中断正在生成的变式题请求');
  assert.strictEqual(window.AIAssistant.usageToday(), usageBeforeVariantAbort, '被取消的变式题绝不能扣减每日额度');
  console.log('✓ [P0-2/P0-3/P1-1] 缓存竞态取消、_followupBusy 解锁与变式题中止通过');

  // -------------------------------------------------------------------------
  // 3. P0-4 & P2-5: 未作答引导模式双层防剧透 + 角色品牌配置化
  // -------------------------------------------------------------------------
  const guideCtx = {
    bankId: 'b1', bankName: '测试库', questionId: 'g1', type: 'single',
    stem: '关于柴油机气阀重叠角的作用，下列说法正确的是？',
    options: [
      { key: 'A', text: '有利于扫气与充气' },
      { key: 'B', text: '会导致燃气大量倒灌' }
    ],
    answered: false,
    correctAnswer: 'A',
    analysis: '标准答案是 A，因为进排气阀同时开启利用惯性提高扫气效率'
  };
  const guideSchema = window.AIPrompts.schemaText('standard', false);
  const guideSys = window.AIPrompts.systemPrompt('standard', false);
  const guideUser = window.AIPrompts.userPrompt(guideCtx, 'standard');
  assert.strictEqual(guideSchema.includes('correctReason'), false, '引导模式 schema 不得包含 correctReason');
  assert.strictEqual(guideSys.includes('正确答案为什么对'), false, '引导模式 systemPrompt 不得要求回答正确答案为什么对');
  assert.strictEqual(guideSys.includes('correctReason'), false, '引导模式 systemPrompt 内嵌 schema 不得包含 correctReason');
  assert.strictEqual(guideUser.includes('【题库答案】'), false, '引导模式 userPrompt 绝不可传入【题库答案】');
  assert.strictEqual(guideUser.includes('标准答案是 A'), false, '引导模式 userPrompt 绝不可传入含答案的原解析');
  assert.ok(guideUser.includes('禁止直接说出或暗示正确答案'), '引导模式 userPrompt 应包含防剧透指令');

  // 即使模型在未作答引导模式下违规输出 correctReason、answerConflict=true 与 verdict="correct"，UI 层也必须全部屏蔽/降级
  window.AIUI.renderResult({
    json: {
      answerConflict: true,
      examPoint: { tag: '气阀重叠角', why: '考作用机理', clues: ['扫气效率'] },
      summary: '思考气阀同时开启时气流的惯性效果',
      correctReason: '正确答案是 A，因为进排气门同时开启可以扫气',
      optionAnalysis: [
        { key: 'A', verdict: 'correct', reason: '这是正确答案' },
        { key: 'B', verdict: 'wrong', reason: '不会倒灌' }
      ]
    },
    ctx: guideCtx
  });
  const guideHtml = document.getElementById('ai-body').innerHTML;
  assert.strictEqual(guideHtml.includes('正确答案依据'), false, '引导模式 UI 绝不可渲染正确答案依据卡');
  assert.strictEqual(guideHtml.includes('ai-conflict'), false, '引导模式 UI 绝不可渲染答案冲突横幅');
  assert.strictEqual(guideHtml.includes('✓ 正确'), false, '引导模式 UI 绝不可给违规返回的 correct 选项渲染绿色正确标签');
  assert.ok(guideHtml.includes('💡 线索') && guideHtml.includes('v-hint'), '引导模式应将非 wrong 选项强制降级展示为线索标签');

  // P2-5: 角色配置生效
  global.window.__BRAND_CONFIG__ = { aiRolePrompt: '医考全能教学助手' };
  assert.ok(window.AIPrompts.followupSystem().includes('医考全能教学助手'), 'followupSystem 应使用品牌角色描述');
  assert.ok(window.AIPrompts.recognizeSystem().includes('医考全能教学助手'), 'recognizeSystem 应使用品牌角色描述');
  delete global.window.__BRAND_CONFIG__;
  console.log('✓ [P0-4/P2-5] 引导模式双层防剧透与角色品牌配置化通过');

  // -------------------------------------------------------------------------
  // 4. P1-2, P1-3, P1-4, P1-5, P1-6, P1-8, P2-3, P2-6
  // -------------------------------------------------------------------------
  // P1-2: 识题接入每日限额与用量统计
  window.AIAssistant.saveCfg({
    enabled: true, providerMode: 'custom', baseUrl: 'https://mock.api/v1',
    apiKey: 'sk-test-key', model: 'glm-4', visionModel: 'glm-4v', dailyLimit: 2
  });
  const todayStr = (() => {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `ai_usage_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  })();
  window.__safeStorage.set(todayStr, '1');
  global.fetch = async () => ({
    ok: true, status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({ question: '识别出的题干', options: [] }) } }] })
  });
  const recOk = await window.AIScreen.recognize({ dataUrl: 'data:image/jpeg;base64,abc' });
  assert.strictEqual(recOk.question, '识别出的题干');
  assert.strictEqual(window.AIAssistant.usageToday(), 2, '识题成功后应计入每日用量');
  await assert.rejects(
    () => window.AIScreen.recognize({ dataUrl: 'data:image/jpeg;base64,abc' }),
    err => err && err.limitReached === true && /上限/.test(err.message),
    '达到每日上限后 AIScreen.recognize() 必须拦截'
  );
  window.__safeStorage.set(todayStr, '0');

  // P2-6: 0 尺寸损坏图片在 compressDataUrl 被拦截
  global.Image = class MockImage {
    set src(_) {
      queueMicrotask(() => {
        this.naturalWidth = 0;
        this.naturalHeight = 0;
        if (this.onload) this.onload();
      });
    }
  };
  await assert.rejects(() => window.AIScreen.compressDataUrl('data:image/jpeg;base64,bad'), /尺寸无效|损坏/, '0 尺寸图片应被拒绝');
  delete global.Image;

  // P1-3 & P2-6: 隐藏记录 + 背题模式判定为 answered=true，缺省 type 按 isMultipleQuestion 推断 multiple
  global.window.app = {
    isReciteMode: true,
    isMultipleQuestion: q => String(q.answer || '').length > 1,
    isQuestionRecordHidden: () => true,
    getCurrentQuestion: () => ({ id: 'q_hide', question: '隐藏历史题', options: [{ key: 'A', text: '1' }, { key: 'B', text: '2' }], answer: 'AB' }),
    getCurrentBank: () => ({ id: 'b_hide', name: '背题库' }),
    getCurrentBankAnswers: () => ({ q_hide: { answered: true, selected: 'A', isCorrect: false } })
  };
  const reciteCtx = window.AIContext.build();
  assert.strictEqual(reciteCtx.answered, true, '背题模式下即使原记录被隐藏也应判定为已作答（完整精讲）');
  assert.strictEqual(reciteCtx.reciteMode, true);
  assert.strictEqual(reciteCtx.type, 'multiple', '缺省 q.type 时应借 isMultipleQuestion 推断为 multiple');

  // P1-4: 识题页面点模式 Tab 不破坏识题内容且识题失败点重试重新调用识题
  let explainCalledDuringRecog = false;
  const savedExplain = window.AIAssistant.explain;
  window.AIAssistant.explain = async () => { explainCalledDuringRecog = true; return { json: {}, ctx: reciteCtx }; };
  window.AIUI.renderSourcePicker();
  modeBtns[2].click(); // 点击 deep Tab
  assert.strictEqual(explainCalledDuringRecog, false, '在识题来源选择页点模式 Tab 不得触发精讲旧题');
  assert.strictEqual(modeBtns[2].classList.contains('active'), true, '点模式 Tab 应仅更新选中模式态');

  let recogFetchAttempts = 0;
  global.fetch = async () => {
    recogFetchAttempts++;
    if (recogFetchAttempts === 1) return { ok: false, status: 500, text: async () => 'fail' };
    return {
      ok: true, status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({ question: '重试识别成功题干', options: [] }) } }] })
    };
  };
  await window.AIUI.runRecognize({ dataUrl: 'data:image/jpeg;base64,ok' });
  assert.ok(document.getElementById('ai-body').innerHTML.includes('ai-error-box'), '识题首次失败应展示错误面板');
  await document.getElementById('ai-retry-btn').click();
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(recogFetchAttempts, 2, '识题失败点重试必须重新发起识题而非调用旧题 explain');
  assert.strictEqual(explainCalledDuringRecog, false);
  window.AIAssistant.explain = savedExplain;

  // P1-5: 体验网关留空 gatewayUrl 保存时，configured() 与 AIClient.chat() 行为一致回落默认网关
  global.window.__BRAND_CONFIG__ = { activationServerUrl: 'https://gw.brand.example/' };
  window.AIAssistant.saveCfg({ enabled: true, providerMode: 'gateway', gatewayUrl: '' });
  assert.strictEqual(window.AIAssistant.configured(), true, '存在默认网关时留空 gatewayUrl 保存后 configured() 应为 true');
  let gwCalledUrl = '';
  global.fetch = async url => {
    gwCalledUrl = url;
    return {
      ok: true, status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summary: '网关正常' }) } }] })
    };
  };
  const gwRes = await window.AIAssistant.explain('quick', { ctx: reciteCtx, force: true });
  assert.strictEqual(gwCalledUrl, 'https://gw.brand.example/api/ai/chat', '留空 gatewayUrl 调用 chat 应自动回落默认体验网关地址');
  assert.strictEqual(gwRes.json.summary, '网关正常');
  delete global.window.__BRAND_CONFIG__;

  // P1-6: 预设从 zhipu 切换至 deepseek 必须清空旧视觉模型名
  presetBtns[0].click(); // zhipu
  assert.strictEqual(document.getElementById('ai-set-vmodel').value, 'glm-4v-flash');
  presetBtns[1].click(); // deepseek
  assert.strictEqual(document.getElementById('ai-set-vmodel').value, '', '切换至无视觉模型的 DeepSeek 时必须清空 #ai-set-vmodel');

  // P1-8: normAnswerKeys 前缀提取不误抽化学式字母
  assert.strictEqual(window.AIUI.normAnswerKeys('D. NaHCO3/H2CO3'), 'D', '含化学式的选项 key 应精确提取前缀 D 而非 CDHNO');
  assert.strictEqual(window.AIUI.normAnswerKeys('A, C'), 'AC', '纯多选组合应保留并排序为 AC');
  assert.strictEqual(window.AIUI.normAnswerKeys('错误'), '错误', '判断题中文映射保持不变');

  // P2-3: rp_miss 快捷追问不能暴露内部标识符
  window.AIUI.renderResult({
    json: { summary: '记忆核心点' },
    ctx: { bankId: 'b1', questionId: 'rp1', answered: true, isCorrect: false, selected: 'rp_miss', correctAnswer: 'A' }
  });
  const rpHtml = document.getElementById('ai-body').innerHTML;
  assert.strictEqual(rpHtml.includes('rp_miss'), false, '快捷追问按钮绝不能暴露内部标识 rp_miss');
  assert.ok(rpHtml.includes('自评本题未掌握'), 'rp_miss 应映射为自然中文追问文案');

  // P2-6: style.css 截屏隐藏模考回顾答案区
  const styleText = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
  assert.ok(styleText.includes('body.ai-capture-q .exam-review-panel') && styleText.includes('body.ai-capture-q .exam-dock-wrap'),
    'style.css 必须在 body.ai-capture-q 下隐藏模考回顾面板与底部工具栏');
  console.log('✓ [P1-2/P1-3/P1-4/P1-5/P1-6/P1-8/P2-3/P2-6] 识题限额/背题/网关/预设/化学式/rp_miss/截屏样式通过');

  // -------------------------------------------------------------------------
  // 5. P1-7, P2-1, P2-2, P2-4
  // -------------------------------------------------------------------------
  // P1-7a: 非流式 res.text() 期间中止应转换为 opts.abortedMessage
  global.fetch = (_url, init) => ({
    ok: true, status: 200,
    headers: { get: () => 'application/json' },
    text: () => new Promise((_res, rej) => {
      init.signal.addEventListener('abort', () => {
        const e = new Error('The user aborted a request.');
        e.name = 'AbortError';
        rej(e);
      });
    })
  });
  let abortNonStreamFn = null;
  const pNonStreamAbort = window.AIClient.chat(
    { baseUrl: 'https://mock.api/v1', apiKey: 'sk-1', model: 'm' },
    [{ role: 'user', content: 'hi' }],
    { abortedMessage: '用户主动终止非流式请求', onAbort: fn => { abortNonStreamFn = fn; } }
  );
  setTimeout(() => abortNonStreamFn && abortNonStreamFn(), 15);
  await assert.rejects(() => pNonStreamAbort, /用户主动终止非流式请求/, '非流式 res.text() 中止必须转换为 opts.abortedMessage');

  // P1-7b: readStream 出错时 reader.cancel() 返回 rejected Promise 不应产生 unhandledrejection
  let unhandledFired = false;
  const onUnhandled = () => { unhandledFired = true; };
  process.on('unhandledRejection', onUnhandled);
  global.fetch = () => ({
    ok: true, status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader() {
        return {
          read: async () => { throw new Error('网络流断开'); },
          cancel: () => Promise.reject(new Error('cancel failed'))
        };
      }
    }
  });
  await assert.rejects(
    () => window.AIClient.chat({ baseUrl: 'https://mock.api/v1', apiKey: 'sk-1', model: 'm' }, [], { onDelta: () => {} }),
    /网络流断开/
  );
  await new Promise(r => setTimeout(r, 20));
  process.off('unhandledRejection', onUnhandled);
  assert.strictEqual(unhandledFired, false, 'reader.cancel() 抛 Rejection 绝不可引发 unhandledRejection');

  // P1-7c: NDJSON 流式解析与 id:/retry: 开头 SSE 嗅探
  global.fetch = () => ({
    ok: true, status: 200,
    headers: { get: () => 'application/x-ndjson' },
    body: makeStreamFromChunks([
      '{"message":{"content":"第一段"}}\n{"message":{"co',
      'ntent":"第二段"},"done_reason":"stop"}\n'
    ])
  });
  let ndjsonDeltas = '';
  const ndjsonRes = await window.AIClient.chat(
    { baseUrl: 'https://ollama.local/api', apiKey: '', model: 'qwen' },
    [{ role: 'user', content: 'hi' }],
    { onDelta: (_d, full) => { ndjsonDeltas = full; } }
  );
  assert.strictEqual(ndjsonRes, '第一段第二段', 'NDJSON 流应正确逐行合并解析');
  assert.strictEqual(ndjsonDeltas, '第一段第二段');

  global.fetch = () => ({
    ok: true, status: 200,
    headers: { get: () => 'text/plain' },
    body: makeStreamFromChunks([
      'retry: 3000\nid: evt-1\ndata: {"choices":[{"delta":{"content":"SSE首行"}}]}\n\ndata: [DONE]\n'
    ])
  });
  const sseIdRes = await window.AIClient.chat(
    { baseUrl: 'https://relay.example/v1', apiKey: 'sk-1', model: 'm' },
    [{ role: 'user', content: 'hi' }],
    { onDelta: () => {} }
  );
  assert.strictEqual(sseIdRes, 'SSE首行', '以 id:/retry: 开头的 SSE 应正确嗅探并解析');

  // P2-1: extractJson 在字段值内部包含 ``` 代码块时不能被非贪婪围栏正则误截断
  const fenceInsideJson = '```json\n{"summary":"参考写法：\\n```js\\nconst x = 1;\\n```\\n完","examPoint":{"tag":"代码围栏容错"}}\n```';
  const parsedFence = window.AIClient.extractJson(fenceInsideJson);
  assert.strictEqual(parsedFence.examPoint.tag, '代码围栏容错', 'extractJson 遇到字段内嵌三反引号时应完整解析全部字段');

  // P2-2: AICache 隔离维度、clear() 事务等待、退避恢复、容量淘汰
  window.AIAssistant.saveCfg({
    enabled: true, providerMode: 'custom', baseUrl: 'https://mock.api/v1',
    apiKey: 'sk-1', model: 'm-a', dailyLimit: 50
  });
  const cacheCtxAns = { bankId: 'b1', questionId: 'c1', stem: '题', answered: true, reciteMode: false, selected: 'A', correctAnswer: 'A' };
  const cacheCtxRecite = Object.assign({}, cacheCtxAns, { reciteMode: true });
  const kNormal = window.AICache.key(cacheCtxAns, 'standard');
  const kRecite = window.AICache.key(cacheCtxRecite, 'standard');
  assert.notStrictEqual(kNormal, kRecite, '缓存键必须区分普通作答与背题模式');

  window.AIAssistant.saveCfg({ providerMode: 'gateway', gatewayUrl: 'https://gw-1.example' });
  const kGw1 = window.AICache.key(cacheCtxAns, 'standard');
  window.AIAssistant.saveCfg({ providerMode: 'gateway', gatewayUrl: 'https://gw-2.example' });
  const kGw2 = window.AICache.key(cacheCtxAns, 'standard');
  assert.notStrictEqual(kNormal, kGw1, '缓存键必须区分 custom 与 gateway 模式');
  assert.notStrictEqual(kGw1, kGw2, '缓存键必须区分不同网关地址');

  const mockIdb = createMockIdb();
  global.indexedDB = mockIdb;
  mockIdb.setFailOpen(true);
  // 失败后会触发指数退避（>0），验证清空失败标志后在退避前不会立刻崩溃，等待退避窗口后可恢复（用较长测试前先把 open 失败后立即恢复：调整模拟或测 clear + prune）
  assert.strictEqual(await window.AICache.get('non_existent_idb'), null);
  mockIdb.setFailOpen(false);
  // 测试退避倒计时：若在 2s 退避期内先直接验证内存兜底；同时验证在未失败环境下 clear() 等待 tx.oncomplete 与容量淘汰
  await new Promise(r => setTimeout(r, 2050));
  window.AICache.MAX_IDB_ENTRIES = 3;
  await window.AICache.put('idb_k1', { createdAt: 100, json: { s: 1 } });
  await window.AICache.put('idb_k2', { createdAt: 200, json: { s: 2 } });
  await window.AICache.put('idb_k3', { createdAt: 300, json: { s: 3 } });
  await window.AICache.put('idb_k4', { createdAt: 400, json: { s: 4 } });
  const idbMap = mockIdb._getStore('lianti_ai');
  assert.strictEqual(idbMap.size, 3, '超过 MAX_IDB_ENTRIES 后应自动淘汰多余旧缓存');
  assert.strictEqual(idbMap.has('idb_k1'), false, '应按 createdAt 优先淘汰最旧条目 idb_k1');
  assert.strictEqual(idbMap.has('idb_k4'), true);

  mockIdb.resetClearFlag();
  await window.AICache.clear();
  assert.strictEqual(mockIdb.wasClearCompleted(), true, 'AICache.clear() 必须等待 IndexedDB tx.oncomplete 后才返回');

  // P2-4: commitNoteToApp 保存到目标题库（非 currentBankId）且 $$a+b$$ / $1 不损坏
  const flushedBanks = [];
  global.window.app = {
    currentBankId: 'other_bank',
    userNotesMap: {
      target_bank: {},
      other_bank: {}
    },
    getCurrentBankNotes: () => global.window.app.userNotesMap.other_bank,
    flushSaveBankNotes: bid => { flushedBanks.push(bid); },
    renderCurrentQuestion: () => {}
  };
  // 通过 renderResult 绑定 _currentCtx 为 target_bank
  window.AIUI.renderResult({
    json: { summary: '含公式精讲' },
    ctx: { bankId: 'target_bank', questionId: 'q_math', answered: true, correctAnswer: 'A', selected: 'A' }
  });
  const formulaNote = '公式 $$a+b$$ 与替换符 $1 $& 保持原样';
  assert.strictEqual(window.AIUI.commitNoteToApp(formulaNote), true);
  // 二次覆盖同一天的段落触发 headRe 替换分支
  assert.strictEqual(window.AIUI.commitNoteToApp(formulaNote + '（更新）'), true);
  const savedTargetNote = global.window.app.userNotesMap.target_bank.q_math.text;
  assert.ok(savedTargetNote.includes('$$a+b$$') && savedTargetNote.includes('$1 $&'), 'commitNoteToApp 不得因 String.replace 损坏 $$ 或 $1');
  assert.strictEqual(global.window.app.userNotesMap.other_bank.q_math, undefined, '笔记应写入 _currentCtx.bankId 对应题库而非当前练习库');
  assert.deepStrictEqual(flushedBanks, ['target_bank', 'target_bank'], 'flushSaveBankNotes 必须接收目标 bankId');

  console.log('✓ [P1-7/P2-1/P2-2/P2-4] 流式/非流式取消、NDJSON、围栏容错、缓存隔离淘汰与笔记防损坏通过');
  console.log('\n🎉 Step 3 AI 助教全链路专项测试 100% 通过！');
})().catch(err => {
  console.error('❌ Step 3 测试失败:', err);
  process.exit(1);
});
