// [分片→app.js] 事件绑定：刷题工具条（乱序/背题/沉浸/极速）、答题卡格子、笔记与顶栏下拉｜只改分片；改完 npm run build:app
QuizFeatures.define(class BindPracticeEvents {
  bindPracticeToolbarEvents() {
    // 🎲 随机乱序与选项乱序开关
    if (this.dom.practiceShuffleToggle) {
      this.dom.practiceShuffleToggle.addEventListener('click', () => this.togglePracticeShuffle());
    }
    if (this.dom.optionShuffleToggle) {
      this.dom.optionShuffleToggle.addEventListener('click', () => this.toggleOptionShuffle());
    }
    if (this.dom.toggleTwinBtn) {
      this.dom.toggleTwinBtn.addEventListener('click', () => this.toggleResultTwinPanel());
    }

    // 🔍 答题卡搜索与题号直达
    if (this.dom.sheetSearchInput) {
      this.dom.sheetSearchInput.addEventListener('input', () => this.handleSheetSearchInput());
      this.dom.sheetSearchInput.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        this.submitSheetSearch();
      });
    }
    if (this.dom.sheetSearchClearBtn) {
      this.dom.sheetSearchClearBtn.addEventListener('click', () => this.clearSheetSearch());
    }
    const scopeCurBtn = document.getElementById('sheet-search-scope-current');
    const scopeAllBtn = document.getElementById('sheet-search-scope-all');
    if (scopeCurBtn) {
      scopeCurBtn.addEventListener('click', () => this.setSheetSearchScope('current'));
    }
    if (scopeAllBtn) {
      scopeAllBtn.addEventListener('click', () => this.setSheetSearchScope('all'));
    }
    if (this.dom.sheetSearchResults) {
      this.dom.sheetSearchResults.addEventListener('click', (e) => {
        const row = e.target.closest('.sheet-search-result');
        if (!row) return;
        const qid = row.dataset.qid;
        const targetBankId = row.dataset.bankId;
        const rawSearch = (this.sheetSearchQuery || '').trim();
        if (rawSearch && !/^\d+$/.test(rawSearch)) {
          const toks = rawSearch.toLowerCase().split(/\s+/).filter(Boolean);
          if (toks.length) this._pendingSearchHighlight = { qid: String(qid), tokens: toks };
        }
        if (targetBankId && String(targetBankId) !== String(this.currentBankId)) {
          this.visitBankQuestion(targetBankId, qid);
          return;
        }
        const curBank = this.getCurrentBank();
        const q = curBank && curBank.questions ? curBank.questions.find(x => String(x.id) === String(qid)) : null;
        if (q) this.jumpToBankQuestion(q);
      });
    }

    // 2. 答题卡速览与全卷搜索入口
    if (this.dom.globalSearchBtn) {
      this.dom.globalSearchBtn.addEventListener('click', () => {
        if (window.AbyssUI && typeof window.AbyssUI.openCmdk === 'function') window.AbyssUI.openCmdk();
        else this.openSheetFullscreen({ focusSearch: true });
      });
    }
    if (this.dom.questionSearchBtn) {
      this.dom.questionSearchBtn.addEventListener('click', () => {
        const dd = document.getElementById('question-more-dropdown');
        if (dd) dd.style.display = 'none';
        if (window.AbyssUI && typeof window.AbyssUI.openCmdk === 'function') window.AbyssUI.openCmdk();
        else this.openSheetFullscreen({ focusSearch: true });
      });
    }
    this.dom.openSheetViewBtn.addEventListener('click', () => this.openSheetFullscreen());
    this.dom.closeSheetFullscreenBtn.addEventListener('click', () => this.closeSheetFullscreen());
    this.dom.sheetFullscreenOverlay.addEventListener('click', (e) => {
      if (e.target === this.dom.sheetFullscreenOverlay) this.closeSheetFullscreen();
    });
    this.bindSheetDragHandle();

    // 答题卡状态筛选胶囊
    this.dom.sheetFilterPills.forEach(pill => {
      pill.addEventListener('click', () => {
        this.dom.sheetFilterPills.forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        this.sheetFilter = pill.dataset.filter;
        this.renderSheetTiles();
      });
    });
  }

  bindSheetTileEvents() {
    // ⭐ 答题卡平铺网格：单次事件委托监听，消灭数千个监听器引发的卡顿
    this.dom.sheetTileGrid.addEventListener('click', (e) => {
      const tile = e.target.closest('.sheet-tile');
      if (!tile) return;
      const idx = parseInt(tile.dataset.idx, 10);
      if (isNaN(idx)) return;
      clearTimeout(this._tileHoverTimer);
      this.syncSheetTileFocus(tile);
      if (this.sheetViewMode === 'heatmap') {
        this.showTilePreview(idx);
      } else {
        this.jumpToScopeIndex(idx);
      }
    });
    this.dom.sheetTileGrid.addEventListener('toggle', () => this.syncSheetTileFocus(), true);
    this.dom.sheetTileGrid.addEventListener('keydown', e => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      const tile = e.target.closest('.sheet-tile');
      if (!tile) return;
      const tiles = Array.from(this.dom.sheetTileGrid.querySelectorAll('.sheet-tile:not(details:not([open]) *)'));
      const position = tiles.indexOf(tile);
      e.preventDefault();
      let next;
      if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = tiles.length - 1;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        next = position + (e.key === 'ArrowLeft' ? -1 : 1);
      } else {
        // 每个分块和章节独立排版，末行可能不足一行。
        const columns = grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length;
        const grid = tile.parentElement;
        const width = columns(grid);
        const local = Array.prototype.indexOf.call(grid.children, tile);
        const col = local % width;
        const start = position - local;
        const end = start + grid.children.length;
        if (e.key === 'ArrowDown') {
          const row = Math.min(position - col + width, end);
          if (row >= tiles.length) return;
          const limit = row < end ? end : row + tiles[row].parentElement.children.length;
          next = Math.min(row + col, limit - 1);
        } else if (local >= width) {
          next = position - width;
        } else {
          if (!start) return;
          const previous = tiles[start - 1].parentElement;
          const count = (previous.children.length - 1) % columns(previous) + 1;
          next = start - count + Math.min(col, count - 1);
        }
      }
      if (!tiles[next]) return;
      this.syncSheetTileFocus(tiles[next]);
      tiles[next].focus();
    });
  }

  bindToolbarNotesHeaderEvents() {
    const toolbarShell = document.getElementById('practice-toolbar-shell');
    const toolbarEdge = document.getElementById('practice-toolbar-edge');
    const toolbarHeader = document.getElementById('practice-toolbars');
    const canAutoReveal = () => {
      if (!toolbarHeader || !toolbarHeader.hidden) return false;
      if (!document.body.classList.contains('abyss-has-bank')) return false;
      if (document.getElementById('abyss-home-view')?.classList.contains('open')) return false;
      if (window.OverlayStack?.hasBlockingOverlay?.()) return false;
      return true;
    };
    let toolbarRevealTimer = null;
    const cancelToolbarReveal = () => { clearTimeout(toolbarRevealTimer); toolbarRevealTimer = null; };
    const revealToolbar = (viaHover = false) => {
      cancelToolbarReveal();
      if (!toolbarHeader) return;
      if (viaHover) {
        this._practiceToolbarHover = true;
        this._practiceToolbarTouchOpened = false;
      } else {
        this._practiceToolbarTouchOpened = this._practiceToolbarLastPointerType === 'touch';
      }
      this._practiceToolbarJustOpenedAt = Date.now();
      this.setPracticeToolbarOpen(true);
    };
    const queueToolbarReveal = () => {
      if (toolbarRevealTimer || !canAutoReveal()) return;
      toolbarRevealTimer = setTimeout(() => {
        toolbarRevealTimer = null;
        if (canAutoReveal()) revealToolbar(true);
      }, 220);
    };
    document.getElementById('practice-header-autohide')?.addEventListener('change', event => {
      this.setPracticeToolbarPinned(!event.target.checked);
    });
    toolbarEdge?.addEventListener('click', event => {
      event.stopPropagation();
      revealToolbar(false);
    });
    toolbarEdge?.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (toolbarHeader?.hidden) revealToolbar(false);
        else this.setPracticeToolbarOpen(false);
      }
    });
    toolbarEdge?.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse' || event.pointerType === 'pen') queueToolbarReveal();
    });
    // 桌面鼠标 / 触控笔靠近视口顶边时自动浮现工具栏
    document.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      if (event.clientY <= 16) queueToolbarReveal();
      else if (!event.target.closest?.('.practice-toolbar-edge')) cancelToolbarReveal();
    }, { passive: true });
    // 触屏从顶部边缘轻拉唤出工具栏
    let edgeTouchStart = null;
    document.addEventListener('touchstart', event => {
      this._practiceToolbarLastPointerType = 'touch';
      if (event.touches.length !== 1 || !canAutoReveal()) { edgeTouchStart = null; return; }
      const t = event.touches[0];
      edgeTouchStart = t.clientY <= 36 ? { x: t.clientX, y: t.clientY } : null;
    }, { passive: true });
    document.addEventListener('touchmove', event => {
      if (!edgeTouchStart || event.touches.length !== 1) return;
      const t = event.touches[0];
      const dx = t.clientX - edgeTouchStart.x;
      const dy = t.clientY - edgeTouchStart.y;
      if (dy > 16 && Math.abs(dy) > Math.abs(dx)) {
        edgeTouchStart = null;
        if (canAutoReveal()) revealToolbar(false);
      } else if (Math.abs(dx) > 20 || dy < -12) {
        edgeTouchStart = null;
      }
    }, { passive: true });
    document.addEventListener('touchend', () => { edgeTouchStart = null; }, { passive: true });
    document.addEventListener('touchcancel', () => { edgeTouchStart = null; }, { passive: true });
    toolbarShell?.addEventListener('pointerenter', event => {
      if (event.pointerType === 'touch') return;
      this._practiceToolbarHover = true;
      clearTimeout(this._practiceToolbarHideTimer);
    });
    toolbarShell?.addEventListener('pointerleave', event => {
      if (event.pointerType === 'touch' || this._practiceToolbarTouchOpened) return;
      this._practiceToolbarHover = false;
      cancelToolbarReveal();
      this.schedulePracticeToolbarHide();
    });
    toolbarShell?.addEventListener('focusout', () => {
      if (!this._practiceToolbarTouchOpened) this.schedulePracticeToolbarHide();
    });
    toolbarShell?.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !this._practiceToolbarPinned &&
          !toolbarHeader.querySelector('#wrong-filter-bar.open, #practice-more.is-open, #header-view-menu[open]')) {
        event.preventDefault();
        event.stopPropagation();
        this.setPracticeToolbarOpen(false);
        toolbarEdge?.focus({ preventScroll: true });
      }
    });
    // 在 click 完成后收起，避免 pointerdown 时移动选项导致点错或丢失点击。
    document.addEventListener('pointerdown', event => {
      this._practiceToolbarPointerActive = true;
      this._practiceToolbarLastPointerType = event.pointerType;
      if (event.pointerType === 'touch') this._practiceToolbarHover = false;
    }, { passive: true });
    for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, event => {
      this._practiceToolbarPointerActive = false;
      if (event.pointerType !== 'touch' && !this._practiceToolbarHover && !this._practiceToolbarTouchOpened) {
        this.schedulePracticeToolbarHide();
      }
    }, { passive: true });
    document.addEventListener('click', event => {
      if (Date.now() - (this._practiceToolbarJustOpenedAt || 0) < 350) return;
      if (!this._practiceToolbarPinned && !toolbarShell?.contains(event.target)) {
        this._practiceToolbarTouchOpened = false;
        this.schedulePracticeToolbarHide();
      }
    });
    // 方案 A：更多工具下拉气泡展开与收起交互
    const headerElForDropdown = document.querySelector('.app-header');
    const syncHeaderDropdownZ = () => {
      if (!headerElForDropdown) return;
      const moreOpen = Boolean(document.querySelector('#practice-more.is-open'));
      const viewOpen = Boolean(document.getElementById('header-view-menu')?.open);
      const wrongOpen = Boolean(document.getElementById('wrong-filter-bar')?.classList.contains('open'));
      headerElForDropdown.classList.toggle('has-open-dropdown', moreOpen || viewOpen || wrongOpen);
    };
    const moreBtn = document.getElementById('question-more-btn');
    const moreWrap = document.querySelector('.zen-more-wrap');
    const moreDropdown = document.getElementById('question-more-dropdown');
    if (moreBtn && moreDropdown && moreWrap) {
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setWrongFrequencyOpen(false);
        const isOpen = moreDropdown.style.display !== 'none';
        moreDropdown.style.display = isOpen ? 'none' : 'flex';
        moreWrap.classList.toggle('is-open', !isOpen);
        syncHeaderDropdownZ();
        if (!isOpen) {
          this.syncPracticeToolChoices();
          if (typeof FloatingAnchor !== 'undefined' && typeof FloatingAnchor.positionDropdown === 'function') {
            FloatingAnchor.positionDropdown(moreBtn, moreDropdown, { offset: 6, padding: 8, bottomClear: 76 });
          }
        }
      });
      // 点击外部区域自动收起
      document.addEventListener('click', (e) => {
        if (!moreWrap.contains(e.target)) {
          moreDropdown.style.display = 'none';
          moreWrap.classList.remove('is-open');
          syncHeaderDropdownZ();
        }
      });
      // 点击菜单内项执行后自动平滑收起
      moreDropdown.addEventListener('click', () => {
        moreDropdown.style.display = 'none';
        moreWrap.classList.remove('is-open');
        syncHeaderDropdownZ();
      });
    }

    // 方案 B：右下角边界微型触控台事件绑定
    const cPrev = document.getElementById('corner-prev-btn');
    if (cPrev) cPrev.addEventListener('click', () => this.navigate(-1));
    const cNext = document.getElementById('corner-next-btn');
    if (cNext) cNext.addEventListener('click', () => this.navigate(1));
    const cSheet = document.getElementById('corner-sheet-btn');
    if (cSheet) cSheet.addEventListener('click', () => this.openSheetFullscreen());

    // 3. 翻页
    this.dom.prevBtn.addEventListener('click', () => this.navigate(-1));
    this.dom.nextBtn.addEventListener('click', () => this.navigate(1));
    // 平板横屏伴侣区快捷翻页与答题卡
    const compPrev = document.getElementById('companion-prev-btn');
    if (compPrev) compPrev.addEventListener('click', () => this.navigate(-1));
    const compNext = document.getElementById('companion-next-btn');
    if (compNext) compNext.addEventListener('click', () => this.navigate(1));
    const compSheet = document.getElementById('companion-sheet-btn');
    if (compSheet) compSheet.addEventListener('click', () => this.openSheetFullscreen());
    const compSearch = document.getElementById('companion-search-btn');
    if (compSearch) compSearch.addEventListener('click', () => this.openSheetFullscreen({ focusSearch: true }));

    // 4. 提交多选
    this.dom.multiSubmitBtn.addEventListener('click', () => this.submitMultipleChoice());

    // 5. 题目收藏功能
    this.dom.questionFavBtn.addEventListener('click', () => this.toggleCurrentFavorite());

    // 阶段二：动态场景按钮 1 & 2 事件绑定
    if (this.dom.dockActionFirstBtn) {
      this.dom.dockActionFirstBtn.addEventListener('click', () => this.handleDockAction1());
    }
    if (this.dom.dockActionSecondBtn) {
      this.dom.dockActionSecondBtn.addEventListener('click', () => this.handleDockAction2());
    }

    // 阶段二：极速连刷模式开关与退出

    // 阶段二：答题卡视图切换 (标准 / 掌握度热力图)
    if (this.dom.sheetModeStandardBtn) {
      this.dom.sheetModeStandardBtn.addEventListener('click', () => this.setSheetViewMode('standard'));
    }
    if (this.dom.sheetModeHeatmapBtn) {
      this.dom.sheetModeHeatmapBtn.addEventListener('click', () => this.setSheetViewMode('heatmap'));
    }
    if (this.dom.tilePreviewClose) {
      this.dom.tilePreviewClose.addEventListener('click', () => {
        if (this.dom.sheetTilePreviewPopover) this.dom.sheetTilePreviewPopover.style.display = 'none';
      });
    }
    if (this.dom.tilePreviewJumpBtn) {
      this.dom.tilePreviewJumpBtn.addEventListener('click', () => {
        if (typeof this._previewIdx === 'number') {
          this.jumpToScopeIndex(this._previewIdx);
        }
      });
    }


    // 📝 题目笔记：入口、弹窗与字数统计
    if (this.dom.questionNoteBtn) {
      this.dom.questionNoteBtn.addEventListener('click', () => this.openNoteModal());
    }
    if (this.dom.noteCancelBtn) {
      this.dom.noteCancelBtn.addEventListener('click', () => this.closeNoteModal());
    }
    if (this.dom.noteSaveBtn) {
      this.dom.noteSaveBtn.addEventListener('click', () => this.saveNoteFromModal());
    }
    if (this.dom.noteDeleteBtn) {
      this.dom.noteDeleteBtn.addEventListener('click', () => this.deleteNoteFromModal());
    }
    if (this.dom.noteHeaderDeleteBtn) {
      this.dom.noteHeaderDeleteBtn.addEventListener('click', () => this.deleteNoteFromModal());
    }
    const resultMoreNoteBtn = document.getElementById('result-more-note-btn');
    if (resultMoreNoteBtn) {
      resultMoreNoteBtn.addEventListener('click', () => {
        const moreDetails = document.getElementById('practice-result-more');
        if (moreDetails) moreDetails.open = false;
        this.openNoteModal();
      });
    }
    if (this.dom.analysisCollapseToggle) {
      this.dom.analysisCollapseToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleAnalysisCollapsed();
      });
    }
    if (this.dom.analysisContent) {
      this.dom.analysisContent.addEventListener('click', (e) => {
        if (this.dom.analysisContent.classList.contains('collapsed')) {
          this.setAnalysisCollapsed(false);
          return;
        }
        const inlineEditTarget = e.target.closest('[data-note-action="inline-edit"]');
        if (inlineEditTarget) {
          e.stopPropagation();
          const card = inlineEditTarget.closest('.analysis-note-card, .analysis-note-empty-card');
          const qid = card ? card.dataset.qid : null;
          if (card && qid) this.startInlineNoteEdit(card, qid);
          return;
        }
      });
    }
    if (this.dom.noteModal) {
      this.dom.noteModal.addEventListener('click', (e) => {
        if (e.target === this.dom.noteModal) this.closeNoteModal();
      });
    }
    if (this.dom.noteTextarea) {
      this.dom.noteTextarea.addEventListener('input', () => this.updateNoteCharCount());
    }

    // 🔊 朗读英文题干
    if (this.dom.speakStemBtn) {
      this.dom.speakStemBtn.addEventListener('click', () => {
        const q = this.getCurrentQuestion();
        if (q) this.playLesson(q);
      });
    }

    // 6. 重做当前题与清除错题
    this.dom.redoSingleBtn.addEventListener('click', () => this.retryMistap() || this.redoCurrentQuestion());
    if (this.dom.clearWrongBtn) {
      this.dom.clearWrongBtn.addEventListener('click', () => this.clearCurrentWrongQuestion());
    }
    if (this.dom.toggleHideRecordsBtn) {
      this.dom.toggleHideRecordsBtn.addEventListener('click', () => this.toggleHideRecords());
    }
    if (this.dom.hideRecordsRestoreBtn) {
      this.dom.hideRecordsRestoreBtn.addEventListener('click', () => this.restoreHiddenRecords());
    }
    if (this.dom.toggleReciteBtn) {
      this.dom.toggleReciteBtn.addEventListener('click', () => this.toggleReciteMode());
    }
    if (this.dom.toggleReciteClozeBtn) {
      this.dom.toggleReciteClozeBtn.addEventListener('click', () => this.toggleReciteClozeMode());
    }
    // 身临其境全屏沉浸事件绑定
    if (this.dom.toggleImmersiveBtn) {
      this.dom.toggleImmersiveBtn.addEventListener('click', () => this.toggleImmersiveMode());
    }
    if (this.dom.toggleImmersiveDropdownBtn) {
      this.dom.toggleImmersiveDropdownBtn.addEventListener('click', () => this.toggleImmersiveMode());
    }
    document.getElementById('practice-exit-immersive-btn')?.addEventListener('click', () => this.toggleImmersiveMode(false));
    // 系统退出由本功能开启的浏览器全屏时，练习布局同步退出。
    document.addEventListener('fullscreenchange', () => {
      if (!this._immersiveTransition && this._immersiveBrowserFullscreen &&
          document.fullscreenElement !== document.documentElement) {
        this._immersiveBrowserFullscreen = false;
        this.syncImmersiveMode(false);
      }
    });
    // 双击顶栏空白区快速切换身临其境沉浸模式
    const appHeader = document.querySelector('.app-header');
    if (appHeader) {
      appHeader.addEventListener('dblclick', (e) => {
        if (!e.target.closest('button, input, select, .pill-btn, .bank-selector-btn')) {
          this.toggleImmersiveMode();
        }
      });
    }
    window.addEventListener('mousemove', (e) => {
      if (!document.body.classList.contains('is-immersive-mode')) return;
      if (e.clientY <= 50) {
        document.body.classList.add('mouse-near-top');
      } else if (e.clientY > 80) {
        document.body.classList.remove('mouse-near-top');
      }
    });
    // 顶栏「视图」下拉菜单：点击子项或外部区域自动收起
    const headerViewMenu = document.getElementById('header-view-menu');
    if (headerViewMenu) {
      headerViewMenu.addEventListener('toggle', syncHeaderDropdownZ);
      headerViewMenu.addEventListener('click', (e) => {
        if (e.target.closest('.header-view-item')) {
          headerViewMenu.open = false;
          syncHeaderDropdownZ();
        }
      });
      document.addEventListener('click', (e) => {
        if (headerViewMenu.open && !headerViewMenu.contains(e.target)) {
          headerViewMenu.open = false;
          syncHeaderDropdownZ();
        }
      });
    }

    // 7. 顶部模式切换 (全部 / 错题 / 收藏)
    this.dom.filterAllBtn.addEventListener('click', () => this.setFilter('all'));
    const frequencyPanel = document.getElementById('wrong-filter-bar');
    this.dom.filterWrongBtn.addEventListener('click', () => {
      if (this.filterMode !== 'wrong') this.setFilter('wrong');
      else this.setWrongFrequencyOpen(!frequencyPanel?.classList.contains('open'));
    });
    this.dom.filterFavBtn.addEventListener('click', () => this.setFilter('favorite'));
    document.getElementById('wrong-count-pills')?.addEventListener('click', (event) => {
      const button = event.target.closest?.('button[data-count-filter]');
      if (!button) return;
      event.stopPropagation();
      this.setWrongFrequencyOpen(false, true);
      const filter = button.dataset.countFilter;
      if (this.wrongCountFilter === filter) return;
      this.wrongCountFilter = filter;
      this.applyScopeAndRender(false, { freshScope: true });
    });
    if (frequencyPanel) {
      document.addEventListener('click', (event) => {
        if (frequencyPanel.classList.contains('open') &&
            !frequencyPanel.contains(event.target) && !this.dom.filterWrongBtn.contains(event.target)) {
          this.setWrongFrequencyOpen(false);
        }
      });
    }

    // 8. 主题切换
    this.dom.themeToggleBtn.addEventListener('click', () => this.toggleTheme());

    // 8.1 屏幕方向切换 (平板手持防晃一键锁定)
    const orientBtn = document.getElementById('orientation-toggle-btn');
    if (orientBtn) {
      orientBtn.addEventListener('click', () => this.toggleOrientation());
    }
  }
}, {
  published: '_immersiveBrowserFullscreen _pendingSearchHighlight _practiceToolbarHover' + ' ' +
    '_practiceToolbarPointerActive _practiceToolbarTouchOpened sheetFilter',
  inputs: '_tileHoverTimer _immersiveTransition _practiceToolbarHideTimer _practiceToolbarPinned _previewIdx currentBankId dom' + ' ' +
    'filterMode sheetSearchQuery sheetViewMode',
  state: '_immersiveBrowserFullscreen _pendingSearchHighlight _practiceToolbarHover' + ' ' +
    '_practiceToolbarJustOpenedAt _practiceToolbarLastPointerType _practiceToolbarPointerActive' + ' ' +
    '_practiceToolbarTouchOpened sheetFilter wrongCountFilter',
  elements: 'analysisCollapseToggle analysisContent clearWrongBtn closeSheetFullscreenBtn dockActionFirstBtn' + ' ' +
    'dockActionSecondBtn filterAllBtn filterFavBtn filterWrongBtn globalSearchBtn hideRecordsRestoreBtn' + ' ' +
    'multiSubmitBtn nextBtn noteCancelBtn noteDeleteBtn noteHeaderDeleteBtn noteModal noteSaveBtn' + ' ' +
    'noteTextarea openSheetViewBtn optionShuffleToggle practiceShuffleToggle prevBtn questionFavBtn' + ' ' +
    'questionNoteBtn questionSearchBtn redoSingleBtn sheetFilterPills sheetFullscreenOverlay' + ' ' +
    'sheetModeHeatmapBtn sheetModeStandardBtn sheetSearchClearBtn sheetSearchInput sheetSearchResults' + ' ' +
    'sheetTileGrid sheetTilePreviewPopover speakStemBtn themeToggleBtn tilePreviewClose' + ' ' +
    'tilePreviewJumpBtn toggleHideRecordsBtn toggleImmersiveBtn toggleImmersiveDropdownBtn' + ' ' +
    'toggleReciteBtn toggleReciteClozeBtn toggleTwinBtn',
  services: 'applyScopeAndRender bindSheetDragHandle clearCurrentWrongQuestion clearSheetSearch closeNoteModal' + ' ' +
    'closeSheetFullscreen deleteNoteFromModal getCurrentBank getCurrentQuestion handleDockAction1' + ' ' +
    'handleDockAction2 handleSheetSearchInput submitSheetSearch jumpToBankQuestion jumpToScopeIndex navigate openNoteModal' + ' ' +
    'openSheetFullscreen playLesson redoCurrentQuestion renderSheetTiles restoreHiddenRecords retryMistap' + ' ' +
    'saveNoteFromModal schedulePracticeToolbarHide setAnalysisCollapsed setFilter setPracticeToolbarOpen' + ' ' +
    'setPracticeToolbarPinned setSheetSearchScope setSheetViewMode setWrongFrequencyOpen showTilePreview' + ' ' +
    'startInlineNoteEdit submitMultipleChoice syncImmersiveMode syncPracticeToolChoices' + ' ' +
    'syncSheetTileFocus toggleAnalysisCollapsed toggleCurrentFavorite toggleHideRecords' + ' ' +
    'toggleImmersiveMode toggleOptionShuffle toggleOrientation togglePracticeShuffle' + ' ' +
    'toggleReciteClozeMode toggleReciteMode toggleResultTwinPanel toggleTheme updateNoteCharCount' + ' ' +
    'visitBankQuestion visitScopeIndex'
});
