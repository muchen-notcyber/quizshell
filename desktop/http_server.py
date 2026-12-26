# -*- coding: utf-8 -*-
"""桌面端回退本地 HTTP 静态服务器与接口路由模块。"""

import json
import os
import posixpath
import re
import socket
import sys
import threading
import time
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import desktop_security
from desktop import _resolve_app_attr
from desktop.bridge_js import build_desktop_bridge_js
from desktop.migration import (
    MIGRATION_EXPORT_HTML,
    append_migration_staging_fragment,
    append_migration_staging_lines,
    begin_migration_staging,
    finish_migration_staging,
)
from desktop.network import _drain_small_request_body, _get_desktop_device_name, get_lan_ips

MAX_JSON_BODY_BYTES = 2 * 1024 * 1024
LOCAL_ORIGIN_RE = re.compile(
    r'^https?://(127\.0\.0\.1|localhost)(:\d+)?$|^https://app\.quizshell\.local$',
    re.IGNORECASE
)
BLOCKED_TOP_DIRS = {
    'tools', 'tests', 'admin', 'android', 'activation_data', '.git', '.github',
    '__pycache__', 'source_backup', 'raw_data', 'logs', 'brands', 'docs',
    'release', 'converted', 'sample', 'models', 'node_modules', '题库包', '.zcode'
}
BLOCKED_EXTENSIONS = {
    '.py', '.pyc', '.pyo', '.pyd', '.ps1', '.bat', '.cmd', '.sh',
    '.key', '.pem', '.crt', '.pfx', '.sqlite', '.db', '.log',
    '.apk', '.exe', '.spec', '.md', '.zip', '.map', '.ts', '.onnx', '.bin'
}
BLOCKED_ROOT_FILES = {
    'package.json', 'package-lock.json', '激活码生成器.html', '.editorconfig', '.gitignore'
}


def is_forbidden_static_path(raw_path, www_dir=None):
    """校验静态资源请求路径，拦截路径穿越、NTFS ADS (`::$DATA`)、非前端目录与敏感配置/密钥文件。"""
    base_www = www_dir or _resolve_app_attr('WWW_DIR')
    raw_subpath = urllib.parse.urlsplit(str(raw_path or '')).path
    url_path = urllib.parse.unquote(raw_subpath)
    if '\\' in raw_subpath or '\\' in url_path or '\x00' in raw_subpath or '\x00' in url_path:
        return True
    if ':' in raw_subpath or ':' in url_path:
        return True
    if any(ord(ch) < 32 for ch in url_path):
        return True
    raw_parts = [p for p in url_path.split('/') if p != '']
    for seg in raw_parts:
        if seg in ('..', '.') or seg.startswith('.') or ':' in seg:
            return True
        if seg != seg.rstrip(' .'):
            return True
    norm = posixpath.normpath('/' + url_path.lstrip('/'))
    parts = [p for p in norm.split('/') if p]
    if not parts:
        return False
    if any(p.startswith('.') or p in ('..', '.') or ':' in p or p != p.rstrip(' .') for p in parts):
        return True
    top_clean = parts[0].rstrip(' .').lower()
    if top_clean in BLOCKED_TOP_DIRS:
        return True
    if len(parts) == 1 and top_clean in BLOCKED_ROOT_FILES:
        return True
    last_clean = parts[-1].rstrip(' .').lower()
    if last_clean.endswith('.key.json'):
        return True
    ext = os.path.splitext(last_clean)[1].lower()
    if ext in BLOCKED_EXTENSIONS:
        return True
    abs_target = os.path.abspath(os.path.join(base_www, *parts))
    abs_root = os.path.abspath(base_www)
    if abs_target != abs_root and not abs_target.startswith(abs_root + os.sep):
        return True
    return False


def _read_post_body_limit(handler, max_bytes=MAX_JSON_BODY_BYTES):
    raw_len = handler.headers.get('Content-Length', '0')
    try:
        length = int(raw_len)
    except ValueError:
        return None, 400
    if length < 0 or length > max_bytes:
        return None, 413 if length > max_bytes else 400
    return handler.rfile.read(length), None


class QuizShellHttpHandler(SimpleHTTPRequestHandler):
    """回退 HTTP 端口模式下的静态文件与原生能力接口处理器。"""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=_resolve_app_attr('WWW_DIR'), **kwargs)

    def end_headers(self):
        origin = self.headers.get('Origin', '')
        if origin and LOCAL_ORIGIN_RE.match(origin):
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
        super().end_headers()

    def _send_json(self, status, payload):
        try:
            body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return

    def _read_post_body(self):
        raw_len = self.headers.get('Content-Length', '0')
        try:
            length = int(raw_len)
        except ValueError:
            return None, 400
        if length < 0 or length > MAX_JSON_BODY_BYTES:
            return None, 413 if length > MAX_JSON_BODY_BYTES else 400
        return self.rfile.read(length), None

    def _check_local_post_origin(self):
        origin = (self.headers.get('Origin') or '').strip()
        if origin and not LOCAL_ORIGIN_RE.match(origin):
            return False
        sfs = (self.headers.get('Sec-Fetch-Site') or '').strip().lower()
        if sfs and sfs not in ('same-origin', 'none'):
            return False
        return True

    def _is_forbidden_static_path(self, raw_path):
        return is_forbidden_static_path(raw_path, _resolve_app_attr('WWW_DIR'))

    def do_POST(self):
        if not self._check_local_post_origin():
            _drain_small_request_body(self)
            self._send_json(403, {"ok": False, "error": "forbidden origin"})
            return
        req_path = urllib.parse.urlsplit(self.path).path

        if req_path == '/__api/save_activation':
            raw, err_code = self._read_post_body()
            if err_code:
                self._send_json(err_code, {"ok": False, "error": "invalid body"})
                return
            try:
                body = raw.decode('utf-8').strip()
                saved = _resolve_app_attr('save_activation_text')(body)
                if not saved:
                    self._send_json(403, {"ok": False, "error": "activation rejected"})
                    return
                self._send_json(200, {"ok": True})
                return
            except ValueError:
                self._send_json(400, {"ok": False, "error": "invalid activation json"})
                return
            except Exception as err:
                sys.stderr.write(f'[desktop_app] save_activation failed: {err}\n')
                self._send_json(500, {"ok": False, "error": "save failed"})
                return

        if req_path == '/__api/sherpa/load_voice':
            raw, err_code = self._read_post_body()
            if err_code:
                self._send_json(err_code, {"ok": False})
                return
            try:
                body = json.loads(raw.decode('utf-8'))
                voice_id = body.get('voiceId')
                ok = _resolve_app_attr('get_sherpa_mgr')().load_voice(voice_id)
                self._send_json(200, {"ok": ok})
                return
            except Exception:
                self._send_json(500, {"ok": False})
                return

        if req_path == '/__api/sherpa/download_voice':
            raw, err_code = self._read_post_body()
            if err_code:
                self._send_json(err_code, {"ok": False})
                return
            try:
                body = json.loads(raw.decode('utf-8'))
                voice_id = body.get('voiceId')
                ok = _resolve_app_attr('get_sherpa_mgr')().download_voice(voice_id)
                self._send_json(200, {"ok": ok})
                return
            except Exception:
                self._send_json(500, {"ok": False})
                return

        if req_path == '/__api/sherpa/delete_voice':
            raw, err_code = self._read_post_body()
            if err_code:
                self._send_json(err_code, {"ok": False})
                return
            try:
                body = json.loads(raw.decode('utf-8'))
                voice_id = body.get('voiceId')
                ok = _resolve_app_attr('get_sherpa_mgr')().delete_voice(voice_id)
                self._send_json(200, {"ok": ok})
                return
            except Exception:
                self._send_json(500, {"ok": False})
                return

        if req_path == '/__api/sherpa/synthesize':
            raw, err_code = self._read_post_body()
            if err_code:
                self._send_json(err_code, {"ok": False})
                return
            try:
                body = json.loads(raw.decode('utf-8'))
                text = body.get('text', '')
                speed = float(body.get('speed', 0.85))
                wav_data = _resolve_app_attr('get_sherpa_mgr')().synthesize(text, speed)
                if wav_data:
                    try:
                        self.send_response(200)
                        self.send_header('Content-Type', 'audio/wav')
                        self.send_header('Content-Length', str(len(wav_data)))
                        self.end_headers()
                        self.wfile.write(wav_data)
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                        pass
                    return
                self._send_json(500, {"ok": False, "error": "synthesize failed"})
                return
            except Exception:
                self._send_json(500, {"ok": False})
                return

        if req_path == '/__api/pending_import/consume':
            token = 0
            try:
                raw, err_code = self._read_post_body()
                if not err_code and raw:
                    body = json.loads(raw.decode('utf-8'))
                    if isinstance(body, dict):
                        token = int(body.get('token') or 0)
            except Exception:
                pass
            ok_c = _resolve_app_attr('consume_pending_import')(token)
            self._send_json(200, {"ok": bool(ok_c)})
            return

        if req_path == '/__api/wakeup_import':
            origin = self.headers.get('Origin', '')
            if origin and not LOCAL_ORIGIN_RE.match(origin):
                self._send_json(403, {"ok": False, "error": "forbidden origin"})
                return
            raw, err_code = self._read_post_body()
            if err_code:
                self._send_json(err_code, {"ok": False, "error": "invalid body"})
                return
            handled = False
            try:
                body = json.loads(raw.decode('utf-8')) if raw else {}
                fp = (body.get('filePath') or '').strip() if isinstance(body, dict) else ''
                handled = _resolve_app_attr('_handle_wakeup_request')(fp)
            except Exception:
                pass
            self._send_json(200, {"ok": True, "pendingImport": bool(handled)})
            return

        lan_mgr = _resolve_app_attr('_LAN_SYNC_MGR')
        if req_path in ('/__api/lan_sync/start', '/__api/lan_sync/start_quick'):
            raw, err_code = _read_post_body_limit(self, 50 * 1024 * 1024)
            if err_code:
                self._send_json(err_code, {"ok": False, "error": "payload too large or invalid"})
                return
            try:
                body_str = raw.decode('utf-8') if raw else '{}'
                obj = json.loads(body_str)
                payload_json = obj.get('payload', '{}') if isinstance(obj, dict) else body_str
                if not isinstance(payload_json, str):
                    payload_json = json.dumps(payload_json, ensure_ascii=False)
                res = lan_mgr.start(payload_json, quick_mode=(req_path == '/__api/lan_sync/start_quick'))
                self._send_json(200, res)
                return
            except Exception as e:
                self._send_json(500, {"ok": False, "error": str(e)})
                return

        if req_path == '/__api/lan_sync/poll_request':
            data = lan_mgr.poll_request()
            raw_out = data.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(raw_out)))
            self.end_headers()
            if raw_out:
                self.wfile.write(raw_out)
            return

        if req_path == '/__api/lan_sync/respond_request':
            raw, err_code = _read_post_body_limit(self, 65536)
            if err_code:
                self._send_json(err_code, {"ok": False})
                return
            try:
                obj = json.loads(raw.decode('utf-8') if raw else '{}')
                ok = lan_mgr.respond_request(str(obj.get('id') or ''), bool(obj.get('allow')))
                self._send_json(200, {"ok": ok})
            except Exception as e:
                self._send_json(500, {"ok": False, "error": str(e)})
            return

        if req_path == '/__api/lan_sync/poll':
            data = lan_mgr.poll()
            raw_out = data.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.send_header('Content-Length', str(len(raw_out)))
            self.end_headers()
            if raw_out:
                self.wfile.write(raw_out)
            return

        if req_path == '/__api/lan_sync/stop':
            lan_mgr.stop()
            self._send_json(200, {"ok": True})
            return

        if req_path in ('/__api/migration/begin', '/__api/migration/append', '/__api/migration/append_chunk', '/__api/migration/finish'):
            origin = self.headers.get('Origin', '')
            if origin and not LOCAL_ORIGIN_RE.match(origin):
                self._send_json(403, {"ok": False, "error": "forbidden origin"})
                return
            raw, err_code = _read_post_body_limit(self, 32 * 1024 * 1024)
            if err_code:
                self._send_json(err_code, {"ok": False, "error": "invalid migration payload"})
                return
            try:
                body = json.loads(raw.decode('utf-8')) if raw else {}
                if req_path.endswith('/begin'):
                    begin_migration_staging(body)
                    self._send_json(200, {"ok": True})
                elif req_path.endswith('/append'):
                    items = body.get('items', []) if isinstance(body, dict) else []
                    cnt = append_migration_staging_lines(items)
                    self._send_json(200, {"ok": True, "count": cnt})
                elif req_path.endswith('/append_chunk'):
                    cnt = append_migration_staging_fragment(body.get('text'))
                    self._send_json(200, {"ok": True, "count": cnt})
                else:
                    summary = finish_migration_staging(body)
                    self._send_json(200, {"ok": True, "summary": summary})
                return
            except Exception as e:
                self._send_json(500, {"ok": False, "error": str(e)})
                return

        if req_path == '/__api/exit_app':
            self._send_json(200, {"ok": True})
            win = _resolve_app_attr('_APP_WINDOW', None)
            if win is not None:
                threading.Timer(0.05, lambda: win.destroy()).start()
            return

        self._send_json(404, {"ok": False, "error": "not found"})

    def do_HEAD(self):
        clean_path = urllib.parse.urlsplit(self.path).path
        if clean_path.startswith('/__api/'):
            self.send_response(404)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        if self._is_forbidden_static_path(self.path):
            self.send_response(403)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        www_dir = _resolve_app_attr('WWW_DIR')
        builtin_www = _resolve_app_attr('BUILTIN_WWW_DIR')
        if clean_path in ('', '/', '/index.html'):
            raw_html_bytes, _mime = desktop_security.read_www_asset_bytes(www_dir, builtin_www, 'index.html')
            if raw_html_bytes is not None:
                try:
                    html = raw_html_bytes.decode('utf-8')
                    inject = '<script>\n' + build_desktop_bridge_js() + '\n</script>'
                    idx = html.find('<head>')
                    html = (html[:idx + 6] + '\n' + inject + html[idx + 6:]) if idx >= 0 else (inject + html)
                    body_len = len(html.encode('utf-8'))
                except Exception:
                    body_len = len(raw_html_bytes)
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(body_len))
                self.end_headers()
                return
            self.send_response(404)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        rel_static = urllib.parse.unquote(clean_path).lstrip('/')
        asset_bytes, asset_mime = desktop_security.read_www_asset_bytes(www_dir, builtin_www, rel_static)
        if asset_bytes is not None:
            self.send_response(200)
            self.send_header('Content-Type', asset_mime)
            self.send_header('Content-Length', str(len(asset_bytes)))
            self.end_headers()
            return
        self.send_response(404)
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        clean_path = parsed.path

        if clean_path.startswith('/__api/') and not self._check_local_post_origin():
            self._send_json(403, {"ok": False, "error": "forbidden origin"})
            return

        if clean_path == '/__api/ping':
            self._send_json(200, {"ok": True, "app": "QuizShell", "pid": os.getpid()})
            return

        if clean_path == '/__api/device_name':
            raw_name = _get_desktop_device_name().encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.send_header('Content-Length', str(len(raw_name)))
            self.end_headers()
            self.wfile.write(raw_name)
            return

        if clean_path == '/__api/lan_hint':
            ips = _resolve_app_attr('get_lan_ips', get_lan_ips)()
            if not ips:
                self._send_json(200, {"ip": "", "ips": []})
            else:
                self._send_json(200, {"ip": ips[0], "ips": ips})
            return

        if clean_path == '/__api/get_activation':
            act_file = _resolve_app_attr('ACTIVATION_FILE')
            try:
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                if os.path.exists(act_file):
                    try:
                        with open(act_file, 'rb') as f:
                            data = f.read().strip()
                        if data:
                            self.send_header('Content-Length', str(len(data)))
                            self.end_headers()
                            self.wfile.write(data)
                            return
                    except Exception:
                        pass
                self.send_header('Content-Length', '4')
                self.end_headers()
                self.wfile.write(b'null')
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            return

        if clean_path == '/__api/sherpa/status':
            try:
                st_data = json.dumps(_resolve_app_attr('get_sherpa_mgr')().get_status_dict(), ensure_ascii=False).encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(st_data)))
                self.end_headers()
                self.wfile.write(st_data)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            return

        if clean_path == '/__api/pending_import/info':
            try:
                info_json = _resolve_app_attr('get_pending_import_info_json')()
                raw = info_json.encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            return

        if clean_path == '/__api/pending_import/chunk':
            qs = urllib.parse.parse_qs(parsed.query)
            try:
                off = int((qs.get('offset') or ['0'])[0])
                length = int((qs.get('len') or ['262143'])[0])
                token = int((qs.get('token') or ['0'])[0])
            except ValueError:
                self.send_response(400)
                self.end_headers()
                return
            try:
                b64 = _resolve_app_attr('read_pending_import_chunk_b64')(off, length, token).encode('ascii')
                self.send_response(200)
                self.send_header('Content-Type', 'text/plain; charset=ascii')
                self.send_header('Content-Length', str(len(b64)))
                self.end_headers()
                self.wfile.write(b64)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            return

        if clean_path.startswith('/__api/'):
            self._send_json(404, {"ok": False, "error": "not found"})
            return

        if self._is_forbidden_static_path(self.path):
            try:
                self.send_response(403)
                self.send_header('Content-Length', '0')
                self.end_headers()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            return

        if clean_path == '/__migration_export.html':
            try:
                body = MIGRATION_EXPORT_HTML.encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            return

        www_dir = _resolve_app_attr('WWW_DIR')
        builtin_www = _resolve_app_attr('BUILTIN_WWW_DIR')

        if clean_path in ('', '/', '/index.html'):
            raw_html_bytes, _mime = desktop_security.read_www_asset_bytes(www_dir, builtin_www, 'index.html')
            if raw_html_bytes is not None:
                try:
                    html = raw_html_bytes.decode('utf-8')
                    inject = '<script>\n' + build_desktop_bridge_js() + '\n</script>'
                    idx = html.find('<head>')
                    if idx >= 0:
                        html = html[:idx + 6] + '\n' + inject + html[idx + 6:]
                    else:
                        html = inject + html

                    body = html.encode('utf-8')
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/html; charset=utf-8')
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    return
                except Exception as err:
                    sys.stderr.write(f'[desktop_app] index.html inject failed: {err}\n')
        try:
            rel_static = urllib.parse.unquote(clean_path).lstrip('/')
            asset_bytes, asset_mime = desktop_security.read_www_asset_bytes(www_dir, builtin_www, rel_static)
            if asset_bytes is not None:
                self.send_response(200)
                self.send_header('Content-Type', asset_mime)
                self.send_header('Content-Length', str(len(asset_bytes)))
                self.end_headers()
                self.wfile.write(asset_bytes)
                return
            self.send_error(404, 'File not found')
            return
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return

    def log_message(self, format, *args):
        pass


class ExclusiveThreadingHTTPServer(ThreadingHTTPServer):
    """禁止 Windows SO_REUSEADDR 复用，确保迁移端口已被占用时真实报错。"""

    allow_reuse_address = False

    def server_bind(self):
        if sys.platform == 'win32' and hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            try:
                self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            except OSError:
                pass
        super().server_bind()


def run_server(start_port, server_ready, actual_port_holder, handoff_holder=None, allow_port_fallback=True):
    """优先绑定固定端口保障 WebView2 Origin 恒定，避免 IndexedDB/localStorage 假丢失。"""
    server = None
    last_err = None
    handoff_fn = _resolve_app_attr('_try_handoff_to_running_instance')
    pending_imp_lock = _resolve_app_attr('_PENDING_IMPORT_LOCK')
    pending_upd_lock = _resolve_app_attr('_PENDING_UPDATE_LOCK')

    for attempt in range(6):
        try:
            server = ExclusiveThreadingHTTPServer(('127.0.0.1', start_port), QuizShellHttpHandler)
            actual_port_holder[0] = start_port
            break
        except OSError as err:
            last_err = err
            with pending_imp_lock:
                pending_path = _resolve_app_attr('_PENDING_IMPORT_PATH', None)
            with pending_upd_lock:
                upd_path = _resolve_app_attr('_PENDING_UPDATE_PATH', None)
                if not pending_path and upd_path:
                    pending_path = upd_path
            if handoff_fn(start_port, pending_path):
                if handoff_holder is not None:
                    handoff_holder[0] = True
                server_ready.set()
                return
            if attempt < 5:
                time.sleep(0.25)

    if server is None and allow_port_fallback:
        for port in range(start_port + 1, start_port + 21):
            try:
                server = ExclusiveThreadingHTTPServer(('127.0.0.1', port), QuizShellHttpHandler)
                actual_port_holder[0] = port
                break
            except OSError as err:
                last_err = err
                continue

    server_ready.set()
    if server is None:
        if not allow_port_fallback:
            raise RuntimeError(f"无法绑定固定迁移端口 {start_port}: {last_err}")
        raise RuntimeError(f"无法绑定本地服务端口 ({start_port}-{start_port + 20}): {last_err}")
    server.serve_forever()
