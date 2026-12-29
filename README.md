<div align="center">

<img src="icon.png" width="88" height="88" alt="QuizShell Logo" />

# QuizShell（刷题壳）

**开源、零后端、本地优先的通用离线刷题引擎**

不用配服务器，不用装数据库，浏览器打开即可刷题。  
软件本身不内置任何版权题库，只需导入一个 `.bank` 题库包，就能获得完整的桌面 / 手机 / 平板多端备考体验。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![GitHub Stars](https://img.shields.io/github/stars/muchen-notcyber/quizshell?style=flat&color=f59e0b)](https://github.com/muchen-notcyber/quizshell/stargazers)
[![GitHub Forks](https://img.shields.io/github/forks/muchen-notcyber/quizshell?style=flat&color=6366f1)](https://github.com/muchen-notcyber/quizshell/forks)
[![Visitors](https://visitor-badge.laobi.icu/badge?page_id=muchen-notcyber.quizshell)](https://github.com/muchen-notcyber/quizshell)
[![Zero Backend](https://img.shields.io/badge/Architecture-Local--First-0ea5e9.svg)](#核心特性)
[![PWA Ready](https://img.shields.io/badge/PWA-Offline%20Ready-10b981.svg)](#在线体验与部署)
[![Version](https://img.shields.io/badge/Version-1.2.3-indigo.svg)](version.json)

[在线体验（GitHub Pages）](https://muchen-notcyber.github.io/quizshell/) · [功能截图](#界面预览) · [快速上手](#快速上手) · [制作题库包](#制作-bank-题库包) · [免责声明](#开源边界与免责声明)

</div>

---

## 界面预览

| 浅色模式 · 专注刷题与解析 | 首页驾驶舱 · 进度与学习足迹 |
| :---: | :---: |
| ![浅色刷题页](docs/screenshots/01-practice-light.png) | ![首页驾驶舱](docs/screenshots/02-lobby-light.png) |

| 深色模式 · 英语双语选项与填空 | 全真模拟考试 · 灵活组卷配置 |
| :---: | :---: |
| ![深色英语刷题页](docs/screenshots/03-practice-dark.png) | ![全真模考配置](docs/screenshots/04-exam-setup-dark.png) |

---

## 为什么做 QuizShell？

GitHub 上不少开源刷题系统需要部署 Java/Spring Boot/MySQL 等后端服务，对于只想安安静静备考、或者想给同学朋友分享自制题库的人来说门槛太高。

**QuizShell 的思路很简单：像“播放器”一样做刷题软件。**

- **壳与题库彻底解耦**：软件只负责极致的刷题交互与记忆调度，题库以标准 `.bank`（本质上是 ZIP 压缩包）分发，彻底离线导入 IndexedDB。
- **数据完全在你手里**：无需注册账号、无云端强制上传；支持导出/导入 JSON 备份，也支持自建 **WebDAV** 多端同步进度。
- **打开即用，颜值在线**：深浅双主题、键盘快捷键、物理跟手滑动切题、桌面专注阅卷台、平板与手机全适配。

---

## 核心特性

- **零依赖 `.bank` 题库引擎与本地文档导入**
  - 内置纯前端 ZIP 解析（支持 `STORE` 与 `DEFLATE` via `DecompressionStream`），无需后端解压，图片导入时自动内联。
  - 支持 **本地多格式文档导入与逐题校对**（TXT / MD / CSV / DOCX / XLSX / 文字 PDF / 可选本地 OCR，支持 UTF-8 / UTF-16 BOM / GBK / GB18030 编码显式选择）。
  - 支持 **单选题 / 多选题 / 判断题**，以及背诵模式（逐空揭示、采分点自评）。
  - 同名同量题库重新导入自动视为更新，作答进度、错题本、收藏与笔记完整保留。
- **科学复习与全真模考**
  - 集成 **FSRS 记忆调度算法**，按遗忘曲线自动安排待复习题目。
  - **全真模拟考试**：支持全库随机 / 多选章节、题量/时长预设、章节配额、交卷成绩单与错题回看。
  - **错题攻坚 / 收藏 / 笔记 / 易混淆孪生题对比**，以及章节覆盖率与 GitHub 风格学习足迹热力图。
- **英语专项增强**
  - 自动识别含 `translation` / `vocabList` 的英语题库：支持做题防剧透填空汉译、双语选项对照、三档语速朗读（TTS）与生词本（SRS 调度 + 四模式自测）。
- **可选 AI 精讲助教**
  - 支持用户自行填写任意 **OpenAI 兼容 API Key**（不内置任何密钥），提供题目精讲、追问、变式反测与章节错题诊脉。
- **多端工程源码**
  - **Web / PWA**：纯静态文件即可托管，内置 `sw.js` 离线缓存，支持添加到手机/电脑主屏幕。
  - **Windows / Android 源码**：仓库包含 `desktop_app.py`（pywebview 桌面端）与 `android/`（原生 WebView 桥接）工程源码，供有需要的开发者自行构建。

---

## 在线体验与部署

### 方式一：一键部署你自己的 GitHub Pages（推荐）

仓库已内置 [`.github/workflows/pages.yml`](.github/workflows/pages.yml) 和 `.nojekyll`：

1. **Fork** 本仓库（或推送到你自己的 GitHub 仓库 `main` 分支）；
2. 进入仓库 **Settings → Pages**，将 **Source** 选择为 **GitHub Actions**；
3. 等待工作流跑完，即可通过 `https://muchen-notcyber.github.io/quizshell/`（或你 Fork 后的同名 Pages 地址）在线体验！
4. 在网页中点击「导入题库包」，选择仓库里的 [`sample/刷题壳演示题库.bank`](sample/刷题壳演示题库.bank)（或从 Releases 下载）即可开始刷题。

### 方式二：本地直接运行（免安装依赖）

```bash
# 克隆仓库
git clone https://github.com/muchen-notcyber/quizshell.git
cd quizshell

# 任选一种方式启动本地静态服务（不要直接双击 file:// 打开，以免 Service Worker 受限）
python -m http.server 8080
# 或
npx serve .
```

然后浏览器访问 `http://127.0.0.1:8080/`。

### 方式三：从 Releases 下载免激活静态包

每次发版会在 **Releases** 提供：
- `QuizShell-v1.2.3-Web-PWA.zip`：解压即用的纯前端离线静态包；
- `QuizShell-Demo-Bank.bank`：无版权示例题库包，导入即可体验全部功能。

---

## 制作 `.bank` 题库包

`.bank` 本质上是一个改了后缀的 ZIP 压缩包，目录结构如下：

```text
my-bank/
├── bank.json        # 必需：题库元信息、章节与题目列表
└── images/          # 可选：题干/选项/解析引用的相对路径图片
    └── fig1.png
```

最小 `bank.json` 示例（完整样例见 [`sample/demo_bank/bank.json`](sample/demo_bank/bank.json)）：

```json
{
  "name": "我的示例题库",
  "shortName": "示例",
  "description": "这是一个演示题库",
  "chapters": [
    { "id": "ch1", "title": "第一章 基础知识" }
  ],
  "questions": [
    {
      "id": "q1",
      "type": "single",
      "chapterTitle": "第一章 基础知识",
      "question": "示例题干：下列哪项描述正确？",
      "options": [
        { "key": "A", "text": "选项 A" },
        { "key": "B", "text": "选项 B" }
      ],
      "answer": "A",
      "analysis": "这里是题目解析。"
    }
  ]
}
```

Windows 用户也可以直接将包含 `bank.json` 的文件夹拖到 `tools/打包题库.bat` 上自动生成 `.bank` 文件；或者手动打成 ZIP 后将后缀改为 `.bank`。

---

## 目录结构与二次开发

根目录的 `app.js`、`ui_refine.js`、`shell_importer.js`、`vocab_plus.js`、`ai/ai_ui.js`、`style.css`、`ui_refine.css` 为合包产物，二次开发**只需修改 `src/` 下的源码分片**：

```text
src/
├── app/               # 主应用 QuizApp 核心分片（-> app.js）
├── ui_refine/         # 界面精修、大厅、命令面板与主题（-> ui_refine.js）
├── shell_importer/    # 零依赖 ZIP/.bank 解析与 IndexedDB 存储（-> shell_importer.js）
├── vocab_plus/        # 生词本增强：SRS 与四模式自测（-> vocab_plus.js）
├── ai_ui/             # AI 助教交互层（-> ai/ai_ui.js）
├── style/             # 基础样式分片（-> style.css）
└── ui_refine_style/   # 精修与深浅色主题样式分片（-> ui_refine.css）
```

常用命令（无需 `npm install` 即可直接运行）：

```bash
node tools/bundle_all.js           # 修改 src/ 分片后重新合包
node tools/bundle_all.js --check   # 校验产物与分片逐字节一致
node tools/search.js --map         # 查看所有分片的功能索引
node tools/search.js <关键字>       # 检索手写源码（自动跳过大字典与产物）
python tools/web_assets.py         # 校验 HTML 与 Service Worker 资源清单
```

---

## 开源边界与免责声明

1. **不含版权题库**：本开源仓库及 Releases **仅包含无版权示例题库**（`sample/`），不提供、不传播任何商业或受版权保护的考试真题与教辅内容。请仅导入你拥有合法使用权的题库。
2. **完全免激活**：本仓库为纯净开源版，不包含任何激活码门禁、设备绑定、加密壳或发码台账逻辑；`activation.js`、`security_crypto.js` 与 `desktop_security.py` 均为透明的开源直通/标准摘要实现。
3. **数据与隐私**：所有作答记录、笔记与用户自填的 AI API Key 仅保存在本机浏览器/设备中，不会上报到任何作者服务器。

---

## 版权与开源协议

Copyright © 2026 **muchen-notcyber**（[QuizShell](https://github.com/muchen-notcyber/quizshell)）

本项目基于 [MIT License](LICENSE) 开源，详见 [NOTICE](NOTICE) 与 [SECURITY.md](SECURITY.md)。  
欢迎 Star、Fork、提 Issue 与 PR；**任何二次分发、魔改或打包发布均须完整保留原始版权与许可声明**。
