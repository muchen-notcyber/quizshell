'use strict';
/**
 * 2026-12-16 全栈 P3 低危缺陷与工程维护项（P3-1 至 P3-4）专项回归测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('P3-1: FloatingAnchor.positionDropdown 测量期暂停缩放动画避偏，且自动隐藏顶栏排除展开菜单', () => {
  const prelude = read('src/app/00_prelude_eventbus.js');
  const tools = read('src/app/26_practice_tools.js');
  assert.ok(prelude.includes("dropdownEl.style.animation = 'none';") && prelude.includes("dropdownEl.style.transform = 'none';"));
  assert.ok(prelude.includes('dropdownEl.style.animation = prevAnim;') && prelude.includes('dropdownEl.style.transform = prevTrans;'));
  assert.ok(
    tools.includes('#practice-more.is-open') && tools.includes('#header-view-menu[open]'),
    '滚动自动隐藏顶栏必须排除展开中的工具菜单与视图菜单'
  );

  // 运行时测试：在首帧被缩放 0.96 的动画状态下，测量前停动画并恢复原动画样式
  const ctx = vm.createContext({
    window: { innerWidth: 390, innerHeight: 844 },
    document: {
      body: {},
      documentElement: { clientWidth: 390, clientHeight: 844 },
      getElementById: () => null,
      addEventListener: () => {}
    },
    addEventListener: () => {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    navigator: { userAgent: 'node' },
    console, Map, Set, Array, Object, Date, Math, JSON
  });
  ctx.window = ctx;
  vm.runInContext(prelude, ctx);

  let measuredWhileAnimDisabled = false;
  const anchor = { getBoundingClientRect: () => ({ top: 40, bottom: 76, left: 320, right: 370, width: 50, height: 36 }) };
  const dropdown = {
    offsetHeight: 200,
    style: { animation: 'fadeInDown 160ms ease-out', transform: 'scale(0.96)' },
    getBoundingClientRect() {
      if (this.style.animation === 'none' && this.style.transform === 'none') {
        measuredWhileAnimDisabled = true;
      }
      return { top: 82, bottom: 282, left: 200, right: 370, width: 170, height: 200 };
    }
  };
  const res = ctx.FloatingAnchor.positionDropdown(anchor, dropdown);
  assert.equal(measuredWhileAnimDisabled, true, '测量位置时应暂停入场缩放动画');
  assert.equal(res.placement, 'bottom');
  assert.equal(dropdown.style.animation, 'fadeInDown 160ms ease-out', '测量后应恢复原 animation');
  assert.equal(dropdown.style.transform, 'scale(0.96)', '测量后应恢复原 transform');
});

test('P3-2: ai_ui.js miniMd() 排除换行符，跨行 ** 不生成错位 <b> 标签', () => {
  const aiUi = read('ai/ai_ui.js');
  assert.ok(aiUi.includes("t.replace(/\\*\\*([^*\\n]+)\\*\\*/g, '<b>$1</b>')"), 'miniMd 必须使用 [^*\n]+ 避免跨行加粗错位');

  const match = aiUi.match(/function miniMd\(s\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(match, '未找到 miniMd 定义');
  const esc = (str) => String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const asText = (v) => (v == null ? '' : String(v));
  const miniMd = new Function('esc', 'asText', `${match[0]}\nreturn miniMd;`)(esc, asText);

  const crossLine = miniMd('第一行 **未闭合\n第二行 闭合**\n第三行 **单行加粗**');
  assert.ok(!crossLine.includes('<b>未闭合</div>'), '跨行 ** 不应生成跨 div 的未闭合 <b>');
  assert.ok(crossLine.includes('<b>单行加粗</b>'), '同行加粗应正常渲染');
});

test('P3-3: app_updater.js pickLocalFile() 具备 try/catch 与字符串解析；WebDAV 分片本地密码加密且向下兼容旧 Base64', () => {
  const updater = read('app_updater.js');
  const pickBlock = updater.slice(updater.indexOf('async function pickLocalFile()'), updater.indexOf('async function applyLocalFile()'));
  assert.ok(pickBlock.includes('try {') && pickBlock.includes('catch (e)'), 'pickLocalFile 必须具备 try/catch');
  assert.ok(pickBlock.includes("typeof rawRes === 'string'") && pickBlock.includes('JSON.parse(rawRes)'), 'pickLocalFile 必须支持原生桥返回的 JSON 字符串');

  const webdav = read('src/app/55_10_webdav_config_request.js');
  assert.ok(webdav.includes('_encryptWebdavPassword(plain)'), 'WebDAV 应使用设备绑定密钥流加密本地密码');
  assert.ok(webdav.includes("encVal.startsWith('QZWD1:')"), 'WebDAV 解密应支持新版 QZWD1 密文并兼容旧版纯 Base64');

  // 运行时测试加解密与旧 Base64 向下兼容
  const store = new Map();
  const helperCode = [
    'const safeStorage = { get: (k) => store.get(k) ?? null, set: (k, v) => { store.set(k, v); return true; } };',
    'class MockApp {',
    webdav.slice(webdav.indexOf('  _utf8ToBase64(str)'), webdav.indexOf('  /** 将 WebDAV 持久化配置回填至弹窗表单')),
    '}',
    'MockApp'
  ].join('\n');
  const cryptoSrc = read('security_crypto.js');
  const win = { location: { origin: 'https://quiz.example.com' }, ShellActivation: { getDeviceId: () => 'DEV-UNIT-1234' } };
  const ctx = vm.createContext({
    window: win,
    location: win.location,
    store,
    crypto: require('node:crypto').webcrypto,
    TextEncoder, TextDecoder, btoa, atob, Uint8Array, Array, Object, String, Math, JSON, encodeURIComponent, decodeURIComponent
  });
  vm.runInContext(cryptoSrc, ctx);
  const MockApp = vm.runInContext(helperCode, ctx);
  const inst = new MockApp();

  const secret = 'AppPass-你好-2026!@#';
  const enc1 = inst._encryptWebdavPassword(secret);
  const enc2 = inst._encryptWebdavPassword(secret);
  assert.ok(enc1.startsWith('QZWD1:'), '密文应带 QZWD1 前缀');
  assert.notEqual(enc1, enc2, '随机盐应确保同密码两次密文不同');
  assert.ok(!enc1.includes(Buffer.from(secret).toString('base64')), '密文绝不应包含明文 Base64');
  assert.equal(inst.getWebdavPlainPassword({ passwordEnc: enc1 }), secret);
  assert.equal(inst.getWebdavPlainPassword({ passwordEnc: enc2 }), secret);

  // 兼容旧版纯 Base64 配置
  const legacyB64 = inst._utf8ToBase64('LegacyPass-999');
  assert.equal(inst.getWebdavPlainPassword({ passwordEnc: legacyB64 }), 'LegacyPass-999');
});

test('P3-4 (Java/Build): SherpaTtsManager.loadTicker 具备 volatile/锁与 !released 判定，build_apple_package 具备 try...finally 清理', () => {
  const sherpaJava = read('android/app/src/main/java/com/quizshell/app/SherpaTtsManager.java');
  assert.ok(sherpaJava.includes('private volatile Thread loadTicker = null;'));
  assert.ok(sherpaJava.includes('private final Object loadTickerLock = new Object();'));
  assert.ok(sherpaJava.includes('while (loadTickerRun && !released && !Thread.currentThread().isInterrupted())'));
  assert.ok(sherpaJava.includes('synchronized (loadTickerLock)'));

  const buildApple = read('tools/build_apple_package.py');
  assert.match(buildApple, /try:\s+os\.makedirs\(STAGE_SHARED[\s\S]+finally:\s+shutil\.rmtree\(STAGE_DIR,\s*ignore_errors=True\)/);
});
