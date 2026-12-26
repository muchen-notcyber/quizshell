// [分片→vocab_plus.js] 四模式自测引擎（英译中、中译英、听音拼写、混合）｜只改分片；改完 npm run build:parts
  // ================= 自测（英译中 / 中译英 / 听音拼写 / 混合） =================
  proto._vpMeaningOf = function (it) {
    var m = (it.meaning || '').trim();
    if (m) return m;
    try {
      var hit = this.lookupDictEntry(this.normalizeDictText(it.word));
      if (hit) return this.composeDictMeaning(hit).replace(/\n+/g, '；');
    } catch (e) { /* ignore */ }
    return '';
  };

  proto._vpShuffle = function (arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  };

  proto.buildVocabQuizPool = function () {
    this._vpState();
    var now = Date.now();
    var range = this.vocabQuizCfg.range;
    var pool = (this.userVocabList || []).map(normItem).filter(function (it) {
      if (range === 'unmastered') return !it.mastered;
      if (range === 'due') return it.srs && it.srs.due > 0 && it.srs.due <= now;
      if (range === 'core') return it.importance === 2;
      if (range === 'weak') return (it.weakCount || 0) >= 2;
      return true;
    });
    var self = this;
    pool = pool.map(function (it) { return { word: it.word, meaning: self._vpMeaningOf(it) }; })
      .filter(function (it) { return it.meaning; });
    return this._vpShuffle(pool);
  };

  proto.renderVocabQuiz = function () {
    var box = document.getElementById('vp-quiz-box');
    if (!box) return;
    var q = this.vocabQuiz;
    if (!q) this._vpRenderQuizSetup(box);
    else if (q.phase === 'end') this._vpRenderQuizResult(box);
    else this._vpRenderQuizQuestion(box);
  };

  proto._vpRenderQuizSetup = function (box) {
    var cfg = this.vocabQuizCfg;
    var self = this;
    var dueN = this.getVocabDueCount();
    var ranges = [
      { v: 'all', label: '全部词' }, { v: 'unmastered', label: '未掌握' },
      { v: 'due', label: '今日到期 ' + dueN }, { v: 'core', label: '核心必背' }, { v: 'weak', label: '顽固词' }
    ];
    var types = [
      { v: 'en2zh', label: '英译中' }, { v: 'zh2en', label: '中译英' },
      { v: 'spell', label: '听音拼写' }, { v: 'mix', label: '混合挑战' }
    ];
    var counts = [10, 20, 50];
    var chipRow = function (items, key) {
      return items.map(function (o) {
        return '<button class="vocab-filter-btn' + (cfg[key] === o.v ? ' active' : '') + '" data-vp-quiz-' + key + '="' + o.v + '" type="button">' + o.label + '</button>';
      }).join('');
    };
    box.innerHTML =
      '<div class="vp-quiz-setup">' +
        '<div class="vp-quiz-hero"><svg class="ic" aria-hidden="true"><use href="#i-target"></use></svg>' +
          '<div><h4>生词自测</h4><p>输出式记忆，防"看一眼就会"的伪掌握；测完自动更新复习计划</p></div></div>' +
        '<div class="vp-quiz-group"><label>测试范围</label><div class="vp-quiz-chips">' + chipRow(ranges, 'range') + '</div></div>' +
        '<div class="vp-quiz-group"><label>题型</label><div class="vp-quiz-chips">' + chipRow(types, 'type') + '</div></div>' +
        '<div class="vp-quiz-group"><label>题量</label><div class="vp-quiz-chips">' + chipRow(counts.map(function (c) { return { v: c, label: c + ' 题' }; }), 'count') + '</div></div>' +
        '<button id="vp-quiz-start-btn" class="primary-btn vp-quiz-start" type="button">开始自测</button>' +
        '<p class="vp-quiz-note">选择题每词 4 个选项；听音拼写会朗读单词后默写。答错自动计入"需强化"并排入明天的复习。</p>' +
      '</div>';

    box.querySelectorAll('[data-vp-quiz-range]').forEach(function (b) {
      b.addEventListener('click', function () {
        cfg.range = b.getAttribute('data-vp-quiz-range');
        self.renderVocabQuiz();
      });
    });
    box.querySelectorAll('[data-vp-quiz-type]').forEach(function (b) {
      b.addEventListener('click', function () {
        cfg.type = b.getAttribute('data-vp-quiz-type');
        self.renderVocabQuiz();
      });
    });
    box.querySelectorAll('[data-vp-quiz-count]').forEach(function (b) {
      b.addEventListener('click', function () {
        cfg.count = parseInt(b.getAttribute('data-vp-quiz-count'), 10);
        self.renderVocabQuiz();
      });
    });
    var startBtn = document.getElementById('vp-quiz-start-btn');
    if (startBtn) startBtn.addEventListener('click', function () { self.startVocabQuiz(); });
  };

  proto.startVocabQuiz = function () {
    var pool = this.buildVocabQuizPool();
    var need = this.vocabQuizCfg.type === 'spell' ? 1 : 4;
    if (pool.length < need) {
      this.showToast('该范围可用生词不足（选择题至少 4 个且有释义），先收录或换个范围');
      return;
    }
    var count = Math.min(this.vocabQuizCfg.count, pool.length);
    this.vocabQuiz = {
      queue: pool.slice(0, count),
      idx: 0, correct: 0, phase: 'q', results: [], cur: null
    };
    this._vpBuildQuizQuestion();
    this.renderVocabQuiz();
  };

  proto._vpBuildQuizQuestion = function () {
    var q = this.vocabQuiz;
    if (!q) return;
    var item = q.queue[q.idx];
    var type = this.vocabQuizCfg.type;
    if (type === 'mix') {
      var types = ['en2zh', 'zh2en', 'spell'];
      type = types[Math.floor(Math.random() * types.length)];
    }
    var cur = { item: item, type: type, options: null, answer: '', hinted: false, spellInput: '' };
    if (type === 'en2zh') {
      cur.answer = item.meaning;
      var pool = this.buildVocabQuizPool().concat(q.queue).concat(Array.isArray(this.userVocabList) ? this.userVocabList : []);
      var distract = [];
      var seen = {};
      seen[String(item.meaning || '').toLowerCase()] = true;
      for (var i = 0; i < pool.length && distract.length < 3; i++) {
        var m = pool[i] && pool[i].meaning;
        if (!m) continue;
        var key = String(m).toLowerCase();
        if (seen[key]) continue;
        seen[key] = true;
        distract.push(m);
      }
      while (distract.length < 3) distract.push('（无此释义干扰项 ' + (distract.length + 1) + '）');
      cur.options = this._vpShuffle([item.meaning].concat(distract));
    } else if (type === 'zh2en') {
      cur.answer = item.word;
      var pool2 = this.buildVocabQuizPool().concat(q.queue).concat(Array.isArray(this.userVocabList) ? this.userVocabList : []);
      var distract2 = [];
      var seen2 = {};
      seen2[String(item.word || '').toLowerCase()] = true;
      for (var j = 0; j < pool2.length && distract2.length < 3; j++) {
        var w = pool2[j] && pool2[j].word;
        if (!w) continue;
        var key2 = String(w).toLowerCase();
        if (seen2[key2]) continue;
        seen2[key2] = true;
        distract2.push(w);
      }
      while (distract2.length < 3) distract2.push('distractor' + (distract2.length + 1));
      cur.options = this._vpShuffle([item.word].concat(distract2));
    } else {
      cur.answer = item.word;
    }
    q.cur = cur;
  };

  proto._vpRenderQuizQuestion = function (box) {
    var q = this.vocabQuiz;
    var cur = q.cur;
    var self = this;
    var progress = '<div class="vp-quiz-progress"><span>第 ' + (q.idx + 1) + ' / ' + q.queue.length + ' 题</span>' +
      '<span>已对 ' + q.correct + '</span><button id="vp-quiz-exit-btn" class="vp-quiz-exit" type="button">结束</button></div>';

    var body = '';
    if (cur.type === 'en2zh') {
      var entry = this.lookupDictEntry(this.normalizeDictText(cur.item.word));
      body = '<div class="vp-quiz-word-row"><span class="vp-quiz-word">' + esc(cur.item.word) + '</span>' +
        '<button class="vocab-speak-btn big" id="vp-quiz-speak-btn" type="button" title="朗读单词"><svg class="ic" aria-hidden="true"><use href="#i-volume"></use></svg></button></div>' +
        (entry && entry.phonetic ? '<div class="flashcard-phonetic">/' + esc(entry.phonetic.replace(/'/g, 'ˈ')) + '/</div>' : '') +
        '<p class="vp-quiz-ask">选出正确的中文释义</p>' +
        '<div class="vp-quiz-opts">' + cur.options.map(function (o) {
          return '<button class="vp-quiz-opt" data-opt="' + esc(o) + '" type="button">' + esc(o) + '</button>';
        }).join('') + '</div>';
    } else if (cur.type === 'zh2en') {
      body = '<div class="vp-quiz-meaning-q">' + esc(cur.item.meaning) + '</div>' +
        '<p class="vp-quiz-ask">选出对应的英文单词</p>' +
        '<div class="vp-quiz-opts vp-quiz-opts-word">' + cur.options.map(function (o) {
          return '<button class="vp-quiz-opt" data-opt="' + esc(o) + '" type="button">' + esc(o) + '</button>';
        }).join('') + '</div>';
    } else {
      body = '<div class="vp-quiz-word-row"><span class="vp-quiz-word vp-quiz-word-hidden"><svg class="ic" aria-hidden="true"><use href="#i-volume"></use></svg>听音拼写</span>' +
        '<button class="vocab-speak-btn big" id="vp-quiz-speak-btn" type="button" title="再听一遍"><svg class="ic" aria-hidden="true"><use href="#i-volume"></use></svg></button></div>' +
        '<div class="vp-quiz-hint-row">' +
          '<button id="vp-quiz-hint-mean-btn" class="vocab-action-pill" type="button">看中文释义</button>' +
          '<button id="vp-quiz-hint-letter-btn" class="vocab-action-pill" type="button">看首字母</button>' +
        '</div>' +
        '<div id="vp-quiz-hint-area" class="vp-quiz-hint-area"></div>' +
        '<div class="vp-quiz-input-row"><input id="vp-quiz-spell-input" class="add-word-input" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="输入英文单词后回车">' +
        '<button id="vp-quiz-spell-submit" class="primary-btn" type="button">提交</button></div>';
    }
    box.innerHTML = '<div class="vp-quiz-running">' + progress + body + '</div>';

    var speakBtn = document.getElementById('vp-quiz-speak-btn');
    if (speakBtn) speakBtn.addEventListener('click', function () { self.speakEnglish(cur.item.word); });
    var exitBtn = document.getElementById('vp-quiz-exit-btn');
    if (exitBtn) exitBtn.addEventListener('click', function () {
      if (self._vpQuizTimer) { clearTimeout(self._vpQuizTimer); self._vpQuizTimer = null; }
      if (self._vpSpeakTimer) { clearTimeout(self._vpSpeakTimer); self._vpSpeakTimer = null; }
      q.phase = 'end';
      self.renderVocabQuiz();
    });
    if (cur.type === 'spell') {
      // 出题即朗读；TTS 不可用时可用"看一眼"兜底
      if (self._vpSpeakTimer) { clearTimeout(self._vpSpeakTimer); self._vpSpeakTimer = null; }
      var speakWord = cur.item.word;
      self._vpSpeakTimer = setTimeout(function () {
        self._vpSpeakTimer = null;
        var overlay = self.dom && self.dom.vocabModalOverlay;
        if (!self.vocabQuiz || self.vocabQuiz.phase === 'end' || !self.vocabQuiz.cur || self.vocabQuiz.cur.item.word !== speakWord) return;
        if (overlay && !overlay.classList.contains('open')) return;
        self.speakEnglish(speakWord);
      }, 250);
      var hintMean = document.getElementById('vp-quiz-hint-mean-btn');
      if (hintMean) hintMean.addEventListener('click', function () {
        cur.hinted = true;
        document.getElementById('vp-quiz-hint-area').innerHTML = '<p>' + esc(cur.item.meaning) + '</p>';
      });
      var hintLetter = document.getElementById('vp-quiz-hint-letter-btn');
      if (hintLetter) hintLetter.addEventListener('click', function () {
        cur.hinted = true;
        var w = cur.item.word;
        var mask = w[0] + ' ' + w.slice(1).replace(/[a-z0-9]/gi, '_').split('').join(' ') + '　(' + w.replace(/\s/g, '').length + ' 字母)';
        document.getElementById('vp-quiz-hint-area').innerHTML = '<p class="vp-quiz-hint-mask">' + esc(mask) + '</p>';
      });
      var input = document.getElementById('vp-quiz-spell-input');
      if (input) {
        input.addEventListener('keydown', function (e) { if (e.key === 'Enter') self._vpAnswerQuiz(input.value); });
        setTimeout(function () { input.focus(); }, 300);
      }
      var submitBtn = document.getElementById('vp-quiz-spell-submit');
      if (submitBtn) submitBtn.addEventListener('click', function () { self._vpAnswerQuiz(input ? input.value : ''); });
    }

    if (q.phase === 'fb') this._vpMarkQuizFeedback();
    else box.querySelectorAll('.vp-quiz-opt').forEach(function (b) {
      b.addEventListener('click', function () { self._vpAnswerQuiz(b.getAttribute('data-opt')); });
    });
  };

  proto._vpAnswerQuiz = function (choice) {
    var q = this.vocabQuiz;
    if (!q || q.phase === 'fb' || q.phase === 'end') return;
    var cur = q.cur;
    var ok;
    if (cur.type === 'spell') {
      var norm = function (s) { return String(s || '').toLowerCase().trim().replace(/[.!?。！？]+$/, '').replace(/\s+/g, ' '); };
      var input = norm(choice), answer = norm(cur.answer);
      ok = input === answer;
      if (!ok && input && answer.length >= 7 && Math.abs(input.length - answer.length) <= 1 && levenshtein1(input, answer)) {
        ok = true;
        this.showToast('拼写接近正确答案，注意准确拼写');
      }
    } else {
      ok = choice === cur.answer;
    }
    if (cur.hinted) ok = false; // 用了提示就该回去再记一遍
    q.phase = 'fb';
    q.results.push({ word: cur.item.word, meaning: cur.item.meaning, ok: ok, type: cur.type, picked: cur.type === 'spell' ? choice : choice });
    this.applyVocabReview(cur.item.word, ok);
    if (ok) q.correct += 1;
    this._vpMarkQuizFeedback();
    if (ok) {
      this._vpQuizTimer = setTimeout(function () {
        this._vpQuizTimer = null;
        var overlay = this.dom.vocabModalOverlay;
        if (overlay && overlay.classList.contains('open')) this._vpQuizNext();
      }.bind(this), 1100);
    }
  };

  proto._vpMarkQuizFeedback = function () {
    var q = this.vocabQuiz;
    if (!q || !q.cur || !q.results.length) return;
    var cur = q.cur;
    var last = q.results[q.results.length - 1];
    var ok = last.ok;
    var box = document.getElementById('vp-quiz-box');
    if (!box) return;
    var opts = box.querySelectorAll('.vp-quiz-opt');
    if (opts.length) {
      opts.forEach(function (b) {
        b.disabled = true;
        var v = b.getAttribute('data-opt');
        if (v === cur.answer) b.classList.add('is-ok');
        else if (!ok && v === last.picked) b.classList.add('is-bad');
      });
    }
    // 拼写题：锁定输入
    var input = document.getElementById('vp-quiz-spell-input');
    if (input) {
      input.disabled = true;
      var sbm = document.getElementById('vp-quiz-spell-submit');
      if (sbm) sbm.disabled = true;
    }
    // 反馈区：对错横幅 + 例句 + 词根
    var feedback = document.getElementById('vp-quiz-feedback');
    if (!feedback && box.firstElementChild) {
      feedback = document.createElement('div');
      feedback.id = 'vp-quiz-feedback';
      box.firstElementChild.appendChild(feedback);
    }
    var feedback = document.getElementById('vp-quiz-feedback');
    if (!feedback && box.firstElementChild) {
      feedback = document.createElement('div');
      feedback.id = 'vp-quiz-feedback';
      box.firstElementChild.appendChild(feedback);
    }
    if (feedback) {
      var ex = this.findVocabExample(cur.item.word);
      var roots = this.findVocabRoots(cur.item.word);
      var rootsTxt = roots && roots.parts && roots.parts.length > 1
        ? roots.parts.map(function (p) { return p[0] + (p[1] ? ' (' + p[1] + ')' : ''); }).join(' + ') : '';
      var nextBtn = '<button id="vp-quiz-next-btn" class="primary-btn vp-quiz-next" type="button">' +
        (q.idx + 1 >= q.queue.length ? '查看成绩' : '下一题') + '</button>';
      feedback.innerHTML = '<div class="vp-fb-banner ' + (last && last.ok ? 'is-ok' : 'is-bad') + '">' +
        (last && last.ok ? '回答正确 · 复习计划已顺延' : '回答错误 · 已记入明天强化复习') + '</div>' +
        (cur.type === 'spell' ? '<p class="vp-fb-answer">正确拼写：<b>' + esc(cur.answer) + '</b></p>' : '') +
        (ex ? '<p class="vp-ex-en">' + esc(ex.en) + '</p><p class="vp-ex-zh">' + esc(ex.zh) + '</p>' : '') +
        (rootsTxt ? '<p class="vp-wd-roots">' + esc(rootsTxt) + '</p>' : '') +
        nextBtn;
      var nb = document.getElementById('vp-quiz-next-btn');
      if (nb) nb.addEventListener('click', function () { this._vpQuizNext(); }.bind(this));
    }
  };

  proto._vpQuizNext = function () {
    var q = this.vocabQuiz;
    if (!q) return;
    if (this._vpQuizTimer) { clearTimeout(this._vpQuizTimer); this._vpQuizTimer = null; }
    if (this._vpSpeakTimer) { clearTimeout(this._vpSpeakTimer); this._vpSpeakTimer = null; }
    if (q.idx + 1 >= q.queue.length) { q.phase = 'end'; this.renderVocabQuiz(); return; }
    q.idx += 1;
    q.phase = 'q';
    this._vpBuildQuizQuestion();
    this.renderVocabQuiz();
  };

  proto._vpRenderQuizResult = function (box) {
    var q = this.vocabQuiz;
    var total = q.results.length;
    var pct = total ? Math.round(q.correct / total * 100) : 0;
    var wrongs = q.results.filter(function (r) { return !r.ok; });
    var grade = pct >= 90 ? '非常扎实' : pct >= 70 ? '稳步推进' : pct >= 50 ? '需要巩固' : '重点重背';
    box.innerHTML =
      '<div class="vp-quiz-result">' +
        '<div class="vp-quiz-score"><b>' + q.correct + '</b>/' + total + '<span>' + pct + '% · ' + grade + '</span></div>' +
        (wrongs.length
          ? '<div class="vp-quiz-wrong-list"><label>本次错词（已排入明天复习）</label>' +
            wrongs.map(function (r) {
              return '<div class="vp-quiz-wrong-item"><span>' + esc(r.word) + '</span><span>' + esc(r.meaning) + '</span></div>';
            }).join('') + '</div>'
          : '<p class="vp-quiz-all-ok">全对！这些词的下次复习间隔已自动拉长。</p>') +
        '<div class="vp-quiz-result-actions">' +
          (wrongs.length ? '<button id="vp-quiz-retry-wrong-btn" class="primary-btn" type="button">只练错词</button>' : '') +
          '<button id="vp-quiz-again-btn" class="vocab-action-pill" type="button">再来一轮</button>' +
          '<button id="vp-quiz-back-btn" class="vocab-action-pill" type="button">返回设置</button>' +
        '</div>' +
      '</div>';
    var self = this;
    var retryWrong = document.getElementById('vp-quiz-retry-wrong-btn');
    if (retryWrong) retryWrong.addEventListener('click', function () {
      var wrongWords = {};
      wrongs.forEach(function (r) { wrongWords[r.word] = true; });
      var allVocab = Array.isArray(self.userVocabList) ? self.userVocabList : self.buildVocabQuizPool();
      var pool = allVocab.filter(function (it) { return it && wrongWords[it.word]; });
      if (pool.length < 1) { self.showToast('错词数据不足'); return; }
      self.vocabQuiz = { queue: pool, idx: 0, correct: 0, phase: 'q', results: [], cur: null };
      self._vpBuildQuizQuestion();
      self.renderVocabQuiz();
    });
    var again = document.getElementById('vp-quiz-again-btn');
    if (again) again.addEventListener('click', function () { self.vocabQuiz = null; self.startVocabQuiz(); });
    var back = document.getElementById('vp-quiz-back-btn');
    if (back) back.addEventListener('click', function () { self.vocabQuiz = null; self.renderVocabQuiz(); });
  };

