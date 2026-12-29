'use strict';
const featureFixture = require('./feature_fixture');
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
function load(files,globals={}){
 const context=vm.createContext({console,Date,Math,...globals});
 const App=vm.runInContext(featureFixture(files.map(read).join('\n')),context);
 return {app:new App(),context};
}
test('离线报告的词典与缓存核验失败不丢失已读容量，也不把未知容量写成零',async()=>{
 const {app}=load(['src/app/54_offline.js'],{
  window:{ShellImporter:{migrationPoints:async()=>[]},AICache:{storageBytes:()=>{throw Error('cache unavailable');}}},
  MarineDictLoader:{ensure:async()=>{throw Error('dictionary offline');}}
 });
 app.banks=[];app.recoveryStore=async method=>method==='getAllKeys'?[]:null;
 const r=await app.offlineReport();
 assert.equal(r.packages,0);assert.equal(r.dict,false);assert.equal(r.cache,null);assert(r.warnings.length>=2);
});
test('恢复库读取失败时容量报告仍可显示其他核验结果',async()=>{
 const {app}=load(['src/app/54_offline.js'],{window:{ShellImporter:{migrationPoints:async()=>{throw Error('store');}}},MarineDictLoader:{ensure:async()=>false}});
 app.banks=[];app.recoveryStore=async()=>{throw Error('store');};
 const r=await app.offlineReport();assert.equal(r.points,null);assert.equal(r.fragments,null);assert.equal(r.dict,false);
});
test('原句短语高亮覆盖大小写和连续空格，避免匹配词内子串或执行 HTML',()=>{
 const {app}=load(['src/app/77_lesson_library.js']);
 const parts=app.wordSourceSegments('Fuel   oil; fuel oil; biofuel oil; <img src=x>', 'fuel oil');
 assert.equal(parts.filter(p=>p[1]).length,2);
 assert.equal(parts.map(p=>p[0]).join(''),'Fuel   oil; fuel oil; biofuel oil; <img src=x>');
 assert.equal(app.wordSourceSegments('x [a+b] y','[a+b]').filter(p=>p[1]).length,1);
});
test('词语境加载另一题库错题并可返回对应原题，不把同号当前题混为一题',()=>{
 const {app}=load(['src/app/77_lesson_library.js']);
 const current={id:'a',questions:[{id:'same',question:'A diesel engine.'}]};
 const other={id:'b',name:'B',questions:[{id:'same',question:'Fuel oil is used.'}]};
 app.banks=[current,other];app.currentBankId='a';app.wrongCountsMap={a:{}};app.userAnswersMap={a:{}};
 const node=(tag,text,action)=>({tag,text,onclick:action,children:[]});const body=node('div');
 app.studyElement=(parent,tag,text,action)=>{const el=node(tag,text,action);parent.children.push(el);return el;};
 app.studyPanel=()=>body;app.markStudyHint=()=>{};app.getCurrentBank=()=>current;app.stripHtml=s=>s;
 app.wordContext=q=>({bankId:'a',qid:q.id,sentence:q.question});
 app.loadBankData=id=>{if(id==='b'){app.wrongCountsMap.b={same:1};app.userAnswersMap.b={};}};
 let target;app.lessonVisit=(q,bankId)=>{target=[bankId,q.id];};
 app.openWordSources({word:'fuel oil',meaning:'燃油',contexts:[{bankId:'b',qid:'same',sentence:'Fuel oil is used.'}]});
 const card=body.children.find(n=>n.tag==='article');assert(card.className.includes('was-wrong'));
 const button=card.children.find(n=>n.tag==='button');assert(button);button.onclick();assert.deepEqual(target,['b','same']);
});
test('磁带不跟随生词朗读误亮，也不使用其他播放通道的旧音频时钟',()=>{
 let active;
 const progress={value:0,removeAttribute(){this.value=null;}};
 const element={classList:{toggle:(name,on)=>{active=on;}},querySelector:selector=>selector==='progress'?progress:{}};
 const {app}=load(['src/app/27_30_v4_spatial_details.js'],{document:{querySelectorAll:()=>[element]}});
 const q={};app.getCurrentQuestion=()=>q;app._lessonSpeech=q;app.speaking=true;app.speechToken=9;app._lessonSpeechToken=8;app.speakingSource='vocab';
 app.syncLessonCassette();assert.equal(active,false);
 app._lessonSpeechToken=9;app.speakingSource='stem';app.speakingVia='web';app._lessonSpeechProgress=.25;app._edgeAudio={duration:10,currentTime:9};
 app.syncLessonCassette();assert.equal(active,true);assert.equal(progress.value,.25);
});
