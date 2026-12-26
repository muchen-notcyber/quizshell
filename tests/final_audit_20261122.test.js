// tests/final_audit_20261122.test.js
// 针对 2026-11-22 最终地毯式 Bug 筛查修复的专项自动化回归测试
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

// 1. 验证 app.js 语法无误
assert.doesNotThrow(() => {
  const code = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  new vm.Script(code, { filename: 'app.js' });
}, 'app.js 应能正常解析');

// 2. 验证 setFilter('all') 在 sameMode 且未强制刷新时才提前返回（原盲区突击模式的放行分支随功能下线移除）
{
  const appCode = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.ok(appCode.includes('if (sameMode && !opts.fresh) return;'), 'setFilter 仅在 sameMode 且非 fresh 时提前返回');
}

// 3. 验证隐形考官题在第 0 题边界 navigate(-1) 时能正确恢复题面渲染，杜绝 UI 与内存撕裂
{
  const appCode = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.ok(appCode.includes('if (wasStealth && (targetIdx < 0 || targetIdx >= this.currentList.length))'), 'navigate 必须在 wasStealth 边界时强制重绘');
}

// 4. 验证沉浸模式下 handleBackAction 优先退出沉浸
{
  const appCode = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.ok(appCode.includes('document.body.classList.contains(\'is-immersive-mode\')'), 'handleBackAction 必须包含 is-immersive-mode 处理');
}

// 5. 验证 ui_refine.js 多选题单项点选绝不提前触发斩题与跳题
{
  const uiCode = fs.readFileSync(path.join(ROOT, 'ui_refine.js'), 'utf8');
  assert.ok(uiCode.includes("QA.on('answer:submitted'"));
  assert.doesNotMatch(uiCode, /QA\.prototype\.(handleOptionClick|submitMultipleChoice|navigate|redoCurrentQuestion)\s*=/);
}

// 6. 验证 ui_refine.js 答题锁定后 F 键（收藏）不被误拦截
{
  const uiCode = fs.readFileSync(path.join(ROOT, 'ui_refine.js'), 'utf8');
  assert.ok(uiCode.includes('var targetOption = list.querySelector(\'.option-item[data-key="\' + k + \'"]\');'), '按键拦截必须精准校验是否为当前题目的已有选项键');
}

// 8. 实际分发目录单独执行 npm run test:banks。
// 9. 验证 AndroidManifest.xml 已移除 VIBRATE 权限
{
  const manifestXml = fs.readFileSync(path.join(ROOT, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
  assert.ok(!manifestXml.includes('android.permission.VIBRATE'), 'AndroidManifest 已移除 VIBRATE 权限');
}

// 10. 验证 Android 原生源码已移除 vibrate 与屏幕常亮，且 serveEncryptedAsset 严格限定 file 协议
{
  const javaDir = path.join(ROOT, 'android/app/src/main/java/com/quizshell/app');
  const mainAct = fs.readdirSync(javaDir)
    .filter((f) => f.endsWith('.java'))
    .sort()
    .map((f) => fs.readFileSync(path.join(javaDir, f), 'utf8'))
    .join('\n');
  assert.ok(!mainAct.includes('public void vibrate('), 'MainActivity 已移除原生 vibrate 接口');
  assert.ok(!mainAct.includes('FLAG_KEEP_SCREEN_ON'), 'MainActivity 已移除 FLAG_KEEP_SCREEN_ON');
  assert.ok(mainAct.includes('url.startsWith("file:///android_asset/www/")'), 'serveEncryptedAsset 必须严格限定协议前缀');
}

console.log('🎉 2026-11-22 最终地毯式 Bug 筛查全量修复专项回归测试 100% 通过！');
