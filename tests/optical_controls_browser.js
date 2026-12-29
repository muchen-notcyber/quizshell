// Invoked by: node tests/visual_audit_matrix.js --optics
// Real controls in an isolated browser, using only the runner's synthetic bank.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ cdp, evaluate, saveShot, delay, pageErrors, out, viewports }) => {
  const run = fn => evaluate('(' + fn + ')()');
  const records = [];
  const inspectOption = () => {
    const el = document.querySelector('#options-list .option-item');
    const before = getComputedStyle(el, '::before'), after = getComputedStyle(el, '::after');
    return { className: el.className, glow: Number(before.opacity), edge: Number(after.opacity),
      background: before.backgroundImage, animation: before.animationName,
      source: el.style.getPropertyValue('--optic-x'), tone: getComputedStyle(el).getPropertyValue('--optic-tone').trim() };
  };
  for (const vp of viewports) {
    await cdp('Emulation.setDeviceMetricsOverride', vp);
    for (const theme of ['light', 'dark']) {
      const prefix = `optics-${vp.name}-${theme}`;
      await evaluate(`app.setTheme('${theme}');AbyssUI.setMotionLevel('full');true`);
      await run(() => {
        AbyssUI.closeHome();app.closeSettingsDrawer();app.autoNextCorrect=false;
        const bank=app.getCurrentBank();
        bank.questions[0]={...bank.questions[0],type:'multiple',answer:['A','B']};
        app.userAnswersMap[bank.id]={};app.currentIndex=0;app.filterMode='all';
        app.applyScopeAndRender(false,{freshScope:true});
      });
      await delay(280);
      const press=await run(() => {
        const el=document.querySelector('#options-list .option-item');
        const r=el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:r.left+r.width*.25,clientY:r.top+r.height*.5,pointerType:'touch'}));
        return el.classList.contains('ur-pressing');
      });
      assert(press);
      await delay(200);
      const pressed=await run(inspectOption);assert(pressed.glow>.9 && pressed.source==='25.0%',JSON.stringify(pressed));
      await run(() => {
        document.querySelector('#options-list').dispatchEvent(new PointerEvent('pointercancel',{bubbles:true}));
        app.handleOptionClick('A');
      });
      await delay(250);
      const selected=await run(inspectOption);assert(selected.className.includes('selected') && selected.edge>.8,JSON.stringify(selected));
      await saveShot(prefix+'-selected.png');
      await run(() => app.handleOptionClick('A'));await delay(220);
      assert.equal((await run(inspectOption)).glow,0,'取消复选必须熄灭光');
      await run(() => {app.handleOptionClick('A');app.handleOptionClick('B');document.querySelector('#multi-submit-btn').click();});
      await delay(350);
      const feedback=await run(inspectOption);
      assert(feedback.className.includes('correct') && feedback.edge>.8,JSON.stringify(feedback));
      // 判对光波持续 480ms，提交后 350ms 仍在播放。另验计时器清理和判分保留。
      let correct=feedback;
      const deadline=Date.now()+650;
      while (correct.animation!=='none' && Date.now()<deadline) {
        await delay(40);
        correct=await run(inspectOption);
      }
      assert.equal(correct.animation,'none','确认动画必须结束');
      assert(correct.className.includes('correct') && !correct.className.includes('mm-correct-pop'));
      await saveShot(prefix+'-answered.png');

      await run(() => {const bank=app.getCurrentBank();bank.questions[0]={...bank.questions[0],id:'optical-wrong-'+Date.now(),type:'single',answer:'B'};
        app.userAnswersMap[bank.id]={};app.applyScopeAndRender(false,{freshScope:true});app.handleOptionClick('A');});
      await delay(350);
      const wrong=await run(inspectOption);assert(wrong.className.includes('wrong'));
      assert.equal(wrong.tone,await run(()=>getComputedStyle(document.body).getPropertyValue('--error').trim()));

      await run(() => {AbyssUI.openHome();AbyssUI.switchTab('today');});await delay(550);
      for (const count of [0,1,4]) {
        await evaluate(`(() => {app.dailyGoal=4;app.dailyStatsMap[app.getTodayKey()]={a:${count},c:0};app.emit('answer:submitted',{app});})()`);
        await delay(430);
        const ring=await run(()=>{
          const svg=document.querySelector('.abyss-daily-ring svg'), tip=svg.querySelector('.daily-light-tip');
          return {percent:Number(svg.dataset.percent),opacity:getComputedStyle(tip).opacity,
            transform:tip.style.transform,stroke:getComputedStyle(svg.querySelector('.daily-arc')).stroke};
        });
        assert.equal(ring.percent,100*count/4);
        assert.equal(ring.opacity,count===0?'0':'1');assert(ring.stroke.includes('daily-light'));
        records.push({vp:vp.name,theme,ring});
      }
      await saveShot(prefix+'-goal.png');
      const nav=await run(()=>Array.from(document.querySelectorAll('.abyss-tabbar [data-abyss-tab]'),el=>el.dataset.abyssTab));
      for(const tab of nav) {
        await evaluate(`AbyssUI.switchTab(${JSON.stringify(tab)});true`);await delay(320);
        const gap=await run(()=>{
          const a=document.querySelector('.abyss-tabbar .is-active').getBoundingClientRect();
          const p=document.querySelector('.abyss-tabbar .lg-travel-pill').getBoundingClientRect();
          return Math.abs((a.left+a.right-p.left-p.right)/2);
        });
        assert(gap<2,tab+' 导航透镜偏移 '+gap);
      }
      await run(()=>{AbyssUI.closeHome();app.openSettingsDrawer();});await delay(300);
      await run(()=>{
        for(let el=document.querySelector('#font-slider-question');el;el=el.parentElement) {
          if(el.tagName==='DETAILS' && !el.open) el.querySelector(':scope > summary').click();
          if(el.classList.contains('set-acc')) el.querySelector('button[aria-expanded="false"]')?.click();
        }
      });await delay(250);
      const values=[];
      for(const value of [.75,1.45,2.2]) {
        values.push(await evaluate(`(() => {
          const el=document.querySelector('#font-slider-question');el.value='${value}';
          el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));
          el.scrollIntoView({block:'center'});
          const cs=getComputedStyle(el);
          return {value:app.fontScales.question,pct:el.style.getPropertyValue('--slider-pct'),light:cs.getPropertyValue('--slider-light'),bg:cs.backgroundImage,
            height:el.getBoundingClientRect().height,label:document.querySelector('#font-val-question').textContent};
        })()`));
      }
      assert.deepEqual(values.map(v=>v.value),[.75,1.45,2.2]);
      assert(values.every(v=>v.height>=44 && v.bg.includes('radial-gradient') && v.light),JSON.stringify(values));
      assert.equal(values[2].label,'220%');assert.equal(values[0].pct,'0.0%');assert.equal(values[2].pct,'100.0%');
      await evaluate("document.querySelector('#font-slider-question').focus();true");
      await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
      await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
      assert.equal(await run(()=>app.fontScales.question),2.15,'原生键盘调节');
      await run(()=>{app.setSingleFontScale('question',1.15,false);document.querySelector('#font-slider-question').blur();});
      await delay(100);
      await saveShot(prefix+'-settings.png');
      records.push({vp:vp.name,theme,pressed,selected,correct,wrong,values});
      await run(()=>{app.setSingleFontScale('question',1.15,false);app.closeSettingsDrawer();});
      assert(await run(()=>document.documentElement.scrollWidth<=innerWidth+1),'横向溢出');
      const examStarted=await run(()=>{
        app.examConfig={...app.examConfig,scope:'all',count:'all',autoNextCorrect:false};app.startExam();
        if(!app.examSession) return false;
        app.examSession.instantFeedback=true;app.examSession.autoNextCorrect=false;
        const q=app.getExamActiveList()[app.getExamActiveIndex()];
        app.handleExamOptionClick(Array.isArray(q.answer)?q.answer[0]:q.answer);
        return true;
      });
      assert(examStarted,'合成模考开考');await delay(250);
      const examLight=await run(()=>{
        const correct=document.querySelector('#exam-options-list .option-item.correct');
        return correct && Number(getComputedStyle(correct,'::after').opacity);
      });
      assert(examLight>.8,'模考判分光效');await saveShot(prefix+'-exam.png');
      await run(()=>app.exitExam());
    }
  }
  for(const level of ['reduced','off']) {
    await evaluate(`AbyssUI.setMotionLevel('${level}');app.openSettingsDrawer();true`);await delay(100);
    const animations=await run(()=>{
      const pill=document.querySelector('#settings-theme-seg .lg-travel-pill');
      return {duration:getComputedStyle(pill).transitionDuration,live:pill.getAnimations().length};
    });
    assert.equal(animations.duration,'0s');assert.equal(animations.live,0);
  }
  await evaluate("AbyssUI.setMotionLevel('full');true");
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await delay(100);
  assert.equal(await run(()=>getComputedStyle(document.querySelector('#settings-theme-seg .lg-travel-pill')).transitionDuration),'0s');
  assert.deepEqual(pageErrors,[]);
  fs.writeFileSync(path.join(out,'optical-controls-report.json'),JSON.stringify(records,null,2));
  console.log('光学控件验收通过：明暗×双视口、目标环0/中间/完成、按压与复选/判分、导航、滑块端点和键盘、减弱动态。');
};
