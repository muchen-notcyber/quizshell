'use strict';
// node tests/visual_audit_matrix.js --ice
const assert = require('node:assert/strict');
module.exports = async ({cdp,evaluate,saveShot,delay,pageErrors}) => {
  const full = process.argv.includes('--extended');
  let count = 0;
  for (const width of [320,360,390,430,768,844,1024,1440,2400,...(full ? [2560] : [])]) {
    await cdp('Emulation.setDeviceMetricsOverride',{width,height:width===844?390:900,deviceScaleFactor:1,mobile:width<960});
    for (const theme of ['light','dark']) {
      const editions = full ? ['classic','spatial'] : [theme === 'light' ? 'classic' : 'spatial'];
      for (const edition of editions) for (const motion of full ? ['full','reduced','off'] : ['off']) {
        await evaluate(`app.setUiEdition('${edition}');app.setTheme('${theme}');
          AbyssUI.setMotionLevel('${motion}');app.banks[0].name='航海专业综合复习'+ 'LongName'.repeat(6);
          AbyssUI.openHome();true`);
        for (const tab of ['today','lobby','data']) {
          await evaluate(`AbyssUI.switchTab('${tab}');true`);
          await delay(motion === 'off' ? 145 : 310);
          const state = await evaluate(`(() => {
            const host=document.querySelector('#abyss-home-content');
            const box=host.getBoundingClientRect();
            const key=host.querySelector('#abyss-resume-study');
            return {tab:document.querySelector('[data-abyss-tab][aria-selected="true"]')?.dataset.abyssTab,
              edition:document.documentElement.dataset.uiEdition,theme:app.currentTheme,
              motion:document.documentElement.dataset.motion,width:box.width, overflow:host.scrollWidth-host.clientWidth,
              active:!!getComputedStyle(host).getPropertyValue('--ice-panel'),
              key:key && key.getBoundingClientRect().right, leak:getComputedStyle(document.querySelector('#practice-main')).getPropertyValue('--ice-panel')};
          })()`);
          assert(state.tab===tab && state.theme===theme && state.edition===edition && state.motion===motion && state.width>0 && state.active && !state.leak && state.overflow<=1 && state.key<=width+1,
            JSON.stringify({width,theme,edition,motion,tab,state}));
          if (motion==="off" && edition===(theme==="light"?"classic":"spatial") && [320,390,1440].includes(width)) await saveShot(`ice-${width}-${theme}-${tab}.png`);
          count++;
        }
        await evaluate('AbyssUI.closeHome();true');
        assert.equal(await evaluate("getComputedStyle(document.querySelector('#settings-drawer-overlay')).getPropertyValue('--ice-panel')"),'');
      }
    }
  }
  assert.deepEqual(pageErrors,[]);
  console.log(count+' lobby layouts passed');
};
