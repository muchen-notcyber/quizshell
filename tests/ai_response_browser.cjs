'use strict';
// Isolated Edge profile and local fixture only; never reads a user's API key.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'build_temp', 'ai-response-audit');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const profile = path.join(OUT, 'edge-' + Date.now());
  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      const index = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
      const start = index.indexOf('<div id="ai-screen"');
      const end = index.indexOf('<!-- ================= 📝', start);
      const settingsStart = index.indexOf('<div id="ai-settings-screen"');
      const settingsEnd = index.indexOf('<!-- 划词汉译卡', settingsStart);
      assert.ok(start >= 0 && end > start);
      return res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/ui_refine.css">
        ${index.slice(start, settingsEnd)}
        <script src="/ai/ai_notes.js"></script><script src="/ai/ai_prompts.js"></script><script src="/ai/ai_client.js"></script><script src="/ai/ai_ui.js"></script>`);
    }
    if (req.url === '/v1/chat/completions') {
      req.resume();
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"浏览器流式回答"}}]}\n\ndata: [DONE]\n\n');
      return; // Deliberately keep HTTP open after DONE.
    }
    const allowed = { '/style.css': 'text/css', '/ui_refine.css': 'text/css', '/ai/ai_notes.js': 'application/javascript', '/ai/ai_prompts.js': 'application/javascript', '/ai/ai_client.js': 'application/javascript', '/ai/ai_ui.js': 'application/javascript' };
    if (!allowed[req.url]) { res.writeHead(404); return res.end(); }
    res.setHeader('Content-Type', allowed[req.url] + '; charset=utf-8');
    fs.createReadStream(path.join(ROOT, req.url.slice(1))).pipe(res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
    '--headless=new', '--disable-gpu', '--disable-extensions', '--disable-background-networking',
    '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'
  ], { windowsHide: true, stdio: 'ignore' });
  let ws;
  let cdp;
  const pending = new Map();
  try {
    let port;
    for (let n = 0; n < 100; n++) {
      try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; break; } catch {}
      await delay(100);
    }
    assert.ok(port, 'Edge debugging port');
    const target = await (await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', { method: 'PUT' })).json();
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));
    let seq = 0;
    ws.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id); clearTimeout(request.timer);
      if (message.error) request.reject(new Error(JSON.stringify(message.error)));
      else request.resolve(message.result);
    });
    cdp = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 15000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async expression => {
      const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result?.value;
    };
    await cdp('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port + '/' });
    for (let n = 0; n < 100; n++) {
      if (await evaluate('!!window.AIUI && !!window.AIClient')) break;
      await delay(50);
    }
    await evaluate(`window.fixtureCtx = { bankId:'fixture',questionId:'q1',answered:true,isCorrect:true,correctAnswer:'A',selected:'A' };
      window.AIAssistant = { cfg:{dailyLimit:50},configured:()=>true,usageToday:()=>0,abort(){},abortFollowup(){},openSettings(){} };
      document.getElementById('ai-screen').style.display='flex';document.getElementById('ai-screen').classList.add('open');
      AIUI.bindShellEvents();`);

    const streamAnswer = await evaluate(`AIClient.chat({baseUrl:location.origin+'/v1',model:'fixture'},[{role:'user',content:'test'}],{onDelta(){},timeoutMs:1000})`);
    assert.equal(streamAnswer, '浏览器流式回答');

    const interrupted = await evaluate(`(async()=>{
      AIAssistant.explain=async(_mode,opts)=>{
        opts.onStreamDelta('', '{"summary":"超时前保留的讲解内容","correctReason":"正在生成', '');
        await new Promise(r=>setTimeout(r,80)); throw new Error('模拟网络中断');
      };
      await AIUI.runExplain('standard',{ctx:fixtureCtx});
      return {text:document.getElementById('ai-body').textContent,buttons:!!document.getElementById('ai-retry-btn'),cursor:!!document.querySelector('.ai-stream-cursor')};
    })()`);
    assert.ok(interrupted.text.includes('超时前保留的讲解内容') && interrupted.text.includes('模拟网络中断'));
    assert.ok(interrupted.buttons && !interrupted.cursor);

    const stopped = await evaluate(`(async()=>{
      let rejectRequest;
      AIAssistant.abort=()=>{if(rejectRequest)rejectRequest(Object.assign(new Error('请求已取消'),{name:'AbortError'}));};
      AIAssistant.explain=(_mode,opts)=>new Promise((_resolve,reject)=>{
        rejectRequest=reject;window.emitDelta=opts.onStreamDelta;
        emitDelta('', '{"summary":"第一段', '');
      });
      const request=AIUI.runExplain('standard',{ctx:fixtureCtx});
      await new Promise(r=>setTimeout(r,80));
      const firstStop=document.getElementById('ai-stream-stop-btn');
      emitDelta('', '{"summary":"第一段和第二段完整内容', '');
      await new Promise(r=>setTimeout(r,80));
      const stable=firstStop===document.getElementById('ai-stream-stop-btn');
      firstStop.click();await request;
      return {stable,text:document.getElementById('ai-body').textContent,cursor:!!document.querySelector('.ai-stream-cursor')};
    })()`);
    assert.ok(stopped.stable && stopped.text.includes('第一段和第二段完整内容') && stopped.text.includes('已停止生成') && !stopped.cursor);

    const followup = await evaluate(`(async()=>{
      AIAssistant.followup=async(_question,onDelta)=>{
        onDelta('', '追问已生成的正文', '');await new Promise(r=>setTimeout(r,80));throw new Error('追问连接中断');
      };
      AIUI.renderIntro();document.getElementById('ai-ask-input').value='为什么？';document.getElementById('ai-ask-btn').click();
      await new Promise(r=>setTimeout(r,130));
      return {text:document.querySelector('.ai-followup-body').textContent,disabled:document.getElementById('ai-ask-btn').disabled};
    })()`);
    assert.ok(followup.text.includes('追问已生成的正文') && followup.text.includes('追问连接中断') && !followup.disabled);

    const retry = await evaluate(`(async()=>{
      let question='';let pinned=false;
      AIAssistant.followup=async(q,_delta,_mode,_json,opts)=>{question=q;pinned=opts.ctx.questionId==='q1';return '重试成功的讲解';};
      document.querySelector('.ai-followup-retry').click();await new Promise(r=>setTimeout(r,50));
      return {question,pinned,text:document.querySelector('.ai-followup-body').textContent};
    })()`);
    assert.ok(retry.question === '为什么？' && retry.pinned && retry.text.includes('重试成功的讲解'));

    const waiting = await evaluate(`(async()=>{
      let calls=0;let finish;
      fixtureCtx.stem='存在压力差时，流体为什么会流动？';
      AIAssistant.explain=()=>{calls++;return new Promise(r=>finish=r);};
      const request=AIUI.runExplain('standard',{ctx:fixtureCtx});
      document.querySelector('[data-ai-mode="standard"]').click();
      await new Promise(r=>setTimeout(r,1100));
      const text=document.getElementById('ai-load-progress').textContent;
      const context=document.getElementById('ai-context-banner').textContent;
      window.fixtureResult={json:{summary:'流体沿压力降低的方向流动，压力差提供推动作用。',plainExplanation:'压力可以理解成流体受到的挤压程度。两边挤压程度不同，才有推动流动的作用。',examPoint:{tag:'压差与流动',why:'先比较两侧压力，再判断流向。',clues:['压力差']},correctReason:'先找入口和出口的压力。入口压力更高，流体就受到从入口推向出口的作用；实际流量还受流动阻力影响。',workedExample:'举例：挤压开口的装水软瓶，瓶内压力升高，水就会从瓶口流出。挤压对应增加入口一侧的压力。',nextTime:['先找两侧压力条件','再比较高低，结合流动阻力判断流向'],optionAnalysis:[{key:'A',verdict:'correct',reason:'两侧存在压力差，提供推动作用。'},{key:'B',verdict:'wrong',reason:'只看单侧压力不足以判断流动。'}],pitfalls:['不能只比较一端压力。']},ctx:fixtureCtx};
      finish(fixtureResult);
      await request;return {text,context,calls};
    })()`);
    assert.ok(waiting.text.includes('已等待 1 秒') && waiting.context.includes('存在压力差') && waiting.calls === 1);

    const input = await evaluate(`(async()=>{
      let calls=0;AIAssistant.followup=async()=>{calls++;return '新的连续追问回答';};
      const input=document.getElementById('ai-ask-input');input.value='这一步为什么？';
      const shift=new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true,cancelable:true});input.dispatchEvent(shift);
      const ime=new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true});input.dispatchEvent(ime);
      const untouched=calls===0&&input.value==='这一步为什么？';
      const enter=new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});input.dispatchEvent(enter);
      await new Promise(r=>setTimeout(r,30));return {tag:input.tagName,untouched,calls,consumed:enter.defaultPrevented};
    })()`);
    assert.ok(input.tag === 'TEXTAREA' && input.untouched && input.calls === 1 && input.consumed);

    const readingPosition=await evaluate(`(async()=>{
      let finish;AIAssistant.explain=(_mode,opts)=>new Promise(resolve=>{
        finish=resolve;opts.onStreamDelta('',JSON.stringify({summary:'先看结论',correctReason:'这是用于检查阅读位置的长段讲解。'.repeat(120)}),'');
      });
      const request=AIUI.runExplain('standard',{ctx:fixtureCtx});await new Promise(r=>setTimeout(r,80));
      const body=document.getElementById('ai-body');body.scrollTo({top:140,behavior:'instant'});const before=body.scrollTop;
      finish(fixtureResult);await request;
      return {before,after:body.scrollTop};
    })()`);
    assert.ok(readingPosition.before>0 && readingPosition.after===readingPosition.before);
    const inputSizing=await evaluate(`(()=>{
      const el=document.getElementById('ai-ask-input');el.value=('多行追问内容\\n').repeat(30);el.dispatchEvent(new Event('input'));
      const expanded=el.clientHeight;const scrollable=getComputedStyle(el).overflowY==='auto';
      el.value='';el.dispatchEvent(new Event('input'));return {expanded,scrollable,restored:el.clientHeight};
    })()`);
    assert.ok(inputSizing.expanded<=132 && inputSizing.expanded>80 && inputSizing.scrollable && inputSizing.restored<=48);

    const interactions = await evaluate(`(async()=>{
      const question=document.querySelector('.ai-question-details');
      const wasClosed=!question.open;question.querySelector('summary').click();
      const expanded=question.open;question.querySelector('summary').click();
      const option=document.querySelector('#ai-body .ai-detail-section');
      const optionClosed=!option.open;option.querySelector('summary').click();const optionOpened=option.open;
      AIUI.renderResult(fixtureResult);AIUI.renderResult(fixtureResult);
      let calls=0;AIAssistant.followup=async()=>{calls++;return '换一种说法，重新解释压差。';};
      document.querySelector('.ai-composer-suggestions button').click();await new Promise(r=>setTimeout(r,60));
      const body=document.getElementById('ai-body');
      const conversationAtEnd=body.lastElementChild.classList.contains('ai-followup-card');
      let settingsCalls=0;AIAssistant.openSettings=()=>settingsCalls++;document.getElementById('ai-panel-settings-btn').click();
      return {wasClosed,expanded,optionClosed,optionOpened,calls,conversationAtEnd,settingsCalls};
    })()`);
    assert.ok(interactions.wasClosed && interactions.expanded && interactions.optionClosed && interactions.optionOpened && interactions.calls === 1 && interactions.conversationAtEnd && interactions.settingsCalls === 1);

    const layouts = [];
    for (const [width,height] of [[320,568],[360,844],[390,844],[600,900],[820,1180],[844,390],[1280,844],[1920,1080]]) {
      await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
      layouts.push(await evaluate(`(()=>{
        const input=document.getElementById('ai-ask-input').getBoundingClientRect();
        const btn=document.getElementById('ai-ask-btn').getBoundingClientRect();
        const header=document.querySelector('.ai-header');
        const body=document.getElementById('ai-body').getBoundingClientRect();
        const footer=document.getElementById('ai-ask-footer').getBoundingClientRect();
        const modes=document.querySelector('.ai-mode-tabs').getBoundingClientRect();
        const card=document.querySelector('.ai-card-summary').getBoundingClientRect();
        const reason=document.querySelector('.ai-card-reason'),point=document.querySelector('.ai-card-point');
        return {width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth+1,inputWidth:input.width,inputBottom:input.bottom,buttonRight:btn.right,headerOverflow:header.scrollWidth>header.clientWidth+1,bodyHeight:body.height,bodyAboveComposer:body.bottom<=footer.top+1,modesBelowHeader:modes.top>=header.getBoundingClientRect().bottom,headerHeight:header.clientHeight,modesHeight:modes.height,bannerHeight:document.getElementById('ai-context-banner').clientHeight,footerHeight:footer.height,compact:matchMedia('(max-height:520px)').matches,suggestions:getComputedStyle(document.querySelector('.ai-composer-suggestions')).display,
          bodyWidth:body.width,bodyCentered:Math.abs((body.left+body.right)/2-innerWidth/2)<1,
          cardWidth:card.width,cardCentered:Math.abs((card.left+card.right)/2-innerWidth/2)<10,
          explanationFirst:!!(reason.compareDocumentPosition(point)&Node.DOCUMENT_POSITION_FOLLOWING),
          fontSize:parseFloat(getComputedStyle(reason.querySelector('.ai-section-body')).fontSize)};
      })()`));
    }
    for (const layout of layouts) assert.ok(!layout.overflow && !layout.headerOverflow && layout.inputWidth > 150 && layout.buttonRight <= layout.width && layout.inputBottom <= layout.height && layout.bodyHeight > 100 && layout.bodyAboveComposer && layout.modesBelowHeader, JSON.stringify(layout));
    for (const layout of layouts) {
      assert.ok(layout.bodyCentered&&layout.cardCentered&&layout.explanationFirst&&layout.fontSize>=18,JSON.stringify(layout));
      if(layout.width>=1280)assert.ok(layout.bodyWidth>=1100&&layout.cardWidth>=1000,JSON.stringify(layout));
    }
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await evaluate('document.getElementById("ai-body").scrollTo({top:0,behavior:"instant"})');
    await delay(350);
    const shot = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, 'mobile.png'), Buffer.from(shot.data, 'base64'));
    await evaluate('document.body.dataset.theme="dark"');
    await delay(250);
    fs.writeFileSync(path.join(OUT,'mobile-dark.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await evaluate('delete document.body.dataset.theme');

    await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    fs.writeFileSync(path.join(OUT, 'desktop.png'), Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));
    const recognitionCancel=await evaluate(`(async()=>{
      let cancelled=false;
      AIAssistant.abort=()=>{if(AIAssistant._abortFn)AIAssistant._abortFn();};
      window.AIScreen={recognize:(_shot,opts)=>new Promise((_resolve,reject)=>opts.onAbort(()=>{cancelled=true;reject(Object.assign(new Error('请求已取消'),{name:'AbortError'}));}))};
      const request=AIUI.runRecognize({dataUrl:'data:image/png;base64,iVBORw0KGgo='});
      document.getElementById('ai-rec-cancel').click();await request;
      return {cancelled,choices:document.querySelectorAll('[data-ai-source]').length,loading:!!document.getElementById('ai-rec-cancel')};
    })()`);
    assert.ok(recognitionCancel.cancelled && recognitionCancel.choices===3 && !recognitionCancel.loading);
    const notePreview=await evaluate(`(()=>{
      window.fixtureNotes={q1:{text:'这是我的手写备注，保存讲解时要保留。',updatedAt:1,versions:[{text:'其他设备的旧版本',updatedAt:1}]},q2:{text:'第二题的原笔记',updatedAt:1}};
      window.app={currentBankId:'fixture',userNotesMap:{fixture:fixtureNotes},getCurrentBankNotes:()=>fixtureNotes,flushSaveBankNotes(){},recordSyncMutation:()=>Date.now(),showToast(){},renderCurrentQuestion(){window.savedNoteHtml=AINotes.render(fixtureNotes.q1.text);}};
      AIUI.renderResult(fixtureResult);document.getElementById('ai-custom-save-note-btn').click();
      const preview=document.getElementById('ai-note-picker-preview');
      return {open:document.getElementById('ai-note-picker-modal').classList.contains('open'),summary:!!preview.querySelector('.ainote-summary'),steps:!!preview.querySelector('.ainote-steps'),table:!!preview.querySelector('table.ainote-options'),editorHidden:document.getElementById('ai-note-picker-textarea').hidden};
    })()`);
    assert.deepEqual(notePreview,{open:true,summary:true,steps:false,table:false,editorHidden:true});
    const allPreview=await evaluate(`(()=>{
      document.querySelector('[data-ai-note-preset="all"]').click();
      const preview=document.getElementById('ai-note-picker-preview');
      return {steps:preview.querySelectorAll('ol.ainote-steps li').length,rows:preview.querySelectorAll('table.ainote-options tbody tr').length};
    })()`);
    assert.deepEqual(allPreview,{steps:2,rows:2});
    await delay(250);
    fs.writeFileSync(path.join(OUT,'note-picker-desktop.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await evaluate('document.querySelector("#ai-note-picker-preview .ainote-steps").scrollIntoView({block:"start",behavior:"instant"})');
    fs.writeFileSync(path.join(OUT,'note-picker-details.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await evaluate('AIUI.closeNotePickerModal();document.getElementById("ai-custom-save-note-btn").click()');
    await delay(250);
    fs.writeFileSync(path.join(OUT,'note-picker-mobile.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));
    const noteControls=await evaluate(`(()=>{
      const preview=document.getElementById('ai-note-picker-preview');
      document.querySelector('[data-ai-note-preset="none"]').click();
      const empty=document.getElementById('ai-note-picker-save-btn').disabled&&!!preview.querySelector('.ainote-empty');
      document.querySelector('[data-ai-note-preset="all"]').click();
      document.querySelector('[data-cid="workedExample"] input').click();
      const removed=!preview.querySelector('.ainote-example');
      document.querySelector('[data-ai-note-view="edit"]').click();
      const editor=document.getElementById('ai-note-picker-textarea');editor.value+='\\n\\n【个人理解】先找两侧压力，再比较。';editor.dispatchEvent(new Event('input'));
      document.querySelector('[data-ai-note-view="preview"]').click();
      const edited=preview.textContent.includes('先找两侧压力，再比较。')&&document.querySelector('[data-ai-note-preset="core"]').disabled;
      const draft=editor.value;document.querySelector('[data-ai-note-preset="core"]').click();const preserved=editor.value===draft;
      document.getElementById('ai-note-picker-reset').click();document.querySelector('[data-ai-note-preset="core"]').click();
      const core=!!preview.querySelector('.ainote-reason') && !!preview.querySelector('.ainote-pitfalls')
        && !preview.querySelector('.ainote-steps,.ainote-options,.ainote-example');
      document.querySelector('[data-ai-note-preset="all"]').click();
      return {empty,removed,edited,preserved,core};
    })()`);
    assert.ok(Object.values(noteControls).every(Boolean));
    const noteSave=await evaluate(`(()=>{
      AIUI.renderResult({json:{summary:'第二题的讲解'},ctx:{bankId:'fixture',questionId:'q2',answered:true}});
      document.getElementById('ai-note-picker-save-btn').click();
      const firstSaved=fixtureNotes.q1.text;
      const pinned=firstSaved.includes('压力差提供推动作用')&&fixtureNotes.q2.text==='第二题的原笔记';
      const manualPreserved=firstSaved.startsWith('这是我的手写备注')&&fixtureNotes.q1.versions[0].text==='其他设备的旧版本';
      const savedCards=savedNoteHtml.includes('ainote-card')&&savedNoteHtml.includes('ainote-steps');
      AIUI.renderResult(fixtureResult);document.getElementById('ai-custom-save-note-btn').click();document.getElementById('ai-note-picker-save-btn').click();
      return {pinned,manualPreserved,savedCards,replaced:(fixtureNotes.q1.text.match(/AI 精讲题眼/g)||[]).length===1,closed:!document.getElementById('ai-note-picker-modal').classList.contains('open')};
    })()`);
    assert.ok(Object.values(noteSave).every(Boolean));
    const guideNote=await evaluate(`(()=>{
      AIUI.renderResult({ctx:{bankId:'fixture',questionId:'guide-note',answered:false},json:{summary:'先比较两端压力',correctReason:'SECRET_CORRECT_REASON',workedExample:'SECRET_ANSWER_EXAMPLE',optionAnalysis:[{key:'A',verdict:'correct',reason:'观察条件'}]}});
      document.getElementById('ai-quick-save-note-btn').click();const text=fixtureNotes['guide-note'].text;
      return !text.includes('SECRET_')&&!text.includes('· 正确')&&text.includes('【解题方向】');
    })()`);
    assert.ok(guideNote);
    await evaluate(`(()=>{const view=document.createElement('div');view.id='saved-note-fixture';view.style.cssText='position:fixed;inset:0;z-index:4000;overflow:auto;padding:16px;background:var(--surface-2);box-sizing:border-box;font-family:var(--font-sans)';view.innerHTML='<div class="analysis-note-card"><div class="analysis-note-header"><b>我的笔记</b></div><div class="analysis-note-body">'+savedNoteHtml+'</div></div>';document.body.appendChild(view);})()`);
    fs.writeFileSync(path.join(OUT,'saved-note-mobile.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await evaluate('document.getElementById("saved-note-fixture").remove()');
    const settingsLayout=await evaluate(`(()=>{
      const panel=document.getElementById('ai-settings-screen');panel.style.display='flex';panel.classList.add('open');
      return {groups:panel.querySelectorAll('.ai-settings-section').length,uniqueIds:Array.from(panel.querySelectorAll('[id]')).length===new Set(Array.from(panel.querySelectorAll('[id]')).map(e=>e.id)).size,save:!!document.getElementById('ai-set-save'),advancedClosed:Array.from(panel.querySelectorAll('details')).every(e=>!e.open)};
    })()`);
    assert.ok(settingsLayout.groups === 3 && settingsLayout.uniqueIds && settingsLayout.save && settingsLayout.advancedClosed);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const settingsFooter=await evaluate(`(()=>{const button=document.getElementById('ai-set-save').getBoundingClientRect();const body=document.querySelector('#ai-settings-screen > .ai-body').getBoundingClientRect();return {visible:button.top>0&&button.bottom<=innerHeight,bodyAboveButtons:body.bottom<=button.top};})()`);
    assert.ok(settingsFooter.visible && settingsFooter.bodyAboveButtons);
    const settingsShot=await cdp('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(OUT,'settings-mobile.png'),Buffer.from(settingsShot.data,'base64'));

    const report = { passed: true, checks: ['Browser fetch completes at DONE', 'Network failure preserves partial explanation', 'Stable stop button retains latest content', 'Followup failure preserves text and unlocks input', 'Retry sends the same question with pinned context', 'Waiting counter and duplicate mode prevention', 'Multiline input and IME protection', 'Responsive layouts at 320/360/390/844/1280', 'Question and explanation details expand correctly', 'Composer shortcuts send once after repeated renders', 'Conversation stays after explanation controls', 'Settings grouping and persistent save controls', 'Cancel recognition returns to image choices', 'Stream completion preserves reading position', 'Input grows with text and returns to one line', 'Note cards preview summary steps and options', 'Note presets and editing preserve manual drafts', 'Note save pins original question and preserves existing notes', 'Guide notes exclude answer-only fields'], interrupted, stopped, followup, retry, waiting, input, readingPosition, inputSizing, interactions, layouts, settingsLayout, settingsFooter, recognitionCancel, notePreview, allPreview, noteControls, noteSave, guideNote };
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (cdp) { try { await cdp('Browser.close'); } catch {} }
    if (ws) ws.close();
    for (const request of pending.values()) clearTimeout(request.timer);
    edge.kill();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
