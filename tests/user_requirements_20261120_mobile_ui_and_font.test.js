const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('练习工具、题头布局及设置字号切换', async (t) => {
  const indexHtml = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g, '\n');
  const styleCss = fs.readFileSync(path.join(__dirname, '../style.css'), 'utf8').replace(/\r\n/g, '\n');
  const refineCss = fs.readFileSync(path.join(__dirname, '../ui_refine.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8').replace(/\r\n/g, '\n');

  await t.test('手机网页可在选项上双指放大', () => {
    const viewport = indexHtml.match(/<meta name="viewport" content="([^"]+)"/)?.[1];
    assert.ok(viewport);
    assert.doesNotMatch(viewport, /\b(?:maximum-scale|user-scalable)\b/);
    assert.match(refineCss, /\.option-item\s*\{[^}]*touch-action:\s*pan-y pinch-zoom\s*;/);
  });

  await t.test('1. 工具下拉菜单去掉：身临其境、导出精致卡片、首字提示', () => {
    const moreDropdownStart = indexHtml.indexOf('id="question-more-dropdown"');
    assert(moreDropdownStart !== -1, '必须包含 question-more-dropdown');
    const moreDropdownEnd = indexHtml.indexOf('</div>', moreDropdownStart);
    const dropdownHtml = indexHtml.substring(moreDropdownStart, moreDropdownEnd);

    assert(!dropdownHtml.includes('id="toggle-immersive-dropdown-btn"'), '工具菜单中不得包含身临其境按钮');
    assert(!dropdownHtml.includes('id="question-card-export-btn"'), '工具菜单中不得包含导出精致卡片按钮');
    assert(!dropdownHtml.includes('id="toggle-recite-cloze-btn"'), '工具菜单中不得包含首字提示按钮');
    assert(!dropdownHtml.includes('身临其境:'), '工具菜单中不得包含身临其境文案');
    assert(!dropdownHtml.includes('导出精致卡片'), '工具菜单中不得包含导出精致卡片文案');
    assert(!dropdownHtml.includes('首字提示:'), '工具菜单中不得包含首字提示文案');
  });

  await t.test('2. 界面上去除首字提示、身临其境与导出卡片', () => {
    // 背题横幅中不得包含首字提示
    assert(!appJs.includes("id=\"recite-cloze-btn\""), '背题模式横幅中不得残留 recite-cloze-btn 按钮');
    assert(!appJs.includes("<span>首字提示</span>"), '背题模式横幅中不得残留首字提示文案');

    // 手机端隐藏身临其境与错题卡导出按钮
    assert(styleCss.includes('#toggle-immersive-btn,\n  #export-mistake-card-btn {\n    display: none !important;'), '手机端必须隐藏 toggle-immersive-btn 与 export-mistake-card-btn');
  });

  await t.test('3. 工具放在筛选胶囊右侧，题干上方移除做错次数', () => {
    const favIdx = indexHtml.indexOf('id="question-fav-btn"');
    const reciteIdx = indexHtml.indexOf('id="toggle-recite-btn"');
    const moreIdx = indexHtml.indexOf('id="practice-more"');
    const favoriteFilterIdx = indexHtml.indexOf('id="filter-favorite"');
    const progressIdx = indexHtml.indexOf('id="compact-progress-text"');

    assert(favIdx !== -1, '必须包含收藏按钮');
    assert(reciteIdx !== -1, '必须包含背题按钮');
    assert(moreIdx !== -1, '必须包含工具气泡容器');

    assert(favIdx < reciteIdx, '收藏胶囊必须位于背题胶囊左侧');
    assert(favoriteFilterIdx !== -1 && favoriteFilterIdx < moreIdx && moreIdx < progressIdx, '工具必须位于顶部练习筛选按钮右侧');
    assert(!indexHtml.includes('id="wrong-count-tag"'), '题干上方不再单独显示本题做错次数');
    assert(indexHtml.includes('id="wrong-count-pills"'), '错题做错频次筛选仍可用');
  });

  await t.test('4. 设置里面字体大小四档数值与 app.js 完全统一且支持容错切换', () => {
    // 检查 index.html 按钮数值
    assert(indexHtml.includes('data-content-font="0.88" data-analysis-font="0.88"'), '小字号数值应为 0.88');
    assert(indexHtml.includes('data-content-font="1.15" data-analysis-font="1.15"'), '标准字号数值应为 1.15');
    assert(indexHtml.includes('data-content-font="1.55" data-analysis-font="1.55"'), '大字号数值应为 1.55');
    assert(indexHtml.includes('data-content-font="2.05" data-analysis-font="2.05"'), '特大字号数值应为 2.05');

    // 检查文案百分比
    assert(indexHtml.includes('>88%<'), '小字号文案应为 88%');
    assert(indexHtml.includes('>115%<'), '标准字号文案应为 115%');
    assert(indexHtml.includes('>155%<'), '大字号文案应为 155%');
    assert(indexHtml.includes('>205%<'), '特大字号文案应为 205%');

    // 检查 app.js 独立滑块与统一档位同步
    assert(appJs.includes('setSingleFontScale(target, scale, save = true)'), '必须支持题目/选项/解析三路独立调节');
    assert(appJs.includes('const isMatch = Math.abs(scale - q) < 0.02;'), 'syncContentFontButtons 需精确同步预设按钮 active 状态');
    assert(appJs.includes('openSettingsDrawer() {\n    // 打开时刷新离线音色面板（引擎就绪/下载状态可能已变化）、字号与主题分段选中态\n    this.initSherpaVoiceUI();\n    this.updateThemeButton();\n    this.updateOrientationButton();\n    this.syncContentFontButtons();'), 'openSettingsDrawer 必须在打开时同步字号滑块与按钮状态');
  });
});
