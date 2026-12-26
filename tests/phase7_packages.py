"""Check isolated candidate bytes, exercise real updater failures and an interrupted PWA upgrade."""
import json, hashlib, zipfile, tempfile, shutil, threading
from pathlib import Path
from functools import partial
from http.server import ThreadingHTTPServer
from practice_benchmark import ROOT,Static,open_page,sync_playwright,seed
from tools.web_assets import check_package,web_assets
from tools.prepare_android_tts import verify_apk
from tools.release_manifest import verified_artifacts,read_update_manifest
import desktop_updater

WORK=ROOT/'build_temp/phase7'
C=WORK/'isolated'
R=C/'release'
E=ROOT/'docs/七阶段优化规划/第七阶段验收证据'
def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def packages():
    assets=web_assets()
    m=read_update_manifest(R/'update.json')
    files=list(verified_artifacts(R,m,sha))
    assert m['version']=='1.1.5' and m['versionCode']==36 and len(files)==7,files
    manifest={}
    for label,filename in [('before','baseline'),('after','final')]:
        data=json.loads((WORK/(filename+'.json')).read_text(encoding='utf8'))
        manifest[label]=data['sourceFingerprint']
        if label=='after':
            for name,row in data['files'].items():
                assert sha(ROOT/name)==row['sha256']==sha(C/name),name
            manifest['changed']=[k for k,v in data['files'].items() if before.get(k)!=v]
        else:before=data['files']
    manifest['assets']=assets
    manifest['files']={}
    for kind,name,size,digest in files+[(k,n,(R/n).stat().st_size,sha(R/n)) for k,n in [
        ('appleFree','刷题壳-苹果静态托管-免激活版.zip'),('appleFreeSingle','刷题壳-苹果特别版.html')]]:
        path=R/name
        row=dict(name=name,bytes=size,sha256=digest)
        if path.suffix in ('.zip','.qsup','.apk'):
            row.update(check_package(path,assets))
            with zipfile.ZipFile(path) as z:
                assert z.testzip() is None
                if path.suffix=='.zip':assert z.read('sw.js')==(ROOT/'sw.js').read_bytes()
                if path.suffix=='.qsup':
                    for f in assets['hot']:
                        if f!='index.html':assert z.read('www/'+f)==(ROOT/f).read_bytes(),f
        if path.suffix=='.apk':
            row['ttsFiles']=verify_apk(path)
            log='TabletGate' if 'Tablet' in kind else 'OfflineGate'
            text=(WORK/(log+'.log')).read_text(encoding='utf16')
            assert all('Verified using v'+str(n)+' scheme (APK Signature Scheme v'+str(n)+'): true' in text for n in [2,3])
            row['debugSignature']=['v2','v3']
        if path.suffix=='.exe':assert path.read_bytes()[:2]==b'MZ'
        manifest['files'][kind]=row
    bundle=C/'build_temp/app_bundle.zip'
    with zipfile.ZipFile(bundle) as z:
        assert z.testzip() is None
        assert all('_internal/www/'+f+'.enc' in z.namelist() for f in assets['native'])
    manifest['desktopBundle']={'bytes':bundle.stat().st_size,'sha256':sha(bundle),'encryptedEntries':len(assets['native'])}
    return manifest

def updater(tmp):
    backup=WORK/'before'
    base=tmp/'www'
    for f in web_assets(backup)['apple']:
        (base/f).parent.mkdir(exist_ok=True,parents=True)
        shutil.copy2(backup/f,base/f)
    state=str(tmp/'state')
    patch=R/'QuizShell-Update-latest.qsup'
    key=json.loads((C/'tools/update_signing.key.json').read_text(encoding='utf8'))['publicKeyHex']
    def apply(p):return desktop_updater.apply_qsup_file(str(p),str(base),state,pubkey_hex=key)
    def current():return Path(desktop_updater.resolve_active_www_dir(str(base),state)['wwwDir'])
    truncated=tmp/'truncated.qsup'
    truncated.write_bytes(patch.read_bytes()[:patch.stat().st_size//2])
    missing=tmp/'missing.qsup'
    with zipfile.ZipFile(patch) as z,zipfile.ZipFile(missing,'w') as dst:
        for n in z.namelist():
            if n!='www/app.js':dst.writestr(n,z.read(n))
    results={}
    for p in (truncated,missing):
        result=apply(p)
        assert not result['ok'] and current()==base,result
        results[p.name]=result['error'].replace(str(tmp),'TEMP')[:180]
    ok=apply(patch)
    assert ok['ok'],ok
    live=current()
    assert live!=base and sha(live/'app.js')==sha(ROOT/'app.js')
    for f in ['activation.js','security_crypto.js']:assert sha(live/f)==sha(base/f)
    assert desktop_updater.rollback_hot_update(state)['hadHotPatch'] and current()==base
    results['rollback']='signed candidate → original with protected resources unchanged'
    return results

def pwa(tmp):
    class Stage(Static):
        broken=False
        def do_GET(self):
            if self.broken and self.path=='/sw.js':
                data=(ROOT/'sw.js').read_bytes().replace(b'recovery-20261213',b'incomplete-7')
                self.send_response(200)
                self.send_header('Content-Type','application/javascript')
                self.send_header('Content-Length',str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            elif self.broken and self.path=='/ui_refine.js':self.send_error(404)
            elif self.broken and self.path=='/app.js':self.send_error(503)
            else:super().do_GET()
    web=tmp/'pwa'
    for name in web_assets()['apple']:
        (web/name).parent.mkdir(exist_ok=True,parents=True)
        shutil.copyfile(ROOT/name,web/name)
    http=ThreadingHTTPServer(('127.0.0.1',0),partial(Stage,directory=web))
    threading.Thread(target=http.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw,pw.chromium.launch_persistent_context(tmp/'edge',channel='msedge',headless=True) as ctx:
            page=open_page(ctx,f'http://127.0.0.1:{http.server_port}/')
            seed(page,0,2,20,'basic')
            page.wait_for_function('navigator.serviceWorker.controller && app.getCurrentQuestion()')
            page.evaluate("""async()=>{app.handleOptionClick('B');app.saveNoteFromInline('q0','离线');await app.prepareTransfer()}""")
            Stage.broken=True
            data=page.evaluate("""async()=>{
              const reg=await navigator.serviceWorker.ready,old=reg.active;
              const done=new Promise((resolve,reject)=>{
                const t=setTimeout(()=>reject(Error('install timeout')),18000);
                reg.onupdatefound=()=>{
                  const w=reg.installing;
                  w.onstatechange=()=>{if(w.state==='redundant'){clearTimeout(t);resolve(true)}};
                };
              });
              await reg.update();await done;
              return {rejected:true,oldController:old===reg.active,cache:await caches.keys()};
            }""")
            assert data['oldController']
            for offline in (False,True):
                ctx.set_offline(offline)
                page.reload()
                page.wait_for_function("window.app && !!app.getCurrentQuestion() && !window.__SHELL_BOOTSTRAPPING")
                assert page.evaluate("app.getQuestionNote('q0').text==='离线' && app.getCurrentBankAnswers().q0.selected==='B' && !!app.openRecoveryHub")
            data['onlineAndOfflineReload']=True
            return data
    finally:
        http.shutdown()
        http.server_close()

if __name__=='__main__':
    manifest=packages()
    with tempfile.TemporaryDirectory() as t:
        manifest['updateFaults']=updater(Path(t))
        manifest['pwaFaults']=pwa(Path(t))
    E.mkdir(parents=True,exist_ok=True)
    (E/'packages.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding='utf8')
    print('PASS',list(manifest['files']),manifest['updateFaults'],manifest['pwaFaults'])

