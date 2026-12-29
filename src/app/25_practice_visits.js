// [分片→app.js] 临时访问题目（从统计/检索跳入）不改动已保存的练习位置，可返回原位置｜只改分片；改完 npm run build:app
QuizFeatures.define(class PracticeVisits {
  // Temporary visits never move the saved practice cursor. Store IDs only for
  // the ordered list, since an inactive bank may be unloaded from memory.
  practiceReadingPositions() {
    return ['html', '.container', '#card-container', '.card-main-col', '.card-side-col',
      '.dl-pane-stem', '.dl-pane-options', '.dl-pane-analysis'].map(selector => {
      const el = document.querySelector(selector);
      return [selector, el?.scrollTop || 0];
    });
  }

  practiceQuestionSignature(q) {
    return JSON.stringify([q.question, q.options, q.answer, q.analysis]);
  }

  pushPracticeVisit(bankId, questionId) {
    const q = this.getCurrentQuestion();
    if (!q || this.examSession ||
        (String(this.currentBankId) === String(bankId) && String(q.id) === String(questionId))) return false;
    this.flushInlineNoteDraft();
    this.clearAutoAdvanceTimers();
    this.saveLastState();
    const state = {};
    for (const key of ['currentChapterId','currentSectionId','currentPlaylistId','filterMode',
      'causeFilterMode','wrongCountFilter','currentIndex','showAllWrongRecords',
      '_stealthStreak','_analysisCollapsed','_practiceRound','_practiceContext','_twinExpanded','_retryMistap']) {
      state[key] = this[key];
    }
    state.multiTempSelection = [...(this.multiTempSelection || [])];
    state.sessionRetriedMap = { ...this.sessionRetriedMap };
    state.revealedRecordsMap = { ...this.revealedRecordsMap };
    const trail = this._practiceTrail || (this._practiceTrail = []);
    trail.push({
      bankId: this.currentBankId, state, id: String(q.id), signature: this.practiceQuestionSignature(q),
      order: this.currentList.map(item => String(item.id)), scroll: this.practiceReadingPositions(),
      options: this._practiceOptionOrderCache?.get(this.currentBankId + '_' + q.id),
      twinIndex: this._currentTwinPair?.activeIdx, quiz: this._currentTwinPair?.quizState,
      stealth: Boolean(this._viewingStealthQuestion), testing: Boolean(this._activeStealthQuestion),
      scratch: this._practiceScratch?.value || '',
      round: this._roundPrefs
    });
    if (trail.length > 12) trail.splice(1, 1);
    return true;
  }

  restoreVisitList(bank, visit) {
    const byId = new Map(bank.questions.map(q => [String(q.id), q]));
    const saved = visit.order.map(id => byId.get(id)).filter(Boolean);
    const target = byId.get(visit.id);
    const changed = !target || this.practiceQuestionSignature(target) !== visit.signature;
    if (saved.length && target) this.currentList = saved;
    if (!target) {
      const available = new Set(this.currentList);
      const next = visit.order.slice(visit.state.currentIndex + 1)
        .find(id => available.has(byId.get(id)));
      if (next) this.currentIndex = this.currentList.indexOf(byId.get(next));
    }
    const idx = saved.indexOf(target);
    if (target && idx >= 0) this.currentIndex = idx;
    else this.currentIndex = Math.min(this.currentIndex, Math.max(0, this.currentList.length - 1));
    this.clearStealthState();
    if (target && visit.stealth) {
      this._viewingStealthQuestion = target;
      if (visit.testing) this._activeStealthQuestion = target;
    }
    if (changed) {
      this.multiTempSelection = [];
      this._retryMistap = null;
      visit.changed = true;
    } else {
      if (visit.options) this._practiceOptionOrderCache.set(bank.id + '_' + target.id, visit.options);
      this._returningVisit = visit;
    }
  }

  async returnToPractice() {
    if (this._visitBusy || this.examSession || !this._practiceTrail?.length) return;
    this.clearAutoAdvanceTimers();
    this.flushInlineNoteDraft();
    const visit = this._practiceTrail.at(-1);
    if (!this.banks.some(b => String(b.id) === String(visit.bankId))) {
      this._practiceTrail.pop();
      this.syncPracticeTools();
      this.showToast('原题库已删除，无法返回');
      return;
    }
    this._visitBusy = true;
    try {
      if (this.currentBankId !== visit.bankId &&
          !await this.switchBank(visit.bankId, { visiting: true, showToast: false })) return;
      if (this._practiceTrail?.at(-1) !== visit || this.examSession) return;
      this._practiceTrail.pop();
      Object.assign(this, visit.state);
      this._roundPrefs = visit.round;
      this.applyScopeAndRender(false, { visit });
      this._returningVisit = null;
      if (visit.changed) {
        this.showToast('原题已更新或移除，临时选择已清空');
        return;
      }
      this.setAnalysisCollapsed(visit.state._analysisCollapsed);
      if (visit.state._twinExpanded && this._currentTwinPair) {
        this._currentTwinPair.activeIdx = visit.twinIndex || 0;
        this._currentTwinPair.quizState = visit.quiz;
        this.toggleResultTwinPanel(true);
      }
      this.restoreReadingPositions(visit.scroll);
    } finally {
      this._visitBusy = false;
    }
  }

  restoreReadingPositions(positions) {
    this._stopReadingRestore?.();
    const display = this._practiceDisplay;
    const controller = new AbortController();
    const signal = controller.signal;
    const stop = this._stopReadingRestore = () => controller.abort();
    const restore = () => {
      if (signal.aborted || display !== this._practiceDisplay) return;
      for (const [selector, top] of positions) {
        const pane = document.querySelector(selector);
        if (pane) pane.scrollTop = top;
      }
    };
    for (const type of ['wheel','touchstart','pointerdown','keydown']) {
      window.addEventListener(type, stop, { capture: true, passive: true, signal });
    }
    this.dom.cardContainer.addEventListener('load', restore, { capture: true, signal });
    restore();
    requestAnimationFrame(restore);
    setTimeout(stop, 2500);
  }

  visitScopeIndex(index) {
    const target = this.currentList[index];
    if (target) this.pushPracticeVisit(this.currentBankId, target.id);
    this.jumpToScopeIndex(index);
  }

  async visitBankQuestion(bankId, qid) {
    if (this.examSession || this._visitBusy) return;
    if (!this.pushPracticeVisit(bankId, qid)) {
      this.closeSheetFullscreen();
      return;
    }
    const visit = this._practiceTrail.at(-1);
    this._visitBusy = true;
    let missing = false;
    try {
      if (String(this.currentBankId) !== String(bankId)) {
        if (!await this.switchBank(bankId, { visiting: true, showToast: false })) {
          if (this._practiceTrail.at(-1) === visit) this._practiceTrail.pop();
          return;
        }
        this._roundPrefs = null;
      }
      if (this._practiceTrail.at(-1) !== visit || this.examSession) return;
      const q = this.getCurrentBank().questions.find(q => String(q.id) === String(qid));
      if (q) this.jumpToBankQuestion(q, true);
      else missing = true;
    } finally {
      this._visitBusy = false;
    }
    if (missing) {
      await this.returnToPractice();
      this.showToast('目标题目已不存在');
    }
  }
}, {
  published: '_practiceTrail _visitBusy _returningVisit',
  inputs: '_currentTwinPair _practiceDisplay _practiceOptionOrderCache _practiceScratch banks currentBankId dom' + ' ' +
    'examSession',
  state: '_activeStealthQuestion _analysisCollapsed _practiceContext _practiceRound _practiceTrail' + ' ' +
    '_retryMistap _returningVisit _roundPrefs _stealthStreak _stopReadingRestore _twinExpanded' + ' ' +
    '_viewingStealthQuestion _visitBusy causeFilterMode currentChapterId currentIndex currentList' + ' ' +
    'currentPlaylistId currentSectionId filterMode multiTempSelection revealedRecordsMap' + ' ' +
    'sessionRetriedMap showAllWrongRecords wrongCountFilter',
  elements: 'cardContainer',
  services: 'applyScopeAndRender clearAutoAdvanceTimers clearStealthState closeSheetFullscreen' + ' ' +
    'flushInlineNoteDraft getCurrentBank getCurrentQuestion jumpToBankQuestion jumpToScopeIndex' + ' ' +
    'saveLastState setAnalysisCollapsed showToast switchBank syncPracticeTools toggleResultTwinPanel'
});
