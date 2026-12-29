// [分片→app.js] 每日计划候选题的计算：日期校验、作答速度、复习阶段、学习偏好保存、时间配额拆分｜只改分片；改完 npm run build:app
QuizFeatures.define(class StudyPlan {
  validPlanDate(value) {
    return QuizDomainServices.studyPlan.validPlanDate(value);
  }

  studySpeed(bankId = this.currentBankId) {
    return QuizDomainServices.studyPlan.computeStudySpeed(this.learningBook(bankId).history);
  }

  planStage(bankId, today, prefs=this.learningBook(bankId).prefs) {
    return QuizDomainServices.studyPlan.resolvePlanStage(today, prefs, this.examPlanConfig?.examDate);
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
    return QuizDomainServices.studyPlan.cleanPlanMeta(raw, ids);
  }

  saveStudyPrefs(changes) {
    const b=this.learningBook(), previous=b.prefs;
    b.prefs={target:this.getDailyTaskTarget(), ...previous, ...changes, updatedAt:Math.max(Date.now(),(previous.updatedAt||0)+1)};
    if (!this.saveLearningBook()) { b.prefs=previous; return false; }
    return true;
  }

  splitQuota(total,weights) {
    return QuizDomainServices.studyPlan.splitQuota(total, weights);
  }
}, {
  inputs: 'currentBankId examPlanConfig userAnswersMap wrongCountsMap',
  services: 'getBankFsrsMap getDailyTaskTarget learningBook learningState saveLearningBook'
});
