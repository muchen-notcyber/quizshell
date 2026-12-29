# -*- coding: utf-8 -*-
import argparse
from web_assets import web_assets
import os
import re
import shutil
import subprocess
import sys
import json
import base64
import zipfile

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.chdir(ROOT_DIR)

# 校验全部源码分片与根目录产物的一致性。
subprocess.run(["node", os.path.join(ROOT_DIR, "tools", "bundle_all.js"), "--check"], cwd=ROOT_DIR, check=True)

parser = argparse.ArgumentParser(description="构建 QuizShell 苹果 iOS 专版 (HTML + PWA ZIP)")
parser.add_argument("--brand-config", default="", help="可选：白牌化品牌配置文件路径")
parser.add_argument("--open-source", action="store_true", help="构建公开版")
cli_args, _ = parser.parse_known_args()

brand_cfg = {}
brand_src = os.path.abspath(cli_args.brand_config) if cli_args.brand_config else os.path.join(ROOT_DIR, "brand.config.json")
if os.path.exists(brand_src):
    with open(brand_src, "r", encoding="utf-8") as bf:
        brand_cfg = json.load(bf) or {}
with open(os.path.join(ROOT_DIR, "version.json"), "r", encoding="utf-8") as vf:
    brand_cfg["versionName"] = json.load(vf)["versionName"]

if brand_cfg.get("tenantId"):
    raise ValueError("公开版仅支持通用品牌配置")

print("==================================================")
print("Building QuizShell for iOS")
print("==================================================")

# 1. 读取基础模板 index.html
with open("index.html", "r", encoding="utf-8") as f:
    base_html = f.read()

# 2. 读取并内联 CSS
with open("style.css", "r", encoding="utf-8") as f:
    css_content = f.read()

css_tag = '<link rel="stylesheet" href="style.css">'
if css_tag in base_html:
    base_html = base_html.replace(css_tag, f"<style>\n{css_content}\n</style>")

# 壳适配：手机端视觉精修层同样内联（必须在 style.css 之后）
with open("ui_refine.css", "r", encoding="utf-8") as f:
    refine_css = f.read()
refine_tag = '<link rel="stylesheet" href="ui_refine.css">'
if refine_tag in base_html:
    base_html = base_html.replace(refine_tag, f"<style>\n{refine_css}\n</style>")

# 3. 读取并转换 icon.png 为 base64
with open("icon.png", "rb") as f:
    icon_b64 = base64.b64encode(f.read()).decode("ascii")
icon_data_url = f"data:image/png;base64,{icon_b64}"

base_html = base_html.replace('href="icon.png"', f'href="{icon_data_url}"')
base_html = base_html.replace('src="icon.png"', f'src="{icon_data_url}"')

assets = web_assets()
js_files = assets['scripts']

STAGE_DIR = os.path.join(ROOT_DIR, "build_temp", f"apple_stage_{os.getpid()}")
shutil.rmtree(STAGE_DIR, ignore_errors=True)
os.makedirs(STAGE_DIR, exist_ok=True)
STAGE_SHARED = os.path.join(STAGE_DIR, "shared")

try:
    os.makedirs(STAGE_SHARED, exist_ok=True)

    for js in js_files:
        src_p = os.path.join(ROOT_DIR, js)
        dst_p = os.path.join(STAGE_SHARED, js)
        os.makedirs(os.path.dirname(dst_p), exist_ok=True)
        shutil.copy2(src_p, dst_p)

    def read_staged_js(rel_js):
        with open(os.path.join(STAGE_SHARED, rel_js), "r", encoding="utf-8") as f:
            return f.read()


    def build_single_html():
        html = base_html
        inlined_scripts = []
        for js in js_files:
            content = read_staged_js(js)
            content = content.replace("</script>", "<\\/script>")
            inlined_scripts.append(f"<!-- inlined: {js} -->\n<script>\n{content}\n</script>")

        for js in js_files:
            basename = os.path.basename(js)
            html = html.replace(f'<script src="{js}"></script>', '')
            html = html.replace(f'<script src="{basename}"></script>', '')

        body_close = "</body>"
        brand_inject = ""
        if brand_cfg:
            brand_inject = f"<script>window.__BRAND_CONFIG__ = {json.dumps(brand_cfg, ensure_ascii=False)};</script>\n"
        all_scripts_str = brand_inject + "\n".join(inlined_scripts)
        pos = html.rfind(body_close)
        if pos != -1:
            html = html[:pos] + "\n" + all_scripts_str + "\n" + html[pos:]
        return html


    def build_pwa_zip(output_zip_path):
        pwa_static_files = [f for f in assets['apple'] if f not in js_files and f != 'brand.config.json']
        pwa_js_files = [f for f in js_files if not f.startswith('ai/')]
        edition = '公开版'
        usage_note = '打开后即可直接导入题库使用。'
        readme = f"""============================================================
       刷题壳 · 苹果（iPhone / iPad）专版 ({edition})
============================================================

本专版已内置 PWA 离线 Service Worker 强缓存引擎，体验与原生 App 完全一致！

【国内免费静态托管方式（艾可秀 AxureShow / GitCode Pages）】：
1. 直接将本压缩包（根目录平铺 index.html）上传至艾可秀或解压推送至 GitCode Pages；
2. 苹果用户在 iPhone 或 iPad 上打开 Safari 浏览器访问您的 HTTPS 网址；
3. 点击底部的「分享」按钮（方形向上箭头）-> 点击「添加到主屏幕」；
4. 桌面上就会生成全屏离线图标；同 Wi-Fi 下启动电脑局域网服务即可高速下载 .bank 题库与双向同步进度！
5. {usage_note}
"""
        with zipfile.ZipFile(output_zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
            for f in pwa_static_files:
                if os.path.exists(f):
                    zf.write(f, arcname=f)
            for jf in pwa_js_files:
                zf.writestr(jf, read_staged_js(jf).encode("utf-8"))
            if brand_cfg:
                zf.writestr("brand.config.json", json.dumps(brand_cfg, ensure_ascii=False, indent=2).encode("utf-8"))
            elif os.path.exists("brand.config.json"):
                zf.write("brand.config.json", arcname="brand.config.json")
            # 写入混淆后的 ai/*.js 目录
            ai_stage_dir = os.path.join(STAGE_SHARED, "ai")
            if os.path.exists(ai_stage_dir):
                for root, dirs, files in os.walk(ai_stage_dir):
                    for file in files:
                        full_p = os.path.join(root, file)
                        rel_p = os.path.relpath(full_p, STAGE_SHARED).replace("\\", "/")
                        zf.write(full_p, arcname=rel_p)
            zf.writestr("苹果用户离线使用指南.txt", readme.encode("utf-8"))


    def verify_apple_zip(zip_path):
        """校验苹果静态托管 ZIP：根目录含 index.html、SW 资源零缺失、体积 < 30MB。"""
        size_mb = os.path.getsize(zip_path) / (1024 * 1024)
        if size_mb > 30.0:
            raise RuntimeError(f"苹果静态包体积超标 ({size_mb:.2f} MB > 30 MB): {zip_path}")
        if size_mb > 15.0:
            print(f"  [WARN] 苹果静态包体积超过 15 MB ({size_mb:.2f} MB): {zip_path}")

        with zipfile.ZipFile(zip_path, "r") as zf:
            names = set(n.replace("\\", "/") for n in zf.namelist())

        if "index.html" not in names:
            raise RuntimeError(f"ZIP 根目录缺少 index.html（不能包裹外层目录）: {zip_path}")

        missing = [a for a in assets['apple'] if a not in names]
        if missing:
            raise RuntimeError(f"ZIP 缺少 sw.js PRECACHE_ASSETS 中的离线资源 {missing}: {zip_path}")
        return size_mb

    RELEASE_DIR = os.path.join(ROOT_DIR, "release")
    APPLE_DIST_DIR = os.path.join(ROOT_DIR, "苹果")
    os.makedirs(RELEASE_DIR, exist_ok=True)
    os.makedirs(APPLE_DIST_DIR, exist_ok=True)

    # ==================== 2. 构建【免激活公开版】====================
    print("[Building] 3. release/刷题壳-苹果特别版.html (免激活码单文件)...")
    free_html_path = os.path.join(RELEASE_DIR, "刷题壳-苹果特别版.html")
    with open(free_html_path, "w", encoding="utf-8") as f:
        f.write(build_single_html())
    size_free_html = os.path.getsize(free_html_path) / (1024 * 1024)
    print(f"  -> Generated: {size_free_html:.2f} MB")

    print("[Building] 4. release/刷题壳-苹果静态托管-免激活版.zip (国内平台直传标准包)...")
    free_host_zip = os.path.join(RELEASE_DIR, "刷题壳-苹果静态托管-免激活版.zip")
    build_pwa_zip(free_host_zip)
    size_free_zip = verify_apple_zip(free_host_zip)
    free_zip_path = os.path.join(RELEASE_DIR, "刷题壳-苹果离线专版.zip")
    shutil.copy2(free_host_zip, free_zip_path)
    print(f"  -> Generated & Verified: {size_free_zip:.2f} MB")

    # ==================== 3. 同步归档至 苹果/ 交付文件夹 ====================
    archive_files = [free_host_zip, free_html_path]
    for src_p in archive_files:
        shutil.copy2(src_p, os.path.join(APPLE_DIST_DIR, os.path.basename(src_p)))
finally:
    shutil.rmtree(STAGE_DIR, ignore_errors=True)

print("\n==================================================")
print("SUCCESS! Apple Editions are built & verified:")
print(f"  [*] 静态托管免激包: release/刷题壳-苹果静态托管-免激活版.zip ({size_free_zip:.2f} MB < 30MB)")
print(f"  [*] 免激活单页版本: release/刷题壳-苹果特别版.html ({size_free_html:.2f} MB < 30MB)")
print(f"  [*] 已同步归档至目录: {APPLE_DIST_DIR}")
print("==================================================")
