// [分片→shell_importer.js] IndexedDB 基础连接与通用读写（v4 库表）｜只改分片；改完 npm run build:parts
// ==========================================================================
// 刷题壳 · 开放题库导入器
// 支持 .bank / .zip（zip 内含 bank.json + images/）与纯 .json 题库包
// 自动识别字段别名、题型、章节结构，内联图片为 data URL，持久化到 IndexedDB
// ==========================================================================
window.ShellImporter = (function () {
  'use strict';

  const DB_NAME = 'quizshell_db';
  const DB_VERSION = 4;
  const STORE = 'banks';
  const META_STORE = 'bank_meta';
  const KV_STORE = 'user_kv';
  const IMG_STORE = 'bank_images';
  const INDEX_STORE = 'bank_search_index';
  const IMAGE_EXT_MIME = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml'
  };

  // ================= IndexedDB 基础 (v4: banks + bank_meta + user_kv + bank_images + bank_search_index) =================
  let _sharedDb = null;
  let _sharedDbPromise = null;

  function openDB() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined' || !indexedDB) {
        return reject(new Error('当前环境不支持 IndexedDB'));
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(META_STORE)) {
          db.createObjectStore(META_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(KV_STORE)) {
          db.createObjectStore(KV_STORE, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(IMG_STORE)) {
          db.createObjectStore(IMG_STORE, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(INDEX_STORE)) {
          db.createObjectStore(INDEX_STORE, { keyPath: 'bankId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('打开 IndexedDB 失败'));
    });
  }

  /**
   * 获取可复用的 IndexedDB 单例连接，消灭高频读写时反复 openDB/close 的 IPC 开销。
   * @returns {Promise<IDBDatabase>}
   */
  function getSharedDB() {
    if (_sharedDb) return Promise.resolve(_sharedDb);
    if (_sharedDbPromise) return _sharedDbPromise;
    _sharedDbPromise = openDB().then(db => {
      _sharedDb = db;
      try {
        db.onversionchange = () => {
          try { db.close(); } catch (_) {}
          if (_sharedDb === db) _sharedDb = null;
        };
        db.onclose = () => {
          if (_sharedDb === db) _sharedDb = null;
        };
      } catch (_) {}
      _sharedDbPromise = null;
      return db;
    }, err => {
      _sharedDbPromise = null;
      throw err;
    });
    return _sharedDbPromise;
  }

  function resetSharedDB(db) {
    if (!db || _sharedDb === db) _sharedDb = null;
  }

  function isDbClosedError(err) {
    if (!err) return false;
    const name = String(err.name || '');
    const msg = String(err.message || '');
    return name === 'InvalidStateError' || /closing|closed/i.test(msg);
  }

  async function runWithSharedDb(runner) {
    let db = await getSharedDB();
    try {
      return await runner(db);
    } catch (err) {
      if (!isDbClosedError(err)) throw err;
      resetSharedDB(db);
      db = await getSharedDB();
      return await runner(db);
    }
  }

  function idbTxStore(storeNames, mode, fn) {
    const list = Array.isArray(storeNames) ? storeNames : [storeNames];
    return runWithSharedDb(db => new Promise((resolve, reject) => {
      const tx = db.transaction(list, mode);
      const stores = list.map(n => tx.objectStore(n));
      let out;
      try { out = fn.apply(null, stores.length === 1 ? [stores[0], tx] : [stores, tx]); }
      catch (e) { tx.abort(); reject(e); return; }
      tx.oncomplete = () => {
        resolve(out && out.result !== undefined ? out.result : out);
      };
      tx.onerror = () => {
        if (isDbClosedError(tx.error)) resetSharedDB(db);
        reject(tx.error || new Error('IndexedDB 事务失败'));
      };
      tx.onabort = () => {
        if (isDbClosedError(tx.error)) resetSharedDB(db);
        reject(tx.error || new Error('IndexedDB 事务中止'));
      };
    }));
  }

  function idbReq(store, fn) {
    return new Promise((resolve, reject) => {
      const req = fn(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function dbGetAllFrom(storeName) {
    return await runWithSharedDb(db => idbReq(db.transaction(storeName, 'readonly').objectStore(storeName), s => s.getAll()));
  }
  async function dbGetFrom(storeName, key) {
    return await runWithSharedDb(db => idbReq(db.transaction(storeName, 'readonly').objectStore(storeName), s => s.get(key)));
  }
  async function dbPutTo(storeName, val) {
    return await idbTxStore(storeName, 'readwrite', s => s.put(val));
  }
  async function dbDeleteFrom(storeName, key) {
    return await idbTxStore(storeName, 'readwrite', s => s.delete(key));
  }

  async function dbGetAll() {
    return await dbGetAllFrom(STORE);
  }
  async function dbDelete(id) {
    return await idbTxStore([STORE, META_STORE], 'readwrite', ([bankStore, metaStore]) => {
      bankStore.delete(id);
      metaStore.delete(id);
    });
  }

// [分片→shell_importer.js] ShellUserStore：用户数据内存缓存 + IDB 异步落盘｜只改分片；改完 npm run build:parts
  // ================= 用户大体积数据存储层 (ShellUserStore: 内存缓存 + IDB 异步落盘) =================
  // 将手写笔迹与长笔记移出 localStorage，突破 5MB 配额瓶颈并自动迁移历史数据
  const ShellUserStore = (function () {
    const _mem = new Map();
    const committedTime=new Map();
    const _pendingWrites = new Set();
    const _keyQueues = new Map();
    const _keySeq = new Map();
    let _preloaded = false;
    let _broken = false;
    let _preloadPromise = null;

    function isAvailable() {
      return !_broken && typeof indexedDB !== 'undefined' && indexedDB !== null;
    }

    function trackWrite(p) {
      _pendingWrites.add(p);
      const cleanup = () => _pendingWrites.delete(p);
      p.then(cleanup, cleanup);
      return p;
    }

    /**
     * 按 key 串行化 IDB 异步读写/删除，防止写入与删库或连续写入乱序提交导致数据回魂。
     * @param {string} kStr 存储键名
     * @param {Function} fn 异步任务函数
     * @returns {Promise<void>}
     */
    function enqueueKeyOp(kStr, fn) {
      const prev = _keyQueues.get(kStr) || Promise.resolve();
      const next = prev.then(fn, fn);
      const tracked = trackWrite(next);
      _keyQueues.set(kStr, tracked);
      const clearQueue = () => {
        if (_keyQueues.get(kStr) === tracked) _keyQueues.delete(kStr);
      };
      tracked.then(clearQueue, clearQueue);
      return tracked;
    }

    function clonePlain(obj) {
      if (!obj || typeof obj !== 'object') return obj;
      if (typeof structuredClone === 'function') {
        try { return structuredClone(obj); } catch (_) {}
      }
      try { return JSON.parse(JSON.stringify(obj)); } catch (_) { return obj; }
    }

    function mergeStoreValue(existing, incoming) {
      if (Array.isArray(existing) && Array.isArray(incoming)) {
        const hasWord = (arr) => arr.some(it => it && typeof it.word === 'string');
        if (hasWord(existing) || hasWord(incoming)) {
          const out = clonePlain(existing) || [];
          const seen = new Set(out.map(it => (it && it.word) ? String(it.word).trim().toLowerCase() : ''));
          incoming.forEach(it => {
            const w = (it && it.word) ? String(it.word).trim().toLowerCase() : '';
            if (!w) return;
            if (!seen.has(w)) {
              seen.add(w);
              out.push(clonePlain(it));
            }
          });
          return out;
        }
        return incoming.length ? clonePlain(incoming) : clonePlain(existing);
      }
      if (existing && typeof existing === 'object' && !Array.isArray(existing) &&
          incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
        return Object.assign({}, clonePlain(existing), clonePlain(incoming));
      }
      return incoming !== undefined ? clonePlain(incoming) : clonePlain(existing);
    }

    /**
     * 预加载 user_kv 全表进内存，并无损迁移 localStorage 中遗留的笔记与手写笔迹。
     * @returns {Promise<boolean>} 是否成功初始化 IndexedDB 用户存储
     */
    async function preloadAll() {
      if (!isAvailable()) return false;
      if (_preloadPromise) return _preloadPromise;
      _preloadPromise = (async () => {
        try {
          const rows = await dbGetAllFrom(KV_STORE);
          if (Array.isArray(rows)) {
            for (let i = 0; i < rows.length; i++) {
              const row = rows[i];
              if (row && row.key) { _mem.set(String(row.key), row.value); committedTime.set(String(row.key),row.updatedAt); }
            }
          }
        } catch (e) {
          _broken = true;
          console.warn('[ShellUserStore] 预加载 user_kv 失败，回退 localStorage:', e);
          return false;
        }

      // 迁移 localStorage 中的旧笔记 (quiz_notes_v1_*) 与笔迹 (quiz_ink_v1_* / ink_<bankId>_<qid>)
      if (typeof localStorage !== 'undefined') {
        try {
          const lsKeys = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k) lsKeys.push(k);
          }
          const inkKeys = lsKeys.filter(k => k.startsWith('ink_'));
          const readMigrationMetas = async () => {
            try {
              const metas = await dbGetAllFrom(META_STORE);
              return new Map((metas || []).filter(m => m?.id != null).map(m => [String(m.id), m]));
            } catch (_) { return new Map(); }
          };
          let migrationMeta;
          let sortedKnownIds = [];
          // Only per-question legacy ink keys need the full set of bank IDs.
          if (inkKeys.length) {
            migrationMeta = await readMigrationMetas();
            const knownIds = new Set(migrationMeta.keys());
            try {
              await runWithSharedDb(async db => {
                const store = db.transaction(STORE, 'readonly').objectStore(STORE);
                if (typeof store.getAllKeys === 'function') {
                  const keys = await idbReq(store, s => s.getAllKeys());
                  if (Array.isArray(keys)) keys.forEach(k => { if (k != null) knownIds.add(String(k)); });
                }
              });
            } catch (_) {}
            lsKeys.forEach(k => {
              const m = k.match(/^(?:quiz_answers_v2_|quiz_notes_v1_|quiz_ink_v1_|quiz_user_vocab_|quiz_fsrs_v1_|quiz_learning_v1_|quiz_favorites_v2_|quiz_wrong_counts_v1_|quiz_wrong_causes_v1_|quiz_playlists_v1_|quiz_confidence_v1_|quiz_sync_meta_v1_|quiz_exam_history_v1_|quiz_exam_chapters_v1_|quiz_exam_draft_v1_|quiz_ur_wrong_streaks_v1_|quiz_search_recent_v1_|quiz_practice_progress_v1_)(.+)$/);
              if (m && m[1]) knownIds.add(m[1]);
            });
            sortedKnownIds = Array.from(knownIds).sort((a, b) => b.length - a.length);
          }

          const dirtyMap = new Map(); // kvKey -> mergedObj or mergedArray
          const migratedLsKeys = [];

          const getTargetObj = (kvKey) => {
            if (dirtyMap.has(kvKey)) return dirtyMap.get(kvKey);
            const cur = _mem.get(kvKey);
            const base = (cur && typeof cur === 'object' && !Array.isArray(cur)) ? clonePlain(cur) : {};
            dirtyMap.set(kvKey, base);
            return base;
          };

          const getTargetArr = (kvKey) => {
            if (dirtyMap.has(kvKey)) return dirtyMap.get(kvKey);
            const cur = _mem.get(kvKey);
            const base = Array.isArray(cur) ? clonePlain(cur) : [];
            dirtyMap.set(kvKey, base);
            return base;
          };

          // IDB 写入失败时，回退快照可能已经移除某些条目。只排除本机明确移除的旧副本，
          // 再合入回退快照，保留撤销、重新加入及从未参与删除的历史数据。
          const excludeRemoved = (rows, kind, bid, keyOf) => {
            let marks;
            try { marks = JSON.parse(localStorage.getItem('quiz_removed_' + kind + '_v1_' + bid) || 'null'); }
            catch (_) { return; }
            if (!marks || typeof marks !== 'object' || Array.isArray(marks)) return;
            let kept = 0;
            for (const row of rows) {
              const id = keyOf(row);
              const cutoff = id && marks[id];
              if (Number.isFinite(cutoff) && cutoff > 0 && !(kind === 'vocab' && row.addTime > cutoff)) continue;
              rows[kept++] = row;
            }
            rows.length = kept;
          };

          const OBJ_MIGRATION_PREFIXES = [
            ['quiz_notes_v1_', 'notes:'],
            ['quiz_ink_v1_', 'ink:'],
            ['quiz_answers_v2_', 'answers:'],
            ['quiz_learning_v1_', 'learning:'],
            ['quiz_fsrs_v1_', 'fsrs:'],
            ['quiz_favorites_v2_', 'favorites:'],
            ['quiz_wrong_counts_v1_', 'wrong_counts:'],
            ['quiz_wrong_causes_v1_', 'wrong_causes:'],
            ['quiz_sync_meta_v1_', 'sync_meta:'],
            ['quiz_ur_wrong_streaks_v1_', 'wrong_streaks:'],
            ['quiz_practice_progress_v1_', 'progress:']
          ];
          const todayMs = Date.now();

          for (let i = 0; i < lsKeys.length; i++) {
            const k = lsKeys[i];
            let matchedObj = false;
            for (let pi = 0; pi < OBJ_MIGRATION_PREFIXES.length; pi++) {
              const lsPrefix = OBJ_MIGRATION_PREFIXES[pi][0];
              const storePrefix = OBJ_MIGRATION_PREFIXES[pi][1];
              if (k.indexOf(lsPrefix) === 0) {
                matchedObj = true;
                const bid = k.slice(lsPrefix.length);
                if (!bid) break;
                try {
                  const raw = localStorage.getItem(k);
                  const parsed = raw ? JSON.parse(raw) : null;
                  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    const kvKey = storePrefix + bid;
                    const target = getTargetObj(kvKey);
                    const existingMem = _mem.get(kvKey);
                    Object.keys(parsed).forEach(subKey => {
                      if (!existingMem || existingMem[subKey] === undefined) {
                        target[subKey] = parsed[subKey];
                      }
                    });
                  }
                  migratedLsKeys.push(k);
                } catch (_) {}
                break;
              }
            }
            if (matchedObj) continue;

            if (k.indexOf('quiz_user_vocab_') === 0) {
              const bid = k.slice('quiz_user_vocab_'.length);
              if (!bid) continue;
              try {
                const raw = localStorage.getItem(k);
                const parsed = raw ? JSON.parse(raw) : null;
                if (Array.isArray(parsed)) {
                  const target = getTargetArr('vocab:' + bid);
                  excludeRemoved(target, 'vocab', bid, it => String(it?.word || '').trim().toLowerCase());
                  const seen = new Set(target.map(it => it && it.word ? String(it.word).trim().toLowerCase() : ''));
                  parsed.forEach(item => {
                    const w = item && item.word ? String(item.word).trim().toLowerCase() : '';
                    if (w && !seen.has(w)) {
                      seen.add(w);
                      target.push(item);
                    }
                  });
                }
                migratedLsKeys.push(k);
              } catch (_) {}
            } else if (k.indexOf('quiz_playlists_v1_') === 0) {
              const bid = k.slice('quiz_playlists_v1_'.length);
              if (!bid) continue;
              try {
                const raw = localStorage.getItem(k);
                const parsed = raw ? JSON.parse(raw) : null;
                if (Array.isArray(parsed)) {
                  const target = getTargetArr('playlists:' + bid);
                  const seen = new Set(target.map(it => it && it.id ? String(it.id) : ''));
                  parsed.forEach(item => {
                    if (!item || typeof item !== 'object') return;
                    const pid = item.id ? String(item.id) : '';
                    if (!pid || !seen.has(pid)) {
                      if (pid) seen.add(pid);
                      target.push(item);
                    }
                  });
                }
                migratedLsKeys.push(k);
              } catch (_) {}
            } else if (k.indexOf('quiz_exam_history_v1_') === 0) {
              const bid = k.slice('quiz_exam_history_v1_'.length);
              if (!bid) continue;
              try {
                const raw = localStorage.getItem(k);
                const parsed = raw ? JSON.parse(raw) : null;
                if (Array.isArray(parsed)) {
                  const kvKey = 'exam_history:' + bid;
                  const target = getTargetArr(kvKey);
                  excludeRemoved(target, 'exam', bid, it => String(it?.id || '').trim());
                  const seen = new Set(target.map(it => it && (it.id || `${it.t}_${it.score}_${it.total}`)));
                  parsed.forEach(item => {
                    if (!item || typeof item !== 'object') return;
                    const hk = item.id || `${item.t}_${item.score}_${item.total}`;
                    if (!seen.has(hk)) {
                      seen.add(hk);
                      target.push(item);
                    }
                  });
                  target.sort((a, b) => (Number(a && a.t) || 0) - (Number(b && b.t) || 0));
                  if (target.length > 50) dirtyMap.set(kvKey, target.slice(-50));
                }
                migratedLsKeys.push(k);
              } catch (_) {}
            } else if (k.indexOf('quiz_exam_chapters_v1_') === 0) {
              const bid = k.slice('quiz_exam_chapters_v1_'.length);
              if (!bid) continue;
              try {
                const raw = localStorage.getItem(k);
                const parsed = raw ? JSON.parse(raw) : null;
                if (Array.isArray(parsed)) {
                  const kvKey = 'exam_chapters:' + bid;
                  const target = getTargetArr(kvKey);
                  if (!target.length && parsed.length) {
                    parsed.forEach(x => target.push(String(x)));
                  }
                }
                migratedLsKeys.push(k);
              } catch (_) {}
            } else if (k.indexOf('quiz_exam_draft_v1_') === 0) {
              const bid = k.slice('quiz_exam_draft_v1_'.length);
              if (!bid) continue;
              try {
                const raw = localStorage.getItem(k);
                const parsed = raw ? JSON.parse(raw) : null;
                const kvKey = 'exam_draft:' + bid;
                if (parsed && typeof parsed === 'object' && !_mem.has(kvKey)) {
                  dirtyMap.set(kvKey, parsed);
                }
                migratedLsKeys.push(k);
              } catch (_) {}
            } else if (k.indexOf('quiz_search_recent_v1_') === 0) {
              const bid = k.slice('quiz_search_recent_v1_'.length);
              if (!bid) continue;
              try {
                const raw = localStorage.getItem(k);
                const parsed = raw ? JSON.parse(raw) : null;
                if (Array.isArray(parsed)) {
                  const kvKey = 'search_recent:' + bid;
                  const target = getTargetArr(kvKey);
                  if (!target.length) {
                    parsed.slice(0, 6).forEach(x => target.push(String(x)));
                  }
                }
                migratedLsKeys.push(k);
              } catch (_) {}
            } else if (k === 'quiz_daily_stats_v1') {
              try {
                const raw = localStorage.getItem(k);
                const parsed = raw ? JSON.parse(raw) : null;
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                  const target = getTargetObj('daily_stats:global');
                  Object.keys(parsed).forEach(dayKey => {
                    const rec = parsed[dayKey];
                    if (!rec || typeof rec !== 'object') return;
                    const cur = target[dayKey];
                    if (!cur) {
                      target[dayKey] = rec;
                    } else {
                      target[dayKey] = {
                        a: Math.max(Number(cur.a) || 0, Number(rec.a) || 0),
                        c: Math.max(Number(cur.c) || 0, Number(rec.c) || 0)
                      };
                    }
                  });
                }
                migratedLsKeys.push(k);
              } catch (_) {}
            } else if (k === 'ai_feedback_v1') {
              try {
                const raw = localStorage.getItem(k);
                const parsed = raw ? JSON.parse(raw) : null;
                if (Array.isArray(parsed)) {
                  const kvKey = 'ai_feedback:global';
                  const target = getTargetArr(kvKey);
                  if (!target.length) parsed.slice(-100).forEach(it => target.push(it));
                }
                migratedLsKeys.push(k);
              } catch (_) {}
            } else if (k.indexOf('quiz_daily_goal_v1_') === 0 || k.indexOf('quiz_confidence_v1_') === 0) {
              // Retired per-bank tasks are discarded; the unsuffixed stats target stays.
              migratedLsKeys.push(k);
            }
          }

          // 二次遍历单题笔迹槽 ink_<bankId>_<qid>，确保并入库级表后再删 localStorage
          for (const k of inkKeys) {
            const rest = k.slice(4);
            let bid = null, qid = null;
            for (let j = 0; j < sortedKnownIds.length; j++) {
              const cand = sortedKnownIds[j];
              if (rest.indexOf(cand + '_') === 0) {
                bid = cand;
                qid = rest.slice(cand.length + 1);
                break;
              }
            }
            if (!bid) {
              const parts = rest.split('_');
              if (parts.length === 2 && parts[0] && parts[1]) {
                bid = parts[0];
                qid = parts[1];
              }
            }
            if (!bid || !qid) continue;
            try {
              const raw = localStorage.getItem(k);
              const parsed = raw ? JSON.parse(raw) : null;
              if (parsed && Array.isArray(parsed.strokes) && parsed.strokes.length) {
                const target = getTargetObj('ink:' + bid);
                const existingMem = _mem.get('ink:' + bid);
                if ((!existingMem || !existingMem[qid]) && !target[qid]) {
                  target[qid] = { v: 1, strokes: parsed.strokes };
                }
              }
              migratedLsKeys.push(k);
            } catch (_) {}
          }

          if (dirtyMap.size > 0) {
            migrationMeta ||= await readMigrationMetas();
            // Retain the pre-migration localStorage side, including conflicting
            // entries skipped when IndexedDB already contains the same key.
            const portable={version:2,exportedAt:Date.now(),banks:Object.create(null),vocabByBank:Object.create(null)};
            const fields=[['quiz_notes_v1_','notes'],['quiz_ink_v1_','inks'],['quiz_answers_v2_','answers'],
              ['quiz_user_vocab_','vocab'],['quiz_learning_v1_','learning'],['quiz_fsrs_v1_','fsrs'],
              ['quiz_favorites_v2_','favorites'],['quiz_wrong_counts_v1_','wrongCounts'],['quiz_wrong_causes_v1_','wrongCauses'],
              ['quiz_sync_meta_v1_','syncMeta'],['quiz_ur_wrong_streaks_v1_','wrongStreaks'],
              ['quiz_playlists_v1_','playlists'],['quiz_exam_history_v1_','examHistory'],['quiz_exam_chapters_v1_','examChapters']];
            for (const key of migratedLsKeys) {
              const pair=fields.find(([prefix])=>key.startsWith(prefix));
              if (!pair) continue;
              const id=key.slice(pair[0].length),value=JSON.parse(localStorage.getItem(key));
              if (!id || !value || typeof value!=='object') continue;
              const {name,stableBankId,revision,mappingStamp,contentStamp}=migrationMeta.get(id)||{};
              const bank=portable.banks[id]??={name:name||id,stableBankId,revision,mappingStamp,contentStamp};
              if (pair[1]==='vocab') portable.vocabByBank[id]=value;
              else bank[pair[1]]=value;
            }
            if (Object.keys(portable.banks).length) {
              const json=JSON.stringify(portable),key='@migration/'+portable.exportedAt;
              await dbPutTo(IMG_STORE,{key,json,hash:digest(json)});
              if ((await dbGetFrom(IMG_STORE,key))?.json!==json) throw Error('迁移副本读回失败');
            }
            await idbTxStore(KV_STORE, 'readwrite', store => {
              dirtyMap.forEach((val, kvKey) => {
                store.put({ key: kvKey, value: val, updatedAt: todayMs });
              });
            });
            dirtyMap.forEach((val,key)=>{ _mem.set(key,val); committedTime.set(key,todayMs); });
            // 仅在 IndexedDB 事务提交成功后才释放 localStorage 旧键
            migratedLsKeys.forEach(k => {
              try { localStorage.removeItem(k); } catch (_) {}
            });
          } else if (migratedLsKeys.length > 0) {
            migratedLsKeys.forEach(k => {
              try { localStorage.removeItem(k); } catch (_) {}
            });
          }
        } catch (migErr) {
          console.warn('[ShellUserStore] 旧数据迁移异常（已保留原始 localStorage 数据）:', migErr);
        }
      }

        _preloaded = true;
        try {
          if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
            window.dispatchEvent(new CustomEvent('ShellUserStore:preloaded', { detail: { ok: true } }));
          }
        } catch (_) {}
        return true;
      })();
      try {
        return await _preloadPromise;
      } finally {
        _preloadPromise = null;
      }
    }

    function getSync(key, fallback) {
      if (_mem.has(key)) return _mem.get(key);
      return fallback;
    }

    // Only the synchronous planning pass writes to this map. No event-loop turn
    // can insert a user edit into the batch.
    let staging=null;
    function set(key, value, legacyLsKey) {
      if (staging) {
        staging.set(key,{key,value:clonePlain(value),legacyLsKey});
        return Promise.resolve();
      }
      const kStr = String(key);
      const mySeq = (_keySeq.get(kStr) || 0) + 1;
      _keySeq.set(kStr, mySeq);
      const valSnapshot = clonePlain(value);
      const previous = _mem.get(kStr);
      // 调用方可等待实际提交结果。失败时只回滚当前这次乐观更新，不能覆盖后续写入。
      const fallback = () => {
        if (_keySeq.get(kStr) !== mySeq) return false;
        if (legacyLsKey) {
          try { localStorage.setItem(legacyLsKey, JSON.stringify(valSnapshot)); return true; } catch (_) {}
        }
        if (kStr.startsWith('exam_history:') || kStr.startsWith('vocab:')) {
          if (previous === undefined) _mem.delete(kStr);
          else _mem.set(kStr, previous);
        }
        return false;
      };
      if (_preloaded || (!_preloadPromise && !_mem.has(kStr))) {
        _mem.set(kStr, value);
      }
      if (isAvailable()) {
        return enqueueKeyOp(kStr, async () => {
          let finalVal = valSnapshot;
          if (!_preloaded) {
            if (_preloadPromise) {
              try { await _preloadPromise; } catch (_) {}
              const base = _mem.get(kStr);
              if (base !== undefined) {
                finalVal = mergeStoreValue(base, valSnapshot);
              }
            } else {
              const existingRow = await dbGetFrom(KV_STORE, kStr);
              if (existingRow && existingRow.value !== undefined) {
                finalVal = mergeStoreValue(existingRow.value, valSnapshot);
              }
            }
          }
          if (_keySeq.get(kStr) === mySeq) {
            _mem.set(kStr, finalVal);
          }
          const updatedAt=Date.now();
          await dbPutTo(KV_STORE, { key: kStr, value: finalVal, updatedAt });
          committedTime.set(kStr,updatedAt);
          if (legacyLsKey && typeof localStorage !== 'undefined') {
            try { localStorage.removeItem(legacyLsKey); } catch (_) {}
          }
          return true;
        }).catch(err => {
          console.warn('[ShellUserStore] 写入 IndexedDB 失败，尝试回落 localStorage:', key, err);
          return fallback();
        });
      }
      return Promise.resolve(fallback());
    }

    function remove(key, legacyLsKey) {
      if (staging) {
        staging.set(key,{key,remove:true,legacyLsKey});
        return Promise.resolve();
      }
      const kStr = String(key);
      const mySeq = (_keySeq.get(kStr) || 0) + 1;
      _keySeq.set(kStr, mySeq);
      _mem.delete(kStr);
      if (legacyLsKey && typeof localStorage !== 'undefined') {
        try { localStorage.removeItem(legacyLsKey); } catch (_) {}
      }
      if (isAvailable()) {
        return enqueueKeyOp(kStr, async () => {
          if (_keySeq.get(kStr) === mySeq) {
            _mem.delete(kStr);
          }
          await dbDeleteFrom(KV_STORE, kStr);
          committedTime.delete(kStr);
        }).catch(() => {});
      }
      return Promise.resolve();
    }

    async function flush() {
      if (!_pendingWrites.size) return;
      await Promise.allSettled(Array.from(_pendingWrites));
    }

    return {
      isAvailable,
      preloadAll,
      getSync,
      keys: () => Array.from(_mem.keys()),
      set,
      remove,
      flush,
      stageChanges(fn) {
        if (staging || !_preloaded || _broken || !isAvailable()) throw Error('学习存储尚未就绪，操作已取消');
        const rows=staging=new Map();
        try { fn(); } finally { staging=null; }
        for (const row of rows.values()) {
          row.seq=_keySeq.get(row.key);
          row.before=committedTime.get(row.key);
          row.updatedAt=Date.now();
          row.base=JSON.stringify(_mem.get(row.key));
        }
        return [...rows.values()];
      },
      async commitChanges(rows,guard) {
        let failure;
        await idbTxStore(KV_STORE,'readwrite',(store,tx)=>{
          let checked=false;
          for (const row of rows) {
            const req=store.get(row.key);
            req.onsuccess=()=>{
              try {
                if (!checked) { guard?.(); checked=true; }
                const changed=row.before===undefined ? JSON.stringify(req.result?.value)!==row.base : req.result?.updatedAt!==row.before;
                if (_keySeq.get(row.key)!==row.seq || changed || JSON.stringify(_mem.get(row.key))!==row.base) {
                  failure=Error('写入期间学习记录已变化，请重试 · '+row.key);
                  tx.abort();
                  return;
                }
                if (row.remove) store.delete(row.key);
                else store.put({key:row.key,value:row.value,updatedAt:row.updatedAt});
              } catch (e) { failure=e;tx.abort(); }
            };
          }
        }).catch(e=>{throw failure||e;});
        for (const row of rows) {
          if (_keySeq.get(row.key)!==row.seq) continue;
          if (row.remove) committedTime.delete(row.key);
          else committedTime.set(row.key,row.updatedAt);
          if (row.remove) _mem.delete(row.key);
          else _mem.set(row.key,row.value);
          if (row.legacyLsKey) try { localStorage.removeItem(row.legacyLsKey); } catch (_) {}
        }
      },
      replaceCommitted(rows,removed) {
        for (const k of removed) { _mem.delete(k); committedTime.delete(k); }
        for (const {key,value} of rows) { _mem.set(key,value); committedTime.delete(key); }
      },
      isPreloaded: () => _preloaded,
      isBroken: () => _broken
    };
  })();
  window.ShellUserStore = ShellUserStore;

// [分片→shell_importer.js] ShellImageStore：无损原图二进制存储、对象 URL 与懒加载｜只改分片；改完 npm run build:parts
  // ================= 无损原图二进制分离存储引擎 (ShellImageStore) =================
  // 原样存储图片二进制字节，不经任何重编码与压缩，通过 Blob URL 100% 原画质按需渲染
  const ShellImageStore = (function () {
    const PLACEHOLDER_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const MAX_URL_CACHE = 80;
    const _urlCache = new Map(); // imgKey -> objectUrl / dataUrl
    const _inflight = new Map(); // imgKey -> Promise<string|null>
    let _resizeTimer = null;
    let _observerInstalled = false;

    function toUint8Array(raw) {
      if (!raw) return null;
      if (raw instanceof Uint8Array) return raw;
      if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
      if (Array.isArray(raw)) return new Uint8Array(raw);
      if (typeof raw === 'object') {
        const vals = Object.values(raw);
        if (vals.length) return new Uint8Array(vals);
      }
      return null;
    }

    function isUrlInDom(url) {
      if (typeof document === 'undefined' || !document.querySelectorAll) return false;
      try {
        const imgs = document.querySelectorAll('img');
        for (let i = 0; i < imgs.length; i++) {
          if (imgs[i] && imgs[i].src === url) return true;
        }
      } catch (_) {}
      return false;
    }

    function revokeUrlSafe(url) {
      if (!url || typeof url !== 'string' || url.indexOf('blob:') !== 0) return;
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try { URL.revokeObjectURL(url); } catch (_) {}
      }
    }

    function cacheSet(imgKey, url) {
      if (_urlCache.has(imgKey)) _urlCache.delete(imgKey);
      _urlCache.set(imgKey, url);
      while (_urlCache.size > MAX_URL_CACHE) {
        const oldestKey = _urlCache.keys().next().value;
        const oldestUrl = _urlCache.get(oldestKey);
        _urlCache.delete(oldestKey);
        if (oldestUrl && !isUrlInDom(oldestUrl)) {
          revokeUrlSafe(oldestUrl);
        }
      }
    }

    /**
     * 批量将原始无损图片二进制存入 IndexedDB bank_images 表。
     * @param {Array<{key:string, bankId:string, mime:string, bytes:Uint8Array}>} records 图片记录列表
     */
    async function saveImagesBatch(records) {
      if (!ShellUserStore.isAvailable() || !Array.isArray(records) || !records.length) return;
      const BATCH_SIZE = 50;
      for (let i = 0; i < records.length; i += BATCH_SIZE) {
        const slice = records.slice(i, i + BATCH_SIZE);
        await idbTxStore(IMG_STORE, 'readwrite', store => {
          for (let j = 0; j < slice.length; j++) {
            const rec = slice[j];
            if (rec && rec.key && rec.bytes) {
              store.put({
                key: String(rec.key),
                bankId: String(rec.bankId || ''),
                mime: rec.mime || 'image/png',
                bytes: rec.bytes
              });
            }
          }
        });
      }
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (!rec || !rec.key) continue;
        const k = String(rec.key);
        if (_urlCache.has(k)) {
          const oldUrl = _urlCache.get(k);
          _urlCache.delete(k);
          if (oldUrl && !isUrlInDom(oldUrl)) revokeUrlSafe(oldUrl);
        }
      }
    }

    /**
     * 获取指定图片键的 100% 无损原图 Blob URL（带 LRU 缓存与并发去重）。
     * @param {string} imgKey 图片唯一键 (bankId::normPath)
     * @returns {Promise<string|null>} Blob URL 或降级 data URL
     */
    async function getObjectUrl(imgKey) {
      if (!imgKey) return null;
      const keyStr = String(imgKey);
      if (_urlCache.has(keyStr)) {
        const hit = _urlCache.get(keyStr);
        _urlCache.delete(keyStr);
        _urlCache.set(keyStr, hit);
        return hit;
      }
      if (_inflight.has(keyStr)) return _inflight.get(keyStr);

      const task = (async () => {
        if (!ShellUserStore.isAvailable()) return null;
        try {
          const rec = await dbGetFrom(IMG_STORE, keyStr);
          if (!rec || !rec.bytes) return null;
          const u8 = toUint8Array(rec.bytes);
          if (!u8 || !u8.length) return null;
          const mime = rec.mime || 'image/png';
          let url = '';
          if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
            url = URL.createObjectURL(new Blob([u8], { type: mime }));
          } else {
            url = 'data:' + mime + ';base64,' + bytesToBase64(u8);
          }
          cacheSet(keyStr, url);
          return url;
        } catch (e) {
          console.warn('[ShellImageStore] 读取原图失败:', keyStr, e);
          return null;
        } finally {
          _inflight.delete(keyStr);
        }
      })();

      _inflight.set(keyStr, task);
      return task;
    }

    function scheduleResizeSync() {
      if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
      clearTimeout(_resizeTimer);
      _resizeTimer = setTimeout(() => {
        try { window.dispatchEvent(new Event('resize')); } catch (_) {}
      }, 60);
    }

    /**
     * 将单个携带 data-qzimg 占位符的 <img> 水合为无损原图 Blob URL。
     * @param {HTMLImageElement} imgEl 目标图片元素
     * @returns {Promise<boolean>} 是否成功替换
     */
    async function hydrateImg(imgEl) {
      if (!imgEl) return false;
      const qzKey = (imgEl.dataset && imgEl.dataset.qzimg)
        || (typeof imgEl.getAttribute === 'function' ? imgEl.getAttribute('data-qzimg') : '');
      if (!qzKey) return false;
      if (imgEl._qzHydratedKey === qzKey && imgEl.src && imgEl.src.indexOf(PLACEHOLDER_GIF) !== 0) {
        return true;
      }
      const url = await getObjectUrl(qzKey);
      if (!url) return false;
      // 异步返回后再次确认该节点仍绑定同一图片键，防切题竞态串图
      const latestKey = (imgEl.dataset && imgEl.dataset.qzimg)
        || (typeof imgEl.getAttribute === 'function' ? imgEl.getAttribute('data-qzimg') : '');
      if (latestKey !== qzKey) return false;
      imgEl._qzHydratedKey = qzKey;
      imgEl.onload = () => scheduleResizeSync();
      imgEl.src = url;
      return true;
    }

    /**
     * 批量扫描容器下所有携带 data-qzimg 的图片并水合。
     * @param {Element} [rootEl] 根容器，默认 document.body
     */
    function hydrateRoot(rootEl) {
      if (typeof document === 'undefined') return;
      const root = rootEl || document.body;
      if (!root) return;
      if (root.tagName === 'IMG') {
        hydrateImg(root);
        return;
      }
      if (root.childElementCount === 0) return;
      if (typeof root.getElementsByTagName === 'function') {
        if (root.getElementsByTagName('img').length === 0) return;
      }
      if (typeof root.querySelectorAll !== 'function') return;
      const list = root.querySelectorAll('img[data-qzimg]');
      for (let i = 0; i < list.length; i++) {
        hydrateImg(list[i]);
      }
    }

    /**
     * 彻底删除指定题库关联的全部二进制图片与缓存 URL；若传入 keepKeysSet 则仅清理不在保留集中的孤儿旧图。
     * @param {string|number} bankId 题库 ID
     * @param {Set<string>} [keepKeysSet] 需要保留的图片键集合
     */
    async function deleteBankImages(bankId, keepKeysSet) {
      const prefix = String(bankId) + '::';
      const hasKeep = keepKeysSet instanceof Set;
      for (const [k, url] of Array.from(_urlCache.entries())) {
        if (k.indexOf(prefix) === 0 && (!hasKeep || !keepKeysSet.has(k))) {
          _urlCache.delete(k);
          revokeUrlSafe(url);
        }
      }
      if (!ShellUserStore.isAvailable()) return;
      try {
        const keysToDelete = await runWithSharedDb(db => new Promise((resolve, reject) => {
          const tx = db.transaction(IMG_STORE, 'readonly');
          const store = tx.objectStore(IMG_STORE);
          if (typeof store.getAllKeys === 'function') {
            const req = store.getAllKeys();
            req.onsuccess = () => {
              const all = req.result || [];
              resolve(all.filter(k => {
                const ks = String(k);
                return ks.indexOf(prefix) === 0 && (!hasKeep || !keepKeysSet.has(ks));
              }));
            };
            req.onerror = () => reject(req.error);
          } else {
            const matched = [];
            const cReq = store.openCursor();
            cReq.onsuccess = (ev) => {
              const cursor = (ev && ev.target ? ev.target.result : cReq.result);
              if (!cursor) return;
              const ks = String(cursor.key);
              if (ks.indexOf(prefix) === 0 && (!hasKeep || !keepKeysSet.has(ks))) matched.push(cursor.key);
              cursor.continue();
            };
            cReq.onerror = () => reject(cReq.error);
            tx.oncomplete = () => resolve(matched);
          }
          tx.onerror = () => reject(tx.error);
        }));

        if (keysToDelete && keysToDelete.length) {
          await idbTxStore(IMG_STORE, 'readwrite', store => {
            for (let i = 0; i < keysToDelete.length; i++) store.delete(keysToDelete[i]);
          });
        }
      } catch (e) {
        console.warn('[ShellImageStore] 清理题库图片失败:', bankId, e);
      }
    }

    function installDomObserver() {
      if (_observerInstalled || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
      const SKIP_TAGS = new Set(['SPAN', 'SVG', 'USE', 'PATH', 'STYLE', 'SCRIPT', 'OPTION', 'BR', 'HR', 'KBD', 'SMALL', 'I', 'B', 'STRONG']);
      const SKIP_CLS = ['sheet-tile', 'abyss-sb-cell', 'abyss-heat-cell', 'lg-travel-pill', 'abyss-seg-slider', 'abyss-cmdk-item', 'abyss-cmdk-group', 'abyss-sb-ch', 'sheet-search-result', 'vocab-row'];
      const _pendingRoots = new Set();
      let _flushScheduled = false;
      const enqueueMicro = typeof queueMicrotask === 'function'
        ? queueMicrotask
        : (fn => Promise.resolve().then(fn));
      const flushRoots = () => {
        _flushScheduled = false;
        if (!_pendingRoots.size) return;
        const roots = Array.from(_pendingRoots);
        _pendingRoots.clear();
        const rootSet = new Set(roots);
        for (let i = 0; i < roots.length; i++) {
          const r = roots[i];
          if (!r || !r.isConnected) continue;
          let cur = r.parentNode;
          let covered = false;
          while (cur) {
            if (rootSet.has(cur)) { covered = true; break; }
            cur = cur.parentNode;
          }
          if (!covered) hydrateRoot(r);
        }
      };
      const attach = () => {
        if (_observerInstalled || !document.body) return;
        _observerInstalled = true;
        const mo = new MutationObserver(mutations => {
          let queued = false;
          for (let i = 0; i < mutations.length; i++) {
            const added = mutations[i].addedNodes;
            if (!added) continue;
            for (let j = 0; j < added.length; j++) {
              const node = added[j];
              if (!node || node.nodeType !== 1) continue;
              const tag = node.tagName;
              if (tag === 'IMG') {
                if (!node.hasAttribute || !node.hasAttribute('data-qzimg')) continue;
                _pendingRoots.add(node);
                queued = true;
                continue;
              }
              if (SKIP_TAGS.has(tag) || node.childElementCount === 0) continue;
              const cls = node.classList;
              if (cls && SKIP_CLS.some(c => cls.contains(c))) continue;
              if (typeof node.getElementsByTagName === 'function' && node.getElementsByTagName('img').length === 0) continue;
              _pendingRoots.add(node);
              queued = true;
            }
          }
          if (queued && !_flushScheduled) {
            _flushScheduled = true;
            enqueueMicro(flushRoots);
          }
        });
        mo.observe(document.body, { childList: true, subtree: true });
        hydrateRoot(document.body);
      };
      if (document.body) attach();
      else if (typeof document.addEventListener === 'function') {
        document.addEventListener('DOMContentLoaded', attach, { once: true });
      }
    }

    return {
      PLACEHOLDER_GIF,
      saveImagesBatch,
      getObjectUrl,
      forget(keys) {
        for (const key of keys) {
          const url=_urlCache.get(key);
          _urlCache.delete(key);
          if (url && !isUrlInDom(url)) revokeUrlSafe(url);
        }
      },
      hydrateImg,
      hydrateRoot,
      deleteBankImages,
      installDomObserver
    };
  })();
  window.ShellImageStore = ShellImageStore;
  ShellImageStore.installDomObserver();

// [分片→shell_importer.js] ZIP 解析（STORE + DEFLATE，零依赖）｜只改分片；改完 npm run build:parts
  // ================= ZIP 解析（STORE + DEFLATE，零依赖） =================
  const MAX_ZIP_ENTRY_BYTES = 128 * 1024 * 1024;
  const MAX_ZIP_TOTAL_BYTES = 256 * 1024 * 1024;
  const MAX_ZIP_ENTRIES = 50000;

  async function readZip(bufferOrU8) {
    const isView = bufferOrU8 instanceof Uint8Array;
    const u8 = isView ? bufferOrU8 : new Uint8Array(bufferOrU8);
    if (u8.length < 22) throw new Error('无效的 ZIP 压缩包（文件过短）');
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    // 定位 End of Central Directory（0x06054b50），严格校验 commentLen 对齐文件尾防尾部伪造签名
    let eocd = -1;
    const scanStart = Math.max(0, u8.length - 66000);
    for (let i = u8.length - 22; i >= scanStart; i--) {
      if (dv.getUint32(i, true) === 0x06054b50 && i + 22 + dv.getUint16(i + 20, true) === u8.length) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error('不是有效的 ZIP 文件（找不到目录结尾）');
    let entryCount = dv.getUint16(eocd + 10, true);
    let cdSize = dv.getUint32(eocd + 12, true);
    let cdOffset = dv.getUint32(eocd + 16, true);
    if (entryCount === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
      throw new Error('暂不支持 ZIP64 扩展头压缩包，请使用标准 ZIP 重新打包');
    }
    if (entryCount > MAX_ZIP_ENTRIES) {
      throw new Error('ZIP 条目数超出安全上限（' + MAX_ZIP_ENTRIES + '）');
    }
    if (cdOffset > u8.length || cdOffset + cdSize > eocd) throw new Error('ZIP 中央目录偏移越界，文件可能已损坏');

    const files = new Map();
    let p = cdOffset;
    let totalUncomp = 0;
    for (let n = 0; n < entryCount; n++) {
      if (p + 46 > u8.length) throw new Error('ZIP 中央目录记录截断，文件已损坏');
      if (dv.getUint32(p, true) !== 0x02014b50) break; // central directory header
      const flags = dv.getUint16(p + 8, true);
      if (flags & 0x0001) {
        throw new Error('暂不支持加密 ZIP 压缩包，请去除密码后重新导入');
      }
      const method = dv.getUint16(p + 10, true);
      const crc = dv.getUint32(p + 16, true);
      const compSize = dv.getUint32(p + 20, true);
      const uncompSize = dv.getUint32(p + 24, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const localOff = dv.getUint32(p + 42, true);
      if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF || localOff === 0xFFFFFFFF) {
        throw new Error('暂不支持 ZIP64 扩展头压缩包，请使用标准 ZIP 重新打包');
      }
      if (uncompSize > MAX_ZIP_ENTRY_BYTES) {
        throw new Error('ZIP 单文件声明体积超出 128MB 安全上限');
      }
      totalUncomp += uncompSize;
      if (totalUncomp > MAX_ZIP_TOTAL_BYTES) {
        throw new Error('ZIP 解压总大小超出 256MB 安全上限（防解压炸弹拦截）');
      }
      if (p + 46 + nameLen > u8.length) throw new Error('ZIP 文件名偏移越界');
      const name = decodeName(u8, p + 46, nameLen, flags);
      p += 46 + nameLen + extraLen + commentLen;
      if (!name || name.endsWith('/')) continue;
      if (method !== 0 && method !== 8) {
        throw new Error('不支持的 ZIP 压缩算法 (method=' + method + ')，请使用标准 STORE/DEFLATE 压缩');
      }

      // local file header：取真实的 name/extra 长度定位数据起点
      if (localOff + 30 > u8.length) throw new Error('ZIP 本地文件头越界：' + name);
      if (dv.getUint32(localOff, true) !== 0x04034b50) continue;
      const lNameLen = dv.getUint16(localOff + 26, true);
      const lExtraLen = dv.getUint16(localOff + 28, true);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      if (dataStart < localOff || dataStart + compSize > u8.length) {
        throw new Error('ZIP 压缩数据体越界（压缩包不完整）：' + name);
      }
      const raw = u8.subarray(dataStart, dataStart + compSize);
      files.set(name.replace(/\\/g, '/'), { method, raw, crc, uncompSize });
    }
    return files;
  }

  function decodeName(u8, off, len, flags) {
    // bit 11 (0x0800) = UTF-8 文件名；未置位时先按严格 UTF-8 尝试，非法字节序列再回落 GBK
    const slice = u8.subarray(off, off + len);
    if (flags & 0x0800) return new TextDecoder('utf-8').decode(slice);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(slice);
    } catch (_) {
      try { return new TextDecoder('gbk').decode(slice); } catch (e) {
        return new TextDecoder('utf-8').decode(slice);
      }
    }
  }

  async function inflate(raw, uncompSize, crc) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('当前 WebView 过旧且无解压能力，请改用 .json 题库或升级系统 WebView');
    }
    // 首选 deflate-raw（Chrome 103+）；老 WebView（如 Chrome 83）只有 deflate/gzip——
    // 好在 zip 目录里就存着未压缩数据的 CRC32 与大小，手工包一层标准 gzip 头尾即可用 gzip 流解压
    let format = 'deflate-raw';
    let payload = raw;
    try {
      new DecompressionStream('deflate-raw');
    } catch (e) {
      format = 'gzip';
      const wrapped = new Uint8Array(raw.length + 18);
      const head = [0x1f, 0x8b, 0x08, 0x00, 0, 0, 0, 0, 0x00, 0xff];
      for (let i = 0; i < 10; i++) wrapped[i] = head[i];
      wrapped.set(raw, 10);
      const dv = new DataView(wrapped.buffer);
      dv.setUint32(10 + raw.length, (crc || 0) >>> 0, true);      // CRC32(未压缩数据)
      dv.setUint32(14 + raw.length, (uncompSize || 0) >>> 0, true); // ISIZE
      payload = wrapped;
    }
    const ds = new DecompressionStream(format);
    const stream = new Blob([payload]).stream().pipeThrough(ds);
    if (stream && typeof stream.getReader === 'function') {
      const reader = stream.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const step = await reader.read();
        if (step.done) break;
        const val = step.value;
        if (!val || !val.byteLength) continue;
        total += val.byteLength;
        if (total > MAX_ZIP_ENTRY_BYTES) {
          try { await reader.cancel(); } catch (_) {}
          throw new Error('ZIP 单文件解压体积超出 128MB 安全上限（防解压炸弹拦截）');
        }
        chunks.push(val);
      }
      const out = new Uint8Array(total);
      let off = 0;
      for (let i = 0; i < chunks.length; i++) {
        out.set(chunks[i], off);
        off += chunks[i].byteLength;
      }
      return out;
    }
    const buf = await new Response(stream).arrayBuffer();
    if (buf.byteLength > MAX_ZIP_ENTRY_BYTES) {
      throw new Error('ZIP 单文件解压体积超出 128MB 安全上限（防解压炸弹拦截）');
    }
    return new Uint8Array(buf);
  }

  function crc32(u8) {
    let c, crc = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) {
      c = (crc ^ u8[i]) & 0xFF;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      crc = (crc >>> 8) ^ c;
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

// [分片→shell_importer.js] 题库 HTML 消毒、URL/样式白名单、实体解码、转题目 HTML｜只改分片；改完 npm run build:parts
  // ================= 工具 =================
  function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return h.toString(36);
  }
  const pick = (obj, keys) => { for (const k of keys) { if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k]; } return undefined; };
  const hasAnyField = (obj, keys) => Boolean(obj && typeof obj === 'object' && Array.isArray(keys) && keys.some(k => Object.prototype.hasOwnProperty.call(obj, k) && obj[k] !== undefined));
  const escapeHtml = s => String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const IMG_TAG_RE = /<img\b[^>]*?\ssrc\s*=\s*(?:"[^"]*"|'[^']*')[^>]*?>/gi;
  const IMG_SRC_PARTS_RE = /(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)')/i;

  const BANK_HTML_ALLOWED_TAGS = new Set([
    'p', 'div', 'span', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins',
    'sub', 'sup', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr',
    'th', 'td', 'caption', 'img', 'a', 'code', 'pre', 'blockquote', 'hr',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'mark', 'small', 'center', 'font',
    'wbr', 'col'
  ]);
  const BANK_HTML_DROP_WITH_CONTENT_TAGS = new Set([
    'script', 'style', 'iframe', 'object', 'embed', 'applet', 'noscript',
    'svg', 'math', 'template', 'textarea', 'title', 'xmp',
    'form', 'input', 'button', 'select', 'option', 'link', 'meta', 'base'
  ]);
  const BANK_HTML_GLOBAL_ATTRS = new Set([
    'class', 'title', 'alt', 'width', 'height', 'align', 'valign',
    'colspan', 'rowspan', 'border', 'cellpadding', 'cellspacing',
    'dir', 'lang', 'start', 'type', 'color', 'size', 'face'
  ]);
  const BANK_HTML_VOID_TAGS = new Set(['br', 'hr', 'img', 'wbr', 'col']);
  const BANK_HTML_FORBIDDEN_ATTRS = new Set(['srcdoc', 'formaction', 'xlink:href', 'xmlns']);

  function decodeBankHtmlEntities(s) {
    return String(s || '')
      .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
        const cp = parseInt(hex, 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
      })
      .replace(/&#(\d+);?/g, (_, dec) => {
        const cp = parseInt(dec, 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
      })
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&amp;/gi, '&');
  }

  function sanitizeBankUrl(val, allowDataImage) {
    const trimmed = String(val || '').trim();
    if (!trimmed) return null;
    const decoded = decodeBankHtmlEntities(trimmed).replace(/[\u0000-\u0020\u007f]+/g, '');
    const lower = decoded.toLowerCase();
    if (/^(?:javascript|vbscript|file):/.test(lower)) return null;
    if (lower.startsWith('data:')) {
      if (allowDataImage && /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,[a-z0-9+/=]+$/i.test(decoded)) {
        return trimmed;
      }
      return null;
    }
    if (lower.startsWith('http://')) {
      return 'https://' + trimmed.replace(/^http:\/\//i, '');
    }
    if (lower.startsWith('https://') || lower.startsWith('blob:')) {
      return trimmed;
    }
    const colonIdx = decoded.indexOf(':');
    const slashIdx = decoded.search(/[/?#]/);
    if (colonIdx !== -1 && (slashIdx === -1 || colonIdx < slashIdx)) {
      return null;
    }
    return trimmed;
  }

  function sanitizeBankStyle(val) {
    const s = String(val || '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (!s) return null;
    const compact = decodeBankHtmlEntities(s).replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
    if (compact.includes('expression(') || compact.includes('javascript:') ||
        compact.includes('vbscript:') || compact.includes('behavior:') ||
        compact.includes('-moz-binding') || compact.includes('@import') ||
        /url\s*\(/i.test(compact)) {
      return null;
    }
    return s;
  }

  /**
   * 对题库富文本执行严格的白名单 HTML XSS 消毒（入库前即清除危险标签、事件属性与伪协议）。
   * 保留安全的排版标签、表格、合法图片（含相对路径、data:image/png 等及 data-qzimg）与外链（强制 noopener noreferrer）。
   * @param {string} html 原始题库 HTML 或文本
   * @returns {string} 消毒后的安全 HTML
   */
  function sanitizeBankHtml(html) {
    if (html === undefined || html === null) return '';
    const raw = String(html);
    if (!raw) return '';
    if (raw.indexOf('<') === -1 && raw.indexOf('&') === -1) {
      return raw.replace(/>/g, '&gt;');
    }

    if (typeof DOMParser !== 'undefined' && typeof document !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString('<body>' + raw + '</body>', 'text/html');
        const body = doc && doc.body;
        if (body) {
          const cleanNode = (node) => {
            const children = Array.from(node.childNodes || []);
            for (const child of children) {
              if (child.nodeType === 8) {
                child.remove();
                continue;
              }
              if (child.nodeType !== 1) continue;
              const tag = String(child.tagName || '').toLowerCase();
              if (BANK_HTML_DROP_WITH_CONTENT_TAGS.has(tag)) {
                child.remove();
                continue;
              }
              cleanNode(child);
              if (!BANK_HTML_ALLOWED_TAGS.has(tag)) {
                const frag = doc.createDocumentFragment();
                while (child.firstChild) frag.appendChild(child.firstChild);
                child.replaceWith(frag);
                continue;
              }
              const attrs = Array.from(child.attributes || []);
              for (const attr of attrs) {
                const aname = String(attr.name || '').toLowerCase();
                if (aname.startsWith('on') || BANK_HTML_FORBIDDEN_ATTRS.has(aname)) {
                  child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'style') {
                  const safeStyle = sanitizeBankStyle(attr.value);
                  if (safeStyle) child.setAttribute('style', safeStyle);
                  else child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'src' && tag === 'img') {
                  const safeSrc = sanitizeBankUrl(attr.value, true);
                  if (safeSrc) child.setAttribute('src', safeSrc);
                  else child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'href' && tag === 'a') {
                  const safeHref = sanitizeBankUrl(attr.value, false);
                  if (safeHref) child.setAttribute('href', safeHref);
                  else child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'target' && tag === 'a') {
                  const tv = String(attr.value || '').trim().toLowerCase();
                  if (tv === '_blank' || tv === '_self') child.setAttribute('target', tv);
                  else child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'rel' && tag === 'a') continue;
                if ((aname === 'loading' || aname === 'decoding') && tag === 'img') continue;
                if (/^data-[a-z0-9_-]+$/i.test(aname) || BANK_HTML_GLOBAL_ATTRS.has(aname)) {
                  continue;
                }
                child.removeAttribute(attr.name);
              }
              if (tag === 'a' && child.getAttribute('target') === '_blank') {
                child.setAttribute('rel', 'noopener noreferrer');
              }
            }
          };
          cleanNode(body);
          const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          const serializeNode = (node) => {
            if (node.nodeType === 3) return escText(node.nodeValue || '');
            if (node.nodeType !== 1) return '';
            const tag = String(node.tagName || '').toLowerCase();
            if (!BANK_HTML_ALLOWED_TAGS.has(tag)) {
              return Array.from(node.childNodes || []).map(serializeNode).join('');
            }
            const attrParts = [];
            for (const attr of Array.from(node.attributes || [])) {
              attrParts.push(`${attr.name}="${escAttr(attr.value)}"`);
            }
            const open = attrParts.length ? `<${tag} ${attrParts.join(' ')}>` : `<${tag}>`;
            if (BANK_HTML_VOID_TAGS.has(tag)) return open;
            const inner = Array.from(node.childNodes || []).map(serializeNode).join('');
            return `${open}${inner}</${tag}>`;
          };
          return Array.from(body.childNodes || []).map(serializeNode).join('');
        }
      } catch (_) {}
    }

    // 无 DOM 环境回退白名单消毒器（循环剥离直至收敛，防御 <scr<script>ipt> 等嵌套绕过）
    let out = raw;
    let prevOut = '';
    const pairDropRe = /<(script|style|iframe|object|embed|applet|noscript|svg|math|template|textarea|title|xmp|form|input|button|select|option|link|meta|base)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
    const singleDropRe = /<(script|style|iframe|object|embed|applet|noscript|svg|math|template|textarea|title|xmp|form|input|button|select|option|link|meta|base)\b[^>]*\/?>/gi;
    for (let pass = 0; pass < 8 && out !== prevOut; pass++) {
      prevOut = out;
      out = out.replace(/<!--[\s\S]*?-->/g, '');
      out = out.replace(pairDropRe, '');
      out = out.replace(singleDropRe, '');
    }
    const escapeAttr = (v) => String(v)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    out = out.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>/g, (full, slash, rawTag, rawAttrs) => {
      const tag = rawTag.toLowerCase();
      if (!BANK_HTML_ALLOWED_TAGS.has(tag)) return '';
      if (slash) return BANK_HTML_VOID_TAGS.has(tag) ? '' : `</${tag}>`;
      const isSelfClose = /\/\s*$/.test(rawAttrs) || BANK_HTML_VOID_TAGS.has(tag);
      const attrSource = rawAttrs.replace(/\/\s*$/, '');
      const kept = [];
      let hasTargetBlank = false;
      let hasRel = false;
      const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let m;
      while ((m = attrRe.exec(attrSource))) {
        const aname = m[1].toLowerCase();
        const aval = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''));
        if (aname.startsWith('on') || BANK_HTML_FORBIDDEN_ATTRS.has(aname)) continue;
        if (aname === 'style') {
          const safeStyle = sanitizeBankStyle(aval);
          if (safeStyle) kept.push(`style="${escapeAttr(safeStyle)}"`);
          continue;
        }
        if (aname === 'src' && tag === 'img') {
          const safeSrc = sanitizeBankUrl(aval, true);
          if (safeSrc) kept.push(`src="${escapeAttr(safeSrc)}"`);
          continue;
        }
        if (aname === 'href' && tag === 'a') {
          const safeHref = sanitizeBankUrl(aval, false);
          if (safeHref) kept.push(`href="${escapeAttr(safeHref)}"`);
          continue;
        }
        if (aname === 'target' && tag === 'a') {
          const tv = String(aval || '').trim().toLowerCase();
          if (tv === '_blank' || tv === '_self') {
            kept.push(`target="${tv}"`);
            if (tv === '_blank') hasTargetBlank = true;
          }
          continue;
        }
        if (aname === 'rel' && tag === 'a') {
          hasRel = true;
          kept.push(`rel="${escapeAttr(aval)}"`);
          continue;
        }
        if (((aname === 'loading' || aname === 'decoding') && tag === 'img') ||
            /^data-[a-z0-9_-]+$/i.test(aname) || BANK_HTML_GLOBAL_ATTRS.has(aname)) {
          kept.push(m[2] !== undefined || m[3] !== undefined || m[4] !== undefined
            ? `${aname}="${escapeAttr(aval)}"`
            : aname);
        }
      }
      if (tag === 'a' && hasTargetBlank && !hasRel) {
        kept.push('rel="noopener noreferrer"');
      }
      const attrStr = kept.length ? ' ' + kept.join(' ') : '';
      return `<${tag}${attrStr}${isSelfClose && !BANK_HTML_VOID_TAGS.has(tag) ? ' /' : ''}>`;
    });
    return out;
  }
  if (typeof window !== 'undefined') window.__sanitizeBankHtml = sanitizeBankHtml;

  function toQuestionHtml(v) {
    if (v === undefined || v === null) return '';
    let s = String(v);
    if (!/<[a-z][\s\S]*>/i.test(s)) return '<p>' + escapeHtml(s).replace(/\r?\n/g, '<br>') + '</p>';
    return sanitizeBankHtml(s);
  }

// [分片→shell_importer.js] 题目字段自动识别与归一化（选项/答案/生词/题型）｜只改分片；改完 npm run build:parts
  // ================= 字段自动识别与归一化 =================
  const TYPE_MAP = {
    single: 'single', '单选': 'single', '单选题': 'single', '单项选择': 'single', '单选题 ': 'single',
    multiple: 'multiple', '多选': 'multiple', '多选题': 'multiple', '多项选择': 'multiple',
    indefinite: 'indefinite', '不定项': 'indefinite', '不定项选择': 'indefinite', '不定项选择题': 'indefinite',
    judge: 'judge', '判断': 'judge', '判断题': 'judge',
    // 壳适配：背诵卡题型——填空与大题（名词解释/简答/论述），渲染与自评由 recite_plus.js 承接
    blank: 'blank', fill: 'blank', fillin: 'blank', 'fill-in': 'blank',
    '填空': 'blank', '填空题': 'blank', '填空題': 'blank',
    essay: 'essay', recite: 'essay', term: 'essay', subject: 'essay',
    '简答': 'essay', '简答题': 'essay', '论述': 'essay', '论述题': 'essay',
    '问答': 'essay', '问答题': 'essay', '名词解释': 'essay', '大题': 'essay'
  };
  const TRUE_SET = new Set(['对', '正确', '√', '是', 'T', 'TRUE', 'Y', 'YES', 'A']);
  const FALSE_SET = new Set(['错', '错误', '×', 'X', '否', 'F', 'FALSE', 'N', 'NO', 'B']);
  // 仅凭中文判断词/英文真假词认定判断题；A/B/T/F 裸字母不算（否则单选题答案 A/B 会被误判成判断题，
  // 进而被判断题分支替换掉全部选项，毁掉题目数据）
  const JUDGE_WORD_RE = /^(对|错|正确|错误|√|×|x是对的|是|否|true|false|yes|no)$/i;

  const FIELD_ALIASES = {
    id: ['id', 'qid', 'questionId'],
    question: ['question', 'questionHtml', 'stem', 'title', '题干', '题目', 'content', 'text'],
    options: ['options', '选项', 'choices', 'opts', 'answers'],
    answer: ['answer', '答案', '正确答案', 'correct', 'correctAnswer', 'correct_answer', 'right', 'key', 'da', 'ans'],
    type: ['type', '题型', 'questionType', '类型'],
    analysis: ['analysis', '解析', '答案解析', '详解', '解释', 'explanation', 'explain'],
    translation: ['translation', 'trans', 'cn', '译文', '题干翻译', '中文翻译', '汉译', '翻译', 'zh', 'questionTranslation', 'translationZh', 'chinese'],
    optionTranslations: ['optionTranslations', 'optTrans', '选项翻译'],
    vocabList: ['vocabList', 'vocab', '生词', 'words', '核心词汇'],
    points: ['points', 'keyPoints', '采分点', '得分点', '要点', 'answerPoints'],
    twinId: ['twin_id', 'twinId', '孪生题ID'],
    deepAnalysis: ['deepAnalysis', 'aiAnalysis', 'ai_analysis', 'deep_analysis', '深度解析']
  };

  function normalizeOptions(q) {
    let raw = pick(q, FIELD_ALIASES.options);
    const out = [];
    if (Array.isArray(raw)) {
      // 只有整组使用 A 空格、B 空格…时才去掉空格式编号，避免误删英语冠词。
      const spacedLabels = raw.length > 1 && raw.every((item, i) =>
        typeof item === 'string' && item.trim().match(/^([A-Za-z])\s+\S/)?.[1].toUpperCase() === String.fromCharCode(65 + i));
      raw.forEach((o, i) => {
        if (o === null || o === undefined) return;
        if (typeof o === 'object') {
          const key = String(pick(o, ['key', 'label', 'letter', 'k']) || String.fromCharCode(65 + i)).toUpperCase();
          const text = toQuestionHtml(pick(o, ['text', 'content', 'value', 'option', 't']));
          out.push({ key, text });
        } else {
          const value = String(o).trim();
          const m = value.match(/^\[?([A-Za-z])\]?[.、：:,]\s*([\s\S]+)$/)
            || value.match(/^\[([A-Za-z])\]\s*([\s\S]+)$/)
            || (spacedLabels && value.match(/^([A-Za-z])\s+([\s\S]+)$/));
          const key = (m ? m[1] : String.fromCharCode(65 + i)).toUpperCase();
          out.push({ key, text: toQuestionHtml(m ? m[2] : value) });
        }
      });
    } else if (raw && typeof raw === 'object') {
      Object.keys(raw).sort().forEach(k => {
        out.push({ key: k.toUpperCase(), text: toQuestionHtml(raw[k]) });
      });
    }
    return out;
  }

  function normalizeAnswer(q, options, type) {
    let a = pick(q, FIELD_ALIASES.answer);
    if (a === undefined || a === null) return '';
    if (Array.isArray(a)) {
      const mapped = a.map(x => normKey(x, options));
      return mapped.every(Boolean) ? [...new Set(mapped)] : [];
    }
    const s = String(a).trim();
    const up = s.toUpperCase();
    if (type === 'judge' && (s === '0' || s === '1')) return s === '1' ? 'TRUE' : 'FALSE';
    // 判断词（TRUE/FALSE/YES/NO 等）禁止被多键字母分支误拆（如 "FALSE" 含字母 'A'）
    if (JUDGE_WORD_RE.test(s) || TRUE_SET.has(up) || FALSE_SET.has(up)) {
      return normKey(s, options);
    }
    // 完整选项文本精确匹配优先于多键字母拆分（避免英文单词选项正文如 "Cable" 被拆出字母）
    if (options.length > 0) {
      const plain = s.replace(/<[^>]*>/g, '').trim();
      const byText = options.find(o => o.text.replace(/<[^>]*>/g, '').trim() === plain);
      if (byText) return byText.key;
    }
    // “A,C” / “A、C” / “AC” 拆多键（连续字母或带分隔符都支持）
    if (options.length > 0 && s.length > 1 && /^[A-Za-z](?:[\s,，、;；&+\/|.\-]*[A-Za-z])+$/.test(s)) {
      // 已校验分隔符，支持连写和分隔符混用，如 AB；C。
      const letters = s.toUpperCase().match(/[A-Z]/g);
      const validKeys = new Set(options.map(o => o.key));
      if (letters.every(k => validKeys.has(k))) {
        const keys = [...new Set(letters)];
        if (keys.length > 1) return keys;
        if (keys.length === 1) return keys[0];
      }
    }
    return normKey(s, options);
  }

  function normKey(v, options) {
    if (v === undefined || v === null) return '';
    let s = String(v).trim();
    if (!s) return '';
    const up = s.toUpperCase();
    if (/^[0-9]+$/.test(s)) { // 数字答案 1-4 → A-D
      const n = parseInt(s, 10);
      return n >= 1 && n <= 26 ? String.fromCharCode(64 + n) : '';
    }
    if (options && options.length) {
      const hit = options.find(o => o.key === up);
      if (hit) return up;
      // 答案给的是选项文本 → 反查键
      const plain = s.replace(/<[^>]*>/g, '').trim();
      const byText = options.find(o => o.text.replace(/<[^>]*>/g, '').trim() === plain);
      if (byText) return byText.key;
    }
    // 判断词（正确/错误/TRUE/FALSE/YES/NO等）禁止截断成首字母，保留完整供判断题识别与转换
    if (JUDGE_WORD_RE.test(s) || TRUE_SET.has(up) || FALSE_SET.has(up)) {
      return up;
    }
    return /^[A-Z]$/.test(up) ? up : '';
  }

  function normalizeVocab(v) {
    if (!Array.isArray(v)) return undefined;
    const list = v.map(item => {
      if (typeof item === 'string') return { word: item, meaning: '' };
      const w = pick(item, ['word', 'w', '单词', 'term', 'text']);
      const m = pick(item, ['meaning', 'm', '释义', '汉译', 'trans', 'definition']);
      return w ? { word: String(w), meaning: m === undefined ? '' : String(m) } : null;
    }).filter(Boolean);
    return list.length ? list : undefined;
  }

  function detectType(q, options, answer) {
    const explicit = pick(q, FIELD_ALIASES.type);
    if (explicit !== undefined) {
      const t = TYPE_MAP[String(explicit).trim().toLowerCase()] || TYPE_MAP[String(explicit).trim()];
      if (t) return t;
    }
    if (Array.isArray(answer)) return answer.length > 1 ? 'multiple' : 'single';
    if (options.length === 2) return 'judge';
    const rawAns = pick(q, FIELD_ALIASES.answer);
    if (JUDGE_WORD_RE.test(String(answer).trim()) || JUDGE_WORD_RE.test(String(rawAns || '').trim())) return 'judge';
    return 'single';
  }

// [分片→shell_importer.js] 题库结构归一化（章节/小节）、图片内联或二进制分离｜只改分片；改完 npm run build:parts
  function recountBankSections(chapters, questions) {
    const counts = new Map();
    for (const chapter of chapters) {
      chapter.questionCount = 0;
      const sections = new Map();
      for (const section of chapter.sections || []) {
        section.questionCount = 0;
        sections.set(String(section.id), section);
      }
      counts.set(String(chapter.id), { chapter, sections });
    }
    for (const q of questions) {
      const group = counts.get(String(q.chapterId));
      if (!group) continue;
      group.chapter.questionCount++;
      if (q.sectionId == null || !String(q.sectionId).trim()) continue;
      const id = String(q.sectionId);
      let section = group.sections.get(id);
      if (!section) {
        // 增量包可在已有章节下新增小节，保留原目录顺序并按首次出现追加。
        section = { id, title: q.sectionTitle || '小节 ' + id, questionCount: 0 };
        (group.chapter.sections ||= []).push(section);
        group.sections.set(id, section);
      }
      section.questionCount++;
    }
  }

  function normalizeBank(raw, fallbackName) {
    if (!raw || typeof raw !== 'object') throw new Error('题库 JSON 结构不正确');
    const qRaw = pick(raw, ['questions', '题目', '题库', 'items', 'list', 'data']);
    const questions = Array.isArray(qRaw) ? qRaw : null;
    if (!questions) throw new Error('题库 JSON 缺少 questions 数组');

    const bankName = String(pick(raw, ['name', 'title', '题库名', '题库', 'subject']) || fallbackName || '导入题库');
    const stableBankId = String(raw.stableBankId || '').trim();
    const revision = String(raw.revision || '').trim();
    if (stableBankId && (!/^[\w.-]{1,100}$/.test(stableBankId) || !revision || revision.length>120)) {
      throw new Error('正式题库需要稳定库标识和修订号');
    }
    const bankId = stableBankId ? 'rev_' + stableBankId : 'imp_' + fnv1a(bankName);
    const questionMeta = Object.create(null);
    const withdrawn = [];
    const sourceText = s => String(s ?? '').trim().slice(0,240);
    const keys = a => (Array.isArray(a) ? a.join('') : String(a ?? '')).toUpperCase().replace(/[\s,，、;；&+\/|.\-]/g,'').split('').sort().join('');

    // ---------- 章节结构（ID + 标题双索引，避免仅有 ID 或仅有标题时章节脱节/重名分叉） ----------
    let chaptersRaw = pick(raw, ['chapters', '章节', 'categories', 'chapterList']);
    const chapters = [];
    const chById = new Map();
    const chByTitle = new Map();
    const normTitleKey = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
    function ensureChapter(title, hintId) {
      const hid = (hintId !== undefined && hintId !== null && String(hintId).trim() !== '') ? String(hintId).trim() : null;
      if (hid && chById.has(hid)) return chById.get(hid);
      const hasTitle = title !== undefined && title !== null && String(title).trim() !== '';
      const t = hasTitle ? String(title).trim() : '未分组';
      const tKey = normTitleKey(t);
      if (chByTitle.has(tKey) && (!hid || chByTitle.get(tKey).id === hid)) {
        return chByTitle.get(tKey);
      }
      const id = hid || 'ch_' + fnv1a(t);
      const ch = { id, title: t, sections: [], _secById: new Map(), _secByTitle: new Map() };
      chById.set(id, ch);
      if (!chByTitle.has(tKey)) chByTitle.set(tKey, ch);
      chapters.push(ch);
      return ch;
    }
    function ensureSection(ch, title, hintId) {
      const hid = (hintId !== undefined && hintId !== null && String(hintId).trim() !== '') ? String(hintId).trim() : null;
      if (hid && ch._secById.has(hid)) return ch._secById.get(hid);
      const t = (title === undefined || title === null || String(title).trim() === '') ? null : String(title).trim();
      if (!t && !hid) return null;
      const finalTitle = t || ('小节 ' + hid);
      const tKey = normTitleKey(finalTitle);
      if (t && ch._secByTitle.has(tKey) && (!hid || ch._secByTitle.get(tKey).id === hid)) {
        return ch._secByTitle.get(tKey);
      }
      const id = hid || 'sec_' + fnv1a(ch.title + '|' + finalTitle);
      const s = { id, title: finalTitle };
      ch._secById.set(id, s);
      if (!ch._secByTitle.has(tKey)) ch._secByTitle.set(tKey, s);
      ch.sections.push(s);
      return s;
    }
    if (Array.isArray(chaptersRaw)) {
      chaptersRaw.forEach(c => {
        if (!c || typeof c !== 'object') return;
        const title = String(pick(c, ['title', 'name', '章节名', 'chapterTitle']) || '未命名章节');
        const ch = ensureChapter(title, pick(c, ['id', 'chapterId']));
        const secs = pick(c, ['sections', '小节', 'sectionList']);
        if (Array.isArray(secs)) {
          secs.forEach(sc => {
            if (!sc || typeof sc !== 'object') return;
            ensureSection(ch, pick(sc, ['title', 'name', '小节名', 'sectionTitle']), pick(sc, ['id', 'sectionId']));
          });
        }
      });
    }

    // ---------- 题目归一化 ----------
    const usedIds = new Set();
    const qList = questions.map((q, idx) => {
      if (!q || typeof q !== 'object') q = { question: String(q) };
      let options = normalizeOptions(q);
      // 壳适配：背诵卡（blank/essay）的答案是大段文本/多空拼接，绝不能走选项键归一化
      // 保留原文与数值 0，在 detectType 之前按显式题型分流
      const explicitRaw = pick(q, FIELD_ALIASES.type);
      const explicitT = explicitRaw !== undefined
        ? (TYPE_MAP[String(explicitRaw).trim().toLowerCase()] || TYPE_MAP[String(explicitRaw).trim()])
        : undefined;
      let answer = (explicitT === 'blank' || explicitT === 'essay')
        ? String(pick(q, FIELD_ALIASES.answer) ?? '')
        : normalizeAnswer(q, options, explicitT);
      let type = detectType(q, options, answer);
      if (type === 'judge') {
        if (options.length !== 2) {
          options = [{ key: 'A', text: '<p>正确</p>' }, { key: 'B', text: '<p>错误</p>' }];
        }
        const optPlain = o => String((o && o.text) || '').replace(/<[^>]*>/g, '').trim().toUpperCase();
        const trueOpt = options.find(o => TRUE_SET.has(optPlain(o)) || /^(T|Y|TRUE)$/i.test(String(o.key || ''))) || options[0];
        const falseOpt = options.find(o => o !== trueOpt && (FALSE_SET.has(optPlain(o)) || /^(F|N|FALSE)$/i.test(String(o.key || ''))))
          || options.find(o => o !== trueOpt) || options[1];
        const s = String(answer).trim().toUpperCase();
        if (trueOpt && s === String(trueOpt.key || '').toUpperCase()) answer = trueOpt.key;
        else if (falseOpt && s === String(falseOpt.key || '').toUpperCase()) answer = falseOpt.key;
        else if (TRUE_SET.has(s)) answer = trueOpt ? trueOpt.key : 'A';
        else if (FALSE_SET.has(s)) answer = falseOpt ? falseOpt.key : 'B';
        else answer = '';
      }
      // 普通库也须保证判分键唯一且可选。仅修改解析的补丁允许省略答案。
      if (!stableBankId && type !== 'blank' && type !== 'essay' && options.length) {
        const available = new Set(options.map(o => o.key));
        if (available.size !== options.length) throw new Error('第 ' + (idx + 1) + ' 题选项编号重复');
        if (pick(q, FIELD_ALIASES.answer) !== undefined) {
          const selected = Array.isArray(answer) ? answer : [answer];
          if (!selected.length || selected.some(k => !k || !available.has(k)) ||
              (type === 'single' && selected.length !== 1)) {
            throw new Error('第 ' + (idx + 1) + ' 题答案无法匹配选项，请核对答案和题型');
          }
        }
      }
      if ((type === 'multiple' || type === 'indefinite') && !Array.isArray(answer)) {
        answer = answer ? [answer] : [];
      }
      if (type !== 'multiple' && type !== 'indefinite' && Array.isArray(answer)) {
        answer = answer[0] || ''; // 单选/判断的答案恒为字符串，避免下游 .trim()/比较出错
      }
      // 题目 id：优先原值，缺省按章节+序号确定性生成
      let qid = pick(q, FIELD_ALIASES.id);
      qid = qid === undefined || qid === null || qid === '' ? null : String(qid);
      const originalId=qid;
      if (stableBankId) qid=String(q.stableQuestionId || qid || '').trim();
      if (stableBankId && (!qid || usedIds.has(qid) || qid.length>200 || /^(?:constructor|prototype|__proto__)$/.test(qid))) {
        throw new Error('第 '+(idx+1)+' 题缺少稳定标识或标识重复');
      }
      if (!qid || usedIds.has(qid)) qid = 'q_' + idx + '_' + fnv1a(String(pick(q, FIELD_ALIASES.question) || idx));
      usedIds.add(qid);

      const chTitle = pick(q, ['chapterTitle', 'chapter', '章节', 'chapterName']);
      const secTitle = pick(q, ['sectionTitle', 'section', '小节', 'sectionName']);
      const ch = ensureChapter(chTitle, pick(q, ['chapterId']));
      const sec = ensureSection(ch, secTitle, pick(q, ['sectionId']));

      const out = {
        id: qid,
        bianhao: String(pick(q, ['bianhao', '编号', 'number', 'no']) || ''),
        chapterId: ch.id, chapterTitle: ch.title,
        sectionId: sec ? sec.id : null, sectionTitle: sec ? sec.title : null,
        type,
        question: toQuestionHtml(pick(q, FIELD_ALIASES.question)),
        options,
        answer,
        analysis: toQuestionHtml(pick(q, FIELD_ALIASES.analysis) || '')
      };
      const meta = raw.questionMeta?.[qid] ?? raw.questionMeta?.[originalId] ?? q.meta;
      if (stableBankId || meta?.reviewStatus || meta?.source) {
        const card=type==='essay'||type==='blank';
        const grading=card ? String(answer) : keys(answer);
        const status=String(meta?.reviewStatus || 'unchecked');
        const source=meta?.source || {};
        if (!['unchecked','verified','corrected','pending','withdrawn'].includes(status)) throw new Error(qid+' 校订状态无效');
        if (status!=='withdrawn') {
          if (stableBankId && !card && type!=='judge' && grading!==keys(pick(q,FIELD_ALIASES.answer))) throw new Error(qid+' 请用有效的选项键填写答案');
          if (card && !grading && !q.blanks?.length && !q.points?.length) throw new Error(qid+' 缺少文本答案或采分点');
          if (raw.fullTranslation && (!sourceText(q.translation) || options.some(o=>!sourceText(q.optionTranslations?.[o.key])))) throw new Error(qid+' 全译库缺少译文');
          const valid=new Set(options.map(o=>o.key));
          if (!card && (!grading || valid.size!==options.length || valid.size<2 ||
              (['judge','single'].includes(type) && grading.length!==1) ||
              [...grading].some(k=>!valid.has(k)) || new Set(grading).size!==grading.length)) throw new Error(qid+' 判分答案或选项无效');
          if (meta?.gradingAnswer!=null && (card ? String(meta.gradingAnswer) : keys(meta.gradingAnswer))!==grading) throw new Error(qid+' 校订答案与判分答案不一致');
          if (['corrected','pending'].includes(status) && (!sourceText(meta.sourceAnswer) || !sourceText(meta.reason))) throw new Error(qid+' 缺少原答案或校订理由');
          if (status==='pending' && (card ? String(meta.sourceAnswer) : keys(meta.sourceAnswer))!==grading) throw new Error(qid+' 待核题须按原答案暂判');
        }
        out.meta=questionMeta[qid]={
          source:{document:sourceText(source.document).split(/[\\/]/).pop(), chapter:sourceText(source.chapter),
            number:sourceText(source.number),figure:sourceText(source.figure),edition:sourceText(source.edition)},
          sourceAnswer:card ? String(meta?.sourceAnswer ?? grading) : [...keys(meta?.sourceAnswer ?? grading)],
          gradingAnswer:card ? grading : [...grading], reviewStatus:status, reason:sourceText(meta?.reason),
          changedIn:sourceText(meta?.changedIn),tags:Array.isArray(meta?.tags)?[...new Set(meta.tags.map(sourceText).filter(Boolean))].slice(0,30):[]
        };
        if (status==='withdrawn') withdrawn.push(qid);
      }
      if (q.diagram && typeof q.diagram==='object' && !Array.isArray(q.diagram)) out.diagram=q.diagram;
      const trans = pick(q, FIELD_ALIASES.translation);
      if (trans !== undefined) out.translation = String(trans);
      const vocab = normalizeVocab(pick(q, FIELD_ALIASES.vocabList));
      if (vocab) out.vocabList = vocab;
      // 题库格式规范承诺的选项翻译字段（docs/题库格式规范.md）：normalize 未透传，
      // 按 spec 出题的 bank.json 选项汉译会在导入时丢失
      const otRaw = pick(q, FIELD_ALIASES.optionTranslations);
      if (otRaw && typeof otRaw === 'object' && !Array.isArray(otRaw)) {
        const otMap = {};
        for (const [ok, ov] of Object.entries(otRaw)) {
          const oKey = String(ok).trim().toUpperCase();
          const oVal = String(ov ?? '').trim();
          if (oKey && oVal) otMap[oKey] = oVal;
        }
        if (Object.keys(otMap).length) out.optionTranslations = otMap;
      }
      const twinRaw = pick(q, FIELD_ALIASES.twinId);
      if (twinRaw !== undefined && twinRaw !== null && String(twinRaw).trim() !== '') {
        out.twin_id = String(twinRaw).trim();
      }
      const deepRaw = pick(q, FIELD_ALIASES.deepAnalysis);
      if (deepRaw !== undefined && deepRaw !== null) {
        const cleanDeepVal = (val) => {
          if (typeof val === 'string') return /<[a-z][\s\S]*>/i.test(val) ? sanitizeBankHtml(val) : val;
          if (Array.isArray(val)) return val.map(cleanDeepVal);
          if (val && typeof val === 'object') {
            const copy = {};
            for (const [dk, dv] of Object.entries(val)) copy[dk] = cleanDeepVal(dv);
            return copy;
          }
          return val;
        };
        if (typeof deepRaw === 'object' && !Array.isArray(deepRaw)) out.deepAnalysis = cleanDeepVal(deepRaw);
        else if (String(deepRaw).trim() !== '') {
          const ds = String(deepRaw);
          out.deepAnalysis = /<[a-z][\s\S]*>/i.test(ds) ? sanitizeBankHtml(ds) : ds;
        }
      }
      // 壳适配：背诵卡扩展字段透传（填空空位 / 大题采分点 / 名词标记）
      if (type === 'blank') {
        const bl = pick(q, ['blanks', '空位', 'blankAnswers']);
        if (Array.isArray(bl)) {
          const norm = bl.map(x => String(x == null ? '' : x).trim()).filter(Boolean);
          if (norm.length) out.blanks = norm;
        }
      }
      if (type === 'essay') {
        const kind = pick(q, ['kind', '子类型']);
        if (kind === 'term' || kind === 'essay') out.kind = String(kind);
        const pts = pick(q, FIELD_ALIASES.points);
        if (Array.isArray(pts)) {
          const cleanPt = (str) => (/<[a-z][\s\S]*>/i.test(str) ? sanitizeBankHtml(str) : str);
          const norm = pts.map(p => (p && typeof p === 'object')
            ? { t: cleanPt(String(pick(p, ['t', 'title', 'name', '标题']) || '')), v: cleanPt(String(pick(p, ['v', 'text', 'value', 'content', '内容']) || '')) }
            : { t: '', v: cleanPt(String(p == null ? '' : p)) })
            .filter(p => p.v);
          if (norm.length) out.points = norm;
        }
      }
      return out;
    }).filter(q=>q.meta?.reviewStatus!=='withdrawn');
    if (stableBankId && !qList.length) throw new Error('修订包没有可用题目');

    // ---------- 计数 ----------
    chapters.forEach(ch => {
      delete ch._secById;
      delete ch._secByTitle;
      ch.sections.forEach(s => delete s._key);
    });
    recountBankSections(chapters, qList);
    if (!chapters.length) chapters.push({ id: 'ch_all', title: '全部题目', questionCount: qList.length, sections: [] });

    // ---------- 英语库自动识别 ----------
    const transCount = qList.filter(q => q.translation || q.vocabList).length;
    const explicitEn = pick(raw, ['isEnglish', 'english', 'isEnglishBank']);
    const isEnglish = explicitEn !== undefined ? !!explicitEn : (qList.length > 0 && transCount / qList.length > 0.25);

    const rawDesc = String(pick(raw, ['description', '简介', '说明', 'desc']) || '');
    const safeDesc = /<[a-z][\s\S]*>/i.test(rawDesc) ? sanitizeBankHtml(rawDesc) : rawDesc;
    return {
      id: bankId, name: bankName,
      ...(stableBankId ? {stableBankId,revision,baseRevision:sourceText(raw.baseRevision)} : {}),
      ...(Object.keys(questionMeta).length ? {questionMeta,withdrawn} : {}),
      description: safeDesc,
      shortName: pick(raw, ['shortName', '简称']) ? String(pick(raw, ['shortName', '简称'])) : undefined,
      isEnglish,
      chapters, questions: qList
    };
  }

  // ================= 图片内联 / 无损二进制分离 =================
  async function inlineImages(bank, zipFiles) {
    if (!zipFiles || !zipFiles.size) return bank;
    // 索引：完整路径 + 纯文件名（大小写不敏感）
    const byPath = new Map();
    const byName = new Map();
    for (const [name, ent] of zipFiles) {
      if (/^__MACOSX\//i.test(name) || /(^|\/)\._/.test(name)) continue; // macOS 打包垃圾
      const ext = (name.split('.').pop() || '').toLowerCase();
      if (!IMAGE_EXT_MIME[ext]) continue;
      const normName = name.toLowerCase();
      const rec = { ent, ext, normName };
      byPath.set(normName, rec);
      byName.set(normName.split('/').pop(), rec);
    }
    if (!byPath.size) return bank;

    // 当 IndexedDB 可用且传入的是真实二进制 ZIP 条目时，采用 100% 无损二进制分离存储，极大降低 JS 内存
    const useBlobStore = ShellUserStore.isAvailable() && bank && bank.id
      && ![...zipFiles.values()].some(v => typeof v === 'string');

    const dataUrlCache = new Map();
    const extractedMap = new Map(); // imgKey -> { key, bankId, mime, bytes }

    function normImgLookupKey(src) {
      let s = String(src || '').trim().replace(/\\/g, '/');
      try { s = decodeURIComponent(s); } catch (_) {}
      return s.replace(/\\/g, '/').replace(/^[\.\/]+/, '').toLowerCase();
    }

    async function extractImageEntry(src) {
      const key = normImgLookupKey(src);
      const rec = byPath.get(key) || byName.get(key.split('/').pop());
      if (!rec) return null;
      if (useBlobStore) {
        const imgKey = String(bank.id) + '::' + rec.normName;
        if (!extractedMap.has(imgKey)) {
          let bytes = rec.ent.raw;
          if (rec.ent.method === 8) bytes = await inflate(rec.ent.raw, rec.ent.uncompSize, rec.ent.crc);
          if (bank.stableBankId && rec.ent.crc && crc32(bytes)!==rec.ent.crc) throw new Error('题图校验失败');
          if (rec.ent.crc && crc32(bytes) !== rec.ent.crc) console.warn('[shell] 图片 CRC 不匹配:', src);
          extractedMap.set(imgKey, {
            key: imgKey,
            bankId: String(bank.id),
            mime: IMAGE_EXT_MIME[rec.ext] || 'image/png',
            bytes
          });
        }
        return { mode: 'blob', imgKey };
      }
      if (dataUrlCache.has(key)) return { mode: 'data', url: dataUrlCache.get(key) };
      let bytes = rec.ent.raw;
      if (rec.ent.method === 8) bytes = await inflate(rec.ent.raw, rec.ent.uncompSize, rec.ent.crc);
      if (rec.ent.crc && crc32(bytes) !== rec.ent.crc) console.warn('[shell] 图片 CRC 不匹配:', src);
      const url = 'data:' + IMAGE_EXT_MIME[rec.ext] + ';base64,' + bytesToBase64(bytes);
      dataUrlCache.set(key, url);
      return { mode: 'data', url };
    }

    async function replaceImagesInHtml(html) {
      if (!html || typeof html !== 'string' || !/<img\b[^>]*\ssrc\s*=/i.test(html)) return html;
      const matches = html.match(IMG_TAG_RE) || [];
      for (const tag of matches) {
        const m = tag.match(IMG_SRC_PARTS_RE);
        if (!m) continue;
        const srcVal = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : '');
        if (/^(data:|https?:|blob:)/i.test(srcVal.trim())) continue;
        const resolved = await extractImageEntry(srcVal);
        if (resolved && resolved.mode === 'blob') {
          const cleanTag = tag.replace(/\s+data-qzimg\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
          const fixedTag = cleanTag.replace(
            IMG_SRC_PARTS_RE,
            (_, p1, dq) => {
              const qch = dq !== undefined ? '"' : "'";
              return p1 + qch + ShellImageStore.PLACEHOLDER_GIF + qch + ' data-qzimg="' + escapeHtml(resolved.imgKey) + '"';
            }
          );
          html = html.replace(tag, () => fixedTag);
        } else if (resolved && resolved.url) {
          const fixedTag = tag.replace(IMG_SRC_PARTS_RE, (_, p1, dq) => {
            const qch = dq !== undefined ? '"' : "'";
            return p1 + qch + resolved.url + qch;
          });
          html = html.replace(tag, () => fixedTag);
        } else {
          const missingName = String(srcVal).replace(/\\/g, '/').split('/').pop();
          html = html.replace(tag, () => '<span class="img-missing">【图片缺失: ' + escapeHtml(missingName) + '】</span>');
        }
      }
      return html;
    }

    // 定向扫描试题字段，避免对成千上万个对象层级进行全树递归
    if (Array.isArray(bank.questions)) {
      for (let i = 0; i < bank.questions.length; i++) {
        const q = bank.questions[i];
        if (!q) continue;
        if (q.question) q.question = await replaceImagesInHtml(q.question);
        if (q.analysis) q.analysis = await replaceImagesInHtml(q.analysis);
        if (Array.isArray(q.options)) {
          for (let j = 0; j < q.options.length; j++) {
            if (q.options[j] && q.options[j].text) {
              q.options[j].text = await replaceImagesInHtml(q.options[j].text);
            }
          }
        }
      }
    }
    if (bank.description) bank.description = await replaceImagesInHtml(bank.description);
    if (useBlobStore && extractedMap.size > 0) {
      bank._extractedImages = Array.from(extractedMap.values());
    }
    return bank;
  }

  // 高性能纯 Uint8Array 直接查表转 Base64（零中间字符串垃圾，内存极度友好）
  function bytesToBase64(u8) {
    const b64chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let res = '';
    const len = u8.length;
    let i = 0;
    for (; i + 2 < len; i += 3) {
      const n = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
      res += b64chars[(n >>> 18) & 63] + b64chars[(n >>> 12) & 63] + b64chars[(n >>> 6) & 63] + b64chars[n & 63];
    }
    if (i < len) {
      if (len - i === 1) {
        const n = u8[i] << 16;
        res += b64chars[(n >>> 18) & 63] + b64chars[(n >>> 12) & 63] + '==';
      } else {
        const n = (u8[i] << 16) | (u8[i + 1] << 8);
        res += b64chars[(n >>> 18) & 63] + b64chars[(n >>> 12) & 63] + b64chars[(n >>> 6) & 63] + '=';
      }
    }
    return res;
  }

// [分片→shell_importer.js] .bank 题库包格式 v2/v3/v4（多租户派生密钥、AES-128-CBC、HMAC）解包｜只改分片；改完 npm run build:parts
  // ================= 题库包格式 (v2/v3/v4 多租户加密格式) =================
  const BANK_MAGIC = [0x51, 0x5A, 0x42, 0x4B]; // "QZBK"
  const CURRENT_BANK_VERSION = 4;
  const BANK_KEY_V2 = [
    0x73, 0x77, 0x21, 0x62, 0x61, 0x6E, 0x6B, 0x5F, 0x76, 0x32, 0x5F, 0x71, 0x75, 0x69, 0x7A, 0x73,
    0x68, 0x65, 0x6C, 0x6C, 0x5F, 0x32, 0x30, 0x32, 0x36, 0x5F, 0x73, 0x65, 0x63, 0x75, 0x72, 0x65
  ]; // "sw!bank_v2_quizshell_2026_secure"
  const BANK_KEY_V3 = [
    0x51, 0x7A, 0x62, 0x6B, 0x5F, 0x73, 0x65, 0x63, 0x75, 0x72, 0x65, 0x5F, 0x32, 0x30, 0x32, 0x36
  ]; // "Qzbk_secure_2026"

  function isQzbk(bytes) {
    if (!bytes || bytes.length < 8) return false;
    return bytes[0] === BANK_MAGIC[0] && bytes[1] === BANK_MAGIC[1] &&
           bytes[2] === BANK_MAGIC[2] && bytes[3] === BANK_MAGIC[3];
  }

  // 预计算 GF(2^8) 乘法查找表，彻底杜绝单 block 上千次内部循环
  function makeMulTable(b) {
    const t = new Uint8Array(256);
    for (let a = 0; a < 256; a++) {
      let p = 0, aa = a, bb = b;
      for (let c = 0; c < 8; c++) {
        if (bb & 1) p ^= aa;
        const hi = aa & 0x80;
        aa = (aa << 1) & 0xFF;
        if (hi) aa ^= 0x1B;
        bb >>= 1;
      }
      t[a] = p;
    }
    return t;
  }
  const m0e = makeMulTable(0x0e);
  const m0b = makeMulTable(0x0b);
  const m0d = makeMulTable(0x0d);
  const m09 = makeMulTable(0x09);

  const Sbox = new Uint8Array([
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16
  ]);
  const InvSbox = new Uint8Array(256);
  for (let i = 0; i < 256; i++) InvSbox[Sbox[i]] = i;

  // 纯 JS / WebCrypto 双模混合 AES-128-CBC 引擎（硬件加速优先，纯 JS 查表异步兜底，绝不卡死主线程）
  async function aes128CbcDecrypt(ciphertext, keyBytes, ivBytes, onProgress) {
    // 优先级 1：Web Crypto API 硬件加速原生解密（15ms 秒级解包）
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.importKey === 'function') {
      try {
        const key = await crypto.subtle.importKey(
          'raw',
          new Uint8Array(keyBytes),
          { name: 'AES-CBC' },
          false,
          ['decrypt']
        );
        const decBuf = await crypto.subtle.decrypt(
          { name: 'AES-CBC', iv: new Uint8Array(ivBytes) },
          key,
          ciphertext
        );
        return new Uint8Array(decBuf);
      } catch (e) {
        if (e && e.name === 'OperationError') {
          throw new Error('AES 解密校验失败：题库密钥不匹配或文件已损坏');
        }
        console.warn('[shell] Web Crypto 硬件解密不可用，平滑回落至高性能纯 JS 异步查表引擎:', e);
      }
    }

    // 优先级 2：纯 JS 高性能查表 + 异步分块让出事件循环（杜绝 ANR 和主线程冻结）
    const w = new Uint32Array(44);
    for (let i = 0; i < 4; i++) {
      w[i] = (keyBytes[4*i] << 24) | (keyBytes[4*i+1] << 16) | (keyBytes[4*i+2] << 8) | keyBytes[4*i+3];
    }
    const Rcon = [0x01000000, 0x02000000, 0x04000000, 0x08000000, 0x10000000, 0x20000000, 0x40000000, 0x80000000, 0x1b000000, 0x36000000];
    for (let i = 4; i < 44; i++) {
      let temp = w[i - 1];
      if (i % 4 === 0) {
        temp = ((temp << 8) | (temp >>> 24)) >>> 0;
        temp = (Sbox[(temp >>> 24) & 0xFF] << 24) |
               (Sbox[(temp >>> 16) & 0xFF] << 16) |
               (Sbox[(temp >>> 8) & 0xFF] << 8) |
               Sbox[temp & 0xFF];
        temp ^= Rcon[(i / 4) - 1];
      }
      w[i] = (w[i - 4] ^ temp) >>> 0;
    }

    function invCipherFast(s) {
      for (let c = 0; c < 4; c++) {
        const k = w[40 + c];
        s[c*4] ^= (k >>> 24) & 0xFF;
        s[c*4+1] ^= (k >>> 16) & 0xFF;
        s[c*4+2] ^= (k >>> 8) & 0xFF;
        s[c*4+3] ^= k & 0xFF;
      }
      for (let round = 9; round >= 1; round--) {
        const t1 = s[13], t2 = s[10], t3 = s[7];
        s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t1;
        s[10] = s[2]; s[2] = t2;
        const t6 = s[14]; s[14] = s[6]; s[6] = t6;
        s[7] = s[11]; s[11] = s[15]; s[15] = s[3]; s[3] = t3;
        for (let i = 0; i < 16; i++) s[i] = InvSbox[s[i]];
        for (let c = 0; c < 4; c++) {
          const k = w[round*4 + c];
          s[c*4] ^= (k >>> 24) & 0xFF;
          s[c*4+1] ^= (k >>> 16) & 0xFF;
          s[c*4+2] ^= (k >>> 8) & 0xFF;
          s[c*4+3] ^= k & 0xFF;
        }
        for (let c = 0; c < 4; c++) {
          const i0 = c * 4, i1 = i0 + 1, i2 = i0 + 2, i3 = i0 + 3;
          const s0 = s[i0], s1 = s[i1], s2 = s[i2], s3 = s[i3];
          s[i0] = m0e[s0] ^ m0b[s1] ^ m0d[s2] ^ m09[s3];
          s[i1] = m09[s0] ^ m0e[s1] ^ m0b[s2] ^ m0d[s3];
          s[i2] = m0d[s0] ^ m09[s1] ^ m0e[s2] ^ m0b[s3];
          s[i3] = m0b[s0] ^ m0d[s1] ^ m09[s2] ^ m0e[s3];
        }
      }
      const t1 = s[13], t2 = s[10], t3 = s[7];
      s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t1;
      s[10] = s[2]; s[2] = t2;
      const t6 = s[14]; s[14] = s[6]; s[6] = t6;
      s[7] = s[11]; s[11] = s[15]; s[15] = s[3]; s[3] = t3;
      for (let i = 0; i < 16; i++) s[i] = InvSbox[s[i]];
      for (let c = 0; c < 4; c++) {
        const k = w[c];
        s[c*4] ^= (k >>> 24) & 0xFF;
        s[c*4+1] ^= (k >>> 16) & 0xFF;
        s[c*4+2] ^= (k >>> 8) & 0xFF;
        s[c*4+3] ^= k & 0xFF;
      }
    }

    const plaintext = new Uint8Array(ciphertext.length);
    let prev0 = ivBytes[0], prev1 = ivBytes[1], prev2 = ivBytes[2], prev3 = ivBytes[3];
    let prev4 = ivBytes[4], prev5 = ivBytes[5], prev6 = ivBytes[6], prev7 = ivBytes[7];
    let prev8 = ivBytes[8], prev9 = ivBytes[9], prev10 = ivBytes[10], prev11 = ivBytes[11];
    let prev12 = ivBytes[12], prev13 = ivBytes[13], prev14 = ivBytes[14], prev15 = ivBytes[15];

    const block = new Uint8Array(16);
    const totalBlocks = ciphertext.length / 16;
    const CHUNK_BLOCKS = 8192; // 每次解密 128KB 异步让出微任务/事件循环
    let blockCount = 0;

    for (let offset = 0; offset < ciphertext.length; offset += 16) {
      for (let i = 0; i < 16; i++) block[i] = ciphertext[offset + i];
      invCipherFast(block);
      plaintext[offset] = block[0] ^ prev0;
      plaintext[offset + 1] = block[1] ^ prev1;
      plaintext[offset + 2] = block[2] ^ prev2;
      plaintext[offset + 3] = block[3] ^ prev3;
      plaintext[offset + 4] = block[4] ^ prev4;
      plaintext[offset + 5] = block[5] ^ prev5;
      plaintext[offset + 6] = block[6] ^ prev6;
      plaintext[offset + 7] = block[7] ^ prev7;
      plaintext[offset + 8] = block[8] ^ prev8;
      plaintext[offset + 9] = block[9] ^ prev9;
      plaintext[offset + 10] = block[10] ^ prev10;
      plaintext[offset + 11] = block[11] ^ prev11;
      plaintext[offset + 12] = block[12] ^ prev12;
      plaintext[offset + 13] = block[13] ^ prev13;
      plaintext[offset + 14] = block[14] ^ prev14;
      plaintext[offset + 15] = block[15] ^ prev15;

      prev0 = ciphertext[offset];
      prev1 = ciphertext[offset + 1];
      prev2 = ciphertext[offset + 2];
      prev3 = ciphertext[offset + 3];
      prev4 = ciphertext[offset + 4];
      prev5 = ciphertext[offset + 5];
      prev6 = ciphertext[offset + 6];
      prev7 = ciphertext[offset + 7];
      prev8 = ciphertext[offset + 8];
      prev9 = ciphertext[offset + 9];
      prev10 = ciphertext[offset + 10];
      prev11 = ciphertext[offset + 11];
      prev12 = ciphertext[offset + 12];
      prev13 = ciphertext[offset + 13];
      prev14 = ciphertext[offset + 14];
      prev15 = ciphertext[offset + 15];

      blockCount++;
      if (blockCount % CHUNK_BLOCKS === 0) {
        if (onProgress) {
          const pct = Math.min(50, Math.round(blockCount / totalBlocks * 50));
          onProgress(pct, '正在解密题库 (' + Math.round(blockCount / totalBlocks * 100) + '%)…');
        }
        await new Promise(r => setTimeout(r, 0)); // 让出 UI 渲染管线，绝不卡死
      }
    }

    if (!plaintext.length) throw new Error('AES 解密失败：密文为空');
    const pad = plaintext[plaintext.length - 1];
    if (pad < 1 || pad > 16 || pad > plaintext.length) {
      throw new Error('AES 解密校验失败（密钥不匹配或题库文件已损坏）');
    }
    for (let pi = 1; pi <= pad; pi++) {
      if (plaintext[plaintext.length - pi] !== pad) {
        throw new Error('AES 解密校验失败（PKCS7 填充异常，密钥不匹配或文件损坏）');
      }
    }
    return plaintext.subarray(0, plaintext.length - pad);
  }

  const SHA256_K = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ];

  function sha256RawBytes(msgU8) {
    const len = msgU8.length;
    const paddedLen = Math.ceil((len + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(msgU8, 0);
    buf[len] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(paddedLen - 8, Math.floor(len / 0x20000000), false);
    dv.setUint32(paddedLen - 4, (len << 3) >>> 0, false);

    const h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const w = new Int32Array(64);
    for (let off = 0; off < paddedLen; off += 64) {
      for (let t = 0; t < 16; t++) w[t] = dv.getInt32(off + t * 4, false);
      for (let t = 16; t < 64; t++) {
        const w15 = w[t - 15], w2 = w[t - 2];
        const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
        const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (let t = 0; t < 64; t++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (hh + S1 + ch + SHA256_K[t] + w[t]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + temp1) | 0;
        d = c; c = b; b = a; a = (temp1 + temp2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    const out = new Uint8Array(32);
    const outDv = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) outDv.setUint32(i * 4, h[i] >>> 0, false);
    return out;
  }

  function hmacSha256RawBytes(keyU8, msgU8) {
    let k = keyU8;
    if (k.length > 64) k = sha256RawBytes(k);
    const inner = new Uint8Array(64 + msgU8.length);
    const outer = new Uint8Array(64 + 32);
    for (let i = 0; i < 64; i++) {
      const kb = i < k.length ? k[i] : 0;
      inner[i] = kb ^ 0x36;
      outer[i] = kb ^ 0x5c;
    }
    inner.set(msgU8, 64);
    const ih = sha256RawBytes(inner);
    outer.set(ih, 64);
    return sha256RawBytes(outer);
  }

  function bytesToLowerHex(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i++) s += (u8[i] & 0xFF).toString(16).padStart(2, '0');
    return s;
  }

  function constTimeEqualBytes(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= (a[i] ^ b[i]);
    return diff === 0;
  }

  function parseQzbkV4Header(bytes) {
    if (!bytes || bytes.length < 42 || !isQzbk(bytes) || bytes[4] !== 4) {
      throw new Error('无效的 QZBK v4 题库包');
    }
    if (bytes[7] !== 0x5A) throw new Error('QZBK v4 头部校验位异常');
    const tenantLen = bytes[6];
    if (tenantLen < 1 || tenantLen > 64 || bytes.length < 40 + tenantLen) {
      throw new Error('QZBK v4 租户标识长度异常');
    }
    const tenantId = new TextDecoder('utf-8').decode(bytes.subarray(8, 8 + tenantLen));
    const iv = bytes.subarray(8 + tenantLen, 24 + tenantLen);
    const tag = bytes.subarray(24 + tenantLen, 40 + tenantLen);
    const ciphertext = bytes.subarray(40 + tenantLen);
    return { tenantId, tenantLen, iv, tag, ciphertext };
  }

  async function resolveQzbkV4KeyBytes(bytes, opts) {
    const h4 = parseQzbkV4Header(bytes);
    let keyArr = (opts && opts.v4KeyBytes) ? opts.v4KeyBytes : null;
    if (!keyArr && typeof window !== 'undefined' && window.ShellActivation && typeof window.ShellActivation.deriveBankKeyV4 === 'function') {
      keyArr = await Promise.resolve(window.ShellActivation.deriveBankKeyV4(h4.tenantId));
    }
    const keyU8 = keyArr instanceof Uint8Array ? keyArr : (Array.isArray(keyArr) ? new Uint8Array(keyArr) : null);
    if (!keyU8 || keyU8.length !== 16) {
      throw new Error('该题库属于【' + h4.tenantId + '】专属加密包，当前客户端授权不匹配，无法导入');
    }
    return { header: h4, keyU8 };
  }

  async function unpackQzbk(bytes, onProgress, v4KeyBytes) {
    if (bytes.length < 8) throw new Error('无效的题库包（头部过短）');
    const ver = bytes[4];
    if (ver > CURRENT_BANK_VERSION) {
      throw new Error('该题库包采用更高版本的题库格式(v' + ver + ')制作，当前应用版本较低无法解析，请先升级刷题壳后再导入');
    }
    // QZBK v4: 多租户隔离 AES-128-CBC + HMAC-SHA256 KeyCheckTag
    if (ver === 4) {
      const resolved = await resolveQzbkV4KeyBytes(bytes, { v4KeyBytes });
      const h4 = resolved.header;
      const keyU8 = resolved.keyU8;
      if (h4.ciphertext.length === 0 || h4.ciphertext.length % 16 !== 0) {
        throw new Error('QZBK v4 密文块对齐异常');
      }
      const expectedTag = hmacSha256RawBytes(
        keyU8,
        new TextEncoder().encode('QZBK4|' + h4.tenantId + '|' + bytesToLowerHex(h4.iv))
      ).subarray(0, 16);
      if (!constTimeEqualBytes(expectedTag, h4.tag)) {
        throw new Error('该题库属于【' + h4.tenantId + '】专属加密包，当前客户端授权不匹配，无法导入');
      }
      return await aes128CbcDecrypt(h4.ciphertext, keyU8, h4.iv, onProgress);
    }
    // QZBK v3: 工业级 AES-128-CBC 强加密格式（8B 头部 + 16B 随机 IV + AES 密文）
    if (ver === 3) {
      if (bytes.length < 24) throw new Error('QZBK v3 题库数据异常（缺少 IV 向量）');
      const iv = bytes.subarray(8, 24);
      const ciphertext = bytes.subarray(24);
      if (ciphertext.length % 16 !== 0) throw new Error('QZBK v3 密文块对齐异常');
      return await aes128CbcDecrypt(ciphertext, BANK_KEY_V3, iv, onProgress);
    }
    // QZBK v2: 专有掩码流解密
    const payload = bytes.subarray(8);
    const plain = new Uint8Array(payload.length);
    for (let i = 0; i < payload.length; i++) {
      plain[i] = payload[i] ^ BANK_KEY_V2[i % 32] ^ ((i * 7) & 0xFF);
    }
    return plain;
  }

// [分片→shell_importer.js] Web Worker 大包解析管线（自包含源码，VMP 混淆免疫）｜只改分片；改完 npm run build:parts
  // ================= Web Worker 大包解析管线（自包含源码，VMP 混淆免疫） =================
  // 注意：不可用 fn.toString()，否则 tools/vmp_shield.js 控制流平坦化与 RC4 字符串混淆会注入外层闭包变量引用导致 Worker 内 ReferenceError
  const IMPORT_WORKER_LINES = [
    '"use strict";',
    'var BANK_MAGIC = [0x51, 0x5A, 0x42, 0x4B];',
    'var CURRENT_BANK_VERSION = 4;',
    'var BANK_KEY_V2 = [0x73,0x77,0x21,0x62,0x61,0x6e,0x6b,0x5f,0x76,0x32,0x5f,0x71,0x75,0x69,0x7a,0x73,0x68,0x65,0x6c,0x6c,0x5f,0x32,0x30,0x32,0x36,0x5f,0x73,0x65,0x63,0x75,0x72,0x65];',
    'var BANK_KEY_V3 = [0x51,0x7a,0x62,0x6b,0x5f,0x73,0x65,0x63,0x75,0x72,0x65,0x5f,0x32,0x30,0x32,0x36];',
    'var IMAGE_EXT_MIME = { png:"image/png", jpg:"image/jpeg", jpeg:"image/jpeg", gif:"image/gif", webp:"image/webp", bmp:"image/bmp", svg:"image/svg+xml" };',
    'function makeMulTable(b) {',
    '  var t = new Uint8Array(256);',
    '  for (var a = 0; a < 256; a++) {',
    '    var p = 0, aa = a, bb = b;',
    '    for (var c = 0; c < 8; c++) {',
    '      if (bb & 1) p ^= aa;',
    '      var hi = aa & 0x80;',
    '      aa = (aa << 1) & 0xFF;',
    '      if (hi) aa ^= 0x1B;',
    '      bb >>= 1;',
    '    }',
    '    t[a] = p;',
    '  }',
    '  return t;',
    '}',
    'var m0e = makeMulTable(0x0e), m0b = makeMulTable(0x0b), m0d = makeMulTable(0x0d), m09 = makeMulTable(0x09);',
    'var Sbox = new Uint8Array([0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16]);',
    'var InvSbox = new Uint8Array(256);',
    'for (var _si = 0; _si < 256; _si++) InvSbox[Sbox[_si]] = _si;',
    'var CRC_TABLE = new Uint32Array(256);',
    'for (var _ci = 0; _ci < 256; _ci++) { var _c = _ci; for (var _ck = 0; _ck < 8; _ck++) _c = (_c & 1) ? (0xEDB88320 ^ (_c >>> 1)) : (_c >>> 1); CRC_TABLE[_ci] = _c >>> 0; }',
    'function crc32(u8) {',
    '  var crc = 0xFFFFFFFF;',
    '  for (var i = 0; i < u8.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ u8[i]) & 0xFF];',
    '  return (crc ^ 0xFFFFFFFF) >>> 0;',
    '}',
    'function isQzbk(bytes) {',
    '  return !!(bytes && bytes.length >= 8 && bytes[0] === BANK_MAGIC[0] && bytes[1] === BANK_MAGIC[1] && bytes[2] === BANK_MAGIC[2] && bytes[3] === BANK_MAGIC[3]);',
    '}',
    'async function aes128CbcDecrypt(ciphertext, keyBytes, ivBytes, report) {',
    '  var sub = (typeof crypto !== "undefined" && crypto && crypto.subtle) ? crypto.subtle : null;',
    '  if (sub && typeof sub.importKey === "function" && typeof sub.decrypt === "function") {',
    '    try {',
    '      var key = await sub.importKey("raw", new Uint8Array(keyBytes), { name: "AES-CBC" }, false, ["decrypt"]);',
    '      var decBuf = await sub.decrypt({ name: "AES-CBC", iv: new Uint8Array(ivBytes) }, key, ciphertext);',
    '      return new Uint8Array(decBuf);',
    '    } catch (e) { if (e && e.name === "OperationError") throw makeFatal("AES 解密校验失败：密钥不匹配或题库文件已损坏"); }',
    '  }',
    '  var w = new Uint32Array(44);',
    '  for (var i = 0; i < 4; i++) w[i] = (keyBytes[4*i] << 24) | (keyBytes[4*i+1] << 16) | (keyBytes[4*i+2] << 8) | keyBytes[4*i+3];',
    '  var Rcon = [0x01000000,0x02000000,0x04000000,0x08000000,0x10000000,0x20000000,0x40000000,0x80000000,0x1b000000,0x36000000];',
    '  for (var r = 4; r < 44; r++) {',
    '    var temp = w[r - 1];',
    '    if (r % 4 === 0) {',
    '      temp = ((temp << 8) | (temp >>> 24)) >>> 0;',
    '      temp = (Sbox[(temp >>> 24) & 0xFF] << 24) | (Sbox[(temp >>> 16) & 0xFF] << 16) | (Sbox[(temp >>> 8) & 0xFF] << 8) | Sbox[temp & 0xFF];',
    '      temp ^= Rcon[(r / 4) - 1];',
    '    }',
    '    w[r] = (w[r - 4] ^ temp) >>> 0;',
    '  }',
    '  function invCipherFast(s) {',
    '    for (var c = 0; c < 4; c++) { var k = w[40 + c]; s[c*4] ^= (k>>>24)&0xFF; s[c*4+1] ^= (k>>>16)&0xFF; s[c*4+2] ^= (k>>>8)&0xFF; s[c*4+3] ^= k&0xFF; }',
    '    for (var round = 9; round >= 1; round--) {',
    '      var t1 = s[13], t2 = s[10], t3 = s[7];',
    '      s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t1;',
    '      s[10] = s[2]; s[2] = t2;',
    '      var t6 = s[14]; s[14] = s[6]; s[6] = t6;',
    '      s[7] = s[11]; s[11] = s[15]; s[15] = s[3]; s[3] = t3;',
    '      for (var ii = 0; ii < 16; ii++) s[ii] = InvSbox[s[ii]];',
    '      for (var c2 = 0; c2 < 4; c2++) { var k2 = w[round*4 + c2]; s[c2*4] ^= (k2>>>24)&0xFF; s[c2*4+1] ^= (k2>>>16)&0xFF; s[c2*4+2] ^= (k2>>>8)&0xFF; s[c2*4+3] ^= k2&0xFF; }',
    '      for (var c3 = 0; c3 < 4; c3++) { var i0=c3*4, i1=i0+1, i2=i0+2, i3=i0+3; var s0=s[i0], s1=s[i1], s2=s[i2], s3=s[i3]; s[i0]=m0e[s0]^m0b[s1]^m0d[s2]^m09[s3]; s[i1]=m09[s0]^m0e[s1]^m0b[s2]^m0d[s3]; s[i2]=m0d[s0]^m09[s1]^m0e[s2]^m0b[s3]; s[i3]=m0b[s0]^m0d[s1]^m09[s2]^m0e[s3]; }',
    '    }',
    '    var f1=s[13], f2=s[10], f3=s[7]; s[13]=s[9]; s[9]=s[5]; s[5]=s[1]; s[1]=f1; s[10]=s[2]; s[2]=f2; var f6=s[14]; s[14]=s[6]; s[6]=f6; s[7]=s[11]; s[11]=s[15]; s[15]=s[3]; s[3]=f3;',
    '    for (var ij = 0; ij < 16; ij++) s[ij] = InvSbox[s[ij]];',
    '    for (var c4 = 0; c4 < 4; c4++) { var k4 = w[c4]; s[c4*4] ^= (k4>>>24)&0xFF; s[c4*4+1] ^= (k4>>>16)&0xFF; s[c4*4+2] ^= (k4>>>8)&0xFF; s[c4*4+3] ^= k4&0xFF; }',
    '  }',
    '  var plaintext = new Uint8Array(ciphertext.length);',
    '  var prev0=ivBytes[0],prev1=ivBytes[1],prev2=ivBytes[2],prev3=ivBytes[3],prev4=ivBytes[4],prev5=ivBytes[5],prev6=ivBytes[6],prev7=ivBytes[7],prev8=ivBytes[8],prev9=ivBytes[9],prev10=ivBytes[10],prev11=ivBytes[11],prev12=ivBytes[12],prev13=ivBytes[13],prev14=ivBytes[14],prev15=ivBytes[15];',
    '  var block = new Uint8Array(16), totalBlocks = Math.max(1, ciphertext.length / 16), blockCount = 0;',
    '  for (var offset = 0; offset < ciphertext.length; offset += 16) {',
    '    for (var bi = 0; bi < 16; bi++) block[bi] = ciphertext[offset + bi];',
    '    invCipherFast(block);',
    '    plaintext[offset]=block[0]^prev0; plaintext[offset+1]=block[1]^prev1; plaintext[offset+2]=block[2]^prev2; plaintext[offset+3]=block[3]^prev3;',
    '    plaintext[offset+4]=block[4]^prev4; plaintext[offset+5]=block[5]^prev5; plaintext[offset+6]=block[6]^prev6; plaintext[offset+7]=block[7]^prev7;',
    '    plaintext[offset+8]=block[8]^prev8; plaintext[offset+9]=block[9]^prev9; plaintext[offset+10]=block[10]^prev10; plaintext[offset+11]=block[11]^prev11;',
    '    plaintext[offset+12]=block[12]^prev12; plaintext[offset+13]=block[13]^prev13; plaintext[offset+14]=block[14]^prev14; plaintext[offset+15]=block[15]^prev15;',
    '    prev0=ciphertext[offset]; prev1=ciphertext[offset+1]; prev2=ciphertext[offset+2]; prev3=ciphertext[offset+3];',
    '    prev4=ciphertext[offset+4]; prev5=ciphertext[offset+5]; prev6=ciphertext[offset+6]; prev7=ciphertext[offset+7];',
    '    prev8=ciphertext[offset+8]; prev9=ciphertext[offset+9]; prev10=ciphertext[offset+10]; prev11=ciphertext[offset+11];',
    '    prev12=ciphertext[offset+12]; prev13=ciphertext[offset+13]; prev14=ciphertext[offset+14]; prev15=ciphertext[offset+15];',
    '    blockCount++;',
    '    if (blockCount % 16384 === 0 && report) {',
    '      var pct = Math.min(50, Math.round(blockCount / totalBlocks * 50));',
    '      report(pct, "正在后台解密题库 (" + Math.round(blockCount / totalBlocks * 100) + "%)…", false);',
    '    }',
    '  }',
    '  if (!plaintext.length) throw makeFatal("AES 解密失败：密文为空");',
    '  var pad = plaintext[plaintext.length - 1];',
    '  if (pad < 1 || pad > 16 || pad > plaintext.length) throw makeFatal("AES 解密校验失败（密钥不匹配或文件损坏）");',
    '  for (var pi = 1; pi <= pad; pi++) { if (plaintext[plaintext.length - pi] !== pad) throw makeFatal("AES 解密校验失败（PKCS7 填充异常）"); }',
    '  return plaintext.subarray(0, plaintext.length - pad);',
    '}',
    'function makeFatal(msg) { var e = new Error(msg); e._fatal = true; return e; }',
    'var SHA256_K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];',
    'function sha256RawBytes(msgU8) {',
    '  var len = msgU8.length, paddedLen = Math.ceil((len + 9) / 64) * 64, buf = new Uint8Array(paddedLen);',
    '  buf.set(msgU8, 0); buf[len] = 0x80;',
    '  var dv = new DataView(buf.buffer); dv.setUint32(paddedLen - 8, Math.floor(len / 0x20000000), false); dv.setUint32(paddedLen - 4, (len << 3) >>> 0, false);',
    '  var h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19], w = new Int32Array(64);',
    '  for (var off = 0; off < paddedLen; off += 64) {',
    '    for (var t = 0; t < 16; t++) w[t] = dv.getInt32(off + t * 4, false);',
    '    for (t = 16; t < 64; t++) { var w15 = w[t - 15], w2 = w[t - 2]; var s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3); var s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10); w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0; }',
    '    var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];',
    '    for (t = 0; t < 64; t++) { var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7)); var ch = (e & f) ^ (~e & g); var temp1 = (hh + S1 + ch + SHA256_K[t] + w[t]) | 0; var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10)); var maj = (a & b) ^ (a & c) ^ (b & c); var temp2 = (S0 + maj) | 0; hh = g; g = f; f = e; e = (d + temp1) | 0; d = c; c = b; b = a; a = (temp1 + temp2) | 0; }',
    '    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0; h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;',
    '  }',
    '  var out = new Uint8Array(32), outDv = new DataView(out.buffer); for (var i = 0; i < 8; i++) outDv.setUint32(i * 4, h[i] >>> 0, false); return out;',
    '}',
    'function hmacSha256RawBytes(keyU8, msgU8) {',
    '  var k = keyU8.length > 64 ? sha256RawBytes(keyU8) : keyU8, inner = new Uint8Array(64 + msgU8.length), outer = new Uint8Array(96);',
    '  for (var i = 0; i < 64; i++) { var kb = i < k.length ? k[i] : 0; inner[i] = kb ^ 0x36; outer[i] = kb ^ 0x5c; }',
    '  inner.set(msgU8, 64); outer.set(sha256RawBytes(inner), 64); return sha256RawBytes(outer);',
    '}',
    'function bytesToLowerHex(u8) { var s = ""; for (var i = 0; i < u8.length; i++) s += (u8[i] & 0xFF).toString(16).padStart(2, "0"); return s; }',
    'function constTimeEqualBytes(a, b) { if (!a || !b || a.length !== b.length) return false; var diff = 0; for (var i = 0; i < a.length; i++) diff |= (a[i] ^ b[i]); return diff === 0; }',
    'async function unpackQzbk(bytes, report, v4KeyBytes) {',
    '  if (bytes.length < 8) throw makeFatal("无效的题库包（头部过短）");',
    '  var ver = bytes[4];',
    '  if (ver > CURRENT_BANK_VERSION) throw makeFatal("该题库包采用更高版本的题库格式(v" + ver + ")制作，当前应用版本较低无法解析，请先升级刷题壳后再导入");',
    '  if (ver === 4) {',
    '    if (bytes.length < 42 || bytes[7] !== 0x5A) throw makeFatal("QZBK v4 题库头部格式异常");',
    '    var tLen = bytes[6];',
    '    if (tLen < 1 || tLen > 64 || bytes.length < 40 + tLen) throw makeFatal("QZBK v4 租户标识长度异常");',
    '    var tenantId = new TextDecoder("utf-8").decode(bytes.subarray(8, 8 + tLen));',
    '    var iv4 = bytes.subarray(8 + tLen, 24 + tLen), tag4 = bytes.subarray(24 + tLen, 40 + tLen), ct4 = bytes.subarray(40 + tLen);',
    '    var keyU8 = v4KeyBytes instanceof Uint8Array ? v4KeyBytes : (Array.isArray(v4KeyBytes) ? new Uint8Array(v4KeyBytes) : null);',
    '    if (!keyU8 || keyU8.length !== 16) throw makeFatal("该题库属于【" + tenantId + "】专属加密包，当前客户端授权不匹配，无法导入");',
    '    if (ct4.length === 0 || ct4.length % 16 !== 0) throw makeFatal("QZBK v4 密文块对齐异常");',
    '    var expTag = hmacSha256RawBytes(keyU8, new TextEncoder().encode("QZBK4|" + tenantId + "|" + bytesToLowerHex(iv4))).subarray(0, 16);',
    '    if (!constTimeEqualBytes(expTag, tag4)) throw makeFatal("该题库属于【" + tenantId + "】专属加密包，当前客户端授权不匹配，无法导入");',
    '    return await aes128CbcDecrypt(ct4, keyU8, iv4, report);',
    '  }',
    '  if (ver === 3) {',
    '    if (bytes.length < 24) throw makeFatal("QZBK v3 题库数据异常（缺少 IV 向量）");',
    '    var iv = bytes.subarray(8, 24), ciphertext = bytes.subarray(24);',
    '    if (ciphertext.length % 16 !== 0) throw makeFatal("QZBK v3 密文块对齐异常");',
    '    return await aes128CbcDecrypt(ciphertext, BANK_KEY_V3, iv, report);',
    '  }',
    '  var payload = bytes.subarray(8), plain = new Uint8Array(payload.length);',
    '  for (var i = 0; i < payload.length; i++) {',
    '    plain[i] = payload[i] ^ BANK_KEY_V2[i % 32] ^ ((i * 7) & 0xFF);',
    '    if (i > 0 && i % 2097152 === 0 && report) report(10 + Math.round((i / payload.length) * 40), "正在后台解码题库…", false);',
    '  }',
    '  return plain;',
    '}',
    'function decodeName(u8, off, len, flags) {',
    '  var slice = u8.subarray(off, off + len);',
    '  if (flags & 0x0800) return new TextDecoder("utf-8").decode(slice);',
    '  try { return new TextDecoder("utf-8", { fatal: true }).decode(slice); } catch (_) {',
    '    try { return new TextDecoder("gbk").decode(slice); } catch (e) { return new TextDecoder("utf-8").decode(slice); }',
    '  }',
    '}',
    'function readZip(u8) {',
    '  if (u8.length < 22) throw makeFatal("无效的 ZIP 压缩包（文件过短）");',
    '  var MAX_ZIP_ENTRY_BYTES = 128 * 1024 * 1024, MAX_ZIP_TOTAL_BYTES = 256 * 1024 * 1024, MAX_ZIP_ENTRIES = 50000;',
    '  var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);',
    '  var eocd = -1, scanStart = Math.max(0, u8.length - 66000);',
    '  for (var i = u8.length - 22; i >= scanStart; i--) {',
    '    if (dv.getUint32(i, true) === 0x06054b50 && i + 22 + dv.getUint16(i + 20, true) === u8.length) { eocd = i; break; }',
    '  }',
    '  if (eocd < 0) throw makeFatal("不是有效的 ZIP 文件（找不到目录结尾）");',
    '  var entryCount = dv.getUint16(eocd + 10, true), cdSize = dv.getUint32(eocd + 12, true), cdOffset = dv.getUint32(eocd + 16, true);',
    '  if (entryCount === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) throw makeFatal("暂不支持 ZIP64 扩展头压缩包，请使用标准 ZIP 重新打包");',
    '  if (entryCount > MAX_ZIP_ENTRIES) throw makeFatal("ZIP 条目数量超过安全上限");',
    '  if (cdOffset > u8.length || cdOffset + cdSize > eocd) throw makeFatal("ZIP 中央目录偏移越界，文件已损坏");',
    '  var files = new Map(), p = cdOffset, totalUncomp = 0;',
    '  for (var n = 0; n < entryCount; n++) {',
    '    if (p + 46 > u8.length) throw makeFatal("ZIP 中央目录记录截断，文件已损坏");',
    '    if (dv.getUint32(p, true) !== 0x02014b50) break;',
    '    var flags = dv.getUint16(p + 8, true);',
    '    if (flags & 0x0001) throw makeFatal("暂不支持加密 ZIP 压缩包，请去除密码后重新导入");',
    '    var method = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true);',
    '    var compSize = dv.getUint32(p + 20, true), uncompSize = dv.getUint32(p + 24, true);',
    '    var nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);',
    '    var localOff = dv.getUint32(p + 42, true);',
    '    if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF || localOff === 0xFFFFFFFF) throw makeFatal("暂不支持 ZIP64 扩展头压缩包，请使用标准 ZIP 重新打包");',
    '    if (uncompSize > MAX_ZIP_ENTRY_BYTES) throw makeFatal("ZIP 单文件声明体积超过 128MB 安全上限");',
    '    totalUncomp += uncompSize;',
    '    if (totalUncomp > MAX_ZIP_TOTAL_BYTES) throw makeFatal("ZIP 解压总大小超过 256MB 安全上限（防解压炸弹拦截）");',
    '    if (p + 46 + nameLen > u8.length) throw makeFatal("ZIP 文件名偏移越界");',
    '    var name = decodeName(u8, p + 46, nameLen, flags);',
    '    p += 46 + nameLen + extraLen + commentLen;',
    '    if (!name || name.endsWith("/")) continue;',
    '    if (method !== 0 && method !== 8) throw makeFatal("不支持的 ZIP 压缩算法 (method=" + method + ")，请使用标准 STORE/DEFLATE 压缩");',
    '    if (localOff + 30 > u8.length) throw makeFatal("ZIP 本地文件头越界：" + name);',
    '    if (dv.getUint32(localOff, true) !== 0x04034b50) continue;',
    '    var lNameLen = dv.getUint16(localOff + 26, true), lExtraLen = dv.getUint16(localOff + 28, true);',
    '    var dataStart = localOff + 30 + lNameLen + lExtraLen;',
    '    if (dataStart < localOff || dataStart + compSize > u8.length) throw makeFatal("ZIP 压缩数据体越界：" + name);',
    '    files.set(name.replace(/\\\\/g, "/"), { method: method, raw: u8.subarray(dataStart, dataStart + compSize), crc: crc, uncompSize: uncompSize });',
    '  }',
    '  return files;',
    '}',
    'async function inflate(raw, uncompSize, crc) {',
    '  if (typeof DecompressionStream === "undefined") throw new Error("WORKER_NO_DECOMPRESSION_STREAM");',
    '  var MAX_ZIP_ENTRY_BYTES = 128 * 1024 * 1024;',
    '  var format = "deflate-raw", payload = raw;',
    '  try { new DecompressionStream("deflate-raw"); } catch (e) {',
    '    format = "gzip";',
    '    var wrapped = new Uint8Array(raw.length + 18);',
    '    var head = [0x1f,0x8b,0x08,0x00,0,0,0,0,0x00,0xff];',
    '    for (var i = 0; i < 10; i++) wrapped[i] = head[i];',
    '    wrapped.set(raw, 10);',
    '    var dv = new DataView(wrapped.buffer);',
    '    dv.setUint32(10 + raw.length, (crc || 0) >>> 0, true);',
    '    dv.setUint32(14 + raw.length, (uncompSize || 0) >>> 0, true);',
    '    payload = wrapped;',
    '  }',
    '  var ds = new DecompressionStream(format);',
    '  var stream = new Blob([payload]).stream().pipeThrough(ds);',
    '  if (stream && typeof stream.getReader === "function") {',
    '    var reader = stream.getReader();',
    '    var chunks = [], total = 0;',
    '    while (true) {',
    '      var step = await reader.read();',
    '      if (step.done) break;',
    '      var val = step.value;',
    '      if (!val || !val.byteLength) continue;',
    '      total += val.byteLength;',
    '      if (total > MAX_ZIP_ENTRY_BYTES) {',
    '        try { await reader.cancel(); } catch (_) {}',
    '        throw makeFatal("ZIP 单文件解压体积超过 128MB 安全上限（防解压炸弹拦截）");',
    '      }',
    '      chunks.push(val);',
    '    }',
    '    var out = new Uint8Array(total), off = 0;',
    '    for (var ci = 0; ci < chunks.length; ci++) { out.set(chunks[ci], off); off += chunks[ci].byteLength; }',
    '    return out;',
    '  }',
    '  var buf = await new Response(stream).arrayBuffer();',
    '  if (buf.byteLength > MAX_ZIP_ENTRY_BYTES) throw makeFatal("ZIP 单文件解压体积超过 128MB 安全上限（防解压炸弹拦截）");',
    '  return new Uint8Array(buf);',
    '}',
    'function pickAny(obj, keys) { for (var i = 0; i < keys.length; i++) { var k = keys[i]; if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k]; } return undefined; }',
    'function normWorkerImgPath(src) {',
    '  var s = String(src || "").trim().replace(/\\\\/g, "/");',
    '  try { s = decodeURIComponent(s); } catch (_) {}',
    '  return s.replace(/\\\\/g, "/").replace(/^[.\\/]+/, "").toLowerCase();',
    '}',
    'function collectReferencedImages(parsedJson, byPath, byName) {',
    '  var imgRe = /<img\\b[^>]*?\\ssrc\\s*=\\s*(?:"[^"]*"|\'[^\']*\')[^>]*?>/gi;',
    '  var srcRe = /\\ssrc\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')/i;',
    '  var chosen = new Map();',
    '  function scanHtml(val) {',
    '    if (typeof val !== "string" || val.indexOf("<") === -1) return;',
    '    var matches = val.match(imgRe);',
    '    if (!matches) return;',
    '    for (var i = 0; i < matches.length; i++) {',
    '      var m = matches[i].match(srcRe);',
    '      var pickedSrc = m ? (m[1] !== undefined ? m[1] : m[2]) : "";',
    '      if (!pickedSrc) continue;',
    '      var rawSrc = String(pickedSrc).trim();',
    '      if (/^(?:data:|https?:|blob:)/i.test(rawSrc)) continue;',
    '      var key = normWorkerImgPath(rawSrc);',
    '      var rec = byPath.get(key) || byName.get(key.split("/").pop());',
    '      if (rec && !chosen.has(rec.normName)) chosen.set(rec.normName, rec);',
    '    }',
    '  }',
    '  scanHtml(pickAny(parsedJson, ["description", "简介", "说明", "desc"]));',
    '  var qList = pickAny(parsedJson, ["questions", "题目", "题库", "items", "list", "data"]);',
    '  if (Array.isArray(qList)) {',
    '    for (var qi = 0; qi < qList.length; qi++) {',
    '      var q = qList[qi];',
    '      if (!q || typeof q !== "object") continue;',
    '      scanHtml(pickAny(q, ["question", "questionHtml", "stem", "title", "题干", "题目", "content", "text"]));',
    '      scanHtml(pickAny(q, ["analysis", "解析", "答案解析", "详解", "解释", "explanation", "explain"]));',
    '      var opts = pickAny(q, ["options", "选项", "choices", "opts", "answers"]);',
    '      if (Array.isArray(opts)) {',
    '        for (var oi = 0; oi < opts.length; oi++) {',
    '          var o = opts[oi];',
    '          if (typeof o === "string") scanHtml(o);',
    '          else if (o && typeof o === "object") scanHtml(pickAny(o, ["text", "content", "value", "option", "t"]));',
    '        }',
    '      } else if (opts && typeof opts === "object") {',
    '        var oKeys = Object.keys(opts);',
    '        for (var ok = 0; ok < oKeys.length; ok++) scanHtml(opts[oKeys[ok]]);',
    '      }',
    '    }',
    '  }',
    '  return Array.from(chosen.values());',
    '}',
    'function buildPrebuiltSearchIndexW(parsedJson, reportFn) {',
    '  try {',
    '    var qList = Array.isArray(parsedJson) ? parsedJson : pickAny(parsedJson, ["questions", "题目", "题库", "items", "list", "data"]);',
    '    if (!Array.isArray(qList) || qList.length === 0) return null;',
    '    function stripHtmlPlainW(html) {',
    '      if (!html) return "";',
    '      return String(html).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\\s+/g, " ").trim();',
    '    }',
    '    function stemEnglishTokenW(w) {',
    '      if (w.length <= 3) return w;',
    '      if (w.endsWith("ing") && w.length > 5) return w.slice(0, -3);',
    '      if (w.endsWith("ies") && w.length > 4) return w.slice(0, -3) + "y";',
    '      if (w.endsWith("ed") && w.length > 4) return w.slice(0, -2);',
    '      if (w.endsWith("es") && w.length > 4) return w.slice(0, -2);',
    '      if (w.endsWith("s") && !w.endsWith("ss") && w.length > 3) return w.slice(0, -1);',
    '      return w;',
    '    }',
    '    function tokenizeW(rawText) {',
    '      var s = String(rawText || "").toLowerCase();',
    '      if (!s) return [];',
    '      var set = new Set();',
    '      var enMatches = s.match(/[a-z0-9]{2,32}/g);',
    '      if (enMatches) {',
    '        for (var ei = 0; ei < enMatches.length; ei++) {',
    '          var tok = enMatches[ei];',
    '          set.add(tok);',
    '          var stemmed = stemEnglishTokenW(tok);',
    '          if (stemmed !== tok) set.add(stemmed);',
    '        }',
    '      }',
    '      var zhRuns = s.match(/[\\u4e00-\\u9fff]+/g);',
    '      if (zhRuns) {',
    '        for (var zi = 0; zi < zhRuns.length; zi++) {',
    '          var run = zhRuns[zi];',
    '          if (run.length === 1) set.add(run);',
    '          else { for (var zk = 0; zk < run.length - 1; zk++) set.add(run.slice(zk, zk + 2)); }',
    '        }',
    '      }',
    '      return Array.from(set);',
    '    }',
    '    var docs = new Array(qList.length);',
    '    var postings = Object.create(null);',
    '    for (var qi = 0; qi < qList.length; qi++) {',
    '      var q = qList[qi];',
    '      if (!q || typeof q !== "object") q = { question: String(q || "") };',
    '      var stem = stripHtmlPlainW(pickAny(q, ["question", "questionHtml", "stem", "title", "题干", "题目", "content", "text"]) || "");',
    '      var rawOpts = pickAny(q, ["options", "选项", "choices", "opts", "answers"]);',
    '      var optsStr = "";',
    '      if (Array.isArray(rawOpts)) {',
    '        var optParts = [];',
    '        for (var oi = 0; oi < rawOpts.length; oi++) {',
    '          var o = rawOpts[oi];',
    '          if (typeof o === "string") optParts.push(stripHtmlPlainW(o));',
    '          else if (o && typeof o === "object") optParts.push(stripHtmlPlainW(pickAny(o, ["text", "content", "value", "option", "t", "label"]) || ""));',
    '        }',
    '        optsStr = optParts.join(" ");',
    '      } else if (rawOpts && typeof rawOpts === "object") {',
    '        var oKeys = Object.keys(rawOpts).sort();',
    '        var optParts2 = [];',
    '        for (var ok = 0; ok < oKeys.length; ok++) optParts2.push(stripHtmlPlainW(rawOpts[oKeys[ok]]));',
    '        optsStr = optParts2.join(" ");',
    '      }',
    '      var ana = stripHtmlPlainW(pickAny(q, ["analysis", "解析", "答案解析", "详解", "解释", "explanation", "explain"]) || "");',
    '      var trans = stripHtmlPlainW(pickAny(q, ["translation", "trans", "cn", "译文", "题干翻译", "中文翻译", "汉译", "翻译", "zh", "questionTranslation", "translationZh", "chinese"]) || "");',
    '      var fullText = (stem + " " + optsStr + " " + ana + " " + trans).trim();',
    '      var snippet = (stem + (optsStr ? "  " + optsStr : "")).slice(0, 180);',
    '      var qidVal = pickAny(q, ["id", "qid", "questionId"]);',
    '      var chTitle = pickAny(q, ["chapterTitle", "chapter", "章节", "章节名"]) || "";',
    '      docs[qi] = [String(qidVal != null ? qidVal : qi), String(chTitle), snippet];',
    '      var tokens = tokenizeW(fullText);',
    '      for (var ti = 0; ti < tokens.length; ti++) {',
    '        var tok = tokens[ti];',
    '        var arr = postings[tok];',
    '        if (!arr) postings[tok] = [qi];',
    '        else if (arr[arr.length - 1] !== qi) arr.push(qi);',
    '      }',
    '      if (reportFn && qList.length >= 400 && (qi & 255) === 255) {',
    '        reportFn(88 + Math.round(((qi + 1) / qList.length) * 6), "正在后台构建极速检索索引 (" + (qi + 1) + "/" + qList.length + ")…", false);',
    '      }',
    '    }',
    '    return { version: 1, docs: docs, postings: postings };',
    '  } catch (_) { return null; }',
    '}',
    'self.onmessage = async function (ev) {',
    '  var data = (ev && ev.data) ? ev.data : {};',
    '  if (data.type === "ping") { self.postMessage({ type: "pong" }); return; }',
    '  if (data.type === "buildIndex") { self.postMessage({ type: "done", searchIndex: buildPrebuiltSearchIndexW(data.parsedJson, null) }); return; }',
    '  var origBuffer = data.buffer;',
    '  if (!origBuffer) { self.postMessage({ type: "error", message: "无效的导入缓冲区" }); return; }',
    '  var bytes = new Uint8Array(origBuffer, data.byteOffset || 0, data.byteLength || origBuffer.byteLength);',
    '  var extractImages = data.extractImages !== false;',
    '  var lastReportTs = 0;',
    '  function report(pct, text, force) {',
    '    var now = Date.now();',
    '    if (!force && now - lastReportTs < 45) return;',
    '    lastReportTs = now;',
    '    try { self.postMessage({ type: "progress", pct: pct, text: text }); } catch (_) {}',
    '  }',
    '  try {',
    '    var zipBytes = bytes;',
    '    if (isQzbk(bytes)) {',
    '      report(10, "正在后台解密题库数据…", true);',
    '      zipBytes = await unpackQzbk(bytes, report, data.v4KeyBytes);',
    '    }',
    '    var head = zipBytes.length > 4 ? String.fromCharCode(zipBytes[0], zipBytes[1]) : "";',
    '    if (head === "PK") {',
    '      report(55, "正在后台解析压缩包目录…", true);',
    '      var files = readZip(zipBytes);',
    '      var jsonNames = [];',
    '      for (var entry of files.keys()) { if (/\\.json$/i.test(entry) && entry.indexOf("/") === -1 && !/^(?:deep_analysis|ai_analysis)\\.json$/i.test(entry)) jsonNames.push(entry); }',
    '      var preferred = jsonNames.find(function (n) { return /^bank\\.json$/i.test(n); }) || jsonNames.find(function (n) { return /^(题库|题库包|manifest|questions)\\.json$/i.test(n); }) || (jsonNames.length === 1 ? jsonNames[0] : null);',
    '      if (!preferred) throw makeFatal("题库包里没有找到 bank.json（需放在压缩包根目录）");',
    '      var jsonEnt = files.get(preferred);',
    '      var jsonBytes = jsonEnt.method === 8 ? await inflate(jsonEnt.raw, jsonEnt.uncompSize, jsonEnt.crc) : jsonEnt.raw;',
    '      var text = new TextDecoder("utf-8").decode(jsonBytes);',
    '      report(68, "正在后台整理题目与章节…", true);',
    '      var parsedJson;',
    '      try { parsedJson = JSON.parse(text.replace(/^\\uFEFF/, "")); } catch (jErr) { throw makeFatal("题库包内的 bank.json 格式损坏，无法解析：" + (jErr && jErr.message ? jErr.message : "未知语法错误")); }',
    '      if (!parsedJson || typeof parsedJson !== "object") throw makeFatal("题库包内的 bank.json 根节点必须是合法的 JSON 对象");',
    '      if (parsedJson && typeof parsedJson === "object") {',
    '        var daName = null;',
    '        for (var dEntry of files.keys()) { if (/^(?:deep_analysis|ai_analysis)\\.json$/i.test(dEntry.split("/").pop())) { daName = dEntry; break; } }',
    '        if (daName) {',
    '          try {',
    '            var daEnt = files.get(daName);',
    '            var daBytes = daEnt.method === 8 ? await inflate(daEnt.raw, daEnt.uncompSize, daEnt.crc) : daEnt.raw;',
    '            var daObj = JSON.parse(new TextDecoder("utf-8").decode(daBytes).replace(/^\\uFEFF/, ""));',
    '            var daMap = (daObj && daObj.entries && typeof daObj.entries === "object" && !Array.isArray(daObj.entries)) ? daObj.entries : ((daObj && daObj.items && typeof daObj.items === "object" && !Array.isArray(daObj.items)) ? daObj.items : daObj);',
    '            var daBankId = (daObj && daObj.bankId) ? String(daObj.bankId) : "";',
    '            var daQList = pickAny(parsedJson, ["questions", "题目", "题库", "items", "list", "data"]);',
    '            if (daMap && typeof daMap === "object" && Array.isArray(daQList)) {',
    '              for (var qi = 0; qi < daQList.length; qi++) {',
    '                var qq = daQList[qi];',
    '                if (!qq || pickAny(qq, ["deepAnalysis", "aiAnalysis", "ai_analysis", "deep_analysis", "深度解析"])) continue;',
    '                var qidVal = pickAny(qq, ["id", "qid", "questionId"]);',
    '                var qidKey = qidVal != null ? String(qidVal) : "";',
    '                var daHitKey = "";',
    '                if (qidKey && Object.prototype.hasOwnProperty.call(daMap, qidKey) && daMap[qidKey]) daHitKey = qidKey;',
    '                else if (daBankId && qidKey && Object.prototype.hasOwnProperty.call(daMap, daBankId + ":" + qidKey) && daMap[daBankId + ":" + qidKey]) daHitKey = daBankId + ":" + qidKey;',
    '                if (daHitKey) {',
    '                  var daRawVal = daMap[daHitKey];',
    '                  if (typeof daRawVal === "string") qq.deepAnalysis = daRawVal;',
    '                  else if (daRawVal && typeof daRawVal === "object") {',
    '                    if (daRawVal.summary || daRawVal.examPoint || daRawVal.correctReason || daRawVal.optionAnalysis || daRawVal.pitfalls || daRawVal.principle || daRawVal.plainExplanation) qq.deepAnalysis = daRawVal;',
    '                    else qq.deepAnalysis = String(daRawVal.content || daRawVal.explanation || "");',
    '                  }',
    '                }',
    '              }',
    '            }',
    '          } catch (_) {}',
    '        }',
    '      }',
    '      var byPath = new Map(), byName = new Map();',
    '      for (var pair of files) {',
    '        var fname = pair[0], fent = pair[1];',
    '        if (/^__MACOSX\\//i.test(fname) || /(^|\\/)\\._/.test(fname)) continue;',
    '        var dot = fname.lastIndexOf(".");',
    '        var ext = dot >= 0 ? fname.slice(dot + 1).toLowerCase() : "";',
    '        if (!IMAGE_EXT_MIME[ext]) continue;',
    '        var normName = fname.toLowerCase();',
    '        var rec = { ent: fent, ext: ext, normName: normName };',
    '        byPath.set(normName, rec);',
    '        byName.set(normName.split("/").pop(), rec);',
    '      }',
    '      var images = [], transfer = [];',
    '      if (byPath.size > 0 && extractImages) {',
    '        report(75, "正在后台无损提取题目插图…", true);',
    '        var targets = collectReferencedImages(parsedJson, byPath, byName);',
    '        for (var ti = 0; ti < targets.length; ti++) {',
    '          var trec = targets[ti];',
    '          var imgBytes = trec.ent.method === 8 ? await inflate(trec.ent.raw, trec.ent.uncompSize, trec.ent.crc) : trec.ent.raw;',
    '          var outBuf = (imgBytes.byteOffset === 0 && imgBytes.byteLength === imgBytes.buffer.byteLength && imgBytes.buffer !== origBuffer && imgBytes.buffer !== zipBytes.buffer) ? imgBytes.buffer : imgBytes.slice().buffer;',
    '          images.push({ normName: trec.normName, ext: trec.ext, mime: IMAGE_EXT_MIME[trec.ext] || "image/png", crc: trec.ent.crc || 0, crcValid: (!trec.ent.crc || crc32(imgBytes) === trec.ent.crc), buffer: outBuf });',
    '          transfer.push(outBuf);',
    '          report(75 + Math.round(((ti + 1) / Math.max(1, targets.length)) * 15), "正在后台提取插图 (" + (ti + 1) + "/" + targets.length + ")…", ti + 1 === targets.length);',
    '        }',
    '      }',
    '      report(88, "正在后台构建极速检索索引…", true);',
    '      var searchIndex = buildPrebuiltSearchIndexW(parsedJson, report);',
    '      self.postMessage({ type: "done", isZip: true, parsedJson: parsedJson, hasZipImages: byPath.size > 0, images: images, searchIndex: searchIndex }, transfer);',
    '      return;',
    '    }',
    '    var plainText = new TextDecoder("utf-8").decode(zipBytes);',
    '    report(68, "正在后台整理题库结构…", true);',
    '    var plainJson;',
    '    try { plainJson = JSON.parse(plainText.replace(/^\\uFEFF/, "")); } catch (pErr) { throw makeFatal("题库文件格式损坏，无法解析为 JSON：" + (pErr && pErr.message ? pErr.message : "未知语法错误")); }',
    '    if (!plainJson || typeof plainJson !== "object") throw makeFatal("题库 JSON 根节点必须是合法的 JSON 对象");',
    '    report(82, "正在后台构建极速检索索引…", true);',
    '    var plainSearchIndex = buildPrebuiltSearchIndexW(plainJson, report);',
    '    self.postMessage({ type: "done", isZip: false, parsedJson: plainJson, hasZipImages: false, images: [], searchIndex: plainSearchIndex });',
    '  } catch (err) {',
    '    if (err && err._fatal) {',
    '      self.postMessage({ type: "error", message: err.message || "题库解析失败" });',
    '    } else {',
    '      var xfer = (data.ownedBuffer && origBuffer) ? [origBuffer] : [];',
    '      try { self.postMessage({ type: "fallback", reason: (err && err.message) ? err.message : String(err), origBuffer: data.ownedBuffer ? origBuffer : null }, xfer); }',
    '      catch (_) { self.postMessage({ type: "fallback", reason: (err && err.message) ? err.message : String(err), origBuffer: null }); }',
    '    }',
    '  }',
    '};'
  ];

  /**
   * 构造完全自包含的导入 Worker 源码字符串（不引用外层闭包，确保经 VMP 加壳后仍可安全执行）。
   * @returns {string} Web Worker 可执行源码
   */
  function _buildImportWorkerSource() {
    return IMPORT_WORKER_LINES.join('\n');
  }

  let _workerVerified = null; // null=未探测 true=可用 false=受限禁用

  /**
   * 尝试将字节流的解密、ZIP 解压与图片无损提取放入独立 Web Worker 后台线程执行。
   * 首次运行前先执行无载荷 ping/pong 握手探活，确保在任何 file:// 或 CSP 受限 WebView 下都不会误 detach 原缓冲区。
   * @param {Uint8Array} bytes 原始文件字节
   * @param {string} filename 文件名
   * @param {Function} [onProgress] 进度回调
   * @param {Object} [options] 配置（如 transferable: true 允许零拷贝转移整块 buffer）
   * @returns {Promise<{status:'done'|'fallback', data?:Object, restoredBytes?:Uint8Array}>}
   */
  async function parseBytesInWorker(bytes, filename, onProgress, options) {
    if (_workerVerified === false || typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return { status: 'fallback', restoredBytes: bytes };
    }
    const opts = options || {};
    const canTransferOrig = Boolean(
      opts.transferable === true
      && bytes instanceof Uint8Array
      && bytes.buffer
      && bytes.byteOffset === 0
      && bytes.byteLength === bytes.buffer.byteLength
    );
    let workerUrl = null;
    let worker = null;
    let pingTimer = null;
    const sendLen = bytes.byteLength;
    try {
      const workerBlob = new Blob([_buildImportWorkerSource()], { type: 'application/javascript' });
      workerUrl = URL.createObjectURL(workerBlob);
      worker = new Worker(workerUrl);

      const dispatchPayload = () => {
        const sendBuf = canTransferOrig ? bytes.buffer : bytes.slice().buffer;
        worker.postMessage({
          type: 'run',
          buffer: sendBuf,
          byteOffset: 0,
          byteLength: sendLen,
          filename: filename || '题库包',
          extractImages: true,
          ownedBuffer: canTransferOrig,
          v4KeyBytes: options && options.v4KeyBytes ? Array.from(options.v4KeyBytes) : null
        }, [sendBuf]);
      };

      return await new Promise((resolve, reject) => {
        let settled = false;
        let payloadSent = false;
        let parseTimer = null;
        const PARSE_TIMEOUT_MS = 90000;
        const clearParseTimer = () => {
          if (parseTimer) { clearTimeout(parseTimer); parseTimer = null; }
        };
        const resetParseTimer = () => {
          clearParseTimer();
          parseTimer = setTimeout(() => {
            if (settled) return;
            if (worker) { try { worker.terminate(); } catch (_) {} }
            const tErr = new Error('后台解析题库超时（90秒无响应）');
            if (!canTransferOrig || (bytes.buffer && bytes.buffer.byteLength > 0)) {
              tErr._workerFatal = true;
            } else {
              tErr._workerDetached = true;
            }
            finish(reject, tErr);
          }, PARSE_TIMEOUT_MS);
        };
        const finish = (fn, val) => {
          if (settled) return;
          settled = true;
          if (pingTimer) { clearTimeout(pingTimer); pingTimer = null; }
          clearParseTimer();
          fn(val);
        };
        worker.onmessage = (ev) => {
          const msg = ev && ev.data ? ev.data : {};
          if (msg.type === 'pong') {
            if (pingTimer) { clearTimeout(pingTimer); pingTimer = null; }
            _workerVerified = true;
            if (!payloadSent) {
              payloadSent = true;
              try {
                resetParseTimer();
                dispatchPayload();
              } catch (postErr) {
                finish(resolve, { status: 'fallback', restoredBytes: bytes });
              }
            }
            return;
          }
          if (msg.type === 'progress') {
            if (payloadSent) resetParseTimer();
            if (typeof onProgress === 'function') {
              try { onProgress(msg.pct, msg.text); } catch (_) {}
            }
            return;
          }
          if (msg.type === 'done') {
            _workerVerified = true;
            finish(resolve, { status: 'done', data: msg });
            return;
          }
          if (msg.type === 'fallback') {
            if (!msg.origBuffer && canTransferOrig && (!bytes.buffer || bytes.buffer.byteLength === 0)) {
              const fbErr = new Error('后台解析回退且原缓冲区已脱管（' + (msg.reason || 'transfer_failed') + '）');
              fbErr._workerDetached = true;
              finish(resolve, { status: 'detached_fallback', error: fbErr });
              return;
            }
            const restored = msg.origBuffer ? new Uint8Array(msg.origBuffer) : bytes;
            finish(resolve, { status: 'fallback', restoredBytes: restored });
            return;
          }
          if (msg.type === 'error') {
            const fatalErr = new Error(msg.message || '题库解析失败');
            fatalErr._workerFatal = true;
            finish(reject, fatalErr);
          }
        };
        worker.onerror = (ev) => {
          if (!payloadSent) {
            _workerVerified = false;
            finish(resolve, { status: 'fallback', restoredBytes: bytes });
            return;
          }
          if (canTransferOrig && (!bytes.buffer || bytes.buffer.byteLength === 0)) {
            const crashErr = new Error('后台解析线程初始化受限（' + (ev && ev.message ? ev.message : 'Worker 异常') + '）');
            crashErr._workerDetached = true;
            finish(resolve, { status: 'detached_fallback', error: crashErr });
            return;
          }
          finish(resolve, { status: 'fallback', restoredBytes: bytes });
        };

        if (_workerVerified === true) {
          payloadSent = true;
          resetParseTimer();
          dispatchPayload();
        } else {
          // 首次运行先无载荷探活，确认 Worker 脚本可装载且通讯正常后再 transfer 转移大包
          pingTimer = setTimeout(() => {
            if (!payloadSent) {
              _workerVerified = false;
              finish(resolve, { status: 'fallback', restoredBytes: bytes });
            }
          }, 1500);
          worker.postMessage({ type: 'ping' });
        }
      });
    } catch (e) {
      if (e && e._workerFatal) throw e;
      if (canTransferOrig && bytes instanceof Uint8Array && bytes.buffer && bytes.buffer.byteLength === 0) {
        const detErr = e || new Error('后台解析缓冲区不可用');
        detErr._workerDetached = true;
        return { status: 'detached_fallback', error: detErr };
      }
      _workerVerified = false;
      return { status: 'fallback', restoredBytes: bytes };
    } finally {
      if (pingTimer) { try { clearTimeout(pingTimer); } catch (_) {} }
      if (worker) { try { worker.terminate(); } catch (_) {} }
      if (workerUrl) { try { URL.revokeObjectURL(workerUrl); } catch (_) {} }
    }
  }

// [分片→shell_importer.js] Worker 回传图片写回题目 HTML、图片签名与题库修订计划｜只改分片；改完 npm run build:parts
  /**
   * 将 Web Worker 零拷贝回传的已解压无损图片数组写入题目 HTML（或降级转 Data URL）。
   * @param {Object} bank 归一化后的题库对象
   * @param {Array<{normName:string, ext:string, mime:string, crc:number, crcValid:boolean, buffer:ArrayBuffer}>} workerImages Worker 解压的图片列表
   * @param {boolean} hasZipImages 压缩包内是否包含任意图片文件
   * @returns {Object} 处理后的题库对象
   */
  function inlineImagesFromWorker(bank, workerImages, hasZipImages) {
    if (!hasZipImages) return bank;
    const byPath = new Map();
    const byName = new Map();
    const list = Array.isArray(workerImages) ? workerImages : [];
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (!it || !it.buffer) continue;
      if (it.crcValid===false && bank.stableBankId) throw new Error('题图校验失败');
      if (it.crcValid === false) console.warn('[shell] 图片 CRC 不匹配:', it.normName);
      const rec = {
        normName: it.normName,
        ext: it.ext,
        mime: it.mime || IMAGE_EXT_MIME[it.ext] || 'image/png',
        bytes: new Uint8Array(it.buffer)
      };
      byPath.set(it.normName, rec);
      byName.set(it.normName.split('/').pop(), rec);
    }

    const useBlobStore = ShellUserStore.isAvailable() && bank && bank.id;
    const dataUrlCache = new Map();
    const extractedMap = new Map();

    function normWorkerResolvedImgPath(src) {
      let s = String(src || '').trim().replace(/\\/g, '/');
      try { s = decodeURIComponent(s); } catch (_) {}
      return s.replace(/\\/g, '/').replace(/^[\.\/]+/, '').toLowerCase();
    }

    function resolveImageEntry(src) {
      const key = normWorkerResolvedImgPath(src);
      const rec = byPath.get(key) || byName.get(key.split('/').pop());
      if (!rec) return null;
      if (useBlobStore) {
        const imgKey = String(bank.id) + '::' + rec.normName;
        if (!extractedMap.has(imgKey)) {
          extractedMap.set(imgKey, {
            key: imgKey,
            bankId: String(bank.id),
            mime: rec.mime,
            bytes: rec.bytes
          });
        }
        return { mode: 'blob', imgKey };
      }
      if (dataUrlCache.has(key)) return { mode: 'data', url: dataUrlCache.get(key) };
      const url = 'data:' + rec.mime + ';base64,' + bytesToBase64(rec.bytes);
      dataUrlCache.set(key, url);
      return { mode: 'data', url };
    }

    function replaceImagesInHtml(html) {
      if (!html || typeof html !== 'string' || !/<img\b[^>]*\ssrc\s*=/i.test(html)) return html;
      const matches = html.match(IMG_TAG_RE) || [];
      for (let i = 0; i < matches.length; i++) {
        const tag = matches[i];
        const m = tag.match(IMG_SRC_PARTS_RE);
        if (!m) continue;
        const srcVal = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : '');
        if (/^(data:|https?:|blob:)/i.test(srcVal.trim())) continue;
        const resolved = resolveImageEntry(srcVal);
        if (resolved && resolved.mode === 'blob') {
          const cleanTag = tag.replace(/\s+data-qzimg\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
          const fixedTag = cleanTag.replace(
            IMG_SRC_PARTS_RE,
            (_, p1, dq) => {
              const qch = dq !== undefined ? '"' : "'";
              return p1 + qch + ShellImageStore.PLACEHOLDER_GIF + qch + ' data-qzimg="' + escapeHtml(resolved.imgKey) + '"';
            }
          );
          html = html.replace(tag, () => fixedTag);
        } else if (resolved && resolved.url) {
          const fixedTag = tag.replace(IMG_SRC_PARTS_RE, (_, p1, dq) => {
            const qch = dq !== undefined ? '"' : "'";
            return p1 + qch + resolved.url + qch;
          });
          html = html.replace(tag, () => fixedTag);
        } else {
          const missingName = String(srcVal).replace(/\\/g, '/').split('/').pop();
          html = html.replace(tag, () => '<span class="img-missing">【图片缺失: ' + escapeHtml(missingName) + '】</span>');
        }
      }
      return html;
    }

    if (Array.isArray(bank.questions)) {
      for (let i = 0; i < bank.questions.length; i++) {
        const q = bank.questions[i];
        if (!q) continue;
        if (q.question) q.question = replaceImagesInHtml(q.question);
        if (q.analysis) q.analysis = replaceImagesInHtml(q.analysis);
        if (Array.isArray(q.options)) {
          for (let j = 0; j < q.options.length; j++) {
            if (q.options[j] && q.options[j].text) {
              q.options[j].text = replaceImagesInHtml(q.options[j].text);
            }
          }
        }
      }
    }
    if (bank.description) bank.description = replaceImagesInHtml(bank.description);
    if (useBlobStore && extractedMap.size > 0) {
      bank._extractedImages = Array.from(extractedMap.values());
    }
    return bank;
  }

  // Revision boundaries use package IDs for matching, local IDs for every
  // learning store. Never recycle a retired local ID for a different question.
  const digest = data => bytesToLowerHex(sha256RawBytes(typeof data==='string' ? new TextEncoder().encode(data) : new Uint8Array(data)));
  const plainStem = html => String(html||'').replace(/<[^>]*>/g,' ').replace(/&nbsp;|\s+/g,' ').trim();
  const answerString = q => Array.isArray(q.answer) ? [...q.answer].sort().join('') : String(q.answer || '');
  const packageId = q => String(q.packageId || q.id);
  const revisionKey = bank => bank.revision || bank.contentStamp || 'legacy';
  function inlineDigest(src) {
    if (!src?.startsWith('data:image/') || !src.includes(';base64,')) return '?';
    try { return digest(base64ToBytes(src.split(',')[1])); } catch (_) { return '?'; }
  }

  function imageSignatures(q, hashes) {
    return [q.question,...q.options.map(o=>o.text),q.analysis].flatMap(html=>
      Array.from(String(html||'').matchAll(/<img\b[^>]*>/gi), ([tag])=>{
        const key=tag.match(/data-qzimg="([^"]+)"/)?.[1]?.replace(/&amp;/g,'&');
        const src=tag.match(/\bsrc=["']([^"']+)/i)?.[1];
        return key ? hashes[key] || '?' : inlineDigest(src);
      }));
  }

  // Apple-compatible packages embed the same images in data URLs.
  function packageStamp(bank) {
    const questions=bank.questions.map(item=>{
      const {packageId:unused,recheckSince,...q}=item;
      q.id=packageId(item);
      const images=imageSignatures(q,bank.imageHashes);
      if (!images.length) return q;
      const strip=t=>String(t||'').replace(/<img\b[^>]*>/gi,'<img>');
      return {...q,images,question:strip(q.question),analysis:strip(q.analysis),
        options:q.options.map(o=>({...o,text:strip(o.text)}))};
    });
    return digest(JSON.stringify([bank.name,bank.chapters,questions,bank.withdrawn,bank.baseRevision]));
  }

  function revisionPlan(old,bank) {
    const describe=(q,b)=>{
      const choices=q.options.map(o=>{
        const hashes=imageSignatures({question:o.text,options:[]},b.imageHashes||{});
        return plainStem(o.text)+(hashes.length?JSON.stringify(hashes):'');
      });
      const stem=plainStem(q.question), images=imageSignatures(q,b.imageHashes||{});
      const signature=JSON.stringify([q.type,stem,[...choices].sort(),images]);
      return {q,choices,stem,images,signature};
    };
    const before=old.questions.map(q=>describe(q,old)), after=bank.questions.map(q=>describe(q,bank));
    const byId=new Map(before.map(x=>[packageId(x.q),x]));
    const unique=items=>{
      const map=new Map();
      for (const x of items) map.set(x.signature,map.has(x.signature)?null:x);
      return map;
    };
    const left=unique(before),right=unique(after);
    const trusted=!!old.stableBankId && old.stableBankId===bank.stableBankId;
    const matched=new Set(), reserved=new Set([...old.questions.map(q=>q.id),...(old.retired||[]).map(q=>q.id)]);
    const changes=[],remap=Object.create(null),aliases=Object.create(null),retest=[],affected=[];
    const line=(kind,q,prior,detail='')=>changes.push({kind,id:q.id,oldId:prior?.id,
      title:plainStem(q.question).slice(0,140),detail});
    for (const item of after) {
      const q=item.q, incoming=packageId(q);
      const candidate=trusted ? byId.get(incoming) : right.get(item.signature) && left.get(item.signature);
      const prev=candidate?.q;
      // Ambiguous options and substituted stems are quarantined, even when a publisher reused an ID.
      const sameOptions=prev && item.choices.length===candidate.choices.length &&
        new Set(item.choices).size===item.choices.length && item.choices.every(t=>t && candidate.choices.includes(t));
      const safe=prev && prev.type===q.type && sameOptions && !item.images.includes('?') &&
        (item.stem===candidate.stem || (trusted && q.meta?.reason && q.meta.changedIn===bank.revision));
      if (!safe) {
        let id=incoming;
        while (reserved.has(id)) id='new_'+fnv1a(id+bank.contentStamp);
        q.id=id;
        line('新增',q);
        affected.push(id);
      } else {
        q.id=prev.id;
        matched.add(prev.id);
        if (!trusted) line('内容匹配',q,prev,prev.id+' → '+incoming+' · 题干、选项和图片唯一');
        const map=Object.fromEntries(prev.options.map((o,i)=>[o.key,q.options[item.choices.indexOf(candidate.choices[i])].key]));
        if (Object.keys(map).some(k=>map[k]!==k)) {
          remap[q.id]=map;
          line('换序',q,prev,Object.entries(map).map(([a,b])=>a+'→'+b).join(' '));
        }
        const previous=prev.options.length ? mapLetters(answerString(prev),map) : answerString(prev);
        const correct=answerString(q);
        const changed=previous!==correct, text=item.stem!==candidate.stem;
        const image=JSON.stringify(item.images)!==JSON.stringify(candidate.images);
        if (changed) line('改答案',q,prev,previous+' → '+correct+' '+(q.meta?.reason||''));
        if (image) line('换图',q,prev);
        if (text) line('改文',q,prev,'原题 '+candidate.stem.slice(0,140));
        if (prev.chapterId!==q.chapterId || prev.sectionId!==q.sectionId) line('移章',q,prev,prev.chapterTitle+' → '+q.chapterTitle);
        if (prev.analysis!==q.analysis || prev.meta?.reviewStatus!==q.meta?.reviewStatus) line('校订',q,prev,q.meta?.reason);
        if (changed || text || image) {
          retest.push(q.id);
          q.recheckSince=bank.importedAt;
        } else if (prev.recheckSince) q.recheckSince=prev.recheckSince;
        if (changes.at(-1)?.id===q.id && changes.at(-1).kind!=='内容匹配') affected.push(q.id);
      }
      reserved.add(q.id);
      if (incoming!==q.id) { q.packageId=incoming; aliases[incoming]=q.id; }
    }
    const removed=old.questions.filter(q=>!matched.has(q.id));
    for (const q of removed) line('移出',q,q,'已删除、撤回或无法唯一对应，保留旧记录');
    const retired=[...(old.retired||[]),...removed.map(q=>({id:q.id,revision:revisionKey(old),source:q.meta?.source,
      title:plainStem(q.question).slice(0,250),answer:answerString(q)}))];
    return {changes,remap,aliases,retest,affected,retired};
  }

  function mapLetters(value,map,order=false) {
    if (!map || !value || !/^[A-Z]+$/.test(value)) return value;
    const list=[...value].map(k=>map[k]||k);
    return (order ? list : list.sort()).join('');
  }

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
          throw new Error('题库包里没有找到 bank.json（需放在压缩包根目录）');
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
        cleanLegacyBank(bank);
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
    const replace=html=>String(html||'').replaceAll('data-qzimg="'+prefix,'data-qzimg="'+target+'::');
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
      _srcName: bank._srcName || ''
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

  async function handleFile(file) {
    if (!file) return;
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const res = await importAndApply(bytes, file.name, null, { transferable: true });
    // 仅当发生真正的 Worker 异常崩溃且缓冲区已脱管（非业务致命错误）时，重新读取 File 并纯主线程兜底完成
    if (!res && _lastImportError && _lastImportError._workerDetached && bytes.buffer && bytes.buffer.byteLength === 0) {
      try {
        const retryBuf = await file.arrayBuffer();
        await importAndApply(new Uint8Array(retryBuf), file.name, null, { useWorker: false });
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
    const attempted = new Set();
    try {
      do {
        _viewPending = false;
        let meta;
        try { meta = JSON.parse(await Promise.resolve(bridge.pendingImportInfo())); }
        catch (_) { continue; }
        if (!Number.isSafeInteger(meta?.size) || meta.size <= 0) continue;
        const token = meta.token == null ? null : String(meta.token);
        if (attempted.has(token)) continue;
        attempted.add(token);
        await importViewFile(bridge, meta);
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
        return;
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
    readZip, normalizeBank, sanitizeBankHtml, importBytes, importBankDirect, importAndApply,
    isBusy: () => _busy,
    get _busy() { return _busy; },
    getLastError: () => _lastImportError,
    loadAllBanks, loadBanksLazy, loadBankById, dehydrateInactiveBanks, extractBankMeta,
    applyBankPatch, deleteBank, userStore: ShellUserStore, imageStore: ShellImageStore, searchIndex: ShellSearchIndex,
    _getImportWorkerSource: _buildImportWorkerSource,
    initUI, pickFile, notifyViewFile, notifyEmptyState, notifyNotEmptyState, onBootFailSafe
  };
})();
