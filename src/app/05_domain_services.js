// [分片→app.js] 无 DOM 纯领域服务（学习计划计算与备份记录无损合并）；零 DOM 与实例状态依赖，可独立单测｜只改分片；改完 npm run build:app
// ==========================================================================
// 刷题壳 · 无 DOM 纯领域服务层 (QuizDomainServices)
// --------------------------------------------------------------------------
// 遵循 docs/ARCHITECTURE_AND_CSS_REFACTOR_ROADMAP.md Phase 1：
// 所有方法均为纯函数（不读取 document / window / QuizApp 实例状态），
// 既供 QuizApp 薄壳方法委托调用，也可被单元测试在零 DOM 环境中独立载入。
// ==========================================================================
const QuizDomainServices = (() => {
  'use strict';

  const VALID_PLAN_REASONS = Object.freeze(['revision', 'carry', 'due', 'wrong', 'fuzzy', 'fresh', 'other']);
  const VALID_PLAN_MINUTES = Object.freeze([5, 15, 30]);
  const VALID_PLAN_STAGES = Object.freeze(['weak', 'short', 'cover']);

  const studyPlan = Object.freeze({
    /**
     * 校验 YYYY-MM-DD 格式是否为合法公历日期。
     *
     * 参数:
     *   value: 待校验的日期字符串
     * 返回:
     *   合法返回 true，否则返回 false
     */
    validPlanDate(value) {
      if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) || value.startsWith('0000')) return false;
      const d = new Date(value + 'T12:00:00Z');
      return Number.isFinite(+d) && d.toISOString().startsWith(value);
    },

    /**
     * 统计无辅助练习模式下最近 40 次有效作答的耗时中位数。
     *
     * 参数:
     *   historyObj: 题库学习历史对象（题目 ID -> 作答记录数组）
     * 返回:
     *   包含有效样本数 count 与中位数毫秒数 ms（不足 3 条时为 0）的对象
     */
    computeStudySpeed(historyObj) {
      const values = Object.values(historyObj || {}).flat()
        .filter((a) => a && a.mode === 'practice' && a.assistance === 'none' && a.durationMs >= 1000 && a.durationMs <= 300000)
        .sort((a, b) => b.answeredAt - a.answeredAt)
        .slice(0, 40)
        .map((a) => a.durationMs)
        .sort((a, b) => a - b);
      const n = values.length;
      return { count: n, ms: n < 3 ? 0 : (values[Math.floor(n / 2)] + values[Math.floor((n - 1) / 2)]) / 2 };
    },

    /**
     * 根据偏好设置与考期倒计时解析当前复习阶段。
     *
     * 参数:
     *   today: 今日日期字符串（YYYY-MM-DD）
     *   prefs: 题库学习偏好对象
     *   fallbackExamDate: 全局考期配置中的备选考试日期
     * 返回:
     *   'short' | 'weak' | 'cover' 或手动指定的阶段名
     */
    resolvePlanStage(today, prefs = {}, fallbackExamDate = '') {
      if (prefs.stage && prefs.stage !== 'auto') return prefs.stage;
      const days = (Date.parse(prefs.date || fallbackExamDate) - Date.parse(today)) / 86400000;
      return days >= 0 && days <= 1 ? 'short' : days > 1 && days <= 7 ? 'weak' : 'cover';
    },

    /**
     * 清洗并归一化每日学习计划元数据（原因标签、时长档位、复习阶段）。
     *
     * 参数:
     *   raw: 原始计划元数据对象
     *   ids: 计划题目 ID 列表
     * 返回:
     *   清洗后的 { reasons, minutes, stage }
     */
    cleanPlanMeta(raw, ids) {
      const reasons = Object.create(null);
      const src = raw || {};
      for (const id of ids || []) {
        const values = src.reasons?.[id];
        if (Array.isArray(values)) {
          reasons[id] = [...new Set(values.filter((v) => VALID_PLAN_REASONS.includes(v)))];
        }
      }
      return {
        reasons,
        minutes: VALID_PLAN_MINUTES.includes(src.minutes) ? src.minutes : 0,
        stage: VALID_PLAN_STAGES.includes(src.stage) ? src.stage : 'cover'
      };
    },

    /**
     * 使用最大余数法将总量按权重拆分为整数配额数组。
     *
     * 参数:
     *   total: 需要拆分的总配额（非负整数）
     *   weights: 权重数值数组
     * 返回:
     *   与 weights 等长的整数配额数组（权重和为 0 时全为 0）
     */
    splitQuota(total, weights) {
      const sum = weights.reduce((s, n) => s + n, 0);
      if (!sum) return weights.map(() => 0);
      const exact = weights.map((n) => total * n / sum);
      const result = exact.map(Math.floor);
      const order = exact.map((n, i) => ({ i, f: n - result[i] })).sort((a, b) => b.f - a.f || a.i - b.i);
      for (const row of order.slice(0, total - result.reduce((s, n) => s + n, 0))) result[row.i]++;
      return result;
    }
  });

  const backupMerge = Object.freeze({
    /**
     * 计算备份载荷中的题库 ID 与当前本地题库列表之间的映射关系。
     * 匹配优先级：ID 直配 → stableBankId 精确匹配（禁止同名跨来源）→ 归一化全名唯一匹配
     * → 去除末尾 4~8 位日期/版本号后唯一匹配 → shortName 唯一匹配。
     *
     * 参数:
     *   payload: 备份载荷对象（含 banks 字典）
     *   banks: 当前本地题库列表
     * 返回:
     *   { remap, direct, byName, total }
     */
    buildBackupBankRemap(payload, banks) {
      const remap = {};
      const bankMap = (payload && payload.banks) || {};
      const bankList = Array.isArray(banks) ? banks : [];
      const ids = Object.keys(bankMap);
      const known = new Set(bankList.map((b) => String(b.id)));
      const normName = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
      // 去除末尾 4~8 位日期/版本数字（如 1031 / 20261031）做唯一兜底匹配
      const stripVer = (s) => normName(s).replace(/\d{4,8}$/, '');
      const byName = Object.create(null);
      const byStripped = {};
      const byStrippedCount = {};
      const byShort = {};
      const byShortCount = {};
      bankList.forEach((b) => {
        const bid = String(b.id);
        const k = normName(b.name);
        if (b.stableBankId) return;
        if (k) byName[k] = Object.hasOwn(byName, k) ? null : bid;
        const sk = stripVer(b.name);
        if (sk) {
          byStrippedCount[sk] = (byStrippedCount[sk] || 0) + 1;
          byStripped[sk] = bid;
        }
        const sh = normName(b.shortName);
        if (sh) {
          byShortCount[sh] = (byShortCount[sh] || 0) + 1;
          byShort[sh] = bid;
        }
      });
      let direct = 0;
      let byNameCount = 0;
      ids.forEach((id) => {
        if (known.has(String(id))) {
          direct++;
          return;
        }
        const rec = bankMap[id] || {};
        if (rec.stableBankId) {
          const matches = bankList.filter((b) => b.stableBankId === rec.stableBankId);
          if (matches.length === 1 && !ids.includes(String(matches[0].id))) {
            remap[id] = String(matches[0].id);
            byNameCount++;
          }
          return;
        }
        const name = normName(rec.name);
        if (name && byName[name]) {
          remap[id] = byName[name];
          byNameCount++;
          return;
        }
        const sName = stripVer(rec.name);
        if (sName && byStrippedCount[sName] === 1 && byStripped[sName]) {
          remap[id] = byStripped[sName];
          byNameCount++;
          return;
        }
        const shName = normName(rec.shortName);
        if (shName && byShortCount[shName] === 1 && byShort[shName]) {
          remap[id] = byShort[shName];
          byNameCount++;
        }
      });
      return { remap, direct, byName: byNameCount, total: ids.length };
    },

    /**
     * 无损融合单题的本地与远端答题记录：
     * 剥离已废弃的 confidence 字段，防止空选项/标记记录覆盖真实选项，
     * 保留最大 wrongCount，并在时间戳相同时按 attemptId 确定性裁决。
     *
     * 参数:
     *   localRec: 本地单题作答记录
     *   remoteRec: 远端单题作答记录
     * 返回:
     *   合并后的新记录对象
     */
    mergeSingleAnswerRecord(localRec, remoteRec) {
      const scrub = (rec) => {
        if (!rec) return rec;
        const clean = { ...rec };
        delete clean.confidence;
        delete clean.confidenceTime;
        return clean;
      };
      const lRec = scrub(localRec);
      const rRec = scrub(remoteRec);
      if (!lRec) return Object.assign({}, rRec);
      if (!rRec) return Object.assign({}, lRec);
      const hasRealSelected = (rec) => Boolean(
        rec && typeof rec.selected === 'string' && rec.selected.trim() && !/^rp_/i.test(rec.selected.trim())
      );
      const lHasSel = hasRealSelected(lRec);
      const rHasSel = hasRealSelected(rRec);
      const maxWrong = Math.max(lRec.wrongCount || 0, rRec.wrongCount || 0);
      if (lHasSel && !rHasSel) {
        return Object.assign({}, lRec, { wrongCount: maxWrong });
      }
      if (rHasSel && !lHasSel) {
        return Object.assign({}, rRec, { wrongCount: maxWrong });
      }

      const ltAns = Number(lRec.updatedAt || 0);
      const rtAns = Number(rRec.updatedAt || 0);
      const ltEff = ltAns;
      const rtEff = rtAns;
      const preferRemote = (ltAns || rtAns)
        ? (rtAns > ltAns || (rtAns === ltAns && ((!lRec.answered && rRec.answered) || (!lHasSel && rHasSel))))
        : (rtEff > ltEff || (rtEff === ltEff && !lRec.answered && rRec.answered));

      const tie = ltEff === rtEff && lRec.attemptId && rRec.attemptId;
      const winner = (tie ? rRec.attemptId > lRec.attemptId : preferRemote) ? rRec : lRec;
      return Object.assign({}, winner, { wrongCount: maxWrong });
    }
  });

  const OBJECTIVE_QUESTION_TYPES = Object.freeze(['single', 'multiple', 'judge', 'indefinite']);

  const examPaper = Object.freeze({
    /**
     * 判断题目是否为可自动判分的客观题。
     *
     * 参数:
     *   q: 题目对象
     *   canonicalAnswerKeys: 归一化后的标准答案键字符串（如 'A' 或 'AC'）
     * 返回:
     *   满足题型、选项数与答案映射要求时返回 true
     */
    isObjectiveQuestion(q, canonicalAnswerKeys) {
      if (!q || !Array.isArray(q.options) || q.options.length < 2 ||
        !OBJECTIVE_QUESTION_TYPES.includes(q.type || 'single')) {
        return false;
      }
      return Boolean(canonicalAnswerKeys) && [...canonicalAnswerKeys].every(
        (key) => q.options.some((o) => o && o.key === key && String(o.text || '').trim())
      );
    },

    /**
     * 清洗并校验组卷持久化元数据（防止异常字段与超界数值污染存档）。
     *
     * 参数:
     *   raw: 原始 paper 对象
     *   ids: 当前试卷合法题目 ID 列表
     * 返回:
     *   清洗后的 paper 对象；若输入非对象则返回 null
     */
    cleanPaper(raw, ids) {
      if (!raw || typeof raw !== 'object') return null;
      const text = (s, max = 120) => (typeof s === 'string' ? s.slice(0, max) : '');
      const valid = new Set((ids || []).map(String));
      const p = {
        id: text(raw.id, 64),
        shape: text(raw.shape, 10000),
        revision: text(raw.revision),
        source: text(raw.source),
        shuffle: raw.shuffle === true,
        estimate: Number.isFinite(raw.estimate) && raw.estimate >= 0 && raw.estimate <= 100 ? raw.estimate : null,
        estimatedAt: Number.isSafeInteger(raw.estimatedAt) ? raw.estimatedAt : 0,
        overlap: Math.min(100, Math.max(0, Number(raw.overlap) || 0)),
        marks: [...new Set((Array.isArray(raw.marks) ? raw.marks : []).filter((id) => valid.has(id)))],
        keys: Object.create(null),
        times: Object.create(null),
        changes: Object.create(null),
        orders: Object.create(null)
      };
      for (const id of valid) {
        const keys = (value) => (typeof value === 'string' && /^[A-Z]{1,26}$/.test(value) ? value : '');
        if (keys(raw.keys?.[id])) p.keys[id] = raw.keys[id];
        if (keys(raw.orders?.[id])) p.orders[id] = raw.orders[id];
        if (Number.isFinite(raw.times?.[id])) p.times[id] = Math.min(86400000, Math.max(0, raw.times[id]));
        if (Array.isArray(raw.changes?.[id])) p.changes[id] = raw.changes[id].slice(0, 500).map(keys);
      }
      return p;
    }
  });

  const fsrsPlanner = Object.freeze({
    /**
     * 清洗备份/同步载荷中的 FSRS 卡片映射，钳位数值范围防止脏数据污染调度。
     *
     * 参数:
     *   obj: 原始 FSRS 卡片字典
     * 返回:
     *   清洗后的新 FSRS 卡片字典
     */
    sanitizeBackupFsrs(obj) {
      const out = {};
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
      const fin = (v, min, max, def = 0) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
      };
      Object.keys(obj).forEach((qid) => {
        const c = obj[qid];
        if (!c || typeof c !== 'object') return;
        out[qid] = {
          state: (c.state === 'learning' || c.state === 'review' || c.state === 'relearning') ? c.state : 'new',
          stability: fin(c.stability, 0, 36500, 0),
          difficulty: fin(c.difficulty, 0, 10, 0),
          elapsedDays: fin(c.elapsedDays, 0, 36500, 0),
          scheduledDays: fin(c.scheduledDays, 0, 36500, 0),
          reps: Math.floor(fin(c.reps, 0, 1000000, 0)),
          lapses: Math.floor(fin(c.lapses, 0, 1000000, 0)),
          due: fin(c.due, 0, Number.MAX_SAFE_INTEGER, 0),
          lastReview: fin(c.lastReview, 0, Number.MAX_SAFE_INTEGER, 0)
        };
      });
      return out;
    },

    /**
     * 汇总题库答题进度与 FSRS 卡片状态，生成传给 FSRSEngine.planExamStudy 的输入参数。
     *
     * 参数:
     *   params: 包含 bank、totalQuestions、answers、fsrsMap、examDate、now 的对象
     * 返回:
     *   结构化的 FSRS 备考规划输入参数
     */
    buildFsrsPlanInput({ bank, totalQuestions, answers = {}, fsrsMap = {}, examDate = '', now = Date.now() }) {
      let answered = 0;
      let correct = 0;
      let mastered = 0;
      let due = 0;
      let wrong = 0;
      const cards = [];
      // 题目修订可能删除旧题号；未水合的懒加载元数据桩跳过 ID 过滤
      const validIds = (bank && bank._lazyStub) ? null : new Set(((bank && bank.questions) || []).map((q) => String(q.id)));
      Object.keys(answers || {}).forEach((qid) => {
        if (validIds && !validIds.has(qid)) return;
        const r = answers[qid];
        if (r && r.answered) {
          answered++;
          if (r.isCorrect) {
            correct++;
            mastered++;
          } else {
            wrong++;
          }
        }
      });
      Object.keys(fsrsMap || {}).forEach((qid) => {
        if (validIds && !validIds.has(qid)) return;
        const c = fsrsMap[qid];
        if (c && c.lastReview > 0) {
          cards.push(c);
          if (c.due > 0 && c.due <= now) due++;
        }
      });
      const recentAcc = answered > 0 ? (correct / answered) : 0.72;
      return {
        totalQuestions,
        answeredCount: answered,
        masteredCount: mastered,
        dueCount: due,
        wrongCount: wrong,
        examDate,
        recentAccuracy: recentAcc,
        fsrsCards: cards,
        now
      };
    },

    /**
     * 筛选“隐形考官”智能抽测候选题目（排除当前题，仅选取历史答对题）。
     *
     * 参数:
     *   questions: 题库题目列表
     *   answers: 当前题库作答字典
     *   currentQuestionId: 当前正在浏览的题目 ID（可为空）
     * 返回:
     *   候选题目数组（题量不足 5 时返回空数组）
     */
    pickStealthExamCandidates(questions, answers = {}, currentQuestionId = null) {
      if (!Array.isArray(questions) || questions.length < 5) return [];
      const curId = currentQuestionId != null ? String(currentQuestionId) : null;
      return questions.filter((q) => {
        if (!q) return false;
        if (curId !== null && String(q.id) === curId) return false;
        const ans = answers[q.id];
        return Boolean(ans && ans.answered && ans.isCorrect);
      });
    }
  });

  const review = Object.freeze({
    difficulty(q) {
      const strip = html => String(html || '').replace(/<[^>]+>/g, '').replace(/\s+/g, '');
      const stem = strip(q.question);
      const optionTexts = (q.options || []).map(o => strip(o.text));
      let score = 30;
      let calc = false;

      // 数值/计算特征：题干多个数字，或选项全为数值
      const numbers = stem.match(/\d+(?:\.\d+)?/g) || [];
      const numericOption = optionTexts.length >= 3 && optionTexts.every(t => /^[-+]?[\d.,%∞±]*$/.test(t) && /\d/.test(t));
      if (numbers.length >= 2 || numericOption) { score += 40; calc = true; }

      // 长题干
      if (stem.length > 60) score += 12;
      if (stem.length > 120) score += 10;

      // 选项干扰度：文字选项长度接近（都像）→ 难；判断式选项 → 易
      const judgeWords = ['对', '错', '正确', '不正确', '是', '不是', '可以', '不可以', '以上'];
      const isJudgeLike = optionTexts.length <= 4 && optionTexts.every(t => t.length <= 4 && judgeWords.some(w => t.includes(w)));
      if (isJudgeLike) {
        score -= 15;
      } else if (!numericOption && optionTexts.every(t => t.length >= 4)) {
        const lens = optionTexts.map(t => t.length);
        const spread = Math.max(...lens) - Math.min(...lens);
        if (spread <= 2) score += 14;
      }

      score = Math.max(0, Math.min(100, score));
      const level = score < 45 ? 'easy' : (score < 68 ? 'mid' : 'hard');
      return { level, score, calc };
    },
    stats(baseList, answers, causes, counts, filter = 'all') {
      const wrongCount = id => typeof counts[id] === 'number' ? counts[id] : 0;
      const allWrongList = baseList.filter(q => {
        const wc = wrongCount(q.id);
        const r = answers[q.id];
        return wc > 0 || (r && r.answered && !r.isCorrect);
      });

      const countStats = { all: allWrongList.length, once: 0, twice: 0, multi: 0 };
      allWrongList.forEach(q => {
        const wc = wrongCount(q.id);
        if (wc === 1) countStats.once++;
        else if (wc === 2) countStats.twice++;
        else if (wc >= 3) countStats.multi++;
        else countStats.once++;
      });



      let filteredByCount = allWrongList;
      if (filter === '1') {
        filteredByCount = allWrongList.filter(q => {
          const wc = wrongCount(q.id);
          return wc === 1 || (wc === 0 && answers[q.id] && !answers[q.id].isCorrect);
        });
      } else if (filter === '2') {
        filteredByCount = allWrongList.filter(q => wrongCount(q.id) === 2);
      } else if (filter === '3+') {
        filteredByCount = allWrongList.filter(q => wrongCount(q.id) >= 3);
      }

      const causeCounts = { all: filteredByCount.length, concept: 0, unmemorized: 0, careless: 0, unassigned: 0 };
      filteredByCount.forEach(q => {
        const c = causes[q.id] || (answers[q.id] && answers[q.id].cause);
        if (c === 'concept') causeCounts.concept++;
        else if (c === 'unmemorized') causeCounts.unmemorized++;
        else if (c === 'careless') causeCounts.careless++;
        else causeCounts.unassigned++;
      });

      return { allWrongList, filteredByCount, countStats, causeCounts };
    }
  });

  return Object.freeze({ review, studyPlan, backupMerge, examPaper, fsrsPlanner });
})();

if (typeof window !== 'undefined') window.QuizDomainServices = QuizDomainServices;
if (typeof globalThis !== 'undefined') globalThis.QuizDomainServices = QuizDomainServices;
