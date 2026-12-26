'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withBrowserAudit } = require('./browser_audit_session');
const { practiceBank } = require('./fixtures/practice');
const out = path.resolve(__dirname, '../build_temp/ui-v3-cleanup');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

withBrowserAudit(out, async ({ cdp, evaluate, baseUrl, pageErrors }) => {
  await cdp('Page.navigate', { url: baseUrl + '/index.html' });
  for (let i=0; i<80 && !await evaluate('Boolean(window.app && window.AbyssUI)'); i++) await delay(100);
  await delay(1200);
  const bank = practiceBank('v3', 5, 'objective');
  bank.questions[0].question += '长题干用于验证作答滚动位置。'.repeat(90);
  await evaluate(`(() => {
    ['app-splash','app-notice-screen','onboarding-overlay'].forEach(id => {
      const el=document.getElementById(id); if(el) {el.classList.remove('open','notice-visible','show');el.style.display='none';}
    });
    app.banks=[${JSON.stringify(bank)},${JSON.stringify(practiceBank('other',5,'objective'))}];
    app.currentBankId='v3'; app.currentChapterId='all';app.currentSectionId=null;app.filterMode='all';app.currentIndex=0;
    app.applyScopeAndRender(false,{freshScope:true}); app.autoNextCorrect=false;
  })()`);
  const report=[];
  const shot=async name=>{
    const {data}=await cdp('Page.captureScreenshot',{format:'png'});
    fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(data,'base64'));
  };
  for(const width of [390,1440]) for(const theme of ['light','dark']) {
    await cdp('Emulation.setDeviceMetricsOverride',{width,height:width===390?844:900,deviceScaleFactor:1,mobile:width===390});
    await evaluate(`app.setTheme('${theme}'); [...(app._toastStack||[])].forEach(item=>item.remove(true));app.dailyGoal=10;app.dailyStatsMap[app.getTodayKey()]={a:7,c:5};AbyssUI.openHome('today');true`);
    await delay(450);
    const home=await evaluate(`(() => ({
      text:document.querySelector('#abyss-open-checkin strong').textContent,
      percent:Number(document.querySelector('.abyss-daily-ring svg').dataset.percent),
      retired:!!document.querySelector('#filter-daily-goal,#drawer-daily-goal-card,#daily-goal-modal,#abyss-start-goal'),
      hasMethod:typeof app.loadOrCreateDailyGoal!=='undefined',
      tabs:[...document.querySelectorAll('[data-abyss-tab]')].map(e=>e.dataset.abyssTab),
      overflow:document.documentElement.scrollWidth>innerWidth
    }))()`);
    assert.equal(home.text,'7 / 10');assert.equal(home.percent,70);assert(!home.retired && !home.hasMethod && !home.overflow);
    assert.deepEqual(home.tabs,['today','lobby','data']);
    await shot(width+'-'+theme+'-checkin');
    await evaluate("document.querySelector('#abyss-open-checkin').click();true");
    await delay(400);
    assert(await evaluate("app.dom.statsScreen.classList.contains('open')"));
    await evaluate("document.querySelector('#stats-goal-plus').click();true");
    assert.equal(await evaluate('app.dailyGoal'),20);
    await evaluate("document.querySelector('#stats-goal-minus').click();true");
    assert.equal(await evaluate('app.dailyGoal'),10);
    await shot(width+'-'+theme+'-stats');
    await evaluate("app.closeStatsScreen();AbyssUI.openHome('today');true");
    assert.equal(await evaluate("document.querySelector('#abyss-open-checkin strong').textContent"),'7 / 10');
    await evaluate("(async()=>{AbyssUI.closeHome();await app.switchBank('other');AbyssUI.openHome('today');})()");
    assert.equal(await evaluate("document.querySelector('#abyss-open-checkin strong').textContent"),'7 / 10');
    await evaluate("app.dailyGoal=0;AbyssUI.switchTab('today');true");
    assert.equal(await evaluate("document.querySelector('#abyss-open-checkin strong').textContent"),'7');
    assert.equal(await evaluate("Number(document.querySelector('.abyss-daily-ring svg').dataset.percent)"),0);
    const colors=await evaluate(`(() => {
      const tag=document.createElement('span'), expected=document.createElement('span');
      tag.className='vp-tag-c0';expected.style.color='var(--primary)';document.body.append(tag,expected);
      const result={tag:getComputedStyle(tag).color,primary:getComputedStyle(expected).color};tag.remove();expected.remove();return result;
    })()`);
    assert.equal(colors.tag,colors.primary);
    await evaluate("(async()=>{AbyssUI.closeHome();await app.switchBank('v3');app.setFilter('all');app.jumpToScopeIndex(0);app.redoCurrentQuestion();})()");
    const before=await evaluate(`(() => {
      window.__v3ScrollNodes=[...new Set([document.scrollingElement,...document.querySelectorAll('#practice-main, #practice-main *')])].filter(e=>e.clientHeight>100 && e.scrollHeight>e.clientHeight+100 && /auto|scroll/.test(getComputedStyle(e).overflowY));
      __v3ScrollNodes.forEach(e=>e.scrollTop=180);return __v3ScrollNodes.map(e=>e.scrollTop);
    })()`);
    assert(before.some(top=>top>0),'必须实际滚动题面后作答');
    await evaluate("app.handleOptionClick('A');true");await delay(400);
    assert.deepEqual(await evaluate('__v3ScrollNodes.map(e=>e.scrollTop)'),before);
    await shot(width+'-'+theme+'-answered');
    report.push({width,theme,home,colors,scroll:before});
  }
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await evaluate("AbyssUI.openHome('today');true");
  assert(await evaluate("[...document.querySelectorAll('.daily-arc,.daily-light-tip')].every(e=>getComputedStyle(e).animationName==='none')"));
  assert.deepEqual(pageErrors,[]);
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({report,pageErrors},null,2));
  console.log('V3 cleanup browser: 4 viewport/theme cases passed; 12 screenshots; no page errors.');
}).catch(error=>{console.error(error);process.exitCode=1;});
