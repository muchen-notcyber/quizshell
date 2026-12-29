// [分片→app.js] V2 交互辅助：反馈、知识点阵、答题卡进度、浮层与滚动边界；不改判分或同步算法｜只改分片；改完 npm run build:app
QuizFeatures.define(class UiInteractionDetails {
  uiMotionAllowed() {
    return document.documentElement?.dataset?.motion !== 'off' && document.documentElement?.dataset?.motion !== 'reduced' &&
      !(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  }

  pulseFavoriteFeedback() {
    if (!this.uiMotionAllowed() || !document.querySelectorAll || typeof requestAnimationFrame !== 'function') return;
    document.querySelectorAll('#question-fav-btn, #practice-reading-favorite, .bottom-dock-wrap button:has(use[href="#i-star-fill"])').forEach(button => {
      button.classList.remove('v2-star-pop');
      requestAnimationFrame(() => { if (button.isConnected) button.classList.add('v2-star-pop'); });
    });
  }

  renderKnowledgeDots(total, correct, wrong) {
    total = Math.max(0, Math.floor(Number(total) || 0));
    correct = Math.min(total, Math.max(0, Math.floor(Number(correct) || 0)));
    wrong = Math.min(total - correct, Math.max(0, Math.floor(Number(wrong) || 0)));
    const unanswered = total - correct - wrong;
    if (!total) return '';
    // Small banks use one dot per question; large banks use a labelled proportional sample.
    const cells = Math.min(total, 40), values = [correct, wrong, unanswered];
    const portions = values.map(value => value * cells / total);
    const counts = portions.map(Math.floor);
    const order = [0,1,2].sort((a,b) => (portions[b] - counts[b]) - (portions[a] - counts[a]));
    for (let i=0, left=cells-counts.reduce((a,b)=>a+b,0); i<left; i++) counts[order[i]]++;
    const label = `答对 ${correct} · 答错 ${wrong} · 未答 ${unanswered}${total > cells ? '（点阵按比例显示）' : ''}`;
    return `<div class="knowledge-matrix" role="img" aria-label="${label}" data-total="${total}" data-correct="${correct}" data-wrong="${wrong}">` +
      counts.map((count,i) => `<span class="knowledge-dot-group">${('<i class="knowledge-dot ' + ['is-correct','is-wrong','is-unanswered'][i] + '" aria-hidden="true"></i>').repeat(count)}</span>`).join('') +
      `</div><small class="knowledge-counts">${label}</small>`;
  }

  renderStatsChapterMatrix(bank, answers) {
    if (!bank?.questions?.length) return '';
    const groups = new Map();
    const titles = new Map((bank.chapters || []).map(ch => [String(ch.id), ch.title || ch.name || '未命名章节']));
    for (const q of bank.questions) {
      const id = String(q.chapterId ?? 'unassigned');
      if (!groups.has(id)) groups.set(id, { title:titles.get(id) || q.chapterTitle || '未分章节', total:0, correct:0, wrong:0 });
      const group=groups.get(id), record=answers[q.id];
      group.total++;
      if (record?.answered) group[record.isCorrect ? 'correct' : 'wrong']++;
    }
    return '<section class="stats-section stats-knowledge"><div class="stats-section-head">章节掌握点阵</div>' +
      [...groups.values()].map(g => `<div class="knowledge-chapter"><strong>${this.escapeHtml(g.title)}</strong>${this.renderKnowledgeDots(g.total,g.correct,g.wrong)}</div>`).join('') + '</section>';
  }

  sheetStatusCategory(q, answers, favorites) {
    return favorites[q.id] === true ? 2 : answers[q.id]?.answered ? (answers[q.id].isCorrect ? 0 : 1) : 3;
  }

  syncSheetStatusBar(index) {
    const overlay = this.dom.sheetFullscreenOverlay;
    if (!overlay?.querySelector) return;
    let bar=overlay.querySelector('.sheet-status-bar');
    if (!bar) {
      const header=overlay.querySelector('.sheet-fullscreen-header');
      if (!header) return;
      bar=document.createElement('div'); bar.className='sheet-status-bar'; bar.setAttribute('role','img');
      for (const kind of ['correct','wrong','favorite','unanswered']) {
        const segment=document.createElement('i');segment.className='sheet-status-segment is-'+kind;bar.appendChild(segment);
      }
      header.appendChild(bar);
    }
    const answers=this.getCurrentBankAnswers(), favorites=this.getCurrentBankFavorites();
    const cache=this._sheetStatus;
    if (index == null || !cache || cache.list !== this.currentList) {
      this._sheetStatus={list:this.currentList,categories:[],counts:[0,0,0,0]};
      this.currentList.forEach(q => { const k=this.sheetStatusCategory(q,answers,favorites);this._sheetStatus.categories.push(k);this._sheetStatus.counts[k]++; });
    } else if (this.currentList[index]) {
      const k=this.sheetStatusCategory(this.currentList[index],answers,favorites), previous=cache.categories[index];
      if (previous !== k) {cache.counts[previous]--;cache.counts[k]++;cache.categories[index]=k;}
    }
    const counts=this._sheetStatus.counts, total=this.currentList.length;
    [...bar.children].forEach((segment,i) => {segment.style.width=(total ? counts[i]/total*100 : 0)+'%';});
    bar.setAttribute('aria-label',`答对 ${counts[0]}，答错 ${counts[1]}，收藏 ${counts[2]}，未答 ${counts[3]}；收藏题单独计入金色段`);
  }

  showSheetHoverPreview(tile) {
    if (!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return;
    const index=Number(tile.dataset.idx), q=this.currentList[index];
    if (!q) return;
    const pop=this.dom.sheetTilePreviewPopover;
    if (!pop) return;
    if (pop.style.display === 'block' && !pop.classList.contains('is-hover-preview')) return;
    this._previewIdx=index;
    const record=this.getCurrentBankAnswers()[q.id];
    const state=record?.answered ? (record.isCorrect ? '已答对' : '已答错') : '未答';
    const text=String(q.stem || q.question || '').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();
    if (this.dom.tilePreviewTag) this.dom.tilePreviewTag.textContent=`#${index+1} · ${state}`;
    if (this.dom.tilePreviewTitle) this.dom.tilePreviewTitle.textContent=Array.from(text).slice(0,28).join('')+(Array.from(text).length>28?'…':'');
    if (this.dom.tilePreviewAnswer) this.dom.tilePreviewAnswer.textContent='';
    pop.classList.add('is-hover-preview');pop.style.display='block';
    // 以浮窗实际定位原点换算坐标，兼容带 transform 的答题卡容器。
    pop.style.left = pop.style.top = '0px';
    const bounds = tile.getBoundingClientRect(), box = pop.getBoundingClientRect();
    const left = bounds.left + (bounds.width - box.width) / 2;
    const below = bounds.bottom + 10;
    const top = below + box.height <= innerHeight - 12 ? below : bounds.top - box.height - 10;
    pop.style.left = Math.max(12, Math.min(innerWidth - box.width - 12, left)) - box.left + 'px';
    pop.style.top = Math.max(12, top) - box.top + 'px';
  }

  updateDrawerFades(body) {
    const bodies=body ? [body] : document.querySelectorAll('#bank-drawer-overlay .drawer-body, #settings-drawer-overlay .drawer-body');
    bodies.forEach(el => {
      const max=el.scrollHeight-el.clientHeight;
      el.dataset.scrollFade=max>12 ? (el.scrollTop>4 ? (el.scrollTop<max-4 ? 'both':'start'):'end') : 'none';
    });
  }

  syncStatusIndicator(el, message, kind) {
    if (!el?.dataset) return;
    el.dataset.syncState=kind==='err' ? 'error' : kind==='ok' ? 'success' : /正在|同步中|传输中|连接中/.test(String(message || '')) ? 'busy' : 'idle';
  }

  syncFontBubble(slider, value, percent) {
    if (!slider?.parentNode?.insertBefore || !document.createElement) return;
    let track=slider.parentNode;
    if (!track.classList?.contains('font-rheostat-track')) {
      track=document.createElement('div');track.className='font-rheostat-track';
      slider.parentNode.insertBefore(track,slider);track.appendChild(slider);
      const bubble=document.createElement('output');bubble.className='font-rheostat-bubble';bubble.setAttribute('for',slider.id);bubble.setAttribute('aria-hidden','true');track.appendChild(bubble);
    }
    const bubble=track.querySelector('.font-rheostat-bubble');
    if (!bubble) return;
    bubble.textContent=Number(value).toFixed(2)+'×';
    bubble.style.left=`calc(${percent}% + ${16-percent*0.32}px)`;
  }

  async importDroppedFile(file) {
    if (this.examSession?.view==='running') {this.showToast('请先结束模考，再导入文件');return;}
    if (/\.qsbak$/i.test(file.name)) {
      this.openBackupImport();await this.handleBackupFileSelect(file);return;
    }
    if (/\.json$/i.test(file.name)) {
      const json=JSON.parse((await file.text()).replace(/^\uFEFF/,''));
      if (json?.banks && !Array.isArray(json.banks)) {this.openBackupImport();await this.handleBackupFileSelect(file);return;}
    }
    if (!/\.(bank|json|zip|qspack)$/i.test(file.name)) {this.showToast('请拖入题库文件或 .json / .qsbak 学习备份');return;}
    if (!window.ShellImporter?.importAndApply) {this.showToast('题库导入器尚未就绪，请稍后重试');return;}
    await window.ShellImporter.importAndApply(new Uint8Array(await file.arrayBuffer()),file.name);
  }

  setToastExpanded(expanded) {
    this._toastExpanded=Boolean(expanded);
    this.dom.appToast?.classList.toggle('is-expanded',this._toastExpanded);
    for (const item of this._toastStack || []) {
      if (this._toastExpanded) item.pause?.(); else item.resume?.();
    }
    this._syncToastLayout?.();
  }

  refreshToastMotion() {
    for (const item of this._toastStack || []) {
      if (!item.paused) { item.pause?.(); item.resume?.(); }
      else { item.countdown?.cancel(); item.countdown=null; }
    }
  }

  toggleAnalysisSection(details) {
    const summary=details.querySelector('summary');
    let grid=details.querySelector(':scope > .analysis-collapse-grid');
    if (!grid) {
      grid=document.createElement('div');grid.className='analysis-collapse-grid';
      const inner=document.createElement('div');inner.className='analysis-collapse-inner';
      [...details.childNodes].forEach(node => {if(node!==summary) inner.appendChild(node);});
      grid.appendChild(inner);details.appendChild(grid);
      details.dataset.expanded=String(details.open);
    }
    clearTimeout(details._collapseTimer);cancelAnimationFrame(details._expandFrame);
    const expand=!(details._collapseTarget ?? details.open);
    details._collapseTarget=expand;
    summary.setAttribute('aria-expanded',String(expand));
    if (!this.uiMotionAllowed()) {details.open=expand;details.dataset.expanded=String(expand);delete details._collapseTarget;return;}
    if (expand) {
      details.open=true;
      details._expandFrame=requestAnimationFrame(()=>{
        details._expandFrame=requestAnimationFrame(()=>{details.dataset.expanded='true';delete details._collapseTarget;});
      });
    } else {
      details.dataset.expanded='false';
      details._collapseTimer=setTimeout(()=>{if(details.dataset.expanded==='false') details.open=false;delete details._collapseTarget;},280);
    }
  }

  syncPracticeReadingDesk() {
    const favorite = document.getElementById('practice-reading-favorite');
    if (!favorite) return;
    const q = this.getCurrentQuestion();
    const saved = Boolean(q && this.getCurrentBankFavorites()[q.id]);
    favorite.setAttribute('aria-pressed', String(saved));
    favorite.classList.toggle('is-fav', saved);
    const label = favorite.querySelector('span');
    if (label) label.textContent = saved ? '已收藏' : '收藏';
    const pitfall = document.getElementById('practice-pitfall');
    if (pitfall) pitfall.hidden = !this._currentTwinPair;
    document.getElementById('practice-pitfall-toggle')?.setAttribute('aria-expanded', String(!!this._twinExpanded));
  }

  capturePracticeScroll() {
    const nodes = [document.scrollingElement, ...document.querySelectorAll('#practice-main, #card-container, #card-container .card-main-col, #card-container .dl-pane-stem, #card-container .dl-pane-options, #card-container .dl-pane-analysis')];
    return [...new Set(nodes.filter(Boolean))].map(node => ({ node, top: node.scrollTop, left: node.scrollLeft }));
  }

  restorePracticeScroll(positions) {
    for (const { node, top, left } of positions || []) {
      node.scrollTop = top;
      node.scrollLeft = left;
    }
  }
}, {
  published: '_toastExpanded',
  inputs: '_currentTwinPair _syncToastLayout _toastStack _twinExpanded currentList dom examSession',
  state: '_previewIdx _sheetStatus _toastExpanded',
  elements: 'appToast sheetFullscreenOverlay sheetTilePreviewPopover tilePreviewAnswer tilePreviewTag' + ' ' +
    'tilePreviewTitle',
  services: 'escapeHtml getCurrentBankAnswers getCurrentBankFavorites getCurrentQuestion handleBackupFileSelect' + ' ' +
    'openBackupImport showToast'
});
