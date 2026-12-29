'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
const out=path.resolve(__dirname,'../build_temp/format-audit');
withBrowserAudit(out,async({cdp,evaluate,baseUrl,pageErrors,on})=>{
  require('node:child_process').execFileSync('python',[path.join(__dirname,'format_fixtures.py')]);
  on('Runtime.consoleAPICalled',e=>console.log(e.args.map(a=>a.value).join(' ').slice(0,180)));const external=[];on('Network.requestWillBeSent',({request})=>{if(request.url.includes('example.invalid'))external.push(request.url)});
  const run=fn=>evaluate('('+fn+')()');
  const click=sel=>evaluate('document.querySelector('+JSON.stringify(sel)+').click();true');
  const act=name=>click('#doc-review [data-act='+name+']');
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

  await viewport(320,720);await boot();await run(()=>app.setTheme('light'));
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
  const files=['page.html','alt.htm','text.rtf','notes.odt','book.ods','slides.pptx','paper.aiken'];
  for(const [i,name] of files.entries()){
    console.log('open',name);
    const aiken=name.endsWith('aiken');
    await openFile(name,null);
    const fields=await run(()=>['number','stem','answer','analysis'].map(n=>document.querySelector('#doc-review [name='+n+']').value));
    assert.deepEqual(fields,['007','速度 μm² & λ','B',aiken?'':'x=1+2']);
    assert.deepEqual(await run(()=>Array.from(document.querySelectorAll('#doc-review [name=key]'),e=>e.value)),['B','A']);
    assert.match(await evaluate('document.querySelector("#doc-review summary").textContent'),/第 [12] 行/);
    if(i===0||i===5){
      for(const theme of ['dark','light']){
        await evaluate('app.setTheme("'+theme+'")');await shot(name+'-'+theme);
      }
    }
    await act('save');assert.equal(await evaluate('app.banks.length'),i);
    await click('#doc-review .doc-verify input');
    if(aiken){await act('next');await click('#doc-review .doc-verify input');}
    await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length==='+(i+1));
    const bank=await read(),{archive,rows,original}=bank.documentDraft,q=bank.questions[0];
    assert.deepEqual(archive?Buffer.from(archive,'base64'):Buffer.from(original),fs.readFileSync(path.join(out,name)));
    assert.deepEqual(rows.map(q=>q.id),bank.questions.map(q=>q.id));
    assert.equal(q.bianhao,'007');assert.deepEqual(q.answer,'B');
    assert.equal(q.question,'<p>速度 μm² &amp; λ</p>');
    assert.deepEqual(q.options.map(o=>[o.key,o.text]),[['B','<p>3.00</p>'],['A','<p>4</p>']]);
    assert.equal(q.analysis,aiken?'<p></p>':'<p>x=1+2</p>');
    assert(rows[0].source.includes('速度 μm² & λ'));
    if(aiken){assert.equal(rows[1].number,'');assert.deepEqual(bank.questions[1].answer,'A');}
    if(i===0){
      await edit();
      assert.equal(await evaluate('document.querySelector("#doc-review [name=number]").value'),'007');
      await run(()=>{
        const field=document.querySelector('#doc-review [name=analysis]');
        field.value='校订';field.dispatchEvent(new Event('input',{bubbles:true}));
      });
      await wait('!document.querySelector("#doc-review .doc-verify input").checked');
      await click('#doc-review .doc-verify input');
      await save(true);
      assert.deepEqual((await read()).questions[0],q);
      await save();
      const revised=await read();
      assert.equal(revised.questions[0].id,q.id);
      assert.equal(revised.questions[0].analysis,'<p>校订</p>');
      assert.equal(revised.documentDraft.archive,archive);
      assert.equal(revised.documentDraft.rows[0].source,rows[0].source);
      console.log('PASS offline HTML edit, cancel, stable ID and original');
    }
    if(archive)assert(!JSON.stringify(await run(()=>app.prepareCloudSyncPayload())).includes(archive));
    console.log('PASS',name,rows[0].officePosition||rows[0].line);
  }
  for(const [file,expected] of [['formula.html','x^(2) + y_(1)'],['gbk.rtf','速度']]){
    await openFile(file,null);
    assert.equal(await evaluate('document.querySelector("#doc-review [name=stem]").value'),expected);
    await act('close');await wait('!document.querySelector("#doc-review")');
  }
  await openFile('missing.aiken',null);
  assert.equal(await evaluate('document.querySelector("#doc-review [name=answer]").value'),'');
  await act('close');await wait('!document.querySelector("#doc-review")');
  for(const name of ['bad.html','link.htm','field.rtf','entity.odt','macro.odt','limit.odt','calc.ods','layout.pptx','old.doc','old.xls','old.ppt','old.wps','old.et']){
    await run(()=>{window.docToast=''});
    await openFile(name,null,-1);
    await wait('!!window.docToast&&!document.querySelector("#doc-reading")');
    console.log(name,await evaluate('window.docToast'));
    assert.equal(await evaluate('app.banks.length'),files.length);
    assert(await run(()=>!document.querySelector('#doc-review')&&!window.MARK));
  }
  const text='007. 中文𠀀\r\nA. 甲\r\nB. 乙\r\n答案：B';
  const csv='题号,题干,A,B,答案\r\n007,中文𠀀,甲,乙,B';
  for(const [name,body,enc] of [['bom.txt',text,'utf8'],['le.md',text,'le'],['be.csv',csv,'be'],['le.tsv',csv.replaceAll(',','\t'),'le']]){
    const original='\uFEFF'+body,raw=Buffer.from(original,enc==='utf8'?enc:'utf16le');
    if(enc==='be')raw.swap16();
    await openFile(name,raw);
    assert.equal(await evaluate('document.querySelector("#doc-review [name=stem]").value'),'中文𠀀');
    await click('#doc-review .doc-verify input');
    await act('save');await wait('!document.querySelector("#doc-review")');
    const {documentDraft:d,questions}=await read();
    assert.equal(d.original,original);
    assert.deepEqual(d.archive?Buffer.from(d.archive,'base64'):Buffer.from(d.original),raw);
    assert.equal(d.rows[0].id,questions[0].id);
    assert.equal(questions[0].answer,'B');
    console.log('saved',name);
  }
  const count=await evaluate('app.banks.length');
  const chooseEnc=val=>click('#doc-encoding input[value='+val+']');
  const gbkTxtRaw=Buffer.from('2320b5dad2bbd5c20d0a3030372e20cbd9b6c8d3ebd7e8c1a6a3bf0d0a422e20d2d2d1a1cfee0d0a412e20bcd7d1a1cfee0d0ab4f0b0b8a3ba420d0abde2cef6a3bab1a3b3d6d4add1f90d0a','hex');
  const gbkCsvRaw=Buffer.from('cce2bac52ccce2b8c92c422c412cb4f0b0b82cbde2cef62cd5c2bdda0d0a3030372c22baacb6babac52cd2fdbac52222bacd0d0abbbbd0d0222cd2d22cbcd72c422ccbb5c3f72cb5dad2bbd5c20d0a','hex');
  const gb18MdRaw=Buffer.from('2320c0a9d5b9d7d60d0a3030382e20d6d0cec495328236b2e2cad40d0a422e20d2d20d0a412e20bcd70d0ab4f0b0b8a3ba420d0a','hex');
  const gb18TsvRaw=Buffer.from('cce2bac509cce2b8c90942094109b4f0b0b80d0a30303809d6d0cec495328236b2e2cad409d2d209bcd709420d0a','hex');
  async function shotEnc(name){
    await delay(200);fs.writeFileSync(path.join(out,name+'.png'),Buffer.from((await cdp('Page.captureScreenshot')).data,'base64'));
    assert(await run(()=>{const d=document.querySelector('#doc-encoding');const p=d.querySelector('.doc-encoding-preview');return d.scrollWidth<=d.clientWidth+2&&(!p||p.hidden||p.scrollWidth<=p.clientWidth+2)}));
  }
  async function openEnc(name,raw){
    await run(()=>{window.docToast=''});
    await openFile(name,raw,-1);
    await wait('!!document.querySelector("#doc-encoding[open]")');
  }
  // 1) 取消不写入，且默认不预选编码、确认按钮禁用
  await openEnc('gbk-cancel.txt',gbkTxtRaw);
  assert.equal(await evaluate('document.querySelector("#doc-encoding [data-act=confirm]").disabled'),true);
  assert.equal(await evaluate('document.querySelector("#doc-encoding input:checked")'),null);
  await click('#doc-encoding [data-act=cancel]');
  await wait('!document.querySelector("#doc-encoding")&&!document.querySelector("#doc-review")');
  assert.equal(await evaluate('app.banks.length'),count);
  console.log('PASS GBK cancel writes nothing');
  // 2) GBK TXT 预览（320x720 深浅双主题截图）、确认、保存、云同步隔离与离线再编辑
  await viewport(320,720);
  await openEnc('gbk-legacy.txt',gbkTxtRaw);
  await chooseEnc('gbk');
  await wait('!document.querySelector("#doc-encoding [data-act=confirm]").disabled');
  assert(await run(()=>document.querySelector('#doc-encoding .doc-encoding-items').textContent.includes('速度与阻力')&&document.querySelector('#doc-encoding .doc-encoding-items').textContent.includes('B')));
  for(const theme of ['dark','light']){
    await evaluate('app.setTheme("'+theme+'")');await shotEnc('gbk-encoding-'+theme);
  }
  await click('#doc-encoding [data-act=confirm]');
  await wait('!!document.querySelector("#doc-review[open]")');
  assert.match(await evaluate('document.querySelector("#doc-review summary").textContent'),/GBK/);
  assert.deepEqual(await run(()=>['number','stem','answer','analysis'].map(n=>document.querySelector('#doc-review [name='+n+']').value)),['007','速度与阻力？','B','保持原样']);
  await click('#doc-review .doc-verify input');
  await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length==='+(count+1));
  const gbkBank=await read(),gbkQ=gbkBank.questions[0];
  assert.equal(gbkBank.documentDraft.encoding,'gbk');
  assert.equal(gbkBank.documentDraft.location,'GBK 原文');
  assert.deepEqual(Buffer.from(gbkBank.documentDraft.archive,'base64'),gbkTxtRaw);
  assert(!JSON.stringify(await run(()=>app.prepareCloudSyncPayload())).includes(gbkBank.documentDraft.archive));
  await edit('gbk-legacy');
  await run(()=>{
    const field=document.querySelector('#doc-review [name=analysis]');
    field.value='GBK 校订';field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await wait('!document.querySelector("#doc-review .doc-verify input").checked');
  await click('#doc-review .doc-verify input');
  await save();
  const gbkRevised=await read();
  assert.equal(gbkRevised.questions[0].id,gbkQ.id);
  assert.equal(gbkRevised.questions[0].analysis,'<p>GBK 校订</p>');
  assert.equal(gbkRevised.documentDraft.encoding,'gbk');
  assert.equal(gbkRevised.documentDraft.archive,gbkBank.documentDraft.archive);
  console.log('PASS GBK TXT preview, save, cloud isolation, re-edit');
  // 3) GBK CSV 预览、确认与逐字节原件保留
  await openEnc('gbk-table.csv',gbkCsvRaw);
  await chooseEnc('gbk');
  await wait('!document.querySelector("#doc-encoding [data-act=confirm]").disabled');
  assert(await run(()=>document.querySelector('#doc-encoding .doc-encoding-items').textContent.includes('含逗号,引号"')));
  await click('#doc-encoding [data-act=confirm]');
  await wait('!!document.querySelector("#doc-review[open]")');
  await click('#doc-review .doc-verify input');
  await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length==='+(count+2));
  const gbkCsvBank=await read();
  assert.equal(gbkCsvBank.documentDraft.encoding,'gbk');
  assert.deepEqual(Buffer.from(gbkCsvBank.documentDraft.archive,'base64'),gbkCsvRaw);
  assert.equal(gbkCsvBank.questions[0].question,'<p>含逗号,引号"和<br>换行</p>');
  console.log('PASS GBK CSV');
  // 4) GB18030 MD：先选 GBK 拒绝四字节序列，再改选 GB18030 成功入库
  await openEnc('gb18-ext.md',gb18MdRaw);
  await chooseEnc('gbk');
  await wait('document.querySelector("#doc-encoding .doc-status").classList.contains("doc-alert")');
  assert((await evaluate('document.querySelector("#doc-encoding .doc-status").textContent')).includes('GB18030'));
  assert.equal(await evaluate('document.querySelector("#doc-encoding [data-act=confirm]").disabled'),true);
  await chooseEnc('gb18030');
  await wait('!document.querySelector("#doc-encoding [data-act=confirm]").disabled');
  assert(await run(()=>document.querySelector('#doc-encoding .doc-encoding-items').textContent.includes('中文𠀀测试')));
  await click('#doc-encoding [data-act=confirm]');
  await wait('!!document.querySelector("#doc-review[open]")');
  assert.match(await evaluate('document.querySelector("#doc-review summary").textContent'),/GB18030/);
  await click('#doc-review .doc-verify input');
  await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length==='+(count+3));
  const gb18Bank=await read();
  assert.equal(gb18Bank.documentDraft.encoding,'gb18030');
  assert.deepEqual(Buffer.from(gb18Bank.documentDraft.archive,'base64'),gb18MdRaw);
  assert.equal(gb18Bank.questions[0].question,'<p>中文𠀀测试</p>');
  console.log('PASS GB18030 MD rejected as GBK then saved');
  // 5) GB18030 TSV 入库
  await openEnc('gb18-table.tsv',gb18TsvRaw);
  await chooseEnc('gb18030');
  await wait('!document.querySelector("#doc-encoding [data-act=confirm]").disabled');
  await click('#doc-encoding [data-act=confirm]');
  await wait('!!document.querySelector("#doc-review[open]")');
  await click('#doc-review .doc-verify input');
  await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length==='+(count+4));
  const gb18TsvBank=await read();
  assert.equal(gb18TsvBank.documentDraft.encoding,'gb18030');
  assert.deepEqual(Buffer.from(gb18TsvBank.documentDraft.archive,'base64'),gb18TsvRaw);
  console.log('PASS GB18030 TSV');
  const afterEncCount=await evaluate('app.banks.length');
  // 6) 损坏 UTF-16 仍直接报错，不弹 #doc-encoding
  for(const [hex,msg] of [['fffe41','UTF-16'],['feffd800','UTF-16']]){
    await run(()=>{window.docToast=''});
    await openFile(hex+'.txt',Buffer.from(hex,'hex'),-1);
    await wait('!!window.docToast&&!document.querySelector("#doc-reading")');
    assert((await evaluate('window.docToast')).includes(msg));
    assert(await run(()=>!document.querySelector('#doc-review')&&!document.querySelector('#doc-encoding')));
    assert.equal(await evaluate('app.banks.length'),afterEncCount);
  }
  // 7) ff00 弹出编码选择器，选 GBK/GB18030 均标红禁用，取消不入库
  await openEnc('ff00.txt',Buffer.from('ff00','hex'));
  for(const enc of ['gbk','gb18030']){
    await chooseEnc(enc);
    await wait('document.querySelector("#doc-encoding .doc-status").classList.contains("doc-alert")');
    assert.equal(await evaluate('document.querySelector("#doc-encoding [data-act=confirm]").disabled'),true);
  }
  await click('#doc-encoding [data-act=cancel]');
  await wait('!document.querySelector("#doc-encoding")');
  assert.equal(await evaluate('app.banks.length'),afterEncCount);
  // 8) 单字 cce2（题）选 GBK 可在原文预览看到「题」，取消不入库
  await openEnc('cce2.txt',Buffer.from('cce2','hex'));
  await chooseEnc('gbk');
  await wait('!document.querySelector("#doc-encoding [data-act=confirm]").disabled');
  assert.equal(await evaluate('document.querySelector("#doc-encoding pre").textContent'),'题');
  await click('#doc-encoding [data-act=cancel]');
  await wait('!document.querySelector("#doc-encoding")');
  assert.equal(await evaluate('app.banks.length'),afterEncCount);
  console.log('PASS boundary checks');
  assert.deepEqual(external,[]);assert.deepEqual(pageErrors,[]);console.log('PASS offline');
}).catch(e=>{console.error(e);process.exitCode=1});
