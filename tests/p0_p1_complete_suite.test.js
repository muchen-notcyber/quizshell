// tests/p0_p1_complete_suite.test.js
// P0 收官（无损原图二进制分离存储 + 全量用户数据入库）与 P1（智能融合 + 热点/局域网双向交换 + 勘误微补丁）专项测试
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function createMemoryIndexedDB() {
  const databases = new Map();
  function cloneVal(v) {
    if (v instanceof Uint8Array) return new Uint8Array(v);
    if (v && typeof v === 'object') {
      if (Array.isArray(v)) return v.map(cloneVal);
      const out = {};
      for (const k of Object.keys(v)) out[k] = cloneVal(v[k]);
      return out;
    }
    return v;
  }

  return {
    _databases: databases,
    open(name, version = 1) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        try {
          let dbMeta = databases.get(name);
          const isNew = !dbMeta;
          if (isNew) {
            dbMeta = { version: 0, stores: new Map() };
            databases.set(name, dbMeta);
          }
          const needsUpgrade = isNew || (version > dbMeta.version);
          const handle = {
            name,
            version: dbMeta.version,
            close() {},
            objectStoreNames: { contains(s) { return dbMeta.stores.has(s); } },
            createObjectStore(s, opts = {}) {
              if (!dbMeta.stores.has(s)) dbMeta.stores.set(s, { keyPath: opts.keyPath || null, data: new Map() });
              return { name: s };
            },
            transaction(storeNames, mode = 'readonly') {
              const tx = {
                mode, error: null, oncomplete: null, onerror: null, onabort: null, _pending: 0,
                _scheduleComplete() {
                  if (tx._completeScheduled) return;
                  tx._completeScheduled = true;
                  const done = () => {
                    if (tx._pending > 0) return queueMicrotask(done);
                    if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
                  };
                  queueMicrotask(done);
                },
                objectStore(sName) {
                  const sDef = dbMeta.stores.get(sName);
                  if (!sDef) throw new Error(`ObjectStore not found: ${sName}`);
                  tx._scheduleComplete();
                  const wrap = (fn) => {
                    tx._pending++;
                    const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                    queueMicrotask(() => {
                      try {
                        r.result = fn();
                        if (typeof r.onsuccess === 'function') r.onsuccess({ target: r });
                      } catch (e) {
                        r.error = e; tx.error = e;
                        if (typeof r.onerror === 'function') r.onerror({ target: r });
                        if (typeof tx.onerror === 'function') tx.onerror({ target: tx });
                      } finally { tx._pending--; }
                    });
                    return r;
                  };
                  return {
                    get(k) { return wrap(() => sDef.data.has(k) ? cloneVal(sDef.data.get(k)) : undefined); },
                    getAll() { return wrap(() => Array.from(sDef.data.values()).map(cloneVal)); },
                    getAllKeys() { return wrap(() => Array.from(sDef.data.keys())); },
                    put(v) {
                      if (mode !== 'readwrite') throw new Error('ReadOnlyError');
                      return wrap(() => { const k = sDef.keyPath ? v[sDef.keyPath] : undefined; sDef.data.set(k, cloneVal(v)); return k; });
                    },
                    delete(k) {
                      if (mode !== 'readwrite') throw new Error('ReadOnlyError');
                      return wrap(() => { sDef.data.delete(k); return undefined; });
                    },
                    openCursor() {
                      const entries = Array.from(sDef.data.entries());
                      let idx = 0;
                      const cReq = { result: null, error: null, onsuccess: null, onerror: null };
                      tx._pending++;
                      const step = () => queueMicrotask(() => {
                        if (idx >= entries.length) {
                          cReq.result = null;
                          if (typeof cReq.onsuccess === 'function') cReq.onsuccess({ target: cReq });
                          tx._pending--;
                          return;
                        }
                        const [k, v] = entries[idx++];
                        cReq.result = { key: k, value: cloneVal(v), continue() { step(); } };
                        if (typeof cReq.onsuccess === 'function') cReq.onsuccess({ target: cReq });
                      });
                      step();
                      return cReq;
                    }
                  };
                }
              };
              return tx;
            }
          };
          req.result = handle;
          if (needsUpgrade) {
            dbMeta.version = version;
            handle.version = version;
            if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
          }
          if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
        } catch (err) {
          req.error = err;
          if (typeof req.onerror === 'function') req.onerror({ target: req });
        }
      });
      return req;
    }
  };
}

/**
 * 构造无压缩 (STORE, method=0) 的内存标准 ZIP 字节，用于测试真实二进制图片包导入。
 */
function buildStoreZip(entries) {
  const enc = new TextEncoder();
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = enc.encode(name);
    const body = data instanceof Uint8Array ? data : enc.encode(String(data));
    const lh = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(lh.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(6, 0x0800, true); // UTF-8
    ldv.setUint16(8, 0, true);      // STORE
    ldv.setUint32(18, body.length, true);
    ldv.setUint32(22, body.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(ch.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint32(20, body.length, true);
    cdv.setUint32(24, body.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    localParts.push(lh, body);
    cdParts.push(ch);
    offset += lh.length + body.length;
  }
  const cdOffset = offset;
  let cdSize = 0;
  cdParts.forEach(p => { cdSize += p.length; });
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, entries.length, true);
  edv.setUint16(10, entries.length, true);
  edv.setUint32(12, cdSize, true);
  edv.setUint32(16, cdOffset, true);

  const totalLen = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of localParts) { out.set(p, pos); pos += p.length; }
  for (const p of cdParts) { out.set(p, pos); pos += p.length; }
  out.set(eocd, pos);
  return out;
}

function createSandbox(idb, initialLs = {}) {
  const domMap = new Map();
  const blobRegistry = new Map();
  const revokedUrls = [];
  let blobSeq = 0;

  function makeEl(id = '') {
    const el = {
      id, tagName: 'DIV', nodeType: 1, dataset: {}, src: '',
      style: { setProperty() {}, display: '', width: '', height: '' },
      _classes: new Set(), className: '',
      classList: {
        add(...a) { a.forEach(c => el._classes.add(c)); el.className = [...el._classes].join(' '); },
        remove(...a) { a.forEach(c => el._classes.delete(c)); el.className = [...el._classes].join(' '); },
        toggle(c, f) { const on = f !== undefined ? !!f : !el._classes.has(c); if (on) el._classes.add(c); else el._classes.delete(c); el.className = [...el._classes].join(' '); return on; },
        contains(c) { return el._classes.has(c); }
      },
      _listeners: {},
      addEventListener(ev, fn) { (el._listeners[ev] = el._listeners[ev] || []).push(fn); },
      removeEventListener() {},
      click() { (el._listeners.click || []).forEach(fn => fn({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} })); },
      setAttribute(k, v) { if (k.startsWith('data-')) el.dataset[k.slice(5)] = String(v); },
      getAttribute(k) { return k.startsWith('data-') ? (el.dataset[k.slice(5)] ?? null) : null; },
      removeAttribute() {},
      getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; },
      getContext() { return { setTransform() {}, clearRect() {}, scale() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, stroke() {}, arc() {}, fill() {} }; },
      children: [], clientWidth: 400, clientHeight: 400, parentElement: null,
      appendChild(c) { if (c && c._fragChildren) c._fragChildren.forEach(x => el.appendChild(x)); else if (c) { c.parentElement = el; el.children.push(c); } return c; },
      insertBefore(c) { return el.appendChild(c); },
      removeChild() {}, scrollIntoView() {}, focus() {},
      querySelector() { return makeEl(); },
      querySelectorAll() { return []; },
      closest() { return null; },
      _innerHTML: '',
      get innerHTML() { return el._innerHTML; },
      set innerHTML(v) { el._innerHTML = String(v || ''); el.children = []; },
      textContent: '', value: ''
    };
    return el;
  }
  const getEl = (id) => { if (!domMap.has(id)) domMap.set(id, makeEl(id)); return domMap.get(id); };

  const lsData = Object.assign({}, initialLs);
  const localStorageMock = {
    get length() { return Object.keys(lsData).length; },
    key(i) { return Object.keys(lsData)[i] ?? null; },
    getItem(k) { return Object.prototype.hasOwnProperty.call(lsData, k) ? lsData[k] : null; },
    setItem(k, v) { lsData[k] = String(v); },
    removeItem(k) { delete lsData[k]; },
    _raw: lsData
  };

  class MockBlob {
    constructor(parts, opts = {}) {
      const chunks = parts.map(p => (p instanceof Uint8Array ? p : new Uint8Array(p)));
      const total = chunks.reduce((s, c) => s + c.length, 0);
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.length; }
      this.bytes = out;
      this.type = opts.type || '';
    }
  }
  const MockURL = {
    createObjectURL(blob) {
      const u = `blob:quizshell-test/${++blobSeq}`;
      blobRegistry.set(u, blob);
      return u;
    },
    revokeObjectURL(u) { revokedUrls.push(u); }
  };

  const ctx = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, Promise, Map, Set, Array, Object, String, Number, Boolean,
    JSON, Math, Date, RegExp, Error, Uint8Array, DataView, TextDecoder, TextEncoder,
    Blob: MockBlob, URL: MockURL,
    indexedDB: idb, localStorage: localStorageMock,
    navigator: { userAgent: 'node-test' },
    requestAnimationFrame: (fn) => fn(),
    matchMedia: () => ({ matches: false }),
    document: {
      readyState: 'complete',
      head: makeEl('head'), documentElement: makeEl('html'), body: makeEl('body'), scrollingElement: makeEl('html'),
      getElementById: getEl,
      querySelector: (sel) => sel === '.card-main-col' ? getEl('card-main-col') : makeEl(),
      querySelectorAll: () => [],
      addEventListener() {}, removeEventListener() {},
      createElement: (tag) => { const e = makeEl(); e.tagName = String(tag || 'div').toUpperCase(); return e; },
      createDocumentFragment: () => ({ _fragChildren: [], appendChild(c) { this._fragChildren.push(c); } })
    },
    getEl, makeEl, _blobRegistry: blobRegistry, _revokedUrls: revokedUrls
  };
  ctx.window = ctx;
  ctx.window.addEventListener = () => {};
  ctx.window.removeEventListener = () => {};
  ctx.window.scrollTo = () => {};
  ctx.window.scrollBy = () => {};
  ctx.window.dispatchEvent = () => {};
  ctx.window.getSelection = () => ({ toString: () => '' });
  vm.createContext(ctx);
  return ctx;
}

function loadScripts(ctx, files) {
  for (const rel of files) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), ctx, { filename: rel });
  }
}

test('P0 收官 + P1 核心能力专项全链路回归测试', async (t) => {
  await t.test('1. 无损原图二进制分离存储：原字节 100% 一致、按需水合与删库清理', async () => {
    const idb = createMemoryIndexedDB();
    const ctx = createSandbox(idb);
    loadScripts(ctx, ['bank_cleaner.js', 'shell_importer.js']);

    // 构造真实 PNG 字节特征（含高清无损像素数据头尾）
    const origPngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x01, 0x23, 0x45, 0x67, 0x89, 0xAB, 0xCD, 0xEF, 0xFE, 0xDC]);
    const bankJson = {
      name: '带高清原图测试库',
      questions: [
        {
          id: 'img_q1',
          type: 'single',
          question: '<p>观察结构图：<img src="images/diagram.png" alt="高清原理图说明"></p>',
          options: ['A. 正确', 'B. 错误'],
          answer: 'A'
        }
      ]
    };
    const zipBytes = buildStoreZip([
      { name: 'bank.json', data: JSON.stringify(bankJson) },
      { name: 'images/diagram.png', data: origPngBytes }
    ]);

    const imported = await ctx.ShellImporter.importBytes(zipBytes, 'diagram_test.bank');
    const qHtml = imported.questions[0].question;
    assert.ok(!qHtml.includes('data:image/png;base64'), '正文中绝不再内联超长 Base64 图片字符串');
    assert.ok(qHtml.includes('data-qzimg="'), '正文图片必须绑定 data-qzimg 键');
    assert.ok(qHtml.includes('alt="高清原理图说明"'), '不得损坏原 img 标签的 alt 属性');

    const imgKeyMatch = qHtml.match(/data-qzimg="([^"]+)"/);
    assert.ok(imgKeyMatch, '必须能解析出图片唯一键');
    const imgKey = imgKeyMatch[1];

    // 校验 bank_images 表中保存的字节与原图 100% 逐字节一致
    const imgStore = idb._databases.get('quizshell_db').stores.get('bank_images');
    const storedRec = imgStore.data.get(imgKey);
    assert.ok(storedRec && storedRec.bytes instanceof Uint8Array, '图片必须以二进制存入 bank_images');
    assert.deepStrictEqual(Array.from(storedRec.bytes), Array.from(origPngBytes), '原图二进制必须逐字节 100% 无损一致');

    // 模拟 DOM <img> 元素水合为 Blob URL
    const imgEl = ctx.makeEl();
    imgEl.tagName = 'IMG';
    imgEl.dataset.qzimg = imgKey;
    imgEl.src = ctx.ShellImageStore.PLACEHOLDER_GIF;
    const hydrated = await ctx.ShellImageStore.hydrateImg(imgEl);
    assert.strictEqual(hydrated, true);
    assert.ok(imgEl.src.startsWith('blob:quizshell-test/'), '水合后应替换为原生 Blob URL');
    const servedBlob = ctx._blobRegistry.get(imgEl.src);
    assert.deepStrictEqual(Array.from(servedBlob.bytes), Array.from(origPngBytes), 'Blob 输出字节必须与原图分毫不差');

    // 删库后 bank_images 与 Blob URL 必须一并彻底清除
    await ctx.ShellImporter.deleteBank(imported.id);
    assert.strictEqual(imgStore.data.size, 0, '删除题库后必须同步清理 bank_images');
    assert.ok(ctx._revokedUrls.includes(imgEl.src), '删除题库后必须回收已创建的 Blob URL');
  });

  await t.test('2. 答题记录与英语生词本自动迁入 ShellUserStore 并清空 localStorage 占用', async () => {
    const idb = createMemoryIndexedDB();
    const ctx = createSandbox(idb, {
      'quiz_answers_v2_bk_m': JSON.stringify({ q1: { selected: 'A', answered: true, isCorrect: true, wrongCount: 0 } }),
      'quiz_user_vocab_bk_m': JSON.stringify([{ word: 'piston', meaning: '活塞' }, { word: 'valve', meaning: '阀门（旧）' }])
    });
    loadScripts(ctx, ['bank_cleaner.js', 'shell_importer.js']);

    // 预置 IDB 已有较新词条验证不丢失新数据
    await ctx.ShellUserStore.set('vocab:bk_m', [{ word: 'valve', meaning: '阀门（IDB新版）' }]);
    await ctx.ShellUserStore.flush();
    await ctx.ShellUserStore.preloadAll();

    const ans = ctx.ShellUserStore.getSync('answers:bk_m', {});
    assert.strictEqual(ans.q1.selected, 'A', '答题记录必须无损迁入 IDB');
    const vocab = ctx.ShellUserStore.getSync('vocab:bk_m', []);
    assert.strictEqual(vocab.length, 2, '生词必须去重合并');
    assert.strictEqual(vocab.find(v => v.word === 'valve').meaning, '阀门（IDB新版）', 'IDB 中已有的词条优先保留');
    assert.strictEqual(vocab.find(v => v.word === 'piston').meaning, '活塞', 'localStorage 独有词条必须合并入库');

    assert.strictEqual(ctx.localStorage.getItem('quiz_answers_v2_bk_m'), null, '迁移后应删除 quiz_answers_v2_*');
    assert.strictEqual(ctx.localStorage.getItem('quiz_user_vocab_bk_m'), null, '迁移后应删除 quiz_user_vocab_*');
  });

  await t.test('3. 备份智能融合（Smart Merge）全维度幂等合并且不丢任一设备进度', async () => {
    const idb = createMemoryIndexedDB();
    const ctx = createSandbox(idb);
    loadScripts(ctx, ['bank_cleaner.js', 'shell_importer.js']);

    const bank = {
      id: 'bk_merge', name: '辅机综合库', shortName: '辅机', isEnglish: true,
      chapters: [{ id: 'c1', title: '第一章' }],
      questions: [
        { id: 'q1', chapterId: 'c1', type: 'single', question: 'Q1', options: ['A.1', 'B.2'], answer: 'A' },
        { id: 'q2', chapterId: 'c1', type: 'single', question: 'Q2', options: ['A.1', 'B.2'], answer: 'B' },
        { id: 'q3', chapterId: 'c1', type: 'single', question: 'Q3', options: ['A.1', 'B.2'], answer: 'A' },
        { id: 'q4', chapterId: 'c1', type: 'single', question: 'Q4', options: ['A.1', 'B.2'], answer: 'B' }
      ]
    };
    await ctx.ShellImporter.importBankDirect(bank);
    await ctx.ShellUserStore.preloadAll();
    ctx.QUESTION_BANKS = [bank];

    loadScripts(ctx, ['app.js']);
    const app = vm.runInContext('new QuizApp()', ctx);
    ctx.app = app;

    // 设备 A 本地数据
    app.userAnswersMap['bk_merge'] = {
      q1: { selected: 'A', answered: true, isCorrect: true, wrongCount: 0, updatedAt: 1000 },
      q2: { selected: 'A', answered: true, isCorrect: false, wrongCount: 1, updatedAt: 1000 }
    };
    app.wrongCountsMap['bk_merge'] = { q2: 1 };
    app.userCausesMap['bk_merge'] = { q2: 'concept' };
    app.userFavoritesMap['bk_merge'] = { q2: true };
    app.userNotesMap['bk_merge'] = { q1: { text: '手机笔记', updatedAt: 1000 } };
    app.userPlaylistsMap['bk_merge'] = [{ id: 'pl_a', name: '重点题单', createdAt: 1000, questionIds: ['q1'] }];
    app.userVocabList = [{ word: 'valve', meaning: '阀', mastered: false, addTime: 1000, reviewCount: 1, tags: ['管系'], stars: 1, srs: { due: 0, interval: 1, ease: 2.5, reps: 1, lapses: 0, lastReview: 1000 } }];
    app.dailyStatsMap = { '2026-11-24': { a: 10, c: 8 } };

    // 设备 B（平板）发来的备份载荷
    const tabletPayload = {
      version: 1,
      dailyStats: { '2026-11-24': { a: 15, c: 12 }, '2026-11-23': { a: 6, c: 6 } },
      vocabByBank: {
        'bk_merge': [
          { word: 'valve', meaning: '阀门', mastered: true, addTime: 900, reviewCount: 2, tags: ['高频'], stars: 2, srs: { due: 0, interval: 3, ease: 2.5, reps: 2, lapses: 0, lastReview: 2000 } },
          { word: 'piston', meaning: '活塞', mastered: false, addTime: 1500, reviewCount: 0, tags: ['机械'] }
        ]
      },
      banks: {
        'bk_merge': {
          name: '辅机综合库',
          answers: {
            q3: { selected: 'B', answered: true, isCorrect: false, wrongCount: 2, updatedAt: 2000, confidence: 'fuzzy', confidenceTime: 2000 }
          },
          favorites: { q3: true },
          wrongCounts: { q3: 2 },
          confidence: { q3: 'fuzzy' },
          notes: { q1: { text: '平板补充笔记', updatedAt: 2000 } },
          playlists: [{ id: 'pl_b', name: '重点题单', createdAt: 2000, questionIds: ['q3'] }],
          inks: { q4: { v: 1, updatedAt: 2000, strokes: [{ t: 'pen', c: '#e5484d', w: 3, p: [0.1, 0.2, 0.8, 0.9] }] } },
          examHistory: [{ t: 2000, score: 88, total: 100 }]
        }
      }
    };

    const mergeRes = app.applyBackupPayload(tabletPayload, { mode: 'merge' });
    await ctx.ShellUserStore.flush();
    assert.strictEqual(mergeRes.mode, 'merge');

    // 验证全维度无损融合
    const ans = app.userAnswersMap['bk_merge'];
    assert.strictEqual(ans.q1.isCorrect, true, '手机端 q1 必须保留');
    assert.strictEqual(ans.q2.isCorrect, false, '手机端 q2 必须保留');
    assert.strictEqual(ans.q3.isCorrect, false, '平板端 q3 必须合入');
    assert.strictEqual(app.wrongCountsMap['bk_merge'].q2, 1);
    assert.strictEqual(app.wrongCountsMap['bk_merge'].q3, 2);
    assert.strictEqual(app.userFavoritesMap['bk_merge'].q2, true);
    assert.strictEqual(app.userFavoritesMap['bk_merge'].q3, true);
    assert.strictEqual(app.userConfidenceMap, undefined, '历史自评字段忽略，其他融合维度保留');

    const q1Note = app.userNotesMap['bk_merge'].q1.text;
    assert.ok(q1Note.includes('平板补充笔记') && q1Note.includes('手机笔记'), '两端不同的长笔记必须融合保留，一字不丢');

    const pl = app.userPlaylistsMap['bk_merge'].find(p => p.name === '重点题单');
    assert.deepStrictEqual(pl.questionIds.sort(), ['q1', 'q3'], '同名自选题单必须自动去重合并');

    assert.strictEqual(app.userVocabList.length, 2, '生词本应包含合并后的 2 个词');
    const valve = app.userVocabList.find(v => v.word === 'valve');
    assert.deepStrictEqual(valve.tags.sort(), ['管系', '高频'], '生词标签应取并集');
    assert.strictEqual(valve.stars, 2);

    const inkMap = ctx.ShellUserStore.getSync('ink:bk_merge', {});
    assert.strictEqual(Object.keys(inkMap).length, 0, '历史笔迹字段不再写入 IDB');

    // 幂等性验证：重复 merge 一次同一包，刷题统计与笔记不得翻倍
    app.applyBackupPayload(tabletPayload, { mode: 'merge' });
    assert.deepStrictEqual(
      JSON.parse(JSON.stringify(app.dailyStatsMap['2026-11-24'])),
      { a: 15, c: 12 },
      '每日打卡统计融合必须幂等，不虚增刷题量'
    );
    assert.strictEqual(app.userNotesMap['bk_merge'].q1.text, q1Note, '重复融合同一份笔记不得重复拼接');
  });

  await t.test('4. 真实启动 Python _LanSyncManager 验证局域网/热点双向交换与 4 位配对码鉴权', async () => {
    const pyScript = `
import json, sys, types
sys.path.insert(0, ${JSON.stringify(ROOT)})
# 测试仅验证 _LanSyncManager，无窗口时提供轻量 stub 避免加载完整 GUI 依赖波动
if 'webview' not in sys.modules:
    sys.modules['webview'] = types.SimpleNamespace()
import desktop_app
info = desktop_app._LAN_SYNC_MGR.start(json.dumps({"app": "尘的题库", "banks": {"b1": {"name": "主机库", "answers": {"q1": {"answered": True, "isCorrect": True}}}}}))
print(json.dumps(info), flush=True)
import time
for _ in range(100):
    polled = desktop_app._LAN_SYNC_MGR.poll()
    if polled:
        print("POLLED:" + polled, flush=True)
        break
    time.sleep(0.05)
desktop_app._LAN_SYNC_MGR.stop()
`;
    const child = spawn('python', ['-u', '-c', pyScript], {
      cwd: ROOT, env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    });
    let stdout = '';
    let stderr = '';
    child.stderr.on('data', d => { stderr += d.toString(); });

    const info = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error('Python sync server start timeout: ' + stderr)); }, 6000);
      child.stdout.on('data', chunk => {
        stdout += chunk.toString();
        const lines = stdout.split(/\r?\n/);
        for (const ln of lines) {
          if (ln.startsWith('{') && ln.includes('"pin"')) {
            clearTimeout(timer);
            resolve(JSON.parse(ln));
            return;
          }
        }
      });
    });

    try {
      assert.strictEqual(info.ok, true);
      assert.match(info.pin, /^\d{4}$/);
      const base = `http://127.0.0.1:${info.port}`;

      // 1) ping 探测
      const pingResp = await fetch(`${base}/quizshell-sync/ping`);
      assert.strictEqual(pingResp.status, 200);
      const pingJson = await pingResp.json();
      assert.strictEqual(pingJson.app, 'QuizShellSync');

      // 2) 错误配对码必须拦截 403
      const badResp = await fetch(`${base}/quizshell-sync/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Quiz-Pin': '0000' === info.pin ? '9999' : '0000' },
        body: '{}'
      });
      assert.strictEqual(badResp.status, 403);

      // 3) 正确配对码双向交换
      const clientBody = JSON.stringify({ app: '尘的题库', banks: { b1: { name: '连接方库', answers: { q2: { answered: true, isCorrect: false } } } } });
      const okResp = await fetch(`${base}/quizshell-sync/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Quiz-Pin': info.pin },
        body: clientBody
      });
      assert.strictEqual(okResp.status, 200);
      const serverBody = await okResp.json();
      assert.strictEqual(serverBody.banks.b1.name, '主机库');

      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Wait polled output timeout')), 3000);
        const check = () => {
          if (stdout.includes('POLLED:')) { clearTimeout(timer); resolve(); return; }
          setTimeout(check, 50);
        };
        child.stdout.on('data', d => { stdout += d.toString(); });
        check();
      });
      assert.ok(stdout.includes('连接方库'), '主机 poll() 必须精确取回连接方推送的备份');
    } finally {
      try { child.kill(); } catch (_) {}
    }
  });

  await t.test('5. 题库勘误微补丁 applyBankPatch 秒级热修验证', async () => {
    const idb = createMemoryIndexedDB();
    const ctx = createSandbox(idb);
    loadScripts(ctx, ['bank_cleaner.js', 'shell_importer.js']);

    const bank = {
      id: 'bk_patch', name: '电气精华库', shortName: '电气',
      chapters: [{ id: 'ch1', title: '第一章' }],
      questions: [
        { id: 'q1', chapterId: 'ch1', type: 'single', question: '旧题干错误', options: ['A.1', 'B.2'], answer: 'A', analysis: '旧解析' },
        { id: 'q2', chapterId: 'ch1', type: 'single', question: 'Q2正常', options: ['A.1', 'B.2'], answer: 'B', analysis: '保留解析' }
      ]
    };
    await ctx.ShellImporter.importBankDirect(bank);
    ctx.QUESTION_BANKS = [bank];
    loadScripts(ctx, ['app.js']);
    const app = vm.runInContext('new QuizApp()', ctx);
    ctx.ShellImporter.initUI(app);

    const res = await ctx.ShellImporter.applyBankPatch({
      bankId: 'bk_patch',
      patchVersion: '20261124-p1',
      questions: [
        { id: 'q1', question: '勘误后正确题干', answer: 'B', analysis: '勘误后最新解析' },
        { id: 'q3', type: 'judge', question: '新增真题判断', answer: '正确' }
      ]
    });

    assert.strictEqual(res.updated, 1);
    assert.strictEqual(res.added, 1);
    assert.strictEqual(res.patchVersion, '20261124-p1');

    const reloaded = await ctx.ShellImporter.loadBankById('bk_patch');
    assert.strictEqual(reloaded.questions.length, 3);
    assert.ok(reloaded.questions[0].question.includes('勘误后正确题干'));
    assert.strictEqual(reloaded.questions[0].answer, 'B');
    assert.strictEqual(reloaded.questions[1].analysis, '保留解析', '未修改题目必须原封不动');
    assert.strictEqual(reloaded.questions[2].type, 'judge');
    assert.strictEqual(reloaded.patchVersion, '20261124-p1');
  });
});
