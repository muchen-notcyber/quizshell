'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

function dialogs() {
  const names = new Set();
  const modal = { classList: { add: name => names.add(name), remove: name => names.delete(name) } };
  const notices = [];
  const ctx = vm.createContext({ Promise, window: {} });
  const UI = vm.runInContext('class UI {' + read('src/app/30_30_scope_shuffle_translation.js') + '}; UI', ctx);
  const app = new UI();
  app.dom = { confirmModal: modal, confirmTitle: {}, confirmMessage: {}, confirmBtnOk: {} };
  app.escapeHtml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  app.showToast = text => notices.push(text);
  return { app, names, notices };
}

test('启动前存储配额告警延后到自定义确认框就绪，重复失败只提示一次', () => {
  const ctx = vm.createContext({
    window: { addEventListener() {} }, document: {},
    console: { warn() {} },
    localStorage: { setItem() { const error = new Error('quota'); error.name = 'QuotaExceededError'; throw error; } }
  });
  vm.runInContext(read('src/app/00_prelude_eventbus.js') + '\nglobalThis.storage = safeStorage;', ctx);
  const storage = ctx.storage;
  assert.equal(storage.set('progress', 'value'), false);
  assert.equal(storage._quotaNoticePending, true);
  let count = 0, exported = false, options;
  const app = { dom: { confirmModal: {} }, showConfirm(value) { count++; options = value; }, openBackupExport() { exported = true; } };
  storage.notifyQuota(app);
  assert.equal(storage._quotaNoticePending, false);
  assert.equal(count, 1);
  options.onConfirm();
  assert.equal(exported, true);
  storage.set('progress', 'second');
  storage.notifyQuota(app);
  assert.equal(count, 1);
});

test('自定义确认框：取消、替换与肯定结果独立结算，等待中不执行操作', async () => {
  const { app, names } = dialogs();
  let executed = 0;
  const first = app.showConfirm({ title: '删除', message: '<img>\n确认？', onConfirm: () => executed++ });
  assert(names.has('open'));
  assert.equal(executed, 0);
  assert.equal(app.dom.confirmMessage.innerHTML, '&lt;img&gt;<br>确认？');
  app.closeConfirmModal();
  assert.equal(await first, false);
  assert.equal(executed, 0);
  const replaced = app.showConfirm({ title: '旧请求' });
  const current = app.showConfirm({ title: '新请求' });
  assert.equal(await replaced, false);
  app.closeConfirmModal(true);
  assert.equal(await current, true);
  assert.equal(app._confirmResolve, null);
  assert(!names.has('open'));
});

test('缺少确认浮层时取消操作并提示，不回退原生确认或自动批准', async () => {
  const { app, notices } = dialogs();
  app.dom.confirmModal = null;
  let executed = 0;
  assert.equal(await app.showConfirm({ onConfirm: () => executed++ }), false);
  assert.equal(executed, 0);
  assert.equal(notices.length, 1);
});

test('运行时入口与发布清单没有已下线模块，三页签恢复数据入口，保留设置与轨迹', () => {
  const html = read('index.html');
  assert(!fs.existsSync(path.join(root, 'ink_plus.js')));
  for (const id of ['ink-canvas', 'ink-toolbar', 'question-ink-btn', 'speed-run-hud', 'toggle-speed-run-btn']) {
    assert(!html.includes('id="' + id + '"'), id);
  }
  for (const name of ['sw.js', 'tools/source_manifest.js', 'tools/vmp_shield.js', 'build_installer_exe.py', 'tools/build_haida_special_edition.py']) {
    assert(!read(name).includes('ink_plus.js'), name);
  }
  const tabs = read('src/ui_refine/40_10_abyss_today_lobby_tabs.js');
  assert.deepEqual([...tabs.matchAll(/data-abyss-tab="(\w+)"/g)].map(m => m[1]), ['today', 'lobby', 'data']);
  assert(tabs.includes('id="abyss-mine-settings"'));
  assert(tabs.includes("tabName === 'mine' || tabName === 'data'"));
  assert(read('src/ui_refine/40_20_abyss_mine_home_shell.js').includes('function renderAbyssDataTab('));
  assert(!html.includes('id="settings-study-history"'));
  assert(html.includes('id="settings-act-recovery"'));
  assert(read('src/app/20_20_bind_sync_events.js').includes('this.openRecoveryHub()'));
  assert(!html.includes('我的 → 数据与恢复'));
  assert(!read('src/app/60_10_stats_screen.js').includes('data-stats-open-study-history'));
  for (const name of fs.readdirSync(path.join(root, 'src/app'))) {
    const code = read('src/app/' + name).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    assert(!/\b(?:alert|confirm)\s*\(/.test(code), name);
  }
});
