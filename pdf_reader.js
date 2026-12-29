// Text extraction and opt-in single-image scan extraction. Both halves of PDF.js share this disposable worker.
import {getDocument,OPS} from './pdf_core.js';
import './pdf_worker.js';
import maps from './pdf_maps.js';

self.fetch=()=>Promise.reject(Error('Offline only'));
class LocalData {
  async fetch({kind,filename}){
    if(kind!=='cMapUrl'||!Object.hasOwn(maps,filename))throw Error('Unavailable resource');
    return Uint8Array.from(atob(maps[filename]),c=>c.charCodeAt(0));
  }
}
self.onmessage=async({data})=>{
  let detail='无法完整读取 PDF，请检查文件、密码或文字映射';
  try{
    const scan=data.scan===true, images=[];
    const task=getDocument({data:scan?data.bytes:data,stopAtErrors:true,enableXfa:false,isEvalSupported:false,useWasm:false,
      disableFontFace:true,useSystemFonts:false,useWorkerFetch:false,BinaryDataFactory:LocalData,
      isOffscreenCanvasSupported:false,isImageDecoderSupported:false,maxImageSize:4000000});
    task.onPassword=()=>postMessage({error:'请先在本机解密 PDF'});
    const pdf=await task.promise;
    function fail(msg){detail=msg;throw Error(msg);}
    if(pdf.numPages>500)fail('PDF 最多 500 页，请拆分');
    const lines=[],starts=[];
    if(scan&&pdf.numPages>24)fail('扫描模式最多 24 页，请拆分');
    let count=0,size=0,pixels=0;
    for(let p=1;p<=pdf.numPages;p++){
      if(!scan&&p%5===1)postMessage({page:p,total:pdf.numPages});
      const page=await pdf.getPage(p);
      if(page.rotate)fail('第 '+p+' 页有旋转，请先转为单栏正向文字');
      starts.push(lines.length);
      const stream=page.streamTextContent({disableNormalization:true}).getReader();
      const runs=[];
      for(;;){
        const {done,value}=await stream.read();
        if(done)break;
        for(const item of value.items){
          if(++count>50000||(size+=item.str.length)>500000)fail('PDF 文字过多，请拆分');
          if(!item.str.trim())continue;
          const [a,b,c,d,x,y]=item.transform;
          if(item.dir!=='ltr'||a<=0||d<=0||Math.abs(b)+Math.abs(c)>0.01||
            /[\ufffd\ue000-\uf8ff\u202a-\u202e\u2066-\u2069\r\n]/.test(item.str))
            fail('第 '+p+' 页文字方向或字形映射不可靠，请转录');
          runs.push({x,y,h:item.height,w:item.width,s:item.str});
        }
      }
      if(scan){
        const ops=await page.getOperatorList();
        const pics=[];
        for(let j=0;j<ops.fnArray.length;j++){
          const op=ops.fnArray[j],args=ops.argsArray[j];
          if(op===OPS.paintImageXObject||op===OPS.paintInlineImageXObject)pics.push([op,args]);
          else if(![OPS.beginText,OPS.endText,OPS.setFont,OPS.setLeading,OPS.setTextMatrix,OPS.dependency,
            OPS.save,OPS.restore,OPS.transform,OPS.showText,OPS.moveText,OPS.nextLine,OPS.setTextRenderingMode].includes(op)&&!runs.length)
            fail('第 '+p+' 页含复杂图层，请整份手动转录');
          if(op===OPS.transform&&!runs.length&&(args[0]<=0||args[3]<=0||args[1]||args[2]))fail('第 '+p+' 页图像方向复杂，请转录');
        }
        if(!runs.length){
          const error='第 '+p+' 页空白或非单张扫描图，请整份转录';
          if(pics.length!==1)fail(error);
          const [[op,[ref]]]=pics;
          const img=op===OPS.paintInlineImageXObject?ref:await new Promise(resolve=>
            (ref.startsWith('g_')?page.commonObjs:page.objs).get(ref,resolve));
          if(!img?.data||img.kind!==2||img.width*img.height>4000000||img.data.length!==img.width*img.height*3)fail(error);
          if((pixels+=img.width*img.height)>40000000)fail('扫描总像素超过 4000 万，请拆分');
          const canvas=new OffscreenCanvas(img.width,img.height),ctx=canvas.getContext('2d');
          const frame=ctx.createImageData(img.width,img.height);
          for(let i=0,k=0;i<img.data.length;){
            for(let c=0;c<3;c++)frame.data[k++]=img.data[i++];
            frame.data[k++]=255;
          }
          ctx.putImageData(frame,0,0);
          const blob=await canvas.convertToBlob();
          if((size+=blob.size)>2000000)fail('扫描图过大，请拆分');
          images.push({page:p,blob});
          lines.push('');
          page.cleanup();continue;
        }
        if(pics.length)fail('第 '+p+' 页图文叠加，请整份转录');
      }
      if(!runs.length){postMessage({manual:'第 '+p+' 页无可提取文字，可能是扫描件或空页。整份 PDF 未自动导入。'});return;}
      runs.sort((a,b)=>b.y-a.y||a.x-b.x);
      for(let i=0;i<runs.length;){
        const first=runs[i++],row=[first];
        while(i<runs.length&&first.y-runs[i].y<=Math.min(2,first.h*.2))row.push(runs[i++]);
        row.sort((a,b)=>a.x-b.x);
        let line='',right;
        for(const r of row){
          const gap=r.x-right;
          if(gap>r.h*2||gap<-r.h*.35)fail('第 '+p+' 页疑似双栏、表格或文字重叠，请先转为单栏');
          if(gap>r.h*.15&&!/\s$/.test(line)&&!/^\s/.test(r.s))line+=' ';
          line+=r.s;right=r.x+r.w;
        }
        if(lines.length>=48000)fail('PDF 行数过多，请拆分');
        lines.push(line);
      }
      page.cleanup();
    }
    postMessage({lines,starts,images});
  }catch(e){postMessage({error:detail});}
};
