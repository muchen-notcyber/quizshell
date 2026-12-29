// [分片→app.js] 题库延迟读取与每日学习统计、跨设备累计合并｜只改分片；改完 npm run build:app
// 加载回调可能替换整张表，因此读取时重新获取当前引用。
function bankRecord(readMap, bankId, load) {
  const has = () => Object.prototype.hasOwnProperty.call(readMap(), bankId);
  if (!has() && bankId != null && bankId !== '') load(bankId);
  const map = readMap();
  if (!has()) Object.defineProperty(map, bankId, {
    value: {}, enumerable: true, configurable: true, writable: true
  });
  return map[bankId];
}

const DailyLearningStats = Object.freeze({
  record(map, key, source, isCorrect) {
    let rec = map[key];
    if (!rec?.sources) {
      const legacy = this.sanitizeDailyStatCounts(rec);
      rec = map[key] = { ...legacy, legacy, sources: Object.create(null) };
    }
    const counts = rec.sources[source] || (rec.sources[source] = { a: 0, c: 0 });
    counts.a += 1;
    rec.a += 1;
    if (isCorrect) {
      counts.c += 1;
      rec.c += 1;
    }
  },

  calcStreak(map, dailyGoal, today = new Date()) {
    const goal = Number(dailyGoal) || 0;
    const keyOf = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    const has = (k) => {
      const r = map[k];
      if (!r || !(r.a > 0)) return false;
      return goal > 0 ? r.a >= goal : true;
    };
    const cur = new Date(today);
    if (!has(keyOf(cur))) cur.setDate(cur.getDate() - 1);
    let streak = 0;
    while (has(keyOf(cur)) && streak < 3650) {
      streak++;
      cur.setDate(cur.getDate() - 1);
    }
    return streak;
  },

  sanitizeDailyStatCounts(record, allowLegacyRemainder = false) {
    const count = value => {
      const number = Number(value);
      return Number.isFinite(number) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(number))) : 0;
    };
    const a = count(record?.a);
    const c = count(record?.c);
    return { a, c: allowLegacyRemainder ? c : Math.min(a, c) };
  },

  dailyStatWithSources(legacy, sources) {
    const total = { ...legacy };
    Object.values(sources).forEach(counts => {
      total.a += counts.a;
      total.c += counts.c;
    });
    return { ...this.sanitizeDailyStatCounts(total), legacy, sources };
  },

  sanitizeDailyStats(obj) {
    const out = {};
    Object.keys(obj || {}).forEach(k => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return;
      const r = obj[k];
      const sources = Object.create(null);
      Object.keys(r?.sources || {}).forEach(id => {
        if (!/^session-[a-z0-9-]{1,64}$/.test(id)) return;
        const counts = this.sanitizeDailyStatCounts(r.sources[id]);
        if (counts.a) sources[id] = counts;
      });
      const record = Object.keys(sources).length
        ? this.dailyStatWithSources(this.sanitizeDailyStatCounts(r.legacy, true), sources)
        : this.sanitizeDailyStatCounts(r);
      if (record.a) out[k] = record;
    });
    return out;
  },

  mergeDailyStats(local, remote) {
    const result = this.sanitizeDailyStats(local);
    const maxCounts = (left, right) => ({ a: Math.max(left.a, right.a), c: Math.max(left.c, right.c) });
    Object.entries(this.sanitizeDailyStats(remote)).forEach(([day, incoming]) => {
      const current = result[day];
      if (!current) {
        result[day] = incoming;
      } else if (current.sources && incoming.sources) {
        const sources = current.sources;
        Object.entries(incoming.sources).forEach(([id, counts]) => {
          sources[id] = sources[id] ? maxCounts(sources[id], counts) : counts;
        });
        result[day] = this.dailyStatWithSources(maxCounts(current.legacy, incoming.legacy), sources);
      } else if (current.sources || incoming.sources) {
        const detail = current.sources ? current : incoming;
        const aggregate = current.sources ? incoming : current;
        // An old client may have received these answers already. Keep only
        // the excess above the detailed total as unidentified history.
        const legacy = {
          a: detail.legacy.a + Math.max(0, aggregate.a - detail.a),
          c: detail.legacy.c + Math.max(0, aggregate.c - detail.c)
        };
        result[day] = this.dailyStatWithSources(legacy, detail.sources);
      } else {
        result[day] = maxCounts(current, incoming);
      }
    });
    return result;
  }
});
