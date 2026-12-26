"""Real v3 packages, a fresh Edge profile and synthetic data only."""
from phase2_browser import (ROOT, Static, open_page, sync_playwright, threading, partial,
                            ThreadingHTTPServer, tempfile, Path)
import json
import base64
import subprocess
import sys

sys.path.insert(0,str(ROOT/'tools'))
from build_apple_compatible_banks import make_compatible
from bank_review import inspect, compare

OUT = ROOT/'build_temp/phase5/fixture'
EVIDENCE = ROOT/'docs/七阶段优化规划/第五阶段验收证据'


def sample(rev):
    indices = list(range(1,101)) if rev == 1 else list(range(1,98)) + list(range(101,106))
    questions, metadata = [], {}
    for i in indices:
        qid = f's{i}'
        options = ['雨天','晴天','阴天']
        key = 'A'
        if i == 1 and rev > 1:
            options.reverse()
            key = 'C' if rev == 2 else 'B'
        status = 'pending' if 2 <= i <= 5 and rev > 1 else 'verified'
        if i == 1 and rev == 3:
            status = 'corrected'
        text = f'样例 {i} 的天气记录是？'
        if i == 6:
            text += '<img src="weather.png">'
        questions.append(dict(id=qid,chapterTitle='观察' if i != 1 or rev == 1 else '新章',
                              type='single',question=text,options=options,answer=key))
        metadata[qid] = dict(source=dict(document='观察册',chapter='1',number=str(i)),
                             sourceAnswer=['C' if status=='corrected' else key], gradingAnswer=[key],
                             reason={'corrected':'复核原始观察记录','pending':'缺少原图，沿用作业答案'}.get(status,''),
                             reviewStatus=status, changedIn='r3' if status=='corrected' else '', tags=['观察','天气'] if i%2 else ['天气'])
    return dict(name='观察练习' if rev == 1 else '新版观察练习',stableBankId='demo-weather',
                revision=f'r{rev}',baseRevision=f'r{rev-1}' if rev>1 else '',questions=questions,questionMeta=metadata)


def build():
    OUT.mkdir(parents=True,exist_ok=True)
    EVIDENCE.mkdir(parents=True,exist_ok=True)
    for n in (1,2,3):
        folder = OUT/f'r{n}'
        folder.mkdir(exist_ok=True)
        (folder/'bank.json').write_text(json.dumps(sample(n), ensure_ascii=False),encoding='utf8')
        pixel=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=')
        (folder/'weather.png').write_bytes(pixel if n==1 else (ROOT/'icon.png').read_bytes())
        subprocess.run(['powershell','-NoProfile','-ExecutionPolicy','Bypass','-File',str(ROOT/'tools/pack_bank.ps1'),
                        '-SourceDir',str(folder),'-Output',str(OUT/f'r{n}.bank')],check=True,stdout=subprocess.DEVNULL)
    make_compatible(OUT/'r1.bank',OUT/'rapple.bank')
    with tempfile.TemporaryDirectory() as tmp:
        patch=Path(tmp)/'r3.delta.json'
        subprocess.run([sys.executable,'-X','utf8',str(ROOT/'tools/bank_review.py'),str(OUT/'r3.bank'),
                        '--before',str(OUT/'r2.bank'),'--delta',str(patch)],check=True)
        (OUT/'r3.delta.json').write_bytes(patch.read_bytes())
    bad=sample(1)
    bad['fullTranslation']=True
    bad['questions'][0].update(answer='Z',options=['重复','重复'],question='测试？ 2、示例')
    bad['questions'][1]['id']='s1'
    (OUT/'negative.json').write_text(json.dumps(bad),encoding='utf8')
    issues=inspect(OUT/'negative.json')['issues']
    for text in ('选项内容重复','无有效答案','缺图','缺译','粘连','题目标识'):
        assert any(text in i['message'] for i in issues),text
    assert any('改答案' in row['changes'] for row in compare(inspect(OUT/'r2.bank'),inspect(OUT/'r3.bank')))
    report=OUT/'review.json'
    subprocess.run([sys.executable,'-X','utf8',str(ROOT/'tools/compare_banks.py'),'--review',str(OUT/'r2.bank'),
                    '--before',str(OUT/'r1.bank'),'--report',str(report)],check=True)
    data=json.loads(report.read_text(encoding='utf8'))
    assert data['count']==102 and data['pending']==4
    assert sum('换图' in row['changes'] for row in data['changes'])==1
    assert not any('改答案' in row['changes'] for row in data['changes'])
    del data['questions']
    (EVIDENCE/'review.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf8')


def run(p):
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('console',lambda msg:print(msg.text[:300]) if msg.type=='error' else None)
    def check(code):
        result=p.evaluate('async()=>{'+code+'}')
        assert result,code
        return result

    def init():
        p.evaluate("""() => {
          AbyssUI.closeHome();
          window.install=async(n,options={})=>{
            const buf=await (await fetch('/build_temp/phase5/fixture/r'+n+'.bank')).arrayBuffer();
            const b=await ShellImporter.importAndApply(new Uint8Array(buf),'r'+n+'.bank',null,options);
            if (!b && ShellImporter.getLastError() && !ShellImporter.getLastError().cancelled) throw ShellImporter.getLastError();
            return b;
          };
        }""")

    def reload():
        p.reload()
        p.wait_for_function("window.app && app.currentBankId==='rev_demo-weather' && !window.__SHELL_BOOTSTRAPPING")
        init()
        p.wait_for_timeout(450)
    init()
    check("""const b=await install(1);
      localStorage.setItem('quiz_active_bank_id',b.id);
      return b.questions.length===100 && b.questions[0].meta.source.document==='观察册'""")
    reload()
    check("""return (await install('apple',{confirmRevision:()=>{throw Error('苹果副本重复迁移')}})).revision==='r1'""")
    check("""app.jumpToScopeIndex(0);app.autoNextCorrect=false;app.handleOptionClick('A');
      app.jumpToScopeIndex(99);app.handleOptionClick('B');app.jumpToScopeIndex(0);
      const id=app.currentBankId;
      app.userNotesMap[id].s1={text:'核查天气',updatedAt:Date.now()};
      await ShellUserStore.set('notes:'+id,app.userNotesMap[id]);
      await ShellUserStore.set('exam_history:'+id,[{id:'exam_test',t:Date.now(),questionIds:['s1'],score:100,total:1,
        correct:1,wrong:0,blank:0,answers:{s1:'A'},paper:{id:'exam_test',revision:'r1',keys:{s1:'A'},orders:{s1:'ABC'}}}]);
      app.flushAllPendingSaves();await ShellUserStore.flush();
      window.oldBackup=JSON.parse(JSON.stringify(app.buildBackupPayload()));
      return app.learningState('s1').list.length===1 && app.getCurrentBankAnswers().s100.selected==='B'""")
    check("""const buf=await (await fetch('/build_temp/phase5/fixture/r3.delta.json')).arrayBuffer();
      let caught=0;
      try {await ShellImporter.importBytes(new Uint8Array(buf),'r3.delta.json',null,{useWorker:false});}
      catch(e) {if(/全量包/.test(e.message))caught++;}
      const draft=app.getExamDraft;
      app.getExamDraft=()=>({id:'unsubmitted'});
      try {await install(2,{confirmRevision:()=>true});} catch(e) {if(/模考草稿/.test(e.message))caught++;}
      finally {app.getExamDraft=draft;}
      return caught===2 && (await ShellImporter.loadBankById(app.currentBankId)).revision==='r1'""")
    p.evaluate("() => { window.pending=install(2); }")
    p.wait_for_selector('.revision-preview[open]')
    p.screenshot(path=EVIDENCE/'preview.png')
    p.get_by_role('button',name='取消',exact=True).filter(visible=True).last.click()
    check("""return !await window.pending && (await ShellImporter.loadBankById(app.currentBankId)).revision==='r1'""")
    check("""for (const action of ['quota','abort']) {
        const proto=IDBObjectStore.prototype,put=proto.put;
        proto.put=function(value,...rest){
          if (action==='quota' && String(value?.key).startsWith('@stage/')) throw new DOMException('full','QuotaExceededError');
          if (action==='abort' && this.name==='banks') throw Error('interrupted');
          return put.call(this,value,...rest);
        };
        let failed=false;
        try {await install(2,{confirmRevision:()=>true});} catch(e) {failed=true;} finally {proto.put=put;}
        if (!failed || (await ShellImporter.loadBankById(app.currentBankId)).revision!=='r1') return false;
      }return true;""")
    p.evaluate("() => {window.pending=install(2);}")
    p.locator('.revision-preview .primary-btn').click()
    result=check("""const b=await window.pending;
      return {count:b.questions.length,retired:b.retired.length,affected:b.lastUpdate.affected.length,
       selected:app.getCurrentBankAnswers().s1.selected,score:app.getExamHistory()[0].score,
       history:app.learningState('s1').list.length,eligible:app.eligibleQuestions(b.questions).length}""")
    print(result)
    assert result['count']==102 and result['retired']==3 and result['selected']=='C' and result['eligible']==98
    check("""const bank=app.getCurrentBank();
      app.examConfig.count=100;
      return !!app.composePaper(bank.questions).error && !app.getCurrentBankAnswers().s101 &&
        app.getCurrentBankAnswers().s100.selected==='B' && !bank.questions[0].recheckSince &&
        app.getExamHistory()[0].paper.keys.s1==='C' && app.getExamHistory()[0].answers.s1==='C'""")
    check("""app.openExamSetup();
      app.examConfig.scope='all';app.examConfig.count=100;app.previewPaper();
      const ok=app._tool('paper-excluded').textContent.includes('排除待核题 4 道 · 可用 98 道');
      app._tool('paper-pending').click();
      const included=app.composePaper(app.getCurrentBank().questions,false).questions?.length===100;
      app.closeExamSetup();
      return ok && included;""")
    check("""app.jumpToScopeIndex(1);
      return app._tool('revision-badge').textContent.includes('按原作业暂判')""")
    p.locator('#revision-badge').click()
    p.locator('#study-content button',has_text='报告本题问题').click()
    p.locator('#study-content input').first.check()
    p.locator('#study-content button',has_text='离线保存').click()
    check("""const ok=app._tool('study-content').textContent.includes('导出离线报错 · 1');
      app._tool('study-modal').classList.remove('open');return ok;""")
    check("""const buf=await (await fetch('/build_temp/phase5/fixture/r3.delta.json')).arrayBuffer();
      const b=await ShellImporter.importAndApply(new Uint8Array(buf),'r3.delta.json',null,{confirmRevision:()=>true});
      if(!b) throw ShellImporter.getLastError();
      return b.questions[0].recheckSince && app.getQuestionNote('s1')?.text==='核查天气'""")
    check("""const b=await install(3,{useWorker:false,confirmRevision:()=>{throw Error('重复确认')}});
      for(let i=0;i<2;i++)app.applyBackupPayload(oldBackup,{mode:'merge',silent:true});
      return b.revision==='r3' && app.learningState('s1').list.length===1 && app.getCurrentBankAnswers().s1.selected==='C'""")
    result['rescore']=check("""const h=app.getExamHistory()[0];
      return h.score===100 && app.revisedExamScore(h,new Map(app.getCurrentBank().questions.map(q=>[q.id,q])))""")
    assert '复算 0 分' in result['rescore']
    reload()
    check("""app.jumpToScopeIndex(0);return app.isQuestionRecordHidden('s1') && document.querySelector('#revision-badge').innerText.includes('请复测')""")
    p.locator('#revision-badge').click()
    p.wait_for_timeout(300)
    p.screenshot(path=EVIDENCE/'hub.png')
    check("""app._tool('study-modal').classList.remove('open');
      app.handleOptionClick('B');app.flushAllPendingSaves();await ShellUserStore.flush();
      return app.learningState('s1').list.length===2""")
    check("""const b=await ShellImporter.restoreRevision(app.currentBankId);
      return b.revision==='r2' && app.learningState('s1').list.length===1""")
    reload()
    check("""const bank=await ShellImporter.restoreRevision(app.currentBankId);
      return bank.revision==='r3' && app.learningState('s1').list.length===2 && app.getCurrentBankAnswers().s1.selected==='B'""")
    check("""const db=await new Promise(resolve=>{const req=indexedDB.open('quizshell_db');req.onsuccess=()=>resolve(req.result)});
      const tx=db.transaction('bank_images','readwrite');
      tx.objectStore('bank_images').put({key:'@restore/'+app.currentBankId,hash:'bad'});
      await new Promise(resolve=>tx.oncomplete=resolve);db.close();
      try {await ShellImporter.restoreRevision(app.currentBankId);return false;} catch(e) {return /恢复点/.test(e.message)}""")
    reload()
    check("""return app.getCurrentBank().revision==='r3' && app.learningState('s1').list.length===2""")
    check("""const id=app.currentBankId;
      const bank=app.getCurrentBank();
      const original=app.buildBackupPayload();
      const bad=JSON.parse(JSON.stringify(original));bad.banks[id].contentStamp='bad';
      try {app.applyBackupPayload(bad,{mode:'merge'});return false;} catch(e) {if(!/停止合并/.test(e.message))throw e;}
      const raw={name:bank.name,stableBankId:'teacher-B',revision:'r1',questions:[
        {id:'s1',type:'single',question:'同名异库',options:['甲','乙'],answer:'A'}]};
      window.putRaw=async(raw,options={})=>ShellImporter.importAndApply(new TextEncoder().encode(JSON.stringify(raw)),'test.json',null,{useWorker:false,...options});
      const second=await putRaw(raw);
      return second.id!==id && !app.getCurrentBankAnswers().s1 && app.userAnswersMap[id].s1.selected==='B'""")
    check("""const q={id:'x',question:'不小于 1.5 米',type:'single',options:['甲','乙'],answer:'B'};
      const b=await putRaw({name:'旧版',questions:[q,{...q,id:'z',question:'另一题'}]});
      app.jumpToScopeIndex(0);app.handleOptionClick('B');
      const newer=await putRaw({name:'改名版',questions:[{...q,id:'y',question:'另一题'},{...q,id:'w'}]},
        {legacyTargetId:b.id,confirmRevision:(_,__,plan)=>plan.changes.filter(c=>c.kind==='内容匹配').length===2});
      localStorage.setItem('quiz_active_bank_id',b.id);
      return newer.id===b.id && app.getCurrentQuestion().id==='x' && app.getCurrentBankAnswers().x.selected==='B'""")
    p.reload()
    p.wait_for_function("window.app && app.getCurrentBank()?.name==='改名版' && !window.__SHELL_BOOTSTRAPPING")
    check("""return app.getCurrentBank().questions[1].id==='x' && app.getCurrentBankAnswers().x.selected==='B'""")
    check("""const id=app.currentBankId;
      const copy=await ShellImporter.importAndApply(new TextEncoder().encode(JSON.stringify({name:'旧版',questions:[
        {id:'x',question:'其他来源',type:'single',options:['甲','乙'],answer:'A'}]})),
        'old.json',null,{confirmRevision:()=> 'copy'});
      return copy.id!==id && !app.getCurrentBankAnswers().x && app.userAnswersMap[id].x.selected==='B'""")
    result['pendingOptIn']=result['offlineIssue']=True
    result['draftBlocked']=result['independentCopy']=result['wrongBaseBlocked']=True
    result['deltaMatchesFull']=True
    result['sameNameIsolated']=result['legacyRename']=result['appleCompatible']=True
    assert not errors,errors
    result['restoredAttempts']=2
    result['faults']=['quota','transaction abort','corrupt restore point']
    (EVIDENCE/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')


if __name__=='__main__':
    build()
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        server=ThreadingHTTPServer(('127.0.0.1',0),partial(Static,directory=ROOT))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        with pw.chromium.launch_persistent_context(Path(tmp)/'profile',channel='msedge',headless=True,
                reduced_motion='reduce',viewport={'width':390,'height':844}) as ctx:
            run(open_page(ctx,f'http://127.0.0.1:{server.server_port}/'))
        server.shutdown()
        server.server_close()
