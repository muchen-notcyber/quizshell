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

