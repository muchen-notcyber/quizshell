'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname,'..');
const read = file => fs.readFileSync(path.join(root,file),'utf8');
function source(dir) {
  return fs.readdirSync(path.join(root,'src',dir)).filter(f=>f.endsWith('.js')).sort()
    .map(f=>read('src/'+dir+'/'+f)).join('');
}
const appSource = new vm.Script(source('app'),{filename:'src/app'});
const importerSource = new vm.Script(source('shell_importer'),{filename:'src/shell_importer'});
const noop = () => {};
const plain = x => JSON.parse(JSON.stringify(x));
function setup() {
  const ls = new Map();
  const localStorage = {
    get length(){ return ls.size; },
    key:i=>[...ls.keys()][i], getItem:k=>ls.get(k)??null,
    setItem:(k,v)=>ls.set(k,String(v)), removeItem:k=>ls.delete(k)
  };
  const document = {readyState:'loading',addEventListener:noop,body:{contains:()=>true}};
  const ctx = vm.createContext({console,localStorage,document,navigator:{},structuredClone,
    setTimeout,clearTimeout,setInterval,clearInterval,addEventListener:noop,TextEncoder,TextDecoder});
  ctx.window=ctx;
  importerSource.runInContext(ctx);
  appSource.runInContext(ctx);
  const a = Object.assign(Object.create(ctx.QuizApp.prototype),{
    banks:[{id:'b',name:'test',questions:[]}],currentBankId:'b',dom:{},_books:new Map(),
    _practiceProgress:new Map(),_answerSummaries:new WeakMap(),userVocabList:[],vocabSelected:new Set(),
    getCurrentBank(){return this.banks[0]},getCurrentBankAnswers(){return this.userAnswersMap.b},
    getBankShortName:()=> 'test',guardBulkReset:async()=>true,showToast:noop,
    showConfirm(o){this.confirmed=o.onConfirm()}
  });
  for(const k of ['userAnswersMap','userCausesMap','userFavoritesMap','userFsrsMap','userNotesMap','wrongCountsMap'])
    a[k]={b:{}};
  a.userPlaylistsMap={b:[]};
  for(const k of ['renderBankDrawerContent','emit','endPracticeRound','applyScopeAndRender','renderCurrentQuestion',
    'updateCompactProgress','updateDynamicDock','clearAutoAdvanceTimers','renderExamResult','updateVocabBadge',
    'refreshVocabReciteQueue','saveLastState','markSyncDirty','flushLastState','loadBankData']) a[k]=noop;
  const normalize=questions=>ctx.ShellImporter.normalizeBank({name:'sample',questions}).questions;
  return {a,ctx,ls,normalize};
}

// 真实用户存储分片，注入可延迟、可拒绝的 IDB 事务。
async function examFixture() {
  const {a,ctx,ls}=setup();
  const disk=new Map();
  const storeCtx=vm.createContext({window:ctx,structuredClone,localStorage:ctx.localStorage,indexedDB:{},
    KV_STORE:'kv',dbGetAllFrom:async()=>[],dbDeleteFrom:async(_,k)=>disk.delete(k),
    dbPutTo:async(_,row)=>disk.set(row.key,structuredClone(row.value)),console:{warn:noop}});
  vm.runInContext(read('src/shell_importer/10_20_user_store.js'),storeCtx);
  const store=ctx.ShellUserStore;
  await store.preloadAll();
  await store.set('exam_history:b',[{id:'old'}]);
  await store.set('exam_draft:b',{questionIds:['q'],bankId:'b'});
  const messages=[];
  a.showToast=(text,ms,action)=>messages.push({text,action});
  a.examSession={status:'running',view:'running',bankId:'b',questions:[{id:'q',answer:'A'}],
    answers:{q:'B'},durationSec:60,startStamp:Date.now()-10000};
  return {a,ctx,ls,storeCtx,disk,store,messages};
}

module.exports={setup,examFixture,plain,noop,read};
