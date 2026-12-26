'use strict';
/**
 * 2026-12-16 全栈 P0 + P1 Bug 筛查修复专项回归测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
/** 读取同一主题的全部源码分片（如 src/app/50_*.js），按合包顺序拼接。 */
const readShards = (dir, prefix) => fs.readdirSync(path.join(ROOT, dir))
  .filter((f) => f.startsWith(prefix)).sort()
  .map((f) => read(dir + '/' + f)).join('\n');

test('P0-1: AIDiagnosis.saveClusterNotesToQuestions 写入标准 {text, updatedAt} 对象并保留原笔记与冲突解决戳', () => {
  const win = {
    location: { protocol: 'https:', hostname: 'quiz.example.com', search: '', hash: '' },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    addEventListener: () => {}
  };
  const ctx = vm.createContext({
    window: win,
    document: { getElementById: () => null, querySelectorAll: () => [] },
    console,
    Date,
    Math,
    JSON,
    Array,
    Object,
    Set,
    Map
  });
  vm.runInContext(read('ai/ai_diagnosis.js'), ctx);

  let flushed = 0;
  let syncCalls = 0;
  const bankNotes = {
    q1: { text: '原有笔记', updatedAt: 1000, versions: [{ text: '旧版本', updatedAt: 900 }] }
  };
  const mockApp = {
    currentBankId: 'b1',
    userNotesMap: { b1: bankNotes },
    getCurrentBank: () => ({ id: 'b1', name: '测试库', questions: [{ id: 'q1' }, { id: 'q2' }] }),
    getCurrentBankNotes: (bid) => mockApp.userNotesMap[bid],
    recordSyncMutation: () => { syncCalls++; return 5555; },
    flushSaveBankNotes: () => { flushed++; },
    renderCurrentQuestion: () => {},
    showToast: () => {}
  };

  const cluster = {
    name: '汽蚀概念混淆',
    rootCause: '未区分气缚与汽蚀',
    commonTrap: '看到气泡就选气缚',
    fixStrategy: '先判启动前还是运行中',
    questionIds: ['q1', 'q2']
  };

  const r1 = win.AIDiagnosis.saveClusterNotesToQuestions(cluster, mockApp);
  assert.equal(r1.ok, true);
  assert.equal(r1.updatedCount, 2);
  assert.equal(flushed, 1);
  assert.equal(syncCalls, 2);

  assert.equal(typeof bankNotes.q1, 'object');
  assert.ok(bankNotes.q1.text.includes('原有笔记'));
  assert.ok(bankNotes.q1.text.includes('【AI 诊脉·汽蚀概念混淆】'));
  assert.equal(bankNotes.q1.updatedAt, 5555);
  assert.equal(bankNotes.q1.resolvedAt, 5555, '含 versions 冲突记录追加诊脉笔记后必须设置 resolvedAt');

  assert.equal(typeof bankNotes.q2, 'object');
  assert.ok(bankNotes.q2.text.includes('【AI 诊脉·汽蚀概念混淆】'));
  assert.equal(bankNotes.q2.updatedAt, 5555);

  const r2 = win.AIDiagnosis.saveClusterNotesToQuestions(cluster, mockApp);
  assert.equal(r2.updatedCount, 0, '重复写入同标签必须幂等跳过');
});

test('P1-1 & P1-2: Sonner Toast 样式不覆写堆叠/退场且叠加软键盘避让，拖拽具备 Pointer Capture', () => {
  const css = read('style.css');
  assert.match(css, /\.app-toast\s*\{[\s\S]*?--keyboard-inset-bottom/);
  assert.match(css, /\.app-toast-item\s*\{[\s\S]*?animation:\s*toastEnter[^;]*backwards/);
  assert.match(css, /\.app-toast-item\[data-stack="1"\]\s*\{[\s\S]*?animation:\s*none;/);
  assert.match(css, /\.app-toast-item\.is-leaving\s*\{[\s\S]*?position:\s*absolute;[\s\S]*?animation:\s*none;/);

  const quizJs = readShards('src/app', '30_');
  assert.ok(quizJs.includes('setPointerCapture'), 'Toast 拖拽必须使用 setPointerCapture 防拖出卡屏');
  assert.ok(quizJs.includes('item.cleanupDrag'), 'Toast 移除时必须清理 window 级指针兜底监听');
});

test('P1-3: OverlayStack.handleBack 正常归还焦点、嵌套关闭聚焦下层弹窗且过滤禁用/inert 元素', () => {
  let activeEl = null;
  const makeEl = (id, opts = {}) => ({
    id,
    hidden: false,
    style: {},
    isConnected: true,
    _disabled: Boolean(opts.disabled),
    _inert: Boolean(opts.inert),
    _visibility: opts.visibility || 'visible',
    matches(sel) { return sel === ':disabled' ? this._disabled : false; },
    closest(sel) { return sel === '[inert]' && this._inert ? this : null; },
    getClientRects() { return [{ width: 40, height: 24 }]; },
    focus() { activeEl = this; },
    contains(node) { return node === this || (Array.isArray(this._children) && this._children.includes(node)); },
    querySelectorAll() { return this._children || []; }
  });

  const triggerBtn = makeEl('trigger-btn');
  const m1Btn = makeEl('m1-btn');
  const m1Disabled = makeEl('m1-disabled', { disabled: true });
  const m1Inert = makeEl('m1-inert', { inert: true });
  const m1Hidden = makeEl('m1-hidden', { visibility: 'hidden' });
  const modal1 = makeEl('modal-1');
  modal1._children = [m1Disabled, m1Inert, m1Hidden, m1Btn];

  const m2Btn = makeEl('m2-btn');
  const modal2 = makeEl('modal-2');
  modal2._children = [m2Btn];

  const map = new Map([
    ['trigger-btn', triggerBtn],
    ['modal-1', modal1],
    ['modal-2', modal2]
  ]);
  const keyListeners = [];
  const doc = {
    body: { id: 'body' },
    documentElement: { clientWidth: 390, clientHeight: 844 },
    get activeElement() { return activeEl; },
    getElementById: (id) => map.get(id) || null,
    addEventListener: (ev, fn) => { if (ev === 'keydown') keyListeners.push(fn); }
  };
  const win = {
    innerWidth: 390,
    innerHeight: 844,
    document: doc,
    addEventListener: () => {},
    getComputedStyle: (el) => ({ visibility: el._visibility || 'visible', display: 'block', getPropertyValue: () => '0px' })
  };
  const ctx = vm.createContext({ window: win, document: doc, getComputedStyle: win.getComputedStyle, console });
  vm.runInContext(read('src/app/00_prelude_eventbus.js'), ctx);

  let open1 = false;
  let open2 = false;
  win.OverlayStack.register({ id: 'm1', domId: 'modal-1', z: 200, isOpen: () => open1, close: () => { open1 = false; return true; } });
  win.OverlayStack.register({ id: 'm2', domId: 'modal-2', z: 300, isOpen: () => open2, close: () => { open2 = false; return true; } });
  win.OverlayStack.installAutoObserver();

  // 打开 modal-1，验证 Focus Trap 跳过 disabled/inert/visibility:hidden
  triggerBtn.focus();
  open1 = true;
  win.OverlayStack.markOpen('m1');
  activeEl = doc.body;
  keyListeners.forEach(fn => fn({ key: 'Tab', shiftKey: false, preventDefault() {} }));
  assert.equal(activeEl, m1Btn, 'Focus Trap 应跳过 disabled/inert/hidden 并聚焦真实可用按钮');

  // 嵌套打开 modal-2 后按 Esc（handleBack）关闭 modal-2，焦点应回到 modal-1 的 m1Btn
  open2 = true;
  win.OverlayStack.markOpen('m2');
  m2Btn.focus();
  assert.equal(win.OverlayStack.handleBack({}), 'handled');
  assert.equal(activeEl, m1Btn, '关闭嵌套顶层弹窗后应将焦点归还给下层弹窗按钮');

  // 再按 Esc（handleBack）关闭 modal-1，焦点应回到最初的 triggerBtn
  assert.equal(win.OverlayStack.handleBack({}), 'handled');
  assert.equal(activeEl, triggerBtn, '通过 handleBack/Esc 关闭最后一个弹窗必须归还焦点至触发元素');
});

test('P1-4: Sherpa 离线音色列表严禁嵌套 <button>', () => {
  const speechJs = read('src/app/44_speech.js');
  assert.match(speechJs, /<div class="sherpa-voice-item/);
  assert.match(speechJs, /<button class="sherpa-voice-select-btn" type="button">/);
  assert.doesNotMatch(speechJs, /<button class="sherpa-voice-item/);
});

test('P1-5: FloatingAnchor 在 env() 字面量下走探针测量并尊重 visualViewport 软键盘收缩', () => {
  let probeEl = null;
  const doc = {
    body: {
      appendChild(el) { probeEl = el; el.isConnected = true; }
    },
    documentElement: { clientWidth: 390, clientHeight: 844 },
    createElement() { return { style: {}, setAttribute() {}, isConnected: false }; },
    addEventListener: () => {}
  };
  const win = {
    innerWidth: 390,
    innerHeight: 844,
    visualViewport: { width: 390, height: 540, offsetLeft: 0, offsetTop: 0 },
    document: doc,
    addEventListener: () => {},
    getComputedStyle(el) {
      if (el === probeEl) return { paddingTop: '47px', paddingBottom: '34px' };
      return {
        getPropertyValue(name) {
          if (name === '--safe-top') return 'env(safe-area-inset-top, 0px)';
          if (name === '--safe-bottom') return 'env(safe-area-inset-bottom, 0px)';
          return '0px';
        }
      };
    }
  };
  const ctx = vm.createContext({ window: win, document: doc, getComputedStyle: win.getComputedStyle, console });
  vm.runInContext(read('src/app/00_prelude_eventbus.js'), ctx);

  assert.equal(win.FloatingAnchor.readCssPx('--safe-top'), 47);
  assert.equal(win.FloatingAnchor.readCssPx('--safe-bottom'), 34);
  const floatEl = { offsetWidth: 260, offsetHeight: 140, style: {} };
  const pos = win.FloatingAnchor.positionRect({ left: 80, right: 200, top: 380, bottom: 405, width: 120, height: 25 }, floatEl);
  assert.equal(pos.placement, 'top', 'visualViewport 被软键盘压缩至 540px 时浮层应翻转至选区上方');
  assert.ok(pos.top >= 55, 'top 必须避开实测 47px 刘海安全区');
});

test('P1-6 & P1-9: deriveBankKeyV4 兼容异步 Windows 桥且 ensureStableDeviceId 并发调用返回同一 UUID', async () => {
  const lsMap = new Map();
  const win = {
    location: { protocol: 'https:', hostname: 'app.quizshell.local', search: '', hash: '' },
    localStorage: {
      getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
      setItem: (k, v) => lsMap.set(k, String(v)),
      removeItem: (k) => lsMap.delete(k)
    },
    __SecurityEngine: {
      deriveBankKeyV4: (tid) => Promise.resolve(tid === 'tenant_a' ? '0123456789abcdef0123456789abcdef' : 'DENIED')
    },
    crypto: require('node:crypto').webcrypto
  };
  const ctx = vm.createContext({
    window: win,
    document: { getElementById: () => null, createElement: () => ({ style: {}, classList: { add() {}, remove() {} } }) },
    localStorage: win.localStorage,
    location: win.location,
    navigator: { userAgent: 'Test', hardwareConcurrency: 4 },
    crypto: win.crypto,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Uint8Array
  });
  vm.runInContext(read('activation.js'), ctx);

  // P1-6: 异步桥接派生 16 字节密钥
  const keyOk = await win.ShellActivation.deriveBankKeyV4('tenant_a');
  assert.ok(keyOk instanceof Uint8Array && keyOk.length === 16, '应正确 await Windows 异步桥返回 16 字节 Uint8Array');
  const keyDenied = await win.ShellActivation.deriveBankKeyV4('tenant_other');
  assert.equal(keyDenied, null);

  // P1-9: 并发调用 ensureStableDeviceId 必须返回同一 UUID
  const [u1, u2, u3] = await Promise.all([
    win.ShellActivation.ensureStableDeviceId(),
    win.ShellActivation.ensureStableDeviceId(),
    win.ShellActivation.ensureStableDeviceId()
  ]);
  assert.equal(u1, u2);
  assert.equal(u2, u3);
  assert.ok(u1.startsWith('DEV:'));
});

test('P1-7, P1-8, P1-10, P1-12, P1-14: 源码关键安全与兼容契约回归锁定', () => {
  // P1-7: vocabByBank 必须在 if (metaObj.bankRefs) 之前赋值
  const webdavSrc = readShards('src/app', '55_');
  const assignIdx = webdavSrc.indexOf('pullPayload.vocabByBank = metaObj.vocabByBank');
  const branchIdx = webdavSrc.indexOf('else if (pullPayload.vocabByBank)');
  assert.ok(assignIdx > 0 && branchIdx > assignIdx, 'pullPayload.vocabByBank 赋值必须位于兼容分支判断之前');

  // P1-8: 54_offline.js 不可裸用 AbortSignal.timeout，且具备 QuizCrypto.sha256Raw 降级
  const offlineSrc = read('src/app/54_offline.js');
  assert.ok(!offlineSrc.includes('AbortSignal.timeout('), '54_offline.js 不得直接依赖无兼容的 AbortSignal.timeout');
  assert.ok(offlineSrc.includes('QuizCrypto.sha256Raw'), '54_offline.js 必须在非安全上下文回退至 QuizCrypto.sha256Raw');

  // P1-10: ai_diagnosis.js 切章节与关闭必须递增 _uiSeq 并取消旧请求
  const diagSrc = read('ai/ai_diagnosis.js');
  assert.ok(diagSrc.includes('const mySeq = ++_uiSeq;'), 'triggerAiDiagnosis 必须具备 _uiSeq 请求序号守卫');

  // P1-12: shell_bootstrap.js 激活门禁异常不得 Fail-Open 放行
  const bootSrc = read('shell_bootstrap.js');
  assert.ok(!bootSrc.includes('激活门禁异常，放行'), 'shell_bootstrap.js 严禁在激活门禁异常时 Fail-Open 放行');
  assert.ok(bootSrc.includes('shell-activation-error-lock'), 'shell_bootstrap.js 门禁异常必须展示锁定重试屏');

  // P1-14: WebDavHttpClient.java WebDAV HTTPS 必须开启主机名校验、SNI 与全量 DNS 校验
  const javaSrc = read('android/app/src/main/java/com/quizshell/app/WebDavHttpClient.java');
  assert.ok(javaSrc.includes('setEndpointIdentificationAlgorithm("HTTPS")'));
  assert.ok(javaSrc.includes('new javax.net.ssl.SNIHostName(host)'));
  assert.ok(javaSrc.includes('getDefaultHostnameVerifier().verify(host, ssl.getSession())'));
  assert.ok(javaSrc.includes('InetAddress.getAllByName(hostLower)'));
});
