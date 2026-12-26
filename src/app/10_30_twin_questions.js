// [分片→app.js] 易混淆孪生题索引与对比卡片（答后对比面板、存入笔记、跳转）｜只改分片；改完 npm run build:app
  // ================= 👯 阶段二：易混淆题孪生对比引擎 =================
  // 深度清洗题干噪声与《》等各类乱码，提炼高纯度比对文本
  cleanStemForTwin(stem) {
    if (!stem) return '';
    let s = String(stem);
    // 1. 去除 HTML 标签与实体
    s = s.replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
    // 2. 去除开头的书名号章节/科目标签（例如《第一章 柴油机基本原理》或《船舶动力装置》或空书名号《》）
    s = s.replace(/^\s*《[^》]*》\s*/g, '');
    // 3. 去除开头的题型方括号/圆括号标签（例如【单选题】、【多选题】、[单选]、（判断题））
    s = s.replace(/^\s*[【\[\(（](?:单选|多选|判断|单项选择|不定项选择|填空|简答|题型|试题|考点)[^】\]\)）]*[】\]\)）]\s*/gi, '');
    // 4. 去除开头的题号序号（例如 1. 12、 123. Q1. 等）
    s = s.replace(/^\s*(?:Q\d+|\d+)[\.、\s\-\)]+\s*/i, '');
    // 5. 替换题干中由于留空导入转换产生的空书名号《》或《  》为规范填空标记（_____）
    s = s.replace(/《\s*》/g, '（_____）');
    // 6. 去除孤立或残存的首尾书名号
    s = s.replace(/^[《》]+|[《》]+$/g, '');
    // 7. 去除开头残留的空括号
    s = s.replace(/^\s*[【\[\(（]\s*[】\]\)）]\s*/g, '');
    // 8. 规范化首尾空白与连接符
    s = s.replace(/^[\s\t\r\n，。、；：？！_—\-]+/g, '').replace(/[\s\t\r\n]+$/g, '');
    return s.trim();
  }

  // 清洗选项文本噪声与《》乱码
  cleanOptionText(text) {
    if (!text) return '';
    let s = String(text).replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ');
    s = s.replace(/《\s*》/g, '');
    s = s.replace(/^[《》]+|[《》]+$/g, '');
    return s.trim();
  }

  /**
   * 清洗单个题目为孪生题比对索引条目（每题仅计算一次，后续全库比对零正则开销）。
   * 英文题干改用实词级集合，避免因 26 个字母全库撞车导致剪枝失效与卡顿。
   * @param {Object} q 题目对象
   * @returns {Object} 预处理比对条目
   */
  _buildTwinEntry(q) {
    const cleanStem = (s) => this.cleanStemForTwin(s)
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/[\s\t\r\n，。、；：？！_—]/g, '');
    const rawPlain = this.cleanStemForTwin(q && q.question).replace(/[（(][^）)]*[）)]/g, ' ');
    const latinCount = (rawPlain.match(/[A-Za-z]/g) || []).length;
    const cjkCount = (rawPlain.match(/[\u4e00-\u9fa5]/g) || []).length;
    const isEnglishStem = latinCount >= 12 && latinCount > cjkCount;
    const stem = cleanStem(q && q.question);
    let charSet = null;
    if (isEnglishStem) {
      const stopWords = QuizApp._EN_TWIN_STOPWORDS || (QuizApp._EN_TWIN_STOPWORDS = new Set([
        'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
        'have', 'has', 'had', 'which', 'what', 'when', 'where', 'who', 'why', 'how',
        'into', 'onto', 'upon', 'your', 'their', 'there', 'will', 'shall', 'must',
        'can', 'not', 'should', 'would', 'could', 'about', 'been', 'being', 'does',
        'did', 'all', 'any', 'but', 'its', 'than', 'then', 'they', 'them', 'only',
        'also', 'very', 'more', 'most', 'some', 'such', 'each', 'other', 'following'
      ]));
      const words = rawPlain.toLowerCase().match(/[a-z]{3,}/g) || [];
      const filtered = words.filter(w => !stopWords.has(w));
      const tokens = filtered.length >= 3 ? filtered : (rawPlain.toLowerCase().match(/[a-z]{2,}/g) || []);
      charSet = tokens.length >= 2 ? new Set(tokens) : null;
    } else if (stem.length >= 4) {
      charSet = new Set(stem);
    }
    const optTexts = Array.isArray(q && q.options)
      ? q.options.map(o => cleanStem(o && o.text))
      : null;
    return {
      q,
      idStr: String(q && q.id),
      stem,
      charSet,
      charSize: charSet ? charSet.size : 0,
      optTexts,
      chapterIdStr: String(q && q.chapterId),
      answerTrim: String(q && q.answer).trim()
    };
  }

  /**
   * 按题库惰性构建并缓存孪生题倒排预处理索引，避免每次答题重复清洗全库数千题。
   * @param {Object} bank 题库对象
   * @returns {Array<Object>} 预处理条目数组
   */
  _getOrBuildTwinIndex(bank) {
    const qs = bank && bank.questions;
    if (!Array.isArray(qs)) return [];
    const idx = bank._twinIndex;
    if (idx && idx.questionsRef === qs && idx.len === qs.length) {
      return idx.entries;
    }
    const entries = new Array(qs.length);
    const byId = new Map();
    for (let i = 0; i < qs.length; i++) {
      const entry = this._buildTwinEntry(qs[i]);
      entries[i] = entry;
      byId.set(entry.idStr, entry);
    }
    bank._twinIndex = { questionsRef: qs, len: qs.length, entries, byId };
    return entries;
  }

  /**
   * 检索当前题目的多道孪生易混题（支持显式 twin_id/twins 与倒排预处理索引+上界剪枝，按混淆度降序返回）。
   * @param {Object} currentQ 当前题目
   * @param {Object} bank 所属题库
   * @param {number} [limit=3] 返回上限
   * @returns {Array<Object>} 孪生易混题列表
   */
  findTwinQuestions(currentQ, bank, limit = 3) {
    if (!currentQ || !bank || !Array.isArray(bank.questions)) return [];
    const maxCount = Math.max(1, Math.min(6, Number(limit) || 3));
    if (!this._twinListCache) this._twinListCache = new Map();
    const listCacheKey = `${bank.id}_${currentQ.id}_${maxCount}`;
    if (this._twinListCache.has(listCacheKey)) {
      return this._twinListCache.get(listCacheKey);
    }

    const entries = this._getOrBuildTwinIndex(bank);
    const byId = bank._twinIndex && bank._twinIndex.byId;
    const idA = String(currentQ.id);
    const picked = [];
    const pickedIds = new Set([idA]);

    // 1. 显式指定优先 (twin_id / twinId / twins)
    const explicitIds = [];
    if (currentQ.twin_id) explicitIds.push(currentQ.twin_id);
    if (currentQ.twinId) explicitIds.push(currentQ.twinId);
    if (Array.isArray(currentQ.twins)) explicitIds.push(...currentQ.twins);
    for (let i = 0; i < explicitIds.length && picked.length < maxCount; i++) {
      const eid = String(explicitIds[i] || '');
      if (!eid || pickedIds.has(eid)) continue;
      const foundEntry = byId ? byId.get(eid) : null;
      const foundQ = foundEntry ? foundEntry.q : bank.questions.find(item => String(item.id) === eid);
      if (foundQ) {
        picked.push(foundQ);
        pickedIds.add(eid);
      }
    }
    if (picked.length >= maxCount) {
      this._twinListCache.set(listCacheKey, picked);
      return picked;
    }

    // 2. 预处理全库索引 + 数学上界剪枝（与全量评分公式严格等价）
    const entryA = (byId && byId.get(idA)) || this._buildTwinEntry(currentQ);
    const stemA = entryA.stem;
    if (stemA.length < 4 || !entryA.charSet) {
      this._twinListCache.set(listCacheKey, picked);
      return picked;
    }

    const setA = entryA.charSet;
    const sizeA = entryA.charSize;
    const optTextsA = entryA.optTexts;
    const optMaxBonus = optTextsA ? (optTextsA.length * 10) : 0;
    const chapterA = entryA.chapterIdStr;
    const answerA = entryA.answerTrim;

    // 预筛 stemA 实际包含的反义词目标列表，避免在 N 次循环中反复扫 64 对词
    const activeTargets = [];
    for (let j = 0; j < _TWIN_OPPOSITES.length; j++) {
      const [w1, w2] = _TWIN_OPPOSITES[j];
      const has1 = stemA.includes(w1);
      const has2 = stemA.includes(w2);
      if (has1 && has2) activeTargets.push([w2, w1]);
      else if (has1) activeTargets.push(w2);
      else if (has2) activeTargets.push(w1);
    }
    const activeLen = activeTargets.length;
    const needAuto = maxCount - picked.length;
    const topMatches = [];

    for (let i = 0; i < entries.length; i++) {
      const entryB = entries[i];
      if (pickedIds.has(entryB.idStr)) continue;
      if (entryB.stem.length < 4 || !entryB.charSet) continue;

      let score = 0;
      let hasOpposite = false;
      const stemB = entryB.stem;

      // 规则 A：包含对偶反义词（+35）
      for (let j = 0; j < activeLen; j++) {
        const tgt = activeTargets[j];
        if (typeof tgt === 'string') {
          if (stemB.includes(tgt)) {
            hasOpposite = true;
            score += 35;
            break;
          }
        } else if (stemB.includes(tgt[0]) || stemB.includes(tgt[1])) {
          hasOpposite = true;
          score += 35;
          break;
        }
      }

      // 数学上界剪枝：若长度比例不可能达到 0.45 门槛，且即使加上选项/章节/答案满分仍无法达标或进入 Top-K，直接跳过 Set 交集
      const sizeB = entryB.charSize;
      const minSize = sizeA < sizeB ? sizeA : sizeB;
      const maxSize = sizeA > sizeB ? sizeA : sizeB;
      const canHitJaccard = (minSize / maxSize) >= 0.45;
      const minThreshold = hasOpposite ? 60 : 75;
      const maxRemaining = (canHitJaccard ? 50 : 0) + optMaxBonus + 25;
      const floorScore = topMatches.length >= needAuto ? topMatches[topMatches.length - 1].score : 0;
      if (score + maxRemaining < minThreshold || (topMatches.length >= needAuto && score + maxRemaining <= floorScore)) {
        continue;
      }

      // 规则 B：公共字符交集度（遍历较小的 Set，减少迭代次数）
      if (canHitJaccard) {
        const setB = entryB.charSet;
        const small = sizeA <= sizeB ? setA : setB;
        const large = sizeA <= sizeB ? setB : setA;
        let intersection = 0;
        small.forEach(c => { if (large.has(c)) intersection++; });
        const jaccard = intersection / maxSize;
        if (jaccard >= 0.45) {
          score += Math.round(jaccard * 50);
        }
      }

      // 规则 C：选项文字重合度
      if (optTextsA && optTextsA.length && entryB.optTexts) {
        const optTextsB = entryB.optTexts;
        let optOverlap = 0;
        for (let k = 0; k < optTextsA.length; k++) {
          const t = optTextsA[k];
          if (t && optTextsB.includes(t)) optOverlap++;
        }
        if (optOverlap >= 2) {
          score += optOverlap * 10;
        }
      }

      // 规则 D：同章节加权
      if (entryB.chapterIdStr === chapterA) {
        score += 10;
      }

      // 如果答案不同，进一步强化对比价值
      if (entryB.answerTrim !== answerA) {
        score += 15;
      }

      if ((hasOpposite && score >= 60) || score >= 75) {
        if (topMatches.length < needAuto || score > topMatches[topMatches.length - 1].score) {
          topMatches.push({ q: entryB.q, score });
          topMatches.sort((a, b) => b.score - a.score);
          if (topMatches.length > needAuto) topMatches.length = needAuto;
        }
      }
    }

    for (let i = 0; i < topMatches.length; i++) {
      picked.push(topMatches[i].q);
    }
    this._twinListCache.set(listCacheKey, picked);
    return picked;
  }

  findTwinQuestion(currentQ, bank) {
    if (!currentQ || !bank || !Array.isArray(bank.questions)) return null;
    if (!this._twinCache) this._twinCache = new Map();
    const cacheKey = `${bank.id}_${currentQ.id}`;
    if (this._twinCache.has(cacheKey)) {
      return this._twinCache.get(cacheKey);
    }
    const list = this.findTwinQuestions(currentQ, bank, 1);
    const bestMatch = list.length ? list[0] : null;
    this._twinCache.set(cacheKey, bestMatch);
    return bestMatch;
  }

  diffStemTexts(s1, s2) {
    const t1 = this.cleanStemForTwin(s1);
    const t2 = this.cleanStemForTwin(s2);
    const OPPOSITES = _TWIN_OPPOSITES;

    // 在纯文本上定位多个互不重叠的高亮词并分段 HTML 转义（杜绝 XSS）
    const highlightMultiPlain = (raw, tokens, cls) => {
      const str = String(raw || '');
      if (!tokens || !tokens.length) return this.escapeHtml(str);
      const uniq = [...new Set(tokens.filter(Boolean))].sort((a, b) => b.length - a.length);
      const spans = [];
      for (let ti = 0; ti < uniq.length; ti++) {
        const tok = uniq[ti];
        let pos = 0;
        while (pos < str.length) {
          const hit = str.indexOf(tok, pos);
          if (hit === -1) break;
          const end = hit + tok.length;
          const overlaps = spans.some(sp => !(end <= sp[0] || hit >= sp[1]));
          if (!overlaps) spans.push([hit, end, tok]);
          pos = end;
        }
      }
      if (!spans.length) return this.escapeHtml(str);
      spans.sort((a, b) => a[0] - b[0]);
      let out = '';
      let cursor = 0;
      for (let si = 0; si < spans.length; si++) {
        const [st, en, tok] = spans[si];
        if (st > cursor) out += this.escapeHtml(str.slice(cursor, st));
        out += `<mark class="twin-diff ${cls}">${this.escapeHtml(tok)}</mark>`;
        cursor = en;
      }
      if (cursor < str.length) out += this.escapeHtml(str.slice(cursor));
      return out;
    };

    const pairs = [];
    const usedA = [];
    const usedB = [];

    // 1. 扫描预设学科对偶词，收集最多 3 组互不重叠的差异词对
    for (let i = 0; i < OPPOSITES.length && pairs.length < 3; i++) {
      const [w1, w2] = OPPOSITES[i];
      let actual1 = '';
      let actual2 = '';
      if (t1.includes(w1) && t2.includes(w2)) {
        actual1 = w1;
        actual2 = w2;
      } else if (t1.includes(w2) && t2.includes(w1)) {
        actual1 = w2;
        actual2 = w1;
      }
      if (!actual1 || !actual2) continue;
      const dupA = usedA.some(u => u.includes(actual1) || actual1.includes(u));
      const dupB = usedB.some(u => u.includes(actual2) || actual2.includes(u));
      if (dupA && dupB) continue;
      usedA.push(actual1);
      usedB.push(actual2);
      pairs.push({ a: actual1, b: actual2 });
    }

    let focusA = pairs.length ? pairs[0].a : '';
    let focusB = pairs.length ? pairs[0].b : '';
    let highlighted1 = this.escapeHtml(t1);
    let highlighted2 = this.escapeHtml(t2);

    if (pairs.length > 0) {
      highlighted1 = highlightMultiPlain(t1, pairs.map(p => p.a), 'red');
      highlighted2 = highlightMultiPlain(t2, pairs.map(p => p.b), 'blue');
    } else if (t1 && t2) {
      // 2. 未命中固定对偶词时，使用公共前后缀消减提取核心差异词
      let p = 0;
      while (p < t1.length && p < t2.length && t1[p] === t2[p]) p++;
      let s1Idx = t1.length - 1;
      let s2Idx = t2.length - 1;
      while (s1Idx >= p && s2Idx >= p && t1[s1Idx] === t2[s2Idx]) {
        s1Idx--;
        s2Idx--;
      }
      const rawDiff1 = t1.slice(p, s1Idx + 1).trim();
      const rawDiff2 = t2.slice(p, s2Idx + 1).trim();
      if (rawDiff1 && rawDiff2 && rawDiff1.length <= 15 && rawDiff2.length <= 15) {
        focusA = rawDiff1;
        focusB = rawDiff2;
        pairs.push({ a: rawDiff1, b: rawDiff2 });
        highlighted1 = highlightMultiPlain(t1, [rawDiff1], 'red');
        highlighted2 = highlightMultiPlain(t2, [rawDiff2], 'blue');
      }
    }

    return { stem1: highlighted1, stem2: highlighted2, focusA, focusB, pairs };
  }

  getOptionFullText(q, answerKey, view = null) {
    if (!q || !answerKey) return '';
    const canonical = (String(answerKey) === String(q.answer)) ? (this.resolveCanonicalAnswerKeys(q) || answerKey) : answerKey;
    const keySet = this.extractAnswerKeySet(canonical);
    if (view && Array.isArray(view.options) && view.options.length > 0) {
      const matches = view.options.filter(o => keySet.has(String(o.origKey || '').toUpperCase()));
      return matches.map(m => `${m.displayKey}. ${this.cleanOptionText(m.text || '')}`).join('； ');
    }
    if (!Array.isArray(q.options)) return '';
    const matches = q.options.filter(o => keySet.has(String(o.key || '').toUpperCase()));
    return matches.map(m => `${m.key}. ${this.cleanOptionText(m.text || '')}`).join('； ');
  }

  /**
   * 提炼题目解析前 88 字作为同屏辨析卡速览摘要。
   */
  _extractTwinAnalysisSnippet(q) {
    if (!q || !q.analysis) return '';
    const plain = String(q.analysis).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!plain) return '';
    return plain.length > 88 ? plain.slice(0, 86) + '…' : plain;
  }

  renderTwinCardHtml(q1, q2, opts = {}) {
    const view1 = this.getQuestionDisplayView(q1);
    const ans1Display = view1.displayAnswer || q1.answer;
    const optText1 = this.getOptionFullText(q1, q1.answer, view1);
    const optText2 = this.getOptionFullText(q2, q2.answer);
    const diff = this.diffStemTexts(q1.question, q2.question);

    const twins = Array.isArray(opts.twins) && opts.twins.length ? opts.twins : [q2];
    const activeIdx = Math.max(0, Math.min(twins.length - 1, Number(opts.activeIdx) || 0));
    const quizState = opts.quizState || null;
    const isQuizOpen = Boolean(quizState && quizState.open);
    const isQuizAnswered = Boolean(isQuizOpen && quizState.selected);

    const ans1Norm = this.normalizeAnswerKeys(this.resolveCanonicalAnswerKeys(q1) || q1.answer);
    const ans2Norm = this.normalizeAnswerKeys(this.resolveCanonicalAnswerKeys(q2) || q2.answer);
    const isAnswerFlipped = Boolean((ans1Norm && ans2Norm && ans1Norm !== ans2Norm) || (optText1 && optText2 && optText1 !== optText2));
    const trapBadgeHtml = isAnswerFlipped
      ? '<span class="twin-trap-badge is-flip">⚠️ 一字之差 · 答案反转</span>'
      : '<span class="twin-trap-badge is-same">🔁 同源考点 · 换壳考法</span>';

    const switchTabsHtml = twins.length > 1
      ? `<div class="twin-switch-tabs" role="tablist" aria-label="切换易混对比题">
          ${twins.map((tq, idx) => `<button type="button" class="twin-switch-tab${idx === activeIdx ? ' active' : ''}" data-twin-idx="${idx}" title="查看第 ${idx + 1} 道姐妹对比题">对比 ${idx + 1}/${twins.length}</button>`).join('')}
        </div>`
      : '';

    let focusBarHtml = '';
    const pairs = Array.isArray(diff.pairs) && diff.pairs.length
      ? diff.pairs
      : (diff.focusA && diff.focusB ? [{ a: diff.focusA, b: diff.focusB }] : []);
    if (pairs.length) {
      const pairsHtml = pairs.map(pr => `
        <span class="twin-focus-pair">
          <span class="focus-pill cur">本题 [<strong>${this.escapeHtml(pr.a)}</strong>]</span>
          <span class="focus-vs-text">⇄</span>
          <span class="focus-pill tgt">孪生 [<strong>${this.escapeHtml(pr.b)}</strong>]</span>
        </span>
      `).join('');
      focusBarHtml = `
        <div class="twin-diff-focus-bar">
          <span class="twin-focus-tag">🔑 核心考点辨析：</span>
          ${pairsHtml}
          <span class="focus-ans-pair">（答案 <b class="ans">${this.escapeHtml(ans1Display)}</b> vs <b class="ans">${isQuizOpen && !isQuizAnswered ? '?' : this.escapeHtml(q2.answer)}</b>）</span>
          ${trapBadgeHtml}
        </div>
      `;
    } else {
      focusBarHtml = `
        <div class="twin-diff-focus-bar">
          <span class="twin-focus-tag">🔑 考点对照：</span>
          ${trapBadgeHtml}
        </div>
      `;
    }

    const ana1 = this._extractTwinAnalysisSnippet(q1);
    const ana2 = this._extractTwinAnalysisSnippet(q2);

    // 同屏秒测区：点开后遮罩孪生题答案，就地点击选项校验，破除思维定势
    let tgtBodyHtml = '';
    if (isQuizOpen && Array.isArray(q2.options) && q2.options.length > 0) {
      const tgtAnsSet = this.extractAnswerKeySet(this.resolveCanonicalAnswerKeys(q2) || q2.answer);
      const optsHtml = q2.options.map(o => {
        const k = String(o.key || '').toUpperCase();
        const plainOpt = this.cleanOptionText(o.text || '');
        let cls = 'twin-qq-opt';
        if (isQuizAnswered) {
          if (k === quizState.selected) {
            cls += quizState.isCorrect ? ' is-correct' : ' is-wrong';
          } else if (tgtAnsSet.has(k)) {
            cls += ' is-correct';
          }
        }
        return `<button type="button" class="${cls}" data-qq-key="${this.escapeHtml(k)}" ${isQuizAnswered ? 'disabled' : ''}><b>${this.escapeHtml(k)}.</b> <span>${this.escapeHtml(plainOpt)}</span></button>`;
      }).join('');
      const verdictHtml = isQuizAnswered
        ? `<div class="twin-qq-verdict ${quizState.isCorrect ? 'ok' : 'bad'}">${quizState.isCorrect ? '✅ 辨析过关！未受思维定势干扰' : `❌ 易混中招，本题正解为 ${this.escapeHtml(q2.answer)}`}</div>`
        : '<div class="twin-qq-tip">⚡ 同屏秒测：请直接点选孪生题正确答案（暂隐答案防剧透）</div>';
      tgtBodyHtml = `
        <div class="twin-quick-quiz-box">
          ${verdictHtml}
          <div class="twin-qq-opts">${optsHtml}</div>
          ${isQuizAnswered && ana2 ? `<div class="twin-mini-analysis"><span class="ana-label">解析:</span> ${this.escapeHtml(ana2)}</div>` : ''}
        </div>
      `;
    } else {
      tgtBodyHtml = `
        ${optText2 ? `<div class="twin-mini-option"><span class="opt-label">选项:</span> ${this.escapeHtml(optText2)}</div>` : ''}
        ${ana2 ? `<div class="twin-mini-analysis"><span class="ana-label">解析:</span> ${this.escapeHtml(ana2)}</div>` : ''}
      `;
    }

    return `
      <div class="twin-embedded-box" id="twin-embedded-box">
        <div class="twin-embedded-header">
          <div class="twin-embedded-title">
            <span class="twin-pill-tag">👯 易混辨析</span>
            <span class="twin-pill-sub">孪生易混题同屏对比 · 警惕思维定势</span>
            ${switchTabsHtml}
          </div>
          <button type="button" class="twin-mini-toggle-btn" id="twin-toggle-collapse-btn" title="收起易混辨析对比">
            <span>收起</span>
            <svg class="ic" aria-hidden="true"><use href="#i-chevron-up"></use></svg>
          </button>
        </div>

        <div class="twin-embedded-body" id="twin-embedded-body">
          ${focusBarHtml}

          <div class="twin-compact-grid">
            <div class="twin-mini-card cur">
              <div class="twin-mini-card-head">
                <span class="mini-tag cur">本题</span>
                <span class="mini-ans-badge">正确项: <strong>${this.escapeHtml(ans1Display)}</strong></span>
              </div>
              <div class="twin-mini-stem">${diff.stem1}</div>
              ${optText1 ? `<div class="twin-mini-option"><span class="opt-label">选项:</span> ${this.escapeHtml(optText1)}</div>` : ''}
              ${ana1 ? `<div class="twin-mini-analysis"><span class="ana-label">解析:</span> ${this.escapeHtml(ana1)}</div>` : ''}
            </div>

            <div class="twin-mini-vs">
              <span class="mini-vs-badge">VS</span>
            </div>

            <div class="twin-mini-card tgt">
              <div class="twin-mini-card-head">
                <span class="mini-tag tgt">孪生易混题${twins.length > 1 ? ` (${activeIdx + 1}/${twins.length})` : ''}</span>
                <span class="mini-ans-badge">${isQuizOpen && !isQuizAnswered ? '秒测盲答中' : `正确项: <strong>${this.escapeHtml(q2.answer)}</strong>`}</span>
              </div>
              <div class="twin-mini-stem">${diff.stem2}</div>
              ${tgtBodyHtml}
              <div class="twin-mini-actions">
                ${Array.isArray(q2.options) && q2.options.length ? `<button type="button" class="twin-mini-action-btn twin-quick-quiz-btn${isQuizOpen ? ' active' : ''}" title="在当前辨析卡内直接盲测这道易混题">${isQuizOpen ? '👁 收起秒测' : '⚡ 同屏秒测'}</button>` : ''}
                <button type="button" class="twin-mini-action-btn twin-save-note-btn" title="把这组易混差异口诀记入本题笔记">📝 记入笔记</button>
                <button type="button" class="twin-mini-jump-btn" data-twin-id="${this.escapeHtml(q2.id)}" title="立即定位到这道易混题检验作答">
                  <svg class="ic" aria-hidden="true"><use href="#i-target"></use></svg>
                  <span>去做这道对比题 ➔</span>
                </button>
              </div>
            </div>
          </div>

          <div class="twin-mini-tip">
            💡 <b>辨析要点</b>：考题往往一字之差（如进排气、正负、升降），答案截然相反，请格外警惕高亮关键词！
          </div>
        </div>
      </div>
    `;
  }

  /**
   * 同步“易混辨析”按需切换按钮的文字、姐妹题数与答错醒目角标态。
   */
  syncTwinToggleButton(hasTwin) {
    const btn = this.dom && this.dom.toggleTwinBtn;
    if (!btn) return;
    if (!hasTwin) {
      btn.style.display = 'none';
      btn.classList.remove('active', 'has-twin-alert');
      btn.setAttribute('aria-expanded', 'false');
      return;
    }
    btn.style.display = 'inline-flex';
    const expanded = Boolean(this._twinExpanded);
    const pair = this._currentTwinPair;
    const twinCount = (pair && Array.isArray(pair.twins)) ? pair.twins.length : 1;
    let isWrongAlert = false;
    if (pair && pair.q && typeof this.getCurrentBankAnswers === 'function') {
      const ans = this.getCurrentBankAnswers();
      const rec = ans && ans[pair.q.id];
      isWrongAlert = Boolean(rec && rec.answered && !rec.isCorrect);
    }
    btn.classList.toggle('active', expanded);
    btn.classList.toggle('has-twin-alert', !expanded && isWrongAlert);
    btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    const span = btn.querySelector('span');
    if (span) {
      span.textContent = expanded
        ? '收起辨析'
        : (twinCount > 1 ? `易混辨析 (${twinCount})` : '易混辨析');
    }
  }

  /**
   * 将当前孪生题对比要点一键追加写入本题个人笔记并即时落盘。
   */
  saveTwinComparisonToNote() {
    const pair = this._currentTwinPair;
    if (!pair || !pair.q || !pair.twinQ) return;
    const { q, twinQ } = pair;
    const diff = this.diffStemTexts(q.question, twinQ.question);
    const view1 = this.getQuestionDisplayView(q);
    const ans1 = view1.displayAnswer || q.answer || '';
    const opt1 = this.getOptionFullText(q, q.answer, view1);
    const opt2 = this.getOptionFullText(twinQ, twinQ.answer);
    const pairs = Array.isArray(diff.pairs) && diff.pairs.length
      ? diff.pairs.map(p => `[${p.a}] vs [${p.b}]`).join('、')
      : '相似题干对比';
    const snippet = [
      `【孪生易混辨析】关键词：${pairs}`,
      `• 本题正解：${ans1}${opt1 ? '（' + opt1 + '）' : ''}`,
      `• 易混题(#${twinQ.id})正解：${twinQ.answer || ''}${opt2 ? '（' + opt2 + '）' : ''}`
    ].join('\n');

    const existing = typeof this.getQuestionNote === 'function' ? this.getQuestionNote(q.id) : null;
    const prevText = existing && existing.text ? String(existing.text).trim() : '';
    if (prevText && prevText.includes(`易混题(#${twinQ.id})`)) {
      this.showToast('本题笔记已包含该孪生辨析要点');
      return;
    }
    const nextText = prevText ? `${prevText}\n\n${snippet}` : snippet;
    if (typeof this.saveNoteFromInline === 'function') {
      this.saveNoteFromInline(q.id, nextText, { silent: true, rerender: true });
      this.showToast('已将孪生辨析要点写入本题笔记 📝');
    }
  }

  /**
   * 按需展开或收起当前题的易混辨析卡片（默认隐藏，点击时渲染并展开）。
   */
  toggleResultTwinPanel(forceState) {
    if (!this._currentTwinPair || !this.dom.resultTwinWrap) return;
    const next = typeof forceState === 'boolean' ? forceState : !this._twinExpanded;
    this._twinExpanded = next;
    this.syncPracticeReadingDesk();
    this.syncTwinToggleButton(true);

    if (!next) {
      this.dom.resultTwinWrap.innerHTML = '';
      this.dom.resultTwinWrap.style.display = 'none';
      return;
    }

    const pair = this._currentTwinPair;
    const twins = Array.isArray(pair.twins) && pair.twins.length ? pair.twins : [pair.twinQ];
    const activeIdx = Math.max(0, Math.min(twins.length - 1, Number(pair.activeIdx) || 0));
    const activeTwinQ = twins[activeIdx] || pair.twinQ;
    pair.twinQ = activeTwinQ;
    pair.activeIdx = activeIdx;

    this.dom.resultTwinWrap.innerHTML = this.renderTwinCardHtml(pair.q, activeTwinQ, {
      twins,
      activeIdx,
      quizState: pair.quizState || null
    });
    this.dom.resultTwinWrap.style.display = 'block';

    // 绑定卡片内收起按钮
    const collapseBtn = this.dom.resultTwinWrap.querySelector('#twin-toggle-collapse-btn');
    if (collapseBtn) {
      collapseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleResultTwinPanel(false);
      });
    }

    // 绑定多孪生题切换胶囊
    const switchTabs = this.dom.resultTwinWrap.querySelectorAll ? this.dom.resultTwinWrap.querySelectorAll('.twin-switch-tab') : [];
    switchTabs.forEach(tab => {
      tab.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextIdx = parseInt(tab.dataset.twinIdx, 10);
        if (!isNaN(nextIdx) && nextIdx >= 0 && nextIdx < twins.length) {
          pair.activeIdx = nextIdx;
          pair.twinQ = twins[nextIdx];
          pair.quizState = null;
          this.toggleResultTwinPanel(true);
        }
      });
    });

    // 绑定同屏秒测开关与选项作答
    const qqBtn = this.dom.resultTwinWrap.querySelector('.twin-quick-quiz-btn');
    if (qqBtn) {
      qqBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const wasOpen = Boolean(pair.quizState && pair.quizState.open);
        pair.quizState = wasOpen ? null : { open: true, selected: null, isCorrect: null };
        this.toggleResultTwinPanel(true);
      });
    }
    const qqOpts = this.dom.resultTwinWrap.querySelectorAll ? this.dom.resultTwinWrap.querySelectorAll('.twin-qq-opt') : [];
    qqOpts.forEach(optBtn => {
      optBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!pair.quizState || pair.quizState.selected) return;
        const pickedKey = String(optBtn.dataset.qqKey || '').toUpperCase();
        const ansKey = this.normalizeAnswerKeys(this.resolveCanonicalAnswerKeys(activeTwinQ) || activeTwinQ.answer);
        pair.quizState.selected = pickedKey;
        pair.quizState.isCorrect = Boolean(pickedKey && ansKey && pickedKey === ansKey);
        this.toggleResultTwinPanel(true);
      });
    });

    // 绑定一键写入辨析笔记
    const saveNoteBtn = this.dom.resultTwinWrap.querySelector('.twin-save-note-btn');
    if (saveNoteBtn) {
      saveNoteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.saveTwinComparisonToNote();
      });
    }

    // 绑定跳转做对比题事件
    const jumpBtn = this.dom.resultTwinWrap.querySelector('.twin-mini-jump-btn');
    if (jumpBtn) {
      jumpBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const tid = jumpBtn.dataset.twinId;
        this.jumpToQuestionById(tid);
      });
    }
  }

  // 解析区初始化易混辨析状态：默认折叠隐藏，仅在匹配到孪生题时显示顶部触发按钮
  renderResultBannerTwin(q, opts = null) {
    if (!this.dom.resultTwinWrap) return;
    const bank = this.getCurrentBank();
    const qKey = q ? `${this.currentBankId}_${q.id}` : null;
    if (qKey !== this._currentRenderedTwinQKey) {
      this._twinExpanded = false;
      this._currentRenderedTwinQKey = qKey;
    }
    // 大题库首次未建孪生索引时，将 O(N) 建索引延后到反馈帧绘制之后，避免点击答题瞬间卡顿
    if (
      q && bank && Array.isArray(bank.questions) && bank.questions.length > 300 &&
      !(bank._twinIndex && bank._twinIndex.questionsRef === bank.questions && bank._twinIndex.len === bank.questions.length) &&
      !(opts && opts.syncIndex) &&
      typeof requestAnimationFrame === 'function' && typeof document !== 'undefined' && !document.hidden
    ) {
      this._currentTwinPair = null;
      this._twinExpanded = false;
      this.syncTwinToggleButton(false);
      this.dom.resultTwinWrap.innerHTML = '';
      this.dom.resultTwinWrap.style.display = 'none';
      const seq = (this._twinAsyncSeq = (this._twinAsyncSeq || 0) + 1);
      setTimeout(() => {
        if (this._twinAsyncSeq !== seq || this.getCurrentQuestion() !== q) return;
        this.renderResultBannerTwin(q, { syncIndex: true });
      }, 16);
      return;
    }
    const twins = q ? this.findTwinQuestions(q, bank, 3) : [];
    const twinQ = twins.length ? twins[0] : null;
    if (!twinQ) {
      this._currentTwinPair = null;
      this._twinExpanded = false;
      this.syncTwinToggleButton(false);
      this.dom.resultTwinWrap.innerHTML = '';
      this.dom.resultTwinWrap.style.display = 'none';
      return;
    }
    const prevPair = this._currentTwinPair;
    const keepIdx = (prevPair && prevPair.q && q && String(prevPair.q.id) === String(q.id) && Number(prevPair.activeIdx) < twins.length)
      ? Number(prevPair.activeIdx)
      : 0;
    const keepQuiz = (prevPair && prevPair.q && q && String(prevPair.q.id) === String(q.id) && prevPair.activeIdx === keepIdx)
      ? prevPair.quizState
      : null;
    this._currentTwinPair = {
      q,
      twinQ: twins[keepIdx] || twinQ,
      twins,
      activeIdx: keepIdx,
      quizState: keepQuiz
    };
    this.toggleResultTwinPanel(Boolean(this._twinExpanded));
  }

  jumpToQuestionById(targetId) {
    if (targetId == null || this.examSession) return;
    const bank = this.getCurrentBank();
    if (!bank) return;

    if (!bank.questions.some(q => String(q.id) === String(targetId))) return;
    this.pushPracticeVisit(bank.id, targetId);
    // 主动跨题跳转前清除隐形抽测与临时状态，确保目标题立即渲染
    this.clearStealthState();
    this.multiTempSelection = [];
    this._twinExpanded = false;

    // 1. 若目标题已在当前练习列表中，直接切至对应题号
    const idxInCurrent = this.currentList.findIndex(item => String(item.id) === String(targetId));
    if (idxInCurrent !== -1) {
      this.currentIndex = idxInCurrent;
      this.saveLastState();
      this.resetCardScroll();
      this.renderCurrentQuestion();
      this.updateCompactProgress();
      this.closeBankDrawer();
      this.closeSheetFullscreen();
      this.showToast(`已切换至目标题 (第 ${idxInCurrent + 1} 题)`);
      this.resetCardScroll();
      return;
    }

    // 2. 若在错题/特定章节中不存在，切换到全库范围并定位
    this.currentChapterId = 'all';
    this.currentSectionId = null;
    this.filterMode = 'all';
    this.currentPlaylistId = null;
    this.applyScopeAndRender(false, { freshScope: true });

    const newIdx = this.currentList.findIndex(item => String(item.id) === String(targetId));
    if (newIdx !== -1) {
      this.currentIndex = newIdx;
      this.saveLastState();
      this.resetCardScroll();
      this.renderCurrentQuestion();
      this.updateCompactProgress();
      this.closeBankDrawer();
      this.closeSheetFullscreen();
      this.showToast(`已为您跨范围切换至目标题 (第 ${newIdx + 1} 题)`);
      this.resetCardScroll();
    }
  }

