// Optional offline OCR resources. No app assets, network calls or install hooks.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const home=path.resolve(__dirname,'../build_temp/ocr-local');
const read=file=>fs.readFileSync(path.join(home,'node_modules',file));
const files=['tesseract.js-core/tesseract-core-lstm.wasm.js','tesseract.js/dist/worker.min.js',
  ...['chi_sim','eng'].map(code=>'@tesseract.js-data/'+code+'/4.0.0_best_int/'+code+'.traineddata.gz')];
const pack=Buffer.concat(files.map(read));
const hash=crypto.createHash('sha256').update(pack).digest('hex');
if(hash!=='44f161668abbd3ede7ebd2ecd2b965bf8d2f80ef47937f30fe75be91751a8a13')throw Error('Unexpected OCR resources');
console.log(pack.length,hash);
fs.writeFileSync(path.join(home,'local.qsocr'),pack);
fs.writeFileSync(path.join(home,'NOTICE.txt'),[
  'Tesseract.js 6.0.1, tesseract.js-core 6.1.2 and Tesseract traineddata (Apache-2.0)',
  'https://github.com/naptha/tesseract.js https://github.com/naptha/tesseract.js-core https://github.com/tesseract-ocr/tessdata_fast',
  read('tesseract.js/LICENSE.md'),read('tesseract.js-core/LICENSE'),read('tesseract.js/dist/worker.min.js.LICENSE.txt'),
  ...['eng','chi_sim'].map(code=>read('@tesseract.js-data/'+code+'/package.json'))
].join('\n'));

