// [分片→app.js] V4 双样式偏好、离线容量可视化、英语磁带与快捷键冲突预览｜只改分片；改完 npm run build:app
QuizFeatures.define(class V4SpatialDetails {
  setUiEdition(edition) {
    edition=edition==='classic'?'classic':'spatial';
    document.documentElement.dataset.uiEdition=edition;
    safeStorage.set('quiz_ui_edition_v4',edition);
    document.querySelectorAll('[data-ui-edition-choice]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.uiEditionChoice===edition)));
    if (edition==='classic') document.querySelectorAll('.v4-book-preview').forEach(b=>{b.classList.remove('v4-book-preview');const label=b.querySelector('.shelf-continue');if(label)label.textContent='继续 ›';});
    if (this._recordingShortcutAction) this.renderKeyboardShortcutsModal();
  }

  /**
   * 切换空间样式下的材质皮肤并持久化到本地存储。
   *
   * 参数:
   *   skin: 材质标识（'liquid' 液态光学 | 'linear' 线性精密 | 'porcelain' 暖瓷书卷）
   */
  setUiSkin(skin) {
    skin = (skin === 'linear' || skin === 'porcelain') ? skin : 'liquid';
    document.documentElement.dataset.uiSkin = skin;
    safeStorage.set('quiz_ui_skin_v5', skin);
    document.querySelectorAll('[data-ui-skin-choice]').forEach(b => {
      b.setAttribute('aria-pressed', String(b.dataset.uiSkinChoice === skin));
    });
  }

  renderStorageVisual(body, r) {
    const section=this.studyElement(body,'section');section.className='v4-storage-visual v4-only';
    const rows=[['语音包',r.voiceBytes,'voice'],['题库正文',Math.max(0,r.packages-(r.imageBytes||0)),'banks'],['题库配图',r.imageBytes||0,'images'],['AI 缓存',r.cache,'cache'],['恢复副本',r.points,'points'],['续传分段',r.fragments,'parts']];
    const known=n=>typeof n==='number' && Number.isFinite(n) && n>=0;
    const total=rows.reduce((sum,row)=>sum+(known(row[1])?row[1]:0),0);
    this.studyElement(section,'small','已核验内容容量');
    this.studyElement(section,'strong',this.spaceLabel(total)).className='v4-storage-total';
    const bar=this.studyElement(section,'div');bar.className='v4-storage-bar';bar.setAttribute('aria-label','各类内容容量占比');
    const legend=this.studyElement(section,'div');legend.className='v4-storage-legend';
    const output=this.studyElement(section,'output','点选或聚焦分段，查看容量占比');output.setAttribute('aria-live','polite');
    const inspect=(key,text)=>{section.querySelectorAll('[data-storage-kind]').forEach(b=>b.classList.toggle('is-muted',!!key && b.dataset.storageKind!==key));output.textContent=text||'点选或聚焦分段，查看容量占比';};
    rows.forEach(([label,bytes,key])=>{
      const percent=total && known(bytes)?bytes/total*100:0;
      const text=label+' · '+(known(bytes)?this.spaceLabel(bytes)+' · '+percent.toFixed(1)+'%':'容量未取得，不计入占比');
      const entry=this.studyElement(legend,'button',text);entry.dataset.storageKind=key;
      const bind=b=>{b.onpointerenter=b.onfocus=()=>inspect(key,text);b.onpointerleave=b.onblur=()=>inspect('');b.onclick=()=>inspect(key,text);};
      bind(entry);
      if (percent>0) {
        const segment=this.studyElement(bar,'button');segment.dataset.storageKind=key;
        segment.style.flexGrow=String(bytes);segment.setAttribute('aria-label',text);segment.title=text;bind(segment);
      }
    });
    if (!total) this.studyElement(bar,'span','暂无可计量内容');
    const lights=this.studyElement(section,'div');lights.className='v4-ready-lights';
    const images=r.banks.length>0 && r.banks.every(b=>!b.error && !b.missing?.length);
    const voice=!/未|失败|不可用/.test(r.voice||'') && /就绪|检测到/.test(r.voice||'');
    [['共享词典',r.dict],['离线语音',voice],['配图核验',images]].forEach(([label,ok])=>{
      const lamp=this.studyElement(lights,'span',label+' · '+(ok?'已核验':'待核验'));
      lamp.className=ok?'is-ready':'is-pending';
    });
    this.studyElement(section,'small','容量按已取得的内容估算，未计存储引擎开销；离线语音仍需试播。');
  }

  renderLessonCassette(bar,q,l) {
    const modes=this.studyElement(bar,'div');modes.className='v4-lesson-modes v4-only';modes.setAttribute('role','group');modes.setAttribute('aria-label','英语练习模式');
    [['solo','独立作答'],['parallel','对照译文'],['listen','听力磨耳']].forEach(([mode,label])=>{
      const b=this.studyElement(modes,'button',label,()=>{this.setLessonMode(q,mode);this.renderLesson(q,true);});
      b.setAttribute('aria-pressed',String(l.mode===mode || mode==='solo' && l.mode==='word'));
      b.disabled=mode==='listen' && !this.listenAvailable() || mode==='parallel' && !this.lessonTranslation(q) && !q.options.some(o=>this.lessonTranslation(q,o.key));
    });
    const cassette=this.studyElement(bar,'div');cassette.className='v4-cassette v4-only';
    this.studyElement(cassette,'button',this.speaking?'停止朗读':'播放朗读',()=>{if(this.speaking)this.stopSpeaking();else this.playLesson(q);});
    const progress=this.studyElement(cassette,'progress');progress.max=1;progress.setAttribute('aria-label','朗读播放进度');
    const wave=this.studyElement(cassette,'span');wave.className='v4-cassette-wave';wave.setAttribute('aria-hidden','true');
    for(let i=0;i<4;i++)this.studyElement(wave,'i');
    this.studyElement(cassette,'small','就绪').className='v4-cassette-status';
    this.syncLessonCassette();
  }

  syncLessonCassette() {
    document.querySelectorAll('.v4-cassette').forEach(el=>{
      const active=!!this.speaking && this._lessonSpeech===this.getCurrentQuestion() && this._lessonSpeechToken===this.speechToken;
      el.classList.toggle('is-playing',active);
      el.querySelector('button').textContent=active?'停止朗读':'播放朗读';
      const progress=el.querySelector('progress');
      const audio=this._edgeAudio;
      if(active && this.speakingVia==='edge' && audio && Number.isFinite(audio.duration) && audio.duration>0) progress.value=audio.currentTime/audio.duration;
      else if(active && this._lessonSpeechProgress>0) progress.value=this._lessonSpeechProgress;
      else if(active) progress.removeAttribute('value');
      else progress.value=0;
      el.querySelector('small').textContent=active?'正在朗读 · 由语音引擎控制进度':'就绪';
    });
  }

  previewShortcutBinding(actionId,key) {
    this._shortcutPreview={actionId,key};
    this.renderKeyboardShortcutsModal();
  }

  toggleAiTrace(details) {
    const content=details.querySelector('.v4-trace-content');
    if(!content)return;
    const opening=!details.open || details.dataset.v4Closing==='true';
    clearTimeout(details._v4TraceTimer);
    const finish=()=>{
      details.open=opening;
      delete details.dataset.v4Closing;
      content.style.removeProperty('max-height');
    };
    if(!this.uiMotionAllowed()){finish();return;}
    const height=details.open?content.getBoundingClientRect().height:0;
    details.open=true;
    content.style.maxHeight=height+'px';
    content.getBoundingClientRect();
    details.dataset.v4Closing=String(!opening);
    content.style.maxHeight=opening?content.scrollHeight+'px':'0px';
    details._v4TraceTimer=setTimeout(finish,300);
  }
}, {
  inputs: '_edgeAudio _lessonSpeech _lessonSpeechProgress _lessonSpeechToken _recordingShortcutAction speaking' + ' ' +
    'speakingVia speechToken',
  state: '_shortcutPreview',
  services: 'getCurrentQuestion lessonTranslation listenAvailable playLesson renderKeyboardShortcutsModal' + ' ' +
    'renderLesson setLessonMode spaceLabel stopSpeaking studyElement uiMotionAllowed'
});
