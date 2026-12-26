"""Exercise practice gestures and navigation on disposable banks in Edge."""
import sys
import json
from phase2_browser import (ROOT, Static, open_page, sync_playwright, threading, partial,
                            ThreadingHTTPServer, tempfile, Path, SEED)

GESTURES = """() => {
  const target=app.dom.questionTitle, out={};
  for(const [name,x,y,kind] of [
    ['horizontal',-95,4],['short',-30,0],['vertical',-85,110,'scroll'],
    ['diagonal',-95,85],['edge',96,0,'edge'],['cancel',-95,0,'cancel'],
    ['pinch',-100,0,'pinch'],['ink',-100,0,'ink'],['selection',-100,0,'select'],
    ['off',-95,0,'off']]){
    app.jumpToScopeIndex(3);
    const start=kind==='edge'?6:195;
    function fire(type,dx,dy){
      const point={clientX:start+dx,clientY:320+dy};
      const e=new Event(type,{bubbles:true,cancelable:true});
      e.touches=type==='touchend'?[]:[point]; e.changedTouches=[point];
      if(kind==='pinch'&&type==='touchmove') e.touches.push(point);
      target.dispatchEvent(e);
    }
    if(kind==='ink') document.body.classList.add('ink-active');
    if(kind==='off') app.swipeEnabled=false;
    fire('touchstart',0,0);
    if(kind==='select') getSelection().selectAllChildren(target);
    if(kind==='scroll') fire('touchmove',0,22);
    fire('touchmove',x,y); fire(kind==='cancel'?'touchcancel':'touchend',x,y);
    out[name]=app.currentIndex-3;
    app.swipeEnabled=true; document.body.classList.remove('ink-active');
    getSelection().removeAllRanges();
  }
  return out;
}"""


def run(before):
    root = ROOT/'build_temp/phase3/before' if before else ROOT
    out = ROOT/'docs/七阶段优化规划/第三阶段验收证据'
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
            p.wait_for_timeout(750)
            moves=p.evaluate(GESTURES)
            print(moves)
            (out/('before.json' if before else 'after.json')).write_text(json.dumps(moves,indent=2))
            if not before:
                assert all(v==int(k=='horizontal') for k,v in moves.items())
                verify(p,out)
            assert not errors, errors
        server.shutdown()
        server.server_close()


def verify(p,out):
    def check(js):
        v = p.evaluate('() => {'+js+'}')
        if not v:
            print(p.evaluate("()=>[app.currentBankId,app.currentChapterId,app.currentIndex,app.getCurrentQuestion()?.id,app.multiTempSelection,app._practiceTrail?.length,app.dom.multiSubmitBtn.textContent,window.letters]"))
        assert v, js

    def shot(name):
        p.evaluate('app.showToast("",1)')
        p.wait_for_timeout(320)
        p.screenshot(path=out/(name+'.png'),animations='disabled')

    p.locator('#question-more-btn').click()
    assert p.locator('#practice-exclude, #practice-browse').count() == 0
    p.locator('#practice-assist').click()
    assert p.locator('#assist-peek').count() == 0
    shot('preferences')
    p.locator('#assist-hand').select_option('left')
    p.locator('#assist-read').check()
    p.locator('#assist-apply').click()
    check("""return app._roundPrefs.read && !app.readEnglish &&
      document.querySelector('#next-btn').getBoundingClientRect().x <
      document.querySelector('#prev-btn').getBoundingClientRect().x""")
    p.evaluate("""() => {
      app.currentChapterId='chapter';app.applyScopeAndRender(true);app.jumpToScopeIndex(1); app.toggleOptionShuffle();
    }""")
    rows = '#options-list .option-item'
    def opt(k):
        return p.locator(rows+'[data-key="'+k+'"]')
    for key in 'AC':
        opt(key).locator('.option-text').click()
    check("""window.letters=[...document.querySelectorAll('#options-list .selected .option-key')].map(el=>el.innerText).join('、');
      return app.multiTempSelection.join('')==='AC' &&
        app.dom.multiSubmitBtn.textContent==='提交 '+letters""")
    p.evaluate("window.scrollTo(0,0)")
    shot('multiple')
    check("""app.saveNoteFromInline('q3','乙库的笔记',{bankId:'b',silent:true,rerender:false});
      window.order=app.currentList.map(q=>q.id).join();
      app.jumpToQuestionById('q4');
      return app._practiceTrail.length===1""")
    p.evaluate("app.visitBankQuestion('b','q3')")
    p.wait_for_function("app.currentBankId==='b' && app.getCurrentQuestion()?.id==='q3'")
    check("app.openNoteModal();return app.dom.noteTextarea.value==='乙库的笔记'")
    p.wait_for_timeout(160)
    p.keyboard.type('B')
    check("""app.handleBackAction();return !app.dom.noteModal.classList.contains('open') &&
      app.currentBankId==='b' && !app.getCurrentBankAnswers().q3""")
    p.locator('#practice-return').click()
    p.wait_for_function("app.currentBankId==='a' && app.getCurrentQuestion()?.id==='q4'")
    check("""app.handleBackAction();return app.currentChapterId==='chapter' && app.getCurrentQuestion().id==='q1' &&
      app.multiTempSelection.join('')==='AC' && app.currentList.map(q=>q.id).join()===order &&
      app.dom.multiSubmitBtn.textContent==='提交 '+letters""")
    p.locator('#multi-submit-btn').click()
    check("return app.getCurrentBankAnswers().q1.isCorrect && app.getCurrentBankAnswers().q1.selected==='AC'")
    p.locator('#dock-action-first-btn').click()
    check("""app.handleOptionClick('B');app.submitMultipleChoice();
      const r=app.getCurrentBankAnswers().q1;
      return r.firstMistap.isCorrect && !r.isCorrect && r.firstMistap.selected==='AC' && r.selected==='B'""")
    check("""const backup=JSON.parse(JSON.stringify(app.buildBackupPayload()));
      app.applyBackupPayload(backup,{mode:'overwrite'});
      const record=app.getCurrentBankAnswers().q1;
      return record.firstMistap?.selected==='AC' && record.selected==='B'""")
    check("""app.setFilter('wrong'); app.handleOptionClick('C');app.jumpToQuestionById('q2');
      app.handleBackAction();return app.filterMode==='wrong' && app.multiTempSelection.join('')==='C' &&
        app.getCurrentQuestion().id==='q1' && !app._roundPrefs""")
    check("""app.setFilter('all');app.jumpToScopeIndex(3);app.autoNextCorrect=true;
      app.setPracticeAnalysisMode('wrong');app.handleOptionClick('A');
      return document.querySelector('#practice-advance').hidden && !!document.querySelector('.is-auto-advancing')""")
    p.mouse.click(12,320)
    p.wait_for_timeout(1020)
    check("return app.currentIndex===3 && !app._practiceAdvanceTimer")
    check("app.navigate(1);app.handleOptionClick('A');app.openNoteModal();return true")
    p.wait_for_timeout(1050)
    check("app.closeNoteModal();return app.currentIndex===4")
    check("app.jumpToScopeIndex(10);app.handleOptionClick('A');return true")
    p.wait_for_timeout(1050)
    check("return app.currentIndex===11")
    check("""app.jumpToScopeIndex(5);app.handleOptionClick('A');
      app.openImageLightbox(app.dom.questionTitle.querySelector('img').src,'image');
      app.setLightboxScale(2,false); return !app._practiceAdvanceTimer""")
    for w,h in [(1024,768),(768,1024),(390,844)]:
        p.set_viewport_size(dict(width=w,height=h))
        p.wait_for_timeout(200)
        check("return app.lightboxScale===2 && app.currentIndex===5")
    check("""app.closeImageLightbox();app.redoCurrentQuestion();
      document.body.classList.add('is-tablet-edition');
      app.pinQuestionImage([{src:app.dom.questionTitle.querySelector('img').src}],0,{mode:'dock'});
      app.setPinnedImageScale(1.7,false);return true""")
    for w,h in [(1024,768),(768,1024),(1024,768)]:
        p.set_viewport_size(dict(width=w,height=h))
        p.wait_for_timeout(180)
        check("""const dock=app.dom.pinnedImageDock.getBoundingClientRect();
          const card=app.dom.cardContainer.getBoundingClientRect();
          return app._pinnedImgState.scale===1.7 && document.body.scrollWidth<=innerWidth &&
            (innerWidth<innerHeight || dock.right<=card.left) &&
            ['prev-btn','corner-prev-btn','companion-prev-btn'].filter(id=>document.getElementById(id).offsetWidth).length===1""")
    p.set_viewport_size(dict(width=390,height=844))
    check("""app.unpinQuestionImage();document.body.classList.remove('is-tablet-edition');
      app.dom.questionTitle.append(' Long question'.repeat(36));
      return !app.dom.questionTitle.hidden && !document.querySelector('#practice-peek')""")
    check("""app.autoNextCorrect=false;
      app.getCurrentQuestion().analysis='长段解析。'.repeat(160);app.handleOptionClick('C');
      app.setAnalysisCollapsed(false);window.scrollTo(0,360);
      return scrollY>0""")
    p.wait_for_timeout(250)
    check("""window.originY=scrollY;app.jumpToQuestionById('q12');app.handleBackAction();return true""")
    p.wait_for_timeout(260)
    check("return app.currentIndex===5 && !app._analysisCollapsed && Math.abs(scrollY-originY)<3 && scrollY>0")
    p.set_viewport_size(dict(width=1440,height=900))
    check("""app.jumpToScopeIndex(11);app.setDesktopLayout('split-analysis',false);
      app.handleOptionClick('A'); return true""")
    p.locator('#practice-scratch textarea').fill('草稿 123')
    p.keyboard.press('Enter')
    shot('desktop')
    for w,h in [(768,1024),(1024,768),(530,730),(1440,900)]:
        p.set_viewport_size(dict(width=w,height=h))
        p.wait_for_timeout(120)
        check("""return app.currentIndex===11 && app.multiTempSelection.join('')==='A' &&
          app._practiceScratch.value.includes('123') && document.body.scrollWidth<=innerWidth &&
          ['prev-btn','corner-prev-btn','companion-prev-btn'].filter(id=>document.getElementById(id).offsetWidth).length===1""")
    check("""document.activeElement.blur();app.jumpToBankQuestion(app.getCurrentBank().questions[13]);
      app.handleBackAction();return app._practiceScratch.value.includes('123') && app.currentIndex===11""")
    p.evaluate("document.activeElement.blur()")
    p.keyboard.down('?')
    assert p.locator('#practice-keys').is_visible()
    p.keyboard.up('?')
    check("""window.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true}));
      return !app.getCurrentBankAnswers().q11 && document.querySelector('#practice-keys').hidden""")
    check("""app.jumpToQuestionById('q2');app.getCurrentBank().questions[11].question='内容已有修订';
      app.handleBackAction();return app.currentIndex===11 && !app.multiTempSelection.length""")
    p.evaluate("()=>{app.jumpToQuestionById('q2');return app.switchBank('b',{showToast:false})}")
    check("return !app._practiceTrail.length")
    p.wait_for_function("app.currentBankId==='b'")
    check("""app.examConfig={scope:'bank',count:100,durationMin:15,instantFeedback:false,autoNextCorrect:false};
      app.startExam();const s=app.examSession;
      s.currentIndex=s.questions.findIndex(q=>q.id==='q1');app.renderExamQuestion();
      app.handleExamOptionClick('A');app.retryMistap();app.jumpToQuestionById('q2');
      window.stamp=s.startStamp;window.records=app.getExamHistory(s.bankId).length;
      return s.answers.q1==='A' && !document.querySelector('#exam-options-list :is(.correct,.option-exclude,.option-result)')""")
    check("""app.handleBackAction();const s=app.examSession;
      if(s.startStamp!==stamp || !app.dom.confirmModal.classList.contains('open'))return false;
      s.startStamp=Date.now()-1000*(s.durationSec+5);app.syncExamTimerNow();app.syncExamTimerNow();
      return s.status==='submitted' && app.getExamHistory(s.bankId).length===records+1""")
    print('Practice controls, nested visits, timers, layouts, shortcuts and exam passed')


if __name__=='__main__':
    run('--baseline' in sys.argv)
