// [分片→app.js] 语言课辅导：开关与记录、朗读、汉译、课内练习模式与听写｜只改分片；改完 npm run build:app
QuizFeatures.define(class Language {
  // Per display assistance is captured once, at submission. It is never inferred from a grade.
  lessonEnabled(key) {
    return safeStorage.get('quiz_lesson_'+key)!=='off';
  }

  englishItem(q) {
    if (!q) return false;
    const plain=this.stripHtml(q.question||'');
    return !!(q.translation || q.optionTranslations || (this.getCurrentBank()?.isEnglish && /[a-z]{2}/i.test(plain)) ||
      /^[^一-龥]*\b[a-z]{3,}\s+[a-z]{2,}\b/i.test(plain));
  }

  readingText(q, value=q?.question) {
    const text=String(value||'');
    if (!this.englishItem(q)) return text;
    const plain=this.stripHtml(text).replace(/【共用(?:背景)?阅读材料】/g,'');
    // A leading acronym alone does not turn a Chinese question into an English one.
    const english=/^[^\u3400-\u9fff]*\b[a-z]{2,}\s+[a-z]{2,}\b/i.test(plain);
    return text.replace(/<[^>]+>|【[^】]*】|\[[^\]]*[\u3400-\u9fff][^\]]*\]|[（(][^()（）<>]*[\u3400-\u9fff][^()（）<>]*[）)]|[\u3400-\u9fff][^<\n（(【\[]*/g,
      s=>{
        if (s.startsWith('<') || /^【共用(?:背景)?阅读材料】$/.test(s)) return s;
        if (/^(?:[（(【\[]\s*)?(?:(?:正确|参考)?答案[为是：:\sA-Z]|正解|解析[：:]|提示[：:]|选[择\s]*[A-Z])/i.test(s) ||
            /^[（(【\[]/.test(s) && /答案|正解|解析|提示|选[择\s]*[A-Z]/i.test(s)) return '';
        return english || /^[（(【\[]/.test(s) && /^[A-Za-z -]+[（(【\[]/.test(plain)?' ____ ':s;
      });
  }

  lessonTranslation(q,key) {
    const raw=key?q.optionTranslations?.[key]:q.translation;
    if (typeof raw!=='string') return '';
    const t=this.getStemTranslation(raw).trim();
    if (/答案|选[择\s]*[A-Z]|正解|解析|提示|应填|排除|[✓✔√✗×]|correct answer|answer\s*[:：]|【(?!_+】)/i.test(t)) return '';
    if (!key && /_{2,}|…{2,}|\(\s*\)/.test(q.question) && !/_{2,}/.test(t)) return '';
    return t;
  }

  lessonState() {
    const c=this._practiceContext;
    if (!c) return {};
    if (!c.lesson) {
      this._pendingLessons || (this._pendingLessons = new WeakMap());
      c.lesson=this._pendingLessons.get(c.q)||{mode:this._languageMode||'solo',plays:0,level:0,translated:false,read:false};
      if (c.q) this._pendingLessons.set(c.q,c.lesson);
      if (c.lesson.translated || c.lesson.word || c.lesson.level || c.lesson.dictation) c.hint=true;
    }
    return c.lesson;
  }

  lessonRecord(q) {
    const l=this.lessonState();
    this._pendingLessons?.delete(q);
    return {english:this.englishItem(q),mode:l.mode||'solo',level:l.level||0,translated:!!l.translated,
      heard:l.heard||'',understood:l.understood||'',failed:!!l.failed,word:!!l.word,plays:l.plays||0,read:!!l.read,dictation:l.dictation||null};
  }

  cleanLesson(l) {
    if (!l || !['solo','parallel','word','listen'].includes(l.mode)) return;
    const d=l.dictation;
    return {english:l.english===true,mode:l.mode,level:[1,2,3].includes(l.level)?l.level:0,translated:l.translated===true,
      heard:['yes','no'].includes(l.heard)?l.heard:'',understood:['yes','no'].includes(l.understood)?l.understood:'',
      failed:l.failed===true,word:l.word===true,plays:Number.isSafeInteger(l.plays)?Math.max(0,l.plays):0,read:l.read===true,
      dictation:d && typeof d.original==='string'?{original:d.original.slice(0,100),value:String(d.value).slice(0,40),
        unit:String(d.unit).slice(0,24),numberOK:d.numberOK===true,unitOK:d.unitOK===true}:null};
  }

  lessonLabel(l) {
    if (!l) return '';
    return [l.translated?'借助译文':'',l.word?'查词':'',l.level?'提示 '+l.level+' 级':'',
      l.heard?(l.heard==='yes'?'听懂':'未听懂'):'',l.understood?(l.understood==='yes'?'读懂':'未读懂'):'',
      l.failed?'语音失败 · 手动阅读':l.plays?(l.plays>1?'重听':l.read?'听题':'仅听')+(l.read?'后看原文':''):'',l.dictation?'听写 '+l.dictation.original+
      ' · 数字'+(l.dictation.numberOK?'正确':'待核')+' · 单位'+(l.dictation.unitOK?'正确':'待核'):''].filter(Boolean).join(' · ');
  }

  lessonStats(questions=this.getCurrentBank().questions) {
    const book=this.learningBook(), summaries=this.getCurrentBankAnswers();
    const totals={solo:[0,0],translation:[0,0],help:[0,0],recent:[0,0],unknown:0};
    for (const q of questions) {
      if (!this.englishItem(q)) continue;
      const list=book.history[q.id]||[];
      if (!list.length && summaries[q.id]?.answered) totals.unknown++;
      for (const a of list) {
        if (!['practice','repeat'].includes(a.mode)) continue;
        if (!a.lesson || a.assistance==='unknown') { totals.unknown++; continue; }
        const group=a.lesson.translated?'translation':a.assistance==='hint'?'help':
          a.mode==='repeat'||a.assistance==='recent'?'recent':'solo';
        totals[group][1]++;
        if (a.isCorrect) totals[group][0]++;
      }
    }
    const fmt=([ok,n])=>n?ok+'/'+n:'暂无';
    return '按提交次数 · 独立 '+fmt(totals.solo)+'，借助译文 '+fmt(totals.translation)+'，其他提示 '+fmt(totals.help)+
      '，短期重练 '+fmt(totals.recent)+'，未知 '+totals.unknown;
  }

  useLessonHelp(kind) {
    if (this.examSession || !this._practiceContext) return;
    this.markStudyHint();
    this.lessonState()[kind]=true;
  }

  listenAvailable() {
    return this.lessonEnabled('listen') && !!(window.speechSynthesis || window.__SecurityEngine?.speak ||
      window.__SecurityEngine?.sherpaSpeak || window.__QUIZSHELL_DESKTOP__);
  }

  playLesson(q,text,options=false) {
    if (this.examSession || q!==this.getCurrentQuestion()) return;
    this._lessonSpeech=q;
    this.stopSpeaking();
    this._lessonSpeechProgress=0;
    const l=this.lessonState();
    l.plays++;
    if (l.mode!=='listen') l.read=true;
    const stem=this.stripHtml(this.readingText(q));
    if (options) this.speakEnglishQueue([stem,...this.getQuestionDisplayView(q).options.map(o=>o.displayKey+'. '+this.stripHtml(this.readingText(q,o.text)))],true);
    else this.speakEnglish(text||stem,'stem');
  }

  lessonSpeechFailure() {
    const q=this._lessonSpeech,l=this._practiceContext?.lesson;
    if (!q || q!==this.getCurrentQuestion() || this.examSession || !l || l.mode!=='listen' ||
        this.getCurrentBankAnswers()[q.id]?.answered && !this.isQuestionRecordHidden(q.id)) return;
    l.failed=l.read=true;
    this.renderLesson(q,true);
    this.showToast('语音不可用，已展开原文，可点重听重试');
  }

  lessonModes(q) {
    const modes = [['solo', '独立练习'], ['word', '局部提示']];
    if (this.lessonTranslation(q) || q.options.some(o => this.lessonTranslation(q, o.key))) modes.push(['parallel', '双语理解']);
    if (this.listenAvailable()) modes.push(['listen', '听题复测']);
    return modes;
  }

  setLessonMode(q, mode) {
    this.stopSpeaking();
    const l = this.lessonState();
    this._languageMode = l.mode = mode;
    if (mode === 'listen') {
      l.read = false;
      l.options = false;
      this.playLesson(q);
    } else if (l.plays) l.read = true;
  }

  renderLesson(q,active) {
    const bar=this._tool('lesson-bar');
    if (!bar) return;
    bar.replaceChildren();
    this.dom.optionsList.querySelectorAll('.lesson-gloss').forEach(el=>el.remove());
    this.dom.questionTitle.hidden=false;
    this.dom.optionsList.classList.remove('listen-cover');
    this.dom.submitBtnWrap.classList.remove('listen-cover');
    this._listenCovered=false;
    if (!q || this.examSession || !this.objectiveQuestion(q)) return;
    const add=(tag,text,fn)=>this.studyElement(bar,tag,text,fn);
    const button=(text,fn)=>add('button',text,fn);
    const l=active?this.lessonState():null;
    if (q.diagram) button('看图练习',()=>this.openDiagram(q));
    if (!this.englishItem(q)) return;
    const hasTrans=!!(this.lessonTranslation(q) || q.options.some(o=>this.lessonTranslation(q,o.key)));
    const showLessonBar = safeStorage.get('quiz_lesson_bar') === 'on' || Boolean(l && l.mode && l.mode !== 'solo');
    if (!active) {
      const last=this.learningBook().history[q.id]?.at(-1);
      if (last?.lesson && !this.isReciteMode && last.attemptId===this.getCurrentBankAnswers()[q.id]?.attemptId) {
        const order=last.order||'';
        const shown=[...last.selected].map(k=>order.includes(k)?String.fromCharCode(65+order.indexOf(k)):k).join('');
        add('small','本轮选 '+shown+'（原 '+last.selected+'） · '+(this.lessonLabel(last.lesson)||({none:'独立',recent:'短期重练'}[last.assistance]||'使用帮助')));
      }
      const neg=this.negativeTerm(q);
      if (neg) add('mark',neg+' · '+(/least/i.test(neg)?'可能性最低':/except/i.test(neg)?'除外':'否定问法'));
      if (!this.isReciteMode && showLessonBar) {
        const next=add('select');
        next.setAttribute('aria-label','选择方式再练本题');
        next.add(new Option('换方式再练',''));
        for (const [key, title] of this.lessonModes(q)) next.add(new Option(title, key));
        next.onchange=()=>{
          if (!next.value) return;
          this._languageMode=next.value;
          this._pendingLessons?.delete(q);
          this.startPracticeRound('同题复测',[q],{repeat:true});
        };
      }
      return;
    }
    const listen=this.listenAvailable();
    if (l.mode==='listen' && !listen || l.mode==='parallel' && !hasTrans) l.mode='solo';
    if (!showLessonBar) {
      return;
    }
    this.renderLessonCassette(bar,q,l);
    if (l.mode==='listen') {
      const hidden=!l.read;
      this.dom.questionTitle.hidden=hidden;
      this.dom.optionsList.classList.toggle('listen-cover',hidden && !l.options);
      this.dom.submitBtnWrap.classList.toggle('listen-cover',hidden && !l.options);
      this._listenCovered=hidden && !l.options;
      button(l.plays?'重听':'听题',()=>{this.playLesson(q);this.renderLesson(q,true);});
      const sentences=this.stripHtml(this.readingText(q)).split(/[.!?]\s+/).filter(Boolean);
      if (sentences.length>1) sentences.forEach((s,i)=>button('听第 '+(i+1)+' 句',()=>this.playLesson(q,s)));
      button('听题和选项',()=>{this.playLesson(q,null,true);this.renderLesson(q,true);});
      for (const [key,verb] of [['heard','听'],['understood','读']]) {
        if (key==='heard'?!l.plays:hidden) continue;
        const self=add('select');
        const ratingLabel=key==='heard'?'听力自评':'阅读自评';
        self.setAttribute('aria-label',ratingLabel);
        for (const [v,label] of [['',ratingLabel],['yes',verb+'懂了'],['no','没'+verb+'懂']])
          self.add(new Option(label,v,false,l[key]===v));
        self.onchange=()=>{l[key]=self.value;};
      }
      if (hidden) {
        if (!l.options && l.plays) button('只看选项',()=>{l.options=true;this.renderLesson(q,true);});
        button('看原文',()=>{l.read=true;this.renderLesson(q,true);});
        if (this.dictationTarget(q)) button('数字听写',()=>this.openDictation(q));
        return;
      }
    }
    if (l.mode==='word') add('small','选中单词查义，按住「译」查看单项。');
    const translation = l.mode === 'parallel' && this.lessonTranslation(q);
    if (translation) {
      this.useLessonHelp('translated');
      add('p', translation);
    }
    if (!q.optionTranslations || this._recallHidden) return;
    this.dom.optionsList.querySelectorAll('.option-item').forEach(row=>{
      const gloss=this.lessonTranslation(q,row.dataset.key);
      const host=row.querySelector('.option-text');
      if (!host) return;
      if (l.mode==='parallel') {
        if (gloss) this.useLessonHelp('translated');
        this.studyElement(host,'div',gloss||'暂无译文').className='lesson-gloss';
        return;
      }
      const b=this.studyElement(host,'button',gloss?'译':'暂无译文');
      b.className='lesson-gloss';
      b.disabled=!gloss;
      b.setAttribute('aria-label','查看此项译文');
      const reveal=()=>{if (gloss && !this.examSession) {b.textContent=gloss;this.useLessonHelp('translated');}};
      b.onpointerdown=e=>{e.stopPropagation();if (e.isTrusted) b.setPointerCapture?.(e.pointerId);reveal();};
      b.onlostpointercapture=b.onpointercancel=b.onpointerup=b.onblur=()=>{b.textContent=gloss?'译':'暂无译文';};
      b.onclick=e=>{e.stopPropagation();if (!e.detail) reveal();};
    });
  }

  negativeTerm(q) {
    return this.stripHtml(q.question||'').match(/\b(?:NOT|EXCEPT|least\s+likely|incorrect|false)\b/i)?.[0];
  }

  dictationTarget(q) {
    const hit=this.stripHtml(this.readingText(q)).match(/([+-]?\d+(?:\.\d+)?)\s*(rpm|r\/min|°C|℃|MPa|kPa|Pa|bar)(?![a-z])/i);
    return hit && {original:hit[0],value:hit[1],unit:hit[2]};
  }

  openDictation(q) {
    const d=this.dictationTarget(q);
    if (!d || this.examSession) return;
    const body=this.studyPanel('数字与单位听写 · 试验');
    const add=(tag,text,fn)=>this.studyElement(body,tag,text,fn);
    const play=()=>this.playLesson(q,d.original);
    add('button','重听',play);
    const value=add('input'),unit=add('input'),result=add('p');
    value.placeholder='数字';unit.placeholder='单位';
    value.setAttribute('aria-label','听写数字');unit.setAttribute('aria-label','听写单位');
    result.setAttribute('aria-live','polite');
    add('button','核对',()=>{
      const u=s=>s.trim().replace('℃','°C').replace(/^r\/min$/i,'rpm');
      const numberOK=/^[+-]?\d+(?:\.\d+)?$/.test(value.value.trim()) && +value.value===+d.value;
      const unitOK=u(d.unit)===u(unit.value);
      this.lessonState().dictation={original:d.original,value:value.value.trim(),unit:u(unit.value),numberOK,unitOK};
      this.markStudyHint();
      result.replaceChildren();
      const classic=this.studyElement(result,'span','原文 '+d.original+' · 数字'+(numberOK?'一致':'不一致')+' · 单位'+(unitOK?'一致':'请自行核对，未换算'));
      classic.className='v4-classic-only';
      const chips=this.studyElement(result,'span');chips.className='v4-dictation-chips v4-only';
      this.studyElement(chips,'span',(numberOK?'✓':'⚠')+' 数字 '+(numberOK?'一致':'待核对')).className=numberOK?'is-ready':'is-pending';
      this.studyElement(chips,'span',(unitOK?'✓':'⚠')+' 单位 '+(unitOK?'一致':'待核对，未换算')).className=unitOK?'is-ready':'is-pending';
      this.studyElement(chips,'span','目标答案 '+d.original);
    });
    play();
  }
}, {
  published: '_lessonSpeech _listenCovered _pendingLessons',
  inputs: '_practiceContext _recallHidden _tool dom examSession isReciteMode',
  state: '_languageMode _lessonSpeech _lessonSpeechProgress _listenCovered _pendingLessons',
  elements: 'optionsList questionTitle submitBtnWrap',
  services: 'getCurrentBank getCurrentBankAnswers getCurrentQuestion getQuestionDisplayView getStemTranslation' + ' ' +
    'isQuestionRecordHidden learningBook markStudyHint objectiveQuestion openDiagram renderLessonCassette' + ' ' +
    'showToast speakEnglish speakEnglishQueue startPracticeRound stopSpeaking stripHtml studyElement' + ' ' +
    'studyPanel'
});
