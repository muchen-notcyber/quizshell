# -*- coding: utf-8 -*-
"""desktop/ 模块化拆分与 WebDAV 原生 HTTP 代理专项单元测试。"""

import json
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import desktop_app  # noqa: E402


class _MockWebdavHandler(BaseHTTPRequestHandler):
    store = {}
    dirs = set()
    etag_seq = 0
    seen_headers = []
    redirect_target = None

    def log_message(self, format, *args):
        pass

    def _drain(self):
        try:
            n = int(self.headers.get('Content-Length') or 0)
            if n > 0:
                return self.rfile.read(n)
        except Exception:
            pass
        return b''

    def _record_headers(self):
        self.__class__.seen_headers.append({
            'method': self.command,
            'path': self.path,
            'auth': self.headers.get('Authorization'),
            'if_none_match': self.headers.get('If-None-Match'),
        })

    def do_OPTIONS(self):
        self._drain()
        self._record_headers()
        self.send_response(200)
        self.send_header('Allow', 'OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, PROPFIND')
        self.send_header('DAV', '1, 2')
        self.end_headers()

    def do_MKCOL(self):
        self._drain()
        self._record_headers()
        if self.path in self.__class__.dirs:
            self.send_response(405)
            self.end_headers()
            return
        self.__class__.dirs.add(self.path)
        self.send_response(201)
        self.end_headers()

    def do_PUT(self):
        body = self._drain().decode('utf-8', errors='replace')
        self._record_headers()
        self.__class__.etag_seq += 1
        etag = f'"py-etag-{self.__class__.etag_seq}"'
        self.__class__.store[self.path] = (body, etag)
        self.send_response(201)
        self.send_header('ETag', etag)
        self.end_headers()

    def do_GET(self):
        self._drain()
        self._record_headers()
        if self.path == '/redir' and self.__class__.redirect_target:
            self.send_response(302)
            self.send_header('Location', self.__class__.redirect_target)
            self.end_headers()
            return
        entry = self.__class__.store.get(self.path)
        if not entry:
            self.send_response(404)
            self.end_headers()
            return
        body, etag = entry
        if self.headers.get('If-None-Match') == etag:
            self.send_response(304)
            self.send_header('ETag', etag)
            self.end_headers()
            return
        raw = body.encode('utf-8')
        self.send_response(200)
        self.send_header('ETag', etag)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_DELETE(self):
        self._drain()
        self._record_headers()
        existed = self.path in self.__class__.store
        self.__class__.store.pop(self.path, None)
        self.send_response(204 if existed else 404)
        self.end_headers()


class _EchoTargetHandler(BaseHTTPRequestHandler):
    last_auth = 'UNSET'

    def log_message(self, format, *args):
        pass

    def do_GET(self):
        self.__class__.last_auth = self.headers.get('Authorization')
        raw = b'{"ok":true}'
        self.send_response(200)
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


class TestDesktopModularAndWebdav(unittest.TestCase):
    def test_desktop_package_split_and_reexports(self):
        desktop_dir = os.path.join(ROOT_DIR, 'desktop')
        expected = [
            '__init__.py', 'migration.py', 'network.py',
            'lan_sync.py', 'bridge_js.py', 'http_server.py', 'native_api.py'
        ]
        for fn in expected:
            self.assertTrue(os.path.isfile(os.path.join(desktop_dir, fn)), f'缺少模块文件 desktop/{fn}')

        with open(os.path.join(ROOT_DIR, 'desktop_app.py'), 'r', encoding='utf-8') as f:
            app_lines = f.read().splitlines()
        self.assertLess(len(app_lines), 900, f'desktop_app.py 应瘦身至 < 900 行，当前 {len(app_lines)} 行')

        for sym in [
            'DesktopNativeApi', 'QuizShellHttpHandler', '_LanSyncManager',
            'build_desktop_bridge_js', 'detect_migration_needed',
            '_is_allowed_webdav_url', 'execute_webdav_http_request'
        ]:
            self.assertTrue(hasattr(desktop_app, sym), f'desktop_app 必须 re-export {sym}')

        bjs = desktop_app.build_desktop_bridge_js()
        self.assertIn('webdavHttpRequest:', bjs)
        self.assertIn('lanSyncDiscoverQuick:', bjs)
        self.assertIn('lanSyncCancelDiscover:', bjs)

    def test_webdav_url_ssrf_guard(self):
        ok, _, _ = desktop_app._is_allowed_webdav_url('https://dav.jianguoyun.com/dav/QuizShellSync/manifest.json')
        self.assertTrue(ok)

        blocked = [
            'http://localhost/dav/manifest.json',
            'http://127.0.0.1:8080/dav/',
            'http://[::1]:8080/dav/',
            'http://169.254.169.254/latest/meta-data/',
            'http://0.0.0.0/dav/',
            'http://myserver.local/dav/',
            'file:///C:/Windows/System32',
            'https://dav.example.com/dav/../../etc/passwd',
        ]
        for bad_url in blocked:
            ok_bad, reason, _ = desktop_app._is_allowed_webdav_url(bad_url)
            self.assertFalse(ok_bad, f'WebDAV SSRF 校验应拦截危险地址: {bad_url} ({reason})')

    def test_native_webdav_http_request_roundtrip_and_cross_host_auth_strip(self):
        _MockWebdavHandler.store.clear()
        _MockWebdavHandler.dirs.clear()
        _MockWebdavHandler.seen_headers.clear()
        _EchoTargetHandler.last_auth = 'UNSET'

        dav_srv = ThreadingHTTPServer(('127.0.0.1', 0), _MockWebdavHandler)
        echo_srv = ThreadingHTTPServer(('127.0.0.1', 0), _EchoTargetHandler)
        dav_port = dav_srv.server_address[1]
        echo_port = echo_srv.server_address[1]
        _MockWebdavHandler.redirect_target = f'http://127.0.0.1:{echo_port}/final'

        t1 = threading.Thread(target=dav_srv.serve_forever, daemon=True)
        t2 = threading.Thread(target=echo_srv.serve_forever, daemon=True)
        t1.start()
        t2.start()
        try:
            api = desktop_app.DesktopNativeApi()

            # 1. 非法方法拦截
            bad_m = api.webdav_http_request('TRACE', f'https://dav.example.com/dav/')
            self.assertFalse(bad_m['ok'])
            self.assertEqual(bad_m['error'], 'method_not_allowed')

            with mock.patch.object(
                desktop_app,
                '_is_allowed_webdav_url',
                side_effect=lambda u: (True, '', None) if str(u).startswith(f'http://127.0.0.1:{dav_port}') or str(u).startswith(f'http://127.0.0.1:{echo_port}') else (False, 'blocked', None)
            ):
                base = f'http://127.0.0.1:{dav_port}'
                hdrs = json.dumps({'Authorization': 'Basic dXNlcjpwYXNz', 'Content-Type': 'application/json'})

                r_opt = api.webdav_http_request('OPTIONS', f'{base}/QuizShellSync/', hdrs)
                self.assertEqual(r_opt['status'], 200)

                r_mk = api.webdav_http_request('MKCOL', f'{base}/QuizShellSync/', hdrs)
                self.assertEqual(r_mk['status'], 201)

                r_put = api.webdav_http_request('PUT', f'{base}/QuizShellSync/manifest.json', hdrs, '{"rev":1}')
                self.assertEqual(r_put['status'], 201)
                etag = r_put['headers'].get('etag')
                self.assertTrue(etag)

                r_get = api.webdav_http_request('GET', f'{base}/QuizShellSync/manifest.json', hdrs)
                self.assertEqual(r_get['status'], 200)
                self.assertEqual(r_get['text'], '{"rev":1}')

                r_304 = api.webdav_http_request(
                    'GET',
                    f'{base}/QuizShellSync/manifest.json',
                    json.dumps({'Authorization': 'Basic dXNlcjpwYXNz', 'If-None-Match': etag})
                )
                self.assertEqual(r_304['status'], 304)

                # 跨端口不同 netloc 重定向必须剥离 Authorization 头
                r_redir = api.webdav_http_request('GET', f'{base}/redir', hdrs)
                self.assertEqual(r_redir['status'], 200)
                self.assertIsNone(_EchoTargetHandler.last_auth, '跨主机重定向必须剥离 Authorization 头防凭据泄漏')

                r_del = api.webdav_http_request('DELETE', f'{base}/QuizShellSync/manifest.json', hdrs)
                self.assertEqual(r_del['status'], 204)
        finally:
            dav_srv.shutdown()
            dav_srv.server_close()
            echo_srv.shutdown()
            echo_srv.server_close()

    def test_p1_bridge_fail_closed_dns_ssrf_and_trusted_update_path(self):
        # P1-13: bridge_js.py 不得回退到 Boolean(SAVED_ACT) 绕过激活校验
        bjs = desktop_app.build_desktop_bridge_js()
        self.assertNotIn('return Boolean(SAVED_ACT)', bjs)

        # P1-15a: DNS 解析指向环回/云元数据地址的域名必须被 SSRF 拦截
        fake_loopback = [(2, 1, 6, '', ('127.0.0.1', 443))]
        fake_meta = [(2, 1, 6, '', ('169.254.169.254', 443))]
        with mock.patch('desktop.network.socket.getaddrinfo', return_value=fake_loopback):
            ok_dav, reason_dav, _ = desktop_app._is_allowed_webdav_url('https://rebind.evil.test/dav/')
            self.assertFalse(ok_dav)
            self.assertEqual(reason_dav, 'host_not_allowed')
        with mock.patch('desktop.network.socket.getaddrinfo', return_value=fake_meta):
            ok_cs, reason_cs, _ = desktop_app._is_allowed_cloud_sync_url('https://meta.evil.test/api/sync/push')
            self.assertFalse(ok_cs)
            self.assertEqual(reason_cs, 'host_not_allowed')

        # P1-15b: apply_local_update_file 拒绝前端传入的任意路径与 UNC 路径
        api = desktop_app.DesktopNativeApi()
        r_unc = api.apply_local_update_file(r'\\evil-server\share\payload.exe')
        self.assertFalse(r_unc['ok'])
        self.assertEqual(r_unc['error'], 'untrusted_update_path')

        r_untrusted = api.apply_local_update_file(os.path.join(ROOT_DIR, 'desktop_app.py'))
        self.assertFalse(r_untrusted['ok'])
        self.assertEqual(r_untrusted['error'], 'untrusted_update_path')


    def test_lan_sync_discover_quick_and_exclude_token(self):
        mgr = desktop_app._LanSyncManager()
        start_res = mgr.start('{}', quick_mode=True)
        self.assertTrue(start_res['ok'])
        port = start_res['port']
        tok = start_res['token']
        try:
            with mock.patch(
                'desktop.lan_sync._is_allowed_lan_proxy_url',
                side_effect=lambda u: (True, '', None) if str(u).startswith(f'http://127.0.0.1:{port}/') else (False, 'blocked', None)
            ):
                # 排除自身 token 时不得误命中
                self.assertIsNone(mgr.discover_quick_peer([f'http://127.0.0.1:{port}'], exclude_token=tok, timeout_ms=400))
                # 不排除时应准确命中并立即返回对端元数据
                hit = mgr.discover_quick_peer([f'http://127.0.0.1:{port}'], exclude_token='other-token', timeout_ms=400)
                self.assertIsNotNone(hit)
                self.assertEqual(hit['url'], f'http://127.0.0.1:{port}')
                self.assertEqual(hit['token'], tok)
                self.assertTrue(hit['gzip'])
                self.assertTrue(mgr.cancel_discover())
        finally:
            mgr.stop()


if __name__ == '__main__':
    unittest.main()
