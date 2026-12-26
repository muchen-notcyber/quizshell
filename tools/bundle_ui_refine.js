#!/usr/bin/env node
// ==========================================================================
// 刷题壳 · ui_refine.js 模块化源码合包器与一致性校验工具
// --------------------------------------------------------------------------
// 用法：
//   node tools/bundle_ui_refine.js           # 按字典序将 src/ui_refine/*.js 合并输出为根目录 ui_refine.js
//   node tools/bundle_ui_refine.js --check   # 校验根目录 ui_refine.js 与 src/ui_refine/*.js 完全一致及语法/契约完整性
// ==========================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src', 'ui_refine');
const OUT_FILE = path.join(ROOT, 'ui_refine.js');

function getModuleFiles() {
  if (!fs.existsSync(SRC_DIR)) {
    throw new Error('缺少模块化源码目录: ' + SRC_DIR);
  }
  const files = fs.readdirSync(SRC_DIR)
    .filter((f) => /^\d+_.*\.js$/.test(f))
    .sort();
  if (!files.length) {
    throw new Error('src/ui_refine/ 中未找到分片源码文件');
  }
  return files.map((f) => path.join(SRC_DIR, f));
}

function buildCombinedBuffer(files) {
  const bufs = files.map((fp) => fs.readFileSync(fp));
  return Buffer.concat(bufs);
}

function verifyBundledSyntaxAndContract(buf) {
  const code = buf.toString('utf8');
  new vm.Script(code, { filename: 'ui_refine.js' });
  const requiredTokens = [
    'function injectIcons(',
    'function bindPracticeFeedback(',
    'function computeChapterStats(',
    'function ensureAbyssCmdk(',
    'function renderAbyssLobbyTab(',
    'function renderAbyssTodayTab(',
    'window.AbyssUI'
  ];
  for (const tok of requiredTokens) {
    if (!code.includes(tok)) {
      throw new Error('合并后的 ui_refine.js 缺少关键契约符号: ' + tok);
    }
  }
  execFileSync(process.execPath, ['--check', OUT_FILE], { cwd: ROOT, stdio: 'pipe' });
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const files = getModuleFiles();
  const combinedBuf = buildCombinedBuffer(files);

  if (checkOnly) {
    if (!fs.existsSync(OUT_FILE)) {
      console.error('❌ 缺少根目录 ui_refine.js');
      process.exit(1);
    }
    const existingBuf = fs.readFileSync(OUT_FILE);
    if (!existingBuf.equals(combinedBuf)) {
      console.error('❌ ui_refine.js 与 src/ui_refine/*.js 不一致！请先运行 `node tools/bundle_ui_refine.js`（或 `npm run build:ui`）同步。');
      process.exit(1);
    }
    verifyBundledSyntaxAndContract(existingBuf);
    console.log('✅ bundle_ui_refine --check 通过 (' + files.length + ' 个源码分片 -> ui_refine.js ' + existingBuf.length + ' 字节)');
    return;
  }

  const tmpOut = OUT_FILE + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmpOut, combinedBuf);
  fs.renameSync(tmpOut, OUT_FILE);
  verifyBundledSyntaxAndContract(combinedBuf);
  console.log('✅ 已重新生成根目录 ui_refine.js (' + files.length + ' 个分片, ' + combinedBuf.length + ' 字节)');
}

main();
