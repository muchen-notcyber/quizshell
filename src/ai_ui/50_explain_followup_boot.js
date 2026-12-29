// [分片→ai/ai_ui.js] 精讲与追问执行、常驻提问栏事件与 AIUI 导出｜只改分片；改完 npm run build:parts
  // ============ 执行 ============
  async function runExplain(mode, opts) {
    const seq = ++_reqSeq;
    let finished = false;
    clearExplainStreamTimer();
    clearFollowupStreamTimer();
    setAskBusy(false);
    const A = window.AIAssistant;
    _currentMode = mode;
    if (opts && opts.ctx) _currentCtx = opts.ctx;
    _followupHistory = [];
    updateContextBanner();
    setModeTabs(mode);
    renderLoading(mode);
    const startedAt = Date.now();
    const updateWaiting = () => {
      if (finished || seq !== _reqSeq || _panelView !== 'loading') return;
      const el = document.getElementById('ai-load-progress');
      const seconds = Math.floor((Date.now() - startedAt) / 1000);
      if (el) el.textContent = seconds < 15
        ? `等待模型回复 · 已等待 ${seconds} 秒`
        : `模型响应较慢 · 已等待 ${seconds} 秒，可取消后重试`;
      _explainWaitTimer = setTimeout(updateWaiting, 1000);
    };
    _explainWaitTimer = setTimeout(updateWaiting, 1000);

    let pendingFull = '';
    let pendingReasoning = '';
    const flushStream = () => {
      if (finished || seq !== _reqSeq) return;
      _explainStreamTimer = null;
      renderStreamingExplain(mode, pendingFull, pendingReasoning, (opts && opts.ctx) || _currentCtx, seq);
    };

    try {
      const explainOpts = Object.assign({}, opts || {}, {
        onStreamDelta: (_d, full, reasoning) => {
          if (finished || seq !== _reqSeq) return;
          pendingFull = full || '';
          pendingReasoning = reasoning || '';
          if (!_explainStreamTimer) {
            _explainStreamTimer = setTimeout(flushStream, 50);
          }
        }
      });
      const res = await A.explain(mode, explainOpts);
      if (seq !== _reqSeq) return;
      clearExplainStreamTimer();
      _currentCtx = (res && res.ctx) || _currentCtx;
      if (res && res.limitReached) {
        renderLimit(res);
        return;
      }
      renderResult(res);
    } catch (e) {
      if (seq !== _reqSeq) return;
      clearExplainStreamTimer();
      if (isCancelledErr(e)) return;
      renderError(e && e.message ? e.message : String(e), { partialText: pendingFull });
    } finally {
      finished = true;
    }
  }

  async function runFollowup(question) {
    const qText = (question || '').trim();
    if (!qText || _followupBusy) return;
    if (_panelView === 'loading' || _panelView === 'streaming') {
      showToastSafe('请先停止当前生成，再提问');
      return;
    }
    const A = window.AIAssistant;
    if (!A || !A.configured()) {
      renderUnconfigured();
      return;
    }
    if (_panelView === 'blocked') {
      showToastSafe('模考进行中，AI 已禁用');
      return;
    }
    const seqAtStart = _reqSeq;
    clearFollowupStreamTimer();
    const body = bodyEl();
    if (!body) return;

    // 若当前为初始介绍页，提问时先清空 intro
    const intro = body.querySelector('.ai-intro');
    if (intro) {
      intro.remove();
    }

    const holder = document.createElement('div');
    holder.className = 'ai-card ai-followup-card';
    holder.innerHTML = `
      <div class="ai-card-label ai-followup-head"><span class="ai-followup-q">追问：${esc(qText)}</span><button type="button" class="ai-text-btn ai-followup-stop">停止</button></div>
      <div class="ai-followup-body"><div class="ai-spinner ai-spinner-sm"></div></div>`;

    body.appendChild(holder);
    holder.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    const bodyEl2 = holder.querySelector('.ai-followup-body');
    const stopBtn = holder.querySelector('.ai-followup-stop');
    let lastVisible = '';
    let lastReasoning = '';
    let stoppedByBtn = false;
    let finished = false;
    let waitTimer = null;
    const followupStartedAt = Date.now();
    const updateFollowupWait = () => {
      if (finished || stoppedByBtn || seqAtStart !== _reqSeq || lastVisible || lastReasoning) return;
      bodyEl2.textContent = `等待模型回复 · 已等待 ${Math.floor((Date.now() - followupStartedAt) / 1000)} 秒`;
      waitTimer = setTimeout(updateFollowupWait, 1000);
    };
    waitTimer = setTimeout(updateFollowupWait, 1000);

    const flushFollowup = () => {
      if (finished || stoppedByBtn || seqAtStart !== _reqSeq) return;
      _followupStreamTimer = null;
      const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 110;
      if (lastVisible) {
        bodyEl2.innerHTML = miniMd(lastVisible) + '<span class="ai-stream-cursor" aria-hidden="true"></span>';
      } else if (lastReasoning) {
        bodyEl2.innerHTML = `<span style="color:var(--ink-3);font-size:0.82rem;">🧠 模型思考中（${lastReasoning.length} 字）…</span>`;
      }
      if (nearBottom) body.scrollTop = body.scrollHeight;
    };

    if (stopBtn) {
      stopBtn.addEventListener('click', () => {
        if (finished || stoppedByBtn || seqAtStart !== _reqSeq) return;
        stoppedByBtn = true;
        clearFollowupStreamTimer();
        A.abortFollowup();
      });
    }

    setAskBusy(true);
    try {
      const fallbackJson = (_lastResult && _lastResult.json) || _partialExplanation || null;
      const text = await A.followup(qText, (_d, full, reasoning) => {
        if (finished || stoppedByBtn || seqAtStart !== _reqSeq) return;
        lastVisible = stripThinkForDisplay(full);
        lastReasoning = reasoning || '';
        if (!_followupStreamTimer) {
          _followupStreamTimer = setTimeout(flushFollowup, 50);
        }
      }, _currentMode, fallbackJson, { ctx: _currentCtx });
      if (seqAtStart !== _reqSeq) return;
      clearFollowupStreamTimer();
      if (stopBtn) stopBtn.remove();
      const attachFollowupNoteAction = (rawAnswer) => {
        const cleanAns = String(rawAnswer || '').trim();
        if (!cleanAns) return;
        const entry = { question: qText, answer: cleanAns };
        _followupHistory.push(entry);
        if (_currentCtx && _currentCtx.external) return;
        const headEl = holder.querySelector('.ai-followup-head');
        if (!headEl || headEl.querySelector('.ai-followup-save-btn')) return;
        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'ai-followup-save-btn';
        saveBtn.textContent = '＋存笔记';
        saveBtn.title = '仅将本条追问精准追加至本题打字笔记';
        saveBtn.addEventListener('click', () => {
          const formatted = `【追问】${entry.question}\n\n${entry.answer}`;
          if (commitNoteToApp(formatted, { appendOnly: true })) {
            saveBtn.textContent = '✓ 已存';
            showToastSafe('已将本条追问追加至本题笔记');
          }
        });
        headEl.appendChild(saveBtn);
      };

      const finalVisible = stripThinkForDisplay(text) || String(text || '');
      bodyEl2.innerHTML = miniMd(finalVisible);
      attachFollowupNoteAction(finalVisible);
    } catch (e) {
      if (seqAtStart !== _reqSeq) return;
      clearFollowupStreamTimer();
      if (stopBtn) stopBtn.remove();
      if (isCancelledErr(e)) {
        if (stoppedByBtn && lastVisible) {
          bodyEl2.innerHTML = miniMd(lastVisible) + '<div class="ai-cache-note">（已手动停止生成）</div>';
          const cleanPartial = String(lastVisible || '').trim();
          if (cleanPartial) {
            const entry = { question: qText, answer: cleanPartial };
            _followupHistory.push(entry);
            if (!(_currentCtx && _currentCtx.external)) {
              const headEl = holder.querySelector('.ai-followup-head');
              if (headEl && !headEl.querySelector('.ai-followup-save-btn')) {
                const saveBtn = document.createElement('button');
                saveBtn.type = 'button';
                saveBtn.className = 'ai-followup-save-btn';
                saveBtn.textContent = '＋存笔记';
                saveBtn.addEventListener('click', () => {
                  if (commitNoteToApp(`【追问】${entry.question}\n\n${entry.answer}`, { appendOnly: true })) {
                    saveBtn.textContent = '✓ 已存';
                    showToastSafe('已将本条追问追加至本题笔记');
                  }
                });
                headEl.appendChild(saveBtn);
              }
            }
          }
        } else {
          holder.remove();
        }
      } else {
        bodyEl2.innerHTML =
          (lastVisible ? miniMd(lastVisible) + '<div class="ai-cache-note">以上内容未完成。</div>' : '') +
          `<span class="ai-error-msg">${esc(e && e.message || String(e))}</span>`;
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'ai-text-btn ai-followup-retry';
        retryBtn.textContent = '重试这条问题';
        retryBtn.addEventListener('click', () => {
          if (_followupBusy || seqAtStart !== _reqSeq) return;
          holder.remove();
          runFollowup(qText);
        });
        bodyEl2.appendChild(retryBtn);
      }
    } finally {
      finished = true;
      clearTimeout(waitTimer);
      if (seqAtStart === _reqSeq) {
        clearFollowupStreamTimer();
        setAskBusy(false);
      }
    }
  }

  // 当从 AI 设置页保存并返回时，若背后的 AI 面板停留在未配置/出错状态且现已配置好，自动刷新精讲
  function onSettingsClosed() {
    const screen = document.getElementById('ai-screen');
    const A = window.AIAssistant;
    if (!screen || !screen.classList.contains('open') || !A) return;
    if (_errorFromRecognize) return;
    if (A.configured() && (_panelView === 'unconfigured' || _panelView === 'error')) {
      const ctx = _currentCtx || window.AIContext.build();
      if (ctx && !ctx.blocked && !ctx.error) {
        _currentCtx = ctx;
        runExplain(_currentMode, { ctx });
      }
    }
  }

  // ============ 模式切换 tab 点击与常驻提问栏事件 ============
  function bindShellEvents() {
    if (_shellBound) return;
    _shellBound = true;
    document.querySelectorAll('[data-ai-mode]').forEach(b => {
      b.addEventListener('click', () => {
        const m = b.dataset.aiMode;
        if (_panelView === 'blocked') return;
        if (_panelView === 'sourcePicker' || _panelView === 'recognizing' || _panelView === 'recognizeEditor' || (_panelView === 'error' && _errorFromRecognize)) {
          _currentMode = m;
          setModeTabs(m);
          return;
        }
        if (window.AIAssistant && !window.AIAssistant.configured()) {
          window.AIAssistant.openSettings({ fromEntry: true });
          return;
        }
        if (m === _currentMode && (_panelView === 'loading' || _panelView === 'streaming' || (_panelView === 'result' && _lastResult))) return;
        const targetCtx = _currentCtx || (window.AIAssistant && window.AIAssistant.lastCtx()) || (window.AIContext && window.AIContext.build());
        if (targetCtx && !targetCtx.blocked && !targetCtx.error) {
          _currentCtx = targetCtx;
          runExplain(m, { ctx: targetCtx });
        } else {
          openPanel(m);
        }
      });
    });
    const close = document.getElementById('ai-close-btn');
    if (close) close.addEventListener('click', closePanel);
    const shotBtn = document.getElementById('ai-shot-btn');
    if (shotBtn) shotBtn.addEventListener('click', () => openPanel(null, { sourcePicker: true }));
    const settingsBtn = document.getElementById('ai-panel-settings-btn');
    if (settingsBtn) settingsBtn.addEventListener('click', () => window.AIAssistant && window.AIAssistant.openSettings());
    bindFollowupChips();

    // 常驻底部提问栏事件绑定（手机端与桌面端统一）
    const askBtn = document.getElementById('ai-ask-btn');
    const askInput = document.getElementById('ai-ask-input');
    if (askBtn && askInput) {
      const doAsk = () => {
        if (_followupBusy) return;
        const t = askInput.value.trim();
        if (t) {
          askInput.value = '';
          askInput.style.height = '';
          askInput.style.overflowY = '';
          runFollowup(t);
        }
      };
      askBtn.addEventListener('click', doAsk);
      const resizeInput = () => {
        askInput.style.height = 'auto';
        const contentHeight = (askInput.scrollHeight || 42) + 2;
        askInput.style.height = Math.max(44, Math.min(132, contentHeight)) + 'px';
        askInput.style.overflowY = contentHeight > 132 ? 'auto' : 'hidden';
      };
      askInput.addEventListener('input', resizeInput);
      askInput.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          doAsk();
        }
      });
    }

    bindNotePickerEvents();
  }

  window.AIUI = {
    attachEntry, refreshEntry, openPanel, closePanel, closeNotePickerModal, onSettingsClosed, bindShellEvents,
    runExplain, runRecognize, renderResult, renderError, renderUnconfigured, renderLimit, renderBlockedExam,
    renderIntro, renderSourcePicker, renderRecognizeEditor,
    buildStructuredCardsHtml, buildLocalFallbackData, normAnswerKeys, commitNoteToApp, extractNoteComponents,
    renderMathExpr, renderInlineText, miniMd,
    MODE_LABEL
  };
})();
