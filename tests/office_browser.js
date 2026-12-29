'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
const out=path.resolve(__dirname,'../build_temp/office-audit');
withBrowserAudit(out,async({cdp,evaluate,baseUrl,pageErrors,on})=>{
  require('node:child_process').execFileSync('python',[path.join(__dirname,'office_fixtures.py')]);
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
  assert(await run(async()=>!!await caches.match('./shell_importer.js')));
  await cdp('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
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
  const read=()=>run(async()=>{await ShellUserStore.flush();return ShellImporter.loadBankById(app.currentBankId)});
  for(const [name,total] of [['mixed.docx',1],['multi.xlsx',2]]){
    const source=fs.readFileSync(path.join(out,name));
    await viewport(total===1?1440:390,844);
    await openFile(name,null);
    await run(()=>{document.querySelector('#doc-review details').open=true});
    if(total===2)await act('next');
    await wait('document.querySelector("#doc-review pre img")?.naturalWidth===160');
    for(const [width,height,theme] of [[1440,900,'light'],[390,844,'dark'],[390,844,'light'],[1440,900,'dark']]){
      await viewport(width,height);await evaluate('app.setTheme("'+theme+'")');
      await shot(name+'-'+theme+width);
    }
    await act('save');assert.equal(await evaluate('app.banks.length'),total-1);
    for(let i=0;i<3;i++){
      await click('#doc-review .doc-verify input');
      if(i<2)await act('next');
    }
    await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length==='+total);
    const bank=await read(),{archive,rows,images}=bank.documentDraft;
    assert.deepEqual(Buffer.from(archive,'base64'),source);
    assert.deepEqual(fs.readFileSync(path.join(out,name)),source);
    assert.equal(images.length,1);
    const cloud=JSON.stringify(await run(()=>app.prepareCloudSyncPayload()));
    assert(!cloud.includes(archive)&&!cloud.includes(images[0].src));
    assert.deepEqual(rows.map(q=>q.id),bank.questions.map(q=>q.id));
    assert.deepEqual(bank.questions.map(q=>q.answer),total===1?['B','A','B']:['B','A','A']);
    assert.deepEqual(bank.questions[0].options.map(o=>o.key),['B','A']);
    assert(bank.questions[total-1].question.includes(images[0].src));
    if(total===1){
      assert.deepEqual(rows.map(q=>q.number),['1','2','003']);
      assert.deepEqual(rows.map(q=>q.officePosition),['第 1 段','第 5 段','表 1 第 2 行']);
      assert.equal(rows[0].stem,'速度 μm/s ≤ (λ)/(2)【原图1】');
      assert.equal(rows[2].stem,'第一行\n第二行');
    }else{
      assert.deepEqual(rows.map(q=>q.number),['007','008','009']);
      assert.deepEqual(rows.map(q=>q.officePosition),['力学 第 4 行','力学 第 5 行','电学 第 7 行']);
      assert.equal(rows[0].stem,'μm² ≤ 3.00\nλ');
      assert.equal(rows[1].options[1].text,'=1+2');
      assert.equal(rows[1].chapter,'量纲');assert.equal(rows[0].analysis,'符号');
      assert.match(rows[0].source,/答案表 第 3 行/);
    }
  }
  const prior=await read();
  await edit('multi');await act('next');
  await wait('document.querySelector("#doc-review pre img")?.naturalWidth===160');
  await set('analysis','修订解析');await delay(250);await click('#doc-review .doc-verify input');
  await save(true);assert.equal((await read()).revision,prior.revision);
  await save();
  const revised=await read();
  assert.equal(revised.questions[1].analysis,'<p>修订解析</p>');
  assert.equal(revised.questions[1].id,prior.questions[1].id);
  assert.equal(revised.questions[1].question,prior.questions[1].question);
  assert.equal(revised.documentDraft.archive,prior.documentDraft.archive);
  for(const [name,msg] of [['dup','不唯一'],['extra','未匹配'],['merge','合并'],['hidden','隐藏'],['link','外链'],['calculated','公式']]){
    await run(()=>window.docToast='');await openFile(name+'.xlsx',null,-1);
    await wait('window.docToast.includes('+JSON.stringify(msg)+')');
    assert(await run(()=>app.banks.length===2&&!document.querySelector('#doc-review')));
  }
  await openFile('missing.xlsx',null);await act('next');await act('next');
  assert.equal(await evaluate('document.querySelector("#doc-review [name=answer]").value'),'');
  await act('close');await wait('!document.querySelector("#doc-review")');
  assert.equal(await evaluate('app.banks.length'),2);

  // JPEG embed + OMML sSubSup/rad + lowerLetter parenthesized numbering
  const jmSource=fs.readFileSync(path.join(out,'jpeg_math.docx'));
  await viewport(1200,850);
  await openFile('jpeg_math.docx',null);
  await run(()=>{document.querySelector('#doc-review details').open=true});
  await wait('document.querySelector("#doc-review pre img")?.naturalWidth===160');
  await click('#doc-review .doc-verify input');
  await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length===3');
  const jmBank=await read();
  assert.deepEqual(Buffer.from(jmBank.documentDraft.archive,'base64'),jmSource);
  assert.equal(jmBank.documentDraft.images.length,1);
  assert.match(jmBank.documentDraft.images[0].src,/^data:image\/jpeg;base64,/);
  assert.equal(jmBank.documentDraft.rows[0].number,'1');
  assert.equal(jmBank.documentDraft.rows[0].stem,'函数 (x)_(i)^(2)+√(a+b)=root(3,y)【原图1】\n(a) 附注子项');
  assert(jmBank.documentDraft.original.includes('(1) 函数')&&jmBank.documentDraft.original.includes('(a) 附注子项'));
  assert(jmBank.questions[0].question.includes('data:image/jpeg;base64,'));
  const jmCloud=JSON.stringify(await run(()=>app.prepareCloudSyncPayload()));
  assert(!jmCloud.includes(jmBank.documentDraft.archive)&&!jmCloud.includes(jmBank.documentDraft.images[0].src));

  // Corrupt & oversized JPEG must reject cleanly without adding banks
  for(const [name,msg] of [['bad_jpeg.docx','JPEG'],['huge_jpeg.docx','像素']]){
    await run(()=>window.docToast='');await openFile(name,null,-1);
    await wait('window.docToast.includes('+JSON.stringify(msg)+')');
    assert(await run(()=>app.banks.length===3&&!document.querySelector('#doc-review')));
  }

  assert.deepEqual(external,[]);assert.deepEqual(pageErrors,[]);
  console.log('PASS offline Office, original bytes, positions, PNG+JPEG images, formulas (f/sSubSup/rad), numbering, keys, errors, cancel, cloud, 4 layouts');
}).catch(e=>{console.error(e);process.exitCode=1});
