// ==========================================================================
// 刷题壳 · 全端双轨软件更新中心 (AppUpdater)
// --------------------------------------------------------------------------
// 支持：
//   1. 轨道 A · 极速热更新包 (.qsup，约 1~3 MB) —— 微信发文件双击 / 导入 / 在线推送
//   2. 轨道 B · 全量静默升级 (Windows Setup.exe 静默覆盖 / Android APK 系统安装)
//   3. 跨端自适应：Windows 桌面端 (pywebview) + Android 手机/平板端 + Web
//   4. 自动健康确认与一键回滚内置原版，升级失败绝不变砖
// ==========================================================================
window.AppUpdater = (function () {
  'use strict';

  var MANIFEST_URL_KEY = 'quiz_app_update_manifest_url';
  var LAST_CHECK_KEY = 'quiz_app_update_last_check_ts';
  var LAST_PUSH_ID_KEY = 'quiz_app_update_last_push_id';
  var CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
  var LAN_DEFAULT_PORT = 8777;
  var LAN_WATCH_INTERVAL_MS = 15000;
  var LAN_WATCH_MID_BACKOFF_MS = 30000;
  var LAN_WATCH_BACKOFF_MS = 60000;
  var LAN_WATCH_MAX_FAILS = 10;
  var lanWatchPausedByHidden = false;
  var lanWatchGen = 0;
  var lanWatchVisBound = false;

  var state = {
    info: null,
    remoteManifest: null,
    remoteUrl: '',
    localInspect: null,
    busy: false,
    progressPollTimer: null,
    hasNewVersion: false,
    lanDiscovering: false,
    lanWatchTimer: null,
    lanWatchFailCount: 0,
    pushBannerEl: null
  };

  var els = {};
  var bootFatalError = false;
  var healthyConfirmed = false;
  var healthyTimer = null;
  var healthyPollTimer = null;
  var pywebviewRefreshed = false;

  // 尽早监听启动期未捕获致命脚本异常（尤其是 app.js / shell_bootstrap.js），防止坏包被误判健康而锁定不回滚
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('error', function (ev) {
      try {
        var fname = String((ev && ev.filename) || '');
        if (/(?:app|shell_bootstrap)\.js/i.test(fname) || (!window.app && window.__SHELL_BOOTSTRAPPING)) {
          bootFatalError = true;
        }
      } catch (_) {}
    });
    window.addEventListener('unhandledrejection', function () {
      try {
        if (!window.app && window.__SHELL_BOOTSTRAPPING) {
          bootFatalError = true;
        }
      } catch (_) {}
    });
  }

  function app() { return window.app; }
  function toast(msg, dur) {
    var a = app();
    if (a && typeof a.showToast === 'function') a.showToast(msg, dur || 2600);
  }
  function bridge() { return window.__SecurityEngine || window.AndroidBridge || null; }

  function parseSemver(v) {
    var m = String(v || '').replace(/^[vV]/, '').match(/\d+/g) || [];
    var arr = m.slice(0, 4).map(function (x) { return parseInt(x, 10) || 0; });
    while (arr.length < 3) arr.push(0);
    return arr;
  }

  function compareSemver(a, b) {
    var pa = parseSemver(a);
    var pb = parseSemver(b);
    var len = Math.max(pa.length, pb.length);
    for (var i = 0; i < len; i++) {
      var x = pa[i] || 0;
      var y = pb[i] || 0;
      if (x > y) return 1;
      if (x < y) return -1;
    }
    return 0;
  }

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n <= 0) return '';
    if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function getRuntimeVersion() {
    if (state.info && state.info.activeVersion && state.info.activeVersion !== '0.0.0') {
      return String(state.info.activeVersion);
    }
    try {
      if (typeof APP_VERSION !== 'undefined' && APP_VERSION) return String(APP_VERSION);
    } catch (_) {}
    var brand = window.__BRAND_CONFIG__;
    if (brand && brand.versionName) return String(brand.versionName);
    return '1.0.22';
  }

  function detectPlatformFallback() {
    var b = bridge();
    if (window.pywebview || window.__QUIZSHELL_DESKTOP__) return 'windows';
    var ua = navigator.userAgent || '';
    if (b && typeof b.getAndroidId === 'function' && /Android/i.test(ua)) {
      var isTab = document.body && document.body.classList.contains('is-tablet-edition');
      return isTab ? 'android_tablet' : 'android';
    }
    if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) {
      return 'ios';
    }
    if (/Android/i.test(ua)) {
      return (/Tablet|Pad/i.test(ua) || !/Mobile/i.test(ua)) ? 'android_tablet' : 'android';
    }
    return 'web';
  }

  async function fetchEnvInfo() {
    var b = bridge();
    var fallback = {
      ok: true,
      platform: detectPlatformFallback(),
      builtinVersion: getRuntimeVersion(),
      activeVersion: getRuntimeVersion(),
      isHotPatched: false,
      rolledBack: false,
      installDir: '',
      defaultManifestUrl: (window.__BRAND_CONFIG__ && window.__BRAND_CONFIG__.updateManifestUrl) || '',
      canHotPatch: false,
      canSetupUpgrade: false,
      canApkInstall: false,
      canRelaunch: false
    };
    if (!b || typeof b.getAppUpdateInfo !== 'function') {
      state.info = fallback;
      return fallback;
    }
    try {
      var raw = await Promise.resolve(b.getAppUpdateInfo());
      var parsed = (typeof raw === 'string') ? (raw ? JSON.parse(raw) : null) : raw;
      if (parsed && typeof parsed === 'object' && parsed.ok !== false) {
        state.info = Object.assign({}, fallback, parsed);
        return state.info;
      }
    } catch (e) {
      console.warn('[AppUpdater] getAppUpdateInfo failed:', e);
    }
    state.info = fallback;
    return fallback;
  }

  function getSavedManifestUrl() {
    try {
      var saved = (localStorage.getItem(MANIFEST_URL_KEY) || '').trim();
      if (saved) return saved;
    } catch (_) {}
    if (state.info && state.info.defaultManifestUrl) {
      return String(state.info.defaultManifestUrl).trim();
    }
    var brand = window.__BRAND_CONFIG__;
    if (brand && brand.updateManifestUrl) return String(brand.updateManifestUrl).trim();
    // 若用户配置了在线题库清单地址，可自动推导同站点的 update.json
    try {
      if (window.BankCloud && typeof window.BankCloud.getUrl === 'function') {
        var cloudUrl = String(window.BankCloud.getUrl() || '').trim();
        if (/^https?:\/\//i.test(cloudUrl)) {
          return new URL('update.json', cloudUrl).href;
        }
      }
    } catch (_) {}
    return '';
  }

  function saveManifestUrl(url) {
    try {
      localStorage.setItem(MANIFEST_URL_KEY, String(url || '').trim());
    } catch (_) {}
  }

  function setBadgeVisible(show) {
    state.hasNewVersion = Boolean(show);
    if (els.settingsBadge) {
      els.settingsBadge.style.display = show ? 'inline-flex' : 'none';
    }
    var btnSettings = document.getElementById('settings-btn');
    if (btnSettings) {
      btnSettings.classList.toggle('has-update-dot', Boolean(show));
    }
  }

  function updateSettingsEntryDesc() {
    if (!els.settingsDesc) return;
    var ver = getRuntimeVersion();
    var tag = (state.info && state.info.isHotPatched) ? ' · 热更新已生效' : '';
    if (state.hasNewVersion && state.remoteManifest && state.remoteManifest.version) {
      els.settingsDesc.textContent = '当前 v' + ver + ' · 发现新版 v' + state.remoteManifest.version + '，点击一键升级';
    } else {
      els.settingsDesc.textContent = '当前 v' + ver + tag + ' · 支持在线推送与本地 .qsup / 安装包解析';
    }
  }

  function setStatus(msg, tone) {
    if (!els.status) return;
    els.status.textContent = msg || '';
    els.status.className = 'au-status' + (tone ? ' is-' + tone : '');
    els.status.style.display = msg ? '' : 'none';
  }

  function setProgress(show, pct, text) {
    if (!els.progressWrap) return;
    els.progressWrap.style.display = show ? '' : 'none';
    if (els.progressBar) {
      els.progressBar.style.width = Math.max(0, Math.min(100, Number(pct) || 0)) + '%';
    }
    if (els.progressText) {
      els.progressText.textContent = text || '';
    }
  }

  function platformLabel(p) {
    if (p === 'windows') return 'Windows 桌面版';
    if (p === 'android_tablet') return 'Android 平板版';
    if (p === 'android') return 'Android 手机版';
    if (p === 'ios') return '苹果 iOS / iPad 版';
    return '网页版';
  }

  function currentPlatformKey() {
    return (state.info && state.info.platform) || detectPlatformFallback();
  }

  function isLanHttpUrl(url) {
    try {
      var u = new URL(String(url || '').trim());
      if (u.protocol !== 'http:') return false;
      var h = (u.hostname || '').toLowerCase();
      return (
        h === 'localhost' ||
        h === '127.0.0.1' ||
        /^192\.168\.\d+\.\d+$/.test(h) ||
        /^10\.\d+\.\d+\.\d+$/.test(h) ||
        /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h)
      );
    } catch (_) {
      return false;
    }
  }

  function isHttpsWebWithoutProxy() {
    try {
      var b = bridge();
      return Boolean(
        typeof location !== 'undefined' &&
        location.protocol === 'https:' &&
        !(b && typeof b.lanHttpRequest === 'function')
      );
    } catch (_) {
      return false;
    }
  }

  function lanUpdateHallUrlOf(url) {
    try {
      var u = new URL(String(url || '').trim());
      if (u.protocol === 'http:') return u.origin + '/update';
    } catch (_) {}
    return '';
  }

  function appendClientQuery(url) {
    if (!isLanHttpUrl(url)) return String(url || '').trim();
    try {
      var u = new URL(String(url || '').trim());
      u.searchParams.set('platform', currentPlatformKey());
      u.searchParams.set('version', getRuntimeVersion());
      return u.href;
    } catch (_) {
      return String(url || '').trim();
    }
  }

  function updateLanHallButton(url) {
    if (!els.lanHallBtn) return;
    var hall = lanUpdateHallUrlOf(url || getSavedManifestUrl());
    els.lanHallBtn.style.display = hall ? '' : 'none';
    els.lanHallBtn.dataset.hallUrl = hall;
  }

  function setLanWatchBadge(text) {
    if (!els.lanWatchBadge) return;
    if (text) {
      els.lanWatchBadge.textContent = text;
      els.lanWatchBadge.style.display = '';
    } else {
      els.lanWatchBadge.textContent = '';
      els.lanWatchBadge.style.display = 'none';
    }
  }

  function renderEnvSummary() {
    var info = state.info || {};
    var ver = getRuntimeVersion();
    if (els.curVer) els.curVer.textContent = 'v' + ver;
    if (els.platformTag) els.platformTag.textContent = platformLabel(info.platform);
    if (els.modeText) {
      if (info.isHotPatched) {
        els.modeText.textContent = '当前运行热更新层（内置原版 v' + (info.builtinVersion || ver) + '）';
      } else if (info.installDir) {
        els.modeText.textContent = '安装目录：' + info.installDir;
      } else {
        els.modeText.textContent = '运行于内置原版 · 数据与激活状态独立持久保存';
      }
    }
    if (els.rollbackBtn) {
      els.rollbackBtn.style.display = info.isHotPatched ? '' : 'none';
    }
    updateSettingsEntryDesc();
  }

  function resolveRemotePackageOptions(manifest) {
    var info = state.info || {};
    var plat = info.platform || detectPlatformFallback();
    var opts = [];
    if (!manifest || typeof manifest !== 'object') return opts;

    var hp = manifest.hotPatch;
    if (hp && hp.url && info.canHotPatch) {
      opts.push({
        kind: 'qsup',
        badge: '推荐 · 秒级热更新',
        title: '极速热更新包 (.qsup)',
        url: String(hp.url),
        sha256: String(hp.sha256 || ''),
        size: Number(hp.size) || 0,
        version: String(hp.version || manifest.version || '')
      });
    }
    if (plat === 'windows' && manifest.windows && manifest.windows.url) {
      opts.push({
        kind: 'setup',
        badge: '全量覆盖升级',
        title: 'Windows 完整安装包 (Setup.exe)',
        url: String(manifest.windows.url),
        sha256: String(manifest.windows.sha256 || ''),
        size: Number(manifest.windows.size) || 0,
        version: String(manifest.windows.version || manifest.version || '')
      });
    }
    if (plat === 'windows' && manifest.windowsPortable && manifest.windowsPortable.url) {
      opts.push({
        kind: 'portable',
        badge: '绿色免安装版',
        title: 'Windows 绿色单文件版 (.exe)',
        url: String(manifest.windowsPortable.url),
        sha256: String(manifest.windowsPortable.sha256 || ''),
        size: Number(manifest.windowsPortable.size) || 0,
        version: String(manifest.windowsPortable.version || manifest.version || '')
      });
    } else if (plat === 'android_tablet' && manifest.androidTablet && manifest.androidTablet.url) {
      opts.push({
        kind: 'apk',
        badge: '平板完整安装包',
        title: 'Android 平板安装包 (APK)',
        url: String(manifest.androidTablet.url),
        sha256: String(manifest.androidTablet.sha256 || ''),
        size: Number(manifest.androidTablet.size) || 0,
        version: String(manifest.androidTablet.version || manifest.version || '')
      });
    } else if ((plat === 'android' || plat === 'android_tablet') && manifest.android && manifest.android.url) {
      opts.push({
        kind: 'apk',
        badge: '完整安装包',
        title: 'Android 安装包 (APK)',
        url: String(manifest.android.url),
        sha256: String(manifest.android.sha256 || ''),
        size: Number(manifest.android.size) || 0,
        version: String(manifest.android.version || '')
      });
    } else if (plat === 'ios' && manifest.ios) {
      if (manifest.ios.url) {
        opts.push({
          kind: 'ios_html',
          badge: '单页离线版',
          title: '苹果单页离线版 (.html)',
          url: String(manifest.ios.url),
          sha256: String(manifest.ios.sha256 || ''),
          size: Number(manifest.ios.size) || 0,
          version: String(manifest.ios.version || manifest.version || '')
        });
      }
      if (manifest.ios.pwaUrl) {
        opts.push({
          kind: 'ios_pwa',
          badge: 'PWA 静态托管包',
          title: '苹果静态托管包 (.zip)',
          url: String(manifest.ios.pwaUrl),
          sha256: String(manifest.ios.pwaSha256 || ''),
          size: Number(manifest.ios.pwaSize) || 0,
          version: String(manifest.ios.version || manifest.version || '')
        });
      }
    }
    return opts;
  }

  function isPlatformEnabledByLanPush(lanPush, plat) {
    if (!lanPush || !Array.isArray(lanPush.enabledPlatforms)) return true;
    var enabled = lanPush.enabledPlatforms;
    if (plat === 'windows') return enabled.indexOf('windows') >= 0 || enabled.indexOf('qsup') >= 0;
    if (plat === 'android') return enabled.indexOf('android') >= 0 || enabled.indexOf('qsup') >= 0;
    if (plat === 'android_tablet') return enabled.indexOf('android_tablet') >= 0 || enabled.indexOf('qsup') >= 0;
    if (plat === 'ios') return enabled.indexOf('ios') >= 0;
    return enabled.length > 0;
  }

  function renderRemoteCard(manifest) {
    if (!els.remoteCard) return;
    if (!manifest) {
      els.remoteCard.style.display = 'none';
      return;
    }
    var curVer = getRuntimeVersion();
    var remoteVer = String(manifest.version || '').trim();
    var isNewer = remoteVer ? (compareSemver(remoteVer, curVer) > 0 || Boolean(manifest.forcePatch)) : false;
    setBadgeVisible(isNewer);
    updateSettingsEntryDesc();

    els.remoteCard.style.display = '';
    var pushTag = (manifest.lanPush && manifest.lanPush.pushId) ? (' · 局域网推送 #' + manifest.lanPush.pushId) : '';
    els.remoteTitle.textContent = (isNewer
      ? ('发现新版本 v' + remoteVer)
      : ('已是最新版本（远端 v' + (remoteVer || curVer) + '）')) + pushTag;
    var noteLines = String(manifest.releaseNotes || manifest.notes || '包含功能增强与体验优化，升级后题库与激活状态完全保留。');
    if (manifest.lanPush && manifest.lanPush.message) {
      noteLines = '【推送广播】' + manifest.lanPush.message + '\n' + noteLines;
    }
    els.remoteNotes.textContent = noteLines;

    els.remoteActions.innerHTML = '';
    var pkgs = resolveRemotePackageOptions(manifest);
    if (!pkgs.length) {
      var tip = document.createElement('div');
      tip.className = 'au-muted';
      var plat = currentPlatformKey();
      if (manifest.lanPush && !isPlatformEnabledByLanPush(manifest.lanPush, plat)) {
        tip.textContent = '电脑端当前未勾选适配「' + platformLabel(plat) + '」，请在电脑端启动台勾选对应平台后重试。';
      } else {
        tip.textContent = '当前更新清单未提供适用于本平台的更新包链接。';
      }
      els.remoteActions.appendChild(tip);
      return;
    }

    pkgs.forEach(function (pkg, idx) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = idx === 0 ? 'primary-btn au-pkg-btn' : 'modal-cancel-btn au-pkg-btn';
      var sz = pkg.size ? (' · ' + fmtBytes(pkg.size)) : '';
      btn.textContent = (isNewer ? '立即更新：' : '重新安装：') + pkg.title + sz;
      btn.addEventListener('click', function () {
        startOnlineUpdate(pkg);
      });
      els.remoteActions.appendChild(btn);
    });
  }

  function renderLocalInspectCard(meta) {
    state.localInspect = meta || null;
    if (!els.localCard) return;
    if (!meta || !meta.ok) {
      els.localCard.style.display = 'none';
      return;
    }
    els.localCard.style.display = '';
    var kindLabel = meta.kind === 'setup' ? 'Windows 全量安装包 (静默覆盖)' : '极速热更新包 (.qsup)';
    var verTxt = meta.version ? ('v' + meta.version) : '版本待安装器确认';
    els.localTitle.textContent = kindLabel + ' · ' + verTxt;
    var details = [];
    if (meta.fileName) details.push('文件：' + meta.fileName);
    if (meta.size) details.push('大小：' + fmtBytes(meta.size));
    if (meta.fileCount) details.push('包含 ' + meta.fileCount + ' 个前端文件');
    if (meta.releaseNotes) details.push('\n更新内容：\n' + meta.releaseNotes);
    els.localMeta.textContent = details.join(' · ').replace(' · \n', '\n');
    els.localApplyBtn.textContent = meta.kind === 'setup'
      ? '确认静默覆盖升级（自动重启）'
      : '立即解析并完成热更新';
  }

  async function fetchLanJson(url, timeoutMs, signal) {
    if (signal && signal.aborted) throw new Error('LAN request cancelled');
    var b = bridge();
    if (b && typeof b.lanHttpRequest === 'function' && isLanHttpUrl(url) && typeof location !== 'undefined' && location.protocol === 'https:') {
      var proxyRes = await Promise.resolve(b.lanHttpRequest('GET', url, {}, null, timeoutMs || 6000, false));
      if (!proxyRes || !proxyRes.ok) {
        throw new Error((proxyRes && proxyRes.error) ? String(proxyRes.error) : ('HTTP ' + (proxyRes && proxyRes.status ? proxyRes.status : 0)));
      }
      return JSON.parse(String(proxyRes.text || '').replace(/^\uFEFF/, ''));
    }
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var abort = function () { if (ctl) ctl.abort(); };
    if (signal) signal.addEventListener('abort', abort, { once: true });
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, timeoutMs || 8000) : null;
    try {
      var resp = await fetch(url, { cache: 'no-store', signal: ctl ? ctl.signal : undefined });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      var txt = (await resp.text()).replace(/^\uFEFF/, '');
      return JSON.parse(txt);
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', abort);
    }
  }

  async function fetchManifestHttp(url) {
    var reqUrl = appendClientQuery(url);
    var b = bridge();
    // Windows 桌面端优先通过原生桥拉取，彻底避开 HTTPS 虚拟域名请求局域网 HTTP 的混合内容与 CORS 限制
    if (b && typeof b.fetchUpdateManifest === 'function') {
      var res = await Promise.resolve(b.fetchUpdateManifest(reqUrl));
      if (res && res.ok && res.manifest) return res.manifest;
      var errCode = String((res && res.error) || '');
      if (errCode !== 'not_desktop_bridge' && errCode.indexOf('pywebview.api unavailable') === -1) {
        throw new Error(errCode || '拉取更新清单失败');
      }
    }
    var data = await fetchLanJson(reqUrl, 12000);
    if (data && data.appUpdate && typeof data.appUpdate === 'object') data = data.appUpdate;
    ['hotPatch', 'windows', 'windowsPortable', 'android', 'androidTablet', 'ios'].forEach(function (k) {
      if (data && data[k] && typeof data[k] === 'object') {
        if (data[k].url) {
          try { data[k].url = new URL(String(data[k].url), url).href; } catch (_) {}
        }
        if (data[k].pwaUrl) {
          try { data[k].pwaUrl = new URL(String(data[k].pwaUrl), url).href; } catch (_) {}
        }
      }
    });
    return data;
  }

  async function checkOnlineUpdate(silent) {
    var url = (els.urlInput && els.urlInput.value ? els.urlInput.value.trim() : '') || getSavedManifestUrl();
    if (!url) {
      if (!silent) setStatus('请先填写更新清单地址（如 http://电脑IP:8777/update.json），或点击「搜索局域网更新站」。', 'warn');
      return null;
    }
    if (!/^https?:\/\//i.test(url)) {
      if (!silent) setStatus('更新地址必须以 http:// 或 https:// 开头', 'err');
      return null;
    }
    saveManifestUrl(url);
    state.remoteUrl = url;
    if (els.urlInput && !els.urlInput.value) els.urlInput.value = url;
    updateLanHallButton(url);

    if (isHttpsWebWithoutProxy() && isLanHttpUrl(url)) {
      var hallUrl = lanUpdateHallUrlOf(url);
      if (!silent) {
        setStatus('当前为苹果/纯网页 HTTPS 环境，系统安全策略禁止网页后台直连 http:// 局域网接口；请点击上方「打开局域网更新大厅」直接下载安装包。', 'warn');
      }
      if (hallUrl && els.remoteCard) {
        els.remoteCard.style.display = '';
        els.remoteTitle.textContent = '局域网更新大厅已就绪';
        els.remoteNotes.textContent = '点击下方按钮在浏览器中打开局域网软件更新大厅，自动识别苹果/平板/电脑并提供最适配的离线包与 PWA 包。';
        els.remoteActions.innerHTML = '';
        var linkBtn = document.createElement('a');
        linkBtn.className = 'primary-btn au-pkg-btn';
        linkBtn.href = hallUrl;
        linkBtn.target = '_blank';
        linkBtn.rel = 'noopener noreferrer';
        linkBtn.textContent = '打开局域网更新大厅 (' + hallUrl + ')';
        els.remoteActions.appendChild(linkBtn);
      }
      return null;
    }

    if (!silent) setStatus('正在检查最新版本…', 'info');
    if (els.checkBtn) els.checkBtn.disabled = true;
    try {
      var manifest = await fetchManifestHttp(url);
      state.remoteManifest = manifest;
      try { localStorage.setItem(LAST_CHECK_KEY, String(Date.now())); } catch (_) {}
      if (manifest && manifest.lanPush && manifest.lanPush.pushId) {
        try { localStorage.setItem(LAST_PUSH_ID_KEY, String(manifest.lanPush.pushId)); } catch (_) {}
      }
      renderRemoteCard(manifest);
      if (isLanHttpUrl(url)) {
        startLanPushWatcher();
      }
      var curVer = getRuntimeVersion();
      var remoteVer = String((manifest && manifest.version) || '').trim();
      var newer = remoteVer && (compareSemver(remoteVer, curVer) > 0 || Boolean(manifest.forcePatch));
      if (!silent) {
        setStatus(newer ? ('已检测到新版本 v' + remoteVer + '，可一键自动更新！') : ('当前 v' + curVer + ' 已是最新版本。'), newer ? 'ok' : 'info');
      } else if (newer) {
        toast('发现刷题壳新版本 v' + remoteVer + '，可在「设置 → 软件更新」一键升级', 3500);
      }
      return manifest;
    } catch (err) {
      if (!silent) setStatus('检查更新失败：' + String(err && err.message ? err.message : err), 'err');
      return null;
    } finally {
      if (els.checkBtn) els.checkBtn.disabled = false;
    }
  }

  async function probeUpdateStatus(origin, timeoutMs, signal) {
    try {
      var data = await fetchLanJson(origin + '/api/update/status', timeoutMs, signal);
      if (data && data.ok && data.manifestUrl) {
        var addr = new URL(origin);
        return {
          ip: addr.hostname,
          port: Number(addr.port) || 80,
          manifestUrl: origin + '/update.json',
          updatePageUrl: origin + '/update',
          version: String(data.version || ''),
          pushId: Number(data.pushId) || 1
        };
      }
    } catch (_) {}
    return null;
  }

  async function discoverLanServer() {
    if (state.lanDiscovering) return null;
    if (isHttpsWebWithoutProxy()) {
      setStatus('苹果 / 纯网页 HTTPS 环境请用相机扫描电脑上 /qr 页面的「扫我更新软件」，或输入 http://电脑IP:8777/update.json 后点「打开局域网更新大厅」。', 'warn');
      return null;
    }
    state.lanDiscovering = true;
    if (els.lanDiscoverBtn) els.lanDiscoverBtn.disabled = true;
    setStatus('正在搜索同一 Wi-Fi 下的局域网更新推送站…', 'info');
    try {
      var b = bridge();
      var discovery = window.QuizApp;
      var tasks = [];
      var recentOrigin = discovery.localLanOrigin(getSavedManifestUrl());
      if (recentOrigin) tasks.push(function (signal) { return probeUpdateStatus(recentOrigin, 850, signal); });
      var canBroadcast = b && typeof b.discoverLanUpdateServer === 'function';
      if (canBroadcast) {
        tasks.push(async function () {
          var reply = await b.discoverLanUpdateServer(LAN_DEFAULT_PORT, 750);
          return reply && reply.ok && Array.isArray(reply.servers)
            ? reply.servers.find(function (server) { return discovery.localLanOrigin(server.manifestUrl); })
            : null;
        });
      }
      tasks.push(async function (signal) {
        var hint = await discovery.readLanDiscoveryHint(b);
        // 给已保存的地址和 UDP 响应留一个短窗口，再扫同网段。
        if (canBroadcast || recentOrigin) await new Promise(function (resolve) { setTimeout(resolve, 250); });
        if (signal && signal.aborted) return null;
        var ips = [hint.gateway].concat(hint.localIps, discovery.lanSubnetAddresses(hint.prefixes.slice(0, 3)));
        var origins = Array.from(new Set(ips.filter(Boolean).map(function (ip) {
          return 'http://' + ip + ':' + LAN_DEFAULT_PORT;
        }))).filter(function (origin) { return origin !== recentOrigin; });
        if (origins.length) setStatus('正在探测同一网段的更新站…', 'info');
        return discovery.firstLanDiscoveryMatch(origins, function (origin, probeSignal) {
          return probeUpdateStatus(origin, 750, probeSignal);
        }, { signal: signal });
      });
      var hit = await discovery.firstLanDiscoveryMatch(tasks, function (task, signal) { return task(signal); });
      if (hit && hit.manifestUrl) {
        saveManifestUrl(hit.manifestUrl);
        if (els.urlInput) els.urlInput.value = hit.manifestUrl;
        updateLanHallButton(hit.manifestUrl);
        setStatus('已找到更新站 ' + hit.ip + '，正在读取更新清单…', 'ok');
        toast('已发现局域网更新推送站：' + hit.ip);
        await checkOnlineUpdate(false);
        startLanPushWatcher();
        return hit;
      }
      setStatus('未搜索到局域网更新推送站：请确认电脑端已启动「局域网推送更新与多端启动台」，放行 8777 端口防火墙，且与本设备连接同一 Wi-Fi。', 'err');
      return null;
    } catch (err) {
      setStatus('搜索局域网更新站失败：' + String(err && err.message ? err.message : err), 'err');
      return null;
    } finally {
      state.lanDiscovering = false;
      if (els.lanDiscoverBtn) els.lanDiscoverBtn.disabled = false;
    }
  }

  function openLanUpdateHall() {
    var hallUrl = (els.lanHallBtn && els.lanHallBtn.dataset.hallUrl) || lanUpdateHallUrlOf((els.urlInput && els.urlInput.value) || getSavedManifestUrl());
    if (!hallUrl) {
      toast('请先搜索或填写局域网更新地址');
      return;
    }
    var b = bridge();
    if (b && typeof b.openExternalUrl === 'function') {
      b.openExternalUrl(hallUrl);
    } else {
      window.open(hallUrl, '_blank', 'noopener,noreferrer');
    }
  }

  function dismissPushBanner() {
    if (state.pushBannerEl && state.pushBannerEl.parentNode) {
      state.pushBannerEl.parentNode.removeChild(state.pushBannerEl);
    }
    state.pushBannerEl = null;
  }

  function showPushBanner(statusData) {
    if (typeof document === 'undefined' || !document.body) return;
    dismissPushBanner();
    var ver = String((statusData && statusData.version) || '');
    var msg = String((statusData && statusData.message) || '电脑端推送了新的版本更新');
    var el = document.createElement('div');
    el.className = 'au-push-banner';
    el.innerHTML =
      '<div class="au-push-banner-main">' +
      '<div class="au-push-banner-title"></div>' +
      '<div class="au-push-banner-desc"></div>' +
      '</div>' +
      '<div class="au-push-banner-actions">' +
      '<button type="button" class="primary-btn" style="padding:6px 12px;font-size:0.76rem;">立即升级</button>' +
      '<button type="button" class="modal-cancel-btn" style="padding:6px 10px;font-size:0.76rem;">稍后</button>' +
      '</div>';
    el.querySelector('.au-push-banner-title').textContent = '收到局域网更新推送' + (ver ? (' v' + ver) : '');
    el.querySelector('.au-push-banner-desc').textContent = msg;
    var btns = el.querySelectorAll('button');
    btns[0].addEventListener('click', function () {
      dismissPushBanner();
      openModal();
    });
    btns[1].addEventListener('click', dismissPushBanner);
    document.body.appendChild(el);
    state.pushBannerEl = el;
  }

  function stopLanPushWatcher() {
    lanWatchGen += 1;
    if (state.lanWatchTimer) {
      clearTimeout(state.lanWatchTimer);
      state.lanWatchTimer = null;
    }
    lanWatchPausedByHidden = false;
    setLanWatchBadge('');
  }

  async function pollLanPushOnce() {
    var myGen = lanWatchGen;
    state.lanWatchTimer = null;
    var manifestUrl = (els.urlInput && els.urlInput.value ? els.urlInput.value.trim() : '') || getSavedManifestUrl();
    if (!isLanHttpUrl(manifestUrl) || isHttpsWebWithoutProxy()) {
      stopLanPushWatcher();
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) {
      lanWatchPausedByHidden = true;
      state.lanWatchTimer = null;
      return;
    }
    var statusUrl = '';
    try {
      var u = new URL(manifestUrl);
      u.pathname = '/api/update/status';
      u.search = '';
      statusUrl = appendClientQuery(u.href);
    } catch (_) {
      stopLanPushWatcher();
      return;
    }
    try {
      var data = await fetchLanJson(statusUrl, 5000);
      if (myGen !== lanWatchGen) return;
      if (!data || !data.ok) throw new Error('bad status');
      state.lanWatchFailCount = 0;
      setLanWatchBadge('局域网推送监听中 · #' + (data.pushId || 1));

      var lastSeenPush = 0;
      try { lastSeenPush = parseInt(localStorage.getItem(LAST_PUSH_ID_KEY) || '0', 10) || 0; } catch (_) {}
      var remotePush = Number(data.pushId) || 0;
      var curVer = getRuntimeVersion();
      var remoteVer = String(data.version || '').trim();
      var platMatch = isPlatformEnabledByLanPush(data, currentPlatformKey());
      var shouldPrompt = remotePush > lastSeenPush && platMatch && (
        Boolean(data.forcePatch) || (remoteVer && compareSemver(remoteVer, curVer) > 0)
      );

      if (remotePush > lastSeenPush) {
        try { localStorage.setItem(LAST_PUSH_ID_KEY, String(remotePush)); } catch (_) {}
      }
      if (shouldPrompt) {
        await checkOnlineUpdate(true);
        if (myGen !== lanWatchGen) return;
        showPushBanner(data);
      }
      if (myGen !== lanWatchGen) return;
      scheduleNextLanPoll(LAN_WATCH_INTERVAL_MS);
    } catch (_) {
      if (myGen !== lanWatchGen) return;
      state.lanWatchFailCount += 1;
      if (state.lanWatchFailCount >= LAN_WATCH_MAX_FAILS) {
        state.lanWatchTimer = null;
        lanWatchPausedByHidden = false;
        setLanWatchBadge('局域网推送已休眠 · 打开更新页重连');
        return;
      }
      var nextDelay = state.lanWatchFailCount >= 6
        ? LAN_WATCH_BACKOFF_MS
        : (state.lanWatchFailCount >= 3 ? LAN_WATCH_MID_BACKOFF_MS : LAN_WATCH_INTERVAL_MS);
      setLanWatchBadge(state.lanWatchFailCount >= 3 ? '局域网推送重连中…' : '局域网监听连接中…');
      scheduleNextLanPoll(nextDelay);
    }
  }

  function scheduleNextLanPoll(delayMs) {
    if (state.lanWatchTimer) clearTimeout(state.lanWatchTimer);
    state.lanWatchTimer = setTimeout(pollLanPushOnce, delayMs || LAN_WATCH_INTERVAL_MS);
  }

  function startLanPushWatcher() {
    var manifestUrl = (els.urlInput && els.urlInput.value ? els.urlInput.value.trim() : '') || getSavedManifestUrl();
    if (!isLanHttpUrl(manifestUrl) || isHttpsWebWithoutProxy()) {
      stopLanPushWatcher();
      return;
    }
    if (!lanWatchVisBound && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      lanWatchVisBound = true;
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden && lanWatchPausedByHidden) {
          lanWatchPausedByHidden = false;
          scheduleNextLanPoll(1500);
        }
      });
    }
    if (state.lanWatchTimer) return;
    lanWatchGen += 1;
    lanWatchPausedByHidden = false;
    state.lanWatchFailCount = 0;
    setLanWatchBadge('局域网推送监听中');
    scheduleNextLanPoll(1500);
  }

  function handleProgressUpdate(snap) {
    if (!snap || typeof snap !== 'object') return;
    var stage = String(snap.stage || 'idle');
    if (stage === 'downloading' || stage === 'verifying' || stage === 'applying' || stage === 'launching_setup') {
      state.busy = true;
      setProgress(true, snap.percent || 0, snap.message || '正在处理更新…');
      setStatus(snap.message || '正在更新…', 'info');
      if (els.relaunchBtn) els.relaunchBtn.style.display = 'none';
    } else if (stage === 'ready') {
      state.busy = false;
      stopProgressPoll();
      setProgress(true, 100, snap.message || '更新已就绪！');
      setStatus(snap.message || '热更新已完成，立即重启即可生效！', 'ok');
      if (els.relaunchBtn) els.relaunchBtn.style.display = '';
      toast('更新解析完成！点击「立即重启生效」', 3500);
    } else if (stage === 'apk_installer_launched') {
      state.busy = false;
      stopProgressPoll();
      setProgress(true, 100, snap.message || '已拉起系统安装器，请按提示确认覆盖安装');
      setStatus('已拉起 Android 系统安装界面，请点击「安装」完成覆盖升级（题库与激活状态保留）。', 'ok');
    } else if (stage === 'error') {
      state.busy = false;
      stopProgressPoll();
      setProgress(false, 0, '');
      setStatus(snap.message || ('更新失败：' + (snap.error || '未知错误')), 'err');
    }
  }

  function stopProgressPoll() {
    if (state.progressPollTimer) {
      clearInterval(state.progressPollTimer);
      state.progressPollTimer = null;
    }
  }

  function startProgressPoll() {
    stopProgressPoll();
    var b = bridge();
    if (!b || typeof b.getUpdateProgress !== 'function') return;
    state.progressPollTimer = setInterval(async function () {
      try {
        var raw = await Promise.resolve(b.getUpdateProgress());
        var snap = typeof raw === 'string' ? (raw ? JSON.parse(raw) : null) : raw;
        if (snap) handleProgressUpdate(snap);
        if (!snap || !state.busy) stopProgressPoll();
      } catch (_) {}
    }, 350);
  }

  async function startOnlineUpdate(pkg) {
    if (state.busy) {
      toast('更新正在进行中，请稍候');
      return;
    }
    var b = bridge();
    var nativeSupported = (pkg.kind === 'qsup' || pkg.kind === 'setup' || pkg.kind === 'apk');
    if (nativeSupported && b && typeof b.downloadAndApplyUpdate === 'function') {
      state.busy = true;
      setProgress(true, 3, '正在连接服务器下载更新包…');
      setStatus('正在下载并准备自动解析更新…', 'info');
      try {
        var raw = await Promise.resolve(b.downloadAndApplyUpdate(pkg.url, pkg.sha256 || '', pkg.kind || 'qsup'));
        var res = typeof raw === 'string' ? (raw ? JSON.parse(raw) : null) : raw;
        if (!res || !res.ok) {
          state.busy = false;
          setProgress(false, 0, '');
          setStatus('启动更新失败：' + ((res && res.error) || '未知错误'), 'err');
          return;
        }
        startProgressPoll();
      } catch (err) {
        state.busy = false;
        setProgress(false, 0, '');
        setStatus('下载更新失败：' + String(err && err.message ? err.message : err), 'err');
      }
      return;
    }
    // 兜底：无原生下载桥时调用系统浏览器打开下载直链
    if (b && typeof b.openExternalUrl === 'function') {
      b.openExternalUrl(pkg.url);
      toast('已调用系统浏览器下载安装包');
    } else {
      window.open(pkg.url, '_blank');
    }
  }

  function arrayBufferToBase64(buf) {
    var bytes = new Uint8Array(buf);
    var chunks = [];
    var step = 0x8000;
    for (var i = 0; i < bytes.length; i += step) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + step)));
    }
    return btoa(chunks.join(''));
  }

  async function pickLocalFile() {
    var b = bridge();
    // Windows 桌面端：调用系统原生文件选择器（可直接解析 .qsup 与 Setup.exe）
    if (b && typeof b.pickLocalUpdateFile === 'function') {
      setStatus('请在系统窗口中选择 .qsup 热更新包或 Setup .exe 安装包…', 'info');
      try {
        var rawRes = await Promise.resolve(b.pickLocalUpdateFile());
        var res = typeof rawRes === 'string' ? (rawRes.trim() ? JSON.parse(rawRes) : null) : rawRes;
        if (!res || res.canceled) {
          setStatus('', '');
          return;
        }
        if (!res.ok) {
          renderLocalInspectCard(null);
          setStatus('无法解析所选文件：' + (res.error || '格式不兼容'), 'err');
          return;
        }
        renderLocalInspectCard(res);
        setStatus('已解析本地更新包，确认无误后点击下方按钮立即更新。', 'ok');
      } catch (e) {
        renderLocalInspectCard(null);
        setStatus('打开或解析本地更新包失败：' + (e && e.message ? e.message : '未知错误'), 'err');
      }
      return;
    }
    // Android 端或网页端：使用 <input type="file"> 选择 .qsup
    if (els.fileInput) {
      els.fileInput.value = '';
      els.fileInput.click();
    }
  }

  async function applyLocalFile() {
    if (state.busy) {
      toast('更新正在进行中，请稍候');
      return;
    }
    var meta = state.localInspect;
    if (!meta || !meta.ok) return;
    var b = bridge();

    // 路径模式（Windows 原生选择器或双击 .qsup）
    if (meta.path && b && typeof b.applyLocalUpdateFile === 'function') {
      state.busy = true;
      if (els.localApplyBtn) els.localApplyBtn.disabled = true;
      setProgress(true, 65, meta.kind === 'setup' ? '正在启动静默覆盖升级…' : '正在校验并解析热更新包…');
      try {
        var rawRes = await Promise.resolve(b.applyLocalUpdateFile(meta.path));
        var res = typeof rawRes === 'string' ? (rawRes ? JSON.parse(rawRes) : null) : rawRes;
        if (!res || !res.ok) {
          throw new Error((res && res.error) || '更新失败');
        }
        state.busy = false;
        if (res.kind === 'setup') {
          setProgress(true, 100, '已拉起静默覆盖升级程序，当前窗口即将自动关闭并重启新版…');
          setStatus('正在静默覆盖升级中，请稍候数秒自动重启！', 'ok');
        } else {
          setProgress(true, 100, '热更新解析完成！');
          setStatus('已成功升级至 v' + (res.version || meta.version) + '，点击「立即重启生效」！', 'ok');
          if (els.relaunchBtn) els.relaunchBtn.style.display = '';
        }
      } catch (err) {
        state.busy = false;
        setProgress(false, 0, '');
        setStatus('本地更新失败：' + String(err && err.message ? err.message : err), 'err');
      } finally {
        if (els.localApplyBtn) els.localApplyBtn.disabled = false;
      }
      return;
    }

    // 字节流模式（Android / 拖拽 .qsup 文件）
    if (meta._file && b && typeof b.applyQsupBytesBase64 === 'function') {
      state.busy = true;
      if (els.localApplyBtn) els.localApplyBtn.disabled = true;
      setProgress(true, 40, '正在读取并校验 .qsup 热更新包…');
      try {
        var buf = await meta._file.arrayBuffer();
        var b64 = arrayBufferToBase64(buf);
        setProgress(true, 75, '正在解析并落盘新版界面…');
        var raw = await Promise.resolve(b.applyQsupBytesBase64(b64, meta.fileName || 'update.qsup'));
        var res2 = typeof raw === 'string' ? (raw ? JSON.parse(raw) : null) : raw;
        if (!res2 || !res2.ok) {
          throw new Error((res2 && res2.error) || '热更新包校验失败');
        }
        state.busy = false;
        setProgress(true, 100, '热更新已就绪！');
        setStatus('已成功升级至 v' + (res2.version || '') + '，点击「立即重启生效」！', 'ok');
        if (els.relaunchBtn) els.relaunchBtn.style.display = '';
      } catch (err2) {
        state.busy = false;
        setProgress(false, 0, '');
        setStatus('解析 .qsup 失败：' + String(err2 && err2.message ? err2.message : err2), 'err');
      } finally {
        if (els.localApplyBtn) els.localApplyBtn.disabled = false;
      }
      return;
    }

    setStatus('当前环境不支持直接解析本地更新包，请在桌面客户端或最新版 Android 客户端中操作。', 'warn');
  }

  async function handlePickedDomFile(file) {
    if (!file) return;
    var name = String(file.name || '');
    if (!/\.(qsup|zip)$/i.test(name)) {
      setStatus('请拖入或选择 .qsup 热更新包（Windows 安装包请点上方「选择本地更新包」按钮）', 'warn');
      return;
    }
    renderLocalInspectCard({
      ok: true,
      kind: 'qsup',
      fileName: name,
      size: file.size,
      version: (name.match(/v?(\d+\.\d+\.\d+)/i) || [])[1] || '',
      releaseNotes: '点击下方按钮后将校验 SHA-256 并自动解压覆盖前端界面，题库与激活状态完全保留。',
      _file: file
    });
    setStatus('已载入更新包：' + name + '，点击下方按钮即可自动解析更新。', 'ok');
  }

  async function triggerRelaunch() {
    var b = bridge();
    if (b && typeof b.relaunchApp === 'function') {
      toast('正在重启应用加载新版本…');
      await Promise.resolve(b.relaunchApp());
      return;
    }
    if (b && typeof b.reloadWebView === 'function') {
      toast('正在重载界面进入新版本…');
      b.reloadWebView();
      return;
    }
    location.reload();
  }

  async function triggerRollback() {
    if (state.busy) {
      toast('更新正在进行中，请稍候');
      return;
    }
    if (!confirm('确定要停用当前热更新并恢复为安装包内置原版吗？\n（所有题库、学习进度与激活状态均完全保留）')) {
      return;
    }
    var b = bridge();
    if (!b || typeof b.rollbackHotUpdate !== 'function') return;
    state.busy = true;
    if (els.rollbackBtn) els.rollbackBtn.disabled = true;
    try {
      var raw = await Promise.resolve(b.rollbackHotUpdate());
      var res = typeof raw === 'string' ? (raw ? JSON.parse(raw) : null) : raw;
      if (res && res.ok) {
        setStatus('已切回内置原版，正在重启应用…', 'ok');
        setTimeout(triggerRelaunch, 400);
      } else {
        setStatus('回滚失败：' + ((res && res.error) || '未知错误'), 'err');
      }
    } catch (err) {
      setStatus('回滚失败：' + String(err && err.message ? err.message : err || '未知错误'), 'err');
    } finally {
      state.busy = false;
      if (els.rollbackBtn) els.rollbackBtn.disabled = false;
    }
  }

  async function checkPendingExternalUpdateFile() {
    var b = bridge();
    if (!b || typeof b.consumePendingUpdateFile !== 'function') return;
    try {
      var fp = await Promise.resolve(b.consumePendingUpdateFile());
      fp = String(fp || '').trim();
      if (!fp) return;
      await openModal();
      if (typeof b.inspectUpdateFile === 'function') {
        var rawMeta = await Promise.resolve(b.inspectUpdateFile(fp));
        var meta = typeof rawMeta === 'string' ? (rawMeta ? JSON.parse(rawMeta) : null) : rawMeta;
        if (meta && meta.ok) {
          renderLocalInspectCard(meta);
          setStatus('已检测到你打开的更新包，确认版本信息后点击下方按钮立即完成更新！', 'ok');
        } else {
          setStatus('打开的更新包无效：' + ((meta && meta.error) || '格式不兼容'), 'err');
        }
      }
    } catch (e) {
      console.warn('[AppUpdater] consumePendingUpdateFile failed:', e);
    }
  }

  async function openModal() {
    if (!els.modal) return;
    var a = app();
    if (a && typeof a.closeSettingsDrawer === 'function') a.closeSettingsDrawer();
    await fetchEnvInfo();
    renderEnvSummary();
    if (els.urlInput && !els.urlInput.value) {
      els.urlInput.value = getSavedManifestUrl();
    }
    updateLanHallButton(els.urlInput ? els.urlInput.value : getSavedManifestUrl());
    var curManifestUrl = (els.urlInput && els.urlInput.value ? els.urlInput.value.trim() : '') || getSavedManifestUrl();
    if (isLanHttpUrl(curManifestUrl) && !state.lanWatchTimer) {
      startLanPushWatcher();
    }
    els.modal.classList.add('open');
  }

  function closeModal() {
    if (els.modal) els.modal.classList.remove('open');
  }

  function initUI() {
    els = {
      settingsBtn: document.getElementById('settings-act-update'),
      settingsDesc: document.getElementById('settings-act-update-desc'),
      settingsBadge: document.getElementById('settings-update-badge'),
      modal: document.getElementById('app-update-modal'),
      closeBtn: document.getElementById('au-close-btn'),
      curVer: document.getElementById('au-cur-version'),
      platformTag: document.getElementById('au-platform-tag'),
      modeText: document.getElementById('au-mode-text'),
      rollbackBtn: document.getElementById('au-rollback-btn'),
      urlInput: document.getElementById('au-manifest-url'),
      checkBtn: document.getElementById('au-check-btn'),
      lanDiscoverBtn: document.getElementById('au-lan-discover-btn'),
      lanHallBtn: document.getElementById('au-lan-hall-btn'),
      lanWatchBadge: document.getElementById('au-lan-watch-badge'),
      remoteCard: document.getElementById('au-remote-card'),
      remoteTitle: document.getElementById('au-remote-title'),
      remoteNotes: document.getElementById('au-remote-notes'),
      remoteActions: document.getElementById('au-remote-actions'),
      pickBtn: document.getElementById('au-pick-local-btn'),
      dropZone: document.getElementById('au-drop-zone'),
      fileInput: document.getElementById('au-local-file-input'),
      localCard: document.getElementById('au-local-card'),
      localTitle: document.getElementById('au-local-title'),
      localMeta: document.getElementById('au-local-meta'),
      localApplyBtn: document.getElementById('au-local-apply-btn'),
      progressWrap: document.getElementById('au-progress-wrap'),
      progressBar: document.getElementById('au-progress-bar'),
      progressText: document.getElementById('au-progress-text'),
      status: document.getElementById('au-status'),
      relaunchBtn: document.getElementById('au-relaunch-btn')
    };

    if (!els.modal) return;

    if (els.settingsBtn) els.settingsBtn.addEventListener('click', openModal);
    if (els.closeBtn) els.closeBtn.addEventListener('click', closeModal);
    els.modal.addEventListener('click', function (e) {
      if (e.target === els.modal) closeModal();
    });

    if (els.checkBtn) els.checkBtn.addEventListener('click', function () { checkOnlineUpdate(false); });
    if (els.lanDiscoverBtn) els.lanDiscoverBtn.addEventListener('click', discoverLanServer);
    if (els.lanHallBtn) els.lanHallBtn.addEventListener('click', openLanUpdateHall);
    if (els.urlInput) {
      els.urlInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') checkOnlineUpdate(false);
      });
      els.urlInput.addEventListener('input', function () {
        updateLanHallButton(els.urlInput.value);
      });
    }
    if (els.pickBtn) els.pickBtn.addEventListener('click', pickLocalFile);
    if (els.localApplyBtn) els.localApplyBtn.addEventListener('click', applyLocalFile);
    if (els.relaunchBtn) els.relaunchBtn.addEventListener('click', triggerRelaunch);
    if (els.rollbackBtn) els.rollbackBtn.addEventListener('click', triggerRollback);

    if (els.fileInput) {
      els.fileInput.addEventListener('change', function () {
        var f = els.fileInput.files && els.fileInput.files[0];
        if (f) handlePickedDomFile(f);
      });
    }

    if (els.dropZone) {
      ['dragenter', 'dragover'].forEach(function (ev) {
        els.dropZone.addEventListener(ev, function (e) {
          e.preventDefault();
          e.stopPropagation();
          els.dropZone.classList.add('is-dragover');
        });
      });
      ['dragleave', 'drop'].forEach(function (ev) {
        els.dropZone.addEventListener(ev, function (e) {
          e.preventDefault();
          e.stopPropagation();
          els.dropZone.classList.remove('is-dragover');
        });
      });
      els.dropZone.addEventListener('drop', function (e) {
        var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) handlePickedDomFile(f);
      });
    }

    // 注册原生端实时进度推送与外部双击 .qsup 回调
    window.__onAppUpdateProgress = handleProgressUpdate;
    window.__onPendingUpdateFile = function () { checkPendingExternalUpdateFile(); };

    // 启动初始化：读取环境信息、按真实健康门控确认热更新、接管双击的 .qsup、按间隔静默查新
    function isAppHealthyForConfirm() {
      if (bootFatalError || window.__SHELL_BOOT_FAILED) return false;
      var appReady = Boolean(window.app && typeof window.app.renderCurrentQuestion === 'function');
      var gateActive = Boolean(window.__ACTIVATION_GATE_ACTIVE === true && typeof window.ShellActivation === 'object');
      return appReady || gateActive;
    }

    function stopHealthyTimers() {
      if (healthyTimer) { clearTimeout(healthyTimer); healthyTimer = null; }
      if (healthyPollTimer) { clearInterval(healthyPollTimer); healthyPollTimer = null; }
    }

    function scheduleHealthyConfirm() {
      if (healthyConfirmed) return;
      if (bootFatalError || window.__SHELL_BOOT_FAILED) {
        stopHealthyTimers();
        return;
      }
      var b = bridge();
      if (!b || typeof b.confirmUpdateHealthy !== 'function') return;
      if (!isAppHealthyForConfirm()) return;
      if (healthyTimer) return;
      healthyTimer = setTimeout(function () {
        healthyTimer = null;
        if (healthyConfirmed || !isAppHealthyForConfirm()) return;
        healthyConfirmed = true;
        stopHealthyTimers();
        try { Promise.resolve(b.confirmUpdateHealthy()).catch(function () {}); } catch (_) {}
      }, 600);
    }

    function armHealthyWatcher() {
      if (healthyConfirmed || bootFatalError || window.__SHELL_BOOT_FAILED) return;
      if (isAppHealthyForConfirm()) {
        scheduleHealthyConfirm();
        return;
      }
      window.addEventListener('quizshell:app-ready', scheduleHealthyConfirm, { once: true });
      if (!healthyPollTimer) {
        var checks = 0;
        healthyPollTimer = setInterval(function () {
          checks++;
          if (healthyConfirmed || bootFatalError || window.__SHELL_BOOT_FAILED) {
            stopHealthyTimers();
            return;
          }
          if (isAppHealthyForConfirm()) {
            scheduleHealthyConfirm();
            return;
          }
          if (checks >= 25) {
            stopHealthyTimers();
          }
        }, 350);
      }
    }

    function handleEnvLoaded(info) {
      renderEnvSummary();
      if (info && info.rolledBack) {
        toast('检测到上次热更新启动异常，已自动回滚至稳定版本', 4000);
      }
      armHealthyWatcher();
      checkPendingExternalUpdateFile();
    }

    fetchEnvInfo().then(function (info) {
      handleEnvLoaded(info);

      // 若已配置更新清单地址且距离上次自动检查超过 12 小时，静默查新；若为局域网地址则开启推送监听
      var savedUrl = getSavedManifestUrl();
      if (savedUrl) {
        updateLanHallButton(savedUrl);
        if (isLanHttpUrl(savedUrl)) {
          startLanPushWatcher();
        }
        var lastTs = 0;
        try { lastTs = parseInt(localStorage.getItem(LAST_CHECK_KEY) || '0', 10) || 0; } catch (_) {}
        if (Date.now() - lastTs > CHECK_INTERVAL_MS) {
          setTimeout(function () { checkOnlineUpdate(true); }, 5000);
        }
      }
    });

    // HTTP 回落模式下 pywebviewready 可能晚于 DOMContentLoaded 到达，补刷桌面桥能力与待安装 .qsup
    window.addEventListener('pywebviewready', function () {
      if (pywebviewRefreshed) return;
      if (!state.info || state.info.platform === 'web' || !state.info.canHotPatch) {
        pywebviewRefreshed = true;
        fetchEnvInfo().then(handleEnvLoaded);
      }
    }, { once: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUI);
  else initUI();

  return {
    open: openModal,
    close: closeModal,
    checkOnlineUpdate: checkOnlineUpdate,
    discoverLanServer: discoverLanServer,
    startLanPushWatcher: startLanPushWatcher,
    stopLanPushWatcher: stopLanPushWatcher,
    pickLocalFile: pickLocalFile,
    compareSemver: compareSemver,
    getVersion: getRuntimeVersion
  };
})();
