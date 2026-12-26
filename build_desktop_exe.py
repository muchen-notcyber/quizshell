# -*- coding: utf-8 -*-
import argparse
from tools.web_assets import web_assets
import json
import os
import secrets
import shutil
import subprocess
import sys
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))
BUILD_DIR = os.path.join(ROOT, "desktop_build")
WWW_DIR = os.path.join(BUILD_DIR, "www")
BUILD_TEMP_DIR = os.path.join(ROOT, "build_temp")

parser = argparse.ArgumentParser(description="构建 QuizShell Windows 原生桌面客户端")
parser.add_argument("--brand-config", default="", help="可选：白牌化品牌配置文件路径 (brand.config.json)")
cli_args, _ = parser.parse_known_args()

brand_cfg = {}
brand_src = os.path.abspath(cli_args.brand_config) if cli_args.brand_config else os.path.join(ROOT, "brand.config.json")
if os.path.exists(brand_src):
    with open(brand_src, "r", encoding="utf-8") as bf:
        brand_cfg = json.load(bf) or {}
with open(os.path.join(ROOT, "version.json"), "r", encoding="utf-8") as vf:
    brand_cfg["versionName"] = json.load(vf)["versionName"]

tenant_id = str(brand_cfg.get("tenantId") or "").strip()
desktop_title = str(brand_cfg.get("desktopTitle") or brand_cfg.get("appName") or "QuizShell · 桌面版").strip() or "QuizShell · 桌面版"

print("==================================================")
print("   Building Standalone Windows Native Client...   ")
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

# 2. 注入 Ed25519 非对称离线公钥与多租户配置（严禁写入私钥或对称发码主密钥）
if tenant_id:
    tenant_ed_path = os.path.join(ROOT, "tools", "tenants", f"{tenant_id}.ed25519.key.json")
    if not os.path.exists(tenant_ed_path):
        raise FileNotFoundError(f"品牌配置指定了 tenantId={tenant_id!r}，但缺少专属 Ed25519 密钥文件: {tenant_ed_path}")
ed_cmd = ["node", os.path.join(ROOT, "tools", "activation_offline.js"), "pubkey"]
if tenant_id:
    ed_cmd.extend(["--tenant", tenant_id])
pub_proc = subprocess.run(ed_cmd, cwd=ROOT, capture_output=True, text=True, check=True)
offline_pubkey_hex = (pub_proc.stdout or "").strip().splitlines()[-1].strip().lower()
if len(offline_pubkey_hex) != 64:
    raise RuntimeError(f"获取 Ed25519 离线公钥失败: {offline_pubkey_hex!r}")

act_file = os.path.join(WWW_DIR, "activation.js")
with open(act_file, "r", encoding="utf-8") as f:
    act_text = f.read()

act_text = act_text.replace("var OFFLINE_PUBKEY_HEX = '';", f"var OFFLINE_PUBKEY_HEX = '{offline_pubkey_hex}';")
if tenant_id:
    safe_tid = tenant_id.replace("\\", "\\\\").replace("'", "\\'")
    act_text = act_text.replace("var TENANT_ID = '';", f"var TENANT_ID = '{safe_tid}';")

if "var OFFLINE_PUBKEY_HEX = '';" in act_text or offline_pubkey_hex not in act_text:
    raise RuntimeError("Ed25519 公钥注入失败：activation.js 中未找到占位符 OFFLINE_PUBKEY_HEX")

with open(act_file, "w", encoding="utf-8") as f:
    f.write(act_text)
print(f"[OK] Web assets ready with Ed25519 offline public key injected ({offline_pubkey_hex[:12]}...)")

# 2.5 🛡️ 运行 VMP 虚拟化加壳引擎 (控制流平坦化 + 多态 RC4 加密 + 动态自解密词典)
vmp_shield = os.path.join(ROOT, "tools", "vmp_shield.js")
if os.path.exists(vmp_shield):
    print("\n[VMP Shield] Running VMP Virtualization & Code Shield on desktop www assets...")
    res_vmp = subprocess.run(["node", vmp_shield, "--target", WWW_DIR, "--native-aes"], cwd=ROOT)
    if res_vmp.returncode != 0:
        print(f"❌ VMP Shield failed with code {res_vmp.returncode}")
        sys.exit(res_vmp.returncode)
    print("[OK] VMP Virtualization complete for Windows Native App\n")

# 2.6 🛡️ 全资产 AES-128-CBC (.enc) 加密 + 生成临时原生密钥模块 desktop_keys.py
asset_key_bytes = secrets.token_bytes(16)
asset_half_a = secrets.token_bytes(16)
asset_half_b = bytes(k ^ a for k, a in zip(asset_key_bytes, asset_half_a))

enc_script = os.path.join(ROOT, "tools", "encrypt_www.js")
res_enc = subprocess.run(["node", enc_script, WWW_DIR, asset_key_bytes.hex()], cwd=ROOT)
if res_enc.returncode != 0:
    print(f"❌ encrypt_www.js failed with code {res_enc.returncode}")
    sys.exit(res_enc.returncode)

sys.path.insert(0, os.path.join(ROOT, "tools"))
import build_update_pack as _upd_helper
update_pubkey_hex = _upd_helper.load_or_create_update_signing_key()["publicKeyHex"]

tenant_half_a = b""
tenant_half_b = b""
if tenant_id:
    tenant_key_path = os.path.join(ROOT, "tools", "tenants", f"{tenant_id}.key.json")
    if not os.path.exists(tenant_key_path):
        raise FileNotFoundError(f"品牌配置指定了 tenantId={tenant_id!r}，但缺少专属租户密钥文件: {tenant_key_path}")
    with open(tenant_key_path, "r", encoding="utf-8") as tkf:
        tk_bytes = bytes.fromhex(json.load(tkf)["key"])
    tenant_half_a = secrets.token_bytes(32)
    tenant_half_b = bytes(k ^ a for k, a in zip(tk_bytes, tenant_half_a))

desktop_keys_path = os.path.join(ROOT, "desktop_keys.py")
with open(desktop_keys_path, "w", encoding="utf-8") as kf:
    kf.write(
        "# -*- coding: utf-8 -*-\n"
        "# 构建期自动生成的安全公钥与资产解密分片，打包完成后立即删除\n"
        f"ASSET_HALF_A = {asset_half_a!r}\n"
        f"ASSET_HALF_B = {asset_half_b!r}\n"
        f"OFFLINE_PUBKEY_HEX = {offline_pubkey_hex!r}\n"
        f"UPDATE_PUBKEY_HEX = {update_pubkey_hex!r}\n"
        f"TENANT_ID = {tenant_id!r}\n"
        f"TENANT_HALF_A = {tenant_half_a!r}\n"
        f"TENANT_HALF_B = {tenant_half_b!r}\n"
    )
print("[OK] Encrypted www/*.enc assets and generated desktop_keys.py")

# 3. 生成 icon.ico（若无）及 PyInstaller 原生极速启动图 splash_native.png
ico_path = os.path.join(ROOT, "icon.ico")
if not os.path.exists(ico_path):
    from PIL import Image
    img = Image.open(os.path.join(ROOT, "icon.png"))
    img.save(ico_path, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("[OK] Native app icon ready")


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


splash_png = os.path.join(BUILD_DIR, "splash_native.png")
try:
    build_splash_png(splash_png, desktop_title)
    has_splash = os.path.exists(splash_png)
except Exception as sp_err:
    print(f"[WARN] 跳过生成 splash_native.png: {sp_err}")
    has_splash = False

# 3.5 精简 piper/espeak-ng-data：全库 4 个音色均为美式英语，仅保留英文核心音素与词典（18.2MB -> ~0.9MB）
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
pruned_kb = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(piper_espeak_pruned) for f in fs) / 1024.0
print(f"[OK] Pruned espeak-ng-data to English-only ({pruned_kb:.1f} KB)")

piper_pyd = os.path.join(piper_pkg_dir, "espeakbridge.pyd")

# 4. 生成精简高效的 PyInstaller .spec：
#    一次 Analysis 同时输出：
#    - --onedir 免解压目录 -> 打包为 build_temp/app_bundle.zip（供安装版双击 0 解压秒开）
#    - --onefile + 原生 Splash 绿色单文件版（大幅瘦身 + 0.1s 弹出启动图）
print("\n[Running PyInstaller] Building slim onedir bundle & standalone single-file exe...")
spec_path = os.path.join(BUILD_DIR, "QuizShell.spec")
desktop_entry = os.path.join(ROOT, "desktop_app.py")
models_dir = os.path.join(ROOT, "models")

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

spec_content = f'''# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_dynamic_libs, collect_submodules

ort_binaries = collect_dynamic_libs('onnxruntime')
ort_hiddenimports = ['onnxruntime'] + collect_submodules('onnxruntime.capi')

datas = [
    ({WWW_DIR!r}, 'www'),
    ({models_dir!r}, 'models'),
    ({piper_espeak_pruned!r}, 'piper/espeak-ng-data'),
]

binaries = [
    ({piper_pyd!r}, 'piper'),
] + ort_binaries

hiddenimports = [
    'desktop',
    'desktop.migration',
    'desktop.network',
    'desktop.lan_sync',
    'desktop.bridge_js',
    'desktop.http_server',
    'desktop.native_api',
    'desktop_updater',
    'desktop_security',
    'desktop_keys',
    'piper',
    'piper.voice',
    'piper.config',
    'piper.phonemize_espeak',
] + ort_hiddenimports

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
    icon={ico_path!r},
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
    name='QuizShell',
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
try:
    res = subprocess.run(cmd, cwd=ROOT, env=pyi_env)
finally:
    if os.path.exists(desktop_keys_path):
        try:
            os.remove(desktop_keys_path)
        except Exception:
            pass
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
dist_exe = os.path.join(dist_path, "QuizShell.exe")
final_exe = os.path.join(release_dir, "QuizShell.exe")
shutil.copy2(dist_exe, final_exe)
shutil.copy2(dist_exe, os.path.join(release_dir, "QuizShell.exe"))

# 清理临时文件（保留 build_temp/app_bundle.zip 供紧接的 build_installer_exe.py 使用）
shutil.rmtree(BUILD_DIR, ignore_errors=True)
shutil.rmtree(os.path.join(ROOT, "build"), ignore_errors=True)
shutil.rmtree(os.path.join(ROOT, "dist"), ignore_errors=True)

size_mb = os.path.getsize(final_exe) / (1024 * 1024)
print("\n==================================================")
print(f"SUCCESS! Standalone Native Windows App is ready:")
print(f"  {final_exe} ({size_mb:.1f} MB)")
print("  - 绿色单文件版：体积已精简并内置原生毫秒级启动图")
print("  - 安装向导底座：已生成免解压秒开 app_bundle.zip")
print("  - 内置硬件一机一码门禁，设备码自动锁定")
print("==================================================")
