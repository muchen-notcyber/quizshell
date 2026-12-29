// npm pack pdfjs-dist@6.5.438 --ignore-scripts in build_temp/pdf-audit, then node tools/vendor_pdf.js
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');
const temp=path.resolve(__dirname,'../build_temp/pdf-audit');
const file='pdfjs-dist-6.5.438.tgz';
if(crypto.createHash('sha256').update(fs.readFileSync(path.join(temp,file))).digest('hex')!=='7461aefcd27c4ef0dd76f9ca5760f09466eb6b3f934432670c12132e7b3d6faa')throw Error('Unexpected PDF.js archive');
require('node:child_process').execFileSync('tar',['-xf',file,'package/LICENSE','package/cmaps','package/legacy/build/pdf.min.mjs','package/legacy/build/pdf.worker.min.mjs'],{cwd:temp});
const read=name=>fs.readFileSync(path.join(temp,'package',name));
for(const [name,target] of [['pdf','pdf_core.js'],['pdf.worker','pdf_worker.js']])
  fs.writeFileSync(target,read('legacy/build/'+name+'.min.mjs'));
const maps={};
for(const name of fs.readdirSync(path.join(temp,'package/cmaps')).sort())
  if(name.endsWith('.bcmap'))maps[name]=read('cmaps/'+name).toString('base64');
fs.writeFileSync('pdf_maps.js','/* Mozilla PDF.js 6.5.438 and Adobe CMaps\n'+read('LICENSE')+'\n'+read('cmaps/LICENSE')+'\n*/\nexport default '+JSON.stringify(maps)+';\n');
