'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
async function open({cdp,evaluate,baseUrl}){
  await cdp('Network.enable');
  await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/dictionary.js','*/api/sync/*','*/__api/*']});
  await cdp('Network.setBypassServiceWorker',{bypass:true});
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:"localStorage.setItem('quiz_notice_permanent_agreed','true');localStorage.setItem('quiz_onboarding_done','true')"});
  await cdp('Page.navigate',{url:baseUrl+'/index.html'});
  for(let i=0;i<100;i++){
    if(await evaluate('!!(window.app && window.ShellUserStore?.isPreloaded() && !window.__SHELL_BOOTSTRAPPING)'))return fn=>evaluate('('+fn+')()');
    await delay(100);
  }
  throw Error('startup failed');
}
withBrowserAudit(path.resolve(__dirname,'../build_temp/rc-exam-replay'),[
  async context=>{
    const run=await open(context);
    assert.deepEqual(await run(async()=>{
      const raw={name:'Synthetic retained paper',questions:[{id:'q',question:'Which?',type:'single',options:['one','two'],answer:'A'}]};
      const bank=await ShellImporter.importAndApply(new TextEncoder().encode(JSON.stringify(raw)),'retained.json');
      if(!bank)throw Error(ShellImporter.getLastError());
      app.openExamSetup();document.getElementById('exam-setup-start').click();app.stopExamTimer();
      document.querySelector('#exam-options-list [data-key=B]').click();
      app.saveExamDraft(true);await ShellUserStore.flush();
      const put=IDBObjectStore.prototype.put,set=Storage.prototype.setItem;
      let saved;
      try{
        IDBObjectStore.prototype.put=function(row,...args){if(row?.key==='exam_history:'+bank.id)throw Error('synthetic quota');return put.call(this,row,...args)};
        Storage.prototype.setItem=function(key,value){if(key==='quiz_exam_history_v1_'+bank.id)throw Error('synthetic quota');return set.call(this,key,value)};
        saved=await app.submitExam(false);
      }finally{IDBObjectStore.prototype.put=put;Storage.prototype.setItem=set}
      document.getElementById('exam-exit-btn').click();app.autoNextCorrect=false;
      app.redoCurrentQuestion();document.querySelector('#options-list [data-key=A]').click();
      await app.prepareTransfer();
      const expected=structuredClone(app.getCurrentBankAnswers().q);
      localStorage.setItem('test_rc_answer',JSON.stringify(expected));
      localStorage.setItem('test_rc_wrong',String(app.getQuestionWrongCount('q')));
      return [saved,!!app.getExamDraft(bank.id),expected.isCorrect,app.getExamHistory(bank.id).length];
    }),[false,true,true,0]);
    assert.deepEqual(context.pageErrors,[]);
  },
  async context=>{
    const run=await open(context);
    assert.deepEqual(await run(async()=>{
      const id=app.currentBankId,expected=JSON.parse(localStorage.getItem('test_rc_answer'));
      const wrong=Number(localStorage.getItem('test_rc_wrong'));
      app.openExamSetup();document.getElementById('exam-resume-draft-btn').click();app.stopExamTimer();
      document.getElementById('exam-submit-btn').click();document.getElementById('confirm-btn-ok').click();
      await ShellUserStore.flush();await new Promise(resolve=>setTimeout(resolve,100));await ShellUserStore.flush();
      return [app.examSession.result.score,JSON.stringify(app.getCurrentBankAnswers().q)===JSON.stringify(expected),
        app.getQuestionWrongCount('q')===wrong,app.getExamHistory(id).length,!!app.getExamDraft(id)];
    }),[0,true,true,1,false]);
    assert.deepEqual(context.pageErrors,[]);
    console.log('PASS: failed submission, later correct practice, full browser process restart, resume/confirm controls and idempotent final save');
  }
]).catch(e=>{console.error(e);process.exitCode=1});