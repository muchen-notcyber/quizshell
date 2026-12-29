'use strict';
// Real current V4 DOM and keyboard navigation, in a disposable synthetic profile.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
const out=path.resolve(__dirname,'../build_temp/rc-cross-layer-ui');
withBrowserAudit(out,async({cdp,evaluate,baseUrl,pageErrors})=>{
  const run=fn=>evaluate('('+fn+')()');
  const key=async(value,shift=false)=>{
    await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:value,code:value,windowsVirtualKeyCode:value==='Tab'?9:27,modifiers:shift?8:0});
    await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:value,code:value,windowsVirtualKeyCode:value==='Tab'?9:27});
  };
  await cdp('Network.enable');
  await cdp('Emulation.setFocusEmulationEnabled',{enabled:true});
  await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/dictionary.js','*/api/sync/*','*/__api/*']});
  await cdp('Network.setBypassServiceWorker',{bypass:true});
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:"localStorage.setItem('quiz_notice_flow_restored_20261031','1');localStorage.setItem('quiz_notice_permanent_agreed','true');localStorage.setItem('quiz_notice_shown_count','2');localStorage.setItem('quiz_onboarding_done','true')"});
  await cdp('Page.navigate',{url:baseUrl+'/index.html'});
  for(let i=0;i<100 && !await evaluate('!!(window.app && window.ShellUserStore?.isPreloaded() && !window.__SHELL_BOOTSTRAPPING)');i++)await delay(100);
  await run(async()=>{
    app.dismissNoticeScreen();app.finishOnboarding();
    const bank={name:'Synthetic access audit',questions:[{id:'q',type:'single',question:'Which synthetic choice is correct?',
      answer:'A',analysis:'Synthetic explanation',options:['one','two','three','long option '.repeat(70)]}]};
    const imported=await ShellImporter.importAndApply(new TextEncoder().encode(JSON.stringify(bank)),'access.json');
    if(!imported)throw Error(ShellImporter.getLastError());app.autoNextCorrect=false;
  });
  const rows=[];
  for(const [width,height] of [[320,640],[390,844],[844,390],[1440,900]])for(const theme of ['light','dark']){
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<768});
    await evaluate("app.setTheme('"+theme+"');AbyssUI.openHome();AbyssUI.switchTab('data');true");
    await delay(220);
    await run(()=>{const opener=document.getElementById('abyss-data-recovery');opener.focus();opener.click()});
    await delay(200);
    const focusStart=await run(()=>{
      const modal=document.getElementById('study-modal');
      const focusables=[...modal.querySelectorAll('button,input,select,textarea,[tabindex]')]
        .filter(e=>e.tabIndex>=0&&!e.matches(':disabled')&&e.getClientRects().length&&!e.closest('[inert]'));
      window.__first=focusables[0];window.__last=focusables.at(-1);__last.focus();
      return {open:modal.classList.contains('open'),role:modal.getAttribute('role'),label:document.getElementById(modal.getAttribute('aria-labelledby')).textContent.trim()};
    });
    await key('Tab');const forward=await run(()=>document.activeElement===__first);
    await run(()=>__first.focus());await key('Tab',true);const backward=await run(()=>document.activeElement===__last);const diagnostic=await run(()=>({first:__first.outerHTML.slice(0,200),last:__last.outerHTML.slice(0,200),active:document.activeElement.outerHTML.slice(0,200),lastConnected:__last.isConnected}));
    await key('Escape');await delay(120);
    const returned=await run(()=>document.activeElement===document.getElementById('abyss-data-recovery'));const closeState=await run(()=>({active:document.activeElement.outerHTML.slice(0,180),studyOpen:document.getElementById('study-modal').classList.contains('open'),homeOpen:document.getElementById('abyss-home-view').classList.contains('open')}));
    await run(()=>app.openRestoreSelection({banks:{[app.currentBankId]:{name:'SyntheticLongImportedBackupName_'.repeat(16),favorites:{q:true}}}},'overwrite'));
    await delay(100);
    const layout=await run(()=>{
      const modal=document.getElementById('study-modal'),content=document.getElementById('study-content');
      const box=modal.querySelector('.modal-dialog').getBoundingClientRect();
      return {pageOverflow:document.documentElement.scrollWidth-innerWidth,contentOverflow:content.scrollWidth-content.clientWidth,
        fits:box.left>=-.5&&box.right<=innerWidth+.5&&box.top>=-.5&&box.bottom<=innerHeight+.5};
    });
    if(!layout.fits || layout.contentOverflow>1){const{data}=await cdp('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(out,width+'-'+theme+'-restore.png'),Buffer.from(data,'base64'))}
    await key('Escape');await run(()=>{AbyssUI.closeHome();app.renderCurrentQuestion();app.setPracticeToolbarPinned(false);document.querySelector('#options-list .option-item:last-child').scrollIntoView({block:'end',behavior:'instant'})});
    await delay(500);
    const option=await run(()=>{
      const last=document.querySelector('#options-list .option-item:last-child').getBoundingClientRect();
      const dock=document.querySelector('.bottom-dock-wrap').getBoundingClientRect();
      const main=document.getElementById('practice-main');main.scrollTop=main.scrollHeight;const bottom=document.querySelector('#options-list .option-item:last-child').getBoundingClientRect().bottom;return {bottom:last.bottom,dockTop:dock.top,unobscured:bottom<=dock.top+1,maxScrollBottom:bottom,pageOverflow:document.documentElement.scrollWidth-innerWidth};
    });
    rows.push({width,height,theme,focusStart,forward,backward,returned,diagnostic,closeState,layout,option});
  }
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({rows,pageErrors},null,2));
  for(const row of rows){
    assert(row.focusStart.open&&row.focusStart.role==='dialog'&&row.focusStart.label);
    assert(row.forward&&row.backward&&row.returned,'keyboard focus '+JSON.stringify(row));
    assert(row.layout.pageOverflow<=1&&row.layout.contentOverflow<=1&&row.layout.fits,'restore layout '+JSON.stringify(row));
    assert(row.option.unobscured&&row.option.pageOverflow<=1,'last option '+JSON.stringify(row));
  }
  assert.deepEqual(pageErrors,[]);
  console.log('PASS: 8 viewport/theme groups, real recovery entry, forward/backward focus loop, Escape restoration, long backup labels and last-option clearance');
}).catch(e=>{console.error(e);process.exitCode=1});