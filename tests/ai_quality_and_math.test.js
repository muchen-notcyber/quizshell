'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadEnv(files) {
  const sb = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
    document: { getElementById: () => null, querySelectorAll: () => [] }
  };
  sb.window = sb;
  for (const rel of files) {
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), sb, { filename: rel });
  }
  return sb;
}

test('提示词契约：升级版本、反复述、全选项辨析、计算原理与 LaTeX 规范', () => {
  const sb = loadEnv(['ai/ai_prompts.js']);
  assert.equal(sb.AIPrompts.VERSION, '2026-12-27-deep-math');

  const stdSys = sb.AIPrompts.systemPrompt('standard', true);
  assert.ok(stdSys.includes('禁止') && stdSys.includes('复述'));
  assert.ok(stdSys.includes('全部选项（一个不漏）'));
  assert.ok(stdSys.includes('底层原理') && stdSys.includes('通用解题方法'));
  assert.ok(stdSys.includes('LaTeX') && stdSys.includes('\\\\frac'));
  assert.ok(stdSys.includes('题干线索 → 原理或因果 → 本题判断'));
  assert.ok(stdSys.includes('"principle"'));
  assert.ok(stdSys.indexOf('"summary"') < stdSys.indexOf('"examPoint"'));

  const deepSys = sb.AIPrompts.systemPrompt('deep', true);
  assert.ok(deepSys.includes('"principle"'));
  assert.ok(deepSys.includes('标准公式'));

  const guideSys = sb.AIPrompts.systemPrompt('standard', false);
  assert.ok(!guideSys.includes('正确答案为什么对'));
  assert.ok(!guideSys.includes('"correctReason"'));
  assert.ok(!guideSys.includes('"workedExample"'));
  assert.ok(!guideSys.includes('"principle"'));

  const user = sb.AIPrompts.userPrompt({
    bankId: 'b1',
    bankName: '测试库',
    type: 'single',
    stem: '求功率是多少？',
    options: [
      { key: 'A', text: '10 kW' },
      { key: 'B', text: '20 kW' },
      { key: 'C', text: '30 kW' },
      { key: 'D', text: '40 kW' }
    ],
    answered: true,
    selected: 'B',
    isCorrect: false,
    correctAnswer: 'A',
    analysis: 'P=F*v/1000=10'
  }, 'standard');
  assert.ok(user.includes('禁止复述或改写原解析交差'));
  assert.ok(user.includes('共 4 个选项（A/B/C/D），optionAnalysis 必须全部覆盖'));

  const followSys = sb.AIPrompts.followupSystem();
  assert.ok(followSys.includes('LaTeX') && followSys.includes('\\frac'));
  assert.ok(followSys.includes('通用解题方法'));
});

test('JSON-LaTeX 容错解析：双写、漏写反斜杠、控制字符碰撞与普通换行', () => {
  const sb = loadEnv(['ai/ai_client.js']);

  // 1. 合法双写反斜杠
  const valid = '{"principle":"$$\\\\eta = \\\\frac{P_{\\\\text{out}}}{P_{\\\\text{in}}} \\\\times 100\\\\%$$","summary":"效率公式"}';
  const p1 = sb.AIClient.extractJson(valid);
  assert.equal(p1.principle, '$$\\eta = \\frac{P_{\\text{out}}}{P_{\\text{in}}} \\times 100\\%$$');

  // 2. 模型漏双写反斜杠（含非法 \s 与冲突 \f、\t）
  const singleSlash = '{"principle":"$\\frac{P}{U} \\times \\sqrt{3}$","summary":"三相电"}';
  const p2 = sb.AIClient.extractJson(singleSlash);
  assert.equal(p2.principle, '$\\frac{P}{U} \\times \\sqrt{3}$');

  // 3. 仅含 JSON 冲突转义，原生 JSON.parse 会静默吞成控制字符
  const collidingOnly = '{"principle":"$\\frac{a}{b} \\times \\beta + \\rho \\text{kg}$","summary":"碰撞修复"}';
  const p3 = sb.AIClient.extractJson(collidingOnly);
  assert.equal(p3.principle, '$\\frac{a}{b} \\times \\beta + \\rho \\text{kg}$');
  assert.ok(!/[\x08\x09\x0C\x0D]/.test(p3.principle));

  // 4. 流式增量预览同样还原控制字符
  const preview = sb.AIClient.extractStreamingJsonPreview('{"summary":"结论","principle":"$\\frac{F \\times v}{1000}');
  assert.equal(preview.activeField, 'principle');
  assert.equal(preview.data.principle, '$\\frac{F \\times v}{1000}');

  // 5. 普通含 \n 与 \t 的正常文本不受误伤
  const normal = '{"summary":"第一行\\n第二行\\t表格列"}';
  const p5 = sb.AIClient.extractJson(normal);
  assert.equal(p5.summary, '第一行\n第二行\t表格列');
});

test('离线数学公式渲染器：分式、嵌套分式、根号、上下标、环境、货币与 XSS 防护', () => {
  const sb = loadEnv(['ai/ai_ui.js']);

  // 分式与嵌套分式
  const frac = sb.AIUI.miniMd('功率公式：$$P = \\frac{F \\cdot v}{1000}$$');
  assert.ok(frac.includes('class="ai-math-block"'));
  assert.ok(frac.includes('class="ai-math-frac"'));
  assert.ok(frac.includes('class="ai-math-num"') && frac.includes('class="ai-math-den"'));
  assert.ok(!frac.includes('>F · v / 1000<'));

  const nested = sb.AIUI.renderMathExpr('\\frac{1}{\\frac{1}{R_1}+\\frac{1}{R_2}}', true);
  assert.equal((nested.match(/class="ai-math-frac"/g) || []).length, 3);

  // 根号与次方根
  const sq = sb.AIUI.renderMathExpr('\\sqrt{3} + \\sqrt[3]{8}', false);
  assert.equal((sq.match(/class="ai-math-sqrt"/g) || []).length, 2);
  assert.ok(sq.includes('class="ai-math-root-idx"') && sq.includes('3'));

  // 上下标、角度、单位
  const scripts = sb.AIUI.renderInlineText('$10^{-3}$，$P_{\\text{out}}$，$x_1^2$，$30^{\\circ}$');
  assert.ok(scripts.includes('<sup class="ai-math-sup">'));
  assert.ok(scripts.includes('class="ai-math-text">out</span>'));
  assert.ok(scripts.includes('class="ai-math-subsup"'));
  assert.ok(scripts.includes('class="ai-math-deg">°</span>'));

  // 希腊字母与常用运算符
  const syms = sb.AIUI.renderMathExpr('\\eta \\approx \\Delta U \\times \\Omega \\leq 5', false);
  for (const ch of ['η', '≈', 'Δ', '×', 'Ω', '≤']) {
    assert.ok(syms.includes(ch), `缺少符号 ${ch}`);
  }

  // aligned 多行与行内 \(...\)
  const aligned = sb.AIUI.miniMd('$$\\begin{aligned}P &= Fv \\\\ &= 100\\end{aligned}$$');
  assert.ok(aligned.includes('class="ai-math-aligned"'));
  assert.equal((aligned.match(/class="ai-math-row"/g) || []).length, 2);
  const parenInline = sb.AIUI.renderInlineText('已知 \\(U = 220\\text{V}\\)');
  assert.ok(parenInline.includes('class="ai-math-inline"'));

  // 货币表达不应误判为公式
  const money = sb.AIUI.renderInlineText('价格从 $10 涨到 $20，共 $10元 到 $20元');
  assert.ok(!money.includes('ai-math-inline'));
  assert.ok(money.includes('$10 涨到 $20'));

  // XSS 安全
  const xss = sb.AIUI.renderInlineText('$\\frac{<script>alert(1)</script>}{<img src=x onerror=1>}$');
  assert.ok(!xss.includes('<script>') && !xss.includes('<img'));
  assert.ok(xss.includes('&lt;'));
});

test('UI 卡片与笔记渲染：原理卡片前置、逐项辨析默认展开、公式全链路渲染且手写原样保留', () => {
  const sb = loadEnv(['ai/ai_ui.js', 'ai/ai_notes.js']);
  const ctx = {
    bankId: 'b1',
    questionId: 'q1',
    answered: true,
    isCorrect: true,
    selected: 'A',
    correctAnswer: 'A',
    type: 'single'
  };
  const data = {
    summary: '选 A，满足 $P = \\frac{F \\cdot v}{1000}$。',
    plainExplanation: '功率衡量做功快慢。',
    principle: '$$\\eta = \\frac{P_{\\text{out}}}{P_{\\text{in}}} \\times 100\\%$$',
    correctReason: '代入已知量可得 $P = 10\\text{kW}$。',
    optionAnalysis: [
      { key: 'A', verdict: 'correct', reason: '代入 $\\frac{10000}{1000}=10$' },
      { key: 'B', verdict: 'wrong', reason: '漏除 $1000$' }
    ],
    nextTime: ['先统一单位再代 $\\frac{F \\cdot v}{1000}$'],
    pitfalls: ['注意 $\\text{kW}$ 与 $\\text{W}$ 换算']
  };
  const html = sb.AIUI.buildStructuredCardsHtml(data, ctx).join('');
  assert.ok(html.includes('ai-card-principle'));
  assert.ok(html.indexOf('ai-card-principle') < html.indexOf('ai-card-reason'));
  assert.ok(html.includes('<details class="ai-detail-section" open><summary>逐项辨析<span>共 2 项</span></summary>'));
  assert.ok(html.includes('class="ai-math-frac"'));
  assert.ok(html.includes('class="ai-math-block"'));

  // 引导模式不渲染 principle 卡片
  const guided = sb.AIUI.buildStructuredCardsHtml(data, { ...ctx, answered: false }).join('');
  assert.ok(!guided.includes('ai-card-principle'));

  // 笔记提取包含 principle 且默认不勾选
  const comps = sb.AIUI.extractNoteComponents({ ctx, json: data });
  const prinComp = comps.find(c => c.id === 'principle');
  assert.ok(prinComp);
  assert.equal(prinComp.checked, false);

  // AINotes：AI 模块渲染公式，手写备注保持原样
  const noteText = '手写公式 $$a+b$$ $1\n\n—— AI 精讲题眼 · 12月27日 ——\n【原理与公式】$$\\eta = \\frac{P_{\\text{out}}}{P_{\\text{in}}}$$\n—— AI 笔记结束 ——';
  const noteHtml = sb.AINotes.render(noteText);
  assert.ok(noteHtml.includes('手写公式 $$a+b$$ $1'));
  assert.ok(noteHtml.includes('<h4>原理与公式</h4>'));
  assert.ok(noteHtml.includes('class="ai-math-frac"'));
});

test('旧版 AI 缓存识别复用：有缓存时不自动重生成，强制刷新后切至新版', async () => {
  const store = new Map();
  const cache = new Map();
  let chatCalls = 0;
  const aiBody = {
    innerHTML: '',
    scrollTop: 0,
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild() {}
  };
  const ctx = {
    bankId: 'b_legacy',
    questionId: 'q_legacy_1',
    bankName: '测试库',
    stem: '关于压力差的说法正确的是？',
    options: [{ key: 'A', text: '存在压差' }, { key: 'B', text: '压力相同' }],
    optionOrderSig: 'orig',
    answered: true,
    selected: 'A',
    isCorrect: true,
    correctAnswer: 'A',
    type: 'single'
  };
  const sb = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
    __safeStorage: { get: k => store.get(k), set: (k, v) => store.set(k, v) },
    document: {
      getElementById: id => (id === 'ai-body' ? aiBody : null),
      querySelectorAll: () => [],
      createElement: () => ({
        className: '',
        innerHTML: '',
        querySelector: () => null,
        appendChild() {}
      })
    },
    AIContext: { build: () => ctx }
  };
  sb.window = sb;
  for (const rel of ['ai/ai_prompts.js', 'ai/ai_cache.js', 'ai/ai_client.js', 'ai/ai_ui.js', 'ai/ai_bootstrap.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), sb, { filename: rel });
  }
  sb.AICache.get = async k => cache.get(k) || null;
  sb.AICache.put = async (k, val) => { cache.set(k, val); return true; };
  sb.AIClient.chat = async () => {
    chatCalls++;
    return JSON.stringify({
      summary: '新版深度讲解',
      principle: '$$P = \\frac{F}{S}$$'
    });
  };
  sb.AIAssistant.saveCfg({
    enabled: true,
    baseUrl: 'https://test.invalid/v1',
    model: 'fixture-model',
    apiKey: 'sk-test',
    dailyLimit: 50
  });

  // 写入旧版缓存（2026-12-12-lesson）
  const legacyKey = sb.AICache.key(ctx, 'standard', '2026-12-12-lesson');
  assert.notEqual(legacyKey, sb.AICache.key(ctx, 'standard'));
  cache.set(legacyKey, {
    json: { summary: '旧版缓存讲解内容' },
    raw: '{"summary":"旧版缓存讲解内容"}',
    promptVersion: '2026-12-12-lesson',
    createdAt: Date.now() - 3600 * 1000
  });

  const usageBefore = sb.AIAssistant.usageToday();
  const hitLegacy = await sb.AIAssistant.explain('standard', { ctx });
  assert.equal(chatCalls, 0, '命中旧版缓存时不应自动请求模型重生成');
  assert.equal(sb.AIAssistant.usageToday(), usageBefore, '命中旧版缓存不应扣除今日额度');
  assert.equal(hitLegacy.fromCache, true);
  assert.equal(hitLegacy.legacyCache, true);
  assert.equal(hitLegacy.json.summary, '旧版缓存讲解内容');

  // UI 应明确提示命中旧版缓存，且可通过「重新生成」按新版刷新
  sb.AIUI.renderResult(hitLegacy);
  assert.ok(aiBody.innerHTML.includes('已命中旧版缓存'));
  assert.ok(aiBody.innerHTML.includes('按新版标准刷新'));

  // 用户手动强制刷新（force: true）才重新生成并落入新版缓存键
  const fresh = await sb.AIAssistant.explain('standard', { ctx, force: true });
  assert.equal(chatCalls, 1);
  assert.equal(fresh.fromCache, false);
  assert.equal(fresh.json.summary, '新版深度讲解');

  // 再次打开优先命中新版缓存
  const hitNew = await sb.AIAssistant.explain('standard', { ctx });
  assert.equal(chatCalls, 1);
  assert.equal(hitNew.fromCache, true);
  assert.equal(hitNew.legacyCache, false);
  assert.equal(hitNew.json.summary, '新版深度讲解');
});

test('解析「题库原文」跟随 --analysis-font-scale 统一调节范围', () => {
  const refineCss = fs.readFileSync(path.join(ROOT, 'ui_refine.css'), 'utf8');
  assert.match(
    refineCss,
    /#analysis-panel\s+#analysis-content-inner\{[^}]*font-size:calc\(\.94rem \* var\(--analysis-font-scale, 1\)\)/,
    '#analysis-panel #analysis-content-inner 必须跟随 --analysis-font-scale'
  );
  assert.doesNotMatch(
    refineCss,
    /#analysis-panel\s+#analysis-content-inner\{[^}]*font-size:\s*\.?0?\.94rem\s*;/,
    '不得再出现硬编码无缩放变量的 .94rem'
  );
  assert.match(
    refineCss,
    /\.analysis-content\s+\.analysis-original-box\{[^}]*font-size:calc\(\.94rem \* var\(--analysis-font-scale, 1\)\)/,
    '.analysis-content .analysis-original-box 必须跟随 --analysis-font-scale'
  );
});
