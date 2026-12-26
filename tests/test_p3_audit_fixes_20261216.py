# -*- coding: utf-8 -*-
"""2026-12-16 P3-4 Python 端专项回归测试（跨盘符 commonpath ValueError 容错与构建脚本语法检查）。"""

import os
import py_compile
import sys
import unittest
from unittest import mock

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from tools import lan_bank_server


class TestP3AuditFixes(unittest.TestCase):
    """验证 P3-4 跨盘符符号链接容错与构建脚本语法完整性。"""

    def test_p3_4_is_within_dir_handles_cross_drive_value_error(self):
        """P3-4: Windows 跨盘符路径触发 os.path.commonpath ValueError 时返回 False 而不崩溃。"""
        self.assertTrue(lan_bank_server._is_within_dir(r'D:\quizshell\banks', r'D:\quizshell\banks\a.bank'))
        self.assertFalse(lan_bank_server._is_within_dir(r'D:\quizshell\banks', r'D:\quizshell\other\a.bank'))
        with mock.patch('os.path.commonpath', side_effect=ValueError("Paths don't have the same drive")):
            self.assertFalse(lan_bank_server._is_within_dir(r'D:\quizshell\banks', r'C:\Windows\win.ini'))

    def test_p3_4_build_apple_package_compiles_cleanly(self):
        """P3-4: build_apple_package.py 包裹 try...finally 后保持完整语法正确。"""
        script_path = os.path.join(ROOT_DIR, 'tools', 'build_apple_package.py')
        py_compile.compile(script_path, doraise=True)
        with open(script_path, encoding='utf-8') as f:
            src = f.read()
        self.assertIn('finally:\n    shutil.rmtree(STAGE_DIR, ignore_errors=True)', src)


if __name__ == '__main__':
    unittest.main()
