// ==========================================================================
// 刷题壳 · 题库数据清洗器（bank_cleaner.js）
// 兼容旧格式题库：analysis 字段里烘焙的「中文对照 / 选项翻译 / 考点词汇」HTML 卡
// 与 App 原生渲染的汉译卡、词汇卡完全重复，同一句话屏幕上出现 3~4 遍。
// 本清洗器把这类数据整理成结构化字段，让每类信息只出现一次：
//   translation(题干汉译) / optionTranslations(选项翻译) / vocabList(考点词) / analysis(纯解析)
// 幂等：重复调用无副作用。导入时与启动加载时各跑一遍。
// 与 lianti/clean_questions_data.js 共享同一套清洗规则，改动需两边同步。
// ==========================================================================
(function () {
  'use strict';

// ---------- HTML 手术工具 ----------

// 从 start 处的 <div ...> 开始，返回 {start, end(闭合</div>之后), inner}
function cutDiv(html, start) {
  if (!html.startsWith('<div', start)) return null;
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = start;
  let depth = 0, m;
  const innerStart = html.indexOf('>', start) + 1;
  while ((m = tagRe.exec(html)) !== null) {
    if (m[0][1] === '/') {
      depth--;
      if (depth === 0) return { start, end: m.index + m[0].length, inner: html.slice(innerStart, m.index) };
    } else {
      depth++;
    }
  }
  return null;
}

// 仅剥除真实常见富文本标签，保留数学表达式与英文尖括号文本（如 P < 0.5 MPa）
const stripTags = (s) => String(s || '').replace(/<!--[\s\S]*?-->|<\/?(?:p|div|span|br|b|strong|i|em|u|sub|sup|img|table|tbody|thead|tr|td|th|ul|ol|li|h[1-6]|font|a|pre|code|blockquote|section|article|small|mark|del|ins)\b[^>]*>/gi, '');
const norm = (s) => stripTags(s).replace(/&nbsp;|&amp;/gi, ' ').replace(/\s+/g, '').toLowerCase();

// ---------- 清洗规则 ----------

function cleanAnalysisOriginalBox(inner, q, stats) {
  const safeQ = (q && typeof q === 'object') ? q : {};
  const transRaw = typeof safeQ.translation === 'string' ? safeQ.translation : '';
  const transClean = norm(transRaw).replace(/[【】\[\]_]/g, '');
  const vocabTokens = [];
  const vocabHeadwords = [];
  if (Array.isArray(safeQ.vocabList)) {
    for (const v of safeQ.vocabList) {
      if (!v || typeof v !== 'object') continue;
      if (v.word) {
        const w = String(v.word).trim();
        if (w) {
          vocabTokens.push(w);
          if (w.length >= 2) vocabHeadwords.push(w);
        }
      }
      if (v.meaning) {
        const mn = String(v.meaning).trim();
        if (mn) vocabTokens.push(mn);
      }
    }
  }
  vocabTokens.sort((a, b) => b.length - a.length);
  vocabHeadwords.sort((a, b) => b.length - a.length);

  // 按顶层 <p>…</p> / <img …> / 裸文本切块
  const blocks = [];
  const blockRe = /<p\b[^>]*>[\s\S]*?<\/p>|<img\b[^>]*\/?>/gi;
  let last = 0, m;
  while ((m = blockRe.exec(inner)) !== null) {
    if (m.index > last && inner.slice(last, m.index).trim()) blocks.push(inner.slice(last, m.index).trim());
    blocks.push(m[0]);
    last = blockRe.lastIndex;
  }
  if (last < inner.length && inner.slice(last).trim()) blocks.push(inner.slice(last).trim());

  const kept = [];
  for (let block of blocks) {
    if (!/^<p\b/i.test(block) || /<img\b/i.test(block)) { kept.push(block); continue; } // <img> 及含图段落原样保留

    const pMatch = block.match(/^<p\b[^>]*>([\s\S]*?)<\/p>$/i);
    const rawInner = pMatch ? pMatch[1] : block;
    // 仅去除前导“解析：”引导语，保留段落内 <sup>/<sub>/<code>/<b>/<br> 等安全富文本与数学不等式
    const cleanedHtml = rawInner.replace(/^(\s*(?:<[^>]+>\s*)*)解\s*析\s*[:：]\s*/, '$1').trim();
    let text = stripTags(cleanedHtml).replace(/&nbsp;/gi, ' ').trim();
    text = text.replace(/^解\s*析\s*[:：]\s*/, '');
    const tn = norm(text).replace(/[【】\[\]_]/g, '');
    if (!tn) continue; // 空行

    // 整行是汉译句（或高重合度长主干重复）→ 删（避免误删正常短语）
    if (transClean && tn.length <= 80 && (tn === transClean || (tn.length >= 8 && transClean.includes(tn) && tn.length / transClean.length >= 0.6))) {
      stats.droppedTransDup++;
      continue;
    }

    // 整行是纯词对罗列（去除 vocabList 词+义与标点后必须完全为空，防止误伤含结论/选项字母短句）→ 删
    if (vocabTokens.length && text.length <= 80 && !/^(?:选|答案|错在|正确)/i.test(text)) {
      let rest = text;
      let strippedVocab = 0;
      for (const w of vocabTokens) {
        if (w && rest.includes(w)) {
          rest = rest.split(w).join('');
          strippedVocab++;
        }
      }
      rest = rest.replace(/[：:;；,，.。、\s\u00a0()（）]/g, '');
      if (strippedVocab > 0 && rest.length === 0) { stats.droppedVocabLine++; continue; }
    }

    // 单词+短释义变体行（如 "merchant：海上货运的"），仅匹配词头列表（vocabHeadwords）且严格限定分隔符
    if (vocabHeadwords.length && text.length <= 40) {
      const escapedHeads = vocabHeadwords.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
      const glossRe = new RegExp('^(?:' + escapedHeads + ')\\s*(?:[:：\\-—–]\\s*[^，。;；]{1,16}|=\\s*[^，。;；<>+*\\/]*[\\u4e00-\\u9fff][^，。;；<>+*\\/]*)$', 'i');
      if (glossRe.test(text)) { stats.droppedGlossLine++; continue; }
    }

    kept.push('<p>' + cleanedHtml + '</p>');
  }
  return kept.join('');
}

function cleanQuestion(q, stats) {
  if (!q || typeof q !== 'object' || typeof q.analysis !== 'string' || !q.analysis.includes('<')) return false;
  let a = q.analysis;
  const before = a;
  let touched = false;

  // ①②③ 烘焙卡片依次摘除（循环处理多卡）
  let guard = 0;
  while (guard++ < 20) {
    const cardIdx = a.search(/<div class="(?:analysis-trans-card|option-translations-card|analysis-vocab-card)"/);
    if (cardIdx < 0) break;
    const cut = cutDiv(a, cardIdx);
    if (!cut) break;
    const cls = /<div class="(analysis-trans-card|option-translations-card|analysis-vocab-card)"/.exec(a.slice(cardIdx, cardIdx + 60))[1];

    if (cls === 'option-translations-card') {
      const pairRe = /<span class="trans-key">\s*([^<]+?)\s*<\/span>\s*<span class="trans-text">([\s\S]*?)<\/span>/gi;
      const map = (q.optionTranslations && typeof q.optionTranslations === 'object') ? { ...q.optionTranslations } : {};
      let pm;
      while ((pm = pairRe.exec(cut.inner)) !== null) {
        const key = pm[1].trim().toUpperCase();
        const text = stripTags(pm[2]).replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
        if (key && text) map[key] = text;
      }
      if (Object.keys(map).length) { q.optionTranslations = map; stats.optionTransExtracted++; }
    } else if (cls === 'analysis-trans-card') {
      const bodyM = /<div class="analysis-trans-body">([\s\S]*?)<\/div>/.exec(cut.inner);
      const body = bodyM ? stripTags(bodyM[1]).replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim() : '';
      const tn = norm(body).replace(/[【】\[\]]/g, '');
      if (typeof q.translation === 'string' && q.translation) {
        const qt = norm(q.translation).replace(/[【】\[\]]/g, '');
        if (tn && qt && tn !== qt && !qt.includes(tn) && !tn.includes(qt)) {
          // 汉译卡内容与 translation 字段互不为子串 → 保留为解析正文，避免信息丢失
          stats.transCardKept++;
          a = a.slice(0, cardIdx) + '<p>' + body + '</p>' + a.slice(cut.end);
          touched = true;
          continue;
        }
      } else if (body) {
        q.translation = body;
        stats.translationBackfilled++;
      }
    } else if (cls === 'analysis-vocab-card') {
      const chipRe = /data-word="([^"]*)"\s+data-meaning="([^"]*)"/gi;
      q.vocabList = Array.isArray(q.vocabList) ? q.vocabList : [];
      const have = new Set(q.vocabList.filter(v => v && typeof v === 'object').map(v => String(v.word || '').toLowerCase()));
      let cm, added = 0;
      while ((cm = chipRe.exec(cut.inner)) !== null) {
        const word = cm[1].trim(), meaning = cm[2].trim();
        if (word && !have.has(word.toLowerCase())) {
          q.vocabList.push({ word, meaning });
          have.add(word.toLowerCase());
          added++;
        }
      }
      if (added) stats.vocabMerged += added;
    }
    a = a.slice(0, cardIdx) + a.slice(cut.end);
    touched = true;
    stats.cardsRemoved++;
  }

  // ④ analysis-original-box：循环提纯所有同类容器，确保多次调用幂等
  let boxGuard = 0;
  while (boxGuard++ < 20) {
    const boxIdx = a.indexOf('<div class="analysis-original-box"');
    if (boxIdx < 0) break;
    const cut = cutDiv(a, boxIdx);
    if (!cut) break;
    const cleanedInner = cleanAnalysisOriginalBox(cut.inner, q, stats);
    a = a.slice(0, boxIdx) + cleanedInner + a.slice(cut.end);
    touched = true;
    stats.originalBoxProcessed++;
  }

  // 全局：段落开头残留的「解析：」前缀统一去掉
  const a2 = a.replace(/(<p>\s*)解\s*析\s*[:：]\s*/g, '$1');
  if (a2 !== a) { a = a2; touched = true; stats.jieXiPrefixStripped++; }

  if (touched) {
    const hasContent = a.replace(/<p>\s*(<br\s*\/?>\s*)*<\/p>/gi, '').replace(/<br\s*\/?>/gi, '').trim();
    q.analysis = hasContent ? a : '';
    if (!hasContent) stats.emptyAfterClean++;
    stats.questionsChanged++;
  }
  return before !== q.analysis;
}

  // 返回清洗统计；bank 可为单个题库对象（含 questions 数组）
  function cleanBank(bank) {
    if (!bank || !Array.isArray(bank.questions)) return null;
    const stats = {
      questionsChanged: 0, cardsRemoved: 0, optionTransExtracted: 0,
      translationBackfilled: 0, transCardKept: 0, vocabMerged: 0,
      originalBoxProcessed: 0, droppedTransDup: 0, droppedVocabLine: 0, droppedGlossLine: 0,
      jieXiPrefixStripped: 0, emptyAfterClean: 0,
    };
    for (const q of bank.questions) cleanQuestion(q, stats);
    return stats;
  }

  window.BankCleaner = { cleanBank };
})();
