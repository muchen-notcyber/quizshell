"""Local Edge benchmark. Use a fresh profile and synthetic banks only."""
import argparse
import json
import platform
import sys
import shutil
import statistics
import tempfile
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools.web_assets import web_assets

FIXTURE = (ROOT / 'tests/fixtures/practice.js').read_text(encoding='utf8')
PREFS = """Object.entries({quiz_notice_flow_restored_20261031:'1',
quiz_notice_permanent_agreed:'true',quiz_notice_shown_count:'2',
quiz_onboarding_done:'true',quiz_stealth_exam_enabled:'false',quiz_ur_auto_next_correct:'false'})
.forEach(([k,v])=>localStorage.setItem(k,v));"""
STEP = """async count => {
  const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const answers = [], next = [];
  let submissions = 0;
  app.on('answer:submitted', () => submissions++);
  for(let i=0;i<count;i++){
    const q = app.getCurrentQuestion();
    const multi = q.type === 'multiple';
    if(multi) { app.handleOptionClick('A'); app.handleOptionClick('C'); }
    const t = performance.now();
    if(multi) app.submitMultipleChoice();
    else app.handleOptionClick(q.type === 'judge' ? 'B' : 'A');
    await frame();
    answers.push(performance.now()-t);
    if(!app.getCurrentBankAnswers()[q.id]?.isCorrect || submissions !== i+1)
      throw Error('unexpected score: '+q.id+' / '+submissions);
    const u = performance.now();
    app.navigate(1);
    await frame();
    if(app.currentIndex !== i+1 || !document.querySelector('#options-list .option-item:not(.locked)'))
      throw Error('navigation failed at '+i);
    next.push(performance.now()-u);
  }
  return {answers,next,submissions};
}"""


class Static(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def open_page(browser, url):
    page = browser.pages[0]
    page.set_default_timeout(12000)
    page.add_init_script(PREFS + FIXTURE + '\nwindow.practiceBank = practiceBank;')
    page.goto(url)
    page.wait_for_function('window.app && window.AbyssUI && !window.__SHELL_BOOTSTRAPPING')
    return page


def seed(page, start, end, count, variant):
    page.evaluate("""async ([start,end,n,variant])=>{
      for(let i=start;i<end;i++)
        await ShellImporter.importBankDirect(practiceBank(String(i),n,variant));
      localStorage.setItem('quiz_active_bank_id','0');
    }""", [start, end, count, variant])
    page.reload()
    page.wait_for_function("window.app && app.currentBankId==='0' && !window.__SHELL_BOOTSTRAPPING")


def lobby(page):
    cdp = page.context.new_cdp_session(page)
    def heap():
        return cdp.send('Runtime.getHeapUsage')['usedSize']
    result = {'heapBefore': heap()}
    result.update(page.evaluate("""async () => {
      const time = async fn => {
        const t = performance.now();
        await fn();
        await new Promise(r => requestAnimationFrame(()=>requestAnimationFrame(r)));
        return performance.now()-t;
      };
      const open = () => time(()=>AbyssUI.openHome('lobby'));
      const first = await open();
      const cards = document.querySelectorAll('[data-shelf-bank]');
      if(cards.length !== app.banks.length) throw Error('missing bank');
      const label = document.querySelector('[data-shelf-bank="0"] .abyss-shelf-meta').textContent;
      const records = Object.values(app.getCurrentBankAnswers()).filter(r => r.answered);
      if(!label.includes('已刷 '+records.length+' ') ||
         !label.includes('正确率 '+Math.round(100*records.filter(r=>r.isCorrect).length/(records.length||1))+'%'))
        throw Error(label);
      AbyssUI.closeHome();
      const again = await open();
      AbyssUI.closeHome();
      const change = id => time(async ()=>{if(!await app.switchBank(id,{showToast:false})) throw Error(id)});
      return {first,again,toB:await change('1'),toA:await change('0'),label};
    }"""))
    result['heapAfter'] = heap()
    cdp.detach()
    return result


def capture(page, out):
    page.evaluate("""() => {
      app.jumpToScopeIndex(0);
      app.redoCurrentQuestion();
      app.handleOptionClick('B');
      app.showToast('',1);
    }""")
    page.wait_for_timeout(1400)
    for name, w, h in [('phone',390,844),('tablet',1024,768),('desktop',1440,1000)]:
        page.set_viewport_size({'width': w, 'height': h})
        page.evaluate("""name => {
          document.body.dataset.theme = name === 'desktop' ? 'light' : 'dark';
          app.setContentFontScale(name === 'tablet' ? app.getFontScaleBounds().max : 1,false);
        }""", name)
        page.wait_for_timeout(400)
        page.screenshot(path=out / (name + '.png'), animations='disabled')
    page.evaluate("app.openNoteModal()")
    page.wait_for_timeout(400)
    page.screenshot(path=out / 'note.png', animations='disabled')


def measure(args, pw, work):
    source, out = args.source.resolve(), args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    web = work / 'www'
    files = web_assets(source)['apple']
    for name in files:
        (web / name).parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(source / name, web / name)
    server = ThreadingHTTPServer(('127.0.0.1',0),partial(Static,directory=web))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    url = f'http://127.0.0.1:{server.server_port}/'
    def launch():
        return pw.chromium.launch_persistent_context(work/'profile',channel='msedge',
            headless=True, reduced_motion='reduce', viewport={'width': 390,'height':844})
    report = dict(os=platform.platform(), count=args.count, variant=args.variant, seed=1212,
                  bytes={name:(web/name).stat().st_size for name in files}, coldMs=[])
    t = time.perf_counter()
    with launch() as ctx:
        page = open_page(ctx,url)
        report['emptyReadyMs'] = (time.perf_counter()-t)*1000
        report['browser'] = page.evaluate('navigator.userAgent')
        seed(page,0,2,args.count,args.variant)
        page.evaluate("navigator.serviceWorker.ready.then(()=>true)")
    for i in range(args.runs):
        t = time.perf_counter()
        with launch() as ctx:
            page = open_page(ctx,url)
            page.locator('#options-list .option-item:not(.locked)').first.click(trial=True)
            report['coldMs'].append(round((time.perf_counter()-t)*1000,1))
            print('cold',i+1,report['coldMs'][-1],flush=True)
    with launch() as ctx:
        page = open_page(ctx,url)
        page.locator('#options-list .option-item:not(.locked)').first.click(trial=True)
        if args.variant == 'images':
            page.wait_for_function("document.querySelector('#question-title img')?.naturalWidth > 0")
        report.update(page.evaluate(STEP,100))
        report['two'] = lobby(page)
        seed(page,2,20,args.count,args.variant)
        report['twenty'] = lobby(page)
        capture(page,out)
    server.shutdown()
    server.server_close()
    report['scriptBytes'] = sum(n for k,n in report['bytes'].items()
                                if k.endswith('.js') and k not in ('sw.js','dictionary.js'))
    report['medianMs'] = statistics.median(report['coldMs'])
    report['worstMs'] = max(report['coldMs'])
    for key in ['answers','next']:
        report[key+'P95'] = sorted(report[key])[94]
    if args.compare:
        prior = json.loads(args.compare.read_text(encoding='utf8'))
        for key in ('os','browser','seed','count','variant','submissions'):
            if prior[key] != report[key]:
                raise ValueError(f'Incompatible baseline: {key}')
        if len(prior['coldMs']) != len(report['coldMs']):
            raise ValueError('Different cold start sample sizes')
        keys = ('scriptBytes','medianMs','worstMs','answersP95','nextP95')
        report['delta'] = {k:round(report[k]-prior[k],2) for k in keys if k in prior}
        report['repeatColdStart'] = report['medianMs'] > 1.1 * prior['medianMs']
        print('change',report['delta'])
    (out/'perf.json').write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding='utf8')
    print({k:v for k,v in report.items() if not isinstance(v,(list,dict))})


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--compare',type=Path,help='Path to the previous perf.json')
    parser.add_argument('--source',type=Path,default=ROOT)
    parser.add_argument('--out',type=Path,default=ROOT/'build_temp/phase1/current')
    parser.add_argument('--count',type=int,default=1000)
    parser.add_argument('--variant',choices=['objective','images'],default='objective')
    parser.add_argument('--runs',type=int,default=10)
    with tempfile.TemporaryDirectory() as folder, sync_playwright() as pw:
        args = parser.parse_args()
        if args.count < 101 or args.runs < 1:
            parser.error('Need at least 101 questions and one cold start')
        measure(args,pw,Path(folder))
