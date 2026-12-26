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
