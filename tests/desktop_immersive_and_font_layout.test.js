// tests/desktop_immersive_and_font_layout.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('电脑端身临其境全屏沉浸与大字铺满专项测试', async (t) => {
  const rootDir = path.join(__dirname, '..');
  const styleCss = fs.readFileSync(path.join(rootDir, 'style.css'), 'utf8').replace(/\r\n/g, '\n');
  const appJs = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const indexHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8').replace(/\r\n/g, '\n');

  await t.test('1. 顶栏去横条与无缝透气背景', () => {
    assert(/\.app-header\s*\{\s*background:\s*transparent\s*!important;\s*backdrop-filter:\s*none\s*!important;\s*-webkit-backdrop-filter:\s*none\s*!important;\s*border-bottom:\s*none\s*!important;\s*box-shadow:\s*none\s*!important/.test(styleCss), '大屏下顶栏必须完全透明且无下边框与阴影，消除硬横条');
  });

  await t.test('2. 身临其境全屏沉浸模式与 F11 快捷键', () => {
    assert(appJs.includes('toggleImmersiveMode('), '必须具备身临其境切换方法 toggleImmersiveMode');
    assert(appJs.includes("id: 'toggle_immersive'") && appJs.includes("defaultKey: 'F11'") && appJs.includes("this.matchShortcut(e, 'toggle_immersive')"), '必须支持键盘 F11 触发身临其境全屏沉浸');
    assert(indexHtml.includes('id="toggle-immersive-btn"'), '顶栏必须具备身临其境入口按钮');
    assert(styleCss.includes('body.is-immersive-mode'), '必须包含身临其境专属沉浸样式');
  });

  await t.test('3. 左栏黄金宽度占比提升与大屏容器扩展 (解决左侧空余与铺满)', () => {
    assert(/flex:\s*3\.8 1 78%\s*!important;\s*width:\s*78%\s*!important/.test(styleCss), '大屏下左侧答题区未出解析时必须提升至 78% 黄金视野占比，彻底铺满');
    assert(/max-width:\s*none\s*!important/.test(styleCss), '大屏下刷题容器宽度必须扩展至 2400px 满幅，消除两侧巨大空白');
    assert(/\.question-card:has\(\.analysis-panel\.show\) \.card-main-col\s*\{\s*flex:\s*3\.8 1 78%\s*!important;\s*width:\s*78%\s*!important/.test(styleCss), '出解析时左栏稳定保持 78% 宽视野比例');
  });

  await t.test('4. 题目大字号与饱满排版 (解决字小与纵向空余问题)', () => {
    assert(/font-size:\s*calc\(1\.72rem \* var\(--question-font-scale,\s*1\.15\)\)\s*!important/.test(styleCss), '题干字号必须大幅提升至 1.72rem 基础大字');
    assert(/font-size:\s*calc\(1\.28rem \* var\(--option-font-scale,\s*1\.15\)\)\s*!important/.test(styleCss), '选项文本字号必须大幅提升至 1.28rem 饱满易读');
    assert(/min-height:\s*calc\(78px \* var\(--option-font-scale,\s*1\.15\)\)\s*!important/.test(styleCss), '选项卡片高度必须随字号联动加厚至 78px 以上');
  });

  await t.test('5. 字体四档位对比度显著拉大与全局联动 (解决变换不明显)', () => {
    assert(appJs.includes('{ value: 0.88, label: \'小\', desc: \'88%·紧凑精简\' }'), '包含小字档位 0.88');
    assert(appJs.includes('{ value: 1.15, label: \'标准\', desc: \'115%·舒适饱满\' }'), '包含标准字号 1.15');
    assert(appJs.includes('{ value: 1.55, label: \'大\', desc: \'155%·清晰充盈\' }'), '包含大字号 1.55 (跨度显著拉大)');
    assert(appJs.includes('{ value: 2.05, label: \'特大\', desc: \'205%·超大护眼\' }'), '包含特大字号 2.05 (大幅跃升超大)');
    assert(appJs.includes('el.style.fontSize = \'\';'), 'fitQuestionFontSize 必须清空内联死值，交由 CSS 变量全权联动控制');
  });
});
