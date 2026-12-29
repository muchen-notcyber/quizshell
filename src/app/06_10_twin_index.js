// [分片→app.js] 易混题匹配与按题库隔离的弱引用索引｜只改分片；改完 npm run build:app
class TwinQuestionIndex extends Map {
  constructor(opposites) {
    super();
    this.opposites = opposites;
    this.clear();
  }

  clear() {
    super.clear();
    this.activeIndex = null;
    this.indexes = new WeakMap();
  }

  hasIndex(bank) {
    const index = this.indexes.get(bank);
    return !!index && index.questionsRef === bank.questions && index.len === bank.questions.length;
  }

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
      const stopWords = this.stopWords || (this.stopWords = new Set([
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
    const idx = this.indexes.get(bank);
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
    this.indexes.set(bank, { questionsRef: qs, len: qs.length, entries, byId });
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
    const entries = this._getOrBuildTwinIndex(bank);
    // Map 仅保存当前题库的匹配结果。切换题库时释放旧结果，弱索引仍可复用。
    const index = this.indexes.get(bank);
    if (this.activeIndex !== index) {
      super.clear();
      this.activeIndex = index;
    }
    const { byId } = index;
    const listCacheKey = JSON.stringify([String(currentQ.id), maxCount]);
    if (this.has(listCacheKey)) return this.get(listCacheKey);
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
      this.set(listCacheKey, picked);
      return picked;
    }

    // 2. 预处理全库索引 + 数学上界剪枝（与全量评分公式严格等价）
    const entryA = (byId && byId.get(idA)) || this._buildTwinEntry(currentQ);
    const stemA = entryA.stem;
    if (stemA.length < 4 || !entryA.charSet) {
      this.set(listCacheKey, picked);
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
    for (let j = 0; j < this.opposites.length; j++) {
      const [w1, w2] = this.opposites[j];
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
    this.set(listCacheKey, picked);
    return picked;
  }
}
