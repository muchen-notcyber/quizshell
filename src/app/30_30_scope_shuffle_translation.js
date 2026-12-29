// [分片→app.js] Toast、确认框、当前范围题集、切库与重置、题目/选项乱序、题面显示视图｜只改分片；改完 npm run build:app
QuizFeatures.define(class ScopeShuffleTranslation {
  // 按场景自适应 Toast 默认停留时长（显式传入正数 duration 时严格尊重调用方）
  resolveToastDuration(message, duration, hasAction = false) {
    if (duration !== undefined && duration !== null && Number.isFinite(Number(duration)) && Number(duration) > 0) {
      return Math.max(500, Number(duration));
    }
    if (hasAction) return 2600;
    const text = String(message ?? '');
    if (/失败|错误|无法|暂不可用|未完成|超出|为空|超过|未找到|不存在|请先|禁用|冲突|异常/.test(text)) {
      return 2200;
    }
    if (/已直达|已定位|已切换|跨范围切换|已跳转|已返回|已收藏|已取消收藏|已复制|已粘贴|已开启|已关闭|已暂停|已恢复|已跳过/.test(text)) {
      return 950;
    }
    return text.length <= 12 ? 1200 : 1500;
  }

  // 全局轻提示 Toast（Sonner 风格：最多 3 条堆叠缩放、悬停/按住暂停、手势滑走、支持 action 撤销按钮）
  showToast(message, duration = null, action = null) {
    const container=this.dom.appToast;
    if(!container)return;
    const text=String(message??'');
    const validAction=action&&typeof action.handler==='function'?action:null;
    const totalMs=this.resolveToastDuration(text,duration,Boolean(validAction));
    if(!Array.isArray(this._toastStack))this._toastStack=[];
    this._toastAction=validAction;
    const detach=el=>{
      if(el.parentNode?.removeChild)el.parentNode.removeChild(el);
      else if(el.remove)el.remove();
      else if(Array.isArray(container.children)){const i=container.children.indexOf(el);if(i>=0)container.children.splice(i,1);}
    };
    const sync=()=>{
      const expanded=Boolean(this._toastExpanded);let y=0,extent=0;
      this._toastStack.forEach((item,i)=>{
        item.el.dataset.stack=String(i);
        const offset=expanded?y:i*12;
        item.el.style.setProperty('--toast-y',offset+'px');
        item.el.style.setProperty('--toast-scale',expanded?'1':String(1-i*.06));
        item.el.style.setProperty('--toast-opacity',expanded?'1':String(1-i*.16));
        item.el.style.setProperty('--toast-z',String(3-i));
        const height=Math.max(48,item.el.offsetHeight||48);
        extent=Math.max(extent,offset+height);
        y+=height+8;
      });
      container.classList.toggle('show',this._toastStack.length>0);
      container.classList.remove('above-dock');
      container.classList.toggle('is-expanded',expanded);
      container.style.setProperty('height',extent+'px');
      const visibleHeight=container.clientHeight||extent;
      container.classList.toggle('is-scrollable',extent>visibleHeight);
      // Keep the question below the entire stack, including wrapped messages.
      document.body?.style?.setProperty?.('--question-toast-space',extent ? (visibleHeight+12)+'px' : '0px');
      if(!this._toastStack.length){this._syncToastLayout=null;this._toastExpanded=false;}
    };
    const remove=(item,immediate=false)=>{
      if(item.removed)return;item.removed=true;
      clearTimeout(item.timer);item.timer=null;item.countdown?.cancel();
      const i=this._toastStack.indexOf(item);if(i>=0)this._toastStack.splice(i,1);
      item.cleanupDrag?.();item.cleanupDrag=null;
      if(immediate)detach(item.el);else{item.el.classList.add('is-leaving');setTimeout(()=>detach(item.el),140);}
      sync();
    };
    const pause=item=>{
      if(item.removed||item.paused)return;
      clearTimeout(item.timer);item.timer=null;
      item.remaining=Math.max(0,item.remaining-(Date.now()-item.startedAt));item.paused=true;
      item.countdown?.cancel();item.countdown=null;
      if(item.bar)item.bar.style.transform='scaleX('+item.remaining/item.duration+')';
    };
    const resume=(item,force=false)=>{
      if(item.removed)return;
      if(!force&&!item.paused&&item.timer)return;
      clearTimeout(item.timer);item.countdown?.cancel();item.countdown=null;
      if(this._toastExpanded){item.paused=true;return;}
      item.startedAt=Date.now();item.paused=false;
      const fraction=Math.min(1,item.remaining/item.duration);
      if(item.bar){
        item.bar.style.transform='scaleX('+fraction+')';
        if(item.bar.animate&&this.uiMotionAllowed())item.countdown=item.bar.animate([{transform:'scaleX('+fraction+')'},{transform:'scaleX(0)'}],{duration:Math.max(1,item.remaining),easing:'linear',fill:'forwards'});
      }
      item.timer=setTimeout(()=>remove(item),Math.max(120,item.remaining));this._toastTimer=item.timer;
    };
    const latest=this._toastStack[0];
    if(latest&&latest.message===text&&!latest.action&&!validAction){latest.remaining=totalMs;latest.duration=totalMs;latest.resume(true);sync();return;}
    while(this._toastStack.length>=3)this._toastStack[this._toastStack.length-1].remove(true);
    const el=document.createElement('div');el.className='app-toast-item';el.setAttribute?.('role','status');
    const msg=document.createElement('span');msg.className='app-toast-msg';msg.textContent=text;el.appendChild(msg);
    const item={message:text,action:validAction,remaining:totalMs,duration:totalMs,startedAt:Date.now(),paused:false,removed:false,timer:null,el};
    item.pause=()=>pause(item);item.resume=force=>resume(item,force);item.remove=immediate=>remove(item,immediate);
    if(validAction){const button=document.createElement('button');button.type='button';button.className='app-toast-action-btn';button.textContent=validAction.label||'撤销';el.appendChild(button);}
    const bar=document.createElement('span');bar.className='toast-bar';bar.setAttribute?.('aria-hidden','true');el.appendChild(bar);item.bar=bar;
    this.bindToastItemInteractions(item);
    this._toastStack.unshift(item);
    if(container.insertBefore&&container.firstChild)container.insertBefore(el,container.firstChild);else container.appendChild(el);
    if(container.firstChild!==el&&Array.isArray(container.children)&&container.children[0]!==el){container.innerHTML='';this._toastStack.forEach(t=>container.appendChild(t.el));}
    this._syncToastLayout=sync;sync();resume(item);
  }

  // 二级操作确认弹窗 (告别原生阻塞式 confirm)
  showConfirm({ title, message, icon = 'i-alert', confirmText = '确认', confirmClass = 'danger', onConfirm }) {
    this.closeConfirmModal();
    if (!this.dom.confirmModal) {
      this.showToast('确认窗口暂不可用，请重新打开后重试');
      return Promise.resolve(false);
    }
    if (this.dom.confirmTitle) this.dom.confirmTitle.textContent = title;
    if (this.dom.confirmMessage) this.dom.confirmMessage.innerHTML = this.escapeHtml(String(message || '')).replace(/\n/g, '<br>');
    if (this.dom.confirmIcon) {
      this.dom.confirmIcon.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#' + icon + '"></use></svg>';
    }
    if (this.dom.confirmBtnOk) {
      this.dom.confirmBtnOk.textContent = confirmText;
      this.dom.confirmBtnOk.className = `primary-btn confirm-ok-btn ${confirmClass}`;
    }

    this._confirmCallback = onConfirm;
    const result = new Promise(resolve => { this._confirmResolve = resolve; });
    this.dom.confirmModal.classList.add('open');
    window.OverlayStack?.markOpen('confirm-modal');
    this.dom.confirmBtnCancel?.focus?.({ preventScroll: true });
    return result;
  }

  closeConfirmModal(confirmed = false) {
    if (this.dom.confirmModal) {
      this.dom.confirmModal.classList.remove('open');
    }
    this._confirmCallback = null;
    window.OverlayStack?.markClosed('confirm-modal');
    const resolve = this._confirmResolve;
    this._confirmResolve = null;
    resolve?.(confirmed === true);
  }

  // 获取当前范围题目集合 (精准排除错题/收藏等过滤项干扰，获取本章节全部物理题目)
  getCurrentScopeQuestions() {
    const bank = this.getCurrentBank();
    return this.getScopeBaseQuestions(bank);
  }

  // 获取当前所选范围的友好中文标题
  getCurrentScopeTitle() {
    const bank = this.getCurrentBank();
    if (!bank) return '当前章节';
    if (this.currentSectionId != null) {
      let foundTitle = '';
      const chIdFilter = this.currentChapterId != null && this.currentChapterId !== 'all' ? String(this.currentChapterId) : null;
      (bank.chapters || []).forEach(ch => {
        if (chIdFilter && String(ch.id) !== chIdFilter) return;
        (ch.sections || []).forEach(sec => {
          if (String(sec.id) === String(this.currentSectionId)) {
            foundTitle = `${ch.title} · ${sec.title}`;
          }
        });
      });
      return foundTitle || '当前小节';
    }
    if (this.currentChapterId != null && this.currentChapterId !== 'all') {
      const foundCh = (bank.chapters || []).find(c => String(c.id) === String(this.currentChapterId));
      return foundCh ? foundCh.title : '当前大章';
    }
    return `${this.getBankShortName(bank)} (全库综合)`;
  }

  resetCurrentScope() {
    const scopeName = this.getCurrentScopeTitle();
    const targetQuestions = this.getCurrentScopeQuestions();

    this.showConfirm({
      title: '清空当前章节记录',
      message: `确定要清空【${scopeName}】的全部做题记录吗？\n该范围内的答题状态和错题将被彻底清零，其他章节不受影响。`,
      icon: 'i-grid',
      confirmText: '确认清空本章',
      confirmClass: 'danger',
      onConfirm: async () => {
        if (!await this.guardBulkReset()) return;
        this._clearBankSaveTimer('_saveAnswersTimers', this.currentBankId);
        this._clearBankSaveTimer('_saveWrongTimers', this.currentBankId);
        this._clearBankSaveTimer('_saveCausesTimers', this.currentBankId);
        this._clearBankSaveTimer('_saveFsrsTimers', this.currentBankId);
        this.clearAutoAdvanceTimers();
        this.clearStealthState();

        const answers = this.getCurrentBankAnswers();
        const wrongCounts = this.getCurrentBankWrongCounts();
        const causes = this.getCurrentBankCauses();
        const fsrsMap = (typeof this.getBankFsrsMap === 'function') ? this.getBankFsrsMap(this.currentBankId) : null;
        const clearedIds = [];
        targetQuestions.forEach(q => {
          clearedIds.push(q.id);
          delete answers[q.id];
          if (wrongCounts) delete wrongCounts[q.id];
          if (causes) delete causes[q.id];
          if (fsrsMap) delete fsrsMap[q.id];
          if (this.sessionRetriedMap) delete this.sessionRetriedMap[q.id];
          if (this.revealedRecordsMap) delete this.revealedRecordsMap[q.id];
        });

        this.flushSaveBankAnswers();
        this.flushSaveBankWrongCounts();
        this.flushSaveBankCauses();
        if (typeof this.flushSaveBankFsrs === 'function') this.flushSaveBankFsrs();
        this.clearLearning(this.currentBankId, clearedIds);
        this.emit('wrong:cleared', { app: this, bankId: this.currentBankId, qIds: clearedIds, scope: 'scope' });
        if (this._practiceOptionOrderCache) this._practiceOptionOrderCache.clear();
        this._twinExpanded = false;
        this.multiTempSelection = [];
        this.currentPlaylistId = null;
        this.causeFilterMode = 'all';
        this.wrongCountFilter = 'all';
        this.filterMode = 'all'; // 重置为全部题目模式，避免错题本清空后显示空页面
        this.currentIndex = 0;
        this.saveLastState();
        this.applyScopeAndRender();
        this.renderBankDrawerContent();
        this.showToast(`已成功清空【${scopeName}】的做题记录`);
      }
    });
  }

  resetCurrentBank() {
    const bank = this.getCurrentBank();
    if (!bank) return;
    const bankName = this.getBankShortName(bank);

    this.showConfirm({
      title: '清空当前题库所有记录',
      message: `确定要清空题库【${bank.name}】的全部历史答题与错题记录吗？\n该题库所有章节的练习进度将被清零重置，收藏夹将保留。`,
      icon: 'i-trash',
      confirmText: '确认清空当前题库',
      confirmClass: 'danger',
      onConfirm: async () => {
        if (!await this.guardBulkReset()) return;
        this._practiceProgress.delete(String(this.currentBankId));
        userStoreBridge.remove(`progress:${this.currentBankId}`, `quiz_practice_progress_v1_${this.currentBankId}`);
        this._clearBankSaveTimer('_saveAnswersTimers', this.currentBankId);
        this._clearBankSaveTimer('_saveWrongTimers', this.currentBankId);
        this._clearBankSaveTimer('_saveCausesTimers', this.currentBankId);
        this._clearBankSaveTimer('_saveFsrsTimers', this.currentBankId);
        this.clearAutoAdvanceTimers();
        this.clearStealthState();

        this.userAnswersMap[this.currentBankId] = {};
        this.wrongCountsMap[this.currentBankId] = {};
        this.userCausesMap[this.currentBankId] = {};
        this.userFsrsMap[this.currentBankId] = {};
        this.sessionRetriedMap = {};
        this.revealedRecordsMap = {};
        this.flushSaveBankAnswers();
        this.flushSaveBankWrongCounts();
        this.flushSaveBankCauses();
        this.flushSaveBankFsrs();
        this.clearLearning(this.currentBankId);
        this.emit('wrong:cleared', { app: this, bankId: this.currentBankId, scope: 'bank' });
        if (this._practiceOptionOrderCache) this._practiceOptionOrderCache.clear();
        this._twinExpanded = false;
        this.multiTempSelection = [];
        this.currentPlaylistId = null;
        this.causeFilterMode = 'all';
        this.wrongCountFilter = 'all';
        this.filterMode = 'all';
        this.currentIndex = 0;
        this.saveLastState();
        this.applyScopeAndRender();
        this.renderBankDrawerContent();
        this.showToast(`已成功清空【${bankName}】的所有答题记录`);
      }
    });
  }

  resetAllBanks() {
    this.showConfirm({
      title: '清空所有题库全部历史',
      message: '警告：确定要清空全部题库的历史做题记录吗？\n所有题库的所有章节作答进度与错题本都将被彻底清零，恢复全新初始状态！执行前将校验本机恢复点。',
      icon: 'i-alert',
      confirmText: '彻底清空全部题库',
      confirmClass: 'danger',
      onConfirm: async () => {
        if (!await this.guardBulkReset()) return;
        if (this.currentBankId) this.flushSaveBankNotes(this.currentBankId);
        this.clearPendingSaveTimers();
        this.clearAutoAdvanceTimers();
        this.clearStealthState();

        this.banks.forEach(b => {
          this._practiceProgress.delete(String(b.id));
          userStoreBridge.remove(`progress:${b.id}`, `quiz_practice_progress_v1_${b.id}`);
          this.userAnswersMap[b.id] = {};
          this.clearLearning(b.id);
          this.wrongCountsMap[b.id] = {};
          this.userCausesMap[b.id] = {};
          this.userFsrsMap[b.id] = {};
          userStoreBridge.remove(`answers:${b.id}`, `quiz_answers_v2_${b.id}`);
          userStoreBridge.remove(`fsrs:${b.id}`, `quiz_fsrs_v1_${b.id}`);
          userStoreBridge.remove(`wrong_counts:${b.id}`, `quiz_wrong_counts_v1_${b.id}`);
          userStoreBridge.remove(`wrong_causes:${b.id}`, `quiz_wrong_causes_v1_${b.id}`);
        });
        safeStorage.remove('quiz_user_answers_v1');
        userStoreBridge.remove('daily_stats:global', 'quiz_daily_stats_v1');
        this.emit('wrong:cleared', { app: this, scope: 'all' });
        this.dailyStatsMap = {};
        this._dailyStatsSource = null;
        this.sessionRetriedMap = {};
        this.revealedRecordsMap = {};
        if (this._practiceOptionOrderCache) this._practiceOptionOrderCache.clear();
        this._twinExpanded = false;

        this.multiTempSelection = [];
        this.currentPlaylistId = null;
        this.causeFilterMode = 'all';
        this.wrongCountFilter = 'all';
        this.filterMode = 'all';
        this.currentChapterId = 'all';
        this.currentSectionId = null;
        this.currentIndex = 0;
        this.saveLastState();
        this.applyScopeAndRender();
        this.renderBankDrawerContent();
        this.showToast('已成功清空所有题库的全部做题历史记录');
      }
    });
  }

  // ================= 题库切换 =================
  /** 校验外部快捷入口传入的章节/小节范围在目标题库中是否仍然有效。 */
  isPracticeRangeAvailable(bank, range) {
    if (!bank || !range || typeof range !== 'object') return false;
    if (range.chapterId != null && String(range.chapterId) !== 'all') {
      const chapter = (bank.chapters || []).find(ch => String(ch.id) === String(range.chapterId));
      if (!chapter) return false;
      if (range.sectionId != null) {
        const section = (chapter.sections || []).find(sec => String(sec.id) === String(range.sectionId));
        if (!section) return false;
      }
    }
    return true;
  }

  switchBank(bId, opts = {}) {
    this.stopSpeaking();
    this.endLessonSession();
    const targetBank = this.banks.find(b => String(b.id) === String(bId));
    if (!targetBank) return false;
    this.clearAutoAdvanceTimers();

    const isDifferentBank = String(targetBank.id) !== String(this.currentBankId);
    const inSubScope = this.currentChapterId !== 'all' || this.currentSectionId != null ||
      this.filterMode !== 'all' || Boolean(this.currentPlaylistId);

    if (isDifferentBank) {
      // 先写穿旧库挂起的防抖保存，再切换：否则 150ms 内的旧库作答会被新库定时器顶掉
      this.flushAllPendingSaves();
    }

    // 目标题库为未加载正文的轻量占位时，先异步从 IndexedDB 单键水合后再完成切库
    if (targetBank._lazyStub && window.ShellImporter && typeof window.ShellImporter.loadBankById === 'function') {
      const reqSeq = (this._switchBankSeq = (this._switchBankSeq || 0) + 1);
      if (opts.closeDrawer !== false) {
        this.closeBankDrawer();
      }
      if (opts.showToast !== false) {
        this.showToast(`正在加载【${this.getBankShortName(targetBank)}】…`);
      }
      return window.ShellImporter.loadBankById(targetBank.id).then(hydrated => {
        if (reqSeq !== this._switchBankSeq) return false;
        if (!hydrated || !Array.isArray(hydrated.questions) || !hydrated.questions.length) {
          this.showToast('题库加载失败，请重试');
          return false;
        }
        targetBank.questions = Array.isArray(hydrated.questions) ? hydrated.questions : [];
        targetBank.chapters = Array.isArray(hydrated.chapters) ? hydrated.chapters : (targetBank.chapters || []);
        if (hydrated.description !== undefined) targetBank.description = hydrated.description;
        if (hydrated.shortName !== undefined) targetBank.shortName = hydrated.shortName;
        if (hydrated.isEnglish !== undefined) targetBank.isEnglish = hydrated.isEnglish;
        targetBank._lazyStub = false;
        delete targetBank._loadFailed;
        targetBank.questionCount = targetBank.questions.length;
        return this.switchBank(targetBank.id, { ...opts, hydrated: true });
      }).catch(err => {
        if (typeof Diag !== 'undefined') Diag.push('switchBank.lazy', err, { bankId: targetBank.id });
        this.showToast('题库加载失败，请重试');
        return false;
      });
    }

    // 同步路径更新请求序号，防止早先未决的异步水合请求覆盖当前切库
    this._switchBankSeq = (this._switchBankSeq || 0) + 1;
    const practiceRange = opts.practiceRange;
    if (practiceRange && !this.isPracticeRangeAvailable(targetBank, practiceRange)) {
      this.showToast('该章节已不可用，可从今日移除该入口');
      return false;
    }
    const changeScope = Boolean(opts.hydrated || practiceRange || isDifferentBank || (inSubScope && opts.resetScopeIfSame !== false));

    if (!opts.visiting) {
      const resumeMain = !changeScope && (this._practiceTrail?.length || this.activePracticeRound());
      const refresh = this._roundPrefs;
      if (changeScope || resumeMain || refresh) this.endPracticeRound();
      if (resumeMain) {
        this.restorePracticeRange(targetBank, this.getPracticeProgress(targetBank.id).last);
        this.applyScopeAndRender(false, { freshScope: true, restorePosition: true });
      } else if (!changeScope && refresh) this.applyScopeAndRender(true);
    }
    let resume = null;
    if (changeScope) {
      if (practiceRange && !isDifferentBank) this.flushLastState();
      this.currentBankId = targetBank.id;
      resume = practiceRange || ((isDifferentBank || opts.hydrated) && opts.resume !== false ? this.getPracticeProgress(targetBank.id).last : null);
      this.restorePracticeRange(targetBank, resume);
      this.currentPlaylistId = null;
      this.causeFilterMode = 'all';
      this.clearStealthState();
      this._stealthStreak = 0;
      this.multiTempSelection = [];
      this._twinExpanded = false;
      this.sessionRetriedMap = {};
      this.revealedRecordsMap = {};
      this.showAllWrongRecords = false;
      if (this._twinCache) this._twinCache.clear();
      this._searchIndex = null;
      this._searchIndexBankId = null;
      this.sheetFilter = 'all';
      if (this.dom && this.dom.sheetFilterPills) {
        this.dom.sheetFilterPills.forEach(p => {
          p.classList.toggle('active', Boolean(p.dataset && p.dataset.filter === 'all'));
        });
      }
      if (typeof this.resetSheetSearch === 'function') this.resetSheetSearch();
      if (isDifferentBank) {
        this.vocabUndo = null;
        this.vocabTest = null;
        this.vocabQuiz = null;
        this.vocabReciteQueue = [];
        if (this.vocabSelected && typeof this.vocabSelected.clear === 'function') this.vocabSelected.clear();
      }
      this.userVocabList = this.loadUserVocab(); // 切库必须重载生词表：内存列表跟库走，防止切库后残留旧库生词（同刷题壳修复）
    }

    this.renderBankDrawerContent();
    if (opts.closeDrawer !== false) {
      this.closeBankDrawer();
    }
    if (changeScope) {
      this.applyScopeAndRender(false, { freshScope: true, restorePosition: Boolean(resume) });
    }
    if (isDifferentBank && typeof this.maybeWarmMarineDict === 'function') {
      this.maybeWarmMarineDict();
    }
    if (isDifferentBank && window.ShellImporter && typeof window.ShellImporter.dehydrateInactiveBanks === 'function') {
      window.ShellImporter.dehydrateInactiveBanks(this.banks, targetBank.id);
    }
    if (opts.showToast !== false) {
      const shortName = this.getBankShortName(targetBank);
      const totalCount = this.getBankQuestionCount(targetBank);
      if (isDifferentBank) {
        this.showToast(`已切换至【${shortName}】（共 ${totalCount} 题）`);
      } else if (inSubScope) {
        this.showToast(`已返回【${shortName}】全库（共 ${totalCount} 题）`);
      }
    }
    if (isDifferentBank) {
      this.emit('bank:switched', { app: this, bankId: targetBank.id, bank: targetBank });
    }
    return true;
  }

  // ================= 🎲 随机乱序练习 =================
  shuffleArray(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  updatePracticeShuffleUI() {
    const btn = this.dom && this.dom.practiceShuffleToggle;
    if (!btn) return;
    const enabled = this._roundPrefs?.shuffle ?? this.practiceShuffle;
    btn.classList.toggle('active', Boolean(enabled));
    btn.setAttribute('aria-checked', enabled ? 'true' : 'false');
  }

  togglePracticeShuffle() {
    if (this._roundPrefs) {
      this._roundPrefs.shuffle = !this._roundPrefs.shuffle;
      this.updatePracticeShuffleUI();
      this.applyScopeAndRender(true);
      return;
    }
    this.practiceShuffle = !this.practiceShuffle;
    safeStorage.set('quiz_practice_shuffle', this.practiceShuffle ? 'true' : 'false');
    this.updatePracticeShuffleUI();
    this.showToast(this.practiceShuffle ? '已开启随机乱序练习' : '已恢复顺序练习');
    // 保持当前题目锚定，仅重排当前范围
    this.applyScopeAndRender(true);
  }

  // ================= 🔀 选项乱序（练习 + 模考通用视图映射） =================
  updateOptionShuffleUI() {
    const btn = this.dom && this.dom.optionShuffleToggle;
    if (btn) {
      btn.classList.toggle('active', Boolean(this.optionShuffle));
      btn.setAttribute('aria-checked', this.optionShuffle ? 'true' : 'false');
    }
    this.emit('optionShuffle:changed', { app: this, enabled: Boolean(this.optionShuffle) });
  }

  toggleOptionShuffle() {
    this.cancelPracticeAdvance();
    this.optionShuffle = !this.optionShuffle;
    safeStorage.set('quiz_option_shuffle', this.optionShuffle ? 'true' : 'false');
    if (this._practiceOptionOrderCache) this._practiceOptionOrderCache.clear();
    if (this.examSession && !this.examSession.paper) this.examSession.optionOrderMap = {};
    this.updateOptionShuffleUI();
    this.showToast(this.optionShuffle ? '已开启选项乱序（含全真模考）' : '已恢复原始选项顺序');
    if (this.examSession && (this.examSession.view === 'running' || this.examSession.view === 'review')) {
      this.renderExamQuestion();
    } else {
      this.renderCurrentQuestion();
    }
  }

  /**
   * 判断某道题当前是否应该进行选项乱序（判断题、非选择题及含字母强引用的题目自动豁免）。
   */
  shouldShuffleQuestionOptions(q, opts = {}) {
    const enabled = opts.shuffleEnabled != null ? Boolean(opts.shuffleEnabled) :
      opts.mode === 'exam' ? (this.examSession?.paper?.shuffle ?? Boolean(this.optionShuffle)) :
        this.activePracticeRound()?.shuffle || Boolean(this.optionShuffle);
    if (!enabled || !q || !Array.isArray(q.options)) return false;
    const qType = q.type || 'single';
    if (qType === 'judge' || qType === 'blank' || qType === 'essay') return false;
    const valid = q.options.filter(o => o && o.text != null && String(o.text).trim().length > 0);
    if (valid.length < 2) return false;
    // 部分题库会把判断题标成 single 且仅有“正确/错误”两项，自动保持固定顺序
    if (valid.length === 2 && valid.every(o => /^(正确|错误|对|错|是|否|true|false|√|×)$/i.test(this.stripHtml(o.text).trim()))) {
      return false;
    }
    const depRe = /(以上(?:均|都|全|全部|两项|三项|四项|选项)|上述(?:均|都|全|全部|两项|三项)|[A-F]\s*(?:和|与|及|或|、|\/)\s*[A-F]|(?:选|仅|只|除|如)\s*[A-F]|(?:前|后)(?:两|三|几)项|均(?:正确|错误|不正确|对|错|是|不是))/i;
    if (valid.some(o => depRe.test(this.stripHtml(o.text)))) return false;
    return true;
  }

  /**
   * 构建题目选项的展示映射视图：持久化与判分始终用 origKey，界面字母与 AI/导图用 displayKey。
   */
  getQuestionDisplayView(q, opts = {}) {
    if (!q || !Array.isArray(q.options)) {
      const rawAns = Array.isArray(q && q.answer) ? q.answer.join('') : String((q && q.answer) || '');
      return {
        shuffled: false,
        signature: 'orig',
        options: [],
        origToDisplay: {},
        displayToOrig: {},
        mapKeysString: s => String(s || ''),
        displayAnswer: rawAns
      };
    }
    const validOptions = q.options.filter(o => o && o.text != null && String(o.text).trim().length > 0);
    const origKeys = validOptions.map(o => String(o.key || '').trim().toUpperCase());
    const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const isExam = opts.mode === 'exam';
    const shouldShuffle = this.shouldShuffleQuestionOptions(q, opts);

    let orderedOrigKeys = origKeys;
    let isActuallyShuffled = false;

    if (shouldShuffle && validOptions.length >= 2) {
      let cacheContainer;
      const bankScope = isExam ? `exam_${this.examSession ? this.examSession.bankId : this.currentBankId}` : String(this.currentBankId || 'default');
      const cacheKey = `${bankScope}_${q.id}`;
      if (isExam && this.examSession) {
        if (!this.examSession.optionOrderMap) this.examSession.optionOrderMap = {};
        cacheContainer = this.examSession.optionOrderMap;
      } else {
        if (!this._practiceOptionOrderCache) this._practiceOptionOrderCache = new Map();
        cacheContainer = this._practiceOptionOrderCache;
      }

      const cached = cacheContainer instanceof Map ? cacheContainer.get(cacheKey) : cacheContainer[cacheKey];
      const isCacheValid = Array.isArray(cached)
        && cached.length === origKeys.length
        && origKeys.every(k => cached.includes(k));

      if (isCacheValid) {
        orderedOrigKeys = cached;
      } else {
        let mixed = this.shuffleArray(origKeys);
        // 避免随机洗牌后恰好与原序一模一样导致用户感知不到乱序效果
        if (mixed.length >= 2 && mixed.every((k, i) => k === origKeys[i])) {
          if (mixed.length === 2) {
            mixed = [mixed[1], mixed[0]];
          } else {
            const swapIdx = 1 + Math.floor(Math.random() * (mixed.length - 1));
            [mixed[0], mixed[swapIdx]] = [mixed[swapIdx], mixed[0]];
          }
        }
        orderedOrigKeys = mixed;
        if (cacheContainer instanceof Map) cacheContainer.set(cacheKey, orderedOrigKeys);
        else cacheContainer[cacheKey] = orderedOrigKeys;
      }
      isActuallyShuffled = orderedOrigKeys.some((k, i) => k !== origKeys[i]);
    }

    const byOrigKey = new Map();
    validOptions.forEach(o => {
      byOrigKey.set(String(o.key || '').trim().toUpperCase(), o);
    });

    const origToDisplay = {};
    const displayToOrig = {};
    const displayOptions = orderedOrigKeys.map((origKey, idx) => {
      const rawOption = byOrigKey.get(origKey);
      const displayKey = shouldShuffle ? (LETTERS[idx] || origKey) : String((rawOption && rawOption.key) || origKey).trim().toUpperCase();
      origToDisplay[origKey] = displayKey;
      displayToOrig[displayKey] = origKey;
      return {
        origKey,
        displayKey,
        text: rawOption ? (rawOption.text || '') : '',
        rawOption
      };
    });

    const mapKeysString = (rawKeys) => {
      const str = Array.isArray(rawKeys) ? rawKeys.join('') : String(rawKeys || '').trim();
      if (!str || !shouldShuffle) return str;
      const mapped = [];
      for (const ch of str.toUpperCase()) {
        if (origToDisplay[ch]) mapped.push(origToDisplay[ch]);
        else if (/[A-Z]/.test(ch)) mapped.push(ch);
      }
      if (!mapped.length) return str;
      return Array.from(new Set(mapped)).sort().join('');
    };

    const canonicalAns = (typeof this.resolveCanonicalAnswerKeys === 'function') ? this.resolveCanonicalAnswerKeys(q) : '';
    const rawAns = canonicalAns || (Array.isArray(q.answer) ? q.answer.join('') : String(q.answer || ''));
    return {
      shuffled: isActuallyShuffled,
      signature: isActuallyShuffled ? orderedOrigKeys.join('') : 'orig',
      options: displayOptions,
      origToDisplay,
      displayToOrig,
      mapKeysString,
      displayAnswer: mapKeysString(rawAns)
    };
  }
}, {
  published: '_syncToastLayout _confirmCallback _toastStack vocabQuiz vocabUndo',
  inputs: '_practiceProgress _practiceTrail _roundPrefs _twinCache banks dom examSession userAnswersMap' + ' ' +
    'userCausesMap userFsrsMap vocabSelected wrongCountsMap',
  state: '_confirmCallback _confirmResolve _dailyStatsSource _practiceOptionOrderCache _searchIndex' + ' ' +
    '_searchIndexBankId _stealthStreak _switchBankSeq _syncToastLayout _toastAction _toastExpanded' + ' ' +
    '_toastStack _toastTimer _twinExpanded causeFilterMode currentBankId currentChapterId currentIndex' + ' ' +
    'currentPlaylistId currentSectionId dailyStatsMap filterMode multiTempSelection optionShuffle' + ' ' +
    'practiceShuffle revealedRecordsMap sessionRetriedMap sheetFilter showAllWrongRecords userVocabList' + ' ' +
    'vocabQuiz vocabReciteQueue vocabTest vocabUndo wrongCountFilter',
  elements: 'appToast confirmBtnCancel confirmBtnOk confirmIcon confirmMessage confirmModal confirmTitle' + ' ' +
    'optionShuffleToggle practiceShuffleToggle sheetFilterPills',
  services: '_clearBankSaveTimer activePracticeRound applyScopeAndRender bindToastItemInteractions' + ' ' +
    'cancelPracticeAdvance clearAutoAdvanceTimers clearLearning clearPendingSaveTimers clearStealthState' + ' ' +
    'closeBankDrawer emit endLessonSession endPracticeRound escapeHtml flushAllPendingSaves' + ' ' +
    'flushLastState flushSaveBankAnswers flushSaveBankCauses flushSaveBankFsrs flushSaveBankNotes' + ' ' +
    'flushSaveBankWrongCounts getBankFsrsMap getBankQuestionCount getBankShortName getCurrentBank' + ' ' +
    'getCurrentBankAnswers getCurrentBankCauses getCurrentBankWrongCounts getPracticeProgress' + ' ' +
    'getScopeBaseQuestions guardBulkReset loadUserVocab maybeWarmMarineDict renderBankDrawerContent' + ' ' +
    'renderCurrentQuestion renderExamQuestion resetSheetSearch resolveCanonicalAnswerKeys' + ' ' +
    'restorePracticeRange saveLastState stopSpeaking stripHtml uiMotionAllowed'
});
