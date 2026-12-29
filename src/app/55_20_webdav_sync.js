// [分片→app.js] WebDAV 按题库分片增量双向同步、手动与静默自动同步｜只改分片；改完 npm run build:app
QuizFeatures.define(class WebdavSync {
  /**
   * 执行 WebDAV 按题库分片增量双向同步：
   * 1) 拉取远端 manifest.json（无本地脏改动时带 If-None-Match 享 304 秒级短路）
   * 2) 仅下载哈希变更的分片，验证哈希后合并
   * 3) 先写入按内容命名的分片，再有条件地提交清单（412 时重拉并重试一次）
   */
  async webdavSyncIncremental(opts = {}) {
    const revision = this._webdavConfigRevision || 0;
    const targetKey = cfg => JSON.stringify([cfg.serverUrl, cfg.username, cfg.remoteDir, cfg.passwordEnc, cfg.enabled]);
    const target = targetKey(this.loadWebdavConfig());
    const assertCurrent = () => {
      if ((this._webdavConfigRevision || 0) !== revision || targetKey(this.loadWebdavConfig()) !== target) {
        const error = new Error('WebDAV 配置已变更，请使用当前配置同步');
        error.code = 'webdav_config_changed';
        throw error;
      }
    };
    if (this._webdavSyncInFlight) {
      const active = this._webdavSyncInFlight;
      if (active.revision === revision && active.target === target) return active.promise;
      await active.promise.catch(() => {});
      assertCurrent();
      return this.webdavSyncIncremental(opts);
    }
    const request = async (...args) => {
      assertCurrent();
      try {
        return await this._webdavRequest(...args);
      } finally {
        assertCurrent();
      }
    };
    // Reuse only acknowledged immutable shard uploads for the same configuration.
    if (this._davUploadRevision!==revision || this._davUploadTarget!==target) {
      this._davUploadRevision=revision;
      this._davUploadTarget=target;
      this._davStaged=new Set();
    }
    const putPart=async (url,args)=>{
      if (this._davStaged.has(url)) return {ok:true};
      const response=await request('PUT',url,args);
      if (response.ok) this._davStaged.add(url);
      return response;
    };
    // 构建分片会冲刷待写记录，必须在构建后读取序号。412 重试重新采样。
    const snapshot = () => ({
      shards: this.buildWebdavShards(),
      revision: this._webdavDirtyRevision || 0,
      serial: this.backupAnswerSerial()
    });
    const acknowledge = snap => {
      const changed = (this._webdavDirtyRevision || 0) !== snap.revision ||
        this.backupAnswerSerial() !== snap.serial;
      this._webdavFailStreak = 0;
      this._webdavBackoffUntil = 0;
      this._webdavHasAnyDirty = changed;
      if (!changed) {
        this._webdavDirtyBanks?.clear();
        clearTimeout(this._webdavDebounceTimer);
        this._webdavDebounceTimer = null;
        this._webdavDirtySince = 0;
      } else if (!this._webdavDebounceTimer) {
        // 上传较慢时防抖回调可能已经复用本次请求，需要另排一次补传。
        this._scheduleWebdavDirtySync();
      }
      this.recordBackupCheckpoint('webdav', snap.serial);
    };
    const run = async (retried = false) => {
      await this.prepareTransfer();
      assertCurrent();
      const cfg = this.loadWebdavConfig();
      const serverUrl = String(cfg.serverUrl || '').trim().replace(/\/+$/, '');
      const username = String(cfg.username || '').trim();
      const password = this.getWebdavPlainPassword(cfg);
      const remoteDir = String(cfg.remoteDir || 'QuizShellSync').trim().replace(/^\/+|\/+$/g, '') || 'QuizShellSync';

      if (!serverUrl || !username || !password) {
        throw new Error('请先完善 WebDAV 服务器地址、账号与应用密码');
      }

      const dirUrl = await this._ensureWebdavRemoteDir(serverUrl, remoteDir, username, password, request);
      assertCurrent();
      const manifestUrl = dirUrl + '/manifest.json';
      const before = snapshot();
      const localBefore = before.shards;
      const prevHashes = cfg.lastPushedHashes || {};
      const localChangedSinceLastPush = (
        !prevHashes.__meta
        || localBefore.metaHash !== prevHashes.__meta
        || Object.keys(localBefore.bankShards).some(bk => localBefore.bankShards[bk].hash !== prevHashes[bk])
      );
      const hasLocalDirty = Boolean(
        this._webdavHasAnyDirty
        || (this._webdavDirtyBanks && this._webdavDirtyBanks.size > 0)
        || localChangedSinceLastPush
      );
      const reqHeaders = {};
      if (!opts.force && !retried && !hasLocalDirty && cfg.lastManifestEtag) {
        reqHeaders['If-None-Match'] = cfg.lastManifestEtag;
      }

      const manRes = await request('GET', manifestUrl, {
        username,
        password,
        headers: reqHeaders,
        timeoutMs: 20000
      });
      assertCurrent();

      if (manRes.status === 304) {
        if (!reqHeaders['If-None-Match']) throw Error('WebDAV 返回了意外的 304，请重新同步');
        const now = Date.now();
        this.saveWebdavConfig({
          lastSyncAt: now,
          lastSyncSummary: '云端无变更（304 跳过）',
          lastError: ''
        }, true);
        acknowledge(before);
        return { ok: true, skipped: true, rev: cfg.lastRemoteRev || 0, downloadedShards: 0, uploadedShards: 0 };
      }
      if (manRes.status === 401) {
        throw new Error('WebDAV 鉴权失败（401）：账号或应用密码不正确');
      }

      let remoteManifest = null;
      const remoteEtag = (manRes.headers && (manRes.headers.etag || manRes.headers.ETag)) || '';
      if (manRes.status === 200) {
        try {
          remoteManifest = JSON.parse(manRes.text || '{}');
        } catch (_) {
          throw new Error('远端 manifest.json 格式损坏，无法解析');
        }
        if (!remoteManifest || remoteManifest.format !== 'quizshell-webdav-v1' ||
            !remoteManifest.banks || typeof remoteManifest.banks !== 'object' || Array.isArray(remoteManifest.banks)) {
          throw new Error('远端 manifest.json 不是有效的刷题壳同步清单');
        }
      } else if (manRes.status !== 404) {
        throw new Error(`读取远端清单失败（HTTP ${manRes.status}）`);
      }

      let downloadedShards = 0;
      let mergedBanksCount = 0;

      const remoteMetaHash = remoteManifest ? String(remoteManifest.metaHash || '') : '';
      const remoteBanksMap = remoteManifest ? remoteManifest.banks : {};
      const remoteMetaFile = remoteManifest?.metaFile || 'meta.json';
      if (remoteManifest) {
        const needPullMeta = Boolean(remoteMetaHash && remoteMetaHash !== localBefore.metaHash && remoteMetaHash !== prevHashes.__meta);
        const bankKeysToPull = [];
        Object.keys(remoteBanksMap).forEach(bk => {
          const info = remoteBanksMap[bk];
          if (!info || typeof info.file !== 'string' || typeof info.hash !== 'string' || !info.hash) {
            throw new Error('远端清单包含无效的题库分片');
          }
          const localShard = localBefore.bankShards[bk];
          const localHash = localShard ? localShard.hash : '';
          if (info.hash !== localHash && info.hash !== prevHashes[bk]) {
            bankKeysToPull.push({ key: bk, file: info.file, hash: info.hash });
          }
        });

        if (needPullMeta || bankKeysToPull.length > 0) {
          const pullPayload = {
            app: (globalThis.__BRAND_CONFIG__?.appFullTitle || '刷题壳'),
            version: 2,
            exportedAt: Date.now(),
            banks: Object.create(null)
          };

          const readOptions = { username, password, timeoutMs: 20000 };
          if (needPullMeta) {
            const metaObj = await this._readWebdavShard(dirUrl, remoteMetaFile, remoteMetaHash, readOptions, request);
            if (Array.isArray(metaObj.lessonArchive)) pullPayload.lessonArchive=metaObj.lessonArchive;
            if (Array.isArray(metaObj.vocab)) pullPayload.vocab = metaObj.vocab;
            if (metaObj.vocabByBank && typeof metaObj.vocabByBank === 'object') pullPayload.vocabByBank = metaObj.vocabByBank;
            if (metaObj.bankRefs) pullPayload.bankRefs=metaObj.bankRefs;
            else if (pullPayload.vocabByBank) {
              // Old meta-only changes carry no identity. Read the matching shard
              // before associating vocabulary with a versioned local bank.
              for (const id of Object.keys(pullPayload.vocabByBank)) {
                const info=remoteBanksMap[id];
                if (info && !bankKeysToPull.some(item=>item.key===id) && this.banks.some(b=>String(b.id)===id && b.stableBankId)) {
                  bankKeysToPull.push({key:id,file:info.file,hash:info.hash});
                }
              }
            }
            if (metaObj.examConfig) pullPayload.examConfig = metaObj.examConfig;
            if (metaObj.examPlanConfig) pullPayload.examPlanConfig = metaObj.examPlanConfig;
            if (metaObj.dailyStats) pullPayload.dailyStats = metaObj.dailyStats;
            if (metaObj.settings) pullPayload.settings = metaObj.settings;
            downloadedShards++;
          }

          for (const item of bankKeysToPull) {
            pullPayload.banks[item.key] = await this._readWebdavShard(dirUrl, item.file, item.hash, readOptions, request);
            downloadedShards++;
          }

          if (downloadedShards > 0) {
            assertCurrent();
            const remapInfo = this.buildBackupBankRemap(pullPayload);
            if (!window.ShellUserStore?.stageChanges && Object.keys(remapInfo.remap).length) {
              this.applyBackupBankRemap(pullPayload, remapInfo.remap);
            }
            const valErr = this.validateBackupPayload(pullPayload, { allowEmptyBanks: needPullMeta });
            if (valErr && !window.ShellUserStore?.stageChanges) throw new Error('远端增量分片校验失败：' + valErr);
            // 仅同步执行的旧存储回退需要抑制回写。异步事务使用独立副本，
            // 等待期间的本机作答仍要记账。
            this._webdavApplyingRemote = true;
            let merging;
            try {
              merging = this.receiveTransfer(pullPayload,{silent:true,channel:'webdav',guard:assertCurrent});
            } finally {
              this._webdavApplyingRemote = false;
            }
            const mergeRes = await merging;
            if (mergeRes.summary?.waiting.length) throw Error('存在待匹配分片，已暂停回写');
            if (mergeRes.storageFailed) throw new Error('本地存储空间不足，部分记录未保存');
            mergedBanksCount = Array.isArray(mergeRes.appliedBanks) ? mergeRes.appliedBanks.length : 0;
            await this.flushLanSyncUserStore();
          }
        }
      }

      assertCurrent();
      const after = snapshot();
      const localAfter = after.shards;
      const nextRemoteBanks = Object.assign(Object.create(null), remoteBanksMap);
      // 仅本机使用的偏好可能与云端不同。已同步过且未变动的本机偏好无需来回覆盖。
      const uploadMeta = !remoteMetaHash ||
        (localAfter.metaHash !== remoteMetaHash && localAfter.metaHash !== prevHashes.__meta);
      const pendingBanks = Object.values(localAfter.bankShards).filter(shard =>
        remoteBanksMap[shard.key]?.hash !== shard.hash);
      if (remoteManifest && (uploadMeta || pendingBanks.length) && (!remoteEtag || /^W\//i.test(remoteEtag))) {
        throw new Error('WebDAV 未提供可用于安全更新的 ETag，请检查服务器或跨域响应头设置');
      }
      let uploadedShards = 0;

      const nextMetaFile = uploadMeta ? `meta_${localAfter.metaHash}.json` : remoteMetaFile;
      if (uploadMeta) {
        const putMeta = await putPart(dirUrl + '/' + nextMetaFile, {
          username,
          password,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: localAfter.metaJson,
          timeoutMs: 25000
        });
        if (!putMeta.ok) {
          throw new Error(`上传元数据分片失败（HTTP ${putMeta.status}）`);
        }
        uploadedShards++;
      }

      for (const shard of pendingBanks) {
        const putBank = await putPart(dirUrl + '/' + encodeURIComponent(shard.file), {
          username,
          password,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: shard.json,
          timeoutMs: 30000
        });
        if (!putBank.ok) {
          throw new Error(`上传题库分片 ${shard.name} 失败（HTTP ${putBank.status}）`);
        }
        uploadedShards++;
        nextRemoteBanks[shard.key] = {
          file: shard.file,
          hash: shard.hash,
          name: shard.name,
          updatedAt: Date.now()
        };
      }

      let nextRev = remoteManifest ? (Number(remoteManifest.rev) || 0) : 0;
      let finalEtag = remoteEtag;
      if (!remoteManifest || uploadedShards > 0) {
        nextRev += 1;
        const nextManifest = {
          format: 'quizshell-webdav-v1',
          rev: nextRev,
          updatedAt: Date.now(),
          device: (typeof this.getLanDeviceName === 'function') ? await this.getLanDeviceName().catch(() => 'QuizShell') : 'QuizShell',
          metaHash: uploadMeta ? localAfter.metaHash : remoteMetaHash,
          metaFile: nextMetaFile,
          banks: nextRemoteBanks
        };
        const manPutHeaders = { 'Content-Type': 'application/json; charset=utf-8' };
        if (remoteManifest) {
          manPutHeaders['If-Match'] = remoteEtag;
        } else {
          manPutHeaders['If-None-Match'] = '*';
        }
        const putMan = await request('PUT', manifestUrl, {
          username,
          password,
          headers: manPutHeaders,
          body: JSON.stringify(nextManifest),
          timeoutMs: 20000
        });
        assertCurrent();
        if (putMan.status === 412 && !retried) {
          return run(true);
        }
        if (!putMan.ok) {
          throw new Error(`更新云端清单失败（HTTP ${putMan.status}）`);
        }
        finalEtag = (putMan.headers && (putMan.headers.etag || putMan.headers.ETag)) || '';
      }

      this._davStaged.clear();
      const pushedHashes = { __meta: localAfter.metaHash };
      Object.keys(localAfter.bankShards).forEach(bk => {
        pushedHashes[bk] = localAfter.bankShards[bk].hash;
      });
      const summaryParts = [];
      if (downloadedShards > 0) summaryParts.push(`拉取 ${downloadedShards} 片`);
      if (uploadedShards > 0) summaryParts.push(`推送 ${uploadedShards} 片`);
      const summaryText = (summaryParts.length ? summaryParts.join(' · ') : '双端一致（0 变更）')+
        (downloadedShards && this._lastTransfer?' · '+this.transferSummary(this._lastTransfer):'');

      this.saveWebdavConfig({
        lastSyncAt: Date.now(),
        lastSyncSummary: summaryText,
        lastManifestEtag: finalEtag || '',
        lastRemoteRev: nextRev,
        lastPushedHashes: pushedHashes,
        lastError: ''
      }, true);
      acknowledge(after);
      const result = {
        ok: true,
        skipped: false,
        rev: nextRev,
        downloadedShards,
        uploadedShards,
        mergedBanksCount,
        summaryText
      };
      this.emit('sync:webdav-updated', result);
      return result;
    };

    const active = { revision, target };
    active.promise = run().catch(error => {
      assertCurrent();
      throw error;
    }).finally(() => {
      if (this._webdavSyncInFlight === active) {
        this._webdavSyncInFlight = null;
      }
    });
    this._webdavSyncInFlight = active;
    return active.promise;
  }

  /** 手动点击 WebDAV「立即增量同步」按钮入口。 */
  async handleWebdavManualSync() {
    const ids = ['webdav-test-btn', 'webdav-save-btn', 'webdav-sync-now-btn'];
    ids.forEach(id => { const b = document.getElementById(id); if (b) b.disabled = true; });
    this.setLanSyncStatus('webdav', '正在执行跨网分片比对与无损增量同步…', '');
    try {
      this.saveWebdavFormConfig({ enabled: true });
      const res = await this.webdavSyncIncremental({ force: true });
      const msg = res.skipped
        ? `✅ 云端已是最新（v${res.rev}，304 零流量跳过）`
        : `✅ 增量同步完成（v${res.rev} · ${res.summaryText}）`;
      this.setLanSyncStatus('webdav', msg, 'ok');
      if (typeof this.showToast === 'function') this.showToast(msg, 3000);
      this.initWebdavAutoSync();
    } catch (err) {
      if (err && err.code === 'webdav_config_changed') return;
      const msg = '同步失败：' + (err && err.message ? err.message : '网络异常');
      this.setLanSyncStatus('webdav', msg, 'err');
      this.saveWebdavConfig({ lastError: err && err.message ? err.message : '网络异常' });
    } finally {
      ids.forEach(id => { const b = document.getElementById(id); if (b) b.disabled = false; });
    }
  }

  /** 标记某题库存在未同步本地改动，在启用 WebDAV 自动同步时调度 25s 防抖（90s 封顶）静默推拉。 */
  markSyncDirty(bankId, _reason) {
    if (this._webdavApplyingRemote) return;
    if (!this._webdavDirtyBanks) this._webdavDirtyBanks = new Set();
    if (bankId) this._webdavDirtyBanks.add(String(bankId));
    this._webdavHasAnyDirty = true;
    this._webdavDirtyRevision = (this._webdavDirtyRevision || 0) + 1;
    this._scheduleWebdavDirtySync();
  }

  _scheduleWebdavDirtySync() {
    const cfg = this.loadWebdavConfig();
    if (!cfg.enabled || cfg.autoSync === false || !cfg.serverUrl || !cfg.username || !cfg.passwordEnc) {
      return;
    }
    const now = Date.now();
    if (this._webdavBackoffUntil && now < this._webdavBackoffUntil) {
      return;
    }
    if (!this._webdavDirtySince) this._webdavDirtySince = now;
    if (this._webdavDebounceTimer) {
      clearTimeout(this._webdavDebounceTimer);
      this._webdavDebounceTimer = null;
    }
    const elapsed = now - this._webdavDirtySince;
    const delay = elapsed >= 90000 ? 300 : Math.min(25000, Math.max(500, 90000 - elapsed));
    this._webdavDebounceTimer = setTimeout(() => {
      this._webdavDebounceTimer = null;
      this._webdavDirtySince = 0;
      this._runSilentWebdavAutoSync('dirty');
    }, delay);
  }

  async _runSilentWebdavAutoSync(reason) {
    const cfg = this.loadWebdavConfig();
    if (!cfg.enabled || cfg.autoSync === false || !cfg.serverUrl || !cfg.username || !cfg.passwordEnc) return;
    if (this.examSession && this.examSession.view === 'running' && this.examSession.status === 'running') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const now = Date.now();
    if (this._webdavBackoffUntil && now < this._webdavBackoffUntil && reason !== 'online') return;
    try {
      await this.webdavSyncIncremental({ silent: true, reason });
    } catch (err) {
      if (err && err.code === 'webdav_config_changed') return;
      const streak = (this._webdavFailStreak = (this._webdavFailStreak || 0) + 1);
      const backoffSec = streak === 1 ? 60 : (streak === 2 ? 180 : 600);
      this._webdavBackoffUntil = Date.now() + backoffSec * 1000;
      this.saveWebdavConfig({ lastError: (err && err.message) ? String(err.message).slice(0, 120) : '网络异常' });
    }
  }

  /** 启动无感后台增量同步调度（启动延时拉取、切前后台触发、断网重连触发、定时轮询）。 */
  initWebdavAutoSync() {
    const cfg = this.loadWebdavConfig();
    if (this._webdavStartupTimer) {
      clearTimeout(this._webdavStartupTimer);
      this._webdavStartupTimer = null;
    }
    if (this._webdavIntervalTimer) {
      clearInterval(this._webdavIntervalTimer);
      this._webdavIntervalTimer = null;
    }
    if (!cfg.enabled || cfg.autoSync === false || !cfg.serverUrl || !cfg.username || !cfg.passwordEnc) {
      return;
    }

    if (!this._webdavListenersBound && typeof window !== 'undefined' && typeof document !== 'undefined') {
      this._webdavListenersBound = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          if (this._webdavHasAnyDirty) {
            this._runSilentWebdavAutoSync('hide');
          }
        } else if (document.visibilityState === 'visible') {
          const cur = this.loadWebdavConfig();
          if (Date.now() - (Number(cur.lastSyncAt) || 0) >= 30000) {
            this._runSilentWebdavAutoSync('resume');
          }
        }
      });
      window.addEventListener('online', () => {
        this._webdavBackoffUntil = 0;
        this._runSilentWebdavAutoSync('online');
      });
    }

    this._webdavStartupTimer = setTimeout(() => {
      this._webdavStartupTimer = null;
      this._runSilentWebdavAutoSync('startup');
    }, 2500);

    const intervalMs = Math.max(60000, (Number(cfg.syncIntervalMin) || 5) * 60 * 1000);
    this._webdavIntervalTimer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        this._runSilentWebdavAutoSync('interval');
      }
    }, intervalMs);
  }
}, {
  published: '_webdavBackoffUntil _webdavFailStreak _webdavApplyingRemote',
  inputs: '_lastTransfer _webdavConfigRevision banks examSession',
  state: '_davStaged _davUploadRevision _davUploadTarget _webdavApplyingRemote _webdavBackoffUntil' + ' ' +
    '_webdavDebounceTimer _webdavDirtyBanks _webdavDirtyRevision _webdavDirtySince _webdavFailStreak' + ' ' +
    '_webdavHasAnyDirty _webdavIntervalTimer _webdavListenersBound _webdavStartupTimer' + ' ' +
    '_webdavSyncInFlight',
  services: '_ensureWebdavRemoteDir _readWebdavShard _webdavRequest applyBackupBankRemap backupAnswerSerial' + ' ' +
    'buildBackupBankRemap buildWebdavShards emit flushLanSyncUserStore getLanDeviceName' + ' ' +
    'getWebdavPlainPassword loadWebdavConfig prepareTransfer receiveTransfer recordBackupCheckpoint' + ' ' +
    'saveWebdavConfig saveWebdavFormConfig setLanSyncStatus showToast transferSummary' + ' ' +
    'validateBackupPayload'
});
