'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function engine() {
  const flags = { reduced: false, systemDark: false };
  const cancelled = [], cleared = [];
  const fixed = new Date(2026, 11, 21, 9, 0).getTime();
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [fixed])); } }
  const ctx = vm.createContext({
    Date: Clock, Math, Number, Array, Boolean,
    document: { hidden: false, body: { dataset: { theme: 'light' } } },
    window: { matchMedia: () => ({ matches: flags.systemDark }) },
    isMicroMotionReduced: () => flags.reduced,
    loadAbyssProfile: () => ({ nickname: '航行者' }),
    cancelAnimationFrame: id => cancelled.push(id),
    clearInterval: id => cleared.push(id)
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/ui_refine/44_abyss_aurora_gl.js'), 'utf8'), ctx);
  return { ctx, flags, cancelled, cleared };
}

test('极光问候精确覆盖 06/12/18/22 时边界，色板在午夜闭合', () => {
  const {ctx} = engine();
  for (const [hour, label] of [[0,'夜深了'],[5.999,'夜深了'],[6,'早上好'],[11.999,'早上好'],[12,'下午好'],[17.999,'下午好'],[18,'傍晚好'],[21.999,'傍晚好'],[22,'夜深了'],[23.999,'夜深了']]) {
    assert.equal(ctx.abyssTimeGreeting(hour), label, String(hour));
  }
  const plain = v => JSON.parse(JSON.stringify(v));
  assert.deepEqual(plain(ctx.sampleAuroraPalette(24)), plain(ctx.sampleAuroraPalette(0)));
  const start = ctx.sampleAuroraPalette(5.5), end = ctx.sampleAuroraPalette(6.5), middle = ctx.sampleAuroraPalette(6);
  for (const key of ['c1','c2','c3']) for (let i=0;i<3;i++) assert(Math.abs(middle[key][i] - (start[key][i]+end[key][i])/2)<1e-12);
});

test('无传感器时按主题取亮度；lux 极值钳制；夜间色板保持阅读对比度预算', () => {
  const {ctx, flags} = engine();
  const style = {};
  const state = {lux:null, view:{style:{setProperty:(k,v)=>{style[k]=v;}},querySelector:()=>null}};
  ctx.updateAuroraPalette(state); assert.equal(state.bright,0.98);
  flags.systemDark=true;
  ctx.updateAuroraPalette(state); assert.equal(state.bright,0.98,'显式日间优先于系统深色');
  ctx.document.body.dataset.theme='dark'; ctx.updateAuroraPalette(state); assert.equal(state.bright,0.78);
  state.lux=0;ctx.updateAuroraPalette(state);assert.equal(state.bright,0.56);
  state.lux=1e9;ctx.updateAuroraPalette(state);assert(Math.abs(state.bright-1.14)<1e-12);
  const linear = c => c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;
  const foreground=[238,244,252].map(c=>linear(c/255));
  const luminance = rgb => rgb.reduce((sum,c,i)=>sum+c*[0.2126,0.7152,0.0722][i],0);
  for(const key of ['c1','c2','c3']) {
    const rgb=state.palette[key].map(c=>Math.min(1,c*state.bright));
    assert(rgb.every(c=>c<=0.388));
    assert((luminance(foreground)+0.05)/(luminance(rgb.map(linear))+0.05)>=4.5);
  }
});

test('离开大厅、切后台或关闭动态均阻止运行，停帧清理 rAF、计时器和传感器', () => {
  const {ctx,flags,cancelled,cleared}=engine();
  let open=true,stopped=0,reset=0;
  const view={dataset:{},classList:{contains:()=>open},querySelectorAll:()=>[{style:{removeProperty:()=>reset++}}]};
  const state={view,suspended:false,raf:123,minute:456,pointer:true,sensor:{stop:()=>stopped++}};
  assert.equal(ctx.auroraMayRun(state),true);
  open=false;assert.equal(ctx.auroraMayRun(state),false);open=true;
  ctx.document.hidden=true;assert.equal(ctx.auroraMayRun(state),false);ctx.document.hidden=false;
  flags.reduced=true;assert.equal(ctx.auroraMayRun(state),false);flags.reduced=false;
  state.suspended=true;assert.equal(ctx.auroraMayRun(state),false);
  ctx.stopAurora(state);
  assert.deepEqual(cancelled,[123]);assert.deepEqual(cleared,[456]);
  assert.equal(state.raf,0);assert.equal(state.minute,0);assert.equal(state.pointer,false);
  assert.equal(view.dataset.auroraRunning,'false');assert.equal(stopped,1);assert.equal(reset,1);
});
