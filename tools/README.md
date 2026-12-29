# QuizShell 开源版工具目录 (`tools/`)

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
