'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
const {practiceBank}=require('./fixtures/practice');
const {mock,legacySources}=require('./account_sync_browser');
const legacy=process.argv.includes('--legacy');
const pg=process.env.QS_PARTS_LOCAL && JSON.parse(process.env.QS_PARTS_LOCAL);
if(pg)assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(pg.url));
function forwardLocal({url,token,sub}){
  const authMock=window.fetch;
  let seeded=false;
  window.fetch=async(input,options={})=>{
    if(!String(input).includes('.supabase.co/rest/v1/'))return authMock(input,options);
    if(__B.offline)throw new TypeError('synthetic offline');
    const target=new URL(input),path=target.pathname;
    const headers={'Content-Type':'application/json',Authorization:'Bearer '+token,Prefer:'return=representation'};
    if(!seeded){
      seeded=true;
      const seed=await authMock(url+'/study_records?select=revision',{method:'POST',headers,body:JSON.stringify({...__B.row,user_id:sub})});
      if(!seed.ok)throw Error('Seed failed '+seed.status);
    }
    const res=await authMock(url+path.slice('/rest/v1'.length)+target.search,{method:options.method,headers,body:options.body});
    __B.log.push({path,method:options.method,up:new TextEncoder().encode(options.body||'').length,down:(await res.clone().arrayBuffer()).byteLength,status:res.status});
    return res;
  };
}
const out=path.resolve(__dirname,'../build_temp/account-sync-audit');
withBrowserAudit(path.join(out,legacy?'large-browser-legacy':'large-browser'),async({cdp,evaluate,baseUrl,pageErrors})=>{
  // Keep CDP from duplicating multi-MiB request bodies in debugging events.
  await cdp('Network.enable',{maxPostDataSize:1});await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/dictionary.js','*/api/sync/*','*/__api/*']});await cdp('Network.setBypassServiceWorker',{bypass:true});
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:pg?'('+String(mock).replace('00000000-0000-4000-8000-000000000001',pg.sub)+')(null);('+forwardLocal+')('+JSON.stringify(pg)+')':'('+mock+')(null)'});
  const run=fn=>evaluate('('+fn+')()').catch(e=>{throw Error(String(fn).slice(0,90)+' '+e.message)});
  async function wait(check,label){for(let i=0;i<700;i++){if(await evaluate(check).catch(e=>{throw Error(label+' '+e.message)}))return;await delay(50)}throw Error(label+' '+await evaluate('document.querySelector("#qs-account [role=status]")?.textContent'))}
  async function boot(){await cdp('Page.navigate',{url:baseUrl+'/index.html'});await wait('!!(window.app&&ShellUserStore?.isPreloaded()&&!window.__SHELL_BOOTSTRAPPING)','boot');await run(()=>{window.dismissNoticeScreen?.();window.finishOnboarding?.()})}
  await boot();
  for(let b=0;b<2;b++){
    const bank={...practiceBank('b'+b,3006,'plain'),name:'synthetic bank '+b,stableBankId:'synthetic-'+b,revision:'r1'};
    await evaluate('(async()=>{const bank=await ShellImporter.importAndApply(new TextEncoder().encode('+JSON.stringify(JSON.stringify(bank))+'),"synthetic-'+b+'.json");if(!bank)throw Error(ShellImporter.getLastError());return bank.id})()');
  }
  const prepared=await run(async()=>{
    await app.prepareTransfer();const payload=await (await fetch('/build_temp/account-sync-audit/fixture-payload.json')).json();
    for(const record of Object.values(payload.banks)){const bank=app.banks.find(b=>b.stableBankId===record.stableBankId);for(const field of ['revision','contentStamp','mappingStamp'])record[field]=bank[field];}
    const remap=app.buildBackupBankRemap(payload).remap;app.applyBackupBankRemap(payload,remap);app.inspectTransfer(payload);
    __B.row={revision:'00000000-0000-4000-8000-000000000010',payload};
    const f=document.querySelector('#qs-account [data-account-credentials]');f.elements.email.value='synthetic@example.invalid';f.elements.password.value='synthetic-password';
    window.__restoreStarted=performance.now();f.requestSubmit(f.querySelector('[value=password]'));
    return Object.keys(remap).length;
  });assert.equal(prepared,2);
  await wait('__B.log.some(x=>x.path.includes("/study_records")&&x.down>1000000) && document.querySelector("#qs-account [role=status]").textContent.startsWith("同步完成")','large restore');
  const restored=await run(async()=>{
    await ShellUserStore.flush();const p=app.buildBackupPayload();
    return {ms:performance.now()-__restoreStarted,answers:Object.values(p.banks).reduce((n,b)=>n+Object.keys(b.answers).length,0),attempts:Object.values(p.banks).reduce((n,b)=>n+Object.values(b.learning.history).reduce((m,list)=>m+list.length,0),0),notes:Object.values(p.banks).reduce((n,b)=>n+Object.keys(b.notes).length,0),fsrs:Object.values(p.banks).reduce((n,b)=>n+Object.keys(b.fsrs).length,0),exams:Object.values(p.banks).reduce((n,b)=>n+b.examHistory.length,0),vocab:Object.values(p.vocabByBank).reduce((n,list)=>n+list.length,0),contexts:Object.values(p.vocabByBank).reduce((n,list)=>n+list.filter(w=>w.contexts?.[0]?.sentence).length,0),log:__B.log};
  });
  assert.deepEqual([restored.answers,restored.attempts,restored.notes,restored.fsrs,restored.exams,restored.vocab,restored.contexts],[6000,18000,600,6000,20,2000,2000]);
  await run(async()=>{await app.visitBankQuestion(app.banks[0].id,'q3000');app.handleOptionClick('A');await app.prepareTransfer();__B.log=[];document.querySelector('#qs-account [data-account-session] button').click()});
  await wait('__B.log.some(x=>x.method==="PATCH" || x.path.includes("/rpc/")) && !document.querySelector("#qs-account [data-account-session] button").disabled','first post-legacy practice');
  const transition=await evaluate('__B.log');
  await run(async()=>{await app.visitBankQuestion(app.banks[0].id,'q3005');app.handleOptionClick('A');await app.prepareTransfer();__B.log=[];document.querySelector('#qs-account [data-account-session] button').click()});
  await wait('__B.log.some(x=>'+(legacy?'x.method==="PATCH"':'x.path.includes("/rpc/")')+') && !document.querySelector("#qs-account [data-account-session] button").disabled','warm practice');
  const warm=await evaluate('__B.log');if(legacy)assert(warm.some(x=>x.method==='PATCH'&&x.up>9000000));else assert(warm.filter(x=>x.method==='POST').every(x=>x.up<10000));
  await run(async()=>{await app.prepareTransfer();await ShellUserStore.flush()});
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:'window.__B.offline=true;'});await boot();
  const restart=await run(async()=>{await app.prepareTransfer();const p=app.buildBackupPayload();return {answers:Object.values(p.banks).reduce((n,b)=>n+Object.keys(b.answers).length,0),attempts:Object.values(p.banks).reduce((n,b)=>n+Object.values(b.learning.history).reduce((m,l)=>m+l.length,0),0),notes:Object.values(p.banks).reduce((n,b)=>n+Object.keys(b.notes).length,0),exams:Object.values(p.banks).reduce((n,b)=>n+b.examHistory.length,0),vocab:Object.values(p.vocabByBank).reduce((n,l)=>n+l.length,0)}});
  assert.deepEqual(restart,{answers:6002,attempts:18002,notes:600,exams:20,vocab:2000});assert.deepEqual(pageErrors,[]);
  const report={restored,transition,warm,restart,pageErrors,scope:pg?'Real Edge, local PostgREST/PG17, synthetic Auth': 'Real Edge page, IndexedDB and account buttons; synthetic mocked REST, not a Supabase/PostgreSQL or physical-device test. Restart served local shell while mock cloud stayed offline.'};fs.writeFileSync(path.join(out,pg?'large-browser-pg.json':legacy?'large-browser-legacy.json':'large-browser.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
},legacy?legacySources():new Map()).catch(e=>{console.error(e);process.exitCode=1});
