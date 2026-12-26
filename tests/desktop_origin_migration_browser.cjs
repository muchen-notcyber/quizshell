'use strict';
// Real Chromium/IndexedDB regression for a single record above the 32 MiB HTTP limit.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'build_temp', 'migration-fix');
const delay = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const source = spawnSync('python', ['-c', 'import sys,desktop_app;sys.stdout.buffer.write(desktop_app.MIGRATION_EXPORT_HTML.encode("utf-8"))'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(source.status, 0, source.stderr);
  const html = source.stdout.replace("window.location.replace('https://app.quizshell.local/index.html?__migrate=1');", 'window.__exportDone=true;');
  const bootstrap = fs.readFileSync(path.join(ROOT, 'shell_bootstrap.js'), 'utf8').replaceAll('\r\n', '\n');
  const begin = bootstrap.indexOf('  async function runDesktopOriginMigration()');
  const end = bootstrap.indexOf('\n  try {\n    await runDesktopOriginMigration()', begin);
  assert(begin >= 0 && end > begin);
  const restoreFunction = bootstrap.slice(begin, end);
  let failChunk = true, wire = '', maxRequest = 0, chunks = 0, summary, wireBuffer, marked;
  const server = http.createServer(async (req, res) => {
    if (req.url.startsWith('/testapi/meta')) {
      res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ ...summary, complete: true }));
    }
    if (req.url.startsWith('/testapi/chunk')) {
      const off = Number(new URL(req.url, 'http://localhost').searchParams.get('offset'));
      const bytes = wireBuffer.subarray(off, off + 256 * 1024);
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ b64: bytes.toString('base64'), nextOffset: off + bytes.length, eof: off + bytes.length >= wireBuffer.length }));
    }
    if (req.url.startsWith('/restore')) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end('<!doctype html><div id="app-splash-screen"></div><script>' +
        `window.pywebview={api:{get_migration_meta:()=>fetch('/testapi/meta').then(r=>r.json()),read_migration_chunk:()=>{throw Error('unbounded bridge used')},read_migration_text_chunk:off=>fetch('/testapi/chunk?offset='+off).then(r=>r.json()),mark_migration_done:stats=>fetch('/testapi/done',{method:'POST',body:JSON.stringify(stats)}).then(r=>r.json())}};` +
        restoreFunction + '\nrunDesktopOriginMigration().then(result=>{window.__restoreDone=result;});</script>');
    }
    if (req.method !== 'POST') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end(req.url === '/seed' ? '<!doctype html><title>migration test</title>' : html);
    }
    let raw = '';
    for await (const part of req) raw += part.toString('utf8');
    maxRequest = Math.max(maxRequest, Buffer.byteLength(raw));
    if (Buffer.byteLength(raw) > 32 * 1024 * 1024) { res.writeHead(413); return res.end('{}'); }
    const body = JSON.parse(raw);
    if (req.url === '/testapi/done') marked = body;
    if (req.url.endsWith('/begin')) { wire = ''; chunks = 0; summary = undefined; }
    if (req.url.endsWith('/append')) wire += body.items.map(x => JSON.stringify(x) + '\n').join('');
    if (req.url.endsWith('/append_chunk')) {
      if (failChunk) { res.writeHead(503); return res.end('{}'); }
      chunks++; wire += body.text;
    }
    if (req.url.endsWith('/finish')) { summary = body; wireBuffer = Buffer.from(wire, 'utf8'); }
    res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true}');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const profile = path.join(OUT, 'browser-' + Date.now());
  const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
    '--headless=new', '--disable-gpu', '--disable-extensions', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'
  ], { windowsHide: true, stdio: 'ignore' });
  let ws, call;
  try {
    let port;
    for (let i = 0; i < 100; i++) {
      try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; break; } catch {}
      await delay(100);
    }
    assert(port, 'Edge started');
    const target = await (await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', { method: 'PUT' })).json();
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise(r => ws.addEventListener('open', r, { once: true }));
    let seq = 0; const pending = new Map();
    const browserErrors = [];
    ws.addEventListener('message', e => {
      const m = JSON.parse(e.data);
      if (m.method === 'Runtime.exceptionThrown') browserErrors.push(m.params.exceptionDetails);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') browserErrors.push(m.params.args);
      if (pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.timer);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
      }
    });
    call = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout ' + method)); }, 30000);
      pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result?.value;
    };
    await call('Runtime.enable');
    await call('Page.navigate', { url: base + '/seed' });
    await delay(300);
    await evaluate(`(async()=>{
      const db=await new Promise((r,j)=>{const q=indexedDB.open('quizshell_db',4);q.onupgradeneeded=()=>{
        q.result.createObjectStore('banks',{keyPath:'id'});
        q.result.createObjectStore('bank_images');
      };q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error);});
      const tx=db.transaction(['banks','bank_images'],'readwrite');
      tx.objectStore('banks').put({id:'huge',name:'题库😀',data:'x'.repeat(40*1024*1024)+'😀结束'});
      for(let i=0;i<25;i++)tx.objectStore('banks').put({id:'small-'+i,name:'题目 '+i});
      tx.objectStore('bank_images').put({blob:new Blob([new Uint8Array([0,128,255])],{type:'image/png'}),bytes:new Uint8Array([1,2,3]),date:new Date(123456)},new Date(234567));
      await new Promise((r,j)=>{tx.oncomplete=r;tx.onabort=()=>j(tx.error);});db.close();localStorage.setItem('progress','学习进度');return true;
    })()`);
    await call('Page.navigate', { url: base + '/__migration_export.html' });
    let failure;
    for (let i = 0; i < 200; i++) {
      failure = await evaluate(`({url:location.href,text:document.getElementById('msg')?.textContent,visible:document.getElementById('actions')?.hidden===false})`);
      if (failure.visible) break;
      await delay(100);
    }
    assert(failure.visible, JSON.stringify(failure));
    assert.match(failure.text, /HTTP 503/);
    assert(failure.url.startsWith(base), 'failure preserves source origin');
    assert.equal(summary, undefined, 'failure never publishes a bundle');
    failChunk = false;
    await evaluate(`document.getElementById('retry').click();true`);
    for (let i = 0; i < 300 && !summary; i++) await delay(100);
    assert(summary, 'retry finishes migration');
    assert(chunks > 100, 'large record was split');
    assert(maxRequest < 2 * 1024 * 1024, 'every request is bounded');
    const records = wire.trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(records.length, summary.totalLines);
    const huge = records.find(x => x.store === 'banks' && x.value.id === 'huge');
    assert.equal(huge.value.data, 'x'.repeat(40 * 1024 * 1024) + '😀结束');
    assert.equal(huge.value.name, '题库😀');
    const image = records.find(x => x.store === 'bank_images');
    assert.equal(image.value.blob.b64, 'AID/');
    assert.equal(image.value.bytes.b64, 'AQID');
    assert.equal(image.value.date.ms, 123456);
    assert.equal(image.key.ms, 234567);
    assert(records.some(x => x.kind === 'ls' && x.key === 'progress' && x.value === '学习进度'));
    await call('Page.navigate', { url: base.replace('127.0.0.1', 'localhost') + '/restore?__migrate=1' });
    let restored = false;
    for (let i = 0; i < 300; i++) {
      restored = await evaluate('window.__restoreDone===true'); if (restored) break;
      await delay(100);
    }
    assert(restored, 'streamed restore finishes before app startup: ' + JSON.stringify({errors:browserErrors, state:await evaluate('({url:location.href,text:document.body.innerText})')}));
    assert(marked?.verified && marked?.streamed, 'only verified restore marks completion');
    const restoredData = await evaluate(`(async()=>{
      const db=await new Promise(r=>{let q=indexedDB.open('quizshell_db');q.onsuccess=()=>r(q.result);});
      const get=(sn,key)=>new Promise((r,j)=>{let q=db.transaction(sn).objectStore(sn).get(key);q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error);});
      const bank=await get('banks','huge'),image=await get('bank_images',new Date(234567));
      const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(bank.data)))].map(x=>x.toString(16).padStart(2,'0')).join('');
      db.close();return {hash,name:bank.name,blob:[...new Uint8Array(await image.blob.arrayBuffer())],bytes:[...image.bytes],date:image.date.getTime(),progress:localStorage.getItem('progress')};
    })()`);
    const hash = crypto.createHash('sha256').update(huge.value.data).digest('hex');
    assert.equal(restoredData.hash, hash); assert.equal(restoredData.name, '题库😀');
    assert.deepEqual(restoredData.blob, [0, 128, 255]); assert.deepEqual(restoredData.bytes, [1, 2, 3]);
    assert.equal(restoredData.date, 123456); assert.equal(restoredData.progress, '学习进度');
    const result = { passed: true, totalLines: summary.totalLines, chunks, maxRequestBytes: maxRequest, largeRecordSha256: hash, failureAndRetry: true, binaryAndUnicode: true, streamedRestore: true };
    fs.writeFileSync(path.join(OUT, 'browser-result.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  } finally {
    if (call) { try { await call('Browser.close'); } catch {} }
    if (ws) ws.close();
    edge.kill(); server.close();
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
