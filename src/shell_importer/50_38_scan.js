// [分片→shell_importer.js] 可选本机 OCR，独立工作线程与逐页原图校对｜只改分片；改完 npm run build:parts
  let localOcrPack;
  async function readOcrPack(file){
    const bad='请选择匹配的 local.qsocr 识别包，校验未通过';
    if(file.size!==8736984)throw Error(bad);
    const bytes=new Uint8Array(await file.arrayBuffer());
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    if(hash!=='44f161668abbd3ede7ebd2ecd2b965bf8d2f80ef47937f30fe75be91751a8a13')throw Error(bad);
    return bytes;
  }
  // Classic, single-IFD TIFF. Accept only byte-aligned uncompressed chunky strips.
  function readScanTiff(v){
    const le=v.getUint8(0)===73,u16=i=>v.getUint16(i,le),u32=i=>v.getUint32(i,le);
    const fail=()=>{throw Error('仅识别单页未压缩 8 位灰度或 RGB TIFF，请逐页转为 PNG');};
    const offset=u32(4),count=u16(offset),tags=new Map();
    if(count>128||u32(offset+2+count*12))fail();
    for(let j=0;j<count;j++){
      const i=offset+2+j*12,tag=u16(i),type=u16(i+2),n=u32(i+4);
      if([330,322,323,324,325,338].includes(tag))fail();
      if(![256,257,258,259,262,266,273,274,277,278,279,284,317,339].includes(tag))continue;
      if(tags.has(tag)||![3,4].includes(type)||!n||n>5000)fail();
      const step=type===3?2:4,start=step*n<=4?i+8:u32(i+8);
      tags.set(tag,Array.from({length:n},(_,k)=>(step===2?u16:u32)(start+k*step)));
    }
    const val=(key,def)=>tags.get(key)?.[0]??def;
    const w=val(256),h=val(257),channels=val(277,1),photo=val(262),rows=val(278,h);
    const offsets=tags.get(273),sizes=tags.get(279),bits=tags.get(258);
    if(!w||!h||!rows||Math.max(w,h)>5000||w*h>4000000||bits?.length!==channels||bits.some(n=>n!==8)||
      !(channels===1&&[0,1].includes(photo)||channels===3&&photo===2)||
      [259,266,274,284,317,339].some(k=>tags.get(k)?.some(n=>n!==1))||
      offsets?.length!==Math.ceil(h/rows)||sizes?.length!==offsets.length)fail();
    const canvas=new OffscreenCanvas(w,h),ctx=canvas.getContext('2d'),img=ctx.createImageData(w,h);
    let pos=0;
    offsets.forEach((start,i)=>{
      if(sizes[i]!==Math.min(rows,h-i*rows)*w*channels||start+sizes[i]>v.byteLength)fail();
      for(let j=start;j<start+sizes[i];j+=channels){
        for(let k=0;k<3;k++)img.data[pos++]=photo===0?255-v.getUint8(j):v.getUint8(j+k%channels);
        img.data[pos++]=255;
      }
    });
    ctx.putImageData(img,0,0);
    return canvas.convertToBlob();
  }
  async function scanImage(bytes,name){
    const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    if(/\.tiff?$/i.test(name))return readScanTiff(v);
    let w,h;
    if(/\.png$/i.test(name)){
      w=v.getUint32(16);h=v.getUint32(20);
      for(let i=8;i+8<=bytes.length;i+=12+v.getUint32(i)){
        if(v.getUint32(i+4)===0x6163544c)throw Error('请拆分动画图片');
        if(v.getUint32(i+4)===0x49444154)break;
      }
    }else if(/\.webp$/i.test(name)){
      switch(v.getUint32(12)){
        case 0x56503820:w=v.getUint16(26,true)&16383;h=v.getUint16(28,true)&16383;break;
        case 0x5650384c:w=(v.getUint32(21,true)&16383)+1;h=((v.getUint32(21,true)>>>14)&16383)+1;break;
        default:throw Error('请将动画或扩展 WebP 转为单张 PNG');
      }
    }else{
      for(let i=2;i+9<bytes.length&&bytes[i]===255;i+=2+v.getUint16(i+2)){
        if([192,193,194].includes(bytes[i+1])){h=v.getUint16(i+5);w=v.getUint16(i+7);break;}
        if(bytes[i+1]===218)break;
      }
    }
    if(!w||!h||w*h>4000000||Math.max(w,h)>5000)throw Error('需要单张有效图片，最多 400 万像素，长边最多 5000');
    const bitmap=await createImageBitmap(new Blob([bytes]));
    try{
      if(bitmap.width*bitmap.height!==w*h)throw Error('图像尺寸不匹配');
      const canvas=new OffscreenCanvas(bitmap.width,bitmap.height),ctx=canvas.getContext('2d');
      ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0);
      return canvas.convertToBlob();
    }finally{bitmap.close();}
  }

  function offerScan(dlg,doc,dirty,finish){
    const button=document.createElement('button'),file=document.createElement('input');
    file.type='file';file.accept='.qsocr';file.hidden=true;
    button.textContent=localOcrPack?'本机识别':'选择本机 OCR 包';
    dlg.querySelector('details').prepend(button,file);
    const status=dlg.querySelector('[role=status]');
    button.onclick=()=>localOcrPack?start():file.click();
    file.onchange=()=>{if(file.files.length)start(file.files[0]);};
    async function start(selected){
      file.value='';
      if(dirty()){status.textContent='已有手动修改，请重新打开原件后再识别';return;}
      let worker,workerUrl,timer,stop;
      dlg.addEventListener('close',()=>stop(),{once:true});
      const cancel=dlg.querySelector('[data-act=close]'),leave=cancel.onclick;
      const abort=new Promise((_,reject)=>{stop=()=>reject(Error('已取消识别'));});
      function timeout(){clearTimeout(timer);timer=setTimeout(()=>stop(),60000);}
      const locks=dlg.querySelectorAll('nav,section,footer,[name=name]');
      locks.forEach(el=>el.inert=true);
      cancel.textContent='停止识别';cancel.onclick=stop;
      const escape=dlg.oncancel;
      dlg.oncancel=e=>{e.preventDefault();stop();};
      const request=(data,progress)=>new Promise((resolve,reject)=>{
        if(cancel.onclick!==stop||!dlg.open)return reject(Error('已取消'));
        timeout();
        worker.onerror=()=>reject(Error('识别线程不可用，请转录'));
        worker.onmessage=({data:d})=>{
          if(data.scan&&!d.lines&&!d.error&&!d.manual)return;
          if(d.error||d.status==='reject')reject(Error(d.error||'无法识别，请转录'));
          else if(d.status==='progress'){if(progress)progress(d.data);}
          else resolve(d.status==='resolve'?d.data:d);
        };
        worker.postMessage(data);
      });
      async function recognize(){
        status.textContent='正在校验本机引擎与中英文模型…';
        if(selected){
          const verified=await readOcrPack(selected);
          if(cancel.onclick!==stop||!dlg.open)return;
          localOcrPack=verified;
          button.textContent='本机识别';
        }
        const pack=localOcrPack,bytes=Uint8Array.from(atob(doc.archive),c=>c.charCodeAt(0));
        let pages,pdfW;
        if(/\.pdf$/i.test(doc.file)){
          pdfW=await createPdfWorker();
          worker=pdfW.worker;
          try{
            pages=await request({scan:true,bytes});
          }finally{
            worker?.terminate();worker=null;pdfW?.cleanup();pdfW=null;
          }
          if(!pages.images?.length)throw Error('未找到可靠扫描页，请手动转录');
        }else pages={lines:[''],starts:[0],images:[{page:1,blob:await scanImage(bytes,doc.file)}]};
        if(!dlg.open||cancel.onclick!==stop)return;
        workerUrl=URL.createObjectURL(new Blob(['const localFetch=self.fetch.bind(self);self.importScripts=()=>{throw Error("Offline only")};self.fetch=(url,...args)=>String(url).startsWith("data:")?localFetch(url,...args):Promise.reject(Error("Offline only"));\n',
          pack.subarray(0,3954181),'\n',pack.subarray(3954181,4065343)],{type:'text/javascript'}));
        worker=new Worker(workerUrl);
        let id=0;
        const job=(action,payload,progress)=>request({workerId:'ocr',jobId:String(++id),action,payload},progress);
        await job('load',{options:{lstmOnly:true}});
        await job('loadLanguage',{langs:[{code:'chi_sim',data:pack.slice(4065343,5784111)},
          {code:'eng',data:pack.slice(5784111)}],options:{cacheMethod:'none'}});
        await job('initialize',{langs:'chi_sim+eng',oem:1,config:{tessedit_pageseg_mode:'6'}});
        const scanPages=[],lines=[],starts=[];
        for(let i=0;i<pages.starts.length;i++){
          starts.push(lines.length);
          const src=pages.images.find(x=>x.page===i+1);
          if(!src){lines.push(...pages.lines.slice(pages.starts[i],pages.starts[i+1]));continue;}
          const label='本机识别第 '+(i+1)+' / '+pages.starts.length+' 页';
          status.textContent=label;
          if(src.blob.size>2500000)throw Error('对照图过大，请裁剪或拆分');
          const image=new Uint8Array(await src.blob.arrayBuffer());
          const data=await job('recognize',{image,options:{},output:{blocks:true,text:true}},
            d=>{if(d.status==='recognizing text')status.textContent=label+' · '+Math.round(d.progress*100)+'%';});
          const regions=[];
          for(const block of data.blocks||[])for(const para of block.paragraphs)for(const line of para.lines){
            const text=line.text.trim();
            if(!text)continue;
            regions.push({bbox:line.bbox,confidence:Math.round(line.confidence),text});
            lines.push(text.replace(/([\u3400-\u9fff]) +(?=[\u3400-\u9fff])/g,'$1').replace(/^(答\s*案|解\s*析)\s*[:：]/,(_,k)=>k.replace(/\s/g,'')+'：').replace(/^([A-Z]|\d+)\s+([.．、)）])/,'$1$2'));
          }
          if(!regions.length)throw Error(label+' 未读出文字，请整份转录');
          const png=await new Promise((resolve,reject)=>{
            const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('无法保留对照图'));reader.readAsDataURL(src.blob);
          });
          scanPages.push({page:i+1,regions,png});
        }
        const result=DocBank.parse(new TextEncoder().encode(lines.join('\n')),doc.file);
        Object.assign(result,{pageStarts:starts,location:'本机 OCR',scanPages,archive:doc.archive});
        result.rows.forEach((q,i)=>{
          const page=starts.filter(n=>n<q.line).length;
          q.pdfPosition='第 '+page+' 页 '+(q.line-starts[page-1])+' 行';
          q.fromPage=i?page:1;
          q.toPage=starts.filter(n=>n<(result.rows[i+1]?.line??Infinity)-1).length;
          q.flags.unshift('请逐页核对漏字、公式、版面顺序、选项和答案');
          if(scanPages.some(s=>s.page>=q.fromPage&&s.page<=q.toPage&&s.regions.some(r=>r.confidence<85)))
            q.flags.push('所在页含低置信度行（⚠）');
        });
        if(new Blob([JSON.stringify(result)]).size>5*DocBank.MiB)throw Error('对照图过大，请拆分文件');
        return result;
      }
      try{
        timeout();
        const result=await Promise.race([recognize(),abort]);
        if(result&&dlg.open){finish();openDocumentReview(result);}
      }catch(e){status.textContent=(e instanceof RangeError?'图片数据不完整':e.message)+' · 可手动转录';}
      finally{
        clearTimeout(timer);worker?.terminate();if(workerUrl)URL.revokeObjectURL(workerUrl);
        locks.forEach(el=>el.inert=false);cancel.textContent='取消';cancel.onclick=leave;dlg.oncancel=escape;
      }
    }
  }
  function showScan(pre,doc,q,full){
    for(const {page,regions,png} of doc.scanPages){
      if(!full&&(page<q.fromPage||page>q.toPage))continue;
      if(!/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(png))continue;
      const img=document.createElement('img');img.src=png;img.alt='第 '+page+' 页扫描图';
      img.style.maxWidth='100%';img.style.display='block';
      img.onclick=()=>img.style.maxWidth=img.style.maxWidth?'':'100%';
      pre.append('\n第 '+page+' 页 · 点击原图缩放\n',img);
      regions.forEach(({text,confidence,bbox:b},j)=>pre.append(
        (confidence<85?'⚠ ':'')+(j+1)+' 行 · '+confidence+'% · ('+b.x0+','+b.y0+')–('+b.x1+','+b.y1+') '+text+'\n'));
    }
  }
