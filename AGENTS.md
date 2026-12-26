# 刷题壳（QuizShell）· Agent 工作须知

目标：用最少的读取、最少的轮次把任务做完。先查索引定位，再只读要改的那一段。

## 1. 只改 src/ 分片

根目录的 `app.js`、`ui_refine.js`、`shell_importer.js`、`style.css`、`ui_refine.css`、`vocab_plus.js` 以及 `ai/ai_ui.js` 是合包产物（分片按文件名顺序逐字节拼接）：**不要读、不要搜、不要改**。

| 产物 | 源码分片 | 改完后 |
| --- | --- | --- |
| `app.js` | `src/app/*.js`：同一个 `QuizApp` 类的方法，跨文件共享 `this` | `npm run build:app` |
| `ui_refine.js` | `src/ui_refine/*.js`：界面精修层 | `npm run build:ui` |
| `shell_importer.js` | `src/shell_importer/*.js`：题库导入器 | `npm run build:parts` |
| `vocab_plus.js` | `src/vocab_plus/*.js`：生词本增强（SRS/视图/管理/自测） | `npm run build:parts` |
| `ai/ai_ui.js` | `src/ai_ui/*.js`：AI 助教界面与交互层 | `npm run build:parts` |
| `style.css`、`ui_refine.css` | `src/style/*.css`、`src/ui_refine_style/*.css` | `npm run build:parts` |

不在 `src/` 的手写源码：`index.html`、其余根目录插件脚本（`ai/` 除 `ai_ui.js` 外、`ink_plus.js`、`recite_plus.js`、`app_updater.js`、`bank_cloud.js` 等）、桌面端 `desktop_app.py` 与 `desktop/`、`installer.py`、安卓 `android/app/src/main/java/`、工具 `tools/`。

## 2. 定位：三条命令，代替全仓库 grep

- `node tools/search.js --map [前缀]`：分片功能索引。接新任务先查，例如 `--map src/app/50_`。
- `node tools/search.js <关键字> [路径前缀]`：搜手写源码。自动跳过合包产物和 `dictionary.js` 这类超长数据行，每行截到 200 字符，末尾列出命中最多的文件。`-i` 忽略大小写，`--tests` 连测试一起搜。
- `node tools/search.js --outline <文件或前缀>`：列出方法名和行号范围，然后用 Read 的 offset/limit 只读那一段。

不要对根目录 `grep -r`：`dictionary.js` 单行 117 万字符，一次命中就能撑爆上下文。每个分片的第 1 行（两份样式表是第 2 行）是头注释，写明它属于哪个产物、负责什么。

## 3. 改动约定

- 新增事件绑定放进对应的 `bind*Events` 子方法（`src/app/20_10_*.js` 到 `20_50_*.js`），不要堆回 `bindEvents()`。
- 新分片按 `NN_KK_主题.js` 命名（两位子编号决定拼接顺序），第 1 行照其他分片写头注释，单个分片控制在 1000 行左右。增删 `src/ui_refine/` 的分片要同步改 `tests/webdav_ios_diagnosis_modular_css.test.js` 里的分片数断言。
- `src/app/00_prelude_eventbus.js` 必须保持完整，测试会单独载入它。
- 分片文件混用 CRLF 和 LF，编辑时保持该文件原有的换行符。
- 改日间主题色时同步 `DESIGN.md` 令牌、`tools/check_design_rules.js`、`tests/visual_audit_matrix.js` 和 `sw.js` 的缓存标记，否则三个门禁一起变红。

## 4. 验证：输出都很短

- `npm run check:all` 合包一致性，`npm run check:version` 版本一致，`npm run check:assets` 网页资源清单。改了分片就必跑 `check:all`。
- `npm test -- --quiet` 全量 JS 回归，约一分半，只输出失败和汇总。只动了个别模块时先单跑：`node --test tests/<文件名>.test.js`。
- `npm run test:py` Python 回归，静默运行，并自动备份、还原真实发码台账。不要直接跑 `python -m unittest`，它会往真实台账里写一条测试码。
- 没改 Python 就不用跑 Python；没改样式就不用跑设计规则检查。

## 5. 不要碰

- `logs/activation/offline_ledger.csv` 是真实发码台账；`题库包/`、`题库备份/`、`raw_data/` 是题库数据；`release/` 是安装包。
- `build_temp/` 是临时目录，可以整个删除。
- 除非明确要求，不提交、不推送、不打包。
