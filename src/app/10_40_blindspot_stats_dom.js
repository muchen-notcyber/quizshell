// [分片→app.js] 章节盲区统计、每日打卡与连续天数、笔记存取、题库显示名、initDOMElements｜只改分片；改完 npm run build:app
  // ================= 章节盲区统计：未作答比例，用于章节列表的盲区徽标 =================

  calcChapterBlindspotStats(bank, chId) {
    if (!bank || !Array.isArray(bank.questions)) return { total: 0, untouched: 0, pctUntouched: 0 };
    const answers = this.userAnswersMap[bank.id] || {};
    const chQuestions = bank.questions.filter(q => String(q.chapterId) === String(chId));
    const total = chQuestions.length;
    let untouched = 0;
    chQuestions.forEach(q => {
      const ans = answers[q.id];
      if (!ans || !ans.answered) untouched++;
    });
    const pctUntouched = total > 0 ? Math.round((untouched / total) * 100) : 0;
    return { total, untouched, pctUntouched };
  }

  /**
   * 获取题库总题数，兼容已卸载正文的轻量占位题库 (_lazyStub)。
   * @param {Object} bank 题库对象
   * @returns {number} 题库总题数
   */
  getBankQuestionCount(bank) {
    if (!bank) return 0;
    if (Array.isArray(bank.questions) && !bank._lazyStub) return bank.questions.length;
    return Number(bank.questionCount) || 0;
  }

  getCurrentBank() {
    let bank = this.banks.find(b => String(b.id) === String(this.currentBankId));
    if (!bank && this.banks.length > 0) {
      bank = this.banks[0];
      if (bank && bank.id != null) this.currentBankId = bank.id;
    }
    return bank;
  }

  getCurrentBankAnswers() {
    const bid = this.currentBankId;
    if (!this.userAnswersMap) this.userAnswersMap = {};
    if (!Object.prototype.hasOwnProperty.call(this.userAnswersMap, bid)) {
      if (bid != null && bid !== '') this.loadBankData(bid);
      if (!Object.prototype.hasOwnProperty.call(this.userAnswersMap, bid)) {
        this.userAnswersMap[bid] = {};
      }
    }
    return this.userAnswersMap[bid];
  }

  getCurrentBankFavorites() {
    const bid = this.currentBankId;
    if (!this.userFavoritesMap) this.userFavoritesMap = {};
    if (!Object.prototype.hasOwnProperty.call(this.userFavoritesMap, bid)) {
      if (bid != null && bid !== '') this.loadBankData(bid);
      if (!Object.prototype.hasOwnProperty.call(this.userFavoritesMap, bid)) {
        this.userFavoritesMap[bid] = {};
      }
    }
    return this.userFavoritesMap[bid];
  }

  // ================= 📝 题目笔记数据 =================
  getCurrentBankNotes(bankId = this.currentBankId) {
    const bid = bankId;
    if (!this.userNotesMap) this.userNotesMap = {};
    if (!Object.prototype.hasOwnProperty.call(this.userNotesMap, bid)) {
      if (bid != null && bid !== '') this.loadBankData(bid);
      if (!Object.prototype.hasOwnProperty.call(this.userNotesMap, bid)) {
        this.userNotesMap[bid] = {};
      }
    }
    return this.userNotesMap[bid];
  }

  getQuestionNote(qId) {
    if (!qId) return null;
    const notes = this.getCurrentBankNotes();
    const note = notes[qId];
    return note && typeof note.text === 'string' && note.text.trim() ? note : null;
  }

  saveBankNotes(bankId) {
    this._scheduleBankSaveTimer('_saveNotesTimers', bankId, this.flushSaveBankNotes);
  }

  flushSaveBankNotes(bankId) {
    if (!bankId) bankId = this.currentBankId;
    this._clearBankSaveTimer('_saveNotesTimers', bankId);
    if (!bankId || !this.userNotesMap || !Object.prototype.hasOwnProperty.call(this.userNotesMap, bankId)) return;
    const notesObj = this.userNotesMap[bankId] || {};
    if (window.ShellUserStore && typeof window.ShellUserStore.set === 'function') {
      window.ShellUserStore.set(`notes:${bankId}`, notesObj, `quiz_notes_v1_${bankId}`);
    } else {
      safeStorage.set(`quiz_notes_v1_${bankId}`, JSON.stringify(notesObj));
    }
    if (typeof this.markSyncDirty === 'function') this.markSyncDirty(bankId, 'notes');
  }

  // ================= 📊 学习统计与每日打卡数据 (全局跨题库) =================
  getTodayKey() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  loadDailyStats() {
    const obj = userStoreBridge.read('daily_stats:global', 'quiz_daily_stats_v1', {});
    return this.sanitizeDailyStats(obj);
  }

  loadDailyGoal() {
    const n = parseInt(safeStorage.get('quiz_daily_goal_v1') || '30', 10);
    if (Number.isFinite(n) && n >= 0 && n <= 1000) return n;
    return 30;
  }

  saveDailyGoal() {
    safeStorage.set('quiz_daily_goal_v1', String(this.dailyGoal));
  }

  // 每次平时作答判分后调用（模考作答不走此处，避免与模考成绩重复计量）
  recordDailyStat(isCorrect) {
    const key = this.getTodayKey();
    if (!this._dailyStatsSource) {
      // Each running app instance writes its own cumulative counter.
      const uuid = globalThis.crypto?.randomUUID?.() ||
        Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      this._dailyStatsSource = 'session-' + uuid;
    }
    let rec = this.dailyStatsMap[key];
    if (!rec?.sources) {
      const legacy = this.sanitizeDailyStatCounts(rec);
      rec = this.dailyStatsMap[key] = { ...legacy, legacy, sources: Object.create(null) };
    }
    const source = this._dailyStatsSource;
    const counts = rec.sources[source] || (rec.sources[source] = { a: 0, c: 0 });
    counts.a += 1;
    rec.a += 1;
    if (isCorrect) {
      counts.c += 1;
      rec.c += 1;
    }
    this.saveDailyStats();
    if (typeof this.noteAnswerForBackupGuard === 'function') this.noteAnswerForBackupGuard();
  }

  saveDailyStats() {
    if (this._saveDailyStatsTimer) clearTimeout(this._saveDailyStatsTimer);
    this._saveDailyStatsTimer = setTimeout(() => {
      this.flushSaveDailyStats();
    }, 1200);
  }

  flushSaveDailyStats() {
    if (this._saveDailyStatsTimer) {
      clearTimeout(this._saveDailyStatsTimer);
      this._saveDailyStatsTimer = null;
    }
    userStoreBridge.write('daily_stats:global', this.dailyStatsMap || {}, 'quiz_daily_stats_v1');
    if (typeof this.markSyncDirty === 'function') this.markSyncDirty(this.currentBankId || null, 'dailyStats');
  }

  // 连续打卡天数：口径 A —— 设为目标时当日达标(a >= goal)计入，关闭目标时当日有做题(a > 0)计入；今天未达标则从昨天起算
  calcStreak() {
    const map = this.dailyStatsMap || {};
    const goal = Number(this.dailyGoal) || 0;
    const keyOf = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    const has = (k) => {
      const r = map[k];
      if (!r || !(r.a > 0)) return false;
      return goal > 0 ? r.a >= goal : true;
    };
    const cur = new Date();
    if (!has(keyOf(cur))) cur.setDate(cur.getDate() - 1);
    let streak = 0;
    while (has(keyOf(cur)) && streak < 3650) {
      streak++;
      cur.setDate(cur.getDate() - 1);
    }
    return streak;
  }

  sanitizeDailyStatCounts(record, allowLegacyRemainder = false) {
    const count = value => {
      const number = Number(value);
      return Number.isFinite(number) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(number))) : 0;
    };
    const a = count(record?.a);
    const c = count(record?.c);
    return { a, c: allowLegacyRemainder ? c : Math.min(a, c) };
  }

  dailyStatWithSources(legacy, sources) {
    const total = { ...legacy };
    Object.values(sources).forEach(counts => {
      total.a += counts.a;
      total.c += counts.c;
    });
    return { ...this.sanitizeDailyStatCounts(total), legacy, sources };
  }

  sanitizeDailyStats(obj) {
    const out = {};
    Object.keys(obj || {}).forEach(k => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return;
      const r = obj[k];
      const sources = Object.create(null);
      Object.keys(r?.sources || {}).forEach(id => {
        if (!/^session-[a-z0-9-]{1,64}$/.test(id)) return;
        const counts = this.sanitizeDailyStatCounts(r.sources[id]);
        if (counts.a) sources[id] = counts;
      });
      const record = Object.keys(sources).length
        ? this.dailyStatWithSources(this.sanitizeDailyStatCounts(r.legacy, true), sources)
        : this.sanitizeDailyStatCounts(r);
      if (record.a) out[k] = record;
    });
    return out;
  }

  mergeDailyStats(local, remote) {
    const result = this.sanitizeDailyStats(local);
    const maxCounts = (left, right) => ({ a: Math.max(left.a, right.a), c: Math.max(left.c, right.c) });
    Object.entries(this.sanitizeDailyStats(remote)).forEach(([day, incoming]) => {
      const current = result[day];
      if (!current) {
        result[day] = incoming;
      } else if (current.sources && incoming.sources) {
        const sources = current.sources;
        Object.entries(incoming.sources).forEach(([id, counts]) => {
          sources[id] = sources[id] ? maxCounts(sources[id], counts) : counts;
        });
        result[day] = this.dailyStatWithSources(maxCounts(current.legacy, incoming.legacy), sources);
      } else if (current.sources || incoming.sources) {
        const detail = current.sources ? current : incoming;
        const aggregate = current.sources ? incoming : current;
        // An old client may have received these answers already. Keep only
        // the excess above the detailed total as unidentified history.
        const legacy = {
          a: detail.legacy.a + Math.max(0, aggregate.a - detail.a),
          c: detail.legacy.c + Math.max(0, aggregate.c - detail.c)
        };
        result[day] = this.dailyStatWithSources(legacy, detail.sources);
      } else {
        result[day] = maxCounts(current, incoming);
      }
    });
    return result;
  }

  // 仅用于显示。保留来源中的版本、年度和教师名，未知结构不截断。
  getBankDisplayName(bank) {
    if (!bank) return { title: '题库练习', detail: '', full: '' };
    const full = String(bank.name || bank.shortName || '未命名题库').trim();
    const subject = full.match(/轮机英语|船舶辅机|精通急救/);
    const parts = full.match(/^(.+?)\s*[（(]([^()（）]+)[）)]$/);
    const title = String(bank.shortName || '').trim() || subject?.[0] || parts?.[1] || full;
    let detail = full.replace(title, ' · ').replace(/[()（）_·｜|]+/g, ' · ')
      .replace(/(?:\s*·\s*)+/g, ' · ').replace(/^[\s·-]+|[\s·-]+$/g, '');
    if (bank.version && !full.includes(String(bank.version))) {
      detail = [detail, String(bank.version)].filter(Boolean).join(' · ');
    }
    return { title, detail, full };
  }

  getBankShortName(bank) {
    return this.getBankDisplayName(bank).title;
  }

  // DOM 绑定
  initDOMElements() {
    this.dom = {
      // 头部
      bankSelectorBtn: document.getElementById('bank-selector-btn'),
      currentBankNameTag: document.getElementById('current-bank-name-tag'),
      scopeBadge: document.getElementById('scope-badge'),
      scopeTitle: document.getElementById('scope-title'),
      scopeChangeBtn: document.getElementById('scope-change-btn'),
      filterAllBtn: document.getElementById('filter-all'),
      filterWrongBtn: document.getElementById('filter-wrong'),
      filterFavBtn: document.getElementById('filter-favorite'),
      themeToggleBtn: document.getElementById('theme-toggle-btn'),
      themeIcon: document.getElementById('theme-icon'),
      themeText: document.getElementById('theme-text'),
      compactProgressBar: document.getElementById('compact-progress-bar'),

      // 📊 学习统计页与新手引导
      statsScreen: document.getElementById('stats-screen'),
      statsBody: document.getElementById('stats-body'),
      statsCloseBtn: document.getElementById('stats-close-btn'),
      drawerStatsCard: document.getElementById('drawer-stats-card'),
      settingsActStats: document.getElementById('settings-act-stats'),
      settingsActOnboarding: document.getElementById('settings-act-onboarding'),
      onboardingScreen: document.getElementById('onboarding-screen'),
      onboardingTrack: document.getElementById('onboarding-track'),
      onboardingDots: document.getElementById('onboarding-dots'),
      onboardingDoneBtn: document.getElementById('onboarding-done-btn'),
      onboardingDoneText: document.getElementById('onboarding-done-text'),

      // 英语生词本与题干对照元素
      drawerVocabCard: document.getElementById('drawer-vocab-card'),
      drawerVocabBtn: document.getElementById('drawer-vocab-btn'),
      drawerVocabBadge: document.getElementById('drawer-vocab-badge'),
      filterVocabBtn: document.getElementById('filter-vocab-btn'),
      headerVocabBadge: document.getElementById('header-vocab-badge'),
      toggleStemTransBtn: document.getElementById('toggle-stem-trans-btn'),
      toggleReciteOptTransBtn: document.getElementById('toggle-recite-opt-trans-btn'),
      reciteOptTransIcon: document.getElementById('recite-opt-trans-icon'),
      reciteOptTransText: document.getElementById('recite-opt-trans-text'),
      stemTransBox: document.getElementById('stem-translation-box'),
      stemTransText: document.getElementById('stem-trans-text'),
      stemTransBadge: document.getElementById('stem-trans-badge'),
      stemTransHideBtn: document.getElementById('stem-trans-hide-btn'),
      vocabModalOverlay: document.getElementById('vocab-modal-overlay'),
      closeVocabModalBtn: document.getElementById('close-vocab-modal-btn'),
      vocabTotalPill: document.getElementById('vocab-total-pill'),
      vocabMyCount: document.getElementById('vocab-my-count'),
      addCustomVocabBtn: document.getElementById('add-custom-vocab-btn'),
      vocabTabCardBtn: document.getElementById('vocab-tab-card-btn'),
      vocabTabListBtn: document.getElementById('vocab-tab-list-btn'),
      vocabViewCard: document.getElementById('vocab-view-card'),
      vocabViewList: document.getElementById('vocab-view-list'),
      vocabCardBox: document.getElementById('vocab-card-box'),
      vocabSearchInput: document.getElementById('vocab-search-input'),
      vocabListContainer: document.getElementById('vocab-list-container'),
      vocabTabTestBtn: document.getElementById('vocab-tab-test-btn'),
      vocabViewTest: document.getElementById('vocab-view-test'),
      vocabTestBox: document.getElementById('vocab-test-box'),
      vocabSortSelect: document.getElementById('vocab-sort-select'),
      vocabTagChipRow: document.getElementById('vocab-tag-chip-row'),
      vocabTagDialog: document.getElementById('vocab-tag-dialog'),
      vocabTagSubtitle: document.getElementById('vocab-tag-subtitle'),
      vocabTagList: document.getElementById('vocab-tag-list'),
      vocabTagInput: document.getElementById('vocab-tag-input'),
      vocabTagConfirmBtn: document.getElementById('vocab-tag-confirm-btn'),
      vocabTagCancelBtn: document.getElementById('vocab-tag-cancel-btn'),
      addWordDialog: document.getElementById('add-word-dialog'),
      inputWord: document.getElementById('input-word'),
      inputMeaning: document.getElementById('input-meaning'),
      cancelAddWordBtn: document.getElementById('cancel-add-word-btn'),
      confirmAddWordBtn: document.getElementById('confirm-add-word-btn'),

      // 核心卡片
      cardContainer: document.getElementById('card-container'),
      emptyState: document.getElementById('empty-state'),
      practiceQuestionMeta: document.getElementById('practice-question-meta'),
      practiceMore: document.getElementById('practice-more'),
      practiceStealthTag: document.getElementById('practice-stealth-tag'),
      practiceOriginalNumber: document.getElementById('practice-original-number'),
      typeTag: document.getElementById('type-tag'),
      idxTag: document.getElementById('idx-tag'),
      practiceShortNumber: document.getElementById('practice-short-number'),
      compactProgressText: document.getElementById('compact-progress-text'),
      // 阶段三：置信度、隐形考官、错题卡导出 DOM 节点
      questionCardExportBtn: document.getElementById('question-card-export-btn'),
      exportMistakeCardBtn: document.getElementById('export-mistake-card-btn'),
      wrongCardModal: document.getElementById('wrong-card-modal'),
      wrongCardCanvas: document.getElementById('wrong-card-canvas'),
      wrongCardLoading: document.getElementById('wrong-card-loading'),
      wrongCardCopyBtn: document.getElementById('wrong-card-copy-btn'),
      wrongCardDownloadBtn: document.getElementById('wrong-card-download-btn'),
      wrongCardCloseBtn: document.getElementById('wrong-card-close-btn'),
      settingStealthExamToggle: document.getElementById('setting-stealth-exam-toggle'),
      settingStealthIntervalSelect: document.getElementById('setting-stealth-interval-select'),
      toggleReciteBtn: document.getElementById('toggle-recite-btn'),
      reciteIcon: document.getElementById('recite-icon'),
      reciteText: document.getElementById('recite-text'),
      toggleImmersiveBtn: document.getElementById('toggle-immersive-btn'),
      toggleImmersiveDropdownBtn: document.getElementById('toggle-immersive-dropdown-btn'),
      immersiveModeText: document.getElementById('immersive-mode-text'),
      toggleReciteClozeBtn: document.getElementById('toggle-recite-cloze-btn'),
      reciteClozeText: document.getElementById('recite-cloze-text'),
      toggleHideRecordsBtn: document.getElementById('toggle-hide-records-btn'),
      hideRecordsIcon: document.getElementById('hide-records-icon'),
      hideRecordsText: document.getElementById('hide-records-text'),
      hideRecordsBanner: document.getElementById('hide-records-banner'),
      hideRecordsBannerMsg: document.getElementById('hide-records-banner-msg'),
      hideRecordsRestoreBtn: document.getElementById('hide-records-restore-btn'),
      questionMoreBtn: document.getElementById('question-more-btn'),
      questionFavBtn: document.getElementById('question-fav-btn'),
      favIcon: document.getElementById('fav-icon'),
      favText: document.getElementById('fav-text'),
      questionNoteBtn: document.getElementById('question-note-btn'),
      noteIcon: document.getElementById('note-icon'),
      noteText: document.getElementById('note-text'),
      speakStemBtn: document.getElementById('speak-stem-btn'),
      textSelectTransCard: document.getElementById('text-select-trans-card'),
      noteModal: document.getElementById('note-modal'),
      noteTextarea: document.getElementById('note-textarea'),
      noteCharCount: document.getElementById('note-char-count'),
      noteDeleteBtn: document.getElementById('note-delete-btn'),
      noteHeaderDeleteBtn: document.getElementById('note-header-delete-btn'),
      noteCancelBtn: document.getElementById('note-cancel-btn'),
      noteSaveBtn: document.getElementById('note-save-btn'),
      questionTitle: document.getElementById('question-title'),
      optionsList: document.getElementById('options-list'),
      submitBtnWrap: document.getElementById('submit-btn-wrap'),
      multiSubmitBtn: document.getElementById('multi-submit-btn'),

      // 解析卡片与重做
      analysisPanel: document.getElementById('analysis-panel'),
      resultBannerWrap: document.getElementById('result-banner-wrap'),
      resultBanner: document.getElementById('result-banner'),
      resultTwinWrap: document.getElementById('result-twin-wrap'),
      toggleTwinBtn: document.getElementById('toggle-twin-btn'),
      clearWrongBtn: document.getElementById('clear-wrong-btn'),
      redoSingleBtn: document.getElementById('redo-single-btn'),
      correctAnswerText: document.getElementById('correct-answer-text'),
      userAnswerWrap: document.getElementById('user-answer-wrap'),
      userAnswerText: document.getElementById('user-answer-text'),
      analysisContent: document.getElementById('analysis-content'),
      analysisCollapseToggle: document.getElementById('analysis-collapse-toggle'),
      analysisContentInner: document.getElementById('analysis-content-inner'),

      // 本组读数带

      // 底部操作栏 (场景化智能五段式)
      prevBtn: document.getElementById('prev-btn'),
      nextBtn: document.getElementById('next-btn'),
      openSheetViewBtn: document.getElementById('open-sheet-view-btn'),
      dockActionFirstBtn: document.getElementById('dock-action-first-btn'),
      dockActionFirstIcon: document.getElementById('dock-action-first-icon'),
      dockActionFirstLabel: document.getElementById('dock-action-first-label'),
      dockActionSecondBtn: document.getElementById('dock-action-second-btn'),
      dockActionSecondIcon: document.getElementById('dock-action-second-icon'),
      dockActionSecondLabel: document.getElementById('dock-action-second-label'),

      // 极速连刷

      // 答题卡速览 & 热力图
      sheetFullscreenOverlay: document.getElementById('sheet-fullscreen-overlay'),
      closeSheetFullscreenBtn: document.getElementById('close-sheet-fullscreen-btn'),
      sheetFullscreenScopeTip: document.getElementById('sheet-fullscreen-scope-tip'),
      sheetModeStandardBtn: document.getElementById('sheet-mode-standard-btn'),
      sheetModeHeatmapBtn: document.getElementById('sheet-mode-heatmap-btn'),
      sheetTilePreviewPopover: document.getElementById('sheet-tile-preview-popover'),
      tilePreviewTag: document.getElementById('tile-preview-tag'),
      tilePreviewTitle: document.getElementById('tile-preview-title'),
      tilePreviewAnswer: document.getElementById('tile-preview-answer'),
      tilePreviewJumpBtn: document.getElementById('tile-preview-jump-btn'),
      tilePreviewClose: document.getElementById('tile-preview-close'),
      statsCorrectNum: document.getElementById('stats-correct-num'),
      statsWrongNum: document.getElementById('stats-wrong-num'),
      statsStarNum: document.getElementById('stats-star-num'),
      statsUnansweredNum: document.getElementById('stats-unanswered-num'),
      sheetTileGrid: document.getElementById('sheet-tile-grid'),
      sheetFilterPills: document.querySelectorAll('.sheet-filter-pill'),

      // 题库抽屉
      bankDrawerOverlay: document.getElementById('bank-drawer-overlay'),
      closeBankDrawerBtn: document.getElementById('close-bank-drawer-btn'),
      settingsBtn: document.getElementById('settings-btn'),
      settingsDrawerOverlay: document.getElementById('settings-drawer-overlay'),
      closeSettingsDrawerBtn: document.getElementById('close-settings-drawer-btn'),
      settingsThemeSeg: document.getElementById('settings-theme-seg'),
      settingsActRedo: document.getElementById('settings-act-redo'),
      settingsActClearWrong: document.getElementById('settings-act-clear-wrong'),
      settingsActExport: document.getElementById('settings-act-export'),
      settingsActImport: document.getElementById('settings-act-import'),
      settingsActReset: document.getElementById('settings-act-reset'),
      settingsActNotice: document.getElementById('settings-act-notice'),
      settingsActDiag: document.getElementById('settings-act-diag'),
      banksTabList: document.getElementById('banks-tab-list'),
      quickAllBtn: document.getElementById('quick-all-btn'),
      treeChaptersList: document.getElementById('tree-chapters-list'),

      // 重置弹窗 (仅清除类动作；导出/导入/须知统一在设置中心)
      resetModal: document.getElementById('reset-modal'),
      resetModalCancel: document.getElementById('reset-modal-cancel'),
      resetOptSingle: document.getElementById('reset-opt-single'),
      resetOptClearWrong: document.getElementById('reset-opt-clear-wrong'),
      resetOptScope: document.getElementById('reset-opt-scope'),
      resetOptBank: document.getElementById('reset-opt-bank'),
      resetOptAll: document.getElementById('reset-opt-all'),

      // 答题卡搜索与快捷搜索入口
      globalSearchBtn: document.getElementById('global-search-btn'),
      questionSearchBtn: document.getElementById('question-search-btn'),
      sheetSearchInput: document.getElementById('sheet-search-input'),
      sheetSearchClearBtn: document.getElementById('sheet-search-clear-btn'),
      sheetSearchResults: document.getElementById('sheet-search-results'),
      practiceShuffleToggle: document.getElementById('practice-shuffle-toggle'),
      optionShuffleToggle: document.getElementById('option-shuffle-toggle'),

      // 学习记录备份与恢复
      backupExportModal: document.getElementById('backup-export-modal'),
      backupExportStats: document.getElementById('backup-export-stats'),
      backupExportText: document.getElementById('backup-export-text'),
      backupExportClose: document.getElementById('backup-export-close'),
      backupExportQsbak: document.getElementById('backup-export-qsbak'),
      backupExportDownload: document.getElementById('backup-export-download'),
      backupExportCopy: document.getElementById('backup-export-copy'),
      backupImportModal: document.getElementById('backup-import-modal'),
      backupImportText: document.getElementById('backup-import-text'),
      backupImportStatus: document.getElementById('backup-import-status'),
      backupFileInput: document.getElementById('backup-file-input'),
      backupSelectFileBtn: document.getElementById('backup-select-file-btn'),
      backupImportClose: document.getElementById('backup-import-close'),
      backupImportConfirm: document.getElementById('backup-import-confirm'),
      backupImportSelectAll: document.getElementById('backup-import-select-all'),
      backupImportCopy: document.getElementById('backup-import-copy'),
      backupImportPaste: document.getElementById('backup-import-paste'),
      backupImportClear: document.getElementById('backup-import-clear'),

      // 全真模考
      quickExamBtn: document.getElementById('quick-exam-btn'),
      examSetupModal: document.getElementById('exam-setup-modal'),
      examSetupCloseBtn: document.getElementById('exam-setup-close-btn'),
      examSetupTabs: document.getElementById('exam-setup-tabs'),
      examHistoryCountBadge: document.getElementById('exam-history-count-badge'),
      examSetupTabSetup: document.getElementById('exam-setup-tab-setup'),
      examSetupTabHistory: document.getElementById('exam-setup-tab-history'),
      examSetupActions: document.getElementById('exam-setup-actions'),
      examHistoryActions: document.getElementById('exam-history-actions'),
      examHistoryCloseBtn: document.getElementById('exam-history-close-btn'),
      examHistoryNewBtn: document.getElementById('exam-history-new-btn'),
      examHistorySummary: document.getElementById('exam-history-summary'),
      examHistoryFilters: document.getElementById('exam-history-filters'),
      examHistoryList: document.getElementById('exam-history-list'),
      examSetupCancel: document.getElementById('exam-setup-cancel'),
      examSetupStart: document.getElementById('exam-setup-start'),
      examScopeChips: document.querySelectorAll('#exam-scope-chips .exam-chip'),
      examCountChips: document.querySelectorAll('#exam-count-chips .exam-chip'),
      examDurationChips: document.querySelectorAll('#exam-duration-chips .exam-chip'),
      examAutoNext: document.getElementById('exam-auto-next'),
      examInstantFeedback: document.getElementById('exam-instant-feedback'),
      examCustomChip: document.getElementById('exam-custom-scope-chip'),
      examChapterPicker: document.getElementById('exam-chapter-picker'),
      examChapterList: document.getElementById('exam-chapter-list'),
      examChapterSummary: document.getElementById('exam-chapter-summary'),
      examChapterSelectAll: document.getElementById('exam-chapter-select-all'),
      examChapterClear: document.getElementById('exam-chapter-clear'),
      examDraftBanner: document.getElementById('exam-draft-banner'),
      examDraftMeta: document.getElementById('exam-draft-meta'),
      examResumeDraftBtn: document.getElementById('exam-resume-draft-btn'),
      examDiscardDraftBtn: document.getElementById('exam-discard-draft-btn'),
      examLastResultLine: document.getElementById('exam-last-result-line'),
      examScreen: document.getElementById('exam-screen'),
      examModeLabel: document.getElementById('exam-mode-label'),
      examScopeName: document.getElementById('exam-scope-name'),
      examTimer: document.getElementById('exam-timer'),
      examQuitBtn: document.getElementById('exam-quit-btn'),
      examProgressText: document.getElementById('exam-progress-text'),
      examReviewModeSwitch: document.getElementById('exam-review-mode-switch'),
      examProgressFill: document.getElementById('exam-progress-fill'),
      examBody: document.getElementById('exam-body'),
      examCard: document.getElementById('exam-card'),
      examEmptyBox: document.getElementById('exam-empty-box'),
      examTypeTag: document.getElementById('exam-type-tag'),
      examIdxTag: document.getElementById('exam-idx-tag'),
      examAnsweredTag: document.getElementById('exam-answered-tag'),
      examSpeakBtn: document.getElementById('exam-speak-btn'),
      examQuestionTitle: document.getElementById('exam-question-title'),
      examStemTransBox: document.getElementById('exam-stem-trans-box'),
      examStemTransText: document.getElementById('exam-stem-trans-text'),
      examStemTransBadge: document.getElementById('exam-stem-trans-badge'),
      examStemTransHideBtn: document.getElementById('exam-stem-trans-hide-btn'),
      examOptionsList: document.getElementById('exam-options-list'),
      examMultiTip: document.getElementById('exam-multi-tip'),
      examMultiSubmitWrap: document.getElementById('exam-multi-submit-wrap'),
      examMultiSubmitBtn: document.getElementById('exam-multi-submit-btn'),
      examReviewPanel: document.getElementById('exam-review-panel'),
      examResultBanner: document.getElementById('exam-result-banner'),
      examUserAnswerWrap: document.getElementById('exam-user-answer-wrap'),
      examUserAnswer: document.getElementById('exam-user-answer'),
      examCorrectAnswer: document.getElementById('exam-correct-answer'),
      examAnalysisInner: document.getElementById('exam-analysis-inner'),
      examPrevBtn: document.getElementById('exam-prev-btn'),
      examNextBtn: document.getElementById('exam-next-btn'),
      examSheetBtn: document.getElementById('exam-sheet-btn'),
      examSubmitBtn: document.getElementById('exam-submit-btn'),
      examSheetOverlay: document.getElementById('exam-sheet-overlay'),
      examSheetCloseBtn: document.getElementById('exam-sheet-close-btn'),
      examSheetScopeTip: document.getElementById('exam-sheet-scope-tip'),
      examSheetStatsInner: document.getElementById('exam-sheet-stats-inner'),
      examSheetTiles: document.getElementById('exam-sheet-tiles'),
      examResultScreen: document.getElementById('exam-result-screen'),
      examResultTitle: document.getElementById('exam-result-title'),
      examResultMeta: document.getElementById('exam-result-meta'),
      examScoreCircle: document.getElementById('exam-score-circle'),
      examScoreNum: document.getElementById('exam-score-num'),
      examScoreVerdict: document.getElementById('exam-score-verdict'),
      examStatTotal: document.getElementById('exam-stat-total'),
      examStatCorrect: document.getElementById('exam-stat-correct'),
      examStatWrong: document.getElementById('exam-stat-wrong'),
      examStatBlank: document.getElementById('exam-stat-blank'),
      examStatTime: document.getElementById('exam-stat-time'),
      examWrongNote: document.getElementById('exam-wrong-note'),
      examResultListSection: document.getElementById('exam-result-list-section'),
      examResultListTabs: document.getElementById('exam-result-list-tabs'),
      examResultQList: document.getElementById('exam-result-q-list'),
      examReviewAllBtn: document.getElementById('exam-review-all-btn'),
      examReviewWrongBtn: document.getElementById('exam-review-wrong-btn'),
      examResultHistoryBtn: document.getElementById('exam-result-history-btn'),
      examExitBtn: document.getElementById('exam-exit-btn'),

      // 提示页与免责声明
      appNoticeScreen: document.getElementById('app-notice-screen'),
      noticeExitBtn: document.getElementById('notice-exit-btn'),
      noticeConfirmBtn: document.getElementById('notice-confirm-btn'),
      noticeRememberWrapper: document.getElementById('notice-remember-wrapper'),
      noticeRememberCheckbox: document.getElementById('notice-remember-checkbox'),
      noticeRememberText: document.getElementById('notice-remember-text'),
      noticeCountBadge: document.getElementById('notice-count-badge'),

      // 二级操作确认弹窗与全局轻提示
      confirmModal: document.getElementById('confirm-modal'),
      confirmTitle: document.getElementById('confirm-title'),
      confirmMessage: document.getElementById('confirm-message'),
      confirmIcon: document.getElementById('confirm-icon'),
      confirmBtnOk: document.getElementById('confirm-btn-ok'),
      confirmBtnCancel: document.getElementById('confirm-btn-cancel'),
      appToast: document.getElementById('app-toast')
    };

    this.updateThemeButton();
    this.updateOrientationButton();
    this.updateReciteModeUI();
    this.updatePracticeShuffleUI();
    this.updateOptionShuffleUI();
    this.initImageLightbox();
    if (typeof this.initPinnedImageDock === 'function') {
      this.initPinnedImageDock();
    }
  }

  // 事件绑定
