// [分片→app.js] 模考记录列表与回看、组卷设置页签、章节选择器｜只改分片；改完 npm run build:app
QuizFeatures.define(class ExamHistorySetup {
  /**
   * 渲染当前题库的模考记录列表、统计汇总与跨卷错题一键回顾入口。
   */
  renderExamHistoryList() {
    const history = this.getExamHistory();
    const badge = this.dom.examHistoryCountBadge;
    if (badge) {
      badge.textContent = String(history.length);
      badge.style.display = history.length > 0 ? 'inline-flex' : 'none';
    }

    const bank = this.getCurrentBank();
    const qMap = new Map();
    ((bank && bank.questions) || []).forEach(q => {
      if (q && q.id != null) qMap.set(String(q.id), q);
    });

    // 汇总跨次模考去重错题+未答题（仅计入仍存在于当前题库的题目）
    const wrongPoolIds = new Set();
    let totalScore = 0;
    let bestScore = 0;
    history.forEach(r => {
      const sc = Math.max(0, Math.min(100, Math.round(Number(r && r.score) || 0)));
      totalScore += sc;
      if (sc > bestScore) bestScore = sc;
      if (r && Array.isArray(r.questionIds)) {
        const wIds = Array.isArray(r.wrongIds) ? r.wrongIds : [];
        const bIds = Array.isArray(r.blankIds) ? r.blankIds : [];
        wIds.concat(bIds).forEach(id => {
          const sid = String(id);
          if (qMap.has(sid)) wrongPoolIds.add(sid);
        });
      }
    });

    if (this.dom.examHistorySummary) {
      const avgScore = history.length > 0 ? Math.round(totalScore / history.length) : 0;
      const wrongCount = wrongPoolIds.size;
      this.dom.examHistorySummary.innerHTML = `
        <div class="abyss-exam-kpi-row">
          <div class="abyss-exam-kpi">
            <span>累计模考</span>
            <strong>${history.length}<small>次</small></strong>
          </div>
          <div class="abyss-exam-kpi">
            <span>均分 / 最高</span>
            <strong>${avgScore}<small>/ ${bestScore}分</small></strong>
          </div>
          <div class="abyss-exam-kpi ${wrongCount > 0 ? 'is-warn' : ''}">
            <span>模考错题</span>
            <strong>${wrongCount}<small>题</small></strong>
          </div>
        </div>
        ${wrongCount > 0 ? `
        <button type="button" class="abyss-exam-all-wrong-btn" data-exam-action="review-all-history-wrong">
          <span class="abyss-exam-all-wrong-ic"><svg class="ic" aria-hidden="true"><use href="#i-x-circle"></use></svg></span>
          <span class="abyss-exam-all-wrong-txt">
            <strong>集中回顾全部模考错题</strong>
            <small>汇总历次模考中做错与未答的 ${wrongCount} 道不重复题目</small>
          </span>
          <span class="abyss-exam-all-wrong-go">开始 ›</span>
        </button>` : ''}
      `;
    }

    const filter = this.examHistoryFilter || 'all';
    if (this.dom.examHistoryFilters) {
      this.dom.examHistoryFilters.querySelectorAll('[data-history-filter]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.historyFilter === filter);
      });
    }

    if (!this.dom.examHistoryList) return;

    const indexed = history.map((rec, idx) => ({ rec, seq: idx + 1 })).reverse();
    const filtered = indexed.filter(({ rec }) => {
      if (filter === 'hasWrong') return (Number(rec.wrong || 0) + Number(rec.blank || 0)) > 0;
      if (filter === 'failed') return Number(rec.score || 0) < 60;
      return true;
    });

    if (filtered.length === 0) {
      const isFilteredEmpty = history.length > 0;
      this.dom.examHistoryList.innerHTML = `
        <div class="abyss-exam-empty">
          <div class="abyss-exam-empty-ic"><svg class="ic" aria-hidden="true"><use href="#i-zap"></use></svg></div>
          <strong>${isFilteredEmpty ? '当前筛选条件下暂无模考记录' : '还没有模考记录'}</strong>
          <p>${isFilteredEmpty ? '切换上方筛选条件，或发起一次新的全真模拟考试' : '每次交卷后会自动保存成绩、试卷题目与错题解析，方便随时回看巩固'}</p>
          ${!isFilteredEmpty ? '<button type="button" class="abyss-exam-empty-btn" data-exam-action="goto-setup">立即组卷开考</button>' : ''}
        </div>`;
      return;
    }

    const revisionLookup=new Map((this.getCurrentBank()?.questions||[]).map(q=>[String(q.id),q]));
    this.dom.examHistoryList.innerHTML = filtered.map(({ rec, seq }) => {
      const score = Math.max(0, Math.min(100, Math.round(Number(rec.score) || 0)));
      const pass = score >= 60;
      const total = Number(rec.total || 0);
      const correct = Number(rec.correct || 0);
      const wrong = Number(rec.wrong || 0);
      const blank = Number(rec.blank || 0);
      const wrongTotal = wrong + blank;
      const usedStr = this.formatExamClock(Number(rec.usedSec || 0));
      const ts = Number(rec.t != null ? rec.t : rec.finishedAt);
      const dateStr = this.formatExamTimestamp(ts);
      const scope = rec.scopeName ? this.escapeHtml(rec.scopeName) : '全真模拟考试';
      const hasDetail = Array.isArray(rec.questionIds) && rec.questionIds.length > 0 && rec.id;
      const recId = rec.id ? this.escapeHtml(String(rec.id)) : '';

      const actionsHtml = hasDetail ? `
        <div class="abyss-exam-rec-actions">
          <button type="button" class="abyss-exam-rec-btn is-wrong" data-exam-action="wrong" data-record-id="${recId}" ${wrongTotal === 0 ? 'disabled' : ''}>
            ${wrongTotal > 0 ? `看错题 (${wrongTotal})` : '全对 ✓'}
          </button>
          <button type="button" class="abyss-exam-rec-btn" data-exam-action="all" data-record-id="${recId}">看整卷</button>
          <button type="button" class="abyss-exam-rec-btn" data-exam-action="detail" data-record-id="${recId}">成绩单</button>
          <button type="button" class="abyss-exam-rec-del" data-exam-action="delete" data-record-id="${recId}" title="删除此条记录" aria-label="删除此条记录">
            <svg class="ic" aria-hidden="true"><use href="#i-trash"></use></svg>
          </button>
        </div>` : `
        <div class="abyss-exam-rec-actions">
          <span class="abyss-exam-rec-legacy">旧版记录仅保留成绩与时间</span>
          ${recId ? `<button type="button" class="abyss-exam-rec-del" data-exam-action="delete" data-record-id="${recId}" title="删除此条记录" aria-label="删除此条记录"><svg class="ic" aria-hidden="true"><use href="#i-trash"></use></svg></button>` : ''}
        </div>`;

      return `
        <div class="abyss-exam-rec-card">
          <div class="abyss-exam-rec-top">
            <div class="abyss-exam-score-badge ${score >= 80 ? 'is-excellent' : pass ? 'is-pass' : 'is-fail'}" style="--history-score:${score}%" aria-label="${score} 分">
              <b>${score}</b><span>分</span>
            </div>
            <div class="abyss-exam-rec-info">
              <div class="abyss-exam-rec-title">
                <span class="abyss-exam-seq">第 ${seq} 次</span>
                <strong>${scope}</strong>
              </div>
              <div class="abyss-exam-rec-meta">${this.revisedExamScore(rec,revisionLookup)}</div>
              <div class="abyss-exam-rec-meta">${dateStr} · 用时 ${usedStr}</div>
              <div class="abyss-exam-rec-stats">
                <span>共 <b>${total}</b> 题</span>
                <span class="ok">对 <b>${correct}</b></span>
                <span class="bad">错 <b>${wrong}</b></span>
                <span>未答 <b>${blank}</b></span>
              </div>
            </div>
          </div>
          ${actionsHtml}
        </div>`;
    }).join('');
    requestAnimationFrame(() => window.AbyssUI?.syncSegSliders?.(true));
  }

  /**
   * 按记录 ID 查找并回看历史模考（mode: 'wrong' | 'all' | 'result'）。
   */
  openExamRecord(recordId, mode = 'wrong') {
    const history = this.getExamHistory();
    const rec = history.find(r => r && String(r.id) === String(recordId));
    if (!rec) {
      this.showToast('未找到该条模考记录');
      return false;
    }
    if (!Array.isArray(rec.questionIds) || rec.questionIds.length === 0) {
      this.showToast('该条为旧版记录，未保存题目快照，无法回看');
      return false;
    }
    const bank = this.getCurrentBank();
    if (!bank || !Array.isArray(bank.questions)) {
      this.showToast('当前题库不可用');
      return false;
    }

    const qMap = new Map();
    bank.questions.forEach(q => {
      if (q && q.id != null) qMap.set(String(q.id), q);
    });
    const questions = [];
    const answers = {};
    const savedAns = (rec.answers && typeof rec.answers === 'object') ? rec.answers : {};
    rec.questionIds.forEach(qid => {
      const q = qMap.get(String(qid));
      if (!q) return;
      const frozen=rec.paper?.keys?.[qid];
      questions.push(typeof frozen==='string' && /^[A-Z]{1,26}$/.test(frozen) ? {...q,answer:frozen} : q);
      if (savedAns[qid]) answers[q.id] = String(savedAns[qid]);
    });

    if (questions.length === 0) {
      this.showToast('该次模考的题目已不在当前题库中，无法回看');
      return false;
    }

    this.stopSpeaking();
    this.stopExamTimer();
    this.clearAutoAdvanceTimers();

    // 基于当前题目重建实时结果，兼容题库微调后的题数偏差
    let correct = 0, wrong = 0, blank = 0;
    const tempSession = {
      view: 'result',
      status: 'submitted',
      isHistoryReplay: true,
      isHistoryAggregate: false,
      historyRecordId: String(rec.id),
      finishedAt: Number(rec.t != null ? rec.t : rec.finishedAt) || Date.now(),
      bankId: this.currentBankId,
      scopeName: rec.scopeName || `${this.getBankShortName(bank)} 模考记录`,
      questions,
      answers,
      optionOrderMap: {},
      currentIndex: 0,
      reviewList: null,
      reviewIndex: 0,
      reviewWrongOnly: false,
      durationSec: Number(rec.durationSec) || 3600,
      remainingSec: 0,
      startStamp: Number(rec.t) || Date.now(),
      result: null
    };
    tempSession.paper=this.cleanPaper(rec.paper,rec.questionIds);
    this.restorePaperOrder(tempSession);
    this.examSession = tempSession;

    questions.forEach(q => {
      const sel = answers[q.id];
      if (!sel) blank++;
      else if (this.isExamAnswerCorrect(q)) correct++;
      else wrong++;
    });
    const usedSec = Number.isFinite(Number(rec.usedSec)) ? Math.max(0, Math.floor(Number(rec.usedSec))) : 0;
    const score = Number.isFinite(Number(rec.score))
      ? Math.max(0, Math.min(100, Math.round(Number(rec.score))))
      : (questions.length > 0 ? Math.round((correct / questions.length) * 100) : 0);

    const partial=questions.length!==Number(rec.total);
    if (partial) this.showToast('仅能回看现存的 '+questions.length+' 题，成绩保留交卷时统计');
    tempSession.result = {
      score,
      total: partial ? Number(rec.total) : questions.length,
      correct: partial ? Number(rec.correct)||0 : correct,
      wrong: partial ? Number(rec.wrong)||0 : wrong,
      blank: partial ? Number(rec.blank)||0 : blank,
      usedSec
    };

    this.closeExamSetup();

    if (mode === 'result') {
      this.renderExamResult();
      return true;
    }
    const wantWrong = mode === 'wrong' && (wrong + blank) > 0;
    this.enterExamReview(wantWrong);
    return true;
  }

  /**
   * 汇总当前题库历次模考中的全部错题与未答题，去重后进入错题回顾。
   */
  openAllHistoryWrongReview() {
    const bank = this.getCurrentBank();
    if (!bank || !Array.isArray(bank.questions)) {
      this.showToast('当前题库暂无题目');
      return false;
    }
    const qMap = new Map();
    bank.questions.forEach(q => {
      if (q && q.id != null) qMap.set(String(q.id), q);
    });

    const history = this.getExamHistory().slice().reverse(); // 最新优先，记录最近一次错选
    const seen = new Set();
    const questions = [];
    const answers = {};

    history.forEach(rec => {
      if (!rec || !Array.isArray(rec.questionIds)) return;
      const savedAns = (rec.answers && typeof rec.answers === 'object') ? rec.answers : {};
      const wIds = Array.isArray(rec.wrongIds) ? rec.wrongIds : [];
      const bIds = Array.isArray(rec.blankIds) ? rec.blankIds : [];
      wIds.concat(bIds).forEach(id => {
        const sid = String(id);
        if (seen.has(sid)) return;
        const q = qMap.get(sid);
        if (!q) return;
        seen.add(sid);
        questions.push(q);
        if (savedAns[sid]) answers[q.id] = String(savedAns[sid]);
      });
    });

    if (questions.length === 0) {
      this.showToast('当前暂无可回顾的模考错题');
      return false;
    }

    this.stopSpeaking();
    this.stopExamTimer();
    this.clearAutoAdvanceTimers();

    let wrong = 0, blank = 0;
    questions.forEach(q => {
      if (answers[q.id]) wrong++;
      else blank++;
    });

    this.endLessonSession();
    this.examSession = {
      view: 'review',
      status: 'submitted',
      isHistoryReplay: true,
      isHistoryAggregate: true,
      historyRecordId: null,
      finishedAt: Date.now(),
      bankId: this.currentBankId,
      scopeName: '历次模考错题汇总',
      questions,
      answers,
      optionOrderMap: {},
      currentIndex: 0,
      reviewList: null,
      reviewIndex: 0,
      reviewWrongOnly: false,
      durationSec: 0,
      remainingSec: 0,
      startStamp: Date.now(),
      result: {
        score: 0,
        total: questions.length,
        correct: 0,
        wrong,
        blank,
        usedSec: 0
      }
    };

    this.closeExamSetup();
    this.enterExamReview(false);
    return true;
  }

  /**
   * 弹出删除单条模考记录确认框。
   */
  confirmDeleteExamRecord(recordId) {
    if (!recordId) return;
    const bankId = this.currentBankId;
    this.showConfirm({
      title: '删除模考记录',
      message: '仅从本机移除本次成绩与试卷快照，合并时将跳过这条记录。其他设备的本地记录和平时错题本不受影响。\n确定删除吗？',
      icon: 'i-trash',
      confirmText: '确认删除',
      confirmClass: 'danger',
      onConfirm: () => {
        if (bankId !== this.currentBankId) return this.showToast('题库已切换，请重新选择模考记录');
        return this.deleteExamHistoryRecord(recordId);
      }
    });
  }

  /**
   * 删除指定模考历史记录并刷新列表。
   */
  deleteExamHistoryRecord(recordId) {
    if (recordId == null || !String(recordId).trim()) return false;
    const history = this.getExamHistory();
    const next = history.filter(r => r?.id == null || String(r.id) !== String(recordId));
    if (next.length === history.length) return false;
    const bankId = this.currentBankId;
    const rollback = this.markLocalRemovals('exam', bankId, [String(recordId).trim()]);
    if (!rollback) {
      this.showToast('无法记录本机移除操作，请清理存储空间后重试');
      return false;
    }
    const finish = ok => {
      if (!ok) rollback();
      if (bankId === this.currentBankId) {
        this.renderExamHistoryList();
        this.updateExamLastResultLine();
      }
      this.showToast(ok ? '已从本机移除该条模考记录' : '模考记录删除失败，请重试');
      return ok;
    };
    const saved = this.saveExamHistory(next, bankId, { allowTrim: false });
    return saved?.then ? saved.then(finish) : finish(saved);
  }

  /**
   * 从成绩单返回并直接打开「模考记录」标签页。
   */
  exitExamToHistory() {
    this.exitExam();
    this.openExamSetup('history');
  }

  closeExamSetup() {
    if (!this.dom.examSetupModal?.classList.contains('open')) return;
    this.dom.examSetupModal.classList.remove('open');
    if (this._examSetupOrigin?.isConnected) this._examSetupOrigin.focus({ preventScroll: true });
    this._examSetupOrigin = null;
  }

  syncExamSetupChips() {
    this.previewPaper();
    const cfg = this.examConfig;
    const syncChips = (chips, key, value) => chips?.forEach(chip => {
      const active = chip.dataset[key] === String(value);
      chip.classList.toggle('active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
    syncChips(this.dom.examScopeChips, 'scope', cfg.scope);
    syncChips(this.dom.examCountChips, 'count', cfg.count);
    syncChips(this.dom.examDurationChips, 'min', cfg.durationMin);
    if (this.dom.examAutoNext) this.dom.examAutoNext.checked = cfg.autoNextCorrect === true;
    if (this.dom.examInstantFeedback) this.dom.examInstantFeedback.checked = cfg.instantFeedback === true;
    // 指定章节面板仅在选择"指定章节"范围时展开
    if (this.dom.examChapterPicker) {
      this.dom.examChapterPicker.style.display = cfg.scope === 'custom' ? 'block' : 'none';
    }
  }

  // 渲染章节多选面板：勾选任意章节组合作为模考抽题池
  renderExamChapterPicker() {
    if (!this.dom.examChapterList) return;
    const bank = this.getCurrentBank();
    const rawChapters = (bank && bank.chapters) || [];
    const filterFn = this.runHook('exam:questionFilter', null, { app: this, bank });
    const chapters = typeof filterFn === 'function'
      ? rawChapters.map(ch => {
          const qs = ((bank && bank.questions) || []).filter(q => String(q.chapterId) === String(ch.id) && filterFn(q));
          return { id: ch.id, title: ch.title, questionCount: qs.length };
        }).filter(ch => ch.questionCount > 0)
      : rawChapters;
    const selected = new Set((this.examSelectedChapters || []).map(String));

    if (chapters.length === 0) {
      this.dom.examChapterList.innerHTML = `<div class="exam-chapter-empty">${typeof filterFn === 'function' ? '当前题库没有可组卷的客观题（背诵卡不进模考）' : '当前题库暂无章节数据'}</div>`;
      this.updateExamChapterSummary();
      return;
    }

    this.dom.examChapterList.innerHTML = chapters.map(ch => {
      const id = String(ch.id);
      const checked = selected.has(id);
      return `
        <label class="exam-chapter-row${checked ? ' checked' : ''}">
          <input type="checkbox" class="exam-chapter-check" data-chapter-id="${this.escapeHtml(id)}" ${checked ? 'checked' : ''}>
          <span class="exam-chapter-name">${this.escapeHtml(ch.title)}</span>
          <span class="exam-chapter-count">${ch.questionCount || 0} 题</span>
        </label>
      `;
    }).join('');

    this.dom.examChapterList.querySelectorAll('.exam-chapter-check').forEach(cb => {
      cb.addEventListener('change', () => {
        const id = String(cb.dataset.chapterId);
        const idx = this.examSelectedChapters.indexOf(id);
        if (cb.checked && idx === -1) this.examSelectedChapters.push(id);
        if (!cb.checked && idx > -1) this.examSelectedChapters.splice(idx, 1);
        const row = cb.closest('.exam-chapter-row');
        if (row) row.classList.toggle('checked', cb.checked);
        this.saveExamChapterSelection();
        this.updateExamChapterSummary();
      });
    });

    this.updateExamChapterSummary();
  }

  updateExamChapterSummary() {
    this.previewPaper();
    if (!this.dom.examChapterSummary) return;
    const bank = this.getCurrentBank();
    const selected = new Set((this.examSelectedChapters || []).map(String));
    const filterFn = this.runHook('exam:questionFilter', null, { app: this, bank });
    const chapters = ((bank && bank.chapters) || []).filter(ch => {
      if (!selected.has(String(ch.id))) return false;
      if (typeof filterFn !== 'function') return true;
      return ((bank && bank.questions) || []).some(q => String(q.chapterId) === String(ch.id) && filterFn(q));
    });
    const questionCount = ((bank && bank.questions) || []).filter(q => {
      if (!selected.has(String(q.chapterId))) return false;
      return typeof filterFn === 'function' ? filterFn(q) : true;
    }).length;
    this.dom.examChapterSummary.textContent = `已选 ${chapters.length} 章 · ${questionCount} 题`;
  }

  selectAllExamChapters() {
    const bank = this.getCurrentBank();
    this.examSelectedChapters = ((bank && bank.chapters) || []).map(ch => String(ch.id));
    this.saveExamChapterSelection();
    this.renderExamChapterPicker();
  }

  clearExamChapters() {
    this.examSelectedChapters = [];
    this.saveExamChapterSelection();
    this.renderExamChapterPicker();
  }
}, {
  published: 'examSelectedChapters',
  inputs: 'currentBankId dom examConfig examHistoryFilter',
  state: '_examSetupOrigin examSelectedChapters examSession',
  elements: 'examAutoNext examChapterList examChapterPicker examChapterSummary examCountChips examDurationChips' + ' ' +
    'examHistoryCountBadge examHistoryFilters examHistoryList examHistorySummary examInstantFeedback' + ' ' +
    'examScopeChips examSetupModal',
  services: 'cleanPaper clearAutoAdvanceTimers endLessonSession enterExamReview escapeHtml exitExam' + ' ' +
    'formatExamClock formatExamTimestamp getBankShortName getCurrentBank getExamHistory' + ' ' +
    'isExamAnswerCorrect markLocalRemovals openExamSetup previewPaper renderExamResult restorePaperOrder' + ' ' +
    'revisedExamScore runHook saveExamChapterSelection saveExamHistory showConfirm showToast' + ' ' +
    'stopExamTimer stopSpeaking updateExamLastResultLine'
});
