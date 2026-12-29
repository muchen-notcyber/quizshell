// [分片→app.js] 生词数据读写、SRS 到期与复习队列、标签/星级、拼写校验、例句与增强信息｜只改分片；改完 npm run build:app
QuizFeatures.define(class VocabData {
  // ================= 📖 轮机英语生词本数据管理 =================
  loadUserVocab() {
    try {
      let parsed = null;
      if (window.ShellUserStore && typeof window.ShellUserStore.getSync === 'function') {
        const mem = window.ShellUserStore.getSync('vocab:' + this.currentBankId, null);
        if (Array.isArray(mem)) parsed = mem;
      }
      if (!parsed) {
        const data = safeStorage.get('quiz_user_vocab_' + this.currentBankId);
        if (data) parsed = JSON.parse(data);
      }
      if (Array.isArray(parsed)) {
        // 旧版本数据迁移：补齐 SRS/标签/星级字段（保存发生在下一次操作时，不在加载期写盘）
        return parsed.map(item => this.normalizeVocabItem(item)).filter(Boolean);
      }
    } catch (e) {
      console.warn('加载生词本失败:', e);
    }
    return [];
  }

  // 生词条规范：老词条缺省 SRS/标签/星级字段时补默认值
  normalizeVocabItem(item) {
    if (!item || typeof item !== 'object' || !item.word) return null;
    if (typeof item.meaning !== 'string') item.meaning = '';
    if (typeof item.mastered !== 'boolean') item.mastered = false;
    if (!Number.isFinite(item.addTime)) item.addTime = Date.now();
    if (!Number.isFinite(item.reviewCount)) item.reviewCount = 0;
    if (!Array.isArray(item.tags)) item.tags = [];
    if (item.stars !== 1 && item.stars !== 2) item.stars = 0;
    if (!item.srs || typeof item.srs !== 'object') {
      item.srs = { due: 0, interval: 0, ease: 2.5, reps: 0, lapses: 0, lastReview: 0 };
    } else {
      const s = item.srs;
      s.due = Number.isFinite(s.due) ? s.due : 0;
      s.interval = Number.isFinite(s.interval) ? s.interval : 0;
      s.ease = Number.isFinite(s.ease) && s.ease >= 1.3 ? s.ease : 2.5;
      s.reps = Number.isFinite(s.reps) ? s.reps : 0;
      s.lapses = Number.isFinite(s.lapses) ? s.lapses : 0;
      s.lastReview = Number.isFinite(s.lastReview) ? s.lastReview : 0;
    }
    return item;
  }

  // 只约束本机接收旧记录，不导出到同步包。只记录显式移除，不把缺失或历史裁剪当删除。
  localRemovals(kind, bankId) {
    const data = safeStorage.getJSON('quiz_removed_' + kind + '_v1_' + bankId, {});
    return new Map(Object.entries(data || {}).filter(([,time]) => Number.isFinite(time) && time > 0));
  }

  restoreLocalRemovals(kind, bankId, ids) {
    const marks = this.localRemovals(kind, bankId);
    if (!marks.size) return;
    const size = marks.size;
    for (const id of ids) marks.delete(id);
    if (marks.size === size) return;
    const key = 'quiz_removed_' + kind + '_v1_' + bankId;
    if (marks.size) safeStorage.set(key, JSON.stringify(Object.fromEntries(marks)));
    else safeStorage.remove(key);
  }

  markLocalRemovals(kind, bankId, ids, addedAt = new Map()) {
    const key = 'quiz_removed_' + kind + '_v1_' + bankId;
    const marks = this.localRemovals(kind, bankId);
    const previous = new Map();
    const now = Date.now();
    for (const id of new Set(ids)) {
      previous.set(id, marks.get(id));
      // 另一台设备时钟可能走快，至少覆盖本次确实移除的版本。
      marks.set(id, Math.max(now, (marks.get(id) || 0) + 1, addedAt.get(id) || 0));
    }
    if (safeStorage.set(key, JSON.stringify(Object.fromEntries(marks))) === false) return null;
    // 只撤销本次标记，保留其间发生的其他删除。
    return (restored = previous.keys()) => {
      const current = this.localRemovals(kind, bankId);
      for (const id of restored) {
        if (current.get(id) !== marks.get(id)) continue;
        if (previous.has(id) && previous.get(id)) current.set(id, previous.get(id));
        else current.delete(id);
      }
      if (current.size) safeStorage.set(key, JSON.stringify(Object.fromEntries(current)));
      else safeStorage.remove(key);
    };
  }

  saveUserVocab() {
    let saved;
    try {
      if (window.ShellUserStore && typeof window.ShellUserStore.set === 'function') {
        saved = window.ShellUserStore.set('vocab:' + this.currentBankId, this.userVocabList || [], 'quiz_user_vocab_' + this.currentBankId);
      } else {
        saved = safeStorage.set('quiz_user_vocab_' + this.currentBankId, JSON.stringify(this.userVocabList));
      }
    } catch (e) {
      saved = false;
      console.warn('保存生词本失败:', e);
    }
    this._vocabWordSet = null;
    this.updateVocabBadge();
    return saved;
  }

  updateVocabBadge() {
    const count = this.userVocabList ? this.userVocabList.length : 0;
    if (this.dom.drawerVocabBadge) {
      this.dom.drawerVocabBadge.textContent = `${count} 词`;
    }
    if (this.dom.headerVocabBadge) {
      this.dom.headerVocabBadge.textContent = `${count} 词`;
    }
    if (this.dom.vocabTotalPill) {
      this.dom.vocabTotalPill.textContent = `${count} 词`;
    }
    if (this.dom.vocabMyCount) {
      this.dom.vocabMyCount.textContent = count;
    }
  }

  /**
   * 判断单词是否已加入当前生词本（惰性 Set 缓存，O(1) 查询）。
   * @param {string} word 待检查英文单词或词组
   * @returns {boolean}
   */
  isWordInVocab(word) {
    if (!word || !this.userVocabList) return false;
    const target = word.trim().toLowerCase();
    const list = this.userVocabList;
    if (!this._vocabWordSet || this._vocabWordSetRef !== list || this._vocabWordSetLen !== list.length) {
      const set = new Set();
      for (let i = 0; i < list.length; i++) {
        const w = list[i] && list[i].word;
        if (w) set.add(String(w).trim().toLowerCase());
      }
      this._vocabWordSet = set;
      this._vocabWordSetRef = list;
      this._vocabWordSetLen = list.length;
    }
    return this._vocabWordSet.has(target);
  }

  addWordToVocab(word, meaning = '', sourceQuestionId = null) {
    if (!word) return false;
    const cleanWord = word.trim();
    if (!cleanWord) return false;
    const existing=this.userVocabList?.find(v=>v.word.trim().toLowerCase()===cleanWord.toLowerCase());
    const q=sourceQuestionId!=null && this.getCurrentBank()?.questions?.find(q=>String(q.id)===String(sourceQuestionId));
    const contexts=q?[this.wordContext(q,cleanWord,meaning)]:[];
    if (existing) {
      existing.contexts=this.mergeWordContexts(existing.contexts,contexts);
      this.saveUserVocab();
      return false;
    }

    const item = {
      contexts, word: cleanWord,
      meaning: (meaning || '').trim(),
      mastered: false,
      addTime: Math.max(Date.now(), (this.localRemovals('vocab', this.currentBankId).get(cleanWord.toLowerCase()) || 0) + 1),
      reviewCount: 0,
      sourceQuestionId: sourceQuestionId || null
    };
    this.normalizeVocabItem(item);
    // 自动分类：按关键词打系统标签 + 按真题考频定星级（用户可随时改）
    const sug = this.suggestVocabMeta(cleanWord, item.meaning);
    item.tags = sug.tags;
    item.stars = sug.stars;
    this.userVocabList.unshift(item);
    this.saveUserVocab();
    this.emit('vocab:added', { app: this, item, word: cleanWord, meaning: item.meaning, sourceQuestionId });
    return true;
  }

  removeWordFromVocab(word) {
    return !!word && !!this.removeVocabWords([word], false);
  }

  // ================= 🧠 生词本 SRS 记忆调度（简化 SM-2） =================
  // 记住了：间隔 1天 → 3天 → 7天 → 间隔×ease（上限1年）
  // 需强化：间隔清零、10 分钟后重新到期，ease 下降；两次以上进入"顽固词"
  scheduleVocabReview(item, result) {
    if (!item) return;
    const now = Date.now();
    if (!item.srs) this.normalizeVocabItem(item);
    const s = item.srs;
    s.lastReview = now;
    item.reviewCount = (item.reviewCount || 0) + 1;
    if (result === 'again') {
      s.lapses += 1;
      s.reps = 0;
      s.interval = 0;
      s.ease = Math.max(1.3, Math.round((s.ease - 0.2) * 100) / 100);
      s.due = now + 10 * 60 * 1000;
    } else {
      s.reps += 1;
      if (s.reps === 1) s.interval = 1;
      else if (s.reps === 2) s.interval = 3;
      else if (s.reps === 3) s.interval = 7;
      else s.interval = Math.min(365, Math.max(1, Math.round((s.interval || 1) * (s.ease || 2.5))));
      s.due = now + s.interval * 24 * 60 * 60 * 1000;
    }
  }

  isVocabDue(item) {
    return !!(item && item.srs && item.srs.due > 0 && item.srs.due <= Date.now());
  }

  // 到期复习数（卡片页"今日到期"角标）
  getVocabDueCount() {
    return (this.userVocabList || []).filter(item => this.isVocabDue(item)).length;
  }

  // 复习排序：0=已到期 → 1=新词(从未复习) → 2=已安排未来复习
  vocabReviewRank(item, now) {
    if (!item.srs) return 1;
    if (item.srs.due > 0 && item.srs.due <= now) return 0;
    return item.srs.reps > 0 ? 2 : 1;
  }

  // 复习队列：到期优先（先到先复习），新词按顽固度，未来复习殿后
  buildVocabReciteQueue() {
    const now = Date.now();
    const arr = (this.userVocabList || []).slice();
    arr.sort((a, b) => {
      const ra = this.vocabReviewRank(a, now);
      const rb = this.vocabReviewRank(b, now);
      if (ra !== rb) return ra - rb;
      if (ra === 0) return ((a.srs && a.srs.due) || 0) - ((b.srs && b.srs.due) || 0);
      if (ra === 1) {
        const ld = ((b.srs && b.srs.lapses) || 0) - ((a.srs && a.srs.lapses) || 0);
        if (ld !== 0) return ld;
        return (a.addTime || 0) - (b.addTime || 0);
      }
      return ((a.srs && a.srs.due) || 0) - ((b.srs && b.srs.due) || 0);
    });
    return arr.map(item => item.word);
  }

  // 同步复习队列：保持当前词的位置；队列变化（增删/到期变化）后重算
  refreshVocabReciteQueue() {
    const current = this.vocabReciteQueue[this.vocabRecitePos];
    this.vocabReciteQueue = this.buildVocabReciteQueue();
    if (current) {
      const idx = this.vocabReciteQueue.indexOf(current);
      this.vocabRecitePos = idx >= 0 ? idx : 0;
    }
    if (this.vocabRecitePos >= this.vocabReciteQueue.length) {
      this.vocabRecitePos = Math.max(0, this.vocabReciteQueue.length - 1);
    }
  }

  // ================= 🏷️ 标签 / 星级 / 考频 =================
  static get VOCAB_TAG_PRESETS() { return ['机械系统', '电气系统', '管系与阀门', '安全与应急', '高频考点']; }

  // 词频：该词在当前题库 vocabList 中出现的题目数（懒构建，按题库缓存）
  getVocabWordFreq(word) {
    const bankId = String(this.currentBankId || '');
    if (!this._vocabWordFreq || this._vocabWordFreqBankId !== bankId) {
      const map = new Map();
      const bank = this.getCurrentBank ? this.getCurrentBank() : null;
      ((bank && bank.questions) || []).forEach(q => {
        (q.vocabList || []).forEach(v => {
          const w = String(v.word || '').trim().toLowerCase();
          if (!w) return;
          map.set(w, (map.get(w) || 0) + 1);
        });
      });
      this._vocabWordFreq = map;
      this._vocabWordFreqBankId = bankId;
    }
    return this._vocabWordFreq.get(String(word || '').trim().toLowerCase()) || 0;
  }

  // 收录时自动建议：系统标签（关键词规则）+ 星级（考频：≥5 必背 / ≥2 重要）
  suggestVocabMeta(word, meaning = '') {
    const w = String(word || '').toLowerCase();
    const m = String(meaning || '');
    const has = re => re.test(w) || re.test(m);
    const tags = [];
    if (has(/engine|piston|cylinder|crank|cam|bearing|turbo|compressor|gear|shaft|pump|boiler|cooler|heater|separator|purifier|machin|propeller|steering|winch|windlass|crane|rudder|refriger|condens|evaporat|exchang|泵|缸|轴承|齿轮|轴|机/)) {
      tags.push('机械系统');
    }
    if (has(/electric|generator|alternator|motor|switchboard|batter|transformer|circuit|relay|fuse|cable|voltage|insulat|电|发电机|电动|配电|电路/)) {
      tags.push('电气系统');
    }
    if (has(/valve|pipe|pipeline|piping|flange|strainer|filter|sea chest|bilge|ballast|阀|管|舱底|压载/)) {
      tags.push('管系与阀门');
    }
    if (has(/fire|safety|emergency|lifeboat|life raft|extinguish|alarm|rescue|mustering|消防|安全|应急|救生/)) {
      tags.push('安全与应急');
    }
    const freq = this.getVocabWordFreq(w);
    if (freq >= 5) tags.push('高频考点');
    const stars = freq >= 5 ? 2 : (freq >= 2 ? 1 : 0);
    return { tags: tags.slice(0, 3), stars, freq };
  }

  findVocabItem(word) {
    if (!word || !this.userVocabList) return null;
    const target = String(word).trim().toLowerCase();
    return this.userVocabList.find(item => item.word.toLowerCase() === target) || null;
  }

  // 星级循环：未标 → 核心必背(2) → 了解即可(1) → 未标
  cycleVocabStars(word) {
    const item = this.findVocabItem(word);
    if (!item) return 0;
    item.stars = item.stars === 2 ? 1 : (item.stars === 1 ? 0 : 2);
    this.saveUserVocab();
    return item.stars;
  }

  // 覆盖式设置标签（单词或批量）
  setVocabTags(words, tags) {
    const list = Array.isArray(words) ? words : [words];
    let changed = 0;
    list.forEach(word => {
      const item = this.findVocabItem(word);
      if (!item) return;
      const next = Array.isArray(tags) ? tags.slice(0, 6) : [];
      if (JSON.stringify(next) !== JSON.stringify(item.tags)) changed++;
      item.tags = next;
    });
    if (changed) this.saveUserVocab();
    return changed;
  }

  // ================= 🗑️ 删除与撤销（快照式：绑定 bankId 防跨库撤销串写） =================
  removeVocabWords(words, clearSelection = true) {
    if (!this.userVocabList) return null;
    const set = new Set((Array.isArray(words) ? words : [words]).map(w => String(w).trim().toLowerCase()));
    const entries = [];
    this.userVocabList.forEach((item, index) => {
      if (set.has(item.word.trim().toLowerCase())) entries.push({ item, index });
    });
    if (!entries.length) return null;
    const bankId = this.currentBankId;
    const addedAt = new Map();
    for (const {item} of entries) {
      const key = item.word.trim().toLowerCase();
      const time = Number.isSafeInteger(item.addTime) ? item.addTime : 0;
      addedAt.set(key, Math.max(addedAt.get(key) || 0, time));
    }
    const rollback = this.markLocalRemovals('vocab', bankId, addedAt.keys(), addedAt);
    if (!rollback) {
      this.showToast('无法记录本机移除操作，请清理存储空间后重试');
      return null;
    }
    const before = this.userVocabList;
    const kept = before.filter(item => !set.has(item.word.trim().toLowerCase()));
    this.userVocabList = kept;
    const saved = this.saveUserVocab();
    const fail = () => {
      rollback();
      if (this.currentBankId === bankId && this.userVocabList === kept) {
        const present = new Set(kept.map(v => v.word.trim().toLowerCase()));
        for (const { item, index } of entries) {
          if (!present.has(item.word.trim().toLowerCase())) kept.splice(index, 0, item);
        }
        this._vocabWordSet = null;
        this.updateVocabBadge();
      }
      this.showToast('生词移除未保存，请重试');
    };
    if (saved === false) { fail(); return null; }
    if (saved?.then) saved.then(ok => { if (ok === false) fail(); }, fail);
    if (clearSelection) this.vocabSelected?.clear();
    return { bankId, entries, rollback };
  }

  restoreVocabSnapshot(snapshot) {
    if (!snapshot || !snapshot.entries || !snapshot.entries.length) return false;
    if (snapshot.bankId != null && String(snapshot.bankId) !== String(this.currentBankId)) {
      return false;
    }
    const items = snapshot.entries.slice().sort((a, b) => a.index - b.index);
    if (!Array.isArray(this.userVocabList)) this.userVocabList = [];
    // 不原地修改存储层持有的数组，写入失败时仍有正确的旧值可用。
    const before = this.userVocabList;
    const next = before.slice();
    const present = new Set(before.map(v => v.word.trim().toLowerCase()));
    const restored = [];
    for (const {item, index} of items) {
      const key = item.word.trim().toLowerCase();
      if (present.has(key)) continue;
      present.add(key);
      restored.push(key);
      next.splice(Math.min(index, next.length), 0, item);
    }
    if (!restored.length) return true;
    this.userVocabList = next;
    const finish = ok => {
      if (ok !== false) {
        snapshot.rollback?.(restored);
        return true;
      }
      if (this.userVocabList === next) {
        this.userVocabList = before;
        this._vocabWordSet = null;
        this.updateVocabBadge();
      }
      return false;
    };
    const saved = this.saveUserVocab();
    return saved?.then ? saved.then(finish, () => finish(false)) : finish(saved);
  }

  // 删除并给出可撤销的 Toast（卡片页/列表页/批量移除共用）
  removeVocabWordsWithUndo(words) {
    const snapshot = this.removeVocabWords(words);
    if (!snapshot) return false;
    const names = (Array.isArray(words) ? words : [words]).slice(0, 2).join('、');
    const more = (Array.isArray(words) ? words.length : 1) > 2 ? ' 等' : '';
    const undo = async () => {
      if (snapshot.bankId !== this.currentBankId) {
        this.showToast('已切换题库，无法撤销原题库删除操作', 1800);
        return;
      }
      const ok = await this.restoreVocabSnapshot(snapshot);
      if (snapshot.bankId !== this.currentBankId) return;
      if (!ok) {
        this.showToast('撤销未保存，请清理空间后重试', 5000, {label:'重试',handler:undo});
        return;
      }
      this.showToast('已恢复', 1600);
      if (this.vocabActiveTab === 'list') this.renderVocabListView();
      else if (this.vocabActiveTab === 'card') { this.refreshVocabReciteQueue(); this.renderVocabCardView(); }
    };
    this.showToast(`已从本机移除 ${names}${more}`, 5000, {label:'撤销',handler:undo});
    return true;
  }

  // ================= 📖 内容增强：例句 / 词根 / 图解 =================
  getVocabEnrichment(word) {
    const raw = String(word || '').trim().toLowerCase();
    if (!raw || !window.VOCAB_ENRICH) return null;
    const E = window.VOCAB_ENRICH;
    const entry = this.lookupDictEntry ? this.lookupDictEntry(this.normalizeDictText(raw)) : null;
    const keys = [raw];
    const pushKey = (k) => {
      const s = String(k || '').trim().toLowerCase();
      if (s && !keys.includes(s)) keys.push(s);
    };
    if (E.aliases && E.aliases[raw]) pushKey(E.aliases[raw]);
    if (entry && entry.word) {
      const ew = String(entry.word).trim().toLowerCase();
      pushKey(ew);
      if (E.aliases && E.aliases[ew]) pushKey(E.aliases[ew]);
    }
    let examples = [];
    let roots = null;
    let diagram = null;
    for (const k of keys) {
      if (!examples.length && E.examples && E.examples[k]) examples = E.examples[k];
      if (!roots && E.roots && E.roots[k]) roots = E.roots[k];
      if (!diagram) {
        if (E.images && E.images[k]) {
          diagram = typeof E.images[k] === 'string' ? E.images[k] : (E.images[k].svg || null);
        } else if (E.imageAliases && E.imageAliases[k] && E.images && E.images[E.imageAliases[k]]) {
          const imgObj = E.images[E.imageAliases[k]];
          diagram = typeof imgObj === 'string' ? imgObj : (imgObj.svg || null);
        } else if (E.diagramAlias && E.diagramAlias[k] && E.diagrams && E.diagrams[E.diagramAlias[k]]) {
          diagram = E.diagrams[E.diagramAlias[k]];
        }
      }
    }
    if (!examples.length && !roots && !diagram) return null;
    return { examples, roots, diagram };
  }

  // 真题例句：从当前题库抽含该词的英文题干句 + 中文翻译（懒建索引，按题库缓存）
  findBankExample(word) {
    const bankId = String(this.currentBankId || '');
    const bank = this.getCurrentBank ? this.getCurrentBank() : null;
    if (!bank || !bank.questions) return null;
    if (!this._bankExampleIndex || this._bankExampleBankId !== bankId) {
      const index = new Map();
      bank.questions.forEach((q, qi) => {
        (q.vocabList || []).forEach(v => {
          const w = String(v.word || '').trim().toLowerCase();
          if (!w) return;
          if (!index.has(w)) index.set(w, []);
          if (index.get(w).length < 3) index.get(w).push(qi);
        });
      });
      this._bankExampleIndex = index;
      this._bankExampleBankId = bankId;
    }
    const entry = this.lookupDictEntry ? this.lookupDictEntry(this.normalizeDictText(word)) : null;
    const candidates = [String(word || '').trim().toLowerCase()];
    if (entry && entry.word && entry.word !== candidates[0]) candidates.push(entry.word);
    for (const target of candidates) {
      if (!target || !/^[a-z][a-z' -]*$/.test(target)) continue;
      const qis = this._bankExampleIndex.get(target) || [];
      for (const qi of qis) {
        const q = bank.questions[qi];
        const sent = this.extractSentenceWithWord(q.question, target);
        if (sent) {
          return { en: sent, zh: String(q.translation || '').trim(), ref: q.bianhao || q.id, chapter: q.chapterTitle || '' };
        }
      }
    }
    return null;
  }

  // 从题干 HTML 中抽出包含目标词的那一句（去标签、按句切分）
  extractSentenceWithWord(html, word) {
    const text = String(html || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) return null;
    const sentences = text.match(/[^.!?]+[.!?]+["']?\s*|[^.!?]+$/g) || [text];
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('(^|[^a-z])' + escaped + '([^a-z]|$)', 'i');
    for (const s of sentences) {
      const t = s.trim();
      if (t.length >= 15 && t.length <= 220 && re.test(t)) return t;
    }
    return null;
  }

  // ================= ✍️ 拼写校验辅助 =================
  normalizeSpellingAnswer(s) {
    return String(s || '')
      .trim()
      .toLowerCase()
      .replace(/[''`]/g, "'")
      .replace(/[.,!?;:"]+$/, '')
      .replace(/\s+/g, ' ')
      .replace(/^(to|a|an|the) /, '');
  }

  spellDistance(a, b) {
    a = String(a || '');
    b = String(b || '');
    if (a === b) return 0;
    const m = a.length;
    const n = b.length;
    if (!m || !n) return Math.max(m, n);
    let prev = Array.from({ length: n + 1 }, (_, i) => i);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(
          prev[j] + 1,
          cur[j - 1] + 1,
          prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
      prev = cur;
    }
    return prev[n];
  }

  // 拼写判定：'correct' 完全一致 / 'near' 一处拼写差异(≥5字母, 视为正确并提示) / 'wrong'
  checkVocabSpelling(input, target) {
    const a = this.normalizeSpellingAnswer(input);
    const b = this.normalizeSpellingAnswer(target);
    if (!a || !b) return 'wrong';
    if (a === b) return 'correct';
    const entry = this.lookupDictEntry ? this.lookupDictEntry(this.normalizeDictText(b)) : null;
    if (entry && entry.word && a === this.normalizeSpellingAnswer(entry.word)) return 'correct';
    if (b.length >= 5 && a.length >= 4 && this.spellDistance(a, b) <= 1) return 'near';
    return 'wrong';
  }

  toggleWordMastered(word) {
    if (!word || !this.userVocabList) return;
    const target = word.trim().toLowerCase();
    const item = this.userVocabList.find(i => i.word.toLowerCase() === target);
    if (item) {
      item.mastered = !item.mastered;
      this.saveUserVocab();
    }
  }
}, {
  inputs: 'currentBankId dom vocabActiveTab vocabSelected',
  state: '_bankExampleBankId _bankExampleIndex _vocabWordFreq _vocabWordFreqBankId _vocabWordSet' + ' ' +
    '_vocabWordSetLen _vocabWordSetRef userVocabList vocabRecitePos vocabReciteQueue',
  elements: 'drawerVocabBadge headerVocabBadge vocabMyCount vocabTotalPill',
  services: 'emit getCurrentBank lookupDictEntry mergeWordContexts normalizeDictText renderVocabCardView' + ' ' +
    'renderVocabListView showToast wordContext'
});
