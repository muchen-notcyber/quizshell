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

