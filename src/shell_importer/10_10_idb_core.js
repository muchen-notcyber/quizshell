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

