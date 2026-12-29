'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {setup, plain} = require('./audit_memory_fixture');
const clone = plain;
function apply(base, ops) {
  const out = clone(base);
  for (const op of ops) {
    let parent = out;
    for (const key of op.p.slice(0, -1)) { assert(parent && typeof parent === 'object' && !Array.isArray(parent)); parent = parent[key]; }
    const key = op.p.at(-1);
    if (op.d) delete parent[key]; else parent[key] = clone(op.v);
  }
  return out;
}
function payload() {
  return {version:2,exportedAt:1,banks:{b:{answers:{q:{answered:true,selected:'A'}},favorites:{q:true},notes:{q:{text:'合成笔记',updatedAt:1}},learning:{history:{q:[{attemptId:'one',answeredAt:1}]},deleted:{q0:1}},examHistory:[{id:'e',paper:{questions:[{id:'q',text:'合成试卷'}]}}]}},vocab:[{word:'synthetic',note:'合成'}],vocabByBank:{b:[{word:'synthetic',note:'合成'}]},settings:{dailyGoal:20},extra:{unknown:[1,null,false]}};
}
test('cloud compaction removes only an exact vocab alias and does not mutate input',()=>{
  const {a}=setup(), source=payload(), original=clone(source);
  const compact=plain(a.compactAccountPayload(source));
  assert(!('vocab' in compact)); assert.deepEqual(compact.vocabByBank,original.vocabByBank);
  assert.deepEqual(source,original); assert.deepEqual(compact.banks,source.banks);
  assert.deepEqual(compact.extra,source.extra);
  source.vocab.push({word:'unmapped'});
  assert.deepEqual(plain(a.compactAccountPayload(source)).vocab,source.vocab);
  source.vocabByBank={}; assert.deepEqual(plain(a.compactAccountPayload(source)).vocab,source.vocab);
});
test('cloud delta preserves every value, additions, removals, arrays, tombstones and unknown fields',()=>{
  const {a}=setup(), base=payload(), next=clone(base);
  next.banks.b.answers.q.selected='B';next.banks.b.favorites.q=false;
  delete next.banks.b.notes.q;next.banks.b.learning.deleted.q=2;
  next.banks.b.learning.history.q.push({attemptId:'two',answeredAt:2});
  next.banks.b.notes['中文/键~']={text:'🙂',updatedAt:2};
  next.banks.b.examHistory.unshift({id:'new',paper:{questions:[{text:'题目'}]}});
  next.extra.unknown=[false,null,0];next.extra.added={nested:{value:null}};
  const ops=plain(a.accountSyncDelta(base,next,{force:true}));
  assert.deepEqual(apply(base,ops),next);assert.deepEqual(base,payload());
  assert(ops.some(x=>x.d));assert(ops.some(x=>x.p.at(-1)==='q'&&x.v===false));
});
test('identical values with reordered object keys produce no delta',()=>{
  const {a}=setup(); assert.deepEqual(plain(a.accountSyncDelta({a:1,b:{x:2,y:3}},{b:{y:3,x:2},a:1},{force:true})),[]);
});
test('small edits get bounded deltas; large replacement and unsafe or deep paths use full fallback',()=>{
  const {a}=setup(), base={banks:{b:{notes:{}}}};
  for(let i=0;i<1000;i++)base.banks.b.notes['q'+i]={text:'synthetic data '.repeat(5),updatedAt:1};
  const next=clone(base);next.banks.b.notes.q2.updatedAt=2;
  const ops=plain(a.accountSyncDelta(base,next));assert(ops && JSON.stringify(ops).length<200);
  assert.equal(a.accountSyncDelta({banks:{}},{banks:{b:'x'.repeat(100000)}}),null);
  const unsafe=JSON.parse('{"banks":{},"__proto__":{"polluted":true}}');
  assert.equal(a.accountSyncDelta({banks:{}},unsafe,{force:true}),null);assert.equal({}.polluted,undefined);
  const wide={};for(let i=0;i<300;i++)wide['k'+i]=i;
  assert.equal(a.accountSyncDelta({},wide,{force:true}),null);
  const deep={};let node=deep;for(let i=0;i<40;i++){node.x={};node=node.x;}node.value=1;
  const deep2=clone(deep);node=deep2;for(let i=0;i<40;i++)node=node.x;node.value=2;
  assert.equal(a.accountSyncDelta(deep,deep2,{force:true}),null);
});
module.exports={apply,payload};
test('writer uses delta CAS, returns conflicts unchanged, and never echoes payload',async()=>{
  const {a}=setup(),old={revision:'old',payload:{banks:{b:{notes:{q:'x'.repeat(20000)}}},counter:0}},payload=clone(old.payload);payload.counter=1;
  const calls=[],capability={};const request=async(...args)=>{calls.push(args);return []};
  const result=await a.writeAccountSnapshot({request,table:'/rest/v1/study_records',filter:'?user_id=eq.user',old,payload,revision:'next',userId:'user',capability,guard(){}});
  assert.deepEqual(result,[]);assert.equal(calls.length,1);assert.equal(calls[0][0],'/rest/v1/rpc/quizshell_apply_delta_v1');
  assert.equal(calls[0][2].p_revision,'old');assert(!('payload' in calls[0][2]));assert.equal(capability.delta,true);
});
test('missing optional RPC falls back once and caches legacy mode',async()=>{
  const {a}=setup(),old={revision:'old',payload:{banks:{b:{note:'x'.repeat(2000)}},n:0}},payload={...old.payload,n:1},calls=[],capability={};
  const request=async(path,method,body)=>{calls.push({path,method,body});if(path.includes('/rpc/'))throw Error('absent',{cause:{status:404,code:'PGRST202'}});return [{revision:'new'}]};
  const args={request,table:'/rest/v1/study_records',filter:'?user_id=eq.user',old,payload,revision:'new',userId:'user',capability,guard(){}};
  await a.writeAccountSnapshot(args);await a.writeAccountSnapshot(args);
  assert.deepEqual(calls.map(c=>c.method),['POST','PATCH','PATCH']);assert.equal(capability.delta,false);
  assert.deepEqual(calls[1].body.payload,payload);assert(calls[1].path.includes('revision=eq.old'));
});
test('uncertain network, permission and server failures do not trigger a blind full write',async()=>{
  const {a}=setup(),old={revision:'old',payload:{banks:{b:{note:'x'.repeat(2000)}},n:0}};
  for(const cause of [{status:404,code:'other'},{status:401},{status:500},undefined]){
    let calls=0;const error=Error('synthetic failure',{cause});
    await assert.rejects(a.writeAccountSnapshot({request:async()=>{calls++;throw error},table:'table',filter:'filter',old,payload:{...old.payload,n:1},revision:'new',capability:{},guard(){}}),e=>e===error);
    assert.equal(calls,1);
  }
});
test('ownership is rechecked after an absent RPC before legacy fallback',async()=>{
  const {a}=setup(),old={revision:'old',payload:{banks:{b:{note:'x'.repeat(2000)}},n:0}};let calls=0,guards=0;
  await assert.rejects(a.writeAccountSnapshot({request:async()=>{calls++;throw Error('absent',{cause:{status:404,code:'PGRST202'}})},table:'table',filter:'filter',old,payload:{...old.payload,n:1},revision:'new',capability:{},guard(){if(++guards>1)throw Error('owner changed')}}),/owner changed/);
  assert.equal(calls,1);
});
test('new records and inefficient deltas keep the full legacy protocol',async()=>{
  const {a}=setup(),calls=[];const request=async(...args)=>{calls.push(args);return []};
  const args={request,table:'/rest/v1/study_records',filter:'?user_id=eq.user',payload:{banks:{}},revision:'new',userId:'user',capability:{},guard(){}};
  await a.writeAccountSnapshot(args);
  assert.equal(calls[0][1],'POST');assert.equal(calls[0][2].user_id,'user');
  await a.writeAccountSnapshot({...args,old:{revision:'old',payload:{banks:{}}},payload:{banks:{b:{note:'x'.repeat(100000)}}}});
  assert.equal(calls[1][1],'PATCH');assert(!calls[1][0].includes('/rpc/'));
});
test('deterministic nested-value cases round trip exactly without coercion',()=>{
  const {a}=setup();let seed=12129;
  const rnd=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed};
  const atom=()=>[null,false,true,0,-7,1.25,'中文/🙂~'+rnd()][rnd()%7];
  const tree=depth=>{if(!depth||rnd()%3===0)return atom();if(rnd()%2)return [atom(),tree(depth-1)];return {alpha:tree(depth-1),beta:tree(depth-1)}};
  for(let i=0;i<100;i++){
    const base={banks:{b:{notes:{q:tree(3)}}},extension:{value:tree(3)}},next=clone(base);
    next.banks.b.notes.q=tree(3);next.extension.value=tree(3);
    if(i%3===0)delete next.extension;else next.added={value:atom()};
    const ops=plain(a.accountSyncDelta(base,next,{force:true}));assert(ops);assert.deepEqual(apply(base,ops),next);
  }
});
