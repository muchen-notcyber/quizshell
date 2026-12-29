'use strict';
// Real Edge/CDP audit. Uses a temporary browser profile and synthetic data only.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'build_temp', 'audit-20261204');
const phase = process.argv[2] || 'after';
const verify = phase !== 'before';
const delay = ms => new Promise(r => setTimeout(r, ms));

async function auditFixedPractice(cdp, evaluate) {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  return evaluate(`(async () => {
    const el = id => document.getElementById(id);
    const check = (ok, label) => { if (!ok) throw new Error(label); };
    check(!window.__CapsuleLayoutAPI && !el('capsule-layout-edit-menu-btn') && !el('header-layout-settings') &&
      !el('practice-profile-settings') && !el('bank-organizer-modal') && !el('pin-practice-shortcut'), 'DIY entries removed');
    const bank = {id:'fixed-practice-audit', name:'固定布局审计', questions:[
      {id:'q1', question:'测试题一', type:'single', answer:'A', analysis:'详细解析', options:[{key:'A',text:'甲'},{key:'B',text:'乙'}]},
      {id:'q2', question:'测试题二', type:'single', answer:'A', analysis:'详细解析', options:[{key:'A',text:'甲'},{key:'B',text:'乙'}]},
      {id:'q3', question:'测试题三', type:'single', answer:'A', analysis:'详细解析', options:[{key:'A',text:'甲'},{key:'B',text:'乙'}]}
    ], chapters:[]};
    app.banks.push(bank); app.currentBankId=bank.id; app.currentChapterId='all'; app.currentSectionId=null;
    app.filterMode='all'; app.currentList=bank.questions; app.currentIndex=0; app.isReciteMode=false; app.hideRecordsMode=false;
    app.userAnswersMap[bank.id]={}; app.userFsrsMap[bank.id]={}; app.wrongCountsMap[bank.id]={};
    app.applyScopeAndRender(false, {freshScope:true});
    const expanded=()=>el('analysis-collapse-toggle').getAttribute('aria-expanded')==='true';
    app.setPracticeAnalysisMode('manual'); app.handleOptionClick('B');
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    check(!expanded() && el('correct-answer-text').textContent==='A', 'Manual analysis keeps answer visible');
    el('analysis-collapse-toggle').click(); check(expanded(), 'Manual detail disclosure');
    app.autoNextCorrect=true;
    app.currentIndex=1; app.renderCurrentQuestion(); app.setPracticeAnalysisMode('always'); app.handleOptionClick('A');
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const correct = el('options-list').querySelector('.option-item.correct');
    check(expanded() && correct && !correct.querySelector('.option-result') && getComputedStyle(correct,'::after').display==='none', 'Correct option uses only its highlight');
    await new Promise(r=>setTimeout(r,1050));
    check(app.currentIndex===2, 'Always show analysis does not block automatic advance');
    el('question-note-btn').click(); check(el('note-modal').classList.contains('open'), 'Fixed note tool works'); app.closeNoteModal();
    AIAssistant.openSettings();
    check(el('ai-set-duration').value==='0' && el('ai-set-tokens').value==='0' && el('ai-set-idle').value==='300', 'AI defaults');
    el('ai-set-duration').value='12'; el('ai-set-idle').value='600'; el('ai-set-tokens').value='24000';
    el('ai-set-save').click();
    check(AIAssistant.cfg.maxDurationMinutes===12 && AIAssistant.cfg.idleTimeoutSeconds===600 && AIAssistant.cfg.maxTokens===24000, 'AI settings saved');
    AIAssistant.closeSettings();
    // Seed removed preferences to ensure stale customization never moves the fixed UI after restart.
    localStorage.setItem('quiz_capsule_layout_v1', JSON.stringify({bankSide:'right',zones:{top:['filter-favorite'],header:['note'],tools:[],bottom:[]}}));
    localStorage.setItem('quiz_header_layout_v1', JSON.stringify({bankSide:'right',filters:['favorite','all','wrong']}));
    localStorage.setItem('quiz_bank_organization_v1', JSON.stringify({[bank.id]:{alias:'旧别名',pinned:true}}));
    return {diyRemoved:true, learningPreserved:true, aiSettingsSaved:true};
  })()`);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  if (phase === 'packaged' || phase === 'apple') {
    for (const file of ['app.js','ui_refine.js','ui_refine.css']) assert(fs.existsSync(path.join(OUT,phase === 'apple' ? 'apple-www' : 'candidate-www',file)), 'Missing packaged asset: '+file);
  }
  const profile = path.join(OUT, 'edge-' + phase + '-' + Date.now());
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
    let full = path.resolve(ROOT, rel);
    const overlay = phase === 'before' ? path.join(OUT, 'before') : phase === 'packaged' ? path.join(OUT, 'candidate-www') : phase === 'apple' ? path.join(OUT, 'apple-www') : null;
    if (overlay && fs.existsSync(path.join(overlay, rel)) && fs.statSync(path.join(overlay, rel)).isFile()) full = path.join(overlay, rel);
    if (!full.startsWith(ROOT + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404); return res.end();
    }
    res.setHeader('Content-Type', ({ '.js': 'application/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' })[path.extname(full)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(full).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const edge = spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', [
    '--headless=new', '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'
  ], { windowsHide: true, stdio: 'ignore' });
  let ws;
  let closeBrowser;
  const pending = new Map();
  try {
    let port;
    for (let i = 0; i < 100; i++) {
      try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; break; } catch {}
      await delay(100);
    }
    assert(port, 'Edge debugging port');
    // Managed extensions can create welcome pages before the original blank tab.
    // Always create and own our target instead of attaching to an arbitrary page.
    const target = await (await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', {method:'PUT'})).json();
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise(r => ws.addEventListener('open', r, { once: true }));
    let seq = 0;
    const errors = [];
    const httpErrors = [];
    ws.addEventListener('message', e => {
      const msg = JSON.parse(e.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject, timer } = pending.get(msg.id); pending.delete(msg.id); clearTimeout(timer);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
      if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.text + ': ' + (msg.params.exceptionDetails.exception?.description || ''));
      if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400 &&
          ['Document','Script','Stylesheet'].includes(msg.params.type)) {
        httpErrors.push({url:msg.params.response.url,status:msg.params.response.status});
      }
    });
    const cdp = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: '+method)); }, 30000);
      pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
    });
    closeBrowser = () => cdp('Browser.close');
    const evaluate = async expression => {
      const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result?.value;
    };
    await cdp('Runtime.enable');
    await cdp('Network.enable');
    await cdp('Network.setBypassServiceWorker', { bypass: true });
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('quiz_notice_flow_restored_20261031','1');localStorage.setItem('quiz_notice_permanent_agreed','true');localStorage.setItem('quiz_notice_shown_count','2');" });
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port + '/' });
    for (let i = 0; i < 100; i++) {
      if (await evaluate('typeof QuizApp === "function" && !!window.AbyssUI && !window.__SHELL_BOOTSTRAPPING')) break;
      await delay(100);
    }
    const setupExpression = `(() => {
      const bank = {id:'perf-bank',name:'流畅度审计题库', chapters:[],questions:[]};
      for(let c=0;c<200;c++) bank.chapters.push({id:'ch'+c,title:'章节 '+c});
      for(let i=0;i<20000;i++) bank.questions.push({id:'q'+i,chapterId:'ch'+Math.floor(i/100),type:'single',question:'审计题目 '+i,options:[{key:'A',text:'甲'},{key:'B',text:'乙'}],answer:'A',analysis:'测试解析'});
      window.QUESTION_BANKS=[bank];
      if (!window.app) window.app=new QuizApp();
      const a=window.app; a.banks=[bank]; a.currentBankId=bank.id; a.currentChapterId='all'; a.currentSectionId=null; a.filterMode='all';
      a.userAnswersMap[bank.id]={}; a.userFsrsMap[bank.id]={};
      for(let i=0;i<10000;i++) {a.userAnswersMap[bank.id]['q'+i]={answered:true,isCorrect:i%3!==0}; a.userFsrsMap[bank.id]['q'+i]={lastReview:Date.now()-86400000,due:Date.now()-1000,stability:2,difficulty:5,reps:1,state:'review'};}
      a.currentList=bank.questions; a.currentIndex=10000;
      a.renderCurrentQuestion();
      ['app-splash-screen','app-notice-screen','onboarding-screen','shell-empty-state'].forEach(id=>{let e=document.getElementById(id);if(e){e.style.display='none';e.classList.remove('notice-visible','onboarding-visible');}});
      a.emit('bank:switched',{app:a,bankId:bank.id,bank});
      return {questions:bank.questions.length,chapters:bank.chapters.length};
    })()`;
    const setup = await evaluate(setupExpression);
    await delay(1600);
    // The normal bootstrap may show its consent screen after the fixture is installed.
    // Accept it in this isolated test profile before testing page shortcuts/back.
    await evaluate('app.dismissNoticeScreen(); app.finishOnboarding();');
    const examAudit = verify ? await evaluate(`(async () => {
      const a = app;
      const el = id => document.getElementById(id);
      const expect = (value, label) => { if (!value) throw new Error('Desktop mock exam: ' + label); };
      const original = { banks: a.banks, currentBankId: a.currentBankId, currentIndex: a.currentIndex,
        examConfig: a.examConfig, optionShuffle: a.optionShuffle, layout: a.desktopLayout };
      const bank = { id: 'exam-feedback-audit', name: '模拟考测试题库', chapters: [], questions: [] };
      const option = (key, text) => ({ key, text });
      const questions = [
        { id: 'single', type: 'single', options: [option('A', '甲'), option('B', '乙')], answer: 'B' },
        { id: 'judge', type: 'judge', options: [option('A', '正确'), option('B', '错误')], answer: 'False' },
        { id: 'multiple', type: 'multiple', options: [option('A', '甲'), option('B', '乙'), option('C', '丙')], answer: ['A', 'C'] },
        { id: 'indefinite', type: 'indefinite', options: [option('A', '甲'), option('B', '乙')], answer: 'A' }
      ];
      bank.questions = questions.map(q => ({ ...q, question: '模拟考题目 ' + q.id, analysis: '模拟考解析 ' + q.id }));
      const go = id => {
        a.setExamActiveIndex(a.examSession.questions.findIndex(q => q.id === id));
        a.renderExamQuestion();
      };
      const choose = key => el('exam-options-list').querySelector('[data-key="' + key + '"]').click();
      const visible = () => el('exam-review-panel').checkVisibility();
      const open = () => el('quick-exam-btn').click();
      const start = () => el('exam-setup-start').click();
      const layoutModes = [];
      try {
        a.banks = [bank, ...a.banks];
        a.currentBankId = bank.id;
        a.currentIndex = 0;
        a.optionShuffle = true;
        a.examConfig = { scope: 'bank', count: 'all', durationMin: 30, instantFeedback: false };
        a.applyScopeAndRender();
        open();
        expect(el('exam-instant-feedback').checkVisibility() && !el('exam-instant-feedback').checked, 'setting available and off by default');
        start();
        go('single');
        for (const mode of ['full', 'split-analysis', 'split-options']) {
          a.setDesktopLayout(mode, false);
          const workspace = el('exam-card').querySelector('.dl-workspace');
          const practice = el('card-container').querySelector('.dl-workspace');
          const stem = el('exam-question-title').getBoundingClientRect();
          const options = el('exam-options-list').getBoundingClientRect();
          const analysis = workspace.querySelector('.dl-pane-analysis').getBoundingClientRect();
          // 桌面练习默认使用阅读区网格，模考全宽模式沿用透明容器。手动分栏均采用网格。
          expect(getComputedStyle(practice).display === 'grid', mode + ' practice grid');
          const examDisplay = mode === 'full' ? 'contents' : 'grid';
          expect(getComputedStyle(workspace).display === examDisplay, mode + ' exam layout ' + examDisplay);
          expect(el('exam-card').getBoundingClientRect().width > innerWidth * 0.9, mode + ' uses the desktop width');
          expect(options.right <= innerWidth && (mode === 'split-options' ? options.left > stem.left : options.left === stem.left),
            mode + ' option position');
          if (mode === 'split-analysis') expect(analysis.left > options.right, 'analysis column on the right');
          layoutModes.push(mode);
        }
        choose('A');
        choose('B');
        expect(!visible() && a.examSession.answers.single === 'B', 'standard exam answers remain editable and hidden');
        a.exitExam();
        open();
        el('exam-instant-feedback').click();
        expect(a.loadExamConfig().instantFeedback === true, 'setting persisted');
        start();
        expect(a.examSession.instantFeedback && el('exam-timer').textContent !== '--:--', 'feedback session stays timed');
        go('single');
        choose('A');
        expect(visible() && el('exam-result-banner').textContent.includes('回答错误')
          && el('exam-analysis-inner').textContent.includes('模拟考解析 single'), 'single choice immediately shows feedback');
        expect(el('exam-correct-answer').textContent === a.getQuestionDisplayView(bank.questions[0], { mode: 'exam' }).origToDisplay.B
          && el('exam-options-list').querySelector('[data-key="B"]').classList.contains('correct'), 'shuffled correct answer matches the option');
        choose('B');
        expect(a.examSession.answers.single === 'A', 'revealed answer is locked');
        go('judge');
        choose('B');
        expect(visible() && el('exam-result-banner').textContent.includes('回答正确')
          && el('exam-options-list').querySelector('[data-key="B"]').classList.contains('correct'), 'textual judgment answer is graded and highlighted');
        go('multiple');
        expect(!visible() && !el('exam-analysis-inner').textContent && el('exam-multi-submit-btn').disabled, 'fresh question has no feedback');
        choose('A');
        go('single');
        expect(visible(), 'feedback remains visible on revisit');
        go('multiple');
        expect(!visible() && !a.examSession.answers.multiple
          && el('exam-options-list').querySelector('[data-key="A"]').classList.contains('selected'), 'unconfirmed choices survive navigation without grading');
        choose('C');
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        expect(visible() && el('exam-result-banner').textContent.includes('回答正确'), 'Enter submits multiple choice');
        go('indefinite');
        choose('A');
        el('exam-multi-submit-btn').click();
        expect(visible() && a.examSession.answers.indefinite === 'A', 'button submits an indefinite choice');
        expect(Object.keys(a.getCurrentBankAnswers()).length === 0 && a.getExamHistory().length === 0, 'answers stay isolated before final submission');
        el('exam-submit-btn').click();
        el('confirm-btn-ok').click();
        await Promise.resolve(); // 确认按钮通过微任务执行提交回调。
        expect(a.examSession.result.correct === 3 && a.examSession.result.wrong === 1 && a.getExamHistory().length === 1,
          'final score and history use the locked answers');
        a.exitExam();
        open();
        el('exam-instant-feedback').click();
        el('exam-auto-next').click();
        expect(a.loadExamConfig().autoNextCorrect === true, 'auto-next preference persisted');
        start();
        a.examSession.questions = bank.questions.slice();
        go('single');
        choose('A');
        expect(a.examSession.currentIndex === 0 && visible(), 'wrong answer stays with feedback');
        go('judge');
        const judgeIndex = a.examSession.currentIndex;
        choose('B');
        expect(a.examSession.currentIndex === judgeIndex + 1, 'correct judgment advances');
        go('multiple');
        const multiIndex = a.examSession.currentIndex;
        choose('A'); choose('C');
        expect(a.examSession.currentIndex === multiIndex, 'partial selection stays');
        el('exam-multi-submit-btn').click();
        expect(a.examSession.currentIndex === multiIndex + 1, 'correct multiple choice advances after confirmation');
        go('indefinite');
        choose('A');
        el('exam-multi-submit-btn').click();
        expect(a.examSession.currentIndex === bank.questions.length - 1 && visible(), 'last correct answer stays');
        return { layoutModes, standardAndImmediate: true };
      } finally {
        a.banks = original.banks;
        a.currentBankId = original.currentBankId;
        a.currentIndex = original.currentIndex;
        a.examConfig = original.examConfig;
        a.optionShuffle = original.optionShuffle;
        a.saveExamConfig();
        a.setDesktopLayout(original.layout, false);
        a.closeExamSetup();
        a.exitExam();
      }
    })()`) : null;
    const quietLayout = verify ? await evaluate(`(async () => {
      app.setPracticeToolbarOpen(true);
      const toggle=document.getElementById('abyss-sidebar-toggle');
      const container=document.querySelector('.container');
      const dock=document.querySelector('.bottom-dock-wrap');
      const initialWidth=container.getBoundingClientRect().width;
      const initialDockWidth=dock.getBoundingClientRect().width;
      const initialQuestion=app.getCurrentQuestion().id;
      const defaultCollapsed=toggle.getAttribute('aria-expanded')==='false'&&container.getBoundingClientRect().left===0;
      let plans=0;const orig=app.computeBankFsrsPlan;app.computeBankFsrsPlan=function(...args){plans++;return orig.apply(this,args);};
      app.currentIndex++;app.renderCurrentQuestion();await new Promise(requestAnimationFrame);
      const collapsedSkipsWork=plans===0;app.computeBankFsrsPlan=orig;
      app.currentIndex--;app.renderCurrentQuestion();
      toggle.click();
      // The reading desk hides the old companion column. Exercise the shortcuts dialog.
      const help=document.getElementById('keyboard-modal');
      const helpFolded=!help.classList.contains('open');
      document.getElementById('keyboard-help-btn').click();
      await new Promise(requestAnimationFrame);
      const helpAvailable=help.classList.contains('open')&&help.getBoundingClientRect().height>0;
      document.getElementById('keyboard-modal-close').click();
      const helpClosed=!help.classList.contains('open');
      const aside=document.getElementById('abyss-desk-sidebar');
      const expanded=toggle.getAttribute('aria-expanded')==='true'&&aside.getBoundingClientRect().width===268;
      const contentReflows=container.getBoundingClientRect().width<initialWidth&&dock.getBoundingClientRect().width<initialDockWidth&&Math.abs(container.getBoundingClientRect().right-document.documentElement.clientWidth)<1&&Math.abs(dock.getBoundingClientRect().right-document.documentElement.clientWidth)<1;
      const chapters=document.getElementById('abyss-sb-panel-chapters'),sheet=document.getElementById('abyss-sb-panel-sheet');
      const onePanel=!chapters.hidden&&sheet.hidden;
      const chapterTab=document.getElementById('abyss-sb-tab-chapters');chapterTab.focus();
      const index=app.currentIndex;
      chapterTab.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
      const keyboardTabs=chapters.hidden&&!sheet.hidden&&document.activeElement.id==='abyss-sb-tab-sheet'&&app.currentIndex===index;
      document.getElementById('abyss-sb-tab-chapters').click();
      document.getElementById('abyss-sb-chapter-search').value='章节 100';
      document.getElementById('abyss-sb-chapter-search').dispatchEvent(new Event('input'));
      document.getElementById('abyss-sidebar-close').focus();document.getElementById('abyss-sidebar-close').click();
      const closed=aside.getBoundingClientRect().width===0&&document.activeElement===toggle&&localStorage.getItem('quiz_abyss_sidebar_expanded')==='0';
      toggle.click();
      const retained=document.getElementById('abyss-sb-chapter-search').value==='章节 100'&&app.getCurrentQuestion().id===initialQuestion;
      document.getElementById('abyss-sb-chapter-search').value='';document.getElementById('abyss-sb-chapter-search').dispatchEvent(new Event('input'));
      return {defaultCollapsed,collapsedSkipsWork,helpFolded,helpAvailable,helpClosed,expanded,contentReflows,onePanel,keyboardTabs,closed,retained};
    })()`) : null;
    const perf = await evaluate(`(async () => {
      const a=window.app; const time=[]; let planCalls=0,chapterMutations=0;
      const original=a.computeBankFsrsPlan; a.computeBankFsrsPlan=function(...args){planCalls++;return original.apply(this,args);};
      const box=document.getElementById('abyss-sb-chapters'); const mo=new MutationObserver(r=>chapterMutations+=r.length); if(box) mo.observe(box,{childList:true});
      for(let i=0;i<20;i++) { const start=performance.now(); a.currentIndex=10000+i; a.renderCurrentQuestion(); await new Promise(requestAnimationFrame); time.push(performance.now()-start); }
      await new Promise(requestAnimationFrame); mo.disconnect(); a.computeBankFsrsPlan=original;
      time.sort((a,b)=>a-b); return {medianMs:time[10],p95Ms:time[18],planCalls,chapterMutations};
    })()`);
    const search = await evaluate(`(async () => {
      AbyssUI.openCmdk(); const inp=document.getElementById('abyss-cmdk-input'); inp.value='20000';inp.dispatchEvent(new Event('input',{bubbles:true}));
      await new Promise(resolve=>setTimeout(resolve,120));
      const btn=document.querySelector('[data-cmdk-idx="0"]'); if(btn)btn.click();
      return {questionId:app.getCurrentQuestion()?.id,expected:'q19999'};
    })()`);
    await delay(180);
    const sidebar = await evaluate(`(() => {
      app.currentIndex=10000;app.renderCurrentQuestion();AbyssUI.refreshSidebar();
      document.getElementById('abyss-sb-tab-sheet')?.click();
      const btn=document.querySelector('[data-abyss-qidx="10001"]');if(btn)btn.click();
      return {index:app.currentIndex,title:document.getElementById('question-title').textContent,expected:'10001'};
    })()`);
    await evaluate("document.getElementById('abyss-sb-tab-chapters')?.click()");
    const stats = await evaluate(`(() => {
      AbyssUI.openHome();document.getElementById('abyss-kpi-acc').click();
      return {homeOpen:document.getElementById('abyss-home-view').classList.contains('open'),statsOpen:document.getElementById('stats-screen')?.classList.contains('open')};
    })()`);
    await evaluate(`AbyssUI.closeHome(); app.closeStatsScreen();`);
    const interaction = verify ? await evaluate(`(async () => {
      const a=app; a.autoNextCorrect=false;
      // Data mutations refresh cached chapter scores. Only the statistics page computes the full FSRS plan.
      a.currentIndex=10000;a.renderCurrentQuestion(); await new Promise(requestAnimationFrame);
      let plans=0;const orig=a.computeBankFsrsPlan;a.computeBankFsrsPlan=function(...args){plans++;return orig.apply(this,args);};
      a.handleOptionClick('A');await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      const closedHomePlanCalls=plans;
      const answeredTitle=document.querySelector('[data-abyss-ch="ch100"]').title;
      AbyssUI.openHome('today');await new Promise(requestAnimationFrame);
      plans=0;
      a.currentIndex=10001;a.renderCurrentQuestion();
      a.handleOptionClick('A');await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      const answerPlanCalls=plans;
      a.setQuestionCause('q10000','concept');await new Promise(requestAnimationFrame);
      const causeCalls=plans-answerPlanCalls;
      a.userAnswersMap[a.currentBankId].q10000={answered:true,isCorrect:false};
      delete a.userAnswersMap[a.currentBankId].q10001;
      a.emit('backup:applied',{app:a});a.emit('backup:applied',{app:a});await new Promise(requestAnimationFrame);
      const restoredTitle=document.querySelector('[data-abyss-ch="ch100"]').title;
      const restoreCalls=plans-causeCalls-answerPlanCalls;
      AbyssUI.closeHome();
      const beforeStats=plans;
      a.openStatsScreen();
      const statsPlanCalls=plans-beforeStats;
      a.closeStatsScreen();
      a.computeBankFsrsPlan=orig;

      AbyssUI.openHome();const initial=a.currentIndex;
      document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
      const homeKeyBlocked=a.currentIndex===initial;
      AbyssUI.openCmdk();const inp=document.getElementById('abyss-cmdk-input');
      inp.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
      const escapeOnlyTop=document.getElementById('abyss-home-view').classList.contains('open')&&!document.getElementById('abyss-cmdk-overlay').classList.contains('open');
      const backHandled=a.handleBackAction();const homeBackClosed=!document.getElementById('abyss-home-view').classList.contains('open');
      a.examSession={view:'running'};AbyssUI.openHome();AbyssUI.openCmdk();
      const examGuard=!document.getElementById('abyss-home-view').classList.contains('open')&&!document.getElementById('abyss-cmdk-overlay').classList.contains('open');a.examSession=null;
      // Numeric chapter IDs, including zero, are supported by bank import.
      const originalBank=a.banks[0]; const zeroBank={id:'zero',name:'零章',chapters:[{id:0,title:'第零章'}],questions:[{...originalBank.questions[10000],id:'zeroq',chapterId:0}]};
      a.banks.push(zeroBank);a.currentBankId='zero';a.userAnswersMap.zero={};a.currentList=zeroBank.questions;a.currentIndex=0;
      a.emit('bank:switched',{app:a,bank:zeroBank});await new Promise(requestAnimationFrame);
      const zeroChapter=!!document.querySelector('[data-abyss-ch="0"]');
      a.currentBankId=originalBank.id;a.currentList=originalBank.questions;a.currentIndex=10001;a.banks=[originalBank];
      a.emit('bank:switched',{app:a,bank:originalBank});a.renderCurrentQuestion();await new Promise(requestAnimationFrame);
      return {closedHomePlanCalls,answerPlanCalls,answeredTitle,causeCalls,restoreCalls,statsPlanCalls,restoredTitle,homeKeyBlocked,escapeOnlyTop,backHandled,homeBackClosed,examGuard,zeroChapter};
    })()`) : null;
    await delay(100);
    const desktopShot = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, phase + '-desktop.png'), Buffer.from(desktopShot.data, 'base64'));
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await delay(200);
    const mobile = await evaluate(`(async()=>{const a=app;let calls=0;const orig=a.computeBankFsrsPlan;a.computeBankFsrsPlan=function(...args){calls++;return orig.apply(this,args);};for(let i=0;i<5;i++){a.currentIndex=10002+i;a.renderCurrentQuestion();await new Promise(requestAnimationFrame);}a.computeBankFsrsPlan=orig;return {planCalls:calls,bodyWidth:document.body.scrollWidth,viewport:innerWidth};})()`);
    const layouts = [];
    for (const [width,height] of [[390,844],[768,1024],[1024,768],[1119,900],[1120,900],[1200,900],[1440,1000]]) {
      await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      await delay(100);
      layouts.push(await evaluate(`(() => {
        let clippedNumbers=0;
        document.querySelectorAll('.abyss-sb-cell').forEach(el=>{if(!el.getClientRects().length)return;const r=document.createRange();r.selectNodeContents(el);if(r.getBoundingClientRect().width>el.getBoundingClientRect().width+1)clippedNumbers++;});
        return {width:innerWidth,overflow:Math.max(0,document.body.scrollWidth-innerWidth),clippedNumbers};
      })()`));
      if (width===390 || width===1024) {
        const shot=await cdp('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(OUT,phase+'-'+width+'.png'),Buffer.from(shot.data,'base64'));
      }
    }
    const study = verify ? await evaluate(`(async () => {
      const a = app;
      const original = { id: a.getCurrentQuestion().id, index: a.currentIndex, filter: a.filterMode };
      AbyssUI.openHome();
      const resumeText = document.getElementById('abyss-resume-study').textContent;
      document.getElementById('abyss-resume-study').click();
      while (document.body.classList.contains('is-view-transitioning')) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      const resumed = !document.getElementById('abyss-home-view').classList.contains('open') &&
        a.getCurrentQuestion().id === original.id && a.currentIndex === original.index && a.filterMode === original.filter;
      AbyssUI.openHome();
      const removedTools = !document.querySelector('#abyss-start-today-btn, #filter-daily-goal, #drawer-step-advanced, #question-playlist-btn, #playlist-modal');
      const weakToggle = () => document.getElementById('abyss-home-weak-first');
      const defaultWeak = weakToggle().getAttribute('aria-pressed') === 'true';
      weakToggle().click();
      const weakFirst = defaultWeak && weakToggle().getAttribute('aria-pressed') === 'false';
      document.getElementById('abyss-home-weak-first').click();
      AbyssUI.closeHome();
      document.getElementById('filter-all').click();
      document.getElementById('open-sheet-view-btn').click();
      document.querySelector('.sheet-filter-pill[data-filter="wrong"]').click();
      const sheetWrongFilter=a.sheetFilter==='wrong'&&document.getElementById('sheet-fullscreen-overlay').classList.contains('open');
      a.closeSheetFullscreen();
      const qid = a.getCurrentQuestion().id, bid = a.currentBankId;
      a.saveNoteFromInline(qid, '本机版本', {silent:true,rerender:false});
      const remote = {banks:{[bid]:{notes:{[qid]:{text:'另一设备版本',updatedAt:Date.now()+100}}}}};
      a.applyBackupPayload(remote,{mode:'merge'});a.openNoteModal();
      const pickerVisible = !document.getElementById('note-versions').hidden;
      const versionCount = document.querySelectorAll('#note-version-timeline [data-note-version]').length - 1;
      const selectedText = a.getQuestionNote(qid).versions[0].text;
      document.querySelector('[data-note-version="1"]').click();
      const loaded = document.getElementById('note-textarea').value === selectedText;
      a.saveNoteFromModal();a.applyBackupPayload(remote,{mode:'merge'});
      const resolved = a.getQuestionNote(qid).text === selectedText;
      return {resumeText,resumed,removedTools,weakFirst,sheetWrongFilter,pickerVisible,versionCount,loaded,resolved};
    })()`) : null;
    const homeLayouts = [];
    if (verify) {
      for (const [width,height] of [[390,844],[768,1024],[1024,768],[1440,1000]]) {
        await cdp('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:width<600});
        await evaluate('AbyssUI.openHome()');
        await delay(100);
        homeLayouts.push(await evaluate(`(() => {
          const host=document.getElementById('abyss-home-content');
          const resume=document.getElementById('abyss-resume-study');
          return {width:innerWidth,overflow:Math.max(0,host.scrollWidth-host.clientWidth),resumeVisible:resume.getBoundingClientRect().width>0};
        })()`));
        if (width===390 || width===1440) {
          const shot=await cdp('Page.captureScreenshot',{format:'png'});
          fs.writeFileSync(path.join(OUT,'study-home-'+width+'.png'),Buffer.from(shot.data,'base64'));
        }
        await evaluate('AbyssUI.closeHome()');
      }
    }
    const noteLayouts = [];
    if (verify) {
      for (const [width,theme] of [[390,'light'],[390,'dark'],[768,'eye'],[1440,'light']]) {
        await cdp('Emulation.setDeviceMetricsOverride',{width,height:width<600?844:1000,deviceScaleFactor:1,mobile:width<600});
        await evaluate('app.setTheme('+JSON.stringify(theme)+');app.openNoteModal()');
        await delay(100);
        noteLayouts.push(await evaluate(`(() => {
          const box=document.querySelector('#note-modal .modal-dialog');
          const save=document.getElementById('note-save-btn').getBoundingClientRect();
          return {width:innerWidth,theme:app.currentTheme,overflow:Math.max(0,box.scrollWidth-box.clientWidth),saveVisible:save.left>=0&&save.right<=innerWidth&&save.top>=0&&save.bottom<=innerHeight};
        })()`));
        if(width===390&&theme==='light') {
          const shot=await cdp('Page.captureScreenshot',{format:'png'});
          fs.writeFileSync(path.join(OUT,'study-note-390.png'),Buffer.from(shot.data,'base64'));
        }
        await evaluate('app.closeNoteModal()');
      }
    }
    const searchUpgrade = verify ? await evaluate(`(async () => {
      const a=app, bid=a.currentBankId;
      const input=()=>document.getElementById('abyss-cmdk-input');
      const type=async value=>{
        input().value=value;
        input().dispatchEvent(new Event('input',{bubbles:true}));
        // 非空搜索有 80ms 防抖，等待渲染后再读取结果。
        if (value) await new Promise(resolve=>setTimeout(resolve,100));
      };
      const filter=value=>document.querySelector('[data-cmdk-filter="'+value+'"]').click();
      const count=()=>document.querySelectorAll('[data-cmdk-idx]').length;
      a.userFavoritesMap[bid]={q10005:true};
      a.wrongCountsMap[bid]={q10006:1};
      a.saveNoteFromInline('q10007','检索锚点 <b>安全</b>',{silent:true,rerender:false});
      a.getCurrentBank().questions[10008].options[0].text='独有选项needle';
      a.invalidateSearchIndex();
      AbyssUI.openCmdk();await type('独有选项needle');
      const optionSearch=count()===1 && document.querySelector('[data-cmdk-idx]').textContent.includes('#10009');
      await type('检索锚点');
      const noteSearch=count()===1 && document.querySelector('[data-cmdk-idx]').textContent.includes('#10008');
      await type('审计题目 10008');
      const multiToken=count()===1;
      await type('测试解析');
      const initialCount=count(), summary=document.getElementById('abyss-cmdk-summary').textContent;
      document.getElementById('abyss-cmdk-more').click();
      const pagination=initialCount===40&&count()===80&&summary.includes('20000');
      await type('');filter('favorite');
      const favorites=count()===1 && document.querySelector('[data-cmdk-idx]').textContent.includes('#10006');
      const chapter=document.getElementById('abyss-cmdk-chapter');chapter.value='ch0';chapter.dispatchEvent(new Event('change'));
      const combinedEmpty=count()===0;
      chapter.value='all';chapter.dispatchEvent(new Event('change'));filter('note');await type('检索锚点');
      const noteFilter=count()===1;
      filter('all');await type('20000');document.querySelector('[data-cmdk-idx="0"]').click();
      const direct=a.getCurrentQuestion().id==='q19999';
      AbyssUI.openCmdk();
      const recent=document.querySelector('[data-cmdk-idx="0"]').textContent.includes('#20000');
      document.getElementById('abyss-cmdk-clear-recent').click();
      const cleared=JSON.parse(localStorage.getItem('quiz_search_recent_v1_'+bid)||'[]').length===0;
      input().focus();input().dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true}));
      const focusContained=document.activeElement.closest('#abyss-cmdk-overlay')!==null && document.activeElement!==input();
      AbyssUI.closeCmdk();
      const chapterInput=document.getElementById('abyss-sb-chapter-search');chapterInput.value='章节 199';chapterInput.dispatchEvent(new Event('input'));
      const visibleChapters=[...document.querySelectorAll('[data-abyss-ch]')].filter(b=>!b.hidden);
      const chapterSearch=visibleChapters.length===1&&visibleChapters[0].dataset.abyssCh==='ch199';
      a.renderCurrentQuestion();AbyssUI.refreshSidebar();
      const chapterRetained=[...document.querySelectorAll('[data-abyss-ch]')].filter(b=>!b.hidden).length===1;
      chapterInput.value='';chapterInput.dispatchEvent(new Event('input'));
      a.currentIndex=10000;a.renderCurrentQuestion();document.getElementById('abyss-sb-next-unanswered').click();
      const nextUnanswered=a.currentIndex===10001;
      return {optionSearch,noteSearch,multiToken,pagination,favorites,combinedEmpty,noteFilter,direct,recent,cleared,focusContained,chapterSearch,chapterRetained,nextUnanswered};
    })()`) : null;
    const searchLayouts = [];
    if (verify) {
      for (const [width,height,theme] of [[320,640,'light'],[390,844,'light'],[390,420,'dark'],[768,1024,'eye'],[1024,768,'light'],[1440,1000,'dark']]) {
        await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
        await evaluate('app.setTheme('+JSON.stringify(theme)+');document.getElementById("global-search-btn").click();');
        await delay(80);
        searchLayouts.push(await evaluate(`(() => {
          const overlay=document.getElementById('abyss-cmdk-overlay'),box=overlay.querySelector('.abyss-cmdk-box');
          const input=document.getElementById('abyss-cmdk-input');input.value='审计';input.dispatchEvent(new Event('input',{bubbles:true}));
          const r=box.getBoundingClientRect(),list=document.getElementById('abyss-cmdk-list').getBoundingClientRect();
          return {width:innerWidth,height:innerHeight,theme:app.currentTheme,open:overlay.classList.contains('open'),overflow:Math.max(0,box.scrollWidth-box.clientWidth),fits:r.top>=0&&r.bottom<=innerHeight,listHeight:list.height};
        })()`));
        if ((width===390&&height===844)||width===1440) {
          const shot=await cdp('Page.captureScreenshot',{format:'png'});
          fs.writeFileSync(path.join(OUT,'upgrade-search-'+width+'.png'),Buffer.from(shot.data,'base64'));
        }
        await evaluate('AbyssUI.closeCmdk()');
      }
      await evaluate('app.setTheme("light")');
    }
    const boundaryAudit = verify ? await evaluate(`(async () => {
      const a=app;
      AbyssUI.closeHome();a.closeSheetFullscreen();AbyssUI.closeCmdk();
      document.activeElement?.blur();
      window.dispatchEvent(new KeyboardEvent('keydown',{key:'/',bubbles:true,cancelable:true}));
      const unifiedKeyboardSearch=document.getElementById('abyss-cmdk-overlay').classList.contains('open');
      a.closeSheetFullscreen();AbyssUI.closeCmdk();
      const practiceBarRemoved=!document.getElementById('abyss-practice-context');
      AbyssUI.openHome();
      document.getElementById('abyss-set-exam-btn').click();
      const dateInput=document.getElementById('abyss-exam-date-input');dateInput.value='2027-06-18';dateInput.focus();
      a.emit('backup:applied',{app:a});await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
      const homeDraftPreserved=document.getElementById('abyss-exam-date-input').value==='2027-06-18'&&document.activeElement.id==='abyss-exam-date-input';
      AbyssUI.closeHome();
      a.filterMode='wrong';AbyssUI.openCmdk();
      document.querySelector('[data-cmdk-filter="unanswered"]').click();
      const expectedUnanswered=a.getCurrentBank().questions.filter(q=>!a.getCurrentBankAnswers()[q.id]?.answered).length;
      const stableSearchStatus=document.getElementById('abyss-cmdk-summary').textContent.startsWith('找到 '+expectedUnanswered+' 题');
      AbyssUI.closeCmdk();a.filterMode='all';
      const originalBank=a.getCurrentBank(), originalId=a.currentBankId;
      AbyssUI.openCmdk();const input=document.getElementById('abyss-cmdk-input');input.value='20000';input.dispatchEvent(new Event('input',{bubbles:true}));
      const other={id:'boundary-other',name:'另一题库',questions:[{id:'q19999',question:'另一题库同 ID 题目',options:[{key:'A',text:'甲'}],answer:'A'}],chapters:[]};
      a.banks.push(other);a.currentBankId=other.id;a.currentList=other.questions;a.currentIndex=0;a.loadBankData(other.id);
      a.emit('bank:switched',{app:a,bankId:other.id,bank:other});
      await new Promise(requestAnimationFrame);
      const staleSearchClosed=!document.getElementById('abyss-cmdk-overlay').classList.contains('open');
      AbyssUI.closeCmdk();a.currentBankId=originalId;a.currentList=originalBank.questions;a.currentIndex=0;a.renderCurrentQuestion();a.emit('bank:switched',{app:a,bankId:originalId,bank:originalBank});
      return {unifiedKeyboardSearch,practiceBarRemoved,homeDraftPreserved,stableSearchStatus,staleSearchClosed};
    })()`) : null;
    const sidebarLayouts = [];
    const fillLayouts = [];
    const appleLayouts = [];
    if (verify) {
      await evaluate('app.currentIndex=10001;app.renderCurrentQuestion();');
      await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
      const immersiveLayout = await evaluate(`(() => {
        app.syncImmersiveMode(true);
        try {
          const card = document.getElementById('card-container').getBoundingClientRect();
          const area = document.getElementById('practice-main');
          const bounds = area.getBoundingClientRect();
          const dock = document.querySelector('.bottom-dock-wrap').getBoundingClientRect();
          return {left:card.left-bounds.left, top:card.top-bounds.top+area.scrollTop,
            rightGap:bounds.left+area.clientWidth-card.right, dockGap:dock.top-bounds.bottom+parseFloat(getComputedStyle(area).paddingBottom)};
        } finally {
          app.syncImmersiveMode(false);
        }
      })()`);
      assert([immersiveLayout.left-24,immersiveLayout.top-12,immersiveLayout.rightGap-24].every(gap=>Math.abs(gap)<2),
        'immersive card respects the scrolling canvas insets '+JSON.stringify(immersiveLayout));
      assert(immersiveLayout.dockGap>=0 && immersiveLayout.dockGap<=84,'scroll padding clears the bottom dock '+JSON.stringify(immersiveLayout));
      for (const [width,height] of [[1120,780],[1440,1000],[1920,1080]]) {
        await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        for (const theme of ['light','dark','eye']) {
          await evaluate('app.setTheme('+JSON.stringify(theme)+')');
          for (const expanded of [false,true]) {
            await evaluate('app.setPracticeToolbarOpen(true);if(document.body.classList.contains("abyss-sidebar-expanded")!=='+expanded+')document.getElementById("abyss-sidebar-toggle").click();');
            await delay(90);
            sidebarLayouts.push(await evaluate(`(() => {
              const aside=document.getElementById('abyss-desk-sidebar'),container=document.querySelector('.container'),dock=document.querySelector('.bottom-dock-wrap');
              const expanded=document.getElementById('abyss-sidebar-toggle').getAttribute('aria-expanded')==='true';
              const left=expanded?268:0;
              const btn=document.getElementById('abyss-sidebar-toggle').getBoundingClientRect();
              return {width:innerWidth,theme:app.currentTheme,expanded,overflow:Math.max(0,document.body.scrollWidth-innerWidth),aligned:Math.abs(container.getBoundingClientRect().left-left)<1&&Math.abs(dock.getBoundingClientRect().left-left)<1,sidebarVisible:aside.getBoundingClientRect().width>0,toggleVisible:btn.width>0&&btn.left>=0&&btn.right<=innerWidth};
            })()`));
            if(width===1440&&theme==='light') {
              const shot=await cdp('Page.captureScreenshot',{format:'png'});
              fs.writeFileSync(path.join(OUT,'quiet-'+(expanded?'expanded':'collapsed')+'.png'),Buffer.from(shot.data,'base64'));
            }
          }
        }
      }
      for (const width of [1120,1440,1920]) {
        await cdp('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false});
        await evaluate('if(document.body.classList.contains("abyss-sidebar-expanded"))document.getElementById("abyss-sidebar-toggle").click();app.setTheme("light");app.filterMode="all";app.currentList=app.getCurrentBank().questions;app.currentIndex=10001;');
        for (const mode of ['full','split-analysis','split-options']) {
          for (const answered of [false,true]) {
            await evaluate('app.setDesktopLayout('+JSON.stringify(mode)+',false);app.userAnswersMap[app.currentBankId].q10001='+ (answered ? '{answered:true,isCorrect:true,selected:"A"}' : 'undefined') +';app.renderCurrentQuestion();');
            await delay(100);
            fillLayouts.push(await evaluate(`(async () => {
              const card=document.querySelector('.question-card'),main=card.querySelector('.card-main-col');
              await Promise.allSettled([card,main].flatMap(el=>el.getAnimations())
                .filter(animation=>animation instanceof CSSTransition).map(animation=>animation.finished));
              const cr=card.getBoundingClientRect(),mr=main.getBoundingClientRect(),cs=getComputedStyle(card);
              const available=cr.width-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight)-parseFloat(cs.borderLeftWidth)-parseFloat(cs.borderRightWidth);
              const parent=card.parentElement,ps=getComputedStyle(parent);
              const parentContent=parent.clientWidth-parseFloat(ps.paddingLeft)-parseFloat(ps.paddingRight);
              const mode=document.body.dataset.desktopLayout;
              const expectedWidth=parentContent;
              const widthFits=Math.abs(cr.width-expectedWidth)<2;
              const reading=[...main.querySelectorAll('.question-header-zen,#question-title,#options-list,#analysis-panel')]
                .filter(el=>el.getBoundingClientRect().width>0);
              const textMeasure=reading.every(el=>{
                const rect=el.getBoundingClientRect();
                return Math.abs(rect.width-(mr.width-(el.id==='analysis-panel'?42:0)))<2 &&
                  Math.abs((rect.left+rect.right)-(mr.left+mr.right))<2;
              });
              const heightFits=cr.height>0 && Math.abs(cr.height-mr.height)<2 && cr.height<parent.clientHeight;
              return {width:innerWidth,cardWidth:cr.width,expectedWidth,mode,answered:document.getElementById('analysis-panel').classList.contains('show'),widthFits,heightFits,textMeasure,mainFills:Math.abs(mr.width-available)<2,statsInSheet:!document.getElementById('session-panel')&&!!document.getElementById('stats-wrong-num'),overflow:Math.max(0,document.body.scrollWidth-innerWidth)};
            })()`));
            if((width===1440||width===1920)&&mode==='full') {
              const shot=await cdp('Page.captureScreenshot',{format:'png'});
              const prefix=width===1440?'fill-':'fill-1920-';
              fs.writeFileSync(path.join(OUT,prefix+(answered?'answered':'unanswered')+'.png'),Buffer.from(shot.data,'base64'));
            }
            const immersive = await evaluate(`(async () => {
              app.syncImmersiveMode(true);
              try {
                const card = document.getElementById('card-container');
                const main = card.querySelector('.card-main-col');
                await Promise.allSettled(main.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished));
                const css = getComputedStyle(card), bounds = main.getBoundingClientRect();
                const selectors = ['#question-title','#options-list'];
                if (card.querySelector('#analysis-panel.show')) selectors.push('#analysis-panel');
                return {
                  left: bounds.left - parseFloat(css.paddingLeft),
                  right: document.getElementById('practice-main').clientWidth - bounds.right - parseFloat(css.paddingRight),
                  spans: selectors.map(selector => {
                    const r = card.querySelector(selector).getBoundingClientRect();
                    const expectedGap = selector==='#analysis-panel'?21:0;
                    return [r.left - bounds.left - expectedGap, bounds.right - r.right - expectedGap];
                  })
                };
              } finally { app.syncImmersiveMode(false); }
            })()`);
            const label = JSON.stringify({width,mode,answered,immersive});
            assert(Math.abs(immersive.left-24)<2 && Math.abs(immersive.right-24)<2, label);
            if(mode==='full') assert(immersive.spans.flat().every(gap=>Math.abs(gap)<2), label);
          }
        }
      }
      await evaluate('document.getElementById("abyss-sidebar-toggle").click()');
      await evaluate('document.getElementById("abyss-sidebar-toggle").click()');
      await cdp('Page.reload',{ignoreCache:true});
      await delay(1800);
      quietLayout.collapsePersists=await evaluate('!document.body.classList.contains("abyss-sidebar-expanded")&&localStorage.getItem("quiz_abyss_sidebar_expanded")==="0"');
      await evaluate('localStorage.setItem("quiz_abyss_sidebar_expanded","1")');
      await cdp('Page.reload',{ignoreCache:true});
      await delay(1800);
      quietLayout.expandPersists=await evaluate('document.body.classList.contains("abyss-sidebar-expanded")');
    }
    if (phase === 'apple') {
      for (const [width,height,device] of [[390,844,'iPhone'],[820,1180,'iPad'],[1194,834,'iPad'],[1366,1024,'iPad']]) {
        await evaluate('localStorage.setItem("quiz_abyss_sidebar_expanded","0");window.__appleAuditPreviousDocument=true;');
        await cdp('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 ('+device+'; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',platform:device});
        await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});
        await cdp('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
        await cdp('Page.reload',{ignoreCache:true});
        let appleReady=false;
        for(let i=0;i<200;i++) {
          try { appleReady=await evaluate('!window.__appleAuditPreviousDocument&&typeof QuizApp==="function"&&!!window.AbyssUI&&!window.__SHELL_BOOTSTRAPPING'); } catch {}
          if(appleReady) break;
          await delay(100);
        }
        assert(appleReady,'Apple package bootstrap '+JSON.stringify({width,errors}));
        await evaluate(setupExpression);
        await delay(1500);
        await evaluate('app.dismissNoticeScreen();app.finishOnboarding();');
        for(const answered of [false,true]) {
          await evaluate('app.userAnswersMap[app.currentBankId].q10000='+(answered?'{answered:true,isCorrect:true,selected:"A"}':'undefined')+';app.currentIndex=10000;app.renderCurrentQuestion();');
          await delay(120);
          appleLayouts.push(await evaluate(`(() => {
            const card=document.querySelector('.question-card').getBoundingClientRect(),main=document.querySelector('.card-main-col').getBoundingClientRect();
            const toggle=document.getElementById('abyss-sidebar-toggle');
            return {width:innerWidth,answered:document.getElementById('analysis-panel').classList.contains('show'),overflow:Math.max(0,document.body.scrollWidth-innerWidth),wide:innerWidth>=1120,full:card.width>=innerWidth-40,mainWidth:main.width,mainFits:main.right<=card.right&&main.left>=card.left,sidebarCollapsed:toggle.getAttribute('aria-expanded')==='false'};
          })()`));
        }
        if(width>=1120) {
          const works=await evaluate('(()=>{const b=document.getElementById("abyss-sidebar-toggle");b.click();const open=document.getElementById("abyss-desk-sidebar").getBoundingClientRect().width===268;b.click();return open&&b.getAttribute("aria-expanded")==="false";})()');
          assert(works,'iPad sidebar toggle at '+width);
        }
        const shot=await cdp('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(OUT,'apple-'+device+'-'+width+'.png'),Buffer.from(shot.data,'base64'));
      }
    }
    let wrongRecordsAudit = null;
    if (verify) {
      await cdp('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
      wrongRecordsAudit = await evaluate(`(() => {
        const a=app, bank={id:'wrong-records-audit',name:'错题记录检查',chapters:[{id:'c1',title:'第一章'},{id:'c2',title:'第二章'}],questions:[]};
        a.dismissNoticeScreen();a.finishOnboarding();
        for(let i=1;i<=3;i++) bank.questions.push({id:'wr'+i,chapterId:i===3?'c2':'c1',question:'错题记录检查 '+i,type:'single',options:[{key:'A',text:'正确选项'},{key:'B',text:'历史选择'}],answer:'A',analysis:'第 '+i+' 题解析'});
        a.banks.push(bank);a.currentBankId=bank.id;a.currentChapterId='c1';a.currentSectionId=null;a.filterMode='all';a.hideRecordsMode=false;a.isReciteMode=false;
        a.userAnswersMap[bank.id]={};a.wrongCountsMap[bank.id]={};a.userFsrsMap[bank.id]={};
        for(let i=1;i<=3;i++) {a.userAnswersMap[bank.id]['wr'+i]={selected:'B',answered:true,isCorrect:false,wrongCount:i};a.wrongCountsMap[bank.id]['wr'+i]=i;}
        a.emit('bank:switched',{app:a,bankId:bank.id,bank});a.setFilter('wrong');
        const read=()=>({id:a.getCurrentQuestion()?.id,answer:document.getElementById('user-answer-text').textContent,shown:document.getElementById('analysis-panel').classList.contains('show'),label:document.getElementById('hide-records-text').textContent});
        const initialHidden=!read().shown&&read().label==='显示全部记录';
        document.getElementById('toggle-hide-records-btn').click();
        a.currentIndex=1;a.renderCurrentQuestion();
        const next=read(),nextShown=next.id==='wr2'&&next.shown&&next.answer==='B'&&next.label==='隐藏全部记录';
        a.currentChapterId='all';a.setFilter('wrong',{fresh:true});
        a.wrongCountFilter='3+';a.applyScopeAndRender(false);
        const outside=read(),outsideShown=outside.id==='wr3'&&outside.shown&&outside.answer==='B';
        a.wrongCountFilter='all';a.applyScopeAndRender(false);
        document.getElementById('toggle-hide-records-btn').click();
        const allHidden=a.currentList.length===3&&a.currentList.every(q=>a.isQuestionRecordHidden(q.id))&&!read().shown;
        document.getElementById('toggle-hide-records-btn').click();a.currentIndex=1;a.renderCurrentQuestion();
        return {initialHidden,nextShown,outsideShown,allHidden,overflow:Math.max(0,document.body.scrollWidth-innerWidth)};
      })()`);
      for (const name of ['initialHidden','nextShown','outsideShown','allHidden']) assert(wrongRecordsAudit[name], 'mobile wrong records: '+name);
      assert.equal(wrongRecordsAudit.overflow,0,'mobile wrong records overflow');
      await delay(500);
      wrongRecordsAudit.pageVisible=await evaluate('document.getElementById("app-notice-screen").style.display==="none"&&document.getElementById("analysis-panel").checkVisibility()');
      assert(wrongRecordsAudit.pageVisible,'mobile wrong records page is visible');
      const shot=await cdp('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(path.join(OUT,'wrong-records-mobile.png'),Buffer.from(shot.data,'base64'));
    }
    const headerLayouts = [];
    if (verify) {
      for (const [width,height] of [[320,640],[390,844],[768,1024],[1024,768],[1440,1000]]) {
        await cdp('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:width<1100});
        await delay(100);
        const layout = await evaluate(`(() => {
          const row=document.querySelector('.header-main-row');
          return {width:innerWidth, overflow:Math.max(0,document.documentElement.scrollWidth-innerWidth),
            fixed:row.firstElementChild.matches('.bank-selector-wrap') &&
            [...document.querySelector('.header-sub-row .pill-group').children].filter(el=>el.matches('button')).slice(0,3).map(b=>b.id).join()==='filter-all,filter-wrong,filter-favorite'};
        })()`);
        assert(layout.fixed && layout.overflow===0, 'Fixed header fits '+JSON.stringify(layout));
        headerLayouts.push(layout);
      }
    }
    const fixedPractice = verify ? await auditFixedPractice(cdp, evaluate) : null;
    let offlineAudit = null;
    if (verify) {
      await cdp('Network.setBypassServiceWorker', {bypass:false});
      const installed = await evaluate(`Promise.race([
        navigator.serviceWorker.ready.then(reg=>({active:!!reg.active,controlled:!!navigator.serviceWorker.controller})),
        new Promise((_,reject)=>setTimeout(()=>reject(new Error('Service Worker install timeout')),15000))
      ])`);
      assert(installed.active, 'offline worker installed');
      await evaluate('window.__offlinePreviousDocument=true');
      await cdp('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
      try {
        await cdp('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/index.html?audit=offline'});
        let ready=false;
        for(let i=0;i<150;i++) {
          try { ready=await evaluate('!window.__offlinePreviousDocument&&typeof QuizApp==="function"&&!!window.AbyssUI&&!window.__SHELL_BOOTSTRAPPING'); } catch {}
          if(ready) break;
          await delay(100);
        }
        assert(ready,'offline page bootstrap');
        await evaluate(setupExpression);
        offlineAudit=await evaluate(`(()=>{
          app.dismissNoticeScreen();app.finishOnboarding();app.currentIndex=15000;app.renderCurrentQuestion();app.handleOptionClick('A');
          const row=document.querySelector('.header-main-row');
          const filterOrder=()=>[...document.querySelector('.header-sub-row .pill-group').children].filter(el=>el.matches('button')).slice(0,3).map(button=>button.id).join();
          const headerRestored=row.firstElementChild.matches('.bank-selector-wrap')&&filterOrder()==='filter-all,filter-wrong,filter-favorite';
          const practiceRestored=app.practiceAnalysisMode==='always'&&document.querySelector('#practice-analysis-mode').value==='always';
          const aiRestored=AIAssistant.cfg.maxDurationMinutes===12 && AIAssistant.cfg.idleTimeoutSeconds===600 && AIAssistant.cfg.maxTokens===24000;
          const diyRemoved=!window.__CapsuleLayoutAPI && !document.getElementById('practice-profile-settings');
          return {controlled:!!navigator.serviceWorker.controller,offline:!navigator.onLine,headerRestored,practiceRestored,aiRestored,diyRemoved,
            question:app.getCurrentQuestion().id,answered:app.userAnswersMap[app.currentBankId].q15000?.answered===true};
        })()`);
        assert(offlineAudit.controlled&&offlineAudit.offline&&offlineAudit.answered&&offlineAudit.question==='q15000','offline answer flow');
        assert(offlineAudit.headerRestored && offlineAudit.diyRemoved, 'Old DIY preferences cannot change fixed layout');
        assert(offlineAudit.practiceRestored && offlineAudit.aiRestored, 'Analysis and AI settings survive offline restart');
      } finally {
        await cdp('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
      }
    }
    const report = { phase, setup, examAudit, quietLayout, sidebarLayouts, fillLayouts, appleLayouts, perf, search, sidebar, stats, interaction, mobile, layouts, study, homeLayouts, noteLayouts, searchUpgrade, searchLayouts, boundaryAudit, wrongRecordsAudit, headerLayouts, fixedPractice, offlineAudit, httpErrors, errors };
    fs.writeFileSync(path.join(OUT, phase + '.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (verify) {
      Object.entries(quietLayout).forEach(([name,ok])=>assert(ok,'quiet layout: '+name));
      sidebarLayouts.forEach(l=>{assert.equal(l.overflow,0,'sidebar overflow '+JSON.stringify(l));assert(l.aligned&&l.toggleVisible,'sidebar layout '+JSON.stringify(l));assert.equal(l.sidebarVisible,l.expanded);});
      fillLayouts.forEach(l=>{assert(l.widthFits&&l.mainFills&&l.heightFits&&l.statsInSheet,'collapsed desktop sidebar must use the available width '+JSON.stringify(l));assert.equal(l.overflow,0,'practice layout overflow');if(l.mode==='full')assert(l.textMeasure,'满幅布局的题干与选项铺满画布，解析区两侧各内缩 21px '+JSON.stringify(l));});
      appleLayouts.forEach(l=>{assert.equal(l.overflow,0,'Apple page overflow '+JSON.stringify(l));assert(l.mainFits&&l.sidebarCollapsed,'Apple layout '+JSON.stringify(l));if(l.wide)assert(l.full,'wide iPad fills window '+JSON.stringify(l));});
      assert.equal(search.questionId, search.expected, 'numeric search must reach the requested question');
      assert.equal(sidebar.index, 10001, 'sidebar click must navigate');
      assert(sidebar.title.includes('10001'), 'sidebar must actually render the selected question');
      assert.equal(stats.homeOpen, false, 'statistics action must close home');
      assert.equal(mobile.planCalls, 0, 'hidden sidebar must not calculate FSRS');
      assert.equal(perf.planCalls, 0, 'navigation must reuse FSRS plan');
      assert.equal(perf.chapterMutations, 0, 'navigation must preserve unchanged chapter DOM');
      assert.equal(interaction.closedHomePlanCalls, 0, 'closed home must not calculate FSRS during practice');
      assert.equal(interaction.answerPlanCalls, 0, 'answer must not calculate FSRS on the home page');
      assert(interaction.answeredTitle.includes('1%'), 'answer must refresh chapter mastery');
      assert.equal(interaction.causeCalls, 0, 'cause changes must not calculate FSRS on the home page');
      assert.equal(interaction.restoreCalls, 0, 'backup events must not calculate FSRS on the home page');
      assert.equal(interaction.statsPlanCalls, 1, 'statistics must calculate FSRS once');
      assert(interaction.restoredTitle.includes('0%'), 'restored answers must refresh mastery');
      for (const name of ['homeKeyBlocked','escapeOnlyTop','backHandled','homeBackClosed','examGuard','zeroChapter']) assert(interaction[name], name);
      assert.equal(errors.length, 0, 'no browser exceptions');
      assert.equal(httpErrors.length, 0, 'no failed page/script/stylesheet responses');
      layouts.forEach(l=>{assert.equal(l.overflow,0,'page overflow at '+l.width);assert.equal(l.clippedNumbers,0,'clipped question numbers at '+l.width);});
      for (const name of ['resumed','removedTools','weakFirst','sheetWrongFilter','pickerVisible','loaded','resolved']) assert(study[name], 'study action: '+name);
      assert(study.resumeText.includes('继续练习'), 'clear learning actions');
      assert.equal(study.versionCount,2,'retain both note versions');
      homeLayouts.forEach(l=>{assert.equal(l.overflow,0,'home overflow at '+l.width);assert(l.resumeVisible);});
      noteLayouts.forEach(l=>{assert.equal(l.overflow,0,'note overflow at '+l.width+' '+l.theme);assert(l.saveVisible,'note save button accessible');});
      Object.entries(searchUpgrade).forEach(([name,ok])=>assert(ok,'search upgrade: '+name));
      Object.entries(boundaryAudit).forEach(([name,ok])=>assert(ok,'boundary audit: '+name));
      searchLayouts.forEach(l=>{assert(l.open,'shared search entry');assert.equal(l.overflow,0,'search overflow at '+l.width);assert(l.fits,'search fits at '+l.width+'x'+l.height);assert(l.listHeight>35,'search results remain usable');});
    }
  } finally {
    // Edge may hand off from its launcher PID; closing only the spawned process
    // can leave the actual headless browser and its profile locked in the background.
    if (closeBrowser && ws?.readyState === WebSocket.OPEN) {
      await Promise.race([closeBrowser().catch(() => {}), delay(1000)]);
    }
    if (ws) ws.close();
    for (const item of pending.values()) clearTimeout(item.timer);
    edge.kill(); server.closeAllConnections(); await new Promise(r => server.close(r));
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
