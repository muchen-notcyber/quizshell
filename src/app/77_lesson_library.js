// [分片→app.js] 课程资料：词语境与词源、讲解来源对照卡片、材料保存与合并、删除题库时的笔记存档｜只改分片；改完 npm run build:app
QuizFeatures.define(class LessonLibrary {
  wordContext(q,word,meaning) {
    const bank=this.getCurrentBank();
    const sentence=this.stripHtml(this.readingText(q));
    const form=sentence.match(/[a-z'-]+/gi)?.find(w=>w.toLowerCase()===word.toLowerCase())||word;
    return {bankId:String(bank.id),qid:String(q.id),revision:String(bank.revision||bank.contentStamp||''),
      sentence:sentence.slice(0,1600),form,meaning:String(meaning||'').slice(0,500)};
  }

  mergeWordContexts(...lists) {
    const map=new Map();
    for (const list of lists) if (Array.isArray(list)) for (const c of list) {
      if (!c?.qid || !c.sentence) continue;
      const entry={};
      for (const k of ['bankId','qid','revision','sentence','form','meaning']) entry[k]=String(c[k]||'').slice(0,1600);
      map.set(JSON.stringify(entry),entry);
    }
    return [...map.values()];
  }

  wordSourceSegments(sentence,word) {
    const text=String(sentence||''),term=String(word||'').trim();
    if(!term)return [[text,false]];
    const escaped=term.split(/\s+/).map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s+');
    const pattern=new RegExp("(^|[^a-z0-9'-])("+escaped+")(?=$|[^a-z0-9'-])",'gi');
    const parts=[];let end=0;
    for(const hit of text.matchAll(pattern)) {
      const start=hit.index+hit[1].length;
      if(start>end)parts.push([text.slice(end,start),false]);
      parts.push([hit[2],true]);end=start+hit[2].length;
    }
    if(end<text.length || !parts.length)parts.push([text.slice(end),false]);
    return parts;
  }

  openWordSources(item) {
    if (this.examSession || !item) return;
    const bank=this.getCurrentBank(),body=this.studyPanel(item.word+' · 原句');
    const add=(tag,text,fn)=>this.studyElement(body,tag,text,fn);
    this.markStudyHint();
    const match=w=>w.toLowerCase()===item.word.toLowerCase();
    const hits=[],byId=new Map();
    for (const q of bank.questions) {
      byId.set(String(q.id),q);
      const term=q.vocabList?.find(v=>match(v.word));
      if (term || String(q.id)===String(item.sourceQuestionId) ||
          this.wordSourceSegments(this.stripHtml(q.question),item.word).some(part=>part[1])) hits.push(this.wordContext(q,item.word,term?.meaning));
    }
    const all=this.mergeWordContexts(hits,item.contexts);
    const sourceBanks=new Map((this.banks||[bank]).map(b=>[String(b.id),b]));
    for(const id of new Set(all.map(c=>c.bankId)))if(sourceBanks.has(id))this.loadBankData(id);
    const wrong=c=>(this.wrongCountsMap?.[c.bankId]?.[c.qid]||0)>0 || this.userAnswersMap?.[c.bankId]?.[c.qid]?.isCorrect===false;
    all.sort((a,b)=>Number(wrong(b))-Number(wrong(a)));
    const heading=add('header');heading.className='v4-word-heading';
    this.studyElement(heading,'h3',item.word);this.studyElement(heading,'span',item.meaning||'暂无专业释义').className='v4-word-meaning';
    if (!all.length) add('p','原题不可用');
    for (const c of all) {
      const source=sourceBanks.get(c.bankId);
      const q=String(bank.id)===c.bankId ? byId.get(c.qid) : source?.questions?.find(q=>String(q.id)===c.qid);
      const card=add('article');card.className='v4-word-source'+(wrong(c)?' was-wrong':'');
      this.studyElement(card,'small',[wrong(c)?'曾答错':'原题语境',c.revision,c.meaning].filter(Boolean).join(' · '));
      const sentence=this.studyElement(card,'p');
      this.wordSourceSegments(c.sentence,item.word).forEach(([text,highlight])=>this.studyElement(sentence,highlight?'mark':'span',text));
      if (q || source?._lazyStub) this.studyElement(card,'button','回到原题 → '+c.qid,()=>this.lessonVisit(q||{id:c.qid},c.bankId));
      else this.studyElement(card,'small','原题不可用');
    }
    if (hits.length) add('button','保存本库原句与专业义',()=>{
      item.contexts=all;item.updatedAt=Date.now();this.saveUserVocab();this.showToast('已保存原句');
    });
  }

  lessonVisit(q,bankId=this.currentBankId) {
    this._tool('study-modal').classList.remove('open');
    return this.visitBankQuestion(bankId,q.id);
  }

  readLessonArchive() {
    return this.mergeArchive([],userStoreBridge.read('lessonArchive','quiz_lesson_archive',[]));
  }

  mergeArchive(left,right) {
    const entries=new Map();
    for (const list of [left,right]) if (Array.isArray(list)) for (const row of list) {
      if (row && typeof row.text==='string' && row.text) {
        const item={name:String(row.name||'').slice(0,200),text:row.text.slice(0,20000)};
        entries.set(JSON.stringify(item),item);
      }
    }
    return [...entries.values()];
  }

  archiveStudyNotes(id) {
    const bank=this.banks.find(b=>String(b.id)===String(id));
    if (!bank) return;
    const saved=[],name=bank.name+' · '+(bank.revision||id);
    const notes=userStoreBridge.read('notes:'+id,'quiz_notes_v1_'+id,{});
    for (const [qid,n] of Object.entries(notes)) {
      for (const v of [n,...(n.versions||[])]) saved.push({name:name+' · '+qid,text:v.text});
    }
    for (const item of this.readVocabListForBackup(id)) {
      saved.push({name,text:item.word+' · '+item.meaning});
      for (const c of item.contexts||[]) saved.push({name,text:c.form+' · '+c.meaning+'\n'+c.sentence});
    }
    for (const m of this.learningBook(id).materials) saved.push({name:name+' · '+m.kind,text:m.text});
    if (saved.length) return this.mergeArchive(this.readLessonArchive(),saved);
  }

  // Immutable source snapshots travel inside the existing per-bank v2 learning backup.
  mergeMaterials(book,sources) {
    const records=new Map();
    for (const b of sources) if (Array.isArray(b.materials)) for (const m of b.materials) {
      if (!m || !['ai','cloze','digest'].includes(m.kind) || typeof m.text!=='string' || !m.text.trim() ||
          typeof m.id!=='string' || !m.id || !Number.isSafeInteger(m.time)) continue;
      const row={kind:m.kind,id:m.id.slice(0,160),time:m.time};
      for (const k of ['qid','revision','stamp','snapshot','text','answer','source','order','tag']) {
        row[k]=String(m[k]||'').slice(0,k==='text'||k==='snapshot'?20000:512);
      }
      const previous=records.get(row.id);
      if (!previous || JSON.stringify(row)>JSON.stringify(previous)) records.set(row.id,row);
    }
    book.materials=[...records.values()].sort((a,b)=>a.time-b.time||a.id.localeCompare(b.id));
  }

  lessonSource(q,bank=this.getCurrentBank()) {
    const importer=window.ShellImporter;
    const images=importer?.imageSignatures?.({...q,options:q.options||[]},bank.imageHashes||{})||[];
    const revision=String(q.revision||bank.revision||bank.contentStamp||'旧版');
    const strip=s=>String(s||'').replace(/<img\b[^>]*>/gi,'[图]');
    const data=[q.packageId||q.id,strip(q.question),(q.options||[]).map(o=>[o.key,strip(o.text)]),
      q.answer,q.blanks,q.points,strip(q.analysis),images,q.meta,q.diagram];
    const stamp=importer?.digest?.(JSON.stringify(data))||'';
    const snapshot=[this.stripHtml(strip(q.question)),...data[2].map(([k,v])=>k+'. '+this.stripHtml(v)),
      '题库原键 '+(q.answer||''),...images.map(h=>'图 '+h.slice(0,12))].join('\n').slice(0,20000);
    return {qid:String(q.id),revision,stamp,snapshot,source:Object.values(q.meta?.source||{}).filter(Boolean).join(' · ')||bank.name};
  }

  saveMaterial(kind,text,meta) {
    const b=this.learningBook();
    if (b.materials.some(m=>m.kind===kind && m.text===text && m.stamp===meta.stamp && m.qid===meta.qid &&
        m.order===(meta.order||'') && m.answer===(meta.answer||'') && m.revision===meta.revision)) return;
    this.mergeMaterials(b,[b,{materials:[{...meta,kind,text,id:this.newStudyId(),time:meta.time||Date.now()}]}]);
    this.saveLearningBook();
  }

  showLessonSources(q,container,note) {
    if (this.examSession?.view==='running' || !container?.ownerDocument) return;
    const items=this.learningBook().materials.filter(m=>m.kind==='ai' && m.qid===String(q.id));
    const source=items.length || note?.text?.includes('—— AI ')?this.lessonSource(q):null;
    const card=(label,text)=>{
      const d=document.createElement('details');d.className='lesson-source';
      this.studyElement(d,'summary',label);
      this.studyElement(d,'p',text);
      container.prepend(d);
      return d;
    };
    if (this.readingText(q)!==q.question) card('原题附注 · 答后查看',this.stripHtml(q.question));
    if (q.meta?.reviewStatus==='pending') {
      card('待核 · 暂按题库原答案 '+q.meta.sourceAnswer+' 判分',q.meta.reason).open=true;
    }
    if (!items.length && note?.text?.includes('—— AI ')) card('旧 AI 笔记 · 版本未知，请核对',source.snapshot);
    for (const m of items) {
      const stale=!m.stamp || m.stamp!==source.stamp || m.revision!==source.revision;
      const d=card((stale?'可能过期 · 对照新旧题目':'本地精选')+' · AI 推断 · '+m.revision,
        [m.source,new Date(m.time).toLocaleString(),'生成时显示顺序（原键） '+m.order,m.text].join('\n'));
      if (stale) this.studyElement(d,'p','旧版\n'+m.snapshot+'\n当前\n'+source.snapshot);
      else if (navigator.onLine===false && m===items.at(-1)) d.open=true;
      if (stale && !this.examSession) this.studyElement(d,'button','保留原文，重新讲解',()=>window.AIAssistant?.onEntryClick());
    }
  }
}, {
  inputs: '_tool banks currentBankId examSession userAnswersMap wrongCountsMap',
  services: 'getCurrentBank learningBook loadBankData markStudyHint newStudyId readVocabListForBackup readingText' + ' ' +
    'saveLearningBook saveUserVocab showToast stripHtml studyElement studyPanel visitBankQuestion'
});
