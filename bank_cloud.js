// ==========================================================================
// 刷题壳 · 在线题库下载（壳专属，不随 lianti 同步）
// --------------------------------------------------------------------------
// 目标：出题方把「清单 manifest.json + .bank 文件」放到任意静态文件服务器，
// 用户在 App 内「在线题库」浏览 → 一键下载 → 自动走 ShellImporter 导入管线，
// 不再依赖微信传文件 + 手动「导入题库包」选文件。
//
// 清单格式（UTF-8 JSON，file 可相对清单地址解析，也可写完整 URL）：
// {
//   "name": "分发站名称",
//   "updatedAt": "2026-10-31",
//   "banks": [
//     { "name": "题库名（与库内 bank.json 的 name 一致则覆盖导入、进度保留）",
//       "file": "xxx.bank",
//       "size": 93394513,        // 可选：字节数，展示用
//       "count": 14209,          // 可选：题数，展示 + 更新提示
//       "version": "1031",       // 可选：版本/日期标记
//       "description": "一句话简介" }
//   ]
// }
// 生成清单：node tools/gen_bank_manifest.js（扫 题库包/ 自动读取真实库名与题数）
//
// 地址配置：默认常量 BANK_CLOUD_DEFAULT_URL（发布前可写死成你的清单地址），
// localStorage quiz_cloud_manifest_url 优先级更高，面板内「更改」随时可换。
//
// 网络：APK 内 WebView 以 file:// 打开且开启 AllowUniversalAccessFromFileURLs，
// fetch 任意 http(s) 静态地址不受 CORS 限制；浏览器调试请用同源服务器。
// ==========================================================================
window.BankCloud = (function () {
  'use strict';

  var BANK_CLOUD_DEFAULT_URL = ''; // ← 发布前可把默认清单地址写死在这里
  var URL_KEY = 'quiz_cloud_manifest_url';
  var LAN_PORT = 8777; // 局域网分发站固定端口（tools/lan_bank_server.py）
  var FETCH_OPTS = { cache: 'no-store' }; // 大文件不进 WebView 磁盘缓存，避免双份占用

  var els = {};
  var items = [];            // 清单条目
  var cards = [];            // 每个条目的 DOM 引用 {root, name, meta, desc, prog, progBar, progText, btn}
  var busy = new Map();      // itemKey -> { ctl, state, received, total, text }
  var loadedOnce = false;
  var importQueue = Promise.resolve();

  function itemKey(it) {
    return String((it && (it.id || it.file || it.url)) || '');
  }

  function findCardIndexByKey(key) {
    if (!key) return -1;
    for (let i = 0; i < items.length; i++) {
      if (itemKey(items[i]) === key) return i;
    }
    return -1;
  }

  function isImporterBusy() {
    const si = window.ShellImporter;
    if (!si) return false;
    if (typeof si.isBusy === 'function') return Boolean(si.isBusy());
    return Boolean(si._busy);
  }

  function throwIfAborted(signal) {
    if (signal && signal.aborted) {
      const error = new Error('Aborted'); error.name = 'AbortError'; throw error;
    }
  }

  function enqueueImport(bytes, name, onProg, signal) {
    const run = async () => {
      throwIfAborted(signal);
      const deadline = Date.now() + 60000;
      while (isImporterBusy()) {
        throwIfAborted(signal);
        if (Date.now() > deadline) throw new Error('等待其他题库导入完成超时，请重试');
        await new Promise(r => setTimeout(r, 120));
      }
      throwIfAborted(signal);
      return await window.ShellImporter.importAndApply(bytes, name, onProg, { transferable: true });
    };
    const next = importQueue.then(run, run);
    importQueue = next.catch(() => {});
    return next;
  }

  function app() { return window.app; }
  function toast(msg) { var a = app(); if (a && a.showToast) a.showToast(msg); }
  function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  function fmtBytes(n) {
    if (!n || n <= 0) return '';
    if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }
  function decodeSafe(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }

  // ================= 清单地址 =================
  function getUrl() {
    try {
      var saved = (localStorage.getItem(URL_KEY) || '').trim();
      if (saved) return saved;
      var brandCfg = (typeof window !== 'undefined' && window.__BRAND_CONFIG__) || null;
      if (brandCfg && brandCfg.cloudManifestUrl) return String(brandCfg.cloudManifestUrl).trim();
      return (BANK_CLOUD_DEFAULT_URL || '').trim();
    } catch (e) {
      return (BANK_CLOUD_DEFAULT_URL || '').trim();
    }
  }
  function setUrl(url) {
    try { localStorage.setItem(URL_KEY, String(url || '').trim()); } catch (e) {}
  }
  function shortUrl(u) {
    if (!u) return '未配置';
    return u.length > 46 ? u.slice(0, 22) + '…' + u.slice(-22) : u;
  }

  function shouldProxyLanHttp(url) {
    try {
      const b = window.__SecurityEngine;
      return Boolean(
        typeof location !== 'undefined'
        && location.protocol === 'https:'
        && /^http:\/\//i.test(String(url || ''))
        && b
        && typeof b.lanHttpRequest === 'function'
      );
    } catch (_) {
      return false;
    }
  }

  function isHttpsWebWithoutProxy() {
    try {
      const b = window.__SecurityEngine;
      return Boolean(
        typeof location !== 'undefined'
        && location.protocol === 'https:'
        && !(b && typeof b.lanHttpRequest === 'function')
      );
    } catch (_) {
      return false;
    }
  }

  function lanHallUrlOf(url) {
    try {
      var u = new URL(String(url || '').trim());
      if (u.protocol === 'http:') {
        return u.origin + '/';
      }
    } catch (_) {}
    return '';
  }

  function showLanHallGuide(url, customTip) {
    var hallUrl = lanHallUrlOf(url);
    if (!els.status) return;
    var msg = customTip || '苹果/纯网页 HTTPS 安全策略禁止后台直连 http:// 局域网接口；请点击下方按钮直接打开局域网下载大厅下载 .bank 后在 App 内导入：';
    els.status.innerHTML = '';
    els.status.className = 'bc-status';
    els.status.style.display = '';
    var txt = document.createElement('div');
    txt.textContent = msg;
    els.status.appendChild(txt);
    if (hallUrl) {
      var actRow = document.createElement('div');
      actRow.className = 'bc-lan-hall-actions';
      var link = document.createElement('a');
      link.className = 'bc-lan-hall-btn';
      link.href = hallUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = '打开局域网下载大厅 (' + hallUrl + ')';
      actRow.appendChild(link);
      els.status.appendChild(actRow);
    }
  }

  function b64ToBytes(b64) {
    const bin = atob(String(b64 || ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // ================= 下载（流式进度，超时熔断保护，可取消） =================
  async function fetchNativeChunks(bridge, url, onProgress, signal) {
    let token = '';
    let rejectAbort;
    const abortError = () => { const error = new Error('Aborted'); error.name = 'AbortError'; return error; };
    const aborted = new Promise((_, reject) => { rejectAbort = reject; });
    aborted.catch(() => {});
    // Release the UI immediately even if a native socket is still waiting for data.
    const close = () => {
      if (token) Promise.resolve().then(() => bridge.lanDownloadClose(token)).catch(() => {});
    };
    const onAbort = () => { rejectAbort(abortError()); close(); };
    if (signal && signal.aborted) throw abortError();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
      if (onProgress) onProgress(0, 0);
      const opening = Promise.resolve().then(() => bridge.lanDownloadOpen(url)).then(result => {
        if (result && result.ok) token = String(result.token || '');
        // An open call may finish after cancellation. Its late handle must also close.
        if (signal && signal.aborted) { close(); throw abortError(); }
        return result;
      });
      const meta = await Promise.race([opening, aborted]);
      if (!meta || !meta.ok || !token) throw new Error(meta && meta.error || '无法开始下载');
      const limit = 256 * 1024 * 1024;
      const total = Number(meta.total) || 0;
      if (total < 0 || total > limit) throw new Error('题库文件超过 256 MB');
      // Known sizes use one allocation; only unknown-length transfers need merging.
      const output = total ? new Uint8Array(total) : null;
      const parts = [];
      let received = 0;
      if (onProgress) onProgress(0, total);
      for (;;) {
        if (signal && signal.aborted) throw abortError();
        const piece = await Promise.race([Promise.resolve().then(() => bridge.lanDownloadRead(token)), aborted]);
        if (!piece || !piece.ok) throw new Error(piece && piece.error || '下载中断，请重试');
        const bytes = b64ToBytes(piece.b64 || '');
        if (bytes.length > 256 * 1024 || received + bytes.length > (total || limit)) throw new Error('下载数据大小异常');
        if (!piece.done && !bytes.length) throw new Error('下载中断，请重试');
        if (output) output.set(bytes, received); else parts.push(bytes);
        received += bytes.length;
        if (onProgress) onProgress(received, total);
        throwIfAborted(signal);
        if (piece.done) break;
      }
      if (total && received !== total) throw new Error('题库下载不完整，请重试');
      if (output) return output;
      const merged = new Uint8Array(received);
      let offset = 0;
      for (const bytes of parts) { merged.set(bytes, offset); offset += bytes.length; }
      return merged;
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
      close();
    }
  }

  async function fetchBytes(url, onProgress, signal) {
    if (shouldProxyLanHttp(url)) {
      const bridge = window.__SecurityEngine;
      if (typeof bridge.lanDownloadOpen === 'function' && typeof bridge.lanDownloadRead === 'function' && typeof bridge.lanDownloadClose === 'function') {
        return fetchNativeChunks(bridge, url, onProgress, signal);
      }
      if (signal && signal.aborted) {
        const ae = new Error('Aborted');
        ae.name = 'AbortError';
        throw ae;
      }
      if (onProgress) onProgress(0, 0);
      const res = await Promise.resolve(window.__SecurityEngine.lanHttpRequest('GET', url, {}, null, 60000, true));
      if (signal && signal.aborted) {
        const ae = new Error('Aborted');
        ae.name = 'AbortError';
        throw ae;
      }
      if (!res || !res.ok) {
        throw new Error((res && res.error) ? String(res.error) : ('HTTP ' + (res && res.status ? res.status : 0)));
      }
      const bytes = b64ToBytes(res.b64 || '');
      if (onProgress) onProgress(bytes.length, bytes.length);
      return bytes;
    }
    const reqCtl = new AbortController();
    let timer = null;
    let reader = null;
    let timedOut = false;
    const onExternalAbort = () => reqCtl.abort();
    if (signal) {
      if (signal.aborted) reqCtl.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const resetTimer = (ms) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        reqCtl.abort();
        if (reader) { try { reader.cancel(); } catch (_) {} }
      }, ms);
    };
    resetTimer(15000);
    try {
      const resp = await fetch(url, Object.assign({ signal: reqCtl.signal }, FETCH_OPTS));
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const total = Number(resp.headers.get('Content-Length')) || 0;
      if (!(resp.body && resp.body.getReader)) {
        // 老 WebView 无流式读取：一次性取全量，仅首尾两个进度点
        resetTimer(60000);
        if (onProgress) onProgress(0, total);
        const buf = await resp.arrayBuffer();
        if (onProgress) onProgress(buf.byteLength, total || buf.byteLength);
        throwIfAborted(signal);
        return new Uint8Array(buf);
      }
      reader = resp.body.getReader();
      const chunks = [];
      let received = 0, lastTick = 0;
      for (;;) {
        // 30 秒流式读取空闲超时保护，避免网络中断后无限死等
        resetTimer(30000);
        const r = await reader.read();
        throwIfAborted(reqCtl.signal);
        if (r.done) break;
        chunks.push(r.value);
        received += r.value.length;
        const now = Date.now();
        if (onProgress && (now - lastTick > 100 || !total)) {
          lastTick = now;
          onProgress(received, total);
        }
      }
      throwIfAborted(reqCtl.signal);
      const out = new Uint8Array(received);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.length; }
      return out;
    } catch (e) {
      if (reader) { try { reader.cancel(); } catch (_) {} }
      if (timedOut) throw new Error('网络数据传输超时，请重试');
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    }
  }

  function netErrMsg(e) {
    if (e && (e.name === 'TypeError' || /Failed to fetch|NetworkError/i.test(String(e.message)))) {
      return '连不上服务器：请检查网络，或地址是否写对';
    }
    return (e && e.message) ? String(e.message) : '未知错误';
  }

  function fileNameOf(url, fallback) {
    try {
      const p = new URL(url).pathname.split('/').pop();
      const n = decodeSafe(p);
      if (n && /\.(bank|zip|json)$/i.test(n)) return n;
    } catch (e) {}
    return (fallback || '在线题库') + '.bank';
  }

  // ================= 局域网自动搜索 =================
  // 原生桥给 Wi-Fi 网关/本机 IP → 对网段 8777 端口并发探测 manifest.json，
  // 命中合法清单即自动填入。浏览器调试时退化为「页面自己所在的地址」。
  function bridgeHint() {
    try {
      const b = window.__SecurityEngine;
      if (b && typeof b.lanServerHint === 'function') {
        const raw = b.lanServerHint();
        if (raw) {
          const j = JSON.parse(raw);
          if (j && (j.ip || j.gateway || (Array.isArray(j.ips) && j.ips.length))) return j;
        }
      }
    } catch (e) {}
    return null;
  }

  function prefixOf(ip) {
    const m = String(ip).match(/^(\d+\.\d+\.\d+)\./);
    return m ? m[1] + '.' : null;
  }

  async function probeManifest(ip, timeoutMs) {
    const url = 'http://' + ip + ':' + LAN_PORT + '/manifest.json';
    if (shouldProxyLanHttp(url)) {
      try {
        const res = await Promise.resolve(window.__SecurityEngine.lanHttpRequest('GET', url, {}, null, timeoutMs || 1200, false));
        if (!res || !res.ok || !res.text) return null;
        const data = JSON.parse(String(res.text).replace(/^\uFEFF/, ''));
        if ((data && Array.isArray(data.banks)) || Array.isArray(data)) return url;
      } catch (e) {}
      return null;
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs || 1200);
    try {
      const resp = await fetch(url, { signal: ctl.signal });
      if (!resp.ok) return null;
      const data = JSON.parse(await resp.text());
      if ((data && Array.isArray(data.banks)) || Array.isArray(data)) {
        return url;
      }
    } catch (e) {} finally { clearTimeout(timer); }
    return null;
  }

  function sortPrefixes(ips) {
    const uniq = [];
    (ips || []).forEach(ip => {
      const p = prefixOf(ip);
      if (p && uniq.indexOf(p) < 0) uniq.push(p);
    });
    const rank = (pfx) => {
      if (pfx.indexOf('192.168.') === 0) return 0;
      if (pfx.indexOf('10.') === 0) return 1;
      const m172 = pfx.match(/^172\.(\d+)\./);
      if (m172) {
        const b = parseInt(m172[1], 10);
        if (b >= 16 && b <= 31) return 2;
      }
      return 3;
    };
    return uniq.sort((a, b) => rank(a) - rank(b));
  }

  var scanning = false;
  async function autoDiscover() {
    if (scanning) return;
    const hint = bridgeHint();
    let targets = [];
    if (hint) {
      const ips = Array.isArray(hint.ips) && hint.ips.length ? hint.ips : (hint.ip ? [hint.ip] : []);
      targets = targets.concat(ips); // 本机 IP 优先直连探测
      const allSrc = hint.gateway ? [hint.gateway].concat(ips) : ips;
      const prefixes = sortPrefixes(allSrc).slice(0, 3);
      prefixes.forEach(p => {
        for (let i = 1; i <= 254; i++) {
          const candidate = p + i;
          if (targets.indexOf(candidate) < 0) targets.push(candidate);
        }
      });
    } else if (location.protocol === 'http:' || location.protocol === 'https:') {
      if (isHttpsWebWithoutProxy()) {
        setStatus('当前为苹果/纯网页 HTTPS 环境，请让电脑运行「启动局域网题库服务」，然后直接用 Safari 扫码电脑上的 /qr 页面或输入局域网地址 http://电脑IP:8777/manifest.json 打开下载大厅。', '');
        showConfig(true);
        return;
      }
      var hName = String(location.hostname || '').toLowerCase();
      if (hName && hName !== 'app.quizshell.local' && !/\.local$/i.test(hName)) {
        targets.push(location.hostname);
      } else {
        setStatus('当前运行于桌面本地安全域，请使用默认配置或填局域网分发站地址', '');
        return;
      }
    }
    if (!targets.length) {
      setStatus('拿不到局域网信息，请手动填写清单地址', 'err');
      return;
    }
    scanning = true;
    els.autoBtn.disabled = true;
    setStatus('正在搜索局域网里的题库分发站…', '');
    let found = null, done = 0;
    const mark = () => { done++; setStatus('正在搜索局域网里的题库分发站…（' + done + '/' + targets.length + '）', ''); };
    try {
      for (let i = 0; i < targets.length && !found; i += 64) {
        const chunk = targets.slice(i, i + 64);
        const hits = await Promise.all(chunk.map(ip =>
          probeManifest(ip).then(u => { mark(); return u; })
        ));
        found = hits.find(Boolean) || null;
      }
    } catch (e) { /* 单个探测失败已吞掉，这里兜底 */ }
    scanning = false;
    els.autoBtn.disabled = false;
    if (found) {
      setUrl(found);
      els.urlInput.value = found;
      els.serverUrl.textContent = shortUrl(found);
      showConfig(false);
      setStatus('已找到局域网分发站：' + found.replace(/^http:\/\//, '').replace(/\/manifest\.json$/, ''), '');
      toast('已连接局域网题库分发站');
      loadManifest(false);
    } else {
      setStatus('附近没找到分发站。确认：电脑上「启动题库服务器.bat」开着、防火墙已放行（tools\\allow_firewall_8777.bat）、手机与电脑连同一个 Wi-Fi。也可在下方手动填写地址。', 'err');
      showConfig(true);
    }
  }

  // ================= 清单 =================
  async function loadManifest(reportErrors) {
    const url = getUrl();
    if (!url) {
      showConfig(true);
      setStatus('还没配置题库分发地址。把出题方提供的清单网址（…/manifest.json）填到下方，保存即可。', '');
      return;
    }
    els.serverUrl.textContent = shortUrl(url);
    if (isHttpsWebWithoutProxy() && /^http:\/\//i.test(url)) {
      showLanHallGuide(url);
      return;
    }
    setStatus('正在获取题库清单…', '');
    if (els.list && typeof els.list.querySelector === 'function' && !els.list.querySelector('.bc-card')) {
      if (typeof els.list.setAttribute === 'function') els.list.setAttribute('aria-busy', 'true');
      els.list.innerHTML =
        '<div class="abyss-skel-card" data-bc-skeleton="1" aria-hidden="true">' +
          '<span class="abyss-skel-line is-title"></span>' +
          '<span class="abyss-skel-line is-meta"></span>' +
        '</div>' +
        '<div class="abyss-skel-card" data-bc-skeleton="1" aria-hidden="true">' +
          '<span class="abyss-skel-line is-title"></span>' +
          '<span class="abyss-skel-line is-meta"></span>' +
        '</div>' +
        '<div class="abyss-skel-card" data-bc-skeleton="1" aria-hidden="true">' +
          '<span class="abyss-skel-line is-title"></span>' +
          '<span class="abyss-skel-line is-meta"></span>' +
        '</div>';
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 15000);
    try {
      let text = '';
      if (shouldProxyLanHttp(url)) {
        const res = await Promise.resolve(window.__SecurityEngine.lanHttpRequest('GET', url, {}, null, 15000, false));
        if (!res || !res.ok) throw new Error((res && res.error) ? String(res.error) : ('HTTP ' + (res && res.status ? res.status : 0)));
        text = String(res.text || '');
      } else {
        const resp = await fetch(url, Object.assign({ signal: ctl.signal }, FETCH_OPTS));
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        text = await resp.text();
      }
      const data = JSON.parse(text.replace(/^\uFEFF/, ''));
      renderManifest(data, url);
    } catch (e) {
      console.error('[bank-cloud] manifest failed:', e);
      if (reportErrors) setStatus('清单获取失败：' + (e && e.name === 'AbortError' ? '请求超时，请检查网络连接' : netErrMsg(e)), 'err');
    } finally {
      clearTimeout(timer);
      if (els.list) {
        if (typeof els.list.removeAttribute === 'function') els.list.removeAttribute('aria-busy');
        if (typeof els.list.querySelectorAll === 'function') {
          els.list.querySelectorAll('[data-bc-skeleton]').forEach(node => {
            if (node && typeof node.remove === 'function') node.remove();
          });
        }
      }
    }
  }

  function renderManifest(data, manifestUrl) {
    const list = Array.isArray(data) ? data
      : (data && Array.isArray(data.banks)) ? data.banks : null;
    if (!list || !list.length) { setStatus('清单里没有题库条目（缺 banks 数组）', 'err'); return; }
    items = list.map(it => {
      if (!it || typeof it !== 'object' || !it.file) return null;
      let url;
      try { url = new URL(String(it.file), manifestUrl).href; } catch (e) { url = String(it.file); }
      if (!/^https?:\/\//i.test(url)) return null;
      let patchUrl = '';
      if (it.patch) {
        try { patchUrl = new URL(String(it.patch), manifestUrl).href; } catch (e) { patchUrl = String(it.patch); }
        if (!/^https?:\/\//i.test(patchUrl)) patchUrl = '';
      }
      const name = String(it.name || it.title || decodeSafe(url.split('/').pop().split('?')[0]) || '未命名题库');
      return {
        id: String(it.id || ''),
        file: String(it.file || ''),
        name: name,
        url: url,
        stableBankId: String(it.stableBankId || ''), revision: String(it.revision || ''),
        patchUrl: patchUrl,
        patchVersion: String(it.patchVersion || it.patchVer || ''),
        size: Number(it.size) || 0,
        count: Number(it.count || it.questions) || 0,
        version: String(it.version || it.updatedAt || it.date || ''),
        description: String(it.description || it.desc || '')
      };
    }).filter(Boolean);
    loadedOnce = true;
    if (!items.length) { setStatus('清单里没有可用题库条目', 'err'); return; }
    setStatus('', '');
    renderCards();
  }

  function installedBank(name,stableBankId) {
    const a = app();
    if (!a || !Array.isArray(a.banks)) return null;
    if (stableBankId) return a.banks.find(b=>b && b.stableBankId===stableBankId) || null;
    const hits=a.banks.filter(b=>b && b.name===name);
    return hits.length===1 ? hits[0] : null;
  }

  function installedCount(b) {
    if (!b) return 0;
    if (Array.isArray(b.questions) && !b._lazyStub) return b.questions.length;
    return Number(b.questionCount) || 0;
  }

  function metaText(it, installed) {
    const parts = [];
    if (it.count) parts.push(it.count + ' 题');
    if (it.size) parts.push(fmtBytes(it.size));
    if (it.version) parts.push(it.version);
    const localCount = installedCount(installed);
    if (installed && localCount > 0) parts.push('本地已装 ' + localCount + ' 题');
    return parts.join(' · ');
  }

  function renderCards() {
    els.list.innerHTML = '';
    cards = [];
    items.forEach((it, i) => {
      const root = document.createElement('div');
      root.className = 'bc-item';
      const main = document.createElement('div');
      main.className = 'bc-item-main';
      const name = document.createElement('div');
      name.className = 'bc-item-name';
      name.textContent = it.name;
      const meta = document.createElement('div');
      meta.className = 'bc-item-meta';
      const desc = document.createElement('div');
      desc.className = 'bc-item-desc';
      if (it.description) desc.textContent = it.description; else desc.style.display = 'none';
      const prog = document.createElement('div');
      prog.className = 'bc-progress';
      prog.style.display = 'none';
      prog.innerHTML = '<div class="bc-progress-track"><div class="bc-progress-bar"></div></div>' +
        '<span class="bc-progress-text"></span>';
      main.appendChild(name);
      main.appendChild(meta);
      main.appendChild(desc);
      main.appendChild(prog);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bc-item-btn';
      btn.addEventListener('click', () => downloadItem(i));
      root.appendChild(main);
      root.appendChild(btn);
      els.list.appendChild(root);
      cards.push({ root, name, meta, desc, prog, progBar: prog.querySelector('.bc-progress-bar'), progText: prog.querySelector('.bc-progress-text'), btn });
    });
    refreshInstallStates();
  }

  function applyBusyCardUI(i, task) {
    const c = cards[i];
    if (!c || !task) return;
    c.root.classList.remove('failed');
    c.root.dataset.downloadState = task.state;
    if (task.state === 'downloading') {
      c.btn.disabled = false;
      c.btn.textContent = '取消';
      c.prog.style.display = 'flex';
      if (task.received > 0 || task.total > 0) {
        setCardProgress(i, task.received, task.total);
      } else {
        c.progBar.style.width = '0%';
        c.progBar.classList.remove('indeterminate');
        c.progText.textContent = task.text || '连接中…';
      }
    } else if (task.state === 'importing') {
      c.btn.disabled = true;
      c.btn.textContent = '入库中…';
      c.prog.style.display = 'flex';
      c.progBar.style.width = '100%';
      c.progBar.classList.remove('indeterminate');
      c.progText.textContent = task.text || '下载完成，正在解析入库…';
    }
  }

  function refreshInstallStates() {
    items.forEach((it, i) => {
      const c = cards[i];
      if (!c) return;
      const key = itemKey(it);
      const installed = installedBank(it.name,it.stableBankId);
      const localCount = installedCount(installed);
      c.meta.textContent = metaText(it, installed);
      const hasNewPatch = Boolean(
        installed && !installed.stableBankId && !installed.revisionMaps && it.patchUrl && it.patchVersion
        && String(installed.patchVersion || '') !== String(it.patchVersion)
      );
      const outdated = Boolean(
        (installed && it.revision && installed.revision !== it.revision)
        || (installed && it.count && localCount > 0 && (localCount < it.count || (!it.patchVersion && localCount !== it.count)))
      );
      const hasPatch = Boolean(hasNewPatch && !outdated);
      c.root.classList.toggle('installed', !!installed);
      c.desc.style.display = it.description || outdated || hasPatch ? '' : 'none';
      if (outdated && it.revision) c.desc.textContent='修订版 '+it.revision+' · 下载后预览差异';
      else if (outdated) c.desc.textContent = '远端 ' + it.count + ' 题，本地 ' + localCount + ' 题，下载后可更新（进度保留）';
      else if (hasPatch) c.desc.textContent = '发现新勘误补丁 v' + it.patchVersion + '，秒级热修（无需重下整包，进度保留）';
      else if (it.description) c.desc.textContent = it.description;
      if (busy.has(key)) {
        applyBusyCardUI(i, busy.get(key));
        return;
      }
      c.btn.textContent = installed ? (outdated ? '更新' : (hasPatch ? '勘误热修' : '重新下载')) : '下载';
    });
  }

  function setCardProgress(i, received, total) {
    if (i < 0) return;
    const c = cards[i];
    if (!c) return;
    c.prog.style.display = 'flex';
    if (total) {
      const pct = Math.min(100, Math.round(received / total * 100));
      c.progBar.classList.remove('indeterminate');
      c.progBar.style.width = pct + '%';
      c.progText.textContent = pct + '% · ' + fmtBytes(received) + ' / ' + fmtBytes(total);
    } else {
      c.progBar.style.width = '30%';
      c.progBar.classList.add('indeterminate');
      c.progText.textContent = '已下载 ' + fmtBytes(received);
    }
  }

  function setCardState(i, state, note) {
    if (i < 0) return;
    const c = cards[i];
    if (!c) return;
    c.root.classList.remove('failed');
    c.root.dataset.downloadState = state;
    if (state === 'downloading') {
      c.btn.disabled = false;
      c.btn.textContent = '取消';
      c.prog.style.display = 'flex';
      if (note) c.progText.textContent = note;
    } else if (state === 'importing') {
      c.btn.textContent = '入库中…';
      c.btn.disabled = true;
      c.prog.style.display = 'flex';
      c.progBar.classList.remove('indeterminate');
      c.progBar.style.width = '100%';
      c.progText.textContent = note || '下载完成，正在解析入库…';
    } else if (state === 'failed') {
      c.btn.disabled = false;
      c.btn.textContent = '重试';
      c.root.classList.add('failed');
      c.prog.style.display = 'none';
      toast('下载失败：' + (note || '未知错误'));
    } else { // idle / installed
      c.btn.disabled = false;
      c.prog.style.display = 'none';
      c.progBar.classList.remove('indeterminate');
      refreshInstallStates();
      if (state === 'installed') { c.btn.textContent = '导入完成 ✓'; c.root.dataset.downloadState = 'installed'; }
    }
  }

  async function downloadItem(i) {
    const it = items[i];
    if (!it) return;
    const key = itemKey(it);
    if (busy.has(key)) {
      const active = busy.get(key);
      if (active && active.ctl) active.ctl.abort();
      return; // 下载中再点 = 取消
    }
    const cardIdx = () => findCardIndexByKey(key);
    const ctl = new AbortController();
    const installed = installedBank(it.name,it.stableBankId);
    const localCount = installedCount(installed);
    const hasNewPatch = Boolean(
      installed && !installed.stableBankId && !installed.revisionMaps && it.patchUrl && it.patchVersion
      && String(installed.patchVersion || '') !== String(it.patchVersion)
    );
    const outdated = Boolean(
      (installed && it.revision && installed.revision !== it.revision)
      || (installed && it.count && localCount > 0 && (localCount < it.count || (!it.patchVersion && localCount !== it.count)))
    );
    const usePatch = Boolean(
      hasNewPatch && !outdated
      && window.ShellImporter && typeof window.ShellImporter.applyBankPatch === 'function'
    );
    const targetUrl = usePatch ? it.patchUrl : it.url;
    if (isHttpsWebWithoutProxy() && /^http:\/\//i.test(String(targetUrl || ''))) {
      showLanHallGuide(targetUrl, 'HTTPS 网页无法在后台静默下载 http:// 直链，请点击下方按钮在 Safari 新页签直接下载后导入：');
      return;
    }
    const initText = usePatch ? '正在下载勘误补丁…' : '连接中…';
    const task = { ctl, state: 'downloading', received: 0, total: 0, text: initText };
    busy.set(key, task);
    setCardState(cardIdx(), 'downloading', initText);
    try {
      if (usePatch) {
        const bytes = await fetchBytes(it.patchUrl, (rec, tot) => {
          task.received = rec;
          task.total = tot;
          setCardProgress(cardIdx(), rec, tot);
        }, ctl.signal);
        throwIfAborted(ctl.signal);
        task.state = 'importing';
        task.text = '正在应用勘误补丁…';
        setCardState(cardIdx(), 'importing', task.text);
        const patchText = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
        let patchJson;
        try {
          patchJson = JSON.parse(patchText);
        } catch (_) {
          throw new Error('勘误补丁 JSON 格式损坏，请重试或联系维护者');
        }
        if (!patchJson.bankName) patchJson.bankName = it.name;
        if (!patchJson.patchVersion) patchJson.patchVersion = it.patchVersion;
        const res = await window.ShellImporter.applyBankPatch(patchJson);
        busy.delete(key);
        setCardState(cardIdx(), 'idle');
        toast('勘误热修完成：更新 ' + res.updated + ' 题，新增 ' + res.added + ' 题');
        return;
      }
      const bytes = await fetchBytes(it.url, (rec, tot) => {
        task.received = rec;
        task.total = tot;
        setCardProgress(cardIdx(), rec, tot);
      }, ctl.signal);
      throwIfAborted(ctl.signal);
      task.state = 'importing';
      task.text = '下载完成，正在解析题库…';
      setCardState(cardIdx(), 'importing', task.text);
      // 给浏览器 UI 线程 60ms 完整渲染首帧，更新进度与文案
      await new Promise(r => setTimeout(r, 60));
      const bank = await enqueueImport(bytes, fileNameOf(it.url, it.name), (pct, text) => {
        task.text = text || ('正在解析入库 ' + pct + '%…');
        setCardState(cardIdx(), 'importing', task.text);
      }, ctl.signal);
      busy.delete(key); // 先解锁再刷新：refreshInstallStates 会跳过仍在下载中的卡片
      if (bank) {
        setCardState(cardIdx(), 'installed');
        setTimeout(() => { if (!busy.size) closePanel(); }, 700);
      } else {
        const lastErr = window.ShellImporter && typeof window.ShellImporter.getLastError === 'function'
          ? window.ShellImporter.getLastError()
          : null;
        if (lastErr?.cancelled) { setCardState(cardIdx(), 'idle'); return; }
        const failMsg = (lastErr && lastErr.message) ? String(lastErr.message) : '解析失败';
        setCardState(cardIdx(), 'failed', failMsg);
      }
    } catch (e) {
      busy.delete(key); // 先删除忙碌标记再 refreshInstallStates，防止取消后按钮卡死在“取消”
      if (e && e.name === 'AbortError') { setCardState(cardIdx(), 'idle'); }
      else { console.error('[bank-cloud] download failed:', e); setCardState(cardIdx(), 'failed', netErrMsg(e)); }
    } finally {
      busy.delete(key);
    }
  }

  // ================= 直链导入 =================
  async function directImport() {
    const url = els.directUrl.value.trim();
    if (!url) { toast('请先粘贴 .bank / .zip / .json 文件直链'); return; }
    if (!/^https?:\/\//i.test(url)) { toast('请输入 http(s) 开头的完整链接'); return; }
    if (isHttpsWebWithoutProxy() && /^http:\/\//i.test(url)) {
      showLanHallGuide(url, 'HTTPS 网页无法在后台静默下载 http:// 直链，请点击下方按钮在 Safari 新页签直接下载后导入：');
      return;
    }
    const btn = els.directGo;
    btn.disabled = true;
    btn.textContent = '下载中…';
    try {
      const bytes = await fetchBytes(url, (rec, tot) => {
        btn.textContent = tot ? Math.min(99, Math.round(rec / tot * 100)) + '%' : fmtBytes(rec);
      });
      btn.textContent = '导入中…';
      await new Promise(r => setTimeout(r, 60));
      const cleanUrl = url.split('#')[0].split('?')[0];
      const name = decodeSafe(cleanUrl.split('/').pop()) || '在线题库包';
      const bank = await enqueueImport(bytes, name, (pct, text) => {
        btn.textContent = text || ('入库 ' + pct + '%');
      });
      if (bank) { els.directUrl.value = ''; closePanel(); }
    } catch (e) {
      if (!(e && e.name === 'AbortError')) toast('下载失败：' + netErrMsg(e));
    } finally {
      btn.disabled = false;
      btn.textContent = '下载导入';
    }
  }

  // ================= 面板 =================
  function setStatus(msg, cls) {
    els.status.textContent = msg || '';
    els.status.className = 'bc-status' + (cls ? ' ' + cls : '');
    els.status.style.display = msg ? '' : 'none';
  }
  function showConfig(show) {
    els.config.style.display = show ? '' : 'none';
    if (show) { els.urlInput.value = getUrl(); setTimeout(() => els.urlInput.focus(), 60); }
  }
  function openPanel() {
    const a = app();
    if (a && a.closeSettingsDrawer) a.closeSettingsDrawer();
    if (a && a.closeBankDrawer) a.closeBankDrawer();
    els.screen.style.display = 'flex';
    els.screen.classList.add('open');
    els.serverUrl.textContent = shortUrl(getUrl());
    // 每次打开都刷新清单；已有列表时静默（失败保留旧列表可继续下载），空列表时才报错
    loadManifest(items.length === 0);
    // 从没配过地址就自动搜一轮局域网分发站（扫到即填，用户零输入）
    if (!getUrl() && !scanning) autoDiscover();
  }
  function closePanel() {
    if (els.screen) {
      els.screen.classList.remove('open');
      els.screen.style.display = 'none';
    }
  }

  function initUI() {
    const map = {
      screen: 'bank-cloud-screen', close: 'bc-close-btn', serverUrl: 'bc-server-url',
      serverEdit: 'bc-server-edit', serverReload: 'bc-server-reload', config: 'bc-config-box',
      urlInput: 'bc-url-input', urlSave: 'bc-url-save', autoBtn: 'bc-auto-btn',
      status: 'bc-status', list: 'bc-list',
      directUrl: 'bc-direct-url', directGo: 'bc-direct-go'
    };
    for (const key of Object.keys(map)) els[key] = document.getElementById(map[key]);
    if (!els.screen) return;

    els.close.addEventListener('click', closePanel);
    els.autoBtn.addEventListener('click', autoDiscover);
    els.serverEdit.addEventListener('click', () => showConfig(els.config.style.display === 'none'));
    els.serverReload.addEventListener('click', () => { showConfig(false); loadManifest(true); });
    els.urlSave.addEventListener('click', () => {
      const v = els.urlInput.value.trim();
      if (!v) { toast('请输入清单地址'); return; }
      if (!/^https?:\/\//i.test(v)) { toast('地址需以 http(s):// 开头'); return; }
      setUrl(v);
      showConfig(false);
      loadManifest(true);
    });
    els.urlInput.addEventListener('keydown', e => { if (e.key === 'Enter') els.urlSave.click(); });
    els.directGo.addEventListener('click', directImport);
    els.directUrl.addEventListener('keydown', e => { if (e.key === 'Enter') directImport(); });

    // 三个入口：题库抽屉 / 设置抽屉 / 空状态首屏
    ['drawer-cloud-bank-btn', 'settings-act-cloud-bank', 'shell-empty-cloud-btn'].forEach(id => {
      const b = document.getElementById(id);
      if (b) b.addEventListener('click', openPanel);
    });

    window.__bankCloud = { open: openPanel, close: closePanel, reload: loadManifest };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUI);
  else initUI();

  return {
    open: openPanel, close: closePanel, openPanel, closePanel,
    loadManifest, renderManifest, renderCards, refreshInstallStates,
    enqueueImport, getUrl, setUrl, _getBusyMap: () => busy
  };
})();
