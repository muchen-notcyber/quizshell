'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {setup,noop,plain}=require('./audit_memory_fixture');

function fixture() {
  const {a}=setup();
  a.banks[0].questions=[{id:'q',answer:'A',options:[{key:'A',text:'one'},{key:'B',text:'two'}]}];
  let draft={bankId:'missing',questionIds:['q'],answers:{q:'B'},durationSec:60,remainingSec:30};
  const removed=[];
  a.getExamDraft=()=>draft;
  a.clearExamDraft=bid=>removed.push(bid);
  for(const key of ['stopSpeaking','closeExamSetup','endLessonSession','restorePaperOrder',
    'syncExamTimerNow','renderExamQuestion','startExamTimer','saveExamDraft'])a[key]=noop;
  return {a,removed,setDraft:value=>draft=value,draft:()=>draft};
}

test('missing draft bank never restores answers into the current bank with colliding question IDs',()=>{
  const {a,removed}=fixture();
  const active={status:'running',view:'running',bankId:'b'};
  a.examSession=active;
  assert.equal(a.resumeExamFromDraft('missing'),false);
  assert.equal(a.examSession,active);
  assert.deepEqual(removed,[]);
});

test('unavailable question data retains the draft for later bank recovery',()=>{
  const {a,removed}=fixture();
  a.banks.push({id:'missing',questions:[]});
  assert.equal(a.resumeExamFromDraft('missing'),false);
  assert.deepEqual(removed,[]);
});

test('matching bank restores the draft even when a different bank is current',()=>{
  const {a,removed}=fixture();
  a.banks.push({id:'missing',questions:[{id:'q',answer:'B'}]});
  assert.equal(a.resumeExamFromDraft('missing'),true);
  assert.equal(a.examSession.bankId,'missing');
  assert.deepEqual(plain(a.examSession.answers),{q:'B'});
  assert.deepEqual(removed,[]);
});
test('missing draft questions remain recoverable after a later bank repair',()=>{
  const {a,removed}=fixture();
  a.banks.push({id:'missing',questions:[{id:'other',answer:'A'}]});
  assert.equal(a.resumeExamFromDraft('missing'),false);
  assert.deepEqual(removed,[]);
  a.banks[1].questions.push({id:'q',answer:'B'});
  assert.equal(a.resumeExamFromDraft('missing'),true);
  assert.deepEqual(plain(a.examSession.answers),{q:'B'});
});

test('a draft whose embedded bank ID differs from its slot cannot open another bank',()=>{
  const {a,removed,setDraft,draft}=fixture();
  setDraft({...draft(),bankId:'b'});
  assert.equal(a.resumeExamFromDraft('missing'),false);
  assert.equal(a.examSession,undefined);
  assert.deepEqual(removed,[]);
});

test('legacy drafts without an embedded bank ID resolve only the requested slot',()=>{
  const {a,setDraft,draft}=fixture();
  setDraft({...draft(),bankId:undefined});
  assert.equal(a.resumeExamFromDraft('b'),true);
  assert.equal(a.examSession.bankId,'b');
});
test('partial question availability never overwrites the draft with a shortened exam',()=>{
  const {a,removed,setDraft,draft}=fixture();
  setDraft({...draft(),questionIds:['q','unavailable'],answers:{q:'B',unavailable:'A'}});
  a.banks.push({id:'missing',questions:[{id:'q',answer:'B'}]});
  let saved=0;a.saveExamDraft=()=>saved++;
  assert.equal(a.resumeExamFromDraft('missing'),false);
  assert.equal(saved,0);
  assert.equal(a.examSession,undefined);
  assert.deepEqual(removed,[]);
});