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

