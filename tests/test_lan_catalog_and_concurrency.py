import concurrent.futures
import http.client
import json
import os
import tempfile
import time
import unittest
from unittest.mock import patch

from tools import lan_bank_server as server


class TestLanCatalogAndConcurrency(unittest.TestCase):
    def test_custom_bank_root_is_used_by_the_download_hall(self):
        with tempfile.TemporaryDirectory(prefix='quizshell-catalog-') as root:
            with open(os.path.join(root, 'custom-only.bank'), 'wb') as f:
                f.write(b'test')
            with open(os.path.join(root, 'manifest.json'), 'w', encoding='utf-8') as f:
                json.dump({'name': 'test server', 'banks': [
                    {'file': 'missing.bank', 'name': 'missing bank'},
                    {'file': 'custom-only.bank', 'size': 999, 'stableBankId': 'custom-id'},
                ]}, f)
            service = server.LanPushServer(port=0, bank_root=root, enable_udp=False)
            try:
                service.start()
                conn = http.client.HTTPConnection('127.0.0.1', service.port, timeout=5)
                try:
                    conn.request('GET', '/')
                    response = conn.getresponse()
                    body = response.read().decode('utf-8')
                    self.assertEqual(response.status, 200)
                    self.assertIn('custom-only', body)
                    self.assertNotIn('missing bank', body)

                    conn.request('GET', '/manifest.json')
                    response = conn.getresponse()
                    self.assertEqual(response.status, 200)
                    manifest = json.loads(response.read())
                    self.assertEqual(manifest['name'], 'test server')
                    self.assertEqual([b['file'] for b in manifest['banks']], ['custom-only.bank'])
                    self.assertEqual(manifest['banks'][0]['size'], 4)
                    self.assertEqual(manifest['banks'][0]['stableBankId'], 'custom-id')

                    os.replace(os.path.join(root, 'custom-only.bank'), os.path.join(root, 'new bank.bank'))
                    conn.request('GET', '/manifest.json')
                    response = conn.getresponse()
                    self.assertEqual(response.status, 200)
                    self.assertEqual([b['file'] for b in json.loads(response.read())['banks']], ['new%20bank.bank'])
                finally:
                    conn.close()
            finally:
                service.stop()

    def test_catalog_ignores_paths_outside_bank_root_and_bad_metadata(self):
        with tempfile.TemporaryDirectory(prefix='quizshell-catalog-') as tmp:
            root = os.path.join(tmp, 'banks')
            os.mkdir(root)
            for name in ['first.bank', 'second.bank']:
                with open(os.path.join(root, name), 'wb') as f:
                    f.write(b'test')
            with open(os.path.join(tmp, 'private.bank'), 'wb') as f:
                f.write(b'secret')
            with open(os.path.join(root, 'manifest.json'), 'w', encoding='utf-8') as f:
                json.dump({'banks': [
                    {'file': '../private.bank', 'name': 'outside'},
                    {'file': 'first.bank', 'count': 'invalid'},
                    {'file': 'second.bank', 'count': 2, 'size': 999},
                    {'file': 'second.bank', 'count': 2}
                ]}, f)
            with patch.object(server, 'ROOT', root):
                items = server.load_bank_catalog()
            self.assertEqual({i['filename'] for i in items}, {'first.bank', 'second.bank'})
            self.assertEqual(len(items), 2)
            self.assertEqual(next(i for i in items if i['filename'] == 'second.bank')['count'], 2)
            self.assertEqual(next(i for i in items if i['filename'] == 'second.bank')['size'], 4)

    def test_parallel_uploads_preserve_every_index_entry(self):
        with tempfile.TemporaryDirectory(prefix='quizshell-sync-') as inbox:
            original_load = server._load_sync_index

            def slow_load():
                records = original_load()
                time.sleep(0.01)
                return records

            with patch.object(server, 'SYNC_INBOX_DIR', inbox), patch.object(server, '_load_sync_index', slow_load):
                with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
                    entries = list(pool.map(lambda i: server.save_sync_upload(
                        json.dumps({'banks': {}, 'device': i}).encode(), f'device-{i}.json'), range(12)))
                saved = original_load()
                self.assertEqual({i['id'] for i in saved}, {i['id'] for i in entries})
                self.assertEqual(len(saved), 12)
                for item in saved:
                    self.assertTrue(os.path.isfile(os.path.join(inbox, item['storedFile'])))


if __name__ == '__main__':
    unittest.main()
