// [分片→app.js] 事件绑定：全局键盘快捷键、自定义快捷键录制弹窗、窗口事件｜只改分片；改完 npm run build:app
QuizFeatures.define(class BindGlobalEvents {
  bindKeyboardGlobalEvents() {
    // 9.5 电脑端专属：自定义键盘快捷键弹窗（打开 / 关闭 / 点击遮罩关闭 / 录制绑定 / 恢复默认）
    const keyboardHelpBtn = document.getElementById('keyboard-help-btn');
    const settingsActShortcuts = document.getElementById('settings-act-shortcuts');
    const keyboardModal = document.getElementById('keyboard-modal');
    const keyboardModalClose = document.getElementById('keyboard-modal-close');
    const keyboardResetBtn = document.getElementById('keyboard-reset-defaults-btn');
    const openKeyboardModal = () => {
      if (!this.isDesktopShortcuts || !keyboardModal) return;
      this._recordingShortcutAction = null;
      this._shortcutPreview = null;
      this.renderKeyboardShortcutsModal();
      keyboardModal.classList.add('open');
    };
    const closeKeyboardModal = () => {
      this._recordingShortcutAction = null;
      this._shortcutPreview = null;
      if (keyboardModal) keyboardModal.classList.remove('open');
    };
    if (keyboardHelpBtn && keyboardModal) {
      keyboardHelpBtn.addEventListener('click', openKeyboardModal);
    }
    if (settingsActShortcuts && keyboardModal) {
      settingsActShortcuts.addEventListener('click', () => {
        this.closeSettingsDrawer();
        openKeyboardModal();
      });
    }
    if (keyboardModalClose && keyboardModal) {
      keyboardModalClose.addEventListener('click', closeKeyboardModal);
    }
    if (keyboardResetBtn) {
      keyboardResetBtn.addEventListener('click', () => this.resetCustomShortcuts());
    }
    if (keyboardModal) {
      keyboardModal.addEventListener('click', (e) => {
        if (e.target === keyboardModal) {
          closeKeyboardModal();
        }
      });
    }
    const shortcutsGrid = document.getElementById('keyboard-shortcuts-grid');
    if (shortcutsGrid) {
      shortcutsGrid.addEventListener('click', (e) => {
        if (!this.isDesktopShortcuts) return;
        if (e.target.closest('[data-shortcut-confirm]')) {
          const p=this._shortcutPreview;this._shortcutPreview=null;
          if(p)this.setCustomShortcut(p.actionId,p.key);
          this.renderKeyboardShortcutsModal();
          return;
        }
        if (e.target.closest('[data-shortcut-cancel]')) {
          this._shortcutPreview=null;this.renderKeyboardShortcutsModal();return;
        }
        const btn = e.target.closest('.shortcut-item')?.querySelector('.shortcut-kbd-btn[data-shortcut-action]');
        if (!btn) return;
        this._shortcutPreview=null;
        this._shortcutLiveKey='';
        const actionId = btn.dataset.shortcutAction;
        if (!actionId) return;
        if (this._recordingShortcutAction === actionId) {
          this._recordingShortcutAction = null;
        } else {
          this._recordingShortcutAction = actionId;
        }
        this.renderKeyboardShortcutsModal();
      });
    }

    window.addEventListener('keyup',event=>{
      if(!this._recordingShortcutAction || !keyboardModal?.classList.contains('open'))return;
      if(!['Control','Alt','Shift','Meta','OS'].includes(event.key))return;
      this._shortcutLiveKey=[event.ctrlKey?'Ctrl':'',event.altKey?'Alt':'',event.shiftKey?'Shift':'',event.metaKey?'Meta':''].filter(Boolean).join('+');
      this.renderKeyboardShortcutsModal();
    });

    // 10. 键盘方向键与自定义高效快捷键引擎（电脑端支持个性化改绑，移动端/触控端不启用自定义）
    window.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || this._visitBusy) return;
      if (e.repeat && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      // 🎹 最高优先级：电脑端快捷键录制态拦截（按 Esc 取消录制，按任意合法键完成改绑）
      if (this.isDesktopShortcuts && this._recordingShortcutAction) {
        const kbModal = document.getElementById('keyboard-modal');
        if (kbModal && kbModal.classList.contains('open')) {
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') {
            this._recordingShortcutAction = null;
            this.renderKeyboardShortcutsModal();
            this.showToast('已取消快捷键录制');
            return;
          }
          const recordedKey = this.normalizeShortcutEvent(e, false);
          if (!recordedKey) {
            this._shortcutLiveKey=[e.ctrlKey?'Ctrl':'',e.altKey?'Alt':'',e.shiftKey?'Shift':'',e.metaKey?'Meta':''].filter(Boolean).join('+');
            this.renderKeyboardShortcutsModal();return;
          }
          const actionId = this._recordingShortcutAction;
          this._recordingShortcutAction = null;
          if(document.documentElement.dataset.uiEdition==='spatial') {
            if(this.isForbiddenShortcutKey(recordedKey)){this.showToast('系统保留键不能覆盖');this.renderKeyboardShortcutsModal();return;}
            this.previewShortcutBinding(actionId,recordedKey);
          } else this.setCustomShortcut(actionId, recordedKey);
          return;
        } else {
          this._recordingShortcutAction = null;
        }
      }

      // 🛡️ 焦点处于输入框、文本域或可编辑元素时，绝不拦截正常键入，防止打字穿透作答
      const activeEl = document.activeElement;
      const activeTag = (activeEl && activeEl.tagName) || '';
      const isInputActive = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || (activeEl && activeEl.isContentEditable);
      if ((e.key === 'Enter' || e.key === ' ') && activeTag === 'SUMMARY' && activeEl.closest('#practice-result-more, .analysis-content')) return;
      // 保留按钮原生键盘操作。
      if (activeTag === 'BUTTON') {
        const activatesButton = e.key === 'Enter' || e.key === ' ';
        if ((e.key === 'Tab' || activatesButton) && activeEl.closest('.app-header, .question-meta-right, .zen-more-dropdown, .bottom-dock-wrap, .exam-dock-wrap, .practice-return-pill')) return;
        if ((activatesButton || e.key === 'Tab') && activeEl.closest('.analysis-content, .practice-status, .practice-dialog, #practice-result-more')) return;
      }
      if (isInputActive || activeTag === 'SELECT') {
        if (e.key === 'Escape' && activeEl && typeof activeEl.blur === 'function') {
          if (this.dom.settingsDrawerOverlay?.contains(activeEl) && ['checkbox', 'range'].includes(activeEl.type)) {
            e.preventDefault();
            this.handleBackAction();
          } else {
            activeEl.blur();
          }
        }
        return;
      }

      if (e.key === '?' && !e.altKey && !e.ctrlKey && !e.metaKey && !this.isAnyModalOrDrawerOpen()) {
        if (!e.repeat) this.showPracticeKeys();
        return;
      }
      if (e.key !== 'Escape' && this.isAnyModalOrDrawerOpen()) return;
      // 🌟 全屏沉浸快捷键（默认 F11，电脑端支持自定义）
      if (this.matchShortcut(e, 'toggle_immersive')) {
        e.preventDefault();
        if (!e.repeat) this.toggleImmersiveMode();
        return;
      }

      // 🛡️ 核心防绕过屏障：若免责声明提示页正在展示，拦截一切快捷键与方向键，严禁任何按键穿透到底层题库！
      if (this.dom.appNoticeScreen && this.dom.appNoticeScreen.classList.contains('notice-visible')) {
        if (e.key === 'Escape') {
          this.handleBackAction();
        }
        return;
      }

      // ⏱️ 全真模考：独立快捷键体系（接入自定义键位映射，严禁穿透到平时练习逻辑）
      if (this.examSession) {
        if (e.key === 'Escape') {
          if (!this.isAnyModalOrDrawerOpen() && document.body.classList.contains('is-immersive-mode')) {
            e.preventDefault();
            this.toggleImmersiveMode(false);
            return;
          }
          this.handleBackAction();
          return;
        }
        if (this.dom.examSheetOverlay && this.dom.examSheetOverlay.classList.contains('open')) return;
        if (this.isAnyModalOrDrawerOpen()) return;
        if (this.matchShortcut(e, 'nav_prev')) {
          e.preventDefault();
          this.examNavigate(-1);
        } else if (this.matchShortcut(e, 'nav_next')) {
          e.preventDefault();
          this.examNavigate(1);
        } else if (this.matchShortcut(e, 'nav_space_next')) {
          e.preventDefault();
          this.examNavigate(1);
        } else if (this.examSession.view === 'running') {
          if (this.matchShortcut(e, 'open_sheet')) {
            e.preventDefault();
            this.openExamSheet();
            return;
          }
          if (this.matchShortcut(e, 'submit_multi') && this.submitExamMultipleChoice()) {
            e.preventDefault();
            return;
          }
          const optionIds = ['opt_a', 'opt_b', 'opt_c', 'opt_d', 'opt_e', 'opt_f'];
          const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
          for (let i = 0; i < optionIds.length; i++) {
            if (this.matchShortcut(e, optionIds[i])) {
              const eq = this.getExamActiveList()[this.getExamActiveIndex()];
              if (eq) {
                const eView = this.getQuestionDisplayView(eq, { mode: 'exam' });
                const origKey = eView.displayToOrig[letters[i]];
                if (origKey) {
                  e.preventDefault();
                  this.handleExamOptionClick(origKey);
                }
              }
              break;
            }
          }
        }
        return;
      }

      // Escape：有弹窗/抽屉时优先关闭顶层弹窗，否则退出沉浸模式或交由 handleBackAction 处理
      if (e.key === 'Escape') {
        if (this.isAnyModalOrDrawerOpen()) {
          this.handleBackAction();
          return;
        }
        if (document.body.classList.contains('is-immersive-mode')) {
          e.preventDefault();
          this.toggleImmersiveMode(false);
          return;
        }
        this.handleBackAction();
        return;
      }

      // 🛡️ 弹窗、抽屉或全屏页打开时，拦截一切平时的做题与切题按键，杜绝底层穿透
      if (this.isAnyModalOrDrawerOpen()) {
        return;
      }

      // 快捷键搜索（默认 / 或 Ctrl+F / Cmd+F，支持电脑端自定义）
      if (this.matchShortcut(e, 'open_search')) {
        e.preventDefault();
        if (window.AbyssUI && typeof window.AbyssUI.openCmdk === 'function') window.AbyssUI.openCmdk();
        else this.openSheetFullscreen({ focusSearch: true });
        return;
      }

      // 系统保留组合键放行（如 Ctrl+C 复制、Ctrl+A 全选、Ctrl+R 刷新、Ctrl+P 打印等）
      const pressedNorm = this.normalizeShortcutEvent(e, false);
      if (pressedNorm && this.isForbiddenShortcutKey(pressedNorm)) {
        return;
      }

      // 跳到下一个 / 上一个未答题目（默认 Tab / Shift+Tab）
      if (this.matchShortcut(e, 'jump_unanswered', { allowShift: true })) {
        e.preventDefault();
        this.jumpToNextUnanswered(e.shiftKey ? -1 : 1);
        return;
      }

      if (this.matchShortcut(e, 'nav_prev')) {
        e.preventDefault();
        this.navigate(-1, { keyboard: true });
        return;
      }
      if (this.matchShortcut(e, 'nav_next')) {
        e.preventDefault();
        this.navigate(1, { keyboard: true });
        return;
      }
      if (this.matchShortcut(e, 'nav_space_next')) {
        const q = this.getCurrentQuestion();
        if (q) {
          const answers = this.getCurrentBankAnswers();
          const isDone = this.isReciteMode || Boolean(answers[q.id] && answers[q.id].answered && !this.isQuestionRecordHidden(q.id));
          if (isDone) {
            e.preventDefault();
            this.navigate(1, { keyboard: true });
          }
        }
        return;
      }
      if (this.matchShortcut(e, 'submit_multi')) {
        const q = this.getCurrentQuestion();
        if (q && this.isMultipleQuestion(q) && !this.isReciteMode) {
          const answers = this.getCurrentBankAnswers() || {};
          const notAnswered = this.isQuestionRecordHidden(q.id) || !answers[q.id] || !answers[q.id].answered;
          if (notAnswered && this.multiTempSelection && this.multiTempSelection.length > 0) {
            e.preventDefault();
            this.submitMultipleChoice();
          }
        }
        return;
      }
      if (this.matchShortcut(e, 'redo_question')) {
        if (!this.isReciteMode) {
          e.preventDefault();
          this.redoCurrentQuestion();
        }
        return;
      }

      if (this.matchShortcut(e, 'toggle_recite')) {
        e.preventDefault();
        this.toggleReciteMode();
        return;
      }

      if (this.matchShortcut(e, 'toggle_recite_opt_trans')) {
        e.preventDefault();
        if (this.isReciteMode) {
          this.toggleReciteOptionTrans();
        } else {
          const reciteKey = this.formatShortcutKey(this.getEffectiveShortcutKey('toggle_recite'));
          this.showToast(`选项汉译隐藏仅在背题模式下生效（按 ${reciteKey} 切换背题）`);
        }
        return;
      }

      if (this.matchShortcut(e, 'open_sheet')) {
        e.preventDefault();
        this.openSheetFullscreen();
        return;
      }

      // 收藏本题（当与选项 F 共用同键、未作答且存在展示选项 F 时，优先让位给选 F）
      if (this.matchShortcut(e, 'toggle_fav')) {
        let yieldToOptionF = false;
        if (!this.isReciteMode && this.matchShortcut(e, 'opt_f')) {
          const qCur = this.getCurrentQuestion();
          if (qCur) {
            const answers = this.getCurrentBankAnswers() || {};
            const shouldHide = this.isQuestionRecordHidden(qCur.id);
            const notAnswered = shouldHide || !answers[qCur.id] || !answers[qCur.id].answered;
            const pView = this.getQuestionDisplayView(qCur);
            if (notAnswered && pView && pView.displayToOrig && pView.displayToOrig['F']) {
              yieldToOptionF = true;
            }
          }
        }
        if (!yieldToOptionF) {
          e.preventDefault();
          this.toggleCurrentFavorite();
          return;
        }
      }

      // 跳到下一个 / 上一个做错题目（默认 N / Shift+N）
      if (this.matchShortcut(e, 'jump_wrong', { allowShift: true })) {
        e.preventDefault();
        this.jumpToNextWrong(e.shiftKey ? -1 : 1);
        return;
      }

      // 展开 / 折叠详细解析（当与选项 E 共用同键、未作答且存在展示选项 E 时，优先让位给选 E）
      if (this.matchShortcut(e, 'toggle_analysis')) {
        const q = this.getCurrentQuestion();
        const answers = this.getCurrentBankAnswers() || {};
        const isAnswered = q && !this.isQuestionRecordHidden(q.id) && answers[q.id] && answers[q.id].answered;
        const hasOptionE = Boolean(q && this.getQuestionDisplayView(q).displayToOrig['E']);
        const conflictsWithOptE = !this.isReciteMode && this.matchShortcut(e, 'opt_e') && !isAnswered && hasOptionE;
        if (!conflictsWithOptE) {
          e.preventDefault();
          this.toggleAnalysisCollapsed();
          return;
        }
      }

      // 背题模式下禁用键盘直接作答
      if (this.isReciteMode) {
        return;
      }

      // 选项 A-F 键盘直接作答（支持单选、判断、多选与不定项快捷勾选）
      const optActions = [
        { id: 'opt_a', letter: 'A' },
        { id: 'opt_b', letter: 'B' },
        { id: 'opt_c', letter: 'C' },
        { id: 'opt_d', letter: 'D' },
        { id: 'opt_e', letter: 'E' },
        { id: 'opt_f', letter: 'F' },
      ];
      for (const oa of optActions) {
        if (this.matchShortcut(e, oa.id)) {
          const q = this.getCurrentQuestion();
          if (q) {
            const shouldHide = this.isQuestionRecordHidden(q.id);
            const answers = this.getCurrentBankAnswers();
            const notAnswered = shouldHide || !answers[q.id] || !answers[q.id].answered;
            if (notAnswered) {
              const qType = q.type || (this.isMultipleQuestion(q) ? 'multiple' : 'single');
              if (qType === 'single' || qType === 'judge' || qType === 'multiple' || qType === 'indefinite' || this.isMultipleQuestion(q)) {
                const pView = this.getQuestionDisplayView(q);
                const origKey = pView.displayToOrig[oa.letter] || (pView.options.length === 0 ? oa.letter : null);
                if (origKey) {
                  e.preventDefault();
                  this.handleOptionClick(origKey);
                }
              }
            }
          }
          return;
        }
      }
    });

    // Android 切回应用后只恢复原来仍打开的输入框，不重绘搜索、不抢其他控件焦点。
    if (window.__SecurityEngine || window.AndroidBridge || /Android/i.test(navigator.userAgent || '')) {
      let suspendedField = null;
      let selection = null;
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          const field = document.activeElement;
          suspendedField = field?.matches?.('input, textarea') ? field : null;
          selection = suspendedField ? [field.selectionStart, field.selectionEnd] : null;
          return;
        }
        const field = suspendedField;
        const range = selection;
        suspendedField = null;
        selection = null;
        if (!field) return;
        requestAnimationFrame(() => {
          if (document.hidden || !field.isConnected || !field.closest('.open') || !field.getClientRects().length) return;
          const active = document.activeElement;
          if (active && active !== document.body && active !== document.documentElement) return;
          field.focus({ preventScroll: true });
          if (range && range[0] != null) {
            try { field.setSelectionRange(range[0], range[1]); } catch (_) {}
          }
        });
      });
    }

    // 11. 原生 Android 全面屏手势/返回键统一集成 & 浏览器 popstate
    window.handleAndroidBack = () => this.handleBackAction();

    window.addEventListener('popstate', () => {
      this.handleBackAction();
    });

    window.addEventListener('message', (e) => {
      if (!e.data || e.data.type !== 'ANDROID_SYS_ACTION') return;
      if (e.data.action === 'back') {
        this.handleBackAction();
      }
    });
  }
}, {
  published: '_shortcutLiveKey _shortcutPreview',
  inputs: '_visitBusy dom examSession isDesktopShortcuts isReciteMode multiTempSelection',
  state: '_recordingShortcutAction _shortcutLiveKey _shortcutPreview',
  elements: 'appNoticeScreen examSheetOverlay settingsDrawerOverlay',
  services: 'closeSettingsDrawer examNavigate formatShortcutKey getCurrentBankAnswers getCurrentQuestion' + ' ' +
    'getEffectiveShortcutKey getExamActiveIndex getExamActiveList getQuestionDisplayView handleBackAction' + ' ' +
    'handleExamOptionClick handleOptionClick isAnyModalOrDrawerOpen isForbiddenShortcutKey' + ' ' +
    'isMultipleQuestion isQuestionRecordHidden jumpToNextUnanswered jumpToNextWrong matchShortcut' + ' ' +
    'navigate normalizeShortcutEvent openExamSheet openSheetFullscreen previewShortcutBinding' + ' ' +
    'redoCurrentQuestion renderKeyboardShortcutsModal resetCustomShortcuts setCustomShortcut' + ' ' +
    'showPracticeKeys showToast submitExamMultipleChoice submitMultipleChoice toggleAnalysisCollapsed' + ' ' +
    'toggleCurrentFavorite toggleImmersiveMode toggleReciteMode toggleReciteOptionTrans'
});
