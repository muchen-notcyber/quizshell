// tests/desktop_fullscreen_fill_and_zen_font.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('电脑端布局、背题视图与字号设置', async (t) => {
  const rootDir = path.join(__dirname, '..');
  const styleCss = fs.readFileSync(path.join(rootDir, 'style.css'), 'utf8').replace(/\r\n/g, '\n');
  const appJs = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');

  await t.test('1. 宽屏答题未出解析左栏 78% 压倒性铺满，出解析保持 78% 稳定宽视野', () => {
    assert(/flex:\s*3\.8 1 78%\s*!important;\s*width:\s*78%\s*!important/.test(styleCss), '未出解析时左栏占 78%');
    assert(/\.question-card:has\(\.analysis-panel\.show\) \.card-main-col\s*\{\s*flex:\s*3\.8 1 78%\s*!important;\s*width:\s*78%\s*!important/.test(styleCss), '出解析时左栏稳定保持 78%');
  });

  await t.test('2. 宽屏布局仍有满幅和撑满视口的默认尺寸', () => {
    assert(/max-width:\s*min\(98vw,\s*2400px\)\s*!important/.test(styleCss), '容器最大宽放宽至 2400px');
    assert(/--practice-full-card-min-height:\s*calc\(100vh - 110px\)\s*[;}]/.test(styleCss), '常规卡片最小高度撑满视口');
    assert(/min-height:\s*var\(--practice-full-card-min-height\)\s*!important/.test(styleCss), '样式可覆盖常规卡片最小高度');
  });

  await t.test('3. 身临其境模式将整个宽度交给答题区', () => {
    assert.match(styleCss, /body\.is-immersive-mode \.card-main-col\s*\{[^}]*width:\s*100%\s*!important/);
    assert.match(styleCss, /body\.is-immersive-mode #practice-main\s*\{[^}]*max-width:\s*none\s*!important/);
    assert.match(styleCss, /body\.is-immersive-mode \.card-side-col\s*\{[^}]*display:\s*none\s*!important/);
    assert.match(styleCss, /body\.is-immersive-mode #card-container\.question-card\s*\{[^}]*--practice-full-card-min-height:\s*calc\(100dvh - var\(--dock-h\) - var\(--safe-top\) - var\(--safe-bottom\)\)/);
  });

  await t.test('4. 背题视图已移除 Zen 极简入口和样式', () => {
    assert.doesNotMatch(html + appJs + styleCss, /recite-zen|quiz_recite_zen|Zen 极简/);
    assert.match(html, /id="toggle-recite-btn"/);
  });

  await t.test('5. 四档字体跃迁梯度 (0.88 / 1.15 / 1.55 / 2.05) 肉眼跳跃分明', () => {
    assert(appJs.includes('0.88'), '小字 0.88');
    assert(appJs.includes('1.15'), '标准 1.15');
    assert(appJs.includes('1.55'), '大字 1.55');
    assert(appJs.includes('2.05'), '特大 2.05');
  });
});
