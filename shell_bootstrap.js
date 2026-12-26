// ==========================================================================
// 刷题壳 · 启动引导：先从 IndexedDB 载入已导入题库，再实例化主程序
// ==========================================================================
(async function () {
  'use strict';
  // 标记当前由 shell_bootstrap 接管引导与实例化，防止 app.js 自启动或 8s 兜底触发双实例
  window.__SHELL_BOOTSTRAP_MANAGED = true;
  window.__SHELL_BOOTSTRAPPING = true;
  window.__SHELL_BOOT_FAILED = false;

  // 启动超时辅助工具：防止 IndexedDB 锁死或特定异步阻塞导致永久卡在 Splash 屏
  function withTimeout(promise, ms, fallbackVal, label) {
    var timer = null;
    return Promise.race([
      Promise.resolve(promise).then(function(val) {
        if (timer) { clearTimeout(timer); timer = null; }
        return val;
      }, function(err) {
        if (timer) { clearTimeout(timer); timer = null; }
        throw err;
      }),
      new Promise(function(resolve) {
        timer = setTimeout(function() {
          timer = null;
          console.warn('[shell] ' + (label || 'Task') + ' 超时(' + ms + 'ms)，执行安全放行/降级');
          resolve(fallbackVal);
        }, ms);
      })
    ]);
  }

  // T2 双 Origin 无损迁移恢复逻辑：仅在携带 ?__migrate=1 参数时激活，正常启动 0 毫秒开销
  async function runDesktopOriginMigration() {
    var hasFlag = false;
    try {
      hasFlag = typeof location !== 'undefined' && /[?&#]__migrate=1\b/.test(String(location.search || '') + String(location.hash || ''));
    } catch (e) {}
    if (!hasFlag) return false;

    function cleanMigrationQuery() {
      try {
        if (typeof history !== 'undefined' && typeof history.replaceState === 'function') {
          var u = new URL(location.href);
          u.searchParams.delete('__migrate');
          history.replaceState(null, '', u.pathname + u.search + u.hash);
        }
      } catch (e) {}
    }

    function waitPyApi(timeoutMs) {
      function ready() {
        var api = window.pywebview && window.pywebview.api;
        return api && typeof api.get_migration_meta === 'function' && typeof api.read_migration_chunk === 'function';
      }
      if (ready()) return Promise.resolve(window.pywebview.api);
      return new Promise(function(resolve) {
        var settled = false;
        var poll = null, timer = null;
        function done(v) {
          if (settled) return;
          settled = true;
          if (poll) clearInterval(poll);
          if (timer) clearTimeout(timer);
          resolve(v || null);
        }
        window.addEventListener('pywebviewready', function() {
          if (ready()) done(window.pywebview.api);
        }, { once: true });
        poll = setInterval(function() {
          if (ready()) done(window.pywebview.api);
        }, 30);
        timer = setTimeout(function() {
          done(ready() ? window.pywebview.api : null);
        }, timeoutMs || 5000);
      });
    }

    function b64ToU8(b64) {
      var bin = atob(String(b64 || ''));
      var u8 = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return u8;
    }

    function decodeVal(v) {
      if (v === null || v === undefined || typeof v !== 'object') return v;
      if (v.__qsBin === 'blob') {
        return new Blob([b64ToU8(v.b64)], { type: v.type || '' });
      }
      if (v.__qsBin === 'ab') {
        return b64ToU8(v.b64).buffer;
      }
      if (v.__qsBin === 'u8') {
        return b64ToU8(v.b64);
      }
      if (v.__qsBin === 'date') {
        return new Date(Number(v.ms) || 0);
      }
      if (Array.isArray(v)) {
        var arr = new Array(v.length);
        for (var i = 0; i < v.length; i++) arr[i] = decodeVal(v[i]);
        return arr;
      }
      var obj = {};
      var keys = Object.keys(v);
      for (var k = 0; k < keys.length; k++) {
        obj[keys[k]] = decodeVal(v[keys[k]]);
      }
      return obj;
    }

    function migrationTask(promise, label) {
      return new Promise(function(resolve, reject) {
        var timer = setTimeout(function() { reject(new Error(label + '超时，请重启后重试')); }, 60000);
        Promise.resolve(promise).then(function(v) { clearTimeout(timer); resolve(v); }, function(e) { clearTimeout(timer); reject(e); });
      });
    }

    async function restoreStream(api, meta) {
      var stores = Array.isArray(meta.storesMeta) ? meta.storesMeta : [];
      var db = null, pending = [], offset = 0, lines = 0, lsCount = 0, counts = {};
      var decoder = new TextDecoder('utf-8', { fatal: true });
      var status = document.createElement('div');
      status.textContent = '正在恢复旧题库与学习进度，请勿关闭窗口…';
      var splash = document.getElementById('app-splash-screen');
      if (splash) splash.appendChild(status);
      try {
        db = await migrationTask(new Promise(function(resolve, reject) {
          var req = indexedDB.open('quizshell_db', Math.max(4, Number(meta.dbVersion) || 4));
          req.onupgradeneeded = function() {
            var d = req.result;
            stores.forEach(function(sm) {
              if (d.objectStoreNames.contains(sm.name)) return;
              var opts = { autoIncrement: !!sm.autoIncrement };
              if (sm.keyPath != null) opts.keyPath = sm.keyPath;
              var st = d.createObjectStore(sm.name, opts);
              (sm.indexes || []).forEach(function(ix) { st.createIndex(ix.name, ix.keyPath, { unique: !!ix.unique, multiEntry: !!ix.multiEntry }); });
            });
          };
          req.onsuccess = function() { resolve(req.result); };
          req.onerror = function() { reject(req.error); };
          req.onblocked = function() { reject(new Error('题库正在被其他窗口占用')); };
        }), '打开题库');
        while (true) {
          var chunk = await migrationTask(api.read_migration_text_chunk(offset, 256 * 1024), '读取迁移数据');
          if (!chunk || (!chunk.eof && Number(chunk.nextOffset) <= offset)) throw new Error('迁移分片无效');
          var text = decoder.decode(b64ToU8(chunk.b64), { stream: !chunk.eof });
          var end, start = 0;
          while ((end = text.indexOf('\n', start)) >= 0) {
            pending.push(text.slice(start, end));
            var item = JSON.parse(pending.join(''));
            pending = [];
            start = end + 1;
            if (item.kind === 'ls' && item.key != null) {
              localStorage.setItem(String(item.key), item.value == null ? '' : String(item.value));
              lsCount++;
            } else if (item.kind === 'idb' && item.store) {
              if (!db.objectStoreNames.contains(item.store)) throw new Error('目标题库缺少数据表：' + item.store);
              await migrationTask(new Promise(function(resolve, reject) {
                var tx = db.transaction(item.store, 'readwrite');
                tx.oncomplete = resolve;
                tx.onerror = tx.onabort = function() { reject(tx.error || new Error('写入题库失败')); };
                var st = tx.objectStore(item.store);
                var value = decodeVal(item.value);
                if (item.hasOutOfLineKey || st.keyPath == null) st.put(value, decodeVal(item.key));
                else st.put(value);
              }), '恢复题库');
              counts[item.store] = (counts[item.store] || 0) + 1;
            } else throw new Error('迁移记录类型无效');
            lines++;
            item = null;
          }
          if (start < text.length) pending.push(text.slice(start));
          offset = Number(chunk.nextOffset);
          status.textContent = '正在恢复旧题库与学习进度，已读取 ' + (offset / 1024 / 1024).toFixed(1) + ' MB…';
          if (chunk.eof) break;
        }
        if (pending.join('').trim() || lines !== Number(meta.totalLines) || lsCount !== Number(meta.lsCount)) throw new Error('迁移记录校验失败');
        for (var i = 0; i < stores.length; i++) {
          if ((counts[stores[i].name] || 0) !== Number(stores[i].count || 0)) throw new Error('题库记录数校验失败');
        }
        await migrationTask(api.mark_migration_done({ lsCount: lsCount, stores: stores.length, verified: true, streamed: true }), '保存迁移状态');
      } finally {
        if (db) db.close();
        if (status.parentNode) status.parentNode.removeChild(status);
      }
    }

    var api = await waitPyApi(5000);
    if (!api || typeof api.get_migration_meta !== 'function') {
      cleanMigrationQuery();
      return false;
    }
    try {
      var meta = await migrationTask(api.get_migration_meta(), '读取迁移信息');
      if (!meta || !meta.complete) {
        cleanMigrationQuery();
        return false;
      }
      if (typeof api.read_migration_text_chunk === 'function' && Number(meta.totalLines) > 0 && (meta.storesMeta || []).length > 0) {
        await restoreStream(api, meta);
        cleanMigrationQuery();
        return true;
      }
      var storesMeta = Array.isArray(meta.storesMeta) ? meta.storesMeta : [];
      var lsCount = 0;
      var idbMap = {};
      var off = 0;
      while (true) {
        var chunk = await api.read_migration_chunk(off, 120);
        var items = (chunk && Array.isArray(chunk.items)) ? chunk.items : [];
        for (var ii = 0; ii < items.length; ii++) {
          var item = items[ii];
          if (!item) continue;
          if (item.kind === 'ls' && item.key != null) {
            try {
              localStorage.setItem(String(item.key), item.value == null ? '' : String(item.value));
              lsCount++;
            } catch (e) {}
          } else if (item.kind === 'idb' && item.store) {
            if (!idbMap[item.store]) idbMap[item.store] = [];
            idbMap[item.store].push(item);
          }
        }
        if (!chunk || chunk.eof) break;
        off = chunk.nextOffset;
      }

      if (storesMeta.length > 0 || Object.keys(idbMap).length > 0) {
        var dbVer = Math.max(4, Number(meta.dbVersion) || 4);
        var db = await new Promise(function(resolve, reject) {
          var req = indexedDB.open('quizshell_db', dbVer);
          req.onupgradeneeded = function(ev) {
            var d = ev.target.result;
            for (var si = 0; si < storesMeta.length; si++) {
              var sm = storesMeta[si];
              if (!sm || !sm.name || d.objectStoreNames.contains(sm.name)) continue;
              var opts = {};
              if (sm.keyPath !== undefined && sm.keyPath !== null) opts.keyPath = sm.keyPath;
              if (sm.autoIncrement) opts.autoIncrement = true;
              var st = d.createObjectStore(sm.name, opts);
              if (Array.isArray(sm.indexes)) {
                for (var xi = 0; xi < sm.indexes.length; xi++) {
                  var ix = sm.indexes[xi];
                  if (ix && ix.name && !st.indexNames.contains(ix.name)) {
                    st.createIndex(ix.name, ix.keyPath, { unique: !!ix.unique, multiEntry: !!ix.multiEntry });
                  }
                }
              }
            }
          };
          req.onsuccess = function() { resolve(req.result); };
          req.onerror = function() { reject(req.error || new Error('open quizshell_db failed')); };
        });

        var storeNames = Object.keys(idbMap);
        for (var j = 0; j < storeNames.length; j++) {
          var sn = storeNames[j];
          if (!db.objectStoreNames.contains(sn)) continue;
          var recs = idbMap[sn];
          await new Promise(function(resolve, reject) {
            var tx = db.transaction(sn, 'readwrite');
            var st = tx.objectStore(sn);
            for (var ri = 0; ri < recs.length; ri++) {
              var rec = recs[ri];
              var dv = decodeVal(rec.value);
              if (rec.hasOutOfLineKey || st.keyPath == null) {
                st.put(dv, decodeVal(rec.key));
              } else {
                st.put(dv);
              }
            }
            tx.oncomplete = function() { resolve(true); };
            tx.onerror = function() { reject(tx.error || new Error('tx write failed')); };
          });
        }

        // 记录数校验：保证每张表不少于源域导出条目数
        var verified = true;
        for (var k = 0; k < storesMeta.length; k++) {
          var checkMeta = storesMeta[k];
          if (!checkMeta || !checkMeta.name || !db.objectStoreNames.contains(checkMeta.name)) continue;
          var actualCount = await new Promise(function(resolve) {
            var cTx = db.transaction(checkMeta.name, 'readonly');
            var cReq = cTx.objectStore(checkMeta.name).count();
            cReq.onsuccess = function() { resolve(Number(cReq.result) || 0); };
            cReq.onerror = function() { resolve(0); };
          });
          if (actualCount < (Number(checkMeta.count) || 0)) verified = false;
        }
        try { db.close(); } catch (e) {}
        if (verified) {
          await api.mark_migration_done({ lsCount: lsCount, stores: storesMeta.length, verified: true });
        } else {
          console.error('[shell] 桌面端迁移计数校验未通过，保留暂存包待下次启动重试');
        }
      } else {
        var hasLegacyIdb = Boolean(meta && meta.hasLegacyIdb);
        if (!hasLegacyIdb && typeof api.get_migration_status === 'function') {
          try {
            var stInfo = await api.get_migration_status();
            if (stInfo && stInfo.hasLegacyIdb) hasLegacyIdb = true;
          } catch (_) {}
        }
        if (hasLegacyIdb) {
          console.error('[shell] 检测到桌面端存在非空旧 IndexedDB 目录但导出库为空，重置暂存以待下次重试');
          if (typeof api.reset_migration_staging === 'function') {
            try { await api.reset_migration_staging(); } catch (_) {}
          }
          cleanMigrationQuery();
          return false;
        }
        await api.mark_migration_done({ lsCount: lsCount, stores: 0, verified: true });
      }
      cleanMigrationQuery();
      return true;
    } catch (migErr) {
      console.error('[shell] 桌面端 Origin 数据迁移还原失败（保留暂存供下次重试）:', migErr);
      cleanMigrationQuery();
      return false;
    }
  }

  try {
    await runDesktopOriginMigration();
  } catch (e) {}

  // T7 白牌化品牌配置加载（brand.config.json，支持构建预注入 window.__BRAND_CONFIG__ 零等待兜底）
  async function loadAndApplyBrandConfig() {
    var defaults = {
      appName: '刷题壳',
      appFullTitle: 'QuizShell 刷题壳',
      tabletAppName: '刷题壳平板版',
      desktopTitle: 'QuizShell · 桌面版',
      packageName: 'com.quizshell.app',
      tabletPackageName: 'com.quizshell.tablet',
      tenantId: '',
      legacyShuiyiPurge: false,
      backupFilePrefix: 'QuizShell-学习记录',
      cloudManifestUrl: '',
      aiRolePrompt: '专业考试辅导与刷题助教',
      theme: { primary: '', accent: '' }
    };
    var cfg = Object.assign({}, defaults, (typeof window.__BRAND_CONFIG__ === 'object' && window.__BRAND_CONFIG__) ? window.__BRAND_CONFIG__ : {});
    if (typeof fetch === 'function') {
      try {
        var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var tId = ctl ? setTimeout(function () { try { ctl.abort(); } catch (_) {} }, 1200) : null;
        try {
          var resp = await fetch('./brand.config.json', ctl ? { cache: 'no-cache', signal: ctl.signal } : { cache: 'no-cache' });
          if (resp && resp.ok) {
            var loaded = await resp.json();
            if (loaded && typeof loaded === 'object') {
              cfg = Object.assign({}, cfg, loaded, {
                theme: Object.assign({}, defaults.theme, (cfg && cfg.theme) || {}, (loaded && loaded.theme) || {})
              });
            }
          }
        } finally {
          if (tId) clearTimeout(tId);
        }
      } catch (_) {}
    }
    window.__BRAND_CONFIG__ = cfg;
    if (cfg.appName) window.__APP_NAME = cfg.appName;
    try {
      var titleText = String(cfg.appFullTitle || cfg.appName || '').trim();
      if (titleText && typeof document !== 'undefined') {
        document.title = titleText;
        var splashEl = document.querySelector('.splash-app-title');
        if (splashEl) splashEl.textContent = titleText;
        var noticeEl = document.querySelector('.notice-app-title');
        if (noticeEl) noticeEl.textContent = titleText;
      }
      if (cfg.theme && typeof document !== 'undefined' && document.documentElement) {
        if (cfg.theme.primary) document.documentElement.style.setProperty('--primary', String(cfg.theme.primary));
        if (cfg.theme.accent) document.documentElement.style.setProperty('--accent', String(cfg.theme.accent));
      }
    } catch (_) {}
    window.ShellBrand = {
      getConfig: function () { return window.__BRAND_CONFIG__ || cfg; },
      getAppName: function () { return (window.__BRAND_CONFIG__ && window.__BRAND_CONFIG__.appName) || '刷题壳'; },
      getTenantId: function () { return String((window.__BRAND_CONFIG__ && window.__BRAND_CONFIG__.tenantId) || '').trim(); }
    };
    return cfg;
  }

  var brandCfg = await withTimeout(loadAndApplyBrandConfig(), 1500, { legacyShuiyiPurge: false }, '品牌配置加载');

  // 启动第一步：激活码门禁（activation.js，壳专属）。未激活时盖全屏激活屏，
  // 激活通过后才进入正常引导流程；网络请求内部自带 FETCH_TIMEOUT_MS 超时，
  // 人工输入激活码阶段绝不强行 10s 超时绕过。
  try {
    if (window.ShellActivation) {
      await window.ShellActivation.gate();
    }
  } catch (e) {
    console.error('[shell] 激活门禁异常:', e);
    var gateRequired = Boolean(
      window.ShellActivation &&
      (typeof window.ShellActivation.isGateEnabled !== 'function' || window.ShellActivation.isGateEnabled())
    );
    if (gateRequired) {
      try {
        if (document.body && !document.getElementById('shell-activation-error-lock')) {
          var lockEl = document.createElement('div');
          lockEl.id = 'shell-activation-error-lock';
          lockEl.style.cssText = 'position:fixed;inset:0;z-index:999999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;background:var(--bg,#0e1420);color:var(--ink,#eef3fb);text-align:center;';
          lockEl.innerHTML =
            '<div style="font-size:1.05rem;font-weight:700;">激活验证暂时异常</div>' +
            '<div style="font-size:0.86rem;opacity:0.82;max-width:320px;line-height:1.6;">已拒绝绕过授权校验，请检查本地存储或重试启动。</div>' +
            '<button type="button" id="shell-act-retry-btn" style="padding:10px 22px;border-radius:10px;border:none;background:var(--primary,#2e5bff);color:#fff;font-weight:600;cursor:pointer;">重新验证</button>';
          document.body.appendChild(lockEl);
          var retryBtn = document.getElementById('shell-act-retry-btn');
          if (retryBtn) retryBtn.addEventListener('click', function () { try { location.reload(); } catch (_) {} });
        }
      } catch (_) {}
      window.__SHELL_BOOTSTRAPPING = false;
      return;
    }
  }
  // 启动流程与 lianti 完全一致：品牌启动页 → 使用须知安全声明（前 2 遍强制必读）→ 首次新手引导，
  // 不做任何静默跳过（app.js 的 openNoticeScreen/maybeShowOnboarding 原样生效）
  // 一次性迁移：旧版壳曾静默写死"永久同意"，升级后清掉标记，让声明流程按 lianti 原生逻辑重新走一遍
  try {
    if (localStorage.getItem('quiz_notice_flow_restored_20261031') === null) {
      localStorage.removeItem('quiz_notice_permanent_agreed');
      localStorage.removeItem('quiz_notice_shown_count');
      localStorage.setItem('quiz_notice_flow_restored_20261031', '1');
    }
  } catch (e) {}
  try {
    var preferredBankId = null;
    try {
      var rawLast = localStorage.getItem('quiz_last_state_v5');
      if (rawLast) {
        var parsedLast = JSON.parse(rawLast);
        if (parsedLast && parsedLast.bankId != null) preferredBankId = String(parsedLast.bankId);
      }
      if (!preferredBankId) {
        preferredBankId = localStorage.getItem('quiz_active_bank_id') || null;
      }
    } catch (e) {}

    var preloadTask = (window.ShellUserStore && typeof window.ShellUserStore.preloadAll === 'function')
      ? withTimeout(window.ShellUserStore.preloadAll(), 20000, false, '用户数据预加载')
      : Promise.resolve(false);
    var banksTask = (window.ShellImporter && typeof window.ShellImporter.loadBanksLazy === 'function')
      ? withTimeout(window.ShellImporter.loadBanksLazy(preferredBankId), 8000, null, '题库按需加载')
      : withTimeout(window.ShellImporter.loadAllBanks(), 8000, null, '题库加载');

    var bootPair = await Promise.all([preloadTask, banksTask]);
    var preloadOk = Boolean(bootPair[0]);
    window.__BANK_LIST_FAILED = !Array.isArray(bootPair[1]);
    var banks = bootPair[1] || [];

    // 旧品牌开关仅影响尚未播种的内置库。启动不得按名称、描述或 ID 删除用户资料。
    var allowShuiyiPurge = brandCfg && brandCfg.legacyShuiyiPurge === true;
    var isShuiyiBank = function (b) {
      if (!allowShuiyiPurge || !b) return false;
      var meta = (b.name || '') + ' ' + (b.shortName || '') + ' ' + (b.description || '');
      if (/水医|鱼类|增养殖|水生动物/i.test(meta)) return true;
      if (b.id && (/^sy_/i.test(b.id) || /^yzt_/i.test(b.id))) return true;
      return false;
    };

    // 若启动时只取到了目录，按需补载首库。
    if (banks.length > 0 && banks[0] && banks[0]._lazyStub && !banks.some(function (b) { return b && b._loadFailed; }) && banks.every(function (b) { return !b || b._lazyStub; })) {
      try {
        if (window.ShellImporter && typeof window.ShellImporter.loadBankById === 'function') {
          var hydratedFirst = await withTimeout(window.ShellImporter.loadBankById(banks[0].id), 6000, null, '首库补水合');
          if (hydratedFirst) banks[0] = hydratedFirst;
        }
      } catch (e) {}
    }

    // 内置题库按需播种（支持多题库）：window.BUILTIN_BANK + window.BUILTIN_BANKS
    var builtinList = [];
    if (window.BUILTIN_BANK && !isShuiyiBank(window.BUILTIN_BANK)) builtinList.push(window.BUILTIN_BANK);
    if (Array.isArray(window.BUILTIN_BANKS)) {
      for (var _ebi = 0; _ebi < window.BUILTIN_BANKS.length; _ebi++) {
        var _candidate = window.BUILTIN_BANKS[_ebi];
        if (_candidate && !isShuiyiBank(_candidate)) {
          builtinList.push(_candidate);
        }
      }
    }
    for (var _bi = 0; _bi < builtinList.length; _bi++) {
      var _bb = builtinList[_bi];
      if (!_bb || !_bb.name || banks.some(function (b) { return b && b.name === _bb.name; })) continue;
      try {
        var bytes = new TextEncoder().encode(JSON.stringify(_bb));
        var bank = await window.ShellImporter.importBytes(bytes, 'builtin_bank_' + _bi + '.json');
        banks.push(bank);
        console.info('[shell] 内置题库已就位:「' + bank.name + '」' + (bank.questions ? bank.questions.length : 0) + ' 题');
      } catch (e) {
        console.error('[shell] 内置题库播种失败:「' + (_bb && _bb.name) + '」', e);
      }
    }
    if (banks.length > 1 && window.ShellImporter && typeof window.ShellImporter.dehydrateInactiveBanks === 'function') {
      var keepId = preferredBankId && banks.some(function (b) { return b && String(b.id) === String(preferredBankId); })
        ? preferredBankId
        : (banks[0] && banks[0].id);
      window.ShellImporter.dehydrateInactiveBanks(banks, keepId);
    }
    Object.defineProperty(window, 'QUESTION_BANKS', {
      value: banks,
      writable: true,
      enumerable: false,
      configurable: true
    });
  } catch (e) {
    window.__BANK_LIST_FAILED = true;
    console.error('[shell] 加载已导入题库失败:', e);
    Object.defineProperty(window, 'QUESTION_BANKS', {
      value: [],
      writable: true,
      enumerable: false,
      configurable: true
    });
  }
  try {
    const AppCtor = window.QuizApp || (typeof QuizApp !== 'undefined' ? QuizApp : null);
    if (!AppCtor) throw new Error('QuizApp 构造器未就绪');
    if (!window.app) {
      window.app = new AppCtor();
    }
    if (window.ShellUserStore && typeof window.ShellUserStore.isAvailable === 'function' &&
        window.ShellUserStore.isAvailable() && typeof window.ShellUserStore.isPreloaded === 'function' &&
        !window.ShellUserStore.isPreloaded()) {
      console.warn('[shell] 用户历史数据仍在后台预加载中，完成后将自动融合刷新');
      try {
        window.app.showToast && window.app.showToast('历史学习记录仍在后台加载，完成后将自动同步', 3500);
      } catch (_) {}
    }
    window.__SHELL_BOOTSTRAPPING = false;
    try {
      window.dispatchEvent(new CustomEvent('quizshell:app-ready', { detail: { app: window.app } }));
    } catch (evErr) {}
    window.ShellImporter.initUI(window.app);
    // 冷启动「点开 .bank 文件唤起」：网页就绪后立即取走原生侧待导入文件
    window.ShellImporter.notifyViewFile();
    if (window.__BANK_LIST_FAILED || window.app.getCurrentBank?.()?._loadFailed) {
      window.AbyssUI?.openHome();
    } else if (!window.QUESTION_BANKS.length) {
      window.ShellImporter.notifyEmptyState();
    }
    // 主程序就绪：平滑淡出解散品牌启动页
    var _sp = document.getElementById('app-splash-screen');
    if (_sp && !_sp._isDismissed) {
      _sp._isDismissed = true;
      _sp.classList.add('splash-hiding');
      setTimeout(function() { _sp.style.display = 'none'; }, 380);
    }
  } catch (e) {
    window.__SHELL_BOOTSTRAPPING = false;
    window.__SHELL_BOOT_FAILED = true;
    console.error('[shell] 应用启动失败:', e);
    // 启动失败也要解散启动页，避免卡在品牌页
    const splash = document.getElementById('app-splash-screen');
    if (splash) { splash.style.display = 'none'; }
  }
})();

// ==========================================================================
// 刷题壳 · 设置抽屉折叠胶囊（壳专属增强，不随 lianti 同步）
// --------------------------------------------------------------------------
// 用户反馈：设置抽屉所有模块细节全部展开，找底部功能要滚动很久。
// 按设置分类包装各模块，默认收起，显示状态摘要并记住上次展开的位置。
// ==========================================================================
(function () {
  'use strict';
  var OPEN_KEY = 'quiz_settings_acc_open';

  function titleOf(group) {
    var t = group.querySelector('.drawer-section-title');
    return t ? t.textContent.trim() : '设置模块';
  }

  function updateSummaries(body) {
    var themeSeg = document.getElementById('settings-theme-seg');
    var themeAcc = body.querySelector('.set-acc[data-acc="theme"]');
    if (themeSeg && themeAcc) {
      var on = themeSeg.querySelector('.settings-theme-opt.active span, .settings-theme-opt.active');
      themeAcc.querySelector('.set-acc-summary').textContent = on ? ('当前：' + on.textContent.trim()) : '';
    }
    var rateBtn = document.querySelector('[data-speech-rate].active .speech-rate-name');
    var rateAcc = body.querySelector('.set-acc[data-acc="rate"]');
    if (rateBtn && rateAcc) {
      rateAcc.querySelector('.set-acc-summary').textContent = '当前：' + rateBtn.textContent.trim();
    }
    var fontBtn = document.querySelector('[data-content-font].active .speech-rate-name, [data-analysis-font].active .speech-rate-name');
    var fontAcc = body.querySelector('.set-acc[data-acc="font"]');
    if (fontAcc) {
      if (fontBtn) {
        fontAcc.querySelector('.set-acc-summary').textContent = '当前：' + fontBtn.textContent.trim();
      } else {
        var qEl = document.getElementById('font-slider-question');
        var oEl = document.getElementById('font-slider-option');
        var aEl = document.getElementById('font-slider-analysis');
        var tEl = document.getElementById('font-slider-translation');
        if (qEl && oEl && aEl) {
          var qPct = Math.round((parseFloat(qEl.value) || 1.15) * 100);
          var oPct = Math.round((parseFloat(oEl.value) || 1.15) * 100);
          var aPct = Math.round((parseFloat(aEl.value) || 1.15) * 100);
          var parts = [qPct + '%', oPct + '%', aPct + '%'];
          if (tEl) parts.push(Math.round((parseFloat(tEl.value) || 1.15) * 100) + '%');
          fontAcc.querySelector('.set-acc-summary').textContent = '当前：自定义（' + parts.join('/') + '）';
        }
      }
    }
    var aiDesc = document.getElementById('settings-act-ai-desc');
    var aiAcc = body.querySelector('.set-acc[data-acc="ai"]');
    if (aiDesc && aiAcc) {
      aiAcc.querySelector('.set-acc-summary').textContent = aiDesc.textContent.trim().slice(0, 18);
    }
  }

  function closeAll(body) {
    body.querySelectorAll('.set-acc.open').forEach(function (o) {
      o.classList.remove('open');
      o.querySelector('.set-acc-body').style.display = 'none';
      o.querySelector('.set-acc-head').setAttribute('aria-expanded', 'false');
    });
  }

  function build() {
    var body = document.querySelector('#settings-drawer-overlay .drawer-body');
    if (!body || body.dataset.accReady) return;
    body.dataset.accReady = '1';

    var groups = body.querySelectorAll(':scope > .settings-category > .drawer-group');
    groups.forEach(function (group, index) {
      var isSherpa = group.id === 'sherpa-voice-group';
      var themeSeg = group.querySelector('#settings-theme-seg');
      var hasRate = !!group.querySelector('[data-speech-rate]');
      var hasFont = !!group.querySelector('[data-content-font], [data-analysis-font]');
      var isAI = !!group.querySelector('#settings-act-ai');

      var acc = document.createElement('div');
      acc.className = 'set-acc';
      if (group.classList.contains('desktop-only-group')) acc.classList.add('desktop-only-group');
      if (themeSeg) acc.dataset.acc = 'theme';
      else if (hasRate) acc.dataset.acc = 'rate';
      else if (hasFont) acc.dataset.acc = 'font';
      else if (isAI) acc.dataset.acc = 'ai';
      else if (group.querySelector('#settings-auto-next')) acc.dataset.acc = 'auto-next';
      else if (group.querySelector('#practice-dock-custom')) acc.dataset.acc = 'dock';

      var head = document.createElement('button');
      head.type = 'button';
      head.className = 'set-acc-head';
      head.setAttribute('aria-expanded', 'false');
      head.setAttribute('aria-controls', 'settings-module-' + index);
      head.innerHTML = '<span class="set-acc-title"></span>' +
        '<span class="set-acc-summary"></span>' +
        '<svg class="ic set-acc-chev" aria-hidden="true"><use href="#i-chevron-down"></use></svg>';
      head.querySelector('.set-acc-title').textContent = titleOf(group);

      var accBody = document.createElement('div');
      accBody.className = 'set-acc-body';
      accBody.id = 'settings-module-' + index;
      group.parentNode.insertBefore(acc, group);
      accBody.appendChild(group);
      acc.appendChild(head);
      acc.appendChild(accBody);

      if (isSherpa) {
        // 朗读音色组由 app 控制显隐（有原生桥才显示），同步到胶囊层
        var syncSherpa = function () {
          acc.style.display = (group.style.display === 'none') ? 'none' : '';
        };
        syncSherpa();
        if (window.MutationObserver) {
          new MutationObserver(syncSherpa).observe(group, { attributes: true, attributeFilter: ['style'] });
        }
      }

      head.addEventListener('click', function () {
        var wasOpen = acc.classList.contains('open');
        closeAll(body);
        try { localStorage.removeItem(OPEN_KEY); } catch (e) {}
        if (!wasOpen) {
          acc.classList.add('open');
          accBody.style.display = 'block';
          head.setAttribute('aria-expanded', 'true');
          try { localStorage.setItem(OPEN_KEY, titleOf(group)); } catch (e) {}
        }
        updateSummaries(body);
      });

      // 恢复上次展开的模块（音色组当前隐藏则不恢复）
      try {
        if (!isSherpa && localStorage.getItem(OPEN_KEY) === titleOf(group)) {
          acc.classList.add('open');
          accBody.style.display = 'block';
          head.setAttribute('aria-expanded', 'true');
        }
      } catch (e) {}
    });

    // 摘要需要实时反映内部点击及独立滑块拖动（主题/语速/字号/AI 状态）
    body.addEventListener('click', function () {
      setTimeout(function () { updateSummaries(body); }, 0);
    });
    body.addEventListener('input', function () {
      setTimeout(function () { updateSummaries(body); }, 0);
    });
    body.addEventListener('change', function () {
      setTimeout(function () { updateSummaries(body); }, 0);
    });
    updateSummaries(body);
    // app 初始化晚于 DOMContentLoaded（等题库加载），补一次摘要刷新
    setTimeout(function () { updateSummaries(body); }, 1200);
    setTimeout(function () { updateSummaries(body); }, 3000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', build);
  } else {
    build();
  }
})();

// ==========================================================================
// 刷题壳 · AI 助教设置增强（壳专属，cc-switch 式体验，不随 lianti 同步）
// --------------------------------------------------------------------------
// 填完 API 地址 + Key 后自动到上游拉取模型列表（/models，OpenAI 兼容），
// 模型以芯片形式点选填充（不再必须手动输入），选中后自动发一次最小请求
// 验证连通并显示延迟（ms）。纯增量 UI + 独立 fetch，不改 ai/*.js。
// ==========================================================================
(function () {
  'use strict';

  function buildAIEnhance() {
    var modelInput = document.getElementById('ai-set-model');
    var vInput = document.getElementById('ai-set-vmodel');
    var keyInput = document.getElementById('ai-set-key');
    var urlInput = document.getElementById('ai-set-baseurl');
    if (!modelInput || !vInput || !keyInput || !urlInput || modelInput.dataset.vpEnhanced) return;
    modelInput.dataset.vpEnhanced = '1';

    var statusEl = null, cachedList = null, cachedSig = '', fetchToken = 0, latencyToken = 0;

    function status(msg, cls) {
      if (!statusEl) return;
      statusEl.textContent = msg || '';
      statusEl.className = 'vp-model-status' + (cls ? ' ' + cls : '');
    }
    function base() {
      return (urlInput.value || '').trim().replace(/\/+$/, '').replace(/\/(?:chat\/completions|responses)$/i, '').replace(/\/+$/, '');
    }
    function apiKey() {
      if (window.AIClient && window.AIClient.cleanApiKey) return window.AIClient.cleanApiKey(keyInput.value);
      return (keyInput.value || '').replace(/[\r\n]+/g, '').trim().replace(/^Bearer\s+/i, '').trim();
    }
    function headers() {
      var h = { 'Content-Type': 'application/json' };
      var k = apiKey();
      if (k) h['Authorization'] = 'Bearer ' + k;
      return h;
    }
    function parseModels(data) {
      if (Array.isArray(data)) return data.map(x => typeof x === 'string' ? x : (x && x.id)).filter(Boolean);
      if (data && Array.isArray(data.data)) return data.data.map(x => x && x.id).filter(Boolean);
      if (data && Array.isArray(data.models)) return data.models.map(x => typeof x === 'string' ? x : (x && (x.id || x.name))).filter(Boolean);
      return [];
    }

    async function fetchList() {
      var b = base(), k = apiKey();
      if (!b || !k) { status('请先填写 API 地址和 API Key', 'err'); return null; }
      if (!/^https?:\/\//i.test(b)) { status('API 地址需以 http:// 或 https:// 开头', 'err'); return null; }
      var sig = b + '|' + k;
      if (cachedList && sig === cachedSig) return cachedList;
      var myToken = ++fetchToken;
      status('正在获取模型列表…');
      var candidates = [b + '/models'];
      if (!/\/v\d+$/.test(b)) candidates.push(b + '/v1/models');
      for (var i = 0; i < candidates.length; i++) {
        var timer = null;
        try {
          var ctl = new AbortController();
          timer = setTimeout(function () { ctl.abort(); }, 12000);
          var resp = await fetch(candidates[i], { headers: headers(), signal: ctl.signal });
          clearTimeout(timer); timer = null;
          if (myToken !== fetchToken) return null;
          if (!resp.ok) continue;
          var list = parseModels(await resp.json());
          if (list.length) {
            cachedList = list; cachedSig = sig;
            status('获取到 ' + list.length + ' 个模型，点选即填入');
            return list;
          }
        } catch (e) { /* 换候选地址重试 */ } finally {
          if (timer) clearTimeout(timer);
        }
      }
      if (myToken === fetchToken) status('获取失败：上游不支持 /models 或 Key 无效，可手动填写模型名', 'err');
      return null;
    }

    function renderChips(target) {
      var list = cachedList || [];
      var box = document.getElementById(target === 'vmodel' ? 'vp-vmodel-chips' : 'vp-model-chips');
      if (!box) return;
      box.innerHTML = '';
      var cur = (target === 'vmodel' ? vInput : modelInput).value.trim();
      list.slice(0, 60).forEach(function (id) {
        var c = document.createElement('button');
        c.type = 'button';
        c.className = 'vp-model-chip' + (id === cur ? ' on' : '');
        c.textContent = id;
        c.addEventListener('click', function () {
          (target === 'vmodel' ? vInput : modelInput).value = id;
          box.querySelectorAll('.vp-model-chip').forEach(x => x.classList.toggle('on', x.textContent === id));
          if (target !== 'vmodel') testLatency(id); // 主模型点选后自动验证延迟
        });
        box.appendChild(c);
      });
      if (!list.length) box.innerHTML = '<span class="vp-model-status">没有可用模型</span>';
    }

    async function testLatency(model) {
      var b = base(), k = apiKey();
      if (!b || !k || !model || !/^https?:\/\//i.test(b)) return;
      var myLat = ++latencyToken;
      status('正在测试 ' + model + ' …');
      var t0 = performance.now();
      try {
        if (window.AIClient && typeof window.AIClient.chat === 'function') {
          await window.AIClient.chat(
            { baseUrl: urlInput.value.trim(), apiKey: k, model: model },
            [{ role: 'user', content: 'ping' }],
            { maxTokens: 64, temperature: null, allowReasoningFallback: true, timeoutMs: 20000 }
          );
          if (myLat !== latencyToken) return;
          var ms = Math.round(performance.now() - t0);
          status('✓ ' + model + ' 跑通了 · 延迟 ' + ms + 'ms', 'ok');
          return;
        }
        var candidates = [b + '/chat/completions', b + '/v1/chat/completions'];
        var resp = null;
        for (var ci = 0; ci < candidates.length; ci++) {
          var ctl = new AbortController();
          var timer = setTimeout(function () { ctl.abort(); }, 20000);
          try {
            resp = await fetch(candidates[ci], {
              method: 'POST',
              headers: headers(),
              body: JSON.stringify({ model: model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 64, stream: false }),
              signal: ctl.signal
            });
          } finally {
            clearTimeout(timer);
          }
          if (myLat !== latencyToken) return;
          if (resp.status === 404 && ci < candidates.length - 1) continue;
          break;
        }
        if (myLat !== latencyToken) return;
        var ms2 = Math.round(performance.now() - t0);
        if (resp && resp.ok) {
          status('✓ ' + model + ' 跑通了 · 延迟 ' + ms2 + 'ms', 'ok');
        } else {
          status('✗ ' + model + ' 测试失败：HTTP ' + (resp ? resp.status : '?'), 'err');
        }
      } catch (e) {
        if (myLat !== latencyToken) return;
        status('✗ ' + model + ' 测试失败：' + String((e && e.message) || '网络错误或超时').slice(0, 90), 'err');
      }
    }

    function autoFillAndTest(list) {
      renderChips('model');
      if (!modelInput.value.trim() && list.length) modelInput.value = list[0];
      testLatency(modelInput.value.trim() || list[0]);
    }

    // ---- 注入 UI：模型列表按钮 + 芯片区 + 状态行 ----
    var mField = modelInput.closest('.ai-field');
    var row = document.createElement('div');
    row.className = 'ai-actions';
    row.innerHTML = '<button type="button" class="ai-btn vp-fetch-btn" id="vp-fetch-models">获取模型列表</button>' +
      '<span id="vp-model-status" class="vp-model-status"></span>';
    mField.appendChild(row);
    statusEl = row.querySelector('#vp-model-status');
    var chipsEl = document.createElement('div');
    chipsEl.className = 'vp-model-chips';
    chipsEl.id = 'vp-model-chips';
    mField.appendChild(chipsEl);

    var vField = vInput.closest('.ai-field');
    var vRow = document.createElement('div');
    vRow.className = 'ai-actions';
    vRow.innerHTML = '<button type="button" class="ai-btn vp-fetch-btn" id="vp-fetch-models-v">从模型列表选视觉模型</button>';
    vField.appendChild(vRow);
    var vChips = document.createElement('div');
    vChips.className = 'vp-model-chips';
    vChips.id = 'vp-vmodel-chips';
    vField.appendChild(vChips);

    document.getElementById('vp-fetch-models').addEventListener('click', async function () {
      var list = await fetchList();
      if (list) autoFillAndTest(list);
    });
    document.getElementById('vp-fetch-models-v').addEventListener('click', async function () {
      var list = await fetchList();
      if (list) renderChips('vmodel');
    });

    // ---- 自动流程：地址为合法 http(s) 且 Key 填好后自动拉列表 → 选默认模型 → 测延迟 ----
    var autoTimer = null, lastSig = '';
    function maybeAuto() {
      var b = base(), k = apiKey();
      var sig = b + '|' + k;
      if (!/^https?:\/\/[^/\s]+/i.test(b) || k.length < 8 || sig === lastSig) return;
      clearTimeout(autoTimer);
      autoTimer = setTimeout(async function () {
        var list = await fetchList();
        if (list) {
          lastSig = sig;
          autoFillAndTest(list);
        }
      }, 650);
    }
    [urlInput, keyInput].forEach(function (inp) {
      inp.addEventListener('blur', maybeAuto);
      inp.addEventListener('change', maybeAuto);
      inp.addEventListener('input', maybeAuto);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildAIEnhance);
  else buildAIEnhance();
})();

// ==========================================================================
// 刷题壳 · AI 设置字段工具：复制 / 粘贴 / 显示（壳专属）
// --------------------------------------------------------------------------
// API Key 是密码框，Android WebView 里长按复制/粘贴菜单不稳定（user-select
// 已全局豁免但部分机型键盘仍不给粘贴入口）。加显式按钮，读写走应用统一
// 剪贴板工具（原生桥 → Clipboard API → execCommand 三级兜底）。
// ==========================================================================
(function () {
  'use strict';

  function fieldTools(input, acts) {
    var field = input.closest('.ai-field');
    if (!field || field.querySelector('.vp-field-tools')) return;
    var bar = document.createElement('div');
    bar.className = 'vp-field-tools';
    acts.forEach(function (act) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'vp-field-btn';
      b.textContent = act.label;
      b.addEventListener('click', function (e) {
        e.preventDefault();
        var app = window.app;
        if (act.type === 'paste') {
          var done = function (text) {
            text = String(text || '').trim();
            if (!text) { if (app) app.showToast('剪贴板为空或未授权，请长按输入框粘贴'); return; }
            input.value = text;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            if (app) app.showToast('已粘贴（长度 ' + text.length + '）');
          };
          if (app && typeof app.readTextFromClipboard === 'function') {
            app.readTextFromClipboard().then(done);
          } else if (navigator.clipboard && navigator.clipboard.readText) {
            navigator.clipboard.readText().then(done).catch(function () { if (app) app.showToast('读取剪贴板失败，请长按输入框粘贴'); });
          } else if (app) {
            app.showToast('请长按输入框粘贴');
          }
        } else if (act.type === 'copy') {
          var v = input.value.trim();
          if (!v) { if (app) app.showToast('输入框是空的，没有可复制内容'); return; }
          if (app && typeof app.copyTextToClipboard === 'function') {
            app.copyTextToClipboard(v, '已复制到剪贴板');
          } else if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(v).then(function () {
              if (app) app.showToast('已复制到剪贴板');
            }).catch(function () {
              if (app) app.showToast('复制失败，请手动长按复制');
            });
          }
        } else if (act.type === 'show') {
          input.type = input.type === 'password' ? 'text' : 'password';
          b.textContent = input.type === 'password' ? '显示' : '隐藏';
        }
      });
      bar.appendChild(b);
    });
    field.appendChild(bar);
  }

  function buildFieldTools() {
    var key = document.getElementById('ai-set-key');
    var url = document.getElementById('ai-set-baseurl');
    if (key) fieldTools(key, [{ label: '粘贴', type: 'paste' }, { label: '复制', type: 'copy' }, { label: '显示', type: 'show' }]);
    if (url) fieldTools(url, [{ label: '粘贴', type: 'paste' }]);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildFieldTools);
  else buildFieldTools();
})();
