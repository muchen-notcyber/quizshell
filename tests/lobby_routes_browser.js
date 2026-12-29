'use strict';
// node tests/visual_audit_matrix.js --routes
const assert = require('node:assert/strict');

module.exports = async ({cdp, evaluate, delay, pageErrors, saveShot}) => {
  const run = fn => evaluate('(' + fn.toString() + ')()');
  const click = async selector => {
    const target = JSON.stringify(selector);
    assert(await evaluate(`(() => {
      const el = document.querySelector(${target});
      if (!el?.getClientRects().length || el.disabled) return false;
      el.click();
      return true;
    })()`), selector);
    await delay(220);
  };
  await run(() => {
    AbyssUI.setMotionLevel('off');
    app.setUiEdition('classic');
    app.optionShuffle = false;
    app.autoNextCorrect = false;
    app.renderCurrentQuestion();
    app.toggleCurrentFavorite();
    app.handleOptionClick('A');
    app.examConfig = {scope:'bank', count:'all', durationMin:30, instantFeedback:false};
  });
  for (const width of [390, 1440]) {
    await cdp('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width<960});
    for (const [route, selector] of Object.entries({
      resume:'#abyss-resume-study', bank:'[data-shelf-bank]', chapter:'[data-home-ch="ch1"]',
      wrong:'#abyss-q-wrong', favorite:'#abyss-q-favorites', exam:'#abyss-q-exam'
    })) {
      await run(() => {
        app.currentChapterId = 'all';
        app.filterMode = 'all';
        app.applyScopeAndRender(false,{freshScope:true});
        AbyssUI.openHome();
        AbyssUI.switchTab('today');
      });
      await delay(250);
      if (route === 'bank') await click('#abyss-q-banks');
      await click(selector);
      if (route === 'exam') {
        await click('#exam-setup-start');
        assert(await run(() => !!app.examSession && !!document.querySelector('#exam-options-list [data-key]')));
        await run(() => app.exitExam());
      }
      const state = await run(() => ({
        open:document.querySelector('#abyss-home-view').classList.contains('open'),
        id:app.getCurrentQuestion()?.id, chapter:app.currentChapterId, filter:app.filterMode,
        leak:getComputedStyle(document.querySelector('#practice-main')).getPropertyValue('--ice-panel'),
        wrong:app.userAnswersMap[app.currentBankId].vq1?.isCorrect
      }));
      assert(!state.open && !state.leak && state.id==='vq1' && state.wrong===false,
        JSON.stringify({width,route,state}));
      if (route==='chapter') assert.equal(state.chapter,'ch1');
      if (route==='wrong' || route==='favorite') assert.equal(state.filter,route);
      await click('#open-sheet-view-btn');
      assert(await run(() => app.dom.sheetFullscreenOverlay.classList.contains('open')));
      await run(() => { app.closeSheetFullscreen(); AbyssUI.openHome(); });
      assert(await run(() => document.querySelector('#abyss-home-view').classList.contains('open')));
      await run(() => AbyssUI.closeHome());
    }
    await run(() => {
      app.currentChapterId = 'all';
      app.filterMode = 'all';
      app.applyScopeAndRender(false,{freshScope:true});
      const q = app.currentList[1];
      const image = document.createElement('canvas');
      image.width = 640;
      image.height = 120;
      image.getContext('2d').fillRect(0,0,640,120);
      q.question = '图示题 <img alt="合成图" src="' + image.toDataURL() + '">';
      app.dom.nextBtn.click();
    });
    await delay(350);
    const image = await run(async () => {
      const img = app.dom.questionTitle.querySelector('img');
      await img.decode();
      return {id:app.getCurrentQuestion().id, width:img.naturalWidth,
        fits:img.clientWidth>0 && img.getBoundingClientRect().right<=innerWidth+1};
    });
    assert.deepEqual(image,{id:'vq2',width:640,fits:true});
    await run(() => app.dom.prevBtn.click());
    await delay(350);
    assert.equal(await run(() => app.getCurrentQuestion().id),'vq1');
    await run(() => app.redoCurrentQuestion());
    assert(await run(() => !app.getCurrentBankAnswers().vq1));
    await run(() => app.handleOptionClick('A'));
    assert.equal(await run(() => app.getCurrentBankAnswers().vq1.isCorrect),false);
  }
  await cdp('Emulation.setDeviceMetricsOverride',{width:2559,height:1530,deviceScaleFactor:1,mobile:false});
  await run(() => {
    app.setDesktopLayout('split-analysis',false);
    app.syncDesktopSplitWidth(60);
    document.body.classList.remove('abyss-sidebar-expanded');
    app.setTheme('light');
    app.practiceAnalysisMode='always';
    app.setPracticeToolbarPinned(false);
    app.redoCurrentQuestion();
    app.handleOptionClick('B');
  });
  await delay(1600);
  let first;
  for (const open of [true,false,true]) {
    await evaluate(`app.setPracticeToolbarOpen(${open});true`);
    await delay(350);
    const state = await run(() => {
      const rect = s => document.querySelector(s).getBoundingClientRect();
      return {
        open:!document.querySelector('.app-header').hidden,
        id:app.getCurrentQuestion().id, correct:app.getCurrentBankAnswers().vq1?.isCorrect,
        width:rect('#question-title').width, top:rect('#practice-main').top,
        split:rect('#practice-main .dl-pane-analysis').width/rect('#practice-main .dl-workspace').width,
        analysis:rect('#practice-analysis-reveal').height>0,
        dock:[...document.querySelectorAll('.bottom-dock-inner > button')].filter(b=>b.offsetWidth).map(b=>b.id),
        color:getComputedStyle(document.querySelector('#options-list .correct')).backgroundColor
      };
    });
    assert(state.open===open && state.id==='vq1' && state.correct && state.analysis &&
      state.split>0.32 && state.split<0.48 && state.dock.length===5 && state.color==='rgb(234, 242, 255)',JSON.stringify(state));
    if (!first) first=state;
    else if (open) assert.deepEqual(state,first);
    else assert(state.top<first.top && state.width===first.width && state.color===first.color);
    await saveShot('answered-wide-'+(open?'open':'closed')+'.png');
  }
  assert.deepEqual(pageErrors,[]);
  console.log('12 lobby round trips passed');
};
