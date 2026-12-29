// [分片→app.js] 全屏答题卡速览、题库/设置抽屉开关、重做本题、清除错题与重置弹窗｜只改分片；改完 npm run build:app
QuizFeatures.define(class SheetDrawersReset {
  // 更新范围进度。仅翻题且范围未变时复用上次统计。
  updateCompactProgress(opts = null) {
    if (!this.dom) return;
    const total = this.currentList.length;

    if (opts && opts.indexOnly === true && this._compactProgressCache &&
        this._compactProgressCache.list === this.currentList &&
        this._compactProgressCache.len === total) {
      return;
    }

    if (total === 0) {
      if (this.dom.compactProgressText) {
        this.dom.compactProgressText.innerHTML = '已答 0/0 · <span class="compact-acc-lbl">正确率 </span>0%';
      }
      if (this.dom.compactProgressBar) {
        this.dom.compactProgressBar.style.width = '0%';
      }
      this._compactProgressCache = { list: this.currentList, len: 0, answeredCount: 0, correctCount: 0 };
      return;
    }

    let answeredCount = 0;
    let correctCount = 0;
    const delta = opts && opts.delta;
    const cache = this._compactProgressCache;
    if (delta && cache && cache.list === this.currentList && cache.len === total &&
        typeof cache.answeredCount === 'number' && typeof cache.correctCount === 'number') {
      const prev = delta.previous;
      const cur = delta.current;
      answeredCount = Math.max(0, Math.min(total, cache.answeredCount + Number(!!cur?.answered) - Number(!!prev?.answered)));
      correctCount = Math.max(0, Math.min(answeredCount, cache.correctCount +
        Number(!!(cur?.answered && cur?.isCorrect)) - Number(!!(prev?.answered && prev?.isCorrect))));
    } else {
      const answers = this.getCurrentBankAnswers();
      for (let i = 0; i < total; i++) {
        const q = this.currentList[i];
        const record = answers[q.id];
        if (record && record.answered) {
          answeredCount++;
          if (record.isCorrect) correctCount++;
        }
      }
    }

    const percent = Math.round((answeredCount / total) * 100);
    const accuracy = answeredCount > 0 ? Math.round((correctCount / answeredCount) * 100) : 0;

    if (this.dom.compactProgressText) {
      this.dom.compactProgressText.innerHTML = `已答 <b>${answeredCount}</b>/${total} · <span class="compact-acc-lbl">正确率 </span><b>${accuracy}%</b>`;
    }
    if (this.dom.compactProgressBar) {
      this.dom.compactProgressBar.style.width = `${percent}%`;
    }
    this._compactProgressCache = { list: this.currentList, len: total, answeredCount, correctCount };
  }

  // ================= ⭐ 全屏平铺答题卡速览与搜索 (单步极速生成，毫秒级响应) =================
  openSheetFullscreen(opts) {
    this.cancelPracticeAdvance();
    const focusSearch = opts && opts.focusSearch;
    const overlay = this.dom.sheetFullscreenOverlay;
    const bodyEl = overlay.querySelector('.sheet-fullscreen-body');
    const heading = overlay.querySelector('#sheet-fullscreen-title');
    if (heading) heading.textContent = this.isDesktopShortcuts ? '答题卡速览' : '答题卡';
    if (this.dom.sheetSearchInput) {
      this.dom.sheetSearchInput.placeholder = this.isDesktopShortcuts
        ? '搜索题干 / 选项关键词，或输入题号直达'
        : '搜题号、题干或选项';
    }
    if (!overlay.classList.contains('open')) OverlayStack.markOpen(overlay.id);
    overlay.classList.add('open');
    this.resetSheetSearch();
    this.renderSheetTiles();
    if (bodyEl) bodyEl.scrollTop = 0;
    const target = focusSearch ? this.dom.sheetSearchInput : this.dom.closeSheetFullscreenBtn;
    target?.focus?.({ preventScroll: true });
    if (focusSearch) {
      target?.select?.();
    } else {
      const tile = this.dom.sheetTileGrid?.querySelector('.sheet-tile.current');
      if (bodyEl?.getBoundingClientRect && tile?.getBoundingClientRect) {
        const bounds = tile.getBoundingClientRect();
        bodyEl.scrollTop = bounds.top - bodyEl.getBoundingClientRect().top - (bodyEl.clientHeight - bounds.height) / 2;
      }
    }
  }

  closeSheetFullscreen({ restoreFocus = true } = {}) {
    if (this._tileHoverTimer) {
      clearTimeout(this._tileHoverTimer);
      this._tileHoverTimer = null;
    }
    this.resetSheetSearch();
    const overlay = this.dom.sheetFullscreenOverlay;
    overlay.classList.remove('open');
    overlay.style?.removeProperty?.('--sheet-drag');
    OverlayStack.markClosed(overlay.id, { restoreFocus });
    if (this.dom.sheetTilePreviewPopover) {
      this.dom.sheetTilePreviewPopover.style.display = 'none';
    }
  }

  bindSheetDragHandle() {
    const handle = document.getElementById('sheet-drag-handle');
    if (!handle) return;
    const overlay = this.dom.sheetFullscreenOverlay;
    let drag;
    handle.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      drag = { id: event.pointerId, y: event.clientY, time: event.timeStamp, distance: 0 };
      handle.setPointerCapture?.(event.pointerId);
    });
    handle.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId || !overlay.classList.contains('open')) return;
      drag.distance = Math.max(0, event.clientY - drag.y);
      if (document.documentElement.dataset.motion === 'full' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        overlay.style.setProperty('--sheet-drag', `${drag.distance}px`);
      }
    });
    const finish = event => {
      if (drag?.id !== event.pointerId) return;
      const speed = drag.distance / Math.max(1, event.timeStamp - drag.time);
      if (event.type === 'pointerup' && (drag.distance > 90 || (drag.distance > 36 && speed > .55))) {
        this.closeSheetFullscreen();
      }
      overlay.style.removeProperty('--sheet-drag');
      drag = null;
    };
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
  }

  /**
   * 估算答题卡单个分块的固有像素高度，消除不同端列数差异导致的 content-visibility 滚动条跳动。
   * @param {number} tileCount 分块内瓦片数量
   * @param {HTMLElement|null} gridEl 网格容器
   * @returns {number} 估算高度（px）
   */
  _estimateSheetChunkHeight(tileCount, gridEl) {
    const count = Math.max(1, Number(tileCount) || 1);
    const winW = (typeof window !== 'undefined' && Number(window.innerWidth)) ? Number(window.innerWidth) : 390;
    const gridW = (gridEl && Number(gridEl.clientWidth) > 120) ? Number(gridEl.clientWidth) : Math.max(280, Math.min(920, winW - 40));
    const minTile = winW >= 1024 ? 52 : (winW >= 720 ? 48 : 38);
    const gap = winW >= 1024 ? 9 : 6;
    const cols = Math.max(1, Math.floor((gridW + gap) / (minTile + gap)));
    const tileW = Math.max(minTile, (gridW - (cols - 1) * gap) / cols);
    const rows = Math.ceil(count / cols);
    return Math.max(44, Math.round(rows * tileW + Math.max(0, rows - 1) * gap));
  }

  /**
   * 计算单个答题卡瓦片的样式类与预览文本属性（供全量渲染与 O(1) 局部刷新复用）。
   */
  _computeSheetTileMeta(q, idx, answers, favorites, isHeatmap) {
    const record = answers[q.id];
    const isAnswered = Boolean(record && record.answered);
    const isCorrect = Boolean(isAnswered && record.isCorrect);
    const isWrong = Boolean(isAnswered && !record.isCorrect);
    const isFav = favorites[q.id] === true;
    const status = isAnswered ? (isCorrect ? '已答对' : '已答错') : '未答';
    const label = `第 ${idx + 1} 题，${status}${isFav ? '，已收藏' : ''}`;

    const classNames = ['sheet-tile'];
    if (idx === this.currentIndex) classNames.push('current');

    if (isHeatmap) {
      if (!isAnswered) {
        classNames.push('heat-unanswered');
      } else if (isWrong) {
        classNames.push('heat-unfamiliar');
      } else if (isCorrect) {
        classNames.push('heat-mastered');
      }
    }

    if (isWrong && isFav) {
      classNames.push('is-both-wrong-fav');
    } else if (isWrong) {
      classNames.push('answered-wrong');
    } else if (isCorrect) {
      classNames.push('answered-correct');
      if (isFav) classNames.push('is-favorite');
    } else if (isFav) {
      classNames.push('is-favorite');
    }

    let safePreview = q._sheetPreviewHtml;
    if (safePreview === undefined) {
      const rawStem = (q.stem || q.question || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
      const previewText = rawStem ? (rawStem.length > 30 ? rawStem.slice(0, 28) + '...' : rawStem) : '暂无题干';
      safePreview = this.escapeHtml(previewText);
      q._sheetPreviewHtml = safePreview;
    }

    const qWrongTimes = isWrong ? this.getQuestionWrongCount(q.id) : 0;
    if (isWrong && qWrongTimes > 1) {
      classNames.push('has-wrong-count');
    }
    const titleText = (isWrong && qWrongTimes > 1)
      ? `第 ${idx + 1} 题 (错 ${qWrongTimes} 次): ${safePreview}`
      : `第 ${idx + 1} 题: ${safePreview}`;

    return {
      isAnswered,
      isCorrect,
      isWrong,
      isFav,
      qWrongTimes,
      safePreview,
      titleText,
      label,
      className: classNames.join(' ')
    };
  }

  /**
   * 就地 O(1) 刷新答题卡单个瓦片状态与顶部计数，避免数千题场景下做题/收藏整卡重建 DOM。
   * 当处于状态筛选模式或未曾全量挂载时自动回退为 renderSheetTiles()。
   * @param {number} targetIdx 目标题号索引
   * @returns {boolean} 是否命中就地局部刷新
   */
  updateSheetTileInPlace(targetIdx) {
    if (!this.dom || !this.dom.sheetTileGrid) return false;
    const total = this.currentList.length;
    const activeFilter = this.sheetFilter || 'all';
    const activeMode = this.sheetViewMode || safeStorage.get('quiz_sheet_view_mode') || 'standard';
    const meta = this._sheetRenderMeta;

    if (
      !meta ||
      meta.listRef !== this.currentList ||
      meta.listLen !== total ||
      meta.filter !== activeFilter ||
      meta.viewMode !== activeMode ||
      meta.grouped ||
      Boolean(this.sheetGroupByChapter) !== Boolean(meta.grouped) ||
      activeFilter !== 'all' ||
      typeof this.dom.sheetTileGrid.querySelector !== 'function'
    ) {
      this.renderSheetTiles();
      return false;
    }

    const tile = this.dom.sheetTileGrid.querySelector(`.sheet-tile[data-idx="${targetIdx}"]`);
    const q = this.currentList[targetIdx];
    if (!tile || !q) {
      this.renderSheetTiles();
      return false;
    }

    const prevCur = this.dom.sheetTileGrid.querySelector('.sheet-tile.current');
    if (prevCur && prevCur !== tile && prevCur.classList) {
      prevCur.classList.remove('current');
      prevCur.removeAttribute?.('aria-current');
    }

    const answers = this.getCurrentBankAnswers();
    const favorites = this.getCurrentBankFavorites();
    const isHeatmap = activeMode === 'heatmap';
    const info = this._computeSheetTileMeta(q, targetIdx, answers, favorites, isHeatmap);

    const prevCls = tile.classList;
    const wasCorrect = prevCls && prevCls.contains('answered-correct');
    const wasWrong = prevCls && (prevCls.contains('answered-wrong') || prevCls.contains('is-both-wrong-fav'));
    const wasAnswered = wasCorrect || wasWrong;
    const wasFav = prevCls && (prevCls.contains('is-favorite') || prevCls.contains('is-both-wrong-fav'));

    tile.className = info.className;
    if (typeof tile.setAttribute === 'function') {
      tile.setAttribute('title', info.titleText);
      tile.setAttribute('aria-label', info.label);
      if (targetIdx === this.currentIndex) tile.setAttribute('aria-current', 'true');
      if (info.isWrong && info.qWrongTimes > 1) {
        tile.setAttribute('data-wrong-count', String(info.qWrongTimes));
      } else if (typeof tile.removeAttribute === 'function') {
        tile.removeAttribute('data-wrong-count');
      }
    }

    let correctCount = 0;
    let wrongCount = 0;
    let answeredCount = 0;
    let starCount = 0;
    const cachedCounts = meta.counts;
    const canDelta = prevCls && cachedCounts &&
      typeof cachedCounts.correctCount === 'number' &&
      typeof cachedCounts.wrongCount === 'number' &&
      typeof cachedCounts.answeredCount === 'number' &&
      typeof cachedCounts.starCount === 'number';
    if (canDelta) {
      const clamp = n => Math.max(0, Math.min(total, n));
      correctCount = clamp(cachedCounts.correctCount + (info.isCorrect ? 1 : 0) - (wasCorrect ? 1 : 0));
      wrongCount = clamp(cachedCounts.wrongCount + (info.isWrong ? 1 : 0) - (wasWrong ? 1 : 0));
      answeredCount = clamp(cachedCounts.answeredCount + (info.isAnswered ? 1 : 0) - (wasAnswered ? 1 : 0));
      starCount = clamp(cachedCounts.starCount + (info.isFav ? 1 : 0) - (wasFav ? 1 : 0));
      meta.counts = { correctCount, wrongCount, answeredCount, starCount };
    } else {
      for (let i = 0; i < total; i++) {
        const item = this.currentList[i];
        const rec = answers[item.id];
        if (rec && rec.answered) {
          answeredCount++;
          if (rec.isCorrect) correctCount++;
          else wrongCount++;
        }
        if (favorites[item.id] === true) starCount++;
      }
      meta.counts = { correctCount, wrongCount, answeredCount, starCount };
    }
    this.dom.statsCorrectNum.textContent = correctCount;
    this.dom.statsWrongNum.textContent = wrongCount;
    this.dom.statsStarNum.textContent = starCount;
    this.dom.statsUnansweredNum.textContent = total - answeredCount;
    meta.currentIdx = this.currentIndex;
    this.syncSheetStatusBar(targetIdx);
    return true;
  }

  renderSheetTiles() {
    if (this.dom.sheetTilePreviewPopover) this.dom.sheetTilePreviewPopover.style.display = 'none';
    const total = this.currentList.length;
    this.dom.sheetFullscreenScopeTip.textContent = `(共 ${total} 题)`;
    this.dom.sheetFilterPills?.forEach(pill => {
      pill.setAttribute('aria-pressed', String(pill.dataset.filter === (this.sheetFilter || 'all')));
    });

    const answers = this.getCurrentBankAnswers();
    const favorites = this.getCurrentBankFavorites();

    let correctCount = 0;
    let wrongCount = 0;
    let answeredCount = 0;
    let starCount = 0;

    if (!this.sheetViewMode) {
      this.sheetViewMode = safeStorage.get('quiz_sheet_view_mode') || 'standard';
    }
    const isHeatmap = this.sheetViewMode === 'heatmap';
    if (this.dom.sheetTileGrid) this.dom.sheetTileGrid.classList.toggle('is-heatmap-view', isHeatmap);
    if (this.dom.sheetModeStandardBtn) this.dom.sheetModeStandardBtn.classList.toggle('active', !isHeatmap);
    if (this.dom.sheetModeHeatmapBtn) this.dom.sheetModeHeatmapBtn.classList.toggle('active', isHeatmap);

    const tilesHtml = [];
    const chapterBuckets = new Map();
    let multiChapter = false;
    let firstChapterKey = null;

    for (let idx = 0; idx < total; idx++) {
      const q = this.currentList[idx];
      const record = answers[q.id];
      const isAnswered = record && record.answered;
      const isCorrect = isAnswered && record.isCorrect;
      const isWrong = isAnswered && !record.isCorrect;
      const isFav = favorites[q.id] === true;

      if (isAnswered) {
        answeredCount++;
        if (isCorrect) correctCount++;
        else wrongCount++;
      }
      if (isFav) {
        starCount++;
      }

      // 状态筛选过滤
      if (this.sheetFilter === 'unanswered' && isAnswered) continue;
      if (this.sheetFilter === 'correct' && (!isAnswered || !isCorrect)) continue;
      if (this.sheetFilter === 'wrong' && (!isAnswered || !isWrong)) continue;
      if (this.sheetFilter === 'favorite' && !isFav) continue;

      const info = this._computeSheetTileMeta(q, idx, answers, favorites, isHeatmap);
      let extraAttrs = ` data-preview="${info.safePreview}"`;
      if (info.isWrong && info.qWrongTimes > 1) {
        extraAttrs += ` data-wrong-count="${info.qWrongTimes}" title="${info.titleText}"`;
      } else {
        extraAttrs += ` title="${info.titleText}"`;
      }

      const currentAttr = idx === this.currentIndex ? ' aria-current="true"' : '';
      const tileStr = `<button type="button" class="${info.className}" data-idx="${idx}" tabindex="-1" aria-label="${info.label}"${currentAttr}${extraAttrs}>${idx + 1}</button>`;
      tilesHtml.push(tileStr);

      const chKey = String(q.chapterId ?? q.chapterTitle ?? 'default');
      if (firstChapterKey === null) firstChapterKey = chKey;
      else if (chKey !== firstChapterKey) multiChapter = true;
      let bucket = chapterBuckets.get(chKey);
      if (!bucket) {
        bucket = { title: q.chapterTitle || '未分章', answered: 0, total: 0, hasCurrent: false, tiles: [] };
        chapterBuckets.set(chKey, bucket);
      }
      bucket.total++;
      if (isAnswered) bucket.answered++;
      if (idx === this.currentIndex) bucket.hasCurrent = true;
      bucket.tiles.push(tileStr);
    }

    const unansweredCount = total - answeredCount;

    // 更新统计栏
    this.dom.statsCorrectNum.textContent = correctCount;
    this.dom.statsWrongNum.textContent = wrongCount;
    this.dom.statsStarNum.textContent = starCount;
    this.dom.statsUnansweredNum.textContent = unansweredCount;

    const groupBtn = document.getElementById('sheet-group-chapter-btn');
    if (groupBtn) {
      if (!groupBtn._sheetGroupBound) {
        groupBtn._sheetGroupBound = true;
        groupBtn.addEventListener('click', () => {
          this.sheetGroupByChapter = !this.sheetGroupByChapter;
          safeStorage.set('quiz_sheet_group_chapter', this.sheetGroupByChapter ? '1' : '0');
          this.renderSheetTiles();
        });
      }
      if (this.sheetGroupByChapter === undefined) {
        this.sheetGroupByChapter = safeStorage.get('quiz_sheet_group_chapter') === '1';
      }
      groupBtn.hidden = !multiChapter;
      const activeGroup = Boolean(multiChapter && this.sheetGroupByChapter);
      groupBtn.classList.toggle('active', activeGroup);
      groupBtn.setAttribute('aria-pressed', String(activeGroup));
    }

    if (multiChapter && this.sheetGroupByChapter) {
      const groupsHtml = [];
      const hasCurrentGroup = [...chapterBuckets.values()].some(bucket => bucket.hasCurrent);
      for (const bucket of chapterBuckets.values()) {
        const safeTitle = this.escapeHtml(bucket.title);
        const openAttr = bucket.hasCurrent || (!hasCurrentGroup && !groupsHtml.length) ? ' open' : '';
        groupsHtml.push(
          `<details class="sheet-chapter-group"${openAttr}>` +
            `<summary class="sheet-chapter-summary">` +
              `<span class="sheet-chapter-name">${safeTitle}</span>` +
              `<span class="sheet-chapter-meta">已答 ${bucket.answered}/${bucket.total}</span>` +
            `</summary>` +
            `<div class="sheet-chapter-tiles">${bucket.tiles.join('')}</div>` +
          `</details>`
        );
      }
      if (this.dom.sheetTileGrid.classList) {
        this.dom.sheetTileGrid.classList.remove('is-chunked');
        this.dom.sheetTileGrid.classList.add('is-chapter-grouped');
      }
      this.dom.sheetTileGrid.innerHTML = groupsHtml.join('');
    } else if (tilesHtml.length > 120) {
      // 超过 120 题时按每 100 题分块挂载 content-visibility: auto，结合动态估算固有高度，兼顾瞬时打开与 60 FPS 满帧滚动
      const CHUNK_SIZE = 100;
      const chunks = [];
      for (let i = 0; i < tilesHtml.length; i += CHUNK_SIZE) {
        const chunkCount = Math.min(CHUNK_SIZE, tilesHtml.length - i);
        const estH = this._estimateSheetChunkHeight(chunkCount, this.dom.sheetTileGrid);
        chunks.push(`<div class="sheet-tile-chunk" data-chunk-idx="${chunks.length}" style="--chunk-intrinsic-h:${estH}px">${tilesHtml.slice(i, i + CHUNK_SIZE).join('')}</div>`);
      }
      if (this.dom.sheetTileGrid.classList) {
        this.dom.sheetTileGrid.classList.remove('is-chapter-grouped');
        this.dom.sheetTileGrid.classList.add('is-chunked');
      }
      this.dom.sheetTileGrid.innerHTML = chunks.join('');
    } else {
      if (this.dom.sheetTileGrid.classList) {
        this.dom.sheetTileGrid.classList.remove('is-chunked', 'is-chapter-grouped');
      }
      this.dom.sheetTileGrid.innerHTML = tilesHtml.join('');
    }
    this.syncSheetTileFocus();
    this.syncSheetStatusBar();
    if (!tilesHtml.length) this.dom.sheetTileGrid.innerHTML = '<p class="sheet-filter-empty" role="status">没有符合筛选条件的题目</p>';

    this._sheetRenderMeta = {
      listRef: this.currentList,
      listLen: total,
      filter: this.sheetFilter || 'all',
      viewMode: this.sheetViewMode || 'standard',
      grouped: Boolean(multiChapter && this.sheetGroupByChapter),
      currentIdx: this.currentIndex,
      counts: { correctCount, wrongCount, answeredCount, starCount }
    };
  }

  syncSheetTileFocus(preferred) {
    const grid = this.dom.sheetTileGrid;
    if (!grid?.querySelector) return;
    const previous = grid.querySelector('.sheet-tile[tabindex="0"]');
    const target = preferred || previous || grid.querySelector('.sheet-tile.current');
    const visible = target && !target.closest('details:not([open])')
      ? target : grid.querySelector('.sheet-tile:not(details:not([open]) *)');
    if (previous && previous !== visible) previous.tabIndex = -1;
    if (visible) visible.tabIndex = 0;
  }

  // ================= 📂 左侧抽屉：题库与【大章节套小章节】 =================
  openBankDrawer() {
    this.renderBankDrawerContent();
    this.dom.bankDrawerOverlay.classList.add('open');
    requestAnimationFrame(() => this.updateDrawerFades());
  }

  closeBankDrawer() {
    this.dom.bankDrawerOverlay.classList.remove('open');
  }

  openSettingsDrawer() {
    // 打开时刷新离线音色面板（引擎就绪/下载状态可能已变化）、字号与主题分段选中态
    this.initSherpaVoiceUI();
    this.updateThemeButton();
    this.updateOrientationButton();
    this.syncContentFontButtons();
    this.syncSpeechRateButtons();
    if (!this.dom.settingsDrawerOverlay.classList.contains('open')) {
      this._settingsOrigin = document.activeElement;
    }
    this.dom.settingsDrawerOverlay.classList.add('open');
    requestAnimationFrame(() => this.updateDrawerFades());
    this.dom.closeSettingsDrawerBtn.focus({ preventScroll: true });
  }

  closeSettingsDrawer() {
    if (!this.dom.settingsDrawerOverlay.classList.contains('open')) return;
    const restoreFocus = this.dom.settingsDrawerOverlay.contains(document.activeElement);
    this.dom.settingsDrawerOverlay.classList.remove('open');
    if (restoreFocus && this._settingsOrigin?.isConnected) this._settingsOrigin.focus({ preventScroll: true });
    this._settingsOrigin = null;
  }

  renderBankDrawerContent() {
    const bankTabsHtml = [];
    this.banks.forEach(bank => {
      const shortName = this.getBankShortName(bank);
      const isActive = String(bank.id) === String(this.currentBankId);
      const safeBankId = this.escapeHtml(bank.id);
      const safeShortName = this.escapeHtml(shortName);
      const safeBankName = this.escapeHtml(bank.name);
      const delBtn = bank.imported
        ? `<button class="bank-tab-del" data-bank-id="${safeBankId}" type="button" title="删除该题库">✕</button>` : '';
      bankTabsHtml.push(`
        <div class="bank-tab-item${isActive ? ' active' : ''}" data-bank-id="${safeBankId}">
          <button type="button" class="bank-tab-info-col bank-tab-open">
            <span class="bank-tab-title-row">
              <span class="bank-tab-short-pill">${safeShortName}</span>
              <span class="bank-tab-count">${this.getBankQuestionCount(bank)} 题</span>
            </span>
            <span class="bank-tab-fullname">${safeBankName}</span>
          </button>
          ${delBtn}
        </div>
      `);
    });

    this.dom.banksTabList.innerHTML = bankTabsHtml.join('');

    // 事件委托绑定题库切换
    this.dom.banksTabList.querySelectorAll('.bank-tab-item').forEach(tab => {
      tab.addEventListener('click', event => {
        if (event.target.closest('.bank-tab-del')) return;
        const bId = tab.dataset.bankId;
        this.switchBank(bId, { closeDrawer: true, showToast: true });
      });
    });

    const isAllScope = this.currentChapterId === 'all' && this.currentSectionId == null;
    if (this.dom.quickAllBtn) this.dom.quickAllBtn.classList.toggle('active', isAllScope && this.filterMode === 'all');
    this.updateDynamicDock();

    const currentBank = this.getCurrentBank();
    if (!currentBank) {
      // 壳模式：尚未导入任何题库时不出章节树，避免空引用报错
      this.dom.treeChaptersList.innerHTML = '';
      return;
    }
    const fragment = document.createDocumentFragment();

    currentBank.chapters.forEach((ch, index) => {
      const card = document.createElement('div');
      card.className = 'tree-chapter-card' + (index >= 10 ? ' v2-no-stagger' : '');
      card.style.setProperty('--v2-stagger', Math.min(index, 9) * 45 + 'ms');

      const hasSections = ch.sections && ch.sections.length > 0;
      const isThisChapter = String(ch.id) === String(this.currentChapterId);

      if (isThisChapter) {
        card.classList.add('active-chapter', 'expanded');
      }

      const header = document.createElement('div');
      header.className = 'tree-chapter-header';
      header.innerHTML = `
        <div class="tree-chapter-title-wrap">
          ${hasSections ? '<span class="tree-expand-icon">▶</span>' : '<span style="width:14px; display:inline-block;">•</span>'}
          <span class="tree-chapter-title">${this.escapeHtml(ch.title)}</span>
          <span class="tree-chapter-count">(${ch.questionCount}题)</span>
          ${(() => {
            const chStat = this.calcChapterBlindspotStats(currentBank, ch.id);
            if (chStat.untouched > 0) {
              return `<span class="tree-chapter-blindspot-badge" title="该章有 ${chStat.untouched} 题尚未涉足">盲区 ${chStat.untouched}</span>`;
            } else if (chStat.total > 0) {
              return `<span class="tree-chapter-blindspot-badge done" title="该章题目已全部做过">全涉足</span>`;
            }
            return '';
          })()}
        </div>
        <button class="tree-chapter-action-btn" title="练本大章全量题目">练整章</button>
      `;

      const titleWrap = header.querySelector('.tree-chapter-title-wrap');
      if (titleWrap) {
        titleWrap.addEventListener('click', () => {
          if (hasSections) {
            card.classList.toggle('expanded');
          } else {
            this.endPracticeRound();
            this.currentChapterId = ch.id;
            this.currentSectionId = null;
            this.currentPlaylistId = null;
            if (this.filterMode === 'playlist') this.filterMode = 'all';
            this.clearStealthState();
            this.multiTempSelection = [];
            this._twinExpanded = false;
            this.closeBankDrawer();
            this.applyScopeAndRender(false, { freshScope: true });
          }
        });
      }

      const actBtn = header.querySelector('.tree-chapter-action-btn');
      if (actBtn) {
        actBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.endPracticeRound();
          this.currentChapterId = ch.id;
          this.currentSectionId = null;
          this.currentPlaylistId = null;
          if (this.filterMode === 'playlist') this.filterMode = 'all';
          this.clearStealthState();
          this.multiTempSelection = [];
          this._twinExpanded = false;
          this.closeBankDrawer();
          this.applyScopeAndRender(false, { freshScope: true });
        });
      }

      card.appendChild(header);

      if (hasSections) {
        const sectionsContainer = document.createElement('div');
        sectionsContainer.className = 'tree-sections-container';

        ch.sections.forEach(sec => {
          const secItem = document.createElement('div');
          secItem.className = 'tree-section-item';
          if (String(sec.id) === String(this.currentSectionId) &&
              (this.currentChapterId == null || this.currentChapterId === 'all' || String(ch.id) === String(this.currentChapterId))) {
            secItem.classList.add('active');
          }

          secItem.innerHTML = `
            <span class="tree-section-title">${this.escapeHtml(sec.title)}</span>
            <span class="tree-section-count">${sec.questionCount}题</span>
          `;

          secItem.addEventListener('click', () => {
            this.endPracticeRound();
            this.currentChapterId = ch.id;
            this.currentSectionId = sec.id;
            this.currentPlaylistId = null;
            if (this.filterMode === 'playlist') this.filterMode = 'all';
            this.clearStealthState();
            this.multiTempSelection = [];
            this._twinExpanded = false;
            this.closeBankDrawer();
            this.applyScopeAndRender(false, { freshScope: true });
          });

          sectionsContainer.appendChild(secItem);
        });

        card.appendChild(sectionsContainer);
      }

      fragment.appendChild(card);
    });

    this.dom.treeChaptersList.innerHTML = '';
    this.dom.treeChaptersList.appendChild(fragment);

    // 壳专属：整本书都没有小节的题库给一行提示——这是题库包里没有小节数据，不是壳的问题
    const totalSections = currentBank.chapters.reduce((n, c) => n + ((c.sections && c.sections.length) || 0), 0);
    if (currentBank.chapters.length > 0 && totalSections === 0) {
      const hint = document.createElement('div');
      hint.className = 'tree-no-section-hint';
      hint.textContent = '本书未提供小节划分，按「章」练习即可';
      this.dom.treeChaptersList.appendChild(hint);
    }
  }

  // ================= 🔄 重做与错题清除 =================
  redoCurrentQuestion() {
    if (this.examSession) return;
    this.clearAutoAdvanceTimers();
    const q = this.getCurrentQuestion();
    if (!q) return;

    this._clearBankSaveTimer('_saveAnswersTimers', this.currentBankId);
    this._retryMistap = null;
    if (this._practiceContext) {
      this._practiceContext.viewed=true;
      this._practiceContext.hint=false;
      this._pendingLessons?.delete(q);
      delete this._practiceContext.lesson;
      this.endLessonSession();
      this._practiceContext.revealed=false;
      this._practiceContext.rated=null;
    }

    const answers = this.getCurrentBankAnswers();
    if (answers[q.id]) {
      delete answers[q.id];
      this.flushSaveBankAnswers();
    }

    if (this.sessionRetriedMap) delete this.sessionRetriedMap[q.id];
    if (this.revealedRecordsMap) delete this.revealedRecordsMap[q.id];
    if (this._practiceOptionOrderCache) this._practiceOptionOrderCache.delete(`${this.currentBankId}_${q.id}`);
    this._twinExpanded = false;

    this.multiTempSelection = [];
    this.renderCurrentQuestion();
    this.updateCompactProgress();
    this.updateDynamicDock();

    if (this.dom.sheetFullscreenOverlay && this.dom.sheetFullscreenOverlay.classList.contains('open')) {
      this.updateSheetTileInPlace(this.currentIndex);
    }
    this.emit('question:redone', { app: this, question: q });
    this.showToast('已重做本题，选项已解锁');
  }

  // 单独清除当前题目的错题记录与做错次数
  clearCurrentWrongQuestion() {
    const q = this.getCurrentQuestion();
    if (!q) return;

    this.showConfirm({
      title: '清除此题错题记录',
      message: '确定要将本题从错题本清除吗？\n清除后该题的错误状态及做错次数将被清空。',
      icon: 'i-trash',
      confirmText: '确认清除',
      confirmClass: 'danger',
      onConfirm: () => {
        this.clearStealthState();
        this.clearQuestionWrongRecord(q.id);
        if (this.sessionRetriedMap) delete this.sessionRetriedMap[q.id];
        if (this.revealedRecordsMap) delete this.revealedRecordsMap[q.id];

        this.showToast('已将本题从错题本清除');

        if (this.filterMode === 'wrong') {
          this.applyScopeAndRender();
        } else {
          this.renderCurrentQuestion();
          this.updateCompactProgress();
          this.updateDynamicDock();
        }

        if (this.dom.sheetFullscreenOverlay && this.dom.sheetFullscreenOverlay.classList.contains('open')) {
          this.updateSheetTileInPlace(this.currentIndex);
        }
      }
    });
  }

  // 单独清空当前题库错题本
  resetCurrentBankWrongQuestions() {
    const bank = this.getCurrentBank();
    const bankName = this.getBankShortName(bank);

    this.showConfirm({
      title: '清空当前题库错题本',
      message: `确定要清空【${bankName}】的所有错题记录吗？\n所有错题记录与做错次数将被清零，已做对题目的记录和收藏不受任何影响。`,
      icon: 'i-x-circle',
      confirmText: '确认清空错题本',
      confirmClass: 'danger',
      onConfirm: async () => {
        if (!await this.guardBulkReset()) return;
        this._clearBankSaveTimer('_saveAnswersTimers', this.currentBankId);
        this._clearBankSaveTimer('_saveWrongTimers', this.currentBankId);
        this._clearBankSaveTimer('_saveCausesTimers', this.currentBankId);
        this.clearStealthState();

        const answers = this.getCurrentBankAnswers();
        const causes = this.getCurrentBankCauses();
        const wrongCounts = this.getCurrentBankWrongCounts();
        const ids = new Set([...Object.keys(wrongCounts), ...Object.keys(causes)]);
        for (const [id, rec] of Object.entries(answers)) {
          if ((rec?.answered && !rec.isCorrect) || rec?.wrongCount > 0) ids.add(id);
        }
        this.clearWrongEntries(ids);
        this.emit('wrong:cleared', { app: this, bankId: this.currentBankId, scope: 'wrong' });

        this.sessionRetriedMap = {};
        this.revealedRecordsMap = {};

        if (this.filterMode === 'wrong') {
          this.filterMode = 'all';
          this.currentIndex = 0;
          this.saveLastState();
          this.applyScopeAndRender();
        } else {
          this.renderCurrentQuestion();
          this.updateCompactProgress();
          this.updateDynamicDock();
        }

        if (this.dom.sheetFullscreenOverlay && this.dom.sheetFullscreenOverlay.classList.contains('open')) {
          this.renderSheetTiles();
        }
        this.showToast(`已成功清空【${bankName}】的全部错题记录`);
      }
    });
  }

  openResetModal() {
    this.dom.resetModal.classList.add('open');
  }
  closeResetModal() {
    this.dom.resetModal.classList.remove('open');
  }
}, {
  inputs: '_pendingLessons _practiceContext _practiceOptionOrderCache banks currentBankId currentList dom' + ' ' +
    'examSession isDesktopShortcuts sheetFilter',
  state: '_compactProgressCache _retryMistap _settingsOrigin _sheetRenderMeta _tileHoverTimer _twinExpanded' + ' ' +
    'currentChapterId currentIndex currentPlaylistId currentSectionId filterMode multiTempSelection' + ' ' +
    'revealedRecordsMap sessionRetriedMap sheetGroupByChapter sheetViewMode',
  elements: 'bankDrawerOverlay banksTabList closeSettingsDrawerBtn closeSheetFullscreenBtn compactProgressBar' + ' ' +
    'compactProgressText quickAllBtn resetModal settingsDrawerOverlay sheetFilterPills' + ' ' +
    'sheetFullscreenOverlay sheetFullscreenScopeTip sheetModeHeatmapBtn sheetModeStandardBtn' + ' ' +
    'sheetSearchInput sheetTileGrid sheetTilePreviewPopover statsCorrectNum statsStarNum' + ' ' +
    'statsUnansweredNum statsWrongNum treeChaptersList',
  services: '_clearBankSaveTimer applyScopeAndRender calcChapterBlindspotStats cancelPracticeAdvance' + ' ' +
    'clearAutoAdvanceTimers clearQuestionWrongRecord clearStealthState clearWrongEntries emit' + ' ' +
    'endLessonSession endPracticeRound escapeHtml flushSaveBankAnswers getBankQuestionCount' + ' ' +
    'getBankShortName getCurrentBank getCurrentBankAnswers getCurrentBankCauses getCurrentBankFavorites' + ' ' +
    'getCurrentBankWrongCounts getCurrentQuestion getQuestionWrongCount guardBulkReset initSherpaVoiceUI' + ' ' +
    'renderCurrentQuestion resetSheetSearch saveLastState showConfirm showToast switchBank' + ' ' +
    'syncContentFontButtons syncSheetStatusBar syncSpeechRateButtons updateDrawerFades updateDynamicDock' + ' ' +
    'updateOrientationButton updateThemeButton'
});
