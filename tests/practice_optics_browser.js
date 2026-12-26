// node tests/practice_optics_browser.js — isolated synthetic data; no real ledger or banks.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { withBrowserAudit } = require('./browser_audit_session');
const out = path.resolve(__dirname, '../build_temp/practice-optics');
const delay = ms => new Promise(r => setTimeout(r, ms));

withBrowserAudit(out, async ({ cdp, evaluate, baseUrl, pageErrors }) => {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cdp('Page.navigate', { url: baseUrl + '/index.html' });
  await delay(1400);
  await evaluate(`(() => {
    for (const id of ['app-splash','app-notice-screen','onboarding-overlay','shell-empty-state']) {
      const el = document.getElementById(id); if(el) el.style.display='none';
    }
    const bank={id:'optics-fixture',name:'视觉验收合成题库',chapters:[],questions:[1,2].map(n=>({
      id:'optics-'+n,type:'single',question:'请根据已知条件选择对应答案。',answer:'A',
      options:[{key:'A',text:'示例正确项'},{key:'B',text:'示例干扰项'}],analysis:'合成验收解析。'
    }))};
    app.banks=[bank];app.currentBankId=bank.id;app.currentChapterId='all';app.currentSectionId=null;
    app.currentIndex=0;app.currentList=bank.questions;app.filterMode='all';
    app.userAnswersMap[bank.id]={'optics-1':{answered:true,isCorrect:false,userAnswer:'B'}};
    app.wrongCountsMap[bank.id]={'optics-1':1};app.userFsrsMap[bank.id]={};
    app.applyScopeAndRender(false,{freshScope:true});AbyssUI.closeHome();AbyssUI.setMotionLevel('full');app.setPracticeToolbarPinned(true);
  })()`);
  const results=[];
  const measure = `(() => {
    const box=s=>document.querySelector(s).getBoundingClientRect();
    const meta=document.querySelector('#practice-question-meta');
    const pill=box('.practice-header-capsule .lg-travel-pill');
    const active=box('.practice-header-capsule .pill-btn.active');
    const group=box('.practice-header-capsule .pill-group');
    const m=meta.getBoundingClientRect(), tool=box('#question-more-btn');
    return {width:innerWidth,scroll:document.documentElement.scrollWidth,
      metaIndependent:!meta.closest('button'), metaVisible:!meta.hidden,
      metaGap:m.left-group.right,toolGap:tool.left-m.right,
      pillGap:Math.abs(pill.left-active.left)+Math.abs(pill.width-active.width),
      headerBg:getComputedStyle(document.querySelector('.app-header')).backgroundColor,
      transition:getComputedStyle(document.querySelector('.practice-header-capsule .lg-travel-pill')).transitionDuration};
  })()`;
  for(const width of [320,360,390,768,1440]) {
    await cdp('Emulation.setDeviceMetricsOverride',{width,height:width<768?844:900,deviceScaleFactor:width<768?2:1,mobile:width<768});
    for(const theme of ['light','dark']) {
      await evaluate(`app.setTheme('${theme}');app.setFilter('all');true`);
      await delay(400);
      const m=await evaluate(measure);
      assert(m.scroll<=width+1,JSON.stringify(m));
      assert(m.metaIndependent && m.metaVisible,JSON.stringify(m));
      assert(m.metaGap>=0 && m.toolGap>=0,JSON.stringify(m));
      assert(m.pillGap<2,JSON.stringify(m));
      if(theme==='dark' && width<768) assert.equal(m.headerBg,'rgb(21, 27, 35)');
      if(theme==='dark' && width===768) assert.equal(m.headerBg,'rgb(21, 27, 35)');
      results.push({theme,...m});
      if(width===390 || width===1440) {
        const {data}=await cdp('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(out,`after-${width}-${theme}.png`),Buffer.from(data,'base64'));
        if(width===390) {
          const h=await evaluate(`document.querySelector('.app-header').getBoundingClientRect().height`);
          const crop=await cdp('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width,height:h,scale:1}});
          fs.writeFileSync(path.join(out,`header-${theme}.png`),Buffer.from(crop.data,'base64'));
        }
      }
    }
  }
  await cdp('Emulation.setDeviceMetricsOverride',{width:360,height:844,deviceScaleFactor:2,mobile:true});
  for(const mode of ['wrong','favorite','all']) {
    await evaluate(`app.setFilter('${mode}');true`); await delay(350);
    const m=await evaluate(measure);assert(m.pillGap<2,mode+JSON.stringify(m));
    assert(m.metaIndependent);results.push({mode,...m});
  }
  await evaluate(`app.setFilter('wrong');app.setFilter('favorite');app.setFilter('all');true`);
  await delay(400);assert((await evaluate(measure)).pillGap<2);
  await evaluate(`AbyssUI.setMotionLevel('off');app.setFilter('wrong');true`);
  await delay(60);assert.equal((await evaluate(measure)).transition,'0s');
  await evaluate(`AbyssUI.setMotionLevel('full');true`);
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await delay(80);assert.equal((await evaluate(measure)).transition,'0s');
  assert.deepEqual(pageErrors,[]);
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(results,null,2));
  console.log('导航光效：5 种宽度 × 明暗主题、筛选/空列表/快速切换、关闭动效和系统减弱动态通过。');
}).catch(e=>{ console.error(e);process.exitCode=1; });
