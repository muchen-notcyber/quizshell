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

