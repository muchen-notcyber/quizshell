'use strict';
// Production service-worker lifecycle with a minimal synthetic shell; no user banks or accounts.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
const worker=fs.readFileSync(path.resolve(__dirname,'../sw.js'),'utf8').replace(
  /const PRECACHE_ASSETS = \[[\s\S]*?\];/,"const PRECACHE_ASSETS = ['./','./index.html','./app.js'];");
const oldWorker=worker.replace(/const ACTIVE_CACHE_NAME = CACHE_NAMESPACE \+ '[^']*' \+ CACHE_NAME;/,
  "const ACTIVE_CACHE_NAME = CACHE_NAMESPACE + 'ui-v5-spatial-20261225.3-datafix2-ice3:' + CACHE_NAME;");
const html='<!doctype html><title>Synthetic offline shell</title><main>Offline upgrade fixture</main><script src="./app.js"></script>';
const sources=new Map([['offline-fixture/',html],['offline-fixture/index.html',html],
  ['offline-fixture/app.js',"window.fixtureBuild='before-data-fixes';"],['offline-fixture/sw.js',oldWorker]]);
withBrowserAudit(path.resolve(__dirname,'../build_temp/rc-offline-upgrade'),async({cdp,evaluate,baseUrl,pageErrors})=>{
  const run=fn=>evaluate('('+fn+')()');
  await cdp('Network.enable');
  await cdp('Page.navigate',{url:baseUrl+'/offline-fixture/index.html'});
  await delay(200);
  await run(async()=>{await caches.open('unrelated-app-fixture');await navigator.serviceWorker.register('./sw.js');await navigator.serviceWorker.ready});
  for(let i=0;i<80 && !await run(()=>!!navigator.serviceWorker.controller);i++)await delay(100);
  assert.equal(await run(()=>!!navigator.serviceWorker.controller),true);
  sources.set('offline-fixture/app.js',"window.fixtureBuild='with-data-fixes';");
  sources.set('offline-fixture/sw.js',worker);
  await run(async()=>{await (await navigator.serviceWorker.getRegistration()).update()});
  let upgraded=false;
  for(let i=0;i<80;i++){
    upgraded=await run(async()=>{
      const names=await caches.keys();
      for(const name of names.filter(n=>n.startsWith('quizshell-scope-'))){
        const response=await (await caches.open(name)).match('./app.js');
        if(response && (await response.text()).includes('with-data-fixes'))return true;
      }
      return false;
    });
    if(upgraded)break;await delay(100);
  }
  assert.equal(upgraded,true,'installed clients must install a new coherent asset cache for the data fixes');
  await cdp('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await cdp('Page.navigate',{url:baseUrl+'/offline-fixture/index.html?offline=1'});
  for(let i=0;i<60 && !await run(()=>window.fixtureBuild==='with-data-fixes');i++)await delay(100);
  assert.deepEqual(await run(async()=>[window.fixtureBuild,(await caches.keys()).includes('unrelated-app-fixture')]),['with-data-fixes',true]);
  assert.deepEqual(pageErrors,[]);
  console.log('PASS: production worker upgrade, coherent new asset cache, offline reload and unrelated cache preservation (synthetic shell)');
},sources).catch(e=>{console.error(e);process.exitCode=1});