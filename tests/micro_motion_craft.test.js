'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('微交互质感升级（Number Ticker / 共享滑动指示块 / 里程碑微反馈 / 静谧深海氛围）契约校验', async (t) => {
  const refineJs = fs.readFileSync(path.join(ROOT, 'ui_refine.js'), 'utf8');
  const refineCss = fs.readFileSync(path.join(ROOT, 'ui_refine.css'), 'utf8');

  await t.test('1. ui_refine.js 包含微交互引擎核心符号与外部调试接口', () => {
    for (const sym of [
      'function animateNumberTicker(',
      'function syncAbyssHomeTickers(',
      'function syncExamResultMotion(',
      'function syncUniversalSegSlider(',
      'function syncAllUniversalSegSliders(',
      'function triggerMilestoneMicroFx(',
      'function initMicroMotionCraft(',
      'syncSegSliders:',
      'triggerMilestoneFx:'
    ]) {
      assert(refineJs.includes(sym), `ui_refine.js 缺少核心符号: ${sym}`);
    }
  });

  await t.test('2. 共享滑动指示块仅过渡合成属性且在苹果风格下不与 Travel 滑块冲突', () => {
    const sliderRule = refineCss.match(/\.abyss-seg-slider\s*\{([^}]*)\}/);
    assert(sliderRule, 'ui_refine.css 缺少 .abyss-seg-slider 样式');
    assert(
      /transition\s*:\s*transform\b[^;]*,\s*opacity\b/.test(sliderRule[1]),
      '.abyss-seg-slider 必须仅过渡 transform 与 opacity'
    );
    assert(
      /body\[data-style="apple"\]\s+#abyss-home-view\s+\.abyss-tabbar\s*>\s*\.abyss-seg-slider[\s\S]*?display\s*:\s*none/.test(refineCss),
      '苹果风格下大厅主导航应隐藏通用 .abyss-seg-slider，避免与 .lg-travel-pill 双滑块冲突'
    );
  });

  await t.test('3. 门面低频页静谧深海氛围覆盖空态与门禁页且零常驻动画', () => {
    for (const sel of [
      '.shell-empty-state::before',
      '[data-theme="dark"] .shell-empty-state::before',
      '.act-overlay::before',
      '#abyss-home-content.is-abyss-empty-surface::before'
    ]) {
      assert(refineCss.includes(sel), `ui_refine.css 缺少静谧深海氛围规则: ${sel}`);
    }
    const emptyBefore = refineCss.match(/\.shell-empty-state::before\s*\{([^}]*)\}/);
    assert(emptyBefore && !/animation\s*:/i.test(emptyBefore[1]), '静谧深海氛围应为纯静态 CSS，不得引入持续动画');
  });

  await t.test('4. 具备完整 prefers-reduced-motion 降级与一次性粒子销毁纪律', () => {
    assert(
      /@media\s*\(prefers-reduced-motion\s*:\s*reduce\)\s*\{[\s\S]*?\.abyss-seg-slider[\s\S]*?\.abyss-milestone-pulse::after/.test(refineCss),
      'ui_refine.css 缺少针对 .abyss-seg-slider 与 .abyss-milestone-pulse 的 prefers-reduced-motion 降级规则'
    );
    assert(
      refineJs.includes('canvas.parentNode.removeChild(canvas)'),
      '里程碑微反馈 Canvas 必须在动画结束后立即从 DOM 销毁'
    );
  });

  await t.test('5. 收口升级：CTA 主次层级、骨架屏、进度条/圆环展开与键帽/轻提示/空态', () => {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const bankCloudJs = fs.readFileSync(path.join(ROOT, 'bank_cloud.js'), 'utf8');
    const aiUiJs = fs.readFileSync(path.join(ROOT, 'ai', 'ai_ui.js'), 'utf8');

    // 无题库首屏能力微徽章 & 模考行动区主次 CTA
    assert(indexHtml.includes('class="shell-empty-caps"'), 'index.html 空态首屏应包含 .shell-empty-caps 能力微徽章');
    assert(refineCss.includes('.exam-result-actions.is-wrong-priority #exam-review-wrong-btn'), '缺少模考有错题时的主 CTA 升格规则');
    assert(refineCss.includes('.exam-result-actions.is-perfect-priority #exam-exit-btn'), '缺少模考全对时的主 CTA 升格规则');
    assert(refineJs.includes("setProperty('--exam-score-pct'"), '模考成绩单数字滚动应同步推进圆环进度变量');

    // 纯 CSS 合成骨架屏覆盖云端清单、AI 加载与题库书架懒加载
    assert(bankCloudJs.includes('data-bc-skeleton="1"'), 'bank_cloud.js 应在拉取清单时展示骨架屏占位');
    assert(aiUiJs.includes('class="abyss-skel-group"'), 'ai/ai_ui.js 应在加载态展示精简骨架预览');
    assert(refineJs.includes('class="abyss-skel-bar"'), '题库书架延迟读取学习记录时应展示骨架进度条');
    assert(refineCss.includes('@keyframes abyss-skel-shimmer'), 'ui_refine.css 应定义骨架屏合成闪光动画');

    // 进度条展开、统一键帽与防裁切桌面提示
    assert(refineJs.includes('function runProgressBarReveal('), 'ui_refine.js 缺少进度条展开函数');
    assert(refineJs.includes('function syncDesktopTooltips('), 'ui_refine.js 缺少桌面轻提示同步函数');
    assert(refineJs.includes('<kbd class="abyss-kbd">Enter</kbd>'), 'Ctrl+K 面板底部应使用统一 .abyss-kbd 键帽');
    assert(refineCss.includes('.abyss-desktop-tip'), 'ui_refine.css 应定义固定定位防裁切的 .abyss-desktop-tip');
    assert(refineCss.includes('#empty-state.empty-state'), 'ui_refine.css 应包含统一功能空态卡片精修规则');
  });

  await t.test('6. 方案 A+B：刷题答对扫光/切题入场与首页聚光灯', () => {
    assert(refineJs.includes("mm-correct-pop"), '答对瞬间应触发 .mm-correct-pop 翡翠扫光与键帽弹跳');
    assert(refineJs.includes("mm-prog-pulse"), '答题推进应触发顶部进度条端点微闪');
    assert(refineJs.includes("mm-opts-enter"), '切题应触发选项组快节奏错落入场');
    assert(refineJs.includes('function bindDashboardSpotlight('), 'ui_refine.js 应包含首页全风格卡片聚光灯追踪函数');
    assert(refineCss.includes('@keyframes mm-correct-sheen'), 'ui_refine.css 应定义答对翡翠扫光关键帧');
    assert(refineCss.includes('@keyframes mm-home-rise'), 'ui_refine.css 应定义首页卡片阶梯浮现关键帧');
    assert(refineCss.includes('#abyss-home-view .mm-spot-on::before'), 'ui_refine.css 应定义桌面卡片聚光灯激活态');
  });
});

test('单一液态玻璃风格、动效档位和作答引导', () => {
  const source = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
  const ui = source('ui_refine.js');
  const css = source('ui_refine.css');
  const app = source('app.js');
  assert(!ui.includes('VISUAL_STYLES') && !ui.includes('data-mine-style'));
  assert(!css.includes('nautical') && !css.includes('data-theme="eye"'));
  assert(!css.includes('data-style="paper"'));
  assert(ui.includes("['full','reduced','off']") && ui.includes('setMotionLevel:') && ui.includes('getMotionLevel:'));
  assert(ui.includes('function celebrateExamAward(') && ui.includes('i < 20'));
  assert(ui.includes('celebrateExamAward(scoreCircle)') && ui.includes('opts.particles !== true'));
  assert(ui.includes("var SPOT_SELECTOR = '#abyss-home-view .abyss-quick-btn';"));
  assert(app.includes('const delay = 900;') && css.includes('mm-next-countdown'));
  assert(css.includes('top: calc(var(--safe-top, 0px) + 12px);') && !css.includes('#app-toast.above-dock'));
});
