// [分片→shell_importer.js] ShellSearchIndex：离线倒排索引与跨科目秒搜｜只改分片；改完 npm run build:parts
  // ================= 🔍 T4: 3~5 万题级离线倒排索引与跨科目秒搜 (ShellSearchIndex) =================
  const ShellSearchIndex = (function () {
    const _memCache = new Map(); // bankId -> indexObj

    function stripHtmlPlain(html) {
      if (!html) return '';
      return String(html)
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim();
    }

    function stemEnglishToken(w) {
      if (w.length <= 3) return w;
      if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
      if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
      if (w.endsWith('ed') && w.length > 4) return w.slice(0, -2);
      if (w.endsWith('es') && w.length > 4) return w.slice(0, -2);
      if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) return w.slice(0, -1);
      return w;
    }

    /**
     * 轻量中文 2-gram + 英文词干分词器
     * @param {string} rawText 原始纯文本
     * @returns {Array<string>} 去重后的词元列表
     */
    function tokenize(rawText, queryPostings = null) {
      const s = String(rawText || '').toLowerCase();
      if (!s) return [];
      const set = new Set();
      // 1. 提取连续英文/数字词元与基础词干
      const enMatches = s.match(/[a-z0-9]{2,32}/g);
      if (enMatches) {
        for (let i = 0; i < enMatches.length; i++) {
          const tok = enMatches[i];
          const stemmed = stemEnglishToken(tok);
          // 建库保留原词和词干。查询时两者是同一条件，兼容仅有原词的旧索引。
          if (queryPostings) {
            set.add(Array.isArray(queryPostings[stemmed]) && queryPostings[stemmed].length ? stemmed : tok);
          } else {
            set.add(tok);
            set.add(stemmed);
          }
        }
      }
      // 2. 提取连续汉字序列，生成 2-gram（单字片段保留单字）
      const zhRuns = s.match(/[\u4e00-\u9fff]+/g);
      if (zhRuns) {
        for (let i = 0; i < zhRuns.length; i++) {
          const run = zhRuns[i];
          if (run.length === 1) {
            set.add(run);
          } else {
            for (let k = 0; k < run.length - 1; k++) {
              set.add(run.slice(k, k + 2));
            }
          }
        }
      }
      return Array.from(set);
    }

    /**
     * 对完整题库构建内存紧凑倒排索引（O(N) 单趟线扫）
     * @param {Object} bank 完整题库对象
     * @returns {Object} 可落盘的倒排索引记录
     */
    function buildIndexForBank(bank,cache=true) {
      if (!bank || bank.id == null) return null;
      const bankId = String(bank.id);
      const qs = Array.isArray(bank.questions) ? bank.questions : [];
      const docs = new Array(qs.length);
      const postings = Object.create(null);

      for (let i = 0; i < qs.length; i++) {
        const q = qs[i] || {};
        const stem = stripHtmlPlain(q.question || q.stem || q.title || '');
        const opts = Array.isArray(q.options)
          ? q.options.map(o => stripHtmlPlain(typeof o === 'string' ? o : (o && (o.text || o.content || o.label) || ''))).join(' ')
          : '';
        const ana = stripHtmlPlain(q.analysis || '');
        const trans = stripHtmlPlain(q.translation || '');
        const fullText = (stem + ' ' + opts + ' ' + ana + ' ' + trans).trim();
        const snippet = (stem + (opts ? '  ' + opts : '')).slice(0, 180);
        docs[i] = [String(q.id != null ? q.id : i), String(q.chapterTitle || ''), snippet];

        const tokens = tokenize(fullText);
        for (let t = 0; t < tokens.length; t++) {
          const tok = tokens[t];
          let arr = postings[tok];
          if (!arr) {
            postings[tok] = [i];
          } else if (arr[arr.length - 1] !== i) {
            arr.push(i);
          }
        }
      }

      const idxObj = {
        bankId,
        bankName: String(bank.name || ''),
        builtAt: Date.now(),
        version: 1,
        docs,
        postings
      };
      if (cache) _memCache.set(bankId, idxObj);
      return idxObj;
    }

    async function saveIndexForBank(bank) {
      const idxObj = buildIndexForBank(bank);
      if (!idxObj || !ShellUserStore.isAvailable()) return idxObj;
      try {
        await dbPutTo(INDEX_STORE, idxObj);
      } catch (e) {
        console.warn('[ShellSearchIndex] 写入倒排索引失败（不影响常规刷题）:', e);
      }
      return idxObj;
    }

    /**
     * 接收 Web Worker 后台线程预先分词构建的倒排索引直接落盘，校验长度一致后免去主线程重复建库卡顿；
     * 若未提供预构建索引或题目数量不一致，则无缝回退至 saveIndexForBank(bank)。
     */
    async function savePrebuiltIndex(bank, prebuilt) {
      if (!bank || bank.id == null) return null;
      const qs = Array.isArray(bank.questions) ? bank.questions : [];
      if (!prebuilt || !Array.isArray(prebuilt.docs) || !prebuilt.postings || typeof prebuilt.postings !== 'object' || prebuilt.docs.length !== qs.length) {
        return await saveIndexForBank(bank);
      }
      const bankId = String(bank.id);
      const docs = prebuilt.docs;
      for (let i = 0; i < qs.length; i++) {
        const q = qs[i];
        const d = docs[i];
        if (!Array.isArray(d)) {
          return await saveIndexForBank(bank);
        }
        d[0] = String(q && q.id != null ? q.id : i);
        d[1] = String((q && q.chapterTitle) || d[1] || '');
      }
      const idxObj = {
        bankId,
        bankName: String(bank.name || ''),
        builtAt: Date.now(),
        version: Number(prebuilt.version) || 1,
        docs,
        postings: prebuilt.postings
      };
      _memCache.set(bankId, idxObj);
      if (ShellUserStore.isAvailable()) {
        try {
          await dbPutTo(INDEX_STORE, idxObj);
        } catch (e) {
          console.warn('[ShellSearchIndex] 写入预构建倒排索引失败（不影响常规刷题）:', e);
        }
      }
      return idxObj;
    }

    async function getBankIndex(bankId, fallbackBank) {
      const id = String(bankId);
      if (_memCache.has(id)) return _memCache.get(id);
      if (ShellUserStore.isAvailable()) {
        try {
          const rec = await dbGetFrom(INDEX_STORE, id);
          if (rec && Array.isArray(rec.docs) && rec.postings) {
            _memCache.set(id, rec);
            return rec;
          }
        } catch (_) {}
      }
      // 升级前历史题库惰性回填索引：从已传入库或按需读取 IDB 构建一次并持久化
      let targetBank = (fallbackBank && !fallbackBank._lazyStub && Array.isArray(fallbackBank.questions)) ? fallbackBank : null;
      if (!targetBank && ShellUserStore.isAvailable()) {
        try { targetBank = await loadBankById(id); } catch (_) {}
      }
      if (targetBank) {
        return await saveIndexForBank(targetBank);
      }
      return null;
    }

    async function deleteBankIndex(bankId) {
      const id = String(bankId);
      _memCache.delete(id);
      if (!ShellUserStore.isAvailable()) return;
      try {
        await dbDeleteFrom(INDEX_STORE, id);
      } catch (_) {}
    }

    function intersectSorted(a, b) {
      const out = [];
      let i = 0, j = 0;
      while (i < a.length && j < b.length) {
        const av = a[i], bv = b[j];
        if (av === bv) { out.push(av); i++; j++; }
        else if (av < bv) i++;
        else j++;
      }
      return out;
    }

    function queryIndexSingle(idxObj, query, limit) {
      if (!idxObj || !idxObj.docs || !idxObj.postings) return [];
      const raw = String(query || '').trim();
      if (!raw) return [];
      const tokens = tokenize(raw, idxObj.postings);
      const phrases = raw.toLowerCase().split(/\s+/).filter(Boolean);
      const hasSingleCjk = tokens.some(t => /^[\u4e00-\u9fff]$/.test(t));
      const lists = [];
      // 英文原词与词干共用词干倒排；单字未必有倒排，须在摘要中复核。
      const shortTerms = (raw.toLowerCase().match(/[a-z0-9]+|[\u4e00-\u9fff]+/g) || [])
        .filter(term => term.length === 1);
      let partial = false;
      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (/^[\u4e00-\u9fff]$/.test(tok)) continue;
        const arr = Object.prototype.hasOwnProperty.call(idxObj.postings, tok) && idxObj.postings[tok];
        if (Array.isArray(arr) && arr.length) lists.push(arr);
        else partial = true;
      }
      if (tokens.length > 0 && lists.length === 0 && !hasSingleCjk) return [];

      let candidateIndices = null;
      if (lists.length > 0) {
        lists.sort((x, y) => x.length - y.length);
        candidateIndices = lists[0];
        for (let k = 1; k < lists.length && candidateIndices.length > 0; k++) {
          candidateIndices = intersectSorted(candidateIndices, lists[k]);
        }
        // 若严格全交集为空但存在部分词元命中（多词查询），回退按命中词元频次排序
        if (candidateIndices.length === 0 && lists.length > 1) {
          partial = true;
          const hitCounts = new Map();
          for (let k = 0; k < lists.length; k++) {
            const arr = lists[k];
            for (let m = 0; m < arr.length; m++) {
              const di = arr[m];
              hitCounts.set(di, (hitCounts.get(di) || 0) + 1);
            }
          }
          candidateIndices = Array.from(hitCounts.entries())
            .sort((a, b) => b[1] - a[1] || a[0] - b[0])
            .slice(0, limit * 2)
            .map(e => e[0]);
        }
      } else {
        // 单字英文/数字或单汉字（≥2字词仅建 2-gram 时无 1-gram 倒排）保底线性扫描
        candidateIndices = [];
        for (let i = 0; i < idxObj.docs.length; i++) {
          const snip = String((idxObj.docs[i] && idxObj.docs[i][2]) || '').toLowerCase();
          if (phrases.every(p => snip.includes(p))) {
            candidateIndices.push(i);
            if (candidateIndices.length >= limit) break;
          }
        }
      }

      const exactHits = [];
      const indexedHits = [];
      const fallbackHits = [];
      for (let i = 0; i < candidateIndices.length; i++) {
        const docIdx = candidateIndices[i];
        const doc = idxObj.docs[docIdx];
        if (!doc) continue;
        const snippetLower = String(doc[2] || '').toLowerCase();
        const phraseMatch = phrases.length > 0 && phrases.every(p => snippetLower.includes(p));
        const partialMatch = !phraseMatch && (partial || shortTerms.some(p => !snippetLower.includes(p)));
        const item = {
          bankId: idxObj.bankId,
          bankName: idxObj.bankName,
          qid: doc[0],
          idx: docIdx,
          chapterName: doc[1] || '',
          snippet: doc[2] || '',
          partial: partialMatch,
          score: phraseMatch ? 2 : partialMatch ? 0 : 1
        };
        if (phraseMatch) {
          exactHits.push(item);
          if (exactHits.length >= limit) break;
        } else if (partialMatch) {
          if (fallbackHits.length < limit) fallbackHits.push(item);
        } else if (indexedHits.length < limit) {
          indexedHits.push(item);
        }
      }
      return exactHits.concat(indexedHits, fallbackHits).slice(0, limit);
    }

    /**
     * 检索单个或全部已导入题库的倒排索引
     * @param {{query:string, bankId?:string, scope?:'current'|'all', banks?:Array<Object>, limit?:number}} opts 检索选项
     * @returns {Promise<Array<Object>>} 命中结果
     */
    async function search(opts) {
      const o = opts || {};
      const query = String(o.query || '').trim();
      if (!query) return [];
      const scope = o.scope === 'all' ? 'all' : 'current';
      const limit = Math.max(1, Math.min(200, Math.floor(Number(o.limit) || 80)));
      const banks = Array.isArray(o.banks) ? o.banks : (window.QUESTION_BANKS || []);

      if (scope === 'current') {
        const targetId = o.bankId != null ? String(o.bankId) : (banks[0] ? String(banks[0].id) : '');
        if (!targetId) return [];
        const fb = banks.find(b => String(b.id) === targetId) || null;
        const idxObj = await getBankIndex(targetId, fb);
        return queryIndexSingle(idxObj, query, limit);
      }

      // 跨科目联合检索
      const results = [];
      for (let i = 0; i < banks.length; i++) {
        const b = banks[i];
        if (!b || b.id == null) continue;
        const idxObj = await getBankIndex(String(b.id), b);
        if (!idxObj) continue;
        const sub = queryIndexSingle(idxObj, query, limit);
        for (let k = 0; k < sub.length; k++) results.push(sub[k]);
      }
      results.sort((a, b) => b.score - a.score || a.idx - b.idx);
      return results.slice(0, limit);
    }

    function clearMemoryCache() {
      _memCache.clear();
    }

    return {
      tokenize,
      buildIndexForBank,
      saveIndexForBank,
      savePrebuiltIndex,
      getBankIndex,
      deleteBankIndex,
      search,
      clearMemoryCache
    };
  })();
  window.ShellSearchIndex = ShellSearchIndex;

  return {
    revisionPlan, translateBackup, restoreRevision, inlineDigest, imageSignatures, digest,
    async migrationPoints() {
      const rows=await idbTxStore(IMG_STORE,'readonly',store=>store.getAll(IDBKeyRange.bound('@migration/','@migration/\uffff')));
      return rows.map(({key,json,hash})=>({key,bytes:new Blob([json]).size,
        payload:digest(json)===hash?JSON.parse(json):null}));
    },
    async inspectLocalBank(id) {
      const bank=await loadBankById(id);
      if (!bank?.questions?.length) throw Error('题库正文不可读');
      const pictures=await idbTxStore(IMG_STORE,'readonly',s=>s.getAll(IDBKeyRange.bound(id+'::',id+'::\uffff')));
      const hashes=imageHashes(pictures);
      const missing=Object.entries(bank.imageHashes||{}).filter(([key,h])=>hashes[key]!==h).map(([k])=>k);
      const point=await dbGetFrom(IMG_STORE,restoreKey(id));
      const size=b=>new Blob([JSON.stringify(b)]).size;
      const images=rows=>rows.reduce((n,row)=>n+(row.bytes?.byteLength||row.bytes?.size||0),0);
      return {bank,missing,images:pictures.length,imageBytes:images(pictures),bytes:size(bank)+images(pictures),
        point:point?{time:point.time,bytes:size(point.rows)+size(point.meta)+images(point.images)+(point.rec.encBank?.byteLength||size(point.rec))}:null};
    },
    hasRecovery: async id=>!!(await dbGetFrom(IMG_STORE,restoreKey(id))),
    documentTools: DocBank, readZip, normalizeBank, sanitizeBankHtml, importBytes, importBankDirect, importAndApply,
    isBusy: () => _busy,
    get _busy() { return _busy; },
    getLastError: () => _lastImportError,
    loadAllBanks, loadBanksLazy, loadBankById, dehydrateInactiveBanks, extractBankMeta,
    applyBankPatch, deleteBank, userStore: ShellUserStore, imageStore: ShellImageStore, searchIndex: ShellSearchIndex,
    _getImportWorkerSource: _buildImportWorkerSource,
    initUI, pickFile, notifyViewFile, notifyEmptyState, notifyNotEmptyState, onBootFailSafe
  };
})();
