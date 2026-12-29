'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const source=name=>fs.readFileSync(path.join(root,name),'utf8');

function environment() {
  let now=0,seq=0;
  const timers=new Map();
  class Element {
    constructor(tag='div') {
      this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.listeners={};this.attributes={};this.offsetHeight=48;
      const classes=new Set();
      this.classList={add:(...names)=>names.forEach(n=>classes.add(n)),remove:(...names)=>names.forEach(n=>classes.delete(n)),contains:n=>classes.has(n),toggle:(n,value)=>{value=value??!classes.has(n);value?classes.add(n):classes.delete(n);return value;}};
      Object.defineProperty(this,'className',{get:()=>[...classes].join(' '),set:value=>{classes.clear();value.split(/\s+/).filter(Boolean).forEach(n=>classes.add(n));}});
      this.style={setProperty:(key,value)=>this.style[key]=value,removeProperty:key=>delete this.style[key]};
    }
    appendChild(child){child.parentNode=this;this.children.push(child);return child;}
    insertBefore(child,before){child.parentNode=this;this.children.splice(this.children.indexOf(before),0,child);}
    removeChild(child){this.children.splice(this.children.indexOf(child),1);child.parentNode=null;}
    get firstChild(){return this.children[0];}
    setAttribute(name,value){this.attributes[name]=String(value);}
    getAttribute(name){return this.attributes[name];}
    addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}
    removeEventListener(name,fn){this.listeners[name]=(this.listeners[name]||[]).filter(x=>x!==fn);}
    dispatch(name,props={}){for(const fn of [...(this.listeners[name]||[])])fn({target:this,button:0,isPrimary:true,pointerId:1,clientX:10,clientY:10,preventDefault(){},stopPropagation(){},...props});}
    querySelector(selector){return this.children.find(el=>el.classList.contains(selector.slice(1)))||null;}
    closest(selector){return selector.startsWith('.')&&this.classList.contains(selector.slice(1))?this:null;}
    setPointerCapture(id){this.pointer=id;}
    releasePointerCapture(id){if(this.pointer===id)this.pointer=null;}
    hasPointerCapture(id){return this.pointer===id;}
    getBoundingClientRect(){return {left:0,top:0,right:100,bottom:40,width:100,height:40};}
  }
  class Clock extends Date {static now(){return now;}}
  const win=new Element(), doc=new Element();
  doc.documentElement={dataset:{motion:'full'}};doc.hidden=false;doc.createElement=tag=>new Element(tag);
  win.matchMedia=()=>({matches:false});
  const ctx=vm.createContext({window:win,document:doc,Date:Clock,Math,Number,String,Array,Map,Boolean,Promise,
    setTimeout:(fn,ms)=>{const id=++seq;timers.set(id,{fn,at:now+ms});return id;},clearTimeout:id=>timers.delete(id),
    requestAnimationFrame:fn=>{const id=++seq;timers.set(id,{fn,at:now+16});return id;},cancelAnimationFrame:id=>timers.delete(id)});
  const UI=vm.runInContext(require('./feature_fixture')(source('src/app/27_10_ui_interaction_details.js')+source('src/app/20_35_bind_interaction_detail_events.js')+source('src/app/30_30_scope_shuffle_translation.js')),ctx);
  const app=new UI();app.dom={appToast:new Element(),examSubmitBtn:new Element('button')};
  const advance=ms=>{const end=now+ms;let count=0;while(true){const next=[...timers].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;assert(++count<1000,'定时器不能无界重入');now=next[1].at;timers.delete(next[0]);next[1].fn();}now=end;};
  return {app,win,doc,advance,timers,Element};
}

test('Toast 按场景自适应时长：跳题快闪、普通短/长、错误与撤销分档，显式传参保持原值',()=>{
  const {app}=environment();
  app.showToast('已直达第 5 题');assert.equal(app._toastStack[0].duration,950);
  app.showToast('已定位到「第一章」并跳到该题');assert.equal(app._toastStack[0].duration,950);
  app.showToast('已保存设置');assert.equal(app._toastStack[0].duration,1200);
  app.showToast('这是一条比较长的常规提示信息内容啦');assert.equal(app._toastStack[0].duration,1500);
  app.showToast('保存失败，请重试');assert.equal(app._toastStack[0].duration,2200);
  app.showToast('已删除一条笔记',null,{label:'撤销',handler:()=>{}});assert.equal(app._toastStack[0].duration,2600);
  app.showToast('自定义时长',3100);assert.equal(app._toastStack[0].duration,3100);
});

test('Toast 保持三条上限，重复续期，展开暂停整组，恢复后各自按剩余时长退出',()=>{
  const {app,advance}=environment();
  app.showToast('first',1200);advance(200);app.showToast('second',1800);advance(200);app.showToast('third',2400);
  const first=app._toastStack[2];
  app.setToastExpanded(true);
  assert.equal(first.remaining,800);
  const remains=app._toastStack.map(t=>t.remaining);
  advance(5000);assert.deepEqual(app._toastStack.map(t=>t.remaining),remains);
  app.setToastExpanded(false);advance(801);
  assert.equal(first.removed,true);assert.equal(app._toastStack.length,2);
  advance(1800);assert.equal(app._toastStack.length,0);
  app.showToast('duplicate',800);app.showToast('duplicate',1000);assert.equal(app._toastStack.length,1);
  app.showToast('2');app.showToast('3');app.showToast('4');assert.equal(app._toastStack.length,3);
});

test('Toast 撤销只执行一次；上滑移除、下滑保留；捕获丢失后计时恢复',()=>{
  const {app,advance}=environment();let actions=0;
  app.showToast('undo',1000,{handler:()=>actions++});
  const item=app._toastStack[0], button=item.el.querySelector('.app-toast-action-btn');
  button.dispatch('click');button.dispatch('click');assert.equal(actions,1);
  app.showToast('swipe',1000);const swipe=app._toastStack[0];
  swipe.el.dispatch('pointerdown',{clientY:100});advance(2000);assert(!swipe.removed);
  swipe.el.dispatch('pointermove',{clientY:131});assert(!swipe.removed);
  swipe.el.dispatch('pointermove',{clientY:70});assert(swipe.removed);
  app.showToast('cancelled pointer',1000);const last=app._toastStack[0];
  last.el.dispatch('pointerdown');last.el.dispatch('pointercancel');advance(1001);assert(last.removed);
});

test('长按 800ms 才进入原交卷确认；松手、移出、失焦、切后台及会话更换均取消',()=>{
  const {app,advance,win,doc}=environment();let confirmations=0;
  app.examSession={view:'running',status:'running'};app.confirmSubmitExam=()=>confirmations++;
  app.bindExamHoldEvents();const button=app.dom.examSubmitBtn;
  button.dispatch('pointerdown');advance(799);button.dispatch('pointerup');advance(100);assert.equal(confirmations,0);
  button.dispatch('pointerdown');advance(800);assert.equal(confirmations,1);
  button.dispatch('pointerup');advance(1000);assert.equal(confirmations,1);
  for(const cancel of [()=>button.dispatch('pointercancel'),()=>button.dispatch('pointermove',{clientX:200}),()=>win.dispatch('blur'),()=>{doc.hidden=true;doc.dispatch('visibilitychange');},()=>{app.examSession={view:'running',status:'running'};}]){
    doc.hidden=false;button.dispatch('pointerdown');advance(300);cancel();advance(800);assert.equal(confirmations,1);
  }
});

test('点阵保留原始计数，大题库按比例限定 40 格，空库和异常数字不产生虚假点',()=>{
  const {app}=environment();
  assert.equal(app.renderKnowledgeDots(0,0,0),'');
  const exact=app.renderKnowledgeDots(10,6,2);
  assert.equal((exact.match(/class="knowledge-dot /g)||[]).length,10);
  assert.match(exact,/答对 6 · 答错 2 · 未答 2/);
  const large=app.renderKnowledgeDots(100000,40000,20000);
  assert.equal((large.match(/class="knowledge-dot /g)||[]).length,40);
  assert.match(large,/按比例显示/);
  assert(!app.renderKnowledgeDots(4,NaN,-3).includes('NaN'));
});

test('同步指示灯只使用状态与提示文案，不改变数据或网络请求',()=>{
  const {app,Element}=environment();const el=new Element();
  for(const [text,kind,state] of [['正在增量同步…','','busy'],['同步成功','ok','success'],['同步失败','err','error'],['请填写地址','','idle']]){
    app.syncStatusIndicator(el,text,kind);assert.equal(el.dataset.syncState,state);
  }
});
