// [分片→ui_refine.js] 精修层开头：$ 工具函数与「重做/更多」图标注入｜只改分片；改完 npm run build:ui
/* ==========================================================================
   刷题壳专属：手机端刷题页交互精修（ui_refine.js）
   --------------------------------------------------------------------------
   壳专属文件，不随 lianti 同步。只通过 DOM 观察挂接，不改 app.js 任何逻辑：
     §2  手机端把「生词本」移到页眉右侧读数区
     §3  题目工具按钮图标换成 ⋯
     §4.3 作答后把正确答案回填进题干空位
     §5  作答后给选项列表打 .ur-answered 标记（用于淡化无关选项）
     §6  答错且结果横幅在视野外时，浮出“回答错误 · 查看解析”胶囊（点击才滚动，
         尊重“答完题禁止自动下滑”的既有要求）
     §7  底栏“重做”图标换成不带表针的逆时针箭头
   ========================================================================== */
(function () {
  'use strict';

  var MOBILE_MQ = window.matchMedia('(max-width: 600px)');

  /** 安全获取元素。 */
  function $(id) { return document.getElementById(id); }

  /* ---------------- 图标：注入“重做”与“更多”专用符号 ---------------- */

  /** 向全局 SVG sprite 注入不带表针的逆时针重做图标 #i-redo-ccw 与清晰的 #i-more-dots。 */
  function injectIcons() {
    var anySymbol = document.querySelector('svg symbol');
    if (!anySymbol || !anySymbol.parentNode) return;
    var ns = 'http://www.w3.org/2000/svg';

    if (!$('i-fast-forward')) {
      var ff = document.createElementNS(ns, 'symbol');
      ff.setAttribute('id', 'i-fast-forward');
      ff.setAttribute('viewBox', '0 0 24 24');
      ['M13 19l9-7-9-7v14z', 'M2 19l9-7-9-7v14z'].forEach(function (d) {
        var p = document.createElementNS(ns, 'path');
        p.setAttribute('d', d);
        ff.appendChild(p);
      });
      anySymbol.parentNode.appendChild(ff);
    }

    if (!$('i-shuffle')) {
      var sh = document.createElementNS(ns, 'symbol');
      sh.setAttribute('id', 'i-shuffle');
      sh.setAttribute('viewBox', '0 0 24 24');
      ['M16 3h5v5', 'M4 20L21 3', 'M21 16v5h-5', 'M15 15l6 6', 'M4 4l5 5'].forEach(function (d) {
        var p = document.createElementNS(ns, 'path');
        p.setAttribute('d', d);
        sh.appendChild(p);
      });
      anySymbol.parentNode.appendChild(sh);
    }

    if (!$('i-slash-check')) {
      var sc = document.createElementNS(ns, 'symbol');
      sc.setAttribute('id', 'i-slash-check');
      sc.setAttribute('viewBox', '0 0 24 24');
      ['M20 6L9 17l-5-5'].forEach(function (d) {
        var p = document.createElementNS(ns, 'path');
        p.setAttribute('d', d);
        sc.appendChild(p);
      });
      anySymbol.parentNode.appendChild(sc);
    }

    var extraSymbols = {
      'i-arrow-right': ['M5 12h14', 'M12 5l7 7-7 7'],
      'i-play': ['M6 4l14 8-14 8z'],
      'i-edit': ['M12 20h9', 'M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z'],
      'i-trophy': ['M6 9H4.5a2.5 2.5 0 0 1 0-5H6', 'M18 9h1.5a2.5 2.5 0 0 0 0-5H18', 'M4 22h16', 'M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22', 'M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22', 'M18 2H6v7a6 6 0 0 0 12 0V2z'],
      'i-sliders': ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6']
    };
    Object.keys(extraSymbols).forEach(function (id) {
      if ($(id)) return;
      var s = document.createElementNS(ns, 'symbol');
      s.setAttribute('id', id);
      s.setAttribute('viewBox', '0 0 24 24');
      extraSymbols[id].forEach(function (d) {
        var p = document.createElementNS(ns, 'path');
        p.setAttribute('d', d);
        s.appendChild(p);
      });
      anySymbol.parentNode.appendChild(s);
    });
  }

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

// [分片→ui_refine.js] 首页大厅核心：数据刷新、章节准确率、桌面侧栏（折叠/页签/章节筛选）、顶栏控件｜只改分片；改完 npm run build:ui
  /* ==========================================================================
     §12~§15 Design V2「深海 Abyss」交互引擎
     --------------------------------------------------------------------------
     - 顶部「今日」驾驶舱入口 + 桌面端 Ctrl+K 全局搜题与命令面板
     - 桌面端左侧常驻导航栏（今日入口 / 章节掌握度饼图 / 实时微型答题卡 / 用时）
     - 「今日」驾驶舱首页（真实 FSRS 考期倒计时 / 通过率环 / 章节进度 / 15 周热力图）
     - 设置中心分组图标与个人离线档案卡升级（100% 保留原有 DOM ID 与交互）
     ========================================================================== */

  var abyssSessionStart = Date.now();
  var abyssTimerId = null;
  var abyssCmdkItems = [];
  var abyssCmdkIdx = 0;
  var abyssCmdkFilter = 'all';
  var abyssCmdkChapter = 'all';
  var abyssCmdkLimit = 40;
  var abyssCmdkReturnFocus = null;
var abyssCmdkTimer = null;
var abyssCmdkVisBound = false;
  var abyssActiveTab = 'today';
  var abyssMasteryWeakFirst = true;
  var abyssHeatSelectedDate = '';
  var abyssRenderedTab = '';
  var abyssRenderedBankId = null;
  var abyssTabState = Object.create(null);
  var abyssHomeOrigin = null;
  var ABYSS_PROFILE_KEY = 'quiz_abyss_profile_v1';
  var abyssLastQKey = '';
  var abyssDataRevision = 0;
  var abyssChapterCache = null;
  var abyssSidebarScheduled = false;
  var abyssSidebarThrottleTimer = null;
  var abyssHomeScheduled = false;
  var abyssHeaderHeight = 0;
  var ABYSS_DESKTOP_MQ = window.matchMedia('(min-width: 1120px)');
  var ABYSS_SIDEBAR_KEY = 'quiz_abyss_sidebar_expanded';

  function invalidateAbyssData() {
    abyssDataRevision++;
    abyssChapterCache = null;
  }

  function scheduleAbyssSidebar() {
    var expanded = ABYSS_DESKTOP_MQ.matches && document.body && document.body.classList.contains('abyss-sidebar-expanded');
    var app = getApp();
    var bank = (app && typeof app.getCurrentBank === 'function') ? app.getCurrentBank() : null;
    var hasBank = Boolean(bank && Array.isArray(bank.questions) && bank.questions.length > 0);
    if (!expanded && document.body && document.body.classList.contains('abyss-has-bank') === hasBank) {
      return;
    }
    if (expanded && document.documentElement?.dataset?.perfTier === 'mobile') {
      if (abyssSidebarThrottleTimer) return;
      abyssSidebarThrottleTimer = setTimeout(function () {
        abyssSidebarThrottleTimer = null;
        refreshAbyssDesktopSidebar(false);
      }, 120);
      return;
    }
    if (abyssSidebarScheduled) return;
    abyssSidebarScheduled = true;
    requestAnimationFrame(function () {
      abyssSidebarScheduled = false;
      refreshAbyssDesktopSidebar(false);
    });
  }

  function scheduleAbyssHome() {
    var view = $('abyss-home-view');
    if (abyssHomeScheduled || !view || !view.classList.contains('open')) return;
    abyssHomeScheduled = true;
    requestAnimationFrame(function () {
      abyssHomeScheduled = false;
      if (!view.classList.contains('open')) return;
      var focus = document.activeElement && document.activeElement.id;
      renderAbyssHome();
      var focusTarget = focus && $(focus);
      if (focusTarget && view.contains(focusTarget)) focusTarget.focus({ preventScroll: true });
    });
  }

  function replaceAbyssHtml(el, html) {
    if (el._abyssHtml === html) return;
    el._abyssHtml = html;
    el.innerHTML = html;
  }

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function svgIc(id) {
    return '<svg class="ic" aria-hidden="true"><use href="#' + id + '"></use></svg>';
  }

  function getApp() {
    return (typeof window !== 'undefined' && window.app) ? window.app : null;
  }

  /** 计算当前题库各章节覆盖率与已答正确率（复用真实 answers 与 chapters）。 */
  function chapterAccuracyText(st) {
    if (!st.answered) return '尚未练习';
    return '已答正确率 ' + st.accuracy + '%' + (st.answered < 3 ? ' · 样本少' : '');
  }

  function computeChapterStats(app) {
    if (!app || typeof app.getCurrentBank !== 'function') return [];
    var bank = app.getCurrentBank();
    if (!bank || !Array.isArray(bank.questions)) return [];
    var answers = (typeof app.getCurrentBankAnswers === 'function' ? app.getCurrentBankAnswers() : null) || {};
    var chapters = Array.isArray(bank.chapters) ? bank.chapters : [];
    var cached = abyssChapterCache;
    if (cached && cached.bank === bank && cached.questions === bank.questions &&
        cached.length === bank.questions.length && cached.chapters === chapters &&
        cached.answers === answers && cached.revision === abyssDataRevision) return cached.stats;
    var out = [];
    var counts = Object.create(null);
    // A single pass replaces one full-bank filter for every chapter (O(Q*C)).
    bank.questions.forEach(function (q) {
      var chId = String(q.chapterId == null ? '' : q.chapterId);
      var st = counts[chId] || (counts[chId] = { total: 0, answered: 0, mastered: 0 });
      st.total++;
      var r = answers[q.id];
      if (r && r.answered) { st.answered++; if (r.isCorrect) st.mastered++; }
    });

    if (chapters.length > 0) {
      chapters.forEach(function (ch) {
        var chId = String(ch.id);
        var count = counts[chId];
        var total = count ? count.total : 0;
        if (!total) return;
        var mastered = count.mastered, answered = count.answered;
        out.push({
          id: chId,
          title: ch.title || ch.name || '未命名章节',
          total: total,
          answered: answered,
          mastered: mastered,
          coverage: Math.round(answered * 100 / total),
          accuracy: answered ? Math.round(mastered * 100 / answered) : null
        });
      });
    }
    if (!out.length && bank.questions.length > 0) {
      var totalAll = bank.questions.length, masteredAll = 0, answeredAll = 0;
      bank.questions.forEach(function (q) {
        var r = answers[q.id];
        if (r && r.answered) {
          answeredAll++;
          if (r.isCorrect) masteredAll++;
        }
      });
      out.push({
        id: 'all',
        title: app.getBankShortName(bank) || '全部题目',
        total: totalAll,
        answered: answeredAll,
        mastered: masteredAll,
        coverage: Math.round(answeredAll * 100 / totalAll),
        accuracy: answeredAll ? Math.round(masteredAll * 100 / answeredAll) : null
      });
    }
    abyssChapterCache = { bank: bank, questions: bank.questions, length: bank.questions.length,
      chapters: chapters, answers: answers, revision: abyssDataRevision, stats: out };
    return out;
  }

  /** 跳转到指定大章并关闭今日首页。 */
  function jumpToChapter(chId) {
    var app = getApp();
    if (!app) return;
    if (app.examSession) { app.showToast('请先结束模考，再切换练习章节'); return; }
    if (typeof app.clearAutoAdvanceTimers === 'function') app.clearAutoAdvanceTimers();
    app.endPracticeRound?.();
    if (typeof app.clearStealthState === 'function') app.clearStealthState();
    app.multiTempSelection = [];
    closeAbyssHome();
    try {
      app.currentPlaylistId = null;
      app.filterMode = 'all';
      app.currentChapterId = chId === 'all' ? 'all' : String(chId);
      app.currentSectionId = null;
      if (typeof app.applyScopeAndRender === 'function') {
        app.applyScopeAndRender(false, { freshScope: true });
      }
    } catch (_) {}
    scheduleAbyssSidebar();
  }

  function syncAbyssHeaderHeight(height) {
    var shell = $('practice-toolbar-shell');
    var h = Math.round(shell ? shell.offsetHeight : height);
    if (h >= 0 && h !== abyssHeaderHeight) {
      abyssHeaderHeight = h;
      document.documentElement.style.setProperty('--abyss-header-h', h + 'px');
    }
  }

  /* ---------------- 顶部「今日」入口 & Ctrl+K 命令触发条 ---------------- */

  function ensureHeaderAbyssControls() {
    var selectorWrap = document.querySelector('.bank-selector-wrap');
    if (selectorWrap && !$('abyss-sidebar-toggle')) {
      var sidebarBtn = document.createElement('button');
      sidebarBtn.id = 'abyss-sidebar-toggle';
      sidebarBtn.type = 'button';
      sidebarBtn.className = 'abyss-sidebar-toggle';
      sidebarBtn.setAttribute('aria-controls', 'abyss-desk-sidebar');
      sidebarBtn.setAttribute('aria-expanded', 'false');
      sidebarBtn.innerHTML = svgIc('i-grid') + '<span>目录</span>';
      sidebarBtn.addEventListener('click', function () {
        setAbyssSidebarExpanded(!document.body.classList.contains('abyss-sidebar-expanded'));
      });
      selectorWrap.insertBefore(sidebarBtn, selectorWrap.firstChild);
    }
    if (selectorWrap && !$('abyss-home-open-btn')) {
      var homeBtn = document.createElement('button');
      homeBtn.id = 'abyss-home-open-btn';
      homeBtn.type = 'button';
      homeBtn.className = 'abyss-home-btn';
      homeBtn.title = '打开主页备考概览';
      homeBtn.innerHTML = svgIc('i-home') + '<span>主页</span>';
      homeBtn.addEventListener('click', openAbyssHome);
      selectorWrap.insertBefore(homeBtn, selectorWrap.firstChild);
    }

    var controls = document.querySelector('.header-controls');
    if (controls && !$('abyss-cmdk-trigger')) {
      var cmdBtn = document.createElement('button');
      cmdBtn.id = 'abyss-cmdk-trigger';
      cmdBtn.type = 'button';
      cmdBtn.className = 'abyss-cmdk-trigger';
      cmdBtn.title = '搜题或执行快捷命令 (Ctrl+K)';
      cmdBtn.innerHTML = svgIc('i-search') + '<span>搜索题目，或输入命令…</span><kbd>Ctrl K</kbd>';
      cmdBtn.addEventListener('click', openAbyssCmdk);
      controls.insertBefore(cmdBtn, controls.firstChild);
    }
  }

  /* ---------------- 按需展开的桌面导航栏 ---------------- */

  function syncAbyssSidebarToggle() {
    var button = $('abyss-sidebar-toggle');
    if (!button) return;
    var visible = ABYSS_DESKTOP_MQ.matches && document.body.classList.contains('abyss-has-bank') &&
      !document.body.classList.contains('is-immersive-mode') && document.body.classList.contains('abyss-sidebar-expanded');
    button.setAttribute('aria-expanded', String(visible));
    button.title = visible ? '收起目录与答题卡' : '展开目录与答题卡';
    button.setAttribute('aria-label', button.title);
    var aside = $('abyss-desk-sidebar');
    if (!visible && aside && aside.contains(document.activeElement)) button.focus({ preventScroll: true });
  }

  function setAbyssSidebarExpanded(expanded) {
    document.body.classList.toggle('abyss-sidebar-expanded', !!expanded);
    try { localStorage.setItem(ABYSS_SIDEBAR_KEY, expanded ? '1' : '0'); } catch (_) {}
    refreshAbyssDesktopSidebar(false);
    syncAbyssSidebarTimer();
  }

  function selectAbyssSidebarTab(name) {
    ['chapters', 'sheet'].forEach(function (tab) {
      var button = $('abyss-sb-tab-' + tab);
      var panel = $('abyss-sb-panel-' + tab);
      if (button) { button.setAttribute('aria-selected', String(tab === name)); button.tabIndex = tab === name ? 0 : -1; }
      if (panel) panel.hidden = tab !== name;
    });
  }

  function foldAbyssShortcutHelp() {
    var tips = document.querySelector('#desktop-side-companion .companion-tips-body');
    if (!tips || $('abyss-shortcut-help')) return;
    var details = document.createElement('details');
    details.id = 'abyss-shortcut-help';
    var summary = document.createElement('summary');
    summary.textContent = '快捷键说明';
    tips.parentNode.insertBefore(details, tips);
    details.appendChild(summary);
    details.appendChild(tips);
    var title = document.querySelector('#desktop-side-companion .companion-title span');
    if (title) title.textContent = '练习工具';
  }

  function ensureAbyssDesktopSidebar() {
    if ($('abyss-desk-sidebar') || !document.body) return;
    var aside = document.createElement('aside');
    aside.id = 'abyss-desk-sidebar';
    aside.setAttribute('aria-label', '桌面导航与实时答题卡');
    aside.innerHTML =
      '<div class="abyss-sb-heading"><span>练习导航</span><button type="button" id="abyss-sidebar-close" aria-label="收起目录与答题卡" title="收起侧栏">' + svgIc('i-chevron-left') + '</button></div>' +
      '<button type="button" class="abyss-sb-home" id="abyss-sb-home-btn">' +
        svgIc('i-home') +
        '<span>主页</span>' +
      '</button>' +
      '<button type="button" class="abyss-sb-next" id="abyss-sb-next-unanswered">' + svgIc('i-arrow-right') + '<span>继续下一道未答题</span></button>' +
      '<div class="abyss-sb-tabs" role="tablist" aria-label="练习导航内容">' +
        '<button type="button" id="abyss-sb-tab-chapters" role="tab" aria-selected="true" aria-controls="abyss-sb-panel-chapters">章节目录</button>' +
        '<button type="button" id="abyss-sb-tab-sheet" role="tab" aria-selected="false" aria-controls="abyss-sb-panel-sheet" tabindex="-1">答题卡</button>' +
      '</div>' +
      '<div id="abyss-sb-panel-chapters" class="abyss-sb-panel" role="tabpanel" aria-labelledby="abyss-sb-tab-chapters">' +
      '<div class="abyss-sb-sec-title abyss-sb-panel-actions"><button type="button" class="abyss-sb-sec-link" id="abyss-sb-all-ch">全库</button></div>' +
      '<input type="search" class="abyss-sb-search" id="abyss-sb-chapter-search" placeholder="搜索章节名称" aria-label="搜索章节名称">' +
      '<div class="abyss-sb-chapters" id="abyss-sb-chapters"></div>' +
      '<div id="abyss-sb-chapter-empty" class="abyss-sb-empty" hidden>没有匹配的章节</div>' +
      '</div><div id="abyss-sb-panel-sheet" class="abyss-sb-panel" role="tabpanel" aria-labelledby="abyss-sb-tab-sheet" hidden>' +
      '<div class="abyss-sb-sec-title"><span>附近题号</span><button type="button" class="abyss-sb-sec-link" id="abyss-sb-sheet-all">全部 ›</button></div>' +
      '<div class="abyss-sb-sheet" id="abyss-sb-sheet"></div>' +
      '</div>' +
      '<div class="abyss-sb-foot">' + svgIc('i-clock') + '<span>本次专注用时</span><strong id="abyss-sb-timer">00:00</strong></div>';
    document.body.appendChild(aside);
    $('abyss-sidebar-close').addEventListener('click', function () { setAbyssSidebarExpanded(false); });
    ['chapters', 'sheet'].forEach(function (name) {
      var tab = $('abyss-sb-tab-' + name);
      tab.addEventListener('click', function () { selectAbyssSidebarTab(name); });
      tab.addEventListener('keydown', function (e) {
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(e.key) < 0) return;
        e.preventDefault(); e.stopPropagation();
        var target = e.key === 'Home' ? 'chapters' : e.key === 'End' ? 'sheet' : name === 'chapters' ? 'sheet' : 'chapters';
        selectAbyssSidebarTab(target);
        $('abyss-sb-tab-' + target).focus();
      });
    });
    $('abyss-sb-chapter-search').addEventListener('input', filterAbyssChapters);
    $('abyss-sb-next-unanswered').addEventListener('click', function () {
      var app = getApp();
      if (!app) return;
      if (app.examSession) { app.showToast('请先结束模考，再跳转练习题目'); return; }
      if (typeof app.jumpToNextUnanswered === 'function') app.jumpToNextUnanswered();
    });

    // Keep listeners on the containers so updating a score does not recreate them.
    $('abyss-sb-chapters').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-abyss-ch]');
      if (btn) jumpToChapter(btn.getAttribute('data-abyss-ch'));
    });
    $('abyss-sb-sheet').addEventListener('click', function (e) {
      var cell = e.target.closest('[data-abyss-qidx]');
      var app = getApp();
      if (!cell || !app || app.examSession) return;
      var idx = Number(cell.getAttribute('data-abyss-qidx'));
      if (Number.isInteger(idx) && typeof app.jumpToScopeIndex === 'function') app.jumpToScopeIndex(idx);
    });

    var homeBtn = $('abyss-sb-home-btn');
    if (homeBtn) homeBtn.addEventListener('click', openAbyssHome);
    var allBtn = $('abyss-sb-all-ch');
    if (allBtn) allBtn.addEventListener('click', function () { jumpToChapter('all'); });
    var sheetAll = $('abyss-sb-sheet-all');
    if (sheetAll) {
      sheetAll.addEventListener('click', function () {
        var openBtn = $('open-sheet-view-btn');
        if (openBtn) openBtn.click();
      });
    }

    syncAbyssSidebarTimer();
  }

  function updateAbyssSidebarTimerText() {
    var tEl = $('abyss-sb-timer');
    if (!tEl) return;
    var sec = Math.max(0, Math.floor((Date.now() - abyssSessionStart) / 1000));
    var m = String(Math.floor(sec / 60)).padStart(2, '0');
    var s = String(sec % 60).padStart(2, '0');
    tEl.textContent = m + ':' + s;
  }

  function syncAbyssSidebarTimer() {
    var shouldRun = Boolean(
      !document.hidden &&
      ABYSS_DESKTOP_MQ.matches &&
      document.body &&
      document.body.classList.contains('abyss-sidebar-expanded') &&
      !document.body.classList.contains('is-immersive-mode') &&
      $('abyss-sb-timer')
    );
    if (!shouldRun) {
      if (abyssTimerId != null) {
        clearInterval(abyssTimerId);
        abyssTimerId = null;
      }
      return;
    }
    updateAbyssSidebarTimerText();
    if (abyssTimerId == null) {
      abyssTimerId = setInterval(updateAbyssSidebarTimerText, 1000);
    }
  }

  function syncAbyssChapterMarker(box) {
    if (!box) return;
    var marker = box.querySelector('.abyss-sb-active-marker');
    if (!marker) {
      marker = document.createElement('i'); marker.className = 'abyss-sb-active-marker'; marker.setAttribute('aria-hidden', 'true'); box.appendChild(marker);
    }
    var active = box.querySelector('.abyss-sb-ch.is-active:not([hidden])');
    marker.hidden = !active;
    if (!active) return;
    var update = function () {
      if (!active.isConnected || !marker.isConnected) return;
      marker.style.height = Math.max(8, active.offsetHeight - 16) + 'px';
      marker.style.transform = 'translateY(' + (active.offsetTop + 8) + 'px)';
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(update);
    else update();
  }

  function filterAbyssChapters() {
    var input = $('abyss-sb-chapter-search');
    var box = $('abyss-sb-chapters');
    if (!input || !box) return;
    var query = input.value.trim().toLowerCase();
    var visible = 0;
    box.querySelectorAll('[data-abyss-ch]').forEach(function (button) {
      var name = button.querySelector('.abyss-sb-ch-name');
      var show = !query || String(name && name.textContent || '').toLowerCase().indexOf(query) !== -1;
      button.hidden = !show;
      if (show) visible++;
    });
    var empty = $('abyss-sb-chapter-empty');
    if (empty) empty.hidden = visible > 0;
    syncAbyssChapterMarker(box);
  }

  function refreshAbyssDesktopSidebar(force) {
    if (force !== false) invalidateAbyssData();
    var app = getApp();
    var bank = (app && typeof app.getCurrentBank === 'function') ? app.getCurrentBank() : null;
    var hasBank = Boolean(bank && Array.isArray(bank.questions) && bank.questions.length > 0);
    if (document.body && document.body.classList && document.body.classList.contains('abyss-has-bank') !== hasBank) {
      document.body.classList.toggle('abyss-has-bank', hasBank);
    }
    syncAbyssSidebarToggle();
    if (!hasBank || document.hidden || !ABYSS_DESKTOP_MQ.matches || !document.body.classList.contains('abyss-sidebar-expanded') || document.body.classList.contains('is-immersive-mode')) {
      syncAbyssSidebarTimer();
      return;
    }

    ensureAbyssDesktopSidebar();

    // 章节细线表示答对题数 / 章节总题数，活跃标记独立滑动。
    var chBox = $('abyss-sb-chapters');
    if (chBox) {
      var curChId = String(app.currentChapterId || 'all');
      var chKey = abyssDataRevision + '|' + String(app.currentBankId || '') + '|' + curChId + '|' + bank.questions.length;
      if (chBox._abyssChapterKey !== chKey || chBox.childElementCount === 0) {
        var stats = computeChapterStats(app);
        var html = '';
        stats.forEach(function (st) {
          var active = (curChId === st.id) || (stats.length === 1 && curChId === 'all');
          var lineColor = st.answered >= 3 && st.accuracy >= 80 ? 'var(--success)' : st.answered >= 3 && st.accuracy < 50 ? 'var(--error)' : 'var(--primary)';
          html +=
            '<button type="button" class="abyss-sb-ch' + (active ? ' is-active' : '') + '" data-abyss-ch="' + escHtml(st.id) + '" title="' + escHtml(st.title) + ' · 覆盖率 ' + st.coverage + '% · ' + chapterAccuracyText(st) + '">' +
              '<span class="abyss-sb-mastery-line" aria-hidden="true"><i style="width:' + Math.round(st.mastered / st.total * 100) + '%;background:' + lineColor + '"></i></span>' +
              '<span class="abyss-sb-ch-name">' + escHtml(st.title) + '</span>' +
              '<span class="abyss-sb-ch-cnt">' + st.total + '</span>' +
            '</button>';
        });
        if (chBox._abyssHtml !== html) {
          var marker = chBox.querySelector('.abyss-sb-active-marker');
          if (marker) marker.remove();
          replaceAbyssHtml(chBox, html);
          if (marker) chBox.appendChild(marker);
          filterAbyssChapters();
        }
        chBox._abyssChapterKey = chKey;
      }
    }

    // 微型实时答题卡（围绕当前题展示最多 35 格；同窗口切题走 O(1) 原地切换）
    var sheetBox = $('abyss-sb-sheet');
    if (sheetBox) {
      var list = Array.isArray(app.currentList) ? app.currentList : [];
      var curIdx = typeof app.currentIndex === 'number' ? app.currentIndex : 0;
      var answers = (typeof app.getCurrentBankAnswers === 'function' ? app.getCurrentBankAnswers() : null) || {};
      var winSize = 35;
      var start = Math.max(0, Math.min(Math.max(0, list.length - winSize), Math.floor(curIdx / winSize) * winSize));
      var end = Math.min(list.length, start + winSize);
      var longNumbers = end >= 10000;
      if (sheetBox.classList.contains('has-long-numbers') !== longNumbers) {
        sheetBox.classList.toggle('has-long-numbers', longNumbers);
      }
      var prevWin = sheetBox._abyssWin;
      var inPlaceUpdated = false;
      if (prevWin && prevWin.list === list && prevWin.len === list.length &&
          prevWin.start === start && prevWin.end === end && prevWin.rev === abyssDataRevision) {
        if (prevWin.curIdx === curIdx) {
          inPlaceUpdated = true;
        } else {
          var oldEl = sheetBox.querySelector('.abyss-sb-cell.is-cur');
          var newEl = sheetBox.querySelector('[data-abyss-qidx="' + curIdx + '"]');
          if (newEl) {
            if (oldEl && oldEl !== newEl) {
              var oldIdx = prevWin.curIdx;
              var oldQ = (oldIdx >= 0 && oldIdx < list.length) ? list[oldIdx] : null;
              var oldR = oldQ && answers[oldQ.id];
              oldEl.classList.remove('is-cur', 'is-ok', 'is-bad');
              if (oldR && oldR.answered) oldEl.classList.add(oldR.isCorrect ? 'is-ok' : 'is-bad');
            }
            newEl.classList.remove('is-ok', 'is-bad');
            newEl.classList.add('is-cur');
            prevWin.curIdx = curIdx;
            inPlaceUpdated = true;
          }
        }
      }
      if (!inPlaceUpdated) {
        var cells = '';
        for (var i = start; i < end; i++) {
          var q = list[i];
          var r = q && answers[q.id];
          var cls = 'abyss-sb-cell';
          if (i === curIdx) cls += ' is-cur';
          else if (r && r.answered) cls += (r.isCorrect ? ' is-ok' : ' is-bad');
          cells += '<button type="button" class="' + cls + '" data-abyss-qidx="' + i + '">' + (i + 1) + '</button>';
        }
        replaceAbyssHtml(sheetBox, cells);
        sheetBox._abyssWin = { list: list, len: list.length, start: start, end: end, rev: abyssDataRevision, curIdx: curIdx };
      }
    }
    syncAbyssSidebarTimer();
  }

// [分片→ui_refine.js] Ctrl+K 命令面板与搜题、个人档案（头像/勋章/里程碑）、首页入场动效｜只改分片；改完 npm run build:ui
  /* ---------------- Ctrl+K 全局命令与搜题面板 ---------------- */

  function ensureAbyssCmdk() {
    if ($('abyss-cmdk-overlay') || !document.body) return;
    var ov = document.createElement('div');
    ov.id = 'abyss-cmdk-overlay';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', '全局命令与搜题面板');
    ov.innerHTML =
      '<div class="abyss-cmdk-box">' +
        '<div class="abyss-cmdk-head">' +
          svgIc('i-search') +
          '<input id="abyss-cmdk-input" class="abyss-cmdk-input" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="abyss-cmdk-list" aria-label="搜索题目或命令" placeholder="题号直达 / 多个关键词 / 快捷命令" autocomplete="off">' +
          '<button type="button" class="abyss-cmdk-esc" id="abyss-cmdk-close" aria-label="关闭搜索">关闭</button>' +
        '</div>' +
        '<div class="abyss-cmdk-tools">' +
          '<div class="abyss-cmdk-filters" role="group" aria-label="按学习状态筛选">' +
            [['all','全部'],['unanswered','未答'],['wrong','错题'],['favorite','收藏'],['note','笔记']].map(function (f) {
              return '<button type="button" data-cmdk-filter="' + f[0] + '" aria-pressed="' + (f[0] === 'all') + '">' + f[1] + '</button>';
            }).join('') +
          '</div>' +
          '<select id="abyss-cmdk-chapter" aria-label="限定搜索章节"><option value="all">全部章节</option></select>' +
        '</div>' +
        '<div id="abyss-cmdk-summary" class="abyss-cmdk-summary" role="status" aria-live="polite"></div>' +
        '<div id="abyss-cmdk-list" class="abyss-cmdk-list" role="listbox" aria-label="搜索结果与快捷命令"></div>' +
        '<div class="abyss-cmdk-foot"><span><kbd class="abyss-kbd">↑</kbd><kbd class="abyss-kbd">↓</kbd> 选择 · <kbd class="abyss-kbd">Enter</kbd> 打开 · <kbd class="abyss-kbd">Esc</kbd> 关闭</span><button type="button" id="abyss-cmdk-clear-recent">清空最近访问</button></div>' +
      '</div>';
    document.body.appendChild(ov);

    ov.addEventListener('click', function (e) {
      if (e.target === ov) closeAbyssCmdk();
    });
    var closeBtn = $('abyss-cmdk-close');
    if (closeBtn) closeBtn.addEventListener('click', closeAbyssCmdk);
    ov.querySelectorAll('[data-cmdk-filter]').forEach(function (button) {
      button.addEventListener('click', function () {
        abyssCmdkFilter = button.getAttribute('data-cmdk-filter');
        abyssCmdkIdx = 0; abyssCmdkLimit = 40;
        renderAbyssCmdk($('abyss-cmdk-input').value);
      });
    });
    $('abyss-cmdk-chapter').addEventListener('change', function (e) {
      abyssCmdkChapter = e.target.value;
      abyssCmdkIdx = 0; abyssCmdkLimit = 40;
      renderAbyssCmdk($('abyss-cmdk-input').value);
    });
    $('abyss-cmdk-clear-recent').addEventListener('click', function () {
      var app = getApp();
      if (app) {
        var bridge = typeof window !== 'undefined' ? window.__userStoreBridge : null;
        if (bridge && typeof bridge.remove === 'function') {
          bridge.remove('search_recent:' + app.currentBankId, 'quiz_search_recent_v1_' + app.currentBankId);
        } else {
          try { localStorage.removeItem('quiz_search_recent_v1_' + app.currentBankId); } catch (_) {}
        }
      }
      renderAbyssCmdk($('abyss-cmdk-input').value);
    });
    var listEl = $('abyss-cmdk-list');
    if (listEl) {
      listEl.addEventListener('click', function (e) {
        var moreBtn = e.target && e.target.closest ? e.target.closest('#abyss-cmdk-more') : null;
        if (moreBtn) {
          var top = listEl.scrollTop;
          abyssCmdkLimit += 40;
          var inpEl = $('abyss-cmdk-input');
          renderAbyssCmdk(inpEl ? inpEl.value : '');
          listEl.scrollTop = top;
          return;
        }
        var btn = e.target && e.target.closest ? e.target.closest('[data-cmdk-idx]') : null;
        if (!btn) return;
        var idx = Number(btn.getAttribute('data-cmdk-idx'));
        var picked = abyssCmdkItems[idx];
        if (picked && typeof picked.run === 'function') {
          closeAbyssCmdk({ restoreFocus: false });
          picked.run();
        }
      });
    }
    ov.addEventListener('keydown', function (e) {
      if (e.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAbyssCmdk(); }
      if (e.key !== 'Tab') return;
      var controls = Array.prototype.filter.call(ov.querySelectorAll('input, select, button'), function (el) { return !el.disabled && el.getClientRects().length; });
      var first = controls[0], last = controls[controls.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });

    var inp = $('abyss-cmdk-input');
    if (inp) {
      inp.addEventListener('input', function (e) {
        if (e.isComposing || e.keyCode === 229) return;
        abyssCmdkIdx = 0;
        abyssCmdkLimit = 40;
        if (abyssCmdkTimer) {
          clearTimeout(abyssCmdkTimer);
          abyssCmdkTimer = null;
        }
        var val = inp.value;
        if (!val.trim()) {
          renderAbyssCmdk(val);
          return;
        }
        abyssCmdkTimer = setTimeout(function () {
          abyssCmdkTimer = null;
          if (ov.classList.contains('open')) renderAbyssCmdk(inp.value);
        }, 80);
      });
      inp.addEventListener('compositionend', function () {
        if (abyssCmdkTimer) {
          clearTimeout(abyssCmdkTimer);
          abyssCmdkTimer = null;
        }
        abyssCmdkIdx = 0; abyssCmdkLimit = 40; renderAbyssCmdk(inp.value);
      });
      inp.addEventListener('keydown', function (e) {
        if (e.isComposing) return;
        if (['Escape', 'ArrowDown', 'ArrowUp', 'Enter'].indexOf(e.key) !== -1) e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          closeAbyssCmdk();
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (abyssCmdkItems.length) {
            abyssCmdkIdx = (abyssCmdkIdx + 1) % abyssCmdkItems.length;
            highlightCmdkActive();
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (abyssCmdkItems.length) {
            abyssCmdkIdx = (abyssCmdkIdx - 1 + abyssCmdkItems.length) % abyssCmdkItems.length;
            highlightCmdkActive();
          }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          var picked = abyssCmdkItems[abyssCmdkIdx];
          if (picked && typeof picked.run === 'function') {
            closeAbyssCmdk({ restoreFocus: false });
            picked.run();
          }
        }
      });
    }
    if (!abyssCmdkVisBound) {
      abyssCmdkVisBound = true;
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) return;
        var curOv = $('abyss-cmdk-overlay');
        var curInp = $('abyss-cmdk-input');
        if (!curOv || !curInp || !curOv.classList.contains('open')) return;
        var active = document.activeElement;
        if (!active || active === document.body || !curOv.contains(active)) {
          requestAnimationFrame(function () {
            try {
              if (!document.hidden && curOv.classList.contains('open')) {
                curInp.focus({ preventScroll: true });
              }
            } catch (_) {}
          });
        }
      });
    }
  }

  function highlightCmdkActive() {
    var box = $('abyss-cmdk-list');
    var inp = $('abyss-cmdk-input');
    if (!box) return;
    var activeId = '';
    box.querySelectorAll('.abyss-cmdk-item').forEach(function (el, idx) {
      var isSel = idx === abyssCmdkIdx;
      var itemId = el.id || ('abyss-cmdk-opt-' + idx);
      if (!el.id) el.id = itemId;
      el.setAttribute('role', 'option');
      el.setAttribute('aria-selected', String(isSel));
      el.classList.toggle('is-selected', isSel);
      if (isSel) {
        activeId = itemId;
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest' });
        }
      }
    });
    if (inp) {
      if (activeId) inp.setAttribute('aria-activedescendant', activeId);
      else inp.removeAttribute('aria-activedescendant');
    }
  }

  function buildCmdkDisplaySnippet(qObj, plainStem, noteText, tokens) {
    var cleanStem = String(plainStem || '').replace(/\s+/g, ' ').trim();
    if (!tokens || !tokens.length) return cleanStem.slice(0, 100);
    var lowerStem = cleanStem.toLowerCase();
    var firstPos = -1;
    for (var ti = 0; ti < tokens.length; ti++) {
      var tk = tokens[ti];
      if (!tk) continue;
      var p = lowerStem.indexOf(tk);
      if (p !== -1 && (firstPos === -1 || p < firstPos)) firstPos = p;
    }
    if (firstPos !== -1) {
      if (cleanStem.length <= 100 || firstPos < 60) return cleanStem.slice(0, 100);
      var sStart = Math.max(0, firstPos - 24);
      var sEnd = Math.min(cleanStem.length, sStart + 100);
      return (sStart > 0 ? '…' : '') + cleanStem.slice(sStart, sEnd) + (sEnd < cleanStem.length ? '…' : '');
    }
    // 题干未命中时，按 选项 → 解析 → 笔记 顺序定位命中窗口
    var sources = [
      { prefix: '[选项] ', text: Array.isArray(qObj.options) ? qObj.options.map(function (o) { return String(typeof o === 'string' ? o : (o && (o.text || o.content || o.label) || '')).replace(/<[^>]+>/g, ' '); }).join(' ') : '' },
      { prefix: '[解析] ', text: String(qObj.analysis || '').replace(/<[^>]+>/g, ' ') },
      { prefix: '[笔记] ', text: String(noteText || '') }
    ];
    for (var si = 0; si < sources.length; si++) {
      var srcText = sources[si].text.replace(/\s+/g, ' ').trim();
      if (!srcText) continue;
      var srcLower = srcText.toLowerCase();
      var hitPos = -1;
      for (var tj = 0; tj < tokens.length; tj++) {
        var tok = tokens[tj];
        if (!tok) continue;
        var hp = srcLower.indexOf(tok);
        if (hp !== -1 && (hitPos === -1 || hp < hitPos)) hitPos = hp;
      }
      if (hitPos !== -1) {
        var st = Math.max(0, hitPos - 22);
        var en = Math.min(srcText.length, st + 88);
        return sources[si].prefix + (st > 0 ? '…' : '') + srcText.slice(st, en) + (en < srcText.length ? '…' : '');
      }
    }
    return cleanStem.slice(0, 100);
  }

  function renderAbyssCmdk(rawQuery) {
    var box = $('abyss-cmdk-list');
    if (!box) return;
    var qStr = String(rawQuery || '').trim().toLowerCase();
    var app = getApp();
    var overlay = $('abyss-cmdk-overlay');
    if (overlay) overlay.querySelectorAll('[data-cmdk-filter]').forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-cmdk-filter') === abyssCmdkFilter));
    });

    var cmds = [
      { group: '快捷命令', icon: 'i-home', label: '打开主页备考概览', hint: '主页', keys: 'home 今日 主页 首页 驾驶舱', run: openAbyssHome },
      { group: '快捷命令', icon: 'i-award', label: '发起全真模拟考试', hint: '模考', keys: 'exam 模考 考试 测试', run: function () { closeAbyssHome(); var b = $('quick-exam-btn'); if (b) b.click(); } },
      { group: '快捷命令', icon: 'i-x-circle', label: '查看模考记录与模考错题', hint: '模考错题', keys: 'exam history wrong 模考 记录 错题 回顾', run: function () { closeAbyssHome(); if (app && typeof app.openExamSetup === 'function') app.openExamSetup('history'); } },
      { group: '快捷命令', icon: 'i-book', label: '切换刷题 / 快速背题模式', hint: 'R', keys: 'recite 背题 刷题', run: function () { closeAbyssHome(); var b = $('toggle-recite-btn'); if (b) b.click(); } },
      { group: '快捷命令', icon: 'i-moon', label: '切换主题：日间 / 夜间', hint: '外观', keys: 'theme 主题 日间 夜间 dark light', run: function () { if (app && typeof app.toggleTheme === 'function') app.toggleTheme(); } },
      { group: '快捷命令', icon: 'i-flame', label: '查看学习统计与打卡趋势', hint: '统计', keys: 'stats 统计 打卡 热力图 考期', run: openAbyssStats },
      { group: '快捷命令', icon: 'i-book-open', label: '打开英语生词本', hint: '词汇', keys: 'vocab 生词 英语 单词', run: function () { closeAbyssHome(); var b = $('filter-vocab-btn'); if (b) b.click(); } },
      { group: '快捷命令', icon: 'i-layers', label: '切换题库与章节目录', hint: '题库', keys: 'bank 题库 章节 目录', run: function () { closeAbyssHome(); var b = $('bank-selector-btn'); if (b) b.click(); } },
      { group: '快捷命令', icon: 'i-settings', label: '打开设置中心', hint: '设置', keys: 'settings 设置 字体 语速 ai 备份', run: function () { closeAbyssHome(); var b = $('settings-btn'); if (b) b.click(); } }
    ];

    var matchedCmds = !qStr ? cmds : cmds.filter(function (c) {
      return (c.label + ' ' + c.hint + ' ' + c.keys).toLowerCase().indexOf(qStr) !== -1;
    });
    if (abyssCmdkFilter !== 'all' || abyssCmdkChapter !== 'all') matchedCmds = [];

    var matchedQs = [];
    var matchCount = 0;
    var showingRecent = !qStr && abyssCmdkFilter === 'all' && abyssCmdkChapter === 'all';
    if (app && typeof app.getCurrentBank === 'function') {
      var bank = app.getCurrentBank();
      var qs = (bank && Array.isArray(bank.questions)) ? bank.questions : [];
      var answers = app.getCurrentBankAnswers() || {};
      var favorites = typeof app.getCurrentBankFavorites === 'function' ? app.getCurrentBankFavorites() : {};
      var recent = [];
      try {
        var bridgeRecent = typeof window !== 'undefined' ? window.__userStoreBridge : null;
        if (bridgeRecent && typeof bridgeRecent.read === 'function') {
          recent = bridgeRecent.read('search_recent:' + app.currentBankId, 'quiz_search_recent_v1_' + app.currentBankId, []);
        } else {
          recent = JSON.parse(localStorage.getItem('quiz_search_recent_v1_' + app.currentBankId) || '[]');
        }
      } catch (_) {}
      if (!Array.isArray(recent)) recent = [];
      recent = recent.filter(function (id) { return typeof id === 'string'; }).slice(0, 6);
      var getPlainStem = function (item, indexEntry) {
        if (indexEntry && typeof indexEntry.stem === 'string') return indexEntry.stem;
        if (item._cmdkPlainStem !== undefined) return item._cmdkPlainStem;
        var s = String(item.title || item.question || '').replace(/<[^>]+>/g, '');
        item._cmdkPlainStem = s;
        return s;
      };
      var pushCmdkQuestion = function (item, idxNum, plainStem, noteText, answered, record, favorite, isDirect, queryTokens) {
        var status = (!answered ? '未答' : record.isCorrect ? '已答对' : '已答错') + (favorite ? ' · 收藏' : '') + (noteText.trim() ? ' · 笔记' : '');
        var displaySnippet = isDirect ? String(plainStem || '').slice(0, 100) : buildCmdkDisplaySnippet(item, plainStem, noteText, queryTokens);
        matchedQs.push({
          group: showingRecent ? '最近访问' : isDirect ? '题号直达' : '匹配题目',
          icon: 'i-file',
          label: '#' + idxNum + ' ' + displaySnippet,
          hint: status,
          questionId: String(item.id),
          direct: isDirect,
          run: function () {
            closeAbyssHome();
            if (!isDirect && queryTokens && queryTokens.length) {
              app._pendingSearchHighlight = { qid: String(item.id), tokens: queryTokens.slice() };
            }
            if (typeof app.jumpToQuestionById === 'function') app.jumpToQuestionById(item.id);
            var current = typeof app.getCurrentQuestion === 'function' ? app.getCurrentQuestion() : null;
            if (current && String(current.id) === String(item.id)) {
              var next = [String(item.id)].concat(recent.filter(function (id) { return id !== String(item.id); })).slice(0, 6);
              var bridgeSave = typeof window !== 'undefined' ? window.__userStoreBridge : null;
              if (bridgeSave && typeof bridgeSave.write === 'function') {
                bridgeSave.write('search_recent:' + app.currentBankId, next, 'quiz_search_recent_v1_' + app.currentBankId);
              } else {
                try { localStorage.setItem('quiz_search_recent_v1_' + app.currentBankId, JSON.stringify(next)); } catch (_) {}
              }
            }
          }
        });
      };
      var tokens = qStr.split(/\s+/).filter(Boolean);
      if (showingRecent) {
        if (recent.length > 0) {
          var recentSet = new Set(recent);
          var hasPosMap = app._searchIndexBankId === String(bank.id) && app._searchIndexMap instanceof Map;
          var visitedIdx = [];
          if (hasPosMap) {
            for (var ri = 0; ri < recent.length; ri++) {
              var pos = app._searchIndexMap.get(recent[ri]);
              if (typeof pos === 'number' && pos >= 0 && pos < qs.length) visitedIdx.push(pos);
            }
          } else {
            for (var si = 0; si < qs.length; si++) {
              var qItem = qs[si];
              if (!qItem || !recentSet.has(String(qItem.id))) continue;
              visitedIdx.push(si);
              if (visitedIdx.length >= recentSet.size) break;
            }
          }
          for (var vi = 0; vi < visitedIdx.length; vi++) {
            var qIdx = visitedIdx[vi];
            var rItem = qs[qIdx];
            if (!rItem) continue;
            var rRec = answers[rItem.id];
            var rAnswered = !!(rRec && rRec.answered);
            var rFav = favorites[rItem.id] === true;
            var rNote = typeof app.getQuestionNote === 'function' ? app.getQuestionNote(rItem.id) : null;
            var rNoteText = String(rNote && rNote.text || '');
            matchCount++;
            pushCmdkQuestion(rItem, qIdx + 1, getPlainStem(rItem, null), rNoteText, rAnswered, rRec, rFav, false, tokens);
          }
          matchedQs.sort(function (a, b) { return recent.indexOf(a.questionId) - recent.indexOf(b.questionId); });
        }
      } else {
        var searchIndex = qStr && typeof app.getBankSearchIndex === 'function' ? app.getBankSearchIndex() : null;
        var numMatch = /^\d+$/.test(qStr) ? Number(qStr) : 0;
        var canReadWrong = typeof app.getQuestionWrongCount === 'function';
        var canReadNote = typeof app.getQuestionNote === 'function';
        for (var i = 0; i < qs.length; i++) {
          var item = qs[i];
          if (abyssCmdkChapter !== 'all' && String(item.chapterId) !== abyssCmdkChapter) continue;
          var record = answers[item.id];
          // Search describes stored learning status; retry mode only hides answers
          // on the practice card and must not relabel completed questions as new.
          var answered = !!(record && record.answered);
          if (abyssCmdkFilter === 'unanswered' && answered) continue;
          if (abyssCmdkFilter === 'favorite' && favorites[item.id] !== true) continue;
          var wrongChecked = false;
          if (abyssCmdkFilter === 'wrong') {
            var isWrong = (answered && !record.isCorrect) || (canReadWrong && app.getQuestionWrongCount(item.id) > 0);
            wrongChecked = true;
            if (!isWrong) continue;
          }
          var noteLoaded = false;
          var noteText = '';
          if (abyssCmdkFilter === 'note') {
            var nObj = canReadNote ? app.getQuestionNote(item.id) : null;
            noteText = String(nObj && nObj.text || '');
            noteLoaded = true;
            if (!noteText.trim()) continue;
          }
          var direct = numMatch === i + 1;
          var idxEntry = searchIndex && searchIndex[i];
          var matched = direct;
          if (!matched) {
            var baseText = idxEntry ? idxEntry.text : getPlainStem(item, null).toLowerCase();
            var baseHit = true;
            for (var ti = 0; ti < tokens.length; ti++) {
              if (baseText.indexOf(tokens[ti]) === -1) { baseHit = false; break; }
            }
            if (baseHit) {
              matched = true;
            } else if (canReadNote) {
              if (!noteLoaded) {
                var nObj2 = app.getQuestionNote(item.id);
                noteText = String(nObj2 && nObj2.text || '');
                noteLoaded = true;
              }
              if (noteText) {
                var combined = baseText + ' ' + noteText.toLowerCase();
                matched = tokens.every(function (token) { return combined.indexOf(token) !== -1; });
              }
            }
          }
          if (!matched) continue;
          matchCount++;
          if (matchedQs.length >= abyssCmdkLimit && !direct) continue;
          if (!noteLoaded && canReadNote) {
            var nObj3 = app.getQuestionNote(item.id);
            noteText = String(nObj3 && nObj3.text || '');
          }
          var favorite = favorites[item.id] === true;
          pushCmdkQuestion(item, i + 1, getPlainStem(item, idxEntry), noteText, answered, record, favorite, direct, tokens);
        }
        matchedQs.sort(function (a, b) { return Number(b.direct) - Number(a.direct); });
      }
    }

    var summary = $('abyss-cmdk-summary');
    if (summary) summary.textContent = showingRecent ? '最近访问 ' + matchedQs.length + ' 题 · 输入关键词可搜索题干、选项、解析和笔记' : '找到 ' + matchCount + ' 题 · 已显示 ' + matchedQs.length + ' 题';
    var clearRecent = $('abyss-cmdk-clear-recent');
    if (clearRecent) clearRecent.hidden = !showingRecent || !matchedQs.length;

    abyssCmdkItems = matchedQs.concat(matchedCmds);
    abyssCmdkIdx = Math.min(abyssCmdkIdx, Math.max(0, abyssCmdkItems.length - 1));
    if (!abyssCmdkItems.length) {
      box.innerHTML = '<div class="abyss-cmdk-empty">' + svgIc('i-search') + '没有匹配结果，试试其他关键词，或切换为全部章节与全部状态</div>';
      var emptyInp = $('abyss-cmdk-input');
      if (emptyInp) emptyInp.removeAttribute('aria-activedescendant');
      return;
    }

    var html = '';
    var lastGroup = '';
    abyssCmdkItems.forEach(function (it, idx) {
      if (it.group !== lastGroup) {
        lastGroup = it.group;
        html += '<div class="abyss-cmdk-group" role="presentation">' + escHtml(it.group) + '</div>';
      }
      html +=
        '<button type="button" id="abyss-cmdk-opt-' + idx + '" role="option" aria-selected="' + String(idx === abyssCmdkIdx) + '" class="abyss-cmdk-item' + (idx === abyssCmdkIdx ? ' is-selected' : '') + '" data-cmdk-idx="' + idx + '">' +
          svgIc(it.icon) +
          '<span class="abyss-cmdk-item-main">' + (app?.highlightSnippetText ? app.highlightSnippetText(it.label, tokens) : escHtml(it.label)) + '</span>' +
          '<span class="abyss-cmdk-item-hint">' + escHtml(it.hint) + '</span>' +
        '</button>';
    });
    if (matchCount > matchedQs.length) html += '<button type="button" class="abyss-cmdk-more" id="abyss-cmdk-more">再显示 40 题（还有 ' + (matchCount - matchedQs.length) + ' 题）</button>';
    box.innerHTML = html;
    highlightCmdkActive();
  }

  function openAbyssCmdk() {
    var app = getApp();
    if (window.__ACTIVATION_GATE_ACTIVE) return;
    var actScr = document.getElementById('activation-screen');
    if (actScr && actScr.style.display !== 'none' && actScr.offsetParent !== null) return;
    var noticeScr = document.getElementById('app-notice-screen');
    if (noticeScr && noticeScr.classList.contains('notice-visible')) return;
    var onboardScr = document.getElementById('onboarding-screen');
    if (onboardScr && onboardScr.classList.contains('onboarding-visible')) return;
    if (app && typeof app.isAnyModalOrDrawerOpen === 'function' && app.isAnyModalOrDrawerOpen({ ignoreHome: true })) return;
    if (app && app.examSession) { app.showToast('请先结束模考，再使用全库搜索'); return; }
    if (app && typeof app.clearAutoAdvanceTimers === 'function') app.clearAutoAdvanceTimers();
    abyssCmdkReturnFocus = document.activeElement;
    abyssCmdkFilter = 'all'; abyssCmdkChapter = 'all'; abyssCmdkLimit = 40;
    ensureAbyssCmdk();
    var chapterSelect = $('abyss-cmdk-chapter');
    var bank = app && app.getCurrentBank();
    if (chapterSelect) chapterSelect.innerHTML = '<option value="all">全部章节</option>' + ((bank && bank.chapters) || []).map(function (chapter) { return '<option value="' + escHtml(chapter.id) + '">' + escHtml(chapter.title || chapter.name || '未命名章节') + '</option>'; }).join('');
    var ov = $('abyss-cmdk-overlay');
    var inp = $('abyss-cmdk-input');
    if (!ov) return;
    ov.classList.add('open');
    abyssCmdkIdx = 0;
    if (inp) {
      inp.setAttribute('aria-expanded', 'true');
      inp.value = '';
      renderAbyssCmdk('');
      setTimeout(function () { try { if (ov.classList.contains('open')) inp.focus(); } catch (_) {} }, 30);
    }
  }

  function closeAbyssCmdk(opts) {
    if (abyssCmdkTimer) {
      clearTimeout(abyssCmdkTimer);
      abyssCmdkTimer = null;
    }
    var restoreFocus = !(opts && opts.restoreFocus === false);
    var ov = $('abyss-cmdk-overlay');
    if (ov) ov.classList.remove('open');
    var inp = $('abyss-cmdk-input');
    if (inp) {
      inp.setAttribute('aria-expanded', 'false');
      inp.removeAttribute('aria-activedescendant');
    }
    if (window.OverlayStack && typeof window.OverlayStack.markClosed === 'function') {
      window.OverlayStack.markClosed('abyss-cmdk-overlay', { restoreFocus: false });
    }
    if (restoreFocus && abyssCmdkReturnFocus && abyssCmdkReturnFocus.isConnected && typeof abyssCmdkReturnFocus.focus === 'function') {
      abyssCmdkReturnFocus.focus({ preventScroll: true });
    }
    abyssCmdkReturnFocus = null;
  }

  /* ---------------- 「深海航标」四大主场景大厅 (#abyss-home-view) ---------------- */

  var abyssProfileCache = null;

  function loadAbyssProfile() {
    if (abyssProfileCache) return abyssProfileCache;
    var def = { nickname: '航行者' };
    try {
      var raw = localStorage.getItem(ABYSS_PROFILE_KEY);
      if (!raw) {
        abyssProfileCache = def;
        return def;
      }
      var parsed = JSON.parse(raw);
      abyssProfileCache = {
        nickname: String((parsed && parsed.nickname) || def.nickname).trim().slice(0, 14) || def.nickname
      };
      return abyssProfileCache;
    } catch (_) {
      abyssProfileCache = def;
      return def;
    }
  }

  /** 按当前题库统计单遍扫描核心数字，避免重复全库遍历。 */
  function getAbyssBankSummary(app, bank) {
    var answers = (app && bank && typeof app.getCurrentBankAnswers === 'function') ? (app.getCurrentBankAnswers() || {}) : {};
    var wrongMap = (app && bank && typeof app.getCurrentBankWrongCounts === 'function') ? (app.getCurrentBankWrongCounts() || {}) : {};
    var favMap = (app && bank && typeof app.getCurrentBankFavorites === 'function') ? (app.getCurrentBankFavorites() || {}) : {};
    var notesMap = (app && bank && app.userNotesMap && app.userNotesMap[bank.id]) ? app.userNotesMap[bank.id] : {};
    var totalQ = bank && Array.isArray(bank.questions) ? bank.questions.length : 0;
    var answeredCnt = 0, correctCnt = 0, wrongBucketAll = 0, wrong1 = 0, wrong2 = 0, wrong3p = 0, favCnt = 0, noteCnt = 0;

    if (bank && Array.isArray(bank.questions)) {
      for (var i = 0; i < bank.questions.length; i++) {
        var q = bank.questions[i];
        var qid = q.id;
        var r = answers[qid];
        if (r && r.answered) {
          answeredCnt++;
          if (r.isCorrect) correctCnt++;
        }
        var wc = Number(wrongMap[qid] || 0) || (r && r.answered && !r.isCorrect ? 1 : 0);
        if (wc > 0) {
          wrongBucketAll++;
          if (wc === 1) wrong1++;
          else if (wc === 2) wrong2++;
          else wrong3p++;
        }
        if (favMap[qid] === true) favCnt++;
        var note = notesMap[qid];
        var noteTxt = note && typeof note === 'object' ? String(note.text || '') : String(note || '');
        if (noteTxt.trim()) noteCnt++;
      }
    }
    return {
      totalQ: totalQ,
      answeredCnt: answeredCnt,
      correctCnt: correctCnt,
      accPct: answeredCnt > 0 ? Math.round((correctCnt / answeredCnt) * 100) : 0,
      wrongTotal: wrongBucketAll,
      wrong1: wrong1,
      wrong2: wrong2,
      wrong3p: wrong3p,
      favCnt: favCnt,
      noteCnt: noteCnt
    };
  }

  var abyssHomeEntryPlayed = false;
  var abyssHomeEntryFrame = 0;

  function stopAbyssHomeEntryMotion(view) {
    if (abyssHomeEntryFrame) cancelAnimationFrame(abyssHomeEntryFrame);
    abyssHomeEntryFrame = 0;
    view.querySelector('.abyss-hero')?.classList.remove('is-arriving');
    view.classList.remove('is-entering');
  }

  function runAbyssHomeEntryMotion(view) {
    abyssHomeEntryPlayed = true;
    var host = $('abyss-home-content');
    var hero = host && host.querySelector('.abyss-hero');
    if (!hero) return;
    view.classList.add('is-entering');
    hero.classList.add('is-arriving');
    if (!view.contains(document.activeElement)) {
      view.querySelector('.abyss-tab.is-active')?.focus({ preventScroll: true });
    }
    syncAbyssHomeTickers(true);
    observeAbyssReveals(host);
    abyssHomeEntryFrame = requestAnimationFrame(function () {
      abyssHomeEntryFrame = 0;
      if (!view.classList.contains('is-entering')) return;
      syncAllLiquidTravelPills(false);
      syncAllUniversalSegSliders(false);
      // 保留动画类直至主卡实际落定；切换页签或重绘后不再触碰新页面。
      var rise = hero.isConnected && hero.getAnimations?.().find(function (a) { return a.animationName === 'mm-home-rise'; });
      function finish() {
        if (view.classList.contains('is-entering')) stopAbyssHomeEntryMotion(view);
      }
      if (rise?.finished) rise.finished.then(finish, finish);
      else stopAbyssHomeEntryMotion(view);
    });
  }

// [分片→ui_refine.js] 大厅页签栏、「今日」视图、题库入口卡片｜只改分片；改完 npm run build:ui
  /** 同步大厅顶栏、导航激活态及「返回刷题」可见性。 */
  function syncAbyssTabBar(app, hasBank, deferSliders) {
    var view = $('abyss-home-view');
    if (!view) return;
    view.querySelectorAll('[data-abyss-tab]').forEach(function (btn) {
      var tab = btn.getAttribute('data-abyss-tab');
      var isCur = tab === abyssActiveTab;
      btn.classList.toggle('is-active', isCur);
      btn.setAttribute('aria-selected', String(isCur));
      btn.tabIndex = isCur ? 0 : -1;
    });
    var resumeBtn = $('abyss-shell-resume-btn');
    if (resumeBtn) {
      resumeBtn.style.display = hasBank ? '' : 'none';
    }
    var brandEl = $('abyss-shell-brand-text');
    if (brandEl) {
      var titleStr = (typeof document !== 'undefined' && document.title) ? String(document.title).trim() : '';
      brandEl.textContent = titleStr || window.__APP_NAME || '刷题壳';
      brandEl.parentElement.title = brandEl.textContent;
    }
    if (app && typeof app.updateThemeButton === 'function') app.updateThemeButton();
    if (deferSliders) return;
    if (typeof syncAllLiquidTravelPills === 'function') {
      requestAnimationFrame(function () { syncAllLiquidTravelPills(true); });
    }
    if (typeof syncAllUniversalSegSliders === 'function') {
      requestAnimationFrame(function () { syncAllUniversalSegSliders(true); });
    }
  }

  function ensureAbyssHomeView() {
    if ($('abyss-home-view') || !document.body) return;
    var wrap = document.createElement('section');
    wrap.id = 'abyss-home-view';
    wrap.setAttribute('aria-label', '备考中心大厅');
    wrap.innerHTML =
      '<header class="abyss-shell-header">' +
        '<div class="abyss-shell-header-inner">' +
          '<div class="abyss-shell-brand" id="abyss-shell-brand"><span id="abyss-shell-brand-text">备考概览</span></div>' +
          '<nav class="abyss-tabbar" role="tablist" aria-label="大厅主导航">' +
            '<span class="lg-travel-pill" aria-hidden="true"></span>' +
            '<span class="abyss-seg-slider" aria-hidden="true"></span>' +
            '<button type="button" role="tab" aria-selected="true" class="abyss-tab is-active" data-abyss-tab="today">' +
              '<span class="abyss-tab-ic">' + svgIc('i-home') + '</span>' +
              '<span>主页</span>' +
            '</button>' +
            '<button type="button" role="tab" aria-selected="false" class="abyss-tab" data-abyss-tab="lobby">' +
              '<span class="abyss-tab-ic">' + svgIc('i-layers') + '</span>' +
              '<span>题库</span>' +
            '</button>' +
            '<button type="button" role="tab" aria-selected="false" class="abyss-tab" data-abyss-tab="data">' +
              '<span class="abyss-tab-ic">' + svgIc('i-grid') + '</span>' +
              '<span>数据</span>' +
            '</button>' +
          '</nav>' +
          '<div class="abyss-shell-actions">' +
            '<button type="button" class="abyss-back-practice-btn" id="abyss-shell-resume-btn" style="display:none;"><span>返回刷题</span>' + svgIc('i-arrow-right') + '</button>' +
            '<button type="button" class="abyss-back-practice-btn" data-open-account aria-controls="lan-sync-modal" title="账号登录与同步" aria-label="账号登录与同步">' + svgIc('i-user') + '<span>账号登录</span></button>' +
            '<button type="button" class="abyss-home-icon-btn" id="abyss-home-theme-btn" title="切换日间/夜间主题" aria-label="切换外观主题">' + svgIc('i-moon') + '</button>' +
            '<button type="button" class="abyss-back-practice-btn" id="abyss-mine-settings" aria-controls="settings-drawer-overlay" aria-expanded="false" aria-label="设置">' + svgIc('i-settings') + '<span>设置</span></button>' +
          '</div>' +
        '</div>' +
      '</header>' +
      '<div class="abyss-home-scroll">' +
        '<div class="abyss-home-inner" id="abyss-home-content" role="tabpanel" tabindex="0"></div>' +
      '</div>';
    document.body.appendChild(wrap);

    var tabs = Array.from(wrap.querySelectorAll('[data-abyss-tab]'));
    tabs.forEach(function (tab, index) {
      tab.id = 'abyss-tab-' + tab.dataset.abyssTab;
      tab.setAttribute('aria-controls', 'abyss-home-content');
      tab.addEventListener('click', function () {
        var nextTab = tab.getAttribute('data-abyss-tab') || 'today';
        switchAbyssTab(nextTab);
      });
      tab.addEventListener('keydown', function (e) {
        var next = index;
        if (e.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
        else if (e.key === 'ArrowRight') next = (index + 1) % tabs.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = tabs.length - 1;
        else return;
        e.preventDefault();
        e.stopPropagation();
        switchAbyssTab(tabs[next].dataset.abyssTab);
        tabs[next].focus({ preventScroll: true });
      });
    });

    var themeBtn = $('abyss-home-theme-btn');
    if (themeBtn) {
      themeBtn.addEventListener('click', function (event) {
        var app = getApp();
        if (app && typeof app.toggleTheme === 'function') app.toggleTheme(event);
      });
    }
    var resumeBtn = $('abyss-shell-resume-btn');
    if (resumeBtn) resumeBtn.addEventListener('click', function () {
      if (abyssActiveTab === 'today' && $('abyss-resume-study')) runAbyssViewTransition('practice', closeAbyssHome);
      else closeAbyssHome();
    });
    var settings = $('abyss-mine-settings');
    settings.addEventListener('click', function () {
      var app = getApp();
      if (!app || !app.openSettingsDrawer) return;
      app.openSettingsDrawer();
      settings.setAttribute('aria-expanded', 'true');
    });

    if (typeof lgResizeObserver !== 'undefined' && lgResizeObserver) {
      var newTabbar = wrap.querySelector('.abyss-tabbar');
      if (newTabbar) lgResizeObserver.observe(newTabbar);
    }
    if (typeof mmSegResizeObserver !== 'undefined' && mmSegResizeObserver) {
      var segTabbar = wrap.querySelector('.abyss-tabbar');
      if (segTabbar) mmSegResizeObserver.observe(segTabbar);
    }
  }

  /** 保留主页，将原复习与题库入口统一到题库选择大厅。 */
  function resolveAbyssTab(tabName) {
    if (tabName === 'mine' || tabName === 'data') return 'data';
    if (tabName === 'review' || tabName === 'bank' || tabName === 'lobby') return 'lobby';
    return 'today';
  }

  function switchAbyssTab(tabName) {
    var tab = resolveAbyssTab(tabName);
    var fromContent = tab !== abyssActiveTab && $('abyss-home-content')?.contains(document.activeElement);
    var changed = tab !== abyssActiveTab;
    if (changed && $('abyss-home-view')) stopAbyssHomeEntryMotion($('abyss-home-view'));
    abyssActiveTab = tab;
    renderAbyssHome();
    var host = $('abyss-home-content');
    if (changed && host && !isMicroMotionReduced()) {
      host.classList.remove('mm-tab-fade');
      requestAnimationFrame(function () {
        if (host.isConnected) host.classList.add('mm-tab-fade');
      });
    }
    if (fromContent) $('abyss-home-content').focus({ preventScroll: true });
  }

  /** 生成大厅通用子页面标题区（无冗余按钮，操作已收归顶栏）。 */
  function buildSubTabTopbar(title, subtitle) {
    return (
      '<div class="abyss-sub-topbar">' +
        '<div class="abyss-sub-title"><h2>' + escHtml(title) + '</h2>' +
          (subtitle ? '<p>' + escHtml(subtitle) + '</p>' : '') + '</div>' +
      '</div>'
    );
  }

  function practiceScope(bank, state) {
    if (!state) return '全库练习';
    if (state.filterMode === 'playlist') return $('scope-title')?.textContent || '题单';
    var ch = (bank.chapters || []).find(c => String(c.id) === String(state.chapterId ?? state.currentChapterId));
    var section = ch && (ch.sections || []).find(sec => String(sec.id) === String(state.sectionId ?? state.currentSectionId));
    var filter = state.filterMode === 'wrong' ? '错题' : state.filterMode === 'favorite' ? '收藏' : '';
    return [ch?.title || ch?.name, section?.title || section?.name, filter].filter(Boolean).join(' · ') || '全库练习';
  }

  function bankAccessButtons(primary) {
    return '<div class="abyss-bank-import-row">' +
      '<button type="button" class="abyss-import-pill' + (primary ? ' is-primary' : '') + '" id="abyss-bank-import-local">' + svgIc('i-upload') + '导入题库</button>' +
      '<button type="button" class="abyss-import-pill" id="abyss-bank-import-cloud">' + svgIc('i-download') + '在线题库下载</button></div>';
  }

  function bindBankAccess() {
    $('abyss-bank-import-local').onclick = function () { $('settings-act-import-bank')?.click(); };
    $('abyss-bank-import-cloud').onclick = function () { $('settings-act-cloud-bank')?.click(); };
  }

  function renderBankStart(host, app, bank) {
    if (host && host.classList) host.classList.add('is-abyss-empty-surface');
    if (window.__BANK_LIST_FAILED) {
      host.innerHTML = buildSubTabTopbar('题库列表读取失败', '请重试加载本机题库。') +
        '<button class="abyss-gold-btn" id="abyss-retry" type="button">重试加载</button>';
      $('abyss-retry').onclick = function () { location.reload(); };
      return;
    }
    var failed = bank && bank._lazyStub;
    var title = failed ? '题库读取失败' : bank ? '当前题库暂无题目' : '导入第一套题库';
    host.innerHTML = buildSubTabTopbar(title,
      bank ? bank.name + ' · ' + app.getBankQuestionCount(bank) + ' 题' : '导入题库包，或从本机文档逐题校对。') +
      (failed ? '<div class="study-load-actions"><button class="abyss-gold-btn" id="abyss-retry" data-bank-retry="' + escHtml(bank.id) + '" type="button">重试加载</button>' +
        '<span id="abyss-retry-status" role="status"></span></div>' : '') +
      (app?.banks?.length ? '<button type="button" class="abyss-text-link" id="abyss-choose">去题库大厅 ›</button>' : '') +
      bankAccessButtons(!failed);
    bindBankAccess();
    if ($('abyss-choose')) $('abyss-choose').onclick = function () { switchAbyssTab('lobby'); };
    if (failed) {
      $('abyss-retry').onclick = function () { enterBank(app, bank.id, this); };
      syncBankEntry();
    }
  }

  // 分别裁剪左右半圆，只旋转弧线，避免逐帧修改描边长度。
  function dailyRingSvg(host, goal, percent, entering) {
    var key = String(goal?.bankId) + '/' + String(goal?.date);
    var old = host.querySelector('.abyss-daily-ring svg');
    var start = !entering && old?.dataset.goal === key ? Number(old.dataset.percent) : 0;
    var moving = start !== percent && !isMicroMotionReduced();
    function half(left) {
      var id = left ? 'daily-ring-left' : 'daily-ring-right';
      var angle = function (value) {
        return Math.max(-180, Math.min(0, value * 3.6 - (left ? 360 : 180)));
      };
      var from = angle(start), to = angle(percent);
      var second = left === (percent > start);
      var split = (start < 50 && percent > 50) || (start > 50 && percent < 50);
      var duration = split ? 140 * Math.abs(to - from) / (3.6 * Math.abs(percent - start)) : 140;
      var animate = moving && from !== to;
      return '<clipPath id="' + id + '"><rect x="' + (left ? 0 : 50) + '" width="50" height="100"/></clipPath>' +
        '<g clip-path="url(#' + id + ')"><path class="daily-arc' + (animate ? ' is-moving' : '') +
        '" d="' + (left ? 'M50 95 A45 45 0 0 1 50 5' : 'M50 5 A45 45 0 0 1 50 95') +
        '" style="transform:rotate(' + to + 'deg);--arc-from:' + from + 'deg;animation-duration:' +
        duration + 'ms;animation-delay:' + ((entering ? 120 : 0) + (split && second ? 140 - duration : 0)) + 'ms"/></g>';
    }
    return '<svg viewBox="0 0 100 100" aria-hidden="true" data-goal="' + escHtml(key) +
      '" data-percent="' + percent + '"><defs>' +
      '<linearGradient id="daily-light" x1="0" y1="0" x2="1" y2="1"><stop class="daily-stop-core"/><stop offset="1" class="daily-stop-color"/></linearGradient>' +
      '<radialGradient id="daily-bloom"><stop class="daily-stop-white" stop-opacity=".85"/><stop offset="1" class="daily-stop-color" stop-opacity="0"/></radialGradient></defs>' +
      '<circle cx="50" cy="50" r="45"/>' + half(false) + half(true) +
      '<g class="daily-light-tip' + (moving ? ' is-moving' : '') + '" style="opacity:' + (percent > 0 ? 1 : 0) +
      ';transform:rotate(' + percent * 3.6 + 'deg);--tip-from:' + start * 3.6 + 'deg;animation-duration:140ms;animation-delay:' + (entering ? 120 : 0) + 'ms">' +
      '<circle class="daily-tip-bloom" cx="50" cy="5" r="8"/><circle class="daily-tip-core" cx="50" cy="5" r="1.7"/></g></svg>';
  }

  function renderAbyssTodayTab(host, app, bank, bankName, stats, entering, deferHeatGrid, deferBento) {
    if (window.__BANK_LIST_FAILED || !stats.totalQ || bank?._lazyStub) {
      renderBankStart(host, app, bank);
      return;
    }
    var now = new Date();
    var weeks = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    var dateText = (now.getMonth() + 1) + '月' + now.getDate() + '日 ' + weeks[now.getDay()];
    // 主卡只展示考期，记忆度和规划曲线留到学习统计页计算。
    var examDate = app.getBankExamDate(bank.id);
    var hasExamDate = window.FSRSEngine?.parseExamDate?.(examDate) > 0;
    var streak = (app && typeof app.calcStreak === 'function') ? Number(app.calcStreak() || 0) : 0;
    var currentQ = app.getCurrentQuestion();
    var display = app.getBankDisplayName(bank);
    var draft = app.getExamDraft(bank.id, true);
    if (draft) {
      var validIds = new Set(bank.questions.map(q => String(q.id)));
      if (String(draft.bankId ?? bank.id) !== String(bank.id) ||
          !draft.questionIds.every(id => validIds.has(String(id)))) draft = null;
    }
    var started = stats.answeredCnt > 0 || app.currentIndex > 0 ||
      (app.currentChapterId !== 'all' || app.filterMode !== 'all');
    var action = !currentQ ? '选择练习范围' : started ? '继续练习 · 第 ' + (app.currentIndex + 1) + ' 题' : '开始第一题';
    var position = !currentQ ? '当前范围暂无题目' : started ? '已答 ' + stats.answeredCnt + ' / ' + stats.totalQ + ' 题' :
        '共 ' + app.currentList.length + ' 题';
    var scope = practiceScope(bank, app);
    var examHist = app.getExamHistory() || [];
    var lastExam = examHist[examHist.length - 1];
    var todayKey = app.getTodayKey();
    var expired = hasExamDate && examDate < todayKey;
    var examText = !hasExamDate ? '尚未设置考期' : expired ?
      (lastExam ? '最近模考 ' + Number(lastExam.score) + ' 分 · ' : '') + '考期已过' :
      examDate === todayKey ? '今天考试' :
      '距考试 ' + Math.round((Date.parse(examDate) - Date.parse(todayKey)) / 86400000) + ' 天';

    var bankCount = (app && Array.isArray(app.banks)) ? app.banks.length : 0;
    var bestExam = examHist.reduce(function (m, r) { return Math.max(m, Number(r && r.score || 0)); }, 0);
    var guardSt = (app && typeof app.evaluateBackupGuardStatus === 'function') ? app.evaluateBackupGuardStatus() : null;
    var iosGuardStripHtml = (guardSt && guardSt.isIos && guardSt.level !== 'safe')
      ? ('<div class="abyss-ios-guard-strip is-' + escHtml(guardSt.level) + '">' +
          '<div class="abyss-ios-guard-txt"><strong>' + escHtml(guardSt.title) + '</strong><span>' + escHtml(guardSt.desc) + '</span></div>' +
          '<div class="abyss-ios-guard-btns">' +
            '<button type="button" id="abyss-today-guard-qsbak">备份 .qsbak</button>' +
            '<button type="button" id="abyss-today-guard-webdav">WebDAV</button>' +
          '</div>' +
        '</div>')
      : '';

    var goal = { bankId: 'global', date: todayKey };
    var done = Number(app.dailyStatsMap?.[todayKey]?.a) || 0;
    var total = Number(app.dailyGoal) || 0;
    var percent = total ? Math.min(100, done * 100 / total) : 0;
    var hour = now.getHours();
    var hello = abyssTimeGreeting(hour);
    host.innerHTML =
      '<div class="abyss-home-topbar study-today-head"><h2>' + hello + '，' + escHtml(loadAbyssProfile().nickname || '航行者') + '</h2><span>· ' + escHtml(dateText) + '</span></div>' +
      '<div class="abyss-top-grid study-today-primary">' +
        '<section class="abyss-hero" aria-label="继续学习">' +
          '<svg class="abyss-hero-contour" viewBox="0 0 360 240" preserveAspectRatio="none" aria-hidden="true">' +
            '<g class="abyss-contour-lines" fill="none" stroke="var(--abyss-hero-contour, #9FC0FF)" stroke-width="0.8">' +
              '<path d="M-10 60 C60 30 120 90 200 60 S330 20 380 50"/>' +
              '<path d="M-10 90 C70 60 130 120 210 90 S330 50 380 80"/>' +
              '<path d="M-10 120 C80 95 140 150 220 120 S330 85 380 110"/>' +
              '<path d="M-10 150 C90 130 150 180 230 150 S330 120 380 140"/>' +
              '<path d="M-10 180 C100 165 160 210 240 180 S330 155 380 170"/>' +
            '</g>' +
          '</svg>' +
          '<svg class="abyss-hero-compass" viewBox="0 0 200 200" aria-hidden="true">' +
            '<g class="abyss-compass-dial" fill="none" stroke="var(--abyss-hero-compass, #ffffff)" stroke-width="1">' +
              '<circle cx="100" cy="100" r="96"/><circle cx="100" cy="100" r="70"/><circle cx="100" cy="100" r="40"/>' +
              '<path d="M4 100 L100 88 L196 100 L100 112Z" fill="var(--abyss-hero-compass, #ffffff)" stroke="none"/>' +
            '</g>' +
            '<path class="abyss-compass-needle" d="M100 4 L112 100 L100 196 L88 100Z" fill="var(--abyss-hero-compass, #ffffff)"/>' +
          '</svg>' +

          '<div class="abyss-hero-main-grid"><div class="abyss-hero-body">' +
            '<h3 id="abyss-hero-bank-chip" title="' + escHtml(display.full) + '">' + escHtml(bankName) + '</h3>' +
            (display.detail ? '<div class="study-edition">' + escHtml(display.detail) + '</div>' : '') +
            '<div class="study-scope">' + escHtml(scope + ' · ' + position) + '</div>' +
            '<button type="button" class="abyss-hero-exam-chip" id="abyss-set-exam-btn" aria-expanded="false">' +
              '<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2" y="4" width="16" height="14" rx="3"/><path d="M6 2v5m8-5v5M2 9h16"/></svg>' + escHtml(expired ? '设下次考试' : hasExamDate ? examText : '设置考期') + '</button>' +
            '<button type="button" class="abyss-resume-card" id="abyss-resume-study">' + action + svgIc('i-arrow-right') + '</button>' +
          '</div>' +
          '<button type="button" class="abyss-daily-ring" id="abyss-open-checkin" title="查看每日打卡统计">' +
            dailyRingSvg(host, goal, percent, entering) +
            '<strong>' + done + (total ? ' / ' + total : '') + '</strong><span>今日打卡</span></button></div>' +
        '<div class="abyss-hero-date-inline" id="abyss-exam-date-inline">' +
          '<input type="date" aria-label="全局考试日期" id="abyss-exam-date-input" value="' + escHtml(app?.examPlanConfig?.examDate || '') + '">' +
          '<button type="button" id="abyss-exam-date-save">保存全局考期</button>' +
          '<input type="date" aria-label="本科考试日期" id="abyss-bank-exam-input" value="' + escHtml(app.learningBook(bank.id).prefs.date || '') + '">' +
          '<button type="button" id="abyss-bank-exam-save">保存本科考期</button></div>' +
          '<div class="abyss-hero-stats">' +
            '<button type="button" class="abyss-hero-stat" id="abyss-kpi-answered">' +
              '<b>' + stats.answeredCnt + '<small>/' + stats.totalQ + '</small></b>' +
              '<span>全库已答</span>' +
            '</button>' +
            '<button type="button" class="abyss-hero-stat" id="abyss-kpi-acc">' +
              '<b>' + (stats.answeredCnt ? stats.accPct + '<small>%</small>' : '—') + '</b>' +
              '<span>已答正确率</span>' +
            '</button>' +
            '<button type="button" class="abyss-hero-stat is-gold" id="abyss-kpi-streak">' +
              '<b' + (streak >= 7 ? ' class="gold-shimmer"' : '') + '>' + streak + '<small>天</small></b>' +
              '<span>连续打卡</span>' +
            '</button>' +
          '</div>' +
        '</section>' +

      '<section class="study-quick" aria-labelledby="study-quick-title"><h3 id="study-quick-title">常用操作</h3><div class="abyss-quick-strip">' +
        '<button type="button" class="abyss-quick-btn is-coral' + (stats.wrongTotal ? '' : ' is-quiet') + '" id="abyss-q-wrong"' + (stats.wrongTotal ? '' : ' disabled') + '><span class="abyss-quick-ic">' + svgIc('i-x-circle') + '</span><span class="abyss-quick-txt"><b>错题攻坚</b><small>' + (stats.wrongTotal ? stats.wrongTotal + ' 题待复习' : '暂无错题') + '</small></span></button>' +
        '<button type="button" class="abyss-quick-btn is-gold' + (stats.favCnt ? '' : ' is-quiet') + '" id="abyss-q-favorites"><span class="abyss-quick-ic">' + svgIc('i-star') + '</span><span class="abyss-quick-txt"><b>我的收藏</b><small>' + stats.favCnt + ' 题</small></span></button>' +
        '<button type="button" class="abyss-quick-btn is-brand" id="abyss-q-exam"><span class="abyss-quick-ic">' + svgIc('i-award') + '</span><span class="abyss-quick-txt"><b>' + (draft ? '继续模考' : '全真模考') + '</b><small>' +
          (draft ? '已答 ' + Object.keys(draft.answers || {}).length + '/' + draft.questionIds.length + ' 题' : examHist.length ? '最高 ' + bestExam + ' 分' : '限时组卷') + '</small></span></button>' +
        '<button type="button" class="abyss-quick-btn is-jade" id="abyss-q-banks"><span class="abyss-quick-ic">' + svgIc('i-layers') + '</span><span class="abyss-quick-txt"><b>题库书架</b><small>共 ' + bankCount + ' 套</small></span></button>' +
      '</div></section></div>' +

      iosGuardStripHtml;

    // 绑定「今日」Tab 全部交互
    var bind = function (id, fn) { var el = $(id); if (el) el.addEventListener('click', fn); };
    bind('abyss-open-checkin', openAbyssStats);
    bind('abyss-set-exam-btn', function () {
      var box = $('abyss-exam-date-inline');
      if (box) this.setAttribute('aria-expanded', String(box.classList.toggle('open')));
    });
    bind('abyss-exam-date-save', function () {
      var inp = $('abyss-exam-date-input');
      if (app && typeof app.setExamPlanDate === 'function' && inp) {
        app.setExamPlanDate(inp.value);
        $('abyss-exam-date-inline').classList.remove('open');
        renderAbyssHome();
      }
    });
    bind('abyss-bank-exam-save', function () {
      var inp = $('abyss-bank-exam-input');
      if (inp.checkValidity() && app.saveStudyPrefs({ date: inp.value })) {
        $('abyss-exam-date-inline').classList.remove('open');
        invalidateAbyssData();
        renderAbyssHome();
      }
    });
    bind('abyss-kpi-answered', openAbyssStats);
    bind('abyss-kpi-acc', openAbyssStats);
    bind('abyss-kpi-streak', openAbyssStats);
    bind('abyss-q-favorites', function () { closeAbyssHome(); var b = $('filter-favorite'); if (b) b.click(); });
    bind('abyss-resume-study', function () {
      if (!currentQ) { closeAbyssHome(); app.openBankDrawer(); return; }
      runAbyssViewTransition('practice', closeAbyssHome);
    });
    bind('abyss-q-exam', function () {
      if (draft) {
        if (app.resumeExamFromDraft(bank.id)) closeAbyssHome();
        else renderAbyssHome();
        return;
      }
      closeAbyssHome();
      $('quick-exam-btn')?.click();
    });
    bind('abyss-q-wrong', function () {
      closeAbyssHome();
      $('filter-wrong')?.click();
    });
    bind('abyss-q-banks', function () { switchAbyssTab('bank'); });
    bind('abyss-today-guard-qsbak', function () { if (app && typeof app.downloadBackupQsbak === 'function') app.downloadBackupQsbak(); });
    bind('abyss-today-guard-webdav', function () {
      if (!app || typeof app.openLanSyncModal !== 'function') return;
      closeAbyssHome();
      app.openLanSyncModal();
      var adv = document.getElementById('lan-sync-advanced-details');
      if (adv) adv.open = true;
      if (typeof app.switchLanSyncTab === 'function') app.switchLanSyncTab('webdav');
    });

    var mountBento = function () {
      var baseChapters = computeChapterStats(app);
      function buildChapterRows() {
        var sortedCh = baseChapters.slice();
        if (abyssMasteryWeakFirst) sortedCh.sort(function (a, b) {
          if (a.answered < 3 || b.answered < 3) return Number(a.answered < 3) - Number(b.answered < 3);
          return a.accuracy - b.accuracy;
        });
        return sortedCh.map(function (st) {
          var isWarn = st.answered >= 3 && st.accuracy < 50;
          return '<button type="button" class="abyss-m-row" data-home-ch="' + escHtml(st.id) + '">' +
            '<span class="abyss-m-info"><strong><span class="abyss-m-title">' + escHtml(st.title) + '</span>' +
            (isWarn ? '<em class="abyss-weak-tag">薄弱</em>' : '') + '</strong>' +
            '<span>已答 ' + st.answered + '/' + st.total + ' · ' + chapterAccuracyText(st) + '</span>' +
            '<span class="abyss-mastery-track" aria-hidden="true"><i style="width:' + st.coverage + '%"></i></span></span>' +
            '<span class="coverage">覆盖率 ' + st.coverage + '%</span></button>';
        }).join('');
      }
      var chHtml = buildChapterRows();

      // 先按完整时间窗统计，再决定初始显示范围。
      var dailyMap = (app && app.dailyStatsMap) ? app.dailyStatsMap : {};
      var pad2 = function (n) { return String(n).padStart(2, '0'); };
      var dates = [], activeDays8w = 0;
      var activeDays15w = 0;
      var selectedRecText = '点击方格查看当天学习详情';
      for (var d = 104; d >= 0; d--) {
        var dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - d);
        var k = dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate());
        dates.push(k);
        if (dailyMap[k]?.a > 0) {
          activeDays15w++;
          if (d < 56) activeDays8w++;
        }
      }
      var starter = activeDays15w < 7;
      function buildHeatGrid(isCompact) {
        var heatWeeks = isCompact ? 8 : 15;
        return dates.slice(-heatWeeks * 7).map(function (k, index) {
          var rec = dailyMap[k];
          var cnt = rec && rec.a > 0 ? rec.a : 0;
          var okCnt = rec && rec.c > 0 ? rec.c : 0;
          var lv = cnt === 0 ? '' : (cnt < 8 ? ' l1' : (cnt < 20 ? ' l2' : (cnt < 40 ? ' l3' : ' l4')));
          var isSel = abyssHeatSelectedDate === k;
          if (isSel) {
            selectedRecText = k + ' · 刷题 ' + cnt + ' 题' + (cnt > 0 ? ' · 正确率 ' + Math.round((okCnt / cnt) * 100) + '%' : '');
          }
          return '<button type="button" class="abyss-heat-cell' + lv + (isSel ? ' is-selected' : '') + '" style="--heat-i:' + index % heatWeeks + '" data-heat-date="' + k + '" data-heat-a="' + cnt + '" data-heat-c="' + okCnt + '" title="' + k + ' · ' + cnt + ' 题" aria-label="' + k + ' 刷题 ' + cnt + ' 题"></button>';
        }).join('');
      }
      var compact = starter && !host._fullHeat;
      var gridHtml = buildHeatGrid(compact);

      // 计算最近 14 日真实正确率贝塞尔曲线微图（空间样式专享，零外部库）
      var sparkHtml = (function () {
        var last14 = dates.slice(-14);
        var pts = [];
        var sumA = 0, sumC = 0;
        last14.forEach(function (k, idx) {
          var r = dailyMap[k];
          var a = r && r.a > 0 ? r.a : 0;
          var c = r && r.c > 0 ? r.c : 0;
          sumA += a; sumC += c;
          if (a > 0) pts.push({ x: idx, pct: Math.min(100, Math.max(0, Math.round(c * 100 / a))) });
        });
        var avg = sumA > 0 ? Math.round(sumC * 100 / sumA) : null;
        var pathD = 'M 0 42 C 110 42, 230 42, 360 42';
        var fillD = 'M 0 42 C 110 42, 230 42, 360 42 L 360 58 L 0 58 Z';
        var endX = 360, endY = 42;
        if (pts.length >= 2) {
          var coords = pts.map(function (p) {
            return { x: Number((p.x / 13 * 360).toFixed(1)), y: Number((52 - p.pct * 0.44).toFixed(1)) };
          });
          pathD = 'M ' + coords[0].x + ' ' + coords[0].y;
          for (var i = 1; i < coords.length; i++) {
            var prev = coords[i - 1], curr = coords[i];
            var mx = Number(((prev.x + curr.x) / 2).toFixed(1));
            pathD += ' C ' + mx + ' ' + prev.y + ', ' + mx + ' ' + curr.y + ', ' + curr.x + ' ' + curr.y;
          }
          var lastPt = coords[coords.length - 1];
          endX = lastPt.x; endY = lastPt.y;
          fillD = pathD + ' L ' + endX + ' 58 L ' + coords[0].x + ' 58 Z';
        } else if (pts.length === 1) {
          endY = Number((52 - pts[0].pct * 0.44).toFixed(1));
          pathD = 'M 0 ' + endY + ' L 360 ' + endY;
          fillD = pathD + ' L 360 58 L 0 58 Z';
        }
        return '<div class="v4-only v5-accuracy-spark" aria-hidden="true">' +
          '<div class="v5-spark-meta"><span>近 14 日正确率走势</span><b>' + (avg !== null ? '均值 ' + avg + '%' : '待积累数据') + '</b></div>' +
          '<svg class="v5-spark-svg" viewBox="0 0 360 58" preserveAspectRatio="none">' +
            '<path class="v5-spark-area" d="' + fillD + '"></path>' +
            '<path class="v5-spark-line" d="' + pathD + '"></path>' +
            '<circle class="v5-spark-dot" cx="' + endX + '" cy="' + endY + '" r="3.6"></circle>' +
          '</svg></div>';
      })();

      host.insertAdjacentHTML('beforeend',
        '<div class="abyss-bento-grid">' +
          '<div class="abyss-card abyss-panel-card abyss-bento-col">' +
            '<div class="abyss-sec-head"><h3>章节进度</h3><div class="abyss-mastery-actions"><button type="button" id="abyss-home-weak-first"' + (baseChapters.length <= 1 ? ' hidden' : '') + ' aria-pressed="' + abyssMasteryWeakFirst + '">' + (abyssMasteryWeakFirst ? '按章节顺序' : '薄弱优先') + '</button><button type="button" id="abyss-home-all-ch">展开全部 ›</button></div></div>' +
            '<div class="abyss-mastery-list">' + chHtml + '</div>' +
            (baseChapters.length === 1 ? '<div class="study-chapter-counts">' +
              '<span>未答<b>' + (baseChapters[0].total - baseChapters[0].answered) + '</b></span>' +
              '<span>答对<b>' + baseChapters[0].mastered + '</b></span>' +
              '<span>答错<b>' + (baseChapters[0].answered - baseChapters[0].mastered) + '</b></span></div>' : '') +
            (baseChapters.length <= 2 ? '<p class="study-hint">点击章节可直接练习，答题后这里会更新覆盖率和正确率。</p>' : '') +
          '</div>' +
          '<div class="abyss-card abyss-panel-card abyss-bento-col">' +
            '<div class="abyss-sec-head"><h3>学习足迹</h3><button type="button" id="abyss-home-stats-btn">近 ' + (compact ? 8 : 15) + ' 周 · ' + (compact ? activeDays8w : activeDays15w) + ' 天 ›</button></div>' +
            sparkHtml +
            (starter ? '<div class="study-hint study-milestone">再练 ' + (7 - activeDays15w) + ' 天，自动展示 15 周足迹<button type="button" id="study-heat-toggle" aria-expanded="' + !compact + '">' + (compact ? '展开 15 周' : '收起至 8 周') + '</button></div>' : '') +
            '<div class="abyss-heat-card">' +
              '<div class="abyss-heat-grid' + (compact ? ' is-compact-8w' : '') + '"' + (deferHeatGrid ? ' aria-busy="true"' : '') + '>' + (deferHeatGrid ? '' : gridHtml) + '</div>' +
              '<div class="abyss-heat-detail" id="abyss-heat-detail">' + escHtml(selectedRecText) + '</div>' +
              '<div class="abyss-heat-legend"><span>少</span><span class="abyss-heat-scale"><i class="abyss-heat-cell"></i><i class="abyss-heat-cell l1"></i><i class="abyss-heat-cell l2"></i><i class="abyss-heat-cell l3"></i><i class="abyss-heat-cell l4"></i></span><span>多</span></div>' +
            '</div>' +
          '</div>' +
        '</div>');

      var masteryList = host.querySelector('.abyss-mastery-list');
      var weakBtn = $('abyss-home-weak-first');
      if (weakBtn) {
        weakBtn.addEventListener('click', function () {
          abyssMasteryWeakFirst = !abyssMasteryWeakFirst;
          if (masteryList) masteryList.innerHTML = buildChapterRows();
          weakBtn.setAttribute('aria-pressed', String(abyssMasteryWeakFirst));
          weakBtn.textContent = abyssMasteryWeakFirst ? '按章节顺序' : '薄弱优先';
        });
      }
      bind('abyss-home-stats-btn', openAbyssStats);
      var allCh = $('abyss-home-all-ch');
      allCh.hidden = baseChapters.length <= 5;
      allCh.onclick = function () {
        var expanded = masteryList.classList.toggle('expanded');
        allCh.textContent = expanded ? '收起' : '展开全部 ›';
        allCh.setAttribute('aria-expanded', String(expanded));
      };
      if (masteryList) {
        masteryList.addEventListener('click', function (event) {
          var btn = event.target.closest('[data-home-ch]');
          if (btn) jumpToChapter(btn.getAttribute('data-home-ch'));
        });
      }

      var heatGrid = host.querySelector('.abyss-heat-grid');
      if (deferHeatGrid) heatGrid._pendingCells = gridHtml;
      var heatToggleBtn = $('study-heat-toggle');
      var statsBtn = $('abyss-home-stats-btn');
      if (heatToggleBtn) {
        heatToggleBtn.addEventListener('click', function () {
          host._fullHeat = !host._fullHeat;
          var nextCompact = starter && !host._fullHeat;
          if (heatGrid) {
            heatGrid.classList.toggle('is-compact-8w', nextCompact);
            heatGrid.innerHTML = buildHeatGrid(nextCompact);
            delete heatGrid._pendingCells;
            heatGrid.removeAttribute('aria-busy');
          }
          if (statsBtn) {
            statsBtn.textContent = '近 ' + (nextCompact ? 8 : 15) + ' 周 · ' + (nextCompact ? activeDays8w : activeDays15w) + ' 天 ›';
          }
          heatToggleBtn.setAttribute('aria-expanded', String(!nextCompact));
          heatToggleBtn.textContent = nextCompact ? '展开 15 周' : '收起至 8 周';
        });
      }
      heatGrid.addEventListener('click', function (event) {
        var cell = event.target.closest('[data-heat-date]');
        if (cell) {
          abyssHeatSelectedDate = cell.getAttribute('data-heat-date') || '';
          host.querySelectorAll('.abyss-heat-cell.is-selected').forEach(function (el) { el.classList.remove('is-selected'); });
          cell.classList.add('is-selected');
          var cnt = Number(cell.getAttribute('data-heat-a') || 0);
          var ok = Number(cell.getAttribute('data-heat-c') || 0);
          var detailEl = $('abyss-heat-detail');
          if (detailEl) {
            detailEl.textContent = abyssHeatSelectedDate + ' · 刷题 ' + cnt + ' 题' + (cnt > 0 ? ' · 正确率 ' + Math.round((ok / cnt) * 100) + '%' : '');
          }
        }
      });
    };
    if (deferBento) host._mountTodayBento = mountBento;
    else mountBento();
  }

  function fillAbyssHeatGrid(host) {
    var grid = host?.querySelector('.abyss-heat-grid');
    if (!grid?._pendingCells) return;
    grid.innerHTML = grid._pendingCells;
    delete grid._pendingCells;
    grid.removeAttribute('aria-busy');
  }

  /** 延迟载入学习记录后更新主页与大厅。 */
  window.addEventListener('ShellUserStore:preloaded', function () {
    // 等业务层合并完启动期间的新作答再刷新大厅。
    Promise.resolve().then(function () {
      if ($('abyss-home-view')?.classList.contains('open')) renderAbyssHome();
    });
  });

  var pendingBank = null;
  var failedBanks = new Set();
  var lobbyQuery = '';

  function syncBankEntry() {
    var controls = $('abyss-home-content').querySelectorAll('[data-shelf-bank], #abyss-retry[data-bank-retry]');
    controls.forEach(function (control) {
      var id = control.dataset.shelfBank || control.dataset.bankRetry;
      var loading = pendingBank === id;
      control.setAttribute('aria-disabled', String(pendingBank !== null));
      control.setAttribute('aria-busy', String(loading));
      var status = control.querySelector('.study-load-status') || $('abyss-retry-status');
      if (status) {
        status.textContent = loading ? '正在读取题库…' : failedBanks.has(id) || control.hasAttribute('data-load-failed') ? '读取失败 · 点击重试' : '';
      }
    });
  }

  async function enterBank(app, id, button) {
    if (pendingBank !== null) return;
    var tab = abyssActiveTab;
    var bankId = String(id);
    var keepCurrent = String(app.currentBankId) === bankId && app.getCurrentQuestion();
    failedBanks.delete(bankId);
    if (!keepCurrent) {
      pendingBank = bankId;
      syncBankEntry();
      var feedback = $('study-bank-feedback');
      if (feedback) feedback.textContent = '正在读取题库';
      try {
        if (!await app.switchBank(id, { resetScopeIfSame: false, showToast: false })) failedBanks.add(bankId);
      } catch (_) {
        failedBanks.add(bankId);
      } finally {
        pendingBank = null;
        syncBankEntry();
      }
      if (failedBanks.has(bankId)) {
        if (feedback?.isConnected) feedback.textContent = '题库读取失败，可在原处重试';
        return;
      }
    }
    if (abyssActiveTab === tab && $('abyss-home-view').classList.contains('open')) {
      if (button.isConnected && document.activeElement === document.body) button.focus({ preventScroll: true });
      if (!app.getCurrentQuestion()) {
        closeAbyssHome();
        app.openBankDrawer();
      } else {
        var source = button.isConnected ? button :
          $('abyss-home-content')?.querySelector('[data-shelf-bank="' + CSS.escape(bankId) + '"]');
        runAbyssViewTransition('practice', closeAbyssHome, source);
      }
    }
  }

  function shelfPosition(app, b, isCur, summary) {
    var state = isCur ? app : app.getPracticeProgress(b.id).last;
    if (!state) return '';
    var index = isCur ? app.currentIndex : state.index;
    var scoped = (state.currentChapterId ?? state.chapterId) !== 'all' || state.filterMode !== 'all';
    if (!summary?.done && !index && !scoped) return '';
    var range = practiceScope(b, state);
    var count = isCur ? app.currentList.length : state.filterMode === 'all' &&
      state.chapterId === 'all' ? app.getBankQuestionCount(b) : 0;
    var location = !Number.isInteger(index) || index < 0 || (count && index >= count) ? '' : ' · 第 ' + (index + 1) + ' 题';
    return range + location;
  }

  function renderAbyssLobbyTab(host, app, bank) {
    var banks = app && Array.isArray(app.banks) ? app.banks : [];
    var seen = new Map();
    var items = banks.map(function (b) {
      var name = app.getBankDisplayName(b);
      var key = JSON.stringify([name.title, name.detail]);
      seen.set(key, (seen.get(key) || 0) + 1);
      return { b, name, key, isCur: bank && String(b.id) === String(bank.id), summary: app.getBankAnswerSummary(b) };
    });
    // 本地切换顺序优先，旧版本没有最近列表时按最后作答时间补位。
    var recent = recentBankIds();
    var rank = item => recent.includes(String(item.b.id)) ? recent.indexOf(String(item.b.id)) : recent.length;
    items.sort(function (a, b) {
      return Number(b.isCur) - Number(a.isCur) || rank(a) - rank(b) ||
        (b.summary?.lastAnswered || 0) - (a.summary?.lastAnswered || 0);
    });
    var shelfHtml = items.map(function ({b, name, key, isCur, summary}) {
      var bTotal = app.getBankQuestionCount(b);
      var bDone = summary?.done || 0;
      var bPct = bTotal ? Math.min(100, Math.round(bDone * 100 / bTotal)) : 0;
      var detail = name.detail;
      if (seen.get(key) > 1) detail = [detail, b._srcName, 'ID ' + b.id].filter(Boolean).join(' · ');
      var position = shelfPosition(app, b, isCur, summary);
      var mastery = bTotal && summary ? Math.min(100, Math.round(summary.ok * 100 / bTotal)) : 0;
      return '<div class="abyss-shelf-entry">' +
        '<button type="button" class="abyss-shelf-card' + (isCur ? ' is-current' : '') +
          '" data-shelf-bank="' + escHtml(b.id) + '" title="' + escHtml(name.full) + '"' +
          (b._loadFailed ? ' data-load-failed' : '') + '>' +
          '<span class="v4-book-spine" aria-hidden="true">' + escHtml(Array.from(name.title).slice(0, 10).join('')) + '</span><span class="v4-book-pages v4-book-pages-right" aria-hidden="true"></span><span class="v4-book-pages v4-book-pages-top" aria-hidden="true"></span>' +
          '<span class="book-watermark" aria-hidden="true">' + escHtml(Array.from(name.title)[0] || '题') + '</span>' +
          '<span class="book-mastery-ring" style="--book-mastery:' + mastery + '%" aria-label="掌握度 ' + (summary ? mastery + '%' : '读取中') + '"><b>' + (summary ? mastery + '%' : '…') + '</b></span>' +
          '<span class="study-bank-info"><span class="abyss-shelf-top"><span class="abyss-shelf-name">' + escHtml(name.title) + '</span>' +
            (isCur ? '<span class="abyss-shelf-badge">当前</span>' : '') + '</span>' +
            (detail ? '<span class="shelf-detail">' + escHtml(detail) + '</span>' : '') +
            '<span class="shelf-position">' + escHtml(position || (bDone ? '继续练习' : summary ? '开始练习' : '读取学习记录…')) + '</span>' +
            (summary?.lastAnswered ? '<small>上次练习 ' + new Date(summary.lastAnswered).toLocaleDateString() + '</small>' : '') +
            '<span class="study-load-status"></span></span>' +
          '<span class="study-bank-progress">' + (summary ? '<b>' + bPct + '%</b>' +
            '<span class="abyss-shelf-bar" aria-hidden="true"><i style="width:' + bPct + '%"></i></span>' :
            '<span class="abyss-skel-bar" aria-hidden="true"></span>') +
            '<span class="abyss-shelf-cnt">' + bTotal + ' 题</span></span>' + '<span class="shelf-continue">继续 ›</span>' +
        '</button></div>';
    }).join('');
    host.innerHTML =
      '<div class="study-lobby-head">' + buildSubTabTopbar('题库大厅', banks.length ? '共 ' + banks.length + ' 套题库' : '导入题库包，或从本机文档逐题校对。') +
        bankAccessButtons(!banks.length) + '</div>' +
      (banks.length >= 8 ? '<label class="study-bank-search">' + svgIc('i-search') +
        '<input id="study-bank-search" type="search" aria-label="搜索本地题库" placeholder="搜索本地题库" value="' + escHtml(lobbyQuery) + '"></label>' : '') +
      (banks.length ? '<p class="v4-book-touch-hint">轻点书封预览，再点进入题库</p><div class="abyss-shelf-grid study-bank-list">' + shelfHtml + '</div>' : '') +
      (banks.length <= 2 ? '<section class="study-import-guide"><h3>添加题库</h3><p>支持题库包、JSON、TXT、Markdown、CSV、TSV、DOCX、XLSX、HTML/HTM、RTF、ODT、ODS、PPTX、Aiken、PDF 和图片（扫描件可选本机 OCR，需校对）</p>' +
        '<div class="abyss-bank-import-row"><button type="button" class="abyss-import-pill is-primary" data-bank-access="local">导入本地题库</button>' +
        '<button type="button" class="abyss-import-pill" data-bank-access="cloud">在线题库下载</button></div></section>' : '') +
      '<p class="study-bank-empty" id="study-bank-empty" role="status" hidden>没有匹配的题库</p>' +
      '<span class="study-bank-feedback" id="study-bank-feedback" role="status"></span>';
    bindBankAccess();
    host.querySelectorAll('[data-bank-access]').forEach(function (btn) {
      btn.onclick = function () { $('abyss-bank-import-' + btn.dataset.bankAccess).click(); };
    });
    var cards = Array.from(host.querySelectorAll('[data-shelf-bank]'));
    cards.forEach(function (card, index) {
      card.style.setProperty('--v2-stagger', Math.min(index, 9) * 45 + 'ms');
      card.classList.toggle('v2-no-stagger', index >= 10);
      card.addEventListener('click', function (event) {
        if (document.documentElement.dataset.uiEdition==='spatial' && window.matchMedia('(hover: none)').matches && event.detail && !card.classList.contains('v4-book-preview')) {
          cards.forEach(function(b){b.classList.remove('v4-book-preview');b.querySelector('.shelf-continue').textContent='继续 ›';});
          card.classList.add('v4-book-preview');
          card.querySelector('.shelf-continue').textContent='进入 ›';
          return;
        }
        enterBank(app, card.dataset.shelfBank, card);
      });
    });
    var search = $('study-bank-search');
    if (search) {
      var names = cards.map(card => (card.title + ' ' + card.querySelector('.study-bank-info').textContent).toLowerCase());
      search.oninput = function () {
        lobbyQuery = search.value;
        var query = lobbyQuery.trim().toLowerCase();
        var visible = 0;
        cards.forEach(function (card, index) {
          card.parentElement.hidden = !names[index].includes(query);
          if (!card.parentElement.hidden) visible++;
        });
        $('study-bank-empty').hidden = visible > 0;
      };
      search.oninput();
    }
    syncBankEntry();
  }

  function recentBankIds() {
    try {
      var list = JSON.parse(localStorage.getItem('quiz_recent_banks') || '[]');
      return Array.isArray(list) ? list.slice(0, 2) : [];
    } catch (_) { return []; }
  }

  function rememberRecentBank(id) {
    if (id == null) return;
    var recent = recentBankIds().filter(bid => bid !== String(id));
    try { localStorage.setItem('quiz_recent_banks', JSON.stringify([String(id), ...recent].slice(0, 2))); }
    catch (_) { /* 存储不可用时按作答时间排序。 */ }
  }

  function fontSample() {
    return $('font-live-sample')?.outerHTML.replace(' id="font-live-sample"', '') || '';
  }

// [分片→ui_refine.js] 数据页、首页大厅开关、三页签状态记忆与统计入口｜只改分片；改完 npm run build:ui
  /** 数据页只汇集仍在使用的学习记录与备份同步，不恢复已下线功能。 */
  function renderAbyssDataTab(host, app, bank) {
    var summary = getAbyssBankSummary(app, bank);
    var groups = [
      { title: '学习记录', items: [
        { id: 'stats', icon: 'i-grid', title: '学习统计', detail: '查看作答进度、正确率与章节掌握情况', needsBank: true },
      ] },
      { title: '备份与恢复', items: [
        { id: 'export', icon: 'i-download', title: '导出学习备份', detail: '保存作答、笔记、生词与学习记录' },
        { id: 'import', icon: 'i-upload', title: '导入学习备份', detail: '选择文件，核对内容后恢复' },
        { id: 'recovery', icon: 'i-shield', title: '数据与恢复', detail: '本机副本、接收明细与冲突笔记' }
      ] },
      { title: '设备与同步', items: [
        { id: 'lan', icon: 'i-layers', title: '设备互传', detail: '在同步中心连接另一台设备' },
        { id: 'webdav', icon: 'i-cloud', title: 'WebDAV 同步', detail: '查看配置与同步状态' },
        { id: 'cloud', icon: 'i-cloud', title: '云端同步', detail: '查看云端服务与同步配置' }
      ] }
    ];
    var metrics = [
      ['已答题数', summary.answeredCnt + ' / ' + summary.totalQ],
      ['已答正确率', summary.answeredCnt ? summary.accPct + '%' : '—'],
      ['收藏题目', summary.favCnt], ['题目笔记', summary.noteCnt]
    ];
    host.innerHTML = buildSubTabTopbar('数据', '学习记录、备份与同步') +
      '<section class="abyss-data-overview" aria-label="当前题库学习数据">' +
        '<h3>' + escHtml(bank ? app.getBankShortName(bank) : '尚未打开题库') + '</h3>' +
        '<dl class="abyss-data-metrics">' + metrics.map(function (item) {
          return '<div><dt>' + item[0] + '</dt><dd>' + item[1] + '</dd></div>';
        }).join('') + '</dl>' +
        (!bank ? '<p>打开题库后可查看学习统计，备份与同步入口仍可使用。</p>' : '') +
      '</section><div class="abyss-data-groups">' + groups.map(function (group) {
        return '<section class="abyss-data-group"><h3>' + group.title + '</h3>' +
          '<div class="abyss-data-actions">' + group.items.map(function (item) {
            return '<button type="button" id="abyss-data-' + item.id + '" class="abyss-data-action"' +
              (item.needsBank && !bank ? ' disabled' : '') + '>' + svgIc(item.icon) +
              '<span><strong>' + item.title + '</strong><small>' + item.detail + '</small></span>' +
              svgIc('i-chevron-right') + '</button>';
          }).join('') + '</div></section>';
      }).join('') + '</div>';
    bindAbyssDataEvents(app);
  }

  function bindAbyssDataEvents(app) {
    if (!app) return;
    var openSync = function (tab) { app.openLanSyncModal(); app.switchLanSyncTab(tab); };
    var actions = {
      stats: openAbyssStats,
      export: function () { app.openBackupExport(); },
      import: function () { app.openBackupImport(); },
      recovery: function () { return app.openRecoveryHub(); },
      lan: function () { openSync('host'); },
      webdav: function () { openSync('webdav'); },
      cloud: function () { openSync('cloud'); }
    };
    Object.keys(actions).forEach(function (id) {
      var button = $('abyss-data-' + id);
      if (!button) return;
      button.addEventListener('click', function (event) {
        try { Promise.resolve(actions[id](event)).catch(function (error) { app.showToast('暂时无法打开 · ' + error.message); }); }
        catch (error) { app.showToast('暂时无法打开 · ' + error.message); }
      });
    });
  }

  /** 大厅三页签共用的渲染、焦点恢复与统计入口。 */
  function renderAbyssHome(entering, deferTickers) {
    abyssActiveTab = resolveAbyssTab(abyssActiveTab);
    ensureAbyssHomeView();
    var host = $('abyss-home-content');
    if (!host) return;
    var app = getApp();
    var bank = (app && typeof app.getCurrentBank === 'function') ? app.getCurrentBank() : null;
    var bankId = bank ? String(bank.id) : null;
    var scroll = host.closest('.abyss-home-scroll');
    var focused = host.contains(document.activeElement) ? document.activeElement : null;
    delete host._mountTodayBento;
    rememberAbyssTabState(scroll);
    var bankName = bank ? (app.getBankShortName(bank) || '当前题库') : '尚未导入题库';
    var hasBank = Boolean(bank && Array.isArray(bank.questions) && bank.questions.length > 0);
    syncAbyssTabBar(app, hasBank, entering || deferTickers);
    if (host.classList) host.classList.remove('is-abyss-empty-surface');

    if (abyssActiveTab === 'data') {
      renderAbyssDataTab(host, app, bank);
    } else if (abyssActiveTab === 'lobby' && window.__BANK_LIST_FAILED) {
      renderBankStart(host, app, bank);
    } else if (abyssActiveTab === 'lobby') {
      renderAbyssLobbyTab(host, app, bank);
    } else {
      abyssActiveTab = 'today';
      renderAbyssTodayTab(host, app, bank, bankName, getAbyssBankSummary(app, bank), entering, false, false);
    }
    host.setAttribute('aria-labelledby', 'abyss-tab-' + abyssActiveTab);
    host.dataset.homeTab = abyssActiveTab;
    abyssRenderedTab = abyssActiveTab;
    abyssRenderedBankId = bankId;
    var previous = abyssTabState[abyssActiveTab];
    var dateEditor = $('abyss-exam-date-inline');
    if (abyssActiveTab === 'today' && previous?.bankId === bankId && previous?.dateOpen && dateEditor) {
      dateEditor.classList.add('open');
      $('abyss-exam-date-input').value = previous.dateValue;
      $('abyss-bank-exam-input').value = previous.bankDateValue;
    }
    if (scroll && Object.keys(abyssTabState).length) {
      scroll.scrollTop = previous && (abyssActiveTab !== 'today' || previous.bankId === bankId) ? previous.top : 0;
    }
    if (focused?.dataset.shelfBank) {
      host.querySelector('[data-shelf-bank="' + CSS.escape(focused.dataset.shelfBank) + '"]')?.focus({ preventScroll: true });
    } else if (focused?.id) {
      $(focused.id)?.focus({ preventScroll: true });
    }
    var deferReveals = entering || deferTickers || $('abyss-home-view').classList.contains('is-entering');
    if (!deferReveals) syncAbyssHomeTickers(false);
    observeAbyssReveals(host, deferReveals);
    syncAbyssAurora();
    syncEmptyWave();
    if (typeof runProgressBarReveal === 'function') {
      runProgressBarReveal(host);
    }
    if (typeof syncDesktopTooltips === 'function') {
      syncDesktopTooltips();
    }
  }

  function rememberAbyssTabState(scroll) {
    if (abyssRenderedTab && scroll?.closest('#abyss-home-view.open')) {
      var state = abyssTabState[abyssRenderedTab] = { top: scroll.scrollTop, bankId: abyssRenderedBankId };
      if (abyssRenderedTab === 'today') {
        state.dateOpen = $('abyss-exam-date-inline')?.classList.contains('open');
        if (state.dateOpen) {
          state.dateValue = $('abyss-exam-date-input').value;
          state.bankDateValue = $('abyss-bank-exam-input').value;
        }
      }
    }
  }

  function openAbyssHome(initialTab) {
    var app = getApp();
    if (app && app.examSession) { app.showToast('请先结束模考，再进入大厅'); return; }
    if (app && typeof app.clearAutoAdvanceTimers === 'function') app.clearAutoAdvanceTimers();
    var tab = resolveAbyssTab(initialTab);
    ensureAbyssHomeView();
    var view = $('abyss-home-view');
    if (!view) return;

    var alreadyOpen = view.classList.contains('open');
    var open = function (shared) {
      if (abyssActiveTab !== tab) stopAbyssHomeEntryMotion(view);
      abyssActiveTab = tab;
      if (!alreadyOpen) {
        abyssHomeOrigin = document.activeElement;
        // 恢复保存的位置，避免隐藏容器的滚动位置覆盖它。
        abyssRenderedTab = '';
      }
      var entering = !document.hidden && !shared && !abyssHomeEntryPlayed && !alreadyOpen && tab === 'today' &&
        app?.getCurrentBank()?.questions?.length > 0 && !isMicroMotionReduced() && !window.__BANK_LIST_FAILED;
      view.classList.add('open');
      invalidateAbyssData();
      renderAbyssHome(entering, shared);
      syncAbyssAurora();
      if (entering && view.querySelector('.abyss-hero')) runAbyssHomeEntryMotion(view);
      if (alreadyOpen) return;
      var focusHome = function () { $('abyss-home-content')?.focus({ preventScroll: true }); };
      // 首开由入场调度聚焦标签。共享动画在测量目标后归还焦点。
      if (shared) return focusHome;
      if (!entering) focusHome();
    };

    // 启动时直接展示首页入场，练习页的首页按钮使用共享过渡。
    if (!alreadyOpen && tab === 'today' && app?.getCurrentQuestion() && initialTab?.type === 'click') {
      return runAbyssViewTransition('home', open, null, function () {
        if (!view.classList.contains('open') || abyssActiveTab !== 'today') return;
        observeAbyssReveals($('abyss-home-content'));
        if (!MOBILE_MQ?.matches) syncAbyssHomeTickers(false);
        syncAllLiquidTravelPills(false);
        syncAllUniversalSegSliders(false);
      });
    }
    open(false);
  }

  function closeAbyssHome(shared) {
    var v = $('abyss-home-view');
    if (v && v.classList.contains('open')) {
      rememberAbyssTabState(v.querySelector('.abyss-home-scroll'));
      var restoreFocus = v.contains(document.activeElement);
      stopAbyssHomeEntryMotion(v);
      abyssRevealObserver?.disconnect();
      v.classList.remove('open');
      if (abyssAurora) stopAurora(abyssAurora);
      syncEmptyWave();
      // 大厅负责归还焦点。避免观察器再遍历新页面的所有可聚焦控件。
      window.OverlayStack?.markClosed('abyss-home-view', { restoreFocus: false });
      var origin = abyssHomeOrigin;
      abyssHomeOrigin = null;
      if (restoreFocus && origin?.isConnected) {
        var focusOrigin = function () { origin.focus({ preventScroll: true }); };
        if (shared === true) return focusOrigin;
        focusOrigin();
      }
    }
  }

  function openAbyssStats(event) {
    var app = getApp();
    var finishEntry;
    var showStats = function (shared) {
      var origin = abyssHomeOrigin;
      closeAbyssHome(shared);
      finishEntry = app?.openStatsScreen({ shared });
      if (shared) return function () {
        window.OverlayStack?.markOpen('stats-screen', { previousFocus: origin });
        $('stats-close-btn')?.focus({ preventScroll: true });
      };
    };
    if (abyssActiveTab === 'today' && $('abyss-home-view')?.classList.contains('open')) {
      return runAbyssViewTransition('stats', showStats, event?.currentTarget, function () {
        finishEntry?.(revealStatsScreen);
      });
    }
    showStats();
  }

// [分片→ui_refine.js] 大厅 L0 时间×感光自适应 WebGL 极光与 L2 3D 磁吸几何星网｜只改分片；改完 npm run build:ui
  var AURORA_STOPS = [
    { h: 0.0, c1: [0.025, 0.055, 0.13], c2: [0.10, 0.32, 0.80], c3: [0.08, 0.62, 0.78] },
    { h: 5.5, c1: [0.025, 0.055, 0.13], c2: [0.10, 0.32, 0.80], c3: [0.08, 0.62, 0.78] },
    { h: 6.5, c1: [0.12, 0.24, 0.42], c2: [0.32, 0.74, 0.82], c3: [0.95, 0.78, 0.62] },
    { h: 9.0, c1: [0.76, 0.93, 0.98], c2: [0.42, 0.82, 0.90], c3: [0.98, 0.90, 0.78] },
    { h: 12.0, c1: [0.72, 0.87, 0.99], c2: [0.34, 0.64, 0.98], c3: [0.46, 0.84, 0.98] },
    { h: 17.5, c1: [0.66, 0.83, 0.98], c2: [0.34, 0.62, 0.96], c3: [0.48, 0.80, 0.96] },
    { h: 18.5, c1: [0.22, 0.26, 0.48], c2: [0.94, 0.56, 0.42], c3: [0.34, 0.56, 0.92] },
    { h: 21.5, c1: [0.14, 0.18, 0.36], c2: [0.72, 0.42, 0.46], c3: [0.22, 0.44, 0.84] },
    { h: 22.5, c1: [0.025, 0.055, 0.13], c2: [0.10, 0.32, 0.80], c3: [0.08, 0.62, 0.78] },
    { h: 24.0, c1: [0.025, 0.055, 0.13], c2: [0.10, 0.32, 0.80], c3: [0.08, 0.62, 0.78] }
  ];
  var abyssAurora = null;

  function abyssTimeGreeting(hour) {
    return hour >= 22 || hour < 6 ? '夜深了' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '傍晚好';
  }

  function sampleAuroraPalette(hour) {
    hour = ((hour % 24) + 24) % 24;
    for (var i = 0; i < AURORA_STOPS.length - 1; i++) {
      var a = AURORA_STOPS[i], b = AURORA_STOPS[i + 1];
      if (hour < a.h || hour > b.h) continue;
      var t = (hour - a.h) / (b.h - a.h);
      t = t * t * (3 - 2 * t);
      var out = {};
      ['c1', 'c2', 'c3'].forEach(function (key) {
        out[key] = a[key].map(function (v, k) { return v + (b[key][k] - v) * t; });
      });
      return out;
    }
    return AURORA_STOPS[0];
  }

  function isMobilePerfTier() {
    return Boolean(typeof document !== 'undefined' && document.documentElement?.dataset?.perfTier === 'mobile');
  }

  function auroraMayRun(s) {
    return !isMobilePerfTier() && s.view.classList.contains('open') && !document.hidden && !s.suspended && !isMicroMotionReduced();
  }

  function updateAuroraPalette(s) {
    var now = new Date(), hour = now.getHours() + now.getMinutes() / 60;
    s.dark = document.body.dataset.theme === 'dark';
    s.palette = sampleAuroraPalette(hour);
    var systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    var theme = document.body.dataset.theme;
    s.bright = s.lux == null ? ((theme === 'dark' || (!theme && systemDark)) ? 0.78 : 0.98) :
      0.56 + Math.min(1, Math.max(0, Math.log10(Math.max(1, s.lux)) / 3.3)) * 0.58;
    ['c1', 'c2', 'c3'].forEach(function (key) {
      // Linear-light luminance remains below the white-text contrast budget in dark mode,
      // while light mode keeps a bright sky-ice floor regardless of wall-clock hour.
      if (s.dark) {
        s.palette[key] = s.palette[key].map(function (v) { return Math.min(v * 0.42, 0.34); });
      } else {
        var skyFloor = key === 'c1' ? [0.90, 0.95, 1.00] : key === 'c2' ? [0.76, 0.88, 0.99] : [0.84, 0.92, 1.00];
        s.palette[key] = s.palette[key].map(function (v, i) { return Math.max(v, skyFloor[i]) * 0.35 + skyFloor[i] * 0.65; });
      }
      var css = s.palette[key].map(function (v) { return Math.round(Math.min(1, v * s.bright) * 255); });
      s.view.style.setProperty('--aurora-' + key, 'rgb(' + css.join(',') + ')');
    });
    var greeting = s.view.querySelector('.study-today-head h2');
    if (greeting) greeting.textContent = abyssTimeGreeting(hour) + '，' + (loadAbyssProfile().nickname || '航行者');
  }

  function initAuroraGL(s) {
    var gl;
    try { gl = s.cv.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'low-power' }); } catch (_) {}
    if (!gl) { s.view.dataset.auroraMode = 'css'; return; }
    function shader(type, source) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, source); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { gl.deleteShader(sh); throw Error('aurora shader'); }
      return sh;
    }
    try {
      var vs = shader(gl.VERTEX_SHADER, 'attribute vec2 a; varying vec2 v; void main(){v=a*.5+.5;gl_Position=vec4(a,0.,1.);}');
      var fs = shader(gl.FRAGMENT_SHADER, `
        precision mediump float;
        varying vec2 v;
        uniform float t, bright;
        uniform vec2 r;
        uniform vec3 c1, c2, c3;
        void main() {
          vec2 p = (v - 0.5) * vec2(r.x / max(r.y, 1.0), 1.0) * 1.45;
          p.x += sin(p.y * 2.0 + t * 0.42) * 0.30;
          p.y += cos(p.x * 1.8 - t * 0.35) * 0.24;
          float w1 = 0.5 + 0.5 * sin(p.x * 2.2 + p.y * 1.4 + t * 0.32);
          float w2 = 0.5 + 0.5 * cos(p.y * 2.6 - p.x * 1.4 - t * 0.26);
          vec3 col = mix(c1, c2, smoothstep(0.15, 0.95, w1) * 0.72);
          col = mix(col, c3, smoothstep(0.35, 0.95, w2) * 0.55);
          gl_FragColor = vec4(clamp(col * bright, 0.0, 1.0), 1.0);
        }`);
      var pg = gl.createProgram(); gl.attachShader(pg, vs); gl.attachShader(pg, fs); gl.linkProgram(pg);
      gl.deleteShader(vs); gl.deleteShader(fs);
      if (!gl.getProgramParameter(pg, gl.LINK_STATUS)) { gl.deleteProgram(pg); throw Error('aurora program'); }
      gl.useProgram(pg);
      var bf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,1,-1,-1,1,1,1]), gl.STATIC_DRAW);
      var loc = gl.getAttribLocation(pg, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      s.gl = gl; s.program = pg; s.uniforms = {};
      ['t','r','bright','c1','c2','c3'].forEach(function (key) { s.uniforms[key] = gl.getUniformLocation(pg, key); });
      s.view.dataset.auroraMode = 'webgl';
    } catch (_) { s.gl = null; s.view.dataset.auroraMode = 'css'; }
  }

  function resizeAurora(s) {
    var dpr = Math.min(window.devicePixelRatio || 1, 1.0);
    var glDpr = Math.min(window.devicePixelRatio || 1, 0.72);
    s.w = Math.max(1, s.view.clientWidth); s.h = Math.max(1, s.view.clientHeight);
    s.cv.width = Math.max(1, Math.floor(s.w * glDpr));
    s.cv.height = Math.max(1, Math.floor(s.h * glDpr));
    s.mesh.width = Math.max(1, Math.floor(s.w * dpr));
    s.mesh.height = Math.max(1, Math.floor(s.h * dpr));
    if (s.gl) s.gl.viewport(0, 0, s.cv.width, s.cv.height);
    if (s.ctx) s.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var count = window.innerWidth <= 767 ? 24 : 44;
    if (s.stars.length !== count) s.stars = Array.from({ length: count }, function () {
      var z = 0.28 + Math.random() * 0.72;
      return { x: Math.random(), y: Math.random(), z: z, vx: (Math.random() - 0.5) * 0.00045 * z, vy: (Math.random() - 0.5) * 0.00045 * z };
    });
  }

  function drawAurora(s, ms, moving) {
    if (s.gl && !s.gl.isContextLost()) {
      var gl = s.gl, u = s.uniforms;
      gl.useProgram(s.program); gl.uniform1f(u.t, ms * 0.001); gl.uniform1f(u.bright, s.bright);
      gl.uniform2f(u.r, s.cv.width, s.cv.height);
      ['c1','c2','c3'].forEach(function (key) { gl.uniform3fv(u[key], s.palette[key]); });
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    if (!s.ctx) return;
    var ctx = s.ctx, w = s.w, h = s.h;
    ctx.clearRect(0, 0, w, h);
    s.smx += (s.mx - s.smx) * 0.08; s.smy += (s.my - s.smy) * 0.08;
    var points = s.stars.map(function (star) {
      if (moving) {
        star.x += star.vx; star.y += star.vy;
        if (star.x < -0.05 || star.x > 1.05) star.vx *= -1;
        if (star.y < -0.05 || star.y > 1.05) star.vy *= -1;
      }
      return { x: (star.x - (s.smx - 0.5) * 0.09 * star.z) * w, y: (star.y - (s.smy - 0.5) * 0.09 * star.z) * h, z: star.z };
    });
    var rgb = s.dark ? '130,195,255' : '37,99,199';
    var len = points.length;
    for (var i = 0; i < len; i++) {
      var a = points[i];
      for (var j = i + 1; j < len; j++) {
        var b = points[j];
        if (Math.abs(a.z - b.z) > 0.35) continue;
        var dx = a.x - b.x, dy = a.y - b.y;
        var z = (a.z + b.z) * 0.5, max = 95 + z * 65;
        var d2 = dx * dx + dy * dy;
        if (d2 >= max * max) continue;
        var dist = Math.sqrt(d2);
        ctx.strokeStyle = 'rgba(' + rgb + ',' + (1 - dist / max) * z * (s.dark ? 0.42 : 0.30) + ')';
        ctx.lineWidth = 0.6 + z * 0.8;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      if (s.pointer) {
        var pdx = a.x - s.smx * w, pdy = a.y - s.smy * h;
        var pd2 = pdx * pdx + pdy * pdy;
        if (pd2 < 32400) {
          var pdist = Math.sqrt(pd2);
          ctx.strokeStyle = 'rgba(' + (s.dark ? '61,213,152' : '15,138,104') + ',' + (1 - pdist / 180) * a.z * 0.72 + ')';
          ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(s.smx * w, s.smy * h); ctx.stroke();
        }
      }
      ctx.fillStyle = 'rgba(' + rgb + ',' + (0.22 + a.z * (s.dark ? 0.72 : 0.58)) + ')';
      ctx.beginPath(); ctx.arc(a.x, a.y, 1.0 + a.z * 2.8, 0, Math.PI * 2); ctx.fill();
    }
  }

  function stopAurora(s) {
    if (s.raf) cancelAnimationFrame(s.raf);
    if (s.ptrRaf) cancelAnimationFrame(s.ptrRaf);
    if (s.resizeRaf) cancelAnimationFrame(s.resizeRaf);
    s.raf = 0; s.ptrRaf = 0; s.resizeRaf = 0; s.ptrPt = null;
    s.viewRect = null; s.heroRect = null; s.heroEl = null;
    clearInterval(s.minute); s.minute = 0;
    s.view.dataset.auroraRunning = 'false';
    if (s.sensor) { try { s.sensor.stop(); } catch (_) {} }
    s.pointer = false;
    s.view.querySelectorAll('.abyss-hero').forEach(function (hero) { hero.style.removeProperty('transform'); });
  }

  var AURORA_FINE_MQ = (typeof window !== 'undefined' && window.matchMedia)
    ? window.matchMedia('(hover: hover) and (pointer: fine)')
    : null;

  function ensureAbyssAurora() {
    if (abyssAurora) return abyssAurora;
    var view = $('abyss-home-view');
    if (!view || typeof view.prepend !== 'function') return null;
    var bg = document.createElement('div'); bg.className = 'abyss-depth-scene'; bg.setAttribute('aria-hidden', 'true');
    bg.innerHTML = '<canvas class="abyss-aurora-cv" aria-hidden="true"></canvas><div class="abyss-chart-layer"></div><canvas class="abyss-star-mesh-cv" aria-hidden="true"></canvas>';
    view.prepend(bg);
    var s = abyssAurora = {
      view: view, bg: bg, cv: bg.children[0], mesh: bg.children[2], stars: [],
      raf: 0, ptrRaf: 0, resizeRaf: 0, ptrPt: null, viewRect: null, heroEl: null, heroRect: null,
      minute: 0, mx: 0.5, my: 0.5, smx: 0.5, smy: 0.5, lux: null, suspended: false
    };
    s.ctx = isMobilePerfTier() ? null : s.mesh.getContext('2d');
    if (isMobilePerfTier()) {
      view.dataset.auroraMode = 'css';
    } else {
      initAuroraGL(s);
    }
    updateAuroraPalette(s);
    s.cv.addEventListener('webglcontextlost', function (e) { e.preventDefault(); s.gl = null; view.dataset.auroraMode = 'css'; });
    s.cv.addEventListener('webglcontextrestored', function () { initAuroraGL(s); resizeAurora(s); syncAbyssAurora(); });
    function clearAuroraRects() {
      s.viewRect = null;
      s.heroRect = null;
    }
    function flushAuroraPointer() {
      s.ptrRaf = 0;
      var pt = s.ptrPt;
      if (!pt || !auroraMayRun(s)) return;
      var r = s.viewRect || (s.viewRect = view.getBoundingClientRect());
      if (r.width && r.height) {
        s.mx = (pt.x - r.left) / r.width;
        s.my = (pt.y - r.top) / r.height;
        s.pointer = true;
      }
      var hero = pt.hero;
      if (!hero || !hero.isConnected) {
        s.heroEl = null;
        s.heroRect = null;
        return;
      }
      if (s.heroEl !== hero) {
        s.heroEl = hero;
        s.heroRect = null;
      }
      var hr = s.heroRect || (s.heroRect = hero.getBoundingClientRect());
      if (!hr.width || !hr.height) return;
      var x = Math.max(0, Math.min(1, (pt.x - hr.left) / hr.width));
      var y = Math.max(0, Math.min(1, (pt.y - hr.top) / hr.height));
      hero.style.transform = 'rotateX(' + ((0.5 - y) * 7).toFixed(2) + 'deg) rotateY(' + ((x - 0.5) * 9).toFixed(2) + 'deg)';
    }
    view.addEventListener('pointermove', function (e) {
      if (!auroraMayRun(s) || (AURORA_FINE_MQ && !AURORA_FINE_MQ.matches)) return;
      s.ptrPt = { x: e.clientX, y: e.clientY, hero: e.target && e.target.closest ? e.target.closest('.abyss-hero') : null };
      if (!s.ptrRaf) s.ptrRaf = requestAnimationFrame(flushAuroraPointer);
    }, { passive: true });
    view.addEventListener('pointerout', function (e) {
      var hero = e.target && e.target.closest ? e.target.closest('.abyss-hero') : null;
      if (hero && !hero.contains(e.relatedTarget)) {
        if (s.heroEl === hero) { s.heroEl = null; s.heroRect = null; }
        hero.style.removeProperty('transform');
      }
    }, { passive: true });
    view.addEventListener('pointerleave', function () {
      if (s.ptrRaf) { cancelAnimationFrame(s.ptrRaf); s.ptrRaf = 0; }
      s.ptrPt = null;
      s.pointer = false; s.mx = s.my = 0.5;
      s.heroRect = null; s.heroEl = null;
    });
    window.addEventListener('scroll', clearAuroraRects, { passive: true, capture: true });
    window.addEventListener('resize', function () {
      clearAuroraRects();
      if (!view.classList.contains('open') || s.resizeRaf) return;
      s.resizeRaf = requestAnimationFrame(function () {
        s.resizeRaf = 0;
        if (view.classList.contains('open')) { resizeAurora(s); if (!s.raf) drawAurora(s, 0, false); }
      });
    }, { passive: true });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { stopAurora(s); return; }
      requestAnimationFrame(function () { if (!document.hidden) syncAbyssAurora(); });
    });
    window.addEventListener('pagehide', function () { s.suspended = true; stopAurora(s); });
    window.addEventListener('pageshow', function () {
      s.suspended = false;
      requestAnimationFrame(function () { if (!document.hidden) syncAbyssAurora(); });
    });
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reduced.addEventListener) reduced.addEventListener('change', syncAbyssAurora);
    else reduced.addListener(syncAbyssAurora);
    var system = window.matchMedia('(prefers-color-scheme: dark)');
    if (system.addEventListener) system.addEventListener('change', syncAbyssAurora);
    new MutationObserver(syncAbyssAurora).observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
    new MutationObserver(syncAbyssAurora).observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    if ('AmbientLightSensor' in window) {
      try {
        s.sensor = new window.AmbientLightSensor();
        s.sensor.addEventListener('reading', function () { if (s.sensor && Number.isFinite(s.sensor.illuminance)) { s.lux = Math.max(0, s.sensor.illuminance); updateAuroraPalette(s); } });
        s.sensor.addEventListener('error', function () { try { s.sensor.stop(); } catch (_) {} s.sensor = null; s.lux = null; updateAuroraPalette(s); });
      } catch (_) { s.sensor = null; }
    }
    return s;
  }

  function syncAbyssAurora() {
    var s = ensureAbyssAurora();
    if (!s) return;
    if (!auroraMayRun(s)) {
      stopAurora(s);
      if (s.view.classList.contains('open') && !document.hidden && !s.suspended) {
        bindHeatRipple();
        updateAuroraPalette(s);
      }
      return;
    }
    bindHeatRipple();
    var chart = s.bg.querySelector('.abyss-chart-layer');
    s.view.querySelectorAll('.abyss-hero > .abyss-hero-contour, .abyss-hero > .abyss-hero-compass').forEach(function (svg) {
      chart.querySelector('.' + svg.classList[0])?.remove(); chart.appendChild(svg);
    });
    s.view.querySelectorAll('.abyss-hero, .abyss-tabbar').forEach(function (el) { el.classList.add('lg-fresnel-rim'); });
    document.querySelector('.bottom-dock-inner')?.classList.add('lg-fresnel-rim');
    updateAuroraPalette(s);
    if (s.raf) return;
    resizeAurora(s);
    if (s.sensor) { try { s.sensor.start(); } catch (_) { s.sensor = null; s.lux = null; updateAuroraPalette(s); } }
    s.minute = setInterval(function () { updateAuroraPalette(s); }, 60000);
    s.view.dataset.auroraRunning = 'true';
    s.lastFrame = 0;
    function tick(ms) {
      s.raf = 0;
      if (!auroraMayRun(s)) { stopAurora(s); return; }
      if (!s.lastFrame || ms - s.lastFrame >= 32) {
        s.lastFrame = ms;
        drawAurora(s, ms, true);
      }
      s.raf = requestAnimationFrame(tick);
    }
    s.raf = requestAnimationFrame(tick);
  }


  var abyssEmptyWave = null;
  var abyssEmptyWaveBound = false;
  function syncEmptyWave() {
    var app = getApp(), shell = $('shell-empty-state'), view = $('abyss-home-view');
    var emptyHome = view?.classList.contains('open') && view.querySelector('.is-abyss-empty-surface');
    var host = emptyHome || (shell && shell.offsetParent && shell);
    var noBanks = app && Array.isArray(app.banks) && app.banks.length === 0;
    if (!noBanks || !host) {
      if (abyssEmptyWave) { cancelAnimationFrame(abyssEmptyWave.raf); abyssEmptyWave.cv.remove(); abyssEmptyWave.host.classList.remove('abyss-empty-wave-host'); abyssEmptyWave = null; }
      return;
    }
    var s = abyssEmptyWave;
    if (!s || s.host !== host || !s.cv.isConnected) {
      if (s) { cancelAnimationFrame(s.raf); s.cv.remove(); s.host.classList.remove('abyss-empty-wave-host'); }
      var cv = document.createElement('canvas'); cv.className = 'abyss-empty-wave-cv'; cv.setAttribute('aria-hidden', 'true');
      var ctx = cv.getContext('2d'); if (!ctx) return;
      host.classList.add('abyss-empty-wave-host'); host.prepend(cv);
      s = abyssEmptyWave = { host: host, cv: cv, ctx: ctx, raf: 0, mx: -999, my: -999 };
    }
    cancelAnimationFrame(s.raf); s.raf = 0;
    var w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight), dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    s.rect = null;
    s.cv.width = Math.floor(w * dpr); s.cv.height = Math.floor(h * dpr); s.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    function draw(ms) {
      s.raf = 0;
      if (abyssEmptyWave !== s || getApp()?.banks?.length) { syncEmptyWave(); return; }
      var t = ms * 0.0015, ctx = s.ctx, rgb = document.body.dataset.theme === 'dark' ? '99,164,255' : '37,99,199';
      ctx.clearRect(0, 0, w, h);
      for (var y = 11; y < h; y += 22) for (var x = 11; x < w; x += 22) {
        var wave = Math.sin(x * 0.022 + t) * Math.cos(y * 0.028 - t * 0.7);
        var boost = Math.max(0, 1 - Math.hypot(x - s.mx, y - s.my) / 140);
        var rad = 1.4 + Math.max(0, wave) * 2.1 + boost * 3.0;
        var alpha = 0.16 + Math.max(0, wave) * 0.34 + boost * 0.5;
        ctx.fillStyle = 'rgba(' + rgb + ',' + alpha.toFixed(2) + ')';
        ctx.beginPath(); ctx.arc(x, y - boost * 5, rad, 0, Math.PI * 2); ctx.fill();
      }
      if (!document.hidden && !isMicroMotionReduced() && host.offsetParent) s.raf = requestAnimationFrame(draw);
    }
    if (!document.hidden) draw(0);
  }

  function initEmptyWave() {
    if (abyssEmptyWaveBound) return;
    abyssEmptyWaveBound = true;
    var shell = $('shell-empty-state');
    if (shell) new MutationObserver(syncEmptyWave).observe(shell, { attributes: true, attributeFilter: ['style'] });
    document.addEventListener('pointermove', function (e) {
      var s = abyssEmptyWave;
      if (!s || !s.host.contains(e.target) || isMicroMotionReduced()) return;
      var r = s.rect || (s.rect = s.cv.getBoundingClientRect());
      s.mx = e.clientX - r.left; s.my = e.clientY - r.top;
    }, { passive: true });
    document.addEventListener('pointerout', function (e) {
      var s = abyssEmptyWave;
      if (s && s.host.contains(e.target) && !s.host.contains(e.relatedTarget)) s.mx = s.my = -999;
    }, { passive: true });
    document.addEventListener('visibilitychange', syncEmptyWave);
    window.addEventListener('resize', function () {
      if (abyssEmptyWave) abyssEmptyWave.rect = null;
      syncEmptyWave();
    }, { passive: true });
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reduced.addEventListener) reduced.addEventListener('change', syncEmptyWave);
    else reduced.addListener(syncEmptyWave);
    syncEmptyWave();
  }
// [分片→ui_refine.js] Liquid Glass 液态玻璃光学折射引擎、滑动指示块、指针光泽｜只改分片；改完 npm run build:ui
  /* ---------------- Liquid Glass 混合光学折射引擎与弹簧微交互 ---------------- */

  var LG_SVG_ID = 'abyss-liquid-glass-svg';
  var LG_REDUCED_MQ = (typeof window !== 'undefined' && window.matchMedia)
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  var LG_FINE_POINTER_MQ = (typeof window !== 'undefined' && window.matchMedia)
    ? window.matchMedia('(hover: hover) and (pointer: fine)')
    : null;

  var lgInitialized = false;
  var lgSvgInjected = false;
  var lgSheenBound = false;
  var lgResizeObserver = null;
  var lgSheenRaf = 0;
  var lgSheenTarget = null;
  var lgSheenPoint = null;
  var lgTravelStates = new WeakMap();

  /**
   * 检测当前内核是否支持 Chromium/Blink 实时 SVG backdrop-filter 光学折射。
   * Safari/WebKit 与 Firefox 会因 url(#filter) 丢弃整条 backdrop-filter，
   * 因此仅在确认 Blink/Chromium 且未开启减弱动态效果时启用 "svg" 模式。
   *
   * 返回:
   *   'svg'（光学折射）或 'css'（纯 CSS 高饱和毛玻璃降级）
   */
  function detectLiquidGlassMode() {
    if (isMicroMotionReduced()) return 'css';
    if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return 'css';
    if (!CSS.supports('backdrop-filter', 'blur(4px)')) return 'css';

    var ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
    // Android / 华为鸿蒙 WebView 及平板壳禁用 SVG feDisplacementMap 实时折射，避免重度掉帧卡顿
    if (
      (typeof document !== 'undefined' && (
        document.documentElement?.dataset?.perfTier === 'mobile' ||
        document.body?.classList?.contains('is-tablet-edition')
      )) ||
      (typeof window !== 'undefined' && (window.AndroidBridge || window.__SecurityEngine)) ||
      /Android|HarmonyOS|OpenHarmony/i.test(ua)
    ) {
      return 'css';
    }
    var isFirefox = /Firefox|FxiOS/i.test(ua);
    var isChromium = Boolean(
      (typeof window !== 'undefined' && window.chrome) ||
      /Chrome|Chromium|Edg|CriOS|Android.*AppleWebKit.*Chrome/i.test(ua)
    );
    var isIOSWebKit = /iPhone|iPad|iPod/i.test(ua) && !/Android/i.test(ua);

    if (isChromium && !isFirefox && !isIOSWebKit && CSS.supports('backdrop-filter', 'url(#lg-test)')) {
      return 'svg';
    }
    return 'css';
  }

  /**
   * 使用圆角矩形有符号距离场（SDF）与 Snell 折射斜率模型，
   * 在离屏 Canvas 上生成 R/G 通道法线位移贴图（PNG DataURL）。
   * 玻璃边缘呈凸透镜式柔和弯折，中心光学区保持零畸变以确保文字清晰可读。
   *
   * 参数:
   *   width: 位移图宽度（像素）
   *   height: 位移图高度（像素）
   *   cornerRatio: 圆角半径占短边一半的比例（0..1）
   *   bevelRatio: 边缘折射倒角带占短边一半的比例（0..0.6）
   *   strength: 折射强度系数（0..1）
   * 返回:
   *   PNG Base64 DataURL；若环境无 Canvas 2D 则返回空字符串
   */
  function buildRefractionMapDataUrl(width, height, cornerRatio, bevelRatio, strength) {
    try {
      var canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      var ctx = canvas.getContext('2d');
      if (!ctx) return '';

      var img = ctx.createImageData(width, height);
      var data = img.data;
      var halfW = width * 0.5;
      var halfH = height * 0.5;
      var minHalf = Math.min(halfW, halfH);
      var radius = Math.max(2, minHalf * cornerRatio);
      var bevel = Math.max(3, minHalf * bevelRatio);
      var bx = halfW - radius;
      var by = halfH - radius;

      for (var y = 0; y < height; y++) {
        var py = (y + 0.5) - halfH;
        var ay = Math.abs(py);
        var qy = ay - by;
        for (var x = 0; x < width; x++) {
          var px = (x + 0.5) - halfW;
          var ax = Math.abs(px);
          var qx = ax - bx;

          // 圆角矩形精确 SDF：内部 < 0，边缘 = 0
          var ox = qx > 0 ? qx : 0;
          var oy = qy > 0 ? qy : 0;
          var outLen = Math.hypot(ox, oy);
          var inMax = Math.max(qx, qy);
          var sdf = outLen + (inMax < 0 ? inMax : 0) - radius;

          var dx = 0;
          var dy = 0;

          if (sdf < 0 && -sdf < bevel) {
            // t = 0 位于玻璃最外缘，t = 1 进入平坦中心区
            var t = -sdf / bevel;
            // 四次平滑凸透镜剖面导数：边缘折射显著，向内平滑归零
            var u = 1 - t;
            var slope = u * u * (3 - 2 * u) * strength;

            // 计算指向玻璃内部的单位法向量
            var nx = 0;
            var ny = 0;
            if (qx > 0 && qy > 0 && outLen > 1e-5) {
              nx = (px >= 0 ? -1 : 1) * (qx / outLen);
              ny = (py >= 0 ? -1 : 1) * (qy / outLen);
            } else if (qx > qy) {
              nx = px >= 0 ? -1 : 1;
            } else {
              ny = py >= 0 ? -1 : 1;
            }

            // 轻微向中心汇聚的透镜放大感
            dx = nx * slope;
            dy = ny * slope;
          }

          var idx = (y * width + x) * 4;
          data[idx] = Math.max(0, Math.min(255, Math.round(128 + dx * 126)));
          data[idx + 1] = Math.max(0, Math.min(255, Math.round(128 + dy * 126)));
          data[idx + 2] = 128;
          data[idx + 3] = 255;
        }
      }

      ctx.putImageData(img, 0, 0);
      return canvas.toDataURL('image/png');
    } catch (_) {
      return '';
    }
  }

  /**
   * 注入全局离屏 SVG 光学滤镜定义（仅生成一次，零动画循环，零内存增长）。
   * 注意：SVG 不可使用 display:none，否则 Chromium 无法解析 backdrop-filter: url(#id)。
   */
  function ensureLiquidGlassFilters() {
    if (lgSvgInjected || !document.body) return;
    if ($(LG_SVG_ID)) {
      lgSvgInjected = true;
      return;
    }

    var pillMap = buildRefractionMapDataUrl(128, 48, 0.96, 0.34, 0.92);
    var dockMap = buildRefractionMapDataUrl(192, 56, 0.88, 0.28, 0.86);
    var panelMap = buildRefractionMapDataUrl(128, 96, 0.36, 0.18, 0.62);
    if (!pillMap || !dockMap || !panelMap) return;

    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.id = LG_SVG_ID;
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'lg-svg-defs');

    function makeFilter(id, mapUrl, scale, blurStd) {
      var filter = document.createElementNS(ns, 'filter');
      filter.id = id;
      filter.setAttribute('x', '0%');
      filter.setAttribute('y', '0%');
      filter.setAttribute('width', '100%');
      filter.setAttribute('height', '100%');
      filter.setAttribute('color-interpolation-filters', 'sRGB');

      var feBlur = document.createElementNS(ns, 'feGaussianBlur');
      feBlur.setAttribute('in', 'SourceGraphic');
      feBlur.setAttribute('stdDeviation', String(blurStd));
      feBlur.setAttribute('edgeMode', 'duplicate');
      feBlur.setAttribute('result', 'lgSoft');

      var feImg = document.createElementNS(ns, 'feImage');
      feImg.setAttribute('href', mapUrl);
      feImg.setAttribute('preserveAspectRatio', 'none');
      feImg.setAttribute('x', '0%');
      feImg.setAttribute('y', '0%');
      feImg.setAttribute('width', '100%');
      feImg.setAttribute('height', '100%');
      feImg.setAttribute('result', 'lgMap');

      var feDisp = document.createElementNS(ns, 'feDisplacementMap');
      feDisp.setAttribute('in', 'lgSoft');
      feDisp.setAttribute('in2', 'lgMap');
      feDisp.setAttribute('scale', String(scale));
      feDisp.setAttribute('xChannelSelector', 'R');
      feDisp.setAttribute('yChannelSelector', 'G');

      filter.appendChild(feBlur);
      filter.appendChild(feImg);
      filter.appendChild(feDisp);
      return filter;
    }

    var defs = document.createElementNS(ns, 'defs');
    defs.appendChild(makeFilter('lg-refract-pill', pillMap, 11, 0.45));
    defs.appendChild(makeFilter('lg-refract-dock', dockMap, 13, 0.55));
    defs.appendChild(makeFilter('lg-refract-panel', panelMap, 8, 0.35));
    svg.appendChild(defs);
    document.body.appendChild(svg);
    lgSvgInjected = true;
  }

  /**
   * 同步容器内的「Travel」液态玻璃流体透镜滑块位置，并在切换时施加短暂弹簧拉伸。
   *
   * 参数:
   *   container: 分段条容器（如 .abyss-tabbar 或 .settings-theme-seg）
   *   activeSelector: 当前激活子项选择器
   *   animate: 是否触发切页流体形变动画（首次定位传 false）
   */
  function syncLiquidTravelPill(container, activeSelector, animate) {
    if (!container) return;
    var active = container.querySelector(activeSelector);
    var pill = container.querySelector(':scope > .lg-travel-pill');

    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'lg-travel-pill';
      pill.setAttribute('aria-hidden', 'true');
      container.insertBefore(pill, container.firstChild);
    }

    if (!active || container.offsetWidth === 0 || active.offsetWidth === 0) {
      var pending = lgTravelStates.get(pill);
      cancelAnimationFrame(pending?.frame);
      clearTimeout(pending?.timer);
      lgTravelStates.delete(pill);
      pill.classList.remove('is-ready', 'is-traveling', 'is-instant');
      return;
    }

    var padY = container.classList.contains('abyss-tabbar') && window.innerWidth <= 767 ? 6 : 4;
    var targetX = active.offsetLeft;
    var targetY = active.offsetTop;
    var targetW = active.offsetWidth;
    var targetH = active.offsetHeight;

    // 移动端底栏圆角胶囊内留出均匀液滴边距
    if (container.classList.contains('abyss-tabbar') && window.innerWidth <= 767) {
      targetY = padY;
      targetH = Math.max(40, container.clientHeight - padY * 2);
      targetX = active.offsetLeft + 2;
      targetW = Math.max(48, active.offsetWidth - 4);
    }

    var prevX = parseFloat(pill.dataset.lgX);
    var moved = Number.isFinite(prevX) && Math.abs(prevX - targetX) > 2;
    var allowMotion = animate !== false && !isMicroMotionReduced();

    var width = targetW + 'px';
    var height = targetH + 'px';
    var transform = 'translate3d(' + targetX + 'px, ' + targetY + 'px, 0)';
    var ready = pill.classList.contains('is-ready');
    var oldW = parseFloat(pill.style.width);
    if (!allowMotion && pill.getAnimations) pill.getAnimations().forEach(function (a) { if (a.id === 'lg-width') a.cancel(); });
    // 固定透镜坐标系，宽度变化用 scale 合成，避免窄宽标签切换瞬间跳变。
    if (ready && allowMotion && Number.isFinite(oldW) && oldW > 0 && oldW !== targetW && pill.animate) {
      pill.getAnimations().forEach(function (animation) { if (animation.id === 'lg-width') animation.cancel(); });
      var morph = pill.animate([
        { transform: 'translate3d(' + (Number.isFinite(prevX) ? prevX : targetX) + 'px, ' + targetY + 'px, 0) scaleX(' + oldW / targetW + ')' },
        { transform: transform }
      ], { duration: 220, easing: 'cubic-bezier(.16,1,.3,1)' });
      morph.id = 'lg-width';
    }
    if (ready && pill.style.width === width && pill.style.height === height && pill.style.transform === transform) return;

    var previous = lgTravelStates.get(pill);
    cancelAnimationFrame(previous?.frame);
    clearTimeout(previous?.timer);
    var state = {};
    lgTravelStates.set(pill, state);
    var instant = !ready || !allowMotion;
    var restart = Boolean(previous?.frame || pill.classList.contains('is-traveling'));
    pill.classList.toggle('is-instant', instant);
    pill.classList.remove('is-traveling');
    if (pill.style.width !== width) pill.style.width = width;
    if (pill.style.height !== height) pill.style.height = height;
    if (pill.style.transform !== transform) pill.style.transform = transform;
    pill.dataset.lgX = String(targetX);
    pill.classList.add('is-ready');

    var playTravel = function () {
      state.frame = null;
      if (!pill.isConnected || isMicroMotionReduced()) return;
      pill.classList.add('is-traveling');
      state.timer = setTimeout(function () { pill.classList.remove('is-traveling'); }, 240);
    };
    // 首次定位和重播都给旧样式一个提交帧，避免同步测量触发回流。
    if (instant || (moved && restart)) {
      state.frame = requestAnimationFrame(function () {
        state.frame = requestAnimationFrame(instant ? function () {
          state.frame = null;
          pill.classList.remove('is-instant');
        } : playTravel);
      });
    } else if (moved) {
      playTravel();
    }
  }

  /** 刷新页面中所有支持流体滑块的液态玻璃分段条。 */
  function syncAllLiquidTravelPills(animate) {
    var practice = document.querySelector('.practice-header-capsule .pill-group');
    if (practice) syncLiquidTravelPill(practice, '.pill-btn.active', animate);

    var tabbar = document.querySelector('#abyss-home-view.open .abyss-tabbar');
    if (tabbar && !document.body.classList.contains('is-view-transitioning')) {
      syncLiquidTravelPill(tabbar, '.abyss-tab.is-active', animate);
    }

    document.querySelectorAll('#settings-drawer-overlay.open .settings-theme-seg').forEach(function (seg) {
      syncLiquidTravelPill(seg, '.settings-theme-opt[aria-pressed="true"], .settings-theme-opt.active', animate);
    });
  }

  /**
   * 绑定桌面端指针追踪镜面高光（单事件委托 + rAF 节流，移出即停，零常驻开销）。
   */
  function bindLiquidPointerSheen() {
    if (lgSheenBound || !document.addEventListener) return;
    lgSheenBound = true;

    var SHEEN_SELECTOR = [
      '#abyss-home-view .abyss-hero',
      '#abyss-home-view .abyss-quick-btn',
      '#abyss-home-view .abyss-panel-card',
      '#abyss-home-view .abyss-tabbar',
      '#abyss-home-view .abyss-home-icon-btn',
      '#abyss-home-view .abyss-back-practice-btn',
      '#abyss-home-view .abyss-resume-card',
      '#abyss-home-view .abyss-import-pill',
      '#practice-main #card-container #options-list .option-item',
      '.practice-header-capsule .pill-group',
      '#exam-setup-modal .abyss-exam-tabs',
      '#vocab-modal-overlay .vocab-tabs-nav',
      '.bottom-dock-inner',
      '.bottom-dock-inner .dock-nav-btn.next-btn',
      '#abyss-cmdk-trigger',
      '.header-view-dropdown'
    ].join(', ');

    var lgSheenRect = null;

    function clearSheenRect() {
      lgSheenRect = null;
    }

    window.addEventListener('resize', clearSheenRect, { passive: true });
    document.addEventListener('scroll', clearSheenRect, { passive: true, capture: true });

    function flushSheen() {
      lgSheenRaf = 0;
      var el = lgSheenTarget;
      var pt = lgSheenPoint;
      if (!el || !pt || !el.isConnected) return;
      var rect = lgSheenRect || (lgSheenRect = el.getBoundingClientRect());
      if (!rect.width || !rect.height) return;
      var rx = Math.max(0, Math.min(100, ((pt.x - rect.left) / rect.width) * 100));
      var ry = Math.max(0, Math.min(100, ((pt.y - rect.top) / rect.height) * 100));
      el.style.setProperty('--lg-mx', rx.toFixed(1) + '%');
      el.style.setProperty('--lg-my', ry.toFixed(1) + '%');
    }

    document.addEventListener('pointermove', function (e) {
      if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      if (isMicroMotionReduced()) return;
      if (LG_FINE_POINTER_MQ && !LG_FINE_POINTER_MQ.matches) return;
      var target = e.target && e.target.closest ? e.target.closest(SHEEN_SELECTOR) : null;
      if (!target) {
        if (lgSheenTarget) {
          lgSheenTarget.classList.remove('lg-sheen-active');
          lgSheenTarget = null;
          lgSheenRect = null;
        }
        return;
      }
      if (lgSheenTarget !== target) {
        if (lgSheenTarget) lgSheenTarget.classList.remove('lg-sheen-active');
        lgSheenTarget = target;
        lgSheenRect = null;
        lgSheenTarget.classList.add('lg-sheen-active');
      }
      lgSheenPoint = { x: e.clientX, y: e.clientY };
      if (!lgSheenRaf) {
        lgSheenRaf = requestAnimationFrame(flushSheen);
      }
    }, { passive: true });

    document.addEventListener('pointerleave', function () {
      if (lgSheenTarget) {
        lgSheenTarget.classList.remove('lg-sheen-active');
        lgSheenTarget = null;
        lgSheenRect = null;
      }
    }, { passive: true });
  }

  /** 根据硬件/系统偏好，同步液态玻璃混合引擎状态。 */
  function syncLiquidGlassEngine(animateTravel) {
    var mode = detectLiquidGlassMode();
    if (document.documentElement) {
      document.documentElement.setAttribute('data-lg-refract', mode);
    }
    if (mode === 'svg') {
      ensureLiquidGlassFilters();
    }
    if (document.documentElement?.dataset?.perfTier !== 'mobile') {
      bindLiquidPointerSheen();
    }
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(function () {
        syncAllLiquidTravelPills(animateTravel === true);
      });
    } else {
      syncAllLiquidTravelPills(animateTravel === true);
    }
  }

  /** 初始化液态玻璃引擎监听（视口尺寸变化、减弱动态切换、设置抽屉打开同步）。 */
  function initLiquidGlassEngine() {
    if (lgInitialized) {
      syncLiquidGlassEngine(false);
      return;
    }
    lgInitialized = true;
    syncLiquidGlassEngine(false);

    var lgResizeRaf = 0;
    function scheduleLiquidTravelPillSync() {
      if (lgResizeRaf) return;
      lgResizeRaf = requestAnimationFrame(function () {
        lgResizeRaf = 0;
        syncAllLiquidTravelPills(false);
      });
    }

    window.addEventListener('resize', scheduleLiquidTravelPillSync, { passive: true });

    if (LG_REDUCED_MQ) {
      var onMotionChange = function () { syncLiquidGlassEngine(false); };
      if (LG_REDUCED_MQ.addEventListener) LG_REDUCED_MQ.addEventListener('change', onMotionChange);
      else if (LG_REDUCED_MQ.addListener) LG_REDUCED_MQ.addListener(onMotionChange);
    }

    // 观察筛选状态而非点击，兼容快捷键、空列表和程序切换；只观察按钮 class。
    var practice = document.querySelector('.practice-header-capsule .pill-group');
    if (practice && typeof MutationObserver === 'function') {
      var practiceFrame = 0;
      var practiceObserver = new MutationObserver(function () {
        if (practiceFrame) return;
        practiceFrame = requestAnimationFrame(function () {
          practiceFrame = 0;
          syncLiquidTravelPill(practice, '.pill-btn.active', true);
        });
      });
      practice.querySelectorAll('.pill-btn').forEach(function (button) {
        practiceObserver.observe(button, { attributes: true, attributeFilter: ['class'] });
      });
    }

    // 监听设置抽屉内主题/选项分段切换点击，同步其滑块
    var settingsOverlay = $('settings-drawer-overlay');
    if (settingsOverlay) {
      settingsOverlay.addEventListener('click', function (e) {
        var seg = e.target && e.target.closest ? e.target.closest('.settings-theme-seg') : null;
        if (seg) {
          requestAnimationFrame(function () {
            syncLiquidTravelPill(seg, '.settings-theme-opt[aria-pressed="true"], .settings-theme-opt.active', true);
          });
        }
      });
    }

    if (typeof ResizeObserver === 'function' && document.documentElement?.dataset?.perfTier !== 'mobile') {
      lgResizeObserver = new ResizeObserver(scheduleLiquidTravelPillSync);
      var tabbar = document.querySelector('#abyss-home-view .abyss-tabbar');
      if (tabbar) lgResizeObserver.observe(tabbar);
      if (practice) lgResizeObserver.observe(practice);
    }
  }
// [分片→ui_refine.js] 微交互引擎：动效档位、数字滚动、分段滑块、里程碑反馈、进度条、桌面气泡提示｜只改分片；改完 npm run build:ui
  /* ---------------- 克制微交互与门面质感引擎（Number Ticker / 滑动指示块 / 里程碑微反馈） ---------------- */

  var MM_REDUCED_MQ = (typeof window !== 'undefined' && window.matchMedia)
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

  var mmInitialized = false;
  var mmTickerRafs = typeof WeakMap === 'function' ? new WeakMap() : null;
  var mmTickerLastValues = Object.create(null);
  var mmSegLastRects = Object.create(null);
  var mmSegResizeObserver = null;
  var mmMilestoneLastAt = 0;
  var mmLastWrongCount = -1;
  var mmExamResultOpen = false;

  var MOTION_LEVEL_KEY = 'quiz_motion_level';

  function loadMotionLevel() {
    return document.documentElement.getAttribute('data-motion') || 'full';
  }

  function motionControls() {
    return '<div class="motion-controls" role="group" aria-label="动效强度">' +
      ['full','reduced','off'].map(function (level, i) {
        return '<button type="button" data-motion-level="' + level + '" aria-pressed="' +
          (loadMotionLevel() === level) + '">' + ['标准','克制','关闭'][i] + '</button>';
      }).join('') + '</div>';
  }

  function applyMotionLevel(level, persist, notify) {
    if (!['full','reduced','off'].includes(level)) level = 'full';
    document.documentElement.setAttribute('data-motion', level);
    if (persist) {
      try { localStorage.setItem(MOTION_LEVEL_KEY, level); } catch (_) {}
    }
    document.querySelectorAll('[data-motion-level]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(btn.dataset.motionLevel === level));
    });
    if (level !== 'full') {
      document.querySelectorAll('.abyss-milestone-canvas').forEach(el => el.remove());
      document.querySelectorAll('.mm-spot-on').forEach(el => el.classList.remove('mm-spot-on'));
    }
    if (abyssAurora) syncAbyssAurora();
    if (abyssEmptyWaveBound) syncEmptyWave();
    if (persist) syncLiquidGlassEngine(false);
    getApp()?.refreshToastMotion?.();
    if (notify) getApp()?.showToast('动效强度已更新');
    return level;
  }

  function isMicroMotionReduced() {
    try {
      return Boolean(MM_REDUCED_MQ && MM_REDUCED_MQ.matches) || loadMotionLevel() !== 'full';
    } catch (_) {
      return false;
    }
  }

  /**
   * 获取或创建元素开头的文本节点，以便在不破坏尾部 <small> 单位标签的前提下滚动数字。
   *
   * 参数:
   *   el: 目标数字容器元素
   * 返回:
   *   用于写入数值的首个 Text 节点
   */
  function ensureLeadingTextNode(el) {
    if (!el) return null;
    if (el.firstChild && el.firstChild.nodeType === 3) {
      return el.firstChild;
    }
    var node = document.createTextNode('');
    el.insertBefore(node, el.firstChild);
    return node;
  }

  /**
   * 格式化滚动中的数字字符串，支持整数、固定小数位及后缀。
   *
   * 参数:
   *   val: 当前插值数值
   *   decimals: 保留小数位数
   *   suffix: 文本后缀（如 '%'、'天'）
   * 返回:
   *   格式化后的文本
   */
  function formatTickerValue(val, decimals, suffix) {
    var numStr = decimals > 0 ? val.toFixed(decimals) : String(Math.round(val));
    return suffix ? (numStr + suffix) : numStr;
  }

  /**
   * 为门面页 KPI / 模考分数执行克制流畅的数字滚动（Number Ticker）。
   * 仅在显示值变化时写入文本节点，支持打断和减少动态效果。
   *
   * 参数:
   *   el: 承载数字的元素
   *   target: 目标数值（有限数字）
   *   options: 可选配置 { key, from, duration, decimals, suffix, forceFromZero }
   */
  function animateNumberTicker(el, target, options) {
    if (!el || !Number.isFinite(target)) return;
    var opts = options || {};
    var key = opts.key || '';
    var decimals = Number.isInteger(opts.decimals) && opts.decimals > 0 ? opts.decimals : 0;
    var suffix = typeof opts.suffix === 'string' ? opts.suffix : '';
    var duration = Number.isFinite(opts.duration) ? opts.duration : 240;
    var onFrame = typeof opts.onFrame === 'function' ? opts.onFrame : null;

    if (mmTickerRafs) {
      var prevRaf = mmTickerRafs.get(el);
      if (prevRaf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(prevRaf);
      }
      mmTickerRafs.delete(el);
    }

    var textNode = ensureLeadingTextNode(el);
    if (!textNode) return;

    var hasPrev = Boolean(key && Object.prototype.hasOwnProperty.call(mmTickerLastValues, key));
    var prevVal = hasPrev ? mmTickerLastValues[key] : null;
    var startVal = opts.forceFromZero
      ? 0
      : (Number.isFinite(opts.from) ? opts.from : (hasPrev ? prevVal : 0));

    if (key) mmTickerLastValues[key] = target;

    // 数值未变化、减弱动态或不支持 rAF 时直接落定终态
    if (
      isMicroMotionReduced() ||
      typeof requestAnimationFrame !== 'function' ||
      Math.abs(target - startVal) < (decimals > 0 ? 0.05 : 1)
    ) {
      textNode.nodeValue = formatTickerValue(target, decimals, suffix);
      if (onFrame) onFrame(target);
      return;
    }

    var startTime = 0;
    var display = formatTickerValue(startVal, decimals, suffix);
    if (textNode.nodeValue !== display) textNode.nodeValue = display;
    if (onFrame) onFrame(startVal);

    function step(ts) {
      if (!el.isConnected) {
        if (mmTickerRafs) mmTickerRafs.delete(el);
        return;
      }
      if (!startTime) startTime = ts;
      var elapsed = ts - startTime;
      var progress = isMicroMotionReduced() ? 1 : Math.min(1, elapsed / duration);
      // ease-out-cubic：起步利落、收尾稳重
      var eased = 1 - Math.pow(1 - progress, 3);
      var current = progress < 1 ? startVal + (target - startVal) * eased : target;
      var nextDisplay = formatTickerValue(current, decimals, suffix);
      if (display !== nextDisplay) {
        display = nextDisplay;
        textNode.nodeValue = display;
      }
      if (onFrame) onFrame(current);
      if (progress < 1) {
        var nextId = requestAnimationFrame(step);
        if (mmTickerRafs) mmTickerRafs.set(el, nextId);
      } else if (mmTickerRafs) {
        mmTickerRafs.delete(el);
      }
    }

    var rafId = requestAnimationFrame(step);
    if (mmTickerRafs) mmTickerRafs.set(el, rafId);
  }

  /**
   * 同步大厅首页驾驶舱 KPI 与「我的」总览指标的数字滚动。
   * 同一数值无变化时不重复从 0 播放，仅在首次打开或数值发生真实变化时平滑滚动。
   *
   * 参数:
   *   freshEntry: 是否刚打开大厅（true 时对关键 KPI 做一次从 0 起步的轻盈入场读数）
   */
  function syncAbyssHomeTickers(freshEntry) {
    var view = $('abyss-home-view');
    if (!view || !view.classList.contains('open')) return;

    if (abyssActiveTab === 'today') {
      var ansB = view.querySelector('#abyss-kpi-answered b');
      if (ansB) {
        var ansVal = parseInt((ansB.firstChild && ansB.firstChild.nodeValue) || '', 10);
        if (Number.isFinite(ansVal)) {
          animateNumberTicker(ansB, ansVal, {
            key: 'home-kpi-answered',
            duration: 240,
            forceFromZero: Boolean(freshEntry)
          });
        }
      }
      var accB = view.querySelector('#abyss-kpi-acc b');
      if (accB) {
        var accRaw = (accB.firstChild && accB.firstChild.nodeValue) || '';
        var accVal = parseInt(accRaw, 10);
        if (Number.isFinite(accVal)) {
          animateNumberTicker(accB, accVal, {
            key: 'home-kpi-acc',
            duration: 240,
            forceFromZero: Boolean(freshEntry)
          });
        }
      }
      var streakB = view.querySelector('#abyss-kpi-streak b');
      if (streakB) {
        var streakVal = parseInt((streakB.firstChild && streakB.firstChild.nodeValue) || '', 10);
        if (Number.isFinite(streakVal)) {
          animateNumberTicker(streakB, streakVal, {
            key: 'home-kpi-streak',
            duration: 220,
            forceFromZero: Boolean(freshEntry)
          });
        }
      }
      return;
    }
  }

  /**
   * 同步模考成绩单分数与关键统计的数字滚动，并在首次交卷及格时触发克制里程碑反馈。
   */

  function syncExamAwardRing(host, score) {
    if (!host) return;
    var svg = host.querySelector('.exam-award-ring');
    if (!svg) {
      host.insertAdjacentHTML('afterbegin', '<svg class="exam-award-ring" viewBox="0 0 160 160" aria-hidden="true"><defs><linearGradient id="exam-award-gradient" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="var(--gold)"/><stop offset="50%" stop-color="var(--primary)"/><stop offset="100%" stop-color="#63a4ff"/></linearGradient></defs><circle class="exam-award-track" cx="80" cy="80" r="72"/><circle class="exam-award-arc" cx="80" cy="80" r="72" pathLength="100"/></svg>');
      svg = host.querySelector('.exam-award-ring');
    }
    host.classList.add('has-award-ring');
    var arc = svg.querySelector('.exam-award-arc'), target = String(100 - Math.max(0, Math.min(100, score)));
    arc.style.transition = 'none'; arc.style.strokeDashoffset = isMicroMotionReduced() ? target : '100';
    if (!isMicroMotionReduced()) {
      arc.getBoundingClientRect();
      requestAnimationFrame(function () {
        arc.style.transition = 'stroke-dashoffset 950ms cubic-bezier(0.16, 1, 0.3, 1)';
        arc.style.strokeDashoffset = target;
      });
    }
  }

  function celebrateExamAward(host) {
    if (!host || isMicroMotionReduced()) return;
    host.querySelectorAll('.exam-award-spark').forEach(function (el) { el.remove(); });
    for (var i = 0; i < 20; i++) {
      var spark = document.createElement('span'), angle = Math.PI * 2 * i / 20 + Math.random() * 0.2, distance = 70 + Math.random() * 90;
      spark.className = 'exam-award-spark'; spark.setAttribute('aria-hidden', 'true');
      spark.style.background = ['var(--gold)', 'var(--primary)', 'var(--optic-chroma)', 'var(--success)'][i % 4];
      spark.style.setProperty('--spark-x', Math.cos(angle) * distance + 'px');
      spark.style.setProperty('--spark-y', Math.sin(angle) * distance + 'px');
      host.appendChild(spark);
      setTimeout((function (el) { return function () { el.remove(); }; })(spark), 950);
    }
  }

  function syncExamResultMotion() {
    var screen = $('exam-result-screen');
    if (!screen || !screen.classList.contains('open')) return;

    var scoreEl = $('exam-score-num');
    var scoreCircle = $('exam-score-circle');
    var app = getApp();
    var session = app && app.examSession ? app.examSession : null;
    var scoreVal = scoreEl ? parseFloat(String(scoreEl.textContent || '').trim()) : NaN;
    var decimals = (scoreEl && /\.\d+/.test(String(scoreEl.textContent || '').trim())) ? 1 : 0;

    syncExamAwardRing(scoreCircle, scoreVal);
    $('exam-review-wrong-btn')?.classList.add('cta-glint');
    if (scoreEl && Number.isFinite(scoreVal)) {
      animateNumberTicker(scoreEl, scoreVal, {
        key: 'exam-score-' + Date.now(),
        duration: 900,
        decimals: decimals,
        forceFromZero: true,
        onFrame: scoreCircle ? function (cur) {
          scoreCircle.style.setProperty('--exam-score-pct', String(Math.max(0, Math.min(100, cur))));
        } : null
      });
    }

    // 同步模考成绩单行动区主次 CTA 层级：有错题/未答时聚焦「只看错题与未答」，满分全对时聚焦「完成并返回练习」
    var actionsBox = screen.querySelector('.exam-result-actions');
    if (actionsBox) {
      var wrongCnt = parseInt((($('exam-stat-wrong') && $('exam-stat-wrong').textContent) || '0').trim(), 10) || 0;
      var blankCnt = parseInt((($('exam-stat-blank') && $('exam-stat-blank').textContent) || '0').trim(), 10) || 0;
      var hasWrongFocus = (wrongCnt + blankCnt) > 0;
      actionsBox.classList.toggle('is-wrong-priority', hasWrongFocus);
      actionsBox.classList.toggle('is-perfect-priority', !hasWrongFocus);
    }

    ['exam-stat-correct', 'exam-stat-wrong', 'exam-stat-blank'].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      var val = parseInt((el.textContent || '').trim(), 10);
      if (Number.isFinite(val)) {
        animateNumberTicker(el, val, {
          key: id + '-' + Date.now(),
          duration: 240,
          forceFromZero: true
        });
      }
    });

    // 同步成绩单筛选标签滑动块
    var tabs = $('exam-result-list-tabs');
    if (tabs) {
      requestAnimationFrame(function () {
        syncUniversalSegSlider(tabs, '.exam-result-list-tab.active', 'exam-result-tabs', false);
      });
    }

    // 仅在当次真实交卷且达到及格线（≥60 分）时触发单次克制微反馈
    if (
      Number.isFinite(scoreVal) &&
      scoreVal >= 60 &&
      session && !session.isHistoryReplay && !session.isHistoryAggregate
    ) {
      if (!session._awardPlayed) {
        session._awardPlayed = true;
        celebrateExamAward(scoreCircle);
      }
    }
  }

  /**
   * 同步单个分段控件内的共享滑动指示块（仅过渡 transform 与 opacity）。
   * 兼容重绘场景：若容器刚被重新渲染，会先落到上一次记录的按钮几何位置，再平滑滑向新激活项。
   *
   * 参数:
   *   container: 分段条容器元素
   *   activeSelector: 激活态子项选择器
   *   groupKey: 用于跨重绘记忆上一次滑块几何位置的分组键
   *   animate: 是否播放滑动过渡（首次定位传 false）
   */
  function syncUniversalSegSlider(container, activeSelector, groupKey, animate) {
    if (!container) return;

    // 苹果液态玻璃风格下，大厅主导航与设置分段条交由液态玻璃 Travel 滑块独占，避免双滑块叠层
    var ownedByLiquid = (
      container.classList.contains('abyss-tabbar') ||
      container.classList.contains('settings-theme-seg')
    );

    var slider = container.querySelector(':scope > .abyss-seg-slider');
    if (ownedByLiquid) {
      if (slider) slider.classList.remove('is-ready');
      container.classList.remove('has-seg-slider');
      return;
    }

    var active = container.querySelector(activeSelector);
    if (!slider) {
      slider = document.createElement('span');
      slider.className = 'abyss-seg-slider';
      slider.setAttribute('aria-hidden', 'true');
      container.insertBefore(slider, container.firstChild);
    }

    if (!active || container.offsetWidth === 0 || active.offsetWidth === 0) {
      slider.classList.remove('is-ready');
      container.classList.remove('has-seg-slider');
      return;
    }

    var targetX = active.offsetLeft;
    var targetY = active.offsetTop;
    var targetW = active.offsetWidth;
    var targetH = active.offsetHeight;

    // 移动端大厅底栏为三等分固定高度，滑块上下左右留出柔和内边距
    if (container.classList.contains('abyss-tabbar') && window.innerWidth <= 767) {
      var padY = 6;
      targetY = padY;
      targetH = Math.max(40, container.clientHeight - padY * 2);
      targetX = active.offsetLeft + 3;
      targetW = Math.max(48, active.offsetWidth - 6);
    }

    var nextRect = { x: targetX, y: targetY, w: targetW, h: targetH };
    var prevRect = groupKey ? mmSegLastRects[groupKey] : null;
    var allowMotion = animate !== false && !isMicroMotionReduced();
    var isFreshSlider = !slider.classList.contains('is-ready');

    if (isFreshSlider && prevRect && allowMotion && !isMobilePerfTier() &&
      (Math.abs(prevRect.x - targetX) > 1 || Math.abs(prevRect.y - targetY) > 1)) {
      // 容器刚被重新 innerHTML 渲染：先瞬移到旧坐标，下一帧再滑向新坐标
      slider.classList.add('is-instant');
      slider.style.width = prevRect.w + 'px';
      slider.style.height = prevRect.h + 'px';
      slider.style.transform = 'translate3d(' + prevRect.x + 'px, ' + prevRect.y + 'px, 0)';
      slider.classList.add('is-ready');
      container.classList.add('has-seg-slider');
      void slider.offsetWidth;
      slider.classList.remove('is-instant');
      slider.style.width = targetW + 'px';
      slider.style.height = targetH + 'px';
      slider.style.transform = 'translate3d(' + targetX + 'px, ' + targetY + 'px, 0)';
    } else {
      if (isFreshSlider || !allowMotion) {
        slider.classList.add('is-instant');
      } else {
        slider.classList.remove('is-instant');
      }
      slider.style.width = targetW + 'px';
      slider.style.height = targetH + 'px';
      slider.style.transform = 'translate3d(' + targetX + 'px, ' + targetY + 'px, 0)';
      slider.classList.add('is-ready');
      container.classList.add('has-seg-slider');
    }

    if (groupKey) {
      mmSegLastRects[groupKey] = nextRect;
    }
  }

  /**
   * 同步当前界面中全部支持共享滑动指示块的分段控件。
   *
   * 参数:
   *   animate: 是否播放滑动过渡
   */
  function syncAllUniversalSegSliders(animate) {
    var homeView = $('abyss-home-view');
    if (homeView && homeView.classList.contains('open')) {
      var tabbar = homeView.querySelector('.abyss-tabbar');
      if (tabbar && !document.body.classList.contains('is-view-transitioning')) {
        syncUniversalSegSlider(tabbar, '.abyss-tab.is-active', 'home-tabbar', animate);
      }

      var themeSeg = homeView.querySelector('.abyss-theme-cards');
      if (themeSeg) syncUniversalSegSlider(themeSeg, '.abyss-theme-card.is-active', 'mine-theme', animate);

      var fontSeg = homeView.querySelector('.abyss-font-seg');
      if (fontSeg) syncUniversalSegSlider(fontSeg, 'button.is-active', 'mine-font', animate);
    }

    var settingsOverlay = $('settings-drawer-overlay');
    if (settingsOverlay && settingsOverlay.classList.contains('open')) {
      settingsOverlay.querySelectorAll('.settings-theme-seg').forEach(function (seg, idx) {
        var segKey = 'settings-seg-' + (seg.id || idx);
        syncUniversalSegSlider(seg, '.settings-theme-opt[aria-pressed="true"], .settings-theme-opt.active', segKey, animate);
      });
    }

    var historyTabs = $('exam-history-filters');
    if (historyTabs && $('exam-setup-modal')?.classList.contains('open')) {
      syncUniversalSegSlider(historyTabs, '[data-history-filter].active', 'exam-history-filters', animate);
    }

    var examTabs = $('exam-result-list-tabs');
    if (examTabs && $('exam-result-screen')?.classList.contains('open')) {
      syncUniversalSegSlider(examTabs, '.exam-result-list-tab.active', 'exam-result-tabs', animate);
    }
  }

  /**
   * 从当前主题 CSS 变量读取里程碑粒子语义色（确保明暗主题和谐一致，不硬编码刺眼霓虹色）。
   *
   * 参数:
   *   tone: 'success' | 'gold' | 'primary'
   * 返回:
   *   合法颜色字符串数组
   */
  function resolveMilestoneColors(tone) {
    var fallback = ['var(--primary)', 'var(--success)', 'var(--gold)'];
    if (typeof window === 'undefined' || typeof getComputedStyle !== 'function' || !document.body) {
      return fallback;
    }
    var cs = getComputedStyle(document.body);
    var cPrimary = (cs.getPropertyValue('--primary') || '').trim() || fallback[0];
    var cSuccess = (cs.getPropertyValue('--success') || '').trim() || fallback[1];
    var cGold = (cs.getPropertyValue('--gold') || '').trim() || fallback[2];
    if (tone === 'gold') return [cGold, cPrimary, cSuccess];
    if (tone === 'success') return [cSuccess, cGold, cPrimary];
    return [cPrimary, cSuccess, cGold];
  }

  /**
   * 触发单次极克制的「目标达成」微反馈：
   *   1) 可选锚点元素播放一次 560ms 极细光环脉冲（仅 transform + opacity）；
   *   2) 离屏一次性 Canvas 播撒 16 枚主题语义几何微粒（640ms 后自动销毁，零常驻开销）。
   *
   * 参数:
   *   options: 可选配置 { anchor, tone }
   */
  function triggerMilestoneMicroFx(options) {
    if (isMicroMotionReduced() || typeof document === 'undefined' || !document.body) return;
    var now = Date.now();
    if (now - mmMilestoneLastAt < 1500) return;
    mmMilestoneLastAt = now;

    var opts = options || {};
    var anchor = opts.anchor && opts.anchor.isConnected ? opts.anchor : null;

    // 1. 锚点极细光环单次脉冲
    if (anchor && anchor.classList) {
      anchor.classList.remove('abyss-milestone-pulse');
      void anchor.offsetWidth;
      anchor.classList.add('abyss-milestone-pulse');
      setTimeout(function () {
        if (anchor && anchor.classList) anchor.classList.remove('abyss-milestone-pulse');
      }, 620);
    }

    // 2. 一次性极简几何粒子（640ms 自动销毁）
    if (typeof requestAnimationFrame !== 'function') return;
    if (opts.particles !== true) return;
    var canvas = null;
    var ctx = null;
    try {
      canvas = document.createElement('canvas');
      ctx = canvas.getContext('2d');
    } catch (_) {
      return;
    }
    if (!canvas || !ctx) return;

    var vw = Math.max(320, window.innerWidth || 390);
    var vh = Math.max(320, window.innerHeight || 700);
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.className = 'abyss-milestone-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    document.body.appendChild(canvas);

    var originX = vw * 0.5;
    var originY = vh * 0.34;
    if (anchor && typeof anchor.getBoundingClientRect === 'function') {
      var rect = anchor.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        originX = rect.left + rect.width * 0.5;
        originY = rect.top + rect.height * 0.48;
      }
    }

    var palette = resolveMilestoneColors(opts.tone || 'success');
    var particles = [];
    var count = 16;
    for (var i = 0; i < count; i++) {
      var angle = (-Math.PI * 0.88) + (Math.PI * 0.76) * (i / (count - 1)) + ((i % 2 === 0 ? 1 : -1) * 0.08);
      var speed = 95 + (i % 4) * 32;
      particles.push({
        x: originX,
        y: originY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 30,
        size: 3.5 + (i % 3) * 1.4,
        rot: (i * 0.7) % Math.PI,
        vrot: (i % 2 === 0 ? 1 : -1) * 4.2,
        shape: i % 3, // 0: 细胶囊, 1: 菱形, 2: 圆点
        color: palette[i % palette.length]
      });
    }

    var DURATION = 640;
    var startTs = 0;

    function drawFrame(ts) {
      if (!canvas.isConnected) return;
      if (!startTs) startTs = ts;
      var elapsed = ts - startTs;
      var t = Math.min(1, elapsed / DURATION);
      var dtSec = elapsed / 1000;

      ctx.clearRect(0, 0, vw, vh);
      var alpha = t < 0.2 ? (t / 0.2) : Math.pow(1 - (t - 0.2) / 0.8, 1.6);

      for (var k = 0; k < particles.length; k++) {
        var p = particles[k];
        // 柔和阻尼 + 轻微重力，避免杂乱乱飞
        var drag = 1 - t * 0.42;
        var px = p.x + p.vx * dtSec * drag;
        var py = p.y + p.vy * dtSec * drag + 160 * dtSec * dtSec;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(0.88, alpha * 0.88));
        ctx.translate(px, py);
        ctx.rotate(p.rot + p.vrot * dtSec);
        ctx.fillStyle = p.color;
        if (p.shape === 0) {
          ctx.fillRect(-p.size * 0.9, -p.size * 0.32, p.size * 1.8, p.size * 0.64);
        } else if (p.shape === 1) {
          ctx.beginPath();
          ctx.moveTo(0, -p.size * 0.72);
          ctx.lineTo(p.size * 0.72, 0);
          ctx.lineTo(0, p.size * 0.72);
          ctx.lineTo(-p.size * 0.72, 0);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.46, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      if (t < 1) {
        requestAnimationFrame(drawFrame);
      } else if (canvas.parentNode) {
        canvas.parentNode.removeChild(canvas);
      }
    }

    requestAnimationFrame(drawFrame);
  }

  /**
   * 检查当前题库错题总数，用于判断「全部错题清零」高光时刻。
   *
   * 参数:
   *   app: QuizApp 实例
   * 返回:
   *   当前题库错题数；若无法读取则返回 -1
   */
  function readCurrentWrongCount(app) {
    if (!app) return -1;
    var bank = typeof app.getCurrentBank === 'function' ? app.getCurrentBank() : null;
    if (!bank || !Array.isArray(bank.questions)) return -1;
    var map = null;
    if (typeof app.getCurrentBankWrongCounts === 'function') {
      map = app.getCurrentBankWrongCounts();
    } else if (app.wrongCountsMap && typeof app.wrongCountsMap === 'object') {
      map = app.wrongCountsMap[bank.id] || app.wrongCountsMap[String(bank.id)] || {};
    } else if (app.wrongMap && typeof app.wrongMap === 'object') {
      map = app.wrongMap[bank.id] || app.wrongMap[String(bank.id)] || {};
    } else {
      return -1;
    }
    if (!map || typeof map !== 'object') return 0;
    var count = 0;
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i++) {
      if (Number(map[keys[i]]) > 0) count++;
    }
    return count;
  }

  /**
   * 为题库书架进度条执行一次纯合成 scaleX 展开动效。
   * 仅过渡 transform，不触发重排，且遵守 prefers-reduced-motion。
   *
   * 参数:
   *   root: 当前渲染容器（如 #abyss-home-content）
   */
  function runProgressBarReveal(root) {
    if (!root || isMicroMotionReduced() || typeof requestAnimationFrame !== 'function') return;
    var bars = root.querySelectorAll('.abyss-shelf-bar > i');
    if (!bars || !bars.length) return;
    bars.forEach(function (bar) {
      bar.classList.remove('is-bar-revealed');
      bar.classList.add('is-bar-primed');
    });
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        bars.forEach(function (bar) {
          if (!bar.isConnected) return;
          bar.classList.remove('is-bar-primed');
          bar.classList.add('is-bar-revealed');
        });
      });
    });
  }

  var mmTipEl = null;
  var mmTipBound = false;
  var mmTipAnchor = null;
  var mmSpotBound = false;
  var mmSpotRaf = 0;
  var mmSpotTarget = null;
  var mmSpotPoint = null;
  var MM_FINE_MQ = (typeof window !== 'undefined' && window.matchMedia)
    ? window.matchMedia('(hover: hover) and (pointer: fine)')
    : null;

  /**
   * 绑定桌面端全风格卡片聚光灯追踪（Linear / Raycast 级微光晕跟随，单委托 + rAF 节流，移出即停，零常驻开销）。
   */
  function bindDashboardSpotlight() {
    if (mmSpotBound || !document.addEventListener) return;
    mmSpotBound = true;

    var SPOT_SELECTOR = '#abyss-home-view .abyss-quick-btn';
    var mmSpotRect = null;

    function clearSpotRect() {
      mmSpotRect = null;
    }

    window.addEventListener('resize', clearSpotRect, { passive: true });
    document.addEventListener('scroll', clearSpotRect, { passive: true, capture: true });

    function flushSpot() {
      mmSpotRaf = 0;
      var el = mmSpotTarget;
      var pt = mmSpotPoint;
      if (!el || !pt || !el.isConnected) return;
      var rect = mmSpotRect || (mmSpotRect = el.getBoundingClientRect());
      if (!rect.width || !rect.height) return;
      var x = Math.max(0, Math.min(rect.width, pt.x - rect.left));
      var y = Math.max(0, Math.min(rect.height, pt.y - rect.top));
      el.style.setProperty('--mm-sx', Math.round(x) + 'px');
      el.style.setProperty('--mm-sy', Math.round(y) + 'px');
      el.style.setProperty('--sx', Math.round(x) + 'px');
      el.style.setProperty('--sy', Math.round(y) + 'px');
    }

    document.addEventListener('pointermove', function (e) {
      if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      if (isMicroMotionReduced()) return;
      if (MM_FINE_MQ && !MM_FINE_MQ.matches) return;
      var target = e.target && e.target.closest ? e.target.closest(SPOT_SELECTOR) : null;
      if (!target) {
        if (mmSpotTarget) {
          mmSpotTarget.classList.remove('mm-spot-on');
          mmSpotTarget = null;
          mmSpotRect = null;
        }
        return;
      }
      if (mmSpotTarget !== target) {
        if (mmSpotTarget) mmSpotTarget.classList.remove('mm-spot-on');
        mmSpotTarget = target;
        mmSpotRect = null;
        mmSpotTarget.classList.add('mm-spot-on');
      }
      mmSpotPoint = { x: e.clientX, y: e.clientY };
      if (!mmSpotRaf && typeof requestAnimationFrame === 'function') {
        mmSpotRaf = requestAnimationFrame(flushSpot);
      }
    }, { passive: true });

    document.addEventListener('pointerleave', function () {
      if (mmSpotTarget) {
        mmSpotTarget.classList.remove('mm-spot-on');
        mmSpotTarget = null;
        mmSpotRect = null;
      }
    }, { passive: true });
  }

  /**
   * 隐藏桌面端轻量悬浮提示条。
   */
  function hideDesktopTooltip() {
    mmTipAnchor = null;
    if (mmTipEl) mmTipEl.classList.remove('is-open');
  }

  /**
   * 定位并显示共享的固定定位轻量提示条（避免被 overflow:hidden 裁切并自动贴边防溢出）。
   *
   * 参数:
   *   target: 带有 data-abyss-tip 属性的触发元素
   */
  function showDesktopTooltip(target) {
    if (!target || !target.isConnected || typeof document === 'undefined' || !document.body) return;
    var text = (target.getAttribute('data-abyss-tip') || '').trim();
    if (!text) return;
    if (!mmTipEl) {
      mmTipEl = document.createElement('div');
      mmTipEl.id = 'abyss-desktop-tip';
      mmTipEl.className = 'abyss-desktop-tip';
      mmTipEl.setAttribute('role', 'tooltip');
      mmTipEl.setAttribute('aria-hidden', 'true');
      document.body.appendChild(mmTipEl);
    }
    mmTipAnchor = target;
    mmTipEl.textContent = text;
    mmTipEl.classList.add('is-open');

    var rect = target.getBoundingClientRect();
    var tipW = mmTipEl.offsetWidth || 96;
    var tipH = mmTipEl.offsetHeight || 26;
    var vw = window.innerWidth || 1024;
    var vh = window.innerHeight || 768;
    var pad = 10;

    var cx = rect.left + rect.width * 0.5;
    var left = Math.max(pad, Math.min(vw - tipW - pad, cx - tipW * 0.5));
    var top = rect.bottom + 8;
    if (top + tipH + pad > vh && rect.top - tipH - 8 >= pad) {
      top = rect.top - tipH - 8;
    }
    mmTipEl.style.transform = 'translate3d(' + Math.round(left) + 'px, ' + Math.round(top) + 'px, 0)';
  }

  /**
   * 为桌面端高频图标按钮挂接轻量悬浮提示（[data-abyss-tip]），
   * 仅在精确指针设备（鼠标/触控笔）生效，零触屏干扰且不被 overflow:hidden 裁切。
   */
  function syncDesktopTooltips() {
    var tipMap = [
      { id: 'abyss-home-theme-btn', tip: '切换明暗主题' },
      { id: 'abyss-cmdk-trigger', tip: '全局搜索与命令 (Ctrl+K)' },
      { id: 'abyss-sidebar-toggle-btn', tip: '展开/收起目录侧栏' }
    ];
    for (var i = 0; i < tipMap.length; i++) {
      var el = $(tipMap[i].id);
      if (el && !el.getAttribute('data-abyss-tip')) {
        el.setAttribute('data-abyss-tip', tipMap[i].tip);
      }
    }
    if (mmTipBound || !document.addEventListener) return;
    mmTipBound = true;

    document.addEventListener('pointerover', function (e) {
      if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      var target = e.target && e.target.closest ? e.target.closest('[data-abyss-tip]') : null;
      if (!target) return;
      showDesktopTooltip(target);
    }, true);

    document.addEventListener('pointerout', function (e) {
      if (!mmTipAnchor) return;
      var rel = e.relatedTarget;
      if (rel && mmTipAnchor.contains(rel)) return;
      hideDesktopTooltip();
    }, true);

    document.addEventListener('pointerdown', hideDesktopTooltip, true);
    document.addEventListener('keydown', hideDesktopTooltip, true);
    window.addEventListener('scroll', hideDesktopTooltip, { passive: true, capture: true });
    window.addEventListener('resize', hideDesktopTooltip, { passive: true });
  }

  /**
   * 初始化微交互质感引擎（统一事件监听、ResizeObserver、模考/任务弹窗观察器）。
   */

  function bindHeatRipple() {
    var view = $('abyss-home-view');
    if (!view || view._heatRippleBound) return;
    view._heatRippleBound = true;
    var cells = [];
    function reset() { cells.forEach(function (el) { el.style.removeProperty('transform'); }); cells = []; }
    view.addEventListener('pointerover', function (e) {
      var cell = e.target.closest('.abyss-heat-cell[data-heat-date]');
      if (!cell || isMicroMotionReduced() || !MM_FINE_MQ?.matches) return;
      reset();
      cells = Array.from(cell.parentElement.querySelectorAll('.abyss-heat-cell[data-heat-date]'));
      var rect = cell.getBoundingClientRect();
      var pitch = rect.width + (parseFloat(getComputedStyle(cell.parentElement).gap) || 4);
      cells.forEach(function (el) {
        var r = el.getBoundingClientRect(), d = Math.hypot(r.x - rect.x, r.y - rect.y) / pitch;
        el.style.transform = 'scale(' + (el === cell ? 1.26 : d < 1.5 ? 1.12 : d < 2.3 ? 1.04 : 1) + ')';
      });
    }, { passive: true });
    view.addEventListener('pointerout', function (e) { if (e.target.closest('.abyss-heat-cell')) reset(); }, { passive: true });
    document.addEventListener('visibilitychange', reset);
  }

  function isMobilePerfTier() {
    return Boolean(typeof document !== 'undefined' && document.documentElement?.dataset?.perfTier === 'mobile');
  }

  function initMicroMotionCraft() {
    var mobilePerf = isMobilePerfTier();
    if (!mobilePerf) bindHeatRipple();
    if (mmInitialized) {
      syncAllUniversalSegSliders(false);
      if (!mobilePerf) syncDesktopTooltips();
      return;
    }
    mmInitialized = true;
    if (!mobilePerf) {
      syncDesktopTooltips();
      bindDashboardSpotlight();
    }

    window.addEventListener('resize', function () {
      syncAllUniversalSegSliders(false);
    }, { passive: true });

    // 设置抽屉分段控件点击与打开同步
    var settingsOverlay = $('settings-drawer-overlay');
    if (settingsOverlay) {
      settingsOverlay.addEventListener('click', function (e) {
        var seg = e.target && e.target.closest ? e.target.closest('.settings-theme-seg') : null;
        if (!seg) return;
        requestAnimationFrame(function () {
          var segKey = 'settings-seg-' + (seg.id || 'group');
          syncUniversalSegSlider(seg, '.settings-theme-opt[aria-pressed="true"], .settings-theme-opt.active', segKey, true);
        });
      });
    }

    // 模考成绩单打开与筛选标签切换同步
    var examResultScreen = $('exam-result-screen');
    if (examResultScreen) {
      examResultScreen.addEventListener('click', function (e) {
        var tabs = e.target && e.target.closest ? e.target.closest('#exam-result-list-tabs') : null;
        if (!tabs) return;
        requestAnimationFrame(function () {
          syncUniversalSegSlider(tabs, '.exam-result-list-tab.active', 'exam-result-tabs', true);
        });
      });

      if (typeof MutationObserver === 'function') {
        new MutationObserver(function () {
          var isOpen = examResultScreen.classList.contains('open');
          if (isOpen && !mmExamResultOpen) {
            mmExamResultOpen = true;
            requestAnimationFrame(syncExamResultMotion);
          } else if (!isOpen) {
            mmExamResultOpen = false;
          }
        }).observe(examResultScreen, { attributes: true, attributeFilter: ['class'] });
      }
    }

    // 监听 QuizApp 业务事件：错题全部清零
    var QA = typeof window !== 'undefined' ? window.QuizApp : null;
    if (QA && typeof QA.on === 'function') {
      QA.on('app:init', function (evt) {
        mmLastWrongCount = readCurrentWrongCount(evt && evt.app ? evt.app : getApp());
      });
      QA.on('bank:switched', function (evt) {
        mmLastWrongCount = readCurrentWrongCount(evt && evt.app ? evt.app : getApp());
      });
      QA.on('answer:submitted', function (evt) {
        var app = evt && evt.app ? evt.app : getApp();
        var nextWrong = readCurrentWrongCount(app);
        if (mmLastWrongCount > 0 && nextWrong === 0) {
          triggerMilestoneMicroFx({ anchor: $('filter-wrong'), particles: false, tone: 'success' });
        }
        if (nextWrong >= 0) mmLastWrongCount = nextWrong;
      });
      QA.on('wrong:cleared', function (evt) {
        var app = evt && evt.app ? evt.app : getApp();
        var nextWrong = readCurrentWrongCount(app);
        if ((mmLastWrongCount > 0 || mmLastWrongCount === -1) && nextWrong === 0) {
          triggerMilestoneMicroFx({ anchor: $('filter-wrong'), particles: false, tone: 'success' });
        }
        if (nextWrong >= 0) mmLastWrongCount = nextWrong;
      });
    }

    if (typeof ResizeObserver === 'function' && !mobilePerf) {
      var mmSegResizeRaf = 0;
      mmSegResizeObserver = new ResizeObserver(function () {
        if (mmSegResizeRaf) return;
        mmSegResizeRaf = requestAnimationFrame(function () {
          mmSegResizeRaf = 0;
          syncAllUniversalSegSliders(false);
        });
      });
      var tabbar = document.querySelector('#abyss-home-view .abyss-tabbar');
      if (tabbar) mmSegResizeObserver.observe(tabbar);
    }
  }


  var abyssRevealObserver;
  var abyssRevealed = new Set();
  var statsRevealed = false;

  function observeAbyssReveals(host, defer) {
    abyssRevealObserver?.disconnect();
    if (!host) return;
    fillAbyssHeatGrid(host);
    if (typeof IntersectionObserver !== 'function' || isMicroMotionReduced()) {
      return;
    }
    var masteryList = host.querySelector('.abyss-mastery-list');
    if (!masteryList || !masteryList.childElementCount || abyssRevealed.has('mastery')) return;
    if (!abyssRevealObserver) abyssRevealObserver = new IntersectionObserver(function (entries, observer) {
      for (var entry of entries) {
        var target = entry.target;
        if (!entry.isIntersecting || !target.isConnected) continue;
        observer.unobserve(target);
        target.classList.remove('is-awaiting-reveal');
        if (isMicroMotionReduced() || abyssRevealed.has('mastery')) continue;
        abyssRevealed.add('mastery');
        target.classList.add('is-revealing');
        setTimeout(function (element) { element.classList.remove('is-revealing'); }, 320, target);
      }
    });
    masteryList.classList.add('is-awaiting-reveal');
    if (!defer) abyssRevealObserver.observe(masteryList);
  }

  function revealStatsScreen() {
    var screen = $('stats-screen');
    if (statsRevealed || isMicroMotionReduced() || !screen?.classList.contains('open')) return;
    statsRevealed = true;
    // 窄屏只在图表和进度条上触发动画，其他统计区块保持原有布局。
    if (MOBILE_MQ?.matches) {
      var animated = screen.querySelectorAll('.stats-activity-section, .stats-goal-fill');
      animated.forEach(function (node) { node.classList.add('is-revealing'); });
      setTimeout(function () {
        animated.forEach(function (node) { node.classList.remove('is-revealing'); });
      }, 240);
      return;
    }
    screen.classList.add('is-revealing');
    var metrics = screen.querySelectorAll('.stats-hero-streak strong, .stats-hero-side em, .stats-total-grid:not(.bank) strong');
    requestAnimationFrame(function () {
      if (!screen.classList.contains('open')) return;
      metrics.forEach(function (metric) {
        if (!metric.isConnected) return;
        var match = /^([0-9]+)(.*)$/.exec(metric.textContent.trim());
        if (match) animateNumberTicker(metric, Number(match[1]), { duration: 220, suffix: match[2], forceFromZero: true });
      });
    });
    setTimeout(function () { screen.classList.remove('is-revealing'); }, 240);
  }

  // 只读取共享元素的矩形，用合成动画移动真实的目标卡片。
  function runAbyssViewTransition(route, update, source, after) {
    var body = document.body;
    if (body.classList.contains('is-view-transitioning')) return;
    if (isMobilePerfTier() || document.hidden || typeof Element.prototype.animate !== 'function' || isMicroMotionReduced() || getApp()?.examSession) {
      return update(false);
    }

    var routes = {
      practice: ['#abyss-home-view .abyss-hero', '#card-container.question-card'],
      home: ['#card-container.question-card', '#abyss-home-view .abyss-hero'],
      stats: ['#abyss-home-stats-btn', '#stats-screen .stats-hero-card']
    };
    var [from, to] = routes[route];
    var start = performance.now();
    var visibleRect = function (element) {
      var rect = element?.getBoundingClientRect();
      if (rect?.width && rect.height && rect.bottom > 0 && rect.top < window.innerHeight) return rect;
      return null;
    };
    var origin = visibleRect(source || document.querySelector(from));
    if (!origin) return update(false);

    body.classList.add('is-view-transitioning');
    var animation;
    var compactCard;
    var finish = function () {
      compactCard?.classList.remove('is-staging-shared-card');
      body.classList.remove('is-view-transitioning');
      after?.();
    };
    try {
      var focus = update(true);
      var target = document.querySelector(to);
      if (target && route === 'home' && MOBILE_MQ?.matches && (window.visualViewport?.scale ?? 1) <= 1.01) {
        compactCard = target;
        compactCard.classList.add('is-staging-shared-card');
      }
      var destination = visibleRect(target);
      // 保留慢帧下的提交时间，起点使用动画自己的文档时间线。
      var begin = performance.now();
      var remaining = 172 - (begin - start);
      var duration = Math.min(145, Math.max(32, Math.floor(remaining)));
      if (destination && remaining >= 0) {
        var scaleX = Math.min(1.25, origin.width / destination.width);
        var scaleY = Math.min(1.25, origin.height / destination.height);
        var shiftX = origin.left - destination.left + (origin.width - destination.width * scaleX) / 2;
        var shiftY = origin.top - destination.top + (origin.height - destination.height * scaleY) / 2;
        animation = target.animate([
          { transformOrigin: '0 0', transform: `translate(${shiftX}px, ${shiftY}px) scale(${scaleX}, ${scaleY})`, opacity: 0.72 },
          { transformOrigin: '0 0', transform: 'none', opacity: 1 }
        ], { id: 'abyss-shared-' + route, duration: duration, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
        animation.startTime = document.timeline?.currentTime ?? begin;
        if (compactCard) requestAnimationFrame(function () {
          requestAnimationFrame(function () { compactCard.classList.remove('is-staging-shared-card'); });
        });
      }
      if (typeof focus === 'function') focus();
    } catch (error) {
      finish();
      throw error;
    }
    return animation?.finished ? animation.finished.then(finish, finish) : finish();
  }
// [分片→ui_refine.js] 设置中心导航与分节高亮、编辑视口、题面过渡、顶栏风格菜单、精修层启动｜只改分片；改完 npm run build:ui
  /* ---------------- 设置中心与全局交互 ---------------- */

  function bindEditorViewport() {
    var viewport = window.visualViewport;
    if (!viewport) return;
    var root = document.documentElement;
    var editors = '#note-modal.open, #ai-screen.open, #ai-settings-screen.open, #ai-note-picker-modal.open';
    var frame = 0;
    function update() {
      frame = 0;
      var field = document.activeElement;
      var editing = field?.matches('textarea, input[type="text"], input[type="url"], input[type="password"], input[type="number"], input:not([type])') && field.closest(editors);
      // Pinch zoom also shrinks the visual viewport. Let it pan normally.
      var editorOpen = editing || (root.classList.contains('editor-viewport-active') && document.querySelector(editors));
      var clipped = Boolean(editorOpen && viewport.scale <= 1.01 && window.innerHeight - viewport.height > 80);
      root.classList.toggle('editor-viewport-active', clipped);
      if (clipped) {
        root.style.setProperty('--editor-viewport-top', Math.round(Math.max(0, viewport.offsetTop)) + 'px');
        root.style.setProperty('--editor-viewport-bottom', Math.round(Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)) + 'px');
      }
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(update);
    }
    viewport.addEventListener('resize', schedule, { passive: true });
    viewport.addEventListener('scroll', schedule, { passive: true });
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
  }

  var abyssThemeTransition = null;
  var abyssPendingTheme = null;
  function transitionAbyssTheme(app, theme, origin) {
    if (!app || !['light','dark'].includes(theme)) return false;
    app._uiRequestedTheme = theme;
    if (abyssThemeTransition) { abyssPendingTheme = {app:app, theme:theme, origin:origin}; return true; }
    if (app.currentTheme === theme || isMobilePerfTier() || !document.startViewTransition || document.hidden || isMicroMotionReduced() || document.body.classList.contains('is-view-transitioning')) {
      app.setTheme(theme); app._uiRequestedTheme = null; return true;
    }
    var root = document.documentElement;
    var rect = origin?.getBoundingClientRect?.();
    var x = rect ? rect.left + rect.width / 2 : innerWidth / 2;
    var y = rect ? rect.top + rect.height / 2 : innerHeight / 2;
    var radius = Math.hypot(Math.max(x,innerWidth-x), Math.max(y,innerHeight-y));
    var applied = false;
    var settled = false;
    var guardTimer = 0;
    var transition = null;
    var finish = function () {
      if (settled) return;
      settled = true;
      if (guardTimer) { clearTimeout(guardTimer); guardTimer = 0; }
      if (!applied) { app.setTheme(theme); applied = true; }
      root.classList.remove('v2-theme-transition');
      if (abyssThemeTransition === transition) abyssThemeTransition = null;
      var pending = abyssPendingTheme; abyssPendingTheme = null;
      if (pending) transitionAbyssTheme(pending.app,pending.theme,pending.origin);
      else app._uiRequestedTheme = null;
    };
    root.classList.add('v2-theme-transition');
    try {
      transition = document.startViewTransition(function () {
        // 跳过动画后浏览器仍可能调用 update，此时可能已处理下一次切换。
        if (settled || applied) return;
        app.setTheme(theme);
        applied = true;
      });
      abyssThemeTransition = transition;
      guardTimer = setTimeout(function () {
        try { transition?.skipTransition?.(); } catch (_) {}
        finish();
      }, 1500);
      transition.ready.then(function () {
        if (settled) return;
        root.animate({clipPath:['circle(0px at '+x+'px '+y+'px)','circle('+radius+'px at '+x+'px '+y+'px)']}, {duration:620,easing:'cubic-bezier(0.22,1,0.36,1)',pseudoElement:'::view-transition-new(root)'});
      }).catch(function () {
        if (settled) return;
        if (!applied) { app.setTheme(theme); applied = true; }
        try { transition?.skipTransition?.(); } catch (_) {}
      });
      transition.finished.then(finish, finish);
    } catch (_) {
      finish();
    }
    return true;
  }

  function bindSettingsNavigation() {
    var autoNext = $('settings-auto-next');
    if (autoNext) {
      autoNext.addEventListener('change', function () {
        setAutoNextEnabled(this.checked, true);
      });
    }
  }

  /**
   * 增强设置抽屉：顶部插入深海版离线档案卡，并为各折叠卡片标题注入主题圆角图标徽章。
   */
  function enhanceSettingsDrawerAbyss() {
    var overlay = $('settings-drawer-overlay');
    if (!overlay) return;
    var body = overlay.querySelector('.drawer-body');
    if (!body) return;

    // 1) 顶部个人与离线激活档案卡
    if (!$('abyss-settings-profile')) {
      var card = document.createElement('div');
      card.id = 'abyss-settings-profile';
      card.className = 'abyss-profile-card';
      card.innerHTML =
        '<div class="abyss-profile-avatar">尘</div>' +
        '<div class="abyss-profile-meta"><strong>刷题壳 · 深海版</strong><span id="abyss-profile-sub">离线单机 · 数据保存在本设备</span></div>' +
        '<span class="abyss-pro-pill">PRO</span>';
      body.insertBefore(card, body.firstChild);
    }

    // 刷新档案副标题
    var sub = $('abyss-profile-sub');
    var app = getApp();
    if (sub && app) {
      var bCnt = Array.isArray(app.banks) ? app.banks.length : 0;
      var text = '已导入 ' + bCnt + ' 个题库 · 100% 离线保存在本机';
      if (sub.textContent !== text) sub.textContent = text;
    }

    // 2) 为设置各折叠分组标题 (.set-acc-title) 左侧注入主题圆角图标块（幂等补齐）
    var iconRules = [
      { match: '题库管理', icon: 'i-layers', shortTitle: '题库管理与下载' },
      { match: '记忆', icon: 'i-brain', shortTitle: '记忆算法与认知闭环' },
      { match: '语速', icon: 'i-volume', shortTitle: '朗读语速' },
      { match: '音色', icon: 'i-volume', shortTitle: '离线神经音色' },
      { match: 'AI', icon: 'i-spark', shortTitle: 'AI 助教' },
      { match: '外观', icon: 'i-moon', shortTitle: '外观主题' },
      { match: '解析显示', icon: 'i-sliders' },
      { match: '方向', icon: 'i-screen-landscape', shortTitle: '屏幕方向锁定' },
      { match: '布局', icon: 'i-layout', shortTitle: '桌面端布局' },
      { match: '字体', icon: 'i-type', shortTitle: '字号微调' },
      { match: '快捷键', icon: 'i-keyboard', shortTitle: '键盘快捷键' },
      { match: '备份与同步', icon: 'i-cloud' },
      { match: '题库记录', icon: 'i-rotate' },
      { match: '界面样式', icon: 'i-layout' },
      { match: '学习统计', icon: 'i-flame', achievement: true },
      { match: '关于', icon: 'i-info', shortTitle: '关于与更新' },
      { match: '刷题界面', icon: 'i-layout' },
      { match: '刷题工具', icon: 'i-sliders' },
      { match: '自动下一题', icon: 'i-zap' },
      { match: '顶部工具栏', icon: 'i-layout' },
      { match: '底栏自定义', icon: 'i-sliders' }
    ];

    body.querySelectorAll('.set-acc-title').forEach(function (titleEl) {
      if (titleEl.querySelector('.abyss-set-icon')) return;
      var txt = (titleEl.textContent || '').trim();
      var hit = null;
      for (var i = 0; i < iconRules.length; i++) {
        if (txt.indexOf(iconRules[i].match) !== -1) { hit = iconRules[i]; break; }
      }
      if (!hit) return;

      if (hit.shortTitle) {
        titleEl.textContent = hit.shortTitle;
      }

      var badge = document.createElement('span');
      badge.className = 'abyss-set-icon';
      badge.dataset.tone = hit.achievement ? 'achievement' : 'primary';
      badge.innerHTML = svgIc(hit.icon);
      titleEl.insertBefore(badge, titleEl.firstChild);
    });
  }

  /** 切题轻量入场微动效（仅切换新题时触发一次，尊重锁定态零闪烁）。 */
  function triggerAbyssQuestionTransition() {
    if (isMicroMotionReduced()) return;
    if (document.documentElement?.dataset?.perfTier === 'mobile') return;
    var app = getApp();
    var q = (app && typeof app.getCurrentQuestion === 'function') ? app.getCurrentQuestion() : null;
    var qKey = q ? String(app.currentBankId) + ':' + String(q.id) + '@' + String(app.currentIndex || 0) : '';
    if (!qKey || qKey === abyssLastQKey) return;
    abyssLastQKey = qKey;
    var title = $('question-title');
    var optList = $('options-list');
    title?.classList.remove('abyss-q-animate');
    optList?.classList.remove('mm-opts-enter');
    requestAnimationFrame(function () {
      if (abyssLastQKey !== qKey) return;
      title?.classList.add('abyss-q-animate');
      optList?.classList.add('mm-opts-enter');
    });
  }


  function detectPerfTier() {
    try {
      var ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
      var isMobileOrHarmony = Boolean(
        window.AndroidBridge ||
        window.__SecurityEngine ||
        /Android|HarmonyOS|OpenHarmony|HMSCore|HuaweiBrowser|iPhone|iPad|iPod|Mobile/i.test(ua) ||
        (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1 && typeof window.matchMedia === 'function' &&
          (window.matchMedia('(pointer: coarse)').matches || window.matchMedia('(hover: none)').matches)) ||
        (document.body && (document.body.classList.contains('is-tablet-edition') || document.body.getAttribute('data-platform') === 'tablet'))
      );
      if (isMobileOrHarmony && document.documentElement) {
        document.documentElement.setAttribute('data-perf-tier', 'mobile');
      }
    } catch (_) {}
  }

  function initAbyssV2() {
    detectPerfTier();
    var themes = $('settings-theme-seg');
    if (themes && !$('settings-motion')) {
      themes.insertAdjacentHTML('afterend', '<div id="settings-motion"><div class="drawer-section-title">动效强度</div>' + motionControls() + '</div>');
      document.addEventListener('click', function (event) {
        if (event.target.dataset?.motionLevel) applyMotionLevel(event.target.dataset.motionLevel, true, false);
      });
    }
    applyMotionLevel(loadMotionLevel(), false, false);
    initEmptyWave();
    ensureAbyssAurora();
    syncAbyssAurora();
    if (typeof initLiquidGlassEngine === 'function') initLiquidGlassEngine();
    if (typeof initMicroMotionCraft === 'function') initMicroMotionCraft();
    ensureHeaderAbyssControls();
    try { document.body.classList.toggle('abyss-sidebar-expanded', localStorage.getItem(ABYSS_SIDEBAR_KEY) === '1'); } catch (_) {}
    ensureAbyssDesktopSidebar();
    foldAbyssShortcutHelp();
    bindSettingsNavigation();
    bindEditorViewport();
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && abyssThemeTransition) abyssThemeTransition.skipTransition();
    });
    enhanceSettingsDrawerAbyss();
    setTimeout(enhanceSettingsDrawerAbyss, 0);
    refreshAbyssDesktopSidebar();
    var header = $('practice-toolbar-shell') || document.querySelector('.app-header');
    if (header && typeof ResizeObserver === 'function') {
      var headerResizeRaf = 0;
      var pendingHeaderH = 0;
      new ResizeObserver(function (entries) {
        var size = entries[0]?.borderBoxSize;
        pendingHeaderH = size?.[0]?.blockSize ?? size?.blockSize ?? header.offsetHeight;
        if (headerResizeRaf) return;
        headerResizeRaf = requestAnimationFrame(function () {
          headerResizeRaf = 0;
          syncAbyssHeaderHeight(pendingHeaderH);
        });
      }).observe(header, { box: 'border-box' });
    } else if (header) {
      var measureHeader = function () { syncAbyssHeaderHeight(header.offsetHeight); };
      requestAnimationFrame(measureHeader);
      window.addEventListener('resize', measureHeader, { passive: true });
    }

    // 绑定 Ctrl+K / Cmd+K 唤起全局命令面板
    window.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229 || window.app?.examSession || e.target?.closest?.('textarea, [contenteditable=true]')) return;
      if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'k') {
        e.preventDefault();
        var ov = $('abyss-cmdk-overlay');
        if (ov && ov.classList.contains('open')) closeAbyssCmdk();
        else openAbyssCmdk();
      }
    }, false);

    if (ABYSS_DESKTOP_MQ.addEventListener) ABYSS_DESKTOP_MQ.addEventListener('change', function () { syncAbyssSidebarTimer(); scheduleAbyssSidebar(); });
    else if (ABYSS_DESKTOP_MQ.addListener) ABYSS_DESKTOP_MQ.addListener(function () { syncAbyssSidebarTimer(); scheduleAbyssSidebar(); });
    if (MOBILE_MQ && MOBILE_MQ.addEventListener) MOBILE_MQ.addEventListener('change', scheduleAbyssHome);
    else if (MOBILE_MQ && MOBILE_MQ.addListener) MOBILE_MQ.addListener(scheduleAbyssHome);
    document.addEventListener('visibilitychange', function () { syncAbyssSidebarTimer(); scheduleAbyssSidebar(); });
    // Immersive mode hides the sidebar; refresh when it becomes visible again.
    if (document.body) {
      var immersive = document.body.classList.contains('is-immersive-mode');
      new MutationObserver(function () {
        var next = document.body.classList.contains('is-immersive-mode');
        if (next === immersive) return;
        immersive = next;
        syncAbyssSidebarTimer();
        scheduleAbyssSidebar();
      }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }

    // 各入口共用抽屉。关闭时归还顶栏设置焦点，保留原滚动位置。
    var drawer = $('settings-drawer-overlay');
    if (drawer) {
      new MutationObserver(function () {
        if (drawer.classList.contains('open')) {
          enhanceSettingsDrawerAbyss();
          syncStudyToolButtons();
          $('study-settings-auto-scope').textContent = getApp()?._roundPrefs ?
            '本轮仍按临时设置执行。这里的修改会保存为长期默认。' :
            '长期设置。临时调整可在练习工具里选择「本轮设置」。';
          if (typeof syncAllLiquidTravelPills === 'function') {
            requestAnimationFrame(function () { syncAllLiquidTravelPills(false); });
          }
          if (typeof syncAllUniversalSegSliders === 'function') {
            requestAnimationFrame(function () { syncAllUniversalSegSliders(false); });
          }
          return;
        }
        var settings = $('abyss-mine-settings');
        if (!settings || settings.getAttribute('aria-expanded') !== 'true') return;
        settings.setAttribute('aria-expanded', 'false');
        if (settings.hidden || !$('abyss-home-view').classList.contains('open')) return;
        if (drawer.contains(document.activeElement) || document.activeElement === document.body) {
          settings.focus({ preventScroll: true });
        }
        scheduleAbyssHome();
      }).observe(drawer, { attributes: true, attributeFilter: ['class'] });
    }

    // 挂载 QuizApp 事件总线，确保切库、切题、作答、清除错题时三栏目录与答题卡 100% 实时同步
    var QA = typeof window !== 'undefined' ? window.QuizApp : null;
    if (QA && typeof QA.on === 'function') {
      QA.on('stats:opened', function () {
        if (!document.body.classList.contains('is-view-transitioning')) revealStatsScreen();
      });
      ['app:init', 'bank:switched', 'question:rendered', 'answer:submitted', 'question:redone', 'wrong:cleared', 'backup:applied', 'confidence:changed'].forEach(function (evt) {
        QA.on(evt, function (event) {
          try {
            if (evt !== 'question:rendered') invalidateAbyssData();
            scheduleAbyssSidebar();
            if (evt === 'bank:switched' || evt === 'app:init') rememberRecentBank(event?.app?.currentBankId ?? getApp()?.currentBankId);
            if (evt === 'bank:switched') {
              var search = $('abyss-cmdk-overlay');
              if (search && search.classList.contains('open')) closeAbyssCmdk();
            }
            if (evt !== 'question:rendered') scheduleAbyssHome();
            if (evt === 'app:init' || evt === 'bank:switched') syncEmptyWave();
            if (evt === 'app:init' || evt === 'bank:switched') enhanceSettingsDrawerAbyss();
            if (evt === 'question:rendered') triggerAbyssQuestionTransition();
          } catch (_) {}
        });
      });
    }

    // 延迟兜底同步（针对 shell_bootstrap 异步导入完成后实例化 QuizApp）
    setTimeout(function () {
      ensureHeaderAbyssControls();
      refreshAbyssDesktopSidebar();
      enhanceSettingsDrawerAbyss();
    }, 450);
    setTimeout(refreshAbyssDesktopSidebar, 1400);

    // 暴露调试与外部调用接口
    if (typeof window !== 'undefined') {
      window.AbyssUI = {
        openHome: openAbyssHome,
        closeHome: closeAbyssHome,
        switchTab: switchAbyssTab,
        transitionTheme: transitionAbyssTheme,
        openCmdk: openAbyssCmdk,
        closeCmdk: closeAbyssCmdk,
        refreshSidebar: refreshAbyssDesktopSidebar,
        getMotionLevel: loadMotionLevel,
        syncEmptyWave: syncEmptyWave,
        getEmptyWaveState: function () { return { mounted: !!abyssEmptyWave, running: !!abyssEmptyWave?.raf }; },
        getAuroraState: function () {
          var s = abyssAurora;
          return s ? { running: !!s.raf, stars: s.stars.length, mode: s.view.dataset.auroraMode, sensor: !!s.sensor } : null;
        },
        setMotionLevel: function (level) { return applyMotionLevel(level, true, false); },
        getLiquidGlassMode: detectLiquidGlassMode,
        syncSegSliders: typeof syncAllUniversalSegSliders === 'function' ? syncAllUniversalSegSliders : function () {},
        triggerMilestoneFx: typeof triggerMilestoneMicroFx === 'function' ? triggerMilestoneMicroFx : function () {}
      };
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
