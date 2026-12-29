'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function extractTransitionSource() {
  const src = read('src/ui_refine/50_settings_and_boot.js');
  const start = src.indexOf('var abyssThemeTransition = null;');
  const end = src.indexOf('function bindSettingsNavigation()');
  assert.ok(start !== -1 && end > start, '应能从 50_settings_and_boot.js 提取 transitionAbyssTheme');
  return src.slice(start, end) + '\n;transitionAbyssTheme;';
}

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...names) => names.forEach(n => set.add(n)),
    remove: (...names) => names.forEach(n => set.delete(n)),
    contains: name => set.has(name),
    toggle: (name, force) => {
      const next = force === undefined ? !set.has(name) : Boolean(force);
      if (next) set.add(name);
      else set.delete(name);
      return next;
    }
  };
}

function makeAttrs() {
  const map = new Map();
  return {
    setAttribute: (k, v) => map.set(k, String(v)),
    getAttribute: k => (map.has(k) ? map.get(k) : null),
    removeAttribute: k => map.delete(k)
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

function createThemeHarness({ mobile = false, startViewTransition = null } = {}) {
  const storage = new Map();
  const rootAttrs = makeAttrs();
  const bodyAttrs = makeAttrs();
  const rootClasses = makeClassList();
  const bodyClasses = makeClassList();
  const root = {
    ...rootAttrs,
    classList: rootClasses,
    dataset: mobile ? { perfTier: 'mobile' } : {},
    animate: () => ({ finished: Promise.resolve() })
  };
  const body = {
    ...bodyAttrs,
    classList: bodyClasses,
    dataset: {}
  };
  const meta = { ...makeAttrs() };
  const doc = {
    hidden: false,
    documentElement: root,
    body,
    startViewTransition,
    querySelector: sel => (sel === 'meta[name="theme-color"]' ? meta : null),
    querySelectorAll: () => [],
    getElementById: () => null
  };

  let nextTimerId = 1;
  const timers = new Map();
  const windowObj = {
    AbyssUI: {},
    innerWidth: 1280,
    innerHeight: 800
  };
  const safeStorage = {
    get: k => (storage.has(k) ? storage.get(k) : null),
    set: (k, v) => storage.set(k, String(v))
  };

  const sandbox = {
    console,
    Math,
    Promise,
    Set,
    Map,
    WeakMap,
    Object,
    Array,
    String,
    Boolean,
    Number,
    Error,
    innerWidth: 1280,
    innerHeight: 800,
    window: windowObj,
    document: doc,
    safeStorage,
    Diag: { push() {} },
    OverlayStack: { hasOpen: () => false, handleBack: () => false },
    isMobilePerfTier: () => mobile || root.dataset.perfTier === 'mobile',
    isMicroMotionReduced: () => false,
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: id => timers.delete(id)
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(read('src/app/06_30_state_store.js'), ctx);
  vm.runInContext(read('src/app/07_10_features.js'), ctx);
  vm.runInContext(read('src/app/10_10_state_core_init.js'), ctx);
  const { QuizStateStore, QuizFeatures } = vm.runInContext('({ QuizStateStore, QuizFeatures })', ctx);
  const transitionAbyssTheme = vm.runInContext(extractTransitionSource(), ctx);
  windowObj.AbyssUI.transitionTheme = transitionAbyssTheme;

  class QuizAppHost {
    constructor() {
      QuizStateStore.attach(this);
      QuizFeatures.mount(this);
      this.dom = {};
      this.initTheme();
    }
  }
  QuizFeatures.install(QuizAppHost);

  const app = new QuizAppHost();
  return { app, doc, root, body, storage, timers, transitionAbyssTheme };
}

function assertAccessorPreserved(app) {
  const desc = Object.getOwnPropertyDescriptor(app, '_uiRequestedTheme');
  assert.equal(typeof desc?.get, 'function', '_uiRequestedTheme 访问器 getter 不应被删除');
  assert.equal(typeof desc?.set, 'function', '_uiRequestedTheme 访问器 setter 不应被删除');
  assert.ok(!app._uiRequestedTheme, '过渡收尾后 _uiRequestedTheme 应为假值');
}

function createFakeOrigin() {
  return {
    getBoundingClientRect: () => ({ left: 100, top: 40, width: 32, height: 32 })
  };
}

test('手机端降级路径连续 toggleTheme 6 次应严格交替且保留访问器', () => {
  const { app, root, body, storage } = createThemeHarness({ mobile: true });
  assert.equal(app.currentTheme, 'light');

  const expected = ['dark', 'light', 'dark', 'light', 'dark', 'light'];
  for (const theme of expected) {
    app.toggleTheme(createFakeOrigin());
    assert.equal(app.currentTheme, theme);
    assert.equal(body.getAttribute('data-theme'), theme);
    assert.equal(root.getAttribute('data-theme'), theme);
    assert.equal(storage.get('quiz_theme_mode'), theme);
    assertAccessorPreserved(app);
  }
});

test('桌面端 startViewTransition 路径连续切换 6 次不卡住且无残留 class', async () => {
  const transitions = [];
  const { app, root, body, timers } = createThemeHarness({
    mobile: false,
    startViewTransition(update) {
      const ready = createDeferred();
      const finished = createDeferred();
      const t = {
        ready: ready.promise,
        finished: finished.promise,
        skipTransition() {
          ready.reject(new Error('skipped'));
          finished.resolve();
        },
        _ready: ready,
        _finished: finished
      };
      transitions.push(t);
      update();
      return t;
    }
  });

  const expected = ['dark', 'light', 'dark', 'light', 'dark', 'light'];
  for (let i = 0; i < expected.length; i++) {
    app.toggleTheme(createFakeOrigin());
    assert.equal(app.currentTheme, expected[i]);
    assert.equal(body.getAttribute('data-theme'), expected[i]);
    assert.ok(root.classList.contains('v2-theme-transition'));
    const t = transitions[i];
    t._ready.resolve();
    await flushMicrotasks();
    t._finished.resolve();
    await flushMicrotasks();
    assert.equal(root.classList.contains('v2-theme-transition'), false);
    assertAccessorPreserved(app);
  }
  assert.equal(transitions.length, 6);
  assert.equal(timers.size, 0, '每次收尾后兜底定时器应已清理');
});

test('桌面端过渡期间快速连点 2 次与 3 次都能收敛且后续点击正常', async () => {
  const transitions = [];
  const { app, root } = createThemeHarness({
    mobile: false,
    startViewTransition(update) {
      const ready = createDeferred();
      const finished = createDeferred();
      const t = {
        ready: ready.promise,
        finished: finished.promise,
        skipTransition() {
          finished.resolve();
        },
        _ready: ready,
        _finished: finished
      };
      transitions.push(t);
      update();
      return t;
    }
  });

  // 从 light 连点 2 次：dark -> light
  app.toggleTheme(createFakeOrigin());
  app.toggleTheme(createFakeOrigin());
  assert.equal(transitions.length, 1);
  transitions[0]._ready.resolve();
  await flushMicrotasks();
  transitions[0]._finished.resolve();
  await flushMicrotasks();
  // 第 2 次 pending 回到 light，应继续触发一次过渡并最终落回 light
  assert.equal(transitions.length, 2);
  transitions[1]._ready.resolve();
  await flushMicrotasks();
  transitions[1]._finished.resolve();
  await flushMicrotasks();
  assert.equal(app.currentTheme, 'light');
  assert.equal(root.classList.contains('v2-theme-transition'), false);
  assertAccessorPreserved(app);

  // 从 light 连点 3 次：dark -> light -> dark（第 3 次覆盖 pending，仅再跑 1 次）
  app.toggleTheme(createFakeOrigin());
  app.toggleTheme(createFakeOrigin());
  app.toggleTheme(createFakeOrigin());
  assert.equal(transitions.length, 3);
  transitions[2]._ready.resolve();
  await flushMicrotasks();
  transitions[2]._finished.resolve();
  await flushMicrotasks();
  assert.equal(transitions.length, 3, 'pending 同主题应直接短路不再触发多余过渡');
  assert.equal(app.currentTheme, 'dark');
  assert.equal(root.classList.contains('v2-theme-transition'), false);
  assertAccessorPreserved(app);

  // 收敛后单点仍可切回 light
  app.toggleTheme(createFakeOrigin());
  assert.equal(app.currentTheme, 'light');
  transitions[3]._ready.resolve();
  await flushMicrotasks();
  transitions[3]._finished.resolve();
  await flushMicrotasks();
  assert.equal(app.currentTheme, 'light');
  assertAccessorPreserved(app);
});

test('ready 异常与兜底超时收尾后目标主题仍落盘且后续点击不会卡死', async () => {
  let mode = 'reject-ready';
  const transitions = [];
  const { app, root, timers } = createThemeHarness({
    mobile: false,
    startViewTransition(update) {
      const ready = createDeferred();
      const finished = createDeferred();
      const t = {
        ready: ready.promise,
        finished: finished.promise,
        skipped: false,
        skipTransition() {
          this.skipped = true;
          finished.resolve();
        },
        _ready: ready,
        _finished: finished
      };
      transitions.push(t);
      if (mode === 'normal') update();
      return t;
    }
  });

  // 场景 A：ready 拒绝且 update 尚未执行
  app.toggleTheme(createFakeOrigin());
  transitions[0]._ready.reject(new Error('abort'));
  await flushMicrotasks();
  assert.equal(transitions[0].skipped, true);
  assert.equal(app.currentTheme, 'dark');
  assert.equal(root.classList.contains('v2-theme-transition'), false);
  assertAccessorPreserved(app);

  // 场景 B：finished 永不 resolve，触发 1500ms 兜底定时器
  mode = 'hang';
  app.toggleTheme(createFakeOrigin());
  assert.equal(timers.size, 1);
  const [{ fn, ms }] = [...timers.values()];
  assert.equal(ms, 1500);
  fn();
  await flushMicrotasks();
  assert.equal(transitions[1].skipped, true);
  assert.equal(app.currentTheme, 'light');
  assert.equal(root.classList.contains('v2-theme-transition'), false);
  assertAccessorPreserved(app);

  // 恢复正常后仍能切换
  mode = 'normal';
  app.toggleTheme(createFakeOrigin());
  assert.equal(app.currentTheme, 'dark');
  transitions[2]._ready.resolve();
  await flushMicrotasks();
  transitions[2]._finished.resolve();
  await flushMicrotasks();
  assertAccessorPreserved(app);
});

test('连续切换后转入后台，超时过渡的迟到回调不能覆盖最后选择或重启动画', async () => {
  let lateUpdate;
  const ready = createDeferred();
  const finished = createDeferred();
  const { app, doc, root, storage, timers } = createThemeHarness({
    startViewTransition(update) {
      lateUpdate = update;
      return { ready: ready.promise, finished: finished.promise, skipTransition() {} };
    }
  });
  let animations = 0;
  root.animate = () => { animations++; };
  app.toggleTheme();
  app.toggleTheme();
  doc.hidden = true;
  [...timers.values()][0].fn();
  assert.equal(app.currentTheme, 'light');
  doc.hidden = false;
  lateUpdate();
  ready.resolve();
  finished.resolve();
  await flushMicrotasks();
  assert.equal(app.currentTheme, 'light');
  assert.equal(storage.get('quiz_theme_mode'), 'light');
  assert.equal(animations, 0);
  assert.equal(app._uiRequestedTheme, null);
  assert.equal(timers.size, 0);
  assert.equal(root.classList.contains('v2-theme-transition'), false);
});

test('设置面板直选后 toggleTheme 仍能立即切到相反主题', () => {
  const { app, transitionAbyssTheme } = createThemeHarness({ mobile: true });
  assert.equal(app.currentTheme, 'light');

  transitionAbyssTheme(app, 'dark', createFakeOrigin());
  assert.equal(app.currentTheme, 'dark');
  assertAccessorPreserved(app);

  transitionAbyssTheme(app, 'light', createFakeOrigin());
  assert.equal(app.currentTheme, 'light');
  assertAccessorPreserved(app);

  app.toggleTheme(createFakeOrigin());
  assert.equal(app.currentTheme, 'dark');
  assertAccessorPreserved(app);
});
