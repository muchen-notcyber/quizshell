'use strict';
const featureFixture = require('./feature_fixture');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function speechApp() {
  const calls = [];
  const context = vm.createContext({
    window: { __SecurityEngine: { sherpaStop: () => calls.push('sherpa'), stopSpeaking: () => calls.push('native') },
      speechSynthesis: { cancel: () => calls.push('web') } },
    clearTimeout() {}, Diag: { push() {} }
  });
  const App = vm.runInContext(featureFixture(read('src/app/44_speech.js')), context);
  const app = new App();
  app.speechToken = 3;
  app.stopEdgeAudio = () => {};
  app.syncSpeakButtons = () => {};
  return { app, calls };
}

test('空闲切题和后台事件不跨同步桥调用音频停止，避免界面等待音频锁', () => {
  const { app, calls } = speechApp();
  app.stopSpeaking(); app.stopSpeaking();
  assert.deepEqual(calls, []);
  assert.equal(app.speechToken, 3);
});

test('真正朗读时仍停止所有通道并失效旧回调，重复停止不再调用桥', () => {
  const { app, calls } = speechApp();
  app.speaking = true; app.speakingKey = 'hello'; app.speakingVia = 'sherpa';
  app.stopSpeaking(); app.stopSpeaking();
  assert.deepEqual(calls, ['sherpa', 'native', 'web']);
  assert.equal(app.speechToken, 4);
  assert.equal(app.speaking, false);
});

test('Android 主题切换直接提交，不创建拦截触摸的全屏快照', () => {
  const source = read('src/ui_refine/50_settings_and_boot.js');
  const end = source.indexOf('  function bindSettingsNavigation');
  let snapshots = 0, theme;
  const context = vm.createContext({
    window: {}, innerWidth: 392, innerHeight: 744,
    document: { documentElement: { classList: { add() {}, remove() {} } }, startViewTransition() { snapshots++; throw Error('snapshot'); }, hidden: false,
      body: { classList: { contains: () => false } } },
    isMobilePerfTier: () => true, isMicroMotionReduced: () => false
  });
  vm.runInContext(source.slice(0, end), context);
  assert.equal(context.transitionAbyssTheme({ setTheme(value) { theme = value; } }, 'dark'), true);
  assert.equal(theme, 'dark'); assert.equal(snapshots, 0);
});

