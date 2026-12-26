'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {setup,examFixture,plain,noop,read}=require('./audit_memory_fixture');
const word={word:'PORT',meaning:'old',mastered:true,reviewCount:5,addTime:1};
const paper={id:'old',score:92,t:1,total:100};
function merge(a,vocab=[word],examHistory=[paper],mode='merge'){
  a.applyBackupPayload({banks:{b:{examHistory}},vocabByBank:{b:vocab}},{mode,silent:true});
}
function init(a){
  a.userVocabList=[{...word},{word:'deck'}];
  a.renderExamHistoryList=a.updateExamLastResultLine=noop;
  a.suggestVocabMeta=()=>({tags:[],stars:0});
}
test('删除后重复同步、旧备份和无时间的词条不复活，未删除的其他记录照常合并',async()=>{
  const {a,store}=await examFixture();
  init(a);
  a.removeVocabWords([' Port ']);
  assert.equal(await a.deleteExamHistoryRecord('old'),true);
  for(let n=0;n<2;n++){
    merge(a,[{word:' port '},{word:'ship'}],[paper,{id:'new',t:2}]);
    await store.flush();
    assert.deepEqual(plain(a.getExamHistory().map(x=>x.id)),['new']);
    assert.deepEqual(plain(a.userVocabList.map(v=>v.word)),['deck','ship']);
  }
  a.applyBackupPayload({banks:{b:{}},vocab:[word]},{mode:'merge',silent:true});
  assert.equal(a.isWordInVocab('port'),false);
  merge(a,[word],[paper],'overwrite');
  await store.flush();
  assert.deepEqual(plain(a.getExamHistory().map(x=>x.id)),['old']);
  assert.equal(a.isWordInVocab('port'),true);
});
test('单词重新加入保留新释义，撤销不重复，其他库相同词不受影响',()=>{
  const {a}=setup();init(a);
  const snap=a.removeVocabWords('port');
  assert.equal(a.addWordToVocab('port','new'),true);
  a.restoreVocabSnapshot(snap);
  merge(a);
  const words=a.userVocabList.filter(x=>x.word.toLowerCase()==='port');
  assert.equal(words.length,1);
  assert.equal(words[0].meaning,'new');
  assert.equal(words[0].reviewCount,0);
  assert.equal(a.removeWordFromVocab('Port'),true);
  a.applyBackupPayload({banks:{b:{}},vocabByBank:{b:[word],other:[word]}},{mode:'merge',silent:true});
  assert.equal(a.readVocabListForBackup('other').length,1);
  assert.equal(a.isWordInVocab('port'),false);
  merge(a,[{...word,addTime:Date.now()+1000}]);
  assert.equal(a.isWordInVocab('port'),true);
});
test('增强生词本批量移除、撤销、同名属性和跨库隔离',()=>{
  const {a,ctx}=setup();init(a);
  const plugin=read('src/vocab_plus/10_utils_srs_enrich.js');
  new Function('proto',plugin.slice(plugin.indexOf('proto.removeWordsWithUndo ='),plugin.indexOf('proto.showVocabActionToast =')))(ctx.QuizApp.prototype);
  a.showVocabActionToast=a.switchVocabTab=noop;
  a.userVocabList.push({word:'constructor'});
  assert.equal(a.removeWordsWithUndo(['port']),1);
  a.undoVocabRemove();
  assert.equal(a.userVocabList[0].reviewCount,5);
  assert.equal(a.removeWordsWithUndo(['port']),1);
  a.currentBankId='other';a.undoVocabRemove();a.currentBankId='b';
  merge(a);
  assert.equal(a.isWordInVocab('port'),false);
  assert.equal(a.isWordInVocab('constructor'),true);
});
test('模考先过滤主动删除再截取最近 50 条，保留无 ID 旧成绩',async()=>{
  const {a,store}=await examFixture();init(a);
  await a.deleteExamHistoryRecord('old');
  const exams=Array.from({length:51},(_,i)=>({id:'p'+i,t:i+1}));
  merge(a,[],[...exams,{score:70,t:100},{...paper,t:200}]);
  await store.flush();
  const out=a.getExamHistory();
  assert.equal(out.length,50);
  assert.equal(out[0].id,'p2');
  assert.equal(out.at(-1).score,70);
});
test('记录存储失败不留下删除标记，合并仍可接收原记录',async()=>{
  const {a,store,storeCtx,ls}=await examFixture();init(a);
  const put=storeCtx.dbPutTo,set=storeCtx.localStorage.setItem;
  const before=plain([...ls]);
  storeCtx.dbPutTo=async()=>{throw Error('full')};
  storeCtx.localStorage.setItem=(k,v)=>{if(/quiz_(exam_history|user_vocab)/.test(k))throw Error('full');set(k,v)};
  assert.equal(await a.deleteExamHistoryRecord('old'),false);
  a.removeVocabWords(['port']);
  await store.flush();await new Promise(r=>setImmediate(r));
  assert.deepEqual(plain([...ls]),before);
  assert.equal(a.isWordInVocab('port'),true);
  storeCtx.dbPutTo=put;storeCtx.localStorage.setItem=set;
  await store.set('exam_history:b',[]);
  merge(a);
  assert.equal(a.getExamHistory()[0].id,'old');
});

test('10 快时钟设备的原始词条不能在移除后复活，重新添加仍可同步',()=>{
  const {a}=setup();init(a);
  const future={...word,addTime:Date.now()+3600000};
  a.userVocabList=[future];
  a.removeVocabWords('port');
  merge(a,[future]);
  assert.equal(a.isWordInVocab('port'),false);
  assert.ok(a.addWordToVocab('Port','new'));
  assert.ok(a.userVocabList[0].addTime>future.addTime);
  merge(a,[future]);
  assert.equal(a.userVocabList[0].reviewCount,0);
});
test('10 撤销写入失败保留本机移除标记，允许重试恢复',async()=>{
  const {a,store,storeCtx}=await examFixture();init(a);
  const snap=a.removeVocabWords('port');
  await store.flush();
  const put=storeCtx.dbPutTo,set=storeCtx.localStorage.setItem;
  storeCtx.dbPutTo=async()=>{throw Error('full')};
  storeCtx.localStorage.setItem=(k,v)=>{if(k.startsWith('quiz_user_vocab_'))throw Error('full');set(k,v)};
  await a.restoreVocabSnapshot(snap);
  await store.flush();
  assert.equal(a.isWordInVocab('port'),false);
  assert.ok(a.localRemovals('vocab','b').has('port'));
  storeCtx.dbPutTo=put;storeCtx.localStorage.setItem=set;
  assert.equal(await a.restoreVocabSnapshot(snap),true);
  assert.ok(a.isWordInVocab('port'));
  assert.equal(a.localRemovals('vocab','b').has('port'),false);
});
test('10 确认删除前切库不误删另一库的同名试卷，旧版数字 ID 不复活',async()=>{
  const {a,store}=await examFixture();init(a);
  let confirm;a.showConfirm=o=>{confirm=o.onConfirm};
  await store.set('exam_history:other',[paper]);
  a.confirmDeleteExamRecord('old');
  a.currentBankId='other';confirm();await store.flush();
  assert.equal(a.getExamHistory().length,1);
  a.currentBankId='b';
  await store.set('exam_history:b',[{...paper,id:12}]);
  assert.equal(await a.deleteExamHistoryRecord('12'),true);
  merge(a,[],[{...paper,id:12}]);await store.flush();
  assert.equal(a.getExamHistory().length,0);
});
