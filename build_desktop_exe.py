# -*- coding: utf-8 -*-
"""构建 QuizShell Windows 原生桌面客户端。"""
import argparse
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import zipfile

from tools.web_assets import web_assets

ROOT = os.path.dirname(os.path.abspath(__file__))
BUILD_DIR = os.path.join(ROOT, "desktop_build")
WWW_DIR = os.path.join(BUILD_DIR, "www")
BUILD_TEMP_DIR = os.path.join(ROOT, "build_temp")

def build_splash_png(out_png_path, title_text):
    """构建期生成原生启动卡片图（避免 #ff00ff 洋红色透明通道误触发）。"""
    from PIL import Image, ImageDraw, ImageFont
    w, h = 420, 220
    canvas = Image.new("RGB", (w, h), (15, 23, 42))
    draw = ImageDraw.Draw(canvas)
    # 外框细微高光描边与顶部渐变装饰条
    draw.rectangle([0, 0, w - 1, h - 1], outline=(30, 58, 95), width=2)
    draw.rectangle([0, 0, w, 4], fill=(14, 165, 233))

    icon_src = os.path.join(ROOT, "icon.png")
    if os.path.exists(icon_src):
        logo = Image.open(icon_src).convert("RGBA").resize((68, 68), Image.Resampling.LANCZOS)
        canvas.paste(logo, ((w - 68) // 2, 30), logo)

    font_title = None
    font_sub = None
    for fp in (
        r"C:\Windows\Fonts\msyhbd.ttc",
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
    ):
        if os.path.exists(fp):
            try:
                font_title = ImageFont.truetype(fp, 22)
                font_sub = ImageFont.truetype(fp, 13)
                break
            except Exception:
                pass
    if font_title is None:
        font_title = ImageFont.load_default()
        font_sub = ImageFont.load_default()

    draw.text((w // 2, 124), title_text, fill=(241, 245, 249), font=font_title, anchor="mm")
    draw.text((w // 2, 158), "正在极速启动离线刷题引擎，请稍候...", fill=(148, 163, 184), font=font_sub, anchor="mm")
    canvas.save(out_png_path, format="PNG", optimize=True)


def prepare_pruned_espeak_data():
    """精简 piper/espeak-ng-data：仅保留英文核心音素与词典（18.2MB -> ~0.9MB）。"""
    import piper
    piper_pkg_dir = os.path.dirname(piper.__file__)
    piper_espeak_src = os.path.join(piper_pkg_dir, "espeak-ng-data")
    piper_espeak_pruned = os.path.join(BUILD_DIR, "espeak-ng-data")
    os.makedirs(piper_espeak_pruned, exist_ok=True)
    keep_top = {"en_dict", "phondata", "phondata-manifest", "phonindex", "phontab", "intonations"}
    for fn in keep_top:
        src_f = os.path.join(piper_espeak_src, fn)
        if os.path.exists(src_f):
            shutil.copy2(src_f, os.path.join(piper_espeak_pruned, fn))
    lang_src = os.path.join(piper_espeak_src, "lang")
    if os.path.isdir(lang_src):
        for r, _ds, fs in os.walk(lang_src):
            for fn in fs:
                if "en" in fn.lower():
                    rel = os.path.relpath(os.path.join(r, fn), piper_espeak_src)
                    dst_p = os.path.join(piper_espeak_pruned, rel)
                    os.makedirs(os.path.dirname(dst_p), exist_ok=True)
                    shutil.copy2(os.path.join(r, fn), dst_p)
    pruned_kb = sum(
        os.path.getsize(os.path.join(r, f))
        for r, _, fs in os.walk(piper_espeak_pruned)
        for f in fs
    ) / 1024.0
    print(f"[OK] Pruned espeak-ng-data to English-only ({pruned_kb:.1f} KB)")
    return piper_espeak_pruned, os.path.join(piper_pkg_dir, "espeakbridge.pyd")


def main(argv=None):
    parser = argparse.ArgumentParser(description="构建 QuizShell Windows 原生桌面客户端")
    parser.add_argument("--brand-config", default="", help="可选：白牌化品牌配置文件路径 (brand.config.json)")
    parser.add_argument("--open-source", action="store_true", help="显式启用纯开源免激活明文构建模式")
    parser.add_argument("--skip-offline-tts", action="store_true", help="跳过内置离线 TTS 模型与依赖打包")
    parser.add_argument("--dry-run", action="store_true", help="仅执行资产准备与 .spec 语法校验，不调用 PyInstaller 编译")
    cli_args = parser.parse_args(argv)

    brand_cfg = {}
    brand_src = os.path.abspath(cli_args.brand_config) if cli_args.brand_config else os.path.join(ROOT, "brand.config.json")
    if os.path.exists(brand_src):
        with open(brand_src, "r", encoding="utf-8") as bf:
            brand_cfg = json.load(bf) or {}
    with open(os.path.join(ROOT, "version.json"), "r", encoding="utf-8") as vf:
        brand_cfg["versionName"] = json.load(vf)["versionName"]

    default_title = "刷题壳"
    desktop_title = str(brand_cfg.get("desktopTitle") or brand_cfg.get("appName") or default_title).strip() or default_title
    exe_cn_name = "刷题壳"

    print("==================================================")
    print("   Building Open-Source Windows Native Client...  ")
    print("==================================================")

    # 0. 校验全部源码分片与根目录产物的一致性。
    subprocess.run(["node", os.path.join(ROOT, "tools", "bundle_all.js"), "--check"], cwd=ROOT, check=True)

    # 1. 准备 staging 目录
    if os.path.exists(BUILD_DIR):
        shutil.rmtree(BUILD_DIR, ignore_errors=True)
    os.makedirs(WWW_DIR, exist_ok=True)
    os.makedirs(BUILD_TEMP_DIR, exist_ok=True)

    for f in web_assets()['native']:
        dst = os.path.join(WWW_DIR, f)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(os.path.join(ROOT, f), dst)

    if brand_cfg:
        with open(os.path.join(WWW_DIR, "brand.config.json"), "w", encoding="utf-8") as bf:
            json.dump(brand_cfg, bf, ensure_ascii=False, indent=2)


    # 3. 生成 icon.ico（若无）及 PyInstaller 原生极速启动图 splash_native.png
    ico_path = os.path.join(ROOT, "icon.ico")
    if not os.path.exists(ico_path) and os.path.exists(os.path.join(ROOT, "icon.png")):
        try:
            from PIL import Image
            img = Image.open(os.path.join(ROOT, "icon.png"))
            img.save(ico_path, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
        except Exception as ico_err:
            print(f"[WARN] 跳过生成 icon.ico: {ico_err}")
    if os.path.exists(ico_path):
        print("[OK] Native app icon ready")

    splash_png = os.path.join(BUILD_DIR, "splash_native.png")
    try:
        build_splash_png(splash_png, desktop_title)
        has_splash = os.path.exists(splash_png)
    except Exception as sp_err:
        print(f"[WARN] 跳过生成 splash_native.png: {sp_err}")
        has_splash = False

    # 3.5 可选离线 TTS（piper + onnxruntime + models）打包判定
    models_dir = os.path.join(ROOT, "models")
    has_piper = importlib.util.find_spec("piper") is not None
    has_ort = importlib.util.find_spec("onnxruntime") is not None
    has_models = os.path.isdir(models_dir)
    bundle_tts = False
    piper_espeak_pruned = ""
    piper_pyd = ""
    if cli_args.skip_offline_tts:
        print("[INFO] 已指定 --skip-offline-tts，跳过内置离线 TTS 打包（运行时使用浏览器/系统 TTS）")
    elif has_models and has_piper and has_ort:
        bundle_tts = True
        piper_espeak_pruned, piper_pyd = prepare_pruned_espeak_data()
    else:
        missing_tts = []
        if not has_models:
            missing_tts.append("models/")
        if not has_piper:
            missing_tts.append("piper")
        if not has_ort:
            missing_tts.append("onnxruntime")
        print(f"[WARN] 开源模式缺少离线 TTS 组件 ({', '.join(missing_tts)})，已自动跳过离线语音打包")

    # 4. 动态组装 PyInstaller .spec
    has_real_updater = os.path.isfile(os.path.join(ROOT, "desktop_updater.py"))
    spec_datas = [(WWW_DIR, "www")]
    spec_binaries = []
    spec_hiddenimports = [
        "desktop",
        "desktop.migration",
        "desktop.network",
        "desktop.lan_sync",
        "desktop.bridge_js",
        "desktop.http_server",
        "desktop.native_api",
        "desktop.updater_compat",
        "desktop_security",
    ]
    if has_real_updater:
        spec_hiddenimports.append("desktop_updater")
    if bundle_tts:
        spec_datas.extend([
            (models_dir, "models"),
            (piper_espeak_pruned, "piper/espeak-ng-data"),
        ])
        spec_binaries.append((piper_pyd, "piper"))
        spec_hiddenimports.extend([
            "piper",
            "piper.voice",
            "piper.config",
            "piper.phonemize_espeak",
        ])

    spec_path = os.path.join(BUILD_DIR, "QuizShell.spec")
    desktop_entry = os.path.join(ROOT, "desktop_app.py")
    icon_arg = f"icon={ico_path!r}," if os.path.exists(ico_path) else ""

    splash_block = (
        f"splash = Splash({splash_png!r},\n"
        f"    binaries=a.binaries,\n"
        f"    datas=a.datas,\n"
        f"    text_pos=None,\n"
        f"    minify_script=True,\n"
        f"    always_on_top=False,\n"
        f")\n"
    ) if has_splash else ""
    splash_exe_args = "splash, splash.binaries," if has_splash else ""

    if bundle_tts:
        ort_collect_block = (
            "from PyInstaller.utils.hooks import collect_dynamic_libs, collect_submodules\n"
            "ort_binaries = collect_dynamic_libs('onnxruntime')\n"
            "ort_hiddenimports = ['onnxruntime'] + collect_submodules('onnxruntime.capi')\n"
        )
    else:
        ort_collect_block = "ort_binaries = []\nort_hiddenimports = []\n"

    spec_content = f'''# -*- mode: python ; coding: utf-8 -*-
{ort_collect_block}
datas = {spec_datas!r}

binaries = {spec_binaries!r} + ort_binaries

hiddenimports = {spec_hiddenimports!r} + ort_hiddenimports

excludes = [
    'torch', 'torchvision', 'torchaudio',
    'scipy', 'matplotlib', 'mpl_toolkits', 'pandas', 'tensorboard', 'PIL',
    'onnx', 'onnxruntime.transformers', 'onnxruntime.quantization',
    'onnxruntime.tools', 'onnxruntime.datasets', 'onnxruntime.backend',
    'sympy', 'mpmath', 'numba', 'llvmlite',
    'IPython', 'ipykernel', 'ipywidgets', 'traitlets', 'jedi', 'parso',
    'pygments', 'prompt_toolkit', 'wcwidth',
    'lxml', 'bs4', 'soupsieve', 'mako', 'jinja2', 'markupsafe',
    'setuptools', 'pkg_resources', 'wheel', 'pip', 'pytest', 'pluggy',
    'trio', 'tornado', 'numpy.testing', 'numpy.f2py',
    'numpy.random', 'numpy.fft', 'numpy.polynomial', 'numpy.ma', 'numpy._core._multiarray_tests',
    'cryptography', 'yaml', 'psutil',
    'asyncio', 'multiprocessing', 'tarfile', 'bz2', '_bz2', 'lzma', '_lzma', 'decimal', '_decimal',
    'tkinter', 'unittest', 'pydoc', 'pydoc_data', 'lib2to3', 'sqlite3',
    'ensurepip', 'venv',
    'xmlrpc', 'ftplib', 'imaplib', 'poplib', 'smtplib', 'telnetlib', 'idlelib', 'turtle',
    'piper.train', 'piper.phonemize_hebrew', 'piper.phonemize_chinese',
    'piper.phonemize_japanese', 'piper.phonemize_thai', 'piper.g2pw_onnx',
    'piper.http_server', 'piper.audio_playback', 'piper.download_voices',
]

a = Analysis(
    [{desktop_entry!r}],
    pathex=[{ROOT!r}],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={{}},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=False,
)

def _keep_entry(item):
    dest = item[0].replace('\\\\', '/').lower()
    if dest.startswith('piper/hebrew/') or dest.startswith('piper/img/') or dest.startswith('piper/templates/') or dest.startswith('piper/train/'):
        return False
    if dest.startswith('piper/tashkeel/') and dest.endswith('.onnx'):
        return False
    if dest.startswith(('numpy/random/', 'numpy/fft/', 'cryptography/', 'yaml/', 'psutil/')):
        return False
    if 'numpy/_core/_multiarray_tests' in dest:
        return False
    if dest.endswith('thirdpartynotices.txt'):
        return False
    return True

a.datas = [x for x in a.datas if _keep_entry(x)]
a.binaries = [x for x in a.binaries if _keep_entry(x)]

pyz = PYZ(a.pure)

# 目标 1：极速免解压目录版（供安装向导打包部署，安装后双击 0 解压秒开）
exe_dir = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='QuizShell',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    {icon_arg}
)
coll = COLLECT(
    exe_dir,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name='QuizShell_onedir',
)

# 目标 2：绿色免安装单文件版（大幅瘦身 + 原生 Splash 毫秒级提示）
{splash_block}
exe_onefile = EXE(
    pyz,
    a.scripts,
    {splash_exe_args}
    a.binaries,
    a.datas,
    [],
    name={exe_cn_name!r},
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    {icon_arg}
)
'''

    with open(spec_path, "w", encoding="utf-8") as sf:
        sf.write(spec_content)

    # 验证生成的 .spec 文件本身语法合法
    compile(spec_content, spec_path, "exec")

    if cli_args.dry_run:
        try:
            print(
                "[DRY-RUN OK] mode=open-source, "
                f"bundle_tts={bundle_tts}, has_updater={has_real_updater}, target={exe_cn_name}.exe"
            )
            return 0
        finally:
            shutil.rmtree(BUILD_DIR, ignore_errors=True)

    print("\n[Running PyInstaller] Building slim onedir bundle & standalone single-file exe...")
    work_path = os.path.join(BUILD_DIR, "pyi_work")
    dist_path = os.path.join(BUILD_DIR, "pyi_dist")
    cmd = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm",
        "--clean",
        f"--workpath={work_path}",
        f"--distpath={dist_path}",
        spec_path,
    ]

    pyi_env = os.environ.copy()
    pyi_env["PYINSTALLER_CONFIG_DIR"] = os.path.join(BUILD_DIR, "pyi_cache")
    res = subprocess.run(cmd, cwd=ROOT, env=pyi_env)
    if res.returncode != 0:
        print(f"PyInstaller failed with code {res.returncode}")
        sys.exit(res.returncode)

    # 压缩 --onedir 目录为 build_temp/app_bundle.zip 供 build_installer_exe.py 打包
    onedir_out = os.path.join(dist_path, "QuizShell_onedir")
    bundle_zip_out = os.path.join(BUILD_TEMP_DIR, "app_bundle.zip")
    if os.path.isdir(onedir_out):
        tmp_zip = bundle_zip_out + ".tmp"
        with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
            for r, _ds, fs in os.walk(onedir_out):
                for fn in fs:
                    full_p = os.path.join(r, fn)
                    rel_p = os.path.relpath(full_p, onedir_out)
                    zf.write(full_p, rel_p)
        os.replace(tmp_zip, bundle_zip_out)
        zip_mb = os.path.getsize(bundle_zip_out) / (1024 * 1024)
        print(f"[OK] Ready onedir app_bundle.zip ({zip_mb:.1f} MB) for instant-launch installer")

    # 产物收敛至 release/ 目录
    release_dir = os.path.join(ROOT, "release")
    os.makedirs(release_dir, exist_ok=True)
    dist_exe = os.path.join(dist_path, f"{exe_cn_name}.exe")
    final_exe = os.path.join(release_dir, f"{exe_cn_name}.exe")
    shutil.copy2(dist_exe, final_exe)
    shutil.copy2(dist_exe, os.path.join(release_dir, "QuizShell.exe"))

    # 清理临时文件（保留 build_temp/app_bundle.zip 供紧接的 build_installer_exe.py 使用）
    shutil.rmtree(BUILD_DIR, ignore_errors=True)
    shutil.rmtree(os.path.join(ROOT, "build"), ignore_errors=True)
    shutil.rmtree(os.path.join(ROOT, "dist"), ignore_errors=True)

    size_mb = os.path.getsize(final_exe) / (1024 * 1024)
    print("\n==================================================")
    print(f"SUCCESS! {final_exe} ({size_mb:.1f} MB)")
    print("==================================================")
    return 0


if __name__ == "__main__":
    sys.exit(main())
