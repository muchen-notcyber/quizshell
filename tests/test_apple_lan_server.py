# -*- coding: utf-8 -*-
import functools
import gzip
import http.client
import json
import os
import shutil
import tempfile
import threading
import unittest
import urllib.parse
import http.server

import sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'tools'))
import lan_bank_server as lbs  # noqa: E402


class TestAppleLanServer(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.mkdtemp(prefix='qs_lan_test_')
        self.bank_dir = os.path.join(self.tmp_dir, 'banks')
        self.inbox_dir = os.path.join(self.tmp_dir, 'inbox')
        os.makedirs(self.bank_dir, exist_ok=True)
        os.makedirs(self.inbox_dir, exist_ok=True)

        # 写入一个测试用 .bank 和 manifest.json
        with open(os.path.join(self.bank_dir, '测试轮机题库.bank'), 'wb') as f:
            f.write(b'PK\x03\x04FAKE_BANK_PAYLOAD')
        with open(os.path.join(self.bank_dir, 'manifest.json'), 'w', encoding='utf-8') as f:
            json.dump({
                'name': '测试分发站',
                'banks': [{
                    'name': '测试轮机题库',
                    'file': urllib.parse.quote('测试轮机题库.bank'),
                    'count': 123,
                    'size': 22,
                    'version': '2026-11-26',
                    'description': '单元测试题库'
                }]
            }, f, ensure_ascii=False)

        self.orig_root = lbs.ROOT
        self.orig_inbox = lbs.SYNC_INBOX_DIR
        lbs.ROOT = self.bank_dir
        lbs.SYNC_INBOX_DIR = self.inbox_dir

        handler = functools.partial(lbs.BankHandler, directory=self.bank_dir)
        self.httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        lbs.ROOT = self.orig_root
        lbs.SYNC_INBOX_DIR = self.orig_inbox
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _req(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        conn.request(method, path, body=body, headers=headers or {})
        resp = conn.getresponse()
        data = resp.read()
        resp_headers = dict(resp.getheaders())
        conn.close()
        return resp.status, resp_headers, data

    def test_hall_qr_sync_pages_and_bank_download(self):
        status, _hdrs, data = self._req('GET', '/')
        html_text = data.decode('utf-8')
        self.assertEqual(status, 200)
        self.assertIn('测试轮机题库', html_text)
        self.assertIn('下载到手机', html_text)

        status_qr, _, data_qr = self._req('GET', '/qr')
        qr_html = data_qr.decode('utf-8')
        self.assertEqual(status_qr, 200)
        self.assertIn('<svg class="qr-svg"', qr_html)
        self.assertIn('/sync', qr_html)

        status_sync, _, data_sync = self._req('GET', '/sync')
        self.assertEqual(status_sync, 200)
        self.assertIn('进度双向互传中转', data_sync.decode('utf-8'))

        # .bank 文件下载必须带 attachment 响应头
        encoded_bank = '/' + urllib.parse.quote('测试轮机题库.bank')
        status_b, hdrs_b, data_b = self._req('GET', encoded_bank)
        self.assertEqual(status_b, 200)
        self.assertIn('attachment', hdrs_b.get('Content-Disposition', ''))
        self.assertEqual(data_b, b'PK\x03\x04FAKE_BANK_PAYLOAD')

    def test_sync_upload_list_download_delete_and_traversal_guard(self):
        sample_backup = {
            'app': '尘的题库',
            'version': 2,
            'banks': {
                'b1': {'name': '测试库', 'answers': {'q1': {'answered': True, 'isCorrect': True}}}
            },
            'vocabByBank': {'b1': [{'word': 'governor'}]}
        }
        raw_json = json.dumps(sample_backup, ensure_ascii=False).encode('utf-8')
        gz_payload = gzip.compress(raw_json)

        st_up, _, up_body = self._req(
            'POST',
            '/api/sync/upload',
            body=gz_payload,
            headers={
                'Content-Type': 'application/octet-stream',
                'Content-Length': str(len(gz_payload)),
                'X-Device-Name': urllib.parse.quote('测试iPhone'),
                'X-File-Name': urllib.parse.quote('ios_backup.qsbak')
            }
        )
        self.assertEqual(st_up, 200)
        up_res = json.loads(up_body.decode('utf-8'))
        self.assertTrue(up_res['ok'])
        item = up_res['item']
        self.assertEqual(item['device'], '测试iPhone')
        self.assertIn('答题 1', item['summary'])
        self.assertIn('生词 1', item['summary'])

        st_list, _, list_body = self._req('GET', '/api/sync/list')
        self.assertEqual(st_list, 200)
        list_res = json.loads(list_body.decode('utf-8'))
        self.assertEqual(len(list_res['items']), 1)

        st_dl, hdrs_dl, dl_bytes = self._req('GET', f"/api/sync/download/{item['id']}")
        self.assertEqual(st_dl, 200)
        self.assertEqual(dl_bytes, gz_payload)
        self.assertIn('attachment', hdrs_dl.get('Content-Disposition', ''))

        # 路径穿越防护
        st_bad, _, _ = self._req('GET', '/api/sync/download/..%2Findex.json')
        self.assertEqual(st_bad, 400)

        st_del, _, del_body = self._req('DELETE', f"/api/sync/item/{item['id']}")
        self.assertEqual(st_del, 200)
        self.assertTrue(json.loads(del_body.decode('utf-8'))['ok'])


if __name__ == '__main__':
    unittest.main()
