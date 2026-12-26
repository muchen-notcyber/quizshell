// ==========================================================================
// 刷题壳专属：背诵模式增强（recite_plus）
// --------------------------------------------------------------------------
// 通过原型补丁扩展 QuizApp，app.js 零改动（vocab_plus 同款模式，不污染同步基线）。
// 承接两类背诵卡题型（shell_importer.js TYPE_MAP 已登记 blank/essay）：
//   blank —— 填空题：题干空位逐个揭示 → 自评（记住了 / 没记住）
//   essay —— 名词解释 / 简答大题：采分点逐条揭示 → 自评
// 自评接入既有错题本机制（answers 标记 isCorrect + wrongCounts 计数），
// 「先想后看 + 自评入错题本」完成主动回忆闭环；
// 背题模式（isReciteMode）下整卡直出，供考前快速过卷。
// 模考兼容：组卷池过滤背诵卡（无选项题不能客观判分），章节计数同步过滤。
// 依赖：app.js(QuizApp) + shell_importer.js（normalizeBank 透传 blanks/points/kind）
// ==========================================================================
(function () {
  'use strict';
  var _QA = window.QuizApp || (typeof QuizApp !== 'undefined' ? QuizApp : null); if (!_QA) return; var QuizApp = _QA; // app.js 未就绪时放弃（不阻塞启动）

  var proto = QuizApp.prototype;
  var hasBus = (typeof QuizApp.on === 'function' && typeof QuizApp.addHook === 'function');
  var ORIG = hasBus ? {} : {
    renderCurrentQuestion: proto.renderCurrentQuestion,
    renderExamChapterPicker: proto.renderExamChapterPicker,
    updateExamChapterSummary: proto.updateExamChapterSummary,
    startExam: proto.startExam
  };
  var CIRC = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];

  function isReciteCard(q) { return !!q && (q.type === 'blank' || q.type === 'essay'); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function circ(i) { return CIRC[i] || '(' + (i + 1) + ')'; }
  function kindName(q) { return q.kind === 'term' ? '名词解释' : '简答题'; }
  // 填空空位 chip 渲染在题干容器（questionTitle）里，不在选项列表容器里
  function blankEls(app) { return app.dom.questionTitle.querySelectorAll('.rp-blank'); }

  // ================= 题干渲染 =================

  // 填空：{{bN}} 令牌 → 逐空揭示 chip；先整体消毒防 HTML 标签截断与二次转义
  function blankStemHtml(q, app) {
    var tpl = String(q.question || '');
    var hasToken = /\{\{b(\d+)\}\}/.test(tpl);
    var blanks = Array.isArray(q.blanks) ? q.blanks : [];
    var safeTpl = /<\/?(?:p|br|img|b|strong|i|em|u|sub|sup|span|div|ul|ol|li|table|thead|tbody|tr|th|td)\b/i.test(tpl)
      ? ((app && typeof app.formatRichText === 'function') ? app.formatRichText(tpl) : tpl)
      : esc(tpl);
    var html = safeTpl.replace(/\{\{b(\d+)\}\}/g, function (_, numStr) {
      var idx = parseInt(numStr, 10);
      var ans = blanks[idx] != null ? blanks[idx] : '';
      return '<span class="rp-blank" data-rp-blank="' + idx + '" role="button" tabindex="0" aria-expanded="false" title="点击揭示答案">' +
        '<span class="rp-blank-n">' + circ(idx) + '</span>' +
        '<span class="rp-blank-a" aria-hidden="true">' + esc(ans) + '</span><span class="rp-blank-fog" aria-hidden="true">点此揭示</span>' +
        '</span>';
    });
    if (!hasToken) {
      var fallbackList = blanks.length ? blanks : (q.answer ? [String(q.answer)] : []);
      if (fallbackList.length) {
        html += ' ' + fallbackList.map(function (ans, idx) {
          return '<span class="rp-blank" data-rp-blank="' + idx + '" role="button" tabindex="0" aria-expanded="false" title="点击揭示答案">' +
            '<span class="rp-blank-n">' + circ(idx) + '</span>' +
            '<span class="rp-blank-a" aria-hidden="true">' + esc(ans) + '</span><span class="rp-blank-fog" aria-hidden="true">点此揭示</span>' +
            '</span>';
        }).join(' ');
      }
    }
    return /^\s*<(?:p|div|ul|ol|table)\b/i.test(html) ? html : '<p>' + html + '</p>';
  }

  // ================= 卡片主体 =================

  function buildCardHtml(q, app) {
    var revealMode = app.isReciteMode; // 背题模式整卡直出
    var html = '';

    if (q.type === 'blank') {
      var blanks = q.blanks || [];
      html += '<div class="rp-hint">先想后看 · 回忆每个空该填什么，点空位逐个对答案，核对后继续练习</div>';
      html += '<div class="rp-actions">';
      html += '<button type="button" class="rp-btn rp-ghost rp-reveal-all">显示全部答案</button>';
      html += '<span class="rp-progress">已揭示 <b>0</b> / ' + blanks.length + '</span>';
      html += '</div>';
    } else {
      var pts = q.points || [];
      var title = q.kind === 'term' ? '回忆这个名词的定义要点' : '回忆答案框架（采分点）';
      html += '<div class="rp-hint">先想后看 · ' + title + '，逐条点击核对，核对后继续练习</div>';
      html += '<div class="rp-points">';
      pts.forEach(function (p, i) {
        html += '<div class="rp-point' + (revealMode ? ' revealed' : '') + '" data-rp-point="' + i + '">' +
          '<div class="rp-point-head" role="button">' +
          '<span class="rp-point-n">' + (p.t ? esc(p.t) : '要点 ' + (i + 1)) + '</span>' +
          '<span class="rp-point-eye">' + (revealMode ? '' : '点击显示') + '</span>' +
          '</div>' +
          '<div class="rp-point-body">' + esc(p.v).replace(/\n/g, '<br>') + '</div>' +
          '</div>';
      });
      html += '</div>';
      html += '<div class="rp-actions">';
      html += '<button type="button" class="rp-btn rp-ghost rp-reveal-all">全部展开</button>';
      html += '<span class="rp-progress">已展开 <b>' + (revealMode ? pts.length : 0) + '</b> / ' + pts.length + '</span>';
      html += '</div>';
    }
    return html;
  }

  // ================= 自评与判分接入 =================

  function showAnalysis(app, q, bannerCls, bannerHtml) {
    app.dom.analysisPanel.classList.add('show');
    app.dom.resultBanner.className = 'result-banner ' + bannerCls;
    app.dom.resultBanner.innerHTML = bannerHtml;
    if (q.type === 'blank') {
      app.dom.correctAnswerText.textContent = q.answer || '';
    } else {
      // 大题答案已在采分点卡完整展开，解析面板只放「详细解析」，隐藏正确答案行避免重复
      var row = app.dom.analysisPanel.querySelector('.correct-answer-display');
      if (row) row.style.display = 'none';
    }
    app.renderAnalysisDetails(q);
    if (typeof app.applyPracticeAnalysisDefault === 'function') {
      app.applyPracticeAnalysisDefault(bannerCls === 'is-correct', true);
    }
  }

  // ================= 渲染主入口（通过标准事件/钩子总线接入） =================

  function beforeRenderCleanup(app) {
    if (!app) return;
    app._rpRatedInView = {};
    app._rpWrongInView = {};
    if (app._rpAdvanceTimer) {
      clearTimeout(app._rpAdvanceTimer);
      app._rpAdvanceTimer = null;
    }
    if (app.dom && app.dom.analysisPanel) {
      var rowReset = app.dom.analysisPanel.querySelector('.correct-answer-display');
      if (rowReset) rowReset.style.display = '';
    }
    try {
      window.scrollTo(0, 0);
      if (document.documentElement) document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
    } catch (e) {}
  }

  function renderReciteCardBody(app, q) {
    // 清理普通选择题可能遗留的错因/置信度栏

    app.stopSpeaking();
    if (app.getSelectedTextInfo && app.getSelectedTextInfo()) {
      app.clearTextSelection();
      app.hideTextTransCard();
    }

    app.dom.cardContainer.style.display = '';
    app.dom.emptyState.style.display = 'none';
    app.dom.prevBtn.disabled = app.currentIndex === 0;
    app.dom.nextBtn.disabled = app.currentIndex === app.currentList.length - 1;

    // 标签带：题型 / 序号 / 原卷题号（同步更新悬浮角标与翻页按钮）
    app.dom.typeTag.textContent = q.type === 'blank' ? '填空题' : kindName(q);
    if (typeof app.renderPracticeQuestionNumber === 'function') {
      app.renderPracticeQuestionNumber(app.currentIndex + 1);
    } else {
      app.dom.idxTag.textContent = '第 ' + (app.currentIndex + 1) + ' / ' + app.currentList.length + ' 题';
    }
    if (app.dom.practiceOriginalNumber) {
      app.dom.practiceOriginalNumber.hidden = !q.bianhao;
      app.dom.practiceOriginalNumber.textContent = q.bianhao ? '原卷第 ' + q.bianhao + ' 题' : '';
    }
    var cIdxText = document.getElementById('corner-idx-text');
    if (cIdxText) cIdxText.textContent = (app.currentIndex + 1) + '/' + app.currentList.length;
    var cPrevBtn = document.getElementById('corner-prev-btn');
    if (cPrevBtn) cPrevBtn.disabled = app.currentIndex === 0;
    var cNextBtn = document.getElementById('corner-next-btn');
    if (cNextBtn) cNextBtn.disabled = app.currentIndex === app.currentList.length - 1;

    var wrongCount = app.getQuestionWrongCount(q.id);
    if (app.dom.difficultyTag) {
      var d = app.getQuestionDifficulty(q);
      var names = { easy: '易', mid: '中', hard: '难' };
      app.dom.difficultyTag.textContent = names[d.level];
      app.dom.difficultyTag.className = 'difficulty-tag is-' + d.level;
      app.dom.difficultyTag.style.display = 'inline-flex';
    }

    // 收藏 / 笔记状态回显（沿用主程序按钮）
    var favorites = app.getCurrentBankFavorites();
    var isFav = favorites[q.id] === true;
    app.dom.questionFavBtn.classList.toggle('is-fav', isFav);
    if (app.dom.favIcon) {
      app.dom.favIcon.innerHTML = isFav
        ? '<svg class="ic" aria-hidden="true"><use href="#i-star-fill"></use></svg>'
        : '<svg class="ic" aria-hidden="true"><use href="#i-star"></use></svg>';
    }
    if (app.dom.favText) app.dom.favText.textContent = isFav ? '已收藏' : '收藏';
    if (app.dom.questionNoteBtn) {
      var note = app.getQuestionNote(q.id);
      app.dom.questionNoteBtn.classList.toggle('active', Boolean(note));
      if (app.dom.noteText) app.dom.noteText.textContent = note ? '已笔记' : '笔记';
    }

    // 刷题/背题模式无关的控件隐藏（错题模式下保留清除此错题按钮）
    ['submitBtnWrap', 'toggleHideRecordsBtn', 'redoSingleBtn',
      'toggleStemTransBtn', 'toggleReciteOptTransBtn', 'stemTransBox', 'speakStemBtn'].forEach(function (k) {
      if (app.dom[k]) app.dom[k].style.display = 'none';
    });
    if (app.dom.clearWrongBtn) {
      app.dom.clearWrongBtn.style.display = (!app.isReciteMode && (app.filterMode === 'wrong' || wrongCount > 0)) ? 'inline-flex' : 'none';
    }

    // 题干
    var revealMode = app.isReciteMode;
    app.dom.questionTitle.innerHTML = q.type === 'blank' ? blankStemHtml(q, app) : app.formatRichText(q.question);
    app.fitQuestionFontSize(app.dom.questionTitle);
    app.setupImageFallbacks(app.dom.questionTitle);

    // 卡片主体（复用选项列表容器位）
    app.dom.optionsList.innerHTML = buildCardHtml(q, app);
    app.dom.optionsList.style.display = 'block';

    // 初始揭示状态
    if (revealMode) {
      if (q.type === 'blank') {
        blankEls(app).forEach(function (el) { el.classList.add('revealed'); });
      }
      updateProgress(app, q);
    }

    // ---- 交互 ----
    if (q.type === 'blank') {
      blankEls(app).forEach(function (el) {
        el.addEventListener('click', function () {
          el.classList.add('revealed');
          updateProgress(app, q);
        });
      });
    } else {
      app.dom.optionsList.querySelectorAll('.rp-point').forEach(function (el) {
        var head = el.querySelector('.rp-point-head');
        if (!head) return;
        head.addEventListener('click', function () {
          el.classList.toggle('revealed');
          var eye = el.querySelector('.rp-point-eye');
          if (eye) eye.textContent = el.classList.contains('revealed') ? '' : '点击显示';
          updateProgress(app, q);
        });
      });
    }
    var revealAllBtn = app.dom.optionsList.querySelector('.rp-reveal-all');
    if (revealAllBtn) revealAllBtn.addEventListener('click', function () {
      if (q.type === 'blank') {
        blankEls(app).forEach(function (el) { el.classList.add('revealed'); });
      } else {
        app.dom.optionsList.querySelectorAll('.rp-point').forEach(function (el) {
          el.classList.add('revealed');
          var eye = el.querySelector('.rp-point-eye'); if (eye) eye.textContent = '';
        });
      }
      updateProgress(app, q);
    });
    // 解析面板初始态
    if (revealMode) {
      showAnalysis(app, q, 'is-recite',
        '<svg class="ic" aria-hidden="true"><use href="#i-book-open"></use></svg><span>考点直击 · 背题模式</span>');
      // 背题模式下答案行也一并给出（填空）
      var rowB = app.dom.analysisPanel.querySelector('.correct-answer-display');
      if (rowB) rowB.style.display = q.type === 'blank' ? '' : 'none';
    } else {
      app.dom.analysisPanel.classList.remove('show');
      var rowC = app.dom.analysisPanel.querySelector('.correct-answer-display');
      if (rowC) rowC.style.display = '';
    }
    app.syncPracticeReturnPill?.();

    if (window.ShellImageStore && typeof window.ShellImageStore.hydrateRoot === 'function') {
      window.ShellImageStore.hydrateRoot((app.dom && (app.dom.questionCard || app.dom.cardMainCol)) || document.body);
    }

    app.preloadNextQuestionImages();
  }

  function updateProgress(app, q) {
    var total, done;
    if (q.type === 'blank') {
      var slots = app.dom.questionTitle.querySelectorAll('.rp-blank');
      total = (q.blanks && q.blanks.length) ? q.blanks.length : Math.max(1, slots.length);
      done = app.dom.questionTitle.querySelectorAll('.rp-blank.revealed').length;
      slots.forEach(function (slot) { var revealed = slot.classList.contains('revealed'); slot.setAttribute('aria-expanded', String(revealed)); slot.querySelector('.rp-blank-a')?.setAttribute('aria-hidden', String(!revealed)); });
    } else {
      var pointEls = app.dom.optionsList.querySelectorAll('.rp-point');
      total = (q.points && q.points.length) ? q.points.length : Math.max(1, pointEls.length);
      done = app.dom.optionsList.querySelectorAll('.rp-point.revealed').length;
    }
    var prog = app.dom.optionsList.querySelector('.rp-progress');
    if (prog) prog.innerHTML = (q.type === 'blank' ? '已揭示 ' : '已展开 ') + '<b>' + done + '</b> / ' + total;
    var rateRow = app.dom.optionsList.querySelector('.rp-rate-row');
    if (rateRow && total > 0 && done >= total) rateRow.classList.add('ready');
  }

  function examAnswerable(q) {
    return Boolean(q && !isReciteCard(q) && Array.isArray(q.options) && q.options.length > 0);
  }

  if (hasBus) {
    QuizApp.on('question:beforeRender', function (payload) {
      beforeRenderCleanup(payload && payload.app);
    });
    QuizApp.on('bank:switched', function (payload) {
      var app = payload && payload.app;
      if (app && app._rpAdvanceTimer) {
        clearTimeout(app._rpAdvanceTimer);
        app._rpAdvanceTimer = null;
      }
    });
    QuizApp.addHook('question:renderOverride', function (state, ctx) {
      var app = (ctx && ctx.app) || (state && state.app);
      var q = (ctx && ctx.question) || (state && state.question);
      if (!app || !isReciteCard(q)) return state;
      renderReciteCardBody(app, q);
      return Object.assign({}, state, { handled: true });
    }, 10);
    QuizApp.addHook('exam:questionFilter', function () {
      return examAnswerable;
    }, 10);
    QuizApp.addHook('exam:filterPool', function (pool) {
      return Array.isArray(pool) ? pool.filter(examAnswerable) : pool;
    }, 10);
  } else {
    proto.renderCurrentQuestion = function () {
      beforeRenderCleanup(this);
      var q = this.getCurrentQuestion();
      if (!isReciteCard(q)) return ORIG.renderCurrentQuestion.apply(this, arguments);
      renderReciteCardBody(this, q);
    };
    proto.startExam = function () {
      var bank = this.getCurrentBank();
      var saved = null, swapped = false;
      if (bank && Array.isArray(bank.questions)) {
        var pool = bank.questions.filter(examAnswerable);
        if (pool.length !== bank.questions.length) {
          saved = bank.questions;
          bank.questions = pool;
          swapped = true;
        }
      }
      try {
        return ORIG.startExam.apply(this, arguments);
      } finally {
        if (swapped) bank.questions = saved;
      }
    };
    proto.renderExamChapterPicker = function () {
      if (!this.dom.examChapterList) return;
      var bank = this.getCurrentBank();
      var chapters = ((bank && bank.chapters) || []).map(function (ch) {
        var qs = ((bank.questions) || []).filter(function (q) {
          return String(q.chapterId) === String(ch.id) && examAnswerable(q);
        });
        return { id: ch.id, title: ch.title, questionCount: qs.length };
      }).filter(function (ch) { return ch.questionCount > 0; });
      var selected = new Set((this.examSelectedChapters || []).map(String));

      if (chapters.length === 0) {
        this.dom.examChapterList.innerHTML = '<div class="exam-chapter-empty">当前题库没有可组卷的客观题（背诵卡不进模考）</div>';
        this.updateExamChapterSummary();
        return;
      }
      this.dom.examChapterList.innerHTML = chapters.map(function (ch) {
        var id = String(ch.id);
        var checked = selected.has(id);
        return '<label class="exam-chapter-row' + (checked ? ' checked' : '') + '">' +
          '<input type="checkbox" class="exam-chapter-check" data-chapter-id="' + esc(id) + '" ' + (checked ? 'checked' : '') + '>' +
          '<span class="exam-chapter-name">' + esc(ch.title) + '</span>' +
          '<span class="exam-chapter-count">' + ch.questionCount + ' 题</span>' +
          '</label>';
      }).join('');

      var app = this;
      this.dom.examChapterList.querySelectorAll('.exam-chapter-check').forEach(function (cb) {
        cb.addEventListener('change', function () {
          var id = String(cb.dataset.chapterId);
          var idx = app.examSelectedChapters.indexOf(id);
          if (cb.checked && idx === -1) app.examSelectedChapters.push(id);
          if (!cb.checked && idx > -1) app.examSelectedChapters.splice(idx, 1);
          var row = cb.closest('.exam-chapter-row');
          if (row) row.classList.toggle('checked', cb.checked);
          app.saveExamChapterSelection();
          app.updateExamChapterSummary();
        });
      });
      this.updateExamChapterSummary();
    };
    proto.updateExamChapterSummary = function () {
      if (!this.dom.examChapterSummary) return;
      var bank = this.getCurrentBank();
      var selected = new Set((this.examSelectedChapters || []).map(String));
      var validChapters = ((bank && bank.chapters) || []).filter(function (ch) {
        return selected.has(String(ch.id)) && ((bank && bank.questions) || []).some(function (q) {
          return String(q.chapterId) === String(ch.id) && examAnswerable(q);
        });
      });
      var questionCount = ((bank && bank.questions) || []).filter(function (q) {
        return selected.has(String(q.chapterId)) && examAnswerable(q);
      }).length;
      this.dom.examChapterSummary.textContent = '已选 ' + validChapters.length + ' 章 · ' + questionCount + ' 题';
    };
  }
})();
