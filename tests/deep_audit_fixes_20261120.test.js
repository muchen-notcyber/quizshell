// ==========================================================================
// 全代码库深度 Bug 审计四批次修复专项回归测试 (2026-11-20)
// 覆盖：第 1 批（启动/安全/SW/Android）、第 2 批（app.js 与 6 大扩展模块）、
//       第 3 批（AI 子系统与 CSS/HTML 冲突清理）、第 4 批（桌面端/安装器/打包链）
// ==========================================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8').replace(/\r\n/g, '\n');
}

function loadScriptInSandbox(relPath, extraGlobals = {}) {
  const code = readText(relPath);
  const ctx = {
    console,
    TextDecoder,
    TextEncoder,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    ...extraGlobals
  };
  if (!ctx.window) ctx.window = ctx;
  vm.runInNewContext(code, ctx, { filename: relPath });
  return ctx;
}

test('深度审计修复全链路回归测试 (2026-11-20)', async (t) => {

  // ========================================================================
  // 第 1 批：启动链路、激活门禁安全、Service Worker 与 Android 原生修复
  // ========================================================================
  await t.test('Batch 1.1: app.webmanifest 与 sw.js 隔离策略校验', () => {
    const webmanifest = JSON.parse(readText('app.webmanifest'));
    assert.ok(webmanifest.name, 'app.webmanifest 必须包含应用名');
    assert.ok(webmanifest.start_url, 'app.webmanifest 必须包含 start_url');
    assert.ok(webmanifest.display, 'app.webmanifest 必须包含 display');

    const indexHtml = readText('index.html');
    assert.ok(indexHtml.includes('<link rel="manifest" href="app.webmanifest">'), 'index.html 必须使用 app.webmanifest 而非题库 manifest.json');
    assert.ok(indexHtml.includes('!window.__SecurityEngine'), '原生壳（Android/桌面端）环境下不得注册 sw.js 架空动态注入');

    const swJs = readText('sw.js');
    assert.ok(swJs.includes("'./app.webmanifest'"), 'sw.js 预缓存清单必须更新为 ./app.webmanifest');
    assert.ok(!swJs.includes("'./manifest.json'"), 'sw.js 不得再预缓存题库清单 manifest.json');
    assert.ok(swJs.includes('url.origin !== self.location.origin'), 'sw.js 必须严格限定同源拦截');
    assert.ok(swJs.includes("req.cache === 'no-store'"), 'sw.js 必须放行 no-store 请求');
    assert.ok(swJs.includes("req.headers.has('authorization')"), 'sw.js 必须放行带 authorization 请求');
    assert.ok(swJs.includes("lowerPath.endsWith('.bank')"), 'sw.js 必须放行大型 .bank/.zip 题库包');
    assert.ok(swJs.includes("req.mode === 'navigate'"), 'HTML 入口必须采用 Network-First 策略');
  });

  await t.test('Batch 1.2: 启动时序、激活门禁防绕过与安全防线校验', () => {
    const actJs = readText('activation.js');
    const bootJs = readText('shell_bootstrap.js');
    const serverJs = readText('tools/activation_server.js');
    const adminHtml = readText('admin/activation_admin.html');

    assert.ok(actJs.includes('__ACTIVATION_GATE_ACTIVE'), 'activation.js 必须暴露门禁激活标记 __ACTIVATION_GATE_ACTIVE');
    assert.ok(actJs.includes('unescape(encodeURIComponent(str))'), 'activation.js 必须对非 Latin-1 字符串执行 UTF-8 编码防止 SHA-256 截断');
    assert.ok(bootJs.includes('__SHELL_BOOTSTRAP_MANAGED'), 'shell_bootstrap.js 必须导出生命周期托管标记');
    assert.ok(serverJs.includes('normalize') || serverJs.includes('replace'), '激活服务端必须具备设备码前缀规范化能力');
    assert.ok(adminHtml.includes('escHtml('), '管理台必须对服务端返回文本进行 escHtml 转义防 XSS');
  });

  await t.test('本机激活码生成器转义检查', {
    skip: !fs.existsSync(path.join(ROOT,'激活码生成器.html')) && '本机专用工具未随源码分发'
  }, () => {
    const keygenHtml = readText('激活码生成器.html');
    assert.ok(keygenHtml.includes('escHtml(') || keygenHtml.includes('esc('), '激活码生成器必须具备转义防 XSS 保护');
  });

  await t.test('Batch 1.3: Android 原生安全性、FileProvider、分片读取与 Sherpa 并发修复', () => {
    const manifestXml = readText('android/app/src/main/AndroidManifest.xml');
    const mainJava = fs.readdirSync(path.join(ROOT, 'android/app/src/main/java/com/quizshell/app'))
      .filter((f) => f.endsWith('.java'))
      .sort()
      .map((f) => readText('android/app/src/main/java/com/quizshell/app/' + f))
      .join('\n');
    const sherpaJava = readText('android/app/src/main/java/com/quizshell/app/SherpaTtsManager.java');
    const providerJava = readText('android/app/src/main/java/com/quizshell/app/ShellFileProvider.java');
    const proguard = readText('android/app/proguard-rules.pro');

    assert.ok(providerJava.includes('extends ContentProvider'), 'ShellFileProvider 必须零依赖继承 ContentProvider');
    assert.ok(manifestXml.includes('android:allowBackup="false"'), 'AndroidManifest.xml 必须禁止明文/应用数据自动备份');
    assert.ok(manifestXml.includes('com.quizshell.app.fileprovider'), 'AndroidManifest.xml 必须声明专属 FileProvider');
    assert.ok(manifestXml.includes('<queries>'), 'AndroidManifest.xml 必须声明 Android 11+ <queries> 相机/文件 intent 可见性');

    assert.ok(mainJava.includes('setWebContentsDebuggingEnabled(isDebuggable)'), 'Release 构建不得硬编码开启 WebView 远程调试');
    assert.ok(mainJava.includes('262143'), 'Android 分片大小必须对齐 3 的倍数 (262143) 防止 Base64 填充位撕裂');
    assert.ok(mainJava.includes('.fileprovider/'), '拍照传图必须通过 ContentProvider fileprovider URI 传递');

    assert.ok(sherpaJava.includes('downloadExec') && sherpaJava.includes('AtomicLong'), 'SherpaTtsManager 必须分离下载与朗读线程并使用原子序列令牌');
    assert.ok(proguard.includes('ShellFileProvider') && proguard.includes('AssetKeyGen') && proguard.includes('sherpa.onnx'), 'ProGuard 必须保留 ShellFileProvider、AssetKeyGen 与 sherpa.onnx 类');
  });

  // ========================================================================
  // 第 2 批：核心刷题引擎与 6 大扩展模块行为验证
  // ========================================================================
  await t.test('Batch 2.1: ShellImporter 运行时测试 —— 无选项判断题识别、chapterId 外键分组与 inlineImages 安全替换', () => {
    const ctx = loadScriptInSandbox('shell_importer.js');
    const Importer = ctx.window.ShellImporter;

    // 1) 无 options 判断题：此前 "正确" -> "正", "FALSE" -> "F" 错判
    const judgeBank = Importer.normalizeBank({
      name: '判断题修复测试库',
      questions: [
        { question: '地球是圆的。', answer: '正确' },
        { question: '太阳从西边升起。', answer: 'FALSE' },
        { question: '水在标准大气压下100度沸腾。', answer: 'TRUE' },
        { question: '冰比水密度大。', answer: '错误' }
      ]
    }, '判断题修复测试库');

    assert.equal(judgeBank.questions.length, 4);
    assert.equal(judgeBank.questions[0].type, 'judge');
    assert.equal(judgeBank.questions[0].answer, 'A');
    assert.equal(judgeBank.questions[1].type, 'judge');
    assert.equal(judgeBank.questions[1].answer, 'B');
    assert.equal(judgeBank.questions[2].type, 'judge');
    assert.equal(judgeBank.questions[2].answer, 'A');
    assert.equal(judgeBank.questions[3].type, 'judge');
    assert.equal(judgeBank.questions[3].answer, 'B');

    // 2) 顶层 chapters + 题目仅带 chapterId 外键，不得全部掉入未分组
    const fkBank = Importer.normalizeBank({
      name: '章节外键测试库',
      chapters: [
        { id: 'ch_1', title: '第一章 细胞学' },
        { id: 'ch_2', title: '第二章 神经系统' }
      ],
      questions: [
        { id: 'q1', chapterId: 'ch_1', question: 'Q1', options: ['A. 1', 'B. 2'], answer: 'A' },
        { id: 'q2', chapterId: 'ch_2', question: 'Q2', options: ['A. 1', 'B. 2'], answer: 'B' }
      ]
    }, '章节外键测试库');

    assert.equal(fkBank.questions[0].chapterTitle, '第一章 细胞学');
    assert.equal(fkBank.questions[1].chapterTitle, '第二章 神经系统');

    // 3) inlineImages 只替换 <img src="..."> 属性，不损坏 alt/其他文本
    const imgBank = {
      questions: [
        {
          id: 'iq1',
          question: '<p><img src="images/pic.png" alt="images/pic.png 说明" /></p>',
          options: [],
          answer: 'A',
          analysis: '<img src="pic.png" data-note="pic.png">'
        }
      ]
    };
    if (typeof Importer.inlineImages === 'function') {
      const assets = new Map([
        ['images/pic.png', 'data:image/png;base64,AAA'],
        ['pic.png', 'data:image/png;base64,AAA']
      ]);
      Importer.inlineImages(imgBank, assets);
      assert.ok(imgBank.questions[0].question.includes('src="data:image/png;base64,AAA"'));
      assert.ok(imgBank.questions[0].question.includes('alt="images/pic.png 说明"'), 'inlineImages 不得误改 alt 中的图片文件名文本');
    }
  });

  await t.test('Batch 2.2: BankCleaner 运行时测试 —— 保留含 <img> 段落不被误删', () => {
    const ctx = loadScriptInSandbox('bank_cleaner.js');
    const Cleaner = ctx.window.BankCleaner;
    const bank = {
      questions: [
        {
          id: 'c1',
          translation: '测试题干翻译。',
          analysis: '<div class="analysis-original-box"><p><img src="data:image/png;base64,xxx"></p><p>apple — 苹果</p></div><p>核心解析内容。</p>'
        }
      ]
    };
    Cleaner.cleanBank(bank);
    assert.ok(bank.questions[0].analysis.includes('<img src="data:image/png;base64,xxx">'), '含图片标签的段落不得在清洗中被误剥离');
    assert.ok(bank.questions[0].analysis.includes('核心解析内容。'), '纯解析文本必须保留');
  });

  await t.test('Batch 2.3: app.js 与扩展模块关键修复校验', () => {
    const appJs = readText('app.js');
    const reciteJs = readText('recite_plus.js');
    const vocabJs = readText('vocab_plus.js');
    const cloudJs = readText('bank_cloud.js');

    // app.js 核心逻辑闭环
    assert.ok(appJs.includes('isMultipleQuestion(q)'), '必须提供统一的多选题判定 isMultipleQuestion(q)');
    assert.ok(appJs.includes('_viewingStealthQuestion'), '隐形考官展示态必须与判定清零解耦 (_viewingStealthQuestion)');
    assert.ok(appJs.includes('static USE_EDGE_TTS = false;'), 'Edge TTS 开关默认应为 false，避免无效建连延迟');
    assert.ok(appJs.includes('if (!started && bridge && typeof bridge.speakQueue === \'function\')'), 'speakEnglishQueue 必须互斥判定 !started 防止双引擎重唱');
    assert.ok(!appJs.includes('checkAndUpdateDailyGoalProgress'), '作答不再驱动已下线的每日任务');

    // recite_plus.js
    assert.ok(reciteJs.includes('.correct-answer-display'), 'recite_plus.js 切题或非大题时必须恢复正确答案区显示');
    assert.ok(reciteJs.includes('_rpAdvanceTimer'), 'recite_plus.js 必须管理切题防抖定时器防止连点跳题');

    // vocab_plus.js
    assert.ok(vocabJs.includes('Math.min') && vocabJs.includes('SRS_INTERVALS'), 'vocab_plus.js 复习间隔必须做索引越界钳位');
    assert.ok(vocabJs.includes('getVocabWordFreq'), 'vocab_plus.js 必须接入真题考频字段进行排序');
    const allBtnMatches = vocabJs.match(/mkBtn\('vp-sel-all-btn'/g) || [];
    assert.equal(allBtnMatches.length, 1, 'vocab_plus.js 不得重复注入 vp-sel-all-btn 按钮');

    // bank_cloud.js
    assert.ok(cloudJs.includes('enqueueImport'), 'bank_cloud.js 必须使用 enqueueImport 串行化导入，禁止并发撞锁丢包');
    assert.ok(cloudJs.includes('close:') || cloudJs.includes('function close('), 'bank_cloud.js 必须导出 close 接口接入统一返回栈');
  });

  // ========================================================================
  // 第 3 批：AI 子系统运行时逻辑与 CSS/HTML 静态全量自检
  // ========================================================================
  await t.test('Batch 3.1: AIClient 运行时测试 —— URL 参数保留与思考标签/JSON 提取', () => {
    const ctx = loadScriptInSandbox('ai/ai_client.js');
    const Client = ctx.window.AIClient;

    const azureUrls = Client.resolveCandidateUrls('https://my.openai.azure.com/openai?api-version=2024-06-01');
    assert.ok(azureUrls.some(u => u.includes('/chat/completions?api-version=2024-06-01')), 'resolveCandidateUrls 必须保留 query 参数，不能拼出 ?api-version.../chat/completions');

    const parsed1 = Client.extractJson('<thinking>推理过程 {fake: 1}</thinking>\n```json\n{"conclusion":"答案选 A","ok":true}\n```');
    assert.equal(parsed1.conclusion, '答案选 A');
    assert.equal(parsed1.ok, true);

    const parsed2 = Client.extractJson('<thought>先分析一下</thought>\n结果如下：{"summary":"心脏泵血","points":["收缩期","舒张期"]} 说明结束');
    assert.equal(parsed2.summary, '心脏泵血');
    assert.equal(parsed2.points.length, 2);
  });

  await t.test('Batch 3.2: AICache 运行时测试 —— 缓存键维度区分与 IDB 超时不抛 InvalidStateError', async () => {
    const fakeReq = { readyState: 'pending' };
    Object.defineProperty(fakeReq, 'result', {
      get() {
        const err = new Error('The request has not finished.');
        err.name = 'InvalidStateError';
        throw err;
      }
    });

    const ctx = loadScriptInSandbox('ai/ai_cache.js', {
      setTimeout: (fn) => { fn(); return 1; }, // 立即触发 1500ms 超时回调以模拟卡死的 IDB
      clearTimeout: () => {}
    });
    ctx.window.AIPrompts = { VERSION: '2' };
    ctx.window.AIAssistant = { cfg: { model: 'gpt-4o-mini' } };
    ctx.window.indexedDB = { open: () => fakeReq };

    // 若 openDb 在 timeout 回调内误读 req.result 会同步抛出 InvalidStateError，这里应当平滑降级返回 null
    const db = await ctx.window.AICache.get('any-key');
    assert.equal(db, null, 'IDB 卡死超时时 AICache 不得因读取未完成 req.result 而崩溃或挂起');

    const baseCtx = { bankId: 'b1', questionId: 'q1', answered: true, selected: 'A', stem: 'Original stem', correctAnswer: 'B', optionOrderSig: 'ABCD' };
    const k1 = ctx.window.AICache.key(baseCtx, 'standard');
    const kDiffSel = ctx.window.AICache.key({ ...baseCtx, selected: 'C' }, 'standard');
    const kDiffStem = ctx.window.AICache.key({ ...baseCtx, stem: 'Edited stem' }, 'standard');
    ctx.window.AIAssistant.cfg.model = 'deepseek-chat';
    const kDiffModel = ctx.window.AICache.key(baseCtx, 'standard');

    assert.notEqual(k1, kDiffSel, '不同用户选项必须产生不同缓存键');
    assert.notEqual(k1, kDiffStem, '不同题干哈希必须产生不同缓存键');
    assert.notEqual(k1, kDiffModel, '不同模型名称必须产生不同缓存键');
  });

  await t.test('Batch 3.3: AIContext 运行时测试 —— 模考回顾/背题/隐藏记录/乱序与 ui 修复', () => {
    const mockApp = {
      banks: [
        { id: 'normal_bank', name: '普通练习库' },
        { id: 'exam_bank', name: '模考题库' }
      ],
      examSession: {
        view: 'review',
        bankId: 'exam_bank',
        answers: { eq1: 'C' }
      },
      isReciteMode: false,
      getExamActiveList: () => [{ id: 'eq1', question: '模考回顾题目', options: [{ key: 'A', text: '1' }, { key: 'C', text: '2' }], answer: 'A', analysis: '模考解析' }],
      getExamActiveIndex: () => 0,
      isExamAnswerCorrect: () => false,
      getCurrentQuestion: () => ({ id: 'nq1', question: '普通练习题目', options: [], answer: 'A' }),
      getCurrentBank: () => ({ id: 'normal_bank', name: '普通练习库' }),
      getCurrentBankAnswers: () => ({ nq1: { answered: true, selected: 'rp_ok', isCorrect: true } }),
      isQuestionRecordHidden: () => false,
      getQuestionWrongCount: () => 1
    };

    const ctxSandbox = loadScriptInSandbox('ai/ai_context.js');
    ctxSandbox.window.app = mockApp;

    const reviewCtx = ctxSandbox.window.AIContext.build();
    assert.equal(reviewCtx.questionId, 'eq1', '模考回顾模式下必须读取模考回顾题 eq1 而非普通题 nq1');
    assert.equal(reviewCtx.bankId, 'exam_bank');
    assert.equal(reviewCtx.selected, 'C');
    assert.equal(reviewCtx.isCorrect, false);

    // 切换回非背题 + 隐藏历史记录
    mockApp.examSession = null;
    mockApp.isReciteMode = false;
    mockApp.isQuestionRecordHidden = () => true;
    const hiddenCtx = ctxSandbox.window.AIContext.build();
    assert.equal(hiddenCtx.answered, false, '非背题隐藏记录重刷模式下不得提前剧透已答状态');

    // 背题模式优先级高于隐藏历史记录：答案与解析已公开，应视为已作答完整精讲
    mockApp.isReciteMode = true;
    mockApp.isQuestionRecordHidden = () => true;
    const reciteOverHiddenCtx = ctxSandbox.window.AIContext.build();
    assert.equal(reciteOverHiddenCtx.answered, true, '背题模式下即使存在隐藏记录也应判定为已作答精讲状态');
    assert.equal(reciteOverHiddenCtx.reciteMode, true);

    // 未作答题目处于背题模式时，应视为可解析状态并标注 reciteMode: true
    mockApp.isQuestionRecordHidden = () => false;
    mockApp.getCurrentBankAnswers = () => ({});
    const reciteCtx = ctxSandbox.window.AIContext.build();
    assert.equal(reciteCtx.answered, true, '背题模式下 AI 上下文应当标为已展开/可解析状态');
    assert.equal(reciteCtx.reciteMode, true);

    const uiSandbox = loadScriptInSandbox('ai/ai_ui.js');
    assert.ok(uiSandbox.window.AIUI && typeof uiSandbox.window.AIUI.normAnswerKeys === 'function', 'AIUI.normAnswerKeys 必须可用');
    assert.equal(uiSandbox.window.AIUI.normAnswerKeys('TRUE'), '正确', 'normAnswerKeys 应将 TRUE 映射为正确而非截成字母');
    assert.equal(uiSandbox.window.AIUI.normAnswerKeys('FALSE'), '错误', 'normAnswerKeys 应将 FALSE 映射为错误而非 A/F/E');
    assert.equal(uiSandbox.window.AIUI.normAnswerKeys('F'), 'F', '默认多选/6选项模式下单字母 F 不得误判为错误');
    assert.equal(uiSandbox.window.AIUI.normAnswerKeys('F', { isJudge: true }), '错误', '判断题模式下单字母 F 应映射为错误');
    assert.equal(uiSandbox.window.AIUI.normAnswerKeys('AF'), 'AF', '多选组合 AF 必须保持原样');
  });

  await t.test('Batch 3.4: style.css 全局零未定义变量、大括号平衡及手机/沉浸冲突清理；index.html 无重复 ID 与死图标', () => {
    const rawCss = readText('style.css');
    const cleanCss = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

    // 1) 大括号平衡检查
    const openBraces = (cleanCss.match(/\{/g) || []).length;
    const closeBraces = (cleanCss.match(/\}/g) || []).length;
    assert.equal(openBraces, closeBraces, `style.css 花括号数量不匹配: {=${openBraces}, }=${closeBraces}`);

    // 2) 全量扫描未定义 CSS 变量
    const definedVars = new Set();
    for (const m of cleanCss.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
      definedVars.add(m[1]);
    }
    const undefinedVars = new Set();
    for (const m of cleanCss.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) {
      if (!definedVars.has(m[1])) undefinedVars.add(m[1]);
    }
    assert.deepEqual([...undefinedVars], [], `style.css 存在未定义 CSS 变量: ${[...undefinedVars].join(', ')}`);

    // 3) 关键样式修复验证
    assert.ok(rawCss.includes('@keyframes fadeIn'), '必须定义 @keyframes fadeIn 动画');
    assert.ok(rawCss.includes('.app-toast {\n  position: fixed;') && rawCss.includes('--z-toast: 4000;') && (rawCss.includes('z-index: 4000;') || rawCss.includes('z-index: var(--z-toast, 4000);')), '.app-toast 必须高于全屏 AI 面板和确认框');
    assert.ok(rawCss.includes('body.is-immersive-mode .app-header {') && rawCss.includes('--z-header-immersive: 120;') && (rawCss.includes('z-index: 120 !important;') || rawCss.includes('z-index: var(--z-header-immersive, 120) !important;')), '沉浸全屏顶栏 z-index 必须克制，防止反压抽屉与手写栏');
    assert.ok(rawCss.includes('.analysis-panel.show') && !rawCss.includes('.analysis-panel {\n    display: flex !important;'), '手机端 .analysis-panel 显隐控制不得无条件覆盖 display: none');
    assert.ok(rawCss.includes('width: auto !important;'), '手机端文字胶囊手写按钮不得被强制挤成 32px 正方形');

    // 4) index.html 零重复 ID 与零失效 SVG Symbol
    const html = readText('index.html');
    const ids = new Map();
    const dups = [];
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
      const id = m[1];
      ids.set(id, (ids.get(id) || 0) + 1);
      if (ids.get(id) === 2) dups.push(id);
    }
    assert.deepEqual(dups, [], `index.html 存在重复 ID: ${dups.join(', ')}`);

    const symbols = new Set();
    for (const m of html.matchAll(/<symbol\b[^>]*\bid="([^"]+)"/g)) {
      symbols.add(m[1]);
    }
    const missingSymbols = new Set();
    for (const m of html.matchAll(/<use\b[^>]*href="#([^"]+)"/g)) {
      if (!symbols.has(m[1])) missingSymbols.add(m[1]);
    }
    assert.deepEqual([...missingSymbols], [], `index.html 存在未定义的 SVG symbol: ${[...missingSymbols].join(', ')}`);

    const appJs = readText('app.js');
    assert.ok(!appJs.includes('#i-edit'), 'app.js 不得继续引用不存在的 SVG symbol #i-edit');
  });

  // ========================================================================
  // 第 4 批：Windows 桌面端、安装器与打包管线修复校验
  // ========================================================================
  await t.test('Batch 4.1: sherpa_desktop.py 与 desktop_app.py 契约对齐、线程安全及接口安全', () => {
    const sherpaPy = readText('sherpa_desktop.py');
    const desktopPy = [
      'desktop_app.py',
      ...fs.readdirSync(path.join(ROOT, 'desktop')).filter(f => f.endsWith('.py')).sort().map(f => path.join('desktop', f))
    ].map(readText).join('\n');

    // sherpa_desktop.py
    assert.ok(sherpaPy.includes('self._load_lock = threading.Lock()') && sherpaPy.includes('self._synth_lock = threading.Lock()'), 'SherpaDesktopManager 必须加锁串行化模型加载与 C 扩展推理');
    assert.ok(sherpaPy.includes('self.download_error_voice'), '必须按音色 ID 独立记录下载失败状态，避免 get_status_dict 吞错');
    assert.ok(sherpaPy.includes('def _urlopen_resilient(') && sherpaPy.includes('SSLCertVerificationError'), '必须优先严格校验证书，仅在证书验证失败时容错降级');
    assert.ok(sherpaPy.includes('def sync_status_to_js(self, emit_event=True):'), 'sync_status_to_js 必须支持抑制重复触发 ready 事件');

    // desktop_app.py
    assert.ok(desktopPy.includes('"voice": "gaokao_female"') && desktopPy.includes('"sizeMB": 18'), 'DEFAULT_SHERPA_STATUS 字段必须与前端严格对齐');
    assert.ok(desktopPy.includes('copy.deepcopy(DEFAULT_SHERPA_STATUS)'), '必须使用 deepcopy 避免并发修改共享状态模板');
    assert.ok(desktopPy.includes('LOCAL_ORIGIN_RE') && !desktopPy.includes("Access-Control-Allow-Origin', '*'"), 'CORS 必须收敛到本地 origin，严禁通配 *');
    assert.ok(desktopPy.includes('_is_forbidden_static_path'), '本地 HTTP 服务必须拦截敏感目录和源文件下载');
    assert.ok(desktopPy.includes('pendingImportInfo:') && desktopPy.includes('sherpaSpeakQueue:') && desktopPy.includes('exitApp:'), '桌面桥必须补齐 .bank 打开导入、批量朗读队列与原生退出方法');
    assert.ok(desktopPy.includes('AbortController') && desktopPy.includes('URL.revokeObjectURL'), '桌面 TTS 必须支持取消在途合成并释放 blob URL');
    assert.ok(desktopPy.includes('server_ready.wait('), 'main 必须等待 HTTP 服务实际绑定端口后再启动 WebView');
  });

  await t.test('Batch 4.2: installer.py、build_desktop_exe.py、build_apk.ps1 与 vmp_shield.js 打包修复', () => {
    const installerPy = readText('installer.py');
    const desktopBuildPy = readText('build_desktop_exe.py');
    const apkPs1 = readText('build_apk.ps1');
    const vmpJs = readText('tools/vmp_shield.js');

    assert.ok(installerPy.includes('def _on_install_error(self, err_msg):'), 'installer.py 异常回调不得在 except 作用域外引用已销毁变量 e');
    assert.ok(desktopBuildPy.includes("web_assets()['native']") && desktopBuildPy.includes('Ed25519 公钥注入失败'), '桌面构建脚本必须改用 app.webmanifest 并校验公钥替换成功');
    assert.ok(apkPs1.includes('$webAssets.native') && apkPs1.includes('$LASTEXITCODE -ne 0') && apkPs1.includes('finally {'), 'APK 构建脚本必须校验命令返回码并在 finally 清理敏感源码');
    assert.ok(vmpJs.includes('BUILTIN_BANKS_EXTRA') && vmpJs.includes('ShellActivation') && vmpJs.includes('__ACTIVATION_GATE_ACTIVE'), 'VMP 混淆保留列表必须覆盖全部跨文件全局符号');
  });
});
