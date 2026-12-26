'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withBrowserAudit } = require('./browser_audit_session');
const { practiceBank } = require('./fixtures/practice');
const out = path.resolve(__dirname, '../build_temp/v3-completion');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

withBrowserAudit(out, async ({ cdp, evaluate, pageErrors, baseUrl }) => {
  const banks = Array.from({ length: 6 }, (_, i) => ({ ...practiceBank('v3-' + i, 30, 'plain'), name: ['轮机工程基础', '航海学与船舶操纵', '船舶电气设备', '英语专项训练', '安全管理与法规', '超长名称的合成验收题库，用于核对书封换行及按钮遮挡'][i] }));
  banks[0].chapters = [{ id: 'c1', title: '第一章 运行原理' }, { id: 'c2', title: '第二章 维护管理' }, { id: 'c3', title: '第三章 应急操作' }];
  banks[0].questions.forEach((q, i) => { q.chapterId = 'c' + (Math.floor(i / 10) + 1); });
  banks[0].questions.push({ id: 'blank', chapterId: 'c3', type: 'blank', question: '系统运行需要 {{b0}}；窄屏长答案 {{b1}}。', blanks: ['稳定压力', '一段用于验证真实占位和换行的较长答案。'.repeat(4)], answer: '稳定压力；长答案', options: [], analysis: '合成背诵样本。' });
  let phase = 'launch';
  const results = [], shots = [];
  const run = fn => evaluate('(' + fn + ')()');
  const shot = async name => { const { data } = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64')); shots.push(name); };
  const click = async selector => {
    const p = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) throw Error('Missing '+${JSON.stringify(selector)}); el.scrollIntoView({block:'center'}); const r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...p });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...p });
  };
  const key = async value => { await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: value }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: value }); };
  const box = selector => evaluate(`(() => {const e=document.querySelector(${JSON.stringify(selector)}),r=e.getBoundingClientRect(),s=getComputedStyle(e);return {x:r.x,y:r.y,w:r.width,h:r.height,display:s.display,bg:s.backgroundImage,columns:s.gridTemplateColumns,overflow:s.overflowY,animation:s.animationName,transform:s.transform};})()`);
  try {
    await cdp('Page.navigate', { url: baseUrl + '/index.html' });
    for (let i = 0; i < 100 && !await evaluate('Boolean(window.app && window.AbyssUI)'); i++) await delay(100);
    await delay(700);
    await evaluate(`(() => {
      ['app-splash','app-notice-screen','onboarding-screen'].forEach(id=>{const el=document.getElementById(id);el?.classList.remove('open','notice-visible','onboarding-visible');if(el)el.style.display='none';});
      app.banks=${JSON.stringify(banks)};app.currentBankId='v3-0';app.currentChapterId='all';app.currentSectionId=null;app.filterMode='all';
      app.banks.forEach((b,i)=>{app.loadBankData(b.id);app.userAnswersMap[b.id]={};b.questions.slice(0,24-i*3).forEach((q,j)=>app.userAnswersMap[b.id][q.id]={answered:true,isCorrect:j%5!==0,selected:'A',updatedAt:Date.now()});});
      app.wrongCountsMap['v3-0']={q0:2,q5:1,q10:1,q15:1,q20:1};app.userFsrsMap['v3-0']={q0:{lastReview:Date.now()-86400000,due:Date.now()-1000},q1:{lastReview:Date.now()-86400000,due:Date.now()-1000},q2:{lastReview:Date.now(),due:Date.now()+86400000},retired:{lastReview:Date.now(),due:1}};
      app.dailyGoal=40;app.dailyStatsMap={};for(let i=13;i>=0;i--){const d=new Date();d.setDate(d.getDate()-i);const k=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');app.dailyStatsMap[k]={a:20+i,c:Math.round((20+i)*.8)};}
      const ids=app.banks[0].questions.filter(q=>q.type==='single').slice(0,10).map(q=>q.id);
      app.saveExamHistory([50,70,90].map((score,i)=>({id:'v3-exam-'+i,score,total:10,correct:score/10,wrong:10-score/10,blank:0,usedSec:1800,t:Date.now()-(2-i)*86400000,scopeName:'合成全卷考试',questionIds:ids,answers:Object.fromEntries(ids.map((id,j)=>[id,j<score/10?'A':'B']))})));
      app.applyScopeAndRender(false,{freshScope:true});app.autoNextCorrect=false;app.setUiEdition('classic');AbyssUI.closeHome();AbyssUI.setMotionLevel('full');
    })()`);

    for (const width of [390, 1440]) for (const theme of ['light', 'dark']) {
      const name = width + '-' + theme;
      await cdp('Emulation.setDeviceMetricsOverride', { width, height: width === 390 ? 844 : 900, deviceScaleFactor: 1, mobile: width === 390 });
      await evaluate(`app.setTheme('${theme}');true`);
      phase = name + '/stats';
      const stage = await evaluate(`(() => { window.__statsPlanCalls=0;window.__originalPlan=app.computeBankFsrsPlan;app.computeBankFsrsPlan=function(...args){__statsPlanCalls++;return __originalPlan.apply(this,args);};const finish=app.openStatsScreen({shared:true});const before=app.dom.statsBody.children.length,earlyPlanCalls=__statsPlanCalls;finish();return {before,earlyPlanCalls,staged:typeof finish==='function'}; })()`);
      assert.deepEqual(stage, { before: 1, earlyPlanCalls: 0, staged: true });
      await delay(550);
      assert.equal(await evaluate('__statsPlanCalls'), 1);
      await evaluate('app.computeBankFsrsPlan=__originalPlan;true');
      assert.equal(await evaluate("document.querySelectorAll('#stats-body template[data-stats-curve]').length"), 0);
      const stats = await run(() => ({ rings: document.querySelectorAll('.stats-dual-ring circle').length, diameter: document.querySelector('.stats-dual-ring').getBoundingClientRect().width, kpis: [...document.querySelectorAll('.stats-kpi-bento strong')].map(e => e.textContent), days: document.querySelectorAll('.stats-bar-col').length, banks: document.querySelectorAll('.stats-bank-mastery-item').length, overflow: document.querySelector('#stats-body').scrollWidth - document.querySelector('#stats-body').clientWidth }));
      assert.equal(stats.rings, 4); assert.equal(stats.diameter, 132); assert.equal(stats.kpis[2], '5'); assert.equal(stats.kpis[3], '2'); assert.equal(stats.days, 14); assert.equal(stats.banks, 6); assert(stats.overflow <= 1, JSON.stringify(stats));
      const hero = await box('.stats-hero-card'), kpi = await box('.stats-kpi-bento');
      if (width > 900) { assert(Math.abs(hero.w / kpi.w - 1.15) < .02); assert(Math.abs(hero.y - kpi.y) < 1); }
      else assert(kpi.y >= hero.y + hero.h);
      await shot(name + '-stats');
      await click('.stats-bar-col:last-child');
      const bubble = await run(() => { const chart = document.querySelector('.stats-bar-chart'), b = chart.querySelector('output'); return { hidden: b.hidden, left: parseFloat(b.style.left), text: b.textContent, dim: getComputedStyle(chart.querySelector('.stats-bar-col:not(.is-inspected) .stats-bar-stack')).opacity }; });
      await delay(200);
      assert(!bubble.hidden && bubble.left >= 16 && bubble.left <= 84 && bubble.text.includes('做 20 题'), JSON.stringify(bubble));
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.stats-bar-col:not(.is-inspected) .stats-bar-stack')).opacity"), '.36'.replace(/^\./, '0.'));
      await shot(name + '-bars');
      for (const selector of ['.stats-trend-chart', '.stats-fsrs-plot']) {
        // Pointer selection must survive the browser's subsequent focusin event.
        const target = await evaluate(`(() => {const c=document.querySelector('${selector}');c.blur();c.scrollIntoView({block:'center'});const r=c.getBoundingClientRect(),points=JSON.parse(c.dataset.statsPoints);return {x:r.left+r.width*.85,y:r.top+r.height*.5,index:points.reduce((best,p,i)=>Math.abs(p.x-85)<Math.abs(points[best].x-85)?i:best,0)};})()`);
        if (width === 390) {
          await cdp('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x:target.x,y:target.y}]});
          await cdp('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
        } else {
          await cdp('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,x:target.x,y:target.y});
          await cdp('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,x:target.x,y:target.y});
        }
        assert.equal(await evaluate(`Number(document.querySelector('${selector}').dataset.statsIndex)`), target.index, 'Pointer selection must survive focus');
        await evaluate(`document.querySelector('${selector}').scrollIntoView({block:'center'});document.querySelector('${selector}').focus({preventScroll:true});true`);
        await key('End');
        const curve = await evaluate(`(() => { const c=document.querySelector('${selector}'),p=c.querySelector('.stats-curve-probe');return {hidden:p.hidden,index:Number(c.dataset.statsIndex),count:JSON.parse(c.dataset.statsPoints).length,line:getComputedStyle(p.querySelector('.stats-curve-crosshair')).borderLeftWidth,dot:p.querySelector('.stats-curve-snap').getBoundingClientRect().width,text:p.textContent,gradient:!!c.querySelector('polygon[fill^="url"]')};})()`);
        assert(!curve.hidden && curve.index === curve.count - 1 && curve.line === '1px' && curve.dot === 10 && curve.gradient, JSON.stringify(curve));
        await key('ArrowLeft'); assert.equal(await evaluate(`Number(document.querySelector('${selector}').dataset.statsIndex)`), curve.count - 2);
        await shot(name + (selector.includes('fsrs') ? '-fsrs' : '-trend'));
      }
      await evaluate('app.closeStatsScreen();true');

      phase = name + '/shelf';
      await evaluate("AbyssUI.openHome('lobby');true"); await delay(300);
      const shelf = await box('.abyss-shelf-grid'), card = await box('.abyss-shelf-card');
      assert.equal(shelf.columns.split(' ').length, width === 390 ? 1 : 3);
      assert.equal(Math.round((await box('.book-mastery-ring')).w), 44);
      const book = await run(() => { const c = document.querySelector('.abyss-shelf-card'); return {spine:getComputedStyle(c,'::before').width,watermark:getComputedStyle(c.querySelector('.book-watermark')).fontSize,opacity:getComputedStyle(c.querySelector('.book-watermark')).opacity,overflow:c.scrollWidth-c.clientWidth,current:c.classList.contains('is-current')}; });
      assert.equal(book.spine, '7px'); assert.equal(book.watermark, '96px'); assert.equal(book.opacity, '0.045'); assert(book.current && book.overflow <= 1, JSON.stringify(book));
      await shot(name + '-shelf');
      if (width >= 960) {
        await cdp('Input.dispatchMouseEvent', {type:'mouseMoved',x:2,y:2}); await delay(400);
        const point = await evaluate('(()=>{const r=document.querySelector(".abyss-shelf-card").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()');
        await cdp('Input.dispatchMouseEvent', {type:'mouseMoved',...point}); await delay(270);
        const hover = await run(() => { const card=document.querySelector('.abyss-shelf-card'),m=new DOMMatrixReadOnly(getComputedStyle(card).transform),go=new DOMMatrixReadOnly(getComputedStyle(card.querySelector('.shelf-continue')).transform);return {lift:m.m42,angle:Math.atan2(m.m12,m.m11)*180/Math.PI,arrow:go.m41}; });
        assert(Math.abs(hover.lift+5)<.1 && Math.abs(hover.angle+.3)<.01 && Math.abs(hover.arrow-4)<.1, JSON.stringify(hover));
        await shot(name + '-shelf-hover');
        await cdp('Input.dispatchMouseEvent', {type:'mouseMoved',x:2,y:2});
      }
      await evaluate('AbyssUI.closeHome();true');

      phase = name + '/exam';
      await evaluate("app.openExamRecord('v3-exam-0','result');true"); await delay(1100);
      const report = await box('.exam-result-window'), summary = await box('.exam-report-summary'), detail = await box('.exam-report-detail');
      assert.equal((await box('#exam-score-circle')).w, 158);
      if (width > 900) { assert(report.w > 1100); assert.equal(Math.round(summary.w), 380); assert(Math.abs(detail.y - summary.y) < 1); }
      else assert(detail.y >= summary.y + summary.h - 1);
      const list = await box('.exam-result-q-list'); assert.equal(list.overflow, 'visible');
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.exam-result-q-list')).maxHeight"), 'none');
      await shot(name + '-exam');
      await click('[data-result-filter="all"]'); await delay(200);
      assert.equal(await evaluate("document.querySelectorAll('.exam-result-q-row').length"), 10);
      await click('.exam-result-q-row'); await delay(100);
      assert.equal(await evaluate('app.examSession.view'), 'review');
      await evaluate('app.exitExam();app.openExamSetup("history");app.renderExamHistoryList();AbyssUI.syncSegSliders(false);true'); await delay(200);
      const badges = await run(() => [...document.querySelectorAll('.abyss-exam-score-badge')].map(e => ({ w:e.getBoundingClientRect().width, bg:getComputedStyle(e).backgroundImage, color:getComputedStyle(e).getPropertyValue('--history-ring-color').trim() })));
      assert.equal(badges.length, 3); assert(badges.every(e => Math.abs(e.w - 48) < .1 && e.bg.includes('conic-gradient')), JSON.stringify(badges));
      await click('[data-history-filter="failed"]'); await delay(340);
      assert.equal(await evaluate('document.querySelectorAll(".abyss-exam-rec-card").length'), 1);
      assert(await evaluate('Boolean(document.querySelector("#exam-history-filters .abyss-seg-slider.is-ready"))'));
      await shot(name + '-history');
      await evaluate("app.examHistoryFilter='all';app.closeExamSetup();true");

      phase = name + '/details';
      await evaluate(`(() => { app.currentIndex=0;app.renderCurrentQuestion();app.userNotesMap[app.currentBankId][app.getCurrentQuestion().id]={text:'当前笔记',updatedAt:Date.now(),versions:[{text:'设备甲版本',updatedAt:Date.now()-2000},{text:'设备乙版本',updatedAt:Date.now()-1000}]};app.openNoteModal(); })()`);
      assert.equal(await evaluate('document.querySelectorAll(".note-ver-node").length'), 3);
      await evaluate("app.dom.noteTextarea.value='尚未保存的草稿';app.dom.noteTextarea.dispatchEvent(new Event('input',{bubbles:true}));true");
      await click('[data-note-version="1"]');
      assert(await evaluate('app.dom.confirmModal.classList.contains("open")'));
      await click('#confirm-btn-cancel'); assert.equal(await evaluate('app.dom.noteTextarea.value'), '尚未保存的草稿');
      await click('[data-note-version="1"]'); await click('#confirm-btn-ok'); await delay(80);
      assert.equal(await evaluate('app.dom.noteTextarea.value'), '设备甲版本');
      assert(await evaluate('document.querySelector("#note-save-state").classList.contains("is-dirty")'));
      await shot(name + '-notes');
      await evaluate('app.saveNoteFromModal();true');

      await evaluate('app.openSettingsDrawer();document.querySelector(".set-acc[data-acc=rate] .set-acc-head").click();app.setSpeechRate(.5);true'); await delay(300);
      const slow = await box('.speech-rate-lens');
      await click('[data-speech-rate="1.0"]'); await delay(310);
      const fast = await box('.speech-rate-lens'); assert(fast.x > slow.x + slow.w * 2.8);
      assert.equal(await evaluate('document.querySelector("#speech-rhythm-rate").textContent'), '1x');
      await click('.set-acc[data-acc="font"] .set-acc-head');
      for (const scale of [.88, 1.15, 1.55, 2.05]) {
        await click('[data-content-font="' + scale + '"]');
        const size = await evaluate('parseFloat(getComputedStyle(document.querySelector(".font-preview-stem")).fontSize)');
        assert(Math.abs(size - 13 * scale) < .1);
      }
      await shot(name + '-font');
      await evaluate('app.setContentFontScale(1.15);app.closeSettingsDrawer();app.openLanSyncModal();app.switchLanSyncTab("join");document.querySelector("#lan-sync-advanced-details").open=true;true');
      await click('#lan-sync-join-pin'); await cdp('Input.insertText', { text: '4829' });
      assert.equal(await evaluate('document.querySelector("#lan-sync-join-pin").value'), '4829');
      assert.equal(await evaluate('[...document.querySelectorAll(".lan-otp-visual .lan-otp-cell")].map(e=>e.textContent).join("")'), '4829');
      await evaluate('app.setLanSyncStatus("join","正在搜索附近设备…","");true');
      assert.equal(await evaluate('getComputedStyle(document.querySelector("#lan-sync-join-status"),"::before").animationName'), 'v3-sonar');
      await shot(name + '-pair');
      await evaluate('app.setLanSyncStatus("join","已取消","");app.closeLanSyncModal();app.openOnboarding();app.onboardingPage=1;app.updateOnboardingUI();true'); await delay(360);
      assert.equal(await evaluate('document.querySelectorAll(".onboarding-dot.done").length'), 1);
      assert.equal(await evaluate('getComputedStyle(document.querySelector(".onboarding-dot")).height'), '4px');
      await shot(name + '-onboarding');
      await evaluate('app.finishOnboarding();true'); await delay(360);

      await evaluate('app.getCurrentBank().isEnglish=true;app.userVocabList=[{word:"vessel",meaning:"船舶",addedAt:Date.now(),tags:[]}];app.openVocabModal();app.toggleVocabSelectMode(true);true'); await delay(350);
      assert.equal(await evaluate('document.querySelector("#vocab-select-bar").inert'), false);
      assert.equal((await box('#vocab-select-bar')).transform, 'matrix(1, 0, 0, 1, 0, 0)');
      await shot(name + '-vocab-dock');
      await evaluate('app.toggleVocabSelectMode(false);true'); await delay(350);
      assert.equal(await evaluate('document.querySelector("#vocab-select-bar").inert'), true);
      await evaluate('app.closeVocabModal();app.getCurrentBank().isEnglish=false;[...(app._toastStack||[])].forEach(t=>t.remove(true));app.currentIndex=30;app.renderCurrentQuestion();true'); await delay(150);
      const beforeBlank = await box('#question-title');
      await click('.rp-blank'); await delay(360);
      const afterBlank = await box('#question-title');
      assert.equal(afterBlank.h, beforeBlank.h); assert.equal(afterBlank.w, beforeBlank.w);
      assert.equal(await evaluate('document.querySelector(".rp-blank-a").getAttribute("aria-hidden")'), 'false');
      await shot(name + '-recite');
      await evaluate('app.currentIndex=0;app.renderCurrentQuestion();app.visitScopeIndex(3);true'); await delay(180);
      assert.equal(await evaluate('document.querySelector("#practice-return-pill").hidden'), false);
      assert((await evaluate('document.querySelector("#practice-return-pill").textContent')).includes('第 1 题'));
      await shot(name + '-return');
      await evaluate('document.querySelector("#practice-return-pill").focus({preventScroll:true});true');
      await cdp('Input.dispatchKeyEvent', {type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
      await cdp('Input.dispatchKeyEvent', {type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
      assert.equal(await evaluate('app.currentIndex'), 3, 'Tab from return pill must move focus without jumping to an unanswered question');
      await evaluate('document.querySelector("#practice-return-pill").focus({preventScroll:true});true');
      await cdp('Input.dispatchKeyEvent', {type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});
      await cdp('Input.dispatchKeyEvent', {type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
      await delay(180);
      assert.equal(await evaluate('app.currentIndex'), 0, 'Space on return pill must restore the saved question');
      await evaluate('app.visitScopeIndex(3);true');
      await click('#practice-return-pill'); await delay(180);
      assert.equal(await evaluate('app.currentIndex'), 0);
      assert.equal(await evaluate('document.querySelector("#practice-return-pill").hidden'), true);
      await evaluate('app.visitScopeIndex(26);app.multiTempSelection=["A"];document.querySelector("#practice-return-pill").focus({preventScroll:true});true');
      await cdp('Input.dispatchKeyEvent', {type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
      await cdp('Input.dispatchKeyEvent', {type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
      await delay(180);
      assert.equal(await evaluate('app.currentIndex'), 0, 'Enter on return pill must return without submitting the visited multiple-choice question');
      assert.equal(await evaluate('Boolean(app.getCurrentBankAnswers().q26?.answered)'), false);
      assert.equal(await evaluate('document.documentElement.scrollWidth - innerWidth'), 0);
      results.push({ name, stats, book, report, card });
    }

    phase = 'tablet / reduced motion';
    for (const width of [620, 768, 980, 981]) {
      await cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await evaluate('AbyssUI.openHome("lobby");true'); await delay(100);
      assert.equal((await box('.abyss-shelf-grid')).columns.split(' ').length, width <= 620 ? 1 : width <= 980 ? 2 : 3);
      await evaluate('AbyssUI.closeHome();true');
    }
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await evaluate('document.body.classList.add("abyss-sidebar-expanded");app.currentChapterId="c1";AbyssUI.refreshSidebar();true'); await delay(350);
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".abyss-sb-mastery-line")).height'), '2.5px');
    const marker1 = (await box('.abyss-sb-active-marker')).y;
    await click('[data-abyss-ch="c2"]'); await delay(350);
    assert((await box('.abyss-sb-active-marker')).y > marker1);
    await shot('desktop-sidebar');
    await evaluate('app.currentChapterId="all";app.applyScopeAndRender(false);app.currentIndex=30;app.renderCurrentQuestion();app.openSettingsDrawer();true');
    for (const mode of ['app', 'system']) {
      if (mode === 'app') await evaluate('AbyssUI.setMotionLevel("reduced");true');
      else { await evaluate('AbyssUI.setMotionLevel("full");true'); await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }); }
      await delay(100);
      assert.equal(await evaluate('getComputedStyle(document.querySelector(".rp-blank-fog")).animationName'), 'none');
      assert.equal(await evaluate('getComputedStyle(document.querySelector(".speech-rhythm-bars i")).animationName'), 'none');
      assert.equal(await evaluate('getComputedStyle(document.querySelector(".speech-rate-lens")).transitionDuration'), '0s');
    }
    await cdp('Emulation.setEmulatedMedia', { features: [] });
    await evaluate('app.closeSettingsDrawer();app.dailyGoal=0;app.openStatsScreen();true');
    assert.equal(await evaluate('document.querySelector(".stats-dual-center b").textContent'), '20');
    await evaluate('app.adjustDailyGoal(10);true');
    assert.equal(await evaluate('document.querySelector(".stats-dual-center b").textContent'), '100%');
    await evaluate('app.closeStatsScreen();true');
    assert.deepEqual(pageErrors, []);
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ results, screenshots: shots.length, shots, pageErrors }, null, 2));
    process.stdout.write(JSON.stringify({ passed: results.length, screenshots: shots.length, pageErrors }) + '\n');
  } catch (error) {
    await shot('failure').catch(() => {});
    fs.writeFileSync(path.join(out, 'failure.json'), JSON.stringify({ phase, error: String(error), pageErrors, results }, null, 2));
    throw new Error(phase + ': ' + error.message, { cause: error });
  }
}).catch(error => { console.error(error); process.exitCode = 1; });
