'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('Liquid Glass 混合光学引擎与苹果风格契约校验', async (t) => {
  const refineJs = fs.readFileSync(path.join(ROOT, 'ui_refine.js'), 'utf8');
  const refineCss = fs.readFileSync(path.join(ROOT, 'ui_refine.css'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

  await t.test('1. ui_refine.js 包含光学折射引擎与 Travel 流体滑块核心符号', () => {
    for (const sym of [
      'function detectLiquidGlassMode(',
      'function buildRefractionMapDataUrl(',
      'function ensureLiquidGlassFilters(',
      'function syncLiquidTravelPill(',
      'function initLiquidGlassEngine(',
      'getLiquidGlassMode:'
    ]) {
      assert(refineJs.includes(sym), `ui_refine.js 缺少核心符号: ${sym}`);
    }
  });

  await t.test('2. SVG backdrop-filter 折射必须严格限定在 data-lg-refract="svg" + data-style="apple" 下', () => {
    const urlBackdropMatches = [...refineCss.matchAll(/([^{}@]+)\{[^{}]*backdrop-filter\s*:[^;}]*url\(#lg-refract-/g)];
    assert(urlBackdropMatches.length >= 4, '应至少有 4 组 SVG 光学折射增强规则');
    for (const m of urlBackdropMatches) {
      const selectorGroup = m[1].trim();
      for (const sel of selectorGroup.split(',')) {
        assert(
          sel.includes('html[data-lg-refract="svg"]') && sel.includes('body[data-style="apple"]'),
          `SVG 折射规则必须同时限定 html[data-lg-refract="svg"] 与 body[data-style="apple"]，避免 Safari/其他风格失效: ${sel.trim()}`
        );
      }
    }
  });

  await t.test('3. 隐藏 SVG 滤镜容器禁止使用 display:none（防 Chromium 跳过滤镜解析）', () => {
    const m = refineCss.match(/\.lg-svg-defs\s*\{([^}]*)\}/);
    assert(m, 'ui_refine.css 缺少 .lg-svg-defs 样式定义');
    assert(!/display\s*:\s*none/i.test(m[1]), '.lg-svg-defs 不得使用 display: none');
  });

  await t.test('4. index.html 首屏内联脚本提前恢复 quiz_visual_style 避免闪白', () => {
    assert(indexHtml.includes("localStorage.getItem('quiz_visual_style')"), 'index.html 应在首屏脚本中读取 quiz_visual_style');
    assert(indexHtml.match(/data-style="apple"/g)?.length === 2, 'index.html 应在首屏脚本中提前写入 data-style');
  });

  await t.test('5. 液态玻璃具备完整 prefers-reduced-motion 降级规则', () => {
    assert(
      /@media\s*\(prefers-reduced-motion\s*:\s*reduce\)\s*\{[\s\S]*?\.lg-travel-pill/.test(refineCss),
      'ui_refine.css 缺少针对 .lg-travel-pill 的 prefers-reduced-motion 降级规则'
    );
  });
});
