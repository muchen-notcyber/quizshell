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
            migrationMeta || (migrationMeta = await readMigrationMetas());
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
              const bank=portable.banks[id] ?? (portable.banks[id] = {name:name||id,stableBankId,revision,mappingStamp,contentStamp});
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
          // Preferences-only restores have no rows; they still need their transaction guard.
          try { guard?.(); } catch (e) { failure=e;tx.abort();return; }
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

  async function readZip(bufferOrU8, strict=false) {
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
    if(strict&&files.size!==entryCount)throw Error('文档目录重复或损坏');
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

  async function inflate(raw, uncompSize, crc, cap=MAX_ZIP_ENTRY_BYTES) {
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
        if (total > cap) {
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
    if(cap<MAX_ZIP_ENTRY_BYTES)throw Error('当前环境无法限量解压');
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
        (group.chapter.sections || (group.chapter.sections = [])).push(section);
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
    '      if (!preferred) throw makeFatal("题库包里没有找到 bank.json（需放在压缩包根目录）。普通附件请先在本机解压，再单独选择文档");',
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
    // Only local editor records carry the draft. Never trust a publisher flag.
    const editing=bank.documentDraft?.version===1&&((trusted&&old.documentDraft?.version===1)||
      (old.localJson&&bank.localJson&&!old.stableBankId&&!bank.stableBankId));
    const localIds=editing&&new Map(before.map(x=>[x.q.id,x]));
    const restored=new Set();
    const matched=new Set(), reserved=new Set([...old.questions.map(q=>q.id),...(old.retired||[]).map(q=>q.id)]);
    const changes=[],remap=Object.create(null),aliases=Object.create(null),retest=[],affected=[];
    const line=(kind,q,prior,detail='')=>changes.push({kind,id:q.id,oldId:prior?.id,
      title:plainStem(q.question).slice(0,140),detail});
    for (const item of after) {
      const q=item.q, incoming=packageId(q);
      const candidate=editing ? localIds.get(incoming) : trusted ? byId.get(incoming) : right.get(item.signature) && left.get(item.signature);
      const prev=candidate?.q;
      // Ambiguous options and substituted stems are quarantined, even when a publisher reused an ID.
      const sameOptions=prev && item.choices.length===candidate.choices.length &&
        new Set(item.choices).size===item.choices.length && item.choices.every(t=>t && candidate.choices.includes(t));
      const localEdit=editing&&prev&&prev.id===incoming;
      const safe=localEdit || prev && prev.type===q.type && sameOptions && !item.images.includes('?') &&
        (item.stem===candidate.stem || (trusted && q.meta?.reason && q.meta.changedIn===bank.revision));
      if(editing&&!prev&&old.retired?.some(r=>r.id===incoming)&&old.documentDraft?.rows.some(r=>r.id===incoming&&r.removed)){
        restored.add(incoming);q.recheckSince=bank.importedAt;
        line('恢复',q);affected.push(q.id);retest.push(q.id);
      } else if (!safe) {
        let id=incoming;
        while (reserved.has(id)) id='new_'+fnv1a(id+bank.contentStamp);
        q.id=id;
        line('新增',q);
        affected.push(id);
      } else {
        q.id=prev.id;
        matched.add(prev.id);
        if (!trusted&&!editing) line('内容匹配',q,prev,prev.id+' → '+incoming+' · 题干、选项和图片唯一');
        const map=localEdit&&!sameOptions?{}:Object.fromEntries(prev.options.map((o,i)=>[o.key,q.options[item.choices.indexOf(candidate.choices[i])].key]));
        if (Object.keys(map).some(k=>map[k]!==k)) {
          remap[q.id]=map;
          line('换序',q,prev,Object.entries(map).map(([a,b])=>a+'→'+b).join(' '));
        }
        const previous=prev.options.length ? mapLetters(answerString(prev),map) : answerString(prev);
        const correct=answerString(q);
        const changed=previous!==correct, text=item.stem!==candidate.stem||(localEdit&&(!sameOptions||prev.type!==q.type));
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
    const retired=[...(old.retired||[]).filter(r=>!restored.has(r.id)),...removed.map(q=>({id:q.id,revision:revisionKey(old),source:q.meta?.source,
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

// [分片→shell_importer.js] 本地文档题库：保留原始文本与非 UTF-8 原件，显式字段解析与逐题校验｜只改分片；改完 npm run build:parts
  const DocBank = (() => {
    const MiB=1024*1024, limit=4*MiB, maxRows=4000, draftLimit=12*MiB;
    const id=()=> 'doc_'+Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
    const blank=(source='',line=0)=>({id:id(),source,line,chapter:'',number:'',stem:'',options:[],answer:'',analysis:'',type:'',flags:[],removed:false,checked:false});
    const aliases=new Map(Object.entries({
      '题号':'number','编号':'number',number:'number',no:'number','章节':'chapter',chapter:'chapter',
      '题干':'stem','题目':'stem',question:'stem',stem:'stem','答案':'answer','正确答案':'answer',answer:'answer',
      '解析':'analysis','答案解析':'analysis',analysis:'analysis',explanation:'analysis','题型':'type',type:'type'
    }));
    function typeName(value){
      const t=value.trim().toLowerCase();
      return new Map([['单选','single'],['单选题','single'],['多选','multiple'],['多选题','multiple'],['判断','judge'],['判断题','judge']]).get(t)||t;
    }
    function* table(text,sep){
      const rows=[];
      let cells=[],value='',start=0,line=1,first=1,quoted=false,closed=false;
      for(let i=0;i<=text.length;i++){
        if(!(i%32768))yield '读取表格 · '+rows.length+' 行';
        if(value.length>16000)throw Error('第 '+first+' 行单字段超过 16000 字，请拆分');
        const c=text[i];
        if(quoted){
          if(c===undefined)throw Error('第 '+first+' 行引号没有闭合');
          if(c==='"'){
            if(text[i+1]==='"'){value+='"';i++;}else{quoted=false;closed=true;}
          }else{value+=c;if(c==='\n'||(c==='\r'&&text[i+1]!=='\n'))line++;}
          continue;
        }
        if(c===sep||c==='\n'||c==='\r'||c===undefined){
          cells.push(value);value='';closed=false;
          if(cells.length>40)throw Error('表格最多支持 40 列');
          if(c===sep)continue;
          if(i>start)rows.push({cells,source:text.slice(start,i),line:first});
          if(rows.length>maxRows+1)throw Error('一次最多校对 4000 题，请拆分文件');
          if(c==='\r'&&text[i+1]==='\n')i++;
          cells=[];start=i+1;first=++line;
        }else if(!closed&&!value&&c==='"')quoted=true;
        else if(closed||c==='"')throw Error('第 '+line+' 行引号格式不完整，请检查原表');
        else value+=c;
      }
      const header=rows.shift();
      if(!header)throw Error('表格为空');
      const keys=header.cells.map(h=>{
        const label=h.trim(), option=label.match(/^(?:选项|option\s*)?([a-z])$/i);
        return option?option[1].toUpperCase():aliases.get(label.toLowerCase());
      });
      if(!keys.includes('stem')||new Set(keys.filter(Boolean)).size!==keys.filter(Boolean).length)
        throw Error('需要唯一的题干列，不能重复列名。示例：题号,题干,A,B,答案,解析,章节');
      return rows.map(r=>{
        const q=blank(r.source,r.line);
        if(r.cells.length!==keys.length)q.flags.push('列数与表头不同');
        r.cells.forEach((v,i)=>{
          const k=keys[i];
          if(!k){if(v)q.flags.push('未识别列 '+(i+1));}
          else if(k.length===1){if(v!=='')q.options.push({key:k,text:v});}
          else q[k]=k==='type'?typeName(v):v;
        });
        return q;
      });
    }
    function* readBlocks(text){
      const lines=[];
      let from=0;
      for(const m of text.matchAll(/\r\n?|\n/g)){
        if(lines.length>=48000)throw Error('原文行数过多，请拆分');
        lines.push(text.slice(from,m.index));from=m.index+m[0].length;
        if(!(lines.length%4096))yield '读取第 '+lines.length+' 行';
      }
      lines.push(text.slice(from));
      if(lines.some(line=>line.length>16000))throw Error('单行超过 16000 字，请拆分');
      if(lines.length>48000)throw Error('原文行数过多，请拆分');
      const rows=[];
      let chapter='',q=null,part=null,prefix=[],heading='';
      function finish(){
        if(!q)return;
        q.source=lines.slice(q.line-1,q.end).join('\n');
        if(heading)q.source=heading+'\n'+q.source;
        if(prefix.length){q.flags.push('题前有未识别文字');q.source=prefix.join('\n')+'\n'+q.source;prefix=[];}
        delete q.end;rows.push(q);q=null;part=null;
        if(rows.length>maxRows)throw Error('一次最多校对 4000 题，请拆分文件');
      }
      for(let i=0;i<lines.length;i++){
        if(!(i%512))yield '整理题目 · '+rows.length+' 题';
        const s=lines[i];if(!s.trim())continue;
        const start=s.match(/^\s*(?:#{1,6}\s+)?(?:第\s*(\d+)\s*题[：:]?|(\d+)[.．、)）](?!\d)|[（(](\d+)[)）])[\t ]?(.*)$/);
        const ch=s.match(/^\s*(?:#{1,6}\s+|章节[：:][ \t]?)(.+)$/);
        if(start){
          finish();q=blank('',i+1);q.chapter=chapter;q.number=start[1]||start[2]||start[3];q.stem=start[4];part='stem';
        }else if(ch){finish();if(s.length>240)throw Error('章节标题超过 240 字，请核对');chapter=ch[1];heading=s;continue;}
        else if(!q){prefix.push(s);continue;}
        else{
          const choice=s.match(/^\s*(?:[-*+]\s+)?([A-Z])[.．、:：)）][ \t]?(.*)$/);
          const field=s.match(/^\s*(?:\*\*)?(答案|正确答案|Answer|解析|Explanation|Analysis|题型|Type)(?:\*\*)?[：:](?:\*\*)?[ \t]?(.*)$/i);
          if(choice){
            if(q.answer||q.analysis)q.flags.push('答案或解析后出现选项');
            q.options.push({key:choice[1],text:choice[2]});part='option';
          }else if(field){
            part=aliases.get(field[1].toLowerCase());
            if(q[part])q.flags.push('重复字段 '+field[1]);
            q[part]=q[part]?q[part]+'\n'+field[2]:part==='type'?typeName(field[2]):field[2];
          }else{
            q.flags.push('第 '+(i+1)+' 行待核对');
            const dest=part==='option'?q.options.at(-1):q;
            dest[part==='option'?'text':part]+='\n'+s;
          }
        }
        q.end=i+1;
        if(q.options.length>26||q.flags.length>100)throw Error('第 '+q.line+' 行起结构过于复杂，请拆分或改用表格');
      }
      finish();
      if(prefix.length||(!rows.length&&text.trim())||(heading&&rows.at(-1)?.chapter!==chapter)){
        const extra=blank(text,1);extra.flags.push('未识别题目边界，请手动整理');rows.push(extra);
      }
      return rows;
    }
    function finishSync(job){
      for(;;){const step=job.next();if(step.done)return step.value;}
    }
    const blocks=text=>finishSync(readBlocks(text));
    const parse=(bytes,name,options)=>finishSync(readDocument(bytes,name,options));
    async function parseAsync(bytes,name,pause,options){
      const job=readDocument(bytes,name,options);
      for(;;){const step=job.next();if(step.done)return step.value;await pause(step.value);}
    }
    function hasGb18030FourByte(bytes){
      for(let i=0;i<bytes.length;i++){
        const b1=bytes[i];
        if(b1<=0x80)continue;
        if(b1>=0x81&&b1<=0xfe){
          const b2=bytes[i+1];
          if(b2>=0x30&&b2<=0x39)return true;
          if((b2>=0x40&&b2<=0x7e)||(b2>=0x80&&b2<=0xfe))i++;
        }
      }
      return false;
    }
    function decodeText(bytes,explicitEncoding){
      if(bytes.byteLength>limit)throw Error('文档上限 4 MiB，请拆分后导入');
      if(explicitEncoding!=null&&explicitEncoding!==''){
        const enc=String(explicitEncoding).trim().toLowerCase();
        if(enc!=='gbk'&&enc!=='gb18030')throw Error('仅支持显式选择 GBK 或 GB18030 编码');
        let original;
        try{original=new TextDecoder(enc,{fatal:true,ignoreBOM:true}).decode(bytes);}
        catch{throw Error('无法按 '+enc.toUpperCase()+' 严格解码，可能编码不匹配或文件损坏');}
        if(enc==='gbk'&&hasGb18030FourByte(bytes))throw Error('检测到四字节 GB18030 扩展字符，请改选 GB18030 后预览');
        if(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(original))throw Error('无法读取二进制文档，请使用纯文本或表格');
        return {encoding:enc,original};
      }
      // 无 BOM 时只接受严格 UTF-8，避免把损坏的字节猜成其他编码。
      const encoding=bytes[0]===0xff&&bytes[1]===0xfe?'utf-16le':
        bytes[0]===0xfe&&bytes[1]===0xff?'utf-16be':'utf-8';
      let original;
      try{original=new TextDecoder(encoding,{fatal:true,ignoreBOM:true}).decode(bytes);}
      catch{
        if(encoding!=='utf-8')throw Error('UTF-16 文档编码错误或不完整，请检查原件');
        const err=Error('无法按 UTF-8 读取。若为 GBK/GB18030，请显式选择编码预览，或用原编码另存为 UTF-8');
        err.code='TEXT_ENCODING_REQUIRED';
        throw err;
      }
      if(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(original))throw Error('无法读取二进制文档，请使用 UTF-8 文本或表格');
      return {encoding,original};
    }
    function detectTabular(text,name){
      const head=text.split(/[\r\n]/,1)[0];
      const tabular=/\.(csv|tsv)$/i.test(name)||/^(?:[^,\t]*[,\t]){0,16}"?(题干|题目|stem|question)"?[,\t]/i.test(head);
      const sep=/\.tsv$/i.test(name)?'\t':/\.csv$/i.test(name)?',':head.includes('\t')?'\t':',';
      return {tabular,sep};
    }
    function sampleTabular(text,sep,maxRowsCount){
      let quoted=false,closed=false,cellEmpty=true,rowHasContent=false,rows=0;
      for(let i=0;i<text.length;i++){
        const c=text[i];
        if(quoted){
          if(c==='"'){if(text[i+1]==='"')i++;else{quoted=false;closed=true;}}
          continue;
        }
        if(c===sep){rowHasContent=true;cellEmpty=true;closed=false;continue;}
        if(c==='\n'||c==='\r'){
          if(rowHasContent){rows++;if(rows>=maxRowsCount)return text.slice(0,i);}
          if(c==='\r'&&text[i+1]==='\n')i++;
          rowHasContent=false;cellEmpty=true;closed=false;continue;
        }
        if(!closed&&cellEmpty&&c==='"'){quoted=true;cellEmpty=false;rowHasContent=true;continue;}
        cellEmpty=false;rowHasContent=true;
      }
      return text;
    }
    function previewEncoding(bytes,name,encoding){
      const {encoding:enc,original}=decodeText(bytes,encoding);
      const text=original.replace(/^\uFEFF/,'');
      const {tabular,sep}=detectTabular(text,name);
      let sample=text;
      if(tabular){
        sample=sampleTabular(text,sep,6);
      }else if(text.length>65536){
        const lines=text.split(/\r\n?|\n/);
        let out='',count=0;
        for(const line of lines){
          const next=out?out+'\n'+line:line;
          if(count>=200||next.length>65536)break;
          out=next;count++;
        }
        sample=out||text.slice(0,65536);
      }
      const rows=finishSync(tabular?table(sample,sep):readBlocks(sample));
      return {
        encoding:enc,
        excerpt:text.split(/\r\n?|\n/).slice(0,12).join('\n').slice(0,800),
        totalChars:text.length,
        truncated:sample.length<text.length||rows.length>5,
        items:rows.slice(0,5).map(q=>({number:q.number,chapter:q.chapter,stem:q.stem,options:q.options.slice(0,6),answer:q.answer,flags:q.flags}))
      };
    }
    function* readDocument(bytes,name,options){
      const {encoding,original}=decodeText(bytes,options?.encoding);
      const text=original.replace(/^\uFEFF/,'');
      const {tabular,sep}=detectTabular(text,name);
      const rows=yield* (tabular?table(text,sep):readBlocks(text));
      if(!rows.length||rows.length>maxRows)throw Error('需要 1 到 4000 道题目');
      const draft={version:1,stableBankId:id(),name:name.replace(/\.[^.]*$/,'')||'文档题库',file:name,original,rows};
      if(encoding==='utf-8')return draft;
      draft.encoding=encoding;
      draft.location=encoding.toUpperCase()+' 原文';
      return retainDocument(draft,bytes);
    }
    const letters=q=>q.answer.trim().split(/[\s,，、;；]+/).join('').split('');
    function issues(rows){
      const seen=new Map(),nums=new Map();
      for(const q of rows)if(!q.removed){
        const s=q.stem.trim(),n=JSON.stringify([q.chapter,q.number]);
        seen.set(s,(seen.get(s)||0)+1);nums.set(n,(nums.get(n)||0)+1);
      }
      return rows.map(q=>{
        const errors=[],warnings=[...q.flags];
        const a=q.answer.length>16000?[]:letters(q),keys=q.options.map(o=>o.key);
        if(!q.stem.trim())errors.push('缺少题干');
        if(!q.answer.trim())errors.push('缺少答案');
        if(!['','single','multiple','judge'].includes(q.type))errors.push('题型未支持，请核对');
        if(keys.length<2||keys.length>26||q.options.some(o=>!/^[A-Z]$/.test(o.key)||!o.text.trim()))errors.push('需要 2–26 个带大写字母的非空选项');
        if(new Set(keys).size!==keys.length)errors.push('选项字母重复');
        if(new Set(q.options.map(o=>o.text.trim())).size!==keys.length)errors.push('选项内容重复');
        if(q.answer.length<=16000&&q.answer.trim()&&(a.some(k=>!keys.includes(k))||new Set(a).size!==a.length||!/^([A-Z]+)(?:[\s,，、;；]+[A-Z]+)*$/.test(q.answer.trim())))errors.push('请按原文核对答案字母');
        if(q.type==='judge'&&keys.length!==2||q.type&&q.type!=='multiple'&&a.length>1)errors.push('题型与选项或答案不符');
        if(seen.get(q.stem.trim())>1)warnings.push('题干重复');
        if(q.number&&nums.get(JSON.stringify([q.chapter,q.number]))>1)warnings.push('同章题号重复');
        if(!q.number)warnings.push('无原题号');
        if(!q.type)warnings.push('原文未标题型，按答案键数判为'+(a.length>1?'多选':'单选'));
        if(q.type==='multiple'&&a.length===1)warnings.push('多选题仅有一个答案键');
        if(q.chapter!==q.chapter.trim()||q.chapter.length>240)errors.push('请核对章节首尾空白与长度（最多 240 字）');
        if(/[\r\n]/.test(q.chapter+q.number+q.answer))errors.push('章节、题号和答案须为单行');
        if(/!\[|<\s*(?:img|svg|script)|https?:\/\/|\|.*\|/i.test(q.source))warnings.push('图、链接或表格仅保留为文字');
        if(/[<>]/.test(q.number+q.chapter))errors.push('题号和章节不支持标签');
        if([q.stem,q.answer,q.analysis,q.chapter,q.number,...q.options.map(o=>o.text)].some(s=>s.length>16000))errors.push('单字段超过 16000 字，请拆分');
        return {errors,warnings,blocked:!q.removed&&!!(errors.length||warnings.length&&!q.checked)};
      });
    }
    function pack(doc,baseRevision){
      if(!doc.name.trim()||/[<>]/.test(doc.name)||doc.name.length>100)throw Error('请填写 1–100 字的纯文本题库名');
      if(doc.rows.length>maxRows||!doc.rows.some(q=>!q.removed)||issues(doc.rows).some(r=>r.blocked))throw Error('请先处理待核题并至少保留一题');
      if(new Blob([JSON.stringify(doc)]).size>draftLimit)throw Error('校对文档过大，请拆分');
      let imageBytes=0;
      const revision=id(),html=s=>{
        let text=escapeHtml(s).replace(/\r\n?|\n/g,'<br>');
        if(doc.images?.length)text=text.replace(/【原图(\d+)】/g,(token,n)=>{
          const src=imageSource(doc,n);
          if(!src||(imageBytes+=src.length)>MiB)throw Error('原图标记无效或图片引用过多');
          return '<img alt="'+token+'" src="'+src+'">';
        });
        return '<p>'+text+'</p>';
      };
      return {stableBankId:doc.stableBankId,name:doc.name,revision,baseRevision,
        questions:doc.rows.filter(q=>!q.removed).map(q=>({
          id:q.id,chapterId:q.chapterId&&q.chapter===q.initialChapter?q.chapterId:q.chapter?'ch_doc_'+fnv1a(q.chapter):'ch_doc_none',chapterTitle:q.chapter,bianhao:q.number,question:html(q.stem),analysis:q.analysis?html(q.analysis):'',
          options:q.options.map(o=>({key:o.key,text:html(o.text)})),answer:letters(q),
          type:q.type||(letters(q).length>1?'multiple':'single'),
          meta:{source:{document:doc.file,number:q.number,chapter:q.chapter},reviewStatus:q.checked?'verified':'unchecked',
            changedIn:revision,reason:baseRevision?'本机文档校订':''}
        }))};
    }
    function imageSource(doc,n){
      const src=doc.images?.[Number(n)-1]?.src;
      return typeof src==='string'&&src.length<=MiB&&/^data:image\/(?:png|jpeg);base64,[a-z0-9+/=]+$/i.test(src)?src:'';
    }
    return {parse,parseAsync,previewEncoding,MiB,maxRows,draftLimit,pack,issues,blank,limit,letters,blocks,imageSource};
  })();

// [分片→shell_importer.js] 本地 Office 题库：受限 OOXML 部件、段落及表格、原图与来源｜只改分片；改完 npm run build:parts
  async function officeDocument(bytes,name,pause){
    const files=await readZip(bytes,true),word=/\.docx$/i.test(name);
    const fail=reason=>{throw Error(reason+'，请改用纯文本或 CSV');};
    const paths=[...files.keys()],limit=DocBank.MiB;
    if(paths.length>256||paths.reduce((n,k)=>n+files.get(k).uncompSize,0)>12*limit||
      paths.some(k=>!(/\.pptx$/i.test(name)&&/^ppt\/printerSettings\/printerSettings\d+\.bin$/.test(k))&&/vba|embeddings\/|externalLinks\/|activeX|\.bin$|word\/(?:header|footer|footnotes|endnotes)|macrosheets|connections|queryTables|\.vml$|\.svg|\.js$|\.html?$/i.test(k)))
      fail('含宏、附件、复杂部件或解压超过 12 MiB');
    const all=(node,key)=>Array.from(node.getElementsByTagNameNS('*',key));
    const children=(el,k)=>Array.from(el?.children||[]).filter(x=>x.localName===k);
    const child=(el,k)=>children(el,k)[0];
    const has=(el,keys)=>keys.split(' ').some(k=>el.getElementsByTagNameNS('*',k).length);
    const attr=(el,k)=>el?.getAttribute(k);
    const val=el=>attr(el,'w:val');
    const encode=s=>new TextEncoder().encode(s);
    let decoded=0;
    async function read(key){
      const entry=files.get(key);
      if(!entry||entry.uncompSize>(/^(word\/document|xl\/worksheets\/[^/]+)\.xml$/.test(key)?5:2)*limit||(decoded+=entry.uncompSize)>12*limit)fail('缺少或超大部件 '+key);
      const raw=entry.method===8?await inflate(entry.raw,entry.uncompSize,entry.crc,entry.uncompSize):entry.raw;
      if(raw.length!==entry.uncompSize||crc32(raw)!==entry.crc)fail('文档校验失败');
      return raw;
    }
    async function xml(key,root){
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await read(key));
      if(/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text))fail('文档包含外部声明');
      // Bound node creation before DOMParser, including tiny repeated empty tags.
      let tags=0;
      for(const token of text.matchAll(/<[^/!?]/g))if(++tags>90000)fail('XML 节点过多');
      await pause('读取 '+key);
      const doc=new DOMParser().parseFromString(text,'application/xml');
      if(doc.documentElement.localName!==root||all(doc,'parsererror').length||doc.getElementsByTagName('*').length>90000)fail('文档结构错误或过大');
      return doc.documentElement;
    }
    const links=new Map();
    const kind=name.split('.').pop().toLowerCase(),odf=kind==='ods'||kind==='odt';
    const slides=kind==='pptx';
    if(odf){
      const mime='application/vnd.oasis.opendocument.'+(kind==='odt'?'text':'spreadsheet');
      if(new TextDecoder().decode(await read('mimetype'))!==mime||
        paths.some(k=>/^(Basic|Scripts|Object|Pictures|Configurations2\/accelerator\/.*\.bin)|\.class$/i.test(k)))fail('ODF 类型或附件不支持');
      const manifest=await xml('META-INF/manifest.xml','manifest');
      if(has(manifest,'encryption-data'))fail('不支持加密文档');
    }else{
      const types=await xml('[Content_Types].xml','Types');
      if(/macroEnabled|vba|activeX|oleObject/i.test(new XMLSerializer().serializeToString(types)))fail('含活动部件');

      for(const path of paths.filter(k=>/\.rels$/i.test(k))){
        const map=new Map();
        links.set(path,map);
        for(const el of all(await xml(path,'Relationships'),'Relationship')){
          const id=attr(el,'Id'),target=attr(el,'Target'),type=attr(el,'Type');
          if(!id||map.has(id)||!target||!type||!['Internal',null].includes(attr(el,'TargetMode'))||
             /[:\\?#%]|^\/\//.test(target)||/hyperlink|oleObject|externalLink|attachedTemplate|vba|script/i.test(type))fail('含外链或异常关系');
          map.set(id,{target,type});
        }
      }
    }
    function resolve(part,id,kind){
      const dir=part.slice(0,part.lastIndexOf('/')+1);
      const rel=links.get(dir+'_rels/'+part.slice(dir.length)+'.rels')?.get(id);
      if(!rel?.type.endsWith('/'+kind))fail('部件来源不明确');
      const parts=[];
      for(const s of (rel.target.startsWith('/')?rel.target.slice(1):dir+rel.target).split('/')){
        if(s==='..'){if(!parts.pop())fail('部件路径越界');}
        else if(s&&s!=='.')parts.push(s);
      }
      return parts.join('/');
    }
    if(!odf){
      const roots=Array.from(links.get('_rels/.rels')?.values()||[]).filter(r=>r.type.endsWith('/officeDocument'));
      if(roots.length!==1||roots[0].target.replace(/^\//,'')!==(word?'word/document.xml':slides?'ppt/presentation.xml':'xl/workbook.xml'))fail('主文档关系异常');
    }
    const images=[],used=new Set(),media=paths.filter(k=>/\/media\//.test(k));
    let pixels=0,imageSize=0;
    function parseJpegSize(b){
      if(b.length<4||b[0]!==0xff||b[1]!==0xd8)fail('JPEG 文件头异常');
      const v=new DataView(b.buffer,b.byteOffset,b.length);
      let pos=2,w=0,h=0,seenSof=false,seenSos=false;
      while(pos<b.length){
        if(b[pos]!==0xff)fail('JPEG 段标记异常');
        while(pos<b.length&&b[pos]===0xff)pos++;
        if(pos>=b.length)fail('JPEG 截断');
        const marker=b[pos++];
        if(marker===0xd9)break;
        if(marker===0xda){seenSos=true;break;}
        if(marker===0x01||(marker>=0xd0&&marker<=0xd7))continue;
        if(pos+2>b.length)fail('JPEG 段长度截断');
        const len=v.getUint16(pos);
        if(len<2||pos+len>b.length)fail('JPEG 段长度异常');
        if(marker===0xe1&&len>=16&&b[pos+2]===0x45&&b[pos+3]===0x78&&b[pos+4]===0x69&&b[pos+5]===0x66&&b[pos+6]===0x00&&b[pos+7]===0x00){
          const tiff=pos+8,le=b[tiff]===0x49&&b[tiff+1]===0x49,be=b[tiff]===0x4d&&b[tiff+1]===0x4d;
          if(le||be){
            const end=pos+len;
            const u16=o=>v.getUint16(o,le),u32=o=>v.getUint32(o,le);
            if(tiff+8<=end){
              const ifd=tiff+u32(tiff+4);
              if(ifd+2<=end){
                const cnt=u16(ifd);
                for(let i=0;i<cnt&&ifd+2+(i+1)*12<=end;i++){
                  const e=ifd+2+i*12;
                  if(u16(e)===0x0112&&u16(e+2)===3&&u32(e+4)===1&&u16(e+8)!==1)fail('图片方向异常');
                }
              }
            }
          }
        }
        if(marker===0xc0||marker===0xc1||marker===0xc2){
          if(seenSof||len<7)fail('JPEG 帧头异常');
          h=v.getUint16(pos+3);w=v.getUint16(pos+5);seenSof=true;
        }else if(marker>=0xc3&&marker<=0xcf&&marker!==0xc4&&marker!==0xc8&&marker!==0xcc){
          fail('不支持此 JPEG 编码');
        }
        pos+=len;
      }
      if(!seenSof||!seenSos)fail('JPEG 结构不完整');
      let hasEoi=false;
      for(let i=b.length-2;i>=pos;i--){if(b[i]===0xff&&b[i+1]===0xd9){hasEoi=true;break;}}
      if(!hasEoi)fail('JPEG 缺少结束标记');
      return {w,h};
    }
    async function picture(part,drawing){
      const blips=all(drawing,'blip');
      if(blips.length!==1||has(drawing,'anchor sp grpSp xfrmEffect')||
        Array.from(blips[0].children).some(x=>x.localName!=='extLst')||all(drawing,'srcRect').some(e=>e.attributes.length)||
        all(drawing,'xfrm').some(e=>['rot','flipH','flipV'].some(k=>e.hasAttribute(k))))fail('图片裁切、旋转或定位不明确');
      const key=resolve(part,attr(blips[0],'r:embed'),'image');
      if(!/^(word|xl)\/media\/[^/]+\.(?:png|jpe?g)$/i.test(key)||images.length>=24)fail('仅支持最多 24 张内嵌 PNG/JPEG 图片');
      used.add(key);
      const isJpeg=/\.jpe?g$/i.test(key),mime=isJpeg?'image/jpeg':'image/png';
      const b=await read(key),v=new DataView(b.buffer,b.byteOffset,b.length);
      let w=0,h=0;
      if(isJpeg){
        const sz=parseJpegSize(b);w=sz.w;h=sz.h;
      }else{
        if(b.length<33||v.getUint32(0)!==0x89504e47||v.getUint32(4)!==0x0d0a1a0a||v.getUint32(8)!==13||v.getUint32(12)!==0x49484452)fail('PNG 文件头异常');
        w=v.getUint32(16);h=v.getUint32(20);
        for(let i=8;i<b.length;){
          if(i+12>b.length||v.getUint32(i+4)===0x6163544c)fail('动态或损坏图片');
          i+=12+v.getUint32(i);
          if(i>b.length)fail('图片截断');
        }
      }
      if(!w||!h||Math.max(w,h)>2048||(pixels+=w*h)>4000000)fail('图片像素过多');
      const bitmap=await createImageBitmap(new Blob([b],{type:mime}));
      const canvas=document.createElement('canvas');
      try{
        if(bitmap.width!==w||bitmap.height!==h)fail('图片方向异常');
        canvas.width=w;canvas.height=h;
        canvas.getContext('2d').drawImage(bitmap,0,0);
        const src=isJpeg?canvas.toDataURL('image/jpeg',0.92):canvas.toDataURL('image/png');
        const prefix='data:'+mime+';base64,';
        if((imageSize+=src.length)>limit||!src.startsWith(prefix))fail('预览图片过大');
        images.push({src,key});
        return '【原图'+images.length+'】';
      }finally{bitmap.close();canvas.width=0;}
    }
    const rows=[],original=[],answers=new Map();
    let expanded=0,review=false;
    function account(s){
      if(s.length>16000||(expanded+=s.length)>2*limit||/【原图\d+】/.test(s))fail('字段过长、展开过大或含保留图片标记');
      return s;
    }
    function append(q){
      if(rows.length>=DocBank.maxRows)fail('超过 4000 题');
      rows.push(q);
    }
    async function table(records,label,isKey=false){
      const header=records[0]?.cells.map(x=>x.trim());
      if(!header||header.join('').length>1024||records.length<2)fail(label+' 缺少表头或数据');
      if(header.some(x=>/【原图\d+】/.test(x)))fail('表头含图片');
      const csv=records.map(r=>Array.from({length:Math.max(header.length,r.cells.length)},(_,i)=>'"'+(r.cells[i]||'').replace(/"/g,'""')+'"').join(','));
      original.push('—— '+label+' ——',...csv);
      if(isKey){
        const n=header.indexOf('题号'),a=header.indexOf('答案'),e=header.indexOf('解析');
        if(n<0||a<0||header.length!==(e<0?2:3))fail('答案表仅支持题号、答案和可选解析');
        for(const [i,r] of records.entries()){
          if(!i)continue;
          const k=r.cells[n],answer=r.cells[a];
          if(!k?.trim()||k!==k.trim()||!answer?.trim()||answers.has(k)||r.cells.length>header.length||answers.size>=DocBank.maxRows)fail('答案表题号重复或字段异常');
          answers.set(k,{answer,analysis:r.cells[e]||'',source:label+' 第 '+r.index+' 行\n'+csv[0]+'\n'+csv[i]});
        }
        return;
      }
      const parsed=(await DocBank.parseAsync(encode(csv.join('\n')),'sheet.csv',pause)).rows;
      if(parsed.length!==records.length-1)fail('表格行数不一致');
      parsed.forEach((q,i)=>{
        q.line=records[i+1].index;q.officePosition=label+' 第 '+q.line+' 行';
        q.source=csv[0]+'\n'+q.source;
        append(q);
      });
    }
    if(odf||slides){
      review=true;
      function blocks(lines,label){
        if(!lines.some(s=>s.trim()))fail(label+' 没有可读正文');
        const text=lines.join('\n');
        original.push('—— '+label+' ——',text);
        for(const q of DocBank.blocks(text)){
          q.officePosition=label+' 第 '+q.line+' 行';
          append(q);
        }
      }
      if(slides){
        const main='ppt/presentation.xml',pres=await xml(main,'presentation'),seen=new Set();
        const ids=children(child(pres,'sldIdLst'),'sldId');
        for(const id of ids){
          const path=resolve(main,attr(id,'r:id'),'slide');
          if(seen.has(path)||!/^ppt\/slides\/slide\d+\.xml$/.test(path))fail('幻灯片关系异常');
          seen.add(path);
          const slide=await xml(path,'sld'),tree=child(child(slide,'cSld'),'spTree');
          if(!tree||['0','false'].includes(attr(slide,'show'))||has(slide,'timing grpSp pic graphicFrame cxnSp oleObj AlternateContent fld oMath blip audio video')||
            children(tree,'sp').length!==1||all(slide,'txBody').length!==1)fail('仅支持每页单个纯文本框的静态幻灯片');
          const body=all(slide,'txBody')[0];
          if(has(body,'buAutoNum buChar buBlip baseline')||all(slide,'cNvPr').some(e=>e.hasAttribute('hidden'))||
            all(body,'rPr').some(e=>e.hasAttribute('baseline')||e.hasAttribute('strike')))fail('含编号、隐藏或特殊文字');
          const lines=[];
          for(const p of children(body,'p')){
            let s='';
            for(const x of p.children){
              if(x.localName==='br')s+='\n';
              else if(x.localName==='r'&&children(x,'t').length===1)s+=child(x,'t').textContent;
              else if(!['pPr','endParaRPr'].includes(x.localName))fail('特殊幻灯片段落');
            }
            lines.push(...account(s).split(/\r\n?|\n/));
          }
          blocks(lines,'幻灯片 '+seen.size);
        }
        if(paths.some(k=>/^ppt\/slides\/slide\d+\.xml$/.test(k)&&!seen.has(k)))fail('未引用的幻灯片');
      }else{
        const root=await xml('content.xml','document-content'),body=child(child(root,'body'),kind==='odt'?'text':'spreadsheet');
        if(!body||has(root,'script event-listener frame object image tracked-changes a annotation')||
          all(root,'*').some(e=>Array.from(e.attributes).some(a=>['href','formula','number-rows-repeated','number-columns-repeated','number-columns-spanned','number-rows-spanned'].includes(a.localName))))fail('含链接、脚本、公式或复合表格');
        function paragraph(p,depth=0){
          if(depth>32)fail('嵌套过深');
          let s='';
          for(const x of p.childNodes){
            if(x.nodeType===3)s+=account(x.data);
            else if(x.localName==='span')s+=paragraph(x,depth+1);
            else if(x.localName==='tab')s+='\t';
            else if(x.localName==='line-break')s+='\n';
            else if(x.localName==='s'&&!x.attributes.length)s+=' ';
            else fail('不支持的段落对象');
          }
          return s;
        }
        const lines=[];
        for(const x of body.children){
          if(x.localName==='sequence-decls'&&Array.from(x.children).every(e=>e.localName==='sequence-decl'))continue;
          if(['forms','sequence-decls','user-field-decls','variable-decls','calculation-settings','named-expressions'].includes(x.localName)&&!x.children.length)continue;
          if(kind==='odt'){
            if(!['p','h'].includes(x.localName))fail('仅支持 ODT 正文段落');
            const value=paragraph(x);
            if(value.length>16000)fail('段落过长');
            lines.push(...value.split(/\r\n?|\n/));
          }else{
            if(x.localName!=='table')fail('仅支持矩形工作表');
            const records=[],label=attr(x,'table:name');
            if(!label||label.length>120||attr(x,'table:display')==='false')fail('工作表异常');
            for(const r of x.children){
              if(r.localName==='table-column')continue;
              if(r.localName!=='table-row'||r.hasAttribute('table:visibility')||records.length>DocBank.maxRows)fail('工作表行异常');
              const cells=[];
              for(const c of r.children){
                if(c.localName!=='table-cell'||cells.length>=40||!['string',null].includes(attr(c,'office:value-type'))||
                  Array.from(c.children).some(y=>y.localName!=='p')||Array.from(c.attributes).some(a=>a.localName.endsWith('value')))fail('仅支持显示为文字的单元格');
                cells.push(children(c,'p').map(y=>paragraph(y)).join('\n'));
              }
              if(records.length&&cells.length!==records[0].cells.length)fail('表格列数不一致');
              records.push({cells,index:records.length+1});
            }
            await table(records,label);
          }
        }
        if(kind==='odt')blocks(lines,'正文');
      }
    }else if(word){
      review=files.has('word/styles.xml');
      const part='word/document.xml',body=child(await xml(part,'document'),'body');
      if(!body||has(body,'object pict fldSimple instrText del ins hyperlink altChunk sym vanish strike dstrike txbxContent AlternateContent moveFrom moveTo'))fail('正文含域、修订或复杂对象');
      const styles=new Map(),nums=new Map(),abstracts=new Map(),counts=new Map();
      if(files.has('word/styles.xml')){
        for(const s of all(await xml('word/styles.xml','styles'),'style'))styles.set(attr(s,'w:styleId'),s);
      }
      if(files.has('word/numbering.xml')){
        const root=await xml('word/numbering.xml','numbering');
        for(const n of children(root,'abstractNum'))abstracts.set(attr(n,'w:abstractNumId'),n);
        for(const n of children(root,'num'))nums.set(attr(n,'w:numId'),n);
      }
      function prefix(p){
        const props=child(p,'pPr');
        let pr=child(props,'numPr'),style=val(child(props,'pStyle'));
        for(let i=0;style&&!pr;i++){
          if(i>12)fail('样式继承过深');
          const s=styles.get(style);
          pr=child(child(s,'pPr'),'numPr');style=val(child(s,'basedOn'));
        }
        const id=val(child(pr,'numId'));
        if(!pr||id==='0')return '';
        const num=nums.get(id),abs=abstracts.get(val(child(num,'abstractNumId')));
        const level=val(child(pr,'ilvl'))||'0';
        const atLevel=e=>attr(e,'w:ilvl')===level;
        const override=children(num,'lvlOverride').find(atLevel);
        const def=child(override,'lvl')||children(abs,'lvl').find(atLevel);
        const fmt=val(child(def,'numFmt')),pattern=val(child(def,'lvlText'))||'';
        const patMatch=new RegExp('^(?:\\(%'+(+level+1)+'\\)|（%'+(+level+1)+'）|%'+(+level+1)+'([.．、)）]))$').exec(pattern);
        if(!def||!/^[0-8]$/.test(level)||!['decimal','upperLetter','lowerLetter'].includes(fmt)||
          !patMatch||has(def,'lvlRestart'))fail('不支持此自动编号');
        const key=id+'/'+level;
        const n=counts.get(key)??Number(val(child(override,'startOverride'))??val(child(def,'start'))??1);
        if(!Number.isSafeInteger(n)||n<1||n>(fmt==='decimal'?999999:26))fail('编号范围异常');
        counts.set(key,n+1);
        for(let i=+level+1;i<=8;i++)counts.delete(id+'/'+i);
        review=true;
        const label=fmt==='decimal'?n:String.fromCharCode((fmt==='lowerLetter'?96:64)+n);
        if(pattern.startsWith('('))return '('+label+') ';
        if(pattern.startsWith('（'))return '（'+label+'） ';
        return label+patMatch[1]+' ';
      }
      function math(el,depth=0){
        if(depth>16)fail('公式嵌套过深');
        const k=el.localName;
        if(k==='t')return el.textContent;
        if(['rPr','ctrlPr','oMathParaPr','radPr'].includes(k))return '';
        if(['oMath','oMathPara','r','e','num','den','sup','sub','deg'].includes(k))
          return Array.from(el.children,x=>math(x,depth+1)).join('');
        if(k==='sSubSup'){
          if(!child(el,'e')||!child(el,'sub')||!child(el,'sup')||has(el,'type'))fail('复杂公式需转写');
          return '('+math(child(el,'e'),depth+1)+')_('+math(child(el,'sub'),depth+1)+')^('+math(child(el,'sup'),depth+1)+')';
        }
        if(k==='rad'){
          if(!child(el,'e')||has(el,'type'))fail('复杂公式需转写');
          const radPr=child(el,'radPr'),degHide=child(radPr,'degHide');
          const hideVal=attr(degHide,'m:val')??attr(degHide,'val')??val(degHide);
          const hidden=Boolean(degHide)&&!['0','false'].includes(String(hideVal||'1').toLowerCase());
          const degText=!hidden&&child(el,'deg')?math(child(el,'deg'),depth+1).trim():'';
          const body=math(child(el,'e'),depth+1);
          return degText?'root('+degText+','+body+')':'√('+body+')';
        }
        const pair={f:['num','/','den'],sSup:['e','^','sup'],sSub:['e','_','sub']}[k];
        if(!Array.isArray(pair)||!child(el,pair[0])||!child(el,pair[2])||has(el,'type'))fail('复杂公式需转写');
        return '('+math(child(el,pair[0]),depth+1)+')'+pair[1]+'('+math(child(el,pair[2]),depth+1)+')';
      }
      async function paragraph(p){
        let s=prefix(p);
        for(const el of p.children){
          if(['pPr','proofErr','bookmarkStart','bookmarkEnd'].includes(el.localName))continue;
          if(['oMath','oMathPara'].includes(el.localName)){
            review=true;
            const formula=math(el);
            if(!formula.trim())fail('空公式');
            s+=account(formula);continue;
          }
          if(el.localName!=='r')fail('段落含复杂排版');
          let run='';
          for(const x of el.children){
            if(['rPr','lastRenderedPageBreak'].includes(x.localName))continue;
            if(x.localName==='t')run+=account(x.textContent);
            else if(x.localName==='tab')run+='\t';
            else if(['br','cr'].includes(x.localName))run+='\n';
            else if(x.localName==='drawing')run+=await picture(part,x);
            else fail('存在未支持的文字或图形');
          }
          const pos=val(child(child(el,'rPr'),'vertAlign'));
          if(pos&&pos!=='baseline'){
            if(!['superscript','subscript'].includes(pos))fail('上下标异常');
            review=true;run=(pos==='superscript'?'^':'_')+'('+run+')';
          }
          s+=run;
        }
        return s;
      }
      let lines=[],positions=[],pno=0,tno=0;
      function flush(){
        const text=lines.join('\n');
        if(text.trim()){
          original.push(text);
          for(const q of DocBank.blocks(text)){
            q.officePosition='第 '+positions[q.line-1]+' 段';
            append(q);
          }
        }
        lines=[];positions=[];
      }
      for(const el of body.children){
        if(el.localName==='sectPr')continue;
        if(el.localName==='p'){
          if(!(pno++%128))await pause('读取 Word · 第 '+pno+' 段');
          for(const s of (await paragraph(el)).split(/\r\n?|\n/)){lines.push(s);positions.push(pno);}
        }else if(el.localName==='tbl'){
          flush();review=true;
          if(has(el,'tbl vMerge hMerge gridSpan gridBefore gridAfter')||Array.from(el.children).some(x=>!['tblPr','tblGrid','tr'].includes(x.localName)))fail('复杂或合并 Word 表格');
          const records=[];
          for(const tr of children(el,'tr')){
            if(records.length>DocBank.maxRows)fail('表格行数过多');
            if(!(records.length%64))await pause('读取 Word 表格 · '+records.length+' 行');
            const cells=[];
            if(Array.from(tr.children).some(x=>!['trPr','tblPrEx','tc'].includes(x.localName)))fail('复杂表格行');
            for(const tc of children(tr,'tc')){
              if(cells.length>=40)fail('表格超过 40 列');
              const parts=[];
              for(const x of tc.children){
                if(x.localName==='tcPr')continue;
                if(x.localName!=='p')fail('复杂表格单元格');
                parts.push(await paragraph(x));
              }
              cells.push(parts.join('\n'));
            }
            records.push({index:records.length+1,cells});
          }
          await table(records,'表 '+(++tno));
        }else fail('未支持的正文结构');
      }
      flush();
    }else{
      const part='xl/workbook.xml',book=await xml(part,'workbook'),sheets=all(book,'sheet');
      const visited=new Set(),names=new Set();
      if(!sheets.length||sheets.length>16)fail('需 1–16 张工作表');
      review=sheets.length>1;
      function stringValue(el){
        if(!el||!el.children.length||has(el,'vertAlign strike rPh phoneticPr'))fail('特殊字符串需转写');
        let s='';
        for(const x of el.children){
          if(x.localName==='t')s+=x.textContent;
          else if(x.localName==='r'&&children(x,'t').length===1){
            review=true;s+=child(x,'t').textContent;
          }else fail('富文本结构异常');
        }
        if(/_x[0-9a-f]{4}_/i.test(s))fail('包含特殊转义');
        return s;
      }
      const shared=files.has('xl/sharedStrings.xml')?children(await xml('xl/sharedStrings.xml','sst'),'si').map(stringValue):[];
      review=review||files.has('xl/styles.xml');
      const formats=files.has('xl/styles.xml')?children(child(await xml('xl/styles.xml','styleSheet'),'cellXfs'),'xf'):[];
      function coord(ref){
        const m=/^([A-Z]{1,2})([1-9]\d{0,6})$/.exec(ref);
        if(!m)fail('单元格定位异常');
        const col=[...m[1]].reduce((n,k)=>n*26+k.charCodeAt(0)-64,0);
        if(col>40||+m[2]>1048576)fail('超过工作表范围或 40 列');
        return [col-1,+m[2]];
      }
      for(const meta of sheets){
        const path=resolve(part,attr(meta,'r:id'),'worksheet'),label=attr(meta,'name');
        if(!/^xl\/worksheets\/[^/]+\.xml$/.test(path)||visited.has(path)||!label||label.length>31||names.has(label.toLowerCase())||
          ![null,'visible'].includes(attr(meta,'state')))fail('隐藏或重复工作表');
        visited.add(path);names.add(label.toLowerCase());
        const sheet=await xml(path,'worksheet');
        if(has(sheet,'oleObjects scenarios dataConsolidate hyperlink oleObject legacyDrawing picture controls AlternateContent')||
          all(sheet,'col').some(c=>['1','true'].includes(attr(c,'hidden')))||['1','true'].includes(attr(child(sheet,'sheetFormatPr'),'zeroHeight')))fail('隐藏列、链接或复杂对象');
        const records=[],byRow=new Map(),formulas=[];
        let prev=0;
        for(const row of all(sheet,'row')){
          const index=Number(attr(row,'r')),cells=[];
          if(!Number.isSafeInteger(index)||index<=prev||['1','true'].includes(attr(row,'hidden')))fail('行号异常或隐藏行');
          if(!(byRow.size%64))await pause('读取表格 · 第 '+index+' 行');
          prev=index;
          for(const c of row.children){
            const [col,r]=coord(attr(c,'r'));
            if(r!==index||col<cells.length||c.localName!=='c')fail('单元格重复或错位');
            const type=attr(c,'t'),v=child(c,'v')?.textContent,f=child(c,'f');
            let s='';
            if(f){
              if(type&&type!=='n'||children(c,'f').length!==1||f.attributes.length||!f.textContent||!/^[\d. +*/^()%-]+$/.test(f.textContent))fail('仅支持常量算式文本');
              s='='+f.textContent;review=true;formulas.push([index,col]);
            }else if(type==='inlineStr')s=stringValue(child(c,'is'));
            else if(type==='s'&&/^\d+$/.test(v)&&shared[+v]!==undefined)s=shared[+v];
            else if(!type||type==='n'){
              if(v&&(!/^-?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?$/.test(v)||+attr(c,'s')!==0&&attr(formats[+attr(c,'s')],'numFmtId')!=='0'))fail('请将带格式数值转为文本');
              s=v??'';
              if(s)review=true;
            }else fail('特殊单元格需转写');
            cells[col]=account(s);
          }
          if(cells.some(Boolean)){
            const record={cells,index};records.push(record);byRow.set(index,record);
            if(records.length>DocBank.maxRows+2)fail('工作表过大');
          }
        }
        const merges=all(sheet,'mergeCell');
        if(merges.length>500)fail('合并区域过多');
        for(const m of merges){
          const refs=attr(m,'ref')?.split(':');
          if(refs?.length!==2)fail('合并范围异常');
          const [a,i]=coord(refs[0]),[b,j]=coord(refs[1]);
          const first=records[0],value=byRow.get(i)?.cells[a];
          if(!value||j-i>500)fail('合并区域异常');
          review=true;
          if(i===j&&i===first.index&&a===0&&b>a&&first.cells.filter(Boolean).length===1&&records[1]?.cells.some(s=>/^(题干|题目|question|stem)$/i.test(s))){
            original.push(label+' 第 '+i+' 行标题 '+value);
            records.shift();byRow.delete(i);
          }else if(i>first.index&&a===b&&j>i&&/^(章节|chapter)$/i.test(first.cells[a])){
            original.push(label+' 章节合并 '+attr(m,'ref'));
            for(let r=i+1;r<=j;r++){
              const cells=byRow.get(r)?.cells;
              if(!cells||cells[a])fail('合并章节缺行或重叠');
              cells[a]=account(value);
            }
          }else fail('仅支持合并标题和纵向章节');
        }
        const contentColumn=(index,col)=>index>records[0]?.index&&byRow.has(index)&&
          /^(题干|题目|question|stem|解析|答案解析|analysis|explanation|(?:选项|option\s*)?[a-z])$/i.test(records[0].cells[col]?.trim());
        if(formulas.some(([i,c])=>!contentColumn(i,c)))fail('公式不能作为题号、标题或答案');
        for(const el of all(sheet,'drawing')){
          const key=resolve(path,attr(el,'r:id'),'drawing');
          if(!/^xl\/drawings\/[^/]+\.xml$/.test(key))fail('图形来源不明');
          const drawing=await xml(key,'wsDr');
          for(const anchor of drawing.children){
            const from=child(anchor,'from'),i=Number(child(from,'row')?.textContent)+1,col=Number(child(from,'col')?.textContent);
            if(!['oneCellAnchor','twoCellAnchor'].includes(anchor.localName)||!child(anchor,'pic')||!contentColumn(i,col))fail('图形锚点无法对应题目');
            const cells=byRow.get(i).cells;
            cells[col]=(cells[col]||'')+await picture(key,anchor);
          }
        }
        if(records.length)await table(records,label,/^(答案|答案表|参考答案|answers?)$/i.test(label));
        else if(all(sheet,'c').length)fail(label+' 无有效数据');
      }
      if(paths.some(k=>/^xl\/worksheets\/[^/]+\.xml$/.test(k)&&!visited.has(k)))fail('存在未引用工作表');
      if(answers.size){
        const matched=new Set();
        for(const q of rows){
          const entry=answers.get(q.number);
          if(!entry)continue;
          if(matched.has(q.number)||q.answer&&q.answer!==entry.answer||q.analysis&&entry.analysis&&q.analysis!==entry.analysis)fail('答案表题号不唯一或内容冲突');
          matched.add(q.number);
          q.answer=entry.answer;q.analysis=q.analysis||entry.analysis;
          q.source+='\n'+entry.source;
        }
        if(matched.size!==answers.size)fail('答案表含未匹配题号');
      }
    }
    if(!rows.length)fail('未找到题目');
    if(media.some(k=>!used.has(k)))fail('存在无法定位的图片');
    const originalText=original.join('\n');
    const refs=rows.flatMap(q=>[q.stem,q.analysis,...q.options.map(o=>o.text)])
      .flatMap(s=>s.match(/【原图\d+】/g)||[]);
    if(refs.length!==images.length||new Set(refs).size!==images.length)fail('图片未能唯一对应题干、选项或解析');
    for(const q of rows){
      if(slides||odf)q.flags.push('请核对正文顺序、样式与公式，图片和版式不转写');
      else if(review||images.length)q.flags.push('请核对编号、表格、图片与公式（算式仅转写，不计算）');
    }
    const draft={version:1,stableBankId:DocBank.blank().id,name:name.replace(/\.[^.]+$/,''),file:name,
      original:originalText,rows,images,location:kind.toUpperCase()};
    let binary='';
    for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    draft.archive=btoa(binary);
    return draft;
  }
// [分片→shell_importer.js] 本地网页、RTF 和 Aiken 纯文本转写｜只改分片；改完 npm run build:parts
  async function richDocument(bytes,name,pause){
    const kind=name.split('.').pop().toLowerCase();
    const reject=()=>{throw Error('含不支持的格式、对象或外链，请在本机另存为 UTF-8 纯文本');};
    if(bytes.length>DocBank.limit)reject();
    let raw;
    try{raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
    catch{throw Error('请在本机另存为 UTF-8 文本或 Unicode RTF');}
    if(/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(raw))reject();
    if(kind==='aiken'){
      let breaks=0;
      for(const c of raw)if((c==='\n'||c==='\r')&&++breaks>96000)reject();
      const rows=[],lines=raw.split(/\r\n?|\n/);
      if(lines.length>48000)reject();
      for(let i=0;i<lines.length;){
        if(!lines[i].trim()){i++;continue;}
        const start=i,q=DocBank.blank('',i+1);
        const m=lines[i++].match(/^(?:(\d+)[.)]\s+)?(.+)$/);
        q.number=m[1]||'';q.stem=m[2];q.type='single';
        while(i<lines.length){
          const opt=lines[i].match(/^([A-Z])[.)]\s+(.+)$/);
          if(!opt)break;
          if(q.options.length>=26)reject();
          q.options.push({key:opt[1],text:opt[2]});i++;
        }
        const answer=lines[i]?.match(/^ANSWER:\s*([A-Z])\s*$/);
        if(answer){q.answer=answer[1];i++;}
        if(q.options.length<2||!answer&&lines[i]?.trim()||rows.length>=DocBank.maxRows)reject();
        q.source=lines.slice(start,i).join('\n');
        q.flags.push('请核对 Aiken 题目、选项和答案');
        rows.push(q);
        if(rows.length%128===0)await pause('读取 Aiken · '+rows.length+' 题');
      }
      if(!rows.length)reject();
      return {version:1,stableBankId:DocBank.blank().id,name:name.slice(0,-6),file:name,original:new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes),rows,location:'Aiken'};
    }
    const text=kind==='rtf'?rtfText(raw):htmlText(raw);
    if(!text.trim())reject();
    const doc=await DocBank.parseAsync(new TextEncoder().encode(text),name,pause);
    doc.location=kind.toUpperCase()+' 转写';
    for(const q of doc.rows)q.flags.unshift('请对照原件核对转写行、题号、公式及答案');
    return retainDocument(doc,bytes);

    // Never create an HTML document or hand source markup to the browser.
    function htmlText(input){
      const stack=[],pieces=[];
      const entities={lt:'<',gt:'>',amp:'&',quot:'"',apos:"'",nbsp:' ',times:'×',divide:'÷',minus:'−',sup2:'²',sup3:'³'};
      let count=0;
      const token=/<[^<>]{1,2048}>|[^<]+/gy;
      for(let i=0;i<input.length;){
        const m=token.exec(input);
        if(!m||++count>180000)reject();
        i=token.lastIndex;
        const s=m[0];
        if(s[0]!=='<'){
          if(stack.includes('head')||stack.includes('title'))continue;
          pieces.push((stack.includes('pre')?s:s.replace(/[\t\r\n ]+/g,' ')).replace(/&(#x[\da-fA-F]+|#\d+|\w+);/g,(_,k)=>{
            if(Object.hasOwn(entities,k))return entities[k];
            if(!k.startsWith('#'))reject();
            const n=Number(k.slice(1).replace(/^x/,'0x'));
            if(!Number.isInteger(n)||n<32||n>0x10ffff||n>=0xd800&&n<=0xdfff)reject();
            return String.fromCodePoint(n);
          }));
          continue;
        }
        if(/^<!doctype\s+html\s*>$/i.test(s)||/^<meta\s+charset=["']?utf-8["']?\s*\/?>$/i.test(s))continue;
        const tag=s.match(/^<(\/?)(html|head|title|body|main|article|section|p|div|br|pre|span|b|strong|em|i|u|sub|sup|h[1-6])\b([^>]*)>$/i);
        if(!tag)reject();
        const k=tag[2].toLowerCase(),closing=!!tag[1];
        let attrs=tag[3].trim();
        if(k==='br'&&!closing&&(!attrs||attrs==='/')){pieces.push('\n');continue;}
        if(closing){
          if(attrs||stack.pop()!==k)reject();
        }else{
          while(attrs){
            const a=attrs.match(/^(?:lang|class|id)\s*=\s*(?:"[^"]*"|'[^']*')\s*/i);
            if(!a)reject();
            attrs=attrs.slice(a[0].length);
          }
          if(stack.push(k)>64)reject();
        }
        if(/^(body|main|article|section|p|div|pre|h\d)$/.test(k))pieces.push('\n');
        if(k==='sup'||k==='sub')pieces.push(closing?')':k==='sup'?'^(':'_(');
      }
      if(stack.length)reject();
      const joined=pieces.join('');
      let lines=0;
      for(const c of joined)if(c==='\n'&&++lines>96000)reject();
      return joined.split('\n').map(s=>s.trim()).filter(Boolean).join('\n');
    }

    function rtfText(input){
      if(!/^\{\\rtf1(?!\d)/.test(input)||/[^\x00-\x7f]/.test(input))reject();
      const parts=[],stack=[];
      let skip=false,uc=1,fallback=0,encoding='windows-1252',count=0;
      const token=/[{}]|\\(?:[a-zA-Z]+(?:-?\d+)? ?|(?:'[\da-fA-F]{2})(?:\\'[\da-fA-F]{2})*|[\\{}~])|[^{}\\\r\n]+|[\r\n]+/gy;
      for(let i=0;i<input.length;){
        const m=token.exec(input);
        if(!m||++count>240000)reject();
        i=token.lastIndex;
        const s=m[0];
        if(/^[\r\n]/.test(s))continue;
        if(s==='{'){
          if(fallback||stack.push({uc,skip})>64)reject();
        }else if(s==='}'){
          if(!stack.length||fallback)reject();
          ({uc,skip}=stack.pop());
          if(!stack.length&&input.slice(i).trim())reject();
        }else if(!stack.length)reject();
        else if(s[0]!=='\\'){
          if(!skip)parts.push(s.slice(fallback));
          fallback=Math.max(0,fallback-s.length);
        }else if(s[1]==="'"){
          const data=Uint8Array.from(s.match(/[\da-fA-F]{2}/g),v=>parseInt(v,16));
          if(!skip)parts.push(new TextDecoder(encoding,{fatal:true}).decode(data.slice(fallback)));
          fallback=Math.max(0,fallback-data.length);
        }else if(s.length===2&&'\\{}~'.includes(s[1])){
          if(fallback)fallback--;else if(!skip)parts.push(s[1]==='~'?' ':s[1]);
        }else{
          const [,key,arg]=s.match(/^\\([a-zA-Z]+)(-?\d+)?/),n=Number(arg);
          if(fallback)reject();
          if(['fonttbl','colortbl','stylesheet','info'].includes(key))skip=true;
          else if(skip)continue;
          else if(key==='ansicpg'&&[936,1252].includes(n))encoding=n===936?'gbk':'windows-1252';
          else if(key==='uc'&&(n===0||n===1))uc=n;
          else if(key==='u'&&n>=-32768&&n<=65535&&(n<0||n>=32)){parts.push(String.fromCharCode(n));fallback=uc;}
          else if(key==='par'||key==='line')parts.push('\n');
          else if(key==='tab')parts.push('\t');
          else if(!/^(rtf|ansi|deff|deflang|viewkind|pard|plain|f|fs|b|i|ul|ulnone|cf|lang|sa|sb|ql|qc|qr|fi|li|ri|sl|slmult)$/.test(key))reject();
        }
      }
      const output=parts.join('');
      if(stack.length||/[\ud800-\udfff]/u.test(output))reject();
      return output;
    }
  }
// [分片→shell_importer.js] PDF 提取文字或进入转录与可选 OCR，保留原件，逐题复核｜只改分片；改完 npm run build:parts
  function loadLocalText(url){
    return new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();
      xhr.open('GET',url);
      xhr.onload=()=>{
        if(xhr.status===0||xhr.status===200)resolve(xhr.responseText);
        else reject(Error('无法读取本地 PDF 组件 '+url));
      };
      xhr.onerror=()=>reject(Error('无法读取本地 PDF 组件 '+url));
      xhr.send();
    });
  }
  async function createPdfWorker(){
    if(location.protocol!=='file:')return {worker:new Worker('./pdf_reader.js',{type:'module'}),cleanup(){}};
    const urls=[];
    const cleanup=()=>{while(urls.length){try{URL.revokeObjectURL(urls.pop());}catch{}}};
    try{
      const [core,workerSrc,maps,reader]=await Promise.all([
        loadLocalText('./pdf_core.js'),
        loadLocalText('./pdf_worker.js'),
        loadLocalText('./pdf_maps.js'),
        loadLocalText('./pdf_reader.js')
      ]);
      const mk=src=>{const u=URL.createObjectURL(new Blob([src],{type:'text/javascript'}));urls.push(u);return u;};
      const coreUrl=mk(core),workerUrl=mk(workerSrc),mapsUrl=mk(maps);
      const patched=reader
        .replace(/(['"])\.\/pdf_core\.js\1/g,JSON.stringify(coreUrl))
        .replace(/(['"])\.\/pdf_worker\.js\1/g,JSON.stringify(workerUrl))
        .replace(/(['"])\.\/pdf_maps\.js\1/g,JSON.stringify(mapsUrl));
      const readerUrl=mk(patched);
      return {worker:new Worker(readerUrl,{type:'module'}),cleanup};
    }catch(e){
      cleanup();
      throw e;
    }
  }
  async function pdfDocument(bytes,name){
    if(new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-')throw Error('文件不是 PDF');
    const dialog=document.createElement('dialog');
    dialog.className='revision-preview';
    dialog.innerHTML='<header><h3>正在本机读取 PDF…</h3><button>取消</button></header>';
    document.body.append(dialog);
    let worker,pdfW,timer,result;
    try{
      dialog.showModal();
      pdfW=await createPdfWorker();
      worker=pdfW.worker;
      result=await new Promise((resolve,reject)=>{
        dialog.oncancel=dialog.querySelector('button').onclick=()=>reject(Error('已取消 PDF 导入'));
        timer=setTimeout(()=>reject(Error('PDF 解析超时，请拆分或转录')),60000);
        worker.onerror=()=>reject(Error('本地 PDF 引擎不可用，请更新离线资源或转为 TXT'));
        worker.onmessage=({data})=>{if(data.page)dialog.querySelector('h3').textContent='读取 PDF · '+data.page+' / '+data.total+' 页';else if(data.error)reject(Error(data.error));else if(data.lines||data.manual)resolve(data);};
        worker.postMessage(bytes);
      });
    }finally{clearTimeout(timer);worker?.terminate();pdfW?.cleanup();dialog.remove();}
    if(result.manual)return transcriptionDraft(bytes,name,result.manual);
    const {lines,starts}=result;
    const doc=DocBank.parse(new TextEncoder().encode(lines.join('\n')),name);
    doc.pageStarts=starts;
    doc.location='PDF 提取文字';
    const at=i=>{
      let page=0;
      while(starts[page+1]<=i)page++;
      return '第 '+(page+1)+' 页 '+(i-starts[page]+1)+' 行';
    };
    for(const q of doc.rows){
      const i=q.line-1;
      q.pdfPosition=at(i);
      q.flags.unshift('请对照 PDF 核实字形、顺序和答案，图表、公式或扫描内容可能缺失');
    }
    return retainDocument(doc,bytes);
  }

  // The manual draft never decodes images or embeds an active PDF viewer.
  function transcriptionDraft(bytes,name,reason){
    if(!reason){
      const sig=String.fromCharCode(...bytes.subarray(0,12));
      const valid=/\.tiff?$/i.test(name)?(sig.startsWith('II\x2a\x00')||sig.startsWith('MM\x00\x2a')):
        /\.png$/i.test(name)?sig.startsWith('\x89PNG\r\n\x1a\n'):
        /\.webp$/i.test(name)?sig.startsWith('RIFF')&&sig.slice(8)==='WEBP':sig.startsWith('\xff\xd8\xff');
      if(!valid)throw Error('图片文件头不匹配，未执行 OCR');
      reason='图片仅保留原件。';
    }
    const original=reason+'可选本机 OCR，需选择 local.qsocr（8.33 MiB）。请在本机对照原件逐题手填，核对图表、选项和答案。';
    const q=DocBank.blank(original);
    q.options=[{key:'A',text:''},{key:'B',text:''}];
    q.flags.push('已对照原件手动转录');
    return retainDocument({version:1,stableBankId:DocBank.blank().id,name:name.replace(/\.[^.]+$/,''),
      file:name,original,rows:[q],location:'手动转录',transcription:true},bytes);
  }
  function retainDocument(doc,bytes){
    let binary='';
    for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    doc.archive=btoa(binary);
    return doc;
  }
// [分片→shell_importer.js] 可选本机 OCR，独立工作线程与逐页原图校对｜只改分片；改完 npm run build:parts
  let localOcrPack;
  async function readOcrPack(file){
    const bad='请选择匹配的 local.qsocr 识别包，校验未通过';
    if(file.size!==8736984)throw Error(bad);
    const bytes=new Uint8Array(await file.arrayBuffer());
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    if(hash!=='44f161668abbd3ede7ebd2ecd2b965bf8d2f80ef47937f30fe75be91751a8a13')throw Error(bad);
    return bytes;
  }
  // Classic, single-IFD TIFF. Accept only byte-aligned uncompressed chunky strips.
  function readScanTiff(v){
    const le=v.getUint8(0)===73,u16=i=>v.getUint16(i,le),u32=i=>v.getUint32(i,le);
    const fail=()=>{throw Error('仅识别单页未压缩 8 位灰度或 RGB TIFF，请逐页转为 PNG');};
    const offset=u32(4),count=u16(offset),tags=new Map();
    if(count>128||u32(offset+2+count*12))fail();
    for(let j=0;j<count;j++){
      const i=offset+2+j*12,tag=u16(i),type=u16(i+2),n=u32(i+4);
      if([330,322,323,324,325,338].includes(tag))fail();
      if(![256,257,258,259,262,266,273,274,277,278,279,284,317,339].includes(tag))continue;
      if(tags.has(tag)||![3,4].includes(type)||!n||n>5000)fail();
      const step=type===3?2:4,start=step*n<=4?i+8:u32(i+8);
      tags.set(tag,Array.from({length:n},(_,k)=>(step===2?u16:u32)(start+k*step)));
    }
    const val=(key,def)=>tags.get(key)?.[0]??def;
    const w=val(256),h=val(257),channels=val(277,1),photo=val(262),rows=val(278,h);
    const offsets=tags.get(273),sizes=tags.get(279),bits=tags.get(258);
    if(!w||!h||!rows||Math.max(w,h)>5000||w*h>4000000||bits?.length!==channels||bits.some(n=>n!==8)||
      !(channels===1&&[0,1].includes(photo)||channels===3&&photo===2)||
      [259,266,274,284,317,339].some(k=>tags.get(k)?.some(n=>n!==1))||
      offsets?.length!==Math.ceil(h/rows)||sizes?.length!==offsets.length)fail();
    const canvas=new OffscreenCanvas(w,h),ctx=canvas.getContext('2d'),img=ctx.createImageData(w,h);
    let pos=0;
    offsets.forEach((start,i)=>{
      if(sizes[i]!==Math.min(rows,h-i*rows)*w*channels||start+sizes[i]>v.byteLength)fail();
      for(let j=start;j<start+sizes[i];j+=channels){
        for(let k=0;k<3;k++)img.data[pos++]=photo===0?255-v.getUint8(j):v.getUint8(j+k%channels);
        img.data[pos++]=255;
      }
    });
    ctx.putImageData(img,0,0);
    return canvas.convertToBlob();
  }
  async function scanImage(bytes,name){
    const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    if(/\.tiff?$/i.test(name))return readScanTiff(v);
    let w,h;
    if(/\.png$/i.test(name)){
      w=v.getUint32(16);h=v.getUint32(20);
      for(let i=8;i+8<=bytes.length;i+=12+v.getUint32(i)){
        if(v.getUint32(i+4)===0x6163544c)throw Error('请拆分动画图片');
        if(v.getUint32(i+4)===0x49444154)break;
      }
    }else if(/\.webp$/i.test(name)){
      switch(v.getUint32(12)){
        case 0x56503820:w=v.getUint16(26,true)&16383;h=v.getUint16(28,true)&16383;break;
        case 0x5650384c:w=(v.getUint32(21,true)&16383)+1;h=((v.getUint32(21,true)>>>14)&16383)+1;break;
        default:throw Error('请将动画或扩展 WebP 转为单张 PNG');
      }
    }else{
      for(let i=2;i+9<bytes.length&&bytes[i]===255;i+=2+v.getUint16(i+2)){
        if([192,193,194].includes(bytes[i+1])){h=v.getUint16(i+5);w=v.getUint16(i+7);break;}
        if(bytes[i+1]===218)break;
      }
    }
    if(!w||!h||w*h>4000000||Math.max(w,h)>5000)throw Error('需要单张有效图片，最多 400 万像素，长边最多 5000');
    const bitmap=await createImageBitmap(new Blob([bytes]));
    try{
      if(bitmap.width*bitmap.height!==w*h)throw Error('图像尺寸不匹配');
      const canvas=new OffscreenCanvas(bitmap.width,bitmap.height),ctx=canvas.getContext('2d');
      ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0);
      return canvas.convertToBlob();
    }finally{bitmap.close();}
  }

  function offerScan(dlg,doc,dirty,finish){
    const button=document.createElement('button'),file=document.createElement('input');
    file.type='file';file.accept='.qsocr';file.hidden=true;
    button.textContent=localOcrPack?'本机识别':'选择本机 OCR 包';
    dlg.querySelector('details').prepend(button,file);
    const status=dlg.querySelector('[role=status]');
    button.onclick=()=>localOcrPack?start():file.click();
    file.onchange=()=>{if(file.files.length)start(file.files[0]);};
    async function start(selected){
      file.value='';
      if(dirty()){status.textContent='已有手动修改，请重新打开原件后再识别';return;}
      let worker,workerUrl,timer,stop;
      dlg.addEventListener('close',()=>stop(),{once:true});
      const cancel=dlg.querySelector('[data-act=close]'),leave=cancel.onclick;
      const abort=new Promise((_,reject)=>{stop=()=>reject(Error('已取消识别'));});
      function timeout(){clearTimeout(timer);timer=setTimeout(()=>stop(),60000);}
      const locks=dlg.querySelectorAll('nav,section,footer,[name=name]');
      locks.forEach(el=>el.inert=true);
      cancel.textContent='停止识别';cancel.onclick=stop;
      const escape=dlg.oncancel;
      dlg.oncancel=e=>{e.preventDefault();stop();};
      const request=(data,progress)=>new Promise((resolve,reject)=>{
        if(cancel.onclick!==stop||!dlg.open)return reject(Error('已取消'));
        timeout();
        worker.onerror=()=>reject(Error('识别线程不可用，请转录'));
        worker.onmessage=({data:d})=>{
          if(data.scan&&!d.lines&&!d.error&&!d.manual)return;
          if(d.error||d.status==='reject')reject(Error(d.error||'无法识别，请转录'));
          else if(d.status==='progress'){if(progress)progress(d.data);}
          else resolve(d.status==='resolve'?d.data:d);
        };
        worker.postMessage(data);
      });
      async function recognize(){
        status.textContent='正在校验本机引擎与中英文模型…';
        if(selected){
          const verified=await readOcrPack(selected);
          if(cancel.onclick!==stop||!dlg.open)return;
          localOcrPack=verified;
          button.textContent='本机识别';
        }
        const pack=localOcrPack,bytes=Uint8Array.from(atob(doc.archive),c=>c.charCodeAt(0));
        let pages,pdfW;
        if(/\.pdf$/i.test(doc.file)){
          pdfW=await createPdfWorker();
          worker=pdfW.worker;
          try{
            pages=await request({scan:true,bytes});
          }finally{
            worker?.terminate();worker=null;pdfW?.cleanup();pdfW=null;
          }
          if(!pages.images?.length)throw Error('未找到可靠扫描页，请手动转录');
        }else pages={lines:[''],starts:[0],images:[{page:1,blob:await scanImage(bytes,doc.file)}]};
        if(!dlg.open||cancel.onclick!==stop)return;
        workerUrl=URL.createObjectURL(new Blob(['const localFetch=self.fetch.bind(self);self.importScripts=()=>{throw Error("Offline only")};self.fetch=(url,...args)=>String(url).startsWith("data:")?localFetch(url,...args):Promise.reject(Error("Offline only"));\n',
          pack.subarray(0,3954181),'\n',pack.subarray(3954181,4065343)],{type:'text/javascript'}));
        worker=new Worker(workerUrl);
        let id=0;
        const job=(action,payload,progress)=>request({workerId:'ocr',jobId:String(++id),action,payload},progress);
        await job('load',{options:{lstmOnly:true}});
        await job('loadLanguage',{langs:[{code:'chi_sim',data:pack.slice(4065343,5784111)},
          {code:'eng',data:pack.slice(5784111)}],options:{cacheMethod:'none'}});
        await job('initialize',{langs:'chi_sim+eng',oem:1,config:{tessedit_pageseg_mode:'6'}});
        const scanPages=[],lines=[],starts=[];
        for(let i=0;i<pages.starts.length;i++){
          starts.push(lines.length);
          const src=pages.images.find(x=>x.page===i+1);
          if(!src){lines.push(...pages.lines.slice(pages.starts[i],pages.starts[i+1]));continue;}
          const label='本机识别第 '+(i+1)+' / '+pages.starts.length+' 页';
          status.textContent=label;
          if(src.blob.size>2500000)throw Error('对照图过大，请裁剪或拆分');
          const image=new Uint8Array(await src.blob.arrayBuffer());
          const data=await job('recognize',{image,options:{},output:{blocks:true,text:true}},
            d=>{if(d.status==='recognizing text')status.textContent=label+' · '+Math.round(d.progress*100)+'%';});
          const regions=[];
          for(const block of data.blocks||[])for(const para of block.paragraphs)for(const line of para.lines){
            const text=line.text.trim();
            if(!text)continue;
            regions.push({bbox:line.bbox,confidence:Math.round(line.confidence),text});
            lines.push(text.replace(/([\u3400-\u9fff]) +(?=[\u3400-\u9fff])/g,'$1').replace(/^(答\s*案|解\s*析)\s*[:：]/,(_,k)=>k.replace(/\s/g,'')+'：').replace(/^([A-Z]|\d+)\s+([.．、)）])/,'$1$2'));
          }
          if(!regions.length)throw Error(label+' 未读出文字，请整份转录');
          const png=await new Promise((resolve,reject)=>{
            const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('无法保留对照图'));reader.readAsDataURL(src.blob);
          });
          scanPages.push({page:i+1,regions,png});
        }
        const result=DocBank.parse(new TextEncoder().encode(lines.join('\n')),doc.file);
        Object.assign(result,{pageStarts:starts,location:'本机 OCR',scanPages,archive:doc.archive});
        result.rows.forEach((q,i)=>{
          const page=starts.filter(n=>n<q.line).length;
          q.pdfPosition='第 '+page+' 页 '+(q.line-starts[page-1])+' 行';
          q.fromPage=i?page:1;
          q.toPage=starts.filter(n=>n<(result.rows[i+1]?.line??Infinity)-1).length;
          q.flags.unshift('请逐页核对漏字、公式、版面顺序、选项和答案');
          if(scanPages.some(s=>s.page>=q.fromPage&&s.page<=q.toPage&&s.regions.some(r=>r.confidence<85)))
            q.flags.push('所在页含低置信度行（⚠）');
        });
        if(new Blob([JSON.stringify(result)]).size>5*DocBank.MiB)throw Error('对照图过大，请拆分文件');
        return result;
      }
      try{
        timeout();
        const result=await Promise.race([recognize(),abort]);
        if(result&&dlg.open){finish();openDocumentReview(result);}
      }catch(e){status.textContent=(e instanceof RangeError?'图片数据不完整':e.message)+' · 可手动转录';}
      finally{
        clearTimeout(timer);worker?.terminate();if(workerUrl)URL.revokeObjectURL(workerUrl);
        locks.forEach(el=>el.inert=false);cancel.textContent='取消';cancel.onclick=leave;dlg.oncancel=escape;
      }
    }
  }
  function showScan(pre,doc,q,full){
    for(const {page,regions,png} of doc.scanPages){
      if(!full&&(page<q.fromPage||page>q.toPage))continue;
      if(!/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(png))continue;
      const img=document.createElement('img');img.src=png;img.alt='第 '+page+' 页扫描图';
      img.style.maxWidth='100%';img.style.display='block';
      img.onclick=()=>img.style.maxWidth=img.style.maxWidth?'':'100%';
      pre.append('\n第 '+page+' 页 · 点击原图缩放\n',img);
      regions.forEach(({text,confidence,bbox:b},j)=>pre.append(
        (confidence<85?'⚠ ':'')+(j+1)+' 行 · '+confidence+'% · ('+b.x0+','+b.y0+')–('+b.x1+','+b.y1+') '+text+'\n'));
    }
  }
// [分片→shell_importer.js] 文档逐题校对、本机修订与原文回看，使用现有修订确认和事务｜只改分片；改完 npm run build:parts
  const localDocument=Symbol('local-document'),privateJson=Symbol('private-json');
  function chooseTextEncoding(bytes,name){
    if(document.getElementById('doc-encoding'))throw Error('请先完成当前编码选择');
    return new Promise(resolve=>{
      const dlg=document.createElement('dialog');
      dlg.className='revision-preview';dlg.id='doc-encoding';dlg.setAttribute('aria-labelledby','doc-encoding-title');
      const header=document.createElement('header');
      const title=document.createElement('h3');title.id='doc-encoding-title';title.textContent='选择文件编码';
      const closeBtn=document.createElement('button');closeBtn.type='button';closeBtn.dataset.act='close';closeBtn.textContent='取消';
      header.append(title,closeBtn);
      const note=document.createElement('p');note.className='doc-encoding-note';
      note.textContent='「'+name+'」不是有效 UTF-8，请显式选择 GBK 或 GB18030 并核对预览；确认后将保留原始字节与所选编码，取消不会写入。';
      const fieldset=document.createElement('fieldset');fieldset.className='doc-encoding-choices';
      const legend=document.createElement('legend');legend.textContent='文本编码';fieldset.append(legend);
      const choices=[
        ['gbk','GBK（简体中文双字节）'],
        ['gb18030','GB18030（兼容 GBK 与四字节扩展汉字）']
      ];
      for(const [val,labelText] of choices){
        const label=document.createElement('label');
        const input=document.createElement('input');input.type='radio';input.name='doc-text-encoding';input.value=val;
        const span=document.createElement('span');span.textContent=labelText;
        label.append(input,span);fieldset.append(label);
      }
      const status=document.createElement('div');status.className='doc-status';status.setAttribute('role','status');
      status.textContent='请先选择 GBK 或 GB18030 进行严格解码与预览';
      const previewBox=document.createElement('section');previewBox.className='doc-encoding-preview';previewBox.hidden=true;
      const itemsBox=document.createElement('div');itemsBox.className='doc-encoding-items';
      const details=document.createElement('details');details.open=true;
      const summary=document.createElement('summary');summary.textContent='解码原文预览';
      const pre=document.createElement('pre');details.append(summary,pre);
      previewBox.append(itemsBox,details);
      const footer=document.createElement('footer');
      const cancelBtn=document.createElement('button');cancelBtn.type='button';cancelBtn.dataset.act='cancel';cancelBtn.textContent='取消';
      const confirmBtn=document.createElement('button');confirmBtn.type='button';confirmBtn.className='primary-btn';
      confirmBtn.dataset.act='confirm';confirmBtn.disabled=true;confirmBtn.textContent='使用所选编码进入校对';
      footer.append(cancelBtn,confirmBtn);
      dlg.append(header,note,fieldset,status,previewBox,footer);
      let selected='',valid=false,settled=false;
      const done=result=>{
        if(settled)return;
        settled=true;
        unregister?.();
        if(dlg.open)dlg.close();
        dlg.remove();
        resolve(result);
      };
      const cancel=()=>done(null);
      const unregister=window.OverlayStack?.register?.({id:'doc-encoding',z:3600,isOpen:()=>dlg.open,close:()=>{cancel();return !dlg.open;}});
      dlg.oncancel=e=>{e.preventDefault();cancel();};
      dlg.onclose=()=>{if(!settled)done(null);};
      closeBtn.onclick=cancel;cancelBtn.onclick=cancel;
      confirmBtn.onclick=()=>{if(selected&&valid)done(selected);};
      function addLine(parent,tag,text,cls){
        const node=document.createElement(tag);if(cls)node.className=cls;node.textContent=text;parent.append(node);return node;
      }
      function updatePreview(chosen){
        selected=chosen;valid=false;confirmBtn.disabled=true;
        itemsBox.replaceChildren();pre.textContent='';
        try{
          const res=DocBank.previewEncoding(bytes,name,chosen);
          valid=true;confirmBtn.disabled=false;
          status.classList.remove('doc-alert');
          const countText=res.items.length?'预览前 '+res.items.length+' 题':'无预览题';
          status.textContent=res.encoding.toUpperCase()+' 严格解码成功 · '+countText+(res.truncated?'（仅展示开头样本）':'')+'，请核对是否无乱码';
          for(const [idx,q] of res.items.entries()){
            const card=document.createElement('div');card.className='doc-encoding-item';
            const unrecognized=q.flags?.includes('未识别题目边界，请手动整理')&&!q.stem;
            const head=(q.number?'题号 '+q.number:'第 '+(idx+1)+' 项')+(q.chapter?' · '+q.chapter:'');
            addLine(card,'strong',head);
            if(unrecognized){
              addLine(card,'p','未识别标准题干/答案边界，可在下一步校对中手动整理');
            }else{
              addLine(card,'p',q.stem||'（无题干）');
              if(q.options.length){
                const optText=q.options.map(o=>o.key+'. '+o.text).join('  ');
                addLine(card,'p',optText,'doc-encoding-opts');
              }
              addLine(card,'p','答案：'+(q.answer||'（空）'));
            }
            itemsBox.append(card);
          }
          pre.textContent=res.excerpt;
          previewBox.hidden=false;
        }catch(e){
          previewBox.hidden=true;
          status.classList.add('doc-alert');
          status.textContent=e?.message||'编码预览失败';
        }
      }
      fieldset.addEventListener('change',e=>{
        if(e.target?.name==='doc-text-encoding')updatePreview(e.target.value);
      });
      document.body.append(dlg);dlg.showModal();
      title.tabIndex=-1;title.focus();
    });
  }
  function openDocumentReview(doc,baseRevision,legacy){
    if(document.getElementById('doc-review'))throw Error('请先完成当前校对');
    const dlg=document.createElement('dialog');
    dlg.className='revision-preview';dlg.id='doc-review';dlg.setAttribute('aria-labelledby','doc-title');
    dlg.innerHTML='<header><h3 id="doc-title">题库校对</h3><button data-act="close">取消</button></header>'+
      '<label>题库名称<input name="name" maxlength="100"></label>'+
      '<nav><button data-act="prev" aria-label="上一题">‹</button><select aria-label="选择题目"></select><button data-act="next" aria-label="下一题">›</button><button data-act="add">新增题</button></nav>'+
      '<section><details open><summary>原文</summary><pre></pre><button data-act="all">查看完整原文</button> <button data-act="download">保存原文件</button></details>'+
      '<div class="doc-edit"></div></section>'+
      '<div class="doc-status" role="status"></div><footer><button data-act="pending"></button><button class="primary-btn" data-act="save"></button></footer>';
    const find=s=>dlg.querySelector(s),btn=a=>find('[data-act="'+a+'"]'),rows=doc.rows;
    let index=0,busy=false,dirty=false,full=false,timer;
    const editor=find('.doc-edit'),list=find('nav select'),status=find('[role=status]');
    find('[name=name]').value=doc.name;
    find('[name=name]').oninput=e=>{doc.name=e.target.value;dirty=true;};
    btn('save').textContent=baseRevision?'预览更新':doc.snapshot?'保存私人副本':'确认导入';
    if(doc.snapshot)find('h3').textContent=baseRevision?'编辑私人题库':'创建私人副本 · 原库与记录不变';
    if(legacy)find('[name=name]').readOnly=true;
    if(doc.transcription){btn('all').hidden=true;find('h3').textContent='手动转录 · 未识别文字';}
    if(doc.archive)btn('download').title='原件未经净化，请仅用可信工具离线查看';
    if(doc.snapshot)btn('download').textContent='保存库内快照';
    function add(parent,tag,text){
      const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;
    }
    function action(parent,text,fn){
      const b=add(parent,'button',text);b.onclick=fn;return b;
    }
    if(doc.transcription&&!baseRevision)offerScan(dlg,doc,()=>dirty,()=>{dlg.onclose=null;clearTimeout(timer);unregister?.();dlg.close();dlg.remove();});
    const pageSize=64;
    let results,count,kept,start=0;
    function check(){
      clearTimeout(timer);
      if(!results){
        results=DocBank.issues(rows);
        count=results.filter(r=>r.blocked).length;
        kept=rows.filter(r=>!r.removed).length;
      }
      const current=results[index],q=rows[index];
      btn('pending').textContent=count?'待核 '+count+' 题':'已核对';
      btn('pending').disabled=!count;
      status.textContent=q.removed?'已移出 · 原文与历史保留':current.errors.join(' · ')||
        (current.warnings.length&&!q.checked?current.warnings.join(' · '):'本机保存 · 保留 '+kept+' 题');
      status.classList.toggle('doc-alert',current.blocked);
      const verify=find('.doc-verify');
      verify.hidden=!current.warnings.length||q.removed;
      verify.querySelector('span').textContent='我已对照原文确认：'+current.warnings.join('、');
      verify.querySelector('input').checked=q.checked;
      for(let i=start;i<Math.min(rows.length,start+pageSize);i++){
        const r=rows[i];
        const text=(i+1)+(rows.length>pageSize?'':' / '+rows.length)+(r.removed?' · 已移出':results[i].blocked?' · 待核':'')+'　'+r.stem.slice(0,30);
        const option=list.options[i-start];
        if(option.text!==text)option.text=text;
      }
      return results;
    }
    // Keep long source text out of layout until its segment is requested.
    const segments=add(find('details'),'select','');
    let pageText;
    function pagedSource(){
      if(!doc.pageStarts)return doc.original;
      if(pageText===undefined){
        let page=0;
        pageText=doc.original.split('\n').map((line,i)=>doc.pageStarts[page]===i?
          '—— 第 '+(++page)+' 页 ——\n'+line:line).join('\n');
      }
      return pageText;
    }
    segments.setAttribute('aria-label','原文分段');
    segments.hidden=true;
    segments.onchange=()=>showSource();
    function showSource(){
      const q=rows[index];
      find('summary').textContent=(doc.snapshot?'库内快照 · ':(doc.location||'原文')+' · ')+(q.officePosition||q.pdfPosition|| (doc.snapshot&&q.line?'第 '+q.line+' 题':q.line?'第 '+q.line+' 行':'手动新增'));
      let source=full?pagedSource():q.source||'本题为手动新增。';
      segments.hidden=!full||source.length<=32768;
      if(!segments.hidden){
        if(!segments.length){
          let offset=0;
          while(offset<source.length){
            segments.add(new Option('原文第 '+(segments.length+1)+' 段',String(offset)));
            offset+=32768;
            if(/[\uDC00-\uDFFF]/.test(source[offset]||''))offset++;
          }
        }
        source=source.slice(Number(segments.value),Number(segments.options[segments.selectedIndex+1]?.value??source.length));
      }else segments.selectedIndex=0;
      const pre=find('pre');pre.textContent=source;
      if(doc.images?.length){
        const text=pre.textContent;
        pre.replaceChildren();
        let start=0;
        for(const m of text.matchAll(/【原图(\d+)】/g)){
          const src=DocBank.imageSource(doc,m[1]);
          if(!src)continue;
          pre.append(text.slice(start,m.index+m[0].length));
          const img=document.createElement('img');
          img.alt=m[0];img.src=src;img.style.maxWidth='100%';img.style.display='block';
          pre.append(img);start=m.index+m[0].length;
        }
        pre.append(text.slice(start));
      }
      if(doc.scanPages)showScan(pre,doc,q,full);
      btn('all').textContent=full?'返回本题':doc.archive?'查看全部提取文字':'查看完整原文';
      find('pre').scrollTop=0;
    }
    function render(){
      clearTimeout(timer);full=false;showSource();
      const q=rows[index];
      btn('prev').disabled=index===0;btn('next').disabled=index===rows.length-1;
      btn('add').disabled=rows.length>=DocBank.maxRows;
      if(rows.length>pageSize)find('h3').textContent=(baseRevision?'校订':'校对')+' '+(index+1)+' / '+rows.length;
      start=Math.floor(index/pageSize)*pageSize;
      list.replaceChildren();
      for(let i=start;i<Math.min(rows.length,start+pageSize);i++)list.add(new Option('',String(i)));
      if(rows.length>pageSize){
        const group=document.createElement('optgroup');group.label='跳到其他题段';
        for(let i=0;i<rows.length;i+=pageSize)if(i!==start)
          group.append(new Option('第 '+(i+1)+'–'+Math.min(i+pageSize,rows.length)+' 题',String(i)));
        list.append(group);
      }
      list.selectedIndex=index-start;
      editor.replaceChildren();
      const fields=add(editor,'fieldset','');fields.disabled=q.removed;
      function changed(){results=null;dirty=true;q.checked=false;clearTimeout(timer);timer=setTimeout(check,160);}
      function field(parent,title,obj,key,lines=0){
        const label=add(parent,'label',title);
        const input=add(label,lines?'textarea':'input','');input.name=key;input.value=obj[key];
        if(lines)input.rows=lines;
        input.maxLength=key==='key'?1:16000;
        input.oninput=()=>{obj[key]=input.value;changed();};
        return input;
      }
      const meta=add(fields,'div','');meta.className='doc-meta';
      field(meta,'章节',q,'chapter');field(meta,'题号',q,'number');
      const type=add(add(meta,'label','题型'),'select','');type.name='type';
      for(const [k,t] of [['','待确认'],['single','单选'],['multiple','多选'],['judge','判断']])type.add(new Option(t,k));
      if(![...type.options].some(o=>o.value===q.type))type.add(new Option(q.type,q.type));
      type.value=q.type;type.onchange=()=>{q.type=type.value;changed();};
      field(fields,'题干',q,'stem',3);
      const opts=add(fields,'div','');
      function drawOptions(){
        opts.replaceChildren();
        q.options.forEach((o,i)=>{
          const line=add(opts,'div','');line.className='doc-choice';
          field(line,'键',o,'key');field(line,'选项 '+(i+1),o,'text',1);
          action(line,'−',()=>{q.options.splice(i,1);changed();drawOptions();}).setAttribute('aria-label','删除选项 '+(i+1));
        });
      }
      drawOptions();
      action(fields,'添加选项',()=>{
        const key=[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find(k=>!q.options.some(o=>o.key===k));
        if(!key||q.options.length>=26)return;
        q.options.push({key,text:''});changed();drawOptions();opts.lastChild.querySelector('textarea').focus();
      });
      field(fields,'答案（按原文填写字母，多选可用 A,C）',q,'answer');
      field(fields,'解析（选填）',q,'analysis',2).placeholder='未提供解析';
      const verify=add(editor,'label','');verify.className='doc-verify';
      const box=add(verify,'input','');box.type='checkbox';add(verify,'span','');
      box.onchange=()=>{
        q.checked=box.checked;dirty=true;
        // Acknowledgement alone never changes duplicate groups or field errors.
        if(results){
          const row=results[index];
          const blocked=!q.removed&&!!(row.errors.length||row.warnings.length&&!q.checked);
          count+=Number(blocked)-Number(row.blocked);row.blocked=blocked;
        }
        check();
      };
      action(editor,q.removed?'恢复本题':'移出本题',()=>{results=null;q.removed=!q.removed;dirty=true;render();}).dataset.act='remove';
      check();editor.scrollTop=0;find('section').scrollTop=0;
    }
    list.onchange=()=>{index=Number(list.value);render();};
    btn('prev').onclick=()=>{index--;render();};
    btn('next').onclick=()=>{index++;render();};
    btn('all').onclick=()=>{full=!full;showSource();};
    btn('download').onclick=()=>{
      const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([doc.archive?Uint8Array.from(atob(doc.archive),c=>c.charCodeAt(0)):doc.original],{type:'application/octet-stream'}));
      a.download=doc.file;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
    };
    btn('add').onclick=()=>{
      const q=DocBank.blank();q.chapter=rows[index].chapter;q.options=[{key:'A',text:''},{key:'B',text:''}];
      if(doc.scanPages)q.flags.push('已对照扫描原件手动转录');
      if(doc.transcription){q.source=doc.original;q.flags.push('已对照原件手动转录');}
      results=null;rows.push(q);index=rows.length-1;dirty=true;render();find('[name=stem]').focus();
    };
    btn('pending').onclick=()=>{
      const checks=check();
      for(let i=1;i<=rows.length;i++){
        const n=(index+i)%rows.length;
        if(checks[n].blocked){index=n;render();break;}
      }
    };
    function leave(){
      if(!busy&&(!dirty||window.confirm('放弃本次未保存的修改？原题库不变。')))dlg.close();
    }
    btn('close').onclick=leave;dlg.oncancel=e=>{e.preventDefault();leave();};
    const unregister=window.OverlayStack?.register?.({id:'doc-review',z:3600,isOpen:()=>dlg.open,
      close:()=>{
        const revision=document.querySelector('dialog.revision-preview[open]:not(#doc-review)');
        if(revision){revision.close('cancel');return false;}
        leave();return !dlg.open;
      }});
    dlg.onclose=()=>{clearTimeout(timer);unregister?.();dlg.remove();};
    btn('save').onclick=async()=>{
      if(busy||_busy)return;
      const pending=check().findIndex(r=>r.blocked);
      if(pending>=0){index=pending;render();return;}
      try{
        busy=true;dlg.inert=true;status.textContent='正在核对题库版本…';
        await new Promise(resolve=>setTimeout(resolve,32));
        const payload=DocBank.pack(doc,baseRevision);
        const bank=await importAndApply(new TextEncoder().encode(JSON.stringify(payload)),doc.file,null,
          {useWorker:false,[localDocument]:doc,[privateJson]:legacy});
        if(!bank)throw _lastImportError||Error('导入未完成，请重试');
        dlg.close();
      }catch(e){status.textContent=e.message;status.classList.add('doc-alert');}
      finally{busy=false;dlg.inert=false;}
    };
    document.body.append(dlg);render();dlg.showModal();
    if(!doc.transcription&&window.matchMedia?.('(max-width: 680px)')?.matches)find('details').open=false;
    find('h3').tabIndex=-1;find('h3').focus();
  }

  async function editLocalDocument(){
    const banks=_app.banks.filter(b=>b.questionCount||b.questions?.length);
    if(!banks.length){_app.showToast('请先从题库大厅导入文档或表格');return;}
    async function edit(b){
      try{
        const bank=await loadBankById(b.id)||b;
        if(bank===b&&bank.documentDraft)throw Error('无法读取本机原文，请重新加载题库');
        const legacy=bank.localJson&&!bank.stableBankId?{id:bank.id,at:bank.importedAt}:null;
        if(bank.documentDraft?.version===1){
          openDocumentReview(bank.documentDraft,revisionKey(bank),legacy);return;
        }
        // Only the file picker can mark a plain, unversioned JSON file as private.
        // Older imports have no reliable origin. Fork them with an independent bank ID.
        if(!bank.questions?.length||bank.questions.length>500)throw Error('仅支持 1–500 题的小型题库');
        const original=JSON.stringify(bank.questions,null,2);
        if(new Blob([original]).size>DocBank.MiB)throw Error('库内快照超过 1 MiB，无法安全编辑');
        const plain=value=>{
          const text=String(value??'').replace(/<\/p>\s*<p>/gi,'\n').replace(/<br\s*\/?>/gi,'\n').replace(/<\/?p>/gi,'');
          if(/<\/?[a-z][^>]*>/i.test(text))throw Error('含图片、公式标签或富文本，暂不转换，以免丢失内容');
          return decodeBankHtmlEntities(text);
        };
        const rows=bank.questions.map((q,i)=>{
          if(!['single','multiple','judge'].includes(q.type)||q.sectionId||q.deepAnalysis||q.translation||q.vocabList||q.optionTranslations||q.twin_id||q.meta?.reviewStatus==='pending')
            throw Error('包含小节、扩展字段、待核或非选择判断题，暂不支持无损编辑');
          return {...DocBank.blank(JSON.stringify(q,null,2),i+1),id:String(q.id),chapter:q.chapterTitle||'',
            chapterId:q.chapterId,initialChapter:q.chapterTitle||'',number:String(q.bianhao??''),type:q.type,
            stem:plain(q.question),analysis:plain(q.analysis),answer:Array.isArray(q.answer)?q.answer.join(','):String(q.answer??''),
            options:q.options.map(o=>({key:o.key,text:plain(o.text)}))};
        });
        const doc={version:1,stableBankId:DocBank.blank().id,snapshot:true,name:legacy?bank.name:bank.name+' · 私人副本',
          file:'题库快照.json',original,rows};
        openDocumentReview(doc,legacy?revisionKey(bank):undefined,legacy);
      }catch(e){_app.showToast(e.message);}
    }
    if(banks.length===1)return edit(banks[0]);
    const chooser=document.createElement('dialog');chooser.id='doc-chooser';chooser.className='revision-preview';
    const title=document.createElement('h3');title.textContent='选择本机题库';chooser.append(title);
    for(const b of [...banks,null]){
      const button=document.createElement('button');button.textContent=b?b.name+(b.localJson||b.documentDraft||b.editableDocument?' · 编辑':' · 另存私人副本'):'取消';
      button.onclick=()=>{chooser.close();if(b)edit(b);};chooser.append(button);
    }
    const unregister=window.OverlayStack?.register?.({id:'doc-chooser',z:3600,isOpen:()=>chooser.open,close:()=>{chooser.close();return true;}});
    chooser.onclose=()=>{unregister?.();chooser.remove();};document.body.append(chooser);chooser.showModal();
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
