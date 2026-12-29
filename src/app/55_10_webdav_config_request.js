// [分片→app.js] WebDAV 配置与预设、口令加密保存、请求封装、分片构建、连接测试｜只改分片；改完 npm run build:app
QuizFeatures.define(class WebdavConfigRequest {
  // ================= 🌐 WebDAV 跨网无感增量同步 & iOS 备份守护 =================

  /** 返回内置常用 WebDAV 网盘预设列表（坚果云 / Nextcloud / AList / 自定义）。 */
  getWebdavPresets() {
    return {
      jianguoyun: {
        label: '坚果云 (推荐)',
        serverUrl: 'https://dav.jianguoyun.com/dav/',
        hint: '坚果云请使用网页端「账户信息 → 安全选项 → 第三方应用管理」生成的专用应用密码，不可用登录密码。'
      },
      nextcloud: {
        label: 'Nextcloud / OwnCloud',
        serverUrl: 'https://your-host/remote.php/dav/files/USERNAME/',
        hint: '请将地址中的 your-host 与 USERNAME 替换为你的真实服务器与用户名。'
      },
      alist: {
        label: 'AList / OpenList 网盘聚合',
        serverUrl: 'https://your-host/dav/',
        hint: '支持挂载阿里云盘、夸克、115、OneDrive 等为标准 WebDAV 端点（网页端需在服务端开启 CORS）。'
      },
      custom: {
        label: '自定义 WebDAV',
        serverUrl: '',
        hint: '填写任意标准 WebDAV 根路径（如 https://dav.example.com/dav/）。'
      }
    };
  }

  /** 读取本机 WebDAV 同步配置（独立存储于 quiz_webdav_cfg_v1，绝不导出到备份包）。 */
  loadWebdavConfig() {
    const defaults = {
      enabled: false,
      autoSync: true,
      preset: 'jianguoyun',
      serverUrl: '',
      username: '',
      passwordEnc: '',
      remoteDir: 'QuizShellSync',
      syncIntervalMin: 5,
      lastSyncAt: 0,
      lastSyncSummary: '',
      lastManifestEtag: '',
      lastRemoteRev: 0,
      lastPushedHashes: {},
      lastError: ''
    };
    try {
      const raw = safeStorage.get('quiz_webdav_cfg_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return Object.assign({}, defaults, parsed, {
            lastPushedHashes: (parsed.lastPushedHashes && typeof parsed.lastPushedHashes === 'object')
              ? parsed.lastPushedHashes
              : {}
          });
        }
      }
    } catch (_) {}
    return defaults;
  }

  /** 持久化更新 WebDAV 同步配置。 */
  saveWebdavConfig(patch, requireSave = false) {
    const cur = this.loadWebdavConfig();
    const next = Object.assign({}, cur, patch || {});
    if (!next.remoteDir || !String(next.remoteDir).trim()) {
      next.remoteDir = 'QuizShellSync';
    }
    const targetChanged = ['serverUrl', 'username', 'remoteDir'].some(key => next[key] !== cur[key]);
    if (targetChanged) {
      Object.assign(next, {
        lastManifestEtag: '', lastRemoteRev: 0, lastPushedHashes: {},
        lastSyncAt: 0, lastSyncSummary: '', lastError: ''
      });
    }
    if (!safeStorage.set('quiz_webdav_cfg_v1', JSON.stringify(next))) {
      if (requireSave) throw new Error('无法保存 WebDAV 配置，请检查本地存储');
      return cur;
    }
    if (targetChanged || next.passwordEnc !== cur.passwordEnc || next.enabled !== cur.enabled) {
      this._webdavConfigRevision = (this._webdavConfigRevision || 0) + 1;
      this._webdavBackoffUntil = 0;
      this._webdavFailStreak = 0;
    }
    return next;
  }

  _utf8ToBase64(str) {
    const s = String(str == null ? '' : str);
    if (typeof TextEncoder !== 'undefined') {
      const bytes = new TextEncoder().encode(s);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    }
    return btoa(unescape(encodeURIComponent(s)));
  }

  _base64ToUtf8(b64) {
    const s = String(b64 || '').trim();
    if (!s) return '';
    try {
      const bin = atob(s);
      if (typeof TextDecoder !== 'undefined') {
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        return new TextDecoder('utf-8').decode(u8);
      }
      return decodeURIComponent(escape(bin));
    } catch (_) {
      return '';
    }
  }

  /** 获取用于本机 WebDAV 口令加密的设备绑定种子。 */
  _getWebdavDeviceKeySeed() {
    let devId = '';
    try {
      if (window.ShellActivation && typeof window.ShellActivation.getDeviceId === 'function') {
        devId = String(window.ShellActivation.getDeviceId() || '').trim();
      }
    } catch (_) {}
    if (!devId) {
      devId = String(safeStorage.get('quiz_webdav_local_seed_v1') || '').trim();
      if (!devId) {
        const randBytes = new Uint8Array(16);
        if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
          crypto.getRandomValues(randBytes);
        } else {
          for (let i = 0; i < randBytes.length; i++) randBytes[i] = Math.floor(Math.random() * 256);
        }
        devId = Array.from(randBytes, b => b.toString(16).padStart(2, '0')).join('');
        safeStorage.set('quiz_webdav_local_seed_v1', devId);
      }
    }
    const origin = (typeof location !== 'undefined' && location && location.origin) ? String(location.origin) : 'local';
    return `QZ_WEBDAV_PW_V1|${devId}|${origin}`;
  }

  /** 使用 SHA-256 计数器模式生成指定长度的密钥流。 */
  _deriveWebdavKeystream(seedStr, saltBytes, length) {
    const enc = typeof TextEncoder !== 'undefined'
      ? (s) => new TextEncoder().encode(s)
      : (s) => {
          const u = unescape(encodeURIComponent(s));
          const a = new Uint8Array(u.length);
          for (let i = 0; i < u.length; i++) a[i] = u.charCodeAt(i);
          return a;
        };
    const out = new Uint8Array(length);
    const seedBytes = enc(seedStr);
    const hasSha = typeof window !== 'undefined' && window.QuizCrypto && typeof window.QuizCrypto.sha256Raw === 'function';
    let offset = 0;
    let counter = 0;
    while (offset < length) {
      const ctrBytes = enc(`|${counter++}|`);
      const input = new Uint8Array(seedBytes.length + ctrBytes.length + saltBytes.length);
      input.set(seedBytes, 0);
      input.set(ctrBytes, seedBytes.length);
      input.set(saltBytes, seedBytes.length + ctrBytes.length);
      let block;
      if (hasSha) {
        block = window.QuizCrypto.sha256Raw(input);
      } else {
        block = new Uint8Array(32);
        let h = 2166136261 >>> 0;
        for (let i = 0; i < input.length; i++) {
          h ^= input[i];
          h = Math.imul(h, 16777619) >>> 0;
        }
        for (let i = 0; i < 32; i++) {
          h ^= (h << 13) >>> 0;
          h ^= h >>> 17;
          h ^= (h << 5) >>> 0;
          block[i] = (h >>> ((i % 4) * 8)) & 0xff;
        }
      }
      const take = Math.min(block.length, length - offset);
      out.set(block.subarray(0, take), offset);
      offset += take;
    }
    return out;
  }

  /** 使用随机盐 + 设备绑定密钥流加密本地保存的 WebDAV 应用密码（避免明文 Base64 存储）。 */
  _encryptWebdavPassword(plain) {
    const s = String(plain == null ? '' : plain);
    if (!s) return '';
    const plainBytes = typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(s)
      : (() => {
          const u = unescape(encodeURIComponent(s));
          const a = new Uint8Array(u.length);
          for (let i = 0; i < u.length; i++) a[i] = u.charCodeAt(i);
          return a;
        })();
    const salt = new Uint8Array(8);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(salt);
    } else {
      for (let i = 0; i < salt.length; i++) salt[i] = Math.floor(Math.random() * 256);
    }
    const ks = this._deriveWebdavKeystream(this._getWebdavDeviceKeySeed(), salt, plainBytes.length);
    const out = new Uint8Array(salt.length + plainBytes.length);
    out.set(salt, 0);
    for (let i = 0; i < plainBytes.length; i++) {
      out[salt.length + i] = plainBytes[i] ^ ks[i];
    }
    let bin = '';
    for (let i = 0; i < out.length; i++) bin += String.fromCharCode(out[i]);
    return 'QZWD1:' + btoa(bin);
  }

  /** 解码本机保存的 WebDAV 应用密码（同时兼容新版 QZWD1 密文与旧版纯 Base64）。 */
  getWebdavPlainPassword(cfg = null) {
    const c = cfg || this.loadWebdavConfig();
    if (!c.passwordEnc) return '';
    const encVal = String(c.passwordEnc);
    if (encVal.startsWith('QZWD1:')) {
      try {
        const bin = atob(encVal.slice(6));
        if (bin.length < 8) return '';
        const raw = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) raw[i] = bin.charCodeAt(i);
        const salt = raw.subarray(0, 8);
        const cipher = raw.subarray(8);
        const ks = this._deriveWebdavKeystream(this._getWebdavDeviceKeySeed(), salt, cipher.length);
        const plain = new Uint8Array(cipher.length);
        for (let i = 0; i < cipher.length; i++) plain[i] = cipher[i] ^ ks[i];
        if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(plain);
        let pBin = '';
        for (let i = 0; i < plain.length; i++) pBin += String.fromCharCode(plain[i]);
        return decodeURIComponent(escape(pBin));
      } catch (_) {
        return '';
      }
    }
    return this._base64ToUtf8(encVal);
  }

  /** 将 WebDAV 持久化配置回填至弹窗表单并刷新最近状态。 */
  refreshWebdavForm() {
    const cfg = this.loadWebdavConfig();
    const presets = this.getWebdavPresets();
    const presetSel = document.getElementById('webdav-preset-select');
    const urlInput = document.getElementById('webdav-server-url');
    const userInput = document.getElementById('webdav-username');
    const passInput = document.getElementById('webdav-password');
    const dirInput = document.getElementById('webdav-remote-dir');
    const autoChk = document.getElementById('webdav-autosync-toggle');
    const hintEl = document.getElementById('webdav-preset-hint');

    if (presetSel) presetSel.value = presets[cfg.preset] ? cfg.preset : 'custom';
    document.querySelectorAll?.('[data-webdav-preset]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.webdavPreset===presetSel?.value)));
    if (urlInput && !urlInput.value.trim()) {
      urlInput.value = cfg.serverUrl || (presets[cfg.preset] && presets[cfg.preset].serverUrl) || '';
    }
    if (userInput && !userInput.value.trim() && cfg.username) {
      userInput.value = cfg.username;
    }
    if (passInput && !passInput.value) {
      const plain = this.getWebdavPlainPassword(cfg);
      if (plain) passInput.value = plain;
    }
    if (dirInput && !dirInput.value.trim()) {
      dirInput.value = cfg.remoteDir || 'QuizShellSync';
    }
    if (autoChk) {
      autoChk.checked = cfg.autoSync !== false;
    }
    if (hintEl) {
      const curPreset = (presetSel && presetSel.value) || cfg.preset || 'jianguoyun';
      hintEl.textContent = (presets[curPreset] && presets[curPreset].hint) || presets.custom.hint;
    }
    if (cfg.lastSyncAt) {
      const dt = new Date(cfg.lastSyncAt);
      const timeStr = `${dt.getMonth() + 1}/${dt.getDate()} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
      const summary = cfg.lastSyncSummary ? ` · ${cfg.lastSyncSummary}` : '';
      this.setLanSyncStatus('webdav', `上次增量同步：${timeStr}（v${cfg.lastRemoteRev || 0}${summary}）`, 'ok');
    } else if (cfg.lastError) {
      this.setLanSyncStatus('webdav', `上次自动同步未完成：${cfg.lastError}`, 'err');
    } else {
      this.setLanSyncStatus('webdav', '支持坚果云 / Nextcloud / AList：按题库分片比对哈希，无改动 0 流量跳过，有改动后台静默增量同步', '');
    }
  }

  /** 切换 WebDAV 服务商预设，自动填充默认地址与操作提示。 */
  applyWebdavPreset(presetKey) {
    const presets = this.getWebdavPresets();
    const p = presets[presetKey] || presets.custom;
    const urlInput = document.getElementById('webdav-server-url');
    const hintEl = document.getElementById('webdav-preset-hint');
    if (urlInput && p.serverUrl) {
      urlInput.value = p.serverUrl;
    }
    if (hintEl) hintEl.textContent = p.hint || '';
    this.saveWebdavConfig({ preset: presetKey });
    document.querySelectorAll?.('[data-webdav-preset]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.webdavPreset===presetKey)));
  }

  /** 从 WebDAV 表单读取并校验输入，持久化后返回完整运行态凭证。 */
  saveWebdavFormConfig(opts = {}) {
    const cfg = this.loadWebdavConfig();
    const presetSel = document.getElementById('webdav-preset-select');
    const urlInput = document.getElementById('webdav-server-url');
    const userInput = document.getElementById('webdav-username');
    const passInput = document.getElementById('webdav-password');
    const dirInput = document.getElementById('webdav-remote-dir');
    const autoChk = document.getElementById('webdav-autosync-toggle');

    const serverUrl = String((urlInput ? urlInput.value : '') || cfg.serverUrl || '').trim().replace(/\/+$/, '');
    const username = String((userInput ? userInput.value : '') || cfg.username || '').trim();
    const rawPass = passInput ? String(passInput.value || '') : this.getWebdavPlainPassword(cfg);
    const remoteDirRaw = String((dirInput ? dirInput.value : '') || cfg.remoteDir || 'QuizShellSync').trim();
    const remoteDir = remoteDirRaw.replace(/^\/+|\/+$/g, '').replace(/\.\./g, '') || 'QuizShellSync';
    const preset = (presetSel && presetSel.value) || cfg.preset || 'custom';
    const autoSync = autoChk ? Boolean(autoChk.checked) : (cfg.autoSync !== false);

    if (!opts.allowIncomplete) {
      if (!serverUrl || !/^https?:\/\//i.test(serverUrl)) {
        throw new Error('请填写有效的 WebDAV 服务器地址（需以 http:// 或 https:// 开头）');
      }
      if (!username || !rawPass) {
        throw new Error('请填写 WebDAV 账号与密码（坚果云需使用第三方应用密码）');
      }
    }

    const next = this.saveWebdavConfig({
      enabled: opts.enabled != null ? Boolean(opts.enabled) : Boolean(serverUrl && username && rawPass),
      autoSync,
      preset,
      serverUrl,
      username,
      passwordEnc: rawPass ? this._encryptWebdavPassword(rawPass) : '',
      remoteDir
    }, true);
    return {
      cfg: next,
      serverUrl,
      username,
      password: rawPass,
      remoteDir
    };
  }

  _webdavJoinUrl(baseUrl, ...parts) {
    let cur = String(baseUrl || '').trim().replace(/\/+$/, '');
    parts.forEach(part => {
      const segs = String(part || '').split('/').filter(Boolean);
      segs.forEach(seg => {
        cur += '/' + encodeURIComponent(seg);
      });
    });
    return cur;
  }

  /** 跨平台 WebDAV 统一 HTTP 请求层：桌面端/安卓端优先走原生代理绕过 CORS，纯 Web 端回退 fetch。 */
  async _webdavRequest(method, url, opts = {}) {
    const m = String(method || 'GET').trim().toUpperCase();
    const timeoutMs = Number(opts.timeoutMs) || 20000;
    const headers = Object.assign({}, opts.headers || {});
    if (opts.username != null && opts.password != null && !headers.Authorization) {
      headers.Authorization = 'Basic ' + this._utf8ToBase64(`${opts.username}:${opts.password}`);
    }
    const bodyText = opts.body != null ? String(opts.body) : null;
    const bridge = (typeof window !== 'undefined' && window.__SecurityEngine) ? window.__SecurityEngine : null;

    if (bridge && typeof bridge.webdavHttpRequestAsync === 'function') {
      const host = typeof window !== 'undefined' ? window : globalThis;
      if (!host.__webdavHttpPending) host.__webdavHttpPending = new Map();
      if (!host.__onWebdavHttpDone) {
        host.__onWebdavHttpDone = function (reqId, payload) {
          const map = host.__webdavHttpPending;
          const entry = map && map.get(String(reqId));
          if (!entry) return;
          map.delete(String(reqId));
          clearTimeout(entry.timer);
          entry.resolve(payload);
        };
      }
      const reqId = 'wd_' + ((this._webdavAsyncSeq = (this._webdavAsyncSeq || 0) + 1)) + '_' + Date.now();
      const map = host.__webdavHttpPending;
      let rawRes;
      let fallbackToSync = false;
      try {
        rawRes = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            if (!map.has(reqId)) return;
            map.delete(reqId);
            reject(new Error('WebDAV 请求超时，请检查网络或服务器响应速度'));
          }, Math.max(1000, timeoutMs) + 5000);
          map.set(reqId, { resolve, reject, timer });
          let accepted = false;
          try {
            accepted = Boolean(bridge.webdavHttpRequestAsync(reqId, m, url, JSON.stringify(headers), bodyText, timeoutMs));
          } catch (_) {
            accepted = false;
          }
          if (!accepted) {
            clearTimeout(timer);
            map.delete(reqId);
            fallbackToSync = true;
            resolve(null);
          }
        });
      } catch (err) {
        throw err;
      }
      if (!fallbackToSync) {
        let parsed = rawRes;
        if (typeof rawRes === 'string') {
          try {
            parsed = JSON.parse(rawRes);
          } catch (_) {
            parsed = { ok: false, status: 0, headers: {}, error: 'invalid_native_webdav_response' };
          }
        }
        const status = Number(parsed && parsed.status) || 0;
        const respHeaders = (parsed && parsed.headers && typeof parsed.headers === 'object') ? parsed.headers : {};
        const text = (parsed && parsed.text != null) ? String(parsed.text) : '';
        if (!status && parsed && parsed.error) {
          throw new Error(`WebDAV 连接失败：${parsed.error}`);
        }
        return {
          ok: status >= 200 && status < 300,
          status,
          text,
          headers: respHeaders
        };
      }
      if (typeof bridge.webdavHttpRequest !== 'function') {
        throw new Error('WebDAV 连接失败：原生请求队列不可用');
      }
    }

    if (bridge && typeof bridge.webdavHttpRequest === 'function') {
      const isAndroidSyncStr = !(typeof window !== 'undefined' && window.__QUIZSHELL_DESKTOP__);
      let rawRes;
      if (isAndroidSyncStr) {
        rawRes = await Promise.resolve(bridge.webdavHttpRequest(m, url, JSON.stringify(headers), bodyText, timeoutMs));
      } else {
        rawRes = await Promise.resolve(bridge.webdavHttpRequest(m, url, headers, bodyText, timeoutMs));
      }
      let parsed = rawRes;
      if (typeof rawRes === 'string') {
        try {
          parsed = JSON.parse(rawRes);
        } catch (_) {
          parsed = { ok: false, status: 0, headers: {}, error: 'invalid_native_webdav_response' };
        }
      }
      const status = Number(parsed && parsed.status) || 0;
      const respHeaders = (parsed && parsed.headers && typeof parsed.headers === 'object') ? parsed.headers : {};
      const text = (parsed && parsed.text != null) ? String(parsed.text) : '';
      if (!status && parsed && parsed.error) {
        throw new Error(`WebDAV 连接失败：${parsed.error}`);
      }
      return {
        ok: status >= 200 && status < 300,
        status,
        text,
        headers: respHeaders
      };
    }

    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    try {
      const resp = await fetch(url, {
        method: m,
        headers,
        body: (m === 'PUT' || m === 'PROPFIND') ? bodyText : undefined,
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        signal: ctl ? ctl.signal : undefined
      });
      const respHeaders = {};
      if (resp.headers && typeof resp.headers.get === 'function') {
        ['etag', 'last-modified', 'content-type'].forEach(hk => {
          const hv = resp.headers.get(hk);
          if (hv) respHeaders[hk] = hv;
        });
      }
      const text = (m === 'HEAD' || resp.status === 304) ? '' : await resp.text();
      return {
        ok: resp.ok,
        status: resp.status,
        text,
        headers: respHeaders
      };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('WebDAV 请求超时，请检查网络或服务器响应速度');
      }
      if (err && err.name === 'TypeError') {
        throw new Error('浏览器跨域（CORS）或网络阻断了 WebDAV 直连：iOS/网页端请使用支持 CORS 的 WebDAV 网关（如 AList/反代），或使用电脑/安卓端原生同步、或 .qsbak 文件互传');
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** 确定性 JSON 序列化（按对象键字典序排列），保证跨端同数据算出完全一致的增量哈希。 */
  _webdavStableStringify(val) {
    if (val === null || val === undefined) return 'null';
    if (typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) {
      return '[' + Array.from(val, v => this._webdavStableStringify(v)).join(',') + ']';
    }
    const keys = Object.keys(val).filter(k => val[k] !== undefined).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + this._webdavStableStringify(val[k])).join(',') + '}';
  }

  /** 零异步 FNV-1a 64-bit 哈希 + 长度签名，用于极速判断分片是否发生变化。 */
  _webdavFastHash(str) {
    const s = String(str || '');
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= (c + (i & 255));
      h2 = Math.imul(h2, 0x01000193) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0') + '_' + s.length;
  }

  /** 同一题库的不同版本使用不同文件，只有最后提交的清单决定读取哪个版本。 */
  _webdavSafeBankFileKey(bankKey, contentHash) {
    const raw = String(bankKey || 'unknown');
    const cleaned = raw.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'bank';
    const hash = this._webdavFastHash(raw).slice(0, 8);
    return `bank_${cleaned}_${hash}_${contentHash}.json`;
  }

  async _readWebdavShard(dirUrl, file, hash, credentials, request = this._webdavRequest.bind(this)) {
    if (typeof file !== 'string' || !/^[a-zA-Z0-9_-]+\.json$/.test(file)) {
      throw new Error('远端清单包含无效的分片文件名');
    }
    const res = await request('GET', dirUrl + '/' + encodeURIComponent(file), credentials);
    if (res.status !== 200) {
      throw new Error(`拉取分片 ${file} 失败（HTTP ${res.status}）`);
    }
    let data;
    try {
      data = JSON.parse(res.text);
    } catch (_) {
      throw new Error(`远端分片 ${file} 格式损坏`);
    }
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        this._webdavFastHash(this._webdavStableStringify(data)) !== hash) {
      throw new Error(`远端分片 ${file} 与清单不一致，请重试同步`);
    }
    return data;
  }

  /** 将当前本地全量记录切片为 meta 分片与按题库独立的 bank 分片。 */
  buildWebdavShards() {
    this.flushAllPendingSaves();
    const full = this.buildBackupPayload();
    const metaCore = {
      app: full.app || (globalThis.__BRAND_CONFIG__?.appFullTitle || '刷题壳'),
      version: full.version || 2,
      vocab: full.vocab || [],
      vocabByBank: full.vocabByBank || {},
      lessonArchive: full.lessonArchive || [],
      bankRefs: Object.fromEntries(Object.entries(full.banks||{}).map(([id,b])=>[id,{
        name:b.name,stableBankId:b.stableBankId,revision:b.revision,contentStamp:b.contentStamp,mappingStamp:b.mappingStamp
      }])),
      examConfig: full.examConfig || null,
      examPlanConfig: full.examPlanConfig || null,
      dailyStats: full.dailyStats || {},
      settings: full.settings || {}
    };
    const metaJson = this._webdavStableStringify(metaCore);
    const metaHash = this._webdavFastHash(metaJson);

    const bankShards = {};
    const banksMap = full.banks || {};
    Object.keys(banksMap).sort().forEach(bankKey => {
      const bankData = banksMap[bankKey] || {};
      const json = this._webdavStableStringify(bankData);
      const hash = this._webdavFastHash(json);
      bankShards[bankKey] = {
        key: bankKey,
        file: this._webdavSafeBankFileKey(bankKey, hash),
        name: bankData.name || bankKey,
        hash,
        json
      };
    });

    return { metaCore, metaHash, metaJson, bankShards };
  }

  /** 逐级确保 WebDAV 远端同步目录存在。 */
  async _ensureWebdavRemoteDir(serverUrl, remoteDir, username, password, request = this._webdavRequest.bind(this)) {
    const segments = String(remoteDir || 'QuizShellSync').split('/').filter(Boolean);
    let accParts = [];
    for (let i = 0; i < segments.length; i++) {
      accParts.push(segments[i]);
      const dirUrl = this._webdavJoinUrl(serverUrl, ...accParts) + '/';
      const res = await request('MKCOL', dirUrl, { username, password, timeoutMs: 15000 });
      if (res.status === 401) {
        throw new Error('WebDAV 鉴权失败（401）：请核对账号及专用应用密码');
      }
      if (res.status === 403) {
        throw new Error('WebDAV 目录无创建/写入权限（403）');
      }
      if (res.status === 404) {
        throw new Error('WebDAV 根地址不存在（404），请检查路径是否包含 /dav/ 或用户名目录');
      }
      // 201 Created / 200 OK / 405 Method Not Allowed(目录已存在) / 301 / 409(部分服务表示已存在)
      if (![200, 201, 204, 301, 405, 409].includes(res.status)) {
        throw new Error(`创建远端同步目录失败（HTTP ${res.status}）`);
      }
    }
    return this._webdavJoinUrl(serverUrl, ...segments);
  }

  /** 测试 WebDAV 账号与目录读写连通性。 */
  async testWebdavConnection() {
    if(this._webdavTesting)return {ok:false,error:'连接测试正在进行'};
    this._webdavTesting=true;
    const btn=document.getElementById('webdav-test-btn');if(btn)btn.disabled=true;
    const lights=Array.from(document.querySelectorAll?.('[data-webdav-step]')||[]);
    const step=(index,status,text)=>{const el=lights[index];if(el){el.dataset.status=status;const label=el.querySelector('span');if(label)label.textContent=text;}};
    lights.forEach((_,i)=>step(i,'waiting','待测试'));
    let index=0,probe='',created=false,ctx;
    try {
      step(0,'active','连接中');
      ctx=this.saveWebdavFormConfig({enabled:true});
      const revision=this._webdavConfigRevision;
      const fields=['webdav-server-url','webdav-username','webdav-password','webdav-remote-dir','webdav-preset-select'];
      const formState=()=>JSON.stringify(fields.map(id=>{
        const input=document.getElementById(id);return typeof input?.value==='string'?input.value:null;
      }));
      const originalForm=formState();
      const assertCurrent=()=>{if(revision!==this._webdavConfigRevision || originalForm!==formState())throw Error('配置已变化，请重新测试');};
      const request=async(method,url,opts={})=>{
        assertCurrent();
        const response=await this._webdavRequest(method,url,{username:ctx.username,password:ctx.password,timeoutMs:15000,...opts});
        if(url===probe && response.ok && method==='PUT')created=true;
        if(url===probe && (response.ok || response.status===404) && method==='DELETE')created=false;
        assertCurrent();
        return response;
      };
      this.setLanSyncStatus('webdav','① 正在连通地址…','');
      const reach=await request('OPTIONS',ctx.serverUrl);
      if(!reach.status || reach.status>=500 && reach.status!==501 || [400,404,410].includes(reach.status))throw Error('地址不可达或服务端异常（HTTP '+reach.status+'）');
      step(0,'ok','已连通');index=1;step(1,'active','鉴权中');
      this.setLanSyncStatus('webdav','② 正在验证账号…','');
      const auth=await request('PROPFIND',ctx.serverUrl,{headers:{Depth:'0'}});
      if(auth.status===401)throw Error('账号或应用密码不正确（401）');
      if(auth.status===403)throw Error('账号无权访问此目录（403）');
      if(!auth.ok)throw Error('鉴权核验失败（HTTP '+auth.status+'）');
      step(1,'ok','已通过');index=2;step(2,'active','读写核验中');
      this.setLanSyncStatus('webdav','③ 正在验证目录读写…','');
      const dir=await this._ensureWebdavRemoteDir(ctx.serverUrl,ctx.remoteDir,ctx.username,ctx.password,request);
      probe=this._webdavJoinUrl(dir,'.quizshell-test-'+Date.now()+'-'+Math.random().toString(36).slice(2)+'.txt');
      const content='QuizShell WebDAV connection test';
      const put=await request('PUT',probe,{body:content,headers:{'Content-Type':'text/plain','If-None-Match':'*'}});
      if(!put.ok)throw Error('目录写入失败（HTTP '+put.status+'）');
      created=true;
      const get=await request('GET',probe);
      if(!get.ok || get.text!==content)throw Error('目录读回校验失败（HTTP '+get.status+'）');
      const remove=await request('DELETE',probe);
      if(!remove.ok && remove.status!==404)throw Error('读写成功，但测试文件未能清理（HTTP '+remove.status+'）');
      created=false;
      step(2,'ok','读写已通过');
      this.setLanSyncStatus('webdav','✓ 地址、账号与目录读写均已核验','ok');
      return {ok:true};
    } catch(error) {
      step(index,'error',error.message);
      this.setLanSyncStatus('webdav','第 '+(index+1)+' 步未通过 · '+error.message,'err');
      return {ok:false,step:index+1,error:error.message};
    } finally {
      if(created && probe && ctx) {
        try {
          const removed=await this._webdavRequest('DELETE',probe,{username:ctx.username,password:ctx.password,timeoutMs:15000});
          if(!removed.ok && removed.status!==404)this.setLanSyncStatus('webdav','测试文件未能清理，请在目录中移除 '+probe.split('/').pop(),'err');
        } catch (_) {this.setLanSyncStatus('webdav','测试文件未能清理，请在目录中移除 '+probe.split('/').pop(),'err');}
      }
      this._webdavTesting=false;if(btn)btn.disabled=false;
    }
  }
}, {
  published: '_webdavConfigRevision',
  state: '_webdavAsyncSeq _webdavBackoffUntil _webdavConfigRevision _webdavFailStreak _webdavTesting',
  services: 'buildBackupPayload flushAllPendingSaves setLanSyncStatus'
});
