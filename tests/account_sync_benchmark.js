'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{performance}=require('node:perf_hooks'),{gzipSync}=require('node:zlib');
const {setup,plain}=require('./audit_memory_fixture');
const {a}=setup(),stamp=1700000000000;
const payload={app:'synthetic',version:2,exportedAt:stamp,transfer:{schema:1,device:'synthetic device'},banks:{},vocab:[],vocabByBank:{},lessonArchive:[],examConfig:{scope:'bank',count:50,durationMin:60},examPlanConfig:{},dailyStats:{},settings:{dailyGoal:20,dailyGoalUpdatedAt:stamp}};
const counts={banks:2,answeredPerBank:3000,attemptsPerQuestion:3,notesPerBank:300,vocabPerBank:1000,examsPerBank:10,questionsPerExam:50};
for(let b=0;b<counts.banks;b++){
  const id='b'+b,bank={name:'synthetic bank '+b,stableBankId:'synthetic-'+b,revision:'r1',contentStamp:'synthetic-content-'+b,answers:{},favorites:{},notes:{},syncMeta:{notes:{},favorites:{}},wrongCounts:{},wrongCauses:{},wrongStreaks:{},playlists:[],fsrs:{},examHistory:[],examChapters:[]};
  const learning={history:{},deleted:{retired:stamp},wrongCleared:{retired:stamp},prefs:{}};
  for(let i=0;i<counts.answeredPerBank;i++){
    const q='q'+i;bank.answers[q]={answered:true,selected:'A',isCorrect:i%3!==0,updatedAt:stamp+i};
    learning.history[q]=Array.from({length:3},(_,j)=>({bankId:id,questionId:q,attemptId:`session-synthetic-${b}-${i}-${j}`,answeredAt:stamp+i*10+j,selected:'A',isCorrect:i%3!==0,mode:'practice',durationMs:2000+i,revision:'r1',assistance:'none',updatedAt:stamp+i*10+j,processed:true}));
    if(i%5===0)bank.favorites[q]=true;
    if(i%3===0){bank.wrongCounts[q]=2;bank.wrongCauses[q]='careless'}
    bank.fsrs[q]={state:'review',stability:3,difficulty:5,reps:3,due:stamp+86400000,lastReview:stamp};
    if(i<counts.notesPerBank){bank.notes[q]={text:'合成学习笔记：检查条件、排除干扰并保留原有内容。'.repeat(10)+i,updatedAt:stamp};bank.syncMeta.notes[q]={updatedAt:stamp,heads:['synthetic-'+i],seen:[],deleted:false}}
  }
  bank.learning=plain(a.mergeLearningBook(null,learning,id));
  bank.answers=plain(a.sanitizeBackupAnswers(bank.answers));
  for(let e=0;e<counts.examsPerBank;e++){
    const questions=Array.from({length:50},(_,i)=>({id:'q'+i}));
    const answers=Object.fromEntries(questions.map(q=>[q.id,'A']));
    const paper={id:'exam-'+b+'-'+e,revision:'r1',shape:'synthetic-50',estimate:70,estimatedAt:stamp,shuffle:false,overlap:0,source:'random',marks:['q1'],times:{q0:6000},changes:{q0:['B','A']},orders:Object.fromEntries(questions.map(q=>[q.id,'ABCD'])),keys:answers};
    a.isExamAnswerCorrect=()=>true;
    const record=plain(a.buildExamHistoryRecord({questions,answers,paper,scopeName:'synthetic bank',durationSec:3600},{score:100,total:50,correct:50,wrong:0,blank:0,usedSec:1000}));record.t=stamp+e;bank.examHistory.push(record);
  }
  payload.banks[id]=bank;
  payload.vocabByBank[id]=Array.from({length:counts.vocabPerBank},(_,i)=>({word:'synthetic-'+b+'-'+i,meaning:'合成释义',addTime:stamp+i,updatedAt:stamp+i,mastered:false,reviewCount:2,sourceQuestionId:'q'+i,contexts:[{bankId:id,qid:'q'+i,revision:'r1',sentence:'Synthetic sentence for offline vocabulary recovery. '.repeat(3),form:'synthetic',meaning:'合成释义'}],tags:['synthetic'],srs:{interval:3,ease:2.5,due:stamp+86400000}}));
}
payload.vocab=payload.vocabByBank.b0;
for(let i=1;i<29;i++)payload.dailyStats['2026-11-'+String(i).padStart(2,'0')]={a:20,c:16,sources:{'session-synthetic':{a:20,c:16}},legacy:{a:0,c:0}};
a.inspectTransfer(payload);
const compact=plain(a.compactAccountPayload(payload));
const after=plain(payload);after.exportedAt++;
after.banks.b0.answers.q0={answered:true,selected:'B',isCorrect:false,updatedAt:stamp+100000};
after.banks.b0.learning.history.q0.push({...after.banks.b0.learning.history.q0.at(-1),attemptId:'session-synthetic-new',answeredAt:stamp+100000,updatedAt:stamp+100000,selected:'B'});
after.banks.b0.fsrs.q0.reps++;after.banks.b0.wrongCounts.q0++;after.dailyStats['2026-11-28'].a++;after.dailyStats['2026-11-28'].sources['session-synthetic'].a++;
a.inspectTransfer(after);
const next=plain(a.compactAccountPayload(after));
const bytes=x=>Buffer.byteLength(JSON.stringify(x));
const revision='00000000-0000-4000-8000-000000000002',previous='00000000-0000-4000-8000-000000000001';
const ops=plain(a.accountSyncDelta(compact,next));assert(ops&&ops.length);
const apply=(base,ops)=>{const out=plain(base);for(const op of ops){let p=out;for(const key of op.p.slice(0,-1))p=p[key];if(op.d)delete p[op.p.at(-1)];else p[op.p.at(-1)]=plain(op.v)}return out};assert.deepEqual(apply(compact,ops),next);
function timed(fn){const samples=[];let value;for(let i=0;i<7;i++){const t=performance.now();value=fn();samples.push(performance.now()-t)}samples.sort((a,b)=>a-b);return {medianMs:+samples[3].toFixed(3),minMs:+samples[0].toFixed(3),maxMs:+samples[6].toFixed(3),value}}
const fullOld={user_id:'synthetic',revision,payload},fullNew={user_id:'synthetic',revision,payload:compact};
const patchOld={revision,payload:after},patchNew={p_revision:previous,p_next:revision,p_ops:ops};
const serializeOld=timed(()=>JSON.stringify(patchOld));delete serializeOld.value;
const deltaTime=timed(()=>a.accountSyncDelta(compact,next));delete deltaTime.value;
const compressOld=timed(()=>gzipSync(Buffer.from(JSON.stringify(payload))));const gzOld=compressOld.value.length;delete compressOld.value;
const compressNew=timed(()=>gzipSync(Buffer.from(JSON.stringify(compact))));const gzNew=compressNew.value.length;delete compressNew.value;
const stableOld=timed(()=>a._webdavStableStringify({...payload,exportedAt:0,transfer:null}));delete stableOld.value;
const stableNew=timed(()=>a._webdavStableStringify({...compact,exportedAt:0,transfer:null}));delete stableNew.value;
const rowOld=bytes([{revision,payload}]),rowNew=bytes([{revision,payload:compact}]),head=bytes([{revision}]);
const report={kind:'synthetic logical UTF-8 JSON application bytes; no live cloud or PostgreSQL measurements',counts,components:{banks:bytes(payload.banks),vocabAlias:bytes(payload.vocab),vocabByBank:bytes(payload.vocabByBank),dailyStats:bytes(payload.dailyStats),other:bytes({...payload,banks:undefined,vocab:undefined,vocabByBank:undefined,dailyStats:undefined})},logicalSnapshot:{oldBytes:bytes(payload),newBytes:bytes(compact),savedPercent:+((1-bytes(compact)/bytes(payload))*100).toFixed(3)},scenarios:{firstFull:{oldUpload:bytes(fullOld),newUpload:bytes(fullNew)},practiceWarm:{oldUpload:bytes(patchOld),newDeltaUpload:bytes(patchNew),oldDownload:head+bytes([{revision}]),newDownload:head+bytes([{revision}]),savedUploadPercent:+((1-bytes(patchNew)/bytes(patchOld))*100).toFixed(5)},unchangedWarm:{oldUpload:0,newUpload:0,oldDownload:head,newDownload:head},coldRestore:{oldUpload:0,newUpload:0,oldDownload:head+rowOld,newDownload:head+rowNew},legacyServerPractice:{oldUpload:bytes(patchOld),newUpload:bytes({revision,payload:next}),missingRpcProbeOnce:bytes(patchNew)},fiveWarmPractices:{oldUpload:5*bytes(patchOld),newUpload:5*bytes(patchNew)}},operations:ops.length,referenceOnlyGzip:{oldBytes:gzOld,newBytes:gzNew,oldCompression:compressOld,newCompression:compressNew,reasonNotChosen:'Replacing payload with a gzip envelope breaks raw JSON legacy clients. HTTP response compression depends on server; measured here only as an offline reference.'},timing:{fullSerializeOld:serializeOld,deltaBuildNew:deltaTime,fullCanonicalOld:stableOld,fullCanonicalNew:stableNew},notMeasured:['HTTP headers/TLS, actual CDN compression, network latency and Supabase egress billing','JSONB pg_column_size, TOAST, table/index bytes, dead tuples/WAL/backups','production account size, records or statistics'],storage:'No snapshot history added. Dedupe changes logical JSON only at a later successful meaningful conditional write. PostgreSQL physical savings are unmeasured.'};
const immutable=new Map(),davSteps=[];let davPayload=plain(payload);
a.flushAllPendingSaves=()=>{};a.buildBackupPayload=()=>davPayload;
for(let i=0;i<=8;i++){
  if(i){const b=davPayload.banks.b0;b.answers.q0.updatedAt++;b.learning.history.q0.push({...b.learning.history.q0.at(-1),attemptId:'session-dav-'+i,answeredAt:stamp+100000+i,updatedAt:stamp+100000+i});davPayload.dailyStats['2026-11-28'].a++;davPayload.dailyStats['2026-11-28'].sources['session-synthetic'].a++;}
  const shards=a.buildWebdavShards();immutable.set('meta_'+shards.metaHash,Buffer.byteLength(shards.metaJson));for(const shard of Object.values(shards.bankShards))immutable.set(shard.file,Buffer.byteLength(shard.json));davSteps.push({practiceChanges:i,immutableObjects:immutable.size,logicalBytes:[...immutable.values()].reduce((n,v)=>n+v,0)});
}
report.webdavReference={steps:davSteps,scope:'Existing production shard builder in memory only. Counts immutable JSON objects, excludes manifest/provider version history/headers. No GC or remote request. Not evidence of this user storage.'};
const out=path.resolve(__dirname,'../build_temp/account-sync-audit');fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'benchmark.json'),JSON.stringify(report,null,2));fs.writeFileSync(path.join(out,'fixture-payload.json'),JSON.stringify(payload));fs.writeFileSync(path.join(out,'fixture-ops.json'),JSON.stringify(ops));console.log(JSON.stringify(report,null,2));
