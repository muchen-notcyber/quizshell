# -*- coding: utf-8 -*-
"""Step 1 P0 桌面端安全与迁移端口锁定专项单元测试"""
import base64
import http.client
import json
import os
import socket
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from unittest import mock

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import desktop_app


class TestDesktopStep1Security(unittest.TestCase):
    def test_large_migration_record_fragment_roundtrip(self):
        """单条记录超过 HTTP 上限时分片保存，字节与中文、原图数据保持完整。"""
        with tempfile.TemporaryDirectory(prefix='qs_mig_large_') as tmp_dir:
            item = {'kind': 'idb', 'store': 'banks', 'value': {'id': 'large', 'image': 'x' * (33 * 1024 * 1024), 'name': '题库😀'}}
            wire = json.dumps(item, ensure_ascii=False) + '\n'
            desktop_app.begin_migration_staging({}, tmp_dir)
            for offset in range(0, len(wire), 256 * 1024):
                desktop_app.append_migration_staging_fragment(wire[offset:offset + 256 * 1024], tmp_dir)
            self.assertFalse(desktop_app.has_staged_migration_bundle(tmp_dir))
            desktop_app.finish_migration_staging({'totalLines': 1}, tmp_dir)
            chunk = desktop_app.read_migration_chunk_lines(0, 10, tmp_dir)
            self.assertEqual(chunk['items'], [item])
            self.assertTrue(desktop_app.has_staged_migration_bundle(tmp_dir))
            offset = 0
            fragments = []
            while True:
                part = desktop_app.read_migration_text_chunk(offset, storage_dir=tmp_dir)
                raw = base64.b64decode(part['b64'])
                self.assertLessEqual(len(raw), 256 * 1024)
                fragments.append(raw)
                offset = part['nextOffset']
                if part['eof']:
                    break
            self.assertEqual(json.loads(b''.join(fragments)), item)

    def test_partial_or_missing_migration_fragments_not_published(self):
        with tempfile.TemporaryDirectory(prefix='qs_mig_partial_') as tmp_dir:
            desktop_app.begin_migration_staging({}, tmp_dir)
            desktop_app.append_migration_staging_fragment('{"partial":', tmp_dir)
            with self.assertRaisesRegex(ValueError, 'incomplete'):
                desktop_app.finish_migration_staging({'totalLines': 1}, tmp_dir)
            self.assertFalse(desktop_app.has_staged_migration_bundle(tmp_dir))
            desktop_app.begin_migration_staging({}, tmp_dir)
            with self.assertRaisesRegex(ValueError, 'count mismatch'):
                desktop_app.finish_migration_staging({'totalLines': 1}, tmp_dir)
            self.assertFalse(desktop_app.has_staged_migration_bundle(tmp_dir))

    def test_static_path_bypass_blocked(self):
        """验证 /__api/../、尾点、尾空格及敏感后缀全部被拦截，正常首页放行"""
        server = ThreadingHTTPServer(('127.0.0.1', 0), desktop_app.QuizShellHttpHandler)
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            cases = [
                ('/__api/../tools/activation_offline.key.json', (404, 403)),
                ('/__api/../desktop_app.py', (404, 403)),
                ('/__api/nonexistent', (404,)),
                ('/tools./activation_offline.key.json', (403,)),
                ('/desktop_app.py.', (403,)),
                ('/desktop_app.py%20', (403,)),
                ('/tools%20/activation_offline.key.json', (403,)),
                ('/.git/HEAD', (403,)),
                ('/index.html', (200,)),
            ]
            for path, expected_codes in cases:
                conn = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
                conn.request('GET', path)
                resp = conn.getresponse()
                resp.read()
                conn.close()
                self.assertIn(resp.status, expected_codes, f'GET {path} got {resp.status}, expected {expected_codes}')

            # HEAD 同步校验
            conn = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
            conn.request('HEAD', '/__api/../desktop_app.py')
            resp = conn.getresponse()
            resp.read()
            conn.close()
            self.assertEqual(resp.status, 404)

            conn = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
            conn.request('HEAD', '/desktop_app.py.')
            resp = conn.getresponse()
            resp.read()
            conn.close()
            self.assertEqual(resp.status, 403)
        finally:
            server.shutdown()
            server.server_close()

    def test_migration_port_locked_no_fallback(self):
        """验证迁移模式 allow_port_fallback=False 时端口被占绝不顺延且不写迁移完成标记"""
        # 占用一个临时空闲端口模拟 28791 被第三方占用（Windows 需开启 SO_EXCLUSIVEADDRUSE 防止 SO_REUSEADDR 复用）
        blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            blocker.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        blocker.bind(('127.0.0.1', 0))
        blocker.listen(1)
        busy_port = blocker.getsockname()[1]

        tmp_storage = tempfile.mkdtemp(prefix='qs_mig_lock_')
        try:
            eb_idb = os.path.join(tmp_storage, 'webview_profile', 'EBWebView', 'Default', 'IndexedDB', 'http_127.0.0.1_28791.indexeddb.leveldb')
            os.makedirs(eb_idb, exist_ok=True)
            with open(os.path.join(eb_idb, '000001.log'), 'wb') as f:
                f.write(b'legacy')

            self.assertTrue(desktop_app.detect_migration_needed(tmp_storage))
            self.assertTrue(desktop_app._has_legacy_idb_data(tmp_storage))

            ready = threading.Event()
            port_holder = [None]
            handoff_holder = [False]
            with mock.patch.object(desktop_app, '_try_handoff_to_running_instance', return_value=False), \
                 mock.patch.object(desktop_app.time, 'sleep', return_value=None):
                with self.assertRaises(RuntimeError):
                    desktop_app.run_server(busy_port, ready, port_holder, handoff_holder, allow_port_fallback=False)
            self.assertTrue(ready.is_set())
            self.assertIsNone(port_holder[0])
            self.assertFalse(os.path.exists(os.path.join(tmp_storage, 'origin_migrated_v1.json')))
        finally:
            blocker.close()

    def test_native_save_file_bridge(self):
        """验证 DesktopNativeApi.save_file 正确保存 JSON 与 DataURL PNG 并处理取消"""
        api = desktop_app.DesktopNativeApi()
        with tempfile.TemporaryDirectory(prefix='qs_save_') as tmp_dir:
            json_out = os.path.join(tmp_dir, 'backup.json')
            png_out = os.path.join(tmp_dir, 'wrong_card.png')
            fake_png = b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR'
            data_url = 'data:image/png;base64,' + base64.b64encode(fake_png).decode('ascii')

            fake_win = mock.MagicMock()
            fake_win.create_file_dialog.side_effect = [
                (json_out,),
                (png_out,),
                None,
            ]
            with mock.patch.object(desktop_app, '_APP_WINDOW', fake_win):
                r1 = api.save_file('bad<name>?.json', '{"ok":true}', 'application/json', False)
                self.assertTrue(r1.get('ok'))
                with open(json_out, 'r', encoding='utf-8') as f:
                    self.assertEqual(f.read(), '{"ok":true}')

                r2 = api.save_file('card.png', data_url, 'image/png', True)
                self.assertTrue(r2.get('ok'))
                with open(png_out, 'rb') as f:
                    self.assertEqual(f.read(), fake_png)

                r3 = api.save_file('cancel.json', '{}', 'application/json', False)
                self.assertFalse(r3.get('ok'))
                self.assertTrue(r3.get('canceled'))

    def test_ntfs_ads_and_sensitive_dirs_blocked(self):
        """验证 NTFS 备用数据流 (::$DATA)、source_backup 与配置文件等敏感路径全部被 403 拦截"""
        server = ThreadingHTTPServer(('127.0.0.1', 0), desktop_app.QuizShellHttpHandler)
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            blocked = [
                '/index.html::$DATA',
                '/desktop_app.py:hidden_stream',
                '/source_backup/old.js',
                '/package.json',
                '/package-lock.json',
                '/.env',
                '/.editorconfig',
            ]
            for rel in blocked:
                self.assertTrue(
                    desktop_app.is_forbidden_static_path(rel),
                    f'is_forbidden_static_path 应直接拦截敏感路径: {rel}',
                )
                conn = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
                conn.request('GET', rel)
                resp = conn.getresponse()
                resp.read()
                conn.close()
                self.assertEqual(resp.status, 403, f'GET {rel} 应返回 403，实际 {resp.status}')
        finally:
            server.shutdown()
            server.server_close()

    def test_local_post_origin_blocks_cross_site_requests(self):
        """验证 _check_local_post_origin 阻止跨站 Origin 与 Sec-Fetch-Site: cross-site 的 POST 调用"""
        server = ThreadingHTTPServer(('127.0.0.1', 0), desktop_app.QuizShellHttpHandler)
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            routes = ['/__api/exit_app', '/__api/lan_sync/start', '/__api/save_activation']
            bad_headers_list = [
                {'Origin': 'https://evil.example', 'Content-Type': 'application/json'},
                {'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json'},
                {'Origin': 'null', 'Content-Type': 'application/json'},
            ]
            for route in routes:
                for hdrs in bad_headers_list:
                    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
                    conn.request('POST', route, body='{}', headers=hdrs)
                    resp = conn.getresponse()
                    resp.read()
                    conn.close()
                    self.assertEqual(
                        resp.status,
                        403,
                        f'POST {route} 携带 {hdrs} 应返回 403，实际 {resp.status}',
                    )
        finally:
            server.shutdown()
            server.server_close()

    def test_reset_migration_staging_state_breaks_deadlock(self):
        """验证 reset_migration_staging_state 清除暂存卡死并按最大重试次安全收口"""
        api = desktop_app.DesktopNativeApi()
        with tempfile.TemporaryDirectory(prefix='qs_mig_rst_') as tmp_dir:
            staging_dir = os.path.join(tmp_dir, 'origin_migration_staging')
            os.makedirs(staging_dir, exist_ok=True)
            lines_fp = os.path.join(staging_dir, 'migration_items.ndjson')
            meta_fp = os.path.join(staging_dir, 'migration_meta.json')
            with open(lines_fp, 'w', encoding='utf-8') as f:
                f.write('')
            with open(meta_fp, 'w', encoding='utf-8') as f:
                f.write('{"lsCount":0,"idbCount":2}')

            r1 = desktop_app.reset_migration_staging_state(tmp_dir, max_retries=2)
            self.assertTrue(r1.get('reset'))
            self.assertEqual(r1.get('attempts'), 1)
            self.assertFalse(r1.get('aborted'))
            self.assertFalse(os.path.exists(lines_fp))
            self.assertFalse(os.path.exists(meta_fp))
            self.assertFalse(os.path.exists(os.path.join(tmp_dir, 'origin_migrated_v1.json')))

            with open(meta_fp, 'w', encoding='utf-8') as f:
                f.write('{"lsCount":0}')
            with mock.patch.object(desktop_app, 'STORAGE_DIR', tmp_dir):
                r2 = api.reset_migration_staging()
            self.assertTrue(r2.get('reset'))
            self.assertEqual(r2.get('attempts'), 2)
            self.assertFalse(r2.get('aborted'))  # default max_retries=3

            r3 = desktop_app.reset_migration_staging_state(tmp_dir, max_retries=3)
            self.assertTrue(r3.get('reset'))
            self.assertEqual(r3.get('attempts'), 3)
            self.assertTrue(r3.get('aborted'))
            self.assertTrue(os.path.exists(os.path.join(tmp_dir, 'origin_migrated_v1.json')))


if __name__ == '__main__':
    unittest.main(verbosity=2)
