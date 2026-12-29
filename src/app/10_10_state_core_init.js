// [分片→app.js] 主题、方向、首屏、题库加载和练习位置恢复｜只改分片；改完 npm run build:app
QuizFeatures.define(class StartupAndPreferences {

  /**
   * 按需空闲预热轮机/英汉词典：仅当前题库前若干题含英文内容且尚未排期时加载，避免纯中文题库冷启动空耗。
   */
  maybeWarmMarineDict() {
    if (window.MARINE_DICT || this._dictWarmScheduled) return;
    const list = Array.isArray(this.currentList) ? this.currentList : [];
    const limit = Math.min(list.length, 5);
    let hasEnglishSample = false;
    for (let i = 0; i < limit; i++) {
      const q = list[i];
      if (!q) continue;
      const txt = String(q.stem || q.question || '').replace(/<[^>]*>/g, ' ');
      if (/[A-Za-z]{4,}/.test(txt)) {
        hasEnglishSample = true;
        break;
      }
    }
    if (!hasEnglishSample) return;
    this._dictWarmScheduled = true;
    const warmDict = () => {
      try { MarineDictLoader.ensure(); } catch (_) {}
    };
    const isMobileShell = Boolean(
      window.AndroidBridge || window.__SecurityEngine ||
      /Android|HarmonyOS|OpenHarmony/i.test(navigator.userAgent || '') ||
      (document.body && document.body.classList.contains('is-tablet-edition'))
    );
    const delayMs = isMobileShell ? 9000 : 4000;
    const scheduleIdle = () => {
      if (window.MARINE_DICT) return;
      if (typeof document !== 'undefined' && document.hidden) {
        const onVisible = () => {
          if (document.hidden) return;
          document.removeEventListener('visibilitychange', onVisible);
          scheduleIdle();
        };
        document.addEventListener('visibilitychange', onVisible);
        return;
      }
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(warmDict, { timeout: 2500 });
      } else {
        warmDict();
      }
    };
    setTimeout(scheduleIdle, delayMs);
  }

  /**
   * 解析题目标准答案键（兼容未走导入器归一化的文字型判断题答案如 "False"/"True"/"正确"/"错误" 映射到 A/B 选项键）。
   */
  resolveCanonicalAnswerKeys(q) {
    if (!q) return '';
    const norm = this.normalizeAnswerKeys(q.answer);
    if (!norm) return '';
    const opts = Array.isArray(q.options) ? q.options.filter(o => o && o.key != null) : [];
    if (!opts.length) return norm;
    const optKeys = opts.map(o => String(o.key || '').trim().toUpperCase());
    if (optKeys.includes(norm)) return norm;

    const TRUE_ANS = new Set(['TRUE', 'T', '正确', '对', 'YES', 'Y', '√', '✓', '1']);
    const FALSE_ANS = new Set(['FALSE', 'F', '错误', '错', 'NO', 'N', '×', '✕', '✗', '0']);
    let wantTruth = null;
    if (TRUE_ANS.has(norm)) wantTruth = true;
    else if (FALSE_ANS.has(norm)) wantTruth = false;

    if (wantTruth !== null) {
      const TRUE_OPT_RE = /^(?:正确|对|是|true|yes|right|t|√|✓)$/i;
      const FALSE_OPT_RE = /^(?:错误|错|否|不正确|false|no|wrong|f|×|✕|✗)$/i;
      for (const o of opts) {
        const plain = this.cleanOptionText(o.text || '').trim();
        if (wantTruth && TRUE_OPT_RE.test(plain)) return String(o.key).trim().toUpperCase();
        if (!wantTruth && FALSE_OPT_RE.test(plain)) return String(o.key).trim().toUpperCase();
      }
      for (const o of opts) {
        const plain = this.cleanOptionText(o.text || '').trim().toLowerCase();
        if (wantTruth && (plain === '正确' || plain === '对' || plain === 'true' || (plain.includes('正确') && !plain.includes('不正确')))) {
          return String(o.key).trim().toUpperCase();
        }
        if (!wantTruth && (plain === '错误' || plain === '错' || plain === 'false' || plain.includes('错误') || plain.includes('不正确'))) {
          return String(o.key).trim().toUpperCase();
        }
      }
    }
    return norm;
  }

  /**
   * 统一清空隐形考官抽测进行态与展示态，避免切题/切章/重置后界面滞留旧抽测题。
   */
  clearStealthState() {
    this._activeStealthQuestion = null;
    this._viewingStealthQuestion = null;
  }

  /**
   * 统一检查页面上是否有任何模态弹窗、抽屉或全屏覆盖层处于打开状态。
   * 支持可选配置对象 `{ ignoreHome: true }`：用于在大厅内部唤起全局搜索面板时豁免 `#abyss-home-view` 本身。
   */
  /**
   * 统一检测当前是否打开了任意模态弹窗、全屏功能页或侧边抽屉，用于拦截全局快捷键（委托 OverlayStack 单一事实源）。
   * 支持可选配置对象 `{ ignoreHome: true }`：用于在大厅内部唤起全局搜索面板时豁免 `#abyss-home-view` 本身。
   */
  isAnyModalOrDrawerOpen(opts) {
    return this.$hasOverlay(opts);
  }


  // 优雅平滑解散启动页动画，并根据状态引导进入免责声明提示页
  dismissSplashScreen() {
    const splash = document.getElementById('app-splash-screen');
    const noticeScreen = document.getElementById('app-notice-screen');

    // 永久免提示权限仅在弹满 2 遍之后且用户主动勾选记住时才生效
    const isPermanentAgreed = safeStorage.get('quiz_notice_permanent_agreed') === 'true';

    // 启动页最短停留时间：桌面端进程已在壳启动期间完成预热，缩短至 180ms 实现秒开；Web/移动端保持 800ms
    const minSplashDuration = window.__QUIZSHELL_DESKTOP__ ? 180 : 800;
    const elapsed = Date.now() - (window._splashStartTime || Date.now());
    const remaining = Math.max(0, minSplashDuration - elapsed);

    setTimeout(() => {
      if (splash && !splash._isDismissed) {
        splash._isDismissed = true;
        splash.classList.add('splash-hiding');
        setTimeout(() => {
          splash.style.display = 'none';
        }, 480);
      }

      // 每次重新启动程序均弹出一遍；弹满 2 遍之后才开放不再提示权限
      if (!isPermanentAgreed && noticeScreen) {
        this.openNoticeScreen();
      }
    }, remaining);
  }

  // 打开使用须知与免责声明提示页
  openNoticeScreen() {
    const noticeScreen = (this.dom && this.dom.appNoticeScreen) || document.getElementById('app-notice-screen');
    if (!noticeScreen) return;

    // 获取历史已经完整阅读并同意过的遍数
    const shownCount = parseInt(safeStorage.get('quiz_notice_shown_count') || '0', 10);
    const rememberWrapper = (this.dom && this.dom.noticeRememberWrapper) || document.getElementById('notice-remember-wrapper');
    const rememberCheckbox = (this.dom && this.dom.noticeRememberCheckbox) || document.getElementById('notice-remember-checkbox');
    const rememberText = (this.dom && this.dom.noticeRememberText) || document.getElementById('notice-remember-text');
    const countBadge = (this.dom && this.dom.noticeCountBadge) || document.getElementById('notice-count-badge');

    if (shownCount < 2) {
      // 🔒 前 2 遍：强制每次启动必读确认，彻底不给“不再提示”权限！
      if (rememberWrapper) rememberWrapper.style.display = 'none';
      if (rememberCheckbox) rememberCheckbox.checked = false;
      if (countBadge) {
        countBadge.style.display = 'flex';
        countBadge.innerHTML = `<span class="badge-tag">必读确认</span><span>第 <strong class="badge-highlight">${shownCount + 1}</strong>/2 遍启动安全声明 · 满 2 遍后开放不再提示权限</span>`;
      }
    } else {
      // 🔓 已弹过 2 遍：正式开放“不再提示”权限！
      if (rememberWrapper) rememberWrapper.style.display = 'flex';
      if (rememberCheckbox) rememberCheckbox.checked = true;
      if (rememberText) rememberText.textContent = '已满 2 遍必读确认，本机记住选择不再提示';
      if (countBadge) countBadge.style.display = 'none';
    }

    noticeScreen.style.display = 'flex';
    noticeScreen.classList.remove('notice-hiding');
    void noticeScreen.offsetWidth; // 触发回流激活动画
    noticeScreen.classList.add('notice-visible');
  }

  // 关闭使用须知与免责声明并进入题库（必须用户主动点击“同意进入题库”）
  dismissNoticeScreen() {
    const noticeScreen = (this.dom && this.dom.appNoticeScreen) || document.getElementById('app-notice-screen');
    if (!noticeScreen) return;

    const shownCount = parseInt(safeStorage.get('quiz_notice_shown_count') || '0', 10);
    const checkbox = (this.dom && this.dom.noticeRememberCheckbox) || document.getElementById('notice-remember-checkbox');

    if (shownCount >= 2) {
      // 已满 2 遍后，若用户勾选了不再提示，则永久记住免弹
      if (checkbox && checkbox.checked) {
        safeStorage.set('quiz_notice_permanent_agreed', 'true');
      }
    }
    // 累计增加已同意遍数，并同步标记快速上手已阅（首次启动不再二次弹窗）
    safeStorage.set('quiz_notice_shown_count', (shownCount + 1).toString());
    safeStorage.set('quiz_onboarding_done', 'true');

    noticeScreen.classList.remove('notice-visible');
    noticeScreen.classList.add('notice-hiding');
    setTimeout(() => {
      noticeScreen.style.display = 'none';
      if (typeof this.maybePromptResumeExamDraft === 'function') {
        try { this.maybePromptResumeExamDraft(); } catch (_) {}
      }
    }, 340);
  }

  // 用户点击“不同意并退出”的处理逻辑（严禁放行进入题库，真正安全退出）
  exitApp() {
    // 1. 若处于 Android 原生 WebView 环境，调用原生 exitApp 退出整个应用
    try {
      if (window.__SecurityEngine && typeof window.__SecurityEngine.exitApp === 'function') {
        window.__SecurityEngine.exitApp();
        return;
      }
    } catch (e) { Diag.push('app', e); }

    // 2. 若处于电脑端 Android 仿真器环境，向父容器发送退出指令
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'ANDROID_SYS_ACTION', action: 'exit' }, '*');
        return;
      }
    } catch (e) { Diag.push('app', e); }

    // 3. 若处于普通浏览器中尝试直接关闭窗口
    try {
      window.close();
    } catch (e) { Diag.push('app', e); }

    // 4. 若无法自动关闭窗口，将通知页替换为明确的阻断提示页，绝不放行进入题库
    const noticeScreen = (this.dom && this.dom.appNoticeScreen) || document.getElementById('app-notice-screen');
    if (noticeScreen) {
      noticeScreen.innerHTML = `
        <div class="notice-ambient-glow"></div>
        <div class="notice-wrapper" style="text-align: center; padding: 36px 20px;">
          <div style="font-size: 2.4rem; margin-bottom: 14px; color: var(--ink-3); display: flex; justify-content: center;"><svg class="ic" aria-hidden="true" style="width: 1em; height: 1em;"><use href="#i-ban"></use></svg></div>
          <h2 style="font-size: 1.3rem; font-weight: 800; margin: 0 0 10px; color: var(--ink);">已退出题库程序</h2>
          <p style="font-size: 0.88rem; color: var(--ink-2); line-height: 1.6; margin-bottom: 24px;">
            您已选择暂不同意《使用须知与免责声明》。<br>必须同意本须知与免责条款方可进入题库备考。
          </p>
          <button onclick="location.reload()" class="notice-confirm-btn" style="width: 100%; justify-content: center;">
            <span>重新阅读并同意进入</span>
          </button>
        </div>
      `;
    }
  }

  // 初始化题库
  initBanks() {
    if (window.QUESTION_BANKS && Array.isArray(window.QUESTION_BANKS) && window.QUESTION_BANKS.length > 0) {
      return window.QUESTION_BANKS;
    }
    if (window.QUESTION_BANK && Array.isArray(window.QUESTION_BANK)) {
      return [{
        id: "default",
        name: "默认题库",
        description: "本地题库练习",
        chapters: [{ id: "default_ch", title: "全部章节", questionCount: window.QUESTION_BANK.length, sections: [] }],
        questions: window.QUESTION_BANK
      }];
    }
    return [];
  }

  // 主题系统管理 (日间 ☀️ / 夜间 🌙)
  syncThemeColorMeta() {
    const meta = document.querySelector('meta[name="theme-color"]');
    const colors = { light: '#f3f7fc', dark: '#08284f' };
    if (meta) meta.setAttribute('content', colors[this.currentTheme] || colors.light);
  }

  initTheme() {
    this.themes = ['light', 'dark'];
    this.themeLabels = {
      light: { icon: 'i-sun', text: '日间' },
      dark: { icon: 'i-moon', text: '夜间' }
    };
    const savedTheme = safeStorage.get('quiz_theme_mode');
    this.currentTheme = this.themes.includes(savedTheme) ? savedTheme : 'light';
    if (savedTheme && savedTheme !== this.currentTheme) safeStorage.set('quiz_theme_mode', this.currentTheme);
    document.body.setAttribute('data-theme', this.currentTheme);
    if (document.documentElement) document.documentElement.setAttribute('data-theme', this.currentTheme);
    this.syncThemeColorMeta();
  }

  setTheme(theme, persist = true) {
    if (!this.themes || !this.themes.includes(theme)) return;
    this.currentTheme = theme;
    document.body.setAttribute('data-theme', theme);
    if (document.documentElement) document.documentElement.setAttribute('data-theme', theme);
    if (persist) safeStorage.set('quiz_theme_mode', theme);
    this.updateThemeButton();
    this.updateOrientationButton();
  }

  toggleTheme(origin) {
    const nextIdx = (this.themes.indexOf(this._uiRequestedTheme || this.currentTheme) + 1) % this.themes.length;
    const theme = this.themes[nextIdx];
    if (!this.$transition?.(theme, origin?.currentTarget || origin)) this.setTheme(theme);
  }

  updateThemeButton() {
    this.syncThemeColorMeta();
    const info = this.themeLabels[this.currentTheme] || this.themeLabels.light;
    if (this.dom.themeIcon && this.dom.themeIcon.querySelector?.('use')?.getAttribute('href') !== '#' + info.icon) {
      this.dom.themeIcon.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#' + info.icon + '"></use></svg>';
    }
    if (this.dom.themeText && this.dom.themeText.textContent !== info.text) this.dom.themeText.textContent = info.text;
    if (this.dom.themeToggleBtn) {
      this.dom.themeToggleBtn.title = '切换主题，当前：' + info.text;
    }
    // 同步设置中心的主题分段选中态
    document.querySelectorAll('[data-theme-opt]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.themeOpt === this.currentTheme);
    });
    const lobbyButton = document.getElementById('abyss-home-theme-btn');
    if (lobbyButton) {
      lobbyButton.title = '切换主题，当前：' + info.text;
      lobbyButton.setAttribute('aria-label', lobbyButton.title);
      const icon = lobbyButton.querySelector('use');
      if (icon) icon.setAttribute('href', '#' + info.icon);
    }
  }

  // 屏幕方向管理 (平板手持防晃防转：固定横屏 landscape / 固定竖屏 portrait / 自动旋转 auto)
  initOrientation() {
    this.orientations = ['landscape', 'portrait', 'auto'];
    this.orientationLabels = {
      landscape: { icon: 'i-screen-landscape', text: '固定横屏', desc: '已固定为横屏模式（手持防晃）' },
      portrait: { icon: 'i-screen-portrait', text: '固定竖屏', desc: '已固定为竖屏模式（手持防晃）' },
      auto: { icon: 'i-screen-auto', text: '自动旋转', desc: '已恢复自动旋转（跟随平板传感器）' }
    };
    let saved = safeStorage.get('quiz_orientation_lock');
    if (!saved && window.__SecurityEngine && typeof window.__SecurityEngine.getScreenOrientation === 'function') {
      try {
        const nativeSaved = window.__SecurityEngine.getScreenOrientation();
        if (nativeSaved && ['landscape', 'portrait', 'auto'].includes(nativeSaved)) {
          saved = nativeSaved;
        }
      } catch (e) {}
    }
    // 平板环境下默认锁定横屏，避免手持时随意晃动；若布局已选竖屏样式则同步竖屏
    if (!saved) {
      const savedLayout = safeStorage.get('quiz_desktop_layout');
      const isTablet = document.body.classList.contains('is-tablet-edition')
        || (window.matchMedia && window.matchMedia('(min-width: 800px)').matches);
      if (savedLayout === 'portrait' && isTablet) {
        saved = 'portrait';
      } else {
        saved = isTablet ? 'landscape' : 'auto';
      }
    }
    this.currentOrientation = saved;
    this.applyOrientation(this.currentOrientation, false);
  }

  applyOrientation(mode, notify = true) {
    if (!['landscape', 'portrait', 'auto'].includes(mode)) mode = 'auto';
    this.currentOrientation = mode;
    safeStorage.set('quiz_orientation_lock', mode);
    document.body.setAttribute('data-orientation-lock', mode);

    // 1. Android 原生桥接优先应用（调用 Activity.setRequestedOrientation）
    if (window.__SecurityEngine && typeof window.__SecurityEngine.setScreenOrientation === 'function') {
      try {
        window.__SecurityEngine.setScreenOrientation(mode);
      } catch (e) {
        console.warn('Native setScreenOrientation failed:', e);
      }
    }

    // 2. 现代 Web Screen Orientation API 尝试
    if (window.screen && window.screen.orientation) {
      try {
        if (mode === 'landscape' && typeof window.screen.orientation.lock === 'function') {
          window.screen.orientation.lock('landscape').catch(() => {});
        } else if (mode === 'portrait' && typeof window.screen.orientation.lock === 'function') {
          window.screen.orientation.lock('portrait').catch(() => {});
        } else if (typeof window.screen.orientation.unlock === 'function') {
          window.screen.orientation.unlock();
        }
      } catch (e) {}
    }

    this.updateOrientationButton();

    if (notify) {
      const info = this.orientationLabels[mode];
      const tip = info ? info.desc : '屏幕方向已切换';
      if (typeof this.showToast === 'function') {
        this.showToast(tip);
      }
    }
  }

  toggleOrientation() {
    const list = ['landscape', 'portrait', 'auto'];
    const nextIdx = (list.indexOf(this.currentOrientation) + 1) % list.length;
    this.applyOrientation(list[nextIdx], true);
  }

  updateOrientationButton() {
    const labels = this.orientationLabels || {
      landscape: { icon: 'i-screen-landscape', text: '固定横屏', desc: '已固定为横屏模式（手持防晃）' },
      portrait: { icon: 'i-screen-portrait', text: '固定竖屏', desc: '已固定为竖屏模式（手持防晃）' },
      auto: { icon: 'i-screen-auto', text: '自动旋转', desc: '已恢复自动旋转（跟随平板传感器）' }
    };
    const info = labels[this.currentOrientation] || labels.auto;
    const btn = document.getElementById('orientation-toggle-btn');
    const icon = document.getElementById('orientation-toggle-icon');
    if (icon) {
      icon.setAttribute('href', '#' + info.icon);
    }
    if (btn) {
      btn.title = `屏幕方向：${info.text}（点击切换横/竖/自动）`;
      btn.classList.toggle('active', this.currentOrientation !== 'auto');
    }
    // 同步设置抽屉与顶栏布局菜单的方向单选态
    document.querySelectorAll('[data-orientation-opt]').forEach(b => {
      const isActive = b.dataset.orientationOpt === this.currentOrientation;
      b.classList.toggle('active', isActive);
      if (typeof b.setAttribute === 'function') b.setAttribute('aria-pressed', String(isActive));
    });
  }

  // 持久化状态
  loadLastState() {
    return safeStorage.getJSON('quiz_last_state_v5', {});
  }

  restorePracticeRange(bank, state) {
    Object.assign(this, PracticeProgress.restore(bank, state));
  }

  getPracticeProgress(bankId) {
    if (!this._practiceProgress) this._practiceProgress = new Map();
    return PracticeProgress.read(this._practiceProgress, userStoreBridge, bankId);
  }

  getPracticeRangeKey() { return PracticeProgress.key(this); }
  getPracticeChapterKey() { return PracticeProgress.chapterKey(this); }

  rememberPracticePosition() {
    if (this._practiceTrail?.length) return;
    const question = this.currentList[this.currentIndex];
    const key = this.getPracticeRangeKey();
    if (!question || this.currentBankId == null || key !== this._renderedPracticeRangeKey) return;
    this.getPracticeProgress(this.currentBankId).positions[key] = {
      questionId: String(question.id), index: this.currentIndex
    };
  }

  saveLastState() {
    if (this._practiceTrail?.length) return;
    if (this._saveLastStateTimer) {
      clearTimeout(this._saveLastStateTimer);
      this._saveLastStateTimer = null;
    }
    if (this.currentBankId == null || this.getPracticeRangeKey() !== this._renderedPracticeRangeKey) return;
    this.rememberPracticePosition();
    const progress = this.getPracticeProgress(this.currentBankId);
    if (this.filterMode === 'wrong') progress.wrongFilters[this.getPracticeChapterKey()] = this.wrongCountFilter;
    if (['all', 'wrong', 'favorite'].includes(this.filterMode)) {
      progress.last = {
        chapterId: this.currentChapterId,
        sectionId: this.currentSectionId,
        filterMode: this.filterMode,
        wrongCountFilter: this.wrongCountFilter,
        index: this.currentIndex
      };
    }
    userStoreBridge.write(`progress:${this.currentBankId}`, progress, `quiz_practice_progress_v1_${this.currentBankId}`);
    safeStorage.setJSON('quiz_last_state_v5', {
      chapterId: 'all', sectionId: null, index: 0,
      ...progress.last,
      bankId: this.currentBankId,
    });
  }

  /**
   * 防抖持久化最近阅读进度，避免连续快速切题时同步阻塞 localStorage 写入。
   */
  scheduleSaveLastState() {
    if (this._practiceTrail?.length) return;
    this.rememberPracticePosition();
    if (this._saveLastStateTimer) clearTimeout(this._saveLastStateTimer);
    this._saveLastStateTimer = setTimeout(() => {
      this._saveLastStateTimer = null;
      this.saveLastState();
    }, 1000);
  }

  /**
   * 立即冲盘挂起的进度位置记录（仅在存在未落盘防抖任务时执行）。
   */
  flushLastState() {
    if (this._saveLastStateTimer) {
      clearTimeout(this._saveLastStateTimer);
      this._saveLastStateTimer = null;
      this.saveLastState();
    }
  }

  /**
   * 按需懒加载指定题库的全部学习状态（答题/收藏/错题频次/笔记/病因/题单/FSRS），
   * 避免运行期新导题库或重装题库未初始化内存 Map 时被持久化刷新误覆写为空对象。
   */
  loadBankData(bankId, opts = {}) {
    if (bankId == null || bankId === '') return false;
    const bid = bankId;
    const force = Boolean(opts && opts.force);
    const hasOwn = (obj, k) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, k));
    const readPlainObj = (storeKey, lsKey) => {
      const val = userStoreBridge.read(storeKey, lsKey, {});
      return (val && typeof val === 'object' && !Array.isArray(val)) ? val : {};
    };

    if (!this.userAnswersMap) this.userAnswersMap = {};
    if (!this.userFavoritesMap) this.userFavoritesMap = {};
    if (!this.wrongCountsMap) this.wrongCountsMap = {};
    if (!this.userNotesMap) this.userNotesMap = {};
    if (!this.userCausesMap) this.userCausesMap = {};
    if (!this.userPlaylistsMap) this.userPlaylistsMap = {};
    if (!this.userFsrsMap) this.userFsrsMap = {};

    if (force || !hasOwn(this.userAnswersMap, bid)) {
      this.userAnswersMap[bid] = readPlainObj(`answers:${bid}`, `quiz_answers_v2_${bid}`);
    }
    if (force || !hasOwn(this.userFavoritesMap, bid)) {
      this.userFavoritesMap[bid] = readPlainObj(`favorites:${bid}`, `quiz_favorites_v2_${bid}`);
    }
    if (force || !hasOwn(this.wrongCountsMap, bid)) {
      this.wrongCountsMap[bid] = readPlainObj(`wrong_counts:${bid}`, `quiz_wrong_counts_v1_${bid}`);
    }
    if (force || !hasOwn(this.userNotesMap, bid)) {
      this.userNotesMap[bid] = readPlainObj(`notes:${bid}`, `quiz_notes_v1_${bid}`);
    }
    if (force || !hasOwn(this.userCausesMap, bid)) {
      this.userCausesMap[bid] = readPlainObj(`wrong_causes:${bid}`, `quiz_wrong_causes_v1_${bid}`);
    }
    if (force || !hasOwn(this.userPlaylistsMap, bid)) {
      const pl = userStoreBridge.read(`playlists:${bid}`, `quiz_playlists_v1_${bid}`, []);
      this.userPlaylistsMap[bid] = Array.isArray(pl) ? pl : [];
    }
    if (force || !hasOwn(this.userFsrsMap, bid)) {
      this.userFsrsMap[bid] = readPlainObj('fsrs:'+bid, 'quiz_fsrs_v1_'+bid);
      this.recoverStudyCards(bid);
    }
    this.applyBankSyncDeletions(bid);

    // 智能迁移兼容：老用户已有答错记录但未初始化错题频次时，默认标记为错 1 次
    const currentBankAnswers = this.userAnswersMap[bid] || {};
    let hasMigration = false;
    Object.keys(currentBankAnswers).forEach(qId => {
      const rec = currentBankAnswers[qId];
      if (rec && rec.answered && !rec.isCorrect) {
        if (!this.wrongCountsMap[bid][qId] || this.wrongCountsMap[bid][qId] < 1) {
          this.wrongCountsMap[bid][qId] = (typeof rec.wrongCount === 'number' && rec.wrongCount > 0) ? rec.wrongCount : 1;
          hasMigration = true;
        }
      }
    });
    if (hasMigration) {
      this.flushSaveBankWrongCounts(bid);
    }
    return true;
  }
}, {
  published: '_practiceProgress currentOrientation currentTheme',
  inputs: '_practiceTrail _renderedPracticeRangeKey _uiRequestedTheme currentBankId currentList' + ' ' +
    'currentPlaylistId dom',
  state: '_activeStealthQuestion _dictWarmScheduled _practiceProgress _saveLastStateTimer' + ' ' +
    '_viewingStealthQuestion currentChapterId currentIndex currentOrientation currentSectionId' + ' ' +
    'currentTheme filterMode orientationLabels orientations themeLabels themes userAnswersMap' + ' ' +
    'userCausesMap userFavoritesMap userFsrsMap userNotesMap userPlaylistsMap wrongCountFilter' + ' ' +
    'wrongCountsMap',
  elements: 'appNoticeScreen noticeCountBadge noticeRememberCheckbox noticeRememberText noticeRememberWrapper' + ' ' +
    'themeIcon themeText themeToggleBtn',
  services: '$hasOverlay $transition applyBankSyncDeletions cleanOptionText flushSaveBankWrongCounts' + ' ' +
    'maybePromptResumeExamDraft normalizeAnswerKeys recoverStudyCards showToast'
});
