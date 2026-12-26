// [分片→shell_importer.js] 题目字段自动识别与归一化（选项/答案/生词/题型）｜只改分片；改完 npm run build:parts
  // ================= 字段自动识别与归一化 =================
  const TYPE_MAP = {
    single: 'single', '单选': 'single', '单选题': 'single', '单项选择': 'single', '单选题 ': 'single',
    multiple: 'multiple', '多选': 'multiple', '多选题': 'multiple', '多项选择': 'multiple',
    indefinite: 'indefinite', '不定项': 'indefinite', '不定项选择': 'indefinite', '不定项选择题': 'indefinite',
    judge: 'judge', '判断': 'judge', '判断题': 'judge',
    // 壳适配：背诵卡题型——填空与大题（名词解释/简答/论述），渲染与自评由 recite_plus.js 承接
    blank: 'blank', fill: 'blank', fillin: 'blank', 'fill-in': 'blank',
    '填空': 'blank', '填空题': 'blank', '填空題': 'blank',
    essay: 'essay', recite: 'essay', term: 'essay', subject: 'essay',
    '简答': 'essay', '简答题': 'essay', '论述': 'essay', '论述题': 'essay',
    '问答': 'essay', '问答题': 'essay', '名词解释': 'essay', '大题': 'essay'
  };
  const TRUE_SET = new Set(['对', '正确', '√', '是', 'T', 'TRUE', 'Y', 'YES', 'A']);
  const FALSE_SET = new Set(['错', '错误', '×', 'X', '否', 'F', 'FALSE', 'N', 'NO', 'B']);
  // 仅凭中文判断词/英文真假词认定判断题；A/B/T/F 裸字母不算（否则单选题答案 A/B 会被误判成判断题，
  // 进而被判断题分支替换掉全部选项，毁掉题目数据）
  const JUDGE_WORD_RE = /^(对|错|正确|错误|√|×|x是对的|是|否|true|false|yes|no)$/i;

  const FIELD_ALIASES = {
    id: ['id', 'qid', 'questionId'],
    question: ['question', 'questionHtml', 'stem', 'title', '题干', '题目', 'content', 'text'],
    options: ['options', '选项', 'choices', 'opts', 'answers'],
    answer: ['answer', '答案', '正确答案', 'correct', 'correctAnswer', 'correct_answer', 'right', 'key', 'da', 'ans'],
    type: ['type', '题型', 'questionType', '类型'],
    analysis: ['analysis', '解析', '答案解析', '详解', '解释', 'explanation', 'explain'],
    translation: ['translation', 'trans', 'cn', '译文', '题干翻译', '中文翻译', '汉译', '翻译', 'zh', 'questionTranslation', 'translationZh', 'chinese'],
    optionTranslations: ['optionTranslations', 'optTrans', '选项翻译'],
    vocabList: ['vocabList', 'vocab', '生词', 'words', '核心词汇'],
    points: ['points', 'keyPoints', '采分点', '得分点', '要点', 'answerPoints'],
    twinId: ['twin_id', 'twinId', '孪生题ID'],
    deepAnalysis: ['deepAnalysis', 'aiAnalysis', 'ai_analysis', 'deep_analysis', '深度解析']
  };

  function normalizeOptions(q) {
    let raw = pick(q, FIELD_ALIASES.options);
    const out = [];
    if (Array.isArray(raw)) {
      // 只有整组使用 A 空格、B 空格…时才去掉空格式编号，避免误删英语冠词。
      const spacedLabels = raw.length > 1 && raw.every((item, i) =>
        typeof item === 'string' && item.trim().match(/^([A-Za-z])\s+\S/)?.[1].toUpperCase() === String.fromCharCode(65 + i));
      raw.forEach((o, i) => {
        if (o === null || o === undefined) return;
        if (typeof o === 'object') {
          const key = String(pick(o, ['key', 'label', 'letter', 'k']) || String.fromCharCode(65 + i)).toUpperCase();
          const text = toQuestionHtml(pick(o, ['text', 'content', 'value', 'option', 't']));
          out.push({ key, text });
        } else {
          const value = String(o).trim();
          const m = value.match(/^\[?([A-Za-z])\]?[.、：:,]\s*([\s\S]+)$/)
            || value.match(/^\[([A-Za-z])\]\s*([\s\S]+)$/)
            || (spacedLabels && value.match(/^([A-Za-z])\s+([\s\S]+)$/));
          const key = (m ? m[1] : String.fromCharCode(65 + i)).toUpperCase();
          out.push({ key, text: toQuestionHtml(m ? m[2] : value) });
        }
      });
    } else if (raw && typeof raw === 'object') {
      Object.keys(raw).sort().forEach(k => {
        out.push({ key: k.toUpperCase(), text: toQuestionHtml(raw[k]) });
      });
    }
    return out;
  }

  function normalizeAnswer(q, options, type) {
    let a = pick(q, FIELD_ALIASES.answer);
    if (a === undefined || a === null) return '';
    if (Array.isArray(a)) {
      const mapped = a.map(x => normKey(x, options));
      return mapped.every(Boolean) ? [...new Set(mapped)] : [];
    }
    const s = String(a).trim();
    const up = s.toUpperCase();
    if (type === 'judge' && (s === '0' || s === '1')) return s === '1' ? 'TRUE' : 'FALSE';
    // 判断词（TRUE/FALSE/YES/NO 等）禁止被多键字母分支误拆（如 "FALSE" 含字母 'A'）
    if (JUDGE_WORD_RE.test(s) || TRUE_SET.has(up) || FALSE_SET.has(up)) {
      return normKey(s, options);
    }
    // 完整选项文本精确匹配优先于多键字母拆分（避免英文单词选项正文如 "Cable" 被拆出字母）
    if (options.length > 0) {
      const plain = s.replace(/<[^>]*>/g, '').trim();
      const byText = options.find(o => o.text.replace(/<[^>]*>/g, '').trim() === plain);
      if (byText) return byText.key;
    }
    // “A,C” / “A、C” / “AC” 拆多键（连续字母或带分隔符都支持）
    if (options.length > 0 && s.length > 1 && /^[A-Za-z](?:[\s,，、;；&+\/|.\-]*[A-Za-z])+$/.test(s)) {
      // 已校验分隔符，支持连写和分隔符混用，如 AB；C。
      const letters = s.toUpperCase().match(/[A-Z]/g);
      const validKeys = new Set(options.map(o => o.key));
      if (letters.every(k => validKeys.has(k))) {
        const keys = [...new Set(letters)];
        if (keys.length > 1) return keys;
        if (keys.length === 1) return keys[0];
      }
    }
    return normKey(s, options);
  }

  function normKey(v, options) {
    if (v === undefined || v === null) return '';
    let s = String(v).trim();
    if (!s) return '';
    const up = s.toUpperCase();
    if (/^[0-9]+$/.test(s)) { // 数字答案 1-4 → A-D
      const n = parseInt(s, 10);
      return n >= 1 && n <= 26 ? String.fromCharCode(64 + n) : '';
    }
    if (options && options.length) {
      const hit = options.find(o => o.key === up);
      if (hit) return up;
      // 答案给的是选项文本 → 反查键
      const plain = s.replace(/<[^>]*>/g, '').trim();
      const byText = options.find(o => o.text.replace(/<[^>]*>/g, '').trim() === plain);
      if (byText) return byText.key;
    }
    // 判断词（正确/错误/TRUE/FALSE/YES/NO等）禁止截断成首字母，保留完整供判断题识别与转换
    if (JUDGE_WORD_RE.test(s) || TRUE_SET.has(up) || FALSE_SET.has(up)) {
      return up;
    }
    return /^[A-Z]$/.test(up) ? up : '';
  }

  function normalizeVocab(v) {
    if (!Array.isArray(v)) return undefined;
    const list = v.map(item => {
      if (typeof item === 'string') return { word: item, meaning: '' };
      const w = pick(item, ['word', 'w', '单词', 'term', 'text']);
      const m = pick(item, ['meaning', 'm', '释义', '汉译', 'trans', 'definition']);
      return w ? { word: String(w), meaning: m === undefined ? '' : String(m) } : null;
    }).filter(Boolean);
    return list.length ? list : undefined;
  }

  function detectType(q, options, answer) {
    const explicit = pick(q, FIELD_ALIASES.type);
    if (explicit !== undefined) {
      const t = TYPE_MAP[String(explicit).trim().toLowerCase()] || TYPE_MAP[String(explicit).trim()];
      if (t) return t;
    }
    if (Array.isArray(answer)) return answer.length > 1 ? 'multiple' : 'single';
    if (options.length === 2) return 'judge';
    const rawAns = pick(q, FIELD_ALIASES.answer);
    if (JUDGE_WORD_RE.test(String(answer).trim()) || JUDGE_WORD_RE.test(String(rawAns || '').trim())) return 'judge';
    return 'single';
  }

