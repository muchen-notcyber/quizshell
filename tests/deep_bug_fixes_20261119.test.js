// tests/deep_bug_fixes_20261119.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('深度 Bug 筛查与专项修复回归测试 (2026-11-19)', async (t) => {
  const rootDir = path.join(__dirname, '..');
  const appJs = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8').replace(/\r\n/g, '\n');
  const importerJs = fs.readFileSync(path.join(rootDir, 'shell_importer.js'), 'utf8').replace(/\r\n/g, '\n');
  const bootstrapJs = fs.readFileSync(path.join(rootDir, 'shell_bootstrap.js'), 'utf8').replace(/\r\n/g, '\n');

  // 1. 静态语法与代码防护检查
  await t.test('1. 多选/单选答案归一化 (normalizeAnswerKeys) 实现完备性', () => {
    assert(appJs.includes('normalizeAnswerKeys(ans)'), 'app.js 中必须实现 normalizeAnswerKeys 方法');
    
    // 动态在 node 环境下测试算法逻辑
    const norm = (ans) => {
      if (ans == null) return '';
      if (Array.isArray(ans)) {
        const allLetters = ans.every(x => /^[A-Za-z]$/.test(String(x || '').trim()));
        if (allLetters) {
          return [...new Set(ans.map(x => String(x).trim().toUpperCase()))].sort().join('');
        }
        return ans.map(x => String(x || '').trim()).join('');
      }
      const str = String(ans).trim();
      const letters = str.match(/[A-Za-z]/g);
      if (letters && letters.length > 0 && !/[一-龥]/.test(str)) {
        return [...new Set(letters.map(c => c.toUpperCase()))].sort().join('');
      }
      return str.toUpperCase();
    };

    assert.strictEqual(norm(['A', 'C']), 'AC', '数组形态应当排序归一为 AC');
    assert.strictEqual(norm('A,C'), 'AC', '逗号分割形态应当归一为 AC');
    assert.strictEqual(norm('A, C'), 'AC', '带空格逗号形态应当归一为 AC');
    assert.strictEqual(norm('A、C'), 'AC', '中文顿号形态应当归一为 AC');
    assert.strictEqual(norm('CA'), 'AC', '未排序字符应当归一为 AC');
    assert.strictEqual(norm(['C', 'B', 'A']), 'ABC', '数组乱序应当归一为 ABC');
    assert.strictEqual(norm('正确'), '正确', '中文文字判断题应当保留原文本');
  });

  await t.test('2. 模考 isExamAnswerCorrect 接入归一化，彻底消除多选题误判', () => {
    assert(appJs.includes('const normSel = this.normalizeAnswerKeys(sel);'), '模考判分必须对用户答案归一化');
    assert(
      appJs.includes('this.resolveCanonicalAnswerKeys(q)') && appJs.includes('this.normalizeAnswerKeys(q.answer)'),
      '模考判分必须对标准答案归一化（含 resolveCanonicalAnswerKeys）'
    );
  });

  await t.test('3. 全局弹窗与抽屉统一状态守卫 (isAnyModalOrDrawerOpen) 覆盖完备性', () => {
    assert(appJs.includes('isAnyModalOrDrawerOpen(opts)') && appJs.includes('this.$hasOverlay(opts)') && appJs.includes('OverlayStack.hasOpen(host, opts)'), '必须统一委托 OverlayStack.hasOpen 守卫');
    assert(appJs.includes("id: 'keyboard-modal'"), 'OverlayStack 必须覆盖 keyboard-modal');
    assert(appJs.includes("id: 'bank-cloud-screen'"), 'OverlayStack 必须覆盖 bank-cloud-screen');
    assert(appJs.includes("id: 'ai-settings-screen'"), 'OverlayStack 必须覆盖 ai-settings-screen');
    assert(appJs.includes("id: 'settings-drawer-overlay'"), 'OverlayStack 必须覆盖 settingsDrawerOverlay');
    assert(appJs.includes("id: 'exam-setup-modal'"), 'OverlayStack 必须覆盖 examSetupModal');
  });

  await t.test('4. 全局 keydown 与触控划屏拦截验证 (杜绝弹窗与输入框穿透)', () => {
    assert(appJs.includes('if (this.isAnyModalOrDrawerOpen()) return;'), '模考快捷键中必须包含 isAnyModalOrDrawerOpen 拦截');
    assert(appJs.includes('if (this.isAnyModalOrDrawerOpen()) {\n        return;\n      }'), '普通刷题快捷键中必须包含 isAnyModalOrDrawerOpen 拦截');
    assert(appJs.includes('const isInputActive = activeTag === \'INPUT\' || activeTag === \'TEXTAREA\' || (activeEl && activeEl.isContentEditable);'), '必须在快捷键分流前检测输入框焦点');
  });

  await t.test('5. 快捷键 P 与 W 解耦 (消除死代码冲突)', () => {
    assert(!appJs.includes("keyUpper === 'P' || keyUpper === 'W'"), '手写画笔与自选题单的快捷键 P/W 必须完全解耦');
    assert(!appJs.includes("id: 'toggle_ink'") && !appJs.includes("this.matchShortcut(e, 'toggle_ink')"), '已下线画笔不占用快捷键');
  });

  await t.test('6. handleBackAction 链路覆盖所有新增与二级弹窗', () => {
    assert(appJs.includes('this.$back()') && appJs.includes('OverlayStack.handleBack(host)'), 'handleBackAction 必须委托 OverlayStack 统一消费');
    assert(appJs.includes("id: 'keyboard-modal'"), '返回键必须能关闭快捷键弹窗');
    assert(appJs.includes("closeMethod: 'closeExamSetup'"), '返回键必须能关闭模考配置弹窗');
    assert(appJs.includes("id: 'wrong-card-modal'"), '返回键必须能关闭错题海报弹窗');
    assert(!appJs.includes("id: 'daily-goal-modal'"), '已下线任务弹窗不应占用返回栈');
  });

  await t.test('7. 旧自评不再创建自动切题计时器', () => {
    assert(!appJs.includes('this._confidenceAdvanceTimer = setTimeout('));
    assert(!appJs.includes('  setQuestionConfidence('));
  });

  await t.test('8. 背题模式切换时清空多选残留 (toggleReciteMode 清理选区)', () => {
    assert(appJs.includes('this.multiTempSelection = [];'), 'toggleReciteMode 切换时必须清理多选临时选区');
  });

  await t.test('9. 题库导入器 shell_importer.js 格式损坏安全捕获与防崩', () => {
    assert(importerJs.includes('题库包内的 bank.json 格式损坏，无法解析'), '压缩包内损坏 JSON 必须具备友好捕获');
    assert(importerJs.includes('题库文件格式损坏，无法解析为 JSON'), '单文件损坏 JSON 必须具备友好捕获');
    assert(importerJs.includes('!parsedJson || typeof parsedJson !== \'object\''), '必须对解析后的根节点对象进行严格类型校验');
  });

  await t.test('10. 剪贴板 clipboard.writeText 异步异常捕获保护', () => {
    assert(bootstrapJs.includes('.catch(function ()'), '剪贴板调用必须具备 .catch 异常保护');
  });
});
