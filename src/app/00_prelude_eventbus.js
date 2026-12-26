// [分片→app.js] 全局工具函数、事件总线 on/emit、浮层栈 OverlayStack 与焦点锚点 FloatingAnchor；必须保持完整，测试会单独载入｜只改分片；改完 npm run build:app
// ==========================================================================
// 智能刷题练题程序核心引擎 - 极致流畅与沉浸式体验优化版
// ==========================================================================

// ================= 🩺 诊断环形缓冲（P0 安全网） =================
// 所有被吞掉的异常统一记录在这里（最近 200 条），诊断导出见 P0-7。
const Diag = {
  _buf: [],
  _max: 200,
  _seq: 0,
  push(context, err, extra) {
    try {
      const rec = {
        t: Date.now(),
        seq: ++this._seq,
        ctx: String(context || 'unknown'),
        msg: err && err.message ? String(err.message) : String(err || ''),
        stack: err && err.stack ? String(err.stack).split('\n').slice(0, 3).join(' | ') : null,
        extra: extra || null
      };
      this._buf.push(rec);
      if (this._buf.length > this._max) this._buf.shift();
      console.warn('[diag]', rec.ctx, rec.msg, extra || '');
    } catch (_) { /* 诊断器自身绝不抛错 */ }
  },
  all() { return this._buf.slice(); },
  count() { return this._buf.length; }
};
window.__Diag = Diag;

// 全局兜底：未捕获异常与未处理的 Promise 拒绝也进环形缓冲
window.addEventListener('error', e => {
  Diag.push('window.onerror', e.error || (e.message || 'unknown'), e.filename ? { src: e.filename, line: e.lineno } : null);
});
window.addEventListener('unhandledrejection', e => {
  Diag.push('promise.rejection', e.reason);
});

// 运行时版本号（与 version.json 对齐；发版时同步更新）
const APP_VERSION = '1.2.1';

// ================= 💾 safeStorage：localStorage 安全封装（P0 安全网） =================
// 配额满 / 存储被禁用等异常不再静默：记录诊断并提示用户导出备份。
const safeStorage = {
  _quotaWarned: false,
  _failCount: 0,
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      Diag.push('storage.get', e, { key });
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (e) {
      this._failCount = (this._failCount || 0) + 1;
      Diag.push('storage.set', e, { key, bytes: value ? String(value).length : 0 });
      if (!this._quotaWarned && (e && (e.name === 'QuotaExceededError' || /quota/i.test(String(e.message || ''))))) {
        this._quotaWarned = true;
        this._quotaNoticePending = true;
        this.notifyQuota();
      }
      return false;
    }
  },
  notifyQuota(app = window.app) {
    if (!this._quotaNoticePending || !app?.dom?.confirmModal || typeof app.showConfirm !== 'function') return;
    this._quotaNoticePending = false;
    try {
      app.showConfirm({
        title: '本地存储已满',
        message: '请立即在“设置 → 备份”中导出数据，否则新做题进度可能无法保存！',
        confirmText: '导出备份', confirmClass: '', icon: 'i-download',
        onConfirm: () => app.openBackupExport()
      });
    } catch (_) { this._quotaNoticePending = true; }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
      return true;
    } catch (e) {
      Diag.push('storage.remove', e, { key });
      return false;
    }
  },
  getJSON(key, fallback) {
    const raw = this.get(key);
    if (raw == null) return fallback;
    try {
      const obj = JSON.parse(raw);
      return (obj && typeof obj === 'object') ? obj : fallback;
    } catch (e) {
      Diag.push('storage.parse', e, { key });
      return fallback;
    }
  },
  setJSON(key, obj) {
    return this.set(key, JSON.stringify(obj));
  }
};
window.__safeStorage = safeStorage;

// ================= 📖 词典懒加载（P1-4）：dictionary.js 1.6MB 不再阻塞首屏 =================
// 首次划词/搜索时如未就绪会等待加载完成；正常情况下启动空闲即预热完毕
const MarineDictLoader = {
  _promise: null,
  ensure() {
    if (window.MARINE_DICT) return Promise.resolve(true);
    if (this._promise) return this._promise;
    this._promise = new Promise(resolve => {
      const s = document.createElement('script');
      s.src = 'dictionary.js';
      s.onload = () => {
        const ok = !!window.MARINE_DICT;
        if (!ok) {
          this._promise = null;
          try { s.remove(); } catch (_) {}
        }
        resolve(ok);
      };
      s.onerror = () => {
        this._promise = null;
        try { s.remove(); } catch (_) {}
        resolve(false);
      };
      document.head.appendChild(s);
    });
    return this._promise;
  }
};
window.__MarineDictLoader = MarineDictLoader;

// ================= 📚 生词本内容增强懒加载：vocab_enrich.js（例句/词根/图解） =================
const VocabEnrichLoader = {
  _promise: null,
  ensure() {
    if (window.VOCAB_ENRICH) return Promise.resolve(true);
    if (this._promise) return this._promise;
    this._promise = new Promise(resolve => {
      const s = document.createElement('script');
      s.src = 'vocab_enrich.js';
      s.onload = () => {
        const ok = !!window.VOCAB_ENRICH;
        if (!ok) {
          this._promise = null;
          try { s.remove(); } catch (_) {}
        }
        resolve(ok);
      };
      s.onerror = () => {
        this._promise = null;
        try { s.remove(); } catch (_) {}
        resolve(false);
      };
      document.head.appendChild(s);
    });
    return this._promise;
  }
};
window.__VocabEnrichLoader = VocabEnrichLoader;

// ================= 🔌 插件事件与生命周期钩子总线（T6 解耦底座） =================
const QuizEventBus = {
  _events: new Map(),
  _hooks: new Map(),
  /**
   * 订阅生命周期事件
   * @param {string} event 事件名
   * @param {Function} fn 回调函数
   * @returns {Function} 取消订阅函数
   */
  on(event, fn) {
    if (!event || typeof fn !== 'function') return () => {};
    if (!this._events.has(event)) this._events.set(event, []);
    const list = this._events.get(event);
    if (!list.includes(fn)) list.push(fn);
    return () => this.off(event, fn);
  },
  /**
   * 订阅一次性生命周期事件
   * @param {string} event 事件名
   * @param {Function} fn 回调函数
   * @returns {Function} 取消订阅函数
   */
  once(event, fn) {
    if (!event || typeof fn !== 'function') return () => {};
    const wrap = (payload, ctx) => {
      this.off(event, wrap);
      return fn(payload, ctx);
    };
    return this.on(event, wrap);
  },
  /**
   * 取消订阅事件
   * @param {string} event 事件名
   * @param {Function} fn 原回调函数
   */
  off(event, fn) {
    const list = this._events.get(event);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  },
  /**
   * 触发事件并隔离单监听器异常
   * @param {string} event 事件名
   * @param {*} payload 事件载荷
   * @param {*} [ctx] 上下文对象
   */
  emit(event, payload, ctx) {
    const list = this._events.get(event);
    if (!list || !list.length) return;
    list.slice().forEach(fn => {
      try {
        fn(payload, ctx);
      } catch (e) {
        Diag.push('plugin.event:' + event, e);
      }
    });
  },
  /**
   * 注册可修改数据流或接管流程的钩子
   * @param {string} hookName 钩子名
   * @param {Function} fn 处理函数 (value, ctx) => nextValue
   * @param {number} [priority=10] 优先级（越小越先执行）
   * @returns {Function} 取消注册函数
   */
  addHook(hookName, fn, priority = 10) {
    if (!hookName || typeof fn !== 'function') return () => {};
    if (!this._hooks.has(hookName)) this._hooks.set(hookName, []);
    const arr = this._hooks.get(hookName);
    arr.push({ fn, priority: Number(priority) || 10 });
    arr.sort((a, b) => a.priority - b.priority);
    return () => this.removeHook(hookName, fn);
  },
  /**
   * 移除钩子处理函数
   * @param {string} hookName 钩子名
   * @param {Function} fn 处理函数
   */
  removeHook(hookName, fn) {
    const arr = this._hooks.get(hookName);
    if (!arr) return;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i].fn === fn) arr.splice(i, 1);
    }
  },
  /**
   * 按优先级依次执行钩子管道
   * @param {string} hookName 钩子名
   * @param {*} value 初始值
   * @param {*} [ctx] 上下文
   * @returns {*} 最终值
   */
  runHook(hookName, value, ctx) {
    const arr = this._hooks.get(hookName);
    if (!arr || !arr.length) return value;
    let cur = value;
    for (let i = 0; i < arr.length; i++) {
      try {
        const res = arr[i].fn(cur, ctx);
        if (res !== undefined) cur = res;
      } catch (e) {
        Diag.push('plugin.hook:' + hookName, e);
      }
    }
    return cur;
  }
};
window.QuizEventBus = QuizEventBus;

// 富文本白名单消毒共享常量与轻量缓存（避免每题/每选项渲染重复创建 Set 与重复解析同内容）
const _RICH_ALLOWED_TAGS = new Set([
  'p', 'div', 'span', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins',
  'sub', 'sup', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr',
  'th', 'td', 'caption', 'img', 'a', 'code', 'pre', 'blockquote', 'hr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'mark', 'small', 'center', 'font',
  'wbr', 'col'
]);
const _RICH_DROP_WITH_CONTENT_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'applet', 'noscript',
  'svg', 'math', 'template', 'textarea', 'title', 'xmp',
  'form', 'input', 'button', 'select', 'option', 'link', 'meta', 'base'
]);
const _RICH_GLOBAL_ATTRS = new Set([
  'class', 'title', 'alt', 'width', 'height', 'align', 'valign',
  'colspan', 'rowspan', 'border', 'cellpadding', 'cellspacing',
  'dir', 'lang', 'start', 'type', 'color', 'size', 'face'
]);
const _RICH_VOID_TAGS = new Set(['br', 'hr', 'img', 'wbr', 'col']);
const _RICH_TEXT_CACHE = new Map();
const _RICH_TEXT_CACHE_MAX = 256;

// 孪生易混题共享反义对偶词表（避免每次对比重复创建数组）
const _TWIN_OPPOSITES = [
  // 动力/轮机/机械/电工高频
  ['进气', '排气'], ['进气阀', '排气阀'], ['进油', '回油'], ['进', '出'],
  ['上止点', '下止点'], ['提前', '滞后'], ['开启', '关闭'], ['开', '关'],
  ['左旋', '右旋'], ['顺时针', '逆时针'], ['正转', '反转'], ['正', '负'],
  ['高压', '低压'], ['高温', '低温'], ['高速', '低速'], ['高', '低'],
  ['闭式', '开式'], ['串联', '并联'], ['直流', '交流'], ['导通', '截止'],
  ['常开', '常闭'], ['增压', '非增压'], ['粗滤', '精滤'], ['粗', '细'],
  ['吸入', '排出'], ['吸', '排'], ['供', '止'], ['主', '副'],
  ['大', '小'], ['长', '短'], ['快', '慢'], ['厚', '薄'],
  ['自动', '手动'], ['开环', '闭环'], ['输入', '输出'], ['通', '断'],
  ['重油', '轻油'], ['内燃', '外燃'], ['内', '外'], ['前', '后'], ['左', '右'],
  // 基础理化/生物医学高频
  ['升高', '降低'], ['增大', '减小'], ['增加', '减少'], ['增多', '减少'],
  ['过高', '过低'], ['过大', '过小'], ['上升', '下降'],
  ['去极化', '复极化'], ['超极化', '反极化'], ['去极化', '超极化'],
  ['胆碱能', '肾上腺素能'], ['交感', '副交感'], ['动脉', '静脉'],
  ['晶体', '胶体'], ['近曲小管', '远曲小管'], ['内流', '外流'],
  ['收缩', '舒张'], ['兴奋', '抑制'], ['慢波', '动作电位'],
  ['K+外流', 'Na+内流'], ['Ca2+内流', 'K+内流'], ['顺', '逆'], ['充', '放']
];

// ================= 🗄️ ShellUserStore 统一读写桥接（全量收口入口） =================
// 业务数据优先经 ShellUserStore 内存 + IndexedDB 异步落盘，不可用时自动优雅回退 safeStorage。
const userStoreBridge = {
  read(storeKey, legacyLsKey, fallback) {
    const store = typeof window !== 'undefined' ? window.ShellUserStore : null;
    if (store && typeof store.getSync === 'function' && storeKey) {
      const sentinel = {};
      const val = store.getSync(storeKey, sentinel);
      if (val !== sentinel) {
        // 若预加载尚未完成或旧 localStorage 尚存非空数据，允许兼容读取旧键避免窗口期丢读
        if (val && typeof val === 'object' && !Array.isArray(val) && Object.keys(val).length === 0 && legacyLsKey) {
          const lsVal = safeStorage.getJSON(legacyLsKey, null);
          if (lsVal && typeof lsVal === 'object' && !Array.isArray(lsVal) && Object.keys(lsVal).length > 0) {
            return lsVal;
          }
        }
        return val;
      }
    }
    if (legacyLsKey) {
      if (fallback !== undefined && fallback !== null && typeof fallback === 'object') {
        const parsed = safeStorage.getJSON(legacyLsKey, fallback);
        return parsed !== undefined ? parsed : fallback;
      }
      const raw = safeStorage.get(legacyLsKey);
      if (raw == null) return fallback;
      try { return JSON.parse(raw); } catch (_) { return fallback; }
    }
    return fallback;
  },
  write(storeKey, value, legacyLsKey) {
    const store = typeof window !== 'undefined' ? window.ShellUserStore : null;
    const canIdb = store && typeof store.set === 'function' && (typeof store.isAvailable !== 'function' || store.isAvailable());
    if (canIdb && storeKey) {
      store.set(storeKey, value, legacyLsKey);
      return true;
    }
    if (legacyLsKey) {
      try {
        return safeStorage.set(legacyLsKey, JSON.stringify(value));
      } catch (_) {
        return false;
      }
    }
    return false;
  },
  remove(storeKey, legacyLsKey) {
    const store = typeof window !== 'undefined' ? window.ShellUserStore : null;
    if (store && typeof store.remove === 'function' && storeKey) {
      store.remove(storeKey, legacyLsKey);
    }
    if (legacyLsKey) {
      safeStorage.remove(legacyLsKey);
    }
  }
};
window.__userStoreBridge = userStoreBridge;

// ================= 🗂️ 全站统一浮层栈管理器 (OverlayStack) =================
// 单一事实源维护全站 z-index 令牌、同层 LIFO 退栈顺序与键盘/返回键统一消费。
const OverlayStack = (function () {
  const Z = Object.freeze({
    BASE: 1,
    STICKY: 20,
    SIDEBAR: 60,
    PEEK: 94,
    DOCK: 95,
    HEADER: 100,
    CORNER_DOCK: 110,
    HEADER_IMMERSIVE: 120,
    INK_TOOLBAR: 130,
    PINNED_IMAGE: 135,
    EMPTY_STATE: 140,
    HOME: 145,
    DRAWER: 150,
    STATS: 165,
    EXAM: 170,
    EXAM_DOCK: 171,
    EXAM_RESULT: 175,
    MODAL: 180,
    VOCAB: 190,
    VOCAB_SUB: 195,
    SHEET: 200,
    EXAM_SHEET: 210,
    BANK_CLOUD: 220,
    DROPDOWN: 300,
    ORGANIZER: 320,
    SWIPE_PILL: 320,
    TRANS_CARD: 601,
    AI_SCREEN: 3000,
    AI_SETTINGS: 3100,
    LIGHTBOX: 3100,
    AI_NOTE_PICKER: 3200,
    CONFIRM: 3500,
    CMDK: 3500,
    TOAST: 4000,
    PUSH_BANNER: 9500,
    STEALTH_TOAST: 9999,
    ONBOARDING: 999996,
    NOTICE: 999998,
    SPLASH: 999999,
    ACTIVATION: 1000010
  });

  const _entries = new Map();
  const _domToId = new Map();
  const _openSeq = new Map();
  const _prevFocus = new Map();
  let _seq = 0;
  let _observer = null;
  let _bodyObserver = null;
  const _observedNodes = typeof WeakSet === 'function' ? new WeakSet() : null;
  let _focusTrapInstalled = false;

  /** 仅为单个已注册浮层节点挂载无 subtree 的精准属性监听，避免 document.body 全子树风暴。 */
  function observeEntryNode(entry) {
    if (!_observer || !entry || !entry.domId) return;
    const el = getEl(entry.domId);
    if (!el || (_observedNodes && _observedNodes.has(el))) return;
    try {
      _observer.observe(el, {
        attributes: true,
        attributeFilter: ['class', 'style', 'open']
      });
      if (_observedNodes) _observedNodes.add(el);
    } catch (_) {}
  }

  const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled]):not([tabindex="-1"])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])'
  ].join(',');

  /** 采集容器内当前可见且可聚焦的元素列表。 */
  function getFocusableElements(container) {
    if (!container || typeof container.querySelectorAll !== 'function') return [];
    const nodes = container.querySelectorAll(FOCUSABLE_SELECTOR);
    const list = [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!n || n.hidden || (n.style && n.style.display === 'none')) continue;
      if (typeof n.matches === 'function') {
        try { if (n.matches(':disabled')) continue; } catch (_) {}
      }
      if (typeof n.closest === 'function') {
        try { if (n.closest('[inert]')) continue; } catch (_) {}
      }
      if (typeof getComputedStyle === 'function') {
        try {
          const cs = getComputedStyle(n);
          if (cs && (cs.visibility === 'hidden' || cs.display === 'none')) continue;
        } catch (_) {}
      }
      if (typeof n.getClientRects === 'function' && n.getClientRects().length === 0) continue;
      list.push(n);
    }
    return list;
  }

  /** 安装顶层模态浮层的 Tab / Shift+Tab 焦点锁定（Focus Trap）。 */
  function installFocusTrap() {
    if (_focusTrapInstalled || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    _focusTrapInstalled = true;
    document.addEventListener('keydown', (e) => {
      if (!e || e.key !== 'Tab') return;
      const app = typeof window !== 'undefined' ? window.app : null;
      const openList = getOpenOverlays(app, { ignoreHome: true });
      const top = openList.find(entry => entry.blocksShortcuts !== false && entry.domId);
      if (!top) return;
      const container = getEl(top.domId);
      if (!container) return;
      const focusables = getFocusableElements(container);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (!container.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }, true);
  }

  function getEl(id) {
    return (typeof document !== 'undefined' && typeof document.getElementById === 'function')
      ? document.getElementById(id)
      : null;
  }

  function isElOpen(el, checkDisplay) {
    if (!el) return false;
    if (el.classList && el.classList.contains('open')) return true;
    if (checkDisplay && el.style && el.style.display && el.style.display !== 'none') return true;
    return false;
  }

  function register(entry) {
    if (!entry || !entry.id) return () => {};
    const norm = {
      id: String(entry.id),
      z: Number(entry.z) || 0,
      priority: Number(entry.priority) || 0,
      domId: entry.domId ? String(entry.domId) : null,
      blocksShortcuts: entry.blocksShortcuts !== false,
      isHome: Boolean(entry.isHome),
      isOpen: typeof entry.isOpen === 'function' ? entry.isOpen : () => false,
      close: typeof entry.close === 'function' ? entry.close : () => 'skip'
    };
    _entries.set(norm.id, norm);
    if (norm.domId) _domToId.set(norm.domId, norm.id);
    if (_observer) observeEntryNode(norm);
    return () => unregister(norm.id);
  }

  function unregister(id) {
    const prev = _entries.get(String(id));
    if (prev && prev.domId) _domToId.delete(prev.domId);
    _entries.delete(String(id));
    _openSeq.delete(String(id));
  }

  function markOpen(id, { previousFocus } = {}) {
    const key = String(id || '');
    if (!_entries.has(key)) return;
    if (!_openSeq.has(key) && typeof document !== 'undefined') {
      const active = previousFocus ?? document.activeElement;
      if (active && active !== document.body) _prevFocus.set(key, active);
    }
    _openSeq.set(key, ++_seq);
  }

  function safeFocus(el) {
    if (!el || !el.isConnected || typeof el.focus !== 'function') return false;
    try { el.focus({ preventScroll: true }); return true; }
    catch (_) { try { el.focus(); return true; } catch (__) { return false; } }
  }

  function markClosed(id, opts) {
    const key = String(id || '');
    const hadOpen = _openSeq.delete(key);
    const prev = _prevFocus.get(key);
    _prevFocus.delete(key);
    if (opts && opts.restoreFocus === false) return;
    if (!hadOpen || typeof document === 'undefined') return;
    const closedEntry = _entries.get(key);
    const closedEl = closedEntry && closedEntry.domId ? getEl(closedEntry.domId) : null;
    const active = document.activeElement;
    const shouldRestore = !active || active === document.body || active === document.documentElement ||
      (closedEl && typeof closedEl.contains === 'function' && closedEl.contains(active));
    if (!shouldRestore) return;

    const app = typeof window !== 'undefined' ? window.app : null;
    const remaining = getOpenOverlays(app, { ignoreHome: true }).filter(e => e.blocksShortcuts !== false);
    if (remaining.length === 0) {
      safeFocus(prev);
      return;
    }
    const topRem = remaining[0];
    const topEl = topRem && topRem.domId ? getEl(topRem.domId) : null;
    if (prev && prev.isConnected && (!topEl || (typeof topEl.contains === 'function' && topEl.contains(prev)))) {
      safeFocus(prev);
    } else if (topEl) {
      const nextFocusables = getFocusableElements(topEl);
      if (nextFocusables.length > 0) safeFocus(nextFocusables[0]);
    }
  }

  function getOpenOverlays(app, opts = {}) {
    const ignoreHome = Boolean(opts && opts.ignoreHome);
    const active = [];
    _entries.forEach(entry => {
      if (ignoreHome && entry.isHome) return;
      let opened = false;
      try { opened = Boolean(entry.isOpen(app)); } catch (_) { opened = false; }
      if (opened) {
        if (!_openSeq.has(entry.id)) {
          _openSeq.set(entry.id, 0);
        }
        active.push({ entry, seq: _openSeq.get(entry.id) || 0 });
      } else if (!_observer && _openSeq.has(entry.id)) {
        _openSeq.delete(entry.id);
        _prevFocus.delete(entry.id);
      }
    });
    active.sort((a, b) => {
      if (b.entry.z !== a.entry.z) return b.entry.z - a.entry.z;
      if (b.seq !== a.seq) return b.seq - a.seq;
      return b.entry.priority - a.entry.priority;
    });
    return active.map(x => x.entry);
  }

  function hasOpen(app, opts = {}) {
    const openList = getOpenOverlays(app, opts);
    return openList.some(entry => entry.blocksShortcuts !== false);
  }

  /**
   * 按视觉层级（z 降序 → 同层打开序号 LIFO → 静态优先级）消费返回操作。
   * @returns {'handled'|'blocked'|'none'}
   */
  function handleBack(app) {
    const openList = getOpenOverlays(app);
    for (let i = 0; i < openList.length; i++) {
      const entry = openList[i];
      let outcome = 'skip';
      try {
        outcome = entry.close(app);
      } catch (e) {
        Diag.push('overlay.close:' + entry.id, e);
        outcome = true;
      }
      if (outcome === 'skip') continue;
      if (outcome === false) return 'blocked';
      markClosed(entry.id);
      return 'handled';
    }
    return 'none';
  }

  function installAutoObserver() {
    installFocusTrap();
    if (_observer || typeof MutationObserver !== 'function' || typeof document === 'undefined' || !document.body) {
      return;
    }
    _observer = new MutationObserver(mutations => {
      for (let i = 0; i < mutations.length; i++) {
        const t = mutations[i].target;
        if (!t || !t.id) continue;
        const entryId = _domToId.get(String(t.id));
        if (!entryId) continue;
        const entry = _entries.get(entryId);
        if (!entry) continue;
        let nowOpen = false;
        try { nowOpen = Boolean(entry.isOpen(typeof window !== 'undefined' ? window.app : null)); } catch (_) {}
        if (nowOpen) {
          if (!_openSeq.has(entryId)) markOpen(entryId);
        } else {
          markClosed(entryId);
        }
      }
    });
    _entries.forEach(entry => observeEntryNode(entry));
    if (!_bodyObserver) {
      _bodyObserver = new MutationObserver(mutations => {
        for (let i = 0; i < mutations.length; i++) {
          const added = mutations[i].addedNodes;
          if (!added) continue;
          for (let j = 0; j < added.length; j++) {
            const node = added[j];
            if (!node || node.nodeType !== 1) continue;
            if (node.id && _domToId.has(String(node.id))) {
              observeEntryNode(_entries.get(_domToId.get(String(node.id))));
            }
            if (node.children) {
              for (let k = 0; k < node.children.length; k++) {
                const ch = node.children[k];
                if (ch && ch.id && _domToId.has(String(ch.id))) {
                  observeEntryNode(_entries.get(_domToId.get(String(ch.id))));
                }
              }
            }
          }
        }
      });
      try {
        _bodyObserver.observe(document.body, { childList: true });
      } catch (_) {}
    }
  }

  // 预注册全站核心浮层（不依赖 QuizApp 构造函数，兼容测试沙盒与插件动态扩充）
  register({
    id: 'app-notice-screen', domId: 'app-notice-screen', z: Z.NOTICE, blocksShortcuts: false,
    isOpen: app => Boolean(app && app.dom && app.dom.appNoticeScreen && app.dom.appNoticeScreen.classList.contains('notice-visible')),
    close: app => {
      if (app && typeof app.showToast === 'function') app.showToast('请阅读并点击同意进入题库，或再次返回退出');
      return false;
    }
  });
  register({
    id: 'onboarding-screen', domId: 'onboarding-screen', z: Z.ONBOARDING,
    isOpen: app => {
      const el = (app && app.dom && app.dom.onboardingScreen) || getEl('onboarding-screen');
      return Boolean(el && el.classList && el.classList.contains('onboarding-visible'));
    },
    close: app => {
      if (app && typeof app.finishOnboarding === 'function') app.finishOnboarding();
      return true;
    }
  });
  register({
    id: 'confirm-modal', domId: 'confirm-modal', z: Z.CONFIRM, priority: 20,
    isOpen: app => isElOpen((app && app.dom && app.dom.confirmModal) || getEl('confirm-modal'), false),
    close: app => {
      if (app && typeof app.closeConfirmModal === 'function') app.closeConfirmModal();
      else { const el = getEl('confirm-modal'); if (el) el.classList.remove('open'); }
      return true;
    }
  });
  register({
    id: 'abyss-cmdk-overlay', domId: 'abyss-cmdk-overlay', z: Z.CMDK, priority: 10,
    isOpen: () => isElOpen(getEl('abyss-cmdk-overlay'), true),
    close: () => {
      const el = getEl('abyss-cmdk-overlay');
      if (typeof window !== 'undefined' && window.AbyssUI && typeof window.AbyssUI.closeCmdk === 'function') window.AbyssUI.closeCmdk();
      else if (el) el.classList.remove('open');
      return true;
    }
  });
  register({
    id: 'ai-note-picker-modal', domId: 'ai-note-picker-modal', z: Z.AI_NOTE_PICKER,
    isOpen: () => isElOpen(getEl('ai-note-picker-modal'), true),
    close: () => {
      const el = getEl('ai-note-picker-modal');
      if (typeof window !== 'undefined' && window.AIUI && typeof window.AIUI.closeNotePickerModal === 'function') window.AIUI.closeNotePickerModal();
      else if (el) el.classList.remove('open', 'show');
      return true;
    }
  });
  register({
    id: 'ai-settings-screen', domId: 'ai-settings-screen', z: Z.AI_SETTINGS, priority: 20,
    isOpen: () => isElOpen(getEl('ai-settings-screen'), true),
    close: () => {
      const el = getEl('ai-settings-screen');
      if (typeof window !== 'undefined' && window.AIAssistant && typeof window.AIAssistant.closeSettings === 'function') window.AIAssistant.closeSettings();
      else if (el) { el.classList.remove('open', 'show'); el.style.display = 'none'; }
      return true;
    }
  });
  register({
    id: 'image-modal', domId: 'image-modal', z: Z.LIGHTBOX, priority: 10,
    isOpen: app => isElOpen((app && app.dom && app.dom.imageModal) || getEl('image-modal'), false),
    close: app => {
      if (app && typeof app.closeImageLightbox === 'function') app.closeImageLightbox();
      else { const el = getEl('image-modal'); if (el) el.classList.remove('open'); }
      return true;
    }
  });
  register({
    id: 'pinned-image-dock', domId: 'pinned-image-dock', z: Z.PINNED_IMAGE, blocksShortcuts: false,
    isOpen: app => isElOpen((app && app.dom && app.dom.pinnedImageDock) || getEl('pinned-image-dock'), false),
    close: app => {
      if (app && typeof app.unpinQuestionImage === 'function') app.unpinQuestionImage();
      else {
        const el = getEl('pinned-image-dock');
        if (el) { el.classList.remove('open'); el.style.display = 'none'; }
      }
      return true;
    }
  });
  register({
    id: 'ai-screen', domId: 'ai-screen', z: Z.AI_SCREEN,
    isOpen: () => {
      const el = getEl('ai-screen');
      return Boolean(el && (el.classList.contains('open') || (el.style && el.style.display && el.style.display !== 'none')));
    },
    close: () => {
      const el = getEl('ai-screen');
      if (typeof window !== 'undefined' && window.AIUI && typeof window.AIUI.closePanel === 'function') window.AIUI.closePanel();
      else if (el) { el.classList.remove('open', 'show'); el.style.display = 'none'; }
      return true;
    }
  });
  register({
    id: 'text-select-trans-card', domId: 'text-select-trans-card', z: Z.TRANS_CARD, blocksShortcuts: false,
    isOpen: app => {
      const el = (app && app.dom && app.dom.textSelectTransCard) || getEl('text-select-trans-card');
      return Boolean(el && el.style && el.style.display && el.style.display !== 'none');
    },
    close: app => {
      if (app && typeof app.hideTextTransCard === 'function') app.hideTextTransCard();
      return true;
    }
  });
  register({
    id: 'header-view-menu', domId: 'header-view-menu', z: Z.DROPDOWN, priority: 20, blocksShortcuts: false,
    isOpen: () => {
      const el = getEl('header-view-menu');
      return Boolean(el && el.open);
    },
    close: () => {
      const el = getEl('header-view-menu');
      if (el) el.open = false;
      const header = typeof document !== 'undefined' ? document.querySelector('.app-header') : null;
      if (header && !document.querySelector('#practice-more.is-open, #header-view-menu[open]')) {
        header.classList.remove('has-open-dropdown');
      }
      return true;
    }
  });
  register({
    id: 'practice-more', domId: 'practice-more', z: Z.DROPDOWN, priority: 10, blocksShortcuts: false,
    isOpen: () => {
      const wrap = getEl('practice-more');
      const dropdown = getEl('question-more-dropdown');
      return Boolean(wrap && (wrap.classList.contains('is-open') || (dropdown && dropdown.style.display && dropdown.style.display !== 'none')));
    },
    close: () => {
      const wrap = getEl('practice-more');
      const dropdown = getEl('question-more-dropdown');
      if (dropdown) dropdown.style.display = 'none';
      if (wrap) wrap.classList.remove('is-open');
      const header = typeof document !== 'undefined' ? document.querySelector('.app-header') : null;
      if (header && !document.querySelector('#practice-more.is-open, #header-view-menu[open]')) {
        header.classList.remove('has-open-dropdown');
      }
      return true;
    }
  });
  register({
    id: 'bank-cloud-screen', domId: 'bank-cloud-screen', z: Z.BANK_CLOUD,
    isOpen: () => isElOpen(getEl('bank-cloud-screen'), true),
    close: () => {
      const el = getEl('bank-cloud-screen');
      if (typeof window !== 'undefined' && window.BankCloud && typeof window.BankCloud.close === 'function') window.BankCloud.close();
      else if (el) el.classList.remove('open', 'show');
      return true;
    }
  });
  register({
    id: 'exam-sheet-overlay', domId: 'exam-sheet-overlay', z: Z.EXAM_SHEET,
    isOpen: app => isElOpen((app && app.dom && app.dom.examSheetOverlay) || getEl('exam-sheet-overlay'), false),
    close: app => {
      if (app && typeof app.closeExamSheet === 'function') app.closeExamSheet();
      else { const el = getEl('exam-sheet-overlay'); if (el) el.classList.remove('open'); }
      return true;
    }
  });
  register({
    id: 'sheet-fullscreen-overlay', domId: 'sheet-fullscreen-overlay', z: Z.SHEET,
    isOpen: app => isElOpen((app && app.dom && app.dom.sheetFullscreenOverlay) || getEl('sheet-fullscreen-overlay'), false),
    close: app => {
      if (app && typeof app.closeSheetFullscreen === 'function') app.closeSheetFullscreen();
      else { const el = getEl('sheet-fullscreen-overlay'); if (el) el.classList.remove('open'); }
      return true;
    }
  });
  register({
    id: 'plugin-back-hook', z: Z.VOCAB_SUB, priority: 30, blocksShortcuts: false,
    isOpen: app => Boolean(app && typeof app.runHook === 'function'),
    close: app => {
      const hook = app.runHook('app:backAction', { handled: false, app }, { app });
      return (hook && hook.handled) ? true : 'skip';
    }
  });
  register({
    id: 'vp-word-dialog', domId: 'vp-word-dialog', z: Z.VOCAB_SUB, priority: 25,
    isOpen: () => isElOpen(getEl('vp-word-dialog'), true),
    close: () => { const el = getEl('vp-word-dialog'); if (el) el.classList.remove('open'); return true; }
  });
  register({
    id: 'add-word-dialog', domId: 'add-word-dialog', z: Z.VOCAB_SUB, priority: 20,
    isOpen: app => isElOpen((app && app.dom && app.dom.addWordDialog) || getEl('add-word-dialog'), false),
    close: app => {
      if (app && typeof app.closeAddWordDialog === 'function') app.closeAddWordDialog();
      else { const el = getEl('add-word-dialog'); if (el) el.classList.remove('open'); }
      return true;
    }
  });
  register({
    id: 'vocab-tag-dialog', domId: 'vocab-tag-dialog', z: Z.VOCAB_SUB, priority: 10,
    isOpen: app => isElOpen((app && app.dom && app.dom.vocabTagDialog) || getEl('vocab-tag-dialog'), true),
    close: app => {
      const el = (app && app.dom && app.dom.vocabTagDialog) || getEl('vocab-tag-dialog');
      if (app && typeof app.closeVocabTagPicker === 'function') app.closeVocabTagPicker();
      else if (el) el.classList.remove('open');
      return true;
    }
  });
  register({
    id: 'vocab-modal-overlay', domId: 'vocab-modal-overlay', z: Z.VOCAB,
    isOpen: app => isElOpen((app && app.dom && app.dom.vocabModalOverlay) || getEl('vocab-modal-overlay'), false),
    close: app => {
      if (app && typeof app.closeVocabModal === 'function') app.closeVocabModal();
      else { const el = getEl('vocab-modal-overlay'); if (el) el.classList.remove('open'); }
      return true;
    }
  });

  // 180 层全站业务弹窗（支持同层 LIFO 后开先关）
  [
    { id: 'keyboard-modal', priority: 110, checkDisplay: true },
    { id: 'exam-setup-modal', domKey: 'examSetupModal', closeMethod: 'closeExamSetup', priority: 100 },
    { id: 'wrong-card-modal', domKey: 'wrongCardModal', priority: 90 },
    {
      id: 'app-update-modal', priority: 60, checkDisplay: true,
      customClose: () => {
        const el = getEl('app-update-modal');
        if (typeof window !== 'undefined' && window.AppUpdater && typeof window.AppUpdater.close === 'function') window.AppUpdater.close();
        else if (el) el.classList.remove('open');
      }
    },
    { id: 'lan-sync-modal', closeMethod: 'closeLanSyncModal', priority: 50, checkDisplay: true },
    { id: 'backup-export-modal', domKey: 'backupExportModal', closeMethod: 'closeBackupExport', priority: 40 },
    { id: 'backup-import-modal', domKey: 'backupImportModal', closeMethod: 'closeBackupImport', priority: 30 },
    { id: 'study-modal', priority: 26 },
    { id: 'assist-modal', priority: 23 },
    { id: 'note-modal', domKey: 'noteModal', closeMethod: 'closeNoteModal', priority: 20 },
    { id: 'reset-modal', domKey: 'resetModal', closeMethod: 'closeResetModal', priority: 10 }
  ].forEach(cfg => {
    register({
      id: cfg.id,
      domId: cfg.id,
      z: Z.MODAL,
      priority: cfg.priority,
      isOpen: app => isElOpen((cfg.domKey && app && app.dom && app.dom[cfg.domKey]) || getEl(cfg.id), Boolean(cfg.checkDisplay)),
      close: app => {
        if (cfg.customClose) {
          cfg.customClose(app);
          return true;
        }
        if (cfg.closeMethod && app && typeof app[cfg.closeMethod] === 'function') {
          app[cfg.closeMethod]();
          return true;
        }
        const el = (cfg.domKey && app && app.dom && app.dom[cfg.domKey]) || getEl(cfg.id);
        if (el) el.classList.remove('open');
        return true;
      }
    });
  });

  register({
    id: 'exam-session', z: Z.EXAM_RESULT, blocksShortcuts: false,
    isOpen: app => Boolean(app && app.examSession && (app.examSession.view === 'review' || app.examSession.view === 'result' || app.examSession.view === 'running')),
    close: app => {
      const s = app.examSession;
      if (s.view === 'review') {
        if (typeof app.showExamResultScreen === 'function') app.showExamResultScreen();
        return true;
      }
      if (s.view === 'result') {
        if (typeof app.exitExam === 'function') app.exitExam();
        if (typeof app.showToast === 'function') app.showToast('已结束模考，返回平时练习');
        return true;
      }
      if (s.view === 'running') {
        if (typeof app.confirmQuitExam === 'function') app.confirmQuitExam();
        return true;
      }
      return 'skip';
    }
  });
  register({
    id: 'stats-screen', domId: 'stats-screen', z: Z.STATS,
    isOpen: app => isElOpen((app && app.dom && app.dom.statsScreen) || getEl('stats-screen'), false),
    close: app => {
      if (app && typeof app.closeStatsScreen === 'function') app.closeStatsScreen();
      else { const el = getEl('stats-screen'); if (el) el.classList.remove('open'); }
      return true;
    }
  });
  register({
    id: 'bank-drawer-overlay', domId: 'bank-drawer-overlay', z: Z.DRAWER, priority: 20,
    isOpen: app => isElOpen((app && app.dom && app.dom.bankDrawerOverlay) || getEl('bank-drawer-overlay'), false),
    close: app => {
      if (app && typeof app.closeBankDrawer === 'function') app.closeBankDrawer();
      else { const el = getEl('bank-drawer-overlay'); if (el) el.classList.remove('open'); }
      return true;
    }
  });
  register({
    id: 'settings-drawer-overlay', domId: 'settings-drawer-overlay', z: Z.DRAWER, priority: 10,
    isOpen: app => isElOpen((app && app.dom && app.dom.settingsDrawerOverlay) || getEl('settings-drawer-overlay'), false),
    close: app => {
      if (app && typeof app.closeSettingsDrawer === 'function') app.closeSettingsDrawer();
      else { const el = getEl('settings-drawer-overlay'); if (el) el.classList.remove('open'); }
      return true;
    }
  });
  register({
    id: 'abyss-home-view', domId: 'abyss-home-view', z: Z.HOME, isHome: true,
    isOpen: () => isElOpen(getEl('abyss-home-view'), true),
    close: () => {
      const el = getEl('abyss-home-view');
      if (typeof window !== 'undefined' && window.AbyssUI && typeof window.AbyssUI.closeHome === 'function') window.AbyssUI.closeHome();
      else if (el) el.classList.remove('open');
      return true;
    }
  });
  register({
    id: 'shell-empty-state', domId: 'shell-empty-state', z: Z.EMPTY_STATE, blocksShortcuts: true,
    isOpen: () => isElOpen(getEl('shell-empty-state'), true),
    close: () => 'skip'
  });
  register({
    id: 'wrong-filter-bar', domId: 'wrong-filter-bar', z: Z.HEADER,
    isOpen: () => isElOpen(getEl('wrong-filter-bar'), false),
    close: app => {
      app.setWrongFrequencyOpen(false, true);
      return true;
    }
  });

  return {
    Z,
    register,
    unregister,
    markOpen,
    markClosed,
    getOpenOverlays,
    hasOpen,
    handleBack,
    installAutoObserver
  };
})();
window.OverlayStack = OverlayStack;

// ================= 📍 轻量零依赖浮层碰撞定位器 (FloatingAnchor) =================
// 借鉴 Floating UI 核心算法（flip 上下翻转 + shift 左右夹取 + 安全区/软键盘避让），
// 专供查词气泡、更多工具菜单等浮层使用，确保 390px 窄屏与键盘弹起时不溢出裁切。
const FloatingAnchor = (function () {
  let _safeProbe = null;

  /** 通过隐藏探针元素的真实计算样式测量 env(safe-area-inset-*)，解决 getComputedStyle 返回未求值字面量的问题。 */
  function readSafeAreaProbe(side) {
    try {
      if (typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') return 0;
      if (!_safeProbe || !_safeProbe.isConnected) {
        const el = document.createElement('div');
        el.setAttribute('aria-hidden', 'true');
        el.style.cssText = 'position:fixed;left:-9999px;top:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
          'padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);';
        document.body.appendChild(el);
        _safeProbe = el;
      }
      const cs = getComputedStyle(_safeProbe);
      const raw = side === 'top' ? cs.paddingTop : cs.paddingBottom;
      const n = parseFloat(raw);
      return Number.isFinite(n) ? n : 0;
    } catch {
      return 0;
    }
  }

  /** 解析根元素 CSS 长度变量为像素值（安全区变量解析失败时自动降级探针实测）。 */
  function readCssPx(varName) {
    try {
      const val = getComputedStyle(document.documentElement).getPropertyValue(varName);
      const n = parseFloat(val);
      if (Number.isFinite(n)) return n;
      if (varName === '--safe-top') return readSafeAreaProbe('top');
      if (varName === '--safe-bottom') return readSafeAreaProbe('bottom');
      return 0;
    } catch {
      return 0;
    }
  }

  /** 获取当前可视视口尺寸与软键盘挤压高度（优先使用 visualViewport）。 */
  function getViewportMetrics() {
    const layoutW = window.innerWidth || document.documentElement.clientWidth || 390;
    const layoutH = window.innerHeight || document.documentElement.clientHeight || 844;
    const vv = (typeof window !== 'undefined' && window.visualViewport) ? window.visualViewport : null;
    const left = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
    const top = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
    const width = vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : layoutW;
    const height = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : layoutH;
    const vvKb = vv ? Math.max(0, layoutH - (height + top)) : 0;
    const kbInset = Math.max(readCssPx('--keyboard-inset-bottom'), vvKb);
    return { left, top, width, height, layoutW, layoutH, kbInset };
  }

  /**
   * 将 fixed 定位的浮层贴合在目标矩形附近，并做 flip + shift 防溢出。
   *
   * 参数:
   *   anchorRect: 锚点 DOMRect（如选区或触发按钮矩形）
   *   floatingEl: 目标浮层元素
   *   opts: 可选配置（offset/padding/topClear/bottomClear/align/preferredPlacement/apply）
   * 返回:
   *   包含 left、top、placement 与 transformOrigin 的定位结果
   */
  function positionRect(anchorRect, floatingEl, opts = {}) {
    if (!anchorRect || !floatingEl) return null;
    const vp = getViewportMetrics();
    const safeTop = readCssPx('--safe-top');
    const safeBottom = readCssPx('--safe-bottom');
    const kbInset = vp.kbInset;

    const offset = typeof opts.offset === 'number' ? opts.offset : 8;
    const padding = typeof opts.padding === 'number' ? opts.padding : 10;
    const minLeft = vp.left + padding;
    const maxRight = vp.left + vp.width - padding;
    const topLimit = vp.top + Math.max(padding, (typeof opts.topClear === 'number' ? opts.topClear : 8) + safeTop);
    const bottomReserve = (typeof opts.bottomClear === 'number' ? opts.bottomClear : 84) + safeBottom + kbInset;
    const maxBottom = Math.max(topLimit + 60, vp.top + vp.layoutH - bottomReserve);

    const fw = floatingEl.offsetWidth || opts.fallbackWidth || 300;
    const fh = floatingEl.offsetHeight || opts.fallbackHeight || 160;
    const align = opts.align || 'center';

    let left;
    if (align === 'start') left = anchorRect.left;
    else if (align === 'end') left = anchorRect.right - fw;
    else left = anchorRect.left + anchorRect.width / 2 - fw / 2;
    left = Math.max(minLeft, Math.min(Math.max(minLeft, maxRight - fw), left));

    const below = anchorRect.bottom + offset;
    const above = anchorRect.top - fh - offset;
    const preferTop = opts.preferredPlacement === 'top';
    let placement = preferTop ? 'top' : 'bottom';
    let top = preferTop ? above : below;

    if (!preferTop && below + fh > maxBottom && above >= topLimit) {
      top = above;
      placement = 'top';
    } else if (preferTop && above < topLimit && below + fh <= maxBottom) {
      top = below;
      placement = 'bottom';
    }

    top = Math.max(topLimit, Math.min(top, Math.max(topLimit, maxBottom - fh)));
    const finalLeft = Math.round(left);
    const finalTop = Math.round(top);

    const anchorCenterX = anchorRect.left + anchorRect.width / 2;
    const originX = Math.max(12, Math.min(fw - 12, Math.round(anchorCenterX - finalLeft)));
    const originY = placement === 'top' ? '100%' : '0%';
    const transformOrigin = `${originX}px ${originY}`;

    if (opts.apply !== false) {
      floatingEl.style.transform = 'none';
      floatingEl.style.left = finalLeft + 'px';
      floatingEl.style.top = finalTop + 'px';
      floatingEl.style.transformOrigin = transformOrigin;
    }
    return { left: finalLeft, top: finalTop, placement, transformOrigin };
  }

  /**
   * 针对相对锚点父容器绝对定位的下拉气泡，自动执行上下翻转与左右视口防溢出。
   *
   * 参数:
   *   anchorEl: 触发按钮元素
   *   dropdownEl: 下拉菜单元素
   *   opts: 可选配置（offset/padding/bottomClear）
   * 返回:
   *   包含 placement 与 shiftX 的微调结果
   */
  function positionDropdown(anchorEl, dropdownEl, opts = {}) {
    if (!anchorEl || !dropdownEl) return null;
    const vp = getViewportMetrics();
    const offset = typeof opts.offset === 'number' ? opts.offset : 6;
    const padding = typeof opts.padding === 'number' ? opts.padding : 8;
    const safeTop = readCssPx('--safe-top');
    const bottomReserve = (typeof opts.bottomClear === 'number' ? opts.bottomClear : 72)
      + readCssPx('--safe-bottom') + vp.kbInset;

    // 先重置到默认向下右对齐，并临时停用入场缩放动画以测量真实无缩放尺寸（避开 fadeInDown 首帧 scale(0.96) 测偏）
    const prevAnim = dropdownEl.style.animation;
    const prevTrans = dropdownEl.style.transform;
    dropdownEl.style.animation = 'none';
    dropdownEl.style.transform = 'none';
    dropdownEl.style.top = `calc(100% + ${offset}px)`;
    dropdownEl.style.bottom = 'auto';
    dropdownEl.style.right = '0px';
    dropdownEl.style.left = 'auto';

    const anchorRect = anchorEl.getBoundingClientRect();
    const ddRect = dropdownEl.getBoundingClientRect();
    const naturalH = dropdownEl.offsetHeight || ddRect.height;
    let placement = 'bottom';

    if (ddRect.top + naturalH > vp.top + vp.layoutH - bottomReserve && anchorRect.top - naturalH - offset >= vp.top + padding + safeTop) {
      dropdownEl.style.top = 'auto';
      dropdownEl.style.bottom = `calc(100% + ${offset}px)`;
      placement = 'top';
    }

    let shiftX = 0;
    const updatedRect = dropdownEl.getBoundingClientRect();
    const minLeft = vp.left + padding;
    const maxRight = vp.left + vp.width - padding;
    if (updatedRect.left < minLeft) {
      shiftX = Math.ceil(minLeft - updatedRect.left);
    } else if (updatedRect.right > maxRight) {
      shiftX = Math.floor(maxRight - updatedRect.right);
    }
    if (shiftX !== 0) {
      dropdownEl.style.right = `${-shiftX}px`;
    }

    const originV = placement === 'top' ? 'bottom' : 'top';
    dropdownEl.style.transformOrigin = `${originV} right`;
    dropdownEl.style.animation = prevAnim;
    dropdownEl.style.transform = prevTrans;
    return { placement, shiftX };
  }

  return { positionRect, positionDropdown, readCssPx, getViewportMetrics };
})();
window.FloatingAnchor = FloatingAnchor;




