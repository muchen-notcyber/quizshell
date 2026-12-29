// [分片→app.js] 生词标签芯片行、多选批量操作、标签选择器、自测模式、添加自定义词｜只改分片；改完 npm run build:app
QuizFeatures.define(class VocabTagsSelectTest {
  // 标签筛选行：全部 / 顽固词 / 系统标签 + 用户自定义标签
  renderVocabTagChipRow() {
    const row = this.dom.vocabTagChipRow;
    if (!row) return;
    const tags = new Set(this.$static.VOCAB_TAG_PRESETS);
    (this.userVocabList || []).forEach(item => (item.tags || []).forEach(t => tags.add(t)));
    const weakCount = (this.userVocabList || []).filter(item => ((item.srs && item.srs.lapses) || 0) >= 2).length;
    const chip = (value, label, extraCls) => {
      const active = this.vocabTagFilter === value ? ' active' : '';
      return `<button class="list-tag-chip${active}${extraCls || ''}" data-tag="${this.escapeHtml(value)}" type="button">${label}</button>`;
    };
    let html = chip('', '全部');
    html += chip('__weak', `顽固词${weakCount ? ' ' + weakCount : ''}`, weakCount ? ' has-weak' : '');
    tags.forEach(t => { html += chip(t, this.escapeHtml(t)); });
    row.innerHTML = html;
  }

  // 生词本勾选朗读：切换模式 / 浮条状态 / 朗读选中
  toggleVocabSelectMode(force) {
    const next = typeof force === 'boolean' ? force : !this.vocabSelectMode;
    if (next !== this.vocabSelectMode) {
      this.stopSpeaking();
      this.vocabSelected.clear();
    }
    this.vocabSelectMode = next;
    document.querySelectorAll('#vocab-select-mode-btn').forEach(btn => {
      btn.classList.toggle('active', this.vocabSelectMode);
    });
    this.renderVocabListView();
  }

  renderVocabSelectBar() {
    const bar = document.getElementById('vocab-select-bar');
    if (!bar) return;
    bar.style.removeProperty?.('display');
    bar.classList.toggle('is-open', this.vocabSelectMode);
    bar.inert = !this.vocabSelectMode;
    bar.setAttribute('aria-hidden', String(!this.vocabSelectMode));
    if (!this.vocabSelectMode) return;
    const countEl = document.getElementById('vocab-select-count');
    if (countEl) countEl.textContent = `已选 ${this.vocabSelected.size} 词`;
    const speakBtn = document.getElementById('vocab-select-speak-btn');
    if (speakBtn) {
      const reading = this.speaking && (this.speakingVia === 'queue-sherpa' || this.speakingVia === 'queue-native' || this.speakingVia === 'queue-web');
      const label = speakBtn.querySelector('span');
      if (label) label.textContent = reading ? '停止朗读' : '朗读选中';
      const useEl = speakBtn.querySelector('use');
      if (useEl) useEl.setAttribute('href', reading ? '#i-stop' : '#i-volume');
      speakBtn.classList.toggle('reading', reading);
      speakBtn.disabled = !reading && this.vocabSelected.size === 0;
    }
    this.emit('vocab:selectBarRendered', { app: this, bar });
  }

  speakSelectedVocab() {
    // 朗读中再点 = 停止；否则按当前列表顺序朗读勾选的词
    if (this.speaking && (this.speakingVia === 'queue-sherpa' || this.speakingVia === 'queue-native' || this.speakingVia === 'queue-web')) {
      this.stopSpeaking();
      this.renderVocabSelectBar();
      return;
    }
    const selected = new Set(this.vocabSelected);
    const ordered = (this.userVocabList || [])
      .map(item => item.word)
      .filter(word => selected.has(word));
    if (ordered.length === 0) {
      this.showToast('请先勾选要朗读的单词');
      return;
    }
    this.speakEnglishQueue(ordered);
    this.renderVocabSelectBar();
  }

  // 批量标记掌握
  batchMarkVocabMastered() {
    if (!this.vocabSelected.size) { this.showToast('请先勾选单词'); return; }
    const words = Array.from(this.vocabSelected);
    words.forEach(word => {
      const item = this.findVocabItem(word);
      if (item) item.mastered = true;
    });
    this.saveUserVocab();
    this.showToast(`已将 ${words.length} 词标记为已掌握`);
    this.renderVocabListView();
  }

  // 批量移除（可撤销）
  batchRemoveVocab() {
    if (!this.vocabSelected.size) { this.showToast('请先勾选单词'); return; }
    const words = Array.from(this.vocabSelected);
    this.removeVocabWordsWithUndo(words);
    this.renderVocabListView();
  }

  // ================= 🏷️ 标签设置弹窗（单词或批量） =================
  openVocabTagPicker(words) {
    const list = Array.isArray(words) ? words.filter(Boolean) : [];
    if (!list.length || !this.dom.vocabTagDialog) return;
    this._tagPickerWords = list;

    // 候选标签 = 系统预设 + 全库已用标签；初始勾选 = 目标词标签的并集
    const candidates = [];
    this.$static.VOCAB_TAG_PRESETS.forEach(t => { if (!candidates.includes(t)) candidates.push(t); });
    (this.userVocabList || []).forEach(item => (item.tags || []).forEach(t => {
      if (!candidates.includes(t)) candidates.push(t);
    }));
    const union = new Set();
    list.forEach(word => {
      const item = this.findVocabItem(word);
      if (item) (item.tags || []).forEach(t => union.add(t));
    });

    if (this.dom.vocabTagSubtitle) {
      this.dom.vocabTagSubtitle.textContent = list.length === 1
        ? `为「${list[0]}」设置分类标签`
        : `为 ${list.length} 个单词批量设置分类标签`;
    }
    const rows = candidates.map(tag => `
      <button class="vocab-tag-option${union.has(tag) ? ' on' : ''}" type="button" data-tag="${this.escapeHtml(tag)}">
        <span class="vocab-tag-check"><svg class="ic" aria-hidden="true"><use href="#i-check"></use></svg></span>
        <span>${this.escapeHtml(tag)}</span>
      </button>
    `).join('');
    if (this.dom.vocabTagList) this.dom.vocabTagList.innerHTML = rows;
    if (this.dom.vocabTagInput) this.dom.vocabTagInput.value = '';
    this.dom.vocabTagDialog.classList.add('open');
  }

  closeVocabTagPicker() {
    if (this.dom.vocabTagDialog) this.dom.vocabTagDialog.classList.remove('open');
    this._tagPickerWords = null;
  }

  applyVocabTagPicker() {
    if (!this._tagPickerWords) { this.closeVocabTagPicker(); return; }
    // 勾选项 + 输入框新标签；自定义标签同时进入全库候选
    const tags = new Set();
    if (this.dom.vocabTagList) {
      this.dom.vocabTagList.querySelectorAll('.vocab-tag-option.on').forEach(row => {
        const t = row.dataset.tag;
        if (t) tags.add(t);
      });
    }
    const custom = this.dom.vocabTagInput ? this.dom.vocabTagInput.value.trim() : '';
    if (custom) tags.add(custom);
    const tagList = Array.from(tags);
    const changed = this.setVocabTags(this._tagPickerWords, tagList);
    this.closeVocabTagPicker();
    this.showToast(changed ? `已更新 ${changed} 个词的标签` : '标签未变化');
    if (this.vocabActiveTab === 'list') this.renderVocabListView();
    else if (this.vocabActiveTab === 'card') this.renderVocabCardView();
  }


  // ================= 🎯 自测：拼写 / 听音拼写 / 英译中 / 中译英 =================
  // 防止"看一眼觉得认识"的伪记忆：强制输出，结果自动进入记忆调度
  startVocabTest(mode) {
    if (!this.userVocabList || this.userVocabList.length === 0) return;
    if (mode === 'en2zh') {
      const distinctMeanings = new Set(
        this.userVocabList
          .map(i => String(i.meaning || '').trim().toLowerCase())
          .filter(Boolean)
      );
      if (distinctMeanings.size < 4) {
        this.showToast('英译中选择题至少需要 4 个带不同释义的生词，先去补充吧');
        return;
      }
    } else if (mode === 'zh2en') {
      const distinctWords = new Set(
        this.userVocabList
          .map(i => String(i.word || '').trim().toLowerCase())
          .filter(Boolean)
      );
      if (distinctWords.size < 4) {
        this.showToast('中译英选择题至少需要 4 个不同生词，先去收录吧');
        return;
      }
    }
    this.vocabTest = { mode, current: null, options: null, answered: false, attempts: 0, score: 0, total: 0, lastWord: '', revealAnswer: false };
    this.nextVocabTestQuestion();
  }

  endVocabTest() {
    if (this._vocabTestSpeakTimer) {
      clearTimeout(this._vocabTestSpeakTimer);
      this._vocabTestSpeakTimer = null;
    }
    this.stopSpeaking();
    this.vocabTest = null;
    this.renderVocabTestView();
  }

  // 出题：到期/顽固词优先，在前 10 名里随机，避开上一题
  pickVocabTestWord(excludeWord) {
    const now = Date.now();
    const pool = (this.userVocabList || []).slice().sort((a, b) => {
      const ra = this.vocabReviewRank(a, now);
      const rb = this.vocabReviewRank(b, now);
      if (ra !== rb) return ra - rb;
      return ((a.srs && a.srs.due) || 0) - ((b.srs && b.srs.due) || 0);
    });
    if (!pool.length) return null;
    let candidates = pool.slice(0, Math.min(10, pool.length)).filter(i => i.word !== excludeWord);
    if (!candidates.length) candidates = pool.filter(i => i.word !== excludeWord);
    if (!candidates.length) candidates = pool;
    if (!candidates.length) return null;
    return candidates[Math.floor(Math.random() * candidates.length)].word;
  }

  buildVocabChoiceOptions(item, mode) {
    const correct = mode === 'en2zh' ? (item.meaning || '（暂无释义）') : item.word;
    const shuffled = (this.userVocabList || []).filter(x => x.word !== item.word).sort(() => Math.random() - 0.5);
    const seen = new Set([String(correct).toLowerCase()]);
    const distractors = [];
    for (const o of shuffled) {
      const val = mode === 'en2zh' ? (o.meaning || '') : o.word;
      if (!val || seen.has(String(val).toLowerCase())) continue;
      seen.add(String(val).toLowerCase());
      distractors.push(val);
      if (distractors.length === 3) break;
    }
    const list = [correct].concat(distractors).sort(() => Math.random() - 0.5);
    return { correct, list };
  }

  nextVocabTestQuestion() {
    const t = this.vocabTest;
    if (!t) return;
    if (this._vocabTestSpeakTimer) {
      clearTimeout(this._vocabTestSpeakTimer);
      this._vocabTestSpeakTimer = null;
    }
    const word = this.pickVocabTestWord(t.lastWord);
    if (!word) {
      this.endVocabTest();
      return;
    }
    const item = this.findVocabItem(word);
    t.lastWord = word;
    t.current = word;
    t.answered = false;
    t.attempts = 0;
    t.revealAnswer = false;
    t._picked = '';
    t.options = (t.mode === 'en2zh' || t.mode === 'zh2en') && item
      ? this.buildVocabChoiceOptions(item, t.mode) : null;
    this.renderVocabTestView();
    if (t.mode === 'listen') {
      this._vocabTestSpeakTimer = setTimeout(() => {
        this._vocabTestSpeakTimer = null;
        if (!this.vocabTest || this.vocabTest.current !== word || this.vocabActiveTab !== 'test') return;
        if (this.dom.vocabModalOverlay && !this.dom.vocabModalOverlay.classList.contains('open')) return;
        this.speakEnglish(word);
      }, 150);
    }
  }

  // 答题结果回写 SRS：优先走 vocab_plus 的 applyVocabReview 以同步维护 item.fsrs 与 weakCount
  feedVocabTestResult(correct) {
    const t = this.vocabTest;
    if (!t) return;
    t.total += 1;
    if (correct) t.score += 1;
    const item = this.findVocabItem(t.current);
    if (item) {
      if (typeof this.applyVocabReview === 'function') {
        this.applyVocabReview(item.word, Boolean(correct));
      } else {
        if (!correct) item.mastered = false;
        this.scheduleVocabReview(item, correct ? 'good' : 'again');
        this.saveUserVocab();
      }
    }
  }

  answerVocabTestSpelling() {
    const t = this.vocabTest;
    if (!t || t.answered) return;
    const input = document.getElementById('vocab-test-input');
    const value = input ? input.value : '';
    const item = this.findVocabItem(t.current);
    if (!item) return;
    const verdict = this.checkVocabSpelling(value, item.word);
    if (verdict === 'wrong' && t.attempts < 1) {
      t.attempts += 1;
      this.renderVocabTestView('再想想：还有一次机会，注意拼写细节');
      return;
    }
    t.answered = true;
    this.feedVocabTestResult(verdict !== 'wrong');
    this.renderVocabTestView(verdict === 'near' ? `接近正确！正确拼写：${item.word}` : '');
  }

  revealVocabTestAnswer() {
    const t = this.vocabTest;
    if (!t || t.answered) return;
    t.answered = true;
    this.feedVocabTestResult(false);
    this.renderVocabTestView();
  }

  answerVocabTestChoice(value) {
    const t = this.vocabTest;
    if (!t || t.answered) return;
    t.answered = true;
    const correct = String(value) === String(t.options.correct);
    this.feedVocabTestResult(correct);
    this.renderVocabTestView(correct ? '' : `正确答案：${t.options.correct}`);
  }

  renderVocabTestView(hintText) {
    if (!this.dom.vocabTestBox) return;
    const t = this.vocabTest;

    if (!t) {
      this.dom.vocabTestBox.innerHTML = `
        <div class="vocab-test-intro">
          <h4>自测强化 · 拒绝"伪记忆"</h4>
          <p style="margin-top: 6px;">优先抽取到期词与顽固词，答题结果自动进入记忆调度。</p>
        </div>
        <div class="vocab-test-mode-grid">
          <button class="vocab-test-mode-card" data-mode="spell" type="button">
            <span class="vtm-title">✏️ 拼写默写</span>
            <span class="vtm-desc">看中文释义，拼写出英文单词</span>
          </button>
          <button class="vocab-test-mode-card" data-mode="listen" type="button">
            <span class="vtm-title">🔊 听音拼写</span>
            <span class="vtm-desc">听单词发音，拼写出英文单词</span>
          </button>
          <button class="vocab-test-mode-card" data-mode="en2zh" type="button">
            <span class="vtm-title">英 → 中</span>
            <span class="vtm-desc">看英文单词，选出正确释义</span>
          </button>
          <button class="vocab-test-mode-card" data-mode="zh2en" type="button">
            <span class="vtm-title">中 → 英</span>
            <span class="vtm-desc">看中文释义，选出正确单词</span>
          </button>
        </div>
      `;
      this.dom.vocabTestBox.querySelectorAll('.vocab-test-mode-card').forEach(btn => {
        btn.addEventListener('click', () => this.startVocabTest(btn.dataset.mode));
      });
      return;
    }

    const item = this.findVocabItem(t.current);
    if (!item) {
      this.vocabTest = null;
      this.renderVocabTestView();
      return;
    }

    const dictEntry = this.lookupDictEntry(this.normalizeDictText(item.word));
    const phoneticHtml = dictEntry && dictEntry.phonetic
      ? `<span class="vocab-test-phonetic">/${this.escapeHtml(dictEntry.phonetic.replace(/'/g, 'ˈ'))}/</span>` : '';

    let questionHtml = '';
    if (t.mode === 'spell' || t.mode === 'listen') {
      const prompt = t.mode === 'listen' ? '听发音 → 默写英文' : '中文释义 → 默写英文';
      const cn = t.mode === 'listen' ? '<span class="vocab-test-cn-mystery">•••••</span>' : this.escapeHtml(item.meaning || '（暂无释义）');
      const replay = t.mode === 'listen'
        ? `<button class="vocab-speak-btn big" id="vocab-test-replay-btn" type="button" title="重新播放">
             <svg class="ic" aria-hidden="true"><use href="#i-volume"></use></svg>
           </button>` : '';
      questionHtml = `
        <div class="vocab-test-prompt">${prompt}</div>
        <div class="vocab-test-cn">${cn}${replay}</div>
        ${t.answered ? '' : `
          <input type="text" id="vocab-test-input" class="vocab-test-input" placeholder="输入英文单词/词组"
                 autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
          <div class="vocab-test-actions">
            <button class="vocab-test-check-btn" id="vocab-test-check-btn" type="button">检查</button>
            <button class="vocab-test-skip-btn" id="vocab-test-reveal-btn" type="button">显示答案</button>
          </div>
        `}
      `;
    } else {
      const optionBtns = (t.options ? t.options.list : []).map((val, i) => {
        let cls = 'vocab-test-option';
        if (t.answered) {
          if (String(val) === String(t.options.correct)) cls += ' is-correct';
          else if (t._picked === String(val)) cls += ' is-wrong';
        }
        return `<button class="${cls}" data-value="${this.escapeHtml(val)}" type="button"
                        ${t.answered ? 'disabled' : ''}>
                  <i>${String.fromCharCode(65 + i)}</i><span>${this.escapeHtml(val)}</span>
                </button>`;
      }).join('');
      const head = t.mode === 'en2zh'
        ? `<div class="vocab-test-word-row">
             <span class="vocab-test-word">${this.escapeHtml(item.word)}</span>
             <button class="vocab-speak-btn big" id="vocab-test-speak-btn" type="button" title="朗读">
               <svg class="ic" aria-hidden="true"><use href="#i-volume"></use></svg>
             </button>
           </div>
           <div class="vocab-test-phonetic-row">${phoneticHtml}</div>`
        : `<div class="vocab-test-cn solo">${this.escapeHtml(item.meaning || '（暂无释义）')}</div>`;
      questionHtml = `
        <div class="vocab-test-prompt">${t.mode === 'en2zh' ? '选出正确释义' : '选出对应英文'}</div>
        ${head}
        <div class="vocab-test-options">${optionBtns}</div>
      `;
    }

    // 反馈区：并列渲染提示条与答案/例句卡，确保选择题答错与拼写 near 仍能看到完整释义与例句
    let feedbackHtml = '';
    if (hintText) {
      feedbackHtml += `<div class="vocab-test-hint">${this.escapeHtml(hintText)}</div>`;
    }
    if (t.answered) {
      const enrich = this.getVocabEnrichment(item.word);
      const ex = enrich && enrich.examples && enrich.examples[0];
      const bankEx = !ex ? this.findBankExample(item.word) : null;
      const example = ex || bankEx;
      feedbackHtml += `
        <div class="vocab-test-feedback">
          <div class="vocab-test-answer">答案：${this.escapeHtml(item.word)} <i>${this.escapeHtml(item.meaning || '')}</i></div>
          ${example ? `
            <div class="vocab-example-item">
              <div class="vocab-example-en">${this.escapeHtml(example.en)}<span class="vocab-example-badge${bankEx ? ' bank' : ''}">${bankEx ? '真题' : '精编'}</span></div>
              <div class="vocab-example-zh">${this.escapeHtml(example.zh)}</div>
            </div>` : ''}
        </div>
      `;
    }

    const navButtons = t.answered
      ? `<button class="vocab-test-next-btn" id="vocab-test-next-btn" type="button">下一题</button>`
      : '';

    this.dom.vocabTestBox.innerHTML = `
      <div class="vocab-test-topbar">
        <span class="vocab-test-stat">已答 ${t.total} · 正确 ${t.score}</span>
        <button class="vocab-test-end-btn" id="vocab-test-end-btn" type="button">结束练习</button>
      </div>
      <div class="vocab-test-card">
        ${questionHtml}
        ${feedbackHtml}
        ${navButtons}
      </div>
    `;

    const bind = (id, fn) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', fn);
    };
    bind('vocab-test-end-btn', () => this.endVocabTest());
    bind('vocab-test-next-btn', () => this.nextVocabTestQuestion());
    bind('vocab-test-check-btn', () => this.answerVocabTestSpelling());
    bind('vocab-test-reveal-btn', () => this.revealVocabTestAnswer());
    bind('vocab-test-replay-btn', () => this.speakEnglish(item.word));
    bind('vocab-test-speak-btn', () => this.speakEnglish(item.word));

    const input = document.getElementById('vocab-test-input');
    if (input) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.answerVocabTestSpelling();
        }
      });
      setTimeout(() => input.focus(), 60);
    }

    if (t.answered && (t.mode === 'en2zh' || t.mode === 'zh2en')) {
      // 回顾正确答案时朗读一遍，强化音形关联（en2zh 与 zh2en 均支持）
      if (this._vocabTestSpeakTimer) {
        clearTimeout(this._vocabTestSpeakTimer);
        this._vocabTestSpeakTimer = null;
      }
      const curWord = item.word;
      this._vocabTestSpeakTimer = setTimeout(() => {
        this._vocabTestSpeakTimer = null;
        if (!this.vocabTest || this.vocabTest.current !== curWord || this.vocabActiveTab !== 'test') return;
        if (this.dom.vocabModalOverlay && !this.dom.vocabModalOverlay.classList.contains('open')) return;
        this.speakEnglish(curWord);
      }, 200);
    }

    if (!t.answered && (t.mode === 'en2zh' || t.mode === 'zh2en')) {
      this.dom.vocabTestBox.querySelectorAll('.vocab-test-option').forEach(btn => {
        btn.addEventListener('click', () => {
          t._picked = btn.dataset.value;
          this.answerVocabTestChoice(btn.dataset.value);
        });
      });
    }
  }

  // 自定义添加生词弹窗（prefillWord：外部带入待录单词，如词典未收录时的手动添加入口）
  openAddWordDialog(prefillWord = '') {
    if (this.dom.addWordDialog) {
      this.dom.addWordDialog.classList.add('open');
      this.addWordAutoMeaning = '';
      if (this.dom.inputWord) {
        this.dom.inputWord.value = prefillWord;
        setTimeout(() => this.dom.inputWord.focus(), 100);
      }
      if (this.dom.inputMeaning) {
        this.dom.inputMeaning.value = '';
        if (prefillWord) this.autoFillWordMeaning(prefillWord);
      }
    }
  }

  // 手动加词时用内置离线词典自动带出完整释义；仅当释义框为空或仍是上次自动带出的内容时才写入
  autoFillWordMeaning(rawWord) {
    if (!this.dom.inputMeaning) return;
    const text = this.normalizeDictText(rawWord);
    if (!text) return;
    const hit = this.lookupDictEntry(text);
    if (!hit) return;
    const meaning = this.composeDictMeaning(hit);
    if (!meaning) return;
    // 释义输入框是单行 input，换行会被浏览器吞掉，转成分号连接
    const flatMeaning = meaning.replace(/\n+/g, '；');
    const current = this.dom.inputMeaning.value.trim();
    if (!current || current === this.addWordAutoMeaning) {
      this.dom.inputMeaning.value = flatMeaning;
      this.addWordAutoMeaning = flatMeaning;
    }
  }

  closeAddWordDialog() {
    if (this.dom.addWordDialog) {
      this.dom.addWordDialog.classList.remove('open');
    }
  }

  submitAddCustomWord() {
    const word = this.dom.inputWord ? this.dom.inputWord.value.trim() : '';
    const meaning = this.dom.inputMeaning ? this.dom.inputMeaning.value.trim() : '';

    if (!word) {
      this.showToast('请输入英文单词或专业术语');
      if (this.dom.inputWord) this.dom.inputWord.focus();
      return;
    }

    if (this.isWordInVocab(word)) {
      this.showToast('该单词已经在生词本中');
      this.closeAddWordDialog();
      return;
    }

    this.addWordToVocab(word, meaning);
    this.closeAddWordDialog();
    this.showToast(`成功添加生词: ${word}`);
    this.switchVocabTab(this.vocabActiveTab || 'list');
  }
}, {
  published: '_vocabTestSpeakTimer',
  inputs: 'dom speaking speakingVia userVocabList vocabActiveTab vocabSelected vocabTagFilter',
  state: '_tagPickerWords _vocabTestSpeakTimer addWordAutoMeaning vocabSelectMode vocabTest',
  elements: 'addWordDialog inputMeaning inputWord vocabModalOverlay vocabTagChipRow vocabTagDialog vocabTagInput' + ' ' +
    'vocabTagList vocabTagSubtitle vocabTestBox',
  services: 'addWordToVocab applyVocabReview checkVocabSpelling composeDictMeaning emit escapeHtml' + ' ' +
    'findBankExample findVocabItem getVocabEnrichment isWordInVocab lookupDictEntry normalizeDictText' + ' ' +
    'removeVocabWordsWithUndo renderVocabCardView renderVocabListView saveUserVocab scheduleVocabReview' + ' ' +
    'setVocabTags showToast speakEnglish speakEnglishQueue stopSpeaking switchVocabTab vocabReviewRank',
  statics: 'VOCAB_TAG_PRESETS'
});
