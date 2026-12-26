// [分片→app.js] 事件绑定：备份导出导入、局域网/云端/WebDAV 同步界面｜只改分片；改完 npm run build:app
  bindBackupSyncEvents() {
    // 💾 学习记录备份与恢复
    const recoveryButton = document.getElementById('settings-act-recovery');
    if (recoveryButton) {
      recoveryButton.addEventListener('click', () => {
        this.closeSettingsDrawer();
        this.openRecoveryHub().catch(error => this.showToast('恢复中心暂不可用 · ' + error.message));
      });
    }
    if (this.dom.backupExportClose) {
      this.dom.backupExportClose.addEventListener('click', () => this.closeBackupExport());
    }
    if (this.dom.backupExportModal) {
      this.dom.backupExportModal.addEventListener('click', (e) => {
        if (e.target === this.dom.backupExportModal) this.closeBackupExport();
      });
    }
    if (this.dom.backupExportCopy) {
      this.dom.backupExportCopy.addEventListener('click', () => this.copyBackupJson());
    }
    if (this.dom.backupExportQsbak) {
      this.dom.backupExportQsbak.addEventListener('click', () => this.downloadBackupQsbak());
    }
    if (this.dom.backupExportDownload) {
      this.dom.backupExportDownload.addEventListener('click', () => this.downloadBackupJson());
    }
    if (this.dom.backupImportClose) {
      this.dom.backupImportClose.addEventListener('click', () => this.closeBackupImport());
    }
    if (this.dom.backupImportModal) {
      this.dom.backupImportModal.addEventListener('click', (e) => {
        if (e.target === this.dom.backupImportModal) this.closeBackupImport();
      });
    }
    if (this.dom.backupImportConfirm) {
      this.dom.backupImportConfirm.addEventListener('click', () => this.confirmImportBackup());
    }
    if (this.dom.backupImportText) {
      this.dom.backupImportText.addEventListener('input', () => this.updateBackupImportButton());
    }
    if (this.dom.backupSelectFileBtn && this.dom.backupFileInput) {
      this.dom.backupSelectFileBtn.addEventListener('click', () => this.dom.backupFileInput.click());
      this.dom.backupFileInput.addEventListener('change', () => this.handleBackupFileSelect());
    }
    if (this.dom.backupImportSelectAll) {
      this.dom.backupImportSelectAll.addEventListener('click', () => this.selectAllBackupImport());
    }
    if (this.dom.backupImportCopy) {
      this.dom.backupImportCopy.addEventListener('click', () => this.copyBackupImport());
    }
    if (this.dom.backupImportPaste) {
      this.dom.backupImportPaste.addEventListener('click', () => this.pasteBackupImport());
    }
    if (this.dom.backupImportClear) {
      this.dom.backupImportClear.addEventListener('click', () => this.clearBackupImport());
    }
    const backupModeMergeBtn = document.getElementById('backup-mode-merge');
    const backupModeOverwriteBtn = document.getElementById('backup-mode-overwrite');
    if (backupModeMergeBtn) {
      backupModeMergeBtn.addEventListener('click', () => this.setBackupImportMode('merge'));
    }
    if (backupModeOverwriteBtn) {
      backupModeOverwriteBtn.addEventListener('click', () => this.setBackupImportMode('overwrite'));
    }

    // 📶 热点 / 局域网双机同步弹窗绑定
    const settingsLanSyncBtn = document.getElementById('settings-act-lan-sync');
    if (settingsLanSyncBtn) {
      settingsLanSyncBtn.addEventListener('click', () => {
        this.closeSettingsDrawer();
        this.openLanSyncModal();
      });
    }
    const lanSyncModal = document.getElementById('lan-sync-modal');
    if (lanSyncModal) {
      lanSyncModal.addEventListener('click', (e) => {
        if (e.target === lanSyncModal) this.closeLanSyncModal();
      });
    }
    const lanSyncTopClose = document.getElementById('lan-sync-top-close');
    if (lanSyncTopClose) lanSyncTopClose.addEventListener('click', () => this.closeLanSyncModal());
    const lanSyncQuickBtn = document.getElementById('lan-sync-quick-btn');
    if (lanSyncQuickBtn) lanSyncQuickBtn.addEventListener('click', () => this.toggleLanQuickSync());
    const lanQuickConfirmAllow = document.getElementById('lan-quick-confirm-allow');
    const lanQuickConfirmDeny = document.getElementById('lan-quick-confirm-deny');
    if (lanQuickConfirmAllow) lanQuickConfirmAllow.addEventListener('click', () => this.respondLanQuickConfirm(true));
    if (lanQuickConfirmDeny) lanQuickConfirmDeny.addEventListener('click', () => this.respondLanQuickConfirm(false));

    const lanSyncTabHost = document.getElementById('lan-sync-tab-host');
    const lanSyncTabJoin = document.getElementById('lan-sync-tab-join');
    const lanSyncTabCloud = document.getElementById('lan-sync-tab-cloud');
    const lanSyncTabWebdav = document.getElementById('lan-sync-tab-webdav');
    const syncCardLan = document.getElementById('sync-card-lan');
    const syncCardWebdav = document.getElementById('sync-card-webdav');
    const syncCardFile = document.getElementById('sync-card-file');
    const setSyncCardActive = (activeEl) => {
      [syncCardLan, syncCardWebdav, syncCardFile].forEach((c) => c && c.classList.toggle('is-active', c === activeEl));
    };
    if (syncCardLan) {
      syncCardLan.addEventListener('click', () => {
        setSyncCardActive(syncCardLan);
        const hero = document.querySelector('#lan-sync-modal .lan-quick-hero');
        if (hero && typeof hero.scrollIntoView === 'function') hero.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
    if (syncCardWebdav) {
      syncCardWebdav.addEventListener('click', () => {
        setSyncCardActive(syncCardWebdav);
        const adv = document.getElementById('lan-sync-advanced-details');
        if (adv) adv.open = true;
        this.switchLanSyncTab('webdav');
        const pane = document.getElementById('lan-sync-webdav-pane');
        if (pane && typeof pane.scrollIntoView === 'function') pane.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
    if (syncCardFile) {
      syncCardFile.addEventListener('click', () => {
        this.closeLanSyncModal();
        if (typeof this.openBackupExportModal === 'function') this.openBackupExportModal();
      });
    }
    if (lanSyncTabHost) lanSyncTabHost.addEventListener('click', () => this.switchLanSyncTab('host'));
    if (lanSyncTabJoin) lanSyncTabJoin.addEventListener('click', () => this.switchLanSyncTab('join'));
    if (lanSyncTabCloud) lanSyncTabCloud.addEventListener('click', () => this.switchLanSyncTab('cloud'));
    if (lanSyncTabWebdav) lanSyncTabWebdav.addEventListener('click', () => {
      setSyncCardActive(syncCardWebdav);
      this.switchLanSyncTab('webdav');
    });
    const lanSyncHostClose = document.getElementById('lan-sync-host-close');
    const lanSyncJoinClose = document.getElementById('lan-sync-join-close');
    const cloudSyncCloseBtn = document.getElementById('cloud-sync-close-btn');
    const webdavCloseBtn = document.getElementById('webdav-close-btn');
    if (lanSyncHostClose) lanSyncHostClose.addEventListener('click', () => this.closeLanSyncModal());
    if (lanSyncJoinClose) lanSyncJoinClose.addEventListener('click', () => this.closeLanSyncModal());
    if (cloudSyncCloseBtn) cloudSyncCloseBtn.addEventListener('click', () => this.closeLanSyncModal());
    if (webdavCloseBtn) webdavCloseBtn.addEventListener('click', () => this.closeLanSyncModal());
    const webdavPresetSel = document.getElementById('webdav-preset-select');
    const webdavPassToggle = document.getElementById('webdav-pass-toggle');
    const webdavTestBtn = document.getElementById('webdav-test-btn');
    const webdavSaveBtn = document.getElementById('webdav-save-btn');
    const webdavSyncNowBtn = document.getElementById('webdav-sync-now-btn');
    const webdavAutoToggle = document.getElementById('webdav-autosync-toggle');
    if (webdavPresetSel) webdavPresetSel.addEventListener('change', () => this.applyWebdavPreset && this.applyWebdavPreset(webdavPresetSel.value));
    if (webdavPassToggle) {
      webdavPassToggle.addEventListener('click', () => {
        const inp = document.getElementById('webdav-password');
        if (!inp) return;
        const nextType = inp.type === 'password' ? 'text' : 'password';
        inp.type = nextType;
        webdavPassToggle.textContent = nextType === 'text' ? '隐藏' : '显示';
      });
    }
    document.querySelectorAll('[data-webdav-preset]').forEach(b=>b.addEventListener('click',()=>{
      const select=document.getElementById('webdav-preset-select');
      if(select)select.value=b.dataset.webdavPreset;
      this.applyWebdavPreset(b.dataset.webdavPreset);
    }));
    if (webdavTestBtn) webdavTestBtn.addEventListener('click', () => this.testWebdavConnection && this.testWebdavConnection());
    if (webdavSaveBtn) {
      webdavSaveBtn.addEventListener('click', () => {
        try {
          this.saveWebdavFormConfig({ enabled: true });
          this.setLanSyncStatus('webdav', '✅ WebDAV 配置已保存，数据变更将在后台静默增量同步', 'ok');
          if (typeof this.initWebdavAutoSync === 'function') this.initWebdavAutoSync();
          if (typeof this.renderIosBackupGuardBanner === 'function') this.renderIosBackupGuardBanner();
          if (typeof this.showToast === 'function') this.showToast('WebDAV 配置已保存');
        } catch (err) {
          this.setLanSyncStatus('webdav', err && err.message ? err.message : '配置无效', 'err');
        }
      });
    }
    if (webdavSyncNowBtn) webdavSyncNowBtn.addEventListener('click', () => this.handleWebdavManualSync && this.handleWebdavManualSync());
    if (webdavAutoToggle) {
      webdavAutoToggle.addEventListener('change', () => {
        if (typeof this.saveWebdavConfig === 'function') {
          this.saveWebdavConfig({ autoSync: Boolean(webdavAutoToggle.checked) });
        }
        if (typeof this.initWebdavAutoSync === 'function') this.initWebdavAutoSync();
      });
    }
    const iosGuardQsbakBtn = document.getElementById('ios-guard-qsbak-btn');
    const iosGuardWebdavBtn = document.getElementById('ios-guard-webdav-btn');
    const iosGuardDismissBtn = document.getElementById('ios-guard-dismiss-btn');
    if (iosGuardQsbakBtn) iosGuardQsbakBtn.addEventListener('click', () => this.downloadBackupQsbak());
    if (iosGuardWebdavBtn) {
      iosGuardWebdavBtn.addEventListener('click', () => {
        this.openLanSyncModal();
        const adv = document.getElementById('lan-sync-advanced-details');
        if (adv) adv.open = true;
        this.switchLanSyncTab('webdav');
      });
    }
    if (iosGuardDismissBtn) iosGuardDismissBtn.addEventListener('click', () => this.dismissIosBackupGuard && this.dismissIosBackupGuard(24));
    const lanSyncHostStart = document.getElementById('lan-sync-host-start');
    const lanSyncHostStop = document.getElementById('lan-sync-host-stop');
    const lanSyncJoinBtn = document.getElementById('lan-sync-join-btn');
    if (lanSyncHostStart) lanSyncHostStart.addEventListener('click', () => this.startLanSyncHost());
    if (lanSyncHostStop) lanSyncHostStop.addEventListener('click', () => this.stopLanSyncHost(true));
    if (lanSyncJoinBtn) lanSyncJoinBtn.addEventListener('click', () => this.joinLanSyncPeer());
    const cloudKeyGenBtn = document.getElementById('cloud-sync-key-gen-btn');
    const cloudPullBtn = document.getElementById('cloud-sync-pull-btn');
    const cloudPushBtn = document.getElementById('cloud-sync-push-btn');
    const cloudTwoWayBtn = document.getElementById('cloud-sync-two-way-btn');
    if (cloudKeyGenBtn) cloudKeyGenBtn.addEventListener('click', () => this.generateCloudSyncKey());
    if (cloudPullBtn) cloudPullBtn.addEventListener('click', () => this.handleCloudSyncAction('pull'));
    if (cloudPushBtn) cloudPushBtn.addEventListener('click', () => this.handleCloudSyncAction('push'));
    if (cloudTwoWayBtn) cloudTwoWayBtn.addEventListener('click', () => this.handleCloudSyncAction('twoway'));
    const lanAdvancedDetails = document.getElementById('lan-sync-advanced-details');
    if (lanAdvancedDetails) {
      lanAdvancedDetails.addEventListener('toggle', () => {
        if (!lanAdvancedDetails.open) return;
        const body = document.querySelector('#lan-sync-modal .lan-sync-full-body');
        if (!body) return;
        const scrollAction = () => {
          try {
            if (typeof lanAdvancedDetails.scrollIntoView === 'function') {
              lanAdvancedDetails.scrollIntoView({ behavior: 'smooth', block: 'end' });
            } else {
              body.scrollTop = body.scrollHeight;
            }
          } catch (_) {
            body.scrollTop = body.scrollHeight;
          }
        };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scrollAction);
        else scrollAction();
      });
    }
  }
