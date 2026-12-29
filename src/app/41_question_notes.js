// [分片→app.js] 题目笔记弹窗与行内笔记、版本列表、保存/删除｜只改分片；改完 npm run build:app
QuizFeatures.define(class QuestionNotes {
  // ================= 📝 题目笔记弹窗与保存 =================
  updateNoteCharCount() {
    if (!this.dom.noteCharCount) return;
    const len = this.dom.noteTextarea ? this.dom.noteTextarea.value.length : 0;
    this.dom.noteCharCount.textContent = `${len} / 20000`;
    this.syncNoteSaveState();
  }

  protectedLessonNote(q,note) {
    if (this.isReciteMode || this.getCurrentBankAnswers()[q.id]?.answered && !this.isQuestionRecordHidden(q.id)) return false;
    return !!note?.text?.includes('—— AI ');
  }

  openNoteModal() {
    if (this.examSession?.view==='running') return;
    this.cancelPracticeAdvance();
    const q = this.getCurrentQuestion();
    if (!q) return;
    this.flushInlineNoteDraft();
    const note = this.getQuestionNote(q.id);
    if (this.protectedLessonNote(q,note)) return this.showToast('本题笔记含 AI 讲解，答后或背题时可读写');
    this.currentNoteQuestionId = q.id;
    if (!this.dom.noteModal.classList.contains('open')) this._noteOrigin = document.activeElement;
    if (note?.text) this.markStudyHint();
    const titleEl = document.getElementById('note-modal-title');
    if (titleEl) {
      titleEl.textContent = `第 ${this.currentIndex + 1} 题 · 个人笔记`;
    }
    if (this.dom.noteTextarea) this.dom.noteTextarea.value = note ? note.text : '';
    this.renderNoteVersions(note);
    if (this.dom.noteDeleteBtn) this.dom.noteDeleteBtn.style.display = note ? 'inline-flex' : 'none';
    if (this.dom.noteHeaderDeleteBtn) this.dom.noteHeaderDeleteBtn.style.display = note ? 'inline-flex' : 'none';
    this.updateNoteCharCount();
    this.dom.noteModal.classList.add('open');
    const target = this.isDesktopShortcuts ? this.dom.noteTextarea : this.dom.noteCancelBtn;
    target?.focus({ preventScroll: true });
  }

  renderNoteVersions(note) {
    const box = document.getElementById('note-versions');
    const timeline = document.getElementById('note-version-timeline');
    if (!box || !timeline) return;
    this._noteVersionBaseline = this.dom.noteTextarea?.value || '';
    this._noteVersionChoices = [{ text: note?.text || '', updatedAt: note?.updatedAt }, ...(Array.isArray(note?.versions) ? note.versions : [])];
    box.hidden = this._noteVersionChoices.length < 2;
    timeline.innerHTML = this._noteVersionChoices.map((version, index) => `
      <button type="button" class="note-ver-node${index === 0 ? ' active' : ''}" data-note-version="${index}" aria-pressed="${index === 0}">
        <strong>${index === 0 ? '当前版本' : '同步版本 ' + index}</strong>
        <span>${version.updatedAt ? this.escapeHtml(new Date(version.updatedAt).toLocaleString()) : '历史记录'} · ${String(version.text || '').length} 字</span>
      </button>`).join('');
    this.syncNoteSaveState();
  }

  loadNoteVersion(index) {
    const chosen = this._noteVersionChoices?.[index];
    const textarea = this.dom.noteTextarea;
    if (!chosen || !textarea) return;
    const qid = this.currentNoteQuestionId;
    const load = () => {
      if (this.currentNoteQuestionId !== qid || !this.dom.noteModal.classList.contains('open')) return;
      textarea.value = chosen.text || '';
      this._noteVersionBaseline = textarea.value;
      document.querySelectorAll('[data-note-version]').forEach(button => {
        const active = Number(button.dataset.noteVersion) === index;
        button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active));
      });
      this.updateNoteCharCount(); textarea.focus({ preventScroll: true });
    };
    if (textarea.value !== this._noteVersionBaseline) {
      this.showConfirm({ title: '载入同步版本', message: '当前有尚未保存的编辑，载入会替换编辑框内容。', confirmText: '载入版本', onConfirm: load });
    } else load();
  }

  syncNoteSaveState() {
    const status = document.getElementById('note-save-state');
    if (!status) return;
    const note = this.getQuestionNote(this.currentNoteQuestionId);
    const dirty = (this.dom.noteTextarea?.value || '') !== (note?.text || '');
    status.classList.toggle('is-dirty', dirty);
    status.textContent = dirty ? '待保存' : '已保存';
  }

  /** 清理就地编辑防抖定时器，防止切题或关闭后误写入 */
  clearInlineNoteTimer() {
    if (this._inlineNoteSaveTimer) {
      clearTimeout(this._inlineNoteSaveTimer);
      this._inlineNoteSaveTimer = null;
    }
  }

  /**
   * 在切题或进入全屏笔记前立即冲刷防抖窗口内尚未保存的就地笔记草稿，避免丢稿。
   * @returns {boolean} 是否实际执行了草稿落盘
   */
  flushInlineNoteDraft() {
    this.clearInlineNoteTimer();
    const draft = this._activeInlineNoteDraft;
    this._activeInlineNoteDraft = null;
    if (!draft || !draft.ta) return false;
    const rawVal = String(draft.ta.value || '');
    const curTrim = rawVal.trim();
    const lastSaved = typeof draft.getLastSaved === 'function' ? draft.getLastSaved() : '';
    if (curTrim === lastSaved) return false;
    const saved = this.saveNoteFromInline(draft.qid, rawVal, {
      silent: true,
      rerender: false,
      bankId: draft.bankId
    });
    if (saved && typeof draft.setLastSaved === 'function') {
      draft.setLastSaved(curTrim);
    }
    return saved;
  }

  /**
   * 持久化就地编辑的题目笔记。
   * @param {string|number} qid 题目 ID
   * @param {string} rawText 笔记正文
   * @param {{ silent?: boolean, rerender?: boolean, bankId?: string }} [opts]
   */
  saveNoteFromInline(qid, rawText, opts = {}) {
    if (qid == null || qid === '') return false;
    const targetBankId = (opts && opts.bankId != null && opts.bankId !== '') ? opts.bankId : this.currentBankId;
    const text = String(rawText || '').trim();
    const notes = this.getCurrentBankNotes(targetBankId);
    if (!notes) return false;
    const previous = notes[qid];
    const updatedAt = this.recordSyncMutation('notes', qid, !text, targetBankId);
    if (!text) {
      delete notes[qid];
    } else {
      notes[qid] = { text: text.slice(0, 20000), updatedAt };
      if (previous && previous.versions) {
        notes[qid].versions = previous.versions;
        notes[qid].resolvedAt = updatedAt;
      }
    }
    this.flushSaveBankNotes(targetBankId);
    if (!opts.silent) {
      this.showToast(text ? '笔记已保存' : '已清除本题笔记');
    }
    if (opts.rerender !== false && String(targetBankId ?? '') === String(this.currentBankId ?? '')) {
      this.renderCurrentQuestion();
    }
    return true;
  }

  /**
   * 在解析区原位展开自适应多行笔记输入框（In-place Edit），支持自动增高与 1.5 秒静止防抖自动保存。
   * @param {HTMLElement} hostEl 点击的笔记卡片或空白引导卡片
   * @param {string} qid 题目 ID
   */
  startInlineNoteEdit(hostEl, qid) {
    if (!hostEl || !qid) return;
    if (hostEl.querySelector('.analysis-note-inline-edit')) return;
    if (typeof this.clearAutoAdvanceTimers === 'function') this.clearAutoAdvanceTimers();
    this.clearInlineNoteTimer();
    const draftBankId = this.currentBankId;

    const existing = this.getQuestionNote(qid);
    const initialText = existing ? String(existing.text || '') : '';
    let lastSavedText = initialText.trim();

    // 若从空白引导卡进入，将其平滑升级为标准笔记卡片外壳
    let cardEl = hostEl;
    if (hostEl.classList.contains('analysis-note-empty-card')) {
      const upgraded = document.createElement('div');
      upgraded.className = 'analysis-note-card';
      upgraded.dataset.qid = String(qid);
      hostEl.replaceWith(upgraded);
      cardEl = upgraded;
    } else {
      const oldBody = cardEl.querySelector('.analysis-note-body');
      if (oldBody) oldBody.remove();
    }

    const wrap = document.createElement('div');
    wrap.className = 'analysis-note-inline-wrap';
    wrap.innerHTML = `
      <textarea class="analysis-note-inline-edit" maxlength="20000" aria-label="本题笔记" placeholder="记录你的理解、易错点或记忆方法…"></textarea>
      <div class="analysis-note-inline-bar">
        <span class="analysis-note-inline-meta"><span class="inline-note-count">0 / 20000</span> · <span class="inline-note-state">编辑中</span></span>
        <div class="analysis-note-inline-btns">
          ${initialText.trim() ? '<button type="button" class="analysis-note-inline-btn danger" data-inline-action="delete">删除</button>' : ''}
          <button type="button" class="analysis-note-inline-btn" data-inline-action="cancel">取消</button>
          <button type="button" class="analysis-note-inline-btn primary" data-inline-action="save">保存</button>
        </div>
      </div>
    `;
    cardEl.appendChild(wrap);

    const ta = wrap.querySelector('.analysis-note-inline-edit');
    const countEl = wrap.querySelector('.inline-note-count');
    const stateEl = wrap.querySelector('.inline-note-state');
    const deleteBtn = wrap.querySelector('[data-inline-action="delete"]');
    const cancelBtn = wrap.querySelector('[data-inline-action="cancel"]');
    const saveBtn = wrap.querySelector('[data-inline-action="save"]');

    const autoResize = () => {
      ta.style.height = 'auto';
      ta.style.height = Math.max(120, ta.scrollHeight) + 'px';
    };

    ta.value = initialText;
    countEl.textContent = `${ta.value.length} / 20000`;
    autoResize();
    ta.focus();
    try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (_) {}

    ta.addEventListener('click', (e) => e.stopPropagation());
    wrap.addEventListener('click', (e) => e.stopPropagation());

    const draft = this._activeInlineNoteDraft = {
      qid,
      bankId: draftBankId,
      ta,
      getLastSaved: () => lastSavedText,
      setLastSaved: (val) => { lastSavedText = val; }
    };

    ta.addEventListener('input', () => {
      // 后台同步和页面隐藏会冲刷草稿，但同一编辑框仍可继续输入。
      this._activeInlineNoteDraft = draft;
      countEl.textContent = `${ta.value.length} / 20000`;
      autoResize();
      stateEl.textContent = '待自动保存…';
      this.clearInlineNoteTimer();
      this._inlineNoteSaveTimer = setTimeout(() => {
        this._inlineNoteSaveTimer = null;
        if (!document.body.contains(ta)) return;
        const curTrim = ta.value.trim();
        if (curTrim !== lastSavedText) {
          this.saveNoteFromInline(qid, ta.value, { silent: true, rerender: false, bankId: draftBankId });
          lastSavedText = curTrim;
        }
        stateEl.textContent = '已自动保存';
      }, 1500);
    });

    ta.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        this.clearInlineNoteTimer();
        this._activeInlineNoteDraft = null;
        this.saveNoteFromInline(qid, ta.value, { silent: false, rerender: true, bankId: draftBankId });
      }
    });

    if (saveBtn) {
      saveBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.clearInlineNoteTimer();
        this._activeInlineNoteDraft = null;
        this.saveNoteFromInline(qid, ta.value, { silent: false, rerender: true, bankId: draftBankId });
      });
    }

    if (deleteBtn) {
      deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.clearInlineNoteTimer();
        this._activeInlineNoteDraft = null;
        this.deleteQuestionNote(qid);
      });
    }

    if (cancelBtn) {
      cancelBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.clearInlineNoteTimer();
        this._activeInlineNoteDraft = null;
        this.renderCurrentQuestion();
      });
    }
  }

  closeNoteModal() {
    if (!this.dom.noteModal?.classList.contains('open')) return;
    const origin = this._noteOrigin;
    this.dom.noteModal.classList.remove('open');
    this._noteOrigin = null;
    if (origin?.isConnected && origin.getClientRects().length) origin.focus({ preventScroll: true });
    else document.getElementById('question-more-btn')?.focus({ preventScroll: true });
  }

  saveNoteFromModal() {
    const qid = this.currentNoteQuestionId;
    if (!qid) return;
    const text = this.dom.noteTextarea ? this.dom.noteTextarea.value.trim() : '';
    this.saveNoteFromInline(qid, text, { silent: false, rerender: false });
    this.renderCurrentQuestion();
    this.closeNoteModal();
  }

  deleteQuestionNote(qId) {
    const curQ = this.getCurrentQuestion();
    const targetId = qId || this.currentNoteQuestionId || (curQ ? curQ.id : null);
    if (!targetId) return;
    this.showConfirm({
      title: '删除本题笔记',
      message: '确定要删除当前题目的笔记吗？此操作无法撤销。',
      icon: 'i-trash',
      confirmText: '删除笔记',
      confirmClass: 'danger',
      onConfirm: () => {
        this.clearInlineNoteTimer();
        if (this._activeInlineNoteDraft && String(this._activeInlineNoteDraft.qid) === String(targetId)) {
          this._activeInlineNoteDraft = null;
        }
        const notes = this.getCurrentBankNotes();
        this.recordSyncMutation('notes', targetId, true);
        delete notes[targetId];
        this.flushSaveBankNotes();
        this.showToast('已删除本题笔记');
        this.renderCurrentQuestion();
        this.closeNoteModal();
      }
    });
  }

  deleteNoteFromModal() {
    this.deleteQuestionNote(this.currentNoteQuestionId);
  }
}, {
  inputs: 'currentBankId currentIndex dom examSession isDesktopShortcuts isReciteMode',
  state: '_activeInlineNoteDraft _inlineNoteSaveTimer _noteOrigin _noteVersionBaseline _noteVersionChoices' + ' ' +
    'currentNoteQuestionId',
  elements: 'noteCancelBtn noteCharCount noteDeleteBtn noteHeaderDeleteBtn noteModal noteTextarea',
  services: 'cancelPracticeAdvance clearAutoAdvanceTimers escapeHtml flushSaveBankNotes getCurrentBankAnswers' + ' ' +
    'getCurrentBankNotes getCurrentQuestion getQuestionNote isQuestionRecordHidden markStudyHint' + ' ' +
    'recordSyncMutation renderCurrentQuestion showConfirm showToast'
});
