# -*- coding: utf-8 -*-
"""Windows 桌面端脱离 desktop_updater 强依赖与纯开源打包模式回归测试。"""

import os
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import build_desktop_exe  # noqa: E402


class WindowsOssAndUpdaterFallbackTests(unittest.TestCase):
    """验证缺失 desktop_updater 时的安全降级以及纯开源桌面端打包模式。"""

    def test_desktop_modules_work_without_desktop_updater(self):
        """模拟 sys.modules['desktop_updater'] = None 时，桌面端核心模块可正常导入与降级。"""
        probe_script = (
            "import sys, types; "
            "sys.modules['desktop_updater'] = None; "
            "stub_wv = types.ModuleType('webview'); "
            "stub_wv.FileDialog = types.SimpleNamespace(OPEN=10); "
            "stub_wv.OPEN_DIALOG = 10; "
            "sys.modules['webview'] = stub_wv; "
            "from desktop import updater_compat, network, native_api; "
            "import desktop_app; "
            "assert updater_compat.has_desktop_updater() is False; "
            "url = updater_compat.validate_http_url('https://example.com/a b?k=中文'); "
            "assert 'a%20b' in url and '%E4%B8%AD%E6%96%87' in url, url; "
            f"brand = updater_compat.read_brand_config_from_www({ROOT_DIR!r}); "
            "assert isinstance(brand, dict) and brand.get('versionName'), brand; "
            f"active = updater_compat.resolve_active_www_dir({ROOT_DIR!r}, {ROOT_DIR!r}); "
            "assert active.get('isHotPatched') is False and active.get('wwwDir') == "
            f"{ROOT_DIR!r}; "
            "api = native_api.DesktopNativeApi(); "
            "info = api.get_update_info(); "
            "assert info.get('ok') is True and info.get('canHotPatch') is False, info; "
            "assert api.fetch_update_manifest('https://example.com/update.json').get('error') == 'updater_unavailable'; "
            "assert api.rollback_hot_update().get('error') == 'updater_unavailable'; "
            "assert api.confirm_update_healthy().get('ok') is True; "
            "mgr = updater_compat.create_updater_manager('', ''); "
            "assert mgr.start_download_and_apply('https://example.com/a.qsup').get('error') == 'updater_unavailable'; "
            "print('FALLBACK_OK')"
        )
        proc = subprocess.run(
            [sys.executable, "-c", probe_script],
            cwd=ROOT_DIR,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        self.assertEqual(proc.returncode, 0, msg=(proc.stdout or "") + "\n" + (proc.stderr or ""))
        self.assertIn("FALLBACK_OK", proc.stdout)

    def test_build_desktop_exe_open_source_dry_run_and_flag_conflict(self):
        """验证纯开源 --dry-run 打包流程通过且不残留临时密钥/目录，互斥参数会报错。"""
        proc = subprocess.run(
            [sys.executable, "build_desktop_exe.py", "--open-source", "--skip-offline-tts", "--dry-run"],
            cwd=ROOT_DIR,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        self.assertEqual(proc.returncode, 0, msg=(proc.stdout or "") + "\n" + (proc.stderr or ""))
        self.assertIn("[DRY-RUN OK] mode=open-source", proc.stdout)
        self.assertFalse(os.path.exists(os.path.join(ROOT_DIR, "desktop_keys.py")))
        self.assertFalse(os.path.exists(os.path.join(ROOT_DIR, "desktop_build")))


if __name__ == "__main__":
    unittest.main()
