// [分片→app.js] 划词汉译与朗读、顶部汉译卡、词典查词（轮机词典按需加载）｜只改分片；改完 npm run build:app
QuizFeatures.define(class SelectionDictionary {
  // ================= ✂️ 划词汉译 (长按/点选英文 → 顶部汉译卡) =================
  // Android WebView 原生长按即出文本选区与手柄，这里只负责监听选区、
  // 在屏幕顶部弹出汉译卡（含朗读/收录/透明度），练习与模考通用。

  // 划词生效范围：练习/模考的题干、选项与详细解析
  static TEXT_SELECT_SCOPE = '#question-title, .option-text, #analysis-ai-note-slot, #analysis-content-inner, #exam-question-title, #exam-analysis-inner';

  initTextSelectSpeak() {
    if (!this.dom.textSelectTransCard || this._textSelectBound) return;
    this._textSelectBound = true;

    // 拦截汉译卡上的按下事件，避免点击按钮时系统先收起文本选区
    // （透明度滑杆除外：它需要原生触摸拖动行为）
    const keepSelection = (e) => {
      if (e.target && e.target.closest && e.target.closest('.trans-opacity-slider')) return;
      e.preventDefault(); e.stopPropagation();
    };
    this.dom.textSelectTransCard.addEventListener('pointerdown', keepSelection);
    this.dom.textSelectTransCard.addEventListener('mousedown', keepSelection);

    // 选区变化：拖动系统选区手柄时朗读条实时跟随，选区消失即收起
    document.addEventListener('selectionchange', () => {
      // 同步记录选区存续/收起时刻：触摸收起选区后紧随的 click 不应误触选项作答
      const sel = window.getSelection ? window.getSelection() : null;
      const active = Boolean(sel && !sel.isCollapsed && String(sel).replace(/\s+/g, '').length > 0);
      if (active) {
        this._textSelEverActive = true;
      } else if (this._textSelEverActive) {
        this._textSelEverActive = false;
        this._textSelDismissAt = Date.now();
      }
      this._syncSelectionTapListener(active);
      if (this._textSelectRaf) clearTimeout(this._textSelectRaf);
      // setTimeout 防抖：页面被系统挂起时 rAF 会整体暂停，定时器更稳健
      this._textSelectRaf = setTimeout(() => {
        this._textSelectRaf = null;
        this.handleTextSelectionChange();
      }, 60);
    });

    // 记录最近触摸时刻：收起选区的拦截保护只对触摸操作生效，桌面鼠标选词作答不受影响
    window.addEventListener('touchstart', (e) => {
      this._lastTouchAt = Date.now();
      const t = e.changedTouches && e.changedTouches[0];
      if (t) this._tapStart = { x: t.clientX, y: t.clientY };
    }, { passive: true, capture: true });
    // 记录拖选/拖手柄手势：拖动过程中不做整词吸附，避免与用户手上的调整打架
    window.addEventListener('touchmove', () => { this._textSelGestureAt = Date.now(); }, { passive: true, capture: true });
    window.addEventListener('mousemove', (e) => {
      if (e.buttons) this._textSelGestureAt = Date.now();
    }, { passive: true, capture: true });

    // 鼠标按下与释放状态跟踪：鼠标拖选未松手时不强行做整词吸附，避免打架卡顿
    window.addEventListener('mousedown', (e) => {
      if (e.button === 0) {
        this._textMouseDown = true;
        this._tapStart = { x: e.clientX, y: e.clientY };
        this._mouseDownPos = { x: e.clientX, y: e.clientY, at: Date.now() };
      }
    }, { passive: true, capture: true });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) {
        this._textMouseDown = false;
        // 鼠标松开后延迟检查选区，进行单词吸附并展开卡片
        setTimeout(() => {
          const info = this.getSelectedTextInfo();
          if (info) {
            this._lastMouseSelectionAt = Date.now();
            this.applyWordSnap(info.sel);
            const snappedInfo = this.getSelectedTextInfo();
            if (snappedInfo && !this._textTransManuallyHidden) {
              this.renderTextTransCard(snappedInfo.text);
            }
          }
        }, 20);
      }
    }, { passive: true, capture: true });

    // 鼠标双击单词直接查词：桌面端核心流畅体验
    window.addEventListener('dblclick', (e) => {
      const el = e.target && e.target.nodeType === 1 ? e.target : (e.target && e.target.parentElement);
      if (!el || typeof el.closest !== 'function') return;
      if (el.closest(this.$static.TEXT_SELECT_SCOPE)) {
        setTimeout(() => {
          const info = this.getSelectedTextInfo();
          if (info) {
            this._lastMouseSelectionAt = Date.now();
            this._textTransManuallyHidden = false;
            this.renderTextTransCard(info.text);
          }
        }, 30);
      }
    }, true);

    // 点卡片以外的任何区域：自动收起选区并关闭汉译卡。
    // 汉译卡 z-index(601) 高于抽屉/弹窗/答题卡，不清掉就会叠在设置抽屉、
    // 答题卡、图片查看器等界面上形成遮挡；capture 阶段先于各业务入口处理。
    // 卡片内部的点击（朗读/收录/滑杆）不受影响；点哪查哪走 touchend / click 拦截。
    document.addEventListener('click', (e) => {
      const card = this.dom.textSelectTransCard;
      if (!card || card.style.display === 'none') return;

      // 1. 卡片内部的点击绝对不收起（支持 composedPath 穿透 SVG 内部元素）
      const path = (e.composedPath && e.composedPath()) || [];
      if (path.includes(card) || card.contains(e.target) || (e.target && e.target.closest && e.target.closest('.text-select-trans-card'))) {
        return;
      }

      // 2. 刚完成鼠标划词操作产生的伴随 click 绝不误关闭
      if (Date.now() - (this._lastMouseSelectionAt || 0) < 350) return;

      // 3. 鼠标拖拽产生的伴随 click 绝不误关闭
      if (this._mouseDownPos && Math.hypot(e.clientX - this._mouseDownPos.x, e.clientY - this._mouseDownPos.y) > 6) {
        return;
      }

      const el = e.target && e.target.nodeType === 1 ? e.target : (e.target && e.target.parentElement);
      if (el && typeof el.closest === 'function') {
        // 用户点击的是选项容器内部：核心交互意图是做题作答，收起卡片并放行作答！
        if (el.closest('.option-item')) {
          this.clearTextSelection();
          this.hideTextTransCard();
          return;
        }

        // 桌面端点哪查哪：若卡片已处于激活展开状态，轻点题干/解析里的任意英文单词直接平滑切换查询
        if (el.closest(this.$static.TEXT_SELECT_SCOPE)) {
          const wordRange = this.wordRangeAtPoint(e.clientX, e.clientY);
          if (wordRange) {
            const sel = window.getSelection();
            if (sel) {
              sel.removeAllRanges();
              sel.addRange(wordRange);
              this._textSelLastText = null;
              this._textTransManuallyHidden = false;
              this.handleTextSelectionChange();
            }
            return;
          }
        }
      }

      // 其余空白或无关区域点击：收起选区并关闭汉译卡
      this.clearTextSelection();
      this.hideTextTransCard();
    }, true);

    // 点哪查哪：仅在划词选区激活时按需挂载非 passive 的捕获级 touchend，平时刷题保持零阻塞
    this._selectionTapBound = false;
    this._onSelectionTapEnd = (e) => {
      if (!this.getSelectedTextInfo()) {
        this._syncSelectionTapListener(false);
        return;
      }
      if (!this._tapStart) return;
      const t = e.changedTouches && e.changedTouches[0];
      if (!t) return;
      // 位移超过阈值视为滚动或拖选，不拦截
      if (Math.hypot(t.clientX - this._tapStart.x, t.clientY - this._tapStart.y) > 12) return;
      const el = e.target && e.target.nodeType === 1 ? e.target : (e.target && e.target.parentElement);
      if (!el || !el.closest) return;
      // 用户轻触的是选项容器内部：核心交互意图是做题作答，绝不能拦截 click 事件！
      if (el.closest('.option-item')) {
        this.clearTextSelection();
        this.hideTextTransCard();
        return;
      }
      if (!el.closest(this.$static.TEXT_SELECT_SCOPE)) return;
      const wordRange = this.wordRangeAtPoint(t.clientX, t.clientY);
      if (!wordRange) return;
      e.preventDefault(); // 保住选区不被系统收起，也不会误触选项作答
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(wordRange);
      this._textSelLastText = null; // 视为新内容，恢复汉译卡自动弹出
    };

    // 触摸按下状态跟踪：拖动选区触角期间（手指未抬起）不做整词吸附，避免与用户调整打架
    window.addEventListener('touchstart', () => { this._textTouchDown = true; }, { passive: true, capture: true });
    const touchUp = (e) => { if (!e.touches || e.touches.length === 0) this._textTouchDown = false; };
    window.addEventListener('touchend', touchUp, { passive: true, capture: true });
    window.addEventListener('touchcancel', touchUp, { passive: true, capture: true });

    // 透明度持久化恢复
    this.textSelectOpacity = this.loadTextSelectOpacity();
    this.applyTextSelectOpacity();
  }

  isTextSelectableNode(node) {
    if (!node) return false;
    const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    if (!el || typeof el.closest !== 'function') return false;
    if (el.closest('input, textarea, select, [contenteditable="true"]')) return false;
    return Boolean(el.closest(this.$static.TEXT_SELECT_SCOPE));
  }

  getSelectedTextInfo() {
    const sel = window.getSelection ? window.getSelection() : null;
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const text = String(sel).replace(/\s+/g, ' ').trim();
    if (!text || !/[A-Za-z]/.test(text)) return null;
    if (!this.isTextSelectableNode(sel.anchorNode) && !this.isTextSelectableNode(sel.focusNode)) return null;
    return { text, sel };
  }

  handleTextSelectionChange() {
    const info = this.getSelectedTextInfo();
    if (!info) {
      // 🛡️ 卡片常驻防护：若卡片已展开，绝不因为选区临时折叠（如点击朗读/收录/滑杆等操作）而自动隐藏卡片！
      // 只有用户主动点击右上角关闭按钮[X]、点击页面空白非题干区域、或者答题/切题时才真正关闭。
      if (this.dom.textSelectTransCard && this.dom.textSelectTransCard.style.display !== 'none') {
        return;
      }
      return;
    }
    // 整词吸附：仅在手指与鼠标均已抬起时才做吸附，拖动手柄/鼠标拖拽过程中绝对不打扰
    const isDragging = this._textTouchDown || this._textMouseDown;
    if (!isDragging && Date.now() - (this._textSelGestureAt || 0) > 150) {
      if (this.applyWordSnap(info.sel)) return; // 选区被改写，等 selectionchange 再走一遍
    }
    // 划中新的内容时恢复自动弹卡（用户对旧内容手动关卡不影响新内容）
    if (info.text !== this._textSelLastText) {
      this._textSelLastText = info.text;
      this._textTransManuallyHidden = false;
    }
    // 划词即查：离线词典命中时自动展开汉译卡
    if (!this._textTransManuallyHidden) {
      this.renderTextTransCard(info.text);
    }
  }

  // 将选区两端吸附到完整单词边界；返回 true 表示选区已被改写
  applyWordSnap(sel) {
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    const snapped = this.snapRangeToWords(range);
    if (!snapped) return false;
    // 变化后才回写选区；回写触发的 selectionchange 会再次进入本逻辑并稳定收敛
    if (snapped.startContainer === range.startContainer && snapped.startOffset === range.startOffset &&
        snapped.endContainer === range.endContainer && snapped.endOffset === range.endOffset) {
      return false;
    }
    try {
      sel.removeAllRanges();
      sel.addRange(snapped);
      return true;
    } catch (e) { return false; }
  }

  // 计算整词吸附后的选区：单词字符集含连字符与撇号（medium-speed / engine's）
  snapRangeToWords(range) {
    const WORD = /[A-Za-z0-9'\-]/;
    const sc = range.startContainer, ec = range.endContainer;
    let so = range.startOffset, eo = range.endOffset;

    // 起点回退到词首：仅当起点前一字符属于单词（起点在词内）
    if (sc.nodeType === Node.TEXT_NODE && so > 0 && WORD.test(sc.textContent[so - 1])) {
      while (so > 0 && WORD.test(sc.textContent[so - 1])) so--;
    }
    // 终点前进到词尾：仅当终点前一字符属于单词（终点在词内），避免吞掉下一个单词
    if (ec.nodeType === Node.TEXT_NODE && eo > 0 && eo < ec.textContent.length &&
        WORD.test(ec.textContent[eo - 1]) && WORD.test(ec.textContent[eo])) {
      while (eo < ec.textContent.length && WORD.test(ec.textContent[eo])) eo++;
    }

    if (so === range.startOffset && eo === range.endOffset) return null;
    const r = document.createRange();
    try {
      r.setStart(sc, so);
      r.setEnd(ec, eo);
    } catch (e) { return null; }
    return r;
  }

  // 取屏幕坐标处的完整单词选区：点哪查哪的定位核心（仅命中划词范围内的英文词，
  // 点到汉译卡等覆盖层时返回 null，放行原生行为）
  wordRangeAtPoint(x, y) {
    if (typeof document.caretRangeFromPoint !== 'function') return null;
    let probe;
    try { probe = document.caretRangeFromPoint(x, y); } catch (e) { return null; }
    if (!probe || !probe.startContainer || probe.startContainer.nodeType !== Node.TEXT_NODE) return null;
    const node = probe.startContainer;
    const el = node.parentElement;
    if (!el || typeof el.closest !== 'function' || !el.closest(this.$static.TEXT_SELECT_SCOPE)) return null;
    const text = node.textContent;
    if (!text) return null;
    const WORD = /[A-Za-z0-9'\-]/;
    let off = Math.min(probe.startOffset, text.length);
    // 点在词间空隙时回退一格（视为点了它前面的词）
    if (!(off < text.length && WORD.test(text[off]))) {
      if (off > 0 && WORD.test(text[off - 1])) off--;
      else return null;
    }
    let s = off, e2 = off;
    while (s > 0 && WORD.test(text[s - 1])) s--;
    while (e2 < text.length && WORD.test(text[e2])) e2++;
    const word = text.slice(s, e2);
    if (!word || !/[A-Za-z]/.test(word)) return null;
    const range = document.createRange();
    try {
      range.setStart(node, s);
      range.setEnd(node, e2);
    } catch (e) { return null; }
    return range;
  }

  hideTextSelectBar() {
    // 兼容旧调用：收起选区并关闭汉译卡
    this.clearTextSelection();
    this.hideTextTransCard();
  }

  // ================= 🌈 划词工具透明度 =================

  loadTextSelectOpacity() {
    const v = parseFloat(safeStorage.get('quiz_textselect_opacity'));
    return (v >= 0.3 && v <= 1) ? v : 1;
  }

  applyTextSelectOpacity() {
    if (this.dom.textSelectTransCard) this.dom.textSelectTransCard.style.opacity = this.textSelectOpacity;
  }

  setTextSelectOpacity(v) {
    v = Math.min(1, Math.max(0.3, v));
    this.textSelectOpacity = v;
    safeStorage.set('quiz_textselect_opacity', String(v));
    this.applyTextSelectOpacity();
  }

  /** 按需挂载/卸载划词点哪查哪的非 passive 捕获监听，避免平时刷题拖慢滚动合成器。 */
  _syncSelectionTapListener(active) {
    if (!this._onSelectionTapEnd || typeof window === 'undefined' || !window.addEventListener) return;
    if (active && !this._selectionTapBound) {
      this._selectionTapBound = true;
      window.addEventListener('touchend', this._onSelectionTapEnd, { passive: false, capture: true });
    } else if (!active && this._selectionTapBound) {
      this._selectionTapBound = false;
      window.removeEventListener('touchend', this._onSelectionTapEnd, { capture: true });
    }
  }

  clearTextSelection() {
    try {
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
    } catch (e) { Diag.push('app', e); }
    this._syncSelectionTapListener(false);
  }

  // 朗读/停止当前划词内容；卡片常驻不因播放而关闭
  speakSelectedText() {
    const card = this.dom.textSelectTransCard;
    const wordFromCard = card ? (card.dataset.currentWord || (card.querySelector('.trans-word') && card.querySelector('.trans-word').textContent)) : null;
    const info = this.getSelectedTextInfo();
    const textToSpeak = (info && info.text) || wordFromCard || this._textSelLastText;
    if (!textToSpeak) {
      return;
    }
    if (this.speaking && this.speakingSource === 'selection') {
      this.stopSpeaking();
      return;
    }
    this.speakEnglish(textToSpeak, 'selection');
  }

  // ================= 📖 划词汉译 (离线词典: ECDICT + 题库专业词义) =================

  // 归一化划词文本：统一小写/撇号，剔除标点噪音与首尾连字符/撇号
  normalizeDictText(raw) {
    return String(raw || '')
      .toLowerCase()
      .replace(/[_’‘`“”]+/g, "'")
      .replace(/[^a-z0-9'\- /]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^['\-]+|['\-]+$/g, '');
  }

  // 单条查询：原形 -> exchange 屈折表 -> 轻量词形还原
  lookupDictEntry(word) {
    const D = window.MARINE_DICT;
    if (!D || !word) return null;
    const tryKey = (key) => {
      const marine = (D.m[key] || []).slice();
      const entry = D.w[key];
      if (!marine.length && !entry) return null;
      return {
        word: key,
        phonetic: entry ? entry[0] : '',
        marine,
        daily: entry ? entry[1] : ''
      };
    };
    const candidates = [word];
    // 名词所有格：engine's -> engine
    if (/'s$/.test(word)) candidates.push(word.replace(/'s$/, ''));
    if (D.f[word]) candidates.push(D.f[word]);
    // 轻量词形还原兜底（exchange 表未覆盖的复数/动词变形）
    const rules = [
      w => w.replace(/ies$/, 'y'),
      w => w.replace(/ves$/, 'f'),
      w => w.replace(/([^s])s$/, '$1'),
      w => w.replace(/es$/, ''),
      w => w.replace(/ied$/, 'y'),
      w => w.replace(/ed$/, ''),
      w => w.replace(/d$/, ''),
      w => w.replace(/ing$/, ''),
      w => w.replace(/ing$/, 'e'),
      w => w.replace(/(.)\1(ed|ing)$/, '$1')
    ];
    for (const rule of rules) {
      const c = rule(word);
      if (c && c !== word && /^[a-z][a-z' -]*$/.test(c)) candidates.push(c);
    }
    for (const c of candidates) {
      const hit = tryKey(c);
      if (hit) {
        // 若复数/变形词在 w 表中命中但缺 m 专业义，尝试从词形原形继承 m 专业义
        if (hit.marine.length === 0) {
          for (const base of candidates) {
            if (base !== c && D.m[base] && D.m[base].length) {
              hit.marine = D.m[base].slice();
              break;
            }
          }
        }
        return hit;
      }
    }
    return null;
  }

  // 查询划词文本：整串命中优先，2-3 词词组未收录则逐词拆解；
  // 连字符复合词（set-point / hand-wheel / watch-keepers）再走"拆词/去连字符"兜底
  lookupMarineDict(rawText) {
    const text = this.normalizeDictText(rawText);
    if (!text || !window.MARINE_DICT) return null;
    const tokens = text.split(' ').filter(t => /[a-z]/.test(t));
    if (tokens.length === 0) return null;

    let main = this.lookupDictEntry(text);
    let parts = null;
    if (!main && tokens.length > 1 && tokens.length <= 3) {
      parts = this._dictPhraseParts(tokens);
    }
    if (!main && !parts && /-/.test(text)) {
      // 拆连字符为词组：set-point -> set + point（只保留有释义的词段）
      const hyTokens = text.replace(/-/g, ' ').split(' ').filter(t => /[a-z]/.test(t));
      if (hyTokens.length >= 2 && hyTokens.length <= 3) {
        parts = this._dictPhraseParts(hyTokens);
      }
      // 拆词仍不中：去连字符成整词直查（handwheel 等连写词条）
      if (!parts) {
        main = this.lookupDictEntry(text.replace(/-/g, ''));
      }
    }
    if (!main && !parts) return null;
    return { text, main, parts };
  }

  _dictPhraseParts(tokens) {
    const hits = tokens.map(t => this.lookupDictEntry(t)).filter(Boolean);
    return hits.length > 0 ? hits : null;
  }

  // 组合完整中文释义：【轮机】专业义 + 日常义多词性行（\n 分隔，配合 pre-line 展示）
  composeDictMeaning(entry, maxDailyLines = 3) {
    if (!entry) return '';
    const marine = (entry.marine || []).join('；');
    const dailyLines = (entry.daily || '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, maxDailyLines);
    const parts = [];
    if (marine) parts.push(dailyLines.length ? `【轮机】${marine}` : marine);
    if (dailyLines.length) parts.push(dailyLines.join('\n'));
    return parts.join('\n');
  }

  hideTextTransCard() {
    this._transCardSeq = (this._transCardSeq || 0) + 1;
    this._lastTransCardPos = null;
    if (this.dom.textSelectTransCard) {
      this.dom.textSelectTransCard.style.display = 'none';
      this.dom.textSelectTransCard.style.left = '';
      this.dom.textSelectTransCard.style.top = '';
    }
  }

  // 渲染汉译卡：轮机专业义优先，其次日常义；词组未收录时逐词拆解展示
  renderTextTransCard(rawText) {
    if (this.examSession?.view==='running') return;
    const term=this.getCurrentQuestion?.()?.vocabList?.find(v=>v.word.toLowerCase()===String(rawText).trim().toLowerCase() && v.meaning);
    const card = this.dom.textSelectTransCard;
    if (!card) return;
    if (!window.MARINE_DICT && !term) {
      // 词典懒加载未就绪：记录当前题目与请求令牌，加载完成后校验上下文再重放
      const reqSeq = (this._transCardSeq = (this._transCardSeq || 0) + 1);
      const curQ = typeof this.getCurrentQuestion === 'function' ? this.getCurrentQuestion() : null;
      const reqQId = curQ ? String(curQ.id) : null;
      MarineDictLoader.ensure().then(ok => {
        if (!ok || reqSeq !== this._transCardSeq) return;
        const nowQ = typeof this.getCurrentQuestion === 'function' ? this.getCurrentQuestion() : null;
        if (reqQId && (!nowQ || String(nowQ.id) !== reqQId)) return;
        const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
        if (sel && sel.isCollapsed) return;
        this.renderTextTransCard(rawText);
      });
      return;
    }
    const result = (window.MARINE_DICT && this.lookupMarineDict(rawText)) ||
      (term && {main:{word:term.word,marine:[]}});
    if (result) this.useLessonHelp('word');
    if (!result) {
      this.hideTextTransCard();
      return;
    }

    const esc = s => this.escapeHtml(s || '');
    const section = (label, cls, body) => `
      <div class="trans-sense">
        <span class="trans-sense-badge ${cls}">${label}</span>
        <div class="trans-sense-body">${body}</div>
      </div>`;
    // 头部：关闭按钮；操作行：朗读 + 收录生词本
    const closeBtn = `
      <button id="text-select-close-btn" class="trans-close-btn" type="button" title="关闭" aria-label="关闭汉译卡">
        <svg class="ic" aria-hidden="true"><use href="#i-x"></use></svg>
      </button>`;
    const speakBtn = `
      <button id="text-select-speak-btn" class="trans-vocab-btn trans-speak-btn" type="button" title="朗读所选英文">
        <svg class="ic" aria-hidden="true"><use id="text-select-speak-icon" href="#i-volume"></use></svg>
        <span id="text-select-speak-label">朗读</span>
      </button>`;

    let bodyHtml = '';
    let vocabBtn = '';
    if (result.main) {
      const e = result.main;
      const display = String(rawText || '').replace(/\s+/g, ' ').trim().slice(0, 40) || e.word;
      const phon = e.phonetic ? `<span class="trans-phonetic">/${esc(e.phonetic.replace(/'/g, 'ˈ'))}/</span>` : '';
      bodyHtml += `<div class="trans-word-row"><span class="trans-word">${esc(display)}</span>${phon}</div>`;
      if (term) bodyHtml+=section('题库专业义','marine',esc(term.meaning)+'<br>'+esc(this.stripHtml(this.readingText(this.getCurrentQuestion()))));
      if (e.marine.length) {
        bodyHtml += section('轮机', 'marine', esc(e.marine.join('；')));
      }
      if (e.daily) {
        const firstLines = e.daily.split('\n').slice(0, 2).map(esc).join('<br>');
        bodyHtml += section('日常', 'daily', firstLines);
      }
      const meaning = this.composeDictMeaning(e);
      vocabBtn = this.renderTransVocabBtn(e.word, term?.meaning||meaning);
    } else if (result.parts) {
      const display = String(rawText || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      bodyHtml += `<div class="trans-word-row"><span class="trans-word">${esc(display)}</span><span class="trans-phrase-tip">词组未收录，逐词释义</span></div>`;
      bodyHtml += result.parts.map(p => {
        const sense = p.marine.length ? p.marine.join('；') : (p.daily.split('\n')[0] || '');
        return `<div class="trans-part-row"><span class="trans-part-word">${esc(p.word)}</span><span class="trans-part-meaning">${esc(sense)}</span></div>`;
      }).join('');
      if (result.parts.length === 1) {
        const p = result.parts[0];
        const meaning = this.composeDictMeaning(p);
        vocabBtn = this.renderTransVocabBtn(p.word, meaning);
      }
    }

    if (!bodyHtml) {
      this.hideTextTransCard();
      return;
    }
    // 透明度调节滑杆（持久化，作用于整张汉译卡）
    const opacityPct = Math.round((this.textSelectOpacity || 1) * 100);
    const opacityRow = `
      <div class="trans-opacity-row">
        <svg class="ic" aria-hidden="true"><use href="#i-eye"></use></svg>
        <input type="range" class="trans-opacity-slider" min="30" max="100" step="5" value="${opacityPct}" aria-label="调节汉译卡透明度">
        <span class="trans-opacity-val">${opacityPct}%</span>
      </div>`;
    card.dataset.currentWord = (result.main && result.main.word) || result.text || rawText;
    card.innerHTML = `
      <div class="trans-head-row">${closeBtn}</div>
      ${bodyHtml}
      <div class="trans-actions-row">${speakBtn}${vocabBtn}</div>
      ${opacityRow}`;
    card.style.display = 'block';
    this.bindTransCardEvents();
    // 贴词动态定位：卡片跟着选中的单词走，而不是永远钉在屏幕顶部
    this.positionTextTransCard();
  }

  // 划词卡贴词定位：优先显示在选区下方，空间不足移到上方；水平随选区居中并夹在屏内。
  // 顶部避开 sticky 头部高度，底部给答题 Dock 留位；无有效选区坐标时回退默认顶部居中。
  positionTextTransCard() {
    const card = this.dom.textSelectTransCard;
    if (!card || card.style.display === 'none') return;
    let rect = null;
    try {
      const sel = window.getSelection ? window.getSelection() : null;
      if (sel && sel.rangeCount && !sel.isCollapsed) rect = sel.getRangeAt(0).getBoundingClientRect();
    } catch (e) { rect = null; }
    if (!this._transCardResizeBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this._transCardResizeBound = true;
      const clampVisibleCard = () => {
        if (this.dom.textSelectTransCard && this.dom.textSelectTransCard.style.display !== 'none') {
          this.positionTextTransCard();
        }
      };
      window.addEventListener('resize', clampVisibleCard);
      window.addEventListener('orientationchange', clampVisibleCard);
      if (window.visualViewport && typeof window.visualViewport.addEventListener === 'function') {
        window.visualViewport.addEventListener('resize', clampVisibleCard);
      }
    }
    if (!rect || (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.left === 0)) {
      // 保持已有位置并按当前视口重新夹取，避免横竖屏切换或失焦时掉出屏幕边界
      if (this._lastTransCardPos) {
        const vw = (window.visualViewport && window.visualViewport.width) || window.innerWidth || 390;
        const vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight || 844;
        const cw = card.offsetWidth || 320;
        const ch = card.offsetHeight || 160;
        const clampedLeft = Math.round(Math.max(10, Math.min(Math.max(10, vw - cw - 10), this._lastTransCardPos.left)));
        const clampedTop = Math.round(Math.max(10, Math.min(Math.max(10, vh - ch - 84), this._lastTransCardPos.top)));
        this._lastTransCardPos = { left: clampedLeft, top: clampedTop };
        card.style.transform = 'none';
        card.style.left = this._lastTransCardPos.left + 'px';
        card.style.top = this._lastTransCardPos.top + 'px';
      }
      return;
    }
    if (typeof FloatingAnchor !== 'undefined' && typeof FloatingAnchor.positionRect === 'function') {
      const pos = FloatingAnchor.positionRect(rect, card, {
        offset: 8,
        padding: 10,
        topClear: 8,
        bottomClear: 84,
        align: 'center',
        fallbackWidth: 320,
        fallbackHeight: 160
      });
      if (pos) {
        this._lastTransCardPos = { left: pos.left, top: pos.top };
      }
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cw = card.offsetWidth || 320;
    const ch = card.offsetHeight || 160;
    const margin = 10;
    const topLimit = 8;
    const dockClear = 84; // 底部 Dock 高度 + 安全间距
    // 水平：随选区中心，夹在屏幕内
    let left = rect.left + rect.width / 2 - cw / 2;
    left = Math.max(margin, Math.min(vw - cw - margin, left));
    // 垂直：下方优先，放不下且上方充裕则移到上方，再不行就近夹取
    const below = rect.bottom + 8;
    const above = rect.top - ch - 8;
    let top;
    if (below + ch <= vh - dockClear || above < topLimit) {
      top = below;
    } else {
      top = above;
    }
    top = Math.max(topLimit, Math.min(top, Math.max(topLimit, vh - dockClear - ch)));
    const finalLeft = Math.round(left);
    const finalTop = Math.round(top);
    this._lastTransCardPos = { left: finalLeft, top: finalTop };
    card.style.transform = 'none';
    card.style.left = finalLeft + 'px';
    card.style.top = finalTop + 'px';
  }

  renderTransVocabBtn(word, meaning) {
    const inVocab = this.isWordInVocab(word);
    return `
      <button class="trans-vocab-btn${inVocab ? ' is-collected' : ''}" type="button"
              data-word="${this.escapeHtml(word)}" data-meaning="${this.escapeHtml(meaning || '')}">
        <svg class="ic" aria-hidden="true"><use href="#${inVocab ? 'i-check' : 'i-plus'}"></use></svg>
        <span>${inVocab ? '已在生词本' : '加入生词本'}</span>
      </button>`;
  }

  bindTransCardEvents() {
    const card = this.dom.textSelectTransCard;
    if (!card) return;

    // 交互状态标记：防止鼠标点击卡片内控件时触发 selectionchange 关卡
    const markInteracting = () => {
      this._clickingTransCard = true;
      clearTimeout(this._clickingTransCardTimer);
      this._clickingTransCardTimer = setTimeout(() => {
        this._clickingTransCard = false;
      }, 1200);
    };
    if (card.dataset.interactBound !== '1') {
      card.dataset.interactBound = '1';
      card.addEventListener('pointerdown', markInteracting);
      card.addEventListener('mousedown', markInteracting);
      card.addEventListener('click', (e) => {
        e.stopPropagation();
        markInteracting();
      });
    }

    // 卡片内固定按钮只在首次绑定（重渲染生词按钮后不重复挂监听）
    const bindOnce = (el, ev, fn) => {
      if (!el || el.dataset.bound === '1') return;
      el.dataset.bound = '1';
      el.addEventListener(ev, fn);
    };
    bindOnce(card.querySelector('#text-select-close-btn'), 'click', (e) => {
      e.stopPropagation();
      this.clearTextSelection();
      this.hideTextTransCard();
    });

    const speakBtn = card.querySelector('#text-select-speak-btn');
    if (speakBtn && speakBtn.dataset.mdBound !== '1') {
      speakBtn.dataset.mdBound = '1';
      // 阻止 mousedown 导致选区折叠或失焦，不拦截 pointerdown 以确保点击事件顺利发出
      speakBtn.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); markInteracting(); });
    }
    bindOnce(speakBtn, 'click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      markInteracting();
      this.speakSelectedText();
    });
    // 生词收录按钮：必须精确匹配带 data-word 的收录键。
    // 坑：朗读按钮也带 trans-vocab-btn 类（trans-vocab-btn trans-speak-btn）且排在前面，
    // 用 '.trans-vocab-btn' 会把收录监听绑到朗读键上，"加入生词本"点了没反应。
    const vocabBtn = card.querySelector('.trans-vocab-btn[data-word]');
    if (vocabBtn && vocabBtn.dataset.bound !== '1') {
      vocabBtn.dataset.bound = '1';
      vocabBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const word = vocabBtn.dataset.word;
        const meaning = vocabBtn.dataset.meaning || '';
        if (!word) return;
        if (this.isWordInVocab(word)) {
          if (!this.removeWordFromVocab(word)) return;
          this.showToast(`已从本机生词本移除 ${word}`);
        } else {
          this.addWordToVocab(word, meaning, this.getCurrentQuestion()?.id);
          this.showToast(`已加入生词本: ${word}`);
        }
        // 只重渲染生词按钮状态（新元素无 bound 标记，重入本函数即可绑定）
        const wrap = document.createElement('div');
        wrap.innerHTML = this.renderTransVocabBtn(word, meaning);
        vocabBtn.replaceWith(wrap.firstElementChild);
        this.bindTransCardEvents();
      });
    }
    // 透明度滑杆：拖动实时生效并持久化（pointerdown 冒泡到卡的 keepSelection 已被阻止清选区）
    const slider = card.querySelector('.trans-opacity-slider');
    if (slider && slider.dataset.sliderBound !== '1') {
      slider.dataset.sliderBound = '1';
      slider.addEventListener('input', () => {
        const valEl = card.querySelector('.trans-opacity-val');
        const v = parseInt(slider.value, 10) / 100;
        this.setTextSelectOpacity(v);
        if (valEl) valEl.textContent = `${slider.value}%`;
      });
    }
  }
}, {
  published: '_lastTouchAt',
  inputs: 'dom examSession speaking speakingSource',
  state: '_clickingTransCard _clickingTransCardTimer _lastMouseSelectionAt _lastTouchAt _lastTransCardPos' + ' ' +
    '_mouseDownPos _onSelectionTapEnd _selectionTapBound _tapStart _textMouseDown _textSelDismissAt' + ' ' +
    '_textSelEverActive _textSelGestureAt _textSelLastText _textSelectBound _textSelectRaf _textTouchDown' + ' ' +
    '_textTransManuallyHidden _transCardResizeBound _transCardSeq textSelectOpacity',
  elements: 'textSelectTransCard',
  services: 'addWordToVocab escapeHtml getCurrentQuestion isWordInVocab readingText removeWordFromVocab showToast' + ' ' +
    'speakEnglish stopSpeaking stripHtml useLessonHelp',
  statics: 'TEXT_SELECT_SCOPE'
});
