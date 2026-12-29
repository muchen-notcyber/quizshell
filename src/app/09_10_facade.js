// [分片→app.js] QuizApp 兼容接口、事件总线与启动顺序｜只改分片；改完 npm run build:app
class QuizApp {
  /** 静态代理至全局事件总线，便于插件在实例创建前注册 */
  static on(event, fn) { return QuizEventBus.on(event, fn); }
  static once(event, fn) { return QuizEventBus.once(event, fn); }
  static off(event, fn) { return QuizEventBus.off(event, fn); }
  static addHook(hookName, fn, priority = 10) { return QuizEventBus.addHook(hookName, fn, priority); }
  static removeHook(hookName, fn) { return QuizEventBus.removeHook(hookName, fn); }
  static use(pluginFn, options) {
    if (typeof pluginFn === 'function') {
      try { return pluginFn(QuizApp, QuizEventBus, options); } catch (e) { Diag.push('plugin.use', e); }
    }
    return null;
  }

  on(event, fn) { return QuizEventBus.on(event, fn); }
  once(event, fn) { return QuizEventBus.once(event, fn); }
  off(event, fn) { return QuizEventBus.off(event, fn); }
  emit(event, payload) { return QuizEventBus.emit(event, payload, this); }
  addHook(hookName, fn, priority = 10) { return QuizEventBus.addHook(hookName, fn, priority); }
  runHook(hookName, value, ctx) { return QuizEventBus.runHook(hookName, value, ctx || { app: this }); }
  constructor() {
    const state = QuizStateStore.attach(this);
    QuizFeatures.mount(this);
    QuizStartup.restoreBank(this, state);
    QuizStartup.prepareSession(this, state, safeStorage);
    QuizStartup.prepareVocabulary(this, state, safeStorage);
    QuizStartup.preparePractice(this, state, safeStorage);
    QuizStartup.loadRecords(this, state);
    QuizStartup.mountControls(this, state);
    QuizStartup.connectSpeech(this, state, safeStorage);
    QuizStartup.renderAndResume(this);
    // 11. 通知所有已挂载扩展插件：基座初始化就绪
    this.emit('app:init', { app: this });
    safeStorage.notifyQuota(this);
  }
}

