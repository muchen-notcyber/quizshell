// [分片→shell_importer.js] 旧备份转换、快照哈希校验、题库修订的提交/回滚/恢复｜只改分片；改完 npm run build:parts
  // Reuse this transformation for old backups. Each step applies once to a
  // detached copy. Scores, timestamps, submission IDs and correctness stay frozen.
  function translateChoices(data,map) {
    for (const [id,keys] of Object.entries(map)) {
      const rec=data.answers?.[id];
      if (rec && typeof rec==='object') {
        rec.selected=mapLetters(rec.selected,keys);
        if (rec.firstMistap) rec.firstMistap.selected=mapLetters(rec.firstMistap.selected,keys);
      }
      for (const a of data.learning?.history?.[id]||[]) {
        a.selected=mapLetters(a.selected,keys);
        a.order=mapLetters(a.order,keys,true);
      }
      for (const h of data.examHistory||[]) {
        if (h.answers?.[id]) h.answers[id]=mapLetters(h.answers[id],keys);
        const p=h.paper;
        if (p?.keys?.[id]) p.keys[id]=mapLetters(p.keys[id],keys);
        if (p?.orders?.[id]) p.orders[id]=mapLetters(p.orders[id],keys,true);
        if (Array.isArray(p?.changes?.[id])) p.changes[id]=p.changes[id].map(v=>mapLetters(v,keys));
      }
    }
  }

  function translateBackup(bank,source) {
    const from=source.revision || source.contentStamp || 'legacy';
    if ((source.stableBankId||'')!==(bank.stableBankId||''))
      throw new Error(bank.name+' 来源不同，已停止合并');
    const steps=bank.revisionMaps || [];
    const start=steps.findIndex(step=>step.from===from);
    const same=from===revisionKey(bank);
    if (!same && start<0) throw new Error(bank.name+' 缺少 '+from+' 的修订映射，已停止合并');
    const expectedMap=same ? bank.mappingStamp : steps[start].mappingStamp;
    if ((expectedMap||'')!==(source.mappingStamp||'')) throw new Error(bank.name+' 题号映射不同，已停止合并');
    const stamp=same ? bank.contentStamp : steps[start].stamp;
    if (source.contentStamp && source.contentStamp!==stamp) throw new Error(bank.name+' 同版内容或题号映射不同，已停止合并');
    if (same) return source;
    const copy=JSON.parse(JSON.stringify(source));
    for (const step of steps.slice(start)) translateChoices(copy,step.remap);
    copy.revision=bank.revision;
    copy.contentStamp=bank.contentStamp;
    copy.mappingStamp=bank.mappingStamp;
    copy.stableBankId=bank.stableBankId;
    return copy;
  }

  // Kept in the blob store outside bankId:: paths. These rows must never be
  // preloaded into the user KV cache or included in learning-only exports.
  const restoreKey=id=>'@restore/'+id;
  const stageKey=id=>'@stage/'+id;
  const ownsRow=(id,key)=>key.split(':')[1]===id;
  const imageHashes=images=>Object.fromEntries(images.map(i=>[i.key,digest(i.bytes)]));
  const copyJson=x=>JSON.parse(JSON.stringify(x));
  function snapshotHash(s) {
    return digest(JSON.stringify([s.id,s.meta,s.rows,s.rec.encVer ? digest(s.rec.encBank) : s.rec.bank||s.rec.dataJson,
      imageHashes(s.images)]));
  }

  async function verifiedSnapshot(key,id) {
    const s=await dbGetFrom(IMG_STORE,key);
    if (!s || s.id!==id || s.hash!==snapshotHash(s)) throw new Error('恢复点校验失败，当前题库未切换');
    const bank=await decodeBankRecord(s.rec,false);
    if (!bank || bank.id!==id || s.rec.id!==id || s.meta.id!==id || s.rows.some(r=>!ownsRow(id,r.key)) ||
        s.images.some(i=>!i.key.startsWith(id+'::')) || bank.questions?.length!==s.meta.questionCount) throw new Error('恢复点题库不可读');
    return {s,bank};
  }

  function checkIdle(id) {
    if (_app?.examSession || _app?.getExamDraft?.(id,true)) throw new Error('请先交卷或处理未交的模考草稿，再更新题库');
  }

  async function currentSnapshot(id,rec,bank) {
    checkIdle(id);
    _app?.flushInlineNoteDraft?.();
    _app?.flushAllPendingSaves?.();
    if (_app?.currentBankId===id) _app.saveLastState?.();
    await ShellUserStore.preloadAll();
    await ShellUserStore.flush();
    if (ShellUserStore.isBroken()) throw new Error('本地学习存储不可用，未更新');
    const rows=ShellUserStore.keys().filter(k=>ownsRow(id,k)).map(key=>({key,value:copyJson(ShellUserStore.getSync(key))}));
    const images=await idbTxStore(IMG_STORE,'readonly',store=>store.getAll(IDBKeyRange.bound(id+'::',id+'::\uffff')));
    if (bank.imageHashes && JSON.stringify(Object.entries(imageHashes(images)).sort())!==JSON.stringify(Object.entries(bank.imageHashes).sort())) {
      throw new Error('原题库图片不完整，无法建立恢复点');
    }
    const s={key:stageKey(id),time:Date.now(),id,rec,meta:extractBankMeta(bank,rec),images,rows};
    s.hash=snapshotHash(s);
    return s;
  }

  function migrateRows(rows,plan,bank) {
    const data=Object.create(null);
    const questions=new Map(bank.questions.map(q=>[q.id,q]));
    const result=copyJson(rows).filter(row=>!row.key.startsWith('daily_goal:'));
    for (const row of result) {
      const kind=row.key.split(':')[0];
      data[kind==='exam_history'?'examHistory':kind]=row.value;
    }
    translateChoices(data,plan.remap);
    const progress=data.progress;
    if (progress?.positions) {
      for (const [key,pos] of Object.entries(progress.positions)) {
        const q=questions.get(pos.questionId);
        if (!q) continue;
        let range;
        try {range=JSON.parse(key);} catch (_) {continue;}
        if (!Array.isArray(range) || range[1]==='all') continue;
        const last=progress.last;
        const active=last && String(last.chapterId)===range[1] && (last.sectionId??null)===range[2] && last.filterMode===range[3];
        range[1]=String(q.chapterId);
        if (range[2]!=null) range[2]=q.sectionId;
        progress.positions[JSON.stringify(range)]=pos;
        if (active) Object.assign(last,{chapterId:range[1],sectionId:range[2]});
      }
    }
    return result;
  }

  async function commitRevision(old,next,bank) {
    const id=old.id;
    // The previous recovery point remains usable even if staging runs out of space.
    await dbPutTo(IMG_STORE,old);
    try {
      const staged=await verifiedSnapshot(stageKey(id),id);
      if (old.hash!==staged.s.hash) throw new Error('恢复点已变动，请重试');
      checkIdle(id);
      const removed=new Set(old.rows.map(r=>r.key));
      if (old.rows.some(r=>JSON.stringify(ShellUserStore.getSync(r.key))!==JSON.stringify(r.value)) ||
          ShellUserStore.keys().some(k=>ownsRow(id,k) && !removed.has(k))) throw new Error('学习记录已变化，请重新预览');
      const index=ShellSearchIndex.buildIndexForBank(bank,false);
      await idbTxStore([STORE,META_STORE,IMG_STORE,KV_STORE,INDEX_STORE],'readwrite',([banks,meta,images,kv,idx],tx)=>{
        // Compare the persisted keys inside this transaction too. A second
        // tab may have saved answers since the preview opened.
        const keys=kv.getAllKeys();
        keys.onsuccess=()=>{
          if (keys.result.some(k=>ownsRow(id,k) && !removed.has(k))) tx.abort();
        };
        for (const row of old.rows) {
          const prior=kv.get(row.key);
          prior.onsuccess=()=>{
            if (JSON.stringify(prior.result?.value)!==JSON.stringify(row.value)) tx.abort();
          };
        }
        const read=banks.get(id);
        read.onsuccess=()=>{
          if (read.result?.importedAt!==old.rec.importedAt) { tx.abort();return; }
          try {
            images.put({...old,key:restoreKey(id)});
            images.delete(stageKey(id));
            for (const i of old.images) images.delete(i.key);
            for (const i of next.images) images.put(i);
            for (const key of removed) kv.delete(key);
            for (const row of next.rows) kv.put({...row,updatedAt:Date.now()});
            banks.put(next.rec);
            meta.put(next.meta);
            if (index) idx.put(index); else idx.delete(id);
          } catch (_) { tx.abort(); }
        };
      });
      ShellUserStore.replaceCommitted(next.rows,removed);
      ShellSearchIndex.clearMemoryCache();
      ShellImageStore.forget(old.images.map(i=>i.key));
      if (_app) {
        _app._books?.delete(id);
        _app._practiceProgress?.delete(id);
        if (_app._bankSyncMeta) delete _app._bankSyncMeta[id];
        _app._practiceOptionOrderCache?.clear();
        _app._twinCache?.clear();
        _app._twinListCache?.clear();
        _app._difficultyCache?.clear();
        _app._inkCacheId=null;
        _app.loadBankData?.(id,{force:true});
        if (_app.currentBankId===id) {
          _app.endPracticeRound?.();
          _app._renderedPracticeRangeKey=null;
          _app._practiceTrail=[];
          const last=_app.getPracticeProgress?.(id)?.last;
          _app.restorePracticeRange?.(bank,last);
          _app.currentPlaylistId=null;
          _app.sessionRetriedMap={};
          _app.revealedRecordsMap={};
          _app.multiTempSelection=[];
          _app.clearStealthState?.();
          if (_app.loadUserVocab) _app.userVocabList=_app.loadUserVocab();
        }
      }
    } finally {
      await dbDeleteFrom(IMG_STORE,stageKey(id)).catch(()=>{});
    }
  }

  async function restoreRevision(id) {
    if (_busy) throw new Error('正在更新题库');
    _busy=true;
    try {
      const {s,bank}=await verifiedSnapshot(restoreKey(id),id);
      const rec=await dbGetFrom(STORE,id);
      const current=await decodeBankRecord(rec,false);
      const old=await currentSnapshot(id,rec,current);
      await commitRevision(old,s,bank);
      if (_app) await afterImport(bank);
      return bank;
    } finally { _busy=false; }
  }

  async function installRevision(bank,images,rec,opts) {
    const id=bank.id;
    const old=await decodeBankRecord(rec,false);
    if (!old || old.id!==id || (old.stableBankId||'')!==(bank.stableBankId||'')) throw new Error('无法确认同一来源，请使用独立库标识');
    if (old.contentStamp===bank.contentStamp && old.revision===bank.revision) return old;
    if (!bank.stableBankId && old.revisionMaps?.some(m=>m.from===bank.contentStamp))
      throw new Error('这是已经迁移过的旧版本，请在校订页恢复上一版');
    if (bank.stableBankId && (bank.baseRevision!==old.revision || bank.revision===old.revision ||
        old.revisionMaps?.some(m=>m.from===bank.revision))) throw new Error('修订链不匹配，当前版本 '+old.revision+'，请检查基础版本或同版内容');
    checkIdle(id);
    if (!bank.questions.length) throw new Error('空题库不能覆盖原库');
    if (!old.imageHashes) {
      const prior=await idbTxStore(IMG_STORE,'readonly',store=>store.getAll(IDBKeyRange.bound(id+'::',id+'::\uffff')));
      old.imageHashes=imageHashes(prior);
    }
    const target={...bank,questions:bank.questions.map(q=>({...q}))};
    const plan=revisionPlan(old,target);
    const accept=opts?.confirmRevision || _app?.confirmBankRevision?.bind(_app);
    const decision=accept && await accept(old,target,plan);
    if (decision==='copy' && !bank.stableBankId) {
      const suffix=bank.contentStamp.slice(0,12);
      moveLegacyImages(bank,images,'imp_copy_'+suffix);
      bank.name+=' · 副本 '+suffix.slice(0,4);
      bank.imageHashes=imageHashes(images);
      if (await dbGetFrom(STORE,bank.id)) throw new Error('已导入这个独立副本');
      return saveNewBank(bank,images,null);
    }
    if (decision!==true) throw Object.assign(new Error('已取消题库更新'),{cancelled:true});
    bank=target;
    bank.retired=plan.retired;
    bank.lastUpdate={from:revisionKey(old),affected:plan.affected,changes:plan.changes};
    bank.revisionMaps=[...(old.revisionMaps||[]),{from:revisionKey(old),stamp:old.contentStamp,mappingStamp:old.mappingStamp,remap:plan.remap}];
    bank.aliases=plan.aliases;
    bank.mappingStamp=Object.keys(plan.aliases).length ? digest(JSON.stringify(plan.aliases)) : undefined;
    const snapshot=await currentSnapshot(id,rec,old);
    const meta=extractBankMeta(bank);
    const encoded=await encodeBankRecord(bank,meta);
    if (!await decodeBankRecord(encoded,false)) throw new Error('新版题库无法读回');
    await commitRevision(snapshot,{rec:encoded,meta,images,rows:migrateRows(snapshot.rows,plan,bank)},bank);
    return bank;
  }

  // Experimental answer-only delta. Never feed a partial list to normalizeBank
  // as a full replacement. Restrict each edit to a known single/multiple choice.
  async function importAnswerDelta(envelope,opts) {
    const fail=()=>{throw new Error('差异包校验或基础版本不匹配，请改用全量包');};
    if (typeof envelope.payload!=='string' || digest(envelope.payload)!==envelope.sha256) fail();
    const delta=JSON.parse(envelope.payload);
    const id='rev_'+delta.stableBankId;
    const rec=await dbGetFrom(STORE,id);
    const bank=await decodeBankRecord(rec,false);
    if (!bank || !bank.stableBankId || bank.stableBankId!==delta.stableBankId ||
        !Array.isArray(delta.edits) || !delta.edits.length || !delta.revision || typeof delta.revision!=='string' ||
        delta.revision.length>120 || delta.revision===delta.baseRevision || opts.legacyTargetId) fail();
    if (bank.revision===delta.revision && bank.deltaHash===envelope.sha256) return bank;
    if (bank.revision!==delta.baseRevision) fail();
    const byId=new Map(bank.questions.map(q=>[packageId(q),q]));
    for (const edit of delta.edits) {
      const q=byId.get(edit.id);
      if (!q || !['single','multiple','indefinite'].includes(q.type) || answerString(q)!==edit.previous ||
          typeof edit.answer!=='string' || !/^[A-Z]+$/.test(edit.answer) ||
          (q.type==='single' && edit.answer.length!==1) || new Set(edit.answer).size!==edit.answer.length ||
          [...edit.answer].some(key=>!q.options.some(o=>o.key===key)) ||
          typeof edit.reason!=='string' || !edit.reason.trim() || edit.reason.length>240 ||
          !Array.isArray(q.meta?.sourceAnswer) || q.meta.sourceAnswer.join('')!==edit.sourceAnswer) fail();
      byId.delete(edit.id);
      q.answer=q.type==='single'?edit.answer:[...edit.answer];
      q.meta={...q.meta,gradingAnswer:[...edit.answer],reviewStatus:'corrected',changedIn:delta.revision,reason:edit.reason};
      bank.questionMeta[edit.id]=q.meta;
    }
    bank.baseRevision=delta.baseRevision;
    bank.revision=delta.revision;
    bank.importedAt=Date.now();
    bank.deltaHash=envelope.sha256;
    bank.contentStamp=packageStamp(bank);
    const images=await idbTxStore(IMG_STORE,'readonly',s=>s.getAll(IDBKeyRange.bound(id+'::',id+'::\uffff')));
    return installRevision(bank,images,rec,opts);
  }

