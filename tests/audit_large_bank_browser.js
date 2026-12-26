'use strict';
// 新建临时浏览器配置，只在页内生成题库。
const assert=require('node:assert/strict');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');

withBrowserAudit(path.resolve(__dirname,'../build_temp/large-audit'),async({cdp,evaluate,pageErrors,baseUrl})=>{
  await cdp('Network.enable');
  await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/api/sync/*','*/__api/*']});
  const run=fn=>evaluate('('+fn+')()');
  async function open(){
    await cdp('Page.navigate',{url:baseUrl+'/index.html?t='+Date.now()});
    await delay(300);
    for(let i=0;i<100;i++){
      if(await evaluate('!!(window.app && window.ShellUserStore?.isPreloaded() && !window.__SHELL_BOOTSTRAPPING)'))return;
      await delay(100);
    }
    throw Error('启动失败 '+pageErrors.join('\n'));
  }
  await open();
  const stats=await run(async()=>{
    const questions=Array.from({length:10000},(_,i)=>({
      id:'q'+i,chapterId:'ch'+Math.floor(i/100),sectionId:1+i%5,question:'vessel '+i,
      analysis:i===0?'oldtoken':'',options:['one','two'],answer:'A'
    }));
    const start=performance.now();
    const bytes=new TextEncoder().encode(JSON.stringify({name:'Synthetic big',questions}));
    const bank=await ShellImporter.importAndApply(bytes,'big.json');
    if(!bank)throw ShellImporter.getLastError();
    const search=query=>ShellSearchIndex.search({banks:app.banks,scope:'all',query,limit:80});
    const first=await search('oldtoken');
    const imported=performance.now();
    const patch=await ShellImporter.applyBankPatch({bankId:bank.id,questions:[
      {id:'q0',analysis:'newtoken'},
      {id:'extra',chapterId:'ch0',sectionId:6,question:'vessel extra',options:['one','two'],answer:'A'}
    ]});
    return {ms:[Math.round(imported-start),Math.round(performance.now()-imported)],
      first:first.map(h=>h.qid),added:patch.added,old:(await search('oldtoken')).length};
  });
  assert.deepEqual(stats.first,['q0']);
  assert.equal(stats.added,1);
  assert.equal(stats.old,0);
  await cdp('Page.setWebLifecycleState',{state:'frozen'});
  await cdp('Memory.simulatePressureNotification',{level:'critical'});
  await cdp('Page.setWebLifecycleState',{state:'active'});
  for(const reload of [false,true]){
    if(reload)await open();
    const result=await run(async()=>{
      const bank=app.getCurrentBank();
      const counts=bank.chapters.map(c=>c.sections.map(s=>s.questionCount));
      ShellSearchIndex.clearMemoryCache();
      const search=query=>ShellSearchIndex.search({banks:app.banks,scope:'all',query,limit:80});
      const hits=await search('newtoken');
      const loose=await search('vessel absenttoken');
      app.sheetSearchScope='all';
      app.sheetSearchQuery='vessel absenttoken';
      app.renderSheetSearch();
      const el=app.dom.sheetSearchResults;
      for(let i=0;i<100&&!el.textContent.includes('部分匹配');i++)await new Promise(r=>setTimeout(r,25));
      return {count:counts.length,first:counts[0],rest:counts.slice(1).every(a=>a.length===5&&a.every(n=>n===20)),
        hits:hits.map(h=>h.qid),old:(await search('oldtoken')).length,
        loose:loose.filter(h=>h.partial).length,badges:[...el.querySelectorAll('.sheet-search-bank-badge')]
          .filter(e=>e.textContent==='部分匹配').length};
    });
    assert.deepEqual(result,{count:100,first:[20,20,20,20,20,1],rest:true,hits:['q0'],old:0,loose:80,badges:80});
  }
  assert.deepEqual(pageErrors,[]);
  console.log('PASS 10001 questions, patch, pressure, reload, partial labels. Import/search and patch ms',stats.ms);
}).catch(e=>{console.error(e);process.exitCode=1});
