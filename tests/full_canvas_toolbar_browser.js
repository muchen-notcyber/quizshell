// node tests/visual_audit_matrix.js --toolbar
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
module.exports=async({cdp,evaluate,saveShot,delay,pageErrors,out})=>{
  const run=fn=>evaluate('('+fn+')()');
  const records=[];
  const measure=()=>{
    const shell=document.querySelector('#practice-toolbar-shell'),header=document.querySelector('.app-header');
    const edge=document.querySelector('#practice-toolbar-edge');
    const main=document.querySelector('#practice-main'),title=document.querySelector('#question-title');
    const options=document.querySelector('#options-list'),a=shell.getBoundingClientRect(),b=main.getBoundingClientRect();
    return {hidden:header.hidden,inert:header.inert,expanded:edge.getAttribute('aria-expanded'),
      edgeHeight:edge.getBoundingClientRect().height,
      shellBottom:a.bottom,mainTop:b.top,mainHeight:b.height,mainScroll:main.scrollTop,
      titleLeft:title.getBoundingClientRect().left,titleWidth:title.getBoundingClientRect().width,
      optionWidth:options.getBoundingClientRect().width,width:innerWidth,
      bodyOverflow:document.documentElement.scrollWidth-innerWidth,
      sameSurface:getComputedStyle(main).backgroundColor===getComputedStyle(document.body).backgroundColor};
  };
  const unobscured=r=>{
    assert(r.mainTop>=r.shellBottom-.5 && r.mainHeight>100,JSON.stringify(r));
    assert(r.bodyOverflow<=1 && r.sameSurface,JSON.stringify(r));
  };
  assert.equal(await run(()=>document.querySelector('#practice-toolbar-reveal')),null,'已移除常驻「工具栏」按钮');
  assert.equal(await run(()=>document.querySelector('#practice-toolbar-pin')),null,'已移除常驻「固定工具栏/取消固定」按钮');
  assert.equal(await run(()=>localStorage.getItem('quiz_practice_toolbar_pinned')),null,'默认行为不能依赖测试预设');
  for(const width of [360,390,768,1440,2400])for(const theme of ['light','dark']){
    await cdp('Emulation.setDeviceMetricsOverride',{width,height:width<768?844:1000,deviceScaleFactor:1,mobile:width<768});
    await evaluate(`app.setTheme('${theme}');app.setPracticeToolbarPinned(false);true`);await delay(100);
    const closed=await run(measure);unobscured(closed);
    assert(closed.hidden&&closed.inert&&closed.expanded==='false');
    assert(closed.edgeHeight>0 && closed.edgeHeight<=24,JSON.stringify(closed));
    if(width<960) assert(closed.titleLeft<=32 && closed.titleWidth>=width-(width<768?40:64),JSON.stringify(closed));
    else assert(closed.titleLeft<=32 && closed.titleWidth>=width-64 && Math.abs(closed.optionWidth-closed.titleWidth)<1,JSON.stringify(closed));
    // 鼠标真实移到顶部自动浮现，触屏轻触顶部唤出。
    if(width>=768){await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:width/2,y:200});await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:20,y:8});}
    else {
      await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:width/2,y:8}]});
      await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }
    await delay(300);
    const open=await run(measure);unobscured(open);
    assert(!open.hidden&&open.edgeHeight===0&&open.mainTop>closed.mainTop+30 && open.mainHeight<closed.mainHeight-30,JSON.stringify(open));
    if(width<768){
      await delay(650);assert.equal((await run(measure)).hidden,false,'触摸展开后不能因手指抬起就立即自动收起');
      await run(()=>document.querySelector('#practice-main').click());
    } else await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:width/2,y:300});
    await delay(650);assert.equal((await run(measure)).hidden,true,'离开顶部或触摸外部后应自动收起 '+JSON.stringify({width,theme,...await run(()=>({hover:app._practiceToolbarHover,press:app._practiceToolbarPointerActive,focus:document.activeElement.id,visibleFocus:document.activeElement.matches(':focus-visible')}))}));
    await run(()=>app.setPracticeToolbarOpen(true));
    // 顶部展开时保留当前长题的内部滚动位置，不通过滚动整个页面让出空间。
    await run(()=>{
      const q=app.getCurrentQuestion();q.question='用于验证长题滚动区域。'.repeat(Math.max(100, Math.ceil(innerWidth/8)));
      app.renderCurrentQuestion();document.querySelector('#practice-main').scrollTop=180;
    });
    const scrolled=await run(measure);assert(scrolled.mainScroll>=100,JSON.stringify(scrolled));
    await run(()=>app.setPracticeToolbarOpen(false));await delay(60);
    const longClosed=await run(measure);unobscured(longClosed);
    await run(()=>document.querySelector('#practice-toolbar-edge').click());await delay(60);
    const longOpen=await run(measure);unobscured(longOpen);
    assert.equal(longOpen.mainScroll,longClosed.mainScroll,'展开不能抢走长题阅读位置');
    await run(()=>{const q=app.getCurrentQuestion();q.question='离心泵启动前必须灌泵排气，主要是为了防止出现（ ）。';app.renderCurrentQuestion();});
    await run(()=>app.setPracticeToolbarPinned(true));await delay(50);
    assert.equal(await run(()=>localStorage.getItem('quiz_practice_toolbar_pinned')),'true');
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:width/2,y:300});await delay(650);
    assert.equal((await run(measure)).hidden,false,'固定后离开顶部仍应显示');
    await run(()=>app.setPracticeToolbarPinned(false));
    assert.equal((await run(measure)).hidden,true,'取消固定恢复收起');
    if(width===1440||width===390){
      await saveShot(`toolbar-${width}-${theme}-closed.png`);
      await run(()=>app.setPracticeToolbarOpen(true));await saveShot(`toolbar-${width}-${theme}-open.png`);
      await run(()=>app.setPracticeToolbarOpen(false));
    }
    if(width===1440){
      await run(()=>{document.body.classList.add('is-immersive-mode');app.setPracticeToolbarOpen(true);});
      const immersive=await run(measure);unobscured(immersive);
      assert(await run(()=>['static','relative'].includes(getComputedStyle(document.querySelector('.app-header')).position)),'沉浸模式也不使用覆盖题面的悬浮顶栏');
      assert.equal(await run(()=>getComputedStyle(document.querySelector('.app-header')).opacity),'1');
      await run(()=>document.querySelector('#bank-selector-btn').focus());
      await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      assert.equal(await run(()=>document.body.classList.contains('is-immersive-mode')),true,'收起工具栏不应连带退出沉浸模式');
      await run(()=>{document.body.classList.remove('is-immersive-mode');app.setPracticeToolbarOpen(false);});
    }
    records.push({width,theme,closed,open,longOpen});
  }
  // 键盘 Enter 展开与 Esc 收起，焦点归还至顶部感应热区。
  await run(()=>{document.querySelector('#practice-toolbar-edge').focus();});
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await delay(60);
  assert.equal((await run(measure)).hidden,false,'键盘 Enter 应能展开工具栏');
  await run(()=>{document.querySelector('#bank-selector-btn').focus();});
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  assert.equal(await run(()=>document.activeElement.id),'practice-toolbar-edge');
  assert.equal((await run(measure)).hidden,true);
  // 真正 reload 验证偏好保存与初始化；预览注入题库不参与偏好加载。
  await run(()=>app.setPracticeToolbarPinned(true));await cdp('Page.reload',{ignoreCache:true});await delay(1200);
  assert.equal(await run(()=>document.querySelector('#practice-toolbar-edge').getAttribute('aria-expanded')),'true');
  assert.equal(await run(()=>document.querySelector('.app-header').hidden),false);
  await run(()=>app.setPracticeToolbarPinned(false));await cdp('Page.reload',{ignoreCache:true});await delay(1200);
  assert.equal(await run(()=>document.querySelector('.app-header').hidden),true);
  assert.deepEqual(pageErrors,[]);
  fs.writeFileSync(path.join(out,'full-canvas-toolbar-report.json'),JSON.stringify(records,null,2));
  console.log('满幅与自动浮现工具栏：已移除文字按钮、5种宽度×明暗、默认收起、顶部自动浮现与展开贴顶、长题滚动不遮挡、键盘退出及刷新偏好通过。');
};
