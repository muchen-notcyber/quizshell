'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {setup,examFixture,plain,noop}=require('./audit_memory_fixture');

function recovery(){
  const {a,ctx,ls}=setup();
  a.optionShuffle=true;
  a.examConfig={count:10};
  const local={banks:{b:{name:'test',favorites:{q:true},learning:{history:{}}}},
    settings:{optionShuffle:true}};
  a.buildBackupPayload=()=>({...local,settings:{optionShuffle:a.optionShuffle},examConfig:a.examConfig});
  a.prepareTransfer=async()=>{};
  a.saveBackupGuardState=noop;
  a.keepRecovery=async()=>{};
  let published=false;
  const store=ctx.ShellUserStore={stageChanges:noop,flush:async()=>{},commitChanges:async(rows,guard)=>guard()};
  a.stageTransfer=()=>({rows:[],settings:new Map([['quiz_option_shuffle','false']]),
    result:{appliedBanks:['b']},summary:{review:[]},publish:()=>{published=true;a.optionShuffle=false}});
  const payload={banks:{b:{favorites:{}}},settings:{optionShuffle:false}};
  return {a,ls,store,local,payload,published:()=>published};
}

test('restore plans hold an immutable copy of nested local records and preferences',()=>{
  const {a,local,payload}=recovery();
  const plan=a.planTransfer(payload,{mode:'overwrite',settings:true});
  local.banks.b.favorites.new=true;
  a.examConfig.count=50;
  assert.deepEqual(plain(plan.local.banks.b.favorites),{q:true});
  assert.equal(plan.local.examConfig.count,10);
});

test('local edits while awaiting the pre-stage flush invalidate an old restore plan',async()=>{
  const {a,store,payload,published}=recovery();
  store.flush=async()=>{a.optionShuffle=false};
  await assert.rejects(a.receiveTransfer(payload,{mode:'overwrite',settings:true,manual:true,silent:true}));
  assert.equal(published(),false);
});

test('preference edits while saving the recovery point abort the old restore',async()=>{
  const {a,ls,payload,published}=recovery();
  a.keepRecovery=async()=>{a.examConfig.count=50;ls.set('quiz_exam_config_v1','new preference')};
  await assert.rejects(a.receiveTransfer(payload,{mode:'overwrite',settings:true,manual:true,silent:true}));
  assert.equal(a.examConfig.count,50);
  assert.equal(published(),false);
});

test('failed restore rollback leaves a newer persisted preference untouched',async()=>{
  const {a,ls,store,payload}=recovery();
  ls.set('quiz_option_shuffle','initial');
  store.commitChanges=async()=>{ls.set('quiz_option_shuffle','newer edit');throw Error('test abort')};
  await assert.rejects(a.receiveTransfer(payload,{mode:'overwrite',settings:true,manual:true,silent:true}),/test abort/);
  assert.equal(ls.get('quiz_option_shuffle'),'newer edit');
});

for(const method of ['confirmSubmitExam','confirmQuitExam']){
  test(method+' ignores a confirmation from an older exam session',()=>{
    const {a}=setup();
    const session=()=>({status:'running',view:'running',questions:[{id:'q'}],answers:{}});
    a.examSession=session();a.stopSpeaking=noop;
    let confirm,actions=0;
    a.showConfirm=options=>{confirm=options.onConfirm};
    a.submitExam=a.exitExam=()=>actions++;
    a[method]();
    a.examSession=session();
    confirm();
    assert.equal(actions,0);
  });
  test(method+' still applies to its original running exam',()=>{
    const {a}=setup();
    a.examSession={status:'running',view:'running',questions:[{id:'q'}],answers:{}};a.stopSpeaking=noop;
    let confirm,actions=0;
    a.showConfirm=options=>{confirm=options.onConfirm};
    a.submitExam=a.exitExam=()=>actions++;
    a[method]();confirm();
    assert.equal(actions,1);
  });
}
test('a settings-only transaction still executes its local-state guard',async()=>{
  const {store,storeCtx}=await examFixture();
  storeCtx.idbTxStore=async(table,mode,callback)=>{
    let aborted=false;
    callback({}, {abort(){aborted=true}});
    if(aborted)throw Error('transaction aborted');
  };
  await assert.rejects(store.commitChanges([],()=>{throw Error('expired local snapshot')}),/expired local snapshot/);
});