// [分片→app.js] 恢复副本与迁移片段的暂存、读取、校验（不进 user_kv 与云同步）｜只改分片；改完 npm run build:app
QuizFeatures.define(class Recovery {
  // Recovery copies and transfer fragments stay out of user_kv and all cloud payloads.
  async recoveryStore(action,key,value) {
    const db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open('quizshell-recovery-v1',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('items');
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
    try {
      return await new Promise((resolve,reject)=>{
        const tx=db.transaction('items',['put','delete'].includes(action)?'readwrite':'readonly');
        const store=tx.objectStore('items');
        const req=action==='put'?store.put(value,key):action==='getAllKeys'?store.getAllKeys():store[action](key);
        tx.oncomplete=()=>resolve(req.result);
        tx.onabort=tx.onerror=()=>reject(tx.error||Error('本地存储失败'));
      });
    } finally { db.close(); }
  }

  async prepareTransfer() {
    this.flushInlineNoteDraft?.();
    this.flushAllPendingSaves();
    if (!window.ShellUserStore?.isPreloaded?.()) await window.ShellUserStore?.preloadAll?.();
    await window.ShellUserStore?.flush?.();
    if (window.ShellUserStore?.isBroken?.()) throw Error('学习存储读取失败，已停止');
  }

  async readRecovery(key) {
    const row=await this.recoveryStore('get',key);
    if (!row || this._webdavFastHash(row.json)!==row.hash) throw Error('恢复副本校验失败，已停止');
    const payload=JSON.parse(row.json);
    this.inspectTransfer(payload);
    return payload;
  }

  async keepRecovery(reason,payload,kind='point') {
    const json=JSON.stringify(payload),hash=this._webdavFastHash(json);
    this.inspectTransfer(JSON.parse(json));
    const key=kind+'-'+hash, time=Date.now(), bytes=new Blob([json]).size;
    const names=Object.values(payload.banks).map(b=>b.name).join('、');
    const row={reason,names,bytes,time,json,hash};
    await this.recoveryStore('put',key,row);
    const copy=await this.readRecovery(key);
    if (JSON.stringify(copy)!==json) throw Error('副本读回不一致');
    if (kind==='point') {
      this.saveBackupGuardState({pointAt:time,pointNames:names,pointAnswers:0,pointKey:key});
    }
    return key;
  }

  async createRecovery(reason) {
    await this.prepareTransfer();
    const data=this.buildBackupPayload();
    await this.flushLanSyncUserStore();
    const key=await this.keepRecovery(reason,data);
    return {key,data};
  }

  async guardBulkReset() {
    const id=this.currentBankId, range=this.getPracticeRangeKey();
    try {
      await this.createRecovery('批量清空前');
      if (id!==this.currentBankId || range!==this.getPracticeRangeKey()) throw Error('范围已改变');
      return true;
    } catch(e) {
      this.showToast('已取消清空，请先导出到其他位置 · '+e.message);
      return false;
    }
  }

  transferFingerprint(payload) {
    return this._webdavFastHash(this._webdavStableStringify({...payload,exportedAt:0}));
  }

  stageTransfer(plan) {
    const store=window.ShellUserStore;
    const shadow=this.$preview(), settings=new Map();
    const maps=['userAnswersMap','userFavoritesMap','userNotesMap','userCausesMap',
      'userFsrsMap','wrongCountsMap','userPlaylistsMap','_bankSyncMeta','_books','userVocabList','dailyStatsMap'];
    // 旧版 WebView 只需复制可持久化的学习记录，保留 _books 的 Map 结构。
    const cloneRecord = value => {
      if (typeof structuredClone === 'function') return structuredClone(value);
      if (value instanceof Map) return new Map(Array.from(value, ([id, data]) => [id, cloneRecord(data)]));
      return value == null ? value : JSON.parse(JSON.stringify(value));
    };
    for (const name of maps) shadow[name] = cloneRecord(this[name]);
    shadow._transferShadow=true;
    for (const fn of ['loadBankData','flushAllPendingSaves','clearAutoAdvanceTimers','clearPendingSaveTimers',
        'endPracticeRound','applyScopeAndRender','renderBankDrawerContent','updateVocabBadge','clearStealthState',
        'refreshVocabReciteQueue','markSyncDirty','updateThemeButton','updateOrientationButton','updateReciteModeUI',
        'updatePracticeShuffleUI','updateOptionShuffleUI']) shadow[fn]=()=>{};
    shadow._practiceOptionOrderCache=shadow._twinCache=shadow.vocabSelected=null;
    const {set,remove}=safeStorage;
    let result;
    const captured=store.stageChanges(()=>{
      try {
        safeStorage.set=(k,v)=>{settings.set(k,v);return true;};
        safeStorage.remove=k=>{settings.set(k,null);return true;};
        result=shadow.applyBackupPayload(plan.out,{mode:plan.mode,silent:true});
      } finally { Object.assign(safeStorage,{set,remove}); }
    });
    // Never rewrite an unchecked category, even if its old reader normalizes it.
    const byId=new Map(plan.rows.map(r=>[r.id,r.writes]));
    const rows=captured.filter(row=>{
      const [group,id]=row.key.split(':');
      if (group==='daily_stats' || group==='lessonArchive') return true;
      return byId.get(id)?.has(group);
    });
    const byStore={answers:'userAnswersMap',favorites:'userFavoritesMap',notes:'userNotesMap',wrong_causes:'userCausesMap',
      fsrs:'userFsrsMap',wrong_counts:'wrongCountsMap',playlists:'userPlaylistsMap',sync_meta:'_bankSyncMeta'};
    for (const {id,writes} of plan.rows) {
      for (const [kind,name] of Object.entries(byStore)) if (!writes.has(kind)) shadow[name][id]=this[name][id];
      if (!writes.has('learning')) shadow._books.set(id,this._books.get(id));
      if (!writes.has('learning') || !plan.out.banks[id].learning?.prefs?.updatedAt) settings.delete('quiz_daily_task_target_v1_'+id);
    }
    if (result.storageFailed || result.appliedBanks.length!==plan.rows.length) throw Error('副本校验失败');
    const attempts=b=>new Set(Object.values(b?.history||{}).flat().map(r=>r.attemptId));
    const conflicts=[],resume=[],review=[];
    let added=0,skipped=0,notes=0;
    for (const {id,name,resume:pos,writes} of plan.rows) {
      const old=plan.local.banks[id],prev=attempts(old.learning),after=attempts(shadow.learningBook(id));
      const incoming=writes.has('learning')?attempts(plan.out.banks[id].learning):new Set();
      if (!incoming.size && writes.has('answers')) {
        for (const [q,r] of Object.entries(plan.out.banks[id].answers||{})) {
          if (!r.answered || r.attemptId) continue;
          if (!old.answers?.[q]?.answered && shadow.userAnswersMap[id]?.[q]?.answered) added++; else skipped++;
        }
      }
      for (const k of incoming) {
        if (after.has(k) && !prev.has(k)) added++; else skipped++;
      }
      for (const [qid,n] of Object.entries(shadow.userNotesMap[id]||{})) {
        if (old.notes?.[qid]?.text!==n.text) notes++;
        if (shadow.getBankSyncMeta(id).notes[qid]?.deleteConflict || (!n.resolvedAt && n.versions?.length>1)) conflicts.push({id,qid,name});
      }
      if (writes.has('fsrs')) for (const [qid,card] of Object.entries(plan.out.banks[id].fsrs||{})) {
        const local=old.fsrs?.[qid];
        if (!local) continue;
        const clean=c=>this._webdavStableStringify(this.sanitizeBackupFsrs({card:c}).card);
        const oldList=old.learning.history[qid]||[],newList=plan.out.banks[id].learning?.history?.[qid]||[];
        const concurrent=oldList.some(a=>!incoming.has(a.attemptId)) && newList.some(a=>!prev.has(a.attemptId));
        if (clean(local)!==clean(card) && (concurrent || !newList.length || !oldList.length ||
            card.lastReview===local.lastReview)) review.push(name+' · '+qid);
      }
      if (pos?.qid && pos.device!==this.transferDevice() && old.resume?.qid!==pos.qid) {
        resume.push({id,name,qid:String(pos.qid),index:Number(pos.index)||0,device:String(pos.device||'其他设备').slice(0,36),
          revision:old.revision,stamp:old.contentStamp});
      }
    }
    const summary={added,skipped,notes,conflicts,resume,review,applied:result.appliedBanks.length,
      waiting:plan.pending.map(p=>p.name+' · '+p.error)};
    const publish=()=>{
      for (const {id,writes} of plan.rows) {
        for (const [kind,name] of Object.entries(byStore)) if (writes.has(kind)) this[name][id]=shadow[name][id];
        if (writes.has('learning')) this._books.set(id,shadow._books.get(id));
        if (writes.has('vocab') && String(this.currentBankId)===id) this.userVocabList=shadow.userVocabList;
      }
      if (plan.out.dailyStats) this.dailyStatsMap=shadow.dailyStatsMap;
      for (const key of ['_dailyStatsSource','examPlanConfig','examConfig','currentTheme','isReciteMode','hideRecordsMode',
          'showEnglishTranslation','hideReciteOptionTrans','practiceShuffle','optionShuffle','dailyGoal','dailyGoalUpdatedAt']) {
        if (Object.hasOwn(shadow,key)) this[key]=shadow[key];
      }
      this.clearAutoAdvanceTimers();
      this._practiceOptionOrderCache?.clear();
      if (plan.mode==='overwrite') this.endPracticeRound();
      if (settings.has('quiz_theme_mode')) {
        document.documentElement.dataset.theme=document.body.dataset.theme=this.currentTheme;
        this.updateThemeButton();
      }
      this.refreshVocabReciteQueue?.();
      this.updateVocabBadge?.();
      this.applyScopeAndRender();
      this.renderBankDrawerContent?.();
      if ((plan.out.dailyStats || settings.has('quiz_daily_goal_v1')) && this.dom.statsScreen?.classList.contains('open')) {
        this.renderStatsScreen({shared:this.dom.statsScreen.classList.contains('uses-shared-entry')});
      }
      this.emit('backup:applied',{app:this,payload:plan.out,result,isMerge:plan.mode==='merge'});
    };
    return {rows,settings,result,publish,summary};
  }

  transferSummary(s) {
    if (!s) return '暂无同步明细';
    if (s.error) return '失败 · '+s.error;
    return '已处理 '+s.applied+' 库 · 新增作答 '+s.added+' · 合并笔记 '+s.notes+' · 冲突 '+s.conflicts.length+
      ' · 重复或已清除 '+s.skipped+' · 待匹配 '+s.waiting.length+
      (s.review.length?' · 记忆卡待核 '+s.review.length:'');
  }

  async receiveTransfer(payload,options={}) {
    const store=window.ShellUserStore;
    if (!store?.stageChanges) return this.applyBackupPayload(payload,{mode:options.mode||'merge',silent:true});
    if (this._transferBusy || this.examSession || this.dom.noteModal?.classList.contains('open')) throw Error('请先结束当前操作或保存笔记');
    this._transferBusy=true;
    try {
      await this.prepareTransfer();
      const plan=this.planTransfer(payload,options);
      // The exporter has deterministic field order. Avoid sorting/hashing every record
      // again inside IndexedDB callbacks; compare the immutable serialized snapshot.
      const localSnapshot=JSON.stringify({...plan.local,exportedAt:0});
      const assertLocalSnapshot=()=>{
        if (JSON.stringify({...this.buildBackupPayload(),exportedAt:0})!==localSnapshot) {
          throw Error('学习记录或设置已变化，请重新预览后重试');
        }
      };
      for (const pending of plan.pending) await this.keepRecovery(pending.error,pending.payload,'pending');
      if (!plan.rows.length && !Object.keys(plan.out).some(k=>!['banks','vocabByBank'].includes(k))) throw Error('没有匹配的题库，已保存待匹配副本');
      await store.flush();
      if (options.preview && options.preview!==this.transferFingerprint(plan.local)) throw Error('本机数据已变动，请重新预览');
      assertLocalSnapshot();
      const staged=this.stageTransfer(plan);
      const settingBase=new Map([...staged.settings.keys()].map(key=>[key,safeStorage.get(key)]));
      let settingsApplied=false;
      if (plan.mode==='overwrite' || options.manual || staged.summary.review.length) {
        await this.keepRecovery('恢复或合并前',plan.local);
      }
      const guard=()=>{
        options.guard?.();
        assertLocalSnapshot();
        for (const [key,value] of settingsApplied?staged.settings:settingBase) {
          if (safeStorage.get(key)!==value) throw Error('本地设置已变化，请重新预览后重试');
        }
        if (this.examSession || this.dom.noteModal?.classList.contains('open') ||
            plan.rows.some(({id})=>!this.banks.some(b=>String(b.id)===id && b.contentStamp===plan.local.banks[id].contentStamp))) {
          throw Error('练习状态或题库版本已改变，请重新预览');
        }
      };
      guard();
      const prior=new Map();
      try {
        for (const [key,v] of staged.settings) {
          prior.set(key,safeStorage.get(key));
          if (!(v===null?safeStorage.remove(key):safeStorage.set(key,v))) throw Error('本机设置空间不足');
        }
        settingsApplied=true;
        await store.commitChanges(staged.rows,guard);
      } catch(e) {
        // Roll back only values still owned by this restore; retain any later user edit.
        for (const [k,v] of prior) if (safeStorage.get(k)===staged.settings.get(k)) {
          v===null?safeStorage.remove(k):safeStorage.set(k,v);
        }
        throw e;
      }
      this._failedTransfer=null;
      this._lastTransfer=staged.summary;
      safeStorage.setJSON('quiz_transfer_summary',staged.summary);
      if (options.channel!=='webdav') this.markSyncDirty?.(null,'transfer');
      staged.publish();
      if (options.manual) this.saveBackupGuardState({verifiedAt:Date.now()});
      if (!options.silent) this.showToast(this.transferSummary(staged.summary)+' · 设置 → 数据与恢复',5000);
      return {...staged.result,summary:staged.summary,unmatchedBankKeys:plan.pending.map(entry=>entry.key)};
    } catch(e) {
      this._lastTransfer={error:e.message};
      if (!options.manual && !options.guard) this._failedTransfer={payload,options};
      throw e;
    } finally { this._transferBusy=false; }
  }
}, {
  published: '_failedTransfer _lastTransfer',
  inputs: '_bankSyncMeta _books _practiceOptionOrderCache banks currentBankId dom examSession userAnswersMap' + ' ' +
    'userCausesMap userFavoritesMap userFsrsMap userNotesMap userPlaylistsMap wrongCountsMap',
  state: '_dailyStatsSource _failedTransfer _lastTransfer _transferBusy currentTheme dailyGoal dailyGoalUpdatedAt dailyStatsMap' + ' ' +
    'examConfig examPlanConfig hideReciteOptionTrans hideRecordsMode isReciteMode optionShuffle' + ' ' +
    'practiceShuffle showEnglishTranslation userVocabList',
  elements: 'noteModal statsScreen',
  services: '$preview _webdavFastHash _webdavStableStringify applyBackupPayload applyScopeAndRender' + ' ' +
    'buildBackupPayload clearAutoAdvanceTimers emit endPracticeRound flushAllPendingSaves' + ' ' +
    'flushInlineNoteDraft flushLanSyncUserStore getPracticeRangeKey inspectTransfer markSyncDirty' + ' ' +
    'planTransfer renderStatsScreen refreshVocabReciteQueue renderBankDrawerContent sanitizeBackupFsrs saveBackupGuardState' + ' ' +
    'showToast transferDevice updateThemeButton updateVocabBadge'
});
