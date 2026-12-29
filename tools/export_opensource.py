# -*- coding: utf-8 -*-
"""
刷题壳（QuizShell）· 一键导出纯净开源版与自检流水线
====================================================

功能说明：
  1. 保留主仓全部完整版能力不动，将纯净的免激活开源源码树导出到指定目录（默认位于 D 盘
     `build_temp/opensource/quizshell-<versionName>`），可选同步生成 `.zip` 归档包。
  2. 自动剥离所有签名密钥、发码台账、商业激活服务端、VMP 加固/加密工具、内置商业题库与
     陈旧 `.enc` 加密产物，并对导出副本中的 `brand.config.json` 与 `package.json` 进行脱敏。
  3. 内置完整自检门禁：敏感文件扫描、合包一致性、版本一致性、网页资源清单、Android 配置与
     Java 冒烟编译、桌面端 Python 语法与本地导入完整性，以及可选的全量开源测试执行。

用法：
  python tools/export_opensource.py
  python tools/export_opensource.py --zip --run-tests
  python tools/export_opensource.py --output D:\\quizshell\\build_temp\\oss_check
  python tools/export_opensource.py --with-native-tts-bins --no-verify
"""

import argparse
import ast
import fnmatch
import json
import os
import py_compile
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# 严禁导出的顶级目录
EXCLUDED_TOP_DIRS = {
    ".git",
    ".zcode",
    "__pycache__",
    "admin",
    "build",
    "build_temp",
    "converted",
    "desktop_build",
    "dist",
    "logs",
    "node_modules",
    "raw_data",
    "release",
    "work",
    "打包与推送",
    "苹果",
    "题库包",
    "题库备份",
}

# 严禁导出的顶级文件（商业/密钥/历史内置题库/旧打包入口）
EXCLUDED_TOP_FILES = {
    "【双击打开】激活码生成器.bat",
    "启动题库服务器.bat",
    "激活码生成器.html",
    "builtin_bank.js",
    "builtin_banks_extra.js",
    "desktop_keys.py",
    "manifest.json",  # 主仓商业题库分发清单（含具体科目 .bank 路径）
    "release.keystore.properties",
    "debug.keystore",
    "walkthrough.md",
}

# 严禁导出的 tools/ 下文件（商业激活、加密加固、发码、题库转换及商业工作台）
EXCLUDED_TOOLS_FILES = {
    "activation_offline.js",
    "activation_server.js",
    "vmp_shield.js",
    "encrypt_www.js",
    "encrypt_bank.py",
    "build_update_pack.py",
    "gen_release_keystore.ps1",
    "build_studio.py",
    "build_studio_config.json",
    "verify_security.js",
    "pack_bank.ps1",
    "lan_push_launcher.py",
    "append_shen_laoshi_bank.py",
    "build_haida_special_edition.py",
    "convert_yizheng.py",
    "perfect_docx_parser.py",
    # 内部题库校订/盘点/预览辅助工具（非开源通用构建必需）
    "bank_review.py",
    "compare_banks.py",
    "gen_bank_manifest.js",
    "gen_offline_explanations.js",
    "optimize_dictionary.py",
    "project_inventory.py",
    "verify_all_banks.py",
    "stage_quizshell_web.py",
    "paper-practice-preview.html",
    "ui_playground.html",
}

# 开源版 docs/ 仅保留面向社区的通用架构文档（排除内部历史规划、审计截图与过程文档）
ALLOWED_OSS_DOCS = {
    "docs/ARCHITECTURE_AND_CSS_REFACTOR_ROADMAP.md",
}

# 强依赖上述已排除商业脚本、内置商业题库或默认未导出离线模型的测试文件
EXCLUDED_COMMERCIAL_TESTS = {
    "commercial_activation.test.js",
    # 依赖闭源 devDependency javascript-obfuscator（验证 VMP 混淆兼容性）
    "p0_p1_worker_and_stream.test.js",
    # 引用 builtin_bank.js / builtin_banks_extra.js
    "bank_directory_jump_regression.test.js",
    "p0_p1_p2_regression_check.js",
    "phase2_features.test.js",
    "phase3_features.test.js",
    "repro_crashes.js",
    "scan_tablet_capsule_overflow.js",
    "user_requirements_20261113.test.js",
    "yesterday_bugs_regression.test.js",
    # 引用 activation_offline.js / activation_server.js / admin/ / vmp_shield.js / encrypt_www.js / encrypt_bank.py
    "deep_audit_fixes_20261120.test.js",
    "deep_bug_verification_20261125.test.js",
    "features_twin_ai_optshuffle.test.js",
    "release_audit_fixes_20261126.test.js",
    "security_hardening_ed25519_vault.test.js",
    "startup_and_resume_nonblocking.test.js",
    "step1_p0_safety_and_persistence.test.js",
    "step4_shell_cloud_activation_sw.test.js",
    "t1_to_t10_and_audit.test.js",
    "ui_v2_cleanup.test.js",
    # 引用 build_update_pack.py / lan_push_launcher.py / build_desktop_exe.py / build_installer_exe.py / models/gaokao_female / pack_bank.ps1
    "phase5_browser.py",
    "phase7_lan.py",
    "phase7_packages.py",
    "practice_upgrade.py",
    "step5_android_and_desktop_bridge.test.js",  # 第 4 个子测试间接调用 test_step5_windows_native_and_installer.py
    "test_android_tts_resources.py",
    "test_lan_push_update.py",
    "test_security_hardening.py",
    "test_step5_windows_native_and_installer.py",
    # 引用本机真实题库包或未导出商业工具
    "distribution_banks.js",
    "diag_banks.py",
}

# 任意深度匹配即禁止导出的文件名模式
FORBIDDEN_FILE_PATTERNS = (
    "*.jks",
    "*.keystore",
    "*.key.json",
    "*.pyc",
    "*.pyo",
    "*.apk",
    "*.exe",
    "*.idsig",
    "*.bank",
    "*.enc",
    "offline_ledger.csv",
    "AssetKeyGen.java",
    "desktop_keys.py",
    "release.keystore.properties",
)

# 任意深度禁止导出的目录名
FORBIDDEN_DIR_NAMES = {
    "__pycache__",
    ".gradle",
    "node_modules",
}

# 开源品牌配置脱敏后不允许出现的私人品牌关键词
FORBIDDEN_BRAND_KEYWORDS = (
    "尘的题库",
    "三管轮",
    "海大",
)


def read_version_meta(root: Path = ROOT) -> dict:
    """读取中央版本元数据 version.json。"""
    meta = json.loads((root / "version.json").read_text(encoding="utf-8"))
    vn = str(meta.get("versionName") or "").strip()
    vc = meta.get("versionCode")
    if not re.fullmatch(r"\d+\.\d+\.\d+", vn) or not isinstance(vc, int) or vc < 1:
        raise ValueError(f"version.json 版本格式非法: {meta!r}")
    return {"versionName": vn, "versionCode": vc}


def matches_any_pattern(name: str, patterns: tuple) -> bool:
    """判断文件名是否命中任一通配符黑名单（不区分大小写）。"""
    lower = name.lower()
    return any(fnmatch.fnmatch(lower, p.lower()) for p in patterns)


def should_exclude_rel(rel_posix: str, is_dir: bool, with_native_tts_bins: bool) -> bool:
    """判定相对路径在开源导出时是否应当排除。"""
    parts = rel_posix.split("/")
    top = parts[0]
    name = parts[-1]

    if is_dir:
        if top in EXCLUDED_TOP_DIRS:
            return True
        if name in FORBIDDEN_DIR_NAMES:
            return True
        if rel_posix == "tools/tenants":
            return True
        if top == "docs":
            # 仅允许进入 docs 根目录以收集 ALLOWED_OSS_DOCS，排除全部子目录
            return rel_posix != "docs"
        # android/app/src/main/assets/www 存放的是打包期临时/加密产物，导出时清空由 build_apk.ps1 重同步
        if rel_posix == "android/app/src/main/assets/www":
            return True
        if not with_native_tts_bins:
            if top == "models":
                return True
            if rel_posix == "android/app/src/main/assets/models":
                return True
            if rel_posix == "android/libs/sherpa-onnx/jni":
                return True
        if rel_posix in ("android/app/build", "android/build"):
            return True
        return False

    if len(parts) == 1 and name in EXCLUDED_TOP_FILES:
        return True
    if matches_any_pattern(name, FORBIDDEN_FILE_PATTERNS):
        return True
    if len(parts) == 2 and parts[0] == "tools":
        if name in EXCLUDED_TOOLS_FILES:
            return True
        if name.endswith(".bat"):
            return True
        if re.fullmatch(r"build_.*_bank.*\.py", name):
            return True
    if len(parts) >= 2 and parts[0] == "tests":
        if parts[1] in EXCLUDED_COMMERCIAL_TESTS:
            return True
    if top == "docs" and rel_posix not in ALLOWED_OSS_DOCS:
        return True
    if not with_native_tts_bins:
        if top == "models":
            return True
        if rel_posix.startswith("android/app/src/main/assets/models/"):
            return True
        if rel_posix.startswith("android/libs/sherpa-onnx/jni/"):
            return True
    if rel_posix.startswith("android/app/src/main/assets/www/"):
        return True
    return False


def copy_clean_tree(src_root: Path, dst_root: Path, with_native_tts_bins: bool) -> int:
    """按白/黑名单规则将纯净源码树复制到目标目录，返回导出文件总数。"""
    if dst_root.exists():
        shutil.rmtree(dst_root)
    dst_root.mkdir(parents=True, exist_ok=True)
    # 预留空的 assets/www 目录，避免部分工具假设目录已存在
    (dst_root / "android" / "app" / "src" / "main" / "assets" / "www").mkdir(parents=True, exist_ok=True)

    copied = 0
    for dirpath, dirnames, filenames in os.walk(src_root):
        rel_dir = Path(dirpath).relative_to(src_root)
        # 原地剪枝，跳过大目录（如 node_modules / 题库包 / .git）
        kept_dirs = []
        for d in sorted(dirnames):
            rel = (rel_dir / d).as_posix() if rel_dir != Path(".") else d
            if not should_exclude_rel(rel, True, with_native_tts_bins):
                kept_dirs.append(d)
        dirnames[:] = kept_dirs

        for fn in sorted(filenames):
            rel = (rel_dir / fn).as_posix() if rel_dir != Path(".") else fn
            if should_exclude_rel(rel, False, with_native_tts_bins):
                continue
            src_file = Path(dirpath) / fn
            dst_file = dst_root / rel
            dst_file.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_file, dst_file)
            copied += 1
    return copied


def public_source(source: str) -> str:
    """按成对的构建标记裁剪私有分支。已导出的源码再次导出时保持不变。"""
    output = []
    private = False
    for line in source.splitlines(keepends=True):
        directive = re.match(r"^(?://|#) @(private-begin|private-end|public)(?: (.*))?$", line.rstrip("\r\n"))
        if not directive:
            if not private:
                output.append(line)
            continue
        action, code = directive.groups()
        if action == "public" and not private and code is not None:
            output.append(code + "\n")
        elif action == "private-begin" and not private:
            private = True
        elif action == "private-end" and private:
            private = False
        else:
            raise ValueError(f"导出标记不匹配: {line.strip()}")
    if private:
        raise ValueError("私有代码段缺少结束标记")
    return "".join(output)


def sanitize_exported_files(dst_root: Path, version_meta: dict) -> None:
    """对导出副本中的品牌配置、package.json 及个别测试路径引用执行无害化脱敏（不动主仓）。"""
    for rel in ("build_apk.ps1", "build_desktop_exe.py", "tools/publish_apk.py", "shell_bootstrap.js",
                "tools/build_apple_package.py", "tools/lan_bank_server.py", "tools/source_manifest.js",
                "tests/test_app_updater_and_setup.py",
                "tests/android_build_and_oss_export.test.js", "tests/test_windows_oss_and_updater_fallback.py"):
        entry = dst_root / rel
        if not entry.exists() and rel.startswith("tests/"):
            continue
        # Windows PowerShell 5.1 依赖 BOM 识别包含中文的脚本。
        encoding = "utf-8-sig" if rel.endswith(".ps1") else "utf-8"
        text = public_source(entry.read_text(encoding=encoding))
        if rel == "build_apk.ps1":
            text = text.replace("尘的题库", "刷题壳").replace("平板激活版 / 平板特别版 / 手机激活版 / 手机普通版", "平板版 / 手机版")
        entry.write_text(text, encoding=encoding)

    project = dst_root / "android/settings.gradle"
    if project.exists():
        project.write_text(project.read_text(encoding="utf-8").replace('"LiantiQuizApp"', '"QuizShell"'), encoding="utf-8")

    # 仅保留设备 ID 的持久化逻辑，兼容旧题库与 WebDAV 设备身份。支持从开源副本再次导出。
    activation = dst_root / "activation.js"
    source = activation.read_text(encoding="utf-8")

    def shared_section(name: str) -> str:
        start, end = f"/*{name}-BEGIN*/", f"/*{name}-END*/"
        if source.count(start) != 1 or source.count(end) != 1:
            raise RuntimeError(f"设备标识共享代码标记异常: {name}")
        i = source.index(start)
        return source[i:source.index(end, i) + len(end)]

    activation.write_text(
        "// Open-source device identity for local imports and WebDAV.\n"
        "window.ShellActivation = (function () {\n  'use strict';\n"
        "  var _ephemeralFallbackUuid = '';\n  "
        + shared_section("SHA256") + "\n  " + shared_section("DEVICE-ID")
        + "\n  return Object.freeze({ getDeviceId, ensureStableDeviceId });\n"
        "})();\n", encoding="utf-8"
    )

    for name in ("desktop_app.py", "installer.py"):
        entry = dst_root / name
        text = entry.read_text(encoding="utf-8").replace("刷题壳 · 激活版", "刷题壳")
        entry.write_text(text, encoding="utf-8")

    for name in ("index.html", "app.webmanifest"):
        entry = dst_root / name
        entry.write_text(entry.read_text(encoding="utf-8").replace("尘的题库", "刷题壳"), encoding="utf-8")

    # 剥离私有生产 Supabase 配置，未配置自建后端时自动隐藏账号同步入口
    sync_events = dst_root / "src" / "app" / "20_20_bind_sync_events.js"
    if sync_events.is_file():
        sync_raw = sync_events.read_text(encoding="utf-8")
        old_supa = (
            "    const base = 'https://qnlsjrunnfabolnlonxb.supabase.co';\n"
            "    const apikey = 'sb_publishable_JW09jBl0V_9Rx3dgwv0_wA_eUoe29Bl';"
        )
        new_supa = (
            "    const base = String(globalThis.__BRAND_CONFIG__?.supabaseUrl || '').trim().replace(/\\/+$/, '');\n"
            "    const apikey = String(globalThis.__BRAND_CONFIG__?.supabasePublishableKey || '').trim();\n"
            "    if (!base || !apikey) {\n"
            "      box.hidden = true;\n"
            "      const hideAccountButtons = () => document.querySelectorAll?.('[data-open-account]')?.forEach?.(el => { el.hidden = true; });\n"
            "      hideAccountButtons();\n"
            "      if (typeof MutationObserver === 'function' && document.body) {\n"
            "        new MutationObserver(hideAccountButtons).observe(document.body, { childList: true, subtree: true });\n"
            "      }\n"
            "      return;\n"
            "    }"
        )
        if old_supa in sync_raw:
            sync_events.write_text(sync_raw.replace(old_supa, new_supa, 1), encoding="utf-8")
            run_step_cmd(["node", "tools/bundle_app.js"], dst_root, "bundle_app.js (after supabase sanitize)")
        elif "globalThis.__BRAND_CONFIG__?.supabaseUrl" not in sync_raw:
            raise RuntimeError("未在 src/app/20_20_bind_sync_events.js 中找到预期的 Supabase 常量以执行脱敏")

    # 1. 脱敏 brand.config.json
    oss_brand = {
        "appName": "刷题壳",
        "appFullTitle": "刷题壳",
        "tabletAppName": "刷题壳平板版",
        "desktopTitle": "刷题壳",
        "versionName": version_meta["versionName"],
        "packageName": "com.quizshell.app",
        "tabletPackageName": "com.quizshell.tablet",
        "tenantId": "",
        "legacyShuiyiPurge": False,
        "backupFilePrefix": "刷题壳-学习记录",
        "cloudManifestUrl": "",
        "updateManifestUrl": "",
        "aiRolePrompt": "通用考试辅导与刷题助教",
        "theme": {
            "primary": "",
            "accent": "",
        },
    }
    (dst_root / "brand.config.json").write_text(
        json.dumps(oss_brand, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    # 2. 清理 package.json 中指向闭源/内部脚本的 scripts 与闭源 devDependencies
    pkg_path = dst_root / "package.json"
    if pkg_path.is_file():
        pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
        scripts = dict(pkg.get("scripts") or {})
        for removed_key in ("vmp", "verify", "test:banks", "inventory", "test:upgrade"):
            scripts.pop(removed_key, None)
        pkg["scripts"] = scripts
        dev_deps = dict(pkg.get("devDependencies") or {})
        dev_deps.pop("javascript-obfuscator", None)
        if dev_deps:
            pkg["devDependencies"] = dev_deps
        else:
            pkg.pop("devDependencies", None)
        pkg["version"] = version_meta["versionName"]
        pkg_path.write_text(json.dumps(pkg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # 2.1 脱敏导出副本中的通用白牌样例配置（置空多租户示例标识）
    sample_brand_path = dst_root / "brands" / "example_general.brand.json"
    if sample_brand_path.is_file():
        sample_brand = json.loads(sample_brand_path.read_text(encoding="utf-8"))
        sample_brand["tenantId"] = ""
        sample_brand["versionName"] = version_meta["versionName"]
        sample_brand_path.write_text(json.dumps(sample_brand, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # 2.2 生成纯净准确的开源版 README.md 与 tools/README.md
    oss_readme = f"""# 刷题壳（QuizShell）开源版 v{version_meta['versionName']}

通用离线刷题 App「壳」：源码与安装包本身不内置任何题目，支持导入 `.bank`、`.zip`、`.json` 题库包，开箱即用、免激活。

## 核心特性

- **多端支持**：Web / PWA、Android（手机与平板）、Windows 原生桌面端（WebView2）。
- **离线刷题引擎**：单选/多选/判断、章节与范围刷题、乱序、背题/沉浸模式、错题本、收藏、笔记与全真模考。
- **记忆与复习**：FSRS-4.5 与 SRS 记忆调度、生词本、学习统计、每日计划与本地备份恢复。
- **跨设备同步**：局域网免流量同步、自建云同步接口与 WebDAV 分片增量同步。
- **可扩展架构**：只改 `src/` 分片源码，通过零依赖脚本合包与校验。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `src/` | 唯一可编辑的前端与样式源码分片（`app/`、`ui_refine/`、`shell_importer/`、`style/`、`ui_refine_style/`、`vocab_plus/`、`ai_ui/`） |
| `app.js`、`ui_refine.js`、`shell_importer.js`、`style.css`、`ui_refine.css`、`vocab_plus.js`、`ai/ai_ui.js` | 合包产物（由 `node tools/bundle_all.js` 生成，请勿手改） |
| `android/`、`build_apk.ps1` | Android 原生壳源码与自动探测 JDK/SDK 的构建脚本 |
| `desktop_app.py`、`desktop/`、`build_desktop_exe.py`、`build_installer_exe.py` | Windows 桌面端源码与免激活开源打包脚本 |
| `tools/` | 通用合包、版本同步、资源校验、代码检索与测试工具 |
| `sample/` | 题库包样例文件 |
| `docs/ARCHITECTURE_AND_CSS_REFACTOR_ROADMAP.md` | 核心架构与样式系统分阶段重构路线图 |

## 开发与校验

```bash
# 校验全部分片合包一致性
node tools/bundle_all.js --check

# 修改 src/ 分片后重新合包
node tools/bundle_all.js

# 校验全端版本与 version.json 一致
node tools/sync_version.js --check

# 校验网页资源清单与 sw.js PRECACHE_ASSETS
python tools/web_assets.py

# 快速定位代码（避免直接全文搜索 dictionary.js 或合包产物）
node tools/search.js --map src/app/
node tools/search.js bindEvents
```

## 开源构建指南

### 1. Android APK

脚本会自动探测 `JAVA_HOME`、`ANDROID_HOME`、`ANDROID_SDK_ROOT` 及常见安装路径，也可显式传入参数：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File build_apk.ps1 -SkipOfflineTts
# 如需指定环境路径：
powershell -NoProfile -ExecutionPolicy Bypass -File build_apk.ps1 -JavaHome "<JDK路径>" -AndroidSdk "<SDK路径>" -SkipOfflineTts
```

> 说明：开源版默认不内置离线 TTS 大体积模型（`.onnx` / `.so`），运行时自动使用系统 TTS。

### 2. Windows 桌面端

```bash
# 直接运行桌面端源码（需要安装 pywebview）
python desktop_app.py

# 打包纯开源免激活 Windows 程序
python build_desktop_exe.py --open-source --skip-offline-tts

# 仅验证资产与 .spec 语法（不拉起 PyInstaller）
python build_desktop_exe.py --open-source --skip-offline-tts --dry-run
```

### 3. Apple iOS 免激活 PWA / 单页版

```bash
python tools/build_apple_package.py --open-source
```

## 自动化测试

```bash
# 运行开源版 JS 回归测试套件
node tools/run_all_tests.js --quiet

# 运行开源版 Python 回归测试套件
node tools/run_py_tests.js
```

## 后续演进

关于 `QuizApp` 核心类解耦与双层 CSS 收敛的分阶段实施计划，请参阅 [ARCHITECTURE_AND_CSS_REFACTOR_ROADMAP.md](docs/ARCHITECTURE_AND_CSS_REFACTOR_ROADMAP.md)。
"""
    (dst_root / "README.md").write_text(oss_readme, encoding="utf-8")

    oss_tools_readme = """# QuizShell 开源版工具目录 (`tools/`)

本目录仅保留开源版构建、校验、检索与测试所需的通用工具脚本：

## 构建与校验
- `bundle_all.js` / `bundle_app.js` / `bundle_ui_refine.js` / `bundle_parts.js` / `bundle_targets.json`：`src/` 分片合包器与字节级一致性校验（`--check`）
- `sync_version.js`：以根目录 `version.json` 为单一版本源的校验与同步工具
- `web_assets.py`：核对 `index.html` 与 `sw.js` 离线资源清单
- `source_manifest.js`：生成源码基线 SHA-256 指纹清单
- `build_apple_package.py`：构建免激活 iOS 单页 HTML 与 PWA ZIP（支持 `--open-source`）
- `prepare_android_tts.py` / `publish_apk.py`：Android 可选离线 TTS 资源打包校验与中文名 APK 发布辅助
- `lan_bank_server.py`：本地局域网题库与同步调试服务
- `export_opensource.py`：纯净开源版导出与自检流水线

## 代码检索与静态检查
- `search.js`：分片功能索引（`--map`）、源码检索与方法大纲（`--outline`）
- `audit_css_debt.js`：CSS 债务只读静态审计器（双层体量、跨分片重复选择器、`!important` 热点、候选未引用类名）
- `check_css_balance.js`：CSS 大括号配对平衡检查
- `check_design_rules.js`：设计令牌与视觉规范静态检查

## 自动化测试入口
- `run_all_tests.js`：批量运行 `tests/*.test.js` 回归测试（支持 `--quiet` 与 `--filter`）
- `run_py_tests.js`：批量运行 `tests/test_*.py` 回归测试
"""
    (dst_root / "tools" / "README.md").write_text(oss_tools_readme, encoding="utf-8")

    # 3. 兼容开源包不含 tools/build_studio_config.json 时的版本一致性测试副本
    ver_test = dst_root / "tests" / "version_consistency.test.js"
    if ver_test.is_file():
        text = ver_test.read_text(encoding="utf-8")
        old_target = "'tools/build_studio_config.json', "
        if old_target in text:
            ver_test.write_text(text.replace(old_target, ""), encoding="utf-8")

    # 4. 确保 android/app/src/main/java 不存在误留的 AssetKeyGen.java
    key_gen = dst_root / "android" / "app" / "src" / "main" / "java" / "com" / "quizshell" / "app" / "AssetKeyGen.java"
    if key_gen.exists():
        key_gen.unlink()


def probe_javac_and_android_jar() -> tuple:
    """探测本机可用的 javac.exe 与 android.jar（仅用于可选 Java 冒烟编译自检）。"""
    javac = None
    java_home = os.environ.get("JAVA_HOME", "")
    if java_home:
        cand = Path(java_home) / "bin" / "javac.exe"
        if cand.is_file():
            javac = str(cand)
    if not javac:
        found = shutil.which("javac")
        if found:
            javac = found
    if not javac:
        for pat in (
            Path("D:/AndroidEnv/jdk-17.0.2/bin/javac.exe"),
            Path("C:/Program Files/Android/Android Studio/jbr/bin/javac.exe"),
        ):
            if pat.is_file():
                javac = str(pat)
                break

    android_jar = None
    sdk_candidates = [
        os.environ.get("ANDROID_HOME", ""),
        os.environ.get("ANDROID_SDK_ROOT", ""),
        r"D:\AndroidEnv\sdk",
        os.path.join(os.environ.get("LOCALAPPDATA", ""), "Android", "Sdk"),
    ]
    for sdk in sdk_candidates:
        if not sdk:
            continue
        jar34 = Path(sdk) / "platforms" / "android-34" / "android.jar"
        if jar34.is_file():
            android_jar = str(jar34)
            break
        pf_dir = Path(sdk) / "platforms"
        if pf_dir.is_dir():
            jars = sorted(pf_dir.glob("android-*/android.jar"), reverse=True)
            if jars:
                android_jar = str(jars[0])
                break
    return javac, android_jar


def run_step_cmd(cmd: list, cwd: Path, label: str) -> None:
    """执行自检子命令并在失败时抛出包含输出摘要的异常。"""
    proc = subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        detail = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()[-1800:]
        raise RuntimeError(f"自检失败 [{label}] (exit={proc.returncode}):\n{detail}")


def check_desktop_local_imports(export_dir: Path) -> int:
    """静态检查桌面端 Python 文件的语法及所有本地模块导入是否存在。"""
    py_files = [
        export_dir / "desktop_app.py",
        export_dir / "desktop_updater.py",
        export_dir / "desktop_security.py",
        export_dir / "desktop_bank_download.py",
        export_dir / "sherpa_desktop.py",
        export_dir / "installer.py",
        export_dir / "build_desktop_exe.py",
        export_dir / "build_installer_exe.py",
    ]
    desktop_pkg = export_dir / "desktop"
    if desktop_pkg.is_dir():
        py_files.extend(sorted(desktop_pkg.glob("*.py")))

    local_tops = {
        "desktop",
        "desktop_app",
        "desktop_updater",
        "desktop_security",
        "desktop_bank_download",
        "sherpa_desktop",
        "installer",
    }

    checked = 0
    for pf in py_files:
        if not pf.is_file():
            raise RuntimeError(f"导出目录缺少关键桌面端源码: {pf.relative_to(export_dir).as_posix()}")
        py_compile.compile(str(pf), doraise=True)
        tree = ast.parse(pf.read_text(encoding="utf-8"), filename=str(pf))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    top = alias.name.split(".")[0]
                    if top in local_tops:
                        target_mod = export_dir / (alias.name.replace(".", "/") + ".py")
                        target_pkg = export_dir / alias.name.replace(".", "/") / "__init__.py"
                        if not (target_mod.is_file() or target_pkg.is_file()):
                            raise RuntimeError(f"{pf.name} 导入了缺失的本地模块: {alias.name}")
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                top = node.module.split(".")[0]
                if top in local_tops:
                    target_mod = export_dir / (node.module.replace(".", "/") + ".py")
                    target_pkg = export_dir / node.module.replace(".", "/") / "__init__.py"
                    if not (target_mod.is_file() or target_pkg.is_file()):
                        raise RuntimeError(f"{pf.name} 导入了缺失的本地模块: {node.module}")
        checked += 1
    return checked


def verify_export(export_dir: Path, run_tests: bool = False) -> dict:
    """对导出目录执行全套开源合规与可构建性自检门禁。"""
    results = {}

    # 1. 敏感文件与禁出产物扫描
    bad_files = []
    for dirpath, dirnames, filenames in os.walk(export_dir):
        for fn in filenames:
            if matches_any_pattern(fn, FORBIDDEN_FILE_PATTERNS):
                bad_files.append((Path(dirpath) / fn).relative_to(export_dir).as_posix())
        for dn in dirnames:
            if dn in ("tenants", "node_modules", "__pycache__"):
                bad_files.append((Path(dirpath) / dn).relative_to(export_dir).as_posix() + "/")
    if bad_files:
        raise RuntimeError(f"导出目录检测到禁出敏感/临时文件: {bad_files[:20]}")

    for forbidden_rel in (
        "builtin_bank.js",
        "builtin_banks_extra.js",
        "manifest.json",
        "tools/compare_banks.py",
        "tools/project_inventory.py",
        "tools/gen_bank_manifest.js",
        "tools/stage_quizshell_web.py",
    ):
        if (export_dir / forbidden_rel).exists():
            raise RuntimeError(f"导出目录仍包含应排除文件: {forbidden_rel}")

    for rel_supa in ("src/app/20_20_bind_sync_events.js", "app.js"):
        supa_path = export_dir / rel_supa
        if supa_path.is_file():
            supa_text = supa_path.read_text(encoding="utf-8")
            for secret_tok in ("qnlsjrunnfabolnlonxb", "sb_publishable_"):
                if secret_tok in supa_text:
                    raise RuntimeError(f"导出文件 {rel_supa} 残留私有 Supabase 配置: {secret_tok}")

    for rel in ("build_apk.ps1", "build_desktop_exe.py", "tools/build_apple_package.py",
                "tools/publish_apk.py", "shell_bootstrap.js", "tools/lan_bank_server.py"):
        script = (export_dir / rel).read_text(encoding="utf-8-sig")
        for token in ("@private-", "@public ", "activation_offline.js", "build_update_pack.py",
                      "encrypt_www.js", "vmp_shield.js", "BUILTIN_BANK", "ShellActivation.gate(",
                      "OFFLINE_PUBKEY_HEX", "app-release-activation", "build_activation_edition"):
            if token in script:
                raise RuntimeError(f"{rel} 残留私有分支: {token}")
    results["public_build_paths"] = "PASS"
    act_text = (export_dir / "activation.js").read_text(encoding="utf-8")
    for legacy in ("ACT_DEFAULT_BASE", "OFFLINE_PUBKEY_HEX", "TENANT_ID", "runGateUI", "deriveBankKeyV4"):
        if legacy in act_text:
            raise RuntimeError(f"开源设备模块仍包含商业逻辑: {legacy}")

    brand_text = (export_dir / "brand.config.json").read_text(encoding="utf-8")
    brand_obj = json.loads(brand_text)
    if brand_obj.get("tenantId") != "":
        raise RuntimeError(f"brand.config.json tenantId 必须为空，实际: {brand_obj.get('tenantId')!r}")
    for kw in FORBIDDEN_BRAND_KEYWORDS:
        if kw in brand_text:
            raise RuntimeError(f"brand.config.json 仍包含未脱敏品牌词: {kw}")
    results["sanitization"] = "PASS"

    # 1.1 开源文档与样例配置纯净度检查
    roadmap_file = export_dir / "docs" / "ARCHITECTURE_AND_CSS_REFACTOR_ROADMAP.md"
    if not roadmap_file.is_file():
        raise RuntimeError("导出目录缺少 docs/ARCHITECTURE_AND_CSS_REFACTOR_ROADMAP.md")
    sample_brand_file = export_dir / "brands" / "example_general.brand.json"
    if sample_brand_file.is_file():
        sb_obj = json.loads(sample_brand_file.read_text(encoding="utf-8"))
        if sb_obj.get("tenantId") != "":
            raise RuntimeError(f"brands/example_general.brand.json tenantId 必须为空，实际: {sb_obj.get('tenantId')!r}")
    forbidden_doc_tokens = FORBIDDEN_BRAND_KEYWORDS + (
        "activation_offline",
        "vmp_shield",
        "encrypt_www",
        "build_update_pack",
    )
    for rel_doc in ("README.md", "tools/README.md", "brand.config.json", "brands/example_general.brand.json"):
        doc_path = export_dir / rel_doc
        if not doc_path.is_file():
            continue
        doc_text = doc_path.read_text(encoding="utf-8")
        for token in forbidden_doc_tokens:
            if token in doc_text:
                raise RuntimeError(f"开源导出文档 {rel_doc} 仍包含商业/历史残留词: {token}")
    results["oss_docs_clean"] = "PASS"

    # 2. 合包一致性
    run_step_cmd(["node", "tools/bundle_all.js", "--check"], export_dir, "bundle_all --check")
    results["bundle_check"] = "PASS"

    # 3. 版本一致性
    run_step_cmd(["node", "tools/sync_version.js", "--check"], export_dir, "sync_version --check")
    results["version_check"] = "PASS"

    # 4. 网页资源清单
    run_step_cmd([sys.executable, "tools/web_assets.py"], export_dir, "web_assets.py")
    results["web_assets"] = "PASS"

    # 4.1 源码基线指纹生成自检（验证导出目录中 source_manifest.js 无缺失商业路径依赖）
    sm_tmp = export_dir / "build_temp" / "oss-source-manifest.json"
    try:
        run_step_cmd(
            ["node", "tools/source_manifest.js", "--out", str(sm_tmp)],
            export_dir,
            "source_manifest.js",
        )
    finally:
        bt_dir = export_dir / "build_temp"
        if bt_dir.exists():
            shutil.rmtree(bt_dir, ignore_errors=True)
    results["source_manifest"] = "PASS"

    # 5. Android 构建配置一致性 + PowerShell AST + 可选 javac 冒烟编译
    gradle_text = (export_dir / "android" / "app" / "build.gradle").read_text(encoding="utf-8")
    manifest_text = (export_dir / "android" / "app" / "src" / "main" / "AndroidManifest.xml").read_text(encoding="utf-8")
    m_gradle = re.search(r"\bminSdk\s+(\d+)", gradle_text)
    m_manifest = re.search(r'android:minSdkVersion="(\d+)"', manifest_text)
    if not m_gradle or not m_manifest or m_gradle.group(1) != m_manifest.group(1):
        raise RuntimeError(
            f"Android minSdk 配置不一致: build.gradle={m_gradle.group(1) if m_gradle else None}, "
            f"AndroidManifest.xml={m_manifest.group(1) if m_manifest else None}"
        )

    ps_script = export_dir / "build_apk.ps1"
    ps_ast_cmd = (
        "$tokens = $null; $errors = $null; "
        f"[System.Management.Automation.Language.Parser]::ParseFile('{str(ps_script)}', [ref]$tokens, [ref]$errors) | Out-Null; "
        "if ($errors -and $errors.Count -gt 0) { Write-Error $errors[0].ToString(); exit 1 }"
    )
    run_step_cmd(["powershell", "-NoProfile", "-Command", ps_ast_cmd], export_dir, "build_apk.ps1 AST")

    for req_jar in (
        export_dir / "android" / "libs" / "sherpa-onnx" / "classes.jar",
        export_dir / "android" / "libs" / "sherpa-onnx" / "kotlin-stdlib.jar",
    ):
        if not req_jar.is_file():
            raise RuntimeError(f"导出目录缺少 Android 编译依赖: {req_jar.relative_to(export_dir).as_posix()}")

    javac, android_jar = probe_javac_and_android_jar()
    if javac and android_jar:
        with tempfile.TemporaryDirectory(prefix="qs_oss_javac_") as tmp_dir:
            java_src_dir = export_dir / "android" / "app" / "src" / "main" / "java"
            java_files = [str(p) for p in sorted(java_src_dir.rglob("*.java"))]
            cp = os.pathsep.join([
                android_jar,
                str(export_dir / "android" / "libs" / "sherpa-onnx" / "classes.jar"),
                str(export_dir / "android" / "libs" / "sherpa-onnx" / "kotlin-stdlib.jar"),
            ])
            run_step_cmd([javac, "-encoding", "UTF-8", "-cp", cp, "-d", tmp_dir, *java_files], export_dir, "javac smoke")
        results["android_javac_smoke"] = "PASS"
    else:
        results["android_javac_smoke"] = "SKIPPED (no local JDK/android.jar)"
    results["android_min_sdk"] = m_gradle.group(1)
    results["android_ps1_ast"] = "PASS"

    # 6. 桌面端 Python 语法与本地导入完整性
    desktop_checked = check_desktop_local_imports(export_dir)
    results["desktop_py_modules"] = f"PASS ({desktop_checked} modules)"

    # 6.1 无 desktop_updater 降级运行冒烟测试
    fallback_probe = (
        "import sys, types; "
        "sys.modules['desktop_updater'] = None; "
        "stub_wv = types.ModuleType('webview'); "
        "stub_wv.FileDialog = types.SimpleNamespace(OPEN=10); "
        "stub_wv.OPEN_DIALOG = 10; "
        "sys.modules['webview'] = stub_wv; "
        "from desktop import updater_compat, network, native_api; "
        "import desktop_app; "
        "assert not updater_compat.has_desktop_updater(); "
        "encoded = updater_compat.validate_http_url('https://example.com/a b?q=中文'); "
        "assert 'a%20b' in encoded and '%E4%B8%AD%E6%96%87' in encoded, encoded; "
        f"brand = updater_compat.read_brand_config_from_www({str(export_dir)!r}); "
        "assert isinstance(brand, dict) and brand.get('appName') == '刷题壳', brand; "
        "info = native_api.DesktopNativeApi().get_update_info(); "
        "assert info.get('ok') is True and info.get('canHotPatch') is False, info"
    )
    run_step_cmd([sys.executable, "-c", fallback_probe], export_dir, "desktop_no_updater_fallback")
    results["desktop_no_updater_fallback"] = "PASS"

    # 6.2 Windows 纯开源打包流程 dry-run 冒烟校验
    run_step_cmd(
        [sys.executable, "build_desktop_exe.py", "--open-source", "--skip-offline-tts", "--dry-run"],
        export_dir,
        "windows_oss_build_dryrun",
    )
    if (export_dir / "desktop_keys.py").exists():
        raise RuntimeError("Windows 开源构建 dry-run 不应生成 desktop_keys.py")
    results["windows_oss_build_dryrun"] = "PASS"

    # 7. 可选：在导出目录内执行全量开源 JS 与 Python 回归测试
    if run_tests:
        run_step_cmd(["node", "tools/run_all_tests.js", "--quiet"], export_dir, "run_all_tests.js --quiet")
        results["oss_js_tests"] = "PASS"
        run_step_cmd(["node", "tools/run_py_tests.js"], export_dir, "run_py_tests.js")
        results["oss_py_tests"] = "PASS"
    else:
        results["oss_js_tests"] = "SKIPPED"
        results["oss_py_tests"] = "SKIPPED"

    return results


def build_zip_archive(export_dir: Path, zip_path: Path) -> int:
    """将导出目录打包为 ZIP 归档文件，返回字节大小。"""
    if zip_path.exists():
        zip_path.unlink()
    root_name = export_dir.name
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for dirpath, _dirnames, filenames in os.walk(export_dir):
            for fn in sorted(filenames):
                full = Path(dirpath) / fn
                arc = f"{root_name}/{full.relative_to(export_dir).as_posix()}"
                zf.write(full, arc)
    return zip_path.stat().st_size


def calc_dir_size_bytes(directory: Path) -> int:
    """计算目录内全部文件的总字节数。"""
    total = 0
    for dirpath, _dirnames, filenames in os.walk(directory):
        for fn in filenames:
            total += (Path(dirpath) / fn).stat().st_size
    return total


def main() -> int:
    parser = argparse.ArgumentParser(description="一键导出纯净开源版 QuizShell 并执行自检")
    parser.add_argument("--output", type=Path, default=None, help="导出目录路径（默认 build_temp/opensource/quizshell-<version>）")
    parser.add_argument("--zip", action="store_true", help="同步生成 .zip 归档包")
    parser.add_argument("--with-native-tts-bins", action="store_true", help="一并导出离线 TTS 大体积 .so 与模型文件")
    parser.add_argument("--no-verify", action="store_true", help="跳过导出后自检")
    parser.add_argument("--run-tests", action="store_true", help="自检时额外运行导出目录内的开源 JS 回归测试")
    args = parser.parse_args()

    meta = read_version_meta(ROOT)
    version = meta["versionName"]
    export_dir = (args.output.resolve() if args.output else (ROOT / "build_temp" / "opensource" / f"quizshell-{version}"))

    if export_dir == ROOT or ROOT in export_dir.parents and export_dir == ROOT:
        raise ValueError("导出目录不能指向主仓根目录")

    print(f"==================================================")
    print(f"  导出 QuizShell 纯净开源版 v{version}")
    print(f"  目标目录: {export_dir}")
    print(f"==================================================")

    file_count = copy_clean_tree(ROOT, export_dir, with_native_tts_bins=args.with_native_tts_bins)
    sanitize_exported_files(export_dir, meta)
    total_bytes = calc_dir_size_bytes(export_dir)
    print(f"[1/3] 已导出 {file_count} 个文件（{total_bytes / (1024 * 1024):.2f} MB）")

    verify_results = {}
    if not args.no_verify:
        print("[2/3] 正在执行开源合规与可构建性自检...")
        verify_results = verify_export(export_dir, run_tests=args.run_tests)
        for k, v in verify_results.items():
            print(f"    - {k}: {v}")
    else:
        print("[2/3] 已跳过自检 (--no-verify)")

    zip_path = None
    zip_bytes = 0
    if args.zip:
        zip_path = export_dir.parent / f"{export_dir.name}-opensource.zip"
        zip_bytes = build_zip_archive(export_dir, zip_path)
        print(f"[3/3] 已生成归档包: {zip_path} ({zip_bytes / (1024 * 1024):.2f} MB)")
    else:
        print("[3/3] 未指定 --zip，跳过归档压缩")

    # 若导出在默认父目录下，写入一份摘要报告方便追溯
    if export_dir.parent == ROOT / "build_temp" / "opensource":
        report = {
            "version": version,
            "versionCode": meta["versionCode"],
            "exportedAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "exportDir": str(export_dir),
            "fileCount": file_count,
            "sizeBytes": total_bytes,
            "withNativeTtsBins": bool(args.with_native_tts_bins),
            "zipPath": str(zip_path) if zip_path else None,
            "zipBytes": zip_bytes,
            "checks": verify_results,
        }
        report_path = export_dir.parent / "export_report.json"
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print("SUCCESS: 纯净开源版导出与自检完成")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
