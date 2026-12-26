// [分片→vocab_plus.js] 卡片背诵视图与「我的词库」列表视图｜只改分片；改完 npm run build:parts
  // ================= 卡片背诵视图（覆盖） =================
  proto.buildVocabReciteList = function () {
    var all = (this.userVocabList || []).map(normItem);
    if (this.vocabCardOrder !== 'due') return all;
    var now = Date.now();
    var rank = function (it) {
      if (!it.srs || !it.srs.due) return 2;
      return it.srs.due <= now ? 0 : 1;
    };
    return all.slice().sort(function (a, b) {
      var ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      if (ra === 2) return 0;
      return a.srs.due - b.srs.due;
    });
  };

  proto.renderVocabCardView = function () {
    var box = this.dom.vocabCardBox;
    if (!box) return;
    this._vpState();

    var all = this.userVocabList || [];
    if (all.length === 0) {
      box.innerHTML = '<div class="vocab-empty-tip"><h4>生词本暂无词汇</h4>' +
        '<p style="margin-top: 6px;">在练习轮机英语题目时，长按选中英文单词或词组，</p>' +
        '<p>在悬浮卡中即可查看汉译并一键收录生词本！</p></div>';
      return;
    }

    var list = this._vpReciteList = this.buildVocabReciteList();
    if (this.vocabReciteIndex >= list.length) this.vocabReciteIndex = 0;
    if (this.vocabReciteIndex < 0) this.vocabReciteIndex = list.length - 1;
    var item = normItem(list[this.vocabReciteIndex]);

    if (this.vocabCardSpeakWord !== item.word) {
      this.vocabCardSpeakWord = item.word;
      this.stopSpeaking();
    }

    var dictEntry = this.lookupDictEntry(this.normalizeDictText(item.word));
    var phoneticHtml = dictEntry && dictEntry.phonetic
      ? '<div class="flashcard-phonetic">/' + esc(dictEntry.phonetic.replace(/'/g, 'ˈ')) + '/</div>' : '';

    // 状态徽标：SRS 进度 + 到期 + 重要性星级
    var dueText = this.formatVocabDue(item);
    var dueCls = (!item.srs || !item.srs.due) ? 'is-none' : (item.srs.due <= Date.now() ? 'is-due' : '');
    var stageText = item.srs && item.srs.due ? '记忆阶段 ' + (item.srs.stage + 1) : '未入计划';
    var stars = '';
    for (var si = 0; si < 2; si++) {
      stars += '<svg class="ic' + (item.importance > si ? ' vp-star-on' : '') + '" aria-hidden="true"><use href="#i-star-fill"></use></svg>';
    }
    var starTitle = '点击切换重要性（当前：' + IMPORTANCE_LABELS[item.importance] + '）';

    // 翻面后的增强内容：例句 / 词根 / 图解
    var exHtml = '', rootsHtml = '', imgHtml = '';
    if (this.vocabCardRevealed) {
      var ex = this.findVocabExample(item.word);
      if (ex) {
        exHtml = '<div class="vp-fc-section">' +
          '<div class="vp-fc-label"><svg class="ic" aria-hidden="true"><use href="#i-book"></use></svg><span>轮机例句</span></div>' +
          '<div class="vp-fc-example"><p class="vp-ex-en">' + esc(ex.en) + '</p><p class="vp-ex-zh">' + esc(ex.zh) + '</p></div></div>';
      }
      var roots = this.findVocabRoots(item.word);
      if (roots && roots.parts && roots.parts.length > 1) {
        var chips = roots.parts.map(function (p) {
          return '<span class="vp-root-chip"><b>' + esc(p[0]) + '</b>' + (p[1] ? '<i>' + esc(p[1]) + '</i>' : '') + '</span>';
        }).join('<span class="vp-root-plus">+</span>');
        rootsHtml = '<div class="vp-fc-section">' +
          '<div class="vp-fc-label"><svg class="ic" aria-hidden="true"><use href="#i-layers"></use></svg><span>词根拆解</span></div>' +
          '<div class="vp-fc-roots">' + chips + '</div>' +
          (roots.note ? '<p class="vp-root-note">' + esc(roots.note) + '</p>' : '') + '</div>';
      }
      var img = this.findVocabImage(item.word);
      if (img) {
        imgHtml = '<div class="vp-fc-section">' +
          '<div class="vp-fc-label"><svg class="ic" aria-hidden="true"><use href="#i-eye"></use></svg><span>图解 · ' + esc(img.label || '') + '</span></div>' +
          '<div class="vp-diagram">' + img.svg + '</div></div>';
      }
    }

    box.innerHTML =
      '<div class="flashcard-card">' +
        '<div class="flashcard-progress">' +
          '<button id="vp-card-back-btn" class="vp-order-btn" type="button" title="返回我的词库">‹ 返回词库</button>' +
          '<span class="flashcard-progress-pill">词汇卡片 ' + (this.vocabReciteIndex + 1) + ' / ' + list.length + '</span>' +
          '<button id="vp-card-order-btn" class="vp-order-btn" type="button" title="切换背诵顺序">' +
            (this.vocabCardOrder === 'due' ? '到期优先' : '顺序背诵') + '</button>' +
        '</div>' +
        '<div class="vp-card-meta-row">' +
          '<span class="vp-due-pill ' + dueCls + '" title="SRS 复习计划">' +
            '<svg class="ic" aria-hidden="true"><use href="#i-rotate"></use></svg><span>' + esc(dueText) + '</span>' +
            (item.srs && item.srs.due ? '<i class="vp-due-stage">' + stageText + '</i>' : '') + '</span>' +
          '<span class="vp-card-meta-actions">' +
            '<button id="vp-card-edit-btn" class="vp-order-btn" type="button" title="编辑释义 / 标签 / 重要性">管理</button>' +
            '<button id="vp-card-star-btn" class="vp-star-btn' + (item.importance ? ' on' : '') + '" type="button" title="' + esc(starTitle) + '">' + stars + '</button>' +
          '</span>' +
        '</div>' +
        '<div class="flashcard-word"><span>' + esc(item.word) + '</span>' +
          '<button class="vocab-speak-btn big" id="vocab-card-speak-btn" data-word="' + esc(item.word) + '" type="button" title="朗读单词">' +
            '<svg class="ic" aria-hidden="true"><use href="#i-volume"></use></svg></button></div>' +
        phoneticHtml +
        (this.vocabCardRevealed
          ? '<div class="flashcard-meaning-box"><div class="flashcard-meaning-title">中文释义</div>' +
            '<div class="flashcard-meaning-text">' + (item.meaning ? esc(item.meaning) : '暂无释义') + '</div></div>' + exHtml + rootsHtml + imgHtml
          : '<button class="flashcard-reveal-btn" id="vocab-card-reveal-btn">点击查看中文释义</button>') +
        '<div class="flashcard-actions-row">' +
          '<button class="flashcard-action-btn unmastered" id="vocab-card-unmaster-btn">' + (item.mastered ? '标记为未掌握' : '需强化') + '</button>' +
          (typeof window !== 'undefined' && window.FSRSEngine ? '<button class="flashcard-action-btn" id="vocab-card-fuzzy-btn" style="background:rgba(245,158,11,0.12); color:#d97706; border:1px solid currentColor;">模糊</button>' : '') +
          '<button class="flashcard-action-btn mastered" id="vocab-card-master-btn">' + (item.mastered ? '已掌握 (下一词)' : '记住了') + '</button>' +
        '</div>' +
      '</div>' +
      '<div class="flashcard-nav-row">' +
        '<button class="flashcard-nav-link" id="vocab-card-prev-btn">上一个</button>' +
        '<button class="flashcard-nav-link" id="vocab-card-del-btn" style="color: var(--error);">移出生词本</button>' +
        '<button class="flashcard-nav-link" id="vocab-card-next-btn">下一个</button>' +
      '</div>';

    this.prepareVocabDeck?.(box);
    var self = this;
    var advance = function (direction) {
      var next = function () {
        self.vocabCardRevealed = false;
        self.vocabReciteIndex = (self.vocabReciteIndex + 1) % self._vpReciteList.length;
        self.renderVocabCardView();
      };
      if (self.animateVocabDeckExit) self.animateVocabDeckExit(direction, next);
      else next();
    };

    var revealBtn = document.getElementById('vocab-card-reveal-btn');
    if (revealBtn) revealBtn.addEventListener('click', function () { if (self.revealVocabDeck) self.revealVocabDeck(); else { self.vocabCardRevealed = true; self.renderVocabCardView(); } });

    var backBtn = document.getElementById('vp-card-back-btn');
    if (backBtn) backBtn.addEventListener('click', function () {
      self.vocabCardRevealed = false;
      self.switchVocabTab('list');
    });

    var editBtn = document.getElementById('vp-card-edit-btn');
    if (editBtn) editBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      self.openVocabWordDialog(item.word);
    });

    var cardSpeakBtn = document.getElementById('vocab-card-speak-btn');
    if (cardSpeakBtn) cardSpeakBtn.addEventListener('click', function (e) { e.stopPropagation(); self.speakEnglish(item.word); });

    var orderBtn = document.getElementById('vp-card-order-btn');
    if (orderBtn) orderBtn.addEventListener('click', function () {
      self.vocabCardOrder = self.vocabCardOrder === 'due' ? 'list' : 'due';
      self.vocabReciteIndex = 0;
      self.vocabCardRevealed = false;
      self.renderVocabCardView();
      if (self.vocabCardOrder === 'due') {
        var due = self.getVocabDueCount();
        self.showToast(due > 0 ? '已按复习到期优先排列（' + due + ' 词今日到期）' : '暂无到期词，已按最近到期排列');
      }
    });

    var starBtn = document.getElementById('vp-card-star-btn');
    if (starBtn) starBtn.addEventListener('click', function () {
      item.importance = (item.importance + 1) % 3;
      item.stars = item.importance;
      self.saveUserVocab();
      self.renderVocabCardView();
      self.showToast(IMPORTANCE_LABELS[item.importance]);
    });

    var unmasterBtn = document.getElementById('vocab-card-unmaster-btn');
    if (unmasterBtn) unmasterBtn.addEventListener('click', function () {
      self.applyVocabReview(item.word, false);
      self.showToast('已记入强化：按 FSRS 记忆调度尽快复现「' + item.word + '」');
      advance('left');
    });

    var fuzzyBtn = document.getElementById('vocab-card-fuzzy-btn');
    if (fuzzyBtn) fuzzyBtn.addEventListener('click', function () {
      var itF = self.applyVocabReview(item.word, 'fuzzy');
      var daysF = itF ? ((itF.srs && itF.srs.interval) || 1) : 1;
      self.showToast('模糊巩固 · 约 ' + daysF + ' 天后复查「' + item.word + '」');
      advance('left');
    });

    var masterBtn = document.getElementById('vocab-card-master-btn');
    if (masterBtn) masterBtn.addEventListener('click', function () {
      var it = self.applyVocabReview(item.word, true);
      var days = it ? ((it.srs && it.srs.interval) || srsDays(it.srs && it.srs.stage)) : 3;
      self.showToast('下次复习：' + (days <= 1 ? '明天' : days + '天后') + '「' + item.word + '」');
      advance('right');
    });

    var prevBtn = document.getElementById('vocab-card-prev-btn');
    if (prevBtn) prevBtn.addEventListener('click', function () {
      self.vocabCardRevealed = false;
      self.vocabReciteIndex = (self.vocabReciteIndex - 1 + self._vpReciteList.length) % self._vpReciteList.length;
      self.renderVocabCardView();
    });

    var nextBtn = document.getElementById('vocab-card-next-btn');
    if (nextBtn) nextBtn.addEventListener('click', advance);

    var delBtn = document.getElementById('vocab-card-del-btn');
    if (delBtn) delBtn.addEventListener('click', function () {
      var word = item.word;
      self.removeWordsWithUndo([word]);
      self.vocabCardRevealed = false;
      if (!self.userVocabList || self.userVocabList.length === 0) { self.renderVocabCardView(); return; }
      if (self.vocabReciteIndex >= self._vpReciteList.length) {
        self.vocabReciteIndex = Math.max(0, self._vpReciteList.length - 1);
      }
      self.renderVocabCardView();
    });

    this.syncSpeakButtons();
  };

  // ================= 我的词库列表视图（覆盖） =================
  proto._vpSortList = function (list) {
    // 桥接原生排序下拉（vocabSort: added/alpha/mastery/due/freq）；vp-sort-btn 路径走 vocabSortMode
    var nativeMap = { added: 'add', alpha: 'alpha', mastery: 'mastery', due: 'due', freq: 'freq' };
    var mode = nativeMap[this.vocabSort] || this.vocabSortMode || 'add';
    var arr = list.slice();
    if (mode === 'alpha') arr.sort(function (a, b) { return a.word.localeCompare(b.word); });
    else if (mode === 'mastery') arr.sort(function (a, b) {
      return (a.mastered ? 1 : 0) - (b.mastered ? 1 : 0) || (b.weakCount || 0) - (a.weakCount || 0) || (b.addTime || 0) - (a.addTime || 0);
    });
    else if (mode === 'due') arr.sort(function (a, b) {
      var da = (a.srs && a.srs.due) ? a.srs.due : Infinity;
      var db = (b.srs && b.srs.due) ? b.srs.due : Infinity;
      return da - db;
    });
    else if (mode === 'freq') {
      var appRef = this;
      var freqOf = function (it) {
        return (typeof appRef.getVocabWordFreq === 'function') ? appRef.getVocabWordFreq(it.word) : (it.freq || 0);
      };
      arr.sort(function (a, b) { return freqOf(b) - freqOf(a) || (b.addTime || 0) - (a.addTime || 0); });
    }
    else arr.sort(function (a, b) { return (b.addTime || 0) - (a.addTime || 0); });
    return arr;
  };

  proto._vpRenderFilterRow = function () {
    var row = document.getElementById('vp-filter-row');
    if (!row) return;
    var self = this;
    var now = Date.now();
    var all = (this.userVocabList || []).map(normItem);
    var dueN = all.filter(function (it) { return it.srs && it.srs.due > 0 && it.srs.due <= now; }).length;
    var weakN = all.filter(function (it) { return (it.weakCount || 0) >= 2; }).length;
    var coreN = all.filter(function (it) { return it.importance === 2; }).length;
    var statuses = [
      { v: 'all', label: '全部' }, { v: 'unmastered', label: '待背' }, { v: 'mastered', label: '已掌握' },
      { v: 'due', label: '到期 ' + dueN }, { v: 'weak', label: '顽固词 ' + weakN }, { v: 'core', label: '核心必背 ' + coreN }
    ];
    var html = statuses.map(function (s) {
      return '<button class="vocab-filter-btn' + (self.vocabFilter === s.v ? ' active' : '') + '" data-vp-filter="' + s.v + '" type="button">' + s.label + '</button>';
    }).join('');

    var usedTags = {};
    all.forEach(function (it) { (it.tags || []).forEach(function (t) { usedTags[t] = (usedTags[t] || 0) + 1; }); });
    var tagNames = Object.keys(usedTags).sort(function (a, b) { return usedTags[b] - usedTags[a]; });
    if (tagNames.length) {
      html += '<span class="vp-filter-divider"></span>' + tagNames.map(function (t) {
        return '<button class="vp-chip vp-tag-c' + tagHash(t) + (self.vocabTagFilter === t ? ' on' : '') + '" data-vp-tag="' + esc(t) + '" type="button">' + esc(t) + '</button>';
      }).join('');
    }
    row.innerHTML = html;

    row.querySelectorAll('[data-vp-filter]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        self.vocabFilter = btn.getAttribute('data-vp-filter');
        self.renderVocabListView();
      });
    });
    row.querySelectorAll('[data-vp-tag]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var t = btn.getAttribute('data-vp-tag');
        self.vocabTagFilter = self.vocabTagFilter === t ? null : t;
        self.renderVocabListView();
      });
    });
  };

  proto.renderVocabListView = function () {
    var container = this.dom.vocabListContainer;
    if (!container) return;
    this._vpState();
    this._vpRenderFilterRow();
    var sortBtn = document.getElementById('vp-sort-btn');
    if (sortBtn) sortBtn.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-scale"></use></svg><span>' + SORT_LABELS[this.vocabSortMode] + '</span>';

    var kw = (this.dom.vocabSearchInput ? this.dom.vocabSearchInput.value : '').trim().toLowerCase();
    var list = (this.userVocabList || []).map(normItem);
    var now = Date.now();

    if (this.vocabFilter === 'unmastered') list = list.filter(function (it) { return !it.mastered; });
    else if (this.vocabFilter === 'mastered') list = list.filter(function (it) { return it.mastered; });
    else if (this.vocabFilter === 'due') list = list.filter(function (it) { return it.srs && it.srs.due > 0 && it.srs.due <= now; });
    else if (this.vocabFilter === 'weak') list = list.filter(function (it) { return (it.weakCount || 0) >= 2; });
    else if (this.vocabFilter === 'core') list = list.filter(function (it) { return it.importance === 2; });

    if (this.vocabTagFilter === '__weak') {
      // 原生标签芯片的"顽固词"：按强化次数判定（vocab_plus 口径），不是按标签名
      list = list.filter(function (it) {
        return (it.weakCount || 0) >= 2 || (it.srs && (it.srs.lapses || 0) >= 2);
      });
    } else if (this.vocabTagFilter) {
      var tf = this.vocabTagFilter;
      list = list.filter(function (it) { return (it.tags || []).indexOf(tf) !== -1; });
    }

    if (kw) {
      list = list.filter(function (it) {
        return (it.word && it.word.toLowerCase().indexOf(kw) !== -1) ||
          (it.meaning && it.meaning.toLowerCase().indexOf(kw) !== -1) ||
          ((it.tags || []).join(' ').toLowerCase().indexOf(kw) !== -1);
      });
    }

    if (list.length === 0) {
      this._vpVisibleList = [];
      // 搜索未命中：联动内置离线词典（与原版一致，可查词典并一键收录）
      if (kw && window.MARINE_DICT) {
        var result = this.lookupMarineDict(kw);
        var hit = result && result.main ? result.main
          : (result && result.parts && result.parts.length === 1 ? result.parts[0] : null);
        if (hit) {
          var meaning = this.composeDictMeaning(hit);
          var inVocab = this.isWordInVocab(hit.word);
          var phon = hit.phonetic ? '<span class="vocab-dict-phonetic">/' + esc(hit.phonetic.replace(/'/g, 'ˈ')) + '/</span>' : '';
          var senses = [];
          if (hit.marine && hit.marine.length) {
            senses.push('<div class="trans-sense"><span class="trans-sense-badge marine">轮机</span><div class="trans-sense-body">' + esc(hit.marine.join('；')) + '</div></div>');
          }
          var dailyLines = (hit.daily || '').split('\n').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 3);
          if (dailyLines.length) {
            senses.push('<div class="trans-sense"><span class="trans-sense-badge daily">日常</span><div class="trans-sense-body">' + esc(dailyLines.join('\n')) + '</div></div>');
          }
          container.innerHTML =
            '<div class="vocab-empty-tip"><h4>生词本中没有这个词</h4><p style="margin-top: 6px;">内置词典找到了它，可直接收录：</p></div>' +
            '<div class="vocab-dict-hit-card"><div class="vocab-dict-hit-head"><span class="vocab-dict-badge">词典</span>' +
            '<span class="vocab-dict-word">' + esc(hit.word) + '</span>' + phon + '</div>' +
            (senses.length ? '<div class="vocab-dict-senses">' + senses.join('') + '</div>' : '') +
            '<button class="vocab-dict-add-btn' + (inVocab ? ' is-collected' : '') + '" type="button" data-word="' + esc(hit.word) + '" data-meaning="' + esc(meaning || '') + '">' +
            '<svg class="ic" aria-hidden="true"><use href="#' + (inVocab ? 'i-check' : 'i-plus') + '"></use></svg><span>' + (inVocab ? '已在生词本' : '加入生词本') + '</span></button></div>';
          var addBtn = container.querySelector('.vocab-dict-add-btn');
          if (addBtn) {
            addBtn.addEventListener('click', function () {
              var word = addBtn.dataset.word;
              if (!word || this.isWordInVocab(word)) { this.showToast('该单词已经在生词本中'); return; }
              this.addWordToVocab(word, addBtn.dataset.meaning || '');
              this.showToast('已加入生词本: ' + word);
              this.renderVocabListView();
            }.bind(this));
          }
          this.renderVocabSelectBar();
          return;
        }
        container.innerHTML =
          '<div class="vocab-empty-tip"><h4>未找到匹配生词</h4>' +
          '<p style="margin-top: 6px;">内置词典未收录「' + esc(kw) + '」，可以手动录入：</p>' +
          '<button id="vocab-dict-manual-add-btn" class="vocab-action-pill" type="button" style="margin-top: 12px;">' +
          '<svg class="ic" aria-hidden="true"><use href="#i-plus"></use></svg><span>手动添加该词</span></button></div>';
        var manualBtn = document.getElementById('vocab-dict-manual-add-btn');
        if (manualBtn) manualBtn.addEventListener('click', function () { this.openAddWordDialog(kw); }.bind(this));
        this.renderVocabSelectBar();
        return;
      }
      container.innerHTML =
        '<div class="vocab-empty-tip"><h4>未找到匹配生词</h4>' +
        '<p style="margin-top: 6px;">' + (kw ? '换个关键词试试' : '当前筛选分类下暂无词汇') + '</p></div>';
      this.renderVocabSelectBar();
      return;
    }

    list = this._vpSortList(list);
    this._vpVisibleList = list;

    var selectMode = this.vocabSelectMode;
    var self = this;
    var html = list.map(function (item) {
      var checked = self.vocabSelected.has(item.word);
      var cardCls = 'vocab-item-card' + (selectMode ? ' selectable' : '') + (checked ? ' checked' : '');
      var lead = selectMode
        ? '<span class="vocab-check-box"' + (checked ? ' data-checked="1"' : '') + '><svg class="ic" aria-hidden="true"><use href="#i-check"></use></svg></span>'
        : '';
      // 音标：来自内置离线词典（ MarineDictLoader 懒加载，就绪前留空不占位）
      var entry = self.lookupDictEntry(self.normalizeDictText(item.word));
      var phon = entry && entry.phonetic
        ? '<span class="vocab-item-phonetic">/' + esc(entry.phonetic.replace(/'/g, 'ˈ')) + '/</span>' : '';
      var stars = '';
      if (item.importance) {
        for (var si = 0; si < item.importance; si++) {
          stars += '<svg class="ic vp-star-on" aria-hidden="true"><use href="#i-star-fill"></use></svg>';
        }
      }
      var dueShort = self.formatVocabDueShort(item);
      var dueChip = dueShort ? '<span class="vp-due-chip' + (item.srs.due <= Date.now() ? ' is-due' : '') + '">' + esc(dueShort) + '</span>' : '';
      var weakChip = (item.weakCount || 0) >= 2 ? '<span class="vp-weak-chip">错×' + item.weakCount + '</span>' : '';
      var tagChips = (item.tags || []).slice(0, 3).map(function (t) {
        return '<span class="vp-tag-mini vp-tag-c' + tagHash(t) + '">' + esc(t) + '</span>';
      }).join('');
      if ((item.tags || []).length > 3) tagChips += '<span class="vp-tag-mini vp-tag-more">+' + (item.tags.length - 3) + '</span>';
      // 朗读/移出统一放右侧竖排（用户要求：朗读在右边），左侧让位给词与音标
      var side = selectMode ? '' :
        '<div class="vocab-item-side">' +
          '<button class="vocab-speak-btn" data-word="' + esc(item.word) + '" type="button" title="朗读单词"><svg class="ic" aria-hidden="true"><use href="#i-volume"></use></svg></button>' +
          '<button class="vocab-del-btn" data-word="' + esc(item.word) + '" type="button" title="移出生词本"><svg class="ic" aria-hidden="true"><use href="#i-x"></use></svg></button>' +
        '</div>';
      return '<div class="' + cardCls + '" data-word="' + esc(item.word) + '">' + lead +
        '<div class="vocab-item-main">' +
          '<div class="vocab-item-word"><span>' + esc(item.word) + '</span>' + phon +
            (stars ? '<span class="vp-stars">' + stars + '</span>' : '') + '</div>' +
          '<div class="vocab-item-chip-row">' + dueChip + weakChip + tagChips + '</div>' +
          '<div class="vocab-item-meaning">' + (item.meaning ? esc(item.meaning) : '暂无释义，点击卡片可查看词典讲解') + '</div>' +
          (selectMode?'':'<button type="button" class="word-sources">查看原句与错题</button>') +
        '</div>' + side + '</div>';
    }).join('');

    container.innerHTML = html;
    container.querySelectorAll('.word-sources').forEach(function(btn) {
      btn.onclick=function(e) {
        e.stopPropagation();
        var item=self.findVocabItem(btn.closest('.vocab-item-card').dataset.word);
        if (item) { self.closeVocabModal(); self.openWordSources(item); }
      };
    });

    if (selectMode) {
      container.querySelectorAll('.vocab-item-card').forEach(function (card) {
        card.addEventListener('click', function () {
          var word = card.dataset.word;
          if (!word) return;
          if (self.vocabSelected.has(word)) self.vocabSelected.delete(word);
          else self.vocabSelected.add(word);
          self.renderVocabListView();
        });
      });
    } else {
      container.querySelectorAll('.vocab-del-btn').forEach(function (btn) {
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          var word = btn.dataset.word;
          self.removeWordsWithUndo([word]);
          self.renderVocabListView();
        });
      });
      container.querySelectorAll('.vocab-speak-btn').forEach(function (btn) {
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          self.speakEnglish(btn.dataset.word);
        });
      });
      // 点单词卡片 → 进入该词的详细讲解卡（卡片背诵已并入词库）
      container.querySelectorAll('.vocab-item-card').forEach(function (card) {
        card.addEventListener('click', function () {
          if (card.dataset.word) self.openVocabCardDetail(card.dataset.word);
        });
      });
    }

    this.syncSpeakButtons();
    this.renderVocabSelectBar();
  };

