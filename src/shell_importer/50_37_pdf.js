// [分片→shell_importer.js] PDF 提取文字或进入转录与可选 OCR，保留原件，逐题复核｜只改分片；改完 npm run build:parts
  function loadLocalText(url){
    return new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();
      xhr.open('GET',url);
      xhr.onload=()=>{
        if(xhr.status===0||xhr.status===200)resolve(xhr.responseText);
        else reject(Error('无法读取本地 PDF 组件 '+url));
      };
      xhr.onerror=()=>reject(Error('无法读取本地 PDF 组件 '+url));
      xhr.send();
    });
  }
  async function createPdfWorker(){
    if(location.protocol!=='file:')return {worker:new Worker('./pdf_reader.js',{type:'module'}),cleanup(){}};
    const urls=[];
    const cleanup=()=>{while(urls.length){try{URL.revokeObjectURL(urls.pop());}catch{}}};
    try{
      const [core,workerSrc,maps,reader]=await Promise.all([
        loadLocalText('./pdf_core.js'),
        loadLocalText('./pdf_worker.js'),
        loadLocalText('./pdf_maps.js'),
        loadLocalText('./pdf_reader.js')
      ]);
      const mk=src=>{const u=URL.createObjectURL(new Blob([src],{type:'text/javascript'}));urls.push(u);return u;};
      const coreUrl=mk(core),workerUrl=mk(workerSrc),mapsUrl=mk(maps);
      const patched=reader
        .replace(/(['"])\.\/pdf_core\.js\1/g,JSON.stringify(coreUrl))
        .replace(/(['"])\.\/pdf_worker\.js\1/g,JSON.stringify(workerUrl))
        .replace(/(['"])\.\/pdf_maps\.js\1/g,JSON.stringify(mapsUrl));
      const readerUrl=mk(patched);
      return {worker:new Worker(readerUrl,{type:'module'}),cleanup};
    }catch(e){
      cleanup();
      throw e;
    }
  }
  async function pdfDocument(bytes,name){
    if(new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-')throw Error('文件不是 PDF');
    const dialog=document.createElement('dialog');
    dialog.className='revision-preview';
    dialog.innerHTML='<header><h3>正在本机读取 PDF…</h3><button>取消</button></header>';
    document.body.append(dialog);
    let worker,pdfW,timer,result;
    try{
      dialog.showModal();
      pdfW=await createPdfWorker();
      worker=pdfW.worker;
      result=await new Promise((resolve,reject)=>{
        dialog.oncancel=dialog.querySelector('button').onclick=()=>reject(Error('已取消 PDF 导入'));
        timer=setTimeout(()=>reject(Error('PDF 解析超时，请拆分或转录')),60000);
        worker.onerror=()=>reject(Error('本地 PDF 引擎不可用，请更新离线资源或转为 TXT'));
        worker.onmessage=({data})=>{if(data.page)dialog.querySelector('h3').textContent='读取 PDF · '+data.page+' / '+data.total+' 页';else if(data.error)reject(Error(data.error));else if(data.lines||data.manual)resolve(data);};
        worker.postMessage(bytes);
      });
    }finally{clearTimeout(timer);worker?.terminate();pdfW?.cleanup();dialog.remove();}
    if(result.manual)return transcriptionDraft(bytes,name,result.manual);
    const {lines,starts}=result;
    const doc=DocBank.parse(new TextEncoder().encode(lines.join('\n')),name);
    doc.pageStarts=starts;
    doc.location='PDF 提取文字';
    const at=i=>{
      let page=0;
      while(starts[page+1]<=i)page++;
      return '第 '+(page+1)+' 页 '+(i-starts[page]+1)+' 行';
    };
    for(const q of doc.rows){
      const i=q.line-1;
      q.pdfPosition=at(i);
      q.flags.unshift('请对照 PDF 核实字形、顺序和答案，图表、公式或扫描内容可能缺失');
    }
    return retainDocument(doc,bytes);
  }

  // The manual draft never decodes images or embeds an active PDF viewer.
  function transcriptionDraft(bytes,name,reason){
    if(!reason){
      const sig=String.fromCharCode(...bytes.subarray(0,12));
      const valid=/\.tiff?$/i.test(name)?(sig.startsWith('II\x2a\x00')||sig.startsWith('MM\x00\x2a')):
        /\.png$/i.test(name)?sig.startsWith('\x89PNG\r\n\x1a\n'):
        /\.webp$/i.test(name)?sig.startsWith('RIFF')&&sig.slice(8)==='WEBP':sig.startsWith('\xff\xd8\xff');
      if(!valid)throw Error('图片文件头不匹配，未执行 OCR');
      reason='图片仅保留原件。';
    }
    const original=reason+'可选本机 OCR，需选择 local.qsocr（8.33 MiB）。请在本机对照原件逐题手填，核对图表、选项和答案。';
    const q=DocBank.blank(original);
    q.options=[{key:'A',text:''},{key:'B',text:''}];
    q.flags.push('已对照原件手动转录');
    return retainDocument({version:1,stableBankId:DocBank.blank().id,name:name.replace(/\.[^.]+$/,''),
      file:name,original,rows:[q],location:'手动转录',transcription:true},bytes);
  }
  function retainDocument(doc,bytes){
    let binary='';
    for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    doc.archive=btoa(binary);
    return doc;
  }
