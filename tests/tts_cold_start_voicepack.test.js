// tests/tts_cold_start_voicepack.test.js
// 验证英语朗读冷启动优先使用语音包而不误切系统音的全链路回归测试
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.resolve(__dirname, '..');

function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
}

function makeMockEl(id) {
  return {
    id,
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    style: {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    setAttribute() {}
  };
}

test('1. Android SherpaTtsManager 冷启动按需加载并自动排队衔接', () => {
  const sherpaJava = readText('android/app/src/main/java/com/quizshell/app/SherpaTtsManager.java');
  const mainAct = readText('android/app/src/main/java/com/quizshell/app/MainActivity.java');

  // speak / speakQueue 在加载中或空闲态调用 ensureInitAsync 后，应直接 startSpeak 排队等待模型，而非返回 false 退化系统音
  const speakBlock = sherpaJava.split('public boolean speak(String text, float speed)')[1].split('public boolean speakQueue(')[0];
  const queueBlock = sherpaJava.split('public boolean speakQueue(String[] texts, float speed)')[1].split('private void startSpeak(')[0];

  for (const blk of [speakBlock, queueBlock]) {
    assert.ok(blk.includes('if (engineState == STATE_FAILED) return false;'));
    assert.ok(blk.includes('ensureInitAsync();'));
    assert.ok(blk.includes('engineState != STATE_LOADING'));
    assert.ok(blk.includes('startSpeak('));
    assert.ok(blk.includes('return true;'));
  }

  // loadVoice 提交失败时必须回滚 loading 状态
  assert.ok(sherpaJava.includes('boolean submitted = submitExec('));
  assert.ok(sherpaJava.includes('if (!submitted) {'));

  // 首屏不自动加载模型，避免抢占前几秒的交互；实际朗读的按需加载/排队由上面的契约保证。
  const onPageFin = mainAct.split('public void onPageFinished(WebView view, String url)')[1].split('});')[0];
  assert.equal(mainAct.includes('sherpaWarmupScheduled'), false);
  assert.equal(onPageFin.includes('sherpaTts.ensureInitAsync()'), false);
});

test('2. Windows 桌面端 Sherpa 桥保持 Audio 手势解锁与冷启动等待契约', () => {
  const bridgePy = readText('desktop/bridge_js.py');
  const appPy = readText('desktop_app.py');

  assert.ok(bridgePy.includes('function primeSherpaAudio()'));
  assert.ok(bridgePy.includes('window.__sherpaAudio = new Audio();'));
  assert.ok(bridgePy.includes('window.__sherpaAudioPrimed'));
  assert.ok(bridgePy.includes('waitPyApi(8000)'));
  // sherpaStop 不得置空 window.__sherpaAudio，防止摧毁已解锁的 Audio 实例
  const stopBlock = bridgePy.split('sherpaStop: function()')[1].split('lanServerHint: function()')[0];
  assert.equal(stopBlock.includes('window.__sherpaAudio = null'), false, 'sherpaStop 不得置空 __sherpaAudio');
  assert.ok(appPy.includes('time.sleep(0.3)'), '桌面端 bg_warmup 应提早预热语音模型');
});

test('3. 前端 runtime：冷启动加载期间保持语音包播报并延长看门狗，真失败时无缝兜底系统音', () => {
  const storage = new Map();
  const capturedTimers = [];
  let timerSeq = 0;
  let coldStatus = { ready: false, loading: true, engineError: '', voice: 'gaokao_female', voices: [] };
  const nativeCalls = [];
  const webCalls = [];
  const sherpaCalls = [];

  const ctx = {
    console,
    Date,
    Math,
    JSON,
    setTimeout: (fn, ms) => {
      const id = ++timerSeq;
      capturedTimers.push({ id, ms, fn, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = capturedTimers.find(x => x.id === id);
      if (t) t.cleared = true;
    },
    setInterval: () => 0,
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
      body: makeMockEl('body'),
      documentElement: makeMockEl('html'),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}
    },
    navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14)', maxTouchPoints: 5, onLine: true },
    location: { protocol: 'https:', href: 'https://app.quizshell.local/', hostname: 'app.quizshell.local' },
    __SecurityEngine: {
      sherpaStatus: () => JSON.stringify(coldStatus),
      sherpaSpeak: (txt, rate) => {
        if (coldStatus.engineError) return false;
        sherpaCalls.push({ txt, rate });
        return true;
      },
      sherpaSpeakQueue: (jsonStr, rate) => {
        if (coldStatus.engineError) return false;
        sherpaCalls.push({ queue: JSON.parse(jsonStr), rate });
        return true;
      },
      sherpaStop: () => {},
      speakWithRate: (txt, rate) => { nativeCalls.push({ txt, rate }); return true; },
      speak: (txt) => { nativeCalls.push({ txt }); return true; },
      stopSpeaking: () => {}
    },
    SpeechSynthesisUtterance: function (text) { this.text = text; },
    speechSynthesis: {
      getVoices: () => [],
      cancel: () => {},
      speak: (u) => webCalls.push(u && u.text)
    },
    addEventListener() {},
    removeEventListener() {}
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;

  vm.runInNewContext(readText('fsrs_engine.js'), ctx, { filename: 'fsrs_engine.js' });
  vm.runInNewContext(readText('app.js'), ctx, { filename: 'app.js' });

  const app = Object.create(ctx.QuizApp.prototype);
  app.speechRate = 0.85;
  app.speechToken = 0;
  app.speaking = false;
  app.speakingKey = null;
  app.speakingSource = null;
  app.speakingVia = '';
  app.dom = {};
  app.toasts = [];
  app.showToast = (m) => app.toasts.push(m);
  app.syncSpeakButtons = () => {};

  // 第一次点击短词（冷启动加载中）：绝不能回落系统语音，看门狗应带 +18000ms 宽限
  app.speakEnglish('oil', 'vocab');
  assert.equal(sherpaCalls.length, 1);
  assert.equal(nativeCalls.length, 0, '冷加载期间第一次点击不得误切系统语音');
  assert.equal(webCalls.length, 0, '冷加载期间第一次点击不得误切 Web Speech');
  assert.equal(app.speakingVia, 'sherpa');
  assert.ok(app.toasts.some(t => t.includes('语音包加载中')));
  const firstTimer = capturedTimers[capturedTimers.length - 1];
  assert.ok(firstTimer && firstTimer.ms >= 18000, `短词冷启动看门狗应含 >=18s 宽限，实际 ${firstTimer && firstTimer.ms}`);

  // 第二次点击不同句（仍未完全 ready）：继续走语音包队列，不切系统音
  app.speakEnglish('pump', 'vocab');
  assert.equal(sherpaCalls.length, 2);
  assert.equal(nativeCalls.length, 0);

  // 若 Sherpa 实际合成/播放失败（回调 __sherpaTtsDone(false)），仍应即时无感兜底系统音
  app.handleSherpaTtsDone(false);
  assert.equal(nativeCalls.length, 1, '离线语音真正失败时应无缝回落到系统语音');
  assert.equal(nativeCalls[0].txt, 'pump');

  // 若引擎启动明确失败（engineError 非空），再点播报则直接走系统语音不阻塞
  app.stopSpeaking();
  coldStatus = { ready: false, loading: false, engineError: 'loadLibrary: failed', voice: '', voices: [] };
  app.speakEnglish('valve', 'vocab');
  assert.equal(nativeCalls.length, 2);
  assert.equal(nativeCalls[1].txt, 'valve');

  // A failed switch keeps the old working voice and reports that accurately.
  app.renderSherpaVoices = () => {};
  app.initSherpaVoiceUI();
  coldStatus = { ready: true, loading: false, engineError: 'bad next voice', voice: 'gaokao_female', voices: [] };
  app._sherpaPendingPreview = true;
  ctx.__sherpaEngineState('failed', 'young_female');
  assert.equal(app._sherpaPendingPreview, false);
  assert.match(app.toasts.at(-1), /继续使用原音色/);
  coldStatus.ready = false;
  ctx.__sherpaEngineState('failed', 'young_female');
  assert.match(app.toasts.at(-1), /回落系统语音/);
});
