'use strict';
const featureFixture = require('./feature_fixture');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
function part(dir, prefix) {
  const root = path.join(__dirname, '../src', dir);
  return fs.readFileSync(path.join(root, fs.readdirSync(root).find(f => f.startsWith(prefix))), 'utf8');
}
const imp = prefix => part('shell_importer', prefix);
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((r, j) => { resolve = r; reject = j; });
  return { promise, resolve, reject };
}
function view(bridge, apply) {
  const src = imp('60_10');
  return new Function('window', 'importAndApply',
    src.slice(0, src.indexOf('async function importAndApply')) +
    src.slice(src.indexOf('function base64ToBytes'), src.indexOf('async function afterImport')) +
    ';return notifyViewFile')({ __SecurityEngine: bridge }, apply);
}
test('连续打开三个同名包，异步确认后再读下一包，解析失败不阻塞后续', async () => {
  const queue = [1,2,3], seen = [];
  const notify = view({
    pendingImportInfo: () => queue.length && JSON.stringify({token:queue[0],hasNext:queue.length>1,size:1,name:'same.bank'}),
    pendingImportChunk: (_,len,t) => Buffer.from([t]).toString('base64'),
    consumePendingImport: async t => { await tick(); assert.equal(queue.shift(),t); }
  }, async bytes => { seen.push(bytes[0]); return bytes[0] !== 2; });
  await notify();
  assert.deepEqual(seen,[1,2,3]);
  assert.deepEqual(queue,[]);
});
test('Android 连续打开文件时只消费各自 token，同一失败通知不重试', async () => {
  for (const next of [1, 2]) {
    const gate = deferred(), seen = [], consumed = [];
    let token = 1;
    const notify = view({
      pendingImportInfo: () => token && JSON.stringify({token, name: String(token), size: 3}),
      pendingImportChunk: () => 'YWJj',
      consumePendingImport: t => { consumed.push(t); if (token === t) token = null; }
    }, async (_, name) => {
      seen.push(name);
      if (name === '1') { await gate.promise; return false; }
      return true;
    });
    const task = notify();
    await tick();
    token = next;
    notify(); notify();
    gate.resolve();
    await task;
    await tick();
    assert.deepEqual(seen, next === 1 ? ['1'] : ['1','2']);
    assert.deepEqual(consumed, next === 1 ? [] : [2]);
  }
});
test('Android 读取元信息尚未完成时收到重复通知，不启动并行导入', async () => {
  let n = 0;
  const notify = view({pendingImportInfo: async () => '{"token":1,"size":3}',
    pendingImportChunk: () => 'YWJj'}, async () => { n++; return false; });
  await Promise.all([notify(),notify()]);
  assert.equal(n,1);
});
function lan(bridge) {
  const timers = new Set();
  const App = new Function('window','document','setInterval','clearInterval',
    'return ' + featureFixture(part('app','50_20'), part('app','50_30')))(
    {__SecurityEngine:bridge}, {getElementById:()=>null}, f => { timers.add(f); return f; }, f=>timers.delete(f));
  const app = Object.assign(new App(), {
    buildLanSyncPayloadJsonSync: ()=>'{}', setLanSyncStatus(){}, stopLanQuickSync(){},
    buildBackupBankRemap:()=>({remap:{}}), validateBackupPayload:()=>null, flushLanSyncUserStore:async()=>{},
    closeLanSyncModal(){}, showToast(){}, formatLanSyncSummary:()=>''
  });
  return {app,timers};
}
test('配对重开等待旧启动和异步停止，过期回复不关闭新监听', async () => {
  const first = deferred(), stop = deferred(), order=[];
  const {app,timers}=lan({
    lanSyncStart(){ order.push('start'); return order.length===1 ? first.promise : {ok:true}; },
    lanSyncStop(){ order.push('stop'); return stop.promise; }
  });
  const old=app.startLanSyncHost();
  app.stopLanSyncHost();
  const current=app.startLanSyncHost();
  first.resolve({ok:true});
  await tick();
  assert.deepEqual(order,['start','stop']);
  stop.resolve();
  await Promise.all([old,current]);
  assert.deepEqual(order,['start','stop','start']);
  assert.equal(timers.size,1);
});
test('旧配对合并完成不得关掉新会话', async () => {
  const gate=deferred();
  const {app,timers}=lan({lanSyncStart:()=>({ok:true}),lanSyncPoll:()=>'{}',lanSyncStop(){}});
  app.receiveTransfer=()=>gate.promise;
  await app.startLanSyncHost();
  const oldPoll=app._lanSyncPollTimer();
  await tick();
  await app.startLanSyncHost();
  gate.resolve({});
  await oldPoll;
  assert.equal(timers.size,1);
  assert.ok(timers.has(app._lanSyncPollTimer));
});
test('同名小节分章节统计，补丁追加后重算', () => {
  const normalize=new Function('window',imp('20_20')+imp('20_30')+
    imp('20_40').split('async function inlineImages(')[0]+';return normalizeBank')({});
  const bank=normalize({name:'test',questions:['a','b'].map(chapterId=>({
    chapterId,sectionId:'1',question:chapterId,options:['one','two'],answer:'B'
  }))});
  assert.deepEqual(bank.chapters.map(c=>c.sections[0].questionCount),[1,1]);
  const wiring=imp('60_10');
  bank.questions.push({...bank.questions[0],id:'new'});
  new Function('bank','added',imp('20_40').split('function normalizeBank(')[0] + wiring.slice(wiring.indexOf('if (added > 0 && Array.isArray(bank.chapters))'),
    wiring.indexOf('cleanLegacyBank(bank);', wiring.indexOf('if (added > 0 && Array.isArray(bank.chapters))'))))(bank,1);
  assert.deepEqual(bank.chapters.map(c=>c.sections[0].questionCount),[2,1]);
});
function searchFixture() {
  const window={};
  new Function('window','ShellUserStore',imp('60_20').split('window.ShellSearchIndex = ShellSearchIndex;')[0]+
    'window.ShellSearchIndex = ShellSearchIndex;')(window,{isAvailable:()=>false});
  const idx=window.ShellSearchIndex;
  const bank={id:'a',questions:Array.from({length:500},(_,id)=>({id,question:'ship '+id,analysis:id===499?'ocean':''}))};
  idx.buildIndexForBank(bank);
  return {idx,bank};
}
test('跨库对同一库返回完整上限，多个库先排序再截断', async () => {
  const {idx,bank}=searchFixture();
  const opts={banks:[bank],query:'ship',limit:80};
  assert.deepEqual(await idx.search({...opts,scope:'all'}),await idx.search(opts));
  const other={id:'b',questions:[{id:0,question:'ship ocean'}]};
  idx.buildIndexForBank(other);
  const top=await idx.search({scope:'all',banks:[bank,other],query:'ship ocean',limit:2});
  assert.deepEqual(top.map(h=>h.bankId),['b','a']);
  assert.ok(!top[1].partial);
});
test('缺失关键词只作部分匹配，完整解析命中优先，界面明确标注', async () => {
  const {idx,bank}=searchFixture();
  const hits=await idx.search({banks:[bank],query:'ship missingtoken'});
  assert.ok(hits.length && hits.every(h=>h.partial));
  const App=new Function('window','return '+featureFixture(part('app','40_search')))({ShellSearchIndex:idx});
  const dom={sheetSearchResults:{style:{}},sheetTileGrid:{style:{}}};
  const app=Object.assign(new App(),{dom,banks:[bank],sheetSearchScope:'all',sheetSearchQuery:'ship missingtoken',
    escapeHtml:String,highlightSnippetText:String});
  app.renderSheetSearch();
  await tick();
  assert.match(dom.sheetSearchResults.innerHTML,/部分匹配/);
  const full=await idx.search({banks:[bank],query:'ship ocean'});
  assert.equal(full[0].qid,'499');
  assert.ok(!full[0].partial);
});
function aiFixture() {
  const timers=new Map(), reqs=[];
  const request=cb=>{const d=deferred();reqs.push({...d,cb});return d.promise;};
  const window={AIAssistant:{configured:()=>true, explain:(_,o)=>request(o.onStreamDelta),followup:(_,cb)=>request(cb)}};
  const body={querySelector:()=>null,appendChild(){}};
  const doc={createElement:()=>({scrollIntoView(){},querySelector:s=>s==='.ai-followup-body'?{}:null})};
  const src=part('ai_ui','50_').split('function onSettingsClosed()')[0];
  const api=new Function('window','document','setTimeout','clearTimeout',`
    let _currentMode,_currentCtx,_reqSeq=0,_explainWaitTimer,_explainStreamTimer,_followupStreamTimer,
      _followupHistory=[],_panelView='ready',_followupBusy=false,_lastResult,_partialExplanation;
    function clearExplainStreamTimer(){clearTimeout(_explainWaitTimer);clearTimeout(_explainStreamTimer);_explainStreamTimer=_explainWaitTimer=null;}
    function clearFollowupStreamTimer(){clearTimeout(_followupStreamTimer);_followupStreamTimer=null;}
    function setAskBusy(b){_followupBusy=b} function setModeTabs(){} function updateContextBanner(){}
    function renderLoading(){_panelView='loading'} function renderResult(){_panelView='ready'}
    function bodyEl(){return window.body} const esc=String,stripThinkForDisplay=String,miniMd=String;
    ${src}
    return {runExplain,runFollowup,reset(){_reqSeq++;clearFollowupStreamTimer();setAskBusy(false)}}
  `)(Object.assign(window,{body}),doc,(f,t)=>{timers.set(f,t);return f;},f=>timers.delete(f));
  return {api,reqs,timers};
}
for(const method of ['runExplain','runFollowup']) test('AI 旧请求成功、失败、取消不影响新请求 '+method, async()=>{
  for(const error of [null,Error('failed'),Object.assign(Error('cancel'),{name:'AbortError'})]){
    const {api,reqs,timers}=aiFixture();
    const first=api[method]('old');
    if(method==='runFollowup')api.reset();
    const second=api[method]('new');
    reqs[1].cb('x','x');
    if(error)reqs[0].reject(error);else reqs[0].resolve('done');
    await first;
    assert.deepEqual([...timers.values()],[1000,50]);
    reqs[1].resolve('ok');
    await second;
    assert.equal(timers.size,0);
  }
});

test('14 第二个通知丢失时重查原生槽，只处理未读 token',async()=>{
  for(const success of [false,true]){
    let token=1;
    const seen=[],consumed=[];
    const notify=view({
      pendingImportInfo:()=>JSON.stringify({token,name:String(token),size:3}),
      pendingImportChunk:()=> 'YWJj',
      consumePendingImport:t=>consumed.push(t)
    },async(_,name)=>{
      seen.push(name);
      if(name==='1'){token=2;return success}
      return true;
    });
    await notify();
    assert.deepEqual(seen,['1','2']);
    assert.deepEqual(consumed,success?[1,2]:[2]);
  }
});
test('14 短分片不提交残缺文件，不消费失败 token，重开可重试',async()=>{
  let truncated=true;
  const applied=[],consumed=[];
  const notify=view({
    pendingImportInfo:()=>JSON.stringify({token:3,size:6,chunk:3}),
    pendingImportChunk:off=>off&&truncated?'YQ==':'YWJj',
    consumePendingImport:t=>consumed.push(t)
  },async bytes=>{applied.push(bytes.length);return true});
  await notify();
  assert.deepEqual(applied,[]);assert.deepEqual(consumed,[]);
  truncated=false;
  await notify();assert.deepEqual(applied,[6]);assert.deepEqual(consumed,[3]);
});
test('15 一键握手延迟读取拒绝回包，不能停止新配对码主机',async()=>{
  const ask=deferred(),reading=deferred(),calls=[];
  const {app,timers}=lan({
    lanSyncStop(){calls.push('stop')},lanSyncStart(){calls.push('start');return {ok:true}}
  });
  delete app.stopLanQuickSync;
  Object.assign(app,{getLanDeviceName:async()=>'local',prepareLanSyncPayloadJson:async()=>'{}',
    discoverLanQuickPeer:async()=>({url:'http://mock.invalid',device:'other'}),
    _lanHttpFetch:async()=>({ok:false,text(){reading.resolve();return ask.promise}})});
  const first=app.startLanQuickSync();
  await reading.promise;
  await app.startLanSyncHost();
  ask.resolve('{}');await first;await tick();
  assert.equal(calls.at(-1),'start');
  assert.equal(timers.size,1);
});
test('15 旧确认响应不得覆盖新状态，旧配对合并事务在提交前可取消',async()=>{
  const reply=deferred(),commit=deferred(),started=deferred();
  const {app}=lan({lanSyncRespondRequest:()=>reply.promise,lanSyncStart:()=>({ok:true}),lanSyncPoll:()=>'{}'});
  delete app.stopLanQuickSync;
  app._lanQuickSeq=1;app._lanQuickActive=true;
  app.showLanQuickConfirmCard('x','old');
  const old=app.respondLanQuickConfirm(true);
  await app.startLanSyncHost();
  reply.resolve();await old;
  assert.notEqual(app._lanQuickLastPeerName,'old');
  let published=false;
  app.receiveTransfer=async(_,options)=>{started.resolve();await commit.promise;options.guard?.();published=true;return {}};
  const poll=app._lanSyncPollTimer();
  await started.promise;app.stopLanSyncHost();commit.resolve();await poll;
  assert.equal(published,false);
});

test('17 补丁在已有章节追加新小节，同 ID 在别章出现也要建目录',()=>{
  const chapters=[{id:'a',sections:[{id:'1',title:'旧节'}]},{id:'b',sections:[{id:2,title:'另一节'}]}];
  const questions=[{chapterId:'a',sectionId:1},{chapterId:'b',sectionId:'2'},
    {chapterId:'a',sectionId:2,sectionTitle:'新增'},{chapterId:'a',sectionId:'2',sectionTitle:'新增'}];
  const recount=new Function(imp('20_40').split('function normalizeBank(')[0]+';return recountBankSections')();
  recount(chapters,questions);recount(chapters,questions);
  assert.deepEqual(chapters.map(c=>c.sections.map(s=>[s.title,s.questionCount])),[[['旧节',1],['新增',2]],[['另一节',1]]]);
});
test('18 词干匹配不受同库其他题含复数的影响，跨库排序先完整后部分',async()=>{
  const {idx}=searchFixture();
  const a={id:'stem',questions:[{id:'one',question:'ship',analysis:'ocean'},{id:'two',question:'ships'}]};
  const b={id:'exact',questions:[{id:'three',question:'ships ocean'}]};
  for(const bank of [a,b])idx.buildIndexForBank(bank);
  const hits=await idx.search({scope:'all',banks:[a,b],query:'ships ocean',limit:2});
  assert.deepEqual(hits.map(x=>[x.qid,x.partial]),[['three',false],['one',false]]);
});
test('18 中英文相邻时缺失的单字不能算作完整命中',async()=>{
  const {idx,bank}=searchFixture();
  const hits=await idx.search({banks:[bank],query:'船ship',limit:3});
  assert.ok(hits.length&&hits.every(x=>x.partial));
});
for(const method of ['runExplain','runFollowup']) test('19 已结束请求的延迟流式片段不再启动刷新 '+method,async()=>{
  const {api,reqs,timers}=aiFixture();
  const old=api[method]('first');
  reqs[0].resolve('ok');await old;
  reqs[0].cb('late','late');
  assert.equal(timers.size,0);
});
test('19 被替换的等待和流式停止按钮不能取消后续讲解',()=>{
  const buttons=[];
  const element=()=>({appendChild(){},addEventListener:(_,fn)=>buttons.push(fn)});
  const doc={getElementById:()=>element(),createElement:element};
  const loading=part('ai_ui','20_').split('function renderLoading(mode)')[1];
  const stream=part('ai_ui','30_');
  const execute=new Function('document','window',`
    let _reqSeq=1,_panelView,_lastResult,_partialExplanation;
    const body={appendChild(){}},bodyEl=()=>body,MODE_LABEL={},miniMd=String,stripThinkForDisplay=String;
    const setAskFooterVisible=()=>{},showToastSafe=()=>{},renderIntro=()=>{},renderError=()=>{},clearExplainStreamTimer=()=>{};
    function renderLoading(mode)${loading}
    ${stream.slice(stream.indexOf('function renderStreamingExplain('),stream.indexOf('\n  }',stream.indexOf('function renderStreamingExplain('))+4)}
    renderLoading('test');renderStreamingExplain('test','first','',{},1);
    _reqSeq++;renderLoading('test');
  `);
  let aborts=0;
  execute(doc,{AIAssistant:{abort(){aborts++}}});
  assert.equal(buttons.length,3);
  buttons[0]();buttons[1]();assert.equal(aborts,0);
  buttons[2]();assert.equal(aborts,1);
});
