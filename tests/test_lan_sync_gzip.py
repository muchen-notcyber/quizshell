# tests/test_lan_sync_gzip.py
# 验证 desktop_app.py 局域网同步服务端与代理的双向 Gzip 压缩、旧端明文兼容与 Gzip 炸弹防线
import gzip
import io
import json
import os
import sys
import subprocess
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

import desktop_app


class _FakeSyncMgr:
    def __init__(self, local_payload, pin='4321'):
        self.lock = threading.Lock()
        self.active = True
        self.quick_mode = False
        self.token = 'tok_test'
        self.pin = pin
        self.expire_at = 9999999999.0
        self.pin_locked_until = 0.0
        self.pin_fail_count = 0
        self.local_payload = local_payload
        self.received_payload = None


class LanSyncGzipTests(unittest.TestCase):
    def setUp(self):
        self.local_json = json.dumps({
            "version": 3,
            "banks": {
                "b1": {
                    "name": "船舶辅机",
                    "answers": {f"q{i}": {"selected": "A", "answered": True, "isCorrect": True} for i in range(60)}
                }
            }
        }, ensure_ascii=False)
        self.mgr = _FakeSyncMgr(self.local_json)
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), desktop_app._LanSyncHttpHandler)
        self.server.sync_mgr = self.mgr
        self.mgr.server = self.server
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def test_ping_advertises_gzip(self):
        with urllib.request.urlopen(f'http://127.0.0.1:{self.port}/quizshell-sync/ping', timeout=5) as resp:
            data = json.loads(resp.read().decode('utf-8'))
            self.assertTrue(data.get('ok'))
            self.assertIs(data.get('gzip'), True)

    def test_bidirectional_gzip_exchange_and_legacy_plaintext(self):
        peer_json = json.dumps({"version": 3, "banks": {"b1": {"name": "船舶辅机", "notes": {"q1": {"text": "双向Gzip测试"}}}}}, ensure_ascii=False)
        peer_gz = gzip.compress(peer_json.encode('utf-8'))

        # 1) 双向 Gzip
        req = urllib.request.Request(
            f'http://127.0.0.1:{self.port}/quizshell-sync/exchange',
            data=peer_gz,
            headers={
                'Content-Type': 'application/octet-stream',
                'X-Quiz-Pin': '4321',
                'X-Quiz-Encoding': 'gzip',
                'X-Quiz-Accept-Gzip': '1',
            },
            method='POST'
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            self.assertEqual(resp.headers.get('X-Quiz-Encoding'), 'gzip')
            raw = resp.read()
            self.assertTrue(raw.startswith(b'\x1f\x8b'))
            self.assertEqual(gzip.decompress(raw).decode('utf-8'), self.local_json)
            self.assertEqual(self.mgr.received_payload, peer_json)

        # 2) 旧版客户端纯明文 JSON 请求与响应向下兼容
        req_plain = urllib.request.Request(
            f'http://127.0.0.1:{self.port}/quizshell-sync/exchange',
            data=peer_json.encode('utf-8'),
            headers={'Content-Type': 'application/json', 'X-Quiz-Pin': '4321'},
            method='POST'
        )
        with urllib.request.urlopen(req_plain, timeout=5) as resp2:
            self.assertIsNone(resp2.headers.get('X-Quiz-Encoding'))
            self.assertEqual(resp2.read().decode('utf-8'), self.local_json)

    def test_desktop_api_lan_http_request_transparent_gzip(self):
        from unittest import mock
        api = desktop_app.DesktopNativeApi()
        peer_json = json.dumps({"version": 3, "banks": {"b2": {"name": "轮机英语"}}}, ensure_ascii=False)
        with mock.patch.object(desktop_app, '_is_allowed_lan_proxy_url', return_value=(True, '', None)):
            res = api.lan_http_request(
                'POST',
                f'http://127.0.0.1:{self.port}/quizshell-sync/exchange',
                headers_json=json.dumps({
                    'Content-Type': 'application/octet-stream',
                    'X-Quiz-Pin': '4321',
                    'X-Quiz-Encoding': 'gzip',
                    'X-Quiz-Accept-Gzip': '1',
                }),
                body_text=peer_json,
                timeout_ms=5000,
                binary=False
            )
        self.assertTrue(res.get('ok'), res)
        self.assertEqual(res.get('status'), 200)
        self.assertEqual(res.get('text'), self.local_json)
        self.assertEqual(self.mgr.received_payload, peer_json)

    def test_gunzip_bomb_guard(self):
        # 构造高压缩比全零载荷验证 _gunzip_limited 限流拦截
        bomb = gzip.compress(b'0' * (2 * 1024 * 1024))
        with self.assertRaises(ValueError):
            desktop_app._gunzip_limited(bomb, max_bytes=128 * 1024)


class LanSessionTests(unittest.TestCase):
    def test_modular_frontend_probe_installs_current_lan_features(self):
        import importlib.util
        filename = os.path.join(ROOT, 'tests', 'audit_native_sessions.py')
        spec = importlib.util.spec_from_file_location('native_probe_fixture', filename)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        script = 'globalThis.window=globalThis;\n' + module.build_webview_probe_script()
        script += "\nfor(const key of ['startLanSyncHost','stopLanSyncHost','renderLanPairCode']) { if(typeof Probe.prototype[key] !== 'function') throw Error('Missing '+key); }"
        result = subprocess.run(['node'], input=script, cwd=ROOT, capture_output=True,
                                text=True, encoding='utf-8', errors='replace', timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_reopened_listener_and_expired_upload_or_approval(self):
        # 独立进程隔离临时配置目录和桌面桥使用的 __main__ 全局状态。
        script = os.path.join(ROOT, 'tests', 'audit_native_sessions.py')
        subprocess.run([sys.executable, '-B', '-X', 'utf8', script],
                       cwd=ROOT, check=True, timeout=45)


if __name__ == '__main__':
    unittest.main()
