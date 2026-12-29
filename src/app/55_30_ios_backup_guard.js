// [分片→app.js] iOS/Safari 备份守护：环境判定、作答检查点、守护横幅｜只改分片；改完 npm run build:app
QuizFeatures.define(class IosBackupGuard {
  // -------------------- 🛡️ iOS / Safari 备份守护提醒 --------------------

  /** 判定当前是否运行在易发生离线清理的 iOS / iPadOS 网页或主屏 PWA 环境。 */
  isIosWebEnvironment() {
    if (typeof this._forceIosEnvForTest === 'boolean') return this._forceIosEnvForTest;
    if (typeof window !== 'undefined' && window.__SecurityEngine) return false;
    if (typeof navigator === 'undefined') return false;
    const ua = String(navigator.userAgent || '');
    if (/iPhone|iPad|iPod/i.test(ua)) return true;
    if (/Macintosh/i.test(ua) && Number(navigator.maxTouchPoints) > 1) return true;
    return false;
  }

  loadBackupGuardState() {
    const def = {
      lastBackupAt: 0,
      lastBackupType: '',
      answersSinceBackup: 0,
      lastRemindDismissAt: 0,
      firstSeenAt: Date.now()
    };
    try {
      const raw = safeStorage.get('quiz_backup_guard_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return Object.assign({}, def, parsed);
        }
      }
    } catch (_) {}
    safeStorage.set('quiz_backup_guard_v1', JSON.stringify(def));
    return def;
  }

  saveBackupGuardState(patch) {
    const cur = this.loadBackupGuardState();
    const next = Object.assign({}, cur, patch || {});
    safeStorage.set('quiz_backup_guard_v1', JSON.stringify(next));
    return next;
  }

  // 序号不随检查点清零。重叠备份完成时只扣除各自快照已包含的作答。
  backupAnswerSerial() {
    return Number(this.loadBackupGuardState().answerSerial) || 0;
  }

  recordBackupCheckpoint(type = 'qsbak', serial = this.backupAnswerSerial()) {
    const cur = this.loadBackupGuardState();
    const newer = Math.max(0, (Number(cur.answerSerial) || 0) - serial);
    const next = this.saveBackupGuardState({
      lastBackupAt: Date.now(),
      lastBackupType: String(type || 'qsbak'),
      answersSinceBackup: Math.min(Number(cur.answersSinceBackup) || 0, newer),
      lastBanks:(this.banks||[]).map(b=>b.name).join('、'),
      lastRemindDismissAt: 0
    });
    if (typeof this.renderIosBackupGuardBanner === 'function') {
      try { this.renderIosBackupGuardBanner(); } catch (_) {}
    }
    this.emit('backup:checkpoint', next);
    return next;
  }

  /** 每次做题落盘后递增未备份计数，必要时唤醒 iOS 数据守护提示。 */
  noteAnswerForBackupGuard() {
    if (this._webdavApplyingRemote) return;
    const cur = this.loadBackupGuardState();
    const nextCount = (Number(cur.answersSinceBackup) || 0) + 1;
    this.saveBackupGuardState({
      answerSerial: (Number(cur.answerSerial) || 0) + 1,
      answersSinceBackup: nextCount,
      pointAnswers: (cur.pointAnswers || 0) + 1
    });
    if (this.isIosWebEnvironment() && (nextCount === 30 || nextCount === 80 || nextCount % 25 === 0)) {
      this.renderIosBackupGuardBanner();
    }
  }

  /** 评估当前设备的备份守护健康等级。 */
  evaluateBackupGuardStatus(nowMs = Date.now()) {
    const isIos = this.isIosWebEnvironment();
    const state = this.loadBackupGuardState();
    const cfg = this.loadWebdavConfig();
    const webdavHealthy = Boolean(
      cfg.enabled
      && cfg.autoSync !== false
      && cfg.lastSyncAt > 0
      && (nowMs - Number(cfg.lastSyncAt)) < 24 * 3600 * 1000
    );
    const baseAt = Number(state.lastBackupAt) || Number(state.firstSeenAt) || nowMs;
    const daysSinceBackup = Math.max(0, Math.floor((nowMs - baseAt) / (24 * 3600 * 1000)));
    const answersSinceBackup = Math.max(0, Number(state.answersSinceBackup) || 0);

    let level = 'safe';
    if (!webdavHealthy) {
      if (daysSinceBackup >= 5 || answersSinceBackup >= 80) {
        level = 'danger';
      } else if (daysSinceBackup >= 3 || answersSinceBackup >= 30) {
        level = 'warn';
      }
    }

    const dismissedRecently = Number(state.lastRemindDismissAt) > 0
      && (nowMs - Number(state.lastRemindDismissAt)) < 24 * 3600 * 1000;
    const shouldShowBanner = Boolean(
      isIos
      && !webdavHealthy
      && level !== 'safe'
      && (!dismissedRecently || level === 'danger')
    );

    const hasBackedUp = Number(state.lastBackupAt) > 0;
    const title = level === 'danger'
      ? '⚠️ iOS 数据防丢高危预警'
      : (level === 'warn' ? '🛡️ iOS 备份守护提醒' : '✅ 多端备份守护正常');
    const desc = webdavHealthy
      ? 'WebDAV 自动同步运行正常，近期记录已上云'
      : (hasBackedUp
        ? `已 ${daysSinceBackup} 天未备份，新增 ${answersSinceBackup} 题待归档（Safari 长期未访问可能回收缓存）`
        : `尚未创建过云端同步或本地备份，已累计作答 ${answersSinceBackup} 题`);

    return {
      isIos,
      level,
      daysSinceBackup,
      answersSinceBackup,
      webdavHealthy,
      shouldShowBanner,
      title,
      desc
    };
  }

  /** 渲染或隐藏页面顶部的 iOS 备份守护横幅。 */
  renderIosBackupGuardBanner() {
    const banner = typeof document !== 'undefined' ? document.getElementById('ios-backup-guard-banner') : null;
    if (!banner) return;
    const st = this.evaluateBackupGuardStatus();
    if (!st.shouldShowBanner) {
      banner.style.display = 'none';
      banner.classList.remove('is-warn', 'is-danger');
      return;
    }
    const titleEl = document.getElementById('ios-guard-title');
    const descEl = document.getElementById('ios-guard-desc');
    if (titleEl) titleEl.textContent = st.title;
    if (descEl) descEl.textContent = st.desc;
    banner.classList.toggle('is-danger', st.level === 'danger');
    banner.classList.toggle('is-warn', st.level === 'warn');
    banner.style.display = '';
  }

  /** 用户点击「24 小时内不再提醒」时记录静默期并收起横幅。 */
  dismissIosBackupGuard(hours = 24) {
    const msOffset = Math.max(0, (24 - Number(hours || 24)) * 3600 * 1000);
    this.saveBackupGuardState({ lastRemindDismissAt: Date.now() - msOffset });
    const banner = typeof document !== 'undefined' ? document.getElementById('ios-backup-guard-banner') : null;
    if (banner) banner.style.display = 'none';
  }
}, {
  inputs: '_forceIosEnvForTest _webdavApplyingRemote banks',
  services: 'emit loadWebdavConfig'
});
