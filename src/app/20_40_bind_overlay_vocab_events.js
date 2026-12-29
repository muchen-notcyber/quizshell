// [分片→app.js] 事件绑定：重置弹窗与各类浮层遮罩、生词本界面｜只改分片；改完 npm run build:app
QuizFeatures.define(class BindOverlayVocabEvents {
  bindResetAndOverlayEvents() {
    // 9. 重置弹窗 (唯一入口在设置中心；仅清除类动作)
    this.dom.resetModalCancel.addEventListener('click', () => this.closeResetModal());
    this.dom.resetModal.addEventListener('click', (e) => {
      if (e.target === this.dom.resetModal) this.closeResetModal();
    });

    this.dom.resetOptSingle.addEventListener('click', () => {
      this.closeResetModal();
      this.redoCurrentQuestion();
    });
    if (this.dom.resetOptClearWrong) {
      this.dom.resetOptClearWrong.addEventListener('click', () => {
        this.closeResetModal();
        this.resetCurrentBankWrongQuestions();
      });
    }
    this.dom.resetOptScope.addEventListener('click', () => {
      this.closeResetModal();
      this.resetCurrentScope();
    });
    this.dom.resetOptBank.addEventListener('click', () => {
      this.closeResetModal();
      this.resetCurrentBank();
    });
    this.dom.resetOptAll.addEventListener('click', () => {
      this.closeResetModal();
      this.resetAllBanks();
    });

    // 学习统计页（按钮委托，目标增减及 FSRS 考期规划随重渲染重建）
    if (this.dom.statsScreen) {
      this.dom.statsScreen.addEventListener('click', (e) => {
        if (e.target.closest('#stats-goal-minus')) {
          this.adjustDailyGoal(-10);
          return;
        }
        if (e.target.closest('#stats-goal-plus')) {
          this.adjustDailyGoal(10);
          return;
        }
        if (e.target.closest('#fsrs-exam-save-btn')) {
          const inp = document.getElementById('fsrs-exam-date-input');
          this.setExamPlanDate(inp ? inp.value : '');
          return;
        }
        if (e.target.closest('#fsrs-exam-clear-btn')) {
          this.setExamPlanDate('');
          return;
        }
        if (e.target.closest('[data-stats-open-exam-history]')) {
          this.closeStatsScreen();
          this.openExamSetup('history');
          return;
        }
      });
    }
    if (this.dom.statsCloseBtn) {
      this.dom.statsCloseBtn.addEventListener('click', () => this.closeStatsScreen());
    }
    if (this.dom.drawerStatsCard) {
      this.dom.drawerStatsCard.addEventListener('click', () => {
        this.closeBankDrawer();
        this.openStatsScreen();
      });
    }

    // 新手引导：横滑翻页与完成按钮
    if (this.dom.onboardingTrack) {
      let onboardingScrollTimer = null;
      this.dom.onboardingTrack.addEventListener('scroll', () => {
        if (onboardingScrollTimer) clearTimeout(onboardingScrollTimer);
        onboardingScrollTimer = setTimeout(() => {
          const track = this.dom.onboardingTrack;
          if (!track || !track.clientWidth) return;
          const page = Math.max(0, Math.min(2, Math.round(track.scrollLeft / track.clientWidth)));
          if (page !== this.onboardingPage) {
            this.onboardingPage = page;
            this.updateOnboardingUI();
          }
        }, 80);
      }, { passive: true });
    }
    if (this.dom.onboardingDoneBtn) {
      this.dom.onboardingDoneBtn.addEventListener('click', () => {
        if ((this.onboardingPage || 0) >= 2) {
          this.finishOnboarding();
        } else {
          this.onboardingPage = (this.onboardingPage || 0) + 1;
          this.updateOnboardingUI();
        }
      });
    }

    // 提示页与免责声明按钮（严格隔离：退出即退出，同意方可进入）
    if (this.dom.noticeExitBtn) {
      this.dom.noticeExitBtn.addEventListener('click', () => this.exitApp());
    }
    if (this.dom.noticeConfirmBtn) {
      this.dom.noticeConfirmBtn.addEventListener('click', () => {
        this.dismissNoticeScreen();
        this.maybeShowOnboarding();
      });
    }

    // 二级确认弹窗交互
    if (this.dom.confirmBtnCancel) {
      this.dom.confirmBtnCancel.addEventListener('click', () => this.closeConfirmModal());
    }
    if (this.dom.confirmModal) {
      this.dom.confirmModal.addEventListener('click', (e) => {
        if (e.target === this.dom.confirmModal) this.closeConfirmModal();
      });
    }
    if (this.dom.confirmBtnOk) {
      this.dom.confirmBtnOk.addEventListener('click', () => {
        const cb = this._confirmCallback;
        this.closeConfirmModal(true);
        if (typeof cb === 'function') {
          Promise.resolve().then(cb).catch(error => {
            Diag.push('confirm.action', error);
            this.showToast('操作未完成 · ' + (error?.message || '请重试'));
          });
        }
      });
    }

    // 英语题干对照与背题选项汉译显隐切换
    if (this.dom.toggleStemTransBtn) {
      this.dom.toggleStemTransBtn.addEventListener('click', () => this.toggleEnglishTranslation());
    }
    if (this.dom.toggleReciteOptTransBtn) {
      this.dom.toggleReciteOptTransBtn.addEventListener('click', () => this.toggleReciteOptionTrans());
    }
    if (this.dom.stemTransHideBtn) {
      this.dom.stemTransHideBtn.addEventListener('click', () => this.toggleEnglishTranslation(false));
    }
    if (this.dom.examStemTransHideBtn) {
      this.dom.examStemTransHideBtn.addEventListener('click', () => {
        this.toggleEnglishTranslation(false);
        if (this.dom.examStemTransBox) this.dom.examStemTransBox.style.display = 'none';
      });
    }
  }

  bindVocabEvents() {
    // 生词本入口与弹窗 (抽屉、顶部主胶囊栏及题目工具条)
    if (this.dom.filterVocabBtn) {
      this.dom.filterVocabBtn.addEventListener('click', () => {
        this.openVocabModal();
      });
    }
    if (this.dom.drawerVocabBtn) {
      this.dom.drawerVocabBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeBankDrawer();
        this.openVocabModal();
      });
    }
    if (this.dom.drawerVocabCard) {
      this.dom.drawerVocabCard.addEventListener('click', () => {
        this.closeBankDrawer();
        this.openVocabModal();
      });
    }
    if (this.dom.closeVocabModalBtn) {
      this.dom.closeVocabModalBtn.addEventListener('click', () => this.closeVocabModal());
    }
    if (this.dom.vocabModalOverlay) {
      this.dom.vocabModalOverlay.addEventListener('click', (e) => {
        if (e.target === this.dom.vocabModalOverlay) this.closeVocabModal();
      });
    }

    // 生词本分栏切换
    if (this.dom.vocabTabCardBtn) {
      this.dom.vocabTabCardBtn.addEventListener('click', () => this.switchVocabTab('card'));
    }
    if (this.dom.vocabTabListBtn) {
      this.dom.vocabTabListBtn.addEventListener('click', () => this.switchVocabTab('list'));
    }
    if (this.dom.vocabTabTestBtn) {
      this.dom.vocabTabTestBtn.addEventListener('click', () => this.switchVocabTab('test'));
    }

    // 生词列表搜索与过滤
    if (this.dom.vocabSearchInput) {
      this.dom.vocabSearchInput.addEventListener('input', () => this.renderVocabListView());
    }
    if (this.dom.vocabViewList) {
      this.dom.vocabViewList.querySelectorAll('.vocab-filter-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          this.dom.vocabViewList.querySelectorAll('.vocab-filter-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          this.vocabFilter = btn.dataset.filter;
          this.renderVocabListView();
        });
      });
    }

    // 生词勾选朗读：模式切换与浮条操作
    const selectModeBtns = document.querySelectorAll('#vocab-select-mode-btn');
    selectModeBtns.forEach(btn => {
      btn.addEventListener('click', () => this.toggleVocabSelectMode());
    });
    const selectSpeakBtn = document.getElementById('vocab-select-speak-btn');
    if (selectSpeakBtn) {
      selectSpeakBtn.addEventListener('click', () => this.speakSelectedVocab());
    }
    const selectDoneBtn = document.getElementById('vocab-select-done-btn');
    if (selectDoneBtn) {
      selectDoneBtn.addEventListener('click', () => this.toggleVocabSelectMode(false));
    }
    // 批量操作浮条：打标签 / 标记掌握 / 移除（朗读选中在上方）
    const selectTagBtn = document.getElementById('vocab-select-tag-btn');
    if (selectTagBtn) {
      selectTagBtn.addEventListener('click', () => {
        if (!this.vocabSelected.size) { this.showToast('请先勾选单词'); return; }
        this.openVocabTagPicker(Array.from(this.vocabSelected));
      });
    }
    const selectMasterBtn = document.getElementById('vocab-select-master-btn');
    if (selectMasterBtn) {
      selectMasterBtn.addEventListener('click', () => this.batchMarkVocabMastered());
    }
    const selectRemoveBtn = document.getElementById('vocab-select-remove-btn');
    if (selectRemoveBtn) {
      selectRemoveBtn.addEventListener('click', () => this.batchRemoveVocab());
    }

    // 列表排序与标签筛选
    if (this.dom.vocabSortSelect) {
      this.dom.vocabSortSelect.value = this.vocabSort;
      this.dom.vocabSortSelect.addEventListener('change', () => {
        this.vocabSort = this.dom.vocabSortSelect.value || 'added';
        this.renderVocabListView();
      });
    }
    if (this.dom.vocabTagChipRow) {
      this.dom.vocabTagChipRow.addEventListener('click', (e) => {
        const chip = e.target.closest('.list-tag-chip');
        if (!chip) return;
        this.vocabTagFilter = chip.dataset.tag || '';
        this.renderVocabListView();
      });
    }

    // 标签设置弹窗
    if (this.dom.vocabTagCancelBtn) {
      this.dom.vocabTagCancelBtn.addEventListener('click', () => this.closeVocabTagPicker());
    }
    if (this.dom.vocabTagDialog) {
      this.dom.vocabTagDialog.addEventListener('click', (e) => {
        if (e.target === this.dom.vocabTagDialog) this.closeVocabTagPicker();
      });
      this.dom.vocabTagList.addEventListener('click', (e) => {
        const row = e.target.closest('.vocab-tag-option');
        if (row) row.classList.toggle('on');
      });
    }
    if (this.dom.vocabTagConfirmBtn) {
      this.dom.vocabTagConfirmBtn.addEventListener('click', () => this.applyVocabTagPicker());
    }
    if (this.dom.vocabTagInput) {
      this.dom.vocabTagInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.applyVocabTagPicker();
        }
      });
    }

    // 自定义添加生词弹窗
    if (this.dom.addCustomVocabBtn) {
      this.dom.addCustomVocabBtn.addEventListener('click', () => this.openAddWordDialog());
    }
    if (this.dom.cancelAddWordBtn) {
      this.dom.cancelAddWordBtn.addEventListener('click', () => this.closeAddWordDialog());
    }
    if (this.dom.confirmAddWordBtn) {
      this.dom.confirmAddWordBtn.addEventListener('click', () => this.submitAddCustomWord());
    }
    if (this.dom.addWordDialog) {
      this.dom.addWordDialog.addEventListener('click', (e) => {
        if (e.target === this.dom.addWordDialog) this.closeAddWordDialog();
      });
    }
    if (this.dom.inputWord) {
      this.dom.inputWord.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.dom.inputMeaning.focus();
        }
      });
      // 输入单词后 300ms 防抖查词典，自动带出中文释义
      this.dom.inputWord.addEventListener('input', () => {
        clearTimeout(this.addWordLookupTimer);
        const value = this.dom.inputWord.value.trim();
        if (!value) return;
        this.addWordLookupTimer = setTimeout(() => this.autoFillWordMeaning(value), 300);
      });
    }
    if (this.dom.inputMeaning) {
      this.dom.inputMeaning.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.submitAddCustomWord();
        }
      });
    }
  }
}, {
  published: 'onboardingPage',
  inputs: '_confirmCallback dom vocabSelected',
  state: 'addWordLookupTimer onboardingPage vocabFilter vocabSort vocabTagFilter',
  elements: 'addCustomVocabBtn addWordDialog cancelAddWordBtn closeVocabModalBtn confirmAddWordBtn' + ' ' +
    'confirmBtnCancel confirmBtnOk confirmModal drawerStatsCard drawerVocabBtn drawerVocabCard' + ' ' +
    'examStemTransBox examStemTransHideBtn filterVocabBtn inputMeaning inputWord noticeConfirmBtn' + ' ' +
    'noticeExitBtn onboardingDoneBtn onboardingTrack resetModal resetModalCancel resetOptAll resetOptBank' + ' ' +
    'resetOptClearWrong resetOptScope resetOptSingle statsCloseBtn statsScreen stemTransHideBtn' + ' ' +
    'toggleReciteOptTransBtn toggleStemTransBtn vocabModalOverlay vocabSearchInput vocabSortSelect' + ' ' +
    'vocabTabCardBtn vocabTabListBtn vocabTabTestBtn vocabTagCancelBtn vocabTagChipRow vocabTagConfirmBtn' + ' ' +
    'vocabTagDialog vocabTagInput vocabTagList vocabViewList',
  services: 'adjustDailyGoal applyVocabTagPicker autoFillWordMeaning batchMarkVocabMastered batchRemoveVocab' + ' ' +
    'closeAddWordDialog closeBankDrawer closeConfirmModal closeResetModal closeStatsScreen' + ' ' +
    'closeVocabModal closeVocabTagPicker dismissNoticeScreen exitApp finishOnboarding maybeShowOnboarding' + ' ' +
    'openAddWordDialog openExamSetup openStatsScreen openVocabModal openVocabTagPicker' + ' ' +
    'redoCurrentQuestion renderVocabListView resetAllBanks resetCurrentBank' + ' ' +
    'resetCurrentBankWrongQuestions resetCurrentScope setExamPlanDate showToast speakSelectedVocab' + ' ' +
    'submitAddCustomWord switchVocabTab toggleEnglishTranslation toggleReciteOptionTrans' + ' ' +
    'toggleVocabSelectMode updateOnboardingUI'
});
