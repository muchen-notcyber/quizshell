// [分片→app.js] applyBackupPayload：把备份/同步载荷落到本地各存储｜只改分片；改完 npm run build:app
QuizFeatures.define(class ApplyBackupPayload {
  applyBackupPayload(payload, opts = {}) {
    // Ignore retired legacy fields of any shape before revision translation.
    payload = { ...payload, banks: Object.fromEntries(Object.entries(payload.banks || {}).map(([id, bank]) => {
      if (!bank || typeof bank !== 'object' || Array.isArray(bank)) return [id, bank];
      const { inks: legacyInks, dailyGoalToday: legacyGoal, confidence: legacyConfidence, ...records } = bank;
      return [id, records];
    })) };
    if (window.ShellImporter?.translateBackup) {
      const banks={...payload.banks};
      for (const bank of this.banks) {
        const source=banks[bank.id];
        if (source && (bank.stableBankId || bank.revisionMaps || source.stableBankId || source.contentStamp)) {
          banks[bank.id]=window.ShellImporter.translateBackup(bank,source);
        }
      }
      payload={...payload,banks};
    }
    if (opts.mode !== 'merge' && !this._transferShadow) {
      for (const [id,b] of Object.entries(payload.banks)) {
        if (b && typeof b === 'object') this.checkRestoreEntries(id,b);
      }
    }
    // Preserve pending work in banks omitted from a partial restore. Writes for
    // restored banks are then replaced in order by the incoming records.
    this.flushAllPendingSaves();
    if (!this._transferShadow) this.emit('backup:beforeApply', { app: this, payload, opts });
    const appliedBanks = [];
    const isMerge = Boolean(opts && opts.mode === 'merge');
    let mergedAnswersCount = 0;
    let mergedFavoritesCount = 0;
    let mergedNotesCount = 0;
    let mergedVocabCount = 0;

    if (!isMerge) this.endPracticeRound();
    // 恢复前清除挂起的防抖保存与自动切题定时器，避免旧状态回写或错题跳过
    this.clearPendingSaveTimers();
    this.clearAutoAdvanceTimers();
    if (typeof this.clearStealthState === 'function') this.clearStealthState();
    else { this._activeStealthQuestion = null; this._viewingStealthQuestion = null; }
    this.multiTempSelection = [];
    this._twinExpanded = false;
    if (this._twinCache) this._twinCache.clear();
    if (this._practiceOptionOrderCache) this._practiceOptionOrderCache.clear();
    const prevStorageFailCount = safeStorage._failCount || 0;
    let directStorageFailed = false;
    const trackWrite = (ok) => {
      if (ok === false) directStorageFailed = true;
      return ok;
    };

    const sanitizeBackupExamHistory = (arr) => {
      if (!Array.isArray(arr)) return [];
      const sanitizeIdList = (list) => {
        if (!Array.isArray(list)) return [];
        return list.map(x => String(x || '').trim()).filter(Boolean).slice(0, 2000);
      };
      const out = [];
      arr.forEach(h => {
        if (!h || typeof h !== 'object') return;
        const tsRaw = Number(h.t != null ? h.t : h.finishedAt);
        const t = Number.isFinite(tsRaw) && tsRaw > 0 ? Math.floor(tsRaw) : Date.now();
        const total = Number.isFinite(Number(h.total)) && Number(h.total) >= 0 ? Math.floor(Number(h.total)) : 0;
        const score = Number.isFinite(Number(h.score)) ? Math.max(0, Math.min(100, Math.round(Number(h.score)))) : 0;
        const correct = Number.isFinite(Number(h.correct)) && Number(h.correct) >= 0 ? Math.floor(Number(h.correct)) : 0;
        const wrong = Number.isFinite(Number(h.wrong)) && Number(h.wrong) >= 0 ? Math.floor(Number(h.wrong)) : 0;
        const blank = Number.isFinite(Number(h.blank)) && Number(h.blank) >= 0 ? Math.floor(Number(h.blank)) : 0;
        const usedSec = Number.isFinite(Number(h.usedSec)) && Number(h.usedSec) >= 0 ? Math.floor(Number(h.usedSec)) : 0;
        const entry = { t, score, total, correct, wrong, blank, usedSec };
        if (typeof h.id === 'string' && h.id.trim()) entry.id = h.id.trim().slice(0, 64);
        else if (Number.isSafeInteger(h.id)) entry.id = String(h.id);
        if (typeof h.scopeName === 'string' && h.scopeName.trim()) entry.scopeName = h.scopeName.trim().slice(0, 120);
        if (Number.isFinite(Number(h.durationSec)) && Number(h.durationSec) >= 0) {
          entry.durationSec = Math.floor(Number(h.durationSec));
        }
        if (Array.isArray(h.questionIds)) {
          const qids = sanitizeIdList(h.questionIds);
          if (qids.length) entry.questionIds = qids;
        }
        if (h.answers && typeof h.answers === 'object' && !Array.isArray(h.answers)) {
          const cleanAns = {};
          let ansCount = 0;
          Object.keys(h.answers).forEach(qid => {
            if (ansCount >= 2000) return;
            const k = String(qid || '').trim();
            const v = h.answers[qid];
            if (k && typeof v === 'string' && v.trim()) {
              cleanAns[k] = v.trim().slice(0, 32);
              ansCount++;
            }
          });
          if (ansCount > 0 || entry.questionIds) entry.answers = cleanAns;
        }
        if (Array.isArray(h.wrongIds)) entry.wrongIds = sanitizeIdList(h.wrongIds);
        if (Array.isArray(h.blankIds)) entry.blankIds = sanitizeIdList(h.blankIds);
        if (h.paper) entry.paper = this.cleanPaper(h.paper, entry.questionIds || []);
        out.push(entry);
      });
      return out;
    };

    const sanitizeCauses = (obj) => {
      const out = {};
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
      Object.keys(obj).forEach(qid => {
        if (typeof obj[qid] === 'string' && obj[qid].trim()) out[qid] = obj[qid].trim().slice(0, 64);
      });
      return out;
    };
    const sanitizePlaylists = (arr) => {
      if (!Array.isArray(arr)) return [];
      const out = [];
      arr.forEach((p, idx) => {
        if (!p || typeof p !== 'object' || !Array.isArray(p.questionIds)) return;
        out.push({
          id: typeof p.id === 'string' && p.id.trim() ? p.id.trim() : `pl_imp_${Date.now()}_${idx}`,
          name: typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 80) : '未命名题单',
          createdAt: Number.isFinite(p.createdAt) ? p.createdAt : 0,
          updatedAt: Number.isFinite(p.updatedAt) ? p.updatedAt : 0,
          description:String(p.description||'').slice(0,2000),
          questionIds: Array.from(new Set(p.questionIds.map(String).filter(Boolean)))
        });
      });
      return out;
    };

    const mergeVocabLists = (localList, remoteList) => {
      const map = new Map();
      const upsert = (entry) => {
        if (!entry || !entry.word) return;
        const key = entry.word.trim().toLowerCase();
        const prev = map.get(key);
        if (!prev) {
          map.set(key, Object.assign({}, entry, {
            tags: Array.isArray(entry.tags) ? Array.from(new Set(entry.tags)) : [],
            srs: entry.srs ? Object.assign({}, entry.srs) : undefined
          }));
          return;
        }
        const prevTags = Array.isArray(prev.tags) ? prev.tags : [];
        const nextTags = Array.isArray(entry.tags) ? entry.tags : [];
        const mergedTags = Array.from(new Set(prevTags.concat(nextTags)));
        const revTime = (item) => Math.max(
          Number(item && item.updatedAt) || 0,
          Number(item && item.fsrs && item.fsrs.lastReview) || 0,
          Number(item && item.srs && item.srs.lastReview) || 0,
          Number(item && item.srs && item.srs.last) || 0
        );
        const prevRev = revTime(prev);
        const nextRev = revTime(entry);
        const newer = nextRev > prevRev ? entry : prev;
        const older = nextRev > prevRev ? prev : entry;
        const merged = Object.assign({}, newer, {
          contexts:this.mergeWordContexts(prev.contexts,entry.contexts),
          meaning: newer.meaning || older.meaning || '',
          mastered: nextRev === prevRev ? Boolean(prev.mastered || entry.mastered) : Boolean(newer.mastered),
          addTime: Math.min(prev.addTime || Date.now(), entry.addTime || Date.now()),
          reviewCount: Math.max(prev.reviewCount || 0, entry.reviewCount || 0),
          stars: Math.max(prev.stars || 0, entry.stars || 0),
          importance: Math.max(prev.importance || 0, entry.importance || 0),
          weakCount: Math.max(prev.weakCount || 0, entry.weakCount || 0),
          srs: (nextRev > prevRev ? (entry.srs || prev.srs) : (prev.srs || entry.srs)),
          fsrs: (nextRev > prevRev ? (entry.fsrs || prev.fsrs) : (prev.fsrs || entry.fsrs))
        });
        if (Math.max(prevRev, nextRev) > 0) merged.updatedAt = Math.max(prevRev, nextRev);
        if (mergedTags.length) merged.tags = mergedTags;
        if (!merged.stars) delete merged.stars;
        if (!merged.importance) delete merged.importance;
        if (!merged.weakCount) delete merged.weakCount;
        if (!merged.srs) delete merged.srs;
        if (!merged.fsrs) delete merged.fsrs;
        map.set(key, merged);
      };
      (Array.isArray(localList) ? localList : []).forEach(upsert);
      (Array.isArray(remoteList) ? remoteList : []).forEach(upsert);
      return Array.from(map.values());
    };

    this.banks.forEach(bank => {
      const src = payload.banks[String(bank.id)];
      if (!src || typeof src !== 'object') return;
      if (typeof this.loadBankData === 'function' && bank.id != null && bank.id !== '') {
        this.loadBankData(bank.id);
      }

      const localBook = this.learningBook(bank.id);
      const book = this.mergeLearningBook(isMerge ? localBook : null, src.learning, bank.id);
      this._books.set(String(bank.id), book);
      trackWrite(this.saveLearningBook(bank.id));
      if (book.prefs.updatedAt || !isMerge) trackWrite(safeStorage.set('quiz_daily_task_target_v1_' + bank.id, String(book.prefs.target || 0)));
      const synced = this.mergeBankSyncRecords(isMerge ? {
        favorites: this.userFavoritesMap[bank.id], notes: this.userNotesMap[bank.id], syncMeta: this.getBankSyncMeta(bank.id)
      } : {}, src);
      if (!this._bankSyncMeta) this._bankSyncMeta = Object.create(null);
      this._bankSyncMeta[String(bank.id)] = synced.syncMeta;
      trackWrite(this.saveBankSyncMeta(bank.id));

      if (!isMerge) {
        this.userAnswersMap[bank.id] = this.sanitizeBackupAnswers(src.answers);
        this.userFavoritesMap[bank.id] = synced.favorites;
        this.wrongCountsMap[bank.id] = this.sanitizeBackupWrongCounts(src.wrongCounts);
        this.userCausesMap[bank.id] = sanitizeCauses(src.wrongCauses);
        this.flushSaveBankCauses(bank.id);
        this.userPlaylistsMap[bank.id] = sanitizePlaylists(src.playlists);
        this.flushSaveBankPlaylists(bank.id);
        this.userFsrsMap[bank.id] = this.sanitizeBackupFsrs(src.fsrs);
        this.flushSaveBankFsrs(bank.id);
        this.userNotesMap[bank.id] = synced.notes;
        this.flushSaveBankAnswers(bank.id);
        this.flushSaveBankFavorites(bank.id);
        this.flushSaveBankWrongCounts(bank.id);
        this.flushSaveBankNotes(bank.id);
        if (src.wrongStreaks && typeof src.wrongStreaks === 'object' && !Array.isArray(src.wrongStreaks)) {
          const cleanStreaks = this.sanitizeBackupWrongCounts(src.wrongStreaks);
          trackWrite(userStoreBridge.write(`wrong_streaks:${bank.id}`, cleanStreaks, `quiz_ur_wrong_streaks_v1_${bank.id}`));
        }

        if (Array.isArray(src.examHistory)) {
          const cleanHist = sanitizeBackupExamHistory(src.examHistory).slice(-50);
          this.restoreLocalRemovals('exam', bank.id, cleanHist.map(h => h.id).filter(Boolean));
          trackWrite(userStoreBridge.write(`exam_history:${bank.id}`, cleanHist, `quiz_exam_history_v1_${bank.id}`));
        }
        if (Array.isArray(src.examChapters)) {
          trackWrite(userStoreBridge.write(`exam_chapters:${bank.id}`, src.examChapters.map(String), `quiz_exam_chapters_v1_${bank.id}`));
        }

        appliedBanks.push(String(bank.id));
        return;
      }

      // 1) 智能融合：答题记录（优先保留真实已选选项，再按 updatedAt/confidenceTime 择新，保留错题计数与置信度）
      // 先保存合并前本地每题的 updatedAt 与 confidenceTime，避免 Step 1 覆盖后 Step 4 / Step 5 读取已被更新的值导致比较失效
      const rawLocalAns = this.sanitizeBackupAnswers(this.userAnswersMap[bank.id] || {});
      const localUpdatedAtBefore = {};
      Object.keys(rawLocalAns).forEach(qid => {
        const rec = rawLocalAns[qid];
        localUpdatedAtBefore[qid] = Number((rec && rec.updatedAt) || 0);
      });
      const localAns = Object.assign({}, rawLocalAns);
      const remoteAns = this.sanitizeBackupAnswers(src.answers);
      // A cleared attempt cannot reappear via an older summary from a peer.
      const cleared=(qid,rec)=> {
        const watermark=Math.max(book.deleted[qid]||0,book.clearedAt);
        if (!watermark) return false;
        if (rec?.attemptId && book.history[qid]?.some(a=>a.attemptId===rec.attemptId)) return false;
        return (rec?.updatedAt||0)<=watermark;
      };
      const oldWrong = (qid,rec) => {
        const cutoff = book.wrongCleared?.[qid] || 0;
        return cutoff > 0 && (rec?.updatedAt || 0) <= cutoff;
      };
      const clearedWrong = (qid,rec) => cleared(qid,rec) || oldWrong(qid,rec);
      const visibleAnswer = (qid,rec) => {
        if (cleared(qid,rec)) return null;
        if (!oldWrong(qid,rec)) return rec;
        return rec.answered && !rec.isCorrect ? null : { ...rec, wrongCount:0 };
      };
      for (const id of Object.keys(localAns)) {
        const kept = visibleAnswer(id,localAns[id]);
        if (kept) localAns[id] = kept;
        else delete localAns[id];
      }
      const remoteTimeMap = {};
      Object.keys(remoteAns).forEach(qid => {
        const r = visibleAnswer(qid,remoteAns[qid]);
        if (!r) return;
        const l = localAns[qid];
        const rt = Number(r.updatedAt || 0);
        remoteTimeMap[qid] = rt;
        localAns[qid] = this.mergeSingleAnswerRecord(l, r);
        mergedAnswersCount++;
      });
      this.userAnswersMap[bank.id] = localAns;
      this.flushSaveBankAnswers(bank.id);

      // 2) 收藏夹：按操作时间融合，保留取消收藏记录。
      mergedFavoritesCount += Object.keys(synced.favorites).filter(qid => !(this.userFavoritesMap[bank.id] || {})[qid]).length;
      this.userFavoritesMap[bank.id] = synced.favorites;
      this.flushSaveBankFavorites(bank.id);

      // 3) 错题频次：取较大值，答错题保底 1 次
      const localWC = Object.assign({}, this.wrongCountsMap[bank.id] || {});
      const remoteWC = this.sanitizeBackupWrongCounts(src.wrongCounts);
      for (const id of Object.keys(localWC)) if (clearedWrong(id,rawLocalAns[id])) delete localWC[id];
      Object.keys(remoteWC).forEach(qid => {
        if (clearedWrong(qid,remoteAns[qid])) return;
        localWC[qid] = Math.max(localWC[qid] || 0, remoteWC[qid] || 0);
      });
      Object.keys(localAns).forEach(qid => {
        const rec = localAns[qid];
        if (rec && rec.answered && !rec.isCorrect && (!localWC[qid] || localWC[qid] < 1)) {
          localWC[qid] = Math.max(1, rec.wrongCount || 1);
        }
      });
      this.wrongCountsMap[bank.id] = localWC;
      this.flushSaveBankWrongCounts(bank.id);

      // 4) 错题病因：并集，冲突时远端答题时间较新则取远端（使用合并前快照 localUpdatedAtBefore 比较）
      const localCauses = Object.assign({}, this.userCausesMap[bank.id] || {});
      const remoteCauses = sanitizeCauses(src.wrongCauses);
      for (const id of Object.keys(localCauses)) if (clearedWrong(id,rawLocalAns[id])) delete localCauses[id];
      Object.keys(remoteCauses).forEach(qid => {
        if (clearedWrong(qid,remoteAns[qid])) return;
        const lt = localUpdatedAtBefore[qid] || 0;
        const rt = remoteTimeMap[qid] || 0;
        if (!localCauses[qid] || rt > lt) localCauses[qid] = remoteCauses[qid];
      });
      this.userCausesMap[bank.id] = localCauses;
      this.flushSaveBankCauses(bank.id);

      // 历史 confidence 字段不再导入；FSRS 卡片沿用原合并流程。
      // 5.5) FSRS-4.5 记忆卡片状态智能融合（按 lastReview 最新或 reps 较高择新）
      const localFsrs = Object.assign({}, this.userFsrsMap[bank.id] || {});
      const remoteFsrs = this.sanitizeBackupFsrs(src.fsrs);
      // 仅整库/章节重置影响记忆卡，移出错题不重置复习进度。
      const oldCard = (id,card) => {
        const resetAt = Math.max(book.clearedAt, book.deleted[id] || 0);
        return resetAt > 0 && (card?.lastReview || 0) <= resetAt;
      };
      for (const id of Object.keys(localFsrs)) if (oldCard(id,localFsrs[id])) delete localFsrs[id];
      Object.keys(remoteFsrs).forEach(qid => {
        if (oldCard(qid,remoteFsrs[qid])) return;
        const lf = localFsrs[qid];
        const rf = remoteFsrs[qid];
        if (!lf) {
          localFsrs[qid] = rf;
        } else {
          const lt = Number(lf.lastReview || 0);
          const rt = Number(rf.lastReview || 0);
          if (rt > lt || (rt === lt && (rf.reps || 0) > (lf.reps || 0))) {
            localFsrs[qid] = rf;
          }
        }
      });
      this.userFsrsMap[bank.id] = localFsrs;
      this.flushSaveBankFsrs(bank.id);

      // 6) 保留同步版本及删除记录，重复同步不会重复拼接。
      mergedNotesCount += Object.keys(synced.notes).filter(id=>synced.notes[id].text!==this.userNotesMap[bank.id]?.[id]?.text).length;
      this.userNotesMap[bank.id] = synced.notes;
      this.flushSaveBankNotes(bank.id);

      // 6.5) 错题连对斩题计数：取较大值融合
      if (src.wrongStreaks && typeof src.wrongStreaks === 'object' && !Array.isArray(src.wrongStreaks)) {
        const localStreaks = Object.assign({}, userStoreBridge.read(`wrong_streaks:${bank.id}`, `quiz_ur_wrong_streaks_v1_${bank.id}`, {}));
        const remoteStreaks = this.sanitizeBackupWrongCounts(src.wrongStreaks);
        let streaksChanged = false;
        for (const id of Object.keys(localStreaks)) {
          if (clearedWrong(id,rawLocalAns[id])) { delete localStreaks[id]; streaksChanged = true; }
        }
        Object.keys(remoteStreaks).forEach(qid => {
          if (clearedWrong(qid,remoteAns[qid])) return;
          const nextV = Math.max(Number(localStreaks[qid]) || 0, remoteStreaks[qid]);
          if (nextV !== localStreaks[qid]) {
            localStreaks[qid] = nextV;
            streaksChanged = true;
          }
        });
        if (streaksChanged) {
          trackWrite(userStoreBridge.write(`wrong_streaks:${bank.id}`, localStreaks, `quiz_ur_wrong_streaks_v1_${bank.id}`));
        }
      }

      // 7) 自选题单：同名合并题目 ID 去重，异名追加
      const localPls = Array.isArray(this.userPlaylistsMap[bank.id]) ? this.userPlaylistsMap[bank.id].slice() : [];
      const remotePls = sanitizePlaylists(src.playlists);
      const plByName = new Map();
      localPls.forEach((p, idx) => {
        if (p && p.name) plByName.set(p.name.trim(), idx);
      });
      remotePls.forEach(rp => {
        const same=localPls.findIndex(p=>p.id===rp.id);
        if (same>=0 && (rp.updatedAt || localPls[same].updatedAt)) {
          const current=localPls[same];
          if (rp.updatedAt>(current.updatedAt||0)) localPls[same]=rp;
          else if (rp.updatedAt===current.updatedAt) current.questionIds=[...new Set([...current.questionIds,...rp.questionIds])];
          return;
        }
        const hitIdx = plByName.get(rp.name.trim());
        if (hitIdx !== undefined) {
          const targetPl = localPls[hitIdx];
          targetPl.questionIds = Array.from(new Set((targetPl.questionIds || []).concat(rp.questionIds || [])));
        } else {
          plByName.set(rp.name.trim(), localPls.length);
          localPls.push(rp);
        }
      });
      this.userPlaylistsMap[bank.id] = localPls.filter(p=>!synced.syncMeta.playlists[p.id]?.deleted);
      this.flushSaveBankPlaylists(bank.id);

      // 8) 模考历史与自定义章节
      if (Array.isArray(src.examHistory) && src.examHistory.length) {
        const localHist = userStoreBridge.read(`exam_history:${bank.id}`, `quiz_exam_history_v1_${bank.id}`, []);
        const cleanLocalHist = sanitizeBackupExamHistory(localHist);
        const removed = this.localRemovals('exam', bank.id);
        const cleanRemoteHist = sanitizeBackupExamHistory(src.examHistory).filter(h => !h.id || !removed.has(h.id));
        const histMap = new Map();
        cleanLocalHist.concat(cleanRemoteHist).forEach(h => {
          const k = h.id || `${h.t}_${h.score}_${h.total}`;
          const prev = histMap.get(k);
          if (!prev || (!Array.isArray(prev.questionIds) && Array.isArray(h.questionIds))) {
            if (!h.paper && prev?.paper) h.paper=prev.paper;
            histMap.set(k, h);
          } else if (!prev.paper && h.paper) {
            prev.paper=h.paper;
          }
        });
        const mergedHist = Array.from(histMap.values())
          .sort((a, b) => (a.t - b.t))
          .slice(-50);
        trackWrite(userStoreBridge.write(`exam_history:${bank.id}`, mergedHist, `quiz_exam_history_v1_${bank.id}`));
      }
      if (Array.isArray(src.examChapters) && src.examChapters.length) {
        const localChs = userStoreBridge.read(`exam_chapters:${bank.id}`, `quiz_exam_chapters_v1_${bank.id}`, []);
        if (!Array.isArray(localChs) || !localChs.length) {
          trackWrite(userStoreBridge.write(`exam_chapters:${bank.id}`, src.examChapters.map(String), `quiz_exam_chapters_v1_${bank.id}`));
        }
      }

      appliedBanks.push(String(bank.id));
    });

    // 生词本：优先按库恢复/融合；若 vocabByBank 全为空则回退恢复顶层 vocab
    const restoreVocabList = (list, bankId) => {
      const removed = isMerge ? this.localRemovals('vocab', bankId) : null;
      const vocab = [];
      const seen = new Set();
      (Array.isArray(list) ? list : []).forEach(item => {
        const entry = this.sanitizeBackupVocabEntry(item);
        if (!entry) return;
        // 旧版无 addTime 时清洗器会补当前时间，不能据此判定为重新添加。
        const cutoff = removed?.get(entry.word.toLowerCase());
        if (cutoff && !(Number.isFinite(item.addTime) && item.addTime > cutoff)) return;
        const normalized = (typeof this.normalizeVocabItem === 'function')
          ? (this.normalizeVocabItem(entry) || entry)
          : entry;
        const key = normalized.word.toLowerCase();
        if (seen.has(key)) {
          const old=vocab.find(v=>v.word.toLowerCase()===key);
          old.contexts=this.mergeWordContexts(old.contexts,normalized.contexts);
          return;
        }
        seen.add(key);
        vocab.push(normalized);
      });
      if (!isMerge) this.restoreLocalRemovals('vocab', bankId, vocab.map(v => v.word.toLowerCase()));
      return vocab;
    };
    if (Array.isArray(payload.lessonArchive)) {
      const saved=this.mergeArchive(isMerge?this.readLessonArchive():[],payload.lessonArchive);
      trackWrite(userStoreBridge.write('lessonArchive',saved,'quiz_lesson_archive'));
    }
    let vocabByBankHadAny = false;
    if (payload.vocabByBank && typeof payload.vocabByBank === 'object' && !Array.isArray(payload.vocabByBank)) {
      Object.keys(payload.vocabByBank).forEach(bid => {
        const source = payload.vocabByBank[bid];
        if (Array.isArray(source) && source.length) vocabByBankHadAny = true;
        const list = restoreVocabList(source, bid);
        if (isMerge && !list.length) return;
        mergedVocabCount += list.length;
        if (String(bid) === String(this.currentBankId)) {
          this.userVocabList = isMerge ? mergeVocabLists(this.userVocabList, list) : list;
          this.saveUserVocab();
        } else {
          const finalVocab = isMerge ? mergeVocabLists(this.readVocabListForBackup(bid), list) : list;
          try {
            if (window.ShellUserStore && typeof window.ShellUserStore.set === 'function') {
              window.ShellUserStore.set('vocab:' + bid, finalVocab, 'quiz_user_vocab_' + bid);
            } else {
              trackWrite(safeStorage.set('quiz_user_vocab_' + bid, JSON.stringify(finalVocab)));
            }
          } catch (e) { Diag.push('app', e); }
        }
      });
    }
    if (!vocabByBankHadAny && Array.isArray(payload.vocab) && payload.vocab.length) {
      const list = restoreVocabList(payload.vocab, this.currentBankId);
      if (list.length) {
        mergedVocabCount += list.length;
        this.userVocabList = isMerge ? mergeVocabLists(this.userVocabList, list) : list;
        this.saveUserVocab();
      }
    }
    if (typeof this.refreshVocabReciteQueue === 'function') {
      try { this.refreshVocabReciteQueue(); } catch (_) {}
    }
    if (typeof this.updateVocabBadge === 'function') {
      try { this.updateVocabBadge(); } catch (_) {}
    }

    // 偏好设置：仅在覆盖模式恢复，避免双机同步强行改动本机日夜间外观
    const s = payload.settings || {};
    if (!isMerge) {
      if (typeof s.theme === 'string' && ['light', 'eye', 'dark'].includes(s.theme)) {
        this.currentTheme = s.theme === 'dark' ? 'dark' : 'light';
        if (!this._transferShadow) {
          document.documentElement.setAttribute('data-theme', this.currentTheme);
          document.body.setAttribute('data-theme', this.currentTheme);
        }
        safeStorage.set('quiz_theme_mode', this.currentTheme);
        this.updateThemeButton();
        this.updateOrientationButton();
      }
      if (typeof s.recite === 'boolean') {
        this.isReciteMode = s.recite;
        safeStorage.set('quiz_recite_mode', s.recite ? 'true' : 'false');
        this.updateReciteModeUI();
      }
      if (typeof s.hideRecords === 'boolean') {
        this.hideRecordsMode = s.hideRecords;
        safeStorage.set('quiz_hide_records_mode', s.hideRecords ? 'true' : 'false');
      }
      if (typeof s.englishTrans === 'boolean') {
        this.showEnglishTranslation = s.englishTrans;
        safeStorage.set('quiz_show_english_trans', s.englishTrans ? 'true' : 'false');
      }
      if (typeof s.hideReciteOptionTrans === 'boolean') {
        this.hideReciteOptionTrans = s.hideReciteOptionTrans;
        safeStorage.set('quiz_hide_recite_opt_trans', s.hideReciteOptionTrans ? 'true' : 'false');
        this.updateReciteModeUI();
      }
      if (typeof s.shuffle === 'boolean') {
        this.practiceShuffle = s.shuffle;
        safeStorage.set('quiz_practice_shuffle', s.shuffle ? 'true' : 'false');
        this.updatePracticeShuffleUI();
      }
      if (typeof s.optionShuffle === 'boolean') {
        this.optionShuffle = s.optionShuffle;
        safeStorage.set('quiz_option_shuffle', s.optionShuffle ? 'true' : 'false');
        if (this._practiceOptionOrderCache) this._practiceOptionOrderCache.clear();
        this.updateOptionShuffleUI();
      }
    }
    if (typeof s.dailyGoal === 'number' && s.dailyGoal >= 0 && s.dailyGoal <= 1000) {
      const goal = Math.floor(s.dailyGoal);
      const incoming = Number.isSafeInteger(s.dailyGoalUpdatedAt) && s.dailyGoalUpdatedAt > 0
        ? s.dailyGoalUpdatedAt : 0;
      const local = this.dailyGoalUpdatedAt || 0;
      // 旧设备没有修改时间，优先保留自定义目标。同一时间的冲突用固定顺序收敛。
      const rank = n => n === 30 ? -1 : n;
      if (!isMerge || incoming > local || (incoming === local && rank(goal) > rank(this.dailyGoal ?? 30))) {
        this.dailyGoal = goal;
        this.saveDailyGoal(isMerge ? incoming : undefined);
      }
    }
    if (isMerge && mergedAnswersCount > 0 && this.hideRecordsMode && s.hideRecords === false) {
      this.hideRecordsMode = false;
      safeStorage.set('quiz_hide_records_mode', 'false');
      if (this.revealedRecordsMap) this.revealedRecordsMap = {};
      if (this.sessionRetriedMap) this.sessionRetriedMap = {};
    }

    // 学习统计：合并各答题会话的累计数，或恢复备份中的完整统计。
    if (payload.dailyStats && typeof payload.dailyStats === 'object') {
      if (isMerge) {
        this.dailyStatsMap = this.mergeDailyStats(this.dailyStatsMap, payload.dailyStats);
      } else {
        this.dailyStatsMap = this.sanitizeDailyStats(payload.dailyStats);
        this._dailyStatsSource = null;
      }
      this.flushSaveDailyStats();
    }

    // 模考组卷配置（仅覆盖模式恢复）
    if (!isMerge && payload.examConfig && typeof payload.examConfig === 'object' && !Array.isArray(payload.examConfig)) {
      // 旧备份未写出的偏好沿用本机值，显式 false 仍可关闭开关。
      this.examConfig = this.normalizeExamConfig({ ...this.examConfig, ...payload.examConfig });
      this.saveExamConfig();
    }
    if (payload.examPlanConfig && typeof payload.examPlanConfig === 'object') {
      const ep = payload.examPlanConfig;
      const localEpTs = Number(this.examPlanConfig && this.examPlanConfig.updatedAt) || 0;
      const remoteEpTs = Number(ep.updatedAt) || 0;
      const rawDate = typeof ep.examDate === 'string' ? ep.examDate.trim() : '';
      let validRemoteDate = '';
      if (rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) && !rawDate.startsWith('0000-')) {
        const parsed = new Date(rawDate + 'T12:00:00');
        if (Number.isFinite(parsed.getTime()) &&
            parsed.getFullYear() === Number(rawDate.slice(0, 4)) &&
            parsed.getMonth() + 1 === Number(rawDate.slice(5, 7)) &&
            parsed.getDate() === Number(rawDate.slice(8, 10))) {
          validRemoteDate = rawDate;
        }
      }
      const isValidRemoteDateOrEmpty = (rawDate === '' || validRemoteDate !== '');
      const hasLocalDate = Boolean(this.examPlanConfig && this.examPlanConfig.examDate);
      const shouldApplyEp = isValidRemoteDateOrEmpty && (
        !isMerge
        || (remoteEpTs > localEpTs)
        || (localEpTs === 0 && !hasLocalDate && validRemoteDate !== '')
      );
      if (shouldApplyEp) {
        this.examPlanConfig = {
          examDate: rawDate === '' ? '' : validRemoteDate,
          retention: (Number(ep.retention) >= 0.7 && Number(ep.retention) <= 0.98) ? Number(ep.retention) : 0.9,
          updatedAt: Math.max(localEpTs, remoteEpTs) || Date.now()
        };
        this.saveExamPlanConfig();
      }
    }

    this.vocabTest = null;
    this.vocabQuiz = null;
    this.vocabReciteQueue = [];
    this.vocabUndo = null;
    if (this.vocabSelected && typeof this.vocabSelected.clear === 'function') {
      this.vocabSelected.clear();
    }
    this.sessionRetriedMap = {};
    this.revealedRecordsMap = {};

    const storageFailed = directStorageFailed || ((safeStorage._failCount || 0) > prevStorageFailCount);
    this.renderBankDrawerContent && this.renderBankDrawerContent();
    this.applyScopeAndRender();
    if (!opts.silent) {
      if (storageFailed) {
        this.setBackupImportStatus('本地存储空间不足，部分备份数据未能落盘，请清理空间后重试', 'err');
        this.showToast('⚠️ 本地存储空间不足，部分备份数据写入失败，请清理空间后重试');
      } else {
        this.closeBackupImport();
        this.showToast(isMerge
          ? `已智能融合 ${appliedBanks.length} 个题库的学习记录（双端进度完整保留）`
          : `已导入 ${appliedBanks.length} 个题库的学习记录`);
      }
    }
    const result = {
      appliedBanks,
      mode: isMerge ? 'merge' : 'overwrite',
      mergedAnswersCount,
      mergedFavoritesCount,
      mergedNotesCount,
      mergedVocabCount,
      storageFailed
    };
    if (!this._transferShadow) this.emit('backup:applied', { app: this, payload, result, isMerge });
    return result;
  }
}, {
  inputs: '_books _practiceOptionOrderCache _transferShadow _twinCache banks currentBankId userAnswersMap' + ' ' +
    'userCausesMap userFavoritesMap userFsrsMap userNotesMap userPlaylistsMap vocabSelected' + ' ' +
    'wrongCountsMap',
  state: '_activeStealthQuestion _bankSyncMeta _dailyStatsSource _twinExpanded _viewingStealthQuestion' + ' ' +
    'currentTheme dailyGoal dailyGoalUpdatedAt dailyStatsMap examConfig examPlanConfig hideReciteOptionTrans hideRecordsMode' + ' ' +
    'isReciteMode multiTempSelection optionShuffle practiceShuffle revealedRecordsMap sessionRetriedMap' + ' ' +
    'showEnglishTranslation userVocabList vocabQuiz vocabReciteQueue vocabTest vocabUndo',
  services: 'applyScopeAndRender checkRestoreEntries cleanPaper clearAutoAdvanceTimers clearPendingSaveTimers' + ' ' +
    'clearStealthState closeBackupImport emit endPracticeRound flushAllPendingSaves flushSaveBankAnswers' + ' ' +
    'flushSaveBankCauses flushSaveBankFavorites flushSaveBankFsrs flushSaveBankNotes' + ' ' +
    'flushSaveBankPlaylists flushSaveBankWrongCounts flushSaveDailyStats getBankSyncMeta learningBook' + ' ' +
    'loadBankData localRemovals mergeArchive mergeBankSyncRecords mergeDailyStats mergeLearningBook' + ' ' +
    'mergeSingleAnswerRecord mergeWordContexts normalizeExamConfig normalizeVocabItem readLessonArchive' + ' ' +
    'readVocabListForBackup refreshVocabReciteQueue renderBankDrawerContent restoreLocalRemovals' + ' ' +
    'sanitizeBackupAnswers sanitizeBackupFsrs sanitizeBackupVocabEntry sanitizeBackupWrongCounts' + ' ' +
    'sanitizeDailyStats saveBankSyncMeta saveDailyGoal saveExamConfig saveExamPlanConfig saveLearningBook' + ' ' +
    'saveUserVocab setBackupImportStatus showToast updateOptionShuffleUI updateOrientationButton' + ' ' +
    'updatePracticeShuffleUI updateReciteModeUI updateThemeButton updateVocabBadge'
});
