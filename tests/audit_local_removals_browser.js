'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {withBrowserAudit} = require('./browser_audit_session');

withBrowserAudit(path.resolve(__dirname,'../build_temp/local-removals'),async({cdp,evaluate,pageErrors,baseUrl})=>{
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
  const first=await run(async()=>{
    const raw={name:'移除测试',questions:[
      {id:'q1',chapterId:'one',sectionId:1,question:'ship',type:'single',options:['boat','ship'],answer:'B'},
      {id:'q2',chapterId:'two',sectionId:1,question:'dock',type:'single',options:['boat','ship'],answer:'A'}
    ]};
    const bank=await ShellImporter.importAndApply(new TextEncoder().encode(JSON.stringify(raw)),'sample.json');
    if(!bank) throw ShellImporter.getLastError();
    app.addWordToVocab('port','港口');
    app.addWordToVocab('dock','船坞');
    await app.saveExamHistory([{id:'old',score:100,total:1,t:1},{id:'keep',score:0,total:1,t:2}]);
    await app.prepareTransfer();
    sessionStorage.setItem('fixture',JSON.stringify(app.buildBackupPayload()));
    app.removeWordsWithUndo(['port']);
    app.undoVocabRemove();
    if(!app.isWordInVocab('port'))throw Error('撤销失败');
    await ShellUserStore.flush();
    const put=IDBObjectStore.prototype.put;
    const id=app.currentBankId;
    try{
      IDBObjectStore.prototype.put=function(row,...args){
        if(row?.key==='exam_history:'+id || row?.key==='vocab:'+id)throw new DOMException('test','QuotaExceededError');
        return put.call(this,row,...args);
      };
      app.removeWordsWithUndo(['PORT']);
      await app.deleteExamHistoryRecord('old');
      await ShellUserStore.flush();
      return [bank.chapters.map(c=>c.sections[0].questionCount),
        JSON.parse(localStorage.getItem('quiz_user_vocab_'+id)).map(v=>v.word),
        JSON.parse(localStorage.getItem('quiz_exam_history_v1_'+id)).map(h=>h.id)];
    }finally{IDBObjectStore.prototype.put=put}
  });
  assert.deepEqual(first,[[1,1],['dock'],['keep']]);
  const read=()=>run(()=>[app.userVocabList.map(v=>v.word),app.getExamHistory().map(h=>h.id)]);
  await open();
  assert.deepEqual(await read(),[['dock'],['keep']]);
  await run(async()=>{
    const backup=JSON.parse(sessionStorage.getItem('fixture'));
    for(let i=0;i<2;i++)await app.receiveTransfer(backup,{mode:'merge',silent:true});
    await app.prepareTransfer();
  });
  assert.deepEqual(await read(),[['dock'],['keep']]);
  await open();
  assert.deepEqual(await read(),[['dock'],['keep']]);
  await run(async()=>{
    const backup=JSON.parse(sessionStorage.getItem('fixture'));
    await app.receiveTransfer(backup,{mode:'overwrite',fields:['exam'],silent:true});
  });
  assert.deepEqual(await read(),[['dock'],['old','keep']]);
  await run(async()=>{
    const backup=JSON.parse(sessionStorage.getItem('fixture'));
    await app.receiveTransfer(backup,{mode:'overwrite',fields:['vocab'],silent:true});
    await app.prepareTransfer();
  });
  await open();
  assert.deepEqual(await read(),[['dock','port'],['old','keep']]);
  assert.deepEqual(pageErrors,[]);
  console.log('PASS: scoped counts, undo, fallback migration, two merges, selective restore and three reloads');
}).catch(e=>{console.error(e);process.exitCode=1});
