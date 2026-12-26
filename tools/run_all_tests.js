#!/usr/bin/env node
// ==========================================================================
// 刷题壳 · 全局自动化回归测试总入口 (T1~T10 + 全量历史回归套件)
// --------------------------------------------------------------------------
// 用法: node tools/run_all_tests.js [--filter substring] [--quiet]
//   --quiet  只输出失败详情与汇总（通过的单个文件不再逐条打印）
// ==========================================================================
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TESTS_DIR = path.join(ROOT, 'tests');
// 部分测试会调用 Python 脚本，留下字节码缓存和空的 build_temp：跑前不存在的，跑后清掉
const GENERATED_DIRS = ['__pycache__', 'tests/__pycache__', 'tools/__pycache__', 'desktop/__pycache__']
  .map((p) => path.join(ROOT, p));
const BUILD_TEMP = path.join(ROOT, 'build_temp');

function main() {
  const filterIdx = process.argv.indexOf('--filter');
  const filter = (filterIdx > 0 && process.argv[filterIdx + 1]) ? process.argv[filterIdx + 1].toLowerCase() : '';
  const quiet = process.argv.includes('--quiet');
  const generatedBefore = new Set(GENERATED_DIRS.filter((p) => fs.existsSync(p)));
  const hadBuildTemp = fs.existsSync(BUILD_TEMP);

  let testFiles = fs.readdirSync(TESTS_DIR)
    .filter((f) => f.endsWith('.test.js'))
    .sort();

  if (filter) {
    testFiles = testFiles.filter((f) => f.toLowerCase().includes(filter));
  }

  if (!quiet) {
    console.log('==================================================================');
    console.log('  QuizShell 全局回归测试总套件 (共 ' + testFiles.length + ' 个测试文件)');
    console.log('==================================================================\n');
  }

  const results = [];
  const tStart = Date.now();

  for (let i = 0; i < testFiles.length; i++) {
    const f = testFiles[i];
    const full = path.join(TESTS_DIR, f);
    const s = Date.now();
    if (!quiet) console.log(`[${i + 1}/${testFiles.length}] 运行 tests/${f} ...`);
    const r = spawnSync(process.execPath, [full], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 120000
    });
    const elapsed = Date.now() - s;
    const ok = r.status === 0;
    results.push({ file: f, ok, status: r.status, elapsed, stdout: r.stdout || '', stderr: r.stderr || '' });
    if (ok) {
      if (!quiet) console.log(`  ✅ PASS (${elapsed}ms)`);
    } else {
      console.error(`  ❌ FAIL${quiet ? ' tests/' + f : ''} (exit=${r.status}, ${elapsed}ms)`);
      if (r.stdout) console.error('--- stdout ---\n' + r.stdout.trim().slice(-1500));
      if (r.stderr) console.error('--- stderr ---\n' + r.stderr.trim().slice(-1500));
    }
  }

  const passed = results.filter((x) => x.ok).length;
  const failed = results.length - passed;
  const totalMs = Date.now() - tStart;

  for (const p of GENERATED_DIRS) {
    if (!generatedBefore.has(p) && fs.existsSync(p)) {
      try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { /* 被占用就留着 */ }
    }
  }
  if (!hadBuildTemp && fs.existsSync(BUILD_TEMP) && fs.readdirSync(BUILD_TEMP).length === 0) {
    try { fs.rmdirSync(BUILD_TEMP); } catch (e) { /* 同上 */ }
  }

  if (!quiet) console.log('\n==================================================================');
  console.log(`汇总: 通过 ${passed}/${results.length} 个文件，失败 ${failed} 个，总耗时 ${(totalMs / 1000).toFixed(2)}s`);
  if (failed > 0) {
    console.log('失败列表:');
    results.filter((x) => !x.ok).forEach((x) => console.log('  - tests/' + x.file + ' (exit=' + x.status + ')'));
    process.exit(1);
  }
  console.log('ALL_TEST_SUITES_PASSED');
  if (!quiet) console.log('==================================================================');
}

main();
