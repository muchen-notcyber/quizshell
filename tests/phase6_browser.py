"""Phase 6. Disposable Edge origin, generated bilingual banks and deterministic AI and speech doubles."""
import base64
import hashlib
import json
from phase2_browser import ROOT, Static, open_page, sync_playwright, threading, partial, ThreadingHTTPServer, tempfile, Path

OUT=ROOT/'build_temp/phase6'
E=ROOT/'docs/七阶段优化规划/第六阶段验收证据'


def samples(p):
    data=p.evaluate("""()=>{
      const c=document.createElement('canvas');c.width=600;c.height=260;
      const g=c.getContext('2d');
      g.fillStyle='#f3fafb';g.fillRect(0,0,600,260);
      g.fillStyle='#15575f';g.fillRect(80,108,440,24);
      for(const [i,label] of ['Tank','Pump','Filter'].entries()){
        g.fillStyle=['#286785','#04766a','#986518'][i];
        g.beginPath();g.roundRect(26+i*200,55,148,130,22);g.fill();
        g.fillStyle='white';g.font='bold 27px Arial';g.textAlign='center';g.fillText(label,i*200+100,130);
        g.fillStyle='#15575f';g.fillText(i+1,i*200+100,228);
      }
      return c.toDataURL();
    }""")
    image=base64.b64decode(data.split(',')[1])
    (E/'circuit.png').write_bytes(image)
    regions=[dict(name=name,aliases=[alias],box=[i/3,.18,.35 if i<2 else .33,.56],mask=[i/3+.045,.34,.24,.24])
             for i,(name,alias) in enumerate([('Tank','水箱'),('Pump','泵'),('Filter','滤器')])]
    diagram=dict(image='circuit.png',sha256=hashlib.sha256(image).hexdigest(),version='d1',width=600,height=260,angle=0,
                 alt='教学示意图，三个顺次相连的部件，编号 1 至 3。',target='Pump',regions=regions,
                 paths=[['Tank','Pump','Filter'],['Filter','Pump','Tank']])
    (E/'regions.json').write_text(json.dumps(diagram,ensure_ascii=False,indent=2),encoding='utf8')
    def bank(name,r=1):
        qs=[]
        meta={}
        for i in range(20):
            qid='q'+str(i)
            stem=f'Run {i+1}. The pump runs at 1200 rpm. Which part is NOT ____?'
            if i==0: stem+='（答案为 B）'
            if i==2: stem+=' <img src="'+data+'">'
            a='A' if r==2 and i==0 else 'B'
            q=dict(id=qid,chapterTitle='观察',question=stem,type='single',options=['Tank','Pump','Filter','Motor'],
                   optionTranslations=dict(A='水箱',B='泵',D='电机'),translation='转速为 1200 转每分。哪一项不是【输送部件】？',
                   answer=a,analysis='合成题库判分说明 '+a,vocabList=[dict(word='pump',meaning='泵' if i!=1 else '泵送')])
            if i==0:q['options'][1]+='（正确答案）'
            if i==2:q['diagram']=diagram
            qs.append(q)
            meta[qid]=dict(source=dict(document='合成练习册',number=str(i+1)),tags=['设备'],sourceAnswer=['B'],
                           gradingAnswer=[a],reviewStatus='corrected' if a=='A' else 'pending' if i==1 else 'verified',
                           reason='演练修订' if a=='A' else '原图待核' if i==1 else '')
        return dict(name='教学回放 '+name,stableBankId=name,revision='r'+str(r),baseRevision='r1' if r==2 else '',
                    questions=qs,questionMeta=meta)
    banks=[bank('lesson-a'),bank('lesson-b'),bank('lesson-a',2)]
    (E/'bilingual.json').write_text(json.dumps(banks[0],ensure_ascii=False,indent=2),encoding='utf8')
    return banks


def run(p):
    p.set_default_timeout(6500)
    errors=[]
    p.on('pageerror',lambda e:(errors.append(str(e)),print('JS error',e)))
    report={}
    banks=samples(p)
    def check(code):
        val=p.evaluate('async()=>{'+code+'}')
        assert val,code
        return val
    def init():
        p.evaluate("""banks=>{
          AbyssUI.closeHome();app.autoNextCorrect=false;app.optionShuffle=true;
          window.installLesson=async i=>{
            const bytes=new TextEncoder().encode(JSON.stringify(banks[i]));
            const b=await ShellImporter.importAndApply(bytes,'lesson.json',null,{confirmRevision:()=>true});
            if(!b) throw ShellImporter.getLastError()||Error('import');
            return b;
          };
          window.closeStudy=()=>document.querySelector('#study-modal').classList.remove('open');
          window.node=id=>document.getElementById(id);
          window.go=i=>{app.jumpToScopeIndex(i);app.clearAutoAdvanceTimers();};
          window.order=()=>{app._practiceOptionOrderCache=new Map([[app.currentBankId+'_'+app.getCurrentQuestion().id,['C','A','D','B']]]);app.renderCurrentQuestion();};
          window.mode=m=>{
            app.openPracticePreferences();
            const s=node('assist-language');
            const replay=m==='listen' && s.value===m;
            s.value=m;
            node('assist-apply').click();
            if (replay) node('lesson-bar').querySelector('button')?.click();
          };
        }""",banks)
    def reload():
        p.reload()
        p.wait_for_function("window.app && app.currentBankId==='rev_lesson-a' && !window.__SHELL_BOOTSTRAPPING")
        init()
        p.wait_for_timeout(380)
    init()
    check("""await installLesson(1);const b=await installLesson(0);localStorage.setItem('quiz_active_bank_id',b.id);
        return b.id==='rev_lesson-a' && b.questions.length===20""")
    reload()
    check("""go(0);order();app.toggleReciteMode(true);app.toggleReciteMode(false);order();
      return !node('question-title').textContent.includes('答案') && !app.dom.stemTransText.textContent &&
        !/[泵答]/.test(node('options-list').textContent) && !app.dom.correctAnswerText.textContent &&
        node('options-list').lastElementChild.dataset.key==='B'""")
    gloss=p.locator('#options-list .option-item[data-key=B] .lesson-gloss')
    gloss.scroll_into_view_if_needed()
    gloss.hover()
    p.mouse.down()
    assert gloss.inner_text()=='泵'
    p.mouse.up()
    check("""mode('parallel');return !node('lesson-bar').innerText.includes('输送部件') && node('lesson-bar').innerText.includes('______')""")
    report['6-01']=check("""const map=Array.from(node('options-list').children,r=>[r.querySelector('.option-key').textContent,r.dataset.key,r.querySelector('.lesson-gloss').innerText]);
      return map[0][2]==='暂无译文' && map[3].join('')==='DB泵' && map""")
    p.evaluate("app.dom.appToast.classList.remove('show')")
    p.wait_for_timeout(280)
    p.screenshot(path=E/'reading.png')
    check("""app.handleOptionClick('B');return app.learningBook().history.q0[0].lesson.translated &&
        app.getCurrentBankAnswers().q0.isCorrect && app.learningBook().history.q0[0].order==='CADB'""")
    report['6-06']=check("""for(let i=1;i<20;i++){
      go(i);if(i===7)mode('solo');
      app.handleOptionClick([1,2,8,9,10].includes(i)?'A':'B');
    }
    const before=app.lessonStats();app.flushAllPendingSaves();await ShellUserStore.flush();
    window.saved=JSON.parse(JSON.stringify(app.buildBackupPayload()));
    const old=structuredClone(saved);delete old.banks[app.currentBankId].learning;
    delete old.lessonArchive;app.applyBackupPayload(old,{silent:true});
    const legacy=app.lessonStats();
    app.applyBackupPayload(saved,{silent:true});
    app.applyBackupPayload(saved,{mode:'merge',silent:true});
    app.applyBackupPayload(saved,{mode:'merge',silent:true});
    const after=app.lessonStats();
    return {before,legacy,after,count:Object.values(app.learningBook().history).flat().length}""")
    print(report,flush=True)
    stats=report['6-06']
    assert stats['before']==stats['after'] and '独立 9/12，借助译文 6/8' in stats['before'] and '未知 20' in stats['legacy'] and stats['count']==20
    check("""go(0);app.addWordToVocab('pump','泵','q0');app.addWordToVocab('pump','泵送','q1');
      app.openVocabModal();app.switchVocabTab('list');return true""")
    p.locator('.word-sources').first.click()
    report['word']=check("""const b=node('study-content');return b.querySelectorAll('p')[1].innerText.includes('曾答错') && app.userVocabList[0].contexts""")
    assert len(report['word'])==2
    check("""closeStudy();go(2);return app.getCurrentQuestion().diagram.version==='d1'""")
    p.wait_for_function("app.dom.questionTitle.querySelector('img').naturalWidth===600")
    check("""app.pinQuestionImage([{src:app.dom.questionTitle.querySelector('img').src}],0,{qKey:app.currentBankId+'_q2'});
      app.setPinnedImageScale(2);document.body.dataset.platform='tablet';return true""")
    p.set_viewport_size(dict(width=1024,height=768))
    p.wait_for_timeout(350)
    report['pin']=check("""return {scale:app._pinnedImgState.scale,width:node('pinned-image-dock').getBoundingClientRect().width}""")
    assert report['pin']['width']<700 and report['pin']['scale']==2
    check("""app.unpinQuestionImage();await app.openDiagram(app.getCurrentQuestion());return !!document.querySelector('.diagram-layer')""")
    def hit(x=.5,y=.5,pen=False):
        b=p.locator('.diagram-layer').bounding_box()
        a,bottom=b['x']+x*b['width'],b['y']+y*b['height']
        if pen:
            p.locator('.diagram-stage').evaluate("""(el,[x,y])=>{for(const type of ['pointerdown','pointermove','pointerup'])
              el.dispatchEvent(new PointerEvent(type,{pointerId:8,isPrimary:true,pointerType:'pen',clientX:x,clientY:y}));}""",[a,bottom])
        else:
            p.mouse.click(a,bottom)
        return p.locator('#study-content p').last.inner_text()
    assert '命中' in hit()
    assert '重叠' in hit(.34)
    button=lambda label:p.locator('#study-content button',has_text=label).first.click()
    button('旋转')
    button('放大')
    assert '命中' in hit()
    p.set_viewport_size(dict(width=390,height=844))
    p.wait_for_timeout(300)
    p.locator('.diagram-stage').scroll_into_view_if_needed()
    assert '命中' in hit()
    assert '命中' in hit(.1,.1,True)
    p.evaluate("app.dom.appToast.classList.remove('show')")
    p.wait_for_timeout(280)
    p.screenshot(path=E/'diagram.png')
    button('复位')
    button('开始或重练')
    hit(.16);hit(.83);button('检查流程')
    assert '第 2 步' in p.locator('#study-content p').last.inner_text()
    report['6-03']=check("""const q=app.getCurrentQuestion(),d=q.diagram;
      if(app.validDiagram(d,'0'.repeat(64),{naturalWidth:600,naturalHeight:260}))return false;
      closeStudy();const img=app.dom.questionTitle.querySelector('img');img.onerror();img.onerror();
      const btn=img.parentElement.querySelector('.missing-source');return btn && {hash:d.sha256,missing:btn.textContent,rotated:true,overlap:true,penIgnored:true,firstWrong:2}""")
    print('diagram passed',flush=True)
    # Fixed responses only. The configured endpoint is never contacted.
    check("""go(0);order();window.calls=[];
      Object.assign(AIAssistant.cfg,{enabled:true,model:'fixture',apiKey:'test-only',baseUrl:'https://invalid.invalid/',dailyLimit:100});
      window.answerStub=async(cfg,messages)=>{
        calls.push(messages);
        return JSON.stringify({summary:'仅凭编号无法确定部件。题库依据是名称。',correctReason:'核对部件用途。',answerConflict:true});
      };
      AIClient.chat=async()=>{throw Error('模拟超时')};
      let timeout=false;
      try{await AIAssistant.explain('standard',{force:true});}catch(e){timeout=e.message==='模拟超时';}
      AIClient.chat=()=>new Promise(resolve=>window.releaseAnswer=resolve);
      const task=AIAssistant.explain('standard',{force:true}).catch(e=>e.name);
      go(1);releaseAnswer('{"summary":"迟到的旧结果"}');
      return timeout && (await task)==='AbortError' && !node('ai-body').textContent.includes('迟到')""")
    check("""order();AIClient.chat=answerStub;AIAssistant.onEntryClick();return node('confirm-btn-ok').isConnected""")
    p.locator('#confirm-btn-ok').click()
    p.wait_for_selector('.lesson-compare')
    check("""const t=node('ai-body').textContent;return t.includes('待核') && t.includes('原图待核') &&
      t.includes('展开完整推导') && t.includes('AI 推断') && t.includes('水箱')===false""")
    p.evaluate("app.dom.appToast.classList.remove('show')")
    p.wait_for_timeout(280)
    p.screenshot(path=E/'contrast.png')
    p.evaluate("""()=>{AIClient.chat=async(cfg,msg)=>{window.why=msg;return '还需要核对哪个条件？';};}""")
    p.locator('.lesson-reason input').fill('我只核对了编号')
    p.locator('.lesson-reason button').click()
    p.wait_for_function("document.querySelector('.ai-followup-body')?.innerText.includes('哪个条件')")
    report['reason']=check("""return JSON.stringify(why).includes('只针对缺失条件') && document.querySelector('.ai-followup-body').innerText""")
    check("""const before=app.learningBook().history.q1.length;
      const ctx=AIContext.build();
      AIClient.chat=async()=>JSON.stringify({stem:AIPrompts.stripHtml(ctx.stem).replace('1200','1500'),before:'1200',after:'1500',options:ctx.options.map(o=>({...o,text:AIPrompts.stripHtml(o.text)})),answer:'A'});
      const v=await AIAssistant.generateVariant({ctx});
      AIClient.chat=async()=>JSON.stringify({stem:'换了多个条件',before:'1200',after:'1500',options:ctx.options.map(o=>({...o,text:AIPrompts.stripHtml(o.text)})),answer:'A'});
      let bad=false;try{await AIAssistant.generateVariant({ctx});}catch(e){bad=e.message.includes('单条件');}
      AIClient.chat=answerStub;
      return v.changed==='1200 → 1500' && bad && app.learningBook().history.q1.length===before""")
    check("""AIUI.closePanel();go(0);order();app.saveNoteFromInline('q0','手写内容：检查泵送条件。');
      AIAssistant.onEntryClick();return true""")
    p.locator('#confirm-btn-ok').click()
    p.locator('#ai-quick-save-note-btn').click()
    p.wait_for_selector('#ai-note-picker-modal.open')
    check("""return node('ai-note-picker-modal').innerText.includes('合成练习册') && node('ai-note-picker-modal').innerText.includes('r1')""")
    p.evaluate("app.dom.appToast.classList.remove('show')")
    p.wait_for_timeout(280)
    p.screenshot(path=E/'preview.png')
    p.locator('#ai-note-picker-save-btn').click()
    report['6-04']=check("""const ctx=AIContext.build(),k=AICache.key(ctx,'standard');
      const t=node('ai-note-picker-textarea').value;
      const duplicate=AIUI.commitNoteToApp(t,{ctx});
      const memo=app.getQuestionNote('q0').text;
      if(duplicate||!memo.includes('手写内容')||app.learningBook().materials.filter(m=>m.kind==='ai').length!==1)return false;
      AIUI.closePanel();
      const hit=await AIAssistant.explain('standard');
      const oldKey=AICache.key({...ctx,hintLevel:3},'standard');
      const different=oldKey!==k && k!==AICache.key({...ctx,sourceRecord:{...ctx.sourceRecord,stamp:'changed'}},'standard');
      await app.switchBank('rev_lesson-b');go(0);order();
      const other=AIContext.build();
      const empty=!await AICache.get(AICache.key({...ctx,bankId:other.bankId},'standard'));
      return hit.fromCache && different && empty && !app.getQuestionNote('q0') &&
        {timeout:true,lateCancelled:true,bankMiss:empty,hintAndImageMiss:different,cacheHit:true,duplicateRejected:!duplicate}""")
    print('AI passed',flush=True)
    check("""window.spoken=[];window.cancelled=0;
      speechSynthesis.speak=u=>{spoken.push(u.text);window.lastSpeech=u;};
      speechSynthesis.cancel=()=>cancelled++;
      mode('listen');return app.dom.questionTitle.hidden && spoken.length && !spoken[0].includes('答案')""")
    button_l=lambda text:p.locator('#lesson-bar button',has_text=text).first.click()
    button_l('数字听写')
    check("""return spoken.at(-1)==='1200 rpm'""")
    p.locator('#study-content input').first.fill('1200')
    p.locator('#study-content input').last.fill('r/min')
    button('核对')
    check("""closeStudy();node('lesson-bar').querySelectorAll('button').forEach(b=>{if(b.textContent==='只看选项')b.click();});
      app.handleOptionClick('B');const a=app.learningBook().history.q0[0];
      return a.lesson.plays>=2 && !a.lesson.read && a.lesson.dictation.unitOK && a.lesson.dictation.numberOK && a.assistance==='hint'""")
    report['dictation']=check("""const a=app.learningBook().history.q0[0];return {spoken:spoken.at(-1),...a.lesson.dictation}""")
    check("""go(5);mode('listen');return app.dom.questionTitle.hidden""")
    p.locator('[aria-label="听力自评"]').select_option('no')
    button_l('看原文')
    p.locator('[aria-label="阅读自评"]').select_option('yes')
    check("""app.handleOptionClick('B');const l=app.learningBook().history.q5[0].lesson;
      return l.read && l.heard==='no' && l.understood==='yes'""")
    report['6-02']=check("""go(1);app.playLesson(app.getCurrentQuestion());const t=app.speechToken;go(2);
      if(app.speaking || t===app.speechToken)return false;
      app.playLesson(app.getCurrentQuestion());app.openImageLightbox(app.dom.questionTitle.querySelector('img').src,'图');
      if(app.speaking)return false;app.closeImageLightbox();app.playLesson(app.getCurrentQuestion());
      await app.switchBank('rev_lesson-a');if(app.speaking)return false;
      await app.switchBank('rev_lesson-b');go(3);order();app.playLesson(app.getCurrentQuestion(),null,true);
      const sequence=spoken.slice(-4);
      app.stopSpeaking();app.playLesson(app.getCurrentQuestion());lastSpeech.onerror();
      if(app.dom.questionTitle.hidden || app._listenCovered)return false;
      mode('solo');app.handleOptionClick('B');
      return app.getCurrentBankAnswers().q3.isCorrect && {sequence,cancelled,afterFailure:'可手动答题',bank:app.currentBankId}""")
    assert 'Pump' in report['6-02']['sequence'][-1]
    check("""go(6);app.renderTextTransCard('pump');
      const t=app.dom.textSelectTransCard.textContent;go(7);go(6);app.handleOptionClick('B');
      const a=app.learningBook().history.q6[0];return t.includes('题库专业义') && a.lesson.word && a.assistance==='hint'""")
    check("""go(4);
      if ([...node('lesson-bar').querySelectorAll('button')].some(b=>b.textContent.startsWith('提示'))) return false;
      app.handleOptionClick('A');
      return app.learningBook().history.q4[0].assistance==='none'""")
    # 填空卡、考点摘记、批量解析与课程包导入导出已随学习助手面板下线；这里只保留后续流程依赖的切库
    check("""await app.switchBank('rev_lesson-a');go(0);return true""")
    check("""app.flushAllPendingSaves();await ShellUserStore.flush();
      const data=structuredClone(app.buildBackupPayload());
      const before=app.learningBook().materials.length;
      app.learningBook().materials=[];app.userVocabList=[];
      app.applyBackupPayload(data,{silent:true});app.applyBackupPayload(data,{silent:true,mode:'merge'});
      return before>0 && app.learningBook().materials.length===before && app.userVocabList[0].contexts.length===2""")
    prompts=check("""return calls""")
    assert '手写内容' not in json.dumps(prompts,ensure_ascii=False)
    (E/'templates.json').write_text(json.dumps(prompts[:2],ensure_ascii=False,indent=2),encoding='utf8')
    print('materials passed',flush=True)
    check("""go(0);app.flushAllPendingSaves();app.saveLastState();await ShellUserStore.flush();await navigator.serviceWorker.ready;
      return app.learningBook().materials.some(m=>m.kind==='ai')""")
    p.context.set_offline(True)
    reload()
    report['offline']=check("""go(0);const d=document.querySelector('.lesson-source[open]');
      if(!d || !d.innerText.includes('AI 推断'))return false;
      AIAssistant.cfg.enabled=true;AIAssistant.cfg.apiKey='fake';AIAssistant.cfg.baseUrl='https://invalid.invalid';AIAssistant.cfg.model='fixture';
      AIClient.chat=()=>{throw Error('意外联网')};
      try {await AIAssistant.explain('standard',{force:true});} catch(e){
        return e.message.includes('离线') && {online:navigator.onLine,message:e.message,local:d.textContent,stats:app.lessonStats()};
      }""")
    p.context.set_offline(False)
    report['6-05']=check("""const old=app.getQuestionNote('q0').text;
      const b=await installLesson(2);go(0);
      const warning=node('revision-badge').textContent;
      app.handleOptionClick('A');
      const status=[...document.querySelectorAll('.lesson-source')].map(el=>el.textContent).join('\\n');
      app.saveNoteFromInline('q0',old+'\\n个人复核');
      const preserved=app.getQuestionNote('q0').text.includes('个人复核') && app.getQuestionNote('q0').text.includes('手写内容');
      return {revision:b.revision,warning,status,preserved}""")
    r=report['6-05']
    print(r,flush=True)
    assert r['revision']=='r2' and '可能过期' in r['status'] and r['preserved']
    check("""if(!node('revision-badge').textContent.includes('可能过期'))return false;
      return app.getCurrentBankAnswers().q0.isCorrect && app.learningBook().history.q0[0].isCorrect""")
    check("""await app.switchBank('rev_lesson-b');app.saveNoteFromInline('q0','离库笔记');app.addWordToVocab('pump','泵','q0');
      await app.switchBank('rev_lesson-a');await ShellImporter.deleteBank('rev_lesson-b');
      const archive=app.readLessonArchive();
      return archive.some(m=>m.text==='离库笔记') && archive.some(m=>m.text.includes('pump'))""")
    report['archive']=check("""const data=structuredClone(app.buildBackupPayload());
      const n=data.lessonArchive.length;
      app.applyBackupPayload({...data,lessonArchive:[]},{silent:true});
      if(app.readLessonArchive().length)return false;
      app.applyBackupPayload(data,{silent:true});app.applyBackupPayload(data,{silent:true,mode:'merge'});
      return app.readLessonArchive().length===n && app.readLessonArchive().some(m=>m.text==='离库笔记') && {saved:n,restored:app.readLessonArchive().length}""")
    report['exam']=check("""app.examConfig={scope:'bank',count:10,durationMin:30};
      app.openExamSetup();app.previewPaper();app.startExam();const s=app.examSession;
      if(s?.view!=='running')return false;
      app.handleExamOptionClick('A');app.renderTextTransCard('pump');
      const blocked=AIContext.build().blocked;
      return blocked==='exam' && !app.dom.examStemTransText.textContent && !app.dom.examAnalysisInner.textContent &&
        !app.dom.examOptionsList.querySelector('.option-translation,.lesson-gloss,.correct') &&
        {type:'全真模考',blocked,translation:false,analysis:false}""")
    assert not errors,errors
    (E/'result.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
    print('PASS 6-01..6-06')

if __name__=='__main__':
    E.mkdir(exist_ok=True,parents=True)
    OUT.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
        server=ThreadingHTTPServer(('127.0.0.1',0),partial(Static,directory=ROOT))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        with pw.chromium.launch_persistent_context(Path(tmp)/'profile',channel='msedge',headless=True,
                reduced_motion='reduce',viewport={'width':390,'height':844}) as ctx:
            page=open_page(ctx,f'http://127.0.0.1:{server.server_port}/')
            try:
                run(page)
            except Exception:
                page.screenshot(path=OUT/'failure.png')
                raise
        server.shutdown()
        server.server_close()
