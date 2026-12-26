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
