'use strict';
// 临时浏览器配置，全部同步请求在页内截获，仅导入合成题。
const assert=require('node:assert/strict');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');

withBrowserAudit(path.resolve(__dirname,'../build_temp/audit-abc'),async({cdp,evaluate,pageErrors,baseUrl})=>{
  const run=fn=>evaluate('('+fn+')()');
  await cdp('Network.enable');
  await cdp('Network.setBlockedURLs',{urls:['https://*','*://*.invalid/*','*.bank','*/api/sync/*']});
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
  const restored=await run(async()=>{
    const sample={name:'审查用合成题库',questions:[
      {id:'q',question:'1 + 1 = ?',type:'single',options:['2','3','4'],answer:'A'}
    ]};
    const bank=await ShellImporter.importAndApply(new TextEncoder().encode(JSON.stringify(sample)),'sample.json');
    if(!bank)throw ShellImporter.getLastError();
    await app.prepareTransfer();
    const payload={version:1,banks:{[bank.id]:{name:bank.name,favorites:{q:true}}},
      examConfig:{scope:'chapter',count:'all',durationMin:'90',instantFeedback:true,autoNextCorrect:true},
      settings:{optionShuffle:true},dailyStats:{'2026-01-01':{a:8,c:6}}};
    const opts={manual:true,silent:true,mode:'overwrite',fields:['favorites'],global:false,settings:true};
    const plan=app.planTransfer(payload,opts);
    opts.preview=app.transferFingerprint(plan.local);
    const preview=app.stageTransfer(plan);
    const before=()=>JSON.stringify([app.optionShuffle,app.examConfig,app.loadExamConfig(),app.userFavoritesMap[bank.id]]);
    const original=before();
    const put=IDBObjectStore.prototype.put;
    let failed=false;
    try{
      IDBObjectStore.prototype.put=function(row,...args){
        if(row?.key==='favorites:'+bank.id)throw Error('test: abort favorites');
        return put.call(this,row,...args);
      };
      await app.receiveTransfer(payload,opts);
    }catch(e){
      if(!e.message.includes('abort favorites'))throw e;
      failed=true;
    }finally{IDBObjectStore.prototype.put=put}
    const rollback=failed && before()===original;
    await app.receiveTransfer(payload,opts);
    const setupOnly={...opts,ids:[],fields:[],preview:undefined};
    await app.receiveTransfer({...payload,examConfig:{instantFeedback:false},settings:{},banks:{[bank.id]:{favorites:{}}}},setupOnly);
    const isolated=!app.examConfig.instantFeedback && app.examConfig.autoNextCorrect && app.userFavoritesMap[bank.id].q;
    await app.receiveTransfer(payload,setupOnly);
    return [rollback,isolated,JSON.parse(preview.settings.get('quiz_exam_config_v1')),app.examConfig,
      app.optionShuffle,!!app.userFavoritesMap[bank.id].q,!!app.dailyStatsMap['2026-01-01']];
  });
  const config={scope:'custom',count:'all',durationMin:90,instantFeedback:true,autoNextCorrect:true};
  assert.deepEqual(restored,[true,true,config,config,true,true,false]);
  await open();
  assert.deepEqual(await run(()=>[app.examConfig,app.optionShuffle,!!app.userFavoritesMap[app.currentBankId].q]),[config,true,true]);
  // Unmatched banks must not suppress global counters or the latest goal.
  const daily=await run(async()=>{
    const day=app.getTodayKey();
    app.recordDailyStat(true);
    const remote={version:2,banks:{foreign:{name:'foreign-only'}},
      settings:{dailyGoal:2,dailyGoalUpdatedAt:123,optionShuffle:false},
      dailyStats:{[day]:{sources:{'session-remote':{a:1,c:0}}}}};
    const first=await app.receiveTransfer(remote,{channel:'lan',silent:true});
    const streak=app.calcStreak();
    await app.receiveTransfer({...remote,banks:{}},{channel:'cloud',silent:true});
    const goal=app.dailyGoal;
    app.adjustDailyGoal(-2);
    await app.receiveTransfer({...remote,banks:{}},{channel:'webdav',silent:true});
    const rec=app.dailyStatsMap[day];
    return [first.summary.waiting.length,rec.a,rec.c,goal,streak,app.dailyGoal,app.optionShuffle];
  });
  assert.deepEqual(daily,[1,2,1,2,1,0,true]);
  await open();
  assert.deepEqual(await run(()=>[app.dailyStatsMap[app.getTodayKey()]?.a,app.dailyGoal,
    app.buildBackupPayload().settings.dailyGoalUpdatedAt>123]),[2,0,true]);
  const pending=await run(async()=>{
    app.saveWebdavConfig({enabled:true,autoSync:false,serverUrl:'https://dav.invalid',username:'sample',passwordEnc:'sample'});
    app.getWebdavPlainPassword=()=> 'sample';
    let hash;
    app._webdavRequest=async(method,url,opt)=>{
      if(method==='GET')return {status:404};
      if(url.endsWith('/manifest.json')){
        hash=JSON.parse(opt.body).banks[app.currentBankId].hash;
        app.handleOptionClick('A');
      }
      return {ok:true,status:201,headers:{etag:'"synthetic"'}};
    };
    await app.webdavSyncIncremental();await app.prepareTransfer();
    const url=document.getElementById('cloud-sync-server-url'),key=document.getElementById('cloud-sync-key-input');
    url.value='https://a.invalid';key.value='test-A';
    app.cloudSyncFetch=async()=>{
      key.value='test-B';app.getCloudSyncRequestContext();
      return {status:200,data:{rev:7}};
    };
    let cancelled=false;
    try{await app.cloudSyncPush()}catch(e){cancelled=e.code==='cloud_config_changed'}
    return [cancelled,app.loadBackupGuardState().answersSinceBackup,app._webdavHasAnyDirty,
      hash===app.loadWebdavConfig().lastPushedHashes[app.currentBankId],hash!==app.buildWebdavShards().bankShards[app.currentBankId].hash];
  });
  assert.deepEqual(pending,[true,1,true,true,true]);
  await open();
  const retry=await run(async()=>{
    const cfg=app.loadCloudSyncConfig();
    const before=[cfg.syncKey,cfg.lastRev,cfg.lastSyncAt,app.loadBackupGuardState().answersSinceBackup,
      app.getCurrentBankAnswers().q?.answered];
    const old=app.loadWebdavConfig().lastPushedHashes[app.currentBankId];
    app.getWebdavPlainPassword=()=> 'sample';
    let hash;
    app._webdavRequest=async(method,url,opt)=>{
      if(method==='GET')return {status:404};
      if(url.endsWith('/manifest.json'))hash=JSON.parse(opt.body).banks[app.currentBankId].hash;
      return {ok:true,status:201,headers:{etag:'"next"'}};
    };
    await app.webdavSyncIncremental();
    app.openExamSetup();app.examConfig.scope='bank';app.startExam();
    app.stopExamTimer();app.saveExamDraft(true);
    await ShellUserStore.flush();
    const id=app.currentBankId;
    const draft=app.getExamDraft(id);
    return [...before,!!hash && hash!==old,app.loadBackupGuardState().answersSinceBackup,!!draft.paper];
  });
  assert.deepEqual(retry,['test-B',0,0,1,true,true,0,true]);
  await open();
  const result=await run(async()=>{
    const draft=app.getExamDraft();
    const now=Date.now;
    Date.now=()=>draft.startedAt+draft.durationSec*1000+1000;
    try{app.resumeExamFromDraft()}finally{Date.now=now}
    app.handleExamOptionClick('A');
    document.dispatchEvent(new Event('visibilitychange'));
    app.syncExamTimerNow();
    await ShellUserStore.flush();
    return [app.examSession?.result?.score,app.getExamHistory().length,!!app.getExamDraft()];
  });
  assert.deepEqual(result,[0,1,false]);
  await open();
  assert.deepEqual(await run(()=>[app.getExamHistory().length,!!app.getExamDraft(),app.loadBackupGuardState().answersSinceBackup]),[1,false,0]);
  // 距离截止只剩 1ms 时仍能答题。模拟历史写入失败且直接刷新，不在当前页面点重试。
  const failed=await run(async()=>{
    app.openExamSetup();app.examConfig.scope='bank';app.startExam();
    app.stopExamTimer();
    const s=app.examSession,id=app.currentBankId;
    await ShellUserStore.flush();
    const put=IDBObjectStore.prototype.put,set=Storage.prototype.setItem,now=Date.now;
    try{
      IDBObjectStore.prototype.put=function(row,...args){
        if(row?.key==='exam_history:'+id)throw new DOMException('test','QuotaExceededError');
        return put.call(this,row,...args);
      };
      Storage.prototype.setItem=function(k,v){
        if(k==='quiz_exam_history_v1_'+id)throw new DOMException('test','QuotaExceededError');
        return set.call(this,k,v);
      };
      const deadline=now()+1;
      s.startStamp=deadline-s.durationSec*1000;
      Date.now=()=>deadline-1;
      app.handleExamOptionClick('A');
      Date.now=()=>deadline;
      app.handleExamOptionClick('B');
      await ShellUserStore.flush();
    }finally{
      IDBObjectStore.prototype.put=put;Storage.prototype.setItem=set;Date.now=now;
    }
    return [s.result?.score,app.getExamHistory().length,app.getExamDraft()?.answers?.q];
  });
  assert.deepEqual(failed,[100,1,'A']);
  await open();
  assert.deepEqual(await run(async()=>{
    app.resumeExamFromDraft();
    await ShellUserStore.flush();
    return [app.examSession?.result?.score,app.getExamHistory().length,!!app.getExamDraft()];
  }),[100,2,false]);
  assert.deepEqual(pageErrors,[]);
  console.log('PASS: legacy settings, rollback, delayed uploads, cloud target switch, expired exam, failed submission recovery, five reloads');
}).catch(e=>{console.error(e);process.exitCode=1});
