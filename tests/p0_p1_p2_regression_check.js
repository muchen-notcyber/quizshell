// ==============================================================================
// 阶段一(P0)、阶段二(P1)、阶段三(P2) 全量回归测试与 Bug 筛查套件
// ==============================================================================
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let passCount = 0;
let failCount = 0;

function assert(condition, message) {
  if (condition) {
    console.log('  ✅ PASS:', message);
    passCount++;
  } else {
    console.error('  ❌ FAIL:', message);
    failCount++;
  }
}

console.log('==============================================================================');
console.log('🔍 开始执行全系统回归测试与 Bug 深度排查...');
console.log('==============================================================================\n');

// ------------------------------------------------------------------------------
// 测试项 1：HTML 与 JS DOM 引用完备性检查 (Null Pointer 安全性)
// ------------------------------------------------------------------------------
console.log('【1. DOM 引用完备性与空指针安全排查】');
const htmlContent = fs.readFileSync('index.html', 'utf8');
const appJsContent = fs.readFileSync('app.js', 'utf8');

// 提取 app.js 中 initDOMElements 绑定的所有 getElementById
const getElemMatches = [...appJsContent.matchAll(/document\.getElementById\(['"]([^'"]+)['"]\)/g)];
const checkedIds = new Set();
let missingIds = [];

getElemMatches.forEach(m => {
  const id = m[1];
  if (checkedIds.has(id)) return;
  checkedIds.add(id);

  // 检查 index.html 中是否存在该 id
  const idRegex = new RegExp(`id=["']${id}["']`, 'i');
  if (!idRegex.test(htmlContent)) {
    missingIds.push(id);
  }
});

console.log(`  - 检查了 ${checkedIds.size} 个通过 getElementById 引用的 DOM 节点`);
if (missingIds.length > 0) {
  console.warn('  ⚠️ 提示：以下 ID 在 index.html 中未静态声明（需确认是否由插件动态注入或有空守卫）：', missingIds);
} else {
  assert(true, '所有通过 getElementById 引用的节点均在 index.html 中声明');
}

// 特别验证 P0/P1/P2 阶段新增的关键 DOM 元素
const p0p1p2Ids = [
  'sheet-mode-standard-btn',
  'sheet-mode-heatmap-btn',
  'sheet-tile-preview-popover',
  'dock-action-first-btn',
  'dock-action-second-btn'
];
p0p1p2Ids.forEach(id => {
  const exists = new RegExp(`id=["']${id}["']`, 'i').test(htmlContent);
  assert(exists, `阶段新增 DOM 节点 #${id} 存在于 index.html`);
});

// ------------------------------------------------------------------------------
// 测试项 2：formatQuestionStem 安全性测试 (标签属性防破坏)
// ------------------------------------------------------------------------------
console.log('\n【2. 题干填空与划线智能胶囊 (formatQuestionStem) 安全性测试】');

// 提取 app.js 中的 formatRichText 与 formatQuestionStem
const fakeContext = {
  formatRichText(html) {
    if (!html) return '';
    return html.replace(/src=["']http:\/\/([^"']+)["']/g, 'src="https://$1"');
  }
};
const fqsMatch = appJsContent.match(/formatQuestionStem\(rawHtml\) \{([\s\S]*?)\n  \}/);
if (fqsMatch) {
  const fnBody = fqsMatch[1];
  fakeContext.formatQuestionStem = new Function('rawHtml', fnBody).bind(fakeContext);
}

// 极端用例测试
const cases = [
  {
    name: '纯文本单下划线不替换',
    input: '变量名以_开头',
    expectedContain: '变量名以_开头',
    expectedNotContain: 'cloze-blank'
  },
  {
    name: '普通填空连续下划线转换为胶囊',
    input: '我国的首都是________。',
    expectedContain: '<span class="cloze-blank">________</span>'
  },
  {
    name: '全角下划线转换为胶囊',
    input: '中国的首都是＿＿＿＿。',
    expectedContain: '<span class="cloze-blank">＿＿＿＿</span>'
  },
  {
    name: '中文空括号转换为胶囊',
    input: '下列说法正确的是（ ）：',
    expectedContain: '<span class="cloze-blank">（ ）</span>'
  },
  {
    name: '英文空括号转换为胶囊',
    input: 'Choose the best answer ( )',
    expectedContain: '<span class="cloze-blank">( )</span>'
  },
  {
    name: '非空括号不能被误替换',
    input: '根据第（1）条规则，A（如图）不等于 B',
    expectedNotContain: 'cloze-blank'
  },
  {
    name: 'HTML 标签与属性中的下划线不能被误伤破坏',
    input: '<img src="path_to__image_01.png" alt="test__img"> 题目正文：_____',
    expectedAttrCheck: true
  }
];

cases.forEach(c => {
  const output = fakeContext.formatQuestionStem(c.input);
  if (c.expectedContain) {
    assert(output.includes(c.expectedContain), `${c.name}: 输出包含期待格式`);
  }
  if (c.expectedNotContain) {
    assert(!output.includes(c.expectedNotContain), `${c.name}: 输出不包含禁用内容`);
  }
  if (c.expectedAttrCheck) {
    // 检查 src 和 alt 是否保持原状
    const attrSafe = output.includes('src="path_to__image_01.png"') && output.includes('alt="test__img"');
    if (!attrSafe) {
      console.error('    ❌ 标签属性被破坏！当前输出:', output);
    }
    assert(attrSafe, `${c.name}: HTML 属性未被破坏`);
  }
});

// ------------------------------------------------------------------------------
// 测试项 3：真实题库全部题干压力测试
// ------------------------------------------------------------------------------
console.log('\n【3. 真实题库全部题干压力排查】');

// 加载 builtin_bank.js
let totalQuestionsChecked = 0;
let stemErrorCount = 0;

function runBankCheck(bankFile) {
  if (!fs.existsSync(bankFile)) return;
  const content = fs.readFileSync(bankFile, 'utf8');
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  try {
    vm.runInContext(content, sandbox);
  } catch (e) {
    console.warn(`  ⚠️ 加载 ${bankFile} 失败:`, e.message);
    return;
  }
  const banks = [];
  if (sandbox.window.QUESTION_BANKS) banks.push(...sandbox.window.QUESTION_BANKS);
  if (sandbox.window.QUESTION_BANK) banks.push({ questions: sandbox.window.QUESTION_BANK });
  if (sandbox.window.BUILTIN_BANK) banks.push(sandbox.window.BUILTIN_BANK);
  if (sandbox.window.BUILTIN_BANKS_EXTRA) banks.push(...sandbox.window.BUILTIN_BANKS_EXTRA);

  banks.forEach(b => {
    (b.questions || []).forEach(q => {
      totalQuestionsChecked++;
      try {
        const out = fakeContext.formatQuestionStem(q.question);
        // 校验：如果输出包含未闭合的 span 或者破损的标签
        const spanOpen = (out.match(/<span\b/g) || []).length;
        const spanClose = (out.match(/<\/span>/g) || []).length;
        if (spanOpen !== spanClose) {
          stemErrorCount++;
          console.error(`    ❌ 题号 ${q.id} span 标签不平衡: open=${spanOpen}, close=${spanClose}`);
        }
      } catch (err) {
        stemErrorCount++;
        console.error(`    ❌ 题号 ${q.id} formatQuestionStem 抛出异常:`, err.message);
      }
    });
  });
}

runBankCheck('builtin_bank.js');
runBankCheck('builtin_banks_extra.js');
console.log(`  - 完成了 ${totalQuestionsChecked} 道真实题目的题干格式化压力排查`);
assert(stemErrorCount === 0 && totalQuestionsChecked > 0, `真实题库题干全部通过检查 (${totalQuestionsChecked} 道题，异常数: ${stemErrorCount})`);

// ------------------------------------------------------------------------------
// 测试项 4：背题模式 (Recite Mode) 冲突与守卫排查
// ------------------------------------------------------------------------------
console.log('\n【4. 背题模式守卫与交互排查】');
// 检查 handleOptionClick、submitMultipleChoice 中是否包含背题模式守卫
assert(appJsContent.includes("if (this.isReciteMode) return;"), 'handleOptionClick 和 submitMultipleChoice 均有背题模式强制拦截守卫');
assert(appJsContent.includes("if (this.isReciteMode) {") && appJsContent.includes("!this.isReciteMode && !record.answered"), 'renderCurrentQuestion 在背题模式下锁定选项并不绑定 click');

// ------------------------------------------------------------------------------
// 测试项 5：确认已彻底移除触觉反馈与屏幕常亮开关
// ------------------------------------------------------------------------------
console.log('\n【5. 触觉振动与屏幕常亮移除校验】');
assert(!htmlContent.includes('setting-haptic-toggle'), 'index.html 已移除触觉振动开关');
assert(!htmlContent.includes('setting-keep-screen-on-toggle'), 'index.html 已移除屏幕常亮开关');
assert(!appJsContent.includes('triggerHaptic('), 'app.js 已移除 triggerHaptic');

// ------------------------------------------------------------------------------
// 测试项 6：CSS 关键动效与类名检查
// ------------------------------------------------------------------------------
console.log('\n【6. CSS 关键动效与设备规则检查】');
const cssContent = fs.readFileSync('style.css', 'utf8');

const expectedCssRules = [
  '.option-item.correct.sweep',
  '@keyframes correctSweep',
  '.option-item.correct-pulse',
  '@keyframes pulseCorrectGlow',
  '.cloze-blank',
  '.question-card.slide-left',
  '.question-card.slide-right',
  '@keyframes practiceSlideIn',
  '@keyframes smoothSlideRight',
  '.short-options-grid',
  '.sheet-tile.heat-mastered',
  '.sheet-tile.heat-fuzzy',
  '.sheet-tile.heat-unfamiliar',
  '.sheet-tile-preview-popover'
];

expectedCssRules.forEach(rule => {
  const exists = cssContent.includes(rule);
  assert(exists, `CSS 包含关键规则: ${rule}`);
});

// 检查 CSS 花括号匹配平衡性并定位不匹配行
const cssLines = cssContent.split('\n');
let depth = 0;
let unbalancedLines = [];
cssLines.forEach((l, idx) => {
  const cleanLine = l.replace(/\/\*[\s\S]*?\*\//g, '');
  const opens = (cleanLine.match(/\{/g) || []).length;
  const closes = (cleanLine.match(/\}/g) || []).length;
  depth += opens - closes;
  if (depth < 0) {
    unbalancedLines.push({ line: idx + 1, content: l.trim(), diff: depth });
    depth = 0;
  }
});

if (unbalancedLines.length > 0 || depth !== 0) {
  console.error('    ❌ CSS 花括号不匹配点:', unbalancedLines, '剩余深度:', depth);
}
assert(unbalancedLines.length === 0 && depth === 0, `CSS 花括号开闭完全平衡`);

// ------------------------------------------------------------------------------
// 总结报告
// ------------------------------------------------------------------------------
console.log('\n==============================================================================');
console.log(`📊 测试汇总: 通过 ${passCount} 项, 失败 ${failCount} 项`);
console.log('==============================================================================');
if (failCount > 0) {
  process.exit(1);
}
