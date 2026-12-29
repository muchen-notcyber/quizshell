// [分片→app.js] 换机迁移：设备识别、笔记版本头、迁移字段与迁移计划｜只改分片；改完 npm run build:app
QuizFeatures.define(class Transfer {
  transferDevice() {
    const ua=window.navigator?.userAgent||'';
    const type=/iPad|Tablet/i.test(ua)?'平板':/iPhone|Mobile|Android/i.test(ua)?'手机':'电脑';
    let id=safeStorage.get('quiz_transfer_id');
    if (!id) {
      id=this.newStudyId().slice(-6);
      safeStorage.set('quiz_transfer_id',id);
    }
    return type+' '+id;
  }

  transferPosition(id) {
    const p=this.getPracticeProgress(id),last=p.last;
    if (!last || last.filterMode!=='all') return;
    const key=JSON.stringify([String(id),String(last.chapterId??'all'),last.sectionId==null?null:String(last.sectionId),'all',null,null,false]);
    const pos=p.positions[key];
    if (pos?.questionId) return {device:this.transferDevice(),qid:pos.questionId,index:pos.index};
  }

  noteSignature(note) {
    return 'old-'+this._webdavFastHash(note.text+'@'+(note.updatedAt||0));
  }

  // Each edit names the heads it supersedes. A replay or a clock jump is not a resolution.
  mergeNoteHeads(id,a,b,l,r,out) {
    if (!a?.heads?.length && !b?.heads?.length) return false;
    const normalize=(meta,note)=>{
      if (meta?.heads?.length) return meta;
      if (note && !meta?.deleted) return {updatedAt:note.updatedAt,heads:[this.noteSignature(note)],seen:[],deleted:false};
      if (meta?.deleted) return {...meta,heads:['deleted-'+meta.updatedAt],seen:[]};
    };
    const x=normalize(a,l),y=normalize(b,r);
    const use=(m,n)=>{
      if (!m) return false;
      out.syncMeta.notes[id]=m;
      if (!m.deleted && n) out.notes[id]=n;
      return true;
    };
    const covers=(u,v)=>!v || u && v.heads.every(h=>u.seen.includes(h)||u.heads.includes(h));
    if (covers(x,y) && (!covers(y,x) || l?.text===r?.text)) return use(x,l);
    if (covers(y,x) && !covers(x,y)) return use(y,r);
    if (!x || !y) return false;
    const seen=[...new Set([...x.seen,...y.seen])].sort();
    const heads=[...new Set([...x.heads,...y.heads])].filter(h=>!seen.includes(h)).sort();
    const updatedAt=Math.max(x.updatedAt,y.updatedAt);
    const meta={updatedAt,heads,seen,deleted:x.deleted && y.deleted};
    if (meta.deleted) return use({...meta,deletedAt:updatedAt});
    if (x.deleted || y.deleted || x.deleteConflict || y.deleteConflict) meta.deleteConflict=true;
    const variants=new Map();
    for (const n of [l,r]) {
      if (!n) continue;
      for (const v of n.versions && !n.resolvedAt?n.versions:[n]) {
        variants.set(v.text,{text:v.text,updatedAt:Math.max(v.updatedAt,variants.get(v.text)?.updatedAt||0)});
      }
    }
    const versions=[...variants.values()].sort((p,q)=>q.updatedAt-p.updatedAt || (p.text<q.text?-1:1));
    if (!versions.length) return false;
    const note={text:versions.map(v=>v.text).join('\n\n--- [另一设备笔记] ---\n').slice(0,20000),updatedAt};
    if (versions.length>1) note.versions=versions;
    return use(meta,note);
  }

  transferFields() {
    return {answers:'作答与学习轨迹',wrong:'错题与错因',notes:'笔记与版本',vocab:'生词与原句',materials:'个人讲解与卡片',
      favorites:'收藏',playlists:'题单',plan:'计划与今日任务',exam:'已交模考'};
  }

  // 先拒绝会被清洗器丢弃的非空数据，避免将损坏的备份解释成清空指令。
  checkRestoreEntries(id,b) {
    const invalid = label => { throw Error(id+' · '+label+'条目异常'); };
    if ('favorites' in b && (!b.favorites || typeof b.favorites!=='object' ||
        Array.isArray(b.favorites) || Object.values(b.favorites).some(v=>v!==true))) invalid('收藏');
    for (const k of ['wrongCounts','wrongStreaks']) {
      if (b[k] && Object.values(b[k]).some(n=>!Number.isSafeInteger(Number(n)) || Number(n)<0 ||
          !['number','string'].includes(typeof n) || !String(n).trim())) invalid(k);
    }
    if (b.wrongCauses && Object.values(b.wrongCauses).some(v=>typeof v!=='string' || !v.trim())) invalid('错因');
    if (Array.isArray(b.playlists) && b.playlists.some(p=>!Array.isArray(p?.questionIds))) invalid('题单');
    if (Array.isArray(b.examHistory) && b.examHistory.some(h=>!h || typeof h!=='object' || Array.isArray(h))) invalid('模考');
    if (b.fsrs && Object.values(b.fsrs).some(c=>!c || typeof c!=='object' || Array.isArray(c))) invalid('复习卡');
  }

  // Reject invalid containers before interpreting an empty map as an explicit replacement.
  inspectTransfer(payload) {
    if (!payload?.banks || typeof payload.banks!=='object' || Array.isArray(payload.banks) ||
        (payload.version!=null && ![1,2].includes(Number(payload.version)))) throw Error('不支持的备份格式');
    const unsafe=k=>!k || ['__proto__','prototype','constructor'].includes(k);
    const validMap=v=>v && typeof v==='object' && !Array.isArray(v) && !Object.keys(v).some(unsafe);
    for (const k of ['banks','vocabByBank','bankRefs','dailyStats','settings']) {
      if (k in payload && !validMap(payload[k])) throw Error('字段损坏 · '+k);
    }
    for (const [id,b] of Object.entries(payload.banks)) {
      if (!validMap(b)) throw Error('题库记录损坏 · '+id);
      for (const k of ['notes','syncMeta','answers','wrongCounts','learning','favorites','fsrs','wrongCauses','wrongStreaks']) {
        if (k in b && !validMap(b[k])) throw Error(id+' · '+k+' 无效');
      }
      for (const k of ['examHistory','examChapters','playlists']) if (k in b && !Array.isArray(b[k])) throw Error(id+' · '+k+' 无效');
      for (const [k,clean] of [['notes',this.sanitizeBackupNotes],['answers',this.sanitizeBackupAnswers]]) {
        if (b[k] && Object.keys(clean.call(this,b[k])).length!==Object.keys(b[k]).length) throw Error(id+' · '+k+' 条目异常');
      }
      this.checkRestoreEntries(id,b);
      if (b.learning?.wrongCleared != null && (!validMap(b.learning.wrongCleared) ||
          Object.values(b.learning.wrongCleared).some(t=>!Number.isSafeInteger(t) || t<=0 || t>=8640000000000000))) {
        throw Error(id+' · 错题移出时间异常');
      }
      if (b.learning?.history && (!validMap(b.learning.history) || Object.values(b.learning.history).some(v=>!Array.isArray(v)))) throw Error('学习轨迹损坏');
      if (b.learning) {
        const clean=this.mergeLearningBook(null,b.learning,id);
        if (b.learning.materials && (!Array.isArray(b.learning.materials) ||
            clean.materials.length!==new Set(b.learning.materials.map(m=>m?.id)).size)) throw Error('个人材料损坏');
        for (const [qid,list] of Object.entries(b.learning.history||{})) {
          const watermark=Math.max(clean.deleted[qid]||0,clean.clearedAt);
          const retained=new Set((clean.history[qid]||[]).map(c=>c.attemptId));
          if (list.some(r=>!r?.attemptId || !r.answeredAt || (r.answeredAt>watermark && !retained.has(r.attemptId)))) throw Error('学习轨迹条目异常 · '+qid);
        }
      }
    }
    if (payload.lessonArchive && (!Array.isArray(payload.lessonArchive) || payload.lessonArchive.some(r=>!r?.text))) throw Error('离库文字损坏');
    for (const list of Object.values(payload.vocabByBank||{})) {
      if (!Array.isArray(list) || list.some(w=>!this.sanitizeBackupVocabEntry(w))) throw Error('生词数据损坏');
    }
  }

  planTransfer(raw,opts={}) {
    const data=JSON.parse(JSON.stringify(raw));
    // Do not validate or migrate the retired field, including malformed legacy values.
    for (const bank of Object.values(data.banks || {})) {
      if (bank && typeof bank === 'object') {
        delete bank.inks;
        delete bank.dailyGoalToday;
        delete bank.confidence;
      }
    }
    this.inspectTransfer(data);
    const mode=opts.mode==='overwrite'?'overwrite':'merge', full=mode==='overwrite';
    // Plans must not retain live references that edits can mutate during async recovery work.
    const local=JSON.parse(JSON.stringify(this.buildBackupPayload()));
    const selected=new Set(opts.fields||Object.keys(this.transferFields()));
    const enabled=k=>selected.has(k);
    const out={banks:{},vocabByBank:{}}, pending=[], rows=[];
    const ids=Object.keys({...data.banks,...data.vocabByBank});
    const direct=new Set(ids.filter(id=>this.banks.some(b=>String(b.id)===id)));
    const targets=new Set();
    for (const key of ids) {
      if (opts.ids && !opts.ids.includes(key)) continue;
      const src=data.banks[key]||data.bankRefs?.[key]||{};
      const legacyVocab=!data.vocabByBank && Array.isArray(data.vocab) && data.vocab.length;
      const list=data.vocabByBank?.[key]??(legacyVocab && (ids.length===1 || key===String(this.currentBankId))?data.vocab:null);
      const id=this.buildBackupBankRemap({banks:{[key]:src}}).remap[key]||key;
      const bank=this.banks.find(b=>String(b.id)===id);
      const name=src.name||key;
      let b=src;
      try {
        if (bank && !bank.stableBankId && key!==id && !src.contentStamp &&
            String(bank.name).replace(/\s/g,'')!==String(src.name).replace(/\s/g,'')) throw Error('旧库仅简称相似，请核对完整名称');
        if (!bank || targets.has(id) || (key!==id && direct.has(id))) throw Error('缺少唯一匹配的题库');
        if (bank.stableBankId || bank.revisionMaps || b.stableBankId || b.contentStamp) b=window.ShellImporter.translateBackup(bank,b);
        targets.add(id);
      } catch(e) {
        pending.push({key,name,error:e.message,payload:{version:data.version,banks:{[key]:src},vocabByBank:list?{[key]:list}:{}}});
        continue;
      }
      const old=local.banks[id], next=full?JSON.parse(JSON.stringify(old)):{};
      const writes=new Set();
      const storeKeys={answers:'answers',fsrs:'fsrs',wrongCounts:'wrong_counts',
        wrongCauses:'wrong_causes',wrongStreaks:'wrong_streaks',notes:'notes',favorites:'favorites',
        playlists:'playlists',examHistory:'exam_history',examChapters:'exam_chapters'};
      // Keep identity local even after conversion from an older revision.
      for (const k of ['stableBankId','revision','contentStamp','mappingStamp','name']) next[k]=old[k];
      const detail=[];
      const groups={answers:['answers','fsrs'],wrong:['wrongCounts','wrongCauses','wrongStreaks'],notes:['notes'],
        favorites:['favorites'],playlists:['playlists'],exam:['examHistory','examChapters']};
      for (const [group,keys] of Object.entries(groups)) {
        if (!enabled(group)) continue;
        for (const k of keys) {
          if (!(k in b)) continue;
          writes.add(storeKeys[k]);
          next[k]=b[k];
          const a=old[k]||{},c=b[k]||{};
          const count=Object.keys(c).filter(q=>this._webdavStableStringify(c[q])!==this._webdavStableStringify(a[q])).length;
          const removed=full?Object.keys(a).filter(q=>!Object.hasOwn(c,q)).length:0;
          const labels={answers:'答题摘要',fsrs:'记忆卡',wrongCounts:'错题次数',wrongCauses:'错因',
            wrongStreaks:'连续答对',examChapters:'模考章节',examHistory:'已交模考'};
          if (count || removed) detail.push((labels[k]||this.transferFields()[group])+' 差异 '+count+(removed?'，移除 '+removed:''));
        }
        if (['notes','favorites','playlists'].includes(group) && (b.syncMeta?.[group] || group in b)) {
          writes.add('sync_meta');
          writes.add(group);
          (next.syncMeta ?? (next.syncMeta = {}))[group]=b.syncMeta?.[group]||{};
        }
      }
      for (const [field,group] of Object.entries({history:'answers',deleted:'answers',clearedAt:'answers',wrongCleared:'wrong',prefs:'plan',materials:'materials'})) {
        if (enabled(group) && b.learning && field in b.learning) {
          writes.add('learning');
          (next.learning ?? (next.learning = {}))[field]=b.learning[field];
          if (JSON.stringify(b.learning[field])!==JSON.stringify(old.learning[field])) detail.push(({history:'学习轨迹',deleted:'单题清除记录',clearedAt:'整库清除时间',wrongCleared:'错题移出时间',prefs:'计划偏好',materials:'个人材料'})[field]+'有变化');
        }
      }
      if (enabled('vocab') && Array.isArray(list)) {
        writes.add('vocab');
        out.vocabByBank[id]=list.map(w=>({...w,contexts:this.mergeWordContexts(w.contexts).map(c=>c.bankId===key?{...c,bankId:id}:c)}));
        detail.push('生词 '+(local.vocabByBank[id]?.length||0)+' → 来源 '+list.length);
      }
      out.banks[id]=next;
      rows.push({key,id,name,detail,writes,resume:enabled('answers')?b.resume:null});
    }
    // 双端同步的全局学习记录与题库匹配无关。手动恢复仍遵循预览的字段范围。
    const sync = !full && ['lan','cloud','webdav'].includes(opts.channel);
    if (opts.global !== false && (sync || !pending.length)) {
      for (const k of ['lessonArchive','dailyStats','examPlanConfig']) if (k in data) out[k]=data[k];
      if (sync && data.settings?.dailyGoal != null) {
        const { dailyGoal, dailyGoalUpdatedAt } = data.settings;
        out.settings = { dailyGoal, dailyGoalUpdatedAt };
      }
    }
    if (!pending.length && opts.settings && full) {
      if (data.settings) out.settings=data.settings;
      if (data.examConfig && typeof data.examConfig==='object' && !Array.isArray(data.examConfig)) out.examConfig=data.examConfig;
    }
    return {local,out,rows,mode,pending};
  }
}, {
  inputs: 'banks currentBankId',
  services: '_webdavFastHash _webdavStableStringify buildBackupBankRemap buildBackupPayload getPracticeProgress' + ' ' +
    'mergeLearningBook mergeWordContexts newStudyId sanitizeBackupAnswers sanitizeBackupNotes' + ' ' +
    'sanitizeBackupVocabEntry'
});
