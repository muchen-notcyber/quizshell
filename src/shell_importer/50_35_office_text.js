// [分片→shell_importer.js] 本地 Office 题库：受限 OOXML 部件、段落及表格、原图与来源｜只改分片；改完 npm run build:parts
  async function officeDocument(bytes,name,pause){
    const files=await readZip(bytes,true),word=/\.docx$/i.test(name);
    const fail=reason=>{throw Error(reason+'，请改用纯文本或 CSV');};
    const paths=[...files.keys()],limit=DocBank.MiB;
    if(paths.length>256||paths.reduce((n,k)=>n+files.get(k).uncompSize,0)>12*limit||
      paths.some(k=>!(/\.pptx$/i.test(name)&&/^ppt\/printerSettings\/printerSettings\d+\.bin$/.test(k))&&/vba|embeddings\/|externalLinks\/|activeX|\.bin$|word\/(?:header|footer|footnotes|endnotes)|macrosheets|connections|queryTables|\.vml$|\.svg|\.js$|\.html?$/i.test(k)))
      fail('含宏、附件、复杂部件或解压超过 12 MiB');
    const all=(node,key)=>Array.from(node.getElementsByTagNameNS('*',key));
    const children=(el,k)=>Array.from(el?.children||[]).filter(x=>x.localName===k);
    const child=(el,k)=>children(el,k)[0];
    const has=(el,keys)=>keys.split(' ').some(k=>el.getElementsByTagNameNS('*',k).length);
    const attr=(el,k)=>el?.getAttribute(k);
    const val=el=>attr(el,'w:val');
    const encode=s=>new TextEncoder().encode(s);
    let decoded=0;
    async function read(key){
      const entry=files.get(key);
      if(!entry||entry.uncompSize>(/^(word\/document|xl\/worksheets\/[^/]+)\.xml$/.test(key)?5:2)*limit||(decoded+=entry.uncompSize)>12*limit)fail('缺少或超大部件 '+key);
      const raw=entry.method===8?await inflate(entry.raw,entry.uncompSize,entry.crc,entry.uncompSize):entry.raw;
      if(raw.length!==entry.uncompSize||crc32(raw)!==entry.crc)fail('文档校验失败');
      return raw;
    }
    async function xml(key,root){
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await read(key));
      if(/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text))fail('文档包含外部声明');
      // Bound node creation before DOMParser, including tiny repeated empty tags.
      let tags=0;
      for(const token of text.matchAll(/<[^/!?]/g))if(++tags>90000)fail('XML 节点过多');
      await pause('读取 '+key);
      const doc=new DOMParser().parseFromString(text,'application/xml');
      if(doc.documentElement.localName!==root||all(doc,'parsererror').length||doc.getElementsByTagName('*').length>90000)fail('文档结构错误或过大');
      return doc.documentElement;
    }
    const links=new Map();
    const kind=name.split('.').pop().toLowerCase(),odf=kind==='ods'||kind==='odt';
    const slides=kind==='pptx';
    if(odf){
      const mime='application/vnd.oasis.opendocument.'+(kind==='odt'?'text':'spreadsheet');
      if(new TextDecoder().decode(await read('mimetype'))!==mime||
        paths.some(k=>/^(Basic|Scripts|Object|Pictures|Configurations2\/accelerator\/.*\.bin)|\.class$/i.test(k)))fail('ODF 类型或附件不支持');
      const manifest=await xml('META-INF/manifest.xml','manifest');
      if(has(manifest,'encryption-data'))fail('不支持加密文档');
    }else{
      const types=await xml('[Content_Types].xml','Types');
      if(/macroEnabled|vba|activeX|oleObject/i.test(new XMLSerializer().serializeToString(types)))fail('含活动部件');

      for(const path of paths.filter(k=>/\.rels$/i.test(k))){
        const map=new Map();
        links.set(path,map);
        for(const el of all(await xml(path,'Relationships'),'Relationship')){
          const id=attr(el,'Id'),target=attr(el,'Target'),type=attr(el,'Type');
          if(!id||map.has(id)||!target||!type||!['Internal',null].includes(attr(el,'TargetMode'))||
             /[:\\?#%]|^\/\//.test(target)||/hyperlink|oleObject|externalLink|attachedTemplate|vba|script/i.test(type))fail('含外链或异常关系');
          map.set(id,{target,type});
        }
      }
    }
    function resolve(part,id,kind){
      const dir=part.slice(0,part.lastIndexOf('/')+1);
      const rel=links.get(dir+'_rels/'+part.slice(dir.length)+'.rels')?.get(id);
      if(!rel?.type.endsWith('/'+kind))fail('部件来源不明确');
      const parts=[];
      for(const s of (rel.target.startsWith('/')?rel.target.slice(1):dir+rel.target).split('/')){
        if(s==='..'){if(!parts.pop())fail('部件路径越界');}
        else if(s&&s!=='.')parts.push(s);
      }
      return parts.join('/');
    }
    if(!odf){
      const roots=Array.from(links.get('_rels/.rels')?.values()||[]).filter(r=>r.type.endsWith('/officeDocument'));
      if(roots.length!==1||roots[0].target.replace(/^\//,'')!==(word?'word/document.xml':slides?'ppt/presentation.xml':'xl/workbook.xml'))fail('主文档关系异常');
    }
    const images=[],used=new Set(),media=paths.filter(k=>/\/media\//.test(k));
    let pixels=0,imageSize=0;
    function parseJpegSize(b){
      if(b.length<4||b[0]!==0xff||b[1]!==0xd8)fail('JPEG 文件头异常');
      const v=new DataView(b.buffer,b.byteOffset,b.length);
      let pos=2,w=0,h=0,seenSof=false,seenSos=false;
      while(pos<b.length){
        if(b[pos]!==0xff)fail('JPEG 段标记异常');
        while(pos<b.length&&b[pos]===0xff)pos++;
        if(pos>=b.length)fail('JPEG 截断');
        const marker=b[pos++];
        if(marker===0xd9)break;
        if(marker===0xda){seenSos=true;break;}
        if(marker===0x01||(marker>=0xd0&&marker<=0xd7))continue;
        if(pos+2>b.length)fail('JPEG 段长度截断');
        const len=v.getUint16(pos);
        if(len<2||pos+len>b.length)fail('JPEG 段长度异常');
        if(marker===0xe1&&len>=16&&b[pos+2]===0x45&&b[pos+3]===0x78&&b[pos+4]===0x69&&b[pos+5]===0x66&&b[pos+6]===0x00&&b[pos+7]===0x00){
          const tiff=pos+8,le=b[tiff]===0x49&&b[tiff+1]===0x49,be=b[tiff]===0x4d&&b[tiff+1]===0x4d;
          if(le||be){
            const end=pos+len;
            const u16=o=>v.getUint16(o,le),u32=o=>v.getUint32(o,le);
            if(tiff+8<=end){
              const ifd=tiff+u32(tiff+4);
              if(ifd+2<=end){
                const cnt=u16(ifd);
                for(let i=0;i<cnt&&ifd+2+(i+1)*12<=end;i++){
                  const e=ifd+2+i*12;
                  if(u16(e)===0x0112&&u16(e+2)===3&&u32(e+4)===1&&u16(e+8)!==1)fail('图片方向异常');
                }
              }
            }
          }
        }
        if(marker===0xc0||marker===0xc1||marker===0xc2){
          if(seenSof||len<7)fail('JPEG 帧头异常');
          h=v.getUint16(pos+3);w=v.getUint16(pos+5);seenSof=true;
        }else if(marker>=0xc3&&marker<=0xcf&&marker!==0xc4&&marker!==0xc8&&marker!==0xcc){
          fail('不支持此 JPEG 编码');
        }
        pos+=len;
      }
      if(!seenSof||!seenSos)fail('JPEG 结构不完整');
      let hasEoi=false;
      for(let i=b.length-2;i>=pos;i--){if(b[i]===0xff&&b[i+1]===0xd9){hasEoi=true;break;}}
      if(!hasEoi)fail('JPEG 缺少结束标记');
      return {w,h};
    }
    async function picture(part,drawing){
      const blips=all(drawing,'blip');
      if(blips.length!==1||has(drawing,'anchor sp grpSp xfrmEffect')||
        Array.from(blips[0].children).some(x=>x.localName!=='extLst')||all(drawing,'srcRect').some(e=>e.attributes.length)||
        all(drawing,'xfrm').some(e=>['rot','flipH','flipV'].some(k=>e.hasAttribute(k))))fail('图片裁切、旋转或定位不明确');
      const key=resolve(part,attr(blips[0],'r:embed'),'image');
      if(!/^(word|xl)\/media\/[^/]+\.(?:png|jpe?g)$/i.test(key)||images.length>=24)fail('仅支持最多 24 张内嵌 PNG/JPEG 图片');
      used.add(key);
      const isJpeg=/\.jpe?g$/i.test(key),mime=isJpeg?'image/jpeg':'image/png';
      const b=await read(key),v=new DataView(b.buffer,b.byteOffset,b.length);
      let w=0,h=0;
      if(isJpeg){
        const sz=parseJpegSize(b);w=sz.w;h=sz.h;
      }else{
        if(b.length<33||v.getUint32(0)!==0x89504e47||v.getUint32(4)!==0x0d0a1a0a||v.getUint32(8)!==13||v.getUint32(12)!==0x49484452)fail('PNG 文件头异常');
        w=v.getUint32(16);h=v.getUint32(20);
        for(let i=8;i<b.length;){
          if(i+12>b.length||v.getUint32(i+4)===0x6163544c)fail('动态或损坏图片');
          i+=12+v.getUint32(i);
          if(i>b.length)fail('图片截断');
        }
      }
      if(!w||!h||Math.max(w,h)>2048||(pixels+=w*h)>4000000)fail('图片像素过多');
      const bitmap=await createImageBitmap(new Blob([b],{type:mime}));
      const canvas=document.createElement('canvas');
      try{
        if(bitmap.width!==w||bitmap.height!==h)fail('图片方向异常');
        canvas.width=w;canvas.height=h;
        canvas.getContext('2d').drawImage(bitmap,0,0);
        const src=isJpeg?canvas.toDataURL('image/jpeg',0.92):canvas.toDataURL('image/png');
        const prefix='data:'+mime+';base64,';
        if((imageSize+=src.length)>limit||!src.startsWith(prefix))fail('预览图片过大');
        images.push({src,key});
        return '【原图'+images.length+'】';
      }finally{bitmap.close();canvas.width=0;}
    }
    const rows=[],original=[],answers=new Map();
    let expanded=0,review=false;
    function account(s){
      if(s.length>16000||(expanded+=s.length)>2*limit||/【原图\d+】/.test(s))fail('字段过长、展开过大或含保留图片标记');
      return s;
    }
    function append(q){
      if(rows.length>=DocBank.maxRows)fail('超过 4000 题');
      rows.push(q);
    }
    async function table(records,label,isKey=false){
      const header=records[0]?.cells.map(x=>x.trim());
      if(!header||header.join('').length>1024||records.length<2)fail(label+' 缺少表头或数据');
      if(header.some(x=>/【原图\d+】/.test(x)))fail('表头含图片');
      const csv=records.map(r=>Array.from({length:Math.max(header.length,r.cells.length)},(_,i)=>'"'+(r.cells[i]||'').replace(/"/g,'""')+'"').join(','));
      original.push('—— '+label+' ——',...csv);
      if(isKey){
        const n=header.indexOf('题号'),a=header.indexOf('答案'),e=header.indexOf('解析');
        if(n<0||a<0||header.length!==(e<0?2:3))fail('答案表仅支持题号、答案和可选解析');
        for(const [i,r] of records.entries()){
          if(!i)continue;
          const k=r.cells[n],answer=r.cells[a];
          if(!k?.trim()||k!==k.trim()||!answer?.trim()||answers.has(k)||r.cells.length>header.length||answers.size>=DocBank.maxRows)fail('答案表题号重复或字段异常');
          answers.set(k,{answer,analysis:r.cells[e]||'',source:label+' 第 '+r.index+' 行\n'+csv[0]+'\n'+csv[i]});
        }
        return;
      }
      const parsed=(await DocBank.parseAsync(encode(csv.join('\n')),'sheet.csv',pause)).rows;
      if(parsed.length!==records.length-1)fail('表格行数不一致');
      parsed.forEach((q,i)=>{
        q.line=records[i+1].index;q.officePosition=label+' 第 '+q.line+' 行';
        q.source=csv[0]+'\n'+q.source;
        append(q);
      });
    }
    if(odf||slides){
      review=true;
      function blocks(lines,label){
        if(!lines.some(s=>s.trim()))fail(label+' 没有可读正文');
        const text=lines.join('\n');
        original.push('—— '+label+' ——',text);
        for(const q of DocBank.blocks(text)){
          q.officePosition=label+' 第 '+q.line+' 行';
          append(q);
        }
      }
      if(slides){
        const main='ppt/presentation.xml',pres=await xml(main,'presentation'),seen=new Set();
        const ids=children(child(pres,'sldIdLst'),'sldId');
        for(const id of ids){
          const path=resolve(main,attr(id,'r:id'),'slide');
          if(seen.has(path)||!/^ppt\/slides\/slide\d+\.xml$/.test(path))fail('幻灯片关系异常');
          seen.add(path);
          const slide=await xml(path,'sld'),tree=child(child(slide,'cSld'),'spTree');
          if(!tree||['0','false'].includes(attr(slide,'show'))||has(slide,'timing grpSp pic graphicFrame cxnSp oleObj AlternateContent fld oMath blip audio video')||
            children(tree,'sp').length!==1||all(slide,'txBody').length!==1)fail('仅支持每页单个纯文本框的静态幻灯片');
          const body=all(slide,'txBody')[0];
          if(has(body,'buAutoNum buChar buBlip baseline')||all(slide,'cNvPr').some(e=>e.hasAttribute('hidden'))||
            all(body,'rPr').some(e=>e.hasAttribute('baseline')||e.hasAttribute('strike')))fail('含编号、隐藏或特殊文字');
          const lines=[];
          for(const p of children(body,'p')){
            let s='';
            for(const x of p.children){
              if(x.localName==='br')s+='\n';
              else if(x.localName==='r'&&children(x,'t').length===1)s+=child(x,'t').textContent;
              else if(!['pPr','endParaRPr'].includes(x.localName))fail('特殊幻灯片段落');
            }
            lines.push(...account(s).split(/\r\n?|\n/));
          }
          blocks(lines,'幻灯片 '+seen.size);
        }
        if(paths.some(k=>/^ppt\/slides\/slide\d+\.xml$/.test(k)&&!seen.has(k)))fail('未引用的幻灯片');
      }else{
        const root=await xml('content.xml','document-content'),body=child(child(root,'body'),kind==='odt'?'text':'spreadsheet');
        if(!body||has(root,'script event-listener frame object image tracked-changes a annotation')||
          all(root,'*').some(e=>Array.from(e.attributes).some(a=>['href','formula','number-rows-repeated','number-columns-repeated','number-columns-spanned','number-rows-spanned'].includes(a.localName))))fail('含链接、脚本、公式或复合表格');
        function paragraph(p,depth=0){
          if(depth>32)fail('嵌套过深');
          let s='';
          for(const x of p.childNodes){
            if(x.nodeType===3)s+=account(x.data);
            else if(x.localName==='span')s+=paragraph(x,depth+1);
            else if(x.localName==='tab')s+='\t';
            else if(x.localName==='line-break')s+='\n';
            else if(x.localName==='s'&&!x.attributes.length)s+=' ';
            else fail('不支持的段落对象');
          }
          return s;
        }
        const lines=[];
        for(const x of body.children){
          if(x.localName==='sequence-decls'&&Array.from(x.children).every(e=>e.localName==='sequence-decl'))continue;
          if(['forms','sequence-decls','user-field-decls','variable-decls','calculation-settings','named-expressions'].includes(x.localName)&&!x.children.length)continue;
          if(kind==='odt'){
            if(!['p','h'].includes(x.localName))fail('仅支持 ODT 正文段落');
            const value=paragraph(x);
            if(value.length>16000)fail('段落过长');
            lines.push(...value.split(/\r\n?|\n/));
          }else{
            if(x.localName!=='table')fail('仅支持矩形工作表');
            const records=[],label=attr(x,'table:name');
            if(!label||label.length>120||attr(x,'table:display')==='false')fail('工作表异常');
            for(const r of x.children){
              if(r.localName==='table-column')continue;
              if(r.localName!=='table-row'||r.hasAttribute('table:visibility')||records.length>DocBank.maxRows)fail('工作表行异常');
              const cells=[];
              for(const c of r.children){
                if(c.localName!=='table-cell'||cells.length>=40||!['string',null].includes(attr(c,'office:value-type'))||
                  Array.from(c.children).some(y=>y.localName!=='p')||Array.from(c.attributes).some(a=>a.localName.endsWith('value')))fail('仅支持显示为文字的单元格');
                cells.push(children(c,'p').map(y=>paragraph(y)).join('\n'));
              }
              if(records.length&&cells.length!==records[0].cells.length)fail('表格列数不一致');
              records.push({cells,index:records.length+1});
            }
            await table(records,label);
          }
        }
        if(kind==='odt')blocks(lines,'正文');
      }
    }else if(word){
      review=files.has('word/styles.xml');
      const part='word/document.xml',body=child(await xml(part,'document'),'body');
      if(!body||has(body,'object pict fldSimple instrText del ins hyperlink altChunk sym vanish strike dstrike txbxContent AlternateContent moveFrom moveTo'))fail('正文含域、修订或复杂对象');
      const styles=new Map(),nums=new Map(),abstracts=new Map(),counts=new Map();
      if(files.has('word/styles.xml')){
        for(const s of all(await xml('word/styles.xml','styles'),'style'))styles.set(attr(s,'w:styleId'),s);
      }
      if(files.has('word/numbering.xml')){
        const root=await xml('word/numbering.xml','numbering');
        for(const n of children(root,'abstractNum'))abstracts.set(attr(n,'w:abstractNumId'),n);
        for(const n of children(root,'num'))nums.set(attr(n,'w:numId'),n);
      }
      function prefix(p){
        const props=child(p,'pPr');
        let pr=child(props,'numPr'),style=val(child(props,'pStyle'));
        for(let i=0;style&&!pr;i++){
          if(i>12)fail('样式继承过深');
          const s=styles.get(style);
          pr=child(child(s,'pPr'),'numPr');style=val(child(s,'basedOn'));
        }
        const id=val(child(pr,'numId'));
        if(!pr||id==='0')return '';
        const num=nums.get(id),abs=abstracts.get(val(child(num,'abstractNumId')));
        const level=val(child(pr,'ilvl'))||'0';
        const atLevel=e=>attr(e,'w:ilvl')===level;
        const override=children(num,'lvlOverride').find(atLevel);
        const def=child(override,'lvl')||children(abs,'lvl').find(atLevel);
        const fmt=val(child(def,'numFmt')),pattern=val(child(def,'lvlText'))||'';
        const patMatch=new RegExp('^(?:\\(%'+(+level+1)+'\\)|（%'+(+level+1)+'）|%'+(+level+1)+'([.．、)）]))$').exec(pattern);
        if(!def||!/^[0-8]$/.test(level)||!['decimal','upperLetter','lowerLetter'].includes(fmt)||
          !patMatch||has(def,'lvlRestart'))fail('不支持此自动编号');
        const key=id+'/'+level;
        const n=counts.get(key)??Number(val(child(override,'startOverride'))??val(child(def,'start'))??1);
        if(!Number.isSafeInteger(n)||n<1||n>(fmt==='decimal'?999999:26))fail('编号范围异常');
        counts.set(key,n+1);
        for(let i=+level+1;i<=8;i++)counts.delete(id+'/'+i);
        review=true;
        const label=fmt==='decimal'?n:String.fromCharCode((fmt==='lowerLetter'?96:64)+n);
        if(pattern.startsWith('('))return '('+label+') ';
        if(pattern.startsWith('（'))return '（'+label+'） ';
        return label+patMatch[1]+' ';
      }
      function math(el,depth=0){
        if(depth>16)fail('公式嵌套过深');
        const k=el.localName;
        if(k==='t')return el.textContent;
        if(['rPr','ctrlPr','oMathParaPr','radPr'].includes(k))return '';
        if(['oMath','oMathPara','r','e','num','den','sup','sub','deg'].includes(k))
          return Array.from(el.children,x=>math(x,depth+1)).join('');
        if(k==='sSubSup'){
          if(!child(el,'e')||!child(el,'sub')||!child(el,'sup')||has(el,'type'))fail('复杂公式需转写');
          return '('+math(child(el,'e'),depth+1)+')_('+math(child(el,'sub'),depth+1)+')^('+math(child(el,'sup'),depth+1)+')';
        }
        if(k==='rad'){
          if(!child(el,'e')||has(el,'type'))fail('复杂公式需转写');
          const radPr=child(el,'radPr'),degHide=child(radPr,'degHide');
          const hideVal=attr(degHide,'m:val')??attr(degHide,'val')??val(degHide);
          const hidden=Boolean(degHide)&&!['0','false'].includes(String(hideVal||'1').toLowerCase());
          const degText=!hidden&&child(el,'deg')?math(child(el,'deg'),depth+1).trim():'';
          const body=math(child(el,'e'),depth+1);
          return degText?'root('+degText+','+body+')':'√('+body+')';
        }
        const pair={f:['num','/','den'],sSup:['e','^','sup'],sSub:['e','_','sub']}[k];
        if(!Array.isArray(pair)||!child(el,pair[0])||!child(el,pair[2])||has(el,'type'))fail('复杂公式需转写');
        return '('+math(child(el,pair[0]),depth+1)+')'+pair[1]+'('+math(child(el,pair[2]),depth+1)+')';
      }
      async function paragraph(p){
        let s=prefix(p);
        for(const el of p.children){
          if(['pPr','proofErr','bookmarkStart','bookmarkEnd'].includes(el.localName))continue;
          if(['oMath','oMathPara'].includes(el.localName)){
            review=true;
            const formula=math(el);
            if(!formula.trim())fail('空公式');
            s+=account(formula);continue;
          }
          if(el.localName!=='r')fail('段落含复杂排版');
          let run='';
          for(const x of el.children){
            if(['rPr','lastRenderedPageBreak'].includes(x.localName))continue;
            if(x.localName==='t')run+=account(x.textContent);
            else if(x.localName==='tab')run+='\t';
            else if(['br','cr'].includes(x.localName))run+='\n';
            else if(x.localName==='drawing')run+=await picture(part,x);
            else fail('存在未支持的文字或图形');
          }
          const pos=val(child(child(el,'rPr'),'vertAlign'));
          if(pos&&pos!=='baseline'){
            if(!['superscript','subscript'].includes(pos))fail('上下标异常');
            review=true;run=(pos==='superscript'?'^':'_')+'('+run+')';
          }
          s+=run;
        }
        return s;
      }
      let lines=[],positions=[],pno=0,tno=0;
      function flush(){
        const text=lines.join('\n');
        if(text.trim()){
          original.push(text);
          for(const q of DocBank.blocks(text)){
            q.officePosition='第 '+positions[q.line-1]+' 段';
            append(q);
          }
        }
        lines=[];positions=[];
      }
      for(const el of body.children){
        if(el.localName==='sectPr')continue;
        if(el.localName==='p'){
          if(!(pno++%128))await pause('读取 Word · 第 '+pno+' 段');
          for(const s of (await paragraph(el)).split(/\r\n?|\n/)){lines.push(s);positions.push(pno);}
        }else if(el.localName==='tbl'){
          flush();review=true;
          if(has(el,'tbl vMerge hMerge gridSpan gridBefore gridAfter')||Array.from(el.children).some(x=>!['tblPr','tblGrid','tr'].includes(x.localName)))fail('复杂或合并 Word 表格');
          const records=[];
          for(const tr of children(el,'tr')){
            if(records.length>DocBank.maxRows)fail('表格行数过多');
            if(!(records.length%64))await pause('读取 Word 表格 · '+records.length+' 行');
            const cells=[];
            if(Array.from(tr.children).some(x=>!['trPr','tblPrEx','tc'].includes(x.localName)))fail('复杂表格行');
            for(const tc of children(tr,'tc')){
              if(cells.length>=40)fail('表格超过 40 列');
              const parts=[];
              for(const x of tc.children){
                if(x.localName==='tcPr')continue;
                if(x.localName!=='p')fail('复杂表格单元格');
                parts.push(await paragraph(x));
              }
              cells.push(parts.join('\n'));
            }
            records.push({index:records.length+1,cells});
          }
          await table(records,'表 '+(++tno));
        }else fail('未支持的正文结构');
      }
      flush();
    }else{
      const part='xl/workbook.xml',book=await xml(part,'workbook'),sheets=all(book,'sheet');
      const visited=new Set(),names=new Set();
      if(!sheets.length||sheets.length>16)fail('需 1–16 张工作表');
      review=sheets.length>1;
      function stringValue(el){
        if(!el||!el.children.length||has(el,'vertAlign strike rPh phoneticPr'))fail('特殊字符串需转写');
        let s='';
        for(const x of el.children){
          if(x.localName==='t')s+=x.textContent;
          else if(x.localName==='r'&&children(x,'t').length===1){
            review=true;s+=child(x,'t').textContent;
          }else fail('富文本结构异常');
        }
        if(/_x[0-9a-f]{4}_/i.test(s))fail('包含特殊转义');
        return s;
      }
      const shared=files.has('xl/sharedStrings.xml')?children(await xml('xl/sharedStrings.xml','sst'),'si').map(stringValue):[];
      review=review||files.has('xl/styles.xml');
      const formats=files.has('xl/styles.xml')?children(child(await xml('xl/styles.xml','styleSheet'),'cellXfs'),'xf'):[];
      function coord(ref){
        const m=/^([A-Z]{1,2})([1-9]\d{0,6})$/.exec(ref);
        if(!m)fail('单元格定位异常');
        const col=[...m[1]].reduce((n,k)=>n*26+k.charCodeAt(0)-64,0);
        if(col>40||+m[2]>1048576)fail('超过工作表范围或 40 列');
        return [col-1,+m[2]];
      }
      for(const meta of sheets){
        const path=resolve(part,attr(meta,'r:id'),'worksheet'),label=attr(meta,'name');
        if(!/^xl\/worksheets\/[^/]+\.xml$/.test(path)||visited.has(path)||!label||label.length>31||names.has(label.toLowerCase())||
          ![null,'visible'].includes(attr(meta,'state')))fail('隐藏或重复工作表');
        visited.add(path);names.add(label.toLowerCase());
        const sheet=await xml(path,'worksheet');
        if(has(sheet,'oleObjects scenarios dataConsolidate hyperlink oleObject legacyDrawing picture controls AlternateContent')||
          all(sheet,'col').some(c=>['1','true'].includes(attr(c,'hidden')))||['1','true'].includes(attr(child(sheet,'sheetFormatPr'),'zeroHeight')))fail('隐藏列、链接或复杂对象');
        const records=[],byRow=new Map(),formulas=[];
        let prev=0;
        for(const row of all(sheet,'row')){
          const index=Number(attr(row,'r')),cells=[];
          if(!Number.isSafeInteger(index)||index<=prev||['1','true'].includes(attr(row,'hidden')))fail('行号异常或隐藏行');
          if(!(byRow.size%64))await pause('读取表格 · 第 '+index+' 行');
          prev=index;
          for(const c of row.children){
            const [col,r]=coord(attr(c,'r'));
            if(r!==index||col<cells.length||c.localName!=='c')fail('单元格重复或错位');
            const type=attr(c,'t'),v=child(c,'v')?.textContent,f=child(c,'f');
            let s='';
            if(f){
              if(type&&type!=='n'||children(c,'f').length!==1||f.attributes.length||!f.textContent||!/^[\d. +*/^()%-]+$/.test(f.textContent))fail('仅支持常量算式文本');
              s='='+f.textContent;review=true;formulas.push([index,col]);
            }else if(type==='inlineStr')s=stringValue(child(c,'is'));
            else if(type==='s'&&/^\d+$/.test(v)&&shared[+v]!==undefined)s=shared[+v];
            else if(!type||type==='n'){
              if(v&&(!/^-?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?$/.test(v)||+attr(c,'s')!==0&&attr(formats[+attr(c,'s')],'numFmtId')!=='0'))fail('请将带格式数值转为文本');
              s=v??'';
              if(s)review=true;
            }else fail('特殊单元格需转写');
            cells[col]=account(s);
          }
          if(cells.some(Boolean)){
            const record={cells,index};records.push(record);byRow.set(index,record);
            if(records.length>DocBank.maxRows+2)fail('工作表过大');
          }
        }
        const merges=all(sheet,'mergeCell');
        if(merges.length>500)fail('合并区域过多');
        for(const m of merges){
          const refs=attr(m,'ref')?.split(':');
          if(refs?.length!==2)fail('合并范围异常');
          const [a,i]=coord(refs[0]),[b,j]=coord(refs[1]);
          const first=records[0],value=byRow.get(i)?.cells[a];
          if(!value||j-i>500)fail('合并区域异常');
          review=true;
          if(i===j&&i===first.index&&a===0&&b>a&&first.cells.filter(Boolean).length===1&&records[1]?.cells.some(s=>/^(题干|题目|question|stem)$/i.test(s))){
            original.push(label+' 第 '+i+' 行标题 '+value);
            records.shift();byRow.delete(i);
          }else if(i>first.index&&a===b&&j>i&&/^(章节|chapter)$/i.test(first.cells[a])){
            original.push(label+' 章节合并 '+attr(m,'ref'));
            for(let r=i+1;r<=j;r++){
              const cells=byRow.get(r)?.cells;
              if(!cells||cells[a])fail('合并章节缺行或重叠');
              cells[a]=account(value);
            }
          }else fail('仅支持合并标题和纵向章节');
        }
        const contentColumn=(index,col)=>index>records[0]?.index&&byRow.has(index)&&
          /^(题干|题目|question|stem|解析|答案解析|analysis|explanation|(?:选项|option\s*)?[a-z])$/i.test(records[0].cells[col]?.trim());
        if(formulas.some(([i,c])=>!contentColumn(i,c)))fail('公式不能作为题号、标题或答案');
        for(const el of all(sheet,'drawing')){
          const key=resolve(path,attr(el,'r:id'),'drawing');
          if(!/^xl\/drawings\/[^/]+\.xml$/.test(key))fail('图形来源不明');
          const drawing=await xml(key,'wsDr');
          for(const anchor of drawing.children){
            const from=child(anchor,'from'),i=Number(child(from,'row')?.textContent)+1,col=Number(child(from,'col')?.textContent);
            if(!['oneCellAnchor','twoCellAnchor'].includes(anchor.localName)||!child(anchor,'pic')||!contentColumn(i,col))fail('图形锚点无法对应题目');
            const cells=byRow.get(i).cells;
            cells[col]=(cells[col]||'')+await picture(key,anchor);
          }
        }
        if(records.length)await table(records,label,/^(答案|答案表|参考答案|answers?)$/i.test(label));
        else if(all(sheet,'c').length)fail(label+' 无有效数据');
      }
      if(paths.some(k=>/^xl\/worksheets\/[^/]+\.xml$/.test(k)&&!visited.has(k)))fail('存在未引用工作表');
      if(answers.size){
        const matched=new Set();
        for(const q of rows){
          const entry=answers.get(q.number);
          if(!entry)continue;
          if(matched.has(q.number)||q.answer&&q.answer!==entry.answer||q.analysis&&entry.analysis&&q.analysis!==entry.analysis)fail('答案表题号不唯一或内容冲突');
          matched.add(q.number);
          q.answer=entry.answer;q.analysis=q.analysis||entry.analysis;
          q.source+='\n'+entry.source;
        }
        if(matched.size!==answers.size)fail('答案表含未匹配题号');
      }
    }
    if(!rows.length)fail('未找到题目');
    if(media.some(k=>!used.has(k)))fail('存在无法定位的图片');
    const originalText=original.join('\n');
    const refs=rows.flatMap(q=>[q.stem,q.analysis,...q.options.map(o=>o.text)])
      .flatMap(s=>s.match(/【原图\d+】/g)||[]);
    if(refs.length!==images.length||new Set(refs).size!==images.length)fail('图片未能唯一对应题干、选项或解析');
    for(const q of rows){
      if(slides||odf)q.flags.push('请核对正文顺序、样式与公式，图片和版式不转写');
      else if(review||images.length)q.flags.push('请核对编号、表格、图片与公式（算式仅转写，不计算）');
    }
    const draft={version:1,stableBankId:DocBank.blank().id,name:name.replace(/\.[^.]+$/,''),file:name,
      original:originalText,rows,images,location:kind.toUpperCase()};
    let binary='';
    for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    draft.archive=btoa(binary);
    return draft;
  }
