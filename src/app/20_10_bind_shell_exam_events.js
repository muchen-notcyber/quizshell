// [分片→app.js] 事件绑定：顶栏按钮、题库/设置抽屉、模考界面｜只改分片；改完 npm run build:app
QuizFeatures.define(class BindShellExamEvents {
  bindHeaderDrawerEvents() {
    // 1. 题库选择按钮 -> 打开题库抽屉
    const paper = document.getElementById('diagram-paper');
    if (paper) paper.addEventListener('click', () => {
      const original = document.body.classList.toggle('original-image-bg');
      paper.setAttribute('aria-pressed', String(!original));
      this.showToast(original ? '图片已恢复原底色' : '图片已使用浅色底板');
    });
    const openBankDrawer = () => this.openBankDrawer();
    this.dom.bankSelectorBtn.addEventListener('click', openBankDrawer);
    if (this.dom.scopeChangeBtn) {
      this.dom.scopeChangeBtn.addEventListener('click', openBankDrawer);
    }
    this.dom.closeBankDrawerBtn.addEventListener('click', () => this.closeBankDrawer());
    this.dom.bankDrawerOverlay.addEventListener('click', (e) => {
      if (e.target === this.dom.bankDrawerOverlay) this.closeBankDrawer();
    });
    // 平板横竖屏切换 / 桌面拖拽窗口时，划词翻译卡需重新夹取定位（平时无监听，卡片显示中才有效果）
    window.addEventListener('resize', () => {
      this.positionTextTransCard();
      if (!this._syncToastLayout || this._toastResizeFrame) return;
      this._toastResizeFrame = requestAnimationFrame(() => {
        this._toastResizeFrame = null;
        this._syncToastLayout?.();
      });
    });
    window.addEventListener('orientationchange', () => {
      // orientationchange 时 innerWidth 可能还是旧值，延后一拍再算
      setTimeout(() => this.positionTextTransCard(), 150);
    });

    // 2. 设置按钮 -> 打开设置抽屉（朗读语速 / 离线音色 / 外观）
    if (this.dom.settingsBtn && this.dom.settingsDrawerOverlay) {
      this.dom.settingsBtn.addEventListener('click', () => this.openSettingsDrawer());
      this.dom.closeSettingsDrawerBtn.addEventListener('click', () => this.closeSettingsDrawer());
      this.dom.settingsDrawerOverlay.addEventListener('click', (e) => {
        if (e.target === this.dom.settingsDrawerOverlay) this.closeSettingsDrawer();
      });
      // 抽屉内主题分段选择：日间 / 夜间 直选，无需循环切换
      if (this.dom.settingsThemeSeg) {
        this.dom.settingsThemeSeg.querySelectorAll('[data-theme-opt]').forEach(btn => {
          btn.addEventListener('click', () => {
            if (!this.$transition?.(btn.dataset.themeOpt, btn)) this.setTheme(btn.dataset.themeOpt);
          });
        });
      }
      const analysisMode = document.getElementById('practice-analysis-mode');
      if (analysisMode) {
        analysisMode.value = this.practiceAnalysisMode;
        analysisMode.addEventListener('change', () => this.setPracticeAnalysisMode(analysisMode.value));
      }
      // 抽屉内屏幕方向分段选择：固定横屏 / 固定竖屏 / 自动旋转（与刷题布局联动）
      const orientSeg = document.getElementById('settings-orientation-seg');
      if (orientSeg) {
        orientSeg.querySelectorAll('[data-orientation-opt]').forEach(btn => {
          btn.addEventListener('click', () => {
            if (typeof this.applyOrientationWithLayout === 'function') {
              this.applyOrientationWithLayout(btn.dataset.orientationOpt, true);
            } else {
              this.applyOrientation(btn.dataset.orientationOpt, true);
            }
          });
        });
      }
      // 设置中心功能入口：与重置弹窗各选项共用同一批动作，先收抽屉再进入对应流程
      [
        ['settingsActStats', () => this.openStatsScreen()],
        ['settingsActRedo', () => this.redoCurrentQuestion()],
        ['settingsActClearWrong', () => this.resetCurrentBankWrongQuestions()],
        ['settingsActExport', () => this.openBackupExport()],
        ['settingsActImport', () => this.openBackupImport()],
        ['settingsActReset', () => this.openResetModal()],
        ['settingsActNotice', () => this.openNoticeScreen()],
        ['settingsActDiag', () => this.exportDiagnostics()],
        ['settingsActOnboarding', () => this.openOnboarding()],
      ].forEach(([key, fn]) => {
        if (this.dom[key]) {
          this.dom[key].addEventListener('click', () => {
            this.closeSettingsDrawer();
            fn();
          });
        }
      });
    }

    // 抽屉内快捷练习入口 (调用 setFilter 保持进度记忆与题目锚定)
    // fresh=true：显式换范围，点击后主界面必须按新范围刷新（按记忆进度进入，不锚定当前题）
    if (this.dom.quickAllBtn) {
      this.dom.quickAllBtn.addEventListener('click', () => {
        this.currentChapterId = 'all';
        this.currentSectionId = null;
        this.closeBankDrawer();
        this.setFilter('all', { fresh: true });
      });
    }

    if (this.dom.questionCardExportBtn) {
      this.dom.questionCardExportBtn.addEventListener('click', () => {
        this.openWrongCardModal(this.getCurrentQuestion());
      });
    }
    if (this.dom.exportMistakeCardBtn) {
      this.dom.exportMistakeCardBtn.addEventListener('click', () => {
        this.openWrongCardModal(this.getCurrentQuestion());
      });
    }
    if (this.dom.wrongCardCloseBtn) {
      this.dom.wrongCardCloseBtn.addEventListener('click', () => {
        if (this.dom.wrongCardModal) this.dom.wrongCardModal.classList.remove('open');
      });
    }
    if (this.dom.wrongCardDownloadBtn) {
      this.dom.wrongCardDownloadBtn.addEventListener('click', () => this.downloadWrongCardImage());
    }
    if (this.dom.wrongCardCopyBtn) {
      this.dom.wrongCardCopyBtn.addEventListener('click', () => this.copyWrongCardImage());
    }
  }

  bindExamEvents() {
    if (this.dom.settingStealthExamToggle) {
      this.dom.settingStealthExamToggle.checked = this.stealthExamEnabled;
      this.dom.settingStealthExamToggle.addEventListener('change', (e) => {
        this.stealthExamEnabled = e.target.checked;
        safeStorage.set('quiz_stealth_exam_enabled', this.stealthExamEnabled ? 'true' : 'false');
      });
    }
    if (this.dom.settingStealthIntervalSelect) {
      this.dom.settingStealthIntervalSelect.value = String(this.stealthExamInterval || 10);
      this.dom.settingStealthIntervalSelect.addEventListener('change', (e) => {
        this.stealthExamInterval = parseInt(e.target.value, 10);
        safeStorage.set('quiz_stealth_exam_interval', String(this.stealthExamInterval));
      });
    }

    // 全真模考：入口、组卷设置、模考记录与考试主界面
    if (this.dom.quickExamBtn) {
      this.dom.quickExamBtn.addEventListener('click', () => this.openExamSetup());
    }
    if (this.dom.examSetupCancel) {
      this.dom.examSetupCancel.addEventListener('click', () => this.closeExamSetup());
    }
    if (this.dom.examSetupCloseBtn) {
      this.dom.examSetupCloseBtn.addEventListener('click', () => this.closeExamSetup());
    }
    if (this.dom.examHistoryCloseBtn) {
      this.dom.examHistoryCloseBtn.addEventListener('click', () => this.closeExamSetup());
    }
    if (this.dom.examHistoryNewBtn) {
      this.dom.examHistoryNewBtn.addEventListener('click', () => this.switchExamSetupTab('setup'));
    }
    if (this.dom.examSetupTabs) {
      this.dom.examSetupTabs.addEventListener('click', (e) => {
        const tabBtn = e.target.closest('[data-exam-tab]');
        if (!tabBtn) return;
        this.switchExamSetupTab(tabBtn.dataset.examTab);
      });
      this.dom.examSetupTabs.addEventListener('keydown', (e) => {
        const tab = e.target.closest('[data-exam-tab]');
        if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const current = tab.dataset.examTab;
        const next = e.key === 'Home' ? 'setup' : e.key === 'End' || current === 'setup' ? 'history' : 'setup';
        this.switchExamSetupTab(next);
        document.getElementById(`exam-tab-${next}`)?.focus({ preventScroll: true });
      });
    }
    if (this.dom.examHistoryFilters) {
      this.dom.examHistoryFilters.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-history-filter]');
        if (!chip) return;
        this.examHistoryFilter = chip.dataset.historyFilter || 'all';
        this.renderExamHistoryList();
      });
    }
    const handleExamHistoryAction = (e) => {
      const btn = e.target.closest('[data-exam-action]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.examAction;
      const recId = btn.dataset.recordId || '';
      if (action === 'review-all-history-wrong') {
        this.openAllHistoryWrongReview();
      } else if (action === 'goto-setup') {
        this.switchExamSetupTab('setup');
      } else if (action === 'delete') {
        this.confirmDeleteExamRecord(recId);
      } else if (action === 'detail') {
        this.openExamRecord(recId, 'result');
      } else if (action === 'all') {
        this.openExamRecord(recId, 'all');
      } else if (action === 'wrong') {
        this.openExamRecord(recId, 'wrong');
      }
    };
    if (this.dom.examHistorySummary) {
      this.dom.examHistorySummary.addEventListener('click', handleExamHistoryAction);
    }
    if (this.dom.examHistoryList) {
      this.dom.examHistoryList.addEventListener('click', handleExamHistoryAction);
    }
    if (this.dom.examLastResultLine) {
      this.dom.examLastResultLine.addEventListener('click', () => {
        const recId = this.dom.examLastResultLine.dataset.recordId;
        if (recId) this.openExamRecord(recId, 'wrong');
        else this.switchExamSetupTab('history');
      });
    }
    if (this.dom.examSetupModal) {
      this.dom.examSetupModal.addEventListener('click', (e) => {
        if (e.target === this.dom.examSetupModal) this.closeExamSetup();
      });
    }
    if (this.dom.examSetupStart) {
      this.dom.examSetupStart.addEventListener('click', () => this.startExam());
    }
    if (this.dom.examResumeDraftBtn) {
      this.dom.examResumeDraftBtn.addEventListener('click', () => this.resumeExamFromDraft());
    }
    if (this.dom.examDiscardDraftBtn) {
      this.dom.examDiscardDraftBtn.addEventListener('click', () => this.discardExamDraftWithFeedback());
    }
    if (this.dom.examScopeChips) {
      this.dom.examScopeChips.forEach(chip => {
        chip.addEventListener('click', () => {
          if (chip.disabled) return;
          this.examConfig.scope = chip.dataset.scope === 'custom' ? 'custom' : 'bank';
          this.saveExamConfig();
          this.syncExamSetupChips();
        });
      });
    }
    if (this.dom.examChapterSelectAll) {
      this.dom.examChapterSelectAll.addEventListener('click', () => this.selectAllExamChapters());
    }
    if (this.dom.examChapterClear) {
      this.dom.examChapterClear.addEventListener('click', () => this.clearExamChapters());
    }
    if (this.dom.examCountChips) {
      this.dom.examCountChips.forEach(chip => {
        chip.addEventListener('click', () => {
          this.examConfig.count = chip.dataset.count === 'all' ? 'all' : Number(chip.dataset.count);
          this.saveExamConfig();
          this.syncExamSetupChips();
        });
      });
    }
    if (this.dom.examDurationChips) {
      this.dom.examDurationChips.forEach(chip => {
        chip.addEventListener('click', () => {
          this.examConfig.durationMin = Number(chip.dataset.min);
          this.saveExamConfig();
          this.syncExamSetupChips();
        });
      });
    }
    if (this.dom.examAutoNext) {
      this.dom.examAutoNext.addEventListener('change', () => {
        this.examConfig.autoNextCorrect = this.dom.examAutoNext.checked;
        this.saveExamConfig();
      });
    }
    if (this.dom.examInstantFeedback) {
      this.dom.examInstantFeedback.addEventListener('change', () => {
        this.examConfig.instantFeedback = this.dom.examInstantFeedback.checked;
        this.saveExamConfig();
      });
    }
    if (this.dom.examMultiSubmitBtn) {
      this.dom.examMultiSubmitBtn.addEventListener('click', () => this.submitExamMultipleChoice());
    }
    if (this.dom.examQuitBtn) {
      this.dom.examQuitBtn.addEventListener('click', () => {
        if (this.examSession && this.examSession.view === 'running') this.confirmQuitExam();
      });
    }
    if (this.dom.examPrevBtn) {
      this.dom.examPrevBtn.addEventListener('click', () => this.examNavigate(-1));
    }
    if (this.dom.examNextBtn) {
      this.dom.examNextBtn.addEventListener('click', () => this.examNavigate(1));
    }
    if (this.dom.examSheetBtn) {
      this.dom.examSheetBtn.addEventListener('click', () => this.openExamSheet());
    }
    if (this.dom.examSheetCloseBtn) {
      this.dom.examSheetCloseBtn.addEventListener('click', () => this.closeExamSheet());
    }
    if (this.dom.examSheetOverlay) {
      this.dom.examSheetOverlay.addEventListener('click', (e) => {
        if (e.target === this.dom.examSheetOverlay) this.closeExamSheet();
      });
    }
    if (this.dom.examSheetTiles) {
      this.dom.examSheetTiles.addEventListener('click', (e) => {
        const tile = e.target.closest('.exam-sheet-tile');
        if (!tile) return;
        const idx = parseInt(tile.dataset.idx, 10);
        if (!isNaN(idx)) {
          this.setExamActiveIndex(idx);
          this.renderExamQuestion();
          this.closeExamSheet();
        }
      });
    }
    // 🔊 模考内朗读英文题干
    if (this.dom.examSpeakBtn) {
      this.dom.examSpeakBtn.addEventListener('click', () => {
        if (!this.examSession) return;
        const q = this.getExamActiveList()[this.getExamActiveIndex()];
        if (q && this.examSession?.view==='review') this.speakEnglish(this.readingText(q), 'exam');
      });
    }
    if (this.dom.examSubmitBtn) {
      this.dom.examSubmitBtn.addEventListener('click', (event) => {
        if (!this.examSession) return;
        if (this.examSession.view === 'running') {
          if (event.detail > 0) return;
          this.confirmSubmitExam();
        } else if (this.examSession.view === 'review') {
          this.showExamResultScreen();
        }
      });
    }
    if (this.dom.examReviewModeSwitch) {
      this.dom.examReviewModeSwitch.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-review-filter]');
        if (!btn) return;
        this.toggleExamReviewFilter(btn.dataset.reviewFilter === 'wrong');
      });
    }
    if (this.dom.examResultListTabs) {
      this.dom.examResultListTabs.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-result-filter]');
        if (!btn) return;
        this.examResultListFilter = btn.dataset.resultFilter || 'wrong';
        this.renderExamResultQuestionList();
      });
    }
    if (this.dom.examResultQList) {
      this.dom.examResultQList.addEventListener('click', (e) => {
        const row = e.target.closest('[data-exam-qid]');
        if (!row) return;
        const qid = row.dataset.examQid;
        if (qid) this.jumpToExamReviewQuestion(qid, this.examResultListFilter === 'wrong');
      });
    }
    if (this.dom.examReviewAllBtn) {
      this.dom.examReviewAllBtn.addEventListener('click', () => this.enterExamReview(false));
    }
    if (this.dom.examReviewWrongBtn) {
      this.dom.examReviewWrongBtn.addEventListener('click', () => this.enterExamReview(true));
    }
    if (this.dom.examResultHistoryBtn) {
      this.dom.examResultHistoryBtn.addEventListener('click', () => this.exitExamToHistory());
    }
    if (this.dom.examExitBtn) {
      this.dom.examExitBtn.addEventListener('click', () => {
        this.exitExam();
        this.showToast('已结束模考，返回平时练习');
      });
    }
  }
}, {
  inputs: '_syncToastLayout dom examConfig examSession practiceAnalysisMode',
  state: '_toastResizeFrame currentChapterId currentSectionId examHistoryFilter examResultListFilter' + ' ' +
    'stealthExamEnabled stealthExamInterval',
  elements: 'bankDrawerOverlay bankSelectorBtn closeBankDrawerBtn closeSettingsDrawerBtn examAutoNext' + ' ' +
    'examChapterClear examChapterSelectAll examCountChips examDiscardDraftBtn examDurationChips' + ' ' +
    'examExitBtn examHistoryCloseBtn examHistoryFilters examHistoryList examHistoryNewBtn' + ' ' +
    'examHistorySummary examInstantFeedback examLastResultLine examMultiSubmitBtn examNextBtn examPrevBtn' + ' ' +
    'examQuitBtn examResultHistoryBtn examResultListTabs examResultQList examResumeDraftBtn' + ' ' +
    'examReviewAllBtn examReviewModeSwitch examReviewWrongBtn examScopeChips examSetupCancel' + ' ' +
    'examSetupCloseBtn examSetupModal examSetupStart examSetupTabs examSheetBtn examSheetCloseBtn' + ' ' +
    'examSheetOverlay examSheetTiles examSpeakBtn examSubmitBtn exportMistakeCardBtn' + ' ' +
    'questionCardExportBtn quickAllBtn quickExamBtn scopeChangeBtn settingStealthExamToggle' + ' ' +
    'settingStealthIntervalSelect settingsActClearWrong settingsActDiag settingsActExport' + ' ' +
    'settingsActImport settingsActNotice settingsActOnboarding settingsActRedo settingsActReset' + ' ' +
    'settingsActStats settingsBtn settingsDrawerOverlay settingsThemeSeg wrongCardCloseBtn' + ' ' +
    'wrongCardCopyBtn wrongCardDownloadBtn wrongCardModal',
  services: '$transition applyOrientation applyOrientationWithLayout clearExamChapters closeBankDrawer' + ' ' +
    'closeExamSetup closeExamSheet closeSettingsDrawer confirmDeleteExamRecord confirmQuitExam' + ' ' +
    'confirmSubmitExam copyWrongCardImage discardExamDraftWithFeedback downloadWrongCardImage' + ' ' +
    'enterExamReview examNavigate exitExam exitExamToHistory exportDiagnostics getCurrentQuestion' + ' ' +
    'getExamActiveIndex getExamActiveList jumpToExamReviewQuestion openAllHistoryWrongReview' + ' ' +
    'openBackupExport openBackupImport openBankDrawer openExamRecord openExamSetup openExamSheet' + ' ' +
    'openNoticeScreen openOnboarding openResetModal openSettingsDrawer openStatsScreen openWrongCardModal' + ' ' +
    'positionTextTransCard readingText redoCurrentQuestion renderExamHistoryList renderExamQuestion' + ' ' +
    'renderExamResultQuestionList resetCurrentBankWrongQuestions resumeExamFromDraft saveExamConfig' + ' ' +
    'selectAllExamChapters setExamActiveIndex setFilter setPracticeAnalysisMode setTheme' + ' ' +
    'showExamResultScreen showToast speakEnglish startExam submitExamMultipleChoice switchExamSetupTab' + ' ' +
    'syncExamSetupChips toggleExamReviewFilter'
});
