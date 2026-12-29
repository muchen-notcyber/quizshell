'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '../src/app');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const registry = read('07_10_features.js');
const shards = fs.readdirSync(root).filter(f => /^(10|[2-8]\d)_.*\.js$/.test(f));
const eq = assert.equal;
const listeners = method => (u, env) => {
  u[method]();
  assert.ok(env.events.length > 0, method + ' should install event listeners');
};

// Every probe gets one feature, with no application class, global app or other UI features.
const probes = {
  AnswerRules: u => eq(u.normalizeAnswerKeys('B, a'), 'AB'),
  StartupAndPreferences: u => eq(u.isAnyModalOrDrawerOpen({ ignoreHome: true }), true),
  BankAnswersPersistence: u => {
    u.saveBankCauses('b');
    assert.ok(u._saveCausesTimers.has('b'));
    u.clearPendingSaveTimers();
    eq(u._saveCausesTimers.size, 0);
  },
  TwinQuestions: u => eq(u.cleanOptionText('text'), 'text'),
  StatsAndDom: u => eq(u.getBankShortName({name:'demo'}), 'demo'),
  BindShellExamEvents: listeners('bindHeaderDrawerEvents'),
  BindSyncEvents: listeners('bindBackupSyncEvents'),
  BindPracticeEvents: listeners('bindSheetTileEvents'),
  BindInteractionDetailEvents: listeners('bindReadingDeskEvents'),
  BindOverlayVocabEvents: listeners('bindResetAndOverlayEvents'),
  BindGlobalEvents: listeners('bindKeyboardGlobalEvents'),
  EventsNavigation: (u,e) => { u.bindEvents(); eq(e.calls.length, 10); },
  Swipe: listeners('initSwipeGestures'),
  PracticeNavigation: (u,e) => {
    e.state.currentIndex=0;
    e.state.currentList=[];
    u.setPracticeAnalysisMode('manual',false);
    eq(e.state.practiceAnalysisMode,'manual');
    eq(e.calls.at(-1)[1],'practiceAnalysisMode:changed');
    e.state.currentList=[{id:'q'}];
    e.services.getCurrentBankAnswers=()=>({q:{answered:true,isCorrect:true}});
    u.dom.analysisPanel.classList.contains=k=>k==='show';
    let updated;
    u.applyPracticeAnalysisDefault=correct=>{updated=correct;};
    u.setPracticeAnalysisMode('always',false);
    eq(updated,true);
  },
  RichText: u => eq(u.formatRichText('2>1'), '2&gt;1'),
  ImagePreview: u => { u.dom.imageModal = null; u.closeImageLightbox(); eq(u._lightboxDragged,false); },
  PracticeVisits: u => assert.ok(u.practiceQuestionSignature({question:'stem'}).includes('stem')),
  PracticeTools: u => { u.endPracticeRound(); eq(u._practiceTrail.length,0); },
  UiInteractionDetails: u => eq(u.sheetStatusCategory({id:1},{},{1:true}),2),
  V3DisplayDetails: u => { const box={}; u.renderLanPairCode(box,'42'); eq(box.textContent,'42--'); },
  V4SpatialDetails: (u,e) => { u.setUiSkin('unknown'); eq(e.document.documentElement.dataset.uiSkin,'liquid'); },
  OverlayBack: u => eq(u.handleBackAction(),true),
  QuestionRenderAnswer: u => {
    let result;
    u.processPracticeInput=(...args)=>{result=args;};
    u.handleOptionClick('B');
    assert.deepEqual(result,['B',false]);
  },
  SheetDrawersReset: u => { u.closeResetModal(); eq(u.dom.resetModal.classList.contains('open'),false); },
  ScopeShuffleTranslation: u => assert.deepEqual([...u.shuffleArray([1,2])].sort(),[1,2]),
  SearchNotesTts: u => eq(u.escapeHtml('<&'), '&lt;&amp;'),
  QuestionNotes: u => { u._inlineNoteSaveTimer=1; u.clearInlineNoteTimer(); eq(u._inlineNoteSaveTimer,null); },
  SpeechRate: u => eq(u.getSpeechRateSteps()[2].value,.85),
  DisplayShortcuts: u => eq(u.getFontScaleBounds().step,.05),
  Speech: u => eq(u.edgeTtsReady(),false),
  SelectionDictionary: u => { u.hideTextTransCard(); eq(u._transCardSeq,1); },
  BackupExportImport: u => assert.ok(u.isGzipBytes([31,139])),
  LanQuickSync: u => assert.throws(()=>u.lanTransferOptions(()=>false).guard(),/配对/),
  LanSyncHostJoin: (u,e) => {
    u.rememberLanSyncPeer('http://192.168.1.2:8080/');
    eq(e.saved.get('quiz_lan_last_sync_origin'),'http://192.168.1.2:8080');
  },
  AccountSyncDelta: u => eq(Object.hasOwn(u.compactAccountPayload({banks:{},vocab:[],vocabByBank:{b:[]}}),'vocab'),false),
  CloudSync: async u => eq(await u.cloudSyncStatus({request:async name=>({data:name}),guard(){}}),'status'),
  BackupImportMerge: u => eq(u.normalizeBackupText('\uFEFF  text '),'text'),
  ApplyBackupPayload: (u,e) => {
    e.services.checkRestoreEntries=()=>{throw Error('invalid entry');};
    assert.throws(()=>u.applyBackupPayload({banks:{b:{}}}),/invalid entry/);
    eq(e.calls.length,0);
  },
  Transfer: u => eq(u.noteSignature({text:'note',updatedAt:3}),'old-note@3'),
  Recovery: u => eq(u.transferFingerprint({exportedAt:10}), '{"exportedAt":0}'),
  RecoveryUi: u => assert.match(u.backupStatusText(),/数据与恢复/),
  Offline: u => eq(u.spaceLabel(2048),'2.0 KB'),
  WebdavConfigRequest: u => eq(u._webdavJoinUrl('https://demo.invalid/','x'),'https://demo.invalid/x'),
  WebdavSync: u => { u._scheduleWebdavDirtySync=()=>{}; u.markSyncDirty('b'); assert.ok(u._webdavDirtyBanks.has('b')); },
  IosBackupGuard: u => { u.loadBackupGuardState=()=>({answerSerial:'5'}); eq(u.backupAnswerSerial(),5); },
  StatsScreen: u => { u.closeStatsScreen(); eq(u.dom.statsScreen.classList.contains('open'),false); },
  StatsChartInteractions: listeners('bindStatsChartEvents'),
  OnboardingExamSetup: (u,e) => { e.state.examConfig={size:5}; u.saveExamConfig(); eq(e.saved.get('quiz_exam_config_v1'),'{"size":5}'); },
  ExamHistorySetup: u => { u.saveExamChapterSelection=u.renderExamChapterPicker=()=>{}; u.clearExamChapters(); eq(u.examSelectedChapters.length,0); },
  ExamRunning: u => { u._examTimer=7; u.stopExamTimer(); eq(u._examTimer,null); },
  ExamResultReview: u => { u.closeExamSheet(); eq(u.dom.examSheetOverlay.classList.contains('open'),false); },
  AnalysisTranslation: u => eq(u.getStemTranslation('【正确】'),'【______】'),
  ExamPaper: u => eq(u.cleanPaper(null,[]),null),
  VocabData: u => eq(u.isVocabDue({srs:{due:1}}),true),
  VocabModalViews: u => eq(u.vocabStarLabel(2),'核心必背'),
  VocabTagsSelectTest: u => {u.closeVocabTagPicker(); eq(u._tagPickerWords,null);},
  Playlists: u => {u.userPlaylistsMap={b:['item']}; eq(u.getBankPlaylists('b')[0],'item');},
  LearningHistory: u => eq(u.studyCauses().negative[1],'careless'),
  StudyPlan: u => assert.ok(u.validPlanDate('2024-02-29')),
  StudyTools: (u,e) => {e.state.filterMode='study'; e.state.currentBankId='b'; e.state._practiceRound={bankId:'b'}; eq(u.activePracticeRound(),u._practiceRound);},
  BankRevision: u => eq(u.revisedExamScore({}), ''),
  Language: u => assert.ok(u.lessonEnabled('demo')),
  Diagram: u => assert.deepEqual([...u.diagramPoint({left:0,top:0,width:4,height:2},0,1,1)],[.25,.5]),
  LessonLibrary: u => eq(u.mergeArchive([],[]).length,0),
  LessonCoach: u => {u.endLessonSession(); eq(u._lessonSpeech,null);},
  FsrsExamPlanner: u => eq(u.getBankExamDate('b'),'2027-01-01')
};

function environment() {
  const events=[],calls=[],saved=new Map();
  const addEventListener=(type,fn)=>events.push([type,fn]);
  function node() {
    const classes=new Set(['open']);
    return {addEventListener, dataset:{}, style:{}, setAttribute(){}, querySelectorAll:()=>[],
      classList:{contains:k=>classes.has(k),remove:(...ks)=>ks.forEach(k=>classes.delete(k))}};
  }
  const document={addEventListener,body:node(),documentElement:node(),getElementById:node,
    querySelectorAll:()=>[],querySelector:()=>null};
  const scope=vm.createContext({document,addEventListener,URL,navigator:{},setTimeout:()=>1,
    clearTimeout(){},clearInterval(){},cancelAnimationFrame(){},_TWIN_OPPOSITES:[],
    safeStorage:{get:k=>saved.get(k),set:(k,v)=>saved.set(k,v)}});
  scope.window=scope;
  return {scope,events,calls,saved,node,document};
}

for (const file of ['07_20_answer_rules.js', ...shards]) {
  test('独立运行 '+file,async()=>{
    const env=environment();
    const source=read(file);
    const helpers={
      '10_30':'06_10_twin_index.js','72_st':'05_domain_services.js','61_ex':'05_domain_services.js'
    };
    const helper=helpers[file.slice(0,5)];
    const api=vm.runInContext([registry,helper?read(helper):'',source,
      file.startsWith('07_')?'QuizFeatures.define(AnswerRules);':'','QuizFeatures'].join('\n'),env.scope);
    eq(api.names().length,1);
    eq(vm.runInContext('typeof QuizApp',env.scope),'undefined');
    const name=api.names()[0], contract=api.contract(name);
    const services=Object.fromEntries(contract.services.map(key=>[key,(...args)=>{env.calls.push([key,...args]);}]));
    Object.assign(services,{$back:()=>'handled',$hasOverlay:opts=>opts.ignoreHome,
      learningBook:()=>({prefs:{date:'2027-01-01'}}),_webdavFastHash:s=>s,
      _webdavStableStringify:JSON.stringify,loadBackupGuardState:()=>({})});
    const state={dom:Object.fromEntries(contract.elements.map(key=>[key,env.node()])),secret:42};
    const u=api.create(name,{state,services,statics:{localLanOrigin:url=>new URL(url).origin}});
    eq(u.secret,undefined);
    eq(u.stateStore,undefined);
    assert.notEqual(u,api.create(name));
    const allowed=new Set([...contract.state,...contract.services,...Object.getOwnPropertyNames(Object.getPrototypeOf(u)),'$static']);
    for(const [,key] of source.matchAll(/\bthis\??\.(\w+)/g)) {
      assert.ok(allowed.has(key)||Object.hasOwn(u.constructor,key),name+' 未声明依赖 '+key);
    }
    await probes[name](u,Object.assign(env,{services,state}));
  });
}

test('跨模块调用隔离接收者与私有状态，保留原型插件和事件身份',()=>{
  const api=vm.runInNewContext(read('06_30_state_store.js')+'\n'+registry+
    '\n({features:QuizFeatures,store:QuizStateStore})');
  const {features,store}=api;
  class Reader {
    step() {
      this.cursor=(this.cursor||0)+1;
      this.emit('move',{app:this});
      return this.paint(this.cursor);
    }
    receiver(){ return this; }
  }
  class Panel {
    paint(n) { this.last=n; return this; }
  }
  features.define(Reader,{state:'cursor dom',published:'dom',elements:'next',services:'paint emit'});
  features.define(Panel,{state:'last dom',elements:'title'});
  class Host {
    constructor(){
      store.attach(this);
      features.mount(this);
      this.dom={next:{},title:{}};
    }
    emit(name,data){ eq(data.app,this); this.event=name; }
  }
  features.install(Host);
  const a=new Host(),b=new Host();
  const reader=a.receiver(),panel=a.step();
  assert.ok(reader instanceof Reader && panel instanceof Panel);
  assert.notEqual(reader,panel);
  assert.notEqual(reader,b.receiver());
  eq(reader.last,undefined);
  eq(panel.cursor,undefined);
  eq(reader.dom.title,undefined);
  eq(panel.dom.next,undefined);
  eq(panel.dom.title,a.dom.title);
  eq(a.last,1);
  eq(b.last,undefined);
  eq(a.event,'move');
  const original=Host.prototype.paint;
  Host.prototype.paint=function(value){
    eq(this,a);
    return original.call(this,value+10);
  };
  eq(a.step(),panel);
  eq(panel.last,12);
  Host.prototype.paint=original;
  a.step();
  eq(panel.last,3);
  eq(b.step().last,1);
});

test('独立实例只使用声明的服务与节点，节点更新可见',()=>{
  const api=vm.runInNewContext(registry+'\n'+read('30_20_sheet_drawers_reset.js')+'\nQuizFeatures');
  const state={dom:{resetModal:{},privateNode:{}},privateFlag:true};
  const a=api.create('SheetDrawersReset',{state,services:{admin:()=>true}});
  const b=api.create('SheetDrawersReset',{state:{dom:{resetModal:{}}}});
  eq(a.privateFlag,undefined);
  eq(a.admin,undefined);
  eq(a.dom.privateNode,undefined);
  const next={};
  state.dom.resetModal=next;
  eq(a.dom.resetModal,next);
  assert.notEqual(b.dom.resetModal,next);
});

test('只读输入按需更新，未发布的私有字段禁止跨模块访问',()=>{
  const {features,store}=vm.runInNewContext(read('06_30_state_store.js')+'\n'+registry+
    '\n({features:QuizFeatures,store:QuizStateStore})');
  class Drawer {}
  class Dialog {}
  features.define(Drawer,{state:'_timer'});
  features.define(Dialog,{inputs:'_timer'});
  const host={};
  store.attach(host);
  assert.throws(()=>features.mount(host),/未发布/);
  const state={_timer:1};
  const dialog=features.create('Dialog',{state});
  assert.throws(()=>{dialog._timer=2;},TypeError);
  state._timer=3;
  eq(dialog._timer,3);
});

test('全部模块共同装配只允许显式发布的字段与领域状态跨模块流动',()=>{
  const source=[read('06_30_state_store.js'),registry,read('07_20_answer_rules.js'),
    ...shards.map(read),'QuizFeatures.define(AnswerRules);','({features:QuizFeatures,store:QuizStateStore})'].join('\n');
  const {features,store}=vm.runInNewContext(source);
  const host={};
  store.attach(host);
  features.mount(host);
  for(const name of features.names()){
    const {state,services,statics,elements}=features.contract(name);
    eq(new Set([...state,...services]).size,state.length+services.length,name);
    eq(new Set(statics).size,statics.length);
    if (state.includes('dom') && name!=='StatsAndDom') assert.ok(elements.length,name);
    assert.ok(!state.includes('stateStore'));
  }
});
