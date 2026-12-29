'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
const {practiceBank}=require('./fixtures/practice');
const root=path.resolve(__dirname,'..'),out=path.join(root,'build_temp/account-sync-audit');
const uid='00000000-0000-4000-8000-000000000001';
function mock(initial){
  const uid='00000000-0000-4000-8000-000000000001';
  for(const [k,v] of Object.entries({quiz_notice_flow_restored_20261031:'1',quiz_notice_permanent_agreed:'true',quiz_notice_shown_count:'2',quiz_onboarding_done:'true',quizshell_learning_owner_v1:uid}))localStorage.setItem(k,v);
  const copy=v=>JSON.parse(JSON.stringify(v));
  window.__B={row:initial,delta:true,log:[],fail:null,race:false};
  const real=window.fetch;
  window.fetch=async(url,options={})=>{
    if(!String(url).includes('.supabase.co/'))return real(url,options);
    const B=window.__B,path=new URL(url).pathname,query=new URL(url).searchParams,body=options.body?JSON.parse(options.body):null;
    const reply=(data,status=200)=>{const text=JSON.stringify(data);B.log.push({path,method:options.method,up:new TextEncoder().encode(options.body||'').length,down:new TextEncoder().encode(text).length,status});return new Response(text,{status,headers:{'Content-Type':'application/json'}})};
    if(B.offline)throw new TypeError('synthetic cloud offline');
    if(path.startsWith('/auth/'))return reply({access_token:'synthetic-access',refresh_token:'synthetic-refresh',user:{id:uid,email:'synthetic@example.invalid'}});
    if(B.fail){const kind=B.fail;B.fail=null;if(kind==='network')throw new TypeError('synthetic offline');return reply({code:'synthetic-failure'},500)}
    if(path.includes('/rpc/')){
      if(!B.delta)return reply({code:'PGRST202'},404);
      if(B.race){B.race=false;B.row.payload.banks.foreign={name:'unmatched synthetic bank',notes:{q:{text:'preserve remote',updatedAt:100}}};B.row.payload.vocabByBank.foreign=[{word:'foreign',meaning:'preserve',addTime:100}];B.row.revision='00000000-0000-4000-8000-000000000099';return reply([])}
      if(!B.row||body.p_revision!==B.row.revision)return reply([]);
      const payload=copy(B.row.payload);
      for(const op of body.p_ops){let parent=payload;for(const key of op.p.slice(0,-1))parent=parent[key];if(op.d)delete parent[op.p.at(-1)];else parent[op.p.at(-1)]=copy(op.v)}
      B.row={revision:body.p_next,payload};
      if(B.dropAck){B.dropAck=false;throw new TypeError('synthetic response lost after commit')}
      return reply([{revision:B.row.revision}]);
    }
    if(options.method==='GET')return reply(!B.row?[]:query.get('select')==='revision'?[{revision:B.row.revision}]:[copy(B.row)]);
    if(options.method==='PATCH'){
      if(!B.row||query.get('revision')!=='eq.'+B.row.revision)return reply([]);
      B.row={revision:body.revision,payload:copy(body.payload)};return reply([{revision:B.row.revision}]);
    }
    if(B.row)return reply({code:'23505'},409);
    B.row={revision:body.revision,payload:copy(body.payload)};return reply([{revision:B.row.revision}],201);
  };
}
function legacySources(){
  const files=fs.readdirSync(path.join(root,'src/app')).filter(f=>f.endsWith('.js')&&!f.includes('50_45_account_sync_delta')).sort();
  const source=files.map(f=>{
    let s=fs.readFileSync(path.join(root,'src/app',f),'utf8');if(f!=='20_20_bind_sync_events.js')return s;
    s=s.replace(/\r\n/g,'\n').replace('    const deltaCapability = {};\n','').replace('      delete deltaCapability.delta;\n','');
    s=s.replace('this.compactAccountPayload(JSON.parse(await this.prepareLanSyncPayloadJson()))','JSON.parse(await this.prepareLanSyncPayloadJson())');
    s=s.replace('...this.compactAccountPayload(payload)','...payload');
    s=s.replace('compactAccountPayload writeAccountSnapshot showConfirm','showConfirm');
    s=s.replaceAll('app.compactAccountPayload(JSON.parse(app.buildLanSyncPayloadJsonSync()))','JSON.parse(app.buildLanSyncPayloadJsonSync())');
    s=s.replace('saved = await app.writeAccountSnapshot({request,table,filter,old,payload,revision,userId:uid,capability:deltaCapability,guard});',"saved = old ? await request(table + filter + '&revision=eq.' + old.revision + '&select=revision','PATCH',{revision,payload}) : await request(table + '?select=revision','POST',{user_id:uid,revision,payload});");
    assert(!s.includes('compactAccountPayload'));assert(!s.includes('deltaCapability'));return s;
  }).join('');
  return new Map([['app.js',source]]);
}
async function stage(name,initial,legacy,fn){
  return withBrowserAudit(path.join(out,name),async({cdp,evaluate,pageErrors,baseUrl})=>{
    const run=fn=>evaluate('('+fn+')()');
    await cdp('Network.enable');await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/dictionary.js','*/api/sync/*','*/__api/*']});
    await cdp('Network.setBypassServiceWorker',{bypass:true});
    await cdp('Page.addScriptToEvaluateOnNewDocument',{source:'('+mock+')('+JSON.stringify(initial)+');'});
    await cdp('Page.navigate',{url:baseUrl+'/index.html'});
    async function wait(check,label){for(let i=0;i<200;i++){if(await evaluate(check))return;await delay(50)}throw Error(label+' '+await evaluate('document.querySelector("#qs-account [role=status]")?.textContent'))}
    await wait('!!(window.app&&window.ShellUserStore?.isPreloaded()&&!window.__SHELL_BOOTSTRAPPING)','boot');
    await run(()=>{window.dismissNoticeScreen?.();window.finishOnboarding?.();});
    const bank=practiceBank('sync-synthetic',20,'plain');
    await evaluate('(async()=>{const bank=await ShellImporter.importAndApply(new TextEncoder().encode('+JSON.stringify(JSON.stringify(bank))+'),"synthetic.json");if(!bank)throw Error(ShellImporter.getLastError());await app.prepareTransfer();return bank.id})()');
    const login=async()=>{
      await run(()=>{const f=document.querySelector('#qs-account [data-account-credentials]');f.elements.email.value='synthetic@example.invalid';f.elements.password.value='synthetic-password';f.requestSubmit(f.querySelector('[value=password]'))});
      await wait('!document.querySelector("#qs-account [data-account-session]").hidden && !document.querySelector("#qs-account button").disabled','login');
      await delay(100);await wait('!document.querySelector("#qs-account [role=status]").textContent.includes("登录，正在")','initial sync');
    };
    const sync=async()=>{
      await run(()=>document.querySelector('#qs-account [data-account-session] button').click());
      await wait('!document.querySelector("#qs-account [data-account-session] button").disabled','manual sync');
      return evaluate('document.querySelector("#qs-account [role=status]").textContent');
    };
    const value=await fn({run,evaluate,login,sync,wait,cdp});assert.deepEqual(pageErrors,[]);return value;
  },legacy?legacySources():new Map());
}
if(require.main===module)(async()=>{
  fs.mkdirSync(out,{recursive:true});const report={};let row;
  row=await stage('new',null,false,async({run,evaluate,login,sync})=>{
    await run(()=>{app.handleOptionClick('A');app.saveNoteFromInline('q1','unchanged synthetic note '.repeat(1000),{silent:true,rerender:false});app.saveNoteFromInline('q0','合成笔记 '.repeat(300),{silent:true,rerender:false});app.userVocabList=[{word:'synthetic',meaning:'合成',addTime:100,contexts:[]}];app.saveUserVocab();});
    await login();await sync();
    assert(await evaluate('__B.row && !Object.hasOwn(__B.row.payload,"vocab")'), JSON.stringify(await evaluate('({status:document.querySelector("#qs-account [role=status]").textContent,log:__B.log,banks:app.banks.map(b=>b.id),current:app.currentBankId})')));
    const before=await evaluate('__B.log.length');await sync();
    const unchanged=await evaluate('__B.log.slice('+before+')');assert(unchanged.every(x=>x.method==='GET'));report.unchanged=unchanged;
    await run(()=>{app.saveNoteFromInline('q0','第二次合成笔记 '.repeat(300),{silent:true,rerender:false});});await sync();
    assert(await evaluate('__B.log.some(x=>x.path.includes("/rpc/"))'));
    await run(()=>{__B.race=true;app.saveNoteFromInline('q0','并发后本地笔记 '.repeat(300),{silent:true,rerender:false});});await sync();
    assert(await evaluate('__B.row.payload.banks.foreign.notes.q.text==="preserve remote"'));report.casAndUnmatched=true;
    await run(()=>{__B.dropAck=true;app.saveNoteFromInline('q0','回包丢失后的笔记 '.repeat(300),{silent:true,rerender:false});});
    const failed=await sync();assert(/网络|失败|同步/.test(failed));const rev=await evaluate('__B.row.revision');await sync();assert.equal(await evaluate('__B.row.revision'),rev);report.lostAckIdempotent=true;
    await run(()=>{app.saveNoteFromInline('q0','离线重试的笔记 '.repeat(300),{silent:true,rerender:false});__B.fail='network';});await sync();await sync();
    assert(await evaluate('Object.values(__B.row.payload.banks).some(b=>b.notes?.q0?.text.startsWith("离线重试"))'));report.offlineRetry=true;
    report.newLog=await evaluate('__B.log');return evaluate('__B.row');
  });
  row=await stage('old-reads-new',row,true,async({run,evaluate,login,sync})=>{
    await login();await sync();
    assert(await evaluate('app.getQuestionNote("q0")?.text.startsWith("离线重试") && app.userVocabList.some(w=>w.word==="synthetic")'));
    await run(()=>app.saveNoteFromInline('q0','旧端新编辑 '.repeat(300),{silent:true,rerender:false}));await sync();
    assert(await evaluate('__B.log.some(x=>x.method==="PATCH")'));report.oldReadsAndWrites=true;return evaluate('__B.row');
  });
  await stage('new-reads-old-no-rpc',row,false,async({run,evaluate,login,sync})=>{
    await run(()=>{__B.delta=false});await login();await sync();
    assert(await evaluate('app.getQuestionNote("q0")?.text.startsWith("旧端新编辑") && app.userVocabList.some(w=>w.word==="synthetic")'));report.coldRecovery=true;
    for(let i=0;i<2;i++){await evaluate('app.saveNoteFromInline("q0",'+JSON.stringify('旧服务回退 '+i+' '.repeat(2)+'synthetic '.repeat(300))+',{silent:true,rerender:false})');await sync()}
    const calls=await evaluate('__B.log');assert.equal(calls.filter(x=>x.path.includes('/rpc/')).length,1);assert.equal(calls.filter(x=>x.method==='PATCH').length,2);report.legacyServerFallback=true;
    const local=await evaluate('app.buildBackupPayload()');assert(local.banks[await evaluate('app.currentBankId')].answers.q0.answered);report.restoredAnswerAndVocab=true;
  });
  // A stale old client comes online after a bank reset on another device.
  const cleared=await stage('reset-bank',row,false,async({run,evaluate,login,sync})=>{
    await login();await sync();
    await run(async()=>{
      const show=app.showConfirm;let confirm;
      try {app.showConfirm=opts=>{confirm=opts.onConfirm};app.resetCurrentBank()} finally {app.showConfirm=show}
      await confirm();await app.prepareTransfer();
    });
    await sync();
    assert(await evaluate('__B.row.payload.banks[app.currentBankId].learning.clearedAt>0 && !__B.row.payload.banks[app.currentBankId].answers.q0'));
    return evaluate('__B.row');
  });
  await stage('stale-then-redo',row,true,async({run,evaluate,login,sync})=>{
    await login();await sync();
    assert(await evaluate('app.getCurrentBankAnswers().q0.answered'));
    await evaluate('__B.row='+JSON.stringify(cleared));
    await run(()=>app.saveNoteFromInline('q1','offline legacy edit',{silent:true,rerender:false}));
    await sync();
    assert(await evaluate('!app.getCurrentBankAnswers().q0 && !__B.row.payload.banks[app.currentBankId].answers.q0'));
    await run(async()=>{await app.visitBankQuestion(app.currentBankId,'q0');app.handleOptionClick('A');await app.prepareTransfer()});
    await sync();
    assert(await evaluate('__B.row.payload.banks[app.currentBankId].learning.history.q0.length===1 && __B.row.payload.banks[app.currentBankId].answers.q0.answered'));
    report.staleResetAndRedo=true;
  });
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({...report,newLog:report.newLog.length}));
})().catch(e=>{console.error(e);process.exitCode=1});

module.exports={mock,legacySources};
