---
name: QuizShell Deep-Sea Abyss Design System
version: 2.2.0
architecture: vanilla-html-css-js-offline-first
targets: [android-webview, windows-pywebview, ios-pwa-singlefile]
tokens:
  fonts:
    sans: '-apple-system, BlinkMacSystemFont, "PingFang SC", "HarmonyOS Sans SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", "Segoe UI", sans-serif'
    num: '"Inter", "SF Pro Display", "Segoe UI Variable Display", "Segoe UI", -apple-system, sans-serif'
  type_scale:
    heading: '1.125rem' # 18px (题干 / 区块主标题)
    body: '0.9375rem'   # 15px (选项 / 解析正文)
    sm: '0.8125rem'     # 13px (元信息 / 辅助读数，正文阅读下限)
    kpi: '1.75rem'      # 28px (仅限门面页 tabular-nums 关键指标)
  spacing_grid: 4px
  spacing: { sp1: 4px, sp2: 8px, sp3: 12px, sp4: 16px, sp5: 20px, sp6: 24px, sp9: 36px }
  radii: { xs: 6px, sm: 9px, md: 12px, lg: 16px, xl: 22px }
  motion:
    ease_out: 'cubic-bezier(0.16, 1, 0.3, 1)'
    ease_io: 'cubic-bezier(0.2, 0.8, 0.2, 1)'
    ease_sheet: 'cubic-bezier(0.32, 0.72, 0, 1)'
    ease_move: 'cubic-bezier(0.77, 0, 0.175, 1)'
    spring_bounce: 'cubic-bezier(0.34, 1.56, 0.64, 1)'
    dur_fast: 120ms
    dur_base: 200ms
    dur_slow: 280ms
    dur_exit_fast: 100ms
    dur_exit_base: 160ms
    dur_exit_slow: 220ms
  icons:
    grid: 24x24
    stroke_width: 1.75
    stroke_linecap: round
    stroke_linejoin: round
  themes:
    light:
      benchmark: 晴空冰蓝液态玻璃 (霜白胶囊 + 冰蓝透镜滑块 + 大圆角白卡)
      # 2026-12-21 晴空冰蓝液态玻璃配色重构，令牌位于 src/style/010_tokens_themes_splash.css
      bg: '#f4f8fd'
      surface: '#ffffff'
      surface_2: '#f0f5fc'
      ink: '#16263f'
      primary: '#2563c7'
      line: '#dce7f6'
      glass_sky: '#cfe5ff'
      key_bg: '#eef4fc'
      key_ink: '#35578a'
      answer_line: '#63a4ff'
      success: '#168052'
      error: '#d93848'
      gold: '#c89432'
    dark:
      benchmark: 深海蓝夜 (冰蓝玻璃高光 + 高对比度)
      bg: '#0b1322'
      surface: '#121d33'
      surface_2: '#182640'
      ink: '#eef4fc'
      primary: '#4f94f9'
      answer_line: '#4f94f9'
      success: '#3dd598'
      error: '#f86168'
      gold: '#dfa947'
---

# QuizShell · 深海 Abyss (Design V2.2) 设计契约

> 本文档是 QuizShell（刷题壳）全端 UI 的单一设计事实源。任何修改 `index.html`、`style.css`、`ui_refine.css`、`src/app/*.js`、`src/ui_refine/*.js` 或 `ai/ai_ui.js` 的开发与 AI 代理，动手前必须先遵守本契约。

---

## 1. 视觉主题与氛围 (Visual Theme & Atmosphere)

QuizShell 是面向长时间专注备考的**精密学习工具**，审美基调为「沉稳、精密、克制、低噪点」。
三条不可动摇的产品视觉铁律：
1. **颜色有语义**：依照用户参考图，正确选项用蓝色，错误用红色。掌握程度等统计保留独立语义色。
2. **一个信息只出现一次**：页眉、题头、底栏不重复堆叠同一进度或入口。
3. **反馈追着用户走，但绝不打断阅读**：答对快速利落，答错明确指路，严禁破坏“答完题禁止自动下滑”的既有约束。

两套独立明度阶梯主题统一采用 **晴空冰蓝 · 液态玻璃胶囊** 视觉体系：
- **视觉风格**采用全圆角（`999px`）霜白通透玻璃导航槽与独立胶囊按钮、清透冰蓝液态玻璃滑块（`.lg-travel-pill`）、钴蓝渐变主操作按钮、`24px` 大圆角 Hero 主卡（右上角清澈冰蓝柔光）与 `20px` 大圆角白底柔影浮卡；学习足迹热力图采用柔和圆角（`6px`）清澈冰蓝阶。手机端保留同色无分界线画布，电脑端保留满幅与分栏布局。
- **日间 · 晴空冰蓝 (`data-theme="light"`)**：清澈冰蓝白画布 `#f4f8fd`、纯白表面 `#ffffff` 与 `#dce7f6` 柔和边界，主色 `#2563c7`，天光蓝柔光 `#cfe5ff`。
- **夜间 · 深海蓝夜 (`data-theme="dark"`)**：深海蓝夜画布 `#0b1322`、表面 `#121d33` 与 `#243757` 边界，主色 `#4f94f9`，搭配高对比冰蓝玻璃高光与白字主按钮。

---

## 2. 色彩系统与语义角色 (Color Palette & Roles)

严禁在组件样式中硬编码散落十六进制颜色，必须通过 [style.css](file:///d:/quizshell/style.css) 顶层令牌引用：

| 语义角色 | CSS 变量 | 职责说明 |
| :--- | :--- | :--- |
| 画布基底 | `--bg` | 页面底层画布，承载内容区 |
| 三级表面 | `--surface` / `--surface-2` / `--surface-3` | 卡片/弹窗/次级容器阶梯，优先靠底色阶梯与细线分层 |
| 四级墨色 | `--ink` / `--ink-2` / `--ink-3` / `--ink-4` | 主正文 / 次正文 / 辅助元信息 / 禁用或占位 |
| 细线边界 | `--line` / `--line-soft` / `--line-strong` | `1px` 结构分割线与描边 |
| 品牌主色 | `--primary` / `--primary-strong` / `--primary-tint` | 主操作按钮、焦点环、当前激活态 |
| 正确语义 | `--success` / `--success-tint` / `--success-line` | **严格独立于品牌主色**，仅用于答对、已掌握、达标 |
| 错误语义 | `--error` / `--error-tint` / `--error-line` | 仅用于答错、错题数、危险破坏操作 |
| 荣誉收藏 | `--gold` / `--star` / `--star-tint` | 黄铜金，仅用于收藏星标、模考荣誉与重点徽记 |

---

## 3. 排版规范与三档字号铁律 (Typography Rules)

融合 `gemini-frontend-design` 的排版纪律，杜绝随手编造零碎字号：
- **双字体上限**：正文全端使用 `--font-sans`（原生系统无衬线栈，保证离线零额外体积）；数字读数、百分比、计时器、KPI 一律使用 `--font-num` 并开启 `font-variant-numeric: tabular-nums`，杜绝倒计时或刷题计数抖动。
- **三档字号铁律（Rule of 3）**：主交互区锁定 3 个核心尺度：
  1. **主标题 / 题干**：`1.05rem ~ 1.15rem`（随用户字号偏好缩放），行高 `1.55 ~ 1.65`；
  2. **正文 / 选项 / 解析**：`0.9375rem ~ 1rem`（约 15–16px），行高 `1.55 ~ 1.65`；
  3. **辅助读数 / 标签**：`0.8125rem`（13px，常规信息最小可读下限；仅极紧凑角标允许 `0.75rem / 12px`）。
- **层级区分方式**：次级小标题、按钮、元数据标签必须通过**字重（`500 / 600 / 700`）与墨色深浅（`--ink` / `--ink-2` / `--ink-3`）**拉开层次，而非引入更多中间字号。
- **门面页大数字**：首页驾驶舱 KPI、模考总分可使用 `1.6rem ~ 2.4rem` 大号等宽数字并微收字距（`letter-spacing: -0.03em`）。

---

## 4. 组件造型与交互状态 (Component Stylings)

局部光效共用下表令牌，不改变正文与判分语义色。日间以白色光芯和淡蓝反光为主，夜间以蓝紫色光为主。

| 令牌 | 日间 | 夜间 |
| --- | --- | --- |
| `--optic-accent` | `#2563c7` | `#4f94f9` |
| `--optic-chroma` | `#63a4ff` | `#82bcff` |
| `--optic-rim` | `rgba(255,255,255,.96)` | `rgba(214,232,255,.24)` |
| `--optic-tint` | `rgba(37,99,199,.10)` | `rgba(79,148,249,.18)` |
| `--optic-glow` | `rgba(37,99,199,.22)` | `rgba(79,148,249,.28)` |
| `--optic-pane` | `rgba(255,255,255,.86)` | `rgba(18,29,51,.86)` |

- 每日目标环：弧线渐变和端点光芯随真实完成比例移动，零进度不显示端点；只在进度变更或进入页面时播放。
- 选项：按压坐标决定局部光源，复选保留柔光与细亮边；正确确认 220ms，错误仍使用错误语义色；练习和模考共用材质。
- 导航与设置分段条：一块透镜随选中状态移动，220ms；底栏外壳保持克制，色光集中在行动按钮。
- 字号滑块：保留原生 range 与键盘操作，44px 触控轨道；光芯、轨道填充和数值同步变化。开关沿用原状态及语义。
- 同步卡、保存、继续练习等行动入口共用边缘反光；正文、解析和非交互内容不添加动画。关闭或减弱动态后保留状态光、停止移动。


- **练习导航光学反馈**：题型与题号独立于筛选按钮；标题徽标不重复展示应用图标。导航沿用日间令牌，夜间顶栏用低饱和墨色表面。选中态共用 220ms 滑动透镜，边缘反光与底部柔光随状态移动；进度高光与实际进度关联，禁止常驻扫光。减弱动态时直接定位。

- **按钮**：每个可视区域只允许 **1 个** 主实心按钮（`--primary`），其余操作降级为 `1px` 细线次按钮或无边框幽灵按钮；触控目标高度在手机端 ≥ `38px`（核心操作 ≥ `44px`）。
- **刷题选项行**：高辨识度字母键 + 清晰文本；未答态克制平实；答后正确态翡翠绿点亮、错误态珊瑚红标注、无关选项柔和降不透明度（`.ur-answered`）。
- **弹窗 / 底部抽屉**：统一注册到 `OverlayStack` 单一事实源；模态弹窗打开时锁定键盘焦点（Focus Trap），关闭时归还焦点到触发元素。
- **轻提示（Sonner 风格 `#app-toast`）**：支持最多 3 条堆叠微缩显示、悬停/按住暂停倒计时、垂直手势轻滑清除、支持可选轻量操作按钮（如“撤销”）。
- **浮层菜单 / 查词卡**：统一通过 `FloatingAnchor.position()` 做视口 `flip + shift` 碰撞检测，感知安全区与软键盘高度，绝不溢出 390px 窄屏。
- **图标（Lucide 规范）**：全站内联 SVG `<symbol>` 统一 `viewBox="0 0 24 24"`、`stroke-width="1.75"`、`stroke-linecap="round"`、`stroke-linejoin="round"`、`fill="none"`；高频工具栏逐步替换杂乱 Emoji。

---

## 5. 空间节奏与布局原则 (Layout Principles)

- **满幅题面与顶部工具栏**：题干、选项和解析取消 960px 阅读限宽，使用可用宽度；画布、内容区同色无外层分框。工具栏默认收起，顶部触发区支持鼠标悬停、触摸点击和键盘按钮。固定状态按用户偏好保存。顶部区域与题目滚动区以正常 flex 布局分配高度，展开后题目滚动区必须位于工具栏底部以下，不允许浮层覆盖题干、选项或解析。
- **整体比例**：桌面题干基础 `1.42rem`、选项基础 `1.04rem`，乘以用户字号偏好；字母键使用柔和圆形淡冰蓝键帽，选项使用 `16px`（桌面 `18px`）柔和圆角与 `12px` 间距。手机保留原字号偏好，选项自然从上向下排列，不为填满屏幕拉伸卡片或扩大行间距。
- **材质分工**：正文与选项保持平整清晰；导航和滑块只保留局部反光；主行动按钮使用一块稳定实色。首页与设置取消多重内阴影、夸张圆角和整面渐变。

- **手机整页画布**：767px 及以下，练习页与首页的顶栏均使用 `--surface`，与页面画布同色；移除顶栏底部边框、阴影和独立背景渐变，不出现横向接缝。滚动内容仍由同色实底顶栏遮挡。

- **4px 基准栅格**：所有内外边距与间距严格落在 `--sp-1 (4px)`、`--sp-2 (8px)`、`--sp-3 (12px)`、`--sp-4 (16px)`、`--sp-5 (20px)`、`--sp-6 (24px)`、`--sp-9 (36px)` 上。
- **直入主题**：主界面与首页驾驶舱打开直接呈现可执行任务，不堆砌宣传型营销大横幅。
- **去卡片套娃**：禁止在卡片内继续嵌套带边框和阴影的二级卡片；同一容器内的信息分组优先用 `1px` 水平细线（`--line-soft`）和留白区隔。
- **CSS `@layer` 纪律**：[style.css](file:///d:/quizshell/style.css) 与 [ui_refine.css](file:///d:/quizshell/ui_refine.css) 顶层共享 `@layer base, components, layout, refine, utilities;`；严禁新增无必要 `!important`。

---

## 6. 纵深层次与动效手感 (Depth, Elevation & Motion)

融合 **Emil Kowalski 微交互物理法则**：
- **分层优先级**：先用表面色差（`--bg` → `--surface` → `--surface-2`），再用 `1px` 细线（`--line`），最后仅对真正悬浮于内容之上的浮层（Dock、Popover、Modal、Toast）使用柔和阴影（`--shadow-1/2/3`）。
- **只动合成属性**：UI 动效严格只过渡 `transform` 与 `opacity`，**禁止 `transition: all`** 与布局重排属性动画。
- **场景化曲线与退场加速**：
  - 通用入场：`--ease-out`（`cubic-bezier(0.16, 1, 0.3, 1)`），`200ms`；
  - 底部抽屉 / 答题卡 / 侧栏：`--ease-sheet`（`cubic-bezier(0.32, 0.72, 0, 1)`），`280ms`；
  - 屏内位移 / 切题：`--ease-move`（`cubic-bezier(0.77, 0, 0.175, 1)`），`200ms`；
  - 退场速度比入场快 ~20%：`--dur-exit-fast (100ms)` / `--dur-exit-base (160ms)` / `--dur-exit-slow (220ms)`。
- **克制缩放与锚点对齐**：悬浮菜单/弹窗从 `scale(0.96)`（禁止从 `0` 或 `< 0.9`）+ `opacity: 0` 起步，并按触发方向设置 `transform-origin`。
| 页面 | 动效 | 时长上限 |
| :--- | :--- | :--- |
| 大厅首页 | 主卡首次落定、今日圆环和数字依次揭晓；航海主卡可见时缓慢漂移 | 入场 600ms |
| 刷题页 | 切题沿翻页方向进入并轻微回弹；保留判定反馈 | 切题 200ms，按下与判定反馈 150ms |
| 结果与统计 | 学习足迹按列揭晓、章节与统计进度条生长、KPI 数字滚动 | 同一会话首播，单次 400ms |
| 页面之间 | 大厅与刷题页双向衔接，我的进入统计页。以目标卡片的位移、缩放和不透明度衔接 | 从触发到动画结束 ≤ 260ms |

- **高频操作克制**：刷题选项点击反馈严格控制在 `100–150ms` 内，不加长耗时特效；所有动画必须尊重 `@media (prefers-reduced-motion: reduce)`。

---

## 7. Do's and Don'ts（AI 审美反模式护栏）

| ✅ 应该做 (Do) | ❌ 严禁做 (Don't) |
| :--- | :--- |
| 使用两套主题 CSS 变量与 `1px` 细线区分层次 | 硬编码廉价紫蓝发光渐变或脱离令牌的色值 |
| 门面页使用大号 `tabular-nums` KPI + 细线结构化排版 | 堆砌三列对称圆角大阴影营销卡片或“卡片套卡片” |
| 标题直奔信息重点，靠字重与墨色建立层级 | 在每个标题上方强行挂全大写/装饰性胶囊标签（eyebrow pill） |
| 精确声明 `transition: transform ..., opacity ...` | 写 `transition: all` 或用 `!important` 暴力覆盖层叠 |
| 遵循 `src/app/*.js` 与 `src/ui_refine/*.js` 分片开发再合包 | 直接手改根目录 `app.js` / `ui_refine.js` |
| 每次改 UI 后在两套主题 + 390px/1440px 双视口自检 | 只看单主题桌面截图就宣称完成 |

---

## 8. 响应式与跨端安全区 (Responsive Behavior)

- **手机竖屏 (`max-width: 600px`)**：单列流式布局；顶栏压缩至 2 行；所有浮层必须避开 `--safe-top`、`--safe-bottom`、`--keyboard-inset-bottom`；严禁出现任何横向滚动溢出（`scrollWidth <= innerWidth`）。
- **平板与桌面 (`> 600px`)**：支持侧栏目录 + 主练习双区协作；桌面端补齐 `Ctrl+K` 命令面板、弹窗 Focus Trap 与 `Esc` 逐层关闭。
- **离线资产纪律**：新增开发期预览工具放 `tools/`，不污染 [sw.js](file:///d:/quizshell/sw.js) 与发版包体。

---

## 9. Agent 修改 UI 速查清单 (Agent Prompt Guide)

在修改任何界面代码前，先完成以下 5 项自检：
1. **读契约**：确认本次改动对应的主题变量、3 档字号和 `@layer` 层级。
2. **控噪点**：能否用 `1px` 细线 + 留白替代一层卡片边框和阴影？
3. **查手感**：动画是否只动 `transform / opacity`、退场是否比入场快、按下与判定反馈是否 ≤ 150ms？本次动效是否在 §6 配额内？
4. **防溢出**：新浮层是否接入 `FloatingAnchor` 或 `OverlayStack`？
5. **走闭环**：改动后执行 `npm run build:all && npm run check:all`、`node tools/check_design_rules.js`、`npm test` 及视觉回归脚本。

日间正确选项使用晴空淡蓝底 `#eaf2ff` 与 `#63a4ff` 描边，夜间正确选项使用 `rgba(79, 148, 249, 0.14)` 与 `#4f94f9` 描边，搭配左侧 `3px` 实色状态竖条。两端题卡内通过 `--answer-*` 令牌设置判分颜色，`--success` 在统计等其他页面仍表示掌握或完成。


账号聚焦视图（2026-12-29）：仅首页账号入口使用现有同步浮层的独立布局，其他同步方式保留可见入口。沿用现有明暗主题令牌；账号Hero标题允许26–32px，表单标题22px，正文14–16px、辅助文本最低13px。输入保留可见标签，主次操作分明，错误与加载有文字反馈，焦点环3px；原认证、会话与接口不变。窄屏保持单列可滚动，触控目标至少44px，尊重减少动态效果设置。
