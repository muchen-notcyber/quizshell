'use strict';
// All HTTP traffic is confined to loopback. Historical runtime comes from local Git, never from an installation.
const {withBrowserAudit}=require('./browser_audit_session');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const {once}=require('node:events');
const http=require('node:http');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const root=path.resolve(__dirname,'..');
const out=path.join(root,'build_temp','peer-audit');

function legacySources(folder){
  const git=(args,input)=>execFileSync('git',args,{cwd:root,input,maxBuffer:8*1024*1024,windowsHide:true});
  function shards(dir){
    const ids=git(['ls-tree','27b6e34:src/'+dir]).toString().trim().split('\n')
      .filter(s=>s.endsWith('.js')).map(s=>s.split(/\s+/)[2]);
    assert.ok(ids.length>0);
    const data=git(['cat-file','--batch'],ids.join('\n')+'\n');
    const parts=[];
    let pos=0;
    for(const id of ids){
      const line=data.indexOf(10,pos);
      const [sha,type,len]=data.toString('ascii',pos,line).split(' ');
      assert.equal(sha,id);assert.equal(type,'blob');
      parts.push(data.subarray(line+1,line+1+Number(len)));
      pos=line+Number(len)+2;
    }
    return Buffer.concat(parts);
  }
  // Check out only 1.1.9 web dependencies into a private document root. Leave the
  // workspace, its index, built-in banks, dictionary and user profiles untouched.
  const web=path.join(folder,'web');
  fs.mkdirSync(web);
  const checkout=args=>execFileSync('git',args,{cwd:root,windowsHide:true,
    env:{...process.env,GIT_INDEX_FILE:path.join(folder,'legacy.index')}});
  checkout(['read-tree','27b6e34']);
  checkout(['checkout-index','--prefix='+web.replaceAll('\\','/')+'/', '--',
    'index.html','version.json','manifest.json','brand.config.json','icon.png',
    'style.css','ui_refine.css','security_crypto.js','bank_cleaner.js','shell_importer.js',
    'fsrs_engine.js','vocab_enrich.js','vocab_plus.js','recite_plus.js','ink_plus.js',
    'bank_cloud.js','app_updater.js','activation.js','shell_bootstrap.js','sw.js',
    ...git(['ls-tree','--name-only','27b6e34:ai']).toString().trim().split('\n')
      .filter(n=>/^[a-z_]+\.js$/.test(n)).map(n=>'ai/'+n)]);
  return new Map([
    ['@webRoot',web],
    ['ui_refine.js',shards('ui_refine')],
    ['app.js',shards('app')]
  ]);
}

async function davServer(){
  const state={files:new Map(),conflicts:0,disconnect:false,origins:new Set()};
  let pending=null,seq=0;
  const server=http.createServer(async(req,res)=>{
    const key=decodeURIComponent(req.url.split('/').at(-1));
    if(!state.origins.has(req.headers.origin))return res.writeHead(403).end();
    res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
    res.setHeader('Access-Control-Allow-Methods','MKCOL,GET,PUT,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers','authorization,content-type,if-match,if-none-match');
    res.setHeader('Access-Control-Expose-Headers','etag');
    const finish=(code,body='')=>res.writeHead(code).end(body);
    if(req.method==='OPTIONS')return finish(204);
    if(req.method==='MKCOL')return finish(201);
    if(req.method==='GET'){
      const entry=state.files.get(key);
      if(!entry)return finish(404);
      res.setHeader('ETag',entry.tag);
      return req.headers['if-none-match']===entry.tag?finish(304):finish(200,entry.body);
    }
    if(req.method!=='PUT')return finish(405);
    const chunks=[];for await(const c of req)chunks.push(c);
    const body=Buffer.concat(chunks).toString();
    if(key==='manifest.json'){
      if(state.disconnect){req.socket.destroy();return}
      if(state.race){
        if(!pending)await new Promise(resolve=>{
          const timer=setTimeout(()=>{state.race=false;pending=null;resolve()},8000);
          pending=()=>{clearTimeout(timer);resolve()};
        });
        else {state.race=false;pending();pending=null}
      }
      const prev=state.files.get(key);
      if(prev?req.headers['if-match']!==prev.tag:req.headers['if-none-match']!=='*'){
        state.conflicts++;return finish(412);
      }
    }
    const tag='"local-'+(++seq)+'"';
    state.files.set(key,{body,tag});res.setHeader('ETag',tag);
    finish(201);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const read=name=>JSON.parse(state.files.get(name).body);
  return Object.assign(state,{url:'http://127.0.0.1:'+server.address().port,close:()=>server.close(),
    remote(id){
      const m=read('manifest.json');
      return {meta:read(m.metaFile),bank:read(m.banks[id].file),rev:m.rev};
    }});
}

async function peer(browser,dav,folder,old=false,existingId=null){
  const {cdp,evaluate,on,baseUrl,pageErrors}=browser;
  dav.origins.add(baseUrl);
  await cdp('Network.enable');
  await cdp('Network.setBypassServiceWorker',{bypass:true});
  await cdp('Fetch.enable',{patterns:[{urlPattern:'http*'}]});
  const logs=[];
  on('Runtime.consoleAPICalled',event=>{
    if(event.type==='error'||event.type==='warning')logs.push(event.args.map(a=>String(a.value||a.description).slice(0,180)));
  });
  on('Fetch.requestPaused',({requestId,request})=>{
    const u=new URL(request.url);
    let action;
    if(![baseUrl,dav.url].includes(u.origin)||u.pathname.endsWith('.bank')){
      action=cdp('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
    }else action=cdp('Fetch.continueRequest',{requestId});
    action.catch(e=>pageErrors.push(e.message));
  });
  const run=(fn,...args)=>evaluate('('+fn+')(...'+JSON.stringify(args)+')');
  const open=async()=>{
    await cdp('Page.navigate',{url:baseUrl+'/index.html?audit='+Date.now()});
    await delay(350);
    for(let i=0;i<80;i++){
      if(await evaluate('!!(window.app && window.ShellUserStore?.isPreloaded() && !window.__SHELL_BOOTSTRAPPING)')){
        return;
      }
      await delay(100);
    }
    console.log('boot',await evaluate('[document.readyState,typeof QuizApp,!!window.app,window.__SHELL_BOOTSTRAPPING,window.ShellUserStore?.isPreloaded(),document.body.innerText.slice(0,120)]'),logs.slice(-4));
    throw Error('boot failed '+JSON.stringify(pageErrors));
  };
  await open();
  const fileInput=async(selector,name,data)=>{
    const file=path.join(folder,name);
    fs.writeFileSync(file,data);
    const {root}=await cdp('DOM.getDocument');
    const {nodeId}=await cdp('DOM.querySelector',{nodeId:root.nodeId,selector});
    assert.ok(nodeId,selector);
    await cdp('DOM.setFileInputFiles',{nodeId,files:[file]});
  };
  const version=()=>run(async()=> (await (await fetch('version.json')).json()).versionName);
  assert.equal(await version(),old?'1.1.9':'1.2.1');
  let id=existingId;
  if(existingId){
    assert.equal(await evaluate('app.currentBankId'),existingId);
  }else{
    const source={name:'synthetic-peers',questions:['q','n'].map(id=>({id,question:'ship '+id,
      type:'single',options:['port','starboard'],answer:'A'}))};
    await fileInput('#shell-bank-file-input','test.json',JSON.stringify(source));
    for(let i=0;i<100&&!await evaluate('app.getCurrentBank()?.name==="synthetic-peers"');i++)await delay(60);
    id=await run(async serverUrl=>{
      const bank=app.getCurrentBank();
      if(bank?.name!=='synthetic-peers')throw Error('File import failed '+ShellImporter.getLastError?.());
      app.saveWebdavConfig({serverUrl,username:'fake',passwordEnc:btoa('local'),enabled:true,autoSync:false,remoteDir:'test'});
      return bank.id;
    },dav.url);
  }
  return {id,run,open,pageErrors,version,
    sync:()=>run(()=>app.webdavSyncIncremental()),
    snapshot:()=>run(async()=>{await app.prepareTransfer();return app.buildBackupPayload()}),
    gzip:()=>run(async()=>{
      await app.prepareTransfer();
      return Array.from(await app.compressTextToGzip(JSON.stringify(app.buildBackupPayload())));
    }),
    importGzip:async bytes=>{
      await evaluate("app.dom.backupImportText.value=''");
      await fileInput('#backup-file-input','records.qsbak',Buffer.from(bytes));
      for(let i=0;i<80&&!await evaluate('!!app.dom.backupImportText.value');i++)await delay(50);
      return run(()=>app.receiveTransfer(JSON.parse(app.dom.backupImportText.value),{mode:'merge',silent:true}));
    },
    merge:data=>run(payload=>app.receiveTransfer(payload,{mode:'merge',silent:true}),data),
    state:()=>run(()=>({words:app.userVocabList.map(w=>w.word.toLowerCase()).sort(),
      exams:app.getExamHistory().map(x=>x.id).sort(),wrong:app.getQuestionWrongCount('q')}))};
}

async function check(a,b,dav,legacy){
  assert.equal(a.id,b.id);
  const id=a.id;
  await a.run(async()=>{
    app.addWordToVocab('port','first');
    app.userVocabList[0].addTime=Date.now()+3600000;
    await app.saveUserVocab();
    app.autoNextCorrect=false;app.handleOptionClick('B');
    await app.saveExamHistory([{id:'p',t:100,total:1,score:50}]);
    await app.prepareTransfer();
  });
  const old=await a.snapshot();
  assert.equal(old.banks[id].wrongCounts.q,1);
  await b.importGzip(await a.gzip());
  const first={words:['port'],exams:['p'],wrong:1};
  assert.deepEqual(await b.state(),first);
  await a.sync();await b.sync();
  const point=await a.run(async()=> (await app.createRecovery('synthetic')).key);
  await a.run(async()=>{
    app.removeVocabWords('PORT');
    await app.deleteExamHistoryRecord('p');
    app.clearQuestionWrongRecord('q');
    await app.prepareTransfer();
  });
  const cleared={words:[],exams:[],wrong:0};
  assert.deepEqual(await a.state(),cleared);
  await a.open();assert.deepEqual(await a.state(),cleared);
  await b.run(async()=>{
    app.addWordToVocab('dock','remote');
    await app.saveExamHistory(app.getExamHistory().concat({id:'peer',t:200,total:1,score:100}));
  });
  await b.sync();
  const remote=dav.remote(id);
  assert.ok(remote.meta.vocabByBank[id].some(v=>v.word==='dock'));
  assert.ok(remote.bank.examHistory.some(e=>e.id==='peer'));
  await a.sync();
  const filtered={words:['dock'],exams:['peer'],wrong:0};
  assert.deepEqual(await a.state(),filtered);
  await a.merge(old);
  assert.deepEqual(await a.state(),filtered);
  const before=await a.run(key=>app.readRecovery(key),point);
  assert.equal(before.banks[id].examHistory[0].id,'p');
  assert.equal(before.vocabByBank[id][0].word,'port');
  await b.merge(await a.snapshot());
  const other=await b.state();
  assert.deepEqual(other.exams,['p','peer']);
  assert.deepEqual(other.words,['dock','port']);
  await a.importGzip(await b.gzip());assert.deepEqual(await a.state(),filtered);
  await a.run(()=>app.addWordToVocab('port','re-added'));
  await a.merge(old);
  assert.equal(await a.run(()=>app.userVocabList.find(v=>v.word==='port').meaning),'re-added');
  await a.run(async payload=>app.receiveTransfer(payload,{mode:'overwrite',fields:['exam'],
    settings:false,global:false,manual:true,silent:true}),before);
  assert.deepEqual(await a.state(),{words:['dock','port'],exams:['p'],wrong:0});
  await a.open();assert.equal((await a.state()).wrong,0);
  await a.run(()=>app.addWordToVocab('offline','pending'));
  dav.disconnect=true;
  const rev=dav.remote(id).rev;
  await assert.rejects(a.sync(),/WebDAV|Failed to fetch/);
  dav.disconnect=false;
  assert.equal(dav.remote(id).rev,rev);
  await a.sync();
  assert.ok(dav.remote(id).meta.vocabByBank[id].some(v=>v.word==='offline'));
  await b.sync();await a.sync();
  await a.run(()=>app.addWordToVocab('left','A'));
  await b.run(()=>app.addWordToVocab('right','B'));
  dav.race=true;
  await Promise.all([a.sync(),b.sync()]);
  assert.ok(dav.conflicts>0);
  await a.sync();await b.sync();
  for(const peer of [a,b]){
    const words=(await peer.state()).words;
    for(const w of ['left','right','offline'])assert.ok(words.includes(w),w);
    assert.deepEqual(peer.pageErrors,[]);
  }
  const cloud=dav.remote(id);
  assert.ok(!JSON.stringify(cloud).includes('quiz_removed_'));
  for(const w of ['left','right','offline'])assert.ok(cloud.meta.vocabByBank[id].some(v=>v.word===w));
  await a.open();await b.open();
  assert.equal((await a.state()).wrong,0);
  const prev=await b.state();
  assert.equal(prev.wrong,legacy?1:0);
  assert.deepEqual(a.pageErrors,[]);
  assert.deepEqual(b.pageErrors,[]);
  if(!legacy)return;
  await b.run(async()=>{
    app.toggleCurrentFavorite();
    app.saveNoteFromInline('n','旧版测试笔记 ⚓',{silent:true,rerender:false});
    await app.prepareTransfer();
  });
  const backup=await b.snapshot();
  assert.equal(Object.keys(backup.banks[id].favorites).length,1);
  assert.equal(backup.banks[id].notes.n.text,'旧版测试笔记 ⚓');
  return async upgraded=>{
    const b=upgraded;
    const migrated=(await b.snapshot()).banks[id];
    for(const key of ['answers','favorites','notes','examHistory','fsrs']){
      assert.deepEqual(migrated[key],backup.banks[id][key],key);
    }
    const updated=await b.state();
    assert.deepEqual(updated.words,prev.words);
    assert.deepEqual(updated.exams,prev.exams);
    await b.sync();await a.sync();
    assert.equal((await a.state()).wrong,0);
    // Older writes can omit wrongCleared. A has just republished it, B must pull again.
    const cutoff=(await a.snapshot()).banks[id].learning.wrongCleared.q;
    assert.ok(cutoff>0);
    assert.equal(dav.remote(id).bank.learning.wrongCleared.q,cutoff);
    await b.sync();
    await b.open();
    assert.equal((await b.snapshot()).banks[id].learning.wrongCleared.q,cutoff);
    assert.equal((await b.state()).wrong,0);
    assert.equal((await a.snapshot()).banks[id].notes.n.text,'旧版测试笔记 ⚓');
    assert.equal(dav.remote(id).bank.notes.n.text,'旧版测试笔记 ⚓');
    assert.deepEqual(dav.remote(id).bank.favorites,backup.banks[id].favorites);
    assert.deepEqual((await a.snapshot()).banks[id].favorites,backup.banks[id].favorites);
    assert.deepEqual(b.pageErrors,[]);
    assert.deepEqual(a.pageErrors,[]);
  };
}
async function main(){
  for(const old of [false,true]){
    fs.mkdirSync(out,{recursive:true});
    const folder=fs.mkdtempSync(path.join(out,'fixture-'));
    console.log('1.2.1 vs '+(old?'1.1.9 web':'1.2.1'));
    const dav=await davServer();
    try{
      const legacy=old?legacySources(folder):undefined;
      await withBrowserAudit(out,async a=>{
        const left=await peer(a,dav,folder);
        let upgrade;
        const stages=[async b=>{
          const right=await peer(b,dav,folder,old);
          upgrade=await check(left,right,dav,legacy);
        }];
        if(old)stages.push(async b=>{
          legacy.clear();
          await upgrade(await peer(b,dav,folder,false,left.id));
        });
        await withBrowserAudit(out,stages,legacy);
        console.log('PASS file inputs, peer merge, reconnect, 412, recovery',
          {conflicts:dav.conflicts,rev:dav.remote(left.id).rev,restarted:old});
      });
    }finally{
      dav.close();
      if(path.dirname(folder)===out)fs.rmSync(folder,{recursive:true,force:true,maxRetries:3});
    }
  }
}
main().catch(e=>{console.error(String(e.stack||e).split('\n').slice(0,12).map(line=>line.slice(0,400)).join('\n'));process.exitCode=1});
