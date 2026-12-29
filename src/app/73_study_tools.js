// [分片→app.js] 学习工具：计时学习、学习历史面板、提示与反馈｜只改分片；改完 npm run build:app
QuizFeatures.define(class StudyTools {
  initStudyTools() {
    this._tool('study-reveal').onclick=()=>{
      if (this._practiceContext) this._practiceContext.revealed=true;
      this.syncPracticeTools();
    };
    const focus=active=>this.trackExamTime(active ? this.examSession?.questions[this.examSession?.currentIndex] : null);
    document.addEventListener('visibilitychange',()=>focus(!document.hidden));
    window.addEventListener('blur',()=>focus(false));
    window.addEventListener('focus',()=>focus(!document.hidden));
    window.addEventListener('pagehide',()=>focus(false));
  }

  activePracticeRound() {
    return this.filterMode==='study' && this._practiceRound?.bankId===this.currentBankId ? this._practiceRound : null;
  }

  beginPracticeContext(q, changed) {
    if (!this._practiceContext || changed || this._practiceContext.q!==q) this._practiceContext={q};
    const saved=this._returningVisit?.state?._practiceContext;
    if (saved?.q===q) this._practiceContext=saved;
  }

  studyElement(parent,tag,text,action) {
    const el=document.createElement(tag);
    if (text!=null) el.textContent=text;
    if (tag==='button') { el.type='button'; el.onclick=action; }
    parent.appendChild(el);
    return el;
  }

  studyPanel(title) {
    this.dom.appToast?.classList.remove('show');
    this._tool('study-title').textContent=title;
    const body=this._tool('study-content');
    body.replaceChildren();
    body.scrollTop=0;
    this.openPracticeDialog('study-modal');
    return body;
  }

  startPracticeRound(title,questions,opts={}) {
    const ids=[...new Set(questions.map(q=>String(q.id)))];
    if (!ids.length || this.examSession) return;
    this._tool('study-modal').classList.remove('open');
    this.endPracticeRound();
    if (this.isReciteMode) this.toggleReciteMode(false);
    this.clearStealthState();
    this.currentChapterId='all';
    this.currentSectionId=this.currentPlaylistId=null;
    this.filterMode='study';
    this.sessionRetriedMap={};
    this.revealedRecordsMap={};
    this._practiceRound={bankId:this.currentBankId,title,ids,done:new Map(),...opts};
    if (opts.shuffle) this._practiceOptionOrderCache?.clear();
    this.applyScopeAndRender(false,{freshScope:true,resetIndex:true});
  }

  markStudyHint() {
    if (this._practiceContext) this._practiceContext.hint=true;
  }

  syncStudyFeedback() {
    if (!this._tool) return;
    const q=this.getCurrentQuestion(), bar=this._tool('study-round');
    if (!q || !bar) return;
    const a=this.getCurrentBankAnswers()[q.id], round=this.activePracticeRound();
    if (this.isReciteMode && this._practiceContext) this._practiceContext.viewed=true;
    const answered=a?.answered && !this.isQuestionRecordHidden(q.id);
    this._recallHidden=!!((round?.recall || this._recall) && this.objectiveQuestion(q) && !this._practiceContext?.revealed && !answered && !this.isReciteMode);
    this._tool('study-reveal').hidden=!this._recallHidden;
    this.dom.optionsList.classList.toggle('recall-hidden',this._recallHidden);
    this.dom.submitBtnWrap.classList.toggle('recall-hidden',this._recallHidden);
    bar.replaceChildren();
    const action=(host,label,fn)=>this.studyElement(host,'button',label,fn);
    if (this.filterMode==='wrong' && this._wrongRound?.list===this.currentList &&
        this._wrongRound.done.size===this.currentList.length) {
      action(bar,'查看本轮建议',()=>this.finishPracticeRound(this._wrongRound));
    }
    if (round) {
      this.studyElement(bar,'span',round.title+' · '+round.done.size+'/'+round.ids.length);
      action(bar,'结束专项',()=>this.setFilter('all',{fresh:true}));
      if (round.done.size===round.ids.length) action(bar,'查看本轮建议',()=>this.finishPracticeRound(round));
    }
    bar.hidden=!bar.childElementCount;
  }

  finishPracticeRound(round) {
    const body=this.studyPanel(round.repeat?'即时重测结果':'本轮建议');
    const tested=[...round.done.values()].filter(a=>!round.targets || round.targets.has(a.questionId));
    const wrong=tested.filter(a=>!a.isCorrect);
    const pool=this.getCurrentBank().questions;
    const label=round.repeat?'即时重测':'本轮';
    this.studyElement(body,'p',label+'答对 '+(tested.length-wrong.length)+' / '+tested.length+' 题。即时重测单独统计，不计入隔天验证。');
    const ids=new Set(wrong.map(a=>a.questionId));
    const retry=pool.filter(q=>ids.has(String(q.id)));
    if (retry.length) {
      const between=pool.filter(q=>!ids.has(String(q.id)) && this.objectiveQuestion(q)).slice(0,2);
      const qs=between.concat(retry);
      const causeCounts=new Map();
      for (const a of wrong) if (a.cause) causeCounts.set(a.cause,(causeCounts.get(a.cause)||0)+1);
      const top=[...causeCounts].sort((a,b)=>b[1]-a[1])[0];
      if (top) this.studyElement(body,'p',top[1]+' 道'+this.studyCauses()[top[0]][0]+'，重测时优先检查这一点。');
      this.studyElement(body,'button','穿插 '+between.length+' 题后重测 '+retry.length+' 道错题',()=>{
        this.startPracticeRound('即时重测',qs,{repeat:true,shuffle:true,targets:ids});
      });
    } else this.studyElement(body,'button','回到自由练习',()=>{
      this._tool('study-modal').classList.remove('open');
      this.setFilter('all',{fresh:true});
    });
  }
}, {
  published: '_practiceContext _recallHidden',
  inputs: '_practiceOptionOrderCache _recall _returningVisit _tool _wrongRound currentBankId currentList dom' + ' ' +
    'examSession isReciteMode',
  state: '_practiceContext _practiceRound _recallHidden currentChapterId currentPlaylistId currentSectionId' + ' ' +
    'filterMode revealedRecordsMap sessionRetriedMap',
  elements: 'appToast optionsList submitBtnWrap',
  services: 'applyScopeAndRender clearStealthState endPracticeRound getCurrentBank getCurrentBankAnswers' + ' ' +
    'getCurrentQuestion isQuestionRecordHidden objectiveQuestion openPracticeDialog setFilter studyCauses' + ' ' +
    'syncPracticeTools toggleReciteMode trackExamTime'
});
