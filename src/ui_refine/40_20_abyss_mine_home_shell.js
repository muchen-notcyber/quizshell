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

