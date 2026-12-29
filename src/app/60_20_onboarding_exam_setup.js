// [分片→app.js] 新手引导；模考配置、模考记录存取、组卷草稿保存与恢复｜只改分片；改完 npm run build:app
QuizFeatures.define(class OnboardingExamSetup {
  // ================= ✨ 新手引导 (三步横滑卡) =================
  maybeShowOnboarding() {
    if (safeStorage.get('quiz_onboarding_done') === 'true') return;
    // 等免责声明页退场动画结束后再展示
    setTimeout(() => this.openOnboarding(), 420);
  }

  openOnboarding() {
    const screen = this.dom.onboardingScreen;
    if (!screen) return;
    this.stopSpeaking();
    this.onboardingPage = 0;
    this.updateOnboardingUI();
    screen.style.display = 'flex';
    screen.classList.remove('onboarding-hiding');
    void screen.offsetWidth; // 触发回流激活动画
    screen.classList.add('onboarding-visible');
  }

  finishOnboarding() {
    safeStorage.set('quiz_onboarding_done', 'true');
    const screen = this.dom.onboardingScreen;
    if (!screen || !screen.classList.contains('onboarding-visible')) return;
    screen.classList.remove('onboarding-visible');
    screen.classList.add('onboarding-hiding');
    setTimeout(() => {
      screen.style.display = 'none';
      if (typeof this.maybePromptResumeExamDraft === 'function') {
        try { this.maybePromptResumeExamDraft(); } catch (_) {}
      }
    }, 340);
  }

  updateOnboardingUI() {
    const page = this.onboardingPage || 0;
    const track = this.dom.onboardingTrack;
    if (track) {
      track.scrollTo({ left: page * track.clientWidth, behavior: this.uiMotionAllowed() ? 'smooth' : 'auto' });
    }
    track?.querySelectorAll('.onboarding-page').forEach((card, index) => card.classList.toggle('is-current', index === page));
    if (this.dom.onboardingDots) {
      this.dom.onboardingDots.querySelectorAll('.onboarding-dot').forEach((d, i) => {
        d.classList.toggle('active', i === page);
        d.classList.toggle('done', i < page);
      });
    }
    if (this.dom.onboardingDoneText) {
      this.dom.onboardingDoneText.textContent = page >= 2 ? '开始刷题' : '下一页';
    }
  }

  // ================= ⏱️ 全真模拟考试模式 (Exam Mode) =================
  // 生命周期: 组卷设置(running) → 交卷判分(result) → 考后回顾(review) → 返回练习
  // 隔离原则: 模考作答不落盘；仅交卷后把答错题写入平时错题本供专项巩固

  normalizeExamConfig(cfg) {
    return {
      scope: cfg.scope === 'custom' || cfg.scope === 'chapter' ? 'custom' : 'bank',
      count: ['30', '50', '100', 'all'].includes(String(cfg.count)) ? cfg.count : 50,
      durationMin: [30, 60, 90, 120].includes(Number(cfg.durationMin)) ? Number(cfg.durationMin) : 60,
      autoNextCorrect: cfg.autoNextCorrect === true,
      instantFeedback: cfg.instantFeedback === true
    };
  }

  loadExamConfig() {
    try {
      const raw = safeStorage.get('quiz_exam_config_v1');
      if (raw) return this.normalizeExamConfig(JSON.parse(raw) || {});
    } catch (e) { Diag.push('app', e); }
    return this.normalizeExamConfig({});
  }

  saveExamConfig() {
    safeStorage.set('quiz_exam_config_v1', JSON.stringify(this.examConfig));
  }

  // 指定章节组卷：按题库隔离保存多选结果，默认预选当前所在章节
  loadExamChapterSelection() {
    const bank = this.getCurrentBank();
    const validIds = new Set(((bank && bank.chapters) || []).map(ch => String(ch.id)));
    let saved = [];
    try {
      const arr = userStoreBridge.read(`exam_chapters:${this.currentBankId}`, `quiz_exam_chapters_v1_${this.currentBankId}`, []);
      if (Array.isArray(arr)) {
        saved = arr.map(String).filter(id => validIds.has(id));
      }
    } catch (e) { Diag.push('app', e); }
    if (saved.length > 0) return saved;

    const curr = String(this.currentChapterId || '');
    if (curr && curr !== 'all' && validIds.has(curr)) return [curr];
    return [];
  }

  saveExamChapterSelection() {
    userStoreBridge.write(`exam_chapters:${this.currentBankId}`, this.examSelectedChapters || [], `quiz_exam_chapters_v1_${this.currentBankId}`);
  }

  getExamHistory(bankId) {
    const targetBankId = bankId || this.currentBankId;
    try {
      const arr = userStoreBridge.read(`exam_history:${targetBankId}`, `quiz_exam_history_v1_${targetBankId}`, []);
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  /**
   * 持久化保存模考历史（最多保留最近 50 次；回退 localStorage 受限时自动逐级裁剪旧快照）。
   */
  saveExamHistory(records, bankId, { allowTrim = true } = {}) {
    const targetBankId = bankId || this.currentBankId;
    if (!targetBankId) return false;
    const storeKey = `exam_history:${targetBankId}`;
    const key = `quiz_exam_history_v1_${targetBankId}`;
    const list = Array.isArray(records) ? records.slice(-50) : [];
    const store = typeof window !== 'undefined' ? window.ShellUserStore : null;
    if (store && typeof store.set === 'function' && (typeof store.isAvailable !== 'function' || store.isAvailable())) {
      try {
        const saved = store.set(storeKey, list, key);
        return Promise.resolve(saved).then(ok => ok === true, () => false);
      } catch (_) { return false; }
    }
    if (safeStorage.set(key, JSON.stringify(list)) !== false) return true;
    if (!allowTrim) return false;
    const trimmed30 = list.slice(-30);
    if (safeStorage.set(key, JSON.stringify(trimmed30)) !== false) return true;
    const trimmed15 = list.slice(-15);
    if (safeStorage.set(key, JSON.stringify(trimmed15)) !== false) return true;
    // 兜底：保留最新 1 条完整题目快照，较早记录只保留基础成绩与错题 ID
    const compacted = trimmed15.map((r, idx) => {
      if (idx === trimmed15.length - 1 || !r || typeof r !== 'object') return r;
      const copy = { t: r.t, score: r.score, total: r.total, correct: r.correct, wrong: r.wrong, blank: r.blank, usedSec: r.usedSec };
      if (r.id) copy.id = r.id;
      if (r.scopeName) copy.scopeName = r.scopeName;
      return copy;
    });
    return safeStorage.set(key, JSON.stringify(compacted)) !== false;
  }

  /**
   * 构造单次模考的完整快照记录（含题序、作答、答错题 ID、未答题 ID）。
   */
  buildExamHistoryRecord(session, result) {
    const now = Date.now();
    const qs = Array.isArray(session && session.questions) ? session.questions : [];
    const answers = {};
    const wrongIds = [];
    const blankIds = [];
    const questionIds = [];
    qs.forEach(q => {
      if (!q || q.id == null) return;
      const qid = String(q.id);
      questionIds.push(qid);
      const sel = session.answers ? session.answers[q.id] : null;
      if (!sel) {
        blankIds.push(qid);
      } else {
        answers[qid] = String(sel);
        if (!this.isExamAnswerCorrect(q)) wrongIds.push(qid);
      }
    });
    return {
      paper: session.paper,
      id: session.paper?.id || `exam_${now}_${Math.random().toString(36).slice(2, 7)}`,
      t: now,
      scopeName: String((session && session.scopeName) || ''),
      durationSec: Number(session && session.durationSec) || 0,
      score: result.score,
      total: result.total,
      correct: result.correct,
      wrong: result.wrong,
      blank: result.blank,
      usedSec: result.usedSec,
      questionIds,
      answers,
      wrongIds,
      blankIds
    };
  }

  /**
   * 格式化模考交卷时间。
   */
  formatExamTimestamp(ts) {
    const num = Number(ts);
    if (!Number.isFinite(num) || num <= 0) return '时间未知';
    const d = new Date(num);
    if (isNaN(d.getTime())) return '时间未知';
    const nowYear = new Date().getFullYear();
    const prefix = d.getFullYear() !== nowYear ? `${d.getFullYear()}年` : '';
    return `${prefix}${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  /**
   * 刷新模考组卷页底部的最近一次模考摘要条。
   */
  updateExamLastResultLine() {
    const line = this.dom.examLastResultLine;
    if (!line) return;
    const history = this.getExamHistory();
    if (history.length > 0) {
      const last = history[history.length - 1];
      const ts = Number(last.t != null ? last.t : last.finishedAt);
      const dateStr = this.formatExamTimestamp(ts);
      const recId = last.id ? this.escapeHtml(String(last.id)) : '';
      const hasDetail = Array.isArray(last.questionIds) && last.questionIds.length > 0;
      const wrongTotal = Number(last.wrong || 0) + Number(last.blank || 0);
      line.dataset.recordId = (hasDetail && wrongTotal > 0 && recId) ? recId : '';
      const actionHint = hasDetail
        ? `<span class="exam-last-link">${wrongTotal > 0 ? `查看错题 (${wrongTotal})` : '查看记录'} ›</span>`
        : '<span class="exam-last-link">查看记录 ›</span>';
      line.innerHTML = `<span class="exam-last-main">上次模考：<strong style="color: ${last.score >= 60 ? 'var(--success)' : 'var(--error)'};">${last.score} 分</strong>（答对 ${last.correct}/${last.total}）· ${dateStr}</span>${actionHint}`;
      line.style.display = 'flex';
    } else {
      line.dataset.recordId = '';
      line.style.display = 'none';
    }
  }

  /**
   * 切换模考弹窗的「发起模考 / 模考记录」标签页。
   */
  switchExamSetupTab(tab) {
    const next = tab === 'history' ? 'history' : 'setup';
    const hiddenPanel = next === 'history' ? this.dom.examSetupTabSetup : this.dom.examSetupTabHistory;
    const hiddenActions = next === 'history' ? this.dom.examSetupActions : this.dom.examHistoryActions;
    const activeElement = document.activeElement;
    const restoreFocus = hiddenPanel?.contains?.(activeElement) || hiddenActions?.contains?.(activeElement);
    this.examSetupActiveTab = next;
    if (this.dom.examSetupTabs) {
      this.dom.examSetupTabs.querySelectorAll('[data-exam-tab]').forEach(btn => {
        const active = btn.dataset.examTab === next;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
        btn.tabIndex = active ? 0 : -1;
      });
    }
    if (this.dom.examSetupTabSetup) {
      this.dom.examSetupTabSetup.style.display = next === 'setup' ? '' : 'none';
    }
    if (this.dom.examSetupTabHistory) {
      this.dom.examSetupTabHistory.style.display = next === 'history' ? '' : 'none';
    }
    if (this.dom.examSetupActions) {
      this.dom.examSetupActions.style.display = next === 'setup' ? 'flex' : 'none';
    }
    if (this.dom.examHistoryActions) {
      this.dom.examHistoryActions.style.display = next === 'history' ? 'flex' : 'none';
    }
    if (next === 'history') {
      this.renderExamHistoryList();
    }
    if (restoreFocus) document.getElementById(`exam-tab-${next}`)?.focus({ preventScroll: true });
  }

  // ================= 💾 全真模考断点续考草稿（防闪退/切后台丢卷） =================
  getExamDraft(bankId = this.currentBankId, readOnly = false) {
    const bid = bankId != null ? String(bankId) : '';
    if (!bid) return null;
    try {
      const raw = userStoreBridge.read(`exam_draft:${bid}`, `quiz_exam_draft_v1_${bid}`, null);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const ttlMs = 7 * 24 * 60 * 60 * 1000;
      const savedAt = Number(raw.savedAt) || 0;
      const remainingSec = Math.floor(Number(raw.remainingSec) || 0);
      const durationSec = Math.floor(Number(raw.durationSec) || 0);
      // 新版冻结试卷允许保留到时瞬间的最终答案，恢复后直接交卷。
      const expiredPaper = raw.paper && Number.isFinite(raw.startedAt) && raw.remainingSec === 0;
      if (!Array.isArray(raw.questionIds) || raw.questionIds.length === 0 || durationSec <= 0 ||
          (remainingSec <= 0 && !expiredPaper)) {
        if (!readOnly) this.clearExamDraft(bid);
        return null;
      }
      if (savedAt > 0 && Date.now() - savedAt > ttlMs) {
        if (!readOnly) this.clearExamDraft(bid);
        return null;
      }
      if (raw.paper && Number.isFinite(raw.startedAt)) {
        return {...raw,remainingSec:Math.max(0,Math.min(remainingSec,durationSec-Math.floor((Date.now()-raw.startedAt)/1000)))};
      }
      return raw;
    } catch (e) {
      Diag.push('exam.draft.read', e);
      return null;
    }
  }

  buildExamDraftSnapshot() {
    const s = this.examSession;
    if (!s || s.view !== 'running' || s.status !== 'running' || !s.bankId || !Array.isArray(s.questions) || !s.questions.length) {
      return null;
    }
    const elapsed = Math.max(0, Math.floor((Date.now() - (Number(s.startStamp) || Date.now())) / 1000));
    const durationSec = Math.max(60, Number(s.durationSec) || 3600);
    const remainingSec = Math.max(0, Math.min(durationSec, durationSec - elapsed));
    if (remainingSec <= 0 && !s.paper) return null;
    const pendingMultiple = {};
    if (s.pendingMultipleAnswers && typeof s.pendingMultipleAnswers.forEach === 'function') {
      s.pendingMultipleAnswers.forEach((v, k) => {
        if (k != null && v) pendingMultiple[String(k)] = String(v);
      });
    }
    const answers = {};
    if (s.answers && typeof s.answers === 'object') {
      Object.keys(s.answers).forEach(qid => {
        if (s.answers[qid]) answers[String(qid)] = String(s.answers[qid]);
      });
    }
    return {
      v: 1,
      paper: s.paper,
      frozenQuestions: s.paper ? s.questions : undefined,
      bankId: String(s.bankId),
      scopeName: String(s.scopeName || ''),
      questionIds: s.questions.map(q => String(q.id)),
      answers,
      pendingMultiple,
      optionOrderMap: (s.optionOrderMap && typeof s.optionOrderMap === 'object') ? s.optionOrderMap : {},
      currentIndex: Math.max(0, Math.min(s.questions.length - 1, Number(s.currentIndex) || 0)),
      durationSec,
      remainingSec,
      autoNextCorrect: Boolean(s.autoNextCorrect),
      instantFeedback: Boolean(s.instantFeedback),
      startedAt: Number(s.startStamp) || Date.now(),
      savedAt: Date.now()
    };
  }

  saveExamDraft(immediate = false) {
    if (!immediate) {
      this.scheduleSaveExamDraft();
      return;
    }
    if (this._saveExamDraftTimer) {
      clearTimeout(this._saveExamDraftTimer);
      this._saveExamDraftTimer = null;
    }
    this.trackExamTime(this.examSession?.questions?.[this.examSession.currentIndex]);
    const snap = this.buildExamDraftSnapshot();
    if (!snap) return;
    this._examDraftGeneration = (this._examDraftGeneration || 0) + 1;
    userStoreBridge.write(`exam_draft:${snap.bankId}`, snap, `quiz_exam_draft_v1_${snap.bankId}`);
  }

  scheduleSaveExamDraft() {
    if (this._saveExamDraftTimer) clearTimeout(this._saveExamDraftTimer);
    this._saveExamDraftTimer = setTimeout(() => {
      this._saveExamDraftTimer = null;
      this.saveExamDraft(true);
    }, 250);
  }

  clearExamDraft(bankId = this.currentBankId) {
    if (this._saveExamDraftTimer) {
      clearTimeout(this._saveExamDraftTimer);
      this._saveExamDraftTimer = null;
    }
    const bid = bankId != null ? String(bankId) : '';
    if (!bid) return;
    userStoreBridge.remove(`exam_draft:${bid}`, `quiz_exam_draft_v1_${bid}`);
    this.renderExamDraftBanner();
  }

  renderExamDraftBanner() {
    const banner = this.dom && this.dom.examDraftBanner;
    if (!banner) return;
    const draft = this.getExamDraft();
    if (!draft) {
      banner.style.display = 'none';
      return;
    }
    const answeredCount = Object.keys(draft.answers || {}).length;
    const totalCount = Array.isArray(draft.questionIds) ? draft.questionIds.length : 0;
    const remText = this.formatExamClock(draft.remainingSec || 0);
    const savedText = draft.savedAt ? ` · 保存于 ${this.formatExamTimestamp(draft.savedAt)}` : '';
    if (this.dom.examDraftMeta) {
      this.dom.examDraftMeta.textContent = `${draft.scopeName || '模拟试卷'} · 已答 ${answeredCount}/${totalCount} 题 · 剩余 ${remText}${savedText}`;
    }
    banner.style.display = 'flex';
  }

  discardExamDraftWithFeedback(bankId = this.currentBankId) {
    this.clearExamDraft(bankId);
    this.showToast('已放弃未交卷的模考草稿');
  }

  resumeExamFromDraft(bankId = this.currentBankId) {
    const bid = bankId != null ? String(bankId) : '';
    const draft = this.getExamDraft(bid);
    if (!draft) {
      this.showToast('未找到可恢复的模考草稿');
      return false;
    }
    // Resolve only the bank that owns this draft slot; question IDs are local to each bank.
    const draftBankId = draft.bankId != null ? String(draft.bankId) : bid;
    if (draftBankId !== bid) {
      this.showToast('草稿题库标识不一致，已保留草稿，未恢复模考');
      return false;
    }
    const bank = (this.banks || []).find(b => String(b.id) === draftBankId);
    if (!bank || !Array.isArray(bank.questions) || !bank.questions.length) {
      this.showToast('对应题库暂不可用，已保留草稿，请恢复或加载原题库后重试');
      return false;
    }
    const qMap = new Map();
    bank.questions.forEach(q => {
      if (q && q.id != null) qMap.set(String(q.id), q);
    });
    const paper=this.cleanPaper(draft.paper,draft.questionIds);
    if (paper && this.getExamHistory(bid).some(h=>h.id===paper.id)) {
      this.clearExamDraft(bid);
      return this.openExamRecord(paper.id,'result');
    }
    if (paper && Array.isArray(draft.frozenQuestions)) {
      for (const q of draft.frozenQuestions) if (this.objectiveQuestion(q)) qMap.set(String(q.id),q);
    }
    const questions = draft.questionIds.map(id => qMap.get(String(id))).filter(Boolean);
    // A partial restore would save a shorter draft and permanently drop the missing answers.
    if (questions.length !== draft.questionIds.length) {
      this.showToast('草稿中的部分题目暂不可用，已保留完整草稿，请恢复原题库后重试');
      return false;
    }
    const validIds = new Set(questions.map(q => String(q.id)));
    const answers = {};
    if (draft.answers && typeof draft.answers === 'object') {
      Object.keys(draft.answers).forEach(qid => {
        if (validIds.has(String(qid)) && draft.answers[qid]) {
          answers[qid] = String(draft.answers[qid]);
        }
      });
    }
    const pendingMultipleAnswers = new Map();
    if (draft.pendingMultiple && typeof draft.pendingMultiple === 'object') {
      Object.keys(draft.pendingMultiple).forEach(qid => {
        const key = String(qid);
        if (validIds.has(key) && draft.pendingMultiple[qid]) {
          pendingMultipleAnswers.set(key, String(draft.pendingMultiple[qid]));
        }
      });
    }

    this.stopSpeaking();
    this.clearAutoAdvanceTimers();
    this._activeStealthQuestion = null;
    this._viewingStealthQuestion = null;
    this.closeExamSetup();

    const durationSec = Math.max(60, Number(draft.durationSec) || 3600);
    const remainingSec = Math.max(0, Math.min(durationSec, Math.floor(Number(draft.remainingSec))));
    const currentIndex = Math.max(0, Math.min(questions.length - 1, Math.floor(Number(draft.currentIndex) || 0)));

    this.endLessonSession();
    this.examSession = {
      view: 'running',
      status: 'running',
      bankId: bank.id,
      scopeName: draft.scopeName || `${this.getBankShortName(bank)} 断点续考`,
      questions,
      answers,
      autoNextCorrect: draft.autoNextCorrect === true,
      instantFeedback: draft.instantFeedback === true,
      pendingMultipleAnswers,
      optionOrderMap: (draft.optionOrderMap && typeof draft.optionOrderMap === 'object') ? Object.assign({}, draft.optionOrderMap) : {},
      currentIndex,
      reviewList: null,
      reviewIndex: 0,
      reviewWrongOnly: false,
      durationSec,
      remainingSec,
      paper,
      startStamp: paper && draft.startedAt ? Math.min(Number(draft.startedAt),Date.now()-(durationSec-remainingSec)*1000)
        : Date.now() - (durationSec - remainingSec) * 1000,
      result: null
    };

    if (this.dom.examResultScreen) this.dom.examResultScreen.classList.remove('open');
    if (this.dom.examSheetOverlay) this.dom.examSheetOverlay.classList.remove('open');
    if (this.dom.examScreen) this.dom.examScreen.classList.add('open');

    this._practiceContext=null;
    this.restorePaperOrder(this.examSession);
    this.syncExamTimerNow();
    if (this.examSession.status!=='running') return true;
    this.renderExamQuestion();
    this.startExamTimer();
    this.saveExamDraft(true);
    this.showToast(`已恢复上次模考（剩余 ${this.formatExamClock(this.examSession.remainingSec)}）`);
    return true;
  }

  maybePromptResumeExamDraft() {
    if (this.getCurrentBank()?._lazyStub || this.examSession || !this.currentBankId || !this.dom || !this.dom.examScreen) return false;
    if (typeof window !== 'undefined' && window.__ACTIVATION_GATE_ACTIVE) return false;
    if (this.dom.appNoticeScreen && this.dom.appNoticeScreen.classList.contains('notice-visible')) return false;
    if (this.dom.onboardingScreen && this.dom.onboardingScreen.classList.contains('onboarding-visible')) return false;
    const bid = String(this.currentBankId);
    if (this._examDraftPromptedBank === bid) return false;
    const draft = this.getExamDraft(bid);
    if (!draft) return false;
    this._examDraftPromptedBank = bid;
    if (typeof this.showConfirm !== 'function') return false;
    const answeredCount = Object.keys(draft.answers || {}).length;
    const totalCount = Array.isArray(draft.questionIds) ? draft.questionIds.length : 0;
    const remClock = this.formatExamClock(draft.remainingSec || 0);
    this.showConfirm({
      title: '继续上次未完成的模考？',
      message: `检测到上次未交卷模考进度：${draft.scopeName || '全真模拟'}\n已答 ${answeredCount} / ${totalCount} 题 · 剩余时间 ${remClock}。\n选择“继续考试”将立即恢复试卷，取消后仍可在模考设置中继续。`,
      icon: 'i-zap',
      confirmText: '继续考试',
      confirmClass: 'primary',
      onConfirm: () => {
        this.resumeExamFromDraft(bid);
      }
    });
    return true;
  }

  // 打开组卷设置与记录中心弹窗
  openExamSetup(initialTab = 'setup') {
    this.initPaperSettings();
    this.closeBankDrawer();

    this.examSelectedChapters = this.loadExamChapterSelection();
    this.renderExamChapterPicker();
    this.syncExamSetupChips();
    this.renderExamDraftBanner();
    this.updateExamLastResultLine();
    this.renderExamHistoryList();
    this.switchExamSetupTab(initialTab === 'history' ? 'history' : 'setup');

    if (this.dom.examSetupModal && !this.dom.examSetupModal.classList.contains('open')) {
      this._examSetupOrigin = document.activeElement;
      this.dom.examSetupModal.classList.add('open');
      this.dom.examSetupCloseBtn?.focus?.({ preventScroll: true });
    }
  }
}, {
  published: '_examDraftGeneration _examSetupOrigin _saveExamDraftTimer',
  inputs: 'banks currentBankId currentChapterId dom examConfig',
  state: '_activeStealthQuestion _examDraftGeneration _examDraftPromptedBank _examSetupOrigin _practiceContext' + ' ' +
    '_saveExamDraftTimer _viewingStealthQuestion examSelectedChapters examSession examSetupActiveTab' + ' ' +
    'onboardingPage',
  elements: 'appNoticeScreen examDraftBanner examDraftMeta examHistoryActions examLastResultLine examResultScreen' + ' ' +
    'examScreen examSetupActions examSetupCloseBtn examSetupModal examSetupTabHistory examSetupTabSetup' + ' ' +
    'examSetupTabs examSheetOverlay onboardingDoneText onboardingDots onboardingScreen onboardingTrack',
  services: 'cleanPaper clearAutoAdvanceTimers closeBankDrawer closeExamSetup endLessonSession escapeHtml' + ' ' +
    'formatExamClock getBankShortName getCurrentBank initPaperSettings isExamAnswerCorrect' + ' ' +
    'objectiveQuestion openExamRecord renderExamChapterPicker renderExamHistoryList renderExamQuestion' + ' ' +
    'restorePaperOrder showConfirm showToast startExamTimer stopSpeaking syncExamSetupChips' + ' ' +
    'syncExamTimerNow trackExamTime uiMotionAllowed'
});
