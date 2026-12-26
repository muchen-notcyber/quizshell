# -*- coding: utf-8 -*-
"""Windows 桌面端局域网 / 手机个人热点双向同步服务与 Gzip 安全解压模块。"""

import gzip
import io
import json
import queue
import re
import secrets
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from desktop import _resolve_app_attr
from desktop.network import (
    _drain_small_request_body,
    _get_desktop_device_name,
    _is_allowed_lan_proxy_url,
    get_lan_ips,
)

LAN_SYNC_ORIGIN_RE = re.compile(
    r'^(https://app\.quizshell\.local|https?://(127\.0\.0\.1|localhost|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?)$',
    re.IGNORECASE
)


def _gunzip_limited(raw_bytes, max_bytes=50 * 1024 * 1024):
    """安全限流解压 Gzip 字节流，防止恶意压缩炸弹导致内存溢出。"""
    if not raw_bytes:
        return b''
    out = bytearray()
    with gzip.GzipFile(fileobj=io.BytesIO(raw_bytes), mode='rb') as gf:
        while True:
            chunk = gf.read(65536)
            if not chunk:
                break
            if len(out) + len(chunk) > max_bytes:
                raise ValueError('payload_too_large')
            out.extend(chunk)
    return bytes(out)


class _LanSyncHttpHandler(BaseHTTPRequestHandler):
    """处理局域网双端同步 HTTP 握手与加密负载交换请求。"""

    def setup(self):
        super().setup()
        try:
            self.connection.settimeout(15.0)
        except Exception:
            pass

    def _send_cors_and_json(self, status, body_text, content_type='application/json; charset=utf-8', extra_headers=None):
        try:
            body = body_text.encode('utf-8') if isinstance(body_text, str) else (body_text or b'')
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(body)))
            origin = (self.headers.get('Origin') or '').strip()
            origin_re = _resolve_app_attr('LAN_SYNC_ORIGIN_RE', LAN_SYNC_ORIGIN_RE)
            if origin and origin_re.match(origin):
                self.send_header('Access-Control-Allow-Origin', origin)
                self.send_header('Vary', 'Origin')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Quiz-Pin, Content-Encoding, X-Quiz-Encoding, X-Quiz-Accept-Gzip')
            self.send_header('Access-Control-Expose-Headers', 'X-Quiz-Encoding')
            self.send_header('Access-Control-Allow-Private-Network', 'true')
            self.send_header('Cache-Control', 'no-store')
            if isinstance(extra_headers, dict):
                for hk, hv in extra_headers.items():
                    self.send_header(str(hk), str(hv))
            self.end_headers()
            if body:
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return

    def do_OPTIONS(self):
        self._send_cors_and_json(204, b'', 'text/plain')

    def do_GET(self):
        req_path = urllib.parse.urlsplit(self.path).path
        if req_path == '/quizshell-sync/ping':
            mgr = getattr(self.server, 'sync_mgr', None)
            is_quick = False
            tok = ''
            if mgr is not None:
                with mgr.lock:
                    current = mgr.active and mgr.server is self.server
                    is_quick = current and mgr.quick_mode
                    tok = mgr.token if current else ''
            self._send_cors_and_json(200, json.dumps({
                "ok": True,
                "app": "QuizShellSync",
                "v": 2,
                "gzip": True,
                "quick": is_quick,
                "device": _get_desktop_device_name(),
                "token": tok
            }, ensure_ascii=False))
            return
        self._send_cors_and_json(404, json.dumps({"ok": False, "error": "not_found"}))

    def _handle_ask(self, mgr):
        raw_cl = self.headers.get('Content-Length')
        try:
            length = int(raw_cl) if raw_cl is not None else 0
        except ValueError:
            self._send_cors_and_json(400, json.dumps({"ok": False, "error": "invalid_length"}))
            return
        if length < 0 or length > 65536:
            _drain_small_request_body(self)
            self._send_cors_and_json(400, json.dumps({"ok": False, "error": "invalid_body"}))
            return
        raw_body = self.rfile.read(length) if length > 0 else b'{}'
        peer_device = '未知设备'
        try:
            obj = json.loads(raw_body.decode('utf-8'))
            d = str((obj or {}).get('device') or '').strip()
            if d:
                peer_device = d[:64]
        except Exception:
            pass

        reject_resp = None
        auth_pin = ''
        with mgr.lock:
            if not mgr.active or mgr.server is not self.server or not mgr.quick_mode:
                reject_resp = (403, json.dumps({"ok": False, "error": "quick_not_active"}))
            elif time.time() > mgr.expire_at:
                reject_resp = (403, json.dumps({"ok": False, "error": "session_expired"}))
            else:
                auth_pin = mgr.pin
        if reject_resp is not None:
            self._send_cors_and_json(reject_resp[0], reject_resp[1])
            return

        approved, err_code = mgr.wait_ask_decision(peer_device, timeout_sec=30.0, owner=self.server)
        # 用户确认时，原监听可能已过期或重开，不能再回传旧配对码。
        if approved:
            with mgr.lock:
                if mgr.server is not self.server or not mgr.active or not mgr.quick_mode:
                    approved, err_code = False, 'stopped'
                elif time.time() > mgr.expire_at:
                    approved, err_code = False, 'session_expired'
        if approved and auth_pin:
            self._send_cors_and_json(200, json.dumps({
                "ok": True,
                "approved": True,
                "pin": auth_pin,
                "device": _get_desktop_device_name()
            }, ensure_ascii=False))
        else:
            status = 409 if err_code == 'busy' else 403
            self._send_cors_and_json(status, json.dumps({
                "ok": False,
                "approved": False,
                "error": err_code or "rejected"
            }))

    def do_POST(self):
        req_path = urllib.parse.urlsplit(self.path).path
        mgr = getattr(self.server, 'sync_mgr', None)
        if req_path == '/quizshell-sync/ask':
            if mgr is None:
                _drain_small_request_body(self)
                self._send_cors_and_json(503, json.dumps({"ok": False, "error": "stopped"}))
                return
            self._handle_ask(mgr)
            return
        if req_path != '/quizshell-sync/exchange':
            _drain_small_request_body(self)
            self._send_cors_and_json(404, json.dumps({"ok": False, "error": "not_found"}))
            return

        if mgr is None:
            _drain_small_request_body(self)
            self._send_cors_and_json(503, json.dumps({"ok": False, "error": "stopped"}))
            return

        te = (self.headers.get('Transfer-Encoding') or '').lower()
        raw_cl = self.headers.get('Content-Length')
        if 'chunked' in te or raw_cl is None:
            self._send_cors_and_json(411, json.dumps({"ok": False, "error": "length_required"}))
            return
        try:
            length = int(raw_cl)
        except ValueError:
            self._send_cors_and_json(400, json.dumps({"ok": False, "error": "invalid_length"}))
            return
        if length < 0 or length > 50 * 1024 * 1024:
            _drain_small_request_body(self)
            self._send_cors_and_json(413, json.dumps({"ok": False, "error": "payload_too_large"}))
            return

        req_pin = (self.headers.get('X-Quiz-Pin') or '').strip()
        reject_resp = None
        local_resp = '{}'
        with mgr.lock:
            if not mgr.active or mgr.server is not self.server:
                reject_resp = (503, json.dumps({"ok": False, "error": "stopped"}))
            else:
                now_ts = time.time()
                if now_ts > mgr.expire_at:
                    reject_resp = (403, json.dumps({"ok": False, "error": "session_expired"}))
                elif mgr.pin_locked_until > now_ts:
                    reject_resp = (429, json.dumps({"ok": False, "error": "too_many_attempts"}))
                elif not mgr.pin or req_pin != mgr.pin:
                    mgr.pin_fail_count += 1
                    if mgr.pin_fail_count >= 5:
                        mgr.pin_locked_until = now_ts + 30.0
                    reject_resp = (403, json.dumps({"ok": False, "error": "pin_mismatch"}))
                else:
                    mgr.pin_fail_count = 0
                    mgr.pin_locked_until = 0.0
                    local_resp = mgr.local_payload or '{}'
        if reject_resp is not None:
            _drain_small_request_body(self)
            self._send_cors_and_json(reject_resp[0], reject_resp[1])
            return

        try:
            self.connection.settimeout(120.0)
        except Exception:
            pass

        try:
            raw_body = self.rfile.read(length)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return
        if len(raw_body) != length:
            self._send_cors_and_json(400, json.dumps({"ok": False, "error": "incomplete_body"}))
            return
        req_enc = (self.headers.get('X-Quiz-Encoding') or self.headers.get('Content-Encoding') or '').lower()
        accept_gzip = (self.headers.get('X-Quiz-Accept-Gzip') or '').strip() == '1'
        if 'gzip' in req_enc or raw_body[:2] == b'\x1f\x8b':
            try:
                raw_body = _gunzip_limited(raw_body, 50 * 1024 * 1024)
            except ValueError:
                self._send_cors_and_json(413, json.dumps({"ok": False, "error": "payload_too_large"}))
                return
            except Exception:
                self._send_cors_and_json(400, json.dumps({"ok": False, "error": "invalid_gzip"}))
                return
        try:
            received_text = raw_body.decode('utf-8')
        except Exception:
            self._send_cors_and_json(400, json.dumps({"ok": False, "error": "invalid_utf8"}))
            return

        # 读取和解压期间主机可能已重开。写入与确认必须属于接收该请求的监听实例。
        with mgr.lock:
            if not mgr.active or mgr.server is not self.server:
                reject_resp = (503, json.dumps({"ok": False, "error": "stopped"}))
            elif time.time() > mgr.expire_at:
                reject_resp = (403, json.dumps({"ok": False, "error": "session_expired"}))
            else:
                mgr.received_payload = received_text
        if reject_resp is not None:
            self._send_cors_and_json(*reject_resp)
            return
        if accept_gzip and local_resp:
            try:
                gz_resp = gzip.compress(local_resp.encode('utf-8'), compresslevel=6)
                self._send_cors_and_json(
                    200,
                    gz_resp,
                    content_type='application/octet-stream',
                    extra_headers={'X-Quiz-Encoding': 'gzip'}
                )
                return
            except Exception:
                pass
        self._send_cors_and_json(200, local_resp)

    def log_message(self, format, *args):
        pass


class _LanSyncManager:
    """Windows 端局域网 / 手机热点双向同步服务管理器。"""

    def __init__(self):
        self._op_lock = threading.Lock()
        self.lock = threading.Lock()
        self.ask_cond = threading.Condition()
        self.server = None
        self.thread = None
        self.active = False
        self.quick_mode = False
        self.token = ''
        self.pin = ''
        self.local_payload = '{}'
        self.received_payload = None
        self.expire_at = 0.0
        self.pin_fail_count = 0
        self.pin_locked_until = 0.0
        self.pending_ask_id = None
        self.pending_ask_device = ''
        self.pending_ask_decision = 0  # 0=等待 1=允许 -1=拒绝
        self._discover_lock = threading.Lock()
        self._discover_cancel = None

    def start(self, payload_json, quick_mode=False):
        """串行启停并启动本地局域网双向同步监听服务。"""
        with self._op_lock:
            self._stop_locked()
            srv = None
            for p in list(range(28795, 28806)) + [0]:
                try:
                    srv = ThreadingHTTPServer(('0.0.0.0', p), _LanSyncHttpHandler)
                    break
                except OSError:
                    continue
            if srv is None:
                return {"ok": False, "error": "无法创建本地同步监听端口"}

            srv.sync_mgr = self
            pin = secrets.token_hex(8) if quick_mode else str(1000 + secrets.randbelow(9000))
            token = secrets.token_hex(8)
            ttl_sec = 120.0 if quick_mode else 600.0
            with self.lock:
                self.server = srv
                self.active = True
                self.quick_mode = bool(quick_mode)
                self.token = token
                self.pin = pin
                self.local_payload = payload_json if payload_json else '{}'
                self.received_payload = None
                self.expire_at = time.time() + ttl_sec
                self.pin_fail_count = 0
                self.pin_locked_until = 0.0
                self.thread = threading.Thread(target=srv.serve_forever, daemon=True)
                self.thread.start()
            with self.ask_cond:
                self.pending_ask_id = None
                self.pending_ask_device = ''
                self.pending_ask_decision = 0

            lan_ip_fn = _resolve_app_attr('get_lan_ips', get_lan_ips)
            ips = lan_ip_fn()
            primary_ip = ips[0] if ips else '127.0.0.1'
            port = srv.server_address[1]
            return {
                "ok": True,
                "quick": bool(quick_mode),
                "device": _get_desktop_device_name(),
                "token": token,
                "pin": pin,
                "port": port,
                "ip": primary_ip,
                "ips": ips,
                "url": f"http://{primary_ip}:{port}"
            }

    def wait_ask_decision(self, peer_device, timeout_sec=30.0, owner=None):
        req_id = f"ask_{int(time.time() * 1000)}_{secrets.randbelow(9000) + 1000}"
        with self.ask_cond:
            if owner is not None and self.server is not owner:
                return False, 'stopped'
            if self.pending_ask_id is not None and self.pending_ask_decision == 0:
                return False, 'busy'
            self.pending_ask_id = req_id
            self.pending_ask_device = peer_device or '未知设备'
            self.pending_ask_decision = 0
            deadline = time.time() + timeout_sec
            while self.pending_ask_decision == 0 and self.pending_ask_id == req_id:
                remain = deadline - time.time()
                if remain <= 0:
                    break
                self.ask_cond.wait(remain)
            decision = self.pending_ask_decision if self.pending_ask_id == req_id else -1
            if self.pending_ask_id == req_id:
                self.pending_ask_id = None
                self.pending_ask_device = ''
                self.pending_ask_decision = 0
        if decision == 1:
            return True, ''
        return False, ('rejected' if decision == -1 else 'timeout')

    def poll_request(self):
        with self.ask_cond:
            if not self.pending_ask_id or self.pending_ask_decision != 0:
                return ''
            return json.dumps({
                "id": self.pending_ask_id,
                "device": self.pending_ask_device or '未知设备'
            }, ensure_ascii=False)

    def respond_request(self, req_id, allow):
        with self.ask_cond:
            if not self.pending_ask_id:
                return False
            if req_id and req_id != self.pending_ask_id:
                return False
            self.pending_ask_decision = 1 if allow else -1
            self.ask_cond.notify_all()
            return True

    def poll(self):
        with self.lock:
            if self.received_payload is None:
                return ""
            data = self.received_payload
            self.received_payload = None
            return data

    def _stop_locked(self):
        """在持有 _op_lock 情况下安全关闭同步 HTTP 服务并唤醒等待线程。"""
        self.cancel_discover()
        with self.lock:
            srv = self.server
            self.server = None
            self.thread = None
            self.active = False
            self.quick_mode = False
            self.token = ''
            self.pin = ''
            self.local_payload = '{}'
            self.received_payload = None
            self.expire_at = 0.0
        with self.ask_cond:
            self.pending_ask_id = None
            self.pending_ask_device = ''
            self.pending_ask_decision = -1
            self.ask_cond.notify_all()
        if srv is not None:
            try:
                srv.shutdown()
                srv.server_close()
            except Exception:
                pass

    def cancel_discover(self):
        """取消当前正在进行的后台局域网探测，避免线程与桥接调用堆积。"""
        with self._discover_lock:
            ev = self._discover_cancel
            self._discover_cancel = None
        if ev is not None:
            ev.set()
        return True

    def discover_quick_peer(self, candidates, exclude_token='', timeout_ms=450):
        """在 Python 后台受限线程池中执行可取消的一键同步对端探测，避免塞满 pywebview 桥接通道。"""
        self.cancel_discover()
        seen = set()
        targets = []
        for raw in (candidates if isinstance(candidates, (list, tuple)) else []):
            base = str(raw or '').strip().rstrip('/')
            if not base or base in seen:
                continue
            ping_url = base + '/quizshell-sync/ping'
            ok_url, _, _ = _is_allowed_lan_proxy_url(ping_url)
            if not ok_url:
                continue
            seen.add(base)
            targets.append((base, ping_url))
            if len(targets) >= 1200:
                break
        if not targets:
            return None

        cancel_ev = threading.Event()
        with self._discover_lock:
            self._discover_cancel = cancel_ev

        timeout_sec = max(0.15, min(1.5, float(timeout_ms or 450) / 1000.0))
        work_q = queue.Queue()
        for item in targets:
            work_q.put(item)

        hit_holder = [None]
        hit_lock = threading.Lock()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        done_ev = threading.Event()
        remaining = [min(12, len(targets))]
        ex_tok = str(exclude_token or '')

        def _worker():
            try:
                while not cancel_ev.is_set() and hit_holder[0] is None:
                    try:
                        base_url, ping_url = work_q.get_nowait()
                    except queue.Empty:
                        break
                    try:
                        req = urllib.request.Request(ping_url, method='GET', headers={'Cache-Control': 'no-store'})
                        with opener.open(req, timeout=timeout_sec) as resp:
                            if resp.status != 200:
                                continue
                            raw_body = resp.read(65536)
                        obj = json.loads(raw_body.decode('utf-8', errors='replace'))
                        if (
                            isinstance(obj, dict)
                            and obj.get('ok') is True
                            and obj.get('app') == 'QuizShellSync'
                            and obj.get('quick') is True
                        ):
                            peer_tok = str(obj.get('token') or '')
                            if ex_tok and peer_tok and peer_tok == ex_tok:
                                continue
                            with hit_lock:
                                if hit_holder[0] is None and not cancel_ev.is_set():
                                    hit_holder[0] = {
                                        'url': base_url,
                                        'device': str(obj.get('device') or '附近设备'),
                                        'token': peer_tok,
                                        'gzip': bool(obj.get('gzip')),
                                    }
                                    cancel_ev.set()
                                    done_ev.set()
                    except Exception:
                        continue
            finally:
                with hit_lock:
                    remaining[0] -= 1
                    if remaining[0] <= 0:
                        done_ev.set()

        worker_count = remaining[0]
        for _ in range(worker_count):
            threading.Thread(target=_worker, daemon=True).start()

        try:
            done_ev.wait(timeout=max(5.0, min(25.0, (len(targets) / max(1, worker_count)) * timeout_sec + 2.0)))
        finally:
            cancel_ev.set()
            with self._discover_lock:
                if self._discover_cancel is cancel_ev:
                    self._discover_cancel = None

        return hit_holder[0]

    def stop(self):
        """串行停止本地同步监听服务，防止并发启停竞态。"""
        with self._op_lock:
            self._stop_locked()


_LAN_SYNC_MGR = _LanSyncManager()
