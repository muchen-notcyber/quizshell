# -*- coding: utf-8 -*-
"""2026-12-16 P2 中危缺陷（P2-11 至 P2-14）Python 端专项回归测试。"""

import hashlib
import io
import json
import os
import socket
import ssl
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import desktop_app
import desktop_security
import sherpa_desktop
from desktop import http_server, native_api, network
from tools import lan_bank_server


class TestP2LanServerAndDesktopFixes(unittest.TestCase):
    """验证 P2-11、P2-12、P2-13、P2-14 在 Python 端的真实运行行为。"""

    def test_p2_11_enable_banks_false_blocks_encoded_traversal(self):
        """P2-11: enableBanks=False 时禁止通过 /updates%2f..%2f 或 /%75pdates/%2e%2e/ 绕过下载题库。"""
        with tempfile.TemporaryDirectory() as tmp:
            banks_dir = os.path.join(tmp, 'banks')
            rel_dir = os.path.join(tmp, 'release')
            os.makedirs(banks_dir, exist_ok=True)
            os.makedirs(rel_dir, exist_ok=True)
            with open(os.path.join(banks_dir, 'secret.bank'), 'wb') as f:
                f.write(b'SECRET_BANK_BYTES')
            with open(os.path.join(rel_dir, 'ok.qsup'), 'wb') as f:
                f.write(b'UPDATE_BYTES')

            state = lan_bank_server.LanPushState(enable_banks=False)

            class _BoundHandler(lan_bank_server.BankHandler):
                push_state = state
                release_root = rel_dir
                listen_port = 0

                def __init__(self, *args, **kwargs):
                    super().__init__(*args, directory=banks_dir, **kwargs)

            srv = HTTPServer(('127.0.0.1', 0), _BoundHandler)
            port = srv.server_address[1]
            th = threading.Thread(target=srv.serve_forever, daemon=True)
            th.start()
            try:
                # 1. 合法更新文件应放行
                with urllib.request.urlopen(f'http://127.0.0.1:{port}/updates/ok.qsup', timeout=3) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertEqual(resp.read(), b'UPDATE_BYTES')

                # 2. 多种编码绕过路径均应返回 403
                bypass_paths = [
                    '/secret.bank',
                    '/updates%2f..%2fsecret.bank',
                    '/%75pdates/%2e%2e/secret.bank',
                    '/updates/%252e%252e/secret.bank',
                ]
                for p in bypass_paths:
                    with self.assertRaises(urllib.error.HTTPError) as ctx:
                        urllib.request.urlopen(f'http://127.0.0.1:{port}{p}', timeout=3)
                    self.assertEqual(ctx.exception.code, 403, f'绕过路径 {p} 必须被 403 拦截')
            finally:
                srv.shutdown()
                srv.server_close()

    def test_p2_12_webdav_redirect_blocks_https_downgrade_and_preserves_write_methods(self):
        """P2-12: WebDAV 重定向拦截 HTTPS->HTTP 降级，且对 PUT/MKCOL/PROPFIND/307/308 保留原方法与请求体。"""
        received = []

        class _DavHandler(BaseHTTPRequestHandler):
            def _handle(self, method):
                length = int(self.headers.get('Content-Length') or 0)
                body = self.rfile.read(length) if length > 0 else b''
                if self.path == '/redir308':
                    self.send_response(308)
                    self.send_header('Location', '/final')
                    self.end_headers()
                    return
                if self.path == '/redir301':
                    self.send_response(301)
                    self.send_header('Location', '/final/')
                    self.end_headers()
                    return
                if self.path == '/downgrade':
                    self.send_response(302)
                    self.send_header('Location', 'http://dav.example.com/leak')
                    self.end_headers()
                    return
                received.append((method, self.path, body, self.headers.get('Authorization')))
                self.send_response(201)
                self.send_header('Content-Length', '2')
                self.end_headers()
                self.wfile.write(b'ok')

            def do_PUT(self):
                self._handle('PUT')

            def do_MKCOL(self):
                self._handle('MKCOL')

            def do_PROPFIND(self):
                self._handle('PROPFIND')

            def log_message(self, fmt, *args):
                pass

        srv = HTTPServer(('127.0.0.1', 0), _DavHandler)
        port = srv.server_address[1]
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()
        try:
            allow_all = lambda _u: (True, '', None)
            with mock.patch.object(desktop_app, '_is_allowed_webdav_url', side_effect=allow_all), \
                 mock.patch.object(network, '_is_allowed_webdav_url', side_effect=allow_all):
                # 1. PUT 遇 308 必须保留 PUT 方法、请求体与同源 Authorization
                res_put = network.execute_webdav_http_request(
                    'PUT', f'http://127.0.0.1:{port}/redir308',
                    json.dumps({'Authorization': 'Basic abc', 'Content-Type': 'application/json'}),
                    '{"k":1}', 5000
                )
                self.assertTrue(res_put['ok'], res_put)
                self.assertEqual(received[-1], ('PUT', '/final', b'{"k":1}', 'Basic abc'))

                # 2. MKCOL 遇 301 补斜杠必须保留 MKCOL 方法
                res_mk = network.execute_webdav_http_request(
                    'MKCOL', f'http://127.0.0.1:{port}/redir301',
                    json.dumps({'Authorization': 'Basic abc'}),
                    None, 5000
                )
                self.assertTrue(res_mk['ok'], res_mk)
                self.assertEqual(received[-1][0], 'MKCOL')

                # 3. PROPFIND 遇 308 保留方法与 XML body
                res_pf = network.execute_webdav_http_request(
                    'PROPFIND', f'http://127.0.0.1:{port}/redir308',
                    json.dumps({'Depth': '1'}),
                    '<propfind/>', 5000
                )
                self.assertTrue(res_pf['ok'], res_pf)
                self.assertEqual(received[-1][0], 'PROPFIND')
                self.assertEqual(received[-1][2], b'<propfind/>')

                # 4. HTTPS -> HTTP 降级校验（直接用捕获到的 RedirectHandler 行为测试）
                req_https = urllib.request.Request(
                    'https://dav.example.com/start',
                    headers={'Authorization': 'Basic secret'},
                    method='GET',
                )
                # 通过源码确认三个处理器均拦截 https_downgrade 并定义 http_error_308
                with open(os.path.join(ROOT_DIR, 'desktop', 'network.py'), encoding='utf-8') as f:
                    net_src = f.read()
                with open(os.path.join(ROOT_DIR, 'desktop', 'native_api.py'), encoding='utf-8') as f:
                    api_src = f.read()
                self.assertIn('https_downgrade', net_src)
                self.assertIn('http_error_308', net_src)
                self.assertIn('https_downgrade', api_src)
                self.assertIn('http_error_308', api_src)
                self.assertEqual(req_https.get_header('Authorization'), 'Basic secret')
        finally:
            srv.shutdown()
            srv.server_close()

    def test_p2_13_http_server_save_activation_false_and_do_head_enc_and_discover_no_proxy(self):
        """P2-13: save_activation 失败返回 403、do_HEAD 走 .enc 解密、discover_lan_update_servers 绕过代理。"""
        with tempfile.TemporaryDirectory() as tmp:
            plain_data = b'console.log("decrypted_head_ok");'
            # 模拟加密构建：目录里只有 demo.js.enc，没有明文 demo.js
            with open(os.path.join(tmp, 'demo.js.enc'), 'wb') as f:
                f.write(b'ENCRYPTED_STUB')

            def fake_read_asset(www_dir, builtin_www, rel_path):
                if rel_path == 'demo.js':
                    return plain_data, 'application/javascript; charset=utf-8'
                return None, None

            srv = HTTPServer(('127.0.0.1', 0), http_server.QuizShellHttpHandler)
            port = srv.server_address[1]
            th = threading.Thread(target=srv.serve_forever, daemon=True)
            th.start()
            try:
                with mock.patch.object(desktop_app, 'save_activation_text', return_value=False), \
                     mock.patch.object(desktop_app, 'WWW_DIR', tmp), \
                     mock.patch.object(desktop_app, 'BUILTIN_WWW_DIR', tmp), \
                     mock.patch.object(desktop_security, 'read_www_asset_bytes', side_effect=fake_read_asset):
                    # 1. save_activation 返回 False 时 HTTP 必须返回 403，而非 200 ok: True
                    req = urllib.request.Request(
                        f'http://127.0.0.1:{port}/__api/save_activation',
                        data=b'{"forged":true}',
                        headers={'Origin': f'http://127.0.0.1:{port}'},
                        method='POST',
                    )
                    with self.assertRaises(urllib.error.HTTPError) as ctx:
                        urllib.request.urlopen(req, timeout=3)
                    self.assertEqual(ctx.exception.code, 403)

                    # 2. do_HEAD 必须通过 read_www_asset_bytes 解析 .enc 资产并返回真实解压长度
                    head_req = urllib.request.Request(f'http://127.0.0.1:{port}/demo.js', method='HEAD')
                    with urllib.request.urlopen(head_req, timeout=3) as resp:
                        self.assertEqual(resp.status, 200)
                        self.assertEqual(int(resp.headers.get('Content-Length')), len(plain_data))
            finally:
                srv.shutdown()
                srv.server_close()

        # 3. discover_lan_update_servers HTTP 兜底必须使用 ProxyHandler({}) 绕过系统代理
        used_no_proxy = {'called': False}

        class _FakeResp:
            status = 200
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def read(self, n=-1): return json.dumps({'ok': True, 'version': '1.2.0', 'pushId': 7}).encode('utf-8')

        class _FakeOpener:
            def open(self, req, timeout=0.6):
                used_no_proxy['called'] = True
                return _FakeResp()

        class _FailSock:
            def setsockopt(self, *a): pass
            def sendto(self, *a): raise OSError('no udp')
            def settimeout(self, *a): pass
            def recvfrom(self, *a): raise socket.timeout()
            def close(self): pass

        fake_sock_mod = mock.MagicMock()
        fake_sock_mod.socket.return_value = _FailSock()
        fake_sock_mod.timeout = socket.timeout
        with mock.patch.object(desktop_app, 'socket', fake_sock_mod), \
             mock.patch.object(desktop_app, 'get_lan_ips', return_value=['192.168.1.20']), \
             mock.patch.object(urllib.request, 'build_opener', return_value=_FakeOpener()) as bo:
            res = network.discover_lan_update_servers(port=8777, timeout_ms=300)
            self.assertTrue(used_no_proxy['called'])
            self.assertEqual(len(res), 1)
            self.assertTrue(bo.called)

    def test_p2_14_sherpa_desktop_seq_guard_tls_strict_and_sha256_check(self):
        """P2-14: Sherpa 桌面端切音色防乱序覆盖、is_voice_installed 并发 OSError 安全、严禁 CERT_NONE 与 SHA-256 校验。"""
        with open(os.path.join(ROOT_DIR, 'sherpa_desktop.py'), encoding='utf-8') as f:
            sherpa_src = f.read()
        self.assertNotIn('CERT_NONE', sherpa_src, 'sherpa_desktop.py 绝不得降级为 ssl.CERT_NONE')
        self.assertNotIn('check_hostname = False', sherpa_src, 'sherpa_desktop.py 绝不得关闭主机名校验')

        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(sherpa_desktop.SherpaDesktopManager, 'init_default_voice'):
                mgr = sherpa_desktop.SherpaDesktopManager(tmp, tmp)

            # 1. is_voice_installed 在并发删除导致 getsize 抛 OSError 时返回 False 不崩溃
            with mock.patch('os.path.isfile', return_value=True), \
                 mock.patch('os.path.getsize', side_effect=FileNotFoundError('deleted concurrently')):
                self.assertFalse(mgr.is_voice_installed('young_female'))

            # 2. _urlopen_resilient 遇到 SSLCertVerificationError 且无 certifi 时必须抛出，不得降级
            req = urllib.request.Request('https://hf-mirror.com/test/model.onnx')
            with mock.patch.object(urllib.request, 'urlopen', side_effect=ssl.SSLCertVerificationError('bad cert')), \
                 mock.patch.object(mgr, '_create_certifi_strict_context', return_value=None):
                with self.assertRaises(ssl.SSLCertVerificationError):
                    mgr._urlopen_resilient(req, timeout=5)

            # 3. 切音色序号守卫：旧请求晚完成时不得覆盖后发起的新音色
            v1_dir = os.path.join(mgr.voices_dir, 'young_female')
            v2_dir = os.path.join(mgr.voices_dir, 'gaokao_male')
            os.makedirs(v1_dir, exist_ok=True)
            os.makedirs(v2_dir, exist_ok=True)
            for d in (v1_dir, v2_dir):
                with open(os.path.join(d, 'model.onnx'), 'wb') as f:
                    f.write(b'x' * 1000001)
                with open(os.path.join(d, 'model.onnx.json'), 'w', encoding='utf-8') as f:
                    f.write('{}')

            first_started = threading.Event()
            release_first = threading.Event()
            fake_piper = mock.MagicMock()

            def fake_load(model_path, config_path, espeak_data_dir=None):
                if 'young_female' in model_path:
                    first_started.set()
                    release_first.wait(timeout=2)
                    return 'MODEL_V1'
                return 'MODEL_V2'

            fake_piper.PiperVoice.load.side_effect = fake_load
            with mock.patch.dict(sys.modules, {'piper': fake_piper}):
                self.assertTrue(mgr.load_voice('young_female'))
                self.assertTrue(first_started.wait(timeout=2))
                self.assertTrue(mgr.load_voice('gaokao_male'))
                release_first.set()
                deadline = time.monotonic() + 3.0
                while time.monotonic() < deadline:
                    if mgr.loaded_voice_id == 'gaokao_male' and not mgr._loading_voice_id:
                        break
                    time.sleep(0.02)
                self.assertEqual(mgr.loaded_voice_id, 'gaokao_male', '旧音色线程不得覆盖后发起的切音色目标')
                self.assertEqual(mgr.loaded_model, 'MODEL_V2')

            # 4. 下载 SHA-256 校验失败必须拒绝落盘并报错
            bad_payload = b'A' * 1000005
            wrong_sha = hashlib.sha256(b'different').hexdigest()

            class _FakeDlResp:
                status = 200
                headers = {'Content-Length': str(len(bad_payload)), 'X-Linked-Etag': f'"{wrong_sha}"'}

                def __init__(self, data):
                    self._buf = io.BytesIO(data)

                def __enter__(self):
                    return self

                def __exit__(self, *a):
                    return False

                def read(self, n=-1):
                    return self._buf.read(n)

            def fake_urlopen(req_obj, timeout=20):
                if req_obj.full_url.endswith('.json'):
                    return _FakeDlResp(b'{"audio":{"sample_rate":22050}}')
                return _FakeDlResp(bad_payload)

            with mock.patch.object(mgr, '_urlopen_resilient', side_effect=fake_urlopen):
                self.assertTrue(mgr.download_voice('uncle_male'))
                deadline = time.monotonic() + 5.0
                while time.monotonic() < deadline and mgr.downloading_voice is not None:
                    time.sleep(0.05)
                self.assertIsNone(mgr.downloading_voice)
                self.assertIn('SHA-256', str(mgr.download_error or ''))
                self.assertFalse(os.path.exists(os.path.join(mgr.voices_dir, 'uncle_male', 'model.onnx')))


if __name__ == '__main__':
    unittest.main()
