'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function load(bridge, additions = {}) {
  const sandbox = {
    window: { __SecurityEngine: bridge },
    document: { readyState: 'loading', addEventListener() {} },
    location: { protocol: 'https:' },
    Uint8Array, AbortController, Promise, Error, setTimeout, clearTimeout,
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    ...additions
  };
  // Expose the private transfer boundary only inside this VM.
  const source = fs.readFileSync(path.join(__dirname, '..', 'bank_cloud.js'), 'utf8')
    .replace('enqueueImport, getUrl, setUrl,', 'fetchBytes, enqueueImport, getUrl, setUrl,');
  vm.runInNewContext(source, sandbox);
  return sandbox.window.BankCloud.fetchBytes;
}

test('native chunks assemble known and unknown lengths with incremental progress', async () => {
  for (const total of [6, 0]) {
    let reads = 0;
    const closed = [];
    const fetchBytes = load({
      lanHttpRequest() { throw Error('whole-file bridge must not be used'); },
      async lanDownloadOpen() { return {ok:true,token:'t',total}; },
      async lanDownloadRead() { return {ok:true,b64:Buffer.from(++reads === 1 ? 'abc' : 'def').toString('base64'),done:reads===2}; },
      async lanDownloadClose(token) { closed.push(token); }
    });
    const progress = [];
    const bytes = await fetchBytes('http://192.168.1.2/test.bank', n=>progress.push(n));
    await Promise.resolve();
    assert.equal(Buffer.from(bytes).toString(), 'abcdef');
    assert(progress.includes(3) && progress.includes(6));
    assert.deepEqual(closed, ['t']);
  }
});

test('cancel on the final native progress update cannot return importable bytes', async () => {
  const controller=new AbortController();
  const fetchBytes=load({
    lanHttpRequest() {},
    async lanDownloadOpen() {return {ok:true,token:'t',total:3};},
    async lanDownloadRead() {return {ok:true,b64:'YWJj',done:true};},
    async lanDownloadClose() {}
  });
  await assert.rejects(fetchBytes('http://192.168.1.2/a.bank',n=>{if(n===3)controller.abort();},controller.signal),{name:'AbortError'});
});

test('cancel on a web progress callback cannot turn an aborted stream into success', async () => {
  const controller=new AbortController();
  let reads=0;
  const fetchBytes=load(null,{
    fetch:async()=>({ok:true,headers:{get:()=> '6'},body:{getReader:()=>({
      read:async()=>++reads===1?{done:false,value:new Uint8Array([1,2,3])}:{done:true},
      cancel:async()=>{}
    })}})
  });
  await assert.rejects(fetchBytes('https://example.test/a.bank',n=>{if(n===3)controller.abort();},controller.signal),{name:'AbortError'});
});

test('cancel returns immediately and closes a late native open handle', async () => {
  let finishOpen;
  const closed = [];
  const fetchBytes = load({
    lanHttpRequest() {},
    lanDownloadOpen: () => new Promise(resolve=>{finishOpen=resolve;}),
    lanDownloadRead() { throw Error('cancelled transfer must not read'); },
    async lanDownloadClose(token) { closed.push(token); }
  });
  const controller = new AbortController();
  const transfer = fetchBytes('http://192.168.1.2/test.bank', null, controller.signal);
  await Promise.resolve();
  controller.abort();
  await assert.rejects(transfer, {name:'AbortError'});
  finishOpen({ok:true,token:'late',total:5});
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(closed, ['late']);
});

test('truncated and empty non-final chunks fail and release the native handle', async () => {
  for (const piece of [{ok:true,b64:'YQ==',done:true},{ok:true,b64:'',done:false},{ok:false,error:'network lost'}]) {
    const closed = [];
    const fetchBytes = load({
      lanHttpRequest() {},
      async lanDownloadOpen() { return {ok:true,token:'t',total:9}; },
      async lanDownloadRead() { return piece; },
      async lanDownloadClose(token) { closed.push(token); }
    });
    await assert.rejects(fetchBytes('http://192.168.1.2/test.bank'));
    await Promise.resolve();
    assert.deepEqual(closed, ['t']);
  }
});
