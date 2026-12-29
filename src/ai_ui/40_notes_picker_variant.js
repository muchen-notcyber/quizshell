// [分片→ai/ai_ui.js] 核心题眼提取、笔记弹窗、变式反测与结果事件｜只改分片；改完 npm run build:parts
  // ============ 🎯 提取真正的核心思考题眼与解题过程（过滤一切杂质废话） ============
  function extractNoteComponents(res) {
    const j = (res && res.json) || {};
    const items = [];
    const isGuideRes = Boolean(res && res.ctx && !res.ctx.answered && !res.ctx.external);
    const summaryText = asText(j.summary).trim();
    if (summaryText) items.push({ id: 'summary', label: isGuideRes ? '解题方向' : '核心结论', text: `【${isGuideRes ? '解题方向' : '核心结论'}】${summaryText}`, checked: true });
    const plain = asText(j.plainExplanation).trim();
    if (plain) items.push({ id: 'plainExplanation', label: '白话理解', text: `【白话理解】${plain}`, checked: false });
    const principle = isGuideRes ? '' : asText(j.principle).trim();
    if (principle) items.push({ id: 'principle', label: '原理与公式', text: `【原理与公式】${principle}`, checked: false });

    // 1. 核心考点与题眼（按需勾选，默认精简）
    const ep = j.examPoint;
    if (ep) {
      const isObj = typeof ep === 'object';
      const tag = asText(isObj ? ep.tag : ep).trim();
      const clues = isObj ? asList(ep.clues).join('、') : '';
      const why = isObj ? asText(ep.why).trim() : '';
      let str = '';
      if (tag) str += `【核心考点】${tag}\n`;
      if (clues) str += `【解题题眼】${clues}\n`;
      if (why) str += `【考点剖析】${why}`;
      if (str.trim()) {
        items.push({ id: 'ep', label: '🎯 考点与题眼', text: str.trim(), checked: false });
      }
    }

    // 2. 解题思考逻辑与判断依据（未作答引导模式下跳过正确答案依据，防止误写入笔记泄露答案）
    const reasonText = isGuideRes ? '' : asText(j.correctReason).trim();
    const reason = reasonText || summaryText;
    if (reason && reason !== summaryText) {
      items.push({ id: 'reason', label: '💡 思考与推导', text: `【解题思考】${reason}`, checked: true });
    }

    // 3. 避坑防错（扩展模块默认不勾选，保留在挑选弹窗按需勾选）
    [ ['workedExample', '具体例子'], ['nextTime', '同类题判断步骤'] ].forEach(([field, label]) => {
      if (isGuideRes && field === 'workedExample') return;
      const content = field === 'nextTime' ? asList(j[field]).join('\n') : asText(j[field]).trim();
      if (content) items.push({ id: field, label, text: `【${label}】${content}`, checked: false });
    });
    const optionRows = (Array.isArray(j.optionAnalysis) ? j.optionAnalysis : []).filter(o => o && asText(o.key).trim() && asText(o.reason).trim());
    if (optionRows.length) {
      const text = optionRows.map(o => `${asText(o.key)} · ${isGuideRes ? '线索' : (o.verdict === 'correct' ? '正确' : (o.verdict === 'wrong' ? '错误' : '辨析'))}：${asText(o.reason).replace(/\n/g, ' ')}`).join('\n');
      items.push({ id: 'options', label: '选项对比', text: `【选项辨析】\n${text}`, checked: false });
    }
    const pitfalls = asList(j.pitfalls);
    if (pitfalls.length) {
      items.push({ id: 'pitfall', label: '避坑防错', text: `【避坑提醒】\n${pitfalls.join('\n')}`, checked: true });
    }

    // 4. 记忆口诀（默认不勾选，按需勾选）
    const mnemonic = asText(j.mnemonic).trim();
    if (mnemonic) {
      items.push({ id: 'mnemonic', label: '🧠 记忆口诀', text: `【速记口诀】${mnemonic}`, checked: false });
    }

    // 5. 追问答疑干货（直接由内存原始文本拆解为独立勾选项，完整保留换行与段落格式）
    if (_followupHistory.length) {
      _followupHistory.forEach((item, index) => {
        const qStr = String(item && item.question || '').trim();
        const aStr = String(item && item.answer || '').trim();
        if (!qStr || !aStr) return;
        items.push({
          id: `followup_${index}`,
          label: `💬 追问${index + 1}：${truncateLabel(qStr, 10)}`,
          text: `【追问】${qStr}\n\n${aStr}`,
          checked: true
        });
      });
    }

    // 兜底：若未按结构化返回，提取纯净 summary
    if (items.length === 0 && summaryText) {
      items.push({ id: 'summary', label: '📝 核心总结', text: summaryText, checked: true });
    } else if (items.length > 0 && !items.some(item => item.checked)) {
      items[0].checked = true;
    }

    return items;
  }

  function compileSelectedNoteText(components) {
    return components
      .filter(item => item.checked)
      .map(item => item.text)
      .join('\n\n');
  }

  // ============ 存入本题笔记：提供一键直存题眼与弹窗自选文字 ============
  function appendSaveNoteAction(res) {
    const body = bodyEl();
    if (!body) return;
    const footer = body.querySelector('.ai-footer');
    const row = document.createElement('div');
    row.className = 'ai-save-note-row';
    row.innerHTML = `
      <button class="ai-btn ai-save-note-btn primary" id="ai-quick-save-note-btn" type="button" title="将讲解整理为复习卡片，存入本题笔记">保存复习卡片</button>
      <button class="ai-btn ai-save-note-btn custom" id="ai-custom-save-note-btn" type="button" title="预览卡片，选择并编辑需要保留的内容">预览与挑选内容</button>
    `;
    if (footer) footer.parentNode.insertBefore(row, footer);
    else body.appendChild(row);

    const quickBtn = row.querySelector('#ai-quick-save-note-btn');
    if (quickBtn) quickBtn.addEventListener('click', () => res.ctx?.sourceRecord ? openNotePickerModal(res) : quickSaveThinkingNotes(res));

    const customBtn = row.querySelector('#ai-custom-save-note-btn');
    if (customBtn) customBtn.addEventListener('click', () => openNotePickerModal(res));
  }

  function commitNoteToApp(text, opts) {
    opts = opts || {};
    const context = opts.ctx || _currentCtx;
    const app = window.app;
    if (!app) { showToastSafe('题目未就绪'); return false; }
    if (context && context.external) {
      showToastSafe('外部识题暂不支持保存到题库笔记');
      return false;
    }
    if (app.examSession?.view==='running') return false;
    const isExamReview = Boolean(app.examSession && app.examSession.view === 'review');
    const q = (context && context.questionId != null)
      ? { id: context.questionId }
      : (typeof app.getCurrentQuestion === 'function' ? app.getCurrentQuestion() : null);
    if (!q || q.id == null) { showToastSafe('没有当前题目'); return false; }
    const cleanText = (text || '').trim();
    if (!cleanText) { showToastSafe('笔记内容为空'); return false; }

    const targetBankId = (context && context.bankId && context.bankId !== 'default')
      ? String(context.bankId)
      : (app.currentBankId != null ? String(app.currentBankId) : '');
    let notes = null;
    if (targetBankId && String(app.currentBankId || '') !== targetBankId && app.userNotesMap) {
      if (!Object.prototype.hasOwnProperty.call(app.userNotesMap, targetBankId) && typeof app.loadBankData === 'function') {
        app.loadBankData(targetBankId);
      }
      if (!Object.prototype.hasOwnProperty.call(app.userNotesMap, targetBankId)) {
        app.userNotesMap[targetBankId] = {};
      }
      notes = app.userNotesMap[targetBankId];
    } else {
      notes = app.getCurrentBankNotes ? app.getCurrentBankNotes() : null;
    }
    if (!notes) { showToastSafe('笔记系统未就绪'); return false; }
    if (typeof app.flushInlineNoteDraft === 'function') app.flushInlineNoteDraft();

    const qid = String(q.id);
    const label = MODE_LABEL[opts.mode || _currentMode] || '精讲';
    const now = new Date();
    const dateStr = (now.getMonth() + 1) + '月' + now.getDate() + '日';
    const prev = (notes[qid] && notes[qid].text) ? notes[qid].text : '';
    let merged;
    if (context?.sourceRecord) {
      if (!context.answered || !context.sourceRecord.stamp) return false;
      const s=context.sourceRecord;
      const target=app.getCurrentBank();
      const original=target.questions.find(item=>String(item.id)===qid);
      if (String(target.id)!==targetBankId || !original || app.lessonSource(original).stamp!==s.stamp ||
          app.lessonSource(original).revision!==s.revision) {showToastSafe('题库已变更，请核对后再保存');return false;}
      const order=context.optionOrderSig||'orig';
      if (app.learningBook().materials.some(m=>m.kind==='ai' && m.stamp===s.stamp && m.revision===s.revision &&
          m.qid===qid && m.order===order && m.text===cleanText)) {showToastSafe('这份讲解已保存');return false;}
      const block='—— AI '+(opts.appendOnly?'追问':label+'题眼')+' · '+dateStr+' ——\n'+cleanText+'\n—— AI 笔记结束 ——';
      merged=prev?prev+'\n\n'+block:block;
    } else if (opts && opts.appendOnly) {
      const fBlock = `—— AI 追问 · ${dateStr} ——\n${cleanText}\n—— AI 笔记结束 ——`;
      merged = prev ? (prev + '\n\n' + fBlock) : fBlock;
    } else {
      const block = `—— AI ${label}题眼 · ${dateStr} ——\n${cleanText}\n—— AI 笔记结束 ——`;
      const headRe = new RegExp(`—— AI ${label}题眼 · ${dateStr} ——[\\s\\S]*?\\n—— AI 笔记结束 ——`);
      merged = headRe.test(prev) ? prev.replace(headRe, () => block) : (prev ? prev + '\n\n' + block : block);
    }
    if (merged.length > 20000) { showToastSafe('本题笔记超过 20000 字，请先精简保存内容；原笔记已保留'); return false; }
    const previous = notes[qid];
    const updatedAt = typeof app.recordSyncMutation === 'function'
      ? app.recordSyncMutation('notes', qid, false, targetBankId || undefined) : Date.now();
    const nextNote = Object.assign({}, previous || {}, { text: merged, updatedAt });
    if (previous && previous.versions) {
      nextNote.versions = previous.versions;
      nextNote.resolvedAt = updatedAt;
    }
    notes[qid] = nextNote;

    if (context?.sourceRecord) app.saveMaterial('ai',cleanText,{...context.sourceRecord,
      time:context.generatedAt,order:context.optionOrderSig||'orig'});
    if (app.flushSaveBankNotes) app.flushSaveBankNotes(targetBankId || undefined);
    if (!isExamReview && (!targetBankId || String(app.currentBankId || '') === targetBankId) && app.renderCurrentQuestion) {
      app.renderCurrentQuestion();
    }
    return true;
  }

  function quickSaveThinkingNotes(res) {
    const comps = extractNoteComponents(res);
    const text = compileSelectedNoteText(comps);
    if (!text) {
      showToastSafe('未提取到有效思考题眼');
      return;
    }
    if (commitNoteToApp(text, { ctx: res.ctx, mode: _currentMode })) {
      showToastSafe('复习卡片已存入本题笔记');
      const btn = document.getElementById('ai-quick-save-note-btn');
      if (btn) btn.textContent = '已保存复习卡片';
    }
  }

  let _activeNoteComps = [];
  let _notePickerCustom = false;
  let _notePickerCtx = null;
  let _notePickerMode = 'standard';
  let _notePickerReturnFocus = null;

  function refreshNotePicker(fromComponents) {
    const textarea = document.getElementById('ai-note-picker-textarea');
    if (!textarea) return;
    if (fromComponents) textarea.value = compileSelectedNoteText(_activeNoteComps);
    const text = textarea.value;
    const preview = document.getElementById('ai-note-picker-preview');
    if (preview) preview.innerHTML = text.trim()
      ? (window.AINotes ? window.AINotes.render(text) : miniMd(text))
      : '<div class="ainote-empty"><b>选择一些值得记住的内容</b><p>结论、步骤和易错点会在这里整理成卡片。</p></div>';
    const count = document.getElementById('ai-note-picker-char-count');
    if (count) count.textContent = `${text.length} / 20000`;
    const selection = document.getElementById('ai-note-picker-selection-count');
    if (selection) selection.textContent = _notePickerCustom ? '已手动编辑' : `${_activeNoteComps.filter(c => c.checked).length} / ${_activeNoteComps.length} 个模块`;
    const reset = document.getElementById('ai-note-picker-reset');
    if (reset) reset.hidden = !_notePickerCustom;
    const save = document.getElementById('ai-note-picker-save-btn');
    if (save) save.disabled = !text.trim() || text.length > 20000;
    const chips = document.getElementById('ai-note-picker-chips');
    if (chips) chips.querySelectorAll('.ai-note-chip-check').forEach(label => {
      const item = _activeNoteComps.find(c => c.id === label.dataset.cid);
      if (!item) return;
      label.classList.toggle('active', item.checked);
      const cb = label.querySelector('input[type="checkbox"]');
      if (cb) { cb.checked = item.checked; cb.disabled = _notePickerCustom; }
    });
    document.querySelectorAll('[data-ai-note-preset]').forEach(button => { button.disabled = _notePickerCustom; });
  }

  function setNotePickerView(view) {
    const preview = document.getElementById('ai-note-picker-preview');
    const textarea = document.getElementById('ai-note-picker-textarea');
    if (preview) preview.hidden = view === 'edit';
    if (textarea) textarea.hidden = view !== 'edit';
    document.querySelectorAll('[data-ai-note-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.aiNoteView === view)));
    if (view === 'preview') refreshNotePicker(false);
  }

  function openNotePickerModal(res) {
    const modal = document.getElementById('ai-note-picker-modal');
    const chipsWrap = document.getElementById('ai-note-picker-chips');
    const textarea = document.getElementById('ai-note-picker-textarea');
    const charCount = document.getElementById('ai-note-picker-char-count');
    if (!modal || !chipsWrap || !textarea) return;

    _activeNoteComps = extractNoteComponents(res);
    _notePickerCustom = false;
    _notePickerCtx = Object.assign({}, res.ctx || _currentCtx || {});
    _notePickerMode = _currentMode;
    modal.querySelector('.lesson-note-meta')?.remove();
    const s=_notePickerCtx.sourceRecord;
    if (s) {
      const info=document.createElement('p');info.className='lesson-note-meta';
      info.textContent=['AI 推断 · 同时存为离线精选',s.source,s.revision,new Date(_notePickerCtx.generatedAt||Date.now()).toLocaleString(),
        '显示顺序 '+_notePickerCtx.optionOrderSig,s.snapshot].join('\n');
      chipsWrap.parentElement.parentElement.before(info);
    }
    _notePickerReturnFocus = document.activeElement;
    const selection = document.getElementById('ai-note-picker-selection');
    if (selection) selection.open = !!(window.matchMedia && window.matchMedia('(min-width: 760px)').matches);

    // 渲染勾选 chips
    chipsWrap.innerHTML = _activeNoteComps.map(c => `
      <label class="ai-note-chip-check ${c.checked ? 'active' : ''}" data-cid="${esc(c.id)}">
        <input type="checkbox" ${c.checked ? 'checked' : ''}>
        <span><b>${esc(c.label.replace(/[🎯💡⚠️🧠💬📝]/gu, '').trim())}</b><small>${esc(truncateLabel(c.text.replace(/【[^】]+】/g, ''), 65))}</small></span>
      </label>
    `).join('');

    chipsWrap.querySelectorAll('.ai-note-chip-check').forEach(label => {
      const checkbox = label.querySelector('input[type="checkbox"]');
      if (!checkbox) return;
      checkbox.addEventListener('change', () => {
        if (_notePickerCustom) return;
        const cid = label.dataset.cid;
        const target = _activeNoteComps.find(x => x.id === cid);
        if (!target) return;
        target.checked = checkbox.checked;
        refreshNotePicker(true);
      });
    });

    textarea.oninput = () => {
      _notePickerCustom = true;
      refreshNotePicker(false);
    };

    refreshNotePicker(true);
    setNotePickerView('preview');
    const preview = document.getElementById('ai-note-picker-preview');
    if (preview) preview.scrollTop = 0;
    textarea.scrollTop = 0;
    modal.classList.add('open');
    const close = document.getElementById('ai-note-picker-close-btn');
    if (close && typeof close.focus === 'function') close.focus();
  }

  function closeNotePickerModal() {
    const modal = document.getElementById('ai-note-picker-modal');
    if (modal) modal.classList.remove('open');
    if (_notePickerReturnFocus?.isConnected) _notePickerReturnFocus.focus({ preventScroll: true });
    _notePickerReturnFocus = null;
  }

  function bindNotePickerEvents() {
    const closeBtn = document.getElementById('ai-note-picker-close-btn');
    const cancelBtn = document.getElementById('ai-note-picker-cancel-btn');
    const saveBtn = document.getElementById('ai-note-picker-save-btn');
    const modal = document.getElementById('ai-note-picker-modal');

    document.querySelectorAll('[data-ai-note-view]').forEach(button => button.addEventListener('click', () => setNotePickerView(button.dataset.aiNoteView)));
    document.querySelectorAll('[data-ai-note-preset]').forEach(button => button.addEventListener('click', () => {
      if (_notePickerCustom) return;
      const preset = button.dataset.aiNotePreset;
      _activeNoteComps.forEach(item => {
        item.checked = preset === 'all' || (preset === 'core' && (['summary', 'reason', 'pitfall'].includes(item.id) || item.id.startsWith('followup_')));
      });
      if (preset === 'core' && _activeNoteComps.length > 0 && !_activeNoteComps.some(item => item.checked)) {
        _activeNoteComps[0].checked = true;
      }
      refreshNotePicker(true);
    }));
    const reset = document.getElementById('ai-note-picker-reset');
    if (reset) reset.addEventListener('click', () => { _notePickerCustom = false; refreshNotePicker(true); });

    if (closeBtn) closeBtn.addEventListener('click', closeNotePickerModal);
    if (cancelBtn) cancelBtn.addEventListener('click', closeNotePickerModal);
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeNotePickerModal();
      });
      modal.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeNotePickerModal(); }
      });
    }
    if (saveBtn) {
      saveBtn.addEventListener('click', () => {
        const textarea = document.getElementById('ai-note-picker-textarea');
        const text = textarea ? textarea.value.trim() : '';
        if (!text) {
          showToastSafe('笔记内容为空');
          return;
        }
        if (commitNoteToApp(text, { ctx: _notePickerCtx, mode: _notePickerMode })) {
          showToastSafe('复习卡片已存入本题笔记');
          closeNotePickerModal();
        }
      });
    }
  }

  function showToastSafe(msg) {
    if (window.app && window.app.showToast) window.app.showToast(msg);
  }

  function renderVariantCard(stageEl, variant) {
    if (!stageEl || !variant) return;
    const optsHtml = (variant.options || []).map(o =>
      `<button type="button" class="ai-variant-opt" data-vkey="${esc(o.key)}"><b>${esc(o.key)}.</b> ${renderInlineText(o.text)}</button>`
    ).join('');
    stageEl.innerHTML = `
      <div class="ai-card ai-variant-card">
        <div class="ai-variant-notice">AI 练习题 · 未审核 · 不计分 ${esc(variant.changed||'')}</div>
        ${variant.keyPoint ? `<div class="ai-variant-kp">📌 变式核心考点：${esc(variant.keyPoint)}</div>` : ''}
        <div class="ai-variant-stem">${renderInlineText(variant.stem)}</div>
        <div class="ai-variant-opts">${optsHtml}</div>
        <div class="ai-variant-feedback" style="display:none;"></div>
      </div>`;
    let answered = false;
    stageEl.querySelectorAll('.ai-variant-opt').forEach(btn => {
      btn.addEventListener('click', () => {
        if (answered) return;
        answered = true;
        const pick = btn.dataset.vkey;
        const isOk = pick === variant.answer;
        stageEl.querySelectorAll('.ai-variant-opt').forEach(ob => {
          ob.disabled = true;
          const ok = ob.dataset.vkey;
          if (ok === variant.answer) ob.classList.add('is-correct');
          else if (ok === pick && !isOk) ob.classList.add('is-wrong');
        });
        const fb = stageEl.querySelector('.ai-variant-feedback');
        if (fb) {
          fb.style.display = 'block';
          fb.innerHTML = `<div class="${isOk ? 'ai-variant-ok' : 'ai-variant-bad'}">${isOk ? '✅ 与 AI 参考答案一致' : `❌ 判错，变式题正解为 ${esc(variant.answer)}`}</div>` +
            `<div class="ai-variant-exp">${miniMd(variant.explanation || '')}</div>` +
            `<button type="button" class="ai-text-btn" id="ai-variant-again-btn">🔄 再换一题变式测我</button>`;
          const again = fb.querySelector('#ai-variant-again-btn');
          if (again) again.addEventListener('click', () => triggerVariantTest());
        }
      });
    });
  }

  async function triggerVariantTest() {
    const stage = document.getElementById('ai-variant-stage');
    const btn = document.getElementById('ai-variant-gen-btn');
    if (!stage || !window.AIAssistant || typeof window.AIAssistant.generateVariant !== 'function') return;
    const seqAtStart = _reqSeq;
    const vSeq = ++_variantSeq;
    if (btn) btn.disabled = true;
    stage.innerHTML = `<div class="ai-loading ai-loading-compact"><div class="ai-spinner ai-spinner-sm"></div><div class="ai-loading-text">正在保持核心考点不变重编工况变式题…</div></div>`;
    try {
      const variant = await window.AIAssistant.generateVariant({ ctx: _currentCtx });
      if (seqAtStart !== _reqSeq || vSeq !== _variantSeq) return;
      renderVariantCard(stage, variant);
    } catch (e) {
      if (seqAtStart !== _reqSeq || vSeq !== _variantSeq) return;
      if (isCancelledErr(e)) return;
      stage.innerHTML = `<div class="ai-error-msg">变式题生成失败：${esc((e && e.message) || e)}</div>`;
    } finally {
      if (btn && seqAtStart === _reqSeq && vSeq === _variantSeq) btn.disabled = false;
    }
  }

  function bindFollowupChips() {
    document.querySelectorAll('[data-ai-followup]').forEach(b => {
      if (b.dataset.aiBound) return;
      b.dataset.aiBound = 'true';
      b.addEventListener('click', () => runFollowup(b.dataset.aiFollowup));
    });
  }

  function bindResultEvents(res) {
    bindFollowupChips();
    const varBtn = document.getElementById('ai-variant-gen-btn');
    if (varBtn) varBtn.addEventListener('click', () => triggerVariantTest());
    const regen = document.getElementById('ai-regen-btn');
    if (regen) regen.addEventListener('click', () => runExplain(_currentMode, { force: true, ctx: _currentCtx }));
    document.querySelectorAll('[data-ai-rate]').forEach(b => {
      b.addEventListener('click', () => {
        window.AIAssistant.rate(res.ctx && res.ctx.questionId, _currentMode, b.dataset.aiRate);
        b.classList.add('rated');
        window.app && window.app.showToast && window.app.showToast('已记录反馈');
      });
    });
  }

