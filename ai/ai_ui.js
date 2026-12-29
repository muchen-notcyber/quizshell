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

// [分片→ai/ai_ui.js] 离线标准数学公式（LaTeX）解析与 HTML/CSS 排版引擎｜只改分片；改完 npm run build:parts
  // ============ 离线零依赖标准数学公式（LaTeX）渲染器 ============
  const MATH_GREEK_SYMBOLS = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ',
    rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
    phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω'
  };

  const MATH_OP_SYMBOLS = {
    times: '×', div: '÷', cdot: '·', pm: '±', mp: '∓', ast: '∗', star: '⋆',
    leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠',
    approx: '≈', sim: '∼', simeq: '≃', equiv: '≡', propto: '∝',
    ll: '≪', gg: '≫', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆',
    supset: '⊃', supseteq: '⊇', cup: '∪', cap: '∩', forall: '∀', exists: '∃',
    to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐',
    leftrightarrow: '↔', Leftrightarrow: '⇔', iff: '⇔', implies: '⇒', mapsto: '↦'
  };

  const MATH_PLAIN_SYMBOLS = {
    infty: '∞', partial: '∂', nabla: '∇', therefore: '∴', because: '∵',
    circ: '°', degree: '°', prime: '′', angle: '∠', perp: '⊥', parallel: '∥',
    triangle: '△', ellipsis: '…', ldots: '…', cdots: '⋯', dots: '…', vdots: '⋮',
    emptyset: '∅', varnothing: '∅', mid: '|', vert: '|', Vert: '‖',
    sum: '∑', prod: '∏', int: '∫', iint: '∬', oint: '∮',
    langle: '⟨', rangle: '⟩', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋',
    bullet: '•'
  };

  const MATH_FUNC_NAMES = new Set([
    'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
    'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
    'log', 'ln', 'lg', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'arg', 'det', 'mod', 'deg'
  ]);

  const MATH_BIG_OPS = new Set(['sum', 'prod', 'int', 'iint', 'oint']);

  const MATH_DELIM_MAP = {
    '(': '(', ')': ')', '[': '[', ']': ']',
    '{': '{', '}': '}', '\\{': '{', '\\}': '}',
    '|': '|', '\\|': '‖', '\\vert': '|', '\\Vert': '‖',
    '\\langle': '⟨', '\\rangle': '⟩',
    '\\lceil': '⌈', '\\rceil': '⌉',
    '\\lfloor': '⌊', '\\rfloor': '⌋',
    '.': ''
  };

  /**
   * 还原公式内部可能被 JSON 解析误转义的控制字符。
   *
   * 参数:
   *   tex: 原始公式文本
   * 返回:
   *   清理并还原反斜杠命令后的公式文本
   */
  function healFormulaControlChars(tex) {
    return String(tex == null ? '' : tex)
      .replace(/\x0C(?=(?:rac|orall)\b)/g, '\\f')
      .replace(/\x08(?=(?:eta|ar|inom|oldsymbol|ullet|ecause|ig[glmr]?)\b)/g, '\\b')
      .replace(/\x0D(?=(?:ho|ight|angle|ceil|floor|ightarrow)\b)/g, '\\r')
      .replace(/\x09(?=(?:imes|ext|heta|au|an|frac|ilde|riangle|herefore)\b|o(?![a-zA-Z]))/g, '\\t')
      .replace(/\n(?=(?:eq|abla)\b|u(?![a-zA-Z]))/g, '\\n');
  }

  /**
   * 跳过空白字符。
   */
  function skipMathSpaces(src, pos) {
    while (pos < src.length && /\s/.test(src[pos])) pos++;
    return pos;
  }

  /**
   * 读取一个 LaTeX 参数组（`{...}` 或单个 `\command` 或单个字符）。
   *
   * 参数:
   *   src: LaTeX 字符串
   *   pos: 起始下标
   * 返回:
   *   { content: 参数内容字符串, next: 结束后的下标 }
   */
  function readMathGroup(src, pos) {
    pos = skipMathSpaces(src, pos);
    if (pos >= src.length) return { content: '', next: pos };
    if (src[pos] === '{') {
      let depth = 0;
      const start = pos + 1;
      for (let i = pos; i < src.length; i++) {
        if (src[i] === '\\' && i + 1 < src.length) { i++; continue; }
        if (src[i] === '{') depth++;
        else if (src[i] === '}') {
          depth--;
          if (depth === 0) return { content: src.slice(start, i), next: i + 1 };
        }
      }
      return { content: src.slice(start), next: src.length };
    }
    if (src[pos] === '\\') {
      const m = src.slice(pos).match(/^\\([a-zA-Z]+|[^a-zA-Z])/);
      if (m) return { content: m[0], next: pos + m[0].length };
      return { content: '\\', next: pos + 1 };
    }
    return { content: src[pos], next: pos + 1 };
  }

  /**
   * 读取可选方括号参数（如 `\sqrt[3]{8}` 中的 `3`）。
   */
  function readMathOptionalBracket(src, pos) {
    const start = skipMathSpaces(src, pos);
    if (src[start] !== '[') return null;
    let depth = 0;
    for (let i = start; i < src.length; i++) {
      if (src[i] === '\\' && i + 1 < src.length) { i++; continue; }
      if (src[i] === '[') depth++;
      else if (src[i] === ']') {
        depth--;
        if (depth === 0) return { content: src.slice(start + 1, i), next: i + 1 };
      }
    }
    return null;
  }

  /**
   * 读取定界符（配合 `\left` / `\right` / `\big` 等）。
   */
  function readMathDelim(src, pos) {
    pos = skipMathSpaces(src, pos);
    if (pos >= src.length) return { delim: '', next: pos };
    if (src[pos] === '\\') {
      const m = src.slice(pos).match(/^\\([a-zA-Z]+|[{|}[\]])/);
      if (m) {
        const raw = m[0];
        return { delim: Object.prototype.hasOwnProperty.call(MATH_DELIM_MAP, raw) ? MATH_DELIM_MAP[raw] : m[1], next: pos + raw.length };
      }
    }
    const ch = src[pos];
    return { delim: Object.prototype.hasOwnProperty.call(MATH_DELIM_MAP, ch) ? MATH_DELIM_MAP[ch] : ch, next: pos + 1 };
  }

  /**
   * 查找匹配的 `\right` 定界符位置（处理嵌套 `\left...\right`）。
   */
  function findMatchingRight(src, pos) {
    let depth = 1;
    let i = pos;
    while (i < src.length) {
      if (src[i] === '\\') {
        const m = src.slice(i).match(/^\\(left|right)(?![a-zA-Z])/);
        if (m) {
          depth += m[1] === 'left' ? 1 : -1;
          if (depth === 0) return { innerEnd: i, rightPos: i + m[0].length };
          i += m[0].length;
          continue;
        }
        i += 2;
        continue;
      }
      i++;
    }
    return null;
  }

  /**
   * 按顶层 `\\` 拆分多行环境（忽略嵌套环境里的 `\\`）。
   */
  function splitEnvRows(src) {
    const rows = [];
    let cur = '';
    let braceDepth = 0;
    let envDepth = 0;
    for (let i = 0; i < src.length; i++) {
      if (src[i] === '\\') {
        const envOpen = src.slice(i).match(/^\\begin\{[^}]+\}/);
        if (envOpen) { envDepth++; cur += envOpen[0]; i += envOpen[0].length - 1; continue; }
        const envClose = src.slice(i).match(/^\\end\{[^}]+\}/);
        if (envClose) { envDepth = Math.max(0, envDepth - 1); cur += envClose[0]; i += envClose[0].length - 1; continue; }
        if (src[i + 1] === '\\' && braceDepth === 0 && envDepth === 0) {
          rows.push(cur.trim());
          cur = '';
          i++;
          // 跳过可选行距参数如 \\[4pt]
          const skipOpt = src.slice(i + 1).match(/^\s*\[[^\]]*\]/);
          if (skipOpt) i += skipOpt[0].length;
          continue;
        }
        cur += src.slice(i, i + 2);
        i++;
        continue;
      }
      if (src[i] === '{') braceDepth++;
      else if (src[i] === '}') braceDepth = Math.max(0, braceDepth - 1);
      cur += src[i];
    }
    if (cur.trim()) rows.push(cur.trim());
    return rows;
  }

  /**
   * 判断一个 HTML 片段是否包含高耸结构（用于自动拉高 `\left`/`\right` 括号）。
   */
  function hasTallMath(html) {
    return /ai-math-(?:frac|sqrt|cases|bigop)/.test(html);
  }

  /**
   * 将 LaTeX 内部节点序列递归渲染为纯 HTML/CSS 字符串。
   *
   * 参数:
   *   src: LaTeX 源码片段
   *   depth: 递归深度守卫，防止极端嵌套卡死
   * 返回:
   *   安全转义后的 HTML 字符串
   */
  function parseMathNodes(src, depth) {
    if (depth > 14 || !src) return '';
    const tokens = [];
    let i = 0;

    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }

      // 上下标（绑定到前一个原子节点，支持 x_1^2 与 x^2_1）
      if (ch === '^' || ch === '_') {
        const isSup = ch === '^';
        const grp = readMathGroup(src, i + 1);
        i = grp.next;
        const rawArg = grp.content.trim();
        // 处理常见角度写法 30^\circ / 30^{\circ}
        if (isSup && (rawArg === '\\circ' || rawArg === '\\degree')) {
          tokens.push({ html: '<span class="ai-math-deg">°</span>', isBigOp: false });
          continue;
        }
        const scriptHtml = parseMathNodes(grp.content, depth + 1);
        const prev = tokens[tokens.length - 1];
        if (prev) {
          if (isSup) prev.sup = scriptHtml;
          else prev.sub = scriptHtml;
        } else {
          tokens.push(isSup
            ? { html: '', sup: scriptHtml, isBigOp: false }
            : { html: '', sub: scriptHtml, isBigOp: false });
        }
        continue;
      }

      // 花括号分组
      if (ch === '{') {
        const grp = readMathGroup(src, i);
        i = grp.next;
        tokens.push({ html: parseMathNodes(grp.content, depth + 1), isBigOp: false });
        continue;
      }

      // LaTeX 命令
      if (ch === '\\') {
        // 环境：\begin{...}...\end{...}
        const beginMatch = src.slice(i).match(/^\\begin\{([a-zA-Z*]+)\}/);
        if (beginMatch) {
          const envName = beginMatch[1];
          const endTag = `\\end{${envName}}`;
          const endIdx = src.indexOf(endTag, i + beginMatch[0].length);
          if (endIdx !== -1) {
            const inner = src.slice(i + beginMatch[0].length, endIdx);
            const rows = splitEnvRows(inner);
            i = endIdx + endTag.length;
            if (envName === 'cases') {
              const rowHtml = rows.map(r => {
                const cols = r.split('&').map(c => `<span class="ai-math-cell">${parseMathNodes(c, depth + 1)}</span>`).join('');
                return `<span class="ai-math-row">${cols}</span>`;
              }).join('');
              tokens.push({
                html: `<span class="ai-math-cases"><span class="ai-math-cases-brace" aria-hidden="true">{</span><span class="ai-math-cases-body">${rowHtml}</span></span>`,
                isBigOp: false
              });
            } else {
              const rowHtml = rows.map(r => {
                const cleanRow = r.replace(/&/g, ' ');
                return `<span class="ai-math-row">${parseMathNodes(cleanRow, depth + 1)}</span>`;
              }).join('');
              tokens.push({ html: `<span class="ai-math-aligned">${rowHtml}</span>`, isBigOp: false });
            }
            continue;
          }
        }

        // 转义单字符命令
        const cmdMatch = src.slice(i).match(/^\\([a-zA-Z]+|[^a-zA-Z])/);
        if (!cmdMatch) {
          i++;
          continue;
        }
        const cmd = cmdMatch[1];
        i += cmdMatch[0].length;

        // 分式
        if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac' || cmd === 'cfrac') {
          const numGrp = readMathGroup(src, i);
          const denGrp = readMathGroup(src, numGrp.next);
          i = denGrp.next;
          const numHtml = parseMathNodes(numGrp.content, depth + 1);
          const denHtml = parseMathNodes(denGrp.content, depth + 1);
          tokens.push({
            html: `<span class="ai-math-frac"><span class="ai-math-num">${numHtml}</span><span class="ai-math-den">${denHtml}</span></span>`,
            isBigOp: false
          });
          continue;
        }

        // 根式
        if (cmd === 'sqrt') {
          const opt = readMathOptionalBracket(src, i);
          const radGrp = readMathGroup(src, opt ? opt.next : i);
          i = radGrp.next;
          const idxHtml = opt ? `<sup class="ai-math-root-idx">${parseMathNodes(opt.content, depth + 1)}</sup>` : '';
          const bodyHtml = parseMathNodes(radGrp.content, depth + 1);
          tokens.push({
            html: `<span class="ai-math-sqrt">${idxHtml}<span class="ai-math-rad" aria-hidden="true">√</span><span class="ai-math-radicand">${bodyHtml}</span></span>`,
            isBigOp: false
          });
          continue;
        }

        // 正体文本与单位
        if (cmd === 'text' || cmd === 'mathrm' || cmd === 'textrm' || cmd === 'rm' || cmd === 'operatorname' || cmd === 'mbox' || cmd === 'unit') {
          const grp = readMathGroup(src, i);
          i = grp.next;
          tokens.push({ html: `<span class="ai-math-text">${esc(grp.content)}</span>`, isBigOp: false });
          continue;
        }

        // 加粗修饰
        if (cmd === 'mathbf' || cmd === 'textbf' || cmd === 'boldsymbol' || cmd === 'bm') {
          const grp = readMathGroup(src, i);
          i = grp.next;
          tokens.push({ html: `<span class="ai-math-bf">${parseMathNodes(grp.content, depth + 1)}</span>`, isBigOp: false });
          continue;
        }

        // 顶部划线 / 均值 / 向量 / 尖帽 / 方框
        if (cmd === 'overline' || cmd === 'bar') {
          const grp = readMathGroup(src, i);
          i = grp.next;
          tokens.push({ html: `<span class="ai-math-over">${parseMathNodes(grp.content, depth + 1)}</span>`, isBigOp: false });
          continue;
        }
        if (cmd === 'vec') {
          const grp = readMathGroup(src, i);
          i = grp.next;
          tokens.push({ html: `<span class="ai-math-accent">${parseMathNodes(grp.content, depth + 1)}\u20D7</span>`, isBigOp: false });
          continue;
        }
        if (cmd === 'hat') {
          const grp = readMathGroup(src, i);
          i = grp.next;
          tokens.push({ html: `<span class="ai-math-accent">${parseMathNodes(grp.content, depth + 1)}\u0302</span>`, isBigOp: false });
          continue;
        }
        if (cmd === 'boxed') {
          const grp = readMathGroup(src, i);
          i = grp.next;
          tokens.push({ html: `<span class="ai-math-boxed">${parseMathNodes(grp.content, depth + 1)}</span>`, isBigOp: false });
          continue;
        }

        // 自适应定界符 \left ... \right
        if (cmd === 'left') {
          const ld = readMathDelim(src, i);
          const match = findMatchingRight(src, ld.next);
          if (match) {
            const innerSrc = src.slice(ld.next, match.innerEnd);
            const rd = readMathDelim(src, match.rightPos);
            i = rd.next;
            const innerHtml = parseMathNodes(innerSrc, depth + 1);
            const tallCls = hasTallMath(innerHtml) ? ' ai-math-delim-tall' : '';
            const lSpan = ld.delim ? `<span class="ai-math-delim${tallCls}">${esc(ld.delim)}</span>` : '';
            const rSpan = rd.delim ? `<span class="ai-math-delim${tallCls}">${esc(rd.delim)}</span>` : '';
            tokens.push({ html: `<span class="ai-math-paren">${lSpan}<span class="ai-math-paren-body">${innerHtml}</span>${rSpan}</span>`, isBigOp: false });
            continue;
          }
          if (ld.delim) tokens.push({ html: `<span class="ai-math-delim">${esc(ld.delim)}</span>`, isBigOp: false });
          i = ld.next;
          continue;
        }
        if (cmd === 'right') {
          const rd = readMathDelim(src, i);
          i = rd.next;
          if (rd.delim) tokens.push({ html: `<span class="ai-math-delim">${esc(rd.delim)}</span>`, isBigOp: false });
          continue;
        }
        if (cmd === 'big' || cmd === 'Big' || cmd === 'bigg' || cmd === 'Bigg' || cmd === 'bigl' || cmd === 'bigr' || cmd === 'Bigl' || cmd === 'Bigr') {
          const d = readMathDelim(src, i);
          i = d.next;
          if (d.delim) tokens.push({ html: `<span class="ai-math-delim ai-math-delim-tall">${esc(d.delim)}</span>`, isBigOp: false });
          continue;
        }

        // 换行 / 间距 / 转义符号
        if (cmd === '\\') {
          tokens.push({ html: '<br>', isBigOp: false });
          continue;
        }
        if (cmd === ',' || cmd === ';' || cmd === ':' || cmd === ' ') {
          tokens.push({ html: '<span class="ai-math-sp"></span>', isBigOp: false });
          continue;
        }
        if (cmd === 'quad') {
          tokens.push({ html: '<span class="ai-math-quad"></span>', isBigOp: false });
          continue;
        }
        if (cmd === 'qquad') {
          tokens.push({ html: '<span class="ai-math-qquad"></span>', isBigOp: false });
          continue;
        }
        if (cmd === '!' || cmd === 'displaystyle' || cmd === 'textstyle' || cmd === 'limits' || cmd === 'nolimits') {
          continue;
        }
        if (cmd === '%' || cmd === '_' || cmd === '{' || cmd === '}' || cmd === '$' || cmd === '&' || cmd === '#') {
          tokens.push({ html: esc(cmd), isBigOp: false });
          continue;
        }

        // 希腊字母
        if (Object.prototype.hasOwnProperty.call(MATH_GREEK_SYMBOLS, cmd)) {
          tokens.push({ html: `<span class="ai-math-sym">${MATH_GREEK_SYMBOLS[cmd]}</span>`, isBigOp: false });
          continue;
        }

        // 二元与关系运算符
        if (Object.prototype.hasOwnProperty.call(MATH_OP_SYMBOLS, cmd)) {
          tokens.push({ html: `<span class="ai-math-op">${MATH_OP_SYMBOLS[cmd]}</span>`, isBigOp: false });
          continue;
        }

        // 常用符号与大型算子
        if (Object.prototype.hasOwnProperty.call(MATH_PLAIN_SYMBOLS, cmd)) {
          tokens.push({ html: `<span class="ai-math-sym">${MATH_PLAIN_SYMBOLS[cmd]}</span>`, isBigOp: MATH_BIG_OPS.has(cmd) });
          continue;
        }

        // 正体函数名
        if (MATH_FUNC_NAMES.has(cmd)) {
          tokens.push({ html: `<span class="ai-math-fn">${esc(cmd)}</span>`, isBigOp: false });
          continue;
        }

        // 未知命令安全降级为正体文字，不吞掉字符
        tokens.push({ html: `<span class="ai-math-text">${esc(cmd)}</span>`, isBigOp: false });
        continue;
      }

      // 连续数字
      if (/[0-9]/.test(ch)) {
        let j = i;
        while (j < src.length && /[0-9.]/.test(src[j])) j++;
        tokens.push({ html: `<span class="ai-math-num-lit">${esc(src.slice(i, j))}</span>`, isBigOp: false });
        i = j;
        continue;
      }

      // 单个英文字母作为斜体变量
      if (/[a-zA-Z]/.test(ch)) {
        tokens.push({ html: `<span class="ai-math-var">${esc(ch)}</span>`, isBigOp: false });
        i++;
        continue;
      }

      // 运算符与符号排版
      if (ch === '+' || ch === '=' || ch === '<' || ch === '>') {
        tokens.push({ html: `<span class="ai-math-op">${esc(ch)}</span>`, isBigOp: false });
        i++;
        continue;
      }
      if (ch === '-') {
        const prev = tokens[tokens.length - 1];
        const isUnary = !prev || /ai-math-op/.test(prev.html) || /[=(,[{+\-*/<>]$/.test(prev.html.replace(/<[^>]+>/g, ''));
        tokens.push({ html: isUnary ? '−' : '<span class="ai-math-op">−</span>', isBigOp: false });
        i++;
        continue;
      }
      if (ch === '*') {
        tokens.push({ html: '<span class="ai-math-op">×</span>', isBigOp: false });
        i++;
        continue;
      }

      // 其余字符安全转义输出（包括中文、括号、逗号、斜杠单位等）
      tokens.push({ html: esc(ch), isBigOp: false });
      i++;
    }

    // 组合原子节点与其上下标
    return tokens.map(tok => {
      const hasSup = tok.sup !== undefined;
      const hasSub = tok.sub !== undefined;
      if (!hasSup && !hasSub) return tok.html;
      if (tok.isBigOp) {
        return `<span class="ai-math-bigop">${hasSup ? `<span class="ai-math-bigop-sup">${tok.sup}</span>` : ''}<span class="ai-math-bigop-sym">${tok.html}</span>${hasSub ? `<span class="ai-math-bigop-sub">${tok.sub}</span>` : ''}</span>`;
      }
      if (hasSup && hasSub) {
        return `${tok.html}<span class="ai-math-subsup"><sup class="ai-math-sup">${tok.sup}</sup><sub class="ai-math-sub">${tok.sub}</sub></span>`;
      }
      return hasSup
        ? `${tok.html}<sup class="ai-math-sup">${tok.sup}</sup>`
        : `${tok.html}<sub class="ai-math-sub">${tok.sub}</sub>`;
    }).join('');
  }

  /**
   * 将一段 LaTeX 公式渲染为离线标准 HTML/CSS 数学公式片段。
   *
   * 参数:
   *   tex: LaTeX 公式源码（不含外层 $ / $$ / \( / \[ 分隔符）
   *   isBlock: 是否以块级公式居中展示
   * 返回:
   *   可直接插入 DOM 的安全 HTML 字符串
   */
  function renderMathExpr(tex, isBlock) {
    const healed = healFormulaControlChars(tex).trim();
    if (!healed) return '';
    const inner = parseMathNodes(healed, 0);
    const label = esc(healed);
    if (isBlock) {
      return `<div class="ai-math-block" role="math" aria-label="${label}"><span class="ai-math-expr">${inner}</span></div>`;
    }
    return `<span class="ai-math-inline" role="math" aria-label="${label}">${inner}</span>`;
  }

  /**
   * 判断一段 `$...$` 候选内容是否像是普通货币表达（防误判如 "$10 涨到 $20"）。
   */
  function looksLikeCurrency(inner) {
    const trimmed = inner.trim();
    if (!trimmed) return true;
    if (/^\d/.test(trimmed) && /[\u4e00-\u9fa5]/.test(trimmed) && !/[\\=+\-*/^_{}]/.test(trimmed)) {
      return true;
    }
    return false;
  }

  /**
   * 从原始文本中提取所有 LaTeX 公式并替换为安全占位符，避免被 HTML 转义或 Markdown 规则破坏。
   *
   * 参数:
   *   raw: 原始文本
   * 返回:
   *   { text: 含占位符的文本, tokens: 占位符到渲染 HTML 的映射列表 }
   */
  function extractMathTokens(raw) {
    const tokens = [];
    let text = String(raw == null ? '' : raw);
    const pushToken = (expr, isBlock) => {
      const idx = tokens.length;
      const key = isBlock ? `@@AIMATHB${idx}@@` : `@@AIMATHI${idx}@@`;
      tokens.push({ key, html: renderMathExpr(expr, isBlock), isBlock });
      return key;
    };

    // 1. 块级 $$...$$ 与 \[...\]
    text = text.replace(/\$\$([\s\S]+?)\$\$/g, (m, expr) => {
      return expr.trim() ? `\n${pushToken(expr, true)}\n` : m;
    });
    text = text.replace(/\\\[([\s\S]+?)\\\]/g, (m, expr) => {
      return expr.trim() ? `\n${pushToken(expr, true)}\n` : m;
    });

    // 2. 行内 \(...\)
    text = text.replace(/\\\(([\s\S]+?)\\\)/g, (m, expr) => {
      return expr.trim() ? pushToken(expr, false) : m;
    });

    // 3. 行内 $...$（单行、非空、规避转义 \$ 与货币金额）
    text = text.replace(/(^|[^\\$])\$([^\s$\n](?:[^\n$]*?[^\s$\\])?)\$(?!\d)/g, (m, prefix, expr) => {
      if (looksLikeCurrency(expr)) return m;
      return prefix + pushToken(expr, false);
    });

    return { text, tokens };
  }

  /**
   * 将占位符还原为已渲染且安全转义的数学公式 HTML。
   */
  function restoreMathTokens(html, tokens) {
    if (!tokens || !tokens.length) return html;
    let out = html;
    for (let i = 0; i < tokens.length; i++) {
      out = out.replace(tokens[i].key, () => tokens[i].html);
    }
    return out;
  }

  /**
   * 渲染单行富文本（支持标准数学公式与 **加粗**，不包裹多余块级 div）。
   *
   * 参数:
   *   s: 输入文本
   *   boldTag: 加粗标签名（默认 'b'，AINotes 可传入 'strong'）
   * 返回:
   *   安全转义并完成公式排版的 HTML 字符串
   */
  function renderInlineText(s, boldTag) {
    const tag = boldTag === 'strong' ? 'strong' : 'b';
    const extracted = extractMathTokens(asText(s));
    let t = esc(extracted.text).replace(/\*\*([^*\n]+)\*\*/g, `<${tag}>$1</${tag}>`);
    return restoreMathTokens(t, extracted.tokens);
  }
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

// [分片→ai/ai_ui.js] 空间切片、核心结构化卡片、流式预览与结果渲染｜只改分片；改完 npm run build:parts
  function buildSpatialExplanation(data, ctx) {
    const guide=!ctx.answered && !ctx.external;
    const ep=data.examPoint && typeof data.examPoint==='object'?data.examPoint:{};
    const evidence=[asText(ep.why),...asList(ep.clues),asText(data.principle)].filter(Boolean).join('\n');
    const pitfalls=asList(data.pitfalls).join('\n');
    const summary=asText(data.summary) || (guide?'先从题眼自己判断':'本次未提供结论摘要');
    const content=[summary,evidence || '本次未提供独立依据',pitfalls || '本次未提供易错辨析'];
    const labels=['结论','依据','易错辨析'];
    const stack='<section class="v4-ai-stack v4-only" aria-label="分层讲解"><div role="tablist" aria-label="讲解切片">'+labels.map((label,i)=>
      '<section class="v4-ai-slice'+(!i?' is-front':'')+'"><button type="button" role="tab" tabindex="'+(i===0?'0':'-1')+'" id="ai-slice-'+i+'" data-ai-slice="'+i+'" aria-controls="ai-slice-panel-'+i+'" aria-selected="'+(i===0)+'">'+label+'</button>'+
      '<div role="tabpanel" id="ai-slice-panel-'+i+'" data-ai-slice-panel="'+i+'" aria-labelledby="ai-slice-'+i+'"'+(i?' hidden':'')+'>'+miniMd(content[i])+'</div></section>').join('')+'</div></section>';
    const rejected=guide?'先自行判断干扰项':(Array.isArray(data.optionAnalysis)?data.optionAnalysis:[]).filter(o=>['wrong','incorrect','false'].includes(String(o?.verdict).toLowerCase())).map(o=>asText(o.key)+' · '+asText(o.reason)).join('\n');
    const steps=[['SIGNAL','审题抓词',asList(ep.clues).join('\n')||asText(ep.tag)],['RULE OUT','排除干扰',rejected],['MATCH','命中结论',guide?'作答后查看结论':asText(data.correctReason)||summary],['TAKEAWAY','总结口诀',asText(data.mnemonic)||asList(data.nextTime).join('\n')]];
    return stack+'<section class="v4-ai-trace v4-only" aria-label="解题要点路径">'+steps.map(([code,label,text],i)=>'<details'+(!i?' open':'')+'><summary><i aria-hidden="true"></i><small>'+code+'</small> '+label+'</summary><div class="v4-trace-content"><div>'+miniMd(text||'本次未提供此项')+'</div></div></details>').join('')+'</section>';
  }

  // ============ 核心结构化卡片生成（最终渲染与流式预览共用） ============
  function buildStructuredCardsHtml(j, ctx, streamMeta) {
    const parts = [];
    const data = j && typeof j === 'object' ? j : {};
    const c = ctx || {};
    const isGuideMode = !c.answered && !c.external;
    const isStreaming = Boolean(streamMeta);
    const activeField = isStreaming ? (streamMeta.activeField || '') : '';
    const cursorHtml = '<span class="ai-stream-cursor" aria-hidden="true"></span>';
    const detailCard = (label, html, expanded, metaText) => isStreaming
      ? `<div class="ai-card ai-detail-stream"><div class="ai-card-label">${label}</div>${html}</div>`
      : `<details class="ai-detail-section"${expanded || _currentMode === 'deep' ? ' open' : ''}><summary>${label}<span>${metaText || '展开查看'}</span></summary><div class="ai-detail-content">${html}</div></details>`;

    const uncertainList = asList(data.uncertain);
    if (uncertainList.length) {
      parts.push(`<div class="ai-uncertain">❓ 需核对：${uncertainList.map(esc).join('；')}</div>`);
    }

    // 考点作为补充信息，排在核心解析之后。
    const ep = (data.examPoint && typeof data.examPoint === 'object') ? data.examPoint : {};
    const epTag = asText(ep.tag).trim();
    const epWhy = asText(ep.why).trim();
    const epClues = asList(ep.clues);
    let examPointHtml = '';
    if (epTag || epWhy || epClues.length) {
      const epCursor = isStreaming && activeField === 'examPoint' ? cursorHtml : '';
      examPointHtml = `
        <div class="ai-card ai-card-point">
          <div class="ai-card-label ai-label-point">本题考点</div>
          ${epTag ? `<div class="ai-point-tag">${esc(epTag)}${(!epWhy && !epClues.length) ? epCursor : ''}</div>` : ''}
          ${epWhy ? `<div class="ai-point-why">${renderInlineText(epWhy)}${!epClues.length ? epCursor : ''}</div>` : ''}
          ${epClues.length ? `<div class="ai-clues">${epClues.map((cl, idx) => `<span class="ai-chip ai-chip-clue">题眼：${esc(cl)}</span>${idx === epClues.length - 1 ? epCursor : ''}`).join('')}</div>` : ''}
        </div>`;
    }

    const summaryText = asText(data.summary).trim();
    if (summaryText) {
      const sumCursor = isStreaming && activeField === 'summary' ? cursorHtml : '';
      parts.push(`
        <div class="ai-card ai-card-summary">
          <div class="ai-card-label">${isGuideMode ? '先从这里想' : '先记住这个结论'}</div>
          <div class="ai-summary">${miniMd(summaryText)}${sumCursor}</div>
        </div>`);
    }

    if (isGuideMode && !isStreaming) {
      parts.push(`<div class="ai-guide-note">🔒 引导模式：你还没作答，AI 不直接给答案。先按题眼自己选，提交后再回来看完整精讲。</div>`);
    }

    const plainText = asText(data.plainExplanation).trim();
    if (plainText) {
      const cursor = isStreaming && activeField === 'plainExplanation' ? cursorHtml : '';
      parts.push(`<div class="ai-card"><div class="ai-card-label">先用白话讲</div><div class="ai-section-body">${miniMd(plainText)}${cursor}</div></div>`);
    }

    const principleText = isGuideMode ? '' : asText(data.principle).trim();
    if (principleText) {
      const prCursor = isStreaming && activeField === 'principle' ? cursorHtml : '';
      parts.push(`
        <div class="ai-card ai-card-principle">
          <div class="ai-card-label">原理与公式</div>
          <div class="ai-section-body">${miniMd(principleText)}${prCursor}</div>
        </div>`);
    }

    const correctReasonText = isGuideMode ? '' : asText(data.correctReason).trim();
    if (correctReasonText) {
      const crCursor = isStreaming && activeField === 'correctReason' ? cursorHtml : '';
      parts.push(`
        <div class="ai-card ai-card-reason">
          <div class="ai-card-label">本题解析</div>
          <div class="ai-section-body">${miniMd(correctReasonText)}${crCursor}</div>
        </div>`);
    }

    const optsList = Array.isArray(data.optionAnalysis) ? data.optionAnalysis : [];
    let validOptCount = 0;
    if (optsList.length) {
      const isJudge = Boolean(c && c.type === 'judge');
      const selNorm = normAnswerKeys(c.selected, { isJudge });
      const rows = optsList.map((o, idx) => {
        if (!o || typeof o !== 'object') return '';
        validOptCount++;
        const rawVerdict = String(o.verdict || '').toLowerCase().trim();
        const isOk = !isGuideMode && (rawVerdict === 'correct' || rawVerdict === 'right' || rawVerdict === 'true');
        const isNo = rawVerdict === 'wrong' || rawVerdict === 'incorrect' || rawVerdict === 'false';
        const verdictCls = isOk ? 'v-ok' : (isNo ? 'v-no' : 'v-hint');
        const verdictTxt = isOk ? '✓ 正确' : (isNo ? '✕ 错误' : (c.answered ? '• 辨析' : '💡 线索'));
        const optKeyStr = asText(o.key).trim();
        const optKeyNorm = normAnswerKeys(optKeyStr, { isJudge });
        const isUserPick = c.answered && optKeyNorm && (
          selNorm === optKeyNorm ||
          (optKeyNorm.length === 1 && selNorm.includes(optKeyNorm))
        );
        const rowCursor = (isStreaming && activeField === 'optionAnalysis' && idx === optsList.length - 1) ? cursorHtml : '';
        return `
          <div class="ai-opt-row ${isOk ? 'ai-opt-correct' : ''}${isUserPick ? ' ai-opt-mine' : ''}">
            <span class="ai-opt-key">${esc(optKeyStr)}</span>
            <span class="ai-opt-verdict ${verdictCls}">${verdictTxt}</span>
            <span class="ai-opt-reason">${miniMd(asText(o.reason))}${rowCursor}</span>
            ${isUserPick ? '<span class="ai-opt-mine-tag">你选的</span>' : ''}
          </div>`;
      }).filter(Boolean).join('');
      if (rows) parts.push(detailCard('逐项辨析', rows, true, `共 ${validOptCount} 项`));
    }

    if (examPointHtml) parts.push(examPointHtml);

    const exampleText = isGuideMode ? '' : asText(data.workedExample).trim();
    if (exampleText) {
      const cursor = isStreaming && activeField === 'workedExample' ? cursorHtml : '';
      parts.push(`<div class="ai-card"><div class="ai-card-label">举个具体例子</div><div class="ai-section-body">${miniMd(exampleText)}${cursor}</div></div>`);
    }
    const nextSteps = asList(data.nextTime);
    if (nextSteps.length) {
      parts.push(`<div class="ai-card"><div class="ai-card-label">下次遇到同类题</div>${nextSteps.map((step, index) =>
        `<div class="ai-li">${index + 1}. ${renderInlineText(step)}${isStreaming && activeField === 'nextTime' && index === nextSteps.length - 1 ? cursorHtml : ''}</div>`).join('')}</div>`);
    }

    const pitfallsList = asList(data.pitfalls);
    if (pitfallsList.length) {
      const pfCursor = isStreaming && activeField === 'pitfalls' ? cursorHtml : '';
      parts.push(detailCard('容易混淆的地方', pitfallsList.map((p, idx) => `<div class="ai-li ai-li-warn">${renderInlineText(p)}${idx === pitfallsList.length - 1 ? pfCursor : ''}</div>`).join('')));
    }

    const kpList = asList(data.knowledgePoints);
    if (kpList.length) {
      parts.push(`<div class="ai-chips-row">${kpList.map(k => `<span class="ai-chip">${esc(k)}</span>`).join('')}</div>`);
    }

    const relatedList = asList(data.relatedPoints);
    if (relatedList.length) {
      const rlCursor = isStreaming && activeField === 'relatedPoints' ? cursorHtml : '';
      parts.push(detailCard('相关知识', relatedList.map((p, idx) => `<div class="ai-li">${renderInlineText(p)}${idx === relatedList.length - 1 ? rlCursor : ''}</div>`).join('')));
    }
    const mnemonicText = asText(data.mnemonic).trim();
    if (mnemonicText) {
      const mnCursor = isStreaming && activeField === 'mnemonic' ? cursorHtml : '';
      parts.push(`<div class="ai-mnemonic">🧠 记忆口诀<br><b>${renderInlineText(mnemonicText)}</b>${mnCursor}</div>`);
    }

    if (!isStreaming) return [buildSpatialExplanation(data,c), '<div class="v4-classic-only">', ...parts, '</div>', '<details class="v4-only v4-ai-full"><summary>查看完整逐项讲解</summary>'+parts.join('')+'</details>'];
    return parts;
  }

  /**
   * 在 AI 精讲流式吐字过程中实时渲染顶部状态栏、结构化增量卡片（或自由文本流）。
   */
  function renderStreamingExplain(mode, full, reasoning, ctx, seq) {
    const el = bodyEl();
    if (!el || seq !== _reqSeq) return;
    const rawStr = String(full || '');
    const reasonStr = String(reasoning || '');
    const preview = (window.AIClient && typeof window.AIClient.extractStreamingJsonPreview === 'function')
      ? window.AIClient.extractStreamingJsonPreview(rawStr)
      : { thinkingOnly: false, isFreeText: true, text: stripThinkForDisplay(rawStr), data: {}, activeField: 'freeText' };

    const cards = (!preview.isFreeText && preview.data)
      ? buildStructuredCardsHtml(preview.data, ctx, { activeField: preview.activeField })
      : [];

    const hasVisibleBody = Boolean((preview.isFreeText && preview.text) || cards.length > 0);
    if (!hasVisibleBody && !reasonStr && !rawStr) return;

    const wasStreaming = _panelView === 'streaming';
    const nearBottom = typeof el.scrollHeight === 'number' && typeof el.clientHeight === 'number'
      && (el.scrollHeight - (el.scrollTop || 0) - el.clientHeight < 110);

    _panelView = 'streaming';
    let statusText;
    if (!hasVisibleBody && (preview.thinkingOnly || reasonStr.length > 0)) {
      statusText = `🧠 模型思考中（${reasonStr.length || rawStr.length} 字）…`;
    } else {
      statusText = `${MODE_LABEL[mode] || '精讲'}实时生成中（${rawStr.length} 字）…`;
    }

    // 首次流式帧建立稳定骨架（#ai-stream-stop-btn 与思考加载转圈独立保持），后续只增量更新文本/内容节点，避免每 50ms 销毁停止按钮吞点击
    let skel = (wasStreaming && el._streamSkel && el._streamSkel.seq === seq) ? el._streamSkel : null;
    if (!skel) {
      const barEl = document.createElement('div');
      barEl.className = 'ai-stream-bar';
      const statusSpan = document.createElement('span');
      statusSpan.className = 'ai-stream-status';
      const dotEl = document.createElement('i');
      dotEl.className = 'ai-stream-dot';
      const statusTextEl = document.createElement('span');
      statusTextEl.className = 'ai-stream-status-text';
      statusSpan.appendChild(dotEl);
      statusSpan.appendChild(statusTextEl);
      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'ai-text-btn';
      stopBtn.id = 'ai-stream-stop-btn';
      stopBtn.textContent = '停止';
      stopBtn.addEventListener('click', () => {
        if (seq !== _reqSeq || _panelView !== 'streaming' || el._streamSkel !== skel) return;
        _reqSeq++;
        clearExplainStreamTimer();
        if (window.AIAssistant) window.AIAssistant.abort();
        const currentStream = el._streamSkel;
        if (currentStream && currentStream.hasVisibleBody) renderError('已保留收到的内容，可以继续提问或重新生成。', { stopped: true, partialText: currentStream.partialText });
        else renderIntro();
        showToastSafe('已停止生成');
      });
      barEl.appendChild(statusSpan);
      barEl.appendChild(stopBtn);

      const contentEl = document.createElement('div');
      contentEl.className = 'ai-stream-content';
      el.innerHTML = '';
      el.appendChild(barEl);
      el.appendChild(contentEl);
      skel = { seq, barEl, statusTextEl, stopBtn, contentEl, spinnerStatusEl: null };
      el._streamSkel = skel;
    }

    skel.statusTextEl.textContent = statusText;
    skel.partialText = rawStr;
    skel.hasVisibleBody = hasVisibleBody;
    if (hasVisibleBody && skel.lastRaw === rawStr) return;
    skel.lastRaw = rawStr;
    if (preview.isFreeText && preview.text) {
      skel.spinnerStatusEl = null;
      skel.contentEl.innerHTML = `<div class="ai-card"><div class="ai-card-label">✨ 实时精讲</div><div class="ai-section-body">${miniMd(preview.text)}<span class="ai-stream-cursor" aria-hidden="true"></span></div></div>`;
    } else if (cards.length > 0) {
      skel.spinnerStatusEl = null;
      skel.contentEl.innerHTML = cards.join('');
    } else if (!skel.spinnerStatusEl) {
      const loadWrap = document.createElement('div');
      loadWrap.className = 'ai-loading ai-loading-compact';
      const spin = document.createElement('div');
      spin.className = 'ai-spinner';
      const txtWrap = document.createElement('div');
      txtWrap.className = 'ai-loading-text';
      const stNode = document.createElement('span');
      stNode.textContent = statusText;
      const br = document.createElement('br');
      const sub = document.createElement('span');
      sub.textContent = '正在锁定考点与推演选项…';
      txtWrap.appendChild(stNode);
      txtWrap.appendChild(br);
      txtWrap.appendChild(sub);
      loadWrap.appendChild(spin);
      loadWrap.appendChild(txtWrap);
      skel.contentEl.innerHTML = '';
      skel.contentEl.appendChild(loadWrap);
      skel.spinnerStatusEl = stNode;
    } else {
      skel.spinnerStatusEl.textContent = statusText;
    }

    if (!wasStreaming) {
      el.scrollTop = 0;
    } else if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }

  // ============ 结果渲染 ============
  function renderResult(res) {
    const wasReadingStream = _panelView === 'streaming';
    const previousScrollTop = bodyEl() ? bodyEl().scrollTop : 0;
    clearExplainStreamTimer();
    _panelView = 'result';
    _errorFromRecognize = false;
    _lastResult = res;
    _partialExplanation = null;
    _followupHistory = [];
    setAskFooterVisible(true);
    setAskBusy(false);
    const streamHost = bodyEl();
    if (streamHost) streamHost._streamSkel = null;
    const j = (res && res.json) || {};
    if (window.app?.examSession?.view==='running') return renderBlockedExam();
    if (res && res.ctx) _currentCtx = res.ctx;
    const ctx = (res && res.ctx) || _currentCtx || {};
    const parts = [];

    if (res && res.fromCache) {
      const d = new Date(res.cachedAt || Date.now());
      const stamp = `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      parts.push(res.legacyCache
        ? `<div class="ai-cache-note">已命中旧版缓存 · 缓存于 ${stamp} · 点「重新生成」可按新版标准刷新</div>`
        : `<div class="ai-cache-note">缓存于 ${stamp} · 点「重新生成」可刷新</div>`);
    }
    if (res && res.rawFallback) {
      parts.push(`<div class="ai-cache-note">以下保留模型的原文讲解。</div>`);
    }
    if (ctx.external) {
      parts.push(`<div class="ai-cache-note">📷 来源：${esc(ctx.bankName)} · AI 自行判卷，答案仅供参考</div>`);
      const extUncertain = asList(ctx.uncertain);
      if (extUncertain.length) {
        parts.push(`<div class="ai-uncertain">❓ 识别不确定：${extUncertain.map(esc).join('；')}</div>`);
      }
    }

    // 答案冲突警示（未作答引导模式、外部识题或无标准答案时绝不误报/绝不泄答案；判断题防中文拆分排序误报）
    const isJudge = Boolean(ctx && ctx.type === 'judge');
    const optsList = Array.isArray(j.optionAnalysis) ? j.optionAnalysis : [];
    const aiCorrectKeys = optsList
      .filter(o => o && String(o.verdict || '').toLowerCase().trim() === 'correct')
      .map(o => normAnswerKeys(o.key, { isJudge }))
      .filter(Boolean);
    const aiAnsNorm = normalizeAiAnswerSet(aiCorrectKeys, ctx);
    const ctxAnsNorm = normAnswerKeys(ctx.correctAnswer, { isJudge });
    const conflict = Boolean(ctx.answered) && !ctx.external && (
      j.answerConflict === true ||
      (aiAnsNorm && ctxAnsNorm && aiAnsNorm !== ctxAnsNorm)
    );
    if (conflict) {
      parts.push(`<div class="ai-conflict">⚠️ AI 判断的答案（${esc(aiAnsNorm || '?')}）与题库答案（${esc(ctx.correctAnswer)}）不一致，请人工核对教材！</div>`);
    }

    const cards=buildStructuredCardsHtml(j,ctx,null);
    if (ctx.sourceRecord && ctx.answered) {
      parts.push('<div class="ai-cache-note">AI 推断 · '+esc(ctx.sourceRecord.source)+' · '+esc(ctx.sourceRecord.revision)+'</div>');
      if (ctx.reviewStatus==='pending') parts.push('<div class="ai-conflict">待核 · 题库暂判 '+esc(ctx.correctAnswer)+' · '+esc(ctx.dispute)+'</div>');
    }
    if (ctx.coach && ctx.answered && ctx.selected && !ctx.isCorrect && !/^rp_/.test(ctx.selected)) {
      const pick=keys=>ctx.options.filter(o=>keys.includes(o.key)).map(o=>esc(o.key+' '+window.AIPrompts.stripHtml(o.text))).join('<br>');
      parts.push('<div class="lesson-compare"><div>你选了<br>'+pick(ctx.selected)+'</div><div>题库判分<br>'+pick(ctx.correctAnswer)+'</div></div>');
      const uncertainIdx = cards.findIndex(html => typeof html === 'string' && html.includes('ai-uncertain'));
      if (uncertainIdx >= 0) parts.push(cards.splice(uncertainIdx, 1)[0]);
      const summaryIdx = cards.findIndex(html => typeof html === 'string' && html.includes('ai-card-summary'));
      if (summaryIdx >= 0) parts.push(cards.splice(summaryIdx, 1)[0]);
      if (cards.length) parts.push('<details class="ai-detail-section"><summary>展开完整推导</summary>'+cards.join('')+'</details>');
    } else parts.push(...cards);
    if (ctx.coach && ctx.hasAttempt) parts.push('<div class="lesson-reason"><input maxlength="500" placeholder="我这样判断的理由" aria-label="作答理由"><button type="button" class="ai-chip">只追问缺失条件</button></div>');

    // 追问建议（深挖模式）
    const followUpsList = asList(j.followUps);
    if (followUpsList.length) {
      parts.push(`<details class="ai-detail-section"><summary>还可以深入理解<span>${followUpsList.length} 个问题</span></summary><div class="ai-detail-content ai-chips-row">${followUpsList.map(f => `<button class="ai-chip ai-chip-btn" data-ai-followup="${esc(f)}">${esc(f)}</button>`).join('')}</div></details>`);
    }

    // 底部：来源 + 反馈 + 重新生成
    const A = window.AIAssistant;
    parts.push(`
      <div class="ai-footer">
        <span>${res.fromCache ? '缓存' : '新生成'} · 今日 ${A.usageToday()}/${A.cfg.dailyLimit}</span>
        <span class="ai-footer-btns">
          <button class="ai-icon-btn" data-ai-rate="up" title="这次讲解有帮助" aria-label="这次讲解有帮助">有帮助</button>
          <button class="ai-icon-btn" data-ai-rate="down" title="这次讲解还没讲清楚" aria-label="这次讲解还没讲清楚">没讲清楚</button>
          <button class="ai-text-btn" id="ai-regen-btn">重新生成</button>
        </span>
      </div>`);

    // 快捷变式题反测与追问建议（底部常驻提问栏可随时自定义输入）
    const wrongPick = ctx.answered && !ctx.isCorrect ? ctx.selected : null;
    const isRpMiss = wrongPick === 'rp_miss';
    const wrongFollowupPrompt = isRpMiss
      ? '我自评本题未掌握，请帮我拆解核心记忆框架和考试踩分点'
      : (wrongPick ? `我错选了 ${wrongPick}，为什么会选错？下次遇到这类题怎么判断？` : '');
    const wrongFollowupLabel = isRpMiss ? '拆解记忆与踩分点' : '分析我的错因';
    const isVariantPriority = (ctx.wrongCount >= 2 || ctx.wrongCause === 'concept');
    if (ctx.answered && !ctx.external) {
      parts.push(`
        <details class="ai-variant-bar ai-detail-section"><summary>用一道类似题检验理解<span>巩固练习</span></summary><div class="ai-detail-content">
          <button type="button" class="ai-btn ai-variant-trigger${isVariantPriority ? ' ai-variant-priority' : ''}" id="ai-variant-gen-btn">
            出一道类似题${isVariantPriority ? ' · 推荐练习' : ''}
          </button>
          <div id="ai-variant-stage"></div>
        </div></details>`);
    }
    parts.push(`
      <details class="ai-followup ai-detail-section"><summary>换个角度理解<span>更多追问</span></summary>
        <div class="ai-chips-row">
          ${wrongPick ? `<button class="ai-chip ai-chip-btn" data-ai-followup="${esc(wrongFollowupPrompt)}">${wrongFollowupLabel}</button>` : ''}
          <button class="ai-chip ai-chip-btn" data-ai-followup="把这道题的考点编一个好记的口诀">生成记忆口诀</button>
          <button class="ai-chip ai-chip-btn" data-ai-followup="这个考点和哪些相近知识点容易混淆？怎么区分？">易混概念辨析</button>
        </div>
      </details>`);

    const body = bodyEl();
    if (!body) return;
    body.innerHTML = '<div class="ai-result-blur-in">' + parts.join('') + '</div>';
    bindResultEvents(res);
    const reason=body.querySelector('.lesson-reason');
    if (reason) reason.querySelector('button').onclick=()=>{
      const text=reason.querySelector('input').value.trim();
      if (text) runFollowup('我这样判断的理由是「'+text+'」。只针对缺失条件追问一句，不要解答、评分或复述答案。');
    };
    if (!ctx.external) {
      appendSaveNoteAction(res);
    }
    body.scrollTop = wasReadingStream ? previousScrollTop : 0;
  }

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
