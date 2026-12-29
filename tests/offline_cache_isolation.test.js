'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function worker(scope = 'https://quiz.example/a/', cachesByName = new Map()) {
  const listeners = {};
  const deleted = [];
  let network = async () => { throw Error('offline'); };
  const cache = name => {
    if (!cachesByName.has(name)) cachesByName.set(name, new Map());
    const rows = cachesByName.get(name);
    const key = req => new URL(typeof req === 'string' ? req : req.url, scope).href;
    return { addAll: async () => {}, match: async req => rows.get(key(req)), put: async (req, resp) => rows.set(key(req), resp) };
  };
  const context = {
    URL, Response, Promise, setTimeout, clearTimeout, Headers,
    location: { origin: new URL(scope).origin }, registration: { scope },
    addEventListener: (name, fn) => { listeners[name] = fn; },
    clients: { claim: async () => {} }, skipWaiting: async () => {},
    caches: {
      keys: async () => [...cachesByName.keys()], open: async name => cache(name),
      delete: async name => { deleted.push(name); return cachesByName.delete(name); },
      match: async req => {
        for (const name of cachesByName.keys()) { const hit = await cache(name).match(req); if (hit) return hit; }
      }
    },
    fetch: req => network(req)
  };
  context.self = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8'), context);
  return {
    deleted, cachesByName, name: vm.runInContext('typeof ACTIVE_CACHE_NAME === "string" ? ACTIVE_CACHE_NAME : CACHE_NAME', context),
    setNetwork: fn => { network = fn; },
    async activate() { let task; listeners.activate({ waitUntil: p => { task = p; } }); await task; },
    async request(rel, mode = 'cors', destination = '') {
      let task;
      const waits = [];
      listeners.fetch({ request: { url: new URL(rel, scope).href, method: 'GET', mode, destination, cache: 'default', headers: new Headers() },
        respondWith: p => { task = p; }, waitUntil: p => waits.push(p) });
      const response = await task;
      await Promise.all(waits);
      return response;
    }
  };
}

test('升级只清理本应用缓存，两个子路径安装使用独立缓存', async () => {
  const caches = new Map([['another-app-v1', new Map()]]);
  const a = worker('https://quiz.example/a/', caches);
  const b = worker('https://quiz.example/b/', caches);
  assert.notEqual(a.name, b.name);
  caches.set(a.name, new Map());
  caches.set(b.name, new Map());
  const old = a.name.replace(/v\d+\.\d+\.\d+$/, 'v0.0.0');
  caches.set(old, new Map());
  await a.activate();
  assert(caches.has('another-app-v1'));
  assert(caches.has(b.name));
  assert(!caches.has(old));
});

test('离线回退不读取其他应用或历史版本的同名资源', async () => {
  const w = worker();
  w.cachesByName.set('another-app', new Map([['https://quiz.example/a/app.js', new Response('foreign')]]));
  w.cachesByName.set(w.name, new Map([['https://quiz.example/a/app.js', new Response('current')]]));
  assert.equal(await (await w.request('app.js')).text(), 'current');
});

test('服务端 503 时使用可用缓存，缓存缺失则保留服务器错误响应', async () => {
  const w = worker();
  w.cachesByName.set(w.name, new Map([['https://quiz.example/a/app.js', new Response('cached')]]));
  w.setNetwork(async () => new Response('temporary failure', { status: 503 }));
  assert.equal(await (await w.request('app.js')).text(), 'cached');
  assert.equal((await w.request('missing.js')).status, 503);
});

test('不完整的部署不会把新脚本混入上一个已安装集合', async () => {
  const w=worker();
  w.cachesByName.set(w.name,new Map([['https://quiz.example/a/app.js',new Response('installed')]]));
  w.setNetwork(async()=>new Response('partial deployment'));
  const script=await w.request('app.js?v=next','cors','script');
  assert.equal(await script.text(),'installed');
  w.setNetwork(async()=>new Response('missing',{status:404}));
  assert.equal((await w.request('missing.js')).status,404);
});

