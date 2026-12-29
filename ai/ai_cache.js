// ==========================================================================
// AI 助教 · 缓存层：IndexedDB（file:// 下 WebView 支持；不可用时内存兜底）
// lesson-v1 使用结构化键，旧缓存不参与命中。
// ==========================================================================
(function () {
  'use strict';

  const DB_NAME = 'lianti_ai';
  const STORE = 'cache';

  const MAX_MEM_ENTRIES = 120;
  const DEFAULT_MAX_IDB_ENTRIES = 500;
  const TRANSACTION_TIMEOUT_MS = 1500;
  let _dbPromise = null;
  let _memory = new Map(); // IndexedDB 不可用时的会话级兜底（LRU）
  let _idbRetryAfter = 0;
  let _idbFailCount = 0;

  function markIdbFail() {
    _dbPromise = null;
    _idbFailCount = Math.min(_idbFailCount + 1, 5);
    _idbRetryAfter = Date.now() + Math.min(30000, 2000 * Math.pow(2, _idbFailCount - 1));
  }

  /**
   * 打开 AI 本地缓存 IndexedDB 实例，失败时按指数退避恢复而非永久熔断。
   */
  function openDb() {
    if (typeof window === 'undefined' || !window.indexedDB) return Promise.resolve(null);
    if (Date.now() < _idbRetryAfter) return Promise.resolve(null);
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise(resolve => {
      let settled = false;
      const done = (db) => {
        if (settled) return;
        settled = true;
        resolve(db);
      };
      const timer = setTimeout(() => {
        markIdbFail();
        done(null);
      }, 1500);
      try {
        const req = window.indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
        };
        req.onsuccess = () => {
          clearTimeout(timer);
          const db = req.result;
          if (settled) { try { db.close(); } catch (_) {} return; }
          _idbFailCount = 0;
          _idbRetryAfter = 0;
          if (db) {
            db.onversionchange = () => {
              try { db.close(); } catch (_) {}
              _dbPromise = null;
            };
          }
          done(db);
        };
        req.onerror = () => { clearTimeout(timer); markIdbFail(); done(null); };
        req.onblocked = () => { clearTimeout(timer); markIdbFail(); done(null); };
      } catch (e) {
        clearTimeout(timer);
        markIdbFail();
        done(null);
      }
    });
    return _dbPromise;
  }

  function hashStem(s) {
    const str = String(s || '');
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  /**
   * 生成包含题库、题目、作答/背题状态、选项乱序、服务模式与模型标识的唯一缓存键。
   *
   * 参数:
   *   ctx: 题目上下文对象
   *   mode: 讲解模式（quick / standard / deep）
   *   promptVersion: 可选的提示词版本（用于查询历史版本缓存，未传时默认取当前 AIPrompts.VERSION）
   */
  function key(ctx, mode, promptVersion) {
    const bank = ctx.bankId || 'default';
    const ansState = ctx.answered ? (ctx.reciteMode ? 'recite' : 'ans') : 'guide';
    const ord = ctx.optionOrderSig || 'orig';
    const sel = ctx.answered ? String(ctx.selected || '') : '';
    const stemSig = hashStem(JSON.stringify([ctx.bankRevision || '', ctx.stem || '', ctx.options || [], ctx.analysis || '', ctx.chapterTitle || '', ctx.sectionTitle || '']));
    const ai = window.AIAssistant;
    const cfg = (ai && typeof ai.getEffectiveCfg === 'function' ? ai.getEffectiveCfg() : (ai && ai.cfg)) || {};
    const pMode = cfg.providerMode === 'gateway' ? 'gw' : 'custom';
    const modelSig = pMode === 'gw'
      ? `gw:${hashStem(cfg.gatewayUrl || '')}:${cfg.model || ''}`
      : `${cfg.model || ''}:${hashStem(cfg.baseUrl || '')}`;
    const pVer = (promptVersion != null && promptVersion !== '')
      ? String(promptVersion)
      : ((window.AIPrompts && window.AIPrompts.VERSION) || 'v1');
    const ans = ctx.correctAnswer != null ? String(ctx.correctAnswer) : '';
    return 'lesson-v1:'+JSON.stringify([bank,ctx.questionId,mode,ansState,ord,sel,stemSig,pMode,modelSig,pVer,ans,
      ctx.bankRevision,ctx.sourceRecord?.revision,ctx.sourceRecord?.stamp,ctx.imageCount,ctx.hintLevel||0,
      ctx.reviewStatus,ctx.dispute,ctx.coach,ctx.isCorrect]);
  }

  function touchMemoryLru(k, val) {
    if (_memory.has(k)) _memory.delete(k);
    _memory.set(k, val);
    while (_memory.size > MAX_MEM_ENTRIES) {
      const oldest = _memory.keys().next().value;
      _memory.delete(oldest);
    }
  }

  async function get(k) {
    if (_memory.has(k)) {
      const cached = _memory.get(k);
      touchMemoryLru(k, cached);
      return cached;
    }
    const db = await openDb();
    if (!db) return null;
    return new Promise(resolve => {
      let tx;
      let settled = false;
      const done = value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => {
        done(null);
        markIdbFail();
        try { tx.abort(); } catch (_) {}
      }, TRANSACTION_TIMEOUT_MS);
      try {
        tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).get(k);
        req.onsuccess = () => { if (settled) return; const res = req.result || null; if (res) touchMemoryLru(k, res); done(res); };
        req.onerror = () => done(null);
        tx.onerror = tx.onabort = () => done(null);
      } catch (e) { done(null); }
    });
  }

  /**
   * 超过 MAX_IDB_ENTRIES 上限时按 createdAt 从旧到新淘汰多余 IndexedDB 缓存条目。
   */
  async function pruneIdbIfNeeded(db) {
    let timer;
    try {
      await Promise.race([
        pruneIdb(db),
        new Promise(resolve => { timer = setTimeout(resolve, TRANSACTION_TIMEOUT_MS); })
      ]);
    } finally { clearTimeout(timer); }
  }

  async function pruneIdb(db) {
    const maxEntries = Number(AICache.MAX_IDB_ENTRIES) > 0 ? Number(AICache.MAX_IDB_ENTRIES) : DEFAULT_MAX_IDB_ENTRIES;
    if (!db) return;
    try {
      const count = await new Promise(resolve => {
        try {
          const tx = db.transaction(STORE, 'readonly');
          const store = tx.objectStore(STORE);
          if (typeof store.count === 'function') {
            const req = store.count();
            req.onsuccess = () => resolve(Number(req.result) || 0);
            req.onerror = () => resolve(0);
          } else if (typeof store.getAllKeys === 'function') {
            const req = store.getAllKeys();
            req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result.length : 0);
            req.onerror = () => resolve(0);
          } else {
            resolve(0);
          }
          tx.onabort = () => resolve(0);
        } catch (e) { resolve(0); }
      });
      if (count <= maxEntries) return;

      const entries = await new Promise(resolve => {
        try {
          const tx = db.transaction(STORE, 'readonly');
          const store = tx.objectStore(STORE);
          const list = [];
          if (typeof store.openCursor === 'function') {
            const req = store.openCursor();
            req.onsuccess = (ev) => {
              const cursor = (ev && ev.target && ev.target.result) || req.result;
              if (cursor) {
                const v = cursor.value;
                list.push({ key: cursor.key, createdAt: Number(v && v.createdAt) || 0 });
                cursor.continue();
              } else {
                resolve(list);
              }
            };
            req.onerror = () => resolve(list);
          } else if (typeof store.getAllKeys === 'function') {
            const keysReq = store.getAllKeys();
            keysReq.onsuccess = () => {
              const keys = Array.isArray(keysReq.result) ? keysReq.result : [];
              if (!keys.length) return resolve([]);
              let pending = keys.length;
              keys.forEach(keyItem => {
                const gReq = store.get(keyItem);
                gReq.onsuccess = () => {
                  const v = gReq.result;
                  list.push({ key: keyItem, createdAt: Number(v && v.createdAt) || 0 });
                  if (--pending === 0) resolve(list);
                };
                gReq.onerror = () => {
                  list.push({ key: keyItem, createdAt: 0 });
                  if (--pending === 0) resolve(list);
                };
              });
            };
            keysReq.onerror = () => resolve([]);
          } else {
            resolve([]);
          }
          tx.onabort = () => resolve(list);
        } catch (e) { resolve([]); }
      });

      if (entries.length <= maxEntries) return;
      entries.sort((a, b) => a.createdAt - b.createdAt);
      const toDelete = entries.slice(0, entries.length - maxEntries);
      await new Promise(resolve => {
        try {
          const tx = db.transaction(STORE, 'readwrite');
          const store = tx.objectStore(STORE);
          if (typeof store.delete === 'function') {
            toDelete.forEach(item => {
              _memory.delete(item.key);
              store.delete(item.key);
            });
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch (e) { resolve(); }
      });
    } catch (_) { /* 淘汰异常不影响主流程 */ }
  }

  async function put(k, val) {
    touchMemoryLru(k, val);
    const db = await openDb();
    if (!db) return false;
    const ok = await new Promise(resolve => {
      let tx;
      let settled = false;
      const done = value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => {
        done(false);
        markIdbFail();
        try { tx.abort(); } catch (_) {}
      }, TRANSACTION_TIMEOUT_MS);
      try {
        tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(val, k);
        tx.oncomplete = () => done(true);
        tx.onerror = tx.onabort = () => done(false);
      } catch (e) { done(false); }
    });
    if (ok) await pruneIdbIfNeeded(db);
    return ok;
  }

  /**
   * 清空内存与 IndexedDB 缓存，等待 IndexedDB 事务完成。
   */
  async function clear() {
    _memory.clear();
    const db = await openDb();
    if (!db) return false;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch (e) { resolve(false); }
    });
  }

  async function storageBytes() {
    const db=await openDb();
    if (!db) return null;
    const rows=await new Promise((resolve,reject)=>{
      const req=db.transaction(STORE,'readonly').objectStore(STORE).getAll();
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
    return rows.reduce((sum,row)=>sum+new Blob([JSON.stringify(row)]).size,0);
  }
  const AICache = { storageBytes, key, get, put, clear, MAX_IDB_ENTRIES: DEFAULT_MAX_IDB_ENTRIES };
  window.AICache = AICache;
})();
