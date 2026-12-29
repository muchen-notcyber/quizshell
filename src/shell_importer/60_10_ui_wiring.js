// [分片→shell_importer.js] 导入界面接线：文件选择与拖入、通知、空状态、启动兜底｜只改分片；改完 npm run build:parts
  // ================= UI 接线 =================
  let _app = null;
  let _busy = false;
  let _viewImporting = false;
  let _viewPending = false;
  let _lastImportError = null;

  async function importAndApply(bytes, name, onProgress, options) {
    if (_busy) return null;
    _busy = true;
    _lastImportError = null;
    let lastToastTs = 0;
    const effectiveProgress = typeof onProgress === 'function' ? onProgress : (pct, text) => {
      const now = Date.now();
      if (_app && _app.showToast && (now - lastToastTs >= 600 || pct >= 95)) {
        lastToastTs = now;
        _app.showToast(text || ('正在解析题库 ' + Math.round(pct || 0) + '%…'));
      }
    };
    if (_app && _app.showToast) _app.showToast('正在解析题库「' + name + '」…');
    try {
      const bank = await importBytes(bytes, name, effectiveProgress, options);
      await afterImport(bank);
      return bank; // 供在线下载等外部调用方感知成功并刷新自身 UI
    } catch (e) {
      if (e?.cancelled) { _lastImportError=e; _app?.showToast?.(e.message); return null; }
      if (e?.name==='QuotaExceededError') e=new Error('本地空间不足，未切换题库。请释放空间后再试');
      _lastImportError = e || null;
      console.error('[shell] import failed:', e);
      if (_app && _app.showToast) _app.showToast('导入失败：' + (e && e.message ? e.message : '无法解析该文件'));
      return null;
    } finally {
      _busy = false;
    }
  }

  async function readLocalDocument(file){
    const image=/\.(png|jpe?g|webp|tiff?)$/i.test(file.name);
    const max=image?1:4;
    if(file.size>max*DocBank.MiB)throw Error('文档上限 '+max+' MiB，请拆分后导入');
    const data=new Uint8Array(await file.arrayBuffer());
    if(image)return transcriptionDraft(data,file.name);
    if(/\.pdf$/i.test(file.name))return pdfDocument(data,file.name);
    async function parseWithProgress(run){
      const dlg=document.createElement('dialog');
      dlg.className='revision-preview';dlg.id='doc-reading';
      dlg.innerHTML='<header><h3 role="status">正在读取本机文档…</h3><button>取消</button></header>';
      document.body.append(dlg);
      let cancelled=false,last=0;
      dlg.oncancel=dlg.querySelector('button').onclick=e=>{e.preventDefault();cancelled=true;};
      async function pause(message,force=false){
        if(!force&&performance.now()-last<16)return;
        dlg.querySelector('h3').textContent=message;
        await new Promise(resolve=>setTimeout(resolve,12));
        if(cancelled)throw Error('已取消，未保存任何题目。可重新选择原文件');
        last=performance.now();
      }
      try{
        dlg.showModal();
        await pause('正在读取本机文档…',true);
        const draft=await run(pause);
        await pause('校验 '+draft.rows.length+' 题…',true);
        return draft;
      }finally{dlg.remove();}
    }
    let draft;
    if(/\.(docx|xlsx|odt|ods|pptx)$/i.test(file.name)){
      draft=await parseWithProgress(pause=>officeDocument(data,file.name,pause));
    }else if(/\.(html?|rtf|aiken)$/i.test(file.name)){
      draft=await parseWithProgress(pause=>richDocument(data,file.name,pause));
    }else{
      try{
        draft=await parseWithProgress(pause=>DocBank.parseAsync(data,file.name,pause));
      }catch(e){
        if(e?.code!=='TEXT_ENCODING_REQUIRED')throw e;
        const encoding=await chooseTextEncoding(data,file.name);
        if(!encoding)return null;
        draft=await parseWithProgress(pause=>DocBank.parseAsync(data,file.name,pause,{encoding}));
      }
    }
    if(new Blob([JSON.stringify(draft)]).size>DocBank.draftLimit)throw Error('校对文档超过 12 MiB，请拆分');
    return draft;
  }
  let readingDocument=false;
  async function handleFile(file) {
    if (!file) return;
    if (/\.(txt|md|markdown|tsv|csv|docx|xlsx|odt|ods|pptx|html?|rtf|aiken|pdf|png|jpe?g|webp|tiff?)$/i.test(file.name)) {
      if(readingDocument||document.getElementById('doc-review')||document.getElementById('doc-encoding'))return _app?.showToast?.('请先完成当前文档');
      readingDocument=true;
      try{
        const draft=await readLocalDocument(file);
        if(draft)openDocumentReview(draft);
        else _app?.showToast?.('已取消，未写入任何题目');
      }
      catch(e){_app?.showToast?.(e.message);}
      finally{readingDocument=false;}
      return;
    }
    if(/\.bmp$/i.test(file.name)){
      _app?.showToast?.('图片尚无本地 OCR，请先在本机转录为 TXT 后逐题校对');return;
    }
    if(/\.(doc|xls|ppt|wps|et|docm|xlsm|pptm|gift|xml)$/i.test(file.name)){
      _app?.showToast?.('请在本机另存为无宏 DOCX、XLSX、文字 PDF 或 UTF-8 文本，再逐题核对');return;
    }
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const localJson=/\.json$/i.test(file.name)&&/^\s*\{/.test(new TextDecoder().decode(bytes.subarray(0,128)));
    const res = await importAndApply(bytes, file.name, null, { transferable: true,[privateJson]:localJson });
    // 仅当发生真正的 Worker 异常崩溃且缓冲区已脱管（非业务致命错误）时，重新读取 File 并纯主线程兜底完成
    if (!res && _lastImportError && _lastImportError._workerDetached && bytes.buffer && bytes.buffer.byteLength === 0) {
      try {
        const retryBuf = await file.arrayBuffer();
        await importAndApply(new Uint8Array(retryBuf), file.name, null, { useWorker: false,[privateJson]:localJson });
      } catch (_) {}
    }
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // 原生「点开文件」路径：MainActivity 把 ACTION_VIEW 传入的题库文件缓存在原生侧，
  // 这里分块独立解码写入预分配 Uint8Array 并导入（避免 Base64 拼接填充位撕裂与重入竞态）
  async function notifyViewFile() {
    if (_viewImporting) {
      _viewPending = true;
      return;
    }
    const bridge = window.__SecurityEngine;
    if (!bridge || typeof bridge.pendingImportInfo !== 'function') return;
    // 锁覆盖元信息读取。导入期间仅记录通知，不缓存可能已经被原生替换的文件。
    _viewImporting = true;
    const attempted = new Set(), skipped = new Set();
    try {
      do {
        _viewPending = false;
        let meta;
        try { meta = JSON.parse(await Promise.resolve(bridge.pendingImportInfo())); }
        catch (_) { continue; }
        if (!Number.isSafeInteger(meta?.size) || meta.size <= 0) continue;
        const token = meta.token == null ? null : String(meta.token);
        if (attempted.has(token)) {
          // 单个失败文件留待重试。若后面还有文件，只移除已报错的队首，避免阻塞。
          if (meta.hasNext && token !== null && !skipped.has(token)) {
            skipped.add(token);
            await bridge.consumePendingImport(meta.token);
            _viewPending = true;
          }
          continue;
        }
        attempted.add(token);
        if (await importViewFile(bridge, meta) === "busy") break;
        // 原生槽可能在解析期间已更换而通知尚未到达。每次只接续不同的 token。
        if (token !== null) _viewPending = true;
      } while (_viewPending);
    } finally {
      _viewImporting = false;
    }
  }

  async function importViewFile(bridge, meta) {
      // 若此时恰有其他导入任务占用 _busy，先等待其释放（最多 30s），避免丢弃待导入文件
      let waitLoops = 0;
      while (_busy && waitLoops < 150) {
        await new Promise((r) => setTimeout(r, 200));
        waitLoops++;
      }
      if (_busy) {
        if (_app && _app.showToast) _app.showToast('当前正在导入其他题库，请稍候重试打开文件');
        return 'busy';
      }

      const rawChunk = meta.chunk > 0 ? meta.chunk : 262143;
      // 对齐为 3 的倍数，兼顾按片独立 base64 解码与兼容旧版桥接
      const chunk = Math.max(3, rawChunk - (rawChunk % 3));
      const bytes = new Uint8Array(meta.size);
      let writeOff = 0;
      let chunkCount = 0;

      try {
        const importToken = meta.token;
        for (let off = 0; off < meta.size; off += chunk) {
          const b64 = await Promise.resolve(
            importToken != null
              ? bridge.pendingImportChunk(off, chunk, importToken)
              : bridge.pendingImportChunk(off, chunk)
          );
          if (!b64) throw new Error('分片读取为空');
          const piece = base64ToBytes(b64);
          if (piece.length !== Math.min(chunk, bytes.length - writeOff)) {
            throw new Error('题库文件分片长度异常');
          }
          bytes.set(piece, writeOff);
          writeOff += piece.length;
          chunkCount++;
          if (chunkCount % 40 === 0 && _app && _app.showToast) {
            _app.showToast('正在读取「' + meta.name + '」' + Math.min(100, Math.round(writeOff / meta.size * 100)) + '%…');
          }
        }
      } catch (e) {
        // 读取失败时保留当前文件供下次打开重试，不提前消费 token。
        console.error('[shell] native chunk read failed:', e);
        if (_app && _app.showToast) _app.showToast('题库文件读取失败，请改用「导入题库包」选择文件');
        return;
      }

      const imported = await importAndApply(bytes, meta.name || '题库包', null, { transferable: true });
      if (imported) {
        try {
          if (meta.token != null) await bridge.consumePendingImport(meta.token);
          else await bridge.consumePendingImport();
        } catch (e2) {}
      }
  }

  async function afterImport(bank) {
    const prevBankId = _app && _app.currentBankId != null ? String(_app.currentBankId) : '';
    const idx = _app.banks.findIndex(b => String(b.id) === String(bank.id));
    const wasEmpty = !_app.getCurrentBank();
    const willSwitchBank = !_app.currentBankId || idx < 0 || wasEmpty;
    if (willSwitchBank && prevBankId && prevBankId !== String(bank.id) && _app && typeof _app.flushAllPendingSaves === 'function') {
      _app.flushAllPendingSaves();
    }

    // 重建 banks 数组（保持导入顺序），替换同 id 旧数据
    if (idx >= 0) _app.banks.splice(idx, 1, bank);
    else _app.banks.push(bank);
    window.QUESTION_BANKS = _app.banks;

    if (_app && typeof _app.loadBankData === 'function' && bank && bank.id != null) {
      _app.loadBankData(bank.id);
    }

    if (willSwitchBank) {
      _app.currentBankId = bank.id;
      _app.currentChapterId = 'all';
      _app.currentSectionId = null;
      _app.currentPlaylistId = null;
      _app.causeFilterMode = 'all';
      _app.wrongCountFilter = 'all';
      _app.multiTempSelection = [];
      _app.sessionRetriedMap = {};
      _app.revealedRecordsMap = {};
      if (_app._twinCache && typeof _app._twinCache.clear === 'function') _app._twinCache.clear();
      if (typeof _app.clearStealthState === 'function') _app.clearStealthState();
      else { _app._activeStealthQuestion = null; _app._viewingStealthQuestion = null; }
      _app._stealthStreak = 0;
      _app.currentIndex = 0;
      _app.filterMode = 'all';
      if (_app.loadUserVocab) _app.userVocabList = _app.loadUserVocab(); // 壳适配：切库后生词表按库重载，防跨库串写
    }
    // 卸载非当前激活大题库内存（若当前正在别的库上更新了非激活库，或切到了新库）
    dehydrateInactiveBanks(_app.banks, _app.currentBankId);
    if (_app.invalidateSearchIndex) _app.invalidateSearchIndex(bank.id);

    _app.saveLastState && _app.saveLastState();
    _app.renderBankDrawerContent && _app.renderBankDrawerContent();
    _app.applyScopeAndRender && _app.applyScopeAndRender(false,{restorePosition:idx>=0 && _app.currentBankId===bank.id});
    if (idx>=0 && _app.currentBankId===bank.id) _app.saveLastState?.();
    notifyNotEmptyState();
    if (_app && _app.closeBankDrawer) _app.closeBankDrawer();
    if (_app && _app.showToast) {
      const totalQ = bank.questionCount || (Array.isArray(bank.questions) ? bank.questions.length : 0);
      _app.showToast(idx >= 0
        ? '题库「' + bank.name + '」共 ' + totalQ + ' 题' + (bank.lastUpdate?' · 专项复习中可查看修订':'')
        : '题库「' + bank.name + '」导入成功，共 ' + totalQ + ' 题');
    }
  }

  function pickFile() {
    const input = document.getElementById('shell-bank-file-input');
    if (!input) return;
    input.value = '';
    input.click();
  }

  function notifyEmptyState() {
    const el = document.getElementById('shell-empty-state');
    if (el) el.style.display = 'flex';
    window.AbyssUI?.syncEmptyWave?.();
  }
  function notifyNotEmptyState() {
    const el = document.getElementById('shell-empty-state');
    if (el) el.style.display = 'none';
    window.AbyssUI?.syncEmptyWave?.();
  }
  function onBootFailSafe() { /* 预留钩子：启动兜底（使用须知流程已与 lianti 对齐，由 app.js 原生逻辑驱动） */ }

  function initUI(app) {
    _app = app;
    document.getElementById('settings-edit-doc-bank')?.addEventListener('click',editLocalDocument);
    const input = document.getElementById('shell-bank-file-input');
    if (input) input.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) handleFile(f);
    });
    ['drawer-import-bank-btn', 'settings-act-import-bank', 'shell-empty-import-btn'].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) btn.addEventListener('click', () => {
        if (_app && _app.closeSettingsDrawer) _app.closeSettingsDrawer();
        if (_app && _app.closeBankDrawer) _app.closeBankDrawer();
        pickFile();
      });
    });

    // 题库抽屉：导入题库的删除按钮（捕获阶段拦截，避免触发切换题库）
    const list = document.getElementById('banks-tab-list');
    if (list) list.addEventListener('click', (ev) => {
      const del = ev.target.closest('.bank-tab-del');
      if (!del) return;
      ev.stopPropagation();
      ev.preventDefault();
      const bId = del.dataset.bankId;
      const b = _app.banks.find(x => String(x.id) === String(bId));
      if (!_app.showConfirm) return;
      _app.showConfirm({
        title: '删除题库',
        message: '删除题库「' + (b ? b.name : '') + '」？该题库的答题记录、错题本和收藏将一并清除。生词与文字笔记将保存在学习助手的离库资料中。',
        icon: 'i-trash',
        confirmText: '删除',
        confirmClass: 'danger',
        onConfirm: async () => {
          await deleteBank(bId);
          const i = _app.banks.findIndex(x => String(x.id) === String(bId));
          if (i >= 0) _app.banks.splice(i, 1);
          window.QUESTION_BANKS = _app.banks;
          if (String(_app.currentBankId) === String(bId)) {
            const next = _app.banks[0];
            if (next && next._lazyStub) {
              try {
                const hydrated = await loadBankById(next.id);
                if (hydrated) {
                  Object.assign(next, hydrated);
                  next._lazyStub = false;
                }
              } catch (e) {
                console.warn('[shell] 删除当前库后水合下一库失败:', e);
              }
            }
            _app.currentBankId = next ? next.id : null;
            _app.currentChapterId = 'all';
            _app.currentSectionId = null;
            _app.currentPlaylistId = null;
            _app.causeFilterMode = 'all';
            _app.wrongCountFilter = 'all';
            _app.multiTempSelection = [];
            _app.sessionRetriedMap = {};
            _app.revealedRecordsMap = {};
            if (_app._twinCache && typeof _app._twinCache.clear === 'function') _app._twinCache.clear();
            if (typeof _app.clearStealthState === 'function') _app.clearStealthState();
            else { _app._activeStealthQuestion = null; _app._viewingStealthQuestion = null; }
            _app._stealthStreak = 0;
            _app.currentIndex = 0;
            _app.filterMode = 'all';
            if (_app.loadUserVocab) _app.userVocabList = _app.loadUserVocab(); // 壳适配：切库后生词表按库重载，防跨库串写
            _app.saveLastState && _app.saveLastState();
            _app.applyScopeAndRender && _app.applyScopeAndRender();
            if (!next) notifyEmptyState();
          }
          _app.renderBankDrawerContent && _app.renderBankDrawerContent();
          if (_app.showToast) _app.showToast('题库已删除');
        }
      });
    }, true);

    // 调试/自动化测试入口 + 原生点开文件回调
    window.__shellImportBytes = importBytes;
    window.__shellNotifyViewFile = () => { notifyViewFile(); };
  }

  /**
   * 局部应用题库勘误微补丁（不重下整包，秒级更新错题干、选项、答案、解析与新增题）。
   * @param {Object} patchData 补丁 JSON 对象 { bankId, bankName, patchVersion, questions }
   * @returns {Promise<{bankId:string, updated:number, added:number, patchVersion:string}>}
   */
  async function applyBankPatch(patchData) {
    if (!patchData || typeof patchData !== 'object' || !Array.isArray(patchData.questions)) {
      throw new Error('题库勘误补丁格式无效');
    }
    if (_busy) {
      throw new Error('正在执行题库导入或更新操作，请稍后再试');
    }
    _busy = true;
    try {
      const metas = (await dbGetAllFrom(META_STORE)) || [];
      const normName = s => String(s || '').replace(/\s+/g, '').toLowerCase();
      let targetMeta = patchData.bankId != null
        ? metas.find(m => String(m.id) === String(patchData.bankId))
        : null;
      if (!targetMeta && patchData.bankName) {
        const targetKey = normName(patchData.bankName);
        targetMeta = metas.find(m => normName(m.name) === targetKey);
      }
      // 兜底从当前内存 _app.banks 匹配（兼容无预先写入 meta 的测试场景）
      if (!targetMeta && _app && Array.isArray(_app.banks)) {
        targetMeta = (patchData.bankId != null && _app.banks.find(b => String(b.id) === String(patchData.bankId)))
          || (patchData.bankName && _app.banks.find(b => normName(b.name) === normName(patchData.bankName)));
      }
      if (!targetMeta) {
        throw new Error('本地尚未安装对应题库，请先完整导入主包');
      }

      let bank = await loadBankById(targetMeta.id);
      if (!bank && _app && Array.isArray(_app.banks)) {
        bank = _app.banks.find(b => String(b.id) === String(targetMeta.id));
      }
      if (!bank || !Array.isArray(bank.questions)) {
        throw new Error('无法读取本地完整题库数据');
      }

      if (bank.stableBankId || bank.revisionMaps) throw new Error('此库需要校验修订链，请下载完整题库包');
      const byId = new Map();
      for (let i = 0; i < bank.questions.length; i++) {
        const q = bank.questions[i];
        if (q && q.id != null) byId.set(String(q.id), q);
      }

      // 修补：命中原题时无条件继承 prev.type（使大题/填空仅传 {id, answer} 也不会被当单选截断），并对齐共用字段别名
      const preparedQuestions = patchData.questions.map(rq => {
        if (!rq || typeof rq !== 'object') return rq;
        const pqId = pick(rq, FIELD_ALIASES.id);
        const prev = pqId != null ? byId.get(String(pqId)) : null;
        if (prev) {
          const cloned = Object.assign({}, rq);
          if (pick(rq, FIELD_ALIASES.type) === undefined && prev.type) {
            cloned.type = prev.type;
          }
          const hasOpts = hasAnyField(rq, FIELD_ALIASES.options);
          if (!hasOpts && Array.isArray(prev.options) && prev.options.length) {
            cloned.options = prev.options;
          }
          return cloned;
        }
        return rq;
      });
      const existingChapters = Array.isArray(bank.chapters)
        ? bank.chapters.map(c => Object.assign({}, c, {
          sections: Array.isArray(c.sections) ? c.sections.map(s => Object.assign({}, s)) : []
        }))
        : undefined;
      const normRes = normalizeBank({ name: bank.name, chapters: existingChapters, questions: preparedQuestions }, bank.name);

      let updated = 0, added = 0;
      const rawList = patchData.questions;
      const normList = normRes.questions || [];
      for (let i = 0; i < normList.length; i++) {
        const nq = normList[i];
        const rq = rawList[i] || {};
        const rqId = pick(rq, FIELD_ALIASES.id);
        const qid = rqId != null ? String(rqId) : (nq && nq.id != null ? String(nq.id) : '');
        if (!qid) continue;
        const existing = byId.get(qid);
        if (existing) {
          if (hasAnyField(rq, FIELD_ALIASES.question)) existing.question = nq.question;
          if (hasAnyField(rq, FIELD_ALIASES.options)) existing.options = nq.options;
          if (hasAnyField(rq, FIELD_ALIASES.answer)) existing.answer = nq.answer;
          if (hasAnyField(rq, FIELD_ALIASES.type)) existing.type = nq.type;
          if (hasAnyField(rq, FIELD_ALIASES.analysis)) existing.analysis = nq.analysis;
          if (hasAnyField(rq, FIELD_ALIASES.translation)) {
            if (nq.translation !== undefined) existing.translation = nq.translation;
            else delete existing.translation;
          }
          if (hasAnyField(rq, FIELD_ALIASES.optionTranslations)) {
            if (nq.optionTranslations !== undefined) existing.optionTranslations = nq.optionTranslations;
            else delete existing.optionTranslations;
          }
          if (hasAnyField(rq, FIELD_ALIASES.vocabList)) {
            if (nq.vocabList !== undefined) existing.vocabList = nq.vocabList;
            else delete existing.vocabList;
          }
          if (hasAnyField(rq, FIELD_ALIASES.points)) {
            if (nq.points !== undefined) existing.points = nq.points;
            else delete existing.points;
            if (rq.keyPoints !== undefined) existing.keyPoints = rq.keyPoints;
            else if (nq.points === undefined) delete existing.keyPoints;
          }
          if (hasAnyField(rq, FIELD_ALIASES.twinId)) {
            if (nq.twin_id !== undefined) existing.twin_id = nq.twin_id;
            else delete existing.twin_id;
          }
          if (hasAnyField(rq, FIELD_ALIASES.deepAnalysis)) {
            if (nq.deepAnalysis !== undefined) existing.deepAnalysis = nq.deepAnalysis;
            else delete existing.deepAnalysis;
          }
          if (hasAnyField(rq, ['blanks', '空位', 'blankAnswers'])) {
            if (nq.blanks !== undefined) existing.blanks = nq.blanks;
            else delete existing.blanks;
          }
          if (hasAnyField(rq, ['kind', '子类型'])) {
            if (nq.kind !== undefined) existing.kind = nq.kind;
            else delete existing.kind;
          }
          updated++;
        } else {
          nq.id = qid;
          if (Array.isArray(bank.chapters) && bank.chapters.length && !bank.chapters.some(c => String(c.id) === String(nq.chapterId))) {
            const matchedNormCh = Array.isArray(normRes.chapters)
              ? normRes.chapters.find(c => String(c.id) === String(nq.chapterId))
              : null;
            if (matchedNormCh) {
              bank.chapters.push(Object.assign({}, matchedNormCh, {
                sections: Array.isArray(matchedNormCh.sections) ? matchedNormCh.sections.map(s => Object.assign({}, s)) : []
              }));
            } else {
              nq.chapterId = bank.chapters[0].id;
              nq.chapterTitle = bank.chapters[0].title;
            }
          }
          bank.questions.push(nq);
          byId.set(qid, nq);
          added++;
        }
      }

      if (added > 0 && Array.isArray(bank.chapters)) {
        recountBankSections(bank.chapters, bank.questions);
      }

      cleanLegacyBank(bank);
      bank.patchVersion = String(patchData.patchVersion || Date.now());
      bank.questionCount = bank.questions.length;
      bank._lazyStub = false;

      const meta = extractBankMeta(bank, {
        id: bank.id,
        name: bank.name,
        importedAt: bank.importedAt || Date.now(),
        count: bank.questionCount
      });
      const rec = await encodeBankRecord(bank, meta);
      await dbPutBankAndMeta(rec, meta);
      await ShellSearchIndex.saveIndexForBank(bank);

      if (_app) {
        if (typeof _app.invalidateSearchIndex === 'function') {
          _app.invalidateSearchIndex(bank.id);
        } else if (_app._searchIndexBankId === String(bank.id)) {
          _app._searchIndex = null;
          _app._searchIndexBankId = null;
        }
      }

      if (_app && Array.isArray(_app.banks)) {
        const idx = _app.banks.findIndex(b => String(b.id) === String(bank.id));
        if (idx >= 0) {
          if (String(_app.currentBankId) === String(bank.id)) {
            _app.banks.splice(idx, 1, bank);
            window.QUESTION_BANKS = _app.banks;
            if (typeof _app.clearStealthState === 'function') _app.clearStealthState();
            else { _app._activeStealthQuestion = null; _app._viewingStealthQuestion = null; }
            _app.renderBankDrawerContent && _app.renderBankDrawerContent();
            _app.applyScopeAndRender && _app.applyScopeAndRender();
          } else {
            if (!_app.banks[idx]._lazyStub) {
              _app.banks.splice(idx, 1, bank);
              dehydrateInactiveBanks(_app.banks, _app.currentBankId);
            } else {
              _app.banks[idx].questionCount = bank.questionCount;
              _app.banks[idx].patchVersion = bank.patchVersion;
            }
            window.QUESTION_BANKS = _app.banks;
            _app.renderBankDrawerContent && _app.renderBankDrawerContent();
          }
        }
      }
      return { bankId: String(bank.id), updated, added, patchVersion: bank.patchVersion };
    } finally {
      _busy = false;
    }
  }

