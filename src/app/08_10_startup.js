// [分片→app.js] 启动阶段依赖与顺序，状态写入所属领域｜只改分片；改完 npm run build:app
class QuizStartup {
  static restoreBank(app, state) {
    // 1. 初始化题库数据
    state.bank.banks = app.initBanks();

    // 2. 状态恢复
    const lastState = app.loadLastState();
    const matchedBank = app.banks.find(b => String(b.id) === String(lastState.bankId));
    state.bank.currentBankId = matchedBank ? matchedBank.id : (app.banks[0] ? app.banks[0].id : null);
    app.restorePracticeRange(app.getCurrentBank(), matchedBank ? lastState : null);
  }

  static prepareSession(app, state, storage) {
    // 全真模考：组卷配置、记录筛选与考试会话 (交卷后保存完整模考快照与错题记录)
    state.exam.examConfig = app.loadExamConfig();
    state.exam.examSession = null;
    state.exam.examSetupActiveTab = 'setup';
    state.exam.examHistoryFilter = 'all';
    state.exam.examResultListFilter = 'wrong';

    // 随机乱序练习、选项乱序与答题卡搜索状态
    state.practice.practiceShuffle = storage.get('quiz_practice_shuffle') === 'true';
    state.practice.optionShuffle = storage.get('quiz_option_shuffle') === 'true';
    const analysisMode = storage.get('quiz_practice_analysis_mode_v1');
    state.practice.practiceAnalysisMode = ['always', 'manual'].includes(analysisMode) ? analysisMode : 'wrong';
    state.practice._practiceOptionOrderCache = new Map();
    state.practice._twinExpanded = false;
    state.practice._currentRenderedTwinQKey = null;
    state.practice._currentTwinPair = null;
    state.search.sheetSearchQuery = '';
    state.search.sheetSearchScope = 'current';
    state.search._searchSeq = 0;
    state.search._searchDebounceTimer = null;
    state.search._searchIndex = null;
    state.search._searchIndexBankId = null;

    // 题目笔记
    state.bank.userNotesMap = {};
    state.ui.currentNoteQuestionId = null;
  }

  static prepareVocabulary(app, state, storage) {
    // 英语题库专属：题目汉译、答案翻译与生词本
    state.ui.showEnglishTranslation = storage.get('quiz_show_english_trans') !== 'false';
    state.ui.hideReciteOptionTrans = storage.get('quiz_hide_recite_opt_trans') === 'true';
    state.vocab.userVocabList = app.loadUserVocab();
    state.vocab.vocabReciteIndex = 0;
    state.vocab.vocabCardRevealed = false;
    state.vocab.vocabFilter = 'all';
    state.vocab.vocabActiveTab = 'card';
    // 生词本 SRS 记忆调度与队列：due 到期优先，其次新词，最后已安排未来复习的
    state.vocab.vocabReciteQueue = [];
    state.vocab.vocabRecitePos = 0;
    // 生词本列表排序与标签筛选：'added' | 'alpha' | 'mastery' | 'due' | 'freq'；'' = 全部标签
    state.vocab.vocabSort = 'added';
    state.vocab.vocabTagFilter = '';
    // 生词本自测（拼写/听音拼写/英译中/中译英）
    state.vocab.vocabTest = null;
    state.vocab.addWordAutoMeaning = '';   // 加词弹窗中上次词典自动带出的释义，用于判断能否覆盖输入框
    state.vocab.addWordLookupTimer = null;
  }

  static preparePractice(app, state, storage) {
    // 3. 用户作答、收藏与错题统计 (按题库隔离存储)
    state.ui.hideRecordsMode = storage.get('quiz_hide_records_mode') === 'true';
    state.practice.isReciteMode = storage.get('quiz_recite_mode') === 'true';
    state.practice.reciteClozeMode = false;
    state.practice.autoNextCorrect = storage.get('quiz_ur_auto_next_correct') !== 'false';
    state.practice._practiceAdvanceTimer = null;
    state.practice.reciteRevealedKeys = {};
    state.practice.sessionRetriedMap = {};
    state.practice.revealedRecordsMap = {};
    state.practice.showAllWrongRecords = false; // 错题模式统一显示历史记录，翻题和切换范围时保持
    state.bank.wrongCountsMap = {};
    state.bank.userAnswersMap = {};
    state.bank._answerSummaries = new WeakMap();
    state.bank.userFavoritesMap = {};
    // 阶段二：错题病因与孪生缓存
    state.bank.userCausesMap = {};
    state.practice.causeFilterMode = 'all'; // 错题模式二级病因筛选：'all' | 'concept' | 'unmemorized' | 'careless' | 'unassigned'
    state.bank._twinCache = new TwinQuestionIndex(_TWIN_OPPOSITES);
    state.ui._pinnedImgState = {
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
    state.practice._wrongCauseCounts = { all: 0, concept: 0, unmemorized: 0, careless: 0, unassigned: 0 };
    // 题单、记忆调度与隐形考官
    state.bank.userPlaylistsMap = {}; // 按题库存储题单
    state.practice.currentPlaylistId = null; // 当前正在练习的题单 ID
    state.bank.userFsrsMap = {}; // T3: 按题库存储 FSRS-4.5 记忆状态卡片
    state.exam.examPlanConfig = app.loadExamPlanConfig();
    state.exam.stealthExamEnabled = storage.get('quiz_stealth_exam_enabled') !== 'false';
    state.exam.stealthExamInterval = parseInt(storage.get('quiz_stealth_exam_interval') || '10', 10);
    state.exam._stealthStreak = 0;
    state.exam._activeStealthQuestion = null;
  }

  static loadRecords(app, state) {
    // 📊 学习统计与每日打卡 (全局跨题库，按日聚合)
    state.stats.dailyStatsMap = app.loadDailyStats();
    state.stats.dailyGoal = app.loadDailyGoal();
    const goalTime = Number(safeStorage.get('quiz_daily_goal_updated_at_v1'));
    state.stats.dailyGoalUpdatedAt = Number.isSafeInteger(goalTime) && goalTime > 0 ? goalTime : 0;
    app.loadAllData();

    // 4. 当前题库题目衍生列表
    state.practice.currentList = [];
  }

  static mountControls(app, state) {
    // 5. 初始化主题系统 (日间 / 夜间)
    app.initTheme();
    // 5.1 初始化屏幕方向锁定与防晃控制 (平板防晃)
    app.initOrientation();

    // 5.2 初始化电脑端自定义快捷键环境判定与键位映射（仅电脑端启用自定义）
    state.ui.isDesktopShortcuts = app.isDesktopShortcutEnv();
    if (document.body) {
      document.body.setAttribute('data-desktop-shortcuts', app.isDesktopShortcuts ? 'true' : 'false');
    }
    state.ui.customShortcuts = app.loadCustomShortcuts();
    state.ui._recordingShortcutAction = null;

    // 6. DOM 绑定与事件监听
    app.initDOMElements();
    if (typeof OverlayStack !== 'undefined' && typeof OverlayStack.installAutoObserver === 'function') {
      OverlayStack.installAutoObserver();
    }
    app.bindEvents();
    app.initPracticeTools();
    app.initSwipeGestures();
  }

  static connectSpeech(app, state, storage) {
    // 🔊 朗读引擎状态：播放跟踪 + 三档语速 (原生 TTS / Web Speech 双引擎)
    state.speech.speechRate = app.loadSpeechRate();
    state.speech.speaking = false;
    state.speech.speakingKey = null;      // 正在朗读的清洗后文本，用于同一按钮「再次点击=停止」
    state.speech.speakingSource = null;   // 'stem' | 'exam' | 'vocab'，用于点亮对应按钮
    state.speech.speakingVia = '';        // 'native' | 'web' | 'queue-native' | 'queue-web'，回调归属判定
    state.speech.speechToken = 0;         // 递增令牌：让旧朗读的迟到回调全部失效
    state.speech.speechSafetyTimer = null;
    state.speech.cachedSpeechVoice = null;
    state.speech.vocabCardSpeakWord = null;
    // 生词本勾选朗读模式
    app.vocabSelectMode = false;
    app.vocabSelected = new Set();
    app.warmupSpeechVoices();
    app.fontScales = app.loadFontScales();
    app.contentFontScale = app.fontScales.question;
    app.initSpeechRateUI();
    app.initContentFontUI();
    app.initCustomShortcutsUI();
    app.initDesktopLayoutUI();
    app.initSherpaVoiceUI();
    app.initTextSelectSpeak();
    app.updateReciteModeUI();
    const savedImmersive = storage.get('quiz_immersive_mode') === 'true';
    if (savedImmersive) {
      setTimeout(() => app.toggleImmersiveMode(true, false), 100);
    }
    // 安卓原生 TTS 朗读结束/出错的回调入口 (MainActivity 注入调用)
    window.__nativeTtsDone = () => app.handleNativeTtsDone();
    // 离线多音色 TTS (Sherpa-ONNX) 播放完毕/出错回调
    window.__sherpaTtsDone = (ok) => app.handleSherpaTtsDone(ok);
    // 调试：全局 JS 错误进 logcat（原生 onConsoleMessage 转发）
    window.addEventListener('error', (e) => {
      console.error('[js-error]', e.message, '@', e.filename + ':' + e.lineno);
    });
    // 页面退到后台立即停止朗读，避免回到桌面后声音仍在继续；切回前台即时校准考试计时
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        app.stopSpeaking();
      } else if (app.examSession && app.examSession.view === 'running' && typeof app.syncExamTimerNow === 'function') {
        app.syncExamTimerNow();
      }
    });
    window.addEventListener('pagehide', () => app.stopSpeaking());
  }

  static renderAndResume(app) {
    // 7. 一进入软件界面直接刷题
    app.applyScopeAndRender(false, { restorePosition: true });

    // 8. 平滑解散启动页动画，呈现极致丝滑过渡
    app.dismissSplashScreen();

    // 9. 词典按需预热：仅当当前题库包含英文题目内容时，才在首屏稳定后空闲预加载 1.6MB 词典
    app.maybeWarmMarineDict();

    // 9.5 模考断点续考检测：若存在未交卷草稿则友好提示一键恢复
    if (typeof app.maybePromptResumeExamDraft === 'function') {
      setTimeout(() => {
        try { app.maybePromptResumeExamDraft(); } catch (_) {}
      }, 450);
    }

    // 10. 启动 WebDAV 跨网无感同步调度与 iOS 数据备份守护提醒
    if (typeof app.initWebdavAutoSync === 'function') {
      try { app.initWebdavAutoSync(); } catch (_) {}
    }
    if (typeof app.renderIosBackupGuardBanner === 'function') {
      try { app.renderIosBackupGuardBanner(); } catch (_) {}
    }
  }
}
