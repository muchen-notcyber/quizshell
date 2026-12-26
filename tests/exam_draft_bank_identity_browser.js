'use strict';
// Temporary browser profile, synthetic banks and real IndexedDB; no external services.
const assert=require('node:assert/strict');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');

withBrowserAudit(path.resolve(__dirname,'../build_temp/exam-draft-identity'),async({cdp,evaluate,pageErrors,baseUrl})=>{
  const run=fn=>evaluate('('+fn+')()');
  await cdp('Network.enable');
  await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/api/sync/*','*/__api/*','*/dictionary.js']});
  await cdp('Network.setBypassServiceWorker',{bypass:true});
  async function open(){
    await cdp('Page.navigate',{url:baseUrl+'/index.html?t='+Date.now()});
    for(let i=0;i<100;i++){
      if(await evaluate('!!(window.app && window.ShellUserStore?.isPreloaded() && !window.__SHELL_BOOTSTRAPPING)'))return;
      await delay(100);
    }
    throw Error('App startup failed '+pageErrors.join('\n'));
  }
  await open();
  assert.deepEqual(await run(async()=>{
    const raw={name:'Synthetic recovery bank',questions:['q','r'].map(id=>({id,question:id+'?',
      type:'single',options:['one','two'],answer:'A'}))};
    const bank=await ShellImporter.importAndApply(new TextEncoder().encode(JSON.stringify(raw)),'recovery.json');
    if(!bank)throw Error(ShellImporter.getLastError());
    localStorage.setItem('test_draft_owner',bank.id);
    const draft={v:1,bankId:bank.id,questionIds:['q','r'],answers:{q:'B',r:'A'},currentIndex:1,
      durationSec:600,remainingSec:500,savedAt:Date.now()};
    await ShellUserStore.set('exam_draft:'+bank.id,draft,'quiz_exam_draft_v1_'+bank.id);
    const before=JSON.stringify(ShellUserStore.getSync('exam_draft:'+bank.id));
    app.banks=[{...bank,id:'other-bank'}];app.currentBankId='other-bank';app.examSession=null;
    const restored=app.resumeExamFromDraft(bank.id);
    await ShellUserStore.flush();
    return [restored,app.examSession,JSON.stringify(ShellUserStore.getSync('exam_draft:'+bank.id))===before];
  }),[false,null,true]);
  await open();
  assert.deepEqual(await run(async()=>{
    const id=localStorage.getItem('test_draft_owner');
    const bank=app.banks.find(b=>b.id===id);
    const loaded=await ShellImporter.loadBankById(id);
    bank.questions=loaded.questions;
    const original=bank.questions;
    bank.questions=original.filter(q=>q.id==='q');
    const before=JSON.stringify(ShellUserStore.getSync('exam_draft:'+id));
    const refused=app.resumeExamFromDraft(id);
    await ShellUserStore.flush();
    const retained=JSON.stringify(ShellUserStore.getSync('exam_draft:'+id))===before;
    bank.questions=original;
    const restored=app.resumeExamFromDraft(id);app.stopExamTimer();
    await ShellUserStore.flush();
    return [refused,retained,restored,app.examSession.bankId===id,
      app.examSession.questions.map(q=>q.id),app.examSession.answers];
  }),[false,true,true,true,['q','r'],{q:'B',r:'A'}]);
  await open();
  assert.deepEqual(await run(async()=>{
    const id=localStorage.getItem('test_draft_owner');
    const restored=app.resumeExamFromDraft(id);app.stopExamTimer();
    const answers=structuredClone(app.examSession.answers);
    const saved=await app.submitExam(false);
    await ShellUserStore.flush();
    return [restored,answers,saved,app.getExamHistory(id).at(-1).answers,!!app.getExamDraft(id)];
  }),[true,{q:'B',r:'A'},true,{q:'B',r:'A'},false]);
  assert.deepEqual(pageErrors,[]);
  console.log('PASS: bank identity, retained full draft, two reloads, repaired bank recovery and durable submission');
}).catch(e=>{console.error(e);process.exitCode=1});