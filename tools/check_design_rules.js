#!/usr/bin/env node
// ==========================================================================
// 刷题壳 · 确定性前端审美与设计规范审计脚本 (check_design_rules.js)
// --------------------------------------------------------------------------
// 借鉴 Impeccable 零 Token 确定性审计思想，作为 npm test 的常驻门禁：
//   1. DESIGN.md 设计契约存在且核心 9 章节完备，主色与 style.css 一致；
//   2. CSS @layer 分层声明完好、大括号完全平衡；
//   3. !important 总量只减不增（相对当前历史基线）；
//   4. transition: all 总量只减不增（Phase 2 清零后锁定为 0）；
//   5. prefers-reduced-motion 降级兜底存在；
//   6. 核心动效令牌完整存在。
//
// 用法: node tools/check_design_rules.js [--json]
// ==========================================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

// 历史防回归基线：后续重构可以下调，但绝不允许反弹超标
const BASELINES = {
  maxImportantCount: 178,
  maxTransitionAllCount: 0,
  minReducedMotionBlocks: 4,
  maxUndefinedCssVars: 0,
  maxTinyFontSizeCount: 95
};

const REQUIRED_DESIGN_SECTIONS = [
  '## 1. 视觉主题与氛围',
  '## 2. 色彩系统与语义角色',
  '## 3. 排版规范与三档字号铁律',
  '## 4. 组件造型与交互状态',
  '## 5. 空间节奏与布局原则',
  '## 6. 纵深层次与动效手感',
  '## 7. Do\'s and Don\'ts',
  '## 8. 响应式与跨端安全区',
  '## 9. Agent 修改 UI 速查清单'
];

const REQUIRED_STYLE_TOKENS = [
  '--font-sans:',
  '--font-num:',
  '--ease-out:',
  '--ease-io:',
  '--dur-fast:',
  '--dur-base:',
  '--dur-slow:',
  '--spring-bounce:',
  '--bg:',
  '--surface:',
  '--ink:',
  '--primary:',
  '--success:',
  '--error:'
];

/**
 * 去除 CSS 注释，避免注释内的示例触发误报。
 *
 * 参数:
 *   css: 原始 CSS 字符串
 * 返回:
 *   移除块级注释后的 CSS 文本（保留行数不变）
 */
function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

/**
 * 校验 CSS 文本中的花括号是否严格平衡。
 *
 * 参数:
 *   css: 已去注释的 CSS 字符串
 * 返回:
 *   包含 balanced、depth 与 firstNegativeLine 的诊断对象
 */
function checkBraceBalance(css) {
  let depth = 0;
  let line = 1;
  let firstNegativeLine = -1;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === '\n') line++;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inDouble && ch === '\'') {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth < 0 && firstNegativeLine === -1) firstNegativeLine = line;
    }
  }
  return {
    balanced: depth === 0 && firstNegativeLine === -1,
    depth,
    firstNegativeLine
  };
}

/**
 * 扫描单个 CSS 文件并返回审美与结构指标。
 *
 * 参数:
 *   relPath: 相对于仓库根目录的文件路径
 * 返回:
 *   该文件的各项确定性指标统计对象
 */
function inspectCssFile(relPath) {
  const full = path.join(ROOT, relPath);
  const raw = fs.readFileSync(full, 'utf8');
  const clean = stripCssComments(raw);
  const firstLine = (raw.split(/\r?\n/, 1)[0] || '').trim();

  const importantMatches = clean.match(/!important\b/g) || [];
  const transitionAllMatches = clean.match(/transition\s*:\s*all\b/gi) || [];
  const reducedMotionMatches = clean.match(/prefers-reduced-motion\s*:\s*reduce/gi) || [];
  const brace = checkBraceBalance(clean);

  return {
    file: relPath,
    hasLayerHeader: /^@layer\s+base,\s*components,\s*layout,\s*refine,\s*utilities;/.test(firstLine),
    importantCount: importantMatches.length,
    transitionAllCount: transitionAllMatches.length,
    reducedMotionCount: reducedMotionMatches.length,
    brace
  };
}

/**
 * 执行完整设计规范与静态审美审计。
 *
 * 参数:
 *   options: 可选配置对象（支持自定义基线覆盖用于测试）
 * 返回:
 *   审计报告对象（包含 ok、errors、warnings、metrics）
 */
function runDesignAudit(options = {}) {
  const baselines = Object.assign({}, BASELINES, options.baselines || {});
  const errors = [];
  const warnings = [];

  // 1. 校验 DESIGN.md 存在与章节完整
  const designMdPath = path.join(ROOT, 'DESIGN.md');
  let designMd = '';
  if (!fs.existsSync(designMdPath)) {
    errors.push('缺少根目录 DESIGN.md 设计契约文件');
  } else {
    designMd = fs.readFileSync(designMdPath, 'utf8');
    if (!designMd.startsWith('---\n') && !designMd.startsWith('---\r\n')) {
      errors.push('DESIGN.md 缺少顶部 YAML Front Matter 令牌区');
    }
    for (const heading of REQUIRED_DESIGN_SECTIONS) {
      if (!designMd.includes(heading)) {
        errors.push(`DESIGN.md 缺少必要章节: ${heading}`);
      }
    }
  }

  // 2. 校验主样式与精修层样式
  const styleMetrics = inspectCssFile('style.css');
  const refineMetrics = inspectCssFile('ui_refine.css');
  const styleRaw = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');

  for (const m of [styleMetrics, refineMetrics]) {
    if (!m.hasLayerHeader) {
      errors.push(`${m.file} 首行缺少标准 @layer 顺序声明`);
    }
    if (!m.brace.balanced) {
      errors.push(`${m.file} 花括号不平衡 (depth=${m.brace.depth}, firstNegativeLine=${m.brace.firstNegativeLine})`);
    }
  }

  // 3. 校验核心设计令牌未缺失
  for (const token of REQUIRED_STYLE_TOKENS) {
    if (!styleRaw.includes(token)) {
      errors.push(`style.css 缺少核心设计令牌: ${token}`);
    }
  }

  // 4. 校验 DESIGN.md 与 style.css 的明暗主题关键色保持单一事实源一致
  const themeAnchors = [
    { label: '日间玻璃底色', hex: '#cfe5ff' },
    { label: '日间主色', hex: '#2563c7' },
    { label: '日间背景', hex: '#f4f8fd' },
    { label: '日间边框', hex: '#dce7f6' },
    { label: '日间选项字母键', hex: '#eef4fc' },
    { label: '夜间主色', hex: '#4f94f9' },
    { label: '夜间背景', hex: '#0b1322' }
  ];
  if (designMd) {
    for (const anchor of themeAnchors) {
      const inDesign = designMd.toLowerCase().includes(anchor.hex);
      const inStyle = styleRaw.toLowerCase().includes(anchor.hex);
      if (!inDesign || !inStyle) {
        errors.push(`主题色单一事实源漂移 (${anchor.label} ${anchor.hex}): DESIGN.md=${inDesign}, style.css=${inStyle}`);
      }
    }
  }

  // 5. 防回归量化门禁
  const totalImportant = styleMetrics.importantCount + refineMetrics.importantCount;
  const totalTransitionAll = styleMetrics.transitionAllCount + refineMetrics.transitionAllCount;
  const totalReducedMotion = styleMetrics.reducedMotionCount + refineMetrics.reducedMotionCount;

  // 6. 校验未定义且无回退值的 CSS 自定义变量引用，以及极小字号 (<11px) 防回归
  const refineRaw = fs.readFileSync(path.join(ROOT, 'ui_refine.css'), 'utf8');
  const opticalAnchors = ['#2563c7', '#63a4ff', '#4f94f9', '#82bcff'];
  for (const hex of opticalAnchors) {
    if (!refineRaw.toLowerCase().includes(hex) || !designMd.toLowerCase().includes(hex)) {
      errors.push('交互光学色板与 DESIGN.md 漂移: ' + hex);
    }
  }
  for (const token of ['accent', 'chroma', 'rim', 'tint', 'glow', 'pane']) {
    if (!refineRaw.includes('--optic-' + token + ':')) errors.push('缺少交互光学令牌: ' + token);
  }
  const combinedClean = stripCssComments(styleRaw) + '\n' + stripCssComments(refineRaw);
  const definedVars = new Set();
  for (const m of combinedClean.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
    definedVars.add(m[1]);
  }
  const undefinedVars = new Set();
  for (const m of combinedClean.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(,|\))/g)) {
    const varName = m[1];
    const hasFallback = m[2] === ',';
    if (!definedVars.has(varName) && !hasFallback) {
      undefinedVars.add(varName);
    }
  }
  const tinyFontMatches = [...combinedClean.matchAll(/font-size\s*:\s*([0-9.]+)(px|rem)\b/gi)].filter((m) => {
    const val = parseFloat(m[1]);
    const px = m[2].toLowerCase() === 'rem' ? val * 16 : val;
    return px > 0 && px < 11;
  });

  // 7. 校验 index.html SVG Sprite 全部遵守 Lucide 24x24 网格标准
  const indexHtmlPath = path.join(ROOT, 'index.html');
  let nonStandardSymbols = [];
  if (fs.existsSync(indexHtmlPath)) {
    const htmlRaw = fs.readFileSync(indexHtmlPath, 'utf8');
    const symbolTags = htmlRaw.match(/<symbol\b[^>]*>/gi) || [];
    nonStandardSymbols = symbolTags.filter((tag) => !/viewBox="0 0 24 24"/i.test(tag));
    if (nonStandardSymbols.length > 0) {
      errors.push(`index.html 存在非 24×24 标准网格的 SVG symbol (${nonStandardSymbols.length} 处)`);
    }
  }

  if (totalImportant > baselines.maxImportantCount) {
    errors.push(`!important 数量超出基线: 当前 ${totalImportant} > 基线 ${baselines.maxImportantCount} (style.css=${styleMetrics.importantCount}, ui_refine.css=${refineMetrics.importantCount})`);
  }
  if (totalTransitionAll > baselines.maxTransitionAllCount) {
    errors.push(`transition: all 数量超出基线: 当前 ${totalTransitionAll} > 基线 ${baselines.maxTransitionAllCount}`);
  }
  if (totalReducedMotion < baselines.minReducedMotionBlocks) {
    errors.push(`prefers-reduced-motion 兜底块数量不足: 当前 ${totalReducedMotion} < 最低要求 ${baselines.minReducedMotionBlocks}`);
  }
  if (undefinedVars.size > baselines.maxUndefinedCssVars) {
    errors.push(`存在未定义且无回退值的 CSS 变量引用: ${[...undefinedVars].join(', ')}`);
  }
  if (tinyFontMatches.length > baselines.maxTinyFontSizeCount) {
    errors.push(`极小字号 (<11px) 数量超出基线: 当前 ${tinyFontMatches.length} > 基线 ${baselines.maxTinyFontSizeCount}`);
  }

  if (totalTransitionAll > 0) {
    warnings.push(`存在 ${totalTransitionAll} 处 transition: all，建议替换为精确属性（transform / opacity）`);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    metrics: {
      totalImportant,
      styleImportant: styleMetrics.importantCount,
      refineImportant: refineMetrics.importantCount,
      totalTransitionAll,
      totalReducedMotion,
      undefinedCssVars: [...undefinedVars],
      tinyFontSizeCount: tinyFontMatches.length,
      nonStandardSymbolCount: nonStandardSymbols.length,
      baselines
    }
  };
}

if (require.main === module) {
  const asJson = process.argv.includes('--json');
  const report = runDesignAudit();
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const m = report.metrics;
    console.log('=== QuizShell 设计规范与静态审美审计 ===');
    console.log(`!important: ${m.totalImportant}/${m.baselines.maxImportantCount} (style.css=${m.styleImportant}, ui_refine.css=${m.refineImportant})`);
    console.log(`transition: all: ${m.totalTransitionAll}/${m.baselines.maxTransitionAllCount}`);
    console.log(`prefers-reduced-motion: ${m.totalReducedMotion} (min ${m.baselines.minReducedMotionBlocks})`);
    console.log(`undefined CSS vars (no fallback): ${m.undefinedCssVars.length}/${m.baselines.maxUndefinedCssVars}`);
    console.log(`tiny font-size (<11px): ${m.tinyFontSizeCount}/${m.baselines.maxTinyFontSizeCount}`);
    console.log(`non-24x24 SVG symbols: ${m.nonStandardSymbolCount}`);
    if (report.warnings.length > 0) {
      for (const w of report.warnings) console.log(`  ⚠ ${w}`);
    }
    if (report.errors.length > 0) {
      for (const e of report.errors) console.error(`  ❌ ${e}`);
      process.exit(1);
    }
    console.log('✅ 设计规范与静态审美审计全部通过');
  }
}

module.exports = { runDesignAudit, inspectCssFile, checkBraceBalance, BASELINES };
