// [分片→app.js] 渲染当前题目、选项点击与多选提交、判分反馈、收藏、自动切题（答题主流程）｜只改分片；改完 npm run build:app
QuizFeatures.define(class QuestionRenderAnswer {
  // ================= 渲染题目卡片 =================
  // 英语题干自适应字号：按题目长度分档微调，短题用大字更饱满、长题略缩小，
  // 减少换行行数与贴屏边的单词，让文本块和屏幕宽度协调（档差收敛，观感不夸张）。
  // 题目字号自适应：中英文统一交由 --content-font-scale 变量与响应式 CSS 驱动，消除内联死值干扰
  fitQuestionFontSize(el) {
    if (!el) return;
    el.style.fontSize = '';
  }

  /**
   * 渲染解析摘要栏中的「你的选择」：按当前选项展示视图映射字母，背题/未答时隐藏，仅标记生疏且无选项时明确提示。
   * @param {Object|null} record 当前题目的答题记录
   * @param {Object|null} optView 当前题目的选项展示映射视图
   */
  renderUserAnswerSummary(record, optView) {
    const wrap = (this.dom && this.dom.userAnswerWrap) || document.getElementById('user-answer-wrap');
    const txt = (this.dom && this.dom.userAnswerText) || document.getElementById('user-answer-text');
    if (!wrap || !txt) return;

    const resetClasses = () => {
      if (wrap.classList && typeof wrap.classList.remove === 'function') {
        wrap.classList.remove('is-correct', 'is-wrong', 'is-empty');
      }
    };

    if (this.isReciteMode || !record || !record.answered) {
      resetClasses();
      txt.textContent = '';
      wrap.style.display = 'none';
      return;
    }

    const rawKeys = Array.from(this.extractAnswerKeySet(record.selected))
      .filter(k => k && !/^RP_/i.test(String(k)));
    const mappedKeys = rawKeys.map(k => (
      optView && optView.origToDisplay && optView.origToDisplay[k]
        ? optView.origToDisplay[k]
        : k
    ));
    const displaySelected = Array.from(new Set(mappedKeys)).sort().join('');

    resetClasses();
    wrap.style.display = 'inline-flex';
    if (displaySelected) {
      txt.textContent = displaySelected;
      if (wrap.classList && typeof wrap.classList.add === 'function') {
        wrap.classList.add(record.isCorrect ? 'is-correct' : 'is-wrong');
      }
    } else {
      txt.textContent = record.confidence === 'unfamiliar' ? '未作答（标记生疏）' : '未记录';
      if (wrap.classList && typeof wrap.classList.add === 'function') {
        wrap.classList.add('is-empty');
      }
    }
  }

  /**
   * 同步更新「隐藏/显示答题记录」菜单按钮、主界面醒目状态横幅及工具按钮指示状态。
   * @param {boolean} hasHistory 当前题目是否存在已答历史记录
   * @param {boolean} shouldHide 当前题目是否处于隐藏历史记录状态
   */
  updateHideRecordsUI(hasHistory, shouldHide) {
    const isGlobalHide = Boolean(!this.isReciteMode && this.filterMode !== 'wrong' && this.hideRecordsMode);

    if (this.dom.toggleHideRecordsBtn) {
      if (this.isReciteMode) {
        this.dom.toggleHideRecordsBtn.style.display = 'none';
      } else if (this.hideRecordsMode || hasHistory || this.filterMode === 'wrong') {
        this.dom.toggleHideRecordsBtn.style.display = 'inline-flex';
        if (this.filterMode === 'wrong') {
          if (!this.showAllWrongRecords) {
            this.dom.toggleHideRecordsBtn.classList.add('active');
            if (this.dom.hideRecordsIcon) this.dom.hideRecordsIcon.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-eye"></use></svg>';
            if (this.dom.hideRecordsText) this.dom.hideRecordsText.textContent = '显示全部记录';
            this.dom.toggleHideRecordsBtn.title = '点击显示所有错题的上次作答选项与详细解析';
          } else {
            this.dom.toggleHideRecordsBtn.classList.remove('active');
            if (this.dom.hideRecordsIcon) this.dom.hideRecordsIcon.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-eye-off"></use></svg>';
            if (this.dom.hideRecordsText) this.dom.hideRecordsText.textContent = '隐藏全部记录';
            this.dom.toggleHideRecordsBtn.title = '点击隐藏所有错题的答题记录，重新练习';
          }
        } else if (this.hideRecordsMode) {
          this.dom.toggleHideRecordsBtn.classList.add('active');
          if (this.dom.hideRecordsIcon) this.dom.hideRecordsIcon.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-eye"></use></svg>';
          if (this.dom.hideRecordsText) this.dom.hideRecordsText.textContent = '显示全部记录';
          this.dom.toggleHideRecordsBtn.title = '当前已全局隐藏答题记录，点击恢复显示';
        } else {
          this.dom.toggleHideRecordsBtn.classList.remove('active');
          if (this.dom.hideRecordsIcon) this.dom.hideRecordsIcon.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-eye-off"></use></svg>';
          if (this.dom.hideRecordsText) this.dom.hideRecordsText.textContent = '隐藏记录';
          this.dom.toggleHideRecordsBtn.title = '点击隐藏答题记录重新练习';
        }
      } else {
        this.dom.toggleHideRecordsBtn.style.display = 'none';
      }
    }

    if (this.dom.hideRecordsBanner) {
      this.dom.hideRecordsBanner.style.display = isGlobalHide ? 'flex' : 'none';
      if (isGlobalHide && this.dom.hideRecordsBannerMsg) {
        this.dom.hideRecordsBannerMsg.textContent = (hasHistory && shouldHide)
          ? '已开启「隐藏答题记录」模式：本题已有历史作答记录（已隐藏）'
          : '已开启「隐藏答题记录」模式：历史作答选项与解析均已隐藏';
      }
    }

    if (this.dom.questionMoreBtn && this.dom.questionMoreBtn.classList) {
      this.dom.questionMoreBtn.classList.toggle('has-hide-records', Boolean(!this.isReciteMode && this.hideRecordsMode));
    }
  }

  renderPracticeQuestionNumber(number) {
    const total = this.currentList.length;
    if (this.dom.idxTag) this.dom.idxTag.textContent = `第 ${number} / ${total} 题`;
    if (this.dom.practiceShortNumber) this.dom.practiceShortNumber.textContent = `${number}/${total}`;
    const sheetButton = this.dom.openSheetViewBtn;
    const sheetProgress = document.getElementById('dock-sheet-progress');
    if (sheetProgress) {
      sheetProgress.textContent = `${number}/${total}`;
      // 桌面按总题数预留最大读数，跨越十进位时保持标签位置。
      sheetProgress.style?.setProperty?.('--sheet-number-width', (String(total).length * 2 + 1) + 'ch');
    }
    if (sheetButton) {
      sheetButton.setAttribute('aria-label', `答题卡，当前第 ${number} 题，共 ${total} 题`);
      sheetButton.title = `打开答题卡 · ${number}/${total}`;
    }
    const toolbar = document.getElementById('practice-toolbars');
    if (toolbar && toolbar.style && typeof toolbar.style.setProperty === 'function') {
      const pct = total > 0 ? Math.min(100, Math.max(0, (number / total) * 100)) : 0;
      toolbar.style.setProperty('--v5-progress', pct.toFixed(2) + '%');
    }
  }

  renderCurrentQuestion({ preserveScroll = false } = {}) {
    const scrollPositions = preserveScroll ? this.capturePracticeScroll() : null;
    if (typeof this.flushInlineNoteDraft === 'function') {
      this.flushInlineNoteDraft();
    }
    this.beginPracticeDisplay();
    this.emit('question:beforeRender', { app: this, question: this.getCurrentQuestion() });
    if (!preserveScroll) this.resetCardScroll();
    this.reciteRevealedKeys = {};
    // 无朗读时不调用原生语音桥，仍允许停止在线语音等待中的请求。
    if (this.speaking || this.speechSafetyTimer || this.$static.USE_EDGE_TTS) this.stopSpeaking();
    // 重渲染前无条件清空文本选区与汉译卡，消灭任何残留的僵尸选区
    this.clearTextSelection();
    this.hideTextTransCard();
    this._textSelDismissAt = 0;
    this._textSelEverActive = false;
    const q = this.getCurrentQuestion();
    if (this.dom.practiceQuestionMeta) this.dom.practiceQuestionMeta.hidden = !q;
    if (this.dom.practiceMore) this.dom.practiceMore.hidden = !q;
    if (this.dom.practiceOriginalNumber) this.dom.practiceOriginalNumber.hidden = true;
    if (this.dom.practiceStealthTag) {
      this.dom.practiceStealthTag.hidden = !q || !this._activeStealthQuestion ||
        String(this._activeStealthQuestion.id) !== String(q.id);
    }
    this.renderRevisionBadge?.(q);
    this._tool?.('lesson-bar')?.replaceChildren();
    if (this.dom.questionTitle) this.dom.questionTitle.hidden=false;
    this.dom.optionsList?.classList?.remove('listen-cover');
    if (q) {
      if (typeof this.syncPinnedImageForQuestion === 'function') {
        this.syncPinnedImageForQuestion(`${this.currentBankId}_${q.id}`, false);
      }
      // 标准渲染接管钩子：允许背诵卡等扩展接管非选择题渲染
      const renderState = this.runHook('question:renderOverride', { handled: false, app: this, question: q }, { app: this, question: q });
      if (renderState && renderState.handled) {
        this.syncStudyFeedback();
        this.updateDynamicDock();
        this.emit('question:rendered', { app: this, question: q, overridden: true });
        return;
      }
    }
    if (!q) {
      if (typeof this.unpinQuestionImage === 'function') this.unpinQuestionImage();
      this.updateHideRecordsUI(false, false);
      this.dom.cardContainer.style.display = 'none';
      this.dom.emptyState.style.display = 'block';




      if (this.filterMode === 'playlist') {
        const pl = (this.getBankPlaylists() || []).find(p => p.id === this.currentPlaylistId);
        const plName = pl ? pl.name : '该题单';
        this.dom.emptyState.innerHTML = `
          <h3>题单【${this.escapeHtml(plName)}】暂无题目</h3>
          <p style="margin-top:6px; color: var(--ink-3);">做题时点击题目顶部的「题单」按钮，即可将题目加入此题单。</p>
          <button id="empty-back-all-btn" class="primary-btn" style="margin-top:14px;">返回全部题目练习</button>
        `;
        const btn = document.getElementById('empty-back-all-btn');
        if (btn) btn.addEventListener('click', () => this.setFilter('all'));
      } else
      if (this.filterMode === 'wrong') {
        this.dom.emptyState.innerHTML = `
          <h3>当前没有错题</h3>
          <p style="margin-top:6px; color: var(--ink-3);">当前练习范围内所有错题均已被攻克。</p>
          <button id="empty-back-all-btn" class="primary-btn" style="margin-top:14px;">返回全部题目练习</button>
        `;
        const btn = document.getElementById('empty-back-all-btn');
        if (btn) {
          btn.addEventListener('click', () => {
            this.setFilter('all');
          });
        }
      } else if (this.filterMode === 'favorite') {
        this.dom.emptyState.innerHTML = `
          <h3>暂无收藏题目</h3>
          <p style="margin-top:6px; color: var(--ink-3);">做题时点击题目上方的“收藏”按钮，即可加入收藏本复习。</p>
          <button id="empty-back-all-btn" class="primary-btn" style="margin-top:14px;">返回全部题目练习</button>
        `;
        const btn = document.getElementById('empty-back-all-btn');
        if (btn) {
          btn.addEventListener('click', () => {
            this.setFilter('all');
          });
        }
      } else {
        this.dom.emptyState.innerHTML = `
          <h3>暂无题目数据</h3>
          <p style="margin-top:6px; color: var(--ink-3);">该章节暂无相关题目，请切换其他章节。</p>
          <button id="empty-switch-scope-btn" class="primary-btn" style="margin-top:14px;">切换其他章节</button>
        `;
        const btn = document.getElementById('empty-switch-scope-btn');
        if (btn) {
          btn.addEventListener('click', () => {
            this.openBankDrawer();
          });
        }
      }
      this.dom.prevBtn.disabled = true;
      this.dom.nextBtn.disabled = true;
      this.renderPracticeQuestionNumber(0);
      const emptyCIdx = document.getElementById('corner-idx-text');
      if (emptyCIdx) emptyCIdx.textContent = '0/0';
      const emptyCPrev = document.getElementById('corner-prev-btn');
      if (emptyCPrev) emptyCPrev.disabled = true;
      const emptyCNext = document.getElementById('corner-next-btn');
      if (emptyCNext) emptyCNext.disabled = true;
      return;
    }

    this.dom.cardContainer.style.display = '';
    this.dom.emptyState.style.display = 'none';
    if (this.dom.optionsList) this.dom.optionsList.style.display = '';

    this.dom.prevBtn.disabled = this.currentIndex === 0;
    this.dom.nextBtn.disabled = this.currentIndex === this.currentList.length - 1;

    // 题型标签与序号（缺省 type 按是否多选派生，支持不定项）
    const typeNames = { single: '单选题', multiple: '多选题', judge: '判断题', indefinite: '不定项' };
    const displayTypeKey = q.type || (this.isMultipleQuestion(q) ? 'multiple' : 'single');
    this.dom.cardContainer?.classList.toggle('has-multiple-answers', this.isMultipleQuestion(q) || q.type === 'indefinite');
    this.dom.typeTag.textContent = typeNames[displayTypeKey] || (this.isMultipleQuestion(q) ? '多选题' : '单选题');
    this.renderPracticeQuestionNumber(this.currentIndex + 1);
    const cIdxText = document.getElementById('corner-idx-text');
    if (cIdxText) cIdxText.textContent = `${this.currentIndex + 1}/${this.currentList.length}`;
    const cPrevBtn = document.getElementById('corner-prev-btn');
    if (cPrevBtn) cPrevBtn.disabled = this.currentIndex === 0;
    const cNextBtn = document.getElementById('corner-next-btn');
    if (cNextBtn) cNextBtn.disabled = this.currentIndex === this.currentList.length - 1;

    const wrongCount = this.getQuestionWrongCount(q.id);

    // 收藏状态回显
    const favorites = this.getCurrentBankFavorites();
    const isFav = favorites[q.id] === true;
    this.dom.questionFavBtn.classList.toggle('is-fav', isFav);
    if (this.dom.favIcon) {
      this.dom.favIcon.innerHTML = isFav
        ? '<svg class="ic" aria-hidden="true"><use href="#i-star-fill"></use></svg>'
        : '<svg class="ic" aria-hidden="true"><use href="#i-star"></use></svg>';
    }
    if (this.dom.favText) this.dom.favText.textContent = isFav ? '已收藏' : '收藏';
    this.syncPracticeReadingDesk();

    // 📝 笔记状态回显：有笔记时按钮高亮并显示「已笔记」
    const note = this.getQuestionNote(q.id);
    if (this.dom.questionNoteBtn) {
      this.dom.questionNoteBtn.classList.toggle('active', Boolean(note));
      this.dom.questionNoteBtn.title = note ? '查看或编辑本题笔记' : '为本题记录个人笔记';
    }
    if (this.dom.noteText) this.dom.noteText.textContent = note ? '已笔记' : '打字笔记';

    // 🔊 轮机英语：显示英文题干朗读按钮
    if (this.dom.speakStemBtn) {
      this.dom.speakStemBtn.style.display = q.translation ? 'inline-flex' : 'none';
    }

    // 题干富文本与智能填空下划线高亮
    this.dom.questionTitle.innerHTML = this.formatQuestionStem(this.readingText(q));
    this.fitQuestionFontSize(this.dom.questionTitle);
    this.setupImageFallbacks(this.dom.questionTitle);

    // 选项列表构建与历史答题记录隐藏/重练判断
    const answers = this.getCurrentBankAnswers();
    const realRecord = answers[q.id];
    const shouldHide = this.isQuestionRecordHidden(q.id);
    const hasHistory = Boolean(realRecord && realRecord.answered);
    const isAnsweredOrRecite = Boolean(this.isReciteMode || (hasHistory && !shouldHide));

    // 英语题库专属：题目汉译卡 —— 仅在答完题或背题模式下展示于题目下方，并支持用户随时隐藏
    if (q.translation && this.dom.stemTransBox && this.dom.toggleStemTransBtn) {
      const transCard = this.dom.stemTransBox.querySelector('.stem-trans-card');
      this.dom.toggleStemTransBtn.style.display = 'inline-flex';
      this.dom.toggleStemTransBtn.classList.toggle('active', this.showEnglishTranslation);

      if (isAnsweredOrRecite) {
        this.dom.stemTransText.innerHTML = this.formatAnswerTranslation(q.translation);
        if (this.dom.stemTransBadge) this.dom.stemTransBadge.textContent = '题目汉译';
        if (transCard) transCard.classList.add('is-answer');
        this.dom.stemTransBox.style.display = this.showEnglishTranslation ? 'flex' : 'none';
      } else {
        this.dom.stemTransText.textContent = '';
        if (transCard) transCard.classList.remove('is-answer');
        this.dom.stemTransBox.style.display = 'none';
      }
    } else {
      if (this.dom.toggleStemTransBtn) this.dom.toggleStemTransBtn.style.display = 'none';
      if (this.dom.stemTransBox) this.dom.stemTransBox.style.display = 'none';
    }

    // 背题模式下“选项汉译隐藏/显示”工具项：仅在背题模式且当前题存在选项汉译或属于英语题库时展示于「工具」菜单
    if (this.dom.toggleReciteOptTransBtn) {
      const hasOptTrans = Boolean(
        q.optionTranslations &&
        typeof q.optionTranslations === 'object' &&
        Object.values(q.optionTranslations).some(v => typeof v === 'string' && v.trim())
      );
      const curBankForTrans = this.getCurrentBank ? this.getCurrentBank() : null;
      const isEngBank = Boolean(curBankForTrans && (curBankForTrans.isEnglish || /英语|english/i.test(curBankForTrans.name || '')));
      const showReciteOptTransTool = Boolean(this.isReciteMode && (hasOptTrans || isEngBank));
      this.dom.toggleReciteOptTransBtn.style.display = showReciteOptTransTool ? 'inline-flex' : 'none';
      this.dom.toggleReciteOptTransBtn.classList.toggle('active', Boolean(this.hideReciteOptionTrans));
      if (this.dom.reciteOptTransText) {
        this.dom.reciteOptTransText.textContent = '选项汉译: ' + (this.hideReciteOptionTrans ? '隐藏' : '显示');
      }
      if (this.dom.reciteOptTransIcon) {
        this.dom.reciteOptTransIcon.innerHTML = this.hideReciteOptionTrans
          ? '<svg class="ic" aria-hidden="true"><use href="#i-eye-off"></use></svg>'
          : '<svg class="ic" aria-hidden="true"><use href="#i-eye"></use></svg>';
      }
    }

    // 一键隐藏/显示之前记录按钮、横幅与工具按钮指示同步
    this.updateHideRecordsUI(hasHistory, shouldHide);

    // 单独清除错题按钮与重做按钮显隐
    if (this.dom.clearWrongBtn) {
      const isWrongItem = (realRecord && realRecord.answered && !realRecord.isCorrect) || wrongCount > 0;
      this.dom.clearWrongBtn.style.display = (!this.isReciteMode && isWrongItem) ? 'inline-flex' : 'none';
    }
    if (this.dom.redoSingleBtn) {
      this.dom.redoSingleBtn.style.display = this.isReciteMode ? 'none' : 'inline-flex';
    }

    // 决定实际呈现在视图中的做题状态（隐藏时为全新未答状态）
    const record = shouldHide ? { selected: '', answered: false, isCorrect: false } : (realRecord || { selected: '', answered: false, isCorrect: false });
    const optView = this.getQuestionDisplayView(q);
    const validOptions = optView.options;
    const canonicalAns = this.resolveCanonicalAnswerKeys(q);
    const ansSet = this.extractAnswerKeySet(canonicalAns || q.answer);
    const selSet = this.extractAnswerKeySet(record.selected);

    // 采用文档片段 (DocumentFragment) 一次性注入，杜绝逐个追加引发的卡顿
    const fragment = document.createDocumentFragment();
    validOptions.forEach(opt => {
      const origKey = opt.origKey;
      const displayKey = opt.displayKey;
      const item = document.createElement('div');
      item.className = 'option-item';
      item.dataset.key = origKey;

      const isMulti = this.isMultipleQuestion(q) || q.type === 'indefinite';

      let isUserPicked = false;
      if (this.isReciteMode) {
        // 背题模式：锁定所有选项，直接高亮正确答案
        item.classList.add('locked');
        if (ansSet.has(origKey)) {
          item.classList.add('correct');
        }
      } else if (record.answered) {
        item.classList.add('locked');
        const isUserSelected = selSet.has(origKey);
        const isCorrectOption = ansSet.has(origKey);
        if (isUserSelected) {
          isUserPicked = true;
          item.classList.add('user-selected');
        }

        if (isUserSelected && isCorrectOption) {
          item.classList.add('correct');
        } else if (isUserSelected && !isCorrectOption) {
          item.classList.add('wrong');
        } else if (!isUserSelected && isCorrectOption) {
          item.classList.add('correct');
          if (isMulti) item.classList.add('missed');
          else if (!record.isCorrect) {
            item.classList.add('correct-pulse');
          }
        }
      } else if (isMulti && this.multiTempSelection && this.multiTempSelection.includes(origKey)) {
        item.classList.add('selected');
      }

      // 英语题选项翻译：只在已出结果（答题后/背题模式）显示，做题中不剧透；背题模式下支持隐藏选项汉译
      let optTransHtml = '';
      const hideOptTransInRecite = Boolean(this.isReciteMode && this.hideReciteOptionTrans);
      if (isAnsweredOrRecite && !hideOptTransInRecite && q.optionTranslations) {
        const optTrans = q.optionTranslations[origKey] || '';
        if (optTrans) optTransHtml = `<div class="option-translation">${this.escapeHtml(optTrans)}</div>`;
      }
      const isCorrectOpt = ansSet.has(origKey);
      const isClozeActive = Boolean(this.isReciteMode && this.reciteClozeMode && isCorrectOpt && !this.reciteRevealedKeys[origKey]);

      const safeDispKey = this.escapeHtml(displayKey);
      const label = !this.isReciteMode && record.answered
        ? this.practiceOptionResult(isUserPicked, isCorrectOpt) : '';
      const userBadgeHtml = !this.isReciteMode && record.answered && !isUserPicked && isCorrectOpt
        ? (isMulti ? '<span class="option-result option-missed-badge">漏选</span>'
                   : '<span class="option-result option-correct-badge">正确答案</span>')
        : label
        ? `<span class="option-result option-user-badge" aria-label="你的选择，错选">${label}</span>` : '';
      let optContentHtml = '';
      if (isClozeActive) {
        const plain = (opt.text || '').replace(/<[^>]*>/g, '').trim();
        let hintPrefix = '';
        if (/^[a-zA-Z]/.test(plain)) {
          const words = plain.split(/\s+/);
          hintPrefix = (words[0] || plain.slice(0, 4)) + ' ';
        } else {
          hintPrefix = plain.slice(0, 3);
        }
        optContentHtml = `
          <div class="option-key" data-shortcut="${safeDispKey}">${safeDispKey}</div>
          <div class="option-text rp-cloze-wrap" title="点击展开完整答案">
            <span class="rp-cloze-prefix">${this.escapeHtml(hintPrefix)}</span>
            <span class="rp-cloze-mask"><svg class="ic rp-cloze-ic" aria-hidden="true"><use href="#i-eye"></use></svg><span>点击揭示</span></span>
            <span class="rp-cloze-hidden" style="display:none;">${this.formatRichText(opt.text)}${optTransHtml}</span>
          </div>
        `;
      } else {
        optContentHtml = `
          <div class="option-key" data-shortcut="${safeDispKey}">${safeDispKey}</div>
          <div class="option-text">${this.formatRichText(isAnsweredOrRecite?opt.text:this.readingText(q,opt.text))}${optTransHtml}</div>${userBadgeHtml}
        `;
      }
      item.innerHTML = optContentHtml;
      this.setupImageFallbacks(item);

      if (this.isReciteMode && this.reciteClozeMode && isCorrectOpt) {
        item.classList.add('rp-cloze-item');
        item.addEventListener('click', () => {
          if (this.reciteRevealedKeys[origKey]) return;
          this.reciteRevealedKeys[origKey] = true;
          const mask = item.querySelector('.rp-cloze-mask');
          const hidden = item.querySelector('.rp-cloze-hidden');
          const prefix = item.querySelector('.rp-cloze-prefix');
          if (mask && hidden) {
            mask.remove();
            if (prefix) prefix.remove();
            hidden.style.display = '';
            item.classList.add('rp-cloze-revealed');
          }
        });
      }

      if (!this.isReciteMode && !record.answered) {
        const display = this._practiceDisplay;
        item.addEventListener('click', e => {
          if (display !== this._practiceDisplay || e.target?.closest?.('img, a, button') ||
              this.hasActiveTextSelection() || document.body.classList.contains('ink-active')) return;
          this.handleOptionClick(origKey);
        });
      }

      fragment.appendChild(item);
    });

    this.applyQuestionOptionsLayout(this.dom.optionsList, q, validOptions);

    this.dom.optionsList.innerHTML = '';
    this.dom.optionsList.appendChild(fragment);

    // 若从搜索结果跳入本题，高亮命中的搜索关键词（单次生效，切题/重渲染后自动清除）
    if (this._pendingSearchHighlight && String(q.id) === String(this._pendingSearchHighlight.qid)) {
      const hlTokens = this._pendingSearchHighlight.tokens;
      this._pendingSearchHighlight = null;
      if (typeof this.applySearchHighlightToElement === 'function' && Array.isArray(hlTokens) && hlTokens.length) {
        this.applySearchHighlightToElement(this.dom.questionTitle, hlTokens);
        this.applySearchHighlightToElement(this.dom.optionsList, hlTokens);
      }
    }

    // 多选题 / 不定项提交按钮
    if (!this.isReciteMode && (this.isMultipleQuestion(q) || q.type === 'indefinite') && !record.answered) {
      this.dom.submitBtnWrap.style.display = 'block';
      if (!this.multiTempSelection) this.multiTempSelection = [];
    } else {
      this.dom.submitBtnWrap.style.display = 'none';
      this.multiTempSelection = [];
    }

    this.syncPracticeTools(optView);
    this.dom.analysisPanel.classList.remove('is-correct-compact');
    // 解析面板
    if (this.isReciteMode) {
      this.dom.analysisPanel.classList.add('show');
      this.dom.resultBanner.className = 'result-banner is-recite';
      this.dom.resultBanner.innerHTML = `
        <div class="recite-banner-left">
          <svg class="ic" aria-hidden="true"><use href="#i-book-open"></use></svg>
          <span>考点直击 · 背题模式</span>
        </div>
      `;

      this.dom.correctAnswerText.textContent = optView.displayAnswer || q.answer;
      this.renderUserAnswerSummary(null, optView);
      this.renderAnalysisDetails(q);
      this.setAnalysisCollapsed(false);


    } else if (record.answered) {
      this.dom.analysisPanel.classList.add('show');
      if (record.isCorrect) {
        this.dom.resultBanner.className = 'result-banner is-correct';
        this.dom.resultBanner.textContent = '✓ 回答正确';
      } else {
        this.dom.resultBanner.className = 'result-banner is-wrong';

        this.renderWrongBanner(wrongCount);
      }
      this.dom.correctAnswerText.textContent = optView.displayAnswer || q.answer;
      this.renderUserAnswerSummary(record, optView);
      this.renderAnalysisDetails(q);
      this.applyPracticeAnalysisDefault(record.isCorrect);
      // 用户要求：回答完题禁止自动下滑，保持静止
    } else {
      this.renderUserAnswerSummary(null, optView);
      this.dom.analysisPanel.classList.remove('show');
      this.dom.analysisContentInner?.replaceChildren?.();
      this.dom.analysisPanel.querySelector?.('.analysis-ai-note-slot')?.replaceChildren?.();
      this.dom.correctAnswerText.textContent='';
      this.setAnalysisCollapsed(false);
      this._currentTwinPair = null;
      this._twinExpanded = false;
      this._currentRenderedTwinQKey = `${this.currentBankId}_${q.id}`;
      this.syncTwinToggleButton(false);
      if (this.dom.resultTwinWrap) {
        this.dom.resultTwinWrap.innerHTML = '';
        this.dom.resultTwinWrap.style.display = 'none';
      }
    }
    this.updateDynamicDock();

    // 按需水合题干/选项/解析中由 ShellImageStore 分离存储的无损原图
    if (window.ShellImageStore && typeof window.ShellImageStore.hydrateRoot === 'function') {
      window.ShellImageStore.hydrateRoot(this.dom.questionCard || this.dom.cardMainCol || document.body);
    }

    this.preloadNextQuestionImages();
    this.emit('question:rendered', { app: this, question: q, overridden: false });
    this.restorePracticeScroll(scrollPositions);
  }

  applyQuestionOptionsLayout(list, question, options) {
    const shortText = (option, max) => (option.text || '').replace(/<[^>]*>/g, '').trim().length <= max;
    const isJudgeLayout = (question.type === 'judge' || question.type === 'single')
      && options.length === 2 && options.every(option => shortText(option, 14));
    const isShortGrid = options.length >= 3 && options.length <= 4
      && options.every(option => !/<img\b|data:image\//i.test(option.text || '') && shortText(option, 20));
    list.classList.toggle('is-judge-options', isJudgeLayout);
    list.classList.toggle('short-options-grid', isShortGrid);
  }

  // P1-3：预加载下一题的图片（限 4 张，翻题时命中缓存零等待）
  preloadNextQuestionImages() {
    if (!this.currentList || !this.currentList.length) return;
    const next = this.currentList[this.currentIndex + 1];
    if (!next) return;
    if (!Array.isArray(this._preloadedQIds)) this._preloadedQIds = [];
    const preloadKey = `${this.currentBankId || ''}_${next.id}`;
    if (this._preloadedQIds.includes(preloadKey)) return;
    const hay = `${next.question || ''} ${next.analysis || ''} ${JSON.stringify(next.options || [])}`;
    const reg = /images\/([^"'\s>\\]+\.(?:png|jpe?g|gif|webp))/gi;
    let m, n = 0;
    while ((m = reg.exec(hay)) !== null && n < 4) {
      const im = new Image();
      im.src = 'images/' + m[1];
      n++;
    }
    this._preloadedQIds.push(preloadKey);
    if (this._preloadedQIds.length > 200) this._preloadedQIds.splice(0, 100);
  }

  // 切换收藏状态
  toggleCurrentFavorite() {
    const q = this.getCurrentQuestion();
    if (!q) return;

    const favorites = this.getCurrentBankFavorites();
    this.recordSyncMutation('favorites', q.id, Boolean(favorites[q.id]));
    if (favorites[q.id]) {
      delete favorites[q.id];
    } else {
      favorites[q.id] = true;
    }
    this.saveBankFavorites();

    const isFav = favorites[q.id] === true;
    this.dom.questionFavBtn.classList.toggle('is-fav', isFav);
    if (this.dom.favIcon) {
      this.dom.favIcon.innerHTML = isFav
        ? '<svg class="ic" aria-hidden="true"><use href="#i-star-fill"></use></svg>'
        : '<svg class="ic" aria-hidden="true"><use href="#i-star"></use></svg>';
    }
    if (this.dom.favText) this.dom.favText.textContent = isFav ? '已收藏' : '收藏';
    this.syncPracticeReadingDesk();

    // 同步刷新本组读数带中的收藏计数与动态底栏
    this.updateCompactProgress();
    this.updateDynamicDock();
    if (isFav) this.pulseFavoriteFeedback();

    // 局部更新答题卡对应的格子样式
    if (this.dom.sheetFullscreenOverlay.classList.contains('open')) {
      this.updateSheetTileInPlace(this.currentIndex);
    }
  }

  // ⭐ 高性能即时作答：就地 DOM 更新，消灭全卡片重绘的卡顿感
  // 划词朗读中（存在未收起的文本选区）长按/拖选选项不应触发作答；
  // 触摸收起选区后的短暂窗口内同样拦截（系统清空选区先于 click 派发）
  hasActiveTextSelection() {
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel && !sel.isCollapsed && String(sel).replace(/\s+/g, '').length > 0) return true;
    if (this._textSelDismissAt && Date.now() - this._textSelDismissAt < 450) {
      return Date.now() - (this._lastTouchAt || 0) < 600;
    }
    return false;
  }

  renderWrongBanner(wrongCount) {
    const count = wrongCount > 0
      ? `<span class="practice-result-count"><span class="result-full">累计错</span><span class="result-short" aria-hidden="true">第</span> ${wrongCount} 次</span>`
      : '';
    this.dom.resultBanner.innerHTML = `<svg class="ic practice-result-status" aria-hidden="true"><use href="#i-x-circle"></use></svg><span><span class="practice-result-status"><span class="result-full">回答错误</span><span class="result-short" aria-hidden="true">答错</span></span>${count}</span>`;
  }

  handleOptionClick(key) {
    this.processPracticeInput(key, false);
  }

  submitMultipleChoice() {
    this.processPracticeInput(null, true);
  }

  processPracticeInput(key, confirmMulti) {
    if (this._recallHidden || this._listenCovered) return;
    if (this.isReciteMode || this.examSession || this._submittingPractice || this._visitBusy) return;
    const q = this.getCurrentQuestion();
    const bankId = this.currentBankId;
    if (!q) return;
    const isMultiple = this.isMultipleQuestion(q) || q.type === 'indefinite';
    if (!isMultiple && (confirmMulti || (q.type && !['single', 'judge'].includes(q.type)))) return;
    const answers = this.getCurrentBankAnswers();
    const previous = answers[q.id];
    if (!this.isQuestionRecordHidden(q.id) &&
        (previous?.answered || this.dom.optionsList?.querySelector('.option-item.locked'))) return;

    if (!confirmMulti) {
      this.clearTextSelection();
      this.hideTextTransCard();
      this._textSelDismissAt = 0;
      this._textSelEverActive = false;
    }
    if (isMultiple && !confirmMulti) {
      if (!this.multiTempSelection) this.multiTempSelection = [];
      const idx = this.multiTempSelection.indexOf(key);
      if (idx > -1) {
        this.multiTempSelection.splice(idx, 1);
      } else {
        this.multiTempSelection.push(key);
      }
      this.multiTempSelection.sort();

      // 就地更新选中状态
      const optionElements = this.dom.optionsList.querySelectorAll('.option-item');
      optionElements.forEach(item => {
        const itemKey = item.dataset.key;
        item.classList.toggle('selected', this.multiTempSelection.includes(itemKey));
      });
      this.updateMultiSummary(this.dom.multiSubmitBtn, this.multiTempSelection, this.getQuestionDisplayView(q));
      return;
    }
    const selected = isMultiple ? this.normalizeAnswerKeys(this.multiTempSelection || []) : key;
    if (!selected) {
      if (isMultiple) this.showToast('请至少选择一个选项后再提交');
      return;
    }

    this._submittingPractice = true;
    try {
      const correct = this.resolveCanonicalAnswerKeys(q) || this.normalizeAnswerKeys(q.answer);
      const isCorrect = Boolean(correct && this.normalizeAnswerKeys(selected) === correct);
      const priorWrong = this.getQuestionWrongCount(q.id);
      const wasWrong = this.filterMode === 'wrong' || priorWrong > 0;
      this.sessionRetriedMap[q.id] = true;
      if (this.revealedRecordsMap) delete this.revealedRecordsMap[q.id];
      const wrongCount = isCorrect ? priorWrong : this.incrementQuestionWrongCount(q.id);
      answers[q.id] = Object.assign({}, typeof previous === 'object' ? previous : {}, {
        selected, answered: true, isCorrect, wrongCount, updatedAt: Date.now()
      });
      this.multiTempSelection = [];
      this.submitStudyAttempt(q, answers[q.id], priorWrong);
      this.saveBankAnswers(bankId, { previous, current: answers[q.id] });
      this.recordDailyStat(isCorrect);
      this.finishPracticeAnswer({ app: this, bankId, question: q, selected, isCorrect, wrongCount, wasWrong, isMultiple, previous, current: answers[q.id] }, correct);
    } finally {
      this._submittingPractice = false;
    }
  }

  finishPracticeAnswer(result, correct) {
    const { question: q, isCorrect, wrongCount, isMultiple } = result;
    // 先处理隐形考官状态（必须在 renderCurrentQuestion 之前清空 _activeStealthQuestion，否则会被重绘回未答态）
    if (this._activeStealthQuestion && String(this._activeStealthQuestion.id) === String(q.id)) {
      this.evaluateStealthTest(isCorrect);
    }

    if (isMultiple) {
      if (isCorrect && (this.filterMode === 'wrong' || wrongCount > 0)) {
        this.showToast(this.filterMode === 'wrong' ? '回答正确，可在「更多」里移出错题' : '回答正确');
      }
      this.renderCurrentQuestion({ preserveScroll: true });
    } else {
      this.renderSingleFeedback(result, correct);
    }
    if (this.filterMode === 'wrong') {
      this.recomputeWrongFilterStats();
      this.renderWrongCauseFilterBar();
    }
    this.updateCompactProgress(result.previous !== undefined && result.current ? { delta: { previous: result.previous, current: result.current } } : null);
    if (!isMultiple) this.updateDynamicDock();
    if (this.dom.sheetFullscreenOverlay.classList.contains('open')) {
      this.updateSheetTileInPlace(this.currentIndex);
    }
    if (!isMultiple) this.syncPracticeTools();
    this.schedulePracticeAdvance(result);
    this.emit('answer:submitted', result);
  }

  schedulePracticeAdvance({ bankId, question, isCorrect }) {
    this.cancelPracticeAdvance();
    if (!isCorrect || !(this._roundPrefs?.autoNext ?? this.autoNextCorrect)) return;
    const round=this.activePracticeRound() || (this.filterMode==='wrong' && this._wrongRound?.list===this.currentList ? this._wrongRound : null);
    if (round && round.done.size===this.currentList.length) return;
    const delay = 900;
    const display = this._practiceDisplay;
    this.showAdvanceProgress(delay);
    const list = this.currentList;
    this._practiceAdvanceTimer = setTimeout(() => {
      if (display !== this._practiceDisplay) return;
      this.cancelPracticeAdvance();
      if (document.hidden || this.currentBankId !== bankId || this.currentList !== list || this.getCurrentQuestion() !== question ||
          !(this._roundPrefs?.autoNext ?? this.autoNextCorrect) ||
          this.isReciteMode || this.examSession || this.isAnyModalOrDrawerOpen()) return;
      if (this.currentIndex < list.length - 1 || this._viewingStealthQuestion) this.navigate(1);
      else this.showToast('🎉 本组题目已全部刷完！');
    }, delay);
  }

  cancelPracticeAdvance() {
    if (this._advanceFrame != null) cancelAnimationFrame(this._advanceFrame);
    this._advanceFrame = null;
    if (this._advanceBar) this._advanceBar.hidden = true;
    this._advanceButtons?.forEach(button => button.classList.remove('is-auto-advancing'));
    this._advanceButtons = null;
    clearTimeout(this._practiceAdvanceTimer);
    this._practiceAdvanceTimer = null;
  }

  practiceOptionResult(picked, correct) {
    return picked && !correct ? '× 错选' : '';
  }

  renderSingleFeedback({ question: q, selected: key, isCorrect, wrongCount }, correct) {
    const correctAnsSet = this.extractAnswerKeySet(correct);
    // 就地将各选项标色并锁定，无缝展示答案与动效
    // 注意：不能加 pointer-events:none——那会连长按选词/选项图片放大一起禁掉，
    // 重复点击由 processPracticeInput 拦截，保留选词和图片放大。
    const optionElements = this.dom.optionsList.querySelectorAll('.option-item');
    optionElements.forEach(item => {
      item.classList.add('locked');
      const itemKey = String(item.dataset.key || '').toUpperCase();
      if (itemKey === String(key || '').toUpperCase()) {
        item.classList.add('user-selected');
        if (isCorrect) {
          item.classList.add('correct', 'sweep');
        } else {
          item.classList.add('wrong');
        }
      } else if (itemKey && correctAnsSet.has(itemKey)) {
        item.classList.add('correct');
        if (!isCorrect) {
          item.classList.add('correct-pulse');
        }
      }
      if (!isCorrect && correctAnsSet.has(itemKey) && item.appendChild) {
        const badge = document.createElement('span');
        badge.className = 'option-result option-correct-badge';
        badge.textContent = '正确答案';
        item.appendChild(badge);
      }
      const picked = itemKey === String(key || '').toUpperCase();
      const label = this.practiceOptionResult(picked, correctAnsSet.has(itemKey));
      if (label && typeof item.appendChild === 'function') {
        const badge = document.createElement('span');
        badge.className = 'option-result option-user-badge';
        badge.setAttribute('aria-label', '你的选择，错选');
        badge.textContent = label;
        item.appendChild(badge);
      }
    });

    // 先提交选项判定的一帧，再展开解析；移动端/鸿蒙直接同步提交，避免双帧延迟与二次重排。
    const display = this._practiceDisplay;
    const isMobilePerf = document.documentElement?.dataset?.perfTier === 'mobile';
    const showAnalysis = () => {
      const record = this.getCurrentBankAnswers()[q.id];
      if (this._practiceDisplay !== display || !record?.answered || this.isQuestionRecordHidden(q.id)) return;
      const detail = this.dom.analysisContent;
      if (detail && !isMobilePerf && !document.hidden && typeof requestAnimationFrame === 'function' &&
          !this.dom.analysisPanel.classList.contains('show')) {
        detail.classList.add('is-staging-detail');
        requestAnimationFrame(() => detail.classList.remove('is-staging-detail'));
      }
      this.renderAnalysisDetails(q);
      this.dom.analysisPanel.classList.add('show');
      this.applyPracticeAnalysisDefault(record.isCorrect);
    };
    if (isCorrect) {
      this.dom.resultBanner.className = 'result-banner is-correct';
      this.dom.resultBanner.textContent = '✓ 回答正确';
      if (this.filterMode === 'wrong' || wrongCount > 0) {
        this.showToast(this.filterMode === 'wrong' ? '回答正确！错题已保留，点击下方“清除此错题”可移出' : '回答正确');
      }
    } else {
      this.dom.resultBanner.className = 'result-banner is-wrong';
      this.renderWrongBanner(wrongCount);
    }
    const optView = this.getQuestionDisplayView(q);
    this.dom.correctAnswerText.textContent = optView.displayAnswer || q.answer;
    this.renderUserAnswerSummary(this.getCurrentBankAnswers()[q.id], optView);
    if (!isMobilePerf && typeof requestAnimationFrame === 'function' && !document.hidden && !this.dom.analysisPanel.classList.contains('show')) {
      requestAnimationFrame(() => requestAnimationFrame(showAnalysis));
    } else {
      showAnalysis();
    }
    // 用户要求：回答完题禁止自动下滑，保持视口静止

    // 答完题后在题目下方展开题目汉译（尊重用户隐藏偏好）
    if (q.translation && this.dom.stemTransText) {
      this.dom.stemTransText.innerHTML = this.formatAnswerTranslation(q.translation);
      if (this.dom.stemTransBadge) this.dom.stemTransBadge.textContent = '题目汉译';
      const transCard = this.dom.stemTransBox && this.dom.stemTransBox.querySelector('.stem-trans-card');
      if (transCard) transCard.classList.add('is-answer');
      if (this.dom.stemTransBox) {
        this.dom.stemTransBox.style.display = this.showEnglishTranslation ? 'flex' : 'none';
      }
    }

    // 就地补上各选项的中文翻译（若有）
    if (q.optionTranslations) {
      this.dom.optionsList.querySelectorAll('.option-item').forEach(itemEl => {
        if (itemEl.querySelector('.option-translation')) return;
        const t = q.optionTranslations[String(itemEl.dataset.key || '').toUpperCase()] || '';
        const textEl = itemEl.querySelector('.option-text');
        if (t && textEl) textEl.insertAdjacentHTML('beforeend', `<div class="option-translation">${this.escapeHtml(t)}</div>`);
      });
    }

    // 更新清除错题按钮
    if (this.dom.clearWrongBtn) {
      this.dom.clearWrongBtn.style.display = (!isCorrect || wrongCount > 0) ? 'inline-flex' : 'none';
    }

    // 更新一键隐藏记录按钮与醒目提示横幅（保留全局 hideRecordsMode 激活态）
    this.updateHideRecordsUI(true, this.isQuestionRecordHidden(q.id));
  }
}, {
  published: '_textSelDismissAt _textSelEverActive',
  inputs: '_activeStealthQuestion _advanceBar _lastTouchAt _listenCovered _practiceDisplay _recallHidden' + ' ' +
    '_roundPrefs _tool _viewingStealthQuestion _visitBusy _wrongRound autoNextCorrect currentBankId' + ' ' +
    'currentIndex currentList currentPlaylistId dom examSession filterMode hideReciteOptionTrans' + ' ' +
    'hideRecordsMode isReciteMode reciteClozeMode revealedRecordsMap sessionRetriedMap' + ' ' +
    'showAllWrongRecords showEnglishTranslation speaking speechSafetyTimer',
  state: '_advanceButtons _advanceFrame _currentRenderedTwinQKey _currentTwinPair _pendingSearchHighlight' + ' ' +
    '_practiceAdvanceTimer _preloadedQIds _submittingPractice _textSelDismissAt _textSelEverActive' + ' ' +
    '_twinExpanded multiTempSelection reciteRevealedKeys',
  elements: 'analysisContent analysisContentInner analysisPanel cardContainer cardMainCol clearWrongBtn' + ' ' +
    'correctAnswerText emptyState favIcon favText hideRecordsBanner hideRecordsBannerMsg hideRecordsIcon' + ' ' +
    'hideRecordsText idxTag multiSubmitBtn nextBtn noteText openSheetViewBtn optionsList practiceMore' + ' ' +
    'practiceOriginalNumber practiceQuestionMeta practiceShortNumber practiceStealthTag prevBtn' + ' ' +
    'questionCard questionFavBtn questionMoreBtn questionNoteBtn questionTitle reciteOptTransIcon' + ' ' +
    'reciteOptTransText redoSingleBtn resultBanner resultTwinWrap sheetFullscreenOverlay speakStemBtn' + ' ' +
    'stemTransBadge stemTransBox stemTransText submitBtnWrap toggleHideRecordsBtn toggleReciteOptTransBtn' + ' ' +
    'toggleStemTransBtn typeTag userAnswerText userAnswerWrap',
  services: 'activePracticeRound applyPracticeAnalysisDefault applySearchHighlightToElement beginPracticeDisplay' + ' ' +
    'capturePracticeScroll clearTextSelection emit escapeHtml evaluateStealthTest extractAnswerKeySet' + ' ' +
    'flushInlineNoteDraft formatAnswerTranslation formatQuestionStem formatRichText getBankPlaylists' + ' ' +
    'getCurrentBank getCurrentBankAnswers getCurrentBankFavorites getCurrentQuestion' + ' ' +
    'getQuestionDisplayView getQuestionNote getQuestionWrongCount hideTextTransCard' + ' ' +
    'incrementQuestionWrongCount isAnyModalOrDrawerOpen isMultipleQuestion isQuestionRecordHidden' + ' ' +
    'navigate normalizeAnswerKeys openBankDrawer pulseFavoriteFeedback readingText' + ' ' +
    'recomputeWrongFilterStats recordDailyStat recordSyncMutation renderAnalysisDetails' + ' ' +
    'renderRevisionBadge renderWrongCauseFilterBar resetCardScroll resolveCanonicalAnswerKeys' + ' ' +
    'restorePracticeScroll runHook saveBankAnswers saveBankFavorites setAnalysisCollapsed setFilter' + ' ' +
    'setupImageFallbacks showAdvanceProgress showToast stopSpeaking submitStudyAttempt' + ' ' +
    'syncPinnedImageForQuestion syncPracticeReadingDesk syncPracticeTools syncStudyFeedback' + ' ' +
    'syncTwinToggleButton unpinQuestionImage updateCompactProgress updateDynamicDock updateMultiSummary' + ' ' +
    'updateSheetTileInPlace',
  statics: 'USE_EDGE_TTS'
});
