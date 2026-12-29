const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('界面重叠与深层布局 Bug 专项回归测试', async (t) => {
  const rootDir = path.join(__dirname, '..');
  const appJs = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8');
  const styleCss = fs.readFileSync(path.join(rootDir, 'style.css'), 'utf8').replace(/\r\n/g, '\n');

  await t.test('1. 顶栏二级行防重叠排版验证 (消除胶囊与已答进度叠印穿透)', () => {
    // 手机端规则必须包含对 header-sub-row、pill-group 与 compact-progress-tag 的约束
    assert(/\.header-sub-row\s*\{\s*display:\s*flex\s*!important/.test(styleCss), '手机端 header-sub-row 需声明弹性排版');
    assert(/\.pill-group\s*\{\s*flex:\s*0 1 auto\s*[;}]/.test(styleCss), 'pill-group 需紧凑弹性自适应且不拉宽留白');
    assert(/\.compact-progress-tag\s*\{\s*flex:\s*0 0 auto\s*!important/.test(styleCss), 'compact-progress-tag 需固定防挤压');
  });

  await t.test('2. 手机端题头左侧元信息防挤压保护 (杜绝 24px 垂直细柱畸变)', () => {
    assert(/\.question-meta-left\s*\{\s*display:\s*flex\s*!important/.test(styleCss), 'question-meta-left 需声明 flex');
    assert(/min-width:\s*130px\s*!important/.test(styleCss), 'question-meta-left 必须设置保底宽度防止被右侧挤爆');
  });

  await t.test('3. 底部主控制台 bottom-dock-wrap 作用域验证 (杜绝全局顶层误杀)', () => {
    // 跟踪 CSS 大括号深度，确保没有在最外层（无媒体查询且无 body.is-tablet-edition 限定）无条件隐藏 bottom-dock-wrap
    const lines = styleCss.split('\n');
    let depth = 0;
    let hasTopLevelGlobalKill = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (depth === 0 && /^\.bottom-dock-wrap\s*\{/.test(line.trim())) {
        let nextBlock = lines.slice(i, i + 5).join('\n');
        if (/display:\s*none\s*!important/.test(nextBlock)) {
          hasTopLevelGlobalKill = true;
          break;
        }
      }
      depth += (line.match(/{/g) || []).length;
      depth -= (line.match(/}/g) || []).length;
    }
    assert.strictEqual(hasTopLevelGlobalKill, false, '严禁在 CSS 最外层无条件隐藏 .bottom-dock-wrap');
    assert.match(styleCss, /body\.is-tablet-edition:not\(\[data-desktop-layout\]\):not\(\[data-custom-dock\]\) \.bottom-dock-wrap\s*\{\s*display:\s*none\s*!important/,
      '旧版未启用统一布局的平板隐藏主底栏；启用统一布局或自定义底栏后显示主底栏');
  });

  await t.test('4. CSS 媒体查询语法合规性检查 (杜绝选择器与 @media 混写)', () => {
    assert(!/,\s*@media/i.test(styleCss), 'CSS 中严禁出现选择器与 @media 逗号混写错误');
  });

  await t.test('5. 极速连刷模式 (Speed Run) 状态持久化与初始化同步', () => {
    assert(!appJs.includes('isSpeedRunMode') && !appJs.includes('initSpeedRunUI'), '已下线连刷不再读取历史开关');
  });
});
