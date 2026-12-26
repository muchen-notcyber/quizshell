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
    assert(styleCss.includes('.vocab-pill-badge,\n.zen-vocab-badge,\n.wrong-count-badge,\n.stats-trend-dot'), '嵌套数字徽标必须统一为自适应高度');
    assert(styleCss.includes('height: auto;\n  min-height: 18px;'), '嵌套数字徽标严禁写死 14px 高度');
    assert(styleCss.includes('.pill-group .pill-btn.active::after {\n  bottom: 2px;'), '顶部筛选胶囊下划线必须内嵌，杜绝 bottom:-6px 溢出');
  });

  await t.test('2. 右侧触控便捷控制台按钮自适应列宽，杜绝沉浸/窄横屏字体飞出胶囊', () => {
    assert(styleCss.includes('grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)) !important;'), 'companion-quick-nav 必须采用自适应最小列宽');
    assert(styleCss.includes('body.is-tablet-edition.is-immersive-mode .card-side-col'), '平板沉浸模式右栏必须设置最小保底宽度');
  });

  await t.test('3. 题头工具胶囊组允许换行，杜绝窄横屏冲出左栏边界', () => {
    assert(styleCss.includes('.question-header-zen .question-meta-right {\n  flex: 0 1 auto !important;\n  flex-wrap: wrap !important;'), '题头工具胶囊组必须允许优雅换行防冲出左栏');
  });

  await t.test('4. 平板竖屏/分屏恢复主栏与侧栏 100% 全宽且底栏胶囊防折行', () => {
    assert(styleCss.includes('@media (max-width: 799px), (max-width: 1023px) and (orientation: portrait)'), '平板竖屏/分屏必须有恢复全宽的媒体查询守卫');
    assert(styleCss.includes('@media (min-width: 421px) and (max-width: 799px)'), '平板竖屏/分屏底栏胶囊必须防文字竖排折行');
  });

  await t.test('5. 章节盲区徽标、手写工具条与一键斩题胶囊均自适应防溢出', () => {
    assert(styleCss.includes('.tree-chapter-blindspot-badge {\n  white-space: nowrap;\n  flex-shrink: 0;'), '盲区徽标必须防折行');
    assert(styleCss.includes('body.is-tablet-edition .desktop-only-group'), '平板版必须严格隐藏电脑端专属快捷键设置分组');
    assert(uiRefineCss.includes('height: auto;\n  min-height: 28px;'), 'ui_refine.css 一键斩题胶囊必须自适应高度');
    assert(!uiRefineCss.includes('height: 26px !important;\n    min-height: 26px !important;\n    line-height: 26px !important;'), 'ui_refine.css 分屏筛选胶囊严禁写死 26px 高度');
  });
});
