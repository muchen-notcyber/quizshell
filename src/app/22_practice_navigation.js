// [分片→app.js] 练习范围应用与渲染、隐藏记录、背题/沉浸模式、解析折叠、跳下一未答/错题、底栏与极速模式｜只改分片；改完 npm run build:app
QuizFeatures.define(class PracticeNavigation {
  // ================= 应用当前练习范围并渲染 =================
  clearAutoAdvanceTimers() {
    if (this._confidenceAdvanceTimer) {
      clearTimeout(this._confidenceAdvanceTimer);
      this._confidenceAdvanceTimer = null;
    }
    this.cancelPracticeAdvance();
    if (this._rpAdvanceTimer) {
      clearTimeout(this._rpAdvanceTimer);
      this._rpAdvanceTimer = null;
    }
  }

  applyScopeAndRender(preserveAnchor = false, opts = {}) {
    this.clearAutoAdvanceTimers();
    // 切换题库/章节/模式时停止上一语境的朗读
    this.stopSpeaking();
    const bank = this.getCurrentBank();
    if (!bank || bank._lazyStub) {
      this.currentList = [];
      this.currentIndex = 0;
      this._renderedPracticeRangeKey = null;
      this.clearStealthState();
      this._searchIndex = null;
      this._searchIndexBankId = null;
      if (this.dom && this.dom.cardContainer) {
        this.dom.cardContainer.style.display = 'none';
      }
      this.updateCompactProgress();
      if (!bank && !window.__BANK_LIST_FAILED && window.ShellImporter) window.ShellImporter.notifyEmptyState();
      return;
    }
    if (window.ShellImporter) window.ShellImporter.notifyNotEmptyState();

    const prevQuestion = preserveAnchor ? this.currentList[this.currentIndex] : null;
    const previousRange = this._renderedPracticeRangeKey;

    // 更新左上角题库大名字
    if (this.dom.currentBankNameTag) {
      this.dom.currentBankNameTag.textContent = this.getBankShortName(bank);
      this.dom.currentBankNameTag.title = bank.name || this.dom.currentBankNameTag.textContent;
    }

    // 顶部生词本入口常驻，兼容旧版抽屉入口。
    const __cb = this.getCurrentBank();
    const isEnglishBank = !!( __cb && (__cb.isEnglish || /英语|english/i.test(__cb.name || '')));
    if (this.dom.drawerVocabCard) {
      this.dom.drawerVocabCard.style.display = isEnglishBank ? 'block' : 'none';
    }
    if (this.dom.filterVocabBtn) {
      this.dom.filterVocabBtn.style.display = 'inline-flex';
    }
    this.updateVocabBadge();

    const favorites = this.getCurrentBankFavorites();
    const causes = this.getCurrentBankCauses();

    // 1. 根据大章节和小章节筛选（联合校验 chapterId 与 sectionId，防跨大章同 sectionId 串题）
    let baseList = this.getScopeBaseQuestions(bank);
    let badgeText = '全库';
    let titleText = '全库练习';

    if (this.currentSectionId != null) {
      badgeText = '小节';
      let foundTitle = '';
      const chIdFilter = this.currentChapterId != null && this.currentChapterId !== 'all' ? String(this.currentChapterId) : null;
      (bank.chapters || []).forEach(ch => {
        if (chIdFilter && String(ch.id) !== chIdFilter) return;
        (ch.sections || []).forEach(sec => {
          if (String(sec.id) === String(this.currentSectionId)) {
            foundTitle = `${ch.title} · ${sec.title}`;
          }
        });
      });
      titleText = foundTitle || '专项小节练习';
    } else if (this.currentChapterId != null && this.currentChapterId !== 'all') {
      badgeText = '大章';
      const foundCh = (bank.chapters || []).find(c => String(c.id) === String(this.currentChapterId));
      titleText = foundCh ? foundCh.title : '指定大章练习';
    }

    if (this.dom.scopeBadge) this.dom.scopeBadge.textContent = badgeText;
    if (this.dom.scopeTitle) this.dom.scopeTitle.textContent = titleText;

    // 2. 错题本与收藏本过滤
    if (this.activePracticeRound()) {
      const round=this._practiceRound;
      const byId=new Map(bank.questions.map(q=>[String(q.id),q]));
      this.currentList=round.ids.map(id=>byId.get(id)).filter(Boolean);
      if (this.dom.scopeTitle) this.dom.scopeTitle.textContent=round.title;
      if (this.dom.scopeBadge) this.dom.scopeBadge.textContent='专项';
    } else if (this.filterMode === 'wrong') {
      const { filteredByCount } = this.recomputeWrongFilterStats();

      this.currentList = filteredByCount;

      this.dom.filterWrongBtn.classList.add('active');
      this.dom.filterAllBtn.classList.remove('active');
      this.dom.filterFavBtn.classList.remove('active');
    } else if (this.filterMode === 'favorite') {
      this.causeFilterMode = 'all';
      this.wrongCountFilter = 'all';
      this.currentList = baseList.filter(q => favorites[q.id] === true);
      this.dom.filterFavBtn.classList.add('active');
      this.dom.filterAllBtn.classList.remove('active');
      this.dom.filterWrongBtn.classList.remove('active');
    } else if (this.filterMode === 'playlist') {
      this.causeFilterMode = 'all';
      this.wrongCountFilter = 'all';
      const pl = (this.getBankPlaylists() || []).find(p => p.id === this.currentPlaylistId);
      if (pl) {
        const idSet = new Set(pl.questionIds.map(String));
        this.currentList = bank.questions.filter(q => idSet.has(String(q.id)));
        if (this.dom.scopeTitle) this.dom.scopeTitle.textContent = `题单 · ${pl.name}`;
      } else {
        this.currentList = [...bank.questions];
      }
      this.dom.filterAllBtn.classList.remove('active');
      this.dom.filterWrongBtn.classList.remove('active');
      this.dom.filterFavBtn.classList.remove('active');
    } else {
      this.causeFilterMode = 'all';
      this.wrongCountFilter = 'all';
      this.currentList = [...baseList];
      this.dom.filterAllBtn.classList.add('active');
      this.dom.filterWrongBtn.classList.remove('active');
      this.dom.filterFavBtn.classList.remove('active');
    }

    const filterButtons = [this.dom.filterAllBtn, this.dom.filterWrongBtn, this.dom.filterFavBtn];
    const activeFilter = filterButtons.find(button => button?.classList.contains('active'));
    for (const button of filterButtons) {
      button?.setAttribute?.('aria-pressed', String(button === activeFilter));
    }
    const questionMeta = this.dom.practiceQuestionMeta;
    if (questionMeta?.isConnected) {
      const target = this.dom.filterAllBtn.closest('.practice-header-capsule');
      if (target && questionMeta.parentElement !== target) target.insertBefore(questionMeta, document.getElementById('practice-more'));
    }

    // 2.5 ⭐ 随机乱序：仅对当前练习范围打乱一次，导航期间顺序保持稳定
    if (!this.activePracticeRound() && (this._roundPrefs?.shuffle ?? this.practiceShuffle) && this.currentList.length > 1) {
      this.currentList = this.shuffleArray(this.currentList);
    }

    if (opts.visit) this.restoreVisitList(bank, opts.visit);
    const rangeKey = this.getPracticeRangeKey();
    const changedRange = previousRange !== rangeKey;
    let index = this.currentIndex;
    if (opts.resetIndex) {
      index = 0;
    } else if (opts.freshScope || opts.restorePosition || (preserveAnchor && changedRange)) {
      const remembered = this.getPracticeProgress(this.currentBankId).positions[rangeKey];
      const questionId = remembered ? remembered.questionId : (prevQuestion && String(prevQuestion.id));
      index = questionId == null ? -1 : this.currentList.findIndex(q => String(q.id) === questionId);
      if (index < 0 && opts.preferredQuestionId !== undefined) {
        index = this.currentList.findIndex(q => String(q.id) === opts.preferredQuestionId);
      }
      if (index < 0) {
        index = remembered && Number.isInteger(remembered.index) ? remembered.index : 0;
        if (opts.restorePosition && !remembered) index = this.currentIndex;
      }
    } else if (preserveAnchor && prevQuestion) {
      const match = this.currentList.findIndex(q => String(q.id) === String(prevQuestion.id));
      if (match >= 0) index = match;
    }
    this.currentIndex = Math.max(0, Math.min(index, this.currentList.length - 1));
    this._renderedPracticeRangeKey = rangeKey;

    if (opts.freshScope) {
      if (changedRange || opts.resetIndex) this.resetCardScroll();
      this._activeStealthQuestion = null;
      this._viewingStealthQuestion = null;
      this.multiTempSelection = [];
      this._twinExpanded = false;
    }

    this.saveLastState();

    this.renderCurrentQuestion();
    this.updateCompactProgress();
    this.updateDynamicDock();
    this.renderWrongCauseFilterBar();

    if (this.dom.sheetFullscreenOverlay && this.dom.sheetFullscreenOverlay.classList.contains('open')) {
      this.renderSheetTiles();
      if (this.sheetSearchQuery) this.renderSheetSearch();
    }
  }

  // 判断当前题目是否应该对用户隐藏已答记录（错题本模式默认重做，或开启了一键隐藏记录）
  isQuestionRecordHidden(qId) {
    if (!qId) return false;
    const revisionQuestion=this.currentList?.[this.currentIndex];
    if (revisionQuestion?.id===qId && revisionQuestion.recheckSince &&
        !(this.getCurrentBankAnswers()[qId]?.updatedAt>=revisionQuestion.recheckSince)) return true;
    if (this._retryMistap && this._retryMistap === this.getCurrentBankAnswers()[qId]) return true;
    // 如果当前题目是隐形考官抽测题，必须强制隐藏历史记录，供用户重新作答检验
    if (this._activeStealthQuestion && String(this._activeStealthQuestion.id) === String(qId)) {
      return true;
    }
    // 如果在本次重练会话中已经作答，则显示最新的作答结果
    if (this.sessionRetriedMap && this.sessionRetriedMap[qId]) {
      return false;
    }
    // 如果用户主动点击了“显示记录”，则展示上一次记录
    if (this.revealedRecordsMap && this.revealedRecordsMap[qId]) {
      return false;
    }
    // 错题记录开关对所有题目生效，包括切换章节/分类后才进入列表的题目。
    if (this.filterMode === 'wrong' && this.showAllWrongRecords) {
      return false;
    }
    // 全局一键隐藏做题记录开启时隐藏
    if (this.activePracticeRound()) return true;
    if (this.hideRecordsMode) {
      return true;
    }
    // 错题本模式下，默认隐藏之前的答题记录供用户直接重做练习
    if (this.filterMode === 'wrong') {
      return true;
    }
    return false;
  }

  // 一键切换隐藏/显示做题记录
  toggleHideRecords() {
    this.cancelPracticeAdvance();
    const q = this.getCurrentQuestion();
    if (!q) return;

    if (this.filterMode === 'wrong') {
      // 按统一开关切换，避免当前题已重答时误将“显示全部”变为“隐藏”。
      this.showAllWrongRecords = !this.showAllWrongRecords;
      this.revealedRecordsMap = {};
      this.sessionRetriedMap = {};
      this.multiTempSelection = [];
      this.showToast(this.showAllWrongRecords
        ? '已显示全部错题的答题记录与解析'
        : '已隐藏全部错题的答题记录，可重新练习');
    } else {
      // 全局模式下，切换全局 hideRecordsMode
      this.hideRecordsMode = !this.hideRecordsMode;
      safeStorage.set('quiz_hide_records_mode', this.hideRecordsMode ? 'true' : 'false');

      if (this.revealedRecordsMap) this.revealedRecordsMap = {};
      if (this.sessionRetriedMap) this.sessionRetriedMap = {};

      if (this.hideRecordsMode) {
        this.showToast('已开启隐藏记录模式，题目回到未答状态');
      } else {
        this.showToast('已恢复显示答题记录与详细解析');
      }
    }

    this.renderCurrentQuestion();
    if (typeof this.updateCompactProgress === 'function') {
      this.updateCompactProgress();
    }
    if (this.dom && this.dom.sheetFullscreenOverlay && this.dom.sheetFullscreenOverlay.classList && this.dom.sheetFullscreenOverlay.classList.contains('open') && typeof this.renderSheetTiles === 'function') {
      this.renderSheetTiles();
    }
  }

  /**
   * 一键解除全局「隐藏答题记录」模式并立即恢复展示全部历史与同步作答记录。
   */
  restoreHiddenRecords() {
    this.hideRecordsMode = false;
    if (this.filterMode === 'wrong') this.showAllWrongRecords = true;
    safeStorage.set('quiz_hide_records_mode', 'false');
    if (this.revealedRecordsMap) this.revealedRecordsMap = {};
    if (this.sessionRetriedMap) this.sessionRetriedMap = {};
    this.showToast('已恢复显示全部答题记录与解析');
    this.renderCurrentQuestion();
    if (typeof this.updateCompactProgress === 'function') {
      this.updateCompactProgress();
    }
    if (this.dom && this.dom.sheetFullscreenOverlay && this.dom.sheetFullscreenOverlay.classList && this.dom.sheetFullscreenOverlay.classList.contains('open') && typeof this.renderSheetTiles === 'function') {
      this.renderSheetTiles();
    }
  }

  // 一键切换刷题 / 背题模式
  toggleReciteMode(enable) {
    this.clearAutoAdvanceTimers();
    this.multiTempSelection = [];
    if (typeof enable === 'boolean') {
      this.isReciteMode = enable;
    } else {
      this.isReciteMode = !this.isReciteMode;
    }

    safeStorage.set('quiz_recite_mode', this.isReciteMode ? 'true' : 'false');

    this.updateReciteModeUI();

    if (this.isReciteMode) {
      this.showToast('已切换至背题模式，直接看正确答案与解析');
    } else {
      this.showToast('已切回刷题模式，自主作答与即时判分');
    }

    this.renderCurrentQuestion();
  }

  // 先切换窗口的实际全屏状态，再更新练习布局。
  async toggleImmersiveMode(forceOn = null, notify = true) {
    if (this._immersiveTransition) return false;
    const isImmersive = document.body.classList.contains('is-immersive-mode');
    const next = forceOn != null ? forceOn : !isImmersive;
    this._immersiveTransition = true;
    let screenFullscreen = false;
    try {
      const bridge = window.__SecurityEngine;
      const nativeApi = window.pywebview?.api;
      const desktopHost = Boolean(window.__QUIZSHELL_DESKTOP__ || nativeApi?.set_window_fullscreen);
      let nativeHandled = false;
      if (desktopHost && !this._immersiveBrowserFullscreen) {
        try {
          nativeHandled = Boolean(await (typeof bridge?.setWindowFullscreen === 'function'
            ? bridge.setWindowFullscreen(next) : nativeApi?.set_window_fullscreen?.(next)));
        } catch (_) {
          // 原生桥迟到或不可用时尝试 WebView 自带的全屏能力。
        }
        if (!nativeHandled && !next && isImmersive) throw new Error('Native fullscreen exit unavailable');
      }
      if (nativeHandled) {
        screenFullscreen = next;
      } else {
        const root = document.documentElement;
        if (next && document.fullscreenElement !== root) await root.requestFullscreen();
        else if (!next && this._immersiveBrowserFullscreen && document.fullscreenElement === root) await document.exitFullscreen();
        screenFullscreen = next && document.fullscreenElement === root;
        this._immersiveBrowserFullscreen = screenFullscreen;
      }
      if (next && this.isDesktopShortcutEnv() && !screenFullscreen) throw new Error('Fullscreen unavailable');
    } catch {
      if (this.isDesktopShortcutEnv()) {
        if (notify) this.showToast(next ? '暂时无法进入全屏，请重试' : '暂时无法退出全屏，请重试');
        return false;
      }
    } finally {
      this._immersiveTransition = false;
    }
    this.syncImmersiveMode(next);
    if (notify) {
      const hint = screenFullscreen || window.AndroidBridge || window.AndroidNative ? '已进入全屏沉浸' : '已开启沉浸布局';
      this.showToast(next ? (this.isDesktopShortcuts ? hint + '（按 F11 或 Esc 退出）' : hint) : '已退出全屏沉浸');
    }
    return true;
  }

  syncImmersiveMode(next) {
    document.body.classList.toggle('is-immersive-mode', next);
    document.body.classList.remove('mouse-near-top');
    if (next) {
      const active = document.activeElement;
      if (active?.closest?.('.app-header') && !active.matches(':focus-visible')) active.blur();
    }
    safeStorage.set('quiz_immersive_mode', String(next));

    if (this.dom && this.dom.immersiveModeText) {
      this.dom.immersiveModeText.textContent = `身临其境: ${next ? '开' : '关'}`;
    }
    if (this.dom && this.dom.toggleImmersiveDropdownBtn) {
      this.dom.toggleImmersiveDropdownBtn.classList.toggle('active', next);
      this.dom.toggleImmersiveDropdownBtn.setAttribute('aria-pressed', String(next));
    }
    if (this.dom && this.dom.toggleImmersiveBtn) {
      this.dom.toggleImmersiveBtn.classList.toggle('active', next);
      this.dom.toggleImmersiveBtn.setAttribute('aria-checked', String(next));
    }
  }

  toggleReciteClozeMode() {
    this.reciteClozeMode = !this.reciteClozeMode;
    safeStorage.set('quiz_recite_cloze', this.reciteClozeMode ? 'true' : 'false');
    this.updateReciteModeUI();
    this.renderCurrentQuestion();
    this.showToast(this.reciteClozeMode ? '已开启首字提示模式' : '已关闭首字提示模式');
  }

  /**
   * 切换背题模式下选项汉译的隐藏与显示状态（桌面端支持自定义快捷键，手机/平板端集成在「工具」菜单）。
   * @param {boolean} [forceState] 可选强制指定是否隐藏（true=隐藏，false=显示）
   */
  toggleReciteOptionTrans(forceState) {
    const dd = document.getElementById('question-more-dropdown');
    if (dd) dd.style.display = 'none';
    const moreWrap = document.querySelector('.zen-more-wrap');
    if (moreWrap) moreWrap.classList.remove('is-open');

    this.hideReciteOptionTrans = typeof forceState === 'boolean' ? forceState : !this.hideReciteOptionTrans;
    safeStorage.set('quiz_hide_recite_opt_trans', this.hideReciteOptionTrans ? 'true' : 'false');
    this.updateReciteModeUI();
    this.renderCurrentQuestion();
    if (this.hideReciteOptionTrans) {
      const keyHint = this.isDesktopShortcuts
        ? `（按 ${this.formatShortcutKey(this.getEffectiveShortcutKey('toggle_recite_opt_trans'))} 恢复显示）`
        : '（可在「工具」中随时恢复显示）';
      this.showToast(`已隐藏选项汉译${keyHint}`);
    } else {
      this.showToast('已显示选项汉译');
    }
  }

  updateReciteModeUI() {
    const isHideOptTrans = Boolean(this.isReciteMode && this.hideReciteOptionTrans);
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('recite-on', this.isReciteMode);
      document.body.classList.toggle('recite-hide-opt-trans', isHideOptTrans);
      document.body.setAttribute('data-recite-hide-opt-trans', isHideOptTrans ? 'true' : 'false');
    }
    if (this.dom && this.dom.reciteOptTransText) {
      this.dom.reciteOptTransText.textContent = '选项汉译: ' + (this.hideReciteOptionTrans ? '隐藏' : '显示');
    }
    if (this.dom && this.dom.reciteOptTransIcon) {
      this.dom.reciteOptTransIcon.innerHTML = this.hideReciteOptionTrans
        ? '<svg class="ic" aria-hidden="true"><use href="#i-eye-off"></use></svg>'
        : '<svg class="ic" aria-hidden="true"><use href="#i-eye"></use></svg>';
    }
    if (this.dom && this.dom.toggleReciteOptTransBtn) {
      this.dom.toggleReciteOptTransBtn.classList.toggle('active', Boolean(this.hideReciteOptionTrans));
    }
    if (this.dom && this.dom.reciteClozeText) {
      this.dom.reciteClozeText.textContent = '首字提示: ' + (this.reciteClozeMode ? '开' : '关');
    }
    if (this.dom && this.dom.toggleReciteClozeBtn) {
      this.dom.toggleReciteClozeBtn.classList.toggle('active', this.reciteClozeMode);
    }
    if (this.dom && this.dom.toggleReciteBtn) {
      const bookIcon = '<svg class="ic" aria-hidden="true"><use href="#i-book"></use></svg>';
      if (this.isReciteMode) {
        this.dom.toggleReciteBtn.classList.add('active');
        if (this.dom.reciteIcon) this.dom.reciteIcon.innerHTML = bookIcon;
        if (this.dom.reciteText) this.dom.reciteText.textContent = '背题中';
        this.dom.toggleReciteBtn.title = '当前处于背题模式 (点击切回做题模式)';
      } else {
        this.dom.toggleReciteBtn.classList.remove('active');
        if (this.dom.reciteIcon) this.dom.reciteIcon.innerHTML = bookIcon;
        if (this.dom.reciteText) this.dom.reciteText.textContent = '背题';
        this.dom.toggleReciteBtn.title = '点击切换背题模式 (直接查看答案与解析)';
      }
    }
  }

  setWrongFrequencyOpen(open, restoreFocus = false) {
    const panel = document.getElementById('wrong-filter-bar');
    if (!panel) return;
    const trigger = this.dom.filterWrongBtn;
    const visible = open && this.filterMode === 'wrong';
    panel.classList.toggle('open', visible);
    trigger?.setAttribute?.('aria-expanded', String(visible));
    if (visible) {
      panel.querySelector('.wrong-count-pill.active')?.focus({ preventScroll: true });
    } else if (restoreFocus) {
      trigger?.focus({ preventScroll: true });
    }
  }

  setFilter(mode, opts = {}) {
    const sameMode = this.filterMode === mode;
    const lastWrongFilter = mode === 'wrong' && !opts.fresh
      ? this.getPracticeProgress(this.currentBankId).wrongFilters[this.getPracticeChapterKey()] : null;
    const tier = opts.wrongCountFilter || lastWrongFilter;
    const wrongCountFilter = mode === 'wrong' && ['1', '2', '3+'].includes(tier) ? tier : 'all';
    // 同一筛选模式下若范围（章节）也变了，需强制刷新——否则抽屉点"全库综合"
    // 会被这里的 early-return 拦下，主界面停留在旧范围，还得手动滑动才更新；
    if (sameMode && !opts.fresh) return;

    this.clearAutoAdvanceTimers();

    this.endPracticeRound();
    this.filterMode = mode;
    this.causeFilterMode = 'all';
    this.wrongCountFilter = wrongCountFilter;
    if (mode !== 'playlist') this.currentPlaylistId = null;
    this.clearStealthState();
    this.multiTempSelection = [];
    this._twinExpanded = false;
    // 切换模式时清空临时会话，让错题点进去都是无答题记录干净重做状态
    this.sessionRetriedMap = {};
    this.revealedRecordsMap = {};
    if (!sameMode) this.showAllWrongRecords = false;

    // 顶部筛选胶囊（不同模式切换）：保持智能锚定，切到错题再切回全部不跳回第一题。
    // 抽屉快捷入口（opts.fresh）：显式换范围，按该模式的记忆进度进入、不锚定当前题
    // ——否则当前题在新范围里仍命中，看起来就像"点了没刷新"
    this.applyScopeAndRender(!opts.fresh, { freshScope: !!opts.fresh });
  }

  // 重置刷题卡片与视口滚动位置 (手机端瞬时回顶 + 平板端分栏独立重置，切题不看残留尾部)
  resetCardScroll() {
    try {
      if (typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      } else {
        window.scrollTo(0, 0);
      }
      if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
      if (document.documentElement) document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
      const container = document.querySelector('.container');
      if (container) {
        if (typeof container.scrollTo === 'function') {
          container.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        }
        container.scrollTop = 0;
      }
      const cardContainer = this.dom.cardContainer || document.getElementById('card-container');
      if (cardContainer) cardContainer.scrollTop = 0;
      const mainCol = document.querySelector('.card-main-col');
      if (mainCol) mainCol.scrollTop = 0;
      const sideCol = document.querySelector('.card-side-col');
      if (sideCol) sideCol.scrollTop = 0;
      ['.dl-pane-stem', '.dl-pane-options', '.dl-pane-analysis'].forEach(sel => {
        const pane = document.querySelector(sel);
        if (pane) pane.scrollTop = 0;
      });
    } catch (e) {}
  }

  setPracticeAnalysisMode(mode, persist = true) {
    if (!['wrong', 'always', 'manual'].includes(mode)) return;
    this.practiceAnalysisMode = mode;
    if (persist) safeStorage.set('quiz_practice_analysis_mode_v1', mode);
    const control = document.getElementById('practice-analysis-mode');
    if (control) control.value = mode;
    this.clearAutoAdvanceTimers();
    const q = this.getCurrentQuestion();
    const record = q && this.getCurrentBankAnswers()[q.id];
    if (record?.answered && this.dom.analysisPanel.classList.contains('show')) {
      this.applyPracticeAnalysisDefault(record.isCorrect, q.type === 'blank' || q.type === 'essay');
    }
    this.emit('practiceAnalysisMode:changed', { app: this });
  }

  applyPracticeAnalysisDefault(isCorrect, isReciteCard = false) {
    this.dom.analysisPanel?.classList.toggle('is-correct-compact', !!isCorrect && !isReciteCard && !this.isReciteMode);
    const mode = this.practiceAnalysisMode;
    this.setAnalysisCollapsed(mode === 'manual' || (mode !== 'always' && isCorrect && !isReciteCard));
  }

  // 只折叠详细解析，判分与正确答案继续显示。
  setAnalysisCollapsed(collapsed) {
    if (!this.dom.analysisContent) {
      this.dom.analysisContent = document.getElementById('analysis-content');
    }
    if (!this.dom.analysisContent) return;

    this._analysisCollapsed = !!collapsed;
    const reveal = this.dom.analysisContent.querySelector?.('.practice-analysis-reveal');
    if (reveal) reveal.inert = this._analysisCollapsed;
    const toggleBtn = this.dom.analysisCollapseToggle || document.getElementById('analysis-collapse-toggle');
    const toggleText = toggleBtn ? toggleBtn.querySelector('.toggle-text') : null;

    if (this._analysisCollapsed) {
      this.dom.analysisContent.classList.add('collapsed');
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', 'false');
        toggleBtn.setAttribute('aria-label', '展开详细解析');
      }
      if (toggleText) toggleText.textContent = '展开';
    } else {
      this.dom.analysisContent.classList.remove('collapsed');
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', 'true');
        toggleBtn.setAttribute('aria-label', '收起详细解析');
      }
      if (toggleText) toggleText.textContent = '收起';
    }
  }

  toggleAnalysisCollapsed() {
    this.setAnalysisCollapsed(!this._analysisCollapsed);
  }

  // 高效跳题：跳至下一个/上一个未答题目 (平板外接键盘 Tab / Shift+Tab)
  jumpToNextUnanswered(direction = 1) {
    if (!this.currentList || this.currentList.length === 0) return;
    const answers = this.getCurrentBankAnswers() || {};
    const total = this.currentList.length;
    let foundIdx = -1;

    for (let step = 1; step <= total; step++) {
      const idx = (this.currentIndex + direction * step + total) % total;
      const q = this.currentList[idx];
      if (!q) continue;
      const record = answers[q.id];
      const isAnswered = record && record.answered && !this.isQuestionRecordHidden(q.id);
      if (!isAnswered) {
        foundIdx = idx;
        break;
      }
    }

    if (foundIdx !== -1) {
      this.jumpToScopeIndex(foundIdx);
      this.showToast(`已跳至未答题 (${foundIdx + 1}/${total})`);
    } else {
      this.showToast('🎉 当前范围所有题目均已作答！');
    }
  }

  // 高效跳题：跳至下一个做错题目 (平板外接键盘 N)
  jumpToNextWrong(direction = 1) {
    if (!this.currentList || this.currentList.length === 0) return;
    const answers = this.getCurrentBankAnswers() || {};
    const total = this.currentList.length;
    let foundIdx = -1;

    for (let step = 1; step <= total; step++) {
      const idx = (this.currentIndex + direction * step + total) % total;
      const q = this.currentList[idx];
      if (!q) continue;
      const record = answers[q.id];
      const isWrong = Boolean((record && record.answered && !record.isCorrect) || (typeof this.getQuestionWrongCount === 'function' && this.getQuestionWrongCount(q.id) > 0));
      if (isWrong) {
        foundIdx = idx;
        break;
      }
    }

    if (foundIdx !== -1) {
      this.jumpToScopeIndex(foundIdx);
      this.showToast(`已跳至错题 (${foundIdx + 1}/${total})`);
    } else {
      this.showToast('当前列表无做错题目');
    }
  }

  // ================= 阶段二：场景化智能五段式底部控制台 =================
  updateDynamicDock() {
    if (!this.dom.dockActionFirstBtn || !this.dom.dockActionSecondBtn) return;
    const q = this.getCurrentQuestion();
    if (!q) return;

    const answers = this.getCurrentBankAnswers() || {};
    const record = answers[q.id];
    const isAnswered = record && record.answered && !this.isQuestionRecordHidden(q.id);
    this.dom.cardContainer?.classList.toggle('has-dock-recite', !isAnswered || this.isReciteMode);
    const favorites = this.getCurrentBankFavorites() || {};
    const isFav = favorites[q.id] === true;
    if (this._customPracticeDock) {
      for (const button of this._customPracticeDock) {
        const action = button.dataset.dockAction;
        if (action === 'favorite') {
          button.classList.toggle('is-favorite-active', isFav);
          button.setAttribute('aria-pressed', String(isFav));
        } else if (action === 'recite') {
          const label = this.isReciteMode ? '做题' : '背题';
          button.querySelector('.dock-label').textContent = label;
          button.title = label;
          button.classList.toggle('is-recite-active', this.isReciteMode);
        } else if (action === 'redo') {
          button.disabled = !isAnswered || this.isReciteMode;
        }
      }
      this.dom.cardContainer?.classList.toggle('has-dock-recite',
        this._customPracticeDock.some(button => button.dataset.dockAction === 'recite'));
      return;
    }

    const showRedo = isAnswered && !this.isReciteMode;
    this._dockAction1 = showRedo ? 'redo' : 'favorite';
    this._dockAction2 = showRedo ? 'favorite' : 'recite';
    const favorite = { icon: 'i-star', label: isFav ? '已收藏' : '收藏', title: isFav ? '已收藏此题，点击取消收藏' : '收藏此题' };
    const redo = { icon: 'i-redo-ccw', label: '重做', title: '重做此题，保留首次作答' };
    const first = this._dockAction1 === 'redo'
      ? redo : favorite;
    const recite = this.isReciteMode
      ? { icon: 'i-pen', label: '做题', title: '切回做题/刷题模式' }
      : { icon: 'i-book', label: '背题', title: '一键切换到背题模式' };
    const second = { favorite, redo, recite }[this._dockAction2];
    const update = (button, icon, label, action) => {
      if (button.title !== action.title) button.title = action.title;
      button.classList.toggle('is-favorite-active', action === favorite && isFav);
      button.classList.toggle('is-recite-active', action.icon === 'i-pen');
      if (action === favorite) button.setAttribute?.('aria-pressed', String(isFav));
      else button.removeAttribute?.('aria-pressed');
      if (label && label.textContent !== action.label) label.textContent = action.label;
      const href = '#' + action.icon;
      if (icon && icon.querySelector?.('use')?.getAttribute('href') !== href) {
        icon.innerHTML = '<svg class="ic" aria-hidden="true"><use href="' + href + '"></use></svg>';
      }
    };
    update(this.dom.dockActionFirstBtn, this.dom.dockActionFirstIcon, this.dom.dockActionFirstLabel, first);
    update(this.dom.dockActionSecondBtn, this.dom.dockActionSecondIcon, this.dom.dockActionSecondLabel, second);
  }

  handleDockAction1() {
    if (this._dockAction1 === 'favorite') {
      this.toggleCurrentFavorite();
    } else if (this._dockAction1 === 'redo') {
      if (!this.retryMistap()) this.redoCurrentQuestion();
    }
  }

  handleDockAction2() {
    if (this._dockAction2 === 'recite') {
      this.toggleReciteMode();
    } else if (this._dockAction2 === 'favorite') {
      this.toggleCurrentFavorite();
    } else if (this._dockAction2 === 'redo') {
      if (!this.retryMistap()) this.redoCurrentQuestion();
    }
  }

  // ================= 阶段二：极速连刷模式 =================

  // ================= 阶段二：答题卡掌握度热力图与预览 =================
  setSheetViewMode(mode) {
    this.sheetViewMode = mode === 'heatmap' ? 'heatmap' : 'standard';
    safeStorage.set('quiz_sheet_view_mode', this.sheetViewMode);
    this.renderSheetTiles();
    if (this.dom.sheetTilePreviewPopover) {
      this.dom.sheetTilePreviewPopover.style.display = 'none';
    }
  }

  showTilePreview(idx) {
    if (idx < 0 || idx >= this.currentList.length) return;
    const q = this.currentList[idx];
    if (!q) return;
    const pop = this.dom.sheetTilePreviewPopover;
    if (!pop) return;
    this._previewIdx = idx;
    pop.classList?.remove('is-hover-preview');
    pop.style.left = ''; pop.style.top = '';
    const typeMap = { single: '单选题', multiple: '多选题', judge: '判断题' };
    if (this.dom.tilePreviewTag) {
      this.dom.tilePreviewTag.textContent = `第 ${idx + 1} 题 · ${typeMap[q.type] || '题目'}`;
    }
    if (this.dom.tilePreviewTitle) {
      const cleanStem = (q.stem || q.question || '').replace(/<[^>]*>/g, '').trim();
      this.dom.tilePreviewTitle.textContent = cleanStem || '题干内容加载中...';
    }
    if (this.dom.tilePreviewAnswer) {
      const optView = this.getQuestionDisplayView(q);
      this.dom.tilePreviewAnswer.innerHTML = `正确答案: <strong>${this.escapeHtml(optView.displayAnswer || q.answer || '')}</strong>`;
    }
    pop.style.display = 'block';
  }

  // 翻页操作 (带顺滑方位微动效)
  navigate(step, { keyboard = false } = {}) {
    this.clearAutoAdvanceTimers();
    const wasStealth = Boolean(this._activeStealthQuestion || this._viewingStealthQuestion);
    if (this._activeStealthQuestion) {
      this._activeStealthQuestion = null;
    }
    if (this._viewingStealthQuestion) {
      this._viewingStealthQuestion = null;
    }
    const targetIdx = this.currentIndex + step;
    if (wasStealth && (targetIdx < 0 || targetIdx >= this.currentList.length)) {
      this.multiTempSelection = [];
      this.renderCurrentQuestion();
      return;
    }
    if (targetIdx >= 0 && targetIdx < this.currentList.length) {
      this.multiTempSelection = [];

      // 向后翻题（且当前不在退出隐形考官题）时，若达到抽测间隔则插入隐形考官题而不提前递增 currentIndex，
      // 确保答完抽测停留在解析页时“收藏/笔记/下一题”指针与界面严格一致且不跳过正常题目。
      let stealthQ = null;
      if (step > 0 && !wasStealth && typeof this.triggerStealthExamIfDue === 'function') {
        stealthQ = this.triggerStealthExamIfDue();
      }
      if (stealthQ) {
        this._activeStealthQuestion = stealthQ;
        this._viewingStealthQuestion = stealthQ;
      } else {
        this.currentIndex = targetIdx;
        if (typeof this.scheduleSaveLastState === 'function') {
          this.scheduleSaveLastState();
        } else {
          this.saveLastState();
        }
      }

      // 方位微动效：优先使用 Web Animations API（纯合成线程执行，零强制同步回流），并尊重系统减弱动态效果偏好
      const fromSwipe = Boolean(this._swipeNavOrigin);
      this._swipeNavOrigin = null;
      if (this.dom.cardContainer) {
        const cardEl = this.dom.cardContainer;
        const isMobilePerf = document.documentElement?.dataset?.perfTier === 'mobile';
        const reduceMotion = ['off', 'reduced'].includes(document.documentElement?.dataset?.motion) || Boolean(
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches
        );
        if (typeof cardEl.animate === 'function') {
          if (this._cardSlideAnim) {
            try { this._cardSlideAnim.cancel(); } catch (_) {}
            this._cardSlideAnim = null;
          }
          if (!reduceMotion) {
            const travel = isMobilePerf ? (fromSwipe ? 24 : 16) : (fromSwipe ? 36 : 24);
            const direction = step > 0 ? 1 : -1;
            const keyframes = isMobilePerf
              ? [
                  { transform: `translate3d(${direction * travel}px, 0, 0)`, opacity: 0.72 },
                  { transform: 'translate3d(0, 0, 0)', opacity: 1 }
                ]
              : [
                  { transform: `translate3d(${direction * travel}px, 0, 0)`, opacity: 0 },
                  { transform: `translate3d(${-direction * 3}px, 0, 0)`, opacity: 1, offset: 0.72 },
                  { transform: 'translate3d(0, 0, 0)', opacity: 1 }
                ];
            try {
              this._cardSlideAnim = cardEl.animate(
                keyframes,
                { duration: isMobilePerf ? 150 : 190, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
              );
            } catch (_) {
              this._cardSlideAnim = null;
            }
          }
        }
        if (!this._cardSlideAnim) {
          clearTimeout(this._cardAnimTimer);
          cardEl.classList.remove('slide-left', 'slide-right', 'slide-from-swipe');
          if (!reduceMotion) {
            void cardEl.offsetWidth; // 仅旧环境降级回退时触发重置动画
            cardEl.classList.toggle('slide-from-swipe', fromSwipe);
            cardEl.classList.add(step > 0 ? 'slide-left' : 'slide-right');
            this._cardAnimTimer = setTimeout(() => {
              cardEl.classList.remove('slide-left', 'slide-right', 'slide-from-swipe');
              this._cardAnimTimer = null;
            }, 190);
          }
        }
      }

      this.renderCurrentQuestion();
      this.updateCompactProgress({ indexOnly: true });

      if (this.dom.sheetFullscreenOverlay.classList.contains('open')) {
        if (typeof this.updateSheetTileInPlace === 'function') {
          this.updateSheetTileInPlace(this.currentIndex);
        } else {
          this.renderSheetTiles();
        }
      }
      this.emit('question:navigated', { app: this, step, index: this.currentIndex, question: this.getCurrentQuestion() });
    }
  }

  getCurrentQuestion() {
    if (this._activeStealthQuestion) {
      return this._activeStealthQuestion;
    }
    if (this._viewingStealthQuestion) {
      return this._viewingStealthQuestion;
    }
    return this.currentList[this.currentIndex];
  }
}, {
  published: '_renderedPracticeRangeKey _viewingStealthQuestion _immersiveTransition _previewIdx sheetViewMode' + ' ' +
    '_analysisCollapsed',
  inputs: '_customPracticeDock _practiceRound _retryMistap _roundPrefs currentBankId currentChapterId' + ' ' +
    'currentSectionId dom isDesktopShortcuts practiceShuffle sheetSearchQuery',
  state: '_activeStealthQuestion _analysisCollapsed _cardAnimTimer _cardSlideAnim _confidenceAdvanceTimer' + ' ' +
    '_dockAction1 _dockAction2 _immersiveBrowserFullscreen _immersiveTransition _previewIdx' + ' ' +
    '_renderedPracticeRangeKey _rpAdvanceTimer _searchIndex _searchIndexBankId _swipeNavOrigin' + ' ' +
    '_twinExpanded _viewingStealthQuestion causeFilterMode currentIndex currentList currentPlaylistId' + ' ' +
    'filterMode hideReciteOptionTrans hideRecordsMode isReciteMode multiTempSelection' + ' ' +
    'practiceAnalysisMode reciteClozeMode revealedRecordsMap sessionRetriedMap sheetViewMode' + ' ' +
    'showAllWrongRecords wrongCountFilter',
  elements: 'analysisCollapseToggle analysisContent analysisPanel cardContainer currentBankNameTag' + ' ' +
    'dockActionFirstBtn dockActionFirstIcon dockActionFirstLabel dockActionSecondBtn dockActionSecondIcon' + ' ' +
    'dockActionSecondLabel drawerVocabCard filterAllBtn filterFavBtn filterVocabBtn filterWrongBtn' + ' ' +
    'immersiveModeText practiceQuestionMeta reciteClozeText reciteIcon reciteOptTransIcon' + ' ' +
    'reciteOptTransText reciteText scopeBadge scopeTitle sheetFullscreenOverlay sheetTilePreviewPopover' + ' ' +
    'tilePreviewAnswer tilePreviewTag tilePreviewTitle toggleImmersiveBtn toggleImmersiveDropdownBtn' + ' ' +
    'toggleReciteBtn toggleReciteClozeBtn toggleReciteOptTransBtn',
  services: 'activePracticeRound cancelPracticeAdvance clearStealthState emit endPracticeRound escapeHtml' + ' ' +
    'formatShortcutKey getBankPlaylists getBankShortName getCurrentBank getCurrentBankAnswers' + ' ' +
    'getCurrentBankCauses getCurrentBankFavorites getEffectiveShortcutKey getPracticeChapterKey' + ' ' +
    'getPracticeProgress getPracticeRangeKey getQuestionDisplayView getQuestionWrongCount' + ' ' +
    'getScopeBaseQuestions isDesktopShortcutEnv jumpToScopeIndex recomputeWrongFilterStats' + ' ' +
    'redoCurrentQuestion renderCurrentQuestion renderSheetSearch renderSheetTiles' + ' ' +
    'renderWrongCauseFilterBar restoreVisitList retryMistap saveLastState scheduleSaveLastState showToast' + ' ' +
    'shuffleArray stopSpeaking toggleCurrentFavorite triggerStealthExamIfDue updateCompactProgress' + ' ' +
    'updateSheetTileInPlace updateVocabBadge'
});
