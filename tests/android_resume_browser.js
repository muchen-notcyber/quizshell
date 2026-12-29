'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withBrowserAudit } = require('./browser_audit_session');
const { practiceBank } = require('./fixtures/practice');
const out = path.resolve(__dirname, '../build_temp/android-resume-fix/browser');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

withBrowserAudit(out, async ({ cdp, evaluate, pageErrors, baseUrl }) => {
  const run = fn => evaluate('(' + fn + ')()');
  await cdp('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 11; Test Device) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36' });
  await cdp('Emulation.setDeviceMetricsOverride', { width: 392, height: 744, deviceScaleFactor: 2.75, mobile: true });
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('quiz_notice_permanent_agreed','true');localStorage.setItem('quiz_onboarding_done','true');" });
  await cdp('Page.navigate', { url: baseUrl + '/index.html' });
  await cdp('Page.bringToFront');
  for (let i = 0; i < 100 && !await evaluate('Boolean(window.app && window.AbyssUI)'); i++) await delay(100);
  await delay(800);
  console.log('App ready');
  const bank = practiceBank('resume-test', 1200, 'plain');
  await evaluate(`(() => {
    ['app-splash-screen','app-notice-screen','onboarding-screen'].forEach(id => {const e=document.getElementById(id);if(e){e.classList.remove('open','notice-visible','onboarding-visible');e.style.display='none';}});
    app.banks=[${JSON.stringify(bank)}];app.currentBankId='resume-test';app.currentChapterId='all';app.currentSectionId=null;app.filterMode='all';
    app.loadBankData('resume-test');app.autoNextCorrect=false;
    app.applyScopeAndRender(false,{freshScope:true,resetIndex:true});AbyssUI.closeHome();app.setUiEdition('spatial');AbyssUI.setMotionLevel('full');
  })()`);
  assert.equal(await evaluate('document.documentElement.dataset.perfTier'), 'mobile');
  console.log('Synthetic bank ready');
  const results = [];
  for (const theme of ['light', 'dark']) {
    await evaluate(`app.setTheme('${theme}');app.openSheetFullscreen({focusSearch:true});true`);
    await delay(350);
    console.log(theme + ': search opened');
    const original = await run(() => {
      const input = app.dom.sheetSearchInput;
      input.value = '测试题干'; input.focus(); input.setSelectionRange(2, 2);
      return { transform: getComputedStyle(document.getElementById('practice-main')).transform,
        filter: getComputedStyle(document.getElementById('practice-main')).filter };
    });
    assert.notEqual(original.transform, 'none'); assert.equal(original.filter, 'none');
    for (let cycle = 0; cycle < 3; cycle++) {
      await run(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
        app.dom.sheetSearchInput.blur();
      });
      await cdp('Page.setWebLifecycleState', { state: 'frozen' });
      console.log(theme + ': frozen ' + cycle);
      await delay(50);
      await cdp('Page.setWebLifecycleState', { state: 'active' });
      await cdp('Page.bringToFront');
      console.log(theme + ': active ' + cycle);
      const start = Date.now();
      await run(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await delay(80);
      const state = await run(() => ({ focused: document.activeElement === app.dom.sheetSearchInput,
        value: app.dom.sheetSearchInput.value, caret: app.dom.sheetSearchInput.selectionStart }));
      assert(state.focused, JSON.stringify(state)); assert.equal(state.value, '测试题干'); assert.equal(state.caret, 2);
      await cdp('Input.insertText', { text: '恢复' });
      assert.equal(await evaluate('app.dom.sheetSearchInput.value'), '测试恢复题干');
      results.push({ theme, cycle, resumeAndInputMs: Date.now() - start, ...state, ...original });
      await run(() => { app.dom.sheetSearchInput.value = '测试题干'; app.dom.sheetSearchInput.setSelectionRange(2, 2); });
    }
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(out, theme + '-search-depth.png'), Buffer.from(data, 'base64'));
    await run(() => app.closeSheetFullscreen());
    // 等待真实退出过渡，避免低帧率下读取最后一帧的近似单位矩阵。
    await run(async () => {
      await new Promise(requestAnimationFrame);
      const main = document.getElementById('practice-main');
      await Promise.race([Promise.allSettled(main.getAnimations().map(a => a.finished)),
        new Promise(resolve => setTimeout(resolve, 1000))]);
    });
    assert.equal(await evaluate("getComputedStyle(document.getElementById('practice-main')).transform"), 'none');
    await run(() => { AbyssUI.setMotionLevel('off'); app.openSettingsDrawer(); }); await delay(280);
    assert.equal(await evaluate("getComputedStyle(document.getElementById('practice-main')).transform"), 'none');
    await run(() => { app.closeSettingsDrawer(); AbyssUI.setMotionLevel('full'); });
  }
  // Native theme snapshots must be bypassed on Android even when the API is available.
  await run(() => {
    let snapshots = 0;
    const previous = document.startViewTransition;
    document.startViewTransition = () => { snapshots++; throw Error('Unexpected snapshot'); };
    AbyssUI.transitionTheme(app, 'dark'); AbyssUI.transitionTheme(app, 'light');
    document.startViewTransition = previous;
    if (snapshots) throw Error('Mobile created view snapshots');
  });
  assert.deepEqual(pageErrors, []);
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ results, pageErrors, limitation: 'Android UA in desktop browser; native WebView and audio hardware require a connected device.' }, null, 2));
  console.log(JSON.stringify({ cases: results.length, maxResumeAndInputMs: Math.max(...results.map(r => r.resumeAndInputMs)), pageErrors }));
}).catch(error => { console.error(error); process.exitCode = 1; });
