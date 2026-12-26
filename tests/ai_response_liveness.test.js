'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const ROOT = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const cfg = { baseUrl: 'https://example.invalid/v1', apiKey: 'test-only', model: 'test' };
const messages = [{ role: 'user', content: 'test' }];
const pending = () => new Promise(() => {});

function client(fetchImpl) {
  const sb = { console, URL, AbortController, TextDecoder, setTimeout, clearTimeout, fetch: fetchImpl };
  sb.window = sb;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'ai/ai_client.js'), 'utf8'), sb);
  return sb.AIClient;
}

function streaming(read) {
  let cancelled = false;
  let released = false;
  return {
    ok: true, status: 200, headers: { get: () => 'text/event-stream' },
    body: { getReader: () => ({ read, cancel() { cancelled = true; }, releaseLock() { released = true; } }) },
    get cancelled() { return cancelled; }, get released() { return released; }
  };
}
const chunk = text => ({ done: false, value: new TextEncoder().encode(text) });
const delta = text => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n';

test('AI completes on DONE / finish_reason / Ollama done even when the connection stays open', async () => {
  for (const ending of ['data: [DONE]\n\n', 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n']) {
    let reads = 0;
    const res = streaming(() => ++reads === 1 ? Promise.resolve(chunk(delta('已完成') + ending)) : pending());
    const c = client(async () => res);
    assert.equal(await c.chat(cfg, messages, { onDelta() {}, timeoutMs: 80 }), '已完成');
    assert.equal(reads, 1);
    assert.ok(res.cancelled && res.released);
  }
  let reads = 0;
  const res = streaming(() => ++reads === 1 ? Promise.resolve(chunk('{"message":{"content":"完成"},"done":true}\n')) : pending());
  res.headers.get = () => 'application/x-ndjson';
  assert.equal(await client(async () => res).chat(cfg, messages, { onDelta() {}, timeoutMs: 80 }), '完成');
});

test('AI keeps fragmented UTF-8 and final SSE line without a newline', async () => {
  const bytes = new TextEncoder().encode(delta('中文输出') + 'data: [DONE]');
  let n = 0;
  const res = streaming(async () => n < bytes.length ? { done: false, value: bytes.slice(n, ++n) } : { done: true });
  assert.equal(await client(async () => res).chat(cfg, messages, { onDelta() {}, timeoutMs: 100 }), '中文输出');
});

test('AI heartbeats cannot keep an empty response loading forever', async () => {
  let reads = 0;
  const res = streaming(async () => { reads++; await delay(5); return chunk(': keep-alive\n\n'); });
  const c = client(async () => res);
  await assert.rejects(c.chat(cfg, messages, { onDelta() {}, timeoutMs: 45 }), /长时间没有输出/);
  assert.ok(reads > 2);
  assert.ok(res.cancelled && res.released);
});

test('AI total deadline also stops continuous reasoning without an answer', async () => {
  const res = streaming(async () => {
    await delay(4);
    return chunk('data: {"choices":[{"delta":{"reasoning_content":"思考"}}]}\n\n');
  });
  await assert.rejects(client(async () => res).chat(cfg, messages, { onDelta() {}, timeoutMs: 100, maxDurationMs: 60 }), /你设置的等待上限/);
  assert.ok(res.cancelled);
});

test('AI defaults remove the old total deadline and 0 omits the token cap', async () => {
  const scheduled = [];
  let sent;
  const sb = { console, URL, AbortController, TextDecoder, clearTimeout,
    setTimeout(fn, ms) { scheduled.push(ms); return setTimeout(fn, ms); },
    fetch: async (_url, opts) => { sent = JSON.parse(opts.body); return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: '完整答案' } }] }) }; }
  };
  sb.window = sb;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'ai/ai_client.js'), 'utf8'), sb);
  assert.equal(await sb.AIClient.chat({ ...cfg, maxTokens: 0 }, messages), '完整答案');
  assert.ok(!scheduled.includes(180000));
  assert.ok(scheduled.includes(300000));
  assert.equal('max_tokens' in sent, false);
  await sb.AIClient.chat({ ...cfg, maxTokens: 24000 }, messages, { maxTokens: 800 });
  assert.equal(sent.max_tokens, 24000);
});

test('AI unlimited idle waiting remains cancellable and finite settings apply to reasoning', async () => {
  let abort;
  const res = streaming(pending);
  const promise = client(async () => res).chat({ ...cfg, maxDurationMinutes: 0, idleTimeoutSeconds: 0 }, messages,
    { onDelta() {}, onAbort(fn) { abort = fn; } });
  await delay(15);
  abort();
  await assert.rejects(promise, e => e.isAborted);
  assert.ok(res.cancelled);
  const active = streaming(async () => { await delay(3); return chunk('data: {"choices":[{"delta":{"reasoning_content":"推导"}}]}\n\n'); });
  await assert.rejects(client(async () => active).chat({ ...cfg, maxDurationMinutes: 0.001, idleTimeoutSeconds: 1 }, messages,
    { onDelta() {} }), /你设置的等待上限/);
});

test('AI cancellation settles immediately even if fetch / reader / text ignores AbortSignal', async () => {
  const stuckStream = streaming(pending);
  const responses = [null, stuckStream,
    { ok: true, status: 200, text: pending },
    { ok: false, status: 400, text: pending }];
  for (const response of responses) {
    let abort;
    const c = client(response ? async () => response : pending);
    const promise = c.chat(cfg, messages, { timeoutMs: 120, onDelta: response === stuckStream ? () => {} : undefined, onAbort: fn => { abort = fn; } });
    await delay(5);
    abort();
    await assert.rejects(promise, err => err.name === 'AbortError' && err.isAborted === true);
  }
  assert.ok(stuckStream.cancelled && stuckStream.released);
});

test('AI bounds failed headers and error response bodies', async () => {
  for (const fetchImpl of [pending, async () => ({ ok: false, status: 500, text: pending })]) {
    await assert.rejects(client(fetchImpl).chat(cfg, messages, { timeoutMs: 20 }), /超时/);
  }
});

test('AI reports think-tag-only output instead of returning an invisible answer', async () => {
  const c = client(async () => ({ ok: true, status: 200,
    text: async () => JSON.stringify({ choices: [{ message: { content: '<think>仍在分析</think>' } }] }) }));
  await assert.rejects(c.chat(cfg, messages), /思考内容.*尚未生成答案/);
});

test('AI adapts successive unsupported parameters before showing an error', async () => {
  const bodies = [];
  const c = client(async (_url, opts) => {
    const body = JSON.parse(opts.body); bodies.push(body);
    const error = body.temperature != null ? 'Unsupported temperature' : body.max_tokens != null ? 'Use max_completion_tokens; unsupported max_tokens' : body.stream ? 'Unsupported stream' : '';
    return { ok: !error, status: error ? 400 : 200,
      text: async () => JSON.stringify(error ? { error: { message: error } } : { choices: [{ message: { content: '已生成答案' } }] }) };
  });
  let visible;
  assert.equal(await c.chat(cfg, messages, { onDelta: (_d, full) => { visible = full; } }), '已生成答案');
  assert.equal(bodies.length, 4);
  assert.equal(bodies[3].stream, false);
  assert.equal(visible, '已生成答案');
});

test('Real HTTP stream returns at DONE and closes upstream instead of waiting for socket EOF', async () => {
  let upstreamClosed = false;
  const server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(delta('真实流结束') + 'data: [DONE]\n\n');
    res.on('close', () => { upstreamClosed = true; });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const c = client(fetch);
    const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
    assert.equal(await c.chat({ ...cfg, baseUrl }, messages, { onDelta() {}, timeoutMs: 1000 }), '真实流结束');
    for (let n = 0; n < 30 && !upstreamClosed; n++) await delay(10);
    assert.ok(upstreamClosed, 'Completed streams must release the upstream connection');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

function stuckCache(kind) {
  let aborted = false;
  const db = { transaction() {
    const tx = { abort() { aborted = true; if (tx.onabort) tx.onabort(); }, objectStore: () => ({
      get: () => ({}), put: () => ({}), count: () => ({})
    }) };
    if (kind === 'prune') setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 1);
    return tx;
  } };
  const sb = { setTimeout: (fn, ms) => setTimeout(fn, ms === 1500 ? 20 : ms), clearTimeout,
    indexedDB: { open() { const req = { result: db }; setTimeout(() => req.onsuccess(), 0); return req; } } };
  sb.window = sb;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'ai/ai_cache.js'), 'utf8'), sb);
  return { cache: sb.AICache, aborted: () => aborted };
}

test('AI stuck IndexedDB reads and writes fall back to memory without blocking', async () => {
  const reading = stuckCache();
  assert.equal(await reading.cache.get('missing'), null);
  assert.ok(reading.aborted());
  const writing = stuckCache();
  const value = { summary: '已收到正文' };
  assert.equal(await writing.cache.put('answer', value), false);
  assert.equal(await writing.cache.get('answer'), value);
  assert.ok(writing.aborted());
  const pruning = stuckCache('prune');
  assert.equal(await pruning.cache.put('answer', value), true);
});
