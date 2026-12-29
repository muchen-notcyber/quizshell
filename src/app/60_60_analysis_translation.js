// [分片→app.js] 英语题库的题目汉译、答案翻译、解析详情与解析生词角标｜只改分片；改完 npm run build:app
QuizFeatures.define(class AnalysisTranslation {
  // ================= 英语题库专属：题目汉译与答案翻译 =================
  // 1. 提取无答案的“题目汉译”（将【...】和中文字符的 [...] 替换为【______】，防止提前剧透做题）
  getStemTranslation(translation) {
    if (!translation) return '';
    return translation
      .replace(/【[^】]*】/g, '【______】')
      .replace(/\[[^\]]*[\u4e00-\u9fa5]+[^\]]*\]/g, '【______】');
  }

  // 2. 格式化“答案翻译”（先 HTML 转义再高亮【...】或 [...]，防止 XSS）
  formatAnswerTranslation(translation) {
    if (!translation) return '';
    return this.escapeHtml(String(translation))
      .replace(/【([^】]*)】/g, '<span class="trans-answer-highlight">【$1】</span>')
      .replace(/\[([^\]]*[\u4e00-\u9fa5]+[^\]]*)\]/g, '<span class="trans-answer-highlight">【$1】</span>');
  }

  renderAnalysisDetails(q, targetContainer) {
    const container = targetContainer || this.dom.analysisContentInner;
    if (!container) return;
    const isPracticeAnalysis = container === this.dom.analysisContentInner;

    // 若为主答题/背题解析区，将孪生易混题渲染到顶部的“考点直击与错题操作”综合方框内
    if (isPracticeAnalysis) {
      this.renderResultBannerTwin(q);
    }

    let html = '';

    // 保存的 AI 复习内容与个人笔记都优先展示，未填写的入口不占顶部。
    let noteHtml = '';
    const note = this.getQuestionNote(q.id);
    const hasAiNote = Boolean(note && window.AINotes &&
      typeof window.AINotes.parse === 'function' && window.AINotes.parse(note.text).some(group => group.kind === 'ai'));
    if (note) {
      noteHtml = `
        <div class="analysis-note-card${hasAiNote ? ' is-ai-note' : ''}" data-qid="${this.escapeHtml(q.id)}">
          <div class="analysis-note-body is-editable" data-note-action="inline-edit" title="点击编辑或删除">${window.AINotes ? window.AINotes.render(note.text) : this.escapeHtml(note.text).replace(/\n/g, '<br>')}</div>
        </div>
      `;
    } else {
      noteHtml = `
        <button type="button" class="analysis-note-empty-card" data-qid="${this.escapeHtml(q.id)}" data-note-action="inline-edit">
          <svg class="ic" aria-hidden="true"><use href="#i-pen"></use></svg>
          <span>添加笔记</span>
        </button>
      `;
    }

    // 1. 英语题库专属：核心生词卡片（考点记忆，可展开折叠；带一键加入/移出生词本交互）
    // 注：题目汉译/答案翻译已由题干下方汉译单卡承担，此处不再重复展示
    if (q.vocabList && q.vocabList.length > 0) {
      html += `
        <details class="analysis-collapse">
          <summary>
            <svg class="ic" aria-hidden="true"><use href="#i-chevron-down"></use></svg>
            <span>本题核心词汇 (${q.vocabList.length} 个)</span>
            <span class="analysis-collapse-hint">点击单词加入生词本</span>
          </summary>
          <div class="analysis-collapse-body">
            <div class="analysis-vocab-card">
              <div class="analysis-vocab-chips">
                ${q.vocabList.map(v => {
                  const isCollected = this.isWordInVocab(v.word);
                  const safeWord = this.escapeHtml(v.word);
                  const safeMeaning = this.escapeHtml(v.meaning || '');
                  return `
                    <div class="vocab-chip ${isCollected ? 'is-collected' : ''}" data-word="${safeWord}" data-meaning="${safeMeaning}" title="${isCollected ? '已在生词本中，点击移出' : '点击加入生词本'}">
                      <span class="vocab-chip-word">${safeWord}</span>
                      <span class="vocab-chip-meaning">${safeMeaning}</span>
                      <button class="vocab-chip-speak" data-speak="${safeWord}" type="button" title="单独朗读"><svg class="ic" aria-hidden="true"><use href="#i-volume"></use></svg></button>
                      <span class="vocab-chip-plus">${isCollected
                        ? '<svg class="ic" aria-hidden="true"><use href="#i-check"></use></svg>'
                        : '<svg class="ic" aria-hidden="true"><use href="#i-plus"></use></svg>'}</span>
                    </div>
                  `;
                }).join('')}
              </div>
            </div>
          </div>
        </details>
      `;
    }

    // 2. 原生题目详细解析（数据已清洗：只含真实解析正文与图片）
    // 英语题库常见"解析字段=题目翻译"的重复数据：与答案翻译卡内容一致时不再重复展示，
    // 否则解析区看起来"只有翻译"；此时自动展开核心词汇卡补位。
    let analysisRendered = false;
    let originalHtml = '';
    let richAnalysis = '';
    if (q.analysis && q.analysis.trim().length > 0) {
      const normCn = s => String(s || '').replace(/<[^>]*>/g, '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '');
      const a = normCn(q.analysis);
      const t = normCn(q.translation);
      const isDup = !!(a && t && (a === t ||
        (a.length > 10 && t.indexOf(a) !== -1) || (t.length > 10 && a.indexOf(t) !== -1)));
      const hasImg = /<img\b|data:image\//i.test(q.analysis);
      if (!isDup || hasImg) {
        analysisRendered = true;
        richAnalysis = this.formatRichText(q.analysis);
        originalHtml = `
          <div class="analysis-original-box"><strong>题库原文</strong>
            ${richAnalysis}
          </div>
        `;
      }
    }

    if (isPracticeAnalysis) {
      const plain = this.stripHtml(richAnalysis);
      const first = (plain.match(/^.*?(?:[。！？!?]|\.(?=\s)|$)/) || [''])[0].trim();
      const preview = !first || /\\\(|\$\$|&\w+;/.test(first) ? '' :
        first.length > 88 ? first.slice(0, 88) + '…' : first;
      const lead = document.getElementById('practice-analysis-lead');
      if (lead) {
        if (analysisRendered) {
          lead.textContent = Array.from(preview).length > 36 ? Array.from(preview).slice(0, 35).join('') + '…' : preview || '展开解析查看图文说明';
        } else if (note && note.text) {
          const cleanNote = String(note.text)
            .replace(/^——\s*AI\s+.*?——\s*$/gm, '')
            .replace(/【[^】]+】/g, '')
            .replace(/\s+/g, ' ')
            .trim();
          const noteFirst = (cleanNote.match(/^.*?(?:[。！？!?]|\.(?=\s)|$)/) || [''])[0].trim();
          lead.textContent = Array.from(noteFirst).length > 36
            ? Array.from(noteFirst).slice(0, 35).join('') + '…'
            : (noteFirst || '展开查看笔记');
        } else {
          lead.textContent = '本题暂无文字解析。';
        }
      }
      if (plain.length > 220) {
        const questionKey = JSON.stringify([this.currentBankId, q.id]);
        const previous = container.querySelector('details.analysis-long-details[open]');
        const keepOpen = previous?.dataset.questionKey === questionKey;
        originalHtml = `
          <div class="analysis-long">
            ${preview ? `<p class="analysis-long-preview">${this.escapeHtml(preview)}</p>` : ''}
            <details class="analysis-collapse analysis-long-details" data-question-key="${this.escapeHtml(questionKey)}"${keepOpen ? ' open' : ''}>
              <summary><span class="analysis-long-expand">查看完整解析</span><span class="analysis-long-collapse">收起完整解析</span></summary>
              ${originalHtml}
            </details>
          </div>`;
      }
    }

    // 个人笔记与 AI 复习内容共用标题下的首屏位置；无独立插槽时也排在原文之前。
    // An empty note entry does not count as explanation content.
    html = originalHtml + html;
    const section = typeof container.closest === 'function' ? container.closest('.analysis-content') : null;
    const aiNoteSlot = section && section.querySelector('.analysis-ai-note-slot');
    const showNoteFirst = Boolean(aiNoteSlot && note);
    if (!html.trim() && !showNoteFirst) {
      html = '<p class="analysis-empty-copy">本题暂无文字解析。</p>';
    }
    if (aiNoteSlot) aiNoteSlot.innerHTML = showNoteFirst ? noteHtml : '';
    container.innerHTML = (note && !showNoteFirst ? noteHtml : '') + html + (!note ? noteHtml : '');
    this.showLessonSources?.(q,container,note);
    this.setupImageFallbacks(container);
    this.bindAnalysisVocabChips(q, container);
    if (isPracticeAnalysis) this.syncPracticeReadingDesk();
    if (!analysisRendered) {
      // 没有真实解析正文（缺失或与翻译重复）时自动展开核心词汇卡补位，
      // 保证解析区始终有可读的实质内容
      const collapse = container.querySelector('details.analysis-collapse');
      if (collapse) collapse.open = true;
    }
    // AI 助教入口（识屏直读 + 外接 API 精讲），见 ai/ai_bootstrap.js


    if (window.AIAssistant && typeof window.AIAssistant.onAnalysisRendered === 'function') {
      window.AIAssistant.onAnalysisRendered(q, container);
    }
  }

  bindAnalysisVocabChips(q, container) {
    const scope = container || this.dom.analysisContentInner;
    if (!scope) return;
    const chips = scope.querySelectorAll('.vocab-chip');
    chips.forEach(chip => {
      chip.addEventListener('click', (e) => {
        // 点击朗读小喇叭时不触发收录/移出
        if (e.target.closest('.vocab-chip-speak')) return;
        e.stopPropagation();
        const word = chip.dataset.word;
        const meaning = chip.dataset.meaning;
        if (!word) return;

        if (this.isWordInVocab(word)) {
          if (!this.removeWordFromVocab(word)) return;
          chip.classList.remove('is-collected');
          const plusSpan = chip.querySelector('.vocab-chip-plus');
          if (plusSpan) plusSpan.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-plus"></use></svg>';
          chip.title = '点击加入生词本';
          this.showToast(`已从本机生词本移除 ${word}`);
        } else {
          this.addWordToVocab(word, meaning, q ? q.id : null);
          chip.classList.add('is-collected');
          const plusSpan = chip.querySelector('.vocab-chip-plus');
          if (plusSpan) plusSpan.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-check"></use></svg>';
          chip.title = '已在生词本中，点击移出';
          this.showToast(`已加入生词本: ${word}`);
        }
      });
    });
    // 单词旁小喇叭：单独朗读该词/词组
    scope.querySelectorAll('.vocab-chip-speak').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const word = btn.dataset.speak;
        if (word) this.speakEnglish(word);
      });
    });
  }

  toggleEnglishTranslation(forceState) {
    const dd = document.getElementById('question-more-dropdown');
    if (dd) dd.style.display = 'none';

    const nextState = typeof forceState === 'boolean' ? forceState : !this.showEnglishTranslation;
    this.showEnglishTranslation = nextState;
    safeStorage.set('quiz_show_english_trans', this.showEnglishTranslation ? 'true' : 'false');

    const q = this.getCurrentQuestion();
    const answers = this.getCurrentBankAnswers();
    const realRecord = q ? answers[q.id] : null;
    const isAnsweredOrRecite = Boolean(
      q && (this.isReciteMode || (realRecord && realRecord.answered && !this.isQuestionRecordHidden(q.id)))
    );

    if (this.dom.toggleStemTransBtn) {
      this.dom.toggleStemTransBtn.classList.toggle('active', this.showEnglishTranslation);
    }
    if (this.dom.stemTransBox) {
      const canShow = Boolean(this.showEnglishTranslation && q && q.translation && isAnsweredOrRecite);
      if (canShow) {
        this.dom.stemTransText.innerHTML = this.formatAnswerTranslation(q.translation);
        if (this.dom.stemTransBadge) this.dom.stemTransBadge.textContent = '题目汉译';
        const transCard = this.dom.stemTransBox.querySelector('.stem-trans-card');
        if (transCard) transCard.classList.add('is-answer');
      }
      this.dom.stemTransBox.style.display = canShow ? 'flex' : 'none';
    }
    if (!this.showEnglishTranslation) {
      this.showToast('已隐藏题目汉译（可在工具栏「题目汉译」重新开启）');
    } else if (isAnsweredOrRecite) {
      this.showToast('已显示题目汉译');
    } else {
      this.showToast('已开启题目汉译（答完题或背题模式下自动显示）');
    }
  }
}, {
  inputs: 'currentBankId dom isReciteMode',
  state: 'showEnglishTranslation',
  elements: 'analysisContentInner stemTransBadge stemTransBox stemTransText toggleStemTransBtn',
  services: 'addWordToVocab escapeHtml formatRichText getCurrentBankAnswers getCurrentQuestion getQuestionNote' + ' ' +
    'isQuestionRecordHidden isWordInVocab removeWordFromVocab renderResultBannerTwin setupImageFallbacks' + ' ' +
    'showLessonSources showToast speakEnglish stripHtml syncPracticeReadingDesk'
});
