# -*- coding: utf-8 -*-
"""pywebview js_api 原生桥类（DesktopNativeApi）模块。"""

import base64
import gzip
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import webview

import desktop_security
from desktop import _resolve_app_attr, updater_compat
from desktop.lan_sync import _gunzip_limited
from desktop.migration import (
    _has_legacy_idb_data,
    has_staged_migration_bundle,
    mark_migration_done_state,
    read_migration_chunk_lines,
    read_migration_text_chunk,
    reset_migration_staging_state,
    save_migration_bundle_single,
)
from desktop.network import (
    _get_desktop_device_name,
    _is_allowed_cloud_sync_url,
    _is_allowed_lan_proxy_url,
    discover_lan_update_servers,
    execute_webdav_http_request,
    get_lan_ips,
)
from desktop_bank_download import LanBankDownloads


class DesktopNativeApi:
    """pywebview js_api 原生桥：在 WebView2 虚拟域名 https://app.quizshell.local 下免 HTTP 端口直连 Python 能力。"""

    def __init__(self, set_fullscreen=None):
        self._set_fullscreen = set_fullscreen
        self._trusted_update_paths = set()
        self._bank_downloads = LanBankDownloads(
            lambda u: _resolve_app_attr('_is_allowed_lan_proxy_url', _is_allowed_lan_proxy_url)(u),
            updater_compat.validate_http_url
        )

    def _register_trusted_update_path(self, file_path):
        """登记由系统原生文件选择器或命令行唤醒授予的本地更新包路径。"""
        raw = str(file_path or '').strip()
        if not raw or raw.startswith('\\\\') or raw.startswith('//'):
            return ''
        norm = os.path.normcase(os.path.realpath(raw))
        if not hasattr(self, '_trusted_update_paths'):
            self._trusted_update_paths = set()
        self._trusted_update_paths.add(norm)
        return norm

    def _is_trusted_update_path(self, file_path):
        raw = str(file_path or '').strip()
        if not raw or raw.startswith('\\\\') or raw.startswith('//'):
            return False
        norm = os.path.normcase(os.path.realpath(raw))
        trusted = getattr(self, '_trusted_update_paths', None) or set()
        return norm in trusted

    def lan_download_open(self, url):
        return self._bank_downloads.open(str(url or ''))

    def lan_download_read(self, token):
        return self._bank_downloads.read(str(token or ''))

    def lan_download_close(self, token):
        return self._bank_downloads.close(str(token or ''))

    def get_device_id(self):
        return _resolve_app_attr('DEVICE_ID')

    def get_activation(self):
        return _resolve_app_attr('load_activation_text')()

    def save_activation(self, json_str):
        return _resolve_app_attr('save_activation_text')(json_str)

    def is_native_activated(self):
        return desktop_security.is_desktop_activated(_resolve_app_attr('STORAGE_DIR'), _resolve_app_attr('DEVICE_ID'))

    def verify_offline_activation(self, code_input):
        device_id = _resolve_app_attr('DEVICE_ID')
        res = desktop_security.verify_offline_activation_code(device_id, code_input)
        if res.get('ok') and isinstance(res.get('state'), dict):
            state_str = json.dumps(res['state'], ensure_ascii=False)
            _resolve_app_attr('save_activation_text')(state_str)
        return json.dumps(res, ensure_ascii=False)

    def derive_bank_key_v4(self, tenant_id):
        return desktop_security.derive_bank_key_v4(tenant_id, _resolve_app_attr('STORAGE_DIR'), _resolve_app_attr('DEVICE_ID'))

    def exit_app(self):
        win = _resolve_app_attr('_APP_WINDOW', None)
        if win is not None:
            threading.Timer(0.05, lambda: win.destroy()).start()
        return True

    def set_window_fullscreen(self, enabled):
        return bool(isinstance(enabled, bool) and self._set_fullscreen and self._set_fullscreen(enabled))

    def pending_import_info(self):
        return _resolve_app_attr('get_pending_import_info_json')()

    def pending_import_chunk(self, off, length, token=0):
        return _resolve_app_attr('read_pending_import_chunk_b64')(int(off), int(length), int(token or 0))

    def consume_pending_import(self, token=0):
        return bool(_resolve_app_attr('consume_pending_import')(int(token or 0)))

    def lan_http_request(self, method, url, headers_json='{}', body_text=None, timeout_ms=5000, binary=False):
        """桌面端受限局域网 HTTP 代理：解决虚拟域名 HTTPS 页面请求局域网 HTTP 设备的混合内容拦截。"""
        m = str(method or 'GET').strip().upper()
        if m not in ('GET', 'POST'):
            return {'ok': False, 'status': 0, 'error': 'method_not_allowed'}
        lan_url_check = _resolve_app_attr('_is_allowed_lan_proxy_url', _is_allowed_lan_proxy_url)
        ok_url, err_reason, _ = lan_url_check(url)
        if not ok_url:
            return {'ok': False, 'status': 0, 'error': err_reason}
        safe_headers = {}
        try:
            raw_hdrs = json.loads(headers_json) if isinstance(headers_json, str) and headers_json.strip() else (headers_json if isinstance(headers_json, dict) else {})
            if isinstance(raw_hdrs, dict):
                for k, v in raw_hdrs.items():
                    kl = str(k or '').strip()
                    if kl.lower() in ('content-type', 'x-quiz-pin', 'accept', 'x-sync-code-hash', 'x-device-id', 'x-sync-key', 'x-quiz-encoding', 'x-quiz-accept-gzip', 'content-encoding'):
                        safe_headers[kl] = str(v or '')
        except Exception:
            pass
        data_bytes = None
        if m == 'POST' and body_text is not None:
            data_bytes = str(body_text).encode('utf-8')
            want_gzip = any(
                k.lower() in ('x-quiz-encoding', 'content-encoding') and 'gzip' in str(v).lower()
                for k, v in safe_headers.items()
            )
            if want_gzip:
                data_bytes = gzip.compress(data_bytes, compresslevel=6)
            if len(data_bytes) > 50 * 1024 * 1024:
                return {'ok': False, 'status': 0, 'error': 'payload_too_large'}
        timeout_sec = max(0.3, min(120.0, float(timeout_ms or 5000) / 1000.0))
        safe_url = updater_compat.validate_http_url(str(url))

        class _SafeLanRedirect(urllib.request.HTTPRedirectHandler):
            http_error_308 = urllib.request.HTTPRedirectHandler.http_error_307

            def redirect_request(self, req_obj, fp, code, msg, headers, newurl):
                abs_target = urllib.parse.urljoin(req_obj.full_url, str(newurl or ''))
                ok_redir, redir_reason, _ = lan_url_check(abs_target)
                if not ok_redir:
                    raise urllib.error.URLError('redirect_not_allowed: ' + redir_reason)
                old_parts = urllib.parse.urlsplit(req_obj.full_url)
                new_parts = urllib.parse.urlsplit(abs_target)
                old_scheme = (old_parts.scheme or '').lower()
                new_scheme = (new_parts.scheme or '').lower()
                if old_scheme == 'https' and new_scheme != 'https':
                    raise urllib.error.URLError('redirect_not_allowed: https_downgrade')

                orig_method = (req_obj.get_method() or 'GET').upper()
                keep_body = code in (307, 308) or orig_method == 'GET'
                next_method = orig_method if keep_body else 'GET'
                next_data = req_obj.data if (keep_body and next_method == 'POST') else None
                same_origin = (
                    old_scheme == new_scheme
                    and (old_parts.netloc or '').lower() == (new_parts.netloc or '').lower()
                )
                next_headers = {}
                for hk, hv in req_obj.header_items():
                    hkl = hk.lower()
                    if hkl in ('host', 'content-length'):
                        continue
                    if next_data is None and hkl in ('content-type', 'content-encoding', 'x-quiz-encoding'):
                        continue
                    if not same_origin and hkl in ('x-quiz-pin', 'x-sync-key', 'x-sync-code-hash', 'x-device-id'):
                        continue
                    next_headers[hk] = hv
                return urllib.request.Request(
                    updater_compat.validate_http_url(abs_target),
                    data=next_data,
                    headers=next_headers,
                    origin_req_host=req_obj.origin_req_host,
                    unverifiable=True,
                    method=next_method,
                )

        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _SafeLanRedirect())
        req = urllib.request.Request(safe_url, data=data_bytes, headers=safe_headers, method=m)
        try:
            with opener.open(req, timeout=timeout_sec) as resp:
                raw_out = resp.read(256 * 1024 * 1024 + 1)
                if len(raw_out) > 256 * 1024 * 1024:
                    return {'ok': False, 'status': 0, 'error': 'response_too_large'}
                if binary:
                    return {
                        'ok': 200 <= resp.status < 300,
                        'status': int(resp.status),
                        'b64': base64.b64encode(raw_out).decode('ascii')
                    }
                resp_hdrs = getattr(resp, 'headers', None)
                resp_enc = str(
                    (resp_hdrs.get('X-Quiz-Encoding') if resp_hdrs and hasattr(resp_hdrs, 'get') else None)
                    or (resp_hdrs.get('Content-Encoding') if resp_hdrs and hasattr(resp_hdrs, 'get') else None)
                    or ''
                ).lower()
                if 'gzip' in resp_enc or raw_out[:2] == b'\x1f\x8b':
                    try:
                        raw_out = _gunzip_limited(raw_out, 256 * 1024 * 1024)
                    except ValueError:
                        return {'ok': False, 'status': 0, 'error': 'response_too_large'}
                    except Exception as gz_err:
                        return {'ok': False, 'status': 0, 'error': f'invalid_gzip: {gz_err}'}
                return {
                    'ok': 200 <= resp.status < 300,
                    'status': int(resp.status),
                    'text': raw_out.decode('utf-8', errors='replace')
                }
        except urllib.error.HTTPError as he:
            err_body = ''
            try:
                err_body = he.read(65536).decode('utf-8', errors='replace')
            except Exception:
                pass
            return {'ok': False, 'status': int(he.code), 'text': err_body, 'error': f'HTTP {he.code}'}
        except Exception as err:
            return {'ok': False, 'status': 0, 'error': str(err)}

    def cloud_sync_http_request(self, method, url, headers_json='{}', body_text=None, timeout_ms=15000):
        """桌面端受限云同步 HTTP 代理：解决虚拟域名 HTTPS 页面请求 http:// 自建云同步服务的混合内容拦截。"""
        m = str(method or 'POST').strip().upper()
        if m != 'POST':
            return {'ok': False, 'status': 0, 'error': 'method_not_allowed'}
        cloud_url_check = _resolve_app_attr('_is_allowed_cloud_sync_url', _is_allowed_cloud_sync_url)
        ok_url, err_reason, _ = cloud_url_check(url)
        if not ok_url:
            return {'ok': False, 'status': 0, 'error': err_reason}
        safe_headers = {}
        try:
            raw_hdrs = json.loads(headers_json) if isinstance(headers_json, str) and headers_json.strip() else (headers_json if isinstance(headers_json, dict) else {})
            if isinstance(raw_hdrs, dict):
                for k, v in raw_hdrs.items():
                    kl = str(k or '').strip()
                    if kl.lower() in ('content-type', 'accept', 'x-sync-code-hash', 'x-device-id', 'x-sync-key'):
                        safe_headers[kl] = str(v or '')
        except Exception:
            pass
        data_bytes = str(body_text if body_text is not None else '{}').encode('utf-8')
        if len(data_bytes) > 4 * 1024 * 1024:
            return {'ok': False, 'status': 0, 'error': 'payload_too_large'}
        timeout_sec = max(1.0, min(60.0, float(timeout_ms or 15000) / 1000.0))
        safe_url = updater_compat.validate_http_url(str(url))

        class _SafeCloudRedirect(urllib.request.HTTPRedirectHandler):
            http_error_308 = urllib.request.HTTPRedirectHandler.http_error_307

            def redirect_request(self, req_obj, fp, code, msg, headers, newurl):
                abs_target = urllib.parse.urljoin(req_obj.full_url, str(newurl or ''))
                ok_redir, redir_reason, _ = cloud_url_check(abs_target)
                if not ok_redir:
                    raise urllib.error.URLError('redirect_not_allowed: ' + redir_reason)
                old_parts = urllib.parse.urlsplit(req_obj.full_url)
                new_parts = urllib.parse.urlsplit(abs_target)
                old_scheme = (old_parts.scheme or '').lower()
                new_scheme = (new_parts.scheme or '').lower()
                if old_scheme == 'https' and new_scheme != 'https':
                    raise urllib.error.URLError('redirect_not_allowed: https_downgrade')

                orig_method = (req_obj.get_method() or 'POST').upper()
                keep_body = code in (307, 308)
                next_method = orig_method if keep_body else 'GET'
                next_data = req_obj.data if keep_body else None
                same_origin = (
                    old_scheme == new_scheme
                    and (old_parts.netloc or '').lower() == (new_parts.netloc or '').lower()
                )
                next_headers = {}
                for hk, hv in req_obj.header_items():
                    hkl = hk.lower()
                    if hkl in ('host', 'content-length'):
                        continue
                    if next_data is None and hkl == 'content-type':
                        continue
                    if not same_origin and hkl in ('x-sync-key', 'x-sync-code-hash', 'x-device-id'):
                        continue
                    next_headers[hk] = hv
                return urllib.request.Request(
                    updater_compat.validate_http_url(abs_target),
                    data=next_data,
                    headers=next_headers,
                    origin_req_host=req_obj.origin_req_host,
                    unverifiable=True,
                    method=next_method,
                )

        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _SafeCloudRedirect())
        req = urllib.request.Request(safe_url, data=data_bytes, headers=safe_headers, method=m)
        try:
            with opener.open(req, timeout=timeout_sec) as resp:
                raw_out = resp.read(4 * 1024 * 1024 + 1)
                if len(raw_out) > 4 * 1024 * 1024:
                    return {'ok': False, 'status': 0, 'error': 'response_too_large'}
                return {
                    'ok': 200 <= resp.status < 300,
                    'status': int(resp.status),
                    'text': raw_out.decode('utf-8', errors='replace')
                }
        except urllib.error.HTTPError as he:
            err_body = ''
            try:
                err_body = he.read(65536).decode('utf-8', errors='replace')
            except Exception:
                pass
            return {'ok': False, 'status': int(he.code), 'text': err_body, 'error': f'HTTP {he.code}'}
        except Exception as err:
            return {'ok': False, 'status': 0, 'error': str(err)}

    def webdav_http_request(self, method, url, headers_json='{}', body_text=None, timeout_ms=20000):
        """桌面端受限 WebDAV 原生代理：绕过浏览器 CORS 并直连坚果云/Nextcloud/AList 等 WebDAV 服务。"""
        return execute_webdav_http_request(method, url, headers_json, body_text, timeout_ms)

    def sherpa_status(self):
        return json.dumps(_resolve_app_attr('get_sherpa_mgr')().get_status_dict(), ensure_ascii=False)

    def sherpa_load_voice(self, voice_id):
        return bool(_resolve_app_attr('get_sherpa_mgr')().load_voice(voice_id))

    def sherpa_download_voice(self, voice_id):
        return bool(_resolve_app_attr('get_sherpa_mgr')().download_voice(voice_id))

    def sherpa_delete_voice(self, voice_id):
        return bool(_resolve_app_attr('get_sherpa_mgr')().delete_voice(voice_id))

    def sherpa_synthesize_b64(self, text, speed=0.85):
        wav = _resolve_app_attr('get_sherpa_mgr')().synthesize(str(text or ''), float(speed or 0.85))
        if not wav:
            return ''
        return base64.b64encode(wav).decode('ascii')

    def lan_hint(self):
        ips = _resolve_app_attr('get_lan_ips', get_lan_ips)()
        return json.dumps({"ip": ips[0], "ips": ips}, ensure_ascii=False) if ips else ''

    def get_device_name(self):
        return _get_desktop_device_name()

    def lan_sync_start(self, payload_json):
        res = _resolve_app_attr('_LAN_SYNC_MGR').start(str(payload_json or '{}'), quick_mode=False)
        return json.dumps(res, ensure_ascii=False)

    def lan_sync_start_quick(self, payload_json):
        res = _resolve_app_attr('_LAN_SYNC_MGR').start(str(payload_json or '{}'), quick_mode=True)
        return json.dumps(res, ensure_ascii=False)

    def lan_sync_poll_request(self):
        return _resolve_app_attr('_LAN_SYNC_MGR').poll_request()

    def lan_sync_respond_request(self, req_id, allow):
        return _resolve_app_attr('_LAN_SYNC_MGR').respond_request(str(req_id or ''), bool(allow))

    def lan_sync_poll(self):
        return _resolve_app_attr('_LAN_SYNC_MGR').poll()

    def lan_sync_stop(self):
        _resolve_app_attr('_LAN_SYNC_MGR').stop()
        return True

    def lan_sync_discover_quick(self, candidates_json='[]', exclude_token='', timeout_ms=450):
        """在桌面端后台受限线程池中执行一键同步对端扫描，避免 JS 并发轰炸原生 bridge 导致卡死。"""
        try:
            candidates = json.loads(candidates_json) if isinstance(candidates_json, str) else (candidates_json or [])
        except Exception:
            candidates = []
        hit = _resolve_app_attr('_LAN_SYNC_MGR').discover_quick_peer(candidates, str(exclude_token or ''), timeout_ms)
        return json.dumps(hit, ensure_ascii=False) if hit else ''

    def lan_sync_cancel_discover(self):
        return bool(_resolve_app_attr('_LAN_SYNC_MGR').cancel_discover())

    def save_file(self, filename, content, mime_type='', is_base64=False):
        """弹出系统原生保存对话框并将文本或 Base64/DataURL 二进制内容写入用户指定路径。"""
        win = _resolve_app_attr('_APP_WINDOW', None)
        if win is None:
            return {'ok': False, 'canceled': False, 'error': 'window_unavailable'}
        raw_name = os.path.basename(str(filename or 'export.dat').replace('\\', '/'))
        safe_name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', raw_name).strip(' .') or 'export.dat'
        ext = os.path.splitext(safe_name)[1].lower()
        if ext == '.json':
            file_types = ('JSON 文件 (*.json)', '所有文件 (*.*)')
        elif ext == '.png':
            file_types = ('PNG 图片 (*.png)', '所有文件 (*.*)')
        elif ext in ('.jpg', '.jpeg'):
            file_types = ('JPEG 图片 (*.jpg;*.jpeg)', '所有文件 (*.*)')
        else:
            file_types = ('所有文件 (*.*)',)

        raw_str = '' if content is None else str(content)
        try:
            if raw_str.startswith('data:') and ';base64,' in raw_str:
                b64_part = raw_str.split(';base64,', 1)[1]
                data_bytes = base64.b64decode(b64_part)
            elif is_base64:
                data_bytes = base64.b64decode(raw_str)
            else:
                data_bytes = raw_str.encode('utf-8')
        except Exception as dec_err:
            return {'ok': False, 'canceled': False, 'error': f'decode_failed: {dec_err}'}

        dialog_enum = getattr(webview, 'FileDialog', None)
        save_dialog_mode = dialog_enum.SAVE if dialog_enum is not None else getattr(webview, 'SAVE_DIALOG', 30)
        try:
            picked = win.create_file_dialog(
                save_dialog_mode,
                save_filename=safe_name,
                file_types=file_types
            )
        except Exception as dlg_err:
            return {'ok': False, 'canceled': False, 'error': f'dialog_failed: {dlg_err}'}

        target_path = None
        if isinstance(picked, (list, tuple)):
            target_path = picked[0] if picked else None
        elif isinstance(picked, str):
            target_path = picked or None

        if not target_path:
            return {'ok': False, 'canceled': True}

        try:
            parent_dir = os.path.dirname(os.path.abspath(target_path))
            if parent_dir:
                os.makedirs(parent_dir, exist_ok=True)
            with open(target_path, 'wb') as f:
                f.write(data_bytes)
            return {'ok': True, 'canceled': False, 'path': target_path}
        except Exception as write_err:
            return {'ok': False, 'canceled': False, 'error': f'write_failed: {write_err}'}

    def save_migration_bundle(self, bundle_json_str):
        return save_migration_bundle_single(bundle_json_str)

    def get_migration_meta(self):
        meta_file = _resolve_app_attr('MIGRATION_META_FILE')
        storage_dir = _resolve_app_attr('STORAGE_DIR')
        if not os.path.exists(meta_file):
            return {}
        try:
            with open(meta_file, 'r', encoding='utf-8') as f:
                meta = json.load(f)
            if isinstance(meta, dict):
                meta['hasLegacyIdb'] = _has_legacy_idb_data(storage_dir)
            return meta
        except Exception:
            return {}

    def read_migration_chunk(self, offset=0, limit=120):
        return read_migration_chunk_lines(offset=offset, limit=limit)

    def read_migration_text_chunk(self, offset=0, limit=256 * 1024):
        return read_migration_text_chunk(offset=offset, limit=limit)

    def load_migration_bundle(self):
        meta = self.get_migration_meta()
        if not meta or not meta.get('complete'):
            return None
        ls = {}
        stores_map = {}
        for sm in (meta.get('storesMeta') or []):
            stores_map[sm['name']] = dict(sm, records=[])
        off = 0
        while True:
            chunk = read_migration_chunk_lines(off, 250)
            for item in chunk.get('items') or []:
                if item.get('kind') == 'ls':
                    ls[item.get('key')] = item.get('value')
                elif item.get('kind') == 'idb':
                    sn = item.get('store')
                    if sn not in stores_map:
                        stores_map[sn] = {'name': sn, 'keyPath': None, 'autoIncrement': False, 'indexes': [], 'records': []}
                    stores_map[sn]['records'].append({
                        'hasOutOfLineKey': bool(item.get('hasOutOfLineKey')),
                        'key': item.get('key'),
                        'value': item.get('value')
                    })
            if chunk.get('eof'):
                break
            off = chunk.get('nextOffset')
        return {'dbVersion': meta.get('dbVersion', 4), 'localStorage': ls, 'idbStores': list(stores_map.values())}

    def get_migration_status(self):
        flag_file = _resolve_app_attr('MIGRATION_FLAG_FILE')
        storage_dir = _resolve_app_attr('STORAGE_DIR')
        migrated = False
        if os.path.exists(flag_file):
            try:
                with open(flag_file, 'r', encoding='utf-8') as f:
                    migrated = bool(json.load(f).get('done'))
            except Exception:
                pass
        return {
            'migrated': migrated,
            'hasStagedBundle': has_staged_migration_bundle(),
            'hasLegacyIdb': _has_legacy_idb_data(storage_dir)
        }

    def mark_migration_done(self, stats=None):
        return mark_migration_done_state(stats=stats)

    def reset_migration_staging(self):
        return reset_migration_staging_state()

    def get_update_info(self):
        """返回 Windows 桌面端当前版本、热更新状态、安装目录与默认更新清单地址。"""
        www_dir = _resolve_app_attr('WWW_DIR')
        active_info = _resolve_app_attr('_ACTIVE_WWW_INFO')
        brand = updater_compat.read_brand_config_from_www(www_dir)
        has_upd = updater_compat.has_desktop_updater()
        return {
            'ok': True,
            'platform': 'windows',
            'builtinVersion': active_info.get('builtinVersion') or '0.0.0',
            'activeVersion': active_info.get('activeVersion') or '0.0.0',
            'isHotPatched': bool(active_info.get('isHotPatched')),
            'rolledBack': bool(active_info.get('rolledBack')),
            'installDir': updater_compat.detect_install_dir(),
            'defaultManifestUrl': str(brand.get('updateManifestUrl') or '').strip(),
            'canHotPatch': has_upd,
            'canSetupUpgrade': has_upd,
            'canRelaunch': has_upd,
        }

    def fetch_update_manifest(self, url):
        try:
            return updater_compat.fetch_update_manifest(url)
        except Exception as err:
            return {'ok': False, 'error': str(err)}

    def discover_lan_update_server(self, port=8777, timeout_ms=1200):
        """搜索同一 Wi-Fi 下的局域网刷题壳更新推送站。"""
        try:
            servers = discover_lan_update_servers(port=port, timeout_ms=timeout_ms)
            return {'ok': True, 'servers': servers}
        except Exception as err:
            return {'ok': False, 'servers': [], 'error': str(err)}

    def pick_local_update_file(self):
        """调起系统原生文件选择器，选择本地 .qsup 热更新包或 Setup .exe 安装包并立即解析。"""
        win = _resolve_app_attr('_APP_WINDOW', None)
        if win is None:
            return {'ok': False, 'canceled': False, 'error': 'window_unavailable'}
        dialog_enum = getattr(webview, 'FileDialog', None)
        open_dialog_mode = dialog_enum.OPEN if dialog_enum is not None else getattr(webview, 'OPEN_DIALOG', 10)
        file_types = (
            '刷题壳更新包 (*.qsup;*.exe;*.zip)',
            '热更新包 (*.qsup)',
            'Windows 安装包 (*.exe)',
            '所有文件 (*.*)',
        )
        try:
            picked = win.create_file_dialog(open_dialog_mode, allow_multiple=False, file_types=file_types)
        except Exception as dlg_err:
            return {'ok': False, 'canceled': False, 'error': f'dialog_failed: {dlg_err}'}
        target_path = None
        if isinstance(picked, (list, tuple)):
            target_path = picked[0] if picked else None
        elif isinstance(picked, str):
            target_path = picked or None
        if not target_path:
            return {'ok': False, 'canceled': True}
        self._register_trusted_update_path(target_path)
        active_info = _resolve_app_attr('_ACTIVE_WWW_INFO')
        cur_ver = active_info.get('activeVersion') or '0.0.0'
        return updater_compat.inspect_update_file(target_path, current_version=cur_ver)

    def inspect_update_file(self, file_path):
        if not self._is_trusted_update_path(file_path):
            return {'ok': False, 'error': 'untrusted_update_path'}
        active_info = _resolve_app_attr('_ACTIVE_WWW_INFO')
        cur_ver = active_info.get('activeVersion') or '0.0.0'
        return updater_compat.inspect_update_file(file_path, current_version=cur_ver)

    def apply_local_update_file(self, file_path):
        """解析并执行由原生对话框或系统唤醒授信的本地 .qsup 热更新包或 Setup .exe 安装包。"""
        raw = str(file_path or '').strip()
        if not raw or raw.startswith('\\\\') or raw.startswith('//'):
            return {'ok': False, 'error': 'untrusted_update_path'}
        if not self._is_trusted_update_path(raw):
            return {'ok': False, 'error': 'untrusted_update_path'}
        if not os.path.isfile(raw):
            return {'ok': False, 'error': '文件不存在'}
        ext = os.path.splitext(raw)[1].lower()
        storage_dir = _resolve_app_attr('STORAGE_DIR')
        builtin_www = _resolve_app_attr('BUILTIN_WWW_DIR')
        if ext == '.exe':
            res = updater_compat.launch_setup_upgrade(raw, storage_dir)
            if res.get('ok'):
                threading.Timer(0.6, self.exit_app).start()
            return res
        return updater_compat.apply_qsup_file(raw, builtin_www, storage_dir)

    def apply_qsup_bytes_b64(self, b64_str, file_name='update.qsup'):
        """支持前端拖拽上传 .qsup 二进制字节并直接解析安装。"""
        try:
            raw = base64.b64decode(str(b64_str or ''))
        except Exception as err:
            return {'ok': False, 'error': f'解码更新包失败：{err}'}
        if not raw or len(raw) > updater_compat.get_max_qsup_bytes():
            return {'ok': False, 'error': '更新包为空或超过体积限制'}
        storage_dir = _resolve_app_attr('STORAGE_DIR')
        builtin_www = _resolve_app_attr('BUILTIN_WWW_DIR')
        dl_dir = os.path.join(storage_dir, 'updates', 'downloads')
        os.makedirs(dl_dir, exist_ok=True)
        tmp_path = os.path.join(dl_dir, f'drop_{int(time.time() * 1000)}.qsup')
        try:
            with open(tmp_path, 'wb') as f:
                f.write(raw)
            return updater_compat.apply_qsup_file(tmp_path, builtin_www, storage_dir)
        finally:
            try:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
            except Exception:
                pass

    def download_and_apply_update(self, url, expected_sha256='', kind='qsup'):
        return _resolve_app_attr('get_updater_mgr')().start_download_and_apply(
            url_str=url,
            expected_sha256=expected_sha256,
            kind=kind,
            on_exit_cb=self.exit_app,
        )

    def cancel_app_update(self):
        return _resolve_app_attr('get_updater_mgr')().cancel()

    def get_update_progress(self):
        return _resolve_app_attr('get_updater_mgr')().get_progress()

    def relaunch_app(self):
        """先释放 IPC 锁并拉起新实例，再关闭当前窗口实现热更新秒级重启生效。"""
        ipc_lock_file = _resolve_app_attr('IPC_LOCK_FILE')
        try:
            if os.path.exists(ipc_lock_file):
                os.remove(ipc_lock_file)
        except Exception:
            pass
        ok = updater_compat.relaunch_current_app()
        if ok:
            threading.Timer(0.25, self.exit_app).start()
        return {'ok': bool(ok)}

    def rollback_hot_update(self):
        return updater_compat.rollback_hot_update(_resolve_app_attr('STORAGE_DIR'))

    def confirm_update_healthy(self):
        return updater_compat.confirm_update_healthy(_resolve_app_attr('STORAGE_DIR'))

    def consume_pending_update_file(self):
        pending = _resolve_app_attr('consume_pending_update_file')()
        if pending:
            self._register_trusted_update_path(pending)
        return pending
