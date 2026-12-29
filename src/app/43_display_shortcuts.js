// [分片→app.js] 题目/选项/解析三段字号、桌面布局与分栏宽度、自定义快捷键的存取与匹配｜只改分片；改完 npm run build:app
QuizFeatures.define(class DisplayShortcuts {
  // ================= 🅰 字体大小：三段独立滑动变阻器（题目 / 选项 / 解析 分别无级调节） =================
  getContentFontSteps() {
    return [
      { value: 0.88, label: '小', desc: '88%·紧凑精简' },
      { value: 1.15, label: '标准', desc: '115%·舒适饱满' },
      { value: 1.55, label: '大', desc: '155%·清晰充盈' },
      { value: 2.05, label: '特大', desc: '205%·超大护眼' },
    ];
  }

  /**
   * 获取滑动变阻器字号调节边界参数。
   * @returns {{min: number, max: number, step: number, defaultVal: number}}
   */
  getFontScaleBounds() {
    return { min: 0.75, max: 2.20, step: 0.05, defaultVal: 1.15 };
  }

  /**
   * 将字号缩放系数钳位到安全范围内并保留两位小数。
   * @param {number|string} val 输入字号系数
   * @returns {number} 合法字号系数
   */
  clampFontScale(val) {
    const { min, max, defaultVal } = this.getFontScaleBounds();
    const num = parseFloat(val);
    if (isNaN(num)) return defaultVal;
    const clamped = Math.min(max, Math.max(min, num));
    return Math.round(clamped * 100) / 100;
  }

  /**
   * 从本地存储加载题目、选项、解析、题目汉译四路独立字号（向下兼容旧版统一字号存储键）。
   * @returns {{question: number, option: number, analysis: number, translation: number}}
   */
  loadFontScales() {
    const legacy = parseFloat(safeStorage.get('quiz_content_font_scale') || safeStorage.get('quiz_analysis_font_scale'));
    const fallback = !isNaN(legacy) ? this.clampFontScale(legacy) : 1.15;

    const readOne = (key, fb) => {
      const raw = safeStorage.get(key);
      if (raw !== null && raw !== undefined && raw !== '') {
        const parsed = parseFloat(raw);
        if (!isNaN(parsed)) return this.clampFontScale(parsed);
      }
      return fb;
    };

    return {
      question: readOne('quiz_font_scale_question', fallback),
      option: readOne('quiz_font_scale_option', fallback),
      analysis: readOne('quiz_font_scale_analysis', fallback),
      translation: readOne('quiz_font_scale_translation', fallback),
    };
  }

  /**
   * 将四路独立字号系数同步应用至根 CSS 变量及页面摘要提示。
   */
  applyContentFontScale() {
    if (!this.fontScales) this.fontScales = this.loadFontScales();
    const q = this.clampFontScale(this.fontScales.question);
    const o = this.clampFontScale(this.fontScales.option);
    const a = this.clampFontScale(this.fontScales.analysis);
    const t = this.clampFontScale(this.fontScales.translation);
    this.fontScales = { question: q, option: o, analysis: a, translation: t };
    this.contentFontScale = q;

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--question-font-scale', String(q));
    rootStyle.setProperty('--option-font-scale', String(o));
    rootStyle.setProperty('--analysis-font-scale', String(a));
    rootStyle.setProperty('--translation-font-scale', String(t));
    rootStyle.setProperty('--content-font-scale', String(q));

    const textEl = document.getElementById('font-scale-text');
    if (textEl) {
      const allEqual = Math.abs(q - o) < 0.01 && Math.abs(q - a) < 0.01 && Math.abs(q - t) < 0.01;
      if (allEqual) {
        const step = this.getContentFontSteps().find(s => Math.abs(s.value - q) < 0.02);
        textEl.textContent = step ? `字号: ${step.label}` : `字号: ${Math.round(q * 100)}%`;
      } else {
        textEl.textContent = `字号: 独立(${Math.round(q * 100)}/${Math.round(o * 100)}/${Math.round(a * 100)}/${Math.round(t * 100)}%)`;
      }
    }

    if (this.dom && this.dom.questionTitle) {
      this.fitQuestionFontSize(this.dom.questionTitle);
    }
    if (this.dom && this.dom.examQuestionTitle) {
      this.fitQuestionFontSize(this.dom.examQuestionTitle);
    }
  }

  /**
   * 同步设置抽屉中四个滑动变阻器的轨道填充、百分比读数与底部快捷预设按钮状态。
   */
  syncContentFontButtons() {
    if (!this.fontScales) this.fontScales = this.loadFontScales();
    const { min, max } = this.getFontScaleBounds();
    const targets = ['question', 'option', 'analysis', 'translation'];

    targets.forEach(target => {
      const val = this.clampFontScale(this.fontScales[target]);
      const slider = document.getElementById(`font-slider-${target}`);
      const badge = document.getElementById(`font-val-${target}`);
      const pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
      if (slider) {
        slider.value = String(val);
        this.syncFontBubble(slider, val, pct);
        slider.style.setProperty('--slider-pct', `${pct.toFixed(1)}%`);
        // 同时更新轨道光斑；16px 滑块半径补偿两端的实际中心位置。
        slider.style.setProperty('--slider-light', `calc(16px + (100% - 32px) * ${(pct / 100).toFixed(4)})`);
      }
      if (badge) {
        badge.textContent = `${Math.round(val * 100)}%`;
      }
    });

    const { question: q, option: o, analysis: a, translation: t } = this.fontScales;
    const allEqual = Math.abs(q - o) < 0.01 && Math.abs(q - a) < 0.01 && Math.abs(q - t) < 0.01;
    document.querySelectorAll('[data-content-font], [data-analysis-font]').forEach(btn => {
      const scale = parseFloat(btn.dataset.contentFont || btn.dataset.analysisFont);
      if (isNaN(scale) || !allEqual) {
        btn.classList.remove('active');
        return;
      }
      const isMatch = Math.abs(scale - q) < 0.02;
      btn.classList.toggle('active', isMatch);
    });
    const preview = document.getElementById('content-font-preview');
    if (preview) {
      preview.style.setProperty('--preview-question', q);
      preview.style.setProperty('--preview-option', o);
      preview.style.setProperty('--preview-analysis', a);
    }
  }

  /**
   * 单独调节题目、选项、解析或题目汉译某一路的字号系数。
   * @param {'question'|'option'|'analysis'|'translation'} target 目标区域
   * @param {number|string} scale 缩放系数
   * @param {boolean} save 是否立即持久化到本地存储
   */
  setSingleFontScale(target, scale, save = true) {
    if (!['question', 'option', 'analysis', 'translation'].includes(target)) return;
    if (!this.fontScales) this.fontScales = this.loadFontScales();
    const val = this.clampFontScale(scale);
    this.fontScales[target] = val;
    if (save) {
      safeStorage.set(`quiz_font_scale_${target}`, String(val));
      if (target === 'question') safeStorage.set('quiz_content_font_scale', String(val));
      if (target === 'analysis') safeStorage.set('quiz_analysis_font_scale', String(val));
    }
    this.applyContentFontScale();
    this.syncContentFontButtons();
  }

  /**
   * 一键同步设置题目、选项、解析、题目汉译四路字号（供快捷预设档位与恢复默认调用）。
   * @param {number|string} scale 统一缩放系数
   * @param {boolean} notify 是否弹出轻提示
   */
  setContentFontScale(scale, notify = true) {
    const val = this.clampFontScale(scale);
    this.fontScales = { question: val, option: val, analysis: val, translation: val };
    this.contentFontScale = val;
    safeStorage.set('quiz_font_scale_question', String(val));
    safeStorage.set('quiz_font_scale_option', String(val));
    safeStorage.set('quiz_font_scale_analysis', String(val));
    safeStorage.set('quiz_font_scale_translation', String(val));
    safeStorage.set('quiz_content_font_scale', String(val));
    safeStorage.set('quiz_analysis_font_scale', String(val));
    this.applyContentFontScale();
    this.syncContentFontButtons();
    if (notify) {
      const step = this.getContentFontSteps().find(s => Math.abs(s.value - val) < 0.02);
      const desc = step ? `「${step.label} (${Math.round(val * 100)}%)」` : `${Math.round(val * 100)}%`;
      this.showToast(`题目、选项、解析与题目汉译字号已统一设为 ${desc}`);
    }
  }

  initContentFontUI() {
    this.applyContentFontScale();
    this.syncContentFontButtons();

    // 绑定三个独立滑动变阻器（拖动时实时平滑预览，松手时写入持久化存储）
    document.querySelectorAll('.font-rheostat-slider[data-font-target]').forEach(slider => {
      const target = slider.dataset.fontTarget;
      slider.addEventListener('input', () => {
        this.setSingleFontScale(target, slider.value, false);
      });
      slider.addEventListener('change', () => {
        this.setSingleFontScale(target, slider.value, true);
      });
    });

    // 恢复默认（三路全部复位至 115%）
    const resetBtn = document.getElementById('font-scale-reset-btn');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        this.setContentFontScale(this.getFontScaleBounds().defaultVal, true);
      });
    }

    // 底部四档快捷全设按钮
    document.querySelectorAll('[data-content-font], [data-analysis-font]').forEach(btn => {
      btn.addEventListener('click', () => {
        const scale = parseFloat(btn.dataset.contentFont || btn.dataset.analysisFont);
        this.setContentFontScale(scale, true);
      });
    });

    // 顶部工具栏字号循环切换按钮
    const quickBtn = document.getElementById('toggle-font-scale-btn');
    if (quickBtn) {
      quickBtn.addEventListener('click', () => {
        const steps = this.getContentFontSteps();
        const curVal = this.fontScales ? this.fontScales.question : this.contentFontScale;
        let curIdx = steps.findIndex(s => Math.abs(s.value - curVal) < 0.05);
        if (curIdx === -1) curIdx = 1;
        const nextIdx = (curIdx + 1) % steps.length;
        this.setContentFontScale(steps[nextIdx].value, true);
      });
    }
  }

  // ================= 🖥️ 电脑端与平板端刷题布局及横竖屏切换系统 =================

  /**
   * 判定当前运行环境是否启用宽屏/平板刷题布局（电脑端 + 平板端统一启用，手机端保持默认单栏）。
   * @returns {boolean}
   */
  isWideLayoutEnv() {
    try {
      if (this.isDesktopShortcutEnv()) return true;
      if (document.body && (
        document.body.classList.contains('is-tablet-edition') ||
        document.body.getAttribute('data-platform') === 'tablet'
      )) {
        return true;
      }
      if (document.body && document.body.getAttribute('data-platform') === 'mobile') {
        return false;
      }
      const ua = navigator.userAgent || '';
      if (/iPad|Tablet|Pad/i.test(ua)) return true;
      if (/Android|HarmonyOS|OpenHarmony/i.test(ua) && !/Mobile/i.test(ua)) return true;
      if (typeof navigator !== 'undefined' && /Macintosh/i.test(ua) && Number(navigator.maxTouchPoints || 0) > 1) {
        return true;
      }
      if (window.matchMedia && window.matchMedia('(min-width: 768px)').matches) {
        return true;
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  /**
   * 判定当前运行环境是否支持屏幕横竖屏锁定控制（平板 / Android / 鸿蒙壳）。
   * @returns {boolean}
   */
  isOrientationControlEnv() {
    try {
      if (window.__SecurityEngine && typeof window.__SecurityEngine.setScreenOrientation === 'function') {
        return true;
      }
      if (document.body && (
        document.body.classList.contains('is-tablet-edition') ||
        document.body.getAttribute('data-platform') === 'tablet'
      )) {
        return true;
      }
      const ua = navigator.userAgent || '';
      return /Android|HarmonyOS|OpenHarmony|iPad|Tablet|Pad/i.test(ua);
    } catch (_) {
      return false;
    }
  }

  /**
   * 获取支持的刷题布局定义（专注纵向 / 左题选·右解析 / 左题目·右选解 / 竖屏样式）。
   * @returns {Array<{id: string, shortLabel: string, label: string, desc: string, orientation: string}>}
   */
  getDesktopLayoutOptions() {
    return [
      { id: 'full', shortLabel: '专注', label: '专注纵向', desc: '横屏题目、选项与解析纵向平铺', orientation: 'landscape' },
      { id: 'split-analysis', shortLabel: '左题右解', label: '左题选·右解析', desc: '横屏左侧题目与选项，右侧解析与答案', orientation: 'landscape' },
      { id: 'split-options', shortLabel: '左题右选', label: '左题目·右选解', desc: '横屏左侧题干，右侧选项与解析', orientation: 'landscape' },
      { id: 'portrait', shortLabel: '竖屏', label: '竖屏样式', desc: '竖屏单栏阅读排版，平板自动切竖屏', orientation: 'portrait' },
    ];
  }

  /**
   * 从本地存储读取刷题布局模式，缺省或非法时回退至 full（专注纵向）。
   * @returns {'full'|'split-analysis'|'split-options'|'portrait'}
   */
  loadDesktopLayout() {
    const raw = safeStorage.get('quiz_desktop_layout');
    const valid = ['full', 'split-analysis', 'split-options', 'portrait'];
    return valid.includes(raw) ? raw : 'full';
  }

  /**
   * 切换并应用刷题布局（电脑端与平板端统一生效，手机端保持默认结构）。
   * @param {'full'|'split-analysis'|'split-options'|'portrait'} layout 目标布局模式
   * @param {boolean} notify 是否弹出轻提示
   * @param {{syncOrientation?: boolean}} [opts] 控制是否联动切换平板屏幕方向
   * @returns {boolean} 是否切换成功
   */
  setDesktopLayout(layout, notify = true, opts = {}) {
    const optsList = this.getDesktopLayoutOptions();
    const target = optsList.find(item => item.id === layout);
    if (!target) return false;
    if (!this.isWideLayoutEnv()) {
      if (document.body && typeof document.body.removeAttribute === 'function') {
        document.body.removeAttribute('data-desktop-layout');
        document.body.removeAttribute('data-wide-layout');
      }
      return false;
    }
    this.desktopLayout = target.id;
    safeStorage.set('quiz_desktop_layout', target.id);
    if (target.id !== 'portrait') {
      this._lastLandscapeLayout = target.id;
      safeStorage.set('quiz_last_landscape_layout', target.id);
    }
    if (document.body) {
      document.body.setAttribute('data-wide-layout', 'true');
      document.body.setAttribute('data-desktop-layout', target.id);
    }
    if (opts.syncOrientation !== false && this.isOrientationControlEnv() && typeof this.applyOrientation === 'function') {
      if (target.id === 'portrait') {
        this.applyOrientation('portrait', false);
      } else if (this.currentOrientation !== 'landscape') {
        this.applyOrientation('landscape', false);
      }
    }
    this.syncDesktopLayoutUI();
    this.syncDesktopSplitWidth();
    if (notify) {
      this.showToast(`已切换布局：${target.label}（${target.desc}）`);
    }
    return true;
  }

  /**
   * 在四种布局之间循环切换。
   * @returns {string|boolean} 切换后的布局 ID，手机端返回 false
   */
  cycleDesktopLayout() {
    if (!this.isWideLayoutEnv()) return false;
    const opts = this.getDesktopLayoutOptions();
    const cur = this.desktopLayout || this.loadDesktopLayout();
    const idx = opts.findIndex(item => item.id === cur);
    const next = opts[(idx + 1) % opts.length];
    this.setDesktopLayout(next.id, true);
    return next.id;
  }

  /**
   * 按屏幕方向偏好联动切换对应布局（供顶栏菜单及设置抽屉方向按钮复用）。
   * @param {'landscape'|'portrait'|'auto'} mode 目标屏幕方向
   * @param {boolean} notify 是否弹出轻提示
   */
  applyOrientationWithLayout(mode, notify = true) {
    if (typeof this.applyOrientation === 'function') {
      this.applyOrientation(mode, notify);
    }
    if (!this.isWideLayoutEnv()) return;
    if (mode === 'portrait') {
      this.setDesktopLayout('portrait', false, { syncOrientation: false });
    } else if (mode === 'landscape' && this.desktopLayout === 'portrait') {
      const saved = safeStorage.get('quiz_last_landscape_layout');
      const fallback = ['full', 'split-analysis', 'split-options'].includes(saved) ? saved : 'full';
      this.setDesktopLayout(fallback, false, { syncOrientation: false });
    }
  }

  /**
   * 关闭顶栏布局与横竖屏弹出菜单。
   */
  closeDesktopLayoutMenu() {
    const menu = document.getElementById('desktop-layout-menu');
    const btn = document.getElementById('desktop-layout-btn');
    if (menu) menu.hidden = true;
    if (btn && typeof btn.setAttribute === 'function') btn.setAttribute('aria-expanded', 'false');
  }

  /**
   * 同步顶部布局切换按钮、弹出菜单及设置抽屉分段控件状态。
   */
  syncDesktopLayoutUI() {
    const opts = this.getDesktopLayoutOptions();
    const cur = this.desktopLayout || this.loadDesktopLayout();
    const activeOpt = opts.find(item => item.id === cur) || opts[0];

    const btn = document.getElementById('desktop-layout-btn');
    const btnText = document.getElementById('desktop-layout-btn-text');
    if (btnText) btnText.textContent = activeOpt.shortLabel;
    if (btn) btn.title = `当前布局：${activeOpt.label}（点击选择布局与横竖屏）`;

    const syncOptGroup = (root) => {
      if (!root || typeof root.querySelectorAll !== 'function') return;
      root.querySelectorAll('[data-desktop-layout-opt]').forEach(el => {
        const isActive = el.dataset.desktopLayoutOpt === activeOpt.id;
        el.classList.toggle('active', isActive);
        if (typeof el.setAttribute === 'function') el.setAttribute('aria-pressed', String(isActive));
      });
    };
    syncOptGroup(document.getElementById('settings-desktop-layout-seg'));
    syncOptGroup(document.getElementById('desktop-layout-menu'));

    if (typeof this.updateOrientationButton === 'function') {
      this.updateOrientationButton();
    }
  }

  /**
   * 初始化电脑端与平板端统一的刷题布局及横竖屏菜单事件。
   */
  initDesktopLayoutUI() {
    if (!this.isWideLayoutEnv()) {
      if (document.body) {
        if (typeof document.body.setAttribute === 'function') document.body.setAttribute('data-wide-layout', 'false');
        if (typeof document.body.removeAttribute === 'function') document.body.removeAttribute('data-desktop-layout');
      }
      return;
    }

    this.desktopLayout = this.loadDesktopLayout();
    if (this.desktopLayout !== 'portrait') {
      this._lastLandscapeLayout = this.desktopLayout;
    }
    if (document.body) {
      document.body.setAttribute('data-wide-layout', 'true');
      document.body.setAttribute('data-desktop-layout', this.desktopLayout);
    }
    this.syncDesktopLayoutUI();
    this.initDesktopSplitters();
    this.syncDesktopSplitWidth();

    const btn = document.getElementById('desktop-layout-btn');
    const menu = document.getElementById('desktop-layout-menu');
    const wrap = document.getElementById('desktop-layout-menu-wrap');
    if (btn && !btn.dataset.dlBound) {
      btn.dataset.dlBound = '1';
      btn.addEventListener('click', (e) => {
        if (menu) {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          const willOpen = Boolean(menu.hidden);
          menu.hidden = !willOpen;
          if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-expanded', String(willOpen));
          if (willOpen) {
            const orientSec = menu.querySelector && menu.querySelector('.dl-menu-orient-section');
            if (orientSec) orientSec.hidden = !this.isOrientationControlEnv();
            this.syncDesktopLayoutUI();
          }
        } else {
          this.cycleDesktopLayout();
        }
      });
    }

    if (menu && !menu.dataset.dlBound) {
      menu.dataset.dlBound = '1';
      menu.querySelectorAll('[data-desktop-layout-opt]').forEach(el => {
        el.addEventListener('click', (e) => {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          this.setDesktopLayout(el.dataset.desktopLayoutOpt, true);
          this.closeDesktopLayoutMenu();
        });
      });
      menu.querySelectorAll('[data-orientation-opt]').forEach(el => {
        el.addEventListener('click', (e) => {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          this.applyOrientationWithLayout(el.dataset.orientationOpt, true);
          this.closeDesktopLayoutMenu();
        });
      });
      if (!this._dlMenuOutsideBound) {
        this._dlMenuOutsideBound = true;
        document.addEventListener('click', (e) => {
          if (!menu.hidden && wrap && !wrap.contains(e.target)) {
            this.closeDesktopLayoutMenu();
          }
        });
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && !menu.hidden) {
            this.closeDesktopLayoutMenu();
          }
        });
      }
    }

    const seg = document.getElementById('settings-desktop-layout-seg');
    if (seg && !seg.dataset.dlBound) {
      seg.dataset.dlBound = '1';
      seg.querySelectorAll('[data-desktop-layout-opt]').forEach(el => {
        el.addEventListener('click', () => {
          this.setDesktopLayout(el.dataset.desktopLayoutOpt, true);
        });
      });
    }
  }

  syncDesktopSplitWidth(percent) {
    const layout = this.desktopLayout;
    if (layout !== 'split-analysis' && layout !== 'split-options') return;
    if (percent == null) {
      const saved = Number(safeStorage.get(`quiz_desktop_width_${layout}`));
      percent = saved >= 20 && saved <= 80 ? saved : (layout === 'split-analysis' ? 53.5 : 46.5);
    }
    const width = Math.round(Math.min(60, Math.max(20, percent)) * 10) / 10;
    document.documentElement.style.setProperty('--dl-left-width', `${width}fr`);
    document.documentElement.style.setProperty('--dl-right-width', `${100 - width}fr`);
    document.querySelectorAll('.dl-splitter').forEach(handle => handle.setAttribute('aria-valuenow', String(width)));
    return width;
  }

  initDesktopSplitters() {
    document.querySelectorAll('.dl-splitter').forEach(handle => {
      if (handle.dataset.bound) return;
      handle.dataset.bound = 'true';
      const workspace = handle.parentElement;
      let drag = null;
      let fadeTimer;
      const reveal = () => {
        clearTimeout(fadeTimer);
        handle.classList.add('is-visible');
        if (!drag) fadeTimer = setTimeout(() => handle.classList.remove('is-visible'), 900);
      };
      const save = (layout, width) => safeStorage.set(`quiz_desktop_width_${layout}`, String(width));
      handle.addEventListener('pointerenter', reveal);
      handle.addEventListener('pointerleave', () => {
        if (!drag) handle.classList.remove('is-visible');
      });
      handle.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.button !== 0 || drag) return;
        event.preventDefault();
        handle.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, layout: this.desktopLayout };
        reveal();
      });
      handle.addEventListener('pointermove', event => {
        reveal();
        if (drag?.id !== event.pointerId || drag.layout !== this.desktopLayout) return;
        const box = workspace.getBoundingClientRect();
        const gap = parseFloat(getComputedStyle(workspace).columnGap);
        if (!(box.width > gap)) return;
        drag.width = this.syncDesktopSplitWidth(100 * (event.clientX - box.left - gap / 2) / (box.width - gap));
      });
      const finish = event => {
        if (drag?.id !== event.pointerId) return;
        if (drag.width != null) save(drag.layout, drag.width);
        drag = null;
        reveal();
      };
      handle.addEventListener('lostpointercapture', finish);
      handle.addEventListener('pointerup', finish);
      handle.addEventListener('pointercancel', finish);
      handle.addEventListener('keydown', event => {
        const current = Number(handle.getAttribute('aria-valuenow'));
        const widths = { ArrowLeft: current - 2, ArrowRight: current + 2, Home: 20, End: 60 };
        if (!Object.hasOwn(widths, event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        save(this.desktopLayout, this.syncDesktopSplitWidth(widths[event.key]));
      });
    });
  }

  // ================= ⌨️ 电脑端专属自定义键盘快捷键系统 =================

  /**
   * 判定当前运行环境是否为电脑端（仅 Windows 桌面端 / PC 浏览器启用自定义快捷键，手机与平板触控端关闭）。
   * @returns {boolean} 是否为电脑端环境
   */
  isDesktopShortcutEnv() {
    try {
      if (window.__QUIZSHELL_DESKTOP__ || (window.pywebview && window.pywebview.api)) {
        return true;
      }
      if (window.AndroidBridge || window.AndroidNative) {
        return false;
      }
      if (document.body && (
        document.body.classList.contains('is-tablet-edition') ||
        document.body.getAttribute('data-platform') === 'tablet' ||
        document.body.getAttribute('data-platform') === 'mobile'
      )) {
        return false;
      }
      const ua = navigator.userAgent || '';
      if (/Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony/i.test(ua)) {
        return false;
      }
      if (typeof navigator !== 'undefined' && /Macintosh/i.test(ua) && Number(navigator.maxTouchPoints || 0) > 1) {
        return false;
      }
      if (window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches) {
        return false;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * 获取全部可自定义的快捷键动作注册表（按功能分组）。
   * @returns {Array<{id: string, group: string, label: string, hint: string, defaultKey: string, legacyAliases?: string[]}>}
   */
  getShortcutSchema() {
    return [
      // 一、答题操作
      { id: 'opt_a', group: '答题操作', label: '选择选项 A', hint: '单选 / 多选 / 判断快速选 A', defaultKey: 'A' },
      { id: 'opt_b', group: '答题操作', label: '选择选项 B', hint: '单选 / 多选 / 判断快速选 B', defaultKey: 'B' },
      { id: 'opt_c', group: '答题操作', label: '选择选项 C', hint: '单选 / 多选快速选 C', defaultKey: 'C' },
      { id: 'opt_d', group: '答题操作', label: '选择选项 D', hint: '单选 / 多选快速选 D', defaultKey: 'D' },
      { id: 'opt_e', group: '答题操作', label: '选择选项 E', hint: '5/6 选项题选 E（默认与展开解析智能复用）', defaultKey: 'E' },
      { id: 'opt_f', group: '答题操作', label: '选择选项 F', hint: '6 选项题选 F（默认与收藏智能复用）', defaultKey: 'F' },
      { id: 'submit_multi', group: '答题操作', label: '提交多选答案', hint: '多选题勾选后确认提交', defaultKey: 'Enter' },
      { id: 'redo_question', group: '答题操作', label: '重做当前题目', hint: '清除本题作答状态重新作答', defaultKey: 'Backspace', legacyAliases: ['Delete', '0'] },

      // 二、导航与翻页
      { id: 'nav_prev', group: '导航与翻页', label: '切换到上一题', hint: '练习与全真模考均生效', defaultKey: 'ArrowLeft', legacyAliases: ['PageUp'] },
      { id: 'nav_next', group: '导航与翻页', label: '切换到下一题', hint: '练习与全真模考均生效', defaultKey: 'ArrowRight', legacyAliases: ['PageDown'] },
      { id: 'nav_space_next', group: '导航与翻页', label: '已答 / 背题翻下一题', hint: '已作答或背题模式下快速顺滑翻页', defaultKey: 'Space' },
      { id: 'jump_unanswered', group: '导航与翻页', label: '跳到下一道未答题', hint: '按住 Shift 可反向跳上一道未答题', defaultKey: 'Tab' },
      { id: 'jump_wrong', group: '导航与翻页', label: '跳到下一道错题', hint: '按住 Shift 可反向跳上一道错题', defaultKey: 'N' },

      // 四、辅助效率工具
      { id: 'toggle_recite', group: '辅助效率工具', label: '切换刷题 / 背题模式', hint: '一键进入或退出快速背题', defaultKey: 'R' },
      { id: 'toggle_recite_opt_trans', group: '辅助效率工具', label: '背题隐藏 / 显示选项汉译', hint: '背题模式下切换选项中文翻译的隐藏与显示', defaultKey: 'T' },
      { id: 'toggle_fav', group: '辅助效率工具', label: '收藏 / 取消收藏本题', hint: '快捷加入或移出收藏夹', defaultKey: 'F', legacyAliases: ['S'] },
      { id: 'open_sheet', group: '辅助效率工具', label: '打开答题卡速览', hint: '练习与全真模考均可打开答题卡', defaultKey: 'M', legacyAliases: ['G'] },
      { id: 'open_search', group: '辅助效率工具', label: '全局搜索题干 / 题号', hint: '打开答题卡并直接聚焦搜索框', defaultKey: '/', legacyAliases: ['Ctrl+F'] },
      { id: 'toggle_analysis', group: '辅助效率工具', label: '展开 / 折叠详细解析', hint: '已作答或背题模式下收放解析区', defaultKey: 'E' },
        { id: 'toggle_immersive', group: '辅助效率工具', label: '切换全屏沉浸刷题', hint: '一键进入或退出无干扰沉浸视图', defaultKey: 'F11' },
    ];
  }

  /**
   * 获取默认快捷键键值字典。
   * @returns {Record<string, string>}
   */
  getDefaultShortcuts() {
    const map = {};
    this.getShortcutSchema().forEach(item => {
      map[item.id] = item.defaultKey;
    });
    return map;
  }

  /**
   * 从本地存储加载电脑端自定义快捷键配置（非电脑端固定返回默认键位）。
   * @returns {Record<string, string>}
   */
  loadCustomShortcuts() {
    const defaults = this.getDefaultShortcuts();
    if (!this.isDesktopShortcuts) return defaults;
    try {
      const raw = safeStorage.get('quiz_custom_shortcuts_v1');
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        Object.keys(defaults).forEach(id => {
          if (typeof parsed[id] === 'string') {
            defaults[id] = parsed[id].trim();
          }
        });
      }
    } catch (e) {
      Diag.push('shortcuts', e);
    }
    return defaults;
  }

  /**
   * 持久化保存电脑端自定义快捷键配置。
   */
  saveCustomShortcuts() {
    if (!this.isDesktopShortcuts) return;
    try {
      safeStorage.set('quiz_custom_shortcuts_v1', JSON.stringify(this.customShortcuts || this.getDefaultShortcuts()));
    } catch (e) {
      Diag.push('shortcuts', e);
    }
  }

  /**
   * 获取指定动作当前实际生效的标准快捷键标识。
   * @param {string} actionId 动作 ID
   * @returns {string} 标准快捷键字符串
   */
  getEffectiveShortcutKey(actionId) {
    const defaults = this.getDefaultShortcuts();
    if (!this.isDesktopShortcuts || !this.customShortcuts) {
      return defaults[actionId] || '';
    }
    if (Object.prototype.hasOwnProperty.call(this.customShortcuts, actionId)) {
      return this.customShortcuts[actionId] || '';
    }
    return defaults[actionId] || '';
  }

  /**
   * 将原生 KeyboardEvent 标准化为统一键位标识（如 'A'、'Space'、'ArrowLeft'、'Ctrl+F'）。
   * @param {KeyboardEvent} e 键盘事件对象
   * @param {boolean} ignoreShift 是否忽略 Shift 修饰（用于支持 Shift+Tab / Shift+N 反向跳转）
   * @returns {string|null} 标准化键名；若仅为纯修饰键则返回 null
   */
  normalizeShortcutEvent(e, ignoreShift = false) {
    if (!e) return null;
    const rawKey = e.key || '';
    if (['Control', 'Shift', 'Alt', 'Meta', 'OS', 'Dead', 'Process', 'Unidentified'].includes(rawKey)) {
      return null;
    }

    let mainKey = rawKey;
    if (rawKey === ' ' || e.code === 'Space') {
      mainKey = 'Space';
    } else if (/^Numpad[0-9]$/.test(e.code || '')) {
      mainKey = e.code.replace('Numpad', '');
    } else if (rawKey.length === 1) {
      mainKey = rawKey.toUpperCase();
    }

    const mods = [];
    if (e.ctrlKey || e.metaKey) mods.push('Ctrl');
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey && !ignoreShift) {
      // 像 ? / ! / _ 等由 Shift 产生的标点符号，不重复叠加 Shift+
      const isAlphaOrSpecial = /^[A-Z0-9]$/.test(mainKey) || mainKey.length > 1;
      if (isAlphaOrSpecial) mods.push('Shift');
    }

    return mods.length ? `${mods.join('+')}+${mainKey}` : mainKey;
  }

  /**
   * 检查键位是否属于禁止覆盖的系统保留键，防止锁死浏览器复制、刷新或退出功能。
   * @param {string} keyStr 标准化键名
   * @returns {boolean}
   */
  isForbiddenShortcutKey(keyStr) {
    const blocked = new Set([
      'Escape', 'F12', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+A',
      'Ctrl+Z', 'Ctrl+Y', 'Ctrl+R', 'Ctrl+P', 'Ctrl+W', 'Ctrl+T',
      'Ctrl+N', 'Ctrl+S', 'Ctrl+U', 'Alt+F4'
    ]);
    return blocked.has(keyStr);
  }

  /**
   * 将标准键位字符串格式化为键帽友好展示文案。
   * @param {string} keyStr 标准键名
   * @returns {string} 展示文案
   */
  formatShortcutKey(keyStr) {
    if (!keyStr) return '未设置';
    const displayMap = {
      ArrowLeft: '←',
      ArrowRight: '→',
      ArrowUp: '↑',
      ArrowDown: '↓',
      Space: 'Space 空格',
      Enter: 'Enter 回车',
      Backspace: 'Backspace',
      Delete: 'Del',
      PageUp: 'PageUp',
      PageDown: 'PageDown',
      Tab: 'Tab',
    };
    if (displayMap[keyStr]) return displayMap[keyStr];
    return keyStr
      .replace(/ArrowLeft/g, '←')
      .replace(/ArrowRight/g, '→')
      .replace(/ArrowUp/g, '↑')
      .replace(/ArrowDown/g, '↓')
      .replace(/\bSpace\b/g, 'Space');
  }

  /**
   * 判断两个动作是否允许合法共享同一个按键（如 6 选项题的 E/F 与解析折叠/收藏按上下文自动分流）。
   * @param {string} a 动作 ID 1
   * @param {string} b 动作 ID 2
   * @returns {boolean}
   */
  canShortcutsCoexist(a, b) {
    const pair = [a, b].sort().join('|');
    return pair === 'opt_e|toggle_analysis' || pair === 'opt_f|toggle_fav';
  }

  /**
   * 判断当前键盘事件是否命中指定动作（兼容未改绑时的历史备用键）。
   * @param {KeyboardEvent} e 键盘事件
   * @param {string} actionId 动作 ID
   * @param {{allowShift?: boolean}} opts 可选配置
   * @returns {boolean}
   */
  matchShortcut(e, actionId, opts = {}) {
    const targetKey = this.getEffectiveShortcutKey(actionId);
    if (!targetKey) return false;

    const allowShift = Boolean(opts.allowShift);
    const pressed = this.normalizeShortcutEvent(e, allowShift);
    if (!pressed) return false;

    if (pressed === targetKey) return true;

    // 仅当该动作仍使用出厂默认键时，才启用历史兼容备用键（且该备用键未被用户绑定到其他动作）
    const schemaItem = this.getShortcutSchema().find(item => item.id === actionId);
    if (schemaItem && schemaItem.legacyAliases && targetKey === schemaItem.defaultKey) {
      if (schemaItem.legacyAliases.includes(pressed)) {
        const allBindings = this.customShortcuts || this.getDefaultShortcuts();
        const occupiedByOther = Object.keys(allBindings).some(
          otherId => otherId !== actionId && !this.canShortcutsCoexist(actionId, otherId) && allBindings[otherId] === pressed
        );
        if (!occupiedByOther) return true;
      }
    }
    return false;
  }

  /**
   * 为指定动作绑定新快捷键（仅电脑端生效；如与已有动作冲突则自动互换键位）。
   * @param {string} actionId 动作 ID
   * @param {string} newKey 新标准键名
   * @returns {boolean} 是否绑定成功
   */
  setCustomShortcut(actionId, newKey) {
    if (!this.isDesktopShortcuts) return false;
    const schema = this.getShortcutSchema();
    const targetItem = schema.find(item => item.id === actionId);
    if (!targetItem) return false;

    if (this.isForbiddenShortcutKey(newKey)) {
      this.showToast(`按键「${this.formatShortcutKey(newKey)}」为系统保留键，不能覆盖`);
      return false;
    }

    if (!this.customShortcuts) this.customShortcuts = this.loadCustomShortcuts();
    const prevKey = this.getEffectiveShortcutKey(actionId);
    if (prevKey === newKey) {
      this.showToast(`「${targetItem.label}」已保持为 ${this.formatShortcutKey(newKey)}`);
      return true;
    }

    // 全量冲突检测：收集所有不可共存且占用 newKey 的动作（解决 E/F 默认双绑定只交换首项而遮蔽次项的缺陷）
    const conflicts = [];
    for (const item of schema) {
      if (item.id === actionId) continue;
      if (this.canShortcutsCoexist(actionId, item.id)) continue;
      if (this.getEffectiveShortcutKey(item.id) === newKey) {
        conflicts.push(item);
      }
    }

    let swappedItem = null;
    const clearedItems = [];
    if (conflicts.length > 0) {
      swappedItem = conflicts[0];
      this.customShortcuts[swappedItem.id] = prevKey;
      for (let ci = 1; ci < conflicts.length; ci++) {
        this.customShortcuts[conflicts[ci].id] = '';
        clearedItems.push(conflicts[ci]);
      }
    }

    this.customShortcuts[actionId] = newKey;
    this.saveCustomShortcuts();
    this.syncShortcutBadgesUI();
    this.renderKeyboardShortcutsModal();

    if (swappedItem && clearedItems.length > 0) {
      const clearedNames = clearedItems.map(x => `「${x.label}」`).join('、');
      this.showToast(
        `已将「${targetItem.label}」设为 ${this.formatShortcutKey(newKey)}，与「${swappedItem.label}」互换为 ${this.formatShortcutKey(prevKey)}，并解除${clearedNames}的冲突键位`
      );
    } else if (swappedItem) {
      this.showToast(`已将「${targetItem.label}」设为 ${this.formatShortcutKey(newKey)}，并与「${swappedItem.label}」互换为 ${this.formatShortcutKey(prevKey)}`);
    } else {
      this.showToast(`已将「${targetItem.label}」快捷键设为 ${this.formatShortcutKey(newKey)}`);
    }
    return true;
  }

  /**
   * 将电脑端所有自定义快捷键一键恢复为默认配置。
   */
  resetCustomShortcuts() {
    if (!this.isDesktopShortcuts) return;
    this._recordingShortcutAction = null;
    this._shortcutPreview = null;
    this.customShortcuts = this.getDefaultShortcuts();
    safeStorage.remove('quiz_custom_shortcuts_v1');
    this.syncShortcutBadgesUI();
    this.renderKeyboardShortcutsModal();
    this.showToast('已将全部快捷键恢复为出厂默认 ↺');
  }
}, {
  published: 'desktopLayout',
  inputs: 'currentOrientation dom isDesktopShortcuts',
  state: '_dlMenuOutsideBound _lastLandscapeLayout _recordingShortcutAction _shortcutPreview contentFontScale' + ' ' +
    'customShortcuts desktopLayout fontScales',
  elements: 'examQuestionTitle questionTitle',
  services: 'applyOrientation fitQuestionFontSize renderKeyboardShortcutsModal showToast syncFontBubble' + ' ' +
    'syncShortcutBadgesUI updateOrientationButton'
});
