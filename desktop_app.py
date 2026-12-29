# -*- coding: utf-8 -*-
"""QuizShell Windows 原生桌面端主入口与内核聚合层。

核心子能力已模块化拆分为 `desktop/` 子包：
- `desktop.migration`: 旧版 Origin 至虚拟域名无损数据迁移
- `desktop.network`: 局域网探测、SSRF 安全校验与 WebDAV 原生代理
- `desktop.lan_sync`: 局域网 / 手机热点双向同步服务端
- `desktop.bridge_js`: WebView2 原生桥接脚本注入
- `desktop.http_server`: 回退 HTTP 静态与接口服务
- `desktop.native_api`: pywebview js_api 桥接实现
"""

import base64
import hashlib
import json
import os
import socket  # noqa: F401 - kept for legacy test monkeypatching
import sys
import threading
import time
import urllib.request
import winreg

import webview

import desktop_security
from desktop import updater_compat
desktop_updater = updater_compat.get_real_updater()

# 从模块化子包 re-export 全部公开/测试符号以保持向后兼容
from desktop.migration import (  # noqa: F401
    MIGRATION_EXPORT_HTML,
    _MIGRATION_WRITE_LOCK,
    _has_legacy_idb_data,
    append_migration_staging_fragment,
    append_migration_staging_lines,
    begin_migration_staging,
    detect_migration_needed,
    finish_migration_staging,
    has_staged_migration_bundle,
    mark_migration_done_state,
    read_migration_chunk_lines,
    read_migration_text_chunk,
    reset_migration_staging_state,
    save_migration_bundle_single,
)
from desktop.network import (  # noqa: F401
    _drain_small_request_body,
    _get_desktop_device_name,
    _is_allowed_cloud_sync_url,
    _is_allowed_lan_proxy_url,
    _is_allowed_webdav_url,
    _is_private_ipv4,
    _is_process_alive,
    _start_ephemeral_ipc_server,
    _try_handoff_to_running_instance,
    _try_ipc_handoff,
    _wait_for_parent_pid,
    discover_lan_update_servers,
    execute_webdav_http_request,
    get_lan_ips,
)
from desktop.lan_sync import (  # noqa: F401
    LAN_SYNC_ORIGIN_RE,
    _LAN_SYNC_MGR,
    _LanSyncHttpHandler,
    _LanSyncManager,
    _gunzip_limited,
)
from desktop.bridge_js import (  # noqa: F401
    DEFAULT_SHERPA_STATUS,
    _build_placeholder_html,
    build_desktop_bridge_js,
    get_initial_bridge_payload,
)
from desktop.http_server import (  # noqa: F401
    BLOCKED_EXTENSIONS,
    BLOCKED_ROOT_FILES,
    BLOCKED_TOP_DIRS,
    ExclusiveThreadingHTTPServer,
    LOCAL_ORIGIN_RE,
    MAX_JSON_BODY_BYTES,
    QuizShellHttpHandler,
    _read_post_body_limit,
    is_forbidden_static_path,
    run_server,
)
from desktop.native_api import DesktopNativeApi  # noqa: F401

FIXED_PORT = 28791
VIRTUAL_HOST = 'app.quizshell.local'
VIRTUAL_ORIGIN = f'https://{VIRTUAL_HOST}'


def get_root_dir():
    """获取程序运行根目录（兼容 PyInstaller 单文件打包环境）。"""
    if getattr(sys, 'frozen', False) and hasattr(sys, '_MEIPASS'):
        return sys._MEIPASS
    return os.path.dirname(os.path.abspath(__file__))


def get_storage_dir():
    """获取应用持久化数据目录：%LOCALAPPDATA%\\QuizShell。"""
    base = os.environ.get('LOCALAPPDATA', os.path.expanduser('~'))
    storage_dir = os.path.join(base, 'QuizShell')
    os.makedirs(storage_dir, exist_ok=True)
    return storage_dir


def get_machine_device_id():
    """从 Windows 注册表获取稳定唯一的机器 MachineGuid 并派生 16 位设备码。"""
    try:
        key = winreg.OpenKey(
            winreg.HKEY_LOCAL_MACHINE,
            r"SOFTWARE\Microsoft\Cryptography",
            0,
            winreg.KEY_READ | winreg.KEY_WOW64_64KEY
        )
        guid, _ = winreg.QueryValueEx(key, "MachineGuid")
        winreg.CloseKey(key)
    except Exception:
        guid = os.environ.get('COMPUTERNAME', 'WIN_DEVICE') + '_' + os.environ.get('USERNAME', 'USER')

    h = hashlib.sha256(guid.encode('utf-8')).hexdigest().upper()
    return h[:16]


ROOT_DIR = get_root_dir()
BUILTIN_WWW_DIR = os.path.join(ROOT_DIR, 'www') if os.path.exists(os.path.join(ROOT_DIR, 'www')) else ROOT_DIR
STORAGE_DIR = get_storage_dir()
_ACTIVE_WWW_INFO = updater_compat.resolve_active_www_dir(BUILTIN_WWW_DIR, STORAGE_DIR)
WWW_DIR = _ACTIVE_WWW_INFO.get('wwwDir') or BUILTIN_WWW_DIR
DEVICE_ID = get_machine_device_id()
ACTIVATION_FILE = os.path.join(STORAGE_DIR, 'activation_state.json')
MIGRATION_FLAG_FILE = os.path.join(STORAGE_DIR, 'origin_migrated_v1.json')
MIGRATION_STAGING_DIR = os.path.join(STORAGE_DIR, 'origin_migration_staging')
MIGRATION_META_FILE = os.path.join(MIGRATION_STAGING_DIR, 'migration_meta.json')
MIGRATION_LINES_FILE = os.path.join(MIGRATION_STAGING_DIR, 'migration_items.ndjson')
IPC_LOCK_FILE = os.path.join(STORAGE_DIR, 'instance_ipc.json')


def load_activation_text():
    """读取桌面端本地持久化的激活状态文本。"""
    if os.path.exists(ACTIVATION_FILE):
        try:
            with open(ACTIVATION_FILE, 'r', encoding='utf-8') as f:
                content = f.read().strip()
            if content:
                json.loads(content)
                return content
        except Exception:
            pass
    return ''


def save_activation_text(raw_text):
    """原子保存或清空桌面端激活状态文件（受 Ed25519 原生门禁保护，禁止写入未验签离线态）。"""
    text = str(raw_text or '').strip()
    if not text or text == 'null':
        if os.path.exists(ACTIVATION_FILE):
            try:
                os.remove(ACTIVATION_FILE)
            except Exception:
                pass
        return True
    if not desktop_security.can_save_activation_state(text, DEVICE_ID):
        return False
    parsed = json.loads(text)
    if not isinstance(parsed, dict):
        raise ValueError('activation state must be JSON object')
    tmp = ACTIVATION_FILE + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(tmp, ACTIVATION_FILE)
    return True


def _show_native_error(title, message):
    """在桌面端弹出系统原生错误提示框（非交互/无界面环境静默降级至 stderr）。"""
    try:
        if sys.platform == 'win32':
            import ctypes
            ctypes.windll.user32.MessageBoxW(0, str(message), str(title), 0x10)
            return True
    except Exception:
        pass
    try:
        sys.stderr.write(f"[{title}] {message}\n")
    except Exception:
        pass
    return False


# 🚀 极致冷启动提速：Sherpa 离线神经语音管理器延迟懒加载，绝不阻塞启动阶段窗口创建
_SHERPA_MGR = None
_SHERPA_LOCK = threading.Lock()
_JS_NOTIFIER = None


def get_sherpa_mgr():
    global _SHERPA_MGR
    if _SHERPA_MGR is None:
        with _SHERPA_LOCK:
            if _SHERPA_MGR is None:
                from sherpa_desktop import SherpaDesktopManager
                mgr = SherpaDesktopManager(
                    base_dir=ROOT_DIR,
                    storage_dir=STORAGE_DIR,
                    js_evaluator=_JS_NOTIFIER
                )
                _SHERPA_MGR = mgr
    return _SHERPA_MGR


_UPDATER_MGR = None
_UPDATER_LOCK = threading.Lock()
_PENDING_UPDATE_PATH = None
_PENDING_UPDATE_LOCK = threading.Lock()


def get_updater_mgr():
    global _UPDATER_MGR
    if _UPDATER_MGR is None:
        with _UPDATER_LOCK:
            if _UPDATER_MGR is None:
                _UPDATER_MGR = updater_compat.create_updater_manager(
                    builtin_www_dir=BUILTIN_WWW_DIR,
                    storage_dir=STORAGE_DIR,
                    js_evaluator=_JS_NOTIFIER
                )
    return _UPDATER_MGR


def set_sherpa_notifier(notifier):
    global _JS_NOTIFIER
    _JS_NOTIFIER = notifier
    if _SHERPA_MGR:
        _SHERPA_MGR.set_js_evaluator(notifier)
    if _UPDATER_MGR:
        _UPDATER_MGR.set_js_evaluator(notifier)


def set_pending_update_file(file_path):
    """登记通过双击或命令行传入的 .qsup 热更新包路径，供前端更新中心弹出确认并解析。"""
    global _PENDING_UPDATE_PATH
    if not file_path:
        return False
    abs_path = os.path.abspath(str(file_path).strip('"'))
    if not os.path.isfile(abs_path):
        return False
    ext = os.path.splitext(abs_path)[1].lower()
    if ext != '.qsup':
        return False
    with _PENDING_UPDATE_LOCK:
        _PENDING_UPDATE_PATH = abs_path
    return True


def consume_pending_update_file():
    """原子取走待解析的外部 .qsup 热更新包路径。"""
    global _PENDING_UPDATE_PATH
    with _PENDING_UPDATE_LOCK:
        p = _PENDING_UPDATE_PATH
        _PENDING_UPDATE_PATH = None
    return p or ''


_PENDING_IMPORT_PATH = None
_PENDING_IMPORT_META = None
_PENDING_IMPORT_TOKEN = 0
_PENDING_IMPORT_QUEUE = []
_PENDING_IMPORT_LOCK = threading.Lock()
_APP_WINDOW = None


def set_pending_import(file_path):
    """校验并登记命令行双击/拖拽传入的题库包文件，供前端 ShellImporter 分片读取。"""
    global _PENDING_IMPORT_PATH, _PENDING_IMPORT_META, _PENDING_IMPORT_TOKEN
    if not file_path:
        return False
    abs_path = os.path.abspath(str(file_path).strip('"'))
    if not os.path.isfile(abs_path):
        return False
    ext = os.path.splitext(abs_path)[1].lower()
    if ext not in ('.bank', '.zip', '.json'):
        return False
    try:
        size = os.path.getsize(abs_path)
    except OSError:
        return False
    if size <= 0:
        return False
    with _PENDING_IMPORT_LOCK:
        _PENDING_IMPORT_TOKEN += 1
        meta = {
            "name": os.path.basename(abs_path),
            "size": size,
            "chunk": 262143,
            "token": _PENDING_IMPORT_TOKEN
        }
        if _PENDING_IMPORT_META:
            _PENDING_IMPORT_QUEUE.append((abs_path, meta))
        else:
            _PENDING_IMPORT_PATH, _PENDING_IMPORT_META = abs_path, meta
    return True


def get_pending_import_info_json():
    with _PENDING_IMPORT_LOCK:
        if not _PENDING_IMPORT_META or not _PENDING_IMPORT_PATH:
            return ""
        return json.dumps(dict(_PENDING_IMPORT_META, hasNext=bool(_PENDING_IMPORT_QUEUE)), ensure_ascii=False)


def read_pending_import_chunk_b64(offset, length, token=0):
    with _PENDING_IMPORT_LOCK:
        if token and (not _PENDING_IMPORT_META or int(token) != _PENDING_IMPORT_META["token"]):
            return ""
        path = _PENDING_IMPORT_PATH
        meta = _PENDING_IMPORT_META
    if not path or not meta or not os.path.isfile(path):
        return ""
    if offset < 0 or length <= 0 or offset >= meta["size"]:
        return ""
    safe_len = min(int(length), 1024 * 1024, meta["size"] - offset)
    try:
        with open(path, 'rb') as f:
            f.seek(offset)
            raw = f.read(safe_len)
        return base64.b64encode(raw).decode('ascii') if raw else ""
    except Exception:
        return ""


def consume_pending_import(token=0):
    global _PENDING_IMPORT_PATH, _PENDING_IMPORT_META
    with _PENDING_IMPORT_LOCK:
        if token and (not _PENDING_IMPORT_META or int(token) != _PENDING_IMPORT_META["token"]):
            return False
        if _PENDING_IMPORT_QUEUE:
            _PENDING_IMPORT_PATH, _PENDING_IMPORT_META = _PENDING_IMPORT_QUEUE.pop(0)
        else:
            _PENDING_IMPORT_PATH = _PENDING_IMPORT_META = None
    return True


def _is_voice_installed_fast(voice_id):
    """快速检测离线 Sherpa 音色模型是否已安装，对齐 SherpaDesktopManager 目录结构。"""
    if voice_id == "gaokao_female":
        return True
    candidates = [
        os.path.join(STORAGE_DIR, "sherpa", "voices", voice_id),
        os.path.join(STORAGE_DIR, "sherpa_voices", voice_id)
    ]
    for v_dir in candidates:
        model_file = os.path.join(v_dir, "model.onnx")
        json_file = os.path.join(v_dir, "model.onnx.json")
        try:
            if os.path.exists(model_file) and os.path.exists(json_file) and os.path.getsize(model_file) > 1000000:
                return True
        except OSError:
            continue
    return False


def _handle_wakeup_request(fp_str):
    """在主进程唤醒窗口并将待导入题库或 .qsup 热更新包路径推入队列。"""
    imported_set = False
    update_set = False
    if fp_str:
        if os.path.splitext(str(fp_str).strip('"'))[1].lower() == '.qsup':
            update_set = set_pending_update_file(fp_str)
        else:
            imported_set = set_pending_import(fp_str)
    win = _APP_WINDOW
    if win is not None:
        def _wake_win():
            try:
                win.restore()
            except Exception:
                pass
            try:
                win.show()
            except Exception:
                pass
            if update_set and _JS_NOTIFIER:
                try:
                    _JS_NOTIFIER("window.__onPendingUpdateFile && window.__onPendingUpdateFile();")
                except Exception:
                    pass
            elif imported_set and _JS_NOTIFIER:
                try:
                    _JS_NOTIFIER("window.__shellNotifyViewFile && window.__shellNotifyViewFile();")
                except Exception:
                    pass
        threading.Thread(target=_wake_win, daemon=True).start()
    return imported_set or update_set


def _set_native_fullscreen(enabled):
    win = _APP_WINDOW
    native = getattr(win, 'native', None)
    if native is None or not hasattr(native, 'is_fullscreen'):
        return False
    if bool(native.is_fullscreen) != enabled:
        restore_maximized = not enabled and str(getattr(native, 'old_state', '')) == 'Maximized'
        win.toggle_fullscreen()
        if restore_maximized and not native.is_fullscreen:
            win.maximize()
    return bool(native.is_fullscreen) == enabled


def _close_pyi_splash(*_args, **_kwargs):
    """安全关闭 PyInstaller 原生启动画面（仅在单文件 Splash 模式下生效，源码/目录版静默跳过）。"""
    try:
        import pyi_splash
        if getattr(pyi_splash, 'is_alive', lambda: True)():
            pyi_splash.close()
    except Exception:
        pass


def _install_virtual_host_hook(initial_url, bridge_js_fn, fallback_cb=None):
    """在 EdgeChrome.on_webview_ready 挂载 WebResourceRequested 虚拟域名解密托管与预注入脚本。"""
    try:
        from webview.platforms import edgechromium
        from Microsoft.Web.WebView2.Core import CoreWebView2WebResourceContext
        from System import Action, String
        from System.IO import MemoryStream
        from System.Threading.Tasks import Task
    except Exception:
        return False

    if getattr(edgechromium.EdgeChrome, '_qs_vhost_patched', False):
        return True

    orig_ready = edgechromium.EdgeChrome.on_webview_ready

    def _patched_on_webview_ready(self, sender, args):
        res = orig_ready(self, sender, args)
        _close_pyi_splash()
        scheduled_vhost = False
        try:
            if args and getattr(args, 'IsSuccess', False) and getattr(sender, 'CoreWebView2', None) is not None:
                try:
                    def _on_fullscreen_changed(wv_sender, _ev_args):
                        try:
                            _set_native_fullscreen(bool(wv_sender.ContainsFullScreenElement))
                        except Exception:
                            pass
                    sender.CoreWebView2.ContainsFullScreenElementChanged += _on_fullscreen_changed
                except Exception:
                    pass

                if os.environ.get('QUIZSHELL_DEV_TOOLS') != '1':
                    try:
                        wv_settings = sender.CoreWebView2.Settings
                        wv_settings.AreDevToolsEnabled = False
                        wv_settings.AreDefaultContextMenusEnabled = False
                        wv_settings.AreBrowserAcceleratorKeysEnabled = False
                        wv_settings.IsStatusBarEnabled = False
                    except Exception:
                        pass

                sender.CoreWebView2.AddWebResourceRequestedFilter(
                    f'{VIRTUAL_ORIGIN}/*',
                    CoreWebView2WebResourceContext.All
                )

                def _on_vhost_resource(wv_sender, wv_args):
                    try:
                        req_uri = str(wv_args.Request.Uri or '')
                        parsed_u = __import__('urllib.parse', fromlist=['urlsplit']).urlsplit(req_uri)
                        if parsed_u.netloc.lower() != VIRTUAL_HOST:
                            return
                        if is_forbidden_static_path(parsed_u.path, WWW_DIR):
                            wv_args.Response = wv_sender.Environment.CreateWebResourceResponse(
                                None, 403, 'Forbidden', 'Content-Type: text/plain; charset=utf-8'
                            )
                            return
                        rel_p = __import__('urllib.parse', fromlist=['unquote']).unquote(parsed_u.path or '').lstrip('/') or 'index.html'
                        dec_bytes, mime_str = desktop_security.read_www_asset_bytes(WWW_DIR, BUILTIN_WWW_DIR, rel_p)
                        if dec_bytes is not None:
                            ms = MemoryStream(dec_bytes)
                            ms.Position = 0
                            wv_args.Response = wv_sender.Environment.CreateWebResourceResponse(
                                ms,
                                200,
                                'OK',
                                f'Content-Type: {mime_str}\r\nCache-Control: no-cache\r\nX-Content-Type-Options: nosniff'
                            )
                        else:
                            wv_args.Response = wv_sender.Environment.CreateWebResourceResponse(
                                None, 404, 'Not Found', 'Content-Type: text/plain; charset=utf-8'
                            )
                    except Exception as req_err:
                        sys.stderr.write(f'[desktop_app] WebResourceRequested error: {req_err}\n')
                        try:
                            wv_args.Response = wv_sender.Environment.CreateWebResourceResponse(
                                None, 500, 'Internal Server Error', 'Content-Type: text/plain; charset=utf-8'
                            )
                        except Exception:
                            pass

                sender.CoreWebView2.WebResourceRequested += _on_vhost_resource
                bjs = bridge_js_fn()
                task = sender.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(bjs)
                nav_url = getattr(self, '_qs_target_url', None) or initial_url
                scheduled_vhost = True

                def _navigate_after_script(_t):
                    try:
                        frm = getattr(self, 'form', None)
                        if frm is not None and not frm.IsDisposed:
                            frm.BeginInvoke(Action(lambda: self.load_url(nav_url)))
                    except Exception:
                        pass

                task.ContinueWith(Action[Task[String]](_navigate_after_script))
        except Exception as hook_err:
            sys.stderr.write(f'[desktop_app] virtual host hook fallback: {hook_err}\n')
            scheduled_vhost = False
        if fallback_cb and not scheduled_vhost:
            try:
                fallback_cb(self)
            except Exception:
                pass
        return res

    edgechromium.EdgeChrome.on_webview_ready = _patched_on_webview_ready
    edgechromium.EdgeChrome._qs_vhost_patched = True
    return True


def main():
    global _APP_WINDOW
    argv_list = list(sys.argv[1:])
    wait_pid = None
    filtered_args = []
    idx = 0
    while idx < len(argv_list):
        arg = argv_list[idx]
        if arg == '--wait-pid' and idx + 1 < len(argv_list):
            wait_pid = argv_list[idx + 1]
            idx += 2
            continue
        if arg.startswith('--wait-pid='):
            wait_pid = arg.split('=', 1)[1]
            idx += 1
            continue
        filtered_args.append(arg)
        idx += 1

    if wait_pid:
        _wait_for_parent_pid(wait_pid, 10000)

    for arg in filtered_args:
        if set_pending_update_file(arg):
            break
        if set_pending_import(arg):
            break

    with _PENDING_IMPORT_LOCK:
        pending_file = _PENDING_IMPORT_PATH
    with _PENDING_UPDATE_LOCK:
        if not pending_file and _PENDING_UPDATE_PATH:
            pending_file = _PENDING_UPDATE_PATH
    if _try_ipc_handoff(pending_file) or _try_handoff_to_running_instance(FIXED_PORT, pending_file):
        return

    legacy_http_mode = os.environ.get('QUIZSHELL_LEGACY_HTTP') == '1'
    mig_needed = (not legacy_http_mode) and detect_migration_needed(STORAGE_DIR)
    staged_ready = has_staged_migration_bundle(STORAGE_DIR)

    port = None
    if legacy_http_mode or mig_needed:
        server_ready = threading.Event()
        actual_port_holder = [None]
        handoff_holder = [False]
        t = threading.Thread(
            target=run_server,
            args=(FIXED_PORT, server_ready, actual_port_holder, handoff_holder, not mig_needed),
            daemon=True
        )
        t.start()

        if not server_ready.wait(timeout=8.0):
            if mig_needed:
                _show_native_error(
                    '数据迁移服务启动超时',
                    f'历史数据迁移服务启动超时（端口 {FIXED_PORT}）。请关闭占用 {FIXED_PORT} 端口的程序后重启客户端。'
                )
                return
            raise RuntimeError("本地 Web 服务启动超时")
        if handoff_holder[0]:
            return
        if not actual_port_holder[0] or (mig_needed and actual_port_holder[0] != FIXED_PORT):
            if mig_needed:
                _show_native_error(
                    '历史数据迁移端口被占用',
                    f'历史数据迁移必须锁定本地 {FIXED_PORT} 端口，当前端口已被其他程序占用。\n\n请先关闭占用 {FIXED_PORT} 端口的程序后重新启动客户端，确保老数据无损迁移。'
                )
                return
            raise RuntimeError("本地 Web 服务启动超时或端口绑定失败")
        port = actual_port_holder[0]

    ipc_srv = None
    try:
        ipc_srv = _start_ephemeral_ipc_server()
    except Exception:
        pass

    storage_dir = os.path.join(STORAGE_DIR, 'webview_profile')
    os.makedirs(storage_dir, exist_ok=True)

    if legacy_http_mode:
        target_url = f'http://127.0.0.1:{port}/index.html'
        vhost_ok = False
    elif mig_needed:
        target_url = f'http://127.0.0.1:{port}/__migration_export.html'
        vhost_ok = _install_virtual_host_hook(target_url, build_desktop_bridge_js)
        if not vhost_ok:
            mig_needed = False
            target_url = f'http://127.0.0.1:{port}/index.html'
    else:
        target_url = f'{VIRTUAL_ORIGIN}/index.html?__migrate=1' if staged_ready else f'{VIRTUAL_ORIGIN}/index.html'

        def _http_fallback(edge_inst):
            fb_ready = threading.Event()
            fb_port = [None]
            fb_handoff = [False]
            threading.Thread(
                target=run_server,
                args=(FIXED_PORT, fb_ready, fb_port, fb_handoff),
                daemon=True
            ).start()
            if fb_ready.wait(timeout=6.0) and fb_port[0]:
                fb_url = f'http://127.0.0.1:{fb_port[0]}/index.html'
                try:
                    edge_inst.load_url(fb_url)
                except Exception:
                    pass

        vhost_ok = _install_virtual_host_hook(target_url, build_desktop_bridge_js, fallback_cb=_http_fallback)
        if not vhost_ok:
            fb_ready = threading.Event()
            fb_port = [None]
            fb_handoff = [False]
            threading.Thread(
                target=run_server,
                args=(FIXED_PORT, fb_ready, fb_port, fb_handoff),
                daemon=True
            ).start()
            if not fb_ready.wait(timeout=8.0) or not fb_port[0]:
                raise RuntimeError("虚拟域名与本地 Web 服务均启动失败")
            target_url = f'http://127.0.0.1:{fb_port[0]}/index.html'

    win_state_file = os.path.join(STORAGE_DIR, 'window_state.json')
    init_width = 1260
    init_height = 820
    try:
        if os.path.exists(win_state_file):
            with open(win_state_file, 'r', encoding='utf-8') as f:
                win_state = json.load(f)
                init_width = max(768, int(win_state.get('width', 1260)))
                init_height = max(520, int(win_state.get('height', 820)))
    except Exception:
        pass

    desktop_title = '刷题壳'
    try:
        b_obj = updater_compat.read_brand_config_from_www(WWW_DIR)
        if isinstance(b_obj, dict) and b_obj:
            desktop_title = str(b_obj.get('desktopTitle') or b_obj.get('appName') or desktop_title).strip() or desktop_title
    except Exception:
        pass

    native_api = DesktopNativeApi(set_fullscreen=_set_native_fullscreen)
    if vhost_ok:
        placeholder_html = _build_placeholder_html(desktop_title)
        window = webview.create_window(
            title=desktop_title,
            html=placeholder_html,
            js_api=native_api,
            width=init_width,
            height=init_height,
            min_size=(768, 520),
            text_select=True,
            confirm_close=False
        )
    else:
        window = webview.create_window(
            title=desktop_title,
            url=target_url,
            js_api=native_api,
            width=init_width,
            height=init_height,
            min_size=(768, 520),
            text_select=True,
            confirm_close=False
        )
    _APP_WINDOW = window

    try:
        window.events.shown += _close_pyi_splash
    except Exception:
        pass
    _splash_timer = threading.Timer(2.5, _close_pyi_splash)
    _splash_timer.daemon = True
    _splash_timer.start()

    def on_closing():
        native_api._bank_downloads.close_all()
        try:
            _LAN_SYNC_MGR.stop()
        except Exception:
            pass
        if ipc_srv is not None:
            try:
                ipc_srv.close()
            except Exception:
                pass
        try:
            if os.path.exists(IPC_LOCK_FILE):
                with open(IPC_LOCK_FILE, 'r', encoding='utf-8') as lf:
                    ld = json.load(lf)
                if ld.get('pid') == os.getpid():
                    os.remove(IPC_LOCK_FILE)
        except Exception:
            pass
        try:
            cur_w = window.width
            cur_h = window.height
            if cur_w and cur_h:
                with open(win_state_file, 'w', encoding='utf-8') as f:
                    json.dump({'width': cur_w, 'height': cur_h}, f)
        except Exception:
            pass

    window.events.closing += on_closing

    def js_notifier(code):
        try:
            window.evaluate_js(code)
        except Exception:
            pass
    set_sherpa_notifier(js_notifier)

    def bg_warmup():
        time.sleep(0.3)
        try:
            get_sherpa_mgr()
        except Exception:
            pass
    threading.Thread(target=bg_warmup, daemon=True).start()

    webview.settings['ALLOW_DOWNLOADS'] = True
    webview.start(
        storage_path=storage_dir,
        private_mode=False
    )


if __name__ == '__main__':
    # PyInstaller 以 __main__ 执行入口。让桌面子模块读取这个实例的配置和窗口状态。
    sys.modules['desktop_app'] = sys.modules[__name__]
    main()
