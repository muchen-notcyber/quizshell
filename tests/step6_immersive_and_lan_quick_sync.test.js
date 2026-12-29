'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

console.log('=== Step 6 专项回归测试：沉浸全屏 / 大视口 / 笔记就地编辑 / AI 追问分段 / 一键同步 ===');

// 1. Android 原生沉浸全屏与刘海穿透、Insets 注入及 LAN 快速握手
const manifest = read('android/app/src/main/AndroidManifest.xml');
const stylesXml = read('android/app/src/main/res/values/styles.xml');
const javaDir = path.join(ROOT, 'android/app/src/main/java/com/quizshell/app');
const mainJava = fs.readdirSync(javaDir)
  .filter((f) => f.endsWith('.java'))
  .sort()
  .map((f) => read('android/app/src/main/java/com/quizshell/app/' + f))
  .join('\n');

assert(manifest.includes('android:windowSoftInputMode="adjustResize"'), 'AndroidManifest 应配置 adjustResize');
assert(stylesXml.includes('windowDrawsSystemBarBackgrounds'), 'styles.xml 应配置透明系统栏样式');
assert(mainJava.includes('LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES'), 'MainActivity 应启用刘海短边穿透');
assert(mainJava.includes('BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE'), 'MainActivity 应启用边缘滑动呼出状态栏');
assert(mainJava.includes('--safe-top') && mainJava.includes('--safe-bottom') && mainJava.includes('--keyboard-inset-bottom'),
  'MainActivity 应注入真实 Insets 与软键盘高度 CSS 变量');
assert(mainJava.includes('public String getDeviceName()'), 'MainActivity 应暴露 getDeviceName 桥方法');
assert(mainJava.includes('public String lanSyncStartQuick(') && mainJava.includes('/quizshell-sync/ask'),
  'MainActivity 应实现快速同步握手与 /quizshell-sync/ask 端点');
console.log('✓ [1/5] Android 原生沉浸全屏、Insets 注入与 LAN 快速握手校验通过');

// 2. Windows 桌面端配套快速同步接口与设备名
const desktopPy = [
  'desktop_app.py',
  ...fs.readdirSync(path.join(ROOT, 'desktop')).filter(f => f.endsWith('.py')).sort().map(f => path.join('desktop', f))
].map(read).join('\n');
assert(desktopPy.includes('def _get_desktop_device_name'), 'desktop_app.py 应实现设备名获取');
assert(desktopPy.includes('/quizshell-sync/ask') && desktopPy.includes('lan_sync_start_quick'),
  'desktop_app.py 应实现 /quizshell-sync/ask 与 lan_sync_start_quick');
console.log('✓ [2/5] Windows 桌面端快速同步与设备名校验通过');

// 3. CSS 安全区变量、.fullpage-modal 规范与全应用 9 类大弹窗全屏化
const html = read('index.html');
const css = read('style.css');

assert(/--safe-top:\s*env\(safe-area-inset-top,\s*0px\)\s*[;}]/.test(css), 'style.css 应定义 --safe-top 变量');
assert(/--keyboard-inset-bottom:\s*0(?:px)?\s*[;}]/.test(css), 'style.css 应定义 --keyboard-inset-bottom 变量');
assert(css.includes('.modal-overlay.fullpage-modal'), 'style.css 应定义 .fullpage-modal 统一规范');
assert(!/\.vocab-modal-window\s*,[\s\S]{0,120}max-width:\s*820px/.test(css), '生词本宽屏 820px 小窗限制应已移除');

const fullpageIds = [
  'wrong-card-modal',
  'backup-export-modal',
  'backup-import-modal',
  'lan-sync-modal',
  'exam-setup-modal',
  'note-modal',
  'ai-note-picker-modal'
];
for (const id of fullpageIds) {
  const re = new RegExp(`id="${id}"[^>]*class="[^"]*fullpage-modal`);
  assert(re.test(html), `弹窗 #${id} 必须应用 .fullpage-modal 全屏类`);
}
assert(!/id="(?:playlist-modal|daily-goal-modal)"/.test(html), '已移除的题单与今日必拿分弹窗不应再渲染');
// 保留轻量模态不被误改
for (const smallId of ['confirm-modal', 'reset-modal', 'vocab-tag-dialog']) {
  const re = new RegExp(`id="${smallId}"[^>]*fullpage-modal`);
  assert(!re.test(html), `轻量确认弹窗 #${smallId} 不应强制全屏化`);
}
// 顶部生词本按钮不再内联隐藏
assert(!/<button[^>]*id="filter-vocab-btn"[^>]*display:\s*none/.test(html), '顶部 #filter-vocab-btn 不应默认隐藏');
console.log('✓ [3/5] CSS 安全区规范、生词本置顶与大弹窗全屏化校验通过');

// 4. 题目笔记就地编辑与 AI 追问原始分段保留
const appJs = read('app.js');
const aiUiJs = read('ai/ai_ui.js');

assert(appJs.includes('startInlineNoteEdit(') && appJs.includes('saveNoteFromInline('),
  'app.js 应包含解析区笔记就地编辑与防抖保存方法');
assert(appJs.includes('analysis-note-empty-card') && appJs.includes('analysis-note-inline-edit'),
  'app.js 应渲染空白笔记引导卡与原位编辑文本域');
assert(aiUiJs.includes('_followupHistory') && aiUiJs.includes('followup_${index}'),
  'ai_ui.js 应使用内存数组 _followupHistory 拆解独立追问 Chips');
assert(aiUiJs.includes('ai-followup-save-btn') && aiUiJs.includes('appendOnly: true'),
  'ai_ui.js 应在追问卡片挂载单条直存笔记按钮并支持追加写入');
console.log('✓ [4/5] 笔记就地编辑与 AI 追问原始分段保留校验通过');

// 5. 局域网一键同步状态机与双向设备确认
assert(html.includes('id="lan-sync-quick-btn"') && html.includes('id="lan-quick-confirm-card"'),
  'index.html 应包含一键同步雷达大按钮与双向设备确认卡片');
assert(appJs.includes('startLanQuickSync(') && appJs.includes('respondLanQuickConfirm(') && appJs.includes('discoverLanQuickPeer('),
  'app.js 应包含局域网一键自动协商与双向设备确认逻辑');
console.log('✓ [5/5] 局域网一键同步与双向确认校验通过');

console.log('\n🎉 Step 6 专项回归测试全部通过！');
