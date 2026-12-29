'use strict';
const featureFixture = require('./feature_fixture');
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
function davEnv(handler){
 const steps=Array.from({length:3},()=>({dataset:{},label:{},querySelector(){return this.label;}}));
 const button={disabled:false},status=[],ops=[];
 const context=vm.createContext({document:{getElementById:()=>button,querySelectorAll:()=>steps},Date,Math});
 const App=vm.runInContext(featureFixture(read('src/app/55_10_webdav_config_request.js')),context);
 const app=new App();
 app.saveWebdavFormConfig=()=>({serverUrl:'https://example.invalid/dav/',remoteDir:'QuizShellSync',username:'synthetic',password:'synthetic'});
 app.setLanSyncStatus=(...args)=>status.push(args);
 let content='';
 app._webdavRequest=async(method,url,opts={})=>{
  ops.push({method,url,headers:opts.headers});
  const override=handler?.(method,url,opts);if(override)return override;
  if(method==='PUT')content=opts.body;
  return{ok:true,status:method==='PROPFIND'?207:200,text:method==='GET'?content:''};
 };
 return{app,steps,button,status,ops,document:context.document};
}
test('WebDAV 三步诊断验证真实读写回环，仅删除本次创建的探针',async()=>{
 const {app,steps,button,ops}=davEnv();
 assert.equal((await app.testWebdavConnection()).ok,true);
 assert(steps.every(s=>s.dataset.status==='ok'));assert.equal(button.disabled,false);
 assert.deepEqual(ops.map(o=>o.method),['OPTIONS','PROPFIND','MKCOL','PUT','GET','DELETE']);
 const put=ops.find(o=>o.method==='PUT'),del=ops.find(o=>o.method==='DELETE');
 assert.equal(put.url,del.url);assert.match(put.url,/\.quizshell-test-/);assert.equal(put.headers['If-None-Match'],'*');
 assert(ops.every(o=>!o.url.endsWith('/manifest.json')));
});
test('WebDAV 的地址、账号与权限失败精确停在各自阶段',async()=>{
 for(const [method,status,stage] of [['OPTIONS',404,1],['PROPFIND',401,2],['PUT',403,3]]){
  const env=davEnv(m=>m===method?{ok:false,status}:null);
  const result=await env.app.testWebdavConnection();assert.equal(result.ok,false);assert.equal(result.step,stage);
  assert.equal(env.steps[stage-1].dataset.status,'error');assert.equal(env.button.disabled,false);
  assert(!env.ops.some(o=>o.method==='DELETE'),'未创建探针时不得删除远端文件');
 }
});
test('WebDAV 读回内容不一致仍清理探针，清理失败不会报告成功',async()=>{
 const wrong=davEnv(m=>m==='GET'?{ok:true,status:200,text:'wrong'}:null);
 assert.equal((await wrong.app.testWebdavConnection()).step,3);assert(wrong.ops.some(o=>o.method==='DELETE'));
 const stuck=davEnv(m=>m==='DELETE'?{ok:false,status:403}:null);
 assert.equal((await stuck.app.testWebdavConnection()).ok,false);
 assert(stuck.status.some(row=>String(row[1]).includes('测试文件未能清理')));
});
test('WebDAV 测试期间配置更换后不继续向新地址或旧地址写探针',async()=>{
 const env=davEnv();const request=env.app._webdavRequest;
 env.app._webdavRequest=async(...args)=>{const r=await request(...args);env.app._webdavConfigRevision=2;return r;};
 const result=await env.app.testWebdavConnection();assert.equal(result.ok,false);assert.match(result.error,/配置已变化/);
 assert.deepEqual(env.ops.map(o=>o.method),['OPTIONS']);
});
test('V4 下线入口与独立题单、公共弹层、每日目标的边界保持',()=>{
 const code=fs.readdirSync(path.join(__dirname,'../src/app')).filter(n=>n.endsWith('.js')).map(n=>read('src/app/'+n)).join('\n');
 for(const name of ['setQuestionConfidence','openStudyHistory','beginStudyClock','stopTimedStudy','studyDeadline'])assert(!new RegExp('^  '+name+'\\(','m').test(code));
 assert(!code.includes('userConfidenceMap'));assert(!code.includes('_studyClock'));
 assert.match(code,/  getBankPlaylists\(/);assert.match(code,/  studyPanel\(/);assert.match(code,/  studyElement\(/);assert.match(code,/this\.dailyGoal/);
 assert(read('src/app/51_transfer.js').includes('delete bank.confidence'));
 assert(!read('recite_plus.js').includes('proto._rpRate ='));
});

test('WebDAV 写入成功时配置恰好变更仍清理旧目标探针',async()=>{
 const env=davEnv();const request=env.app._webdavRequest;
 env.app._webdavRequest=async(method,...args)=>{const r=await request(method,...args);if(method==='PUT')env.app._webdavConfigRevision=3;return r;};
 const result=await env.app.testWebdavConnection();assert.equal(result.ok,false);
 assert(env.ops.some(o=>o.method==='DELETE'),'成功创建的探针不能因响应后的配置检查而遗留');
});
test('WebDAV 表单在测试期间编辑后不把旧地址的成功显示给新配置',async()=>{
 const env=davEnv();const fields={'webdav-server-url':{value:'https://example.invalid/dav/'},'webdav-username':{value:'synthetic'},'webdav-password':{value:'synthetic'},'webdav-remote-dir':{value:'QuizShellSync'}};
 env.document.getElementById=id=>fields[id]||env.button;
 const request=env.app._webdavRequest;
 env.app._webdavRequest=async(method,...args)=>{const r=await request(method,...args);if(method==='OPTIONS')fields['webdav-server-url'].value='https://changed.invalid/';return r;};
 const result=await env.app.testWebdavConnection();assert.equal(result.ok,false);assert.match(result.error,/配置已变化/);
 assert.deepEqual(env.ops.map(o=>o.method),['OPTIONS']);
});
