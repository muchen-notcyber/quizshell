// tests/desktop_selection_and_tts.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('电脑版划词汉译与朗读发音专项回归测试', async (t) => {
  const rootDir = path.join(__dirname, '..');
  const appJs = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const desktopPy = [
    'desktop_app.py',
    ...fs.readdirSync(path.join(rootDir, 'desktop')).filter(f => f.endsWith('.py')).sort().map(f => path.join('desktop', f))
  ].map(rel => fs.readFileSync(path.join(rootDir, rel), 'utf8')).join('\n').replace(/\r\n/g, '\n');
  const sherpaPy = fs.readFileSync(path.join(rootDir, 'sherpa_desktop.py'), 'utf8').replace(/\r\n/g, '\n');

  await t.test('1. 鼠标拖选状态与防打架优化 (_textMouseDown 守卫)', () => {
    assert(appJs.includes('this._textMouseDown = true;'), '必须跟踪鼠标左键按下状态');
    assert(appJs.includes('this._textMouseDown = false;'), '必须跟踪鼠标左键抬起状态');
    assert(appJs.includes('const isDragging = this._textTouchDown || this._textMouseDown;'), '吸附判定必须检测鼠标拖拽状态，防止拖动中打架');
  });

  await t.test('2. 鼠标双击直接查词支持', () => {
    assert(appJs.includes("window.addEventListener('dblclick',"), '必须支持 PC 端鼠标双击单词直接查词');
  });

  await t.test('3. 划词伴随点击与点哪查哪保护 (防止选中后卡片立即消失)', () => {
    assert(appJs.includes('Date.now() - (this._lastMouseSelectionAt || 0) < 350'), '必须对划词结束后的伴随 click 进行时间窗口豁免');
    assert(appJs.includes('Math.hypot(e.clientX - this._mouseDownPos.x, e.clientY - this._mouseDownPos.y) > 6'), '必须对鼠标拖拽位移产生的 click 进行豁免');
    assert(appJs.includes('el.closest(this.$static.TEXT_SELECT_SCOPE)'), '必须支持题干/解析范围内单词点击直接切换查询');
  });

  await t.test('4. 含义卡片常驻防护：失焦或折叠选区时不自动消失', () => {
    // 选区折叠时，只要卡片当前处于显示态，严禁调用 hideTextTransCard()
    const handleSnippet = appJs.slice(appJs.indexOf('handleTextSelectionChange() {'), appJs.indexOf('handleTextSelectionChange() {') + 500);
    assert(handleSnippet.includes("if (this.dom.textSelectTransCard && this.dom.textSelectTransCard.style.display !== 'none') {\n        return;\n      }"), '卡片已展示时选区折叠必须直接 return 绝不自动隐藏');
  });

  await t.test('5. 朗读按钮点击不关闭卡片 (speakSelectedText 保护)', () => {
    const speakSnippet = appJs.slice(appJs.indexOf('speakSelectedText()'), appJs.indexOf('speakSelectedText()') + 400);
    assert(!speakSnippet.includes('this.hideTextSelectBar();'), 'speakSelectedText 异常时严禁调用 hideTextSelectBar 关闭卡片');
  });

  await t.test('6. 贴词定位在选区折叠时保持原有坐标不闪回顶部', () => {
    assert(appJs.includes('this._lastTransCardPos = { left: finalLeft, top: finalTop };'), '定位必须记忆最后的有效像素坐标');
    assert(appJs.includes('card.style.left = this._lastTransCardPos.left + \'px\';'), '无坐标时必须保持记忆坐标');
  });

  await t.test('7. 朗读异常无缝降级回退 (handleSherpaTtsDone 失败回落 speakLocal)', () => {
    assert(appJs.includes('handleSherpaTtsDone(ok)'), 'handleSherpaTtsDone 必须接收 ok 状态参数');
    assert(appJs.includes('this.speakLocal(prevKey, prevSrc, ++this.speechToken);'), '离线语音失败时必须立即回落至 speakLocal 确保绝对发音');
  });

  await t.test('8. Desktop 原生桥音频预热与错误捕获 (desktop_app.py)', () => {
    assert(desktopPy.includes('window.__sherpaAudio = new Audio();'), '必须同步预热 Audio 实例解决 Autoplay 策略拦截');
    assert(desktopPy.includes('window.__sherpaTtsDone(false)'), '合成或播放失败必须回调前端');
  });

  await t.test('9. Sherpa 神经网络模型加载竞争消除 (sherpa_desktop.py)', () => {
    assert(sherpaPy.includes('for _ in range(40):'), '模型尚未就绪时必须支持阻塞轮询等待而不是直接返回 500');
  });
});
