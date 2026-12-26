// tests/apple_pwa_and_lan_sync.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

function createAppleBackupSandbox(env = {}) {
  const store = new Map();
  const toasts = [];
  const openedUrls = [];
  const domMap = {};
  const makeEl = (id) => ({
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    dataset: {},
    style: {},
    listeners: {},
    focused: false,
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() { return false; }
    },
    addEventListener(type, callback) { this.listeners[type] = callback; },
    focus() { this.focused = true; },
    click() { if (this.listeners.click) this.listeners.click(); }
  });
  [
    'lan-sync-modal', 'lan-quick-device-pill', 'lan-web-apple-guide',
    'lan-web-server-input', 'lan-web-open-sync-btn', 'lan-web-export-qsbak-btn',
    'backup-export-text', 'backup-import-text', 'backup-import-status',
    'backup-import-confirm', 'backup-file-input'
  ].forEach(id => { domMap[id] = makeEl(id); });

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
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
    Uint8Array,
    Blob,
    Response,
    URL,
    TextEncoder,
    TextDecoder,
    CompressionStream: typeof CompressionStream !== 'undefined' ? CompressionStream : undefined,
    DecompressionStream: typeof DecompressionStream !== 'undefined' ? DecompressionStream : undefined,
    parseFloat,
    parseInt,
    isNaN,
    Number,
    String,
    Boolean,
    navigator: {
      userAgent: env.userAgent || 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1'
    },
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
      getElementById: (id) => domMap[id] || null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    },
    open: (url) => { openedUrls.push(url); },
    window: null
  };
  sandbox.window = sandbox;
  sandbox.__SHELL_BOOTSTRAP_MANAGED = true;
  if (env.hasBridge) sandbox.__SecurityEngine = { lanSyncStop() {} };
  sandbox.addEventListener = () => {};
  sandbox.matchMedia = () => ({ matches: false });

  const appCode = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  vm.runInNewContext(appCode, sandbox, { filename: 'app.js' });

  const app = Object.create(sandbox.QuizApp.prototype);
  app.dom = {
    backupExportText: domMap['backup-export-text'],
    backupImportText: domMap['backup-import-text'],
    backupImportStatus: domMap['backup-import-status'],
    backupImportConfirm: domMap['backup-import-confirm'],
    backupFileInput: domMap['backup-file-input']
  };
  app.banks = [{ id: 'bank_main', name: '轮机英语', shortName: '轮机英语', questions: [] }];
  app.currentBankId = 'bank_main';
  app.userAnswersMap = { bank_main: {} };
  app.userFavoritesMap = { bank_main: {} };
  app.wrongCountsMap = { bank_main: {} };
  app.userCausesMap = { bank_main: {} };
  app.userPlaylistsMap = { bank_main: [] };
  app.userConfidenceMap = { bank_main: {} };
  app.userFsrsMap = { bank_main: {} };
  app.userNotesMap = { bank_main: {} };
  app.userVocabList = [];
  app.dailyStatsMap = {};
  app.showToast = (m) => toasts.push(m);
  app.saveAllData = () => {};
  app.saveBankData = () => {};
  app.applyScopeAndRender = () => {};
  app.renderBankSelector = () => {};
  app.renderBankDrawerContent = () => {};
  app.updateVocabBadge = () => {};
  app.refreshCloudSyncForm = () => {};
  app.stopLanQuickSync = () => {};
  app.switchLanSyncTab = () => {};
  app.setLanSyncStatus = () => {};

  return { app, domMap, openedUrls, toasts, store };
}

test('苹果端轻量静态托管与局域网互传方案专项测试', async (t) => {
  await t.test('1. sw.js PRECACHE_ASSETS 包含 app_updater.js，index.html 使用 ./sw.js 相对作用域与持久化存储', () => {
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert(sw.includes("'./app_updater.js'"), 'sw.js 必须缓存 app_updater.js 防止离线 404');
    assert(html.includes("register('./sw.js', { scope: './' })"), 'index.html 必须使用子路径 scope 注册 SW');
    assert(html.includes('navigator.storage.persist'), 'index.html 必须申请持久化存储防止 iOS 清理');
    assert(html.includes('id="backup-export-qsbak"'), '导出弹窗必须包含 .qsbak 压缩备份按钮');
    assert(html.includes('id="lan-web-apple-guide"'), '同步弹窗必须包含苹果/纯网页局域网互传引导区');
  });

  await t.test('2. 苹果静态托管 ZIP 包体积小于 30MB 且根目录平铺 index.html，苹果文件夹产物齐备', (artifactTest) => {
    const appleDir = path.join(ROOT, '苹果');
    const actZip = path.join(appleDir, '刷题壳-苹果静态托管-激活版.zip');
    const freeZip = path.join(appleDir, '刷题壳-苹果静态托管-免激活版.zip');
    if (!fs.existsSync(actZip) && !fs.existsSync(freeZip)) {
      artifactTest.skip('尚未构建苹果分发包；打包后此检查自动启用');
      return;
    }
    assert(fs.existsSync(actZip), '苹果文件夹必须存在静态托管激活版 ZIP');
    assert(fs.existsSync(freeZip), '苹果文件夹必须存在静态托管免激活版 ZIP');
    const sizeMb = fs.statSync(actZip).size / (1024 * 1024);
    assert(sizeMb > 0 && sizeMb < 30.0, `静态托管 ZIP 体积应小于 30 MB，实测 ${sizeMb.toFixed(2)} MB`);

    const listOut = execFileSync('python', [
      '-c',
      'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print("\\n".join(z.namelist()))',
      actZip
    ], { encoding: 'utf8' });
    const entries = new Set(listOut.split(/\r?\n/).map(s => s.trim()).filter(Boolean));
    assert(entries.has('index.html'), 'ZIP 根目录必须直接包含 index.html');
    assert(entries.has('app_updater.js'), 'ZIP 必须包含 app_updater.js');
    assert(entries.has('sw.js'), 'ZIP 必须包含 sw.js');
    assert(!entries.has('manifest.json'), '静态托管 ZIP 不应混入题库 manifest.json');
  });

  await t.test('3. bank_cloud.js 在 HTTPS 纯网页遇到 http:// 局域网地址时直接给出大厅跳转按钮', async () => {
    const statusEl = { innerHTML: '', textContent: '', className: '', style: {}, children: [], appendChild(c) { this.children.push(c); } };
    const createdLinks = [];
    const dom = {
      'bank-cloud-screen': { style: {}, classList: { add() {}, remove() {} } },
      'bc-close-btn': { addEventListener() {} },
      'bc-server-url': { textContent: '' },
      'bc-server-edit': { addEventListener() {} },
      'bc-server-reload': { addEventListener() {} },
      'bc-config-box': { style: {} },
      'bc-url-input': { value: '', focus() {}, addEventListener() {} },
      'bc-url-save': { addEventListener() {} },
      'bc-auto-btn': { disabled: false, addEventListener() {} },
      'bc-status': statusEl,
      'bc-list': { innerHTML: '' },
      'bc-direct-url': { value: '', addEventListener() {} },
      'bc-direct-go': { disabled: false, textContent: '', addEventListener() {} }
    };
    const sb = {
      console,
      setTimeout,
      clearTimeout,
      URL,
      Map,
      Promise,
      location: { protocol: 'https:', hostname: 'demo.axureshow.com' },
      localStorage: {
        getItem: (k) => (k === 'quiz_cloud_manifest_url' ? 'http://192.168.1.18:8777/manifest.json' : ''),
        setItem() {}
      },
      document: {
        readyState: 'complete',
        getElementById: (id) => dom[id] || null,
        createElement: (tag) => {
          const el = { tagName: tag, className: '', textContent: '', href: '', target: '', rel: '', children: [], appendChild(c) { this.children.push(c); } };
          if (tag === 'a') createdLinks.push(el);
          return el;
        },
        addEventListener() {}
      },
      window: null
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'bank_cloud.js'), 'utf8'), sb, { filename: 'bank_cloud.js' });
    await sb.window.__bankCloud.reload(true);
    assert(createdLinks.some(a => a.href === 'http://192.168.1.18:8777/'), '应渲染指向 http://192.168.1.18:8777/ 的大厅跳转按钮');
  });

  await t.test('4. .qsbak gzip 压缩/解压往返与 苹果↔Windows 双向智能融合（10+10=20题、2+2=4生词）', async () => {
    const winSide = createAppleBackupSandbox({ hasBridge: true });
    for (let i = 1; i <= 10; i++) {
      winSide.app.userAnswersMap.bank_main[`q_${i}`] = {
        answered: true, selected: 'A', isCorrect: true, updatedAt: 1000 + i
      };
    }
    winSide.app.userVocabList = [
      { word: 'governor', meaning: '调速器', mastered: false, addTime: 1001, updatedAt: 1001 },
      { word: 'cavitation', meaning: '气蚀', mastered: false, addTime: 1002, updatedAt: 1002 }
    ];
    const winPayload = winSide.app.buildBackupPayload();
    const gz = await winSide.app.compressTextToGzip(JSON.stringify(winPayload));
    assert(gz && winSide.app.isGzipBytes(gz), '压缩产物必须具备 gzip 魔数');
    const restoredText = await winSide.app.decompressGzipToText(gz);
    const parsedFromQsbak = JSON.parse(restoredText);

    const iosSide = createAppleBackupSandbox({ hasBridge: false });
    for (let i = 11; i <= 20; i++) {
      iosSide.app.userAnswersMap.bank_main[`q_${i}`] = {
        answered: true, selected: 'B', isCorrect: false, updatedAt: 2000 + i
      };
    }
    iosSide.app.userVocabList = [
      { word: 'scavenging', meaning: '扫气', mastered: false, addTime: 2001, updatedAt: 2001 },
      { word: 'turbocharger', meaning: '涡轮增压器', mastered: false, addTime: 2002, updatedAt: 2002 }
    ];

    const mergeRes = iosSide.app.applyBackupPayload(parsedFromQsbak, { mode: 'merge' });
    assert(mergeRes.appliedBanks.includes('bank_main'));
    assert.strictEqual(Object.keys(iosSide.app.userAnswersMap.bank_main).length, 20, '合并后应保留双端共 20 题记录');
    assert.strictEqual(iosSide.app.userVocabList.length, 4, '合并后应保留双端共 4 个生词');

    // 验证纯网页端同步弹窗展示苹果互传引导卡片
    iosSide.app.openLanSyncModal();
    assert.strictEqual(iosSide.domMap['lan-web-apple-guide'].style.display, 'block');
    assert.strictEqual(
      iosSide.app.normalizeAppleLanSyncUrl('192.168.31.66'),
      'http://192.168.31.66:8777/sync'
    );
  });

  await t.test('5. 苹果互传地址保留服务端口并统一入口，拒绝原生配对码地址', () => {
    const { app } = createAppleBackupSandbox();
    const cases = [
      ['192.168.1.104', 'http://192.168.1.104:8777/sync'],
      ['192.168.1.104/sync', 'http://192.168.1.104:8777/sync'],
      ['http://192.168.1.104:8777/sync/', 'http://192.168.1.104:8777/sync'],
      ['http://192.168.1.104:8778/manifest.json?x=1#banks', 'http://192.168.1.104:8778/sync'],
      ['192.168.1.104:8777/qr', 'http://192.168.1.104:8777/sync'],
      ['192.168.1.104:80/', 'http://192.168.1.104/sync'],
      ['https://computer.local:8443/update', 'https://computer.local:8443/sync'],
      ['', ''],
      ['not an address', ''],
      ['/sync', ''],
      ['ftp://192.168.1.104:8777', ''],
      ['http://user:password@192.168.1.104:8777', ''],
      ['192.168.1.104:28795', ''],
      ['http://192.168.1.104:28805/quizshell-sync/ping', '']
    ];
    for (const [input, expected] of cases) {
      assert.strictEqual(app.normalizeAppleLanSyncUrl(input), expected, input);
    }
  });

  await t.test('6. 苹果互传按钮拦截错误入口，正确地址才打开并保存', () => {
    const { app, domMap, openedUrls, toasts, store } = createAppleBackupSandbox();
    app.setupAppleLanWebGuide();
    app.setupAppleLanWebGuide();
    const input = domMap['lan-web-server-input'];
    const button = domMap['lan-web-open-sync-btn'];
    input.value = '192.168.1.104:28795';
    button.click();
    assert.strictEqual(openedUrls.length, 0);
    assert.strictEqual(store.has('quiz_apple_lan_server'), false);
    assert.strictEqual(input.focused, true);
    assert(toasts.some(text => text.includes('启动题库服务器.bat') && text.includes('IP:8777')));

    input.value = '192.168.1.104:8778/qr';
    button.click();
    assert.deepStrictEqual(openedUrls, ['http://192.168.1.104:8778/sync']);
    assert.strictEqual(input.value, openedUrls[0]);
    assert.strictEqual(store.get('quiz_apple_lan_server'), openedUrls[0]);
  });
});
