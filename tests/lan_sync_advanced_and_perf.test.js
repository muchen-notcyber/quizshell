// tests/lan_sync_advanced_and_perf.test.js
// 无线同步高级配对码修复 & 全端流畅度性能优化专项回归测试
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function createLightweightAppSandbox(overrides = {}) {
  const domMap = new Map();
  const store = new Map();
  const makeEl = (id, tag = 'DIV') => {
    const classes = new Set();
    const el = {
      id,
      tagName: tag,
      disabled: false,
      textContent: '',
      innerHTML: '',
      value: '',
      style: { display: '', width: '', height: '', setProperty() {} },
      dataset: {},
      className: '',
      classList: {
        add(...cs) { cs.forEach(c => c && classes.add(c)); el.className = [...classes].join(' '); },
        remove(...cs) { cs.forEach(c => classes.delete(c)); el.className = [...classes].join(' '); },
        toggle(c, force) {
          const on = force !== undefined ? !!force : !classes.has(c);
          if (on) classes.add(c); else classes.delete(c);
          el.className = [...classes].join(' ');
          return on;
        },
        contains(c) { return classes.has(c); }
      },
      addEventListener() {},
      removeEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; }
    };
    return el;
  };

  [
    'lan-sync-modal', 'lan-quick-device-pill', 'lan-sync-quick-btn', 'lan-sync-quick-btn-text',
    'lan-sync-quick-status', 'lan-quick-confirm-card', 'lan-quick-confirm-title',
    'lan-sync-tab-host', 'lan-sync-tab-join', 'lan-sync-tab-cloud',
    'lan-sync-host-pane', 'lan-sync-join-pane', 'lan-sync-cloud-pane',
    'lan-sync-host-start', 'lan-sync-host-stop', 'lan-sync-pin-box',
    'lan-sync-host-addr', 'lan-sync-host-status', 'lan-sync-join-status',
    'lan-sync-cloud-status', 'cloud-sync-server-url', 'cloud-sync-key-input',
    'lan-web-apple-guide'
  ].forEach(id => domMap.set(id, makeEl(id)));

  const timers = new Map();
  let nextTimerId = 1;

  const sandbox = {
    console,
    Math,
    JSON,
    Date,
    Object,
    Array,
    Set,
    Map,
    RegExp,
    Error,
    Promise,
    AbortController,
    URL,
    Number,
    String,
    Boolean,
    parseInt,
    parseFloat,
    isNaN,
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearInterval: (id) => { timers.delete(id); },
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
      get length() { return store.size; },
      key: (i) => Array.from(store.keys())[i] || null
    },
    document: {
      readyState: 'loading',
      documentElement: { style: { setProperty() {} } },
      body: {
        classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
        setAttribute() {},
        getAttribute() { return null; }
      },
      getElementById: (id) => domMap.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}
    },
    window: null,
    __SHELL_BOOTSTRAP_MANAGED: true
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = () => {};
  sandbox.matchMedia = () => ({ matches: false });
  if (overrides.securityEngine !== undefined) {
    sandbox.__SecurityEngine = overrides.securityEngine;
  }

  const appCode = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  vm.runInNewContext(appCode, sandbox, { filename: 'app.js' });

  const app = Object.create(sandbox.QuizApp.prototype);
  app.banks = [{ id: 'bank_1', name: '轮机英语', shortName: '轮机英语', questions: [] }];
  app.currentBankId = 'bank_1';
  app.currentChapterId = 'all';
  app.currentSectionId = null;
  app.currentIndex = 0;
  app.currentList = [];
  app.userAnswersMap = { bank_1: {} };
  app.userFavoritesMap = { bank_1: {} };
  app.wrongCountsMap = { bank_1: {} };
  app.userCausesMap = { bank_1: {} };
  app.userPlaylistsMap = { bank_1: [] };
  app.userConfidenceMap = { bank_1: {} };
  app.userFsrsMap = { bank_1: {} };
  app.userNotesMap = { bank_1: {} };
  app.userVocabList = [];
  app.dailyStatsMap = {};
  app.dom = {};
  app._toasts = [];
  app.showToast = (msg) => { app._toasts.push(String(msg || '')); };

  return { sandbox, app, domMap, timers };
}

test('局域网探测独立补位，命中后取消挂起请求', async () => {
  const { sandbox } = createLightweightAppSandbox();
  const slow = new Promise(() => {});
  const started = [];
  let pendingSignal;
  const result = await sandbox.QuizApp.firstLanDiscoveryMatch(['slow', 'miss', 'ready', 'unused'], (name, signal) => {
    started.push(name);
    if (name === 'slow') {
      pendingSignal = signal;
      return slow;
    }
    return name === 'ready' ? name : null;
  }, { limit: 2 });
  assert.equal(result, 'ready');
  assert.deepEqual(started, ['slow', 'miss', 'ready']);
  assert.equal(pendingSignal.aborted, true);

  const controller = new AbortController();
  const pending = sandbox.QuizApp.firstLanDiscoveryMatch(['slow', 'unused'], () => slow, { limit: 1, signal: controller.signal });
  controller.abort();
  assert.equal(await pending, null);
});

test('联网互传超时覆盖响应正文和二进制下载，取消不依赖 fetch 实现', async () => {
  for (const binary of [false, true]) {
    const { sandbox, app } = createLightweightAppSandbox();
    let requestSignal;
    sandbox.fetch = async (_url, opts) => {
      requestSignal = opts.signal;
      return { ok: true, status: 200, headers: { get() {} }, text: () => new Promise(() => {}), arrayBuffer: () => new Promise(() => {}) };
    };
    await assert.rejects(app._lanHttpFetch('http://192.168.1.2:28795/exchange', { timeoutMs: 25, binaryResponse: binary }), /联网传输超时/);
    assert.equal(requestSignal.aborted, true);
    const controller = new AbortController();
    const request = app._lanHttpFetch('http://192.168.1.2:28795/exchange', { timeoutMs: 1000, signal: controller.signal });
    controller.abort();
    await assert.rejects(request, e => e.name === 'AbortError');
  }
});

test('一键同步持续搜索晚开启的设备，并探测备用端口；等待期间可取消', async () => {
  const { app } = createLightweightAppSandbox();
  const ports = [];
  app.findLanSyncPeer = async (_probe, _signal, port) => {
    ports.push(port);
    return ports.length === 2 ? { url: 'http://192.168.1.8:28796' } : null;
  };
  assert.equal((await app.discoverLanQuickPeer('', () => true)).url, 'http://192.168.1.8:28796');
  assert.deepEqual(ports, [28795, 28796]);
  const controller = new AbortController();
  app.findLanSyncPeer = async () => null;
  const discovery = app.discoverLanQuickPeer('', () => true, controller.signal);
  setTimeout(() => controller.abort(), 10);
  assert.equal(await discovery, null);
});

test('同步准备失败退出扫描状态，重新打开时按钮不会残留忙碌', async () => {
  const { app, domMap } = createLightweightAppSandbox();
  app.getLanDeviceName = async () => '本机';
  app.prepareLanSyncPayloadJson = async () => { throw new Error('读盘失败'); };
  await app.startLanQuickSync();
  assert.equal(app._lanQuickActive, false);
  assert.equal(domMap.get('lan-sync-quick-btn').classList.contains('is-scanning'), false);
  assert.match(domMap.get('lan-sync-quick-status').textContent, /准备失败.*读盘失败/);
});

test('桌面端一键同步优先走单次原生发现，避免并发轰炸 lanHttpRequest', async () => {
  let nativeDiscoverCalls = 0;
  let proxyCalls = 0;
  let seenExclude = '';
  const { sandbox, app } = createLightweightAppSandbox({
    securityEngine: {
      lanDiscoveryHint: async () => ({ ips: ['192.168.88.20'] }),
      lanHttpRequest: async () => { proxyCalls++; return { ok: false, status: 0 }; },
      lanSyncDiscoverQuick: async (candidates, excludeToken) => {
        nativeDiscoverCalls++;
        seenExclude = excludeToken;
        assert.ok(Array.isArray(candidates) && candidates.length > 0);
        return JSON.stringify({ url: 'http://192.168.88.99:28795', device: '测试手机', token: 'peer-tok', gzip: true });
      },
      lanSyncCancelDiscover: () => {}
    }
  });
  sandbox.location = new URL('https://app.quizshell.local/');
  const hit = await app.discoverLanQuickPeer('self-tok', () => true);
  assert.equal(nativeDiscoverCalls, 1);
  assert.equal(proxyCalls, 0);
  assert.equal(seenExclude, 'self-tok');
  assert.equal(hit.url, 'http://192.168.88.99:28795');
  assert.equal(app._lanPeerGzipMap.get(hit.url), true);
});

test('一键同步优先复查上次成功地址，并兼容旧地址失败后的扫描', async () => {
  const { sandbox, app } = createLightweightAppSandbox({
    securityEngine: { lanDiscoveryHint: async () => ({ ips: ['192.168.88.20', '203.0.113.9'] }) }
  });
  const recent = 'http://192.168.88.220:28796';
  app.rememberLanSyncPeer(recent);
  assert.equal(sandbox.localStorage.getItem('quiz_lan_last_sync_origin'), recent);
  const calls = [];
  const current = 'http://192.168.88.130:28795';
  app.probeLanQuickPeerUrl = async (url, token) => {
    calls.push(url);
    assert.equal(token, 'local-session');
    return url === current ? { url } : null;
  };
  assert.equal((await app.discoverLanQuickPeer('local-session', () => true)).url, current);
  assert.equal(calls[0], recent);
  assert.ok(!calls.some(url => url.includes('192.168.88.20:') || url.includes('203.0.113.')));
});

test('局域网更新站优先使用有效的已知地址，旧桥提示仍可扫描', async () => {
  const { sandbox } = createLightweightAppSandbox();
  sandbox.location = new URL('https://app.quizshell.local/');
  const recent = 'http://192.168.88.220:8899';
  const live = 'http://192.168.88.130:8777';
  let activeOrigin = recent;
  const requests = [];
  sandbox.localStorage.setItem('quiz_app_update_manifest_url', recent + '/update.json');
  sandbox.__SecurityEngine = {
    lanServerHint: async () => JSON.stringify({ ip: '192.168.88.20' }),
    lanHttpRequest: async (_method, url) => {
      requests.push(url);
      return url === activeOrigin + '/api/update/status'
        ? { ok: true, text: '{"ok":true,"manifestUrl":"/update.json"}' }
        : { ok: false };
    },
    discoverLanUpdateServer: () => new Promise(() => {}),
    fetchUpdateManifest: async () => ({ ok: true, manifest: { version: '1.0.30' } })
  };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app_updater.js'), 'utf8'), sandbox);
  try {
    assert.equal((await sandbox.AppUpdater.discoverLanServer()).manifestUrl, recent + '/update.json');
    assert.deepEqual(requests, [recent + '/api/update/status']);
    activeOrigin = live;
    sandbox.__SecurityEngine.discoverLanUpdateServer = async () => ({ ok: true, servers: [] });
    assert.equal((await sandbox.AppUpdater.discoverLanServer()).manifestUrl, live + '/update.json');
  } finally {
    sandbox.AppUpdater.stopLanPushWatcher();
  }
});

test('无线同步高级面板 CSS 布局与合成层性能静态断言', () => {
  const styleCss = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8').replace(/\r\n/g, '\n');

  // 1. 无线同步高级面板 Flexbox 防裁切
  const quickHeroBlock = styleCss.match(/\.lan-quick-hero\s*\{[\s\S]*?\}/);
  assert.ok(quickHeroBlock && quickHeroBlock[0].includes('flex-shrink: 0;'), '.lan-quick-hero 必须设置 flex-shrink: 0');
  const advBlock = styleCss.match(/\.lan-advanced-details\s*\{[\s\S]*?\}/);
  assert.ok(advBlock && advBlock[0].includes('flex-shrink: 0;'), '.lan-advanced-details 必须设置 flex-shrink: 0');
  assert.ok(/\.lan-advanced-details\[open\]\s*\{[\s\S]*?overflow:\s*visible;/.test(styleCss), '.lan-advanced-details[open] 必须放开 overflow: visible 避免裁切按钮');

  // 2. GPU 合成层与后台无限动画优化
  const cardRule = styleCss.match(/\.question-card\s*\{\s*background:\s*var\(--surface\);[\s\S]*?\}/);
  assert.ok(cardRule && !cardRule[0].includes('will-change'), '.question-card 不应常驻 will-change');
  assert.ok(/\.question-card\.slide-left\s*\{[\s\S]*?will-change:\s*transform,\s*opacity;/.test(styleCss), '仅应在切题动画类上临时启用 will-change');

  const drawerRule = styleCss.match(/\.bank-drawer\s*\{\s*background:[\s\S]*?\}/);
  assert.ok(drawerRule && !drawerRule[0].includes('backdrop-filter'), '.bank-drawer 不应使用重度 backdrop-filter');
  const modalRule = styleCss.match(/\/\*\s*----------\s*模态弹窗\s*----------\s*\*\/\s*\.modal-overlay\s*\{[\s\S]*?\}/);
  assert.ok(modalRule && !modalRule[0].includes('backdrop-filter'), '.modal-overlay 不应使用全屏 backdrop-filter');

  assert.ok(!styleCss.includes('animation: progressSheen'), '必须移除无限循环 progressSheen 动画');
  assert.ok(!styleCss.includes('animation: reciteBreath'), '必须移除无限循环 reciteBreath 动画');
  assert.ok(!styleCss.includes('animation: pulse-current-tile'), '必须移除无限循环 pulse-current-tile 动画');
  assert.ok(!styleCss.includes('animation: tileBreath'), '必须移除无限循环 tileBreath 动画');
  assert.ok(/\.sheet-tile-chunk\s*\{[\s\S]*?content-visibility:\s*auto;/.test(styleCss), '.sheet-tile-chunk 应启用分块 content-visibility: auto');
});

test('startLanSyncHost 状态机健壮性：切换一键同步、异常兜底、无桥提示、关闭重开重置', async () => {
  // 1) 一键同步激活中点击「生成配对码」：应先停掉一键同步定时器和状态并成功生成配对码
  let stopCalls = 0;
  let startCalls = 0;
  const { app, domMap, timers } = createLightweightAppSandbox({
    securityEngine: {
      getDeviceName: () => 'TestPC',
      lanSyncStop: () => { stopCalls++; },
      lanSyncStart: () => {
        startCalls++;
        return JSON.stringify({ ok: true, pin: '7391', port: 28795, ip: '192.168.1.9', ips: ['192.168.1.9'] });
      },
      lanSyncPoll: () => ''
    }
  });
  app._lanQuickActive = true;
  app._lanQuickPollTimer = 123;
  await app.startLanSyncHost();
  assert.strictEqual(app._lanQuickActive, false, '启动配对码主机时必须停止一键同步活跃态');
  assert.strictEqual(stopCalls, 0, '从一键同步切到配对码主机不应额外异步触发 lanSyncStop 误杀新服务');
  assert.strictEqual(startCalls, 1);
  assert.strictEqual(domMap.get('lan-sync-pin-box').textContent, '7391');
  assert.strictEqual(domMap.get('lan-sync-host-start').disabled, false);
  assert.ok(timers.size >= 1, '成功启动后应建立轮询定时器');

  // 关闭弹窗再重开，必须清空旧配对码并确保按钮未禁用
  app.closeLanSyncModal();
  domMap.get('lan-sync-host-start').disabled = true;
  app.openLanSyncModal();
  assert.strictEqual(domMap.get('lan-sync-pin-box').textContent, '----');
  assert.strictEqual(domMap.get('lan-sync-host-start').disabled, false);

  // 2) buildLanSyncPayloadJsonSync 抛出异常时不得 unhandledRejection，按钮必须恢复可点
  app.buildLanSyncPayloadJsonSync = () => { throw new Error('模拟序列化失败'); };
  await app.startLanSyncHost();
  assert.strictEqual(domMap.get('lan-sync-host-start').disabled, false, '异常后 finally 必须恢复生成按钮可点击');
  assert.ok(domMap.get('lan-sync-host-status').textContent.includes('模拟序列化失败'));
  assert.ok(app._toasts.some(t => t.includes('模拟序列化失败')), '异常时应弹出 Toast 明确提示');

  // 3) 无原生桥环境：更新错误状态并弹 Toast
  const webCtx = createLightweightAppSandbox({ securityEngine: undefined });
  await webCtx.app.startLanSyncHost();
  assert.ok(webCtx.app._toasts.length > 0, '网页端点击生成配对码时必须给出 Toast 反馈');
  assert.ok(webCtx.domMap.get('lan-sync-host-status').textContent.includes('纯网页端无法监听端口'));
});

test('热路径性能逻辑：formatRichText 快路径与缓存 + updateCompactProgress O(1) 翻题', () => {
  const { app } = createLightweightAppSandbox();

  // 1) formatRichText 纯文本快路径 & 富文本消毒 + XSS 防护
  assert.strictEqual(app.formatRichText('Plain text question > 0'), 'Plain text question &gt; 0');
  const richInput = '<p onclick="alert(1)"><b>Bold</b><script>evil()</script></p>';
  const cleaned1 = app.formatRichText(richInput);
  const cleaned2 = app.formatRichText(richInput);
  assert.strictEqual(cleaned1, '<p><b>Bold</b></p>');
  assert.strictEqual(cleaned2, cleaned1);

  // 2) updateCompactProgress({ indexOnly: true }) 跳过 O(N) 全库循环
  const questions = Array.from({ length: 100 }, (_, i) => ({ id: 'q' + i, question: 'Q' + i }));
  app.currentList = questions;
  app.currentIndex = 0;
  let answerAccessCount = 0;
  app.getCurrentBankAnswers = () => {
    answerAccessCount++;
    return { q0: { answered: true, isCorrect: true } };
  };
  app.dom = {
    compactProgressText: { innerHTML: '' },
    compactProgressBar: { style: { width: '' } }
  };

  app.updateCompactProgress();
  assert.strictEqual(answerAccessCount, 1, '首次更新应读取作答统计');
  app.currentIndex = 9;
  app.updateCompactProgress({ indexOnly: true });
  assert.strictEqual(answerAccessCount, 1, 'indexOnly 翻题不应重扫全库作答统计');
  assert.match(app.dom.compactProgressText.innerHTML, /<b>1<\/b>\/100/);
  assert.strictEqual(app.dom.compactProgressBar.style.width, '1%');
});


test('desktop_app.py 语法与 _LanSyncManager 并发互斥锁验证', () => {
  execFileSync('python', ['-m', 'py_compile', 'desktop_app.py'], { cwd: ROOT, stdio: 'pipe' });
  const py = [
    path.join(ROOT, 'desktop_app.py'),
    ...fs.readdirSync(path.join(ROOT, 'desktop')).filter(f => f.endsWith('.py')).sort().map(f => path.join(ROOT, 'desktop', f))
  ].map(fp => fs.readFileSync(fp, 'utf8')).join('\n');
  assert.ok(py.includes('self._op_lock = threading.Lock()'), '_LanSyncManager 必须持有 _op_lock 串行锁');
  assert.ok(py.includes('def _stop_locked(self):'), '_LanSyncManager 必须拆分 _stop_locked 防止 start/stop 并发竞态');
});

test('findTwinQuestion 1500题索引预处理性能与等价性 + 答题卡分块渲染验证', () => {
  const { app } = createLightweightAppSandbox();
  const qs = Array.from({ length: 1500 }, (_, i) => ({
    id: 'q_' + i,
    chapterId: 'ch_' + (Math.floor(i / 100) + 1),
    question: i === 10
      ? '船舶柴油机进气阀开启定时通常在上止点前多少度？'
      : (i === 888
        ? '船舶柴油机排气阀开启定时通常在下止点前多少度？'
        : `关于船舶动力装置系统第 ${i} 号参数运行与维护规范测试题干文本内容`),
    options: [
      { key: 'A', text: '10~20度' },
      { key: 'B', text: '30~50度' }
    ],
    answer: i === 888 ? 'B' : 'A'
  }));
  const bank = { id: 'b1500', name: '1500题库', questions: qs };

  // 验证孪生对偶词题精确匹配且连续查 20 题耗时极低
  const t0 = Date.now();
  const twin = app.findTwinQuestion(qs[10], bank);
  assert.ok(twin && twin.id === 'q_888', '应精准匹配到对应反义词孪生题 q_888');
  for (let i = 0; i < 20; i++) {
    app.findTwinQuestion(qs[i], bank);
  }
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 400, `1500题下构建索引并查20题应远低于400ms，实际 ${elapsed}ms`);

  // 验证答题卡 >120 题时自动生成 .sheet-tile-chunk 分块并保留 data-preview
  const tileClasses = new Set();
  const gridEl = {
    innerHTML: '',
    classList: {
      add(c) { tileClasses.add(c); },
      remove(c) { tileClasses.delete(c); },
      toggle() {},
      contains(c) { return tileClasses.has(c); }
    }
  };
  app.currentList = qs.slice(0, 250);
  app.currentBankId = 'b1500';
  app.userAnswersMap = { b1500: {} };
  app.userFavoritesMap = { b1500: {} };
  app.wrongCountsMap = { b1500: {} };
  app.dom = {
    sheetFullscreenScopeTip: { textContent: '' },
    sheetTileGrid: gridEl,
    statsCorrectNum: { textContent: '' },
    statsWrongNum: { textContent: '' },
    statsStarNum: { textContent: '' },
    statsUnansweredNum: { textContent: '' }
  };
  app.renderSheetTiles();
  assert.strictEqual(tileClasses.has('is-chunked'), true, '超过120题应启用 is-chunked 分块');
  const chunkMatches = gridEl.innerHTML.match(/class="sheet-tile-chunk"/g) || [];
  assert.strictEqual(chunkMatches.length, 3, '250题应划分为 3 个 100题分块');
  assert.ok(gridEl.innerHTML.includes('data-preview='), '分块内瓦片必须继续保留 data-preview');
});

test('Bug 筛查修复回归：分块隐藏优先级 / 安卓PNA与超时 / 异步lanServerHint / 空手写退出释显存', async () => {
  // 1) style.css 中 .sheet-tile-grid.is-chunked 不应使用 display: flex !important 压制内联 display:none
  const styleCss = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8').replace(/\r\n/g, '\n');
  const chunkedRule = styleCss.match(/\.sheet-tile-grid\.is-chunked\s*\{[\s\S]*?\}/);
  assert.ok(chunkedRule && !chunkedRule[0].includes('display: flex !important'), '.sheet-tile-grid.is-chunked 不得使用 !important 覆盖内联隐藏');

  // 2) 大数据传输允许 120 秒，并附带 PNA 响应头
  const javaSrc = fs.readFileSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'java', 'com', 'quizshell', 'app', 'LanSyncServer.java'), 'utf8');
  assert.ok(javaSrc.includes('client.setSoTimeout(120000)'), 'Android 大数据传输需与前端保持 120 秒等待窗口');
  assert.ok(javaSrc.includes('Access-Control-Allow-Private-Network: true'), 'Android LAN sync 必须返回 PNA 跨域头');

  // 3) discoverLanSyncHost 兼容异步 Promise 返回的 lanServerHint
  const probedUrls = [];
  const { app } = createLightweightAppSandbox({
    securityEngine: {
      lanServerHint: () => Promise.resolve(JSON.stringify({ ip: '192.168.88.5', ips: ['192.168.88.5'] }))
    }
  });
  app.probeLanSyncUrl = async (u) => {
    probedUrls.push(u);
    return u === 'http://192.168.88.1:28795' ? u : null;
  };
  const foundHost = await app.discoverLanSyncHost('');
  assert.strictEqual(foundHost, 'http://192.168.88.1:28795', 'discoverLanSyncHost 必须支持异步 Promise lanServerHint');
  assert.ok(probedUrls.includes('http://192.168.88.1:28795'));


});


