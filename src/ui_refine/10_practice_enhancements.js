// [分片→ui_refine.js] 作答状态与答后流程：填空同步、自动下一题、错题连击、选项按压与触觉反馈｜只改分片；改完 npm run build:ui
  /* ---------------- §4.3 + §5：作答状态 ---------------- */

  /** 取选项正文纯文本（去掉英文题的选项翻译）。 */
  function optionPlainText(item) {
    var t = item.querySelector('.option-text');
    if (!t) return '';
    var clone = t.cloneNode(true);
    clone.querySelectorAll('.option-translation, .rp-cloze-mask, .rp-cloze-prefix').forEach(function (n) { n.remove(); });
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /** 恢复题干空位为未填状态。 */
  function resetBlanks(blanks) {
    blanks.forEach(function (el) {
      if (!el.classList.contains('ur-filled')) return;
      el.textContent = el.getAttribute('data-ur-orig') || '____';
      el.classList.remove('ur-filled');
    });
  }

  /**
   * 作答后把正确答案回填到题干空位。
   * 规则：
   *   - 单个正确选项：按 “；/;” 拆分，段数等于空位数才回填；
   *   - 多个正确选项且数量等于空位数：按选项顺序逐个回填；
   *   - 其余情况不回填，避免误导。
   * 背题“遮挡模式”下正确项尚未揭示时不回填（防剧透）。
   */
  function syncBlanks(list, answered) {
    var title = $('question-title');
    if (!title) return;
    var blanks = Array.prototype.slice.call(title.querySelectorAll('.cloze-blank'));
    if (!blanks.length) return;

    if (!answered) { resetBlanks(blanks); return; }

    var correctItems = Array.prototype.slice.call(list.querySelectorAll('.option-item.correct'));
    if (!correctItems.length) { resetBlanks(blanks); return; }
    if (correctItems.some(function (it) { return it.classList.contains('rp-cloze-item') && !it.classList.contains('rp-cloze-revealed'); })) {
      resetBlanks(blanks);
      return;
    }

    // 开启选项乱序时，先按原始选项键 origKey（dataset.key）升序排列再回填，保证多选题空位顺序绝不颠倒
    if (correctItems.length > 1) {
      correctItems.sort(function (a, b) {
        var ka = String((a && a.dataset && a.dataset.key) || '');
        var kb = String((b && b.dataset && b.dataset.key) || '');
        return ka < kb ? -1 : (ka > kb ? 1 : 0);
      });
    }

    var parts = [];
    if (correctItems.length === 1) {
      parts = optionPlainText(correctItems[0]).split(/[；;]/).map(function (s) { return s.trim(); }).filter(Boolean);
    } else {
      parts = correctItems.map(optionPlainText);
    }
    if (parts.length !== blanks.length) { resetBlanks(blanks); return; }

    blanks.forEach(function (el, i) {
      if (el.classList.contains('ur-filled') && el.textContent === parts[i]) return;
      if (!el.hasAttribute('data-ur-orig')) el.setAttribute('data-ur-orig', el.textContent);
      el.textContent = parts[i];
      el.classList.add('ur-filled');
    });
  }

  /* ---------------- §6：答错提示胶囊 ---------------- */

  var peek = null;
  var bannerVisible = true;
  var io = null;

  /** 创建“回答错误 · 查看解析”胶囊。 */
  function ensurePeek() {
    if (peek) return peek;
    peek = document.createElement('button');
    peek.type = 'button';
    peek.id = 'ur-result-peek';
    peek.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-x-circle"></use></svg>' +
      '<span>回答错误 · 查看解析</span>' +
      '<svg class="ic" aria-hidden="true"><use href="#i-arrow-down"></use></svg>';
    peek.addEventListener('click', function () {
      var wrap = $('result-banner-wrap');
      if (wrap) wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
      hidePeek();
    });
    document.body.appendChild(peek);

    var wrap = $('analysis-content') || $('result-banner-wrap');
    if (wrap && 'IntersectionObserver' in window) {
      io = new IntersectionObserver(function (entries) {
        bannerVisible = entries[0] && entries[0].isIntersecting;
        if (bannerVisible) hidePeek();
      }, { rootMargin: '0px 0px -' + (62 + 28) + 'px 0px' });
      io.observe(wrap);
    }
    return peek;
  }

  function hidePeek() { if (peek) peek.classList.remove('is-show'); }

  /** 根据当前状态决定是否显示答错胶囊（仅手机端、非背题模式）。 */
  function syncPeek(list, answered, justAnswered) {
    var banner = $('result-banner');
    var isWrong = answered && banner && banner.classList.contains('is-wrong') && list.querySelector('.option-item.wrong');
    if (!MOBILE_MQ.matches || !isWrong) { hidePeek(); return; }
    if (!justAnswered) return;      // 只在刚作答的那一刻提示，翻回旧题不打扰
    ensurePeek();
    // 等解析正文（#analysis-content-inner）完成布局后，仅在正文完全位于底栏下方不可见时才浮出提示胶囊，绝不压盖已露出的解析正文
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        var inner = $('analysis-content-inner') || $('analysis-content') || $('result-banner-wrap');
        if (!inner) return;
        var r = inner.getBoundingClientRect();
        var dockTop = window.innerHeight - (62 + 28);
        if (r.top > dockTop - 8) peek.classList.add('is-show');
        else hidePeek();
      });
    });
  }

  /* ---------------- §9：高效刷题模式（答对切题 / 选项乱序 / 错题斩题） ---------------- */

  var AUTO_NEXT_KEY = 'quiz_ur_auto_next_correct';
  var SLASH_THRESHOLD = 3;
  var slashRefreshTimer = null;
  var wrongStreaksCache = {};

  /** 读取“答对自动切题”开关（默认开启，首次使用即可体验心流刷题）。 */
  function isAutoNextEnabled() {
    return !window.app || (window.app._roundPrefs?.autoNext ?? window.app.autoNextCorrect) !== false;
  }

  function setAutoNextEnabled(enabled, useDefault) {
    var app = window.app;
    if (!app) return;
    if (app._roundPrefs && !useDefault) {
      app._roundPrefs.autoNext = Boolean(enabled);
      app.cancelPracticeAdvance();
      syncStudyToolButtons();
      return;
    }
    app.autoNextCorrect = Boolean(enabled);
    app.cancelPracticeAdvance();
    try { localStorage.setItem(AUTO_NEXT_KEY, enabled ? 'true' : 'false'); } catch (e) {}
    syncStudyToolButtons();
  }

  function cancelSlashRefresh() {
    if (slashRefreshTimer) {
      clearTimeout(slashRefreshTimer);
      slashRefreshTimer = null;
    }
  }

  /** 按题库读写错题连对计数（优先走 ShellUserStore，兼容旧版 localStorage）。 */
  function loadWrongStreaks(bankId) {
    if (!bankId) return {};
    var bid = String(bankId);
    try {
      var bridge = typeof window !== 'undefined' ? window.__userStoreBridge : null;
      if (bridge && typeof bridge.read === 'function') {
        var val = bridge.read('wrong_streaks:' + bid, 'quiz_ur_wrong_streaks_v1_' + bid, {});
        var map = (val && typeof val === 'object' && !Array.isArray(val)) ? val : {};
        wrongStreaksCache[bid] = { raw: null, map: map };
        return map;
      }
      var raw = localStorage.getItem('quiz_ur_wrong_streaks_v1_' + bid);
      var cached = wrongStreaksCache[bid];
      if (cached && cached.raw === raw) {
        return cached.map;
      }
      var parsed = raw ? JSON.parse(raw) : {};
      wrongStreaksCache[bid] = { raw: raw, map: parsed };
      return parsed;
    } catch (e) {
      return {};
    }
  }

  function saveWrongStreaks(bankId, map) {
    if (!bankId) return;
    var bid = String(bankId);
    try {
      var data = map || {};
      var nextRaw = JSON.stringify(data);
      var bridge = typeof window !== 'undefined' ? window.__userStoreBridge : null;
      if (bridge && typeof bridge.write === 'function') {
        bridge.write('wrong_streaks:' + bid, data, 'quiz_ur_wrong_streaks_v1_' + bid);
      } else {
        localStorage.setItem('quiz_ur_wrong_streaks_v1_' + bid, nextRaw);
      }
      wrongStreaksCache[bid] = { raw: nextRaw, map: data };
    } catch (e) {}
  }

  function getWrongStreak(bankId, qId) {
    if (!bankId || qId == null) return 0;
    var m = loadWrongStreaks(bankId);
    return Number(m[String(qId)] || 0);
  }

  function setWrongStreak(bankId, qId, count) {
    if (!bankId || qId == null) return;
    var m = loadWrongStreaks(bankId);
    if (count > 0) m[String(qId)] = count;
    else delete m[String(qId)];
    saveWrongStreaks(bankId, m);
  }

  /** 关闭“工具”下拉菜单。 */
  function closeMoreDropdown() {
    var dd = $('question-more-dropdown');
    if (dd) dd.style.display = 'none';
    var wrap = dd && dd.closest ? dd.closest('.zen-more-wrap') : null;
    if (wrap) wrap.classList.remove('is-open');
  }

  /** 在“工具”菜单中注入：答对切题开关 + 选项乱序快捷开关。 */
  function ensureStudyToolButtons() {
    var dd = $('question-more-dropdown');
    if (!dd) return;
    var anchor = $('toggle-hide-records-btn');

    if (!$('ur-auto-next-btn')) {
      var btn = document.createElement('button');
      btn.id = 'ur-auto-next-btn';
      btn.className = 'zen-dropdown-item';
      btn.type = 'button';
      btn.title = '答对后 0.9 秒自动切下一题；答错则停留在当前页看解析';
      btn.innerHTML =
        '<span class="ic-slot"><svg class="ic" aria-hidden="true"><use href="#i-fast-forward"></use></svg></span>' +
        '<span id="ur-auto-next-text">答对切题: 开</span>';
      btn.addEventListener('click', function () {
        var next = !isAutoNextEnabled();
        setAutoNextEnabled(next);
        closeMoreDropdown();
        if (window.app && typeof window.app.showToast === 'function') {
          var message = '答对自动切题已关闭';
          if (next) message = '答对自动切题已开启';
          window.app.showToast(message);
        }
      });
      if (anchor && anchor.parentNode === dd) dd.insertBefore(btn, anchor);
      else dd.appendChild(btn);
    }

    if (!$('ur-option-shuffle-btn')) {
      var sBtn = document.createElement('button');
      sBtn.id = 'ur-option-shuffle-btn';
      sBtn.className = 'zen-dropdown-item';
      sBtn.type = 'button';
      sBtn.title = '每次做题随机打乱 ABCD 选项顺序，防止背选项位置';
      sBtn.innerHTML =
        '<span class="ic-slot"><svg class="ic" aria-hidden="true"><use href="#i-shuffle"></use></svg></span>' +
        '<span id="ur-option-shuffle-text">选项乱序: 关</span>';
      sBtn.addEventListener('click', function () {
        closeMoreDropdown();
        if (window.app && typeof window.app.toggleOptionShuffle === 'function') {
          window.app.toggleOptionShuffle();
          syncStudyToolButtons();
        }
      });
      if (anchor && anchor.parentNode === dd) dd.insertBefore(sBtn, anchor);
      else dd.appendChild(sBtn);
    }

    syncStudyToolButtons();
    window.app?.syncPracticeToolChoices?.();
  }

  /** 同步“工具”菜单里两个快捷开关的文案与激活高亮。 */
  function syncStudyToolButtons() {
    var autoOn = isAutoNextEnabled();
    var app = window.app;
    var defaultAuto = $('settings-auto-next');
    if (defaultAuto && app) defaultAuto.checked = app.autoNextCorrect;
    var autoBtn = $('ur-auto-next-btn');
    var autoText = $('ur-auto-next-text');
    if (autoBtn) {
      autoBtn.classList.toggle('ur-toggle-on', autoOn);
    }
    if (autoText) autoText.textContent = '答对切题: ' + (autoOn ? '开' : '关');

    var shufOn = Boolean(app && app.optionShuffle);
    var shufBtn = $('ur-option-shuffle-btn');
    var shufText = $('ur-option-shuffle-text');
    if (shufBtn) shufBtn.classList.toggle('ur-toggle-on', shufOn);
    if (shufText) shufText.textContent = '选项乱序: ' + (shufOn ? '开' : '关');
  }

  /** 立即斩掉当前错题（免二次确认弹窗）。 */
  function slashQuestionNow(app, q, toastMsg, delayRefresh) {
    if (!app || !q) return;
    if (!delayRefresh || app.filterMode === 'wrong') app.cancelPracticeAdvance();
    if (slashRefreshTimer) {
      clearTimeout(slashRefreshTimer);
      slashRefreshTimer = null;
    }
    setWrongStreak(app.currentBankId, q.id, 0);
    if (typeof app.clearQuestionWrongRecord === 'function') {
      app.clearQuestionWrongRecord(q.id);
    }
    if (app.sessionRetriedMap) delete app.sessionRetriedMap[q.id];
    if (app.revealedRecordsMap) delete app.revealedRecordsMap[q.id];
    if (typeof app.showToast === 'function') {
      app.showToast(toastMsg || '⚔️ 已斩掉此错题！');
    }

    var doUpdate = function () {
      if (app.filterMode === 'wrong') {
        if (typeof app.applyScopeAndRender === 'function') app.applyScopeAndRender();
      } else {
        if (typeof app.renderCurrentQuestion === 'function') app.renderCurrentQuestion();
        if (typeof app.updateCompactProgress === 'function') app.updateCompactProgress();
        if (typeof app.updateDynamicDock === 'function') app.updateDynamicDock();
      }
      if (app.dom && app.dom.sheetFullscreenOverlay && app.dom.sheetFullscreenOverlay.classList.contains('open')) {
        if (typeof app.renderSheetTiles === 'function') app.renderSheetTiles();
      }
      syncWrongStreakAndSlashUI();
    };

    if (delayRefresh) {
      var originBankId = app.currentBankId;
      var originQId = q.id;
      slashRefreshTimer = setTimeout(function () {
        slashRefreshTimer = null;
        if (app.examSession) return;
        if (String(app.currentBankId) !== String(originBankId)) return;
        var curQ = typeof app.getCurrentQuestion === 'function' ? app.getCurrentQuestion() : null;
        if (!curQ || String(curQ.id) !== String(originQId)) return;
        doUpdate();
      }, delayRefresh);
    } else {
      doUpdate();
    }
  }

  /** 注入并刷新题头“待斩 x/3”微标与判定栏“一键斩题”按钮。 */
  function syncWrongStreakAndSlashUI() {
    var app = window.app;
    var q = app && typeof app.getCurrentQuestion === 'function' ? app.getCurrentQuestion() : null;

    // 1. 题头“待斩 x/3”微标
    var streakEl = $('ur-streak-tag');
    if (!streakEl) {
      var metaLeft = document.querySelector('#card-container .question-meta-left');
      if (metaLeft) {
        streakEl = document.createElement('span');
        streakEl.id = 'ur-streak-tag';
        streakEl.className = 'ur-streak-tag';
        streakEl.style.display = 'none';
        metaLeft.appendChild(streakEl);
      }
    }

    // 2. 判定栏“一键斩题”按钮
    var slashBtn = $('ur-slash-wrong-btn');
    if (!slashBtn) {
      var clearBtn = $('clear-wrong-btn');
      if (clearBtn && clearBtn.parentNode) {
        slashBtn = document.createElement('button');
        slashBtn.id = 'ur-slash-wrong-btn';
        slashBtn.className = 'ur-slash-wrong-btn';
        slashBtn.type = 'button';
        slashBtn.style.display = 'none';
        slashBtn.title = '已彻底掌握：一键将本题斩出错题本（无需二次确认）';
        slashBtn.innerHTML =
          '<svg class="ic" aria-hidden="true"><use href="#i-slash-check"></use></svg>' +
          '<span>斩掉错题</span>';
        slashBtn.addEventListener('click', function () {
          var curApp = window.app;
          var curQ = curApp && typeof curApp.getCurrentQuestion === 'function' ? curApp.getCurrentQuestion() : null;
          if (curApp && curQ) slashQuestionNow(curApp, curQ, '⚔️ 已斩掉此错题！', 0);
        });
        clearBtn.parentNode.insertBefore(slashBtn, clearBtn);
      }
    }

    if (!app || !q) {
      if (streakEl) streakEl.style.display = 'none';
      if (slashBtn) slashBtn.style.display = 'none';
      document.body.classList.remove('ur-slash-ready');
      return;
    }

    var wrongCount = typeof app.getQuestionWrongCount === 'function' ? app.getQuestionWrongCount(q.id) : 0;
    var isWrongItem = app.filterMode === 'wrong' || wrongCount > 0;
    var streak = isWrongItem ? getWrongStreak(app.currentBankId, q.id) : 0;

    if (streakEl) {
      if (isWrongItem && streak > 0) {
        streakEl.textContent = app.learningState(q.id).status;
        streakEl.style.display = 'inline-flex';
      } else {
        streakEl.style.display = 'none';
      }
    }

    if (slashBtn) {
      var showSlash = !app.isReciteMode && isWrongItem;
      slashBtn.style.display = showSlash ? 'inline-flex' : 'none';
      document.body.classList.toggle('ur-slash-ready', showSlash);
    }
  }

  // 提交后维护错题连对与移出提示。
  function handlePostAnswerFlow(app, q, wasWrongBefore) {
    if (!app || !q || app.isReciteMode || app.examSession) return;
    var answers = typeof app.getCurrentBankAnswers === 'function' ? app.getCurrentBankAnswers() : null;
    var rec = answers && answers[q.id];
    if (!rec || !rec.answered) return;

    if (!rec.isCorrect) {
      setWrongStreak(app.currentBankId, q.id, 0);
    } else if (wasWrongBefore) {
      var oldStreak = getWrongStreak(app.currentBankId, q.id);
      var nextStreak = Math.min(SLASH_THRESHOLD, oldStreak + 1);
      if (nextStreak !== oldStreak) setWrongStreak(app.currentBankId, q.id, nextStreak);
    }

    syncWrongStreakAndSlashUI();

  }

  /* ---------------- §9B：答题物理压感、连对心流与键盘脉冲反馈 ---------------- */

  var urSessionCombo = 0;

  /** 同步题头“连对心流”微标（连对 >= 3 次展示，否则自动收起）。 */
  function syncSessionComboUI() {
    var banner = $('result-banner');
    if (!banner) return;
    banner.querySelector('.mm-banner-combo')?.remove();
    if (urSessionCombo >= 2 && banner.classList.contains('is-correct')) {
      var combo = document.createElement('span');
      combo.className = 'mm-banner-combo';
      if ([5, 10, 20].includes(urSessionCombo)) combo.classList.add('is-milestone');
      combo.textContent = ' · 连对 ' + urSessionCombo;
      banner.appendChild(combo);
    }
  }

  /** 为选项列表绑定实时物理按压态（已锁定与背题态严格静默）。 */
  function bindOptionPressFeedback(listId) {
    var list = $(listId);
    if (!list || list._urPressBound) return;
    list._urPressBound = true;
    var pressingEl = null;
    var clearPress = function () {
      if (pressingEl) {
        pressingEl.classList.remove('ur-pressing');
        pressingEl = null;
      }
    };
    list.addEventListener('pointerdown', function (e) {
      if (document.body.classList.contains('recite-on')) return;
      var item = e.target && e.target.closest ? e.target.closest('.option-item') : null;
      if (!item || item.classList.contains('locked')) return;
      clearPress();
      pressingEl = item;
      if (document.documentElement?.dataset?.perfTier !== 'mobile') {
        // 光源落在实际按压处，释放后保留位置供判分确认使用。
        var rect = item.getBoundingClientRect();
        item.style.setProperty('--optic-x', Math.max(0, Math.min(100, (e.clientX - rect.left) / rect.width * 100)).toFixed(1) + '%');
        item.style.setProperty('--optic-y', Math.max(0, Math.min(100, (e.clientY - rect.top) / rect.height * 100)).toFixed(1) + '%');
      }
      item.classList.add('ur-pressing');
    }, { passive: true });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (evt) {
      list.addEventListener(evt, clearPress, { passive: true });
    });
  }

  /** 触发桌面快捷键对应底部按钮的轻量跟手脉冲。 */
  function pulseDockButton(btnId) {
    var btn = $(btnId);
    if (!btn || !btn.classList) return;
    btn.classList.remove('ur-kbd-pulse');
    void btn.offsetWidth;
    btn.classList.add('ur-kbd-pulse');
    setTimeout(function () {
      if (btn && btn.classList) btn.classList.remove('ur-kbd-pulse');
    }, 170);
  }

  var answerFeedbackFrames = new WeakMap();

  function playAnswerFeedback(element, className, duration) {
    if (!element || isMicroMotionReduced()) return;
    var previous = answerFeedbackFrames.get(element);
    if (previous) {
      cancelAnimationFrame(previous.frame);
      clearTimeout(previous.timer);
    }
    var state = {};
    answerFeedbackFrames.set(element, state);
    var play = function () {
      if (!element.isConnected || isMicroMotionReduced()) return;
      element.classList.add(className);
      state.timer = setTimeout(function () {
        element.classList.remove(className);
        answerFeedbackFrames.delete(element);
      }, duration);
    };
    if (element.classList.contains(className)) {
      element.classList.remove(className);
      state.frame = requestAnimationFrame(function () { state.frame = requestAnimationFrame(play); });
    } else {
      play();
    }
  }

  /** 答题瞬间反馈：连对心流统计 + 答错轻晃。 */
  function handleAnswerTactileFeedback(app, q) {
    if (!app || !q || app.isReciteMode || app.examSession) return;
    var answers = typeof app.getCurrentBankAnswers === 'function' ? app.getCurrentBankAnswers() : null;
    var rec = answers && answers[q.id];
    if (!rec || !rec.answered) return;
    var list = $('options-list');
    if (rec.isCorrect) {
      urSessionCombo += 1;
      if (list && !isMicroMotionReduced()) {
        var display = app._practiceDisplay;
        var playCorrect = function () {
          if (app._practiceDisplay !== display) return;
          list.querySelectorAll('.option-item.correct').forEach(function (ci) {
            playAnswerFeedback(ci, 'mm-correct-pop', 480);
          });
          playAnswerFeedback($('compact-progress-bar'), 'mm-prog-pulse', 420);
        };
        // 单选判定先提交选项与解析，再启动强调动效；移动端单帧及时跟手。
        if (document.documentElement?.dataset?.perfTier === 'mobile') {
          requestAnimationFrame(playCorrect);
        } else {
          requestAnimationFrame(function () {
            requestAnimationFrame(function () { requestAnimationFrame(playCorrect); });
          });
        }
      }
    } else {
      urSessionCombo = 0;
      var wrongItem = list ? list.querySelector('.option-item.wrong.user-selected') || list.querySelector('.option-item.wrong') : null;
      playAnswerFeedback(wrongItem, 'ur-wrong-shake', 260);
      playAnswerFeedback($('compact-progress-bar'), 'mm-prog-pulse', 420);
    }
    syncSessionComboUI();
  }

  // 仅订阅业务事件，不重写 QuizApp 原型。
  function bindPracticeFeedback() {
    var QA = window.QuizApp || (typeof QuizApp !== 'undefined' ? QuizApp : null);
    if (!QA || QA._urBusAttached) return;
    QA._urBusAttached = true;

    if (typeof QA.on === 'function') {
      QA.on('app:init', function () {
        syncStudyToolButtons();
        syncWrongStreakAndSlashUI();
      });
      QA.on('answer:submitted', function (payload) {
        if (!payload || !payload.app || !payload.question) return;
        handleAnswerTactileFeedback(payload.app, payload.question);
        handlePostAnswerFlow(payload.app, payload.question, Boolean(payload.wasWrong));
      });
      QA.on('question:navigated', function () {
        cancelSlashRefresh();
        hidePeek();
      });
      QA.on('question:redone', function () {
        cancelSlashRefresh();
      });
      QA.on('optionShuffle:changed', function () {
        syncStudyToolButtons();
      });
      QA.on('bank:switched', function () {
        cancelSlashRefresh();
        urSessionCombo = 0;
        syncSessionComboUI();
        syncStudyToolButtons();
        syncWrongStreakAndSlashUI();
      });
      QA.on('question:rendered', function () {
        syncStudyToolButtons();
        syncWrongStreakAndSlashUI();
      });
      QA.on('wrong:cleared', function (payload) {
        if (!payload) return;
        if (payload.scope === 'all') {
          wrongStreaksCache = {};
          var bridgeAll = typeof window !== 'undefined' ? window.__userStoreBridge : null;
          if (bridgeAll && typeof bridgeAll.remove === 'function' && window.ShellUserStore && typeof window.ShellUserStore.keys === 'function') {
            try {
              window.ShellUserStore.keys().forEach(function (sk) {
                if (typeof sk === 'string' && sk.indexOf('wrong_streaks:') === 0) {
                  var sbid = sk.slice('wrong_streaks:'.length);
                  bridgeAll.remove(sk, 'quiz_ur_wrong_streaks_v1_' + sbid);
                }
              });
            } catch (e) {}
          }
          try {
            for (var i = localStorage.length - 1; i >= 0; i--) {
              var k = localStorage.key(i);
              if (k && k.indexOf('quiz_ur_wrong_streaks_v1_') === 0) localStorage.removeItem(k);
            }
          } catch (e) {}
        } else if (payload.bankId && Array.isArray(payload.qIds)) {
          var m = loadWrongStreaks(payload.bankId);
          payload.qIds.forEach(function (qid) { delete m[String(qid)]; });
          saveWrongStreaks(payload.bankId, m);
        } else if (payload.bankId) {
          delete wrongStreaksCache[String(payload.bankId)];
          var bridgeOne = typeof window !== 'undefined' ? window.__userStoreBridge : null;
          if (bridgeOne && typeof bridgeOne.remove === 'function') {
            bridgeOne.remove('wrong_streaks:' + payload.bankId, 'quiz_ur_wrong_streaks_v1_' + payload.bankId);
          } else {
            try { localStorage.removeItem('quiz_ur_wrong_streaks_v1_' + payload.bankId); } catch (e) {}
          }
        }
        syncWrongStreakAndSlashUI();
      });
    }

    // 捕获阶段拦截选项键：当题目已锁定时，阻止对已存在的选项重复触发底层 keydown 改选
    // 不硬编码 A-F，按当前实际生效快捷键动态判定，确保改绑 A/B/C/D 给切题/背题/答题卡等自定义动作正常生效
    window.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
      var target = e.target;
      var tag = target && target.tagName ? target.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable)) return;
      if (document.querySelector('#abyss-home-view.open, #abyss-cmdk-overlay.open, .modal-overlay.open, .sheet-fullscreen-overlay.open, .drawer-overlay.open, .vocab-modal-overlay.open, .vocab-subdialog.open, .ai-screen.open, .stats-screen.open, .bank-cloud-screen.open')) return;
      var app = window.app;
      if (!app || app.examSession) return;
      if (typeof app.isAnyModalOrDrawerOpen === 'function' && app.isAnyModalOrDrawerOpen()) return;
      var list = (app.dom && app.dom.optionsList) || $('options-list');
      if (!list || !list.querySelector('.option-item.locked')) return;

      var q = typeof app.getCurrentQuestion === 'function' ? app.getCurrentQuestion() : null;
      var answers = (q && typeof app.getCurrentBankAnswers === 'function') ? app.getCurrentBankAnswers() : null;
      var shouldHide = Boolean(q && typeof app.isQuestionRecordHidden === 'function' && app.isQuestionRecordHidden(q.id));
      if (shouldHide) return;
      var isAnswered = Boolean(q && answers && answers[q.id] && answers[q.id].answered);

      // 1) 识别当前按键匹配哪个选项动作（opt_a ~ opt_f）
      var optIds = ['opt_a', 'opt_b', 'opt_c', 'opt_d', 'opt_e', 'opt_f'];
      var k = '';
      if (typeof app.matchShortcut === 'function') {
        for (var oi = 0; oi < optIds.length; oi++) {
          if (app.matchShortcut(e, optIds[oi])) {
            k = String.fromCharCode(65 + oi);
            break;
          }
        }
      } else {
        var rawK = (e.key || '').toUpperCase();
        if (rawK.length === 1 && 'ABCDEF'.indexOf(rawK) !== -1) k = rawK;
      }
      if (!k) return;

      // 2) 若该键同时绑定了非选项高优先级动作（含用户自定义改绑、背题/已答下 E 解析、F 收藏等），一律放行
      if (typeof app.matchShortcut === 'function' && typeof app.getShortcutSchema === 'function') {
        var schema = app.getShortcutSchema() || [];
        for (var si = 0; si < schema.length; si++) {
          var item = schema[si];
          if (!item || !item.id || /^opt_/.test(item.id)) continue;
          if (!app.matchShortcut(e, item.id)) continue;
          if (item.id === 'toggle_analysis' && !(isAnswered || app.isReciteMode)) continue;
          if (item.id === 'toggle_recite_opt_trans' && !app.isReciteMode) continue;
          return;
        }
      } else {
        if ((k === 'E' && (isAnswered || app.isReciteMode)) || k === 'F') {
          return;
        }
      }

      var targetOption = list.querySelector('.option-item[data-key="' + k + '"]');
      var hasDisplayKey = Array.prototype.some.call(list.querySelectorAll('.option-item .option-key'), function (el) {
        return String(el.textContent || '').trim().toUpperCase() === k;
      });
      if (targetOption || hasDisplayKey) {
        e.stopImmediatePropagation();
      }
    }, true);

    // 桌面快捷键跟手脉冲反馈（与原有键盘处理互不干涉）
    window.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
      var t = e.target;
      var tag = t && t.tagName ? t.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
      if (document.querySelector('#abyss-home-view.open, #abyss-cmdk-overlay.open, .modal-overlay.open, .sheet-fullscreen-overlay.open, .drawer-overlay.open, .vocab-modal-overlay.open, .ai-screen.open, .stats-screen.open, .bank-cloud-screen.open')) return;
      var app = window.app;
      if (!app || app.examSession) return;
      if (typeof app.matchShortcut === 'function') {
        if (app.matchShortcut(e, 'nav_prev')) pulseDockButton('prev-btn');
        else if (app.matchShortcut(e, 'nav_next') || app.matchShortcut(e, 'nav_space_next')) pulseDockButton('next-btn');
        else if (app.matchShortcut(e, 'toggle_fav')) pulseDockButton('dock-action-first-btn');
        else if (app.matchShortcut(e, 'toggle_recite')) pulseDockButton('dock-action-second-btn');
      } else {
        if (e.key === 'ArrowLeft') pulseDockButton('prev-btn');
        else if (e.key === 'ArrowRight' || e.key === ' ') pulseDockButton('next-btn');
      }
    }, false);
  }

  /* ---------------- 主观察器 ---------------- */

  var lastAnswered = false;
  var lastListNode = null;
  var scheduled = false;

  var lastClickRefreshAt = 0;

  /** 合并高频 MutationObserver 回调，仅跳过 click 同步刷新后同帧的重复调用。 */
  function schedule() {
    if (scheduled) return;
    if (Date.now() - lastClickRefreshAt < 24) return;
    scheduled = true;
    requestAnimationFrame(function () {
      scheduled = false;
      refresh();
    });
  }

  function refresh() {
    var list = $('options-list');
    if (!list) return;
    var answered = !!list.querySelector('.option-item.locked');
    if (list.classList.contains('ur-answered') !== answered) {
      list.classList.toggle('ur-answered', answered);
    }

    // 同一题从“未答”变为“已答”才算刚作答；整题重绘（换题）时重置
    var firstItem = list.firstElementChild;
    var sameQuestion = firstItem === lastListNode;
    var justAnswered = answered && !lastAnswered && sameQuestion;
    lastListNode = firstItem;
    lastAnswered = answered;

    syncBlanks(list, answered);
    syncPeek(list, answered, justAnswered);
  }

  function init() {
    injectIcons();
    ensureStudyToolButtons();
    bindOptionPressFeedback('options-list');
    bindOptionPressFeedback('exam-options-list');
    bindPracticeFeedback();
    // 兜底：若 app 实例在 DOMContentLoaded 稍后才挂到 window.app，微任务后补齐同步
    setTimeout(function () {
      bindPracticeFeedback();
      syncStudyToolButtons();
      syncWrongStreakAndSlashUI();
    }, 300);

    var mo = new MutationObserver(function (records) {
      var listEl = $('options-list');
      // 忽略自身回填的留空和列表状态。
      var relevant = false;
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        var t = r.target;
        if (t && t.classList && t.classList.contains('cloze-blank')) continue;
        if (r.type === 'attributes' && t === listEl) continue;
        relevant = true;
        break;
      }
      if (relevant) schedule();
    });
    var list = $('options-list');
    var title = $('question-title');
    var banner = $('result-banner');
    if (list) {
      // 仅观察选项列表子节点与选项本身的 class 变化，忽略内部文本/翻译节点，避免冗余触发
      mo.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
      // 点击作答后同步刷新一次 .ur-answered，消除一帧延迟，并抑制紧随其后的同帧重复回调
      list.addEventListener('click', function () {
        lastClickRefreshAt = Date.now();
        refresh();
      }, false);
    }
    if (title) mo.observe(title, { childList: true });
    if (banner) mo.observe(banner, { attributes: true, attributeFilter: ['class'] });

    // 换题时立即收起胶囊
    ['next-btn', 'prev-btn', 'corner-next-btn', 'corner-prev-btn', 'companion-next-btn', 'companion-prev-btn'].forEach(function (id) {
      var b = $(id);
      if (b) b.addEventListener('click', hidePeek, true);
    });

    refresh();
    try { initAbyssV2(); } catch (_) {}
  }

