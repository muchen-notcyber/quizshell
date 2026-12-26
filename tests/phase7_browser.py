"""Local-only replay. All origins and profiles are disposable."""
from phase2_browser import ROOT, Static, open_page, sync_playwright, threading, partial, ThreadingHTTPServer, tempfile, Path
import phase6_browser as fixtures
from tools.lan_bank_server import BankHandler
from desktop import migration
from contextlib import ExitStack
import json, sys, hashlib

OUT=ROOT/'build_temp/phase7'
E=ROOT/'docs/七阶段优化规划/第七阶段验收证据'
report={}
def run(page,code,arg=None):
    return page.evaluate('async arg=>{'+code+'}',arg)
def check(page,code,arg=None):
    value=run(page,code,arg)
    assert value,code
    return value
def server(stack,folder,handler=Static):
    host=ThreadingHTTPServer(('127.0.0.1',0),partial(handler,directory=folder))
    stack.callback(host.server_close)
    stack.callback(host.shutdown)
    threading.Thread(target=host.serve_forever,daemon=True).start()
    return f'http://127.0.0.1:{host.server_port}/'
def setup(p,banks):
    run(p,"""for(const b of arg){
      const bytes=new TextEncoder().encode(JSON.stringify(b));
      const bank=await ShellImporter.importAndApply(bytes,'lesson.json',null,{confirmRevision:()=>true});
      if(!bank)throw ShellImporter.getLastError()||Error('import');
      localStorage.setItem('quiz_active_bank_id',bank.id);
    }""",banks)
    reload(p)
def reload(p):
    p.reload()
    p.wait_for_function("window.app && !window.__SHELL_BOOTSTRAPPING && app.currentBankId==='rev_lesson-a' && app.getCurrentQuestion() && ShellUserStore.isPreloaded()")
    run(p,"AbyssUI.closeHome();app.autoNextCorrect=false;app.optionShuffle=false;app.clearAutoAdvanceTimers();")
def export(p):
    return run(p,"return JSON.parse(await app.prepareLanSyncPayloadJson())")
def receive(p,data):
    return run(p,"return await app.receiveTransfer(arg)",data)
def status(p):
    return run(p,"""const b=app.learningBook(),n=app.getQuestionNote('q0');
    return {count:Object.values(b.history).flat().length,versions:n?.versions?.length||0,text:n?.text||'',materials:b.materials?.length,
      contexts:app.userVocabList[0]?.contexts?.length,archive:app.readLessonArchive().length,
      lesson:b.history.q0?.[0]?.lesson?.mode,wrong:app.getQuestionWrongCount('q0')}""")
def main():
    E.mkdir(exist_ok=True,parents=True)
    OUT.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw,ExitStack() as stack:
        root=Path(tmp)
        fixtures.E=root
        origin=server(stack,ROOT)
        errors=[]
        def device(name,url=origin,width=390):
            ctx=stack.enter_context(pw.chromium.launch_persistent_context(root/name,channel='msedge',headless=True,
                reduced_motion='reduce',viewport=dict(width=width,height=844)))
            ctx.route('**/*',lambda route: route.continue_() if route.request.url.startswith(('http://127.0.0.1:', 'data:', 'blob:')) else route.abort())
            p=open_page(ctx,url)
            p.on('pageerror',lambda e:(errors.append(str(e)),print('page error',e)))
            return p
        a,b=device('A',width=1280),device('B')
        banks=fixtures.samples(a)
        for p in (a,b):setup(p,[banks[1],banks[0]])
        run(a,"app.saveNoteFromInline('q0','共同笔记');")
        receive(b,export(a))
        for p,start,end,text in [(a,0,3,'甲的笔记'),(b,3,5,'乙的笔记')]:
            p.context.set_offline(True)
            check(p,"""app.saveNoteFromInline('q0',arg[2]);
            for(let i=arg[0];i<arg[1];i++){app.jumpToScopeIndex(i);app.handleOptionClick('A');app.clearAutoAdvanceTimers();}
            app.saveLastState();await app.prepareTransfer();
            return Object.values(app.learningBook().history).flat().length===arg[1]-arg[0]""",[start,end,text])
        run(a,"""const id=app.currentBankId;
          app.userVocabList=[{word:'pump',meaning:'泵',addTime:1,contexts:[app.wordContext(app.getCurrentBank().questions[0],'pump','泵')]}];app.saveUserVocab();
          const book=app.learningBook();
          book.history.q0[0].lesson={mode:'listen',english:true,translated:true,plays:2,heard:'yes',understood:'no',dictation:{original:'1200',value:'1200',unit:'rpm',numberOK:true,unitOK:true}};
          book.materials=['ai','cloze','digest'].map((kind,i)=>({kind,id:'m'+i,time:i+1,text:'已存'+kind,qid:'q0',revision:'r1'}));
          app.saveLearningBook();
          await ShellUserStore.set('lessonArchive',[{name:'离库',text:'保留'}]);
          await ShellUserStore.set('ink:'+id,{q0:{v:1,updatedAt:10,strokes:[{t:'pen',c:'#e5484d',w:3,p:[0.1,0.1,0.2,0.2]}]}});
          app._inkCacheId=null;""")
        for p in (a,b):p.context.set_offline(False)
        left,right=export(a),export(b)
        report['initial']=[status(a),status(b)]
        print('initial',report['initial'],flush=True)
        report['exchange']=[receive(b,left)['summary'],receive(a,right)['summary']]
        for p in (a,b):
            s=status(p)
            print(s,flush=True)
            assert s['count']==5 and s['versions']==2 and s['lesson']=='listen' and s['materials']==3 and s['archive']==1 and s['contexts']==1,s
        check(b,"""AbyssUI.openHome('mine');return true""")
        b.locator('#abyss-mine-settings').click()
        b.locator('#settings-act-recovery').click()
        b.get_by_text('接着练',exact=True).wait_for()
        b.wait_for_timeout(600)
        b.screenshot(path=E/'hub.png')
        b.get_by_text('接着练',exact=True).click()
        b.wait_for_function("app.getCurrentQuestion().id==='q2'")
        run(b,'await app.openRecoveryHub()')
        b.get_by_text('对照笔记',exact=False).first.click()
        b.screenshot(path=E/'conflicts.png')
        b.locator('#study-content textarea').fill('人工合并')
        b.get_by_text('确认手动合并',exact=True).click()
        b.wait_for_function("app.getQuestionNote('q0').text==='人工合并'")
        for i in range(2):
            receive(a,export(b))
            receive(b,export(a))
        report['lostAck']=receive(b,left)['summary']
        assert not report['lostAck']['review'],report['lostAck']
        for p in (a,b):
            reload(p)
            s=status(p)
            assert s['count']==5 and s['text']=='人工合并' and s['versions']==2,s
        report['after']=[status(a),status(b)]
        run(a,"app.saveNoteFromInline('q0','')")
        run(b,"app.saveNoteFromInline('q0','离线再次修改')")
        aa,bb=export(a),export(b)
        for p,data in [(a,bb),(b,aa)]:
            receive(p,data)
            check(p,"return app.getBankSyncMeta().notes.q0.deleteConflict && app.getQuestionNote('q0').text==='离线再次修改'")
        report['deleteEdit']='两端保留修改和删除意图'
        exercise(a,b,left,root,stack,banks,device)
        assert not errors,errors
        report['browser']=a.evaluate('navigator.userAgent')
        (E/'result.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
        print('PASS',list(report))

def exercise(a,b,left,root,stack,banks,device):
    report['channels']=check(a,"""const id=app.currentBankId;
      const lan=JSON.parse(await app.prepareLanSyncPayloadJson());
      const cloud=app.prepareCloudSyncPayload().payload;
      const dav=app.buildWebdavShards();
      const zip=await app.compressTextToGzip(JSON.stringify(lan));
      const file=JSON.parse(await app.decompressGzipToText(zip));
      const counts={};
      for(const [name,p] of Object.entries({file,lan,cloud,dav:{...dav.metaCore,banks:{[id]:JSON.parse(dav.bankShards[id].json)}}})){
        const bank=p.banks[id],r=bank.learning.history.q0[0];
        const item=counts[name]={materials:bank.learning.materials.length,contexts:p.vocabByBank[id][0].contexts.length,
          archive:p.lessonArchive.length,lesson:r.lesson.mode,dictation:r.lesson.dictation?.original,inks:Object.keys(bank.inks||{}).length,
          resume:bank.resume?.qid,attemptId:!!r.attemptId};
        if(item.materials!==3||item.archive!==1||item.contexts!==1||item.lesson!=='listen'||item.dictation!=='1200'||
          item.inks!==0||!item.attemptId||!item.resume)throw Error(name+JSON.stringify(item));
      }
      const save=app.buildBackupPayload;
      app.buildBackupPayload=()=>({banks:{id:{text:'汉'.repeat(800000)}}});
      try {app.prepareCloudSyncPayload();return false;} catch(e){counts.limit=e.message;} finally{app.buildBackupPayload=save;}
      return counts""")
    report['faults']=check(a,"""const id=app.currentBankId;
      const {key}=await app.createRecovery('故障前');
      const old=await app.readRecovery(key);
      const original=app.getQuestionNote('q0').text;
      const data=structuredClone(old);data.banks[id].notes.q0.text='不应出现';
      const opts={mode:'overwrite',fields:['notes'],ids:[id],global:false};
      const fail={},test=async (name,action)=>{
        try {await action();throw Error('unexpected success '+name);} catch(e) {
          if(e.message.startsWith('unexpected')) throw e;
          fail[name]=e.message;
          if(app.getQuestionNote('q0').text!==original)throw Error('leak');
        }
      };
      const method=app.recoveryStore;
      app.recoveryStore=async()=>{throw new DOMException('quota','QuotaExceededError')};
      await test('quota',()=>app.receiveTransfer(data,opts));
      app.recoveryStore=method;
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(...args){
        if(this.name==='user_kv'&&args[0].key.startsWith('notes:'))throw Error('abort injected');
        return put.apply(this,args);
      };
      try {await test('abort',()=>app.receiveTransfer(data,opts));} finally{IDBObjectStore.prototype.put=put;}
      const row=await method.call(app,'get',key);
      await app.recoveryStore('put','point-bad',{...row,json:row.json+'!'});
      await test('corrupt',()=>app.readRecovery('point-bad'));
      await app.recoveryStore('delete','point-bad');
      await test('future',()=>app.receiveTransfer({...old,version:99},opts));
      data.banks[id].notes=null;
      await test('invalid',()=>app.receiveTransfer(data,opts));
      return fail""")
    reload(a)
    assert status(a)['text']=='离线再次修改'
    report['restore']=check(a,"""const id=app.currentBankId,other='rev_lesson-b';
      app.saveNoteFromInline('q0','本科原文');app.saveNoteFromInline('q0','乙库原文',{bankId:other});
      const {key}=await app.createRecovery('恢复演练');
      const original=await app.readRecovery(key);
      app.saveNoteFromInline('q0','本科新笔记');app.saveNoteFromInline('q0','乙库新笔记',{bankId:other});
      app.jumpToScopeIndex(7);app.handleOptionClick('B');
      const guard=app.loadBackupGuardState();
      if(guard.pointAnswers!==1||!guard.pointNames.includes('lesson-a')||!guard.pointAt)throw Error('backup count '+JSON.stringify(guard));
      const before=app.buildBackupPayload(), theme=app.currentTheme;
      const opts={mode:'overwrite',fields:['notes'],ids:[id],global:false,manual:true};
      await app.receiveTransfer(original,opts);
      const after=app.buildBackupPayload();
      if(after.banks[id].notes.q0.text!=='本科原文'||after.banks[other].notes.q0.text!=='乙库新笔记'||app.currentTheme!==theme||
        !after.banks[id].answers.q7||after.banks[id].inks||Object.hasOwn(after.banks[id],'dailyGoalToday'))return false;
      const compact=app.prepareCloudSyncPayload().payload;
      await app.receiveTransfer(compact,{mode:'overwrite',global:false});
      if(app.buildBackupPayload().banks[id].inks)throw Error('retired ink exported');
      const removed=structuredClone(original);
      removed.banks[id].wrongCounts={};removed.vocabByBank[id]=[];
      await app.receiveTransfer(removed,{...opts,fields:['vocab','wrong']});
      if(app.userVocabList.length||Object.keys(app.wrongCountsMap[id]).length)throw Error('empty set');
      await app.receiveTransfer(original,{...opts,fields:['vocab','wrong']});
      app.openRestoreSelection(original,'overwrite');
      if(!app.loadBackupGuardState().verifiedAt)throw Error('missing verified status');
      return {pointAnswers:guard.pointAnswers,verified:true,after:Object.keys(after.banks[id].answers).length,other:after.banks[other].notes.q0.text,wrong:app.getQuestionWrongCount('q0'),
        word:app.userVocabList[0].word,ink:true,goal:true}""")
    a.get_by_text('预览变化',exact=True).click()
    a.get_by_text('修改选择',exact=True).wait_for()
    a.wait_for_timeout(450)
    a.screenshot(path=E/'preview.png')
    reload(a)
    assert status(a)['count']==6 and status(a)['text']=='本科原文'
    report['pending']=check(a,"""const id=app.currentBankId,src=app.buildBackupPayload();
      const foreign={...src.banks[id],stableBankId:'foreign'};
      const r=await app.receiveTransfer({...src,banks:{...src.banks,[id]:foreign}});
      const keys=await app.recoveryStore('getAllKeys'),key=keys.find(k=>k.startsWith('pending-'));
      const p=await app.readRecovery(key);
      const mapped=app.planTransfer({banks:{old:src.banks[id]},vocabByBank:{old:[{word:'test',contexts:[{bankId:'old',qid:'q0',sentence:'line'}]}]}});
      return r.summary.waiting.length===1 && p.banks[id].stableBankId==='foreign' && mapped.out.vocabByBank[id][0].contexts[0].bankId===id &&
        {reason:r.summary.waiting,remap:id}""")
    report['offline']=check(a,"""const r=await app.offlineReport();
      if(!r.dict||r.banks.some(b=>b.error||b.missing.length||b.analysis!==20||!b.refs))throw Error(JSON.stringify(r));
      const before=app.learningBook().materials.length;
      await AICache.put('phase7-sample','sample');
      const bytes=await AICache.storageBytes();
      if(!await AICache.clear() || !bytes || await AICache.storageBytes() || app.learningBook().materials.length!==before)throw Error('cache');
      await app.openStorageReport();return {...r,cacheCleared:bytes}""")
    a.wait_for_timeout(450)
    a.screenshot(path=E/'offline.png')
    run(a,"await app.openTrialCheck()")
    a.get_by_text('自愿参加并验证副本',exact=True).click()
    a.get_by_text('模拟恢复通过',exact=False).wait_for()
    report['trial']=check(a,"return app.loadBackupGuardState().trialAt>0 && app.getQuestionNote('q0').text==='本科原文'")
    parts=root/'lan'
    parts.mkdir()
    file=parts/'large.bank'
    file.write_bytes(bytes(range(256))*5100)
    addr=server(stack,parts,BankHandler)+'large.bank'
    interrupt="""const get=window.fetch;window.fetch=(url,opts)=>url.includes('?part=1&')?Promise.reject(Error('offline')):get(url,opts);
      try {await app.downloadBankParts(arg,()=>{});return false;} catch(e){if(e.message!=='offline')throw e;return true;} finally{window.fetch=get;}"""
    complete="""const r=await app.downloadBankParts(arg,()=>{});await r.complete();return {size:r.bytes.length,reused:r.reused}"""
    check(a,interrupt,addr)
    reload(a)
    report['resume']=run(a,complete,addr)
    assert report['resume']['reused']==524288
    check(a,interrupt,addr)
    file.write_bytes(file.read_bytes()+b'new')
    report['replaced']=run(a,complete,addr)
    assert report['replaced']['reused']==0
    sixth=device('sixth',server(stack,OUT/'before'))
    setup(sixth,[banks[1],banks[0]])
    old6=check(sixth,"app.applyBackupPayload(arg,{mode:'overwrite',silent:true});await app.flushLanSyncUserStore();return app.buildBackupPayload()",left)
    reload(sixth)
    s=status(sixth)
    six=old6['banks']['rev_lesson-a']
    assert s['count']==3 and s['materials']==3 and s['contexts']==1 and s['archive']==1 and s['lesson']=='listen',s
    assert six['learning']['history']['q0'][0]['lesson']['dictation']['original']=='1200'
    report['phase6Writer']={'reopened':s,'heads':bool(six['syncMeta']['notes']['q0'].get('heads')),
        'resume':bool(six.get('resume')),'inks':len(six.get('inks',{}))}
    check(sixth,"app.saveNoteFromInline('q0','旧版编辑');return true")
    returned=check(sixth,"return JSON.parse(await app.prepareLanSyncPayloadJson())")
    isolated=device('mixed')
    setup(isolated,[banks[1],banks[0]])
    receive(isolated,left)
    run(isolated,"app.saveNoteFromInline('q0','本端编辑')")
    merge=receive(isolated,returned)['summary']
    reload(isolated)
    mixed=status(isolated)
    assert merge['conflicts'] and mixed['count']==3 and '旧版编辑' in mixed['text'] and '本端编辑' in mixed['text'],mixed
    report['phase6Writer']['merged']=mixed
    previous=ROOT/'build_temp/phase6/before'
    if not previous.exists():previous=ROOT.parents[2]/'build_temp/phase6/before'
    old=device('old',server(stack,previous))
    setup(old,[banks[1],banks[0]])
    report['oldStamp']=check(old,"try{app.applyBackupPayload(arg,{mode:'overwrite'});return false;}catch(e){return e.message}",left)
    # Reopen the exact normalized bank objects as on an in-place rollback.
    normalized=run(a,"return await Promise.all(app.banks.map(b=>ShellImporter.loadBankById(b.id)))")
    run(old,"app.banks=arg",normalized)
    legacy=check(old,"app.applyBackupPayload(arg,{mode:'overwrite'});return app.buildBackupPayload()",left)
    id='rev_lesson-a'
    assert len(legacy['banks'][id]['learning']['history'])==3 and 'lesson' not in legacy['banks'][id]['learning']['history']['q0'][0]
    legacy['banks'][id]['learning']['history']['q0'][0]['updatedAt']+=200
    receive(a,legacy)
    s=status(a)
    assert s['materials']==3 and s['contexts']==1 and s['lesson']=='listen' and s['count']==6,s
    report['oldWriter']={'before':3,'returned':3,'afterMerge':s}
    staged=root/'migration'
    bundle={'localStorage':{'quiz_active_bank_id':id},'idbStores':[{'name':'user_kv','keyPath':'key','records':[{'value':{'key':'learning:'+id,'value':left['banks'][id]['learning']}}]}]}
    info=migration.save_migration_bundle_single(bundle,storage_dir=str(staged))
    data=migration.read_migration_chunk_lines(storage_dir=str(staged))
    assert info['totalLines']==2 and data['items'][1]['value']==bundle['idbStores'][0]['records'][0]['value']
    report['migration']={'lines':2,'complete':info['complete'],'learningEqual':True}
    cloud_dav(a,b)
    run(b,"localStorage.setItem('quiz_notes_v1_'+app.currentBankId,JSON.stringify({q0:{text:'迁移原稿',updatedAt:1}}))")
    reload(b)
    report['legacySlot']=check(b,"""const points=await ShellImporter.migrationPoints(),last=points.at(-1);
      const id=app.currentBankId;
      if(!last || localStorage.getItem('quiz_notes_v1_'+id)||app.getQuestionNote('q0').text!=='本科原文')return false;
      await app.receiveTransfer(last.payload,{mode:'overwrite',fields:['notes'],global:false,manual:true});
      return app.getQuestionNote('q0').text==='迁移原稿' && {recovered:true,bytes:last.bytes}""")


def cloud_dav(a,b):
    stub="""window.files=arg||{};window.puts=[];window.failOnce=!arg;
      app.saveWebdavConfig({enabled:true,autoSync:false,serverUrl:'http://127.0.0.1',username:'mock',passwordEnc:app._utf8ToBase64('local')});
      app._webdavRequest=async(method,url,opts)=>{
        const file=url.split('/').pop();
        if(method==='MKCOL')return {ok:true,status:201};
        if(method==='GET')return files[file]?{ok:true,status:200,headers:{etag:'"1"'},text:files[file]}:{status:404};
        puts.push(file);
        if(file.startsWith('bank_')&&window.failOnce){window.failOnce=false;return {ok:false,status:503};}
        files[file]=opts.body;return {status:201,ok:true,headers:{etag:'"2"'}};
      };"""
    run(a,stub)
    report['davFailure']=check(a,"try{await app.webdavSyncIncremental();return false;}catch(e){return e.message.includes('503') && !files['manifest.json'] && e.message;}")
    data=check(a,"await app.webdavSyncIncremental();return puts.filter(k=>k.startsWith('meta_')).length===1 && {files,puts}")
    run(b,stub,data['files'])
    report['davRetry']=check(b,"const res=await app.webdavSyncIncremental();return res.downloadedShards>0 && {shards:res.downloadedShards,materials:app.learningBook().materials.length,archive:app.readLessonArchive().length}")
    report['davRetry']['uploads']=data['puts']
    assert status(b)['count']==6 and status(b)['archive']==1
    report['cloud']=check(b,"""app.getCloudSyncRequestContext=()=>({headers:{},serverUrl:'http://127.0.0.1'});
        let pushes=0;
        app.cloudSyncFetch=async(url,h,body)=>{
          if(url.endsWith('status'))return {data:{exists:true,rev:1}};
          if(url.endsWith('pull'))return {data:{exists:true,rev:2,payload:arg}};
          if(!pushes++)return {status:409,data:{serverRev:2}};
          const p=body.payload;
          if(p.banks[app.currentBankId].inks || !p.lessonArchive.length || p.banks[app.currentBankId].learning.materials.length!==3)throw Error('cloud');
          return {status:200,data:{rev:3}};
        };
        const res=await app.cloudSyncTwoWay();return res.rev===3&&pushes===2&&{pushes,revision:res.rev}""",run(a,"return app.prepareCloudSyncPayload().payload"))
    assert status(b)['count']==6
    report['bulk']=check(b,"""let action;app.showConfirm=opts=>action=opts.onConfirm;
       app.resetCurrentBank();await action();
       if(Object.keys(app.getCurrentBankAnswers()).length)throw Error('reset');
       const copy=await app.readRecovery(app.loadBackupGuardState().pointKey);
       await app.receiveTransfer(copy,{mode:'overwrite',manual:true});
       return Object.keys(app.getCurrentBankAnswers()).length===6 && {before:6,reset:0,restored:6}""")

if __name__=='__main__':main()
