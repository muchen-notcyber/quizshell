// [分片→shell_importer.js] 题库导入主流程：字节解析、落库、懒加载存根、按需装载/卸载、删除｜只改分片；改完 npm run build:parts
  // ================= 导入主流程 =================
  const _pendingVaultUpgrades = new Set();

  async function importBytes(bytes, filename, onProgress, options) {
    filename = filename || '题库包';
    const opts = Object.assign({}, options || {});
    let bank = null;

    if (isQzbk(bytes) && bytes[4] === 4) {
      const resolvedV4 = await resolveQzbkV4KeyBytes(bytes, opts);
      opts.v4KeyBytes = resolvedV4.keyU8;
    }

    // 优先在独立 Web Worker 线程完成解密、ZIP 解析、JSON 反序列化、图片提取与倒排索引构建（百兆包零卡顿）
    let prebuiltSearchIndex = null;
    if (opts.useWorker !== false) {
      const workerRes = await parseBytesInWorker(bytes, filename, onProgress, opts);
      if (workerRes && workerRes.status === 'done' && workerRes.data) {
        const wd = workerRes.data;
        if (onProgress) onProgress(90, '正在整理题目与章节…');
        if (!wd.isZip && wd.parsedJson.format==='quiz-answer-delta-1') return importAnswerDelta(wd.parsedJson,opts);
        bank = normalizeBank(wd.parsedJson, filename.replace(/\.(bank|zip|json)$/i, ''));
        if (wd.isZip && wd.hasZipImages) {
          if (onProgress) onProgress(93, '正在索引题目插图…');
          bank = inlineImagesFromWorker(bank, wd.images, true);
        }
        cleanLegacyBank(bank);
        prebuiltSearchIndex = wd.searchIndex || null;
      } else if (workerRes && workerRes.status === 'detached_fallback') {
        throw workerRes.error || new Error('后台解析缓冲区不可用，请重试');
      } else if (workerRes && workerRes.restoredBytes) {
        bytes = workerRes.restoredBytes;
      }
    }

    // 降级或不支持 Worker 的环境：直接在主线程异步分段执行
    if (!bank) {
      // 检查是否为专有 QZBK 格式（v2 专有格式：低版本无法解析，高版本向下兼容）
      let zipBytes = bytes;
      if (isQzbk(bytes)) {
        if (onProgress) onProgress(10, '正在解密题库数据…');
        zipBytes = await unpackQzbk(bytes, onProgress, opts.v4KeyBytes);
      }
      const head = zipBytes.length > 4 ? String.fromCharCode(zipBytes[0], zipBytes[1]) : '';
      if (head === 'PK') {
        if (onProgress) onProgress(55, '正在解析压缩包目录…');
        const files = await readZip(zipBytes);
        // 找 bank.json：优先根目录的 bank.json / 题库.json / manifest.json / 任意唯一根 json（排除伴生 deep_analysis/ai_analysis）
        const jsonNames = [...files.keys()].filter(n => /\.json$/i.test(n) && !n.includes('/') && !/^(?:deep_analysis|ai_analysis)\.json$/i.test(n));
        const preferred = jsonNames.find(n => /^bank\.json$/i.test(n))
          || jsonNames.find(n => /^(题库|题库包|manifest|questions)\.json$/i.test(n))
          || (jsonNames.length === 1 ? jsonNames[0] : null);
        if (!preferred) {
          throw new Error('题库包里没有找到 bank.json（需放在压缩包根目录）。普通附件请先在本机解压，再单独选择文档');
        }
        const jsonEnt = files.get(preferred);
        const jsonBytes = jsonEnt.method === 8
          ? await inflate(jsonEnt.raw, jsonEnt.uncompSize, jsonEnt.crc)
          : jsonEnt.raw;
        const text = new TextDecoder('utf-8').decode(jsonBytes);
        if (onProgress) onProgress(70, '正在整理题目与章节…');
        let parsedJson;
        try {
          parsedJson = JSON.parse(text.replace(/^\uFEFF/, ''));
        } catch (err) {
          throw new Error('题库包内的 bank.json 格式损坏，无法解析：' + (err && err.message ? err.message : '未知语法错误'));
        }
        if (!parsedJson || typeof parsedJson !== 'object') {
          throw new Error('题库包内的 bank.json 根节点必须是合法的 JSON 对象');
        }
        // 挂载包内伴生离线精讲 deep_analysis.json / ai_analysis.json (T5)
        try {
          const daName = [...files.keys()].find(n => /^(?:deep_analysis|ai_analysis)\.json$/i.test(n.split('/').pop()));
          if (daName) {
            const daEnt = files.get(daName);
            const daBytes = daEnt.method === 8 ? await inflate(daEnt.raw, daEnt.uncompSize, daEnt.crc) : daEnt.raw;
            const daObj = JSON.parse(new TextDecoder('utf-8').decode(daBytes).replace(/^\uFEFF/, ''));
            const daMap = (daObj && daObj.entries && typeof daObj.entries === 'object' && !Array.isArray(daObj.entries))
              ? daObj.entries
              : ((daObj && daObj.items && typeof daObj.items === 'object' && !Array.isArray(daObj.items)) ? daObj.items : daObj);
            const daBankId = (daObj && daObj.bankId) ? String(daObj.bankId) : '';
            const daQList = pick(parsedJson, ['questions', '题目', '题库', 'items', 'list', 'data']);
            if (daMap && typeof daMap === 'object' && Array.isArray(daQList)) {
              daQList.forEach(qq => {
                if (!qq || pick(qq, FIELD_ALIASES.deepAnalysis)) return;
                const qidVal = pick(qq, FIELD_ALIASES.id);
                const qidKey = qidVal != null ? String(qidVal) : '';
                let daHitKey = '';
                if (qidKey && Object.prototype.hasOwnProperty.call(daMap, qidKey) && daMap[qidKey]) daHitKey = qidKey;
                else if (daBankId && qidKey && Object.prototype.hasOwnProperty.call(daMap, daBankId + ':' + qidKey) && daMap[daBankId + ':' + qidKey]) daHitKey = daBankId + ':' + qidKey;
                if (daHitKey) {
                  const daRawVal = daMap[daHitKey];
                  if (typeof daRawVal === 'string') {
                    qq.deepAnalysis = daRawVal;
                  } else if (daRawVal && typeof daRawVal === 'object') {
                    if (daRawVal.summary || daRawVal.examPoint || daRawVal.correctReason || daRawVal.optionAnalysis || daRawVal.pitfalls || daRawVal.principle || daRawVal.plainExplanation) {
                      qq.deepAnalysis = daRawVal;
                    } else {
                      qq.deepAnalysis = String(daRawVal.content || daRawVal.explanation || '');
                    }
                  }
                }
              });
            }
          }
        } catch (_) {}
        bank = normalizeBank(parsedJson, filename.replace(/\.(bank|zip|json)$/i, ''));
        if (onProgress) onProgress(85, '正在优化题目插图…');
        bank = await inlineImages(bank, files);
        cleanLegacyBank(bank);
        // 其余 json（如分文件题目）暂不支持，文档说明
      } else {
        const text = new TextDecoder('utf-8').decode(zipBytes);
        let parsedJson;
        try {
          parsedJson = JSON.parse(text.replace(/^\uFEFF/, ''));
        } catch (err) {
          throw new Error('题库文件格式损坏，无法解析为 JSON：' + (err && err.message ? err.message : '未知语法错误'));
        }
        if (!parsedJson || typeof parsedJson !== 'object') {
          throw new Error('题库 JSON 根节点必须是合法的 JSON 对象');
        }
        if (parsedJson.format==='quiz-answer-delta-1') return importAnswerDelta(parsedJson,opts);
        bank = normalizeBank(parsedJson, filename.replace(/\.(bank|zip|json)$/i, ''));
        bank = await inlineImages(bank, null);
        if(!opts[localDocument])cleanLegacyBank(bank);
      }
    }
    if(opts[privateJson]&&!bank.stableBankId)bank.localJson=true;
    if(opts[localDocument]){
      bank.documentDraft=opts[localDocument];
      if(opts[privateJson]){
        bank.id=opts[privateJson].id;
        delete bank.stableBankId;
        bank.localJson=true;
      }
    }
    bank.imported = true;
    bank.importedAt = Date.now();
    bank._srcName = filename;
    bank._lazyStub = false;
    bank.questionCount = Array.isArray(bank.questions) ? bank.questions.length : 0;

    if (onProgress) onProgress(95, '正在核对题库版本…');
    const imgs = Array.isArray(bank._extractedImages) ? bank._extractedImages : [];
    delete bank._extractedImages;
    if (opts.legacyTargetId && !bank.stableBankId) moveLegacyImages(bank,imgs,String(opts.legacyTargetId));
    if (_app?.examSession) throw new Error('请先结束模考再导入题库');
    const existing=await dbGetFrom(STORE,bank.id);
    if(opts[privateJson]?.id){
      const prior=await decodeBankRecord(existing,false);
      if(!prior?.localJson||prior.stableBankId||prior.importedAt!==opts[privateJson].at||revisionKey(prior)!==bank.baseRevision)
        throw Error('本机题库已变化，请重新打开校对');
    }
    if(opts[localDocument]&&existing&&!opts[privateJson]){
      const prior=await decodeBankRecord(existing,false);
      if(!prior?.documentDraft)throw Error('该题库不可直接修改');
    }
    if(opts[localDocument] && !!bank.baseRevision!==!!existing)throw Error('本机题库已变化，请重新打开校对');
    if (opts.legacyTargetId && (!existing || bank.stableBankId)) throw new Error('请在原库中选择对应的旧格式全量包');
    if (bank.stableBankId || existing) {
      bank.imageHashes=imageHashes(imgs);
      for (const q of bank.questions) {
        if (bank.stableBankId && (imageSignatures(q,bank.imageHashes).includes('?') ||
            [q.question,q.analysis,...q.options.map(o=>o.text)].some(t=>String(t).includes('img-missing')))) throw new Error(q.id+' 缺少必要题图');
      }
      bank.contentStamp=packageStamp(bank);
      if (existing) return installRevision(bank,imgs,existing,opts);
    }
    return saveNewBank(bank,imgs,prebuiltSearchIndex,onProgress);
  }

  function moveLegacyImages(bank,imgs,target) {
    if (!/^imp_[\w.-]+$/.test(target)) throw new Error('请选择已导入的旧版库');
    const prefix=bank.id+'::';
    bank.id=target;
    for (const i of imgs) { i.key=target+'::'+i.key.slice(prefix.length); i.bankId=target; }
    const replace=html=>String(html||'').split('data-qzimg="'+prefix).join('data-qzimg="'+target+'::');
    for (const q of bank.questions) {
      q.question=replace(q.question); q.analysis=replace(q.analysis);
      for (const o of q.options) o.text=replace(o.text);
    }
  }

  async function saveNewBank(bank,imgs,prebuiltSearchIndex,onProgress) {
    if (imgs.length) {
      await ShellImageStore.saveImagesBatch(imgs);
    }
    const meta = extractBankMeta(bank, { id: bank.id, name: bank.name, importedAt: bank.importedAt, count: bank.questionCount });
    const rec = await encodeBankRecord(bank, meta);
    if(bank.documentDraft){
      // A fresh document has no binary images. Commit all required stores together.
      const index=ShellSearchIndex.buildIndexForBank(bank,false);
      await idbTxStore([STORE,META_STORE,INDEX_STORE],'readwrite',([banks,metadata,indices])=>{
        banks.add(rec);metadata.put(meta);if(index)indices.put(index);
      });
      ShellSearchIndex.clearMemoryCache();
      return bank;
    }
    await dbPutBankAndMeta(rec, meta);
    await ShellImageStore.deleteBankImages(bank.id, new Set(imgs.map(it => String(it.key))));
    await ShellSearchIndex.savePrebuiltIndex(bank, prebuiltSearchIndex);
    if (onProgress) onProgress(100, '题库导入完成！');
    return bank;
  }

  // 🚀 极速内存直存：针对预处理好 Base64 插图与规范章节的题库对象，0.05秒毫秒级秒存入库
  async function importBankDirect(bank, onProgress) {
    if (!bank || !bank.questions) throw new Error('题库对象无效');
    if (bank.stableBankId) {
      return importBytes(new TextEncoder().encode(JSON.stringify(bank)),'bank.json',onProgress,{useWorker:false});
    }
    if (!bank.id) bank.id = 'imp_' + fnv1a(bank.name || '导入题库');
    bank.imported = true;
    bank.importedAt = Date.now();
    delete bank.localJson;delete bank.documentDraft;
    cleanLegacyBank(bank);
    if (await dbGetFrom(STORE,bank.id)) throw new Error('已有题库请通过全量导入预览更新');

    if (onProgress) onProgress(30, '正在验证题库章节…');
    if (Array.isArray(bank.chapters)) {
      bank.chapters.forEach(ch => {
        ch.questionCount = bank.questions.filter(q => q.chapterId === ch.id).length;
      });
    }
    bank._lazyStub = false;
    bank.questionCount = bank.questions.length;

    if (onProgress) onProgress(80, '正在安全加密存入本地数据库…');
    const meta = extractBankMeta(bank, { id: bank.id, name: bank.name, importedAt: bank.importedAt, count: bank.questionCount });
    const rec = await encodeBankRecord(bank, meta);
    await dbPutBankAndMeta(rec, meta);
    await ShellSearchIndex.saveIndexForBank(bank);
    if (onProgress) onProgress(100, '题库装配完成！');
    return bank;
  }

  /**
   * 提取轻量化题库元数据（不含 questions 题目正文与插图），用于冷启动毫秒级展示题库列表。
   * @param {Object} bank 完整题库对象
   * @param {Object} [fallbackRec] 数据库存储外层记录兜底
   * @returns {Object} 题库元数据对象
   */
  function extractBankMeta(bank, fallbackRec) {
    const count = (bank && Array.isArray(bank.questions) && !bank._lazyStub)
      ? bank.questions.length
      : Number((bank && bank.questionCount) || (fallbackRec && fallbackRec.count) || 0);
    return {
      id: bank.id,
      name: bank.name || (fallbackRec && fallbackRec.name) || '未命名题库',
      shortName: bank.shortName,
      stableBankId:bank.stableBankId, revision:bank.revision, revisionMaps:bank.revisionMaps,
      contentStamp:bank.contentStamp, mappingStamp:bank.mappingStamp, retiredIds:bank.retired?.map(q=>q.id),
      description: bank.description || '',
      isEnglish: Boolean(bank.isEnglish),
      chapters: Array.isArray(bank.chapters) ? bank.chapters : [],
      imported: bank.imported !== false,
      importedAt: bank.importedAt || (fallbackRec && fallbackRec.importedAt) || Date.now(),
      questionCount: count,
      patchVersion: String(bank.patchVersion || (fallbackRec && fallbackRec.patchVersion) || ''),
      localJson:bank.localJson, editableDocument:!!bank.documentDraft, _srcName: bank._srcName || ''
    };
  }

  /**
   * 构造尚未加载题目正文的轻量占位题库对象。
   * @param {Object} meta 题库元数据
   * @returns {Object} 带 _lazyStub 标记的占位题库
   */
  function makeLazyStub(meta) {
    return Object.assign({}, meta, {
      questions: [],
      _lazyStub: true,
      questionCount: Number(meta && meta.questionCount) || 0
    });
  }

  async function dbPutBankAndMeta(rec, meta) {
    return await idbTxStore([STORE, META_STORE], 'readwrite', ([bankStore, metaStore]) => {
      bankStore.put(rec);
      metaStore.put(meta);
    });
  }

  /** 获取当前设备用于本地 IndexedDB Vault 加密的稳定设备标识。 */
  async function resolveLocalVaultDeviceId() {
    try {
      if (typeof window !== 'undefined' && window.ShellActivation) {
        if (typeof window.ShellActivation.ensureStableDeviceId === 'function') {
          const d = await window.ShellActivation.ensureStableDeviceId();
          if (d) return String(d);
        }
        if (typeof window.ShellActivation.getDeviceId === 'function') {
          const d2 = window.ShellActivation.getDeviceId();
          if (d2) return String(d2);
        }
      }
      if (typeof window !== 'undefined' && window.__SecurityEngine && typeof window.__SecurityEngine.getAndroidId === 'function') {
        const aid = window.__SecurityEngine.getAndroidId();
        if (aid) return String(aid);
      }
    } catch (_) {}
    return 'LOCAL_FALLBACK';
  }

  /** 将题库对象加密封装为 QZV1 IndexedDB 记录（防止直接拷贝数据库文件窃取明文题库）。 */
  async function encodeBankRecord(bank, meta) {
    const baseRec = {
      id: bank.id,
      name: bank.name || (meta && meta.name) || '未命名题库',
      importedAt: bank.importedAt || (meta && meta.importedAt) || Date.now(),
      count: Array.isArray(bank.questions) ? bank.questions.length : Number(bank.questionCount || 0)
    };
    const qc = (typeof window !== 'undefined' && window.QuizCrypto) ? window.QuizCrypto : null;
    if (qc && typeof qc.encryptVaultJson === 'function') {
      try {
        const devId = await resolveLocalVaultDeviceId();
        const encBank = await qc.encryptVaultJson(bank, devId);
        return Object.assign(baseRec, {
          encVer: 1,
          encBank: encBank,
          bank: null,
          dataJson: null
        });
      } catch (e) {
        console.warn('[shell] 本地 Vault 加密失败，回落标准存储:', e);
      }
    }
    return Object.assign(baseRec, { bank: bank, dataJson: null });
  }

  /** 解密并还原 IndexedDB 中的题库记录（透明兼容历史明文记录并静默升级）。 */
  async function decodeBankRecord(r, upgrade = true) {
    if (!r) return null;
    if (r.encVer === 1 && r.encBank) {
      const qc = (typeof window !== 'undefined' && window.QuizCrypto) ? window.QuizCrypto : null;
      if (!qc || typeof qc.decryptVaultJson !== 'function') return null;
      try {
        const devId = await resolveLocalVaultDeviceId();
        const rawBytes = r.encBank instanceof Uint8Array
          ? r.encBank
          : (r.encBank instanceof ArrayBuffer ? new Uint8Array(r.encBank) : new Uint8Array(Object.values(r.encBank)));
        const bank = await qc.decryptVaultJson(rawBytes, devId);
        return bank || null;
      } catch (e) {
        console.warn('[shell] 本地加密题库解密失败:', e);
        return null;
      }
    }
    try {
      const legacyBank = r.bank || (r.dataJson ? JSON.parse(r.dataJson) : null);
      if (upgrade && legacyBank && r.id != null && typeof window !== 'undefined' && window.QuizCrypto && typeof window.QuizCrypto.encryptVaultJson === 'function') {
        // 历史明文库延后到首屏稳定后低优先级升级为 QZV1，绝不在冷启动微任务阶段抢占主线程
        const bankKey = String(r.id);
        if (!_pendingVaultUpgrades.has(bankKey)) {
          _pendingVaultUpgrades.add(bankKey);
          const runUpgrade = async () => {
            try {
              const cur = await dbGetFrom(STORE, r.id);
              if (!cur || cur.encVer === 1) return;
              const meta = extractBankMeta(legacyBank, cur);
              const encRec = await encodeBankRecord(legacyBank, meta);
              if (encRec && encRec.encVer === 1) await dbPutTo(STORE, encRec);
            } catch (_) {} finally {
              _pendingVaultUpgrades.delete(bankKey);
            }
          };
          setTimeout(() => {
            if (typeof requestIdleCallback === 'function') {
              requestIdleCallback(() => { runUpgrade(); }, { timeout: 3000 });
            } else {
              runUpgrade();
            }
          }, 10000);
        }
      }
      return legacyBank || null;
    } catch (_) {
      return null;
    }
  }

  /**
   * 按需从 IndexedDB 单条读取并水合指定 ID 的完整题库。
   * @param {string} bankId 目标题库 ID
   * @returns {Promise<Object|null>} 完整题库对象或 null
   */
  async function loadBankById(bankId) {
    if (bankId == null) return null;
    return hydrateBankRecord(await dbGetFrom(STORE, bankId));
  }

  async function hydrateBankRecord(r, storedMeta) {
    if (!r) return null;
    const bank = await decodeBankRecord(r);
    if (!bank) return null;
    cleanLegacyBank(bank);
    bank.imported = bank.imported !== false;
    bank._lazyStub = false;
    bank.questionCount = Array.isArray(bank.questions) ? bank.questions.length : 0;
    try {
      const meta = extractBankMeta(bank, r);
      if (!storedMeta || JSON.stringify(meta) !== JSON.stringify(storedMeta)) {
        await dbPutTo(META_STORE, meta);
      }
    } catch (_) {}
    return bank;
  }

  /**
   * 游标流式扫描老版本 v1 数据库的 banks 表提取元数据，避免全表 getAll() 触发内存峰值。
   * @returns {Promise<Array<Object>>} 元数据数组
   */
  async function migrateBankMetasByCursor() {
    const rawEntries = await runWithSharedDb(db => new Promise((resolve, reject) => {
      const collected = [];
      const tx = db.transaction(STORE, 'readonly');
      const store = tx.objectStore(STORE);
      const req = store.openCursor();
      req.onsuccess = (ev) => {
        const cursor = (ev && ev.target ? ev.target.result : req.result);
        if (!cursor) return;
        try {
          if (cursor.value) collected.push(cursor.value);
        } catch (_) {}
        cursor.continue();
      };
      req.onerror = () => reject(req.error || new Error('游标扫描题库失败'));
      tx.oncomplete = () => {
        resolve(collected);
      };
      tx.onerror = () => {
        reject(tx.error || new Error('游标扫描事务失败'));
      };
      tx.onabort = () => {
        reject(tx.error || new Error('游标扫描事务中止'));
      };
    }));
    const metas = [];
    for (let i = 0; i < rawEntries.length; i++) {
      const r = rawEntries[i];
      const b = await decodeBankRecord(r);
      if (b) metas.push(extractBankMeta(b, r));
    }
    if (metas.length > 0) {
      await idbTxStore(META_STORE, 'readwrite', metaStore => {
        metas.forEach(m => metaStore.put(m));
      });
    }
    return metas;
  }

  /**
   * 冷启动按需懒加载：仅读取全部题库元数据，并单键加载当前激活的那 1 门题库。
   * @param {string|null} preferredBankId 优先加载的题库 ID（通常取上次记录）
   * @returns {Promise<Array<Object>>} 混合完整激活题库与轻量占位题库的数组
   */
  async function loadBanksLazy(preferredBankId) {
    if (!ShellUserStore.isAvailable()) return [];
    // The bank selected on the previous visit can be read alongside its directory.
    const preferredRecord = preferredBankId == null ? null : dbGetFrom(STORE, preferredBankId).catch(() => null);
    let metas = await dbGetAllFrom(META_STORE);
    if (!metas || !metas.length) {
      metas = await migrateBankMetasByCursor();
    }
    if (!metas || !metas.length) return [];

    metas.sort((a, b) => (a.importedAt || 0) - (b.importedAt || 0));
    const matched = preferredBankId != null
      ? metas.find(m => String(m.id) === String(preferredBankId))
      : null;
    const activeMeta = matched || metas[0];
    const activeId = activeMeta.id;
    // 正文读取失败时保留目录、题数和原 ID。用户可重试或切到其他题库。
    let activeBank;
    try {
      const cachedRecord = matched && matched.id === preferredBankId ? await preferredRecord : null;
      activeBank = await hydrateBankRecord(cachedRecord || await dbGetFrom(STORE, activeId), activeMeta);
    }
    catch (err) { console.warn('[shell] 首选题库读取失败', err); }
    const out = metas.map(m => {
      if (String(m.id) !== String(activeId)) return makeLazyStub(m);
      if (activeBank && activeBank.questions?.length) return activeBank;
      return { ...makeLazyStub(m), _loadFailed: true };
    });
    return out;
  }

  /**
   * 卸载非当前激活的已导入大题库正文，仅保留轻量元数据占位以释放内存。
   * @param {Array<Object>} banks 题库列表
   * @param {string|number|null} keepBankId 需要保持水合状态的当前激活题库 ID
   * @returns {number} 本次卸载释放的题库数量
   */
  function dehydrateInactiveBanks(banks, keepBankId) {
    if (!ShellUserStore.isAvailable() || !Array.isArray(banks)) return 0;
    let released = 0;
    for (let i = 0; i < banks.length; i++) {
      const b = banks[i];
      if (!b || !b.imported || b._lazyStub) continue;
      if (keepBankId != null && String(b.id) === String(keepBankId)) continue;
      if (Array.isArray(b.questions) && b.questions.length > 0) {
        b.questionCount = b.questions.length;
        b.questions = [];
        b._lazyStub = true;
        released++;
      }
    }
    return released;
  }

  async function loadAllBanks() {
    const recs = await dbGetAll();
    recs.sort((a, b) => (a.importedAt || 0) - (b.importedAt || 0));
    const decoded = await Promise.all(recs.map(r => decodeBankRecord(r)));
    const banks = decoded.filter(Boolean);

    // 启动首屏极致流畅：后台空闲清洗历史题库，绝不阻塞冷启动首屏与事件循环
    const doBgClean = () => {
      try {
        banks.forEach(b => { if (b) cleanLegacyBank(b); });
      } catch (e) {}
    };
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(doBgClean, { timeout: 6000 });
    } else {
      setTimeout(doBgClean, 2000);
    }
    return banks;
  }

  // 旧格式题库清洗：analysis 烘焙卡 → 结构化字段（bank_cleaner.js 提供实现）
  function cleanLegacyBank(bank) {
    if(bank?.documentDraft)return;
    try {
      const stats = window.BankCleaner && window.BankCleaner.cleanBank(bank);
      if (stats && stats.questionsChanged) console.info('[shell] 已清洗旧格式题库「' + bank.name + '」:', stats);
    } catch (e) {
      console.warn('[shell] 题库清洗失败(不影响使用):', e);
    }
  }

  async function deleteBank(bankId) {
    if (_app?.createRecovery && _app.banks?.some(b=>String(b.id)===String(bankId))) await _app.createRecovery('删除题库前（学习记录）');
    if (_app?.archiveStudyNotes) {
      _app.flushInlineNoteDraft?.();
      _app.flushAllPendingSaves?.();
      await ShellUserStore.flush();
      const archive=_app.archiveStudyNotes(bankId);
      if (archive) {
        const key='lessonArchive';
        await dbPutTo(KV_STORE,{key,value:archive,updatedAt:Date.now()});
        if (digest(JSON.stringify((await dbGetFrom(KV_STORE,key))?.value||[]))!==digest(JSON.stringify(archive)))
          throw new Error('资料归档失败，已停止删除');
        ShellUserStore.replaceCommitted([{key,value:archive}],[]);
      }
    }
    const bidStr = String(bankId);
    if (_app) {
      if (String(_app.currentBankId) === bidStr && typeof _app.clearPendingSaveTimers === 'function') {
        _app.clearPendingSaveTimers();
      } else {
        ['_saveAnswersTimers', '_saveFavTimers', '_saveWrongTimers', '_saveNotesTimers', '_saveCausesTimers', '_saveFsrsTimers', '_savePlaylistsTimers', '_saveConfidenceTimers'].forEach(mapKey => {
          const m = _app[mapKey];
          if (m && typeof m.get === 'function') {
            const t = m.get(bankId) || m.get(bidStr);
            if (t) {
              clearTimeout(t);
              m.delete(bankId);
              m.delete(bidStr);
            }
          }
        });
      }
    }
    if (ShellUserStore && typeof ShellUserStore.flush === 'function') {
      await ShellUserStore.flush();
    }
    try {
      if (typeof localStorage !== 'undefined' && localStorage.getItem('quiz_active_bank_id') === bidStr) {
        localStorage.removeItem('quiz_active_bank_id');
      }
    } catch (_) {}
    await dbDelete(bankId);
    await dbDeleteFrom(IMG_STORE,restoreKey(bankId));
    await dbDeleteFrom(IMG_STORE,stageKey(bankId));
    await ShellImageStore.deleteBankImages(bankId);
    await ShellSearchIndex.deleteBankIndex(bankId);
    await ShellUserStore.remove('issues:' + bankId, 'quiz_issues_' + bankId);
    await ShellUserStore.remove('ink:' + bankId, 'quiz_ink_v1_' + bankId);
    await ShellUserStore.remove('notes:' + bankId, 'quiz_notes_v1_' + bankId);
    await ShellUserStore.remove('answers:' + bankId, 'quiz_answers_v2_' + bankId);
    await ShellUserStore.remove('vocab:' + bankId, 'quiz_user_vocab_' + bankId);
    await ShellUserStore.remove('learning:' + bankId, 'quiz_learning_v1_' + bankId);
    window.app?._books?.delete(String(bankId));
    await ShellUserStore.remove('fsrs:' + bankId, 'quiz_fsrs_v1_' + bankId);
    await ShellUserStore.remove('favorites:' + bankId, 'quiz_favorites_v2_' + bankId);
    await ShellUserStore.remove('wrong_counts:' + bankId, 'quiz_wrong_counts_v1_' + bankId);
    await ShellUserStore.remove('wrong_causes:' + bankId, 'quiz_wrong_causes_v1_' + bankId);
    await ShellUserStore.remove('playlists:' + bankId, 'quiz_playlists_v1_' + bankId);
    await ShellUserStore.remove('confidence:' + bankId, 'quiz_confidence_v1_' + bankId);
    await ShellUserStore.remove('sync_meta:' + bankId, 'quiz_sync_meta_v1_' + bankId);
    await ShellUserStore.remove('exam_history:' + bankId, 'quiz_exam_history_v1_' + bankId);
    await ShellUserStore.remove('exam_chapters:' + bankId, 'quiz_exam_chapters_v1_' + bankId);
    await ShellUserStore.remove('exam_draft:' + bankId, 'quiz_exam_draft_v1_' + bankId);
    await ShellUserStore.remove('wrong_streaks:' + bankId, 'quiz_ur_wrong_streaks_v1_' + bankId);
    await ShellUserStore.remove('search_recent:' + bankId, 'quiz_search_recent_v1_' + bankId);
    await ShellUserStore.remove('progress:' + bankId, 'quiz_practice_progress_v1_' + bankId);
    if (typeof ShellUserStore.keys === 'function') {
      const dailyPrefix = 'daily_goal:' + bankId + ':';
      const storeKeys = ShellUserStore.keys();
      for (let i = 0; i < storeKeys.length; i++) {
        const sk = storeKeys[i];
        if (typeof sk === 'string' && sk.indexOf(dailyPrefix) === 0) {
          await ShellUserStore.remove(sk);
        }
      }
    }
    [
      'quiz_answers_v2_', 'quiz_wrong_counts_v1_', 'quiz_favorites_v2_', 'quiz_notes_v1_',
      'quiz_ink_v1_', 'quiz_user_vocab_', 'quiz_removed_vocab_v1_', 'quiz_removed_exam_v1_', 'quiz_wrong_causes_v1_', 'quiz_playlists_v1_',
      'quiz_confidence_v1_', 'quiz_exam_history_v1_', 'quiz_exam_chapters_v1_', 'quiz_exam_draft_v1_',
      'quiz_ur_wrong_streaks_v1_', 'quiz_search_recent_v1_', 'quiz_practice_progress_v1_',
      'quiz_learning_v1_', 'quiz_daily_task_target_v1_', 'quiz_fsrs_v1_', 'quiz_sync_meta_v1_'
    ].forEach(prefix => { try { localStorage.removeItem(prefix + bankId); } catch (e) {} });
    // 彻底清理该题库下的每题独立手写笔迹槽 (ink_<bankId>_<qid>) 与每日必拿分记录
    try {
      const inkPrefix = 'ink_' + bankId + '_';
      const goalPrefix = 'quiz_daily_goal_v1_' + bankId + '_';
      const keysToRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.indexOf(inkPrefix) === 0 || k.indexOf(goalPrefix) === 0)) keysToRemove.push(k);
      }
      keysToRemove.forEach(k => { try { localStorage.removeItem(k); } catch (_) {} });
    } catch (e) {}
    if (_app) {
      ['userAnswersMap', 'wrongCountsMap', 'userFavoritesMap', 'userNotesMap', 'userCausesMap', 'userPlaylistsMap', 'userFsrsMap', '_bankSyncMeta']
        .forEach(mapKey => {
          if (_app[mapKey] && typeof _app[mapKey] === 'object') {
            delete _app[mapKey][bankId];
          }
        });
      if (_app._inkCacheId === String(bankId)) {
        _app._inkCacheId = null;
        _app._inkCache = null;
      }
      if (typeof _app.invalidateSearchIndex === 'function') {
        _app.invalidateSearchIndex(bankId);
      }
    }
  }

