// [分片→ui_refine.js] Ctrl+K 命令面板与搜题、个人档案（头像/勋章/里程碑）、首页入场动效｜只改分片；改完 npm run build:ui
  /* ---------------- Ctrl+K 全局命令与搜题面板 ---------------- */

  function ensureAbyssCmdk() {
    if ($('abyss-cmdk-overlay') || !document.body) return;
    var ov = document.createElement('div');
    ov.id = 'abyss-cmdk-overlay';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', '全局命令与搜题面板');
    ov.innerHTML =
      '<div class="abyss-cmdk-box">' +
        '<div class="abyss-cmdk-head">' +
          svgIc('i-search') +
          '<input id="abyss-cmdk-input" class="abyss-cmdk-input" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="abyss-cmdk-list" aria-label="搜索题目或命令" placeholder="题号直达 / 多个关键词 / 快捷命令" autocomplete="off">' +
          '<button type="button" class="abyss-cmdk-esc" id="abyss-cmdk-close" aria-label="关闭搜索">关闭</button>' +
        '</div>' +
        '<div class="abyss-cmdk-tools">' +
          '<div class="abyss-cmdk-filters" role="group" aria-label="按学习状态筛选">' +
            [['all','全部'],['unanswered','未答'],['wrong','错题'],['favorite','收藏'],['note','笔记']].map(function (f) {
              return '<button type="button" data-cmdk-filter="' + f[0] + '" aria-pressed="' + (f[0] === 'all') + '">' + f[1] + '</button>';
            }).join('') +
          '</div>' +
          '<select id="abyss-cmdk-chapter" aria-label="限定搜索章节"><option value="all">全部章节</option></select>' +
        '</div>' +
        '<div id="abyss-cmdk-summary" class="abyss-cmdk-summary" role="status" aria-live="polite"></div>' +
        '<div id="abyss-cmdk-list" class="abyss-cmdk-list" role="listbox" aria-label="搜索结果与快捷命令"></div>' +
        '<div class="abyss-cmdk-foot"><span><kbd class="abyss-kbd">↑</kbd><kbd class="abyss-kbd">↓</kbd> 选择 · <kbd class="abyss-kbd">Enter</kbd> 打开 · <kbd class="abyss-kbd">Esc</kbd> 关闭</span><button type="button" id="abyss-cmdk-clear-recent">清空最近访问</button></div>' +
      '</div>';
    document.body.appendChild(ov);

    ov.addEventListener('click', function (e) {
      if (e.target === ov) closeAbyssCmdk();
    });
    var closeBtn = $('abyss-cmdk-close');
    if (closeBtn) closeBtn.addEventListener('click', closeAbyssCmdk);
    ov.querySelectorAll('[data-cmdk-filter]').forEach(function (button) {
      button.addEventListener('click', function () {
        abyssCmdkFilter = button.getAttribute('data-cmdk-filter');
        abyssCmdkIdx = 0; abyssCmdkLimit = 40;
        renderAbyssCmdk($('abyss-cmdk-input').value);
      });
    });
    $('abyss-cmdk-chapter').addEventListener('change', function (e) {
      abyssCmdkChapter = e.target.value;
      abyssCmdkIdx = 0; abyssCmdkLimit = 40;
      renderAbyssCmdk($('abyss-cmdk-input').value);
    });
    $('abyss-cmdk-clear-recent').addEventListener('click', function () {
      var app = getApp();
      if (app) {
        var bridge = typeof window !== 'undefined' ? window.__userStoreBridge : null;
        if (bridge && typeof bridge.remove === 'function') {
          bridge.remove('search_recent:' + app.currentBankId, 'quiz_search_recent_v1_' + app.currentBankId);
        } else {
          try { localStorage.removeItem('quiz_search_recent_v1_' + app.currentBankId); } catch (_) {}
        }
      }
      renderAbyssCmdk($('abyss-cmdk-input').value);
    });
    var listEl = $('abyss-cmdk-list');
    if (listEl) {
      listEl.addEventListener('click', function (e) {
        var moreBtn = e.target && e.target.closest ? e.target.closest('#abyss-cmdk-more') : null;
        if (moreBtn) {
          var top = listEl.scrollTop;
          abyssCmdkLimit += 40;
          var inpEl = $('abyss-cmdk-input');
          renderAbyssCmdk(inpEl ? inpEl.value : '');
          listEl.scrollTop = top;
          return;
        }
        var btn = e.target && e.target.closest ? e.target.closest('[data-cmdk-idx]') : null;
        if (!btn) return;
        var idx = Number(btn.getAttribute('data-cmdk-idx'));
        var picked = abyssCmdkItems[idx];
        if (picked && typeof picked.run === 'function') {
          closeAbyssCmdk({ restoreFocus: false });
          picked.run();
        }
      });
    }
    ov.addEventListener('keydown', function (e) {
      if (e.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAbyssCmdk(); }
      if (e.key !== 'Tab') return;
      var controls = Array.prototype.filter.call(ov.querySelectorAll('input, select, button'), function (el) { return !el.disabled && el.getClientRects().length; });
      var first = controls[0], last = controls[controls.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });

    var inp = $('abyss-cmdk-input');
    if (inp) {
      inp.addEventListener('input', function (e) {
        if (e.isComposing || e.keyCode === 229) return;
        abyssCmdkIdx = 0;
        abyssCmdkLimit = 40;
        if (abyssCmdkTimer) {
          clearTimeout(abyssCmdkTimer);
          abyssCmdkTimer = null;
        }
        var val = inp.value;
        if (!val.trim()) {
          renderAbyssCmdk(val);
          return;
        }
        abyssCmdkTimer = setTimeout(function () {
          abyssCmdkTimer = null;
          if (ov.classList.contains('open')) renderAbyssCmdk(inp.value);
        }, 80);
      });
      inp.addEventListener('compositionend', function () {
        if (abyssCmdkTimer) {
          clearTimeout(abyssCmdkTimer);
          abyssCmdkTimer = null;
        }
        abyssCmdkIdx = 0; abyssCmdkLimit = 40; renderAbyssCmdk(inp.value);
      });
      inp.addEventListener('keydown', function (e) {
        if (e.isComposing) return;
        if (['Escape', 'ArrowDown', 'ArrowUp', 'Enter'].indexOf(e.key) !== -1) e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          closeAbyssCmdk();
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (abyssCmdkItems.length) {
            abyssCmdkIdx = (abyssCmdkIdx + 1) % abyssCmdkItems.length;
            highlightCmdkActive();
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (abyssCmdkItems.length) {
            abyssCmdkIdx = (abyssCmdkIdx - 1 + abyssCmdkItems.length) % abyssCmdkItems.length;
            highlightCmdkActive();
          }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          var picked = abyssCmdkItems[abyssCmdkIdx];
          if (picked && typeof picked.run === 'function') {
            closeAbyssCmdk({ restoreFocus: false });
            picked.run();
          }
        }
      });
    }
    if (!abyssCmdkVisBound) {
      abyssCmdkVisBound = true;
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) return;
        var curOv = $('abyss-cmdk-overlay');
        var curInp = $('abyss-cmdk-input');
        if (!curOv || !curInp || !curOv.classList.contains('open')) return;
        var active = document.activeElement;
        if (!active || active === document.body || !curOv.contains(active)) {
          requestAnimationFrame(function () {
            try {
              if (!document.hidden && curOv.classList.contains('open')) {
                curInp.focus({ preventScroll: true });
              }
            } catch (_) {}
          });
        }
      });
    }
  }

  function highlightCmdkActive() {
    var box = $('abyss-cmdk-list');
    var inp = $('abyss-cmdk-input');
    if (!box) return;
    var activeId = '';
    box.querySelectorAll('.abyss-cmdk-item').forEach(function (el, idx) {
      var isSel = idx === abyssCmdkIdx;
      var itemId = el.id || ('abyss-cmdk-opt-' + idx);
      if (!el.id) el.id = itemId;
      el.setAttribute('role', 'option');
      el.setAttribute('aria-selected', String(isSel));
      el.classList.toggle('is-selected', isSel);
      if (isSel) {
        activeId = itemId;
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest' });
        }
      }
    });
    if (inp) {
      if (activeId) inp.setAttribute('aria-activedescendant', activeId);
      else inp.removeAttribute('aria-activedescendant');
    }
  }

  function buildCmdkDisplaySnippet(qObj, plainStem, noteText, tokens) {
    var cleanStem = String(plainStem || '').replace(/\s+/g, ' ').trim();
    if (!tokens || !tokens.length) return cleanStem.slice(0, 100);
    var lowerStem = cleanStem.toLowerCase();
    var firstPos = -1;
    for (var ti = 0; ti < tokens.length; ti++) {
      var tk = tokens[ti];
      if (!tk) continue;
      var p = lowerStem.indexOf(tk);
      if (p !== -1 && (firstPos === -1 || p < firstPos)) firstPos = p;
    }
    if (firstPos !== -1) {
      if (cleanStem.length <= 100 || firstPos < 60) return cleanStem.slice(0, 100);
      var sStart = Math.max(0, firstPos - 24);
      var sEnd = Math.min(cleanStem.length, sStart + 100);
      return (sStart > 0 ? '…' : '') + cleanStem.slice(sStart, sEnd) + (sEnd < cleanStem.length ? '…' : '');
    }
    // 题干未命中时，按 选项 → 解析 → 笔记 顺序定位命中窗口
    var sources = [
      { prefix: '[选项] ', text: Array.isArray(qObj.options) ? qObj.options.map(function (o) { return String(typeof o === 'string' ? o : (o && (o.text || o.content || o.label) || '')).replace(/<[^>]+>/g, ' '); }).join(' ') : '' },
      { prefix: '[解析] ', text: String(qObj.analysis || '').replace(/<[^>]+>/g, ' ') },
      { prefix: '[笔记] ', text: String(noteText || '') }
    ];
    for (var si = 0; si < sources.length; si++) {
      var srcText = sources[si].text.replace(/\s+/g, ' ').trim();
      if (!srcText) continue;
      var srcLower = srcText.toLowerCase();
      var hitPos = -1;
      for (var tj = 0; tj < tokens.length; tj++) {
        var tok = tokens[tj];
        if (!tok) continue;
        var hp = srcLower.indexOf(tok);
        if (hp !== -1 && (hitPos === -1 || hp < hitPos)) hitPos = hp;
      }
      if (hitPos !== -1) {
        var st = Math.max(0, hitPos - 22);
        var en = Math.min(srcText.length, st + 88);
        return sources[si].prefix + (st > 0 ? '…' : '') + srcText.slice(st, en) + (en < srcText.length ? '…' : '');
      }
    }
    return cleanStem.slice(0, 100);
  }

  function renderAbyssCmdk(rawQuery) {
    var box = $('abyss-cmdk-list');
    if (!box) return;
    var qStr = String(rawQuery || '').trim().toLowerCase();
    var app = getApp();
    var overlay = $('abyss-cmdk-overlay');
    if (overlay) overlay.querySelectorAll('[data-cmdk-filter]').forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-cmdk-filter') === abyssCmdkFilter));
    });

    var cmds = [
      { group: '快捷命令', icon: 'i-home', label: '打开主页备考概览', hint: '主页', keys: 'home 今日 主页 首页 驾驶舱', run: openAbyssHome },
      { group: '快捷命令', icon: 'i-award', label: '发起全真模拟考试', hint: '模考', keys: 'exam 模考 考试 测试', run: function () { closeAbyssHome(); var b = $('quick-exam-btn'); if (b) b.click(); } },
      { group: '快捷命令', icon: 'i-x-circle', label: '查看模考记录与模考错题', hint: '模考错题', keys: 'exam history wrong 模考 记录 错题 回顾', run: function () { closeAbyssHome(); if (app && typeof app.openExamSetup === 'function') app.openExamSetup('history'); } },
      { group: '快捷命令', icon: 'i-book', label: '切换刷题 / 快速背题模式', hint: 'R', keys: 'recite 背题 刷题', run: function () { closeAbyssHome(); var b = $('toggle-recite-btn'); if (b) b.click(); } },
      { group: '快捷命令', icon: 'i-moon', label: '切换主题：日间 / 夜间', hint: '外观', keys: 'theme 主题 日间 夜间 dark light', run: function () { if (app && typeof app.toggleTheme === 'function') app.toggleTheme(); } },
      { group: '快捷命令', icon: 'i-flame', label: '查看学习统计与打卡趋势', hint: '统计', keys: 'stats 统计 打卡 热力图 考期', run: openAbyssStats },
      { group: '快捷命令', icon: 'i-book-open', label: '打开英语生词本', hint: '词汇', keys: 'vocab 生词 英语 单词', run: function () { closeAbyssHome(); var b = $('filter-vocab-btn'); if (b) b.click(); } },
      { group: '快捷命令', icon: 'i-layers', label: '切换题库与章节目录', hint: '题库', keys: 'bank 题库 章节 目录', run: function () { closeAbyssHome(); var b = $('bank-selector-btn'); if (b) b.click(); } },
      { group: '快捷命令', icon: 'i-settings', label: '打开设置中心', hint: '设置', keys: 'settings 设置 字体 语速 ai 备份', run: function () { closeAbyssHome(); var b = $('settings-btn'); if (b) b.click(); } }
    ];

    var matchedCmds = !qStr ? cmds : cmds.filter(function (c) {
      return (c.label + ' ' + c.hint + ' ' + c.keys).toLowerCase().indexOf(qStr) !== -1;
    });
    if (abyssCmdkFilter !== 'all' || abyssCmdkChapter !== 'all') matchedCmds = [];

    var matchedQs = [];
    var matchCount = 0;
    var showingRecent = !qStr && abyssCmdkFilter === 'all' && abyssCmdkChapter === 'all';
    if (app && typeof app.getCurrentBank === 'function') {
      var bank = app.getCurrentBank();
      var qs = (bank && Array.isArray(bank.questions)) ? bank.questions : [];
      var answers = app.getCurrentBankAnswers() || {};
      var favorites = typeof app.getCurrentBankFavorites === 'function' ? app.getCurrentBankFavorites() : {};
      var recent = [];
      try {
        var bridgeRecent = typeof window !== 'undefined' ? window.__userStoreBridge : null;
        if (bridgeRecent && typeof bridgeRecent.read === 'function') {
          recent = bridgeRecent.read('search_recent:' + app.currentBankId, 'quiz_search_recent_v1_' + app.currentBankId, []);
        } else {
          recent = JSON.parse(localStorage.getItem('quiz_search_recent_v1_' + app.currentBankId) || '[]');
        }
      } catch (_) {}
      if (!Array.isArray(recent)) recent = [];
      recent = recent.filter(function (id) { return typeof id === 'string'; }).slice(0, 6);
      var getPlainStem = function (item, indexEntry) {
        if (indexEntry && typeof indexEntry.stem === 'string') return indexEntry.stem;
        if (item._cmdkPlainStem !== undefined) return item._cmdkPlainStem;
        var s = String(item.title || item.question || '').replace(/<[^>]+>/g, '');
        item._cmdkPlainStem = s;
        return s;
      };
      var pushCmdkQuestion = function (item, idxNum, plainStem, noteText, answered, record, favorite, isDirect, queryTokens) {
        var status = (!answered ? '未答' : record.isCorrect ? '已答对' : '已答错') + (favorite ? ' · 收藏' : '') + (noteText.trim() ? ' · 笔记' : '');
        var displaySnippet = isDirect ? String(plainStem || '').slice(0, 100) : buildCmdkDisplaySnippet(item, plainStem, noteText, queryTokens);
        matchedQs.push({
          group: showingRecent ? '最近访问' : isDirect ? '题号直达' : '匹配题目',
          icon: 'i-file',
          label: '#' + idxNum + ' ' + displaySnippet,
          hint: status,
          questionId: String(item.id),
          direct: isDirect,
          run: function () {
            closeAbyssHome();
            if (!isDirect && queryTokens && queryTokens.length) {
              app._pendingSearchHighlight = { qid: String(item.id), tokens: queryTokens.slice() };
            }
            if (typeof app.jumpToQuestionById === 'function') app.jumpToQuestionById(item.id);
            var current = typeof app.getCurrentQuestion === 'function' ? app.getCurrentQuestion() : null;
            if (current && String(current.id) === String(item.id)) {
              var next = [String(item.id)].concat(recent.filter(function (id) { return id !== String(item.id); })).slice(0, 6);
              var bridgeSave = typeof window !== 'undefined' ? window.__userStoreBridge : null;
              if (bridgeSave && typeof bridgeSave.write === 'function') {
                bridgeSave.write('search_recent:' + app.currentBankId, next, 'quiz_search_recent_v1_' + app.currentBankId);
              } else {
                try { localStorage.setItem('quiz_search_recent_v1_' + app.currentBankId, JSON.stringify(next)); } catch (_) {}
              }
            }
          }
        });
      };
      var tokens = qStr.split(/\s+/).filter(Boolean);
      if (showingRecent) {
        if (recent.length > 0) {
          var recentSet = new Set(recent);
          var hasPosMap = app._searchIndexBankId === String(bank.id) && app._searchIndexMap instanceof Map;
          var visitedIdx = [];
          if (hasPosMap) {
            for (var ri = 0; ri < recent.length; ri++) {
              var pos = app._searchIndexMap.get(recent[ri]);
              if (typeof pos === 'number' && pos >= 0 && pos < qs.length) visitedIdx.push(pos);
            }
          } else {
            for (var si = 0; si < qs.length; si++) {
              var qItem = qs[si];
              if (!qItem || !recentSet.has(String(qItem.id))) continue;
              visitedIdx.push(si);
              if (visitedIdx.length >= recentSet.size) break;
            }
          }
          for (var vi = 0; vi < visitedIdx.length; vi++) {
            var qIdx = visitedIdx[vi];
            var rItem = qs[qIdx];
            if (!rItem) continue;
            var rRec = answers[rItem.id];
            var rAnswered = !!(rRec && rRec.answered);
            var rFav = favorites[rItem.id] === true;
            var rNote = typeof app.getQuestionNote === 'function' ? app.getQuestionNote(rItem.id) : null;
            var rNoteText = String(rNote && rNote.text || '');
            matchCount++;
            pushCmdkQuestion(rItem, qIdx + 1, getPlainStem(rItem, null), rNoteText, rAnswered, rRec, rFav, false, tokens);
          }
          matchedQs.sort(function (a, b) { return recent.indexOf(a.questionId) - recent.indexOf(b.questionId); });
        }
      } else {
        var searchIndex = qStr && typeof app.getBankSearchIndex === 'function' ? app.getBankSearchIndex() : null;
        var numMatch = /^\d+$/.test(qStr) ? Number(qStr) : 0;
        var canReadWrong = typeof app.getQuestionWrongCount === 'function';
        var canReadNote = typeof app.getQuestionNote === 'function';
        for (var i = 0; i < qs.length; i++) {
          var item = qs[i];
          if (abyssCmdkChapter !== 'all' && String(item.chapterId) !== abyssCmdkChapter) continue;
          var record = answers[item.id];
          // Search describes stored learning status; retry mode only hides answers
          // on the practice card and must not relabel completed questions as new.
          var answered = !!(record && record.answered);
          if (abyssCmdkFilter === 'unanswered' && answered) continue;
          if (abyssCmdkFilter === 'favorite' && favorites[item.id] !== true) continue;
          var wrongChecked = false;
          if (abyssCmdkFilter === 'wrong') {
            var isWrong = (answered && !record.isCorrect) || (canReadWrong && app.getQuestionWrongCount(item.id) > 0);
            wrongChecked = true;
            if (!isWrong) continue;
          }
          var noteLoaded = false;
          var noteText = '';
          if (abyssCmdkFilter === 'note') {
            var nObj = canReadNote ? app.getQuestionNote(item.id) : null;
            noteText = String(nObj && nObj.text || '');
            noteLoaded = true;
            if (!noteText.trim()) continue;
          }
          var direct = numMatch === i + 1;
          var idxEntry = searchIndex && searchIndex[i];
          var matched = direct;
          if (!matched) {
            var baseText = idxEntry ? idxEntry.text : getPlainStem(item, null).toLowerCase();
            var baseHit = true;
            for (var ti = 0; ti < tokens.length; ti++) {
              if (baseText.indexOf(tokens[ti]) === -1) { baseHit = false; break; }
            }
            if (baseHit) {
              matched = true;
            } else if (canReadNote) {
              if (!noteLoaded) {
                var nObj2 = app.getQuestionNote(item.id);
                noteText = String(nObj2 && nObj2.text || '');
                noteLoaded = true;
              }
              if (noteText) {
                var combined = baseText + ' ' + noteText.toLowerCase();
                matched = tokens.every(function (token) { return combined.indexOf(token) !== -1; });
              }
            }
          }
          if (!matched) continue;
          matchCount++;
          if (matchedQs.length >= abyssCmdkLimit && !direct) continue;
          if (!noteLoaded && canReadNote) {
            var nObj3 = app.getQuestionNote(item.id);
            noteText = String(nObj3 && nObj3.text || '');
          }
          var favorite = favorites[item.id] === true;
          pushCmdkQuestion(item, i + 1, getPlainStem(item, idxEntry), noteText, answered, record, favorite, direct, tokens);
        }
        matchedQs.sort(function (a, b) { return Number(b.direct) - Number(a.direct); });
      }
    }

    var summary = $('abyss-cmdk-summary');
    if (summary) summary.textContent = showingRecent ? '最近访问 ' + matchedQs.length + ' 题 · 输入关键词可搜索题干、选项、解析和笔记' : '找到 ' + matchCount + ' 题 · 已显示 ' + matchedQs.length + ' 题';
    var clearRecent = $('abyss-cmdk-clear-recent');
    if (clearRecent) clearRecent.hidden = !showingRecent || !matchedQs.length;

    abyssCmdkItems = matchedQs.concat(matchedCmds);
    abyssCmdkIdx = Math.min(abyssCmdkIdx, Math.max(0, abyssCmdkItems.length - 1));
    if (!abyssCmdkItems.length) {
      box.innerHTML = '<div class="abyss-cmdk-empty">' + svgIc('i-search') + '没有匹配结果，试试其他关键词，或切换为全部章节与全部状态</div>';
      var emptyInp = $('abyss-cmdk-input');
      if (emptyInp) emptyInp.removeAttribute('aria-activedescendant');
      return;
    }

    var html = '';
    var lastGroup = '';
    abyssCmdkItems.forEach(function (it, idx) {
      if (it.group !== lastGroup) {
        lastGroup = it.group;
        html += '<div class="abyss-cmdk-group" role="presentation">' + escHtml(it.group) + '</div>';
      }
      html +=
        '<button type="button" id="abyss-cmdk-opt-' + idx + '" role="option" aria-selected="' + String(idx === abyssCmdkIdx) + '" class="abyss-cmdk-item' + (idx === abyssCmdkIdx ? ' is-selected' : '') + '" data-cmdk-idx="' + idx + '">' +
          svgIc(it.icon) +
          '<span class="abyss-cmdk-item-main">' + (app?.highlightSnippetText ? app.highlightSnippetText(it.label, tokens) : escHtml(it.label)) + '</span>' +
          '<span class="abyss-cmdk-item-hint">' + escHtml(it.hint) + '</span>' +
        '</button>';
    });
    if (matchCount > matchedQs.length) html += '<button type="button" class="abyss-cmdk-more" id="abyss-cmdk-more">再显示 40 题（还有 ' + (matchCount - matchedQs.length) + ' 题）</button>';
    box.innerHTML = html;
    highlightCmdkActive();
  }

  function openAbyssCmdk() {
    var app = getApp();
    if (window.__ACTIVATION_GATE_ACTIVE) return;
    var actScr = document.getElementById('activation-screen');
    if (actScr && actScr.style.display !== 'none' && actScr.offsetParent !== null) return;
    var noticeScr = document.getElementById('app-notice-screen');
    if (noticeScr && noticeScr.classList.contains('notice-visible')) return;
    var onboardScr = document.getElementById('onboarding-screen');
    if (onboardScr && onboardScr.classList.contains('onboarding-visible')) return;
    if (app && typeof app.isAnyModalOrDrawerOpen === 'function' && app.isAnyModalOrDrawerOpen({ ignoreHome: true })) return;
    if (app && app.examSession) { app.showToast('请先结束模考，再使用全库搜索'); return; }
    if (app && typeof app.clearAutoAdvanceTimers === 'function') app.clearAutoAdvanceTimers();
    abyssCmdkReturnFocus = document.activeElement;
    abyssCmdkFilter = 'all'; abyssCmdkChapter = 'all'; abyssCmdkLimit = 40;
    ensureAbyssCmdk();
    var chapterSelect = $('abyss-cmdk-chapter');
    var bank = app && app.getCurrentBank();
    if (chapterSelect) chapterSelect.innerHTML = '<option value="all">全部章节</option>' + ((bank && bank.chapters) || []).map(function (chapter) { return '<option value="' + escHtml(chapter.id) + '">' + escHtml(chapter.title || chapter.name || '未命名章节') + '</option>'; }).join('');
    var ov = $('abyss-cmdk-overlay');
    var inp = $('abyss-cmdk-input');
    if (!ov) return;
    ov.classList.add('open');
    abyssCmdkIdx = 0;
    if (inp) {
      inp.setAttribute('aria-expanded', 'true');
      inp.value = '';
      renderAbyssCmdk('');
      setTimeout(function () { try { if (ov.classList.contains('open')) inp.focus(); } catch (_) {} }, 30);
    }
  }

  function closeAbyssCmdk(opts) {
    if (abyssCmdkTimer) {
      clearTimeout(abyssCmdkTimer);
      abyssCmdkTimer = null;
    }
    var restoreFocus = !(opts && opts.restoreFocus === false);
    var ov = $('abyss-cmdk-overlay');
    if (ov) ov.classList.remove('open');
    var inp = $('abyss-cmdk-input');
    if (inp) {
      inp.setAttribute('aria-expanded', 'false');
      inp.removeAttribute('aria-activedescendant');
    }
    if (window.OverlayStack && typeof window.OverlayStack.markClosed === 'function') {
      window.OverlayStack.markClosed('abyss-cmdk-overlay', { restoreFocus: false });
    }
    if (restoreFocus && abyssCmdkReturnFocus && abyssCmdkReturnFocus.isConnected && typeof abyssCmdkReturnFocus.focus === 'function') {
      abyssCmdkReturnFocus.focus({ preventScroll: true });
    }
    abyssCmdkReturnFocus = null;
  }

  /* ---------------- 「深海航标」四大主场景大厅 (#abyss-home-view) ---------------- */

  var abyssProfileCache = null;

  function loadAbyssProfile() {
    if (abyssProfileCache) return abyssProfileCache;
    var def = { nickname: '航行者' };
    try {
      var raw = localStorage.getItem(ABYSS_PROFILE_KEY);
      if (!raw) {
        abyssProfileCache = def;
        return def;
      }
      var parsed = JSON.parse(raw);
      abyssProfileCache = {
        nickname: String((parsed && parsed.nickname) || def.nickname).trim().slice(0, 14) || def.nickname
      };
      return abyssProfileCache;
    } catch (_) {
      abyssProfileCache = def;
      return def;
    }
  }

  /** 按当前题库统计单遍扫描核心数字，避免重复全库遍历。 */
  function getAbyssBankSummary(app, bank) {
    var answers = (app && bank && typeof app.getCurrentBankAnswers === 'function') ? (app.getCurrentBankAnswers() || {}) : {};
    var wrongMap = (app && bank && typeof app.getCurrentBankWrongCounts === 'function') ? (app.getCurrentBankWrongCounts() || {}) : {};
    var favMap = (app && bank && typeof app.getCurrentBankFavorites === 'function') ? (app.getCurrentBankFavorites() || {}) : {};
    var notesMap = (app && bank && app.userNotesMap && app.userNotesMap[bank.id]) ? app.userNotesMap[bank.id] : {};
    var totalQ = bank && Array.isArray(bank.questions) ? bank.questions.length : 0;
    var answeredCnt = 0, correctCnt = 0, wrongBucketAll = 0, wrong1 = 0, wrong2 = 0, wrong3p = 0, favCnt = 0, noteCnt = 0;

    if (bank && Array.isArray(bank.questions)) {
      for (var i = 0; i < bank.questions.length; i++) {
        var q = bank.questions[i];
        var qid = q.id;
        var r = answers[qid];
        if (r && r.answered) {
          answeredCnt++;
          if (r.isCorrect) correctCnt++;
        }
        var wc = Number(wrongMap[qid] || 0) || (r && r.answered && !r.isCorrect ? 1 : 0);
        if (wc > 0) {
          wrongBucketAll++;
          if (wc === 1) wrong1++;
          else if (wc === 2) wrong2++;
          else wrong3p++;
        }
        if (favMap[qid] === true) favCnt++;
        var note = notesMap[qid];
        var noteTxt = note && typeof note === 'object' ? String(note.text || '') : String(note || '');
        if (noteTxt.trim()) noteCnt++;
      }
    }
    return {
      totalQ: totalQ,
      answeredCnt: answeredCnt,
      correctCnt: correctCnt,
      accPct: answeredCnt > 0 ? Math.round((correctCnt / answeredCnt) * 100) : 0,
      wrongTotal: wrongBucketAll,
      wrong1: wrong1,
      wrong2: wrong2,
      wrong3p: wrong3p,
      favCnt: favCnt,
      noteCnt: noteCnt
    };
  }

  var abyssHomeEntryPlayed = false;
  var abyssHomeEntryFrame = 0;

  function stopAbyssHomeEntryMotion(view) {
    if (abyssHomeEntryFrame) cancelAnimationFrame(abyssHomeEntryFrame);
    abyssHomeEntryFrame = 0;
    view.querySelector('.abyss-hero')?.classList.remove('is-arriving');
    view.classList.remove('is-entering');
  }

  function runAbyssHomeEntryMotion(view) {
    abyssHomeEntryPlayed = true;
    var host = $('abyss-home-content');
    var hero = host && host.querySelector('.abyss-hero');
    if (!hero) return;
    view.classList.add('is-entering');
    hero.classList.add('is-arriving');
    if (!view.contains(document.activeElement)) {
      view.querySelector('.abyss-tab.is-active')?.focus({ preventScroll: true });
    }
    syncAbyssHomeTickers(true);
    observeAbyssReveals(host);
    abyssHomeEntryFrame = requestAnimationFrame(function () {
      abyssHomeEntryFrame = 0;
      if (!view.classList.contains('is-entering')) return;
      syncAllLiquidTravelPills(false);
      syncAllUniversalSegSliders(false);
      // 保留动画类直至主卡实际落定；切换页签或重绘后不再触碰新页面。
      var rise = hero.isConnected && hero.getAnimations?.().find(function (a) { return a.animationName === 'mm-home-rise'; });
      function finish() {
        if (view.classList.contains('is-entering')) stopAbyssHomeEntryMotion(view);
      }
      if (rise?.finished) rise.finished.then(finish, finish);
      else stopAbyssHomeEntryMotion(view);
    });
  }

