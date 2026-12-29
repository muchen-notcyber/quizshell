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
