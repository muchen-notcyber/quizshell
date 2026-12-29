'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
withBrowserAudit(path.resolve(__dirname,'../build_temp/rc-recovery-races'),async({cdp,evaluate,pageErrors,baseUrl})=>{
  const run=fn=>evaluate('('+fn+')()');
  await cdp('Network.enable');
  await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/dictionary.js','*/api/sync/*','*/__api/*']});
  await cdp('Network.setBypassServiceWorker',{bypass:true});
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:"localStorage.setItem('quiz_notice_permanent_agreed','true');localStorage.setItem('quiz_onboarding_done','true')"});
  async function open(){
    await cdp('Page.navigate',{url:baseUrl+'/index.html?t='+Date.now()});
    for(let i=0;i<100;i++){
      if(await evaluate('!!(window.app && window.ShellUserStore?.isPreloaded() && !window.__SHELL_BOOTSTRAPPING)'))return;
      await delay(100);
    }
    throw Error('startup failed '+pageErrors.join('\n'));
  }
  await open();
  const result=await run(async()=>{
    const raw={name:'Synthetic release-candidate recovery',questions:[{id:'q',question:'Which?',
      type:'single',options:['one','two'],answer:'A'}]};
    const bank=await ShellImporter.importAndApply(new TextEncoder().encode(JSON.stringify(raw)),'rc.json');
    if(!bank)throw Error(ShellImporter.getLastError());
    app.examConfig={...app.examConfig,count:30};app.saveExamConfig();
    await app.prepareTransfer();
    const payload={version:2,banks:{[bank.id]:{name:bank.name,favorites:{q:true}}},
      examConfig:{count:10},settings:{optionShuffle:false}};
    const keep=app.keepRecovery.bind(app);
    let rejected=false;
    app.keepRecovery=async(...args)=>{
      const key=await keep(...args);
      app.examConfig={...app.examConfig,count:50};app.saveExamConfig();
      return key;
    };
    try{await app.receiveTransfer(payload,{mode:'overwrite',settings:true,manual:true,silent:true})}
    catch(e){rejected=/变化|预览/.test(e.message)}
    finally{app.keepRecovery=keep}
    await ShellUserStore.flush();
    return [rejected,app.examConfig.count,app.loadExamConfig().count,!!app.userFavoritesMap[bank.id]?.q];
  });
  assert.deepEqual(result,[true,50,50,false]);
  await open();
  assert.deepEqual(await run(()=>[app.examConfig.count,!!app.userFavoritesMap[app.currentBankId]?.q]),[50,false]);
  // Exercise the same selection, preview and confirm controls as a user restoring a file.
  await run(()=>{
    const payload={version:2,banks:{[app.currentBankId]:{name:app.getCurrentBank().name,favorites:{q:true}}},
      examConfig:{count:30},settings:{optionShuffle:false}};
    app.openRestoreSelection(payload,'overwrite');
    const boxes=[...document.querySelectorAll('#study-modal input[type=checkbox]')];
    boxes.at(-2).checked=true;
    const preview=[...document.querySelectorAll('#study-modal button')].find(b=>b.textContent==='预览变化');
    if(!preview)throw Error('Restore preview control missing');preview.click();
  });
  for(let i=0;i<60 && !await run(()=>[...document.querySelectorAll('#study-modal button')].some(b=>b.textContent==='确认并保存'));i++)await delay(100);
  await run(()=>{
    const confirm=[...document.querySelectorAll('#study-modal button')].find(b=>b.textContent==='确认并保存');
    if(!confirm)throw Error('Restore apply control missing: '+document.querySelector('#study-modal').textContent);confirm.click();
  });
  for(let i=0;i<60 && await run(()=>!app.userFavoritesMap[app.currentBankId]?.q);i++)await delay(100);
  assert.deepEqual(await run(async()=>{
    await ShellUserStore.flush();
    return [app.examConfig.count,app.optionShuffle,!!app.userFavoritesMap[app.currentBankId]?.q];
  }),[30,false,true]);
  await open();
  assert.deepEqual(await run(()=>[app.examConfig.count,app.optionShuffle,!!app.userFavoritesMap[app.currentBankId]?.q]),[30,false,true]);
  const sessions=await run(async()=>{
    app.openExamSetup();app.startExam();app.stopExamTimer();
    const original=app.showConfirm.bind(app),old=app.examSession;
    let stale;
    app.showConfirm=opts=>{stale=opts.onConfirm;return original(opts)};
    app.confirmQuitExam();app.closeConfirmModal();
    app.examSession={...old,answers:{q:'A'}};
    const next=app.examSession;stale();app.showConfirm=original;
    const retained=app.examSession===next && next.status==='running';
    app.confirmSubmitExam();document.getElementById('confirm-btn-ok').click();await ShellUserStore.flush();if(app.examSession.status!=='submitted')throw Error('User confirmation did not submit');
    app.stopExamTimer();
    return retained;
  });
  assert.equal(sessions,true);
  assert.deepEqual(pageErrors,[]);
  console.log('PASS: stale restore refusal, durable new preference, user restore preview/apply, two reloads and stale exam confirmation');
}).catch(e=>{console.error(e);process.exitCode=1});