// [分片→app.js] 每日计划候选题的计算：日期校验、作答速度、复习阶段、学习偏好保存、时间配额拆分｜只改分片；改完 npm run build:app
  validPlanDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) || value.startsWith('0000')) return false;
    const d = new Date(value+'T12:00:00Z');
    return Number.isFinite(+d) && d.toISOString().startsWith(value);
  }

  studySpeed(bankId = this.currentBankId) {
    const values = Object.values(this.learningBook(bankId).history).flat()
      .filter(a=>a.mode==='practice' && a.assistance==='none' && a.durationMs>=1000 && a.durationMs<=300000)
      .sort((a,b)=>b.answeredAt-a.answeredAt).slice(0,40).map(a=>a.durationMs).sort((a,b)=>a-b);
    const n=values.length;
    return { count:n, ms:n<3 ? 0 : (values[Math.floor(n/2)]+values[Math.floor((n-1)/2)])/2 };
  }

  planStage(bankId, today, prefs=this.learningBook(bankId).prefs) {
    if (prefs.stage && prefs.stage !== 'auto') return prefs.stage;
    const days=(Date.parse(prefs.date || this.examPlanConfig?.examDate)-Date.parse(today))/86400000;
    return days>=0 && days<=1 ? 'short' : days>1 && days<=7 ? 'weak' : 'cover';
  }

  studyCandidates(bank, today, target, prefs=this.learningBook(bank.id).prefs) {
    const bankId = bank.id, now = Date.now();
    const speed = this.studySpeed(bankId);
    const stage = this.planStage(bankId, today, prefs);
    const timed = prefs.minutes && speed.ms;
    const limit = timed ? Math.max(1,Math.floor(prefs.minutes*48000/speed.ms)) : target;
    const wanted = stage==='short' ? Math.min(5,limit) : limit;
    const answers=this.userAnswersMap[bankId]||{};
    const cards=this.getBankFsrsMap(bankId), counts=this.wrongCountsMap?.[bankId]||{};
    const carry=new Set(prefs.carry?.[today] || []);
    const deferred=new Set(Object.entries(prefs.carry || {}).filter(([d])=>d>today).flatMap(([,ids])=>ids));
    const sections=new Map(), seen=new Set(), rows=[];
    for (const q of bank.questions) {
      const id=String(q.id);
      if (seen.has(id) || deferred.has(id)) continue;
      seen.add(id);
      const a=answers[id], card=cards[id], reasons=[];
      const state=this.learningState(id,bankId);
      const part=sections.get(q.chapterId) || { done:0, wrong:0 };
      sections.set(q.chapterId,part);
      if (a?.answered) { part.done++; if (!a.isCorrect) part.wrong++; }
      if (carry.has(id)) reasons.push('carry');
      if (q.recheckSince && !(a?.updatedAt>=q.recheckSince)) reasons.push('revision');
      if (card?.lastReview>0 && card.due>0 && card.due<=now) reasons.push('due');
      if (state.status!=='已验证' && (a?.answered && !a.isCorrect || counts[id]>0 || state.status==='需要复习')) reasons.push('wrong');
      if (['答对但没把握','借助提示答对'].includes(state.status)) reasons.push('fuzzy');
      if (!a?.answered && !state.list.length) reasons.push('fresh');
      if (!reasons.length) reasons.push('other');
      if (stage==='short' && reasons[0]==='fresh') continue;
      const order=reasons[0]==='revision' ? 0 : ['carry','due','wrong','fuzzy','fresh','other'].indexOf(reasons[0]);
      rows.push({id, reasons, order, part, priority:order===1 ? -(card.due) : (Number(counts[id])||0)});
    }
    const weak = p=>p.wrong/(p.done+1);
    rows.sort((a,b)=>a.order-b.order || (stage==='weak' && weak(b.part)-weak(a.part)) || b.priority-a.priority);
    const chosen=rows.slice(0,wanted+carry.size);
    return {date:today,bankId,questionIds:chosen.map(r=>r.id),completedIds:[],isFinished:false,totalCount:chosen.length,
      reasons:Object.fromEntries(chosen.map(r=>[r.id,r.reasons])),stage,minutes:timed ? prefs.minutes : 0};
  }

  cleanPlanMeta(raw,ids) {
    const reasons=Object.create(null);
    for (const id of ids) {
      const values=raw.reasons?.[id];
      if (Array.isArray(values)) reasons[id]=[...new Set(values.filter(v=>['revision','carry','due','wrong','fuzzy','fresh','other'].includes(v)))];
    }
    return { reasons, minutes:[5,15,30].includes(raw.minutes)?raw.minutes:0,
      stage:['weak','short','cover'].includes(raw.stage)?raw.stage:'cover' };
  }

  saveStudyPrefs(changes) {
    const b=this.learningBook(), previous=b.prefs;
    b.prefs={target:this.getDailyTaskTarget(), ...previous, ...changes, updatedAt:Math.max(Date.now(),(previous.updatedAt||0)+1)};
    if (!this.saveLearningBook()) { b.prefs=previous; return false; }
    return true;
  }

  splitQuota(total,weights) {
    const sum=weights.reduce((s,n)=>s+n,0);
    if (!sum) return weights.map(()=>0);
    const exact=weights.map(n=>total*n/sum);
    const result=exact.map(Math.floor);
    const order=exact.map((n,i)=>({i,f:n-result[i]})).sort((a,b)=>b.f-a.f || a.i-b.i);
    for (const row of order.slice(0,total-result.reduce((s,n)=>s+n,0))) result[row.i]++;
    return result;
  }

