'use strict';
// 使用独立浏览器配置和合成题库，验证跨刷新持久化及实际的备份事务。
const assert = require('node:assert/strict');
const path = require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');

withBrowserAudit(path.resolve(__dirname,'../build_temp/p0-p1-data'),async({cdp,evaluate,pageErrors,baseUrl})=>{
  const run=fn=>evaluate('('+fn+')()');
  async function open() {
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
    const raw={name:'鱼类与水生动物（合成样例）',questions:[
      {id:'q',question:'Which?',type:'single',options:['A ship','A boat','A train'],answer:'B'},
      {id:'m',question:'Multiple',type:'multiple',options:['one','two','three'],answer:'A;C'}
    ]};
    const bank=await ShellImporter.importAndApply(new TextEncoder().encode(JSON.stringify(raw)),'sample.json');
    if(!bank)throw ShellImporter.getLastError();
    app.autoNextCorrect=false;
    app.handleOptionClick('A');
    app.redoCurrentQuestion();
    app.handleOptionClick('B');
    const host=document.createElement('div');
    document.body.append(host);
    app.startInlineNoteEdit(host,'q');
    const input=host.querySelector('textarea');
    input.value='first';input.dispatchEvent(new Event('input'));
    app.flushAllPendingSaves();
    input.value='last';input.dispatchEvent(new Event('input'));
    app.navigate(1);host.remove();
    app.handleOptionClick('C');app.handleOptionClick('A');app.submitMultipleChoice();
    await app.prepareTransfer();
    const old=structuredClone(app.buildBackupPayload());
    app.clearQuestionWrongRecord('q');
    await app.prepareTransfer();
    for(let i=0;i<2;i++)await app.receiveTransfer(old,{mode:'merge',silent:true});
    await app.prepareTransfer();
    return [bank.id,app.getCurrentBankAnswers().q?.isCorrect,app.getQuestionWrongCount('q'),
      app.getQuestionNote('q')?.text,app.learningBook().history.q.length,app.getCurrentBankAnswers().m?.isCorrect];
  });
  assert.deepEqual(first.slice(1),[true,0,'last',2,true]);
  await open();
  assert.deepEqual(await run(()=>[app.currentBankId,app.getQuestionNote('q')?.text,app.getQuestionWrongCount('q'),
    app.getCurrentBankAnswers().q?.isCorrect,app.learningBook().history.q?.length]),[first[0],'last',0,true,2]);
  const exam=await run(async()=>{
    app.openExamSetup();app.examConfig.count='all';app.startExam();
    const id=app.currentBankId;
    app.handleExamOptionClick('A');
    app.saveExamDraft(true);
    await ShellUserStore.flush();
    const put=IDBObjectStore.prototype.put, set=Storage.prototype.setItem;
    const toast=app.showToast;
    let retry,ok;
    try {
      IDBObjectStore.prototype.put=function(row,...args){
        if(row?.key==='exam_history:'+id)throw new DOMException('test','QuotaExceededError');
        return put.call(this,row,...args);
      };
      Storage.prototype.setItem=function(key,value){
        if(key==='quiz_exam_history_v1_'+id)throw new DOMException('test','QuotaExceededError');
        return set.call(this,key,value);
      };
      app.showToast=(message,ms,action)=>{if(action?.label==='重试')retry=action.handler};
      ok=await app.submitExam(false);
    } finally {
      IDBObjectStore.prototype.put=put;Storage.prototype.setItem=set;app.showToast=toast;
    }
    const result=[ok,app.getExamHistory().length,!!app.getExamDraft()];
    if(!retry)throw Error('未提供交卷重试');
    result.push(await retry());
    await ShellUserStore.flush();
    result.push(app.getExamHistory().length,!!app.getExamDraft());
    return result;
  });
  assert.deepEqual(exam,[false,0,true,true,1,false]);
  await open();
  assert.deepEqual(await run(()=>[app.getExamHistory().length,!!app.getExamDraft()]),[1,false]);
  assert.deepEqual(pageErrors,[]);
  console.log('PASS: import, grading, notes, two merges, exam quota failure, retry, two reloads');
}).catch(e=>{console.error(e);process.exitCode=1});
