// Open-source device identity for local imports and WebDAV.
window.ShellActivation = (function () {
  'use strict';
  var _ephemeralFallbackUuid = '';
  /*SHA256-BEGIN*/
  function sha256Hex(str) {
    str = String(str == null ? '' : str);
    // 仅当包含非 Latin-1 字符（如中文 GPU 名称）时执行 UTF-8 编码，避免破坏 HMAC 传入的 0x80..0xFF 原始字节串
    if (/[^\x00-\xff]/.test(str)) {
      try { str = unescape(encodeURIComponent(str)); } catch (e) {}
    }
    function rr(v, a) { return (v >>> a) | (v << (32 - a)); }
    var maxWord = Math.pow(2, 32);
    var result = '';
    var words = [], asciiBitLength = str.length * 8;
    var hash = [], k = [], primeCounter = 0;
    var isComposite = {};
    for (var candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (var i = 0; i < 313; i += candidate) isComposite[i] = candidate;
        hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
      }
    }
    str += '\x80';
    while (str.length % 64 - 56) str += '\x00';
    for (i = 0; i < str.length; i++) {
      var j = str.charCodeAt(i);
      if (j >> 8) return '';
      words[i >> 2] |= j << ((3 - i) % 4) * 8;
    }
    words[words.length] = (asciiBitLength / maxWord) | 0;
    words[words.length] = asciiBitLength;
    for (j = 0; j < words.length;) {
      var w = words.slice(j, j += 16);
      var oldHash = hash.slice(0);
      for (i = 16; i < 64; i++) {
        var w15 = w[i - 15], w2 = w[i - 2];
        var s0 = rr(w15, 7) ^ rr(w15, 18) ^ (w15 >>> 3);
        var s1 = rr(w2, 17) ^ rr(w2, 19) ^ (w2 >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = hash[0], b = hash[1], c = hash[2], d = hash[3],
          e = hash[4], f = hash[5], g = hash[6], h = hash[7];
      for (i = 0; i < 64; i++) {
        var S1 = rr(e, 6) ^ rr(e, 11) ^ rr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var temp1 = (h + S1 + ch + k[i] + w[i]) | 0;
        var S0 = rr(a, 2) ^ rr(a, 13) ^ rr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + temp1) | 0;
        d = c; c = b; b = a; a = (temp1 + temp2) | 0;
      }
      hash[0] = (hash[0] + a) | 0; hash[1] = (hash[1] + b) | 0;
      hash[2] = (hash[2] + c) | 0; hash[3] = (hash[3] + d) | 0;
      hash[4] = (hash[4] + e) | 0; hash[5] = (hash[5] + f) | 0;
      hash[6] = (hash[6] + g) | 0; hash[7] = (hash[7] + h) | 0;
    }
    // 只输出前 8 个字（质数填充循环把 hash 数组撑到了 64 项，其余是废位）
    for (i = 0; i < 8; i++) {
      for (j = 3; j + 1; j--) {
        var b8 = (hash[i] >> (j * 8)) & 255;
        result += ((b8 >> 4).toString(16)) + ((b8 & 15).toString(16));
      }
    }
    return result;
  }
  /*SHA256-END*/
  /*DEVICE-ID-BEGIN*/
  function randomHex(n) {
    var out = '';
    try {
      if (window.crypto && crypto.getRandomValues) {
        var buf = new Uint8Array(n);
        crypto.getRandomValues(buf);
        for (var i = 0; i < n; i++) out += (buf[i] & 255).toString(16).padStart(2, '0');
        return out;
      }
    } catch (e) {}
    for (var k = 0; k < n * 2; k++) out += Math.floor(Math.random() * 16).toString(16);
    return out;
  }

  // 非原生桥环境（iOS / PWA / 浏览器）：剔除易变因子（时区/语言/缩放/屏幕旋转方向）的降级兜底指纹
  function getHardwareFingerprint() {
    var parts = [];
    try {
      var sw = Number(window.screen && window.screen.width) || 0;
      var sh = Number(window.screen && window.screen.height) || 0;
      parts.push(Math.min(sw, sh) + 'x' + Math.max(sw, sh));
      parts.push((window.screen && window.screen.colorDepth) || 24);
    } catch (e) {}

    try {
      parts.push(navigator.hardwareConcurrency || 4);
      parts.push(navigator.maxTouchPoints || 5);
      parts.push(navigator.platform || '');
    } catch (e) {}

    try {
      var canvas = document.createElement('canvas');
      var gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (gl) {
        var ext = gl.getExtension('WEBGL_debug_renderer_info');
        if (ext) {
          parts.push(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
          parts.push(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || '');
        }
      }
    } catch (e) {}

    try {
      var cvs = document.createElement('canvas');
      cvs.width = 160;
      cvs.height = 40;
      var ctx = cvs.getContext('2d');
      if (ctx) {
        ctx.textBaseline = 'top';
        ctx.font = "14px 'Arial'";
        ctx.fillStyle = '#f60';
        ctx.fillRect(10, 1, 62, 20);
        ctx.fillStyle = '#069';
        ctx.fillText('QuizShell<iOS>', 2, 15);
        ctx.fillStyle = 'rgba(102, 204, 0, 0.7)';
        ctx.fillText('QuizShell<iOS>', 4, 17);
        parts.push(cvs.toDataURL().slice(-40));
      }
    } catch (e) {}

    var raw = parts.join('###');
    return sha256Hex(raw).toUpperCase().slice(0, 16);
  }

  var DEVICE_UUID_KEY = 'quiz_device_uuid';
  var ACT_META_DB = 'quizshell_act_meta';
  var ACT_META_STORE = 'kv';
  var _cachedStableUuid = '';

  function openActMetaDb() {
    return new Promise(function (resolve) {
      var settled = false;
      var done = function (db) { if (!settled) { settled = true; resolve(db); } };
      if (typeof indexedDB === 'undefined' || !indexedDB || typeof indexedDB.open !== 'function') {
        return done(null);
      }
      var timer = setTimeout(function () { done(null); }, 800);
      try {
        var req = indexedDB.open(ACT_META_DB, 1);
        req.onupgradeneeded = function () {
          try {
            var db = req.result;
            if (!db.objectStoreNames.contains(ACT_META_STORE)) db.createObjectStore(ACT_META_STORE);
          } catch (_) {}
        };
        req.onsuccess = function () { clearTimeout(timer); done(req.result || null); };
        req.onerror = function () { clearTimeout(timer); done(null); };
        req.onblocked = function () { clearTimeout(timer); done(null); };
      } catch (_) {
        clearTimeout(timer);
        done(null);
      }
    });
  }

  function readDeviceUuidIdb() {
    return openActMetaDb().then(function (db) {
      if (!db) return '';
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(ACT_META_STORE, 'readonly');
          var req = tx.objectStore(ACT_META_STORE).get(DEVICE_UUID_KEY);
          req.onsuccess = function () {
            try { db.close(); } catch (_) {}
            resolve(typeof req.result === 'string' ? req.result : '');
          };
          req.onerror = function () { try { db.close(); } catch (_) {} resolve(''); };
          tx.onabort = function () { try { db.close(); } catch (_) {} resolve(''); };
        } catch (_) {
          try { db.close(); } catch (__) {}
          resolve('');
        }
      });
    });
  }

  function writeDeviceUuidIdb(val) {
    if (!val) return Promise.resolve(false);
    return openActMetaDb().then(function (db) {
      if (!db) return false;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(ACT_META_STORE, 'readwrite');
          tx.objectStore(ACT_META_STORE).put(String(val), DEVICE_UUID_KEY);
          tx.oncomplete = function () { try { db.close(); } catch (_) {} resolve(true); };
          tx.onerror = function () { try { db.close(); } catch (_) {} resolve(false); };
          tx.onabort = function () { try { db.close(); } catch (_) {} resolve(false); };
        } catch (_) {
          try { db.close(); } catch (__) {}
          resolve(false);
        }
      });
    });
  }

  function validUuid(u) {
    return typeof u === 'string' && u.length >= 10 && !u.includes('ephemeral');
  }

  function generateStableFallbackUuid() {
    var rnd = randomHex(8).toUpperCase();
    if (rnd && rnd.length >= 16) return 'DEV:' + rnd;
    var hw = getHardwareFingerprint();
    return 'DEV:' + (hw || randomHex(8).toUpperCase());
  }

  var _ensureUuidPromise = null;

  /**
   * 异步确保无原生桥环境下生成并双写持久化（localStorage + IndexedDB）稳定设备 UUID。
   * 并发调用共享同一 Promise，避免冷启动竞态派生出双 UUID 导致本地加密题库无法解密。
   */
  async function ensureStableDeviceId() {
    var b = window.__SecurityEngine;
    if (b && typeof b.getAndroidId === 'function') {
      try {
        var aid = b.getAndroidId();
        if (aid) return 'AND:' + aid;
      } catch (e) {}
    }
    if (validUuid(_cachedStableUuid)) return _cachedStableUuid;
    if (_ensureUuidPromise) return _ensureUuidPromise;
    _ensureUuidPromise = (async function () {
      var lsVal = '';
      try { lsVal = localStorage.getItem(DEVICE_UUID_KEY) || ''; } catch (_) {}
      if (validUuid(lsVal)) {
        _cachedStableUuid = lsVal;
        await writeDeviceUuidIdb(lsVal);
        return lsVal;
      }
      var idbVal = await readDeviceUuidIdb();
      if (validUuid(idbVal)) {
        _cachedStableUuid = idbVal;
        try { localStorage.setItem(DEVICE_UUID_KEY, idbVal); } catch (_) {}
        return idbVal;
      }
      var fresh = generateStableFallbackUuid();
      _cachedStableUuid = fresh;
      try { localStorage.setItem(DEVICE_UUID_KEY, fresh); } catch (_) {}
      await writeDeviceUuidIdb(fresh);
      return fresh;
    })().finally(function () {
      _ensureUuidPromise = null;
    });
    return _ensureUuidPromise;
  }

  function getDeviceId() {
    var b = window.__SecurityEngine;
    if (b && typeof b.getAndroidId === 'function') {
      try {
        var aid = b.getAndroidId();
        if (aid) return 'AND:' + aid;
      } catch (e) {}
    }
    if (validUuid(_cachedStableUuid)) return _cachedStableUuid;
    try {
      var u = localStorage.getItem(DEVICE_UUID_KEY);
      if (validUuid(u)) {
        _cachedStableUuid = u;
        return u;
      }
    } catch (e) {}
    if (!validUuid(_ephemeralFallbackUuid)) {
      _ephemeralFallbackUuid = generateStableFallbackUuid();
    }
    return _ephemeralFallbackUuid;
  }

  /*DEVICE-ID-END*/
  return Object.freeze({ getDeviceId, ensureStableDeviceId });
})();
