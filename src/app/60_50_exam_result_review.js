// [分片→app.js] 模考作答与提交、模考答题卡、交卷/退出确认、成绩单与错题回顾｜只改分片；改完 npm run build:app
QuizFeatures.define(class ExamResultReview {
  // 逐题模式的多选草稿只更新选中态，确认后才计入作答。
  handleExamOptionClick(key) {
    const s = this.examSession;
    if (!this.canAnswerExam(s)) return;
    const q = this.getExamActiveList()[this.getExamActiveIndex()];
    if (!q || (s.instantFeedback && s.answers[q.id])) return;
    this.clearTextSelection();
    this.hideTextTransCard();
    this._textSelDismissAt = 0;
    this._textSelEverActive = false;

    const isMultiple = this.isMultipleQuestion(q);
    const pending = s.instantFeedback && isMultiple;
    let selected = key;
    if (isMultiple) {
      const qKey = String(q.id);
      const previous = pending ? s.pendingMultipleAnswers.get(qKey) : s.answers[q.id];
      const keys = new Set((previous || '').split(''));
      if (keys.has(key)) keys.delete(key);
      else keys.add(key);
      selected = Array.from(keys).sort().join('');
      this.updateMultiSummary(pending ? this.dom.examMultiSubmitBtn : this.dom.examMultiTip,
        selected, this.getQuestionDisplayView(q, { mode: 'exam' }), !pending);
      if (pending) {
        if (selected) s.pendingMultipleAnswers.set(qKey, selected);
        else s.pendingMultipleAnswers.delete(qKey);
        if (this.dom.examMultiSubmitBtn) this.dom.examMultiSubmitBtn.disabled = !selected;
      }
    }

    if (!pending) {
      if (!isMultiple) this.rememberExamChoice(s,q,selected);
      if (selected) s.answers[q.id] = selected;
      else delete s.answers[q.id];
      if (s.instantFeedback) {
        this.finishExamAnswer(q);
        this.scheduleSaveExamDraft();
        return;
      }
    }

    const userSelSet = this.extractAnswerKeySet(selected);
    this.dom.examOptionsList.querySelectorAll('.option-item').forEach(item => {
      const k = String(item.dataset.key || '').toUpperCase();
      item.classList.toggle('selected', Boolean(k && userSelSet.has(k)));
    });
    if (pending) {
      this.scheduleSaveExamDraft();
      return;
    }

    if (this.dom.examAnsweredTag) {
      const has = Boolean(s.answers[q.id]);
      this.dom.examAnsweredTag.textContent = has ? '已作答' : '未作答';
      this.dom.examAnsweredTag.className = has ? 'exam-answered-tag ok' : 'exam-answered-tag';
    }

    this.updateExamHud();
    if (this.dom.examSheetOverlay.classList.contains('open')) {
      this.renderExamSheet();
    }
    this.scheduleSaveExamDraft();
  }

  submitExamMultipleChoice() {
    const s = this.examSession;
    if (!this.canAnswerExam(s) || !s.instantFeedback) return false;
    const q = this.getExamActiveList()[this.getExamActiveIndex()];
    if (!q || !this.isMultipleQuestion(q) || s.answers[q.id]) return false;
    const qKey = String(q.id);
    const selected = s.pendingMultipleAnswers.get(qKey);
    if (!selected) return false;
    s.answers[q.id] = selected;
    this.rememberExamChoice(s,q,selected);
    s.pendingMultipleAnswers.delete(qKey);
    this.finishExamAnswer(q);
    this.scheduleSaveExamDraft();
    return true;
  }

  finishExamAnswer(q) {
    const s = this.examSession;
    if (s.autoNextCorrect && s.currentIndex < s.questions.length - 1 && this.isExamAnswerCorrect(q)) {
      this.examNavigate(1);
      return;
    }
    this.renderExamQuestion({ keepScroll: true });
  }

  // 刷新模考顶部读数与操作台状态
  updateExamHud() {
    const s = this.examSession;
    if (!s) return;
    const isReview = s.view === 'review';
    const list = this.getExamActiveList();
    const idx = this.getExamActiveIndex();
    if (this.dom.examScreen) this.dom.examScreen.classList.toggle('instant-feedback', !isReview && s.instantFeedback === true);

    let answered = 0;
    s.questions.forEach(q => {
      if (s.answers[q.id]) answered++;
    });

    if (this.dom.examProgressText) {
      this.dom.examProgressText.textContent = isReview
        ? `${s.reviewWrongOnly ? '错题回顾' : '试卷回顾'} · 共 ${list.length} 题`
        : `已答 ${answered} / ${s.questions.length} 题`;
    }
    if (this.dom.examProgressFill) {
      const pct = s.questions.length > 0 ? (answered / s.questions.length) * 100 : 0;
      this.dom.examProgressFill.style.width = `${pct}%`;
    }
    if (this.dom.examModeLabel) {
      this.dom.examModeLabel.textContent = isReview
        ? (s.isHistoryAggregate ? '模考错题汇总' : (s.isHistoryReplay ? '历史模考回顾' : '考后回顾'))
        : (s.instantFeedback ? '逐题反馈模考' : '全真模考');
    }
    if (this.dom.examReviewModeSwitch) {
      const showSwitch = isReview && !s.isHistoryAggregate;
      this.dom.examReviewModeSwitch.style.display = showSwitch ? 'inline-flex' : 'none';
      if (showSwitch) {
        const wantMode = s.reviewWrongOnly ? 'wrong' : 'all';
        this.dom.examReviewModeSwitch.querySelectorAll('[data-review-filter]').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.reviewFilter === wantMode);
        });
      }
    }
    if (this.dom.examScopeName) this.dom.examScopeName.textContent = s.scopeName;

    if (this.dom.examQuitBtn) this.dom.examQuitBtn.style.display = isReview ? 'none' : 'inline-flex';
    if (this.dom.examSubmitBtn) {
      const label = isReview ? '返回成绩单' : '交卷';
      if (this.dom.examSubmitBtn.textContent !== label) this.dom.examSubmitBtn.textContent = label;
      this.dom.examSubmitBtn.title = isReview ? '返回成绩单' : '长按 0.8 秒打开交卷确认；键盘 Enter 同样可确认';
      this.dom.examSubmitBtn.classList.toggle('review-mode', isReview);
    }
    if (this.dom.examPrevBtn) this.dom.examPrevBtn.disabled = idx <= 0;
    if (this.dom.examNextBtn) this.dom.examNextBtn.disabled = idx >= list.length - 1;

    this.updateExamTimerUI();
  }

  examNavigate(step) {
    const s = this.examSession;
    if (!s || (s.view !== 'running' && s.view !== 'review')) return;
    const list = this.getExamActiveList();
    const target = this.getExamActiveIndex() + step;
    if (target < 0 || target >= list.length) return;
    this.setExamActiveIndex(target);

    if (this.dom.examCard) {
      const animClass = step > 0 ? 'slide-left' : 'slide-right';
      this.dom.examCard.classList.remove('slide-left', 'slide-right');
      void this.dom.examCard.offsetWidth;
      this.dom.examCard.classList.add(animClass);
    }

    this.renderExamQuestion();
    if (this.dom.examSheetOverlay.classList.contains('open')) {
      this.renderExamSheet();
    }
    if (s.view === 'running') {
      this.scheduleSaveExamDraft();
    }
  }

  // ================= 模考答题卡 =================
  openExamSheet() {
    if (!this.examSession) return;
    this.trackExamTime(null);
    this.renderExamSheet();
    this.dom.examSheetOverlay.classList.add('open');
  }

  closeExamSheet() {
    if (this.dom.examSheetOverlay) this.dom.examSheetOverlay.classList.remove('open');
    this.trackExamTime(this.examSession?.questions?.[this.examSession.currentIndex]);
  }

  renderExamSheet() {
    const s = this.examSession;
    if (!s) return;
    const isReview = s.view === 'review';
    const list = this.getExamActiveList();
    const curIdx = this.getExamActiveIndex();
    this.renderExamChecks(s);

    if (this.dom.examSheetScopeTip) {
      this.dom.examSheetScopeTip.textContent = isReview
        ? `(${s.reviewWrongOnly ? '仅错题与未答' : '整卷回顾'} 共 ${list.length} 题)`
        : `(共 ${list.length} 题)`;
    }

    let answered = 0, correct = 0, wrong = 0, blank = 0;
    s.questions.forEach(q => {
      const sel = s.answers[q.id];
      if (!sel) blank++;
      else if (this.isExamAnswerCorrect(q)) correct++;
      else wrong++;
      if (sel) answered++;
    });

    if (this.dom.examSheetStatsInner) {
      this.dom.examSheetStatsInner.innerHTML = isReview
        ? `<span class="exam-sheet-stat"><span class="dot correct"></span>答对 <b>${correct}</b></span>
           <span class="exam-sheet-stat"><span class="dot wrong"></span>答错 <b>${wrong}</b></span>
           <span class="exam-sheet-stat"><span class="dot blank"></span>未答 <b>${blank}</b></span>`
        : `<span class="exam-sheet-stat"><span class="dot correct"></span>已答 <b>${answered}</b></span>
           <span class="exam-sheet-stat"><span class="dot blank"></span>未答 <b>${s.questions.length - answered}</b></span>`;
    }

    const tiles = [];
    list.forEach((q, i) => {
      const sel = s.answers[q.id];
      let cls = 'exam-sheet-tile';
      if (i === curIdx) cls += ' current';
      if (isReview) {
        if (!sel) cls += ' is-blank';
        else if (this.isExamAnswerCorrect(q)) cls += ' is-correct';
        else cls += ' is-wrong';
      } else if (sel) {
        cls += ' is-answered';
      }
      tiles.push(`<div class="${cls}" data-idx="${i}">${i + 1}</div>`);
    });
    if (tiles.length > 120) {
      const CHUNK_SIZE = 100;
      const chunks = [];
      for (let i = 0; i < tiles.length; i += CHUNK_SIZE) {
        const chunkCount = Math.min(CHUNK_SIZE, tiles.length - i);
        const estH = typeof this._estimateSheetChunkHeight === 'function'
          ? this._estimateSheetChunkHeight(chunkCount, this.dom.examSheetTiles)
          : Math.max(80, Math.ceil(chunkCount / 6) * 52);
        chunks.push(`<div class="sheet-tile-chunk" data-chunk-idx="${chunks.length}" style="--chunk-intrinsic-h:${estH}px">${tiles.slice(i, i + CHUNK_SIZE).join('')}</div>`);
      }
      if (this.dom.examSheetTiles.classList) this.dom.examSheetTiles.classList.add('is-chunked');
      this.dom.examSheetTiles.innerHTML = chunks.join('');
    } else {
      if (this.dom.examSheetTiles.classList) this.dom.examSheetTiles.classList.remove('is-chunked');
      this.dom.examSheetTiles.innerHTML = tiles.join('');
    }
  }

  // ================= 交卷判分与成绩单 =================
  confirmSubmitExam() {
    const s = this.examSession;
    if (!s || s.view !== 'running') return;
    this.stopSpeaking();
    let blank = 0;
    s.questions.forEach(q => {
      if (!s.answers[q.id]) blank++;
    });
    const pendingTip = s.pendingMultipleAnswers?.size ? '勾选后尚未确认的多选题也计为未答。\n' : '';
    const msg = blank > 0
      ? `还有 ${blank} 题未作答，交卷后未答题将按错误计分。\n${pendingTip}确定现在交卷吗？`
      : `全部 ${s.questions.length} 题均已作答完毕。\n确定交卷并查看成绩单吗？`;
    this.showConfirm({
      title: '确认交卷',
      message: (s.paper ? '待检查 '+s.paper.marks.length+' 题，改过答案 '+this.examChecks(s)[2].length+' 题，可从答题卡依次查看。\n' : '') + msg,
      icon: 'i-check-circle',
      confirmText: '确认交卷',
      confirmClass: 'primary',
      onConfirm: () => {
        if (this.examSession !== s || s.view !== 'running' || s.status !== 'running') return;
        this.submitExam(false);
      }
    });
  }

  confirmQuitExam() {
    const s = this.examSession;
    if (!s || s.view !== 'running' || s.status !== 'running') return;
    this.showConfirm({
      title: '放弃本次考试',
      message: '考试尚未交卷，放弃后本次作答将不作任何记录 (也不会计入错题本)。\n确定要放弃考试并返回练习吗？',
      icon: 'i-alert',
      confirmText: '放弃考试',
      confirmClass: 'danger',
      onConfirm: () => {
        if (this.examSession !== s || s.view !== 'running' || s.status !== 'running') return;
        this.exitExam();
        this.showToast('已放弃本次模考，未记录任何作答');
      }
    });
  }

  submitExam(auto) {
    const s = this.examSession;
    if (!s || s.status !== 'running') return;
    this.cancelExamHold?.();
    if (typeof this.closeConfirmModal === 'function') this.closeConfirmModal();
    this.stopExamTimer();
    // 交卷时可能仍有最后一次选项的防抖写入，失败恢复应尽量保留这次选择。
    if (this._saveExamDraftTimer) this.saveExamDraft(true);
    this.trackExamTime(null);

    // 以真实时间差结算最终用时（钳制时钟回拨负值）
    const elapsed = Math.max(0, Math.floor((Date.now() - s.startStamp) / 1000));
    s.remainingSec = Math.max(0, Math.min(s.durationSec, s.durationSec - elapsed));

    let correct = 0, wrong = 0, blank = 0;
    const wrongQuestions = [];
    s.questions.forEach(q => {
      const sel = s.answers[q.id];
      if (!sel) {
        blank++;
        return;
      }
      if (this.isExamAnswerCorrect(q)) {
        correct++;
      } else {
        wrong++;
        wrongQuestions.push(q);
      }
    });

    const total = s.questions.length;
    const score = total > 0 ? Math.round((correct / total) * 100) : 0;
    const usedSec = Math.max(0, s.durationSec - s.remainingSec);

    // 答错的题目自动写入平时练习错题本（写入开考所属题库，防止切库写串）
    if (wrongQuestions.length > 0) {
      const targetBankId = s.bankId || this.currentBankId;
      if (targetBankId) {
        if (!this.userAnswersMap[targetBankId]) this.userAnswersMap[targetBankId] = {};
        if (!this.wrongCountsMap[targetBankId]) this.wrongCountsMap[targetBankId] = {};
        const bankAnswers = this.userAnswersMap[targetBankId];
        const bankWrongCounts = this.wrongCountsMap[targetBankId];
        wrongQuestions.forEach(q => {
          // 之前的提交可能仅写成了错题记录，恢复同一试卷后不要再次累加。
          const attemptId = s.paper?.id && s.paper.id + '_' + q.id;
          const repeated = attemptId && (bankAnswers[q.id]?.attemptId === attemptId ||
            this.learningBook(targetBankId).history[q.id]?.some(a => a.attemptId === attemptId));
          // A retained draft can be submitted after further practice or a wrong-list removal.
          // Its score still needs saving, but the original attempt must not overwrite newer work.
          if (repeated) return;
          const wc = (bankWrongCounts[q.id] || 0) + 1;
          bankWrongCounts[q.id] = wc;
          bankAnswers[q.id] = Object.assign({}, bankAnswers[q.id] || {}, {
            selected: s.answers[q.id],
            answered: true,
            isCorrect: false,
            wrongCount: wc,
            updatedAt: Date.now()
          });
        });
        this.flushSaveBankWrongCounts(targetBankId);
      }
    }

    this.captureExamAttempts(s);
    if (wrongQuestions.length) this.flushSaveBankAnswers(s.bankId || this.currentBankId);
    s.status = 'submitted';
    s.result = { score, total, correct, wrong, blank, usedSec };
    // 写入完整模考记录 (每题库最多保留 50 次，含题序、作答与错题 ID)
    const record = this.buildExamHistoryRecord(s, s.result);
    s.historyRecordId = record.id;
    s.finishedAt = record.t;
    const generation = this._examDraftGeneration;
    const bankId = s.bankId || this.currentBankId;
    const save = () => {
      // 不原地修改存储缓存。重试只写成绩，不重复计入作答、错题或复习。
      const history = this.getExamHistory(bankId).filter(h => h?.id !== record.id);
      const saved = this.saveExamHistory(history.concat(record), bankId);
      const finish = ok => {
        if (!ok) {
          this.showToast('模考记录保存失败，请检查剩余空间后重试', 8000, { label:'重试', handler:save });
          return false;
        }
        // 迟到的提交回执不得清除新开试卷的草稿或防抖定时器。
        if (generation === this._examDraftGeneration) this.clearExamDraft(bankId);
        this.showToast(auto ? '考试时间已到，已自动交卷并保存模考记录' : '交卷完成，已保存模考记录');
        return true;
      };
      return saved?.then ? saved.then(finish) : finish(saved);
    };
    s.view = 'result';
    const completion = save();
    this.renderExamResult();
    return completion;
  }

  renderExamResult() {
    const s = this.examSession;
    if (!s || !s.result) return;
    const r = s.result;

    if (this.dom.examScreen) this.dom.examScreen.classList.remove('open');
    if (this.dom.examSheetOverlay) this.dom.examSheetOverlay.classList.remove('open');
    if (this.dom.examResultScreen) this.dom.examResultScreen.classList.add('open');

    if (this.dom.examResultTitle) {
      this.dom.examResultTitle.textContent = s.isHistoryAggregate
        ? '历次模考错题汇总'
        : (s.isHistoryReplay ? '历史模考 · 成绩单' : '全真模考 · 成绩单');
    }
    if (this.dom.examScoreCircle) {
      this.dom.examScoreCircle.style.setProperty('--exam-score-pct', String(r.score));
      this.dom.examScoreCircle.style.setProperty('--exam-score-color', r.score >= 60 ? 'var(--success)' : 'var(--error)');
    }
    if (this.dom.examScoreNum) this.dom.examScoreNum.textContent = r.score;
    if (this.dom.examScoreVerdict) {
      if (s.isHistoryAggregate) {
        this.dom.examScoreVerdict.innerHTML = `<span style="color: var(--error);">共汇总 ${r.total} 道错题与未答题</span>`;
      } else if (r.score >= 60) {
        this.dom.examScoreVerdict.innerHTML = `<span style="color: var(--success);">恭喜及格</span> · 超过及格线 ${r.score - 60} 分`;
      } else {
        this.dom.examScoreVerdict.innerHTML = `<span style="color: var(--error);">未达及格线</span> · 距 60 分及格还差 ${60 - r.score} 分`;
      }
    }
    if (this.dom.examResultMeta) {
      const timeTag = s.finishedAt ? ` · ${this.formatExamTimestamp(s.finishedAt)}` : '';
      this.dom.examResultMeta.textContent = `${s.scopeName} · ${r.total} 题${timeTag}`;
    }
    if (this.dom.examStatTotal) this.dom.examStatTotal.textContent = r.total;
    if (this.dom.examStatCorrect) this.dom.examStatCorrect.textContent = r.correct;
    if (this.dom.examStatWrong) this.dom.examStatWrong.textContent = r.wrong;
    if (this.dom.examStatBlank) this.dom.examStatBlank.textContent = r.blank;
    if (this.dom.examStatTime) this.dom.examStatTime.textContent = this.formatExamClock(r.usedSec);

    if (this.dom.examWrongNote) {
      if (r.wrong > 0 && !s.isHistoryReplay) {
        this.dom.examWrongNote.style.display = 'block';
        this.dom.examWrongNote.textContent = `本次模考已自动保存至「模考记录」，答错的 ${r.wrong} 题也已同步加入错题本。`;
      } else if (s.isHistoryReplay && (r.wrong + r.blank) > 0) {
        this.dom.examWrongNote.style.display = 'block';
        this.dom.examWrongNote.textContent = `本次共含 ${r.wrong} 题答错、${r.blank} 题未答，点击下方题目可直达解析对比。`;
      } else {
        this.dom.examWrongNote.style.display = 'none';
      }
    }
    if (this.dom.examReviewWrongBtn) {
      this.dom.examReviewWrongBtn.disabled = (r.wrong + r.blank) === 0;
    }

    this.examResultListFilter = (r.wrong + r.blank) > 0 ? 'wrong' : 'all';
    this.renderPaperResults(s);
    this.renderExamResultQuestionList();
  }

  /**
   * 在成绩单页渲染本次模考题目与错题清单，支持按错题/整卷/答对筛选并一键直达解析。
   */
  renderExamResultQuestionList() {
    const s = this.examSession;
    const sec = this.dom.examResultListSection;
    const listEl = this.dom.examResultQList;
    if (!sec || !listEl) return;
    if (!s || !Array.isArray(s.questions) || s.questions.length === 0) {
      sec.style.display = 'none';
      return;
    }
    sec.style.display = 'block';

    const wrongRows = [];
    const correctRows = [];
    const allRows = [];

    s.questions.forEach((q, idx) => {
      if (!q) return;
      const sel = s.answers[q.id];
      const isOk = Boolean(sel && this.isExamAnswerCorrect(q));
      const status = !sel ? 'blank' : (isOk ? 'correct' : 'wrong');
      const row = { q, paperNo: idx + 1, sel: sel || '', status };
      allRows.push(row);
      if (status === 'correct') correctRows.push(row);
      else wrongRows.push(row);
    });

    const filter = this.examResultListFilter || 'wrong';
    const tabsEl = this.dom.examResultListTabs;
    if (tabsEl) {
      const counts = { wrong: wrongRows.length, all: allRows.length, correct: correctRows.length };
      const labels = { wrong: '错题与未答', all: '全部题目', correct: '答对' };
      tabsEl.querySelectorAll('[data-result-filter]').forEach(btn => {
        const f = btn.dataset.resultFilter;
        btn.classList.toggle('active', f === filter);
        if (labels[f] != null) btn.textContent = `${labels[f]} (${counts[f] || 0})`;
      });
    }

    const activeRows = filter === 'wrong' ? wrongRows : (filter === 'correct' ? correctRows : allRows);
    if (activeRows.length === 0) {
      const emptyMsg = filter === 'wrong' ? '本次模考全部答对，没有错题！' : '当前分类暂无题目';
      listEl.innerHTML = `<div class="exam-result-q-empty">${emptyMsg}</div>`;
      return;
    }

    listEl.innerHTML = activeRows.map(row => {
      const q = row.q;
      const stem = String(q.question || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const preview = stem.length > 72 ? `${stem.slice(0, 72)}…` : (stem || '（图片或富文本题目）');
      const optView = typeof this.getQuestionDisplayView === 'function' ? this.getQuestionDisplayView(q, { mode: 'exam' }) : null;
      const origToDisp = optView && optView.origToDisplay;
      const canonicalAns = (typeof this.resolveCanonicalAnswerKeys === 'function' ? this.resolveCanonicalAnswerKeys(q) : '') || (Array.isArray(q.answer) ? q.answer.join('') : String(q.answer || ''));
      const displayAns = (optView && optView.displayAnswer) || canonicalAns;
      let displaySel = row.sel;
      if (row.sel && origToDisp && typeof this.extractAnswerKeySet === 'function') {
        const mapped = Array.from(this.extractAnswerKeySet(row.sel))
          .map(k => origToDisp[k] || k)
          .sort()
          .join('');
        if (mapped) displaySel = mapped;
      }
      const statusCls = row.status === 'correct' ? 'is-ok' : (row.status === 'wrong' ? 'is-bad' : 'is-blank');
      const statusText = row.status === 'correct' ? '答对' : (row.status === 'wrong' ? '答错' : '未答');
      const ansText = row.status === 'blank'
        ? `未答 · 正解 ${this.escapeHtml(displayAns)}`
        : (row.status === 'wrong'
          ? `你选 ${this.escapeHtml(displaySel)} · 正解 ${this.escapeHtml(displayAns)}`
          : `选择 ${this.escapeHtml(displaySel)}`);
      return `
        <button type="button" class="exam-result-q-row ${statusCls}" data-exam-qid="${this.escapeHtml(String(q.id))}">
          <span class="exam-result-q-no">#${row.paperNo}</span>
          <span class="exam-result-q-main">
            <span class="exam-result-q-stem">${this.escapeHtml(preview)}</span>
            <span class="exam-result-q-meta">
              <span class="exam-result-q-badge ${statusCls}">${statusText}</span>
              <span class="exam-result-q-ans">${ansText}</span>
            </span>
          </span>
          <span class="exam-result-q-go"><svg class="ic" aria-hidden="true"><use href="#i-chevron-right"></use></svg></span>
        </button>`;
    }).join('');
  }

  /**
   * 从成绩单清单点击某一题，直接进入回顾视图并定位于该题。
   */
  jumpToExamReviewQuestion(qid, preferWrongOnly = false) {
    const s = this.examSession;
    if (!s || s.status !== 'submitted') return false;
    let wrongOnly = Boolean(preferWrongOnly);
    if (wrongOnly) {
      const wrongList = s.questions.filter(q => !this.isExamAnswerCorrect(q));
      if (!wrongList.some(q => String(q.id) === String(qid))) wrongOnly = false;
    }
    this.enterExamReview(wrongOnly);
    const active = this.getExamActiveList();
    const targetIdx = active.findIndex(q => String(q.id) === String(qid));
    if (targetIdx >= 0) {
      this.setExamActiveIndex(targetIdx);
      this.renderExamQuestion();
    }
    return true;
  }

  /**
   * 在回顾模式顶栏切换「只看错题 / 整卷回顾」，尽量停留在当前题目。
   */
  toggleExamReviewFilter(wrongOnly) {
    const s = this.examSession;
    if (!s || s.status !== 'submitted' || s.view !== 'review') return false;
    const curQ = this.getExamActiveList()[this.getExamActiveIndex()];
    const targetWrong = Boolean(wrongOnly);
    if (targetWrong === Boolean(s.reviewWrongOnly)) return true;
    const nextList = targetWrong
      ? s.questions.filter(q => !this.isExamAnswerCorrect(q))
      : [...s.questions];
    if (targetWrong && nextList.length === 0) {
      this.showToast('本次模考全部正确，没有需要回顾的错题');
      return false;
    }
    s.reviewWrongOnly = targetWrong;
    s.reviewList = nextList;
    const idx = curQ ? nextList.findIndex(q => String(q.id) === String(curQ.id)) : -1;
    s.reviewIndex = idx >= 0 ? idx : 0;
    this.renderExamQuestion();
    if (this.dom.examSheetOverlay && this.dom.examSheetOverlay.classList.contains('open')) {
      this.renderExamSheet();
    }
    return true;
  }

  // 考后回顾：整卷或仅错题与未答，展示判定、正确答案与详细解析
  enterExamReview(wrongOnly) {
    const s = this.examSession;
    if (!s || s.status !== 'submitted') return;

    if (wrongOnly) {
      s.reviewList = s.questions.filter(q => !this.isExamAnswerCorrect(q));
      if (s.reviewList.length === 0) {
        this.showToast('本次模考全部正确，没有需要回顾的错题');
        return;
      }
    } else {
      s.reviewList = [...s.questions];
    }

    s.reviewWrongOnly = wrongOnly;
    s.reviewIndex = 0;
    s.view = 'review';

    this.dom.examResultScreen.classList.remove('open');
    this.dom.examScreen.classList.add('open');
    this.renderExamQuestion();
  }

  showExamResultScreen() {
    const s = this.examSession;
    if (!s) return;
    if (typeof this.unpinQuestionImage === 'function') this.unpinQuestionImage();
    this.stopSpeaking();
    s.view = 'result';
    this.dom.examScreen.classList.remove('open');
    this.dom.examSheetOverlay.classList.remove('open');
    this.renderExamResult();
  }

  exitExam() {
    this.cancelExamHold?.();
    if (typeof this.unpinQuestionImage === 'function') this.unpinQuestionImage();
    const prevSession = this.examSession;
    this.stopSpeaking();
    this.stopExamTimer();
    if (prevSession && prevSession.status === 'running') {
      this.clearExamDraft(prevSession.bankId || this.currentBankId);
    }
    this.examSession = null;
    if (this.dom.examScreen) this.dom.examScreen.classList.remove('open');
    if (this.dom.examSheetOverlay) this.dom.examSheetOverlay.classList.remove('open');
    if (this.dom.examResultScreen) this.dom.examResultScreen.classList.remove('open');
    // 模考错题可能已写入平时记录，刷新练习视图统计
    this.applyScopeAndRender(Boolean(this.currentList[this.currentIndex]));
  }
}, {
  inputs: '_examDraftGeneration _saveExamDraftTimer cancelExamHold currentBankId currentIndex currentList dom' + ' ' +
    'userAnswersMap wrongCountsMap',
  state: '_textSelDismissAt _textSelEverActive examResultListFilter examSession',
  elements: 'examAnsweredTag examCard examModeLabel examMultiSubmitBtn examMultiTip examNextBtn examOptionsList' + ' ' +
    'examPrevBtn examProgressFill examProgressText examQuitBtn examResultListSection examResultListTabs' + ' ' +
    'examResultMeta examResultQList examResultScreen examResultTitle examReviewModeSwitch' + ' ' +
    'examReviewWrongBtn examScopeName examScoreCircle examScoreNum examScoreVerdict examScreen' + ' ' +
    'examSheetOverlay examSheetScopeTip examSheetStatsInner examSheetTiles examStatBlank examStatCorrect' + ' ' +
    'examStatTime examStatTotal examStatWrong examSubmitBtn examWrongNote',
  services: '_estimateSheetChunkHeight applyScopeAndRender buildExamHistoryRecord canAnswerExam' + ' ' +
    'captureExamAttempts clearExamDraft clearTextSelection closeConfirmModal escapeHtml examChecks' + ' ' +
    'extractAnswerKeySet flushSaveBankAnswers flushSaveBankWrongCounts formatExamClock' + ' ' +
    'formatExamTimestamp getExamActiveIndex getExamActiveList getExamHistory getQuestionDisplayView' + ' ' +
    'hideTextTransCard isExamAnswerCorrect isMultipleQuestion learningBook rememberExamChoice' + ' ' +
    'renderExamChecks renderExamQuestion renderPaperResults resolveCanonicalAnswerKeys saveExamDraft' + ' ' +
    'saveExamHistory scheduleSaveExamDraft setExamActiveIndex showConfirm showToast stopExamTimer' + ' ' +
    'stopSpeaking trackExamTime unpinQuestionImage updateExamTimerUI updateMultiSummary'
});
