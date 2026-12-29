'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowserAudit}=require('./browser_audit_session');
const {mock}=require('./account_sync_browser');
const phase=process.argv.includes('--before')?'before':'after';
const root=path.resolve(__dirname,'../work/bug-audit/login-ui-20261229'),out=path.join(root,'screenshots',phase);
withBrowserAudit(path.resolve(__dirname,'../build_temp/account-ui-'+phase),async({cdp,evaluate,pageErrors,baseUrl})=>{
  fs.mkdirSync(out,{recursive:true});const run=fn=>evaluate('('+fn+')()');
  await cdp('Network.enable');await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/dictionary.js','*/api/sync/*','*/__api/*']});await cdp('Network.setBypassServiceWorker',{bypass:true});
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:'('+mock+')(null);'});
  await cdp('Page.navigate',{url:baseUrl+'/index.html'});
  async function wait(check,label){for(let i=0;i<150;i++){if(await evaluate(check))return;await delay(50)}throw Error(label)}
  await wait('!!(window.app&&window.AbyssUI&&ShellUserStore?.isPreloaded()&&!window.__SHELL_BOOTSTRAPPING)','boot');
  await run(()=>{window.dismissNoticeScreen?.();window.finishOnboarding?.();AbyssUI.openHome();});await delay(500);
  const click=async selector=>{
    const p=await evaluate('(()=>{const el=document.querySelector('+JSON.stringify(selector)+');if(!el)throw Error("missing entry");el.scrollIntoView({block:"center"});const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p});
  };
  const shot=async name=>{const {data}=await cdp('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(data,'base64'))};
  const matrix=[];
  for(const width of [1440,390])for(const theme of ['light','dark']){
    await cdp('Emulation.setDeviceMetricsOverride',{width,height:width===390?844:900,deviceScaleFactor:1,mobile:width===390});
    await evaluate('app.setTheme('+JSON.stringify(theme)+');app.setUiEdition("spatial");AbyssUI.openHome();true');
    await run(()=>app.closeLanSyncModal());await delay(200);await shot(width+'-'+theme+'-home');
    await click('[data-open-account]');await delay(300);
    const geometry=await run(()=>{const box=document.getElementById('qs-account');return {open:box.open,modal:document.getElementById('lan-sync-modal').className,overflow:document.documentElement.scrollWidth-innerWidth,card:{width:box.getBoundingClientRect().width,height:box.getBoundingClientRect().height,top:box.getBoundingClientRect().top},scrollTop:document.querySelector('.lan-sync-full-body').scrollTop,inputs:[...box.querySelectorAll('input')].map(e=>({name:e.name,label:e.getAttribute('aria-label')||[...e.labels||[]].map(l=>l.textContent.trim()).join(' '),hidden:!e.getClientRects().length}))}});
    assert(geometry.open);if(phase==='after'){assert(geometry.card.top>=0);assert.equal(geometry.overflow,0);}await shot(width+'-'+theme+'-login');matrix.push({width,theme,...geometry});
    await run(()=>app.closeLanSyncModal());
  }
  assert.deepEqual(pageErrors,[]);fs.writeFileSync(path.join(root,phase+'-visual.json'),JSON.stringify({phase,matrix,pageErrors},null,2));console.log(JSON.stringify({phase,matrix,pageErrors}));
}).catch(e=>{console.error(e);process.exitCode=1});
