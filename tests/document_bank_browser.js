'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
const out=path.resolve(__dirname,'../build_temp/document-audit');
const src='\uFEFF# 导航 Navigation\r\n007. x < 2 & 速度 5 m/s？\r\n题型：单选\r\nB. 1.20 m/s\r\nA. 2 m/s\r\n答案：B\r\n解析：v = s/t\r\n8. Choose two\r\n题型：多选\r\nA. First\r\nB. Last\r\nC. 1/2\r\n答案：C,A\r\n';
withBrowserAudit(out,async({cdp,evaluate,baseUrl,pageErrors,on})=>{
  require('node:child_process').execFileSync('python',[path.join(__dirname,'document_office_fixtures.py')]);
  const external=[];on('Network.requestWillBeSent',({request})=>{if(request.url.includes('example.invalid'))external.push(request.url)});
  const run=fn=>evaluate('('+fn+')()');
  const click=sel=>evaluate('document.querySelector('+JSON.stringify(sel)+').click();true');
  const act=name=>click('#doc-review [data-act='+name+']');
  const set=(name,text)=>evaluate('(()=>{const el=document.querySelector("#doc-review [name='+name+']");el.value='+JSON.stringify(text)+';el.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  const wait=async check=>{for(let i=0;i<160;i++){if(await evaluate(check))return;await delay(50)}
    throw Error(check+' '+await evaluate('JSON.stringify([document.querySelector(".doc-status")?.textContent,window.ShellImporter?.getLastError()?.message,document.querySelector("dialog[open]")?.textContent.slice(0,90)])'))};
  const viewport=(width,height)=>cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  async function shot(name){
    await delay(200);fs.writeFileSync(path.join(out,name+'.png'),Buffer.from((await cdp('Page.captureScreenshot')).data,'base64'));
    assert(await run(()=>{const d=document.querySelector('#doc-review');return d.scrollWidth<=d.clientWidth+2&&d.querySelector('section').scrollWidth<=d.querySelector('section').clientWidth+2}));
  }
  await cdp('Network.enable');await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/dictionary.js','*/api/sync/*','*/__api/*']});
  await cdp('Network.setBypassServiceWorker',{bypass:true});await cdp('Page.setInterceptFileChooserDialog',{enabled:true});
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
  async function edit(name){
    await run(()=>{AbyssUI.openHome();document.getElementById('abyss-mine-settings').click()});
    await delay(350);
    await run(()=>{const b=document.getElementById('settings-edit-doc-bank');
      const head=b.closest('.set-acc-body')?.parentElement.querySelector('.set-acc-head');
      if(head?.getAttribute('aria-expanded')==='false')head.click();
      b.scrollIntoView({block:'center'})});
    await delay(250);
    assert(await evaluate("!!document.getElementById('settings-edit-doc-bank').getClientRects().length"),'editor entry visible');
    await click('#settings-edit-doc-bank');
    if(name)await evaluate('Array.from(document.querySelectorAll("dialog[open] button")).find(b=>b.textContent.startsWith('+JSON.stringify(name)+')).click();true');
    await wait('!!document.querySelector("#doc-review[open]")');
  }
  async function save(cancel=false){
    await act('save');await wait('!!document.querySelector(".revision-preview:not(#doc-review)[open]")');
    await click('.revision-preview:not(#doc-review) footer button:'+(cancel?'first':'last')+'-child');
    await wait(cancel?'!document.querySelector("#doc-review").inert':'!document.querySelector("#doc-review")');
  }
  await viewport(1200,850);await boot();await run(()=>app.setTheme('light'));await openFile('导航.md',src);await shot('desktop');
  await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length===1');
  const read=()=>run(async()=>{await ShellUserStore.flush();return ShellImporter.loadBankById(app.currentBankId)});
  const first=await read();assert.equal(first.documentDraft.original,src);assert.equal(first.questions.length,2);
  const [q,z]=first.questions;assert.deepEqual(q.options.map(o=>o.key),['B','A']);assert.equal(q.answer,'B');
  assert.equal(q.bianhao,'007');assert.equal(q.chapterTitle,'导航 Navigation');assert.deepEqual(z.answer,['C','A']);
  assert.equal(q.question,'<p>x &lt; 2 &amp; 速度 5 m/s？</p>');assert.equal(q.analysis,'<p>v = s/t</p>');
  await run(async()=>{AbyssUI.closeHome?.();const b=app.banks[0],q=b.questions[0];await app.visitBankQuestion(b.id,q.id);
    app.handleOptionClick('B');app.toggleCurrentFavorite();app.saveNoteFromInline(q.id,'笔记 #1',{silent:true,rerender:false});
    app.saveExamHistory([{id:'exam1',score:99,paper:{questions:[q]}}],b.id);await app.prepareTransfer();await ShellUserStore.flush()});
  const records=()=>run(async()=>{await app.prepareTransfer();const b=app.buildBackupPayload().banks[app.currentBankId],id=app.getCurrentBank().questions[0].id;
    return [b.notes[id]?.text,b.favorites[id],b.answers[id]?.selected,b.learning.history[id]?.length,b.examHistory?.[0]?.score]});
  await run(async()=>{window.oldBackup=JSON.parse(await app.prepareLanSyncPayloadJson())});
  assert(!await evaluate('JSON.stringify(oldBackup).includes("documentDraft")'));
  const cloud=await run(()=>app.prepareCloudSyncPayload());
  assert(!/documentDraft|速度 5|1\.20 m|v = s\/t/.test(JSON.stringify(cloud)));
  assert.equal(cloud.payload.banks[first.id].examHistory[0].score,99);
  assert(await evaluate('!!app.buildBackupPayload().banks[app.currentBankId].examHistory[0].paper.questions'));
  const history=await records();assert.deepEqual(history,['笔记 #1',true,'B',1,99]);
  await edit();await set('stem','Edited stem');await set('answer','A');await set('text','1.21 m/s');await set('chapter','修订');await set('analysis','Explanation <b>literal</b>');
  await act('next');await act('remove');await act('add');await set('stem','Added');await set('number','88');
  await run(()=>{const el=document.querySelectorAll('#doc-review [name=text]');for(const [i,v]of ['甲','乙'].entries()){el[i].value=v;el[i].dispatchEvent(new Event('input'))}
    const t=document.querySelector('#doc-review [name=type]');t.value='single';t.dispatchEvent(new Event('change'))});
  await set('answer','A');await save(true);assert.equal((await read()).revision,first.revision);
  await save();const updated=await read();assert.equal(updated.questions[0].id,q.id);assert(updated.questions[0].recheckSince);
  assert.equal(updated.questions[0].answer,'A');assert.equal(updated.questions[0].options[0].text,'<p>1.21 m/s</p>');
  assert.equal(updated.questions[0].analysis,'<p>Explanation &lt;b&gt;literal&lt;/b&gt;</p>');
  assert.equal(updated.questions.length,2);assert.notEqual(updated.questions[1].id,z.id);
  assert.deepEqual(await records(),history);assert(await run(()=>ShellImporter.hasRecovery(app.currentBankId)));
  await run(async()=>{const result=await app.receiveTransfer(oldBackup,{mode:'merge',channel:'cloud',silent:true,guard(){}});if(result.storageFailed)throw Error('merge failed')});
  assert.deepEqual(await records(),history);
  await run(()=>ShellImporter.restoreRevision(app.currentBankId).then(()=>true));assert.equal((await read()).revision,first.revision);
  await edit();await act('next');await act('remove');await save();assert.equal((await read()).questions.length,1);
  await edit();await act('next');await act('remove');await save();assert.equal((await read()).questions[1].id,z.id);
  await boot();await wait('app.banks.length===1&&!!app.getCurrentBank()?.questions?.length');assert.deepEqual(await records(),history);
  assert.equal((await read()).documentDraft.original,src);
  await viewport(360,780);
  await openFile('校对.csv','题号,题干,B,A,答案,解析,备注\r\n1,"含逗号,引号""和\n换行",选项乙,选项甲,,说明,待核\r\n1,重复题号,B,A,A,![图](https://example.invalid/x),');
  await shot('mobile');await viewport(320,720);
  await run(()=>app.setTheme('dark'));await delay(400);await shot('narrow-dark');
  await act('save');assert.equal(await evaluate('app.banks.length'),1);
  assert(await evaluate('document.querySelector(".doc-status").textContent.includes("答案")'));
  await set('answer','B');await delay(250);await click('#doc-review .doc-verify input');await act('next');
  await click('#doc-review .doc-verify input');await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length===2');
  const csv=await read();assert.equal(csv.questions[0].answer,'B');assert.deepEqual(csv.questions[0].options.map(o=>o.key),['B','A']);
  assert.equal(csv.documentDraft.rows[0].stem,'含逗号,引号"和\n换行');
  await viewport(1100,820);
  await openFile('literal.tsv','题号\t题干\tA\tB\t答案\t题型\n01\t<img src=https://example.invalid/x onerror=window.DOC_BAD=1>\t<script>window.DOC_BAD=2</script>\t文字\tA\t单选');
  await click('#doc-review .doc-verify input');await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length===3');
  const literal=await read();assert(!literal.questions[0].question.includes('<img'));
  await run(async()=>{const b=app.getCurrentBank();await app.visitBankQuestion(b.id,b.questions[0].id)});
  await delay(300);assert(!await evaluate('window.DOC_BAD'));assert.deepEqual(external,[]);
  await openFile('literal.txt','01. 判断：1 < 2\n题型：判断\nA. 正确\nB. 错误\n答案：A');
  await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length===4');
  assert.equal((await read()).questions[0].type,'judge');
  const questions=[{id:'old42',bianhao:'0042',chapterId:'chapter1',chapterTitle:'章一',type:'single',question:'Old &amp; text',options:[{key:'B',text:'Beta'},{key:'A',text:'Alpha'}],answer:'B',analysis:'why'}];
  await openFile('private.json',JSON.stringify({name:'Private',questions}),5);
  await wait('app.getCurrentBank()?.name==="Private"');
  const before=await read();assert(before.localJson);
  await run(async()=>{const b=app.getCurrentBank();await app.visitBankQuestion(b.id,'old42');app.handleOptionClick('A');
    app.toggleCurrentFavorite();app.saveNoteFromInline('old42','private note',{silent:true,rerender:false});await app.prepareTransfer();await ShellUserStore.flush()});
  const wrong=await records();assert.deepEqual(wrong.slice(0,4),['private note',true,'A',1]);
  await edit('Private');await set('stem','Corrected');await set('answer','A');
  await run(()=>{window.realPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(v,...args){
    if(v?.key?.startsWith?.('@restore/'))throw new DOMException('synthetic abort','QuotaExceededError');
    return realPut.call(this,v,...args)}});
  await save(true); // first verify cancellation, then force a mid-transaction failure
  await act('save');await wait('!!document.querySelector(".revision-preview:not(#doc-review)[open]")');
  await click('.revision-preview:not(#doc-review) footer button:last-child');await wait('!document.querySelector("#doc-review").inert');
  await run(()=>{IDBObjectStore.prototype.put=window.realPut});
  assert.deepEqual((await read()).questions,before.questions);assert.deepEqual(await records(),wrong);
  await save();const after=await read();assert.equal(after.id,before.id);assert.equal(after.questions[0].id,'old42');
  assert.equal(after.questions[0].chapterId,'chapter1');assert.equal(after.questions[0].answer,'A');assert.deepEqual(await records(),wrong);
  await boot();await wait('app.banks.length===5');await edit('Private');await act('close');await wait('!document.querySelector("#doc-review")');
  await openFile('catalog.json',JSON.stringify({stableBankId:'catalog',revision:'one',name:'Catalog',questions}),6);
  await wait('app.getCurrentBank()?.name==="Catalog"');const pub=await read();assert(!pub.localJson);
  await edit('Catalog');await set('stem','Public copy');await act('save');await wait('app.banks.length===7');
  const copy=await read();assert.notEqual(copy.id,pub.id);assert.equal(copy.questions[0].question,'<p>Public copy</p>');
  assert.deepEqual(await evaluate('ShellImporter.loadBankById("rev_catalog").then(b=>b.questions)'),pub.questions);
  await run(()=>app.setTheme('dark'));await viewport(1280,900);await edit('Catalog · 私人副本');await shot('desktop-dark');await act('close');
  await wait('!document.querySelector("#doc-review")');
  for(const [name,number,line,total] of [['paragraph.docx','009',2,8],['sheet.xlsx','003',7,9]]){
    await openFile(name,null);await act('save');await wait('app.banks.length==='+total);
    const bank=await read(),row=bank.documentDraft.rows[0],q=bank.questions[0];
    assert.equal(row.line,line);assert.equal(q.bianhao,number);assert.equal(q.answer,'B');
    assert.deepEqual(q.options.map(o=>o.key),['B','A']);
    assert.equal(row.stem,total===8?'x < 3 m/s':'x, y\n第二行');
    assert.equal(row.analysis,total===8?'λ²':'a²');
    assert.deepEqual(Buffer.from(bank.documentDraft.archive,'base64'),fs.readFileSync(path.join(out,name)));
    assert(!JSON.stringify(await run(()=>app.prepareCloudSyncPayload())).includes(bank.documentDraft.archive));
  }
  await run(()=>{const toast=app.showToast.bind(app);app.showToast=s=>{window.docToast=s;toast(s)}});
  for(const name of ['macro.docx','image.docx','formula.xlsx']){
    await run(()=>{window.docToast=''});await openFile(name,null,-1);await wait('window.docToast.includes("改用纯文本")');
    assert(await run(()=>app.banks.length===9&&!document.querySelector('#doc-review')));
  }
  assert.deepEqual(pageErrors,[]);
  console.log('PASS document input, source, choice order, edits, revision cancel/rollback, restore, history, restart, CSV correction, TSV injection, TXT judge, private JSON wrong answer, transaction abort, public fork, viewports, DOCX/XLSX, reject macro/image/formula');
}).catch(e=>{console.error(e);process.exitCode=1});

