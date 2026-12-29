#!/usr/bin/env node
// ==========================================================================
// 刷题壳 · Python 回归静默入口（带真实发码台账保护）
// --------------------------------------------------------------------------
// 用法: node tools/run_py_tests.js [传给 unittest 的额外参数]
// - 只在末尾打印摘要；失败时追加输出末尾 60 行，并写 build_temp/py-tests.log
// - 防护回归产生的发码记录留在临时目录。本脚本仍保护真实台账，防止回归意外改写。
// - 测试会生成 __pycache__ 和空的 build_temp：跑前不存在的，跑后清掉，工作区保持原样
// ==========================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const LEDGER = path.join(ROOT, 'logs', 'activation', 'offline_ledger.csv');
const BUILD_TEMP = path.join(ROOT, 'build_temp');
const LOG = path.join(BUILD_TEMP, 'py-tests.log');
const CACHE_DIRS = ['__pycache__', 'tests/__pycache__', 'tools/__pycache__', 'desktop/__pycache__']
  .map((p) => path.join(ROOT, p));

function removeIfNew(knownBefore, target, dir) {
  if (knownBefore.has(target) || !fs.existsSync(target)) return;
  try {
    if (dir) fs.rmdirSync(target);
    else fs.rmSync(target, { recursive: true, force: true });
  } catch (e) { /* 被占用就留着，不影响结果 */ }
}

function readLedger() {
  try {
    return fs.readFileSync(LEDGER);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function main() {
  const before = readLedger();
  const cachesBefore = new Set(CACHE_DIRS.filter((p) => fs.existsSync(p)));
  const hadBuildTemp = fs.existsSync(BUILD_TEMP);
  const r = spawnSync(
    'python',
    ['-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_*.py', ...process.argv.slice(2)],
    {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      // PYTHONIOENCODING / PYTHONUTF8 让中文输出按 UTF-8 解码；PYTHONDONTWRITEBYTECODE 少生成缓存
      env: Object.assign({}, process.env, {
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        PYTHONDONTWRITEBYTECODE: '1'
      })
    }
  );

  let restored = false;
  if (before !== null && !readLedger()?.equals(before)) {
    fs.mkdirSync(path.dirname(LEDGER), { recursive: true });
    fs.writeFileSync(LEDGER, before);
    restored = true;
  }
  for (const p of CACHE_DIRS) removeIfNew(cachesBefore, p, false);

  const ok = r.status === 0;
  const output = (r.stdout || '') + (r.stderr || '') + (r.error ? String(r.error) : '');
  console.log(output.trim().split(/\r?\n/).filter(Boolean).slice(-(ok ? 4 : 60)).join('\n'));
  let note = '';
  if (!ok) {
    fs.mkdirSync(BUILD_TEMP, { recursive: true });
    fs.writeFileSync(LOG, output, 'utf8');
    note = '；完整输出 build_temp/py-tests.log';
  } else if (!hadBuildTemp && fs.existsSync(BUILD_TEMP) && fs.readdirSync(BUILD_TEMP).length === 0) {
    removeIfNew(new Set(), BUILD_TEMP, true);
  }
  console.log('Python 回归: ' + (ok ? '通过' : '失败') + '（exit=' + r.status + '）' + (restored ? '；已还原激活台账' : '') + note);
  process.exit(r.status === null ? 1 : r.status);
}

main();
