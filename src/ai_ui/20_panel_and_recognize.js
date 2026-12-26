// [分片→ai/ai_ui.js] 面板状态渲染、识题流与引导/报错/加载态｜只改分片；改完 npm run build:parts
  // ============ 面板状态渲染 ============
  function bodyEl() { return document.getElementById('ai-body'); }

  function setModeTabs(mode) {
    document.querySelectorAll('[data-ai-mode]').forEach(b => {
      b.classList.toggle('active', b.dataset.aiMode === mode);
      if (b.setAttribute) b.setAttribute('aria-pressed', String(b.dataset.aiMode === mode));
    });
  }

  function openPanel(mode, preset) {
    // 切换面板状态（如流式输出期间点击拍照识题）前，先彻底终止上一轮精讲与追问流，防止旧流覆盖当前界面
    _reqSeq += 1;
    clearExplainStreamTimer();
    clearFollowupStreamTimer();
    if (window.AIAssistant && typeof window.AIAssistant.abort === 'function') {
      window.AIAssistant.abort();
    }
    const streamHost = bodyEl();
    if (streamHost) streamHost._streamSkel = null;
    _currentMode = mode || (window.AIAssistant && window.AIAssistant.cfg && window.AIAssistant.cfg.defaultMode) || 'standard';
    setModeTabs(_currentMode);
    setAskBusy(false);
    const screen = document.getElementById('ai-screen');
    if (!screen) return;
    const opening = !screen.classList.contains('open');
    if (opening) _panelReturnFocus = document.activeElement;
    if (_panelCloseTimer) { clearTimeout(_panelCloseTimer); _panelCloseTimer = null; }
    screen.style.display = 'flex';
    screen.classList.remove('ai-hiding');
    if (opening) screen.getBoundingClientRect?.();
    screen.classList.add('open');
    _lastResult = null;
    _followupHistory = [];
    _currentCtx = (preset && preset.ctx) || null;
    _partialExplanation = null;
    updateContextBanner();
    if (preset && preset.recognize) { renderRecognizing(preset.recognize); runRecognize(preset.recognize); }
    else if (preset && preset.sourcePicker) renderSourcePicker();
    else if (preset && preset.error) renderError(preset.error, preset);
    else if (preset && preset.unconfigured) renderUnconfigured();
    else if (preset && preset.limitReached) renderLimit(preset);
    else if (preset && preset.blocked === 'exam') renderBlockedExam();
    else if (preset && preset.ctx) { _currentCtx = preset.ctx; runExplain(_currentMode, { ctx: preset.ctx }, preset); }
    else renderIntro();
    if (opening) document.getElementById('ai-close-btn')?.focus?.({ preventScroll: true });
  }

  // ============ 识题流：来源选择 → 识别中 → 可编辑确认 ============
  function renderSourcePicker() {
    _panelView = 'sourcePicker';
    _lastResult = null;
    setAskFooterVisible(false);
    const body = bodyEl();
    if (!body) return;
    body.innerHTML = `
      <div class="ai-source-picker">
        <div class="ai-followup-title">把题目带进来</div>
        <button class="ai-source-btn" data-ai-source="camera"><b>拍照识题</b><span>拍摄纸质题目或打印资料</span></button>
        <button class="ai-source-btn" data-ai-source="album"><b>从相册选图</b><span>选择已经保存的题目图片</span></button>
        <button class="ai-source-btn" data-ai-source="screen"><b>截取当前题目</b><span>读取应用中当前显示的题目</span></button>
        <div class="ai-privacy" style="border:none;padding-top:6px;">图片仅用于本题识别与讲解，发送至你配置的 AI 服务，不做其他用途。</div>
      </div>`;
    document.querySelectorAll('[data-ai-source]').forEach(b => {
      b.addEventListener('click', () => {
        const src = b.dataset.aiSource;
        if (src === 'screen') window.AIAssistant.acquireAndRecognize('screen');
        else if (src === 'camera') window.AIAssistant.acquireAndRecognize('camera');
        else window.AIAssistant.acquireAndRecognize('album');
      });
    });
  }

  function renderRecognizing(shot) {
    _panelView = 'recognizing';
    _lastResult = null;
    setAskFooterVisible(false);
    const body = bodyEl();
    if (!body) return;
    const src = safeImgSrc(shot && shot.dataUrl);
    body.innerHTML = `
      <div class="ai-recog">
        ${src ? `<img class="ai-recog-thumb" src="${esc(src)}" alt="待识别图片">` : ''}
        <div class="ai-loading">
          <div class="ai-spinner"></div>
          <div class="ai-loading-text">正在读取题目…<br><span>识别题干和选项，完成后可以核对、修改。</span></div>
          <button type="button" class="ai-btn ai-btn-ghost" id="ai-rec-cancel">取消识别</button>
        </div>
      </div>`;
    const cancel = document.getElementById('ai-rec-cancel');
    if (cancel) cancel.addEventListener('click', () => {
      _reqSeq++;
      if (window.AIAssistant) window.AIAssistant.abort();
      renderSourcePicker();
    });
  }

  function renderRecognizeEditor(rec) {
    _panelView = 'recognizeEditor';
    _lastResult = null;
    setAskFooterVisible(false);
    const body = bodyEl();
    if (!body) return;
    const opts = rec.options || [];
    const recConf = normalizeConfidence(rec.confidence);
    const recUncertain = asList(rec.uncertainParts);
    const thumbSrc = rec._shot ? safeImgSrc(rec._shot.dataUrl) : '';
    body.innerHTML = `
      <div class="ai-recog">
        ${thumbSrc ? `<img class="ai-recog-thumb" src="${esc(thumbSrc)}" alt="原图">` : ''}
        ${recConf != null ? `<div class="ai-cache-note">识别把握 ${recConf}% · 识别结果可修改，改完再解析</div>` : ''}
        ${recUncertain.length ? `<div class="ai-uncertain">❓ 看不清：${recUncertain.map(esc).join('；')}</div>` : ''}
        <label class="ai-field"><span>题干（可改）</span>
          <textarea id="ai-rec-stem" rows="3">${esc(rec.question || '')}</textarea></label>
        <label class="ai-field"><span>选项（每行一条，保留「A. 」前缀；填空/简答题可留空）</span>
          <textarea id="ai-rec-opts" rows="4">${opts.map(o => esc(`${o.key}. ${o.text}`)).join('\n')}</textarea></label>
        <label class="ai-field"><span>图形描述（无图可清空）</span>
          <textarea id="ai-rec-diagram" rows="2">${esc(rec.diagramDescription || '')}</textarea></label>
        ${recUncertain.length ? `<label class="ai-field"><span>需核对位置（发给 AI 提醒其谨慎）</span>
          <textarea id="ai-rec-uncertain" rows="2">${esc(recUncertain.join('\n'))}</textarea></label>` : ''}
        <div class="ai-actions">
          <button class="ai-btn ai-btn-primary" id="ai-rec-go">确认题目，开始讲解</button>
          <button class="ai-btn" id="ai-rec-retry">重新识别</button>
        </div>
      </div>`;
    const retryBtn = document.getElementById('ai-rec-retry');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        if (rec._shot) runRecognize(rec._shot);
      });
    }
    const goBtn = document.getElementById('ai-rec-go');
    if (goBtn) {
      goBtn.addEventListener('click', () => {
        const stemEl = document.getElementById('ai-rec-stem');
        const optsEl = document.getElementById('ai-rec-opts');
        const diagEl = document.getElementById('ai-rec-diagram');
        const uncertEl = document.getElementById('ai-rec-uncertain');
        const question = stemEl ? stemEl.value.trim() : '';
        const optLines = optsEl ? optsEl.value.split('\n').map(s => s.trim()).filter(Boolean) : [];
        const options = optLines.map(line => {
          const m = line.match(/^([A-Za-z])[.、．:：\s]\s*(.+)$/);
          return m ? { key: m[1].toUpperCase(), text: m[2] } : null;
        }).filter(Boolean);
        if (!question) {
          window.app && window.app.showToast && window.app.showToast('题干为空，请补全后再解析');
          return;
        }
        if (optLines.length > 0 && options.length < 2) {
          window.app && window.app.showToast && window.app.showToast('选项格式需以「A. 」开头，至少 2 项（填空/简答题请清空选项框）');
          return;
        }
        const rec2 = Object.assign({}, rec, {
          question,
          options,
          diagramDescription: diagEl ? diagEl.value.trim() : '',
          uncertainParts: (uncertEl || { value: '' }).value.split('\n').map(s => s.trim()).filter(Boolean)
        });
        const ctx = window.AIContext.buildExternal(rec2);
        if (options.length === 0) ctx.type = 'essay';
        _currentCtx = ctx;
        runExplain(_currentMode, { ctx });
      });
    }
    body.scrollTop = 0;
  }

  async function runRecognize(shot) {
    const seq = ++_reqSeq;
    const A = window.AIAssistant;
    if (A) A.abort();
    renderRecognizing(shot);
    try {
      const rec = await window.AIScreen.recognize(shot, {
        onAbort: fn => { if (A) A._abortFn = fn; }
      });
      if (seq !== _reqSeq) return;
      renderRecognizeEditor(rec);
    } catch (e) {
      if (seq !== _reqSeq) return;
      if (isCancelledErr(e)) return;
      if (e && e.limitReached) {
        renderLimit({ used: e.used, limit: e.limit });
        return;
      }
      renderError(e && e.message ? e.message : String(e), { isRecognize: true, onRetry: () => runRecognize(shot) });
    }
  }

  function closePanel() {
    _reqSeq++;
    clearExplainStreamTimer();
    clearFollowupStreamTimer();
    setAskBusy(false);
    const A = window.AIAssistant;
    if (A) A.abort();
    const screen = document.getElementById('ai-screen');
    if (!screen) return;
    if (screen.contains(document.activeElement)) {
      if (_panelReturnFocus?.isConnected) _panelReturnFocus.focus({ preventScroll: true });
      else document.activeElement.blur();
    }
    _panelReturnFocus = null;
    if (_panelCloseTimer) { clearTimeout(_panelCloseTimer); _panelCloseTimer = null; }
    screen.classList.remove('open');
    screen.classList.add('ai-hiding');
    _panelCloseTimer = setTimeout(() => {
      _panelCloseTimer = null;
      if (!screen.classList.contains('open')) {
        screen.style.display = 'none';
        screen.classList.remove('ai-hiding');
      }
    }, 320);
  }

  function renderIntro() {
    _panelView = 'intro';
    _lastResult = null;
    _partialExplanation = null;
    _followupHistory = [];
    clearFollowupStreamTimer();
    setAskBusy(false);
    if (!_currentCtx && window.AIContext) {
      const ctx = window.AIContext.build();
      if (ctx && !ctx.error && !ctx.blocked) _currentCtx = ctx;
    }
    updateContextBanner();
    setAskFooterVisible(Boolean(window.AIAssistant && window.AIAssistant.configured()));
    const body = bodyEl();
    if (!body) return;
    body.innerHTML = `
      <div class="ai-intro">
        <div class="ai-intro-ic"><svg class="ic"><use href="#i-spark"></use></svg></div>
        <p>输入你对这道题的疑问，或选择上方的讲解深度。</p>
      </div>`;
  }

  function renderBlockedExam() {
    _panelView = 'blocked';
    _lastResult = null;
    setAskFooterVisible(false);
    const body = bodyEl();
    if (!body) return;
    body.innerHTML = `
      <div class="ai-intro"><div class="ai-intro-ic"><svg class="ic" aria-hidden="true"><use href="#i-clock"></use></svg></div>
      <p>模考进行中 AI 已禁用。<br>交卷回顾解析时可正常使用。</p></div>`;
  }

  const FALLBACK_EN_STOPWORDS = new Set([
    'which', 'what', 'where', 'when', 'should', 'would', 'could', 'about',
    'their', 'there', 'these', 'those', 'following', 'correct', 'incorrect',
    'after', 'before', 'between', 'under', 'through', 'during', 'without',
    'within', 'while', 'where', 'whose', 'shall', 'other', 'above', 'below',
    'using', 'given', 'based', 'cause', 'means', 'often', 'every', 'still',
    'first', 'second', 'third', 'false', 'true', 'none', 'both', 'most', 'more'
  ]);

  function clipText(str, maxLen) {
    const s = String(str == null ? '' : str).trim();
    if (!s || s.length <= maxLen) return s;
    return s.slice(0, maxLen).trim() + '…';
  }

  function plainText(raw) {
    const s = String(raw == null ? '' : raw);
    if (window.AIPrompts && typeof window.AIPrompts.stripHtml === 'function') {
      return String(window.AIPrompts.stripHtml(s) || '').trim();
    }
    return s.replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function formatWrongCause(raw) {
    if (!raw) return '';
    if (typeof raw === 'string') return raw.trim();
    if (typeof raw === 'object') {
      return String(raw.label || raw.name || raw.text || raw.tag || raw.reason || '').trim();
    }
    return String(raw).trim();
  }

  function extractFallbackTerms(ctx, app) {
    if (!window.MARINE_DICT || !app || typeof app.lookupMarineDict !== 'function') return [];
    const pieces = [plainText(ctx.stem || '')];
    if (Array.isArray(ctx.options)) {
      ctx.options.forEach(o => pieces.push(plainText(o && o.text || '')));
    }
    const hay = pieces.join(' ');
    const matches = hay.match(/[A-Za-z][A-Za-z-]{3,23}/g);
    if (!matches || !matches.length) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < matches.length; i++) {
      const raw = matches[i].replace(/^-+|-+$/g, '');
      const key = raw.toLowerCase();
      if (key.length < 4 || FALLBACK_EN_STOPWORDS.has(key) || seen.has(key)) continue;
      seen.add(key);
      let res = null;
      try { res = app.lookupMarineDict(raw); } catch (_) { res = null; }
      if (!res) continue;
      const entry = res.main || (Array.isArray(res.parts) ? res.parts[0] : null);
      if (!entry) continue;
      let meaning = '';
      if (typeof app.composeDictMeaning === 'function') {
        try { meaning = String(app.composeDictMeaning(entry, 2) || '').replace(/\s*\n\s*/g, '；'); } catch (_) { meaning = ''; }
      }
      if (!meaning) {
        meaning = String(entry.marine || entry.m || entry.cn || entry.meaning || '').trim();
      }
      if (!meaning) continue;
      out.push({
        word: raw,
        meaning: clipText(meaning, 64),
        isMarine: Boolean(entry.marine || entry.m)
      });
    }
    out.sort((a, b) => Number(b.isMarine) - Number(a.isMarine));
    return out.slice(0, 5);
  }

  /**
   * 聚合当前题目可离线展示的本地参考锦囊（严格遵循未作答防剧透规则）。
   * 模考进行中、外部识题或无可用上下文时返回 null。
   */
  function buildLocalFallbackData(ctxInput) {
    try {
      const ctx = ctxInput || _currentCtx || (window.AIContext && typeof window.AIContext.build === 'function' ? window.AIContext.build() : null);
      if (!ctx || ctx.blocked || ctx.error || ctx.external) return null;

      const app = window.app || null;
      let bank = null;
      let q = null;
      if (app) {
        try { bank = typeof app.getCurrentBank === 'function' ? app.getCurrentBank() : null; } catch (_) { bank = null; }
        if (bank && Array.isArray(bank.questions) && ctx.questionId != null) {
          q = bank.questions.find(item => item && String(item.id) === String(ctx.questionId)) || null;
        }
        if (!q && typeof app.getCurrentQuestion === 'function') {
          try { q = app.getCurrentQuestion(); } catch (_) { q = null; }
        }
      }

      const canReveal = Boolean(ctx.answered);
      const qId = q && q.id != null ? q.id : ctx.questionId;

      let wrongCount = Number(ctx.wrongCount) || 0;
      if (!wrongCount && app && qId != null && typeof app.getQuestionWrongCount === 'function') {
        try { wrongCount = Number(app.getQuestionWrongCount(qId)) || 0; } catch (_) {}
      }
      const wrongCause = formatWrongCause(ctx.wrongCause || (app && qId != null && typeof app.getQuestionCause === 'function' ? app.getQuestionCause(qId) : ''));

      let rawNote = null;
      if (app && qId != null) {
        const bId = bank && bank.id != null ? bank.id : ctx.bankId;
        if (app.userNotesMap && bId != null && app.userNotesMap[bId] && app.userNotesMap[bId][qId] != null) {
          rawNote = app.userNotesMap[bId][qId];
        } else if (typeof app.getQuestionNote === 'function') {
          try { rawNote = app.getQuestionNote(qId); } catch (_) { rawNote = null; }
        }
      }
      const noteStr = rawNote && typeof rawNote === 'object' ? rawNote.text : rawNote;
      const noteText = clipText(noteStr, 360);

      const correctAnswer = canReveal ? String(ctx.correctAnswer || (q && q.answer) || '').trim() : '';
      const analysis = canReveal ? clipText(plainText(ctx.analysis || (q && q.analysis) || ''), 480) : '';

      let twin = null;
      if (canReveal && app && q && bank && typeof app.findTwinQuestion === 'function') {
        try {
          const hit = app.findTwinQuestion(q, bank);
          if (hit && hit.q && String(hit.q.id) !== String(q.id)) {
            const twinQ = hit.q;
            const twinStem = clipText(
              typeof app.cleanStemForTwin === 'function' ? app.cleanStemForTwin(twinQ.question) : plainText(twinQ.question),
              160
            );
            let focusA = '';
            let focusB = '';
            if (typeof app.diffStemTexts === 'function') {
              const diff = app.diffStemTexts(q.question, twinQ.question);
              if (diff) {
                focusA = clipText(plainText(diff.focusA || ''), 28);
                focusB = clipText(plainText(diff.focusB || ''), 28);
              }
            }
            const twinAnswer = clipText(
              typeof app.getOptionFullText === 'function'
                ? app.getOptionFullText(twinQ, twinQ.answer)
                : String(twinQ.answer || ''),
              80
            );
            twin = {
              id: String(twinQ.id),
              stem: twinStem,
              focusA,
              focusB,
              answer: twinAnswer,
              score: Number(hit.score) || 0
            };
          }
        } catch (_) { twin = null; }
      }

      const terms = extractFallbackTerms(ctx, app);

      const hasAny = wrongCount > 0 || Boolean(wrongCause) || Boolean(noteText)
        || Boolean(correctAnswer) || Boolean(analysis) || Boolean(twin) || terms.length > 0;
      if (!hasAny) return null;

      return {
        canReveal,
        wrongCount,
        wrongCause,
        noteText,
        correctAnswer,
        analysis,
        twin,
        terms
      };
    } catch (_) {
      return null;
    }
  }

  function appendLocalFallback(body, ctxInput) {
    if (!body) return;
    const data = buildLocalFallbackData(ctxInput);
    if (!data) return;

    const app = window.app || null;
    const canJumpTwin = Boolean(app && (typeof app.visitQuestion === 'function' || typeof app.jumpToQuestionById === 'function'));
    const canSpeak = Boolean(app && (typeof app.speakText === 'function' || typeof app.speakWord === 'function'));

    const parts = [];
    parts.push(
      '<div class="ai-local-fb-head">' +
        '<div class="ai-local-fb-title">本地参考锦囊</div>' +
        '<div class="ai-local-fb-sub">离线可用 · 不消耗 AI 额度</div>' +
      '</div>'
    );
    if (!data.canReveal) {
      parts.push('<div class="ai-local-fb-guard">本题尚未作答，暂不显示原解析、参考答案与孪生题答案；作答后自动解锁。</div>');
    }

    if (data.wrongCount > 0 || data.wrongCause) {
      const bits = [];
      if (data.wrongCount > 0) bits.push(`本题累计做错 ${esc(data.wrongCount)} 次`);
      if (data.wrongCause) bits.push(`历史错因：${esc(data.wrongCause)}`);
      parts.push(`<div class="ai-local-fb-alert">${bits.join(' · ')}</div>`);
    }

    if (data.canReveal && (data.correctAnswer || data.analysis)) {
      parts.push(
        '<div class="ai-card ai-local-fb-card">' +
          '<div class="ai-local-fb-card-head">' +
            '<span>题库参考解析</span>' +
            (data.correctAnswer ? `<span class="ai-local-fb-badge">答案 ${esc(data.correctAnswer)}</span>` : '') +
          '</div>' +
          (data.analysis ? `<div class="ai-local-fb-text">${esc(data.analysis)}</div>` : '') +
        '</div>'
      );
    }

    if (data.canReveal && data.twin) {
      const diffLine = (data.twin.focusA || data.twin.focusB)
        ? `<div class="ai-local-fb-diff">易混词眼：<b>${esc(data.twin.focusA || '—')}</b> vs <b>${esc(data.twin.focusB || '—')}</b></div>`
        : '';
      parts.push(
        '<div class="ai-card ai-local-fb-card">' +
          '<div class="ai-local-fb-card-head">' +
            '<span>易混淆孪生题对照</span>' +
            (canJumpTwin ? `<button type="button" class="ai-btn ai-local-fb-jump" data-ai-twin-id="${esc(data.twin.id)}">跳转对比</button>` : '') +
          '</div>' +
          diffLine +
          `<div class="ai-local-fb-text">${esc(data.twin.stem)}</div>` +
          (data.twin.answer ? `<div class="ai-local-fb-meta">孪生正解：${esc(data.twin.answer)}</div>` : '') +
        '</div>'
      );
    }

    if (data.noteText) {
      parts.push(
        '<div class="ai-card ai-local-fb-card">' +
          '<div class="ai-local-fb-card-head"><span>我的历史笔记</span></div>' +
          `<div class="ai-local-fb-text">${esc(data.noteText)}</div>` +
        '</div>'
      );
    }

    if (data.terms.length > 0) {
      const chips = data.terms.map(t =>
        `<button type="button" class="ai-local-fb-term" data-ai-term="${esc(t.word)}"${canSpeak ? '' : ' disabled'}>` +
          `<b>${esc(t.word)}</b><span>${esc(t.meaning)}</span>` +
        '</button>'
      ).join('');
      parts.push(
        '<div class="ai-card ai-local-fb-card">' +
          '<div class="ai-local-fb-card-head"><span>术语词典快查</span></div>' +
          `<div class="ai-local-fb-terms">${chips}</div>` +
        '</div>'
      );
    }

    const sec = document.createElement('section');
    sec.className = 'ai-local-fallback';
    sec.id = 'ai-local-fallback';
    sec.setAttribute('aria-label', '本地离线参考锦囊');
    sec.innerHTML = parts.join('');
    body.appendChild(sec);

    const jumpBtn = sec.querySelector ? sec.querySelector('[data-ai-twin-id]') : null;
    if (jumpBtn && canJumpTwin) {
      jumpBtn.addEventListener('click', () => {
        const twinId = jumpBtn.getAttribute('data-ai-twin-id');
        if (!twinId) return;
        closePanel();
        if (typeof app.visitQuestion === 'function') app.visitQuestion(twinId);
        else if (typeof app.jumpToQuestionById === 'function') app.jumpToQuestionById(twinId);
      });
    }
    if (canSpeak && sec.querySelectorAll) {
      sec.querySelectorAll('[data-ai-term]').forEach(btn => {
        btn.addEventListener('click', () => {
          const word = btn.getAttribute('data-ai-term');
          if (!word) return;
          if (typeof app.speakText === 'function') app.speakText(word);
          else if (typeof app.speakWord === 'function') app.speakWord(word);
        });
      });
    }
  }

  function renderUnconfigured() {
    _panelView = 'unconfigured';
    _lastResult = null;
    setAskFooterVisible(false);
    const body = bodyEl();
    if (!body) return;
    body.innerHTML = `
      <div class="ai-intro"><div class="ai-intro-ic"><svg class="ic" aria-hidden="true"><use href="#i-settings"></use></svg></div>
        <p>还没有配置外接 AI API。<br>支持 OpenAI 兼容接口（GLM / OpenAI / 硅基流动等）。</p>
        <button class="ai-btn ai-btn-primary" id="ai-goto-settings">去配置 API</button>
      </div>`;
    const g = document.getElementById('ai-goto-settings');
    if (g) g.addEventListener('click', () => window.AIAssistant.openSettings({ fromEntry: true }));
    appendLocalFallback(body, _currentCtx);
  }

  function renderLimit(p) {
    _panelView = 'limit';
    _lastResult = null;
    setAskFooterVisible(false);
    const body = bodyEl();
    if (!body) return;
    body.innerHTML = `
      <div class="ai-intro"><div class="ai-intro-ic"><svg class="ic" aria-hidden="true"><use href="#i-info"></use></svg></div>
      <p>已达今日上限（${p.used}/${p.limit}）。<br>可在 设置 → AI 助教 调整，或明天再来（缓存结果不限次）。</p></div>`;
    appendLocalFallback(body, _currentCtx);
  }

  function renderError(msg, preset) {
    _panelView = 'error';
    _errorFromRecognize = Boolean(preset && preset.isRecognize);
    _lastResult = null;
    _partialExplanation = null;
    setAskFooterVisible(Boolean(_currentCtx && !_currentCtx.blocked && !(preset && preset.isRecognize) && window.AIAssistant && window.AIAssistant.configured()));
    const body = bodyEl();
    if (!body) return;
    body._streamSkel = null;
    body.innerHTML = `
      <div class="ai-error-box">
        <div class="ai-error-title">${preset && preset.stopped ? '已停止生成' : '本次生成未完成'}</div>
        <div class="ai-error-msg">${esc(msg)}</div>
        <div class="ai-error-actions">
          <button class="ai-btn" id="ai-retry-btn">重试</button>
          <button class="ai-btn" id="ai-err-settings">检查 AI 设置</button>
        </div>
      </div>`;
    let hasPartial = false;
    // 中断时保留已收到的正文，半截 JSON 仅作为预览，不能当完整结果存缓存。
    if (preset && preset.partialText && window.AIClient) {
      const preview = window.AIClient.extractStreamingJsonPreview(preset.partialText);
      const html = preview.isFreeText
        ? `<div class="ai-card"><div class="ai-section-body">${miniMd(preview.text)}</div></div>`
        : buildStructuredCardsHtml(preview.data, _currentCtx).join('');
      if (html) {
        hasPartial = true;
        _partialExplanation = Object.assign({}, preview.isFreeText ? { summary: preview.text } : preview.data, { incomplete: true });
        const partial = document.createElement('div');
        partial.className = 'ai-partial-result';
        partial.innerHTML = '<div class="ai-cache-note">以下为已收到的部分内容，生成尚未完成。</div>' + html;
        body.appendChild(partial);
      }
    }
    if (!(preset && preset.isRecognize) && !hasPartial) {
      appendLocalFallback(body, _currentCtx);
    }
    const r = document.getElementById('ai-retry-btn');
    if (r) r.addEventListener('click', () => {
      if (preset && typeof preset.onRetry === 'function') preset.onRetry();
      else if (_currentCtx) runExplain(_currentMode, { ctx: _currentCtx });
      else if (window.AIAssistant) window.AIAssistant.onEntryClick();
    });
    const s = document.getElementById('ai-err-settings');
    if (s) s.addEventListener('click', () => window.AIAssistant.openSettings());
  }

  function renderLoading(mode) {
    _panelView = 'loading';
    _lastResult = null;
    _partialExplanation = null;
    setAskFooterVisible(false);
    const body = bodyEl();
    if (!body) return;
    body.innerHTML = `
      <div class="ai-loading">
        <div class="ai-thinking-pill">
          <svg class="ai-star-spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
          </svg>
          <span id="ai-load-progress" class="ai-shimmer-label" role="status">正在连接模型…</span>
        </div>
        <div class="abyss-skel-group" aria-hidden="true">
          <span class="abyss-skel-line is-title is-refined"></span>
          <span class="abyss-skel-line is-refined"></span>
          <span class="abyss-skel-line is-short is-refined"></span>
        </div>
        <button class="ai-btn ai-btn-ghost" id="ai-cancel-btn">取消</button>
      </div>`;
    const c = document.getElementById('ai-cancel-btn');
    const seq = _reqSeq;
    if (c) c.addEventListener('click', () => {
      if (seq !== _reqSeq || _panelView !== 'loading') return;
      _reqSeq++;
      clearExplainStreamTimer();
      window.AIAssistant.abort();
      renderIntro();
      document.getElementById('ai-close-btn')?.focus?.({ preventScroll: true });
    });
  }

