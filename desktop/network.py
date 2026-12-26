# -*- coding: utf-8 -*-
"""网络探测、SSRF 安全白名单校验与原生 HTTP 代理（局域网 / 云同步 / WebDAV）模块。"""

import ipaddress
import json
import os
import secrets
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import desktop_updater
from desktop import _resolve_app_attr

WEBDAV_ALLOWED_METHODS = {'GET', 'PUT', 'HEAD', 'MKCOL', 'PROPFIND', 'DELETE', 'OPTIONS'}
WEBDAV_ALLOWED_HEADERS = {
    'authorization',
    'content-type',
    'accept',
    'depth',
    'if-match',
    'if-none-match',
    'content-encoding',
    'overwrite',
    'user-agent',
}
WEBDAV_MAX_BODY_BYTES = 8 * 1024 * 1024


def _is_private_ipv4(ip_str):
    try:
        addr = ipaddress.ip_address(ip_str)
        return isinstance(addr, ipaddress.IPv4Address) and addr.is_private and not addr.is_loopback and not addr.is_link_local
    except Exception:
        return False


def get_lan_ips():
    """收集本机局域网 / 无线热点私网 IPv4 地址，优先返回 192.168.* 网段。"""
    sock_mod = _resolve_app_attr('socket', socket)
    found = []
    for target in ('192.168.43.1', '192.168.137.1', '10.0.0.1', '223.5.5.5'):
        s = None
        try:
            s = sock_mod.socket(sock_mod.AF_INET, sock_mod.SOCK_DGRAM)
            s.connect((target, 80))
            ip = s.getsockname()[0]
            if _is_private_ipv4(ip) and ip not in found:
                found.append(ip)
        except Exception:
            pass
        finally:
            if s is not None:
                try:
                    s.close()
                except Exception:
                    pass

    try:
        _, _, ip_list = sock_mod.gethostbyname_ex(sock_mod.gethostname())
        for ip in ip_list:
            if _is_private_ipv4(ip) and ip not in found:
                found.append(ip)
    except Exception:
        pass

    found.sort(key=lambda x: (0 if x.startswith('192.168.') else 1, x))
    return found


def _drain_small_request_body(handler, max_bytes=65536):
    """在提前拒绝 POST 请求前读取不超过阈值的请求体，避免 Windows 端产生 TCP RST 导致客户端读不到 4xx 响应。"""
    try:
        raw_len = handler.headers.get('Content-Length')
        if raw_len is None:
            return
        length = int(raw_len)
        if 0 < length <= max_bytes:
            handler.rfile.read(length)
    except Exception:
        pass


def _is_allowed_lan_proxy_url(url_str):
    """严格校验局域网 HTTP 代理目标：仅允许私网 IPv4（非环回/非链路本地）与白名单业务路径。"""
    try:
        parsed = urllib.parse.urlsplit(str(url_str or '').strip())
    except Exception:
        return False, 'invalid_url', None
    if parsed.scheme.lower() != 'http':
        return False, 'scheme_not_allowed', None
    host = parsed.hostname or ''
    if not _is_private_ipv4(host):
        return False, 'host_not_private_ipv4', None
    try:
        port = parsed.port
        if port is not None and (port < 1 or port > 65535):
            return False, 'invalid_port', None
    except ValueError:
        return False, 'invalid_port', None
    raw_path = urllib.parse.unquote(parsed.path or '')
    if '\\' in raw_path or '..' in raw_path.split('/') or '\x00' in raw_path:
        return False, 'path_not_allowed', None
    path_lower = raw_path.lower()
    allowed_path = (
        path_lower.startswith('/quizshell-sync/')
        or path_lower.startswith('/api/sync/')
        or path_lower.startswith('/api/update/')
        or path_lower == '/update'
        or path_lower == '/manifest.json'
        or path_lower == '/update.json'
        or path_lower.startswith('/banks/')
        or path_lower.startswith('/updates/')
        or path_lower.endswith('.bank')
        or path_lower.endswith('.qsup')
        or path_lower.endswith('.zip')
        or path_lower.endswith('.json')
    )
    if not allowed_path:
        return False, 'path_not_allowed', None
    return True, '', parsed


def _is_forbidden_ip_or_dns(host, port=None):
    """校验主机名及其 DNS 解析结果，阻断环回、链路本地（云元数据）、未指定与组播地址。"""
    h = str(host or '').strip().lower().rstrip('.')
    if not h or h == 'localhost' or h == 'localhost.localdomain' or h.endswith('.localhost') or h.endswith('.local'):
        return True
    try:
        ip_obj = ipaddress.ip_address(h)
        return bool(ip_obj.is_loopback or ip_obj.is_link_local or ip_obj.is_unspecified or ip_obj.is_multicast)
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(h, port or 443, type=socket.SOCK_STREAM)
        for info in infos:
            sockaddr = info[4]
            if not sockaddr:
                continue
            resolved_ip = str(sockaddr[0]).split('%', 1)[0]
            try:
                ip_obj = ipaddress.ip_address(resolved_ip)
            except ValueError:
                continue
            if ip_obj.is_loopback or ip_obj.is_link_local or ip_obj.is_unspecified or ip_obj.is_multicast:
                return True
    except socket.gaierror:
        # 离线单测或不可达域名不误报语法错误，实际建连时仍会失败
        return False
    except Exception:
        return True
    return False


def _is_allowed_cloud_sync_url(url_str):
    """校验桌面端云端同步代理目标：仅允许 http/https 非环回非链路本地主机的 /api/sync/* 路径。"""
    try:
        parsed = urllib.parse.urlsplit(str(url_str or '').strip())
    except Exception:
        return False, 'invalid_url', None
    if parsed.scheme.lower() not in ('http', 'https'):
        return False, 'scheme_not_allowed', None
    try:
        port = parsed.port
        if port is not None and (port < 1 or port > 65535):
            return False, 'invalid_port', None
    except ValueError:
        return False, 'invalid_port', None
    host = (parsed.hostname or '').strip().lower()
    if _is_forbidden_ip_or_dns(host, port):
        return False, 'host_not_allowed', None
    raw_path = urllib.parse.unquote(parsed.path or '')
    if '\\' in raw_path or '..' in raw_path.split('/') or '\x00' in raw_path:
        return False, 'path_not_allowed', None
    if not raw_path.lower().startswith('/api/sync/'):
        return False, 'path_not_allowed', None
    return True, '', parsed


def _is_allowed_webdav_url(url_str):
    """校验 WebDAV 同步代理目标 URL：阻断内网环回、云元数据地址、DNS 重绑定与路径穿越。"""
    try:
        parsed = urllib.parse.urlsplit(str(url_str or '').strip())
    except Exception:
        return False, 'invalid_url', None
    if parsed.scheme.lower() not in ('http', 'https'):
        return False, 'scheme_not_allowed', None
    try:
        port = parsed.port
        if port is not None and (port < 1 or port > 65535):
            return False, 'invalid_port', None
    except ValueError:
        return False, 'invalid_port', None
    host = (parsed.hostname or '').strip().lower()
    if _is_forbidden_ip_or_dns(host, port):
        return False, 'host_not_allowed', None
    raw_path = urllib.parse.unquote(parsed.path or '')
    if '\\' in raw_path or '..' in raw_path.split('/') or '\x00' in raw_path:
        return False, 'path_not_allowed', None
    return True, '', parsed


def _extract_webdav_resp_headers(hdrs):
    """从 urllib 响应头中抽取前端增量同步所需的 ETag、Last-Modified 与 Content-Type。"""
    out = {}
    if hdrs is None or not hasattr(hdrs, 'get'):
        return out
    for key in ('ETag', 'Last-Modified', 'Content-Type'):
        val = hdrs.get(key)
        if val is not None and str(val).strip():
            out[key.lower()] = str(val).strip()
    return out


def execute_webdav_http_request(method, url, headers_json='{}', body_text=None, timeout_ms=20000):
    """桌面端原生 WebDAV HTTP 代理：突破 WebView2 CORS 限制并实施 SSRF 与跨主机凭据剥离防护。

    参数:
        method: HTTP/WebDAV 方法名，仅允许 GET/PUT/HEAD/MKCOL/PROPFIND/DELETE/OPTIONS
        url: 目标 WebDAV 资源或目录完整 URL
        headers_json: JSON 字符串或字典形式的请求头
        body_text: 可选请求体文本（仅 PUT/PROPFIND 携带）
        timeout_ms: 请求超时时间（毫秒）

    返回:
        包含 ok, status, text, headers 及可选 error 的字典
    """
    m = str(method or 'GET').strip().upper()
    if m not in WEBDAV_ALLOWED_METHODS:
        return {'ok': False, 'status': 0, 'headers': {}, 'error': 'method_not_allowed'}

    url_checker = _resolve_app_attr('_is_allowed_webdav_url', _is_allowed_webdav_url)
    ok_url, err_reason, _ = url_checker(url)
    if not ok_url:
        return {'ok': False, 'status': 0, 'headers': {}, 'error': err_reason}

    safe_headers = {}
    try:
        raw_hdrs = (
            json.loads(headers_json)
            if isinstance(headers_json, str) and headers_json.strip()
            else (headers_json if isinstance(headers_json, dict) else {})
        )
        if isinstance(raw_hdrs, dict):
            for k, v in raw_hdrs.items():
                kl = str(k or '').strip()
                if kl.lower() in WEBDAV_ALLOWED_HEADERS:
                    safe_headers[kl] = str(v or '')
    except Exception:
        pass

    data_bytes = None
    if body_text is not None and m in ('PUT', 'PROPFIND'):
        data_bytes = str(body_text).encode('utf-8')
        if len(data_bytes) > WEBDAV_MAX_BODY_BYTES:
            return {'ok': False, 'status': 0, 'headers': {}, 'error': 'payload_too_large'}

    timeout_sec = max(1.0, min(90.0, float(timeout_ms or 20000) / 1000.0))
    safe_url = desktop_updater._validate_http_url(str(url))

    class _SafeWebdavRedirect(urllib.request.HTTPRedirectHandler):
        """安全的 WebDAV 重定向处理器：拦截 HTTPS->HTTP 降级、跨源剥离凭据，并保留写方法及 307/308 请求体。"""

        http_error_308 = urllib.request.HTTPRedirectHandler.http_error_307

        def redirect_request(self, req_obj, fp, code, msg, headers, newurl):
            abs_target = urllib.parse.urljoin(req_obj.full_url, str(newurl or ''))
            ok_redir, redir_reason, _ = url_checker(abs_target)
            if not ok_redir:
                raise urllib.error.URLError('redirect_not_allowed: ' + redir_reason)
            old_parts = urllib.parse.urlsplit(req_obj.full_url)
            new_parts = urllib.parse.urlsplit(abs_target)
            old_scheme = (old_parts.scheme or '').lower()
            new_scheme = (new_parts.scheme or '').lower()
            if old_scheme == 'https' and new_scheme != 'https':
                raise urllib.error.URLError('redirect_not_allowed: https_downgrade')

            orig_method = (req_obj.get_method() or 'GET').upper()
            keep_method = (
                code in (307, 308)
                or orig_method in ('PUT', 'MKCOL', 'PROPFIND', 'DELETE', 'HEAD', 'OPTIONS')
            )
            next_method = orig_method if keep_method else 'GET'
            next_data = req_obj.data if keep_method else None

            next_headers = {}
            same_origin = (
                old_scheme == new_scheme
                and (old_parts.netloc or '').lower() == (new_parts.netloc or '').lower()
            )
            for hk, hv in req_obj.header_items():
                hkl = hk.lower()
                if hkl in ('host', 'content-length'):
                    continue
                if next_data is None and hkl == 'content-type':
                    continue
                if not same_origin and hkl == 'authorization':
                    continue
                next_headers[hk] = hv

            return urllib.request.Request(
                desktop_updater._validate_http_url(abs_target),
                data=next_data,
                headers=next_headers,
                origin_req_host=req_obj.origin_req_host,
                unverifiable=True,
                method=next_method,
            )

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _SafeWebdavRedirect())
    req = urllib.request.Request(safe_url, data=data_bytes, headers=safe_headers, method=m)
    try:
        with opener.open(req, timeout=timeout_sec) as resp:
            raw_out = b'' if m == 'HEAD' else resp.read(WEBDAV_MAX_BODY_BYTES + 1)
            if len(raw_out) > WEBDAV_MAX_BODY_BYTES:
                return {'ok': False, 'status': 0, 'headers': {}, 'error': 'response_too_large'}
            return {
                'ok': 200 <= resp.status < 300,
                'status': int(resp.status),
                'text': raw_out.decode('utf-8', errors='replace'),
                'headers': _extract_webdav_resp_headers(getattr(resp, 'headers', None)),
            }
    except urllib.error.HTTPError as he:
        err_body = ''
        try:
            err_body = '' if m == 'HEAD' else he.read(65536).decode('utf-8', errors='replace')
        except Exception:
            pass
        return {
            'ok': False,
            'status': int(he.code),
            'text': err_body,
            'headers': _extract_webdav_resp_headers(getattr(he, 'headers', None)),
            'error': f'HTTP {he.code}',
        }
    except Exception as err:
        return {'ok': False, 'status': 0, 'headers': {}, 'error': str(err)}


def _get_desktop_device_name():
    """返回易于识别的 Windows 桌面端设备名称。"""
    try:
        name = (os.environ.get('COMPUTERNAME') or socket.gethostname() or '').strip()
        return name if name else 'Windows 电脑'
    except Exception:
        return 'Windows 电脑'


def discover_lan_update_servers(port=8777, timeout_ms=1200):
    """通过 UDP 广播探测同一 Wi-Fi 下的刷题壳局域网更新服务器（辅以本机私网 IP HTTP 兜底）。"""
    try:
        target_port = max(1, min(65535, int(port or 8777)))
    except Exception:
        target_port = 8777
    try:
        wait_sec = max(0.3, min(5.0, float(timeout_ms or 1200) / 1000.0))
    except Exception:
        wait_sec = 1.2

    sock_mod = _resolve_app_attr('socket', socket)
    lan_ip_fn = _resolve_app_attr('get_lan_ips', get_lan_ips)

    found = {}
    ips = lan_ip_fn()
    bcast_targets = ['255.255.255.255']
    for ip in ips:
        parts = ip.split('.')
        if len(parts) == 4:
            sub_bcast = '.'.join(parts[:3] + ['255'])
            if sub_bcast not in bcast_targets:
                bcast_targets.append(sub_bcast)

    sock = None
    try:
        sock = sock_mod.socket(sock_mod.AF_INET, sock_mod.SOCK_DGRAM)
        sock.setsockopt(sock_mod.SOL_SOCKET, sock_mod.SO_BROADCAST, 1)
        for dst in bcast_targets:
            try:
                sock.sendto(b'QUIZSHELL_DISCOVER_V1', (dst, target_port))
            except Exception:
                pass

        deadline = time.monotonic() + wait_sec
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            sock.settimeout(remaining)
            try:
                data, addr = sock.recvfrom(4096)
            except sock_mod.timeout:
                break
            except Exception:
                break
            sender_ip = addr[0]
            if not _is_private_ipv4(sender_ip):
                continue
            try:
                info = json.loads(data.decode('utf-8', errors='replace'))
            except Exception:
                continue
            if not isinstance(info, dict) or info.get('app') != 'QuizShell':
                continue
            try:
                srv_port = int(info.get('port') or target_port)
                push_id = int(info.get('pushId') or 1)
            except (TypeError, ValueError, OverflowError):
                continue
            if not 1 <= srv_port <= 65535:
                continue
            key = f'{sender_ip}:{srv_port}'
            found[key] = {
                'ip': sender_ip,
                'port': srv_port,
                'manifestUrl': f'http://{sender_ip}:{srv_port}/update.json',
                'updatePageUrl': f'http://{sender_ip}:{srv_port}/update',
                'version': str(info.get('version') or ''),
                'pushId': push_id,
                'forcePatch': bool(info.get('forcePatch')),
                'message': str(info.get('message') or ''),
                'serverName': str(info.get('serverName') or '刷题壳局域网推送站'),
                'enabledPlatforms': info.get('enabledPlatforms') if isinstance(info.get('enabledPlatforms'), list) else [],
            }
            break
    except Exception:
        pass
    finally:
        if sock is not None:
            try:
                sock.close()
            except Exception:
                pass

    if not found:
        no_proxy_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for ip in ips[:3]:
            status_url = f'http://{ip}:{target_port}/api/update/status'
            try:
                req = urllib.request.Request(status_url, headers={'Cache-Control': 'no-cache'}, method='GET')
                with no_proxy_opener.open(req, timeout=0.6) as resp:
                    if getattr(resp, 'status', 200) == 200:
                        info = json.loads(resp.read(65536).decode('utf-8', errors='replace'))
                        if isinstance(info, dict) and info.get('ok'):
                            key = f'{ip}:{target_port}'
                            found[key] = {
                                'ip': ip,
                                'port': target_port,
                                'manifestUrl': f'http://{ip}:{target_port}/update.json',
                                'updatePageUrl': f'http://{ip}:{target_port}/update',
                                'version': str(info.get('version') or ''),
                                'pushId': int(info.get('pushId') or 1),
                                'forcePatch': bool(info.get('forcePatch')),
                                'message': str(info.get('message') or ''),
                                'serverName': str(info.get('serverName') or '刷题壳局域网推送站'),
                                'enabledPlatforms': info.get('enabledPlatforms') if isinstance(info.get('enabledPlatforms'), list) else [],
                            }
                            break
            except Exception:
                pass

    return list(found.values())


def _try_handoff_to_running_instance(port, pending_file=None):
    """探测指定本地端口是否已是运行中的 QuizShell 实例；先做 40ms TCP 极速探活，避免无实例时阻塞近 1 秒。"""
    probe_sock = None
    try:
        probe_sock = socket.create_connection(('127.0.0.1', int(port)), timeout=0.04)
    except Exception:
        return False
    finally:
        if probe_sock is not None:
            try:
                probe_sock.close()
            except Exception:
                pass

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        req = urllib.request.Request(f'http://127.0.0.1:{port}/__api/ping', method='GET')
        with opener.open(req, timeout=0.5) as resp:
            if resp.status != 200:
                return False
            data = json.loads(resp.read().decode('utf-8'))
            if not isinstance(data, dict) or data.get('app') != 'QuizShell':
                return False
    except Exception:
        return False

    try:
        payload = json.dumps({"filePath": pending_file or ""}).encode('utf-8')
        wake_req = urllib.request.Request(
            f'http://127.0.0.1:{port}/__api/wakeup_import',
            data=payload,
            headers={'Content-Type': 'application/json'},
            method='POST'
        )
        with opener.open(wake_req, timeout=0.8) as wake_resp:
            return wake_resp.status == 200
    except Exception:
        return True


def _is_process_alive(pid):
    """在 Windows 下极速检测指定 PID 进程是否仍存活（<0.5ms），避免对僵尸锁文件等待 socket 超时。"""
    try:
        pid = int(pid)
        if pid <= 0:
            return False
    except Exception:
        return False
    if sys.platform != 'win32':
        return True
    try:
        import ctypes
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not handle:
            err = kernel32.GetLastError()
            return err == 5
        try:
            exit_code = ctypes.c_ulong(0)
            if kernel32.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                return exit_code.value == STILL_ACTIVE
            return True
        finally:
            kernel32.CloseHandle(handle)
    except Exception:
        return True


def _try_ipc_handoff(pending_file=None):
    """通过动态临时回环端口尝试唤醒已在运行的虚拟域名实例并移交 .bank 打开请求。"""
    ipc_lock_file = _resolve_app_attr('IPC_LOCK_FILE')
    if not os.path.exists(ipc_lock_file):
        return False
    try:
        with open(ipc_lock_file, 'r', encoding='utf-8') as f:
            info = json.load(f)
        pid = int(info.get('pid') or 0)
        port = int(info.get('port') or 0)
        token = str(info.get('token') or '')
        if port <= 0 or not token:
            return False
        if pid > 0 and not _is_process_alive(pid):
            try:
                os.remove(ipc_lock_file)
            except Exception:
                pass
            return False
    except Exception:
        return False
    sock = None
    try:
        sock = socket.create_connection(('127.0.0.1', port), timeout=0.15)
        payload = json.dumps({"app": "QuizShell", "token": token, "filePath": pending_file or ""}, ensure_ascii=False).encode('utf-8')
        sock.sendall(payload + b'\n')
        sock.shutdown(socket.SHUT_WR)
        resp = sock.recv(1024).decode('utf-8', errors='ignore')
        return '"ok": true' in resp.lower() or '"ok":true' in resp.lower()
    except Exception:
        return False
    finally:
        if sock is not None:
            try:
                sock.close()
            except Exception:
                pass


def _start_ephemeral_ipc_server():
    """绑定操作系统分配的随机空闲本地回环端口，供双击 .bank 时单实例唤醒使用（绝不占 28791）。"""
    ipc_lock_file = _resolve_app_attr('IPC_LOCK_FILE')
    handle_wakeup = _resolve_app_attr('_handle_wakeup_request')
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(('127.0.0.1', 0))
    srv.listen(8)
    port = srv.getsockname()[1]
    ipc_token = secrets.token_hex(24)
    tmp = f'{ipc_lock_file}.{os.getpid()}.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump({'pid': os.getpid(), 'port': port, 'token': ipc_token}, f)
    os.replace(tmp, ipc_lock_file)

    def _serve():
        while True:
            try:
                conn, _ = srv.accept()
            except OSError:
                break
            try:
                conn.settimeout(1.5)
                chunks = []
                while True:
                    data = conn.recv(4096)
                    if not data:
                        break
                    chunks.append(data)
                    if b'\n' in data or sum(len(x) for x in chunks) > 65536:
                        break
                raw = b''.join(chunks).decode('utf-8', errors='ignore').strip()
                req = json.loads(raw) if raw else {}
                req_tok = str(req.get('token') or '') if isinstance(req, dict) else ''
                if isinstance(req, dict) and req.get('app') == 'QuizShell' and req_tok and secrets.compare_digest(req_tok, ipc_token):
                    ok_imp = handle_wakeup((req.get('filePath') or '').strip())
                    conn.sendall(json.dumps({"ok": True, "pendingImport": ok_imp}).encode('utf-8'))
                else:
                    conn.sendall(json.dumps({"ok": False, "error": "unauthorized"}).encode('utf-8'))
            except Exception:
                pass
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

    threading.Thread(target=_serve, daemon=True).start()
    return srv


def _wait_for_parent_pid(pid, timeout_ms=10000):
    """等待旧进程彻底退出释放监听端口与 WebView2 Profile（最多 timeout_ms 毫秒），避免重启单实例死锁。"""
    try:
        pid = int(pid)
        if pid <= 0 or pid == os.getpid():
            return
    except Exception:
        return
    if sys.platform == 'win32':
        try:
            import ctypes
            SYNCHRONIZE = 0x00100000
            kernel32 = ctypes.windll.kernel32
            handle = kernel32.OpenProcess(SYNCHRONIZE, False, pid)
            if handle:
                try:
                    kernel32.WaitForSingleObject(handle, int(timeout_ms))
                finally:
                    kernel32.CloseHandle(handle)
                return
        except Exception:
            pass
    deadline = time.time() + (timeout_ms / 1000.0)
    while time.time() < deadline and _is_process_alive(pid):
        time.sleep(0.08)
