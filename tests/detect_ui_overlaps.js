const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const HTML_PATH = 'file:///' + path.resolve(__dirname, '../index.html').replace(/\\/g, '/');
const USER_DATA = path.resolve(__dirname, '../build_temp/.temp_edge_profile');

async function wait(ms) {
  return new Promise(res => setTimeout(res, ms));
}

async function getWsUrl(port = 9222) {
  for (let i = 0; i < 20; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`);
      const list = await res.json();
      const pageTarget = list.find(t => t.type === 'page' && !t.url.startsWith('chrome-extension'));
      if (pageTarget && pageTarget.webSocketDebuggerUrl) {
        return pageTarget.webSocketDebuggerUrl;
      }
    } catch (e) {}
    await wait(300);
  }
  throw new Error('Failed to find Page target in Edge CDP');
}

function sendCdp(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 1000000);
    const onMessage = (event) => {
      const data = JSON.parse(event.data);
      if (data.id === id) {
        ws.removeEventListener('message', onMessage);
        if (data.error) reject(data.error);
        else resolve(data.result);
      }
    };
    ws.addEventListener('message', onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

// 严谨检测视口内的元素重叠
const overlapDetectionCode = `
(() => {
  const visibleElements = [];
  const allElements = Array.from(document.querySelectorAll('*'));

  for (const el of allElements) {
    if (['BODY', 'HTML', 'SCRIPT', 'STYLE', 'SVG', 'USE', 'CANVAS'].includes(el.tagName)) continue;
    if (el.classList.contains('svg-sprite') || el.classList.contains('global-progress-fill')) continue;
    if (el.closest('#app-splash-screen') || el.closest('#app-notice-screen') || el.closest('#onboarding-screen')) continue;

    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;

    let rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) continue;
    
    // 计算所有带有 overflow 隐藏/滚动的祖先对该元素的真实可见裁剪矩形 (Clipping Rect)
    let clipTop = 0, clipBottom = window.innerHeight, clipLeft = 0, clipRight = window.innerWidth;
    let parent = el.parentElement;
    let isClippedOut = false;

    while (parent && parent !== document.body && parent !== document.documentElement) {
      const pStyle = window.getComputedStyle(parent);
      if (pStyle.overflowX === 'hidden' || pStyle.overflowX === 'auto' || pStyle.overflowX === 'scroll' ||
          pStyle.overflowY === 'hidden' || pStyle.overflowY === 'auto' || pStyle.overflowY === 'scroll' ||
          pStyle.overflow === 'hidden' || pStyle.contain === 'paint') {
        const pRect = parent.getBoundingClientRect();
        clipTop = Math.max(clipTop, pRect.top);
        clipBottom = Math.min(clipBottom, pRect.bottom);
        clipLeft = Math.max(clipLeft, pRect.left);
        clipRight = Math.min(clipRight, pRect.right);
      }
      parent = parent.parentElement;
    }

    // 真正肉眼可见的物理渲染区域
    const visTop = Math.max(rect.top, clipTop);
    const visBottom = Math.min(rect.bottom, clipBottom);
    const visLeft = Math.max(rect.left, clipLeft);
    const visRight = Math.min(rect.right, clipRight);

    if (visRight - visLeft < 5 || visBottom - visTop < 5) continue; // 已经被祖先遮罩完全裁切掉了

    rect = {
      top: Math.round(visTop),
      bottom: Math.round(visBottom),
      left: Math.round(visLeft),
      right: Math.round(visRight),
      width: Math.round(visRight - visLeft),
      height: Math.round(visBottom - visTop)
    };

    const text = (el.innerText || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 35);

    visibleElements.push({
      el,
      tag: el.tagName.toLowerCase(),
      id: el.id,
      className: typeof el.className === 'string' ? el.className : '',
      text,
      rect: {
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      },
      position: style.position,
      zIndex: style.zIndex
    });
  }

  const overlaps = [];

  for (let i = 0; i < visibleElements.length; i++) {
    for (let j = i + 1; j < visibleElements.length; j++) {
      const a = visibleElements[i];
      const b = visibleElements[j];

      // 包含关系或祖先/后代
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;

      const rA = a.rect;
      const rB = b.rect;

      const overlapX = Math.max(0, Math.min(rA.right, rB.right) - Math.max(rA.left, rB.left));
      const overlapY = Math.max(0, Math.min(rA.bottom, rB.bottom) - Math.max(rA.top, rB.top));

      if (overlapX > 3 && overlapY > 3) {
        const overlapArea = overlapX * overlapY;
        if (overlapArea > 20) {
          overlaps.push({
            elemA: {
              selector: a.tag + (a.id ? '#' + a.id : '') + (a.className ? '.' + a.className.split(' ').filter(Boolean).join('.') : ''),
              text: a.text,
              rect: rA,
              position: a.position,
              zIndex: a.zIndex
            },
            elemB: {
              selector: b.tag + (b.id ? '#' + b.id : '') + (b.className ? '.' + b.className.split(' ').filter(Boolean).join('.') : ''),
              text: b.text,
              rect: rB,
              position: b.position,
              zIndex: b.zIndex
            },
            overlapArea,
            overlapWidth: overlapX,
            overlapHeight: overlapY
          });
        }
      }
    }
  }

  return {
    elementsCount: visibleElements.length,
    overlaps
  };
})()
`;

async function run() {
  const edge = spawn(EDGE_PATH, [
    '--headless=new',
    '--remote-debugging-port=9222',
    '--disable-gpu',
    '--disable-extensions',
    `--user-data-dir=${USER_DATA}`,
    'about:blank'
  ]);

  try {
    const wsUrl = await getWsUrl(9222);
    const ws = new WebSocket(wsUrl);
    await new Promise((res) => ws.addEventListener('open', res));

    await sendCdp(ws, 'Page.enable');
    await sendCdp(ws, 'Runtime.enable');
    await sendCdp(ws, 'Page.navigate', { url: HTML_PATH });
    await wait(2500);

    await sendCdp(ws, 'Runtime.evaluate', {
      expression: `
        (() => {
          localStorage.setItem('quiz_notice_permanent_agreed', 'true');
          const splash = document.getElementById('app-splash-screen');
          if (splash) splash.style.display = 'none';
          const notice = document.getElementById('app-notice-screen');
          if (notice) notice.style.display = 'none';
          const onb = document.getElementById('onboarding-screen');
          if (onb) onb.style.display = 'none';
        })()
      `
    });

    const testCases = [
      {
        scenario: '手机窄屏 (360x640) 默认做题状态',
        width: 360, height: 640,
        setup: `() => {}`
      },
      {
        scenario: '手机标准屏 (375x667) 默认做题状态',
        width: 375, height: 667,
        setup: `() => {}`
      },
      {
        scenario: '手机大屏 (412x915) 默认做题状态',
        width: 412, height: 915,
        setup: `() => {}`
      },
      {
        scenario: '手机窄屏 (360x640) 答题后展开解析与答题详情',
        width: 360, height: 640,
        setup: `() => {
          const opt = document.querySelector('.option-item');
          if (opt) opt.click();
        }`
      },
      {
        scenario: '手机标准屏 (375x667) 错题模式',
        width: 375, height: 667,
        setup: `() => {
          const btn = document.getElementById('filter-wrong');
          if (btn) btn.click();
        }`
      },
      {
        scenario: '手机窄屏 (360x640) 英语题库模式 (生词本胶囊与题头生词本开启)',
        width: 360, height: 640,
        setup: `() => {
          // 模拟英语题库开启生词本
          const vb = document.getElementById('filter-vocab-btn');
          if (vb) vb.style.display = 'inline-flex';
          const qvb = document.getElementById('question-vocab-btn');
          if (qvb) qvb.style.display = 'inline-flex';
        }`
      },
      {
        scenario: '手机标准屏 (375x667) 背题模式 (Recite Zen)',
        width: 375, height: 667,
        setup: `() => {
          const btn = document.getElementById('toggle-recite-btn');
          if (btn) btn.click();
        }`
      },
      {
        scenario: '平板竖屏 (768x1024) 默认状态',
        width: 768, height: 1024,
        setup: `() => {
          document.body.classList.remove('is-tablet-edition');
          if (window.quizApp) window.quizApp.renderCurrentQuestion();
        }`
      },
      {
        scenario: '平板横屏 (1024x768) 方案B纸感版',
        width: 1024, height: 768,
        setup: `() => {
          document.body.classList.add('is-tablet-edition');
          if (window.quizApp) window.quizApp.renderCurrentQuestion();
        }`
      },
      {
        scenario: '桌面宽屏 (1440x900) 标准版',
        width: 1440, height: 900,
        setup: `() => {
          document.body.classList.remove('is-tablet-edition');
          if (window.quizApp) window.quizApp.renderCurrentQuestion();
        }`
      }
    ];

    for (const tc of testCases) {
      console.log(`\n================== 场景: ${tc.scenario} ==================`);
      await sendCdp(ws, 'Emulation.setDeviceMetricsOverride', {
        width: tc.width,
        height: tc.height,
        deviceScaleFactor: 1,
        mobile: tc.width < 800
      });

      await sendCdp(ws, 'Runtime.evaluate', {
        expression: `(${tc.setup})()`
      });

      await wait(500);

      const res = await sendCdp(ws, 'Runtime.evaluate', {
        expression: overlapDetectionCode,
        returnByValue: true
      });

      const data = res.result?.value || { elementsCount: 0, overlaps: [] };
      console.log(`视口内可见元素: ${data.elementsCount} 个，发现 ${data.overlaps.length} 处重叠碰撞:`);

      data.overlaps.forEach((o, idx) => {
        console.log(`\n  [碰撞 #${idx + 1}] 重叠: ${o.overlapWidth}x${o.overlapHeight}px (${o.overlapArea}px²)`);
        console.log(`    A: ${o.elemA.selector} [${o.elemA.position}, z:${o.elemA.zIndex}] "${o.elemA.text}"`);
        console.log(`       Rect: top:${o.elemA.rect.top}, left:${o.elemA.rect.left}, w:${o.elemA.rect.width}, h:${o.elemA.rect.height}`);
        console.log(`    B: ${o.elemB.selector} [${o.elemB.position}, z:${o.elemB.zIndex}] "${o.elemB.text}"`);
        console.log(`       Rect: top:${o.elemB.rect.top}, left:${o.elemB.rect.left}, w:${o.elemB.rect.width}, h:${o.elemB.rect.height}`);
      });
    }

    ws.close();
  } catch (e) {
    console.error('检测过程异常:', e);
  } finally {
    edge.kill();
    try {
      fs.rmSync(USER_DATA, { recursive: true, force: true });
    } catch(e) {}
  }
}

run();
