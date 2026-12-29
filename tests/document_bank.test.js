'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
global.window={};
require('../shell_importer.js');
const {documentTools:d,normalizeBank}=window.ShellImporter;
const parse=(text,name='sample.txt')=>d.parse(new TextEncoder().encode(text),name);
const sample='001. 物理量 ≤ 5 μm & λ²\nA. 原样\nB. 3.1400 kg\n答案：B\n解析：x < y';
test('UTF8 TXT / Markdown preserves source, identifiers and original option keys',()=>{
  for(const name of ['例子.txt','例子.md','例子.markdown']){
    const source='\uFEFF# 第一章\r\n'+sample.replaceAll('\n','\r\n');
    const doc=parse(source,name),q=doc.rows[0];assert.equal(doc.original,source);
    assert.equal(q.number,'001');assert.equal(q.chapter,'第一章');assert.equal(q.line,2);
    assert.equal(q.options[1].text,'3.1400 kg');assert.equal(q.analysis,'x < y');
    assert(d.issues(doc.rows)[0].blocked);q.checked=true;
    const b=normalizeBank(d.pack(doc));assert.equal(b.questions[0].id,q.id);assert.equal(b.questions[0].answer,'B');
    q.number='222';assert.equal(normalizeBank(d.pack(doc,b.revision)).questions[0].id,q.id);
    assert.notEqual(parse(source,name).stableBankId,doc.stableBankId);
  }
});
test('CSV quoting and TSV preserve cells, line numbers, literal markup and multi keys',()=>{
  const input='No,Question,C,A,B,Answer,Explanation,Chapter,Type\r\n007,"x,""y""\r\nz",c,a,b,"C,A","<script>alert(1)</script>",Ch 1,Multiple\r\n008,Next,c,a,b,A,,Ch 2,Single';
  const doc=parse(input,'x.csv'),q=doc.rows[0];
  assert.equal(q.stem,'x,"y"\r\nz');assert.equal(doc.rows[1].line,4);
  assert.deepEqual(q.options.map(x=>x.key),['C','A','B']);assert(d.issues(doc.rows)[0].blocked);q.checked=true;
  const bank=normalizeBank(d.pack(doc));assert.deepEqual(bank.questions[0].answer,['C','A']);
  assert(!bank.questions[0].analysis.includes('<script>'));
  const t=parse('题号\t章节\t题型\t题干\tB\tA\t答案\t解析\n01\t章\t判断\t判断题\t错\t对\tA\t未修改','x.tsv');
  const judge=normalizeBank(d.pack(t)).questions[0];assert.equal(judge.answer,'A');assert.equal(judge.type,'judge');
  assert.equal(judge.options[0].key,'B');
});
test('malformed documents never fabricate answers or silently discard unknown text',()=>{
  for(const raw of [sample.replace('答案：B',''),sample.replace('答案：B','答案：Z'),sample.replace('B.','A.'),sample.replace('答案：B','答案：B\n答案：A'),'image only']){
    const doc=parse(raw);doc.rows[0].checked=true;assert.throws(()=>d.pack(doc));
  }
  const doc=parse(sample+'\n未识别\n'+sample);
  assert(d.issues(doc.rows).every(x=>x.warnings.includes('题干重复')&&x.warnings.includes('同章题号重复')));
  assert(d.issues(doc.rows)[0].warnings.some(w=>w.includes('行待核对')));
  assert.throws(()=>parse('题干,A,B,答案\n"broken','x.csv'));
  assert.throws(()=>parse('题干,A,A,答案\nX,1,2,A','x.csv'));
  assert.throws(()=>d.parse(new Uint8Array([255,0]),'x.txt'));
  assert.throws(()=>d.parse(new Uint8Array(d.limit+1),'x.txt'));
  assert.throws(()=>parse((sample+'\n').repeat(4001)));
  assert.throws(()=>parse('x'.repeat(16001)));
});
test('batched parser preserves quoted rows across yields and rejects late errors',async()=>{
  const header='题号,题干,B,A,答案,题型\r\n';
  const row=i=>i+',"泵,流量\r\n'+i+'",乙,甲,"B,A",多选\r\n';
  const text=header+Array.from({length:4000},(_,i)=>row(i+1)).join('');
  const encode=s=>new TextEncoder().encode(s);
  let checkpoints=0;
  const doc=await d.parseAsync(encode(text),'large.csv',async()=>{checkpoints++});
  assert(checkpoints>2);assert.equal(doc.original,text);assert.equal(doc.rows.length,4000);
  doc.rows.forEach((q,i)=>{
    assert.equal(q.line,2+2*i);assert.equal(q.number,String(i+1));assert.equal(q.type,'multiple');
    assert.equal(q.source,row(i+1).slice(0,-2));assert.equal(q.stem,'泵,流量\r\n'+(i+1));
    assert.deepEqual(q.options,[{key:'B',text:'乙'},{key:'A',text:'甲'}]);assert.equal(q.answer,'B,A');
  });
  await assert.rejects(d.parseAsync(encode(text+row(4001)),'large.csv',async()=>{}),/4000/);
  await assert.rejects(d.parseAsync(encode(text),'large.csv',async()=>{throw Error('cancelled')}),/cancelled/);
});
test('unmapped columns and material references need acknowledgement',()=>{
  const doc=parse('题干,题号,A,B,答案,图片,题型\n问题,1,1,2,A,![x](https://example.invalid/x),单选','x.csv');
  const issue=d.issues(doc.rows)[0];assert(issue.blocked);assert(issue.warnings.length>=2);
  assert.throws(()=>d.pack(doc));doc.rows[0].checked=true;assert.equal(d.pack(doc).questions.length,1);
  doc.rows[0].removed=true;assert.throws(()=>d.pack(doc));
});
const gbkTxtText='# 第一章\r\n007. 速度与阻力？\r\nB. 乙选项\r\nA. 甲选项\r\n答案：B\r\n解析：保持原样\r\n';
const gbkTxtBytes=Buffer.from('2320b5dad2bbd5c20d0a3030372e20cbd9b6c8d3ebd7e8c1a6a3bf0d0a422e20d2d2d1a1cfee0d0a412e20bcd7d1a1cfee0d0ab4f0b0b8a3ba420d0abde2cef6a3bab1a3b3d6d4add1f90d0a','hex');
const gbkMultiBytes=Buffer.from('2320b6e0d1a10d0a3030392e20d1a1d4f1c1bdcfee0d0a422e20d2d20d0a412e20bcd70d0a432e20b1fb0d0ab4f0b0b8a3ba422c410d0abde2cef6a3bab6e0d1a1cbb5c3f70d0a','hex');
const gbkCsvBytes=Buffer.from('cce2bac52ccce2b8c92c422c412cb4f0b0b82cbde2cef62cd5c2bdda0d0a3030372c22baacb6babac52cd2fdbac52222bacd0d0abbbbd0d0222cd2d22cbcd72c422ccbb5c3f72cb5dad2bbd5c20d0a','hex');
const gb18MdText='# 扩展字\r\n008. 中文𠀀测试\r\nB. 乙\r\nA. 甲\r\n答案：B\r\n';
const gb18MdBytes=Buffer.from('2320c0a9d5b9d7d60d0a3030382e20d6d0cec495328236b2e2cad40d0a422e20d2d20d0a412e20bcd70d0ab4f0b0b8a3ba420d0a','hex');
const gb18TsvBytes=Buffer.from('cce2bac509cce2b8c90942094109b4f0b0b80d0a30303809d6d0cec495328236b2e2cad409d2d209bcd709420d0a','hex');
test('non-UTF8 plain text requires explicit encoding while bad UTF-16 does not',()=>{
  for(const raw of [Buffer.from('cce2','hex'),gbkTxtBytes,gb18MdBytes]){
    assert.throws(()=>d.parse(raw,'legacy.txt'),e=>e.code==='TEXT_ENCODING_REQUIRED');
  }
  for(const hex of ['fffe41','feffd800']){
    assert.throws(()=>d.parse(Buffer.from(hex,'hex'),'bad.txt'),e=>/UTF-16/.test(e.message)&&e.code!=='TEXT_ENCODING_REQUIRED');
  }
});
test('explicit gbk parses all 5 text extensions and preserves original bytes and CRLF',()=>{
  for(const [name,raw] of [['a.txt',gbkTxtBytes],['b.md',gbkMultiBytes],['c.markdown',gbkTxtBytes],['d.csv',gbkCsvBytes],['e.tsv',Buffer.from('cce2bac509cce2b8c90942094109b4f0b0b80d0a30303709d2d2bcdd09d2d209bcd709420d0a','hex')]]){
    const doc=d.parse(raw,name,{encoding:'gbk'});
    assert.equal(doc.encoding,'gbk');
    assert.equal(doc.location,'GBK 原文');
    assert.deepEqual(Buffer.from(doc.archive,'base64'),raw);
    assert(doc.original.includes('\r\n'));
    const q=doc.rows[0];
    assert.deepEqual(q.options.map(o=>o.key),name==='b.md'?['B','A','C']:['B','A']);
    q.checked=true;
    const bank=normalizeBank(d.pack(doc));
    assert.equal(bank.questions[0].id,q.id);
    assert.deepEqual(bank.questions[0].answer,name==='b.md'?['B','A']:'B');
  }
  assert.equal(d.parse(gbkTxtBytes,'exact.txt',{encoding:'gbk'}).original,gbkTxtText);
});
test('explicit gbk rejects GB18030 four-byte sequences',()=>{
  assert.throws(()=>d.parse(gb18MdBytes,'ext.md',{encoding:'gbk'}),/GB18030/);
  assert.throws(()=>d.parse(gb18TsvBytes,'ext.tsv',{encoding:'gbk'}),/GB18030/);
});
test('explicit gb18030 parses all 5 text extensions with four-byte characters',()=>{
  for(const [name,raw] of [['a.txt',gb18MdBytes],['b.md',gb18MdBytes],['c.markdown',gb18MdBytes],['d.csv',Buffer.from(gb18TsvBytes.toString('latin1').replaceAll('\t',','),'latin1')],['e.tsv',gb18TsvBytes]]){
    const doc=d.parse(raw,name,{encoding:'gb18030'});
    assert.equal(doc.encoding,'gb18030');
    assert.equal(doc.location,'GB18030 原文');
    assert.deepEqual(Buffer.from(doc.archive,'base64'),raw);
    assert.equal(doc.rows[0].stem,'中文𠀀测试');
    assert.equal(doc.rows[0].answer,'B');
  }
  assert.equal(d.parse(gb18MdBytes,'exact.md',{encoding:'gb18030'}).original,gb18MdText);
});
test('explicit gbk/gb18030 reject invalid bytes, truncation, control chars and unknown encodings',()=>{
  for(const enc of ['gbk','gb18030']){
    for(const hex of ['ff00','81','953282','00']){
      assert.throws(()=>d.parse(Buffer.from(hex,'hex'),'bad.txt',{encoding:enc}));
    }
  }
  assert.throws(()=>d.parse(gbkTxtBytes,'a.txt',{encoding:'latin1'}));
  assert.throws(()=>d.parse(gbkTxtBytes,'a.txt',{encoding:'utf-8'}));
});
test('previewEncoding validates whole file strictly and previews multiline quoted CSV safely',()=>{
  const preview=d.previewEncoding(gbkTxtBytes,'a.txt','gbk');
  assert.equal(preview.encoding,'gbk');
  assert(preview.excerpt.includes('速度与阻力'));
  assert.equal(preview.items.length,1);
  assert.equal(preview.items[0].number,'007');
  assert.equal(preview.items[0].stem,'速度与阻力？');
  assert.deepEqual(preview.items[0].options.map(o=>o.key),['B','A']);
  assert.equal(preview.items[0].answer,'B');
  assert(Array.isArray(preview.items[0].flags));
  const bigValid=Buffer.concat([gbkTxtBytes,Buffer.alloc(70000,0x20)]);
  const bigBad=Buffer.concat([bigValid,Buffer.from([0xff])]);
  assert.throws(()=>d.previewEncoding(bigBad,'big.txt','gbk'));
  const bigWith4Byte=Buffer.concat([bigValid,Buffer.from('95328236','hex')]);
  assert.throws(()=>d.previewEncoding(bigWith4Byte,'big.txt','gbk'),/GB18030/);
  assert.equal(d.previewEncoding(bigWith4Byte,'big.txt','gb18030').encoding,'gb18030');
  const multiCsvHeader='题号,题干,B,A,答案\r\n';
  const multiCsvRow=i=>i+',"第一行\r\n第二行,引号""'+i+'",乙,甲,B\r\n';
  const multiCsvBytes=Buffer.from(Array.from({length:8},(_,i)=>multiCsvRow(i+1)).reduce((a,b)=>a+b,multiCsvHeader),'utf8');
  const gbkMultiCsv=Buffer.concat([gbkCsvBytes,Buffer.from(Array.from({length:7},(_,i)=>'\r\n'+(i+8)+',"row\r\n'+i+'",b,a,B').join(''),'ascii')]);
  assert(multiCsvBytes.length>0);
  const csvPreview=d.previewEncoding(gbkMultiCsv,'multi.csv','gbk');
  assert.equal(csvPreview.items.length,5);
  assert.equal(csvPreview.truncated,true);
  assert.equal(csvPreview.items[0].stem,'含逗号,引号"和\r\n换行');
  assert.equal(csvPreview.items[4].number,'11');
});
test('parseAsync supports explicit gbk and gb18030 and preserves encoding and archive',async()=>{
  let ticks=0;
  const d1=await d.parseAsync(gbkTxtBytes,'async.txt',async()=>{ticks++;},{encoding:'gbk'});
  assert(ticks>=1);
  assert.equal(d1.encoding,'gbk');
  assert.equal(d1.location,'GBK 原文');
  assert.deepEqual(Buffer.from(d1.archive,'base64'),gbkTxtBytes);
  const d2=await d.parseAsync(gb18MdBytes,'async.md',async()=>{},{encoding:'gb18030'});
  assert.equal(d2.encoding,'gb18030');
  assert.equal(d2.location,'GB18030 原文');
  assert.deepEqual(Buffer.from(d2.archive,'base64'),gb18MdBytes);
  await assert.rejects(d.parseAsync(gb18MdBytes,'async.md',async()=>{},{encoding:'gbk'}),/GB18030/);
});
