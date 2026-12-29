'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
const out=path.resolve(__dirname,'../build_temp/large-document');
withBrowserAudit(out,async({cdp,evaluate,baseUrl,pageErrors,on})=>{
  require('node:child_process').execFileSync('python',[path.join(__dirname,'large_document_fixtures.py')]);
  const external=[];on('Network.requestWillBeSent',({request})=>{if(request.url.includes('example.invalid'))external.push(request.url)});
  const run=fn=>evaluate('('+fn+')()');
  const click=sel=>evaluate('document.querySelector('+JSON.stringify(sel)+').click();true');
  const act=name=>click('#doc-review [data-act='+name+']');
  const set=(name,text)=>evaluate('(()=>{const el=document.querySelector("#doc-review [name='+name+']");el.value='+JSON.stringify(text)+';el.dispatchEvent(new Event("input",{bubbles:true}));return true})()');
  const wait=async check=>{for(let i=0;i<400;i++){if(await evaluate(check))return;if(await evaluate('!!window.toast && !document.querySelector("dialog[open]") && !app.banks.length'))throw Error(await evaluate('window.toast'));await delay(50)}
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
    await run(()=>{window.begin=performance.now();window.toast=''});await cdp('DOM.setFileInputFiles',{nodeId,files:[file]});if(count===-1)return;if(count)return wait('app.banks.length==='+count+'&&!window.__SHELL_BOOTSTRAPPING');await wait('!!document.querySelector("#doc-review[open]")');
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
  await viewport(320,720);await boot();
  await run(()=>{app.showToast=s=>window.toast=s;app.setTheme('dark')});
  const persist=process.env.LARGE_PERSIST;
  if(persist)assert(['csv','docx','xlsx','pdf'].includes(persist));
  if(!persist){
    await openFile('pump.txt',null,-1);
    await wait('!!document.querySelector("#doc-reading")');
    await click('#doc-reading button');await delay(400);
    assert(await run(()=>!app.banks.length&&!document.querySelector('#doc-review')&&toast.includes('取消')));
    await run(()=>{
      // Review creation follows parsing. Measure separately from the first visible dialog.
      const create=document.createElement.bind(document);
      document.createElement=function(tag,...rest){
        if(tag==='dialog')window.parsed=Math.round(performance.now()-window.begin);
        return create(tag,...rest);
      };
    });
    await openFile('bad.csv',fs.readFileSync(path.join(out,'pump.csv'),'utf8')+'"unfinished',-1);
    await wait('window.toast.includes("引号")');
    assert(await run(()=>!app.banks.length&&!document.querySelector('#doc-review')));
  }
  for(const ext of persist?[persist]:['xlsx','docx','pdf','csv','txt']){
    const name='pump.'+ext;
    await openFile(name,null);
    const stats=await run(()=>{
      const list=document.querySelector('#doc-review nav select');
      const ms=Math.round(performance.now()-begin);
      function jump(i){
        list.value=i;list.dispatchEvent(new Event('change'));
      }
      const t=performance.now();jump(2752);jump(2786);
      return [window.parsed,ms,document.querySelector('#doc-review h3').textContent,list.length,Math.round(performance.now()-t),
        document.querySelector('#doc-review summary').textContent,document.querySelector('.doc-status').textContent];
    });
    console.log(name,fs.statSync(path.join(out,name)).size,stats,Math.round((await cdp('Runtime.getHeapUsage')).usedSize/1048576));
    assert.match(stats[2],/2787 \/ 2787/);assert(stats[3]<130);
    assert.deepEqual(await run(()=>['number','stem','answer','analysis'].map(n=>document.querySelector('#doc-review [name='+n+']').value)),
      ['2787','辅机试验第2787组，选择运行参数。','D,B','核对记录与单位。'.repeat(ext==='pdf'?1:14)]);
    assert.deepEqual(await run(()=>Array.from(document.querySelectorAll('#doc-review [name=key]'),el=>el.value)),[...'BADC']);
    if(ext==='pdf'){
      await shot('pdf-dark');
      await run(()=>{window.confirm=message=>message.includes('放弃本次未保存')});
      await click('#doc-review .doc-verify input');
      assert.match(await evaluate('document.querySelector("#doc-review [data-act=pending]").textContent'),/2786/);
      await act('pending');
      assert.equal(await evaluate('document.querySelector("#doc-review [name=number]").value'),'1');
    }
    if(persist){
      for(let batch=0;batch<44;batch++){
        if(await evaluate('document.querySelector("#doc-review [data-act=pending]").disabled'))break;
        await run(()=>{
          const d=document.querySelector('#doc-review');
          for(let n=0;n<64;n++){
            const pending=d.querySelector('[data-act=pending]');
            if(pending.disabled)break;
            pending.click();
            const box=d.querySelector('.doc-verify input');
            if(box.checked)throw Error('stalled '+n);
            box.click();
          }
        });
      }
      await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length===1');
      break;
    }
    if(ext!=='txt'){
      await act('close');await wait('!document.querySelector("#doc-review")');continue;
    }
    await run(()=>app.setTheme('light'));await shot('txt-light');
    await act('all');
    assert.equal(await run(()=>{
      const sel=document.querySelector('#doc-review details select'),pre=document.querySelector('#doc-review pre');
      let all='';
      for(let i=0;i<sel.length;i++){sel.selectedIndex=i;sel.dispatchEvent(new Event('change'));all+=pre.textContent;}
      return all;
    }),fs.readFileSync(path.join(out,name),'utf8'));
    await act('all');
    await set('stem','辅机试验第1组，选择运行参数。');
    await wait('!document.querySelector("#doc-review [data-act=pending]").disabled');
    await act('pending');
    assert.equal(await evaluate('document.querySelector("#doc-review [name=number]").value'),'1');
    assert.match(await evaluate('document.querySelector(".doc-status").textContent'),/重复/);
    await act('pending');
    await set('stem','辅机试验第2787组，选择运行参数。');
    const t=Date.now();await act('save');await wait('!document.querySelector("#doc-review")&&app.banks.length===1');
    console.log('save',Date.now()-t);
  }
  const check=()=>run(async()=>{
    const b=await ShellImporter.loadBankById(app.currentBankId);
    const rows=b.documentDraft.rows,ext=b.documentDraft.file.split('.').pop();
    return [rows.length,b.questions.length,new Set(rows.map(q=>q.id)).size,rows.at(-1).id,
      b.questions.findIndex((q,i)=>q.id!==rows[i].id||q.bianhao!==String(i+1)||q.question!=='<p>辅机试验第'+(i+1)+'组，选择运行参数。</p>'||
      q.analysis!=='<p>'+'核对记录与单位。'.repeat(ext==='pdf'?1:14)+'</p>'||q.answer.join()!=='D,B'||q.options.map(o=>o.key).join('')!=='BADC'||
      q.options.map(o=>o.text).join('')!=='<p>压力</p><p>温度</p><p>流量</p><p>转速</p>'||rows[i].line!==(['csv','xlsx'].includes(ext)?2+i:1+i*8)||
      ext==='pdf'&&rows[i].pdfPosition!=='第 '+(1+Math.floor(i/7))+' 页 '+(1+i%7*8)+' 行')];
  });
  const baseline=await check();console.log(baseline);assert.deepEqual(baseline.slice(0,3),[2787,2787,2787]);assert.equal(baseline[4],-1);
  await boot();await wait('!!app.getCurrentBank()?.questions?.length');assert.deepEqual(await check(),baseline);
  if(persist){
    const original=await run(async()=>{
      const d=(await ShellImporter.loadBankById(app.currentBankId)).documentDraft;
      return d.archive||btoa(unescape(encodeURIComponent(d.original)));
    });
    assert(Buffer.from(original,'base64').equals(fs.readFileSync(path.join(out,'pump.'+persist))));
    assert.deepEqual(pageErrors,[]);console.log('PASS',persist);return;
  }
  await edit();await act('remove');await save(true);assert.deepEqual(await check(),baseline);
  await save();assert.equal((await check())[1],2786);
  await edit();await act('remove');await save();assert.deepEqual(await check(),baseline);
  await edit();await set('stem','校订');await save();
  assert.equal(await run(async()=> (await ShellImporter.loadBankById(app.currentBankId)).questions[0].question),'<p>校订</p>');
  assert.deepEqual(pageErrors,[]);console.log('PASS');
}).catch(e=>{console.error(e);process.exitCode=1});
