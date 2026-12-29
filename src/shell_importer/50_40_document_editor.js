// [分片→shell_importer.js] 文档逐题校对、本机修订与原文回看，使用现有修订确认和事务｜只改分片；改完 npm run build:parts
  const localDocument=Symbol('local-document'),privateJson=Symbol('private-json');
  function chooseTextEncoding(bytes,name){
    if(document.getElementById('doc-encoding'))throw Error('请先完成当前编码选择');
    return new Promise(resolve=>{
      const dlg=document.createElement('dialog');
      dlg.className='revision-preview';dlg.id='doc-encoding';dlg.setAttribute('aria-labelledby','doc-encoding-title');
      const header=document.createElement('header');
      const title=document.createElement('h3');title.id='doc-encoding-title';title.textContent='选择文件编码';
      const closeBtn=document.createElement('button');closeBtn.type='button';closeBtn.dataset.act='close';closeBtn.textContent='取消';
      header.append(title,closeBtn);
      const note=document.createElement('p');note.className='doc-encoding-note';
      note.textContent='「'+name+'」不是有效 UTF-8，请显式选择 GBK 或 GB18030 并核对预览；确认后将保留原始字节与所选编码，取消不会写入。';
      const fieldset=document.createElement('fieldset');fieldset.className='doc-encoding-choices';
      const legend=document.createElement('legend');legend.textContent='文本编码';fieldset.append(legend);
      const choices=[
        ['gbk','GBK（简体中文双字节）'],
        ['gb18030','GB18030（兼容 GBK 与四字节扩展汉字）']
      ];
      for(const [val,labelText] of choices){
        const label=document.createElement('label');
        const input=document.createElement('input');input.type='radio';input.name='doc-text-encoding';input.value=val;
        const span=document.createElement('span');span.textContent=labelText;
        label.append(input,span);fieldset.append(label);
      }
      const status=document.createElement('div');status.className='doc-status';status.setAttribute('role','status');
      status.textContent='请先选择 GBK 或 GB18030 进行严格解码与预览';
      const previewBox=document.createElement('section');previewBox.className='doc-encoding-preview';previewBox.hidden=true;
      const itemsBox=document.createElement('div');itemsBox.className='doc-encoding-items';
      const details=document.createElement('details');details.open=true;
      const summary=document.createElement('summary');summary.textContent='解码原文预览';
      const pre=document.createElement('pre');details.append(summary,pre);
      previewBox.append(itemsBox,details);
      const footer=document.createElement('footer');
      const cancelBtn=document.createElement('button');cancelBtn.type='button';cancelBtn.dataset.act='cancel';cancelBtn.textContent='取消';
      const confirmBtn=document.createElement('button');confirmBtn.type='button';confirmBtn.className='primary-btn';
      confirmBtn.dataset.act='confirm';confirmBtn.disabled=true;confirmBtn.textContent='使用所选编码进入校对';
      footer.append(cancelBtn,confirmBtn);
      dlg.append(header,note,fieldset,status,previewBox,footer);
      let selected='',valid=false,settled=false;
      const done=result=>{
        if(settled)return;
        settled=true;
        unregister?.();
        if(dlg.open)dlg.close();
        dlg.remove();
        resolve(result);
      };
      const cancel=()=>done(null);
      const unregister=window.OverlayStack?.register?.({id:'doc-encoding',z:3600,isOpen:()=>dlg.open,close:()=>{cancel();return !dlg.open;}});
      dlg.oncancel=e=>{e.preventDefault();cancel();};
      dlg.onclose=()=>{if(!settled)done(null);};
      closeBtn.onclick=cancel;cancelBtn.onclick=cancel;
      confirmBtn.onclick=()=>{if(selected&&valid)done(selected);};
      function addLine(parent,tag,text,cls){
        const node=document.createElement(tag);if(cls)node.className=cls;node.textContent=text;parent.append(node);return node;
      }
      function updatePreview(chosen){
        selected=chosen;valid=false;confirmBtn.disabled=true;
        itemsBox.replaceChildren();pre.textContent='';
        try{
          const res=DocBank.previewEncoding(bytes,name,chosen);
          valid=true;confirmBtn.disabled=false;
          status.classList.remove('doc-alert');
          const countText=res.items.length?'预览前 '+res.items.length+' 题':'无预览题';
          status.textContent=res.encoding.toUpperCase()+' 严格解码成功 · '+countText+(res.truncated?'（仅展示开头样本）':'')+'，请核对是否无乱码';
          for(const [idx,q] of res.items.entries()){
            const card=document.createElement('div');card.className='doc-encoding-item';
            const unrecognized=q.flags?.includes('未识别题目边界，请手动整理')&&!q.stem;
            const head=(q.number?'题号 '+q.number:'第 '+(idx+1)+' 项')+(q.chapter?' · '+q.chapter:'');
            addLine(card,'strong',head);
            if(unrecognized){
              addLine(card,'p','未识别标准题干/答案边界，可在下一步校对中手动整理');
            }else{
              addLine(card,'p',q.stem||'（无题干）');
              if(q.options.length){
                const optText=q.options.map(o=>o.key+'. '+o.text).join('  ');
                addLine(card,'p',optText,'doc-encoding-opts');
              }
              addLine(card,'p','答案：'+(q.answer||'（空）'));
            }
            itemsBox.append(card);
          }
          pre.textContent=res.excerpt;
          previewBox.hidden=false;
        }catch(e){
          previewBox.hidden=true;
          status.classList.add('doc-alert');
          status.textContent=e?.message||'编码预览失败';
        }
      }
      fieldset.addEventListener('change',e=>{
        if(e.target?.name==='doc-text-encoding')updatePreview(e.target.value);
      });
      document.body.append(dlg);dlg.showModal();
      title.tabIndex=-1;title.focus();
    });
  }
  function openDocumentReview(doc,baseRevision,legacy){
    if(document.getElementById('doc-review'))throw Error('请先完成当前校对');
    const dlg=document.createElement('dialog');
    dlg.className='revision-preview';dlg.id='doc-review';dlg.setAttribute('aria-labelledby','doc-title');
    dlg.innerHTML='<header><h3 id="doc-title">题库校对</h3><button data-act="close">取消</button></header>'+
      '<label>题库名称<input name="name" maxlength="100"></label>'+
      '<nav><button data-act="prev" aria-label="上一题">‹</button><select aria-label="选择题目"></select><button data-act="next" aria-label="下一题">›</button><button data-act="add">新增题</button></nav>'+
      '<section><details open><summary>原文</summary><pre></pre><button data-act="all">查看完整原文</button> <button data-act="download">保存原文件</button></details>'+
      '<div class="doc-edit"></div></section>'+
      '<div class="doc-status" role="status"></div><footer><button data-act="pending"></button><button class="primary-btn" data-act="save"></button></footer>';
    const find=s=>dlg.querySelector(s),btn=a=>find('[data-act="'+a+'"]'),rows=doc.rows;
    let index=0,busy=false,dirty=false,full=false,timer;
    const editor=find('.doc-edit'),list=find('nav select'),status=find('[role=status]');
    find('[name=name]').value=doc.name;
    find('[name=name]').oninput=e=>{doc.name=e.target.value;dirty=true;};
    btn('save').textContent=baseRevision?'预览更新':doc.snapshot?'保存私人副本':'确认导入';
    if(doc.snapshot)find('h3').textContent=baseRevision?'编辑私人题库':'创建私人副本 · 原库与记录不变';
    if(legacy)find('[name=name]').readOnly=true;
    if(doc.transcription){btn('all').hidden=true;find('h3').textContent='手动转录 · 未识别文字';}
    if(doc.archive)btn('download').title='原件未经净化，请仅用可信工具离线查看';
    if(doc.snapshot)btn('download').textContent='保存库内快照';
    function add(parent,tag,text){
      const node=document.createElement(tag);node.textContent=text;parent.append(node);return node;
    }
    function action(parent,text,fn){
      const b=add(parent,'button',text);b.onclick=fn;return b;
    }
    if(doc.transcription&&!baseRevision)offerScan(dlg,doc,()=>dirty,()=>{dlg.onclose=null;clearTimeout(timer);unregister?.();dlg.close();dlg.remove();});
    const pageSize=64;
    let results,count,kept,start=0;
    function check(){
      clearTimeout(timer);
      if(!results){
        results=DocBank.issues(rows);
        count=results.filter(r=>r.blocked).length;
        kept=rows.filter(r=>!r.removed).length;
      }
      const current=results[index],q=rows[index];
      btn('pending').textContent=count?'待核 '+count+' 题':'已核对';
      btn('pending').disabled=!count;
      status.textContent=q.removed?'已移出 · 原文与历史保留':current.errors.join(' · ')||
        (current.warnings.length&&!q.checked?current.warnings.join(' · '):'本机保存 · 保留 '+kept+' 题');
      status.classList.toggle('doc-alert',current.blocked);
      const verify=find('.doc-verify');
      verify.hidden=!current.warnings.length||q.removed;
      verify.querySelector('span').textContent='我已对照原文确认：'+current.warnings.join('、');
      verify.querySelector('input').checked=q.checked;
      for(let i=start;i<Math.min(rows.length,start+pageSize);i++){
        const r=rows[i];
        const text=(i+1)+(rows.length>pageSize?'':' / '+rows.length)+(r.removed?' · 已移出':results[i].blocked?' · 待核':'')+'　'+r.stem.slice(0,30);
        const option=list.options[i-start];
        if(option.text!==text)option.text=text;
      }
      return results;
    }
    // Keep long source text out of layout until its segment is requested.
    const segments=add(find('details'),'select','');
    let pageText;
    function pagedSource(){
      if(!doc.pageStarts)return doc.original;
      if(pageText===undefined){
        let page=0;
        pageText=doc.original.split('\n').map((line,i)=>doc.pageStarts[page]===i?
          '—— 第 '+(++page)+' 页 ——\n'+line:line).join('\n');
      }
      return pageText;
    }
    segments.setAttribute('aria-label','原文分段');
    segments.hidden=true;
    segments.onchange=()=>showSource();
    function showSource(){
      const q=rows[index];
      find('summary').textContent=(doc.snapshot?'库内快照 · ':(doc.location||'原文')+' · ')+(q.officePosition||q.pdfPosition|| (doc.snapshot&&q.line?'第 '+q.line+' 题':q.line?'第 '+q.line+' 行':'手动新增'));
      let source=full?pagedSource():q.source||'本题为手动新增。';
      segments.hidden=!full||source.length<=32768;
      if(!segments.hidden){
        if(!segments.length){
          let offset=0;
          while(offset<source.length){
            segments.add(new Option('原文第 '+(segments.length+1)+' 段',String(offset)));
            offset+=32768;
            if(/[\uDC00-\uDFFF]/.test(source[offset]||''))offset++;
          }
        }
        source=source.slice(Number(segments.value),Number(segments.options[segments.selectedIndex+1]?.value??source.length));
      }else segments.selectedIndex=0;
      const pre=find('pre');pre.textContent=source;
      if(doc.images?.length){
        const text=pre.textContent;
        pre.replaceChildren();
        let start=0;
        for(const m of text.matchAll(/【原图(\d+)】/g)){
          const src=DocBank.imageSource(doc,m[1]);
          if(!src)continue;
          pre.append(text.slice(start,m.index+m[0].length));
          const img=document.createElement('img');
          img.alt=m[0];img.src=src;img.style.maxWidth='100%';img.style.display='block';
          pre.append(img);start=m.index+m[0].length;
        }
        pre.append(text.slice(start));
      }
      if(doc.scanPages)showScan(pre,doc,q,full);
      btn('all').textContent=full?'返回本题':doc.archive?'查看全部提取文字':'查看完整原文';
      find('pre').scrollTop=0;
    }
    function render(){
      clearTimeout(timer);full=false;showSource();
      const q=rows[index];
      btn('prev').disabled=index===0;btn('next').disabled=index===rows.length-1;
      btn('add').disabled=rows.length>=DocBank.maxRows;
      if(rows.length>pageSize)find('h3').textContent=(baseRevision?'校订':'校对')+' '+(index+1)+' / '+rows.length;
      start=Math.floor(index/pageSize)*pageSize;
      list.replaceChildren();
      for(let i=start;i<Math.min(rows.length,start+pageSize);i++)list.add(new Option('',String(i)));
      if(rows.length>pageSize){
        const group=document.createElement('optgroup');group.label='跳到其他题段';
        for(let i=0;i<rows.length;i+=pageSize)if(i!==start)
          group.append(new Option('第 '+(i+1)+'–'+Math.min(i+pageSize,rows.length)+' 题',String(i)));
        list.append(group);
      }
      list.selectedIndex=index-start;
      editor.replaceChildren();
      const fields=add(editor,'fieldset','');fields.disabled=q.removed;
      function changed(){results=null;dirty=true;q.checked=false;clearTimeout(timer);timer=setTimeout(check,160);}
      function field(parent,title,obj,key,lines=0){
        const label=add(parent,'label',title);
        const input=add(label,lines?'textarea':'input','');input.name=key;input.value=obj[key];
        if(lines)input.rows=lines;
        input.maxLength=key==='key'?1:16000;
        input.oninput=()=>{obj[key]=input.value;changed();};
        return input;
      }
      const meta=add(fields,'div','');meta.className='doc-meta';
      field(meta,'章节',q,'chapter');field(meta,'题号',q,'number');
      const type=add(add(meta,'label','题型'),'select','');type.name='type';
      for(const [k,t] of [['','待确认'],['single','单选'],['multiple','多选'],['judge','判断']])type.add(new Option(t,k));
      if(![...type.options].some(o=>o.value===q.type))type.add(new Option(q.type,q.type));
      type.value=q.type;type.onchange=()=>{q.type=type.value;changed();};
      field(fields,'题干',q,'stem',3);
      const opts=add(fields,'div','');
      function drawOptions(){
        opts.replaceChildren();
        q.options.forEach((o,i)=>{
          const line=add(opts,'div','');line.className='doc-choice';
          field(line,'键',o,'key');field(line,'选项 '+(i+1),o,'text',1);
          action(line,'−',()=>{q.options.splice(i,1);changed();drawOptions();}).setAttribute('aria-label','删除选项 '+(i+1));
        });
      }
      drawOptions();
      action(fields,'添加选项',()=>{
        const key=[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find(k=>!q.options.some(o=>o.key===k));
        if(!key||q.options.length>=26)return;
        q.options.push({key,text:''});changed();drawOptions();opts.lastChild.querySelector('textarea').focus();
      });
      field(fields,'答案（按原文填写字母，多选可用 A,C）',q,'answer');
      field(fields,'解析（选填）',q,'analysis',2).placeholder='未提供解析';
      const verify=add(editor,'label','');verify.className='doc-verify';
      const box=add(verify,'input','');box.type='checkbox';add(verify,'span','');
      box.onchange=()=>{
        q.checked=box.checked;dirty=true;
        // Acknowledgement alone never changes duplicate groups or field errors.
        if(results){
          const row=results[index];
          const blocked=!q.removed&&!!(row.errors.length||row.warnings.length&&!q.checked);
          count+=Number(blocked)-Number(row.blocked);row.blocked=blocked;
        }
        check();
      };
      action(editor,q.removed?'恢复本题':'移出本题',()=>{results=null;q.removed=!q.removed;dirty=true;render();}).dataset.act='remove';
      check();editor.scrollTop=0;find('section').scrollTop=0;
    }
    list.onchange=()=>{index=Number(list.value);render();};
    btn('prev').onclick=()=>{index--;render();};
    btn('next').onclick=()=>{index++;render();};
    btn('all').onclick=()=>{full=!full;showSource();};
    btn('download').onclick=()=>{
      const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([doc.archive?Uint8Array.from(atob(doc.archive),c=>c.charCodeAt(0)):doc.original],{type:'application/octet-stream'}));
      a.download=doc.file;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
    };
    btn('add').onclick=()=>{
      const q=DocBank.blank();q.chapter=rows[index].chapter;q.options=[{key:'A',text:''},{key:'B',text:''}];
      if(doc.scanPages)q.flags.push('已对照扫描原件手动转录');
      if(doc.transcription){q.source=doc.original;q.flags.push('已对照原件手动转录');}
      results=null;rows.push(q);index=rows.length-1;dirty=true;render();find('[name=stem]').focus();
    };
    btn('pending').onclick=()=>{
      const checks=check();
      for(let i=1;i<=rows.length;i++){
        const n=(index+i)%rows.length;
        if(checks[n].blocked){index=n;render();break;}
      }
    };
    function leave(){
      if(!busy&&(!dirty||window.confirm('放弃本次未保存的修改？原题库不变。')))dlg.close();
    }
    btn('close').onclick=leave;dlg.oncancel=e=>{e.preventDefault();leave();};
    const unregister=window.OverlayStack?.register?.({id:'doc-review',z:3600,isOpen:()=>dlg.open,
      close:()=>{
        const revision=document.querySelector('dialog.revision-preview[open]:not(#doc-review)');
        if(revision){revision.close('cancel');return false;}
        leave();return !dlg.open;
      }});
    dlg.onclose=()=>{clearTimeout(timer);unregister?.();dlg.remove();};
    btn('save').onclick=async()=>{
      if(busy||_busy)return;
      const pending=check().findIndex(r=>r.blocked);
      if(pending>=0){index=pending;render();return;}
      try{
        busy=true;dlg.inert=true;status.textContent='正在核对题库版本…';
        await new Promise(resolve=>setTimeout(resolve,32));
        const payload=DocBank.pack(doc,baseRevision);
        const bank=await importAndApply(new TextEncoder().encode(JSON.stringify(payload)),doc.file,null,
          {useWorker:false,[localDocument]:doc,[privateJson]:legacy});
        if(!bank)throw _lastImportError||Error('导入未完成，请重试');
        dlg.close();
      }catch(e){status.textContent=e.message;status.classList.add('doc-alert');}
      finally{busy=false;dlg.inert=false;}
    };
    document.body.append(dlg);render();dlg.showModal();
    if(!doc.transcription&&window.matchMedia?.('(max-width: 680px)')?.matches)find('details').open=false;
    find('h3').tabIndex=-1;find('h3').focus();
  }

  async function editLocalDocument(){
    const banks=_app.banks.filter(b=>b.questionCount||b.questions?.length);
    if(!banks.length){_app.showToast('请先从题库大厅导入文档或表格');return;}
    async function edit(b){
      try{
        const bank=await loadBankById(b.id)||b;
        if(bank===b&&bank.documentDraft)throw Error('无法读取本机原文，请重新加载题库');
        const legacy=bank.localJson&&!bank.stableBankId?{id:bank.id,at:bank.importedAt}:null;
        if(bank.documentDraft?.version===1){
          openDocumentReview(bank.documentDraft,revisionKey(bank),legacy);return;
        }
        // Only the file picker can mark a plain, unversioned JSON file as private.
        // Older imports have no reliable origin. Fork them with an independent bank ID.
        if(!bank.questions?.length||bank.questions.length>500)throw Error('仅支持 1–500 题的小型题库');
        const original=JSON.stringify(bank.questions,null,2);
        if(new Blob([original]).size>DocBank.MiB)throw Error('库内快照超过 1 MiB，无法安全编辑');
        const plain=value=>{
          const text=String(value??'').replace(/<\/p>\s*<p>/gi,'\n').replace(/<br\s*\/?>/gi,'\n').replace(/<\/?p>/gi,'');
          if(/<\/?[a-z][^>]*>/i.test(text))throw Error('含图片、公式标签或富文本，暂不转换，以免丢失内容');
          return decodeBankHtmlEntities(text);
        };
        const rows=bank.questions.map((q,i)=>{
          if(!['single','multiple','judge'].includes(q.type)||q.sectionId||q.deepAnalysis||q.translation||q.vocabList||q.optionTranslations||q.twin_id||q.meta?.reviewStatus==='pending')
            throw Error('包含小节、扩展字段、待核或非选择判断题，暂不支持无损编辑');
          return {...DocBank.blank(JSON.stringify(q,null,2),i+1),id:String(q.id),chapter:q.chapterTitle||'',
            chapterId:q.chapterId,initialChapter:q.chapterTitle||'',number:String(q.bianhao??''),type:q.type,
            stem:plain(q.question),analysis:plain(q.analysis),answer:Array.isArray(q.answer)?q.answer.join(','):String(q.answer??''),
            options:q.options.map(o=>({key:o.key,text:plain(o.text)}))};
        });
        const doc={version:1,stableBankId:DocBank.blank().id,snapshot:true,name:legacy?bank.name:bank.name+' · 私人副本',
          file:'题库快照.json',original,rows};
        openDocumentReview(doc,legacy?revisionKey(bank):undefined,legacy);
      }catch(e){_app.showToast(e.message);}
    }
    if(banks.length===1)return edit(banks[0]);
    const chooser=document.createElement('dialog');chooser.id='doc-chooser';chooser.className='revision-preview';
    const title=document.createElement('h3');title.textContent='选择本机题库';chooser.append(title);
    for(const b of [...banks,null]){
      const button=document.createElement('button');button.textContent=b?b.name+(b.localJson||b.documentDraft||b.editableDocument?' · 编辑':' · 另存私人副本'):'取消';
      button.onclick=()=>{chooser.close();if(b)edit(b);};chooser.append(button);
    }
    const unregister=window.OverlayStack?.register?.({id:'doc-chooser',z:3600,isOpen:()=>chooser.open,close:()=>{chooser.close();return true;}});
    chooser.onclose=()=>{unregister?.();chooser.remove();};document.body.append(chooser);chooser.showModal();
  }

