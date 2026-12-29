// tests/desktop_four_bugs_fixes.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('电脑端4项紧急Bug修复专项回归测试', async (t) => {
  const rootDir = path.join(__dirname, '..');
  const styleCss = fs.readFileSync(path.join(rootDir, 'style.css'), 'utf8').replace(/\r\n/g, '\n');
  const sherpaPy = fs.readFileSync(path.join(rootDir, 'sherpa_desktop.py'), 'utf8').replace(/\r\n/g, '\n');

  await t.test('1. 工具点不开卡死防御：CSS 层级强化与下拉菜单置顶', () => {
    assert(/\.question-header-row\s*\{\s*position:\s*relative;\s*z-index:\s*20\s*[;}]/.test(styleCss), 'question-header-row 必须建立高于 canvas(z-index:6) 的独立层叠上下文');
    assert(
      /--z-dropdown:\s*300\s*[;}]/.test(styleCss) &&
      /\.zen-more-dropdown\s*\{\s*position:\s*absolute;\s*top:\s*calc\(100%\s*\+\s*6px\);\s*right:\s*0;\s*z-index:\s*(?:300|var\(--z-dropdown,\s*300\))\s*!important/.test(styleCss),
      'zen-more-dropdown 必须具备顶级 z-index 确保弹出不被截断或遮挡'
    );
  });




  await t.test('5. 音色不对修复：Piper 动态解析 espeak_data_dir 确保高保真神经原声', () => {
    assert(sherpaPy.includes('def get_espeak_dir(self):'), '必须具备动态解析 espeak-ng-data 字典目录的方法');
    assert(sherpaPy.includes('espeak_data_dir=espeak_dir'), 'PiperVoice.load 必须显式传入 espeak_data_dir');
  });

  await t.test('6. 音色无法下载更换修复：双轨多源下载与严格 TLS 证书容错机制', () => {
    assert(sherpaPy.includes('https://huggingface.co/csukuangfj/'), '下载大模型必须具备 HuggingFace 官方直连主源');
    assert(sherpaPy.includes('https://hf-mirror.com/csukuangfj/'), '下载大模型必须具备国内镜像备用源');
    assert(sherpaPy.includes('def _urlopen_resilient(') && sherpaPy.includes('ssl.CERT_REQUIRED'), '下载必须始终保持严格 TLS 证书校验（支持 certifi CA 束容错，禁止降级关闭校验）');
    assert(!sherpaPy.includes('ssl.CERT_NONE'), '下载不得降级为 ssl.CERT_NONE');
  });
});
