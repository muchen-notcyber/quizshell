// [分片→app.js] 恢复中心界面：状态文案、恢复面板、笔记版本对比、还原选择｜只改分片；改完 npm run build:app
QuizFeatures.define(class RecoveryUi {
  backupStatusText() {
    const s=this.loadBackupGuardState();
    return '数据与恢复 · '+(s.pointAt?'本机副本 '+new Date(s.pointAt).toLocaleDateString()+' 后答 '+(s.pointAnswers||0)+' 题':
      s.lastBackupAt?'最近操作 '+new Date(s.lastBackupAt).toLocaleDateString()+' 后答 '+s.answersSinceBackup+' 题':'尚无已核验副本');
  }

  recoveryPanel(title) {
    const body=this.studyPanel(title);
    let host=body;
    const group=cls=>{host=this.studyElement(body,'section');host.className=cls;return host;};
    const add=(tag,text,action)=>this.studyElement(host,tag,text,action);
    const button=(text,action)=>add('button',text,async e=>{
      const b=e.currentTarget;
      b.disabled=true;
      try { await action(); }
      catch(err) {
        const p=add('p','操作未完成 · '+err.message);
        p.setAttribute('role','alert');
        p.scrollIntoView({block:'nearest'});
      } finally { b.disabled=false; }
    });
    if (title!=='数据与恢复') button('返回数据与恢复',()=>this.openRecoveryHub());
    return {add,button,body,group};
  }

  async openRecoveryHub() {
    if (this.examSession) return;
    const {add,button,group}=this.recoveryPanel('数据与恢复');
    group('v4-recovery-shield');
    const shield=add('span','◈ 本机护航');shield.className='v4-only v4-shield-label';
    const close=()=>this._tool('study-modal').classList.remove('open');
    const state=this.loadBackupGuardState();
    const format=t=>t?new Date(t).toLocaleString():'暂无';
    add('h4','本机副本 · '+format(state.pointAt));
    add('p',state.pointAt?state.pointNames+' · 创建后作答 '+(state.pointAnswers||0)+' 次':'尚未创建，当前作答仍只在本机或已导出文件中。');
    add('p','最近导出或同步 '+format(state.lastBackupAt)+' '+(state.lastBackupType||'')+' '+(state.lastBanks||'')+
      '。下载或复制仍需自行确认文件。最近恢复成功 '+format(state.verifiedAt));
    button('创建并读回学习副本',async()=>{await this.createRecovery('手动备份');await this.openRecoveryHub();});
    button('另存完整学习备份',()=>{close();this.openBackupExport();});
    button('选择备份文件恢复',()=>{close();this.openBackupImport();});
    group('v4-recovery-node');
    add('h4','最近接收明细');
    const lastError=this.loadWebdavConfig().lastError;
    if (lastError) add('p','WebDAV · '+lastError);
    const s=this._lastTransfer||safeStorage.getJSON('quiz_transfer_summary',null);
    add('p',this.transferSummary(s));
    if (this._failedTransfer && !this._failedTransfer.options.manual && !this._failedTransfer.options.guard) {
      const f=this._failedTransfer;
      button('重试未提交的数据',async()=>{
        await this.receiveTransfer(f.payload,f.options);
        this._failedTransfer=null;
        await this.openRecoveryHub();
      });
    }
    for (const msg of s?.waiting||[]) add('p',msg);
    for (const m of s?.review||[]) add('p',m+' · 两端记忆卡不同，已留本机副本，请核对复习日期');
    for (const pos of s?.resume||[]) {
      add('p',pos.device+' 练到 '+pos.name+' 第 '+(pos.index+1)+' 题');
      button('接着练',async()=>{
        const bank=this.banks.find(b=>String(b.id)===pos.id);
        if (!bank || bank.revision!==pos.revision || bank.contentStamp!==pos.stamp) throw Error('题库版本已变化');
        if (this.currentBankId!==bank.id && !await this.switchBank(bank.id)) throw Error('题库读取失败');
        const q=this.getCurrentBank().questions.find(q=>String(q.id)===pos.qid);
        if (!q) throw Error('原题已移出');
        close();
        this.jumpToBankQuestion(q,true);
        this.saveLastState();
      });
      button('保留本机位置',()=>{
        s.resume=s.resume.filter(p=>p!==pos);
        safeStorage.setJSON('quiz_transfer_summary',s);
        return this.openRecoveryHub();
      });
    }
    const conflicts=[];
    for (const b of this.banks) {
      this.loadBankData(b.id);
      for (const [qid,n] of Object.entries(this.userNotesMap[b.id]||{})) {
        if (this.getBankSyncMeta(b.id).notes[qid]?.deleteConflict || n.versions?.length>1 && !n.resolvedAt) {
          conflicts.push({bank:b.name,qid,n});
          group('v4-recovery-node is-conflict');
          add('h4','待核对的笔记 · '+b.name+' · '+qid);
          button('对照笔记 · '+b.name+' · '+qid,()=>this.openNoteComparison(b,qid,n));
        }
      }
    }
    if (conflicts.length) button('导出冲突原文',()=>this.downloadTextFile('笔记冲突.json',JSON.stringify(conflicts),'application/json'));
    group('v4-recovery-node');
    add('h4','离线与空间');
    button('逐库核验资源与占用',()=>this.openStorageReport());
    button('局域网题库断点续传 · 试验',()=>this.openSegmentTransfer());
    button('升级前体验检查 · 仅副本',()=>this.openTrialCheck());
    const list=add('div');
    try {
      const keys=await this.recoveryStore('getAllKeys');
      if (!list.isConnected) return;
      add('h4','学习恢复点与待匹配记录');
      add('small','保存在此设备，清除网站数据会一并移除。题库与配图需另存。');
      const items=[];
      for (const p of await window.ShellImporter.migrationPoints()) {
        if (!list.isConnected) return;
        if (!p.payload) {add('p','旧存储迁移副本损坏，未载入');continue;}
        group('v4-recovery-node');
        add('h4','迁移前护航副本');
        add('p','旧存储迁移前 · '+format(p.payload.exportedAt)+' · '+this.spaceLabel(p.bytes)+' · '+
          Object.values(p.payload.banks).map(b=>b.name).join('、'));
        button('从旧存储选择恢复',()=>this.openRestoreSelection(p.payload));
      }
      for (const k of keys.filter(k=>/^(point|pending)-/.test(k))) {
        const {time,names,reason,bytes}=await this.recoveryStore('get',k);
        items.push({k,time,names,reason,bytes});
      }
      for (const row of items.sort((a,b)=>b.time-a.time)) {
        if (!list.isConnected) return;
        group('v4-recovery-node'+(row.k===state.pointKey?' is-latest':''));
        add('h4',row.k===state.pointKey?'最新本机副本':'学习恢复点');
        add('p',row.reason+' · '+format(row.time)+' · '+row.names+' · '+this.spaceLabel(row.bytes));
        button(row.k.startsWith('pending')?'重试匹配此库':'选择恢复范围',async()=>this.openRestoreSelection(await this.readRecovery(row.k)));
        button('另存副本',async()=>this.downloadTextFile('学习副本.json',JSON.stringify(await this.readRecovery(row.k)),'application/json'));
        button('移除此副本',async()=>{
          if (!await this.showConfirm({ title:'移除学习副本', message:'只删除此副本？当前作答、笔记和个人讲解均保留。', confirmText:'移除此副本' })) return;
          await this.recoveryStore('delete',row.k);
          if (row.k===state.pointKey) this.saveBackupGuardState({pointAt:0,pointNames:'',pointKey:''});
          await this.openRecoveryHub();
        });
      }
    } catch(e) { add('p','恢复点读取失败 · '+e.message); }
  }

  openNoteComparison(bank,qid,n) {
    const {add,button}=this.recoveryPanel('笔记冲突 · '+qid);
    const grid=add('div');
    grid.className='recovery-variants';
    for (const v of n.versions||[n]) this.studyElement(grid,'pre',v.text);
    if (this.getBankSyncMeta(bank.id).notes[qid]?.deleteConflict) this.studyElement(grid,'pre','另一端已删除这条笔记');
    const area=add('textarea');
    area.className='backup-textarea';
    area.maxLength=20000;
    area.value=n.text;
    const save=async text=>{
      if (this.userNotesMap[bank.id]?.[qid]!==n) throw Error('笔记已变化，请重新对照');
      this.saveNoteFromInline(qid,text,{bankId:bank.id,rerender:false});
      await this.flushLanSyncUserStore();
      this.renderCurrentQuestion();
      await this.openRecoveryHub();
    };
    add('small','返回会保留双方原文。确认后使用编辑框内容，历史版本仍可在笔记中查看。');
    button('保留双方原文',()=>this.openRecoveryHub());
    button('确认手动合并',()=>{if (!area.value.trim()) throw Error('请填写合并内容');return save(area.value);});
    button('确认删除',async()=>{if (await this.showConfirm({ title:'删除冲突笔记', message:'先留副本，再删除这条笔记？', confirmText:'备份并删除' })) {await this.createRecovery('冲突删除前');await save('');}});
  }

  openRestoreSelection(payload,mode='merge') {
    this.inspectTransfer(payload);
    const {add,button}=this.recoveryPanel('选择恢复范围');
    add('p',(payload.transfer?.device||'旧备份')+' · 格式 '+(payload.version||'旧版')+' · '+
      (payload.exportedAt?new Date(payload.exportedAt).toLocaleString():'时间未知'));
    const check=(text,checked=true)=>{
      const label=add('label'),box=this.studyElement(label,'input');
      box.type='checkbox';box.checked=checked;
      label.append(text);return box;
    };
    const banks=Object.entries(payload.banks).map(([id,b])=>[id,check((b.name||id)+' · '+(b.revision||'旧版')+' · '+
      Object.keys(b.answers||{}).length+' 题')]);
    const fields=Object.entries(this.transferFields()).map(([k,t])=>[k,check(t)]);
    const global=check('同时恢复全局统计、考期与离库文字',false);
    const settings=check('同时恢复外观、答题和组卷设置（仅覆盖）',false);
    const replace=check('仅覆盖勾选范围（不勾选则合并）',mode==='overwrite');
    const checked=list=>list.filter(([,b])=>b.checked).map(([id])=>id);
    button('预览变化',async()=>{
      const opts={ids:checked(banks),fields:checked(fields),global:global.checked,settings:settings.checked,
        manual:true,mode:replace.checked?'overwrite':'merge'};
      if (!opts.fields.length) opts.ids=[]; // 可单独恢复全局数据或设置，不触及任何库
      if (!opts.ids.length && !opts.global && !(opts.settings && opts.mode==='overwrite')) {
        throw Error('请勾选题库与记录类型，或选择全局数据或覆盖设置');
      }
      await this.prepareTransfer();
      const plan=this.planTransfer(payload,opts);
      if (!opts.ids.length && !Object.entries(plan.out).some(([k,v])=>k!=='banks' && k!=='vocabByBank' && v!=null)) {
        throw Error('备份中没有所选的全局数据或设置');
      }
      opts.preview=this.transferFingerprint(plan.local);
      const preview=this.stageTransfer(plan);
      const ui=this.recoveryPanel('确认'+(plan.mode==='overwrite'?'覆盖':'合并'));
      ui.add('p',this.transferSummary(preview.summary));
      const labels={dailyStats:'全局统计',examPlanConfig:'考期',lessonArchive:'离库文字',settings:'个人设置',examConfig:'组卷配置'};
      const included=Object.keys(labels).filter(k=>plan.out[k]!=null).map(k=>labels[k]);
      if (included.length) ui.add('p','包含'+included.join('、')+'。');
      if (plan.pending.length && (opts.global || (opts.settings && plan.mode==='overwrite'))) {
        ui.add('p','有待匹配题库，本次跳过全局数据和设置。');
      }
      for (const r of plan.rows) ui.add('p',r.name+' → '+r.id+' · '+(r.detail.join('，')||'内容一致或字段缺省'));
      for (const r of plan.pending) ui.add('p',r.name+' · '+r.error+'，将独立保存');
      ui.add('small','提交前创建本机副本。缺失字段保留原值，清空只作用于显式空集合。');
      ui.button('修改选择',()=>this.openRestoreSelection(payload,opts.mode));
      ui.button('确认并保存',async()=>{
        await this.receiveTransfer(payload,opts);
        await this.openRecoveryHub();
      });
      ui.button('另存当前数据并取消',()=>{this._tool('study-modal').classList.remove('open');this.openBackupExport();});
    });
  }

  async openTrialCheck() {
    const {add,button}=this.recoveryPanel('升级体验 · 仅本机');
    add('p','手机、平板、Windows 与网页共用学习备份 v2。新版增加笔记变更来源与续练建议，旧端回写可能丢字段。草稿留在原设备，题库和配图单独保存。');
    for (const bank of this.banks) add('small',bank.name+' · '+(bank.revision||'旧版'));
    add('p','只在临时副本检查当前记录，不安装更新、不上传。可另选旧备份检查映射。');
    button('自愿参加并验证副本',async()=>{
      const {key}=await this.createRecovery('升级体验前');
      const saved=await this.readRecovery(key);
      const plan=this.planTransfer(saved,{mode:'overwrite'});
      const stage=this.stageTransfer(plan);
      if (plan.pending.length || stage.result.appliedBanks.length!==Object.keys(saved.banks).length) throw Error('存在待匹配记录');
      this.saveBackupGuardState({trialAt:Date.now()});
      add('p','已读回 '+plan.rows.length+' 库，模拟恢复通过。未替换当前数据。');
    });
    button('检查旧文件（只读）',()=>{
      const input=add('input');input.type='file';input.accept='.json,.qsbak';
      input.onchange=async()=>{
        try {
          const bytes=new Uint8Array(await input.files[0].arrayBuffer());
          const data=JSON.parse(this.isGzipBytes(bytes)?await this.decompressGzipToText(bytes):new TextDecoder().decode(bytes));
          await this.prepareTransfer();
          const plan=this.planTransfer(data);
          add('p','模拟结果 · '+this.transferSummary(this.stageTransfer(plan).summary));
          for (const r of plan.pending) add('p',r.name+' · '+r.error);
        } catch(e) { add('p','无法读取 · '+e.message); }
      };
      input.click();
    });
    button('退出本机体验并保留副本',()=>{this.saveBackupGuardState({trialAt:0});return this.openRecoveryHub();});
  }
}, {
  inputs: '_lastTransfer _tool banks currentBankId examSession userNotesMap',
  state: '_failedTransfer',
  services: 'createRecovery decompressGzipToText downloadTextFile flushLanSyncUserStore getBankSyncMeta' + ' ' +
    'getCurrentBank inspectTransfer isGzipBytes jumpToBankQuestion loadBackupGuardState loadBankData' + ' ' +
    'loadWebdavConfig openBackupExport openBackupImport openSegmentTransfer openStorageReport' + ' ' +
    'planTransfer prepareTransfer readRecovery receiveTransfer recoveryStore renderCurrentQuestion' + ' ' +
    'saveBackupGuardState saveLastState saveNoteFromInline showConfirm spaceLabel stageTransfer' + ' ' +
    'studyElement studyPanel switchBank transferFields transferFingerprint transferSummary'
});
