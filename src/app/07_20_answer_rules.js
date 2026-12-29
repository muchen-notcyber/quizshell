// [分片→app.js] 独立答案判定与归一化规则｜只改分片；改完 npm run build:app
class AnswerRules {
  /**
   * 统一判断题目是否为多选题（兼容缺失 q.type 但 answer 为多选数组/多字母的情形）
   */
  isMultipleQuestion(q) {
    if (!q) return false;
    if (q.type === 'multiple' || q.type === 'indefinite') return true;
    if (!q.type) {
      if (Array.isArray(q.answer) && q.answer.length > 1) return true;
      if (typeof q.answer === 'string' && /^[A-Ha-h](?:[\s,，、;；\/|.\-]*[A-Ha-h])+$/.test(q.answer.trim())) return true;
    }
    return false;
  }

  /**
   * 归一化题目答案（强力支持多选/单选/判断的多形态容错）：
   * 无论传入的是 ['A', 'C']、'A,C'、'A, C'、'A、C'、'CA' 均归一化为大写排序字符串 'AC'；
   * 英文单词（如 True/False）及非字母类型（如文字判断题/填空题）保留去首尾空格的原字符。
   */
  normalizeAnswerKeys(ans) {
    if (ans == null) return '';
    if (Array.isArray(ans)) {
      const allLetters = ans.every(x => /^[A-Za-z]$/.test(String(x || '').trim()));
      if (allLetters) {
        return [...new Set(ans.map(x => String(x).trim().toUpperCase()))].sort().join('');
      }
      return ans.map(x => String(x || '').trim()).join('');
    }
    const str = String(ans).trim();
    if (/^[A-Ha-h](?:[\s,，、;；\/|.\-]*[A-Ha-h])*$/.test(str)) {
      const letters = str.match(/[A-Ha-h]/g);
      if (letters && letters.length > 0) {
        return [...new Set(letters.map(c => c.toUpperCase()))].sort().join('');
      }
    }
    return str.toUpperCase();
  }

  /**
   * 将题目答案或用户选择解析为精确选项键集合（避免将 'FALSE' 拆分为 F/A/L/S/E 单字母）。
   * @param {string|string[]} ans 答案或选择值
   * @returns {Set<string>} 大写选项键集合
   */
  extractAnswerKeySet(ans) {
    const out = new Set();
    if (ans == null) return out;
    if (Array.isArray(ans)) {
      const allLetters = ans.length > 0 && ans.every(x => /^[A-Ha-h]$/.test(String(x || '').trim()));
      if (allLetters) {
        ans.forEach(x => out.add(String(x).trim().toUpperCase()));
      } else {
        ans.forEach(x => {
          const s = String(x || '').trim().toUpperCase();
          if (s) out.add(s);
        });
      }
      return out;
    }
    const str = String(ans).trim();
    if (!str) return out;
    if (/^[A-Ha-h](?:[\s,，、;；\/|.\-]*[A-Ha-h])*$/.test(str)) {
      const letters = str.match(/[A-Ha-h]/g) || [];
      letters.forEach(c => out.add(c.toUpperCase()));
      return out;
    }
    out.add(str.toUpperCase());
    return out;
  }
}
