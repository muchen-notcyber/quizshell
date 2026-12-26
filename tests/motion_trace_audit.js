// 本机浏览器的动效行为、帧序列与长任务审计，使用独立页面和合成题库。
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { withBrowserAudit } = require('./browser_audit_session');

const baseline = process.argv.includes('--baseline');
const strict = process.argv.includes('--strict');
const noThrottle = process.argv.includes('--no-throttle');
const forceMobile = process.argv.includes('--mobile');
const selected = process.argv.filter(arg => arg.startsWith('--case=')).map(arg => arg.slice(7));
const outputName = baseline ? 'motion-audit-baseline' : noThrottle ? 'motion-audit-unthrottled' : 'motion-audit';
const directory = forceMobile ? outputName + '-mobile' : outputName;
const out = path.resolve(__dirname, '..', 'build_temp', directory);
const setup = `(() => {
  ['app-splash-screen', 'app-notice-screen', 'onboarding-overlay', 'shell-empty-state'].forEach(id => {
    const node = document.getElementById(id);
    if (node) { node.classList.remove('open', 'show', 'notice-visible', 'onboarding-visible'); node.style.display = 'none'; }
  });
  const questions = Array.from({ length: 6 }, (_, i) => ({
    id: 'motion-' + i, chapterId: 'motion-1', type: 'single',
    question: '合成样题 ' + (i + 1) + '：请根据已知条件选择对应答案。',
    answer: 'B', analysis: '这是用于核对切题、判定和阅读位置的模拟解析。',
    options: [{ key: 'A', text: '示例干扰项' }, { key: 'B', text: '示例正确项' }]
  }));
  const bank = { id: 'motion-audit-' + motionAudit.caseName, name: '动效验收合成题库', chapters: [{id:'motion-1', name:'测试章节'}], questions };
  app.banks = [bank];
  app.currentBankId = bank.id;
  app.currentChapterId = 'all';
  app.currentSectionId = null;
  app.filterMode = 'all';
  app.currentIndex = 0;
  app.currentList = questions;
  app.userAnswersMap[bank.id] = { 'motion-5': {answered: true, isCorrect: true, selected: 'B'} };
  app.wrongCountsMap[bank.id] = {};
  app.userFsrsMap[bank.id] = {};
  app.dailyStatsMap[app.getTodayKey()] = {a: 2, c: 1};
  app.applyScopeAndRender(false, {freshScope: true});
  app.currentIndex = 0;
  app.renderCurrentQuestion();
  AbyssUI.closeHome();
  AbyssUI.setMotionLevel('full');
  app.setTheme('light');
  return true;
})()`;

function instrumentPage() {
  // 只为隔离的本机审计页面预置首次启动状态，避免启动定时任务混入交互录帧。
  if (location.hostname === '127.0.0.1') {
    localStorage.setItem('quiz_notice_flow_restored_20261031', '1');
    localStorage.setItem('quiz_notice_permanent_agreed', 'true');
  }
  window.motionAudit = { longTasks: [], frames: [], slides: [], views: [] };
  const audit = window.motionAudit;
  audit.reveals = [];
  document.addEventListener('animationstart', event => {
    if (['mm-heat-in', 'mm-grow-inline', 'mm-grow-block'].includes(event.animationName)) audit.reveals.push(event.animationName);
    if (event.animationName === 'mm-home-rise') {
      audit.homeEntry = {
        hero: event.animationName,
        ringDelay: document.querySelector('.daily-arc.is-moving')?.style.animationDelay
      };
    }
  });
  document.addEventListener('animationend', event => {
    if (event.animationName === 'mm-home-rise' && audit.homeEntry) {
      audit.homeEntry.duration = event.elapsedTime;
    }
  });
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) audit.longTasks.push({ start: entry.startTime, duration: entry.duration });
  }).observe({ type: 'longtask', buffered: true });

  const animate = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    const animation = animate.apply(this, arguments);
    if (options?.id?.startsWith('abyss-shared-')) {
      const view = { route: options.id.slice('abyss-shared-'.length), duration: options.duration,
        updateMs: Math.round(performance.now() - audit.start), frames };
      audit.views.push(view);
      animation.ready.then(() => { view.readyMs = Math.round(performance.now() - audit.start); }, () => {});
      animation.finished.then(() => { view.finishedMs = Math.round(performance.now() - audit.start); }, () => {});
    } else if (this.id === 'card-container') {
      audit.slides.push({ frames, duration: options.duration });
    }
    return animation;
  };
  window.startMotionTrace = (sampleFrames = true) => {
    audit.start = performance.now();
    audit.end = null;
    audit.frames.length = 0;
    function sample(time) {
      if (audit.end !== null) return;
      audit.frames.push(time);
      requestAnimationFrame(sample);
    }
    if (sampleFrames) requestAnimationFrame(sample);
  };
  window.finishMotionTrace = () => {
    audit.end = performance.now();
    return audit;
  };
}

const swipe = `(async () => {
  const target = document.querySelector('#question-title');
  for (const [type,x] of [['touchstart',295], ['touchmove', 232], ['touchmove', 160], ['touchend', 110]]) {
    const touch = new Touch({identifier: 1, target, clientX: x, clientY: 220});
    target.dispatchEvent(new TouchEvent(type, {
      touches: type === 'touchend' ? [] : [touch], changedTouches: [touch], bubbles: true, cancelable: true
    }));
    if (type === 'touchmove') {
      await new Promise(requestAnimationFrame);
      motionAudit.swipeReady = Boolean(document.querySelector('#ur-swipe-pill.is-ready.is-right'));
    }
  }
})()`;

const click = selector => `document.querySelector(${JSON.stringify(selector)}).click()`;
const home = "document.getElementById('abyss-home-view').classList.contains('open')";
const stats = "document.getElementById('stats-screen').classList.contains('open')";
const navResult = (index, travel) => async (evaluate, audit) => {
  assert.equal(await evaluate('app.currentIndex'), index);
  const slide = audit.slides[0];
  assert(slide, '切题卡片应运行方向性动效');
  assert.equal(slide.frames[0].transform, `translate3d(${travel}px, 0, 0)`);
  assert.equal(slide.frames[1].offset, 0.72);
  assert(slide.duration <= 200);
};
const viewResult = expression => async (evaluate, audit) => {
  assert(await evaluate(expression), '共享过渡落在正确页面');
  assert.equal(audit.views.length, 1, '重复点击只启动一次共享过渡');
  const view = audit.views[0];
  assert(view.readyMs && view.finishedMs, '共享过渡应完成');
  assert(view.duration > 0 && view.duration <= 150 && view.frames[0].transform.includes('scale('),
    '共享元素应从来源的位置和尺寸开始过渡');
  assert(!await evaluate("document.body.classList.contains('is-view-transitioning')"));
};

const cases = [
  { name: 'nav-next', action: click('#next-btn'), duration: 260, verify: navResult(1, 24) },
  { name: 'nav-prev', prepare: click('#next-btn'), action: click('#prev-btn'), duration: 260, verify: navResult(0, -24) },
  { name: 'nav-swipe', mobile: true, action: swipe, duration: 290,
    verify: async (evaluate, audit) => {
      assert(audit.swipeReady, '手指移动时应显示到达切题阈值的指示');
      await navResult(1, 36)(evaluate, audit);
    } },
  { name: 'judge-correct', action: click('.option-item[data-key="B"]'), duration: 220,
    verify: async evaluate => assert(await evaluate("Boolean(document.querySelector('.option-item.correct') && document.querySelector('#analysis-panel.show'))")) },
  { name: 'judge-wrong', action: click('.option-item[data-key="A"]'), duration: 220,
    verify: async evaluate => assert(await evaluate("Boolean(document.querySelector('.option-item.wrong') && document.querySelector('#analysis-panel.show'))")) },
  { name: 'auto-next', added: true, prepare: 'app.autoNextCorrect = true', duration: 1250,
    action: click('.option-item[data-key="B"]'),
    verify: async (evaluate, audit) => {
      await navResult(1, 24)(evaluate, audit);
      const next = await evaluate(`(async () => {
        document.querySelector('.option-item[data-key="A"]').click();
        document.querySelector('#next-btn').click();
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        return { index: app.currentIndex, analysis: Boolean(document.querySelector('#analysis-panel.show')) };
      })()`);
      assert.deepEqual(next, { index: 2, analysis: false }, '马上切题时旧解析不得显示到新题');
    } },
  { name: 'lobby-entry', action: 'AbyssUI.openHome()', duration: 600,
    verify: async (evaluate, audit) => {
      assert.deepEqual(audit.homeEntry, { hero: 'mm-home-rise', duration: 0.24, ringDelay: '120ms' });
      assert(await evaluate(home));
      assert.equal(await evaluate("AbyssUI.closeHome(); AbyssUI.openHome(); document.querySelector('.abyss-hero').getAnimations().length"), 0);
      const quick = await evaluate(`(() => {
        const state = () => {
          const button = document.getElementById('abyss-q-wrong');
          return { quiet: button.classList.contains('is-quiet'), box: button.getBoundingClientRect().toJSON() };
        };
        const before = state();
        AbyssUI.closeHome();
        document.querySelector('.option-item[data-key="A"]').click();
        AbyssUI.openHome();
        return { before, after: state() };
      })()`);
      assert(quick.before.quiet && !quick.after.quiet, '新增错题后应恢复快捷入口卡片');
      assert.deepEqual(quick.before.box, quick.after.box, '快捷入口状态变化时保留原占位');
    } },
  { name: 'data-reveal', added: true, mobile: true, duration: 420,
    prepare: "AbyssUI.openHome(); document.querySelector('.abyss-home-scroll').style.maxHeight = '450px'",
    action: "motionAudit.heatBefore = motionAudit.reveals.includes('mm-heat-in'); document.querySelector('.abyss-heat-grid').scrollIntoView({block:'nearest'})",
    verify: async evaluate => {
      assert.equal(await evaluate("document.querySelectorAll('.abyss-heat-grid.is-revealing').length"), 0);
      assert.equal(await evaluate('motionAudit.heatBefore'), false, '视口外的热力图应等到可见时再播放');
      assert(await evaluate("motionAudit.reveals.includes('mm-heat-in')"), '热力图首次进入视口应逐列点亮');
      assert(await evaluate("motionAudit.reveals.includes('mm-grow-inline')"), '章节覆盖率条应生长');
      const replay = await evaluate(`(async () => {
        motionAudit.reveals.length = 0;
        AbyssUI.closeHome();
        AbyssUI.openHome();
        document.querySelector('.abyss-heat-grid').scrollIntoView({block:'nearest'});
        await new Promise(resolve => setTimeout(resolve, 430));
        return motionAudit.reveals.includes('mm-heat-in');
      })()`);
      assert.equal(replay, false, '同一会话不重播学习足迹');
    } },
  { name: 'view-lobby-to-practice', added: true, prepare: 'AbyssUI.openHome()', duration: 400,
    action: click('#abyss-resume-study') + ';' + click('#abyss-resume-study'), verify: viewResult('!' + home) },
  { name: 'view-practice-to-lobby', added: true, duration: 400,
    action: click('#abyss-home-open-btn'), verify: viewResult(home) },
  { name: 'view-mine-to-stats', added: true,
    prepare: "AbyssUI.openHome('today'); document.querySelector('#abyss-home-stats-btn').scrollIntoView({block:'nearest'})", duration: 530,
    action: click('#abyss-home-stats-btn'),
    verify: async (evaluate, audit) => {
      await viewResult(stats + ' && !' + home)(evaluate, audit);
      assert(await evaluate(`document.querySelectorAll('.stats-week-cell').length === 7 &&
        document.querySelectorAll('.stats-bar-col').length === 14 &&
        Boolean(document.querySelector('#stats-goal-plus'))`), '统计分批区域应在录帧期间完整显示');
      await delay(100);
      assert(await evaluate("motionAudit.reveals.includes('mm-grow-block')"), '统计页首次打开应揭晓条形图');
      await evaluate("app.closeStatsScreen(); motionAudit.reveals.length = 0; app.openStatsScreen()");
      assert(!await evaluate("document.querySelector('#stats-screen').classList.contains('is-revealing')"), '统计页第二次打开直接展示数据');
    } }
];

async function waitForApp(evaluate) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await evaluate("Boolean(window.app && app.dom?.cardContainer && window.AbyssUI && document.readyState === 'complete')").catch(() => false)) return;
    await delay(100);
  }
  throw new Error('应用启动超时');
}

async function traceCase(browser, item) {
  const { cdp, evaluate, on, pageErrors, baseUrl } = browser;
  const output = path.join(out, item.name);
  fs.mkdirSync(output, { recursive: true });
  for (const name of fs.readdirSync(output)) {
    if (/^frame-\d+\.jpg$/.test(name)) fs.unlinkSync(path.join(output, name));
  }
  const errorStart = pageErrors.length;
  const mobile = forceMobile || Boolean(item.mobile);
  const rate = noThrottle ? 1 : mobile ? 6 : 4;
  await cdp('Emulation.setCPUThrottlingRate', { rate: 1 });
  await cdp('Emulation.setDeviceMetricsOverride', {
    width: mobile ? 390 : 1440, height: mobile ? 844 : 900,
    mobile, deviceScaleFactor: 1
  });
  await cdp('Page.navigate', { url: baseUrl + '/index.html' });
  await waitForApp(evaluate);
  await evaluate('motionAudit.caseName = ' + JSON.stringify(item.name));
  await evaluate(setup);
  if (item.prepare) await evaluate(item.prepare);
  await delay(1500);
  await cdp('Emulation.setCPUThrottlingRate', { rate });
  const frames = [];
  const captures = [];
  let lastCapture = -Infinity;
  const record = on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    cdp('Page.screencastFrameAck', { sessionId }).catch(() => {});
    const time = metadata.timestamp * 1000;
    frames.push(time);
    if (!item.idle || time - lastCapture >= 1000) {
      lastCapture = time;
      captures.push({ data, time });
    }
  });
  await cdp('Page.startScreencast', { format: 'jpeg', quality: 74, everyNthFrame: 1, maxWidth: 960, maxHeight: 660 });
  await delay(70);
  const taskStart = (await cdp('Performance.getMetrics')).metrics.find(metric => metric.name === 'TaskDuration').value;
  let state;
  try {
    const action = `(() => { motionAudit.slides.length = 0; motionAudit.views.length = 0;
      startMotionTrace(${!item.idle}); ${item.action} })()`;
    await evaluate(action);
    await delay(item.duration);
    if (item.name.startsWith('view-')) {
      for (let retry = 0; retry < 24 && await evaluate("document.body.classList.contains('is-view-transitioning')"); retry++) {
        await delay(50);
      }
    }
    state = await evaluate('finishMotionTrace()');
  } finally {
    await cdp('Page.stopScreencast');
    record();
  }
  const taskEnd = (await cdp('Performance.getMetrics')).metrics.find(metric => metric.name === 'TaskDuration').value;
  const longTasks = state.longTasks.filter(task => task.start < state.end && task.start + task.duration > state.start);
  const offsets = frames.map(time => Math.round(time - frames[0]));
  const rafGaps = state.frames.slice(1).map((time, i) => Math.round(time - state.frames[i]));
  captures.forEach(({data}, i) => fs.writeFileSync(path.join(output, `frame-${String(i + 1).padStart(3,'0')}.jpg`), Buffer.from(data, 'base64')));
  fs.writeFileSync(path.join(output, 'timeline.json'), JSON.stringify({
    screenshotFrames: captures.map(({time}) => Math.round(time - frames[0])), screencastFrames: offsets, rafGaps
  }, null, 2));
  const result = {
    case: item.name, rate, captures: captures.length, observedMs: offsets.at(-1) || 0,
    taskDurationMs: Math.round((taskEnd - taskStart) * 1000), longTasks, longestTaskMs: Math.max(0, ...longTasks.map(task => task.duration)),
    rafGapsOver34ms: rafGaps.filter(gap => gap > 34).length,
    screencastGapsOver34ms: offsets.slice(1).filter((time, i) => time - offsets[i] > 34).length,
    slides: state.slides, views: state.views
  };
  try {
    if (!baseline) await item.verify(evaluate, state);
    assert(captures.length, '动效审计没有收到浏览器帧');
    assert.equal(pageErrors.length, errorStart, pageErrors.slice(errorStart).join('\n'));
  } catch (error) {
    result.failure = error.message;
  }
  result.pageErrors = pageErrors.slice(errorStart);
  result.performanceBudgetPassed = result.longTasks.length === 0 && result.rafGapsOver34ms <= 1 &&
    result.views.every(view => view.finishedMs <= 260);
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(result, null, 2));
  return result;
}

async function verifyFallback({ cdp, evaluate }) {
  for (const level of ['reduced', 'off', 'system', 'unsupported']) {
    const result = await evaluate(`(async () => {
      app.closeStatsScreen();
      AbyssUI.closeHome();
      app.currentIndex = 0;
      app.renderCurrentQuestion();
      motionAudit.views.length = 0;
      motionAudit.slides.length = 0;
      const animate = Element.prototype.animate;
      ${level === 'unsupported' ? 'Element.prototype.animate = undefined;' : ''}
      AbyssUI.setMotionLevel('${['system', 'unsupported'].includes(level) ? 'full' : level}');
      document.querySelector('#next-btn').click();
      const index = app.currentIndex;
      document.querySelector('#abyss-home-open-btn').click();
      const opened = ${home};
      document.querySelector('#abyss-resume-study').click();
      Element.prototype.animate = animate;
      return { index, opened, closed: !${home}, slides: motionAudit.slides.length, views: motionAudit.views.length };
    })()`);
    assert.deepEqual(result, { index: 1, opened: true, closed: true, slides: 0, views: 0 });
    if (level === 'off') await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    if (level === 'system') await cdp('Emulation.setEmulatedMedia', { features: [] });
  }
}

async function verifyMotionReplays({ evaluate }) {
  const result = await evaluate(`(async () => {
    const frame = () => new Promise(requestAnimationFrame);
    const paint = async () => { await frame(); await frame(); await frame(); };
    AbyssUI.setMotionLevel('full');
    app.renderCurrentQuestion();
    AbyssUI.closeHome();
    const next = [...document.querySelectorAll('#next-btn, #corner-next-btn, #companion-next-btn')]
      .find(button => button.getClientRects().length);
    app.showAdvanceProgress(900);
    await paint();
    const firstCountdown = next.getAnimations({ subtree: true }).find(animation => animation.animationName === 'mm-next-countdown');
    app.showAdvanceProgress(900);
    await paint();
    const nextCountdown = next.getAnimations({ subtree: true }).find(animation => animation.animationName === 'mm-next-countdown');
    app.showAdvanceProgress(900);
    app.cancelPracticeAdvance();
    await paint();
    const canceled = !document.querySelector('.is-auto-advancing');

    
    AbyssUI.openHome();
    await new Promise(resolve => setTimeout(resolve, 650));
    const pill = document.querySelector('.abyss-tabbar .lg-travel-pill');
    const clickTab = name => document.querySelector('[data-abyss-tab="' + name + '"]').click();
    clickTab('lobby');
    await paint();
    const firstTravel = pill.classList.contains('is-traveling');
    let restarted = false;
    const observer = new MutationObserver(records => {
      restarted ||= records.some(record =>
        record.oldValue.split(' ').includes('is-traveling') && !pill.classList.contains('is-traveling'));
    });
    observer.observe(pill, { attributes: true, attributeOldValue: true, attributeFilter: ['class'] });
    clickTab('mine');
    await paint();
    await frame();
    observer.disconnect();
    const nextTravel = pill.classList.contains('is-traveling');
    return {
      countdown: Boolean(firstCountdown && nextCountdown && firstCountdown !== nextCountdown),
      canceled,
      travel: firstTravel && restarted && nextTravel
    };
  })()`);
  assert.deepEqual(result, { countdown: true, canceled: true, travel: true });
}

async function main() {
  const plan = cases.filter(item => (!baseline || !item.added) && (!selected.length || selected.includes(item.name)));
  assert(plan.length, '未选中动效审计场景');
  const report = await withBrowserAudit(out, async browser => {
    await browser.cdp('Performance.enable');
    await browser.cdp('Page.addScriptToEvaluateOnNewDocument', { source: '(' + instrumentPage.toString() + ')()' });
    const results = [];
    for (const item of plan) {
      const result = await traceCase(browser, item);
      results.push(result);
      console.log(`${item.name}: ${result.failure || result.captures + ' 帧，' + result.longTasks.length + ' 个长任务'}`);
    }
    if (!baseline && !selected.length) {
      await verifyFallback(browser);
      await verifyMotionReplays(browser);
    }
    return results;
  });
  fs.writeFileSync(path.join(out, selected.length ? 'selected-report.json' : 'report.json'), JSON.stringify(report, null, 2));
  assert.equal(report.filter(item => item.failure).length, 0, '动效行为断言失败');
  if (!baseline) {
    const missed = report.filter(item => !item.performanceBudgetPassed);
    if (missed.length) console.log('本机录帧性能预算超出，用例及实测数值见报告：' + missed.map(item => item.case).join(', '));
    if (strict) assert.equal(missed.length, 0, '录帧长任务、帧间隔或共享过渡端到端耗时超出预算');
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
