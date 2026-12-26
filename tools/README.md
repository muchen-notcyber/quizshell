# QuizShell 工具脚本目录说明 (`tools/`)

打包工作台、分发、校验与转换工具位于本目录。交付物在 [release/](../release/)，本机核查报告在 `build_temp/phase1/`（`build_temp/` 是临时目录，可随时整个删除，工具会按需重建）。

## 一、核心构建与模块化校验
- `web_assets.py` 核对多端网页清单并检查 APK、苹果 ZIP 和热更新包
- `project_inventory.py` 生成本机文件与引用清单
- `bundle_ui_refine.js` 按文件名顺序合并 `src/ui_refine/*.js`
- `bundle_app.js`：模块化源码 [`src/app/*.js`](../src/app/) 与 [`app.js`](../app.js) 合并器及字节级一致性校验（`--check`）
- `bundle_parts.js` + `bundle_targets.json`：其余合包产物的通用合包器（`src/shell_importer/*.js` → `shell_importer.js`、`src/style/*.css` → `style.css`、`src/ui_refine_style/*.css` → `ui_refine.css`）。产物比全部分片都新且内容不同（疑似手改）时拒绝覆盖，`--force` 才放行；`--target <产物名>` 只处理一个
- `build_studio.py`：桌面端图形化一键多端打包工作台
- `build_apple_package.py`：构建苹果 iOS 离线单文件 HTML 与 PWA 部署包
- `publish_apk.py`：规范化输出移动端/平板端中文命名 APK 至 `release/`
- `gen_release_keystore.ps1`：在 D 盘生成正式 Android Release Keystore（4096-bit RSA）并写入 `release.keystore.properties`

## 二、安全、加密与多租户授权
- `vmp_shield.js`：JS 控制流平坦化与多态 RC4 加壳工具
- `encrypt_www.js`：Android `-Hardened` 资产 AES-128-CBC 加密脚本
- `encrypt_bank.py`：`.bank` 题库加密引擎（支持 QZBK v3 通用加密与 `--v4 --tenant <id>` 多租户派生密钥隔离）
- `activation_offline.js`：离线一机一码激活发码器及多租户密钥管理（`init --tenant` / `derive-key`）
- `activation_server.js`：服务端（激活码管理 + T1 公网云端增量同步 `/api/sync/*` + T5 低门槛 AI 体验网关 `/api/ai/*`）
- `verify_security.js`：加壳产物与 QZBK v3/v4 加密状态全面自检

## 三、AI 与题库处理

- [bank_review.py](bank_review.py) 离线检查修订包、对照两版差异，试验生成只改答案的补丁。参数为 `source`、`--before`、`--report`、`--delta`（仅限已校正答案，输出新的独立 `.json`）。只读源目录，不写回已安装的题库。
- `gen_offline_explanations.js`：离线深度题解批量预生成脚本（支持断点续跑与 `--inject` 写回）
- `gen_bank_manifest.js`：扫描生成在线题库 `manifest.json`（兼容 QZBK v2/v3/v4）
- `convert_yizheng.py` / `pack_bank.ps1` / `lan_bank_server.py` / `optimize_dictionary.py` 等：题库格式转换、局域网分发与词典优化工具

## 四、自动化质检与回归测试
- `run_all_tests.js`：全量执行 [`tests/*.test.js`](../tests/) 自动化测试集，加 `--quiet` 只输出失败与汇总
- `run_py_tests.js`：Python 回归静默入口（`npm run test:py`），只打印摘要，并自动备份、还原真实发码台账
- `search.js`：省 token 的代码检索。`--map [前缀]` 查分片功能索引，`<关键字> [路径前缀]` 搜手写源码并跳过合包产物与超长数据文件，`--outline <文件>` 列出方法名与行号范围
- `check_css_balance.js`：CSS 大括号配对平衡校验
- `check_design_rules.js`：前端视觉设计规范静态检查
