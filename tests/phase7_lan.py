"""Exercise interruption, checksum failure, import and offline reopen of a synthetic v3 bank."""
from phase7_browser import (ROOT, E, Path, tempfile, sync_playwright, ExitStack, BankHandler, server, open_page, check, run)
from phase5_browser import sample
import base64
import json
import random
import shutil
import subprocess

def main():
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw, ExitStack() as stack:
        root=Path(tmp)
        src=root/'input'
        src.mkdir()
        payload=sample(1)
        rng=random.Random(1212)
        for q in payload['questions']:
            q['analysis']=base64.b64encode(rng.randbytes(8400)).decode()
        (src/'bank.json').write_text(json.dumps(payload,ensure_ascii=False),encoding='utf8')
        shutil.copyfile(ROOT/'icon.png',src/'weather.png')
        path=root/'weather.bank'
        subprocess.run(['powershell','-NoProfile','-ExecutionPolicy','Bypass','-File',
            str(ROOT/'tools/pack_bank.ps1'),'-SourceDir',str(src),'-Output',str(path)],check=True,stdout=subprocess.DEVNULL)
        assert path.read_bytes()[:5]==b'QZBK\x03' and path.stat().st_size>1048576
        link=server(stack,root,BankHandler)+path.name
        ctx=stack.enter_context(pw.chromium.launch_persistent_context(root/'edge',channel='msedge',headless=True))
        ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(('http://127.0.0.1:','blob:','data:')) else r.abort())
        p=open_page(ctx,server(stack,ROOT))
        check(p,"return await navigator.serviceWorker.ready.then(()=>true)")
        abort="""const real=window.fetch;
          window.fetch=(url,opt)=>url.includes('?part=1&')?Promise.reject(Error('break')):real(url,opt);
          try {await app.downloadBankParts(arg,()=>{});return false;}
          catch(e){return e.message==='break'} finally {window.fetch=real}"""
        check(p,abort,link)
        check(p,"""const k=(await app.recoveryStore('getAllKeys')).find(k=>k.startsWith('part-'));
          const part=await app.recoveryStore('get',k);
          new Uint8Array(part)[0]^=1;
          await app.recoveryStore('put',k,part);
          try {await app.downloadBankParts(arg,()=>{});return false;} catch(e){
            return /校验不一致/.test(e.message)&&!(await app.recoveryStore('getAllKeys')).some(k=>k.startsWith('part-'));
          }""",link)
        check(p,abort,link)
        p.reload()
        p.wait_for_function('window.app && !window.__SHELL_BOOTSTRAPPING')
        data=check(p,"""const r=await app.downloadBankParts(arg,()=>{});
          if(r.reused!==524288)return false;
          const b=await ShellImporter.importAndApply(r.bytes,r.name);
          if(!b)throw ShellImporter.getLastError()||Error('import');
          await r.complete();
          localStorage.setItem('quiz_active_bank_id',b.id);
          return {reused:r.reused,bytes:r.bytes.length,revision:b.revision,count:b.questions.length,corruptRejected:true}""",link)
        ctx.set_offline(True)
        p.reload()
        p.wait_for_function("window.app && !window.__SHELL_BOOTSTRAPPING && app.currentBankId==='rev_demo-weather' && app.getCurrentQuestion()")
        data['offline']=check(p,"""AbyssUI.closeHome();app.autoNextCorrect=false;app.jumpToScopeIndex(0);
          app.handleOptionClick('A');await app.prepareTransfer();
          const r=await app.offlineReport(),b=r.banks[0];
          return !r.fragments && b.total===100 && !b.missing.length && b.images && app.getCurrentBankAnswers().s1.isCorrect &&
             {images:b.images,analysis:b.analysis,fragments:r.fragments,answer:'A'}""")
        assert data['count']==100 and data['revision']=='r1'
        E.mkdir(parents=True,exist_ok=True)
        (E/'lan.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf8')
        print('PASS',data)

if __name__=='__main__':main()
