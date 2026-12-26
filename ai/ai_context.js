// ==========================================================================
// AI 助教 · 上下文层：直读当前题目（内存态比 DOM 更准 100%，零 OCR 误差）
// 隐私：默认只发 题干/选项/答案/解析/章节/用户选择；笔记与生词本绝不发送
// ==========================================================================
(function () {
  'use strict';

  const IMG_REG = /(?:<img\b[^>]*>|images\/[^"'\s>\\]+\.(?:png|jpe?g|gif|webp)|data:image\/[a-zA-Z0-9+.-]+;base64,)/gi;

  function build(batchQuestion) {
    const app = window.app;
    if (!app) return { error: '应用尚未初始化' };

    // 模考进行中：AI 入口整体禁用（防"边考边问"）；模考回顾时读取模考当前题与模考作答状态
    const examSession = app.examSession;
    if (examSession && examSession.view === 'running') {
      return { blocked: 'exam' };
    }
    const isExamReview = Boolean(examSession && examSession.view === 'review' && typeof app.getExamActiveList === 'function');

    const q = isExamReview
      ? (app.getExamActiveList() || [])[app.getExamActiveIndex ? app.getExamActiveIndex() : 0]
      : batchQuestion || app.getCurrentQuestion();
    if (!q) return { error: '当前没有题目' };
    const bank = isExamReview && examSession.bankId && Array.isArray(app.banks)
      ? (app.banks.find(b => String(b.id) === String(examSession.bankId)) || app.getCurrentBank())
      : app.getCurrentBank();

    let rec = {};
    let isHidden = false;
    if (isExamReview) {
      const sel = examSession.answers ? examSession.answers[q.id] : '';
      rec = {
        answered: true,
        selected: sel || '',
        isCorrect: sel ? (typeof app.isExamAnswerCorrect === 'function' ? app.isExamAnswerCorrect(q) : false) : false
      };
    } else {
      const answers = app.getCurrentBankAnswers() || {};
      rec = answers[q.id] || {};
      isHidden = typeof app.isQuestionRecordHidden === 'function' && app.isQuestionRecordHidden(q.id);
    }

    const hasAttempt = !isHidden && rec.answered === true;
    const isReciteView = !batchQuestion && !isExamReview && Boolean(app.isReciteMode);
    const answered = hasAttempt || isReciteView;

    // 选项乱序同步：将用户屏幕上当前看到的选项顺序与对应字母传给 AI，保证选项讲解不错位
    const view = typeof app.getQuestionDisplayView === 'function'
      ? app.getQuestionDisplayView(q, isExamReview ? { mode: 'exam' } : undefined)
      : null;
    const options = view
      ? view.options.map(o => ({ key: o.displayKey, text: o.text || '' }))
      : (q.options || []).map(o => ({ key: o.key, text: o.text || '' }));
    const rawSel = hasAttempt ? String(rec.selected || '') : '';
    const displaySelected = hasAttempt
      ? ((rawSel === 'rp_ok' || rawSel === 'rp_miss')
          ? rawSel
          : (view && typeof view.mapKeysString === 'function' ? view.mapKeysString(rawSel) : rawSel))
      : '';
    let displayAnswer = view && view.displayAnswer != null ? String(view.displayAnswer) : String(q.answer || '');
    if (!displayAnswer) {
      if (Array.isArray(q.blanks) && q.blanks.length) displayAnswer = q.blanks.join('；');
      else if (Array.isArray(q.points) && q.points.length) displayAnswer = q.points.map(p => (p.t ? p.t + '：' : '') + (p.v || '')).join('；');
    }

    // 引用图片计数（不发送图片本身，MVP1 只告知数量）
    let imageCount = 0;
    const hay = `${q.question || ''} ${q.analysis || ''} ${JSON.stringify(q.options || [])}`;
    let m;
    IMG_REG.lastIndex = 0;
    while ((m = IMG_REG.exec(hay)) !== null) imageCount++;

    return {
      sourceRecord: answered ? app.lessonSource?.(q,bank) : app.lessonSource ? {qid:String(q.id)} : undefined,
      hintLevel: !isExamReview && !batchQuestion && app._studyClock?.q===q ? app._studyClock.lesson?.level||0 : 0,
      reviewStatus:q.meta?.reviewStatus, dispute:q.meta?.reason,
      coach:app.lessonEnabled?.('coach')===true,
      bankRevision: bank?.revision || bank?.contentStamp || '',
      bankId: String(bank ? bank.id : 'default'),
      bankName: (bank && bank.name) || '',
      questionId: String(q.id),
      chapterTitle: q.chapterTitle || '',
      sectionTitle: q.sectionTitle || '',
      type: q.type || (typeof app.isMultipleQuestion === 'function' && app.isMultipleQuestion(q) ? 'multiple' : 'single'),
      stem: answered ? q.question||'' : app.readingText?.(q)||q.question||'',
      options,
      optionOrderSig: view && view.signature ? view.signature : 'orig',
      shuffled: Boolean(view && view.shuffled),
      answered,
      hasAttempt,
      reciteMode: isReciteView && !hasAttempt,
      selected: displaySelected,
      isCorrect: hasAttempt ? rec.isCorrect === true : false,
      wrongCount: app.getQuestionWrongCount ? app.getQuestionWrongCount(q.id) : 0,
      wrongCause: (!isExamReview && app.getQuestionCause) ? app.getQuestionCause(q.id) : null,
      correctAnswer: answered ? displayAnswer : '',
      analysis: answered ? q.analysis || '' : '',
      imageCount
    };
  }

  // 外部识题（拍照/截图）→ 与题库题同构的 ctx；external=true 时提示词自行判答案
  function buildExternal(rec) {
    rec = rec || {};
    const options = (Array.isArray(rec.options) ? rec.options : [])
      .filter(o => o && o.key && String(o.text || '').trim())
      .map(o => ({ key: String(o.key).toUpperCase().charAt(0), text: String(o.text) }));
    return {
      external: true,
      bankId: 'external',
      bankName: rec.source === 'screen' ? '截图识题' : '拍照识题',
      questionId: 'ext_' + Date.now(),
      chapterTitle: '',
      sectionTitle: '',
      type: 'single',
      stem: String(rec.question || ''),
      options,
      optionOrderSig: 'orig',
      // 外部题无"保护答案"需求，按已作答处理走完整精讲模式
      answered: true,
      selected: '',
      isCorrect: false,
      wrongCount: 0,
      correctAnswer: '',
      analysis: String(rec.diagramDescription || ''),
      imageCount: 0,
      uncertain: Array.isArray(rec.uncertainParts) ? rec.uncertainParts : []
    };
  }

  window.AIContext = { build, buildExternal };
})();
