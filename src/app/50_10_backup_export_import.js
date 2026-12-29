// [分片→app.js] 学习记录备份的构建、统计、导出（JSON / .qsbak / gzip）与导入界面｜只改分片；改完 npm run build:app
QuizFeatures.define(class BackupExportImport {
  // ================= 💾 学习记录备份与恢复 =================
  readJSON(key, fallback) {
    return safeStorage.getJSON(key, fallback);
  }

  readVocabListForBackup(bankId) {
    try {
      if (window.ShellUserStore && typeof window.ShellUserStore.getSync === 'function') {
        const mem = window.ShellUserStore.getSync('vocab:' + bankId, null);
        if (Array.isArray(mem)) return mem;
      }
      const data = safeStorage.get('quiz_user_vocab_' + bankId);
      const parsed = data ? JSON.parse(data) : null;
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      Diag.push('app', e);
      return [];
    }
  }

  // FSRS 卡片字段清洗辅助（兼容字符串状态与 0~3 整数状态，过滤 NaN/Infinity）
  sanitizeFsrsCardFields(f) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return null;
    const fsrs = {};
    if (f.state === 'new' || f.state === 'learning' || f.state === 'review' || f.state === 'relearning') {
      fsrs.state = f.state;
    } else if (typeof f.state === 'number' && Number.isInteger(f.state) && f.state >= 0 && f.state <= 3) {
      fsrs.state = f.state;
    }
    if (typeof f.stability === 'number' && Number.isFinite(f.stability) && f.stability >= 0 && f.stability <= 36500) {
      fsrs.stability = f.stability;
    }
    if (typeof f.difficulty === 'number' && Number.isFinite(f.difficulty) && f.difficulty >= 0 && f.difficulty <= 10) {
      fsrs.difficulty = f.difficulty;
    }
    if (typeof f.elapsedDays === 'number' && Number.isFinite(f.elapsedDays) && f.elapsedDays >= 0) {
      fsrs.elapsedDays = f.elapsedDays;
    }
    if (typeof f.scheduledDays === 'number' && Number.isFinite(f.scheduledDays) && f.scheduledDays >= 0) {
      fsrs.scheduledDays = f.scheduledDays;
    }
    if (typeof f.reps === 'number' && Number.isFinite(f.reps) && f.reps >= 0) {
      fsrs.reps = Math.floor(f.reps);
    }
    if (typeof f.lapses === 'number' && Number.isFinite(f.lapses) && f.lapses >= 0) {
      fsrs.lapses = Math.floor(f.lapses);
    }
    if (typeof f.due === 'number' && Number.isFinite(f.due) && f.due >= 0) {
      fsrs.due = f.due;
    }
    if (typeof f.lastReview === 'number' && Number.isFinite(f.lastReview) && f.lastReview >= 0) {
      fsrs.lastReview = f.lastReview;
    }
    return Object.keys(fsrs).length ? fsrs : null;
  }

  // 生词条清洗：基础字段规范化；扩展字段（SRS/FSRS/标签/星级/顽固词）存在即保留
  sanitizeBackupVocabEntry(item) {
    if (!item || typeof item.word !== 'string' || !item.word.trim()) return null;
    const out = {
      word: item.word.trim(),
      meaning: typeof item.meaning === 'string' ? item.meaning : '',
      mastered: item.mastered === true,
      addTime: Number.isFinite(item.addTime) ? item.addTime : Date.now(),
      reviewCount: Number.isFinite(item.reviewCount) ? item.reviewCount : 0,
      contexts:this.mergeWordContexts(item.contexts),
      sourceQuestionId: item.sourceQuestionId || null
    };
    if (Array.isArray(item.tags)) {
      const tags = item.tags.filter(t => typeof t === 'string' && t.trim()).map(t => t.trim());
      if (tags.length) out.tags = tags;
    }
    if (item.importance === 1 || item.importance === 2) out.importance = item.importance;
    if (item.stars === 1 || item.stars === 2) out.stars = item.stars;
    if (Number.isFinite(item.weakCount) && item.weakCount > 0) out.weakCount = Math.floor(item.weakCount);
    if (Number.isFinite(item.updatedAt) && item.updatedAt > 0) out.updatedAt = Math.floor(item.updatedAt);
    if (item.srs && typeof item.srs === 'object') {
      const s = item.srs;
      const srs = {};
      ['due', 'interval', 'lastReview', 'stage', 'last'].forEach(k => {
        if (Number.isFinite(s[k])) srs[k] = s[k];
      });
      if (Number.isFinite(s.ease) && s.ease >= 1.3 && s.ease <= 5.0) srs.ease = s.ease;
      if (Number.isFinite(s.ef) && s.ef >= 1.3 && s.ef <= 5.0) srs.ef = s.ef;
      if (Number.isFinite(s.reps)) srs.reps = s.reps;
      if (Number.isFinite(s.lapses)) srs.lapses = s.lapses;
      if (Object.keys(srs).length) out.srs = srs;
    }
    if (item.fsrs && typeof item.fsrs === 'object') {
      const fsrs = this.sanitizeFsrsCardFields(item.fsrs);
      if (fsrs) out.fsrs = fsrs;
    }
    return out;
  }

  buildBackupPayload(opts = {}) {
    const payload = {
      app: (globalThis.__BRAND_CONFIG__?.appFullTitle || '刷题壳'),
      version: 2,
      exportedAt: Date.now(),
      transfer: { schema:1, device:this.transferDevice() },
      banks: {},
      vocab: this.userVocabList || [],
      vocabByBank: {},
      lessonArchive:this.readLessonArchive(),
      examConfig: this.examConfig || null,
      examPlanConfig: this.examPlanConfig || null,
      dailyStats: this.dailyStatsMap || {},
      settings: {
        theme: this.currentTheme,
        recite: this.isReciteMode,
        hideRecords: this.hideRecordsMode,
        englishTrans: this.showEnglishTranslation,
        hideReciteOptionTrans: Boolean(this.hideReciteOptionTrans),
        shuffle: this.practiceShuffle,
        optionShuffle: this.optionShuffle,
        dailyGoal: this.dailyGoal,
        dailyGoalUpdatedAt: this.dailyGoalUpdatedAt || 0
      }
    };

    this.banks.forEach(bank => {
      const id = String(bank.id);
      // 导出前按需补载未载入内存的题库记录（答题/收藏/笔记/FSRS 等），防止未切过的库导出为空对象
      if (typeof this.loadBankData === 'function' && bank.id != null && bank.id !== '') {
        this.loadBankData(bank.id);
      }
      // 生词本按库全量导出；vocab 字段维持旧版语义（仅当前库）供旧版本应用兼容
      payload.vocabByBank[id] = (id === String(this.currentBankId))
        ? (this.userVocabList || [])
        : this.readVocabListForBackup(id);
      payload.banks[id] = {
        resume: this.transferPosition(id),
        name: bank.name,
        shortName: bank.shortName || '',
        stableBankId:bank.stableBankId,revision:bank.revision,contentStamp:bank.contentStamp,mappingStamp:bank.mappingStamp,
        answers: this.sanitizeBackupAnswers(this.userAnswersMap[bank.id] || {}),
        favorites: this.userFavoritesMap[bank.id] || {},
        syncMeta: this.getBankSyncMeta(bank.id),
        wrongCounts: this.wrongCountsMap[bank.id] || {},
        learning: this.learningBook(id),
        wrongCauses: this.userCausesMap[bank.id] || {},
        wrongStreaks: userStoreBridge.read(`wrong_streaks:${bank.id}`, `quiz_ur_wrong_streaks_v1_${bank.id}`, {}),
        playlists: this.userPlaylistsMap[bank.id] || [],
        fsrs: this.userFsrsMap[bank.id] || {},
        notes: this.userNotesMap[bank.id] || {},
        examHistory: userStoreBridge.read(`exam_history:${bank.id}`, `quiz_exam_history_v1_${bank.id}`, []),
        examChapters: userStoreBridge.read(`exam_chapters:${bank.id}`, `quiz_exam_chapters_v1_${bank.id}`, [])
      };
    });

    // 兜底扫全量存储中的其余生词本键（含非当前库/历史导入库生词），确保生词本 100% 不遗漏
    try {
      if (window.ShellUserStore && typeof window.ShellUserStore.keys === 'function') {
        window.ShellUserStore.keys().forEach(k => {
          if (typeof k === 'string' && k.indexOf('vocab:') === 0) {
            const bid = k.slice('vocab:'.length);
            if (bid && !Object.prototype.hasOwnProperty.call(payload.vocabByBank, bid)) {
              const list = window.ShellUserStore.getSync(k, null);
              if (Array.isArray(list) && list.length) payload.vocabByBank[bid] = list;
            }
          }
        });
      }
      if (typeof localStorage !== 'undefined') {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.indexOf('quiz_user_vocab_') === 0) {
            const bid = k.slice('quiz_user_vocab_'.length);
            if (bid && !Object.prototype.hasOwnProperty.call(payload.vocabByBank, bid)) {
              const list = this.readVocabListForBackup(bid);
              if (Array.isArray(list) && list.length) payload.vocabByBank[bid] = list;
            }
          }
        }
      }
    } catch (_) {}

    return this.runHook('backup:export', payload, { app: this, options: opts || {} });
  }

  getBackupStats(payload) {
    let answered = 0, correct = 0, wrong = 0, favorites = 0, examCount = 0, notes = 0;
    const banks = (payload && payload.banks) || {};
    Object.keys(banks).forEach(bid => {
      const b = banks[bid] || {};
      Object.keys(b.answers || {}).forEach(qid => {
        const r = b.answers[qid];
        if (r && r.answered) {
          answered++;
          if (r.isCorrect) correct++;
          else wrong++;
        }
      });
      const favs = b.favorites || {};
      favorites += Object.keys(favs).filter(k => favs[k] === true).length;
      const noteMap = b.notes || {};
      notes += Object.keys(noteMap).filter(k => {
        const n = noteMap[k];
        return n && typeof n.text === 'string' && n.text.trim();
      }).length;
      examCount += Array.isArray(b.examHistory) ? b.examHistory.length : 0;
    });
    let vocab = Array.isArray(payload && payload.vocab) ? payload.vocab.length : 0;
    const vocabByBank = payload && payload.vocabByBank;
    if (vocabByBank && typeof vocabByBank === 'object' && !Array.isArray(vocabByBank)) {
      vocab = 0;
      Object.keys(vocabByBank).forEach(bid => {
        vocab += Array.isArray(vocabByBank[bid]) ? vocabByBank[bid].length : 0;
      });
    }
    return { answered, correct, wrong, favorites, vocab, examCount, notes };
  }

  formatBackupStatsHtml(stats) {
    return `
      <span class="backup-stat-pill">答题 <b>${stats.answered}</b></span>
      <span class="backup-stat-pill">答对 <b>${stats.correct}</b></span>
      <span class="backup-stat-pill">错题 <b>${stats.wrong}</b></span>
      <span class="backup-stat-pill">收藏 <b>${stats.favorites}</b></span>
      <span class="backup-stat-pill">笔记 <b>${stats.notes || 0}</b></span>
      <span class="backup-stat-pill">生词 <b>${stats.vocab}</b></span>
      <span class="backup-stat-pill">模考 <b>${stats.examCount}</b> 次</span>
    `;
  }

  openBackupExport() {
    this.flushAllPendingSaves();
    const payload = this.buildBackupPayload();
    const stats = this.getBackupStats(payload);
    if (this.dom.backupExportStats) this.dom.backupExportStats.innerHTML = this.formatBackupStatsHtml(stats);
    if (this.dom.backupExportText) this.dom.backupExportText.value = JSON.stringify(payload, null, 2);
    this.dom.backupExportModal.classList.add('open');
    // 异步测算 .qsbak（紧凑 JSON + Gzip）压缩后体积与瘦身率并回显到统计胶囊
    if (this.dom.backupExportStats) {
      const compactText = JSON.stringify(payload);
      const rawBytes = typeof TextEncoder !== 'undefined'
        ? new TextEncoder().encode(compactText).length
        : compactText.length;
      this.compressTextToGzip(compactText).then(gzBytes => {
        if (!gzBytes || !this.dom.backupExportStats) return;
        if (this.dom.backupExportModal && !this.dom.backupExportModal.classList.contains('open')) return;
        const kb = Math.max(1, Math.round(gzBytes.byteLength / 1024));
        const savedPct = rawBytes > 0 ? Math.max(0, Math.round((1 - gzBytes.byteLength / rawBytes) * 100)) : 0;
        const oldTip = this.dom.backupExportStats.querySelector && this.dom.backupExportStats.querySelector('.is-qsbak-tip');
        if (oldTip && typeof oldTip.remove === 'function') oldTip.remove();
        if (typeof this.dom.backupExportStats.insertAdjacentHTML === 'function') {
          this.dom.backupExportStats.insertAdjacentHTML(
            'beforeend',
            `<span class="backup-stat-pill is-qsbak-tip">.qsbak 约 <b>${kb} KB</b>（瘦身 <b>${savedPct}%</b>）</span>`
          );
        }
      }).catch(() => {});
    }
  }

  closeBackupExport() {
    if (this.dom.backupExportModal) this.dom.backupExportModal.classList.remove('open');
  }

  copyBackupJson() {
    const text = this.dom.backupExportText ? this.dom.backupExportText.value : '';
    if (!text) return;
    this.copyTextToClipboard(text, '备份 JSON 已复制到剪贴板',()=>this.recordBackupCheckpoint('copy'));
  }

  // 统一复制：优先安卓原生剪贴板 → Clipboard API → execCommand 兜底
  copyTextToClipboard(text, okMessage, onSuccess) {
    if (!text) return;
    const done = () => { onSuccess?.(); this.showToast(okMessage || '已复制到剪贴板'); };

    const bridge = window.__SecurityEngine;
    if (bridge && typeof bridge.copyToClipboard === 'function') {
      try {
        if (bridge.copyToClipboard(text)) {
          done();
          return;
        }
      } catch (e) { Diag.push('app', e); }
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => this.fallbackCopyText(text, okMessage, onSuccess));
    } else {
      this.fallbackCopyText(text, okMessage, onSuccess);
    }
  }

  fallbackCopyText(text, okMessage, onSuccess) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) onSuccess?.();
      this.showToast(ok ? (okMessage || '已复制到剪贴板') : '已全选内容，请长按手动复制');
    } catch (e) {
      this.showToast('复制失败，请长按手动复制');
    }
  }

  // 统一读取剪贴板：优先安卓原生桥，其次 Clipboard API
  readTextFromClipboard() {
    return new Promise(resolve => {
      const bridge = window.__SecurityEngine;
      if (bridge && typeof bridge.readClipboard === 'function') {
        try {
          const text = bridge.readClipboard();
          resolve(text || '');
          return;
        } catch (e) { Diag.push('app', e); }
      }
      if (navigator.clipboard && navigator.clipboard.readText) {
        navigator.clipboard.readText().then(text => resolve(text || '')).catch(() => resolve(''));
      } else {
        resolve('');
      }
    });
  }

  // 导入框工具：全选 / 复制 / 粘贴 / 清空
  selectAllBackupImport() {
    const ta = this.dom.backupImportText;
    if (!ta) return;
    try {
      ta.focus();
      ta.select();
      if (ta.setSelectionRange) ta.setSelectionRange(0, ta.value.length);
      this.setBackupImportStatus('已全选输入框内容', '');
    } catch (e) { Diag.push('app', e); }
  }

  copyBackupImport() {
    const ta = this.dom.backupImportText;
    const text = ta ? ta.value : '';
    if (!text) {
      this.setBackupImportStatus('输入框还没有内容', 'err');
      return;
    }
    this.copyTextToClipboard(text, '输入框内容已复制到剪贴板');
  }

  async pasteBackupImport() {
    const text = (await this.readTextFromClipboard()).trim();
    if (!text) {
      this.setBackupImportStatus('剪贴板为空或无法读取，可长按输入框手动粘贴', 'err');
      return;
    }

    const applyPaste = () => {
      if (this.dom.backupImportText) this.dom.backupImportText.value = text;
      this.updateBackupImportButton();
      this.setBackupImportStatus(`已粘贴 ${text.length} 个字符`, 'ok');
    };

    const current = this.dom.backupImportText ? this.dom.backupImportText.value.trim() : '';
    if (current) {
      this.showConfirm({
        title: '粘贴并覆盖',
        message: '输入框已有内容，粘贴将替换全部内容，确定继续吗？',
        icon: 'i-upload',
        confirmText: '粘贴覆盖',
        confirmClass: 'primary',
        onConfirm: applyPaste
      });
    } else {
      applyPaste();
    }
  }

  clearBackupImport() {
    if (this.dom.backupImportText) this.dom.backupImportText.value = '';
    this.setBackupImportStatus('已清空输入框', '');
    this.updateBackupImportButton();
    if (this.dom.backupImportText) this.dom.backupImportText.focus();
  }

  async downloadBackupJson() {
    const text = this.dom.backupExportText ? this.dom.backupExportText.value : '';
    if (!text) return;

    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const brandPrefix = (typeof window !== 'undefined' && window.__BRAND_CONFIG__ && window.__BRAND_CONFIG__.backupFilePrefix)
      ? String(window.__BRAND_CONFIG__.backupFilePrefix).trim()
      : '刷题壳-学习记录';
    const name = `${brandPrefix}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
    const result = await this.downloadTextFile(name, text, 'application/json');
    if (result === 'saved' || result === 'downloaded') {
      if (typeof this.recordBackupCheckpoint === 'function') this.recordBackupCheckpoint('json');
    }
    this.showToast({
      prompt: '请选择备份文件的保存位置', canceled: '已取消保存', saved: '备份文件已保存 ✅',
      downloaded: '已开始下载备份文件', error: '保存失败，请使用“复制 JSON”',
      unavailable: '当前环境不支持下载，请使用“复制 JSON”'
    }[result]);
  }

  async downloadTextFile(name, text, mimeType) {
    // 安卓/桌面原生壳：兼容同步 boolean（Android SAF）与异步 Promise（Windows pywebview）
    const bridge = window.__SecurityEngine;
    if (bridge && typeof bridge.saveFile === 'function') {
      try {
        const res = await Promise.resolve(bridge.saveFile(name, text, mimeType));
        if (res === true) return 'prompt';
        if (res && typeof res === 'object') {
          if (res.canceled) return 'canceled';
          if (res.ok) return 'saved';
          if (res.error) return 'error';
        }
      } catch (e) { Diag.push('app', e); }
    }

    // 浏览器环境：标准下载
    try {
      const blob = new Blob([text], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        try {
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        } catch (e) { Diag.push('app', e); }
      }, 1200);
      return 'downloaded';
    } catch (e) {
      return 'unavailable';
    }
  }

  /**
   * 检测字节数组是否为 Gzip 格式（魔数 0x1F 0x8B）。
   * @param {Uint8Array} bytes 字节数组
   * @returns {boolean}
   */
  isGzipBytes(bytes) {
    return Boolean(bytes && bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);
  }

  /**
   * 使用浏览器原生 CompressionStream('gzip') 压缩文本；不支持时返回 null 以便回退。
   * @param {string} text 待压缩文本
   * @returns {Promise<Uint8Array|null>}
   */
  async compressTextToGzip(text) {
    try {
      if (typeof CompressionStream !== 'function' || typeof Blob === 'undefined' || typeof Response === 'undefined') {
        return null;
      }
      const stream = new Blob([String(text || '')]).stream().pipeThrough(new CompressionStream('gzip'));
      const buf = await new Response(stream).arrayBuffer();
      return new Uint8Array(buf);
    } catch (e) {
      Diag.push('backup.gzipCompress', e);
      return null;
    }
  }

  /**
   * 使用浏览器原生 DecompressionStream('gzip') 解压字节流为 UTF-8 文本。
   * @param {Uint8Array} bytes Gzip 压缩字节
   * @returns {Promise<string>}
   */
  async decompressGzipToText(bytes) {
    if (typeof DecompressionStream !== 'function' || typeof Blob === 'undefined' || typeof Response === 'undefined') {
      throw new Error('当前浏览器不支持 .qsbak 解压，请改用 .json 备份文件');
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).text();
  }

  /**
   * 导出轻量 gzip 压缩备份（.qsbak），使用紧凑 JSON 压缩学习记录；不支持原生压缩时自动回退为 .json。
   */
  async downloadBackupQsbak() {
    await this.prepareTransfer();
    const payload = this.buildBackupPayload();
    const compactText = JSON.stringify(payload);
    const rawBytesLen = typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(compactText).length
      : compactText.length;
    const gzBytes = await this.compressTextToGzip(compactText);
    if (!gzBytes) {
      if (this.dom.backupExportText) this.dom.backupExportText.value=compactText;
      await this.downloadBackupJson();
      return;
    }

    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const brandPrefix = (typeof window !== 'undefined' && window.__BRAND_CONFIG__ && window.__BRAND_CONFIG__.backupFilePrefix)
      ? String(window.__BRAND_CONFIG__.backupFilePrefix).trim()
      : '刷题壳-学习记录';
    const name = `${brandPrefix}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.qsbak`;

    try {
      const blob = new Blob([gzBytes], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        try {
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        } catch (e) { Diag.push('app', e); }
      }, 1200);
      const kb = Math.max(1, Math.round(gzBytes.byteLength / 1024));
      const savedPct = rawBytesLen > 0 ? Math.max(0, Math.round((1 - gzBytes.byteLength / rawBytesLen) * 100)) : 0;
      if (typeof this.recordBackupCheckpoint === 'function') this.recordBackupCheckpoint('qsbak');
      this.showToast(`已下载压缩备份 ${name}（约 ${kb} KB，瘦身 ${savedPct}%）`);
    } catch (e) {
      this.showToast('当前环境不支持下载 .qsbak，请改用“复制 JSON”');
    }
  }

  setBackupImportMode(mode) {
    this.backupImportMode = (mode === 'overwrite') ? 'overwrite' : 'merge';
    const mergeBtn = document.getElementById('backup-mode-merge');
    const overwriteBtn = document.getElementById('backup-mode-overwrite');
    if (mergeBtn) mergeBtn.classList.toggle('active', this.backupImportMode === 'merge');
    if (overwriteBtn) overwriteBtn.classList.toggle('active', this.backupImportMode === 'overwrite');
  }

  openBackupImport() {
    if (this.dom.backupImportText) this.dom.backupImportText.value = '';
    this.setBackupImportMode('merge');
    this.setBackupImportStatus('', '');
    this.updateBackupImportButton();
    this.dom.backupImportModal.classList.add('open');
  }

  closeBackupImport() {
    if (this.dom.backupImportModal) this.dom.backupImportModal.classList.remove('open');
  }
}, {
  published: 'backupImportMode',
  inputs: 'banks currentBankId currentTheme dailyGoal dailyGoalUpdatedAt dailyStatsMap dom examConfig examPlanConfig' + ' ' +
    'hideReciteOptionTrans hideRecordsMode isReciteMode optionShuffle practiceShuffle' + ' ' +
    'showEnglishTranslation userAnswersMap userCausesMap userFavoritesMap userFsrsMap userNotesMap' + ' ' +
    'userPlaylistsMap userVocabList wrongCountsMap',
  state: 'backupImportMode',
  elements: 'backupExportModal backupExportStats backupExportText backupImportModal backupImportText',
  services: 'flushAllPendingSaves getBankSyncMeta learningBook loadBankData mergeWordContexts prepareTransfer' + ' ' +
    'readLessonArchive recordBackupCheckpoint runHook sanitizeBackupAnswers setBackupImportStatus' + ' ' +
    'showConfirm showToast transferDevice transferPosition updateBackupImportButton'
});
