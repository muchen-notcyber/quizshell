"""Exercise the actual updater and PWA cache with a disposable origin and a test signing key."""
import argparse
import shutil
import sys
import tempfile
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from practice_benchmark import ROOT, Static, open_page, seed, sync_playwright

sys.path.insert(0, str(ROOT))
import desktop_updater as updater
from tools import build_update_pack as builder
from tools.web_assets import web_assets


class Offline(Static):
    def handle(self):
        self.connection.close()


def update_worker(page):
    page.evaluate('''async () => {
      const reg = await navigator.serviceWorker.ready;
      const previous = navigator.serviceWorker.controller;
      const changed = new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error("SW activation timeout")),15000);
        navigator.serviceWorker.addEventListener('controllerchange',()=>{
          clearTimeout(timer);
          resolve();
        },{once:true});
      });
      await reg.update();
      await changed;
      if (navigator.serviceWorker.controller === previous) throw Error('SW did not change');
    }''')
    page.reload()


def check_records(page, count):
    # The shell can be visible while IndexedDB is still restoring the active bank.
    page.wait_for_function("window.app && !window.__SHELL_BOOTSTRAPPING && !!app.getCurrentQuestion()", timeout=15000)
    state = page.evaluate("""() => ({
      bank:app.currentBankId, q:app.getCurrentQuestion().id,
      count:Object.keys(app.getCurrentBankAnswers()).length,
      picked:app.getCurrentBankAnswers().q0.selected,
      wrong:app.getQuestionWrongCount('q0'), note:app.getCurrentBankNotes().q0.text,
      displayed:document.querySelector('#options-list .user-selected')?.dataset.key
    })""")
    print(state)
    assert state == dict(bank='0',q='q0',count=count,picked='B',wrong=1,note='甲库笔记',displayed='B')


def run(baseline, work):
    base = work / 'builtin'
    old = (baseline/'app.js').read_text(encoding='utf8')
    marker = next(m for m in ('processPracticeInput','getBankDisplayName','beginPracticeDisplay','recordStudyAttempt','openRevisionHub','renderLesson','openRecoveryHub')
                  if m + '(' not in old)
    for name in web_assets(baseline)['apple']:
        (base/name).parent.mkdir(exist_ok=True,parents=True)
        shutil.copy2(baseline/name, base/name)
    key = builder.load_or_create_update_signing_key(str(work/'test.key.json'))
    with patch.object(builder,'RELEASE_DIR',str(work/'out')), patch.object(builder,'BUILD_TEMP_DIR',str(work/'temp')), \
         patch.object(builder,'load_or_create_update_signing_key',return_value=key):
        builder.build_update_pack(force_patch=True)
    args = str(base), str(work/'state')
    result = updater.apply_qsup_file(str(work/'out/QuizShell-Update-latest.qsup'),*args,pubkey_hex=key['publicKeyHex'])
    assert result['ok'], result
    patched = Path(updater.resolve_active_www_dir(*args)['wwwDir'])
    assert patched != base
    for name in ('activation.js','security_crypto.js'):
        assert (patched/name).read_bytes() == (base/name).read_bytes()
    for name in ('app.js','ui_refine.js','style.css','ui_refine.css'):
        assert (patched/name).read_bytes() == (ROOT/name).read_bytes()
    # A native update retains the built-in SW. Serve the candidate SW to also test PWA cache replacement.
    shutil.copyfile(ROOT/'sw.js',patched/'sw.js')
    server = ThreadingHTTPServer(('127.0.0.1',0),partial(Static,directory=base))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    url = f'http://127.0.0.1:{server.server_port}/'
    with sync_playwright() as pw:
        def launch():
            return pw.chromium.launch_persistent_context(work/'profile',channel='msedge',headless=True)
        with launch() as ctx:
            page = open_page(ctx,url)
            seed(page,0,2,10,'basic')
            page.evaluate("""async ()=>{
              await navigator.serviceWorker.ready;
              if(!app.optionShuffle) app.toggleOptionShuffle();
              app.handleOptionClick('B');
              app.saveNoteFromInline('q0','甲库笔记',{silent:true,rerender:false});
              if(!await app.switchBank('1',{showToast:false})) throw Error('switch B');
              app.handleOptionClick('A');
              app.saveNoteFromInline('q0','乙库笔记',{silent:true,rerender:false});
              if(!await app.switchBank('0',{showToast:false})) throw Error('switch A');
              app.flushAllPendingSaves();
              await window.ShellUserStore?.flush?.();
            }""")
            check_records(page,1)
            server.RequestHandlerClass = partial(Static,directory=patched)
            update_worker(page)
            page.wait_for_function(f'window.app && typeof app.{marker} === "function" && !window.__SHELL_BOOTSTRAPPING')
            check_records(page,1)
            updater.confirm_update_healthy(args[1])
        server.RequestHandlerClass = Offline
        with launch() as ctx:
            ctx.set_offline(True)
            page = open_page(ctx,url)
            assert page.evaluate(f'typeof app.{marker} === "function"')
            check_records(page,1)
            page.evaluate("""async ()=>{
              if(!await app.switchBank('1',{showToast:false}) || app.getCurrentBankNotes().q0.text!=='乙库笔记' ||
                 app.getCurrentBankAnswers().q0.selected!=='A') throw Error('offline B');
              await app.switchBank('0',{showToast:false});
              app.navigate(1);
              app.handleOptionClick('A'); app.handleOptionClick('C'); app.submitMultipleChoice();
              if(!app.getCurrentBankAnswers().q1?.isCorrect) throw Error('offline multi');
              app.navigate(-1);
              app.flushAllPendingSaves();
              await window.ShellUserStore?.flush?.();
            }""")
            check_records(page,2)
            assert updater.rollback_hot_update(args[1])['hadHotPatch']
            assert updater.resolve_active_www_dir(*args)['wwwDir'] == str(base)
            # The original 1.1.5 SW trusts the browser cache. Re-deploy the old files with
            # current timestamps and force a fresh HTTP lookup during this rollback.
            for name in web_assets(base)['apple']:
                (base/name).touch()
            ctx.new_cdp_session(page).send('Network.clearBrowserCache')
            server.RequestHandlerClass = partial(Static,directory=base)
            ctx.set_offline(False)
            update_worker(page)
            page.wait_for_function(f"window.app && !app.{marker} && !window.__SHELL_BOOTSTRAPPING")
            check_records(page,2)
    server.shutdown()
    server.server_close()
    print('PASS: signed update, offline restart, two banks, rollback with new record')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('baseline',type=Path,help='Unmodified 1.1.5 web root')
    with tempfile.TemporaryDirectory() as temp:
        run(parser.parse_args().baseline.resolve(),Path(temp))
