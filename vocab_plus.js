// [分片→vocab_plus.js] 基础工具、SRS 艾宾浩斯调度、词典增强与删除撤销｜只改分片；改完 npm run build:parts
// ==========================================================================
// 刷题壳专属：生词本增强（vocab_plus）
// --------------------------------------------------------------------------
// 通过原型补丁扩展 QuizApp，app.js 不做任何改动，避免污染 lianti 同步基线。
// 功能：SRS 艾宾浩斯复习调度 / 轮机双语例句 / 词根词缀 / 图解示意 /
//       自测（英译中·中译英·听音拼写·混合）/ 标签分类 / 重要性星级 /
//       顽固错词本 / 排序与中文模糊搜索 / 删除撤销与批量操作
// 依赖：app.js(QuizApp/safeStorage) + vocab_enrich.js(VOCAB_ENRICH)
// ==========================================================================
(function () {
  'use strict';
  var _QA = window.QuizApp || (typeof QuizApp !== 'undefined' ? QuizApp : null); if (!_QA) return; var QuizApp = _QA; // app.js 未就绪时放弃（不阻塞启动）

  var proto = QuizApp.prototype;
  var DAY = 86400000;
  var SRS_INTERVALS = [1, 3, 7, 14, 30, 60]; // 记住后第 n 阶段的复习间隔（天）
  var DEFAULT_TAGS = ['机械系统', '电气系统', '管系与阀门', '安全与应急', '高频考点'];
  var IMPORTANCE_LABELS = ['不标记', '了解即可', '核心必背'];
  var SORT_LABELS = { add: '按加入时间', alpha: '按字母 A-Z', mastery: '按掌握度', due: '按到期时间', freq: '按考频' };
  var TAG_PALETTE = 6;

  // ================= 基础工具 =================
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
  function srsDays(stage) {
    var idx = Math.max(0, Math.min(Number(stage) || 0, SRS_INTERVALS.length - 1));
    return SRS_INTERVALS[idx];
  }
  function normItem(it) {
    if (!it || typeof it !== 'object') return it;
    if (!Array.isArray(it.tags)) it.tags = [];
    if (![0, 1, 2].includes(it.importance)) {
      it.importance = [0, 1, 2].includes(it.stars) ? it.stars : 0;
    }
    it.stars = it.importance;
    if (!it.srs || typeof it.srs !== 'object') it.srs = { stage: 0, due: 0, last: 0, ef: 2.5 };
    var w0 = (Number.isInteger(it.weakCount) && it.weakCount >= 0) ? it.weakCount : 0;
    var l0 = (Number.isInteger(it.srs.lapses) && it.srs.lapses >= 0) ? it.srs.lapses : 0;
    it.weakCount = Math.max(w0, l0);
    it.srs.lapses = it.weakCount;
    if (!Number.isInteger(it.srs.stage) || it.srs.stage < 0) it.srs.stage = 0;
    if (!Number.isInteger(it.srs.due) || it.srs.due < 0) it.srs.due = 0;
    if (!Number.isInteger(it.srs.last) || it.srs.last < 0) it.srs.last = 0;
    var efVal = (typeof it.srs.ef === 'number' && it.srs.ef >= 1.3) ? it.srs.ef
      : ((typeof it.srs.ease === 'number' && it.srs.ease >= 1.3) ? it.srs.ease : 2.5);
    it.srs.ef = efVal;
    it.srs.ease = efVal;
    return it;
  }
  function tagHash(tag) {
    var h = 0; for (var i = 0; i < tag.length; i++) { h = (h * 31 + tag.charCodeAt(i)) >>> 0; }
    return h % TAG_PALETTE;
  }
  function levenshtein1(a, b) {
    // 仅判断长度相近时是否只差一个字符（插入/删除/替换）
    if (a === b) return true;
    var la = a.length, lb = b.length;
    if (Math.abs(la - lb) > 1) return false;
    var i = 0, j = 0, diff = 0;
    while (i < la && j < lb) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++diff > 1) return false;
      if (la > lb) i++; else if (la < lb) j++; else { i++; j++; }
    }
    return true;
  }

  proto._vpState = function () {
    if (!this.vocabSortMode) this.vocabSortMode = 'add';
    if (this.vocabTagFilter === undefined) this.vocabTagFilter = null;
    if (!this.vocabCardOrder) this.vocabCardOrder = 'list';
    if (!this._vpKnownTags) this._vpKnownTags = DEFAULT_TAGS.slice();
    if (this.vocabQuizCfg === undefined) this.vocabQuizCfg = { range: 'all', type: 'en2zh', count: 10 };
    if (this.vocabFilter === undefined) this.vocabFilter = 'all';
  };

  // ================= SRS 艾宾浩斯复习调度 =================
  proto.findVocabItem = function (word) {
    var t = String(word || '').trim().toLowerCase();
    return (this.userVocabList || []).find(function (i) { return i.word.toLowerCase() === t; }) || null;
  };

  // FSRS-4.5 / SM-2 双模自适应记忆调度：加载 FSRSEngine 时优先走 FSRS 动态调度（支持 需强化/模糊/记住了 三档），否则回退 SM-2 保证独立测试兼容
  proto.applyVocabReview = function (word, ok) {
    var it = this.findVocabItem(word);
    if (!it) return null;
    normItem(it);
    var now = Date.now();
    var prevLast = (it.srs && (Number(it.srs.lastReview) || Number(it.srs.last))) || 0;
    it.srs.last = now;
    it.srs.lastReview = now;
    var intervalDays = 1;
    var ratingMode = (typeof ok === 'string') ? ok.toLowerCase() : (ok ? 'good' : 'again');
    var isFail = (ratingMode === 'again' || ratingMode === 'unfamiliar' || ratingMode === 'miss' || ok === false);
    var isHard = (ratingMode === 'fuzzy' || ratingMode === 'hard');

    if (typeof window !== 'undefined' && window.FSRSEngine && typeof window.FSRSEngine.schedule === 'function') {
      var prevCard = it.fsrs || {
        state: (it.srs.stage > 0) ? 'review' : 'new',
        stability: (it.srs.interval > 0) ? it.srs.interval : 0,
        difficulty: 5,
        reps: it.srs.reps || it.srs.stage || 0,
        lapses: it.srs.lapses || it.weakCount || 0,
        due: it.srs.due || now,
        lastReview: prevLast
      };
      var ratingNum = isFail ? 1 : (isHard ? 2 : 3);
      var nextCard = window.FSRSEngine.schedule(prevCard, ratingNum, now);
      it.fsrs = nextCard;
      intervalDays = Math.max(0, nextCard.scheduledDays || 0);
      if (isFail) {
        it.srs.stage = 0;
        it.mastered = false;
        it.weakCount += 1;
        it.srs.lapses = it.weakCount;
        it.srs.ef = Math.max(1.3, +((it.srs.ef || 2.5) - 0.2).toFixed(2));
      } else {
        it.srs.stage = Math.min((it.srs.stage || 0) + (isHard ? 0 : 1), SRS_INTERVALS.length + 2);
        it.mastered = !isHard;
        it.srs.ef = isHard ? Math.max(1.3, +((it.srs.ef || 2.5) - 0.05).toFixed(2)) : Math.min(2.5, +((it.srs.ef || 2.5) + 0.1).toFixed(2));
        it.srs.reps = (it.srs.reps || 0) + 1;
      }
      it.srs.ease = it.srs.ef;
      it.srs.interval = (isFail && intervalDays === 0) ? 0 : (intervalDays > 0 ? intervalDays : 1);
      it.srs.due = nextCard.due || (now + (it.srs.interval || 1) * DAY);
      this.saveUserVocab();
      return it;
    }

    if (!isFail) {
      if (it.srs.stage === 0) {
        intervalDays = 1;
      } else if (it.srs.stage === 1) {
        intervalDays = 3;
      } else {
        var baseIdx = Math.min(it.srs.stage - 1, SRS_INTERVALS.length - 1);
        var prevDays = SRS_INTERVALS[baseIdx] || 7;
        intervalDays = Math.round(prevDays * (it.srs.ef || 2.5));
      }
      it.srs.stage = Math.min(it.srs.stage + 1, SRS_INTERVALS.length + 2);
      it.mastered = true;
      it.srs.ef = Math.min(2.5, +((it.srs.ef || 2.5) + 0.1).toFixed(2));
      it.srs.ease = it.srs.ef;
      it.srs.reps = (it.srs.reps || 0) + 1;
    } else {
      it.srs.stage = 0;
      it.mastered = false;
      it.weakCount += 1;
      it.srs.lapses = it.weakCount;
      intervalDays = 1;
      it.srs.ef = Math.max(1.3, +((it.srs.ef || 2.5) - 0.2).toFixed(2));
      it.srs.ease = it.srs.ef;
    }

    it.srs.interval = intervalDays;
    it.srs.due = now + intervalDays * DAY;
    this.saveUserVocab();
    return it;
  };

  proto.getVocabDueCount = function () {
    var now = Date.now();
    return (this.userVocabList || []).filter(function (it) {
      return it.srs && it.srs.due > 0 && it.srs.due <= now;
    }).length;
  };

  proto.formatVocabDue = function (itOrTs) {
    var due = (typeof itOrTs === 'number') ? itOrTs : ((itOrTs && itOrTs.srs && itOrTs.srs.due) || 0);
    if (!due) return '未安排复习';
    var d = due - Date.now();
    if (d <= 0) return '今日到期';
    var days = Math.ceil(d / DAY);
    return days <= 1 ? '明天复习' : days + '天后复习';
  };

  proto.formatVocabDueShort = function (itOrTs) {
    var due = (typeof itOrTs === 'number') ? itOrTs : ((itOrTs && itOrTs.srs && itOrTs.srs.due) || 0);
    if (!due) return '';
    var d = due - Date.now();
    if (d <= 0) return '到期';
    var days = Math.ceil(d / DAY);
    return days <= 1 ? '明天' : days + '天';
  };

  // ================= 词典增强：例句 / 词根 / 图解 =================
  proto._vpEnrichKey = function (word) {
    var E = window.VOCAB_ENRICH;
    if (!E) return null;
    var key = String(word || '').trim().toLowerCase();
    var D = window.MARINE_DICT;
    var tryKeys = [key];
    if (E.aliases[key]) tryKeys.push(E.aliases[key]);
    if (D && D.f && D.f[key]) tryKeys.push(D.f[key]); // 屈折还原：camshafts -> camshaft
    for (var i = 0; i < tryKeys.length; i++) {
      var k = tryKeys[i];
      if ((E.examples && E.examples[k]) || (E.roots && E.roots[k]) || (E.images && E.images[k])) return k;
    }
    return key in (E.examples || {}) || key in (E.roots || {}) || key in (E.images || {}) ? key : null;
  };

  proto.findVocabExample = function (word) {
    var E = window.VOCAB_ENRICH;
    if (!E || !E.examples) return null;
    var key = this._vpEnrichKey(word);
    if (!key || !E.examples[key] || !E.examples[key].length) return null;
    return E.examples[key][Math.floor(Math.random() * E.examples[key].length)];
  };

  proto.findVocabImage = function (word) {
    var E = window.VOCAB_ENRICH;
    if (!E || !E.images) return null;
    var key = this._vpEnrichKey(word);
    if (key && E.images[key]) return E.images[key];
    var alias = E.imageAliases && E.imageAliases[String(word || '').trim().toLowerCase()];
    return alias && E.images[alias] ? E.images[alias] : null;
  };

  // 词根拆解：先查精选表，再用内置词典做复合词自动拆分（camshaft = cam + shaft）
  proto.findVocabRoots = function (word) {
    var E = window.VOCAB_ENRICH;
    var key = this._vpEnrichKey(word);
    if (E && E.roots && key && E.roots[key]) return E.roots[key];
    var raw = String(word || '').trim().toLowerCase();
    var D = window.MARINE_DICT;
    if (!D || !D.w) return null;

    var meanOf = function (w) {
      var m = D.m && D.m[w] && D.m[w][0];
      if (m) return String(m).replace(/^[;；,，\s]+/, '');
      var e = D.w[w];
      if (!e) return '';
      var line = String(e[1] || '').split('\n')[0].trim();
      return line.replace(/^\[[^\]]*\]\s*/, '');
    };

    // 词组/连字符：按空格拆段释义（exhaust valve = exhaust + valve）
    var tokens = raw.split(/[\s\-]+/).filter(Boolean);
    if (tokens.length > 1 && tokens.length <= 3) {
      var parts = [];
      tokens.forEach(function (tk) {
        var m = meanOf(tk);
        if (m) parts.push([tk, m]);
      });
      if (parts.length === tokens.length && parts.length > 1) return { parts: parts, note: '' };
      return null;
    }
    if (tokens.length !== 1 || !/^[a-z]{5,}$/.test(raw)) return null;

    // 复合词：在词典两端都命中处切开（取最长左段）
    for (var i = 3; i <= raw.length - 3; i++) {
      var a = raw.slice(0, i), b = raw.slice(i);
      if (D.w[a] && D.w[b]) {
        var ma = meanOf(a), mb = meanOf(b);
        if (ma && mb) return { parts: [[a, ma], [b, mb]], note: '' };
      }
    }
    return null;
  };

  // ================= 新词默认字段 + 释义自动补全 =================
  function enrichNewlyAddedVocab(app, word) {
    if (!app || !app.userVocabList || !app.userVocabList[0]) return;
    var it = normItem(app.userVocabList[0]);
    if (!it.meaning) {
      try {
        var hit = app.lookupDictEntry(app.normalizeDictText(word));
        if (hit) it.meaning = app.composeDictMeaning(hit).replace(/\n+/g, '；');
      } catch (e) { /* 词典未就绪时忽略 */ }
    }
    app.saveUserVocab();
  }
  if (typeof QuizApp.on === 'function') {
    QuizApp.on('vocab:added', function (payload) {
      if (payload && payload.app && payload.word) enrichNewlyAddedVocab(payload.app, payload.word);
    });
  } else {
    var _baseAddWord = proto.addWordToVocab;
    proto.addWordToVocab = function (word, meaning, sourceQuestionId) {
      var ok = _baseAddWord.call(this, word, meaning, sourceQuestionId);
      if (ok) enrichNewlyAddedVocab(this, word);
      return ok;
    };
  }

  // ================= 删除撤销（防误触，绑定 bankId 防跨库撤销串写） =================
  proto.removeWordsWithUndo = function (words) {
    var snapshot = this.removeVocabWords(words || []);
    if (!snapshot) return 0;
    this.vocabUndo = snapshot;
    var n = snapshot.entries.length;
    this.showVocabActionToast('已从本机移出 ' + n + ' 个生词', '撤销', function () { this.undoVocabRemove(); }.bind(this));
    return n;
  };

  proto.undoVocabRemove = async function () {
    var u = this.vocabUndo;
    if (!u) return;
    if (u.bankId != null && String(u.bankId) !== String(this.currentBankId)) {
      this.vocabUndo = null;
      this.showToast('已切换题库，无法撤销原题库删词');
      return;
    }
    this.vocabUndo = null;
    var ok = await this.restoreVocabSnapshot(u);
    if (String(u.bankId) !== String(this.currentBankId)) return;
    if (!ok && !this.vocabUndo) {
      this.vocabUndo = u;
      this.showVocabActionToast('撤销未保存，请清理空间后重试', '重试', this.undoVocabRemove.bind(this));
    } else {
      this.showToast(ok ? '已撤销移出' : '撤销未保存');
    }
    this.switchVocabTab(this.vocabActiveTab || 'list');
  };

  // 带操作按钮的浮动提示（区别于纯文本 toast）
  proto.showVocabActionToast = function (message, actionText, cb) {
    var el = document.getElementById('vp-action-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'vp-action-toast';
      el.className = 'vp-action-toast';
      el.innerHTML = '<span class="vp-at-msg"></span><button type="button" class="vp-at-btn"></button>';
      document.body.appendChild(el);
    }
    el.querySelector('.vp-at-msg').textContent = message;
    var btn = el.querySelector('.vp-at-btn');
    btn.textContent = actionText || '撤销';
    btn.onclick = function () {
      el.classList.remove('show');
      if (typeof cb === 'function') cb();
    };
    el.classList.add('show');
    if (this._vpToastTimer) clearTimeout(this._vpToastTimer);
    this._vpToastTimer = setTimeout(function () { el.classList.remove('show'); }, 6000);
  };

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

// [分片→vocab_plus.js] 分栏切换钩子、弹窗挂接与一次性 UI 注入启动｜只改分片；改完 npm run build:parts
  // ================= 分栏切换 / 返回键 / 弹窗事件钩子 =================
  function handleSwitchTabQuiz(app) {
    app.stopSpeaking();
    app.vocabCardSpeakWord = null;
    app.vocabSelectMode = false;
    app.vocabSelected.clear();
    app.vocabActiveTab = 'quiz';
    if (app.dom.vocabTabCardBtn) app.dom.vocabTabCardBtn.classList.remove('active');
    if (app.dom.vocabTabListBtn) app.dom.vocabTabListBtn.classList.remove('active');
    var quizBtn = document.getElementById('vocab-tab-quiz-btn');
    if (quizBtn) quizBtn.classList.add('active');
    if (app.dom.vocabViewCard) app.dom.vocabViewCard.classList.remove('active');
    if (app.dom.vocabViewList) app.dom.vocabViewList.classList.remove('active');
    var quizPanel = document.getElementById('vocab-view-quiz');
    if (quizPanel) quizPanel.classList.add('active');
    app.renderVocabQuiz();
    app.renderVocabSelectBar();
  }
  function clearQuizTabDom(app) {
    if (!app) return;
    if (app._vpQuizTimer) { clearTimeout(app._vpQuizTimer); app._vpQuizTimer = null; }
    if (app._vpSpeakTimer) { clearTimeout(app._vpSpeakTimer); app._vpSpeakTimer = null; }
    var qb = document.getElementById('vocab-tab-quiz-btn');
    if (qb) qb.classList.remove('active');
    var qp = document.getElementById('vocab-view-quiz');
    if (qp) qp.classList.remove('active');
  }
  function handleVocabModalOpened(app) {
    try {
      var overlay = app && app.dom && app.dom.vocabModalOverlay;
      if (overlay && overlay.classList.contains('open')) {
        app._vpState();
        if (!app.vocabActiveTab || app.vocabActiveTab === 'card') app.switchVocabTab('list');
        if (app.updateVocabBadge) app.updateVocabBadge();
        var due = app.getVocabDueCount();
        if (due > 0) app.showToast('今日有 ' + due + ' 个生词到期，建议先复习');
        if (!window.VOCAB_ENRICH && window.__VocabEnrichLoader && typeof window.__VocabEnrichLoader.ensure === 'function') {
          window.__VocabEnrichLoader.ensure().then(function (ok) {
            if (!ok || !window.VOCAB_ENRICH) return;
            var curOverlay = app && app.dom && app.dom.vocabModalOverlay;
            if (!(curOverlay && curOverlay.classList.contains('open'))) return;
            if (app.vocabActiveTab === 'list' && typeof app.renderVocabListView === 'function') {
              app.renderVocabListView();
            } else if (app.vocabActiveTab === 'card' && typeof app.renderVocabCardView === 'function') {
              app.renderVocabCardView();
            }
          });
        }
      }
    } catch (e) { /* ignore */ }
  }
  if (typeof QuizApp.on === 'function' && typeof QuizApp.addHook === 'function') {
    QuizApp.addHook('vocab:switchTabOverride', function (state, ctx) {
      var app = (ctx && ctx.app) || (state && state.app);
      var tab = (ctx && ctx.tab) || (state && state.tab);
      if (!app) return state;
      if (tab === 'quiz') {
        handleSwitchTabQuiz(app);
        return Object.assign({}, state, { handled: true });
      }
      clearQuizTabDom(app);
      return state;
    }, 10);
    QuizApp.addHook('app:backAction', function (state, ctx) {
      var app = (ctx && ctx.app) || (state && state.app);
      var dlg = document.getElementById('vp-word-dialog');
      if (dlg && dlg.classList.contains('open') && app) {
        app.closeVocabWordDialog();
        return Object.assign({}, state, { handled: true });
      }
      return state;
    }, 10);
    QuizApp.on('vocab:opened', function (payload) {
      handleVocabModalOpened(payload && payload.app);
    });
    QuizApp.on('vocab:closed', function (payload) {
      var app = payload && payload.app;
      if (!app) return;
      if (app._vpQuizTimer) { clearTimeout(app._vpQuizTimer); app._vpQuizTimer = null; }
      if (app._vpSpeakTimer) { clearTimeout(app._vpSpeakTimer); app._vpSpeakTimer = null; }
      app.closeVocabWordDialog();
    });
    QuizApp.on('bank:switched', function (payload) {
      var app = payload && payload.app;
      if (!app) return;
      if (app._vpQuizTimer) { clearTimeout(app._vpQuizTimer); app._vpQuizTimer = null; }
      if (app._vpSpeakTimer) { clearTimeout(app._vpSpeakTimer); app._vpSpeakTimer = null; }
      app.vocabUndo = null;
      app.vocabQuiz = null;
      app.vocabTest = null;
    });
  } else {
    var _baseSwitchTab = proto.switchVocabTab;
    proto.switchVocabTab = function (tab) {
      if (tab === 'quiz') { handleSwitchTabQuiz(this); return; }
      clearQuizTabDom(this);
      return _baseSwitchTab.call(this, tab);
    };
    var _baseBack = proto.handleBackAction;
    proto.handleBackAction = function () {
      var dlg = document.getElementById('vp-word-dialog');
      if (dlg && dlg.classList.contains('open')) { this.closeVocabWordDialog(); return true; }
      return _baseBack.call(this);
    };
    var _baseOpenModal = proto.openVocabModal;
    proto.openVocabModal = function () {
      _baseOpenModal.call(this);
      handleVocabModalOpened(this);
    };
    var _baseCloseModal = proto.closeVocabModal;
    proto.closeVocabModal = function () {
      if (this._vpQuizTimer) { clearTimeout(this._vpQuizTimer); this._vpQuizTimer = null; }
      if (this._vpSpeakTimer) { clearTimeout(this._vpSpeakTimer); this._vpSpeakTimer = null; }
      this.closeVocabWordDialog();
      return _baseCloseModal.call(this);
    };
  }

  // ================= 一次性 UI 注入 =================
  function installVocabPlusUI() {
    // 卡片背诵并入"我的词库"：隐藏独立页签（点词库里的单词即进卡片讲解）
    var cardTabBtn = document.getElementById('vocab-tab-card-btn');
    if (cardTabBtn) cardTabBtn.style.display = 'none';

    // lianti 4c858d7 起原生自带"自测"分栏、排序下拉与标签筛选，老基座才注入 quiz 分栏与排序按钮
    var hasNativeQuiz = document.getElementById('vocab-tab-quiz-btn') || document.getElementById('vocab-tab-test-btn');

    if (!hasNativeQuiz) {
      // 1. "自测"分栏按钮
      var tabsNav = document.querySelector('.vocab-tabs-nav');
      if (tabsNav) {
        var btn = document.createElement('button');
        btn.id = 'vocab-tab-quiz-btn';
        btn.className = 'vocab-tab-item';
        btn.setAttribute('data-tab', 'quiz');
        btn.type = 'button';
        btn.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-target"></use></svg><span>自测</span>';
        btn.addEventListener('click', function () {
          if (window.app) window.app.switchVocabTab('quiz');
        });
        tabsNav.appendChild(btn);
      }

      // 2. 自测面板
      var modalBody = document.querySelector('.vocab-modal-body');
      if (modalBody) {
        var panel = document.createElement('div');
        panel.id = 'vocab-view-quiz';
        panel.className = 'vocab-view-panel';
        panel.innerHTML = '<div id="vp-quiz-box" class="vp-quiz-box"></div>';
        modalBody.appendChild(panel);
      }

      // 3. 排序按钮 + 过滤芯片行（替换原静态筛选组）
      var searchRow = document.querySelector('#vocab-view-list .vocab-search-row');
      var oldFilterGroup = document.querySelector('#vocab-view-list .vocab-filter-group');
      if (oldFilterGroup) oldFilterGroup.style.display = 'none';
      if (searchRow) {
        var sortBtn = document.createElement('button');
        sortBtn.id = 'vp-sort-btn';
        sortBtn.className = 'vocab-action-pill';
        sortBtn.type = 'button';
        sortBtn.title = '切换排序方式';
        sortBtn.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-scale"></use></svg><span>按加入时间</span>';
        sortBtn.addEventListener('click', function () {
          if (!window.app) return;
          var modes = ['add', 'alpha', 'mastery', 'due'];
          var cur = modes.indexOf(window.app.vocabSortMode || 'add');
          window.app.vocabSortMode = modes[(cur + 1) % modes.length];
          window.app.renderVocabListView();
        });
        searchRow.insertBefore(sortBtn, searchRow.firstChild);
      }
    }

    // 3b. 增强筛选芯片行（到期/顽固词/核心必背 + 标签芯片）：新老基座都启用。
    // 原生筛选组只接 all/unmastered/mastered 三档，而筛选判定早已支持 due/weak/core，
    // 老守卫导致这排芯片在新基座从未渲染——现移出守卫，替换原生三档组。
    (function ensureVpFilterRow() {
      if (document.getElementById('vp-filter-row')) return;
      var searchRow = document.querySelector('#vocab-view-list .vocab-search-row');
      if (!searchRow) return;
      var oldFilterGroup = document.querySelector('#vocab-view-list .vocab-filter-group');
      if (oldFilterGroup) oldFilterGroup.style.display = 'none';
      var filterRow = document.createElement('div');
      filterRow.id = 'vp-filter-row';
      filterRow.className = 'vp-filter-row';
      searchRow.insertAdjacentElement('afterend', filterRow);
    })();

    // 4. 勾选浮条批量按钮（仅老基座；新基座原生浮条已带 标签/掌握/移除，避免重复）
    if (!hasNativeQuiz) {
      var bar = document.getElementById('vocab-select-bar');
      if (bar && !document.getElementById('vp-sel-all-btn')) {
        var doneBtn = document.getElementById('vocab-select-done-btn');
        var mkBtn = function (id, html, title) {
          var b = document.createElement('button');
          b.id = id; b.type = 'button'; b.title = title || '';
          b.className = 'vocab-select-speak-btn vp-sel-btn';
          b.disabled = true;
          b.innerHTML = html;
          return b;
        };
        var allBtn = mkBtn('vp-sel-all-btn', '<svg class="ic" aria-hidden="true"><use href="#i-check"></use></svg><span>全选</span>');
        var tagBtn = mkBtn('vp-sel-tag-btn', '<svg class="ic" aria-hidden="true"><use href="#i-layers"></use></svg><span>打标签</span>');
        var masterBtn = mkBtn('vp-sel-master-btn', '<svg class="ic" aria-hidden="true"><use href="#i-check-circle"></use></svg><span>标掌握</span>');
        var delBtn = mkBtn('vp-sel-del-btn', '<svg class="ic" aria-hidden="true"><use href="#i-trash"></use></svg><span>移出</span>');
        var anchor = doneBtn || bar.lastElementChild;
        [allBtn, tagBtn, masterBtn, delBtn].forEach(function (b) { bar.insertBefore(b, anchor); });
        allBtn.addEventListener('click', function () {
          if (!window.app) return;
          var visible = window.app._vpVisibleList || [];
          var allSel = visible.length > 0 && visible.every(function (it) { return window.app.vocabSelected.has(it.word); });
          window.app.vocabSelected.clear();
          if (!allSel) visible.forEach(function (it) { window.app.vocabSelected.add(it.word); });
          window.app.renderVocabListView();
        });
        tagBtn.addEventListener('click', function () {
          if (window.app && window.app.vocabSelected.size) window.app.openVocabTagDialog(Array.from(window.app.vocabSelected));
        });
        masterBtn.addEventListener('click', function () {
          if (!window.app || !window.app.vocabSelected.size) return;
          var words = Array.from(window.app.vocabSelected);
          words.forEach(function (w) { window.app.applyVocabReview(w, true); });
          window.app.showToast('已掌握 ' + words.length + ' 词，复习计划已顺延');
          window.app.renderVocabListView(); // 保留勾选，便于继续批量操作
        });
        delBtn.addEventListener('click', function () {
          if (!window.app || !window.app.vocabSelected.size) return;
          var words = Array.from(window.app.vocabSelected);
          var n = window.app.removeWordsWithUndo(words);
          if (n > 0) {
            window.app.vocabSelected.clear();
            window.app.renderVocabListView();
          }
        });
      }
    }

    // 5. 词汇管理弹窗
    var dlg = document.createElement('div');
    dlg.id = 'vp-word-dialog';
    dlg.className = 'modal-overlay';
    dlg.innerHTML =
      '<div class="modal-dialog vp-word-dialog">' +
        '<div class="modal-header"><h3>词汇管理</h3><p></p></div>' +
        '<div class="vp-wd-body">' +
          '<div id="vp-wd-wordrow" class="vp-wd-wordrow">' +
            '<span id="vp-wd-word" class="vp-wd-word"></span>' +
            '<span id="vp-wd-phon" class="vp-wd-phon"></span>' +
            '<button id="vp-wd-speak" class="vocab-speak-btn" type="button" title="朗读单词"><svg class="ic" aria-hidden="true"><use href="#i-volume"></use></svg></button>' +
          '</div>' +
          '<div id="vp-wd-meaning-field" class="add-word-field"><label for="vp-wd-meaning">中文释义</label>' +
            '<input type="text" id="vp-wd-meaning" class="add-word-input" placeholder="补充或修正释义"></div>' +
          '<div class="vp-wd-field"><label>重要性</label><div id="vp-wd-importance" class="vp-chip-row"></div></div>' +
          '<div class="vp-wd-field"><label>分类标签</label><div id="vp-wd-tags" class="vp-chip-row"></div>' +
            '<div class="vp-wd-tagadd"><input type="text" id="vp-wd-newtag" class="add-word-input" placeholder="新标签（如：燃油系统）" maxlength="8">' +
            '<button id="vp-wd-addtag" class="vocab-action-pill" type="button"><svg class="ic" aria-hidden="true"><use href="#i-plus"></use></svg><span>添加</span></button></div></div>' +
          '<div id="vp-wd-srs" class="vp-wd-srs"></div>' +
          '<div id="vp-wd-enrich" class="vp-wd-enrich"></div>' +
        '</div>' +
        '<div id="vp-wd-review-row" class="modal-actions">' +
          '<button id="vp-wd-weak" class="modal-cancel-btn" type="button">需强化</button>' +
          '<button id="vp-wd-master" class="modal-cancel-btn" type="button">记住了</button>' +
        '</div>' +
        '<div class="modal-actions">' +
          '<button id="vp-wd-del" class="modal-cancel-btn vp-danger-link" type="button">移出生词本</button>' +
          '<button id="vp-wd-cancel" class="modal-cancel-btn" type="button">取消</button>' +
          '<button id="vp-wd-save" class="primary-btn" type="button">保存</button>' +
        '</div>' +
      '</div>';
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg && window.app) window.app.closeVocabWordDialog();
    });
    document.body.appendChild(dlg);

    var closeVpDialog = function () { if (window.app) window.app.closeVocabWordDialog(); };
    document.getElementById('vp-wd-cancel').addEventListener('click', closeVpDialog);
    document.getElementById('vp-wd-save').addEventListener('click', function () { if (window.app) window.app.submitVocabWordDialog(); });
    document.getElementById('vp-wd-speak').addEventListener('click', function () {
      if (window.app && window.app._vpDialog && window.app._vpDialog.word) window.app.speakEnglish(window.app._vpDialog.word);
    });
    document.getElementById('vp-wd-weak').addEventListener('click', function () {
      if (!window.app || !window.app._vpDialog || window.app._vpDialog.batch) return;
      var word = window.app._vpDialog.word;
      window.app.applyVocabReview(word, false);
      window.app.showToast('已记入强化：明天复习「' + word + '」');
      window.app.closeVocabWordDialog();
      window.app.switchVocabTab(window.app.vocabActiveTab || 'list');
    });
    document.getElementById('vp-wd-master').addEventListener('click', function () {
      if (!window.app || !window.app._vpDialog || window.app._vpDialog.batch) return;
      var word = window.app._vpDialog.word;
      var it = window.app.applyVocabReview(word, true);
      var days = it ? ((it.srs && it.srs.interval) || srsDays(it.srs && it.srs.stage)) : 3;
      window.app.showToast('下次复习：' + (days <= 1 ? '明天' : days + '天后') + '「' + word + '」');
      window.app.closeVocabWordDialog();
      window.app.switchVocabTab(window.app.vocabActiveTab || 'list');
    });
    document.getElementById('vp-wd-del').addEventListener('click', function () {
      if (!window.app || !window.app._vpDialog || window.app._vpDialog.batch) return;
      var word = window.app._vpDialog.word;
      window.app.removeWordsWithUndo([word]);
      window.app.closeVocabWordDialog();
      window.app.vocabCardRevealed = false;
      if (window.app.vocabActiveTab === 'card' && typeof window.app.renderVocabCardView === 'function') {
        window.app.renderVocabCardView();
      } else {
        window.app.renderVocabListView();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', installVocabPlusUI);
  } else {
    installVocabPlusUI();
  }
})();
