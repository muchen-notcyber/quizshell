'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {examFixture,plain}=require('./audit_memory_fixture');
async function failedPaper(){
  const f=await examFixture(),{a}=f;
  a.examSession.paper={id:'paper',keys:{q:'A'},orders:{},times:{},changes:{},marks:[]};
  const session=a.examSession;
  a.saveExamHistory=()=>false;
  assert.equal(await a.submitExam(false),false);
  assert.equal(a.wrongCountsMap.b.q,1);
  const resume=()=>{a.examSession={...session,status:'running',view:'running'};a.saveExamHistory=()=>true};
  return {...f,resume};
}

test('replaying a failed paper preserves a more recent practice answer without counting it twice',async()=>{
  const {a,resume}=await failedPaper();
  const q=a.examSession.questions[0];
  const next=a.recordStudyAttempt(q,'A',true,'practice',{recent:true,attemptId:'later-practice'});
  const answer={selected:'A',answered:true,isCorrect:true,wrongCount:1,attemptId:next.attemptId,updatedAt:next.answeredAt};
  a.userAnswersMap.b.q=answer;
  resume();assert.equal(await a.submitExam(false),true);
  assert.equal(a.wrongCountsMap.b.q,1);
  assert.deepEqual(plain(a.userAnswersMap.b.q),answer);
  assert.equal(a.learningBook('b').history.q.length,2);
});

test('replaying a failed paper does not undo an explicit removal from wrong questions',async()=>{
  const {a,resume}=await failedPaper();
  a.clearQuestionWrongRecord('q');
  const before=plain(a.userAnswersMap.b);
  resume();await a.submitExam(false);
  assert.equal(a.getQuestionWrongCount('q'),0);
  assert.deepEqual(plain(a.userAnswersMap.b),before);
  assert.equal(a.learningBook('b').history.q.length,1);
});

test('a distinct paper still adds a new wrong attempt',async()=>{
  const {a,resume}=await failedPaper();
  resume();a.examSession.paper={...a.examSession.paper,id:'second-paper'};
  await a.submitExam(false);
  assert.equal(a.wrongCountsMap.b.q,2);
  assert.equal(a.learningBook('b').history.q.length,2);
});

test('an existing answer summary still deduplicates when the older learning history is missing',async()=>{
  const {a,resume}=await failedPaper();
  a.learningBook('b').history.q=[];
  resume();await a.submitExam(false);
  assert.equal(a.wrongCountsMap.b.q,1);
  assert.equal(a.learningBook('b').history.q.length,1);
  assert.equal(a.userAnswersMap.b.q.attemptId,'paper_q');
});