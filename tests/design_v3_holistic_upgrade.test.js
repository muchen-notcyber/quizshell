// tests/design_v3_holistic_upgrade.test.js
// Design V3「深海航标」体系化升级专项回归测试
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
}

test('Design V3 体系化升级：跟手滑屏引擎、微交互反馈与四大主场景大厅契约', async (t) => {
  const navJs = readText('src/app/21_swipe.js');
  const appJs = readText('app.js');
  const refineJs = readText('ui_refine.js');
  const refineCss = readText('ui_refine.css');

  await t.test('1. 物理跟手阻尼滑屏引擎（touchmove 实时跟随 + 轴向锁 + 边缘回弹）', () => {
    assert(navJs.includes('attachPhysicsSwipe('), '21_swipe.js 应提供统一物理跟手拖拽绑定器');
    assert(navJs.includes("addEventListener('touchmove', onTouchMove, { passive: false })"), '需监听 touchmove 实现实时跟手');
    assert(navJs.includes("axisLock = 'x'") && navJs.includes("axisLock = 'y'"), '必须区分水平拖拽锁与垂直滚动锁');
    assert(navJs.includes('translate3d('), '必须使用 GPU 合成层 translate3d 跟随手指位移');
    assert(navJs.includes('ur-swipe-pill'), '应创建跟手滑屏提示胶囊 #ur-swipe-pill');
    assert(appJs.includes('attachPhysicsSwipe('), '合包后的 app.js 必须同步包含物理跟手引擎');
  });

  await t.test('2. 答题页触控压感、答错轻晃、连对心流与桌面快捷键脉冲', () => {
    assert(refineJs.includes("bindOptionPressFeedback('options-list')"), '练习选项需绑定物理按压态');
    assert(refineJs.includes("bindOptionPressFeedback('exam-options-list')"), '模考选项需绑定物理按压态');
    assert(refineJs.includes('ur-wrong-shake'), '答错时需触发轻晃反馈');
    assert(refineJs.includes('mm-banner-combo') && refineJs.includes('urSessionCombo >= 2'), '连对 2 题及以上需展示连对心流微标');
    assert(refineJs.includes('pulseDockButton('), '桌面快捷键操作需提供底栏脉冲反馈');
  });

  await t.test('3. 主页、题库、数据原地切换，保留主页备考概览', () => {
    assert(refineJs.includes('function switchAbyssTab('), '应提供 switchAbyssTab 原地切页函数');
    assert(refineJs.includes('renderAbyssLobbyTab('), '大厅应展示题库选择');
    assert(refineJs.includes('renderAbyssTodayTab('), '主页备考概览必须保留');
    assert(!refineJs.includes('renderAbyssReviewTab('), '复习页已替换成大厅');
    assert(refineJs.includes('renderAbyssDataTab('), '数据页签恢复学习记录与备份同步入口');
    assert(!refineJs.includes('renderAbyssMineTab('), '不恢复旧我的页中的重复功能');
    assert(refineJs.includes('switchTab: switchAbyssTab'), 'AbyssUI 必须暴露 switchTab 接口');
    assert(!refineJs.includes("if (t === 'bank') {\n          closeAbyssHome();"), '点击底部四 Tab 不得粗暴关闭大厅');
  });

  await t.test('4. 我的页精简（移除档案卡与勋章）、学习轨迹与高频偏好直调', () => {
    assert(refineJs.includes("ABYSS_PROFILE_KEY = 'quiz_abyss_profile_v1'"), '个人资料应持久化存储');
    assert(!appJs.includes('data-stats-open-study-history') && !appJs.includes('  openStudyHistory()'), 'V4 下线学习轨迹入口，统计继续保留');
    assert(!refineJs.includes('function computeUserMilestones(') && !refineJs.includes('function saveAbyssProfile(') && !refineJs.includes('function renderProfileAvatarHtml('), '已移除的个人资料编辑、职级与勋章函数应彻底清除');
    assert(!refineJs.includes('data-wrong-tier="3+"') && !refineJs.includes('abyss-rev-start-daily'), '复习页原有内容应全部移除');
    assert(refineJs.includes('abyss-mine-settings') && !refineJs.includes('data-mine-theme='), '顶栏保留设置入口，移除重复偏好');
  });

  await t.test('5. 视觉设计系统「深海航图」样式完整性、悬浮胶囊与无障碍降级', () => {
    assert(refineCss.includes('#ur-swipe-pill'), '样式表应包含滑屏指示胶囊样式');
    assert(refineCss.includes('.option-item.ur-pressing:not(.locked)'), '样式表应包含未锁定选项按压态');
    assert(refineCss.includes('.abyss-shelf-card.is-current'), '样式表应包含题库书架当前项样式');
    assert.match(refineCss, /\.abyss-import-pill \.ic\s*\{\s*width:\s*14px;\s*height:\s*14px\s*[;}]/, '大厅导入按钮直接使用 14px 图标');
    assert(refineCss.includes('#wrong-filter-bar.open') && !refineCss.includes('.abyss-tier-card'), '使用练习页错题筛选栏，不保留废弃大厅分级卡');
    assert(!refineCss.includes('.abyss-badge-item') && !refineCss.includes('.abyss-mine-hero') && !refineCss.includes('.abyss-mine-metrics'), '已移除的档案卡、统计概览与勋章样式应彻底清除');
    assert(refineCss.includes('.abyss-shell-header'), '大厅应具备磨砂顶栏');
    assert(refineJs.includes('data-shelf-bank=') && refineJs.includes('abyss-hero-stats'), '大厅展示题库列表，主页保留概览主卡');
    const lobbySectionStart = refineCss.indexOf('§14 备考中心大厅');
    const lobbySectionEnd = refineCss.indexOf('§15 设置中心', lobbySectionStart);
    assert(lobbySectionStart !== -1 && lobbySectionEnd > lobbySectionStart, '应存在独立的 §14 大厅样式区段');
    const lobbyCss = refineCss.slice(lobbySectionStart, lobbySectionEnd);
    assert(
      /backdrop-filter:\s*blur\(20px\)/.test(lobbyCss) && /border-radius:\s*22px\b/.test(lobbyCss),
      '手机端底部导航应为悬浮磨砂玻璃胶囊'
    );
    assert(/@media\s*\(prefers-reduced-motion:\s*reduce\)/.test(refineCss), '必须尊重系统减弱动态效果偏好');
  });
});
