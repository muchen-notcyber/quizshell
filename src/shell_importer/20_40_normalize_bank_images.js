// [分片→shell_importer.js] 题库结构归一化（章节/小节）、图片内联或二进制分离｜只改分片；改完 npm run build:parts
  function recountBankSections(chapters, questions) {
    const counts = new Map();
    for (const chapter of chapters) {
      chapter.questionCount = 0;
      const sections = new Map();
      for (const section of chapter.sections || []) {
        section.questionCount = 0;
        sections.set(String(section.id), section);
      }
      counts.set(String(chapter.id), { chapter, sections });
    }
    for (const q of questions) {
      const group = counts.get(String(q.chapterId));
      if (!group) continue;
      group.chapter.questionCount++;
      if (q.sectionId == null || !String(q.sectionId).trim()) continue;
      const id = String(q.sectionId);
      let section = group.sections.get(id);
      if (!section) {
        // 增量包可在已有章节下新增小节，保留原目录顺序并按首次出现追加。
        section = { id, title: q.sectionTitle || '小节 ' + id, questionCount: 0 };
        (group.chapter.sections || (group.chapter.sections = [])).push(section);
        group.sections.set(id, section);
      }
      section.questionCount++;
    }
  }

  function normalizeBank(raw, fallbackName) {
    if (!raw || typeof raw !== 'object') throw new Error('题库 JSON 结构不正确');
    const qRaw = pick(raw, ['questions', '题目', '题库', 'items', 'list', 'data']);
    const questions = Array.isArray(qRaw) ? qRaw : null;
    if (!questions) throw new Error('题库 JSON 缺少 questions 数组');

    const bankName = String(pick(raw, ['name', 'title', '题库名', '题库', 'subject']) || fallbackName || '导入题库');
    const stableBankId = String(raw.stableBankId || '').trim();
    const revision = String(raw.revision || '').trim();
    if (stableBankId && (!/^[\w.-]{1,100}$/.test(stableBankId) || !revision || revision.length>120)) {
      throw new Error('正式题库需要稳定库标识和修订号');
    }
    const bankId = stableBankId ? 'rev_' + stableBankId : 'imp_' + fnv1a(bankName);
    const questionMeta = Object.create(null);
    const withdrawn = [];
    const sourceText = s => String(s ?? '').trim().slice(0,240);
    const keys = a => (Array.isArray(a) ? a.join('') : String(a ?? '')).toUpperCase().replace(/[\s,，、;；&+\/|.\-]/g,'').split('').sort().join('');

    // ---------- 章节结构（ID + 标题双索引，避免仅有 ID 或仅有标题时章节脱节/重名分叉） ----------
    let chaptersRaw = pick(raw, ['chapters', '章节', 'categories', 'chapterList']);
    const chapters = [];
    const chById = new Map();
    const chByTitle = new Map();
    const normTitleKey = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
    function ensureChapter(title, hintId) {
      const hid = (hintId !== undefined && hintId !== null && String(hintId).trim() !== '') ? String(hintId).trim() : null;
      if (hid && chById.has(hid)) return chById.get(hid);
      const hasTitle = title !== undefined && title !== null && String(title).trim() !== '';
      const t = hasTitle ? String(title).trim() : '未分组';
      const tKey = normTitleKey(t);
      if (chByTitle.has(tKey) && (!hid || chByTitle.get(tKey).id === hid)) {
        return chByTitle.get(tKey);
      }
      const id = hid || 'ch_' + fnv1a(t);
      const ch = { id, title: t, sections: [], _secById: new Map(), _secByTitle: new Map() };
      chById.set(id, ch);
      if (!chByTitle.has(tKey)) chByTitle.set(tKey, ch);
      chapters.push(ch);
      return ch;
    }
    function ensureSection(ch, title, hintId) {
      const hid = (hintId !== undefined && hintId !== null && String(hintId).trim() !== '') ? String(hintId).trim() : null;
      if (hid && ch._secById.has(hid)) return ch._secById.get(hid);
      const t = (title === undefined || title === null || String(title).trim() === '') ? null : String(title).trim();
      if (!t && !hid) return null;
      const finalTitle = t || ('小节 ' + hid);
      const tKey = normTitleKey(finalTitle);
      if (t && ch._secByTitle.has(tKey) && (!hid || ch._secByTitle.get(tKey).id === hid)) {
        return ch._secByTitle.get(tKey);
      }
      const id = hid || 'sec_' + fnv1a(ch.title + '|' + finalTitle);
      const s = { id, title: finalTitle };
      ch._secById.set(id, s);
      if (!ch._secByTitle.has(tKey)) ch._secByTitle.set(tKey, s);
      ch.sections.push(s);
      return s;
    }
    if (Array.isArray(chaptersRaw)) {
      chaptersRaw.forEach(c => {
        if (!c || typeof c !== 'object') return;
        const title = String(pick(c, ['title', 'name', '章节名', 'chapterTitle']) || '未命名章节');
        const ch = ensureChapter(title, pick(c, ['id', 'chapterId']));
        const secs = pick(c, ['sections', '小节', 'sectionList']);
        if (Array.isArray(secs)) {
          secs.forEach(sc => {
            if (!sc || typeof sc !== 'object') return;
            ensureSection(ch, pick(sc, ['title', 'name', '小节名', 'sectionTitle']), pick(sc, ['id', 'sectionId']));
          });
        }
      });
    }

    // ---------- 题目归一化 ----------
    const usedIds = new Set();
    const qList = questions.map((q, idx) => {
      if (!q || typeof q !== 'object') q = { question: String(q) };
      let options = normalizeOptions(q);
      // 壳适配：背诵卡（blank/essay）的答案是大段文本/多空拼接，绝不能走选项键归一化
      // 保留原文与数值 0，在 detectType 之前按显式题型分流
      const explicitRaw = pick(q, FIELD_ALIASES.type);
      const explicitT = explicitRaw !== undefined
        ? (TYPE_MAP[String(explicitRaw).trim().toLowerCase()] || TYPE_MAP[String(explicitRaw).trim()])
        : undefined;
      let answer = (explicitT === 'blank' || explicitT === 'essay')
        ? String(pick(q, FIELD_ALIASES.answer) ?? '')
        : normalizeAnswer(q, options, explicitT);
      let type = detectType(q, options, answer);
      if (type === 'judge') {
        if (options.length !== 2) {
          options = [{ key: 'A', text: '<p>正确</p>' }, { key: 'B', text: '<p>错误</p>' }];
        }
        const optPlain = o => String((o && o.text) || '').replace(/<[^>]*>/g, '').trim().toUpperCase();
        const trueOpt = options.find(o => TRUE_SET.has(optPlain(o)) || /^(T|Y|TRUE)$/i.test(String(o.key || ''))) || options[0];
        const falseOpt = options.find(o => o !== trueOpt && (FALSE_SET.has(optPlain(o)) || /^(F|N|FALSE)$/i.test(String(o.key || ''))))
          || options.find(o => o !== trueOpt) || options[1];
        const s = String(answer).trim().toUpperCase();
        if (trueOpt && s === String(trueOpt.key || '').toUpperCase()) answer = trueOpt.key;
        else if (falseOpt && s === String(falseOpt.key || '').toUpperCase()) answer = falseOpt.key;
        else if (TRUE_SET.has(s)) answer = trueOpt ? trueOpt.key : 'A';
        else if (FALSE_SET.has(s)) answer = falseOpt ? falseOpt.key : 'B';
        else answer = '';
      }
      // 普通库也须保证判分键唯一且可选。仅修改解析的补丁允许省略答案。
      if (!stableBankId && type !== 'blank' && type !== 'essay' && options.length) {
        const available = new Set(options.map(o => o.key));
        if (available.size !== options.length) throw new Error('第 ' + (idx + 1) + ' 题选项编号重复');
        if (pick(q, FIELD_ALIASES.answer) !== undefined) {
          const selected = Array.isArray(answer) ? answer : [answer];
          if (!selected.length || selected.some(k => !k || !available.has(k)) ||
              (type === 'single' && selected.length !== 1)) {
            throw new Error('第 ' + (idx + 1) + ' 题答案无法匹配选项，请核对答案和题型');
          }
        }
      }
      if ((type === 'multiple' || type === 'indefinite') && !Array.isArray(answer)) {
        answer = answer ? [answer] : [];
      }
      if (type !== 'multiple' && type !== 'indefinite' && Array.isArray(answer)) {
        answer = answer[0] || ''; // 单选/判断的答案恒为字符串，避免下游 .trim()/比较出错
      }
      // 题目 id：优先原值，缺省按章节+序号确定性生成
      let qid = pick(q, FIELD_ALIASES.id);
      qid = qid === undefined || qid === null || qid === '' ? null : String(qid);
      const originalId=qid;
      if (stableBankId) qid=String(q.stableQuestionId || qid || '').trim();
      if (stableBankId && (!qid || usedIds.has(qid) || qid.length>200 || /^(?:constructor|prototype|__proto__)$/.test(qid))) {
        throw new Error('第 '+(idx+1)+' 题缺少稳定标识或标识重复');
      }
      if (!qid || usedIds.has(qid)) qid = 'q_' + idx + '_' + fnv1a(String(pick(q, FIELD_ALIASES.question) || idx));
      usedIds.add(qid);

      const chTitle = pick(q, ['chapterTitle', 'chapter', '章节', 'chapterName']);
      const secTitle = pick(q, ['sectionTitle', 'section', '小节', 'sectionName']);
      const ch = ensureChapter(chTitle, pick(q, ['chapterId']));
      const sec = ensureSection(ch, secTitle, pick(q, ['sectionId']));

      const out = {
        id: qid,
        bianhao: String(pick(q, ['bianhao', '编号', 'number', 'no']) || ''),
        chapterId: ch.id, chapterTitle: ch.title,
        sectionId: sec ? sec.id : null, sectionTitle: sec ? sec.title : null,
        type,
        question: toQuestionHtml(pick(q, FIELD_ALIASES.question)),
        options,
        answer,
        analysis: toQuestionHtml(pick(q, FIELD_ALIASES.analysis) || '')
      };
      const meta = raw.questionMeta?.[qid] ?? raw.questionMeta?.[originalId] ?? q.meta;
      if (stableBankId || meta?.reviewStatus || meta?.source) {
        const card=type==='essay'||type==='blank';
        const grading=card ? String(answer) : keys(answer);
        const status=String(meta?.reviewStatus || 'unchecked');
        const source=meta?.source || {};
        if (!['unchecked','verified','corrected','pending','withdrawn'].includes(status)) throw new Error(qid+' 校订状态无效');
        if (status!=='withdrawn') {
          if (stableBankId && !card && type!=='judge' && grading!==keys(pick(q,FIELD_ALIASES.answer))) throw new Error(qid+' 请用有效的选项键填写答案');
          if (card && !grading && !q.blanks?.length && !q.points?.length) throw new Error(qid+' 缺少文本答案或采分点');
          if (raw.fullTranslation && (!sourceText(q.translation) || options.some(o=>!sourceText(q.optionTranslations?.[o.key])))) throw new Error(qid+' 全译库缺少译文');
          const valid=new Set(options.map(o=>o.key));
          if (!card && (!grading || valid.size!==options.length || valid.size<2 ||
              (['judge','single'].includes(type) && grading.length!==1) ||
              [...grading].some(k=>!valid.has(k)) || new Set(grading).size!==grading.length)) throw new Error(qid+' 判分答案或选项无效');
          if (meta?.gradingAnswer!=null && (card ? String(meta.gradingAnswer) : keys(meta.gradingAnswer))!==grading) throw new Error(qid+' 校订答案与判分答案不一致');
          if (['corrected','pending'].includes(status) && (!sourceText(meta.sourceAnswer) || !sourceText(meta.reason))) throw new Error(qid+' 缺少原答案或校订理由');
          if (status==='pending' && (card ? String(meta.sourceAnswer) : keys(meta.sourceAnswer))!==grading) throw new Error(qid+' 待核题须按原答案暂判');
        }
        out.meta=questionMeta[qid]={
          source:{document:sourceText(source.document).split(/[\\/]/).pop(), chapter:sourceText(source.chapter),
            number:sourceText(source.number),figure:sourceText(source.figure),edition:sourceText(source.edition)},
          sourceAnswer:card ? String(meta?.sourceAnswer ?? grading) : [...keys(meta?.sourceAnswer ?? grading)],
          gradingAnswer:card ? grading : [...grading], reviewStatus:status, reason:sourceText(meta?.reason),
          changedIn:sourceText(meta?.changedIn),tags:Array.isArray(meta?.tags)?[...new Set(meta.tags.map(sourceText).filter(Boolean))].slice(0,30):[]
        };
        if (status==='withdrawn') withdrawn.push(qid);
      }
      if (q.diagram && typeof q.diagram==='object' && !Array.isArray(q.diagram)) out.diagram=q.diagram;
      const trans = pick(q, FIELD_ALIASES.translation);
      if (trans !== undefined) out.translation = String(trans);
      const vocab = normalizeVocab(pick(q, FIELD_ALIASES.vocabList));
      if (vocab) out.vocabList = vocab;
      // 题库格式规范承诺的选项翻译字段（docs/题库格式规范.md）：normalize 未透传，
      // 按 spec 出题的 bank.json 选项汉译会在导入时丢失
      const otRaw = pick(q, FIELD_ALIASES.optionTranslations);
      if (otRaw && typeof otRaw === 'object' && !Array.isArray(otRaw)) {
        const otMap = {};
        for (const [ok, ov] of Object.entries(otRaw)) {
          const oKey = String(ok).trim().toUpperCase();
          const oVal = String(ov ?? '').trim();
          if (oKey && oVal) otMap[oKey] = oVal;
        }
        if (Object.keys(otMap).length) out.optionTranslations = otMap;
      }
      const twinRaw = pick(q, FIELD_ALIASES.twinId);
      if (twinRaw !== undefined && twinRaw !== null && String(twinRaw).trim() !== '') {
        out.twin_id = String(twinRaw).trim();
      }
      const deepRaw = pick(q, FIELD_ALIASES.deepAnalysis);
      if (deepRaw !== undefined && deepRaw !== null) {
        const cleanDeepVal = (val) => {
          if (typeof val === 'string') return /<[a-z][\s\S]*>/i.test(val) ? sanitizeBankHtml(val) : val;
          if (Array.isArray(val)) return val.map(cleanDeepVal);
          if (val && typeof val === 'object') {
            const copy = {};
            for (const [dk, dv] of Object.entries(val)) copy[dk] = cleanDeepVal(dv);
            return copy;
          }
          return val;
        };
        if (typeof deepRaw === 'object' && !Array.isArray(deepRaw)) out.deepAnalysis = cleanDeepVal(deepRaw);
        else if (String(deepRaw).trim() !== '') {
          const ds = String(deepRaw);
          out.deepAnalysis = /<[a-z][\s\S]*>/i.test(ds) ? sanitizeBankHtml(ds) : ds;
        }
      }
      // 壳适配：背诵卡扩展字段透传（填空空位 / 大题采分点 / 名词标记）
      if (type === 'blank') {
        const bl = pick(q, ['blanks', '空位', 'blankAnswers']);
        if (Array.isArray(bl)) {
          const norm = bl.map(x => String(x == null ? '' : x).trim()).filter(Boolean);
          if (norm.length) out.blanks = norm;
        }
      }
      if (type === 'essay') {
        const kind = pick(q, ['kind', '子类型']);
        if (kind === 'term' || kind === 'essay') out.kind = String(kind);
        const pts = pick(q, FIELD_ALIASES.points);
        if (Array.isArray(pts)) {
          const cleanPt = (str) => (/<[a-z][\s\S]*>/i.test(str) ? sanitizeBankHtml(str) : str);
          const norm = pts.map(p => (p && typeof p === 'object')
            ? { t: cleanPt(String(pick(p, ['t', 'title', 'name', '标题']) || '')), v: cleanPt(String(pick(p, ['v', 'text', 'value', 'content', '内容']) || '')) }
            : { t: '', v: cleanPt(String(p == null ? '' : p)) })
            .filter(p => p.v);
          if (norm.length) out.points = norm;
        }
      }
      return out;
    }).filter(q=>q.meta?.reviewStatus!=='withdrawn');
    if (stableBankId && !qList.length) throw new Error('修订包没有可用题目');

    // ---------- 计数 ----------
    chapters.forEach(ch => {
      delete ch._secById;
      delete ch._secByTitle;
      ch.sections.forEach(s => delete s._key);
    });
    recountBankSections(chapters, qList);
    if (!chapters.length) chapters.push({ id: 'ch_all', title: '全部题目', questionCount: qList.length, sections: [] });

    // ---------- 英语库自动识别 ----------
    const transCount = qList.filter(q => q.translation || q.vocabList).length;
    const explicitEn = pick(raw, ['isEnglish', 'english', 'isEnglishBank']);
    const isEnglish = explicitEn !== undefined ? !!explicitEn : (qList.length > 0 && transCount / qList.length > 0.25);

    const rawDesc = String(pick(raw, ['description', '简介', '说明', 'desc']) || '');
    const safeDesc = /<[a-z][\s\S]*>/i.test(rawDesc) ? sanitizeBankHtml(rawDesc) : rawDesc;
    return {
      id: bankId, name: bankName,
      ...(stableBankId ? {stableBankId,revision,baseRevision:sourceText(raw.baseRevision)} : {}),
      ...(Object.keys(questionMeta).length ? {questionMeta,withdrawn} : {}),
      description: safeDesc,
      shortName: pick(raw, ['shortName', '简称']) ? String(pick(raw, ['shortName', '简称'])) : undefined,
      isEnglish,
      chapters, questions: qList
    };
  }

  // ================= 图片内联 / 无损二进制分离 =================
  async function inlineImages(bank, zipFiles) {
    if (!zipFiles || !zipFiles.size) return bank;
    // 索引：完整路径 + 纯文件名（大小写不敏感）
    const byPath = new Map();
    const byName = new Map();
    for (const [name, ent] of zipFiles) {
      if (/^__MACOSX\//i.test(name) || /(^|\/)\._/.test(name)) continue; // macOS 打包垃圾
      const ext = (name.split('.').pop() || '').toLowerCase();
      if (!IMAGE_EXT_MIME[ext]) continue;
      const normName = name.toLowerCase();
      const rec = { ent, ext, normName };
      byPath.set(normName, rec);
      byName.set(normName.split('/').pop(), rec);
    }
    if (!byPath.size) return bank;

    // 当 IndexedDB 可用且传入的是真实二进制 ZIP 条目时，采用 100% 无损二进制分离存储，极大降低 JS 内存
    const useBlobStore = ShellUserStore.isAvailable() && bank && bank.id
      && ![...zipFiles.values()].some(v => typeof v === 'string');

    const dataUrlCache = new Map();
    const extractedMap = new Map(); // imgKey -> { key, bankId, mime, bytes }

    function normImgLookupKey(src) {
      let s = String(src || '').trim().replace(/\\/g, '/');
      try { s = decodeURIComponent(s); } catch (_) {}
      return s.replace(/\\/g, '/').replace(/^[\.\/]+/, '').toLowerCase();
    }

    async function extractImageEntry(src) {
      const key = normImgLookupKey(src);
      const rec = byPath.get(key) || byName.get(key.split('/').pop());
      if (!rec) return null;
      if (useBlobStore) {
        const imgKey = String(bank.id) + '::' + rec.normName;
        if (!extractedMap.has(imgKey)) {
          let bytes = rec.ent.raw;
          if (rec.ent.method === 8) bytes = await inflate(rec.ent.raw, rec.ent.uncompSize, rec.ent.crc);
          if (bank.stableBankId && rec.ent.crc && crc32(bytes)!==rec.ent.crc) throw new Error('题图校验失败');
          if (rec.ent.crc && crc32(bytes) !== rec.ent.crc) console.warn('[shell] 图片 CRC 不匹配:', src);
          extractedMap.set(imgKey, {
            key: imgKey,
            bankId: String(bank.id),
            mime: IMAGE_EXT_MIME[rec.ext] || 'image/png',
            bytes
          });
        }
        return { mode: 'blob', imgKey };
      }
      if (dataUrlCache.has(key)) return { mode: 'data', url: dataUrlCache.get(key) };
      let bytes = rec.ent.raw;
      if (rec.ent.method === 8) bytes = await inflate(rec.ent.raw, rec.ent.uncompSize, rec.ent.crc);
      if (rec.ent.crc && crc32(bytes) !== rec.ent.crc) console.warn('[shell] 图片 CRC 不匹配:', src);
      const url = 'data:' + IMAGE_EXT_MIME[rec.ext] + ';base64,' + bytesToBase64(bytes);
      dataUrlCache.set(key, url);
      return { mode: 'data', url };
    }

    async function replaceImagesInHtml(html) {
      if (!html || typeof html !== 'string' || !/<img\b[^>]*\ssrc\s*=/i.test(html)) return html;
      const matches = html.match(IMG_TAG_RE) || [];
      for (const tag of matches) {
        const m = tag.match(IMG_SRC_PARTS_RE);
        if (!m) continue;
        const srcVal = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : '');
        if (/^(data:|https?:|blob:)/i.test(srcVal.trim())) continue;
        const resolved = await extractImageEntry(srcVal);
        if (resolved && resolved.mode === 'blob') {
          const cleanTag = tag.replace(/\s+data-qzimg\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
          const fixedTag = cleanTag.replace(
            IMG_SRC_PARTS_RE,
            (_, p1, dq) => {
              const qch = dq !== undefined ? '"' : "'";
              return p1 + qch + ShellImageStore.PLACEHOLDER_GIF + qch + ' data-qzimg="' + escapeHtml(resolved.imgKey) + '"';
            }
          );
          html = html.replace(tag, () => fixedTag);
        } else if (resolved && resolved.url) {
          const fixedTag = tag.replace(IMG_SRC_PARTS_RE, (_, p1, dq) => {
            const qch = dq !== undefined ? '"' : "'";
            return p1 + qch + resolved.url + qch;
          });
          html = html.replace(tag, () => fixedTag);
        } else {
          const missingName = String(srcVal).replace(/\\/g, '/').split('/').pop();
          html = html.replace(tag, () => '<span class="img-missing">【图片缺失: ' + escapeHtml(missingName) + '】</span>');
        }
      }
      return html;
    }

    // 定向扫描试题字段，避免对成千上万个对象层级进行全树递归
    if (Array.isArray(bank.questions)) {
      for (let i = 0; i < bank.questions.length; i++) {
        const q = bank.questions[i];
        if (!q) continue;
        if (q.question) q.question = await replaceImagesInHtml(q.question);
        if (q.analysis) q.analysis = await replaceImagesInHtml(q.analysis);
        if (Array.isArray(q.options)) {
          for (let j = 0; j < q.options.length; j++) {
            if (q.options[j] && q.options[j].text) {
              q.options[j].text = await replaceImagesInHtml(q.options[j].text);
            }
          }
        }
      }
    }
    if (bank.description) bank.description = await replaceImagesInHtml(bank.description);
    if (useBlobStore && extractedMap.size > 0) {
      bank._extractedImages = Array.from(extractedMap.values());
    }
    return bank;
  }

  // 高性能纯 Uint8Array 直接查表转 Base64（零中间字符串垃圾，内存极度友好）
  function bytesToBase64(u8) {
    const b64chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let res = '';
    const len = u8.length;
    let i = 0;
    for (; i + 2 < len; i += 3) {
      const n = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
      res += b64chars[(n >>> 18) & 63] + b64chars[(n >>> 12) & 63] + b64chars[(n >>> 6) & 63] + b64chars[n & 63];
    }
    if (i < len) {
      if (len - i === 1) {
        const n = u8[i] << 16;
        res += b64chars[(n >>> 18) & 63] + b64chars[(n >>> 12) & 63] + '==';
      } else {
        const n = (u8[i] << 16) | (u8[i + 1] << 8);
        res += b64chars[(n >>> 18) & 63] + b64chars[(n >>> 12) & 63] + b64chars[(n >>> 6) & 63] + '=';
      }
    }
    return res;
  }

