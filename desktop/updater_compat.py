# -*- coding: utf-8 -*-
"""
刷题壳 · desktop_updater 可选依赖兼容层。

设计目标：
- 当主仓完整版存在 `desktop_updater` 模块时，全部调用 100% 透传至真实实现，
  保持既有在线更新、热更新验签、安装目录探测与 `unittest.mock.patch` 行为完全一致。
- 当处于裁剪/开源环境（缺失 `desktop_updater.py` 或在测试中将 `sys.modules['desktop_updater'] = None`）
  时，基础 URL 校验、`brand.config.json` 读取与版本号解析由本模块兜底完成，
  更新相关操作返回明确的结构化降级结果而不抛出 `ImportError` 或 `AttributeError`。
"""

import json
import os
import re
import sys
import urllib.parse

try:
    import desktop_security
except ImportError:
    desktop_security = None

MAX_QSUP_BYTES = 80 * 1024 * 1024


def get_real_updater():
    """动态获取真实的 `desktop_updater` 模块；缺失或被显式置空时返回 `None`。"""
    if "desktop_updater" in sys.modules:
        return sys.modules["desktop_updater"]
    try:
        import desktop_updater as real_mod
        return real_mod
    except ImportError:
        return None


def has_desktop_updater() -> bool:
    """判断当前运行环境是否内置了真实的 `desktop_updater` 模块。"""
    return get_real_updater() is not None


def get_max_qsup_bytes() -> int:
    """获取允许的 `.qsup` 热更新包最大字节数。"""
    mod = get_real_updater()
    if mod is not None and hasattr(mod, "MAX_QSUP_BYTES"):
        return int(mod.MAX_QSUP_BYTES)
    return MAX_QSUP_BYTES


def validate_http_url(url_str) -> str:
    """校验并规范化 HTTP(S) URL，对非 ASCII 字符与空格执行 UTF-8 百分号编码。

    参数:
        url_str: 待校验的 URL 字符串

    返回:
        规范化后的 HTTP(S) URL 字符串

    异常:
        ValueError: 当协议非 http/https 或缺少有效主机名时抛出
    """
    mod = get_real_updater()
    if mod is not None and hasattr(mod, "_validate_http_url"):
        return mod._validate_http_url(url_str)
    parsed = urllib.parse.urlsplit(str(url_str or "").strip())
    if parsed.scheme.lower() not in ("http", "https"):
        raise ValueError("仅支持 http:// 或 https:// 协议的更新地址")
    if not parsed.hostname:
        raise ValueError("更新地址缺少有效主机名")
    safe_path = urllib.parse.quote(parsed.path or "", safe="/%:@!$&'()*+,;=-._~")
    safe_query = urllib.parse.quote(parsed.query or "", safe="/%:@!$&'()*+,;=?-._~")
    safe_frag = urllib.parse.quote(parsed.fragment or "", safe="/%:@!$&'()*+,;=?-._~")
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, safe_path, safe_query, safe_frag))


def read_brand_config_from_www(www_dir) -> dict:
    """读取指定 www 目录下的 `brand.config.json`（优先透传真实模块，降级兼容明文与 `.enc`）。"""
    mod = get_real_updater()
    if mod is not None and hasattr(mod, "read_brand_config_from_www"):
        return mod.read_brand_config_from_www(www_dir)
    if not www_dir or not os.path.isdir(www_dir):
        return {}
    if desktop_security is not None and hasattr(desktop_security, "read_www_asset_bytes"):
        try:
            raw_bytes, _ = desktop_security.read_www_asset_bytes(www_dir, www_dir, "brand.config.json")
            if raw_bytes:
                obj = json.loads(raw_bytes.decode("utf-8"))
                if isinstance(obj, dict):
                    return obj
        except Exception:
            pass
    brand_path = os.path.join(www_dir, "brand.config.json")
    if os.path.isfile(brand_path):
        try:
            with open(brand_path, "r", encoding="utf-8") as bf:
                obj = json.load(bf)
                if isinstance(obj, dict):
                    return obj
        except Exception:
            pass
    return {}


def read_www_version(www_dir) -> str:
    """读取指定 www 目录的应用版本号（优先 `brand.config.json`，其次 `app.js` 头部常量）。"""
    mod = get_real_updater()
    if mod is not None and hasattr(mod, "read_www_version"):
        return mod.read_www_version(www_dir)
    if not www_dir or not os.path.isdir(www_dir):
        return "0.0.0"
    cfg = read_brand_config_from_www(www_dir)
    if isinstance(cfg, dict) and str(cfg.get("versionName") or "").strip():
        return str(cfg["versionName"]).strip()
    raw_js = None
    if desktop_security is not None and hasattr(desktop_security, "read_www_asset_bytes"):
        try:
            raw_js, _ = desktop_security.read_www_asset_bytes(www_dir, www_dir, "app.js")
        except Exception:
            raw_js = None
    if raw_js is None:
        app_js = os.path.join(www_dir, "app.js")
        if os.path.isfile(app_js):
            try:
                with open(app_js, "rb") as af:
                    raw_js = af.read(8192)
            except Exception:
                raw_js = None
    if raw_js:
        head = raw_js[:8192].decode("utf-8", errors="ignore")
        match = re.search(r"const APP_VERSION\s*=\s*['\"]([^'\"]+)['\"]", head)
        if match:
            return match.group(1).strip()
    return "0.0.0"


def resolve_active_www_dir(builtin_www_dir, storage_dir) -> dict:
    """解析启动时生效的前端资源目录（无更新引擎时直接返回内置目录）。"""
    mod = get_real_updater()
    if mod is not None and hasattr(mod, "resolve_active_www_dir"):
        return mod.resolve_active_www_dir(builtin_www_dir, storage_dir)
    ver = read_www_version(builtin_www_dir)
    return {
        "wwwDir": builtin_www_dir,
        "builtinVersion": ver,
        "activeVersion": ver,
        "isHotPatched": False,
        "rolledBack": False,
        "activeReleaseId": "",
    }


def detect_install_dir() -> str:
    """探测当前桌面客户端安装目录（无更新引擎时按运行态返回程序目录或项目根）。"""
    mod = get_real_updater()
    if mod is not None and hasattr(mod, "detect_install_dir"):
        return mod.detect_install_dir()
    if getattr(sys, "frozen", False):
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class _NoopUpdateManager:
    """缺失 `desktop_updater` 时使用的安全空实现，避免调用方抛异常。"""

    def __init__(self, builtin_www_dir="", storage_dir="", js_evaluator=None):
        self._builtin_www_dir = builtin_www_dir
        self._storage_dir = storage_dir
        self._js_evaluator = js_evaluator

    def set_js_evaluator(self, js_evaluator):
        self._js_evaluator = js_evaluator

    def start_download_and_apply(self, url_str="", expected_sha256="", kind="qsup", on_exit_cb=None):
        return {"ok": False, "error": "updater_unavailable"}

    def cancel(self):
        return {"ok": True}

    def get_progress(self):
        return {
            "state": "idle",
            "percent": 0,
            "message": "当前版本未内置在线更新引擎",
        }


def create_updater_manager(builtin_www_dir, storage_dir, js_evaluator=None):
    """创建更新管理器实例；缺失 `desktop_updater` 时返回安全降级桩。"""
    mod = get_real_updater()
    if mod is not None and hasattr(mod, "DesktopUpdateManager"):
        return mod.DesktopUpdateManager(
            builtin_www_dir=builtin_www_dir,
            storage_dir=storage_dir,
            js_evaluator=js_evaluator,
        )
    return _NoopUpdateManager(
        builtin_www_dir=builtin_www_dir,
        storage_dir=storage_dir,
        js_evaluator=js_evaluator,
    )


def fetch_update_manifest(url_str) -> dict:
    """拉取远端或局域网更新清单。"""
    mod = get_real_updater()
    if mod is None or not hasattr(mod, "fetch_update_manifest"):
        return {"ok": False, "error": "updater_unavailable"}
    return mod.fetch_update_manifest(url_str)


def inspect_update_file(file_path, current_version="0.0.0") -> dict:
    """解析本地更新包元数据。"""
    mod = get_real_updater()
    if mod is None or not hasattr(mod, "inspect_update_file"):
        return {"ok": False, "error": "updater_unavailable"}
    return mod.inspect_update_file(file_path, current_version=current_version)


def launch_setup_upgrade(file_path, storage_dir) -> dict:
    """拉起 Setup 安装包覆盖升级。"""
    mod = get_real_updater()
    if mod is None or not hasattr(mod, "launch_setup_upgrade"):
        return {"ok": False, "error": "updater_unavailable"}
    return mod.launch_setup_upgrade(file_path, storage_dir)


def apply_qsup_file(file_path, builtin_www, storage_dir) -> dict:
    """应用本地 `.qsup` 热更新包。"""
    mod = get_real_updater()
    if mod is None or not hasattr(mod, "apply_qsup_file"):
        return {"ok": False, "error": "updater_unavailable"}
    return mod.apply_qsup_file(file_path, builtin_www, storage_dir)


def relaunch_current_app() -> bool:
    """重启当前桌面端进程。"""
    mod = get_real_updater()
    if mod is None or not hasattr(mod, "relaunch_current_app"):
        return False
    return bool(mod.relaunch_current_app())


def rollback_hot_update(storage_dir) -> dict:
    """回滚至内置前端版本。"""
    mod = get_real_updater()
    if mod is None or not hasattr(mod, "rollback_hot_update"):
        return {"ok": False, "error": "updater_unavailable"}
    return mod.rollback_hot_update(storage_dir)


def confirm_update_healthy(storage_dir) -> dict:
    """确认当前热更新版本健康启动。"""
    mod = get_real_updater()
    if mod is None or not hasattr(mod, "confirm_update_healthy"):
        return {"ok": True, "skipped": True}
    return mod.confirm_update_healthy(storage_dir)
