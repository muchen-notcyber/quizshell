// ==========================================================================
// AI 助教 · 章节高频错题聚类诊脉与复习闭环引擎
// 职责：
//   1. 纯本地 0-Token 章节错题风险扫描与离线预聚类
//   2. 调起 AI 生成结构化高频错题聚类诊脉报告（含幻觉题号白名单过滤与缓存）
//   3. 复习闭环直达：一键生成「诊脉专攻题单」并开刷 + 批量写入错题复盘笔记 + Markdown 归档
// ==========================================================================
(function () {
  'use strict';

  const CACHE_KEY = 'quiz_ai_diagnosis_cache_v1';
  const MAX_CACHE_ENTRIES = 10;
  const MAX_SAMPLE_QUESTIONS = 18;
  const CAUSE_LABELS = {
    concept: '概念混淆',
    unmemorized: '记忆遗忘',
    careless: '审题粗心',
    unassigned: '未标错因'
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function stripHtml(s) {
    if (window.AIPrompts && typeof window.AIPrompts.stripHtml === 'function') {
      return window.AIPrompts.stripHtml(s);
    }
    return String(s || '')
      .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*)?\/?>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function fastHash(str) {
    const s = String(str || '');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  }

  function readStorage(key, fallback) {
    try {
      if (window.__safeStorage && typeof window.__safeStorage.get === 'function') {
        const v = window.__safeStorage.get(key);
        return v == null ? fallback : v;
      }
      if (typeof localStorage !== 'undefined') {
        const v = localStorage.getItem(key);
        return v == null ? fallback : v;
      }
    } catch (_) {}
    return fallback;
  }

  function writeStorage(key, val) {
    try {
      if (window.__safeStorage && typeof window.__safeStorage.set === 'function') {
        window.__safeStorage.set(key, String(val));
        return true;
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(key, String(val));
        return true;
      }
    } catch (_) {}
    return false;
  }

  function getApp(explicitApp) {
    return explicitApp || (typeof window !== 'undefined' ? window.app : null);
  }

  /**
   * 本地 0-Token 扫描当前题库各章节的高频错题、错因分布与失血风险分。
   * @param {Object} app QuizApp 实例
   * @param {Object} [opts] { chapterId?: string }
   */
  function collectChapterWrongDiagnostics(app, opts = {}) {
    const appInst = getApp(app);
    const bank = appInst && typeof appInst.getCurrentBank === 'function' ? appInst.getCurrentBank() : null;
    if (!bank || !Array.isArray(bank.questions) || !bank.questions.length) {
      return {
        hasBank: false,
        bankId: '',
        bankName: '未选择题库',
        scopeChapterId: 'all',
        scopeTitle: '全库高频错题',
        chapters: [],
        targetQuestions: [],
        causeBreakdown: { concept: 0, unmemorized: 0, careless: 0, unassigned: 0 },
        localClusters: [],
        wrongSignature: 'empty',
        totalWrongCount: 0
      };
    }

    const bankId = String(bank.id || '');
    const bankName = (typeof appInst.getBankDisplayName === 'function' ? appInst.getBankDisplayName(bank) : bank.name) || '当前题库';
    const answers = (typeof appInst.getCurrentBankAnswers === 'function' ? appInst.getCurrentBankAnswers() : (appInst.userAnswersMap && appInst.userAnswersMap[bankId])) || {};
    const wrongCounts = (typeof appInst.getCurrentBankWrongCounts === 'function' ? appInst.getCurrentBankWrongCounts() : (appInst.wrongCountsMap && appInst.wrongCountsMap[bankId])) || {};
    const causes = (typeof appInst.getCurrentBankCauses === 'function' ? appInst.getCurrentBankCauses() : (appInst.userCausesMap && appInst.userCausesMap[bankId])) || {};
    const fsrsMap = (appInst.userFsrsMap && appInst.userFsrsMap[bankId]) || {};

    const chapterTitleMap = Object.create(null);
    const sectionTitleMap = Object.create(null);
    (Array.isArray(bank.chapters) ? bank.chapters : []).forEach(ch => {
      if (!ch) return;
      const cid = String(ch.id);
      chapterTitleMap[cid] = ch.title || '未命名章节';
      (Array.isArray(ch.sections) ? ch.sections : []).forEach(sec => {
        if (sec) sectionTitleMap[`${cid}::${sec.id}`] = sec.title || '';
      });
    });

    const chapterAgg = Object.create(null);
    const allWrongItems = [];

    bank.questions.forEach(q => {
      if (!q || q.id == null) return;
      const qId = String(q.id);
      const chId = q.chapterId != null ? String(q.chapterId) : 'unassigned';
      const chTitle = chapterTitleMap[chId] || (chId === 'unassigned' ? '未分章节' : `章节 ${chId}`);
      const secTitle = (q.sectionId != null && sectionTitleMap[`${chId}::${q.sectionId}`]) || '';

      const rec = answers[qId] || null;
      const wcRaw = Number(wrongCounts[qId]) || 0;
      const isCurWrong = Boolean(rec && rec.answered && !rec.isCorrect);
      const effectiveWrong = Math.max(wcRaw, isCurWrong ? 1 : 0);
      const fsrs = fsrsMap[qId] || null;
      const lapses = fsrs ? (Number(fsrs.lapses) || 0) : 0;

      if (!chapterAgg[chId]) {
        chapterAgg[chId] = {
          id: chId,
          title: chTitle,
          total: 0,
          wrongTotal: 0,
          answeredCorrect: 0,
          answeredWrong: 0,
          highFreqCount: 0,
          wrongCountSum: 0,
          fsrsLapses: 0,
          causes: { concept: 0, unmemorized: 0, careless: 0, unassigned: 0 }
        };
      }
      const ch = chapterAgg[chId];
      ch.total++;
      if (rec && rec.answered) ch[rec.isCorrect ? 'answeredCorrect' : 'answeredWrong']++;

      if (effectiveWrong <= 0) return;

      const causeKey = causes[qId] || (rec && rec.cause) || 'unassigned';
      const normCause = CAUSE_LABELS[causeKey] ? causeKey : 'unassigned';
      ch.wrongTotal++;
      if (effectiveWrong >= 2) ch.highFreqCount++;
      ch.wrongCountSum += effectiveWrong;
      ch.fsrsLapses += lapses;
      ch.causes[normCause]++;

      const risk = effectiveWrong * 10 + lapses * 3 + (isCurWrong ? 5 : 0) + (normCause === 'concept' ? 2 : 0);
      allWrongItems.push({
        qId,
        chapterId: chId,
        chapterTitle: chTitle,
        sectionTitle: secTitle,
        stem: q.stem || q.question || '',
        options: Array.isArray(q.options) ? q.options : [],
        correctAnswer: q.answer != null ? String(q.answer) : '',
        lastSelected: rec && rec.selected ? String(rec.selected) : '',
        analysis: q.analysis || '',
        wrongCount: effectiveWrong,
        lapses,
        isCurWrong,
        cause: normCause,
        causeLabel: CAUSE_LABELS[normCause],
        risk
      });
    });

    const chapters = Object.values(chapterAgg)
      .filter(ch => ch.wrongTotal > 0)
      .map(ch => {
        const wrongRate = ch.total > 0 ? ch.wrongTotal / ch.total : 0;
        const riskScore = Math.round(
          (ch.highFreqCount * 4 + ch.wrongCountSum * 2 + wrongRate * 30 + ch.fsrsLapses * 1.5) * 10
        ) / 10;
        let topCause = 'unassigned';
        let topCnt = -1;
        ['concept', 'unmemorized', 'careless', 'unassigned'].forEach(ck => {
          if (ch.causes[ck] > topCnt) {
            topCnt = ch.causes[ck];
            topCause = ck;
          }
        });
        return {
          id: ch.id,
          title: ch.title,
          total: ch.total,
          wrongTotal: ch.wrongTotal,
          answeredCorrect: ch.answeredCorrect,
          answeredWrong: ch.answeredWrong,
          highFreqCount: ch.highFreqCount,
          wrongRate: Math.round(wrongRate * 100),
          riskScore,
          topCause,
          topCauseLabel: CAUSE_LABELS[topCause]
        };
      })
      .sort((a, b) => b.riskScore - a.riskScore || b.wrongTotal - a.wrongTotal);

    const requestedCh = opts && opts.chapterId != null && opts.chapterId !== '' ? String(opts.chapterId) : 'all';
    const scopeChapterId = (requestedCh !== 'all' && chapters.some(c => c.id === requestedCh)) ? requestedCh : 'all';
    const scopeObj = scopeChapterId === 'all' ? null : chapters.find(c => c.id === scopeChapterId);
    const scopeTitle = scopeObj ? scopeObj.title : '全库高频错题';

    const scopedWrong = scopeChapterId === 'all'
      ? allWrongItems
      : allWrongItems.filter(it => it.chapterId === scopeChapterId);

    scopedWrong.sort((a, b) => b.risk - a.risk || b.wrongCount - a.wrongCount);
    const targetQuestions = scopedWrong.slice(0, MAX_SAMPLE_QUESTIONS);

    const causeBreakdown = { concept: 0, unmemorized: 0, careless: 0, unassigned: 0 };
    scopedWrong.forEach(it => {
      causeBreakdown[it.cause] = (causeBreakdown[it.cause] || 0) + 1;
    });

    // 纯本地 0-Token 预分组：先按小节/章节，再按错因兜底，确保离线立即可看可执行
    const localBucketMap = Object.create(null);
    targetQuestions.forEach(it => {
      const groupKey = scopeChapterId === 'all'
        ? `${it.chapterTitle} · ${it.causeLabel}`
        : `${it.sectionTitle || it.chapterTitle} · ${it.causeLabel}`;
      if (!localBucketMap[groupKey]) {
        localBucketMap[groupKey] = {
          name: groupKey.slice(0, 24),
          cause: it.cause,
          items: []
        };
      }
      localBucketMap[groupKey].items.push(it);
    });
    const localClusters = Object.values(localBucketMap)
      .sort((a, b) => b.items.length - a.items.length)
      .slice(0, 5)
      .map(bucket => {
        const highFreq = bucket.items.filter(x => x.wrongCount >= 2).length;
        const priority = highFreq >= 2 || bucket.items.length >= 4 ? 'high' : (bucket.items.length >= 2 ? 'medium' : 'low');
        const tipMap = {
          concept: '对比易混概念关键词与边界条件，先用排除法锁定限定词再作答',
          unmemorized: '利用间隔重复卡强化记忆，考前优先默写关键数值/步骤',
          careless: '作答前圈出否定词、单位与主语，避免惯性跳步误选',
          unassigned: '集中重刷本组错题并标记错因标签，便于后续精准归因'
        };
        return {
          name: bucket.name,
          rootCause: `共聚集 ${bucket.items.length} 道错题（其中高频连错 ${highFreq} 题），主要表现为「${CAUSE_LABELS[bucket.cause] || '共性薄弱'}」`,
          commonTrap: '容易在相似题干条件或近义干扰项上混淆判断依据',
          fixStrategy: tipMap[bucket.cause] || tipMap.unassigned,
          questionIds: bucket.items.map(x => x.qId),
          priority
        };
      });

    const sigRaw = `${bankId}|${scopeChapterId}|` + targetQuestions.map(q => `${q.qId}:${q.wrongCount}:${q.cause}`).join(',');
    const wrongSignature = fastHash(sigRaw);

    return {
      hasBank: true,
      bankId,
      bankName,
      scopeChapterId,
      scopeTitle,
      chapters,
      targetQuestions,
      scopedWrongCount: scopedWrong.length,
      totalWrongCount: allWrongItems.length,
      causeBreakdown,
      localClusters,
      wrongSignature
    };
  }

  /**
   * 对模型返回的 JSON 诊脉报告做严格白名单清洗：
   * 仅保留真实存在于输入样本中的 questionIds，剔除幻觉题号并丢弃空聚类。
   */
  function sanitizeDiagnosisReport(rawJson, validQuestionIds, fallbackClusters = []) {
    const validSet = validQuestionIds instanceof Set
      ? validQuestionIds
      : new Set(Array.isArray(validQuestionIds) ? validQuestionIds.map(String) : []);
    const src = (rawJson && typeof rawJson === 'object' && !Array.isArray(rawJson)) ? rawJson : {};
    const severity = ['high', 'medium', 'low'].includes(String(src.severity || '').toLowerCase())
      ? String(src.severity).toLowerCase()
      : 'medium';

    const rawClusters = Array.isArray(src.clusters) ? src.clusters : [];
    const clusters = [];
    rawClusters.forEach((c, idx) => {
      if (!c || typeof c !== 'object') return;
      const rawIds = Array.isArray(c.questionIds) ? c.questionIds : [];
      const seen = new Set();
      const filteredIds = [];
      rawIds.forEach(id => {
        const sid = String(id == null ? '' : id).trim();
        if (sid && validSet.has(sid) && !seen.has(sid)) {
          seen.add(sid);
          filteredIds.push(sid);
        }
      });
      if (!filteredIds.length) return;
      const prio = ['high', 'medium', 'low'].includes(String(c.priority || '').toLowerCase())
        ? String(c.priority).toLowerCase()
        : 'medium';
      clusters.push({
        name: String(c.name || `薄弱考点聚类 ${idx + 1}`).trim().slice(0, 32),
        rootCause: String(c.rootCause || '同类考点高频失分，建议集中辨析核心机理').trim().slice(0, 220),
        commonTrap: String(c.commonTrap || '注意题干限定词与干扰项边界条件').trim().slice(0, 180),
        fixStrategy: String(c.fixStrategy || '重做本组错题并总结对比卡片').trim().slice(0, 180),
        questionIds: filteredIds,
        priority: prio
      });
    });

    if (!clusters.length && Array.isArray(fallbackClusters) && fallbackClusters.length) {
      fallbackClusters.forEach(fc => {
        const filteredIds = (fc.questionIds || []).map(String).filter(id => validSet.has(id));
        if (filteredIds.length) {
          clusters.push(Object.assign({}, fc, { questionIds: filteredIds }));
        }
      });
    }

    const rawPlan = Array.isArray(src.studyPlan) ? src.studyPlan : [];
    const studyPlan = rawPlan.slice(0, 5).map((step, i) => ({
      step: String((step && step.step) || `阶段 ${i + 1}`).trim().slice(0, 24),
      action: String((step && step.action) || '完成对应聚类错题复盘').trim().slice(0, 160),
      estMinutes: Math.max(1, Math.min(180, Math.round(Number(step && step.estMinutes) || 10)))
    })).filter(s => s.action);

    const blindspotTips = (Array.isArray(src.blindspotTips) ? src.blindspotTips : [])
      .map(t => String(t || '').trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 6);

    return {
      overallSummary: String(src.overallSummary || '已完成高频错题横切聚类，建议优先攻克高危聚类专题。').trim().slice(0, 220),
      severity,
      clusters,
      studyPlan,
      blindspotTips
    };
  }

  function buildCacheKey(diagCtx) {
    const promptVer = (window.AIPrompts && window.AIPrompts.VERSION) || 'v1';
    return `${promptVer}:${diagCtx.bankId}:${diagCtx.scopeChapterId}:${diagCtx.wrongSignature}`;
  }

  function loadAllCachedReports() {
    try {
      const raw = readStorage(CACHE_KEY, '');
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function loadCachedReport(cacheKey) {
    const all = loadAllCachedReports();
    const hit = all[cacheKey];
    return (hit && typeof hit === 'object' && hit.report) ? hit : null;
  }

  function saveCachedReport(cacheKey, report) {
    const all = loadAllCachedReports();
    all[cacheKey] = {
      report,
      createdAt: Date.now()
    };
    const keys = Object.keys(all).sort((a, b) => (Number(all[b].createdAt) || 0) - (Number(all[a].createdAt) || 0));
    const trimmed = {};
    keys.slice(0, MAX_CACHE_ENTRIES).forEach(k => { trimmed[k] = all[k]; });
    writeStorage(CACHE_KEY, JSON.stringify(trimmed));
  }

  let _diagAbortFn = null;
  let _diagSeq = 0;

  function abortDiagnosis() {
    _diagSeq++;
    if (_diagAbortFn) {
      try { _diagAbortFn(); } catch (_) {}
      _diagAbortFn = null;
    }
  }

  /**
   * 发起或读取缓存的 AI 章节错题聚类诊脉报告。
   */
  async function requestDiagnosis(opts = {}) {
    const appInst = getApp(opts.app);
    const diagCtx = opts.diagCtx || collectChapterWrongDiagnostics(appInst, { chapterId: opts.chapterId });
    if (!diagCtx.hasBank || !diagCtx.targetQuestions.length) {
      throw new Error('当前范围暂无可诊脉的错题记录');
    }

    const cacheKey = buildCacheKey(diagCtx);
    if (!opts.force) {
      const cached = loadCachedReport(cacheKey);
      if (cached && cached.report) {
        return { report: cached.report, fromCache: true, createdAt: cached.createdAt, diagCtx, cacheKey };
      }
    }

    const ai = window.AIAssistant;
    if (!ai || typeof ai.configured !== 'function' || !ai.configured()) {
      throw new Error('请先在 AI 助教设置中启用并配置 API 或体验网关');
    }
    if (typeof ai.usageToday === 'function' && ai.cfg && ai.usageToday() >= ai.cfg.dailyLimit) {
      throw new Error(`已达今日 AI 调用上限（${ai.usageToday()}/${ai.cfg.dailyLimit}）`);
    }
    if (!window.AIPrompts || typeof window.AIPrompts.buildDiagnosisPrompt !== 'function') {
      throw new Error('AI 诊脉提示词模块尚未加载');
    }
    if (!window.AIClient || typeof window.AIClient.chat !== 'function') {
      throw new Error('AI 客户端模块尚未加载');
    }

    abortDiagnosis();
    const mySeq = ++_diagSeq;
    const promptPair = window.AIPrompts.buildDiagnosisPrompt(diagCtx);
    const effCfg = typeof ai.getEffectiveCfg === 'function' ? ai.getEffectiveCfg() : ai.cfg;

    const raw = await window.AIClient.chat(effCfg, [
      { role: 'system', content: promptPair.system },
      { role: 'user', content: promptPair.user }
    ], {
      maxTokens: 2200,
      temperature: 0.25,
      abortedMessage: '诊脉已取消',
      onAbort: fn => {
        if (mySeq !== _diagSeq) { try { fn(); } catch (_) {} return; }
        _diagAbortFn = fn;
      },
      onDelta: typeof opts.onDelta === 'function'
        ? (delta, full, reasoning) => {
          if (mySeq === _diagSeq) opts.onDelta(delta, full, reasoning);
        }
        : undefined
    });
    if (mySeq === _diagSeq) _diagAbortFn = null;
    if (mySeq !== _diagSeq) throw new Error('诊脉已取消');

    const json = window.AIClient.extractJson(raw);
    const validIds = new Set(diagCtx.targetQuestions.map(q => String(q.qId)));
    const report = sanitizeDiagnosisReport(json, validIds, diagCtx.localClusters);
    if (!report.clusters.length) {
      throw new Error('未能提取有效错题聚类，请重试');
    }
    if (typeof ai.incrUsage === 'function') ai.incrUsage();
    saveCachedReport(cacheKey, report);
    return { report, fromCache: false, createdAt: Date.now(), diagCtx, cacheKey };
  }

  /**
   * 闭环动作 ①：根据诊脉聚类一键创建/更新专项题单并立即进入专攻刷题模式。
   */
  function launchClusterPractice(cluster, diagCtx, explicitApp) {
    const appInst = getApp(explicitApp);
    if (!appInst || !cluster || !Array.isArray(cluster.questionIds) || !cluster.questionIds.length) {
      return { ok: false, error: '无效聚类题目' };
    }
    const bank = typeof appInst.getCurrentBank === 'function' ? appInst.getCurrentBank() : null;
    if (!bank || !Array.isArray(bank.questions)) {
      return { ok: false, error: '未加载当前题库' };
    }
    const validBankIds = new Set(bank.questions.map(q => String(q.id)));
    const qIds = Array.from(new Set(cluster.questionIds.map(String))).filter(id => validBankIds.has(id));
    if (!qIds.length) {
      return { ok: false, error: '聚类题目未匹配到当前题库' };
    }

    const bankId = String(bank.id);
    if (!appInst.userPlaylistsMap) appInst.userPlaylistsMap = {};
    const list = Array.isArray(appInst.userPlaylistsMap[bankId]) ? appInst.userPlaylistsMap[bankId] : [];
    const plId = 'diag_' + fastHash(`${bankId}:${cluster.name}`);
    const plName = `🩺 诊脉·${String(cluster.name || '高频错题').slice(0, 18)}`;
    const existing = list.find(p => p && p.id === plId);
    if (existing) {
      existing.name = plName;
      existing.questionIds = qIds;
      existing.updatedAt = Date.now();
    } else {
      list.unshift({
        id: plId,
        name: plName,
        questionIds: qIds,
        createdAt: Date.now()
      });
    }
    appInst.userPlaylistsMap[bankId] = list;
    if (typeof appInst.saveBankPlaylists === 'function') {
      appInst.saveBankPlaylists(bankId);
    }
    if (typeof appInst.markSyncDirty === 'function') {
      appInst.markSyncDirty(bankId, 'diagnosisPlaylist');
    }

    closeModal();
    if (window.AbyssUI && typeof window.AbyssUI.closeHome === 'function') {
      try { window.AbyssUI.closeHome(); } catch (_) {}
    }

    if (appInst.examSession) {
      if (typeof appInst.showToast === 'function') appInst.showToast('已生成诊脉专攻题单，结束模考后即可专攻');
      return { ok: true, playlistId: plId, count: qIds.length, deferred: true };
    }

    appInst.currentChapterId = 'all';
    appInst.currentSectionId = null;
    appInst.currentPlaylistId = plId;
    if (typeof appInst.setFilter === 'function') {
      appInst.setFilter('playlist', { fresh: true });
    } else {
      appInst.filterMode = 'playlist';
      if (typeof appInst.applyScopeAndRender === 'function') appInst.applyScopeAndRender(false, { freshScope: true });
    }
    if (typeof appInst.showToast === 'function') {
      appInst.showToast(`🎯 已载入「${plName}」（${qIds.length} 题），开始集中攻坚！`);
    }
    return { ok: true, playlistId: plId, count: qIds.length };
  }

  /**
   * 闭环动作 ②：将诊脉根因、避坑与纠偏处方幂等追加写入该聚类每道错题的个人笔记中。
   */
  function saveClusterNotesToQuestions(cluster, explicitApp) {
    const appInst = getApp(explicitApp);
    if (!appInst || !cluster || !Array.isArray(cluster.questionIds) || !cluster.questionIds.length) {
      return { ok: false, updatedCount: 0 };
    }
    const bank = typeof appInst.getCurrentBank === 'function' ? appInst.getCurrentBank() : null;
    if (!bank) return { ok: false, updatedCount: 0 };
    const bankId = String(bank.id);
    let notesMap = typeof appInst.getCurrentBankNotes === 'function' ? appInst.getCurrentBankNotes(bankId) : null;
    if (!notesMap) {
      if (!appInst.userNotesMap) appInst.userNotesMap = {};
      if (!appInst.userNotesMap[bankId]) appInst.userNotesMap[bankId] = {};
      notesMap = appInst.userNotesMap[bankId];
    }

    const tag = `【AI 诊脉·${String(cluster.name || '高频错题').trim()}】`;
    const block = [
      tag,
      `根因：${cluster.rootCause || ''}`,
      `避坑：${cluster.commonTrap || ''}`,
      `纠偏：${cluster.fixStrategy || ''}`
    ].join('\n');

    let updatedCount = 0;
    let savedViaInline = false;
    cluster.questionIds.forEach(rawId => {
      const qId = String(rawId || '').trim();
      if (!qId) return;
      const cur = notesMap[qId];
      const prev = typeof cur === 'string'
        ? cur.trim()
        : (cur && typeof cur.text === 'string' ? cur.text.trim() : '');
      if (prev.includes(tag)) return;
      const nextText = (prev ? `${prev}\n\n${block}` : block).slice(0, 20000);
      if (typeof appInst.saveNoteFromInline === 'function') {
        if (appInst.saveNoteFromInline(qId, nextText, { silent: true, rerender: false, bankId })) {
          updatedCount++;
          savedViaInline = true;
        }
      } else {
        const updatedAt = typeof appInst.recordSyncMutation === 'function'
          ? appInst.recordSyncMutation('notes', qId, false, bankId)
          : Date.now();
        const nextObj = { text: nextText, updatedAt };
        if (cur && typeof cur === 'object' && Array.isArray(cur.versions)) {
          nextObj.versions = cur.versions;
          nextObj.resolvedAt = updatedAt;
        }
        notesMap[qId] = nextObj;
        updatedCount++;
      }
    });

    if (updatedCount > 0) {
      if (!savedViaInline) {
        if (typeof appInst.flushSaveBankNotes === 'function') appInst.flushSaveBankNotes(bankId);
        else if (typeof appInst.saveBankNotes === 'function') appInst.saveBankNotes(bankId);
      }
      if (typeof appInst.renderCurrentQuestion === 'function') {
        try { appInst.renderCurrentQuestion(); } catch (_) {}
      }
    }
    if (typeof appInst.showToast === 'function') {
      appInst.showToast(
        updatedCount > 0
          ? `📝 已将诊脉处方写入 ${updatedCount} 道错题笔记`
          : '这些错题笔记已包含本次诊脉处方'
      );
    }
    return { ok: true, updatedCount };
  }

  /** 将结构化诊脉报告格式化为可直接复制分享的中文 Markdown 复盘笔记。 */
  function formatReportMarkdown(report, diagCtx) {
    if (!report) return '';
    const sevMap = { high: '高危失分', medium: '重点巩固', low: '局部薄弱' };
    const lines = [
      `# 🩺 ${diagCtx ? diagCtx.bankName : '题库'} · ${diagCtx ? diagCtx.scopeTitle : '错题'} 诊脉报告`,
      `- **风险等级**：${sevMap[report.severity] || '重点巩固'}`,
      `- **总体诊断**：${report.overallSummary || ''}`,
      ''
    ];
    if (Array.isArray(report.clusters) && report.clusters.length) {
      lines.push('## 高频错题病灶聚类');
      report.clusters.forEach((c, idx) => {
        lines.push(`### ${idx + 1}. ${c.name}（${(c.questionIds || []).length} 题）`);
        lines.push(`- **深层根因**：${c.rootCause}`);
        lines.push(`- **常见陷阱**：${c.commonTrap}`);
        lines.push(`- **纠偏处方**：${c.fixStrategy}`);
        lines.push('');
      });
    }
    if (Array.isArray(report.studyPlan) && report.studyPlan.length) {
      lines.push('## 分步复习闭环行动');
      report.studyPlan.forEach((s, idx) => {
        lines.push(`${idx + 1}. **${s.step}**（约 ${s.estMinutes} 分钟）：${s.action}`);
      });
      lines.push('');
    }
    if (Array.isArray(report.blindspotTips) && report.blindspotTips.length) {
      lines.push('## 跨题易混盲区提醒');
      report.blindspotTips.forEach(t => lines.push(`- ${t}`));
    }
    return lines.join('\n');
  }

  // -------------------- UI 弹窗状态与交互渲染 --------------------

  let _modalState = {
    chapterId: 'all',
    diagCtx: null,
    report: null,
    fromCache: false,
    loading: false,
    streamInfo: '',
    error: ''
  };
  let _bound = false;

  function renderClusterCards(clusters, diagCtx, isOfflinePreview) {
    if (!Array.isArray(clusters) || !clusters.length) {
      return '<div class="ai-diag-empty">当前范围暂无高频错题，继续保持！</div>';
    }
    const prioLabel = { high: '高危', medium: '中危', low: '低危' };
    return clusters.map((c, idx) => `
      <div class="ai-diag-cluster-card is-${esc(c.priority || 'medium')}" data-diag-cluster="${idx}">
        <div class="ai-diag-cluster-head">
          <div class="ai-diag-cluster-title-wrap">
            <span class="ai-diag-prio-tag is-${esc(c.priority || 'medium')}">${prioLabel[c.priority] || '重点'}</span>
            <strong>${esc(c.name)}</strong>
          </div>
          <span class="ai-diag-qcount">${(c.questionIds || []).length} 道错题${isOfflinePreview ? ' · 本地预分组' : ''}</span>
        </div>
        <div class="ai-diag-cluster-body">
          <p><b>根因：</b>${esc(c.rootCause)}</p>
          <p><b>避坑：</b>${esc(c.commonTrap)}</p>
          <p><b>处方：</b>${esc(c.fixStrategy)}</p>
        </div>
        <div class="ai-diag-cluster-actions">
          <button type="button" class="ai-diag-act-btn is-primary" data-diag-practice="${idx}">🎯 专攻本类错题 (${(c.questionIds || []).length})</button>
          <button type="button" class="ai-diag-act-btn" data-diag-note="${idx}">📝 写入错题笔记</button>
        </div>
      </div>
    `).join('');
  }

  function renderModalBody() {
    const body = document.getElementById('ai-diag-body');
    const chSel = document.getElementById('ai-diag-chapter-select');
    if (!body) return;

    const diagCtx = collectChapterWrongDiagnostics(null, { chapterId: _modalState.chapterId });
    _modalState.diagCtx = diagCtx;

    if (chSel) {
      const optsHtml = ['<option value="all">全部章节错题</option>'].concat(
        diagCtx.chapters.map(ch =>
          `<option value="${esc(ch.id)}"${diagCtx.scopeChapterId === ch.id ? ' selected' : ''}>${esc(ch.title)}（${ch.wrongTotal} 错 / 高频 ${ch.highFreqCount}）</option>`
        )
      ).join('');
      chSel.innerHTML = optsHtml;
      chSel.value = diagCtx.scopeChapterId;
    }

    if (!diagCtx.hasBank) {
      body.innerHTML = '<div class="ai-diag-empty">请先导入并切换一个题库，再进行错题诊脉分析。</div>';
      return;
    }

    if (!diagCtx.totalWrongCount) {
      body.innerHTML = '<div class="ai-diag-empty">当前题库还没有错题记录，刷题答错后系统会自动归集高频错题供 AI 诊脉。</div>';
      return;
    }

    const cacheKey = buildCacheKey(diagCtx);
    const cached = !_modalState.loading && !_modalState.report ? loadCachedReport(cacheKey) : null;
    if (cached && cached.report && !_modalState.report) {
      _modalState.report = cached.report;
      _modalState.fromCache = true;
    }

    const aiReady = Boolean(window.AIAssistant && typeof window.AIAssistant.configured === 'function' && window.AIAssistant.configured());
    const topCh = diagCtx.chapters.slice(0, 4);
    const maxRisk = topCh.length ? Math.max(1, topCh[0].riskScore) : 1;
    const heatHtml = topCh.length ? `
      <section class="ai-diag-section">
        <div class="ai-diag-sec-title"><h4>章节失血风险排行</h4><span>点击可切换范围</span></div>
        <div class="ai-diag-heatmap">
          ${topCh.map(ch => `
            <button type="button" class="ai-diag-heat-row${diagCtx.scopeChapterId === ch.id ? ' is-selected' : ''}" data-diag-pick-ch="${esc(ch.id)}">
              <div class="ai-diag-heat-meta">
                <strong>${esc(ch.title)}</strong>
                ${window.app?.renderKnowledgeDots?.(ch.total, ch.answeredCorrect, ch.answeredWrong) || ''}
                <span>${ch.wrongTotal} 错 · 连错 ${ch.highFreqCount} · 主因：${esc(ch.topCauseLabel)}</span>
              </div>
              <div class="ai-diag-heat-bar"><i style="width:${Math.max(8, Math.round((ch.riskScore / maxRisk) * 100))}%"></i></div>
              <em class="ai-diag-heat-score">${ch.wrongRate}%</em>
            </button>
          `).join('')}
        </div>
      </section>
    ` : '';

    const cb = diagCtx.causeBreakdown;
    const causeHtml = `
      <div class="ai-diag-cause-strip">
        <span>样本 <b>${diagCtx.targetQuestions.length}</b> / ${diagCtx.scopedWrongCount} 题</span>
        <span>概念混淆 <b>${cb.concept}</b></span>
        <span>记忆遗忘 <b>${cb.unmemorized}</b></span>
        <span>审题粗心 <b>${cb.careless}</b></span>
      </div>
    `;

    let reportHtml = '';
    if (_modalState.loading) {
      reportHtml = `
        <div class="ai-diag-loading-card">
          <div class="ai-diag-loading-title">🩺 AI 助教正在横向比对 ${diagCtx.targetQuestions.length} 道高频错题并归纳病灶…</div>
          <div class="ai-thinking-pill">
            <svg class="ai-star-spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
            <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
          </svg>
            <span class="ai-shimmer-label" id="ai-diag-stream-sub" role="status">${esc(_modalState.streamInfo || '正在构建考点知识图谱与错因聚类…')}</span>
          </div>
          <div class="abyss-skel-group" aria-hidden="true">
            <span class="abyss-skel-line is-title is-refined"></span>
            <span class="abyss-skel-line is-refined"></span>
            <span class="abyss-skel-line is-short is-refined"></span>
          </div>
          <button type="button" class="ai-diag-act-btn" id="ai-diag-abort-btn">取消生成</button>
        </div>
      `;
    } else if (_modalState.error) {
      reportHtml = `
        <div class="ai-diag-error-card">
          <strong>诊脉未完成：${esc(_modalState.error)}</strong>
          ${!aiReady ? '<button type="button" class="ai-diag-act-btn is-primary" id="ai-diag-open-settings">前往配置 AI 助教</button>' : '<button type="button" class="ai-diag-act-btn is-primary" id="ai-diag-retry-btn">重新生成诊脉报告</button>'}
        </div>
      `;
    }

    const activeReport = _modalState.report;
    const clustersToShow = activeReport ? activeReport.clusters : diagCtx.localClusters;
    const isOfflinePreview = !activeReport;

    const summaryHtml = activeReport ? `
      <section class="ai-diag-summary-card is-${esc(activeReport.severity)}">
        <div class="ai-diag-summary-head">
          <span class="ai-diag-sev-pill is-${esc(activeReport.severity)}">${activeReport.severity === 'high' ? '重点抢救' : (activeReport.severity === 'low' ? '局部巩固' : '专项提分')}</span>
          <span class="ai-diag-cache-note">${_modalState.fromCache ? '命中本地诊脉缓存（0 Token）' : '本次 AI 实时诊脉'}</span>
        </div>
        <p>${esc(activeReport.overallSummary)}</p>
      </section>
    ` : `
      <section class="ai-diag-summary-card is-preview">
        <div class="ai-diag-summary-head">
          <span class="ai-diag-sev-pill is-preview">本地 0-Token 预分组</span>
          <span>${aiReady ? '点击下方按钮生成 AI 深度病因聚类与复习处方' : '离线也可直接按小节与错因专攻错题'}</span>
        </div>
        <p>已自动识别当前范围高风险错题 ${diagCtx.targetQuestions.length} 道，可先本地专攻或调用 AI 深度归纳跨题病灶。</p>
      </section>
    `;

    const planHtml = (activeReport && activeReport.studyPlan && activeReport.studyPlan.length) ? `
      <section class="ai-diag-section">
        <div class="ai-diag-sec-title"><h4>分步复习闭环行动</h4><span>建议依次执行</span></div>
        <div class="ai-diag-plan-list">
          ${activeReport.studyPlan.map((s, idx) => `
            <div class="ai-diag-plan-step">
              <span class="ai-diag-step-num">${idx + 1}</span>
              <div><strong>${esc(s.step)} · 约 ${s.estMinutes} 分钟</strong><p>${esc(s.action)}</p></div>
            </div>
          `).join('')}
        </div>
      </section>
    ` : '';

    const tipsHtml = (activeReport && activeReport.blindspotTips && activeReport.blindspotTips.length) ? `
      <section class="ai-diag-section">
        <div class="ai-diag-sec-title"><h4>跨题易混盲区锚点</h4></div>
        <ul class="ai-diag-tips-list">${activeReport.blindspotTips.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
      </section>
    ` : '';

    body.innerHTML =
      heatHtml +
      causeHtml +
      `<div class="ai-diag-toolbar">
        <button type="button" class="primary-btn" id="ai-diag-run-btn"${_modalState.loading ? ' disabled' : ''}>${activeReport ? '🔄 重新 AI 深度诊脉' : '🩺 生成 AI 深度聚类诊脉报告'}</button>
        ${activeReport ? '<button type="button" class="modal-cancel-btn" id="ai-diag-copy-md-btn">复制 Markdown</button>' : ''}
        ${!aiReady ? '<button type="button" class="modal-cancel-btn" id="ai-diag-cfg-btn">配置 AI 接口</button>' : ''}
      </div>` +
      reportHtml +
      summaryHtml +
      `<section class="ai-diag-section">
        <div class="ai-diag-sec-title"><h4>${activeReport ? 'AI 病灶聚类处方' : '本地预分组专题'}</h4><span>一键生成题单或写入笔记</span></div>
        <div class="ai-diag-clusters">${renderClusterCards(clustersToShow, diagCtx, isOfflinePreview)}</div>
      </section>` +
      planHtml +
      tipsHtml;

    body.querySelectorAll('[data-diag-pick-ch]').forEach(btn => {
      btn.addEventListener('click', () => {
        _uiSeq++;
        abortDiagnosis();
        _modalState.loading = false;
        _modalState.chapterId = btn.getAttribute('data-diag-pick-ch') || 'all';
        _modalState.report = null;
        _modalState.error = '';
        renderModalBody();
      });
    });

    const runBtn = document.getElementById('ai-diag-run-btn');
    if (runBtn) runBtn.addEventListener('click', () => triggerAiDiagnosis(Boolean(activeReport)));
    const retryBtn = document.getElementById('ai-diag-retry-btn');
    if (retryBtn) retryBtn.addEventListener('click', () => triggerAiDiagnosis(true));
    const abortBtn = document.getElementById('ai-diag-abort-btn');
    if (abortBtn) {
      abortBtn.addEventListener('click', () => {
        _uiSeq++;
        abortDiagnosis();
        _modalState.loading = false;
        _modalState.error = '已取消本次诊脉生成';
        renderModalBody();
      });
    }
    const copyBtn = document.getElementById('ai-diag-copy-md-btn');
    if (copyBtn && activeReport) {
      copyBtn.addEventListener('click', () => {
        const md = formatReportMarkdown(activeReport, diagCtx);
        if (appInstCopy(md, '诊脉报告 Markdown 已复制')) return;
      });
    }
    const openSet = document.getElementById('ai-diag-open-settings') || document.getElementById('ai-diag-cfg-btn');
    if (openSet) {
      openSet.addEventListener('click', () => {
        closeModal();
        if (window.AIAssistant && typeof window.AIAssistant.openSettings === 'function') {
          window.AIAssistant.openSettings({ fromEntry: true });
        }
      });
    }

    body.querySelectorAll('[data-diag-practice]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-diag-practice'));
        const cluster = clustersToShow[idx];
        if (cluster) launchClusterPractice(cluster, diagCtx);
      });
    });
    body.querySelectorAll('[data-diag-note]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-diag-note'));
        const cluster = clustersToShow[idx];
        if (cluster) saveClusterNotesToQuestions(cluster);
      });
    });
  }

  function appInstCopy(text, okMsg) {
    const appInst = getApp();
    if (appInst && typeof appInst.copyTextToClipboard === 'function') {
      appInst.copyTextToClipboard(text, okMsg);
      return true;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
      return true;
    }
    return false;
  }

  let _uiSeq = 0;

  async function triggerAiDiagnosis(force) {
    if (_modalState.loading) return;
    const mySeq = ++_uiSeq;
    _modalState.loading = true;
    _modalState.error = '';
    _modalState.streamInfo = '正在连接 AI 助教并归纳高频错题病灶…';
    renderModalBody();
    try {
      const res = await requestDiagnosis({
        chapterId: _modalState.chapterId,
        force: Boolean(force),
        onDelta: (_d, full, reasoning) => {
          if (mySeq !== _uiSeq) return;
          const sub = document.getElementById('ai-diag-stream-sub');
          if (!sub) return;
          const len = (full && full.length) || 0;
          const rLen = (reasoning && reasoning.length) || 0;
          sub.textContent = len > 0
            ? `已接收结构化报告片段 ${len} 字符…`
            : (rLen > 0 ? `正在深度聚类分析思考中（${rLen} 字）…` : '正在分析错因…');
        }
      });
      if (mySeq !== _uiSeq) return;
      _modalState.report = res.report;
      _modalState.fromCache = Boolean(res.fromCache);
      _modalState.error = '';
    } catch (err) {
      if (mySeq !== _uiSeq) return;
      _modalState.error = err && err.message ? err.message : '诊脉请求失败';
    } finally {
      if (mySeq !== _uiSeq) return;
      _modalState.loading = false;
      renderModalBody();
    }
  }

  function bindModalEvents() {
    if (_bound) return;
    _bound = true;
    const closeBtn = document.getElementById('ai-diag-close-btn');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    const chSel = document.getElementById('ai-diag-chapter-select');
    if (chSel) {
      chSel.addEventListener('change', () => {
        _uiSeq++;
        abortDiagnosis();
        _modalState.loading = false;
        _modalState.chapterId = chSel.value || 'all';
        _modalState.report = null;
        _modalState.error = '';
        renderModalBody();
      });
    }
    const modal = document.getElementById('ai-diagnosis-modal');
    if (modal) {
      modal.addEventListener('click', e => {
        if (e.target === modal) closeModal();
      });
    }
  }

  function openModal(opts = {}) {
    bindModalEvents();
    const modal = document.getElementById('ai-diagnosis-modal');
    if (!modal) return false;
    _uiSeq++;
    abortDiagnosis();
    _modalState.chapterId = (opts && opts.chapterId != null && opts.chapterId !== '') ? String(opts.chapterId) : 'all';
    _modalState.report = null;
    _modalState.error = '';
    _modalState.loading = false;
    renderModalBody();
    modal.classList.add('open');
    return true;
  }

  function closeModal() {
    _uiSeq++;
    abortDiagnosis();
    _modalState.loading = false;
    const modal = document.getElementById('ai-diagnosis-modal');
    if (modal) modal.classList.remove('open');
  }

  window.AIDiagnosis = {
    collectChapterWrongDiagnostics,
    sanitizeDiagnosisReport,
    loadCachedReport,
    saveCachedReport,
    requestDiagnosis,
    abortDiagnosis,
    launchClusterPractice,
    saveClusterNotesToQuestions,
    formatReportMarkdown,
    openModal,
    closeModal
  };
})();
