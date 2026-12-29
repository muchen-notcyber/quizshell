'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
const out=path.resolve(__dirname,'../build_temp/pdf-audit');
withBrowserAudit(out,async({cdp,evaluate,baseUrl,pageErrors,on})=>{
  require('node:child_process').execFileSync('python',[path.join(__dirname,'pdf_fixtures.py')]);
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
  const source=fs.readFileSync(path.join(out,'text.pdf'));
  const t=Date.now();
  await openFile('text.pdf',null);console.log('Offline entry ms including 550ms lobby wait',Date.now()-t);
  await shot('desktop');
  await act('save');assert.equal(await evaluate('app.banks.length'),0);
  await act('all');assert.match(await evaluate('document.querySelector("#doc-review pre").textContent'),/第 2 页/);
  await click('#doc-review .doc-verify input');await act('next');
  await run(()=>app.setTheme('dark'));await viewport(360,760);await shot('mobile');
  await set('stem','次题修订');await delay(240);await click('#doc-review .doc-verify input');
  await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length===1');
  const bank=await run(async()=>{await ShellUserStore.flush();return ShellImporter.loadBankById(app.currentBankId)});
  const {archive,original,rows}=bank.documentDraft;
  assert.deepEqual(Buffer.from(archive,'base64'),source);
  assert.deepEqual(fs.readFileSync(path.join(out,'text.pdf')),source);
  assert.equal(original,'章节：航海\n007. 海速？\nB. 乙\nA. 甲\n答案：B\n解析：速度\n8. 次题\nA. 对\nB. 错\n答案：A');
  const [a,b]=bank.questions;
  assert.deepEqual([a.id,a.chapterTitle,a.bianhao,a.question,a.answer,a.analysis,b.question,b.answer],
    [rows[0].id,'航海','007','<p>海速？</p>','B','<p>速度</p>','<p>次题修订</p>','A']);
  assert.deepEqual(a.options.map(o=>o.key),['B','A']);
  assert.deepEqual(rows.map(q=>q.pdfPosition),['第 1 页 2 行','第 2 页 4 行']);
  assert(!JSON.stringify(await run(()=>app.prepareCloudSyncPayload())).includes(archive));
  for(const [name,msg,raw=null] of [['many.pdf','500 页'],['table.pdf','表格'],['columns.pdf','双栏'],['locked.pdf','解密'],['bad.pdf','不是 PDF','bad'],['large.pdf','上限',Buffer.alloc(4194305)],['sample.png','OCR','synthetic']]){
    await run(()=>window.docToast='');await openFile(name,raw,-1);
    await wait('window.docToast.includes('+JSON.stringify(msg)+')');
    assert(await run(()=>app.banks.length===1&&!document.querySelector('#doc-review')));
  }
  for(const [name,msg] of [['scan.pdf','扫描件'],['mixed.pdf','第 2 页'],['manual.png','图片仅保留原件']]){
    await openFile(name,null);
    assert((await evaluate('document.querySelector("#doc-review pre").textContent')).includes(msg));
    assert.equal(await evaluate('document.querySelector("#doc-review [name=answer]").value'),'');
    await act('save');assert.equal(await evaluate('app.banks.length'),1);
    await act('close');await wait('!document.querySelector("#doc-review")');
  }
  await openFile('graphic.pdf',null);
  assert.match(await evaluate('document.querySelector("#doc-review pre").textContent'),/x = y/);
  assert.match(await evaluate('document.querySelector("#doc-review .doc-verify").textContent'),/图表、公式/);
  await act('save');await act('close');await wait('!document.querySelector("#doc-review")');
  assert.equal(await evaluate('app.banks.length'),1);
  await run(()=>{window.docToast='';const show=HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal=function(){show.call(this);if(this.textContent.includes('正在本机读取 PDF'))setTimeout(()=>this.querySelector('button').click(),0)}});
  await openFile('text.pdf',null,-1);await wait('window.docToast.includes("已取消 PDF")');
  assert.equal(await evaluate('app.banks.length'),1);
  await openFile('manual.png',null);
  await set('stem','手填测试');await set('number','01');await set('answer','A');
  await run(()=>document.querySelectorAll('#doc-review .doc-choice textarea').forEach((el,i)=>{
    el.value=['甲','乙'][i];el.dispatchEvent(new Event('input',{bubbles:true}));
  }));
  await delay(250);await click('#doc-review .doc-verify input');await act('save');
  await wait('!document.querySelector("#doc-review")&&app.banks.length===2');
  const manual=await run(async()=>{await ShellUserStore.flush();return ShellImporter.loadBankById(app.currentBankId)});
  assert.deepEqual(Buffer.from(manual.documentDraft.archive,'base64'),fs.readFileSync(path.join(out,'manual.png')));
  assert.equal(manual.questions[0].answer,'A');
  assert.deepEqual(external,[]);assert.deepEqual(pageErrors,[]);
  console.log('PASS offline PDF');

}).catch(e=>{console.error(e);process.exitCode=1});
