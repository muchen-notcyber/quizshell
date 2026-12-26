# -*- coding: utf-8 -*-
"""QuizShell 桌面端模块化内核子包。

提供跨模块属性动态解析机制，确保拆分后既保持高内聚架构，
又 100% 兼容外部模块或单元测试对 `desktop_app` 全局符号的 monkeypatch。
"""

import sys

_MISSING = object()


def _resolve_app_attr(name, default=_MISSING):
    """优先从已加载的 `desktop_app` 或 `__main__` 入口模块解析最新属性，兼容单测 mock 与 PyInstaller 独立运行。"""
    for mod_name in ('desktop_app', '__main__'):
        mod = sys.modules.get(mod_name)
        if mod is not None and hasattr(mod, name):
            return getattr(mod, name)
    if default is not _MISSING:
        return default
    raise AttributeError(f"desktop_app 与默认上下文均未定义属性: {name}")
