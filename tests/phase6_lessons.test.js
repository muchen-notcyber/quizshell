'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const files=['71_learning_history','75_language','76_diagram','77_lesson_library'];
const app=vm.runInNewContext('new class {\n'+files.map(f=>read('src/app/'+f+'.js')).join('\n')+
  '\n'+read('src/app/60_60_analysis_translation.js').split('  getStemTranslation(')[1].split('  formatAnswerTranslation(')[0].replace(/^/,'  getStemTranslation(')+'\n}');
app.stripHtml=s=>String(s).replace(/<[^>]*>/g,'');
app.getCurrentBank=()=>({id:'b',isEnglish:true});
app.validPlanDate=()=>false;
const fixturePath = ['tests/fixtures/phase6_bilingual.json', 'docs/七阶段优化规划/第六阶段验收证据/bilingual.json']
  .find(p => fs.existsSync(path.join(__dirname, '..', p)));
const sample = JSON.parse(read(fixturePath));
test('空格、解题附注、缺项和泄题译文',()=>{
  const q=sample.questions[0];
  assert.ok(app.lessonTranslation(q).includes('______'));
  assert.equal(app.lessonTranslation(q,'C'),'');
  assert.equal(app.lessonTranslation(q,'B'),'泵');
  assert.doesNotMatch(app.readingText(q),/答案/);
  assert.equal(app.readingText(q,'Pump（正确答案）'),'Pump');
  assert.equal(app.readingText(q,'SOLAS 公约的适用范围是？'),'SOLAS 公约的适用范围是？');
  assert.doesNotMatch(app.readingText(q,'【共用阅读材料】Read this.（提示：选 A）'),/选 A/);
  for(const t of ['泵送','正确答案：B','应填 B','选 B','____ 提示：A']) assert.equal(app.lessonTranslation({...q,translation:t}),'');
  assert.equal(app.negativeTerm({question:'Which is least likely?'}),'least likely');
  assert.equal(app.negativeTerm({question:'Any EXCEPT the first?'}),'EXCEPT');
  for(const t of ['1500 rpm','82 ℃','0.45 MPa']) assert.equal(app.dictationTarget({question:'Read '+t}).original,t);
});
test('四个方向与缩放平移还原，旧图和越界暂停，多路径只报第一处错误',()=>{
  for(const [i,[x,y]] of [[.25,.75],[.25,.25],[.75,.25],[.75,.75]].entries()){
    const point=app.diagramPoint({left:20,top:-90,width:640,height:480},90*i,20+640*x,-90+480*y);
    assert.deepEqual([...point],[.25,.75]);
  }
  const d=sample.questions[2].diagram;
  const img={naturalWidth:600,naturalHeight:260};
  assert.ok(app.validDiagram(d,d.sha256,img));
  assert.ok(!app.validDiagram(d,'0'.repeat(64),img));
  assert.ok(!app.validDiagram({...d,angle:45},d.sha256,img));
  for(const valid of d.paths) assert.equal(app.pathError(valid,d.paths),0);
  assert.equal(app.pathError(['Tank','Filter','Tank'],d.paths),2);
  d.regions[0].mask[2]=1.5;
  assert.ok(!app.validDiagram(d,d.sha256,img));
});
test('两端提交合并保持辅助、短期重练、旧数据和精选快照边界',()=>{
  const answer={questionId:'q',answeredAt:123,mode:'practice',selected:'B',isCorrect:true,assistance:'none'};
  const row=(id,extra)=>({...answer,attemptId:id,lesson:{mode:'solo'},...extra});
  const a={history:{q:[row('1'),row('2',{assistance:'hint',lesson:{mode:'listen',translated:true,level:2,heard:'no',understood:'yes'}})]}};
  const b={history:{q:[row('3',{lesson:undefined}),row('4',{mode:'repeat',assistance:'recent'})]},
    materials:[{id:'memo',time:7,kind:'ai',text:'旧版讲解',revision:'r1',stamp:'hash'}]};
  const book=app.mergeLearningBook(a,b,'b');
  const replay=app.mergeLearningBook(book,b,'b');
  assert.deepEqual(replay,book);
  assert.equal(replay.history.q[1].lesson.heard,'no');
  assert.equal(replay.materials.length,1);
  app.learningBook=()=>replay;
  app.getCurrentBankAnswers=()=>({});
  assert.match(app.lessonStats([{id:'q',translation:'样例'}]),/独立 1\/1，借助译文 1\/1，其他提示 暂无，短期重练 1\/1，未知 1/);
});
test('缓存包含判分、模型、提示级别、题图、版本及选项顺序，分隔符不造成串库',()=>{
  const window={AIAssistant:{cfg:{model:'m1'}}};
  vm.runInNewContext(read('ai/ai_cache.js'),{window});
  const k=ctx=>window.AICache.key(ctx,'standard');
  const ctx={bankId:'a:b',questionId:'c',sourceRecord:{stamp:'photo-a'},answered:true,selected:'B',isCorrect:true};
  const base=k(ctx);
  for(const delta of [{bankId:'a',questionId:'b:c'},{answered:false},{isCorrect:false},{selected:'A'},{hintLevel:2},
    {sourceRecord:{stamp:'photo-b'}},{bankRevision:'r2'},{optionOrderSig:'CADB'},{coach:true}]){
    assert.notEqual(k({...ctx,...delta}),base);
  }
  window.AIAssistant.cfg.model='m2';
  assert.notEqual(k(ctx),base);
});
