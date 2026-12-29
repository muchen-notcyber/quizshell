// [分片→app.js] 生词本弹窗、页签切换、卡片视图与列表视图｜只改分片；改完 npm run build:app
QuizFeatures.define(class VocabModalViews {
  // ================= 📖 轮机英语生词本弹窗与多视图交互 =================
  openVocabModal() {
    const __vb = this.getCurrentBank();
    const __isEn = !!(__vb && (__vb.isEnglish || /英语|english/i.test(__vb.name || '')));
    if (!__isEn) {
      this.showConfirm({
        title: '生词本',
        message: '生词本为英语题库专属功能，当前题库不是英语题库。',
        icon: 'i-book-open',
        confirmText: '知道了',
        confirmClass: 'primary'
      });
      return;
    }

    if (this.dom.vocabModalOverlay) {
      this.dom.vocabModalOverlay.classList.add('open');
      this.switchVocabTab(this.vocabActiveTab || 'card');
      // 内容增强（例句/词根/图解）懒加载：就绪后刷新当前视图补全内容
      VocabEnrichLoader.ensure().then(ok => {
        if (!ok || !window.VOCAB_ENRICH) return;
        if (!(this.dom.vocabModalOverlay && this.dom.vocabModalOverlay.classList.contains('open'))) return;
        if (this.vocabActiveTab === 'card') this.renderVocabCardView();
        else if (this.vocabActiveTab === 'test' && this.vocabTest && this.vocabTest.answered) this.renderVocabTestView();
      });
      this.emit('vocab:opened', { app: this });
    }
  }

  closeVocabModal() {
    this.emit('vocab:closed', { app: this });
    // 关闭生词本弹窗即停止朗读、取消延时自动发音并退出勾选模式
    if (this._vocabTestSpeakTimer) {
      clearTimeout(this._vocabTestSpeakTimer);
      this._vocabTestSpeakTimer = null;
    }
    this.stopSpeaking();
    this.vocabSelectMode = false;
    this.vocabSelected.clear();
    if (this.dom.vocabModalOverlay) {
      this.dom.vocabModalOverlay.classList.remove('open');
      const q = this.getCurrentQuestion();
      const answers = this.getCurrentBankAnswers();
      if (q && answers[q.id] && answers[q.id].answered) {
        this.renderAnalysisDetails(q);
      }
    }
  }

  switchVocabTab(tab) {
    const hookState = this.runHook('vocab:switchTabOverride', { handled: false, tab, app: this }, { app: this, tab });
    if (hookState && hookState.handled) {
      this.emit('vocab:tabChanged', { app: this, tab });
      return;
    }
    // 切换生词本视图时停止旧视图的朗读、取消延时发音并退出勾选模式
    if (this._vocabTestSpeakTimer) {
      clearTimeout(this._vocabTestSpeakTimer);
      this._vocabTestSpeakTimer = null;
    }
    this.stopSpeaking();
    this.vocabCardSpeakWord = null;
    this.vocabSelectMode = false;
    this.vocabSelected.clear();
    this.vocabActiveTab = tab;
    if (this.dom.vocabTabCardBtn) this.dom.vocabTabCardBtn.classList.toggle('active', tab === 'card');
    if (this.dom.vocabTabListBtn) this.dom.vocabTabListBtn.classList.toggle('active', tab === 'list');
    if (this.dom.vocabTabTestBtn) this.dom.vocabTabTestBtn.classList.toggle('active', tab === 'test');

    if (this.dom.vocabViewCard) this.dom.vocabViewCard.classList.toggle('active', tab === 'card');
    if (this.dom.vocabViewList) this.dom.vocabViewList.classList.toggle('active', tab === 'list');
    if (this.dom.vocabViewTest) this.dom.vocabViewTest.classList.toggle('active', tab === 'test');

    if (tab === 'card') {
      this.renderVocabCardView();
    } else if (tab === 'list') {
      this.renderVocabListView();
    } else if (tab === 'test') {
      this.vocabTest = null;   // 进自测页先回模式选择
      this.renderVocabTestView();
    }
    this.renderVocabSelectBar();
  }

  // 复习时间人性化：已到期 / N分钟后 / N天后
  formatVocabDue(ts) {
    if (!ts) return '';
    const diff = ts - Date.now();
    if (diff <= 0) return '已到期';
    const mins = Math.round(diff / 60000);
    if (mins < 60) return `${mins}分钟后`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours}小时后`;
    return `${Math.round(hours / 24)}天后`;
  }

  // 点"记住了"后本词将安排的间隔天数（1 → 3 → 7 → ×ease）
  vocabNextGoodDays(item) {
    const s = (item && item.srs) || {};
    const reps = s.reps || 0;
    if (reps === 0) return 1;
    if (reps === 1) return 3;
    if (reps === 2) return 7;
    return Math.min(365, Math.round((s.interval || 1) * (s.ease || 2.5)));
  }

  // 星级徽标文案
  vocabStarLabel(stars) {
    return stars === 2 ? '核心必背' : (stars === 1 ? '了解即可' : '未标星级');
  }

  // 1. 卡片背诵视图（到期优先复习队列 + 例句/词根/图解 + SRS）

  // 纯视觉叠牌：评分仍由现有调度入口提交，飞牌完成后再切换词条。
  prepareVocabDeck(box) {
    if (!box) return;
    clearTimeout(box._vocabExitTimer);
    box._vocabExiting = false;
    const card = box.querySelector('.flashcard-card');
    if (card) box.style?.setProperty?.('--vocab-deck-height', card.offsetHeight + 'px');
  }

  revealVocabDeck() {
    const box = this.dom.vocabCardBox;
    const old = box?.querySelector('.flashcard-card');
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion !== 'full';
    const front = old && !reduced ? old.cloneNode(true) : null;
    this.vocabCardRevealed = true;
    this.renderVocabCardView();
    const back = box?.querySelector('.flashcard-card');
    if (!front || !back) return;
    front.removeAttribute('id');
    front.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
    front.querySelectorAll('button, input, select, textarea').forEach(el => { el.disabled = true; el.tabIndex = -1; });
    front.inert = true; front.setAttribute('aria-hidden', 'true');
    front.classList.add('flashcard-face', 'flashcard-front');
    back.classList.add('flashcard-face', 'flashcard-back');
    const deck = document.createElement('div'); deck.className = 'flashcard-deck';
    back.before(deck); deck.append(front, back);
    deck.getBoundingClientRect();
    requestAnimationFrame(() => {
      if (!deck.isConnected) return;
      deck.classList.add('is-flipped');
      back.querySelector('.flashcard-action-btn.mastered')?.focus({ preventScroll: true });
    });
    setTimeout(() => { if (deck.isConnected) box.style.setProperty('--vocab-deck-height', deck.offsetHeight + 'px'); }, 430);
  }

  animateVocabDeckExit(direction, advance) {
    const box = this.dom.vocabCardBox;
    const card = box?.querySelector('.flashcard-card');
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion !== 'full';
    if (!card || reduced || (direction !== 'left' && direction !== 'right')) { advance(); return; }
    if (box._vocabExiting) return;
    box._vocabExiting = true;
    const surface = box.querySelector('.flashcard-deck') || card;
    surface.classList.add('is-exit-' + direction);
    box.querySelectorAll('.flashcard-action-btn').forEach(btn => { btn.disabled = true; });
    box._vocabExitTimer = setTimeout(() => {
      box._vocabExiting = false;
      if (!box.isConnected || !document.getElementById('vocab-modal-overlay')?.classList.contains('open') || box.querySelector('.flashcard-card') !== card) return;
      advance();
      const next = box.querySelector('.flashcard-card');
      next?.classList.add('is-deck-entering');
      next?.querySelector('#vocab-card-reveal-btn')?.focus({ preventScroll: true });
    }, 220);
  }

  renderVocabCardView() {
    if (!this.dom.vocabCardBox) return;

    if (!this.userVocabList || this.userVocabList.length === 0) {
      this.dom.vocabCardBox.innerHTML = `
        <div class="vocab-empty-tip">
          <h4>生词本暂无词汇</h4>
          <p style="margin-top: 6px;">在练习轮机英语题目时，长按选中英文单词或词组，</p>
          <p>在悬浮卡中即可查看汉译并一键收录生词本！</p>
        </div>
      `;
      return;
    }

    this.refreshVocabReciteQueue();
    if (!this.vocabReciteQueue.length) {
      this.dom.vocabCardBox.innerHTML = `
        <div class="vocab-empty-tip">
          <h4>生词本暂无词汇</h4>
        </div>
      `;
      return;
    }

    const item = this.findVocabItem(this.vocabReciteQueue[this.vocabRecitePos]);
    if (!item) {
      this.vocabReciteQueue.splice(this.vocabRecitePos, 1);
      this.vocabRecitePos = 0;
      this.renderVocabCardView();
      return;
    }

    // 切换到另一个单词时停止旧单词的朗读（翻面查看释义不打断当前发音）
    if (this.vocabCardSpeakWord !== item.word) {
      this.vocabCardSpeakWord = item.word;
      this.stopSpeaking();
    }

    // 命中内置离线词典时在单词下方展示音标
    const dictEntry = this.lookupDictEntry(this.normalizeDictText(item.word));
    const phoneticHtml = dictEntry && dictEntry.phonetic
      ? `<div class="flashcard-phonetic">/${this.escapeHtml(dictEntry.phonetic.replace(/'/g, 'ˈ'))}/</div>`
      : '';

    // 到期数角标 + 记忆调度状态行
    const dueCount = this.getVocabDueCount();
    const duePill = dueCount > 0
      ? `<button class="flashcard-due-pill" id="vocab-card-due-pill" type="button" title="跳到最早到期的词">今日到期 ${dueCount}</button>`
      : '';
    const srs = item.srs || {};
    let srsText;
    if (this.isVocabDue(item)) {
      srsText = '已到期 · 建议立即复习';
    } else if (srs.reps > 0 && srs.due) {
      srsText = `下次复习：${this.formatVocabDue(srs.due)}`;
    } else {
      srsText = '新词 · 反馈后进入记忆调度（1天 → 3天 → 7天）';
    }
    const srsLine = `<div class="flashcard-srs-line">${this.escapeHtml(srsText)}</div>`;

    // 星级 + 标签（点击标签开设置弹窗）
    const starCls = item.stars === 2 ? ' is-2' : (item.stars === 1 ? ' is-1' : '');
    const tagChips = (item.tags && item.tags.length)
      ? item.tags.map(t => `<button class="flashcard-tag-chip" data-tag="${this.escapeHtml(t)}" type="button">${this.escapeHtml(t)}</button>`).join('')
      : '<span class="flashcard-tag-chip none">无标签</span>';
    const metaRow = `
      <div class="flashcard-meta-row">
        <button class="flashcard-star-btn${starCls}" id="vocab-card-star-btn" type="button" title="点击切换星级：核心必背 / 了解即可 / 未标">
          <svg class="ic" aria-hidden="true"><use href="#i-star-fill"></use></svg>
          <span>${this.vocabStarLabel(item.stars)}</span>
        </button>
        ${tagChips}
      </div>
    `;

    // 释义与内容增强（例句 / 词根 / 图解）
    let detailHtml = '';
    if (this.vocabCardRevealed) {
      const enrich = this.getVocabEnrichment(item.word);
      const bankExample = enrich && enrich.examples.length ? null : this.findBankExample(item.word);

      const exampleHtml = [];
      (enrich && enrich.examples || []).forEach(ex => {
        exampleHtml.push({ en: ex.en, zh: ex.zh, src: '精编' });
      });
      if (bankExample) {
        exampleHtml.push({ en: bankExample.en, zh: bankExample.zh, src: '真题' });
      }
      const highlight = (text) => {
        const esc = this.escapeHtml(text);
        try {
          const escTarget = item.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return esc.replace(new RegExp('(^|[^a-zA-Z])(' + escTarget + ')([^a-zA-Z]|$)', 'i'),
            (m, p1, p2, p3) => `${p1}<mark class="vocab-hl">${p2}</mark>${p3}`);
        } catch (e) { return esc; }
      };
      const exampleItems = exampleHtml.map((ex, i) => `
        <div class="vocab-example-item">
          <div class="vocab-example-en">${highlight(ex.en)}
            <span class="vocab-example-badge${ex.src === '真题' ? ' bank' : ''}">${ex.src}</span>
          </div>
          <div class="vocab-example-zh">${this.escapeHtml(ex.zh)}</div>
        </div>
      `).join('');

      const rootsHtml = enrich && enrich.roots && Array.isArray(enrich.roots.parts) ? `
        <div class="flashcard-meaning-title">🧩 构词拆解</div>
        <div class="vocab-roots-box">
          <div class="vocab-roots-line">${enrich.roots.parts.map(p => {
            const part = Array.isArray(p) ? p[0] : (p && p.p);
            const zh = Array.isArray(p) ? p[1] : (p && p.zh);
            return `<span class="vocab-root-part">${this.escapeHtml(part || '')}${zh ? `<i>${this.escapeHtml(zh)}</i>` : ''}</span>`;
          }).join('<span class="vocab-root-plus">+</span>')}</div>
          ${enrich.roots.note ? `<div class="vocab-roots-note">${this.escapeHtml(enrich.roots.note)}</div>` : ''}
        </div>
      ` : '';

      const diagramHtml = enrich && enrich.diagram ? `
        <div class="flashcard-meaning-title">🔧 原理图解</div>
        <div class="vocab-diagram-box">${enrich.diagram}</div>
      ` : '';

      detailHtml = `
        <div class="flashcard-meaning-box">
          <div class="flashcard-meaning-title">🇨🇳 中文释义</div>
          <div class="flashcard-meaning-text">${this.escapeHtml(item.meaning || '暂无释义')}</div>
        </div>
        ${exampleItems ? `
          <div class="flashcard-meaning-box">
            <div class="flashcard-meaning-title">⚙️ 专业例句</div>
            ${exampleItems}
          </div>
        ` : ''}
        ${rootsHtml}
        ${diagramHtml}
      `;
    } else {
      detailHtml = `
        <button class="flashcard-reveal-btn" id="vocab-card-reveal-btn">
          点击查看中文释义
        </button>
      `;
    }

    const goodDays = this.vocabNextGoodDays(item);
    const goodLabel = srs.reps > 0 ? `记住了 · ${goodDays}天后再来` : '记住了';

    this.dom.vocabCardBox.innerHTML = `
      <div class="flashcard-card">
        <div class="flashcard-progress">
          <span class="flashcard-progress-pill">复习 ${this.vocabRecitePos + 1} / ${this.vocabReciteQueue.length}</span>
          ${duePill}
          <span class="flashcard-state-pill${item.mastered ? ' is-mastered' : ''}">${item.mastered ? '已掌握' : '待掌握'}</span>
        </div>
        <div class="flashcard-word">
          <span>${this.escapeHtml(item.word)}</span>
          <button class="vocab-speak-btn big" id="vocab-card-speak-btn" data-word="${this.escapeHtml(item.word)}" type="button" title="朗读单词">
            <svg class="ic" aria-hidden="true"><use href="#i-volume"></use></svg>
          </button>
        </div>
        ${phoneticHtml}
        ${metaRow}
        ${srsLine}
        ${detailHtml}
        <div class="flashcard-actions-row">
          <button class="flashcard-action-btn unmastered" id="vocab-card-unmaster-btn">
            ${item.mastered ? '标记为未掌握' : '需强化'}
          </button>
          <button class="flashcard-action-btn mastered" id="vocab-card-master-btn">
            ${item.mastered ? '已掌握 (下一词)' : goodLabel}
          </button>
        </div>
      </div>
      <div class="flashcard-nav-row">
        <button class="flashcard-nav-link" id="vocab-card-prev-btn">上一个</button>
        <button class="flashcard-nav-link" id="vocab-card-del-btn" style="color: var(--error);">移出生词本</button>
        <button class="flashcard-nav-link" id="vocab-card-next-btn">下一个</button>
      </div>
    `;

    this.prepareVocabDeck(this.dom.vocabCardBox);
    const advance = (direction) => this.animateVocabDeckExit(direction, () => {
      this.vocabCardRevealed = false;
      this.vocabRecitePos = (this.vocabRecitePos + 1) % this.vocabReciteQueue.length;
      this.renderVocabCardView();
    });

    const revealBtn = document.getElementById('vocab-card-reveal-btn');
    if (revealBtn) {
      revealBtn.addEventListener('click', () => {
        this.revealVocabDeck();
      });
    }

    const cardSpeakBtn = document.getElementById('vocab-card-speak-btn');
    if (cardSpeakBtn) {
      cardSpeakBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.speakEnglish(item.word);
      });
    }

    const starBtn = document.getElementById('vocab-card-star-btn');
    if (starBtn) {
      starBtn.addEventListener('click', () => {
        this.cycleVocabStars(item.word);
        this.renderVocabCardView();
      });
    }

    this.dom.vocabCardBox.querySelectorAll('.flashcard-tag-chip[data-tag]').forEach(chip => {
      chip.addEventListener('click', () => this.openVocabTagPicker([item.word]));
    });

    const duePillBtn = document.getElementById('vocab-card-due-pill');
    if (duePillBtn) {
      duePillBtn.addEventListener('click', () => {
        this.vocabRecitePos = 0;
        this.vocabCardRevealed = false;
        this.renderVocabCardView();
      });
    }

    const unmasterBtn = document.getElementById('vocab-card-unmaster-btn');
    if (unmasterBtn) {
      unmasterBtn.addEventListener('click', () => {
        item.mastered = false;
        this.scheduleVocabReview(item, 'again');
        this.saveUserVocab();
        advance('left');
      });
    }

    const masterBtn = document.getElementById('vocab-card-master-btn');
    if (masterBtn) {
      masterBtn.addEventListener('click', () => {
        item.mastered = true;
        this.scheduleVocabReview(item, 'good');
        this.saveUserVocab();
        advance('right');
      });
    }

    const prevBtn = document.getElementById('vocab-card-prev-btn');
    if (prevBtn) {
      prevBtn.addEventListener('click', () => {
        this.vocabCardRevealed = false;
        this.vocabRecitePos = (this.vocabRecitePos - 1 + this.vocabReciteQueue.length) % this.vocabReciteQueue.length;
        this.renderVocabCardView();
      });
    }

    const nextBtn = document.getElementById('vocab-card-next-btn');
    if (nextBtn) {
      nextBtn.addEventListener('click', advance);
    }

    const delBtn = document.getElementById('vocab-card-del-btn');
    if (delBtn) {
      delBtn.addEventListener('click', () => {
        this.removeVocabWordsWithUndo([item.word]);
        this.vocabCardRevealed = false;
        this.refreshVocabReciteQueue();
        this.renderVocabCardView();
      });
    }

    this.syncSpeakButtons();
  }

  // 2. 我的词库列表视图（排序 / 标签筛选 / 顽固词 / 星级 / 撤销删除）
  renderVocabListView() {
    if (!this.dom.vocabListContainer) return;
    this.renderVocabTagChipRow();

    const kw = (this.dom.vocabSearchInput ? this.dom.vocabSearchInput.value : '').trim().toLowerCase();
    let list = this.userVocabList || [];

    if (this.vocabFilter === 'unmastered') {
      list = list.filter(item => !item.mastered);
    } else if (this.vocabFilter === 'mastered') {
      list = list.filter(item => item.mastered);
    }

    // 标签筛选：'' 全部 / '__weak' 顽固词(两次以上需强化) / 具体标签名
    if (this.vocabTagFilter === '__weak') {
      list = list.filter(item => (item.srs && item.srs.lapses || 0) >= 2);
    } else if (this.vocabTagFilter) {
      list = list.filter(item => (item.tags || []).includes(this.vocabTagFilter));
    }

    if (kw) {
      list = list.filter(item =>
        (item.word && item.word.toLowerCase().includes(kw)) ||
        (item.meaning && item.meaning.toLowerCase().includes(kw)) ||
        ((item.tags || []).some(t => t.toLowerCase().includes(kw)))
      );
    }

    // 排序：加入时间 / 字母 / 掌握程度 / 复习到期 / 考频
    const freqOf = item => this.getVocabWordFreq(item.word);
    list = list.slice().sort((a, b) => {
      switch (this.vocabSort) {
        case 'alpha': return a.word.localeCompare(b.word);
        case 'mastery': {
          const ma = a.mastered ? 1 : 0;
          const mb = b.mastered ? 1 : 0;
          if (ma !== mb) return ma - mb;
          return ((b.srs && b.srs.lapses) || 0) - ((a.srs && a.srs.lapses) || 0);
        }
        case 'due': return ((a.srs && a.srs.due) || 0) - ((b.srs && b.srs.due) || 0);
        case 'freq': return freqOf(b) - freqOf(a);
        default: return (b.addTime || 0) - (a.addTime || 0);
      }
    });

    if (list.length === 0) {
      // 搜索关键词时联动内置离线词典：题库之外的词也能查到并一键收录
      // （词典为懒加载：未就绪时先触发加载，本次结果不含词典条目）
      if (kw && window.MARINE_DICT) {
        const result = this.lookupMarineDict(kw);
        const hit = result && result.main ? result.main
          : (result && result.parts && result.parts.length === 1 ? result.parts[0] : null);
        if (hit) {
          const meaning = this.composeDictMeaning(hit);
          const inVocab = this.isWordInVocab(hit.word);
          const phon = hit.phonetic ? `<span class="vocab-dict-phonetic">/${this.escapeHtml(hit.phonetic.replace(/'/g, 'ˈ'))}/</span>` : '';
          const senses = [];
          if (hit.marine && hit.marine.length) {
            senses.push(`<div class="trans-sense"><span class="trans-sense-badge marine">轮机</span><div class="trans-sense-body">${this.escapeHtml(hit.marine.join('；'))}</div></div>`);
          }
          const dailyLines = (hit.daily || '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, 3);
          if (dailyLines.length) {
            senses.push(`<div class="trans-sense"><span class="trans-sense-badge daily">日常</span><div class="trans-sense-body">${this.escapeHtml(dailyLines.join('\n'))}</div></div>`);
          }
          this.dom.vocabListContainer.innerHTML = `
            <div class="vocab-empty-tip">
              <h4>生词本中没有这个词</h4>
              <p style="margin-top: 6px;">内置词典找到了它，可直接收录：</p>
            </div>
            <div class="vocab-dict-hit-card">
              <div class="vocab-dict-hit-head">
                <span class="vocab-dict-badge">词典</span>
                <span class="vocab-dict-word">${this.escapeHtml(hit.word)}</span>
                ${phon}
              </div>
              ${senses.length ? `<div class="vocab-dict-senses">${senses.join('')}</div>` : ''}
              <button class="vocab-dict-add-btn${inVocab ? ' is-collected' : ''}" type="button"
                      data-word="${this.escapeHtml(hit.word)}" data-meaning="${this.escapeHtml(meaning || '')}">
                <svg class="ic" aria-hidden="true"><use href="#${inVocab ? 'i-check' : 'i-plus'}"></use></svg>
                <span>${inVocab ? '已在生词本' : '加入生词本'}</span>
              </button>
            </div>
          `;
          const addBtn = this.dom.vocabListContainer.querySelector('.vocab-dict-add-btn');
          if (addBtn) {
            addBtn.addEventListener('click', () => {
              const word = addBtn.dataset.word;
              if (!word || this.isWordInVocab(word)) {
                this.showToast('该单词已经在生词本中');
                return;
              }
              this.addWordToVocab(word, addBtn.dataset.meaning || '');
              this.showToast(`已加入生词本: ${word}`);
              this.renderVocabListView();
            });
          }
          this.renderVocabSelectBar();
          return;
        }
        // 词典也未收录：保留空状态提示，附手动录入入口
        this.dom.vocabListContainer.innerHTML = `
          <div class="vocab-empty-tip">
            <h4>未找到匹配生词</h4>
            <p style="margin-top: 6px;">内置词典未收录「${this.escapeHtml(kw)}」，可以手动录入：</p>
            <button id="vocab-dict-manual-add-btn" class="vocab-action-pill" type="button" style="margin-top: 12px;">
              <svg class="ic" aria-hidden="true"><use href="#i-plus"></use></svg>
              <span>手动添加该词</span>
            </button>
          </div>
        `;
        const manualBtn = document.getElementById('vocab-dict-manual-add-btn');
        if (manualBtn) {
          manualBtn.addEventListener('click', () => this.openAddWordDialog(kw));
        }
        this.renderVocabSelectBar();
        return;
      }
      this.dom.vocabListContainer.innerHTML = `
        <div class="vocab-empty-tip">
          <h4>未找到匹配生词</h4>
          <p style="margin-top: 6px;">${this.vocabTagFilter === '__weak' ? '暂无顽固词：连续两次以上点"需强化"的词会集中在这里' : '当前筛选分类下暂无词汇'}</p>
        </div>
      `;
      this.renderVocabSelectBar();
      return;
    }

    const selectMode = this.vocabSelectMode;
    const html = list.map(item => {
      const checked = this.vocabSelected.has(item.word);
      const cardCls = `vocab-item-card${selectMode ? ' selectable' : ''}${checked ? ' checked' : ''}`;
      const lead = selectMode
        ? `<span class="vocab-check-box"${checked ? ' data-checked="1"' : ''}><svg class="ic" aria-hidden="true"><use href="#i-check"></use></svg></span>`
        : `<button class="vocab-speak-btn" data-word="${this.escapeHtml(item.word)}" type="button" title="朗读单词">
             <svg class="ic" aria-hidden="true"><use href="#i-volume"></use></svg>
           </button>`;
      // 星级 / 到期 / 顽固词标记
      const starCls = item.stars === 2 ? ' is-2' : (item.stars === 1 ? ' is-1' : '');
      const badges = [];
      if (this.isVocabDue(item)) badges.push('<span class="vocab-due-badge">到期</span>');
      if ((item.srs && item.srs.lapses || 0) >= 2) badges.push('<span class="vocab-weak-badge">顽固</span>');
      const tagChips = (item.tags || []).map(t =>
        `<button class="vocab-item-tag" data-tag="${this.escapeHtml(t)}" type="button">${this.escapeHtml(t)}</button>`
      ).join('');
      const escapedWord = this.escapeHtml(item.word);
      const escapedMeaning = this.escapeHtml(item.meaning || '暂无释义');
      const actions = selectMode ? '' : `
        <div class="vocab-item-actions">
          <button class="vocab-star-btn${starCls}" data-word="${escapedWord}" type="button"
                  title="${this.vocabStarLabel(item.stars)} · 点击切换">
            <svg class="ic" aria-hidden="true"><use href="#i-star-fill"></use></svg>
          </button>
          <button class="vocab-master-pill ${item.mastered ? 'is-mastered' : ''}" data-word="${escapedWord}">
            ${item.mastered ? '已掌握' : '标记掌握'}
          </button>
          <button class="vocab-del-btn" data-word="${escapedWord}" title="移出生词本"><svg class="ic" aria-hidden="true"><use href="#i-x"></use></svg></button>
        </div>`;
      return `
        <div class="${cardCls}" data-word="${escapedWord}">
          ${lead}
          <div class="vocab-item-main">
            <div class="vocab-item-word">
              <span>${escapedWord}</span>
              ${badges.join('')}
            </div>
            <div class="vocab-item-meaning">${escapedMeaning}</div>
            ${selectMode?'':'<button type="button" class="word-sources">查看原句与错题</button>'}
            ${tagChips ? `<div class="vocab-item-tags">${tagChips}</div>` : ''}
          </div>
          ${actions}
        </div>
      `;
    }).join('');

    this.dom.vocabListContainer.innerHTML = html;
    this.dom.vocabListContainer.querySelectorAll('.word-sources').forEach((b,i)=>b.onclick=e=>{
      e.stopPropagation();this.closeVocabModal();this.openWordSources(list[i]);
    });

    if (selectMode) {
      // 勾选模式：点击整行切换勾选
      this.dom.vocabListContainer.querySelectorAll('.vocab-item-card').forEach(card => {
        card.addEventListener('click', () => {
          const word = card.dataset.word;
          if (!word) return;
          if (this.vocabSelected.has(word)) this.vocabSelected.delete(word);
          else this.vocabSelected.add(word);
          this.renderVocabListView();
        });
      });
    } else {
      this.dom.vocabListContainer.querySelectorAll('.vocab-star-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.cycleVocabStars(btn.dataset.word);
          this.renderVocabListView();
        });
      });

      this.dom.vocabListContainer.querySelectorAll('.vocab-item-tag').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.openVocabTagPicker([btn.closest('.vocab-item-card').dataset.word]);
        });
      });

      this.dom.vocabListContainer.querySelectorAll('.vocab-master-pill').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const word = btn.dataset.word;
          this.toggleWordMastered(word);
          this.renderVocabListView();
        });
      });

      this.dom.vocabListContainer.querySelectorAll('.vocab-del-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const word = btn.dataset.word;
          this.removeVocabWordsWithUndo([word]);
          this.renderVocabListView();
        });
      });

      this.dom.vocabListContainer.querySelectorAll('.vocab-speak-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.speakEnglish(btn.dataset.word);
        });
      });
    }

    this.syncSpeakButtons();
    this.renderVocabSelectBar();
  }
}, {
  inputs: 'dom userVocabList vocabFilter vocabReciteQueue vocabSelected vocabSort vocabTagFilter',
  state: '_vocabTestSpeakTimer vocabActiveTab vocabCardRevealed vocabCardSpeakWord vocabRecitePos' + ' ' +
    'vocabSelectMode vocabTest',
  elements: 'vocabCardBox vocabListContainer vocabModalOverlay vocabSearchInput vocabTabCardBtn vocabTabListBtn' + ' ' +
    'vocabTabTestBtn vocabViewCard vocabViewList vocabViewTest',
  services: 'addWordToVocab composeDictMeaning cycleVocabStars emit escapeHtml findBankExample findVocabItem' + ' ' +
    'getCurrentBank getCurrentBankAnswers getCurrentQuestion getVocabDueCount getVocabEnrichment' + ' ' +
    'getVocabWordFreq isVocabDue isWordInVocab lookupDictEntry lookupMarineDict normalizeDictText' + ' ' +
    'openAddWordDialog openVocabTagPicker openWordSources refreshVocabReciteQueue' + ' ' +
    'removeVocabWordsWithUndo renderAnalysisDetails renderVocabSelectBar renderVocabTagChipRow' + ' ' +
    'renderVocabTestView runHook saveUserVocab scheduleVocabReview showConfirm showToast speakEnglish' + ' ' +
    'stopSpeaking syncSpeakButtons toggleWordMastered'
});
