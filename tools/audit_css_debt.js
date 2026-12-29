#!/usr/bin/env node
// ==========================================================================
// 刷题壳 · CSS 债务只读静态审计器 (audit_css_debt.js)
// --------------------------------------------------------------------------
// 量化统计 src/style/ 与 src/ui_refine_style/ 双层样式表的维护债务：
//   1. 各层分片数、字节数、行数及最大分片 Top 10
//   2. 跨分片重复出现的完整选择器 Top 25（正确处理 @media/@layer/@supports 嵌套）
//   3. !important 分布热点 Top 15
//   4. 在前端/桥接源码语料中零字面出现的候选未引用类名（动态拼接需人工复核）
//
// 用法:
//   node tools/audit_css_debt.js
//   node tools/audit_css_debt.js --json
//   node tools/audit_css_debt.js --out build_temp/css-debt-report.json
// ==========================================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

// 保留属性值、函数参数和转义字符，只在顶层拆分选择器列表。
// 分片可从其他文件打开的 @layer 内开始，普通规则仍然独立计数。
function extractRuleSelectors(css) {
  const result = [];
  const stack = [];
  let token = '', depth = 0, group = [];
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 1;
    } else if (c === '"' || c === "'") {
      const start = i;
      while (++i < css.length && css[i] !== c) {
        if (css[i] === '\\') i++;
      }
      token += css.slice(start, i + 1);
    } else if (c === '\\') {
      token += css.slice(i, i + 2);
      i++;
    } else if (c === '(' || c === '[') {
      depth++;
      token += c;
    } else if (c === ')' || c === ']') {
      depth = Math.max(0, depth - 1);
      token += c;
    } else if (depth) {
      token += c;
    } else if (c === ',') {
      group.push(token.trim());
      token = '';
    } else if (c === '{' || c === '}' || c === ';') {
      if (c === '{') {
        group.push(token.trim());
        const header = group[0];
        if (!header.startsWith('@') && !stack.includes('keyframes')) {
          for (const selector of group) if (selector) result.push(selector);
        }
        stack.push(/^@(?:-webkit-)?keyframes\b/i.test(header) ? 'keyframes' : 'block');
      } else if (c === '}') stack.pop();
      token = '';
      group = [];
    } else if (/\s/.test(c)) {
      if (!token.endsWith(' ')) token += ' ';
    } else token += c;
  }
  return result;
}

/**
 * 从选择器列表中提取全部类名前缀（排除数字小数、伪类与过短单字符类名）。
 *
 * 参数:
 *   selectors: 选择器数组
 * 返回:
 *   去重后的类名数组
 */
function extractClassNames(selectors) {
  const names = new Set();
  const re = /\.([a-zA-Z_][a-zA-Z0-9_-]+)/g;
  for (const sel of selectors) {
    let m;
    while ((m = re.exec(sel)) !== null) {
      names.add(m[1]);
    }
  }
  return [...names];
}

/**
 * 收集用于类名引用检索的前端与原生桥接源码文件。
 *
 * 返回:
 *   绝对路径数组
 */
function collectReferenceFiles() {
  const files = [];
  const addFile = (rel) => {
    const full = path.join(ROOT, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) files.push(full);
  };
  const addDir = (rel, pattern) => {
    const dir = path.join(ROOT, rel);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return;
    for (const name of fs.readdirSync(dir).sort()) {
      if (rel === 'ai' && name === 'ai_ui.js') continue;
      if (pattern.test(name)) files.push(path.join(dir, name));
    }
  };

  for (const f of ['index.html', 'recite_plus.js', 'bank_cloud.js', 'app_updater.js', 'shell_bootstrap.js', 'activation.js', 'desktop/bridge_js.py', 'ink_plus.js', 'bank_cleaner.js', 'vocab_enrich.js']) {
    addFile(f);
  }
  for (const d of ['src/app', 'src/ui_refine', 'src/shell_importer', 'src/vocab_plus', 'src/ai_ui', 'ai']) {
    addDir(d, /\.js$/i);
  }
  addDir('android/app/src/main/java/com/quizshell/app', /\.java$/i);
  return files;
}

/**
 * 执行完整 CSS 债务静态审计并生成结构化报告。
 *
 * 返回:
 *   包含 summary、largestShards、duplicateSelectors、importantHotspots、candidateUnusedClasses 的报告对象
 */
function runAudit() {
  const layers = [
    { key: 'style', dir: 'src/style' },
    { key: 'refine', dir: 'src/ui_refine_style' }
  ];

  const shards = [];
  const selectorFiles = new Map();
  const selectorCounts = new Map();
  const classToShards = new Map();
  let totalImportant = 0;

  for (const layer of layers) {
    const fullDir = path.join(ROOT, layer.dir);
    if (!fs.existsSync(fullDir)) continue;
    const files = fs.readdirSync(fullDir).filter((f) => f.endsWith('.css')).sort();
    for (const fn of files) {
      const rel = `${layer.dir}/${fn}`;
      const text = fs.readFileSync(path.join(fullDir, fn), 'utf8');
      const bytes = Buffer.byteLength(text, 'utf8');
      const lines = text.split(/\r?\n/).length;
      const noComments = text.replace(/\/\*[\s\S]*?\*\//g, '');
      const importantMatches = noComments.match(/!important\b/gi);
      const importantCount = importantMatches ? importantMatches.length : 0;
      totalImportant += importantCount;

      const selectors = extractRuleSelectors(text);
      for (const sel of selectors) {
        selectorCounts.set(sel, (selectorCounts.get(sel) || 0) + 1);
        if (!selectorFiles.has(sel)) selectorFiles.set(sel, new Set());
        selectorFiles.get(sel).add(rel);
      }

      const classes = extractClassNames(selectors);
      for (const cls of classes) {
        if (!classToShards.has(cls)) classToShards.set(cls, new Set());
        classToShards.get(cls).add(rel);
      }

      shards.push({
        layer: layer.key,
        file: rel,
        bytes,
        lines,
        selectorCount: selectors.length,
        importantCount
      });
    }
  }

  const styleShards = shards.filter((s) => s.layer === 'style');
  const refineShards = shards.filter((s) => s.layer === 'refine');
  const sumBytes = (arr) => arr.reduce((acc, s) => acc + s.bytes, 0);
  const sumLines = (arr) => arr.reduce((acc, s) => acc + s.lines, 0);

  // 跨分片重复出现的完整选择器
  const duplicateList = [];
  for (const [selector, fileSet] of selectorFiles.entries()) {
    if (fileSet.size >= 2) {
      duplicateList.push({
        selector,
        shardCount: fileSet.size,
        occurrences: selectorCounts.get(selector) || 0,
        files: [...fileSet].sort()
      });
    }
  }
  duplicateList.sort((a, b) => b.shardCount - a.shardCount || b.occurrences - a.occurrences || a.selector.localeCompare(b.selector));

  // 构建前端语料标识符词袋（用于快速判定候选未引用类名）
  const refFiles = collectReferenceFiles();
  const tokenBag = new Set();
  const idRe = /[a-zA-Z_][a-zA-Z0-9_-]+/g;
  for (const rf of refFiles) {
    const content = fs.readFileSync(rf, 'utf8');
    let m;
    while ((m = idRe.exec(content)) !== null) {
      tokenBag.add(m[0]);
    }
  }

  const unusedClasses = [];
  const unusedByShard = new Map();
  for (const [cls, fileSet] of classToShards.entries()) {
    if (!tokenBag.has(cls)) {
      const files = [...fileSet].sort();
      unusedClasses.push({ name: cls, files });
      for (const f of files) {
        unusedByShard.set(f, (unusedByShard.get(f) || 0) + 1);
      }
    }
  }
  unusedClasses.sort((a, b) => a.name.localeCompare(b.name));

  const unusedHotspots = [...unusedByShard.entries()]
    .map(([file, count]) => ({ file, count }))
    .sort((a, b) => b.count - a.count || a.file.localeCompare(b.file))
    .slice(0, 15);

  const largestShards = [...shards]
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 10)
    .map(({ file, layer, bytes, lines, selectorCount }) => ({ file, layer, bytes, lines, selectorCount }));

  const importantHotspotsTop = [...shards]
    .filter((s) => s.importantCount > 0)
    .sort((a, b) => b.importantCount - a.importantCount || a.file.localeCompare(b.file))
    .slice(0, 15)
    .map(({ file, importantCount }) => ({ file, importantCount }));

  // 路线图按两层分片的 UTF-8 字节总数计量，沿用 1 KB = 1024 字节。
  const totalBytes = sumBytes(shards);
  return {
    generatedAt: new Date().toISOString(),
    budgets: [600, 450].map(kb => ({
      targetBytes: kb * 1024,
      excessBytes: Math.max(0, totalBytes - kb * 1024)
    })),
    summary: {
      styleShardCount: styleShards.length,
      styleBytes: sumBytes(styleShards),
      styleLines: sumLines(styleShards),
      refineShardCount: refineShards.length,
      refineBytes: sumBytes(refineShards),
      refineLines: sumLines(refineShards),
      totalBytes,
      totalLines: sumLines(shards),
      uniqueSelectorCount: selectorFiles.size,
      totalImportant,
      referenceFileCount: refFiles.length
    },
    largestShards,
    duplicateSelectors: {
      count: duplicateList.length,
      top: duplicateList.slice(0, 25)
    },
    importantHotspots: {
      total: totalImportant,
      top: importantHotspotsTop
    },
    candidateUnusedClasses: {
      note: '仅基于字面量标识符匹配，包含可能由模板字符串动态拼接的类名，删除前必须人工二次复核',
      totalDefinedClasses: classToShards.size,
      count: unusedClasses.length,
      hotspots: unusedHotspots,
      samples: unusedClasses.slice(0, 30)
    }
  };
}

function formatHumanReport(report) {
  const s = report.summary;
  const kb = (n) => (n / 1024).toFixed(1) + ' KB';
  const lines = [
    '==================================================',
    '  QuizShell CSS 债务静态审计摘要（只读扫描）',
    '==================================================',
    `基础层 src/style/:           ${s.styleShardCount} 个分片 / ${kb(s.styleBytes)} / ${s.styleLines} 行`,
    `精修层 src/ui_refine_style/: ${s.refineShardCount} 个分片 / ${kb(s.refineBytes)} / ${s.refineLines} 行`,
    `合计:                        ${kb(s.totalBytes)} / ${s.totalLines} 行 / 唯一选择器 ${s.uniqueSelectorCount}`,
    ...report.budgets.map(({targetBytes, excessBytes}) =>
      `路线图 ${targetBytes / 1024} KB:             ${excessBytes ? '还需减少 ' + kb(excessBytes) + '（' + excessBytes + ' 字节）' : '达标'}`),
    `!important 总数:             ${s.totalImportant}`,
    `跨分片重复选择器 (≥2 分片):  ${report.duplicateSelectors.count}`,
    `候选未引用类名 (需人工复核): ${report.candidateUnusedClasses.count} / ${report.candidateUnusedClasses.totalDefinedClasses}`,
    '',
    'Top 10 最大分片:'
  ];
  for (const item of report.largestShards) {
    lines.push(`  - ${item.file} (${kb(item.bytes)}, ${item.lines} 行, ${item.selectorCount} 选择器)`);
  }
  lines.push('', 'Top 15 跨分片重复选择器:');
  for (const item of report.duplicateSelectors.top.slice(0, 15)) {
    lines.push(`  - [${item.shardCount} 分片 / ${item.occurrences} 次] ${item.selector}`);
  }
  lines.push('', 'Top 10 !important 热点分片:');
  for (const item of report.importantHotspots.top.slice(0, 10)) {
    lines.push(`  - ${item.file}: ${item.importantCount}`);
  }
  return lines.join('\n');
}

function main() {
  const args = process.argv.slice(2);
  const report = runAudit();
  const outIdx = args.indexOf('--out');
  if (outIdx >= 0 && args[outIdx + 1]) {
    const outPath = path.resolve(ROOT, args[outIdx + 1]);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }
  if (args.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatHumanReport(report));
    if (outIdx >= 0 && args[outIdx + 1]) {
      console.log('\n完整报告已写入: ' + path.resolve(ROOT, args[outIdx + 1]));
    }
  }
}

if (require.main === module) main();
module.exports = { extractRuleSelectors, runAudit };
