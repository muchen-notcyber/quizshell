# -*- coding: utf-8 -*-
"""QuizShell 全量深度缺陷审计修复专项回归测试（覆盖 Phase 3 桌面端/服务端 & Phase 4 Android 原生校验）"""
import gzip
import hashlib
import http.server
import io
import json
import os
import re
import shutil
import socket
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import zipfile
from unittest import mock

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import desktop_app
import desktop_updater
import installer
import sherpa_desktop
from tools import lan_bank_server


def make_d_tempdir(prefix):
    """在 D 盘仓库 build_temp 下创建测试临时目录，严禁写入 C 盘。"""
    base = os.path.join(ROOT_DIR, "build_temp")
    os.makedirs(base, exist_ok=True)
    return tempfile.mkdtemp(prefix=prefix, dir=base)


def safe_rmtree(path_dir):
    import shutil
    if path_dir and os.path.isdir(path_dir):
        shutil.rmtree(path_dir, ignore_errors=True)


def write_qsup(out_zip, manifest_obj, entries):
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for arcname, raw in entries:
            data = raw.encode("utf-8") if isinstance(raw, str) else raw
            zf.writestr(arcname, data)
        zf.writestr("update_manifest.json", json.dumps(manifest_obj, ensure_ascii=False))


class TestDesktopUpdaterAuditFixes(unittest.TestCase):
    def test_qsup_whitelist_case_collision_and_prev_enc_rollback(self):
        """验证 .qsup 大小写碰撞/未声明文件/空清单/坏哈希拦截及 .enc 回滚目录识别"""
        tmp = make_d_tempdir("qs_audit_upd_")
        try:
            builtin_www = os.path.join(tmp, "builtin_www")
            storage_dir = os.path.join(tmp, "storage")
            os.makedirs(builtin_www, exist_ok=True)
            os.makedirs(storage_dir, exist_ok=True)
            with open(os.path.join(builtin_www, "brand.config.json"), "w", encoding="utf-8") as f:
                json.dump({"appName": "刷题壳", "versionName": "1.0.20", "tenantId": ""}, f)

            raw_a = b"console.log(1);"
            sha_a = hashlib.sha256(raw_a).hexdigest().lower()

            # 1) NTFS 大小写碰撞（www/app.js 与 www/App.js 同时存在）
            q1 = os.path.join(tmp, "case_collision.qsup")
            write_qsup(
                q1,
                {
                    "format": "quizshell-update-v1",
                    "version": "1.0.29",
                    "tenantId": "",
                    "files": {"app.js": {"sha256": sha_a, "size": len(raw_a)}},
                },
                [("www/app.js", raw_a), ("www/App.js", raw_a)],
            )
            r1 = desktop_updater.apply_qsup_file(q1, builtin_www, storage_dir)
            self.assertFalse(r1["ok"])
            self.assertIn("大小写冲突", r1["error"])

            # 2) 未在签名清单声明的额外文件（www/evil.js）
            q2 = os.path.join(tmp, "unlisted.qsup")
            write_qsup(
                q2,
                {
                    "format": "quizshell-update-v1",
                    "version": "1.0.29",
                    "tenantId": "",
                    "files": {"app.js": {"sha256": sha_a, "size": len(raw_a)}},
                },
                [("www/app.js", raw_a), ("www/evil.js", b"alert(1)")],
            )
            r2 = desktop_updater.apply_qsup_file(q2, builtin_www, storage_dir)
            self.assertFalse(r2["ok"])
            self.assertIn("未在签名清单声明", r2["error"])

            # 3) 空 files 清单拒绝安装
            q3 = os.path.join(tmp, "empty_files.qsup")
            write_qsup(
                q3,
                {"format": "quizshell-update-v1", "version": "1.0.29", "tenantId": "", "files": {}},
                [("www/app.js", raw_a)],
            )
            r3 = desktop_updater.apply_qsup_file(q3, builtin_www, storage_dir)
            self.assertFalse(r3["ok"])

            # 4) 缺失或非 64 位 sha256 拒绝安装
            q4 = os.path.join(tmp, "bad_sha.qsup")
            write_qsup(
                q4,
                {
                    "format": "quizshell-update-v1",
                    "version": "1.0.29",
                    "tenantId": "",
                    "files": {"app.js": {"sha256": "deadbeef", "size": len(raw_a)}},
                },
                [("www/app.js", raw_a)],
            )
            r4 = desktop_updater.apply_qsup_file(q4, builtin_www, storage_dir)
            self.assertFalse(r4["ok"])

            # 5) prev_dir 仅包含加密分片 index.html.enc + app.js.enc 时，未确认健康重开应成功回滚到 prev_dir
            cur_dir = os.path.join(storage_dir, "updates", "releases", "1.0.29")
            prev_dir = os.path.join(storage_dir, "updates", "releases", "1.0.28")
            os.makedirs(cur_dir, exist_ok=True)
            os.makedirs(prev_dir, exist_ok=True)
            for fn in ("index.html", "app.js"):
                with open(os.path.join(cur_dir, fn), "w", encoding="utf-8") as f:
                    f.write("bad")
                with open(os.path.join(prev_dir, fn + ".enc"), "wb") as f:
                    f.write(b"enc")
            desktop_updater._write_json_atomic(
                desktop_updater._active_state_file(storage_dir),
                {
                    "version": "1.0.29",
                    "wwwDir": cur_dir,
                    "previousVersion": "1.0.28",
                    "previousDir": prev_dir,
                    "verified": False,
                    "unverifiedBoots": 2,
                },
            )
            res_www = desktop_updater.resolve_active_www_dir(builtin_www, storage_dir)
            self.assertEqual(os.path.abspath(res_www["wwwDir"]), os.path.abspath(prev_dir))
            self.assertEqual(res_www["activeVersion"], "1.0.28")
            self.assertTrue(res_www.get("rolledBack"))

            # 6) 局域网/回环 URL 代理绕过判断 & cancel() 关闭在途 socket
            self.assertTrue(desktop_updater._is_lan_or_loopback_url("http://127.0.0.1:8080/u"))
            self.assertTrue(desktop_updater._is_lan_or_loopback_url("http://192.168.1.55:9000/update.json"))
            self.assertFalse(desktop_updater._is_lan_or_loopback_url("https://example.com/update.json"))

            mgr = desktop_updater.DesktopUpdateManager(builtin_www, storage_dir)
            closed_flag = {"resp": False}

            class _DummyResp:
                def close(self):
                    closed_flag["resp"] = True

            mgr._active_resp = _DummyResp()
            mgr.cancel()
            self.assertTrue(mgr._cancel_event.is_set())
            self.assertTrue(closed_flag["resp"])
        finally:
            safe_rmtree(tmp)


class TestDesktopAppSecurityFixes(unittest.TestCase):
    def test_http_redirects_to_loopback_and_metadata_blocked(self):
        """验证 lan_http_request 与 cloud_sync_http_request 拦截 302 重定向到本机与云元数据地址"""
        class _RedirectHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def do_GET(self):
                self._send_redir()

            def do_POST(self):
                cl = int(self.headers.get("Content-Length", "0") or 0)
                if cl > 0:
                    self.rfile.read(cl)
                self._send_redir()

            def _send_redir(self):
                target = "http://127.0.0.1:28791/__api/ping" if "loop" in self.path else "http://169.254.169.254/latest/meta-data/"
                self.send_response(302)
                self.send_header("Location", target)
                self.end_headers()

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _RedirectHandler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            port = srv.server_address[1]
            api = desktop_app.DesktopNativeApi()

            res_lan = api.lan_http_request("GET", f"http://127.0.0.1:{port}/loop")
            self.assertFalse(res_lan.get("ok"))

            # 让初始 URL 放行至本地 302 测试服务，再由真实 _is_allowed_cloud_sync_url 拦截 169.254.169.254 跳转目标
            orig_check = desktop_app._is_allowed_cloud_sync_url

            def selective_check(u):
                if f"127.0.0.1:{port}/meta" in str(u):
                    return True, "", {}
                return orig_check(u)

            with mock.patch.object(desktop_app, "_is_allowed_cloud_sync_url", side_effect=selective_check):
                res_meta = api.cloud_sync_http_request("POST", f"http://127.0.0.1:{port}/meta", body_text="{}")
                self.assertFalse(res_meta.get("ok"))
                self.assertIn("redirect_not_allowed", res_meta.get("error", ""))
        finally:
            srv.shutdown()
            srv.server_close()

    def test_lan_sync_slow_bad_pin_post_does_not_block_ping(self):
        """验证 _LanSyncManager 在慢速 POST（错误 PIN）阻塞读取时，并发 /ping 仍能立即响应 200"""
        mgr = desktop_app._LanSyncManager()
        info = mgr.start(json.dumps({"banks": {}}))
        self.assertTrue(info.get("ok"))
        try:
            port = info["port"]
            pin = info["pin"]
            # 打开一个慢速不完整 POST（声明 100 字节但只发请求头，且带错 PIN）
            slow_sock = socket.create_connection(("127.0.0.1", port), timeout=5)
            slow_sock.sendall(
                f"POST /quizshell-sync/ask HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                f"Content-Length: 100\r\n\r\n".encode("ascii")
            )
            try:
                t0 = time.monotonic()
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/quizshell-sync/ping", timeout=2.0) as resp:
                    elapsed = time.monotonic() - t0
                    self.assertEqual(resp.status, 200)
                    body = json.loads(resp.read().decode("utf-8"))
                    self.assertTrue(body.get("ok"))
                    self.assertLess(elapsed, 1.5, "慢速异常请求不得长时间持有 mgr.lock 拖死并发 /quizshell-sync/ping")
            finally:
                try:
                    slow_sock.close()
                except Exception:
                    pass
        finally:
            mgr.stop()


class TestLanBankServerFixes(unittest.TestCase):
    def _post_raw(self, url, body_bytes, headers=None):
        req = urllib.request.Request(url, data=body_bytes, headers=headers or {}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, dict(resp.headers), resp.read()
        except urllib.error.HTTPError as e:
            body = e.read()
            hdrs = dict(e.headers)
            code = e.code
            e.close()
            return code, hdrs, body

    def _get_raw(self, url, headers=None):
        req = urllib.request.Request(url, headers=headers or {}, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, dict(resp.headers), resp.read()
        except urllib.error.HTTPError as e:
            body = e.read()
            hdrs = dict(e.headers)
            code = e.code
            e.close()
            return code, hdrs, body

    def test_upload_bomb_csrf_permissions_and_sse_shutdown(self):
        """验证 gzip 炸弹/截断体、管理接口 CSRF 拦截、权限开关、自定义 release_root 及 SSE 退出"""
        tmp = make_d_tempdir("qs_audit_srv_")
        srv = None
        try:
            bank_dir = os.path.join(tmp, "banks")
            rel_dir = os.path.join(tmp, "releases")
            os.makedirs(bank_dir, exist_ok=True)
            os.makedirs(rel_dir, exist_ok=True)
            with open(os.path.join(bank_dir, "manifest.json"), "w", encoding="utf-8") as f:
                json.dump([{"name": "demo", "file": "demo.bank"}], f)

            state = lan_bank_server.LanPushState()
            srv = lan_bank_server.LanPushServer(
                port=0,
                push_state=state,
                bank_root=bank_dir,
                release_root=rel_dir,
                enable_udp=False,
            )
            srv.start()
            base = f"http://127.0.0.1:{srv.port}"

            # 1) gzip 炸弹（解压后超过 64MB）摘要提取安全熔断不 OOM
            bomb_raw = b"0" * (65 * 1024 * 1024)
            bomb_gz = gzip.compress(bomb_raw, compresslevel=9)
            self.assertLess(len(bomb_gz), 500 * 1024)
            st_bomb, _, body_bomb = self._post_raw(
                f"{base}/api/sync/upload?name=bomb.json.gz",
                bomb_gz,
                headers={"Content-Type": "application/gzip"},
            )
            self.assertEqual(st_bomb, 200)
            bomb_json = json.loads(body_bomb.decode("utf-8"))
            self.assertEqual((bomb_json.get("item") or {}).get("summary"), "压缩包体积超限")

            # 2) Content-Length 声明 100 字节但提前断开（截断请求体）必须返回 400
            sock = socket.create_connection(("127.0.0.1", srv.port), timeout=5)
            try:
                sock.sendall(
                    f"POST /api/sync/upload?name=trunc.json HTTP/1.1\r\n"
                    f"Host: 127.0.0.1:{srv.port}\r\nContent-Length: 100\r\n\r\n{{\"a\":".encode("utf-8")
                )
                sock.shutdown(socket.SHUT_WR)
                raw_resp = b""
                while True:
                    chunk = sock.recv(4096)
                    if not chunk:
                        break
                    raw_resp += chunk
                self.assertTrue(
                    b"400" in raw_resp or b"408" in raw_resp,
                    f"截断上传不得返回 200 成功：{raw_resp[:120]!r}",
                )
            finally:
                sock.close()

            # 3) /api/update/config 与 /api/update/push 拦截跨站 Origin & Sec-Fetch-Site
            st_cfg, hdr_cfg, _ = self._post_raw(
                f"{base}/api/update/config",
                b"{}",
                headers={"Content-Type": "application/json", "Origin": "https://evil.example"},
            )
            self.assertEqual(st_cfg, 403)
            self.assertNotEqual(hdr_cfg.get("Access-Control-Allow-Origin"), "*")

            st_push, hdr_push, _ = self._post_raw(
                f"{base}/api/update/push",
                b'{"message":"x"}',
                headers={"Content-Type": "application/json", "Sec-Fetch-Site": "cross-site"},
            )
            self.assertEqual(st_push, 403)
            self.assertNotEqual(hdr_push.get("Access-Control-Allow-Origin"), "*")

            # 4) /update 页面脚本使用 textContent（无 innerHTML 拼接 SSE 数据）
            st_upd, _, body_upd = self._get_raw(f"{base}/update")
            self.assertEqual(st_upd, 200)
            html_upd = body_upd.decode("utf-8")
            self.assertIn("textContent", html_upd)
            self.assertNotIn(".innerHTML = '推送时间", html_upd)

            # 5) 权限开关：关闭 enableSync 拦截 DELETE，关闭 enableBanks 拦截 /manifest.json
            srv.update_config(enable_sync=False, enable_banks=False)
            req_del = urllib.request.Request(f"{base}/api/sync/item/12345_abcd", method="DELETE")
            with self.assertRaises(urllib.error.HTTPError) as ctx_del:
                with urllib.request.urlopen(req_del, timeout=5):
                    pass
            self.assertEqual(ctx_del.exception.code, 403)
            ctx_del.exception.close()

            st_man, _, _ = self._get_raw(f"{base}/manifest.json")
            self.assertEqual(st_man, 403)

            # 6) release_root 透传到 update_config / trigger_push（写入测试包供 scan 读取）
            custom_rel = os.path.join(tmp, "custom_releases")
            os.makedirs(custom_rel, exist_ok=True)
            with open(os.path.join(custom_rel, "update.json"), "w", encoding="utf-8") as f:
                json.dump({"version": "1.0.99", "platforms": {}}, f)
            snap = state.trigger_push(message="custom root test", release_root=custom_rel)
            self.assertEqual(snap.get("version"), "1.0.99")

            # 7) 活跃 /api/update/stream SSE 客户端存在时，srv.stop() 能迅速中断退出不阻塞
            sse_sock = socket.create_connection(("127.0.0.1", srv.port), timeout=5)
            sse_sock.sendall(
                f"GET /api/update/stream?platform=windows&version=1.0.20 HTTP/1.1\r\n"
                f"Host: 127.0.0.1:{srv.port}\r\n\r\n".encode("ascii")
            )
            sse_sock.recv(1024)
            t_stop = time.monotonic()
            srv.stop()
            srv = None
            sse_sock.close()
            self.assertLess(time.monotonic() - t_stop, 3.0)
        finally:
            if srv is not None:
                try:
                    srv.stop()
                except Exception:
                    pass
            safe_rmtree(tmp)


class TestSherpaAndInstallerFixes(unittest.TestCase):
    def test_sherpa_rejects_tiny_onnx_and_installer_escapes_and_cleanup(self):
        """验证 Sherpa 拒绝 2KB 残缺模型、卸载脚本转义 % 及安装回滚清理空备份目录"""
        tmp = make_d_tempdir("qs_audit_inst_")
        try:
            # 1) SherpaDesktopManager 拒绝 2KB 小于 1MB 的残缺 model.onnx
            mgr = sherpa_desktop.SherpaDesktopManager(base_dir=tmp, storage_dir=tmp)
            voice_id = sherpa_desktop.VOICES[0]["id"]

            def fake_urlopen(req, timeout=30, context=None):
                url = req.full_url if hasattr(req, "full_url") else str(req)
                raw = b"small-onnx" * 100 if "onnx" in url else b"token 0\n"
                resp = io.BytesIO(raw)
                resp.status = 200
                resp.headers = {"Content-Length": str(len(raw))}
                resp.close = lambda: None
                return resp

            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                res = mgr.download_voice(voice_id)
                self.assertFalse(res)
                self.assertFalse(os.path.isfile(os.path.join(mgr.voices_dir, voice_id, "model.onnx")))

            # 2) build_uninstall_bat_content 转义 % -> %%
            bat = installer.build_uninstall_bat_content(
                r"D:\Program%OS%\Quiz&Shell",
                r"D:\User%TEMP%\Desktop\QuizShell.lnk",
                r"D:\Menu%APPDATA%\QuizShell",
            )
            self.assertIn("%%OS%%", bat)
            self.assertIn("%%TEMP%%", bat)
            self.assertIn("%%APPDATA%%", bat)
            self.assertNotIn("%OS%", bat.replace("%%OS%%", ""))

            # 3) deploy_payload_atomically 部署失败回滚后不得遗留空 _qs_backup_* 目录
            bundle_dir = os.path.join(tmp, "bundle")
            target_dir = os.path.join(tmp, "target")
            os.makedirs(bundle_dir, exist_ok=True)
            os.makedirs(target_dir, exist_ok=True)
            with open(os.path.join(bundle_dir, "QuizShell.exe"), "wb") as f:
                f.write(b"MZ_NEW")
            with open(os.path.join(target_dir, "QuizShell.exe"), "wb") as f:
                f.write(b"MZ_OLD")

            real_move = shutil.move

            def fail_on_stage_move(src, dst):
                if "_qs_stage_" in str(src) or "_qs_staging_" in str(src):
                    raise OSError("simulated atomic move failure")
                return real_move(src, dst)

            with mock.patch("shutil.move", side_effect=fail_on_stage_move):
                with self.assertRaises(OSError):
                    installer.deploy_payload_atomically(bundle_dir, target_dir)

            leftovers = [n for n in os.listdir(target_dir) if n.startswith("_qs_backup_")]
            self.assertEqual(leftovers, [], f"回滚后不得残留空备份目录：{leftovers}")
        finally:
            safe_rmtree(tmp)


class TestAndroidJavaAuditAssertions(unittest.TestCase):
    def test_android_java_security_and_concurrency_fixes(self):
        """验证 Android Ed25519Verifier / MainActivity / SherpaTtsManager 兼容性与并发安全加固"""
        java_dir = os.path.join(ROOT_DIR, "android", "app", "src", "main", "java", "com", "quizshell", "app")

        with open(os.path.join(java_dir, "Ed25519Verifier.java"), "r", encoding="utf-8") as f:
            ed = f.read()
        ed_no_comments = re.sub(r"//.*", "", ed)
        self.assertNotIn("java.util.Base64", ed_no_comments, "不得使用 API 26+ java.util.Base64，确保兼容 Android 7.x")
        self.assertIn("b64CharValue", ed)

        java_parts = []
        for fn in sorted(os.listdir(java_dir)):
            if fn.endswith(".java"):
                with open(os.path.join(java_dir, fn), "r", encoding="utf-8") as f:
                    java_parts.append(f.read())
        main_j = "\n".join(java_parts)
        for sym in (
            "shouldOverrideUrlLoading",
            "isExactQuestionsAssetUrl",
            "seenLowerPaths",
            "MAX_QSUP_MANIFEST_BYTES",
            "lanSyncOpLock",
            "isAllowedLanOrigin",
            "/dev/",
            "/proc/",
            "/sys/",
            "pendingUpdateLock",
            "pendingTtsLock",
        ):
            self.assertIn(sym, main_j, f"Android Java 源码必须包含安全/并发加固符号 {sym}")

        with open(os.path.join(java_dir, "SherpaTtsManager.java"), "r", encoding="utf-8") as f:
            sherpa_j = f.read()
        self.assertIn("stopLoadTicker();", sherpa_j)
        self.assertIn("setDaemon(true)", sherpa_j)
        self.assertIn("model.onnx.part", sherpa_j)
        self.assertIn("tokens.txt.part", sherpa_j)
        self.assertIn("fileLock", sherpa_j)
        self.assertIn("downloadLock", sherpa_j)


if __name__ == "__main__":
    unittest.main()
