'use strict';
// 新建临时浏览器配置，原生桥与 AI 都由页内合成响应代替。
const assert=require('node:assert/strict');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');

withBrowserAudit(path.resolve(__dirname,'../build_temp/def-edges'),async({cdp,evaluate,pageErrors,baseUrl})=>{
  await cdp('Network.enable');
  await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/api/sync/*','*/__api/*']});
  const run=fn=>evaluate('('+fn+')()');
  async function open(){
    await cdp('Page.navigate',{url:baseUrl+'/index.html?t='+Date.now()});
    await delay(300);
    for(let i=0;i<100;i++){
      if(await evaluate('!!(window.app && window.ShellUserStore?.isPreloaded() && !window.__SHELL_BOOTSTRAPPING)'))return;
      await delay(100);
    }
    throw Error('启动失败 '+pageErrors.join('\n'));
  }
  await open();
  const imported=await run(async()=>{
    const file=(name,question)=>new TextEncoder().encode(JSON.stringify({name,questions:[
      {id:'q',chapterId:'a',sectionId:1,question,options:['one','two'],answer:'A'}
    ]}));
    const files=[null,file('合成库一','ships ocean'),file('合成库二','ships')];
    const consumed=[];
    let token=1;
    window.__SecurityEngine={
      pendingImportInfo:()=>token?JSON.stringify({name:token+'.json',token,size:files[token].length,chunk:60}):'',
      pendingImportChunk:(off,len,n)=>{
        const bytes=files[n].slice(off,off+len);
        if(n===1 && off+len>=files[n].length)token=2;
        return btoa(String.fromCharCode(...bytes));
      },
      consumePendingImport:n=>{consumed.push(n);if(token===n)token=null}
    };
    await ShellImporter.notifyViewFile();
    if(app.banks.length!==2)throw Error('未导入两库 '+JSON.stringify(consumed));
    const bankId=app.currentBankId;
    const patch=await ShellImporter.applyBankPatch({bankId,questions:[
      {id:'new',chapterId:'a',sectionId:2,sectionTitle:'新增',question:'ship',analysis:'ocean',options:['A','B'],answer:'A'}
    ]});
    return [consumed,app.getCurrentBank().name,patch.added,app.getCurrentBank().chapters[0].sections.map(s=>s.questionCount)];
  });
  assert.deepEqual(imported,[[1,2],'合成库二',1,[1,1]]);
  await open();
  const search=await run(async()=>{
    const hits=await ShellSearchIndex.search({banks:app.banks,scope:'all',query:'ships ocean',limit:2});
    return [app.getCurrentBank().chapters[0].sections.map(s=>[s.title,s.questionCount]),
      hits.map(h=>[h.bankName,h.qid,h.partial])];
  });
  assert.deepEqual(search,[[['小节 1',1],['新增',1]],[['合成库一','q',false],['合成库二','new',false]]]);
  const host=await run(async()=>{
    let release,starts=0,live=false;
    const first=new Promise(resolve=>release=resolve);
    window.__SecurityEngine={
      lanSyncStart:async()=>{if(++starts===1)await first;live=true;return {ok:true,pin:starts===1?'1111':'2222',ips:['127.0.0.1'],port:1}},
      lanSyncStop:async()=>{live=false}
    };
    const old=app.startLanSyncHost();
    app.stopLanSyncHost();
    const next=app.startLanSyncHost();
    release();await Promise.all([old,next]);
    const result=[live,document.getElementById('lan-sync-pin-box').textContent,!!app._lanSyncPollTimer];
    app.stopLanSyncHost();
    return result;
  });
  assert.deepEqual(host,[true,'2222',true]);
  const ai=await run(async()=>{
    let aborted=0;
    const requests=[];
    window.AIAssistant={configured:()=>true,abort:()=>aborted++,explain:(_,o)=>new Promise(resolve=>requests.push({o,resolve}))};
    window.AIClient={extractStreamingJsonPreview:text=>({isFreeText:true,text})};
    const first=AIUI.runExplain('standard');
    const cancel=document.getElementById('ai-cancel-btn');
    requests[0].o.onStreamDelta('old','old');
    await new Promise(r=>setTimeout(r,100));
    const stop=document.getElementById('ai-stream-stop-btn');
    const second=AIUI.runExplain('standard');
    cancel.click();stop.click();
    requests[1].o.onStreamDelta('fresh','fresh');
    requests[0].resolve({});await first;
    await new Promise(r=>setTimeout(r,100));
    const visible=document.getElementById('ai-body').textContent.includes('fresh');
    requests[1].resolve({json:{summary:'final'}});await second;
    requests[1].o.onStreamDelta('stale','stale');
    await new Promise(r=>setTimeout(r,100));
    return [aborted,visible,!!document.getElementById('ai-stream-stop-btn')];
  });
  assert.deepEqual(ai,[0,true,false]);
  assert.deepEqual(pageErrors,[]);
  console.log('PASS: synthetic files, patch, persisted search, LAN listener and AI controls');
}).catch(e=>{console.error(e);process.exitCode=1});
