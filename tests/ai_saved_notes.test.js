'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');
function load() {
  const sb = { window: null, console, setTimeout, clearTimeout,
    document: { getElementById: () => null, querySelectorAll: () => [] } };
  sb.window = sb;
  for (const name of ['ai_notes.js', 'ai_ui.js']) vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'ai', name), 'utf8'), sb);
  return sb;
}

test('旧 AI 笔记和手写备注按模块展示，公式与原文保持不变', () => {
  const sb = load();
  const text = '我的手写备注 $$a+b$$ $1\n\n—— AI 精讲题眼 · 12月5日 ——\n【核心考点】压差\n【解题题眼】入口压力、出口压力\n【考点剖析】比较两端压力\n\n【解题思考】压力差推动流动。\n—— AI 笔记结束 ——\n下次复习再看这一题';
  const groups = sb.AINotes.parse(text);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].kind, 'manual');
  assert.equal(groups[2].text, '下次复习再看这一题');
  const html = sb.AINotes.render(text);
  assert.ok(html.includes('ainote-card') && html.includes('ainote-clues') && html.includes('判断过程'));
  assert.ok(html.includes('$$a+b$$ $1') && html.includes('下次复习再看这一题'));
  assert.equal(sb.AINotes.parse(text)[1].blocks[0].text, '压差');
});

test('结论、步骤、选项对比和易错点展示为不同的复习模块', () => {
  const sb = load();
  const html = sb.AINotes.render('【核心结论】存在压差\n\n【同类题判断步骤】\n1. 找两侧压力\n2. 比较高低\n\n【选项辨析】\nA · 正确：存在推动作用\nB · 错误：条件不足\n\n【避坑提醒】\n不要只看单侧压力');
  assert.ok(html.includes('ainote-summary') && html.includes('<ol class="ainote-steps">') && html.includes('<table class="ainote-options">'));
  assert.ok(html.includes('scope="row">A') && html.includes('存在推动作用') && html.includes('ainote-pitfalls'));
  assert.equal((html.match(/<li>/g) || []).length, 3);
});

test('保存的模型文本和手写文本都不能注入 HTML', () => {
  const sb = load();
  for (const input of ['<img src=x onerror=alert(1)>', '【核心结论】<script>alert(1)</script>\n【具体例子】**重点** <svg onload=alert(2)>']) {
    const html = sb.AINotes.render(input);
    assert.ok(!html.includes('<img') && !html.includes('<script') && !html.includes('<svg'));
    assert.ok(html.includes('&lt;'));
  }
  assert.ok(sb.AINotes.render('【白话理解】**压差**推动流动').includes('<strong>压差</strong>'));
  assert.ok(sb.AINotes.render('—— AI 笔记结束 ——').includes('—— AI 笔记结束 ——'));
});

function storageFixture(text) {
  const sb = load();
  const versions = [{ text: '另一设备的版本', updatedAt: 10 }];
  const notes = { q1: { text, versions, updatedAt: 20, customField: '保留' } };
  const mutations = [];
  let flushes = 0;
  sb.app = { currentBankId: 'b1', userNotesMap: { b1: notes }, getCurrentBankNotes: () => notes,
    recordSyncMutation: (...args) => { mutations.push(args); return 30; },
    flushSaveBankNotes: () => { flushes++; }, showToast() {} };
  return { sb, notes, versions, mutations, flushes: () => flushes, ctx: { bankId: 'b1', questionId: 'q1' } };
}

test('保存 AI 卡片保留长手写笔记和同步版本，并标记目标库变更', () => {
  const manual = '我自己记录的内容'.repeat(900);
  const f = storageFixture(manual);
  assert.equal(f.sb.AIUI.commitNoteToApp('【核心结论】压差推动流动', { ctx: f.ctx }), true);
  assert.ok(f.notes.q1.text.startsWith(manual));
  assert.ok(f.notes.q1.text.length > 5000);
  assert.equal(f.notes.q1.versions, f.versions);
  assert.equal(f.notes.q1.customField, '保留');
  assert.deepEqual(f.mutations, [['notes', 'q1', false, 'b1']]);
  assert.equal(f.flushes(), 1);
});

test('重复保存完整替换当天 AI 段落，保留其前后手写内容', () => {
  const now = new Date(); const day = `${now.getMonth() + 1}月${now.getDate()}日`;
  const old = `手写开头\n\n—— AI 精讲题眼 · ${day} ——\n【核心结论】旧结论\n\n【解题思考】旧推导\n—— AI 笔记结束 ——\n手写结尾`;
  const f = storageFixture(old);
  assert.equal(f.sb.AIUI.commitNoteToApp('【核心结论】新结论 $$a+b$$ $1 $&', { ctx: f.ctx }), true);
  assert.ok(f.notes.q1.text.startsWith('手写开头') && f.notes.q1.text.endsWith('手写结尾'));
  assert.ok(!f.notes.q1.text.includes('旧结论') && !f.notes.q1.text.includes('旧推导'));
  assert.ok(f.notes.q1.text.includes('$$a+b$$ $1 $&'));
  assert.equal((f.notes.q1.text.match(/AI 精讲题眼/g) || []).length, 1);
});

test('容量不足时拒绝保存，不截断旧笔记、不产生同步变更', () => {
  const text = '旧'.repeat(19990);
  const f = storageFixture(text);
  const previous = f.notes.q1;
  assert.equal(f.sb.AIUI.commitNoteToApp('【核心结论】这是新增的完整讲解', { ctx: f.ctx }), false);
  assert.equal(f.notes.q1, previous);
  assert.equal(f.notes.q1.text, text);
  assert.equal(f.mutations.length, 0);
  assert.equal(f.flushes(), 0);
});

test('AI 卡片去除冗杂头部并突出「AI 解析」标识', () => {
  const sb = load();
  const withSummary = sb.AINotes.render('—— AI 速览题眼 · 12月21日 ——\n【核心结论】选 A。\n—— AI 笔记结束 ——');
  assert.ok(!withSummary.includes('ainote-card-meta'));
  assert.ok(!withSummary.includes('AI 复习卡片'));
  assert.ok(!withSummary.includes('12月21日'));
  assert.ok(withSummary.includes('<h4>AI 解析</h4>'));

  const withoutSummary = sb.AINotes.render('—— AI 精讲题眼 · 12月21日 ——\n【解题思考】压力差推动流动。\n—— AI 笔记结束 ——');
  assert.ok(!withoutSummary.includes('ainote-card-meta'));
  assert.ok(withoutSummary.includes('<div class="ainote-card-badge">AI 解析</div>'));
});

test('保存 AI 卡片默认只勾选主要信息，其余扩展项按需勾选', () => {
  const sb = load();
  const comps = sb.AIUI.extractNoteComponents({
    ctx: { answered: true, external: false },
    json: {
      summary: '选 A。',
      plainExplanation: '白话解释内容',
      examPoint: { tag: '压力控制', why: '看清工况', clues: ['突然制动'] },
      correctReason: '因为回油压力升高，需要溢流限压。',
      workedExample: '举例内容',
      nextTime: ['先看工况'],
      optionAnalysis: [{ key: 'A', verdict: 'correct', reason: '符合' }],
      pitfalls: ['别和换向阀混淆'],
      mnemonic: '制动用溢流'
    }
  });
  const checkedIds = Array.from(comps.filter(c => c.checked).map(c => c.id));
  assert.equal(JSON.stringify(checkedIds), JSON.stringify(['summary', 'reason', 'pitfall']));
  const uncheckedIds = comps.filter(c => !c.checked).map(c => c.id);
  assert.ok(uncheckedIds.includes('plainExplanation'));
  assert.ok(uncheckedIds.includes('ep'));
  assert.ok(uncheckedIds.includes('workedExample'));
  assert.ok(uncheckedIds.includes('nextTime'));
  assert.ok(uncheckedIds.includes('options'));
  assert.ok(uncheckedIds.includes('mnemonic'));

  // 兜底：当只有次要字段时至少勾选第一项
  const fallbackComps = sb.AIUI.extractNoteComponents({
    ctx: { answered: true, external: false },
    json: { plainExplanation: '仅有白话解释', mnemonic: '口诀' }
  });
  assert.equal(JSON.stringify(Array.from(fallbackComps.filter(c => c.checked).map(c => c.id))), JSON.stringify(['plainExplanation']));
});

test('attachEntry 优先将「问 AI」挂到顶部 #analysis-ai-entry-slot', () => {
  const appended = [];
  const topSlot = { appendChild: el => appended.push(el) };
  const panel = {
    querySelector: sel => (sel === '#analysis-ai-entry-slot' ? topSlot : null),
    querySelectorAll: () => []
  };
  const section = {
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const container = {
    closest: sel => (sel === '.analysis-panel' ? panel : (sel === '.analysis-content' ? section : null)),
    querySelector: () => null,
    querySelectorAll: () => [],
    insertBefore: () => { throw new Error('不应插入底部解析栏'); }
  };
  const sb = {
    window: null, console, setTimeout, clearTimeout,
    document: {
      getElementById: () => null,
      querySelectorAll: () => [],
      createElement: tag => ({
        tagName: tag.toUpperCase(),
        className: '',
        type: '',
        hidden: false,
        title: '',
        innerHTML: '',
        children: [],
        appendChild(c) { this.children.push(c); },
        addEventListener() {}
      })
    },
    AIAssistant: { configured: () => true, usageToday: () => 0, cfg: { dailyLimit: 50 }, onEntryClick() {} }
  };
  sb.window = sb;
  for (const name of ['ai_notes.js', 'ai_ui.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'ai', name), 'utf8'), sb);
  }
  sb.AIUI.attachEntry({ id: 'q1' }, container);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].className, 'ai-entry-row');
});

test('背题模式下 setAnalysisCollapsed 可正常收起与展开', () => {
  const navSrc = fs.readFileSync(path.join(ROOT, 'src/app/22_practice_navigation.js'), 'utf8');
  const start = navSrc.indexOf('  setAnalysisCollapsed(collapsed) {');
  const end = navSrc.indexOf('  toggleAnalysisCollapsed() {', start);
  assert.ok(start !== -1 && end !== -1);
  const methodSrc = navSrc.slice(start, end).trimEnd() + ',\n  toggleAnalysisCollapsed() { this.setAnalysisCollapsed(!this._analysisCollapsed); }';
  const classes = new Set();
  const attrs = {};
  const toggleText = { textContent: '收起' };
  const toggleBtn = {
    querySelector: sel => (sel === '.toggle-text' ? toggleText : null),
    setAttribute: (k, v) => { attrs[k] = v; }
  };
  const reveal = { inert: false };
  const content = {
    querySelector: sel => sel === '.practice-analysis-reveal' ? reveal : null,
    classList: {
      add: c => classes.add(c),
      remove: c => classes.delete(c)
    }
  };
  const obj = {
    isReciteMode: true,
    _analysisCollapsed: false,
    dom: { analysisContent: content, analysisCollapseToggle: toggleBtn }
  };
  const fn = new Function(`return ({ ${methodSrc} });`)();
  Object.assign(obj, fn);
  obj.toggleAnalysisCollapsed();
  assert.equal(obj._analysisCollapsed, true);
  assert.ok(classes.has('collapsed'));
  assert.equal(attrs['aria-expanded'], 'false');
  assert.equal(toggleText.textContent, '展开');
  assert.equal(reveal.inert, true, '折叠内容不可聚焦');
  obj.toggleAnalysisCollapsed();
  assert.equal(obj._analysisCollapsed, false);
  assert.ok(!classes.has('collapsed'));
  assert.equal(attrs['aria-expanded'], 'true');
  assert.equal(toggleText.textContent, '收起');
  assert.equal(reveal.inert, false, '展开后恢复操作');
});
