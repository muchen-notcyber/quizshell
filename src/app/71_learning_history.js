// [分片→app.js] 学习档案与学习状态：记录合并、错因、尝试提交与评分、复习卡恢复｜只改分片；改完 npm run build:app
QuizFeatures.define(class LearningHistory {
  // A summary can be deleted by Redo. Attempts live separately and are never
  // inferred from an older summary. A clear watermark survives a two-way merge.
  learningBook(bankId = this.currentBankId) {
    this._books || (this._books = new Map());
    const key = String(bankId);
    if (!this._books.has(key)) {
      const raw = userStoreBridge.read('learning:' + key, 'quiz_learning_v1_' + key, null);
      this._books.set(key, this.mergeLearningBook(null, raw, key));
    }
    return this._books.get(key);
  }

  flushSaveLearningBook(bankId = this.currentBankId) {
    const ok = userStoreBridge.write('learning:' + bankId, this.learningBook(bankId), 'quiz_learning_v1_' + bankId);
    if (!ok) this.showToast('学习轨迹保存失败，请导出备份并检查空间');
    this.markSyncDirty?.(bankId, 'learning');
    return ok;
  }

  /**
   * 保存学习轨迹；单题常规作答传入 `{ defer: true }` 走防抖延迟落盘，避免阻塞点击反馈帧。
   * @param {string|number} [bankId=this.currentBankId] 题库 ID
   * @param {{defer?: boolean}|null} [opts=null] 保存选项
   * @returns {boolean} 是否成功（延迟调度时返回 true）
   */
  saveLearningBook(bankId = this.currentBankId, opts = null) {
    if (opts && opts.defer === true && typeof this._scheduleBankSaveTimer === 'function') {
      this._scheduleBankSaveTimer('_saveLearningTimers', bankId, this.flushSaveLearningBook, 1200);
      return true;
    }
    if (typeof this._clearBankSaveTimer === 'function') {
      this._clearBankSaveTimer('_saveLearningTimers', bankId);
    }
    return this.flushSaveLearningBook(bankId);
  }

  mergeLearningBook(left, right, bankId) {
    const book = { history: Object.create(null), deleted: Object.create(null), wrongCleared: Object.create(null), clearedAt: 0, prefs: {} };
    const time = n => Number.isSafeInteger(n) && n > 0 && n < 8640000000000000 ? n : 0;
    const valid = k => k && k.length <= 512 && !['constructor','prototype','__proto__'].includes(k);
    const sources = [left, right].filter(b => b && typeof b === 'object');
    for (const b of sources) {
      book.clearedAt = Math.max(book.clearedAt, time(b.clearedAt));
      for (const [k,t] of Object.entries(b.deleted || {})) {
        if (valid(k) && time(t)) book.deleted[k] = Math.max(book.deleted[k] || 0, t);
      }
      for (const [k,t] of Object.entries(b.wrongCleared || {})) {
        if (valid(k) && time(t)) book.wrongCleared[k] = Math.max(book.wrongCleared[k] || 0, t);
      }
      const p = b.prefs;
      if (p && time(p.updatedAt) > (book.prefs.updatedAt || 0)) {
        book.prefs = {
          updatedAt: p.updatedAt, date: this.validPlanDate(p.date) ? p.date : '',
          minutes: [5,15,30].includes(p.minutes) ? p.minutes : 0,
          target: [5,15,30,50].includes(p.target) ? p.target : 0,
          stage: ['cover','weak','short'].includes(p.stage) ? p.stage : 'auto',
          carry: Object.create(null), carryFrom: this.validPlanDate(p.carryFrom) ? p.carryFrom : ''
        };
        for (const [day,ids] of Object.entries(p.carry || {})) {
          if (this.validPlanDate(day) && Array.isArray(ids)) book.prefs.carry[day] = [...new Set(ids.map(String).filter(valid))];
        }
      }
    }
    const groups = new Map();
    for (const b of sources) {
      for (const [key, list] of Object.entries(b.history || {})) {
        if (!valid(key) || !Array.isArray(list)) continue;
        if (!groups.has(key)) groups.set(key, new Map());
        const group = groups.get(key);
        for (const a of list) {
          if (!a || typeof a.attemptId !== 'string' || !valid(a.attemptId) || String(a.questionId) !== key ||
              time(a.answeredAt) <= Math.max(book.clearedAt, book.deleted[key] || 0) ||
              !['practice','exam','repeat','recite','contrast'].includes(a.mode)) continue;
          if (a.mode !== 'recite' && (typeof a.isCorrect !== 'boolean' || !/^[A-Z]{1,26}$/.test(a.selected))) continue;
          const entry = {
            bankId: String(bankId), questionId: key, attemptId: a.attemptId, answeredAt: a.answeredAt,
            revision: String(a.revision || '').slice(0,120), mode: a.mode,
            durationMs: Number.isFinite(a.durationMs) && a.durationMs >= 0 ? Math.min(a.durationMs,86400000) : null,
            assistance: ['none','hint','recent','unknown'].includes(a.assistance) ? a.assistance : 'unknown',
            selected: a.mode === 'recite' ? '' : String(a.selected), isCorrect: a.mode === 'recite' ? null : a.isCorrect,
            order: /^[A-Z]{1,26}$/.test(a.order) ? String(a.order) : '',
            traps: Array.isArray(a.traps) ? a.traps.filter(t => typeof t === 'string').slice(0,26).map(t=>t.slice(0,400)) : [],
            confidence: ['mastered','unfamiliar','fuzzy'].includes(a.confidence) ? a.confidence : '',
            cause: Object.hasOwn(this.studyCauses(), a.cause) ? a.cause : '',
            updatedAt: time(a.updatedAt) || a.answeredAt, processed: a.processed === true,
            scheduledAt:time(a.scheduledAt), retention:Number.isFinite(a.retention) && a.retention>=0.7 && a.retention<=0.98 ? a.retention : 0.9,
            rating: [1,2,3,4].includes(a.rating) ? a.rating : null,
            priorWrong: a.priorWrong === true, planDate: this.validPlanDate(a.planDate) ? a.planDate : ''
          };
          if (this.cleanLesson(a.lesson)) entry.lesson=this.cleanLesson(a.lesson);
          if (a.before) entry.before = this.sanitizeBackupFsrs({card:a.before}).card;
          const prev = group.get(a.attemptId);
          if (!prev || entry.updatedAt > prev.updatedAt || (entry.updatedAt === prev.updatedAt &&
              JSON.stringify(entry) > JSON.stringify(prev))) group.set(a.attemptId, entry);
          // An older writer may update confidence without knowing these immutable fields.
          if (prev) {
            const chosen=group.get(a.attemptId), other=chosen===entry ? prev : entry;
            if (!chosen.lesson && other.lesson) chosen.lesson=other.lesson;
            if (!chosen.revision) chosen.revision=other.revision;
            if (!chosen.order) chosen.order=other.order;
            if (chosen.assistance==='unknown') chosen.assistance=other.assistance;
          }
        }
      }
    }
    for (const [key, group] of groups) {
      if (group.size) book.history[key] = [...group.values()].sort((a,b)=>a.answeredAt-b.answeredAt || a.attemptId.localeCompare(b.attemptId));
    }
    this.mergeMaterials(book,sources);
    return book;
  }

  clearLearning(bankId, ids) {
    const b = this.learningBook(bankId);
    const now = Date.now();
    if (!ids) {
      b.clearedAt = Object.values(b.history).reduce((n,list)=>Math.max(n,list.at(-1)?.answeredAt||0),now);
      b.history = Object.create(null);
      b.deleted = Object.create(null);
      b.wrongCleared = Object.create(null);
    } else for (const id of ids) {
      b.deleted[id] = Math.max(now,b.deleted[id]||0,b.history[id]?.at(-1)?.answeredAt||0);
      delete b.history[id];
    }
    this.saveLearningBook(bankId);
  }

  // 移出错题不删除学习档案，也不影响复习卡。只标记清除前的错误状态。
  clearWrongEntries(ids) {
    const bankId = this.currentBankId;
    const book = this.learningBook(bankId);
    const cleared = book.wrongCleared || (book.wrongCleared = Object.create(null));
    const answers = this.getCurrentBankAnswers();
    const counts = this.getCurrentBankWrongCounts();
    const causes = this.getCurrentBankCauses();
    const now = Date.now();
    for (const id of ids) {
      const rec = answers[id];
      cleared[id] = Math.max(now, cleared[id] || 0, Number(rec?.updatedAt) || 0, book.history[id]?.at(-1)?.answeredAt || 0);
      delete counts[id];
      delete causes[id];
      if (rec?.answered && !rec.isCorrect) delete answers[id];
      else if (rec) {
        answers[id] = { ...rec, wrongCount:0 };
        // 兼容旧答题摘要：getQuestionCause 会从 cause 字段补回错因。
        delete answers[id].cause;
      }
    }
    this.saveLearningBook(bankId);
    this.flushSaveBankAnswers(bankId);
    this.flushSaveBankWrongCounts(bankId);
    this.flushSaveBankCauses(bankId);
  }

  studyCauses() {
    return { concept:['概念混淆','concept'], negative:['看漏否定词','careless'], math:['计算失误','careless'],
      english:['没读懂英文','unmemorized'], unmemorized:['未记牢','unmemorized'], careless:['粗心','careless'] };
  }

  learningState(id, bankId = this.currentBankId) {
    const book = this.learningBook(bankId);
    const since = book.wrongCleared?.[id] || 0;
    const history = book.history[id] || [];
    const list = since ? history.filter(a => a.isCorrect !== false || a.answeredAt > since) : history;
    let status = '待观察', pending = 0, lastIndependent = 0, passed = 0, failed = 0, wrong = false, cause = '';
    for (const a of list) {
      if (a.mode === 'recite') continue;
      if (a.priorWrong && a.answeredAt > since && !wrong) wrong = true;
      const independent = a.assistance === 'none' && a.mode !== 'repeat';
      const delayed = pending && independent && a.answeredAt - pending >= 86400000;
      if (!a.isCorrect) {
        if (delayed) failed++;
        status = '需要复习';
        pending = 0;
        cause = a.cause;
        wrong = true;
      } else if (a.confidence === 'fuzzy' || a.confidence === 'unfamiliar') {
        status = '答对但没把握';
      } else {
        if (independent) lastIndependent = a.answeredAt;
        if (wrong && status !== '已验证') {
          if (delayed) {
            passed++;
            status = '已验证';
            pending = 0;
          } else if (a.assistance === 'hint') status = '借助提示答对';
          else if (a.assistance !== 'unknown') {
            pending || (pending = a.answeredAt);
            status = '待验证';
          }
        } else if (!wrong) status = independent ? '独立答对' : a.assistance === 'hint' ? '借助提示答对' : '待观察';
      }
    }
    return { status, pending, passed, failed, lastIndependent, cause, list };
  }

  newStudyId() {
    return Date.now().toString(36) + '-' + (window.crypto?.randomUUID?.() || Math.random().toString(36).slice(2));
  }

  recordStudyAttempt(q, selected, isCorrect, mode, opts = {}) {
    const bankId = opts.bankId || this.currentBankId;
    const book = this.learningBook(bankId);
    const list = book.history[q.id] || (book.history[q.id] = []);
    const attemptId = opts.attemptId || this.newStudyId();
    if (opts.attemptId && list.some(a => a.attemptId === attemptId)) return;
    const prev = list.at(-1);
    const now = Math.max(Date.now(), (prev?.answeredAt || 0) + 1, (book.deleted[q.id] || 0)+1, (book.wrongCleared?.[q.id] || 0)+1, book.clearedAt+1);
    const recent = opts.recent || prev && now - prev.answeredAt < 600000;
    const assistance = opts.hint ? 'hint' : recent || mode === 'repeat' ? 'recent' : 'none';
    const before = this.getFsrsCard(q.id, bankId);
    const schedule = mode === 'recite' || (mode === 'practice' && (!isCorrect ||
      (assistance === 'none' && (!before?.lastReview || now - before.lastReview >= 86400000))));
    const correct = mode === 'recite' ? '' : this.resolveCanonicalAnswerKeys(q) || this.normalizeAnswerKeys(q.answer);
    const traps = (q.options || []).filter(o => o && selected.includes(o.key) && !correct.includes(o.key))
      .map(o => this.trapText(o.text));
    const a = { bankId:String(bankId), questionId:String(q.id), attemptId, answeredAt:now, updatedAt:now, mode,
      revision:String(q.revision || this.getCurrentBank()?.revision || ''), selected, isCorrect, assistance,
      traps, order:opts.order || '', durationMs:opts.durationMs ?? null, confidence:opts.confidence || '',
      priorWrong:!!opts.priorWrong, cause:'', planDate:opts.planDate || '', rating:null, processed:false };
    if (opts.lesson) a.lesson=opts.lesson;
    list.push(a);
    if (schedule) {
      if (before) a.before = { ...before };
      a.rating = opts.confidence ? ({unfamiliar:1,fuzzy:2,mastered:4})[opts.confidence] : isCorrect ? 3 : 1;
      const card = this.recordFsrsReview(q.id, opts.confidence || a.rating, bankId);
      a.processed = !!card;
      if (card) {
        a.rating = window.FSRSEngine.normalizeRating(opts.confidence || a.rating);
        a.scheduledAt = card.lastReview;
        a.retention = this.examPlanConfig?.retention || 0.9;
      }
    }
    if (!opts.batch) this.saveLearningBook(bankId, { defer: true });
    return a;
  }

  trapText(text) {
    return this.stripHtml(String(text || '')).trim().replace(/\s+/g,' ').slice(0,400);
  }

  submitStudyAttempt(q, rec, priorWrong) {
    const round = this.activePracticeRound();
    const a = this.recordStudyAttempt(q, rec.selected, rec.isCorrect, round?.repeat ? 'repeat' : 'practice', {
      lesson:this.lessonRecord(q), priorWrong:priorWrong > 0, hint:this._practiceContext?.hint, recent:this._practiceContext?.viewed,
      order:this.getQuestionDisplayView(q).options.map(o=>o.origKey).join(''),
      durationMs:null
    });
    rec.attemptId = a.attemptId;
    rec.updatedAt = Math.max(rec.updatedAt || 0, a.answeredAt);
    if (round) {
      round.done.set(String(q.id), a);
    }
    if (this.filterMode==='wrong') {
      if (this._wrongRound?.list!==this.currentList) this._wrongRound={list:this.currentList,done:new Map()};
      this._wrongRound.done.set(String(q.id),a);
    }
    return a;
  }

  // At shutdown the attempt can reach storage before the debounced FSRS map.
  // Recreate only the missing card, from its own recorded input, never by
  // applying the rating on top of the currently saved card.
  recoverStudyCards(bankId) {
    const cards=this.userFsrsMap?.[bankId];
    if (!cards || !window.FSRSEngine?.schedule) return;
    let repaired=false;
    for (const [id,list] of Object.entries(this.learningBook(bankId).history)) {
      for (let i=list.length-1;i>=0;i--) {
        const a=list[i];
        if (!a.processed || !a.rating || !a.scheduledAt) continue;
        if ((cards[id]?.lastReview || 0)<a.scheduledAt) {
          cards[id]=window.FSRSEngine.schedule(a.before||null,a.rating,a.scheduledAt,{requestRetention:a.retention});
          repaired=true;
        }
        break;
      }
    }
    if (repaired) this.saveBankFsrs(bankId);
  }
}, {
  published: '_wrongRound',
  inputs: '_practiceContext currentBankId currentList examPlanConfig filterMode userFsrsMap',
  state: '_books _wrongRound',
  services: '_clearBankSaveTimer _scheduleBankSaveTimer activePracticeRound cleanLesson flushSaveBankAnswers' + ' ' +
    'flushSaveBankCauses flushSaveBankWrongCounts getCurrentBank getCurrentBankAnswers' + ' ' +
    'getCurrentBankCauses getCurrentBankWrongCounts getFsrsCard getQuestionDisplayView lessonRecord' + ' ' +
    'markSyncDirty mergeMaterials normalizeAnswerKeys recordFsrsReview resolveCanonicalAnswerKeys' + ' ' +
    'sanitizeBackupFsrs saveBankFsrs showToast stripHtml validPlanDate'
});
