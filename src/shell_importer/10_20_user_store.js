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

