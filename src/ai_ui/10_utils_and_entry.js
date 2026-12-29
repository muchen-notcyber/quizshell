// [分片→ai/ai_ui.js] 基础工具、流式定时器与题卡 AI 入口挂接｜只改分片；改完 npm run build:parts
// ==========================================================================
// AI 助教 · UI 层：精讲面板渲染 + 题目卡片入口按钮 + 追问 + 反馈
// 面板为全屏 ai-screen（index.html 静态骨架），本文件只负责填充与交互
// ==========================================================================
(function () {
  'use strict';

  const MODE_LABEL = { quick: '速览', standard: '精讲', deep: '深挖' };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function asText(v) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return v.map(asText).filter(Boolean).join('；');
    if (typeof v === 'object') {
      const parts = [v.title, v.name, v.label, v.text, v.summary, v.reason, v.detail, v.content]
        .map(x => (typeof x === 'string' || typeof x === 'number') ? String(x).trim() : '')
        .filter(Boolean);
      if (parts.length) return parts.join('：');
      try { return JSON.stringify(v); } catch (e) { return ''; }
    }
    return String(v);
  }

  function asList(v) {
    if (Array.isArray(v)) return v.map(asText).map(s => s.trim()).filter(Boolean);
    if (typeof v === 'string') {
      const t = v.trim();
      if (!t) return [];
      return t.split(/\r?\n+/).map(s => s.replace(/^\s*[-•\d.、]+\s*/, '').trim()).filter(Boolean);
    }
    return [];
  }

  function normalizeConfidence(v) {
    if (v == null || v === '') return null;
    const n = typeof v === 'string' ? parseFloat(v.replace('%', '').trim()) : Number(v);
    if (!Number.isFinite(n)) return null;
    const pct = (n >= 0 && n <= 1) ? n * 100 : n;
    return Math.max(0, Math.min(100, Math.round(pct)));
  }

  function isCancelledErr(e) {
    return Boolean(e && (e.name === 'AbortError' || e.isAborted === true || /取消/.test(String(e.message || ''))));
  }

  function normAnswerKeys(val, opts) {
    const isJudge = Boolean(opts && opts.isJudge);
    if (Array.isArray(val)) {
      const mapped = val.map(v => normAnswerKeys(v, opts)).filter(Boolean);
      if (!mapped.length) return '';
      if (mapped.every(x => /^[A-H]+$/.test(x))) {
        return Array.from(new Set(mapped.join('').split(''))).sort().join('');
      }
      return Array.from(new Set(mapped)).join('');
    }
    const s = String(val == null ? '' : val).trim().toUpperCase();
    if (!s) return '';
    if (/^(对|正确|√|TRUE|是)$/.test(s) || (isJudge && s === 'T')) return '正确';
    if (/^(错|错误|×|✕|FALSE|否)$/.test(s) || (isJudge && s === 'F')) return '错误';
    const stripped = s.replace(/^(?:正确答案|标准答案|参考答案|答案)\s*[:：]?\s*/, '').trim();
    if (/^[A-H](?:[\s,，、;；+/&|]*[A-H])*$/.test(stripped)) {
      const letters = stripped.match(/[A-H]/g) || [];
      return Array.from(new Set(letters)).sort().join('');
    }
    const pref = stripped.match(/^(?:选项\s*|OPTION\s+)?([A-H])(?:[\s.、．:：\-）)]|$)/);
    if (pref) return pref[1];
    return stripped.replace(/[\s,，、;；.。]+/g, '');
  }

  // 轻量文本格式化：标准数学公式 / 加粗 / 列表 / 换行（精讲与追问回答共用）
  function miniMd(s) {
    const hasMath = typeof extractMathTokens === 'function' && typeof restoreMathTokens === 'function';
    const extracted = hasMath ? extractMathTokens(asText(s)) : { text: asText(s), tokens: [] };
    let t = esc(extracted.text);
    t = t.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
    t = t.split('\n').map(line => {
      if (hasMath && /^@@AIMATHB\d+@@$/.test(line.trim())) return line.trim();
      const m = line.match(/^\s*[-•]\s+(.*)$/);
      return m ? `<div class="ai-li">• ${m[1]}</div>` : (line ? `<div>${line}</div>` : '<div>&nbsp;</div>');
    }).join('');
    return hasMath ? restoreMathTokens(t, extracted.tokens) : t;
  }

  let _currentCtx = null;
  let _currentMode = 'standard';
  let _lastResult = null; // { json, raw, fromCache, cachedAt }
  let _partialExplanation = null;
  let _followupHistory = []; // 内存级原始追问记录：[{ question, answer }]，完整保留换行与段落
  let _panelView = 'intro'; // intro | loading | streaming | result | error | limit | unconfigured | blocked | sourcePicker | recognizing | recognizeEditor

  function truncateLabel(text, maxLen) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
  }
  let _errorFromRecognize = false;
  let _reqSeq = 0;
  let _variantSeq = 0;
  let _followupBusy = false;
  let _panelCloseTimer = null;
  let _panelReturnFocus = null;
  let _explainStreamTimer = null;
  let _explainWaitTimer = null;
  let _followupStreamTimer = null;
  let _shellBound = false;

  function clearExplainStreamTimer() {
    if (_explainStreamTimer) { clearTimeout(_explainStreamTimer); _explainStreamTimer = null; }
    if (_explainWaitTimer) { clearTimeout(_explainWaitTimer); _explainWaitTimer = null; }
  }

  function updateContextBanner() {
    const banner = document.getElementById('ai-context-banner');
    if (!banner) return;
    const ctx = _currentCtx;
    if (!ctx || ctx.error || ctx.blocked) { banner.style.display = 'none'; return; }
    const stem = window.AIPrompts ? window.AIPrompts.stripHtml(ctx.stem || '') : ctx.stem;
    banner.style.display = '';
    banner.innerHTML = `<details class="ai-question-details"><summary><span class="ai-context-label">${ctx.external ? '识别的题目' : (ctx.answered ? '本题讲解' : '解题引导')}</span>` +
      `<span class="ai-context-stem">${esc(truncateLabel(stem, 140) || '当前题目')}</span><span class="ai-context-toggle">查看题目</span></summary>` +
      `<div class="ai-question-full"><p>${esc(stem)}</p>${(ctx.options || []).map(option => `<div><b>${esc(option.key)}.</b> ${esc(window.AIPrompts ? window.AIPrompts.stripHtml(option.text || '') : option.text)}</div>`).join('')}` +
      `${!ctx.answered && !ctx.external ? '<p class="ai-question-state">尚未作答，只提供思考提示。</p>' : ''}</div></details>`;
  }

  function clearFollowupStreamTimer() {
    if (_followupStreamTimer) { clearTimeout(_followupStreamTimer); _followupStreamTimer = null; }
  }

  function setAskFooterVisible(visible) {
    const footer = document.getElementById('ai-ask-footer');
    if (footer) footer.style.display = visible ? '' : 'none';
  }

  function setAskBusy(busy) {
    _followupBusy = Boolean(busy);
    const btn = document.getElementById('ai-ask-btn');
    if (btn) {
      btn.disabled = _followupBusy;
      btn.textContent = _followupBusy ? '回答中…' : '发送';
    }
  }

  function stripThinkForDisplay(s) {
    if (window.AIClient && typeof window.AIClient.stripThinkTags === 'function') {
      return window.AIClient.stripThinkTags(s);
    }
    let t = String(s == null ? '' : s);
    t = t.replace(/<(?:think|thinking|thought)>[\s\S]*?<\/(?:think|thinking|thought)>/gi, '');
    const idx = t.search(/<(?:think|thinking|thought)>/i);
    if (idx !== -1) t = t.slice(0, idx);
    return t.trim();
  }

  function normalizeAiAnswerSet(aiKeys, ctx) {
    if (!aiKeys || !aiKeys.length) return '';
    const isJudge = Boolean(ctx && ctx.type === 'judge');
    // 判断题 / 中文正误答案保持完整词义，禁止按单字 split().sort() 把“错误”拆排成“误错”
    const allSingleAscii = aiKeys.every(k => /^[A-Z]+$/.test(k));
    if (allSingleAscii) {
      const joined = Array.from(new Set(aiKeys.join('').split(''))).sort().join('');
      // 若题库答案是“正确/错误”而选项是 A.正确 / B.错误，则按选项文本映射后再比对
      const ctxNorm = normAnswerKeys(ctx && ctx.correctAnswer, { isJudge });
      if ((ctxNorm === '正确' || ctxNorm === '错误') && joined.length === 1 && ctx && Array.isArray(ctx.options)) {
        const matchedOpt = ctx.options.find(o => normAnswerKeys(o.key, { isJudge }) === joined);
        if (matchedOpt) {
          const optTxtNorm = normAnswerKeys(window.AIPrompts ? window.AIPrompts.stripHtml(matchedOpt.text) : matchedOpt.text, { isJudge: true });
          if (optTxtNorm === '正确' || optTxtNorm === '错误') return optTxtNorm;
        }
      }
      return joined;
    }
    return Array.from(new Set(aiKeys)).join('');
  }

  function safeImgSrc(u) {
    const s = String(u || '');
    return /^data:image\/[a-zA-Z0-9+.-]+;base64,/.test(s) ? s : '';
  }

  function entryTitle(A) {
    return `打开本题 AI 讲解 · 今日已用 ${A.usageToday()} / ${A.cfg.dailyLimit} 次`;
  }

  function refreshEntry() {
    const A = window.AIAssistant;
    if (!A) return;
    const ready = A.configured();
    document.querySelectorAll('.ai-entry-row').forEach(row => {
      row.hidden = !ready && !row.closest?.('#practice-reading-actions');
      row.querySelector('.ai-entry-btn').title = ready ? entryTitle(A) : '设置 AI 后可追问本题';
    });
  }

  // 收起详细解析后，伴读栏操作区的 AI 入口仍可使用。
  function attachEntry(q, container) {
    const A = window.AIAssistant;
    if (!A || !container) return;
    const panel = typeof container.closest === 'function' ? container.closest('.analysis-panel') : null;
    const section = typeof container.closest === 'function' ? container.closest('.analysis-content') : null;
    const topSlot = panel && panel.querySelector('#analysis-ai-entry-slot');
    const header = section && section.querySelector('.analysis-label-row');
    if (panel || section) {
      (panel || section || container).querySelectorAll('.ai-entry-row').forEach(el => el.remove());
      (section || container).querySelectorAll('.ai-deep-card').forEach(el => el.remove());
    } else {
      container.querySelectorAll('.ai-entry-row, .ai-deep-card').forEach(el => el.remove());
    }
    const ready = A.configured();
    const row = document.createElement('div');
    row.className = 'ai-entry-row';
    const inReadingDesk = Boolean(topSlot?.closest?.('#practice-reading-actions'));
    row.hidden = !ready && !inReadingDesk;
    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'ai-entry-btn';
    main.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-spark"></use></svg><span>问 AI</span>';
    if (inReadingDesk) main.querySelector('span').textContent = 'AI 深度追问';
    main.title = ready ? entryTitle(A) : '设置 AI 后可追问本题';
    main.addEventListener('click', event => { event.stopPropagation(); A.onEntryClick(); });
    row.appendChild(main);
    if (topSlot) topSlot.appendChild(row);
    else if (header) header.insertBefore(row, header.querySelector('.analysis-collapse-toggle-btn'));
    else container.insertBefore(row, container.firstChild);
    const insertSupplement = deep => container.insertBefore(deep, container.querySelector('.analysis-note-card, .analysis-note-empty-card'));
    // 本地离线精讲包内容（无需联网）：同时支持纯文本与结构化对象格式
    if (q && typeof q.deepAnalysis === 'string' && q.deepAnalysis.trim()) {
      const deep = document.createElement('div');
      deep.className = 'ai-card ai-deep-card';
      deep.innerHTML = `<div class="ai-card-label">离线补充讲解 · 来源及版本待核</div><div class="ai-section-body">${miniMd(q.deepAnalysis)}</div>`;
      insertSupplement(deep);
    } else if (q && q.deepAnalysis && typeof q.deepAnalysis === 'object' && !Array.isArray(q.deepAnalysis)) {
      const app = window.app;
      const isExamReview = Boolean(app && app.examSession && app.examSession.view === 'review');
      const view = (app && typeof app.getQuestionDisplayView === 'function')
        ? app.getQuestionDisplayView(q, isExamReview ? { mode: 'exam' } : undefined)
        : null;
      let deepObj = q.deepAnalysis;
      if (view && view.shuffled && view.origToDisplay && Array.isArray(deepObj.optionAnalysis)) {
        deepObj = Object.assign({}, deepObj, {
          optionAnalysis: deepObj.optionAnalysis.map(item => {
            if (!item || typeof item !== 'object') return item;
            const origK = String(item.key || '').trim().toUpperCase();
            const mappedK = view.origToDisplay[origK] || item.key;
            return Object.assign({}, item, { key: mappedK });
          })
        });
      }
      const cards = buildStructuredCardsHtml(deepObj, {
        answered: true,
        type: q.type || 'single',
        correctAnswer: (view && view.displayAnswer != null) ? String(view.displayAnswer) : String(q.answer != null ? q.answer : '')
      }, null);
      if (cards.length) {
        const deep = document.createElement('div');
        deep.className = 'ai-card ai-deep-card';
        deep.innerHTML = `<div class="ai-card-label">离线补充讲解 · 来源及版本待核</div><div class="ai-deep-cards">${cards.join('')}</div>`;
        insertSupplement(deep);
      }
    }
  }

