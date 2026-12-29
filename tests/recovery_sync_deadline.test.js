'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {setup,examFixture,plain,noop}=require('./audit_memory_fixture');

const oldConfig={scope:'chapter',count:'all',durationMin:'90',autoNextCorrect:true,instantFeedback:true};
const backup={version:1,banks:{b:{}},settings:{hideRecords:true},examConfig:oldConfig,
  dailyStats:{'2026-01-01':{a:3,c:1}},lessonArchive:[],examPlanConfig:{examDate:'2027-01-01'}};
function recovery() {
  const {a}=setup();
  a.buildBackupPayload=()=>({banks:{b:{name:'test',learning:{}}}});
  a.examConfig=a.loadExamConfig();
  a.hideRecordsMode=false;
  a.dailyStatsMap={};
  return a;
}
test('09 覆盖与合并各四种选择独立生效，旧单章配置及开关读回一致',()=>{
  for(const mode of ['merge','overwrite']) for(const global of [false,true]) for(const settings of [false,true]){
    const a=recovery();
    const {out}=a.planTransfer(backup,{mode,global,settings});
    const restore=settings&&mode==='overwrite';
    for(const k of ['settings','examConfig']) assert.equal(k in out,restore,k);
    for(const k of ['dailyStats','lessonArchive','examPlanConfig']) assert.equal(k in out,global,k);
    a.applyBackupPayload(out,{mode,silent:true});
    assert.equal(a.hideRecordsMode,restore);
    assert.deepEqual(plain(a.examConfig),restore?{...oldConfig,scope:'custom',durationMin:90}:plain(recovery().examConfig));
    assert.deepEqual(plain(a.loadExamConfig()),plain(a.examConfig));
  }
});
test('09 旧备份未提供的开关保留本机值，显式关闭有效，非法值按加载规则处理',()=>{
  const a=recovery();
  a.examConfig.autoNextCorrect=a.examConfig.instantFeedback=true;
  a.applyBackupPayload({banks:{},examConfig:{scope:'chapter',count:40,durationMin:70,instantFeedback:false}},
    {mode:'overwrite',silent:true});
  assert.deepEqual(plain(a.loadExamConfig()),{scope:'custom',count:50,durationMin:60,instantFeedback:false,autoNextCorrect:true});
});
test('09 预览按实际计划区分旧版缺失字段和待匹配题库',async()=>{
  for(const pending of [false,true]){
    const a=recovery(), buttons={},lines=[];
    a.prepareTransfer=async()=>{};
    a.stageTransfer=()=>({summary:{}});
    a.transferSummary=()=>'-';
    a.recoveryPanel=()=>({add:(tag,text)=>{if(tag==='p')lines.push(text);return {append(t){
      if(t.startsWith('同时恢复'))this.box.checked=true;
    }}},button:(label,fn)=>buttons[label]=fn});
    a.studyElement=label=>label.box={};
    a.openRestoreSelection({banks:pending?{other:{name:'other'}}:{b:{}},settings:backup.settings},'overwrite');
    await buttons['预览变化']();
    assert.equal(lines.some(l=>l.includes('个人设置')), !pending);
    assert.equal(lines.some(l=>/包含.*(组卷配置|全局统计)/.test(l)),false);
  }
});

// 两段闩锁控制请求发出和响应到达，不依赖计时器或外部服务。
function gate(){
  let release,enter;
  const reached=new Promise(resolve=>enter=resolve);
  const wait=new Promise(resolve=>release=resolve);
  return {reached,release,hold:()=>{enter();return wait}};
}
function dav(){
  const {a,ctx}=setup();
  delete a.markSyncDirty;
  const timers=new Map();
  ctx.setTimeout=fn=>{timers.set(fn,fn);return fn};
  ctx.clearTimeout=fn=>timers.delete(fn);
  const cfg={enabled:true,serverUrl:'https://dav.invalid',username:'test',passwordEnc:'test'};
  Object.assign(a,{loadWebdavConfig:()=>cfg,saveWebdavConfig:p=>Object.assign(cfg,p),
    getWebdavPlainPassword:()=> 'test',prepareTransfer:async()=>{},_ensureWebdavRemoteDir:async()=>cfg.serverUrl,
    getLanDeviceName:async()=>'test',isIosWebEnvironment:()=>false});
  let version=0;
  a.buildWebdavShards=()=>({metaHash:'meta',metaJson:'{}',bankShards:{b:{key:'b',hash:'v'+version,
    file:'b'+version+'.json',json:JSON.stringify({version})}}});
  const answer=()=>{version++;a.noteAnswerForBackupGuard();a.markSyncDirty('b','answers')};
  const fire=()=>{for(const fn of [...timers.keys()]){timers.delete(fn);fn()}};
  return {a,cfg,timers,answer,fire};
}
const ok={ok:true,status:200,headers:{etag:'"tag"'}};
test('11 清单提交中新增作答，防抖已触发仍补传，成功只核销快照内的作答',async()=>{
  const {a,cfg,timers,answer,fire}=dav(),put=gate(),hashes=[];
  a._webdavRequest=async(method,url,args)=>{
    if(method==='GET')return {status:404};
    if(url.endsWith('/manifest.json')){
      hashes.push(JSON.parse(args.body).banks.b.hash);
      if(hashes.length===1)await put.hold();
    }
    return ok;
  };
  answer();const first=a.webdavSyncIncremental();
  await put.reached;answer();answer();fire();put.release();await first;
  assert.equal(cfg.lastPushedHashes.b,'v1');
  assert.equal(a.loadBackupGuardState().answersSinceBackup,2);
  assert.ok(a._webdavHasAnyDirty&&a._webdavDirtyBanks.has('b'));
  assert.equal(timers.size,1);
  fire();await a._webdavSyncInFlight.promise;
  assert.deepEqual(hashes,['v1','v3']);
  assert.equal(a.loadBackupGuardState().answersSinceBackup,0);
  assert.equal(a._webdavHasAnyDirty,false);
});
test('11 304 等待期间的新作答和重叠备份检查点均不丢失',async()=>{
  const {a,cfg,answer}=dav(),get=gate();
  cfg.lastPushedHashes={__meta:'meta',b:'v0'};cfg.lastManifestEtag='"tag"';
  a._webdavRequest=async(m,url,opt)=>{
    assert.equal(opt.headers['If-None-Match'],'"tag"');
    await get.hold();return {status:304};
  };
  a.saveBackupGuardState({answersSinceBackup:5});
  const sync=a.webdavSyncIncremental();
  await get.reached;answer();a.recordBackupCheckpoint();answer();get.release();await sync;
  assert.equal(a.loadBackupGuardState().answersSinceBackup,1);
  assert.ok(a._webdavHasAnyDirty);
});
test('11 412 重新取快照，第二次提交中的作答留待下轮，失败不核销',async()=>{
  const {a,cfg,answer}=dav();let puts=0;
  a._webdavRequest=async(method,url)=>{
    if(method==='GET')return {status:404};
    if(!url.endsWith('/manifest.json'))return ok;
    puts++;answer();return puts===1?{status:412}:puts===2?ok:{status:503};
  };
  answer();await a.webdavSyncIncremental();
  assert.equal(cfg.lastPushedHashes.b,'v2');
  assert.equal(a.loadBackupGuardState().answersSinceBackup,1);
  await assert.rejects(a.webdavSyncIncremental(),/503/);
  assert.equal(a.loadBackupGuardState().answersSinceBackup,2);
  assert.ok(a._webdavHasAnyDirty);
});

function cloud(){
  const {a,ctx,ls}=setup();
  const url={value:'https://a.invalid'},key={value:'test-A'};
  ctx.document.getElementById=id=>({'cloud-sync-server-url':url,'cloud-sync-key-input':key})[id];
  const calls=[];
  Object.assign(a,{prepareTransfer:async()=>{},prepareCloudSyncPayload:()=>({payload:{banks:{}},bytes:12}),
    flushLanSyncUserStore:async()=>{},receiveTransfer:async()=>({appliedBanks:['b']}),
    validateBackupPayload:()=>null,setLanSyncStatus:noop});
  a.getCloudSyncRequestContext();
  a.saveCloudSyncConfig({lastRev:3,lastSyncAt:10});
  const change=()=>{url.value='https://b.invalid';a.getCloudSyncRequestContext()};
  const reply=gate();
  a.cloudSyncFetch=async(target,headers,body)=>{
    calls.push([target,headers['X-Sync-Key'],body.baseRev]);
    return calls.length===1?reply.hold():{status:200,data:{rev:7}};
  };
  return {a,ctx,ls,url,key,calls,change,reply};
}
for(const [branch,method,response] of [
  ['成功推送','cloudSyncPush',{status:200,data:{rev:4}}],
  ['409 冲突','cloudSyncPush',{status:409,data:{serverRev:5}}],
  ['空快照','cloudSyncPullAndMerge',{status:200,data:{exists:false}}],
  ['双向状态','cloudSyncTwoWay',{status:200,data:{exists:true,rev:4}}]
])test('12 '+branch+'晚到不能写入新目标或发起后续请求',async()=>{
  const {a,calls,change,reply}=cloud();
  const pending=a[method]();
  await reply.reached;change();
  a.saveCloudSyncConfig({lastRev:8,lastSyncAt:20});
  reply.release(response);
  await assert.rejects(pending,/配置已/);
  assert.equal(calls.length,1);
  const current=a.loadCloudSyncConfig();
  assert.equal(current.lastRev,8);assert.equal(current.lastSyncAt,20);
});
test('12 更换口令、地址同步清空版本和时间，来回切换也作废原请求',async()=>{
  const {a,key,reply,change}=cloud();
  const pending=a.cloudSyncPush();
  await reply.reached;key.value='test-B';a.getCloudSyncRequestContext();
  const reset=a.loadCloudSyncConfig();
  key.value='test-A';a.getCloudSyncRequestContext();reply.release({status:200,data:{rev:4}});
  const rejected=await pending.then(()=>false,()=>true);
  assert.equal(reset.lastRev,0);assert.equal(reset.lastSyncAt,0);assert.ok(rejected);
  a.saveCloudSyncConfig({lastRev:1,lastSyncAt:99});change();
  assert.equal(a.loadCloudSyncConfig().lastSyncAt,0);
});
test('12 用户编辑表单期间的旧请求不能保存配置或触发检查点',async()=>{
  const {a,reply,key}=cloud();
  let checkpoint=0;a.recordBackupCheckpoint=()=>checkpoint++;
  const run=a.handleCloudSyncAction('push');
  await reply.reached;key.value='edited';reply.release({status:200,data:{rev:7}});await run;
  assert.equal(checkpoint,0);
  assert.equal(a.loadCloudSyncConfig().syncKey,'test-A');
  assert.equal(a.loadCloudSyncConfig().lastRev,3);
});
test('12 拉取后的异步存储期间切换配置，不回写旧版本',async()=>{
  const {a,reply,change}=cloud(),flush=gate();
  a.flushLanSyncUserStore=flush.hold;
  const run=a.cloudSyncPullAndMerge();
  await reply.reached;reply.release({status:200,data:{exists:true,rev:5,payload:{banks:{b:{}}}}});
  await flush.reached;change();flush.release();await assert.rejects(run,/配置已/);
  assert.equal(a.loadCloudSyncConfig().lastRev,0);
});
test('12 原目标 409 只重试一次，按拉取版本推送',async()=>{
  const {a}=cloud(),calls=[];
  a.cloudSyncFetch=async(url,headers,body)=>{
    calls.push([url.split('/').pop(),body.baseRev]);
    return [{status:409,data:{}},{status:200,data:{exists:true,rev:5,payload:{banks:{b:{}}}}},
      {status:200,data:{rev:6}}][calls.length-1];
  };
  await a.cloudSyncPush();
  assert.deepEqual(calls,[['push',3],['pull',undefined],['push',5]]);
  assert.equal(a.loadCloudSyncConfig().lastRev,6);
});

async function exam(multi=false){
  const fixture=await examFixture(),{a,ctx}=fixture;
  const s=a.examSession;let time=59999,writes=0;
  ctx.Date=class extends Date { static now(){return 1000000+time} };
  Object.assign(s,{startStamp:1000000,answers:{},instantFeedback:true,currentIndex:0,pendingMultipleAnswers:new Map()});
  if(multi) {s.questions[0].answer='AB';s.pendingMultipleAnswers.set('q','AB')}
  const save=a.saveExamHistory.bind(a);
  Object.assign(a,{clearTextSelection:noop,hideTextTransCard:noop,renderExamQuestion:noop,
    isMultipleQuestion:()=>multi,scheduleSaveExamDraft:noop,saveExamHistory(...args){writes++;return save(...args)}});
  return {...fixture,s,at:n=>time=n,writes:()=>writes};
}
for(const multi of [false,true])test('13 '+(multi?'多选确认':'单选')+'截止前 1ms 有效，恰好到时与迟到均拒绝，同帧只交卷一次',async()=>{
  for(const t of [59999,60000,60500]){
    const {a,s,at,writes,store}=await exam(multi);
    const click=()=>multi?a.submitExamMultipleChoice():a.handleExamOptionClick('A');
    at(t);click();
    assert.equal(s.status,t<60000?'running':'submitted');
    at(61000);click();a.syncExamTimerNow();a.submitExam(true);
    await store.flush();
    assert.equal(s.result.score,t<60000?100:0);
    assert.equal(s.result.usedSec,60);
    assert.equal(writes(),1);
  }
});
test('13 回到前台先到时，交卷失败可重试，迟到点击不改分',async()=>{
  const {a,s,at,writes,store,storeCtx,messages}=await exam();
  a.saveExamDraft(true);await store.flush();
  const put=storeCtx.dbPutTo;
  storeCtx.dbPutTo=async()=>{throw Error('quota')};
  storeCtx.localStorage.setItem=()=>{throw Error('quota')};
  at(61000);a.syncExamTimerNow();a.handleExamOptionClick('A');
  await store.flush();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(s.result.score,0);assert.equal(writes(),1);assert.ok(a.getExamDraft());
  storeCtx.dbPutTo=put;
  assert.equal(await messages.find(m=>m.action?.label==='重试').action.handler(),true);
  await store.flush();assert.equal(writes(),2);assert.equal(a.getExamHistory().length,2);
});

test('09 只需恢复设置时可以不勾选题库和记录',async()=>{
  const a=recovery(),buttons={};
  let plan;
  a.prepareTransfer=async()=>{};
  a.stageTransfer=p=>{plan=p;return {summary:{}}};
  a.transferSummary=()=>'-';
  a.recoveryPanel=()=>({add:()=>({append(t){
    this.box.checked=t.startsWith('同时恢复外观')||t.startsWith('仅覆盖');
  }}),button:(label,fn)=>buttons[label]=fn});
  a.studyElement=label=>label.box={};
  a.openRestoreSelection(backup,'overwrite');
  await buttons['预览变化']();
  assert.deepEqual(plain(plan.out),{banks:{},vocabByBank:{},settings:backup.settings,examConfig:oldConfig});
});

test('11 修改笔记或设置也会补传，不依赖作答计数',async()=>{
  const {a,timers}=dav();
  a._webdavRequest=async(method,url)=>{
    if(method==='GET')return {status:404};
    if(url.endsWith('/manifest.json'))a.markSyncDirty(null,'settings');
    return ok;
  };
  await a.webdavSyncIncremental();
  assert.ok(a._webdavHasAnyDirty);
  assert.equal(timers.size,1);
  assert.equal(a.loadBackupGuardState().answersSinceBackup,0);
});

test('12 生成新口令后旧请求失败不会盖掉口令提示',async()=>{
  const {a,reply}=cloud();
  const messages=[];a.setLanSyncStatus=(_,message)=>messages.push(message);
  const run=a.handleCloudSyncAction('push');
  await reply.reached;
  const generated=a.generateCloudSyncKey();
  reply.release({status:409,data:{serverRev:3}});
  await run;
  assert.ok(messages.at(-1).includes(generated));
  assert.equal(a.loadCloudSyncConfig().lastRev,0);
  assert.equal(a.loadCloudSyncConfig().lastSyncAt,0);
});
test('12 配置持久化失败不发请求，保存版本失败不记备份',async()=>{
  for(const late of [false,true]){
    const {a,ctx,reply,calls}=cloud();
    let recorded=false;
    a.recordBackupCheckpoint=()=>recorded=true;
    const fail=()=>{ctx.localStorage.setItem=()=>{throw Error('quota')}};
    if(!late)fail();
    const attempt=a.handleCloudSyncAction('push');
    if(late){await reply.reached;fail();reply.release({status:200,data:{rev:4}})}
    await attempt;
    assert.equal(calls.length,Number(late));
    assert.equal(a.loadCloudSyncConfig().lastRev,3);
    assert.equal(recorded,false);
  }
});
test('13 多选草稿与全真多选到时均不能继续勾选',async()=>{
  for(const instant of [true,false]){
    const {a,s,at,store}=await exam(true);
    s.instantFeedback=instant;
    if(!instant)s.answers.q='A';
    at(60000);a.handleExamOptionClick('B');await store.flush();
    assert.equal(s.status,'submitted');
    assert.equal(s.answers.q,instant?undefined:'A');
    assert.equal(s.pendingMultipleAnswers.get('q'),'AB');
  }
});
