"""Isolated native sync checks. Run directly, with an ephemeral loopback server."""
import gzip
import http.client
import json
import os
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from desktop import lan_sync as lan

_LAN_SYNC_MGR = lan._LanSyncManager()
DEVICE_ID = 'synthetic-pc'


def get_lan_ips():
    return ['127.0.0.1']


def post(info, payload, ask=False):
    con = http.client.HTTPConnection('127.0.0.1', info['port'], timeout=8)
    try:
        data = json.dumps(payload).encode()
        headers = {} if ask else {'X-Quiz-Pin': info['pin'], 'X-Quiz-Encoding': 'gzip'}
        con.request('POST', '/quizshell-sync/' + ('ask' if ask else 'exchange'),
                    data if ask else gzip.compress(data), headers)
        res = con.getresponse()
        return res.status, json.loads(res.read())
    finally:
        con.close()


def expiration_check():
    mgr = _LAN_SYNC_MGR
    current = mgr.start('{"active":1}')
    unzip = lan._gunzip_limited

    def expire(*args):
        with mgr.lock:
            mgr.expire_at = time.time() - 1
        return unzip(*args)

    with patch.object(lan, '_gunzip_limited', expire):
        status, _ = post(current, {'expired': 1})
    assert (status, mgr.poll()) == (403, '')
    print('PASS Windows session expiration during upload')


def session_check():
    mgr = _LAN_SYNC_MGR
    one = mgr.start('{"banks":{"old":{}}}')
    entered, release = threading.Event(), threading.Event()
    unzip = lan._gunzip_limited

    def delayed(data, limit):
        entered.set()
        assert release.wait(6)
        return unzip(data, limit)

    with ThreadPoolExecutor(2) as pool:
        with patch.object(lan, '_gunzip_limited', delayed):
            pending = pool.submit(post, one, {'banks': {'stale': {}}})
            try:
                assert entered.wait(4)
                mgr.stop()
                two = mgr.start('{"banks":{"new":{}}}')
            finally:
                release.set()
            status, _ = pending.result(6)
        received = mgr.poll()
        assert not received and status == 503, (status, received)
        assert post(two, {'banks': {'current': {}}}) == (200, {'banks': {'new': {}}})
        assert json.loads(mgr.poll()) == {'banks': {'current': {}}}
        def pending_ask():
            quick = mgr.start('{"quick":1}', quick_mode=True)
            ask = pool.submit(post, quick, {'device': 'synthetic-phone'}, True)
            for _ in range(100):
                req = mgr.poll_request()
                if req:
                    return quick, ask, json.loads(req)['id']
                time.sleep(.02)
            raise AssertionError('no quick pairing request')

        _, ask, request_id = pending_ask()
        with mgr.lock:
            mgr.expire_at = time.time() - 1
        mgr.respond_request(request_id, True)
        code, reply = ask.result(4)
        assert code == 403 and 'pin' not in reply, ('expired approval', code)
        quick, ask, request_id = pending_ask()
        assert mgr.respond_request(request_id, True)
        code, reply = ask.result(4)
        assert code == 200 and reply['pin'] == quick['pin']
        _, ask, _ = pending_ask()
        mgr.stop()
        latest = mgr.start('{"manual":2}')
        assert ask.result(4)[0] == 403 and not mgr.poll_request()
        assert post(latest, {'latest': 1}) == (200, {'manual': 2})
        assert json.loads(mgr.poll()) == {'latest': 1}
    print('PASS Windows real HTTP, stale upload, cancelled quick pairing, new PIN')


def build_webview_probe_script():
    parts = ''.join(next((ROOT/'src/app').glob(key+'*.js')).read_text('utf8')
                    for key in ('27_20', '50_20', '50_30'))
    registry = (ROOT/'src/app/07_10_features.js').read_text('utf8')
    return '(function(){' + registry + '\n' + parts + '\nclass Probe {}\nQuizFeatures.install(Probe); window.Probe=Probe;})();'


def webview_check():
    import webview
    from desktop import bridge_js
    from desktop.native_api import DesktopNativeApi

    # Restrict this test surface to LAN methods. No activation, voice or user profile access.
    class Api:
        lan_sync_start = DesktopNativeApi.lan_sync_start
        lan_sync_start_quick = DesktopNativeApi.lan_sync_start_quick
        lan_sync_poll = DesktopNativeApi.lan_sync_poll
        lan_sync_stop = DesktopNativeApi.lan_sync_stop

    result = []
    ui = webview.create_window('Synthetic LAN', html='<div id="lan-sync-pin-box"></div>',
                               js_api=Api(), hidden=True, focus=False)
    with patch.object(bridge_js, 'get_initial_bridge_payload', lambda: ('null','{}','""')):
        bridge = bridge_js.build_desktop_bridge_js()

    def run():
        try:
            ui.events.loaded.wait(10)
            ui.run_js(bridge)
            installed = ui.evaluate_js(build_webview_probe_script() + '\ntypeof window.Probe.prototype.startLanSyncHost === \"function\"')
            assert installed is True, 'Current LAN features were not installed in WebView2'
            ui.run_js(r'''
                (async()=>{
                  const a=window.probe=new Probe();
                  a.buildLanSyncPayloadJsonSync=()=>JSON.stringify({host:'PC'});
                  const old=a.startLanSyncHost();
                  a.stopLanSyncHost();
                  const fresh=a.startLanSyncHost();
                  await Promise.all([old,fresh]);
                  window.phase=document.getElementById('lan-sync-pin-box').textContent;
                })().catch(e=>window.phase='error '+e.message);
            ''')
            for _ in range(150):
                phase = ui.evaluate_js('window.phase || ""')
                if phase:
                    break
                time.sleep(.05)
            mgr = _LAN_SYNC_MGR
            assert phase and mgr.active and phase == mgr.pin, 'WebView2 failed to present current PIN'
            info = {'pin': phase, 'port': mgr.server.server_address[1]}
            ui.run_js('clearInterval(probe._lanSyncPollTimer)')
            assert post(info, {'peer': 2}) == (200, {'host': 'PC'})
            ui.run_js('window.__SecurityEngine.lanSyncPoll().then(s=>window.received=JSON.parse(s).peer)')
            for _ in range(100):
                if ui.evaluate_js('window.received === 2'):
                    break
                time.sleep(.05)
            else:
                raise AssertionError('WebView2 poll not delivered')
            ui.run_js('probe.stopLanSyncHost();probe._lanListenerPending.then(()=>window.done=true)')
            for _ in range(100):
                if ui.evaluate_js('!!window.done'):
                    break
                time.sleep(.05)
            assert not mgr.active
            result.append(True)
        except Exception as exc:
            result.append(exc)
        finally:
            ui.destroy()

    webview.start(run, gui='edgechromium', private_mode=True, storage_path=STORAGE_DIR)
    if not result or result[0] is not True:
        raise RuntimeError(result)
    print('PASS hidden WebView2 > bridge JS > DesktopNativeApi > loopback peer > WebView2')


def main():
    global STORAGE_DIR
    server = lan.ThreadingHTTPServer
    with tempfile.TemporaryDirectory(prefix='quiz-audit-') as temp:
        STORAGE_DIR = temp
        for k in ('APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOME', 'WEBVIEW2_USER_DATA_FOLDER'):
            os.environ[k] = temp
        with patch.object(lan, 'ThreadingHTTPServer', lambda _, h: server(('127.0.0.1', 0), h)), \
                patch.object(lan, '_get_desktop_device_name', lambda: 'synthetic-pc'):
            try:
                expiration_check()
                session_check()
                if '--webview' in sys.argv:
                    webview_check()
            finally:
                _LAN_SYNC_MGR.stop()


if __name__ == '__main__':
    main()
