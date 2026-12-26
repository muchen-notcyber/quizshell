// [分片→vocab_plus.js] 词汇管理弹窗、批量打标签与选择浮条扩展｜只改分片；改完 npm run build:parts
  // ================= 词汇管理弹窗（单词详情 / 批量打标签） =================
  // 词库点单词 → 直接进入该词的详细讲解卡（卡片背诵已并入"我的词库"，不再单独设页签）
  proto.openVocabCardDetail = function (word) {
    var it = this.findVocabItem(word);
    if (!it) return;
    var list = this.buildVocabReciteList();
    var idx = 0;
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].word).toLowerCase() === String(it.word).toLowerCase()) { idx = i; break; }
    }
    this.vocabReciteIndex = idx;
    this.vocabCardRevealed = true; // 点进来就要看讲解，直接翻面
    this.switchVocabTab('card');
  };

  proto.openVocabWordDialog = function (word) {
    var it = this.findVocabItem(word);
    if (!it) return;
    normItem(it);
    this._vpDialog = { batch: false, word: it.word, tags: new Set(it.tags), importance: it.importance };
    this._vpRenderWordDialog(it);
  };

  proto.openVocabTagDialog = function (words) {
    var targets = (words || []).map(function (w) { return this.findVocabItem(w); }.bind(this)).filter(Boolean);
    if (!targets.length) return;
    this._vpDialog = { batch: true, words: targets.map(function (t) { return t.word; }), tags: new Set(), importance: -1 };
    this._vpRenderWordDialog(null);
  };

  proto._vpAllTagNames = function () {
    var self = this;
    var names = {};
    DEFAULT_TAGS.forEach(function (t) { names[t] = true; });
    (this._vpKnownTags || []).forEach(function (t) { names[t] = true; });
    (this.userVocabList || []).forEach(function (it) { (it.tags || []).forEach(function (t) { names[t] = true; }); });
    if (this._vpDialog) this._vpDialog.tags.forEach(function (t) { names[t] = true; });
    return Object.keys(names);
  };

  proto._vpRenderWordDialog = function (it) {
    var dlg = document.getElementById('vp-word-dialog');
    if (!dlg) return;
    var d = this._vpDialog;
    var batch = d.batch;
    dlg.querySelector('.modal-header h3').textContent = batch ? '批量打标签（' + d.words.length + ' 词）' : '词汇管理';
    dlg.querySelector('.modal-header p').textContent = batch ? '为选中的生词设置分类标签与重要性' : (d.word || '');

    var wordrow = document.getElementById('vp-wd-wordrow');
    var meaningField = document.getElementById('vp-wd-meaning-field');
    var srsBox = document.getElementById('vp-wd-srs');
    var enrichBox = document.getElementById('vp-wd-enrich');
    var reviewRow = document.getElementById('vp-wd-review-row');
    var delBtn = document.getElementById('vp-wd-del');
    wordrow.style.display = batch ? 'none' : 'flex';
    meaningField.style.display = batch ? 'none' : 'block';
    srsBox.style.display = batch ? 'none' : 'block';
    enrichBox.style.display = batch ? 'none' : 'block';
    reviewRow.style.display = batch ? 'none' : 'flex';
    delBtn.style.display = batch ? 'none' : '';

    if (!batch) {
      document.getElementById('vp-wd-word').textContent = d.word;
      var entry = this.lookupDictEntry(this.normalizeDictText(d.word));
      document.getElementById('vp-wd-phon').textContent = entry && entry.phonetic ? '/' + entry.phonetic.replace(/'/g, 'ˈ') + '/' : '';
      document.getElementById('vp-wd-meaning').value = it ? (it.meaning || '') : '';
      // SRS 状态行
      var intvTxt = (it && it.srs && it.srs.interval === 0)
        ? '约 10 分钟后重测'
        : ('间隔 ' + ((it && it.srs && it.srs.interval) || srsDays(it.srs.stage)) + ' 天');
      var stageTxt = it && it.srs && it.srs.due ? ('记忆阶段 ' + (it.srs.stage + 1) + ' · ' + intvTxt) : '尚未进入复习计划（点"记住了/需强化"后自动安排）';
      srsBox.innerHTML = '<span class="vp-wd-srs-item">复习计划：' + esc(this.formatVocabDue(it || { srs: null })) + '</span>' +
        '<span class="vp-wd-srs-item">' + esc(stageTxt) + '</span>' +
        '<span class="vp-wd-srs-item">强化次数：' + ((it && it.weakCount) || 0) + ((it && it.weakCount >= 2) ? '（已入顽固词本）' : '') + '</span>';
      // 增强预览：例句 + 词根
      var ex = this.findVocabExample(d.word);
      var roots = this.findVocabRoots(d.word);
      var img = this.findVocabImage(d.word);
      var enh = '';
      if (ex) enh += '<p class="vp-ex-en">' + esc(ex.en) + '</p><p class="vp-ex-zh">' + esc(ex.zh) + '</p>';
      if (roots && roots.parts && roots.parts.length > 1) {
        enh += '<p class="vp-wd-roots">' + roots.parts.map(function (p) { return esc(p[0]) + (p[1] ? ' (' + esc(p[1]) + ')' : ''); }).join(' + ') + '</p>';
      }
      if (img) enh += '<p class="vp-wd-imgtip">已收录图解：' + esc(img.label || '') + '（卡片背诵翻面后可见）</p>';
      enrichBox.innerHTML = enh ? '<div class="vp-fc-label"><svg class="ic" aria-hidden="true"><use href="#i-spark"></use></svg><span>词典增强</span></div>' + enh : '';
    }

    // 重要性 chips
    var impRow = document.getElementById('vp-wd-importance');
    var impOptions = batch ? [{ v: -1, label: '不更改' }, { v: 0, label: IMPORTANCE_LABELS[0] }, { v: 1, label: IMPORTANCE_LABELS[1] }, { v: 2, label: IMPORTANCE_LABELS[2] }]
      : [{ v: 0, label: IMPORTANCE_LABELS[0] }, { v: 1, label: IMPORTANCE_LABELS[1] }, { v: 2, label: IMPORTANCE_LABELS[2] }];
    impRow.innerHTML = impOptions.map(function (o) {
      return '<button class="vp-chip' + (d.importance === o.v ? ' on' : '') + '" data-imp="' + o.v + '" type="button">' + esc(o.label) + '</button>';
    }).join('');
    impRow.querySelectorAll('[data-imp]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        d.importance = parseInt(btn.getAttribute('data-imp'), 10);
        impRow.querySelectorAll('[data-imp]').forEach(function (b) { b.classList.toggle('on', b === btn); });
      });
    });

    // 标签 chips
    var self = this;
    var tagRow = document.getElementById('vp-wd-tags');
    var renderTags = function () {
      tagRow.innerHTML = self._vpAllTagNames().map(function (t) {
        return '<button class="vp-chip vp-tag-c' + tagHash(t) + (d.tags.has(t) ? ' on' : '') + '" data-tag="' + esc(t) + '" type="button">' + esc(t) + '</button>';
      }).join('') || '<span class="vp-wd-notag">暂无标签</span>';
      tagRow.querySelectorAll('[data-tag]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var t = btn.getAttribute('data-tag');
          if (d.tags.has(t)) d.tags.delete(t); else d.tags.add(t);
          btn.classList.toggle('on', d.tags.has(t));
        });
      });
    };
    renderTags();

    var newTagInput = document.getElementById('vp-wd-newtag');
    var addTagBtn = document.getElementById('vp-wd-addtag');
    addTagBtn.onclick = function () {
      var t = (newTagInput.value || '').trim().slice(0, 8);
      if (!t) return;
      if (!self._vpKnownTags.includes(t)) self._vpKnownTags.push(t);
      d.tags.add(t);
      newTagInput.value = '';
      renderTags();
    };

    dlg.classList.add('open');
  };

  proto.closeVocabWordDialog = function () {
    var dlg = document.getElementById('vp-word-dialog');
    if (dlg) dlg.classList.remove('open');
    this._vpDialog = null;
  };

  proto.submitVocabWordDialog = function () {
    var d = this._vpDialog;
    if (!d) { this.closeVocabWordDialog(); return; }
    var meaningInput = document.getElementById('vp-wd-meaning');
    if (d.batch) {
      d.words.forEach(function (w) {
        var it = this.findVocabItem(w);
        if (!it) return;
        normItem(it);
        it.tags = Array.from(d.tags);
        if (d.importance >= 0) {
          it.importance = d.importance;
          it.stars = it.importance;
        }
      }, this);
      this.saveUserVocab();
      this.showToast('已为 ' + d.words.length + ' 个生词更新标签');
      // 批量保存后保持勾选模式并恢复选中，便于继续批量操作
      this.vocabSelectMode = true;
      this.vocabSelected = new Set(d.words);
      document.querySelectorAll('#vocab-select-mode-btn').forEach(function (b) { b.classList.add('active'); });
      this.renderVocabListView();
      this.closeVocabWordDialog();
      return;
    } else {
      var it = this.findVocabItem(d.word);
      if (it) {
        normItem(it);
        it.meaning = (meaningInput ? meaningInput.value : '').trim();
        it.tags = Array.from(d.tags);
        it.importance = Math.max(0, Math.min(2, d.importance));
        it.stars = it.importance;
      }
      this.showToast('已保存「' + d.word + '」');
    }
    this.saveUserVocab();
    this.closeVocabWordDialog();
    this.switchVocabTab(this.vocabActiveTab || 'list');
  };

  // ================= 选择浮条扩展（批量操作） =================
  function syncVpSelectBarState(app) {
    var bar = document.getElementById('vocab-select-bar');
    if (!bar || !app) return;
    var has = app.vocabSelectMode && app.vocabSelected.size > 0;
    ['vp-sel-tag-btn', 'vp-sel-master-btn', 'vp-sel-del-btn'].forEach(function (id) {
      var b = document.getElementById(id);
      if (b) b.disabled = !has;
    });
    var allBtn = document.getElementById('vp-sel-all-btn');
    if (allBtn) {
      allBtn.disabled = !app.vocabSelectMode; // 全选在勾选模式下始终可用（含 0 已选）
      var visible = app._vpVisibleList || [];
      var allSel = visible.length > 0 && visible.every(function (it) { return app.vocabSelected.has(it.word); });
      var label = allBtn.querySelector('span');
      if (label) label.textContent = allSel ? '全不选' : '全选';
    }
  }
  if (typeof QuizApp.on === 'function') {
    QuizApp.on('vocab:selectBarRendered', function (payload) {
      if (payload && payload.app) syncVpSelectBarState(payload.app);
    });
  } else {
    var _baseSelectBar = proto.renderVocabSelectBar;
    proto.renderVocabSelectBar = function () {
      _baseSelectBar.call(this);
      syncVpSelectBarState(this);
    };
  }

