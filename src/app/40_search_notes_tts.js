// [分片→app.js] 答题卡搜索（倒排索引 + 本地回退）、片段高亮、按题号/范围序号跳题｜只改分片；改完 npm run build:app
QuizFeatures.define(class SearchNotesTts {
  // ================= 🔍 答题卡搜索与题号直达 =================
  resetSheetSearch() {
    this.sheetSearchQuery = '';
    if (this._searchDebounceTimer) {
      clearTimeout(this._searchDebounceTimer);
      this._searchDebounceTimer = null;
    }
    this._searchSeq = (this._searchSeq || 0) + 1;
    if (this.dom.sheetSearchInput) this.dom.sheetSearchInput.value = '';
    if (this.dom.sheetSearchResults) {
      this.dom.sheetSearchResults.style.display = 'none';
      this.dom.sheetSearchResults.innerHTML = '';
    }
    if (this.dom.sheetTileGrid) this.dom.sheetTileGrid.style.display = '';
  }

  setSheetSearchScope(scope) {
    this.sheetSearchScope = scope === 'all' ? 'all' : 'current';
    const curBtn = document.getElementById('sheet-search-scope-current');
    const allBtn = document.getElementById('sheet-search-scope-all');
    if (curBtn) curBtn.classList.toggle('active', this.sheetSearchScope === 'current');
    if (allBtn) allBtn.classList.toggle('active', this.sheetSearchScope === 'all');
    if (this.sheetSearchQuery && this.sheetSearchQuery.trim()) {
      this.renderSheetSearch();
    }
  }

  handleSheetSearchInput() {
    this.sheetSearchQuery = this.dom.sheetSearchInput ? this.dom.sheetSearchInput.value : '';
    // 输入立即作废旧结果，防止防抖期间点到上次搜索的题目。
    this._searchSeq = (this._searchSeq || 0) + 1;
    if (this.dom.sheetSearchResults) this.dom.sheetSearchResults.innerHTML = '';
    if (this.dom.sheetTilePreviewPopover) this.dom.sheetTilePreviewPopover.style.display = 'none';
    if (this._searchDebounceTimer) clearTimeout(this._searchDebounceTimer);
    if (!this.sheetSearchQuery.trim()) {
      this.renderSheetSearch();
      return;
    }
    this._searchDebounceTimer = setTimeout(() => {
      this._searchDebounceTimer = null;
      this.renderSheetSearch();
    }, 90);
  }

  async submitSheetSearch() {
    const raw = this.dom.sheetSearchInput.value.trim();
    if (!raw) return;
    if (/^\d+$/.test(raw) && this.sheetSearchScope !== 'all') {
      this.visitScopeIndex(parseInt(raw, 10) - 1);
      return;
    }
    const first = () => this.dom.sheetSearchResults?.querySelector('.sheet-search-result');
    const row = first();
    if (row) return row.click();
    const pending = this.renderSheetSearch();
    const seq = this._searchSeq;
    await pending;
    if (seq === this._searchSeq) first()?.click();
  }

  clearSheetSearch() {
    if (this._searchDebounceTimer) {
      clearTimeout(this._searchDebounceTimer);
      this._searchDebounceTimer = null;
    }
    if (this.dom.sheetSearchInput) this.dom.sheetSearchInput.value = '';
    this.sheetSearchQuery = '';
    this.renderSheetSearch();
    if (this.dom.sheetSearchInput) this.dom.sheetSearchInput.focus();
  }

  stripHtml(html) {
    if (!html) return '';
    return String(html)
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();
  }

  escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // 题库搜索索引：按题库缓存一次，避免每次输入都重复剥离 HTML
  invalidateSearchIndex(bankId) {
    if (!bankId || this._searchIndexBankId === String(bankId)) {
      this._searchIndex = null;
      this._searchIndexMap = null;
      this._searchIndexBankId = null;
    }
  }

  getBankSearchIndex() {
    const bank = this.getCurrentBank();
    if (!bank || !bank.questions) return [];
    if (this._searchIndexBankId === String(bank.id) && this._searchIndex) {
      return this._searchIndex;
    }
    this._searchIndexBankId = String(bank.id);
    const posMap = new Map();
    this._searchIndex = bank.questions.map((q, qi) => {
      if (q && q.id != null) posMap.set(String(q.id), qi);
      const stem = this.stripHtml(q.question);
      return {
        q,
        idx: qi,
        stem,
        text: [
          stem,
          (q.options || []).map(o => this.stripHtml(o.text)).join(' '),
          this.stripHtml(q.analysis || ''),
          this.stripHtml(q.translation || '')
        ].join(' ').toLowerCase()
      };
    });
    this._searchIndexMap = posMap;
    return this._searchIndex;
  }

  renderSheetSearch() {
    clearTimeout(this._searchDebounceTimer);
    this._searchDebounceTimer = null;
    if (!this.dom.sheetSearchResults || !this.dom.sheetTileGrid) return;
    const seq = (this._searchSeq = (this._searchSeq || 0) + 1);
    const raw = (this.sheetSearchQuery || '').trim();

    if (!raw) {
      this.dom.sheetSearchResults.style.display = 'none';
      this.dom.sheetSearchResults.innerHTML = '';
      this.dom.sheetTileGrid.style.display = '';
      return;
    }

    if (this.dom.sheetTilePreviewPopover) this.dom.sheetTilePreviewPopover.style.display = 'none';
    this.dom.sheetTileGrid.style.display = 'none';
    this.dom.sheetSearchResults.style.display = 'flex';

    // 纯数字 = 当前练习范围题号直达（跨科搜索模式下允许直接搜索纯数字关键词如 440/380）
    if (/^\d+$/.test(raw) && this.sheetSearchScope !== 'all') {
      const n = parseInt(raw, 10);
      const valid = n >= 1 && n <= this.currentList.length;
      this.dom.sheetSearchResults.innerHTML = `
        <button class="sheet-jump-row" id="sheet-jump-btn" type="button" ${valid ? '' : 'disabled style="opacity:.55;cursor:not-allowed"'}>
          ${valid ? `前往当前范围第 ${n} 题` : `当前范围只有 ${this.currentList.length} 题`}
        </button>
      `;
      const jumpBtn = document.getElementById('sheet-jump-btn');
      if (jumpBtn && valid) {
        jumpBtn.addEventListener('click', () => this.visitScopeIndex(n - 1));
      }
      return;
    }

    // T4: 文本搜索：跨科目全搜或大题库优先走 ShellSearchIndex 离线倒排索引，同时保留同步本地回退
    const scope = this.sheetSearchScope === 'all' ? 'all' : 'current';
    const tokens = raw.toLowerCase().split(/\s+/).filter(Boolean);

    if (window.ShellSearchIndex && typeof window.ShellSearchIndex.search === 'function' && (scope === 'all' || (this.getCurrentBank() && this.getBankQuestionCount(this.getCurrentBank()) >= 500))) {
      this.dom.sheetSearchResults.innerHTML = '';
      if (scope === 'all') {
        this.dom.sheetSearchResults.innerHTML = `<div class="sheet-search-meta">正在跨科目秒搜（首次跨库可能自动建立离线索引）…</div>`;
      }
      return window.ShellSearchIndex.search({
        query: raw,
        bankId: this.currentBankId,
        scope,
        banks: this.banks,
        limit: 80
      }).then(hits => {
        if (seq !== this._searchSeq) return;
        if (!hits || !hits.length) {
          this.dom.sheetSearchResults.innerHTML = `<div class="sheet-search-meta sheet-search-empty"><svg class="ic" aria-hidden="true"><use href="#i-search"></use></svg>在${scope === 'all' ? '全部已导入科目' : '当前题库'}中未找到匹配「${this.escapeHtml(raw)}」的题目</div>`;
          return;
        }
        const partialCount = hits.filter(hit => hit.partial).length;
        const rows = hits.map(hit => {
          const isCur = String(hit.bankId) === String(this.currentBankId);
          const ansMap = (this.userAnswersMap && this.userAnswersMap[hit.bankId]) || {};
          const rec = ansMap[hit.qid];
          let statusClass = '';
          let statusText = '未答';
          if (rec && rec.answered) {
            statusClass = rec.isCorrect ? 'ok' : 'bad';
            statusText = rec.isCorrect ? '做对' : '做错';
          }
          const snippetHighlighted = this.highlightSnippetText(hit.snippet || '', tokens);
          return `
            <button class="sheet-search-result" data-qid="${this.escapeHtml(hit.qid)}" data-bank-id="${this.escapeHtml(hit.bankId)}" type="button">
              <span class="sheet-search-result-top">
                ${scope === 'all' || !isCur ? `<span class="sheet-search-bank-badge">${this.escapeHtml(hit.bankName || '')}</span>` : ''}
                ${hit.partial ? '<span class="sheet-search-bank-badge">部分匹配</span>' : ''}
                <span class="sheet-search-result-idx">第 ${hit.idx + 1} 题</span>
                <span class="sheet-search-result-chapter">${this.escapeHtml(hit.chapterName || '')}</span>
                <span class="sheet-search-result-status ${statusClass}">${statusText}</span>
              </span>
              <span class="sheet-search-result-text">${snippetHighlighted}</span>
            </button>
          `;
        }).join('');
        this.dom.sheetSearchResults.innerHTML = `
          <div class="sheet-search-meta">${scope === 'all' ? '跨科目' : '倒排索引'}找到 ${hits.length} 题${partialCount ? '，其中 ' + partialCount + ' 题部分匹配' : ''}${hits.length >= 80 ? '（仅显示前 80 条）' : ''} · 点击直接跳转</div>
          ${rows}
        `;
      }).catch(() => {
        if (seq === this._searchSeq) this._renderLocalFallbackSearch(raw, tokens);
      });
    }

    this._renderLocalFallbackSearch(raw, tokens);
  }

  highlightSnippetText(rawText, tokens) {
    const full = String(rawText || '');
    const rawTokens = Array.isArray(tokens) ? tokens.filter(t => t && t.length <= 24) : [];
    const MAX_LEN = 140;
    let plain = full;
    if (full.length > MAX_LEN) {
      let firstPos = -1;
      const lower = full.toLowerCase();
      for (let i = 0; i < rawTokens.length; i++) {
        const p = lower.indexOf(String(rawTokens[i]).toLowerCase());
        if (p !== -1 && (firstPos === -1 || p < firstPos)) firstPos = p;
      }
      if (firstPos > 90) {
        const start = Math.max(0, firstPos - 32);
        const end = Math.min(full.length, start + MAX_LEN);
        plain = (start > 0 ? '…' : '') + full.slice(start, end) + (end < full.length ? '…' : '');
      } else {
        plain = full.slice(0, MAX_LEN);
      }
    }
    if (!rawTokens.length) return this.escapeHtml(plain);
    const buildHighlight = (text, list) => {
      const valid = list.filter(t => t && t.length <= 24).map(t => this.escapeRegExp(t));
      if (!valid.length) return { html: this.escapeHtml(text), hits: 0 };
      // 先在原始纯文本上用非捕获分组切分游标，再逐段转义并包裹 <mark>，避免先转义破坏 &lt;/&amp;/&#39; 实体
      const re = new RegExp(`(?:${valid.join('|')})`, 'gi');
      let out = '';
      let lastIdx = 0;
      let hits = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (m[0].length === 0) {
          re.lastIndex++;
          continue;
        }
        if (m.index > lastIdx) {
          out += this.escapeHtml(text.slice(lastIdx, m.index));
        }
        out += `<mark>${this.escapeHtml(m[0])}</mark>`;
        hits++;
        lastIdx = m.index + m[0].length;
      }
      if (lastIdx < text.length) {
        out += this.escapeHtml(text.slice(lastIdx));
      }
      return { html: out, hits };
    };
    const primary = buildHighlight(plain, rawTokens);
    if (primary.hits > 0) return primary.html;
    if (typeof window !== 'undefined' && window.ShellSearchIndex && typeof window.ShellSearchIndex.tokenize === 'function') {
      const fallbackTokens = window.ShellSearchIndex.tokenize(rawTokens.join(' ')).filter(t => t && t.length >= 2);
      if (fallbackTokens.length) {
        const secondary = buildHighlight(plain, fallbackTokens);
        if (secondary.hits > 0) return secondary.html;
      }
    }
    return primary.html;
  }

  applySearchHighlightToElement(rootEl, tokens) {
    if (!rootEl || !Array.isArray(tokens) || !tokens.length || typeof document === 'undefined' || !document.createTreeWalker) return;
    const valid = tokens.filter(t => t && t.length <= 24).map(t => this.escapeRegExp(t));
    if (!valid.length) return;
    const filter = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4;
    const walker = document.createTreeWalker(rootEl, filter);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
      const parentTag = node.parentNode && node.parentNode.tagName ? node.parentNode.tagName.toUpperCase() : '';
      if (parentTag === 'SCRIPT' || parentTag === 'STYLE' || parentTag === 'MARK' || parentTag === 'CODE') continue;
      if (node.nodeValue && node.nodeValue.trim()) textNodes.push(node);
    }
    const re = new RegExp(`(?:${valid.join('|')})`, 'gi');
    textNodes.forEach(tn => {
      const val = tn.nodeValue;
      re.lastIndex = 0;
      let m;
      let lastIdx = 0;
      let frag = null;
      while ((m = re.exec(val)) !== null) {
        if (m[0].length === 0) {
          re.lastIndex++;
          continue;
        }
        if (!frag) frag = document.createDocumentFragment();
        if (m.index > lastIdx) frag.appendChild(document.createTextNode(val.slice(lastIdx, m.index)));
        const mark = document.createElement('mark');
        mark.className = 'sheet-search-highlight';
        mark.textContent = m[0];
        frag.appendChild(mark);
        lastIdx = m.index + m[0].length;
      }
      if (frag) {
        if (lastIdx < val.length) frag.appendChild(document.createTextNode(val.slice(lastIdx)));
        if (tn.parentNode) tn.parentNode.replaceChild(frag, tn);
      }
    });
  }

  _renderLocalFallbackSearch(raw, tokens) {
    const index = this.getBankSearchIndex();
    const matched = [];
    for (let i = 0; i < index.length; i++) {
      const item = index[i];
      if (tokens.every(t => item.text.includes(t))) {
        matched.push(item.q);
        if (matched.length >= 80) break;
      }
    }

    if (matched.length === 0) {
      this.dom.sheetSearchResults.innerHTML = `<div class="sheet-search-meta sheet-search-empty"><svg class="ic" aria-hidden="true"><use href="#i-search"></use></svg>没有找到匹配「${this.escapeHtml(raw)}」的题目，换个关键词试试</div>`;
      return;
    }

    const answers = this.getCurrentBankAnswers();
    const bank = this.getCurrentBank();
    const posMap = this._searchIndexMap;
    const rows = matched.map(q => {
      const idx0 = posMap && q.id != null ? posMap.get(String(q.id)) : undefined;
      const bankIdx = (typeof idx0 === 'number' ? idx0 : bank.questions.indexOf(q)) + 1;
      const chapter = (bank.chapters || []).find(ch => String(ch.id) === String(q.chapterId));
      const rec = answers[q.id];
      let statusClass = '';
      let statusText = '未答';
      if (rec && rec.answered) {
        if (rec.isCorrect) { statusClass = 'ok'; statusText = '做对'; }
        else { statusClass = 'bad'; statusText = '做错'; }
      }
      return `
        <button class="sheet-search-result" data-qid="${this.escapeHtml(q.id)}" data-bank-id="${this.escapeHtml(bank.id)}" type="button">
          <span class="sheet-search-result-top">
            <span class="sheet-search-result-idx">第 ${bankIdx} 题</span>
            <span class="sheet-search-result-chapter">${this.escapeHtml(chapter ? chapter.title : '')}</span>
            <span class="sheet-search-result-status ${statusClass}">${statusText}</span>
          </span>
          <span class="sheet-search-result-text">${this.buildSearchSnippet(q, tokens)}</span>
        </button>
      `;
    }).join('');

    this.dom.sheetSearchResults.innerHTML = `
      <div class="sheet-search-meta">匹配 ${matched.length} 题${matched.length >= 80 ? '（仅显示前 80 条，可细化关键词）' : ''} · 点击结果直接跳转</div>
      ${rows}
    `;
  }

  // 生成命中关键词的摘要并高亮（先转义再插 mark，避免注入）
  buildSearchSnippet(q, tokens) {
    const plain = [
      this.stripHtml(q.question),
      (q.options || []).map(o => this.stripHtml(o.text)).join('  ')
    ].join('  ');
    const lower = plain.toLowerCase();
    let pos = -1;
    for (const t of tokens) {
      const p = lower.indexOf(t);
      if (p !== -1 && (pos === -1 || p < pos)) pos = p;
    }

    let snippet;
    if (pos === -1) {
      // 命中解析或汉译：截取开头
      const fallback = this.stripHtml(q.analysis || '') || this.stripHtml(q.translation || '') || plain;
      snippet = fallback.slice(0, 90) + (fallback.length > 90 ? '…' : '');
    } else {
      const start = Math.max(0, pos - 30);
      const end = Math.min(plain.length, pos + 90);
      snippet = (start > 0 ? '…' : '') + plain.slice(start, end) + (end < plain.length ? '…' : '');
    }

    let out = '';
    const validTokens = tokens.filter(Boolean);
    if (validTokens.length > 0) {
      try {
        const rx = new RegExp('(' + validTokens.map(t => this.escapeRegExp(t)).join('|') + ')', 'gi');
        const parts = snippet.split(rx);
        out = parts.map((part, idx) => (idx % 2 === 1 ? `<mark>${this.escapeHtml(part)}</mark>` : this.escapeHtml(part))).join('');
      } catch (e) {
        Diag.push('app', e);
        out = this.escapeHtml(snippet);
      }
    } else {
      out = this.escapeHtml(snippet);
    }
    return out;
  }

  jumpToScopeIndex(idx) {
    if (idx < 0 || idx >= this.currentList.length) {
      this.showToast('题号超出当前练习范围');
      return;
    }
    // 主动跳题时退出隐形抽测并清理未提交状态，确保立即渲染目标题号
    this.clearAutoAdvanceTimers();
    this._activeStealthQuestion = null;
    this._viewingStealthQuestion = null;
    this.multiTempSelection = [];
    this._twinExpanded = false;
    this.currentIndex = idx;
    this.resetCardScroll();
    this.saveLastState();
    this.renderCurrentQuestion();
    this.updateCompactProgress();
    this.updateDynamicDock();
    const fromSheet = this.dom.sheetFullscreenOverlay?.classList.contains('open');
    this.closeSheetFullscreen({ restoreFocus: !fromSheet });
    if (fromSheet) this.dom.questionTitle?.focus?.({ preventScroll: true });
    this.showToast(`已直达第 ${idx + 1} 题`);
  }

  // 跳到题库中的任意一题（不在当前范围时自动切到该题所在章节并退出错题/收藏/盲区/题单模式）
  jumpToBankQuestion(q, visiting = false) {
    if (!q || this.examSession) return;
    if (!visiting) this.pushPracticeVisit(this.currentBankId, q.id);
    this.clearAutoAdvanceTimers();
    this._activeStealthQuestion = null;
    this._viewingStealthQuestion = null;
    this.multiTempSelection = [];
    this._twinExpanded = false;
    let idx = this.currentList.findIndex(x => String(x.id) === String(q.id));

    if (idx === -1) {
      this.filterMode = 'all';
      this.currentPlaylistId = null;
      this.currentChapterId = (q.chapterId !== undefined && q.chapterId !== null) ? q.chapterId : 'all';
      this.currentSectionId = null;
      this.currentIndex = 0;
      this.applyScopeAndRender();
      idx = this.currentList.findIndex(x => String(x.id) === String(q.id));
      if (idx === -1 && this.currentChapterId !== 'all') {
        this.currentChapterId = 'all';
        this.applyScopeAndRender();
        idx = this.currentList.findIndex(x => String(x.id) === String(q.id));
      }
    }

    if (idx === -1) {
      this.showToast('未能定位该题目');
      return;
    }

    this.currentIndex = idx;
    this.resetCardScroll();
    this.saveLastState();
    this.renderCurrentQuestion();
    this.updateCompactProgress();
    this.updateDynamicDock();
    this.closeSheetFullscreen();

    const chapter = (this.getCurrentBank().chapters || []).find(ch => String(ch.id) === String(q.chapterId));
    this.showToast(chapter ? `已定位到「${chapter.title}」并跳到该题` : '已定位到该题');
  }
}, {
  inputs: 'banks currentBankId currentList dom examSession userAnswersMap',
  state: '_activeStealthQuestion _searchDebounceTimer _searchIndex _searchIndexBankId _searchIndexMap' + ' ' +
    '_searchSeq _twinExpanded _viewingStealthQuestion currentChapterId currentIndex currentPlaylistId' + ' ' +
    'currentSectionId filterMode multiTempSelection sheetSearchQuery sheetSearchScope',
  elements: 'questionTitle sheetFullscreenOverlay sheetSearchInput sheetSearchResults sheetTileGrid sheetTilePreviewPopover',
  services: 'applyScopeAndRender clearAutoAdvanceTimers closeSheetFullscreen getBankQuestionCount getCurrentBank' + ' ' +
    'getCurrentBankAnswers pushPracticeVisit renderCurrentQuestion resetCardScroll saveLastState' + ' ' +
    'showToast updateCompactProgress updateDynamicDock visitScopeIndex'
});
