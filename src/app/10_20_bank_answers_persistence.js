// [分片→app.js] 作答/收藏/错题次数/错因的读写与延迟落盘、同步元数据与删除记录、错题筛选统计｜只改分片；改完 npm run build:app
  /**
   * 后台延迟预加载完成回调：将 IndexedDB 中的历史记录无损合并进内存（保留启动窗口内新写入作答）并刷新视图。
   */
  onUserStorePreloaded() {
    if (!window.ShellUserStore || typeof window.ShellUserStore.getSync !== 'function') return;
    let changed = false;
    (this.banks || []).forEach(bank => {
      if (!bank || bank.id == null) return;
      const bid = bank.id;
      const mergeObj = (map, storeKey) => {
        const stored = window.ShellUserStore.getSync(storeKey, null);
        if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return;
        const cur = map[bid];
        if (!cur || typeof cur !== 'object') {
          map[bid] = stored;
          changed = true;
          return;
        }
        Object.keys(stored).forEach(k => {
          if (!Object.prototype.hasOwnProperty.call(cur, k)) {
            cur[k] = stored[k];
            changed = true;
          }
        });
      };
      this._answerSummaries?.delete(this.userAnswersMap[bid]);
      mergeObj(this.userAnswersMap, `answers:${bid}`);
      mergeObj(this.userFavoritesMap, `favorites:${bid}`);
      mergeObj(this.wrongCountsMap, `wrong_counts:${bid}`);
      mergeObj(this.userCausesMap, `wrong_causes:${bid}`);
      mergeObj(this.userNotesMap, `notes:${bid}`);
      mergeObj(this.userFsrsMap, `fsrs:${bid}`);
      const learning = window.ShellUserStore.getSync('learning:'+bid,null);
      if (learning && this._books?.has(String(bid))) {
        const merged=this.mergeLearningBook(this.learningBook(bid),learning,bid);
        this._books.set(String(bid),merged);
        this.recoverStudyCards(bid);
        changed=true;
      }
      const storedPlaylists = window.ShellUserStore.getSync(`playlists:${bid}`, null);
      if (Array.isArray(storedPlaylists) && storedPlaylists.length && (!Array.isArray(this.userPlaylistsMap[bid]) || !this.userPlaylistsMap[bid].length)) {
        this.userPlaylistsMap[bid] = storedPlaylists;
        changed = true;
      }
      const storedMeta = window.ShellUserStore.getSync(`sync_meta:${bid}`, null);
      if (storedMeta && typeof storedMeta === 'object' && (!this._bankSyncMeta || !this._bankSyncMeta[String(bid)])) {
        if (!this._bankSyncMeta) this._bankSyncMeta = Object.create(null);
        this._bankSyncMeta[String(bid)] = this.sanitizeBankSyncMeta(storedMeta);
      }
      this.applyBankSyncDeletions(bid);
    });
    const storedDailyStats = window.ShellUserStore.getSync('daily_stats:global', null);
    if (storedDailyStats && typeof storedDailyStats === 'object' && !Array.isArray(storedDailyStats)) {
      const merged = this.mergeDailyStats(this.dailyStatsMap, storedDailyStats);
      if (JSON.stringify(merged) !== JSON.stringify(this.dailyStatsMap)) changed = true;
      this.dailyStatsMap = merged;
    }
    if (typeof this.loadUserVocab === 'function') {
      const reloadedVocab = this.loadUserVocab();
      if (Array.isArray(reloadedVocab) && reloadedVocab.length) {
        if (!Array.isArray(this.userVocabList) || !this.userVocabList.length) {
          this.userVocabList = reloadedVocab;
          changed = true;
        } else {
          // 合并启动窗口内新增词条与 IndexedDB 历史生词，防止窗口期新增 1 词后覆写丢弃全量历史生词
          const mergedMap = new Map();
          reloadedVocab.forEach(item => {
            if (item && item.word) mergedMap.set(String(item.word).trim().toLowerCase(), item);
          });
          this.userVocabList.forEach(item => {
            if (!item || !item.word) return;
            const wk = String(item.word).trim().toLowerCase();
            const oldItem = mergedMap.get(wk);
            if (!oldItem) {
              mergedMap.set(wk, item);
            } else {
              const oldTags = Array.isArray(oldItem.tags) ? oldItem.tags : [];
              const curTags = Array.isArray(item.tags) ? item.tags : [];
              mergedMap.set(wk, Object.assign({}, oldItem, item, {
                tags: Array.from(new Set(oldTags.concat(curTags))),
                addTime: Math.min(Number(oldItem.addTime) || Date.now(), Number(item.addTime) || Date.now())
              }));
            }
          });
          const mergedList = Array.from(mergedMap.values());
          if (mergedList.length !== this.userVocabList.length) {
            this.userVocabList = mergedList;
            if (typeof this.saveUserVocab === 'function') {
              try { this.saveUserVocab(); } catch (_) {}
            }
            changed = true;
          }
        }
      }
    }
    if (changed && typeof this.applyScopeAndRender === 'function') {
      try { this.applyScopeAndRender(); } catch (_) {}
    }
    if (typeof this.maybePromptResumeExamDraft === 'function') {
      try { this.maybePromptResumeExamDraft(); } catch (_) {}
    }
  }

  // 加载与保存作答、收藏与错题频次数据 (支持防抖防卡顿)
  loadAllData() {
    this.banks.forEach(bank => {
      if (!bank) return;
      if (bank.id != null && bank.id !== '') {
        this.loadBankData(bank.id);
      } else {
        // 兼容未配置 id 的裸测试题库对象，仅初始化内存态容器，不写入持久化键
        const bid = bank.id;
        if (!this.userAnswersMap[bid]) this.userAnswersMap[bid] = {};
        if (!this.userFavoritesMap[bid]) this.userFavoritesMap[bid] = {};
        if (!this.wrongCountsMap[bid]) this.wrongCountsMap[bid] = {};
        if (!this.userNotesMap[bid]) this.userNotesMap[bid] = {};
        if (!this.userCausesMap[bid]) this.userCausesMap[bid] = {};
        if (!this.userPlaylistsMap[bid]) this.userPlaylistsMap[bid] = [];
        if (!this.userFsrsMap[bid]) this.userFsrsMap[bid] = {};
      }
    });

    // 若启动时 ShellUserStore 预加载超时后才在后台完成，监听完成事件合并历史数据
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !this._userStorePreloadBound) {
      this._userStorePreloadBound = true;
      window.addEventListener('ShellUserStore:preloaded', () => this.onUserStorePreloaded());
    }

    // WebView 里进程被杀时 beforeunload 不可靠，补 pagehide / visibilitychange 双保险
    window.addEventListener('beforeunload', () => this.flushAllPendingSaves());
    window.addEventListener('pagehide', () => this.flushAllPendingSaves());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flushAllPendingSaves();
    });
  }

  _scheduleBankSaveTimer(mapProp, bankId, flushFn, delayMs = 1200) {
    if (!bankId) bankId = this.currentBankId;
    if (!bankId) return;
    if (!this[mapProp]) this[mapProp] = new Map();
    const bid = String(bankId);
    if (this[mapProp].has(bid)) {
      clearTimeout(this[mapProp].get(bid));
    }
    const timer = setTimeout(() => {
      if (this[mapProp]) this[mapProp].delete(bid);
      flushFn.call(this, bankId);
    }, delayMs);
    this[mapProp].set(bid, timer);
  }

  _clearBankSaveTimer(mapProp, bankId) {
    if (!bankId || !this[mapProp]) return;
    const bid = String(bankId);
    if (this[mapProp].has(bid)) {
      clearTimeout(this[mapProp].get(bid));
      this[mapProp].delete(bid);
    }
  }

  /**
   * 统一清理全部防抖存盘定时器，避免跨操作与旧定时器写穿竞态。
   */
  clearPendingSaveTimers() {
    [
      '_saveAnswersTimer', '_saveFavTimer', '_saveWrongTimer', '_saveNotesTimer',
      '_saveCausesTimer', '_saveDailyStatsTimer', '_savePlaylistsTimer',
      '_saveFsrsTimer'
    ].forEach(k => {
      if (this[k]) {
        clearTimeout(this[k]);
        this[k] = null;
      }
    });
    [
      '_saveAnswersTimers', '_saveFavTimers', '_saveWrongTimers', '_saveNotesTimers',
      '_saveCausesTimers', '_saveFsrsTimers', '_savePlaylistsTimers', '_saveLearningTimers'
    ].forEach(mapKey => {
      const m = this[mapKey];
      if (m && typeof m.forEach === 'function') {
        m.forEach(t => clearTimeout(t));
        m.clear();
      }
    });
  }

  // 立即落盘全部挂起的防抖保存：切题库 / 页面隐藏 / 退出前必须调用。
  // 精准收集有挂起写盘任务的脏题库，避免每次退后台都对所有已加载题库做全量 JSON.stringify + IDB 写入。
  flushAllPendingSaves(opts = null) {
    if (typeof this.flushInlineNoteDraft === 'function') {
      try { this.flushInlineNoteDraft(); } catch (_) {}
    }
    const forceAll = Boolean(opts && opts.forceAll === true);
    const collectPending = (mapProp) => {
      const m = this[mapProp];
      return (m && typeof m.keys === 'function') ? Array.from(m.keys()) : [];
    };
    const pendingAnswers = forceAll ? null : collectPending('_saveAnswersTimers');
    const pendingFav = forceAll ? null : collectPending('_saveFavTimers');
    const pendingWrong = forceAll ? null : collectPending('_saveWrongTimers');
    const pendingNotes = forceAll ? null : collectPending('_saveNotesTimers');
    const pendingCauses = forceAll ? null : collectPending('_saveCausesTimers');
    const pendingPlaylists = forceAll ? null : collectPending('_savePlaylistsTimers');
    const pendingFsrs = forceAll ? null : collectPending('_saveFsrsTimers');
    const pendingLearning = forceAll ? null : collectPending('_saveLearningTimers');
    const hasDailyStatsPending = forceAll || Boolean(this._saveDailyStatsTimer);

    this.clearPendingSaveTimers();
    if (typeof this.flushLastState === 'function') {
      this.flushLastState();
    }
    if (forceAll) {
      this.banks.forEach(b => {
        const bid = b.id;
        this.flushSaveBankAnswers(bid);
        this.flushSaveBankFavorites(bid);
        this.flushSaveBankWrongCounts(bid);
        this.flushSaveBankNotes(bid);
        this.flushSaveBankCauses(bid);
        this.flushSaveBankPlaylists(bid);
        this.flushSaveBankFsrs(bid);
        if (this._books && this._books.has(String(bid)) && typeof this.flushSaveLearningBook === 'function') {
          this.flushSaveLearningBook(bid);
        }
      });
    } else {
      pendingAnswers.forEach(bid => this.flushSaveBankAnswers(bid, true));
      pendingFav.forEach(bid => this.flushSaveBankFavorites(bid));
      pendingWrong.forEach(bid => this.flushSaveBankWrongCounts(bid));
      pendingNotes.forEach(bid => this.flushSaveBankNotes(bid));
      pendingCauses.forEach(bid => this.flushSaveBankCauses(bid));
      pendingPlaylists.forEach(bid => this.flushSaveBankPlaylists(bid));
      pendingFsrs.forEach(bid => this.flushSaveBankFsrs(bid));
      pendingLearning.forEach(bid => {
        if (typeof this.flushSaveLearningBook === 'function') this.flushSaveLearningBook(bid);
      });
    }
    if (hasDailyStatsPending) {
      this.flushSaveDailyStats();
    }
    if (this.examSession && this.examSession.view === 'running' && this.examSession.status === 'running' && typeof this.saveExamDraft === 'function') {
      try { this.saveExamDraft(true); } catch (_) {}
    }
    if (window.ShellUserStore && typeof window.ShellUserStore.flush === 'function') {
      try { window.ShellUserStore.flush(); } catch (_) {}
    }
  }

  // ================= 🩺 诊断导出（P0-7）：导出最近错误环形缓冲 =================
  async exportDiagnostics() {
    const d = new Date();
    const p2 = n => String(n).padStart(2, '0');
    const fname = `diagnostics-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.json`;
    const payload = {
      generatedAt: d.toISOString(),
      appVersion: APP_VERSION,
      userAgent: (typeof navigator !== 'undefined' && navigator.userAgent) || '',
      language: (typeof navigator !== 'undefined' && navigator.language) || '',
      viewport: { w: window.innerWidth, h: window.innerHeight },
      theme: this.currentTheme || null,
      bankId: this.currentBankId || null,
      errorCount: Diag.count(),
      errors: Diag.all()
    };
    const text = JSON.stringify(payload, null, 2);
    let saved = false;
    try {
      const bridge = window.__SecurityEngine;
      if (bridge && typeof bridge.saveFile === 'function') {
        const res = await Promise.resolve(bridge.saveFile(fname, text, 'application/json'));
        if (res === true) {
          saved = true;
        } else if (res && typeof res === 'object') {
          if (res.canceled) {
            this.showToast('已取消保存');
            return;
          }
          if (res.ok) {
            saved = true;
          } else if (res.error) {
            this.showToast('诊断导出失败，请截图控制台日志');
            return;
          }
        }
      }
    } catch (e) {
      Diag.push('diag.export.bridge', e);
    }
    if (!saved) {
      // 浏览器环境回落：Blob 下载
      try {
        const blob = new Blob([text], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = fname;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      } catch (e) {
        Diag.push('diag.export.blob', e);
        this.showToast('诊断导出失败，请截图控制台日志');
        return;
      }
    }
    this.showToast(`已导出诊断信息（${Diag.count()} 条记录）`);
  }

  // 收藏与笔记的操作时间和删除记录独立保存，兼容旧版 boolean 收藏/文本笔记。
  getBankSyncMeta(bankId = this.currentBankId) {
    if (!this._bankSyncMeta) this._bankSyncMeta = Object.create(null);
    const id = String(bankId);
    if (!Object.prototype.hasOwnProperty.call(this._bankSyncMeta, id)) {
      this._bankSyncMeta[id] = this.sanitizeBankSyncMeta(userStoreBridge.read(`sync_meta:${id}`, `quiz_sync_meta_v1_${id}`, {}));
    }
    return this._bankSyncMeta[id];
  }

  saveBankSyncMeta(bankId = this.currentBankId) {
    return userStoreBridge.write(`sync_meta:${bankId}`, this.getBankSyncMeta(bankId), `quiz_sync_meta_v1_${bankId}`);
  }

  applyBankSyncDeletions(bankId) {
    const meta = this.getBankSyncMeta(bankId);
    const favorites = this.userFavoritesMap && this.userFavoritesMap[bankId];
    const notes = this.userNotesMap && this.userNotesMap[bankId];
    Object.keys(meta.favorites).forEach(qid => {
      if (!favorites) return;
      if (meta.favorites[qid].deleted) delete favorites[qid];
      else favorites[qid] = true;
    });
    Object.keys(meta.notes).forEach(qid => {
      const event = meta.notes[qid];
      if (notes && notes[qid] && (event.deleted || event.deletedAt > 0) && (event.deleted ? event.updatedAt : event.deletedAt) >= (notes[qid].updatedAt || 0)) delete notes[qid];
    });
  }

  recordSyncMutation(kind, qid, deleted, bankId = this.currentBankId) {
    const meta = this.getBankSyncMeta(bankId);
    const previous = meta[kind][qid];
    const note = kind === 'notes' && this.userNotesMap && this.userNotesMap[bankId] && this.userNotesMap[bankId][qid];
    const updatedAt = Math.max(Date.now(), (previous && previous.updatedAt || 0) + 1, (note && note.updatedAt || 0) + 1);
    meta[kind][qid] = { updatedAt, deleted: Boolean(deleted) };
    if (kind==='notes') {
      const seen=new Set([...(previous?.seen||[]),...(previous?.heads||[])]);
      if (note?.text) seen.add(this.noteSignature(note));
      for (const v of note?.versions||[]) seen.add(this.noteSignature(v));
      meta[kind][qid].heads=[this.newStudyId()];
      meta[kind][qid].seen=[...seen].sort();
    }
    const deletedAt = deleted ? updatedAt : (previous && (previous.deletedAt || (previous.deleted ? previous.updatedAt : 0)) || 0);
    if (deletedAt) meta[kind][qid].deletedAt = deletedAt;
    this.saveBankSyncMeta(bankId);
    return updatedAt;
  }

  // 防抖异步存盘，按 bankId 独立防抖避免跨库写入互相顶掉
  saveBankAnswers(bankId = this.currentBankId, change = null) {
    const records = this.userAnswersMap[bankId];
    const summary = this._answerSummaries?.get(records);
    if (summary && change) {
      const { previous, current } = change;
      summary.lastAnswered = Math.max(summary.lastAnswered, Number(current.updatedAt) || 0);
      summary.done += Number(!!current.answered) - Number(!!previous?.answered);
      summary.ok += Number(!!(current.answered && current.isCorrect)) -
        Number(!!(previous?.answered && previous.isCorrect));
    } else {
      this._answerSummaries?.delete(records);
    }
    this._scheduleBankSaveTimer('_saveAnswersTimers', bankId, bid => this.flushSaveBankAnswers(bid, true));
  }

  // 同一组作答记录只统计一次。换库版本、批量覆盖、直接落盘和补载后重建。
  getBankAnswerSummary(bank) {
    const store = window.ShellUserStore;
    if (store?.isAvailable?.() && store.isPreloaded?.() === false) return null;
    const id = bank.id;
    if (!this.userAnswersMap[id]) this.loadBankData(id);
    const records = this.userAnswersMap[id];
    if (!records) return null;
    const cached = this._answerSummaries.get(records);
    if (cached && cached.bank === bank && cached.version === bank.version &&
        cached.importedAt === bank.importedAt && (cached.verified || bank._lazyStub)) return cached;
    const valid = !bank._lazyStub && Array.isArray(bank.questions)
      ? new Set(bank.questions.map(q => String(q.id))) : null;
    const retired = !valid && bank.retiredIds ? new Set(bank.retiredIds) : null;
    let done = 0, ok = 0, lastAnswered = 0;
    for (const [qid, rec] of Object.entries(records)) {
      if (!rec?.answered || retired?.has(qid) || (valid && !valid.has(qid))) continue;
      done++;
      if (rec.isCorrect) ok++;
      lastAnswered = Math.max(lastAnswered, Number(rec.updatedAt) || 0);
    }
    const summary = { bank, version: bank.version, importedAt: bank.importedAt, done, ok, lastAnswered, verified: !!valid };
    this._answerSummaries.set(records, summary);
    return summary;
  }

  flushSaveBankAnswers(bankId, alreadyCounted = false) {
    if (!bankId) bankId = this.currentBankId;
    this._clearBankSaveTimer('_saveAnswersTimers', bankId);
    if (!bankId || !this.userAnswersMap || !Object.prototype.hasOwnProperty.call(this.userAnswersMap, bankId)) return;
    const ansObj = this.userAnswersMap[bankId] || {};
    if (!alreadyCounted) this._answerSummaries?.delete(ansObj);
    if (window.ShellUserStore && typeof window.ShellUserStore.set === 'function') {
      window.ShellUserStore.set(`answers:${bankId}`, ansObj, `quiz_answers_v2_${bankId}`);
    } else {
      safeStorage.set(`quiz_answers_v2_${bankId}`, JSON.stringify(ansObj));
    }
    if (typeof this.markSyncDirty === 'function') this.markSyncDirty(bankId, 'answers');
  }

  saveBankFavorites(bankId) {
    this._scheduleBankSaveTimer('_saveFavTimers', bankId, this.flushSaveBankFavorites);
  }

  flushSaveBankFavorites(bankId) {
    if (!bankId) bankId = this.currentBankId;
    this._clearBankSaveTimer('_saveFavTimers', bankId);
    if (!bankId || !this.userFavoritesMap || !Object.prototype.hasOwnProperty.call(this.userFavoritesMap, bankId)) return;
    userStoreBridge.write(`favorites:${bankId}`, this.userFavoritesMap[bankId] || {}, `quiz_favorites_v2_${bankId}`);
    if (typeof this.markSyncDirty === 'function') this.markSyncDirty(bankId, 'favorites');
  }

  saveBankWrongCounts(bankId) {
    this._scheduleBankSaveTimer('_saveWrongTimers', bankId, this.flushSaveBankWrongCounts);
  }

  flushSaveBankWrongCounts(bankId) {
    if (!bankId) bankId = this.currentBankId;
    this._clearBankSaveTimer('_saveWrongTimers', bankId);
    if (!bankId || !this.wrongCountsMap || !Object.prototype.hasOwnProperty.call(this.wrongCountsMap, bankId)) return;
    userStoreBridge.write(`wrong_counts:${bankId}`, this.wrongCountsMap[bankId] || {}, `quiz_wrong_counts_v1_${bankId}`);
    if (typeof this.markSyncDirty === 'function') this.markSyncDirty(bankId, 'wrongCounts');
  }

  getCurrentBankWrongCounts() {
    const bid = this.currentBankId;
    if (!this.wrongCountsMap) this.wrongCountsMap = {};
    if (!Object.prototype.hasOwnProperty.call(this.wrongCountsMap, bid)) {
      if (bid != null && bid !== '') this.loadBankData(bid);
      if (!Object.prototype.hasOwnProperty.call(this.wrongCountsMap, bid)) {
        this.wrongCountsMap[bid] = {};
      }
    }
    return this.wrongCountsMap[bid];
  }

  // ================= 📊 题目难易度估算（题库无难度字段，按题面特征启发式打分） =================
  // 特征：数值计算题 / 长题干 / 高相似干扰项 判难；判断式选项判易。结果按题缓存。
  getQuestionDifficulty(q) {
    if (!q) return { level: 'mid', score: 50, calc: false };
    if (!this._difficultyCache) this._difficultyCache = new Map();
    const cacheKey = `${this.currentBankId || ''}_${q.id}`;
    if (this._difficultyCache.has(cacheKey)) return this._difficultyCache.get(cacheKey);

    const strip = html => String(html || '').replace(/<[^>]+>/g, '').replace(/\s+/g, '');
    const stem = strip(q.question);
    const optionTexts = (q.options || []).map(o => strip(o.text));
    let score = 30;
    let calc = false;

    // 数值/计算特征：题干多个数字，或选项全为数值
    const numbers = stem.match(/\d+(?:\.\d+)?/g) || [];
    const numericOption = optionTexts.length >= 3 && optionTexts.every(t => /^[-+]?[\d.,%∞±]*$/.test(t) && /\d/.test(t));
    if (numbers.length >= 2 || numericOption) { score += 40; calc = true; }

    // 长题干
    if (stem.length > 60) score += 12;
    if (stem.length > 120) score += 10;

    // 选项干扰度：文字选项长度接近（都像）→ 难；判断式选项 → 易
    const judgeWords = ['对', '错', '正确', '不正确', '是', '不是', '可以', '不可以', '以上'];
    const isJudgeLike = optionTexts.length <= 4 && optionTexts.every(t => t.length <= 4 && judgeWords.some(w => t.includes(w)));
    if (isJudgeLike) {
      score -= 15;
    } else if (!numericOption && optionTexts.every(t => t.length >= 4)) {
      const lens = optionTexts.map(t => t.length);
      const spread = Math.max(...lens) - Math.min(...lens);
      if (spread <= 2) score += 14;
    }

    score = Math.max(0, Math.min(100, score));
    const level = score < 45 ? 'easy' : (score < 68 ? 'mid' : 'hard');
    const result = { level, score, calc };
    this._difficultyCache.set(cacheKey, result);
    return result;
  }

  getQuestionWrongCount(qId) {
    const counts = this.getCurrentBankWrongCounts();
    return typeof counts[qId] === 'number' ? counts[qId] : 0;
  }

  incrementQuestionWrongCount(qId) {
    const counts = this.getCurrentBankWrongCounts();
    counts[qId] = (counts[qId] || 0) + 1;
    this.saveBankWrongCounts();
    return counts[qId];
  }

  clearQuestionWrongRecord(qId) {
    this.clearWrongEntries([qId]);
    this.emit('wrong:cleared', { app:this, bankId:this.currentBankId, qIds:[qId], scope:'question' });
  }

  // ================= 🏷️ 阶段二：错题病因标签数据存取 =================
  saveBankCauses(bankId) {
    this._scheduleBankSaveTimer('_saveCausesTimers', bankId, this.flushSaveBankCauses);
  }

  flushSaveBankCauses(bankId) {
    if (!bankId) bankId = this.currentBankId;
    this._clearBankSaveTimer('_saveCausesTimers', bankId);
    if (!bankId || !this.userCausesMap || !Object.prototype.hasOwnProperty.call(this.userCausesMap, bankId)) return;
    userStoreBridge.write(`wrong_causes:${bankId}`, this.userCausesMap[bankId] || {}, `quiz_wrong_causes_v1_${bankId}`);
    if (typeof this.markSyncDirty === 'function') this.markSyncDirty(bankId, 'causes');
  }

  getCurrentBankCauses() {
    const bid = this.currentBankId;
    if (!this.userCausesMap) this.userCausesMap = {};
    if (!Object.prototype.hasOwnProperty.call(this.userCausesMap, bid)) {
      if (bid != null && bid !== '') this.loadBankData(bid);
      if (!Object.prototype.hasOwnProperty.call(this.userCausesMap, bid)) {
        this.userCausesMap[bid] = {};
      }
    }
    return this.userCausesMap[bid];
  }

  getQuestionCause(qId) {
    if (!qId) return null;
    const causes = this.getCurrentBankCauses();
    if (causes[qId]) return causes[qId];
    const answers = this.getCurrentBankAnswers();
    if (answers[qId] && answers[qId].cause) {
      causes[qId] = answers[qId].cause;
      return answers[qId].cause;
    }
    return null;
  }

  setQuestionCause(qId, cause) {
    if (!qId) return null;
    const causes = this.getCurrentBankCauses();
    if (causes[qId] === cause) {
      delete causes[qId];
      cause = null;
    } else {
      causes[qId] = cause;
    }
    this.saveBankCauses();

    const answers = this.getCurrentBankAnswers();
    if (answers[qId]) {
      answers[qId].cause = cause;
      this.saveBankAnswers();
    }
    return cause;
  }

  /**
   * 按当前大章/小节范围过滤出基础题目列表（联合校验 chapterId 与 sectionId 防跨大章串题）。
   * @param {Object} bank 题库对象
   * @returns {Array<Object>} 当前范围基础题目数组
   */
  getScopeBaseQuestions(bank) {
    if (!bank || !Array.isArray(bank.questions)) return [];
    if (this.currentSectionId != null) {
      const chId = this.currentChapterId != null && this.currentChapterId !== 'all' ? String(this.currentChapterId) : null;
      return bank.questions.filter(q =>
        String(q.sectionId) === String(this.currentSectionId) &&
        (!chId || String(q.chapterId) === chId)
      );
    }
    if (this.currentChapterId != null && this.currentChapterId !== 'all') {
      return bank.questions.filter(q => String(q.chapterId) === String(this.currentChapterId));
    }
    return bank.questions;
  }

  /**
   * 重算当前错题本频次与病因计数，并返回筛选中间结果供渲染及筛选条复用。
   * @returns {{allWrongList: Array, filteredByCount: Array, countStats: Object, causeCounts: Object}}
   */
  recomputeWrongFilterStats() {
    const bank = this.getCurrentBank();
    const baseList = this.getScopeBaseQuestions(bank);
    const answers = this.getCurrentBankAnswers();
    const causes = this.getCurrentBankCauses();
    const allWrongList = baseList.filter(q => {
      const wc = this.getQuestionWrongCount(q.id);
      const r = answers[q.id];
      return wc > 0 || (r && r.answered && !r.isCorrect);
    });

    const countStats = { all: allWrongList.length, once: 0, twice: 0, multi: 0 };
    allWrongList.forEach(q => {
      const wc = this.getQuestionWrongCount(q.id);
      if (wc === 1) countStats.once++;
      else if (wc === 2) countStats.twice++;
      else if (wc >= 3) countStats.multi++;
      else countStats.once++;
    });
    this._wrongCountStats = countStats;

    this.wrongCountFilter = this.wrongCountFilter || 'all';
    let filteredByCount = allWrongList;
    if (this.wrongCountFilter === '1') {
      filteredByCount = allWrongList.filter(q => {
        const wc = this.getQuestionWrongCount(q.id);
        return wc === 1 || (wc === 0 && answers[q.id] && !answers[q.id].isCorrect);
      });
    } else if (this.wrongCountFilter === '2') {
      filteredByCount = allWrongList.filter(q => this.getQuestionWrongCount(q.id) === 2);
    } else if (this.wrongCountFilter === '3+') {
      filteredByCount = allWrongList.filter(q => this.getQuestionWrongCount(q.id) >= 3);
    }

    const causeCounts = { all: filteredByCount.length, concept: 0, unmemorized: 0, careless: 0, unassigned: 0 };
    filteredByCount.forEach(q => {
      const c = causes[q.id] || (answers[q.id] && answers[q.id].cause);
      if (c === 'concept') causeCounts.concept++;
      else if (c === 'unmemorized') causeCounts.unmemorized++;
      else if (c === 'careless') causeCounts.careless++;
      else causeCounts.unassigned++;
    });
    this._wrongCauseCounts = causeCounts;
    return { allWrongList, filteredByCount, countStats, causeCounts };
  }

  renderWrongCauseFilterBar() {
    const label = document.getElementById('wrong-frequency-label');
    if (this.filterMode !== 'wrong') {
      this.setWrongFrequencyOpen(false);
      if (label) label.textContent = '';
      return;
    }

    const { all, once, twice, multi } = this._wrongCountStats || {};
    const counts = { all, '1': once, '2': twice, '3+': multi };
    const selected = this.wrongCountFilter || 'all';
    if (label) label.textContent = selected === 'all' ? '' : `·${selected}次`;
    const countPills = document.getElementById('wrong-count-pills');
    if (!countPills) return;
    for (const button of countPills.querySelectorAll('.wrong-count-pill')) {
      const filter = button.dataset.countFilter;
      const active = filter === selected;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
      button.querySelector('.wrong-count-badge').textContent = counts[filter] ?? 0;
    }
  }

