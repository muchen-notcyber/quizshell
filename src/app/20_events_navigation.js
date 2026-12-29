// [分片→app.js] bindEvents() 总入口：按顺序调用 20_10~20_50 的绑定子方法；另有自定义快捷键弹窗与角标同步｜只改分片；改完 npm run build:app
QuizFeatures.define(class EventsNavigation {
  bindEvents() {
    // 事件绑定按界面区域拆成多个子方法，按原注册顺序依次调用；this 指向与闭包行为保持不变
    this.bindHeaderDrawerEvents();
    this.bindExamEvents();
    this.bindBackupSyncEvents();
    this.bindPracticeToolbarEvents();
    this.bindSheetTileEvents();
    this.bindToolbarNotesHeaderEvents();
    this.bindResetAndOverlayEvents();
    this.bindVocabEvents();
    this.bindInteractionDetailEvents();
    this.bindKeyboardGlobalEvents();
  }

  /**
   * 初始化电脑端自定义快捷键界面并同步全站快捷键角标。
   */
  initCustomShortcutsUI() {
    this.isDesktopShortcuts = this.isDesktopShortcutEnv();
    if (document.body) {
      document.body.setAttribute('data-desktop-shortcuts', this.isDesktopShortcuts ? 'true' : 'false');
    }
    if (this.isDesktopShortcuts) {
      this.renderKeyboardShortcutsModal();
      this.syncShortcutBadgesUI();
    }
  }

  /**
   * 渲染电脑端自定义快捷键设置弹窗的分组按键列表。
   */
  renderKeyboardShortcutsModal() {
    const grid = document.getElementById('keyboard-shortcuts-grid');
    if (!grid) return;
    const schema = this.getShortcutSchema();
    let lastGroup = '';
    const html = [];

    schema.forEach(item => {
      if (item.group !== lastGroup) {
        lastGroup = item.group;
        html.push(`<div class="shortcut-group-title">${this.escapeHtml(item.group)}</div>`);
      }
      const curKey = this.getEffectiveShortcutKey(item.id);
      const isRecording = this._recordingShortcutAction === item.id;
      const isCustom = curKey !== item.defaultKey;
      const btnText = isRecording ? (this._shortcutLiveKey || '请按下新键…') : this.formatShortcutKey(this._shortcutPreview?.actionId===item.id?this._shortcutPreview.key:curKey);
      const cls = ['shortcut-kbd-btn'];
      if (isRecording) cls.push('is-recording');
      else if (isCustom) cls.push('is-custom');

      html.push(`
        <div class="shortcut-item">
          <div class="shortcut-item-info">
            <span class="shortcut-item-name">${this.escapeHtml(item.label)}</span>
            <span class="shortcut-item-hint">${this.escapeHtml(item.hint)}</span>
          </div>
          <button type="button" class="${cls.join(' ')}" data-shortcut-action="${item.id}" title="${isRecording ? '按下键盘新键完成绑定，按 Esc 取消' : '点击重新绑定快捷键'}">
            ${btnText.split(/\s*\+\s*/).map(k=>`<kbd>${this.escapeHtml(k)}</kbd>`).join('<span aria-hidden="true"> + </span>')}
          </button>
        </div>
      `);
    });

    const preview=this._shortcutPreview;
    if(preview) {
      const target=schema.find(x=>x.id===preview.actionId);
      const conflicts=schema.filter(x=>x.id!==preview.actionId && !this.canShortcutsCoexist(preview.actionId,x.id) && this.getEffectiveShortcutKey(x.id)===preview.key);
      html.unshift(`<section class="v4-shortcut-preview" role="status"><strong>${this.escapeHtml(target?.label||'快捷键')} · ${this.escapeHtml(this.formatShortcutKey(preview.key))}</strong>
        <p>${conflicts.length?'与 '+conflicts.map(x=>this.escapeHtml(x.label)).join('、')+' 冲突，确认后按原规则互换或解除冲突。':'组合键已捕获，确认后生效。'}</p>
        <button type="button" data-shortcut-confirm>${conflicts.length?'一键替换':'使用此快捷键'}</button><button type="button" data-shortcut-cancel>取消</button></section>`);
    }
    grid.innerHTML = html.join('');
    if(preview) {
      const warning=grid.querySelector?.('.v4-shortcut-preview');
      warning?.scrollIntoView?.({block:'nearest'});
      warning?.querySelector?.('button')?.focus?.({preventScroll:true});
    }
  }

  /**
   * 同步更新主界面上的快捷键提示角标（大屏右侧伴侣卡、解析折叠与沉浸模式提示）。
   */
  syncShortcutBadgesUI() {
    if (!this.isDesktopShortcuts) return;
    const fmt = (id) => this.formatShortcutKey(this.getEffectiveShortcutKey(id));

    // 2. 右侧大屏伴侣卡片快捷键徽章
    const badgeMap = {
      options_group: `${fmt('opt_a')} / ${fmt('opt_b')} / ${fmt('opt_c')} / ${fmt('opt_d')}`,
      nav_group: `${fmt('nav_prev')} / ${fmt('nav_next')}`,
      nav_space_next: fmt('nav_space_next'),
      submit_multi: fmt('submit_multi'),
      toggle_recite: fmt('toggle_recite'),
      toggle_recite_opt_trans: fmt('toggle_recite_opt_trans'),
      open_search: fmt('open_search'),
      open_sheet: fmt('open_sheet'),
    };
    document.querySelectorAll('[data-shortcut-badge]').forEach(el => {
      const key = el.getAttribute('data-shortcut-badge');
      if (key && badgeMap[key]) {
        el.textContent = badgeMap[key];
      }
    });

    // 3. 按钮 tooltip 联动
    const analysisBtn = document.getElementById('analysis-collapse-toggle');
    if (analysisBtn) analysisBtn.title = `展开/收起详细解析 (快捷键 ${fmt('toggle_analysis')})`;
    const immersiveBtn = document.getElementById('toggle-immersive-btn');
    if (immersiveBtn) immersiveBtn.title = `身临其境：全屏沉浸刷题 (快捷键 ${fmt('toggle_immersive')})`;
    const reciteOptTransBtn = document.getElementById('toggle-recite-opt-trans-btn');
    if (reciteOptTransBtn) reciteOptTransBtn.title = `背题模式下隐藏/显示选项汉译 (快捷键 ${fmt('toggle_recite_opt_trans')})`;
  }
}, {
  inputs: '_recordingShortcutAction _shortcutLiveKey _shortcutPreview',
  state: 'isDesktopShortcuts',
  services: 'bindBackupSyncEvents bindExamEvents bindHeaderDrawerEvents bindInteractionDetailEvents' + ' ' +
    'bindKeyboardGlobalEvents bindPracticeToolbarEvents bindResetAndOverlayEvents bindSheetTileEvents' + ' ' +
    'bindToolbarNotesHeaderEvents bindVocabEvents canShortcutsCoexist escapeHtml formatShortcutKey' + ' ' +
    'getEffectiveShortcutKey getShortcutSchema isDesktopShortcutEnv'
});
