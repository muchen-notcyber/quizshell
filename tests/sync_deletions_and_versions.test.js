'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');

function createApp(storage = new Map()) {
  const noop = () => {};
  const context = {
    console: { log: noop, warn: noop, error: noop },
    setTimeout: () => 1, clearTimeout: noop, setInterval: () => 1, clearInterval: noop,
    navigator: { userAgent: 'Test' },
    document: { readyState: 'loading', addEventListener: noop, getElementById: () => null },
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key), get length() { return storage.size; }, key: i => [...storage.keys()][i] },
    addEventListener: noop, removeEventListener: noop
  };
  context.window = context;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8'), context);
  const app = Object.create(context.QuizApp.prototype);
  app.currentBankId = 'bank';
  app.banks = [{ id: 'bank', name: '同步测试', questions: [{ id: 'q1' }, { id: 'q2' }], chapters: [] }];
  app.currentList = app.banks[0].questions; app.currentIndex = 0;
  for (const key of ['userAnswersMap', 'userFavoritesMap', 'wrongCountsMap', 'userCausesMap', 'userPlaylistsMap', 'userConfidenceMap', 'userFsrsMap', 'userNotesMap']) app[key] = { bank: {} };
  app.userPlaylistsMap.bank = []; app.userVocabList = []; app.dailyStatsMap = {};
  app.dom = { questionFavBtn: { classList: { toggle: noop } }, sheetFullscreenOverlay: { classList: { contains: () => false } } };
  for (const key of ['loadBankData', 'clearAutoAdvanceTimers', 'clearPendingSaveTimers', 'clearStealthState', 'applyScopeAndRender', 'renderBankDrawerContent', 'showToast', 'closeBackupImport', 'setBackupImportStatus', 'updateCompactProgress', 'updateDynamicDock', 'renderCurrentQuestion']) app[key] = noop;
  return { app, storage, context };
}
const plain = value => JSON.parse(JSON.stringify(value));
const payload = bank => ({ banks: { bank } });

test('恢复部分题库前保存其他题库尚未落盘的答题和收藏', () => {
  const { app, storage, context } = createApp();
  app.clearPendingSaveTimers = context.QuizApp.prototype.clearPendingSaveTimers;
  app.banks.push({ id: 'other', name: '另一题库', questions: [{ id: 'z' }] });
  app.userAnswersMap.other = { z: { answered: true, selected: 'A', isCorrect: true } };
  app.userFavoritesMap.other = { z: true };
  app.saveBankAnswers('other');
  app.saveBankFavorites('other');
  app.applyBackupPayload(payload({ answers: { q2: { answered: true, selected: 'B', isCorrect: false } } }), { mode: 'overwrite' });
  assert.equal(JSON.parse(storage.get('quiz_answers_v2_other')).z.selected, 'A');
  assert.equal(JSON.parse(storage.get('quiz_favorites_v2_other')).z, true);
  assert.equal(app.userAnswersMap.bank.q1, undefined);
  assert.equal(app.userAnswersMap.bank.q2.selected, 'B');
});

test('考试规划只统计当前题库仍存在的题目，保留未加载题库记录', () => {
  const { app, context } = createApp();
  context.FSRSEngine = { planExamStudy: input => input };
  app.userAnswersMap.bank = { q1: { answered: true, isCorrect: false }, removed: { answered: true, isCorrect: true } };
  app.userFsrsMap.bank = { q1: { lastReview: 1, due: 1 }, removed: { lastReview: 1, due: 1 } };
  const plan = app.computeBankFsrsPlan();
  assert.equal(plan.answeredCount, 1);
  assert.equal(plan.masteredCount, 0);
  assert.equal(plan.dueCount, 1);
  assert.equal(plan.fsrsCards.length, 1);
  app.banks[0]._lazyStub = true;
  app.banks[0].questions = [];
  app.banks[0].questionCount = 2;
  assert.equal(app.computeBankFsrsPlan().answeredCount, 2);
});

test('考试日期拒绝不存在的日历日期，并保留原有目标', () => {
  const { app } = createApp();
  app.examPlanConfig = { examDate: '2028-02-29', retention: 0.9 };
  app.renderStatsScreen = () => {};
  for (const date of ['2027-02-29', '2026-02-30', '2026-13-01', '0000-01-01']) {
    app.setExamPlanDate(date);
    assert.equal(app.examPlanConfig.examDate, '2028-02-29');
  }
  app.setExamPlanDate('2028-02-29');
  assert.equal(app.examPlanConfig.examDate, '2028-02-29');
});

test('取消收藏可跨备份/重启传播，旧设备不会恢复收藏，重新收藏可以覆盖删除', () => {
  const { app: phone, storage } = createApp();
  phone.toggleCurrentFavorite(); phone.flushSaveBankFavorites();
  const old = plain(phone.buildBackupPayload());
  phone.toggleCurrentFavorite(); phone.flushSaveBankFavorites();
  const deleted = plain(phone.buildBackupPayload());
  const { app: tablet } = createApp();
  tablet.applyBackupPayload(old, { mode: 'overwrite' });
  tablet.applyBackupPayload(deleted, { mode: 'merge' });
  assert.equal(tablet.userFavoritesMap.bank.q1, undefined);
  tablet.applyBackupPayload(old, { mode: 'merge' });
  assert.equal(tablet.userFavoritesMap.bank.q1, undefined);
  const { app: restarted } = createApp(storage);
  restarted.applyBackupPayload(old, { mode: 'merge' });
  assert.equal(restarted.userFavoritesMap.bank.q1, undefined, '重启后仍能读取删除记录');
  tablet.toggleCurrentFavorite(); tablet.flushSaveBankFavorites();
  phone.applyBackupPayload(plain(tablet.buildBackupPayload()), { mode: 'merge' });
  assert.equal(phone.userFavoritesMap.bank.q1, true);
});

test('删除笔记覆盖旧设备，重新编辑的笔记不会拼入删除前内容', () => {
  const { app: phone } = createApp();
  phone.saveNoteFromInline('q1', '旧笔记');
  const old = plain(phone.buildBackupPayload());
  phone.saveNoteFromInline('q1', '');
  const deleted = plain(phone.buildBackupPayload());
  const { app: tablet } = createApp();
  tablet.applyBackupPayload(old, { mode: 'merge' });
  tablet.applyBackupPayload(deleted, { mode: 'merge' });
  tablet.applyBackupPayload(old, { mode: 'merge' });
  assert.equal(tablet.userNotesMap.bank.q1, undefined);
  tablet.saveNoteFromInline('q1', '重新记录');
  phone.applyBackupPayload(plain(tablet.buildBackupPayload()), { mode: 'merge' });
  assert.equal(phone.userNotesMap.bank.q1.text, '重新记录');
  assert.equal(phone.userNotesMap.bank.q1.versions, undefined);
  phone.applyBackupPayload(old, { mode: 'merge' });
  assert.equal(phone.userNotesMap.bank.q1.text, '重新记录', '重新创建后，历史备份也不能带回删除前正文');
  assert.equal(phone.userNotesMap.bank.q1.versions, undefined);
  tablet.applyBackupPayload(plain(phone.buildBackupPayload()), { mode: 'merge' });
  tablet.applyBackupPayload(old, { mode: 'merge' });
  assert.equal(tablet.userNotesMap.bank.q1.text, '重新记录', '删除时间随重新创建后的备份继续传递');
});

test('旧格式备份兼容；无时间笔记不能伪装成新编辑；相同时间删除优先且双向收敛', () => {
  const { app } = createApp();
  const legacy = { favorites: { q1: true }, notes: { q1: { text: '旧格式笔记' } } };
  const deleted = { syncMeta: { favorites: { q1: { updatedAt: 10, deleted: true } }, notes: { q1: { updatedAt: 10, deleted: true } } } };
  const result = app.mergeBankSyncRecords(legacy, deleted);
  assert.deepEqual(plain(result), plain(app.mergeBankSyncRecords(deleted, legacy)));
  assert.equal(result.favorites.q1, undefined); assert.equal(result.notes.q1, undefined);
  const tied = { favorites: { q1: true }, syncMeta: { favorites: { q1: { updatedAt: 10, deleted: false } } } };
  assert.equal(app.mergeBankSyncRecords(tied, deleted).favorites.q1, undefined);
  assert.equal(app.mergeBankSyncRecords({}, legacy).favorites.q1, true);
});

test('不同笔记保留独立版本，多次互传幂等，选择并保存版本后不再自动拼回旧正文', () => {
  const { app } = createApp();
  const first = { notes: { q1: { text: '手机理解', updatedAt: 100 } } };
  const second = { notes: { q1: { text: '平板补充', updatedAt: 200 } } };
  let merged = app.mergeBankSyncRecords(first, second);
  assert.deepEqual(plain(merged), plain(app.mergeBankSyncRecords(second, first)));
  assert.equal(merged.notes.q1.versions.length, 2);
  assert(merged.notes.q1.text.includes('手机理解') && merged.notes.q1.text.includes('平板补充'));
  for (let i = 0; i < 5; i++) merged = app.mergeBankSyncRecords(merged, i % 2 ? first : second);
  assert.equal(merged.notes.q1.versions.length, 2);
  app.applyBackupPayload(payload(merged), { mode: 'merge' });
  app.saveNoteFromInline('q1', '手机理解');
  app.applyBackupPayload(payload(second), { mode: 'merge' });
  assert.equal(app.userNotesMap.bank.q1.text, '手机理解');
  assert(app.userNotesMap.bank.q1.versions.some(v => v.text === '平板补充'));
});

test('覆盖导入替换旧删除记录，按题库隔离，名称重映射保留删除信息', () => {
  const { app } = createApp();
  app.recordSyncMutation('favorites', 'q1', true);
  app.applyBackupPayload(payload({ favorites: { q1: true } }), { mode: 'overwrite' });
  assert.equal(app.userFavoritesMap.bank.q1, true);
  assert.equal(app.getBankSyncMeta().favorites.q1, undefined);
  app.recordSyncMutation('favorites', 'q1', true, 'other');
  assert.equal(app.getBankSyncMeta().favorites.q1, undefined);
  const p = { banks: { old: { syncMeta: { favorites: { q1: { updatedAt: 5, deleted: true } } } }, bank: { favorites: { q1: true } } } };
  app.applyBackupBankRemap(p, { old: 'bank' });
  assert.equal(p.banks.bank.favorites.q1, undefined);
  assert.equal(p.banks.bank.syncMeta.favorites.q1.deleted, true);
});

test('两个设备同时选择不同笔记版本时仍双向收敛并保留冲突', () => {
  const { app } = createApp();
  const a = { notes: { q1: { text: '甲版本', updatedAt: 200, resolvedAt: 200 } } };
  const b = { notes: { q1: { text: '乙版本', updatedAt: 200, resolvedAt: 200 } } };
  const merged = app.mergeBankSyncRecords(a, b);
  assert.deepEqual(plain(merged), plain(app.mergeBankSyncRecords(b, a)));
  assert.equal(merged.notes.q1.versions.length, 2);
  assert(merged.notes.q1.text.includes('甲版本') && merged.notes.q1.text.includes('乙版本'));
});

test('冷启动及延迟存储预加载均不会恢复已删除笔记', () => {
  const { app, storage, context } = createApp();
  app.userNotesMap.bank = { q1: { text: '落后于删除的存储快照', updatedAt: 1 } };
  app.recordSyncMutation('notes', 'q1', true);
  // Simulate an old IDB value arriving after bootstrap's preload timeout.
  context.ShellUserStore = { getSync: key => key === 'notes:bank' ? { q1: { text: '延迟到达的旧快照', updatedAt: 1 } } : null };
  app.loadUserVocab = () => [];
  app.onUserStorePreloaded();
  assert.equal(app.userNotesMap.bank.q1, undefined);
  storage.set('quiz_notes_v1_bank', JSON.stringify({ q1: { text: '重启时的旧快照', updatedAt: 1 } }));
  const { app: restarted } = createApp(storage);
  delete restarted.loadBankData; // Exercise the actual cold-start hydration path.
  restarted.loadBankData('bank', { force: true });
  assert.equal(restarted.userNotesMap.bank.q1, undefined);
});

test('旧备份中任意形状的 dailyGoalToday 静默跳过，不影响作答与每日打卡目标', () => {
  const shapes = [null, 'broken', 42, [], {date:'2026-12-21', questionIds:['q1'], completedIds:['q1']}, {questionIds:42, completedIds:'broken'}];
  for (const mode of ['overwrite', 'merge']) for (const legacy of shapes) {
    const { app, storage, context } = createApp();
    app.dailyGoal = 30;
    app.banks[0].stableBankId = 'stable';
    context.ShellImporter = { translateBackup(bank, records) {
      assert.equal(Object.hasOwn(records, 'dailyGoalToday'), false, '换版前已忽略旧字段');
      return records;
    } };
    const raw = { settings:{dailyGoal:50}, banks:{bank:{
      dailyGoalToday: legacy, answers:{q1:{answered:true,selected:'A',isCorrect:true}}
    }} };
    const before = JSON.stringify(raw);
    assert.doesNotThrow(() => app.applyBackupPayload(raw, {mode}));
    assert.equal(JSON.stringify(raw), before, '不修改传入的旧备份');
    assert.equal(app.userAnswersMap.bank.q1.selected, 'A');
    const exported = app.buildBackupPayload();
    assert.equal(Object.hasOwn(exported.banks.bank, 'dailyGoalToday'), false);
    assert.equal(exported.settings.dailyGoal, 50);
    assert.equal([...storage.keys()].some(key => key.startsWith('quiz_daily_goal_v1_')), false);
  }
});

test('历史本地任务不被重新导出，统计目标仍可调整并保存', () => {
  const { app, storage } = createApp();
  storage.set('quiz_daily_goal_v1_bank_2026-12-21', '{broken');
  app.dailyGoal = 30;
  app.renderStatsScreen = () => {};
  app.adjustDailyGoal(10);
  assert.equal(app.dailyGoal, 40);
  assert.equal(storage.get('quiz_daily_goal_v1'), '40');
  assert.equal(app.loadDailyGoal(), 40);
  assert.equal(Object.hasOwn(app.buildBackupPayload().banks.bank, 'dailyGoalToday'), false);
  assert.equal(storage.get('quiz_daily_goal_v1_bank_2026-12-21'), '{broken');
});
