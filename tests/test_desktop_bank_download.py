import base64
import hashlib
import io
import os
import sys
import time
import unittest
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from desktop_bank_download import LanBankDownloads


class Response(io.BytesIO):
    status = 200

    def __init__(self, data, length=None):
        super().__init__(data)
        self.headers = {} if length is None else {'Content-Length': str(length)}


class TestLanBankDownloads(unittest.TestCase):
    def setUp(self):
        self.manager = LanBankDownloads(lambda url: (url.startswith('http://192.168.1.2/'), 'blocked', None), lambda url: url)
        self.addCleanup(self.manager.close_all)

    def open_response(self, response):
        with mock.patch('urllib.request.build_opener') as build:
            build.return_value.open.return_value = response
            result = self.manager.open('http://192.168.1.2/test.bank')
        self.assertTrue(result['ok'], result)
        return result['token']

    def test_large_transfer_has_bounded_bridge_chunks(self):
        # 161 MB is deliberately larger than the deferred audit example.
        class LargeResponse:
            status = 200
            headers = {'Content-Length': str(161 * 1024 * 1024)}
            remaining = 161 * 1024 * 1024
            closed = False

            def read(inner, size):
                self.assertLessEqual(size, self.manager.CHUNK_BYTES)
                count = min(size, inner.remaining)
                inner.remaining -= count
                return b'q' * count

            def close(inner):
                inner.closed = True

        response = LargeResponse()
        token = self.open_response(response)
        received = 0
        while True:
            part = self.manager.read(token)
            self.assertTrue(part['ok'], part)
            decoded = base64.b64decode(part['b64'])
            self.assertLessEqual(len(decoded), self.manager.CHUNK_BYTES)
            received += len(decoded)
            self.assertEqual(part['received'], received)
            if part['done']:
                break
        self.assertEqual(received, 161 * 1024 * 1024)
        self.assertTrue(response.closed)
        self.assertFalse(self.manager.read(token)['ok'])

    def test_known_unknown_empty_and_truncated_lengths(self):
        for data, length in [(b'abc', 3), (b'xyz', None), (b'', 0)]:
            token = self.open_response(Response(data, length))
            result = self.manager.read(token)
            self.assertEqual(base64.b64decode(result['b64']), data)
            if not result['done']:
                self.assertTrue(self.manager.read(token)['done'])
        token = self.open_response(Response(b'short', 10))
        self.assertTrue(self.manager.read(token)['ok'])
        result = self.manager.read(token)
        self.assertFalse(result['ok'])
        self.assertEqual(result['error'], 'incomplete_download')

    def test_cancel_and_idle_expiry_release_connections(self):
        response = Response(b'abc', 3)
        token = self.open_response(response)
        self.manager.close(token)
        self.manager.close(token)
        self.assertTrue(response.closed)
        self.manager.IDLE_SECONDS = .03
        response = Response(b'abc', 3)
        self.open_response(response)
        for _ in range(100):
            if response.closed:
                break
            time.sleep(.01)
        self.assertTrue(response.closed)

    def test_target_redirect_size_and_concurrency_limits(self):
        self.assertFalse(self.manager.open('http://127.0.0.1/test.bank')['ok'])
        with mock.patch('urllib.request.build_opener') as build:
            build.return_value.open.return_value = Response(b'', self.manager.MAX_BYTES + 1)
            self.assertEqual(self.manager.open('http://192.168.1.2/test.bank')['error'], 'response_too_large')
            handler = build.call_args.args[1]
            with self.assertRaisesRegex(ValueError, 'redirect_not_allowed'):
                handler.redirect_request(None, None, 302, '', {}, 'http://127.0.0.1/secret.json')
        tokens = [self.open_response(Response(b'abc', 3)) for _ in range(4)]
        self.assertEqual(self.manager.open('http://192.168.1.2/test.bank')['error'], 'too_many_downloads')
        self.manager.close(tokens[0])
        self.open_response(Response(b'abc', 3))

    def test_real_http_transfer_matches_hash_and_rejects_short_body(self):
        payload = b'bank-content-' * 100000

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_GET(self):
                self.send_response(200)
                self.send_header('Content-Length', str(len(payload)))
                self.end_headers()
                self.wfile.write(payload if self.path == '/ok.bank' else payload[:100])

        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        manager = LanBankDownloads(lambda url: (True, '', None), lambda url: url)
        try:
            url = 'http://127.0.0.1:' + str(server.server_port)
            for filename in ['/ok.bank', '/short.bank']:
                token = manager.open(url + filename)['token']
                digest = hashlib.sha256()
                while True:
                    result = manager.read(token)
                    if not result['ok']:
                        break
                    digest.update(base64.b64decode(result['b64']))
                    if result['done']:
                        break
                if filename == '/ok.bank':
                    self.assertTrue(result['ok'], result)
                    self.assertEqual(digest.digest(), hashlib.sha256(payload).digest())
                else:
                    self.assertFalse(result['ok'])
        finally:
            manager.close_all()
            server.shutdown()
            server.server_close()

    def test_stale_idle_callback_cannot_close_a_recently_read_stream(self):
        self.manager.CHUNK_BYTES = 1
        with mock.patch('desktop_bank_download.threading.Timer') as timer:
            token = self.open_response(Response(b'abcd',4))
            old_callback=timer.call_args.args[1]
            old_args=timer.call_args.kwargs.get('args',())
            self.assertTrue(self.manager.read(token)['ok'])
            old_callback(*old_args)
            self.assertTrue(self.manager.read(token)['ok'],'A canceled expiry callback must not close a refreshed connection')

    def test_cleanup_failure_cannot_leak_download_slots(self):
        class CloseError(Response):
            def close(self):
                super().close()
                raise OSError('simulated close failure')
        with mock.patch('urllib.request.build_opener') as build:
            for _ in range(5):
                build.return_value.open.return_value = CloseError(b'',self.manager.MAX_BYTES+1)
                result=self.manager.open('http://192.168.1.2/test.bank')
                self.assertFalse(result['ok'])
                self.assertNotEqual(result['error'],'too_many_downloads')
        token=self.open_response(CloseError(b'a',1))
        self.assertTrue(self.manager.read(token)['ok'])

    def test_cancel_interrupts_an_inflight_socket_read(self):
        sent=threading.Event()
        finish=threading.Event()

        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*_):
                pass

            def do_GET(self):
                self.send_response(200)
                self.send_header('Content-Length','6')
                self.end_headers()
                self.wfile.write(b'abc');self.wfile.flush();sent.set()
                finish.wait(2)

        server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        manager=LanBankDownloads(lambda url:(True,'',None),lambda url:url)
        try:
            token=manager.open('http://127.0.0.1:'+str(server.server_port)+'/slow.bank')['token']
            self.assertTrue(sent.wait(1))
            reading=threading.Thread(target=manager.read,args=(token,),daemon=True)
            reading.start();time.sleep(.03)
            start=time.monotonic()
            manager.close(token)
            elapsed=time.monotonic()-start
            reading.join(1)
            self.assertLess(elapsed,.5,'Cancel must interrupt a blocking read instead of waiting for its socket timeout')
            self.assertFalse(reading.is_alive())
        finally:
            finish.set();manager.close_all();server.shutdown();server.server_close()


if __name__ == '__main__':
    unittest.main()
