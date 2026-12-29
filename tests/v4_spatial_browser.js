'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {withBrowserAudit}=require('./browser_audit_session');
const {practiceBank}=require('./fixtures/practice');
const out=path.resolve(__dirname,'../build_temp/v4-review/browser');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
withBrowserAudit(out,async({cdp,evaluate,pageErrors,baseUrl})=>{
 const run=fn=>evaluate('('+fn+')()');
 const shot=async name=>{const{data}=await cdp('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(data,'base64'));};
 const click=async selector=>{
  const p=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing '+${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p});
 };
 const results=[];
 await cdp('Network.enable');
 await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/dictionary.js','*/builtin_bank.js','*/builtin_banks_extra.js','*/api/sync/*','*/__api/*']});
 await cdp('Page.addScriptToEvaluateOnNewDocument',{source:"localStorage.setItem('quiz_notice_permanent_agreed','true');localStorage.setItem('quiz_onboarding_done','true');"});
 await cdp('Page.navigate',{url:baseUrl+'/index.html'});
 for(let i=0;i<100&&!await evaluate('Boolean(window.app&&window.AbyssUI&&window.AIUI)');i++)await delay(100);
 await delay(1500);
 const banks=Array.from({length:4},(_,i)=>({...practiceBank('v4-'+i,20,'plain'),name:['轮机工程基础','船舶英语专项','航海学与操纵','安全管理与法规'][i]}));
 banks[0].isEnglish=true;
 banks[0].questions[0]={...banks[0].questions[0],question:'The diesel engine runs at 120 rpm. Which condition is correct?',translation:'柴油机以 ____ 运转，哪种状态正确？',vocabList:[{word:'diesel',meaning:'柴油机'}]};
 await evaluate(`(()=>{
 ['app-splash-screen','app-notice-screen','onboarding-screen'].forEach(id=>{const e=document.getElementById(id);if(e){e.classList.remove('open','notice-visible','onboarding-visible');e.style.display='none';}});
 app.banks=${JSON.stringify(banks)};app.currentBankId='v4-0';app.currentChapterId='all';app.currentSectionId=null;app.filterMode='all';
 app.banks.forEach(b=>{app.loadBankData(b.id);app.userAnswersMap[b.id]={};});app.autoNextCorrect=false;
 app.applyScopeAndRender(false,{freshScope:true,resetIndex:true});AbyssUI.closeHome();AbyssUI.setMotionLevel('full');
 })()`);
 assert.equal(await evaluate('typeof app.setQuestionConfidence'),'undefined');
 assert.equal(await evaluate('typeof app.openStudyHistory'),'undefined');
 assert.equal(await evaluate('typeof app.studyElapsed'),'undefined');
 // Exercise both restore modes and malformed retired fields through the real backup pipeline.
 const legacy=await run(()=>{
  app.userPlaylistsMap['v4-0']=[{id:'keep',name:'AI 诊脉题单',questionIds:['q0']}];
  const b=app.buildBackupPayload();
  const result=[];
  for(const mode of ['merge','overwrite'])for(const value of [null,[],{q0:'fuzzy'},'damaged',42]){
   const p=JSON.parse(JSON.stringify(b));p.banks['v4-0'].confidence=value;p.banks['v4-0'].inks=value;p.banks['v4-0'].dailyGoalToday=value;
   app.inspectTransfer(p);app.planTransfer(p,{mode});app.applyBackupPayload(p,{mode,silent:true});
   result.push(!('confidence' in app.buildBackupPayload().banks['v4-0']) && app.getBankPlaylists()[0]?.id==='keep');
  }
  return result;
 });assert(legacy.every(Boolean));
 await run(async()=>{await app.createRecovery('V4 合成验收副本');});
 for(const width of [390,1440])for(const theme of ['light','dark']){
  const name=width+'-'+theme;
  await cdp('Emulation.setDeviceMetricsOverride',{width,height:width===390?844:900,deviceScaleFactor:1,mobile:width===390});
  await evaluate(`app.setTheme('${theme}');app.setUiEdition('spatial');AbyssUI.setMotionLevel('full');true`);
  await run(()=>{localStorage.setItem('quiz_lesson_bar','on');AbyssUI.closeHome();app.jumpToScopeIndex(0);app.redoCurrentQuestion();app.renderCurrentQuestion();});
  const cassette=await run(()=>({modes:document.querySelectorAll('.v4-lesson-modes button').length,cassette:!!document.querySelector('.v4-cassette'),overflow:document.documentElement.scrollWidth-innerWidth}));
  assert.equal(cassette.modes,3);assert(cassette.cassette);assert(cassette.overflow<=1,JSON.stringify(cassette));
  const playing=await run(()=>{
    app._lessonSpeech=app.getCurrentQuestion();
    app.markSpeaking('question','stem','web',++app.speechToken);
    const lesson=document.querySelector('.v4-cassette').classList.contains('is-playing');
    app.markSpeaking('vocabulary','vocab','web',++app.speechToken);
    const unrelated=document.querySelector('.v4-cassette').classList.contains('is-playing');
    app.finishSpeaking(app.speechToken);return{lesson,unrelated};
  });assert(playing.lesson && !playing.unrelated);
  await shot(name+'-language');
  const chips=await run(()=>{
   const q=app.getCurrentQuestion();const speak=app.playLesson;app.playLesson=()=>{};app.openDictation(q);app.playLesson=speak;
   const inputs=document.querySelectorAll('#study-content input');inputs[0].value='120';inputs[1].value='rpm';
   [...document.querySelectorAll('#study-content button')].find(b=>b.textContent==='核对').click();
   return{good:document.querySelectorAll('.v4-dictation-chips .is-ready').length,text:document.querySelector('.v4-dictation-chips').textContent};
  });assert.equal(chips.good,2);await shot(name+'-dictation');
  await run(()=>{document.getElementById('study-modal').classList.remove('open');app.handleOptionClick('A');});
  await delay(450);
  // 上一轮书架悬停坐标可能落在当前选项上。移开指针后检查未悬停的透明度。
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
  await delay(300);
  const option=await run(()=>({correct:getComputedStyle(document.querySelector('.option-item.correct')).transform,classes:document.querySelector('.option-item.correct').className,motion:document.documentElement.dataset.motion,edition:document.documentElement.dataset.uiEdition,dim:getComputedStyle(document.querySelector('.option-item.locked:not(.correct):not(.wrong):not(.user-selected):not(.missed)')).opacity}));
  assert.equal(option.correct,'matrix(1, 0, 0, 1, 0, -1)',JSON.stringify(option));assert.equal(option.dim,'0.6');await shot(name+'-answer');
  await run(()=>app.openSettingsDrawer());await delay(500);
  if(!await evaluate("document.querySelector('[data-ui-edition-choice=\"classic\"]').getBoundingClientRect().height>0"))await click('.set-acc:has(#settings-ui-edition) .set-acc-head');await delay(300);
  assert.notEqual(await evaluate("getComputedStyle(document.getElementById('practice-main')).transform"),'none');
  await shot(name+'-settings');
  await click('[data-ui-edition-choice="classic"]');assert.equal(await evaluate("localStorage.getItem('quiz_ui_edition_v4')"),'classic');
  await click('[data-ui-edition-choice="spatial"]');assert.equal(await evaluate("localStorage.getItem('quiz_ui_edition_v4')"),'spatial');
  await run(()=>app.closeSettingsDrawer());
  // Supplied explanation fields render in the two presentations without a live AI request.
  await run(()=>{
   document.getElementById('ai-screen').style.display='flex';document.getElementById('ai-screen').classList.add('open');
   document.getElementById('ai-body').innerHTML=AIUI.buildStructuredCardsHtml({summary:'保持稳定工况',examPoint:{tag:'柴油机工况',clues:['转速与负载'],why:'结合题目条件判断'},correctReason:'额定条件满足运行要求',pitfalls:['不要混淆转速与压力'],mnemonic:'先看条件，再比参数',optionAnalysis:[{key:'B',verdict:'wrong',reason:'不满足运行条件'}]}, {answered:true,isCorrect:true,selected:'A'}).join('');
  });
  await delay(450);
  await shot(name+'-ai-ready');
  await click('[data-ai-slice="1"]');await delay(400);assert.equal(await evaluate("document.querySelector('[data-ai-slice-panel=\"1\"]').hidden"),false);
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight'});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight'});
  assert.equal(await evaluate("document.querySelector('[data-ai-slice-panel=\"2\"]').hidden"),false);
  await click('[data-ai-slice="1"]');await delay(400);
  assert.equal(await evaluate("document.querySelectorAll('.v4-ai-trace details').length"),4);
  assert.equal(await evaluate("document.querySelectorAll('.v4-ai-slice').length"),3);
  assert.equal(await evaluate("document.querySelector('.v4-ai-slice.is-front [data-ai-slice]').dataset.aiSlice"),'1');
  await click('.v4-ai-trace details:nth-child(2) summary');await delay(80);
  assert.equal(await evaluate("document.querySelector('.v4-ai-trace details:nth-child(2)').open"),true);
  assert((await evaluate("getComputedStyle(document.querySelector('.v4-trace-content')).transitionProperty")).includes('max-height'));
  await click('.v4-ai-trace details:nth-child(2) summary');await delay(60);
  await click('.v4-ai-trace details:nth-child(2) summary');await delay(350);
  assert.equal(await evaluate("document.querySelector('.v4-ai-trace details:nth-child(2)').open"),true);
  await shot(name+'-ai');
  await run(()=>{document.getElementById('ai-screen').classList.remove('open');document.getElementById('ai-screen').style.display='none';});
  await run(async()=>{await app.openRecoveryHub();});await delay(400);await shot(name+'-recovery');
  await run(async()=>{
   const original=app.offlineReport;app.offlineReport=async()=>({banks:[{name:'合成离线库',bytes:20000,missing:[],analysis:20,total:20,refs:0}],packages:20000,imageBytes:2000,points:5000,fragments:1000,cache:10000,voiceBytes:64000,voice:'原生引擎就绪',dict:true});
   try{await app.openStorageReport();}finally{app.offlineReport=original;}
  });
  await delay(400);assert.equal(await evaluate("document.querySelectorAll('.v4-storage-bar button').length"),6);
  const capacity=await run(()=>[...document.querySelectorAll('.v4-storage-bar button')].map(b=>({width:b.getBoundingClientRect().width,color:getComputedStyle(b).backgroundColor})));
  assert(Math.abs(capacity[0].width/capacity[1].width-64000/18000)<.01);assert(new Set(capacity.map(b=>b.color)).size>=5);
  await shot(name+'-storage');
  await click('.v4-storage-legend button');assert.equal(await evaluate("document.querySelectorAll('.v4-storage-legend .is-muted').length"),5);
  await run(()=>{document.getElementById('study-modal').classList.remove('open');app.wrongCountsMap['v4-0']={q0:1};app.openWordSources({word:'diesel',meaning:'柴油机'});});
  assert.equal(await evaluate("document.querySelectorAll('.v4-word-source.was-wrong mark').length"),1);await delay(400);await shot(name+'-sources');
  await run(()=>{document.getElementById('study-modal').classList.remove('open');AbyssUI.openHome();document.getElementById('abyss-tab-lobby').click();});await delay(550);
  const book=await run(()=>({spine:getComputedStyle(document.querySelector('.v4-book-spine')).transform,position:getComputedStyle(document.querySelector('.v4-book-pages')).position,pages:document.querySelectorAll('.v4-book-pages').length,overflow:document.documentElement.scrollWidth-innerWidth}));
  assert(book.spine.includes('matrix3d'));assert.equal(book.position,'absolute');assert.equal(book.pages,8);assert(book.overflow<=1);await shot(name+'-books');
  const hover=await run(()=>{const r=document.querySelector('.abyss-shelf-card').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};});
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...hover});await delay(520);
  assert((await evaluate("getComputedStyle(document.querySelector('.abyss-shelf-card')).transform")).includes('matrix3d'));await shot(name+'-book-extracted');
  await run(()=>app.setUiEdition('classic'));await shot(name+'-classic-books');
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.v4-book-spine')).display"),'none');
  await run(()=>{app.setUiEdition('spatial');AbyssUI.closeHome();});
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await run(()=>app.openSettingsDrawer());await delay(30);
  assert.equal(await evaluate("getComputedStyle(document.getElementById('practice-main')).transform"),'none');
  assert.equal(await evaluate("getComputedStyle(document.getElementById('exam-screen')).transitionDuration"),'0s');
  await run(()=>app.closeSettingsDrawer());await cdp('Emulation.setEmulatedMedia',{features:[]});
  results.push({width,theme,...cassette,book,legacy:legacy.length});
 }
 // Real keyboard capture changes no binding until the explicit replacement button is used.
 await run(()=>{app.initCustomShortcutsUI();document.getElementById('settings-act-shortcuts').click();});await delay(350);
 await click('.shortcut-item:has([data-shortcut-action="nav_prev"]) .shortcut-item-info');
 await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'n',code:'KeyN',windowsVirtualKeyCode:78});
 await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'n',code:'KeyN',windowsVirtualKeyCode:78});
 assert.equal(await evaluate("app.getEffectiveShortcutKey('nav_prev')"),'ArrowLeft');
 assert.equal(await evaluate("app._shortcutPreview?.key"),'N');
 assert((await evaluate("document.querySelector('.v4-shortcut-preview').textContent")).includes('冲突'));
 await shot('1440-dark-shortcut-conflict');await click('[data-shortcut-confirm]');
 assert.equal(await evaluate("app.getEffectiveShortcutKey('nav_prev')"),'N');
 assert.equal(await evaluate("app.getEffectiveShortcutKey('jump_wrong')"),'ArrowLeft');
 await click('[data-shortcut-action="nav_next"]');
 await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Control',code:'ControlLeft',modifiers:2});
 assert((await evaluate("document.querySelector('[data-shortcut-action=\"nav_next\"]').textContent")).includes('Ctrl'));
 await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Control',code:'ControlLeft'});
 assert(!(await evaluate("document.querySelector('[data-shortcut-action=\"nav_next\"]').textContent")).includes('Ctrl'));
 await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});
 await run(()=>app.resetCustomShortcuts());
 await click('[data-shortcut-action="nav_next"]');
 await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight'});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight'});
 await click('[data-shortcut-confirm]');assert.equal(await evaluate("document.querySelector('.v4-shortcut-preview')===null"),true);
 await run(()=>{document.getElementById('keyboard-modal-close').click();app.openLanSyncModal();document.getElementById('lan-sync-advanced-details').open=true;app.switchLanSyncTab('webdav');});await delay(400);
 await click('[data-webdav-preset="nextcloud"]');assert((await evaluate("document.getElementById('webdav-server-url').value")).includes('/remote.php/dav/files/USERNAME/'));
 await shot('1440-dark-webdav-presets');
 // Test connection stages with an isolated in-memory DAV server substitute.
 const dav=await run(async()=>{
  const original=app._webdavRequest,save=app.saveWebdavFormConfig;
  const result=[];
  try {
   app.saveWebdavFormConfig=()=>({serverUrl:'https://example.invalid/dav/',remoteDir:'test',username:'test',password:'test'});
   for(const fail of [0,1,2,3]){
    let body='',created=false;const ops=[];
    app._webdavRequest=async(method,url,opts={})=>{
     ops.push(method);
     if(fail===1&&method==='OPTIONS')throw Error('network');
     if(fail===2&&method==='PROPFIND')return{status:401,ok:false};
     if(fail===3&&method==='PUT')return{status:403,ok:false};
     if(method==='PUT'){body=opts.body;created=true;}
     if(method==='DELETE')created=false;
     return{status:method==='PROPFIND'?207:200,ok:true,text:method==='GET'?body:''};
    };
    const r=await app.testWebdavConnection();result.push({fail,...r,created,ops});
   }
  }finally{app._webdavRequest=original;app.saveWebdavFormConfig=save;}
  return result;
 });assert(dav[0].ok);assert(dav.slice(1).every((r,i)=>!r.ok&&r.step===i+1));assert(dav.every(r=>!r.created));
 await shot('1440-dark-webdav-diagnostics');await run(()=>app.closeLanSyncModal());
 const phraseVisit=await run(async()=>{
   const b=app.banks.find(b=>b.id==='v4-1');b.questions[0].question='Fuel   oil; fuel oil powers the engine.';
   await ShellUserStore.set('wrong_counts:v4-1',{q0:2});
   delete app.wrongCountsMap['v4-1'];
   app.openWordSources({word:'fuel oil',meaning:'燃油',contexts:[{bankId:'v4-1',qid:'q0',sentence:b.questions[0].question}]});
   return{marks:document.querySelectorAll('.v4-word-source mark').length,wrong:!!document.querySelector('.v4-word-source.was-wrong'),origin:app.currentBankId};
 });assert.equal(phraseVisit.marks,2);assert(phraseVisit.wrong);await delay(400);await shot('1440-phrase-sources');
 await click('.v4-word-source button');
 for(let i=0;i<30&&await evaluate('app.currentBankId')!=='v4-1';i++)await delay(100);
 assert.equal(await evaluate('app.currentBankId'),'v4-1');await run(()=>app.returnToPractice());assert.equal(await evaluate('app.currentBankId'),phraseVisit.origin);
 const scrollChecks=[];
 for(const width of [390,1440])for(const type of ['single','multiple']){
  await cdp('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width===390});
  await evaluate(`(()=>{AbyssUI.closeHome();document.body.dataset.desktopLayout='full';document.body.classList.remove('abyss-sidebar-expanded');app.hideRecordsMode=false;app.isReciteMode=false;app.currentIndex=${type==='single'?0:1};const q=app.getCurrentQuestion();q.type='${type}';q.answer=${type==='single'?"'A'":"'AC'"};q.question='核对长题阅读位置与答案展开。'.repeat(180);app.userAnswersMap['v4-0']={};app.renderCurrentQuestion();document.querySelector('#practice-main').scrollTop=180;})()`);
  const before=await evaluate("document.querySelector('#practice-main').scrollTop");assert(before>=180);
  if(type==='multiple')await run(()=>{app.handleOptionClick('A');app.handleOptionClick('C');app.submitMultipleChoice();});
  else{await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'b',code:'KeyB',windowsVirtualKeyCode:66});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'b',code:'KeyB',windowsVirtualKeyCode:66});}
  await delay(500);const after=await evaluate("document.querySelector('#practice-main').scrollTop");assert.equal(after,before);scrollChecks.push({width,type,before,after});
 }
 // A touch preview must remain in the lobby; the second tap enters the selected bank.
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await cdp('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
 await run(()=>{AbyssUI.openHome();document.getElementById('abyss-tab-lobby').click();});await delay(500);
 assert.equal(await evaluate("matchMedia('(hover: none)').matches"),true);
 const tap=async selector=>{
  const p=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p]});await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
 };
 await tap('[data-shelf-bank="v4-1"]');await delay(500);
 assert.equal(await evaluate('app.currentBankId'),'v4-0');assert.equal(await evaluate("document.querySelector('[data-shelf-bank=\"v4-1\"]').classList.contains('v4-book-preview')"),true);
 await shot('390-touch-book-preview');await tap('[data-shelf-bank="v4-1"]');
 for(let i=0;i<30&&await evaluate('app.currentBankId')!=='v4-1';i++)await delay(100);
 assert.equal(await evaluate('app.currentBankId'),'v4-1');await cdp('Emulation.setTouchEmulationEnabled',{enabled:false});
 // On a fresh navigation the stored edition applies before the splash paints.
 await run(()=>app.setUiEdition('classic'));await cdp('Page.navigate',{url:baseUrl+'/index.html'});
 for(let i=0;i<100&&!await evaluate('Boolean(window.app&&window.AbyssUI)');i++)await delay(100);
 assert.equal(await evaluate('document.documentElement.dataset.uiEdition'),'classic');
 assert.equal(await evaluate("getComputedStyle(document.querySelector('.v4-splash-arc')).display"),'none');
 await delay(1500);await run(()=>{app.setUiEdition('spatial');const s=document.getElementById('app-splash-screen');s.style.display='flex';s.classList.remove('splash-hiding');});
 assert.notEqual(await evaluate("getComputedStyle(document.querySelector('.v4-splash-arc')).display"),'none');await shot('390-splash-spatial');
 assert.deepEqual(pageErrors,[]);
 fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({results,dav,scrollChecks,pageErrors},null,2));
 console.log('V4 browser: four viewport/theme groups, both styles, legacy imports and DAV stages passed.');
}).catch(e=>{console.error(e);process.exitCode=1;});
