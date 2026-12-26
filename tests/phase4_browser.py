"""Replay synthetic attempts, planner and exams in isolated Edge profiles."""
import sys
import json
from phase2_browser import (ROOT, Static, open_page, sync_playwright, threading, partial,
                            ThreadingHTTPServer, tempfile, Path, SEED)

def run(before):
    root = ROOT/'build_temp/phase4/before' if before else ROOT
    out = ROOT/'docs/七阶段优化规划/第四阶段验收证据'
    out.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        server = ThreadingHTTPServer(('127.0.0.1',0),partial(Static,directory=root))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        with pw.chromium.launch_persistent_context(Path(tmp)/'profile',channel='msedge',
                headless=True,reduced_motion='reduce',viewport={'width':390,'height':844}) as ctx:
            p=open_page(ctx,f'http://127.0.0.1:{server.server_port}/')
            errors=[]
            p.on('pageerror', lambda e: errors.append(str(e)))
            p.evaluate(SEED)
            p.reload()
            p.wait_for_function("window.app && app.currentBankId==='a' && !window.__SHELL_BOOTSTRAPPING")
            p.evaluate('AbyssUI.closeHome()')
            p.wait_for_timeout(650)
            report=p.evaluate("""() => {
              app.autoNextCorrect=false; app.jumpToScopeIndex(0);
              app.handleOptionClick('A');
              const reps=()=>app.getFsrsCard('q0')?.reps;
              const first=reps();
              for(let i=0;i<3;i++)app.setQuestionConfidence('q0','fuzzy');
              const goal=app.studyCandidates(app.getCurrentBank(),app.getTodayDateString(),15);
              return {first,after:reps(),count:goal.questionIds.length,unique:new Set(goal.questionIds).size};
            }""")
            print(report)
            if not before:
                assert report['after']==report['first']==1
                verify(p,out,report)
            assert not errors, errors
            (out/('before.json' if before else 'after.json')).write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding='utf8')
        server.shutdown()
        server.server_close()


def verify(p,out,report):
    def open_settings():
        p.locator('#abyss-home-open-btn').click()
        p.locator('#abyss-tab-today').click()
        p.locator('#abyss-mine-settings').click()
        p.locator('#settings-drawer-overlay.open').wait_for()

    def return_to_practice():
        p.locator('#close-settings-drawer-btn').click()
        assert p.locator('#abyss-tab-today').get_attribute('aria-selected') == 'true'
        p.locator('#abyss-shell-resume-btn').click()

    def check(js):
        result=p.evaluate("() => {"+js+"}")
        assert result, js
        return result

    check("""app.setPracticeAnalysisMode('always');
      app.jumpToScopeIndex(1);app.handleOptionClick('A');app.handleOptionClick('C');
      app.submitMultipleChoice();app.submitMultipleChoice();
      for(let i=0;i<3;i++)app.setQuestionConfidence('q1','fuzzy');
      const data=JSON.parse(JSON.stringify(app.buildBackupPayload()));
      for(let i=0;i<2;i++)app.applyBackupPayload(data,{mode:'merge',silent:true});
      return ['q0','q1'].every(id=>app.getFsrsCard(id).reps===1 && app.learningState(id).list.length===1)
        && !app.learningState('q0','b').list.length""")
    check("""app.startStudyRound('乱序再测', app.getCurrentBank().questions.slice(0,2), {shuffle:true});
      return true""")
    check("""const q=app.getCurrentQuestion();
      return app.isQuestionRecordHidden(q.id) && app.getQuestionDisplayView(q).shuffled""")
    p.locator('#study-round button',has_text='结束专项').click()
    check("""app.jumpToScopeIndex(3);
      for(let n=0;n<3;n++){if(n)app.redoCurrentQuestion(); app.handleOptionClick('B');}
      return app.learningState('q3').list.length===3 && !document.querySelector('#study-feedback, #study-open')""")
    assert not p.locator('#settings-btn').is_visible()
    assert not p.locator('#global-search-btn').is_visible()
    assert not p.locator('#abyss-cmdk-trigger').is_visible()
    open_settings()
    p.get_by_role('button', name='学习轨迹', exact=True).click()
    p.locator('#settings-study-history').click()
    assert p.locator('#study-content').inner_text().count('原选项 B')==3
    p.wait_for_timeout(250)
    p.screenshot(path=out/'review.png')
    p.locator('#study-modal [data-dismiss]').click()
    p.get_by_role('button', name='刷题工具', exact=True).click()
    tool_choices=p.locator('#practice-tool-choices')
    tool_choices.get_by_role('checkbox',name='刷题操作',exact=True).uncheck()
    tool_choices.get_by_role('checkbox',name='打字笔记',exact=True).uncheck()
    return_to_practice()
    p.locator('#question-more-btn').click()
    assert p.locator('#question-search-btn').is_visible()
    assert p.locator('#ur-auto-next-btn').is_hidden() and p.locator('#question-note-btn').is_hidden()
    p.locator('#question-more-btn').click()
    open_settings()
    p.locator('#practice-tools-clear').click()
    return_to_practice()
    assert p.locator('#question-more-btn').is_hidden()
    open_settings()
    p.locator('#practice-tools-reset').click()
    return_to_practice()
    assert p.locator('#question-more-btn').is_visible()
    check("""const q=app.getCurrentBank().questions[3];
      app.startStudyRound('回忆再答',[q],{recall:true});return true""")
    check("""app.handleOptionClick('A');return app._recallHidden && !app.getCurrentBankAnswers().q3.isCorrect""")
    p.locator('#study-reveal').click()
    check("""app.handleOptionClick('C');app.finishStudyRound(app._studyRound);return true""")
    p.locator('#study-content button',has_text='穿插').click()
    check("""app.jumpToScopeIndex(2);app.handleOptionClick('A');
      return app.learningState('q3').list.at(-1).mode==='repeat' && app.learningState('q3').status==='待验证'""")
    report['verification']=check("""app.setFilter('all',{fresh:true});
      const q=app.getCurrentBank().questions[4], now=Date.now;
      const stamp=Date.parse('2026-12-10T23:59:00+08:00'), states=[];
      try{
        for(const [offset,ok,hint] of [[-60000,false],[0,true],[120000,true],[86400000,true,true],[88000000,true],[89000000,false]]){
          Date.now=()=>stamp+offset;
          app.recordStudyAttempt(q,ok?'A':'B',ok,'practice',{hint});
          states.push(app.learningState(q.id).status);
        }
      } finally {Date.now=now}
      return states""")
    assert report['verification']==['需要复习','待验证','待验证','借助提示答对','已验证','需要复习'],report
    check("""const legacy={banks:{b:{answers:{q3:{selected:'A',answered:true,isCorrect:false}},
      wrongCauses:{q3:'concept'},wrongCounts:{q3:1}}}};
      for(const mode of ['overwrite','merge'])app.applyBackupPayload(legacy,{mode,silent:true});
      return app.userCausesMap.b.q3==='concept'&&!app.learningState('q3','b').list.length""")
    report['plan']=check("""const bank=app.getCurrentBank();
      app.applyBackupPayload({banks:{a:{}}},{mode:'overwrite',silent:true});
      for(let i=0;i<8;i++)app.userFsrsMap.a['q'+i]={lastReview:10,due:100};
      for(let i=6;i<11;i++)app.userAnswersMap.a['q'+i]={answered:true,isCorrect:false};
      for(let i=11;i<14;i++)app.userConfidenceMap.a['q'+i]='fuzzy';
      for(let i=15;i<18;i++)app.recordStudyAttempt(bank.questions[i],'A',true,'practice',{durationMs:45000});
      const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
      app.saveStudyPrefs({minutes:15,stage:'cover',date:day(10)});
      const goal=app.studyCandidates(bank,app.getTodayDateString(),15);
      if(new Set(goal.questionIds).size!==16 || !goal.reasons.q6.includes('wrong'))return false;
      const tally={total:goal.questionIds.length};
      for(const id of goal.questionIds){const r=goal.reasons[id][0];tally[r]=(tally[r]||0)+1;}
      return tally""")
    assert [report['plan'][k] for k in ('total','due','wrong','fuzzy','fresh')]==[16,8,3,3,2],report
    check("""return app.saveStudyPrefs({minutes:15})""")
    check("""AbyssUI.closeHome();
      const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
      app.examPlanConfig.examDate=day(40);
      app.learningBook('b').prefs={date:day(3),updatedAt:Date.now()};
      app.saveLearningBook('b');
      if(app.computeBankFsrsPlan('a').examDate!==day(10) ||
         app.computeBankFsrsPlan('b').examDate!==day(3))return false;
      app.saveStudyPrefs({date:''});
      return app.computeBankFsrsPlan('a').examDate===day(40)""")
    report['recovery']=check("""const bank=app.getCurrentBank();
      const q=bank.questions[18];
      const item=app.recordStudyAttempt(q,'B',false,'practice',{durationMs:20000});
      const card=app.getFsrsCard(q.id);
      delete app.userFsrsMap.a[q.id];
      app.recoverStudyCards('a');
      app.recoverStudyCards('a');
      const restored=app.getFsrsCard(q.id);
      if(card.reps!==restored.reps||card.due!==restored.due)return false;
      app.jumpToScopeIndex(19);
      app.handleOptionClick('B');
      const previous=JSON.parse(JSON.stringify(app.buildBackupPayload()));
      if(!previous.banks.a.answers.q19?.answered)return false;
      app.clearQuestionWrongRecord('q19');
      app.applyBackupPayload(previous,{mode:'merge',silent:true});
      if(app.learningState('q19').list.length || app.getQuestionWrongCount('q19') || app.getCurrentBankAnswers().q19)return false;
      return {reps:restored.reps,matched:restored.due===card.due,deleted:!app.learningState('q19').list.length}""")
    check("""app.jumpToScopeIndex(13);app.toggleReciteMode(true);
      app.setQuestionConfidence('q13','fuzzy');app.setQuestionConfidence('q13','fuzzy');
      app.toggleReciteMode(false);
      return app.learningState('q13').list.length===1 && app.getFsrsCard('q13').reps===1""")
    exam(p,out,report,check)
    print(report)

def exam(p,out,report,check):
    check("""const b=app.getCurrentBank();
      b.chapters=['甲','乙','丙'].map((title,i)=>({id:'c'+i,title:title+'章'}));
      b.questions.forEach((q,i)=>q.chapterId='c'+(i<50?0:i<92?1:2));
      app.examConfig={scope:'bank',count:50,durationMin:30};
      app.optionShuffle=true;app.openExamSetup();
      document.querySelector('#paper-settings').open=true;
      return true""")
    p.locator('#paper-mode').select_option('ratio')
    for i,value in enumerate(['50','30','20']):
        p.locator('#paper-rows input').nth(i).fill(value)
    report['quotas']=check("""app.startExam();
      const r=app.composePaper(app.getCurrentBank().questions);
      return !app.examSession && r.error && r.quotas.map(c=>[c.count,c.available])""")
    assert [row[0] for row in report['quotas']]==[25,15,10] and report['quotas'][2][1]==8
    p.locator('#paper-preview').scroll_into_view_if_needed()
    p.evaluate("app.dom.appToast.classList.remove('show')")
    p.screenshot(path=out/'quota.png')
    check("""const b=app.getCurrentBank();
      for(let i=90;i<92;i++)b.questions[i].chapterId='c2';
      app.previewPaper();app.startExam();
      const s=app.examSession;
      if(!s||s.questions.length!==50||s.questions.some(q=>!q.options.length))return false;
      const n=s.questions.findIndex(q=>q.type==='multiple');
      app.examNavigate(n);app.handleExamOptionClick('A');app.handleExamOptionClick('C');
      window.qid=s.questions[n].id;window.order=s.paper.orders[qid];window.stamp=s.startStamp;
      return true""")
    p.locator('#paper-mark').click()
    check("""const s=app.examSession;
      app.examNavigate(s.questions.findIndex(q=>q.type==='single')-s.currentIndex);
      app.handleExamOptionClick('A');app.handleExamOptionClick('B');
      app.saveExamDraft(true);app.stopExamTimer();app.examSession=null;
      app.getCurrentBank().questions.find(q=>q.id===qid).answer='B';
      app.optionShuffle=false;
      app.resumeExamFromDraft();
      const r=app.examSession;
      const q=r.questions.find(q=>q.id===qid);
      app.openExamSheet();
      return r.paper.marks.includes(qid)&&r.startStamp===stamp&&app.isExamAnswerCorrect(q)
        &&app.getQuestionDisplayView(q,{mode:'exam'}).options.map(o=>o.origKey).join('')===order
        &&app.examChecks(r)[2].length===1""")
    p.evaluate("app.dom.appToast.classList.remove('show')")
    p.screenshot(path=out/'check.png')
    report['exam']=check("""app.closeExamSheet();
      const s=app.examSession;
      s.startStamp=Date.now()-s.durationSec*1000-1;
      app.syncExamTimerNow();app.submitExam(true);
      const result=document.querySelector('#paper-results');
      result.querySelector('details').open=true;
      if(app.getExamHistory().length!==1||!result.innerText.includes('对改错 1'))return false;
      return s.result""")
    assert report['exam']['correct']==1 and report['exam']['wrong']==1
    p.set_viewport_size({'width':1100,'height':940})
    p.evaluate("app.dom.appToast.classList.remove('show')")
    p.screenshot(path=out/'result.png')
    check("""app.exitExam();
      const payload=JSON.parse(JSON.stringify(app.buildBackupPayload()));
      for(const mode of ['overwrite','merge','merge'])app.applyBackupPayload(payload,{mode,silent:true});
      const rec=app.getExamHistory()[0], n=app.learningState(qid).list.length;
      app.openExamRecord(rec.id,'result');
      return app.getExamHistory().length===1 && rec.paper.marks.includes(qid) &&
         app.learningState(qid).list.length===n && n>=1 && app.examSession.result.correct===1""")

    report['repeatedPapers']=check("""app.exitExam();
      if(app.splitQuota(7,[1,1,1]).join()!=='3,2,2')return false;
      const b=app.getCurrentBank();
      app.openExamSetup();
      document.querySelector('#paper-mode').value='fixed';
      app._paperValues=new Map([['c0',2],['c1',3],['c2',1]]);
      const fixed=app.composePaper(b.questions);
      if(fixed.questions.length!==6 || new Set(fixed.questions).size!==6)return false;
      document.querySelector('#paper-mode').value='random';
      app.examConfig.count=5;
      const overlaps=[];
      for(let i=0;i<5;i++){
        app.startExam();
        const s=app.examSession;
        if(s.paper.estimatedAt>Date.now() || s.questions.length!==5)return false;
        overlaps.push(s.paper.overlap);
        const n=s.questions.findIndex(q=>q.type==='single');
        if(n>=0){app.examNavigate(n);app.handleExamOptionClick('B');app.handleExamOptionClick('A');}
        app.submitExam(false);
        if(n>=0&&!document.querySelector('#paper-results').textContent.includes('错改对 1'))return false;
        if(i===4 && !document.querySelector('#paper-results').textContent.includes('实际与估分相差'))return false;
        app.exitExam();
      }
      if(overlaps.some(n=>n!==0))return false;
      const first=app.getExamHistory().at(-1).questionIds[0];
      app.getCurrentBankWrongCounts()[first]=2;
      document.querySelector('#paper-keep').checked=true;
      if(!app.composePaper(b.questions).questions.some(q=>q.id===first))return false;
      return {overlaps,fixed:fixed.quotas.map(row=>row.count),sampleCount:app.getExamHistory().length-1}""")
    check("""const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
      return app.planStage('a',day(0),{date:day(1)})==='short' &&
        app.planStage('a',day(0),{date:day(6)})==='weak' &&
        app.planStage('a',day(0),{date:day(10)})==='cover'""")

if __name__=='__main__':
    run('--baseline' in sys.argv)
