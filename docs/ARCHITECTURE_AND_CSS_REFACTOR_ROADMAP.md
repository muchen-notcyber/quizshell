# 刷题壳（QuizShell）核心架构与样式系统分阶段重构路线图

> 本文档对应审计报告中的 **🟠 4（核心应用耦合程度较高）** 与 **🟠 5（样式系统维护成本较高）**，在保持现有三端功能与回归测试全绿的前提下，提供低风险、可验收、可回滚的渐进式演进方案。

---

## 当前实现

主程序由 76 个分片组成。65 个功能模块通过 `QuizFeatures.define` 注册。每个应用按需创建自己的模块实例，模块方法中的 `this` 指向本模块。插件仍可通过 `QuizApp.prototype` 调用或覆盖原方法。跨模块调用优先进入目标模块，遇到插件覆盖时转到兼容入口。事件与钩子中的 `app` 保持原应用身份。

### 模块依赖与独立测试

分片末尾列出依赖。修改字段或调用其他模块时，同步检查以下声明。

- `inputs` 提供只读字段。限制作用于顶层赋值，数组、Map 和记录对象的内容仍按原业务约定更新。
- `state` 允许模块更新字段。现有题库、练习、模考等资料由 `QuizStateStore` 分域保存。其余字段默认归单个模块所有，跨模块使用时须由一个所属模块在 `published` 中声明。重复发布或跨模块引用未发布的私有字段会在装配时失败。
- `elements` 指明本模块使用的 DOM 引用。界面共享真实文档，替换节点时引用同步更新。完整节点表由 `StatsAndDom` 初始化。
- `services` 与 `statics` 指明依赖的操作及静态成员。浏览器环境、存储和原生桥等平台接口可在独立测试的 VM 中提供。

独立运行只需加载 `07_10_features.js`、目标分片和其依赖的工具函数。下例在独立环境中验证关闭练习重置弹窗的操作。

```js
const panel = QuizFeatures.create('SheetDrawersReset', {
  state: { dom: { resetModal: document.getElementById('reset-modal') } }
});
panel.closeResetModal();
```

运行 `node --test tests/feature_isolation.test.js`。每个模块在单独的 VM 中运行至少一个业务用例，无需创建应用实例。另有跨模块装配、插件覆盖、事件身份、只读字段及节点隔离检查。测试中的模拟依赖仅覆盖所执行的操作，完整交互由 Edge 审计验证。

| 分片 | 职责 | 生命周期 |
| --- | --- | --- |
| `06_10_twin_index.js` | 题干规范化、相似题索引和排序 | 题库对象通过弱引用关联索引，题目数组替换或长度变化后重建。原地修改题目内容后应调用 `clear()`。 |
| `06_20_learning_records.js` | 按需加载题库记录、统计合并、连续打卡 | 日期和记录由调用方提供。跨设备合并保留来源计数。 |
| `06_30_state_store.js` | 管理题库、练习、模考、生词、界面、同步、统计、朗读和检索共 9 组 89 个字段 | 每个应用实例各有一份。旧插件的同名属性通过访问器读写同一份数据。 |
| `07_10_features.js` | 检查重名、按需装配、保留属性描述符 | 每个页面装配一次，测试可指定模块子集。 |
| `07_20_answer_rules.js` | 多选识别、答案归一化和选项集合 | 无 DOM 或实例状态依赖。 |
| `07_30_practice_progress.js` | 范围恢复、缓存读取和位置键 | 调用方提供存储与缓存，旧记录无需改写。 |
| `09_10_facade.js` | 插件入口和启动顺序 | 保留原型、静态成员、事件和钩子。 |
| `08_10_startup.js` | 划分从题库恢复到首次渲染的八个阶段 | 每次创建实例按构造函数顺序运行。 |

备份预览先复制各组顶层状态，再由 `stageTransfer` 深拷贝待写记录。新增可变记录时，需要同时检查预览写入列表和提交路径。独立测试见 `tests/isolated_learning_and_css.test.js`。

### 样式验证

#### 2026-12-29 CSS 正则测试规范化与无损瘦身落地（最新）

以 `build_temp/css-baseline-20261229-v2/src/`（含窄屏大字体顶栏修复）为只读基线：

1. **规范化 18 份历史 CSS 正则测试**：将空白/换行敏感字面断言统一改为等价空白无关正则（并修正 `liquid_glass_style.test.js` 中 `[^;]*` 跨 `}` 误吞问题为 `[^;}]*`），保留 `§\d+` 章节锚点与全部语义断言不变。全部 21 份 CSS 相关测试（**140/140**）在压缩前后均通过。
2. **保大括号无损压缩落地**：去除非锚点说明注释、安全压缩空白与标点、`#rrggbb` 缩写、`0.x→.x`、非 `calc()` 零值去单位、相邻同选择器安全合并与单块精确重复声明去重（严守 `@layer` 空格、后代伪类 `:is()` 前导空格、`--*` 原值、`url()`/`calc()`/`min()`/`max()`/`clamp()` 及 `micro_motion_craft.test.js` 锁定的 `top: calc(var(--safe-top, 0px) + 12px);` 字面量）。

| 指标 | 本轮改前 | 本轮改后 |
| --- | ---: | ---: |
| 基础层 `style.css` | 287,330 B | 274,017 B |
| 精修层 `ui_refine.css` | 449,231 B | 436,698 B |
| 总字节数 | 736,561 B | 710,715 B |
| 总体积（1 KB = 1024 字节） | 719.3 KB | 694.1 KB |
| `!important` | 148 | 148 |

本轮净减 **25,846 B（25.24 KB）**，距 600 KB 仍差 **96,315 B（94.1 KB）**（按 `npm run audit:css` 复算；剩余体量为有效样式规则，后续需按域合并语义选择器）。**全 6 套 `QUIZSHELL_CSS_BASELINE` 验证通过**：**6 份报告 / 93 次截图 / 39,166 次可见元素记录，差异为 0（`diff: 0`）**。`sw.js` 缓存标记已升级为 `documents-v5-mobile-polish-v3`。

#### 2026-12-27 组件与层叠复核

按两层 CSS 分片原始字节数相加，基础层 277,399 字节，精修层 438,750 字节。保留双入口、分片顺序和原有层序。

| 指标 | 本轮改前 | 本轮改后 |
| --- | ---: | ---: |
| 总字节数 | 736,985 | 716,149 |
| 总体积（1 KB = 1024 字节） | 719.7 KB | 699.4 KB |
| 跨分片重复选择器 | 490 | 464 |
| `!important` | 147 | 147 |

本轮减少 20,836 字节，距 600 KB 还需减少 101,749 字节。按 `npm run audit:css` 复算。未用首屏加载量或传输压缩量替代总量。

- 答题卡、模考设置、生词本、笔记和命令面板共享窗口圆角、描边与阴影，作用域仍由各自的容器限定。选中态、横竖屏布局和尺寸规则独立保留。
- 清理同层或更高优先级规则已覆盖的声明，合并同权重选择器与重复声明。侧栏当前题的两个类名、判题反馈和平台回退仍显式保留。
- 边框色随日夜主题变化时，`--sky-button-edge`、`--sky-lens-edge` 和 `--sky-card-edge` 在各自主题内取值。控件和颜色过渡由 `--control-transition`、`--color-transition` 复用原时长与缓动。

本轮基线为 `build_temp/css-components/src/`。将 `QUIZSHELL_CSS_BASELINE` 设为其上级目录后，常规矩阵写入 `build_temp/visual-audit/baseline.json`。专项 `--routes`、`--toolbar`、`--ice --extended`、`--flows` 和 `--optics` 分别写入带专项名称的报告。重复截图保留每次比对结果。

本轮 JS 89 个文件、Python 83 项、360 组大厅布局、12 次答题往返和核心浏览器专项通过。六份报告共 93 次截图时的样式对照（含重复的组件预览台和工具栏状态），39,071 次可见元素记录中受检属性和几何差异为零。光效专项在提交后 350ms 检查反馈，另行等待 480ms 光波结束并确认临时类清除。浏览器对照不覆盖原生设备。

#### 早期候选类核验

审计器保留属性值，按括号深度拆分选择器列表，并排除关键帧。按同一规则复算，跨分片出现的选择器从 522 个降至 512 个，未找到字面引用的候选类从 82 个降至 20 个。主题、视口和交互状态可以共用选择器，动态生成的类也可能没有字面引用。删除前需核对实际渲染和兼容性测试。

剩余 20 个候选类的核验记录如下。

- 动态拼接的 15 个类包括 AI 笔记的 example、mnemonic、summary，诊断的 high、medium、low，升级状态 err，词卡退出方向 left、right 和 6 种标签色。对应生成位置见 `ai/ai_notes.js`、`ai/ai_diagnosis.js`、`app_updater.js`、`src/app/70_20_vocab_modal_views.js` 和 `src/vocab_plus/`。
- `capsule-layout-ready` 出现在否定条件里，当前底栏依赖这些规则。三个 zen 按钮类参与 Apple 主题的 `:is()` 优先级计算，`zen-vocab-badge` 保留兼容样式。

#### 2026-12-27 两层样式复核

`npm run audit:css` 直接相加两个目录中 CSS 分片的 UTF-8 字节数，沿用 1 KB = 1024 字节。计入注释、空白和换行，不使用传输压缩或首屏子集。此次保留原有两个入口与加载顺序。

| 指标 | 本轮改前 | 本轮改后 |
| --- | ---: | ---: |
| 两层总字节数 | 906,044 | 736,985 |
| 跨分片重复选择器 | 512 | 490 |
| `!important` | 150 | 147 |
| 待人工核对的候选类 | 20 | 20 |

基础层 287,701 字节，精修层 449,284 字节，共减少 169,059 字节（18.66%）。距 600 KB 还差 122,585 字节，距 450 KB 还差 276,185 字节。两个目标均未达到。审计的 JSON 输出在 `budgets` 中同时给出目标字节数和超出量。

清理了同一选择器下被层序或后续声明覆盖的属性，合并相邻相同规则，并压缩了注释和排版。保留分片头、层序、条件回退、动态类和旧版兼容规则。相同父级下的部分同权重简单选择器用 `:is()` 合并，SVG 折射仍逐项限定启用条件。

边框共享 `--stroke`、`--stroke-soft`，快速过渡共享 `--quick`。自定义属性在声明所在元素上解析。新增局部主题覆盖 `--line`、`--line-soft` 时，同一作用域也要重新计算对应边框。更改局部时长或缓动时，同样检查 `--quick`。

本机基线在 `build_temp/css-v5-original/src/`。复核时将 `QUIZSHELL_CSS_BASELINE` 设为含原始 `src/style` 和 `src/ui_refine_style` 的目录，运行 `npm run test:visual`。测试在同一页面上切换两版分片，比对可见元素的位置、布局、文字、颜色、边框、背景图、过渡和动画设置，结果写入 `build_temp/visual-audit/baseline.json`。不设置变量时沿用常规截图检查。

本轮全量回归通过 JS 89 个文件和 Python 83 项。Edge 对照 32 个场景、14,220 次可见元素记录，受检属性与几何差异为零。大厅 360 组布局、12 次进出答题、工具栏、阅卷台、双样式、AI 模拟服务、合包、设计规则、资源和版本均通过。详见本地 [对照结果](../build_temp/css-lab/verified-baseline.json) 和 [体积报告](../build_temp/css-lab/summary.json)。未进行 Android、iOS 真机复测。

### 开源导出

平台构建脚本中成对的 `@private-begin` 和 `@private-end` 注释标识只用于完整发行版的分支。`@public` 行为公开版提供对应的实现。导出器检查标记是否配对，并验证导出的构建入口和启动脚本。公共版继续保留设备身份、已有数据迁移和更新完整性检查。

## 一、重构前的量化基线

| 维度 | 当前状态 | 产物与体量 | 主要风险 |
| --- | --- | --- | --- |
| 核心 JS（`src/app/`） | **66 个源码分片**，通过拼接器合成为单一 `QuizApp` 类 | `app.js` ≈ **1.26 MB**（1,266,301 B） | 所有分片共享 `this` 隐式状态，跨模块修改易产生副作用、定位成本高 |
| 基础样式（`src/style/`） | **20 个 CSS 分片**，涵盖令牌、顶栏、答题、模考、生词、响应式 | `style.css` ≈ **382 KB**（382,130 B） | 历史 V1/V2 规则与壳专属皮肤并存 |
| 精修样式（`src/ui_refine_style/`） | **28 个 CSS 分片**，叠加 V2→V5 多轮视觉精修 | `ui_refine.css` ≈ **541 KB**（541,328 B） | 与 `style.css` 合计 ≈ **923 KB**（902 KiB），存在重复覆写、高特异性补丁与死规则 |
| 既有防线 | `tools/bundle_all.js`、`tools/check_css_balance.js`、`tools/check_design_rules.js`、JS/Python/浏览器回归 | — | 任何重构必须通过全部既有门禁 |

---

## 二、🟠 4 核心应用（`QuizApp`）四阶段渐进解耦方案

### 业务域映射（66 个分片 → 7 大领域）

| 业务域 | 对应分片范围 | 建议目标模块 |
| --- | --- | --- |
| Core State & Persistence | `00_prelude_eventbus.js`、`10_10_*`、`10_20_*`、`10_40_*`、`52_recovery.js` | `core/eventbus.js`、`core/store.js`、`core/persistence.js` |
| Practice Engine | `10_30_*`、`21_swipe.js`、`22_*`、`23_rich_text.js`、`25_*`、`26_*`、`30_10_*`、`30_30_*` | `domains/practice/` |
| Search / Notes / TTS | `40_*`、`41_*`、`42_*`、`44_*`、`45_*` | `domains/search/`、`domains/notes/`、`domains/tts/` |
| Sync & Backup & WebDAV | `50_10_*` ~ `50_60_*`、`51_transfer.js`、`53_*`、`54_*`、`55_10_*` ~ `55_30_*` | `domains/sync/`、`domains/backup/`、`domains/webdav/` |
| Exam & Paper | `60_20_*` ~ `60_50_*`、`61_exam_paper.js` | `domains/exam/` |
| Vocab & SRS / FSRS | `70_10_*` ~ `70_40_*`、`71_*`、`72_*`、`80_fsrs_exam_planner.js` | `domains/vocab/`、`domains/planner/` |
| UI / Overlay / Shortcuts | `20_*`、`24_*`、`27_*`、`29_*`、`30_20_*`、`43_*`、`60_10_*`、`60_15_*`、`60_60_*`、`73_*` ~ `78_*`、`99_*` | `ui/shell/`、`ui/overlays/`、`ui/stats/` |

### 演进阶段

#### Phase 1：抽离无 DOM 纯领域服务（低风险、高收益）
- **目标**：优先将不依赖 `document` / `window` 的纯算法与数据变换函数从 `QuizApp` 方法中抽离为独立纯模块（接收输入对象、返回新对象，不直接读写 `this`）。
- **首批候选**：
  1. 备份合并与清洗逻辑（`50_50_backup_import_merge.js`）
  2. WebDAV 分片差异计算（`55_10_*` / `55_20_*`）
  3. 模考组卷与计分纯逻辑（`60_40_*` / `60_50_*`）
  4. 每日学习计划配额拆分（`72_study_plan.js`）
- **验收门禁**：原 `QuizApp` 方法保留薄委托壳；`node tools/bundle_all.js --check` + 对应领域单元测试全绿。

#### Phase 2：收口状态访问契约
- **目标**：引入显式的 `StateStore` 切片对象（`practiceState`、`bankState`、`syncState`、`examState`、`vocabState`、`uiState`），禁止新增直接挂载在 `QuizApp` 根实例上的临时字段。
- **约束**：通过只读 getter / 明确 setter 方法过渡，避免一次性修改全部 66 个分片中的 `this.*` 访问。
- **验收门禁**：全量 JS 回归（`node tools/run_all_tests.js --quiet`）与核心浏览器审计（`tests/abyss_browser_audit.js`）零回归。

#### Phase 3：视图控制器薄壳化与 `EventBus` 显式契约
- **目标**：固化 `src/app/00_prelude_eventbus.js` 为独立的事件契约层（集中声明 `answer:submitted`、`question:navigated`、`bank:switched` 等事件负载结构），让 `ui_refine/`、AI 助教与统计模块只通过事件与公开 Service API 通信。
- **约束**：保持 `00_prelude_eventbus.js` 可被测试单独载入；每个领域一次只迁一个 PR，便于回滚。
- **验收门禁**：`tests/agent_tooling.test.js`、`tests/abyss_overlay_layer_and_back_order.test.js` 与各交互回归全绿。

#### Phase 4：评估引入轻量 ES Module 打包器（可选长期目标）
- **目标**：在 Phase 1–3 完成且边界清晰后，评估使用 `esbuild` 替代字节拼接器以获得静态依赖图、Tree-shaking 和源码映射。
- **硬性前提**：必须继续输出与 `sw.js` `PRECACHE_ASSETS` 完全兼容的确定性静态资源，且兼容 Android WebView ≥ 103 与 Windows WebView2。

---

## 三、🟠 5 样式系统（923 KB 双层 CSS）四阶段收敛方案

### 问题拆解
1. **双层叠加历史债务**：`style.css`（382 KB）承载基础布局与旧版皮肤，`ui_refine.css`（541 KB）在其后逐轮覆盖了 V2→V5 视觉方案。
2. **选择器重复与特异性膨胀**：同一组件（如选项卡片、顶栏胶囊、底部坞、弹窗）在多个分片中重复定义，后期只能靠更高选择器优先级或 `!important` 覆盖。
3. **死规则与废弃皮肤**：部分被 V3/V4/V5 完全替代的旧版样式块仍留在合包产物中。

### 演进阶段

#### Phase 1：设计令牌与层序门禁固化
- 严格执行 `@layer base, components, layout, refine, utilities;` 层序声明（两份样式表 `010_*.css` 首行均已锁定）。
- 新增或修改日间主题色必须同步 `DESIGN.md`、`tools/check_design_rules.js`、`tests/visual_audit_matrix.js` 与 `sw.js` 缓存版本标记。
- **硬规则**：禁止在 `src/style/` 新增 `!important` 跨层覆盖 `ui_refine_style/`，也禁止在 `src/ui_refine_style/` 中为已废弃旧类打补丁。

#### Phase 2：静态重复覆写与死样式盘点
- 编写只读扫描脚本统计：
  - 跨分片重复出现的完整选择器（按出现次数倒序）；
  - 在 `index.html`、`src/`、`ai/`、`vocab_plus.js`、`recite_plus.js` 中均无引用的孤立类名（人工二次复核动态拼接类名）；
  - `!important` 使用分布热点。
- 优先清理确认无引用的旧版 V1/V2 遗留皮肤块与重复媒体查询。

#### Phase 3：按页面域将稳定精修规则回迁合并
- 按风险从低到高逐批合并：
  1. 独立弹窗/子页（恢复中心、修订中心、图解弹层、快捷键录制）
  2. 题库大厅 / 复习 / 统计视图
  3. 模考与成绩单视图
  4. 主刷题页（顶栏、题干、选项反馈、底部坞）——最后处理，必须全端截图对照
- **注意事项**：增删 `src/ui_refine_style/` 分片后，必须同步核对 `tools/bundle_all.js --check` 以及相关测试中的分片断言。

#### Phase 4：体量与性能收口目标
- **中期目标**：总 CSS 体积从 **923 KB** 压降至 **≤ 600 KB**；
- **长期目标**：合并双层为单一语义化样式入口，总体积压降至 **≤ 450 KB**，显著降低低端手机与 WebView 首屏解析耗时。
- **每次合并必跑门禁**：
  1. `node tools/bundle_all.js --check`
  2. `node tools/check_css_balance.js`
  3. `node tools/check_design_rules.js`
  4. `node tests/visual_audit_matrix.js`（或对应浏览器的日间/夜间/横屏/平板截图复核）

---

## 四、执行原则与回滚策略
- **一次只动一个域**：禁止同时大拆 JS 状态和合并多页 CSS。
- **行为零漂移**：结构性重构 PR 与功能/样式需求严格分离。
- **随时可回滚**：所有中间阶段均通过 `npm run check:all`（`node tools/bundle_all.js --check`）验证，保留单提交原子回滚能力。

---

## 五、已落地进度与实测审计基线

### 🟠 4 Phase 1（前两批已完成）
- 已在零 DOM、零 `this` 依赖的纯领域服务分片 `src/app/05_domain_services.js`（全局只读冻结对象 `QuizDomainServices`）中抽离 4 组服务：
  - `studyPlan`：`validPlanDate`、`computeStudySpeed`、`resolvePlanStage`、`cleanPlanMeta`、`splitQuota`（由 `72_study_plan.js` 薄壳委托）；
  - `backupMerge`：`buildBackupBankRemap`、`mergeSingleAnswerRecord`（由 `50_50_backup_import_merge.js` 薄壳委托）；
  - `examPaper`：`isObjectiveQuestion`、`cleanPaper`（由 `61_exam_paper.js` 薄壳委托）；
  - `fsrsPlanner`：`sanitizeBackupFsrs`、`buildFsrsPlanInput`、`pickStealthExamCandidates`（由 `80_fsrs_exam_planner.js` 薄壳委托）。
- 合包后 `src/app/` 为 **67 个分片**（`app.js` 1,274,506 B），配套零 DOM 独立单测见 `tests/domain_services_and_css_audit.test.js`。

### 🟠 5 Phase 1+2 审计工具与首批死样式清理基线
- 已新增零依赖只读扫描工具 `tools/audit_css_debt.js`（`npm run audit:css` / `node tools/audit_css_debt.js --out build_temp/css-debt-report.json`）。
- 首批死样式清理（2026-12-26）：已移除下线的旧「我的」页遗留的 7 个零引用类名规则（`.abyss-pref-card`、`.abyss-pref-inline-row`、`.abyss-pref-label`、`.abyss-pref-switches`、`.abyss-pref-switch-row`、`.abyss-service-list`、`.abyss-srv-row`），`ui_refine.css` 从 541,328 B（14,653 行）降至 **538,373 B（14,514 行）**。
- 首轮实测基线（2026-12-26 清理后）：
  - 基础层 `src/style/`：20 个分片 / 373.2 KB / 13,369 行；
  - 精修层 `src/ui_refine_style/`：28 个分片 / 525.8 KB / 14,514 行；
  - 合计：**898.9 KB** / **27,883 行** / 唯一选择器 **5,273**（清理前 901.8 KB / 28,022 行 / 5,299）；
  - 跨分片重复选择器（≥ 2 分片）：**617**（最高热点：`.option-item` 14 分片、`.bottom-dock-inner` 11 分片、`.question-title` 11 分片、`.container` 11 分片、`.question-card` 10 分片）；
  - `!important` 总数：**153**（热点：`src/style/150_phone_revamp_recite.css` 22、`src/ui_refine_style/100_theme_stealth_assistant.css` 19、`src/style/120_responsive_tablet_ink.css` 18、`src/style/130_tablet_landscape_layout.css` 18、`src/style/190_sliders_shortcuts_capsules.css` 16）；
  - 候选未引用类名（仅字面量匹配，删除前须人工复核动态拼接）：**83 / 1,889**（清理前 90 / 1,896）。
