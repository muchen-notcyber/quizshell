# -*- coding: utf-8 -*-
"""QuizShell 开源版桌面端静态资源读取实现（纯明文，无激活门禁与加密壳）。"""
import mimetypes
import os


def can_save_activation_state(text, device_id):
    """开源版无激活门禁，始终允许保存本地状态。"""
    return True


def _resolve_safe_asset(base_dir, rel_p):
    if not base_dir or not rel_p:
        return None
    norm_rel = os.path.normpath(str(rel_p).lstrip("/\\"))
    if norm_rel.startswith("..") or os.path.isabs(norm_rel):
        return None
    base_abs = os.path.abspath(base_dir)
    target = os.path.abspath(os.path.join(base_abs, norm_rel))
    if not target.startswith(base_abs + os.sep) and target != base_abs:
        return None
    return target if os.path.isfile(target) else None


def read_www_asset_bytes(www_dir, builtin_www_dir, rel_p):
    """按路径安全校验后直接读取明文静态资源，返回 (bytes, mime_type)。"""
    target = _resolve_safe_asset(www_dir, rel_p) or _resolve_safe_asset(builtin_www_dir, rel_p)
    if not target:
        return None, None
    mime_str, _ = mimetypes.guess_type(target)
    if target.endswith(".js"):
        mime_str = "application/javascript; charset=utf-8"
    elif target.endswith(".css"):
        mime_str = "text/css; charset=utf-8"
    elif target.endswith(".html"):
        mime_str = "text/html; charset=utf-8"
    elif target.endswith(".json") or target.endswith(".webmanifest"):
        mime_str = "application/json; charset=utf-8"
    elif not mime_str:
        mime_str = "application/octet-stream"
    with open(target, "rb") as f:
        return f.read(), mime_str
