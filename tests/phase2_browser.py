"""Phase 2: compare the same local synthetic banks in isolated Edge contexts."""
from practice_benchmark import (ROOT, Static, open_page, sync_playwright, threading, partial,
                                ThreadingHTTPServer, tempfile, Path, shutil, web_assets)
import sys
import json

SEED = """async () => {
  for (const id of ['a','b']) {
    const b = practiceBank(id, 100);
    b.name = '轮机英语（三管轮 · 2026 · '+(id==='a'?'学习通版':'课堂版')+'）';
    b.chapters[0].title = '第六章 · 设备维护';
    b.questions[1].question = 'Which statements about routine maintenance are correct?';
    b.questions[1].options[0].text = 'Keep a complete maintenance record for each piece of equipment.';
    b.questions[1].options[2].text = 'Check the maintenance schedule regularly.';
    b.questions[1].analysis = '应保留完整记录并定期核对维护计划。两者缺一不可。';
    await ShellImporter.importBankDirect(b);
  }
  localStorage.setItem('quiz_active_bank_id','a');
}"""


def capture(p, out):
    p.evaluate("""() => {
      AbyssUI.closeHome();
      app.currentChapterId='chapter'; app.applyScopeAndRender();
      app.handleOptionClick('A'); app.jumpToScopeIndex(1);
      app.handleOptionClick('A');app.submitMultipleChoice();app.saveLastState();
      app.showToast('',1);
    }""")
    p.wait_for_timeout(950)
    for tab in ('practice','today','lobby','mine'):
        if tab != 'practice':
            p.evaluate('tab => AbyssUI.openHome(tab)', tab)
        p.wait_for_timeout(160)
        p.screenshot(path=out/(tab+'.png'),animations='disabled')
    p.evaluate('AbyssUI.closeHome()')


def verify(p,out):
    report = {}
    def check(js):
        result = p.evaluate('() => {' + js + '}')
        assert result, js
    p.evaluate("AbyssUI.closeHome(); app.flushAllPendingSaves()")
    p.wait_for_timeout(350)
    # Simulate a failed IndexedDB bank body read without touching the stored data.
    p.add_init_script("""if(sessionStorage.failBank) {
      const read=window.restoreRead=IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get=function(key){
        return read.call(this,this.name==='banks' && key==='a' ? 'unavailable' : key);
      };
    }""")
    p.evaluate("sessionStorage.failBank='1'")
    p.reload()
    p.wait_for_selector('#abyss-retry')
    p.wait_for_timeout(650)
    check("return app.banks.length===2 && app.getBankQuestionCount(app.getCurrentBank())===100")
    p.screenshot(path=out/'retry.png')
    p.evaluate('() => {delete sessionStorage.failBank; IDBObjectStore.prototype.get=window.restoreRead}')
    p.locator('#abyss-retry').click()
    p.wait_for_function("app.getCurrentQuestion()?.id==='q1' && !app.getCurrentBank()._lazyStub")
    p.wait_for_timeout(250)
    p.reload()
    p.wait_for_function("window.app && !window.__SHELL_BOOTSTRAPPING && app.getCurrentQuestion()?.id==='q1'")
    p.evaluate('AbyssUI.closeHome()')
    assert p.locator('#open-sheet-view-btn .dock-sheet-text').is_visible()
    assert p.locator('#options-list .correct:not(.user-selected)').count() > 0
    assert p.locator('#options-list .correct:not(.user-selected) .option-result').count() > 0
    check("""app.setAnalysisCollapsed(true);
      return document.querySelector('#practice-analysis-lead').innerText==='应保留完整记录并定期核对维护计划。'""")
    p.evaluate('app.setAnalysisCollapsed(false)')
    for w,h in [(360,800),(390,844),(768,1024),(1024,768),(1440,900),(530,730)]:
        p.set_viewport_size(dict(width=w,height=h))
        for theme in ('light','dark','eye'):
            p.evaluate("t=>{app.setTheme(t); AbyssUI.openHome()}",theme)
            p.wait_for_timeout(85)
            data = p.evaluate("""() => {
              const box = id => document.querySelector(id).getBoundingClientRect();
              const resume = box('#abyss-resume-study');
              return {resumeBottom:resume.bottom,
                overflow:Math.max(0,document.querySelector('#abyss-home-content').scrollWidth-
                 document.querySelector('#abyss-home-content').clientWidth),
                navTop: box('.abyss-tabbar').top};
            }""")
            assert data['overflow']==0 and data['resumeBottom'] < h-75,(w,theme,data)
            report[f'{w}-{theme}']=data
            if w==1440 and theme=='dark':
                p.screenshot(path=out/'wide-dark.png')
            p.evaluate("""() => {AbyssUI.closeHome();app.setContentFontScale(app.getFontScaleBounds().max,false)}""")
            p.wait_for_timeout(80)
            check("""const options=[...document.querySelectorAll('#options-list .option-item')];
              return document.body.scrollWidth<=innerWidth && options.length===4 && options.every(o=>{
                const key=o.querySelector('.option-key').getBoundingClientRect();
                const text=o.querySelector('.option-text');
                return text.scrollWidth <= text.clientWidth+1 && text.getBoundingClientRect().left>=key.right &&
                   o.getBoundingClientRect().right<=innerWidth+1;
              })""")
            if w==360 and theme=='dark':
                p.screenshot(path=out/'large-dark.png')
            p.evaluate("app.setContentFontScale(1.15,false)")
    p.set_viewport_size(dict(width=390,height=844))
    p.evaluate("app.setTheme('light'); AbyssUI.openHome()")
    check("""return document.querySelector('.abyss-m-row').innerText.includes('样本少') &&
      document.querySelector('.abyss-m-row').innerText.includes('覆盖率 2%') &&
      document.querySelector('.abyss-m-row').innerText.includes('已答正确率 50%') &&
      !document.querySelector('.abyss-hero-task-info') &&
      !document.querySelector('#abyss-start-goal')""")
    p.locator('#abyss-mine-settings').click()
    p.evaluate("(()=>{const group=document.querySelector('#font-live-sample').closest('.set-acc');if(!group.classList.contains('open'))group.querySelector('.set-acc-head').click();})()")
    p.locator('#font-slider-question').evaluate("e=>{e.value='2.05';e.dispatchEvent(new Event('input',{bubbles:true}))}")
    check("const sample=document.querySelector('#font-live-sample');return sample.offsetWidth && sample.scrollWidth===sample.clientWidth && parseFloat(getComputedStyle(sample.querySelector('strong')).fontSize)>25")
    p.locator('#font-scale-reset-btn').click()
    p.locator('#close-settings-drawer-btn').click()
    p.evaluate("AbyssUI.switchTab('lobby')")
    assert '课堂版' in p.locator('[data-shelf-bank="b"]').inner_text()
    assert '学习通版' in p.locator('[data-shelf-bank="a"]').inner_text()
    p.evaluate("""() => {
      window.realLoad=ShellImporter.loadBankById;
      window.loadCalls=0;
      ShellImporter.loadBankById=async ()=>{loadCalls++;return null};
      const b=document.querySelector('[data-shelf-bank="b"]'); b.click(); b.click();
    }""")
    p.wait_for_function("document.querySelector('[data-shelf-bank=b]').textContent.includes('重试')")
    check("ShellImporter.loadBankById=realLoad; return loadCalls===1 && app.currentBankId==='a'")
    p.locator('[data-shelf-bank="b"]').click()
    p.wait_for_function("app.currentBankId==='b'")
    check("""AbyssUI.openHome();return document.querySelector('#abyss-resume-study').innerText.includes('开始第一题')""")
    p.evaluate("""() => {AbyssUI.closeHome(); app.jumpToScopeIndex(3);app.handleOptionClick('B');app.saveLastState();
      AbyssUI.openHome('lobby')}""")
    for bid,qid in [('a','q1'),('b','q3'),('a','q1')]:
        p.locator(f'[data-shelf-bank="{bid}"]').click()
        p.wait_for_function("id=>app.currentBankId===id",arg=bid)
        assert p.evaluate('app.getCurrentQuestion().id')==qid
        p.evaluate("AbyssUI.openHome('lobby')")
    p.evaluate("""() => {AbyssUI.closeHome();document.querySelector('#filter-all').click();
      app.jumpToScopeIndex(5);app.setTheme('dark')}""")
    p.wait_for_selector('#question-title img',state='attached')
    check("""const img=document.querySelector('#question-title img');
      const color=getComputedStyle(img).backgroundColor;
      document.querySelector('#diagram-paper').click();
      return color==='rgb(250, 249, 244)' && getComputedStyle(img).backgroundColor!==color &&
        !document.querySelector('#options-list .option-result')""")
    check("""app.examSession={bankId:'a',view:'running',status:'running',durationSec:3600,startStamp:Date.now(),
        scopeName:'测试模考',questions:app.getCurrentBank().questions.slice(0,3),answers:{q0:'A'},currentIndex:1};
      app.saveExamDraft(true);app.examSession=null;
      AbyssUI.openHome();
      return !app.examSession && app.getExamDraft().answers.q0==='A' &&
        document.querySelector('#abyss-resume-study').innerText.includes('继续模考')""")
    p.wait_for_function("!document.querySelector('#app-toast').classList.contains('show')")
    p.screenshot(path=out/'draft.png',animations='disabled')
    check("""document.querySelector('#abyss-resume-study').click();
      return app.examSession.status==='running' && app.examSession.answers.q0==='A' &&
        !document.querySelector('#exam-options-list .correct,#exam-options-list .option-result')""")
    (out/'layouts.json').write_text(json.dumps(report,indent=2),encoding='utf8')
    print('Passed',len(report),'layouts, summary, retry, resume, images and exam draft')


def run(mode):
    out = ROOT/'docs/七阶段优化规划/第二阶段验收证据'/mode
    out.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        web = Path(tmp)/'www'
        for name in web_assets(ROOT)['apple']:
            (web/name).parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(ROOT/name,web/name)
        server = ThreadingHTTPServer(('127.0.0.1',0),partial(Static,directory=web))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        with pw.chromium.launch_persistent_context(Path(tmp)/'profile',channel='msedge',
                headless=True,reduced_motion='reduce',viewport={'width':390,'height':844}) as ctx:
            p = open_page(ctx,f'http://127.0.0.1:{server.server_port}/')
            errors = []
            p.on('pageerror',lambda e: errors.append(str(e)))
            if mode=='after':
                p.evaluate('AbyssUI.openHome()')
                assert p.locator('#abyss-bank-import-local').is_visible()
                assert not p.locator('.abyss-m-row').count()
                p.wait_for_timeout(650)
                p.screenshot(path=out/'empty.png')
            p.evaluate(SEED)
            p.reload()
            p.wait_for_function("window.app && app.currentBankId==='a' && !window.__SHELL_BOOTSTRAPPING")
            capture(p,out)
            if mode=='after':
                verify(p,out)
            assert not errors, errors
        server.shutdown()
        server.server_close()


if __name__=='__main__':
    run('before' if '--baseline' in sys.argv else 'after')
