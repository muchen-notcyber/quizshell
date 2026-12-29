// [分片→shell_importer.js] 本地网页、RTF 和 Aiken 纯文本转写｜只改分片；改完 npm run build:parts
  async function richDocument(bytes,name,pause){
    const kind=name.split('.').pop().toLowerCase();
    const reject=()=>{throw Error('含不支持的格式、对象或外链，请在本机另存为 UTF-8 纯文本');};
    if(bytes.length>DocBank.limit)reject();
    let raw;
    try{raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
    catch{throw Error('请在本机另存为 UTF-8 文本或 Unicode RTF');}
    if(/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(raw))reject();
    if(kind==='aiken'){
      let breaks=0;
      for(const c of raw)if((c==='\n'||c==='\r')&&++breaks>96000)reject();
      const rows=[],lines=raw.split(/\r\n?|\n/);
      if(lines.length>48000)reject();
      for(let i=0;i<lines.length;){
        if(!lines[i].trim()){i++;continue;}
        const start=i,q=DocBank.blank('',i+1);
        const m=lines[i++].match(/^(?:(\d+)[.)]\s+)?(.+)$/);
        q.number=m[1]||'';q.stem=m[2];q.type='single';
        while(i<lines.length){
          const opt=lines[i].match(/^([A-Z])[.)]\s+(.+)$/);
          if(!opt)break;
          if(q.options.length>=26)reject();
          q.options.push({key:opt[1],text:opt[2]});i++;
        }
        const answer=lines[i]?.match(/^ANSWER:\s*([A-Z])\s*$/);
        if(answer){q.answer=answer[1];i++;}
        if(q.options.length<2||!answer&&lines[i]?.trim()||rows.length>=DocBank.maxRows)reject();
        q.source=lines.slice(start,i).join('\n');
        q.flags.push('请核对 Aiken 题目、选项和答案');
        rows.push(q);
        if(rows.length%128===0)await pause('读取 Aiken · '+rows.length+' 题');
      }
      if(!rows.length)reject();
      return {version:1,stableBankId:DocBank.blank().id,name:name.slice(0,-6),file:name,original:new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes),rows,location:'Aiken'};
    }
    const text=kind==='rtf'?rtfText(raw):htmlText(raw);
    if(!text.trim())reject();
    const doc=await DocBank.parseAsync(new TextEncoder().encode(text),name,pause);
    doc.location=kind.toUpperCase()+' 转写';
    for(const q of doc.rows)q.flags.unshift('请对照原件核对转写行、题号、公式及答案');
    return retainDocument(doc,bytes);

    // Never create an HTML document or hand source markup to the browser.
    function htmlText(input){
      const stack=[],pieces=[];
      const entities={lt:'<',gt:'>',amp:'&',quot:'"',apos:"'",nbsp:' ',times:'×',divide:'÷',minus:'−',sup2:'²',sup3:'³'};
      let count=0;
      const token=/<[^<>]{1,2048}>|[^<]+/gy;
      for(let i=0;i<input.length;){
        const m=token.exec(input);
        if(!m||++count>180000)reject();
        i=token.lastIndex;
        const s=m[0];
        if(s[0]!=='<'){
          if(stack.includes('head')||stack.includes('title'))continue;
          pieces.push((stack.includes('pre')?s:s.replace(/[\t\r\n ]+/g,' ')).replace(/&(#x[\da-fA-F]+|#\d+|\w+);/g,(_,k)=>{
            if(Object.hasOwn(entities,k))return entities[k];
            if(!k.startsWith('#'))reject();
            const n=Number(k.slice(1).replace(/^x/,'0x'));
            if(!Number.isInteger(n)||n<32||n>0x10ffff||n>=0xd800&&n<=0xdfff)reject();
            return String.fromCodePoint(n);
          }));
          continue;
        }
        if(/^<!doctype\s+html\s*>$/i.test(s)||/^<meta\s+charset=["']?utf-8["']?\s*\/?>$/i.test(s))continue;
        const tag=s.match(/^<(\/?)(html|head|title|body|main|article|section|p|div|br|pre|span|b|strong|em|i|u|sub|sup|h[1-6])\b([^>]*)>$/i);
        if(!tag)reject();
        const k=tag[2].toLowerCase(),closing=!!tag[1];
        let attrs=tag[3].trim();
        if(k==='br'&&!closing&&(!attrs||attrs==='/')){pieces.push('\n');continue;}
        if(closing){
          if(attrs||stack.pop()!==k)reject();
        }else{
          while(attrs){
            const a=attrs.match(/^(?:lang|class|id)\s*=\s*(?:"[^"]*"|'[^']*')\s*/i);
            if(!a)reject();
            attrs=attrs.slice(a[0].length);
          }
          if(stack.push(k)>64)reject();
        }
        if(/^(body|main|article|section|p|div|pre|h\d)$/.test(k))pieces.push('\n');
        if(k==='sup'||k==='sub')pieces.push(closing?')':k==='sup'?'^(':'_(');
      }
      if(stack.length)reject();
      const joined=pieces.join('');
      let lines=0;
      for(const c of joined)if(c==='\n'&&++lines>96000)reject();
      return joined.split('\n').map(s=>s.trim()).filter(Boolean).join('\n');
    }

    function rtfText(input){
      if(!/^\{\\rtf1(?!\d)/.test(input)||/[^\x00-\x7f]/.test(input))reject();
      const parts=[],stack=[];
      let skip=false,uc=1,fallback=0,encoding='windows-1252',count=0;
      const token=/[{}]|\\(?:[a-zA-Z]+(?:-?\d+)? ?|(?:'[\da-fA-F]{2})(?:\\'[\da-fA-F]{2})*|[\\{}~])|[^{}\\\r\n]+|[\r\n]+/gy;
      for(let i=0;i<input.length;){
        const m=token.exec(input);
        if(!m||++count>240000)reject();
        i=token.lastIndex;
        const s=m[0];
        if(/^[\r\n]/.test(s))continue;
        if(s==='{'){
          if(fallback||stack.push({uc,skip})>64)reject();
        }else if(s==='}'){
          if(!stack.length||fallback)reject();
          ({uc,skip}=stack.pop());
          if(!stack.length&&input.slice(i).trim())reject();
        }else if(!stack.length)reject();
        else if(s[0]!=='\\'){
          if(!skip)parts.push(s.slice(fallback));
          fallback=Math.max(0,fallback-s.length);
        }else if(s[1]==="'"){
          const data=Uint8Array.from(s.match(/[\da-fA-F]{2}/g),v=>parseInt(v,16));
          if(!skip)parts.push(new TextDecoder(encoding,{fatal:true}).decode(data.slice(fallback)));
          fallback=Math.max(0,fallback-data.length);
        }else if(s.length===2&&'\\{}~'.includes(s[1])){
          if(fallback)fallback--;else if(!skip)parts.push(s[1]==='~'?' ':s[1]);
        }else{
          const [,key,arg]=s.match(/^\\([a-zA-Z]+)(-?\d+)?/),n=Number(arg);
          if(fallback)reject();
          if(['fonttbl','colortbl','stylesheet','info'].includes(key))skip=true;
          else if(skip)continue;
          else if(key==='ansicpg'&&[936,1252].includes(n))encoding=n===936?'gbk':'windows-1252';
          else if(key==='uc'&&(n===0||n===1))uc=n;
          else if(key==='u'&&n>=-32768&&n<=65535&&(n<0||n>=32)){parts.push(String.fromCharCode(n));fallback=uc;}
          else if(key==='par'||key==='line')parts.push('\n');
          else if(key==='tab')parts.push('\t');
          else if(!/^(rtf|ansi|deff|deflang|viewkind|pard|plain|f|fs|b|i|ul|ulnone|cf|lang|sa|sb|ql|qc|qr|fi|li|ri|sl|slmult)$/.test(key))reject();
        }
      }
      const output=parts.join('');
      if(stack.length||/[\ud800-\udfff]/u.test(output))reject();
      return output;
    }
  }
