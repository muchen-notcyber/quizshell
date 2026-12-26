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

