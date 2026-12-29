#!/usr/bin/env node
// ==========================================================================
// QuizShell · 双视口 × 明暗模式视觉回归验收闭环 (visual_audit_matrix.js)
// --------------------------------------------------------------------------
// 借鉴 Playwright + gemini-frontend-design 构建后双视口视觉自检理念：
//   - 2 个视口：手机竖屏 (390×844) + 桌面宽屏 (1440×900)
//   - 2 套主题：light (晴空) / dark (深海)
//   - 自动断言：零 JS 错误、无水平溢出、固定页眉不遮挡题干、Sonner Toast 堆叠 ≤ 3、
//               工具下拉菜单不溢出视口、模态框 Tab 焦点锁定正常
//   - 输出截图与 JSON 报告至 D:\quizshell\build_temp\visual-audit\
// ==========================================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { withBrowserAudit } = require('./browser_audit_session');
const assert = require('node:assert/strict');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'build_temp', 'visual-audit');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
  { name: 'desktop', width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }
];

const style = 'apple';
const THEMES = ['light', 'dark'];

function measureContrast(selector) {
  const inner = document.querySelector(selector);
  const rgb = color => color.match(/[0-9.]+/g).map(Number);
  const lum = channels => channels.slice(0,3).reduce((sum,n,i) => {
    const c = n / 255;
    return sum + [.2126,.7152,.0722][i] * (c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
  }, 0);
  let bg = [255,255,255], opacity = 1;
  const layers = [];
  for (let el = inner; el; el = el.parentElement) {
    const cs = getComputedStyle(el);
    opacity *= Number(cs.opacity);
    layers.unshift(rgb(cs.backgroundColor));
  }
  for (const color of layers) {
    const alpha = color[3] ?? 1;
    bg = bg.map((ch,i) => alpha * color[i] + (1-alpha) * ch);
  }
  const a = lum(rgb(getComputedStyle(inner).color)), b = lum(bg);
  return {opacity, ratio: (Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
}

function measureMobileCanvas(home) {
  const header = document.querySelector(home ? '#abyss-home-view .abyss-shell-header' : '.app-header');
  const canvas = document.querySelector(home ? '#abyss-home-view' : 'body');
  const a = getComputedStyle(header), b = getComputedStyle(canvas);
  return { header: a.backgroundColor, canvas: b.backgroundColor,
    headerImage: a.backgroundImage, canvasImage: b.backgroundImage,
    border: a.borderBottomWidth, shadow: a.boxShadow };
}

async function main() {
  await withBrowserAudit(OUT, async ({ cdp, evaluate, pageErrors, baseUrl }) => {
    let shotCount = 0;
    const comparisons = {};
    const { readBaseline, compareStyles } = require('./css_baseline_compare');
    const baseline = process.env.QUIZSHELL_CSS_BASELINE && readBaseline(process.env.QUIZSHELL_CSS_BASELINE);
    const candidate = baseline && readBaseline(ROOT);
    // 专项路径会提前返回，独立报告避免覆盖常规矩阵的基线结果。
    const verifyBaseline = (suite = '') => {
      if (!baseline) return;
      const file = suite ? 'baseline-' + suite + '.json' : 'baseline.json';
      fs.writeFileSync(path.join(OUT, file), JSON.stringify(comparisons, null, 2));
      const changed = Object.keys(comparisons).filter(name => comparisons[name].changes.length);
      assert.deepEqual(changed, [], '样式与布局差异详见 ' + file);
    };
    const saveShot = async (filename) => {
      const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
      if (baseline) {
        const key = Object.hasOwn(comparisons, filename) ? filename + '#' + (shotCount + 1) : filename;
        comparisons[key] = await evaluate('(' + compareStyles.toString() + ')(' + JSON.stringify(baseline) + ',' + JSON.stringify(candidate) + ')');
      }
      shotCount++;
      const filePath = path.join(OUT, filename);
      fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
      return filePath;
    };

    // 先验证开发期组件预览台无报错、无横向溢出
    await cdp('Emulation.setDeviceMetricsOverride', VIEWPORTS[0]);
    await cdp('Page.navigate', { url: `${baseUrl}/tools/ui_playground.html` });
    // 并行回归时导航完成与两份 CSS 加载完成可能相隔数帧。
    const ready = () => location.pathname.endsWith('/tools/ui_playground.html') &&
      document.readyState === 'complete' &&
      ['style.css', 'ui_refine.css'].every(file =>
        [...document.querySelectorAll('link[rel="stylesheet"]')].some(link =>
          link.sheet && new URL(link.href).pathname.endsWith('/' + file)));
    const deadline = Date.now() + 10000;
    while (!await evaluate('(' + ready + ')()')) {
      assert(Date.now() < deadline, '组件预览台或样式表加载超时');
      await delay(100);
    }
    await delay(100);
    const pgMetrics = await evaluate(`(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      title: document.title
    }))()`);
    assert(pgMetrics.scrollW <= pgMetrics.innerW + 1, `ui_playground 窄屏横向溢出: ${pgMetrics.scrollW} > ${pgMetrics.innerW}`);
    await saveShot('playground_mobile_light.png');

    // 加载主应用并注入合成题库，跳过首次须知与新手引导
    await cdp('Emulation.setDeviceMetricsOverride', VIEWPORTS[0]);
    await evaluate("localStorage.setItem('quiz_visual_style', 'nautical'); localStorage.setItem('quiz_theme_mode', 'eye'); localStorage.setItem('quiz_motion_level', 'off')");
    await cdp('Page.navigate', { url: `${baseUrl}/index.html` });
    await delay(1200);

    await evaluate(`(async () => {
      if (localStorage.quiz_theme_mode !== 'light' || app.currentTheme !== 'light' ||
          document.querySelector('[data-mine-style], #header-style-toggle-btn, [data-theme-opt="eye"]') ||
          localStorage.quiz_visual_style !== 'apple' || document.body.dataset.style !== 'apple' || document.documentElement.dataset.style !== 'apple' ||
          AbyssUI.getMotionLevel() !== 'off') throw Error('历史风格迁移或首屏动效恢复失败');
      AbyssUI.setMotionLevel('full');
      const hideIds = ['app-splash', 'app-notice-screen', 'onboarding-overlay', 'shell-empty-state'];
      hideIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) { el.classList.remove('open', 'notice-visible', 'show'); el.style.display = 'none'; }
      });
      const bank = {
        id: 'visual-audit-bank',
        name: '视觉验收合成题库',
        chapters: [{ id: 'ch1', name: '第一章 核心原理' }],
        questions: [
          {
            id: 'vq1',
            chapterId: 'ch1',
            type: 'single',
            question: '离心泵启动前必须灌泵排气，主要是为了防止出现（ ）。',
            answer: 'B',
            analysis: '启动前泵壳内充满空气会导致叶轮中心无法形成足够真空，从而产生气缚。',
            options: [
              { key: 'A', text: '汽蚀现象' },
              { key: 'B', text: '气缚现象' },
              { key: 'C', text: '水击现象' },
              { key: 'D', text: '喘振现象' }
            ]
          },
          {
            id: 'vq2',
            chapterId: 'ch1',
            type: 'single',
            question: '关于冷却系统膨胀水箱的主要作用，以下说法正确的是（ ）。',
            answer: 'A',
            analysis: '膨胀水箱用于补水、容纳热膨胀并维持循环泵吸入正压。',
            options: [
              { key: 'A', text: '补水并维持循环泵吸入端正压' },
              { key: 'B', text: '降低冷却水沸点' }
            ]
          }
        ]
      };
      app.banks = [bank];
      app.currentBankId = bank.id;
      app.currentChapterId = 'all';
      app.currentSectionId = null;
      app.filterMode = 'all';
      app.currentList = bank.questions;
      app.currentIndex = 0;
      app.userAnswersMap[bank.id] = {};
      app.userFsrsMap[bank.id] = {};
      app.wrongCountsMap[bank.id] = {};
      app.applyScopeAndRender(false, { freshScope: true });
      if (window.AbyssUI && typeof window.AbyssUI.closeHome === 'function') window.AbyssUI.closeHome();
      return true;
    })()`);

    if (process.argv.includes('--safe-area')) {
      for (const [width,height,safe] of [[390,844,59],[360,740,32],[390,844,0],[320,568,59]]) {
        await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:2,mobile:true});
        await evaluate(`document.documentElement.style.setProperty('--safe-top','${safe}px');
          app.setPracticeToolbarPinned(true);true`);
        await delay(300);
        const top = await evaluate("document.querySelector('#bank-selector-btn').getBoundingClientRect().top");
        assert(top>=safe && top<safe+24,JSON.stringify({width,safe,top}));
        await evaluate('app.setPracticeToolbarPinned(false);true');
        await delay(150);
        const original = await evaluate("document.querySelector('#practice-main').getBoundingClientRect().top");
        assert(original>=safe);
        if (width===390 && safe===59) {
          // Answer the sample question correctly in wrong-answer review to trigger a real toast.
          await evaluate("app.filterMode='wrong';document.querySelector('#options-list [data-key=B]').click();true");
          assert(await evaluate("document.querySelector('#result-banner').classList.contains('is-correct') && app._toastStack.length>0"));
        } else {
          await evaluate("app.showToast('multi-line message '.repeat(4),5000);true");
        }
        const clear = () => evaluate(`(() => {
          const rect=s=>document.querySelector(s).getBoundingClientRect();
          const toast=rect('#app-toast'), main=rect('#practice-main');
          return toast.height>0 && toast.bottom<=main.top && main.height>150 &&
            ['#question-title','#options-list','#analysis-panel'].every(s=>!rect(s).height || rect(s).top>=toast.bottom);
        })()`);
        assert(await clear(),'toast overlaps practice at '+width);
        await evaluate("app.showToast('second',5000);app.showToast('third',5000);app._toastExpanded=true;app._syncToastLayout();true");
        assert(await clear(),'expanded stack overlaps practice at '+width);
        await evaluate("document.querySelector('#exam-screen').classList.add('open');true");
        assert(await evaluate("document.querySelector('#exam-timer').getBoundingClientRect().top>=document.querySelector('#app-toast').getBoundingClientRect().bottom"));
        await evaluate("document.querySelector('#exam-screen').classList.remove('open');app._toastStack.slice().forEach(t=>t.remove(true));true");
        assert.equal(await evaluate("document.querySelector('#practice-main').getBoundingClientRect().top"),original);
        for(const selector of ['#exam-screen .exam-header-row','#bank-cloud-screen .bc-header button',
          '#ai-note-picker-modal .modal-header button','#exam-setup-modal .exam-setup-hero h3']) {
          const y=await evaluate(`(() => {
            const el=document.querySelector('${selector}'),screen=el.closest('.modal-overlay,.bank-cloud-screen,.exam-screen');
            screen.classList.add('open');
            screen.style.display='flex';
            const y=el.getBoundingClientRect().top;
            screen.classList.remove('open');
            screen.style.removeProperty('display');
            return y;
          })()`);
          assert(y>=safe,selector+' '+y+' < '+safe);
        }
      }
      assert.deepEqual(pageErrors,[]);
      console.log('Safe area and answer toast checks passed');
      return;
    }
    if (process.argv.includes('--routes')) {
      await require('./lobby_routes_browser')({ cdp, evaluate, delay, pageErrors, saveShot });
      return verifyBaseline('routes');
    }
    if (process.argv.includes('--ice')) {
      await require('./ice_lobby_browser')({ cdp, evaluate, saveShot, delay, pageErrors });
      return verifyBaseline('ice');
    }
    if (process.argv.includes('--toolbar')) {
      await require('./full_canvas_toolbar_browser')({ cdp, evaluate, saveShot, delay, pageErrors, out: OUT });
      return verifyBaseline('toolbar');
    }
    // 常规矩阵固定展开工具栏以验收全部入口；默认收起另由 --toolbar 验收。
    await evaluate('app.setPracticeToolbarPinned(true);true');
    if (process.argv.includes('--optics')) {
      await require('./optical_controls_browser')({ cdp, evaluate, saveShot, delay, pageErrors, out: OUT, viewports: VIEWPORTS });
      return verifyBaseline('optics');
    }
    if (process.argv.includes('--flows')) {
      await require('./practice_home_flows')({ cdp, evaluate, baseUrl, saveShot, delay, pageErrors,
        out: OUT, root: ROOT, viewports: VIEWPORTS });
      return verifyBaseline('flows');
    }

    const matrixResults = [];
    const contrastChecks = [];

    for (const vp of VIEWPORTS) {
      await cdp('Emulation.setDeviceMetricsOverride', vp);
      await delay(250);

      for (const theme of THEMES) {
        const prefix = vp.name + '_' + theme;
        await evaluate(`(() => {
          app.setTheme(${JSON.stringify(theme)});
          app.currentIndex = 0;
          app.userAnswersMap[app.currentBankId] = {};
          app.renderCurrentQuestion();
          return true;
        })()`);
        await delay(220);

        const opticalPalette = await evaluate("['--optic-accent','--optic-chroma'].map(key=>getComputedStyle(document.body).getPropertyValue(key).trim())");
        assert.deepEqual(opticalPalette, theme === 'light' ? ['#2563c7', '#63a4ff'] : ['#4f94f9', '#82bcff'], prefix + ' 局部光效色板');

        // 1. 练习页答前 + 几何溢出断言
        const beforeCheck = await evaluate(`(() => {
          const scrollW = document.documentElement.scrollWidth;
          const innerW = window.innerWidth;
          const header = document.querySelector('.top-header, header.app-header');
          const title = document.getElementById('question-title');
          const hRect = header ? header.getBoundingClientRect() : null;
          const tRect = title ? title.getBoundingClientRect() : null;
          const headerOverlapsTitle = Boolean(hRect && tRect && hRect.height > 0 && tRect.height > 0 && tRect.top < hRect.bottom - 2);
          const card = document.querySelector('#card-container').getBoundingClientRect();
          const dock = document.querySelector('.bottom-dock-inner').getBoundingClientRect();
          const last = document.querySelector('#options-list .option-item:last-child').getBoundingClientRect();
          return { scrollW, innerW, headerOverlapsTitle, left: card.left, right: card.right,
            gap: dock.top - card.bottom, tail: dock.top - last.bottom };
        })()`);

        assert(
          beforeCheck.scrollW <= beforeCheck.innerW + 1,
          `[${vp.name}/${theme}] 答前页横向溢出: ${beforeCheck.scrollW} > ${beforeCheck.innerW}`
        );
        assert(
          !beforeCheck.headerOverlapsTitle,
          `[${vp.name}/${theme}] 固定页眉遮挡了题干首行`
        );
        if (vp.mobile) {
          const { left, right, innerW, gap, tail } = beforeCheck;
          assert(left >= 0 && left <= 16 && innerW - right >= 0 && innerW - right <= 16, prefix + ' 题卡两侧未铺满');
          assert(gap >= 0 && tail >= 0, JSON.stringify(beforeCheck));
        }
        if (theme === 'light') {
          const palette = await evaluate("['#card-container','#options-list .option-item','#options-list .option-key'].map(q => {const s=getComputedStyle(document.querySelector(q)); return [s.backgroundColor,s.borderTopColor,s.color]})");
          assert.equal(palette[0][0], vp.mobile ? 'rgba(0, 0, 0, 0)' : 'rgb(255, 255, 255)', prefix + ' 题卡背景');
          assert.equal(palette[1][0], 'rgb(255, 255, 255)', prefix + ' 选项背景');
          assert.equal(palette[1][1], 'rgb(220, 231, 246)', prefix + ' 选项边框');
          assert.equal(palette[2][0], 'rgb(240, 245, 252)', prefix + ' 中性字母键');
          assert.equal(palette[2][2], 'rgb(53, 87, 138)', prefix + ' 字母键文字');
        }
        if (theme === 'dark') {
          const night = await evaluate("({card:getComputedStyle(document.querySelector('#card-container')).backgroundColor, key:getComputedStyle(document.querySelector('#options-list .option-key')).backgroundColor})");
          assert.equal(night.card, vp.mobile ? 'rgba(0, 0, 0, 0)' : 'rgb(18, 29, 51)', prefix + ' 夜间石墨题卡');
          assert.equal(night.key, 'rgb(24, 38, 64)', prefix + ' 夜间中性字母键');
        }
        if (vp.mobile) {
          const chrome = await evaluate(`(${measureMobileCanvas})(false)`);
          assert.equal(chrome.header, chrome.canvas, prefix + ' 顶栏与画布必须同色');
          assert.equal(chrome.headerImage, 'none');assert.equal(chrome.canvasImage, 'none');
          assert.equal(chrome.border, '0px');assert.equal(chrome.shadow, 'none');
        }
        const beforeShot = `${prefix}_practice_before.png`;
        await saveShot(beforeShot);
        {
          for (const part of ['.dock-sheet-text', '.dock-sheet-progress']) {
            const check = await evaluate(`(${measureContrast})('#open-sheet-view-btn ${part}')`);
            assert(check.ratio >= 4.5, prefix + ' 答题卡对比度不足 ' + part + JSON.stringify(check));
          }
        }

        // 2. 练习页答后 + Sonner 3 条堆叠 Toast 检查
        const afterCheck = await evaluate(`(async () => {
          app.autoNextCorrect = true;
          app.handleOptionClick('B');
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
          if (!document.querySelector('.is-auto-advancing') || !document.querySelector('#practice-advance').hidden)
            throw Error('按钮倒计时未启动或浮动条仍可见');
          if (!document.querySelector('#analysis-panel.is-correct-compact #analysis-content.collapsed'))
            throw Error('答对解析应默认折叠');
          app.showToast('验收提示 1', 650);
          app.showToast('验收提示 2', 650);
          app.showToast('验收提示 3（带动作）', 650, { label: '撤销', handler: () => {} });
          app.showToast('验收提示 4（应挤出最早项）', 650);
          const toast = document.getElementById('app-toast');
          const items = toast ? toast.querySelectorAll('.app-toast-item') : [];
          const rect = toast ? toast.getBoundingClientRect() : null;
          return {
            scrollW: document.documentElement.scrollWidth,
            innerW: window.innerWidth,
            toastCount: items.length,
            toastInViewport: Boolean(rect && rect.left >= -1 && rect.right <= window.innerWidth + 1)
          };
        })()`);

        assert(afterCheck.scrollW <= afterCheck.innerW + 1, `[${vp.name}/${theme}] 答后页横向溢出`);
        assert.equal(afterCheck.toastCount, 3, `[${vp.name}/${theme}] Sonner Toast 堆叠上限应严格为 3 条`);
        assert(afterCheck.toastInViewport, `[${vp.name}/${theme}] Toast 不应溢出视口左右边界`);

        const afterShot = `${prefix}_practice_after.png`;
        await delay(300);
        const guidance = await evaluate(`(() => {
          const button = [...document.querySelectorAll('.is-auto-advancing')].find(node => node.getClientRects().length);
          const toast = document.querySelector('#app-toast').getBoundingClientRect();
          const title = document.querySelector('#question-title').getBoundingClientRect();
          const fill = button && getComputedStyle(button,'::before');
          const safe = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0;
          const clear = Math.abs(toast.top - safe - 12) <= 1 &&
            Math.abs(toast.left + toast.width / 2 - innerWidth / 2) <= 1;
          if (/现象\\s*现象/.test(document.querySelector('#question-title').textContent)) throw Error('填入选项后题干重复');
          return {fill: fill?.animationName, opacity: fill?.opacity, clear};
        })()`);
        assert(guidance.clear && guidance.fill === 'mm-next-countdown' && guidance.opacity === '1', prefix + JSON.stringify(guidance));
        await saveShot(afterShot);
        await evaluate(`app.cancelPracticeAdvance(); app.autoNextCorrect = false; true`);
        await delay(550);
        for (const kind of ['wrong','missed']) {
          const result = await evaluate(`(async () => {
            const multi = '${kind}' === 'missed';
            const original = app.currentList[0];
            if (multi) app.currentList[0] = {...original, id:'multi-audit', type:'multiple', answer:'BC',
              question:'以下哪些属于偶数？', analysis:'偶数能被 2 整除，4 和 8 都符合条件。',
              options:['3','4','8','9'].map((text,i) => ({key:'ABCD'[i], text}))};
            app.userAnswersMap[app.currentBankId] = {};
            app.renderCurrentQuestion();
            const y = scrollY;
            app.handleOptionClick('A');
            if (multi) { app.handleOptionClick('B'); app.submitMultipleChoice(); }
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
            await new Promise(resolve => setTimeout(resolve, 360));
            app.currentList[0] = original;
            const rect = document.querySelector('#options-list').getBoundingClientRect();
            const outer = document.querySelector('.card-main-col').getBoundingClientRect();
            const side = document.querySelector('#practice-main .dl-pane-analysis').getBoundingClientRect();
            // 当前题面支持通栏上下排列及左右分栏，按实际容器校验间距与边界。
            const stacked = Math.abs(side.left-rect.left)<1 && Math.abs(side.width-rect.width)<1 &&
              Math.abs(side.top-rect.bottom-24)<1;
            const split = Math.abs(side.left-rect.right-24)<1 && side.width>0 && side.right<=outer.right+1;
            const centered = innerWidth < 960 || (Math.abs(rect.left-outer.left)<1 && (stacked || split));
            return {
              badge: document.querySelector(multi ? '.missed .option-missed-badge' : '.correct .option-correct-badge')?.textContent,
              wrong: !!document.querySelector('#options-list .wrong.user-selected'),
              expanded: !document.querySelector('#analysis-content.collapsed'),
              stable: scrollY === y && !document.querySelector('.is-auto-advancing'),
              centered, width: rect.width, overflow: document.documentElement.scrollWidth - innerWidth
            };
          })()`);
          assert.equal(result.badge, kind === 'missed' ? '漏选' : '正确答案', prefix + JSON.stringify(result));
          assert(result.wrong && result.expanded && result.stable && result.centered && result.overflow <= 1 && result.width > 0, JSON.stringify(result));
          await delay(400);
          if (kind === 'wrong') {
            const contrast = await evaluate(`(${measureContrast})('#analysis-content-inner')`);
            assert(contrast.opacity === 1 && contrast.ratio >= 4.5, prefix + JSON.stringify(contrast));
            contrastChecks.push({prefix, ...contrast});
          }
          const feedback = await evaluate(`(() => {
            const box = selector => document.querySelector(selector).getBoundingClientRect().toJSON();
            const aligned = (a, b) => Math.abs((a.top + a.bottom) - (b.top + b.bottom)) < 4;
            const status = box('#result-banner');
            const dock = box('.bottom-dock-inner');
            const note = box('.analysis-note-empty-card');
            if (innerWidth >= 768) return aligned(box('.dock-sheet-text'), box('.dock-sheet-progress'));
            const main = document.querySelector('#practice-main'), previous = main.scrollTop;
            const visibleAligned = selector => { const r = box(selector); return r.height === 0 || aligned(status, r); };
            const labelsAligned = visibleAligned('.correct-answer-display') && aligned(box('#practice-reading-actions'), box('#practice-result-more'));
            // 工具栏展开会减小滚动区；验证最后一项可滚到安全区域，不要求长内容强塞进首屏。
            if (note.bottom + 16 > dock.top) main.scrollTo({top:previous + note.bottom + 16 - dock.top,behavior:'instant'});
            // scrollTop 取整，12px 安全间距最多允许不足一个 CSS 像素的舍入误差。
            const reachable = box('.bottom-dock-inner').top - box('.analysis-note-empty-card').bottom > 12 - 1;
            const gap = box('.bottom-dock-inner').top - box('.analysis-note-empty-card').bottom;
            main.scrollTo({top:previous,behavior:'instant'});
            if (note.height > 0 && reachable && labelsAligned) return true;
            return {gap, labelsAligned, status, note, dock, answer:box('.correct-answer-display'),
              reading:box('#practice-reading-actions'), more:box('#practice-result-more'),
              scrollHeight:main.scrollHeight, clientHeight:main.clientHeight};
          })()`);
          if (feedback !== true) await saveShot(prefix + '_geometry_failure.png');
          assert.equal(feedback, true, prefix + ' ' + kind + ' feedback/dock geometry ' + JSON.stringify(feedback));
          if (kind === 'wrong') {
            const correct = await evaluate("(() => { const s = getComputedStyle(document.querySelector('#options-list .option-item.correct')); return { bg: s.backgroundColor, border: s.borderTopColor }; })()");
            assert.equal(correct.bg, theme === 'dark' ? 'rgba(79, 148, 249, 0.14)' : 'rgb(234, 242, 255)', prefix + ' 正确项应使用 DESIGN v2.2 的 answer-fill');
            assert.equal(correct.border, theme === 'dark' ? 'rgb(79, 148, 249)' : 'rgb(99, 164, 255)', prefix + ' 正确项应使用 DESIGN v2.2 的 answer-line');
          }
          await saveShot(prefix + '_practice_' + kind + '.png');
        }
        await evaluate(`app.wrongCountsMap[app.currentBankId] = {}; true`);

        matrixResults.push({
          viewport: vp.name,
          theme,
          style, beforeShot,
          afterShot,
          scrollW: afterCheck.scrollW,
          innerW: afterCheck.innerW,
          toastCount: afterCheck.toastCount
        });
      }
    }

    // 同一份练习数据在各风格下应显示完整的学习统计。
    for (const vp of VIEWPORTS) {
      await cdp('Emulation.setDeviceMetricsOverride', vp);
      for (const theme of THEMES) {
        await evaluate(`app.setTheme('${theme}'); app.openStatsScreen(); true`);
        await delay(350);
        const ok = await evaluate(`(() => {
          const hero = document.querySelector('#stats-screen.open .stats-hero-card');
          return hero && hero.offsetWidth > 0 && hero.scrollWidth <= hero.clientWidth + 1 &&
            hero.querySelectorAll('.stats-week-cell').length === 7;
        })()`);
        assert(ok, [vp.name, style, theme, '统计页首卡异常'].join('/'));
        await saveShot([vp.name, style, theme, 'stats.png'].join('_'));
        await evaluate('app.closeStatsScreen(); true');
      }
    }

    // 3. 验证 390px 手机下工具下拉菜单防溢出、底栏不遮挡末项选项、首页驾驶舱、空状态页与弹窗展开态
    await cdp('Emulation.setDeviceMetricsOverride', VIEWPORTS[0]);
    await delay(150);
    const extraChecks = {};

    const ddCheck = await evaluate(`(() => {
      const btn = document.getElementById('question-more-btn');
      const dd = document.getElementById('question-more-dropdown');
      if (!btn || !dd) return { skipped: true };
      btn.click();
      const r = dd.getBoundingClientRect();
      const ok = r.width === 0 || (r.left >= 0 && r.right <= window.innerWidth + 1);
      btn.click();
      return { skipped: false, ok, left: Math.round(r.left), right: Math.round(r.right), innerW: window.innerWidth };
    })()`);
    if (!ddCheck.skipped) {
      assert(ddCheck.ok, `更多工具下拉菜单溢出 390px 视口: left=${ddCheck.left}, right=${ddCheck.right}, innerW=${ddCheck.innerW}`);
    }

    // 底栏不遮挡最后一项选项断言（滚动至页面底部后检查末项选项底部位于底栏上方）
    const dockClearCheck = await evaluate(`(() => {
      app.currentIndex = 0;
      app.userAnswersMap[app.currentBankId] = {};
      app.renderCurrentQuestion();
      window.scrollTo(0, document.documentElement.scrollHeight);
      const opts = document.querySelectorAll('#options-list .option-item');
      const lastOpt = opts[opts.length - 1];
      const dock = document.querySelector('.bottom-dock-wrap, .bottom-dock, #bottom-dock');
      if (!lastOpt || !dock) return { skipped: true };
      const lr = lastOpt.getBoundingClientRect();
      const dr = dock.getBoundingClientRect();
      return {
        skipped: false,
        ok: dr.height === 0 || lr.bottom <= dr.top + 4,
        lastOptBottom: Math.round(lr.bottom),
        dockTop: Math.round(dr.top)
      };
    })()`);
    assert(!dockClearCheck.skipped, '手机底栏不遮挡断言不应被跳过（未匹配到底栏或选项元素）');
    assert(
      dockClearCheck.ok,
      `手机底栏遮挡了最后一项选项: lastOptBottom=${dockClearCheck.lastOptBottom} > dockTop=${dockClearCheck.dockTop}`
    );
    extraChecks.dockClear = dockClearCheck;

    // 首页驾驶舱（390px 日间 + 1440px 深海）
    const homeShots = [];
    for (const vp of VIEWPORTS) for (const theme of THEMES) {
      await cdp('Emulation.setDeviceMetricsOverride', vp);
      await evaluate(`(() => {
        app.setTheme(${JSON.stringify(theme)});
        if (window.AbyssUI && typeof window.AbyssUI.openHome === 'function') window.AbyssUI.openHome();
        return true;
      })()`);
      await delay(550);
      if (vp.mobile) {
        const chrome = await evaluate(`(${measureMobileCanvas})(true)`);
        assert.equal(chrome.header, chrome.canvas, '首页顶栏与画布必须同色 ' + theme);
        assert.equal(chrome.headerImage, 'none');assert.equal(chrome.canvasImage, 'none');
        assert.equal(chrome.border, '0px');assert.equal(chrome.shadow, 'none');
      }
      const homeCheck = await evaluate(`(() => {
        const host = document.getElementById('abyss-home-content');
        const palette = getComputedStyle(host);
        const resume = getComputedStyle(document.getElementById('abyss-resume-study'));
        return {
          daylight: {
            primary: palette.getPropertyValue('--primary').trim(),
            surface: palette.getPropertyValue('--surface').trim(),
            heading: getComputedStyle(document.getElementById('abyss-hero-bank-chip')).color,
            action: resume.backgroundImage,
            label: resume.color
          },
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
          hostOverflow: host ? Math.max(0, host.scrollWidth - host.clientWidth) : 0
        };
      })()`);
      assert(homeCheck.scrollW <= homeCheck.innerW + 1 && homeCheck.hostOverflow <= 1, `[home/${vp.name}/${theme}] 首页驾驶舱横向溢出`);
      if (theme === 'light') {
        assert.equal(homeCheck.daylight.primary, '#2563c7');
        assert.equal(homeCheck.daylight.surface, '#ffffff');
        assert.equal(homeCheck.daylight.label, 'rgb(255, 255, 255)');
      }
      const quietContrast = await evaluate(`(${measureContrast})('#abyss-q-wrong small')`);
      assert(quietContrast.opacity === 1 && quietContrast.ratio >= 4.5, `[home/${vp.name}/${style}/${theme}] ${JSON.stringify(quietContrast)}`);
      const quietSurface = await evaluate(`(() => {
        const css = getComputedStyle(document.getElementById('abyss-q-wrong'));
        return [css.backgroundColor, css.borderTopColor, css.boxShadow];
      })()`);
      assert.deepEqual(quietSurface, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', 'none'], '空态入口应隐去卡片表面');
      contrastChecks.push({ prefix: `home/${vp.name}/${style}/${theme}`, ...quietContrast });
      const shotName = `${vp.name}_${theme}_home.png`;
      await saveShot(shotName);
      homeShots.push({ viewport: vp.name, style, theme, shot: shotName });
      await evaluate(`(() => { if (window.AbyssUI && typeof window.AbyssUI.closeHome === 'function') window.AbyssUI.closeHome(); })()`);
    }
    extraChecks.homeShots = homeShots;
    // 在同一天的模拟打卡中检查跨半圆、倒退、相同进度重绘和减弱动效。
    const ringCheck = async (level, done, expected) => {
      const state = await evaluate(`(() => {
        AbyssUI.setMotionLevel('${level}');
        const original = { target: app.dailyGoal, stats: app.dailyStatsMap[app.getTodayKey()] };
        try {
          app.dailyGoal = 4; app.dailyStatsMap[app.getTodayKey()] = { a: ${done}, c: 0 };
          AbyssUI.switchTab('today');
          const ring = document.querySelector('.abyss-daily-ring svg');
          const arcs = [...ring.querySelectorAll('.daily-arc')];
          return {percent: Number(ring.dataset.percent),
            moving: arcs.filter(arc => getComputedStyle(arc).animationName === 'daily-arc-turn').length};
        } finally {
          app.dailyGoal = original.target; app.dailyStatsMap[app.getTodayKey()] = original.stats;
        }
      })()`);
      assert.deepEqual(state, {percent: done * 25, moving: expected});
      await delay(200);
    };
    await evaluate("app.setTheme('light'); AbyssUI.openHome(); true");
    await ringCheck('off', 0, 0);
    await ringCheck('full', 3, 2);
    await saveShot('desktop_daily_75.png');
    await ringCheck('full', 3, 0);
    await ringCheck('full', 1, 2);
    await ringCheck('reduced', 4, 0);
    await ringCheck('off', 2, 0);
    await cdp('Emulation.setEmulatedMedia', {features: [{name:'prefers-reduced-motion', value:'reduce'}]});
    await ringCheck('full', 4, 0);
    await cdp('Emulation.setEmulatedMedia', {features: []});
    await evaluate('AbyssUI.closeHome(); true');
    for (const vp of VIEWPORTS) {
      await cdp('Emulation.setDeviceMetricsOverride', vp);
      await evaluate(`app.setTheme('light'); AbyssUI.openHome(); true`);
      for (const tab of ['today','lobby']) {
        await evaluate(`AbyssUI.switchTab('${tab}'); true`);
        await delay(350);
        await saveShot(vp.name + '_' + tab + '.png');
        assert(await evaluate(`document.getElementById('abyss-home-content').scrollWidth <= innerWidth + 1`));
      }
      const synced = await evaluate(`(() => {
        AbyssUI.switchTab('today');
        document.getElementById('abyss-mine-settings').click();
        const drawer = document.querySelector('#settings-motion');
        drawer.querySelector('[data-motion-level="reduced"]').click();
        const reduced = AbyssUI.getMotionLevel() === 'reduced' && localStorage.quiz_motion_level === 'reduced';
        drawer.querySelector('[data-motion-level="off"]').click();
        const off = drawer.querySelector('[data-motion-level="off"]').ariaPressed === 'true' && localStorage.quiz_motion_level === 'off';
        AbyssUI.setMotionLevel('full');
        app.closeSettingsDrawer();
        AbyssUI.switchTab('today');
        AbyssUI.closeHome();
        return reduced && off && AbyssUI.getMotionLevel() === 'full';
      })()`);
      assert(synced, '动效设置未同步');
    }

    extraChecks.homeActions = await evaluate(`(async () => {
      AbyssUI.openHome();
      const chip = document.querySelector('#abyss-set-exam-btn');
      chip.click();
      const dateOpen = document.querySelector('#abyss-exam-date-inline').getBoundingClientRect().height > 0;
      chip.click();
      document.querySelector('#abyss-open-checkin').click();
      while (document.body.classList.contains('is-view-transitioning')) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      const checkin = app.dom.statsScreen.classList.contains('open');
      app.closeStatsScreen();
      return {dateOpen, checkin};
    })()`);
    assert.deepEqual(extraChecks.homeActions, {dateOpen:true, checkin:true});
    await delay(2500);

    // 笔记弹窗展开态（390px 日间主题）
    await cdp('Emulation.setDeviceMetricsOverride', VIEWPORTS[0]);
    await evaluate(`(() => {
      document.documentElement.setAttribute('data-theme', 'light');
      document.body.setAttribute('data-theme', 'light');
      if (typeof app.openNoteModal === 'function') app.openNoteModal();
      return true;
    })()`);
    await delay(220);
    const modalCheck = await evaluate(`(() => {
      const box = document.querySelector('#note-modal .modal-dialog');
      const r = box ? box.getBoundingClientRect() : null;
      return {
        open: Boolean(document.getElementById('note-modal')?.classList.contains('open')),
        fits: Boolean(r && r.left >= -1 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1)
      };
    })()`);
    assert(modalCheck.open && modalCheck.fits, '390px 下笔记弹窗应正常展开且不溢出视口');
    await saveShot('mobile_light_modal_open.png');
    await evaluate(`(() => { if (typeof app.closeNoteModal === 'function') app.closeNoteModal(); })()`);
    extraChecks.modalOpen = modalCheck;

    // 空状态导入屏精修版（390px 日间主题）
    await evaluate(`(() => {
      document.documentElement.setAttribute('data-theme', 'light');
      document.body.setAttribute('data-theme', 'light');
      const el = document.getElementById('shell-empty-state');
      if (el) el.style.display = 'flex';
      return true;
    })()`);
    await delay(180);
    const emptyCheck = await evaluate(`(() => {
      const inner = document.querySelector('#shell-empty-state .shell-empty-inner');
      const r = inner ? inner.getBoundingClientRect() : null;
      return {
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
        fits: Boolean(r && r.left >= 0 && r.right <= window.innerWidth + 1)
      };
    })()`);
    assert(emptyCheck.scrollW <= emptyCheck.innerW + 1 && emptyCheck.fits, '空状态导入屏不应溢出 390px 视口');
    await saveShot('mobile_light_empty_state.png');
    await evaluate(`(() => { const el = document.getElementById('shell-empty-state'); if (el) el.style.display = 'none'; })()`);
    extraChecks.emptyState = emptyCheck;

    assert.equal(pageErrors.length, 0, '视觉验收期间出现未捕获页面异常:\n' + pageErrors.join('\n'));

    verifyBaseline();
    const reportPath = path.join(OUT, 'report.json');
    fs.writeFileSync(reportPath, JSON.stringify({
      ok: true,
      timestamp: new Date().toISOString(),
      matrixCount: matrixResults.length, shotCount, contrastChecks,
      playground: pgMetrics,
      dropdown: ddCheck,
      extraChecks,
      results: matrixResults
    }, null, 2));

    console.log(`✅ 双视口 × 明暗模式全场景视觉验收通过（${matrixResults.length} 组练习矩阵 + 统计/首页/弹窗/空状态/预览台，共 ${shotCount} 张截图输出至 build_temp/visual-audit/）`);
  });
}

main().catch((err) => {
  console.error('❌ 视觉验收失败:', err && err.stack ? err.stack : err);
  process.exit(1);
});
