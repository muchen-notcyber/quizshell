// [分片→app.js] 题库修订：修订角标与详情、修订后成绩、修订中心与问题上报｜只改分片；改完 npm run build:app
QuizFeatures.define(class BankRevision {
  renderRevisionBadge(q) {
    const el=document.getElementById('revision-badge');
    if (!el) return;
    const labels=[];
    if (q?.meta?.reviewStatus==='pending') labels.push('待核 · 按原作业暂判');
    if (q?.meta?.reviewStatus==='corrected') labels.push('已校正');
    if (q?.recheckSince) {
      const rec=this.getCurrentBankAnswers()[q.id];
      if (!rec?.answered || !(rec.updatedAt>=q.recheckSince)) labels.push('题目已修订 · 请复测');
      if (this.getQuestionNote(q.id)?.text) labels.push('请复核旧笔记');
    }
    if (q) {
      const saved=this.learningBook().materials.filter(m=>m.kind==='ai' && m.qid===String(q.id));
      if (saved.length) {
        const s=this.lessonSource(q);
        if (saved.some(m=>m.revision!==s.revision || m.stamp!==s.stamp)) labels.push('旧 AI 讲解可能过期 · 答后对照');
      }
    }
    el.hidden=!labels.length;
    el.textContent=labels.length ? labels.join(' · ')+' ›' : '';
    el.onclick=()=>this.openRevisionHub(q);
  }

  revisionDetails(body,changes) {
    const categories=new Map();
    for (const line of changes) {
      if (!categories.has(line.kind)) categories.set(line.kind,[]);
      categories.get(line.kind).push(line);
    }
    for (const [kind,items] of categories) {
      const details=this.studyElement(body,'details');
      this.studyElement(details,'summary',kind+' · '+items.length);
      let count=0;
      const page=()=>{
        for (const row of items.slice(count,count+30)) {
          this.studyElement(details,'p',row.id+'　'+row.title+(row.detail?'　'+row.detail:''));
        }
        count+=30;
        if (count<items.length) {
          const more=this.studyElement(details,'button','继续查看',()=>{more.remove();page();});
        }
      };
      details.ontoggle=()=>{if (details.open && !count) page();};
    }
  }

  confirmBankRevision(old,bank,plan) {
    this.dom.appToast?.classList.remove('show');
    this.loadBankData(old.id);
    const dialog=document.createElement('dialog');
    dialog.className='revision-preview';
    dialog.setAttribute('aria-label','题库更新预览');
    const add=(tag,text,action)=>this.studyElement(dialog,tag,text,action);
    const title=add('h3','题库更新预览');
    title.tabIndex=-1;
    add('p',old.name+' '+(old.revision||'旧版')+' → '+bank.name+' '+(bank.revision||'新版'));
    const touched=new Set(plan.changes.map(c=>c.oldId).filter(Boolean));
    const records=[...touched].filter(id=>this.userAnswersMap[old.id]?.[id] || this.userNotesMap[old.id]?.[id] ||
      this.userFavoritesMap[old.id]?.[id] || this.learningBook(old.id).history[id]?.length);
    add('p',old.questions.length+' → '+bank.questions.length+' 题 · 涉及已有记录 '+records.length+' 题 · 需复测 '+plan.retest.length+' 题');
    const pending=bank.questions.filter(q=>q.meta?.reviewStatus==='pending').length;
    add('p','待核 '+pending+' 题 · 可用于模考 '+bank.questions.filter(q=>q.meta?.reviewStatus!=='pending' && this.objectiveQuestion(q)).length+' 题');
    const body=add('section');
    this.revisionDetails(body,plan.changes);
    if (bank.documentDraft) add('p','按本机原题 ID 保留记录。全新题目请用新增题。');
    else if (!old.stableBankId) {
      add('p','旧库无稳定标识。确认后只沿用题干、选项及图片唯一匹配的记录。');
      add('button','来源不同，另存独立副本',()=>dialog.close('copy'));
    }
    add('small','移出的题目保留历史。更新会替换本库上一次恢复点。');
    const footer=add('footer');
    this.studyElement(footer,'button','取消',()=>dialog.close('cancel'));
    this.studyElement(footer,'button','确认映射并更新',()=>dialog.close('apply')).className='primary-btn';
    document.body.appendChild(dialog);
    return new Promise(resolve=>{
      dialog.onclose=()=>{dialog.remove();resolve(dialog.returnValue==='copy'?'copy':dialog.returnValue==='apply');};
      dialog.showModal();
      title.focus();
    });
  }

  revisedExamScore(h,lookup) {
    if (!h.paper || !h.questionIds?.length || h.total!==h.questionIds.length || !h.answers) return '';
    let correct=0, changed=0, removed=0;
    for (const id of h.questionIds) {
      const q=lookup.get(String(id));
      if (!q || !h.paper.keys?.[id]) {removed++;continue;}
      const key=this.resolveCanonicalAnswerKeys(q);
      if (key!==h.paper.keys[id]) changed++;
      if (key && this.normalizeAnswerKeys(h.answers[id])===key) correct++;
    }
    if (removed) return '有 '+removed+' 题移出或缺少原答案，仅保留交卷成绩';
    if (!changed) return '';
    const score=Math.round(correct*100/h.total),diff=score-h.score;
    return '按新答案复算 '+score+' 分（'+(diff>0?'+':'')+diff+'） · '+changed+' 题改答案';
  }

  openRevisionHub(q=this.getCurrentQuestion()) {
    const bank=this.getCurrentBank(), id=bank.id;
    const body=this.studyPanel('题库校订与来源');
    const add=(tag,text,action)=>this.studyElement(body,tag,text,action);
    const list=bank.questions;
    const heading=add('p',bank.name+' · '+(bank.revision||'未标版次')+' · '+list.length+' 题');
    if (q) {
      const m=q.meta, src=m?.source;
      add('h4','本题 · '+(q.packageId||q.id));
      const ref=[src?.document,src?.edition,src?.chapter||q.chapterTitle,src?.number||q.bianhao,src?.figure].filter(Boolean);
      add('p',ref.join(' · ')||'未登记原文位置');
      if (m) {
        add('p',({unchecked:'未复核',verified:'已核实',pending:'待核 · 按原作业暂判',corrected:'已校正'})[m.reviewStatus]+
          (m.changedIn?' · '+m.changedIn:'')+(m.tags?.length?' · '+m.tags.join('、'):''));
        const reveal=add('button','查看原答案与校订理由',()=>{
          this.markStudyHint();
          const show=a=>Array.isArray(a)?a.join(''):a;
          reveal.replaceWith(document.createTextNode('原答案 '+show(m.sourceAnswer)+' · 判分答案 '+show(m.gradingAnswer)+'　'+m.reason));
        });
      }
      add('button','报告本题问题',()=>this.reportQuestionIssue(bank,q));
    }
    const round=(title,items)=>{add('button',title+' · '+items.length,()=>this.startPracticeRound(title,items)).disabled=!items.length;};
    add('h4','专项练习');
    round('待核题',list.filter(item=>item.meta?.reviewStatus==='pending'));
    const affected=new Set(bank.lastUpdate?.affected);
    if (bank.lastUpdate) round('本次有变化的题',list.filter(item=>affected.has(item.id)));
    const tags=new Map();
    for (const item of list) for (const tag of item.meta?.tags||[]) {
      if (!tags.has(tag)) tags.set(tag,[]);
      tags.get(tag).push(item);
    }
    if (tags.size) {
      const select=add('select');
      select.setAttribute('aria-label','跨章节考点');
      for (const [tag,items] of tags) this.studyElement(select,'option',tag+' · '+items.length).value=tag;
      add('button','按考点跨章练习',()=>this.startPracticeRound(select.value,tags.get(select.value)));
    }
    if (bank.lastUpdate) {
      add('h4','最近一次更新');
      this.revisionDetails(body,bank.lastUpdate.changes);
      if (bank.retired?.length) add('button','查看移出题目与旧记录 · '+bank.retired.length,()=>{
        const panel=this.studyPanel('移出题目 · 保留历史');
        this.revisionDetails(panel,bank.retired.map(item=>{
          const rec=this.getCurrentBankAnswers()[item.id], note=this.getQuestionNote(item.id);
          return {...item,kind:'旧记录',detail:[item.source?.document,'原答案 '+item.answer,
            rec?.selected?'曾选 '+rec.selected:'',this.learningState(item.id).list.length+' 次作答',note?.text].filter(Boolean).join(' · ')};
        }));
      });
      add('p','题干或答案变化后，旧笔记和 AI 讲解请对照新版重新核查。');
    }
    if (!bank.stableBankId && String(id).startsWith('imp_')) {
      add('button','选择改名后的旧格式题库更新本库',()=>{
        const input=document.createElement('input');
        input.type='file';input.accept='.bank,.zip,.json';
        input.onchange=async()=>{
          const file=input.files[0];
          if (!file) return;
          this._tool('study-modal').classList.remove('open');
          await window.ShellImporter.importAndApply(new Uint8Array(await file.arrayBuffer()),file.name,null,{legacyTargetId:id});
        };
        input.click();
      });
    }
    const issues=userStoreBridge.read('issues:'+id,'quiz_issues_'+id,[]);
    if (issues.length) add('button','导出离线报错 · '+issues.length,()=>this.downloadTextFile('题目报错.json',JSON.stringify(issues,null,2),'application/json'));
    window.ShellImporter?.hasRecovery?.(id).then(exists=>{
      if (!exists || this.currentBankId!==id || !heading.isConnected || this._tool('study-title').textContent!=='题库校订与来源') return;
      add('button','恢复上一次题库与学习记录',async()=>{
        if (!await this.showConfirm({ title:'恢复上一次题库', message:'恢复到切换前的题库与记录？当前题库及新作答将保存为新的恢复点，再次恢复可以切回。', confirmText:'保留副本并恢复' })) return;
        try {
          await window.ShellImporter.restoreRevision(id);
          this._tool('study-modal').classList.remove('open');
          this.showToast('已恢复，当前版本可从校订页切回');
        } catch(e) { this.showToast(e.message); }
      });
    }).catch(()=>this.showToast('暂时无法读取恢复点'));
  }

  reportQuestionIssue(bank,q) {
    const body=this.studyPanel('报告本题问题');
    const choices=['错字','缺图','答案存疑','解析存疑'].map(text=>{
      const label=this.studyElement(body,'label',text);
      const box=this.studyElement(label,'input');
      box.type='checkbox'; box.value=text;
      return box;
    });
    const note=this.studyElement(body,'textarea');
    note.maxLength=800;note.placeholder='可补充说明或依据';
    this.studyElement(body,'button','离线保存',()=>{
      const types=choices.filter(c=>c.checked).map(c=>c.value);
      if (!types.length) return this.showToast('请选择问题类型');
      const key='issues:'+bank.id, legacy='quiz_issues_'+bank.id;
      const entry={bank:bank.name,stableBankId:bank.stableBankId||bank.id,revision:bank.revision||bank.contentStamp,
        questionId:q.packageId||q.id,source:q.meta?.source,types,note:note.value.trim(),createdAt:Date.now()};
      const ok=userStoreBridge.write(key,[...userStoreBridge.read(key,legacy,[]),entry],legacy);
      if (!ok) return this.showToast('保存失败，请检查空间');
      this.openRevisionHub(q);
      this.showToast('已保存，可在校订页统一导出');
    });
  }
}, {
  inputs: '_tool currentBankId dom userAnswersMap userFavoritesMap userNotesMap',
  elements: 'appToast',
  services: 'downloadTextFile getCurrentBank getCurrentBankAnswers getCurrentQuestion getQuestionNote' + ' ' +
    'learningBook learningState lessonSource loadBankData markStudyHint normalizeAnswerKeys' + ' ' +
    'objectiveQuestion resolveCanonicalAnswerKeys showConfirm showToast startPracticeRound studyElement' + ' ' +
    'studyPanel'
});
