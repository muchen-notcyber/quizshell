// [分片→app.js] 存储占用报告、离线题库分片下载、分段传输界面｜只改分片；改完 npm run build:app
QuizFeatures.define(class Offline {
  spaceLabel(n) {
    if (!Number.isFinite(n)) return '未取得容量';
    return n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(2)+' MB';
  }

  async offlineReport() {
    const report={banks:[],points:0,fragments:0,packages:0,imageBytes:0,voiceBytes:null,cache:null,dict:false,warnings:[]};
    const importer=window.ShellImporter;
    for (const b of this.banks) {
      try {
        const {bank,missing,bytes,images,imageBytes,point}=await importer.inspectLocalBank(b.id);
        const inline=new Set();
        let analysis=0,refs=0;
        for (const q of bank.questions) {
          if (String(q.analysis||'').trim()) analysis++;
          for (const sig of importer.imageSignatures({...q,options:q.options||[]},bank.imageHashes||{})) {
            refs++;
            if (sig==='?') missing.push(q.id);
          }
          for (const html of [q.question,q.analysis,...(q.options||[]).map(o=>o.text)]) {
            for (const [,src] of String(html||'').matchAll(/<img\b[^>]*?\bsrc=["'](data:image\/[^"']+)/gi)) inline.add(src);
          }
        }
        for (const src of inline) {
          const img=new Image();img.src=src;
          try {await img.decode();} catch (_) {missing.push('内嵌图片损坏');}
        }
        report.packages+=bytes;
        report.imageBytes+=imageBytes||0;
        report.points+=point?.bytes||0;
        report.banks.push({name:bank.name,bytes,missing,images,refs,analysis,total:bank.questions.length,point});
      } catch(e) {report.banks.push({name:b.name,error:e.message});}
    }
    try {
      for (const p of await importer.migrationPoints()) report.points+=p.bytes||0;
    } catch (_) {report.points=null;report.warnings.push('迁移副本容量未能核验');}
    try {
      for (const key of await this.recoveryStore('getAllKeys')) {
        const row=await this.recoveryStore('get',key);
        if (key.startsWith('part-')) report.fragments+=row?.byteLength||0;
        else if (report.points!==null) report.points+=row?.bytes||0;
      }
    } catch (_) {report.points=report.fragments=null;report.warnings.push('恢复副本与续传分段容量未能核验');}
    try {report.cache=await window.AICache?.storageBytes?.()??null;}
    catch (_) {report.warnings.push('讲解缓存容量未能核验');}
    try {report.dict=!!(await MarineDictLoader.ensure() && this.lookupMarineDict('diesel'));}
    catch (_) {report.warnings.push('共享词典未能核验，请联网下载后重试');}
    try {
      const status=JSON.parse(window.__SecurityEngine?.sherpaStatus?.()||'{}');
      report.voice=status.ready?'原生引擎就绪':window.speechSynthesis?.getVoices().some(v=>v.localService && /^en/i.test(v.lang))?'检测到本机英语音色':'未确认本机英语音色';
      const voices=status.voices?.filter(v=>v.installed && v.sizeMB>0);
      report.voiceBytes=status.modelBytes??(voices?.length?voices.reduce((n,v)=>n+v.sizeMB*1048576,0):null);
    } catch (_) {report.voice='未能读取语音状态';}
    return report;
  }

  async openStorageReport() {
    const {add,button,body}=this.recoveryPanel('离线与空间');
    const status=add('p','正在读取本机题库、校验配图…');
    const r=await this.offlineReport();
    if (!status.isConnected) return;
    this.renderStorageVisual(body,r);
    for(const warning of r.warnings||[])add('p',warning).setAttribute('role','status');
    const size=this.spaceLabel;
    status.textContent='题库约 '+size(r.packages)+' · 恢复副本 '+size(r.points)+' · 续传分段 '+size(r.fragments);
    add('p','讲解缓存 '+size(r.cache)+' · 语音包约 '+size(r.voiceBytes)+' · '+r.voice+'（请另行试播）');
    add('p','共享词典 '+(r.dict?'已查到 diesel':'不可用')+'。网页首次缓存需联网，请在飞行模式重开复核。');
    for (const b of r.banks) {
      add('h4',b.name+' · '+size(b.bytes));
      add('p',b.error||('解析 '+b.analysis+'/'+b.total+' · 图片引用 '+b.refs+' · '+
        (b.missing.length?'缺失或待联网 '+b.missing.length+' 项 · '+b.missing.slice(0,3).join('、'):'未发现缺图')));
      if (b.point) add('small','换版恢复点 '+size(b.point.bytes)+' · '+(b.point.time?new Date(b.point.time).toLocaleString():'旧版')+' · 请在题库校订页切回');
    }
    add('p','生成新 AI 讲解、云同步与在线下载需联网。容量按内容估算，未计存储引擎开销。');
    button('仅清除可再生成的讲解缓存',async()=>{
      if (!await this.showConfirm({ title:'清除讲解缓存', message:'将保留答题、笔记和个人讲解。再次生成可能消耗额度，继续吗？', confirmText:'清除缓存' })) return;
      if (!await window.AICache?.clear()) throw Error('缓存清理失败');
      await this.openStorageReport();
    });
    if (r.fragments) button('清理未完成的题库分段',async()=>{
      if (await this.showConfirm({ title:'清理未完成分段', message:'清除后需从头下载，保留已导入题库和学习记录。', confirmText:'清理分段' })) {
        for (const key of await this.recoveryStore('getAllKeys')) if (key.startsWith('part-')) await this.recoveryStore('delete',key);
        await this.openStorageReport();
      }
    });
  }

  async downloadBankParts(address,notify) {
    const url=new URL(address);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password ||
        !/^(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(url.hostname)) throw Error('仅支持本机或私有局域网地址');
    const name=decodeURIComponent(url.pathname.split('/').pop());
    if (!/\.bank$/i.test(name)) throw Error('请输入完整 .bank 地址');
    const base=url.origin+'/api/bank-parts/'+encodeURIComponent(name);
    const fetchWithTimeout = async (path, reader) => {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 30000) : null;
      try {
        const res = await fetch(base + path, { credentials: 'omit', redirect: 'error', cache: 'no-store', signal: ctrl ? ctrl.signal : undefined });
        if (!res.ok) throw Error(res.status === 409 ? '源包已改变，请重连' : '连接失败 HTTP ' + res.status);
        return await reader(res);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    const {format,step,size,sha256}=await fetchWithTimeout('', r => r.json());
    if (format!==1 || step!==524288 || !Number.isSafeInteger(size) || size<1 || size>150*1024*1024 ||
        !/^[a-f0-9]{64}$/.test(sha256)) throw Error('不支持的分段清单或超过试验上限 150 MB');
    const root='part-'+this._webdavFastHash(base)+'-',prefix=root+sha256+'-';
    const clear=async stale=>{
      for (const k of await this.recoveryStore('getAllKeys')) {
        if (k.startsWith(root) && (stale?!k.startsWith(prefix):k.startsWith(prefix))) await this.recoveryStore('delete',k);
      }
    };
    await clear(true);
    const bytes=new Uint8Array(size);
    let reused=0;
    for (let offset=0,i=0;offset<size;offset+=step,i++) {
      const key=prefix+i,len=Math.min(step,size-offset);
      let chunk=await this.recoveryStore('get',key);
      if (chunk?.byteLength===len) reused+=len;
      else {
        notify('传输中 · 剩余 '+this.spaceLabel(size-offset)+' · 复用 '+this.spaceLabel(reused));
        chunk=await fetchWithTimeout('?part='+i+'&sha256='+sha256, r => r.arrayBuffer());
        if (chunk.byteLength!==len) throw Error('分段不完整，请重连');
        await this.recoveryStore('put',key,chunk);
      }
      bytes.set(new Uint8Array(chunk),offset);
    }
    let digestBytes;
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
      digestBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    } else if (typeof window !== 'undefined' && window.QuizCrypto && typeof window.QuizCrypto.sha256Raw === 'function') {
      digestBytes = window.QuizCrypto.sha256Raw(bytes);
    } else {
      throw Error('当前环境不支持 SHA-256 完整性校验');
    }
    const hash=Array.from(digestBytes,b=>b.toString(16).padStart(2,'0')).join('');
    if (hash!==sha256) {await clear(false);throw Error('校验不一致，已丢弃该包分段');}
    notify('校验通过 · 共 '+this.spaceLabel(size)+' · 复用 '+this.spaceLabel(reused));
    return {bytes,name,reused,complete:()=>clear(false)};
  }

  openSegmentTransfer() {
    const {add,button}=this.recoveryPanel('局域网题库续传 · 试验');
    add('p','仅使用可信电脑启动台的 .bank 链接，最多 150 MB。浏览器可能限制跨站局域网请求。校验仅用于检查传输完整性。');
    const address=add('input');address.placeholder='http://192.168.1.2:8777/样例.bank';
    const status=add('p','尚未连接');
    button('连接或从断点继续',async()=>{
      status.textContent='正在重连并检查源包…';
      try {
        const file=await this.downloadBankParts(address.value,msg=>status.textContent=msg);
        if (status.isConnected && await this.showConfirm({ title:'导入已校验题库', message:'校验完成，确认导入 '+file.name+'？', icon:'i-upload', confirmText:'确认导入', confirmClass:'' })) {
          if (!status.isConnected) return;
          this._tool('study-modal').classList.remove('open');
          if (await window.ShellImporter.importAndApply(file.bytes,file.name)) await file.complete();
        }
      } catch(e) {status.textContent+=' · 已暂停 · '+e.message;}
    });
  }
}, {
  inputs: '_tool banks',
  services: '_webdavFastHash lookupMarineDict recoveryPanel recoveryStore renderStorageVisual showConfirm'
});
