'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withBrowserAudit } = require('./browser_audit_session');
const { practiceBank } = require('./fixtures/practice');
const out = path.resolve(__dirname, '../build_temp/ui-v2-cleanup');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

withBrowserAudit(out, async ({ cdp, evaluate, baseUrl, pageErrors }) => {
  await cdp('Page.navigate', { url: baseUrl + '/index.html' });
  for (let i = 0; i < 80 && !await evaluate('Boolean(window.app && window.AbyssUI)'); i++) await delay(100);
  await delay(1200);
  const bank = practiceBank('v2', 5, 'objective');
  bank.questions[0].question += '长题干用于滚动位置验收。'.repeat(90);
  await evaluate(`(() => {
    ['app-splash','app-notice-screen','onboarding-overlay'].forEach(id => {
      const el = document.getElementById(id); if (el) { el.classList.remove('open','notice-visible','show'); el.style.display='none'; }
    });
    window.__nativePrompts = 0;
    window.alert = window.confirm = () => { window.__nativePrompts++; throw Error('native prompt'); };
    app.banks = [${JSON.stringify(bank)}]; app.currentBankId = 'v2'; app.currentChapterId = 'all';
    app.currentSectionId = null; app.filterMode = 'all'; app.currentIndex = 0;
    app.applyScopeAndRender(false, { freshScope:true });
    app.autoNextCorrect = false;
    return true;
  })()`);
  const reports = [];
  const shot = async name => {
    const { data } = await cdp('Page.captureScreenshot', { format:'png' });
    fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(data, 'base64'));
  };
  for (const vp of [
    { width:390, height:844, deviceScaleFactor:1, mobile:true },
    { width:1440, height:900, deviceScaleFactor:1, mobile:false }
  ]) {
    await cdp('Emulation.setDeviceMetricsOverride', vp);
    for (const theme of ['light','dark']) {
      const label = vp.width + '-' + theme;
      await evaluate(`app.setTheme('${theme}'); AbyssUI.openHome('mine'); true`);
      await delay(450);
      const home = await evaluate(`(() => ({
        tabs:[...document.querySelectorAll('[data-abyss-tab]')].map(e=>e.dataset.abyssTab),
        active:document.querySelector('[data-abyss-tab][aria-selected="true"]').dataset.abyssTab,
        width:document.documentElement.scrollWidth, viewport:innerWidth,
        retired:document.querySelector('#ink-toolbar,#ink-canvas,#question-ink-btn,#speed-run-hud') !== null
      }))()`);
      assert.deepEqual(home.tabs, ['today','lobby','data']);
      assert.equal(home.active, 'data');
      assert(home.width <= home.viewport);
      assert(!home.retired);
      assert.equal(await evaluate("document.querySelector('#abyss-tab-data').textContent.trim()"), '数据');
      assert.equal(await evaluate("document.querySelector('#abyss-home-content').getAttribute('aria-labelledby')"), 'abyss-tab-data');
      assert.equal(await evaluate("document.querySelectorAll('.abyss-data-action').length"), 8);
      assert(await evaluate("!document.querySelector('[data-mine-theme],#toggle-speed-run-btn,#question-ink-btn')"));
      await shot(label + '-data');
      await evaluate("document.querySelector('#abyss-data-history').click();true");
      assert(await evaluate("document.querySelector('#study-modal').classList.contains('open') && document.querySelector('#study-title').textContent==='学习轨迹'"));
      await evaluate("app.handleBackAction();document.querySelector('#abyss-data-recovery').click();true");
      await delay(150);
      assert(await evaluate("document.querySelector('#study-modal').classList.contains('open') && document.querySelector('#study-title').textContent==='数据与恢复'"));
      await evaluate("app.handleBackAction();document.querySelector('#abyss-data-export').click();true");
      assert(await evaluate("app.dom.backupExportModal.classList.contains('open')"));
      await evaluate("app.closeBackupExport();document.querySelector('#abyss-data-import').click();true");
      assert(await evaluate("app.dom.backupImportModal.classList.contains('open')"));
      await evaluate("app.closeBackupImport();true");
      for (const [id, tab] of [['lan','host'],['webdav','webdav'],['cloud','cloud']]) {
        await evaluate(`document.querySelector('#abyss-data-${id}').click();true`);
        assert(await evaluate(`document.querySelector('#lan-sync-modal').classList.contains('open') && document.querySelector('#lan-sync-tab-${tab}').classList.contains('active')`));
        await evaluate('app.closeLanSyncModal();true');
      }
      await evaluate("document.querySelector('#abyss-data-stats').click();true");
      assert(await evaluate("document.querySelector('#stats-screen').classList.contains('open')"));
      await evaluate("app.closeStatsScreen();AbyssUI.openHome('data');document.querySelector('#abyss-tab-data').focus();true");
      await cdp('Input.dispatchKeyEvent', { type:'keyDown', key:'ArrowRight', code:'ArrowRight' });
      await cdp('Input.dispatchKeyEvent', { type:'keyUp', key:'ArrowRight', code:'ArrowRight' });
      assert.equal(await evaluate("document.querySelector('[data-abyss-tab][aria-selected=\"true\"]').dataset.abyssTab"), 'today');
      await shot(label + '-home');
      await evaluate(`document.querySelector('[data-abyss-tab="today"]').focus(); true`);
      await cdp('Input.dispatchKeyEvent', { type:'keyDown', key:'ArrowRight', code:'ArrowRight' });
      await cdp('Input.dispatchKeyEvent', { type:'keyUp', key:'ArrowRight', code:'ArrowRight' });
      assert.equal(await evaluate(`document.querySelector('[data-abyss-tab][aria-selected="true"]').dataset.abyssTab`), 'lobby');
      await evaluate(`AbyssUI.switchTab('today');document.querySelector('#abyss-mine-settings').click();true`);
      await delay(180);
      assert(await evaluate(`document.querySelector('#settings-drawer-overlay').classList.contains('open')`));
      const badges = await evaluate(`(() => {
        const tokens=getComputedStyle(document.body), list=[...document.querySelectorAll('.abyss-set-icon[data-tone]')];
        const probe=document.createElement('span'); document.body.append(probe);
        return list.map(e=>{ probe.style.color=e.dataset.tone==='achievement'?'var(--gold)':'var(--primary)';return {tone:e.dataset.tone,color:getComputedStyle(e).color,expected:getComputedStyle(probe).color}; }).map((r,i,a)=>{if(i===a.length-1)probe.remove();return r;});
      })()`);
      assert(badges.length >= 10);
      badges.forEach(b => assert.equal(b.color, b.expected));
      await shot(label + '-settings');
      await evaluate(`document.querySelector('#settings-act-recovery').click();true`);
      await delay(180);
      assert(await evaluate(`document.querySelector('#study-modal').classList.contains('open') && document.querySelector('#study-title').textContent==='数据与恢复' && !document.querySelector('#settings-drawer-overlay').classList.contains('open')`));
      await evaluate('app.handleBackAction();true');
      await evaluate(`app.closeSettingsDrawer();document.querySelector('#abyss-home-stats-btn').click();true`);
      await delay(600);
      assert(await evaluate(`document.querySelector('#stats-screen').classList.contains('open')`));
      await evaluate(`document.querySelector('[data-stats-open-study-history]').click();true`);
      assert(await evaluate(`document.querySelector('#study-modal').classList.contains('open')`));
      await evaluate(`app.handleBackAction();app.closeStatsScreen();AbyssUI.closeHome();true`);
      await evaluate(`document.querySelector('#dock-action-first-btn').focus();window.__confirmResult='pending';app.showConfirm({title:'恢复前确认',message:'保留当前学习记录。',confirmText:'继续'}).then(v=>window.__confirmResult=v);true`);
      await delay(100);
      assert(await evaluate(`document.querySelector('#confirm-modal').contains(document.activeElement)`));
      for (let i=0;i<3;i++) {
        await cdp('Input.dispatchKeyEvent', { type:'keyDown', key:'Tab', code:'Tab' });
        await cdp('Input.dispatchKeyEvent', { type:'keyUp', key:'Tab', code:'Tab' });
        assert(await evaluate(`document.querySelector('#confirm-modal').contains(document.activeElement)`));
      }
      await shot(label + '-confirm');
      await cdp('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape', code:'Escape' });
      await cdp('Input.dispatchKeyEvent', { type:'keyUp', key:'Escape', code:'Escape' });
      await delay(100);
      assert.equal(await evaluate('window.__confirmResult'), false, JSON.stringify(await evaluate(`({active:document.activeElement.id,open:OverlayStack.getOpenOverlays(app).map(e=>e.id),busy:app._visitBusy,errors:window.__Diag.all().slice(-2)})`)));
      await evaluate(`window.__confirmResult='pending';app.showConfirm({title:'导入确认',message:'已校验',confirmText:'导入'}).then(v=>window.__confirmResult=v);document.querySelector('#confirm-btn-ok').click();true`);
      await delay(60);
      assert.equal(await evaluate('window.__confirmResult'), true);
      await evaluate(`app.currentIndex=0;app.userAnswersMap.v2={};app.renderCurrentQuestion();true`);
      await delay(100);
      const before = await evaluate(`(() => {
        window.__v2ScrollNodes=[...new Set([document.scrollingElement,...document.querySelectorAll('#practice-main, #practice-main *')])].filter(e=>e.clientHeight>100 && e.scrollHeight>e.clientHeight+100 && /auto|scroll/.test(getComputedStyle(e).overflowY));
        window.__v2ScrollNodes.forEach(e=>e.scrollTop=180);
        return window.__v2ScrollNodes.map(e=>({node:e.id||e.className,top:e.scrollTop}));
      })()`);
      assert(before.some(e=>e.top>0), '必须在实际滚动后的题面验证');
      await evaluate(`app.handleOptionClick('A');true`);
      await delay(200);
      assert.deepEqual(await evaluate('window.__v2ScrollNodes.map(e=>({node:e.id||e.className,top:e.scrollTop}))'), before);
      assert(await evaluate('document.documentElement.scrollWidth <= innerWidth'));
      await shot(label + '-practice');
      reports.push({ label, home, badges:badges.length, scroll:before, confirmation:true, history:true, dataActions:8 });
    }
  }
  assert.equal(await evaluate('window.__nativePrompts'), 0);
  await evaluate(`window.__v2OriginalToast=app.showToast;window.__v2AsyncError='';app.showToast=text=>window.__v2AsyncError=text;app.showConfirm({title:'异常回退验收',onConfirm:async()=>{throw Error('expected callback failure')}});document.querySelector('#confirm-btn-ok').click();true`);
  await delay(80);
  assert.match(await evaluate('window.__v2AsyncError'), /expected callback failure/);
  await evaluate('app.showToast=window.__v2OriginalToast;true');
  assert.deepEqual(pageErrors, []);
  await evaluate("app.banks=[];app.currentBankId=null;AbyssUI.openHome('data');true");
  assert(await evaluate("document.querySelector('#abyss-data-stats').disabled && document.querySelector('#abyss-data-history').disabled && !document.querySelector('#abyss-data-import').disabled && !document.querySelector('#abyss-data-webdav').disabled"));
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ reports, pageErrors }, null, 2));
  process.stdout.write(JSON.stringify({ passed:reports.length, screenshots:reports.length*5, dataActions:8, empty:true, pageErrors }) + '\n');
}).catch(error => { console.error(error); process.exitCode = 1; });
