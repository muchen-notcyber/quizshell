// [分片→app.js] 刷题工具条、顶栏自动隐藏、显示设置、选项手势、多选小结与键盘答题提示｜只改分片；改完 npm run build:app
QuizFeatures.define(class PracticeTools {
  initPracticeTools() {
    const byId = id => document.getElementById(id);
    const scratch = byId('practice-scratch')?.querySelector('textarea');
    if (!byId('practice-assist') || scratch?.tagName !== 'TEXTAREA') return;
    this._tool = byId;
    this.initStudyTools();
    this.initPracticeToolChoices();
    this.initPracticeDisplaySettings();
    this.initPracticeDockSettings();
    this.initPracticeHeaderAutohide();
    this._advanceBar = byId('practice-advance');
    this._practiceScratch = scratch;
    this.swipeEnabled = safeStorage.get('quiz_swipe_enabled') !== 'false';
    this.readEnglish = safeStorage.get('quiz_read_stem') === 'true';
    document.body.dataset.hand = safeStorage.get('quiz_hand') === 'left' ? 'left' : 'right';
    const pause = () => {
      if (!this._practiceAdvanceTimer) return;
      this.cancelPracticeAdvance();
      this.showToast('本题已暂停自动切题', 1000);
    };
    const pauseOnInteraction = event => {
      if (event.target === this._advanceBar && event.type !== 'wheel') return;
      pause();
    };
    for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
      window.addEventListener(type, pauseOnInteraction, { capture: true, passive: true });
    }
    window.addEventListener('scroll', event => {
      if (event.target === document || event.target?.closest?.('.main-content, #card-container')) pause();
    }, { capture: true, passive: true });
    this._advanceBar.onclick = pause;
    document.addEventListener('selectionchange', () => {
      if (this._practiceAdvanceTimer && this.hasActiveTextSelection()) pause();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.clearAutoAdvanceTimers();
    });
    window.addEventListener('pagehide', () => this.clearAutoAdvanceTimers());
    window.addEventListener('blur', () => {
      this.cancelPracticeAdvance();
      byId('practice-keys').hidden = true;
    });
    byId('practice-assist').onclick = byId('practice-round').onclick = () => this.openPracticePreferences();
    byId('assist-apply').onclick = () => this.applyPracticePreferences();
    byId('assist-reset').onclick = () => {
      const reorder = this._roundPrefs?.shuffle !== this.practiceShuffle;
      this._roundPrefs = null;
      byId('assist-modal').classList.remove('open');
      if (reorder) this.applyScopeAndRender(true);
      else this.renderCurrentQuestion();
    };
    byId('practice-return').onclick = () => this.returnToPractice();
    const resultMore = byId('practice-result-more');
    document.addEventListener('click', e => {
      if (resultMore.open && !resultMore.contains(e.target)) resultMore.open = false;
    });
    resultMore.addEventListener('click', e => {
      const action = e.target.closest('button');
      if (!action) return;
      if (document.activeElement === action) resultMore.querySelector('summary').focus({ preventScroll: true });
      resultMore.open = false;
    });
    resultMore.addEventListener('keydown', e => {
      if (!resultMore.open || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      resultMore.open = false;
      resultMore.querySelector('summary').focus({ preventScroll: true });
    });
    this.bindOptionGestures();
    // Keep the opener even if a dialog moves focus into an editor on open.
    let opener;
    document.addEventListener('click', e => {
      opener = e.target.closest?.('.zen-more-dropdown') ? byId('question-more-btn') : e.target.closest?.('button');
    }, true);
    if (typeof MutationObserver !== 'function') return;
    const observer = new MutationObserver(entries => {
      for (const {target} of entries) {
        if (target.classList.contains('open')) {
          target._opener || (target._opener = opener || document.activeElement);
          this.cancelPracticeAdvance();
          byId('practice-keys').hidden = true;
        } else if (target._opener) {
          const focus = target._opener;
          target._opener = null;
          if (focus.isConnected && focus.getClientRects().length) focus.focus?.({ preventScroll: true });
        }
      }
    });
    document.querySelectorAll('.modal-overlay').forEach(el => {
      observer.observe(el, { attributes: true, attributeFilter: ['class'] });
      if (!el.classList.contains('practice-dialog')) return;
      el.onclick = e => {
        if (e.target === el || e.target.closest('[data-dismiss]')) el.classList.remove('open');
      };
    });
  }

  initPracticeDockSettings() {
    const toggle = this._tool('practice-dock-custom');
    const options = this._tool('practice-dock-options');
    const next = this.dom.nextBtn;
    if (!toggle || !next) return;
    const storageKey = 'quiz_practice_dock';
    const actions = {
      favorite: ['收藏', 'i-star', () => this.toggleCurrentFavorite()],
      sheet: ['答题卡', 'i-grid', () => this.openSheetFullscreen()],
      recite: ['背题', 'i-book', () => this.toggleReciteMode()],
      redo: ['重做', 'i-redo-ccw', () => this.retryMistap() || this.redoCurrentQuestion()],
      note: ['笔记', 'i-note', () => this.openNoteModal()]
    };
    const saved = safeStorage.getJSON(storageKey, {});
    const valid = Array.isArray(saved.slots) && saved.slots.length === 3 &&
      new Set(saved.slots).size === 3 && saved.slots.every(key => Object.hasOwn(actions, key));
    const slots = valid ? saved.slots : ['favorite', 'sheet', 'recite'];
    toggle.checked = saved.enabled === true;
    const buttons = Object.fromEntries(Object.entries(actions).map(([key, [label, icon, run]]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'dock-nav-btn dock-action-btn practice-custom-dock-action';
      button.dataset.dockAction = key;
      button.innerHTML = `<span class="dock-arrow"><svg class="ic" aria-hidden="true"><use href="#${icon}"></use></svg></span><span class="dock-label"></span>`;
      button.title = label;
      button.querySelector('.dock-label').textContent = label;
      button.onclick = () => { if (!this.examSession && this.getCurrentQuestion()) run(); };
      return [key, button];
    }));
    const fields = slots.map((_, index) => {
      const row = document.createElement('label');
      const select = document.createElement('select');
      for (const [key, [label]] of Object.entries(actions)) select.add(new Option(label, key));
      row.append('中间第 ' + (index + 1) + ' 位', select);
      this._tool('practice-dock-slots').append(row);
      select.onchange = () => {
        const previousIndex = slots.indexOf(select.value);
        if (previousIndex !== -1) slots[previousIndex] = slots[index];
        slots[index] = select.value;
        apply(true);
      };
      return select;
    });
    const apply = save => {
      options.hidden = !toggle.checked;
      document.body.toggleAttribute('data-custom-dock', toggle.checked);
      for (const button of Object.values(buttons)) button.remove();
      this._customPracticeDock = toggle.checked ? slots.map(key => buttons[key]) : null;
      if (this._customPracticeDock) next.before(...this._customPracticeDock);
      fields.forEach((field, index) => { field.value = slots[index]; });
      this._tool('practice-dock-preview').textContent = ['上一题', ...slots.map(key => actions[key][0]), '下一题'].join(' · ');
      this.updateDynamicDock();
      if (save && !safeStorage.setJSON(storageKey, { enabled: toggle.checked, slots })) {
        this.showToast('底栏设置保存失败');
      }
    };
    toggle.onchange = () => apply(true);
    apply(false);
  }

  initPracticeHeaderAutohide() {
    this._practiceToolbarPinned = safeStorage.get('quiz_practice_toolbar_pinned') === 'true';
    document.body.classList.add('practice-toolbar-ready');
    this.setPracticeToolbarOpen(this._practiceToolbarPinned);
  }

  setPracticeToolbarOpen(open) {
    const header = document.getElementById('practice-toolbars');
    if (!header) return;
    clearTimeout(this._practiceToolbarHideTimer);
    const expanded = Boolean(open || this._practiceToolbarPinned);
    if (!expanded) this._practiceToolbarTouchOpened = false;
    // 原生 hidden 释放实际布局空间。题目在独立滚动区内，展开绝不叠在题面上。
    header.hidden = !expanded;
    header.inert = !expanded;
    header.classList.remove('practice-header-hidden');
    document.body.classList.toggle('practice-toolbar-expanded', expanded);
    document.getElementById('practice-toolbar-edge')?.setAttribute('aria-expanded', String(expanded));
    const toggle = document.getElementById('practice-header-autohide');
    if (toggle) toggle.checked = !this._practiceToolbarPinned;
    const shell = document.getElementById('practice-toolbar-shell');
    if (shell) document.documentElement.style.setProperty('--abyss-header-h', shell.offsetHeight + 'px');
    if (expanded) requestAnimationFrame(() => {
      if (!header.hidden) window.AbyssUI?.syncSegSliders?.(false);
    });
  }

  setPracticeToolbarPinned(pinned) {
    this._practiceToolbarPinned = Boolean(pinned);
    if (!safeStorage.set('quiz_practice_toolbar_pinned', String(this._practiceToolbarPinned))) {
      this.showToast('顶部栏设置保存失败');
    }
    this.setPracticeToolbarOpen(this._practiceToolbarPinned);
  }

  schedulePracticeToolbarHide() {
    clearTimeout(this._practiceToolbarHideTimer);
    this._practiceToolbarHideTimer = setTimeout(() => {
      const header = document.getElementById('practice-toolbars');
      if (this._practiceToolbarPinned || this._practiceToolbarHover || this._practiceToolbarPointerActive || !header) return;
      if ((header.contains(document.activeElement) && document.activeElement.matches(':focus-visible')) || header.querySelector('#wrong-filter-bar.open, #practice-more.is-open, #header-view-menu[open], #desktop-layout-menu:not([hidden])')) return;
      this.setPracticeToolbarOpen(false);
    }, 500);
  }

  initPracticeDisplaySettings() {
    const panel = this._tool('practice-display-options');
    if (!panel) return;
    const storageKey = 'quiz_practice_display';
    const standard = { type: true, number: true, wrongCount: true, logo: true, ink: true, recite: true, result: 'all', answer: 'all' };
    const compact = { ...standard, logo: false, ink: false, result: 'wrong', answer: 'multi' };
    const presets = { standard, compact };
    const inputs = [...panel.querySelectorAll('[data-practice-display]')];
    const buttons = [...this._tool('practice-display-presets').querySelectorAll('[data-display-preset]')];
    const saved = safeStorage.getJSON(storageKey, {});
    let settings = { ...standard };
    for (const input of inputs) {
      const name = input.dataset.practiceDisplay;
      const value = saved[name];
      if (input.type === 'checkbox' ? typeof value === 'boolean' : [...input.options].some(option => option.value === value)) {
        settings[name] = value;
      }
    }
    const render = () => {
      for (const input of inputs) {
        const name = input.dataset.practiceDisplay;
        const value = settings[name];
        if (input.type === 'checkbox') input.checked = value;
        else input.value = value;
        document.body.dataset['practiceDisplay' + name[0].toUpperCase() + name.slice(1)] = String(value);
      }
      for (const button of buttons) {
        const preset = presets[button.dataset.displayPreset];
        const selected = Object.keys(preset).every(name => preset[name] === settings[name]);
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', String(selected));
      }
    };
    const save = () => {
      render();
      if (!safeStorage.setJSON(storageKey, settings)) this.showToast('刷题界面设置保存失败');
    };
    for (const button of buttons) {
      button.onclick = () => {
        settings = { ...presets[button.dataset.displayPreset] };
        save();
      };
    }
    for (const input of inputs) {
      input.onchange = () => {
        settings[input.dataset.practiceDisplay] = input.type === 'checkbox' ? input.checked : input.value;
        save();
      };
    }
    render();
  }

  initPracticeToolChoices() {
    const storageKey = 'quiz_practice_hidden_tools';
    const groups = [
      ['查找与笔记', [
        ['question-search-btn', '搜索题干'], ['question-note-btn', '打字笔记']
      ]],
      ['刷题操作', [
        ['practice-assist', '操作与本轮设置'], ['ur-auto-next-btn', '答对切题'],
        ['ur-option-shuffle-btn', '选项乱序'],
        ['toggle-hide-records-btn', '隐藏记录']
      ]],
      ['阅读与显示', [
        ['toggle-font-scale-btn', '字号'], ['diagram-paper', '图片浅色底板']
      ]],
      ['英语辅助', [
        ['toggle-stem-trans-btn', '题目汉译'], ['toggle-recite-opt-trans-btn', '选项汉译'],
        ['speak-stem-btn', '朗读题干']
      ]]
    ];
    const knownIds = groups.flatMap(([, entries]) => entries.map(([id]) => id));
    const saved = safeStorage.getJSON(storageKey, []);
    this._hiddenPracticeTools = new Set(knownIds.filter(id => Array.isArray(saved) && saved.includes(id)));
    const choices = this._tool('practice-tool-choices');
    const checkbox = (parent, label, title = false) => {
      const row = document.createElement(title ? 'legend' : 'label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      if (title) {
        const name = document.createElement('label');
        name.append(input, label);
        row.append(name);
      } else row.append(input, label);
      parent.append(row);
      return input;
    };
    const sections = groups.map(([label, entries]) => {
      const group = document.createElement('fieldset');
      choices.append(group);
      const category = checkbox(group, label, true);
      const items = entries.map(([id, name]) => [id, checkbox(group, name)]);
      category.onchange = () => update(entries.map(([id]) => id), category.checked);
      for (const [id, input] of items) input.onchange = () => update([id], input.checked);
      return { category, items };
    });
    const refresh = () => {
      for (const {category, items} of sections) {
        let visible = 0;
        for (const [id, input] of items) {
          input.checked = !this._hiddenPracticeTools.has(id);
          if (input.checked) visible++;
        }
        category.checked = visible === items.length;
        category.indeterminate = visible > 0 && !category.checked;
      }
      this.syncPracticeToolChoices();
    };
    const update = (ids, show) => {
      for (const id of ids) {
        if (show) this._hiddenPracticeTools.delete(id);
        else this._hiddenPracticeTools.add(id);
      }
      const ok = safeStorage.setJSON(storageKey, [...this._hiddenPracticeTools]);
      refresh();
      if (!ok) this.showToast('工具偏好保存失败');
    };
    this._tool('practice-tools-clear').onclick = () => update(knownIds, false);
    this._tool('practice-tools-reset').onclick = () => update(knownIds, true);
    refresh();
  }

  syncPracticeToolChoices() {
    const hidden = this._hiddenPracticeTools;
    const menu = this._tool?.('question-more-dropdown');
    if (!hidden || !menu) return;
    const items = [...menu.querySelectorAll('.zen-dropdown-item')];
    for (const item of items) item.toggleAttribute('data-tool-disabled', hidden.has(item.id));
    const enabled = items.filter(item => !hidden.has(item.id));
    const wrap = menu.closest('.zen-more-wrap');
    wrap.toggleAttribute('data-tools-empty', !enabled.length);
    if (!enabled.length) {
      menu.style.display = 'none';
      wrap.classList.remove('is-open');
    }
    this._tool('practice-tools-empty').hidden = menu.style.display === 'none' ||
      enabled.some(item => getComputedStyle(item).display !== 'none');
  }

  // A browser can synthesize a click after dragging a selection, even when
  // the final selection was collapsed by the dictionary's capture handler.
  bindOptionGestures() {
    for (const list of [this.dom.optionsList, this.dom.examOptionsList]) {
      if (!list) continue;
      let press;
      list.addEventListener('pointerdown', e => {
        press = { id:e.pointerId, x:e.clientX, y:e.clientY, blocked:!e.isPrimary };
      }, true);
      list.addEventListener('pointermove', e => {
        if (press && (press.id !== e.pointerId || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 9)) {
          press.blocked = true;
        }
      }, true);
      list.addEventListener('pointercancel', () => { if (press) press.blocked = true; }, true);
      list.addEventListener('click', e => {
        if (e.detail && press?.blocked) e.stopPropagation();
        press = null;
      }, true);
    }
  }

  openPracticeDialog(id) {
    if (this.examSession) return;
    this.clearAutoAdvanceTimers();
    const el = document.getElementById(id);
    el.classList.add('open');
    el.querySelector('[data-dismiss]').focus({ preventScroll: true });
  }

  openPracticePreferences() {
    if (this.examSession) return;
    const prefs = this._roundPrefs;
    this._tool('assist-swipe').checked = this.swipeEnabled;
    this._tool('assist-hand').value = document.body.dataset.hand;
    this._tool('assist-shuffle').checked = prefs?.shuffle ?? this.practiceShuffle;
    this._tool('assist-read').checked = prefs?.read ?? this.readEnglish;
    this._tool('assist-auto').checked = prefs?.autoNext ?? this.autoNextCorrect;
    this._tool('assist-duration').value = 'round';
    this._tool('assist-reset').hidden = !prefs;
    const q = this.getCurrentQuestion();
    const language = this._tool('assist-language');
    const active = q && this._practiceContext?.q === q && this.englishItem(q) && this.objectiveQuestion(q) &&
      !this.isReciteMode && (!this.getCurrentBankAnswers()[q.id]?.answered || this.isQuestionRecordHidden(q.id));
    language.parentElement.hidden = !active;
    language.replaceChildren();
    if (active) {
      const selected = this.lessonState().mode;
      for (const [mode, label] of this.lessonModes(q)) language.add(new Option(label, mode, false, mode === selected));
    }
    this.openPracticeDialog('assist-modal');
  }

  applyPracticePreferences() {
    if (this.examSession) return;
    const input = name => this._tool('assist-' + name);
    this.swipeEnabled = input('swipe').checked;
    document.body.dataset.hand = input('hand').value;
    safeStorage.set('quiz_hand', document.body.dataset.hand);
    safeStorage.set('quiz_swipe_enabled', String(this.swipeEnabled));
    const prefs = { shuffle: input('shuffle').checked, read: input('read').checked, autoNext: input('auto').checked };
    const reorder = prefs.shuffle !== (this._roundPrefs?.shuffle ?? this.practiceShuffle);
    if (input('duration').value === 'round') {
      this._roundPrefs = reorder || this._roundPrefs || prefs.autoNext !== this.autoNextCorrect ||
        prefs.read !== this.readEnglish ? prefs : null;
    } else {
      this._roundPrefs = null;
      this.practiceShuffle = prefs.shuffle;
      this.autoNextCorrect = prefs.autoNext;
      this.readEnglish = prefs.read;
      safeStorage.set('quiz_practice_shuffle', String(prefs.shuffle));
      safeStorage.set('quiz_ur_auto_next_correct', String(prefs.autoNext));
      safeStorage.set('quiz_read_stem', String(prefs.read));
      this.updatePracticeShuffleUI();
    }
    const mode = input('language').value;
    const q = this.getCurrentQuestion();
    const changeMode = mode && q && this._practiceContext?.q === q && mode !== this.lessonState().mode;
    this._tool('assist-modal').classList.remove('open');
    if (reorder) this.applyScopeAndRender(true);
    else this.renderCurrentQuestion();
    if (changeMode && q === this.getCurrentQuestion()) {
      this.setLessonMode(q, mode);
      this.renderLesson(q, true);
    }
  }

  endPracticeRound() {
    this._practiceRound=null;
    this._practiceContext=null;
    this.flushInlineNoteDraft();
    this._practiceTrail = [];
    this._roundPrefs = null;
    this._retryMistap = null;
    this.clearAutoAdvanceTimers();
  }

  beginPracticeDisplay() {
    this.cancelPracticeAdvance();
    const resultMore = this._tool?.('practice-result-more');
    if (resultMore) resultMore.open = false;
    const q = this.getCurrentQuestion();
    const last = this._practiceDisplay;
    const display = this._practiceDisplay = {
      bank: this.currentBankId, question: q, range: this._renderedPracticeRangeKey,
      recite: this.isReciteMode
    };
    const changed = last?.question !== q || last?.bank !== display.bank || last?.range !== display.range;
    if (changed || this._returningVisit) {
      if (this._practiceScratch) this._practiceScratch.value = this._returningVisit?.scratch || '';
      if (!this._returningVisit) this._retryMistap = null;
    }
    if (!this._practiceScratch) return;
    if (changed || last?.recite!==display.recite) this.endLessonSession();
    this.beginPracticeContext(q,changed);
    this.updatePracticeShuffleUI();
    this._tool('practice-return').hidden = !this._practiceTrail?.length;
    this.syncPracticeReturnPill();
    this._tool('practice-round').hidden = !this._roundPrefs;
    this._tool('practice-keys').hidden = true;
    if (q && !this._visitBusy && (this._roundPrefs?.read ?? this.readEnglish) && (q.translation || this.getCurrentBank()?.isEnglish)) {
      queueMicrotask(() => {
        if (display === this._practiceDisplay && !this.examSession && !document.hidden && !this.isAnyModalOrDrawerOpen() &&
            !this.getCurrentBankAnswers()[q.id]?.answered) this.playLesson(q);
      });
    }
  }

  showAdvanceProgress(delay) {
    if (this._advanceBar) this._advanceBar.hidden = true;
    if (this._advanceFrame != null) cancelAnimationFrame(this._advanceFrame);
    this._advanceButtons?.forEach(button => button.classList.remove('is-auto-advancing'));
    const buttons = ['next-btn', 'companion-next-btn', 'corner-next-btn']
      .map(id => document.getElementById(id)).filter(Boolean);
    this._advanceButtons = buttons;
    const start = globalThis.performance?.now() ?? Date.now();
    const play = () => {
      this._advanceFrame = null;
      if (this._advanceButtons !== buttons) return;
      const elapsed = (globalThis.performance?.now() ?? Date.now()) - start;
      const remaining = Math.max(1, delay - elapsed);
      buttons.forEach(button => {
        button.style.setProperty('--mm-adv-dur', remaining + 'ms');
        button.classList.add('is-auto-advancing');
      });
    };
    // 先提交去掉旧动效的那一帧，再重播同一个按钮上的倒计时。
    if (!document.hidden && typeof requestAnimationFrame === 'function') {
      this._advanceFrame = requestAnimationFrame(() => {
        this._advanceFrame = requestAnimationFrame(play);
      });
    } else {
      play();
    }
  }

  updateMultiSummary(btn, selected, view, live = false) {
    if (!btn) return;
    const ready = Boolean(selected?.length);
    btn.disabled = !live && !ready;
    btn.classList.toggle('is-ready', !live && ready);
    const letters = (view.options || []).filter(o => selected?.includes(o.origKey)).map(o => o.displayKey).join('、');
    btn.textContent = live ? (letters ? '已选 ' + letters + ' · 交卷前可修改' : '选择所有正确选项，交卷前可修改') :
      (letters ? '提交 ' + letters : '确认提交多选答案');
  }

  syncPracticeTools(view) {
    if (!this._practiceScratch) return;
    const q = this.getCurrentQuestion();
    this._tool('practice-return').hidden = !this._practiceTrail?.length;
    this.syncPracticeReturnPill();
    if (!q) return;
    const record = this.getCurrentBankAnswers()[q.id];
    const answered = record?.answered && !this.isQuestionRecordHidden(q.id);
    const active = !this.isReciteMode && !answered;
    this.syncStudyFeedback();
    this.renderLesson(q,active);
    if (active) this.updateMultiSummary(this.dom.multiSubmitBtn, this.multiTempSelection, view || this.getQuestionDisplayView(q));
  }

  retryMistap() {
    if (this.examSession || this.isReciteMode) return false;
    const q = this.getCurrentQuestion();
    if (!q || this.isQuestionRecordHidden(q.id)) return false;
    const record = this.getCurrentBankAnswers()[q.id];
    if (!record?.answered || !record.selected) return false;
    this.clearAutoAdvanceTimers();
    record.firstMistap || (record.firstMistap = { selected: record.selected, isCorrect: record.isCorrect, updatedAt: record.updatedAt || Date.now() });
    this._retryMistap = record;
    this.flushSaveBankAnswers();
    this.multiTempSelection = [];
    this.renderCurrentQuestion();
    return true;
  }

  showPracticeKeys() {
    const box = this._tool?.('practice-keys');
    if (!box) return;
    if (!box.hidden) { box.hidden = true; return; }
    const exam = this.examSession;
    const q = exam ? this.getExamActiveList()[this.getExamActiveIndex()] : this.getCurrentQuestion();
    if (!q || (exam && !['review','running'].includes(exam.view))) return;
    const canPick = exam ? exam.view === 'running' && !(exam.instantFeedback && exam.answers[q.id]) :
      !this.isReciteMode && (!this.getCurrentBankAnswers()[q.id]?.answered || this.isQuestionRecordHidden(q.id));
    const actions = new Set(['nav_prev','nav_next','toggle_immersive']);
    if (!exam || exam.view === 'running') actions.add('open_sheet');
    if (exam || !canPick) actions.add('nav_space_next');
    if (!exam) {
      ['toggle_recite','open_search','jump_unanswered','jump_wrong','toggle_fav'].forEach(k => actions.add(k));
      if (!this.isReciteMode) actions.add('redo_question');
      else actions.add('toggle_recite_opt_trans');
      if (!canPick) actions.add('toggle_analysis');
    }
    if (canPick) {
      for (const opt of this.getQuestionDisplayView(q, exam ? { mode:'exam' } : {}).options) {
        const id = 'opt_' + opt.displayKey.toLowerCase();
        actions.add(id);
        if (this.getEffectiveShortcutKey(id) === this.getEffectiveShortcutKey('toggle_fav')) actions.delete('toggle_fav');
      }
      if ((!exam || exam.instantFeedback) && this.isMultipleQuestion(q)) actions.add('submit_multi');
    }
    box.replaceChildren();
    for (const action of this.getShortcutSchema()) {
      if (!actions.has(action.id)) continue;
      const row = document.createElement('div');
      const key = document.createElement('kbd');
      key.dataset.key = this.getEffectiveShortcutKey(action.id);
      key.textContent = this.formatShortcutKey(this.getEffectiveShortcutKey(action.id));
      row.append(key, exam && action.id === 'nav_space_next' ? '下一题' : action.label);
      box.append(row);
    }
    box.hidden = false;
  }
}, {
  published: '_practiceToolbarHideTimer _practiceToolbarPinned _practiceDisplay swipeEnabled _customPracticeDock' + ' ' +
    '_practiceRound _retryMistap _roundPrefs _practiceScratch _advanceBar _advanceButtons _advanceFrame' + ' ' +
    '_tool',
  inputs: '_practiceAdvanceTimer _practiceToolbarHover _practiceToolbarPointerActive _renderedPracticeRangeKey' + ' ' +
    '_returningVisit _visitBusy currentBankId dom examSession isReciteMode',
  state: '_advanceBar _advanceButtons _advanceFrame _customPracticeDock _hiddenPracticeTools _practiceContext' + ' ' +
    '_practiceDisplay _practiceRound _practiceScratch _practiceToolbarHideTimer _practiceToolbarPinned' + ' ' +
    '_practiceToolbarTouchOpened _practiceTrail _retryMistap _roundPrefs _tool autoNextCorrect' + ' ' +
    'multiTempSelection practiceShuffle readEnglish swipeEnabled',
  elements: 'examOptionsList multiSubmitBtn nextBtn optionsList',
  services: 'applyScopeAndRender beginPracticeContext cancelPracticeAdvance clearAutoAdvanceTimers' + ' ' +
    'endLessonSession englishItem flushInlineNoteDraft flushSaveBankAnswers formatShortcutKey' + ' ' +
    'getCurrentBank getCurrentBankAnswers getCurrentQuestion getEffectiveShortcutKey getExamActiveIndex' + ' ' +
    'getExamActiveList getQuestionDisplayView getShortcutSchema hasActiveTextSelection initStudyTools' + ' ' +
    'isAnyModalOrDrawerOpen isMultipleQuestion isQuestionRecordHidden lessonModes lessonState' + ' ' +
    'objectiveQuestion openNoteModal openSheetFullscreen playLesson redoCurrentQuestion' + ' ' +
    'renderCurrentQuestion renderLesson returnToPractice setLessonMode showToast syncPracticeReturnPill' + ' ' +
    'syncStudyFeedback toggleCurrentFavorite toggleReciteMode updateDynamicDock updatePracticeShuffleUI'
});
