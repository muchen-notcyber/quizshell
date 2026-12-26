#!/usr/bin/env node
// ==========================================================================
// 刷题壳 · app.js 模块化源码合包器与一致性校验工具 (T6)
// --------------------------------------------------------------------------
// 用法：
//   node tools/bundle_app.js           # 按字典序将 src/app/*.js 合并输出为根目录 app.js
//   node tools/bundle_app.js --check   # 校验根目录 app.js 与 src/app/*.js 完全一致及语法/类完整性
// ==========================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src', 'app');
const OUT_FILE = path.join(ROOT, 'app.js');

function getModuleFiles() {
  if (!fs.existsSync(SRC_DIR)) {
    throw new Error('缺少模块化源码目录: ' + SRC_DIR);
  }
  const files = fs.readdirSync(SRC_DIR)
    .filter((f) => /^\d+_.*\.js$/.test(f))
    .sort();
  if (!files.length) {
    throw new Error('src/app/ 中未找到分片源码文件');
  }
  return files.map((f) => path.join(SRC_DIR, f));
}

function buildCombinedBuffer(files) {
  const bufs = files.map((fp) => fs.readFileSync(fp));
  return Buffer.concat(bufs);
}

function verifyBundledSyntaxAndContract(buf) {
  const code = buf.toString('utf8');
  // 使用 vm.Script 校验完整 JS 语法（零临时文件）
  new vm.Script(code, { filename: 'app.js' });
  const requiredTokens = [
    'const QuizEventBus',
    'class QuizApp',
    'renderCurrentQuestion(',
    'buildBackupPayload(',
    'applyBackupPayload(',
    'computeBankFsrsPlan(',
    'cloudSyncTwoWay(',
    'bootQuizApp()'
  ];
  for (const tok of requiredTokens) {
    if (!code.includes(tok)) {
      throw new Error('合并后的 app.js 缺少关键契约符号: ' + tok);
    }
  }
  execFileSync(process.execPath, ['--check', OUT_FILE], { cwd: ROOT, stdio: 'pipe' });
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const files = getModuleFiles();
  const combinedBuf = buildCombinedBuffer(files);

  if (checkOnly) {
    require('./sync_version.js').synchronize(ROOT, { check: true });
    if (!fs.existsSync(OUT_FILE)) {
      console.error('❌ 缺少根目录 app.js');
      process.exit(1);
    }
    const existingBuf = fs.readFileSync(OUT_FILE);
    if (!existingBuf.equals(combinedBuf)) {
      console.error('❌ app.js 与 src/app/*.js 不一致！请先运行 `node tools/bundle_app.js`（或 `npm run build:app`）同步。');
      process.exit(1);
    }
    verifyBundledSyntaxAndContract(existingBuf);
    console.log('✅ bundle_app --check 通过 (' + files.length + ' 个源码分片 -> app.js ' + existingBuf.length + ' 字节)');
    return;
  }

  const tmpOut = OUT_FILE + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmpOut, combinedBuf);
  fs.renameSync(tmpOut, OUT_FILE);
  verifyBundledSyntaxAndContract(combinedBuf);
  console.log('✅ 已重新生成根目录 app.js (' + files.length + ' 个分片, ' + combinedBuf.length + ' 字节)');
}

main();
