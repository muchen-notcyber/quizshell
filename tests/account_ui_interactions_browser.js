'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');const {withBrowserAudit}=require('./browser_audit_session');const {mock}=require('./account_sync_browser');
const out=path.resolve(__dirname,'../work/bug-audit/login-ui-20261229');
withBrowserAudit(path.resolve(__dirname,'../build_temp/account-ui-interactions'),async({cdp,evaluate,pageErrors,baseUrl})=>{
 const run=fn=>evaluate('('+fn+')()');const results={};
 await cdp('Network.enable');await cdp('Network.setBlockedURLs',{urls:['https://*','*.bank','*/dictionary.js','*/api/sync/*','*/__api/*']});await cdp('Network.setBypassServiceWorker',{bypass:true});
 await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
 await cdp('Page.addScriptToEvaluateOnNewDocument',{source:'('+mock+')(null)'});await cdp('Page.navigate',{url:baseUrl+'/index.html'});
 async function wait(check,label){for(let i=0;i<150;i++){if(await evaluate(check))return;await delay(40)}throw Error(label+' '+await evaluate('document.querySelector("#qs-account [role=status]")?.textContent'))}
 await wait('!!(window.app&&AbyssUI&&ShellUserStore?.isPreloaded()&&!window.__SHELL_BOOTSTRAPPING)','boot');
 await run(()=>{window.dismissNoticeScreen?.();window.finishOnboarding?.();AbyssUI.openHome();
  const original=window.fetch;window.__Auth={mode:'fail',requests:[]};
  window.fetch=async(url,options={})=>{
   const p=new URL(url,location.href).pathname;
   if(!String(url).includes('.supabase.co/auth/'))return original(url,options);
   const data=JSON.parse(options.body||'{}');__Auth.requests.push({path:p,keys:Object.keys(data),createUser:data.create_user});
   const auth={access_token:'synthetic-access',refresh_token:'synthetic-refresh',user:{id:'00000000-0000-4000-8000-000000000001',email:'visual@example.invalid'}};
   const reply=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
   if(p.endsWith('/token')){
    if(__Auth.mode==='hold')return new Promise(resolve=>{__Auth.release=()=>resolve(reply({error_code:'invalid_credentials'},401))});
    return reply({error_code:'invalid_credentials'},401);
   }
   if(p.endsWith('/signup'))return reply({identities:[{id:'synthetic'}]});
   if(p.endsWith('/verify'))return reply(auth);
   return reply({});
  };
 });await delay(350);
 const click=async selector=>{const p=await evaluate('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');e.scrollIntoView({block:"nearest"});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()');await cdp('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p})};
 const key=async(k,shift=false)=>{await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:k,code:k==='Tab'?'Tab':k,windowsVirtualKeyCode:k==='Tab'?9:k==='Escape'?27:13,modifiers:shift?8:0});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:k,code:k,windowsVirtualKeyCode:k==='Tab'?9:k==='Escape'?27:13,modifiers:shift?8:0})};
 const shot=async name=>{const{data}=await cdp('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(out,'screenshots/after',name+'.png'),Buffer.from(data,'base64'))};
 await click('[data-open-account]');await delay(400);
 assert.equal(await evaluate('document.activeElement.id'),'qs-account-email');
 await key('Tab',true);assert.equal(await evaluate('document.activeElement.id'),'lan-sync-top-close');await key('Tab',true);assert(await evaluate('document.activeElement.hasAttribute("data-account-more")'));await key('Tab');await key('Tab');assert.equal(await evaluate('document.activeElement.id'),'qs-account-email');results.reverseTab=true;
 const targets=await run(()=>[...document.querySelectorAll('#qs-account button,#lan-sync-top-close')].filter(e=>e.getClientRects().length).map(e=>({text:e.textContent.trim(),width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height})));assert(targets.every(t=>t.width>=44&&t.height>=44),JSON.stringify(targets));results.touchTargets=targets;
 const focus=[];for(let i=0;i<10;i++){await key('Tab');focus.push(await evaluate('({id:document.activeElement.id,text:document.activeElement.textContent?.trim().slice(0,30),inside:!!document.activeElement.closest("#lan-sync-modal")})'))}assert(focus.every(x=>x.inside));results.keyboardFocus=focus;
 await run(()=>{document.querySelector('#qs-account-email').value='bad-email';document.querySelector('#qs-account-password').value='';});await click('[data-account-credentials] [value=password]');
 assert.equal(await evaluate('__Auth.requests.length'),0);assert.equal(await evaluate('document.querySelector("#qs-account-email").getAttribute("aria-invalid")'),'true');assert(await evaluate('document.querySelector("#qs-account-status").textContent===document.querySelector("#qs-account-email").validationMessage'),'first invalid field feedback');results.nativeValidation=true;
 await run(()=>{const e=document.querySelector('#qs-account-email');e.value='visual@example.invalid';e.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#qs-account-password').value='synthetic-password';});await click('[data-account-credentials] [value=password]');
 await wait('document.querySelector("#qs-account").dataset.state==="error"','password error');assert.match(await evaluate('document.querySelector("#qs-account-status").textContent'),/邮箱或密码错误/);await shot('desktop-light-error');results.passwordError=true;
 await run(()=>{__Auth.mode='hold'});await click('[data-account-credentials] [value=password]');await wait('!!__Auth.release','hold');
 assert(await evaluate('document.querySelector("#qs-account").getAttribute("aria-busy")==="true" && [...document.querySelectorAll("#qs-account button")].every(b=>b.disabled)'));await shot('desktop-light-loading');
 const count=await evaluate('__Auth.requests.length');await key('Enter');assert.equal(await evaluate('__Auth.requests.length'),count);await run(()=>__Auth.release());await wait('document.querySelector("#qs-account").getAttribute("aria-busy")==="false"','release');results.loadingAndDuplicateGuard=true;
 await run(()=>{document.querySelector('#qs-account-password').value='';});await click('[value=otp]');await wait('!document.querySelector("[data-account-code]").hidden','OTP');
 assert.equal(await evaluate('document.activeElement.id'),'qs-account-token');assert.equal(await evaluate('__Auth.requests.at(-1).createUser'),false);await shot('desktop-light-otp');
 await run(()=>{document.querySelector('#qs-account-token').value='12'});const otpCount=await evaluate('__Auth.requests.length');await click('[data-account-code] .qs-account-submit');assert.equal(await evaluate('__Auth.requests.length'),otpCount);
 await click('[data-account-resend]');await wait('!document.querySelector("[data-account-resend]").disabled','resend');assert.equal(await evaluate('__Auth.requests.at(-1).path'),'/auth/v1/otp');assert.equal(await evaluate('document.querySelector("#qs-account-token").hasAttribute("aria-invalid")'),false);
 await click('[data-account-back]');assert(await evaluate('!document.querySelector("[data-account-credentials]").hidden'));assert.equal(await evaluate('document.activeElement.id'),'qs-account-email');results.otpAndBack=true;
 await run(()=>{document.querySelector('#qs-account-email').value='visual@example.invalid';document.querySelector('#qs-account-password').value='synthetic-password'});await click('[value=signup]');await wait('!document.querySelector("[data-account-code]").hidden','signup OTP');assert.equal(await evaluate('__Auth.requests.at(-1).path'),'/auth/v1/signup');
 await run(()=>document.querySelector('#qs-account-token').value='123456');await click('[data-account-code] .qs-account-submit');await wait('!document.querySelector("[data-account-session]").hidden','verify');await wait('!document.querySelector("[data-account-session] button").disabled','settled');assert(await evaluate('document.activeElement===document.querySelector("[data-account-session] button")'));results.sessionFocus=true;await shot('desktop-light-session');
 assert(await evaluate('localStorage.getItem("quizshell_startup_sync_account_v1")?.includes("synthetic-refresh")'));
 await click('[data-account-auto]');await wait('!document.querySelector("[data-account-auto]").disabled','remember off');assert.equal(await evaluate('localStorage.getItem("quizshell_startup_sync_account_v1")'),null);
 await click('[data-account-auto]');await wait('!document.querySelector("[data-account-auto]").disabled','remember on');assert(await evaluate('!!localStorage.getItem("quizshell_startup_sync_account_v1")'));results.registrationVerifyRemember=true;
 await click('[data-account-session] button:nth-of-type(2)');await wait('document.querySelector("[data-account-session]").hidden','logout');assert.equal(await evaluate('localStorage.getItem("quizshell_startup_sync_account_v1")'),null);results.logout=true;
 await click('[data-account-more]');assert(await evaluate('!document.querySelector("#lan-sync-modal").classList.contains("account-focus")&&!document.querySelector("#qs-account").open'));assert.equal(await evaluate('document.activeElement.id'),'sync-card-lan');await shot('desktop-light-other-sync');
 await click('#lan-sync-top-close');await click('[data-open-account]');await key('Escape');assert(await evaluate('document.activeElement.id!=="qs-account-email"'));results.escapeFirstBlurs=true;await key('Escape');await delay(50);assert(await evaluate('!document.querySelector("#lan-sync-modal").classList.contains("open")'));results.escapeReturn=await evaluate('!!document.activeElement.closest("[data-open-account]")');assert(results.escapeReturn);results.otherSyncNavigation=true;
 const samples=[];
 for(const theme of ['light','dark']){
  await evaluate('app.setTheme('+JSON.stringify(theme)+');true');await click('[data-open-account]');
  const colors=await run(()=>{
   const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true});const rgb=c=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=c;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].map((x,i)=>i===3?x/255:x)};
   const lum=c=>c.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
   const contrast=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
   const box=document.querySelector('#qs-account'),style=getComputedStyle(box),surface=rgb(style.getPropertyValue('--surface'));
   const rows=[];for(const selector of ['.qs-account-story h2','[data-account-intro]','.qs-account-field','.qs-account-field small','[data-account-description]','.qs-account-footer > span','.qs-account-link']){const el=box.querySelector(selector);rows.push({selector,ratio:contrast(rgb(getComputedStyle(el).color),surface)})}
   const btn=box.querySelector('.qs-account-submit');rows.push({selector:'primary text',ratio:contrast(rgb(getComputedStyle(btn).color),rgb(style.getPropertyValue('--primary-strong')))});
   for(const endpoint of getComputedStyle(btn).backgroundImage.match(/rgba?\([^)]*\)|color\(srgb[^)]*\)/g)||[])rows.push({selector:'primary gradient endpoint',ratio:contrast(rgb(getComputedStyle(btn).color),rgb(endpoint))});
   const input=box.querySelector('input'),ps=getComputedStyle(input,'::placeholder'),color=rgb(ps.color),alpha=Number(ps.opacity)*color[3],mixed=color.slice(0,3).map((v,i)=>v*alpha+surface[i]*(1-alpha));rows.push({selector:'placeholder',ratio:contrast(mixed,surface)});
   rows.push({selector:'input border (non-text)',ratio:contrast(rgb(getComputedStyle(input).borderTopColor),surface),nonText:true});return rows;
  });for(const s of colors)assert(s.ratio>=(s.nonText?3:4.5),theme+' '+JSON.stringify(s));samples.push({theme,colors});await run(()=>app.closeLanSyncModal());
 }
 results.contrast=samples;
 for(const width of [320,390]){
  await cdp('Emulation.setDeviceMetricsOverride',{width,height:568,deviceScaleFactor:1,mobile:true});await click('[data-open-account]');
  await run(()=>document.querySelector('[data-account-more]').scrollIntoView({block:'end'}));const dimensions=await run(()=>{const r=document.querySelector('[data-account-more]').getBoundingClientRect();return {overflow:document.documentElement.scrollWidth-innerWidth,lastBottom:r.bottom,height:innerHeight,scrollHeight:document.querySelector('.lan-sync-full-body').scrollHeight}});assert.equal(dimensions.overflow,0);assert(dimensions.lastBottom<=dimensions.height);results['narrow'+width]=dimensions;await shot(width+'-dark-scrolled');
  if(width===390){await run(()=>{__Auth.mode='fail';document.querySelector('#qs-account-email').value='visual@example.invalid';document.querySelector('#qs-account-password').value='synthetic-password';document.querySelector('.lan-sync-full-body').scrollTop=0});await click('[data-account-credentials] [value=password]');await wait('document.querySelector("#qs-account").dataset.state==="error"','mobile error');const feedback=await run(()=>{const r=document.querySelector('#qs-account-status').getBoundingClientRect();return {top:r.top,bottom:r.bottom,height:innerHeight}});assert(feedback.top>=0&&feedback.bottom<=feedback.height,JSON.stringify(feedback));results.mobileError=feedback;await shot('390-dark-error');}
  await run(()=>app.closeLanSyncModal());
 }
 await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:480,deviceScaleFactor:1,mobile:true});await click('[data-open-account]');await key('Tab');
 const keyboard=await run(()=>{const r=document.activeElement.getBoundingClientRect();return {id:document.activeElement.id,bottom:r.bottom,height:innerHeight,overflow:document.documentElement.scrollWidth-innerWidth}});assert.equal(keyboard.id,'qs-account-password');assert(keyboard.bottom<=keyboard.height);await shot('390-dark-keyboard-height');results.keyboardViewport=keyboard;
 await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});assert.equal(await evaluate('getComputedStyle(document.querySelector(".qs-account-submit")).transitionDuration'),'0s');results.reducedMotion=true;
 const tree=await cdp('Accessibility.getFullAXTree');const names=tree.nodes.filter(n=>!n.ignored).map(n=>n.name?.value||'');assert(names.includes('邮箱地址'));assert(names.some(n=>n.includes('密码')));results.accessibleNames=true;
 assert.deepEqual(pageErrors,[]);fs.writeFileSync(path.join(out,'interaction.json'),JSON.stringify({results,pageErrors,scope:'real Edge DOM/keyboard/screenshots; synthetic intercepted authentication; no real email or account'},null,2));console.log(JSON.stringify({passed:Object.keys(results),contrastMinimum:Math.min(...samples.flatMap(s=>s.colors.filter(c=>!c.nonText).map(c=>c.ratio))),pageErrors}));
}).catch(e=>{console.error(e);process.exitCode=1});
