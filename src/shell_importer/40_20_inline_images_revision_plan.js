// [分片→shell_importer.js] Worker 回传图片写回题目 HTML、图片签名与题库修订计划｜只改分片；改完 npm run build:parts
  /**
   * 将 Web Worker 零拷贝回传的已解压无损图片数组写入题目 HTML（或降级转 Data URL）。
   * @param {Object} bank 归一化后的题库对象
   * @param {Array<{normName:string, ext:string, mime:string, crc:number, crcValid:boolean, buffer:ArrayBuffer}>} workerImages Worker 解压的图片列表
   * @param {boolean} hasZipImages 压缩包内是否包含任意图片文件
   * @returns {Object} 处理后的题库对象
   */
  function inlineImagesFromWorker(bank, workerImages, hasZipImages) {
    if (!hasZipImages) return bank;
    const byPath = new Map();
    const byName = new Map();
    const list = Array.isArray(workerImages) ? workerImages : [];
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (!it || !it.buffer) continue;
      if (it.crcValid===false && bank.stableBankId) throw new Error('题图校验失败');
      if (it.crcValid === false) console.warn('[shell] 图片 CRC 不匹配:', it.normName);
      const rec = {
        normName: it.normName,
        ext: it.ext,
        mime: it.mime || IMAGE_EXT_MIME[it.ext] || 'image/png',
        bytes: new Uint8Array(it.buffer)
      };
      byPath.set(it.normName, rec);
      byName.set(it.normName.split('/').pop(), rec);
    }

    const useBlobStore = ShellUserStore.isAvailable() && bank && bank.id;
    const dataUrlCache = new Map();
    const extractedMap = new Map();

    function normWorkerResolvedImgPath(src) {
      let s = String(src || '').trim().replace(/\\/g, '/');
      try { s = decodeURIComponent(s); } catch (_) {}
      return s.replace(/\\/g, '/').replace(/^[\.\/]+/, '').toLowerCase();
    }

    function resolveImageEntry(src) {
      const key = normWorkerResolvedImgPath(src);
      const rec = byPath.get(key) || byName.get(key.split('/').pop());
      if (!rec) return null;
      if (useBlobStore) {
        const imgKey = String(bank.id) + '::' + rec.normName;
        if (!extractedMap.has(imgKey)) {
          extractedMap.set(imgKey, {
            key: imgKey,
            bankId: String(bank.id),
            mime: rec.mime,
            bytes: rec.bytes
          });
        }
        return { mode: 'blob', imgKey };
      }
      if (dataUrlCache.has(key)) return { mode: 'data', url: dataUrlCache.get(key) };
      const url = 'data:' + rec.mime + ';base64,' + bytesToBase64(rec.bytes);
      dataUrlCache.set(key, url);
      return { mode: 'data', url };
    }

    function replaceImagesInHtml(html) {
      if (!html || typeof html !== 'string' || !/<img\b[^>]*\ssrc\s*=/i.test(html)) return html;
      const matches = html.match(IMG_TAG_RE) || [];
      for (let i = 0; i < matches.length; i++) {
        const tag = matches[i];
        const m = tag.match(IMG_SRC_PARTS_RE);
        if (!m) continue;
        const srcVal = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : '');
        if (/^(data:|https?:|blob:)/i.test(srcVal.trim())) continue;
        const resolved = resolveImageEntry(srcVal);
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

    if (Array.isArray(bank.questions)) {
      for (let i = 0; i < bank.questions.length; i++) {
        const q = bank.questions[i];
        if (!q) continue;
        if (q.question) q.question = replaceImagesInHtml(q.question);
        if (q.analysis) q.analysis = replaceImagesInHtml(q.analysis);
        if (Array.isArray(q.options)) {
          for (let j = 0; j < q.options.length; j++) {
            if (q.options[j] && q.options[j].text) {
              q.options[j].text = replaceImagesInHtml(q.options[j].text);
            }
          }
        }
      }
    }
    if (bank.description) bank.description = replaceImagesInHtml(bank.description);
    if (useBlobStore && extractedMap.size > 0) {
      bank._extractedImages = Array.from(extractedMap.values());
    }
    return bank;
  }

  // Revision boundaries use package IDs for matching, local IDs for every
  // learning store. Never recycle a retired local ID for a different question.
  const digest = data => bytesToLowerHex(sha256RawBytes(typeof data==='string' ? new TextEncoder().encode(data) : new Uint8Array(data)));
  const plainStem = html => String(html||'').replace(/<[^>]*>/g,' ').replace(/&nbsp;|\s+/g,' ').trim();
  const answerString = q => Array.isArray(q.answer) ? [...q.answer].sort().join('') : String(q.answer || '');
  const packageId = q => String(q.packageId || q.id);
  const revisionKey = bank => bank.revision || bank.contentStamp || 'legacy';
  function inlineDigest(src) {
    if (!src?.startsWith('data:image/') || !src.includes(';base64,')) return '?';
    try { return digest(base64ToBytes(src.split(',')[1])); } catch (_) { return '?'; }
  }

  function imageSignatures(q, hashes) {
    return [q.question,...q.options.map(o=>o.text),q.analysis].flatMap(html=>
      Array.from(String(html||'').matchAll(/<img\b[^>]*>/gi), ([tag])=>{
        const key=tag.match(/data-qzimg="([^"]+)"/)?.[1]?.replace(/&amp;/g,'&');
        const src=tag.match(/\bsrc=["']([^"']+)/i)?.[1];
        return key ? hashes[key] || '?' : inlineDigest(src);
      }));
  }

  // Apple-compatible packages embed the same images in data URLs.
  function packageStamp(bank) {
    const questions=bank.questions.map(item=>{
      const {packageId:unused,recheckSince,...q}=item;
      q.id=packageId(item);
      const images=imageSignatures(q,bank.imageHashes);
      if (!images.length) return q;
      const strip=t=>String(t||'').replace(/<img\b[^>]*>/gi,'<img>');
      return {...q,images,question:strip(q.question),analysis:strip(q.analysis),
        options:q.options.map(o=>({...o,text:strip(o.text)}))};
    });
    return digest(JSON.stringify([bank.name,bank.chapters,questions,bank.withdrawn,bank.baseRevision]));
  }

  function revisionPlan(old,bank) {
    const describe=(q,b)=>{
      const choices=q.options.map(o=>{
        const hashes=imageSignatures({question:o.text,options:[]},b.imageHashes||{});
        return plainStem(o.text)+(hashes.length?JSON.stringify(hashes):'');
      });
      const stem=plainStem(q.question), images=imageSignatures(q,b.imageHashes||{});
      const signature=JSON.stringify([q.type,stem,[...choices].sort(),images]);
      return {q,choices,stem,images,signature};
    };
    const before=old.questions.map(q=>describe(q,old)), after=bank.questions.map(q=>describe(q,bank));
    const byId=new Map(before.map(x=>[packageId(x.q),x]));
    const unique=items=>{
      const map=new Map();
      for (const x of items) map.set(x.signature,map.has(x.signature)?null:x);
      return map;
    };
    const left=unique(before),right=unique(after);
    const trusted=!!old.stableBankId && old.stableBankId===bank.stableBankId;
    // Only local editor records carry the draft. Never trust a publisher flag.
    const editing=bank.documentDraft?.version===1&&((trusted&&old.documentDraft?.version===1)||
      (old.localJson&&bank.localJson&&!old.stableBankId&&!bank.stableBankId));
    const localIds=editing&&new Map(before.map(x=>[x.q.id,x]));
    const restored=new Set();
    const matched=new Set(), reserved=new Set([...old.questions.map(q=>q.id),...(old.retired||[]).map(q=>q.id)]);
    const changes=[],remap=Object.create(null),aliases=Object.create(null),retest=[],affected=[];
    const line=(kind,q,prior,detail='')=>changes.push({kind,id:q.id,oldId:prior?.id,
      title:plainStem(q.question).slice(0,140),detail});
    for (const item of after) {
      const q=item.q, incoming=packageId(q);
      const candidate=editing ? localIds.get(incoming) : trusted ? byId.get(incoming) : right.get(item.signature) && left.get(item.signature);
      const prev=candidate?.q;
      // Ambiguous options and substituted stems are quarantined, even when a publisher reused an ID.
      const sameOptions=prev && item.choices.length===candidate.choices.length &&
        new Set(item.choices).size===item.choices.length && item.choices.every(t=>t && candidate.choices.includes(t));
      const localEdit=editing&&prev&&prev.id===incoming;
      const safe=localEdit || prev && prev.type===q.type && sameOptions && !item.images.includes('?') &&
        (item.stem===candidate.stem || (trusted && q.meta?.reason && q.meta.changedIn===bank.revision));
      if(editing&&!prev&&old.retired?.some(r=>r.id===incoming)&&old.documentDraft?.rows.some(r=>r.id===incoming&&r.removed)){
        restored.add(incoming);q.recheckSince=bank.importedAt;
        line('恢复',q);affected.push(q.id);retest.push(q.id);
      } else if (!safe) {
        let id=incoming;
        while (reserved.has(id)) id='new_'+fnv1a(id+bank.contentStamp);
        q.id=id;
        line('新增',q);
        affected.push(id);
      } else {
        q.id=prev.id;
        matched.add(prev.id);
        if (!trusted&&!editing) line('内容匹配',q,prev,prev.id+' → '+incoming+' · 题干、选项和图片唯一');
        const map=localEdit&&!sameOptions?{}:Object.fromEntries(prev.options.map((o,i)=>[o.key,q.options[item.choices.indexOf(candidate.choices[i])].key]));
        if (Object.keys(map).some(k=>map[k]!==k)) {
          remap[q.id]=map;
          line('换序',q,prev,Object.entries(map).map(([a,b])=>a+'→'+b).join(' '));
        }
        const previous=prev.options.length ? mapLetters(answerString(prev),map) : answerString(prev);
        const correct=answerString(q);
        const changed=previous!==correct, text=item.stem!==candidate.stem||(localEdit&&(!sameOptions||prev.type!==q.type));
        const image=JSON.stringify(item.images)!==JSON.stringify(candidate.images);
        if (changed) line('改答案',q,prev,previous+' → '+correct+' '+(q.meta?.reason||''));
        if (image) line('换图',q,prev);
        if (text) line('改文',q,prev,'原题 '+candidate.stem.slice(0,140));
        if (prev.chapterId!==q.chapterId || prev.sectionId!==q.sectionId) line('移章',q,prev,prev.chapterTitle+' → '+q.chapterTitle);
        if (prev.analysis!==q.analysis || prev.meta?.reviewStatus!==q.meta?.reviewStatus) line('校订',q,prev,q.meta?.reason);
        if (changed || text || image) {
          retest.push(q.id);
          q.recheckSince=bank.importedAt;
        } else if (prev.recheckSince) q.recheckSince=prev.recheckSince;
        if (changes.at(-1)?.id===q.id && changes.at(-1).kind!=='内容匹配') affected.push(q.id);
      }
      reserved.add(q.id);
      if (incoming!==q.id) { q.packageId=incoming; aliases[incoming]=q.id; }
    }
    const removed=old.questions.filter(q=>!matched.has(q.id));
    for (const q of removed) line('移出',q,q,'已删除、撤回或无法唯一对应，保留旧记录');
    const retired=[...(old.retired||[]).filter(r=>!restored.has(r.id)),...removed.map(q=>({id:q.id,revision:revisionKey(old),source:q.meta?.source,
      title:plainStem(q.question).slice(0,250),answer:answerString(q)}))];
    return {changes,remap,aliases,retest,affected,retired};
  }

  function mapLetters(value,map,order=false) {
    if (!map || !value || !/^[A-Z]+$/.test(value)) return value;
    const list=[...value].map(k=>map[k]||k);
    return (order ? list : list.sort()).join('');
  }

