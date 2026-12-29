'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
const out=path.resolve(__dirname,'../build_temp/ocr-audit');
withBrowserAudit(out,async({cdp,evaluate,baseUrl,pageErrors,on})=>{
  require('node:child_process').execFileSync('python',[path.join(__dirname,'ocr_fixtures.py')]);
  on('Runtime.consoleAPICalled',e=>console.log(e.args.map(a=>a.value).join(' ').slice(0,180)));const external=[];on('Network.requestWillBeSent',({request})=>{if(request.url.includes('example.invalid'))external.push(request.url)});
  const run=fn=>evaluate('('+fn+')()');
  const click=sel=>evaluate('document.querySelector('+JSON.stringify(sel)+').click();true');
  const act=name=>click('#doc-review [data-act='+name+']');
  const set=(name,text)=>evaluate('(()=>{const el=document.querySelector("#doc-review [name='+name+']");el.value='+JSON.stringify(text)+';el.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  const wait=async check=>{for(let i=0;i<160;i++){if(await evaluate(check))return;await delay(50)}
    throw Error(check+' '+await evaluate('JSON.stringify([document.querySelector(".doc-status")?.textContent,window.docToast,document.querySelector("dialog[open]")?.textContent.slice(0,90)])'))};
  const viewport=(width,height)=>cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  async function shot(name){
    await delay(200);fs.writeFileSync(path.join(out,name+'.png'),Buffer.from((await cdp('Page.captureScreenshot')).data,'base64'));
    assert(await run(()=>{const d=document.querySelector('#doc-review');return d.scrollWidth<=d.clientWidth+2&&d.querySelector('section').scrollWidth<=d.querySelector('section').clientWidth+2}));
  }
  await cdp('Network.enable');await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/dictionary.js','*/api/sync/*','*/__api/*']});
  await cdp('Network.setBypassServiceWorker',{bypass:false});await cdp('Page.setInterceptFileChooserDialog',{enabled:true});
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:"for(const [k,v] of Object.entries({quiz_notice_flow_restored_20261031:'1',quiz_notice_permanent_agreed:'true',quiz_notice_shown_count:'2',quiz_onboarding_done:'true'}))localStorage.setItem(k,v)"});
  async function boot(){
    await cdp('Page.navigate',{url:baseUrl+'/index.html'});
    await wait('!!(window.app&&window.ShellUserStore?.isPreloaded()&&!window.__SHELL_BOOTSTRAPPING)');
    await run(()=>{window.dismissNoticeScreen?.();window.finishOnboarding?.()});await delay(450);
  }
  async function openFile(name,raw,count){
    await run(()=>{AbyssUI.openHome();AbyssUI.switchTab('lobby')});await delay(550);
    await click('#abyss-bank-import-local');
    const file=path.join(out,name);if(raw!==null)fs.writeFileSync(file,raw);
    const {root}=await cdp('DOM.getDocument'),{nodeId}=await cdp('DOM.querySelector',{nodeId:root.nodeId,selector:'#shell-bank-file-input'});
    await cdp('DOM.setFileInputFiles',{nodeId,files:[file]});if(count===-1)return;if(count)return wait('app.banks.length==='+count+'&&!window.__SHELL_BOOTSTRAPPING');await wait('!!document.querySelector("#doc-review[open]")');
  }

  await viewport(1200,850);await boot();await run(()=>app.setTheme('light'));
  await run(()=>{const toast=app.showToast.bind(app);app.showToast=s=>{window.docToast=s;toast(s)}});
  await wait('!!navigator.serviceWorker.controller');
  assert(await run(async()=>!!await caches.match('./pdf_worker.js')));
  await cdp('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  const pack=path.resolve(out,'../ocr-local/local.qsocr');
  async function load(file){
    const {root}=await cdp('DOM.getDocument'),{nodeId}=await cdp('DOM.querySelector',{nodeId:root.nodeId,selector:'#doc-review input[type=file]'});
    await cdp('DOM.setFileInputFiles',{nodeId,files:[file]});
  }
  async function scan(name){
    await openFile(name,null);
    await run(()=>document.querySelector('#doc-review details').open=true);
    await click('#doc-review details button');
    if(await evaluate("document.querySelector('#doc-review details button').textContent.includes('选择')"))await load(pack);
    await delay(350);
    await wait('!document.querySelector("#doc-review section").inert');
    await run(()=>document.querySelector('#doc-review details').open=true);
    console.log(name,await evaluate('document.querySelector(".doc-status").textContent'));
  }

  const close=async()=>{await act('close');await wait('!document.querySelector("#doc-review")')};
  const state=()=>run(()=>{const d=document.querySelector('#doc-review'),get=n=>d.querySelector('[name='+n+']').value;
    return [get('stem'),get('answer'),...Array.from(d.querySelectorAll('textarea[name=text]'),x=>x.value)]});
  await openFile('english.png',null);
  const wrong=fs.readFileSync(pack);wrong[0]^=1;
  fs.writeFileSync(path.join(out,'modified.qsocr'),wrong);
  await load(path.join(out,'modified.qsocr'));await wait('document.querySelector(".doc-status").textContent.includes("校验未通过")');
  await load(pack);await wait('document.querySelector("#doc-review section").inert');await act('close');
  await wait('document.querySelector(".doc-status").textContent.includes("已取消")');await close();
  for(const name of ['scan11.pdf','scan25.pdf','english.png','china.png','scan.pdf','mixed.pdf','blur.png','english.jpeg','english.jpg','english.webp','big.png','empty.pdf','mono.tif','rgb.tiff','many.tiff','missing.png','tilt.png']){
    await scan(name);
    if(name==='scan11.pdf')assert.equal(await evaluate('document.querySelector("#doc-review nav select").length'),11);
    const error={'scan25.pdf':'24 页','big.png':'400 万','many.tiff':'单页','empty.pdf':'第 2 页','blur.png':'未读出'}[name];
    if(error)assert((await evaluate('document.querySelector(".doc-status").textContent')).includes(error));
    else if(name==='rgb.tiff'){
      const [stem,answer]=await state();assert.equal(stem,'Which color is the sky?');assert.equal(answer,'');
      assert.match(await evaluate('document.querySelector("#doc-review pre").textContent'),/Answer A/);
    }else if(name==='missing.png'||name==='tilt.png')assert.equal((await state())[1],'');
    else{
      if(name==='scan.pdf')await act('next');
      const zh=['scan.pdf','china.png'].includes(name);
      const values=await state();
      console.log(values);
      assert.deepEqual(values.map(s=>s.replace(/\s/g,'')),zh?['中国的首都是哪里?','A','北京','上海']:['Whichcoloristhesky?','A','Blue','Green']);
      assert.match(await evaluate('document.querySelector("#doc-review pre").textContent'),/\d+% · \(\d+,\d+\)/);
      if(name==='mixed.pdf')assert.match(await evaluate('document.querySelector("#doc-review pre").textContent'),/第 2 页/);
    }
    await act('save');assert.equal(await evaluate('app.banks.length'),0);
    await close();
  }
  await scan('english.png');
  for(const [width,theme] of [[1200,'light'],[390,'dark'],[390,'light'],[1200,'dark']]){
    await viewport(width,850);await evaluate('app.setTheme("'+theme+'")');await shot(theme+width);
  }
  await click('#doc-review .doc-verify input');await act('save');
  await wait('!document.querySelector("#doc-review")&&app.banks.length===1');
  const read=()=>run(async()=>{await ShellUserStore.flush();return ShellImporter.loadBankById(app.currentBankId)});
  const first=await read();
  assert.deepEqual(Buffer.from(first.documentDraft.archive,'base64'),fs.readFileSync(path.join(out,'english.png')));
  assert(!JSON.stringify(await run(()=>app.prepareCloudSyncPayload())).includes(first.documentDraft.archive));
  await run(async()=>{AbyssUI.closeHome?.();const b=app.banks[0],q=b.questions[0];await app.visitBankQuestion(b.id,q.id);
    app.handleOptionClick('B');app.toggleCurrentFavorite();app.saveNoteFromInline(q.id,'scan',{silent:true,rerender:false});
    app.saveExamHistory([{id:'exam1',score:99,paper:{questions:[q]}}],b.id);await app.prepareTransfer();await ShellUserStore.flush()});
  const records=()=>run(async()=>{await app.prepareTransfer();const b=app.buildBackupPayload().banks[app.currentBankId],id=app.getCurrentBank().questions[0].id;
    return [b.notes[id]?.text,b.favorites[id],b.answers[id]?.selected,b.learning.history[id]?.length,b.examHistory?.[0]?.score]});
  const history=await records();assert.deepEqual(history,['scan',true,'B',1,99]);
  await run(()=>{AbyssUI.openHome();document.getElementById('abyss-mine-settings').click()});await delay(350);
  await run(()=>{const b=document.getElementById('settings-edit-doc-bank'),head=b.closest('.set-acc-body')?.parentElement.querySelector('.set-acc-head');
    if(head?.getAttribute('aria-expanded')==='false')head.click();b.scrollIntoView({block:'center'})});
  await delay(250);await click('#settings-edit-doc-bank');await wait('!!document.querySelector("#doc-review[open] pre img")');
  await set('stem','Edited');await delay(250);await click('#doc-review .doc-verify input');await act('save');
  await wait('!!document.querySelector(".revision-preview:not(#doc-review)[open]")');
  await click('.revision-preview:not(#doc-review) footer button:last-child');await wait('!document.querySelector("#doc-review")');
  const after=await read();assert.equal(after.questions[0].id,first.questions[0].id);assert.equal(after.questions[0].question,'<p>Edited</p>');
  assert.equal(after.documentDraft.archive,first.documentDraft.archive);assert.deepEqual(await records(),history);
  assert.deepEqual(pageErrors,[]);console.log('PASS local offline OCR');
}).catch(e=>{console.error(e);process.exitCode=1});
