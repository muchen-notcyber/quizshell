'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {withBrowserAudit}=require('./browser_audit_session');
const {practiceBank}=require('./fixtures/practice');
const out=path.resolve(__dirname,'../build_temp/v2-b-browser');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

withBrowserAudit(out,async({cdp,evaluate,baseUrl,pageErrors})=>{
  let phase='boot';const results=[];
  const shot=async name=>{const {data}=await cdp('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(data,'base64'));};
  const key=async(key,code=key)=>{await cdp('Input.dispatchKeyEvent',{type:'keyDown',key,code,...(key==='Enter'?{windowsVirtualKeyCode:13,nativeVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'}:{})});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key,code,...(key==='Enter'?{windowsVirtualKeyCode:13,nativeVirtualKeyCode:13}:{})});};
  const wait=async(expression)=>{for(let i=0;i<80;i++){if(await evaluate(expression))return;await delay(50);}throw Error('等待超时: '+expression);};
  try {
    await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    await cdp('Page.navigate',{url:baseUrl+'/index.html'});
    await wait('Boolean(window.app && window.AbyssUI)');await delay(1200);
    const bank=practiceBank('v2b',60,'objective');
    bank.chapters=Array.from({length:12},(_,i)=>({id:'ch'+i,title:'章节 '+(i+1),questionCount:5}));
    bank.questions.forEach((q,i)=>q.chapterId='ch'+Math.floor(i/5));
    bank.questions[0].question+=' 长题用于滚动位置验收。'.repeat(100);
    bank.questions[0].analysis='完整解析说明：结合条件判断选项，并逐条核对结论。'.repeat(35);
    await evaluate(`(()=>{
      ['app-splash','app-notice-screen','onboarding-overlay','shell-empty-state'].forEach(id=>{const el=document.getElementById(id);if(el){el.classList.remove('open','notice-visible','show');el.style.display='none';}});
      const bank=${JSON.stringify(bank)};app.banks=[bank];app.currentBankId=bank.id;app.currentChapterId='all';app.currentSectionId=null;app.filterMode='all';app.currentIndex=0;
      app.userAnswersMap.v2b={};app.wrongCountsMap.v2b={};app.userFavoritesMap.v2b={};
      app.autoNextCorrect=false;app.applyScopeAndRender(false,{freshScope:true});AbyssUI.closeHome();app.setPracticeAnalysisMode('always');
      window.__nativePrompts=0;window.alert=window.confirm=()=>{window.__nativePrompts++;throw Error('native prompt');};return true;
    })()`);
    for(const width of [390,1440])for(const theme of ['light','dark']){
      const label=width+'-'+theme;
      await cdp('Emulation.setDeviceMetricsOverride',{width,height:width===390?844:900,deviceScaleFactor:1,mobile:width===390});
      phase=label+' practice';
      await evaluate(`(()=>{AbyssUI.closeHome();app.closeConfirmModal();app.closeSettingsDrawer();app.closeStatsScreen();app.closeSheetFullscreen();app.setTheme('${theme}');AbyssUI.setMotionLevel('full');app.autoNextCorrect=false;app._roundPrefs=null;app.currentIndex=1;app.multiTempSelection=[];app.userAnswersMap.v2b={};app.renderCurrentQuestion();return true;})()`);
      assert(await evaluate('app.dom.multiSubmitBtn.disabled'));await delay(210);
      assert.equal(await evaluate('getComputedStyle(app.dom.multiSubmitBtn).opacity'),'0.45');
      await evaluate("app.handleOptionClick('A');true");await delay(200);
      assert(await evaluate("!app.dom.multiSubmitBtn.disabled && app.dom.multiSubmitBtn.classList.contains('is-ready')"));
      await evaluate("app.handleOptionClick('A');true");assert(await evaluate('app.dom.multiSubmitBtn.disabled'));
      await evaluate("app.handleOptionClick('A');app.handleOptionClick('C');app.submitMultipleChoice();app.toggleCurrentFavorite();true");
      await delay(50);
      assert(await evaluate("Boolean(app.getCurrentBankAnswers().q1.isCorrect && document.querySelector('.v2-star-pop'))"));
      await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:width-5,y:width===390?839:895});
      await delay(350);
      const dimmed=await evaluate("[...document.querySelectorAll('#options-list .option-item.locked:not(.correct):not(.wrong):not(.user-selected)')].map(e=>({opacity:Number(getComputedStyle(e).opacity),classes:e.className,animation:getComputedStyle(e).animationName,hover:e.matches(':hover')}))");
      assert(dimmed.length===2 && dimmed.every(e=>Math.abs(e.opacity-.60)<.01),JSON.stringify(dimmed));
      await shot(label+'-multiple');
      phase=label+' analysis';
      await evaluate("app.currentIndex=0;app.renderCurrentQuestion();app.handleOptionClick('B');document.querySelector('#practice-result-more').open=true;true");
      await delay(100);
      const scroll=await evaluate("(()=>{const pane=document.querySelector('#practice-main');pane.scrollTop=180;return pane.scrollTop;})()");
      assert(scroll>0);
      await evaluate("document.querySelector('details.analysis-long-details > summary').click();true");await delay(360);
      assert(await evaluate("(()=>{const el=document.querySelector('details.analysis-long-details');return el.open && el.dataset.expanded==='true' && el.querySelector('.analysis-collapse-grid').getBoundingClientRect().height>40;})()"));
      await evaluate("document.querySelector('details.analysis-long-details > summary').click();true");await delay(330);
      assert(await evaluate("!document.querySelector('details.analysis-long-details').open"));
      assert.equal(await evaluate("document.querySelector('#practice-main').scrollTop"),scroll);
      await evaluate("document.querySelector('details.analysis-long-details > summary').click();document.querySelector('details.analysis-long-details > summary').click();true");await delay(330);
      assert(await evaluate("!document.querySelector('details.analysis-long-details').open"));

      phase=label+' toast';
      await evaluate("(app._toastStack||[]).slice().forEach(t=>t.remove(true));['one','two','three','four'].forEach(t=>app.showToast(t,5000));true");
      assert.equal(await evaluate('app._toastStack.length'),3);
      const toast=await evaluate("(()=>{const r=document.querySelector('#app-toast').getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height,cx:r.left+r.width/2};})()");
      assert.equal(toast.y,12);assert(Math.abs(toast.cx-width/2)<1);assert(toast.w<=390);
      await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:toast.cx,y:toast.y+20});await delay(330);
      assert(await evaluate('app._toastExpanded && app._toastStack.every(t=>t.paused)'));
      const remains=await evaluate('app._toastStack.map(t=>t.remaining)');await delay(260);
      assert.deepEqual(await evaluate('app._toastStack.map(t=>t.remaining)'),remains);
      const offsets=await evaluate('app._toastStack.map(t=>t.el.getBoundingClientRect().top)');
      assert(offsets[1]-offsets[0]>=55 && offsets[2]-offsets[1]>=55);
      await shot(label+'-toast-expanded');
      await evaluate("window.__undoCount=0;app.showToast('可撤销的操作',5000,{label:'撤销',handler:()=>window.__undoCount++});window.__undoButton=app._toastStack[0].el.querySelector('button');window.__undoButton.click();window.__undoButton.click();true");
      assert.equal(await evaluate('window.__undoCount'),1);
      await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:width-10,y:300});
      await evaluate("(()=>{const item=app._toastStack[0], el=item.el;el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,pointerId:22,pointerType:'touch',clientY:100,button:0}));el.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,pointerId:22,pointerType:'touch',clientY:70}));if(!item.removed)throw Error('上滑未移除');app._toastStack.slice().forEach(t=>t.remove(true));return true;})()");

      phase=label+' settings';
      await evaluate("(()=>{app.openSettingsDrawer();const group=document.querySelector('#font-slider-question').closest('.set-acc');if(group&&!group.classList.contains('open'))group.querySelector('.set-acc-head').click();const s=document.querySelector('#font-slider-question');s.value='1.80';s.dispatchEvent(new Event('input',{bubbles:true}));s.focus();return true;})()");
      await key('ArrowRight');await delay(100);
      assert.equal(await evaluate("document.querySelector('#font-slider-question').parentElement.querySelector('output').textContent"),'1.85×');
      assert.equal(await evaluate("getComputedStyle(document.querySelector('#settings-auto-next')).width"),'52px');
      assert.equal(await evaluate("getComputedStyle(document.querySelector('#settings-auto-next')).height"),'30px');
      const checkboxBefore=await evaluate('app.autoNextCorrect');
      await evaluate("document.querySelector('#settings-auto-next').click();true");
      assert.equal(await evaluate('app.autoNextCorrect'),!checkboxBefore);
      await evaluate("document.querySelector('#settings-auto-next').click();app.setContentFontScale(1.15,false);app.updateDrawerFades();true");
      assert(await evaluate("(()=>{const b=document.querySelector('#settings-drawer-overlay .drawer-body');b.scrollTop=100;b.dispatchEvent(new Event('scroll'));return b.scrollHeight<=b.clientHeight+12 || b.dataset.scrollFade==='both' || b.dataset.scrollFade==='start';})()"));
      await shot(label+'-settings');await evaluate('app.closeSettingsDrawer();app.openStatsScreen();true');await delay(150);
      assert(await evaluate("(()=>{const dots=[...document.querySelectorAll('.stats-knowledge .knowledge-matrix')];return dots.length===12 && dots.reduce((s,e)=>s+Number(e.dataset.total),0)===60 && getComputedStyle(dots[0].querySelector('.knowledge-dot')).width==='14px';})()"));
      await shot(label+'-matrix');await evaluate('app.closeStatsScreen();AIDiagnosis.openModal();true');await delay(100);
      assert(await evaluate("Boolean(document.querySelector('#ai-diagnosis-modal .knowledge-matrix'))"));
      await evaluate('AIDiagnosis.closeModal();true');

      phase=label+' sheet';
      await evaluate('app.openSheetFullscreen();true');await delay(100);
      const status=await evaluate("(()=>{const bar=document.querySelector('#sheet-fullscreen-overlay .sheet-status-bar');return {height:getComputedStyle(bar).height,parts:[...bar.children].map(e=>parseFloat(e.style.width)),label:bar.getAttribute('aria-label')};})()");
      assert.equal(status.height,'8px');assert(Math.abs(status.parts.reduce((a,b)=>a+b)-100)<.001);
      if(width===1440){
        await evaluate("app.showSheetHoverPreview(document.querySelector('.sheet-tile[data-idx=\"0\"]'));true");
        assert(await evaluate("app.dom.sheetTilePreviewPopover.classList.contains('is-hover-preview') && app.dom.tilePreviewTag.textContent.includes('#1') && app.dom.tilePreviewTag.textContent.includes('已答错') && app.dom.tilePreviewAnswer.textContent===''") );
        await shot(label+'-sheet');
      }
      await evaluate('app.closeSheetFullscreen();true');

      phase=label+' search';
      await evaluate("AbyssUI.openCmdk();document.querySelector('#abyss-cmdk-input').value='never-matches-v2';document.querySelector('#abyss-cmdk-input').dispatchEvent(new Event('input',{bubbles:true}));true");await delay(100);
      assert(await evaluate("Boolean(document.querySelector('.abyss-cmdk-empty .ic'))"));
      await evaluate("document.querySelector('#abyss-cmdk-input').value='选择';document.querySelector('#abyss-cmdk-input').dispatchEvent(new Event('input',{bubbles:true}));true");await delay(100);
      assert(await evaluate("Boolean(document.querySelector('.abyss-cmdk-item mark'))"));
      await evaluate("AbyssUI.closeCmdk();app.setLanSyncStatus('webdav','正在增量同步…','');true");
      assert.equal(await evaluate("document.querySelector('#lan-sync-webdav-status').dataset.syncState"),'busy');
      await evaluate("app.setLanSyncStatus('webdav','同步成功','ok');true");assert.equal(await evaluate("document.querySelector('#lan-sync-webdav-status').dataset.syncState"),'success');
      await evaluate("app.setLanQuickStatus('连接失败','err');true");assert.equal(await evaluate("document.querySelector('#lan-sync-quick-status').dataset.syncState"),'error');

      if(width===1440){
        phase=label+' splitter and keycaps';
        await evaluate("app.setDesktopLayout('split-analysis',false);true");await delay(150);
        const splitterWidth = await evaluate("document.querySelector('.dl-splitter').getBoundingClientRect().width");
        assert(Math.abs(splitterWidth - 48) < .01, '分栏拖动区宽度应为 48px，实测 ' + splitterWidth);
        await evaluate("document.querySelector('.dl-splitter').focus();true");await key('End');
        assert.equal(await evaluate("document.querySelector('.dl-splitter').getAttribute('aria-valuenow')"),'60');
        await key('Home');assert.equal(await evaluate("document.querySelector('.dl-splitter').getAttribute('aria-valuenow')"),'20');
        await evaluate("document.activeElement.blur();app.setDesktopLayout('full',false);app.currentIndex=1;delete app.userAnswersMap.v2b.q1;app.renderCurrentQuestion();true");
        await key('?','Slash');assert(await evaluate("!document.querySelector('#practice-keys').hidden"));
        await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA'});
        assert(await evaluate("Boolean(document.querySelector('#practice-keys kbd.is-down'))"));
        await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA'});
        assert(await evaluate("!document.querySelector('#practice-keys kbd.is-down')"));
        await key('Escape');
      }
      phase=label+' reduced motion';
      await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
      await evaluate("app.setLanSyncStatus('webdav','正在同步…','');true");
      assert.equal(await evaluate("getComputedStyle(document.querySelector('#lan-sync-webdav-status'),'::after').animationName"),'none');
      await evaluate("window.__savedTransition=document.startViewTransition;window.__transitionCalls=0;document.startViewTransition=()=>{window.__transitionCalls++;throw Error('不应在减弱动态时调用')};app.toggleTheme();document.startViewTransition=window.__savedTransition;true");
      assert.equal(await evaluate('window.__transitionCalls'),0);
      await cdp('Emulation.setEmulatedMedia',{features:[]});
      await evaluate("app.showToast('动效关闭验证',5000);AbyssUI.setMotionLevel('off');app.setLanSyncStatus('webdav','正在同步…','');true");
      assert.equal(await evaluate("getComputedStyle(document.querySelector('#lan-sync-webdav-status'),'::after').animationName"),'none');
      assert(await evaluate('app._toastStack.every(t=>!t.countdown)'));
      await evaluate("(app._toastStack||[]).slice().forEach(t=>t.remove(true));AbyssUI.setMotionLevel('full');true");
      assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
      results.push({label,practice:true,analysis:true,toast:true,settings:true,matrix:true,sheet:true,search:true,status:true,reduced:true});
    }

    phase='native theme transition';
    await evaluate("app.setTheme('light');AbyssUI.openHome('today');document.querySelector('#abyss-home-theme-btn').click();true");
    await wait("app.currentTheme==='dark' && !document.documentElement.classList.contains('v2-theme-transition')");
    await evaluate("document.querySelector('#abyss-home-theme-btn').click();document.querySelector('#abyss-home-theme-btn').click();true");
    await wait("!document.documentElement.classList.contains('v2-theme-transition') && !app._uiRequestedTheme");
    assert.equal(await evaluate('app.currentTheme'),'dark');
    await evaluate("AbyssUI.closeHome();true");

    phase='drag import';
    await evaluate(`(()=>{window.__drop=new DataTransfer();window.__drop.items.add(new File(['{"version":2,"banks":{}}'],'preview.qsbak',{type:'application/json'}));document.dispatchEvent(new DragEvent('dragenter',{bubbles:true,cancelable:true,dataTransfer:window.__drop}));return true;})()`);
    assert(await evaluate("document.querySelector('#bank-import-dropzone').classList.contains('is-hot')"));
    await evaluate("document.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:window.__drop}));true");
    await wait('!app._dropImportBusy');
    assert(await evaluate("app.dom.backupImportModal.classList.contains('open') && app.dom.backupImportText.value.includes('banks')"));
    await evaluate('app.closeBackupImport();true');

    phase='hold submit';
    await evaluate("app.examConfig={...app.examConfig,scope:'all',count:5,durationMin:30,instantFeedback:false,autoNextCorrect:false};app.startExam();true");
    assert(await evaluate("app.examSession?.view==='running'"));
    const button=await evaluate("(()=>{const r=document.querySelector('#exam-submit-btn').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()");
    const down=async()=>{await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:button.x,y:button.y});await cdp('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,x:button.x,y:button.y});};
    const up=()=>cdp('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,x:button.x,y:button.y});
    await down();await delay(350);await up();await delay(550);assert(await evaluate("!app.dom.confirmModal.classList.contains('open') && app.examSession.view==='running'"));
    await down();await delay(850);await up();assert(await evaluate("app.dom.confirmModal.classList.contains('open') && app.dom.confirmMessage.textContent.includes('未作答')"));
    await evaluate('app.closeConfirmModal();true');await delay(150);
    await evaluate("window.__submitKeys=[];window.addEventListener('keydown',e=>window.__submitKeys.push({key:e.key,code:e.code,defaultPrevented:e.defaultPrevented,active:document.activeElement.id}));document.querySelector('#exam-submit-btn').addEventListener('click',e=>window.__submitKeys.push({click:true,detail:e.detail}));document.querySelector('#exam-submit-btn').focus();true");assert.equal(await evaluate('document.activeElement.id'),'exam-submit-btn');await key('Enter');
    assert(await evaluate("app.dom.confirmModal.classList.contains('open')"),JSON.stringify(await evaluate('({events:window.__submitKeys,exam:app.examSession?.view,active:document.activeElement.id})')));
    await shot('exam-hold-confirm');await evaluate('app.closeConfirmModal();app.exitExam();true');
    assert.equal(await evaluate('window.__nativePrompts'),0);
    assert.deepEqual(pageErrors,[]);
    fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({results,pageErrors,theme:true,drag:true,hold:true},null,2));
    process.stdout.write(JSON.stringify({passed:results.length,theme:true,drag:true,hold:true,pageErrors})+'\n');
  } catch(error) {
    await shot('failure').catch(()=>{});
    fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({phase,error:String(error),pageErrors,results},null,2));
    throw new Error(phase+': '+error.message,{cause:error});
  }
}).catch(error=>{console.error(error);process.exitCode=1;});
