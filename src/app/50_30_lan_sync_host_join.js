// [分片→app.js] 局域网同步弹窗页签、主机托管/加入、对端探测｜只改分片；改完 npm run build:app
QuizFeatures.define(class LanSyncHostJoin {
  switchLanSyncTab(tab) {
    const mode = (tab === 'join' || tab === 'cloud' || tab === 'webdav') ? tab : 'host';
    if (mode !== 'join') {
      this._lanJoinSession?.abort();
      this._lanJoinSession = null;
    }
    if (mode === 'join' || mode === 'cloud' || mode === 'webdav') {
      this.stopLanSyncHost(true);
    }
    const tabHost = document.getElementById('lan-sync-tab-host');
    const tabJoin = document.getElementById('lan-sync-tab-join');
    const tabCloud = document.getElementById('lan-sync-tab-cloud');
    const tabWebdav = document.getElementById('lan-sync-tab-webdav');
    const paneHost = document.getElementById('lan-sync-host-pane');
    const paneJoin = document.getElementById('lan-sync-join-pane');
    const paneCloud = document.getElementById('lan-sync-cloud-pane');
    const paneWebdav = document.getElementById('lan-sync-webdav-pane');
    if (tabHost) tabHost.classList.toggle('active', mode === 'host');
    if (tabJoin) tabJoin.classList.toggle('active', mode === 'join');
    if (tabCloud) tabCloud.classList.toggle('active', mode === 'cloud');
    if (tabWebdav) tabWebdav.classList.toggle('active', mode === 'webdav');
    const cardLan = document.getElementById('sync-card-lan');
    const cardWebdav = document.getElementById('sync-card-webdav');
    const cardFile = document.getElementById('sync-card-file');
    if (cardLan) cardLan.classList.toggle('is-active', mode !== 'webdav');
    if (cardWebdav) cardWebdav.classList.toggle('is-active', mode === 'webdav');
    if (cardFile) cardFile.classList.remove('is-active');
    if (paneHost) paneHost.style.display = mode === 'host' ? '' : 'none';
    if (paneJoin) paneJoin.style.display = mode === 'join' ? '' : 'none';
    if (paneCloud) paneCloud.style.display = mode === 'cloud' ? '' : 'none';
    if (paneWebdav) paneWebdav.style.display = mode === 'webdav' ? '' : 'none';
    if (mode === 'cloud') this.refreshCloudSyncForm();
    if (mode === 'webdav' && typeof this.refreshWebdavForm === 'function') this.refreshWebdavForm();
  }

  setLanSyncStatus(side, msg, cls) {
    const id = side === 'join'
      ? 'lan-sync-join-status'
      : (side === 'cloud'
        ? 'lan-sync-cloud-status'
        : (side === 'webdav' ? 'lan-sync-webdav-status' : 'lan-sync-host-status'));
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = msg || '';
    if (cls==='err' && ['webdav','cloud'].includes(side)) {
      const retry=document.createElement('button');
      retry.type='button';
      retry.textContent=side==='webdav'?'重试未完成分片':'重新双向核对';
      retry.onclick=()=>side==='webdav'?this.handleWebdavManualSync():this.handleCloudSyncAction('twoway');
      if (el.appendChild) el.appendChild(retry);
    }
    el.className = 'lan-sync-status' + (cls ? ' ' + cls : '');
    this.syncStatusIndicator?.(el, msg, cls);
    const pane = el.closest?.('#lan-sync-host-pane, #lan-sync-join-pane');
    pane?.classList.toggle('is-scanning', cls !== 'err' && /正在|等待|搜索|查找|连接中|扫描/.test(msg || ''));
  }

  /**
   * 在本机启动局域网/热点双向同步主机服务，生成 4 位配对码并轮询接收对方记录。
   */
  async startLanSyncHost() {
    this.stopLanQuickSync(true, true);
    const bridge = window.__SecurityEngine;
    if (!bridge || typeof bridge.lanSyncStart !== 'function') {
      const webTip = '纯网页端无法监听端口，请在安卓 App 或电脑客户端点击「生成配对码」，网页端可切到「输入配对码」连接它们';
      this.setLanSyncStatus('host', webTip, 'err');
      if (typeof this.showToast === 'function') {
        this.showToast('当前为网页/独立文件环境，无法监听端口；请在电脑客户端或安卓 App 中生成配对码，本机切到「输入配对码」连接', 3200);
      }
      return;
    }
    const startBtn = document.getElementById('lan-sync-host-start');
    const stopBtn = document.getElementById('lan-sync-host-stop');
    const pinBox = document.getElementById('lan-sync-pin-box');
    const addrEl = document.getElementById('lan-sync-host-addr');

    if (this._lanSyncPollTimer) {
      clearInterval(this._lanSyncPollTimer);
      this._lanSyncPollTimer = null;
    }
    const hostSeq = (this._lanSyncHostSeq = (this._lanSyncHostSeq || 0) + 1);
    if (startBtn) startBtn.disabled = true;
    this.setLanSyncStatus('host', '正在准备学习数据并启动同步服务…', '');

    try {
      const needWaitPreload = Boolean(
        window.ShellUserStore &&
        typeof window.ShellUserStore.isPreloaded === 'function' &&
        !window.ShellUserStore.isPreloaded() &&
        typeof window.ShellUserStore.preloadAll === 'function'
      );
      const payloadStr = needWaitPreload
        ? await this.prepareLanSyncPayloadJson()
        : this.buildLanSyncPayloadJsonSync();
      if (hostSeq !== this._lanSyncHostSeq) return;

      const raw = await this.queueLanListener(() =>
        hostSeq === this._lanSyncHostSeq ? bridge.lanSyncStart(payloadStr) : null);
      if (hostSeq !== this._lanSyncHostSeq) return;
      const info = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!info || !info.ok) {
        const errMsg = (info && info.error) ? info.error : '启动同步服务失败，请确认已开启热点或连接 Wi-Fi';
        this.setLanSyncStatus('host', errMsg, 'err');
        if (typeof this.showToast === 'function') this.showToast(errMsg, 2600);
        return;
      }
      if (pinBox) this.renderLanPairCode(pinBox, info.pin || '----');
      if (addrEl) {
        const list = Array.isArray(info.ips) && info.ips.length ? info.ips : [info.ip];
        addrEl.textContent = '本机地址：' + list.map(ip => `${ip}:${info.port}`).join('  或  ');
      }
      if (stopBtn) stopBtn.style.display = '';
      if (startBtn) startBtn.textContent = '重新生成';
      this.setLanSyncStatus('host', '等待另一台设备输入配对码连接（手机开热点或连同一 Wi-Fi）…', 'ok');

      if (this._lanSyncPollTimer) clearInterval(this._lanSyncPollTimer);
      let pollBusy = false;
      this._lanSyncPollTimer = setInterval(async () => {
        if (hostSeq !== this._lanSyncHostSeq) return;
        if (pollBusy) return;
        pollBusy = true;
        try {
          if (!bridge || typeof bridge.lanSyncPoll !== 'function') return;
          const recv = await Promise.resolve(bridge.lanSyncPoll());
          if (hostSeq !== this._lanSyncHostSeq) return;
          if (!recv || typeof recv !== 'string' || !recv.trim()) return;
          let remotePayload = null;
          try {
            remotePayload = JSON.parse(recv);
          } catch (_) {
            this.setLanSyncStatus('host', '收到无效同步数据包', 'err');
            return;
          }
          const remapInfo = this.buildBackupBankRemap(remotePayload);
          if (!window.ShellUserStore?.stageChanges && Object.keys(remapInfo.remap).length) {
            this.applyBackupBankRemap(remotePayload, remapInfo.remap);
          }
          const err = this.validateBackupPayload(remotePayload);
          if (err && !window.ShellUserStore?.stageChanges) {
            this.setLanSyncStatus('host', err, 'err');
            return;
          }
          const res = await this.receiveTransfer(remotePayload,
            this.lanTransferOptions(() => hostSeq === this._lanSyncHostSeq));
          if (hostSeq !== this._lanSyncHostSeq) return;
          if (res && res.storageFailed) {
            this.setLanSyncStatus('host', '本地存储空间不足，部分学习记录未能保存，请清理空间后重试', 'err');
            return;
          }
          await this.flushLanSyncUserStore();
          if (hostSeq !== this._lanSyncHostSeq) return;
          this.stopLanSyncHost(false);
          if (typeof this.recordBackupCheckpoint === 'function') this.recordBackupCheckpoint('lan');
          this.closeLanSyncModal();
          this.showToast(`✅ 双机数据已接收 · ${this.formatLanSyncSummary(res)}`, 3600);
        } catch (pollErr) {
          if (hostSeq !== this._lanSyncHostSeq) return;
          this.setLanSyncStatus('host',pollErr.message,'err');
          Diag.push('lanSync.poll', pollErr);
        } finally {
          pollBusy = false;
        }
      }, 800);
    } catch (e) {
      if (hostSeq !== this._lanSyncHostSeq) return;
      const errMsg = '启动失败：' + (e && e.message ? e.message : '未知错误');
      this.setLanSyncStatus('host', errMsg, 'err');
      if (typeof this.showToast === 'function') this.showToast(errMsg, 2600);
    } finally {
      if (startBtn && hostSeq === this._lanSyncHostSeq) startBtn.disabled = false;
    }
  }

  stopLanSyncHost(updateUi = true) {
    this._lanSyncHostSeq = (this._lanSyncHostSeq || 0) + 1;
    if (this._lanSyncPollTimer) {
      clearInterval(this._lanSyncPollTimer);
      this._lanSyncPollTimer = null;
    }
    const bridge = window.__SecurityEngine;
    this.stopNativeLanListener(bridge);
    if (!updateUi) {
      const startBtn = document.getElementById('lan-sync-host-start');
      if (startBtn) startBtn.disabled = false;
    }
    if (updateUi) {
      const pinBox = document.getElementById('lan-sync-pin-box');
      const stopBtn = document.getElementById('lan-sync-host-stop');
      const startBtn = document.getElementById('lan-sync-host-start');
      const addrEl = document.getElementById('lan-sync-host-addr');
      if (pinBox) this.renderLanPairCode(pinBox, '----');
      if (stopBtn) stopBtn.style.display = 'none';
      if (startBtn) {
        startBtn.textContent = '生成配对码';
        startBtn.disabled = false;
      }
      if (addrEl) addrEl.textContent = '点击下方按钮启动本机同步服务';
      this.setLanSyncStatus('host', '已停止同步监听', '');
    }
  }

  async _lanHttpFetch(url, opts = {}) {
    const u = String(url || '');
    const bridge = window.__SecurityEngine;
    const needProxy = (
      typeof window !== 'undefined'
      && window.location
      && window.location.protocol === 'https:'
      && /^http:\/\//i.test(u)
      && bridge
      && typeof bridge.lanHttpRequest === 'function'
    );
    const ctl = new AbortController();
    const cancelError = new Error('已取消联网互传');
    cancelError.name = 'AbortError';
    let rejectStopped;
    const stopped = new Promise((_, reject) => { rejectStopped = reject; });
    stopped.catch(() => {});
    const stop = err => { ctl.abort(); rejectStopped(err); };
    const abort = () => stop(cancelError);
    if (opts.signal?.aborted) throw cancelError;
    opts.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => stop(new Error('联网传输超时，请检查 Wi-Fi / 热点后重试')), opts.timeoutMs || 5000);
    const wait = promise => Promise.race([promise, stopped]);
    try {
    if (needProxy) {
      const res = await wait(Promise.resolve(bridge.lanHttpRequest(
        opts.method || 'GET',
        u,
        opts.headers || {},
        opts.body != null ? opts.body : null,
        opts.timeoutMs || 5000,
        Boolean(opts.binary)
      )));
      const status = Number(res && res.status) || 0;
      const text = (res && res.text != null) ? String(res.text) : '';
      const rawHdrs = (res && res.headers && typeof res.headers === 'object') ? res.headers : {};
      return {
        ok: Boolean(res && res.ok),
        status,
        headers: { get: (k) => rawHdrs[String(k || '').toLowerCase()] || null },
        text: async () => text,
        json: async () => JSON.parse(text)
      };
    }
      const response = await wait(fetch(u, {
        method: opts.method || 'GET',
        headers: opts.headers || undefined,
        body: opts.body != null ? opts.body : undefined,
        cache: 'no-store',
        signal: ctl.signal
      }));
      if (opts.binaryResponse && typeof response.arrayBuffer === 'function') {
        const buf = await wait(response.arrayBuffer());
        return {
          ok: response.ok,
          status: response.status,
          headers: response.headers,
          arrayBuffer: async () => buf,
          text: async () => new TextDecoder('utf-8').decode(buf),
          json: async () => JSON.parse(new TextDecoder('utf-8').decode(buf))
        };
      }
      const text = await wait(response.text());
      return { ok: response.ok, status: response.status, headers: response.headers, text: async () => text, json: async () => JSON.parse(text) };
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', abort);
    }
  }

  /**
   * 局域网交换通道（自动协商 Gzip 双向压缩，不兼容旧端或无 CompressionStream 时无缝降级明文 JSON）。
   */
  async _sendLanExchange(peerUrl, pin, localJson, peerSupportsGzip, signal) {
    const t0 = Date.now();
    const rawBytes = typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(localJson).length
      : localJson.length;
    const bridge = window.__SecurityEngine;
    const isProxy = Boolean(
      typeof window !== 'undefined'
      && window.location
      && window.location.protocol === 'https:'
      && /^http:\/\//i.test(String(peerUrl || ''))
      && bridge
      && typeof bridge.lanHttpRequest === 'function'
    );

    let resp = null;
    let wireBytes = rawBytes;
    let compressed = false;

    if (peerSupportsGzip && isProxy) {
      compressed = true;
      resp = await this._lanHttpFetch(`${peerUrl}/quizshell-sync/exchange`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Quiz-Pin': pin,
          'X-Quiz-Encoding': 'gzip',
          'X-Quiz-Accept-Gzip': '1'
        },
        body: localJson,
        timeoutMs: 120000,
        signal
      });
    } else if (peerSupportsGzip) {
      const gzBytes = await this.compressTextToGzip(localJson);
      if (gzBytes) {
        compressed = true;
        wireBytes = gzBytes.byteLength;
        resp = await this._lanHttpFetch(`${peerUrl}/quizshell-sync/exchange`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Quiz-Pin': pin,
            'X-Quiz-Encoding': 'gzip',
            'X-Quiz-Accept-Gzip': '1'
          },
          body: gzBytes,
          timeoutMs: 120000,
          signal,
          binaryResponse: true
        });
      }
    }

    if (!resp) {
      resp = await this._lanHttpFetch(`${peerUrl}/quizshell-sync/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Quiz-Pin': pin },
        body: localJson,
        timeoutMs: 120000,
        signal
      });
    }

    let text = '';
    const hdrEnc = (resp.headers && typeof resp.headers.get === 'function')
      ? String(resp.headers.get('X-Quiz-Encoding') || resp.headers.get('Content-Encoding') || '').toLowerCase()
      : '';
    if (typeof resp.arrayBuffer === 'function' && (compressed || hdrEnc.includes('gzip'))) {
      const ab = await resp.arrayBuffer();
      const u8 = ab ? new Uint8Array(ab) : new Uint8Array(0);
      if (u8.length > 0 && (hdrEnc.includes('gzip') || this.isGzipBytes(u8))) {
        text = await this.decompressGzipToText(u8);
        compressed = true;
      } else {
        text = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8').decode(u8) : '';
      }
    } else {
      text = await resp.text();
    }

    const elapsedMs = Math.max(1, Date.now() - t0);
    const savedPct = (compressed && rawBytes > 0)
      ? Math.max(0, Math.round((1 - wireBytes / rawBytes) * 100))
      : 0;
    return {
      ok: Boolean(resp.ok),
      status: Number(resp.status) || 0,
      text,
      elapsedMs,
      rawBytes,
      wireBytes,
      compressed,
      savedPct
    };
  }

  async probeLanSyncUrl(baseUrl, timeoutMs = 650, signal) {
    try {
      const resp = await this._lanHttpFetch(`${baseUrl}/quizshell-sync/ping`, { method: 'GET', timeoutMs, signal });
      if (!resp.ok) return null;
      const j = await resp.json();
      if (j && j.ok && j.app === 'QuizShellSync' && j.quick !== true) {
        if (!this._lanPeerGzipMap) this._lanPeerGzipMap = new Map();
        this._lanPeerGzipMap.set(baseUrl, Boolean(j.gzip));
        return baseUrl;
      }
    } catch (_) {}
    return null;
  }

  /**
   * 探测手机热点网关或同一局域网下的同步主机。
   * @param {string} manualAddr 用户手填地址（可选）
   * @returns {Promise<string|null>} 命中的基础 URL
   */
  async discoverLanSyncHost(manualAddr, signal) {
    const raw = String(manualAddr || '').trim().replace(/\/+$/, '');
    if (raw) {
      const normalized = /^https?:\/\//i.test(raw) ? raw : ('http://' + raw);
      const hostOnly = normalized.replace(/:\d+$/, '');
      const addresses = Array.from({ length: 11 }, (_, i) => `${hostOnly}:${28795 + i}`);
      const probe = (url, signal) => this.probeLanSyncUrl(url, 1800, signal);
      if (normalized !== hostOnly) {
        const exact = await this.$static.firstLanDiscoveryMatch([normalized], probe, { signal });
        if (exact) return exact;
      }
      return this.$static.firstLanDiscoveryMatch(addresses.filter(url => url !== normalized), probe, { signal });
    }

    return this.findLanSyncPeer((url, probeSignal) => this.probeLanSyncUrl(url, 600, probeSignal), signal);
  }

  rememberLanSyncPeer(url) {
    const origin = this.$static.localLanOrigin(url);
    if (origin) safeStorage.set('quiz_lan_last_sync_origin', origin);
  }

  /**
   * 作为连接方：携带 4 位配对码与对方双向交换并智能融合学习记录。
   */
  async joinLanSyncPeer() {
    const pinInput = document.getElementById('lan-sync-join-pin');
    const addrInput = document.getElementById('lan-sync-join-addr');
    const joinBtn = document.getElementById('lan-sync-join-btn');
    const pin = pinInput ? pinInput.value.trim() : '';
    const manualAddr = addrInput ? addrInput.value.trim() : '';

    if (!/^\d{4}$/.test(pin)) {
      this.setLanSyncStatus('join', '请输入对方屏幕上显示的 4 位数字配对码', 'err');
      return;
    }

    this._lanJoinSession?.abort();
    const session = new AbortController();
    this._lanJoinSession = session;
    const isAlive = () => this._lanJoinSession === session && !session.signal.aborted;
    if (joinBtn) joinBtn.disabled = true;
    this.setLanSyncStatus('join', manualAddr ? '正在连接对方设备…' : '正在自动搜索热点/同网段主机…', '');
    try {
      const hostUrl = await this.discoverLanSyncHost(manualAddr, session.signal);
      if (!isAlive()) return;
      if (!hostUrl) {
        this.setLanSyncStatus('join', '未搜到主机：请确认已连上对方热点或同一 Wi-Fi，或把主机页面显示的 IP:端口 填入上方地址栏重试', 'err');
        if (joinBtn) joinBtn.disabled = false;
        return;
      }
      const peerSupportsGzip = Boolean(this._lanPeerGzipMap && this._lanPeerGzipMap.get(hostUrl));
      this.setLanSyncStatus('join', `已定位主机 (${hostUrl})，正在${peerSupportsGzip ? '极速压缩' : '双向全量'}传输并融合（做题/生词/笔记）…`, '');
      const localJson = await this.prepareLanSyncPayloadJson();
      if (!isAlive()) return;
      const exRes = await this._sendLanExchange(hostUrl, pin, localJson, peerSupportsGzip, session.signal);
      if (!isAlive()) return;
      const respText = exRes.text;
      if (!exRes.ok) {
        let errObj = null;
        try { errObj = JSON.parse(respText); } catch (_) {}
        const code = errObj && errObj.error;
        if (code === 'pin_mismatch') this.setLanSyncStatus('join', '配对码错误，请核对主机上的 4 位数字', 'err');
        else if (code === 'session_expired') this.setLanSyncStatus('join', '对方配对码已过期，请重新生成', 'err');
        else if (exRes.status === 413 || code === 'payload_too_large') this.setLanSyncStatus('join', '同步数据包超过 50 MB 传输上限', 'err');
        else this.setLanSyncStatus('join', `交换失败（HTTP ${exRes.status}）`, 'err');
        if (joinBtn) joinBtn.disabled = false;
        return;
      }

      let remotePayload = null;
      try {
        remotePayload = JSON.parse(respText);
      } catch (_) {
        this.setLanSyncStatus('join', '收到对方的数据格式异常，请确认两端版本一致后重试', 'err');
        return;
      }
      const remapInfo = this.buildBackupBankRemap(remotePayload);
      if (!window.ShellUserStore?.stageChanges && Object.keys(remapInfo.remap).length) {
        this.applyBackupBankRemap(remotePayload, remapInfo.remap);
      }
      const valErr = this.validateBackupPayload(remotePayload);
      if (valErr && !window.ShellUserStore?.stageChanges) {
        this.setLanSyncStatus('join', valErr, 'err');
        if (joinBtn) joinBtn.disabled = false;
        return;
      }
      const res = await this.receiveTransfer(remotePayload,this.lanTransferOptions(isAlive));
      if (!isAlive()) return;
      if (res && res.storageFailed) {
        this.setLanSyncStatus('join', '本地存储空间不足，部分学习记录未能保存，请清理空间后重试', 'err');
        return;
      }
      await this.flushLanSyncUserStore();
      if (!isAlive()) return;
      this.rememberLanSyncPeer(hostUrl);
      if (typeof this.recordBackupCheckpoint === 'function') this.recordBackupCheckpoint('lan');
      this.closeLanSyncModal();
      const perfTip = exRes.compressed && exRes.savedPct > 0
        ? `（${exRes.elapsedMs}ms · 传输瘦身 ${exRes.savedPct}%）`
        : `（${exRes.elapsedMs}ms）`;
      this.showToast(`✅ 双机数据已接收 · ${this.formatLanSyncSummary(res)}${perfTip}`, 3600);
    } catch (e) {
      if (!isAlive()) return;
      this.setLanSyncStatus('join', '连接失败：' + (e && e.message ? e.message : '请检查网络与配对码'), 'err');
    } finally {
      if (this._lanJoinSession === session || !this._lanJoinSession) {
        if (joinBtn) joinBtn.disabled = false;
        this._lanJoinSession = null;
      }
    }
  }
}, {
  published: '_lanJoinSession',
  state: '_lanJoinSession _lanPeerGzipMap _lanSyncHostSeq _lanSyncPollTimer',
  services: 'applyBackupBankRemap buildBackupBankRemap buildLanSyncPayloadJsonSync closeLanSyncModal' + ' ' +
    'compressTextToGzip decompressGzipToText findLanSyncPeer flushLanSyncUserStore formatLanSyncSummary' + ' ' +
    'handleCloudSyncAction handleWebdavManualSync isGzipBytes lanTransferOptions' + ' ' +
    'prepareLanSyncPayloadJson queueLanListener receiveTransfer recordBackupCheckpoint' + ' ' +
    'refreshCloudSyncForm refreshWebdavForm renderLanPairCode showToast stopLanQuickSync' + ' ' +
    'stopNativeLanListener syncStatusIndicator validateBackupPayload',
  statics: 'firstLanDiscoveryMatch localLanOrigin'
});
