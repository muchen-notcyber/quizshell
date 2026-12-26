# -*- coding: utf-8 -*-
"""双轨自解析更新引擎（.qsup 热更新 + Setup 原子覆盖升级）与安全防线全量单元测试"""
import hashlib
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.parse
import zipfile
from unittest import mock

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import desktop_app
import desktop_updater
import installer
from tools import lan_bank_server


def make_d_tempdir(prefix):
    base = os.path.join(ROOT_DIR, "build_temp")
    os.makedirs(base, exist_ok=True)
    return tempfile.mkdtemp(prefix=prefix, dir=base)


def create_mock_qsup(out_zip, version, files_map, force_patch=False, tenant_id=""):
    files_meta = {}
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for rel, content in files_map.items():
            raw = content.encode("utf-8") if isinstance(content, str) else content
            files_meta[rel] = {
                "sha256": hashlib.sha256(raw).hexdigest().lower(),
                "size": len(raw),
            }
            zf.writestr("www/" + rel, raw)
        manifest = {
            "format": "quizshell-update-v1",
            "version": version,
            "versionCode": 99,
            "tenantId": tenant_id,
            "forcePatch": force_patch,
            "releaseNotes": f"Test release v{version}",
            "files": files_meta,
        }
        zf.writestr("update_manifest.json", json.dumps(manifest, ensure_ascii=False))


class TestDualTrackUpdater(unittest.TestCase):
    def test_qsup_apply_preserves_activation_and_verifies_sha256(self):
        """验证 .qsup 热更新能原子生效、保留内置 activation.js 密钥并支持健康确认与自动回滚"""
        tmp = make_d_tempdir("qs_upd_")
        try:
            builtin_www = os.path.join(tmp, "builtin_www")
            storage_dir = os.path.join(tmp, "storage")
            os.makedirs(builtin_www, exist_ok=True)
            os.makedirs(storage_dir, exist_ok=True)

            secret_act = "var OFFLINE_KEY_A = [1,2,3]; var OFFLINE_KEY_B = [4,5,6];"
            with open(os.path.join(builtin_www, "index.html"), "w", encoding="utf-8") as f:
                f.write("<html>old</html>")
            with open(os.path.join(builtin_www, "app.js"), "w", encoding="utf-8") as f:
                f.write("const APP_VERSION = '1.0.20';")
            with open(os.path.join(builtin_www, "activation.js"), "w", encoding="utf-8") as f:
                f.write(secret_act)
            with open(os.path.join(builtin_www, "brand.config.json"), "w", encoding="utf-8") as f:
                json.dump({"appName": "刷题壳", "versionName": "1.0.20", "tenantId": "t1"}, f)

            # 1) 构造试图篡改 activation.js 的热更新包，验证系统必须强制保留内置 activation.js
            qsup_path = os.path.join(tmp, "v1.0.25.qsup")
            create_mock_qsup(qsup_path, "1.0.25", {
                "index.html": "<html>new-1.0.25</html>",
                "app.js": "const APP_VERSION = '1.0.25';",
                "activation.js": "var OFFLINE_KEY_A = null; // tampered",
            }, tenant_id="t1")

            inspect = desktop_updater.inspect_update_file(qsup_path, current_version="1.0.20")
            self.assertTrue(inspect["ok"])
            self.assertEqual(inspect["kind"], "qsup")
            self.assertEqual(inspect["version"], "1.0.25")
            self.assertTrue(inspect["isNewer"])

            res = desktop_updater.apply_qsup_file(qsup_path, builtin_www, storage_dir)
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["version"], "1.0.25")

            # 第 1 次启动解析应指向热更新目录，且 activation.js 保持原样
            boot1 = desktop_updater.resolve_active_www_dir(builtin_www, storage_dir)
            self.assertTrue(boot1["isHotPatched"])
            self.assertEqual(boot1["activeVersion"], "1.0.25")
            with open(os.path.join(boot1["wwwDir"], "activation.js"), "r", encoding="utf-8") as f:
                self.assertEqual(f.read(), secret_act)
            with open(os.path.join(boot1["wwwDir"], "index.html"), "r", encoding="utf-8") as f:
                self.assertIn("new-1.0.25", f.read())

            # 第 2 次启动仍未健康确认；第 3 次启动应触发自动防变砖回滚至内置原版
            boot2 = desktop_updater.resolve_active_www_dir(builtin_www, storage_dir)
            self.assertTrue(boot2["isHotPatched"])
            boot3 = desktop_updater.resolve_active_www_dir(builtin_www, storage_dir)
            self.assertFalse(boot3["isHotPatched"])
            self.assertTrue(boot3["rolledBack"])
            self.assertEqual(boot3["wwwDir"], builtin_www)

            # 重新安装并调用 confirm_update_healthy 后，后续任意次启动均保持稳定热更新态
            res2 = desktop_updater.apply_qsup_file(qsup_path, builtin_www, storage_dir)
            self.assertTrue(res2["ok"])
            desktop_updater.resolve_active_www_dir(builtin_www, storage_dir)
            desktop_updater.confirm_update_healthy(storage_dir)
            for _ in range(4):
                stable = desktop_updater.resolve_active_www_dir(builtin_www, storage_dir)
                self.assertTrue(stable["isHotPatched"])
                self.assertFalse(stable["rolledBack"])

            # 若新装 Setup 内置版本升到 1.0.30，内置版本自动胜出
            with open(os.path.join(builtin_www, "brand.config.json"), "w", encoding="utf-8") as f:
                json.dump({"appName": "刷题壳", "versionName": "1.0.30", "tenantId": "t1"}, f)
            upgraded = desktop_updater.resolve_active_www_dir(builtin_www, storage_dir)
            self.assertFalse(upgraded["isHotPatched"])
            self.assertEqual(upgraded["activeVersion"], "1.0.30")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_qsup_rejects_tampered_hash_and_path_traversal(self):
        """验证 SHA-256 篡改包、路径穿越包、异租户包全部被拦截"""
        tmp = make_d_tempdir("qs_upd_sec_")
        try:
            builtin_www = os.path.join(tmp, "builtin_www")
            storage_dir = os.path.join(tmp, "storage")
            os.makedirs(builtin_www, exist_ok=True)
            os.makedirs(storage_dir, exist_ok=True)
            with open(os.path.join(builtin_www, "brand.config.json"), "w", encoding="utf-8") as f:
                json.dump({"appName": "刷题壳", "versionName": "1.0.20", "tenantId": "tenant_A"}, f)

            # 1) 哈希篡改（同租户下验证 SHA-256 完整性校验）
            bad_hash_qsup = os.path.join(tmp, "bad_hash.qsup")
            with zipfile.ZipFile(bad_hash_qsup, "w") as zf:
                zf.writestr("www/index.html", "<html>tampered</html>")
                zf.writestr("www/app.js", "const APP_VERSION='1.0.25';")
                zf.writestr("update_manifest.json", json.dumps({
                    "format": "quizshell-update-v1",
                    "version": "1.0.25",
                    "tenantId": "tenant_A",
                    "files": {"index.html": {"sha256": "0" * 64, "size": 10}},
                }))
            r1 = desktop_updater.apply_qsup_file(bad_hash_qsup, builtin_www, storage_dir)
            self.assertFalse(r1["ok"])
            self.assertIn("校验失败", r1["error"])

            # 2) 路径穿越（同租户下验证路径穿越拦截）
            evil_zip = os.path.join(tmp, "evil.qsup")
            with zipfile.ZipFile(evil_zip, "w") as zf:
                zf.writestr("www/../../pwned.txt", "boom")
                zf.writestr("update_manifest.json", json.dumps({
                    "format": "quizshell-update-v1",
                    "version": "1.0.25",
                    "tenantId": "tenant_A",
                    "files": {},
                }))
            r2 = desktop_updater.apply_qsup_file(evil_zip, builtin_www, storage_dir)
            self.assertFalse(r2["ok"])

            # 3) 异租户拒绝
            wrong_tenant = os.path.join(tmp, "wrong_tenant.qsup")
            create_mock_qsup(wrong_tenant, "1.0.25", {
                "index.html": "<html>ok</html>",
                "app.js": "const APP_VERSION='1.0.25';",
            }, tenant_id="tenant_B")
            r3 = desktop_updater.apply_qsup_file(wrong_tenant, builtin_www, storage_dir)
            self.assertFalse(r3["ok"])
            self.assertIn("租户", r3["error"])
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_installer_atomic_upgrade_replaces_old_internal(self):
        """验证 installer.deploy_payload_atomically 能彻底清理旧 _internal 残留并原子部署新版"""
        tmp = make_d_tempdir("qs_inst_atom_")
        try:
            bundle_dir = os.path.join(tmp, "bundle")
            target_dir = os.path.join(tmp, "QuizShell")
            os.makedirs(bundle_dir, exist_ok=True)
            os.makedirs(os.path.join(target_dir, "_internal"), exist_ok=True)

            # 模拟旧版残留文件
            with open(os.path.join(target_dir, "_internal", "stale_old.dll"), "wb") as f:
                f.write(b"stale")
            with open(os.path.join(target_dir, "刷题壳.exe"), "wb") as f:
                f.write(b"OLD_EXE")

            # 构造新版 app_bundle.zip
            bzip = os.path.join(bundle_dir, "app_bundle.zip")
            with zipfile.ZipFile(bzip, "w") as zf:
                zf.writestr("QuizShell.exe", b"MZ_NEW_EXE_PAYLOAD")
                zf.writestr("_internal/www/index.html", "<html>new</html>")
                zf.writestr("_internal/new_runtime.dll", b"NEW_DLL")

            dst_exe, mode = installer.deploy_payload_atomically(bundle_dir, target_dir)
            self.assertEqual(mode, "onedir")
            self.assertTrue(os.path.isfile(dst_exe))
            with open(dst_exe, "rb") as f:
                self.assertEqual(f.read(), b"MZ_NEW_EXE_PAYLOAD")
            self.assertFalse(os.path.exists(os.path.join(target_dir, "_internal", "stale_old.dll")))
            self.assertTrue(os.path.isfile(os.path.join(target_dir, "_internal", "new_runtime.dll")))
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_installer_cli_args_parse(self):
        """验证安装器静默升级命令行参数解析正确"""
        args = installer.parse_cli_args([
            "--silent-upgrade",
            "--target", r"D:\Programs\QuizShell",
            "--wait-pid", "12345",
            "--relaunch",
        ])
        self.assertTrue(args.silent_upgrade)
        self.assertEqual(args.target_dir, r"D:\Programs\QuizShell")
        self.assertEqual(args.wait_pid, 12345)
        self.assertTrue(args.relaunch)

    def test_chinese_qsup_url_encoding_and_online_download_apply(self):
        """#01: 验证含中文文件名的 update.json 与 .qsup 在线下载、SHA-256 校验与热更新应用全链路不抛 UnicodeEncodeError"""
        tmp = make_d_tempdir("qs_cn_url_")
        srv = None
        try:
            host_dir = os.path.join(tmp, "host")
            updates_dir = os.path.join(host_dir, "updates")
            builtin_www = os.path.join(tmp, "builtin_www")
            storage_dir = os.path.join(tmp, "storage")
            os.makedirs(updates_dir, exist_ok=True)
            os.makedirs(builtin_www, exist_ok=True)
            os.makedirs(storage_dir, exist_ok=True)

            with open(os.path.join(builtin_www, "index.html"), "w", encoding="utf-8") as f:
                f.write("<html>builtin</html>")
            with open(os.path.join(builtin_www, "app.js"), "w", encoding="utf-8") as f:
                f.write("const APP_VERSION = '1.0.22';")
            with open(os.path.join(builtin_www, "brand.config.json"), "w", encoding="utf-8") as f:
                json.dump({"appName": "刷题壳", "versionName": "1.0.22", "tenantId": ""}, f)

            cn_name = "刷题壳-热更新-v1.0.26.qsup"
            qsup_path = os.path.join(updates_dir, cn_name)
            create_mock_qsup(qsup_path, "1.0.26", {
                "index.html": "<html>v1.0.26-cn</html>",
                "app.js": "const APP_VERSION = '1.0.26';",
            }, tenant_id="")
            sha = desktop_updater.sha256_file(qsup_path)

            # 故意在 update.json 中同时测试未编码中文路径（旧服务端遗留）能否由 _validate_http_url 自动编码
            with open(os.path.join(host_dir, "update.json"), "w", encoding="utf-8") as f:
                json.dump({
                    "version": "1.0.26",
                    "hotPatch": {
                        "version": "1.0.26",
                        "url": f"updates/{cn_name}",
                        "sha256": sha,
                        "size": os.path.getsize(qsup_path),
                    }
                }, f, ensure_ascii=False)

            class QuietHandler(http.server.SimpleHTTPRequestHandler):
                def __init__(self, *args, **kwargs):
                    super().__init__(*args, directory=host_dir, **kwargs)
                def log_message(self, *args):
                    pass

            srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
            port = srv.server_address[1]
            threading.Thread(target=srv.serve_forever, daemon=True).start()

            res_mf = desktop_updater.fetch_update_manifest(f"http://127.0.0.1:{port}/update.json")
            self.assertTrue(res_mf["ok"])
            dl_url = res_mf["manifest"]["hotPatch"]["url"]
            self.assertIn("%E5%88%B7%E9%A2%98%E5%A3%B3", dl_url)

            mgr = desktop_updater.DesktopUpdateManager(builtin_www, storage_dir)
            started = mgr.start_download_and_apply(dl_url, sha, kind="qsup")
            self.assertTrue(started["ok"])

            # 等待后台线程完成下载与安装（最多 8 秒）
            import time as _time
            snap = {}
            for _ in range(80):
                snap = mgr.get_progress()
                if snap.get("stage") in ("ready", "error"):
                    break
                _time.sleep(0.1)
            self.assertEqual(snap.get("stage"), "ready", snap)
            self.assertEqual(snap.get("version"), "1.0.26")
            self.assertTrue(snap.get("needsRelaunch"))
        finally:
            if srv is not None:
                srv.shutdown()
                srv.server_close()
            shutil.rmtree(tmp, ignore_errors=True)

    def test_strict_tenant_isolation_and_apple_missing_key_abort(self):
        """#04: 验证定制端拒绝公版包、公版端拒绝定制包，且 build_apple_package 缺失租户密钥必须抛错中止"""
        tmp = make_d_tempdir("qs_tenant_strict_")
        try:
            pub_www = os.path.join(tmp, "pub_www")
            t1_www = os.path.join(tmp, "t1_www")
            st1 = os.path.join(tmp, "st1")
            st2 = os.path.join(tmp, "st2")
            for d in (pub_www, t1_www, st1, st2):
                os.makedirs(d, exist_ok=True)
            with open(os.path.join(pub_www, "brand.config.json"), "w", encoding="utf-8") as f:
                json.dump({"appName": "刷题壳", "tenantId": ""}, f)
            with open(os.path.join(t1_www, "brand.config.json"), "w", encoding="utf-8") as f:
                json.dump({"appName": "定制版", "tenantId": "vip_org"}, f)

            pub_qsup = os.path.join(tmp, "pub.qsup")
            t1_qsup = os.path.join(tmp, "vip.qsup")
            create_mock_qsup(pub_qsup, "1.0.26", {"index.html": "<html>p</html>", "app.js": "const APP_VERSION='1.0.26';"}, tenant_id="")
            create_mock_qsup(t1_qsup, "1.0.26", {"index.html": "<html>v</html>", "app.js": "const APP_VERSION='1.0.26';"}, tenant_id="vip_org")

            # 定制端拒绝公版包
            r_t1_reject_pub = desktop_updater.apply_qsup_file(pub_qsup, t1_www, st1)
            self.assertFalse(r_t1_reject_pub["ok"])
            self.assertIn("拒绝安装公版", r_t1_reject_pub["error"])

            # 公版端拒绝定制包
            r_pub_reject_t1 = desktop_updater.apply_qsup_file(t1_qsup, pub_www, st2)
            self.assertFalse(r_pub_reject_t1["ok"])
            self.assertIn("定制租户", r_pub_reject_t1["error"])

            # 苹果端打包缺失专属租户密钥报错中止
            bad_brand = os.path.join(tmp, "missing_tenant_brand.json")
            with open(bad_brand, "w", encoding="utf-8") as f:
                json.dump({"appName": "不存在租户", "tenantId": "nonexistent_tenant_xyz_999"}, f)
            proc = subprocess.run(
                [sys.executable, os.path.join(ROOT_DIR, "tools", "build_apple_package.py"), "--brand-config", bad_brand],
                cwd=ROOT_DIR,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            self.assertNotEqual(proc.returncode, 0, "缺失租户密钥时 build_apple_package.py 必须报错中止")
            self.assertIn("FileNotFoundError", proc.stderr)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_uninstall_bat_removes_directory_with_spaces(self):
        """#17: 真实调用 cmd.exe 验证含空格安装目录可被生成的 uninstall.bat 彻底删除"""
        if os.name != "nt":
            return
        tmp = make_d_tempdir("qs_space_uninst_")
        try:
            target_dir = os.path.join(tmp, "QuizShell With Spaces")
            os.makedirs(os.path.join(target_dir, "_internal"), exist_ok=True)
            with open(os.path.join(target_dir, "_internal", "dummy.txt"), "w", encoding="utf-8") as f:
                f.write("data")
            bat_content = installer.build_uninstall_bat_content(
                target_dir,
                os.path.join(tmp, "none.lnk"),
                os.path.join(tmp, "none_sm"),
            )
            # 提取 dir_cleanup_cmd 并在 cmd /c 中执行（跳过交互式 pause）
            cleanup_line = next(ln for ln in bat_content.splitlines() if "rmdir /s /q" in ln and "start /b" in ln)
            # 去掉 start /b "" 前缀直接同步执行验证 cmd 解析与删除结果
            cmd_part = cleanup_line.split('start /b "" ', 1)[1]
            res = subprocess.run(cmd_part, shell=True, capture_output=True, text=True, timeout=15)
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertFalse(os.path.exists(target_dir), f"含空格目录应被彻底删除: {target_dir}")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_relaunch_wait_pid_and_cloud_proxy_and_lan_server_updates_guard(self):
        """#15/#11/#26: 验证 relaunch_current_app 传参 --wait-pid、云同步代理边界与 lan_bank_server /updates/ 防越界"""
        with mock.patch.object(desktop_updater.subprocess, "Popen") as mock_popen:
            ok = desktop_updater.relaunch_current_app(wait_pid=54321)
            self.assertTrue(ok)
            called_cmd = mock_popen.call_args[0][0]
            self.assertIn("--wait-pid", called_cmd)
            self.assertIn("54321", called_cmd)

        api = desktop_app.DesktopNativeApi()
        self.assertFalse(api.cloud_sync_http_request("POST", "http://127.0.0.1:8080/api/sync/push")["ok"])
        self.assertFalse(api.cloud_sync_http_request("POST", "http://example.com/etc/passwd")["ok"])
        self.assertFalse(api.cloud_sync_http_request("GET", "http://example.com/api/sync/status")["ok"])

        # 验证 lan_bank_server /updates/ 越界路径被拦截到不存在的安全占位路径
        dummy_handler = lan_bank_server.BankHandler.__new__(lan_bank_server.BankHandler)
        escaped = dummy_handler.translate_path("/updates/../../tools/activation_offline.key.json")
        self.assertIn("__forbidden_", escaped)
        normal = dummy_handler.translate_path("/updates/QuizShell-Update-latest.qsup")
        self.assertTrue(os.path.abspath(normal).startswith(os.path.abspath(lan_bank_server.RELEASE_ROOT)))


if __name__ == "__main__":
    unittest.main(verbosity=2)
