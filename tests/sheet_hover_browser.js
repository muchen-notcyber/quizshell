'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {withBrowserAudit} = require('./browser_audit_session');
const {practiceBank} = require('./fixtures/practice');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

withBrowserAudit(path.resolve(__dirname, '../build_temp/sheet-hover'), async ({cdp, evaluate, baseUrl}) => {
  await cdp('Emulation.setDeviceMetricsOverride', {width:1235, height:890, deviceScaleFactor:1, mobile:false});
  await cdp('Page.navigate', {url:baseUrl + '/index.html'});
  for (let i=0; i<80 && !await evaluate('Boolean(window.app && window.AbyssUI)'); i++) await delay(50);
  await delay(1200);
  const bank = practiceBank('hover', 564, 'objective');
  await evaluate(`(()=>{
    ['app-splash','app-notice-screen','onboarding-overlay','shell-empty-state'].forEach(id=>{
      const el=document.getElementById(id);
      if(el){el.classList.remove('open','notice-visible','show');el.style.display='none';}
    });
    const bank=${JSON.stringify(bank)};
    app.banks=[bank];app.currentBankId=bank.id;app.currentChapterId='all';app.currentSectionId=null;
    app.filterMode='all';app.currentIndex=0;
    app.userAnswersMap.hover={};app.wrongCountsMap.hover={};app.userFavoritesMap.hover={};
    app.applyScopeAndRender(false,{freshScope:true});AbyssUI.closeHome();app.openSheetFullscreen();
    return true;
  })()`);
  await delay(500);
  const measure = `(()=>{
    const grid=app.dom.sheetTileGrid, body=grid.parentElement;
    const tile=grid.querySelector('[data-idx="563"]'), rect=tile.getBoundingClientRect();
    const x=rect.left+rect.width/2,y=rect.top+rect.height/2;
    return {x,y,scroll:body.scrollTop,height:body.scrollHeight,hit:tile.contains(document.elementFromPoint(x,y))};
  })()`;
  await evaluate('app.dom.sheetTileGrid.parentElement.scrollTop=1e6');
  await delay(350);
  const before = await evaluate(measure);
  assert(before.hit, JSON.stringify(before));
  const {x,y} = before;
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
  await delay(300);
  assert.deepEqual(await evaluate(measure),before);
  assert(await evaluate(`app.dom.tilePreviewTag.textContent.includes('#564') &&
    app.dom.sheetTilePreviewPopover.getBoundingClientRect().bottom <
    app.dom.sheetTileGrid.querySelector('[data-idx="563"]').getBoundingClientRect().top`));
  for (const type of ['mousePressed','mouseReleased']) {
    await cdp('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
  }
  await delay(300);
  assert.equal(await evaluate('app.currentIndex'),563);
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:0,y:0});
  await evaluate("app.openSheetFullscreen();app.setSheetViewMode('heatmap');true");
  await delay(400);
  await evaluate('app.dom.sheetTileGrid.parentElement.scrollTop=1e6');
  await delay(350);
  const last = await evaluate(measure);
  assert(last.hit);
  const click = async ({x,y}) => {
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    for (const type of ['mousePressed','mouseReleased']) {
      await cdp('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
    }
    await delay(250);
  };
  await click(last);
  assert(await evaluate("app._previewIdx===563 && app.dom.tilePreviewJumpBtn.offsetWidth>0"));
  await click(await evaluate('(()=>{const r=app.dom.tilePreviewJumpBtn.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()'));
  assert(await evaluate("app.currentIndex===563 && !app.dom.sheetFullscreenOverlay.classList.contains('open')"));
  await evaluate("app.openSheetFullscreen();app.showTilePreview(563);app.dom.sheetFilterPills[1].click();true");
  assert.equal(await evaluate('app.dom.sheetTilePreviewPopover.offsetHeight'), 0, 'filter clears pinned preview');
  await evaluate(`(()=>{
    app.dom.sheetFilterPills[0].click();
    app.setSheetViewMode('standard');
    window.ShellSearchIndex.search = async ({query}) => {
      const idx = query === 'first' ? 2 : 8;
      return [{idx,bankId:'hover',qid:app.currentList[idx].id,snippet:query}];
    };
    window.typeQuery = value => {
      const el = app.dom.sheetSearchInput;
      el.focus();
      el.value = value;
      el.dispatchEvent(new Event('input',{bubbles:true}));
    };
    typeQuery('first');
    return true;
  })()`);
  await delay(180);
  assert(await evaluate("Boolean(app.dom.sheetSearchResults.querySelector('.sheet-search-result'))"));
  const submit = "app.dom.sheetSearchInput.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))";
  await evaluate("typeQuery('second');" + submit);
  await delay(200);
  assert.equal(await evaluate('app.currentIndex'),8,'Enter must use the latest query');
  await evaluate("app.openSheetFullscreen();typeQuery('first');" + submit + ";app.closeSheetFullscreen();true");
  await delay(180);
  assert.equal(await evaluate('app.currentIndex'),8,'closing cancels pending jumps');
  for (const [width,height] of [[1235,890],[390,844],[568,320],[844,390]]) {
    const touch = width < 1000;
    await cdp('Emulation.setTouchEmulationEnabled',{enabled:touch});
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:touch});
    await evaluate("app.openSheetFullscreen();true");
    await delay(350);
    const row = await evaluate(`(()=>{
      const grid=app.dom.sheetTileGrid;
      const tile=grid.querySelector('[data-idx="100"]');
      const prev=grid.querySelector('[data-idx="99"]');
      const count=getComputedStyle(prev.parentElement).gridTemplateColumns.split(' ').length;
      tile.focus();
      tile.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));
      const up=Number(document.activeElement.dataset.idx);
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
      return {up,down:Number(document.activeElement.dataset.idx),expected:Math.floor(99/count)*count};
    })()`);
    assert.equal(row.up,row.expected,'first column across chunks '+width);
    assert.equal(row.down,100);
    await evaluate("app.dom.sheetTileGrid.parentElement.scrollTop=1e6");
    await delay(350);
    const target = await evaluate(measure);
    assert(target.hit,JSON.stringify({width,height,target}));
    if (touch) {
      await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:target.x,y:target.y}]});
      await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await delay(350);
    } else await click(target);
    assert.equal(await evaluate('app.currentIndex'),563);
    assert(await evaluate("!app.dom.sheetFullscreenOverlay.classList.contains('open')"));
  }
  await evaluate("app.openSheetFullscreen();app.setSheetViewMode('heatmap');app.dom.sheetTileGrid.parentElement.scrollTop=0;true");
  await delay(400);
  const center = selector => evaluate(`(()=>{
    const el=document.querySelector(${JSON.stringify(selector)});
    const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
    return {x,y,hit:el.contains(document.elementFromPoint(x,y))};
  })()`);
  const first = await center('.sheet-tile[data-idx="0"]');
  assert(first.hit,JSON.stringify(first));
  await click(first);
  const jump = await center('#tile-preview-jump-btn');
  assert(jump.hit,JSON.stringify(jump));
  await click(jump);
  assert.equal(await evaluate('app.currentIndex'),0);
  console.log('PASS sheet hover, heatmap, filters, search, keyboard and last tile at 4 sizes');
}).catch(error=>{console.error(error);process.exitCode=1;});
