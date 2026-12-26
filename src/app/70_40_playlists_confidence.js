// [分片→app.js] 题单数据的读取与保存（题单由 AI 诊断创建，没有手动管理入口）｜只改分片；改完 npm run build:app
// ==========================================================================
  // 阶段三核心实现：自主题单、隐形考官抽测、一键精致错题卡
  // ==========================================================================

  // ---------- 1. 🎵 自定义题单 (Playlists) ----------
  getBankPlaylists(bankId = this.currentBankId) {
    if (!bankId) return [];
    if (!this.userPlaylistsMap) this.userPlaylistsMap = {};
    if (!Object.prototype.hasOwnProperty.call(this.userPlaylistsMap, bankId)) {
      if (typeof this.loadBankData === 'function') this.loadBankData(bankId);
      if (!Object.prototype.hasOwnProperty.call(this.userPlaylistsMap, bankId)) {
        const pl = userStoreBridge.read(`playlists:${bankId}`, `quiz_playlists_v1_${bankId}`, []);
        this.userPlaylistsMap[bankId] = Array.isArray(pl) ? pl : [];
      }
    }
    return this.userPlaylistsMap[bankId];
  }

  saveBankPlaylists(bankId = this.currentBankId) {
    if (!bankId) return;
    if (!this._savePlaylistsTimers) this._savePlaylistsTimers = new Map();
    const key = String(bankId);
    if (this._savePlaylistsTimers.has(key)) clearTimeout(this._savePlaylistsTimers.get(key));
    this._savePlaylistsTimers.set(key, setTimeout(() => {
      this._savePlaylistsTimers.delete(key);
      this.flushSaveBankPlaylists(bankId);
    }, 300));
  }

  flushSaveBankPlaylists(bankId = this.currentBankId) {
    if (!bankId || !this.userPlaylistsMap || !Object.prototype.hasOwnProperty.call(this.userPlaylistsMap, bankId)) return;
    if (this._savePlaylistsTimers && this._savePlaylistsTimers.has(String(bankId))) {
      clearTimeout(this._savePlaylistsTimers.get(String(bankId)));
      this._savePlaylistsTimers.delete(String(bankId));
    }
    userStoreBridge.write(`playlists:${bankId}`, this.userPlaylistsMap[bankId] || [], `quiz_playlists_v1_${bankId}`);
  }

