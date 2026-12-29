// tests/webdav_ios_diagnosis_modular_css.test.js
// 专项回归测试：
//   1. WebDAV 跨网分片增量同步（304 短路 / 单库增量 / 双向拉推 / 412 冲突重拉 / 防密码泄漏 / 防标脏循环）
//   2. iOS 备份守护提醒状态机（UA 判定 / warn & danger 阈值 / 检查点清零 / 24h 静默 / WebDAV 健康免打扰）
//   3. AI 章节高频错题聚类诊脉报告（风险排序 / 本地预分组 / 幻觉 qId 剔除 / 缓存命中 / 专攻题单与笔记闭环）
//   4. ui_refine.js 模块化合包校验 & style.css / ui_refine.css @layer 与 !important 瘦身契约
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

function readRoot(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
}

function makeMockEl(id = '', tag = 'div') {
  const classes = new Set();
  const attrs = {};
  return {
    id,
    tagName: tag.toUpperCase(),
    value: '',
    textContent: '',
    innerHTML: '',
    checked: false,
    disabled: false,
    style: { display: '' },
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, f) => {
        const on = typeof f === 'boolean' ? f : !classes.has(c);
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains: c => classes.has(c)
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
}

function createAppTestEnv(opts = {}) {
  const storage = opts.storage || new Map();
  const els = opts.elements || {};
  const ctx = {
    console,
    Date,
    Math,
    JSON,
    Promise,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    URL,
    AbortController,
    TextDecoder,
    TextEncoder,
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    setTimeout: opts.setTimeout || (() => 1),
    clearTimeout: opts.clearTimeout || (() => {}),
    setInterval: () => 1,
    clearInterval: () => {},
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
      get length() { return storage.size; },
      key: i => [...storage.keys()][i]
    },
    document: {
      visibilityState: 'visible',
      hidden: false,
      body: makeMockEl('body', 'body'),
      documentElement: makeMockEl('html', 'html'),
      getElementById: id => els[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}
    },
    navigator: opts.navigator || { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 0, onLine: true },
    location: { protocol: 'https:', href: 'https://quiz.example.com/', hostname: 'quiz.example.com' },
    fetch: opts.fetch || (async () => ({ ok: false, status: 404, headers: { get: () => '' }, text: async () => '' })),
    addEventListener() {},
    removeEventListener() {}
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  vm.runInNewContext(readRoot('fsrs_engine.js'), ctx, { filename: 'fsrs_engine.js' });
  vm.runInNewContext(readRoot('app.js'), ctx, { filename: 'app.js' });
  return { ctx, storage, els };
}

function makeLightQuizApp(ctx, banks) {
  const app = Object.create(ctx.QuizApp.prototype);
  app.banks = banks || [];
  app.currentBankId = banks && banks[0] ? banks[0].id : null;
  app.currentList = banks && banks[0] ? banks[0].questions.slice() : [];
  app.currentIndex = 0;
  app.currentChapterId = 'all';
  app.currentSectionId = null;
  app.currentPlaylistId = null;
  app.filterMode = 'all';
  app.isReciteMode = false;
  app.hideRecordsMode = false;
  app.showEnglishTranslation = true;
  app.hideReciteOptionTrans = false;
  app.practiceShuffle = false;
  app.optionShuffle = false;
  app.dailyGoal = 30;
  app.currentTheme = 'light';
  app.userAnswersMap = {};
  app.userFavoritesMap = {};
  app.wrongCountsMap = {};
  app.userNotesMap = {};
  app.userCausesMap = {};
  app.userPlaylistsMap = {};
  app.userConfidenceMap = {};
  app.userFsrsMap = {};
  app.userVocabList = [];
  app.dailyStatsMap = {};
  app.examConfig = null;
  app.examPlanConfig = null;
  app.examSession = null;
  app.dom = {};
  app.toasts = [];
  app.showToast = msg => app.toasts.push(msg);
  app.showConfirm = () => {};
  app.emit = () => {};
  app.runHook = (_name, val) => val;
  app.flushAllPendingSaves = () => {};
  app.clearPendingSaveTimers = () => {};
  app.clearAutoAdvanceTimers = () => {};
  app.flushLanSyncUserStore = async () => {};
  app.saveBankPlaylists = bid => {
    ctx.localStorage.setItem('quiz_playlists_' + bid, JSON.stringify(app.userPlaylistsMap[bid] || []));
  };
  app.flushSaveBankNotes = bid => {
    ctx.localStorage.setItem('quiz_notes_v1_' + bid, JSON.stringify(app.userNotesMap[bid] || {}));
  };
  app.saveBankNotes = bid => app.flushSaveBankNotes(bid);
  app.applyScopeAndRender = () => {};
  app.renderBankDrawerContent = () => {};
  app.closeBackupImport = () => {};
  app.setBackupImportStatus = () => {};
  app.setFilter = (mode) => { app.filterMode = mode; };
  app.renderCurrentQuestion = () => {};

  (app.banks || []).forEach(b => {
    app.userAnswersMap[b.id] = app.userAnswersMap[b.id] || {};
    app.userFavoritesMap[b.id] = app.userFavoritesMap[b.id] || {};
    app.wrongCountsMap[b.id] = app.wrongCountsMap[b.id] || {};
    app.userNotesMap[b.id] = app.userNotesMap[b.id] || {};
    app.userCausesMap[b.id] = app.userCausesMap[b.id] || {};
    app.userPlaylistsMap[b.id] = app.userPlaylistsMap[b.id] || [];
    app.userConfidenceMap[b.id] = app.userConfidenceMap[b.id] || {};
    app.userFsrsMap[b.id] = app.userFsrsMap[b.id] || {};
  });
  return app;
}

/** 构造带 ETag / If-None-Match / If-Match 语义的内存 WebDAV 服务端桩 */
function createMemoryWebdavServer() {
  const dirs = new Set(['/dav/']);
  const files = new Map(); // path -> { text, etag }
  const ops = [];
  let revSeq = 0;

  async function requestHandler(method, url, headers = {}, body = null) {
    const m = String(method || 'GET').toUpperCase();
    const parsed = new URL(url);
    const p = decodeURIComponent(parsed.pathname);
    ops.push({ method: m, path: p, headers: { ...headers } });

    const normHdrs = {};
    Object.keys(headers || {}).forEach(k => { normHdrs[k.toLowerCase()] = headers[k]; });

    if (m === 'MKCOL') {
      const dirPath = p.endsWith('/') ? p : p + '/';
      if (dirs.has(dirPath)) return { ok: false, status: 405, text: '', headers: {} };
      dirs.add(dirPath);
      return { ok: true, status: 201, text: '', headers: {} };
    }
    if (m === 'GET') {
      const item = files.get(p);
      if (!item) return { ok: false, status: 404, text: '', headers: {} };
      const inm = normHdrs['if-none-match'];
      if (inm && inm === item.etag) {
        return { ok: false, status: 304, text: '', headers: { etag: item.etag } };
      }
      return { ok: true, status: 200, text: item.text, headers: { etag: item.etag } };
    }
    if (m === 'PUT') {
      const existing = files.get(p);
      const ifMatch = normHdrs['if-match'];
      if ((ifMatch && (!existing || existing.etag !== ifMatch)) ||
          (existing && normHdrs['if-none-match'] === '*')) {
        return { ok: false, status: 412, text: 'Precondition Failed', headers: {} };
      }
      const nextEtag = `"etag-${++revSeq}"`;
      files.set(p, { text: String(body || ''), etag: nextEtag });
      return { ok: true, status: existing ? 204 : 201, text: '', headers: { etag: nextEtag } };
    }
    if (m === 'DELETE') {
      const existed = files.delete(p);
      return { ok: existed, status: existed ? 204 : 404, text: '', headers: {} };
    }
    return { ok: false, status: 405, text: '', headers: {} };
  }

  return { dirs, files, ops, requestHandler };
}

test('1. WebDAV 跨网分片增量同步：304 跳过、单库增量上传、远端融合、412 重试与凭据隔离', async () => {
  const dav = createMemoryWebdavServer();
  const { ctx } = createAppTestEnv({
    fetch: async (url, init = {}) => {
      const res = await dav.requestHandler(init.method || 'GET', url, init.headers || {}, init.body);
      return {
        ok: res.ok,
        status: res.status,
        headers: { get: k => res.headers[String(k).toLowerCase()] || '' },
        text: async () => res.text
      };
    }
  });

  const banks = [
    { id: 'bank_a', name: '船舶辅机', questions: [{ id: 'a1' }, { id: 'a2' }], chapters: [] },
    { id: 'bank_b', name: '轮机英语', questions: [{ id: 'b1' }, { id: 'b2' }], chapters: [] }
  ];
  const app = makeLightQuizApp(ctx, banks);
  app.userAnswersMap.bank_a.a1 = { answered: true, selected: 'A', isCorrect: true, updatedAt: 1000 };
  app.userAnswersMap.bank_b.b1 = { answered: true, selected: 'B', isCorrect: false, updatedAt: 1000 };
  app.saveWebdavConfig({
    enabled: true,
    autoSync: true,
    serverUrl: 'https://dav.example.com/dav',
    username: 'alice',
    passwordEnc: app._utf8ToBase64('secret-app-pw'),
    remoteDir: 'QuizShellSync'
  });

  // 1a) 导出备份包绝不能包含 WebDAV 账号或密码
  const exportedStr = JSON.stringify(app.buildBackupPayload());
  assert.equal(exportedStr.includes('secret-app-pw'), false, '导出备份绝不能泄露 WebDAV 密码');
  assert.equal(exportedStr.includes('quiz_webdav_cfg_v1'), false);

  // 1b) 首次同步：上传三个数据分片，再提交清单
  const r1 = await app.webdavSyncIncremental({ force: true });
  assert.equal(r1.ok, true);
  assert.equal(r1.rev, 1);
  assert.equal(r1.uploadedShards, 3, '首次同步应上传 meta + 2 个题库共 3 个分片');
  assert.ok(dav.files.has('/dav/QuizShellSync/manifest.json'));
  const firstManifest = JSON.parse(dav.files.get('/dav/QuizShellSync/manifest.json').text);
  assert.match(firstManifest.metaFile, /^meta_[a-f0-9]+_\d+\.json$/);
  assert.ok(dav.files.has('/dav/QuizShellSync/' + firstManifest.metaFile));

  // 1c) 无变更再次同步：If-None-Match 命中 304 零字节跳过
  dav.ops.length = 0;
  const r2 = await app.webdavSyncIncremental();
  assert.equal(r2.ok, true);
  assert.equal(r2.skipped, true, '无改动时必须命中 304 短路跳过');
  assert.equal(r2.uploadedShards, 0);
  assert.equal(r2.downloadedShards, 0);
  assert.equal(dav.ops.filter(o => o.method === 'PUT').length, 0);

  // 1d) 仅修改 bank_a，校验只上传 bank_a 分片，bank_b 零上传
  const manBeforeD = JSON.parse(dav.files.get('/dav/QuizShellSync/manifest.json').text);
  dav.ops.length = 0;
  app.userAnswersMap.bank_a.a2 = { answered: true, selected: 'C', isCorrect: true, updatedAt: 2000 };
  const r3 = await app.webdavSyncIncremental();
  assert.equal(r3.ok, true);
  assert.equal(r3.rev, 2);
  assert.equal(r3.uploadedShards, 1, '仅修改 1 个题库时应只上传 1 个题库分片');
  const putPaths = dav.ops.filter(o => o.method === 'PUT').map(o => o.path);
  const manAfterD = JSON.parse(dav.files.get('/dav/QuizShellSync/manifest.json').text);
  assert.notEqual(manAfterD.banks.bank_a.file, manBeforeD.banks.bank_a.file);
  assert.equal(manAfterD.banks.bank_b.file, manBeforeD.banks.bank_b.file);
  assert.deepEqual(putPaths, ['/dav/QuizShellSync/' + manAfterD.banks.bank_a.file, '/dav/QuizShellSync/manifest.json']);

  // 1e) 模拟远端另一台设备更新了 bank_b（且推进 manifest ETag 制造一次 412 冲突场景）
  const manEntry = dav.files.get('/dav/QuizShellSync/manifest.json');
  const manObj = JSON.parse(manEntry.text);
  const bankBFile = manObj.banks.bank_b.file;
  const remoteBankB = JSON.parse(dav.files.get('/dav/QuizShellSync/' + bankBFile).text);
  remoteBankB.answers.b2 = { answered: true, selected: 'D', isCorrect: true, updatedAt: 3000 };
  const newBankBText = JSON.stringify(remoteBankB);
  dav.files.set('/dav/QuizShellSync/' + bankBFile, { text: newBankBText, etag: '"etag-remote-b"' });
  manObj.rev = 3;
  manObj.banks.bank_b.hash = app._webdavFastHash(app._webdavStableStringify(remoteBankB));
  dav.files.set('/dav/QuizShellSync/manifest.json', { text: JSON.stringify(manObj), etag: '"etag-remote-man"' });

  // 本地无修改，拉取远端 bank_b 增量更新并无损融合
  const r4 = await app.webdavSyncIncremental({ force: true });
  assert.equal(r4.ok, true);
  assert.equal(r4.downloadedShards, 1, '应仅下载变更的 bank_b 1 个分片');
  assert.equal(app.userAnswersMap.bank_b.b2 && app.userAnswersMap.bank_b.b2.selected, 'D', '远端 b2 记录应融合到本地');
  assert.equal(app.userAnswersMap.bank_b.b1 && app.userAnswersMap.bank_b.b1.selected, 'B', '本地原有 b1 记录不得丢失');

  // 1f) 模拟 PUT manifest.json 遇 412 乐观锁冲突时自动重拉再推成功
  let injected412 = false;
  const origReq = dav.requestHandler;
  dav.requestHandler = async (method, url, hdrs, body) => {
    const p = decodeURIComponent(new URL(url).pathname);
    if (!injected412 && method === 'PUT' && p.endsWith('/manifest.json')) {
      injected412 = true;
      return { ok: false, status: 412, text: 'Precondition Failed', headers: {} };
    }
    return origReq(method, url, hdrs, body);
  };
  app.userAnswersMap.bank_a.a1 = { answered: true, selected: 'B', isCorrect: false, updatedAt: 4000 };
  const r5 = await app.webdavSyncIncremental({ force: true });
  assert.equal(injected412, true, '应真实触发并捕获一次 412 冲突');
  assert.equal(r5.ok, true, '412 冲突后应自动拉取并重试推送成功');

  // 1g) markSyncDirty 防抖调度 & _webdavApplyingRemote 抑制循环标脏
  let scheduledDelay = null;
  const { ctx: ctxTimer } = createAppTestEnv({
    setTimeout: (_fn, ms) => { scheduledDelay = ms; return 42; }
  });
  const appTimer = makeLightQuizApp(ctxTimer, banks);
  appTimer.saveWebdavConfig({
    enabled: true, autoSync: true, serverUrl: 'https://dav.example.com/dav',
    username: 'alice', passwordEnc: appTimer._utf8ToBase64('pw')
  });
  scheduledDelay = null;
  appTimer._webdavApplyingRemote = true;
  appTimer.markSyncDirty('bank_a', 'remote');
  assert.equal(scheduledDelay, null, '远端融合期间禁止自我标脏循环');
  appTimer._webdavApplyingRemote = false;
  appTimer.markSyncDirty('bank_a', 'answers');
  assert.equal(scheduledDelay, 25000, '本地改动应调度 25s 防抖自动同步');
});

function makeWebdavPeer(dav, elements) {
  const { ctx } = createAppTestEnv({
    elements,
    fetch: async (url, init) => {
      const res = await dav.requestHandler(init.method, url, init.headers, init.body);
      return { ok: res.ok, status: res.status, headers: { get: key => res.headers[key] || '' }, text: async () => res.text };
    }
  });
  const app = makeLightQuizApp(ctx, [{
    id: 'bank_a', name: '测试题库', questions: [{ id: 'a1' }, { id: 'a2' }], chapters: []
  }]);
  app.saveWebdavConfig({
    serverUrl: 'https://dav.example.com/dav', username: 'test', passwordEnc: app._utf8ToBase64('test-password')
  });
  return app;
}

test('切换 WebDAV 账号会废弃旧请求结果，手动同步等待新账号自己的结果', async () => {
  const alpha = createMemoryWebdavServer();
  const beta = createMemoryWebdavServer();
  const entered = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  const changes = [];
  let holdAlpha = false;
  const app = makeWebdavPeer({
    async requestHandler(method, url, headers, body) {
      const target = new URL(url).hostname;
      if (target === 'dav.example.com') {
        if (holdAlpha && method === 'GET' && url.endsWith('/manifest.json')) {
          entered.resolve();
          await unblock.promise;
          return { ok: false, status: 304, headers: {}, text: '' };
        }
        assert.equal(holdAlpha && method === 'PUT', false, '账户切换后不得继续写旧服务');
        return alpha.requestHandler(method, url, headers, body);
      }
      assert.equal(target, 'beta.example.com');
      assert.equal(headers.Authorization, 'Basic ' + Buffer.from('beta:new-password').toString('base64'));
      return beta.requestHandler(method, url, headers, body);
    }
  }, {
    'webdav-server-url': { value: 'https://beta.example.com/dav' },
    'webdav-username': { value: 'beta' },
    'webdav-password': { value: 'new-password' }
  });
  app.setLanSyncStatus = (_type, message, status) => changes.push({ message, status });
  app.initWebdavAutoSync = () => {};
  await app.webdavSyncIncremental();
  holdAlpha = true;
  const oldSync = assert.rejects(app.webdavSyncIncremental(), { code: 'webdav_config_changed' });
  await entered.promise;
  const newSync = app.handleWebdavManualSync();
  assert.equal(app.loadWebdavConfig().lastSyncAt, 0);
  assert.equal(app.loadWebdavConfig().lastManifestEtag, '');
  assert.equal(Object.keys(app.loadWebdavConfig().lastPushedHashes).length, 0);
  unblock.resolve();
  await Promise.all([oldSync, newSync]);

  const remote = beta.files.get('/dav/QuizShellSync/manifest.json');
  assert.ok(remote, '新账号必须实际写入清单');
  assert.equal(app.loadWebdavConfig().lastManifestEtag, remote.etag);
  assert.equal(app.loadWebdavConfig().lastRemoteRev, 1);
  assert.equal(changes.filter(change => change.status === 'ok').length, 1);
  assert.match(changes.at(-1).message, /推送/);
});

test('WebDAV 并发首次同步和更新现有清单均保留两台设备的答题记录', async () => {
  for (const seedManifest of [false, true]) {
    const dav = createMemoryWebdavServer();
    if (seedManifest) await makeWebdavPeer(dav).webdavSyncIncremental();
    const a = makeWebdavPeer(dav);
    const b = makeWebdavPeer(dav);
    a.userAnswersMap.bank_a.a1 = { answered: true, selected: 'A', isCorrect: true, updatedAt: 1000 };
    b.userAnswersMap.bank_a.a2 = { answered: true, selected: 'B', isCorrect: true, updatedAt: 2000 };
    const bothReady = Promise.withResolvers();
    const request = dav.requestHandler;
    let attempts = 0;
    let conflicts = 0;
    dav.requestHandler = async (method, url, headers, body) => {
      if (method === 'PUT' && url.endsWith('/manifest.json') && ++attempts <= 2) {
        if (attempts === 2) bothReady.resolve();
        await bothReady.promise;
      }
      const res = await request(method, url, headers, body);
      if (res.status === 412) conflicts++;
      return res;
    };
    const results = await Promise.all([a.webdavSyncIncremental(), b.webdavSyncIncremental()]);
    assert.equal(results.every(r => r.ok), true);
    assert.equal(conflicts, 1);
    const manifest = JSON.parse(dav.files.get('/dav/QuizShellSync/manifest.json').text);
    const remote = JSON.parse(dav.files.get('/dav/QuizShellSync/' + manifest.banks.bank_a.file).text);
    assert.deepEqual(Object.keys(remote.answers).sort(), ['a1', 'a2']);
  }
});

test('WebDAV 接受仅元数据增量并读取旧清单的固定元数据文件', async () => {
  const dav = createMemoryWebdavServer();
  const a = makeWebdavPeer(dav);
  const b = makeWebdavPeer(dav);
  await a.webdavSyncIncremental();
  await b.webdavSyncIncremental();
  a.dailyStatsMap['2026-12-09'] = { a: 5, c: 4 };
  assert.equal((await a.webdavSyncIncremental()).uploadedShards, 1);

  const manifestPath = '/dav/QuizShellSync/manifest.json';
  const serverManifest = dav.files.get(manifestPath);
  const legacy = JSON.parse(serverManifest.text);
  const meta = dav.files.get('/dav/QuizShellSync/' + legacy.metaFile);
  dav.files.set('/dav/QuizShellSync/meta.json', meta);
  delete legacy.metaFile;
  dav.files.set(manifestPath, { text: JSON.stringify(legacy), etag: '"legacy"' });

  const result = await b.webdavSyncIncremental();
  assert.equal(result.downloadedShards, 1);
  assert.equal(result.uploadedShards, 0);
  assert.equal(b.dailyStatsMap['2026-12-09'].a, 5);
  assert.equal(b.dailyStatsMap['2026-12-09'].c, 4);
  assert.ok(b.validateBackupPayload({ banks: {} }), '常规空备份仍应拒绝');
});

test('两端同日答题会累计，旧版历史与重复同步不会重复计数', async () => {
  const dav = createMemoryWebdavServer();
  const a = makeWebdavPeer(dav);
  const b = makeWebdavPeer(dav);
  const day = a.getTodayKey();
  for (const app of [a, b]) {
    app.dailyGoal = 30;
    app.dailyStatsMap[day] = { a: 7, c: 5 };
    await app.webdavSyncIncremental();
  }
  for (let i = 0; i < 20; i++) a.recordDailyStat(true);
  for (let i = 0; i < 15; i++) b.recordDailyStat(false);
  await a.webdavSyncIncremental();
  await b.webdavSyncIncremental();
  await a.webdavSyncIncremental();

  for (const app of [a, b]) {
    const count = app.dailyStatsMap[day];
    assert.equal(count.a, 42);
    assert.equal(count.c, 25);
    assert.equal(app.calcStreak(), 1);
    assert.equal(Object.keys(count.sources).length, 2);
    const replay = app.mergeDailyStats(app.dailyStatsMap, { [day]: { a: 42, c: 25 } });
    assert.equal(replay[day].a, 42, '旧版回传同一统计不能累加');
  }
  a.recordDailyStat(false);
  await a.webdavSyncIncremental();
  await b.webdavSyncIncremental();
  assert.equal(b.dailyStatsMap[day].a, 43);
  assert.equal(b.dailyStatsMap[day].c, 25);
});

test('WebDAV 拒绝与清单哈希不匹配的分片，并保留本地修改', async () => {
  const dav = createMemoryWebdavServer();
  const a = makeWebdavPeer(dav);
  const b = makeWebdavPeer(dav);
  a.userAnswersMap.bank_a.a1 = { answered: true, selected: 'A', isCorrect: true, updatedAt: 1000 };
  b.userAnswersMap.bank_a.a2 = { answered: true, selected: 'B', isCorrect: true, updatedAt: 2000 };
  await a.webdavSyncIncremental();
  const manifest = JSON.parse(dav.files.get('/dav/QuizShellSync/manifest.json').text);
  dav.files.get('/dav/QuizShellSync/' + manifest.banks.bank_a.file).text = '{}';
  dav.ops.length = 0;
  await assert.rejects(b.webdavSyncIncremental(), /与清单不一致/);
  assert.equal(b.userAnswersMap.bank_a.a2.selected, 'B');
  assert.equal(dav.ops.some(op => op.method === 'PUT'), false);
});

test('2. iOS 备份守护提醒状态机：环境识别、阈值递进、检查点归零与 24h 静默', () => {
  const banner = makeMockEl('ios-backup-guard-banner');
  const titleEl = makeMockEl('ios-guard-title');
  const descEl = makeMockEl('ios-guard-desc');
  const { ctx } = createAppTestEnv({
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)', maxTouchPoints: 5, onLine: true },
    elements: {
      'ios-backup-guard-banner': banner,
      'ios-guard-title': titleEl,
      'ios-guard-desc': descEl
    }
  });
  const app = makeLightQuizApp(ctx, []);
  assert.equal(app.isIosWebEnvironment(), true, 'iPhone Safari 应识别为 iOS 网页环境');

  // 存在原生桥时视为原生壳，不弹网页备份提醒
  ctx.__SecurityEngine = { webdavHttpRequest: () => ({}) };
  assert.equal(app.isIosWebEnvironment(), false, '存在原生壳桥接时不应误报 iOS 网页风险');
  delete ctx.__SecurityEngine;

  const baseTs = Date.now() - 1000;
  app.saveBackupGuardState({ firstSeenAt: baseTs, lastBackupAt: 0, answersSinceBackup: 10, lastRemindDismissAt: 0 });
  let st = app.evaluateBackupGuardStatus(baseTs + 1000);
  assert.equal(st.level, 'safe');
  assert.equal(st.shouldShowBanner, false);

  // 满 30 题触发 warn
  app.saveBackupGuardState({ answersSinceBackup: 32 });
  st = app.evaluateBackupGuardStatus(baseTs + 1000);
  assert.equal(st.level, 'warn');
  assert.equal(st.shouldShowBanner, true);
  app.renderIosBackupGuardBanner();
  assert.equal(banner.classList.contains('is-warn'), true);
  assert.equal(banner.style.display, '');

  // 24h 稍后提醒可暂隐 warn
  app.dismissIosBackupGuard(24);
  st = app.evaluateBackupGuardStatus(Date.now() + 60 * 1000);
  assert.equal(st.shouldShowBanner, false, '24h 静默期内 warn 不再弹横幅');

  // 满 5 天或 80 题升级 danger（高危不可长期静默）
  app.saveBackupGuardState({ answersSinceBackup: 85 });
  st = app.evaluateBackupGuardStatus(Date.now() + 60 * 1000);
  assert.equal(st.level, 'danger');
  assert.equal(st.shouldShowBanner, true, '升级为 danger 高危时必须提醒用户备份');

  // 导出 .qsbak 或 WebDAV 同步后立刻清零并回到 safe
  app.recordBackupCheckpoint('qsbak');
  st = app.evaluateBackupGuardStatus();
  assert.equal(st.level, 'safe');
  assert.equal(st.answersSinceBackup, 0);
  assert.equal(st.shouldShowBanner, false);

  // 开启 WebDAV 自动同步且 24h 内同步过，即便累计答题很多也免打扰
  app.saveBackupGuardState({ answersSinceBackup: 120, lastBackupAt: 0 });
  app.saveWebdavConfig({ enabled: true, autoSync: true, lastSyncAt: Date.now() - 3600 * 1000 });
  st = app.evaluateBackupGuardStatus();
  assert.equal(st.webdavHealthy, true);
  assert.equal(st.level, 'safe');
  assert.equal(st.shouldShowBanner, false);
});

test('3. AI 章节高频错题聚类诊脉：风险排序、幻觉 qId 剔除、缓存命中与复习闭环动作', async () => {
  const storage = new Map();
  const chatCalls = [];
  const sb = {
    console, Date, Math, JSON, Promise, Set, Map, Array, Object, String, Number, Boolean, RegExp, Error,
    __safeStorage: {
      get: k => (storage.has(k) ? storage.get(k) : null),
      set: (k, v) => storage.set(k, String(v))
    },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v))
    },
    document: { getElementById: () => null, querySelectorAll: () => [] },
    addEventListener() {},
    removeEventListener() {}
  };
  sb.window = sb;

  vm.runInNewContext(readRoot('ai/ai_prompts.js'), sb, { filename: 'ai_prompts.js' });
  vm.runInNewContext(readRoot('ai/ai_client.js'), sb, { filename: 'ai_client.js' });
  vm.runInNewContext(readRoot('ai/ai_diagnosis.js'), sb, { filename: 'ai_diagnosis.js' });

  let usageCount = 0;
  sb.AIAssistant = {
    cfg: { dailyLimit: 50 },
    configured: () => true,
    usageToday: () => usageCount,
    incrUsage: () => { usageCount++; },
    getEffectiveCfg: () => ({ baseUrl: 'https://test.invalid/v1', apiKey: 'k', model: 'm' })
  };

  const bank = {
    id: 'marine_aux',
    name: '船舶辅机',
    chapters: [
      { id: 'ch_pump', title: '第一章 船用泵', sections: [{ id: 's1', title: '离心泵汽蚀' }] },
      { id: 'ch_boiler', title: '第二章 船用锅炉', sections: [{ id: 's2', title: '水位控制' }] }
    ],
    questions: [
      { id: 'q1', chapterId: 'ch_pump', sectionId: 's1', question: '离心泵发生汽蚀的根本原因是？', answer: 'A' },
      { id: 'q2', chapterId: 'ch_pump', sectionId: 's1', question: '提高离心泵抗汽蚀性能的措施是？', answer: 'B' },
      { id: 'q3', chapterId: 'ch_boiler', sectionId: 's2', question: '锅炉水位双位控制滞后原因？', answer: 'C' }
    ]
  };
  const notesSaved = [];
  const playlistsSaved = [];
  const app = {
    banks: [bank],
    currentBankId: 'marine_aux',
    userAnswersMap: {
      marine_aux: {
        q1: { answered: true, selected: 'B', isCorrect: false },
        q2: { answered: true, selected: 'A', isCorrect: false },
        q3: { answered: true, selected: 'A', isCorrect: false }
      }
    },
    wrongCountsMap: { marine_aux: { q1: 5, q2: 3, q3: 1 } },
    userCausesMap: { marine_aux: { q1: 'concept', q2: 'concept', q3: 'careless' } },
    userFsrsMap: { marine_aux: { q1: { lapses: 4 }, q2: { lapses: 2 }, q3: { lapses: 0 } } },
    userNotesMap: { marine_aux: {} },
    userPlaylistsMap: { marine_aux: [] },
    filterMode: 'all',
    currentPlaylistId: null,
    getCurrentBank: () => bank,
    getBankDisplayName: b => b.name,
    getCurrentBankAnswers: () => app.userAnswersMap.marine_aux,
    getCurrentBankWrongCounts: () => app.wrongCountsMap.marine_aux,
    getCurrentBankCauses: () => app.userCausesMap.marine_aux,
    saveBankPlaylists: bid => playlistsSaved.push(bid),
    flushSaveBankNotes: bid => notesSaved.push(bid),
    setFilter: mode => { app.filterMode = mode; },
    showToast() {},
    renderCurrentQuestion() {}
  };
  sb.app = app;

  // 3a) 本地风险扫描与排序
  const diag = sb.AIDiagnosis.collectChapterWrongDiagnostics(app);
  assert.equal(diag.chapters[0].id, 'ch_pump', '高频连错且失分更重的船用泵章必须排第一');
  assert.ok(diag.localClusters.length >= 1, '离线 0-Token 应生成预分组聚类');

  // 3b) Prompt 构建含题号白名单与严格 JSON 要求
  const promptPair = sb.AIPrompts.buildDiagnosisPrompt(diag);
  assert.ok(promptPair.system.includes('questionIds'));
  assert.ok(promptPair.user.includes('[qId=q1]') && promptPair.user.includes('[qId=q2]'));

  // 3c) 模拟 AI 返回含幻觉 qId ('q_fake_999') 的报告，验证白名单剔除 & 缓存命中
  sb.AIClient.chat = async (_cfg, messages) => {
    chatCalls.push(messages);
    return JSON.stringify({
      overallSummary: '离心泵汽蚀边界条件混淆是头号失分病灶。',
      severity: 'high',
      clusters: [
        {
          name: '离心泵汽蚀判据混淆',
          rootCause: '未区分吸入真空度与有效汽蚀余量的因果关系',
          commonTrap: '将流量增大误认为可消除汽蚀',
          fixStrategy: '先判吸口压力与饱和蒸汽压差',
          questionIds: ['q1', 'q2', 'q_fake_999'],
          priority: 'high'
        },
        {
          name: '纯幻觉空聚类',
          rootCause: '不存在',
          commonTrap: '不存在',
          fixStrategy: '不存在',
          questionIds: ['q_ghost_1'],
          priority: 'low'
        }
      ],
      studyPlan: [{ step: '重刷汽蚀专攻', action: '集中重做 q1/q2 并对照原理', estMinutes: 12 }],
      blindspotTips: ['区分 NPSHa 与 NPSHr']
    });
  };

  const res1 = await sb.AIDiagnosis.requestDiagnosis({ app, chapterId: 'all' });
  assert.equal(res1.fromCache, false);
  assert.equal(usageCount, 1);
  assert.equal(res1.report.clusters.length, 1, '全幻觉题号的空聚类必须被整组丢弃');
  assert.deepEqual(Array.from(res1.report.clusters[0].questionIds), ['q1', 'q2'], '幻觉题号 q_fake_999 必须被精准剔除');

  // 再次请求应命中本地缓存，不额外调模型
  const res2 = await sb.AIDiagnosis.requestDiagnosis({ app, chapterId: 'all' });
  assert.equal(res2.fromCache, true);
  assert.equal(chatCalls.length, 1);

  // 3d) 闭环动作 ①：专攻本类错题 -> 生成专项题单并切换到 playlist 模式
  const cluster = res1.report.clusters[0];
  const launchRes = sb.AIDiagnosis.launchClusterPractice(cluster, diag, app);
  assert.equal(launchRes.ok, true);
  assert.equal(launchRes.count, 2);
  assert.equal(app.filterMode, 'playlist');
  assert.equal(app.currentPlaylistId, launchRes.playlistId);
  assert.equal(playlistsSaved.length, 1);
  assert.ok(app.userPlaylistsMap.marine_aux[0].name.includes('诊脉'));

  // 3e) 闭环动作 ②：写入错题笔记（遵循 { text, updatedAt } 对象结构并保留原笔记，二次执行幂等跳过）
  app.userNotesMap.marine_aux = { q1: { text: '原有个人笔记', updatedAt: 1000 } };
  const noteRes1 = sb.AIDiagnosis.saveClusterNotesToQuestions(cluster, app);
  assert.equal(noteRes1.updatedCount, 2);
  assert.equal(typeof app.userNotesMap.marine_aux.q1, 'object');
  assert.ok(app.userNotesMap.marine_aux.q1.text.includes('原有个人笔记'), '追加诊脉处方不得摧毁原有个人笔记');
  assert.ok(app.userNotesMap.marine_aux.q1.text.includes('【AI 诊脉·离心泵汽蚀判据混淆】'));
  assert.ok(app.userNotesMap.marine_aux.q1.updatedAt > 0);
  const noteRes2 = sb.AIDiagnosis.saveClusterNotesToQuestions(cluster, app);
  assert.equal(noteRes2.updatedCount, 0, '重复写入同一诊脉处方应幂等跳过');

  // 3f) Markdown 导出完整性
  const md = sb.AIDiagnosis.formatReportMarkdown(res1.report, diag);
  assert.ok(md.includes('离心泵汽蚀判据混淆') && md.includes('区分 NPSHa 与 NPSHr'));
});

test('4. ui_refine.js 模块化合包契约与 CSS @layer / !important 瘦身验收', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'bundle_app.js'), '--check'], { cwd: ROOT, stdio: 'pipe' });
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'bundle_ui_refine.js'), '--check'], { cwd: ROOT, stdio: 'pipe' });
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'check_css_balance.js'), 'style.css'], { cwd: ROOT, stdio: 'pipe' });
  execFileSync(process.execPath, [path.join(ROOT, 'tools', 'check_css_balance.js'), 'ui_refine.css'], { cwd: ROOT, stdio: 'pipe' });

  const uiDirFiles = fs.readdirSync(path.join(ROOT, 'src', 'ui_refine')).filter(f => /^\d+_.*\.js$/.test(f)).sort();
  assert.equal(uiDirFiles.length, 10, 'src/ui_refine/ 应包含 10 个模块源码分片');
  const styleDirFiles = fs.readdirSync(path.join(ROOT, 'src', 'ui_refine_style')).filter(f => /^\d+_.*\.css$/.test(f));
  assert.equal(styleDirFiles.length, 28, 'src/ui_refine_style/ 应包含 28 个模块源码分片');

  const styleCss = readRoot('style.css');
  const refineCss = readRoot('ui_refine.css');
  assert.ok(styleCss.startsWith('@layer base, components, layout, refine, utilities;'), 'style.css 必须在首行统一声明 @layer 层序');
  assert.ok(refineCss.startsWith('@layer base, components, layout, refine, utilities;'), 'ui_refine.css 必须在首行统一声明 @layer 层序');
  assert.ok(styleCss.includes('@layer base {') && styleCss.includes('@layer components {') && styleCss.includes('@layer layout {'));
  assert.ok(refineCss.includes('@layer refine {'));

  const styleImpCount = (styleCss.match(/!important/g) || []).length;
  const refineImpCount = (refineCss.match(/!important/g) || []).length;
  assert.ok(styleImpCount <= 700, `style.css !important 应 <= 700，当前为 ${styleImpCount}`);
  assert.ok(refineImpCount <= 120, `ui_refine.css !important 应 <= 120，当前为 ${refineImpCount}`);
});
