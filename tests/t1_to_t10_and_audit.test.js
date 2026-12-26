#!/usr/bin/env node
// ==========================================================================
// 刷题壳 · T1~T10 全量优化项与全局 Bug 修复端到端回归测试套件
// --------------------------------------------------------------------------
// 所有临时测试目录均建于 D:\quizshell\.tmp_test_*，测试结束在 finally 清理。
// ==========================================================================
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const vm = require('vm');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      // Fetch rejects reserved ports (e.g. 6665-6669) before any HTTP request.
      // Some Windows configurations allocate these from listen(0).
      srv.close(() => {
        if (p < 10000 || p === 10080) getFreePort().then(resolve, reject);
        else resolve(p);
      });
    });
  });
}

function makeMockIDB() {
  const stores = new Map();
  const db = {
    version: 4,
    objectStoreNames: {
      contains: (n) => stores.has(n),
      length: 0,
      item: (i) => [...stores.keys()][i]
    },
    createObjectStore: (n) => {
      if (!stores.has(n)) stores.set(n, new Map());
      db.objectStoreNames.length = stores.size;
      const m = stores.get(n);
      return {
        keyPath: null,
        autoIncrement: false,
        indexNames: { contains: () => false, length: 0 },
        createIndex() {}
      };
    },
    transaction: (names) => {
      const tx = {
        oncomplete: null,
        onerror: null,
        objectStore: (n) => {
          if (!stores.has(n)) stores.set(n, new Map());
          const m = stores.get(n);
          return {
            put: (v, k) => {
              const key = k !== undefined ? k : (v && (v.id || v.bankId || v.key));
              m.set(key, v);
              const req = { result: key, onsuccess: null };
              queueMicrotask(() => req.onsuccess && req.onsuccess({ target: req }));
              return req;
            },
            get: (k) => {
              const req = { result: m.get(k), onsuccess: null };
              queueMicrotask(() => req.onsuccess && req.onsuccess({ target: req }));
              return req;
            },
            delete: (k) => {
              m.delete(k);
              const req = { result: undefined, onsuccess: null };
              queueMicrotask(() => req.onsuccess && req.onsuccess({ target: req }));
              return req;
            },
            getAll: () => {
              const req = { result: [...m.values()], onsuccess: null };
              queueMicrotask(() => req.onsuccess && req.onsuccess({ target: req }));
              return req;
            },
            getAllKeys: () => {
              const req = { result: [...m.keys()], onsuccess: null };
              queueMicrotask(() => req.onsuccess && req.onsuccess({ target: req }));
              return req;
            },
            count: () => {
              const req = { result: m.size, onsuccess: null };
              queueMicrotask(() => req.onsuccess && req.onsuccess({ target: req }));
              return req;
            },
            openCursor: () => {
              const req = { result: null, onsuccess: null };
              queueMicrotask(() => req.onsuccess && req.onsuccess({ target: req }));
              return req;
            }
          };
        }
      };
      setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 0);
      return tx;
    },
    close() {}
  };
  return {
    stores,
    open: () => {
      const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null };
      setTimeout(() => {
        if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
        if (req.onsuccess) req.onsuccess({ target: req });
      }, 0);
      return req;
    }
  };
}

function makeLS(init = {}) {
  const map = new Map(Object.entries(init));
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
    removeItem: (k) => map.delete(String(k)),
    clear: () => map.clear()
  };
}

async function waitHealth(url, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Server health check timeout: ' + url);
}

test('T1~T10 与全局 Bug 审计全链路验证', async (t) => {
  await t.test('Stage 1 Baseline: 修复与 HMAC RFC 2104 长密钥逐字节校验', () => {
    const desk = readText('desktop_app.py');
    const sherpa = readText('sherpa_desktop.py');
    const inst = readText('installer.py');
    const java = readText('android/app/src/main/java/com/quizshell/app/MainActivity.java');
    const actJs = readText('activation.js');

    assert.ok(/['"]sherpa['"],\s*['"]voices['"]/.test(desk), 'desktop_app 需对齐 STORAGE_DIR/sherpa/voices');
    assert.ok(sherpa.includes('import urllib.error'), 'sherpa_desktop 必须导入 urllib.error');
    const releaseVersion = JSON.parse(fs.readFileSync(path.join(ROOT, "version.json"), "utf8")).versionName;
    assert.ok(inst.includes(`APP_VER = "${releaseVersion}"`), "installer.py 版本号需对齐 version.json");
    assert.ok(java.includes('private volatile String pendingSaveContent'), 'MainActivity pendingSaveContent 必须为 volatile');
    assert.ok(java.includes('ALLOWED_ASSET_PACKAGES'), 'MainActivity 需支持白牌 ALLOWED_ASSET_PACKAGES');

    // 验证 activation.js 的超长密钥 (>64B) RFC2104 HMAC 与 Node crypto 完全一致
    const ls = makeLS();
    const ctx = {
      document: { addEventListener() {}, createElement() { return { style: {} }; } },
      localStorage: ls,
      navigator: {},
      location: { search: '', hash: '' },
      console
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    const instrumented = actJs.replace(/return\s*\{\s*gate:\s*gate,/, 'window.__hmacHexTest = hmacSha256Hex;\n  return {\n    gate: gate,');
    vm.runInContext(instrumented, ctx);
    const longKey = Array.from({ length: 80 }, (_, i) => (i * 13 + 7) & 255);
    const actual = ctx.window.__hmacHexTest(longKey, 'DEVICE-ALPHA|中文校验');
    const expected = crypto.createHmac('sha256', Buffer.from(longKey)).update('DEVICE-ALPHA|中文校验', 'utf8').digest('hex');
    assert.equal(actual, expected, 'activation.js 超长密钥 RFC 2104 HMAC 必须与 Node crypto 逐字节一致');
  });

  await t.test('T1 + T5 Server E2E: 公网云端增量同步 (401/200/409/413/群组同步) 与 AI 网关限额', async () => {
    const tmpDir = path.join(ROOT, '.tmp_test_t1_srv');
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });

    const port = await getFreePort();
    const mockUpPort = await getFreePort();
    const adminToken = 'adm_' + crypto.randomBytes(6).toString('hex');
    let upstreamHits = 0;

    const upstreamSrv = http.createServer((req, res) => {
      upstreamHits++;
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: 'cmpl-test',
          choices: [{ message: { role: 'assistant', content: '{"summary":"MockOK"}' }, finish_reason: 'stop' }]
        }));
      });
    });
    await new Promise((r) => upstreamSrv.listen(mockUpPort, '127.0.0.1', r));

    const srvProc = spawn(process.execPath, [
      path.join(ROOT, 'tools', 'activation_server.js'),
      '--port', String(port),
      '--data', tmpDir,
      '--token', adminToken,
      '--ai-url', `http://127.0.0.1:${mockUpPort}`,
      '--ai-key', 'sk-mock-upstream',
      '--ai-quota', '2'
    ], { cwd: ROOT, stdio: 'pipe' });

    try {
      const baseUrl = `http://127.0.0.1:${port}`;
      const health = await waitHealth(baseUrl + '/api/health');
      assert.equal(health.ok, true);
      assert.equal(health.features.cloudSync, true);
      assert.equal(health.features.aiGateway, true);

      // 1) 未带激活凭证调用同步/网关应返回 401
      const r401 = await fetch(baseUrl + '/api/sync/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(r401.status, 401);

      // 2) 生成并激活两台设备（模拟手机与电脑）
      const genRes = await fetch(baseUrl + '/api/admin/gen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': adminToken },
        body: JSON.stringify({ batch: 't1-batch', count: 2 })
      }).then((r) => r.json());
      assert.equal(genRes.ok, true);
      const [codeA, codeB] = genRes.codes;
      const hashOf = (c) => crypto.createHash('sha256').update(c.replace(/[^A-Z0-9]/gi, '').toUpperCase()).digest('hex');
      const hA = hashOf(codeA), hB = hashOf(codeB);
      const devA = 'DEV:PHONE0001', devB = 'DEV:PCWIN0002';
      await fetch(baseUrl + '/api/activate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ codeHash: hA, deviceId: devA }) });
      await fetch(baseUrl + '/api/activate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ codeHash: hB, deviceId: devB }) });

      const headersA = { 'Content-Type': 'application/json', 'X-Sync-Code-Hash': hA, 'X-Device-Id': devA, 'X-Sync-Key': 'QS-GROUP-9988' };
      const headersB = { 'Content-Type': 'application/json', 'X-Sync-Code-Hash': hB, 'X-Device-Id': devB, 'X-Sync-Key': 'QS-GROUP-9988' };

      // 3) 设备 A 首次推送 -> rev 1
      const p1 = await fetch(baseUrl + '/api/sync/push', {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({ baseRev: 0, payload: { banks: { b1: { answers: { q1: { chosen: 'A', ts: 100 } } } } } })
      });
      assert.equal(p1.status, 200);
      const p1Json = await p1.json();
      assert.equal(p1Json.rev, 1);

      // 4) 设备 B 携带共享口令拉取，应拿到设备 A 数据
      const pullB = await fetch(baseUrl + '/api/sync/pull', { method: 'POST', headers: headersB, body: '{}' }).then((r) => r.json());
      assert.equal(pullB.exists, true);
      assert.equal(pullB.rev, 1);
      assert.equal(pullB.payload.banks.b1.answers.q1.chosen, 'A');

      // 5) 设备 B 用过期 baseRev=0 推送，应触发 409 conflict
      const p409 = await fetch(baseUrl + '/api/sync/push', {
        method: 'POST',
        headers: headersB,
        body: JSON.stringify({ baseRev: 0, payload: { banks: { b1: { answers: { q2: { chosen: 'B', ts: 200 } } } } } })
      });
      assert.equal(p409.status, 409);
      const conflictBody = await p409.json();
      assert.equal(conflictBody.serverRev, 1);

      // 6) 用最新 baseRev=1 推送 -> rev 2
      const p2 = await fetch(baseUrl + '/api/sync/push', {
        method: 'POST',
        headers: headersB,
        body: JSON.stringify({ baseRev: 1, payload: { banks: { b1: { answers: { q2: { chosen: 'B', ts: 200 } } } } } })
      }).then((r) => r.json());
      assert.equal(p2.rev, 2);

      // 7) 超过 2 MB 体积限制应返回 413
      const huge = 'X'.repeat(2 * 1024 * 1024 + 5000);
      const p413 = await fetch(baseUrl + '/api/sync/push', {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({ baseRev: 2, payload: { huge } })
      });
      assert.equal(p413.status, 413);

      // 8) T5 AI 体验网关（quota = 2，第 3 次触发 429）
      const gwInfo = await fetch(baseUrl + '/api/ai/gateway-info', { headers: headersA }).then((r) => r.json());
      assert.equal(gwInfo.enabled, true);
      assert.equal(gwInfo.dailyQuota, 2);

      for (let i = 0; i < 2; i++) {
        const chatR = await fetch(baseUrl + '/api/ai/chat', {
          method: 'POST',
          headers: headersA,
          body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], stream: false })
        });
        assert.equal(chatR.status, 200);
      }
      const chat429 = await fetch(baseUrl + '/api/ai/chat', {
        method: 'POST',
        headers: headersA,
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], stream: false })
      });
      assert.equal(chat429.status, 429);
      assert.equal(upstreamHits, 2);
    } finally {
      srvProc.kill();
      await new Promise((r) => upstreamSrv.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('T2 Desktop WebView2 虚拟域名与双 Origin 无损迁移状态机', () => {
    const tmpStorage = path.join(ROOT, '.tmp_test_t2_store');
    fs.rmSync(tmpStorage, { recursive: true, force: true });
    fs.mkdirSync(tmpStorage, { recursive: true });
    try {
      const pyScript = `
import os, json, desktop_app
sd = r'''${tmpStorage}'''
assert desktop_app.LOCAL_ORIGIN_RE.match('https://app.quizshell.local')
assert not desktop_app.LOCAL_ORIGIN_RE.match('https://evil.example.com')
assert desktop_app.LAN_SYNC_ORIGIN_RE.match('https://app.quizshell.local')

# 1. 全新安装目录不触发迁移
fresh_dir = os.path.join(sd, 'fresh')
os.makedirs(fresh_dir, exist_ok=True)
assert desktop_app.detect_migration_needed(fresh_dir) is False
assert os.path.exists(os.path.join(fresh_dir, 'origin_migrated_v1.json'))

# 2. 老版本存在 http_127.0.0.1_28791 IndexedDB 时必须触发迁移
leg_dir = os.path.join(sd, 'legacy')
os.makedirs(os.path.join(leg_dir, 'webview_profile', 'EBWebView', 'Default', 'IndexedDB', 'http_127.0.0.1_28791.indexeddb.leveldb'), exist_ok=True)
assert desktop_app.detect_migration_needed(leg_dir) is True

# 3. 无损迁移暂存读写与完成后自动清理
bundle = json.dumps({
  'dbVersion': 4,
  'localStorage': {'quiz_active_bank_id': 'b1', 'quiz_activation_state': '{"h":"abc"}'},
  'idbStores': [{
    'name': 'bank_images',
    'keyPath': 'key',
    'autoIncrement': False,
    'indexes': [],
    'records': [{'hasOutOfLineKey': False, 'value': {'key': 'img1', 'blob': {'__qsBin': 'blob', 'type': 'image/png', 'b64': 'AQID'}}}]
  }]
})
summary = desktop_app.save_migration_bundle_single(bundle, storage_dir=leg_dir)
assert summary['complete'] is True
assert summary['lsCount'] == 2
assert desktop_app.has_staged_migration_bundle(leg_dir) is True
chunk = desktop_app.read_migration_chunk_lines(0, 10, storage_dir=leg_dir)
assert len(chunk['items']) == 3
desktop_app.mark_migration_done_state({'lsCount': 2}, storage_dir=leg_dir)
assert desktop_app.has_staged_migration_bundle(leg_dir) is False
assert desktop_app.detect_migration_needed(leg_dir) is False
print('PY_T2_OK')
`;
      const out = execFileSync('python', ['-c', pyScript], { cwd: ROOT, encoding: 'utf8' });
      assert.ok(out.includes('PY_T2_OK'));
      assert.ok(readText('bank_cloud.js').includes("hName !== 'app.quizshell.local'"));
      assert.ok(readText('shell_importer.js').includes('await Promise.resolve(bridge.pendingImportInfo())'));
      assert.ok(readText('shell_bootstrap.js').includes('runDesktopOriginMigration'));
    } finally {
      fs.rmSync(tmpStorage, { recursive: true, force: true });
    }
  });

  await t.test('T3 FSRS-4.5 调度曲线与考期倒计时规划', () => {
    const ctx = { console };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(readText('fsrs_engine.js'), ctx);
    const FSRS = ctx.window.FSRSEngine;
    assert.ok(FSRS && typeof FSRS.schedule === 'function' && typeof FSRS.planExamStudy === 'function');

    const now = Date.now();
    const c0 = FSRS.createCard(now);
    const rAgain = FSRS.schedule(c0, 1, now);
    const rHard = FSRS.schedule(c0, 2, now);
    const rGood = FSRS.schedule(c0, 3, now);
    const rEasy = FSRS.schedule(c0, 4, now);
    assert.ok(rAgain.scheduledDays <= rHard.scheduledDays && rHard.scheduledDays <= rGood.scheduledDays && rGood.scheduledDays <= rEasy.scheduledDays);

    const rFresh = FSRS.retrievability(rGood, now + 1 * 86400 * 1000);
    const rPast = FSRS.retrievability(rGood, now + 15 * 86400 * 1000);
    assert.ok(rFresh > rPast && rPast > 0 && rFresh < 1);

    const plan = FSRS.planExamStudy({
      totalQuestions: 500,
      answeredCount: 150,
      masteredCount: 110,
      wrongCount: 40,
      dueCount: 30,
      examDate: new Date(now + 10 * 86400 * 1000).toISOString().slice(0, 10),
      fsrsCards: [rGood, rAgain],
      now
    });
    assert.ok(plan.daysLeft >= 9 && plan.daysLeft <= 11);
    assert.ok(plan.dailyNew >= 1 && plan.dailyReview >= 0);
    assert.ok(Array.isArray(plan.curve) && plan.curve.length >= 2);
  });

  await t.test('T4 30,000 题四科目离线倒排索引建库与跨科目 <100ms 秒搜压测', async () => {
    const idb = makeMockIDB();
    const ls = makeLS();
    const ctx = {
      document: { addEventListener() {}, createElement() { return { style: {} }; } },
      localStorage: ls,
      navigator: {},
      TextEncoder, TextDecoder, Uint8Array, Int32Array, DataView, ArrayBuffer,
      indexedDB: idb,
      location: { search: '', hash: '' },
      setTimeout, clearTimeout, setInterval, clearInterval,
      console
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(readText('shell_importer.js'), ctx);

    const Search = ctx.window.ShellSearchIndex;
    assert.ok(Search && typeof Search.saveIndexForBank === 'function');

    const subjects = [
      { id: 's_main', name: '主推进动力装置', term: '分油机调压阀高压油泵' },
      { id: 's_aux', name: '船舶辅机', term: '分油机离心转鼓排渣阀' },
      { id: 's_mgr', name: '船舶管理', term: '分油机防污染公约油水记录簿' },
      { id: 's_eng', name: '轮机英语', term: 'purifier centrifugal separator governor' }
    ];

    let qSeq = 0;
    const banks = [];
    for (const sub of subjects) {
      const qs = [];
      for (let i = 0; i < 7500; i++) {
        qSeq++;
        const isHit = i === 120 || i === 4500;
        qs.push({
          id: `${sub.id}_q_${i}`,
          question: isHit ? `关于 ${sub.term} 的故障排查分析题 #${i}` : `常规考核题目编号 ${qSeq} 涉及系统部件 ${i % 97}`,
          options: [
            { key: 'A', text: `选项A ${i}` },
            { key: 'B', text: '选项B 常规参数' },
            { key: 'C', text: '选项C 报警值' },
            { key: 'D', text: '选项D 停机' }
          ],
          answer: 'A',
          chapterTitle: `第${(i % 10) + 1}章`
        });
      }
      const bank = { id: sub.id, name: sub.name, questions: qs, chapters: [] };
      banks.push(bank);
      await Search.saveIndexForBank(bank);
    }

    const t0 = Date.now();
    const resCn = await Search.search({ query: '分油机', scope: 'all', banks, limit: 30 });
    const costCn = Date.now() - t0;
    assert.ok(resCn.length >= 6, `预期跨科目命中 >=6 条，实际 ${resCn.length}`);
    assert.ok(new Set(resCn.map((x) => x.bankId)).size >= 3, '跨科目全搜应一次命中多个学科');
    assert.ok(costCn < 100, `3万题跨科目搜索耗时应 <100ms，实际 ${costCn}ms`);

    const t1 = Date.now();
    const resEn = await Search.search({ query: 'centrifugal separator', scope: 'all', banks, limit: 20 });
    const costEn = Date.now() - t1;
    assert.ok(resEn.some((x) => x.bankId === 's_eng'), '应命中轮机英语英文词干索引');
    assert.ok(costEn < 100, `英文查询耗时应 <100ms，实际 ${costEn}ms`);
  });

  await t.test('T5 AI 变式反测 Prompt 与离线批处理 CLI 断点续跑校验', async () => {
    const promptsCtx = { console, window: { __BRAND_CONFIG__: { aiRolePrompt: '自定义考证助教' } } };
    promptsCtx.window.window = promptsCtx.window;
    vm.createContext(promptsCtx);
    vm.runInContext(readText('ai/ai_prompts.js'), promptsCtx);
    const vPrompt = promptsCtx.window.AIPrompts.buildVariantPrompt({
      bankName: '测试库',
      stem: '测试题干',
      options: [{ key: 'A', text: '甲' }],
      correctAnswer: 'A',
      wrongCause: 'concept'
    });
    assert.ok(vPrompt && vPrompt.system.includes('自定义考证助教') && vPrompt.user.includes('概念混淆'));

    const tmpCliDir = path.join(ROOT, '.tmp_test_t5_cli');
    fs.rmSync(tmpCliDir, { recursive: true, force: true });
    fs.mkdirSync(tmpCliDir, { recursive: true });
    try {
      const inJson = path.join(tmpCliDir, 'bank.json');
      const outJson = path.join(tmpCliDir, 'deep_analysis.json');
      fs.writeFileSync(inJson, JSON.stringify({
        name: 'T5 测试库',
        questions: [
          { id: 'q1', stem: '题1', options: ['A', 'B'], answer: 'A' },
          { id: 'q2', stem: '题2', options: ['A', 'B'], answer: 'B' }
        ]
      }));
      const genCli = require(path.join(ROOT, 'tools', 'gen_offline_explanations.js'));
      const dryRes = await genCli.runBatch({ input: inJson, output: outJson, dryRun: true, concurrency: 2 });
      assert.equal(dryRes.pendingCount, 2);

      const batchRes = await genCli.runBatch({
        input: inJson, output: outJson, model: 'mock-m', concurrency: 2, inject: true
      }, async () => '{"summary":"重点解析","correctReason":"依据充分"}');
      assert.equal(batchRes.succeeded, 2);

      // 第二跑自动断点跳过已生成条目
      const resumeRes = await genCli.runBatch({
        input: inJson, output: outJson, model: 'mock-m'
      }, async () => { throw new Error('Should not re-request'); });
      assert.equal(resumeRes.processed, 0);

      const injected = JSON.parse(fs.readFileSync(inJson, 'utf8'));
      assert.equal(injected.questions[0].deepAnalysis.summary, '重点解析');
    } finally {
      fs.rmSync(tmpCliDir, { recursive: true, force: true });
    }
  });

  await t.test('T6 EventBus 解耦 + app.js 模块拆包一致性', () => {
    execFileSync(process.execPath, [path.join(ROOT, 'tools', 'bundle_app.js'), '--check'], { cwd: ROOT, stdio: 'pipe' });
    const appSrc = readText('app.js');
    const busMatch = appSrc.match(/const QuizEventBus = \{[\s\S]*?\n\};/);
    assert.ok(busMatch, 'app.js 必须定义 QuizEventBus');
    const busCtx = { console };
    vm.createContext(busCtx);
    const bus = vm.runInContext(busMatch[0] + '; QuizEventBus;', busCtx);
    const events = [];
    const fn = (d) => events.push(d);
    bus.on('test:ev', fn);
    bus.once('test:ev', (d) => events.push('once:' + d));
    bus.emit('test:ev', 1);
    bus.emit('test:ev', 2);
    bus.off('test:ev', fn);
    bus.emit('test:ev', 3);
    assert.deepEqual(events, [1, 'once:1', 2]);

    bus.addHook('h:filter', (v) => v + '!');
    assert.equal(bus.runHook('h:filter', 'ok'), 'ok!');

    for (const plugin of ['vocab_plus.js', 'recite_plus.js', 'ui_refine.js']) {
      assert.ok(/(?:QuizApp|QA)\.(?:on|addHook)\(/.test(readText(plugin)), `${plugin} 应通过 QuizEventBus 事件/钩子总线接入`);
    }
  });

  await t.test('T7/T8/T9 白牌配置、目录收敛、Release 签名脚本与 AST 检验', () => {
    const defBrand = JSON.parse(readText('brand.config.json'));
    const genBrand = JSON.parse(readText('brands/example_general.brand.json'));
    assert.equal(defBrand.legacyShuiyiPurge, false);
    assert.equal(genBrand.legacyShuiyiPurge, false);
    assert.ok(readText('tools/vmp_shield.js').includes("'ShellBrand'") && readText('tools/vmp_shield.js').includes("'__BRAND_CONFIG__'"));

    // T8 目录治理检查：历史归档与一次性截图目录应已收敛清理
    assert.ok(!fs.existsSync(path.join(ROOT, 'tools', 'archive')), 'tools/archive/ 历史补丁目录不应再残留');
    assert.ok(!fs.existsSync(path.join(ROOT, 'tools', 'eye_shots')), 'tools/eye_shots/ 临时截图目录不应再残留');
    assert.ok(fs.existsSync(path.join(ROOT, 'tools', 'README.md')), 'tools/README.md 必须存在');
    const releaseDir = path.join(ROOT, 'release');
    if (fs.existsSync(releaseDir)) assert.ok(fs.statSync(releaseDir).isDirectory());

    const rootBins = fs.readdirSync(ROOT).filter((f) => /\.(apk|exe|idsig)$/i.test(f));
    assert.deepEqual(rootBins, [], '根目录不应再堆积未收敛的二进制包: ' + rootBins.join(', '));

    const strayPatches = fs.readdirSync(path.join(ROOT, 'tools')).filter((f) => /^(patch_|apply_|append_phase3_|relocate_phase3_|hide_keyboard_|implement_plan_b|remove_huawei_|sync_corner_|_smoke_)/.test(f));
    assert.deepEqual(strayPatches, [], 'tools/ 一级目录不应再残留历史热修/冒烟脚本');

    // T9 PowerShell AST + 关键签名开关校验
    const psCheck = `
foreach ($f in @('${path.join(ROOT, 'build_apk.ps1')}', '${path.join(ROOT, 'tools', 'gen_release_keystore.ps1')}')) {
  $tokens = $null; $errors = $null
  [System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$tokens, [ref]$errors) | Out-Null
  if ($errors -and $errors.Count -gt 0) { throw ("PS Parse Error in " + $f + ": " + $errors[0]) }
}
`;
    execFileSync('powershell', ['-NoProfile', '-Command', psCheck], { cwd: ROOT, stdio: 'pipe' });
    const apkPs1 = readText('build_apk.ps1');
    assert.ok(apkPs1.includes('$RequireReleaseSign') && apkPs1.includes('--v3-signing-enabled true') && apkPs1.includes('apksigner verify'));
    assert.ok(readText('tools/gen_release_keystore.ps1').includes('D:\\quizshell_keys\\quizshell-release.jks'));
  });

  await t.test('T10 QZBK v4 多租户 .bank 全链路加密与跨租户拦截', async () => {
    const tmpV4 = path.join(ROOT, '.tmp_test_t10_v4');
    fs.rmSync(tmpV4, { recursive: true, force: true });
    fs.mkdirSync(tmpV4, { recursive: true });
    try {
      const keyHex = crypto.randomBytes(32).toString('hex');
      const keyPath = path.join(tmpV4, 'vip.key.json');
      fs.writeFileSync(keyPath, JSON.stringify({ tenant: 'marine-vip', key: keyHex }));
      const bankJson = path.join(tmpV4, 'bank.json');
      fs.writeFileSync(bankJson, JSON.stringify({
        name: '多租户专属轮机题库',
        questions: [{ id: 'mq1', type: 'single', stem: '测试题', options: ['A', 'B'], answer: 'A' }]
      }));
      const bankPath = path.join(tmpV4, 'vip.bank');
      execFileSync('python', [path.join(ROOT, 'tools', 'encrypt_bank.py'), '--v4', '--tenant', 'marine-vip', '--key-file', keyPath, bankJson, bankPath], { cwd: ROOT });

      const v4Bytes = fs.readFileSync(bankPath);
      const idb = makeMockIDB();
      const ls = makeLS({ quiz_act_dev_offline: keyHex, quiz_act_dev_tenant: 'marine-vip' });
      const ctx = {
        document: { addEventListener() {}, createElement() { return { style: {} }; } },
        localStorage: ls,
        navigator: {},
        Blob, URL, Response,
        TextEncoder, TextDecoder, Uint8Array, Int32Array, DataView, ArrayBuffer, DecompressionStream,
        indexedDB: idb,
        crypto,
        location: { search: '', hash: '' },
        setTimeout, clearTimeout, setInterval, clearInterval,
        console
      };
      ctx.window = ctx;
      vm.createContext(ctx);
      vm.runInContext(readText('activation.js'), ctx);
      vm.runInContext(readText('shell_importer.js'), ctx);

      const imported = await ctx.window.ShellImporter.importBytes(new Uint8Array(v4Bytes), 'vip.bank', null, { useWorker: false });
      assert.equal(imported.name, '多租户专属轮机题库');

      ls.setItem('quiz_act_dev_tenant', 'org-other');
      await assert.rejects(
        () => ctx.window.ShellImporter.importBytes(new Uint8Array(v4Bytes), 'vip.bank', null, { useWorker: false }),
        /marine-vip/
      );
    } finally {
      fs.rmSync(tmpV4, { recursive: true, force: true });
    }
  });
});
