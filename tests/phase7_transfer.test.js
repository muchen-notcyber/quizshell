'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
function app() {
  const scope={console,document:{readyState:'loading',addEventListener(){}},addEventListener(){},setTimeout(){},setInterval(){},navigator:{}};
  scope.window=scope;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../app.js'),'utf8'),scope);
  return Object.create(scope.QuizApp.prototype);
}
const plain=x=>JSON.parse(JSON.stringify(x));
const change=(id,text,time,seen=[])=>({notes:text?{q:{text,updatedAt:time}}:{},
  syncMeta:{notes:{q:{heads:[id],seen,updatedAt:time,deleted:!text}}}});
test('已见父版本优先于时钟，并发删除必须保留正文和选择权',()=>{
  const a=app(),merge=(x,y)=>plain(a.mergeBankSyncRecords(x,y));
  const base=change('base','原文',900);
  const edit=change('edit','修订',20,['base']),del=change('del','',99999,['base']);
  assert.equal(merge(base,edit).notes.q.text,'修订');
  assert(!merge(base,del).notes.q);
  assert.deepEqual(merge(del,edit),merge(edit,del));
  const both=merge(edit,del);
  assert.equal(both.notes.q.text,'修订');
  assert(both.syncMeta.notes.q.deleteConflict);
  const final=change('final','已确认',5,['base','edit','del']);
  for (const p of [edit,del,both,base]) assert.equal(merge(final,p).notes.q.text,'已确认');
});
test('旧端回写自评时保留同一提交的辅助、修订与选项映射',()=>{
  const a=app();
  const r={attemptId:'k',questionId:'q',mode:'practice',selected:'A',isCorrect:true,answeredAt:1};
  const left={history:{q:[{...r,order:'BA',revision:'r1',assistance:'hint',lesson:{mode:'listen',plays:3}}]}};
  const right={history:{q:[{...r,updatedAt:2,confidence:'fuzzy'}]}};
  for (const data of [[left,right],[right,left]]) {
    const list=a.mergeLearningBook(...data,'b').history.q;
    assert.equal(list.length,1);
    assert.equal(list[0].lesson.plays,3);
    assert.equal(list[0].revision,'r1');
    assert.equal(list[0].confidence,'fuzzy');
    assert.equal(list[0].assistance,'hint');
    assert.equal(list[0].order,'BA');
  }
});
test('覆盖预检区分缺失、空集合与损坏，禁止同名跨来源',()=>{
  const a=app();
  a.banks=[{id:'b',name:'课程',stableBankId:'course'}];
  assert.equal(a.buildBackupBankRemap({banks:{a:{name:'课程',stableBankId:'other'}}}).byName,0);
  assert.equal(a.buildBackupBankRemap({banks:{a:{name:'旧名',stableBankId:'course'}}}).remap.a,'b');
  for (const notes of [null,[],{q:{text:3}}]) assert.throws(()=>a.inspectTransfer({banks:{a:{notes}}}));
  assert.throws(()=>a.inspectTransfer({version:3,banks:{}}));
  assert.doesNotThrow(()=>a.inspectTransfer({version:1,banks:{a:{notes:{}},b:{}}}));
});
test('按稳定库 ID 迁移语境，保留无法定位的原句',()=>{
  const a=app();
  const contexts=['a','other'].map(bankId=>({qid:'q',sentence:'pump test',bankId}));
  const data={banks:{a:{}},vocabByBank:{a:[{word:'pump',contexts}]}};
  a.applyBackupBankRemap(data,{a:'b'});
  assert.deepEqual(plain(data.vocabByBank.b[0].contexts.map(c=>c.bankId)),['b','other']);
});

