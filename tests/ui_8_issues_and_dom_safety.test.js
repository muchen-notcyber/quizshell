const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('8条UI与体验改进专项回归测试', async (t) => {
  const rootDir = path.join(__dirname, '..');
  const appJs = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8');
  const styleCss = fs.readFileSync(path.join(rootDir, 'style.css'), 'utf8').replace(/\r\n/g, '\n');

  await t.test('1. DOM 未判空直接链式调用排查 (防空指针异常)', () => {
    const lines = appJs.split('\n');
    const risky = [];
    lines.forEach((line, idx) => {
      if (/(?:document\.(?:getElementById|querySelector)\([^)]+\))\.[a-zA-Z]/.test(line)) {
        if (!line.includes('?.') && !line.trim().startsWith('//')) {
          risky.push({ line: idx + 1, code: line.trim() });
        }
      }
    });
    assert.strictEqual(risky.length, 0, `发现潜在未判空链式调用: ${JSON.stringify(risky)}`);
  });

  await t.test('2. 题干左侧竖线视觉权重优化 (消除长题干引用块框感)', () => {
    // 质感层中 ::before 不应无节制全高贯穿 (top: 5px; bottom: 5px)
    assert(!/bottom:\s*5px;\s*width:\s*3px;\s*border-radius:\s*999px/.test(styleCss), '质感层题干竖线不应纵向贯穿全高');
    // 手机端已彻底去除左侧贯穿条
    assert(/\.question-title::before\s*\{\s*display:\s*none\s*!important/.test(styleCss), '手机端题干应隐藏 ::before 竖线');
  });

  await t.test('3. 手机端选项底色与卡片层次优化', () => {
    assert(/background:\s*var\(--surface\)\s*!important/.test(styleCss), '手机端选项应采用分明底色拉开层次');
    assert(/box-shadow:\s*0 2px 6px rgba\(0,\s*0,\s*0,\s*0?\.04\)/.test(styleCss), '手机端选项应具备轻量投影增强立体感');
  });

  await t.test('4. 手机端 corner-dock 与 bottom-dock 重叠消除', () => {
    assert(/\.corner-dock-ctrl\s*\{\s*display:\s*none\s*!important/.test(styleCss), '手机端应隐藏 corner-dock-ctrl 避免与底部控制台重叠');
  });

  await t.test('5. 手机端题头工具栏降噪 (单行不折行)', () => {
    assert(!styleCss.includes('#question-ink-btn'), '已下线手写入口不保留样式');
  });

  await t.test('6. 解析区展开后增加明确结束感与分隔', () => {
    assert(styleCss.includes('.analysis-panel.show::after'), '解析面板底部应有视觉终结符与分隔线');
  });

  await t.test('7. 切题自动瞬时回顶 (全容器全链路覆盖)', () => {
    assert(appJs.includes("behavior: 'instant'"), '切题回顶必须使用 instant 避免与滑入动效冲突');
    assert(appJs.includes('document.scrollingElement.scrollTop = 0'), '回顶必须覆盖 document.scrollingElement');
    assert(appJs.includes("container.scrollTo({ top: 0, left: 0, behavior: 'instant' })"), '回顶必须覆盖 .container');
  });

  await t.test('8. 答题卡瓦片题目预览与 hover 全模式覆盖', () => {
    assert(appJs.includes('data-preview='), '答题卡瓦片必须注入 data-preview 属性');
    assert(appJs.includes('_tileHoverTimer'), '瓦片 hover 预览需具备防抖机制并全模式覆盖');
  });
});
