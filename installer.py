# -*- coding: utf-8 -*-
r"""
刷题壳 · Windows 原生安装与覆盖升级向导 (Setup Installer & Self-Updater)
- 零外部依赖，极速纯原生 GUI 向导 + 静默自更新命令行模式
- 自动检测注册表已安装路径，覆盖升级自动锁定原目录并保留全部题库与激活状态
- 采用“临时目录解压校验 → 等待主进程与子进程释放 → 原子替换（失败自动回滚）”机制，杜绝半残安装
- 自动创建桌面快捷方式与开始菜单项、注册 .bank 题库包与 .qsup 热更新包双击关联
- 默认优先推荐安装到 D 盘，保护 C 盘空间
"""

import argparse
import json
import os
import re
import sys
import shutil
import threading
import subprocess
import time
import winreg
import zipfile
import tkinter as tk
from tkinter import ttk, messagebox, filedialog


def get_bundle_dir():
    """获取内嵌资源目录。"""
    if getattr(sys, 'frozen', False) and hasattr(sys, '_MEIPASS'):
        return sys._MEIPASS
    return os.path.dirname(os.path.abspath(__file__))


def load_brand_config():
    """从打包内嵌或根目录的 brand.config.json 读取品牌配置。"""
    for base in (get_bundle_dir(), os.path.dirname(os.path.abspath(__file__))):
        fp = os.path.join(base, "brand.config.json")
        if os.path.isfile(fp):
            try:
                with open(fp, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict):
                    return data
            except Exception:
                pass
    return {}


_BRAND_CFG = load_brand_config()
SHORT_APP_NAME = str(_BRAND_CFG.get("appName") or "刷题壳").strip() or "刷题壳"
APP_NAME = str(_BRAND_CFG.get("desktopTitle") or SHORT_APP_NAME or "QuizShell · 桌面版").strip() or "QuizShell · 桌面版"
APP_VER = "1.2.1"
if _BRAND_CFG.get("versionName"):
    APP_VER = str(_BRAND_CFG.get("versionName")).strip() or APP_VER
PUBLISHER = str(_BRAND_CFG.get("publisher") or (f"{SHORT_APP_NAME} Team" if SHORT_APP_NAME != "刷题壳" else "QuizShell Team")).strip()
_RAW_FOLDER = str(_BRAND_CFG.get("installDirName") or ("QuizShell" if SHORT_APP_NAME == "刷题壳" else SHORT_APP_NAME)).strip()
INSTALL_FOLDER_NAME = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', _RAW_FOLDER).strip(' .') or "QuizShell"
_SAFE_DEDICATED_NAMES = {"quizshell", "刷题壳", "海大刷题", INSTALL_FOLDER_NAME.lower()}
UNINSTALL_REG_PATH = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\QuizShell"


def get_log_file_path():
    """返回安装与升级日志路径（用于静默升级排障）。"""
    base = os.environ.get('LOCALAPPDATA', os.path.expanduser('~'))
    log_dir = os.path.join(base, 'QuizShell')
    try:
        os.makedirs(log_dir, exist_ok=True)
    except Exception:
        pass
    return os.path.join(log_dir, 'setup_install.log')


def write_install_log(msg):
    """追加写入安装与升级诊断日志。"""
    try:
        ts = time.strftime("%Y-%m-%d %H:%M:%S")
        with open(get_log_file_path(), "a", encoding="utf-8") as f:
            f.write(f"[{ts}] {msg}\n")
    except Exception:
        pass


def detect_existing_installation():
    """从 Windows 注册表读取已存在的安装目录与版本号。

    返回:
        包含 installed, install_dir, version 的字典
    """
    info = {"installed": False, "install_dir": "", "version": ""}
    try:
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, UNINSTALL_REG_PATH, 0, winreg.KEY_READ)
        try:
            loc, _ = winreg.QueryValueEx(key, "InstallLocation")
            loc = os.path.normpath(str(loc or "").strip().strip('"'))
            if loc:
                info["install_dir"] = loc
        except Exception:
            pass
        try:
            ver, _ = winreg.QueryValueEx(key, "DisplayVersion")
            info["version"] = str(ver or "").strip()
        except Exception:
            pass
        winreg.CloseKey(key)
    except Exception:
        pass

    loc = info["install_dir"]
    if loc and os.path.isdir(loc):
        markers = ("刷题壳.exe", "QuizShell.exe", "install_meta.json", "_internal")
        if any(os.path.exists(os.path.join(loc, m)) for m in markers):
            info["installed"] = True
            meta_file = os.path.join(loc, "install_meta.json")
            if os.path.isfile(meta_file):
                try:
                    with open(meta_file, "r", encoding="utf-8") as f:
                        meta = json.load(f)
                    if isinstance(meta, dict) and meta.get("version"):
                        info["version"] = str(meta["version"]).strip()
                except Exception:
                    pass
    return info


def resolve_safe_install_dir(chosen_dir, folder_name=None):
    """校验并规范化安装目录：禁止磁盘根目录，非空个人目录自动追加专属子目录以防误删。"""
    fname = folder_name or INSTALL_FOLDER_NAME
    safe_target = os.path.normpath(os.path.abspath(str(chosen_dir or "").strip()))
    drive, tail = os.path.splitdrive(safe_target)
    if not safe_target or not tail or tail in (os.sep, "\\", "/"):
        raise ValueError(f"出于安全限制，不能安装或卸载磁盘根目录：{safe_target}")

    base_lower = os.path.basename(safe_target).lower()
    if base_lower in _SAFE_DEDICATED_NAMES or base_lower == fname.lower():
        return safe_target

    markers = ("刷题壳.exe", "QuizShell.exe", "uninstall.bat", "icon.ico", "install_meta.json")
    if os.path.isdir(safe_target):
        has_marker = any(os.path.exists(os.path.join(safe_target, m)) for m in markers)
        if has_marker:
            return safe_target
        try:
            with os.scandir(safe_target) as it:
                is_non_empty = any(True for _ in it)
        except OSError:
            is_non_empty = True
        if is_non_empty:
            return os.path.join(safe_target, fname)
    return safe_target


def check_dir_writable(target_dir):
    """确保目标目录可创建且具备实际写入权限。"""
    os.makedirs(target_dir, exist_ok=True)
    probe = os.path.join(target_dir, f".qs_write_test_{os.getpid()}.tmp")
    with open(probe, "w", encoding="utf-8") as f:
        f.write("ok")
    os.remove(probe)


def _is_pid_running(pid):
    """检测 Windows 指定 PID 是否仍在运行。"""
    try:
        pid = int(pid)
        if pid <= 0:
            return False
    except Exception:
        return False
    if os.name != 'nt':
        return False
    try:
        import ctypes
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        STILL_ACTIVE = 259
        kernel32 = ctypes.windll.kernel32
        h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not h:
            return kernel32.GetLastError() == 5
        try:
            code = ctypes.c_ulong(0)
            if kernel32.GetExitCodeProcess(h, ctypes.byref(code)):
                return code.value == STILL_ACTIVE
            return True
        finally:
            kernel32.CloseHandle(h)
    except Exception:
        return False


def wait_for_pid_exit(pid, timeout_sec=6.0):
    """优雅等待发起自更新的主进程主动退出，超时后再交由强杀逻辑收口。"""
    try:
        pid = int(pid or 0)
    except Exception:
        return True
    if pid <= 0 or pid == os.getpid():
        return True
    deadline = time.time() + max(0.5, float(timeout_sec))
    while time.time() < deadline:
        if not _is_pid_running(pid):
            return True
        time.sleep(0.15)
    return not _is_pid_running(pid)


def _check_target_files_unlocked(target_dir):
    """探测目标目录中关键可执行文件与 _internal 内主要二进制是否均已释放写锁。"""
    probe_paths = [
        os.path.join(target_dir, "刷题壳.exe"),
        os.path.join(target_dir, "QuizShell.exe"),
    ]
    internal_dir = os.path.join(target_dir, "_internal")
    if os.path.isdir(internal_dir):
        for root_p, _dirs, files in os.walk(internal_dir):
            for fn in files:
                low = fn.lower()
                if low.endswith((".dll", ".pyd", ".exe")):
                    probe_paths.append(os.path.join(root_p, fn))
                    if len(probe_paths) >= 40:
                        break
            if len(probe_paths) >= 40:
                break

    for p in probe_paths:
        if os.path.isfile(p):
            try:
                with open(p, "r+b"):
                    pass
            except OSError:
                return False
    return True


def stop_running_processes_and_wait(target_dir, timeout_sec=8.0, wait_pid=0):
    """升级覆盖前等待并终止运行中的旧进程，轮询等待主程序与 _internal 句柄完全释放。"""
    if wait_pid:
        wait_for_pid_exit(wait_pid, timeout_sec=4.0)

    if os.name == 'nt':
        my_pid = os.getpid()
        if wait_pid and int(wait_pid) != my_pid and _is_pid_running(wait_pid):
            try:
                subprocess.run(
                    ["taskkill", "/f", "/t", "/pid", str(int(wait_pid))],
                    creationflags=subprocess.CREATE_NO_WINDOW,
                    capture_output=True,
                    timeout=5
                )
            except Exception:
                pass
        for proc_name in ("刷题壳.exe", "QuizShell.exe"):
            try:
                subprocess.run(
                    ["taskkill", "/f", "/t", "/im", proc_name],
                    creationflags=subprocess.CREATE_NO_WINDOW,
                    capture_output=True,
                    timeout=5
                )
            except Exception:
                pass

    deadline = time.time() + max(1.0, float(timeout_sec))
    while time.time() < deadline:
        if _check_target_files_unlocked(target_dir):
            return True
        time.sleep(0.25)
    return _check_target_files_unlocked(target_dir)


def _safe_extract_zip(zip_path, dest_dir, progress_cb=None):
    """安全解压 ZIP 到暂存目录，拦截路径穿越并实时上报进度。"""
    abs_dest = os.path.abspath(dest_dir)
    with zipfile.ZipFile(zip_path, 'r') as zf:
        members = zf.infolist()
        total = max(1, len(members))
        for idx, info in enumerate(members):
            name = info.filename.replace("\\", "/")
            if not name or name.startswith("/") or ":" in name:
                raise ValueError(f"非法压缩包路径：{info.filename}")
            parts = [p for p in name.split("/") if p]
            if any(p in ("..", ".") for p in parts):
                raise ValueError(f"压缩包存在路径穿越风险：{info.filename}")
            out_path = os.path.abspath(os.path.join(abs_dest, *parts))
            if out_path != abs_dest and not out_path.startswith(abs_dest + os.sep):
                raise ValueError(f"压缩包目标越界：{info.filename}")
            if info.is_dir() or name.endswith("/"):
                os.makedirs(out_path, exist_ok=True)
            else:
                os.makedirs(os.path.dirname(out_path), exist_ok=True)
                with zf.open(info, 'r') as src_f, open(out_path, 'wb') as dst_f:
                    shutil.copyfileobj(src_f, dst_f, length=262144)
            if progress_cb and (idx % 40 == 0 or idx == total - 1):
                progress_cb(idx + 1, total)


def deploy_payload_atomically(bundle_dir, target_dir, progress_cb=None):
    """采用“临时暂存解压 → 完整性校验 → 备份旧件 → 原子替换（失败自动回滚）”策略部署程序载荷。

    参数:
        bundle_dir: 安装器解包内嵌资源目录
        target_dir: 规范化后的安装目标目录
        progress_cb: 进度回调 (status_text, pct)

    返回:
        (dst_exe, deploy_mode) 元组
    """
    def emit(text, pct):
        if progress_cb:
            progress_cb(text, pct)

    bundle_zip = os.path.join(bundle_dir, "app_bundle.zip")
    if not os.path.exists(bundle_zip):
        bundle_zip = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app_bundle.zip")

    pid = os.getpid()
    staging_dir = os.path.join(target_dir, f"_qs_stage_{pid}")
    backup_dir = os.path.join(target_dir, f"_qs_backup_{pid}")
    shutil.rmtree(staging_dir, ignore_errors=True)
    shutil.rmtree(backup_dir, ignore_errors=True)
    os.makedirs(staging_dir, exist_ok=True)

    deploy_mode = "onedir"
    try:
        if os.path.exists(bundle_zip):
            deploy_mode = "onedir"
            emit("正在解压并校验极速秒开运行组件...", 22)

            def _zip_prog(done, total):
                pct = 22 + int((done / max(1, total)) * 38)
                emit(f"正在部署程序组件 ({done}/{total})...", pct)

            _safe_extract_zip(bundle_zip, staging_dir, progress_cb=_zip_prog)

            staged_orig = os.path.join(staging_dir, "QuizShell.exe")
            staged_cn = os.path.join(staging_dir, "刷题壳.exe")
            staged_internal = os.path.join(staging_dir, "_internal")
            if not os.path.isfile(staged_orig) and not os.path.isfile(staged_cn):
                raise RuntimeError("安装包载荷损坏：未找到主程序可执行文件")
            if not os.path.isdir(staged_internal):
                raise RuntimeError("安装包载荷损坏：缺少 _internal 运行时目录")
            if os.path.isfile(staged_orig) and not os.path.isfile(staged_cn):
                shutil.copy2(staged_orig, staged_cn)
            elif os.path.isfile(staged_cn) and not os.path.isfile(staged_orig):
                shutil.copy2(staged_cn, staged_orig)
        else:
            deploy_mode = "onefile"
            emit("正在校验并准备单文件程序组件...", 30)
            src_exe = os.path.join(bundle_dir, "QuizShell.exe")
            if not os.path.exists(src_exe):
                src_exe = os.path.join(os.path.dirname(os.path.abspath(__file__)), "QuizShell.exe")
            if not os.path.isfile(src_exe):
                raise FileNotFoundError("安装包载荷缺失：未找到 app_bundle.zip 或 QuizShell.exe")
            shutil.copy2(src_exe, os.path.join(staging_dir, "刷题壳.exe"))
            shutil.copy2(src_exe, os.path.join(staging_dir, "QuizShell.exe"))

        emit("正在原子替换旧版程序文件（支持失败自动回滚）...", 64)
        os.makedirs(backup_dir, exist_ok=True)

        managed_entries = ["_internal", "刷题壳.exe", "QuizShell.exe"]
        backed_up = []
        moved_in = []

        try:
            # 1. 先将旧版受控文件移入备份目录，清除旧 _internal 残留并检测文件占用
            for name in managed_entries:
                old_p = os.path.join(target_dir, name)
                if os.path.exists(old_p):
                    bak_p = os.path.join(backup_dir, name)
                    shutil.move(old_p, bak_p)
                    backed_up.append(name)

            # 2. 将暂存目录中的新文件全部原子移入目标目录
            for entry in os.listdir(staging_dir):
                src_p = os.path.join(staging_dir, entry)
                dst_p = os.path.join(target_dir, entry)
                if os.path.exists(dst_p):
                    if os.path.isdir(dst_p):
                        shutil.rmtree(dst_p)
                    else:
                        os.remove(dst_p)
                shutil.move(src_p, dst_p)
                moved_in.append(entry)

            dst_exe = os.path.join(target_dir, "刷题壳.exe")
            if not os.path.isfile(dst_exe) or os.path.getsize(dst_exe) <= 0:
                raise RuntimeError("程序文件部署后校验失败：刷题壳.exe 不存在或为空")
            if deploy_mode == "onedir" and not os.path.isdir(os.path.join(target_dir, "_internal")):
                raise RuntimeError("程序文件部署后校验失败：_internal 目录缺失")

        except Exception as swap_err:
            write_install_log(f"原子替换异常，开始回滚: {swap_err}")
            for entry in moved_in:
                p = os.path.join(target_dir, entry)
                try:
                    if os.path.isdir(p):
                        shutil.rmtree(p, ignore_errors=True)
                    elif os.path.exists(p):
                        os.remove(p)
                except Exception:
                    pass
            for name in backed_up:
                bak_p = os.path.join(backup_dir, name)
                dst_p = os.path.join(target_dir, name)
                try:
                    if os.path.exists(bak_p) and not os.path.exists(dst_p):
                        shutil.move(bak_p, dst_p)
                except Exception:
                    pass
            raise

        # 替换成功，清理备份与暂存目录
        shutil.rmtree(backup_dir, ignore_errors=True)
        shutil.rmtree(staging_dir, ignore_errors=True)
        return os.path.join(target_dir, "刷题壳.exe"), deploy_mode
    finally:
        shutil.rmtree(staging_dir, ignore_errors=True)
        if os.path.isdir(backup_dir):
            try:
                if not os.listdir(backup_dir):
                    os.rmdir(backup_dir)
            except OSError:
                pass


def build_uninstall_bat_content(safe_target, desktop_lnk, sm_remove_dir):
    """生成安全卸载脚本：先完成输出并 pause，再在后台清理已知程序文件与专属安装目录。"""
    def _esc_pct(s):
        return str(s or "").replace("%", "%%")

    def _esc_echo(s):
        s = str(s or "").replace("%", "%%")
        return re.sub(r"([&|<>^])", r"^\1", s)

    bat_target = _esc_pct(safe_target)
    bat_lnk = _esc_pct(desktop_lnk)
    bat_sm = _esc_pct(sm_remove_dir)
    bat_app_name = _esc_echo(APP_NAME)
    bat_short_name = _esc_echo(SHORT_APP_NAME)

    base_lower = os.path.basename(os.path.normpath(safe_target)).lower()
    is_dedicated = base_lower in _SAFE_DEDICATED_NAMES
    if is_dedicated:
        dir_cleanup_cmd = f'start /b "" cmd /c ping 127.0.0.1 -n 2 ^>nul ^& if exist "{bat_target}" rmdir /s /q "{bat_target}"'
    else:
        dir_cleanup_cmd = (
            f'start /b "" cmd /c ping 127.0.0.1 -n 2 ^>nul '
            f'^& (if exist "{bat_target}\\_internal" rmdir /s /q "{bat_target}\\_internal" ^>nul 2^>^&1) '
            f'^& (del /f /q "{bat_target}\\install_meta.json" ^>nul 2^>^&1) '
            f'^& (del /f /q "{bat_target}\\uninstall.bat" ^>nul 2^>^&1) '
            f'^& (rmdir "{bat_target}" ^>nul 2^>^&1)'
        )
    return f"""@echo off
chcp 65001 >nul
title 正在卸载 {bat_app_name}...
echo 正在停止可能运行中的{bat_short_name}进程...
taskkill /f /t /im 刷题壳.exe >nul 2>&1
taskkill /f /t /im QuizShell.exe >nul 2>&1
echo 正在清理快捷方式与注册表...
if exist "{bat_lnk}" del /f /q "{bat_lnk}" >nul 2>&1
if exist "{bat_sm}" rmdir /s /q "{bat_sm}" >nul 2>&1
reg delete "HKCU\\{UNINSTALL_REG_PATH}" /f >nul 2>&1
reg delete "HKCU\\Software\\Classes\\.bank" /f >nul 2>&1
reg delete "HKCU\\Software\\Classes\\QuizShell.BankFile" /f >nul 2>&1
reg delete "HKCU\\Software\\Classes\\.qsup" /f >nul 2>&1
reg delete "HKCU\\Software\\Classes\\QuizShell.UpdateFile" /f >nul 2>&1
echo 正在清理安装程序文件...
cd /d "%TEMP%"
if exist "{bat_target}\\刷题壳.exe" del /f /q "{bat_target}\\刷题壳.exe" >nul 2>&1
if exist "{bat_target}\\QuizShell.exe" del /f /q "{bat_target}\\QuizShell.exe" >nul 2>&1
if exist "{bat_target}\\icon.ico" del /f /q "{bat_target}\\icon.ico" >nul 2>&1
if exist "{bat_target}\\install_meta.json" del /f /q "{bat_target}\\install_meta.json" >nul 2>&1
echo 卸载完成！按任意键退出后将自动清理剩余安装文件...
pause
if not exist "{bat_target}" goto :uninstall_done
{dir_cleanup_cmd}
:uninstall_done
exit
"""


def get_real_desktop():
    """获取 Windows 真实桌面路径（兼容 OneDrive 桌面重定向与个性化路径）。"""
    try:
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders")
        val, _ = winreg.QueryValueEx(key, "Desktop")
        winreg.CloseKey(key)
        return os.path.expandvars(val)
    except Exception:
        pass
    return os.path.join(os.environ.get('USERPROFILE', ''), 'Desktop')


def get_real_programs():
    """获取 Windows 真实开始菜单程序目录。"""
    try:
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders")
        val, _ = winreg.QueryValueEx(key, "Programs")
        winreg.CloseKey(key)
        return os.path.expandvars(val)
    except Exception:
        pass
    return os.path.join(os.environ.get('APPDATA', ''), r'Microsoft\Windows\Start Menu\Programs')


def get_default_install_dir():
    """获取默认安装目录：若系统已安装则优先复用原安装目录实现无损覆盖升级，否则优先推荐 D 盘。"""
    existing = detect_existing_installation()
    if existing.get("installed") and existing.get("install_dir"):
        return existing["install_dir"]
    if os.path.exists("D:\\"):
        return os.path.join(r"D:\Programs", INSTALL_FOLDER_NAME)
    local_app_data = os.environ.get('LOCALAPPDATA', os.path.expanduser('~'))
    return os.path.join(local_app_data, 'Programs', INSTALL_FOLDER_NAME)


def create_shortcut(target_exe, shortcut_path, icon_path="", working_dir=""):
    """使用 PowerShell WScript.Shell 创建高质量 Windows 快捷方式。"""
    if not working_dir:
        working_dir = os.path.dirname(target_exe)
    if not icon_path:
        icon_path = target_exe

    def esc_ps(val):
        return str(val or "").replace("'", "''")

    ps_script = f"""
    $ws = New-Object -ComObject WScript.Shell
    $s = $ws.CreateShortcut('{esc_ps(shortcut_path)}')
    $s.TargetPath = '{esc_ps(target_exe)}'
    $s.WorkingDirectory = '{esc_ps(working_dir)}'
    $s.IconLocation = '{esc_ps(icon_path)},0'
    $s.Description = '{esc_ps(SHORT_APP_NAME)} - 专业离线刷题桌面客户端'
    $s.Save()
    """
    try:
        res = subprocess.run(
            ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_script],
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0,
            capture_output=True,
            text=True,
            timeout=10
        )
        return res.returncode == 0
    except Exception:
        return False


def register_uninstall(install_dir, exe_path, icon_path, uninstall_bat):
    """注册至 Windows 控制面板与设置【应用和功能】中。"""
    try:
        key = winreg.CreateKey(winreg.HKEY_CURRENT_USER, UNINSTALL_REG_PATH)
        winreg.SetValueEx(key, "DisplayName", 0, winreg.REG_SZ, APP_NAME)
        winreg.SetValueEx(key, "DisplayVersion", 0, winreg.REG_SZ, APP_VER)
        winreg.SetValueEx(key, "Publisher", 0, winreg.REG_SZ, PUBLISHER)
        winreg.SetValueEx(key, "DisplayIcon", 0, winreg.REG_SZ, icon_path)
        winreg.SetValueEx(key, "InstallLocation", 0, winreg.REG_SZ, install_dir)
        winreg.SetValueEx(key, "UninstallString", 0, winreg.REG_SZ, f'"{uninstall_bat}"')
        winreg.CloseKey(key)
    except Exception:
        pass


def register_bank_association(exe_path, icon_path):
    """注册 .bank 题库文件与 .qsup 热更新包双击直接由刷题壳打开。"""
    pairs = [
        (".bank", "QuizShell.BankFile", "刷题壳题库包"),
        (".qsup", "QuizShell.UpdateFile", "刷题壳热更新包"),
    ]
    for ext, prog_id, desc in pairs:
        try:
            key1 = winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\{ext}")
            winreg.SetValueEx(key1, "", 0, winreg.REG_SZ, prog_id)
            winreg.CloseKey(key1)

            key2 = winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\{prog_id}")
            winreg.SetValueEx(key2, "", 0, winreg.REG_SZ, desc)
            winreg.CloseKey(key2)

            key_icon = winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\{prog_id}\DefaultIcon")
            winreg.SetValueEx(key_icon, "", 0, winreg.REG_SZ, f'"{icon_path}",0')
            winreg.CloseKey(key_icon)

            key_cmd = winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\{prog_id}\shell\open\command")
            winreg.SetValueEx(key_cmd, "", 0, winreg.REG_SZ, f'"{exe_path}" "%1"')
            winreg.CloseKey(key_cmd)
        except Exception:
            pass


def _write_install_metadata(target_dir, deploy_mode):
    """写入安装元信息文件，便于后续升级版本识别与故障排查。"""
    meta = {
        "appName": SHORT_APP_NAME,
        "displayName": APP_NAME,
        "version": APP_VER,
        "deployMode": deploy_mode,
        "installedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    meta_file = os.path.join(target_dir, "install_meta.json")
    tmp = meta_file + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    os.replace(tmp, meta_file)


def perform_install_pipeline(
    chosen_dir,
    create_desktop_lnk=True,
    create_startmenu_lnk=True,
    assoc_files=True,
    wait_pid=0,
    progress_cb=None
):
    """执行完整的安装或覆盖升级流水线（GUI 与静默自更新模式共用同一核心逻辑）。"""
    def emit(text, pct):
        write_install_log(f"[{pct}%] {text}")
        if progress_cb:
            progress_cb(text, pct)

    bundle_dir = get_bundle_dir()
    target_dir = resolve_safe_install_dir(chosen_dir, INSTALL_FOLDER_NAME)
    emit(f"正在校验目标目录与写权限：{target_dir}", 8)
    check_dir_writable(target_dir)

    emit("正在停止运行中的旧版进程并等待文件句柄释放...", 15)
    unlocked = stop_running_processes_and_wait(target_dir, timeout_sec=8.0, wait_pid=wait_pid)
    if not unlocked:
        raise RuntimeError(
            "旧版刷题壳程序文件仍被占用，请先手动退出任务管理器中的「刷题壳」或「QuizShell」进程后再试。"
        )

    dst_exe, deploy_mode = deploy_payload_atomically(bundle_dir, target_dir, progress_cb=emit)

    # 复制图标
    src_ico = os.path.join(bundle_dir, "icon.ico")
    if not os.path.exists(src_ico):
        src_ico = os.path.join(os.path.dirname(os.path.abspath(__file__)), "icon.ico")
    dst_ico = os.path.join(target_dir, "icon.ico")
    if os.path.exists(src_ico):
        shutil.copy2(src_ico, dst_ico)

    emit("正在写入版本信息与配置快捷方式...", 78)
    _write_install_metadata(target_dir, deploy_mode)

    desktop = get_real_desktop()
    desktop_lnk = os.path.join(desktop, f"{APP_NAME}.lnk")
    if create_desktop_lnk and os.path.exists(desktop):
        create_shortcut(dst_exe, desktop_lnk, dst_ico, target_dir)

    start_menu = get_real_programs()
    sm_remove_dir = os.path.join(start_menu, SHORT_APP_NAME)
    if create_startmenu_lnk and os.path.exists(start_menu):
        os.makedirs(sm_remove_dir, exist_ok=True)
        sm_lnk = os.path.join(sm_remove_dir, f"{APP_NAME}.lnk")
        create_shortcut(dst_exe, sm_lnk, dst_ico, target_dir)

    emit("正在注册系统卸载入口与 .bank / .qsup 文件关联...", 90)
    safe_target = os.path.normpath(os.path.abspath(target_dir))
    uninstall_bat = os.path.join(target_dir, "uninstall.bat")
    bat_content = build_uninstall_bat_content(safe_target, desktop_lnk, sm_remove_dir)
    with open(uninstall_bat, "w", encoding="utf-8") as f:
        f.write(bat_content)

    register_uninstall(target_dir, dst_exe, dst_ico, uninstall_bat)
    if assoc_files:
        register_bank_association(dst_exe, dst_ico)

    emit("安装与版本升级已完成！", 100)
    return {
        "target_dir": target_dir,
        "exe_path": dst_exe,
        "deploy_mode": deploy_mode,
        "version": APP_VER,
    }


class SetupApp:
    def __init__(self, root, initial_dir="", auto_upgrade=False, wait_pid=0, relaunch=False):
        self.root = root
        self.existing_info = detect_existing_installation()
        self.is_upgrade = bool(self.existing_info.get("installed") or auto_upgrade)
        self.auto_upgrade = bool(auto_upgrade)
        self.wait_pid = int(wait_pid or 0)
        self.relaunch = bool(relaunch)

        mode_title = "覆盖升级向导" if self.is_upgrade else "安装向导"
        self.root.title(f"{APP_NAME} - {mode_title}")
        self.root.geometry("560x455")
        self.root.resizable(False, False)

        self.center_window()

        bundle_dir = get_bundle_dir()
        ico_file = os.path.join(bundle_dir, "icon.ico")
        if os.path.exists(ico_file):
            try:
                self.root.iconbitmap(ico_file)
            except Exception:
                pass

        self.target_dir = os.path.normpath(initial_dir) if initial_dir else get_default_install_dir()
        self.setup_ui()

        if self.auto_upgrade:
            self.root.after(180, self.start_install)

    def center_window(self):
        self.root.update_idletasks()
        w = 560
        h = 455
        x = (self.root.winfo_screenwidth() // 2) - (w // 2)
        y = (self.root.winfo_screenheight() // 2) - (h // 2) - 30
        self.root.geometry(f"{w}x{h}+{x}+{y}")

    def browse_dir(self):
        """调起原生文件夹选择器，让用户自由更改安装路径。"""
        cur = self.dir_var.get().strip() or "D:\\"
        if not os.path.exists(cur):
            cur = os.path.dirname(cur) if os.path.dirname(cur) else "D:\\"
        sel = filedialog.askdirectory(parent=self.root, title="请选择安装目标文件夹", initialdir=cur)
        if sel:
            norm = os.path.normpath(sel)
            base = os.path.basename(norm).lower()
            if base not in _SAFE_DEDICATED_NAMES:
                norm = os.path.join(norm, INSTALL_FOLDER_NAME)
            self.target_dir = norm
            self.dir_var.set(norm)

    def setup_ui(self):
        header = tk.Frame(self.root, bg="#1e293b", height=88)
        header.pack(fill=tk.X, side=tk.TOP)
        header.pack_propagate(False)

        title_lbl = tk.Label(header, text=APP_NAME, font=("Microsoft YaHei UI", 16, "bold"), fg="#ffffff", bg="#1e293b")
        title_lbl.pack(anchor="w", padx=25, pady=(16, 2))

        if self.existing_info.get("installed"):
            old_v = self.existing_info.get("version") or "旧版"
            sub_text = f"检测到已安装 v{old_v}  →  将无损覆盖升级至 v{APP_VER}（保留全部题库与激活状态）"
        else:
            sub_text = f"版本 v{APP_VER}  ·  专业独立离线刷题桌面客户端"
        sub_lbl = tk.Label(header, text=sub_text, font=("Microsoft YaHei UI", 9), fg="#94a3b8", bg="#1e293b")
        sub_lbl.pack(anchor="w", padx=25)

        self.content_frame = tk.Frame(self.root, bg="#f8fafc", padx=30, pady=20)
        self.content_frame.pack(fill=tk.BOTH, expand=True)

        dir_label_text = (
            "已自动锁定原有安装路径（直接覆盖升级，不重复安装）："
            if self.existing_info.get("installed")
            else "目标安装路径（可点击右侧浏览自由更改）："
        )
        dir_title = tk.Label(self.content_frame, text=dir_label_text, font=("Microsoft YaHei UI", 10, "bold"), fg="#334155", bg="#f8fafc")
        dir_title.pack(anchor="w", pady=(0, 6))

        dir_box = tk.Frame(self.content_frame, bg="#f8fafc")
        dir_box.pack(fill=tk.X, pady=(0, 14))

        self.dir_var = tk.StringVar(value=self.target_dir)
        self.dir_entry = tk.Entry(dir_box, textvariable=self.dir_var, font=("Consolas", 9), fg="#1e293b", bg="#ffffff", bd=1, relief=tk.SOLID)
        self.dir_entry.pack(side=tk.LEFT, fill=tk.X, expand=True, ipady=5, padx=(0, 8))

        self.btn_browse = tk.Button(dir_box, text="浏览...", font=("Microsoft YaHei UI", 9), fg="#1e293b", bg="#e2e8f0", activebackground="#cbd5e1", bd=0, padx=14, pady=4, cursor="hand2", command=self.browse_dir)
        self.btn_browse.pack(side=tk.RIGHT)

        self.cb_desktop_var = tk.BooleanVar(value=True)
        cb_desktop = tk.Checkbutton(self.content_frame, text="创建 / 更新桌面快捷方式（推荐，双击秒开）", variable=self.cb_desktop_var, font=("Microsoft YaHei UI", 9), fg="#334155", bg="#f8fafc", activebackground="#f8fafc")
        cb_desktop.pack(anchor="w", pady=3)

        self.cb_startmenu_var = tk.BooleanVar(value=True)
        cb_startmenu = tk.Checkbutton(self.content_frame, text="添加到 Windows 开始菜单", variable=self.cb_startmenu_var, font=("Microsoft YaHei UI", 9), fg="#334155", bg="#f8fafc", activebackground="#f8fafc")
        cb_startmenu.pack(anchor="w", pady=3)

        self.cb_assoc_var = tk.BooleanVar(value=True)
        cb_assoc = tk.Checkbutton(self.content_frame, text="关联 .bank 题库包与 .qsup 热更新包（双击自动解析）", variable=self.cb_assoc_var, font=("Microsoft YaHei UI", 9), fg="#334155", bg="#f8fafc", activebackground="#f8fafc")
        cb_assoc.pack(anchor="w", pady=3)

        init_tip = "正在准备自动升级，请稍候..." if self.auto_upgrade else (
            f"准备就绪，点击下方按钮立即无损覆盖升级至 v{APP_VER}" if self.is_upgrade else "准备就绪，点击下方按钮开始一键安装"
        )
        self.status_lbl = tk.Label(self.content_frame, text=init_tip, font=("Microsoft YaHei UI", 9), fg="#64748b", bg="#f8fafc")
        self.status_lbl.pack(anchor="w", pady=(12, 6))

        self.progress = ttk.Progressbar(self.content_frame, orient="horizontal", mode="determinate")
        self.progress.pack(fill=tk.X)

        footer = tk.Frame(self.root, bg="#f1f5f9", height=65, bd=1, relief=tk.RAISED)
        footer.pack(fill=tk.X, side=tk.BOTTOM)
        footer.pack_propagate(False)

        action_txt = "立即覆盖升级" if self.is_upgrade else "立即安装"
        self.btn_action = tk.Button(footer, text=action_txt, font=("Microsoft YaHei UI", 10, "bold"), fg="#ffffff", bg="#0284c7", activebackground="#0369a1", bd=0, padx=26, pady=8, cursor="hand2", command=self.start_install)
        self.btn_action.pack(side=tk.RIGHT, padx=25, pady=14)

        btn_cancel = tk.Button(footer, text="取消", font=("Microsoft YaHei UI", 9), fg="#64748b", bg="#e2e8f0", bd=0, padx=16, pady=6, cursor="hand2", command=self.root.destroy)
        btn_cancel.pack(side=tk.RIGHT, padx=10, pady=14)
        self.btn_cancel = btn_cancel

    def start_install(self):
        chosen = self.dir_var.get().strip()
        if not chosen:
            messagebox.showwarning("提示", "请选择或输入有效的安装目录！")
            return
        self.target_dir = os.path.normpath(chosen)

        self.btn_action.config(state=tk.DISABLED, text="正在升级..." if self.is_upgrade else "正在安装...")
        self.btn_cancel.config(state=tk.DISABLED)
        self.dir_entry.config(state=tk.DISABLED)
        self.btn_browse.config(state=tk.DISABLED)
        t = threading.Thread(target=self.do_install_worker, daemon=True)
        t.start()

    def update_status(self, text, pct):
        self.root.after(0, lambda t=text, p=pct: self._apply_status(t, p))

    def _apply_status(self, text, pct):
        self.status_lbl.config(text=text)
        self.progress["value"] = pct

    def do_install_worker(self):
        try:
            res = perform_install_pipeline(
                chosen_dir=self.target_dir,
                create_desktop_lnk=self.cb_desktop_var.get(),
                create_startmenu_lnk=self.cb_startmenu_var.get(),
                assoc_files=self.cb_assoc_var.get(),
                wait_pid=self.wait_pid,
                progress_cb=self.update_status,
            )
            self.target_dir = res["target_dir"]
            self.root.after(0, lambda d=res["target_dir"]: self.dir_var.set(d))
            time.sleep(0.3)
            if self.relaunch:
                self.root.after(0, lambda exe=res["exe_path"]: self.launch_and_exit(exe))
            else:
                self.root.after(0, lambda exe=res["exe_path"]: self.finish_ui(exe))
        except Exception as e:
            err_msg = str(e)
            write_install_log(f"GUI 安装失败: {err_msg}")
            self.root.after(0, lambda msg=err_msg: self._on_install_error(msg))

    def _on_install_error(self, err_msg):
        """安装失败时在主线程弹窗提示并恢复全部交互控件状态。"""
        self.status_lbl.config(text="安装失败，请检查目录权限或文件占用后重试", fg="#dc2626")
        self.progress["value"] = 0
        action_txt = "立即覆盖升级" if self.is_upgrade else "立即安装"
        self.btn_action.config(state=tk.NORMAL, text=action_txt, command=self.start_install)
        self.btn_cancel.config(state=tk.NORMAL, text="取消", command=self.root.destroy)
        self.dir_entry.config(state=tk.NORMAL)
        self.btn_browse.config(state=tk.NORMAL)
        messagebox.showerror("安装错误", f"安装过程发生异常：\n{err_msg}")

    def finish_ui(self, dst_exe):
        ok_msg = f"🎉 恭喜！已成功升级至 v{APP_VER}。" if self.is_upgrade else f"🎉 恭喜！已成功安装 v{APP_VER} 到电脑。"
        self.status_lbl.config(text=ok_msg, fg="#16a34a", font=("Microsoft YaHei UI", 9, "bold"))
        self.btn_action.config(state=tk.NORMAL, text="完成并启动", bg="#16a34a", activebackground="#15803d", command=lambda: self.launch_and_exit(dst_exe))
        self.btn_cancel.config(text="完成", state=tk.NORMAL, command=self.root.destroy)

    def launch_and_exit(self, dst_exe):
        try:
            subprocess.Popen([dst_exe], cwd=os.path.dirname(dst_exe))
        except Exception as e:
            write_install_log(f"拉起新版主程序失败: {e}")
        self.root.destroy()


def run_silent_upgrade(target_dir="", wait_pid=0, relaunch=True, show_error_dialog=True):
    """无交互静默升级入口（供主程序下载 Setup.exe 后自动拉起无缝替换并重启）。"""
    chosen = os.path.normpath(target_dir) if target_dir else get_default_install_dir()
    write_install_log(f"启动静默升级: target={chosen}, wait_pid={wait_pid}, relaunch={relaunch}, ver={APP_VER}")
    try:
        res = perform_install_pipeline(
            chosen_dir=chosen,
            create_desktop_lnk=True,
            create_startmenu_lnk=True,
            assoc_files=True,
            wait_pid=wait_pid,
            progress_cb=None,
        )
        write_install_log(f"静默升级成功: exe={res['exe_path']}, mode={res['deploy_mode']}")
        if relaunch and os.path.isfile(res["exe_path"]):
            subprocess.Popen([res["exe_path"]], cwd=os.path.dirname(res["exe_path"]))
        return 0
    except Exception as err:
        write_install_log(f"静默升级失败: {err}")
        if show_error_dialog and os.name == 'nt':
            try:
                import ctypes
                ctypes.windll.user32.MessageBoxW(
                    0,
                    f"自动覆盖升级失败：{err}\n\n已自动保留原有版本，日志：{get_log_file_path()}",
                    f"{APP_NAME} 自动更新",
                    0x10
                )
            except Exception:
                pass
        return 1


def parse_cli_args(argv=None):
    """解析安装器命令行参数（支持静默覆盖升级与自动重启）。"""
    parser = argparse.ArgumentParser(description=f"{APP_NAME} Windows 安装与自动升级向导", add_help=False)
    parser.add_argument("--silent", action="store_true", help="纯静默安装/覆盖升级（无 GUI）")
    parser.add_argument("--silent-upgrade", action="store_true", help="静默覆盖升级并默认重启")
    parser.add_argument("--auto-upgrade", action="store_true", help="显示进度窗口自动覆盖升级")
    parser.add_argument("--target", "--target-dir", dest="target_dir", default="", help="目标安装目录")
    parser.add_argument("--wait-pid", dest="wait_pid", type=int, default=0, help="等待指定 PID 主进程退出")
    parser.add_argument("--relaunch", action="store_true", help="安装完成后自动启动新版主程序")
    parser.add_argument("--no-relaunch", action="store_true", help="安装完成后不自动启动")
    parser.add_argument("--quiet", action="store_true", help="出错时不弹出系统消息框")
    args, _ = parser.parse_known_args(argv)
    return args


def main():
    args = parse_cli_args()
    if args.silent or args.silent_upgrade:
        should_relaunch = (args.relaunch or args.silent_upgrade) and not args.no_relaunch
        code = run_silent_upgrade(
            target_dir=args.target_dir,
            wait_pid=args.wait_pid,
            relaunch=should_relaunch,
            show_error_dialog=not args.quiet,
        )
        sys.exit(code)

    root = tk.Tk()
    app = SetupApp(
        root,
        initial_dir=args.target_dir,
        auto_upgrade=args.auto_upgrade,
        wait_pid=args.wait_pid,
        relaunch=args.relaunch,
    )
    root.mainloop()


if __name__ == '__main__':
    main()
