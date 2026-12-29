# -*- coding: utf-8 -*-
"""构建 QuizShell Windows 安装与覆盖升级向导 EXE（杜绝静默回落旧包）。"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
BUILD_TEMP_DIR = os.path.join(ROOT, "build_temp")


def resolve_app_version(brand_cfg):
    """读取中央版本，品牌配置仅负责品牌，不覆盖工程版本。"""
    with open(os.path.join(ROOT, "version.json"), "r", encoding="utf-8") as f:
        return str(json.load(f)["versionName"])


def is_bundle_stale(bundle_zip):
    """检测 app_bundle.zip 是否早于核心前端或桌面端源码，避免打包陈旧载荷。"""
    if not os.path.isfile(bundle_zip):
        return True
    bundle_mtime = os.path.getmtime(bundle_zip)
    watch_files = [
        "version.json", "brand.config.json", "ui_refine.css",
        "desktop_app.py", "desktop_updater.py", "desktop/updater_compat.py", "desktop_bank_download.py", "installer.py", "sherpa_desktop.py",
        "index.html", "app.js", "style.css", "bank_cloud.js", "shell_bootstrap.js",
        "app_updater.js", "recite_plus.js", "ui_refine.js", "shell_importer.js",
    ]
    for fn in watch_files:
        p = os.path.join(ROOT, fn)
        if os.path.isfile(p) and os.path.getmtime(p) > bundle_mtime + 2:
            return True
    return False


def main():
    parser = argparse.ArgumentParser(description="构建 QuizShell Windows 安装向导 EXE")
    parser.add_argument("--brand-config", default="", help="可选：白牌化品牌配置文件路径")
    parser.add_argument("--auto-rebuild-app", action="store_true", help="缺少或陈旧 app_bundle.zip 时自动先重建桌面端")
    parser.add_argument("--allow-onefile-fallback", action="store_true", help="允许在缺少 app_bundle.zip 时回退打包单文件版 QuizShell.exe")
    parser.add_argument("--open-source", action="store_true", help="自动重建桌面端时透传纯开源免激活构建模式")
    parser.add_argument("--skip-offline-tts", action="store_true", help="自动重建桌面端时跳过内置离线 TTS 打包")
    cli_args, _ = parser.parse_known_args()

    brand_cfg = {}
    brand_src = os.path.abspath(cli_args.brand_config) if cli_args.brand_config else os.path.join(ROOT, "brand.config.json")
    if os.path.exists(brand_src):
        with open(brand_src, "r", encoding="utf-8") as bf:
            brand_cfg = json.load(bf) or {}

    subprocess.run(["node", os.path.join(ROOT, "tools", "bundle_all.js"), "--check"], cwd=ROOT, check=True)
    resolved_ver = resolve_app_version(brand_cfg)
    brand_cfg["versionName"] = resolved_ver

    print("==================================================")
    print(f"  Building Windows Setup Installer EXE (v{resolved_ver})...")
    print("==================================================")

    bundle_zip = os.path.join(BUILD_TEMP_DIR, "app_bundle.zip")
    quizshell_exe = os.path.join(ROOT, "release", "QuizShell.exe")
    if not os.path.exists(quizshell_exe):
        quizshell_exe = os.path.join(ROOT, "QuizShell.exe")
    ico_path = os.path.join(ROOT, "icon.ico")
    installer_py = os.path.join(ROOT, "installer.py")

    if (not os.path.exists(bundle_zip) or is_bundle_stale(bundle_zip)) and cli_args.auto_rebuild_app:
        print("[INFO] 检测到 app_bundle.zip 缺失或落后于源码，自动重建桌面端载荷...")
        rebuild_cmd = [sys.executable, os.path.join(ROOT, "build_desktop_exe.py")]
        if cli_args.brand_config:
            rebuild_cmd.extend(["--brand-config", cli_args.brand_config])
        if cli_args.open_source:
            rebuild_cmd.append("--open-source")
        if cli_args.skip_offline_tts:
            rebuild_cmd.append("--skip-offline-tts")
        rb_res = subprocess.run(rebuild_cmd, cwd=ROOT)
        if rb_res.returncode != 0:
            print(f"❌ 自动重建桌面端失败 (exit {rb_res.returncode})")
            sys.exit(rb_res.returncode)

    use_onedir_bundle = os.path.exists(bundle_zip)
    if not use_onedir_bundle:
        if not cli_args.allow_onefile_fallback:
            print("❌ 错误：未找到最新的 build_temp/app_bundle.zip！")
            print("   为避免误把旧版 QuizShell.exe 打进安装包，请先运行 `python build_desktop_exe.py`")
            print("   或直接运行 `python build_installer_exe.py --auto-rebuild-app`。")
            sys.exit(1)
        if not os.path.exists(quizshell_exe):
            print("Error: neither build_temp/app_bundle.zip nor release/QuizShell.exe found!")
            sys.exit(1)
        print("[WARN] 已显式开启单文件回退模式，将使用 release/QuizShell.exe")
    elif is_bundle_stale(bundle_zip):
        print("[WARN] build_temp/app_bundle.zip 修改时间早于最新源码，如需包含最新改动请先重跑 build_desktop_exe.py")

    install_name = str(brand_cfg.get("appName") or "刷题壳").strip() or "刷题壳"

    os.makedirs(BUILD_TEMP_DIR, exist_ok=True)
    brand_stage_dir = os.path.join(BUILD_TEMP_DIR, f"qs_inst_brand_{os.getpid()}")
    os.makedirs(brand_stage_dir, exist_ok=True)
    brand_stage_file = os.path.join(brand_stage_dir, "brand.config.json")
    with open(brand_stage_file, "w", encoding="utf-8") as bf:
        json.dump(brand_cfg, bf, ensure_ascii=False, indent=2)

    payload_file = bundle_zip if use_onedir_bundle else quizshell_exe
    if use_onedir_bundle:
        print("[OK] Bundling instant-launch --onedir payload (app_bundle.zip)")

    pyi_work = os.path.join(BUILD_TEMP_DIR, "inst_work")
    pyi_dist = os.path.join(BUILD_TEMP_DIR, "inst_dist")
    pyi_spec = os.path.join(BUILD_TEMP_DIR, "inst_spec")
    os.makedirs(pyi_spec, exist_ok=True)
    spec_name = f"{install_name}-安装包"
    spec_path = os.path.join(pyi_spec, f"{spec_name}.spec")

    spec_content = f'''# -*- mode: python ; coding: utf-8 -*-
datas = [
    ({payload_file!r}, '.'),
    ({ico_path!r}, '.'),
    ({brand_stage_file!r}, '.'),
]

excludes = [
    'numpy', 'onnxruntime', 'piper', 'webview', 'clr', 'pythonnet',
    'cryptography', 'cffi', 'pycparser', 'yaml', 'psutil',
    'torch', 'scipy', 'PIL', 'pandas', 'llvmlite', 'sympy', 'numba', 'jedi', 'lxml',
    'ssl', '_ssl', 'hashlib', '_hashlib', 'socket', '_socket',
    'http', 'urllib', 'email', 'xml', 'pyexpat', 'sqlite3',
    'decimal', '_decimal', 'bz2', '_bz2', 'lzma', '_lzma', 'zstd', '_zstd',
    'unicodedata', 'asyncio', 'multiprocessing', 'concurrent', 'logging',
    'unittest', 'pydoc', 'pydoc_data', 'doctest', 'tarfile', 'html',
    'xmlrpc', 'ftplib', 'smtplib', 'imaplib', 'poplib',
]

a = Analysis(
    [{installer_py!r}],
    pathex=[{ROOT!r}],
    binaries=[],
    datas=datas,
    hiddenimports=[],
    hookspath=[],
    hooksconfig={{}},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
)

_KEEP_TCL_ENCODINGS = {{
    'ascii.enc', 'utf-8.enc', 'cp936.enc', 'cp1252.enc',
    'iso8859-1.enc', 'gb2312.enc', 'gb18030.enc', 'unicode.enc',
}}

def _keep_installer_entry(item):
    dest = item[0].replace('\\\\', '/').lower()
    base = dest.rsplit('/', 1)[-1]
    if base in ('libcrypto-3.dll', 'libssl-3.dll'):
        return False
    if dest.startswith('tcl8/8.5/tcltest') or dest.startswith('tcl8/8.6/http'):
        return False
    if dest.startswith('_tcl_data/encoding/') and base not in _KEEP_TCL_ENCODINGS:
        return False
    if dest.startswith('_tk_data/demos/') or dest.startswith('_tk_data/images/'):
        return False
    if dest.startswith('_tk_data/msgs/') and base not in ('en.msg', 'en_gb.msg', 'zh_cn.msg', 'zh_tw.msg'):
        return False
    return True

a.binaries = [x for x in a.binaries if _keep_installer_entry(x)]
a.datas = [x for x in a.datas if _keep_installer_entry(x)]

pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name={spec_name!r},
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    icon={ico_path!r},
)
'''
    with open(spec_path, "w", encoding="utf-8") as sf:
        sf.write(spec_content)

    cmd = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--clean",
        f"--workpath={pyi_work}",
        f"--distpath={pyi_dist}",
        spec_path,
    ]

    pyi_env = os.environ.copy()
    pyi_env["PYINSTALLER_CONFIG_DIR"] = os.path.join(BUILD_TEMP_DIR, "pyi_inst_cache")
    try:
        res = subprocess.run(cmd, cwd=ROOT, env=pyi_env)
    finally:
        shutil.rmtree(brand_stage_dir, ignore_errors=True)
    if res.returncode != 0:
        print(f"PyInstaller failed with code {res.returncode}")
        sys.exit(res.returncode)

    release_dir = os.path.join(ROOT, "release")
    os.makedirs(release_dir, exist_ok=True)
    dist_setup = os.path.join(pyi_dist, f"{install_name}-安装包.exe")
    final_setup = os.path.join(release_dir, f"{install_name}-安装包.exe")
    shutil.copy2(dist_setup, final_setup)
    shutil.copy2(dist_setup, os.path.join(release_dir, "QuizShell-Setup.exe"))

    # 清理 PyInstaller 构建缓存（保留 build_temp/app_bundle.zip 避免下次重打 Setup 时丢失载荷）
    shutil.rmtree(pyi_work, ignore_errors=True)
    shutil.rmtree(pyi_dist, ignore_errors=True)
    shutil.rmtree(pyi_spec, ignore_errors=True)
    shutil.rmtree(os.path.join(BUILD_TEMP_DIR, "pyi_inst_cache"), ignore_errors=True)
    shutil.rmtree(os.path.join(ROOT, "build"), ignore_errors=True)
    shutil.rmtree(os.path.join(ROOT, "dist"), ignore_errors=True)

    size_mb = os.path.getsize(final_setup) / (1024 * 1024)
    print("\n==================================================")
    print(f"SUCCESS! Standalone Setup Installer (v{resolved_ver}) is ready:")
    print(f"  {final_setup} ({size_mb:.1f} MB)")
    print("  - 自动检测旧版安装目录，无损原子覆盖升级（支持失败自动回滚）")
    print("  - 支持 --silent-upgrade 供客户端自动下载后无缝更新并重启")
    print("  - 自动注册 .bank 题库包与 .qsup 热更新包双击关联")
    print("==================================================")


if __name__ == "__main__":
    main()
