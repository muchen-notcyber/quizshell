'use strict';
// 只运行手写分片，浏览器存储、原生桥、题库均使用隔离的内存样本。
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {setup,examFixture,plain,noop,read}=require('./audit_memory_fixture');

test('01 启动保留用户导入库、历史前缀、修订库和关联缓存，旧开关开启也不删',async()=>{
  const boot=read('shell_bootstrap.js');
  const config=JSON.parse(read('brand.config.json').replace(/^\uFEFF/,''));
  assert.equal(config.legacyShuiyiPurge,false);
  assert.doesNotMatch(boot,/legacyShuiyiPurge:\s*true/);
  const begin=boot.indexOf('var preferredBankId = null;');
  const end=boot.indexOf('} catch (e) {',boot.indexOf("Object.defineProperty(window, 'QUESTION_BANKS'",begin));
  assert.ok(begin>=0 && end>begin);
  const run=new vm.Script('(async()=>{'+boot.slice(begin,end)+'})()');
  for(const brandCfg of [config,{}, {legacyShuiyiPurge:true}]) {
    const banks=[{id:'imp_1',description:'鱼类'}, {id:'rev_2',shortName:'水医',stableBankId:'2'},
      {id:'sy_3',name:'自编'}, {id:'yzt_4',name:'自编'}, {id:'c',name:'水生动物与增养殖'}];
    const calls=[];
    const window={ShellImporter:{loadBanksLazy:async()=>banks,deleteBank:id=>calls.push(id)}};
    for(const flag of [null,'1']) {
      const localStorage={getItem:k=>k==='quiz_shuiyi_purged_v2'?flag:null,length:1,
        key:()=> 'quiz_notes_v1_sy_3',removeItem:k=>calls.push(k),setItem:noop};
      await run.runInNewContext({window,localStorage,brandCfg,console,withTimeout:p=>p});
      assert.deepEqual(calls,[]);
      assert.deepEqual(window.QUESTION_BANKS,banks);
    }
  }
});

test('02 两级存储写入失败保留旧成绩与草稿，重试不重复累计错题',async()=>{
  const {a,storeCtx,disk,store,messages}=await examFixture();
  const put=storeCtx.dbPutTo;
  storeCtx.dbPutTo=(table,row)=>row.key==='exam_history:b'?Promise.reject(Error('quota')):put(table,row);
  storeCtx.localStorage.setItem=()=>{throw Error('quota')};
  assert.equal(await a.submitExam(false),false);
  assert.equal(a.examSession.view,'result');
  assert.equal(disk.has('exam_draft:b'),true);
  assert.deepEqual(plain(a.getExamHistory()),[{id:'old'}]);
  assert.equal(disk.get('exam_history:b').length,1);
  assert.match(messages.at(-1).text,/保存失败/);
  storeCtx.dbPutTo=put;
  const retry=messages.at(-1).action.handler;
  assert.equal(await retry(),true);
  await store.flush();
  assert.equal(disk.has('exam_draft:b'),false);
  assert.equal(disk.get('exam_history:b').length,2);
  assert.equal(a.wrongCountsMap.b.q,1);
});

test('02 提交尚未完成不报成功，迟到的回执不得删除下一场草稿',async()=>{
  const {a,storeCtx,disk,store,messages}=await examFixture();
  const put=storeCtx.dbPutTo;
  let finish;
  const wait=new Promise(resolve=>{finish=resolve});
  storeCtx.dbPutTo=async(table,row)=>{if(row.key==='exam_history:b')await wait;return put(table,row)};
  const saving=a.submitExam(true);
  assert.equal(messages.length,0);
  assert.equal(disk.has('exam_draft:b'),true);
  a.examSession={...a.examSession,view:'running',status:'running',questions:[{id:'new'}],currentIndex:0};
  a.saveExamDraft(true);
  finish();
  assert.equal(await saving,true);
  await store.flush();
  assert.deepEqual(disk.get('exam_draft:b').questionIds,['new']);
});

test('02 IDB 写入失败但本地备份写成时可恢复完整成绩',async()=>{
  const {a,storeCtx,ls,store}=await examFixture();
  const put=storeCtx.dbPutTo;
  storeCtx.dbPutTo=(table,row)=>row.key==='exam_history:b'?Promise.reject(Error('quota')):put(table,row);
  assert.equal(await a.submitExam(false),true);
  await store.flush();
  assert.equal(JSON.parse(ls.get('quiz_exam_history_v1_b')).at(-1).answers.q,'B');
});

test('03 后台冲刷后继续输入，切题前冲刷最新文本且不串库',()=>{
  const {a,ctx}=setup();
  const el=()=>({style:{},classList:{contains:()=>false},focus:noop,appendChild:noop,querySelector:()=>null,
    addEventListener(k,f){this[k]=f}});
  const nodes={},wrap=el();
  wrap.querySelector=k=>nodes[k]??=el();
  ctx.document.createElement=()=>wrap;
  const writes=[];
  a.getQuestionNote=()=>null;
  a.saveNoteFromInline=(qid,text,opts)=>{writes.push([opts.bankId,qid,text]);return true};
  a.startInlineNoteEdit(el(),'q');
  const ta=nodes['.analysis-note-inline-edit'];
  for(const text of ['first','second']) {
    ta.value=text;ta.input();a.flushAllPendingSaves();
  }
  ta.value='last';ta.input();a.currentBankId='other';
  a.flushInlineNoteDraft();a.flushInlineNoteDraft();
  assert.deepEqual(writes,['first','second','last'].map(text=>['b','q',text]));
  assert.equal(a._inlineNoteSaveTimer,null);
});

function merge(a,bank) {
  return a.applyBackupPayload({banks:{b:bank}},{mode:'merge',silent:true});
}
test('04 单题移出及整本清空均保留正确摘要、历史、收藏及复习卡，多轮合并不复活旧错题',async()=>{
  for(const bulk of [true,false]) {
    const {a}=setup();
    const rec={answered:true,isCorrect:true,attemptId:'r2',selected:'A',wrongCount:1,updatedAt:20};
    const attempts=[false,true].map((ok,i)=>({questionId:'q',mode:'practice',attemptId:'r'+(i+1),
      answeredAt:10*(i+1),isCorrect:ok,selected:ok?'A':'B'}));
    const old={answers:{q:rec},wrongCounts:{q:1},wrongCauses:{q:'concept'},wrongStreaks:{q:2},
      learning:{history:{q:attempts}},fsrs:{q:{lastReview:20,reps:3}},favorites:{q:true}};
    merge(a,plain(old));
    a.userAnswersMap.b.q.cause='concept';
    if(bulk){a.resetCurrentBankWrongQuestions();await a.confirmed}
    else a.clearQuestionWrongRecord('q');
    assert.equal(a.getQuestionCause('q'),null);
    assert.equal(a.learningBook().history.q.length,2);
    assert.equal(a.learningBook().deleted.q,undefined);
    for(let i=0;i<2;i++)merge(a,plain(old));
    assert.equal(a.userAnswersMap.b.q.isCorrect,true);
    assert.equal(a.userAnswersMap.b.q.wrongCount,0);
    assert.equal(a.wrongCountsMap.b.q,undefined);
    assert.equal(a.userCausesMap.b.q,undefined);
    assert.equal(a.userFavoritesMap.b.q,true);
    assert.equal(a.userFsrsMap.b.q.reps,3);
    const book=plain(a.learningBook());
    assert.equal(book.history.q.length,2);
    const {a:peer}=setup();
    merge(peer,plain(old));
    merge(peer,{learning:book,answers:plain(a.userAnswersMap.b),wrongCounts:{},wrongCauses:{},wrongStreaks:{}});
    assert.equal(peer.userAnswersMap.b.q.isCorrect,true);
    assert.equal(peer.wrongCountsMap.b.q,undefined);
    const next={...rec,attemptId:'r3',isCorrect:false,selected:'B',updatedAt:book.wrongCleared.q+1};
    merge(peer,{answers:{q:next},wrongCounts:{q:1}});
    assert.equal(peer.wrongCountsMap.b.q,1);
    peer.clearQuestionWrongRecord('q');
    merge(peer,{answers:{q:next},wrongCounts:{q:1}});
    assert.equal(peer.userAnswersMap.b.q,undefined);
    assert.equal(peer.wrongCountsMap.b.q,undefined);
  }
});

test('05 选项正文中的英文冠词不被截掉，旧编号格式和明确键保持兼容',()=>{
  const {a,normalize}=setup();
  const original=['A ship','A boat','A train'];
  const sample=options=>normalize([{question:'test',type:'single',options,answer:'B'}])[0];
  const q=sample(original);
  const view=a.getQuestionDisplayView(q);
  assert.deepEqual(plain(view.options.map(o=>o.origKey)),['A','B','C']);
  assert.deepEqual(plain(view.options.map(o=>o.text)),original.map(t=>'<p>'+t+'</p>'));
  assert.equal(view.displayAnswer,'B');
  for(const opts of [['A one','B two','C three'],['A. one','B、two','C: three'],
    [{key:'A',text:'one'},{key:'B',text:'two'},{key:'C',text:'three'}]]) {
    assert.equal(sample(opts).options[1].text,'<p>two</p>');
  }
  assert.throws(()=>sample(['A. one','A. two','B. three']),/编号重复/);
});

test('06 分隔符、完整文本、判断题与数字答案正确，无法匹配的答案整题报错',()=>{
  const {a,normalize}=setup();
  const sample=(answer,type='multiple')=>normalize([{question:'test',options:['one','two','three'],answer,type}])[0];
  for(const answer of ['A;C','A；C','A、C','AC','C|A','A-C',['A','C']]) {
    const q=sample(answer);
    assert.equal(a.resolveCanonicalAnswerKeys(q),'AC');
    a.examSession={answers:{[q.id]:'AC'}};
    assert.equal(a.isExamAnswerCorrect(q),true);
  }
  for(const bad of ['Aardvark','A;Z',['A','unknown'],'A;C']) {
    assert.throws(()=>sample(bad,'single'),/第 1 题/);
  }
  assert.equal(a.resolveCanonicalAnswerKeys(sample('AB；C')),'ABC');
  assert.equal(sample('two','single').answer,'B');
  assert.equal(sample(2,'single').answer,'B');
  assert.equal(normalize([{type:'blank',answer:0}])[0].answer,'0');
  for(const value of [0,'0',false]) assert.equal(normalize([{type:'judge',answer:value}])[0].answer,'B');
});

test('07 题库与章节重置双向过滤旧卡，保留其他题和重置后新生成的记忆卡',async()=>{
  for(const all of [true,false]) {
    const {a}=setup();
    const old={lastReview:20,reps:3,state:'review'};
    a.userFsrsMap.b={q:old,other:old};
    if(all) a.resetCurrentBank();
    else {
      a.banks[0].questions=[{id:'q',chapterId:'one'},{id:'other',chapterId:'two'}];
      a.currentChapterId='one';
      a.resetCurrentScope();
    }
    await a.confirmed;
    const book=plain(a.learningBook());
    const resetAt=all?book.clearedAt:book.deleted.q;
    assert.ok(resetAt>0);
    merge(a,{fsrs:{q:old,other:old}});
    assert.equal(a.userFsrsMap.b.q,undefined);
    assert.equal(Boolean(a.userFsrsMap.b.other),!all);
    const {a:peer}=setup();
    peer.userFsrsMap.b={q:old};
    merge(peer,{learning:book,fsrs:{}});
    assert.equal(peer.userFsrsMap.b.q,undefined);
    merge(peer,{fsrs:{q:{...old,lastReview:resetAt+1,reps:1}}});
    merge(peer,{fsrs:{q:old}});
    assert.equal(peer.userFsrsMap.b.q.reps,1);
  }
});

test('08 损坏条目在覆盖前拒绝，空集合允许清空，缺失字段不列入写入计划',()=>{
  const {a}=setup();
  a.userFavoritesMap.b={q:true};
  a.buildBackupPayload=()=>({banks:{b:{name:'test',favorites:{q:true},learning:{}}}});
  const opts={mode:'overwrite',fields:['favorites']};
  for(const bad of [{favorites:{q:1}},{favorites:{q:'true'}},{wrongCounts:{q:'bad'}},
    {playlists:[{}]},{fsrs:{q:null}},{wrongCauses:{q:0}},{examHistory:[null]}]) {
    const payload={banks:{b:bad}};
    assert.throws(()=>a.planTransfer(payload,opts),/条目异常/);
    assert.throws(()=>a.applyBackupPayload(payload,opts),/条目异常/);
    assert.equal(a.userFavoritesMap.b.q,true);
  }
  const omitted=a.planTransfer({banks:{b:{}}},opts);
  assert.equal(omitted.rows[0].writes.has('favorites'),false);
  const empty=a.planTransfer({banks:{b:{favorites:{}}}},opts);
  assert.equal(empty.rows[0].writes.has('favorites'),true);
  assert.match(empty.rows[0].detail.join(''),/移除 1/);
  a.applyBackupPayload(empty.out,{mode:'overwrite',silent:true});
  assert.deepEqual(plain(a.userFavoritesMap.b),{});
});
