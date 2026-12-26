"""Bounded LAN downloads: only one small Base64 chunk crosses each bridge call."""
import base64
import secrets
import socket
import threading
import urllib.request


class LanBankDownloads:
    CHUNK_BYTES = 256 * 1024
    MAX_BYTES = 256 * 1024 * 1024
    IDLE_SECONDS = 90

    def __init__(self, validate_url, encode_url):
        self._validate = validate_url
        self._encode = encode_url
        self._lock = threading.Lock()
        self._slots = threading.BoundedSemaphore(4)
        self._streams = {}
        self._closed = False

    def open(self, url):
        allowed, reason, _ = self._validate(url)
        if not allowed:
            return {'ok': False, 'error': reason}
        if not self._slots.acquire(blocking=False):
            return {'ok': False, 'error': 'too_many_downloads'}
        response = None
        token = None
        try:
            owner = self

            class SafeRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    allowed, reason, _ = owner._validate(newurl)
                    if not allowed:
                        raise ValueError('redirect_not_allowed: ' + reason)
                    return super().redirect_request(req, fp, code, msg, headers, owner._encode(newurl))

            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), SafeRedirect())
            request = urllib.request.Request(self._encode(url), headers={'Accept-Encoding': 'identity'})
            response = opener.open(request, timeout=30)
            if not 200 <= response.status < 300:
                raise ValueError('HTTP ' + str(response.status))
            length = response.headers.get('Content-Length')
            total = int(length) if length is not None else None
            if total is not None and (total < 0 or total > self.MAX_BYTES):
                raise ValueError('response_too_large')
            token = secrets.token_hex(24)
            state = {'response': response, 'received': 0, 'total': total,
                     'reading': threading.Lock(), 'timer': None, 'generation': 0}
            with self._lock:
                if self._closed:
                    raise ValueError('downloads_closed')
                self._streams[token] = state
                self._arm_timer(token, state)
            return {'ok': True, 'token': token, 'total': total or 0, 'chunk': self.CHUNK_BYTES}
        except Exception as error:
            with self._lock:
                state = self._streams.pop(token, None)
            if state is not None:
                self._release_state(state)
            else:
                self._close_response(response)
                self._slots.release()
            return {'ok': False, 'error': str(error)}

    @staticmethod
    def _close_response(response):
        if response is not None:
            # HTTPResponse.close() can wait on BufferedReader's lock while a
            # different bridge thread is blocked in read(). Wake the socket first.
            try:
                raw = getattr(getattr(response, 'fp', None), 'raw', None)
                connection = getattr(raw, '_sock', None)
                if connection is not None:
                    # On Windows shutdown alone may leave recv waiting until the
                    # peer responds. Detach before closing so BufferedReader's
                    # file reference cannot defer closesocket or double-close it.
                    try:
                        connection.shutdown(socket.SHUT_RDWR)
                    finally:
                        descriptor = connection.detach()
                        if descriptor >= 0:
                            socket.close(descriptor)
            except Exception:
                pass
            try:
                response.close()
            except Exception:
                pass

    def _release_state(self, state):
        if state['timer'] is not None:
            state['timer'].cancel()
        try:
            self._close_response(state['response'])
        finally:
            self._slots.release()

    def _arm_timer(self, token, state):
        if state['timer'] is not None:
            state['timer'].cancel()
        state['generation'] += 1
        timer = threading.Timer(self.IDLE_SECONDS, self._expire, args=(token, state['generation']))
        timer.daemon = True
        state['timer'] = timer
        timer.start()

    def _expire(self, token, generation):
        with self._lock:
            state = self._streams.get(token)
            if state is None or state['generation'] != generation:
                return
            self._streams.pop(token)
        self._release_state(state)

    def read(self, token):
        with self._lock:
            state = self._streams.get(str(token))
        if state is None:
            return {'ok': False, 'error': 'download_not_found'}
        if not state['reading'].acquire(blocking=False):
            return {'ok': False, 'error': 'download_read_in_progress'}
        try:
            raw = state['response'].read(self.CHUNK_BYTES)
            with self._lock:
                if self._streams.get(str(token)) is not state:
                    return {'ok': False, 'error': 'download_canceled'}
            state['received'] += len(raw)
            total = state['total']
            received = state['received']
            if received > self.MAX_BYTES or (total is not None and received > total):
                raise ValueError('response_too_large')
            done = not raw or (total is not None and received == total)
            if done and total is not None and received != total:
                raise ValueError('incomplete_download')
            result = {'ok': True, 'b64': base64.b64encode(raw).decode('ascii'),
                      'received': received, 'total': total or 0, 'done': done}
            if done:
                self.close(token)
            else:
                with self._lock:
                    if self._streams.get(str(token)) is state:
                        self._arm_timer(str(token), state)
            return result
        except Exception as error:
            self.close(token)
            return {'ok': False, 'error': str(error)}
        finally:
            state['reading'].release()

    def close(self, token):
        with self._lock:
            state = self._streams.pop(str(token), None)
        if state is not None:
            self._release_state(state)
        return True

    def close_all(self):
        with self._lock:
            self._closed = True
            tokens = list(self._streams)
        for token in tokens:
            self.close(token)
