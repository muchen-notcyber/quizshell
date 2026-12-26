// D:\quizshell\tests\scan_tablet_capsule_overflow.js
// 平板版全界面/全状态/全分辨率 地毯式胶囊字体溢出深度检测与截图
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const USER_DATA = path.join(ROOT, 'build_temp', 'edge_tablet_audit_profile2');
const SHOT_DIR = path.join(ROOT, 'build_temp', 'tablet_audit_shots2');
fs.mkdirSync(SHOT_DIR, { recursive: true });

function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

function startStaticServer() {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.svg': 'image/svg+xml',
    '.webmanifest': 'application/manifest+json'
  };
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const full = path.join(ROOT, rel);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        const ext = path.extname(full).toLowerCase();
        if (rel === 'index.html') {
          let html = fs.readFileSync(full, 'utf8');
          html = html.replace('<script src="bank_cleaner.js"></script>', '<script src="builtin_bank.js"></script>\n  <script src="bank_cleaner.js"></script>');
          res.writeHead(200, { 'Content-Type': mime[ext] });
          res.end(html);
        } else {
          res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream' });
          fs.createReadStream(full).pipe(res);
        }
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function getWsUrl(port) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`);
      const list = await res.json();
      const pageTarget = list.find(t => t.type === 'page' && !t.url.startsWith('chrome-extension'));
      if (pageTarget && pageTarget.webSocketDebuggerUrl) return pageTarget.webSocketDebuggerUrl;
    } catch (e) {}
    await wait(200);
  }
  throw new Error('Edge CDP connect timeout');
}

function sendCdp(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 10000000);
    const onMsg = (ev) => {
      const data = JSON.parse(ev.data);
      if (data.id === id) {
        ws.removeEventListener('message', onMsg);
        if (data.error) reject(data.error);
        else resolve(data.result);
      }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

const SCAN_SCRIPT = `
(() => {
  const issues = [];
  const all = Array.from(document.querySelectorAll('button, a, span, div, label, summary, kbd, li'));
  const CAPSULE_SEL = /pill|badge|tag|chip|btn|tab|dock|cause|conf-|streak|scope|filter|mode|nav|seg|key|status|level|count|action|tool|theme|tile|opt|item|entry|meta|label|val|timer|verdict|title|name|rate|preset/i;

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest('#app-splash-screen') || el.closest('#app-notice-screen') || el.closest('#onboarding-screen') || el.closest('#shell-empty-state')) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    if (r.right <= 1 || r.left >= window.innerWidth - 1) return false;
    let p = el.parentElement;
    while (p && p !== document.body) {
      const pst = getComputedStyle(p);
      if (pst.display === 'none' || pst.visibility === 'hidden' || parseFloat(pst.opacity) === 0) return false;
      if (pst.overflow === 'hidden' || pst.overflowX === 'hidden' || pst.overflowY === 'hidden') {
        const pr = p.getBoundingClientRect();
        if (pr.width < 2 || pr.height < 2) return false;
      }
      p = p.parentElement;
    }
    return true;
  }

  function isCapsuleLike(el, st, r) {
    const cls = typeof el.className === 'string' ? el.className : '';
    const id = el.id || '';
    const tag = el.tagName;
    if (el.classList.contains('option-item') || el.classList.contains('question-card')) return false;
    const br = parseFloat(st.borderTopLeftRadius) || 0;
    const hasBg = st.backgroundColor && st.backgroundColor !== 'rgba(0, 0, 0, 0)' && st.backgroundColor !== 'transparent';
    const hasBgImg = st.backgroundImage && st.backgroundImage !== 'none';
    const hasBorder = (parseFloat(st.borderTopWidth) || 0) > 0 || (parseFloat(st.borderLeftWidth) || 0) > 0;
    if (tag === 'BUTTON' || tag === 'KBD') return true;
    if (r.height <= 68 && (hasBg || hasBgImg || hasBorder) && (br >= 4 || CAPSULE_SEL.test(cls) || CAPSULE_SEL.test(id))) {
      return true;
    }
    return false;
  }

  function describeEl(el) {
    const cls = (typeof el.className === 'string' ? el.className : '').trim().split(/\\s+/).filter(Boolean).slice(0, 4).join('.');
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (cls ? '.' + cls : '');
  }

  for (const el of all) {
    if (!isVisible(el)) continue;
    const st = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (!isCapsuleLike(el, st, r)) continue;
    if (r.height > 92 && el.tagName !== 'BUTTON') continue;
    if (r.width > window.innerWidth * 0.92 && el.tagName !== 'BUTTON') continue;

    const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
    if (!txt) continue;

    const isScrollableX = st.overflowX === 'auto' || st.overflowX === 'scroll';
    const isScrollableY = st.overflowY === 'auto' || st.overflowY === 'scroll';
    const isEllipsis = st.textOverflow === 'ellipsis' && st.overflowX === 'hidden';
    const swDiff = el.scrollWidth - el.clientWidth;
    const shDiff = el.scrollHeight - el.clientHeight;

    const elIssues = [];
    if (!isScrollableX && swDiff > 1.5 && !isEllipsis) {
      elIssues.push({
        kind: 'scroll-overflow-x',
        detail: \`scrollW=\${el.scrollWidth} > clientW=\${el.clientWidth} (+\${swDiff.toFixed(1)}px)\`
      });
    }
    if (!isScrollableY && shDiff > 1.5) {
      elIssues.push({
        kind: 'scroll-overflow-y',
        detail: \`scrollH=\${el.scrollHeight} > clientH=\${el.clientHeight} (+\${shDiff.toFixed(1)}px)\`
      });
    }

    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    let node;
    const bTop = r.top + (parseFloat(st.borderTopWidth) || 0);
    const bBottom = r.bottom - (parseFloat(st.borderBottomWidth) || 0);
    const bLeft = r.left + (parseFloat(st.borderLeftWidth) || 0);
    const bRight = r.right - (parseFloat(st.borderRightWidth) || 0);

    let maxOverTop = 0, maxOverBottom = 0, maxOverLeft = 0, maxOverRight = 0;
    let sampleOutText = '';
    let wrappedInCapsule = false;

    while ((node = walker.nextNode())) {
      const val = (node.nodeValue || '').trim();
      if (!val) continue;
      const pEl = node.parentElement;
      if (!pEl || !isVisible(pEl)) continue;
      const pSt = getComputedStyle(pEl);
      if (pSt.textOverflow === 'ellipsis' && pSt.overflowX === 'hidden') continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects()).filter(rr => rr.width > 0.5 && rr.height > 0.5);
      // 忽略明确多行的卡片按钮（如设置条目、抽屉卡片、语音卡）
      const allowMulti = el.classList.contains('settings-action-item') || el.classList.contains('speech-rate-btn') || el.classList.contains('set-acc-head') || el.classList.contains('vocab-test-mode-card') || el.classList.contains('ai-source-btn') || el.classList.contains('sheet-search-result') || el.classList.contains('tree-chapter-card') || el.classList.contains('tree-section-item') || el.classList.contains('bank-tab-item') || el.classList.contains('modal-option-btn') || el.classList.contains('exam-chapter-row');
      if (rects.length > 1 && txt.length <= 16 && r.height <= 72 && !allowMulti) {
        wrappedInCapsule = true;
      }
      for (const tr of rects) {
        const oTop = bTop - tr.top;
        const oBottom = tr.bottom - bBottom;
        const oLeft = bLeft - tr.left;
        const oRight = tr.right - bRight;
        if (oTop > maxOverTop) { maxOverTop = oTop; sampleOutText = val; }
        if (oBottom > maxOverBottom) { maxOverBottom = oBottom; sampleOutText = val; }
        if (oLeft > maxOverLeft) { maxOverLeft = oLeft; sampleOutText = val; }
        if (oRight > maxOverRight) { maxOverRight = oRight; sampleOutText = val; }
      }
    }

    if (maxOverTop > 0.6 || maxOverBottom > 0.6 || maxOverLeft > 0.6 || maxOverRight > 0.6) {
      elIssues.push({
        kind: 'text-outside-capsule',
        detail: \`top:\${maxOverTop.toFixed(1)}, bottom:\${maxOverBottom.toFixed(1)}, left:\${maxOverLeft.toFixed(1)}, right:\${maxOverRight.toFixed(1)} ("\${sampleOutText.slice(0,24)}")\`
      });
    }
    if (wrappedInCapsule) {
      elIssues.push({
        kind: 'short-capsule-wrapped',
        detail: \`w=\${r.width.toFixed(1)} h=\${r.height.toFixed(1)} text="\${txt}"\`
      });
    }

    for (const child of Array.from(el.children)) {
      if (!isVisible(child)) continue;
      const cst = getComputedStyle(child);
      if (cst.position === 'absolute' || cst.position === 'fixed') continue;
      const cr = child.getBoundingClientRect();
      const cOverRight = cr.right - r.right;
      const cOverLeft = r.left - cr.left;
      const cOverTop = r.top - cr.top;
      const cOverBottom = cr.bottom - r.bottom;
      if (cOverRight > 1.2 || cOverLeft > 1.2 || cOverTop > 1.2 || cOverBottom > 1.2) {
        elIssues.push({
          kind: 'child-outside-capsule',
          detail: \`child=\${describeEl(child)} over(t:\${cOverTop.toFixed(1)}, b:\${cOverBottom.toFixed(1)}, l:\${cOverLeft.toFixed(1)}, r:\${cOverRight.toFixed(1)})\`
        });
      }
    }

    if (elIssues.length > 0) {
      issues.push({
        selector: describeEl(el),
        text: txt.slice(0, 45),
        box: { w: +r.width.toFixed(1), h: +r.height.toFixed(1) },
        css: {
          fontSize: st.fontSize,
          lineHeight: st.lineHeight,
          height: st.height,
          padding: st.padding,
          whiteSpace: st.whiteSpace,
          overflow: st.overflow
        },
        issues: elIssues
      });
    }
  }
  return issues;
})()
`;

async function saveShot(ws, filename) {
  const res = await sendCdp(ws, 'Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOT_DIR, filename), Buffer.from(res.data, 'base64'));
}

async function run() {
  const { server, port: httpPort } = await startStaticServer();
  const cdpPort = 9232;
  const edge = spawn(EDGE_PATH, [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    '--disable-gpu',
    '--disable-extensions',
    '--no-first-run',
    `--user-data-dir=${USER_DATA}`,
    'about:blank'
  ], { stdio: 'ignore' });

  try {
    const wsUrl = await getWsUrl(cdpPort);
    const ws = new WebSocket(wsUrl);
    await new Promise(res => ws.addEventListener('open', res));
    await sendCdp(ws, 'Page.enable');
    await sendCdp(ws, 'Runtime.enable');
    await sendCdp(ws, 'Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
    await sendCdp(ws, 'Page.navigate', { url: `http://127.0.0.1:${httpPort}/index.html` });
    await wait(2400);

    await sendCdp(ws, 'Runtime.evaluate', {
      awaitPromise: true,
      expression: `
        (async () => {
          localStorage.setItem('quiz_notice_permanent_agreed', 'true');
          localStorage.setItem('quiz_onboarding_done', 'true');
          for (let i = 0; i < 20; i++) {
            if (window.app && window.app.banks && window.app.banks.length > 0) break;
            await new Promise(r => setTimeout(r, 200));
          }
          ['app-splash-screen', 'app-notice-screen', 'onboarding-screen', 'shell-empty-state'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
          });
          document.body.classList.add('is-tablet-edition');
          document.body.setAttribute('data-platform', 'tablet');
          if (window.app) {
            // 允许打开生词本并填充真实生词数据
            window.app.isEnglishBank = () => true;
            window.app.isCurrentBankEnglish = () => true;
            window.app.vocabBook = {
              'governor': { word: 'governor', meaning: '调速器；调节器', freq: 5, starred: true, star: 2, tags: ['核心高频', '辅机'], addedAt: Date.now() - 86400000 * 3, nextDue: Date.now() - 1000, wrongCount: 2 },
              'cavitation': { word: 'cavitation', meaning: '气蚀；空化现象', freq: 3, starred: false, star: 1, tags: ['泵与阀'], addedAt: Date.now() - 86400000, mastered: true }
            };
          }
        })()
      `
    });

    const viewports = [
      { name: '平板横屏1280x800', w: 1280, h: 800, rootFs: 16 },
      { name: '平板横屏1024x768', w: 1024, h: 768, rootFs: 16 },
      { name: '平板横屏900x600', w: 900, h: 600, rootFs: 16 },
      { name: '平板横屏820x540(安卓小平板横屏)', w: 820, h: 540, rootFs: 16 },
      { name: '平板横屏1024x768(大字19px)', w: 1024, h: 768, rootFs: 19 },
      { name: '平板竖屏800x1280', w: 800, h: 1280, rootFs: 16 },
      { name: '平板竖屏768x1024', w: 768, h: 1024, rootFs: 16 },
      { name: '平板竖屏768x1024(大字19px)', w: 768, h: 1024, rootFs: 19 },
      { name: '平板分屏600x800', w: 600, h: 800, rootFs: 16 }
    ];

    const scenarios = [
      {
        name: 'S1_主刷题页_常规+解析+全胶囊',
        setup: `() => {
          document.querySelectorAll('.open').forEach(el => el.classList.remove('open'));
          document.querySelectorAll('.ai-screen,.bank-cloud-screen,.exam-screen,.stats-screen').forEach(el => { el.style.display = 'none'; el.classList.remove('open'); });
          document.body.classList.remove('ink-active', 'is-speed-run', 'recite-on', 'is-immersive-mode');
          document.documentElement.style.setProperty('--question-font-scale', '1.15');
          document.documentElement.style.setProperty('--option-font-scale', '1.15');
          document.documentElement.style.setProperty('--analysis-font-scale', '1.15');
          ['wrong-count-tag','cause-badge-tag','ur-streak-tag','filter-vocab-btn'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'inline-flex';
          });
          document.getElementById('wrong-count-tag').textContent = '错 3 次';
          document.getElementById('cause-badge-tag').className = 'question-cause-tag concept';
          document.getElementById('cause-badge-tag').textContent = '概念混淆';
          const st = document.getElementById('ur-streak-tag');
          if (st) st.textContent = '待斩 2/3';
          const opt = document.querySelector('.option-item');
          if (opt && !opt.classList.contains('locked')) opt.click();
          document.getElementById('analysis-panel')?.classList.add('show');
          ['toggle-twin-btn','clear-wrong-btn','redo-single-btn','export-mistake-card-btn','ur-slash-wrong-btn'].forEach(id => {
            const b = document.getElementById(id);
            if (b) b.style.display = 'inline-flex';
          });
          const mcb = document.getElementById('mistake-cause-bar');
          if (mcb) {
            mcb.style.display = 'flex';
            mcb.innerHTML = '<div class="cause-bar-inner"><span class="cause-bar-title">错题病因:</span><div class="cause-pills-wrap"><button class="cause-pill-btn concept active">概念混淆</button><button class="cause-pill-btn unmemorized">未背过/生题</button><button class="cause-pill-btn careless">粗心审题</button></div></div>';
          }
          document.getElementById('wrong-filter-bar').style.display = 'block';
          document.getElementById('wrong-cause-filter-bar').innerHTML = '<div class="cause-filter-scroll"><span class="cause-filter-label">病因:</span><button class="cause-filter-item active">全部</button><button class="cause-filter-item concept">概念混淆 (5)</button><button class="cause-filter-item unmemorized">未背过 (4)</button><button class="cause-filter-item careless">粗心审题 (3)</button></div>';
          document.getElementById('ink-toolbar').style.display = 'flex';
          document.getElementById('speed-run-hud').style.display = 'flex';
        }`
      },
      {
        name: 'S2_平板身临其境沉浸模式(is-immersive-mode)',
        setup: `() => {
          document.getElementById('wrong-filter-bar').style.display = 'none';
          document.getElementById('ink-toolbar').style.display = 'none';
          document.getElementById('speed-run-hud').style.display = 'none';
          document.body.classList.add('is-immersive-mode');
        }`
      },
      {
        name: 'S3_左侧题库抽屉(含章节树与练习偏好)',
        setup: `() => {
          document.body.classList.remove('is-immersive-mode');
          if (window.app && window.app.openBankDrawer) window.app.openBankDrawer();
          const d2 = document.getElementById('drawer-step-settings');
          if (d2) d2.open = true;
        }`
      },
      {
        name: 'S4_设置抽屉(展开全部手风琴)',
        setup: `() => {
          document.querySelectorAll('.open').forEach(el => el.classList.remove('open'));
          if (window.app && window.app.openSettingsDrawer) window.app.openSettingsDrawer();
          document.querySelectorAll('#settings-drawer-overlay .set-acc').forEach(el => el.classList.add('open'));
        }`
      },
      {
        name: 'S5_全屏答题卡',
        setup: `() => {
          document.querySelectorAll('.open').forEach(el => el.classList.remove('open'));
          if (window.app && window.app.openSheetFullscreen) window.app.openSheetFullscreen();
        }`
      },
      {
        name: 'S6_生词本_词库页+卡片页',
        setup: `() => {
          document.querySelectorAll('.open').forEach(el => el.classList.remove('open'));
          const ov = document.getElementById('vocab-modal-overlay');
          if (ov) ov.classList.add('open');
          if (window.app && window.app.renderVocabList) window.app.renderVocabList();
          if (window.app && window.app.renderVocabFlashcard) window.app.renderVocabFlashcard();
          document.getElementById('vocab-tab-list-btn')?.click();
        }`
      },
      {
        name: 'S7_学习统计全屏页',
        setup: `() => {
          document.querySelectorAll('.open').forEach(el => el.classList.remove('open'));
          if (window.app && window.app.openStatsScreen) window.app.openStatsScreen();
        }`
      },
      {
        name: 'S8_模考配置+模考主视口',
        setup: `() => {
          document.querySelectorAll('.open').forEach(el => el.classList.remove('open'));
          if (window.app && window.app.openExamSetup) window.app.openExamSetup();
          if (window.app && window.app.startExam) window.app.startExam();
        }`
      },
      {
        name: 'S9_AI助教全屏页(含精讲卡片与按钮)',
        setup: `() => {
          if (window.app && window.app.examSession && window.app.exitExamMode) window.app.exitExamMode(true);
          document.querySelectorAll('.open').forEach(el => el.classList.remove('open'));
          const ai = document.getElementById('ai-screen');
          if (ai) {
            ai.style.display = 'flex';
            ai.classList.add('open');
            const body = document.getElementById('ai-body');
            if (body) {
              body.innerHTML = '<div class="ai-card ai-card-point"><div class="ai-card-label ai-label-point">核心考点 <span class="ai-conf">置信度 95%</span></div><div class="ai-point-tag">内环境稳态与血浆作用</div><div class="ai-clues"><span class="ai-chip ai-chip-clue">内环境</span><span class="ai-chip ai-chip-clue">最活跃部分</span><span class="ai-chip ai-chip-clue">心血管流动</span></div></div><div class="ai-card"><div class="ai-opt-row ai-opt-correct"><span class="ai-opt-key">B</span><span class="ai-opt-verdict v-ok">正确</span><span class="ai-opt-reason">血浆在血管中持续循环流动</span></div><div class="ai-opt-row"><span class="ai-opt-key">A</span><span class="ai-opt-verdict v-no">排除</span><span class="ai-opt-reason">组织液流动缓慢</span><span class="ai-opt-mine-tag">你选了此项</span></div></div><div class="ai-save-note-row"><button class="ai-save-note-btn">一键存题眼笔记</button><button class="ai-save-note-btn custom">自选保存</button></div>';
            }
          }
        }`
      },
      {
        name: 'S10_局域网同步+在线题库+工具下拉菜单',
        setup: `() => {
          const ai = document.getElementById('ai-screen');
          if (ai) { ai.style.display = 'none'; ai.classList.remove('open'); }
          document.querySelectorAll('.open').forEach(el => el.classList.remove('open'));
          const dd = document.getElementById('question-more-dropdown');
          if (dd) dd.style.display = 'flex';
          const bc = document.getElementById('bank-cloud-screen');
          if (bc) { bc.style.display = 'flex'; bc.classList.add('open'); }
        }`
      }
    ];

    const summary = new Map();

    for (const vp of viewports) {
      await sendCdp(ws, 'Emulation.setDeviceMetricsOverride', {
        width: vp.w, height: vp.h, deviceScaleFactor: 2, mobile: false
      });
      await sendCdp(ws, 'Runtime.evaluate', {
        expression: `document.documentElement.style.fontSize = '${vp.rootFs}px';`
      });
      await wait(100);

      for (const sc of scenarios) {
        await sendCdp(ws, 'Runtime.evaluate', { expression: `(${sc.setup})()` });
        await wait(220);

        // 拍重点截图：820x540 窄横屏、768x1024 竖屏、1024x768 沉浸模式、设置抽屉全展开、抽屉树
        if (vp.w === 820 && sc.name.startsWith('S1_')) await saveShot(ws, '820x540_s1_main.png');
        if (vp.w === 768 && vp.rootFs === 16 && sc.name.startsWith('S1_')) await saveShot(ws, '768x1024_s1_main.png');
        if (vp.w === 1024 && vp.rootFs === 16 && sc.name.startsWith('S2_')) await saveShot(ws, '1024x768_s2_immersive.png');
        if (vp.w === 1024 && vp.rootFs === 16 && sc.name.startsWith('S3_')) await saveShot(ws, '1024x768_s3_drawer.png');
        if (vp.w === 1024 && vp.rootFs === 16 && sc.name.startsWith('S4_')) await saveShot(ws, '1024x768_s4_settings_open.png');

        const res = await sendCdp(ws, 'Runtime.evaluate', {
          expression: SCAN_SCRIPT,
          returnByValue: true
        });
        const items = res.result?.value || [];
        for (const it of items) {
          const key = `${it.selector} | ${it.issues.map(x => x.kind).join(',')}`;
          if (!summary.has(key)) {
            summary.set(key, {
              selector: it.selector,
              text: it.text,
              sampleViewport: vp.name,
              sampleScenario: sc.name,
              box: it.box,
              css: it.css,
              issues: it.issues,
              hits: []
            });
          }
          summary.get(key).hits.push(`${vp.name}/${sc.name}`);
        }
      }
    }

    console.log(`\n========== 地毯式平板全场景扫描报告 (共发现 ${summary.size} 类异常) ==========`);
    let idx = 1;
    for (const [, v] of summary) {
      console.log(`\n[${idx++}] ${v.selector}  "${v.text}"`);
      console.log(`    环境: ${v.sampleViewport} | ${v.sampleScenario} (共命中 ${v.hits.length} 次)`);
      console.log(`    框体: ${v.box.w}x${v.box.h}px | font:${v.css.fontSize} lh:${v.css.lineHeight} h:${v.css.height} pad:${v.css.padding} ws:${v.css.whiteSpace} ov:${v.css.overflow}`);
      for (const iss of v.issues) {
        console.log(`    -> [${iss.kind}] ${iss.detail}`);
      }
    }

    ws.close();
  } catch (err) {
    console.error('扫描失败:', err);
  } finally {
    edge.kill();
    server.close();
    await wait(300);
    try { fs.rmSync(USER_DATA, { recursive: true, force: true }); } catch (e) {}
  }
}

run();
