#!/usr/bin/env node
// ==========================================================================
// 刷题壳 · 通用源码合包器与一致性校验工具
// --------------------------------------------------------------------------
// tools/bundle_targets.json 里登记的每一项，都把 src/<目录>/NN_*.js|css 分片按
// 文件名顺序逐字节拼接成根目录产物。app.js 与 ui_refine.js 走各自的专用工具，
// 这里只负责其余“单文件源码已拆成分片”的产物。
//
// 用法：
//   node tools/bundle_parts.js                     # 重新生成全部产物
//   node tools/bundle_parts.js --check             # 校验每个产物与分片逐字节一致及语法/括号平衡
//   node tools/bundle_parts.js --target style.css  # 只处理一个产物（可叠加 --check）
//   node tools/bundle_parts.js --force             # 产物比分片新且内容不同时仍然覆盖
//   node tools/bundle_parts.js --root <目录> ...   # 指定工程根目录（测试用，默认取本仓库）
//
// 保护：产物比全部分片都新且内容对不上，说明它多半被直接改过。默认拒绝覆盖，
// 提示先把改动移植回 src/ 分片，避免合包时把手改内容悄悄冲掉。
// ==========================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const rootIdx = process.argv.indexOf('--root');
const ROOT = rootIdx > 0 ? path.resolve(process.argv[rootIdx + 1]) : path.resolve(__dirname, '..');
const TARGETS = require(rootIdx > 0 ? path.join(ROOT, 'tools', 'bundle_targets.json') : './bundle_targets.json');

function resolveTargets() {
  const idx = process.argv.indexOf('--target');
  const wanted = idx > 0 ? process.argv[idx + 1] : '';
  if (!wanted) return TARGETS;
  const target = TARGETS.find((t) => t.out === wanted);
  if (!target) {
    throw new Error('未登记的产物: ' + wanted + '（可选: ' + TARGETS.map((t) => t.out).join(', ') + '）');
  }
  return [target];
}

function getPartFiles(target) {
  const dir = path.join(ROOT, target.src);
  if (!fs.existsSync(dir)) {
    throw new Error('缺少源码目录: ' + target.src);
  }
  const ext = path.extname(target.out);
  const files = fs.readdirSync(dir)
    .filter((f) => f.endsWith(ext) && /^\d+_.*\.(js|css)$/.test(f))
    .sort();
  if (!files.length) {
    throw new Error(target.src + '/ 中未找到 ' + ext + ' 分片');
  }
  return files.map((f) => path.join(dir, f));
}

function concatParts(files) {
  return Buffer.concat(files.map((fp) => fs.readFileSync(fp)));
}

function verifySyntax(target) {
  const outFile = path.join(ROOT, target.out);
  if (target.out.endsWith('.js')) {
    // 使用 vm.Script 校验完整 JS 语法（零临时文件）
    new vm.Script(fs.readFileSync(outFile, 'utf8'), { filename: target.out });
    execFileSync(process.execPath, ['--check', outFile], { cwd: ROOT, stdio: 'pipe' });
  } else {
    execFileSync(process.execPath, [path.join(__dirname, 'check_css_balance.js'), outFile], { cwd: ROOT, stdio: 'pipe' });  }
}

// 产物比全部分片都新：视为“合包之后又被直接修改过”
function editedAfterParts(target, files) {
  const outFile = path.join(ROOT, target.out);
  if (!fs.existsSync(outFile)) return false;
  const outMtime = fs.statSync(outFile).mtimeMs;
  const newestPart = Math.max.apply(null, files.map((f) => fs.statSync(f).mtimeMs));
  return outMtime > newestPart + 1000;
}

function checkTarget(target) {
  const files = getPartFiles(target);
  const outFile = path.join(ROOT, target.out);
  if (!fs.existsSync(outFile)) {
    throw new Error('缺少根目录 ' + target.out);
  }
  if (!fs.readFileSync(outFile).equals(concatParts(files))) {
    throw new Error(target.out + ' 与 ' + target.src + '/* 不一致！请先运行 `node tools/bundle_parts.js --target ' + target.out + '` 同步。');
  }
  verifySyntax(target);
  return files.length;
}

function buildTarget(target, force) {
  const files = getPartFiles(target);
  const combined = concatParts(files);
  const outFile = path.join(ROOT, target.out);
  if (fs.existsSync(outFile) && fs.readFileSync(outFile).equals(combined)) {
    verifySyntax(target);
    return { files: files.length, bytes: combined.length, state: 'unchanged' };
  }
  if (!force && editedAfterParts(target, files)) {
    throw new Error(
      target.out + ' 比 ' + target.src + '/* 的全部分片都新，且内容与分片不一致：它可能被直接修改过。\n' +
      '  请先把改动移植到分片里再合包；确认要丢弃产物里的改动时可加 --force。'
    );
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const tmpOut = outFile + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmpOut, combined);
  fs.renameSync(tmpOut, outFile);
  verifySyntax(target);
  return { files: files.length, bytes: combined.length, state: 'written' };
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const force = process.argv.includes('--force');
  for (const target of resolveTargets()) {
    if (checkOnly) {
      const count = checkTarget(target);
      console.log('✅ ' + target.out + ' 与 ' + target.src + '/* 一致 (' + count + ' 个分片)');
    } else {
      const r = buildTarget(target, force);
      console.log(r.state === 'unchanged'
        ? '✅ ' + target.out + ' 已是最新 (' + r.files + ' 个分片, ' + r.bytes + ' 字节)'
        : '✅ 已重新生成 ' + target.out + ' (' + r.files + ' 个分片, ' + r.bytes + ' 字节)');
    }
  }
}

try {
  main();
} catch (err) {
  console.error('❌ ' + (err && err.message ? err.message : err));
  process.exit(1);
}
