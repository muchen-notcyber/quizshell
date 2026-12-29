// [分片→app.js] 自建服务器云端同步：配置、口令、拉取合并与推送｜只改分片；改完 npm run build:app
QuizFeatures.define(class CloudSync {
  /** 读取云端同步持久化配置（服务器地址、多机共享口令、上次版本号） */
  loadCloudSyncConfig() {
    try {
      const raw = localStorage.getItem('quiz_cloud_sync_cfg_v1');
      if (raw) {
        const j = JSON.parse(raw);
        if (j && typeof j === 'object') return j;
      }
    } catch (_) {}
    return { serverUrl: '', syncKey: '', lastRev: 0, lastSyncAt: 0 };
  }

  /** 更新云端同步持久化配置 */
  saveCloudSyncConfig(patch) {
    const cur = this.loadCloudSyncConfig();
    const next = Object.assign({}, cur, patch || {});
    if (next.serverUrl !== cur.serverUrl || next.syncKey !== cur.syncKey) {
      next.lastRev = 0;
      next.lastSyncAt = 0;
      // 即便切换后又切回原目标，也不能接收之前的回包。
      next.targetRevision = (Number(cur.targetRevision) || 0) + 1;
    }
    if (!safeStorage.set('quiz_cloud_sync_cfg_v1', JSON.stringify(next))) {
      throw Error('无法保存云端同步配置，请检查本地存储');
    }
    return next;
  }

  /** 将云端同步配置回填到弹窗表单并展示最近一次同步状态 */
  refreshCloudSyncForm() {
    const cfg = this.loadCloudSyncConfig();
    const cred = (window.ShellActivation && typeof window.ShellActivation.getSyncCredential === 'function')
      ? window.ShellActivation.getSyncCredential()
      : null;
    const urlInput = document.getElementById('cloud-sync-server-url');
    const keyInput = document.getElementById('cloud-sync-key-input');
    if (urlInput && !urlInput.value.trim()) {
      urlInput.value = cfg.serverUrl || (cred && cred.serverUrl) || '';
    }
    if (keyInput && !keyInput.value.trim() && cfg.syncKey) {
      keyInput.value = cfg.syncKey;
    }
    if (cfg.lastSyncAt) {
      const dt = new Date(cfg.lastSyncAt);
      const timeStr = `${dt.getMonth() + 1}/${dt.getDate()} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
      this.setLanSyncStatus('cloud', `上次同步：${timeStr}（云端版本 v${cfg.lastRev || 0}）`, '');
    } else {
      this.setLanSyncStatus('cloud', '仅同步答题进度、错题统计、笔记与生词（自动略过原图，限 2 MB）', '');
    }
  }

  /** 随机生成一个易于跨设备手输的 10 位同步口令 */
  generateCloudSyncKey() {
    const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
    let s = 'QS-';
    for (let i = 0; i < 8; i++) {
      if (i === 4) s += '-';
      s += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    const keyInput = document.getElementById('cloud-sync-key-input');
    if (keyInput) keyInput.value = s;
    try {
      this.saveCloudSyncConfig({ syncKey: s });
    } catch (e) {
      this.setLanSyncStatus('cloud', e.message, 'err');
      return;
    }
    this.setLanSyncStatus('cloud', `已生成同步口令 ${s}，请在另一台设备输入同一口令后点同步`, 'ok');
    return s;
  }

  /** 解析并校验云端同步所需服务器 URL 与鉴权头 */
  getCloudSyncRequestContext(persist = true) {
    const cfg = this.loadCloudSyncConfig();
    const cred = (window.ShellActivation && typeof window.ShellActivation.getSyncCredential === 'function')
      ? window.ShellActivation.getSyncCredential()
      : { serverUrl: '', codeHash: '', deviceId: localStorage.getItem('quiz_device_uuid') || '' };
    const urlInput = document.getElementById('cloud-sync-server-url');
    const keyInput = document.getElementById('cloud-sync-key-input');
    const serverUrl = String((urlInput ? urlInput.value : '') || cfg.serverUrl || cred.serverUrl || '').trim().replace(/\/+$/, '');
    if (!serverUrl || !/^https?:\/\//i.test(serverUrl)) {
      throw new Error('请填写有效的云端同步服务器地址（需以 http:// 或 https:// 开头）');
    }
    const syncKey = String(keyInput ? keyInput.value : (cfg.syncKey || '')).trim();
    if (syncKey && syncKey.length < 6) {
      throw new Error('多机共享同步口令需至少 6 位字符（或留空使用本机激活凭证）');
    }
    if (!cred.codeHash && !syncKey) {
      throw new Error('未检测到激活凭证，请填写 ≥6 位的多机共享同步口令，或先完成设备激活');
    }
    if (!persist && (cfg.serverUrl !== serverUrl || cfg.syncKey !== syncKey)) {
      throw Error('云端配置已更改，请重新同步');
    }
    const saved = persist ? this.saveCloudSyncConfig({ serverUrl, syncKey }) : cfg;
    const headers = { 'Content-Type': 'application/json' };
    if (cred.codeHash) headers['X-Sync-Code-Hash'] = cred.codeHash;
    if (cred.deviceId) headers['X-Device-Id'] = cred.deviceId;
    if (syncKey) headers['X-Sync-Key'] = syncKey;
    return { serverUrl, headers, syncKey, cred, targetRevision: saved.targetRevision || 0 };
  }

  // 整个操作包括冲突重试复用同一组凭据。检查表单时不能顺带写入正在编辑的新配置。
  createCloudSyncOperation() {
    const ctx = this.getCloudSyncRequestContext();
    const identity = c => JSON.stringify([c.serverUrl, c.headers, c.targetRevision]);
    const target = identity(ctx);
    const guard = () => {
      let current;
      try { current = this.getCloudSyncRequestContext(false); } catch (_) {}
      if (!current || identity(current) !== target) {
        const error = Error('云端配置已更改，请重新同步');
        error.code = 'cloud_config_changed';
        throw error;
      }
    };
    const request = async (action, body = {}) => {
      guard();
      try {
        return await this.cloudSyncFetch(ctx.serverUrl + '/api/sync/' + action, ctx.headers, body);
      } finally {
        guard();
      }
    };
    return { guard, request, targetRevision: ctx.targetRevision };
  }

  /** 构造紧凑增量同步快照（校验 2 MB 体积上限） */
  prepareCloudSyncPayload() {
    this.flushAllPendingSaves();
    const payload = this.buildBackupPayload();
    // Keep legacy embedded question copies local. A frozen paper uses IDs, keys and orders.
    for(const bank of Object.values(payload.banks||{})){
      if(Array.isArray(bank.examHistory))bank.examHistory=bank.examHistory.map(entry=>{
        if(!entry?.paper?.questions)return entry;
        const {questions,...paper}=entry.paper;
        return {...entry,paper};
      });
    }
    const jsonStr = JSON.stringify(payload);
    const bytes = typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(jsonStr).length
      : unescape(encodeURIComponent(jsonStr)).length;
    const limit = 2 * 1024 * 1024;
    if (bytes > limit) {
      throw new Error(`同步包体积 ${(bytes / (1024 * 1024)).toFixed(2)} MB 超过 2 MB 上限，请改用本地导出或局域网同步，保留学习历史`);
    }
    return { payload, bytes };
  }

  async cloudSyncFetch(url, headers, bodyObj, timeoutMs = 15000) {
    const bridge = window.__SecurityEngine;
    const isHttpsPage = typeof window !== 'undefined' && window.location && window.location.protocol === 'https:';
    const isHttpTarget = /^http:\/\//i.test(String(url || ''));
    const bodyText = JSON.stringify(bodyObj || {});
    let status = 0;
    let ok = false;
    let text = '';

    if (isHttpsPage && isHttpTarget && bridge && (typeof bridge.cloudSyncHttpRequest === 'function' || typeof bridge.lanHttpRequest === 'function')) {
      const proxyRes = typeof bridge.cloudSyncHttpRequest === 'function'
        ? await Promise.resolve(bridge.cloudSyncHttpRequest('POST', url, headers || {}, bodyText, timeoutMs))
        : await Promise.resolve(bridge.lanHttpRequest('POST', url, headers || {}, bodyText, timeoutMs, false));
      status = Number(proxyRes && proxyRes.status) || 0;
      ok = Boolean(proxyRes && proxyRes.ok);
      text = (proxyRes && proxyRes.text != null) ? String(proxyRes.text) : '';
      if (!status && proxyRes && proxyRes.error) {
        throw new Error(`云端同步代理请求失败：${proxyRes.error}`);
      }
    } else {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers,
          body: bodyText,
          cache: 'no-store',
          signal: ctl.signal
        });
        status = resp.status;
        ok = resp.ok;
        text = await resp.text();
      } finally {
        clearTimeout(timer);
      }
    }

    let json = null;
    let parseErr = null;
    if (text && text.trim()) {
      try {
        json = JSON.parse(text);
      } catch (e) {
        parseErr = e;
      }
    } else {
      json = {};
    }
    if (!ok && status !== 409) {
      if (status === 401) throw new Error((json && json.message) || '云端鉴权失败（401）：需先绑定有效激活码或确认同步配置');
      if (status === 413) throw new Error('同步包体积超过服务器 2 MB 限制（413）');
      throw new Error((json && (json.message || json.error)) || `云端同步请求失败（HTTP ${status}）`);
    }
    if (parseErr) {
      throw new Error('云端同步返回了非 JSON 响应，请检查服务器地址或网络代理');
    }
    return { status, data: json || {} };
  }

  /** 查询云端快照元信息（版本号与更新时间） */
  async cloudSyncStatus(operation = this.createCloudSyncOperation()) {
    const res = await operation.request('status');
    operation.guard();
    return res.data;
  }

  /** 从云端拉取进度并通过 Smart Merge 无损融合到本地 */
  async cloudSyncPullAndMerge({ operation = this.createCloudSyncOperation() } = {}) {
    const { guard, request } = operation;
    const res = await request('pull');
    guard();
    const data = res.data;
    if (!data || !data.exists || !data.payload) {
      this.saveCloudSyncConfig({ lastRev: 0 });
      return { ok: true, merged: false, rev: 0, appliedBanks: [] };
    }
    const remotePayload = data.payload;
    const remapInfo = this.buildBackupBankRemap(remotePayload);
    if (!window.ShellUserStore?.stageChanges && Object.keys(remapInfo.remap).length) {
      this.applyBackupBankRemap(remotePayload, remapInfo.remap);
    }
    const valErr = this.validateBackupPayload(remotePayload);
    if (valErr && !window.ShellUserStore?.stageChanges) throw new Error('云端备份包校验失败：' + valErr);
    const mergeRes = await this.receiveTransfer(remotePayload,{channel:'cloud',guard});
    guard();
    if (mergeRes.summary?.waiting.length) throw Error('存在待匹配题库，已停止云端覆盖');
    if (mergeRes && mergeRes.storageFailed) {
      throw new Error('本地存储空间不足，部分学习记录未能保存，请清理空间后重试');
    }
    await this.flushLanSyncUserStore();
    guard();
    this.saveCloudSyncConfig({ lastRev: Number(data.rev) || 0, lastSyncAt: Date.now() });
    return {
      ok: true,
      merged: true,
      rev: Number(data.rev) || 0,
      appliedBanks: mergeRes.appliedBanks || []
    };
  }

  /** 推送本地进度到云端，若遇 409 乐观锁冲突则自动先拉取合并后再重推一次 */
  async cloudSyncPush(opts = {}) {
    const { operation = this.createCloudSyncOperation() } = opts;
    const { guard, request } = operation;
    guard();
    const cfg = this.loadCloudSyncConfig();
    const baseRev = (typeof opts.baseRev === 'number' && opts.baseRev >= 0) ? opts.baseRev : (Number(cfg.lastRev) || 0);
    await this.prepareTransfer();
    guard();
    const packed = this.prepareCloudSyncPayload();
    const serial = this.backupAnswerSerial();
    const res = await request('push', { baseRev, payload: packed.payload });
    guard();
    if (res.status === 409) {
      if (opts._retried) {
        throw new Error('云端版本冲突频繁，请稍后重试');
      }
      const pullRes = await this.cloudSyncPullAndMerge({ operation });
      const nextBase = (pullRes && typeof pullRes.rev === 'number')
        ? pullRes.rev
        : (Number(res.data && res.data.serverRev) || 0);
      return this.cloudSyncPush({ operation, baseRev: nextBase, _retried: true });
    }
    const rev = Number(res.data && res.data.rev) || (baseRev + 1);
    const updatedAt = Number(res.data && res.data.updatedAt) || Date.now();
    this.saveCloudSyncConfig({ lastRev: rev, lastSyncAt: updatedAt });
    return { ok: true, rev, updatedAt, bytes: packed.bytes, serial };
  }

  /** 一键双向云端智能同步：先探测/拉取合并远端新记录，再回推融合后的最新状态 */
  async cloudSyncTwoWay(operation = this.createCloudSyncOperation()) {
    const status = await this.cloudSyncStatus(operation);
    operation.guard();
    let pulledBanks = 0;
    let baseRev = 0;
    if (status && status.exists && Number(status.rev) > 0) {
      const pullRes = await this.cloudSyncPullAndMerge({ operation });
      pulledBanks = pullRes.appliedBanks ? pullRes.appliedBanks.length : 0;
      baseRev = Number(pullRes.rev) || 0;
    }
    const pushRes = await this.cloudSyncPush({ operation, baseRev });
    return { ok: true, rev: pushRes.rev, bytes: pushRes.bytes, serial: pushRes.serial, pulledBanks };
  }

  /** 统一响应云端同步弹窗的拉取/推送/双向同步按钮点击 */
  async handleCloudSyncAction(mode) {
    const ids = ['cloud-sync-pull-btn', 'cloud-sync-push-btn', 'cloud-sync-two-way-btn'];
    ids.forEach((id) => { const b = document.getElementById(id); if (b) b.disabled = true; });
    const labelMap = { pull: '正在从云端拉取并融合…', push: '正在上传当前学习进度…', twoway: '正在执行云端智能双向同步…' };
    this.setLanSyncStatus('cloud', labelMap[mode] || '正在同步…', '');
    let operation;
    try {
      operation = this.createCloudSyncOperation();
      if (mode === 'pull') {
        const res = await this.cloudSyncPullAndMerge({ operation });
        operation.guard();
        const msg = res.merged
          ? `拉取融合成功！已更新 ${res.appliedBanks.length} 个题库进度（云端 v${res.rev}）`
          : '云端暂无快照，可直接点击「上传进度」创建首个云端备份';
        this.setLanSyncStatus('cloud', msg, res.merged ? 'ok' : '');
        this.showToast(res.merged ? `云端同步完成：已合并 ${res.appliedBanks.length} 个题库` : '云端暂无历史记录');
      } else if (mode === 'push') {
        const res = await this.cloudSyncPush({ operation });
        operation.guard();
        const msg = `上传成功！云端版本 v${res.rev}（${(res.bytes / 1024).toFixed(1)} KB）`;
        this.setLanSyncStatus('cloud', msg, 'ok');
        if (typeof this.recordBackupCheckpoint === 'function') this.recordBackupCheckpoint('cloud', res.serial);
        this.showToast(msg);
      } else {
        const res = await this.cloudSyncTwoWay(operation);
        operation.guard();
        const msg = `☁️ 双向同步成功！云端版本 v${res.rev}（${(res.bytes / 1024).toFixed(1)} KB）`;
        this.setLanSyncStatus('cloud', msg, 'ok');
        if (typeof this.recordBackupCheckpoint === 'function') this.recordBackupCheckpoint('cloud', res.serial);
        this.showToast(msg);
      }
    } catch (e) {
      // 已切换并保存的新目标可能正在展示新口令，迟到的错误也不得覆盖它。
      if (operation && (this.loadCloudSyncConfig().targetRevision || 0) !== operation.targetRevision) return;
      this.setLanSyncStatus('cloud', '同步失败：' + (e && e.message ? e.message : '网络异常'), 'err');
    } finally {
      ids.forEach((id) => { const b = document.getElementById(id); if (b) b.disabled = false; });
    }
  }
}, {
  services: 'applyBackupBankRemap backupAnswerSerial buildBackupBankRemap buildBackupPayload flushAllPendingSaves' + ' ' +
    'flushLanSyncUserStore prepareTransfer receiveTransfer recordBackupCheckpoint setLanSyncStatus' + ' ' +
    'showToast validateBackupPayload'
});
