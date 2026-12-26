/**
 * ==========================================================================
 * 刷题壳专属：FSRS-4.5 间隔重复记忆调度算法与考期倒计时规划引擎 (T3)
 * --------------------------------------------------------------------------
 * - 基于开源 Free Spaced Repetition Scheduler (FSRS-4.5) 17 权重标准模型：
 *   1. 幂律遗忘曲线 R(t, S) = (1 + (19 / 81) * (t / S)) ^ (-0.5)
 *   2. 按四档反馈（1=Again/重刷, 2=Hard/模糊, 3=Good/拿捏, 4=Easy/秒杀）
 *      动态更新记忆稳定性 Stability (天) 与难度 Difficulty (1..10)
 *   3. 考期倒计时动态规划（planExamStudy）：结合考试剩余天数、题库总规模、
 *      盲区未做量、近期正确率与到期复习压力，生成每日新题+复习配额及
 *      考前逐日掌握率/模拟预测分趋势采样曲线
 * - 暴露全局变量 window.FSRSEngine（已纳入 tools/vmp_shield.js 保留白名单）
 * ==========================================================================
 */
(function (root) {
  'use strict';

  var DAY_MS = 86400000;
  var DECAY = -0.5;
  var FACTOR = 19 / 81; // 使 t = S 时 R(S, S) = 0.9

  // FSRS-4.5 官方基准 17 权重
  var DEFAULT_W = [
    0.4872, 1.4003, 3.7145, 13.8206,
    5.1618, 1.2298, 0.8975, 0.031,
    1.6474, 0.1367, 1.0461, 2.1072,
    0.0793, 0.3246, 1.587, 0.2272, 2.8755
  ];

  var DEFAULT_PARAMS = {
    requestRetention: 0.9,
    maximumInterval: 365,
    w: DEFAULT_W
  };

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  /**
   * 将不同交互档位统一归一化为 FSRS 评分 1..4
   * @param {number|string|boolean} rating 输入评分（1-4 / 'again'|'hard'|'good'|'easy' / 'unfamiliar'|'fuzzy'|'mastered'）
   * @returns {number} 1..4
   */
  function normalizeRating(rating) {
    if (typeof rating === 'number') {
      if (!Number.isFinite(rating)) return 3;
      const r = Math.round(rating);
      if (r <= 1) return 1;
      if (r === 2) return 2;
      if (r === 3) return 3;
      return 4;
    }
    if (typeof rating === 'boolean') return rating ? 3 : 1;
    var s = String(rating || '').trim().toLowerCase();
    if (s === 'again' || s === 'unfamiliar' || s === 'wrong' || s === 'miss') return 1;
    if (s === 'hard' || s === 'fuzzy' || s === 'vague') return 2;
    if (s === 'easy' || s === 'instant') return 4;
    return 3; // 'good' / 'mastered' / 默认拿捏
  }

  /**
   * 创建全新的 FSRS 卡片初始状态
   * @param {number} [now=Date.now()] 当前毫秒时间戳
   * @returns {Object} FSRS 卡片对象
   */
  function createCard(now) {
    var ts = typeof now === 'number' && isFinite(now) ? now : Date.now();
    return {
      state: 'new',
      stability: 0,
      difficulty: 0,
      elapsedDays: 0,
      scheduledDays: 0,
      reps: 0,
      lapses: 0,
      due: ts,
      lastReview: 0
    };
  }

  /**
   * 计算给定卡片在某一时刻的瞬时回忆概率 R(t, S) ∈ [0, 1]
   * @param {Object} card FSRS 卡片
   * @param {number} [now=Date.now()] 评估时刻（毫秒）
   * @returns {number} 记忆可提取率（0~1）
   */
  function retrievability(card, now) {
    if (!card || card.state === 'new' || !card.lastReview || !card.stability || card.stability <= 0) {
      return 0;
    }
    var ts = typeof now === 'number' && isFinite(now) ? now : Date.now();
    var elapsedDays = Math.max(0, (ts - card.lastReview) / DAY_MS);
    return Math.pow(1 + FACTOR * (elapsedDays / card.stability), DECAY);
  }

  /**
   * 由稳定性 S 与目标留存率计算推荐下次复习间隔天数
   * @param {number} stability 记忆稳定性（天）
   * @param {number} [requestRetention=0.9] 目标记忆留存率
   * @param {number} [maximumInterval=365] 最大复习间隔上限（天）
   * @returns {number} 建议间隔天数（>=1 整数）
   */
  function nextInterval(stability, requestRetention, maximumInterval) {
    var ret = clamp(Number(requestRetention) || DEFAULT_PARAMS.requestRetention, 0.7, 0.98);
    var maxIv = Math.max(7, Number(maximumInterval) || DEFAULT_PARAMS.maximumInterval);
    var s = Math.max(0.1, Number(stability) || 0.1);
    var newIv = (s / FACTOR) * (Math.pow(ret, 1 / DECAY) - 1);
    return clamp(Math.round(newIv), 1, maxIv);
  }

  function initStability(r, w) {
    return Math.max(0.1, w[clamp(r - 1, 0, 3)]);
  }

  function initDifficulty(r, w) {
    return clamp(w[4] - w[5] * (r - 3), 1, 10);
  }

  function meanReversion(init, current, w) {
    return w[7] * init + (1 - w[7]) * current;
  }

  function nextDifficulty(d, r, w) {
    var nextD = d - w[6] * (r - 3);
    return clamp(meanReversion(w[4], nextD, w), 1, 10);
  }

  function nextRecallStability(d, s, rProb, r, w) {
    var hardPenalty = (r === 2) ? w[15] : 1;
    var easyBonus = (r === 4) ? w[16] : 1;
    var factor = Math.exp(w[8]) *
      (11 - d) *
      Math.pow(s, -w[9]) *
      (Math.exp((1 - rProb) * w[10]) - 1) *
      hardPenalty *
      easyBonus;
    return Math.max(0.1, s * (1 + factor));
  }

  function nextForgetStability(d, s, rProb, w) {
    return Math.max(0.1,
      w[11] *
      Math.pow(d, -w[12]) *
      (Math.pow(s + 1, w[13]) - 1) *
      Math.exp((1 - rProb) * w[14])
    );
  }

  function cloneCard(card, now) {
    var base = createCard(now);
    if (!card || typeof card !== 'object') return base;
    var rawStab = Number(card.stability);
    var rawDiff = Number(card.difficulty);
    var rawElapsed = Number(card.elapsedDays);
    var rawSched = Number(card.scheduledDays);
    var rawDue = Number(card.due);
    var rawLast = Number(card.lastReview);
    return {
      state: (card.state === 'learning' || card.state === 'review' || card.state === 'relearning') ? card.state : 'new',
      stability: clamp(isFinite(rawStab) ? rawStab : 0, 0, 36500),
      difficulty: clamp(isFinite(rawDiff) ? rawDiff : 0, 0, 10),
      elapsedDays: Math.max(0, isFinite(rawElapsed) ? rawElapsed : 0),
      scheduledDays: Math.max(0, isFinite(rawSched) ? rawSched : 0),
      reps: Math.max(0, Math.floor(Number(card.reps) || 0)),
      lapses: Math.max(0, Math.floor(Number(card.lapses) || 0)),
      due: Math.max(0, isFinite(rawDue) ? rawDue : now),
      lastReview: Math.max(0, isFinite(rawLast) ? rawLast : 0)
    };
  }

  /**
   * 按本次评分执行 FSRS-4.5 单步记忆调度，返回更新后的新卡片状态（不修改原对象）
   * @param {Object|null} prevCard 原卡片状态（为空按新卡处理）
   * @param {number|string|boolean} ratingInput 评分（1..4 或文本别名）
   * @param {number} [now=Date.now()] 复习时刻
   * @param {Object} [opts] 参数覆盖 { requestRetention, maximumInterval, w }
   * @returns {Object} 更新后的卡片快照（附 intervalDays 方便展示）
   */
  function schedule(prevCard, ratingInput, now, opts) {
    var ts = typeof now === 'number' && isFinite(now) ? now : Date.now();
    var r = normalizeRating(ratingInput);
    var rawOpts = (opts && typeof opts === 'object') ? opts : {};
    var retOpt = Number(rawOpts.requestRetention);
    var maxIvOpt = Number(rawOpts.maximumInterval);
    var cfg = {
      requestRetention: (typeof rawOpts.requestRetention === 'number' && isFinite(retOpt) && retOpt > 0 && retOpt < 1)
        ? clamp(retOpt, 0.7, 0.98)
        : DEFAULT_PARAMS.requestRetention,
      maximumInterval: (typeof rawOpts.maximumInterval === 'number' && isFinite(maxIvOpt) && maxIvOpt >= 1)
        ? Math.floor(maxIvOpt)
        : DEFAULT_PARAMS.maximumInterval,
      w: (Array.isArray(rawOpts.w) && rawOpts.w.length >= 17) ? rawOpts.w : DEFAULT_PARAMS.w
    };
    var w = cfg.w;
    var card = cloneCard(prevCard, ts);

    var elapsedDays = card.lastReview > 0 ? Math.max(0, (ts - card.lastReview) / DAY_MS) : 0;
    card.elapsedDays = Math.round(elapsedDays * 100) / 100;
    card.lastReview = ts;
    card.reps += 1;

    if (card.state === 'new') {
      card.difficulty = initDifficulty(r, w);
      card.stability = initStability(r, w);
      if (r === 1) {
        card.state = 'learning';
        card.lapses += 1;
        card.scheduledDays = 0;
        card.due = ts + 10 * 60 * 1000; // 10 分钟内重刷
      } else if (r === 2) {
        var ivHard = Math.max(1, Math.round(nextInterval(card.stability, cfg.requestRetention, cfg.maximumInterval) * 0.8));
        card.state = 'learning';
        card.scheduledDays = ivHard;
        card.due = ts + ivHard * DAY_MS;
      } else {
        var ivFirst = nextInterval(card.stability, cfg.requestRetention, cfg.maximumInterval);
        if (r === 4) ivFirst = Math.max(ivFirst + 1, Math.round(ivFirst * 1.3));
        card.state = 'review';
        card.scheduledDays = clamp(ivFirst, 1, cfg.maximumInterval);
        card.due = ts + card.scheduledDays * DAY_MS;
      }
    } else if (card.state === 'learning' || card.state === 'relearning') {
      card.difficulty = nextDifficulty(card.difficulty || initDifficulty(3, w), r, w);
      var rProbLearn = Math.pow(1 + FACTOR * (Math.max(0.05, elapsedDays) / Math.max(0.1, card.stability)), DECAY);
      if (r === 1) {
        card.lapses += 1;
        card.stability = nextForgetStability(card.difficulty, card.stability || initStability(1, w), rProbLearn, w);
        card.scheduledDays = 0;
        card.due = ts + 10 * 60 * 1000;
      } else {
        card.stability = nextRecallStability(card.difficulty, Math.max(0.2, card.stability), rProbLearn, r, w);
        var ivLearn = nextInterval(card.stability, cfg.requestRetention, cfg.maximumInterval);
        if (r === 2) ivLearn = clamp(Math.min(ivLearn, Math.max(1, Math.round(ivLearn * 0.7))), 1, cfg.maximumInterval);
        card.state = 'review';
        card.scheduledDays = clamp(ivLearn, 1, cfg.maximumInterval);
        card.due = ts + card.scheduledDays * DAY_MS;
      }
    } else {
      var prevS = Math.max(0.1, card.stability || initStability(3, w));
      var rProb = Math.pow(1 + FACTOR * (elapsedDays / prevS), DECAY);
      card.difficulty = nextDifficulty(card.difficulty || initDifficulty(3, w), r, w);
      if (r === 1) {
        card.lapses += 1;
        card.state = 'relearning';
        card.stability = nextForgetStability(card.difficulty, prevS, rProb, w);
        card.scheduledDays = 0;
        card.due = ts + 10 * 60 * 1000;
      } else {
        card.state = 'review';
        card.stability = nextRecallStability(card.difficulty, prevS, rProb, r, w);
        var ivRev = nextInterval(card.stability, cfg.requestRetention, cfg.maximumInterval);
        if (r === 2 && ivRev >= 2) {
          ivRev = Math.max(1, Math.min(ivRev, Math.round((card.scheduledDays || 1) * 1.2)));
        }
        card.scheduledDays = clamp(ivRev, 1, cfg.maximumInterval);
        card.due = ts + card.scheduledDays * DAY_MS;
      }
    }

    card.intervalDays = card.scheduledDays;
    return card;
  }

  /**
   * 预览不同评分下的下次复习间隔描述，便于在置信度按钮上即时提示
   * @param {Object|null} card 当前卡片
   * @param {number} [now=Date.now()] 当前时刻
   * @param {Object} [opts] FSRS 参数
   * @returns {{again:string, hard:string, good:string, easy:string}} 间隔文本
   */
  function previewRatings(card, now, opts) {
    var ts = typeof now === 'number' && isFinite(now) ? now : Date.now();
    var fmt = function (c) {
      if (c.scheduledDays <= 0) return '10分钟后';
      if (c.scheduledDays === 1) return '1天后';
      return c.scheduledDays + '天后';
    };
    return {
      again: fmt(schedule(card, 1, ts, opts)),
      hard: fmt(schedule(card, 2, ts, opts)),
      good: fmt(schedule(card, 3, ts, opts)),
      easy: fmt(schedule(card, 4, ts, opts))
    };
  }

  function parseExamDate(examDate) {
    if (!examDate) return 0;
    if (typeof examDate === 'number') return examDate;
    var dateNorm = String(examDate).trim().replace(/\./g, '-');
    var parsed = Date.parse(/[Tt\s]/.test(dateNorm) ? dateNorm : (dateNorm + 'T09:00:00'));
    return isNaN(parsed) ? 0 : parsed;
  }

  /**
   * 结合考试日期、题库进度与 FSRS 卡片集合规划每日节拍并推演考前趋势曲线
   * @param {Object} input 输入指标对象
   * @returns {Object} 规划结果与预测趋势曲线采样点
   */
  function planExamStudy(input) {
    var inp = input || {};
    var now = typeof inp.now === 'number' && isFinite(inp.now) ? inp.now : Date.now();
    var total = Math.max(0, Number(inp.totalQuestions) || 0);
    var answered = clamp(Number(inp.answeredCount) || 0, 0, total);
    var mastered = clamp(Number(inp.masteredCount) || 0, 0, total);
    var unseen = Math.max(0, total - answered);
    var dueCount = Math.max(0, Number(inp.dueCount) || 0);
    var wrongCount = Math.max(0, Number(inp.wrongCount) || 0);
    var acc = clamp(Number(inp.recentAccuracy != null ? inp.recentAccuracy : 0.72), 0.25, 0.99);

    var examTs = parseExamDate(inp.examDate);

    var hasExamDate = examTs > 0;
    var isExpired = Boolean(hasExamDate && examTs < now);
    var daysLeft = hasExamDate ? Math.max(1, Math.ceil((examTs - now) / DAY_MS)) : 30;
    var effectiveHorizon = clamp(daysLeft, 1, 180);

    // 结合剩余天数与未做盲区量计算每日新题配额；临考阶段适度压缩新题给复习让路
    var rawNewPerDay = unseen > 0 ? Math.ceil(unseen / Math.max(1, Math.floor(effectiveHorizon * 0.85))) : 0;
    if (hasExamDate && daysLeft <= 2 && unseen > 0) {
      rawNewPerDay = Math.min(unseen, Math.max(5, Math.ceil(unseen / daysLeft)));
    }
    var dailyNew = clamp(rawNewPerDay, unseen > 0 ? 3 : 0, 120);

    // 到期复习量 + 错题巩固量
    var urgentPool = dueCount + wrongCount;
    var dailyReview = urgentPool > 0
      ? clamp(Math.max(dueCount, Math.ceil(urgentPool / Math.min(effectiveHorizon, 7))), 5, 100)
      : (answered > 0 ? Math.min(answered, 8) : 0);

    if (total === 0) {
      dailyNew = 0;
      dailyReview = 0;
    }
    var dailyTotal = clamp(dailyNew + dailyReview, total > 0 ? 1 : 0, 180);

    // 按卡片 FSRS 稳定性统计当前平均留存率，若尚无卡片则以近期正确率估算
    var cards = Array.isArray(inp.fsrsCards) ? inp.fsrsCards : [];
    var avgRet = acc;
    if (cards.length > 0) {
      var retSum = 0;
      for (var ci = 0; ci < cards.length; ci++) {
        var rv = retrievability(cards[ci], now);
        retSum += isFinite(rv) ? rv : acc;
      }
      avgRet = clamp(retSum / cards.length, 0.35, 0.98);
    }

    var currentMasteryPct = total > 0
      ? Math.round(clamp((mastered * 0.94 + Math.max(0, answered - mastered) * avgRet * 0.55) / total * 100, 0, 100))
      : 0;
    var currentPredScore = total > 0 ? Math.round(clamp(currentMasteryPct * 0.88 + acc * 12, 0, 100)) : 0;

    // 生成从今天到考前（最多 10 个采样点）的逐日掌握率与模拟分预测曲线（尾点与循环体内公式严格一致）
    var plotDays = clamp(effectiveHorizon, 7, 60);
    var step = Math.max(1, Math.ceil(plotDays / 8));
    var curve = [];
    var simAnswered = answered;
    var simMastered = mastered;
    var effectiveLearnRate = clamp(0.62 + acc * 0.35, 0.65, 0.95);

    var calcCurvePoint = function (dayOffset, label) {
      var addedNew = Math.min(unseen, dayOffset * dailyNew);
      var projAnswered = Math.min(total, simAnswered + addedNew);
      var reviewDailyGain = dailyReview > 0 ? Math.max(2, dailyReview * 0.42 * effectiveLearnRate) : 0;
      var projReviewGain = Math.min(total - simMastered, dayOffset * reviewDailyGain);
      var projMastered = Math.min(total, simMastered + addedNew * effectiveLearnRate + projReviewGain * 0.55);
      var mPct = total > 0 ? Math.round(clamp((projMastered / total) * 100, currentMasteryPct, 99)) : 0;
      var scorePct = total > 0 ? Math.round(clamp(mPct * 0.84 + acc * 16 + Math.min(8, (projAnswered / total) * 8), currentPredScore, 98)) : 0;
      return {
        dayOffset: dayOffset,
        label: label,
        masteryPct: mPct,
        predictedScore: scorePct
      };
    };

    for (var d = 0; d <= plotDays; d += step) {
      var lbl = d === 0 ? '今日' : (d >= plotDays && hasExamDate ? '考前' : ('+' + d + '天'));
      curve.push(calcCurvePoint(d, lbl));
    }
    if (curve.length && curve[curve.length - 1].dayOffset !== plotDays) {
      curve.push(calcCurvePoint(plotDays, hasExamDate ? '考日' : ('+' + plotDays + '天')));
    }

    var finalPt = curve[curve.length - 1] || { masteryPct: currentMasteryPct, predictedScore: currentPredScore };

    return {
      hasExamDate: hasExamDate,
      isExpired: isExpired,
      examDate: inp.examDate || '',
      daysLeft: hasExamDate ? daysLeft : null,
      dailyNew: dailyNew,
      dailyReview: dailyReview,
      dailyTotal: dailyTotal,
      currentMasteryPct: currentMasteryPct,
      projectedMasteryPct: finalPt.masteryPct,
      currentPredictedScore: currentPredScore,
      projectedScore: finalPt.predictedScore,
      curve: curve
    };
  }

  var api = {
    VERSION: '4.5',
    DEFAULT_PARAMS: DEFAULT_PARAMS,
    normalizeRating: normalizeRating,
    createCard: createCard,
    retrievability: retrievability,
    nextInterval: nextInterval,
    schedule: schedule,
    reviewCard: schedule,
    previewRatings: previewRatings,
    parseExamDate: parseExamDate,
    planExamStudy: planExamStudy
  };

  root.FSRSEngine = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
