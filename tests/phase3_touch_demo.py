"""Record synthetic touch input in Edge. This cannot certify a physical touchscreen."""
from phase2_browser import (ROOT, Static, open_page, sync_playwright, threading, partial,
                            ThreadingHTTPServer, tempfile, Path, SEED)


def run():
    out = ROOT/'docs/七阶段优化规划/第三阶段验收证据'
    out.mkdir(exist_ok=True,parents=True)
    size = dict(width=390,height=844)
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        server = ThreadingHTTPServer(('127.0.0.1',0),partial(Static,directory=ROOT))
        threading.Thread(target=server.serve_forever,daemon=True).start()
        url=f'http://127.0.0.1:{server.server_port}/'
        with pw.chromium.launch_persistent_context(Path(tmp)/'profile',channel='msedge',
                headless=True,has_touch=True,is_mobile=True,viewport=size,
                record_video_dir=tmp,record_video_size=size) as ctx:
            p=open_page(ctx,url)
            p.evaluate(SEED)
            p.reload()
            p.wait_for_function("window.app && app.currentBankId==='a' && !window.__SHELL_BOOTSTRAPPING")
            p.evaluate('AbyssUI.closeHome()')
            p.wait_for_timeout(850)
            p.evaluate("""()=>{
              const hint = document.createElement('div');
              hint.id='demo-hint';
              hint.style.cssText='position:fixed;bottom:90px;left:50%;transform:translateX(-50%);white-space:nowrap;background:#112a45;color:white;border-radius:12px;padding:10px 16px;z-index:5000';
              const dot = document.createElement('div');
              dot.style.cssText='position:fixed;width:34px;height:34px;border:2px solid #2760ff;background:#72aaff70;border-radius:50%;transform:translate(-50%,-50%);pointer-events:none;z-index:5001;display:none';
              document.body.append(hint,dot);
              for (const type of ['touchstart','touchmove','touchend','touchcancel']) {
                window.addEventListener(type,e=>{
                  const t=e.touches[0];
                  if (!t) { dot.style.display='none'; return }
                  Object.assign(dot.style,{left:t.clientX+'px',top:t.clientY+'px',display:'block'});
                },{capture:true,passive:true});
              }
            }""")
            cdp=ctx.new_cdp_session(p)

            def hint(text):
                p.evaluate("text=>document.getElementById('demo-hint').textContent=text",text)
                p.wait_for_timeout(600)

            def touch(kind,x,y):
                cdp.send('Input.dispatchTouchEvent',dict(type=kind,
                    touchPoints=[] if kind=='touchEnd' else [dict(x=x,y=y,id=1)]))

            def drag(distance):
                touch('touchStart',305,170)
                for i in range(1,11):
                    touch('touchMove',305-distance*i/10,170)
                    p.wait_for_timeout(34)
                p.wait_for_timeout(180)
                touch('touchEnd',0,0)
                p.wait_for_timeout(500)

            hint('短划松手，留在原题')
            drag(30)
            assert p.evaluate("app.currentIndex===0 && !app.getCurrentBankAnswers().q0")
            hint('向左滑动，翻到下一题')
            drag(155)
            assert p.evaluate("app.currentIndex===1")
            hint('勾选后核对提交按钮')
            for k in 'AC':
                p.locator(f'#options-list [data-key="{k}"] .option-text').tap()
                p.wait_for_timeout(650)
            assert p.locator('#multi-submit-btn').inner_text()=='提交 A、C'
            hint('跳到其他题，再返回')
            p.evaluate("app.jumpToQuestionById('q4')")
            p.wait_for_timeout(1250)
            p.locator('#practice-return').tap()
            hint('原题与选项已恢复')
            assert p.evaluate("app.currentIndex===1 && app.multiTempSelection.join('')==='AC'")
            p.wait_for_timeout(1150)
            video=p.video
            p.close()
            video.save_as(out/'gestures.webm')
        server.shutdown()
        server.server_close()


if __name__=='__main__':
    run()
