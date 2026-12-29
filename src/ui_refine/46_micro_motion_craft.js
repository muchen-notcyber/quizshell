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
