# -*- coding: utf-8 -*-
import os
import sys
import shutil

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RELEASE_DIR = os.path.join(ROOT_DIR, "release")
os.makedirs(RELEASE_DIR, exist_ok=True)
mode = sys.argv[1] if len(sys.argv) > 1 else "normal"

os.chdir(RELEASE_DIR)
# 2. 规范发布各版本至 release/
if mode == "tablet":
    src = os.path.join(RELEASE_DIR, "app-release-tablet.apk")
    targets = [
        "刷题壳平板版.apk"
    ]
    if os.path.exists(src):
        for dst_name in targets:
            dst = os.path.join(RELEASE_DIR, dst_name)
            shutil.copyfile(src, dst)
            print(f"[Success] Published: release/{dst_name}")

else:
    src = os.path.join(RELEASE_DIR, "app-release.apk")
    targets = [
        "刷题壳.apk"
    ]
    if os.path.exists(src):
        for dst_name in targets:
            dst = os.path.join(RELEASE_DIR, dst_name)
            shutil.copyfile(src, dst)
            print(f"[Success] Published: release/{dst_name}")
