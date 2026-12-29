# -*- coding: utf-8 -*-
"""
刷题壳 · Windows 桌面端双轨自解析自动更新引擎 (Desktop Updater)
==================================================================
同时支持两种无缝升级方式：
1. 轨道 A · 极速热更新包 (.qsup，约 1~3 MB)
   - 标准 ZIP 容器，内含 update_manifest.json 与 www/ 前端资产
   - 严格校验 SHA-256、拦截路径穿越、强制保留客户端内置 activation.js 密钥分片
   - 原子解压到 %LOCALAPPDATA%\\QuizShell\\updates\\releases\\<ver>\\www
   - 内置启动健康确认机制（连续 2 次未确认自动回滚上一版本，杜绝变砖）
   - 若用户安装了更高版本 Setup.exe，内置版本自动胜出并停用旧热更新目录

2. 轨道 B · 全量客户端安装包 (Setup.exe)
   - 支持在线流式下载或本地直接导入 Setup.exe
   - 自动校验 SHA-256 与 PE 文件头，拉起 --silent-upgrade 静默覆盖原安装目录并自动重启新版
"""

import hashlib
import ipaddress
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import winreg
import zipfile

import desktop_security


UPDATE_FORMAT = "quizshell-update-v1"
PROTECTED_BUILTIN_FILES = {"activation.js", "security_crypto.js", "brand.config.json"}
ALLOWED_WEB_EXTENSIONS = {
    ".html", ".htm", ".js", ".css", ".json", ".webmanifest",
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico",
    ".woff", ".woff2", ".ttf", ".otf", ".txt"
}
MAX_QSUP_BYTES = 80 * 1024 * 1024
MAX_QSUP_UNCOMPRESSED_BYTES = 120 * 1024 * 1024
MAX_SETUP_BYTES = 512 * 1024 * 1024
UNINSTALL_REG_PATH = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\QuizShell"


def parse_semver(ver_str):
    """将语义化版本号（如 '1.0.22' / 'v1.2.3-beta'）解析为可比较的整数元组。"""
    raw = str(ver_str or "").strip().lstrip("vV")
    nums = [int(x) for x in re.findall(r"\d+", raw)[:4]]
    while len(nums) < 3:
        nums.append(0)
    return tuple(nums)


def compare_semver(v1, v2):
    """比较两个版本号：v1 > v2 返回 1，相等返回 0，v1 < v2 返回 -1。"""
    t1 = parse_semver(v1)
    t2 = parse_semver(v2)
    if t1 > t2:
        return 1
    if t1 < t2:
        return -1
    return 0


def read_www_version(www_dir):
    """从指定 www 目录读取应用版本号（兼容明文与 .enc 加密资产；优先 brand.config.json，其次 app.js）。"""
    if not www_dir or not os.path.isdir(www_dir):
        return "0.0.0"
    cfg = read_brand_config_from_www(www_dir)
    if isinstance(cfg, dict) and str(cfg.get("versionName") or "").strip():
        return str(cfg["versionName"]).strip()
    try:
        raw_js, _ = desktop_security.read_www_asset_bytes(www_dir, www_dir, "app.js")
        if raw_js:
            head = raw_js[:8192].decode("utf-8", errors="ignore")
            m = re.search(r"const APP_VERSION\s*=\s*['\"]([^'\"]+)['\"]", head)
            if m:
                return m.group(1).strip()
    except Exception:
        pass
    return "0.0.0"


def read_brand_config_from_www(www_dir):
    """读取指定 www 目录下的 brand.config.json（兼容明文与 .enc 加密资产）。"""
    if not www_dir or not os.path.isdir(www_dir):
        return {}
    try:
        raw_bytes, _ = desktop_security.read_www_asset_bytes(www_dir, www_dir, "brand.config.json")
        if raw_bytes:
            obj = json.loads(raw_bytes.decode("utf-8"))
            if isinstance(obj, dict):
                return obj
    except Exception:
        pass
    return {}


def detect_install_dir():
    """定位当前桌面客户端的实际安装目录（优先当前 frozen exe 目录，其次注册表）。"""
    if getattr(sys, "frozen", False):
        exe_dir = os.path.dirname(os.path.abspath(sys.executable))
        if os.path.isdir(exe_dir):
            return exe_dir
    try:
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, UNINSTALL_REG_PATH, 0, winreg.KEY_READ)
        loc, _ = winreg.QueryValueEx(key, "InstallLocation")
        winreg.CloseKey(key)
        loc = os.path.normpath(str(loc or "").strip().strip('"'))
        if loc and os.path.isdir(loc):
            return loc
    except Exception:
        pass
    if os.path.exists("D:\\"):
        return os.path.join(r"D:\Programs", "QuizShell")
    return os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "Programs", "QuizShell")


def _updates_root(storage_dir):
    return os.path.join(storage_dir, "updates")


def _active_state_file(storage_dir):
    return os.path.join(_updates_root(storage_dir), "active.json")


def _write_json_atomic(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + f".{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _read_active_state(storage_dir):
    fp = _active_state_file(storage_dir)
    if not os.path.isfile(fp):
        return None
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def resolve_active_www_dir(builtin_www_dir, storage_dir):
    """启动时解析当前应加载的 www 目录，并在热更新连续异常时自动回滚。

    参数:
        builtin_www_dir: 安装包内置的原始 www 目录
        storage_dir: 应用持久化数据目录 (%LOCALAPPDATA%\\QuizShell)

    返回:
        包含 wwwDir, builtinVersion, activeVersion, isHotPatched, rolledBack 的字典
    """
    builtin_ver = read_www_version(builtin_www_dir)
    result = {
        "wwwDir": builtin_www_dir,
        "builtinVersion": builtin_ver,
        "activeVersion": builtin_ver,
        "isHotPatched": False,
        "rolledBack": False,
        "releaseNotes": "",
    }
    state = _read_active_state(storage_dir)
    if not state:
        return result

    hot_ver = str(state.get("version") or "").strip()
    hot_dir = str(state.get("wwwDir") or "").strip()
    force_patch = bool(state.get("forcePatch"))

    # 若新安装的 Setup 内置版本已经高于热更新版本，自动切回内置版本
    cmp_v = compare_semver(hot_ver, builtin_ver)
    if cmp_v < 0 or (cmp_v == 0 and not force_patch):
        try:
            os.remove(_active_state_file(storage_dir))
        except Exception:
            pass
        return result

    # 校验热更新目录完整性（兼容明文或 .enc 加密资产）
    has_idx = os.path.isfile(os.path.join(hot_dir, "index.html")) or os.path.isfile(os.path.join(hot_dir, "index.html.enc"))
    has_app = os.path.isfile(os.path.join(hot_dir, "app.js")) or os.path.isfile(os.path.join(hot_dir, "app.js.enc"))
    if not hot_dir or not has_idx or not has_app:
        return result

    # 启动健康保护：未收到前端健康确认且重试超 2 次，则自动回滚至上一稳定版本或内置原版
    verified = bool(state.get("verified"))
    unverified_boots = int(state.get("unverifiedBoots") or 0)
    if not verified and unverified_boots >= 2:
        prev_dir = str(state.get("previousDir") or "").strip()
        prev_ver = str(state.get("previousVersion") or "").strip()
        prev_has_idx = prev_dir and (
            os.path.isfile(os.path.join(prev_dir, "index.html"))
            or os.path.isfile(os.path.join(prev_dir, "index.html.enc"))
        )
        prev_has_app = prev_dir and (
            os.path.isfile(os.path.join(prev_dir, "app.js"))
            or os.path.isfile(os.path.join(prev_dir, "app.js.enc"))
        )
        if prev_has_idx and prev_has_app and compare_semver(prev_ver, builtin_ver) > 0:
            _write_json_atomic(_active_state_file(storage_dir), {
                "version": prev_ver,
                "wwwDir": prev_dir,
                "verified": True,
                "unverifiedBoots": 0,
                "rolledBackFrom": hot_ver,
                "ts": int(time.time() * 1000),
            })
            result.update({
                "wwwDir": prev_dir,
                "activeVersion": prev_ver,
                "isHotPatched": True,
                "rolledBack": True,
            })
            return result
        try:
            os.remove(_active_state_file(storage_dir))
        except Exception:
            pass
        result["rolledBack"] = True
        return result

    if not verified:
        state["unverifiedBoots"] = unverified_boots + 1
        try:
            _write_json_atomic(_active_state_file(storage_dir), state)
        except Exception:
            pass

    result.update({
        "wwwDir": hot_dir,
        "activeVersion": hot_ver or builtin_ver,
        "isHotPatched": True,
        "releaseNotes": str(state.get("releaseNotes") or ""),
    })
    return result


def confirm_update_healthy(storage_dir):
    """前端页面主程序加载就绪后调用，锁定当前热更新版本为稳定态。"""
    state = _read_active_state(storage_dir)
    if not state:
        return {"ok": True, "hotPatched": False}
    if not state.get("verified") or int(state.get("unverifiedBoots") or 0) != 0:
        state["verified"] = True
        state["unverifiedBoots"] = 0
        state["verifiedAt"] = int(time.time() * 1000)
        _write_json_atomic(_active_state_file(storage_dir), state)
    return {"ok": True, "hotPatched": True, "version": state.get("version") or ""}


def rollback_hot_update(storage_dir):
    """手动回滚并停用当前热更新覆盖，恢复为安装包内置原版。"""
    fp = _active_state_file(storage_dir)
    existed = os.path.isfile(fp)
    if existed:
        try:
            os.remove(fp)
        except Exception as err:
            return {"ok": False, "error": str(err)}
    return {"ok": True, "hadHotPatch": existed}


def sha256_file(file_path):
    """计算本地文件 SHA-256 十六进制摘要。"""
    h = hashlib.sha256()
    with open(file_path, "rb") as f:
        for chunk in iter(lambda: f.read(262144), b""):
            h.update(chunk)
    return h.hexdigest().lower()


def _normalize_zip_web_relpath(raw_name):
    """规范化 ZIP 内 www/ 相对路径并严格拦截路径穿越、重复斜杠、点段、隐藏文件与非法扩展名。"""
    raw = str(raw_name or "").replace("\\", "/")
    if not raw or ":" in raw or "\x00" in raw:
        raise ValueError(f"更新包包含非法路径：{raw_name}")
    if raw.startswith("www/"):
        rel = raw[4:]
    else:
        rel = raw
    if not rel or rel.startswith("/") or "//" in rel:
        raise ValueError(f"更新包包含非规范斜杠路径：{raw_name}")
    parts = rel.split("/")
    if any((not p) or p in ("..", ".") or p.startswith(".") for p in parts):
        raise ValueError(f"更新包存在路径穿越或隐藏文件风险：{raw_name}")
    ext = os.path.splitext(parts[-1])[1].lower()
    if ext not in ALLOWED_WEB_EXTENSIONS:
        raise ValueError(f"更新包包含不被允许的文件类型：{raw_name}")
    return "/".join(parts)


def inspect_update_file(file_path, current_version="0.0.0"):
    """解析本地更新包 (.qsup / .zip / .exe)，返回给前端展示的元数据摘要。"""
    if not file_path or not os.path.isfile(file_path):
        return {"ok": False, "error": "文件不存在"}
    abs_path = os.path.abspath(file_path)
    name = os.path.basename(abs_path)
    ext = os.path.splitext(name)[1].lower()
    size = os.path.getsize(abs_path)
    if size <= 0:
        return {"ok": False, "error": "文件为空"}

    if ext == ".exe":
        with open(abs_path, "rb") as f:
            magic = f.read(2)
        if magic != b"MZ":
            return {"ok": False, "error": "不是有效的 Windows 可执行安装包 (.exe)"}
        m_ver = re.search(r"v?(\d+\.\d+\.\d+)", name, re.IGNORECASE)
        guessed_ver = m_ver.group(1) if m_ver else ""
        return {
            "ok": True,
            "kind": "setup",
            "path": abs_path,
            "fileName": name,
            "size": size,
            "version": guessed_ver,
            "releaseNotes": "Windows 全量安装包：点击「立即更新」后将自动静默覆盖原安装目录并重启，题库与激活状态完全保留。",
            "isNewer": compare_semver(guessed_ver, current_version) > 0 if guessed_ver else True,
        }

    if ext in (".qsup", ".zip"):
        if size > MAX_QSUP_BYTES:
            return {"ok": False, "error": "热更新包体积超过 80MB 上限"}
        try:
            with zipfile.ZipFile(abs_path, "r") as zf:
                if "update_manifest.json" not in zf.namelist():
                    return {"ok": False, "error": "不是有效的刷题壳热更新包（缺少 update_manifest.json）"}
                manifest = json.loads(zf.read("update_manifest.json").decode("utf-8"))
        except Exception as err:
            return {"ok": False, "error": f"热更新包解析失败：{err}"}

        if not isinstance(manifest, dict) or manifest.get("format") != UPDATE_FORMAT:
            return {"ok": False, "error": "热更新包格式版本不兼容"}
        ver = str(manifest.get("version") or "").strip()
        if not ver:
            return {"ok": False, "error": "热更新包缺少 version 版本号"}
        files_meta = manifest.get("files") if isinstance(manifest.get("files"), dict) else {}
        return {
            "ok": True,
            "kind": "qsup",
            "path": abs_path,
            "fileName": name,
            "size": size,
            "version": ver,
            "versionCode": int(manifest.get("versionCode") or 0),
            "releaseNotes": str(manifest.get("releaseNotes") or ""),
            "createdAt": str(manifest.get("createdAt") or ""),
            "fileCount": len(files_meta),
            "forcePatch": bool(manifest.get("forcePatch")),
            "isNewer": compare_semver(ver, current_version) > 0 or bool(manifest.get("forcePatch")),
        }

    return {"ok": False, "error": f"不支持的更新包类型：{ext}（请提供 .qsup 或 Setup .exe）"}


def apply_qsup_file(file_path, builtin_www_dir, storage_dir, pubkey_hex=None):
    """严格校验（含 Ed25519 签名）并原子应用 .qsup 热更新包，保留内置安全模块与品牌配置。"""
    if not file_path or not os.path.isfile(file_path):
        return {"ok": False, "error": "更新包文件不存在"}
    size = os.path.getsize(file_path)
    if size <= 0 or size > MAX_QSUP_BYTES:
        return {"ok": False, "error": "热更新包大小异常"}

    updates_dir = _updates_root(storage_dir)
    releases_dir = os.path.join(updates_dir, "releases")
    os.makedirs(releases_dir, exist_ok=True)

    staging_root = os.path.join(updates_dir, f"_stage_{os.getpid()}_{int(time.time() * 1000)}")
    staging_www = os.path.join(staging_root, "www")
    os.makedirs(staging_www, exist_ok=True)

    try:
        with zipfile.ZipFile(file_path, "r") as zf:
            names = zf.namelist()
            if "update_manifest.json" not in names:
                return {"ok": False, "error": "缺少 update_manifest.json"}
            manifest_bytes = zf.read("update_manifest.json")
            sig_text = zf.read("update_manifest.sig").decode("utf-8", errors="ignore").strip() if "update_manifest.sig" in names else ""
            sig_ok, sig_err = desktop_security.verify_qsup_manifest(manifest_bytes, sig_text, pubkey_hex=pubkey_hex or "")
            if not sig_ok:
                return {"ok": False, "error": sig_err}
            manifest = json.loads(manifest_bytes.decode("utf-8"))
            if not isinstance(manifest, dict) or manifest.get("format") != UPDATE_FORMAT:
                return {"ok": False, "error": "不支持的热更新包格式"}

            version = str(manifest.get("version") or "").strip()
            if not re.match(r"^\d+(\.\d+){1,3}$", version):
                return {"ok": False, "error": f"非法版本号：{version}"}

            # 校验租户隔离：严格相等匹配（公版仅装公版、定制租户仅装同租户包），杜绝跨端串装
            local_brand = read_brand_config_from_www(builtin_www_dir)
            local_tid = str(local_brand.get("tenantId") or "").strip()
            pkg_tid = str(manifest.get("tenantId") or "").strip()
            if pkg_tid != local_tid:
                if local_tid and not pkg_tid:
                    return {"ok": False, "error": f"当前为定制租户版本（{local_tid}），拒绝安装公版热更新包"}
                if not local_tid and pkg_tid:
                    return {"ok": False, "error": f"该更新包属于定制租户（{pkg_tid}），无法安装到公版客户端"}
                return {"ok": False, "error": f"该更新包属于其他定制租户（{pkg_tid}），无法安装到当前版本"}

            files_manifest = manifest.get("files") if isinstance(manifest.get("files"), dict) else None
            if not files_manifest:
                return {"ok": False, "error": "热更新包签名清单 files 为空或格式错误"}

            manifest_lower_map = {}
            for raw_key, meta in files_manifest.items():
                rel_norm = _normalize_zip_web_relpath("www/" + str(raw_key or "").replace("\\", "/").lstrip("/"))
                rel_low = rel_norm.lower()
                if rel_low in PROTECTED_BUILTIN_FILES:
                    continue
                if rel_low in manifest_lower_map:
                    return {"ok": False, "error": f"热更新包清单存在大小写冲突条目：{rel_norm}"}
                expected_sha = str((meta or {}).get("sha256") or "").strip().lower() if isinstance(meta, dict) else ""
                if not re.fullmatch(r"[0-9a-f]{64}", expected_sha):
                    return {"ok": False, "error": f"热更新包清单缺少有效文件校验码：{rel_norm}"}
                manifest_lower_map[rel_low] = (rel_norm, expected_sha)

            if not manifest_lower_map:
                return {"ok": False, "error": "热更新包未包含任何可验证的前端更新文件"}

            extracted_files = {}
            seen_lower_paths = set()
            total_uncompressed = 0

            # 1. 先拷贝一份内置 www 兜底（保证 delta 增量包和内置密钥文件绝不丢失）
            if os.path.isdir(builtin_www_dir):
                shutil.copytree(builtin_www_dir, staging_www, dirs_exist_ok=True)

            # 2. 安全解压更新包里的 www/ 文件（白名单驱动 + 防 NTFS 大小写碰撞 + 防 ZIP 炸弹）
            for info in zf.infolist():
                if info.is_dir():
                    continue
                raw_name = info.filename.replace("\\", "/")
                if raw_name in ("update_manifest.json", "update_manifest.sig"):
                    continue
                if not raw_name.startswith("www/"):
                    return {"ok": False, "error": f"更新包清单校验失败：包含未在签名清单声明的文件：{raw_name}"}
                rel = _normalize_zip_web_relpath(raw_name)
                rel_low = rel.lower()
                if rel_low in PROTECTED_BUILTIN_FILES:
                    continue
                if rel_low not in manifest_lower_map:
                    return {"ok": False, "error": f"更新包清单校验失败：包含未在签名清单声明的文件：{rel}"}
                if rel_low in seen_lower_paths:
                    return {"ok": False, "error": f"更新包包含重复或大小写冲突文件：{rel}"}
                seen_lower_paths.add(rel_low)

                out_path = os.path.abspath(os.path.join(staging_www, *rel.split("/")))
                abs_stage = os.path.abspath(staging_www)
                if out_path != abs_stage and not out_path.startswith(abs_stage + os.sep):
                    raise ValueError(f"目标路径越界：{raw_name}")
                os.makedirs(os.path.dirname(out_path), exist_ok=True)

                hasher = hashlib.sha256()
                with zf.open(info, "r") as src_f, open(out_path, "wb") as dst_f:
                    while True:
                        chunk = src_f.read(65536)
                        if not chunk:
                            break
                        total_uncompressed += len(chunk)
                        if total_uncompressed > MAX_QSUP_UNCOMPRESSED_BYTES:
                            return {"ok": False, "error": "热更新包解压后体积超过安全上限"}
                        hasher.update(chunk)
                        dst_f.write(chunk)

                stale_enc = out_path + ".enc"
                if os.path.isfile(stale_enc):
                    try:
                        os.remove(stale_enc)
                    except OSError:
                        pass
                actual_sha = hasher.hexdigest().lower()
                if actual_sha != manifest_lower_map[rel_low][1]:
                    return {"ok": False, "error": f"文件校验失败（可能下载损坏或被篡改）：{rel}"}
                extracted_files[rel_low] = actual_sha

            # 3. 逐文件校验 SHA-256（确保清单与解压集合严格一一对应）
            for rel_low, (rel_norm, expected_sha) in manifest_lower_map.items():
                actual_sha = extracted_files.get(rel_low)
                if actual_sha != expected_sha:
                    return {"ok": False, "error": f"文件校验失败（可能下载损坏或被篡改）：{rel_norm}"}

            # 4. 校验关键入口文件完整（兼容明文或内置拷贝 .enc）
            for req_f in ("index.html", "app.js"):
                if not os.path.isfile(os.path.join(staging_www, req_f)) and not os.path.isfile(os.path.join(staging_www, req_f + ".enc")):
                    return {"ok": False, "error": f"更新包缺少核心文件：{req_f}"}

            # 5. 同步合并 brand.config.json 中的版本号（保留原品牌标题、租户 ID、主题色）
            merged_brand = dict(local_brand)
            merged_brand["versionName"] = version
            _write_json_atomic(os.path.join(staging_www, "brand.config.json"), merged_brand)
            stale_brand_enc = os.path.join(staging_www, "brand.config.json.enc")
            if os.path.isfile(stale_brand_enc):
                try:
                    os.remove(stale_brand_enc)
                except OSError:
                    pass

        # 6. 原子提交到 releases/<version>_<ts>/www
        release_tag = f"v{version}_{int(time.time() * 1000)}"
        final_release_dir = os.path.join(releases_dir, release_tag)
        shutil.move(staging_root, final_release_dir)
        final_www = os.path.join(final_release_dir, "www")

        prev_state = _read_active_state(storage_dir) or {}
        new_state = {
            "version": version,
            "versionCode": int(manifest.get("versionCode") or 0),
            "wwwDir": final_www,
            "releaseNotes": str(manifest.get("releaseNotes") or ""),
            "forcePatch": bool(manifest.get("forcePatch")),
            "verified": False,
            "unverifiedBoots": 0,
            "previousDir": str(prev_state.get("wwwDir") or ""),
            "previousVersion": str(prev_state.get("version") or ""),
            "installedAt": int(time.time() * 1000),
        }
        _write_json_atomic(_active_state_file(storage_dir), new_state)

        # 7. 保留最近 2 个历史热更新目录，清理更旧的释放空间
        _cleanup_old_releases(releases_dir, keep_dirs={final_release_dir, os.path.dirname(prev_state.get("wwwDir") or "")})

        return {
            "ok": True,
            "kind": "qsup",
            "version": version,
            "releaseNotes": new_state["releaseNotes"],
            "fileCount": len(extracted_files),
            "needsRelaunch": True,
        }
    except Exception as err:
        return {"ok": False, "error": str(err)}
    finally:
        shutil.rmtree(staging_root, ignore_errors=True)


def _cleanup_old_releases(releases_dir, keep_dirs=None):
    keep = {os.path.normcase(os.path.abspath(d)) for d in (keep_dirs or set()) if d}
    try:
        entries = []
        for name in os.listdir(releases_dir):
            full = os.path.join(releases_dir, name)
            if os.path.isdir(full):
                entries.append((os.path.getmtime(full), full))
        entries.sort(reverse=True)
        for _mt, full in entries[3:]:
            if os.path.normcase(os.path.abspath(full)) not in keep:
                shutil.rmtree(full, ignore_errors=True)
    except Exception:
        pass


def _cleanup_old_downloads(dl_dir, keep_paths=None, max_age_sec=86400):
    """清理下载目录中超过 24 小时或多余的历史 .exe / .part / .qsup 缓存文件。"""
    keep = {os.path.normcase(os.path.abspath(p)) for p in (keep_paths or set()) if p}
    if not os.path.isdir(dl_dir):
        return
    now = time.time()
    entries = []
    try:
        for name in os.listdir(dl_dir):
            full = os.path.join(dl_dir, name)
            if not os.path.isfile(full):
                continue
            low = name.lower()
            if not (low.endswith(".exe") or low.endswith(".part") or low.endswith(".qsup")):
                continue
            if os.path.normcase(os.path.abspath(full)) in keep:
                continue
            try:
                mt = os.path.getmtime(full)
            except OSError:
                mt = 0.0
            if (now - mt) > max_age_sec or low.endswith(".part"):
                try:
                    os.remove(full)
                except OSError:
                    pass
            else:
                entries.append((mt, full))
        entries.sort(reverse=True)
        for _mt, full in entries[2:]:
            try:
                os.remove(full)
            except OSError:
                pass
    except Exception:
        pass


def launch_setup_upgrade(setup_exe_path, storage_dir, install_dir=None, current_pid=None):
    """拉起 Windows Setup 安装包以 --silent-upgrade 静默覆盖当前安装目录并自动重启。"""
    if not setup_exe_path or not os.path.isfile(setup_exe_path):
        return {"ok": False, "error": "安装包文件不存在"}
    with open(setup_exe_path, "rb") as f:
        if f.read(2) != b"MZ":
            return {"ok": False, "error": "不是有效的 Windows 安装程序 (.exe)"}

    target_dir = os.path.normpath(install_dir or detect_install_dir())
    pid = int(current_pid or os.getpid())

    # 将 Setup 放置到 %LOCALAPPDATA%\QuizShell\updates\downloads\ 下运行，避免安装目录被自身锁住
    dl_dir = os.path.join(_updates_root(storage_dir), "downloads")
    os.makedirs(dl_dir, exist_ok=True)
    abs_setup = os.path.abspath(setup_exe_path)
    abs_dl = os.path.abspath(dl_dir)
    _cleanup_old_downloads(dl_dir, keep_paths={abs_setup})

    run_exe = os.path.join(dl_dir, f"QuizShell-Setup-upgrade-{int(time.time())}.exe")
    if os.path.normcase(os.path.dirname(abs_setup)) == os.path.normcase(abs_dl):
        # 已在 downloads 缓存目录内：直接原子重命名复用，免去大体积重复拷贝
        try:
            os.replace(abs_setup, run_exe)
        except OSError:
            run_exe = abs_setup
    else:
        shutil.copy2(setup_exe_path, run_exe)

    cmd = [
        run_exe,
        "--silent-upgrade",
        "--target", target_dir,
        "--wait-pid", str(pid),
        "--relaunch",
    ]
    creationflags = 0
    if os.name == "nt":
        creationflags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    subprocess.Popen(cmd, cwd=dl_dir, creationflags=creationflags, close_fds=True)
    return {
        "ok": True,
        "kind": "setup",
        "targetDir": target_dir,
        "runner": run_exe,
        "shouldExit": True,
    }


def _is_lan_or_loopback_url(url_str):
    """判断更新 URL 是否指向本地回环或私网 IPv4，便于绕过系统代理。"""
    try:
        host = (urllib.parse.urlsplit(str(url_str or "")).hostname or "").strip().lower()
        if not host:
            return False
        if host == "localhost" or host.endswith(".local"):
            return True
        ip_obj = ipaddress.ip_address(host)
        return ip_obj.is_loopback or ip_obj.is_private
    except Exception:
        return False


def _build_opener_for_url(url_str):
    """局域网/本机地址强制直连不走系统代理，外网保持默认配置。"""
    if _is_lan_or_loopback_url(url_str):
        return urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener()


def _validate_http_url(url_str):
    """校验并规范化 HTTP(S) URL，对路径/查询/锚点中的非 ASCII 中文与空格执行 UTF-8 百分号编码。"""
    parsed = urllib.parse.urlsplit(str(url_str or "").strip())
    if parsed.scheme.lower() not in ("http", "https"):
        raise ValueError("仅支持 http:// 或 https:// 协议的更新地址")
    if not parsed.hostname:
        raise ValueError("更新地址缺少有效主机名")
    safe_path = urllib.parse.quote(parsed.path or "", safe="/%:@!$&'()*+,;=-._~")
    safe_query = urllib.parse.quote(parsed.query or "", safe="/%:@!$&'()*+,;=?-._~")
    safe_frag = urllib.parse.quote(parsed.fragment or "", safe="/%:@!$&'()*+,;=?-._~")
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, safe_path, safe_query, safe_frag))


def fetch_update_manifest(url_str, timeout_sec=12.0):
    """拉取并解析远端或局域网 update.json（同时兼容在 manifest.json 内嵌 appUpdate 字段）。"""
    safe_url = _validate_http_url(url_str)
    req = urllib.request.Request(
        safe_url,
        headers={
            "User-Agent": "QuizShell-Updater/1.0",
            "Cache-Control": "no-cache",
            "Accept": "application/json,*/*",
        },
        method="GET",
    )
    opener = _build_opener_for_url(safe_url)
    with opener.open(req, timeout=timeout_sec) as resp:
        raw = resp.read(2 * 1024 * 1024)
    text = raw.decode("utf-8", errors="replace").lstrip("\ufeff")
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("更新清单 JSON 根节点必须是对象")

    # 兼容复用题库 manifest.json 里的 appUpdate 字段
    if isinstance(data.get("appUpdate"), dict):
        data = data["appUpdate"]

    def abs_url(rel_or_abs):
        s = str(rel_or_abs or "").strip()
        if not s:
            return ""
        joined = urllib.parse.urljoin(safe_url, s)
        try:
            return _validate_http_url(joined)
        except Exception:
            return joined

    # 规范化各端下载链接为绝对 URL
    for section_key in ("hotPatch", "windows", "windowsPortable", "android", "androidTablet", "ios"):
        sec = data.get(section_key)
        if isinstance(sec, dict):
            if sec.get("url"):
                sec["url"] = abs_url(sec["url"])
            if sec.get("pwaUrl"):
                sec["pwaUrl"] = abs_url(sec["pwaUrl"])
    if data.get("url"):
        data["url"] = abs_url(data["url"])

    return {"ok": True, "manifestUrl": safe_url, "manifest": data}


def relaunch_current_app(wait_pid=None):
    """重新启动当前桌面客户端进程，并传递 --wait-pid 等待旧进程彻底退出释放端口与 Profile。"""
    if getattr(sys, "frozen", False):
        cmd = [sys.executable]
        cwd = os.path.dirname(os.path.abspath(sys.executable))
    else:
        script = os.path.abspath(sys.argv[0])
        cmd = [sys.executable, script]
        cwd = os.path.dirname(script)
    pid = int(wait_pid or os.getpid())
    cmd.extend(["--wait-pid", str(pid)])

    creationflags = 0
    if os.name == "nt":
        creationflags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    subprocess.Popen(cmd, cwd=cwd, creationflags=creationflags, close_fds=True)
    return True


class DesktopUpdateManager:
    """管理桌面端在线流式下载、进度通知、校验与安装触发。"""

    def __init__(self, builtin_www_dir, storage_dir, js_evaluator=None):
        self.builtin_www_dir = builtin_www_dir
        self.storage_dir = storage_dir
        self.js_evaluator = js_evaluator
        self._lock = threading.Lock()
        self._busy = False
        self._cancel_event = threading.Event()
        self._active_resp = None
        self._state = {
            "stage": "idle",  # idle | downloading | verifying | applying | ready | launching_setup | error
            "percent": 0,
            "received": 0,
            "total": 0,
            "message": "",
            "error": "",
            "kind": "",
            "version": "",
            "needsRelaunch": False,
            "shouldExit": False,
        }

    def set_js_evaluator(self, fn):
        self.js_evaluator = fn

    def get_progress(self):
        with self._lock:
            return dict(self._state)

    def _emit_state(self, **kwargs):
        with self._lock:
            self._state.update(kwargs)
            snap = dict(self._state)
        fn = self.js_evaluator
        if fn:
            try:
                js_code = f"window.__onAppUpdateProgress && window.__onAppUpdateProgress({json.dumps(snap, ensure_ascii=False)});"
                fn(js_code)
            except Exception:
                pass
        return snap

    @staticmethod
    def _close_response(resp):
        if resp is None:
            return
        try:
            raw = getattr(getattr(resp, "fp", None), "raw", None)
            conn = getattr(raw, "_sock", None)
            if conn is not None:
                try:
                    conn.shutdown(socket.SHUT_RDWR)
                finally:
                    fd = conn.detach()
                    if fd >= 0:
                        socket.close(fd)
        except Exception:
            pass
        try:
            resp.close()
        except Exception:
            pass

    def cancel(self):
        self._cancel_event.set()
        with self._lock:
            resp = self._active_resp
            self._active_resp = None
        self._close_response(resp)
        return {"ok": True}

    def start_download_and_apply(self, url_str, expected_sha256="", kind="qsup", on_exit_cb=None):
        """在后台线程流式下载更新包并自动校验、解析并完成安装。"""
        with self._lock:
            if self._busy:
                return {"ok": False, "error": "已有更新任务正在进行中"}
            self._busy = True
            self._cancel_event.clear()

        safe_kind = "setup" if str(kind or "").lower() in ("setup", "exe", "installer") else "qsup"
        self._emit_state(
            stage="downloading",
            percent=0,
            received=0,
            total=0,
            message="正在连接更新服务器...",
            error="",
            kind=safe_kind,
            version="",
            needsRelaunch=False,
            shouldExit=False,
        )

        def _worker():
            tmp_file = None
            try:
                safe_url = _validate_http_url(url_str)
                dl_dir = os.path.join(_updates_root(self.storage_dir), "downloads")
                os.makedirs(dl_dir, exist_ok=True)
                ext = ".exe" if safe_kind == "setup" else ".qsup"
                tmp_file = os.path.join(dl_dir, f"download_{int(time.time() * 1000)}{ext}.part")
                max_bytes = MAX_SETUP_BYTES if safe_kind == "setup" else MAX_QSUP_BYTES

                req = urllib.request.Request(
                    safe_url,
                    headers={"User-Agent": "QuizShell-Updater/1.0", "Cache-Control": "no-cache"},
                    method="GET",
                )
                opener = _build_opener_for_url(safe_url)
                hasher = hashlib.sha256()
                received = 0
                total = 0
                last_emit = 0.0

                resp = None
                try:
                    resp = opener.open(req, timeout=25)
                    with self._lock:
                        self._active_resp = resp
                        already_canceled = self._cancel_event.is_set()
                    if already_canceled:
                        raise RuntimeError("已取消下载")
                    with open(tmp_file, "wb") as out_f:
                        cl = resp.headers.get("Content-Length")
                        if cl and cl.isdigit():
                            total = int(cl)
                        while True:
                            if self._cancel_event.is_set():
                                raise RuntimeError("已取消下载")
                            chunk = resp.read(131072)
                            if not chunk:
                                break
                            received += len(chunk)
                            if received > max_bytes:
                                raise RuntimeError("下载文件超过安全体积上限")
                            out_f.write(chunk)
                            hasher.update(chunk)
                            now = time.time()
                            if now - last_emit >= 0.12 or (total and received >= total):
                                last_emit = now
                                pct = min(99, int((received / total) * 100)) if total > 0 else 0
                                mb_r = received / (1024 * 1024)
                                mb_t = total / (1024 * 1024)
                                msg = f"正在下载更新包 {mb_r:.1f} MB / {mb_t:.1f} MB ({pct}%)" if total > 0 else f"正在下载更新包 {mb_r:.1f} MB..."
                                self._emit_state(stage="downloading", percent=pct, received=received, total=total, message=msg)
                finally:
                    with self._lock:
                        if self._active_resp is resp:
                            self._active_resp = None
                    self._close_response(resp)

                if total > 0 and received != total:
                    raise RuntimeError(f"下载不完整（预期 {total} 字节，实际 {received} 字节）")

                self._emit_state(stage="verifying", percent=100, received=received, total=total or received, message="正在校验文件完整性 (SHA-256)...")
                actual_sha = hasher.hexdigest().lower()
                exp_sha = str(expected_sha256 or "").strip().lower()
                if exp_sha and actual_sha != exp_sha:
                    raise RuntimeError("更新包 SHA-256 校验失败，文件可能已损坏，请重试")

                final_dl = tmp_file[:-5]  # remove .part
                os.replace(tmp_file, final_dl)
                tmp_file = None

                if safe_kind == "qsup":
                    self._emit_state(stage="applying", percent=100, message="正在解析热更新包并部署新版界面...")
                    res = apply_qsup_file(final_dl, self.builtin_www_dir, self.storage_dir)
                    try:
                        os.remove(final_dl)
                    except Exception:
                        pass
                    if not res.get("ok"):
                        raise RuntimeError(res.get("error") or "热更新包解析失败")
                    self._emit_state(
                        stage="ready",
                        percent=100,
                        message=f"已更新至 v{res.get('version')}，点击「立即重启」即可生效！",
                        version=res.get("version") or "",
                        needsRelaunch=True,
                        shouldExit=False,
                    )
                else:
                    self._emit_state(stage="launching_setup", percent=100, message="正在启动静默覆盖升级，软件即将自动重启...")
                    res = launch_setup_upgrade(final_dl, self.storage_dir)
                    if not res.get("ok"):
                        raise RuntimeError(res.get("error") or "启动覆盖升级失败")
                    self._emit_state(
                        stage="launching_setup",
                        percent=100,
                        message="已启动静默覆盖升级，正在安全退出当前版本...",
                        shouldExit=True,
                    )
                    if on_exit_cb:
                        threading.Timer(0.6, on_exit_cb).start()
            except Exception as err:
                self._emit_state(stage="error", error=str(err), message=f"更新失败：{err}")
            finally:
                if tmp_file and os.path.exists(tmp_file):
                    try:
                        os.remove(tmp_file)
                    except Exception:
                        pass
                with self._lock:
                    self._busy = False

        threading.Thread(target=_worker, daemon=True).start()
        return {"ok": True, "started": True, "kind": safe_kind}
