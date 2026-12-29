// tests/four_platform_capsule_and_release_audit.test.js
// 安卓 / 苹果 / 平板 / Windows 四端胶囊防溢出、iPadOS 判定与发版缓存专项回归测试
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function readRoot(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
}

/**
 * 构造轻量沙箱运行 app.js，用于验证不同设备 UA / 触控点下的环境判定。
 * @param {{userAgent: string, maxTouchPoints?: number, matchMediaMatches?: boolean}} env
 * @returns {{app: object}}
 */
function createEnvSandbox(env) {
  const store = new Map();
  const makeEl = () => ({
    style: { setProperty() {} },
    classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
    getAttribute: () => null,
    setAttribute() {},
    addEventListener() {}
  });
  const ctx = {
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    navigator: {
      userAgent: env.userAgent,
      maxTouchPoints: env.maxTouchPoints || 0
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    document: {
      readyState: 'loading',
      documentElement: makeEl(),
      body: makeEl(),
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {}
    },
    matchMedia: () => ({ matches: Boolean(env.matchMediaMatches) }),
    addEventListener: () => {},
    removeEventListener: () => {},
    window: null,
    __SHELL_BOOTSTRAP_MANAGED: true
  };
  ctx.window = ctx;
  const appCode = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  vm.runInNewContext(appCode, ctx, { filename: 'app.js' });
  const app = Object.create(ctx.QuizApp.prototype);
  return { app };
}

test('1. style.css 四端胶囊、导出按钮、Toast、极速栏与嵌套徽标防溢出回归', () => {
  const styleCss = readRoot('style.css');

  // 1) 必读确认徽标防折行
  const badgeBlock = styleCss.match(/\.notice-count-badge \.badge-tag\s*\{[\s\S]*?\}/);
  assert.ok(badgeBlock, '应存在 .notice-count-badge .badge-tag 样式块');
  assert.match(badgeBlock[0], /white-space:\s*nowrap\s*[;}]/, '.badge-tag 必须禁止折行');
  assert.match(badgeBlock[0], /flex-shrink:\s*0\s*[;}]/, '.badge-tag 必须设置 flex-shrink: 0');

  // 2) Toast 宽度自适应，防止窄屏下被压成半屏宽并异常换行
  const toastBlock = styleCss.match(/\.app-toast\s*\{[\s\S]*?\}/);
  assert.ok(toastBlock, '应存在 .app-toast 样式块');
  assert.match(toastBlock[0], /width:\s*max-content\s*[;}]/, '.app-toast 必须设置 width: max-content');
  assert.match(toastBlock[0], /box-sizing:\s*border-box\s*[;}]/, '.app-toast 必须设置 box-sizing: border-box');

  // 3) 备份导出按钮防挤压折行与紧贴高度
  assert.match(
    styleCss,
    /\.backup-actions \.modal-cancel-btn\s*\{\s*flex:\s*1 1 130px;\s*white-space:\s*nowrap\s*[;}]/,
    '.backup-actions .modal-cancel-btn 必须设置 min-basis 130px 与 white-space: nowrap'
  );
  const cancelBlock = styleCss.match(/\.modal-cancel-btn\s*\{[\s\S]*?\}/);
  assert.ok(cancelBlock && /height:\s*auto\s*[;}]/.test(cancelBlock[0]) && /padding:\s*8px 12px\s*[;}]/.test(cancelBlock[0]));

  assert.ok(!styleCss.includes('.speed-run-hud'), '已下线连刷浮层不保留样式');

  // 5) 桌面端布局切换胶囊自适应高度与内边距
  const desktopBtnBlock = styleCss.match(/\.desktop-layout-btn\s*\{[\s\S]*?\}/);
  assert.ok(desktopBtnBlock, '应存在 .desktop-layout-btn 样式块');
  assert.match(desktopBtnBlock[0], /height:\s*auto\s*!important/);
  assert.match(desktopBtnBlock[0], /padding:\s*5px 11px\s*!important/);

  // 6) 嵌套数字徽标放大内边距消除 22px 特大字贴边，同时保留平板测试断言的 min-height: 18px
  const numericBadge = styleCss.match(/\.vocab-pill-badge,[^{}]+\.stats-trend-dot\s*\{([^}]+)\}/);
  assert.ok(numericBadge, '嵌套数字徽标使用同一套弹性尺寸');
  assert.match(numericBadge[1], /height:\s*auto\s*(?:;|$)/);
  assert.match(numericBadge[1], /min-height:\s*18px\s*(?:;|$)/);
  assert.match(numericBadge[1], /padding:\s*3px 7px\s*(?:;|$)/);

  // 7) 新增更新中心 / FSRS / 跨科搜索胶囊纳入统一弹性基座，手写按钮宽度自适应
  for (const cls of ['.badge-tag', '.au-ver-pill', '.au-plat-pill', '.au-new-badge', '.fsrs-btn-sm', '.sheet-search-bank-badge', '.lan-sync-tab', '.backup-mode-btn']) {
    const escaped = cls.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(styleCss, new RegExp(escaped + '\\s*[,{]'), '弹性胶囊基座缺少: ' + cls);
  }
});

test('2. ui_refine.css 手机窄屏题头胶囊与交互控件恢复垂直内边距与行高', () => {
  const uiRefineCss = readRoot('ui_refine.css');
  assert.strictEqual(/padding:\s*0 6\.5px\s*!important/.test(uiRefineCss), false, '英语题库窄屏 .zen-tool-btn 不应将上下 padding 设为 0');
  assert.strictEqual(/padding:\s*0 7px\s*!important/.test(uiRefineCss), false, '≤390px .zen-tool-btn 不应将上下 padding 设为 0');
  assert.match(uiRefineCss, /\.question-header-zen \.zen-tool-btn\s*\{[^}]*padding:\s*3px 8px;[^}]*line-height:\s*1\.25\s*[;}]/);
  assert.match(uiRefineCss, /padding:\s*3px 7px\s*!important/);
  assert.match(uiRefineCss, /padding:\s*2px 7px\s*[;}]/);
});

test('3. iPadOS 13+ Safari 桌面 UA（Macintosh + maxTouchPoints > 1）不误判为电脑端', () => {
  const ipadEnv = createEnvSandbox({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    maxTouchPoints: 5,
    matchMediaMatches: false
  });
  assert.strictEqual(ipadEnv.app.isDesktopShortcutEnv(), false, 'iPadOS Safari 应判定为触控平板而非电脑端');

  const macEnv = createEnvSandbox({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    maxTouchPoints: 0,
    matchMediaMatches: false
  });
  assert.strictEqual(macEnv.app.isDesktopShortcutEnv(), true, '普通 macOS 桌面浏览器仍应判定为电脑端');

  const winEnv = createEnvSandbox({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
    maxTouchPoints: 0,
    matchMediaMatches: false
  });
  assert.strictEqual(winEnv.app.isDesktopShortcutEnv(), true, 'Windows 桌面浏览器应判定为电脑端');
});

test('4. sw.js Service Worker 缓存版本号不回退至旧的离线缓存', () => {
  const swText = readRoot('sw.js');
  const version = swText.match(/const CACHE_NAME = 'quizshell-v(\d+)\.(\d+)\.(\d+)';/);
  assert.ok(version, 'sw.js 应使用带版本的缓存名称');
  const [, major, minor, patch] = version.map(Number);
  assert.ok(major > 1 || (major === 1 && (minor > 0 || patch >= 25)), 'sw.js CACHE_NAME 必须保留更新后的缓存版本');
});
