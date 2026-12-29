// [分片→shell_importer.js] 本地文档题库：保留原始文本与非 UTF-8 原件，显式字段解析与逐题校验｜只改分片；改完 npm run build:parts
  const DocBank = (() => {
    const MiB=1024*1024, limit=4*MiB, maxRows=4000, draftLimit=12*MiB;
    const id=()=> 'doc_'+Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
    const blank=(source='',line=0)=>({id:id(),source,line,chapter:'',number:'',stem:'',options:[],answer:'',analysis:'',type:'',flags:[],removed:false,checked:false});
    const aliases=new Map(Object.entries({
      '题号':'number','编号':'number',number:'number',no:'number','章节':'chapter',chapter:'chapter',
      '题干':'stem','题目':'stem',question:'stem',stem:'stem','答案':'answer','正确答案':'answer',answer:'answer',
      '解析':'analysis','答案解析':'analysis',analysis:'analysis',explanation:'analysis','题型':'type',type:'type'
    }));
    function typeName(value){
      const t=value.trim().toLowerCase();
      return new Map([['单选','single'],['单选题','single'],['多选','multiple'],['多选题','multiple'],['判断','judge'],['判断题','judge']]).get(t)||t;
    }
    function* table(text,sep){
      const rows=[];
      let cells=[],value='',start=0,line=1,first=1,quoted=false,closed=false;
      for(let i=0;i<=text.length;i++){
        if(!(i%32768))yield '读取表格 · '+rows.length+' 行';
        if(value.length>16000)throw Error('第 '+first+' 行单字段超过 16000 字，请拆分');
        const c=text[i];
        if(quoted){
          if(c===undefined)throw Error('第 '+first+' 行引号没有闭合');
          if(c==='"'){
            if(text[i+1]==='"'){value+='"';i++;}else{quoted=false;closed=true;}
          }else{value+=c;if(c==='\n'||(c==='\r'&&text[i+1]!=='\n'))line++;}
          continue;
        }
        if(c===sep||c==='\n'||c==='\r'||c===undefined){
          cells.push(value);value='';closed=false;
          if(cells.length>40)throw Error('表格最多支持 40 列');
          if(c===sep)continue;
          if(i>start)rows.push({cells,source:text.slice(start,i),line:first});
          if(rows.length>maxRows+1)throw Error('一次最多校对 4000 题，请拆分文件');
          if(c==='\r'&&text[i+1]==='\n')i++;
          cells=[];start=i+1;first=++line;
        }else if(!closed&&!value&&c==='"')quoted=true;
        else if(closed||c==='"')throw Error('第 '+line+' 行引号格式不完整，请检查原表');
        else value+=c;
      }
      const header=rows.shift();
      if(!header)throw Error('表格为空');
      const keys=header.cells.map(h=>{
        const label=h.trim(), option=label.match(/^(?:选项|option\s*)?([a-z])$/i);
        return option?option[1].toUpperCase():aliases.get(label.toLowerCase());
      });
      if(!keys.includes('stem')||new Set(keys.filter(Boolean)).size!==keys.filter(Boolean).length)
        throw Error('需要唯一的题干列，不能重复列名。示例：题号,题干,A,B,答案,解析,章节');
      return rows.map(r=>{
        const q=blank(r.source,r.line);
        if(r.cells.length!==keys.length)q.flags.push('列数与表头不同');
        r.cells.forEach((v,i)=>{
          const k=keys[i];
          if(!k){if(v)q.flags.push('未识别列 '+(i+1));}
          else if(k.length===1){if(v!=='')q.options.push({key:k,text:v});}
          else q[k]=k==='type'?typeName(v):v;
        });
        return q;
      });
    }
    function* readBlocks(text){
      const lines=[];
      let from=0;
      for(const m of text.matchAll(/\r\n?|\n/g)){
        if(lines.length>=48000)throw Error('原文行数过多，请拆分');
        lines.push(text.slice(from,m.index));from=m.index+m[0].length;
        if(!(lines.length%4096))yield '读取第 '+lines.length+' 行';
      }
      lines.push(text.slice(from));
      if(lines.some(line=>line.length>16000))throw Error('单行超过 16000 字，请拆分');
      if(lines.length>48000)throw Error('原文行数过多，请拆分');
      const rows=[];
      let chapter='',q=null,part=null,prefix=[],heading='';
      function finish(){
        if(!q)return;
        q.source=lines.slice(q.line-1,q.end).join('\n');
        if(heading)q.source=heading+'\n'+q.source;
        if(prefix.length){q.flags.push('题前有未识别文字');q.source=prefix.join('\n')+'\n'+q.source;prefix=[];}
        delete q.end;rows.push(q);q=null;part=null;
        if(rows.length>maxRows)throw Error('一次最多校对 4000 题，请拆分文件');
      }
      for(let i=0;i<lines.length;i++){
        if(!(i%512))yield '整理题目 · '+rows.length+' 题';
        const s=lines[i];if(!s.trim())continue;
        const start=s.match(/^\s*(?:#{1,6}\s+)?(?:第\s*(\d+)\s*题[：:]?|(\d+)[.．、)）](?!\d)|[（(](\d+)[)）])[\t ]?(.*)$/);
        const ch=s.match(/^\s*(?:#{1,6}\s+|章节[：:][ \t]?)(.+)$/);
        if(start){
          finish();q=blank('',i+1);q.chapter=chapter;q.number=start[1]||start[2]||start[3];q.stem=start[4];part='stem';
        }else if(ch){finish();if(s.length>240)throw Error('章节标题超过 240 字，请核对');chapter=ch[1];heading=s;continue;}
        else if(!q){prefix.push(s);continue;}
        else{
          const choice=s.match(/^\s*(?:[-*+]\s+)?([A-Z])[.．、:：)）][ \t]?(.*)$/);
          const field=s.match(/^\s*(?:\*\*)?(答案|正确答案|Answer|解析|Explanation|Analysis|题型|Type)(?:\*\*)?[：:](?:\*\*)?[ \t]?(.*)$/i);
          if(choice){
            if(q.answer||q.analysis)q.flags.push('答案或解析后出现选项');
            q.options.push({key:choice[1],text:choice[2]});part='option';
          }else if(field){
            part=aliases.get(field[1].toLowerCase());
            if(q[part])q.flags.push('重复字段 '+field[1]);
            q[part]=q[part]?q[part]+'\n'+field[2]:part==='type'?typeName(field[2]):field[2];
          }else{
            q.flags.push('第 '+(i+1)+' 行待核对');
            const dest=part==='option'?q.options.at(-1):q;
            dest[part==='option'?'text':part]+='\n'+s;
          }
        }
        q.end=i+1;
        if(q.options.length>26||q.flags.length>100)throw Error('第 '+q.line+' 行起结构过于复杂，请拆分或改用表格');
      }
      finish();
      if(prefix.length||(!rows.length&&text.trim())||(heading&&rows.at(-1)?.chapter!==chapter)){
        const extra=blank(text,1);extra.flags.push('未识别题目边界，请手动整理');rows.push(extra);
      }
      return rows;
    }
    function finishSync(job){
      for(;;){const step=job.next();if(step.done)return step.value;}
    }
    const blocks=text=>finishSync(readBlocks(text));
    const parse=(bytes,name,options)=>finishSync(readDocument(bytes,name,options));
    async function parseAsync(bytes,name,pause,options){
      const job=readDocument(bytes,name,options);
      for(;;){const step=job.next();if(step.done)return step.value;await pause(step.value);}
    }
    function hasGb18030FourByte(bytes){
      for(let i=0;i<bytes.length;i++){
        const b1=bytes[i];
        if(b1<=0x80)continue;
        if(b1>=0x81&&b1<=0xfe){
          const b2=bytes[i+1];
          if(b2>=0x30&&b2<=0x39)return true;
          if((b2>=0x40&&b2<=0x7e)||(b2>=0x80&&b2<=0xfe))i++;
        }
      }
      return false;
    }
    function decodeText(bytes,explicitEncoding){
      if(bytes.byteLength>limit)throw Error('文档上限 4 MiB，请拆分后导入');
      if(explicitEncoding!=null&&explicitEncoding!==''){
        const enc=String(explicitEncoding).trim().toLowerCase();
        if(enc!=='gbk'&&enc!=='gb18030')throw Error('仅支持显式选择 GBK 或 GB18030 编码');
        let original;
        try{original=new TextDecoder(enc,{fatal:true,ignoreBOM:true}).decode(bytes);}
        catch{throw Error('无法按 '+enc.toUpperCase()+' 严格解码，可能编码不匹配或文件损坏');}
        if(enc==='gbk'&&hasGb18030FourByte(bytes))throw Error('检测到四字节 GB18030 扩展字符，请改选 GB18030 后预览');
        if(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(original))throw Error('无法读取二进制文档，请使用纯文本或表格');
        return {encoding:enc,original};
      }
      // 无 BOM 时只接受严格 UTF-8，避免把损坏的字节猜成其他编码。
      const encoding=bytes[0]===0xff&&bytes[1]===0xfe?'utf-16le':
        bytes[0]===0xfe&&bytes[1]===0xff?'utf-16be':'utf-8';
      let original;
      try{original=new TextDecoder(encoding,{fatal:true,ignoreBOM:true}).decode(bytes);}
      catch{
        if(encoding!=='utf-8')throw Error('UTF-16 文档编码错误或不完整，请检查原件');
        const err=Error('无法按 UTF-8 读取。若为 GBK/GB18030，请显式选择编码预览，或用原编码另存为 UTF-8');
        err.code='TEXT_ENCODING_REQUIRED';
        throw err;
      }
      if(/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(original))throw Error('无法读取二进制文档，请使用 UTF-8 文本或表格');
      return {encoding,original};
    }
    function detectTabular(text,name){
      const head=text.split(/[\r\n]/,1)[0];
      const tabular=/\.(csv|tsv)$/i.test(name)||/^(?:[^,\t]*[,\t]){0,16}"?(题干|题目|stem|question)"?[,\t]/i.test(head);
      const sep=/\.tsv$/i.test(name)?'\t':/\.csv$/i.test(name)?',':head.includes('\t')?'\t':',';
      return {tabular,sep};
    }
    function sampleTabular(text,sep,maxRowsCount){
      let quoted=false,closed=false,cellEmpty=true,rowHasContent=false,rows=0;
      for(let i=0;i<text.length;i++){
        const c=text[i];
        if(quoted){
          if(c==='"'){if(text[i+1]==='"')i++;else{quoted=false;closed=true;}}
          continue;
        }
        if(c===sep){rowHasContent=true;cellEmpty=true;closed=false;continue;}
        if(c==='\n'||c==='\r'){
          if(rowHasContent){rows++;if(rows>=maxRowsCount)return text.slice(0,i);}
          if(c==='\r'&&text[i+1]==='\n')i++;
          rowHasContent=false;cellEmpty=true;closed=false;continue;
        }
        if(!closed&&cellEmpty&&c==='"'){quoted=true;cellEmpty=false;rowHasContent=true;continue;}
        cellEmpty=false;rowHasContent=true;
      }
      return text;
    }
    function previewEncoding(bytes,name,encoding){
      const {encoding:enc,original}=decodeText(bytes,encoding);
      const text=original.replace(/^\uFEFF/,'');
      const {tabular,sep}=detectTabular(text,name);
      let sample=text;
      if(tabular){
        sample=sampleTabular(text,sep,6);
      }else if(text.length>65536){
        const lines=text.split(/\r\n?|\n/);
        let out='',count=0;
        for(const line of lines){
          const next=out?out+'\n'+line:line;
          if(count>=200||next.length>65536)break;
          out=next;count++;
        }
        sample=out||text.slice(0,65536);
      }
      const rows=finishSync(tabular?table(sample,sep):readBlocks(sample));
      return {
        encoding:enc,
        excerpt:text.split(/\r\n?|\n/).slice(0,12).join('\n').slice(0,800),
        totalChars:text.length,
        truncated:sample.length<text.length||rows.length>5,
        items:rows.slice(0,5).map(q=>({number:q.number,chapter:q.chapter,stem:q.stem,options:q.options.slice(0,6),answer:q.answer,flags:q.flags}))
      };
    }
    function* readDocument(bytes,name,options){
      const {encoding,original}=decodeText(bytes,options?.encoding);
      const text=original.replace(/^\uFEFF/,'');
      const {tabular,sep}=detectTabular(text,name);
      const rows=yield* (tabular?table(text,sep):readBlocks(text));
      if(!rows.length||rows.length>maxRows)throw Error('需要 1 到 4000 道题目');
      const draft={version:1,stableBankId:id(),name:name.replace(/\.[^.]*$/,'')||'文档题库',file:name,original,rows};
      if(encoding==='utf-8')return draft;
      draft.encoding=encoding;
      draft.location=encoding.toUpperCase()+' 原文';
      return retainDocument(draft,bytes);
    }
    const letters=q=>q.answer.trim().split(/[\s,，、;；]+/).join('').split('');
    function issues(rows){
      const seen=new Map(),nums=new Map();
      for(const q of rows)if(!q.removed){
        const s=q.stem.trim(),n=JSON.stringify([q.chapter,q.number]);
        seen.set(s,(seen.get(s)||0)+1);nums.set(n,(nums.get(n)||0)+1);
      }
      return rows.map(q=>{
        const errors=[],warnings=[...q.flags];
        const a=q.answer.length>16000?[]:letters(q),keys=q.options.map(o=>o.key);
        if(!q.stem.trim())errors.push('缺少题干');
        if(!q.answer.trim())errors.push('缺少答案');
        if(!['','single','multiple','judge'].includes(q.type))errors.push('题型未支持，请核对');
        if(keys.length<2||keys.length>26||q.options.some(o=>!/^[A-Z]$/.test(o.key)||!o.text.trim()))errors.push('需要 2–26 个带大写字母的非空选项');
        if(new Set(keys).size!==keys.length)errors.push('选项字母重复');
        if(new Set(q.options.map(o=>o.text.trim())).size!==keys.length)errors.push('选项内容重复');
        if(q.answer.length<=16000&&q.answer.trim()&&(a.some(k=>!keys.includes(k))||new Set(a).size!==a.length||!/^([A-Z]+)(?:[\s,，、;；]+[A-Z]+)*$/.test(q.answer.trim())))errors.push('请按原文核对答案字母');
        if(q.type==='judge'&&keys.length!==2||q.type&&q.type!=='multiple'&&a.length>1)errors.push('题型与选项或答案不符');
        if(seen.get(q.stem.trim())>1)warnings.push('题干重复');
        if(q.number&&nums.get(JSON.stringify([q.chapter,q.number]))>1)warnings.push('同章题号重复');
        if(!q.number)warnings.push('无原题号');
        if(!q.type)warnings.push('原文未标题型，按答案键数判为'+(a.length>1?'多选':'单选'));
        if(q.type==='multiple'&&a.length===1)warnings.push('多选题仅有一个答案键');
        if(q.chapter!==q.chapter.trim()||q.chapter.length>240)errors.push('请核对章节首尾空白与长度（最多 240 字）');
        if(/[\r\n]/.test(q.chapter+q.number+q.answer))errors.push('章节、题号和答案须为单行');
        if(/!\[|<\s*(?:img|svg|script)|https?:\/\/|\|.*\|/i.test(q.source))warnings.push('图、链接或表格仅保留为文字');
        if(/[<>]/.test(q.number+q.chapter))errors.push('题号和章节不支持标签');
        if([q.stem,q.answer,q.analysis,q.chapter,q.number,...q.options.map(o=>o.text)].some(s=>s.length>16000))errors.push('单字段超过 16000 字，请拆分');
        return {errors,warnings,blocked:!q.removed&&!!(errors.length||warnings.length&&!q.checked)};
      });
    }
    function pack(doc,baseRevision){
      if(!doc.name.trim()||/[<>]/.test(doc.name)||doc.name.length>100)throw Error('请填写 1–100 字的纯文本题库名');
      if(doc.rows.length>maxRows||!doc.rows.some(q=>!q.removed)||issues(doc.rows).some(r=>r.blocked))throw Error('请先处理待核题并至少保留一题');
      if(new Blob([JSON.stringify(doc)]).size>draftLimit)throw Error('校对文档过大，请拆分');
      let imageBytes=0;
      const revision=id(),html=s=>{
        let text=escapeHtml(s).replace(/\r\n?|\n/g,'<br>');
        if(doc.images?.length)text=text.replace(/【原图(\d+)】/g,(token,n)=>{
          const src=imageSource(doc,n);
          if(!src||(imageBytes+=src.length)>MiB)throw Error('原图标记无效或图片引用过多');
          return '<img alt="'+token+'" src="'+src+'">';
        });
        return '<p>'+text+'</p>';
      };
      return {stableBankId:doc.stableBankId,name:doc.name,revision,baseRevision,
        questions:doc.rows.filter(q=>!q.removed).map(q=>({
          id:q.id,chapterId:q.chapterId&&q.chapter===q.initialChapter?q.chapterId:q.chapter?'ch_doc_'+fnv1a(q.chapter):'ch_doc_none',chapterTitle:q.chapter,bianhao:q.number,question:html(q.stem),analysis:q.analysis?html(q.analysis):'',
          options:q.options.map(o=>({key:o.key,text:html(o.text)})),answer:letters(q),
          type:q.type||(letters(q).length>1?'multiple':'single'),
          meta:{source:{document:doc.file,number:q.number,chapter:q.chapter},reviewStatus:q.checked?'verified':'unchecked',
            changedIn:revision,reason:baseRevision?'本机文档校订':''}
        }))};
    }
    function imageSource(doc,n){
      const src=doc.images?.[Number(n)-1]?.src;
      return typeof src==='string'&&src.length<=MiB&&/^data:image\/(?:png|jpeg);base64,[a-z0-9+/=]+$/i.test(src)?src:'';
    }
    return {parse,parseAsync,previewEncoding,MiB,maxRows,draftLimit,pack,issues,blank,limit,letters,blocks,imageSource};
  })();

