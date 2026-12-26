'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');

function fixture() {
  const store = new Map();
  const cache = new Map();
  const requests = [];
  let response = '{"summary":"压力差驱动流动，需先比较进出口压力。"}';
  const ctx = { bankId: 'bank1', questionId: 'q1', bankName: '练习库', stem: '流动的必要条件是什么？',
    options: [{ key: 'A', text: '存在压力差' }, { key: 'B', text: '压力相同' }], answered: true,
    selected: 'B', correctAnswer: 'A', isCorrect: false };
  const sb = { console, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    addEventListener() {}, removeEventListener() {}, document: { getElementById: () => null, querySelectorAll: () => [] },
    __safeStorage: { get: k => store.get(k), set: (k, v) => store.set(k, v) },
    AIContext: { build: () => ctx }, AIUI: { refreshEntry() {} } };
  sb.window = sb;
  for (const file of ['ai_prompts.js', 'ai_cache.js', 'ai_client.js', 'ai_bootstrap.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'ai', file), 'utf8'), sb);
  }
  sb.AICache.get = async k => cache.get(k) || null;
  sb.AICache.put = async (k, value) => { cache.set(k, value); return true; };
  sb.AIClient.chat = async (_cfg, messages, opts) => {
    requests.push(JSON.parse(JSON.stringify(messages)));
    if (typeof response === 'function') return response(messages, opts);
    return response;
  };
  sb.AIAssistant.saveCfg({ enabled: true, baseUrl: 'https://test.invalid/v1', model: 'fixture', apiKey: 'test', dailyLimit: 500 });
  return { sb, ctx, requests, cache, a: sb.AIAssistant, respond: value => { response = value; } };
}

test('同题追问发送最近对话，指代可以接上，历史有界', async () => {
  const f = fixture();
  await f.a.explain('standard', { ctx: f.ctx });
  f.respond('先比较入口和出口的压力。');
  await f.a.followup('怎么判断方向？', null, 'standard', null, { ctx: f.ctx });
  f.respond('压力较高的一侧向较低的一侧流动。');
  await f.a.followup('这一步为什么？', null, 'standard', null, { ctx: f.ctx });
  const messages = f.requests.at(-1);
  assert.ok(messages[1].content.includes('压力差驱动流动'));
  assert.deepEqual(messages.slice(2), [
    { role: 'user', content: '怎么判断方向？' },
    { role: 'assistant', content: '先比较入口和出口的压力。' },
    { role: 'user', content: '这一步为什么？' }
  ]);
  for (let n = 0; n < 7; n++) await f.a.followup('继续举例' + n, null, 'standard', null, { ctx: f.ctx });
  assert.equal(f.a._conversation.length, 4);
  assert.ok(f.requests.at(-1).length <= 11);
  assert.ok(!JSON.stringify(f.requests.at(-1)).includes('怎么判断方向？'));
});

test('换题、重新生成、切换作答状态后清空旧对话，不串题或泄露已作答答案', async () => {
  const f = fixture();
  f.respond('上一题的独有讲解标记');
  await f.a.followup('上一题的问题', null, 'standard', null, { ctx: f.ctx });
  const next = { ...f.ctx, questionId: 'q2', stem: '新题的题干' };
  await f.a.followup('新题怎么想？', null, 'standard', null, { ctx: next });
  assert.ok(!JSON.stringify(f.requests.at(-1)).includes('上一题的独有讲解标记'));
  assert.ok(f.requests.at(-1)[1].content.includes('新题的题干'));
  f.respond('{"summary":"新的解析"}');
  await f.a.explain('standard', { ctx: next, force: true });
  assert.equal(f.a._conversation.length, 0);
  await f.a.followup('解释一下', null, 'standard', null, { ctx: next });
  const guide = { ...next, answered: false, selected: '', analysis: '不应发出的解析', correctAnswer: 'SECRET-ANSWER' };
  await f.a.followup('给一点提示', null, 'standard', null, { ctx: guide });
  const body = JSON.stringify(f.requests.at(-1));
  assert.ok(!body.includes('SECRET-ANSWER') && !body.includes('不应发出的解析') && !body.includes('新的解析'));
  assert.ok(body.includes('引导模式'));
});

test('失败及取消的追问不进入历史、不计成功额度', async () => {
  const f = fixture();
  f.respond(() => { throw new Error('断网'); });
  const usage = f.a.usageToday();
  await assert.rejects(f.a.followup('问题'), /断网/);
  assert.equal(f.a._conversation.length, 0);
  assert.equal(f.a.usageToday(), usage);
  f.respond(async (_messages, opts) => {
    opts.onAbort(() => {}); f.a.abortFollowup(); return '已失效回答';
  });
  await assert.rejects(f.a.followup('已取消的问题'), /取消/);
  assert.equal(f.a._conversation.length, 0);
  assert.equal(f.a.usageToday(), usage);
});

test('最新自由文本讲解优先于旧缓存，短回答可展示，空结构不缓存', async () => {
  const f = fixture();
  const key = f.sb.AICache.key(f.ctx, 'standard');
  f.cache.set(key, { json: { summary: '缓存旧讲解' }, promptVersion: f.sb.AIPrompts.VERSION });
  f.respond('有压力差才会流动。');
  const result = await f.a.explain('standard', { ctx: f.ctx, force: true });
  assert.equal(result.rawFallback, true);
  assert.equal(result.json.summary, '有压力差才会流动。');
  f.respond('进一步解释');
  await f.a.followup('为什么？', null, 'standard');
  assert.ok(f.requests.at(-1)[1].content.includes('有压力差才会流动。'));
  assert.ok(!f.requests.at(-1)[1].content.includes('缓存旧讲解'));
  const usage = f.a.usageToday();
  f.respond('{}');
  await assert.rejects(f.a.explain('standard', { ctx: f.ctx, force: true }), /没有给出有效讲解/);
  assert.equal(f.a.usageToday(), usage);
  assert.equal(f.cache.get(key).json.summary, '缓存旧讲解');
});

test('缓存隔离 API 地址、选项内容和原解析的变化', () => {
  const f = fixture();
  const initial = f.sb.AICache.key(f.ctx, 'standard');
  f.a.cfg.baseUrl = 'https://another.invalid/v1';
  assert.notEqual(f.sb.AICache.key(f.ctx, 'standard'), initial);
  f.a.cfg.baseUrl = 'https://test.invalid/v1';
  assert.notEqual(f.sb.AICache.key({ ...f.ctx, options: [{ key: 'A', text: '完全不同的选项' }] }, 'standard'), initial);
  assert.notEqual(f.sb.AICache.key({ ...f.ctx, analysis: '已更正的原解析' }, 'standard'), initial);
});

test('提示词先给结论再讲依据，流式光标跟随实际字段输出顺序', () => {
  const f = fixture();
  const prompt = f.sb.AIPrompts.systemPrompt('standard', true);
  const schema = prompt.slice(prompt.indexOf('9. 输出 schema'));
  assert.ok(schema.indexOf('"summary"') < schema.indexOf('"examPoint"'));
  assert.ok(prompt.includes('题干线索 → 原理或因果 → 本题判断'));
  const preview = f.sb.AIClient.extractStreamingJsonPreview('{"summary":"结论已生成","examPoint":{"tag":"压差');
  assert.equal(preview.activeField, 'examPoint');
  assert.equal(preview.data.summary, '结论已生成');
});

test('白话解释、具体例子、同类题步骤都可展示，引导模式屏蔽解答例子', () => {
  const f = fixture();
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'ai/ai_ui.js'), 'utf8'), f.sb);
  const explanation = { summary: '压力差推动流体。', plainExplanation: '压力可以理解成流体受到的推力。',
    correctReason: '先比较两端压力。', workedExample: '举例：按压装水的软瓶，瓶内压力升高，水流出。',
    nextTime: ['先找两端压力条件', '再判断高压到低压的方向'] };
  const output = f.sb.AIUI.buildStructuredCardsHtml(explanation, f.ctx).join('');
  assert.ok(output.includes('压力可以理解成') && output.includes('按压装水的软瓶') && output.includes('先找两端压力条件'));
  assert.ok(output.indexOf('压力差推动') < output.indexOf('压力可以理解成'));
  const guided = f.sb.AIUI.buildStructuredCardsHtml(explanation, { ...f.ctx, answered: false }).join('');
  assert.ok(!guided.includes('按压装水的软瓶') && !guided.includes('先比较两端压力。'));
  assert.ok(!f.sb.AIPrompts.systemPrompt('standard', false).includes('"workedExample"'));
});
