// [分片→app.js] 组卷开考、防后台节流的倒计时、模考作答判定与渲染｜只改分片；改完 npm run build:app
QuizFeatures.define(class ExamRunning {
  // 组卷开考：Fisher-Yates 乱序抽题，基于真实时间差的倒计时 (防后台节流)
  startExam() {
    // 进入模考前停止练习界面的朗读与自动切题状态
    this.stopSpeaking();
    this.clearAutoAdvanceTimers();
    this._activeStealthQuestion = null;
    this._viewingStealthQuestion = null;
    const bank = this.getCurrentBank();
    if (!bank || !bank.questions || bank.questions.length === 0) {
      this.showToast('当前题库暂无题目，无法组卷');
      return;
    }

    const cfg = this.examConfig;
    let pool;
    let scopeName;
    if (cfg.scope === 'custom') {
      if (!Array.isArray(this.examSelectedChapters)) {
        this.examSelectedChapters = this.loadExamChapterSelection();
      }
      const selectedIds = new Set(this.examSelectedChapters.map(String));
      if (selectedIds.size === 0) {
        this.showToast('请至少勾选一个考试章节');
        return;
      }
      pool = bank.questions.filter(q => selectedIds.has(String(q.chapterId)));
      const selectedTitles = (bank.chapters || [])
        .filter(ch => selectedIds.has(String(ch.id)))
        .map(ch => ch.title.replace(/^第[一二三四五六七八九十百]+章\s*/, ''));
      scopeName = selectedTitles.length <= 2
        ? `自选章节 · ${selectedTitles.join(' + ')}`
        : `自选章节 · ${selectedTitles.length} 章组合`;
    } else {
      pool = [...bank.questions];
      scopeName = `${this.getBankShortName(bank)} 全库随机`;
    }
    pool = this.runHook('exam:filterPool', pool, { app: this, bank, config: cfg }) || pool;
    if (pool.length === 0) {
      this.showToast('当前范围暂无题目，无法组卷');
      return;
    }

    const draw=this.composePaper(pool);
    if (draw.error) {
      if (this._tool) this._tool('paper-settings').open=true;
      this.showToast(draw.error);
      return;
    }
    const questions=JSON.parse(JSON.stringify(draw.questions));
    const count=questions.length;
    const wantCount=draw.mode==='fixed' || cfg.count==='all' ? count : Number(cfg.count);
    if (draw.mode!=='random') scopeName+=' · 章节配额';

    this.closeExamSetup();

    this.endLessonSession();
    this.examSession = {
      view: 'running',
      status: 'running',
      bankId: this.currentBankId,
      scopeName,
      questions,
      answers: {},
      autoNextCorrect: cfg.autoNextCorrect === true,
      instantFeedback: cfg.autoNextCorrect === true || (cfg.instantFeedback === true && this.isDesktopShortcutEnv()),
      pendingMultipleAnswers: new Map(),
      optionOrderMap: {},
      currentIndex: 0,
      reviewList: null,
      reviewIndex: 0,
      reviewWrongOnly: false,
      durationSec: cfg.durationMin * 60,
      remainingSec: cfg.durationMin * 60,
      startStamp: Date.now(),
      result: null
    };

    this._practiceContext=null;
    this.freezePaper(this.examSession,draw,bank);
    if (wantCount > count) {
      this.showToast(`当前范围仅有 ${count} 题，已按 ${count} 题组卷`);
    }

    this.dom.examResultScreen.classList.remove('open');
    this.dom.examSheetOverlay.classList.remove('open');
    this.dom.examScreen.classList.add('open');

    this.renderExamQuestion();
    this.startExamTimer();
    this.saveExamDraft(true);
  }

  // 后台节流或主线程繁忙时，下一次计时回调可能晚于点击。
  canAnswerExam(s) {
    if (!s || s.view !== 'running' || s.status !== 'running') return false;
    if (Date.now() >= Number(s.startStamp) + s.durationSec * 1000) {
      this.submitExam(true);
      return false;
    }
    return true;
  }

  syncExamTimerNow() {
    const s = this.examSession;
    if (!s || s.view !== 'running') return;
    const elapsed = Math.max(0, Math.floor((Date.now() - s.startStamp) / 1000));
    s.remainingSec = Math.max(0, Math.min(s.durationSec, s.durationSec - elapsed));
    this.updateExamTimerUI();
    if (s.remainingSec <= 0) {
      this.submitExam(true);
    }
  }

  startExamTimer() {
    this.stopExamTimer();
    this._examTimerTickCount = 0;
    this._examTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      this.syncExamTimerNow();
      this._examTimerTickCount = (this._examTimerTickCount || 0) + 1;
      if (this._examTimerTickCount % 10 === 0 && this.examSession && this.examSession.view === 'running') {
        this.saveExamDraft(true);
      }
    }, 1000);
    this.updateExamTimerUI();
  }

  stopExamTimer() {
    if (this._examTimer) {
      clearInterval(this._examTimer);
      this._examTimer = null;
    }
  }

  formatExamClock(totalSec) {
    const sec = Math.max(0, Math.floor(totalSec));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  updateExamTimerUI() {
    const s = this.examSession;
    if (!s || !this.dom.examTimer) return;
    if (s.view === 'running') {
      this.dom.examTimer.textContent = this.formatExamClock(s.remainingSec);
      this.dom.examTimer.classList.remove('warning', 'critical', 'settled');
      if (s.remainingSec <= 60) {
        this.dom.examTimer.classList.add('critical');
      } else if (s.remainingSec <= 300) {
        this.dom.examTimer.classList.add('warning');
      }
    } else {
      this.dom.examTimer.textContent = `用时 ${this.formatExamClock(s.result ? s.result.usedSec : 0)}`;
      this.dom.examTimer.classList.remove('warning', 'critical');
      this.dom.examTimer.classList.add('settled');
    }
  }

  // 当前激活题集与索引 (running=整卷 / review=回顾列表)
  getExamActiveList() {
    const s = this.examSession;
    if (!s) return [];
    return s.view === 'review' ? s.reviewList : s.questions;
  }

  getExamActiveIndex() {
    const s = this.examSession;
    if (!s) return 0;
    return s.view === 'review' ? s.reviewIndex : s.currentIndex;
  }

  setExamActiveIndex(idx) {
    const s = this.examSession;
    if (!s) return;
    if (s.view === 'review') s.reviewIndex = idx;
    else s.currentIndex = idx;
  }

  isExamAnswerCorrect(q) {
    const s = this.examSession;
    if (!s || !q) return false;
    const sel = s.answers[q.id];
    if (!sel) return false;
    const normSel = this.normalizeAnswerKeys(sel);
    const normAns = s.paper?.keys[q.id] || (typeof this.resolveCanonicalAnswerKeys === 'function' ? this.resolveCanonicalAnswerKeys(q) : '') || this.normalizeAnswerKeys(q.answer);
    return Boolean(normSel && normAns && normSel === normAns);
  }

  renderExamQuestion({ keepScroll = false } = {}) {
    this.endLessonSession();
    // 模考内切题时停止上一题的朗读
    this.stopSpeaking();
    // 同练习主界面：重渲染前清掉划词选区，避免僵尸选区导致后续长按选不中单词
    if (this.getSelectedTextInfo && this.getSelectedTextInfo()) {
      this.clearTextSelection();
      this.hideTextTransCard();
    }
    const s = this.examSession;
    if (!s) return;
    if (!keepScroll && this.dom.examBody) this.dom.examBody.scrollTop = 0;
    const isReview = s.view === 'review';
    const q = this.getExamActiveList()[this.getExamActiveIndex()];
    this.trackExamTime(q);
    this.setupExamMark(q);

    if (!q) {
      if (typeof this.unpinQuestionImage === 'function') this.unpinQuestionImage();
      if (this.dom.examCard) this.dom.examCard.style.display = 'none';
      if (this.dom.examEmptyBox) {
        this.dom.examEmptyBox.style.display = 'block';
        this.dom.examEmptyBox.innerHTML = `
          <h3>${s.reviewWrongOnly ? '本次模考没有错题' : '试卷为空'}</h3>
          <p>${s.reviewWrongOnly ? '全部题目均回答正确，继续保持！' : '请返回成绩单或退出模考。'}</p>
        `;
      }
      this.updateExamHud();
      return;
    }
    if (this.dom.examCard) this.dom.examCard.style.display = 'flex';
    if (this.dom.examEmptyBox) this.dom.examEmptyBox.style.display = 'none';
    if (typeof this.syncPinnedImageForQuestion === 'function') {
      this.syncPinnedImageForQuestion(`exam_${s.bankId || this.currentBankId}_${q.id}`, true);
    }

    const submitted = s.answers[q.id];
    const revealAnswer = isReview || Boolean(s.instantFeedback && submitted);
    const selected = submitted || s.pendingMultipleAnswers?.get(String(q.id));
    const isMultiple = this.isMultipleQuestion(q);
    const needsConfirmation = Boolean(s.instantFeedback && isMultiple && !revealAnswer);
    const typeNames = { single: '单选题', multiple: '多选题', indefinite: '不定项', judge: '判断题' };
    this.dom.examTypeTag.textContent = typeNames[q.type] || (isMultiple ? '多选题' : '单选题');

    if (isReview) {
      const paperIdx = s.questions.indexOf(q) + 1;
      const prefix = s.reviewWrongOnly ? '错题回顾' : '试卷回顾';
      this.dom.examIdxTag.textContent = `${prefix} 第 ${this.getExamActiveIndex() + 1} / ${s.reviewList.length} 题 · 原卷第 ${paperIdx} 题`;
    } else {
      this.dom.examIdxTag.textContent = `第 ${s.currentIndex + 1} / ${s.questions.length} 题`;
    }

    if (this.dom.examAnsweredTag) {
      if (revealAnswer) {
        if (!submitted) {
          this.dom.examAnsweredTag.textContent = '未作答';
          this.dom.examAnsweredTag.className = 'exam-answered-tag blank';
        } else if (this.isExamAnswerCorrect(q)) {
          this.dom.examAnsweredTag.textContent = '回答正确';
          this.dom.examAnsweredTag.className = 'exam-answered-tag ok';
        } else {
          this.dom.examAnsweredTag.textContent = '回答错误';
          this.dom.examAnsweredTag.className = 'exam-answered-tag bad';
        }
      } else {
        const has = Boolean(submitted);
        this.dom.examAnsweredTag.textContent = has ? '已作答' : '未作答';
        this.dom.examAnsweredTag.className = has ? 'exam-answered-tag ok' : 'exam-answered-tag';
      }
    }

    this.dom.examQuestionTitle.innerHTML = this.formatQuestionStem(isReview?q.question:this.readingText(q));
    this.fitQuestionFontSize(this.dom.examQuestionTitle);
    this.setupImageFallbacks(this.dom.examQuestionTitle);

    if (q.translation && this.dom.examStemTransBox && isReview) {
      const examTransCard = this.dom.examStemTransBox.querySelector('.stem-trans-card');
      this.dom.examStemTransText.innerHTML = this.formatAnswerTranslation(q.translation);
      if (this.dom.examStemTransBadge) this.dom.examStemTransBadge.textContent = '题目汉译';
      if (examTransCard) examTransCard.classList.add('is-answer');
      this.dom.examStemTransBox.style.display = this.showEnglishTranslation ? 'flex' : 'none';
    } else if (this.dom.examStemTransBox) {
      if (this.dom.examStemTransText) this.dom.examStemTransText.textContent = '';
      this.dom.examStemTransBox.style.display = 'none';
    }

    // 英语题库：模考内也提供题干朗读（与练习模式保持一致）
    if (this.dom.examSpeakBtn) {
      this.dom.examSpeakBtn.style.display = isReview && q.translation ? 'inline-flex' : 'none';
    }
    this.syncSpeakButtons();

    const userSelSet = this.extractAnswerKeySet(selected);
    const examOptView = this.getQuestionDisplayView(q, { mode: 'exam' });
    const validOptions = examOptView.options;
    const examAnsSet = revealAnswer ? this.extractAnswerKeySet(this.resolveCanonicalAnswerKeys(q) || q.answer) : null;
    const fragment = document.createDocumentFragment();

    validOptions.forEach(opt => {
      const origKey = opt.origKey;
      const displayKey = opt.displayKey;
      const item = document.createElement('div');
      item.className = 'option-item';
      item.dataset.key = origKey;

      let userBadgeHtml = '';
      if (revealAnswer) {
        item.classList.add('locked');
        const isUserPick = userSelSet.has(origKey);
        if (examAnsSet.has(origKey)) item.classList.add('correct');
        else if (isUserPick) item.classList.add('wrong');
        if (isUserPick) {
          userBadgeHtml = '<span class="option-user-badge">你的选择</span>';
        }
      } else {
        if (userSelSet.has(origKey)) item.classList.add('selected');
        item.addEventListener('click', e => {
          if (this.examSession !== s || this.getExamActiveList()[this.getExamActiveIndex()] !== q ||
              e.target?.closest?.('img, button, a') || this.hasActiveTextSelection()) return;
          this.handleExamOptionClick(origKey);
        });
      }

      let optTransHtml = '';
      if (isReview && q.optionTranslations) {
        const optTrans = q.optionTranslations[origKey] || '';
        if (optTrans) optTransHtml = `<div class="option-translation">${this.escapeHtml(optTrans)}</div>`;
      }
      item.innerHTML = `
        <div class="option-key">${this.escapeHtml(displayKey)}</div>
        <div class="option-text">${this.formatRichText(isReview?opt.text:this.readingText(q,opt.text))}${optTransHtml}</div>
        ${userBadgeHtml}
      `;
      this.setupImageFallbacks(item);
      fragment.appendChild(item);
    });

    this.dom.examOptionsList.innerHTML = '';
    this.dom.examOptionsList.classList.toggle('ur-answered', revealAnswer);
    if (this.desktopLayout) this.applyQuestionOptionsLayout(this.dom.examOptionsList, q, validOptions);
    this.dom.examOptionsList.appendChild(fragment);

    if (this.dom.examMultiTip) {
      this.dom.examMultiTip.style.display = !s.instantFeedback && !isReview && isMultiple ? 'block' : 'none';
    }
    if (this.dom.examMultiSubmitWrap) this.dom.examMultiSubmitWrap.hidden = !needsConfirmation;
    if (this.dom.examMultiSubmitBtn) this.dom.examMultiSubmitBtn.disabled = !needsConfirmation || !selected;

    if (isMultiple && !revealAnswer) this.updateMultiSummary(needsConfirmation ? this.dom.examMultiSubmitBtn : this.dom.examMultiTip, selected, examOptView, !needsConfirmation);
    this.dom.examReviewPanel.classList.toggle('show', revealAnswer);
    if (revealAnswer) {
      const sel = submitted;
      const isOk = Boolean(sel && this.isExamAnswerCorrect(q));
      if (!sel) {
        this.dom.examResultBanner.className = 'result-banner is-wrong';
        this.dom.examResultBanner.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-info"></use></svg><span>未作答 (本题不得分)</span>';
      } else if (isOk) {
        this.dom.examResultBanner.className = 'result-banner is-correct';
        this.dom.examResultBanner.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-check-circle"></use></svg><span>回答正确</span>';
      } else {
        this.dom.examResultBanner.className = 'result-banner is-wrong';
        this.dom.examResultBanner.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-x-circle"></use></svg><span>回答错误</span>';
      }
      if (this.dom.examUserAnswer && this.dom.examUserAnswerWrap) {
        const origToDisp = examOptView && examOptView.origToDisplay;
        let userDisp = '未作答';
        if (sel) {
          const mapped = Array.from(userSelSet)
            .map(k => (origToDisp && origToDisp[k]) || k)
            .sort()
            .join('');
          userDisp = mapped || String(sel);
        }
        this.dom.examUserAnswer.textContent = userDisp;
        this.dom.examUserAnswerWrap.classList.toggle('is-ok', Boolean(sel && isOk));
        this.dom.examUserAnswerWrap.classList.toggle('is-bad', Boolean(sel && !isOk));
        this.dom.examUserAnswerWrap.classList.toggle('is-blank', !sel);
      }
      this.dom.examCorrectAnswer.textContent = examOptView.displayAnswer || (Array.isArray(q.answer) ? q.answer.join('') : q.answer);
      if (isReview) this.renderAnalysisDetails(q, this.dom.examAnalysisInner);
      else {
        // Opt-in feedback locks this submission. Keep other notes and AI out of the running paper.
        this.dom.examAnalysisInner.textContent=q.analysis?'题库原文 · '+this.stripHtml(q.analysis):'本题暂无文字解析。';
      }
    } else {
      this.dom.examResultBanner.textContent = '';
      if (this.dom.examUserAnswer) this.dom.examUserAnswer.textContent = '';
      this.dom.examCorrectAnswer.textContent = '';
      this.dom.examAnalysisInner.textContent = '';
    }

    this.updateExamHud();
  }
}, {
  inputs: '_tool currentBankId desktopLayout dom examConfig showEnglishTranslation',
  state: '_activeStealthQuestion _examTimer _examTimerTickCount _practiceContext _viewingStealthQuestion' + ' ' +
    'examSelectedChapters examSession',
  elements: 'examAnalysisInner examAnsweredTag examBody examCard examCorrectAnswer examEmptyBox examIdxTag' + ' ' +
    'examMultiSubmitBtn examMultiSubmitWrap examMultiTip examOptionsList examQuestionTitle' + ' ' +
    'examResultBanner examResultScreen examReviewPanel examScreen examSheetOverlay examSpeakBtn' + ' ' +
    'examStemTransBadge examStemTransBox examStemTransText examTimer examTypeTag examUserAnswer' + ' ' +
    'examUserAnswerWrap',
  services: 'applyQuestionOptionsLayout clearAutoAdvanceTimers clearTextSelection closeExamSetup composePaper' + ' ' +
    'endLessonSession escapeHtml extractAnswerKeySet fitQuestionFontSize formatAnswerTranslation' + ' ' +
    'formatQuestionStem formatRichText freezePaper getBankShortName getCurrentBank getQuestionDisplayView' + ' ' +
    'getSelectedTextInfo handleExamOptionClick hasActiveTextSelection hideTextTransCard' + ' ' +
    'isDesktopShortcutEnv isMultipleQuestion loadExamChapterSelection normalizeAnswerKeys readingText' + ' ' +
    'renderAnalysisDetails resolveCanonicalAnswerKeys runHook saveExamDraft setupExamMark' + ' ' +
    'setupImageFallbacks showToast stopSpeaking stripHtml submitExam syncPinnedImageForQuestion' + ' ' +
    'syncSpeakButtons trackExamTime unpinQuestionImage updateExamHud updateMultiSummary'
});
