// [分片→app.js] 备份文件校验、题库 ID 重映射、逐类记录清洗与合并｜只改分片；改完 npm run build:app
  updateBackupImportButton() {
    if (!this.dom.backupImportConfirm) return;
    const hasText = this.dom.backupImportText && this.dom.backupImportText.value.trim().length > 0;
    this.dom.backupImportConfirm.disabled = !hasText;
  }

  setBackupImportStatus(message, type) {
    if (!this.dom.backupImportStatus) return;
    this.dom.backupImportStatus.textContent = message || '';
    this.dom.backupImportStatus.className = 'backup-import-status' + (type ? ' ' + type : '');
  }

  async handleBackupFileSelect(droppedFile = null) {
    const input = this.dom.backupFileInput;
    const file = droppedFile || (input && input.files && input.files[0]);
    if (!file) return;
    try {
      const buf = typeof file.arrayBuffer === 'function'
        ? await file.arrayBuffer()
        : await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error || new Error('read failed'));
            reader.readAsArrayBuffer(file);
          });
      const bytes = new Uint8Array(buf);
      let text = '';
      if (this.isGzipBytes(bytes)) {
        text = await this.decompressGzipToText(bytes);
      } else {
        text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
      }
      if (this.dom.backupImportText) this.dom.backupImportText.value = String(text || '');
      this.updateBackupImportButton();
      this.setBackupImportStatus(`已读取文件：${file.name}`, 'ok');
    } catch (err) {
      this.setBackupImportStatus((err && err.message) ? String(err.message) : '文件读取失败，请改用粘贴方式', 'err');
    } finally {
      if (input) input.value = '';
    }
  }

  validateBackupPayload(payload, { allowEmptyBanks = false } = {}) {
    if (!payload || typeof payload !== 'object') return '备份内容不是有效的 JSON 对象';
    if (!payload.banks || typeof payload.banks !== 'object' || Array.isArray(payload.banks)) return '备份缺少题库数据 (banks)';
    if (payload.version!=null && ![1,2].includes(Number(payload.version))) return '备份格式过新，请更新应用后再试';
    const ids = Object.keys(payload.banks);
    if (ids.length === 0) return allowEmptyBanks ? '' : '备份中没有任何题库数据';
    const info = this.buildBackupBankRemap(payload);
    if (info.direct + info.byName === 0) {
      const names = ids.slice(0, 3).map(id => '「' + ((payload.banks[id] && payload.banks[id].name) || id) + '」').join('、');
      return `备份中的题库与当前应用不匹配（${names}${ids.length > 3 ? ' 等' : ''}）——请先在「导入题库包」导入同名题库包，再回来导入学习记录`;
    }
    return '';
  }

  // 备份 bankId 与当前题库匹配：ID 直配 + 按题库名称兜底重映射。
  // 旧版原程序内置题库用数字 id（如 464），刷题壳里同名的题库包导入后是
  // imp_+名称哈希 的动态 id——不做名称重映射，老用户的答题记录永远接不上。
  buildBackupBankRemap(payload) {
    const remap = {};
    const ids = Object.keys(payload.banks || {});
    const known = new Set(this.banks.map(b => String(b.id)));
    const normName = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
    // 去除末尾 4~8 位日期/版本数字（如 1031 / 20261031）做唯一兜底匹配
    const stripVer = (s) => normName(s).replace(/\d{4,8}$/, '');
    const byName = Object.create(null);
    const byStripped = {};
    const byStrippedCount = {};
    const byShort = {};
    const byShortCount = {};
    this.banks.forEach(b => {
      const bid = String(b.id);
      const k = normName(b.name);
      if (b.stableBankId) return;
      if (k) byName[k] = Object.hasOwn(byName,k) ? null : bid;
      const sk = stripVer(b.name);
      if (sk) {
        byStrippedCount[sk] = (byStrippedCount[sk] || 0) + 1;
        byStripped[sk] = bid;
      }
      const sh = normName(b.shortName);
      if (sh) {
        byShortCount[sh] = (byShortCount[sh] || 0) + 1;
        byShort[sh] = bid;
      }
    });
    let direct = 0, byNameCount = 0;
    ids.forEach(id => {
      if (known.has(String(id))) { direct++; return; }
      const rec = payload.banks[id] || {};
      if (rec.stableBankId) {
        const matches=this.banks.filter(b=>b.stableBankId===rec.stableBankId);
        if (matches.length===1 && !ids.includes(String(matches[0].id))) {
          remap[id]=String(matches[0].id);
          byNameCount++;
        }
        return;
      }
      const name = normName(rec.name);
      if (name && byName[name]) {
        remap[id] = byName[name];
        byNameCount++;
        return;
      }
      const sName = stripVer(rec.name);
      if (sName && byStrippedCount[sName] === 1 && byStripped[sName]) {
        remap[id] = byStripped[sName];
        byNameCount++;
        return;
      }
      const shName = normName(rec.shortName);
      if (shName && byShortCount[shName] === 1 && byShort[shName]) {
        remap[id] = byShort[shName];
        byNameCount++;
      }
    });
    return { remap, direct, byName: byNameCount, total: ids.length };
  }

  /**
   * 无损融合单题的本地与远端答题记录：
   * 仅标记生疏/置信度但未实际选过选项（selected 为 null/空）的记录，绝不覆盖另一端真实选过的选项。
   */
  mergeSingleAnswerRecord(localRec, remoteRec) {
    const scrub=rec=>{if(!rec)return rec;const clean={...rec};delete clean.confidence;delete clean.confidenceTime;return clean;};
    localRec=scrub(localRec);remoteRec=scrub(remoteRec);
    if (!localRec) return Object.assign({}, remoteRec);
    if (!remoteRec) return Object.assign({}, localRec);
    const hasRealSelected = (rec) => Boolean(
      rec && typeof rec.selected === 'string' && rec.selected.trim() && !/^rp_/i.test(rec.selected.trim())
    );
    const lHasSel = hasRealSelected(localRec);
    const rHasSel = hasRealSelected(remoteRec);
    const maxWrong = Math.max(localRec.wrongCount || 0, remoteRec.wrongCount || 0);
    if (lHasSel && !rHasSel) {
      return Object.assign({}, localRec, {
        wrongCount: maxWrong
      });
    }
    if (rHasSel && !lHasSel) {
      return Object.assign({}, remoteRec, {
        wrongCount: maxWrong
      });
    }

    const ltAns = Number(localRec.updatedAt || 0);
    const rtAns = Number(remoteRec.updatedAt || 0);
    const ltEff = ltAns;
    const rtEff = rtAns;
    const preferRemote = (ltAns || rtAns)
      ? (rtAns > ltAns || (rtAns === ltAns && ((!localRec.answered && remoteRec.answered) || (!lHasSel && rHasSel))))
      : (rtEff > ltEff || (rtEff === ltEff && !localRec.answered && remoteRec.answered));

    const tie=ltEff===rtEff && localRec.attemptId && remoteRec.attemptId;
    const winner = (tie ? remoteRec.attemptId>localRec.attemptId : preferRemote) ? remoteRec : localRec;
    return Object.assign({}, winner, {
      wrongCount: maxWrong
    });
  }

  // 把按名称匹配到的备份记录搬到当前题库 id 下（覆盖式，与备份导入语义一致）；
  // vocabByBank 同步搬移合并（applyBackupPayload 恢复生词时本身按 word 去重）。
  applyBackupBankRemap(payload, remap) {
    const mergeObj = (a, b) => Object.assign({}, (a && typeof a === 'object' && !Array.isArray(a)) ? a : {}, (b && typeof b === 'object' && !Array.isArray(b)) ? b : {});
    Object.keys(remap || {}).forEach(oldId => {
      const newId = remap[oldId];
      const srcBank = payload.banks[oldId];
      const dstBank = payload.banks[newId];
      if (!dstBank || typeof dstBank !== 'object') {
        payload.banks[newId] = srcBank;
      } else if (srcBank && typeof srcBank === 'object') {
        if (srcBank.answers && typeof srcBank.answers === 'object') {
          const cleanDstAns = this.sanitizeBackupAnswers(dstBank.answers);
          const cleanSrcAns = this.sanitizeBackupAnswers(srcBank.answers);
          Object.keys(cleanSrcAns).forEach(qid => {
            cleanDstAns[qid] = this.mergeSingleAnswerRecord(cleanDstAns[qid], cleanSrcAns[qid]);
          });
          dstBank.answers = cleanDstAns;
        }
        const synced = this.mergeBankSyncRecords(dstBank, srcBank);
        dstBank.favorites = synced.favorites;
        dstBank.notes = synced.notes;
        dstBank.syncMeta = synced.syncMeta;
        ['wrongCounts', 'wrongCauses', 'wrongStreaks', 'fsrs'].forEach(k => {
          if (srcBank[k] && typeof srcBank[k] === 'object') {
            dstBank[k] = mergeObj(dstBank[k], srcBank[k]);
          }
        });
        ['playlists', 'examHistory', 'examChapters'].forEach(k => {
          if (Array.isArray(srcBank[k])) {
            dstBank[k] = Array.isArray(dstBank[k]) ? dstBank[k].concat(srcBank[k]) : srcBank[k].slice();
          }
        });
        dstBank.learning = this.mergeLearningBook(dstBank.learning, srcBank.learning, newId);
        if (!dstBank.name && srcBank.name) dstBank.name = srcBank.name;
      }
      delete payload.banks[oldId];
      if (payload.vocabByBank && typeof payload.vocabByBank === 'object' && Array.isArray(payload.vocabByBank[oldId])) {
        const dstList = Array.isArray(payload.vocabByBank[newId]) ? payload.vocabByBank[newId] : [];
        const moved=payload.vocabByBank[oldId].map(word=>({
          ...word, contexts:this.mergeWordContexts(word?.contexts).map(c=>String(c.bankId)===String(oldId)?{...c,bankId:String(newId)}:c)
        }));
        payload.vocabByBank[newId] = dstList.concat(moved);
        delete payload.vocabByBank[oldId];
      }
    });
  }

  normalizeBackupText(text) {
    // 文件经记事本/中转应用重存后常带 BOM，JSON.parse 会直接失败，这里统一剥掉
    return String(text || '').replace(/^\uFEFF/, '').trim();
  }

  describeBackupParseError(text, e) {
    const raw = String(text || '');
    if (raw.slice(0, 2) === 'PK') return '选到的是压缩包（题库包 .zip），请改走「导入题库包」——学习记录备份是 .json 文本';
    if (raw.indexOf('\uFFFD') >= 0) return '文件编码不是 UTF-8，内容已损坏——请在原程序重新导出，不要经微信等其他应用中转后保存';
    if (/^\s*<(!doctype|html)/i.test(raw)) return '读到的是网页内容而不是备份文件，请重新导出学习记录备份';
    const msg = String((e && e.message) || '');
    const m = /position (\d+)/i.exec(msg);
    if (m) {
      const pos = parseInt(m[1], 10);
      const around = raw.slice(Math.max(0, pos - 15), pos + 15).replace(/\s+/g, ' ');
      return `JSON 在第 ${pos} 个字符附近中断（附近内容"${around}"，共收到 ${raw.length} 字符）——多半是复制不完整，建议改用「保存备份文件」导出后选择文件导入`;
    }
    const tok = /Unexpected token '(.+?)'/.exec(msg);
    if (tok) {
      return `JSON 里混入了非法字符「${tok[1]}」（共收到 ${raw.length} 字符）——多半是复制时带入了别的内容，请重新复制或改用文件导入`;
    }
    if (raw.charAt(0) === '{' && raw.charAt(raw.length - 1) !== '}') {
      return `JSON 不完整（收到 ${raw.length} 字符，结尾不是 }）——复制被截断了，建议改用「保存备份文件」方式导出导入`;
    }
    return 'JSON 格式错误——请确认这是「导出学习记录备份」生成的 .json 文件，且复制完整';
  }

  confirmImportBackup() {
    const text = this.normalizeBackupText(this.dom.backupImportText ? this.dom.backupImportText.value : '');
    if (!text) {
      this.setBackupImportStatus('请先粘贴备份 JSON 或选择备份文件', 'err');
      return;
    }

    let payload;
    try {
      payload = JSON.parse(text);
    } catch (e) {
      this.setBackupImportStatus(this.describeBackupParseError(text, e), 'err');
      return;
    }

    if ((text.match(/\uFFFD/g) || []).length > 10) {
      this.setBackupImportStatus('备份内容出现大量乱码（文件多半被转成了 GBK 编码）——请在原程序重新导出，直接「保存备份文件」并避免经其他应用中转', 'err');
      return;
    }

    try {
      this.inspectTransfer(payload);
      this.closeBackupImport();
      this.openRestoreSelection(payload,this.backupImportMode);
    } catch(e) { this.setBackupImportStatus(e.message,'err'); }
  }

  sanitizeBackupAnswers(obj) {
    const out = {};
    Object.keys(obj || {}).forEach(qid => {
      const r = obj[qid];
      if (!r || typeof r !== 'object') return;
      if (r.answered !== true && !Object.prototype.hasOwnProperty.call(r,'confidence')) return;
      let sel = '';
      if (Array.isArray(r.selected)) {
        sel = typeof this.normalizeAnswerKeys === 'function'
          ? this.normalizeAnswerKeys(r.selected)
          : r.selected.map(x => String(x || '').trim()).filter(Boolean).join('');
      } else if (typeof r.selected === 'string') {
        sel = r.selected.trim();
      } else if (r.selected === null) {
        sel = null;
      }
      const item = {
        selected: sel,
        answered: r.answered === true,
        isCorrect: r.isCorrect === true,
        wrongCount: Number.isFinite(r.wrongCount) ? r.wrongCount : 0
      };
      if (typeof r.attemptId === 'string') item.attemptId = r.attemptId.slice(0,512);
      const first = r.firstMistap;
      if (first && typeof first.selected === 'string' && /^[A-Z]{1,26}$/.test(first.selected) &&
          typeof first.isCorrect === 'boolean' && Number.isFinite(first.updatedAt)) {
        item.firstMistap = { selected: first.selected, isCorrect: first.isCorrect, updatedAt: first.updatedAt };
      }
      if (Number.isFinite(r.updatedAt) && r.updatedAt > 0) item.updatedAt = r.updatedAt;
      out[qid] = item;
    });
    return out;
  }

  sanitizeBackupFavorites(obj) {
    const out = {};
    Object.keys(obj || {}).forEach(qid => {
      if (obj[qid] === true) out[qid] = true;
    });
    return out;
  }

  sanitizeBackupWrongCounts(obj) {
    const out = {};
    Object.keys(obj || {}).forEach(qid => {
      const n = Number(obj[qid]);
      if (Number.isFinite(n) && n > 0) out[qid] = Math.floor(n);
    });
    return out;
  }

  sanitizeBackupNotes(obj) {
    const out = {};
    Object.keys(obj || {}).forEach(qid => {
      const rec = obj[qid];
      if (!rec || typeof rec !== 'object' || typeof rec.text !== 'string') return;
      const text = rec.text.trim().slice(0, 20000);
      if (!text) return;
      out[qid] = {
        text,
        updatedAt: Number.isFinite(rec.updatedAt) && rec.updatedAt >= 0 ? rec.updatedAt : 0
      };
      if (Number.isFinite(rec.resolvedAt) && rec.resolvedAt > 0) out[qid].resolvedAt = Math.min(rec.resolvedAt, out[qid].updatedAt);
      if (Array.isArray(rec.versions)) {
        const versions = new Map();
        rec.versions.forEach(v => {
          if (!v || typeof v.text !== 'string' || !v.text.trim()) return;
          const vt = v.text.trim().slice(0, 20000);
          const ts = Number.isFinite(v.updatedAt) && v.updatedAt >= 0 ? v.updatedAt : 0;
          versions.set(vt, { text: vt, updatedAt: Math.max(ts, (versions.get(vt) || {}).updatedAt || 0) });
        });
        if (versions.size) out[qid].versions = Array.from(versions.values());
      }
    });
    return out;
  }

  sanitizeBankSyncMeta(raw) {
    const out = { favorites: Object.create(null), notes: Object.create(null), playlists:Object.create(null) };
    ['favorites', 'notes','playlists'].forEach(kind => {
      const entries = raw && raw[kind];
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return;
      Object.keys(entries).forEach(qid => {
        const r = entries[qid];
        if (r && Number.isSafeInteger(r.updatedAt) && r.updatedAt >= 0) {
          out[kind][qid] = { updatedAt: r.updatedAt, deleted: r.deleted === true };
          const deletedAt = r.deleted ? r.updatedAt : (Number.isSafeInteger(r.deletedAt) && r.deletedAt > 0 ? Math.min(r.deletedAt, r.updatedAt) : 0);
          if (deletedAt) out[kind][qid].deletedAt = deletedAt;
          if (kind==='notes' && Array.isArray(r.heads)) {
            for (const key of ['heads','seen']) out.notes[qid][key]=[...new Set((Array.isArray(r[key])?r[key]:[])
              .filter(s=>typeof s==='string' && /^[\w.-]{1,100}$/.test(s)))].sort();
            if (r.deleteConflict) out.notes[qid].deleteConflict=true;
          }
        }
      });
    });
    return out;
  }

  // Deletions are durable operations. Equal timestamps resolve to deletion on both peers.
  // Legacy records without metadata remain importable, but cannot revive a newer deletion.
  mergeBankSyncRecords(local, remote) {
    const lm = this.sanitizeBankSyncMeta(local.syncMeta), rm = this.sanitizeBankSyncMeta(remote.syncMeta);
    const result = { favorites: {}, notes: {}, syncMeta: this.sanitizeBankSyncMeta({}) };
    const ln = this.sanitizeBackupNotes(local.notes), rn = this.sanitizeBackupNotes(remote.notes);
    const lf = this.sanitizeBackupFavorites(local.favorites), rf = this.sanitizeBackupFavorites(remote.favorites);
    ['favorites', 'notes','playlists'].forEach(kind => {
      const left = kind === 'notes' ? ln : lf, right = kind === 'notes' ? rn : rf;
      const ids = new Set([...Object.keys(left), ...Object.keys(right), ...Object.keys(lm[kind]), ...Object.keys(rm[kind])]);
      ids.forEach(qid => {
        // Ignore object prototype keys in old/untrusted backup records.
        if (qid === '__proto__' || qid === 'constructor' || qid === 'prototype') return;
        let a = lm[kind][qid], b = rm[kind][qid];
        if (kind === 'notes') {
          if (left[qid] && (!a || left[qid].updatedAt > a.updatedAt)) a = { updatedAt: left[qid].updatedAt, deleted: false, deletedAt: a && a.deletedAt || 0 };
          if (right[qid] && (!b || right[qid].updatedAt > b.updatedAt)) b = { updatedAt: right[qid].updatedAt, deleted: false, deletedAt: b && b.deletedAt || 0 };
        }
        if (kind==='notes' && this.mergeNoteHeads(qid,a,b,left[qid],right[qid],result)) return;
        const winner = !a ? b : (!b ? a : (b.updatedAt > a.updatedAt || (b.updatedAt === a.updatedAt && b.deleted) ? b : a));
        const deletedAt = Math.max(a && a.deletedAt || 0, b && b.deletedAt || 0);
        if (winner) {
          result.syncMeta[kind][qid] = Object.assign({}, winner);
          if (deletedAt) result.syncMeta[kind][qid].deletedAt = deletedAt;
        }
        if (winner && winner.deleted) return;
        if (kind==='playlists') return;
        if (kind === 'favorites') {
          if (left[qid] || right[qid] || winner) result.favorites[qid] = true;
          return;
        }
        // A new note after a deletion must not concatenate the pre-deletion text.
        const l = (a && a.deleted) || (deletedAt && left[qid] && left[qid].updatedAt <= deletedAt) ? null : left[qid];
        const r = (b && b.deleted) || (deletedAt && right[qid] && right[qid].updatedAt <= deletedAt) ? null : right[qid];
        if (!l || !r) { if (l || r) result.notes[qid] = l || r; return; }
        const versions = new Map();
        [l, r].forEach(note => {
          if (Array.isArray(note.versions) && note.versions.length) {
            note.versions.forEach(v => {
              if (!v || !v.text) return;
              const prev = versions.get(v.text);
              if (!prev || v.updatedAt > prev.updatedAt) versions.set(v.text, v);
            });
            if (note.resolvedAt && note.text) {
              const prev = versions.get(note.text);
              if (!prev || note.updatedAt > prev.updatedAt) versions.set(note.text, { text: note.text, updatedAt: note.updatedAt });
            }
          } else if (note.text) {
            const prev = versions.get(note.text);
            if (!prev || note.updatedAt > prev.updatedAt) versions.set(note.text, { text: note.text, updatedAt: note.updatedAt });
          }
        });
        const sorted = Array.from(versions.values()).sort((x, y) => y.updatedAt - x.updatedAt || (x.text < y.text ? -1 : x.text > y.text ? 1 : 0));
        const leftResolved = l.resolvedAt && l.resolvedAt >= r.updatedAt;
        const rightResolved = r.resolvedAt && r.resolvedAt >= l.updatedAt;
        // Two different resolutions at the same time are another conflict, not
        // a reason for each device to silently prefer its own text.
        const resolved = leftResolved && rightResolved ? (l.text === r.text ? l : null) : (leftResolved ? l : (rightResolved ? r : null));
        let text;
        if (resolved) text = resolved.text;
        else if (l.text.includes(r.text)) text = l.text;
        else if (r.text.includes(l.text)) text = r.text;
        else text = sorted.map(v => v.text).join('\n\n--- [另一设备笔记] ---\n').slice(0, 20000);
        const note = { text, updatedAt: Math.max(l.updatedAt, r.updatedAt) };
        if (resolved) note.resolvedAt = resolved.resolvedAt;
        if (sorted.length > 1) note.versions = sorted;
        result.notes[qid] = note;
      });
    });
    return result;
  }

