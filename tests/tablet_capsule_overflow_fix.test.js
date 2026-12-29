// tests/tablet_capsule_overflow_fix.test.js
// 平板端全站胶囊防字体溢出 / 截断 / 竖排折行 & 竖屏宽幅专项回归测试
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('平板端胶囊字体防溢出与竖屏布局专项回归测试', async (t) => {
  const rootDir = path.join(__dirname, '..');
  const styleCss = fs.readFileSync(path.join(rootDir, 'style.css'), 'utf8').replace(/\r\n/g, '\n');
  const uiRefineCss = fs.readFileSync(path.join(rootDir, 'ui_refine.css'), 'utf8').replace(/\r\n/g, '\n');

  await t.test('1. 顶部筛选胶囊与嵌套徽标废弃固定死高，消除上下溢出与下划线外溢', () => {
    assert(/\.vocab-pill-badge,\s*\.zen-vocab-badge,\s*\.wrong-count-badge,\s*\.stats-trend-dot/.test(styleCss), '嵌套数字徽标必须统一为自适应高度');
    assert(/height:\s*auto;\s*min-height:\s*18px\s*[;}]/.test(styleCss), '嵌套数字徽标严禁写死 14px 高度');
    assert(/\.pill-group \.pill-btn\.active::after\s*\{\s*bottom:\s*2px\s*[;}]/.test(styleCss), '顶部筛选胶囊下划线必须内嵌，杜绝 bottom:-6px 溢出');
  });

  await t.test('2. 右侧触控便捷控制台按钮自适应列宽，杜绝沉浸/窄横屏字体飞出胶囊', () => {
    assert(/grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(96px,\s*1fr\)\)\s*!important/.test(styleCss), 'companion-quick-nav 必须采用自适应最小列宽');
    assert(styleCss.includes('body.is-tablet-edition.is-immersive-mode .card-side-col'), '平板沉浸模式右栏必须设置最小保底宽度');
  });

  await t.test('3. 题头工具胶囊组允许换行，杜绝窄横屏冲出左栏边界', () => {
    assert(/\.question-header-zen \.question-meta-right\s*\{\s*flex:\s*0 1 auto\s*!important;\s*flex-wrap:\s*wrap\s*!important/.test(styleCss), '题头工具胶囊组必须允许优雅换行防冲出左栏');
  });

  await t.test('4. 平板竖屏/分屏恢复主栏与侧栏 100% 全宽且底栏胶囊防折行', () => {
    assert(/@media\s*\(max-width:\s*799px\),\s*\(max-width:\s*1023px\)\s*and\s*\(orientation:\s*portrait\)/.test(styleCss), '平板竖屏/分屏必须有恢复全宽的媒体查询守卫');
    assert(/@media\s*\(min-width:\s*421px\)\s*and\s*\(max-width:\s*799px\)/.test(styleCss), '平板竖屏/分屏底栏胶囊必须防文字竖排折行');
  });

  await t.test('5. 章节盲区徽标、手写工具条与一键斩题胶囊均自适应防溢出', () => {
    assert(/\.tree-chapter-blindspot-badge\s*\{\s*white-space:\s*nowrap;\s*flex-shrink:\s*0\s*[;}]/.test(styleCss), '盲区徽标必须防折行');
    assert(styleCss.includes('body.is-tablet-edition .desktop-only-group'), '平板版必须严格隐藏电脑端专属快捷键设置分组');
    assert(/height:\s*auto;\s*min-height:\s*28px\s*[;}]/.test(uiRefineCss), 'ui_refine.css 一键斩题胶囊必须自适应高度');
    assert(!/height:\s*26px\s*!important;\s*min-height:\s*26px\s*!important;\s*line-height:\s*26px\s*!important/.test(uiRefineCss), 'ui_refine.css 分屏筛选胶囊严禁写死 26px 高度');
  });
});
