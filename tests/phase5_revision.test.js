const test=require('node:test');
const assert=require('node:assert/strict');
global.window={};
require('../shell_importer.js');
const {normalizeBank,revisionPlan,translateBackup}=window.ShellImporter;

const single={id:'q',type:'single',question:'不小于 1.5 m',options:['一','二','三'],answer:'A'};
const raw={stableBankId:'synthetic',revision:'r1',name:'样例',questions:[single]};

test('正式包校验、来源脱敏、撤回及非选择题完整保留',()=>{
  for (const edit of [{id:''},{answer:'AZ'},{answer:['A','B']}]) {
    assert.throws(()=>normalizeBank({...raw,questions:[{...single,...edit}]}));
  }
  assert.throws(()=>normalizeBank({...raw,questions:[single,single]}));
  assert.throws(()=>normalizeBank({...raw,questionMeta:{q:{gradingAnswer:['B']}}}));
  assert.throws(()=>normalizeBank({...raw,fullTranslation:true}));
  const bank=normalizeBank({...raw,questions:[single,{...single,id:'withdrawn'},
    {id:'text',question:'简答',type:'essay',answer:'完整示例答案 A 和 B'}],
    questionMeta:{withdrawn:{reviewStatus:'withdrawn'},q:{source:{document:'D:/资料/样例.docx',email:'private'}}}});
  assert.equal(bank.questions.length,2);
  assert.equal(bank.questions[1].answer,'完整示例答案 A 和 B');
  assert.equal(bank.questionMeta.q.source.document,'样例.docx');
  assert.equal(bank.questionMeta.q.source.email,undefined);
  assert.deepEqual(bank.withdrawn,['withdrawn']);
});

test('旧库保留否定词、小数点和单位，重复候选和标识复用都不继承成绩',()=>{
  const legacy=questions=>normalizeBank({name:'旧版',questions});
  for (const question of ['小于 1.5 m','不小于 15 m','不小于 1.5 mm']) {
    const after=legacy([{...single,question}]);
    const plan=revisionPlan(legacy([single]),after);
    assert.equal(plan.retired[0].id,'q');
    assert.notEqual(after.questions[0].id,'q');
  }
  const twins=legacy([single,{...single,id:'second'}]);
  assert.equal(revisionPlan(legacy([single]),twins).retired.length,1);
  assert.ok(twins.questions.every(q=>q.id!=='q'));
});

test('跨版多选恢复映射只作用于副本，历史分数与原卷顺序可追溯',()=>{
  const q={...single,type:'multiple',answer:['B','A']};
  const before=normalizeBank({...raw,questions:[q]});
  const after=normalizeBank({...raw,revision:'r2',questions:[{...q,options:['三','二','一'],answer:['B','C']}]});
  const plan=revisionPlan(before,after);
  assert.deepEqual(plan.retest,[]);
  after.revisionMaps=[{from:'r1',remap:plan.remap}];
  const source={stableBankId:'synthetic',revision:'r1',answers:{q:{selected:'AB'}},
    learning:{history:{q:[{selected:'AB',order:'BAC',isCorrect:true}]}},
    examHistory:[{score:100,answers:{q:'AB'},paper:{keys:{q:'AB'},orders:{q:'BAC'},changes:{q:['A','AB']}}}]};
  const out=translateBackup(after,source);
  assert.equal(out.answers.q.selected,'BC');
  assert.equal(out.learning.history.q[0].order,'BCA');
  assert.equal(out.examHistory[0].score,100);
  assert.deepEqual(out.examHistory[0].paper.changes.q,['C','BC']);
  assert.equal(source.answers.q.selected,'AB');
  assert.deepEqual(translateBackup(after,out),out);
  assert.throws(()=>translateBackup(after,{...source,revision:'r0'}),/停止合并/);
  assert.throws(()=>translateBackup(after,{...source,stableBankId:'another'}),/停止合并/);
});
