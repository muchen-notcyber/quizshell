# -*- coding: utf-8 -*-
"""
刷题壳 · 局域网题库分发与双机互传服务器（苹果 / 安卓 / Windows 全端兼容）
把 D:\\quizshell\\题库包/ 目录分享给同一 Wi-Fi 下的设备：
  - 手机/iPhone 扫码或浏览器打开 http://<本机IP>:8777/ 进入中文卡片式「题库下载大厅」；
  - 苹果 ↔ Windows 通过 http://<本机IP>:8777/sync 进行进度双向互传中转（支持 .qsbak / .json）；
  - 电脑端访问 http://127.0.0.1:8777/qr 展示零外部依赖的高清 SVG 二维码供苹果相机扫码直连；
  - 客户端「在线题库」仍兼容原有 /manifest.json 与 /*.bank，软件更新仍兼容 /update.json 与 /updates/*。

用法：双击 D:\\quizshell\\启动题库服务器.bat，或 python tools/lan_bank_server.py
"""
import argparse
import email.parser
import email.policy
import functools
import gzip
import hashlib
import html
import http.server
import io
import json
import mimetypes
import os
import queue
import re
import secrets
import socket
import sys
import threading
import time
import urllib.parse
import urllib.request

if __package__:
    from .release_manifest import ARTIFACT_FIELDS, read_update_manifest, verified_artifacts
else:
    from release_manifest import ARTIFACT_FIELDS, read_update_manifest, verified_artifacts

PORT = 8777
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.join(PROJECT_ROOT, '题库包')
RELEASE_ROOT = os.path.join(PROJECT_ROOT, 'release')
SYNC_INBOX_DIR = os.path.join(PROJECT_ROOT, 'logs', 'lan_sync_inbox')
MAX_SYNC_UPLOAD_BYTES = 20 * 1024 * 1024
MAX_SYNC_DECOMPRESSED_BYTES = 64 * 1024 * 1024
MAX_SSE_SUBSCRIBERS = 64
MAX_SYNC_ITEMS = 20
_SYNC_INDEX_LOCK = threading.RLock()
UDP_DISCOVER_MAGIC = b'QUIZSHELL_DISCOVER_V1'

ALL_PLATFORMS = ('qsup', 'windows', 'android', 'android_tablet', 'ios')
PLATFORM_META = {
    'qsup': {'label': '极速热更新包 (.qsup)', 'badge': '全端热更 · Win/Android', 'short': '热更新(.qsup)'},
    'windows': {'label': 'Windows 桌面版 (安装包 + 绿色版)', 'badge': 'Windows PC', 'short': 'Windows'},
    'android': {'label': 'Android 手机版 (.apk)', 'badge': 'Android 手机', 'short': 'Android手机'},
    'android_tablet': {'label': 'Android 平板版 (.apk)', 'badge': 'Android 平板', 'short': 'Android平板'},
    'ios': {'label': '苹果 iOS / iPad 专版 (单页HTML + PWA包)', 'badge': 'iPhone / iPad', 'short': '苹果iOS'},
}

_SHA256_CACHE = {}
_SHA256_CACHE_LOCK = threading.Lock()


def _cached_sha256(file_path):
    """按 (路径, mtime_ns, size) 缓存 SHA-256 摘要，避免大文件高频重复哈希。"""
    abs_p = os.path.abspath(file_path)
    st = os.stat(abs_p)
    sig = (st.st_mtime_ns, st.st_size)
    with _SHA256_CACHE_LOCK:
        cached = _SHA256_CACHE.get(abs_p)
        if cached and cached[0] == sig:
            return cached[1]
    h = hashlib.sha256()
    with open(abs_p, 'rb') as f:
        for chunk in iter(lambda: f.read(262144), b''):
            h.update(chunk)
    digest = h.hexdigest().lower()
    with _SHA256_CACHE_LOCK:
        _SHA256_CACHE[abs_p] = (sig, digest)
    return digest


def _normalize_platforms(platforms):
    """规范化并去重平台键列表，保留标准顺序。"""
    if platforms is None:
        return list(ALL_PLATFORMS)
    if isinstance(platforms, str):
        raw = [x.strip().lower() for x in re.split(r'[,;\s]+', platforms) if x.strip()]
    else:
        raw = [str(x or '').strip().lower() for x in platforms if str(x or '').strip()]
    alias = {
        'hotpatch': 'qsup',
        'hot': 'qsup',
        'win': 'windows',
        'pc': 'windows',
        'exe': 'windows',
        'phone': 'android',
        'apk': 'android',
        'tablet': 'android_tablet',
        'androidtablet': 'android_tablet',
        'apple': 'ios',
        'iphone': 'ios',
        'ipad': 'ios',
    }
    chosen = set()
    for item in raw:
        mapped = alias.get(item, item)
        if mapped in ALL_PLATFORMS:
            chosen.add(mapped)
    return [p for p in ALL_PLATFORMS if p in chosen]


class LanPushState:
    """线程安全的局域网推送配置、设备记录与 SSE 广播中心。"""

    def __init__(self, enabled_platforms=None, enable_banks=True, enable_sync=True,
                 force_patch=False, release_notes='', server_name='刷题壳局域网推送站'):
        self._lock = threading.Lock()
        self.enabled_platforms = _normalize_platforms(enabled_platforms)
        self.enable_banks = bool(enable_banks)
        self.enable_sync = bool(enable_sync)
        self.force_patch = bool(force_patch)
        self.release_notes = str(release_notes or '').strip()
        self.server_name = str(server_name or '刷题壳局域网推送站').strip()
        self.push_id = 1
        self.push_message = '局域网更新服务已就绪'
        self.pushed_at = time.strftime('%Y-%m-%d %H:%M:%S')
        self.clients = {}
        self._sse_subscribers = []

    def get_config(self):
        with self._lock:
            return {
                'enabledPlatforms': list(self.enabled_platforms),
                'enableBanks': self.enable_banks,
                'enableSync': self.enable_sync,
                'forcePatch': self.force_patch,
                'releaseNotes': self.release_notes,
                'serverName': self.server_name,
            }

    def update_config(self, enabled_platforms=None, enable_banks=None, enable_sync=None,
                      force_patch=None, release_notes=None, server_name=None, notify=True, release_root=None):
        with self._lock:
            if enabled_platforms is not None:
                self.enabled_platforms = _normalize_platforms(enabled_platforms)
            if enable_banks is not None:
                self.enable_banks = bool(enable_banks)
            if enable_sync is not None:
                self.enable_sync = bool(enable_sync)
            if force_patch is not None:
                self.force_patch = bool(force_patch)
            if release_notes is not None:
                self.release_notes = str(release_notes).strip()
            if server_name is not None:
                self.server_name = str(server_name).strip() or self.server_name
        if notify:
            self._broadcast_sse('config', self.snapshot_status(release_root=release_root))
        return self.get_config()

    def trigger_push(self, message='', force_patch=None, release_notes=None, enabled_platforms=None, release_root=None):
        with self._lock:
            if enabled_platforms is not None:
                self.enabled_platforms = _normalize_platforms(enabled_platforms)
            if force_patch is not None:
                self.force_patch = bool(force_patch)
            if release_notes is not None:
                self.release_notes = str(release_notes).strip()
            self.push_id += 1
            self.pushed_at = time.strftime('%Y-%m-%d %H:%M:%S')
            msg = str(message or '').strip()
            self.push_message = msg or f'第 {self.push_id} 次局域网推送：请立即检查并升级最新版本'
        snap = self.snapshot_status(release_root=release_root)
        self._broadcast_sse('push', snap)
        return snap

    def record_client(self, ip, platform='unknown', version='', action='check'):
        clean_ip = str(ip or '').strip() or 'unknown'
        clean_plat = str(platform or '').strip().lower() or 'unknown'
        clean_ver = str(version or '').strip()[:32]
        clean_act = str(action or 'check').strip()[:48]
        key = (clean_ip, clean_plat)
        now_ts = time.time()
        entry = {
            'ip': clean_ip,
            'platform': clean_plat,
            'version': clean_ver,
            'lastAction': clean_act,
            'lastSeen': time.strftime('%H:%M:%S'),
            'ts': int(now_ts * 1000),
        }
        with self._lock:
            self.clients[key] = entry
            if len(self.clients) > 50:
                oldest = sorted(self.clients.items(), key=lambda kv: kv[1]['ts'])[:-50]
                for k, _v in oldest:
                    self.clients.pop(k, None)
        return entry

    def list_clients(self):
        with self._lock:
            arr = list(self.clients.values())
        arr.sort(key=lambda x: x.get('ts', 0), reverse=True)
        return arr

    def subscribe_sse(self):
        q = queue.Queue(maxsize=32)
        with self._lock:
            if len(self._sse_subscribers) >= MAX_SSE_SUBSCRIBERS:
                return None
            self._sse_subscribers.append(q)
        return q

    def close_all_sse(self):
        with self._lock:
            subs = list(self._sse_subscribers)
            self._sse_subscribers.clear()
        for q in subs:
            try:
                q.put_nowait(None)
            except queue.Full:
                try:
                    q.get_nowait()
                    q.put_nowait(None)
                except Exception:
                    pass

    def unsubscribe_sse(self, q):
        with self._lock:
            try:
                self._sse_subscribers.remove(q)
            except ValueError:
                pass

    def _broadcast_sse(self, event_name, payload_dict):
        with self._lock:
            subs = list(self._sse_subscribers)
        msg = (event_name, json.dumps(payload_dict, ensure_ascii=False))
        for q in subs:
            try:
                q.put_nowait(msg)
            except queue.Full:
                try:
                    q.get_nowait()
                    q.put_nowait(msg)
                except Exception:
                    pass

    def snapshot_status(self, release_root=None):
        manifest = build_dynamic_update_manifest(self, release_root=release_root, include_hashes=False)
        with self._lock:
            return {
                'ok': True,
                'version': str(manifest.get('version') or '0.0.0'),
                'versionCode': int(manifest.get('versionCode') or 0),
                'forcePatch': bool(manifest.get('forcePatch')),
                'releaseNotes': str(manifest.get('releaseNotes') or ''),
                'pushId': self.push_id,
                'pushedAt': self.pushed_at,
                'message': self.push_message,
                'serverName': self.server_name,
                'enabledPlatforms': list(self.enabled_platforms),
                'enableBanks': self.enable_banks,
                'enableSync': self.enable_sync,
                'manifestUrl': '/update.json',
                'updatePage': '/update',
                'availablePlatforms': list(manifest.get('lanPush', {}).get('availablePlatforms', [])),
                'clientCount': len(self.clients),
            }


def _read_brand_app_name():
    brand_path = os.path.join(PROJECT_ROOT, 'brand.config.json')
    if os.path.isfile(brand_path):
        try:
            with open(brand_path, 'r', encoding='utf-8') as f:
                obj = json.load(f)
            if isinstance(obj, dict):
                return str(obj.get('appName') or '刷题壳').strip() or '刷题壳', str(obj.get('versionName') or '').strip()
        except Exception:
            pass
    return '刷题壳', ''


def _encode_update_rel(fname):
    return 'updates/' + urllib.parse.quote(str(fname or ''), safe='/-_.~')


def _pick_first_existing(rel_dir, candidates):
    for fn in candidates:
        fp = os.path.join(rel_dir, fn)
        if os.path.isfile(fp):
            return fn, fp
    return '', ''


def scan_release_artifacts(release_root=None, *, include_hashes=True):
    """扫描 release/ 目录中的各端构建产物，返回版本、更新说明与分平台元信息。"""
    rel_dir = os.path.abspath(release_root or RELEASE_ROOT)
    short_name, brand_ver = _read_brand_app_name()
    base_json = read_update_manifest(os.path.join(rel_dir, 'update.json'))

    ver = str(base_json.get('version') or brand_ver or '1.0.22').strip()
    vcode = int(base_json.get('versionCode') or 0)
    if not vcode:
        m = re.findall(r'\d+', ver)
        vcode = int(m[-1]) if m else 1
    notes = str(base_json.get('releaseNotes') or base_json.get('notes') or f'版本 v{ver} 局域网更新包已就绪').strip()

    artifacts = {}
    summary = {
        'version': ver, 'versionCode': vcode, 'releaseNotes': notes,
        'forcePatch': bool(base_json.get('forcePatch')),
        'updatedAt': str(base_json.get('updatedAt') or time.strftime('%Y-%m-%d %H:%M:%S')),
        'artifacts': artifacts,
    }
    if any(entry in base_json for entry, *_ in ARTIFACT_FIELDS.values()):
        platform_keys = {'hotPatch': 'qsup', 'androidTablet': 'android_tablet'}
        for kind, filename, size, digest in verified_artifacts(rel_dir, base_json, _cached_sha256):
            entry = artifacts.setdefault(platform_keys.get(kind, 'ios' if kind == 'iosPwa' else kind), {'version': ver})
            if kind == 'iosPwa':
                entry.update(pwaFilename=filename, pwaUrl=_encode_update_rel(filename),
                             pwaSize=size, pwaSha256=digest if include_hashes else '')
            else:
                entry.update(filename=filename, url=_encode_update_rel(filename),
                             size=size, sha256=digest if include_hashes else '')
        return summary

    # Older launchers also support a metadata-only directory without an artifact list.
    hash_file = _cached_sha256 if include_hashes else lambda _: ''
    if not os.path.isdir(rel_dir):
        return summary

    # 1. qsup 热更新包（优先带版本名，其次最新通用包）
    qsup_cands = [f'{short_name}-热更新-v{ver}.qsup', f'刷题壳-热更新-v{ver}.qsup', 'QuizShell-Update-latest.qsup']
    try:
        extra_qsups = sorted(
            [fn for fn in os.listdir(rel_dir) if fn.lower().endswith('.qsup') and fn not in qsup_cands],
            key=lambda fn: os.path.getmtime(os.path.join(rel_dir, fn)),
            reverse=True,
        )
        qsup_cands.extend(extra_qsups)
    except Exception:
        pass
    fn, fp = _pick_first_existing(rel_dir, qsup_cands)
    if fp:
        m_qv = re.search(r'v?(\d+\.\d+(?:\.\d+){1,2})', fn, re.I)
        q_ver = m_qv.group(1) if m_qv else ver
        artifacts['qsup'] = {
            'version': q_ver,
            'filename': fn,
            'url': _encode_update_rel(fn),
            'size': os.path.getsize(fp),
            'sha256': hash_file(fp),
        }

    # 2. Windows 桌面端（Setup 安装包 + 绿色版）
    fn_win, fp_win = _pick_first_existing(rel_dir, [f'{short_name}-安装包.exe', '刷题壳-安装包.exe', 'QuizShell-Setup.exe'])
    if fp_win:
        artifacts['windows'] = {
            'version': ver,
            'filename': fn_win,
            'url': _encode_update_rel(fn_win),
            'size': os.path.getsize(fp_win),
            'sha256': hash_file(fp_win),
        }
    fn_wp, fp_wp = _pick_first_existing(rel_dir, [f'{short_name}.exe', '刷题壳.exe', 'QuizShell.exe'])
    if fp_wp:
        artifacts['windowsPortable'] = {
            'version': ver,
            'filename': fn_wp,
            'url': _encode_update_rel(fn_wp),
            'size': os.path.getsize(fp_wp),
            'sha256': hash_file(fp_wp),
        }

    # 3. Android 手机版
    fn_and, fp_and = _pick_first_existing(rel_dir, [f'{short_name}.apk', '刷题壳.apk', 'app-release.apk'])
    if fp_and:
        artifacts['android'] = {
            'version': ver,
            'filename': fn_and,
            'url': _encode_update_rel(fn_and),
            'size': os.path.getsize(fp_and),
            'sha256': hash_file(fp_and),
        }

    # 4. Android 平板版
    fn_tab, fp_tab = _pick_first_existing(rel_dir, ['刷题壳平板版.apk', 'app-release-tablet.apk'])
    if fp_tab:
        artifacts['android_tablet'] = {
            'version': ver,
            'filename': fn_tab,
            'url': _encode_update_rel(fn_tab),
            'size': os.path.getsize(fp_tab),
            'sha256': hash_file(fp_tab),
        }

    # 5. 苹果 iOS / iPad 专版（单页离线 HTML + PWA 静态包 ZIP）
    fn_ios_html, fp_ios_html = _pick_first_existing(rel_dir, ['刷题壳-苹果特别版.html'])
    fn_ios_zip, fp_ios_zip = _pick_first_existing(
        rel_dir,
        ['刷题壳-苹果静态托管-免激活版.zip', '刷题壳-苹果离线专版.zip'],
    )
    if fp_ios_html or fp_ios_zip:
        ios_obj = {'version': ver}
        if fp_ios_html:
            ios_obj.update({
                'filename': fn_ios_html,
                'url': _encode_update_rel(fn_ios_html),
                'size': os.path.getsize(fp_ios_html),
                'sha256': hash_file(fp_ios_html),
            })
        if fp_ios_zip:
            ios_obj.update({
                'pwaFilename': fn_ios_zip,
                'pwaUrl': _encode_update_rel(fn_ios_zip),
                'pwaSize': os.path.getsize(fp_ios_zip),
                'pwaSha256': hash_file(fp_ios_zip),
            })
        artifacts['ios'] = ios_obj

    return summary


def build_dynamic_update_manifest(push_state=None, release_root=None, *, include_hashes=True):
    """根据当前勾选的适配平台动态构建 /update.json 推送清单。"""
    st = push_state or DEFAULT_PUSH_STATE
    cfg = st.get_config()
    enabled = set(cfg['enabledPlatforms'])
    scan = scan_release_artifacts(release_root=release_root, include_hashes=include_hashes)
    arts = scan['artifacts']

    manifest = {
        'version': scan['version'],
        'versionCode': scan['versionCode'],
        'forcePatch': bool(cfg['forcePatch'] or scan.get('forcePatch')),
        'updatedAt': scan.get('updatedAt') or time.strftime('%Y-%m-%d %H:%M:%S'),
        'releaseNotes': cfg['releaseNotes'] or scan['releaseNotes'],
    }

    available_platforms = []
    if 'qsup' in enabled and 'qsup' in arts:
        a = dict(arts['qsup'])
        a.pop('filename', None)
        manifest['hotPatch'] = a
        available_platforms.append('qsup')

    if 'windows' in enabled:
        win_added = False
        if 'windows' in arts:
            a = dict(arts['windows'])
            a.pop('filename', None)
            manifest['windows'] = a
            win_added = True
        if 'windowsPortable' in arts:
            ap = dict(arts['windowsPortable'])
            ap.pop('filename', None)
            manifest['windowsPortable'] = ap
            win_added = True
        if win_added:
            available_platforms.append('windows')

    if 'android' in enabled and 'android' in arts:
        a = dict(arts['android'])
        a.pop('filename', None)
        manifest['android'] = a
        available_platforms.append('android')

    if 'android_tablet' in enabled and 'android_tablet' in arts:
        a = dict(arts['android_tablet'])
        a.pop('filename', None)
        manifest['androidTablet'] = a
        available_platforms.append('android_tablet')

    if 'ios' in enabled and 'ios' in arts:
        a = dict(arts['ios'])
        a.pop('filename', None)
        a.pop('pwaFilename', None)
        manifest['ios'] = a
        available_platforms.append('ios')

    with st._lock:
        push_id = st.push_id
        pushed_at = st.pushed_at
        push_msg = st.push_message

    manifest['lanPush'] = {
        'pushId': push_id,
        'pushedAt': pushed_at,
        'message': push_msg,
        'serverName': cfg['serverName'],
        'enabledPlatforms': cfg['enabledPlatforms'],
        'availablePlatforms': available_platforms,
        'updatePage': '/update',
    }
    return manifest


DEFAULT_PUSH_STATE = LanPushState()


def disable_quick_edit_on_windows():
    """Windows 下禁用控制台快速编辑模式，防止用户鼠标点中黑框时整个服务器被挂起暂停"""
    if sys.platform == 'win32':
        try:
            import ctypes
            kernel32 = ctypes.windll.kernel32
            hStdin = kernel32.GetStdHandle(-10)  # STD_INPUT_HANDLE = -10
            mode = ctypes.c_ulong()
            if kernel32.GetConsoleMode(hStdin, ctypes.byref(mode)):
                new_mode = mode.value & ~0x0040 & ~0x0020
                kernel32.SetConsoleMode(hStdin, ctypes.c_ulong(new_mode))
        except Exception:
            pass


def _is_private(ip):
    return (ip.startswith('192.168.') or ip.startswith('10.') or
            any(ip.startswith('172.%d.' % i) for i in range(16, 32)))


def lan_ips():
    """本机所有 IPv4 候选，私网网段优先（VPN/虚拟网卡如 28.x 会排后）"""
    candidates = []
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('192.168.255.255', 1))
        candidates.append(s.getsockname()[0])
    except Exception:
        pass
    finally:
        s.close()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip not in candidates and not ip.startswith('127.'):
                candidates.append(ip)
    except Exception:
        pass
    candidates.sort(key=lambda ip: (not _is_private(ip), ip))
    return candidates or ['127.0.0.1']


def _open_qr_page(port):
    """在电脑上打开扫码页；手机扫描的是页面中的局域网地址。"""
    url = f'http://127.0.0.1:{int(port)}/qr'
    try:
        import webbrowser
        if webbrowser.open(url, new=2):
            return
    except Exception:
        pass
    print('  请在电脑浏览器打开二维码页: %s' % url)


def _is_existing_quizshell_server(port):
    """仅复用本机已经启动的刷题壳服务，绕过系统代理。"""
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(f'http://127.0.0.1:{int(port)}/api/update/status', timeout=2) as response:
            status = json.load(response)
        return (isinstance(status, dict) and status.get('ok') is True and
                status.get('manifestUrl') == '/update.json' and status.get('updatePage') == '/update')
    except (OSError, ValueError):
        return False


# ============================================================================
# 零第三方依赖标准 QR Code (ISO/IEC 18004, Byte Mode, ECC-L, Version 1~6) SVG 生成器
# ============================================================================
_QR_VER_TABLE = [
    # (version, total_codewords, ec_codewords, data_codewords, align_positions)
    (1, 26, 7, 19, []),
    (2, 44, 10, 34, [6, 18]),
    (3, 70, 15, 55, [6, 22]),
    (4, 100, 20, 80, [6, 26]),
    (5, 134, 26, 108, [6, 30]),
    (6, 172, 36, 136, [6, 34]),
]

_GF_EXP = [0] * 512
_GF_LOG = [0] * 256
_x = 1
for _i in range(255):
    _GF_EXP[_i] = _x
    _GF_LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11d
for _i in range(255, 512):
    _GF_EXP[_i] = _GF_EXP[_i - 255]


def _gf_mul(a, b):
    if a == 0 or b == 0:
        return 0
    return _GF_EXP[_GF_LOG[a] + _GF_LOG[b]]


def _rs_generator(degree):
    poly = [1]
    for i in range(degree):
        next_poly = [0] * (len(poly) + 1)
        root = _GF_EXP[i]
        for idx, coef in enumerate(poly):
            next_poly[idx] ^= coef
            next_poly[idx + 1] ^= _gf_mul(coef, root)
        poly = next_poly
    return poly


def _rs_encode(data, ec_len):
    gen = _rs_generator(ec_len)
    res = list(data) + [0] * ec_len
    for i in range(len(data)):
        coef = res[i]
        if coef != 0:
            for j in range(1, len(gen)):
                res[i + j] ^= _gf_mul(gen[j], coef)
    return res[len(data):]


def _encode_qr_matrix(text):
    raw = text.encode('utf-8')
    chosen = None
    for row in _QR_VER_TABLE:
        # Byte mode: 4bit mode + 8bit count + 8*N bits + 4bit terminator <= data_cw * 8
        if 4 + 8 + len(raw) * 8 <= row[3] * 8:
            chosen = row
            break
    if not chosen:
        return None
    ver, _total_cw, ec_cw, data_cw, align_pos = chosen

    bits = []
    def push_bits(val, length):
        for k in range(length - 1, -1, -1):
            bits.append((val >> k) & 1)

    push_bits(0b0100, 4)  # Byte mode
    push_bits(len(raw), 8)
    for b in raw:
        push_bits(b, 8)
    term_len = min(4, data_cw * 8 - len(bits))
    push_bits(0, term_len)
    while len(bits) % 8 != 0:
        bits.append(0)

    data_bytes = []
    for i in range(0, len(bits), 8):
        val = 0
        for b in bits[i:i + 8]:
            val = (val << 1) | b
        data_bytes.append(val)

    pad_idx = 0
    while len(data_bytes) < data_cw:
        data_bytes.append(0xEC if pad_idx % 2 == 0 else 0x11)
        pad_idx += 1

    # Version 1~5 均为单块；Version 6 (ECC-L) 拆分为 2 块 (68 + 68, 每块 18 EC)
    if ver == 6:
        b1, b2 = data_bytes[:68], data_bytes[68:]
        e1, e2 = _rs_encode(b1, 18), _rs_encode(b2, 18)
        codewords = []
        for idx in range(68):
            codewords.append(b1[idx])
            codewords.append(b2[idx])
        for idx in range(18):
            codewords.append(e1[idx])
            codewords.append(e2[idx])
    else:
        ec_bytes = _rs_encode(data_bytes, ec_cw)
        codewords = data_bytes + ec_bytes

    size = ver * 4 + 17
    mat = [[None] * size for _ in range(size)]
    is_func = [[False] * size for _ in range(size)]

    def set_func(r, c, val):
        if 0 <= r < size and 0 <= c < size:
            mat[r][c] = 1 if val else 0
            is_func[r][c] = True

    def place_finder(top, left):
        for dr in range(-1, 8):
            for dc in range(-1, 8):
                rr, cc = top + dr, left + dc
                if not (0 <= rr < size and 0 <= cc < size):
                    continue
                if dr in (-1, 7) or dc in (-1, 7):
                    set_func(rr, cc, 0)
                elif dr in (0, 6) or dc in (0, 6) or (2 <= dr <= 4 and 2 <= dc <= 4):
                    set_func(rr, cc, 1)
                else:
                    set_func(rr, cc, 0)

    place_finder(0, 0)
    place_finder(0, size - 7)
    place_finder(size - 7, 0)

    # Alignment patterns
    for ar in align_pos:
        for ac in align_pos:
            if is_func[ar][ac]:
                continue
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    val = 1 if (abs(dr) == 2 or abs(dc) == 2 or (dr == 0 and dc == 0)) else 0
                    set_func(ar + dr, ac + dc, val)

    # Timing patterns
    for i in range(8, size - 8):
        val = 1 if i % 2 == 0 else 0
        if not is_func[6][i]:
            set_func(6, i, val)
        if not is_func[i][6]:
            set_func(i, 6, val)

    # Dark module + reserve format info
    set_func(size - 8, 8, 1)
    for i in range(9):
        if not is_func[8][i]:
            set_func(8, i, 0)
        if not is_func[i][8]:
            set_func(i, 8, 0)
    for i in range(8):
        if not is_func[8][size - 1 - i]:
            set_func(8, size - 1 - i, 0)
        if not is_func[size - 1 - i][8]:
            set_func(size - 1 - i, 8, 0)

    # Place data bits in zig-zag
    bit_stream = []
    for cw in codewords:
        for k in range(7, -1, -1):
            bit_stream.append((cw >> k) & 1)

    bit_idx = 0
    col = size - 1
    upward = True
    while col > 0:
        if col == 6:
            col -= 1
        rows = range(size - 1, -1, -1) if upward else range(size)
        for r in rows:
            for c in (col, col - 1):
                if not is_func[r][c]:
                    mat[r][c] = bit_stream[bit_idx] if bit_idx < len(bit_stream) else 0
                    bit_idx += 1
        upward = not upward
        col -= 2

    def mask_fn(m_id, r, c):
        if m_id == 0:
            return (r + c) % 2 == 0
        if m_id == 1:
            return r % 2 == 0
        if m_id == 2:
            return c % 3 == 0
        if m_id == 3:
            return (r + c) % 3 == 0
        if m_id == 4:
            return ((r // 2) + (c // 3)) % 2 == 0
        if m_id == 5:
            return ((r * c) % 2 + (r * c) % 3) == 0
        if m_id == 6:
            return (((r * c) % 2 + (r * c) % 3) % 2) == 0
        return (((r + c) % 2 + (r * c) % 3) % 2) == 0

    def format_bits(m_id):
        # ECC Level L = 01
        data = (0b01 << 3) | m_id
        d = data << 10
        g = 0b10100110111
        for i in range(4, -1, -1):
            if d & (1 << (i + 10)):
                d ^= g << i
        return ((data << 10) | d) ^ 0b101010000010010

    def apply_format(grid, m_id):
        fmt = format_bits(m_id)
        for i in range(6):
            b = (fmt >> i) & 1
            grid[8][size - 1 - i] = b
            grid[i][8] = b
        grid[8][size - 7] = (fmt >> 6) & 1
        grid[7][8] = (fmt >> 6) & 1
        grid[8][size - 8] = (fmt >> 7) & 1
        grid[8][8] = (fmt >> 7) & 1
        grid[size - 7][8] = (fmt >> 8) & 1
        grid[8][7] = (fmt >> 8) & 1
        for i in range(9, 15):
            b = (fmt >> i) & 1
            grid[size - 15 + i][8] = b
            grid[8][14 - i] = b

    def penalty(grid):
        score = 0
        for r in range(size):
            run = 1
            for c in range(1, size):
                if grid[r][c] == grid[r][c - 1]:
                    run += 1
                    if run == 5:
                        score += 3
                    elif run > 5:
                        score += 1
                else:
                    run = 1
        for c in range(size):
            run = 1
            for r in range(1, size):
                if grid[r][c] == grid[r - 1][c]:
                    run += 1
                    if run == 5:
                        score += 3
                    elif run > 5:
                        score += 1
                else:
                    run = 1
        for r in range(size - 1):
            for c in range(size - 1):
                s = grid[r][c] + grid[r][c + 1] + grid[r + 1][c] + grid[r + 1][c + 1]
                if s == 0 or s == 4:
                    score += 3
        return score

    best_grid = None
    best_score = 10 ** 9
    for m_id in range(8):
        g = [list(row) for row in mat]
        for r in range(size):
            for c in range(size):
                if not is_func[r][c] and mask_fn(m_id, r, c):
                    g[r][c] ^= 1
        apply_format(g, m_id)
        sc = penalty(g)
        if sc < best_score:
            best_score = sc
            best_grid = g
    return best_grid


def render_qr_svg(text, css_class='qr-svg'):
    """生成零依赖标准 QR SVG；内容过长返回空字符串由页面展示大号 URL 兜底"""
    grid = _encode_qr_matrix(text)
    if not grid:
        return ''
    n = len(grid)
    quiet = 4
    total = n + quiet * 2
    rects = []
    for r in range(n):
        for c in range(n):
            if grid[r][c]:
                rects.append(f'<rect x="{c + quiet}" y="{r + quiet}" width="1" height="1"/>')
    return (
        f'<svg class="{css_class}" xmlns="http://www.w3.org/2000/svg" '
        f'viewBox="0 0 {total} {total}" shape-rendering="crispEdges" role="img" '
        f'aria-label="{html.escape(text)}">'
        f'<rect width="{total}" height="{total}" fill="#ffffff"/>'
        f'<g fill="#0f172a">{"".join(rects)}</g></svg>'
    )


# ============================================================================
# 题库列表 & 局域网互传存储辅助
# ============================================================================
def _fmt_bytes(num):
    num = int(num or 0)
    if num <= 0:
        return '未知大小'
    if num < 1024:
        return f'{num} B'
    if num < 1024 * 1024:
        return f'{max(1, round(num / 1024))} KB'
    return f'{num / (1024 * 1024):.1f} MB'


def _is_within_dir(root_dir, target_path):
    """判断 target_path 是否严格位于 root_dir 内部；跨盘符符号链接触发 ValueError 时安全返回 False。"""
    try:
        return os.path.normcase(os.path.commonpath([root_dir, target_path])) == os.path.normcase(root_dir)
    except ValueError:
        return False


def build_bank_manifest(bank_root=None):
    """按实际可下载文件生成清单，并沿用已有清单中的题库资料。"""
    manifest = {}
    entries = []
    seen_files = set()
    root = os.path.realpath(bank_root or ROOT)
    manifest_path = os.path.join(root, 'manifest.json')
    if os.path.isfile(manifest_path):
        try:
            with open(manifest_path, 'r', encoding='utf-8-sig') as f:
                data = json.load(f)
            if isinstance(data, dict):
                manifest.update(data)
            raw_list = data if isinstance(data, list) else (data.get('banks') if isinstance(data, dict) else [])
            if isinstance(raw_list, list):
                for it in raw_list:
                    if not isinstance(it, dict) or not it.get('file'):
                        continue
                    rel_raw = str(it.get('file'))
                    decoded = urllib.parse.unquote(rel_raw)
                    parts = decoded.replace('\\', '/').split('/')
                    if any(p in ('', '.', '..') or ':' in p or '\x00' in p for p in parts):
                        continue
                    disk_path = os.path.realpath(os.path.join(root, *parts))
                    if not _is_within_dir(root, disk_path):
                        continue
                    if not os.path.isfile(disk_path):
                        continue
                    file_key = os.path.normcase(disk_path)
                    if file_key in seen_files:
                        continue
                    try:
                        count = max(0, int(it.get('count') or it.get('questions') or 0))
                    except (ValueError, TypeError, OverflowError):
                        continue
                    seen_files.add(file_key)
                    entries.append({
                        **it,
                        'name': str(it.get('name') or os.path.splitext(os.path.basename(disk_path))[0]),
                        'file': urllib.parse.quote('/'.join(parts)),
                        'filename': os.path.basename(disk_path),
                        'size': os.path.getsize(disk_path),
                        'count': count,
                        'version': str(it.get('version') or it.get('updatedAt') or ''),
                        'description': str(it.get('description') or it.get('desc') or ''),
                    })
        except (OSError, ValueError):
            pass

    if os.path.isdir(root):
        for fname in sorted(os.listdir(root)):
            if not fname.lower().endswith('.bank'):
                continue
            fpath = os.path.realpath(os.path.join(root, fname))
            if os.path.normcase(fpath) in seen_files:
                continue
            if not _is_within_dir(root, fpath):
                continue
            if not os.path.isfile(fpath):
                continue
            entries.append({
                'name': os.path.splitext(fname)[0],
                'file': urllib.parse.quote(fname),
                'filename': fname,
                'size': os.path.getsize(fpath),
                'count': 0,
                'version': '',
                'description': '本地题库包（点击直接下载到手机导入）',
            })
    manifest['banks'] = entries
    return manifest


def load_bank_catalog(bank_root=None):
    return build_bank_manifest(bank_root)['banks']


def _safe_sync_id(raw_id):
    return bool(raw_id and re.fullmatch(r'[A-Za-z0-9_-]{4,64}', str(raw_id)))


def _sync_index_path():
    return os.path.join(SYNC_INBOX_DIR, 'index.json')


def _load_sync_index():
    with _SYNC_INDEX_LOCK:
        os.makedirs(SYNC_INBOX_DIR, exist_ok=True)
        idx_file = _sync_index_path()
        if not os.path.isfile(idx_file):
            return []
        try:
            with open(idx_file, 'r', encoding='utf-8') as f:
                arr = json.load(f)
            return arr if isinstance(arr, list) else []
        except Exception:
            return []


def _save_sync_index(items):
    with _SYNC_INDEX_LOCK:
        os.makedirs(SYNC_INBOX_DIR, exist_ok=True)
        tmp_path = _sync_index_path() + '.tmp'
        with open(tmp_path, 'w', encoding='utf-8') as f:
            json.dump(items, f, ensure_ascii=False, indent=2)
        os.replace(tmp_path, _sync_index_path())


def _summarize_backup_bytes(raw_bytes):
    """提取 .qsbak(gzip) 或 .json 备份的题库数、答题数、生词数摘要；限制最大解压体积防 Gzip 炸弹。"""
    try:
        data_bytes = raw_bytes
        if len(raw_bytes) >= 2 and raw_bytes[0] == 0x1F and raw_bytes[1] == 0x8B:
            chunks = []
            total = 0
            with gzip.GzipFile(fileobj=io.BytesIO(raw_bytes)) as gf:
                while True:
                    part = gf.read(65536)
                    if not part:
                        break
                    total += len(part)
                    if total > MAX_SYNC_DECOMPRESSED_BYTES:
                        return '压缩包体积超限', False
                    chunks.append(part)
            data_bytes = b''.join(chunks)
        obj = json.loads(data_bytes.decode('utf-8-sig'))
        if not isinstance(obj, dict) or not isinstance(obj.get('banks'), dict):
            return '普通文件', False
        banks = obj['banks']
        answered = 0
        for b in banks.values():
            if isinstance(b, dict) and isinstance(b.get('answers'), dict):
                answered += sum(1 for r in b['answers'].values() if isinstance(r, dict) and r.get('answered'))
        vocab = 0
        vbb = obj.get('vocabByBank')
        if isinstance(vbb, dict):
            vocab = sum(len(v) for v in vbb.values() if isinstance(v, list))
        elif isinstance(obj.get('vocab'), list):
            vocab = len(obj['vocab'])
        return f'{len(banks)} 个题库 · 答题 {answered} · 生词 {vocab}', True
    except Exception:
        return '非 JSON / 二进制包', False


def save_sync_upload(raw_bytes, filename='', device_name=''):
    os.makedirs(SYNC_INBOX_DIR, exist_ok=True)
    if not raw_bytes:
        raise ValueError('上传内容为空')
    if len(raw_bytes) > MAX_SYNC_UPLOAD_BYTES:
        raise ValueError(f'上传文件超过 {_fmt_bytes(MAX_SYNC_UPLOAD_BYTES)} 上限')

    clean_name = os.path.basename(str(filename or '').strip()) or '学习记录.json'
    clean_name = re.sub(r'[\\/:*?"<>|\r\n]+', '_', clean_name)[:80]
    ext = '.qsbak' if (len(raw_bytes) >= 2 and raw_bytes[0] == 0x1F and raw_bytes[1] == 0x8B) or clean_name.lower().endswith('.qsbak') else '.json'
    item_id = f'{int(time.time())}_{secrets.token_hex(4)}'
    stored_file = f'{item_id}{ext}'
    disk_path = os.path.join(SYNC_INBOX_DIR, stored_file)
    with open(disk_path, 'wb') as f:
        f.write(raw_bytes)

    summary, is_valid_backup = _summarize_backup_bytes(raw_bytes)
    entry = {
        'id': item_id,
        'storedFile': stored_file,
        'filename': clean_name,
        'device': (str(device_name or '').strip() or '未命名设备')[:40],
        'size': len(raw_bytes),
        'sizeText': _fmt_bytes(len(raw_bytes)),
        'summary': summary,
        'isValidBackup': is_valid_backup,
        'createdAt': time.strftime('%Y-%m-%d %H:%M:%S'),
    }

    with _SYNC_INDEX_LOCK:
        items = _load_sync_index()
        items.insert(0, entry)
        while len(items) > MAX_SYNC_ITEMS:
            removed = items.pop()
            old_p = os.path.join(SYNC_INBOX_DIR, str(removed.get('storedFile') or ''))
            if os.path.isfile(old_p):
                try:
                    os.remove(old_p)
                except Exception:
                    pass
        _save_sync_index(items)
    return entry


def delete_sync_item(item_id):
    if not _safe_sync_id(item_id):
        return False
    with _SYNC_INDEX_LOCK:
        items = _load_sync_index()
        kept = []
        deleted = False
        for it in items:
            if it.get('id') == item_id:
                deleted = True
                p = os.path.join(SYNC_INBOX_DIR, str(it.get('storedFile') or ''))
                if os.path.isfile(p):
                    try:
                        os.remove(p)
                    except Exception:
                        pass
            else:
                kept.append(it)
        if deleted:
            _save_sync_index(kept)
    return deleted


# ============================================================================
# HTML 页面模板（手机端题库下载大厅 / 扫码页 / 局域网双向互传页）
# ============================================================================
_COMMON_CSS = """
:root { --bg:#f4f7fb; --card:#ffffff; --ink:#0f172a; --ink2:#475569; --line:#e2e8f0; --pri:#0ea5e9; --pri2:#0284c7; --ok:#10b981; --err:#ef4444; }
* { box-sizing:border-box; }
body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif; background:var(--bg); color:var(--ink); line-height:1.55; }
.wrap { max-width:840px; margin:0 auto; padding:16px 14px 48px; }
.nav { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:16px; background:var(--card); padding:8px; border-radius:14px; border:1px solid var(--line); }
.nav a { flex:1 1 90px; text-align:center; text-decoration:none; padding:9px 10px; border-radius:10px; font-size:14px; font-weight:600; color:var(--ink2); }
.nav a.active { background:var(--pri); color:#fff; }
.hero { background:linear-gradient(135deg,#082b55,#0e4a8a); color:#fff; padding:18px 18px 16px; border-radius:16px; margin-bottom:16px; }
.hero h1 { margin:0 0 6px; font-size:20px; }
.hero p { margin:0; font-size:13px; opacity:.9; }
.card { background:var(--card); border:1px solid var(--line); border-radius:14px; padding:14px 16px; margin-bottom:12px; }
.bank-row { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; }
.bank-main { flex:1 1 240px; min-width:0; }
.bank-title { font-size:16px; font-weight:700; margin-bottom:4px; word-break:break-word; }
.bank-meta { font-size:12.5px; color:var(--ink2); margin-bottom:4px; }
.bank-desc { font-size:13px; color:var(--ink2); }
.btn { display:inline-flex; align-items:center; justify-content:center; border:none; border-radius:10px; padding:10px 16px; font-size:14px; font-weight:600; cursor:pointer; text-decoration:none; background:var(--pri); color:#fff; white-space:nowrap; }
.btn:hover { background:var(--pri2); }
.btn-ghost { background:#f1f5f9; color:var(--ink); }
.btn-danger { background:#fee2e2; color:#b91c1c; }
.tip { background:#eff6ff; border:1px solid #bfdbfe; color:#1e3a8a; border-radius:12px; padding:11px 14px; font-size:13px; margin-bottom:14px; }
.qr-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:14px; }
.qr-box { text-align:center; }
.qr-svg { width:min(100%,260px); height:auto; aspect-ratio:1; box-sizing:border-box; border:1px solid var(--line); border-radius:12px; padding:6px; background:#fff; }
.url-pill { display:inline-block; margin-top:8px; padding:6px 10px; border-radius:8px; background:#f1f5f9; font-family:ui-monospace,Consolas,monospace; font-size:13px; word-break:break-all; }
input[type="text"], textarea { width:100%; padding:10px 12px; border:1px solid var(--line); border-radius:10px; font-family:inherit; font-size:14px; }
textarea { min-height:92px; font-family:ui-monospace,Consolas,monospace; font-size:12.5px; }
.row-actions { display:flex; gap:8px; flex-wrap:wrap; margin-top:10px; }
.status-msg { font-size:13px; margin-top:8px; font-weight:600; }
.status-ok { color:var(--ok); }
.status-err { color:var(--err); }
.tag-row { display:flex; gap:6px; flex-wrap:wrap; margin-top:8px; }
.plat-tag { display:inline-block; padding:3px 9px; border-radius:999px; font-size:12px; font-weight:600; background:#e0f2fe; color:#0369a1; }
.card-highlight { border:2px solid var(--pri); background:#f8fbff; }
.badge-rec { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:700; background:var(--pri); color:#fff; margin-left:6px; vertical-align:middle; }
.push-banner { display:none; background:#ecfdf5; border:1px solid #6ee7b7; color:#065f46; border-radius:12px; padding:12px 14px; margin-bottom:14px; font-size:13.5px; }
"""


def _page_shell(active_tab, title, body_html):
    nav_items = [
        ('/', 'hall', '题库下载大厅'),
        ('/update', 'update', '软件更新推送'),
        ('/sync', 'sync', '进度互传 (/sync)'),
        ('/qr', 'qr', '扫码连接 (/qr)'),
    ]
    nav_html = ''.join(
        f'<a href="{href}" class="{"active" if key == active_tab else ""}">{label}</a>'
        for href, key, label in nav_items
    )
    return (
        '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1.0,viewport-fit=cover">'
        f'<title>{html.escape(title)} · 刷题壳局域网服务</title>'
        f'<style>{_COMMON_CSS}</style></head><body><div class="wrap">'
        f'<nav class="nav">{nav_html}</nav>{body_html}</div></body></html>'
    ).encode('utf-8')


def _detect_ua_platform(user_agent):
    ua = str(user_agent or '')
    if re.search(r'iPhone|iPad|iPod', ua, re.I):
        return 'ios'
    if re.search(r'Android', ua, re.I):
        if re.search(r'Tablet|Pad|SM-T|MatePad', ua, re.I) or not re.search(r'Mobile', ua, re.I):
            return 'android_tablet'
        return 'android'
    if re.search(r'Windows NT|Win64|WOW64', ua, re.I):
        return 'windows'
    return 'unknown'


def render_hall_html(host_label, push_state=None, bank_root=None):
    st = push_state or DEFAULT_PUSH_STATE
    if not st.get_config().get('enableBanks', True):
        body = (
            '<div class="hero">'
            '<h1>刷题壳 · 局域网题库下载大厅</h1>'
            f'<p>当前主机：{html.escape(host_label)}</p>'
            '</div>'
            '<div class="card">电脑端当前未勾选开启「题库下载大厅」，请前往 <a href="/update">软件更新推送 (/update)</a> 或联系电脑端开启。</div>'
        )
        return _page_shell('hall', '局域网题库下载大厅', body)

    banks = load_bank_catalog(bank_root)
    cards = []
    for b in banks:
        meta_parts = []
        if b['count']:
            meta_parts.append(f"{b['count']} 题")
        meta_parts.append(_fmt_bytes(b['size']))
        if b['version']:
            meta_parts.append(b['version'])
        meta = ' · '.join(meta_parts)
        desc_html = f'<div class="bank-desc">{html.escape(b["description"])}</div>' if b['description'] else ''
        cards.append(
            '<div class="card bank-row">'
            '<div class="bank-main">'
            f'<div class="bank-title">{html.escape(b["name"])}</div>'
            f'<div class="bank-meta">{html.escape(meta)}</div>'
            f'{desc_html}'
            '</div>'
            f'<a class="btn" href="/{b["file"]}" download="{html.escape(b["filename"])}">下载到手机</a>'
            '</div>'
        )
    if not cards:
        cards.append('<div class="card">当前 <code>题库包/</code> 目录下暂无 <code>.bank</code> 文件。</div>')

    body = (
        '<div class="hero">'
        '<h1>刷题壳 · 局域网题库下载大厅</h1>'
        f'<p>同 Wi-Fi 高速分发站（{html.escape(host_label)}） · 共 {len(banks)} 个题库包</p>'
        '</div>'
        '<div class="tip">'
        '<b>苹果手机导入步骤：</b>① 点下方「下载到手机」→ ② Safari 弹窗点「下载」存入「文件 → 下载项」→ ③ 切回桌面「刷题壳」→ 点「导入题库包」选择刚下载的 <code>.bank</code> 即可离线刷题。'
        '</div>'
        + ''.join(cards)
    )
    return _page_shell('hall', '局域网题库下载大厅', body)


def render_update_hall_html(host_label, user_agent='', push_state=None, release_root=None):
    st = push_state or DEFAULT_PUSH_STATE
    manifest = build_dynamic_update_manifest(st, release_root=release_root)
    lan_push = manifest.get('lanPush', {})
    enabled = lan_push.get('enabledPlatforms', [])
    ver = str(manifest.get('version') or '0.0.0')
    push_id = int(lan_push.get('pushId') or 1)
    push_msg = str(lan_push.get('message') or '')
    notes = str(manifest.get('releaseNotes') or '')
    ua_plat = _detect_ua_platform(user_agent)

    def _sha_short(val):
        s = str(val or '').strip()
        return s[:12] if s else '-'

    raw_cards = []
    if 'hotPatch' in manifest:
        hp = manifest['hotPatch']
        is_rec = ua_plat in ('windows', 'android', 'android_tablet')
        raw_cards.append((
            0 if is_rec else 2,
            'qsup',
            '极速热更新包 (.qsup)',
            f"v{hp.get('version', ver)} · {_fmt_bytes(hp.get('size', 0))} · SHA256: {_sha_short(hp.get('sha256'))}",
            'Windows 与 Android 通用增量热更：下载后直接双击或在 App「设置 → 软件更新」导入即可生效，完整保留题库与学习记录。',
            [('下载 .qsup 热更新包', '/' + hp['url'].lstrip('/'), '刷题壳-热更新.qsup')],
            is_rec,
        ))

    if 'windows' in manifest or 'windowsPortable' in manifest:
        is_rec = ua_plat == 'windows'
        links = []
        meta_parts = []
        if 'windows' in manifest:
            w = manifest['windows']
            meta_parts.append(f"安装包 {_fmt_bytes(w.get('size', 0))} (SHA256: {_sha_short(w.get('sha256'))})")
            links.append(('下载 Windows 安装包 (Setup.exe)', '/' + w['url'].lstrip('/'), '刷题壳-安装包.exe'))
        if 'windowsPortable' in manifest:
            wp = manifest['windowsPortable']
            meta_parts.append(f"绿色版 {_fmt_bytes(wp.get('size', 0))}")
            links.append(('下载绿色免安装版 (.exe)', '/' + wp['url'].lstrip('/'), '刷题壳.exe'))
        raw_cards.append((
            0 if is_rec else 3,
            'windows',
            'Windows 电脑客户端 (.exe)',
            f"v{ver} · " + ' | '.join(meta_parts),
            '支持 Setup 安装包一键覆盖原目录（保留数据与学习记录），也可直接运行绿色单文件版。',
            links,
            is_rec,
        ))

    if 'android' in manifest:
        a = manifest['android']
        is_rec = ua_plat == 'android'
        raw_cards.append((
            0 if is_rec else 4,
            'android',
            'Android 手机版 (.apk)',
            f"v{a.get('version', ver)} · {_fmt_bytes(a.get('size', 0))} · SHA256: {_sha_short(a.get('sha256'))}",
            '下载后点击 APK 覆盖安装即可升级，本地题库与学习记录保留。',
            [('下载手机版 APK', '/' + a['url'].lstrip('/'), '刷题壳.apk')],
            is_rec,
        ))

    if 'androidTablet' in manifest:
        t = manifest['androidTablet']
        is_rec = ua_plat == 'android_tablet'
        raw_cards.append((
            0 if is_rec else 5,
            'android_tablet',
            'Android 平板版 (.apk)',
            f"v{t.get('version', ver)} · {_fmt_bytes(t.get('size', 0))} · SHA256: {_sha_short(t.get('sha256'))}",
            '专为大屏平板适配（独立包名，支持横屏分栏与防误触手写标注）。',
            [('下载平板版 APK', '/' + t['url'].lstrip('/'), '刷题壳平板版.apk')],
            is_rec,
        ))

    if 'ios' in manifest:
        ios = manifest['ios']
        is_rec = ua_plat == 'ios'
        links = []
        meta_parts = []
        if ios.get('url'):
            meta_parts.append(f"单页离线HTML {_fmt_bytes(ios.get('size', 0))}")
            links.append(('下载苹果单页离线版 (.html)', '/' + ios['url'].lstrip('/'), '刷题壳-苹果特别版.html'))
        if ios.get('pwaUrl'):
            meta_parts.append(f"PWA静态包 {_fmt_bytes(ios.get('pwaSize', 0))}")
            links.append(('下载苹果静态托管包 (.zip)', '/' + ios['pwaUrl'].lstrip('/'), '刷题壳-苹果静态托管-免激活版.zip'))
        raw_cards.append((
            0 if is_rec else 6,
            'ios',
            '苹果 iOS / iPad 专版',
            f"v{ios.get('version', ver)} · " + ' | '.join(meta_parts),
            'Safari 下载后存入「文件」即可离线打开单页 HTML，或将 PWA 压缩包上传静态托管后「添加到主屏幕」。',
            links,
            is_rec,
        ))

    raw_cards.sort(key=lambda x: x[0])

    card_html_list = []
    for _prio, _pkey, title, meta_line, desc, links, is_rec in raw_cards:
        rec_badge = '<span class="badge-rec">最适配当前设备</span>' if is_rec else ''
        btns = ''.join(
            f'<a class="btn" href="{html.escape(href)}" download="{html.escape(dl_name)}">{html.escape(lbl)}</a>'
            for lbl, href, dl_name in links
        )
        card_html_list.append(
            f'<div class="card{" card-highlight" if is_rec else ""}">'
            f'<div class="bank-title">{html.escape(title)}{rec_badge}</div>'
            f'<div class="bank-meta">{html.escape(meta_line)}</div>'
            f'<div class="bank-desc" style="margin-bottom:10px;">{html.escape(desc)}</div>'
            f'<div class="row-actions" style="margin-top:0;">{btns}</div>'
            '</div>'
        )

    if not card_html_list:
        card_html_list.append(
            '<div class="card">当前勾选的适配平台在 <code>release/</code> 目录下暂无对应构建产物，请在电脑端启动台勾选平台或先执行打包。</div>'
        )

    plat_tags = ''.join(
        f'<span class="plat-tag">{html.escape(PLATFORM_META.get(p, {}).get("short", p))}</span>'
        for p in enabled
    ) or '<span class="plat-tag">未勾选任何平台</span>'

    manifest_full_url = f'http://{host_label}/update.json'
    notes_html = html.escape(notes).replace('\n', '<br>')
    body = (
        '<div class="hero">'
        f'<h1>{html.escape(lan_push.get("serverName") or "刷题壳 · 局域网软件更新推送")}</h1>'
        f'<p>当前发布版本 v{html.escape(ver)} · 推送批次 #{push_id} · {html.escape(push_msg)}</p>'
        f'<div class="tag-row">{plat_tags}</div>'
        '</div>'
        '<div id="live-push-banner" class="push-banner"></div>'
        '<div class="tip">'
        f'<b>更新说明：</b><br>{notes_html}'
        f'<div style="margin-top:8px;"><b>App 内置推送地址：</b><span class="url-pill" id="upd-json-url">{html.escape(manifest_full_url)}</span> '
        '<button type="button" class="btn btn-ghost" style="padding:5px 10px;font-size:12px;" id="copy-upd-btn">复制地址</button></div>'
        '</div>'
        + ''.join(card_html_list)
        + '<script>'
        '(function(){'
        'var curPush=' + str(push_id) + ';'
        'var copyBtn=document.getElementById("copy-upd-btn");'
        'if(copyBtn){copyBtn.onclick=function(){'
        'var txt=document.getElementById("upd-json-url").textContent;'
        'if(navigator.clipboard){navigator.clipboard.writeText(txt).then(function(){copyBtn.textContent="已复制";});}'
        '};}'
        'if(window.EventSource){'
        'try{var es=new EventSource("/api/update/stream");'
        'es.addEventListener("push",function(e){'
        'try{var d=JSON.parse(e.data||"{}");'
        'if(d.pushId&&d.pushId>curPush){'
        'var b=document.getElementById("live-push-banner");'
        'b.style.display="block";'
        'b.textContent="";'
        'var bld=document.createElement("b");bld.textContent="收到电脑端新推送 (#"+Number(d.pushId||0)+")：";'
        'b.appendChild(bld);'
        'b.appendChild(document.createTextNode(String(d.message||"")));'
        'var lnk=document.createElement("a");lnk.href="/update";lnk.style.marginLeft="8px";lnk.style.fontWeight="700";lnk.textContent="立即刷新列表";'
        'b.appendChild(document.createTextNode(" "));b.appendChild(lnk);'
        '}}catch(_){}'
        '});}catch(_){}'
        '}'
        '})();'
        '</script>'
    )
    return _page_shell('update', '局域网软件更新推送', body)


def render_qr_html(host_ips, port=None, push_state=None):
    p = int(port or PORT)
    st = push_state or DEFAULT_PUSH_STATE
    cfg = st.get_config()
    primary_ip = host_ips[0] if host_ips else '127.0.0.1'
    hall_url = f'http://{primary_ip}:{p}/'
    update_url = f'http://{primary_ip}:{p}/update'
    sync_url = f'http://{primary_ip}:{p}/sync'
    hall_svg = render_qr_svg(hall_url)
    update_svg = render_qr_svg(update_url)
    sync_svg = render_qr_svg(sync_url)

    plat_tags = ''.join(
        f'<span class="plat-tag">{html.escape(PLATFORM_META.get(k, {}).get("short", k))}</span>'
        for k in cfg.get('enabledPlatforms', [])
    )

    alt_html = ''
    if len(host_ips) > 1:
        alt_links = ''.join(f'<li><code>http://{html.escape(ip)}:{p}/update</code></li>' for ip in host_ips[1:])
        alt_html = f'<div class="card"><b>备用网卡地址</b>（若主地址无法连接请改用下方地址）：<ul>{alt_links}</ul></div>'

    body = (
        '<div class="hero">'
        '<h1>手机扫码 · 秒连刷题壳局域网服务</h1>'
        '<p>确保手机 / 平板 / 电脑与当前 Windows 电脑连接同一个 Wi-Fi 或手机热点</p>'
        f'<div class="tag-row">{plat_tags}</div>'
        '</div>'
        '<div class="qr-grid">'
        '<div class="card qr-box">'
        '<h3>1. 扫我下载 .bank 题库</h3>'
        f'{hall_svg}'
        f'<div class="url-pill">{html.escape(hall_url)}</div>'
        '</div>'
        '<div class="card qr-box">'
        '<h3>2. 扫我更新软件 (/update)</h3>'
        f'{update_svg}'
        f'<div class="url-pill">{html.escape(update_url)}</div>'
        '</div>'
        '<div class="card qr-box">'
        '<h3>3. 扫我互传学习进度</h3>'
        f'{sync_svg}'
        f'<div class="url-pill">{html.escape(sync_url)}</div>'
        '</div>'
        '</div>'
        + f'<div class="card"><b>App 更新清单接口：</b><code>http://{html.escape(primary_ip)}:{p}/update.json</code></div>'
        + alt_html
    )
    return _page_shell('qr', '扫码连接局域网服务', body)


def render_sync_html(host_label, push_state=None):
    st = push_state or DEFAULT_PUSH_STATE
    if not st.get_config().get('enableSync', True):
        body = (
            '<div class="hero">'
            '<h1>进度双向互传中转</h1>'
            f'<p>当前主机：{html.escape(host_label)}</p>'
            '</div>'
            '<div class="card">电脑端当前未勾选开启「进度双向互传」服务，请在电脑端启动台勾选开启。</div>'
        )
        return _page_shell('sync', '进度双向互传中转', body)
    body = (
        '<div class="hero">'
        '<h1>苹果 ↔ Windows 进度双向互传中转</h1>'
        f'<p>纯局域网本地中转（{html.escape(host_label)}），支持 .qsbak 压缩包与 .json 学习记录</p>'
        '</div>'
        '<div class="tip">'
        '<b>使用流程：</b>在「刷题壳 → 设置 → 导出学习记录」下载 <code>.qsbak</code> 或复制 JSON；在本页上传到电脑中转区后，另一台设备直接下载或在「导入学习记录」选「智能融合」，双端刷题与生词进度合并保留不丢失。'
        '</div>'
        '<div class="card">'
        '<h3 style="margin-top:0;">上传进度到中转区</h3>'
        '<label style="display:block;font-size:13px;font-weight:600;margin-bottom:6px;">设备标识（便于区分来源）</label>'
        '<input id="sync-device" type="text" placeholder="例如：我的 iPhone 或 Windows 电脑">'
        '<div style="margin-top:10px;">'
        '<label style="display:block;font-size:13px;font-weight:600;margin-bottom:6px;">方式 A：选择 .qsbak / .json 备份文件</label>'
        '<input id="sync-file" type="file" accept=".qsbak,.json,application/json,application/gzip,application/octet-stream">'
        '</div>'
        '<div style="margin-top:10px;">'
        '<label style="display:block;font-size:13px;font-weight:600;margin-bottom:6px;">方式 B：直接粘贴导出的备份 JSON</label>'
        '<textarea id="sync-text" placeholder="在此粘贴 JSON 内容（如不使用文件上传）..."></textarea>'
        '</div>'
        '<div class="row-actions">'
        '<button class="btn" id="sync-upload-btn" type="button">上传到电脑中转区</button>'
        '<button class="btn btn-ghost" id="sync-refresh-btn" type="button">刷新列表</button>'
        '</div>'
        '<div id="sync-status" class="status-msg"></div>'
        '</div>'
        '<div class="card">'
        '<h3 style="margin-top:0;">已收到的进度文件列表</h3>'
        '<div id="sync-list">加载中…</div>'
        '</div>'
        '<script>'
        '(function(){'
        'var devEl=document.getElementById("sync-device");'
        'if(/iPhone|iPad/i.test(navigator.userAgent))devEl.value="iPhone / iPad";'
        'else if(/Windows/i.test(navigator.userAgent))devEl.value="Windows 电脑";'
        'var st=document.getElementById("sync-status");'
        'function setSt(m,ok){st.textContent=m||"";st.className="status-msg "+(ok===true?"status-ok":(ok===false?"status-err":""));}'
        'function esc(s){return String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}'
        'async function loadList(){'
        'var box=document.getElementById("sync-list");'
        'try{var r=await fetch("/api/sync/list",{cache:"no-store"});var d=await r.json();var arr=(d&&d.items)||[];'
        'if(!arr.length){box.innerHTML="<div style=\\"color:#64748b;font-size:13px\\">暂无上传记录</div>";return;}'
        'box.innerHTML=arr.map(function(it){return "<div class=\\"card\\" style=\\"margin-bottom:8px;\\">"+"'
        '<div class=\\"bank-row\\"><div class=\\"bank-main\\">'
        '<div class=\\"bank-title\\">"+esc(it.device)+" · "+esc(it.filename)+"</div>'
        '<div class=\\"bank-meta\\">"+esc(it.createdAt)+" · "+esc(it.sizeText)+" · "+esc(it.summary)+"</div>'
        '</div><div class=\\"row-actions\\" style=\\"margin-top:0\\">'
        '<a class=\\"btn\\" href=\\"/api/sync/download/"+encodeURIComponent(it.id)+"\\" download=\\""+esc(it.filename)+"\\">下载</a>'
        '<button class=\\"btn btn-danger\\" type=\\"button\\" data-del=\\""+esc(it.id)+"\\">删除</button>'
        '</div></div></div>";}).join("");'
        'box.querySelectorAll("[data-del]").forEach(function(b){b.onclick=async function(){'
        'await fetch("/api/sync/item/"+encodeURIComponent(b.dataset.del),{method:"DELETE"});loadList();};});'
        '}catch(e){box.textContent="列表加载失败";}'
        '}'
        'document.getElementById("sync-refresh-btn").onclick=loadList;'
        'document.getElementById("sync-upload-btn").onclick=async function(){'
        'var file=document.getElementById("sync-file").files[0];'
        'var txt=document.getElementById("sync-text").value.trim();'
        'if(!file&&!txt){setSt("请先选择备份文件或粘贴 JSON 内容",false);return;}'
        'setSt("正在上传…");'
        'try{'
        'var body=file?file:txt;'
        'var headers={"X-Device-Name":encodeURIComponent(devEl.value.trim()||"未知设备"),"X-File-Name":encodeURIComponent(file?file.name:"学习记录.json")};'
        'if(!file)headers["Content-Type"]="application/json; charset=utf-8";'
        'var r=await fetch("/api/sync/upload",{method:"POST",headers:headers,body:body});'
        'var d=await r.json();'
        'if(!r.ok||!d.ok)throw new Error((d&&d.error)||"上传失败");'
        'document.getElementById("sync-file").value="";document.getElementById("sync-text").value="";'
        'setSt("上传成功："+d.item.summary,true);loadList();'
        '}catch(e){setSt("上传失败："+(e.message||e),false);}'
        '};'
        'loadList();'
        '})();'
        '</script>'
    )
    return _page_shell('sync', '进度双向互传中转', body)


class BankHandler(http.server.SimpleHTTPRequestHandler):
    push_state = DEFAULT_PUSH_STATE
    release_root = None
    listen_port = PORT
    log_callback = None
    stop_event = None

    def setup(self):
        super().setup()
        try:
            self.connection.settimeout(20.0)
        except Exception:
            pass

    def _push_state(self):
        return getattr(self, 'push_state', None) or DEFAULT_PUSH_STATE

    def _release_root(self):
        return getattr(self, 'release_root', None) or RELEASE_ROOT

    def _listen_port(self):
        return int(getattr(self, 'listen_port', PORT) or PORT)

    def _is_loopback_client(self):
        addr = (self.client_address[0] if getattr(self, 'client_address', None) else '') or ''
        return addr in ('127.0.0.1', '::1', '::ffff:127.0.0.1')

    def _is_loopback_admin_request(self):
        if not self._is_loopback_client():
            return False
        sfs = (self.headers.get('Sec-Fetch-Site') or '').strip().lower()
        if sfs and sfs not in ('same-origin', 'none'):
            return False
        origin = (self.headers.get('Origin') or '').strip()
        if origin:
            try:
                u = urllib.parse.urlsplit(origin)
                if u.scheme.lower() not in ('http', 'https') or (u.hostname or '').lower() not in ('127.0.0.1', 'localhost', '::1'):
                    return False
            except Exception:
                return False
        return True

    def _query_params(self):
        if '?' not in self.path:
            return {}
        qs = self.path.split('?', 1)[1].split('#', 1)[0]
        parsed = urllib.parse.parse_qs(qs, keep_blank_values=False)
        return {k: (v[0] if v else '') for k, v in parsed.items()}

    def _record_client_from_req(self, action):
        params = self._query_params()
        plat = params.get('platform') or _detect_ua_platform(self.headers.get('User-Agent', ''))
        ver = params.get('version') or ''
        ip = (self.client_address[0] if getattr(self, 'client_address', None) else '') or 'unknown'
        if params.get('platform') or action.startswith('download:') or action in ('open_update_page', 'sse_subscribe'):
            self._push_state().record_client(ip, plat, ver, action)

    def _send_bytes(self, code, content_type, data, extra_headers=None):
        self.send_response(code)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def _send_json(self, code, obj):
        data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self._send_bytes(code, 'application/json; charset=utf-8', data)

    @staticmethod
    def _normalize_req_path(path):
        """统一去除查询串与锚点并做最多两轮 URL 解码，防止双重编码或编码斜杠绕过路由鉴权。"""
        clean = str(path or '').split('?', 1)[0].split('#', 1)[0]
        decoded = urllib.parse.unquote(clean)
        decoded_twice = urllib.parse.unquote(decoded)
        return decoded_twice.replace('\\', '/')

    @staticmethod
    def _has_dot_segments(raw_path):
        """检测路径中是否包含 . / .. 或空字节/冒号等越界段。"""
        parts = [p for p in str(raw_path or '').split('/') if p]
        return '..' in parts or '.' in parts or any(':' in p or '\x00' in p for p in parts)

    def translate_path(self, path):
        clean_norm = self._normalize_req_path(path)
        rel_root = self._release_root()
        abs_release = os.path.abspath(rel_root)
        if clean_norm == '/update.json':
            return os.path.join(abs_release, 'update.json')
        if clean_norm == '/updates' or clean_norm.startswith('/updates/'):
            rel = clean_norm[len('/updates'):].lstrip('/')
            if self._has_dot_segments(rel):
                return os.path.join(abs_release, '__forbidden_invalid_path__')
            parts = [p for p in rel.split('/') if p]
            candidate = os.path.abspath(os.path.join(abs_release, *parts)) if parts else abs_release
            if candidate != abs_release and not candidate.startswith(abs_release + os.sep):
                return os.path.join(abs_release, '__forbidden_out_of_bounds__')
            return candidate
        return super().translate_path(path)

    def send_head(self):
        clean = self.path.split('?', 1)[0].split('#', 1)[0]
        clean_norm = self._normalize_req_path(self.path)
        st = self._push_state()
        rel_root = os.path.abspath(self._release_root())
        if not st.get_config().get('enableBanks', True):
            is_allowed_update_route = (
                clean_norm == '/update.json'
                or (clean_norm.startswith('/updates/') and not self._has_dot_segments(clean_norm[len('/updates/'):]))
            )
            if not is_allowed_update_route:
                self.send_error(403, 'Banks service disabled')
                return None
            resolved_chk = os.path.abspath(self.translate_path(self.path))
            if resolved_chk != rel_root and not resolved_chk.startswith(rel_root + os.sep):
                self.send_error(403, 'Banks service disabled')
                return None
        if clean_norm == '/manifest.json':
            manifest = build_bank_manifest(self.directory)
            data = json.dumps(manifest, ensure_ascii=False).encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            return io.BytesIO(data)
        path = self.translate_path(self.path)
        if (clean_norm == '/updates' or clean_norm.startswith('/updates/')) and os.path.isdir(path):
            self.send_error(403, 'Directory listing forbidden')
            return None
        is_bank = os.path.isfile(path) and path.lower().endswith('.bank')
        is_update_file = clean_norm.startswith('/updates/') and os.path.isfile(path)
        if is_bank or is_update_file:
            ctype = mimetypes.guess_type(path)[0] or 'application/octet-stream'
            f = None
            try:
                f = open(path, 'rb')
                fs = os.fstat(f.fileno())
                self.send_response(200)
                self.send_header('Content-Type', ctype)
                self.send_header('Content-Length', str(fs[6]))
                fname = os.path.basename(path)
                if is_bank or not fname.lower().endswith('.html'):
                    self.send_header('Content-Disposition', f"attachment; filename*=UTF-8''{urllib.parse.quote(fname)}")
                self.end_headers()
                if is_update_file:
                    self._record_client_from_req('download:' + fname)
                return f
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                if f is not None:
                    try:
                        f.close()
                    except Exception:
                        pass
                return None
            except OSError:
                if f is not None:
                    try:
                        f.close()
                    except Exception:
                        pass
                self.send_error(404, 'File not found')
                return None
        return super().send_head()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        clean = self.path.split('?', 1)[0].split('#', 1)[0]
        p = self._listen_port()
        host_header = self.headers.get('Host') or f'{lan_ips()[0]}:{p}'
        st = self._push_state()
        rel_root = self._release_root()

        if clean.startswith('/api/bank-parts/'):
            name = urllib.parse.unquote(clean[len('/api/bank-parts/'):])
            if any(c in name for c in '/\\:\x00'):
                self._send_json(400, {'error': '题库文件名无效'})
                return
            root = os.path.realpath(self.directory)
            path = os.path.realpath(os.path.join(root, name))
            if (not st.get_config().get('enableBanks', True) or not name.lower().endswith('.bank')
                    or os.path.dirname(path) != root or not os.path.isfile(path)):
                self._send_json(404, {'error': '题库不可用'})
                return
            args = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            digest = _cached_sha256(path)
            size, step = os.path.getsize(path), 512 * 1024
            if 'part' not in args:
                self._send_json(200, dict(format=1, sha256=digest, size=size, step=step))
                return
            if args.get('sha256') != [digest]:
                self._send_json(409, {'error': '题库已变更'})
                return
            try:
                start = int(args['part'][0]) * step
            except ValueError:
                start = -1
            if not 0 <= start < size:
                self._send_json(416, {'error': '分段越界'})
                return
            with open(path, 'rb') as stream:
                stream.seek(start)
                self._send_bytes(200, 'application/octet-stream', stream.read(step))
            return

        if clean in ('/', '/index.html'):
            self._send_bytes(200, 'text/html; charset=utf-8', render_hall_html(host_header, push_state=st, bank_root=self.directory))
            return
        if clean in ('/update', '/update/'):
            self._record_client_from_req('open_update_page')
            ua = self.headers.get('User-Agent', '')
            self._send_bytes(
                200,
                'text/html; charset=utf-8',
                render_update_hall_html(host_header, user_agent=ua, push_state=st, release_root=rel_root),
            )
            return
        if clean == '/update.json':
            self._record_client_from_req('check_manifest')
            manifest = build_dynamic_update_manifest(st, release_root=rel_root)
            self._send_json(200, manifest)
            return
        if clean == '/api/update/status':
            self._record_client_from_req('poll_status')
            self._send_json(200, st.snapshot_status(release_root=rel_root))
            return
        if clean == '/api/update/clients':
            self._send_json(200, {'ok': True, 'clients': st.list_clients()})
            return
        if clean == '/api/update/stream':
            self._record_client_from_req('sse_subscribe')
            sub_q = st.subscribe_sse()
            if sub_q is None:
                self._send_json(503, {'ok': False, 'error': '订阅连接数已达上限'})
                return
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
            self.send_header('Connection', 'keep-alive')
            self.send_header('X-Accel-Buffering', 'no')
            self.end_headers()
            stop_evt = getattr(self, 'stop_event', None)
            try:
                init_json = json.dumps(st.snapshot_status(release_root=rel_root), ensure_ascii=False)
                self.wfile.write(f'event: status\ndata: {init_json}\n\n'.encode('utf-8'))
                self.wfile.flush()
                while not (stop_evt is not None and stop_evt.is_set()):
                    try:
                        item = sub_q.get(timeout=5.0)
                        if item is None:
                            break
                        evt_name, evt_data = item
                        self.wfile.write(f'event: {evt_name}\ndata: {evt_data}\n\n'.encode('utf-8'))
                        self.wfile.flush()
                    except queue.Empty:
                        if stop_evt is not None and stop_evt.is_set():
                            break
                        self.wfile.write(b': keepalive\n\n')
                        self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                pass
            finally:
                st.unsubscribe_sse(sub_q)
            return
        if clean == '/qr':
            self._send_bytes(200, 'text/html; charset=utf-8', render_qr_html(lan_ips(), port=p, push_state=st))
            return
        if clean == '/sync':
            self._send_bytes(200, 'text/html; charset=utf-8', render_sync_html(host_header, push_state=st))
            return
        if clean == '/api/sync/list':
            if not st.get_config().get('enableSync', True):
                self._send_json(403, {'ok': False, 'error': '进度互传服务未开启'})
                return
            self._send_json(200, {'ok': True, 'items': _load_sync_index()})
            return
        if clean.startswith('/api/sync/download/'):
            if not st.get_config().get('enableSync', True):
                self._send_json(403, {'ok': False, 'error': '进度互传服务未开启'})
                return
            item_id = urllib.parse.unquote(clean[len('/api/sync/download/'):])
            if not _safe_sync_id(item_id):
                self._send_json(400, {'ok': False, 'error': '非法文件 ID'})
                return
            items = _load_sync_index()
            match = next((it for it in items if it.get('id') == item_id), None)
            if not match:
                self._send_json(404, {'ok': False, 'error': '记录不存在'})
                return
            fpath = os.path.join(SYNC_INBOX_DIR, str(match.get('storedFile') or ''))
            if not os.path.isfile(fpath):
                self._send_json(404, {'ok': False, 'error': '文件已丢失'})
                return
            with open(fpath, 'rb') as f:
                raw = f.read()
            fname = str(match.get('filename') or match.get('storedFile') or 'backup.qsbak')
            self._send_bytes(
                200,
                'application/octet-stream',
                raw,
                {'Content-Disposition': f"attachment; filename*=UTF-8''{urllib.parse.quote(fname)}"}
            )
            return
        super().do_GET()

    def _read_json_body(self, max_bytes=262144):
        try:
            length = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        if length > max_bytes:
            raise ValueError('请求体过大')
        raw = self.rfile.read(length)
        return json.loads(raw.decode('utf-8-sig'))

    def do_POST(self):
        clean = self.path.split('?', 1)[0].split('#', 1)[0]
        st = self._push_state()
        rel_root = self._release_root()

        if clean == '/api/update/push':
            if not self._is_loopback_admin_request():
                self._send_json(403, {'ok': False, 'error': '仅允许本机控制台触发推送'})
                return
            try:
                payload = self._read_json_body()
                snap = st.trigger_push(
                    message=payload.get('message', ''),
                    force_patch=payload.get('forcePatch'),
                    release_notes=payload.get('releaseNotes'),
                    enabled_platforms=payload.get('enabledPlatforms'),
                    release_root=rel_root,
                )
                self._send_json(200, snap)
            except Exception as exc:
                self._send_json(400, {'ok': False, 'error': str(exc)})
            return

        if clean == '/api/update/config':
            if not self._is_loopback_admin_request():
                self._send_json(403, {'ok': False, 'error': '仅允许本机控制台修改推送配置'})
                return
            try:
                payload = self._read_json_body()
                st.update_config(
                    enabled_platforms=payload.get('enabledPlatforms'),
                    enable_banks=payload.get('enableBanks'),
                    enable_sync=payload.get('enableSync'),
                    force_patch=payload.get('forcePatch'),
                    release_notes=payload.get('releaseNotes'),
                    server_name=payload.get('serverName'),
                    release_root=rel_root,
                )
                self._send_json(200, st.snapshot_status(release_root=rel_root))
            except Exception as exc:
                self._send_json(400, {'ok': False, 'error': str(exc)})
            return

        if not st.get_config().get('enableSync', True) and clean.startswith('/api/sync/'):
            self._send_json(403, {'ok': False, 'error': '进度互传服务未开启'})
            return

        if clean.startswith('/api/sync/delete/'):
            item_id = urllib.parse.unquote(clean[len('/api/sync/delete/'):])
            ok = delete_sync_item(item_id)
            self._send_json(200 if ok else 404, {'ok': ok})
            return
        if clean != '/api/sync/upload':
            self._send_json(404, {'ok': False, 'error': 'Not found'})
            return
        try:
            length = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            length = 0
        if length <= 0:
            self._send_json(400, {'ok': False, 'error': '空请求体'})
            return
        if length > MAX_SYNC_UPLOAD_BYTES:
            self._send_json(413, {'ok': False, 'error': '上传包超过 20 MB 限制'})
            return
        raw_body = self.rfile.read(length)
        if len(raw_body) != length:
            self._send_json(400, {'ok': False, 'error': '上传数据不完整'})
            return
        ctype = self.headers.get('Content-Type') or ''
        device = urllib.parse.unquote(self.headers.get('X-Device-Name') or '')
        filename = urllib.parse.unquote(self.headers.get('X-File-Name') or '')

        if 'multipart/form-data' in ctype.lower():
            msg_bytes = (f'Content-Type: {ctype}\r\nMIME-Version: 1.0\r\n\r\n').encode('latin-1') + raw_body
            parsed = email.parser.BytesParser(policy=email.policy.default).parsebytes(msg_bytes)
            file_bytes = b''
            for part in parsed.iter_parts():
                cd = part.get('Content-Disposition', '')
                name_m = re.search(r'name="([^"]+)"', cd)
                fn_m = re.search(r'filename="([^"]+)"', cd)
                field_name = name_m.group(1) if name_m else ''
                payload = part.get_payload(decode=True) or b''
                if fn_m or field_name == 'file':
                    file_bytes = payload
                    if fn_m and not filename:
                        filename = fn_m.group(1)
                elif field_name == 'device' and not device:
                    device = payload.decode('utf-8', errors='replace')
            raw_body = file_bytes

        try:
            item = save_sync_upload(raw_body, filename=filename, device_name=device)
            self._send_json(200, {'ok': True, 'item': item})
        except ValueError as ve:
            self._send_json(400, {'ok': False, 'error': str(ve)})
        except Exception as exc:
            self._send_json(500, {'ok': False, 'error': str(exc)})

    def do_DELETE(self):
        clean = self.path.split('?', 1)[0].split('#', 1)[0]
        st = self._push_state()
        if not st.get_config().get('enableSync', True) and clean.startswith('/api/sync/'):
            self._send_json(403, {'ok': False, 'error': '进度互传服务未开启'})
            return
        if clean.startswith('/api/sync/item/'):
            item_id = urllib.parse.unquote(clean[len('/api/sync/item/'):])
            if not _safe_sync_id(item_id):
                self._send_json(400, {'ok': False, 'error': '非法 ID'})
                return
            ok = delete_sync_item(item_id)
            self._send_json(200 if ok else 404, {'ok': ok})
            return
        self._send_json(404, {'ok': False, 'error': 'Not found'})

    def end_headers(self):
        clean = (getattr(self, 'path', '') or '').split('?', 1)[0].split('#', 1)[0]
        if clean not in ('/api/update/push', '/api/update/config'):
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Device-Name, X-File-Name')
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def log_message(self, fmt, *args):
        line = '[%s] %s' % (self.log_date_time_string(), fmt % args)
        cb = getattr(self, 'log_callback', None)
        if cb:
            try:
                cb(line)
                return
            except Exception:
                pass
        sys.stdout.write(line + '\n')
        sys.stdout.flush()


class _ReusableThreadingHTTPServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


class LanPushServer:
    """可嵌入图形启动台与测试的局域网推送与发现服务管理器（HTTP + UDP 信标）。"""

    def __init__(self, port=PORT, push_state=None, bank_root=None, release_root=None,
                 log_callback=None, enable_udp=True, udp_port=None):
        self.port = int(port)
        self.push_state = push_state or LanPushState()
        self.bank_root = os.path.abspath(bank_root or ROOT)
        self.release_root = os.path.abspath(release_root or RELEASE_ROOT)
        self.log_callback = log_callback
        self.enable_udp = bool(enable_udp)
        self.udp_port = int(udp_port if udp_port is not None else self.port)
        self._httpd = None
        self._http_thread = None
        self._udp_sock = None
        self._udp_thread = None
        self._stop_event = threading.Event()

    def _log(self, msg):
        if self.log_callback:
            try:
                self.log_callback(msg)
                return
            except Exception:
                pass
        sys.stdout.write(msg + '\n')
        sys.stdout.flush()

    def is_running(self):
        return self._httpd is not None and self._http_thread is not None and self._http_thread.is_alive()

    def start(self):
        if self.is_running():
            return
        os.makedirs(self.bank_root, exist_ok=True)
        os.makedirs(SYNC_INBOX_DIR, exist_ok=True)
        self._stop_event.clear()

        state_ref = self.push_state
        rel_ref = self.release_root
        port_ref = self.port
        log_ref = self.log_callback
        stop_ref = self._stop_event

        class BoundHandler(BankHandler):
            push_state = state_ref
            release_root = rel_ref
            listen_port = port_ref
            log_callback = log_ref
            stop_event = stop_ref

        handler = functools.partial(BoundHandler, directory=self.bank_root)
        self._httpd = _ReusableThreadingHTTPServer(('0.0.0.0', self.port), handler)
        self.port = int(self._httpd.server_address[1])
        BoundHandler.listen_port = self.port
        self._http_thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._http_thread.start()

        if self.enable_udp:
            self._start_udp_beacon()

    def _start_udp_beacon(self):
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(('0.0.0.0', self.udp_port))
            sock.settimeout(0.5)
            self.udp_port = int(sock.getsockname()[1])
            self._udp_sock = sock
        except Exception as err:
            self._log(f'[UDP发现] 绑定端口 {self.udp_port} 失败（仅使用 HTTP 扫描）：{err}')
            self._udp_sock = None
            return

        def _udp_loop():
            while not self._stop_event.is_set() and self._udp_sock is not None:
                try:
                    data, addr = self._udp_sock.recvfrom(1024)
                except socket.timeout:
                    continue
                except OSError:
                    break
                if not data or UDP_DISCOVER_MAGIC not in data:
                    continue
                try:
                    snap = self.push_state.snapshot_status(release_root=self.release_root)
                    reply = json.dumps({
                        'app': 'QuizShell',
                        'protocol': 'lan-update-v1',
                        'port': self.port,
                        'version': snap.get('version'),
                        'versionCode': snap.get('versionCode'),
                        'forcePatch': snap.get('forcePatch'),
                        'pushId': snap.get('pushId'),
                        'message': snap.get('message'),
                        'serverName': snap.get('serverName'),
                        'enabledPlatforms': snap.get('enabledPlatforms'),
                        'manifestPath': '/update.json',
                        'updatePage': '/update',
                    }, ensure_ascii=False).encode('utf-8')
                    self._udp_sock.sendto(reply, addr)
                except Exception:
                    pass

        self._udp_thread = threading.Thread(target=_udp_loop, daemon=True)
        self._udp_thread.start()

    def stop(self):
        self._stop_event.set()
        self.push_state.close_all_sse()
        if self._udp_sock is not None:
            try:
                self._udp_sock.close()
            except Exception:
                pass
            self._udp_sock = None
        if self._httpd is not None:
            try:
                self._httpd.shutdown()
                self._httpd.server_close()
            except Exception:
                pass
            self._httpd = None

    def update_config(self, **kwargs):
        kwargs.setdefault('release_root', self.release_root)
        return self.push_state.update_config(**kwargs)

    def trigger_push(self, message='', force_patch=None, release_notes=None, enabled_platforms=None):
        return self.push_state.trigger_push(
            message=message,
            force_patch=force_patch,
            release_notes=release_notes,
            enabled_platforms=enabled_platforms,
            release_root=self.release_root,
        )


def main():
    disable_quick_edit_on_windows()
    parser = argparse.ArgumentParser(description='刷题壳 · 局域网题库分发与多端软件更新推送服务器')
    parser.add_argument('--port', type=int, default=PORT, help='监听端口（默认 8777）')
    parser.add_argument('--open-qr', action='store_true', help='启动后自动在电脑浏览器打开苹果/安卓扫码页')
    parser.add_argument('--platforms', default=','.join(ALL_PLATFORMS), help='逗号分隔的启用平台: qsup,windows,android,android_tablet,ios')
    parser.add_argument('--force-patch', action='store_true', help='允许同版本号强制推送覆盖')
    parser.add_argument('--notes', default='', help='自定义更新说明')
    parser.add_argument('--no-banks', action='store_true', help='关闭题库下载大厅')
    parser.add_argument('--no-sync', action='store_true', help='关闭进度互传服务')
    parser.add_argument('--no-udp', action='store_true', help='关闭 UDP 自动发现信标')
    args, _ = parser.parse_known_args()

    if not os.path.isdir(ROOT):
        print('[错误] 找不到题库目录: %s' % ROOT)
        sys.exit(1)

    if args.open_qr and _is_existing_quizshell_server(args.port):
        print('  题库服务器已经运行，正在打开二维码页；请保持原服务器窗口开启。')
        _open_qr_page(args.port)
        return

    state = LanPushState(
        enabled_platforms=_normalize_platforms(args.platforms),
        enable_banks=not args.no_banks,
        enable_sync=not args.no_sync,
        force_patch=args.force_patch,
        release_notes=args.notes,
    )
    srv = LanPushServer(
        port=args.port,
        push_state=state,
        bank_root=ROOT,
        release_root=RELEASE_ROOT,
        enable_udp=not args.no_udp,
    )
    try:
        srv.start()
    except OSError as e:
        if args.open_qr and _is_existing_quizshell_server(args.port):
            print('  题库服务器已经运行，正在打开二维码页；请保持原服务器窗口开启。')
            _open_qr_page(args.port)
            return
        print('[错误] 端口 %d 被占用（%s），请换个端口（--port 8778）' % (args.port, e))
        sys.exit(1)

    ips = lan_ips()
    plat_names = ', '.join(PLATFORM_META[p]['short'] for p in state.get_config()['enabledPlatforms']) or '无'
    print('=' * 66)
    print('  刷题壳 · 局域网题库分发 & 多端软件更新推送服务器已启动')
    print('  题库目录: %s' % ROOT)
    print('  产物目录: %s' % RELEASE_ROOT)
    print('  适配平台: %s' % plat_names)
    print('  UDP 发现: %s' % (f'已就绪 (UDP {srv.udp_port})' if srv._udp_sock else '未启用'))
    print()
    print('  >> 【扫码连接页】（电脑浏览器打开给手机扫码）:')
    print('  >> http://127.0.0.1:%d/qr' % srv.port)
    print('  >> 【多端软件更新大厅】（支持 PC / 安卓 / 苹果扫码或浏览器更新）:')
    print('  >> http://%s:%d/update' % (ips[0], srv.port))
    print('  >> 【App 内置局域网推送地址】:')
    print('  >> http://%s:%d/update.json' % (ips[0], srv.port))
    print('  >> 【苹果 Safari 题库下载大厅】:')
    print('  >> http://%s:%d/' % (ips[0], srv.port))
    print('  >> 【苹果 ↔ Windows 进度互传页】:')
    print('  >> http://%s:%d/sync' % (ips[0], srv.port))
    if len(ips) > 1:
        print()
        print('  备用局域网 IP（如果主地址连不上请试这些）:')
        for ip in ips[1:]:
            print('     http://%s:%d/update' % (ip, srv.port))
    print()
    print('  保持本窗口开着 = 服务器一直在线；关掉窗口即停止。')
    print('=' * 66)
    sys.stdout.flush()
    if args.open_qr:
        _open_qr_page(srv.port)
    try:
        while srv.is_running():
            time.sleep(0.5)
    except KeyboardInterrupt:
        print('\n服务器已停止')
    finally:
        srv.stop()


if __name__ == '__main__':
    main()
