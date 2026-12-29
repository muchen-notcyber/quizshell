#!/usr/bin/env node
// ==========================================================================
// 刷题壳 · 省 token 的代码检索（代替对整个仓库 grep）
// --------------------------------------------------------------------------
//   node tools/search.js <正则> [路径过滤...]        搜索手写源码，输出 path:行号: 内容
//   node tools/search.js --map [路径过滤...]         分片功能索引（读每个分片的头注释）
//   node tools/search.js --outline <文件|目录前缀>   列出方法/函数与行号范围，按范围 Read
// 选项: -i 忽略大小写   --tests 连 tests/ 一起搜   --docs 连 *.md 一起搜
//       --max N 最多显示条数（默认 60）
// 默认只搜手写源码：跳过根目录的 5 个合包产物（源码在 src/）、词典与题库数据（单行可达百万字符）、
// 构建产物；每行截断到 200 字符。命中最多的文件列在末尾，用来决定接下来读哪一个。
// ==========================================================================
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SHARD_DIRS = ['src/app', 'src/ui_refine', 'src/shell_importer', 'src/style', 'src/ui_refine_style', 'src/vocab_plus', 'src/ai_ui'];
// 合包产物与数据文件：内容在 src/ 有源码，或单行超长；显式按文件名过滤时才纳入
const SKIP_NAMES = new Set([
  'app.js', 'ui_refine.js', 'shell_importer.js', 'style.css', 'ui_refine.css',
  'vocab_plus.js', 'ai/ai_ui.js',
  'dictionary.js', 'builtin_bank.js', 'builtin_banks_extra.js', 'vocab_enrich.js',
]);
const SKIP_DIRS = new Set(['node_modules', 'build_temp', '__pycache__', 'assets', '.git']);
const SCAN_DIRS = ['src', 'ai', 'desktop', 'tools', 'android/app/src/main/java', '打包与推送', 'brands'];
const DIR_EXTS = ['.js', '.css', '.py', '.ps1', '.bat', '.json', '.java'];
const ROOT_EXTS = ['.js', '.py', '.ps1', '.bat', '.html', '.json'];
const CLIP = 200;
const MAX_CHARS = 1.5 * 1024 * 1024;
const HEADER_RE = /^[ \t]*(?:\/\/|\/\*) \[分片→(\S+)\] (.+?)｜/;

const HELP = fs.readFileSync(__filename, 'utf8').split(/\r?\n/).slice(2, 11).map((l) => l.replace(/^\/\/ ?/, '')).join('\n');

function parseArgs(argv) {
  const opts = { mode: 'search', pattern: null, filters: [], ignoreCase: false, tests: false, docs: false, max: 60 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--outline' || a === '-o') opts.mode = 'outline';
    else if (a === '--map' || a === '-m') opts.mode = 'map';
    else if (a === '-h' || a === '--help') opts.mode = 'help';
    else if (a === '-i' || a === '--ignore-case') opts.ignoreCase = true;
    else if (a === '--tests') opts.tests = true;
    else if (a === '--docs') opts.docs = true;
    else if (a === '--max') { opts.max = parseInt(argv[++i], 10) || 60; }
    else if (a === '--') { for (const rest of argv.slice(i + 1)) pushPositional(opts, rest); break; }
    else if (a.startsWith('-') && a.length > 1) { console.error('未知选项: ' + a + '\n' + HELP); process.exit(2); }
    else pushPositional(opts, a);
  }
  return opts;
}

function pushPositional(opts, value) {
  if (opts.mode === 'search' && !opts.pattern) {
    opts.pattern = value; // 关键字原样保留：反斜杠属于正则转义
    return;
  }
  opts.filters.push(value.replace(/\\/g, '/').replace(/\/+$/, ''));
}

function listFiles(opts) {
  const exts = DIR_EXTS.concat(opts.docs ? ['.md'] : []);
  const dirs = SCAN_DIRS.concat(opts.tests ? ['tests'] : [], opts.docs ? ['docs'] : []);
  const files = [];
  const walk = (rel) => {
    let entries;
    try { entries = fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(r); continue; }
      if (!e.isFile() || !exts.includes(path.extname(e.name).toLowerCase())) continue;
      if ((SKIP_NAMES.has(r) || SKIP_NAMES.has(e.name)) && !opts.filters.includes(r) && !opts.filters.includes(e.name)) continue;
      files.push(r);
    }
  };
  for (const d of dirs) walk(d);
  for (const e of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!e.isFile() || !ROOT_EXTS.concat(opts.docs ? ['.md'] : []).includes(path.extname(e.name).toLowerCase())) continue;
    if (SKIP_NAMES.has(e.name) && !opts.filters.includes(e.name)) continue;
    files.push(e.name);
  }
  files.sort();
  return opts.filters.length ? files.filter((f) => opts.filters.some((x) => f.includes(x))) : files;
}

function clip(line) {
  const t = line.trim();
  return t.length > CLIP ? t.slice(0, CLIP) + ' …' : t;
}

function readLines(rel) {
  try {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    return text.length > MAX_CHARS ? null : text.split(/\r?\n/);
  } catch (e) { return null; }
}

function search(opts) {
  if (!opts.pattern) { console.error('缺少关键字\n' + HELP); process.exit(2); }
  const flags = opts.ignoreCase ? 'i' : '';
  let re;
  try { re = new RegExp(opts.pattern, flags); }
  catch (e) {
    re = new RegExp(opts.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
    console.log('（关键字含正则符号，已按字面量搜索）');
  }
  const files = listFiles(opts);
  const shown = [];
  const perFile = [];
  let total = 0;
  for (const f of files) {
    const lines = readLines(f);
    if (!lines) continue;
    let n = 0;
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      total++;
      n++;
      if (shown.length < opts.max) shown.push(f + ':' + (i + 1) + ': ' + clip(lines[i]));
    }
    if (n) perFile.push([f, n]);
  }
  for (const s of shown) console.log(s);
  if (!total) { console.log('无命中（可加 -i 忽略大小写，或 --tests 连测试一起搜）'); return; }
  perFile.sort((a, b) => b[1] - a[1]);
  console.log('—— 共 ' + total + ' 处 / ' + perFile.length + ' 个文件: ' + perFile.slice(0, 12).map((x) => x[0] + ' ' + x[1]).join(' · ') + (perFile.length > 12 ? ' · …' : ''));
  if (total > shown.length) console.log('（只显示前 ' + shown.length + ' 条；加路径过滤缩小范围，例如: node tools/search.js ' + opts.pattern + ' src/app/70）');
}

// ---------- --outline：方法 / 函数 / CSS 分节标题 ----------

const KEYWORDS = new Set('if for while switch catch function return else do try with typeof new delete void in of case await yield throw'.split(' '));
const RE_METHOD = /^(\s*)(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*\(([^()]*)\)\s*\{\s*$/;
const RE_FUNC = /^(\s*)(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/;
const RE_CLASS = /^(\s*)(?:QuizFeatures\.define\()?class\s+([A-Za-z_$][\w$]*)/;
const RE_ARROW = /^(\s*)(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/;
const RE_CSS_TITLE = /^\s*\/\*\s*[-=]{3,}\s*(.+?)\s*[-=]{3,}\s*\*\/\s*$/;
const OUTLINE_CAP = 90;

function outlineFile(rel, lines) {
  const css = rel.endsWith('.css');
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(\/\/|\/\*|\*)/.test(line)) {
      if (css) {
        const m = line.match(RE_CSS_TITLE);
        if (m && m[1].trim()) entries.push({ line: i + 1, indent: 0, label: m[1].trim().slice(0, 60) });
      }
      continue;
    }
    if (css) continue;
    let m = line.match(RE_FUNC);
    if (m && m[1].length <= 4) { entries.push({ line: i + 1, indent: m[1].length, label: 'function ' + m[2] + '()' }); continue; }
    m = line.match(RE_CLASS);
    if (m && m[1].length <= 4) { entries.push({ line: i + 1, indent: m[1].length, label: 'class ' + m[2] }); continue; }
    m = line.match(RE_ARROW);
    if (m && m[1].length <= 4) { entries.push({ line: i + 1, indent: m[1].length, label: m[2] + '() =>' }); continue; }
    m = line.match(RE_METHOD);
    if (m && m[1].length <= 4 && !KEYWORDS.has(m[2])) {
      entries.push({ line: i + 1, indent: m[1].length, label: m[2] + '(' + m[3].trim().slice(0, 28) + ')' });
    }
  }
  const out = [rel + ' · ' + lines.length + ' 行'];
  const shown = entries.slice(0, OUTLINE_CAP);
  shown.forEach((e, k) => {
    let end = lines.length;
    for (let j = k + 1; j < entries.length; j++) {
      if (entries[j].indent <= e.indent) { end = entries[j].line - 1; break; }
    }
    // 范围末尾不留空行，Read 时不多读
    while (end > e.line && !lines[end - 1].trim()) end--;
    const range = 'L' + e.line + (end > e.line ? '-' + end : '      ');
    out.push('  ' + range.padEnd(11) + ' '.repeat(e.indent) + e.label);
  });
  if (entries.length > shown.length) out.push('  … 另有 ' + (entries.length - shown.length) + ' 个，直接 Read 对应范围');
  return out;
}

function outline(opts) {
  if (!opts.filters.length) { console.error('--outline 需要一个文件名或目录前缀，例如: node tools/search.js --outline src/app/30_10\n' + HELP); process.exit(2); }
  const files = listFiles(opts).filter((f) => /\.(js|css)$/.test(f));
  if (!files.length) { console.log('没有匹配的文件'); return; }
  for (const f of files) {
    const lines = readLines(f);
    if (lines) console.log(outlineFile(f, lines).join('\n'));
  }
}

// ---------- --map：分片功能索引 ----------

function mapShards(opts) {
  for (const dir of SHARD_DIRS) {
    const out = [];
    let target = '';
    for (const f of listShardFiles(dir)) {
      const rel = dir + '/' + f;
      if (opts.filters.length && !opts.filters.some((x) => rel.includes(x))) continue;
      const lines = readLines(rel);
      if (!lines) continue;
      const idx = lines.findIndex((l) => HEADER_RE.test(l));
      const m = idx >= 0 ? lines[idx].match(HEADER_RE) : null;
      out.push(rel + ' (' + lines.length + ')  ' + (m ? m[2] : '（缺头注释）'));
      if (m && !target) target = m[1];
    }
    if (out.length) { console.log('## ' + dir + ' → ' + target); console.log(out.join('\n')); }
  }
}

function listShardFiles(dir) {
  try {
    return fs.readdirSync(path.join(ROOT, dir)).filter((f) => /^\d+_.*\.(js|css)$/.test(f)).sort();
  } catch (e) { return []; }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === 'help') { console.log(HELP); return; }
  if (opts.mode === 'outline') return outline(opts);
  if (opts.mode === 'map') return mapShards(opts);
  search(opts);
}

main();
