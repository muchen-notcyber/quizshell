'use strict';
/**
 * 无 DOM 纯领域服务（QuizDomainServices）与 CSS 债务审计器（tools/audit_css_debt.js）回归测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

const plain = (v) => JSON.parse(JSON.stringify(v));

function loadDomainServicesStandalone() {
  const code = fs.readFileSync(path.join(ROOT, 'src', 'app', '05_domain_services.js'), 'utf8');
  const ctx = { console };
  vm.runInNewContext(code, ctx, { filename: '05_domain_services.js' });
  return ctx.QuizDomainServices || ctx.globalThis?.QuizDomainServices;
}

test('QuizDomainServices.studyPlan 可在零 DOM 环境独立运行', () => {
  const svc = loadDomainServicesStandalone();
  assert.ok(svc && svc.studyPlan, '应导出冻结的 studyPlan 服务');
  assert.equal(Object.isFrozen(svc), true);
  assert.equal(Object.isFrozen(svc.studyPlan), true);

  // validPlanDate
  assert.equal(svc.studyPlan.validPlanDate('2024-02-29'), true);
  assert.equal(svc.studyPlan.validPlanDate('2025-02-29'), false);
  assert.equal(svc.studyPlan.validPlanDate('2026-02-30'), false);
  assert.equal(svc.studyPlan.validPlanDate('0000-01-01'), false);
  assert.equal(svc.studyPlan.validPlanDate(20261226), false);

  // computeStudySpeed
  assert.deepEqual(plain(svc.studyPlan.computeStudySpeed({})), { count: 0, ms: 0 });
  assert.deepEqual(
    plain(svc.studyPlan.computeStudySpeed({
      q1: [
        { mode: 'practice', assistance: 'none', durationMs: 2000, answeredAt: 1 },
        { mode: 'practice', assistance: 'none', durationMs: 4000, answeredAt: 2 }
      ]
    })),
    { count: 2, ms: 0 }
  );
  const speed = svc.studyPlan.computeStudySpeed({
    q1: [
      { mode: 'practice', assistance: 'none', durationMs: 2000, answeredAt: 10 },
      { mode: 'practice', assistance: 'none', durationMs: 6000, answeredAt: 20 },
      { mode: 'practice', assistance: 'none', durationMs: 4000, answeredAt: 30 },
      { mode: 'practice', assistance: 'none', durationMs: 8000, answeredAt: 40 },
      { mode: 'exam', assistance: 'none', durationMs: 1000, answeredAt: 50 },
      { mode: 'practice', assistance: 'hint', durationMs: 1000, answeredAt: 60 },
      { mode: 'practice', assistance: 'none', durationMs: 500, answeredAt: 70 },
      { mode: 'practice', assistance: 'none', durationMs: 999999, answeredAt: 80 }
    ]
  });
  assert.deepEqual(plain(speed), { count: 4, ms: 5000 });

  // resolvePlanStage
  assert.equal(svc.studyPlan.resolvePlanStage('2026-12-26', { stage: 'weak' }, '2026-12-27'), 'weak');
  assert.equal(svc.studyPlan.resolvePlanStage('2026-12-26', { stage: 'auto', date: '2026-12-27' }, ''), 'short');
  assert.equal(svc.studyPlan.resolvePlanStage('2026-12-26', { stage: 'auto' }, '2026-12-30'), 'weak');
  assert.equal(svc.studyPlan.resolvePlanStage('2026-12-26', { stage: 'auto', date: '2027-02-01' }, ''), 'cover');

  // cleanPlanMeta
  const cleaned = svc.studyPlan.cleanPlanMeta(
    {
      reasons: { q1: ['due', 'bad', 'due', 'wrong'] },
      minutes: 15,
      stage: 'invalid'
    },
    ['q1', 'q2']
  );
  assert.deepEqual(plain(cleaned.reasons.q1), ['due', 'wrong']);
  assert.equal(cleaned.reasons.q2, undefined);
  assert.equal(cleaned.minutes, 15);
  assert.equal(cleaned.stage, 'cover');

  // splitQuota
  assert.deepEqual(plain(svc.studyPlan.splitQuota(7, [1, 1, 1])), [3, 2, 2]);
  assert.deepEqual(plain(svc.studyPlan.splitQuota(10, [0, 0, 0])), [0, 0, 0]);
  const quota = svc.studyPlan.splitQuota(11, [2, 3, 5]);
  assert.equal(quota.reduce((a, b) => a + b, 0), 11);
});

test('QuizDomainServices.backupMerge 可在零 DOM 环境独立运行', () => {
  const svc = loadDomainServicesStandalone();
  const bm = svc.backupMerge;
  assert.ok(bm && Object.isFrozen(bm), '应导出冻结的 backupMerge 服务');

  // buildBackupBankRemap
  const banks = [
    { id: 'local_1', name: '课程A', stableBankId: 'stable-a' },
    { id: 'local_2', name: '高等数学 20261031', shortName: '高数' }
  ];
  const res = bm.buildBackupBankRemap(
    {
      banks: {
        local_2: { name: '直接命中' },
        old_a: { name: '旧名称', stableBankId: 'stable-a' },
        diff_src: { name: '课程A', stableBankId: 'other-source' },
        ver_old: { name: '高等数学 20250101' }
      }
    },
    banks
  );
  assert.equal(res.direct, 1);
  assert.equal(res.remap.old_a, 'local_1');
  assert.equal(res.remap.diff_src, undefined);
  assert.equal(res.remap.ver_old, 'local_2');

  // mergeSingleAnswerRecord
  const merged = bm.mergeSingleAnswerRecord(
    { answered: true, selected: 'B', wrongCount: 2, updatedAt: 100, confidence: 'fuzzy', confidenceTime: 99 },
    { answered: false, selected: 'rp_mark', wrongCount: 5, updatedAt: 999 }
  );
  assert.equal(merged.selected, 'B');
  assert.equal(merged.wrongCount, 5);
  assert.equal('confidence' in merged, false);
  assert.equal('confidenceTime' in merged, false);

  const tieWinner = bm.mergeSingleAnswerRecord(
    { answered: true, selected: 'A', updatedAt: 500, attemptId: 'att_1' },
    { answered: true, selected: 'C', updatedAt: 500, attemptId: 'att_2' }
  );
  assert.equal(tieWinner.selected, 'C');
});

test('QuizDomainServices.examPaper 可在零 DOM 环境独立运行', () => {
  const svc = loadDomainServicesStandalone();
  const ep = svc.examPaper;
  assert.ok(ep && Object.isFrozen(ep), '应导出冻结的 examPaper 服务');

  const validQ = {
    type: 'multiple',
    options: [
      { key: 'A', text: '选项一' },
      { key: 'B', text: '选项二' },
      { key: 'C', text: '选项三' }
    ]
  };
  assert.equal(ep.isObjectiveQuestion(validQ, 'AC'), true);
  assert.equal(ep.isObjectiveQuestion(validQ, ''), false);
  assert.equal(ep.isObjectiveQuestion({ type: 'essay', options: validQ.options }, 'A'), false);
  assert.equal(ep.isObjectiveQuestion({ type: 'single', options: [{ key: 'A', text: ' ' }, { key: 'B', text: 'ok' }] }, 'A'), false);

  assert.equal(ep.cleanPaper(null, ['q1']), null);
  const paper = ep.cleanPaper(
    {
      id: 'p1',
      shape: 'shape-1',
      shuffle: true,
      estimate: 120,
      overlap: 150,
      marks: ['q1', 'q1', 'ghost'],
      keys: { q1: 'AB', q2: 'invalid!' },
      times: { q1: -5 },
      changes: { q1: ['A', 'bad'] }
    },
    ['q1', 'q2']
  );
  assert.equal(paper.estimate, null);
  assert.equal(paper.overlap, 100);
  assert.deepEqual(plain(paper.marks), ['q1']);
  assert.equal(paper.keys.q1, 'AB');
  assert.equal(paper.keys.q2, undefined);
  assert.equal(paper.times.q1, 0);
  assert.deepEqual(plain(paper.changes.q1), ['A', '']);
});

test('QuizDomainServices.fsrsPlanner 可在零 DOM 环境独立运行', () => {
  const svc = loadDomainServicesStandalone();
  const fp = svc.fsrsPlanner;
  assert.ok(fp && Object.isFrozen(fp), '应导出冻结的 fsrsPlanner 服务');

  const cleaned = fp.sanitizeBackupFsrs({
    q1: { state: 'review', stability: 99999, difficulty: -3, reps: 2.8, lapses: 'bad', due: 1000, lastReview: 500 },
    q2: { state: 'unknown' },
    bad: null
  });
  assert.equal(cleaned.q1.stability, 36500);
  assert.equal(cleaned.q1.difficulty, 0);
  assert.equal(cleaned.q1.reps, 2);
  assert.equal(cleaned.q1.lapses, 0);
  assert.equal(cleaned.q2.state, 'new');
  assert.equal(cleaned.bad, undefined);

  const planInput = fp.buildFsrsPlanInput({
    bank: { _lazyStub: false, questions: [{ id: 'q1' }, { id: 'q2' }] },
    totalQuestions: 2,
    answers: {
      q1: { answered: true, isCorrect: true },
      q2: { answered: true, isCorrect: false },
      deleted_q: { answered: true, isCorrect: true }
    },
    fsrsMap: {
      q1: { lastReview: 100, due: 150 },
      q2: { lastReview: 0, due: 50 },
      deleted_q: { lastReview: 100, due: 100 }
    },
    examDate: '2027-01-15',
    now: 200
  });
  assert.equal(planInput.answeredCount, 2);
  assert.equal(planInput.masteredCount, 1);
  assert.equal(planInput.wrongCount, 1);
  assert.equal(planInput.dueCount, 1);
  assert.equal(planInput.fsrsCards.length, 1);
  assert.equal(planInput.recentAccuracy, 0.5);

  const lazyInput = fp.buildFsrsPlanInput({
    bank: { _lazyStub: true, questions: [] },
    totalQuestions: 10,
    answers: { deleted_q: { answered: true, isCorrect: true } },
    fsrsMap: {},
    now: 200
  });
  assert.equal(lazyInput.answeredCount, 1);

  const fiveQs = [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }, { id: '5' }];
  const ans = {
    1: { answered: true, isCorrect: true },
    2: { answered: true, isCorrect: true },
    3: { answered: true, isCorrect: false }
  };
  assert.deepEqual(plain(fp.pickStealthExamCandidates(fiveQs.slice(0, 4), ans, '1')), []);
  assert.deepEqual(plain(fp.pickStealthExamCandidates(fiveQs, ans, '1').map((q) => q.id)), ['2']);
});

test('QuizApp 分片已薄壳化委托至 QuizDomainServices', () => {
  const planSrc = fs.readFileSync(path.join(ROOT, 'src', 'app', '72_study_plan.js'), 'utf8');
  const mergeSrc = fs.readFileSync(path.join(ROOT, 'src', 'app', '50_50_backup_import_merge.js'), 'utf8');
  const paperSrc = fs.readFileSync(path.join(ROOT, 'src', 'app', '61_exam_paper.js'), 'utf8');
  const fsrsSrc = fs.readFileSync(path.join(ROOT, 'src', 'app', '80_fsrs_exam_planner.js'), 'utf8');

  assert.ok(planSrc.includes('QuizDomainServices.studyPlan.validPlanDate'));
  assert.ok(planSrc.includes('QuizDomainServices.studyPlan.computeStudySpeed'));
  assert.ok(planSrc.includes('QuizDomainServices.studyPlan.resolvePlanStage'));
  assert.ok(planSrc.includes('QuizDomainServices.studyPlan.cleanPlanMeta'));
  assert.ok(planSrc.includes('QuizDomainServices.studyPlan.splitQuota'));

  assert.ok(mergeSrc.includes('QuizDomainServices.backupMerge.buildBackupBankRemap'));
  assert.ok(mergeSrc.includes('QuizDomainServices.backupMerge.mergeSingleAnswerRecord'));

  assert.ok(paperSrc.includes('QuizDomainServices.examPaper.isObjectiveQuestion'));
  assert.ok(paperSrc.includes('QuizDomainServices.examPaper.cleanPaper'));

  assert.ok(fsrsSrc.includes('QuizDomainServices.fsrsPlanner.sanitizeBackupFsrs'));
  assert.ok(fsrsSrc.includes('QuizDomainServices.fsrsPlanner.buildFsrsPlanInput'));
  assert.ok(fsrsSrc.includes('QuizDomainServices.fsrsPlanner.pickStealthExamCandidates'));
});

test('tools/audit_css_debt.js --json 输出完整只读统计报告', () => {
  const proc = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'audit_css_debt.js'), '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30000
  });
  assert.equal(proc.status, 0, proc.stderr || 'audit_css_debt.js 执行失败');
  const report = JSON.parse(proc.stdout);
  assert.ok(report.summary.styleShardCount > 0);
  const bytes = report.summary.styleBytes + report.summary.refineBytes;
  assert.equal(report.summary.totalBytes, bytes);
  assert.deepEqual(report.budgets, [614400, 460800].map(targetBytes => ({
    targetBytes, excessBytes: Math.max(0, bytes - targetBytes)
  })));
  assert.ok(report.summary.refineShardCount > 0);
  assert.ok(report.summary.totalBytes > 0);
  assert.ok(Array.isArray(report.largestShards) && report.largestShards.length > 0);
  assert.ok(Array.isArray(report.duplicateSelectors.top));
  assert.ok(Array.isArray(report.importantHotspots.top));
  assert.equal(typeof report.candidateUnusedClasses.count, 'number');
});

test('review isolates bank counts, legacy answers and causes without DOM', () => {
  const { review } = loadDomainServicesStandalone();
  const questions = [1, 2, 3, 4].map(id => ({ id }));
  const answers = { 1: { answered: true, isCorrect: false, cause: 'careless' } };
  const counts = Object.freeze({ 2: 2, 3: 5 });
  const run = filter => review.stats(questions, answers, { 3: 'concept' }, counts, filter);
  assert.deepEqual(plain(run().countStats), { all: 3, once: 1, twice: 1, multi: 1 });
  assert.equal(run('1').causeCounts.careless, 1);
  assert.equal(run('2').causeCounts.unassigned, 1);
  assert.equal(run('3+').causeCounts.concept, 1);
  assert.equal(review.difficulty({ question: '<b>12 + 13</b>' }).calc, true);
});
