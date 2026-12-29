// [分片→app.js] 热点/局域网双机免流量同步：对端发现、确认卡、同步负载构建｜只改分片；改完 npm run build:app
QuizFeatures.define(class LanQuickSync {
  // ================= 📶 热点 / 局域网双机免流量双向同步 =================
  async getLanDeviceName() {
    const bridge = window.__SecurityEngine;
    if (bridge && typeof bridge.getDeviceName === 'function') {
      try {
        const name = await Promise.resolve(bridge.getDeviceName());
        if (name && String(name).trim()) return String(name).trim();
      } catch (_) {}
    }
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
    if (/Android/i.test(ua)) return 'Android 设备';
    if (/iPad/i.test(ua)) return 'iPad';
    if (/iPhone/i.test(ua)) return 'iPhone';
    if (/Windows/i.test(ua)) return 'Windows 电脑';
    if (/Macintosh/i.test(ua)) return 'Mac 电脑';
    return '当前设备';
  }

  setLanQuickStatus(msg, cls) {
    const el = document.getElementById('lan-sync-quick-status');
    if (!el) return;
    el.textContent = msg || '';
    el.className = 'lan-quick-log' + (cls ? ' ' + cls : '');
    this.syncStatusIndicator?.(el, msg, cls);
  }

  hideLanQuickConfirmCard() {
    this._lanPendingAskId = null;
    this._lanPendingAskDevice = null;
    const card = document.getElementById('lan-quick-confirm-card');
    if (card) card.style.display = 'none';
  }

  /**
   * 同步打包局域网全量同步快照（立即刷盘所有防抖记录，再序列化全量数据）。
   * @returns {string} 全量同步 JSON 字符串
   */
  buildLanSyncPayloadJsonSync() {
    this.flushAllPendingSaves();
    const payload = this.buildBackupPayload();
    return JSON.stringify(payload);
  }

  /**
   * 局域网全量同步前的数据就绪与打包：若 IndexedDB 预加载尚未结束则先等待就绪，
   * 随后刷盘并打包全部学习信息（做题记录、错题收藏、生词本、打字笔记、题单、FSRS、打卡统计等）。
   * @returns {Promise<string>} 序列化后的全量同步 JSON
   */
  async prepareLanSyncPayloadJson() {
    try {
      if (window.ShellUserStore && typeof window.ShellUserStore.isPreloaded === 'function' &&
          !window.ShellUserStore.isPreloaded() && typeof window.ShellUserStore.preloadAll === 'function') {
        await Promise.race([
          window.ShellUserStore.preloadAll(),
          new Promise(resolve => setTimeout(resolve, 3500))
        ]);
      }
    } catch (_) {}
    await this.prepareTransfer();
    return this.buildLanSyncPayloadJsonSync();
  }

  /**
   * 格式化局域网全量同步完成后的结果摘要。
   * @param {Object} res applyBackupPayload 返回对象
   * @returns {string} 摘要文案
   */
  formatLanSyncSummary(res) {
    if (!res) return '';
    if (res.summary) return this.transferSummary(res.summary)+' · 设置 → 数据与恢复';
    const parts = [];
    if (res.mergedAnswersCount > 0) parts.push(`答题 ${res.mergedAnswersCount}`);
    if (res.mergedFavoritesCount > 0) parts.push(`收藏 ${res.mergedFavoritesCount}`);
    if (res.mergedNotesCount > 0) parts.push(`笔记 ${res.mergedNotesCount}`);
    if (res.mergedVocabCount > 0) parts.push(`生词 ${res.mergedVocabCount}`);
    const detail = parts.length ? `（${parts.join(' · ')}）` : '（做题/生词/笔记已全部对齐）';
    return `融合 ${(res.appliedBanks && res.appliedBanks.length) || 0} 个题库${detail}`;
  }

  async flushLanSyncUserStore() {
    try {
      if (window.ShellUserStore && typeof window.ShellUserStore.flush === 'function') {
        await window.ShellUserStore.flush();
      }
    } catch (_) {}
  }

  showLanQuickConfirmCard(reqId, deviceName) {
    this._lanPendingAskId = reqId;
    this._lanPendingAskDevice = deviceName || '未知设备';
    const card = document.getElementById('lan-quick-confirm-card');
    const title = document.getElementById('lan-quick-confirm-title');
    if (title) {
      title.textContent = `发现设备【${this._lanPendingAskDevice}】，是否允许全量同步（做题/生词/笔记等）？`;
    }
    if (card) card.style.display = 'flex';
  }

  async respondLanQuickConfirm(allow) {
    const seq = this._lanQuickSeq;
    const reqId = this._lanPendingAskId;
    const peerDevice = this._lanPendingAskDevice || '对端设备';
    this.hideLanQuickConfirmCard();
    if (!reqId) return;
    const bridge = window.__SecurityEngine;
    if (bridge && typeof bridge.lanSyncRespondRequest === 'function') {
      try {
        await Promise.resolve(bridge.lanSyncRespondRequest(reqId, Boolean(allow)));
      } catch (_) {}
    }
    if (seq !== this._lanQuickSeq || this._lanPendingAskId) return;
    if (allow) {
      this._lanQuickLastPeerName = peerDevice;
      this.setLanQuickStatus(`已允许【${peerDevice}】，正在双向全量融合（做题/生词/笔记）…`, '');
    } else {
      this.setLanQuickStatus(`已拒绝【${peerDevice}】的连接请求，继续等待其他设备…`, '');
    }
  }

  openLanSyncModal() {
    const modal = document.getElementById('lan-sync-modal');
    if (!modal) return;
    modal.classList.remove('account-focus');
    modal.setAttribute?.('aria-labelledby','qs-sync-title');
    document.getElementById('qs-account')?.querySelector?.('summary')?.removeAttribute('tabindex');
    this.stopLanQuickSync(true);
    this.stopLanSyncHost(true);
    this.switchLanSyncTab('host');
    this.setLanSyncStatus('host', '启动后请在另一台设备点击「输入配对码」即可双向融合', '');
    this.setLanSyncStatus('join', '', '');
    this.refreshCloudSyncForm();
    if (typeof this.refreshWebdavForm === 'function') this.refreshWebdavForm();
    this.setupAppleLanWebGuide();
    modal.classList.add('open');
    const pill = document.getElementById('lan-quick-device-pill');
    if (pill) {
      this.getLanDeviceName().then(name => {
        if (pill) pill.textContent = `本机：${name}`;
      });
    }
  }

  /**
   * 规范化用户输入的电脑局域网地址并打开 /sync 互传页面（纯网页/苹果端适用）。
   */
  normalizeAppleLanSyncUrl(raw) {
    let v = String(raw || '').trim();
    if (!v || /^\//.test(v)) return '';
    if (/^[a-z][a-z\d+.-]*:\/\//i.test(v) && !/^https?:\/\//i.test(v)) return '';
    if (!/^https?:\/\//i.test(v)) v = 'http://' + v;
    try {
      const url = new URL(v);
      if (!url.hostname || url.username || url.password) return '';
      // 原生配对码服务只提供 /quizshell-sync/* 接口，不提供网页互传页。
      const port = Number(url.port);
      if (port >= 28795 && port <= 28805) return '';
      const authority = v.split('://')[1].split(/[/?#]/)[0];
      if (!/:\d+$/.test(authority)) url.port = '8777';
      url.pathname = '/sync';
      url.search = '';
      url.hash = '';
      return url.href;
    } catch (_) {
      return '';
    }
  }

  setupAppleLanWebGuide() {
    const guide = document.getElementById('lan-web-apple-guide');
    if (!guide) return;
    const hasNativeBridge = Boolean(window.__SecurityEngine);
    guide.style.display = hasNativeBridge ? 'none' : 'block';
    if (hasNativeBridge) return;

    const input = document.getElementById('lan-web-server-input');
    const openBtn = document.getElementById('lan-web-open-sync-btn');
    const qsbakBtn = document.getElementById('lan-web-export-qsbak-btn');
    const saved = safeStorage.get('quiz_apple_lan_server') || '';
    if (input && !input.value && saved) input.value = saved;

    if (openBtn && !openBtn.dataset.bound) {
      openBtn.dataset.bound = '1';
      openBtn.addEventListener('click', () => {
        const rawVal = input ? input.value.trim() : '';
        const targetUrl = this.normalizeAppleLanSyncUrl(rawVal);
        if (!targetUrl) {
          this.showToast('请在电脑双击“启动题库服务器.bat”，再填电脑 IP:8777；配对码地址不能用于网页互传');
          if (input) input.focus();
          return;
        }
        safeStorage.set('quiz_apple_lan_server', targetUrl);
        if (input) input.value = targetUrl;
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
      });
    }
    if (qsbakBtn && !qsbakBtn.dataset.bound) {
      qsbakBtn.dataset.bound = '1';
      qsbakBtn.addEventListener('click', () => this.downloadBackupQsbak());
    }
  }

  closeLanSyncModal() {
    this._lanJoinSession?.abort();
    this._lanJoinSession = null;
    this.stopLanQuickSync(false);
    this.stopLanSyncHost(false);
    const modal = document.getElementById('lan-sync-modal');
    if (modal) {
      modal.classList.remove('open','account-focus');
      modal.setAttribute?.('aria-labelledby','qs-sync-title');
      document.getElementById('qs-account')?.querySelector?.('summary')?.removeAttribute('tabindex');
      const returnFocus = modal._accountReturnFocus;
      delete modal._accountReturnFocus;
      if (returnFocus?.isConnected) returnFocus.focus({preventScroll:true});
    }
  }

  // 一键与配对码共用同一个原生监听。首个调用仍同步发出，随后依次等待桥接返回。
  queueLanListener(action) {
    const previous = this._lanListenerPending;
    const task = previous ? previous.then(action) : Promise.resolve(action());
    const finish = () => {
      if (this._lanListenerPending === pending) this._lanListenerPending = null;
    };
    const pending = task.then(finish, finish);
    this._lanListenerPending = pending;
    return task;
  }

  stopNativeLanListener(bridge) {
    if (typeof bridge?.lanSyncStop !== 'function') return;
    try { this.queueLanListener(() => bridge.lanSyncStop()); } catch (_) {}
  }

  toggleLanQuickSync() {
    if (this._lanQuickActive) {
      this.stopLanQuickSync(true);
    } else {
      this.startLanQuickSync();
    }
  }

  /**
   * 停止局域网一键自动同步状态与轮询定时器。
   * @param {boolean} [updateUi=true] 是否还原按钮与状态提示文案
   * @param {boolean} [skipNativeStop=false] 是否跳过下发原生 lanSyncStop（切换至配对码主机时由 lanSyncStart 接管停旧服务）
   */
  stopLanQuickSync(updateUi = true, skipNativeStop = false) {
    this._lanQuickSeq = (this._lanQuickSeq || 0) + 1;
    this._lanQuickActive = false;
    this._lanQuickLastPeerName = null;
    this._lanQuickSession?.abort();
    this._lanQuickSession = null;
    this._lanQuickDiscovery?.abort();
    this._lanQuickDiscovery = null;
    if (this._lanQuickPollTimer) {
      clearInterval(this._lanQuickPollTimer);
      this._lanQuickPollTimer = null;
    }
    if (this._lanQuickExpireTimer) {
      clearTimeout(this._lanQuickExpireTimer);
      this._lanQuickExpireTimer = null;
    }
    this.hideLanQuickConfirmCard();
    if (!skipNativeStop) {
      const bridge = window.__SecurityEngine;
      if (bridge && typeof bridge.lanSyncCancelDiscover === 'function') {
        try { bridge.lanSyncCancelDiscover(); } catch (_) {}
      }
      this.stopNativeLanListener(bridge);
    }
    const btn = document.getElementById('lan-sync-quick-btn');
    const btnText = document.getElementById('lan-sync-quick-btn-text');
    if (btn) btn.classList.remove('is-scanning');
    if (btnText) btnText.textContent = '一键自动同步';
    if (updateUi) {
      this.setLanQuickStatus('两台设备同时点击上方按钮，自动探测并双向全量融合：做题记录、错题收藏、生词本、笔记与打卡统计', '');
    }
  }

  async probeLanQuickPeerUrl(baseUrl, excludeToken, timeoutMs = 650, signal) {
    try {
      const resp = await this._lanHttpFetch(`${baseUrl}/quizshell-sync/ping`, { method: 'GET', timeoutMs, signal });
      if (!resp.ok) return null;
      const j = await resp.json();
      if (j && j.ok && j.app === 'QuizShellSync' && j.quick === true) {
        if (excludeToken && j.token && j.token === excludeToken) return null;
        if (!this._lanPeerGzipMap) this._lanPeerGzipMap = new Map();
        this._lanPeerGzipMap.set(baseUrl, Boolean(j.gzip));
        return {
          url: baseUrl,
          device: j.device || '附近设备',
          token: j.token || '',
          gzip: Boolean(j.gzip)
        };
      }
    } catch (_) {}
    return null;
  }

  static isPrivateLanIp(ip) {
    const parts = String(ip || '').split('.');
    if (parts.length !== 4 || parts.some(n => !/^\d{1,3}$/.test(n) || Number(n) > 255)) return false;
    const [a, b] = parts.map(Number);
    return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
  }

  static localLanOrigin(value) {
    try {
      const url = new URL(String(value || ''));
      if (url.protocol === 'http:' && !url.username && !url.password && this.isPrivateLanIp(url.hostname)) return url.origin;
    } catch (_) {}
    return '';
  }

  static async readLanDiscoveryHint(bridge) {
    let hint = null;
    try {
      const raw = typeof bridge?.lanDiscoveryHint === 'function' ? await bridge.lanDiscoveryHint() : await bridge?.lanServerHint?.();
      hint = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (_) {}
    const ips = Array.isArray(hint?.ips) ? [hint.ip, ...hint.ips] : [hint?.ip];
    const localIps = [...new Set(ips.filter(ip => this.isPrivateLanIp(ip)))];
    const gateway = this.isPrivateLanIp(hint?.gateway) ? hint.gateway : '';
    const prefixes = [...new Set([gateway, ...localIps].filter(Boolean).map(ip => ip.slice(0, ip.lastIndexOf('.'))))];
    return { gateway, localIps, prefixes };
  }

  static lanSubnetAddresses(prefixes) {
    return prefixes.flatMap(prefix => Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`));
  }

  // 每个探测独立补位，首个有效应答即可结束。取消时不再启动新探测。
  static firstLanDiscoveryMatch(candidates, probe, { signal, limit = 48 } = {}) {
    if (!candidates.length || signal?.aborted) return Promise.resolve(null);
    return new Promise(resolve => {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let next = 0;
      let running = 0;
      let done = false;
      const onAbort = () => finish(null);
      const finish = value => {
        if (done) return;
        done = true;
        signal?.removeEventListener('abort', onAbort);
        controller?.abort();
        resolve(value);
      };
      const run = async () => {
        running++;
        while (!done && next < candidates.length) {
          const candidate = candidates[next++];
          let hit;
          try { hit = await probe(candidate, controller?.signal); } catch (_) {}
          if (hit) finish(hit);
        }
        if (--running === 0) finish(null);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      for (let i = 0; i < Math.min(limit, candidates.length); i++) void run();
    });
  }

  async findLanSyncPeer(probe, signal, scanPort = 28795, opts = {}) {
    const hint = await this.$static.readLanDiscoveryHint(window.__SecurityEngine);
    const recent = this.$static.localLanOrigin(safeStorage.get('quiz_lan_last_sync_origin'));
    const localIps = new Set(hint.localIps);
    const toUrl = (ip, port = 28795) => `http://${ip}:${port}`;
    const gateways = [hint.gateway, ...hint.prefixes.map(prefix => prefix + '.1'),
      '192.168.43.1', '192.168.137.1', '172.20.10.1', '192.168.1.1'];
    const candidates = new Set();
    if (recent) {
      const host = new URL(recent).hostname;
      if (!localIps.has(host) && (!hint.prefixes.length || hint.prefixes.includes(host.slice(0, host.lastIndexOf('.'))))) {
        candidates.add(recent);
      }
    }
    for (const ip of gateways) {
      if (!ip || localIps.has(ip)) continue;
      for (let port = 28795; port <= 28805; port++) candidates.add(toUrl(ip, port));
    }
    for (const ip of this.$static.lanSubnetAddresses(hint.prefixes.slice(0, 4))) {
      if (!localIps.has(ip)) {
        candidates.add(toUrl(ip));
        if (scanPort !== 28795) candidates.add(toUrl(ip, scanPort));
      }
    }
    const candidateList = [...candidates];
    const bridge = window.__SecurityEngine;
    const useNativeProxy = (
      typeof window !== 'undefined'
      && window.location
      && window.location.protocol === 'https:'
      && bridge
      && typeof bridge.lanHttpRequest === 'function'
    );
    // 桌面端虚拟域名下若支持原生后台扫描，改为单次可取消调用，避免 48 路 JS→Python 探测堵死桥接与 UI。
    if (opts && opts.nativeQuick && useNativeProxy && typeof bridge.lanSyncDiscoverQuick === 'function') {
      if (signal?.aborted) return null;
      const onAbort = () => {
        try { bridge.lanSyncCancelDiscover?.(); } catch (_) {}
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const raw = await Promise.resolve(bridge.lanSyncDiscoverQuick(candidateList, opts.excludeToken || '', 400));
        if (signal?.aborted || !raw) return null;
        const hit = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (hit && hit.url) {
          if (!this._lanPeerGzipMap) this._lanPeerGzipMap = new Map();
          this._lanPeerGzipMap.set(hit.url, Boolean(hit.gzip));
          return hit;
        }
        return null;
      } catch (_) {
        return null;
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    }
    const limit = useNativeProxy ? 6 : 48;
    return this.$static.firstLanDiscoveryMatch(candidateList, probe, { signal, limit });
  }

  async discoverLanQuickPeer(excludeToken, seqCheck, signal) {
    const deadline = Date.now() + 120000;
    let round = 0;
    while (!signal?.aborted && (!seqCheck || seqCheck()) && Date.now() < deadline) {
      const hit = await this.findLanSyncPeer((url, probeSignal) =>
        !seqCheck || seqCheck() ? this.probeLanQuickPeerUrl(url, excludeToken, 600, probeSignal) : null,
        signal, 28795 + (round++ % 11), { nativeQuick: true, excludeToken });
      if (signal?.aborted || (seqCheck && !seqCheck())) return null;
      if (hit) return hit;
      await new Promise(resolve => {
        const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve(); };
        const timer = setTimeout(finish, 800);
        signal?.addEventListener('abort', finish, { once: true });
      });
    }
    return null;
  }

  // 接收期间也可能切换配对模式。将会话检查传给恢复事务的写入前检查。
  lanTransferOptions(isAlive) {
    return {channel:'lan', guard() {
      if (!isAlive()) throw Error('本次配对已结束，请重新同步');
    }};
  }

  /**
   * 局域网一键自动同步：自动角色协商 + 双向设备确认 + 智能增量融合 + 完成后自动退出监听。
   */
  async startLanQuickSync() {
    this._lanJoinSession?.abort();
    this._lanJoinSession = null;
    this.stopLanSyncHost(false);
    this.stopLanQuickSync(false);

    const seq = (this._lanQuickSeq = (this._lanQuickSeq || 0) + 1);
    this._lanQuickActive = true;
    const session = new AbortController();
    this._lanQuickSession = session;
    const isAlive = () => this._lanQuickActive && seq === this._lanQuickSeq;

    const btn = document.getElementById('lan-sync-quick-btn');
    const btnText = document.getElementById('lan-sync-quick-btn-text');
    if (btn) btn.classList.add('is-scanning');
    if (btnText) btnText.textContent = '扫描中（点此取消）';

    const bridge = window.__SecurityEngine;
    const canHost = Boolean(bridge && typeof bridge.lanSyncStartQuick === 'function');
    this.setLanQuickStatus('正在准备同步并查找同一 Wi-Fi / 热点下的设备…', '');
    let myDeviceName, localJson;
    try {
      [myDeviceName, localJson] = await Promise.all([this.getLanDeviceName(), this.prepareLanSyncPayloadJson()]);
    } catch (e) {
      if (isAlive()) {
        this.stopLanQuickSync(false);
        this.setLanQuickStatus('同步准备失败：' + (e?.message || '无法读取本机数据'), 'err');
      }
      return;
    }
    if (!isAlive()) return;
    let myToken = '';
    let hostStartErr = '';

    // 1. 先尝试启动本机快速等待监听（2 分钟有效），实现双端同时点击不死锁
    if (canHost) {
      this.setLanQuickStatus('正在开启安全监听并搜索同一 Wi-Fi / 热点设备…', '');
      try {
        const raw = await this.queueLanListener(() => isAlive() ? bridge.lanSyncStartQuick(localJson) : null);
        if (!isAlive()) return;
        const info = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (info && info.ok) {
          myToken = info.token || '';
        } else {
          hostStartErr = String((info && info.error) || '局域网监听端口启动失败');
        }
      } catch (e) {
        if (!isAlive()) return;
        hostStartErr = String((e && e.message) || '局域网监听端口启动失败');
        Diag.push('lanQuick.start', e);
      }
    } else {
      this.setLanQuickStatus('正在搜索局域网中已开启一键同步的手机或电脑…', '');
    }

    // 2. 启动等待端轮询（监听对方握手确认请求 + 接收融合载荷）与 2 分钟自动超时收尾
    if (canHost && myToken) {
      let pollBusy = false;
      this._lanQuickPollTimer = setInterval(async () => {
        if (!isAlive() || pollBusy) return;
        pollBusy = true;
        try {
          if (typeof bridge.lanSyncPollRequest === 'function' && !this._lanPendingAskId) {
            const askRaw = await Promise.resolve(bridge.lanSyncPollRequest());
            if (!isAlive()) return;
            if (askRaw && typeof askRaw === 'string' && askRaw.trim()) {
              try {
                const askObj = JSON.parse(askRaw);
                if (askObj && askObj.id) {
                  this._lanQuickDiscovery?.abort();
                  this._lanQuickDiscovery = null;
                  this.showLanQuickConfirmCard(askObj.id, askObj.device || '未知设备');
                  this.setLanQuickStatus(`收到来自【${askObj.device || '未知设备'}】的同步请求，请在下方确认`, '');
                }
              } catch (_) {}
            }
          }
          if (typeof bridge.lanSyncPoll === 'function') {
            const recv = await Promise.resolve(bridge.lanSyncPoll());
            if (!isAlive()) return;
            if (recv && typeof recv === 'string' && recv.trim()) {
              let remotePayload = null;
              try { remotePayload = JSON.parse(recv); } catch (_) {
                this.setLanQuickStatus('收到无效同步数据包', 'err');
                return;
              }
              const remapInfo = this.buildBackupBankRemap(remotePayload);
              if (!window.ShellUserStore?.stageChanges && Object.keys(remapInfo.remap).length) this.applyBackupBankRemap(remotePayload, remapInfo.remap);
              const valErr = this.validateBackupPayload(remotePayload);
              if (valErr && !window.ShellUserStore?.stageChanges) {
                this.setLanQuickStatus(valErr, 'err');
                return;
              }
              const res = await this.receiveTransfer(remotePayload,this.lanTransferOptions(isAlive));
              if (!isAlive()) return;
              if (res && res.storageFailed) {
                this.setLanQuickStatus('本地存储空间不足，部分学习记录未能保存，请清理空间后重试', 'err');
                return;
              }
              await this.flushLanSyncUserStore();
              if (!isAlive()) return;
              const peerName = this._lanQuickLastPeerName || '对端设备';
              this.stopLanQuickSync(false);
              this.closeLanSyncModal();
              this.showToast(`✅ 与【${peerName}】数据已接收 · ${this.formatLanSyncSummary(res)}`, 3600);
            }
          }
        } catch (err) {
          if (!isAlive()) return;
          this.setLanQuickStatus(err.message,'err');
          Diag.push('lanQuick.poll', err);
        } finally {
          pollBusy = false;
        }
      }, 600);

    }
      this._lanQuickExpireTimer = setTimeout(() => {
        if (!isAlive()) return;
        this.stopLanQuickSync(true);
        this.setLanQuickStatus('等待超时（2 分钟已自动关闭监听），如需同步请重新点击', '');
      }, 120000);

    // 3. 并发扫描对端：若搜到对端且本机应作为发起方（无本机监听，或确定性 token 破冰胜出），发起握手确认
    const scan = typeof AbortController === 'function' ? new AbortController() : null;
    this._lanQuickDiscovery = scan;
    let peer;
    try {
      peer = await this.discoverLanQuickPeer(myToken, isAlive, scan?.signal);
    } catch (e) {
      if (isAlive()) {
        this.stopLanQuickSync(false);
        this.setLanQuickStatus('搜索设备失败：' + (e?.message || '请检查网络'), 'err');
      }
      return;
    }
    if (this._lanQuickDiscovery === scan) this._lanQuickDiscovery = null;
    if (!isAlive()) return;

    if (peer) {
      const shouldInitiate = !myToken || !peer.token || (myToken < peer.token);
      if (shouldInitiate && !this._lanPendingAskId) {
        // 作为发起方：先释放本机监听，防止对方也反连过来
        if (this._lanQuickPollTimer) { clearInterval(this._lanQuickPollTimer); this._lanQuickPollTimer = null; }
        if (this._lanQuickExpireTimer) { clearTimeout(this._lanQuickExpireTimer); this._lanQuickExpireTimer = null; }
        this.stopNativeLanListener(bridge);

        this.setLanQuickStatus(`已连接至【${peer.device}】，等待对方确认…`, '');
        try {
          const askResp = await this._lanHttpFetch(`${peer.url}/quizshell-sync/ask`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ device: myDeviceName }),
            timeoutMs: 32000,
            signal: session.signal
          });
          if (!isAlive()) return;
          const askText = await askResp.text();
          if (!isAlive()) return;
          let askJson = null;
          try { askJson = JSON.parse(askText); } catch (_) {}
          if (!askResp.ok || !askJson || !askJson.approved || !askJson.pin) {
            const errCode = askJson && askJson.error;
            const msg = errCode === 'rejected'
              ? `对方【${peer.device}】拒绝了本次同步请求`
              : (errCode === 'timeout' ? `等待【${peer.device}】确认超时，请重试` : `未能建立同步连接（${errCode || askResp.status}）`);
            this.stopLanQuickSync(true);
            this.setLanQuickStatus(msg, 'err');
            return;
          }

          const peerName = askJson.device || peer.device;
          const peerSupportsGzip = Boolean(peer.gzip || (this._lanPeerGzipMap && this._lanPeerGzipMap.get(peer.url)));
          this.setLanQuickStatus(`对方【${peerName}】已允许，正在${peerSupportsGzip ? '极速压缩' : '双向全量'}融合（做题/生词/笔记）…`, '');
          const exRes = await this._sendLanExchange(peer.url, askJson.pin, localJson, peerSupportsGzip, session.signal);
          if (!isAlive()) return;
          if (!exRes.ok) {
            this.stopLanQuickSync(true);
            this.setLanQuickStatus(exRes.status === 413 ? '同步数据包超过 50 MB 传输上限' : `数据交换失败（HTTP ${exRes.status}）`, 'err');
            return;
          }
          let remotePayload = null;
          try {
            remotePayload = JSON.parse(exRes.text);
          } catch (_) {
            this.stopLanQuickSync(true);
            this.setLanQuickStatus('收到无效同步数据包（JSON 格式异常）', 'err');
            return;
          }
          const remapInfo = this.buildBackupBankRemap(remotePayload);
          if (!window.ShellUserStore?.stageChanges && Object.keys(remapInfo.remap).length) this.applyBackupBankRemap(remotePayload, remapInfo.remap);
          const valErr = this.validateBackupPayload(remotePayload);
          if (valErr && !window.ShellUserStore?.stageChanges) {
            this.stopLanQuickSync(true);
            this.setLanQuickStatus(valErr, 'err');
            return;
          }
          const res = await this.receiveTransfer(remotePayload,this.lanTransferOptions(isAlive));
          if (!isAlive()) return;
          if (res && res.storageFailed) {
            this.stopLanQuickSync(true);
            this.setLanQuickStatus('本地存储空间不足，部分学习记录未能保存，请清理空间后重试', 'err');
            return;
          }
          await this.flushLanSyncUserStore();
          if (!isAlive()) return;
          this.rememberLanSyncPeer(peer.url);
          this.stopLanQuickSync(false);
          this.closeLanSyncModal();
          const perfTip = exRes.compressed && exRes.savedPct > 0
            ? `（${exRes.elapsedMs}ms · 传输瘦身 ${exRes.savedPct}%）`
            : `（${exRes.elapsedMs}ms）`;
          this.showToast(`✅ 与【${peerName}】数据已接收 · ${this.formatLanSyncSummary(res)}${perfTip}`, 3600);
          return;
        } catch (e) {
          if (!isAlive()) return;
          this.stopLanQuickSync(true);
          this.setLanQuickStatus('握手失败：' + (e && e.message ? e.message : '网络中断'), 'err');
          return;
        }
      }
    } else if (!canHost || !myToken) {
      this.stopLanQuickSync(true);
      this.setLanQuickStatus(
        canHost
          ? (`本机局域网监听开启失败（${hostStartErr || '无法绑定端口'}），且未探测到对端设备`)
          : '未探测到已开启一键同步的设备，请先在另一台手机/电脑上点击「一键自动同步」',
        'err'
      );
      return;
    }

    if (isAlive() && !this._lanPendingAskId) {
      this.setLanQuickStatus('本机已就绪，正在等待同一 Wi-Fi / 热点下的另一台设备点击「一键自动同步」（2 分钟有效）…', '');
    }
  }
}, {
  published: '_lanPeerGzipMap',
  state: '_lanJoinSession _lanListenerPending _lanPeerGzipMap _lanPendingAskDevice _lanPendingAskId' + ' ' +
    '_lanQuickActive _lanQuickDiscovery _lanQuickExpireTimer _lanQuickLastPeerName _lanQuickPollTimer' + ' ' +
    '_lanQuickSeq _lanQuickSession',
  services: '_lanHttpFetch _sendLanExchange applyBackupBankRemap buildBackupBankRemap buildBackupPayload' + ' ' +
    'downloadBackupQsbak flushAllPendingSaves prepareTransfer receiveTransfer refreshCloudSyncForm' + ' ' +
    'refreshWebdavForm rememberLanSyncPeer setLanSyncStatus showToast stopLanSyncHost switchLanSyncTab' + ' ' +
    'syncStatusIndicator transferSummary validateBackupPayload',
  statics: 'firstLanDiscoveryMatch lanSubnetAddresses localLanOrigin readLanDiscoveryHint'
});
