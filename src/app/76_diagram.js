// [分片→app.js] 图解：坐标换算、校验与图解弹层｜只改分片；改完 npm run build:app
QuizFeatures.define(class Diagram {
  // Coordinates are relative to actual pixels. The transformed layer has the image's exact bounds.
  diagramPoint(rect,angle,x,y) {
    const u=(x-rect.left)/rect.width,v=(y-rect.top)/rect.height;
    return [[u,v],[v,1-u],[1-u,1-v],[1-v,u]][(angle/90)%4];
  }

  validDiagram(d,hash,img) {
    const box=b=>Array.isArray(b) && b.length===4 && b.every(n=>Number.isFinite(n) && n>=0 && n<=1) &&
      b[2]>0 && b[3]>0 && b[0]+b[2]<=1 && b[1]+b[3]<=1;
    if (!d || !d.version || !d.image || !d.alt || !/^[a-f0-9]{64}$/.test(hash) || d.sha256!==hash ||
        d.width!==img.naturalWidth || d.height!==img.naturalHeight || ![0,90,180,270].includes(d.angle) ||
        !Array.isArray(d.regions) || !d.regions.length || d.regions.length>100 ||
        !d.regions.every(r=>r && typeof r.name==='string' && r.name && box(r.box) && box(r.mask) &&
          (!r.aliases || Array.isArray(r.aliases) && r.aliases.every(a=>typeof a==='string')))) return false;
    const ids=new Set(d.regions.map(r=>r.name));
    return ids.size===d.regions.length && ids.has(d.target) && (!d.paths || Array.isArray(d.paths) &&
      d.paths.every(p=>Array.isArray(p) && p.length && p.every(k=>ids.has(k))));
  }

  async openDiagram(q) {
    if (this.examSession || !q?.diagram) return;
    this.stopSpeaking();
    const d=q.diagram, bank=this.getCurrentBank();
    const img=this.dom.questionTitle.querySelectorAll('img')[d.index||0];
    const body=this.studyPanel('识图 · '+String(d.image||'题图'));
    const add=(tag,text,fn)=>this.studyElement(body,tag,text,fn);
    add('p',String(d.alt||'未提供文字说明'));
    const retry=()=>{
      add('p','缺图、图版变化或标注不完整，暂停判定。可在原题查看原图。');
      add('button','来源与报错',()=>this.openRevisionHub(q));
    };
    if (!img) return retry();
    const picture=new Image();
    try {
      picture.src=img.dataset.qzimg?await window.ShellImageStore.getObjectUrl(img.dataset.qzimg):img.src;
      await picture.decode();
    } catch {return retry();}
    if (this.examSession || q!==this.getCurrentQuestion() || !body.firstChild) return;
    const hash=img.dataset.qzimg?bank.imageHashes?.[img.dataset.qzimg]:window.ShellImporter.inlineDigest(picture.src);
    if (!this.lessonEnabled('diagram')) return add('p','已关闭识图判定，可返回浏览原图。');
    if (!this.validDiagram(d,hash,picture)) return retry();
    this.markStudyHint();
    const prompt=add('strong','点出「'+d.target+'」所在区域');
    const stage=add('div');stage.className='diagram-stage';
    const plane=this.studyElement(stage,'div');plane.className='diagram-layer';
    picture.draggable=false;picture.alt=d.alt;plane.append(picture);
    for (const r of d.regions) {
      const mask=this.studyElement(plane,'span');
      const [x,y,w,h]=r.mask.map(n=>100*n+'%');
      Object.assign(mask.style,{left:x,top:y,width:w,height:h});
    }
    let angle=d.angle,scale=1,tx=0,ty=0,down=null,sequence=null;
    const draw=()=>{
      plane.style.transform='translate('+tx+'px,'+ty+'px) rotate('+angle+'deg) scale('+scale+')';
    };
    draw();
    add('button','旋转',()=>{angle=(angle+90)%360;draw();});
    add('button','放大',()=>{scale=Math.min(4,scale+.5);draw();});
    add('button','复位',()=>{angle=d.angle;scale=1;tx=ty=0;draw();});
    const choices=add('div'),feedback=add('p');
    feedback.setAttribute('aria-live','polite');
    const pick=r=>{
      choices.replaceChildren();
      if (!sequence) {
        feedback.textContent=r.name===d.target?'命中 · '+r.name:'点到 '+r.name+'，再试一次';
        return;
      }
      sequence.push(r.name);
      feedback.textContent=sequence.join(' → ');
    };
    const blocked=e=>e.pointerType==='pen' || document.body.classList.contains('ink-active') || this.examSession;
    stage.onpointerdown=e=>{
      if (blocked(e) || !e.isPrimary) {down=null;return;}
      stage.setPointerCapture(e.pointerId);
      down={id:e.pointerId,x:e.clientX,y:e.clientY,tx,ty};
    };
    stage.onpointercancel=()=>{down=null;};
    stage.onpointermove=e=>{
      if (!down || blocked(e) || e.pointerId!==down.id) return;
      const dx=e.clientX-down.x,dy=e.clientY-down.y;
      if (Math.hypot(dx,dy)>5) down.drag=true;
      if (down.drag) {tx=down.tx+dx;ty=down.ty+dy;draw();}
    };
    stage.onpointerup=e=>{
      const start=down;down=null;
      if (!start || blocked(e) || start.id!==e.pointerId || start.drag) return;
      const [x,y]=this.diagramPoint(plane.getBoundingClientRect(),angle,e.clientX,e.clientY);
      const hits=d.regions.filter(({box:[a,b,w,h]})=>x>=a && x<=a+w && y>=b && y<=b+h);
      choices.replaceChildren();
      if (!hits.length) {feedback.textContent='未落入标注区，请重试';return;}
      if (hits.length===1) return pick(hits[0]);
      feedback.textContent='区域重叠，请明确选择';
      hits.forEach(r=>this.studyElement(choices,'button',r.name,()=>pick(r)));
    };
    const quiz=d.regions.find(r=>r.name===d.target);
    const name=add('input');name.placeholder='输入高亮区名称或别名';
    add('button','改练部件命名',()=>{
      const [x,y,w,h]=quiz.box.map(n=>n*100+'%');
      const frame=this.studyElement(plane,'i');
      Object.assign(frame.style,{position:'absolute',left:x,top:y,width:w,height:h,border:'3px solid #de453b'});
      prompt.textContent='红框中是什么部件？';
      name.focus();
    });
    add('button','核对名称',()=>{
      const hits=d.regions.filter(r=>[r.name,...(r.aliases||[])].includes(name.value.trim()));
      if (hits.length===1) pick(hits[0]);
      else feedback.textContent='名称不明确，请点图';
    });
    if (d.paths?.length) {
      add('button','开始或重练流程 · 试验',()=>{
        sequence=[];choices.replaceChildren();prompt.textContent='按流程顺序点选节点';feedback.textContent='';
      });
      add('button','检查流程',()=>{
        if (!sequence) return;
        const first=this.pathError(sequence,d.paths);
        feedback.textContent=first?'第 '+first+' 步不符或缺失':'路径正确';
      });
    }
  }

  pathError(sequence,paths) {
    let remaining=paths;
    for (const [i,name] of sequence.entries()) {
      remaining=remaining.filter(p=>p[i]===name);
      if (!remaining.length) return i+1;
    }
    return remaining.some(p=>p.length===sequence.length)?0:sequence.length+1;
  }
}, {
  inputs: 'dom examSession',
  elements: 'questionTitle',
  services: 'getCurrentBank getCurrentQuestion lessonEnabled markStudyHint openRevisionHub stopSpeaking' + ' ' +
    'studyElement studyPanel'
});
