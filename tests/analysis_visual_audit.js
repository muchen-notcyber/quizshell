'use strict';
// Real browser review of explanation reading order, controls and note editing.
// The profile and all question/learning records are isolated synthetic fixtures.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'build_temp', 'analysis-design-20261205');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  fs.mkdirSync(OUT, {recursive:true});
  const overlay = process.argv.includes('--apple') ? path.join(OUT, 'apple-www') : ROOT;
  const server = http.createServer((req, res) => {
    let relative;
    try { relative = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html'; }
    catch { res.writeHead(400); res.end(); return; }
    const full = path.resolve(overlay, relative);
    if (!full.startsWith(overlay+path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404); res.end(); return;
    }
    res.setHeader('Content-Type', {'.js':'application/javascript','.css':'text/css','.html':'text/html','.json':'application/json'}[path.extname(full)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(full).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const profile = path.join(OUT, 'edge-'+Date.now());
  const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',[
    '--headless=new','--disable-gpu','--disable-extensions','--disable-background-networking',
    '--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'
  ],{windowsHide:true,stdio:'ignore'});
  const pending = new Map();
  let ws, cdp;
  try {
    let port;
    for (let i=0;i<100;i++) {
      try { port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]; break; } catch {}
      await pause(100);
    }
    assert(port, 'isolated Edge profile started');
    const target = await (await fetch('http://127.0.0.1:'+port+'/json/new?about:blank',{method:'PUT'})).json();
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise(resolve => ws.addEventListener('open',resolve,{once:true}));
    const errors=[];
    let sequence=0;
    ws.addEventListener('message', event => {
      const message=JSON.parse(event.data);
      const item=pending.get(message.id);
      if(item) { pending.delete(message.id); clearTimeout(item.timer); message.error?item.reject(Error(JSON.stringify(message.error))):item.resolve(message.result); }
      if(message.method==='Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    });
    cdp=(method,params={})=>new Promise((resolve,reject)=>{
      const id=++sequence;
      const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},30000);
      pending.set(id,{resolve,reject,timer}); ws.send(JSON.stringify({id,method,params}));
    });
    const evaluate=async expression=>{
      const result=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    const screenshot=async name=>{
      await evaluate('document.getElementById("analysis-content").style.scrollMarginTop="100px";document.getElementById("analysis-content").scrollIntoView({block:"start"})');
      await pause(400);
      if(name.startsWith('saved-ai-notes')) {
        const shot=await cdp('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(OUT,name+'.png'),Buffer.from(shot.data,'base64'));
        return;
      }
      const clip=await evaluate(`(()=>{const r=document.getElementById('analysis-content').getBoundingClientRect();return {x:Math.max(0,r.left+scrollX),y:Math.max(0,r.top+scrollY),width:r.width,height:Math.min(r.height,850),scale:1};})()`);
      const shot=await cdp('Page.captureScreenshot',{format:'png',clip,captureBeyondViewport:false});
      fs.writeFileSync(path.join(OUT,name+'.png'),Buffer.from(shot.data,'base64'));
    };
    await cdp('Runtime.enable');
    await cdp('Network.enable');
    await cdp('Network.setBypassServiceWorker',{bypass:true});
    await cdp('Page.addScriptToEvaluateOnNewDocument',{source:"localStorage.setItem('quiz_notice_flow_restored_20261031','1');localStorage.setItem('quiz_notice_permanent_agreed','true');localStorage.setItem('quiz_notice_shown_count','2');"});
    await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    await cdp('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/'});
    let ready=false;
    for(let i=0;i<150;i++) {
      ready=await evaluate('typeof QuizApp==="function"&&!!window.AbyssUI&&!window.__SHELL_BOOTSTRAPPING');
      if(ready)break;
      await pause(100);
    }
    assert(ready,'application boot');
    await evaluate(`(()=>{
      const bank={id:'analysis-design-fixture',name:'解析排版检查',chapters:[{id:'c',title:'液压传动'}],questions:[
        {id:'q1',chapterId:'c',type:'single',question:'起货机在下降工况中突然进行液压制动，回油管路压力急剧升高。系统通过哪种阀保护油马达？',options:[{key:'A',text:'直动式溢流阀'},{key:'B',text:'换向阀'}],answer:'A',analysis:'<p><span style="color:red">此题为公开题库第三版新增题目。</span> 如起货机运动部分惯性较大，在下降工况中突然进行液压制动时（如换向阀回中太快），油马达（油缸）回油管路压力急剧升高，有可能导致事故。</p><p>为此，<span style="color:red">系统中设有作为制动阀用的直动式溢流阀</span>，制动时用它限制回油管路的压力，避免冲击损坏。</p>'},
        {id:'q2',chapterId:'c',type:'single',question:'Hydraulic pressure',options:[{key:'A',text:'Pressure'},{key:'B',text:'Temperature'}],answer:'A',analysis:'<p>Compare the pressure on both sides of the valve.</p>',vocabList:[{word:'pressure',meaning:'压力'},{word:'hydraulic',meaning:'液压的'}]},
        {id:'q3',chapterId:'c',type:'single',question:'无原始解析的题目',options:[{key:'A',text:'甲'},{key:'B',text:'乙'}],answer:'A',analysis:''},
        {id:'q4',chapterId:'c',type:'single',question:'本地补充讲解',options:[{key:'A',text:'甲'},{key:'B',text:'乙'}],answer:'A',analysis:'<p>先确认阀门所处的工作状态。</p>',deepAnalysis:'制动时需要限制回油压力。'},
        {id:'q5',chapterId:'c',type:'single',question:'结构化补充讲解',options:[{key:'A',text:'甲'},{key:'B',text:'乙'}],answer:'A',analysis:'<p>先确认阀门所处的工作状态。</p>',deepAnalysis:{summary:'用溢流阀限制回油压力',correctReason:'压力过高时开启回路。',optionAnalysis:[{key:'A',verdict:'正确',reason:'限制压力'}]}}
      ]};
      window.QUESTION_BANKS=[bank];if(!window.app)window.app=new QuizApp();
      app.banks=[bank];app.currentBankId=bank.id;app.currentChapterId='all';app.currentSectionId=null;app.filterMode='all';app.currentList=bank.questions;app.currentIndex=0;
      app.loadBankData(bank.id);app.userAnswersMap[bank.id]={};app.userNotesMap[bank.id]={};app.userFavoritesMap[bank.id]={};
      bank.questions.forEach(q=>app.userAnswersMap[bank.id][q.id]={answered:true,isCorrect:false,selected:'B'});
      AIAssistant.configured=()=>true;AIAssistant.usageToday=()=>3;AIAssistant.cfg.dailyLimit=50;
      window.__analysisAiClicks=0;AIAssistant.onEntryClick=()=>window.__analysisAiClicks++;
      app.renderCurrentQuestion();app.setAnalysisCollapsed(false);
      ['app-splash-screen','app-notice-screen','onboarding-screen','shell-empty-state'].forEach(id=>{const el=document.getElementById(id);if(el)el.style.display='none';});
    })()`);
    await pause(1500);
    await evaluate('app.dismissNoticeScreen();app.finishOnboarding();app.setAnalysisCollapsed(false);');
    const layouts=[];
    for(const [width,height] of [[320,700],[390,844],[820,1180],[1024,768],[1440,1000]]) {
      await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
      for(const theme of ['light','dark','eye']) {
        await evaluate('app.setTheme('+JSON.stringify(theme)+');app.currentIndex=0;app.renderCurrentQuestion();app.setAnalysisCollapsed(false);');
        await pause(80);
        const layout=await evaluate(`(()=>{
          const section=document.getElementById('analysis-content'),header=section.querySelector('.analysis-label-row'),ai=section.querySelector('.ai-entry-btn'),note=section.querySelector('.analysis-note-empty-card'),body=section.querySelector('.analysis-original-box'),toggle=document.getElementById('analysis-collapse-toggle');
          const hr=header.getBoundingClientRect(),ar=ai.getBoundingClientRect(),tr=toggle.getBoundingClientRect();
          const ancestors=[];for(let el=body;el;el=el.parentElement){const s=getComputedStyle(el);if(s.opacity!=='1'||s.filter!=='none')ancestors.push({tag:el.tagName,id:el.id,cls:el.className,opacity:s.opacity,filter:s.filter});}
          return {width:innerWidth,theme:app.currentTheme,overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),radius:getComputedStyle(section).borderRadius,
            ancestors,color:getComputedStyle(body).color,font:getComputedStyle(body).fontSize,
            bodyRadius:getComputedStyle(body).borderRadius,
            headerFits:tr.left>=hr.left&&tr.right<=hr.right,
            aiFits:ar.left>=hr.left&&ar.right<=tr.left&&ar.top>=hr.top&&ar.bottom<=hr.bottom,
            aiWidth:ar.width,aiHeight:ar.height,
            noteBelowBody:!!(body.compareDocumentPosition(note)&Node.DOCUMENT_POSITION_FOLLOWING),noteTag:note.tagName,
            aiText:ai.textContent.trim(),aiCount:section.querySelectorAll('.ai-entry-row').length,
            noteHeight:note.getBoundingClientRect().height};
        })()`);
        assert.equal(layout.overflow,0,JSON.stringify(layout));
        assert(layout.headerFits&&layout.aiFits&&layout.noteBelowBody&&layout.noteTag==='BUTTON',JSON.stringify(layout));
        assert(layout.aiHeight>=44&&layout.aiWidth<100,JSON.stringify(layout));
        assert.equal(layout.radius,'0px');assert.equal(layout.bodyRadius,'0px');
        assert.equal(layout.aiCount,1);assert.equal(layout.aiText,'问 AI');assert(layout.noteHeight<=48);
        layouts.push(layout);
        if((width===390||width===1440)&&theme==='light') {
          await screenshot(width===390?'analysis-mobile':'analysis-desktop');
          if(width===1440) {
            const full=await cdp('Page.captureScreenshot',{format:'png'});
            fs.writeFileSync(path.join(OUT,'full-desktop.png'),Buffer.from(full.data,'base64'));
          }
        }
        if(width===390&&theme==='dark')await screenshot('analysis-mobile-dark');
      }
    }
    const behavior=await evaluate(`(async()=>{
      app.setTheme('light');app.currentIndex=0;app.renderCurrentQuestion();app.setAnalysisCollapsed(false);
      document.getElementById('analysis-collapse-toggle').click();
      const collapsed=getComputedStyle(document.getElementById('analysis-content-inner')).display==='none';
      document.querySelector('#analysis-content .ai-entry-btn').click();
      const independentAction=app._analysisCollapsed&&window.__analysisAiClicks===1;
      document.getElementById('analysis-collapse-toggle').click();
      const expanded=document.getElementById('analysis-collapse-toggle').getAttribute('aria-expanded')==='true'&&document.querySelector('.analysis-original-box').getBoundingClientRect().height>0;
      document.querySelector('.analysis-note-empty-card').click();
      const ta=document.querySelector('.analysis-note-inline-edit');
      const compactEditor=ta.getBoundingClientRect().height<160;
      const editorFocused=document.activeElement===ta;
      ta.value='我的理解：制动阀限制回油压力。';ta.dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('[data-inline-action="save"]').click();
      const saved=app.getQuestionNote('q1').text==='我的理解：制动阀限制回油压力。'&&document.querySelector('.analysis-note-body').textContent.includes('制动阀');
      AIAssistant.configured=()=>false;AIUI.refreshEntry();
      const unconfigured=getComputedStyle(document.querySelector('#analysis-content .ai-entry-row')).display==='none';
      AIAssistant.configured=()=>true;AIUI.refreshEntry();
      const variants=[];
      for(let i=1;i<5;i++) {app.currentIndex=i;app.renderCurrentQuestion();app.setAnalysisCollapsed(false);variants.push({id:app.getCurrentQuestion().id,entries:document.querySelectorAll('#analysis-content .ai-entry-row').length,supplements:document.querySelectorAll('#analysis-content .ai-deep-card').length});}
      app.currentIndex=0;app.renderCurrentQuestion();app.setAnalysisCollapsed(false);
      return {collapsed,independentAction,expanded,compactEditor,editorFocused,saved,unconfigured,variants};
    })()`);
    for(const key of ['collapsed','independentAction','expanded','compactEditor','editorFocused','saved','unconfigured'])assert(behavior[key],key);
    behavior.variants.forEach(v=>assert.equal(v.entries,1));
    assert.equal(behavior.variants[2].supplements,1);assert.equal(behavior.variants[3].supplements,1);
    await evaluate('app.currentIndex=2;app.renderCurrentQuestion();app.setAnalysisCollapsed(false);document.querySelector(".analysis-note-empty-card").focus();');
    await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});
    await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
    behavior.keyboardAdd=await evaluate('app.currentIndex===2&&document.activeElement.classList.contains("analysis-note-inline-edit")');
    assert(behavior.keyboardAdd,'Space activates Add note without navigating the question');
    await evaluate('document.querySelector("[data-inline-action=cancel]").click();app.currentIndex=0;app.renderCurrentQuestion();app.setAnalysisCollapsed(false);');
    const largeType=[];
    for (const width of [320,820,1440]) {
      await cdp('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});
      const result=await evaluate(`(()=>{
        document.documentElement.style.setProperty('--analysis-font-scale','2');app.renderCurrentQuestion();app.setAnalysisCollapsed(false);
        const section=document.getElementById('analysis-content'),row=section.querySelector('.analysis-label-row'),ai=section.querySelector('.ai-entry-btn');
        return {width:innerWidth,overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),headerFits:ai.getBoundingClientRect().right<=row.getBoundingClientRect().right,fontSize:parseFloat(getComputedStyle(section.querySelector('.analysis-original-box')).fontSize)};
      })()`);
      assert.equal(result.overflow,0);assert(result.headerFits);largeType.push(result);
      if(width===820)await screenshot('analysis-tablet-large');
    }
    await evaluate('document.documentElement.style.removeProperty("--analysis-font-scale");app.renderCurrentQuestion();app.setAnalysisCollapsed(false);');
    await screenshot('analysis-with-note');
    // Saved AI notes stay above the explanation heading.
    await evaluate(`(()=>{
      window.savedAiNoteFixture='—— AI 速览 · 12月5日 ——\\n【核心结论】正确答案：A。突然制动时，回油压力迅速升高，直动式溢流阀及时开启并限制压力，避免冲击损坏油马达。先抓住“突然制动”和“回油压力升高”两个条件。\\n\\n【核心考点】制动保护与压力控制\\n【解题题眼】突然制动、回油压力、限制冲击\\n【考点剖析】根据工作状态，区分换向和限压的作用。\\n—— AI 笔记结束 ——';
      app.saveNoteFromInline('q1',savedAiNoteFixture,{silent:true});
      app.renderCurrentQuestion();app.renderCurrentQuestion();app.setAnalysisCollapsed(false);
    })()`);
    const savedNoteLayouts=[];
    for(const width of [320,390,820,1440,1920]) {
      await cdp('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});
      for(const theme of ['light','dark','eye']) {
        await evaluate('app.setTheme('+JSON.stringify(theme)+')');
        const layout=await evaluate(`(()=>{
          const section=document.getElementById('analysis-content'),slot=section.querySelector('.analysis-ai-note-slot'),note=slot.querySelector('.analysis-note-card'),card=note.querySelector('.ainote-card'),block=card.querySelector('.ainote-block'),header=section.querySelector('.analysis-label-row');
          const sr=slot.getBoundingClientRect(),br=block.getBoundingClientRect(),r=section.getBoundingClientRect(),style=getComputedStyle(card);
          return {width:innerWidth,theme:app.currentTheme,noteCount:section.querySelectorAll('.analysis-note-card').length,
            noteBeforeOriginal:slot.nextElementSibling===header,
            centered:Math.abs((sr.left+sr.right)/2-(r.left+r.right)/2)<1,leftInset:br.left-sr.left,rightInset:sr.right-br.right,cardWidth:card.getBoundingClientRect().width,sectionWidth:r.width,
            fontSize:parseFloat(getComputedStyle(card.querySelector('.ainote-concept .ainote-prose')).fontSize),summarySize:parseFloat(getComputedStyle(card.querySelector('.ainote-summary .ainote-prose')).fontSize),
            background:style.backgroundColor,border:style.borderTopWidth,shadow:style.boxShadow,overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),noteOverflow:card.scrollWidth>card.clientWidth+1};
        })()`);
        assert(layout.noteBeforeOriginal&&layout.centered&&!layout.noteOverflow,JSON.stringify(layout));
        assert(layout.leftInset>=18&&Math.abs(layout.leftInset-layout.rightInset)<1,JSON.stringify(layout));
        assert(layout.fontSize>=22&&layout.summarySize>=24&&layout.cardWidth>=layout.sectionWidth-58,JSON.stringify(layout));
        assert.equal(layout.noteCount,1);assert.equal(layout.background,'rgba(0, 0, 0, 0)');assert.equal(layout.border,'0px');assert.equal(layout.shadow,'none');assert.equal(layout.overflow,0);
        savedNoteLayouts.push(layout);
        if((width===390||width===1440)&&theme==='light')await screenshot(width===390?'saved-ai-notes-mobile':'saved-ai-notes-desktop');
      }
    }
    const savedNoteFontSizing=[];
    for(const width of [320,820,1440]) {
      await cdp('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:width<600});
      const sizing=await evaluate(`(()=>{
        const slider=document.getElementById('font-slider-analysis'),initial=app.fontScales.analysis,questionScale=app.fontScales.question;
        const note=document.getElementById('analysis-ai-note-slot'),prose=note.querySelector('.ainote-concept .ainote-prose');
        const before=parseFloat(getComputedStyle(prose).fontSize),text=app.getQuestionNote('q1').text;
        const change=value=>{slider.value=String(value);slider.dispatchEvent(new Event('input',{bubbles:true}));slider.dispatchEvent(new Event('change',{bubbles:true}));};
        change(1.65);const enlarged=parseFloat(getComputedStyle(prose).fontSize),persisted=app.loadFontScales().analysis===1.65;
        const sizes=[];
        for(const scale of [.75,2.2]) {change(scale);sizes.push({scale,font:parseFloat(getComputedStyle(prose).fontSize),overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth)});}
        change(initial);
        return {width:innerWidth,before,enlarged,persisted,sizes,restored:parseFloat(getComputedStyle(prose).fontSize)===before,questionUnchanged:app.fontScales.question===questionScale,noteUnchanged:app.getQuestionNote('q1').text===text};
      })()`);
      assert(sizing.enlarged>sizing.before*1.4&&sizing.persisted&&sizing.restored&&sizing.questionUnchanged&&sizing.noteUnchanged,JSON.stringify(sizing));
      assert(sizing.sizes[1].font>sizing.sizes[0].font*2.8,JSON.stringify(sizing));
      sizing.sizes.forEach(size=>assert.equal(size.overflow,0,JSON.stringify(sizing)));
      savedNoteFontSizing.push(sizing);
    }
    const savedNoteBehavior=await evaluate(`(()=>{
      const slot=document.getElementById('analysis-ai-note-slot');
      const selectable=!!slot.querySelector('.analysis-note-body').closest(QuizApp.TEXT_SELECT_SCOPE);
      app.setAnalysisCollapsed(true);const folds=getComputedStyle(slot).display==='none';
      app.setAnalysisCollapsed(false);slot.querySelector('.analysis-note-body').click();
      const editor=slot.querySelector('.analysis-note-inline-edit');const edits=!!editor&&editor.value===savedAiNoteFixture;
      editor.value+='\\n补充：先比较工作状态。';slot.querySelector('[data-inline-action="save"]').click();
      const persists=app.getQuestionNote('q1').text.endsWith('先比较工作状态。')&&slot.querySelectorAll('.analysis-note-card').length===1;
      app.currentIndex=1;app.renderCurrentQuestion();const noLeak=slot.childElementCount===0;
      app.currentIndex=0;app.renderCurrentQuestion();const restores=slot.querySelectorAll('.ainote-card').length===1;
      app.saveNoteFromInline('q1','',{silent:true});const clears=slot.childElementCount===0&&!!document.querySelector('.analysis-note-empty-card');
      return {selectable,folds,edits,persists,noLeak,restores,clears};
    })()`);
    for(const [key,value] of Object.entries(savedNoteBehavior))assert(value,key);
    // Also inspect the open panel inside the full application, with local content only.
    await evaluate(`(()=>{
      const ctx=AIContext.build();
      AIUI.openPanel('standard');
      AIUI.renderResult({ctx,json:{summary:'直动式溢流阀限制回油压力，保护油马达。',plainExplanation:'突然制动时，运动部件的惯性会让回油压力迅速升高。溢流阀及时开启，让压力得到释放。',correctReason:'先找到题干中的“突然制动”和“回油压力升高”。需要限制压力并避免冲击，因此选择作为制动阀使用的直动式溢流阀。',examPoint:{tag:'制动保护与压力控制',why:'根据工作状态，区分换向和限压的作用。'}}});
    })()`);
    const panelLayouts=[];
    for(const [width,height] of [[390,844],[820,1180],[1440,1000],[1920,1080]]) {
      await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
      for(const theme of ['light','dark','eye']) {
        await evaluate('app.setTheme('+JSON.stringify(theme)+')');
        await pause(80);
        const panel=await evaluate(`(()=>{
          const el=document.getElementById('ai-body'),r=el.getBoundingClientRect(),screen=document.getElementById('ai-screen').getBoundingClientRect(),card=document.querySelector('#ai-body .ai-card-summary'),reason=document.querySelector('#ai-body .ai-card-reason'),point=document.querySelector('#ai-body .ai-card-point');
          return {width:innerWidth,theme:app.currentTheme,screenWidth:screen.width,screenLeft:screen.left,bodyWidth:r.width,centered:Math.abs((r.left+r.right)/2-(screen.left+screen.right)/2)<1,overflow:el.scrollWidth>el.clientWidth+1,explanationFirst:!!(reason.compareDocumentPosition(point)&Node.DOCUMENT_POSITION_FOLLOWING),cardWidth:card.getBoundingClientRect().width,fontSize:parseFloat(getComputedStyle(reason.querySelector('.ai-section-body')).fontSize)};
        })()`);
        assert(panel.centered&&!panel.overflow&&panel.explanationFirst&&panel.fontSize>=18,JSON.stringify(panel));
        assert(panel.screenWidth>=width-10&&Math.abs(panel.screenLeft)<1,JSON.stringify(panel));
        if(width>=1440)assert(panel.bodyWidth>=1100&&panel.cardWidth>=1000,JSON.stringify(panel));
        panelLayouts.push(panel);
        if((width===390||width===1440)&&theme==='light') {
          const shot=await cdp('Page.captureScreenshot',{format:'png'});
          fs.writeFileSync(path.join(OUT,width===390?'ai-panel-mobile.png':'ai-panel-desktop.png'),Buffer.from(shot.data,'base64'));
        }
      }
    }
    assert.equal(errors.length,0,JSON.stringify(errors));
    const report={packaged:overlay!==ROOT,layouts,largeType,behavior,savedNoteLayouts,savedNoteFontSizing,savedNoteBehavior,panelLayouts,errors};
    fs.writeFileSync(path.join(OUT,overlay===ROOT?'source.json':'apple.json'),JSON.stringify(report,null,2));
    console.log(JSON.stringify(report,null,2));
  } finally {
    if(cdp&&ws?.readyState===WebSocket.OPEN)await Promise.race([cdp('Browser.close').catch(()=>{}),pause(1000)]);
    if(ws)ws.close();for(const item of pending.values())clearTimeout(item.timer);
    edge.kill();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
