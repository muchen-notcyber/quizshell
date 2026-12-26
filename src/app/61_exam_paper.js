// [分片→app.js] 试卷练习：客观题组卷、章节范围、组卷预览、计时、标记检查与结果｜只改分片；改完 npm run build:app
  objectiveQuestion(q) {
    if (!q || !Array.isArray(q.options) || q.options.length<2 ||
        !['single','multiple','judge','indefinite'].includes(q.type || 'single')) return false;
    const answer=this.resolveCanonicalAnswerKeys(q);
    return !!answer && [...answer].every(key=>q.options.some(o=>o?.key===key && String(o.text||'').trim()));
  }

  paperChapters() {
    const chapters=this.getCurrentBank()?.chapters||[];
    const selected=new Set((this.examSelectedChapters||[]).map(String));
    return this.examConfig.scope==='custom' ? chapters.filter(c=>selected.has(String(c.id))) : chapters;
  }

  initPaperSettings() {
    if (!this._tool) return;
    this._paperValues=new Map();
    const host=this._tool('paper-settings');
    host.open=false;
    this._tool('paper-mode').value='random';
    this._tool('paper-source').selectedIndex=0;
    this._tool('paper-keep').checked=false;
    this._tool('paper-pending').checked=false;
    host.oninput=e=>{
      if (e.target.dataset.chapter) this._paperValues.set(e.target.dataset.chapter,e.target.value);
      this.previewPaper(e.target.id==='paper-mode');
    };
  }

  previewPaper(rebuild=true) {
    if (!this._tool || !this._paperValues) return;
    const bank=this.getCurrentBank(), chapters=this.paperChapters();
    if (!bank) return;
    const rows=this._tool('paper-rows'), mode=this._tool('paper-mode').value;
    if (rebuild) {
      rows.replaceChildren();
      if (mode!=='random') for (const c of chapters) {
        const key=String(c.id);
        const label=this.studyElement(rows,'label',c.title);
        const input=this.studyElement(label,'input');
        input.type='number'; input.min='0';input.step=mode==='fixed'?'1':'0.01';
        input.dataset.chapter=key;
        input.value=this._paperValues.get(key)??'0';
        this.studyElement(label,'small','');
      }
    }
    const selected=new Set(chapters.map(c=>String(c.id)));
    const pool=bank.questions.filter(q=>this.examConfig.scope!=='custom'||selected.has(String(q.chapterId)));
    const filtered=this.runHook('exam:filterPool',pool,{app:this,bank,config:this.examConfig})||pool;
    const result=this.composePaper(filtered,false);
    const pending=filtered.filter(q=>q.meta?.reviewStatus==='pending' && this.objectiveQuestion(q)).length;
    const notice=this._tool('paper-excluded');
    notice.hidden=!pending;
    notice.textContent=(this._tool('paper-pending').checked?'纳入':'排除')+'待核题 '+pending+' 道 · 可用 '+this.eligibleQuestions(filtered).length+' 道';
    this._tool('paper-preview').textContent=result.error || '共 '+result.questions.length+' 题 · 与近三卷的题目重合 '+result.overlap+'%';
    [...rows.querySelectorAll('small')].forEach((el,i)=>{
      const item=result.quotas?.[i];
      el.textContent=item ? item.count+' / 可用 '+item.available+(item.count>item.available?' · 缺 '+(item.count-item.available):''):'';
    });
  }

  composePaper(pool,randomize=true) {
    const cfg=this.examConfig, mode=this._tool?.('paper-mode')?.value||'random';
    const eligible=this.eligibleQuestions(pool);
    if (mode==='random' && cfg.count!=='all' && Number(cfg.count)>eligible.length &&
        pool.some(q=>q.meta?.reviewStatus==='pending') && !this._tool?.('paper-pending')?.checked)
      return {error:'排除待核题后仅剩 '+eligible.length+' 道，请调整题量'};
    const recent=new Set(this.getExamHistory().slice(-3).flatMap(h=>h.questionIds||[]).map(String));
    return this.drawEligiblePaper(eligible,mode,cfg,recent,randomize);
  }

  eligibleQuestions(pool) {
    const includePending=this._tool?.('paper-pending')?.checked;
    const seen=new Set();
    return pool.filter(q=>{
      if (q.meta?.reviewStatus==='withdrawn' || (!includePending && q.meta?.reviewStatus==='pending')) return false;
      const id=String(q.id);
      if (seen.has(id) || !this.objectiveQuestion(q)) return false;
      seen.add(id);
      return true;
    });
  }

  drawEligiblePaper(eligible,mode,cfg,recent,randomize) {
    const keep=this._tool?.('paper-keep')?.checked;
    const avoid=this._tool?.('paper-avoid')?.checked;
    const rank=q=>keep && this.getQuestionWrongCount(q.id)>=2 ? -1 : Number(!!avoid && recent.has(String(q.id)));
    const ordered=(randomize ? this.shuffleArray(eligible) : eligible).sort((a,b)=>rank(a)-rank(b));
    const target=cfg.count==='all'?eligible.length:Number(cfg.count);
    let questions=ordered.slice(0,target), quotas=[];
    if (mode!=='random') {
      const chapters=this.paperChapters();
      const weights=chapters.map(c=>Number(this._paperValues.get(String(c.id))||0));
      const total=weights.reduce((a,b)=>a+b,0);
      if (!total || weights.some(n=>!Number.isFinite(n)||n<0 || (mode==='fixed' && !Number.isSafeInteger(n)))) return {error:'请填写有效的章节配额'};
      if (mode==='ratio' && Math.abs(total-100)>0.000001) return {error:'章节比例相加应为 100%'};
      const counts=mode==='fixed'?weights:this.splitQuota(target,weights);
      const buckets=new Map();
      for (const q of ordered) {
        const id=String(q.chapterId);
        if (!buckets.has(id)) buckets.set(id,[]);
        buckets.get(id).push(q);
      }
      questions=[];
      chapters.forEach((c,i)=>{
        const list=buckets.get(String(c.id))||[];
        quotas.push({id:String(c.id),count:counts[i],available:list.length});
        questions.push(...list.slice(0,counts[i]));
      });
      if (quotas.some(row=>row.available<row.count)) return {quotas,error:'部分章节题量不足，请调低配额或缩小题量'};
    }
    if (!questions.length) return {error:'当前范围没有可判分的客观题'};
    const overlap=Math.round(100*questions.filter(q=>recent.has(String(q.id))).length/questions.length);
    return {questions:randomize?this.shuffleArray(questions):questions,quotas,mode,overlap};
  }

  freezePaper(s,draw,bank) {
    const plan=this.computeBankFsrsPlan(bank.id);
    const shape=[draw.mode,this.examConfig.scope,s.questions.length,s.durationSec,
      s.instantFeedback,draw.quotas.map(c=>[c.id,c.count]),this.examConfig.scope==='custom'?[...this.examSelectedChapters].sort():[]];
    s.paper={id:'exam_'+this.newStudyId(), revision:String(bank.revision || bank.version || ''),
      shape:JSON.stringify(shape),estimate:Number.isFinite(plan?.currentPredictedScore)?plan.currentPredictedScore:null,
      estimatedAt:Date.now(), shuffle:!!this.optionShuffle,overlap:draw.overlap,
      source:draw.mode==='random'?'随机':this._tool('paper-source').value,
      marks:[], times:Object.create(null), changes:Object.create(null), orders:Object.create(null), keys:Object.create(null)};
    for (const q of s.questions) {
      s.paper.keys[q.id]=this.resolveCanonicalAnswerKeys(q);
      s.paper.orders[q.id]=this.getQuestionDisplayView(q,{mode:'exam'}).options.map(o=>o.origKey).join('');
    }
  }

  cleanPaper(raw, ids) {
    if (!raw || typeof raw!=='object') return null;
    const text=(s,max=120)=>typeof s==='string'?s.slice(0,max):'';
    const valid=new Set(ids.map(String));
    const p={id:text(raw.id,64),shape:text(raw.shape,10000),revision:text(raw.revision),source:text(raw.source),
      shuffle:raw.shuffle===true,estimate:Number.isFinite(raw.estimate)&&raw.estimate>=0&&raw.estimate<=100?raw.estimate:null,
      estimatedAt:Number.isSafeInteger(raw.estimatedAt)?raw.estimatedAt:0,overlap:Math.min(100,Math.max(0,Number(raw.overlap)||0)),
      marks:[...new Set((Array.isArray(raw.marks)?raw.marks:[]).filter(id=>valid.has(id)))],
      keys:Object.create(null),times:Object.create(null),changes:Object.create(null),orders:Object.create(null)};
    for (const id of valid) {
      const keys=value=>typeof value==='string' && /^[A-Z]{1,26}$/.test(value)?value:'';
      if (keys(raw.keys?.[id])) p.keys[id]=raw.keys[id];
      if (keys(raw.orders?.[id])) p.orders[id]=raw.orders[id];
      if (Number.isFinite(raw.times?.[id])) p.times[id]=Math.min(86400000,Math.max(0,raw.times[id]));
      if (Array.isArray(raw.changes?.[id])) p.changes[id]=raw.changes[id].slice(0,500).map(keys);
    }
    return p;
  }

  restorePaperOrder(s) {
    if (!s.paper) return;
    for (const [id,order] of Object.entries(s.paper.orders)) s.optionOrderMap['exam_'+s.bankId+'_'+id]=[...order];
  }

  trackExamTime(q) {
    const s=this.examSession;
    if (!s?.paper || s.status!=='running') return;
    const now=Math.min(Date.now(),s.startStamp+s.durationSec*1000);
    if (s.reading) {
      const id=s.reading.id;
      if (s.reading.multi && String(q?.id)!==id && (s.answers[id] || s.paper.changes[id]?.length)) {
        this.rememberExamChoice(s,{id},s.answers[id]||'');
      }
      s.paper.times[id]=(s.paper.times[id]||0)+Math.max(0,now-s.reading.start);
    }
    s.reading=q && !document.hidden && !this._studyBlurred && !this.dom.examSheetOverlay?.classList.contains('open') ? {id:String(q.id),start:now,multi:this.isMultipleQuestion(q)}:null;
  }

  setupExamMark(q) {
    if (!this._tool) return;
    const s=this.examSession,btn=this._tool('paper-mark');
    btn.hidden=!s?.paper || s.view!=='running' || !q;
    if (btn.hidden) return;
    const marks=s.paper.marks,id=String(q.id);
    btn.setAttribute('aria-pressed',String(marks.includes(id)));
    btn.textContent=marks.includes(id)?'★ 待检查':'☆ 待检查';
    btn.onclick=()=>{
      if (s!==this.examSession || s.status!=='running') return;
      if (marks.includes(id)) marks.splice(marks.indexOf(id),1); else marks.push(id);
      this.setupExamMark(q);
      this.saveExamDraft(true);
    };
  }

  examChecks(s) {
    const groups=[[],[],[]];
    if (s.paper) s.questions.forEach((q,i)=>{
      if (!s.answers[q.id]) groups[0].push(i);
      if (s.paper.marks.includes(String(q.id))) groups[1].push(i);
      if (s.paper.changes[q.id]?.length>1) groups[2].push(i);
    });
    return groups;
  }

  renderExamChecks(s) {
    if (!this._tool) return;
    const host=this._tool('paper-checks');
    host.replaceChildren();
    if (s.view!=='running'||!s.paper) return;
    this.examChecks(s).forEach((indices,i)=>{
      const row=this.studyElement(host,'div');
      this.studyElement(row,'span',['未答','待检查','改过答案'][i]+' '+indices.length);
      for (const idx of indices) this.studyElement(row,'button',idx+1,()=>{
        this.closeExamSheet();
        this.examNavigate(idx-s.currentIndex);
      });
    });
  }

  rememberExamChoice(s,q,choice) {
    if (!s.paper) return;
    const changes=s.paper.changes[q.id] ||= [];
    if (changes.at(-1)!==choice) changes.push(choice);
  }

  captureExamAttempts(s) {
    if (!s.paper) return;
    for (const q of s.questions) {
      const sel=s.answers[q.id];
      if (!sel) continue;
      const a=this.recordStudyAttempt(q,sel,this.isExamAnswerCorrect(q),'exam',{
        bankId:s.bankId,attemptId:s.paper.id+'_'+q.id,order:s.paper.orders[q.id],
        durationMs:s.paper.times[q.id],batch:true
      });
      if (a && !a.isCorrect) {
        const rec=this.userAnswersMap[s.bankId][q.id];
        rec.attemptId=a.attemptId;
        rec.updatedAt=Math.max(rec.updatedAt||0,a.answeredAt);
      }
    }
    this.saveLearningBook(s.bankId);
  }

  renderPaperResults(s) {
    if (!this._tool) return;
    const host=this._tool('paper-results'),p=s.paper;
    host.replaceChildren();
    if (!p) return;
    const chapterStats=new Map(), slow=[],changes=[];
    let lost=0,gained=0;
    const correct=q=>this.isExamAnswerCorrect(q);
    const blank=s.questions.filter(q=>!s.answers[q.id]);
    const wrong=s.questions.filter(q=>s.answers[q.id] && !correct(q));
    const focus=wrong.length?wrong:blank;
    const practice=(label,list)=>{
      if (!list.length) return;
      this.studyElement(host,'button',label+' · '+list.length+' 题',()=>{
        const ids=new Set(list.map(q=>String(q.id)));
        const live=this.getCurrentBank().questions.filter(q=>ids.has(String(q.id)));
        if (!live.length) return this.showToast('这些题目已不在当前题库');
        this.exitExam();
        this.startPracticeRound(label,live,{recall:true});
      });
    };
    practice(wrong.length?'先补错题':'先练未答题',focus);
    const samples=this.getExamHistory(s.bankId).filter(h=>h.paper?.shape===p.shape && Number.isFinite(h.paper.estimate))
      .map(h=>h.score-h.paper.estimate);
    const signed=n=>(n>0?'+':'')+n;
    const range=samples.length>=5?' · 实际与估分相差 '+signed(Math.min(...samples))+' 至 '+signed(Math.max(...samples))+' 分':' · 满 5 套显示范围';
    const diff=p.estimate==null?'':'考前估分 '+p.estimate+' · 实得 '+s.result.score+'（'+signed(s.result.score-p.estimate)+'） · ';
    this.studyElement(host,'p',diff+'同卷型 '+samples.length+' 套'+range);
    this.studyElement(host,'p',p.source+' · 与此前三卷重合 '+p.overlap+'%');
    const details=this.studyElement(host,'details');
    this.studyElement(details,'summary','慢题、改选与章节表现');
    const titles=new Map((this.getCurrentBank()?.chapters || []).map(c=>[String(c.id),c.title]));
    s.questions.forEach((q,i)=>{
      const id=String(q.chapterId), row=chapterStats.get(id)||{n:0,c:0};
      row.n++; if (correct(q)) row.c++;
      chapterStats.set(id,row);
      if (p.times[q.id]>0 && s.answers[q.id]) slow.push({q,i,ms:p.times[q.id]});
      const picks=p.changes[q.id]||[];
      if (picks.length>1) {
        const initial=picks[0]===p.keys[q.id];
        if (initial && !correct(q)) lost++;
        if (!initial && correct(q)) gained++;
        const display=this.getQuestionDisplayView(q,{mode:'exam'});
        changes.push({q,i,path:picks.map(v=>v?display.mapKeysString(v):'清空').join(' → ')});
      }
    });
    slow.sort((a,b)=>b.ms-a.ms);
    const top=slow.slice(0,5);
    const link=(q,label)=>this.studyElement(details,'button',label,()=>this.jumpToExamReviewQuestion(q.id,false));
    this.studyElement(details,'h4','有效阅读最久的五题');
    for (const {q,i,ms} of top) link(q,'第 '+(i+1)+' 题 · '+(ms/1000).toFixed(1)+' 秒 · '+(correct(q)?'慢但会做':'慢且做错'));
    const slowPractice=(label,items)=>{
      if (!items.length) return;
      const n=host.childElementCount;
      practice(label,items);
      if (host.childElementCount>n) details.appendChild(host.lastElementChild);
    };
    slowPractice('回忆补基础',top.filter(x=>!correct(x.q)).map(x=>x.q),false);
    this.studyElement(details,'h4','对改错 '+lost+' · 错改对 '+gained);
    this.studyElement(details,'p','比较首次与最终选择。多选题以首次离开该题时的完整选择为准。');
    for (const {q,i,path} of changes) link(q,'第 '+(i+1)+' 题 · '+path);
    for (const [id,row] of chapterStats) this.studyElement(details,'p',(titles.get(id)||'未分章')+' · '+row.c+'/'+row.n+' · '+Math.round(100*row.c/row.n)+'%');
  }

