// [分片→app.js] V2 交互事件：长按交卷、Toast、答题卡悬停、导入拖放、键帽与抽屉遮罩｜只改分片；改完 npm run build:app
QuizFeatures.define(class BindInteractionDetailEvents {
  bindInteractionDetailEvents() {
    if (this._v2DetailEventsBound) return;
    this._v2DetailEventsBound=true;
    this.bindExamHoldEvents();
    this.bindReadingDeskEvents();
    this.bindStatsChartEvents();
    this.bindV3DetailEvents();
    this.setUiEdition(document.documentElement.dataset.uiEdition || 'spatial');
    document.querySelectorAll('[data-ui-edition-choice]').forEach(b=>b.addEventListener('click',()=>this.setUiEdition(b.dataset.uiEditionChoice)));
    this.setUiSkin(document.documentElement.dataset.uiSkin || 'liquid');
    document.querySelectorAll('[data-ui-skin-choice]').forEach(b=>b.addEventListener('click',()=>this.setUiSkin(b.dataset.uiSkinChoice)));
    document.addEventListener('click',event=>{
      const summary=event.target.closest('.v4-ai-trace summary');
      if(summary){event.preventDefault();this.toggleAiTrace(summary.parentElement);return;}
      const tab=event.target.closest('[data-ai-slice]');
      if(!tab)return;
      const stack=tab.closest('.v4-ai-stack');
      stack.querySelectorAll('[data-ai-slice]').forEach(b=>{b.setAttribute('aria-selected',String(b===tab));b.tabIndex=b===tab?0:-1;b.closest('.v4-ai-slice')?.classList.toggle('is-front',b===tab);});
      stack.querySelectorAll('[data-ai-slice-panel]').forEach(p=>{p.hidden=p.dataset.aiSlicePanel!==tab.dataset.aiSlice;});
    });
    document.addEventListener('keydown',event=>{
      const tab=event.target.closest('.v4-ai-stack [data-ai-slice]');
      if(!tab || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
      event.preventDefault();
      const tabs=Array.from(tab.closest('.v4-ai-stack').querySelectorAll('[data-ai-slice]'));
      const index=event.key==='Home'?0:event.key==='End'?tabs.length-1:(tabs.indexOf(tab)+(event.key==='ArrowRight'?1:tabs.length-1))%tabs.length;
      tabs[index].click();tabs[index].focus();
    });
    const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if(reduced?.addEventListener)reduced.addEventListener('change',()=>this.refreshToastMotion());
    else reduced?.addListener?.(()=>this.refreshToastMotion());
    const toast=this.dom.appToast;
    if (toast?.addEventListener) {
      toast.addEventListener('mouseenter',()=>{this._toastHovered=true;this.setToastExpanded(true);});
      toast.addEventListener('mouseleave',()=>{this._toastHovered=false;if(!this._toastPointerHeld&&!this._toastFocused)this.setToastExpanded(false);});
      toast.addEventListener('focusin',()=>{this._toastFocused=true;this.setToastExpanded(true);});
      toast.addEventListener('focusout',event=>{
        if (toast.contains(event.relatedTarget)) return;
        this._toastFocused=false;if(!this._toastPointerHeld&&!this._toastHovered)this.setToastExpanded(false);
      });
    }
    const grid=this.dom.sheetTileGrid;
    if (grid?.addEventListener) {
      // 悬停只显示轻量浮窗，完整预览由热力图点击打开。
      const dismiss = () => {
        clearTimeout(this._tileHoverTimer);
        this._tileHoverTimer = null;
        const pop = this.dom.sheetTilePreviewPopover;
        if (pop?.classList.contains('is-hover-preview')) pop.style.display = 'none';
      };
      grid.addEventListener('pointerover', event => {
        if (event.pointerType === 'touch') return;
        const tile = event.target.closest('.sheet-tile');
        if (!tile || tile.contains(event.relatedTarget)) return;
        dismiss();
        this._tileHoverTimer = setTimeout(() => {
          this._tileHoverTimer = null;
          if (grid.contains(tile) && grid.style.display !== 'none') this.showSheetHoverPreview(tile);
        }, 50);
      });
      grid.addEventListener('pointerout', event => {
        const tile = event.target.closest('.sheet-tile');
        if (tile && !tile.contains(event.relatedTarget)) dismiss();
      });
      grid.addEventListener('focusin', event => {
        const tile = event.target.closest('.sheet-tile');
        if (tile) this.showSheetHoverPreview(tile);
      });
      grid.addEventListener('focusout', dismiss);
    }
    document.querySelectorAll('#bank-drawer-overlay .drawer-body, #settings-drawer-overlay .drawer-body').forEach(body=>{
      body.addEventListener('scroll',()=>this.updateDrawerFades(body),{passive:true});
      body.addEventListener('toggle',()=>requestAnimationFrame(()=>this.updateDrawerFades(body)),true);
      body.addEventListener('click',event=>{if(event.target.closest?.('.set-acc-head'))requestAnimationFrame(()=>this.updateDrawerFades(body));});
    });
    document.addEventListener('click',event=>{
      const summary=event.target?.closest?.('details.analysis-collapse > summary');
      if (!summary) return;
      event.preventDefault();this.toggleAnalysisSection(summary.parentElement);
    });
    const keyState=(event,down)=>{
      const box=document.getElementById('practice-keys');if(!box||box.hidden)return;
      const editing=event.target?.closest?.('input,textarea,select,[contenteditable="true"]');if(editing&&down)return;
      const value=this.normalizeShortcutEvent(event);
      box.querySelectorAll('kbd[data-key]').forEach(key=>{if(key.dataset.key===value)key.classList.toggle('is-down',down);});
    };
    window.addEventListener('keydown',event=>keyState(event,true));
    window.addEventListener('keyup',event=>keyState(event,false));
    window.addEventListener('keydown',event=>{
      const box=document.getElementById('practice-keys');
      if(event.key==='Escape'&&box&&!box.hidden&&!this.isAnyModalOrDrawerOpen()) {box.hidden=true;event.preventDefault();}
    },true);
    document.addEventListener('animationend',event=>{
      if(event.animationName==='starPop')event.target.closest?.('.v2-star-pop')?.classList.remove('v2-star-pop');
    });
    window.addEventListener('blur',()=>{
      document.querySelectorAll('#practice-keys kbd.is-down').forEach(key=>key.classList.remove('is-down'));
      this._toastPointerHeld=false;this._toastHovered=false;this._toastFocused=false;this.setToastExpanded(false);
    });
    this.bindImportDropEvents();
  }

  bindV3DetailEvents() {
    this.dom.noteModal?.addEventListener('click', event => {
      const button = event.target.closest('[data-note-version]');
      if (button) this.loadNoteVersion(Number(button.dataset.noteVersion));
    });
    const pin = document.getElementById('lan-sync-join-pin');
    const syncPin = () => {
      if (!pin) return;
      pin.value = pin.value.replace(/\D/g, '').slice(0, 4);
      pin.closest('.lan-otp-entry')?.querySelectorAll('.lan-otp-cell').forEach((cell, index) => {
        const value = pin.value[index] || '—';
        cell.classList.toggle('is-filled', Boolean(pin.value[index]));
        cell.classList.toggle('is-cursor', document.activeElement === pin && index === Math.min(3, pin.selectionStart ?? pin.value.length));
        if (cell.textContent !== value) cell.textContent = value;
      });
    };
    for (const type of ['input', 'focus', 'blur', 'keyup', 'click']) pin?.addEventListener(type, syncPin);
    document.addEventListener('keydown', event => {
      const blank = event.target.closest?.('.rp-blank');
      if (blank && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); blank.click(); }
    });
    const filters = document.getElementById('exam-history-filters');
    filters?.addEventListener('click', () => requestAnimationFrame(() => window.AbyssUI?.syncSegSliders?.(true)));
    const pill = document.createElement('button');
    pill.type = 'button'; pill.id = 'practice-return-pill'; pill.className = 'practice-return-pill'; pill.hidden = true;
    pill.addEventListener('click', async () => {
      await this.returnToPractice();
      if (!this._practiceTrail?.length) this.dom.questionFavBtn?.focus({ preventScroll: true });
    });
    document.body.appendChild(pill);
  }

  bindExamHoldEvents() {
    const button=this.dom.examSubmitBtn;
    if(!button?.addEventListener)return;
    let held=null;
    const cancel=()=>{
      const old=held;held=null;clearTimeout(old?.timer);
      button.classList.remove('is-holding');button.style.removeProperty?.('--hold-progress');
      if(old&&button.hasPointerCapture?.(old.id)) {try{button.releasePointerCapture(old.id);}catch(_) {}}
    };
    this.cancelExamHold=cancel;
    button.addEventListener('pointerdown',event=>{
      if(event.button!==0||event.isPrimary===false||held||this.examSession?.view!=='running')return;
      const session=this.examSession;
      event.preventDefault();
      let fill=button.querySelector('.hold-fill');
      if(!fill){fill=document.createElement('span');fill.className='hold-fill';fill.setAttribute('aria-hidden','true');button.appendChild(fill);}
      held={id:event.pointerId,session,x:event.clientX,y:event.clientY,started:Date.now()};
      try{button.setPointerCapture?.(event.pointerId);}catch(_){}
      button.classList.add('is-holding');
      held.timer=setTimeout(()=>{
        if(!held||held.session!==this.examSession||document.hidden||this.examSession?.view!=='running'){cancel();return;}
        cancel();this.confirmSubmitExam();
      },800);
    });
    button.addEventListener('pointermove',event=>{
      if(!held||held.id!==event.pointerId)return;
      const box=button.getBoundingClientRect();
      if(event.clientX<box.left-8||event.clientX>box.right+8||event.clientY<box.top-8||event.clientY>box.bottom+8)cancel();
    });
    for(const type of ['pointerup','pointercancel','lostpointercapture'])button.addEventListener(type,cancel);
    window.addEventListener('pointerup',()=>{if(held)cancel();});
    window.addEventListener('blur',cancel);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)cancel();});
    window.addEventListener('keydown',event=>{if(event.key==='Escape')cancel();});
  }

  bindToastItemInteractions(item) {
    const el=item.el;
    const action=el.querySelector('.app-toast-action-btn');
    action?.addEventListener('click',event=>{
      if(item.removed)return;
      event.stopPropagation();item.remove(true);
      try{Promise.resolve(item.action.handler()).catch(error=>this.showToast('操作未完成 · '+error.message));}
      catch(error){this.showToast('操作未完成 · '+error.message);}
    });
    let start=null, pointer=null;
    const end=()=>{
      const wasHeld=pointer!=null||start!=null;
      const id=pointer;pointer=null;start=null;
      window.removeEventListener?.('pointerup',end);window.removeEventListener?.('pointercancel',end);
      if(id!=null&&el.hasPointerCapture?.(id)){try{el.releasePointerCapture(id);}catch(_) {}}
      if(!wasHeld)return;
      this._toastPointerHeld=false;
      if(!this._toastHovered&&!this._toastFocused)this.setToastExpanded(false);
    };
    item.cleanupDrag=end;
    el.addEventListener('pointerdown',event=>{
      if(event.target.closest?.('.app-toast-action-btn')||event.button>0)return;
      start=event.clientY;pointer=event.pointerId;
      try{el.setPointerCapture?.(pointer);}catch(_){}
      this._toastPointerHeld=true;this.setToastExpanded(true);
      window.addEventListener('pointerup',end);window.addEventListener('pointercancel',end);
    });
    el.addEventListener('pointermove',event=>{
      if(start==null||item.removed)return;
      if(event.clientY-start < -22){end();item.remove();}
    });
    for(const type of ['pointerup','pointercancel','lostpointercapture'])el.addEventListener(type,end);
  }

  bindImportDropEvents() {
    let depth=0, overlay=null;
    const reset=()=>{depth=0;overlay?.classList.remove('is-hot');};
    const files=event=>Array.from(event.dataTransfer?.types||[]).includes('Files');
    const show=()=>{
      if(!overlay){
        overlay=document.createElement('div');overlay.id='bank-import-dropzone';overlay.className='bank-import-dropzone';overlay.setAttribute('aria-hidden','true');
        overlay.innerHTML='<div class="bank-drop-panel"><svg class="dropzone-svg" viewBox="0 0 600 220" preserveAspectRatio="none" aria-hidden="true"><rect x="3" y="3" width="594" height="214" rx="22" fill="none" vector-effect="non-scaling-stroke"/></svg><strong>松开以导入文件</strong><span>题库包或 .json / .qsbak 学习备份</span></div>';
        document.body.appendChild(overlay);
      }
      overlay.classList.add('is-hot');
    };
    document.addEventListener('dragenter',event=>{if(!files(event))return;event.preventDefault();depth++;show();});
    document.addEventListener('dragover',event=>{if(!files(event))return;event.preventDefault();if(event.dataTransfer)event.dataTransfer.dropEffect='copy';show();});
    document.addEventListener('dragleave',event=>{if(event.relatedTarget===null){reset();return;}if(!files(event))return;if(--depth<=0)reset();});
    document.addEventListener('drop',async event=>{
      if(!files(event))return;event.preventDefault();reset();
      const dropped=Array.from(event.dataTransfer?.files||[]);
      if(this._dropImportBusy)return;
      this._dropImportBusy=true;
      try{for(const file of dropped)await this.importDroppedFile(file);}
      catch(error){this.showToast('文件导入未完成 · '+error.message);}
      finally{this._dropImportBusy=false;}
    });
    window.addEventListener('blur',reset);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)reset();});
    window.addEventListener('keydown',event=>{if(event.key==='Escape')reset();});
  }

  bindReadingDeskEvents() {
    document.getElementById('practice-reading-note')?.addEventListener('click', () => {
      this.clearAutoAdvanceTimers();
      this.openNoteModal();
    });
    document.getElementById('practice-reading-favorite')?.addEventListener('click', () => {
      this.clearAutoAdvanceTimers();
      this.toggleCurrentFavorite();
    });
    document.getElementById('practice-pitfall-toggle')?.addEventListener('click', () => {
      this.clearAutoAdvanceTimers();
      this.toggleResultTwinPanel();
    });
  }
}, {
  published: '_tileHoverTimer cancelExamHold',
  inputs: '_practiceTrail dom examSession',
  state: '_tileHoverTimer _dropImportBusy _toastFocused _toastHovered _toastPointerHeld _v2DetailEventsBound cancelExamHold',
  elements: 'appToast examSubmitBtn noteModal questionFavBtn sheetTileGrid sheetTilePreviewPopover',
  services: 'bindStatsChartEvents clearAutoAdvanceTimers confirmSubmitExam importDroppedFile' + ' ' +
    'isAnyModalOrDrawerOpen loadNoteVersion normalizeShortcutEvent openNoteModal refreshToastMotion' + ' ' +
    'returnToPractice setToastExpanded setUiEdition setUiSkin showSheetHoverPreview showToast' + ' ' +
    'toggleAiTrace toggleAnalysisSection toggleCurrentFavorite toggleResultTwinPanel updateDrawerFades'
});
