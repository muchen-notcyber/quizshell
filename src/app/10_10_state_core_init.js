// [分片→app.js] QuizApp 类开头：构造函数、主题切换、横竖屏、启动页与须知、题库加载、上次位置恢复｜只改分片；改完 npm run build:app
class QuizApp {
  /** 静态代理至全局事件总线，便于插件在实例创建前注册 */
  static on(event, fn) { return QuizEventBus.on(event, fn); }
  static once(event, fn) { return QuizEventBus.once(event, fn); }
  static off(event, fn) { return QuizEventBus.off(event, fn); }
  static addHook(hookName, fn, priority = 10) { return QuizEventBus.addHook(hookName, fn, priority); }
  static removeHook(hookName, fn) { return QuizEventBus.removeHook(hookName, fn); }
  static use(pluginFn, options) {
    if (typeof pluginFn === 'function') {
      try { return pluginFn(QuizApp, QuizEventBus, options); } catch (e) { Diag.push('plugin.use', e); }
    }
    return null;
  }

  on(event, fn) { return QuizEventBus.on(event, fn); }
  once(event, fn) { return QuizEventBus.once(event, fn); }
  off(event, fn) { return QuizEventBus.off(event, fn); }
  emit(event, payload) { return QuizEventBus.emit(event, payload, this); }
  addHook(hookName, fn, priority = 10) { return QuizEventBus.addHook(hookName, fn, priority); }
  runHook(hookName, value, ctx) { return QuizEventBus.runHook(hookName, value, ctx || { app: this }); }
  constructor() {
    // 1. 初始化题库数据
    this.banks = this.initBanks();

    // 2. 状态恢复
    const lastState = this.loadLastState();
    const matchedBank = this.banks.find(b => String(b.id) === String(lastState.bankId));
    this.currentBankId = matchedBank ? matchedBank.id : (this.banks[0] ? this.banks[0].id : null);
    this.restorePracticeRange(this.getCurrentBank(), matchedBank ? lastState : null);
    this.multiTempSelection = [];

    // 全真模考：组卷配置、记录筛选与考试会话 (交卷后保存完整模考快照与错题记录)
    this.examConfig = this.loadExamConfig();
    this.examSession = null;
    this.examSetupActiveTab = 'setup';
    this.examHistoryFilter = 'all';
    this.examResultListFilter = 'wrong';

    // 随机乱序练习、选项乱序与答题卡搜索状态
    this.practiceShuffle = safeStorage.get('quiz_practice_shuffle') === 'true';
    this.optionShuffle = safeStorage.get('quiz_option_shuffle') === 'true';
    const analysisMode = safeStorage.get('quiz_practice_analysis_mode_v1');
    this.practiceAnalysisMode = ['always', 'manual'].includes(analysisMode) ? analysisMode : 'wrong';
    this._practiceOptionOrderCache = new Map();
    this._twinExpanded = false;
    this._currentRenderedTwinQKey = null;
    this._currentTwinPair = null;
    this.sheetSearchQuery = '';
    this.sheetSearchScope = 'current';
    this._searchSeq = 0;
    this._searchDebounceTimer = null;
    this._searchIndex = null;
    this._searchIndexBankId = null;

    // 题目笔记
    this.userNotesMap = {};
    this.currentNoteQuestionId = null;

    // 英语题库专属：题目汉译、答案翻译与生词本
    this.showEnglishTranslation = safeStorage.get('quiz_show_english_trans') !== 'false';
    this.hideReciteOptionTrans = safeStorage.get('quiz_hide_recite_opt_trans') === 'true';
    this.userVocabList = this.loadUserVocab();
    this.vocabReciteIndex = 0;
    this.vocabCardRevealed = false;
    this.vocabFilter = 'all';
    this.vocabActiveTab = 'card';
    // 生词本 SRS 记忆调度与队列：due 到期优先，其次新词，最后已安排未来复习的
    this.vocabReciteQueue = [];
    this.vocabRecitePos = 0;
    // 生词本列表排序与标签筛选：'added' | 'alpha' | 'mastery' | 'due' | 'freq'；'' = 全部标签
    this.vocabSort = 'added';
    this.vocabTagFilter = '';
    // 生词本自测（拼写/听音拼写/英译中/中译英）
    this.vocabTest = null;
    this.addWordAutoMeaning = '';   // 加词弹窗中上次词典自动带出的释义，用于判断能否覆盖输入框
    this.addWordLookupTimer = null;

    // 3. 用户作答、收藏与错题统计 (按题库隔离存储)
    this.hideRecordsMode = safeStorage.get('quiz_hide_records_mode') === 'true';
    this.isReciteMode = safeStorage.get('quiz_recite_mode') === 'true';
    this.reciteClozeMode = false;
    this.autoNextCorrect = safeStorage.get('quiz_ur_auto_next_correct') !== 'false';
    this._practiceAdvanceTimer = null;
    this.reciteRevealedKeys = {};
    this.sessionRetriedMap = {};
    this.revealedRecordsMap = {};
    this.showAllWrongRecords = false; // 错题模式统一显示历史记录，翻题和切换范围时保持
    this.wrongCountsMap = {};
    this.userAnswersMap = {};
    this._answerSummaries = new WeakMap();
    this.userFavoritesMap = {};
    // 阶段二：错题病因与孪生缓存
    this.userCausesMap = {};
    this.causeFilterMode = 'all'; // 错题模式二级病因筛选：'all' | 'concept' | 'unmemorized' | 'careless' | 'unassigned'
    this._twinCache = new Map();
    this._twinListCache = new Map();
    this._pinnedImgState = {
      open: false,
      qKey: null,
      isExam: false,
      items: [],
      index: 0,
      scale: 1,
      tx: 0,
      ty: 0,
      mode: 'dock',
      sizeLevel: 1,
      dockHeight: 0,
      floatPos: null
    };
    this._wrongCauseCounts = { all: 0, concept: 0, unmemorized: 0, careless: 0, unassigned: 0 };
    // 阶段三：自主题单、置信度三档自评与隐形考官
    this.userPlaylistsMap = {}; // 按题库存储题单
    this.currentPlaylistId = null; // 当前正在练习的题单 ID
    this.userFsrsMap = {}; // T3: 按题库存储 FSRS-4.5 记忆状态卡片
    this.examPlanConfig = this.loadExamPlanConfig();
    this.stealthExamEnabled = safeStorage.get('quiz_stealth_exam_enabled') !== 'false';
    this.stealthExamInterval = parseInt(safeStorage.get('quiz_stealth_exam_interval') || '10', 10);
    this._stealthStreak = 0;
    this._activeStealthQuestion = null;

    // 📊 学习统计与每日打卡 (全局跨题库，按日聚合)
    this.dailyStatsMap = this.loadDailyStats();
    this.dailyGoal = this.loadDailyGoal();
    this.loadAllData();

    // 4. 当前题库题目衍生列表
    this.currentList = [];

    // 5. 初始化主题系统 (日间 / 夜间)
    this.initTheme();
    // 5.1 初始化屏幕方向锁定与防晃控制 (平板防晃)
    this.initOrientation();

    // 5.2 初始化电脑端自定义快捷键环境判定与键位映射（仅电脑端启用自定义）
    this.isDesktopShortcuts = this.isDesktopShortcutEnv();
    if (document.body) {
      document.body.setAttribute('data-desktop-shortcuts', this.isDesktopShortcuts ? 'true' : 'false');
    }
    this.customShortcuts = this.loadCustomShortcuts();
    this._recordingShortcutAction = null;

    // 6. DOM 绑定与事件监听
    this.initDOMElements();
    if (typeof OverlayStack !== 'undefined' && typeof OverlayStack.installAutoObserver === 'function') {
      OverlayStack.installAutoObserver();
    }
    this.bindEvents();
    this.initPracticeTools();
    this.initSwipeGestures();

    // 🔊 朗读引擎状态：播放跟踪 + 三档语速 (原生 TTS / Web Speech 双引擎)
    this.speechRate = this.loadSpeechRate();
    this.speaking = false;
    this.speakingKey = null;      // 正在朗读的清洗后文本，用于同一按钮「再次点击=停止」
    this.speakingSource = null;   // 'stem' | 'exam' | 'vocab'，用于点亮对应按钮
    this.speakingVia = '';        // 'native' | 'web' | 'queue-native' | 'queue-web'，回调归属判定
    this.speechToken = 0;         // 递增令牌：让旧朗读的迟到回调全部失效
    this.speechSafetyTimer = null;
    this.cachedSpeechVoice = null;
    this.vocabCardSpeakWord = null;
    // 生词本勾选朗读模式
    this.vocabSelectMode = false;
    this.vocabSelected = new Set();
    this.warmupSpeechVoices();
    this.fontScales = this.loadFontScales();
    this.contentFontScale = this.fontScales.question;
    this.initSpeechRateUI();
    this.initContentFontUI();
    this.initCustomShortcutsUI();
    this.initDesktopLayoutUI();
    this.initSherpaVoiceUI();
    this.initTextSelectSpeak();
    this.updateReciteModeUI();
    const savedImmersive = safeStorage.get('quiz_immersive_mode') === 'true';
    if (savedImmersive) {
      setTimeout(() => this.toggleImmersiveMode(true, false), 100);
    }
    // 安卓原生 TTS 朗读结束/出错的回调入口 (MainActivity 注入调用)
    window.__nativeTtsDone = () => this.handleNativeTtsDone();
    // 离线多音色 TTS (Sherpa-ONNX) 播放完毕/出错回调
    window.__sherpaTtsDone = (ok) => this.handleSherpaTtsDone(ok);
    // 调试：全局 JS 错误进 logcat（原生 onConsoleMessage 转发）
    window.addEventListener('error', (e) => {
      console.error('[js-error]', e.message, '@', e.filename + ':' + e.lineno);
    });
    // 页面退到后台立即停止朗读，避免回到桌面后声音仍在继续；切回前台即时校准考试计时
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.stopSpeaking();
      } else if (this.examSession && this.examSession.view === 'running' && typeof this.syncExamTimerNow === 'function') {
        this.syncExamTimerNow();
      }
    });
    window.addEventListener('pagehide', () => this.stopSpeaking());

    // 7. 一进入软件界面直接刷题
    this.applyScopeAndRender(false, { restorePosition: true });

    // 8. 平滑解散启动页动画，呈现极致丝滑过渡
    this.dismissSplashScreen();

    // 9. 词典按需预热：仅当当前题库包含英文题目内容时，才在首屏稳定后空闲预加载 1.6MB 词典
    this.maybeWarmMarineDict();

    // 9.5 模考断点续考检测：若存在未交卷草稿则友好提示一键恢复
    if (typeof this.maybePromptResumeExamDraft === 'function') {
      setTimeout(() => {
        try { this.maybePromptResumeExamDraft(); } catch (_) {}
      }, 450);
    }

    // 10. 启动 WebDAV 跨网无感同步调度与 iOS 数据备份守护提醒
    if (typeof this.initWebdavAutoSync === 'function') {
      try { this.initWebdavAutoSync(); } catch (_) {}
    }
    if (typeof this.renderIosBackupGuardBanner === 'function') {
      try { this.renderIosBackupGuardBanner(); } catch (_) {}
    }

    // 11. 通知所有已挂载扩展插件：基座初始化就绪
    this.emit('app:init', { app: this });
    safeStorage.notifyQuota(this);
  }

  /**
   * 按需空闲预热轮机/英汉词典：仅当前题库前若干题含英文内容且尚未排期时加载，避免纯中文题库冷启动空耗。
   */
  maybeWarmMarineDict() {
    if (window.MARINE_DICT || this._dictWarmScheduled) return;
    const list = Array.isArray(this.currentList) ? this.currentList : [];
    const limit = Math.min(list.length, 5);
    let hasEnglishSample = false;
    for (let i = 0; i < limit; i++) {
      const q = list[i];
      if (!q) continue;
      const txt = String(q.stem || q.question || '').replace(/<[^>]*>/g, ' ');
      if (/[A-Za-z]{4,}/.test(txt)) {
        hasEnglishSample = true;
        break;
      }
    }
    if (!hasEnglishSample) return;
    this._dictWarmScheduled = true;
    const warmDict = () => {
      try { MarineDictLoader.ensure(); } catch (_) {}
    };
    const isMobileShell = Boolean(
      window.AndroidBridge || window.__SecurityEngine ||
      /Android|HarmonyOS|OpenHarmony/i.test(navigator.userAgent || '') ||
      (document.body && document.body.classList.contains('is-tablet-edition'))
    );
    const delayMs = isMobileShell ? 9000 : 4000;
    const scheduleIdle = () => {
      if (window.MARINE_DICT) return;
      if (typeof document !== 'undefined' && document.hidden) {
        const onVisible = () => {
          if (document.hidden) return;
          document.removeEventListener('visibilitychange', onVisible);
          scheduleIdle();
        };
        document.addEventListener('visibilitychange', onVisible);
        return;
      }
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(warmDict, { timeout: 2500 });
      } else {
        warmDict();
      }
    };
    setTimeout(scheduleIdle, delayMs);
  }

  /**
   * 统一判断题目是否为多选题（兼容缺失 q.type 但 answer 为多选数组/多字母的情形）
   */
  isMultipleQuestion(q) {
    if (!q) return false;
    if (q.type === 'multiple' || q.type === 'indefinite') return true;
    if (!q.type) {
      if (Array.isArray(q.answer) && q.answer.length > 1) return true;
      if (typeof q.answer === 'string' && /^[A-Ha-h](?:[\s,，、;；\/|.\-]*[A-Ha-h])+$/.test(q.answer.trim())) return true;
    }
    return false;
  }

  /**
   * 归一化题目答案（强力支持多选/单选/判断的多形态容错）：
   * 无论传入的是 ['A', 'C']、'A,C'、'A, C'、'A、C'、'CA' 均归一化为大写排序字符串 'AC'；
   * 英文单词（如 True/False）及非字母类型（如文字判断题/填空题）保留去首尾空格的原字符。
   */
  normalizeAnswerKeys(ans) {
    if (ans == null) return '';
    if (Array.isArray(ans)) {
      const allLetters = ans.every(x => /^[A-Za-z]$/.test(String(x || '').trim()));
      if (allLetters) {
        return [...new Set(ans.map(x => String(x).trim().toUpperCase()))].sort().join('');
      }
      return ans.map(x => String(x || '').trim()).join('');
    }
    const str = String(ans).trim();
    if (/^[A-Ha-h](?:[\s,，、;；\/|.\-]*[A-Ha-h])*$/.test(str)) {
      const letters = str.match(/[A-Ha-h]/g);
      if (letters && letters.length > 0) {
        return [...new Set(letters.map(c => c.toUpperCase()))].sort().join('');
      }
    }
    return str.toUpperCase();
  }

  /**
   * 将题目答案或用户选择解析为精确选项键集合（避免将 'FALSE' 拆分为 F/A/L/S/E 单字母）。
   * @param {string|string[]} ans 答案或选择值
   * @returns {Set<string>} 大写选项键集合
   */
  extractAnswerKeySet(ans) {
    const out = new Set();
    if (ans == null) return out;
    if (Array.isArray(ans)) {
      const allLetters = ans.length > 0 && ans.every(x => /^[A-Ha-h]$/.test(String(x || '').trim()));
      if (allLetters) {
        ans.forEach(x => out.add(String(x).trim().toUpperCase()));
      } else {
        ans.forEach(x => {
          const s = String(x || '').trim().toUpperCase();
          if (s) out.add(s);
        });
      }
      return out;
    }
    const str = String(ans).trim();
    if (!str) return out;
    if (/^[A-Ha-h](?:[\s,，、;；\/|.\-]*[A-Ha-h])*$/.test(str)) {
      const letters = str.match(/[A-Ha-h]/g) || [];
      letters.forEach(c => out.add(c.toUpperCase()));
      return out;
    }
    out.add(str.toUpperCase());
    return out;
  }

  /**
   * 解析题目标准答案键（兼容未走导入器归一化的文字型判断题答案如 "False"/"True"/"正确"/"错误" 映射到 A/B 选项键）。
   */
  resolveCanonicalAnswerKeys(q) {
    if (!q) return '';
    const norm = this.normalizeAnswerKeys(q.answer);
    if (!norm) return '';
    const opts = Array.isArray(q.options) ? q.options.filter(o => o && o.key != null) : [];
    if (!opts.length) return norm;
    const optKeys = opts.map(o => String(o.key || '').trim().toUpperCase());
    if (optKeys.includes(norm)) return norm;

    const TRUE_ANS = new Set(['TRUE', 'T', '正确', '对', 'YES', 'Y', '√', '✓', '1']);
    const FALSE_ANS = new Set(['FALSE', 'F', '错误', '错', 'NO', 'N', '×', '✕', '✗', '0']);
    let wantTruth = null;
    if (TRUE_ANS.has(norm)) wantTruth = true;
    else if (FALSE_ANS.has(norm)) wantTruth = false;

    if (wantTruth !== null) {
      const TRUE_OPT_RE = /^(?:正确|对|是|true|yes|right|t|√|✓)$/i;
      const FALSE_OPT_RE = /^(?:错误|错|否|不正确|false|no|wrong|f|×|✕|✗)$/i;
      for (const o of opts) {
        const plain = this.cleanOptionText(o.text || '').trim();
        if (wantTruth && TRUE_OPT_RE.test(plain)) return String(o.key).trim().toUpperCase();
        if (!wantTruth && FALSE_OPT_RE.test(plain)) return String(o.key).trim().toUpperCase();
      }
      for (const o of opts) {
        const plain = this.cleanOptionText(o.text || '').trim().toLowerCase();
        if (wantTruth && (plain === '正确' || plain === '对' || plain === 'true' || (plain.includes('正确') && !plain.includes('不正确')))) {
          return String(o.key).trim().toUpperCase();
        }
        if (!wantTruth && (plain === '错误' || plain === '错' || plain === 'false' || plain.includes('错误') || plain.includes('不正确'))) {
          return String(o.key).trim().toUpperCase();
        }
      }
    }
    return norm;
  }

  /**
   * 统一清空隐形考官抽测进行态与展示态，避免切题/切章/重置后界面滞留旧抽测题。
   */
  clearStealthState() {
    this._activeStealthQuestion = null;
    this._viewingStealthQuestion = null;
  }

  /**
   * 统一检查页面上是否有任何模态弹窗、抽屉或全屏覆盖层处于打开状态。
   * 支持可选配置对象 `{ ignoreHome: true }`：用于在大厅内部唤起全局搜索面板时豁免 `#abyss-home-view` 本身。
   */
  /**
   * 统一检测当前是否打开了任意模态弹窗、全屏功能页或侧边抽屉，用于拦截全局快捷键（委托 OverlayStack 单一事实源）。
   * 支持可选配置对象 `{ ignoreHome: true }`：用于在大厅内部唤起全局搜索面板时豁免 `#abyss-home-view` 本身。
   */
  isAnyModalOrDrawerOpen(opts) {
    return OverlayStack.hasOpen(this, opts);
  }


  // 优雅平滑解散启动页动画，并根据状态引导进入免责声明提示页
  dismissSplashScreen() {
    const splash = document.getElementById('app-splash-screen');
    const noticeScreen = document.getElementById('app-notice-screen');
    
    // 永久免提示权限仅在弹满 2 遍之后且用户主动勾选记住时才生效
    const isPermanentAgreed = safeStorage.get('quiz_notice_permanent_agreed') === 'true';

    // 启动页最短停留时间：桌面端进程已在壳启动期间完成预热，缩短至 180ms 实现秒开；Web/移动端保持 800ms
    const minSplashDuration = window.__QUIZSHELL_DESKTOP__ ? 180 : 800;
    const elapsed = Date.now() - (window._splashStartTime || Date.now());
    const remaining = Math.max(0, minSplashDuration - elapsed);

    setTimeout(() => {
      if (splash && !splash._isDismissed) {
        splash._isDismissed = true;
        splash.classList.add('splash-hiding');
        setTimeout(() => {
          splash.style.display = 'none';
        }, 480);
      }

      // 每次重新启动程序均弹出一遍；弹满 2 遍之后才开放不再提示权限
      if (!isPermanentAgreed && noticeScreen) {
        this.openNoticeScreen();
      }
    }, remaining);
  }

  // 打开使用须知与免责声明提示页
  openNoticeScreen() {
    const noticeScreen = (this.dom && this.dom.appNoticeScreen) || document.getElementById('app-notice-screen');
    if (!noticeScreen) return;

    // 获取历史已经完整阅读并同意过的遍数
    const shownCount = parseInt(safeStorage.get('quiz_notice_shown_count') || '0', 10);
    const rememberWrapper = (this.dom && this.dom.noticeRememberWrapper) || document.getElementById('notice-remember-wrapper');
    const rememberCheckbox = (this.dom && this.dom.noticeRememberCheckbox) || document.getElementById('notice-remember-checkbox');
    const rememberText = (this.dom && this.dom.noticeRememberText) || document.getElementById('notice-remember-text');
    const countBadge = (this.dom && this.dom.noticeCountBadge) || document.getElementById('notice-count-badge');

    if (shownCount < 2) {
      // 🔒 前 2 遍：强制每次启动必读确认，彻底不给“不再提示”权限！
      if (rememberWrapper) rememberWrapper.style.display = 'none';
      if (rememberCheckbox) rememberCheckbox.checked = false;
      if (countBadge) {
        countBadge.style.display = 'flex';
        countBadge.innerHTML = `<span class="badge-tag">必读确认</span><span>第 <strong class="badge-highlight">${shownCount + 1}</strong>/2 遍启动安全声明 · 满 2 遍后开放不再提示权限</span>`;
      }
    } else {
      // 🔓 已弹过 2 遍：正式开放“不再提示”权限！
      if (rememberWrapper) rememberWrapper.style.display = 'flex';
      if (rememberCheckbox) rememberCheckbox.checked = true;
      if (rememberText) rememberText.textContent = '已满 2 遍必读确认，本机记住选择不再提示';
      if (countBadge) countBadge.style.display = 'none';
    }

    noticeScreen.style.display = 'flex';
    noticeScreen.classList.remove('notice-hiding');
    void noticeScreen.offsetWidth; // 触发回流激活动画
    noticeScreen.classList.add('notice-visible');
  }

  // 关闭使用须知与免责声明并进入题库（必须用户主动点击“同意进入题库”）
  dismissNoticeScreen() {
    const noticeScreen = (this.dom && this.dom.appNoticeScreen) || document.getElementById('app-notice-screen');
    if (!noticeScreen) return;

    const shownCount = parseInt(safeStorage.get('quiz_notice_shown_count') || '0', 10);
    const checkbox = (this.dom && this.dom.noticeRememberCheckbox) || document.getElementById('notice-remember-checkbox');

    if (shownCount >= 2) {
      // 已满 2 遍后，若用户勾选了不再提示，则永久记住免弹
      if (checkbox && checkbox.checked) {
        safeStorage.set('quiz_notice_permanent_agreed', 'true');
      }
    }
    // 累计增加已同意遍数，并同步标记快速上手已阅（首次启动不再二次弹窗）
    safeStorage.set('quiz_notice_shown_count', (shownCount + 1).toString());
    safeStorage.set('quiz_onboarding_done', 'true');

    noticeScreen.classList.remove('notice-visible');
    noticeScreen.classList.add('notice-hiding');
    setTimeout(() => {
      noticeScreen.style.display = 'none';
      if (typeof this.maybePromptResumeExamDraft === 'function') {
        try { this.maybePromptResumeExamDraft(); } catch (_) {}
      }
    }, 340);
  }

  // 用户点击“不同意并退出”的处理逻辑（严禁放行进入题库，真正安全退出）
  exitApp() {
    // 1. 若处于 Android 原生 WebView 环境，调用原生 exitApp 退出整个应用
    try {
      if (window.__SecurityEngine && typeof window.__SecurityEngine.exitApp === 'function') {
        window.__SecurityEngine.exitApp();
        return;
      }
    } catch (e) { Diag.push('app', e); }

    // 2. 若处于电脑端 Android 仿真器环境，向父容器发送退出指令
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'ANDROID_SYS_ACTION', action: 'exit' }, '*');
        return;
      }
    } catch (e) { Diag.push('app', e); }

    // 3. 若处于普通浏览器中尝试直接关闭窗口
    try {
      window.close();
    } catch (e) { Diag.push('app', e); }

    // 4. 若无法自动关闭窗口，将通知页替换为明确的阻断提示页，绝不放行进入题库
    const noticeScreen = (this.dom && this.dom.appNoticeScreen) || document.getElementById('app-notice-screen');
    if (noticeScreen) {
      noticeScreen.innerHTML = `
        <div class="notice-ambient-glow"></div>
        <div class="notice-wrapper" style="text-align: center; padding: 36px 20px;">
          <div style="font-size: 2.4rem; margin-bottom: 14px; color: var(--ink-3); display: flex; justify-content: center;"><svg class="ic" aria-hidden="true" style="width: 1em; height: 1em;"><use href="#i-ban"></use></svg></div>
          <h2 style="font-size: 1.3rem; font-weight: 800; margin: 0 0 10px; color: var(--ink);">已退出题库程序</h2>
          <p style="font-size: 0.88rem; color: var(--ink-2); line-height: 1.6; margin-bottom: 24px;">
            您已选择暂不同意《使用须知与免责声明》。<br>必须同意本须知与免责条款方可进入题库备考。
          </p>
          <button onclick="location.reload()" class="notice-confirm-btn" style="width: 100%; justify-content: center;">
            <span>重新阅读并同意进入</span>
          </button>
        </div>
      `;
    }
  }

  // 初始化题库
  initBanks() {
    if (window.QUESTION_BANKS && Array.isArray(window.QUESTION_BANKS) && window.QUESTION_BANKS.length > 0) {
      return window.QUESTION_BANKS;
    }
    if (window.QUESTION_BANK && Array.isArray(window.QUESTION_BANK)) {
      return [{
        id: "default",
        name: "默认题库",
        description: "本地题库练习",
        chapters: [{ id: "default_ch", title: "全部章节", questionCount: window.QUESTION_BANK.length, sections: [] }],
        questions: window.QUESTION_BANK
      }];
    }
    return [];
  }

  // 主题系统管理 (日间 ☀️ / 夜间 🌙)
  syncThemeColorMeta() {
    const meta = document.querySelector('meta[name="theme-color"]');
    const colors = { light: '#f3f7fc', dark: '#08284f' };
    if (meta) meta.setAttribute('content', colors[this.currentTheme] || colors.light);
  }

  initTheme() {
    this.themes = ['light', 'dark'];
    this.themeLabels = {
      light: { icon: 'i-sun', text: '日间' },
      dark: { icon: 'i-moon', text: '夜间' }
    };
    const savedTheme = safeStorage.get('quiz_theme_mode');
    this.currentTheme = this.themes.includes(savedTheme) ? savedTheme : 'light';
    if (savedTheme && savedTheme !== this.currentTheme) safeStorage.set('quiz_theme_mode', this.currentTheme);
    document.body.setAttribute('data-theme', this.currentTheme);
    if (document.documentElement) document.documentElement.setAttribute('data-theme', this.currentTheme);
    this.syncThemeColorMeta();
  }

  setTheme(theme, persist = true) {
    if (!this.themes || !this.themes.includes(theme)) return;
    this.currentTheme = theme;
    document.body.setAttribute('data-theme', theme);
    if (document.documentElement) document.documentElement.setAttribute('data-theme', theme);
    if (persist) safeStorage.set('quiz_theme_mode', theme);
    this.updateThemeButton();
    this.updateOrientationButton();
  }

  toggleTheme(origin) {
    const nextIdx = (this.themes.indexOf(this._uiRequestedTheme || this.currentTheme) + 1) % this.themes.length;
    const theme = this.themes[nextIdx];
    if (!window.AbyssUI?.transitionTheme?.(this, theme, origin?.currentTarget || origin)) this.setTheme(theme);
  }

  updateThemeButton() {
    this.syncThemeColorMeta();
    const info = this.themeLabels[this.currentTheme] || this.themeLabels.light;
    if (this.dom.themeIcon && this.dom.themeIcon.querySelector?.('use')?.getAttribute('href') !== '#' + info.icon) {
      this.dom.themeIcon.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#' + info.icon + '"></use></svg>';
    }
    if (this.dom.themeText && this.dom.themeText.textContent !== info.text) this.dom.themeText.textContent = info.text;
    if (this.dom.themeToggleBtn) {
      this.dom.themeToggleBtn.title = '切换主题，当前：' + info.text;
    }
    // 同步设置中心的主题分段选中态
    document.querySelectorAll('[data-theme-opt]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.themeOpt === this.currentTheme);
    });
    const lobbyButton = document.getElementById('abyss-home-theme-btn');
    if (lobbyButton) {
      lobbyButton.title = '切换主题，当前：' + info.text;
      lobbyButton.setAttribute('aria-label', lobbyButton.title);
      const icon = lobbyButton.querySelector('use');
      if (icon) icon.setAttribute('href', '#' + info.icon);
    }
  }

  // 屏幕方向管理 (平板手持防晃防转：固定横屏 landscape / 固定竖屏 portrait / 自动旋转 auto)
  initOrientation() {
    this.orientations = ['landscape', 'portrait', 'auto'];
    this.orientationLabels = {
      landscape: { icon: 'i-screen-landscape', text: '固定横屏', desc: '已固定为横屏模式（手持防晃）' },
      portrait: { icon: 'i-screen-portrait', text: '固定竖屏', desc: '已固定为竖屏模式（手持防晃）' },
      auto: { icon: 'i-screen-auto', text: '自动旋转', desc: '已恢复自动旋转（跟随平板传感器）' }
    };
    let saved = safeStorage.get('quiz_orientation_lock');
    if (!saved && window.__SecurityEngine && typeof window.__SecurityEngine.getScreenOrientation === 'function') {
      try {
        const nativeSaved = window.__SecurityEngine.getScreenOrientation();
        if (nativeSaved && ['landscape', 'portrait', 'auto'].includes(nativeSaved)) {
          saved = nativeSaved;
        }
      } catch (e) {}
    }
    // 平板环境下默认锁定横屏，避免手持时随意晃动；若布局已选竖屏样式则同步竖屏
    if (!saved) {
      const savedLayout = safeStorage.get('quiz_desktop_layout');
      const isTablet = document.body.classList.contains('is-tablet-edition')
        || (window.matchMedia && window.matchMedia('(min-width: 800px)').matches);
      if (savedLayout === 'portrait' && isTablet) {
        saved = 'portrait';
      } else {
        saved = isTablet ? 'landscape' : 'auto';
      }
    }
    this.currentOrientation = saved;
    this.applyOrientation(this.currentOrientation, false);
  }

  applyOrientation(mode, notify = true) {
    if (!['landscape', 'portrait', 'auto'].includes(mode)) mode = 'auto';
    this.currentOrientation = mode;
    safeStorage.set('quiz_orientation_lock', mode);
    document.body.setAttribute('data-orientation-lock', mode);

    // 1. Android 原生桥接优先应用（调用 Activity.setRequestedOrientation）
    if (window.__SecurityEngine && typeof window.__SecurityEngine.setScreenOrientation === 'function') {
      try {
        window.__SecurityEngine.setScreenOrientation(mode);
      } catch (e) {
        console.warn('Native setScreenOrientation failed:', e);
      }
    }

    // 2. 现代 Web Screen Orientation API 尝试
    if (window.screen && window.screen.orientation) {
      try {
        if (mode === 'landscape' && typeof window.screen.orientation.lock === 'function') {
          window.screen.orientation.lock('landscape').catch(() => {});
        } else if (mode === 'portrait' && typeof window.screen.orientation.lock === 'function') {
          window.screen.orientation.lock('portrait').catch(() => {});
        } else if (typeof window.screen.orientation.unlock === 'function') {
          window.screen.orientation.unlock();
        }
      } catch (e) {}
    }

    this.updateOrientationButton();

    if (notify) {
      const info = this.orientationLabels[mode];
      const tip = info ? info.desc : '屏幕方向已切换';
      if (typeof this.showToast === 'function') {
        this.showToast(tip);
      }
    }
  }

  toggleOrientation() {
    const list = ['landscape', 'portrait', 'auto'];
    const nextIdx = (list.indexOf(this.currentOrientation) + 1) % list.length;
    this.applyOrientation(list[nextIdx], true);
  }

  updateOrientationButton() {
    const labels = this.orientationLabels || {
      landscape: { icon: 'i-screen-landscape', text: '固定横屏', desc: '已固定为横屏模式（手持防晃）' },
      portrait: { icon: 'i-screen-portrait', text: '固定竖屏', desc: '已固定为竖屏模式（手持防晃）' },
      auto: { icon: 'i-screen-auto', text: '自动旋转', desc: '已恢复自动旋转（跟随平板传感器）' }
    };
    const info = labels[this.currentOrientation] || labels.auto;
    const btn = document.getElementById('orientation-toggle-btn');
    const icon = document.getElementById('orientation-toggle-icon');
    if (icon) {
      icon.setAttribute('href', '#' + info.icon);
    }
    if (btn) {
      btn.title = `屏幕方向：${info.text}（点击切换横/竖/自动）`;
      btn.classList.toggle('active', this.currentOrientation !== 'auto');
    }
    // 同步设置抽屉与顶栏布局菜单的方向单选态
    document.querySelectorAll('[data-orientation-opt]').forEach(b => {
      const isActive = b.dataset.orientationOpt === this.currentOrientation;
      b.classList.toggle('active', isActive);
      if (typeof b.setAttribute === 'function') b.setAttribute('aria-pressed', String(isActive));
    });
  }

  // 持久化状态
  loadLastState() {
    return safeStorage.getJSON('quiz_last_state_v5', {});
  }

  restorePracticeRange(bank, state) {
    const chapter = state && bank && (bank.chapters || []).find(ch => String(ch.id) === String(state.chapterId));
    const section = chapter && state.sectionId != null && (chapter.sections || []).find(sec => String(sec.id) === String(state.sectionId));
    this.currentChapterId = chapter ? chapter.id : 'all';
    this.currentSectionId = section ? section.id : null;
    this.currentIndex = state && Number.isInteger(state.index) && state.index >= 0 ? state.index : 0;
    this.filterMode = state && ['wrong', 'favorite'].includes(state.filterMode) ? state.filterMode : 'all';
    this.wrongCountFilter = this.filterMode === 'wrong' && ['1', '2', '3+'].includes(state.wrongCountFilter) ? state.wrongCountFilter : 'all';
  }

  getPracticeProgress(bankId) {
    const id = String(bankId);
    if (!this._practiceProgress) this._practiceProgress = new Map();
    if (!this._practiceProgress.has(id)) {
      const saved = userStoreBridge.read(`progress:${id}`, `quiz_practice_progress_v1_${id}`, {}) || {};
      this._practiceProgress.set(id, { last: saved.last || null, positions: saved.positions || {}, wrongFilters: saved.wrongFilters || {} });
    }
    return this._practiceProgress.get(id);
  }

  getPracticeRangeKey() {
    return JSON.stringify([String(this.currentBankId), String(this.currentChapterId ?? 'all'),
      this.currentSectionId == null ? null : String(this.currentSectionId), this.filterMode,
      this.filterMode === 'wrong' ? this.wrongCountFilter || 'all' : null,
      // 末位恒为 false：盲区练习已移除，保留这一位是为了不改变已保存练习位置的键
      this.currentPlaylistId || null, false]);
  }

  getPracticeChapterKey() {
    return JSON.stringify([String(this.currentChapterId ?? 'all'), this.currentSectionId == null ? null : String(this.currentSectionId)]);
  }

  rememberPracticePosition() {
    if (this._practiceTrail?.length) return;
    const question = this.currentList[this.currentIndex];
    const key = this.getPracticeRangeKey();
    if (!question || this.currentBankId == null || key !== this._renderedPracticeRangeKey) return;
    this.getPracticeProgress(this.currentBankId).positions[key] = {
      questionId: String(question.id), index: this.currentIndex
    };
  }

  saveLastState() {
    if (this._practiceTrail?.length) return;
    if (this._saveLastStateTimer) {
      clearTimeout(this._saveLastStateTimer);
      this._saveLastStateTimer = null;
    }
    if (this.currentBankId == null || this.getPracticeRangeKey() !== this._renderedPracticeRangeKey) return;
    this.rememberPracticePosition();
    const progress = this.getPracticeProgress(this.currentBankId);
    if (this.filterMode === 'wrong') progress.wrongFilters[this.getPracticeChapterKey()] = this.wrongCountFilter;
    if (['all', 'wrong', 'favorite'].includes(this.filterMode)) {
      progress.last = {
        chapterId: this.currentChapterId,
        sectionId: this.currentSectionId,
        filterMode: this.filterMode,
        wrongCountFilter: this.wrongCountFilter,
        index: this.currentIndex
      };
    }
    userStoreBridge.write(`progress:${this.currentBankId}`, progress, `quiz_practice_progress_v1_${this.currentBankId}`);
    safeStorage.setJSON('quiz_last_state_v5', {
      chapterId: 'all', sectionId: null, index: 0,
      ...progress.last,
      bankId: this.currentBankId,
    });
  }

  /**
   * 防抖持久化最近阅读进度，避免连续快速切题时同步阻塞 localStorage 写入。
   */
  scheduleSaveLastState() {
    if (this._practiceTrail?.length) return;
    this.rememberPracticePosition();
    if (this._saveLastStateTimer) clearTimeout(this._saveLastStateTimer);
    this._saveLastStateTimer = setTimeout(() => {
      this._saveLastStateTimer = null;
      this.saveLastState();
    }, 1000);
  }

  /**
   * 立即冲盘挂起的进度位置记录（仅在存在未落盘防抖任务时执行）。
   */
  flushLastState() {
    if (this._saveLastStateTimer) {
      clearTimeout(this._saveLastStateTimer);
      this._saveLastStateTimer = null;
      this.saveLastState();
    }
  }

  /**
   * 按需懒加载指定题库的全部学习状态（答题/收藏/错题频次/笔记/病因/题单/置信度/FSRS），
   * 避免运行期新导题库或重装题库未初始化内存 Map 时被持久化刷新误覆写为空对象。
   */
  loadBankData(bankId, opts = {}) {
    if (bankId == null || bankId === '') return false;
    const bid = bankId;
    const force = Boolean(opts && opts.force);
    const hasOwn = (obj, k) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, k));
    const readPlainObj = (storeKey, lsKey) => {
      const val = userStoreBridge.read(storeKey, lsKey, {});
      return (val && typeof val === 'object' && !Array.isArray(val)) ? val : {};
    };

    if (!this.userAnswersMap) this.userAnswersMap = {};
    if (!this.userFavoritesMap) this.userFavoritesMap = {};
    if (!this.wrongCountsMap) this.wrongCountsMap = {};
    if (!this.userNotesMap) this.userNotesMap = {};
    if (!this.userCausesMap) this.userCausesMap = {};
    if (!this.userPlaylistsMap) this.userPlaylistsMap = {};
    if (!this.userFsrsMap) this.userFsrsMap = {};

    if (force || !hasOwn(this.userAnswersMap, bid)) {
      this.userAnswersMap[bid] = readPlainObj(`answers:${bid}`, `quiz_answers_v2_${bid}`);
    }
    if (force || !hasOwn(this.userFavoritesMap, bid)) {
      this.userFavoritesMap[bid] = readPlainObj(`favorites:${bid}`, `quiz_favorites_v2_${bid}`);
    }
    if (force || !hasOwn(this.wrongCountsMap, bid)) {
      this.wrongCountsMap[bid] = readPlainObj(`wrong_counts:${bid}`, `quiz_wrong_counts_v1_${bid}`);
    }
    if (force || !hasOwn(this.userNotesMap, bid)) {
      this.userNotesMap[bid] = readPlainObj(`notes:${bid}`, `quiz_notes_v1_${bid}`);
    }
    if (force || !hasOwn(this.userCausesMap, bid)) {
      this.userCausesMap[bid] = readPlainObj(`wrong_causes:${bid}`, `quiz_wrong_causes_v1_${bid}`);
    }
    if (force || !hasOwn(this.userPlaylistsMap, bid)) {
      const pl = userStoreBridge.read(`playlists:${bid}`, `quiz_playlists_v1_${bid}`, []);
      this.userPlaylistsMap[bid] = Array.isArray(pl) ? pl : [];
    }
    if (force || !hasOwn(this.userFsrsMap, bid)) {
      this.userFsrsMap[bid] = readPlainObj('fsrs:'+bid, 'quiz_fsrs_v1_'+bid);
      this.recoverStudyCards(bid);
    }
    this.applyBankSyncDeletions(bid);

    // 智能迁移兼容：老用户已有答错记录但未初始化错题频次时，默认标记为错 1 次
    const currentBankAnswers = this.userAnswersMap[bid] || {};
    let hasMigration = false;
    Object.keys(currentBankAnswers).forEach(qId => {
      const rec = currentBankAnswers[qId];
      if (rec && rec.answered && !rec.isCorrect) {
        if (!this.wrongCountsMap[bid][qId] || this.wrongCountsMap[bid][qId] < 1) {
          this.wrongCountsMap[bid][qId] = (typeof rec.wrongCount === 'number' && rec.wrongCount > 0) ? rec.wrongCount : 1;
          hasMigration = true;
        }
      }
    });
    if (hasMigration) {
      this.flushSaveBankWrongCounts(bid);
    }
    return true;
  }

