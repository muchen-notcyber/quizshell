'use strict';
/**
 * 2026-12-16 全栈 P2 中危缺陷（P2-1 至 P2-14）专项回归测试。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
/** 读取同一主题的全部源码分片（如 src/app/50_*.js），按合包顺序拼接。 */
const readShards = (dir, prefix) => fs.readdirSync(path.join(ROOT, dir))
  .filter((f) => f.startsWith(prefix)).sort()
  .map((f) => read(dir + '/' + f)).join('\n');

test('P2-1: switchBank 移除未定义的 getShortcutScope，改为校验 isPracticeRangeAvailable', () => {
  const src = readShards('src/app', '30_');
  const bundled = read('app.js');
  assert.ok(!src.includes('getShortcutScope('), '30_* 刷题分片不应再调用已删除的 getShortcutScope');
  assert.ok(!bundled.includes('getShortcutScope('), 'app.js 不应再调用已删除的 getShortcutScope');
  assert.ok(src.includes('isPracticeRangeAvailable(bank, range)'), '应实现 isPracticeRangeAvailable 范围校验');

  // 真实执行 isPracticeRangeAvailable 校验逻辑
  const match = src.match(/isPracticeRangeAvailable\(bank,\s*range\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(match, '提取 isPracticeRangeAvailable 失败');
  const fn = new Function('bank', 'range', match[0].replace(/^isPracticeRangeAvailable\(bank,\s*range\)\s*\{/, '').replace(/\}$/, ''));
  const bank = {
    chapters: [
      { id: 101, sections: [{ id: 's1' }, { id: 2 }] }
    ]
  };
  assert.equal(fn(bank, { chapterId: 'all' }), true);
  assert.equal(fn(bank, { chapterId: '101' }), true);
  assert.equal(fn(bank, { chapterId: 101, sectionId: '2' }), true);
  assert.equal(fn(bank, { chapterId: 999 }), false);
  assert.equal(fn(bank, { chapterId: 101, sectionId: 'missing' }), false);
});

test('P2-2: Ctrl+K 命令面板具备完整 combobox/listbox/option ARIA 且执行命令不抢焦点', () => {
  const cmdkSrc = read('src/ui_refine/30_abyss_cmdk.js');
  const uiBundle = read('ui_refine.js');
  assert.ok(cmdkSrc.includes('role="combobox"') && cmdkSrc.includes('aria-controls="abyss-cmdk-list"'), '输入框应具备 combobox ARIA');
  assert.ok(cmdkSrc.includes('role="listbox"'), '列表容器应具备 listbox 角色');
  assert.ok(cmdkSrc.includes('emptyInp.removeAttribute(\'aria-activedescendant\')'), '无匹配时必须清除悬空 aria-activedescendant');
  assert.ok(cmdkSrc.includes('box.innerHTML = html;\n    highlightCmdkActive();') || cmdkSrc.includes('box.innerHTML = html;\r\n    highlightCmdkActive();'), '重绘后必须同步高亮与 aria-activedescendant');
  assert.ok(cmdkSrc.includes('closeAbyssCmdk({ restoreFocus: false })'), '执行命令关闭面板时不得将焦点抢回底层触发元素');
  assert.ok(uiBundle.includes('closeAbyssCmdk({ restoreFocus: false })'), '打包产物 ui_refine.js 应同步包含修复');

  const overlaySrc = read('src/app/00_prelude_eventbus.js');
  assert.ok(overlaySrc.includes('function markClosed(id, opts)') && overlaySrc.includes('opts.restoreFocus === false'), 'OverlayStack.markClosed 应支持 restoreFocus: false');
});

test('P2-3: 模考草稿恢复与多选暂存统一使用 String(q.id) 作为 Map 键', () => {
  const examSrc = readShards('src/app', '60_');
  assert.ok(!examSrc.includes('pendingMultipleAnswers?.get(q.id)'), '不应直接用未转字符串的 q.id 查 pendingMultipleAnswers');
  assert.ok(!examSrc.includes('pendingMultipleAnswers.get(q.id)'), '不应直接用未转字符串的 q.id get');
  assert.ok(!examSrc.includes('pendingMultipleAnswers.set(q.id'), '不应直接用未转字符串的 q.id set');
  assert.ok(!examSrc.includes('pendingMultipleAnswers.delete(q.id)'), '不应直接用未转字符串的 q.id delete');
  assert.ok(examSrc.includes('pendingMultipleAnswers?.get(String(q.id))'), '渲染期应使用 String(q.id) 读取草稿多选暂存');
  assert.ok(examSrc.includes('const qKey = String(q.id);'), '勾选与提交期应统一 String(q.id)');
});

test('P2-4: 顶栏下拉菜单抬升层叠上下文避开画笔栏/钉住附图并注册进 OverlayStack 消费 Esc', () => {
  const css = read('style.css');
  assert.ok(css.includes('--z-header-dropdown-open: 138;'), '应定义介于 pinned-image(135) 与 home(145) 之间的层级令牌');
  assert.ok(css.includes('.app-header.has-open-dropdown') && css.includes(':has(#practice-more.is-open, #header-view-menu[open]'), '顶栏展开下拉菜单时应抬升 z-index');

  const overlaySrc = read('src/app/00_prelude_eventbus.js');
  assert.ok(overlaySrc.includes("id: 'header-view-menu'"), 'header-view-menu 应注册进 OverlayStack');
  assert.ok(overlaySrc.includes("id: 'practice-more'"), 'practice-more 应注册进 OverlayStack');
  assert.ok(overlaySrc.includes("attributeFilter: ['class', 'style', 'open']"), 'MutationObserver 应监听 details[open] 属性变化');

  // 模拟验证 OverlayStack.handleBack 优先关闭 header-view-menu / practice-more
  const headerViewEl = { id: 'header-view-menu', open: true };
  const practiceMoreEl = { id: 'practice-more', _open: true, classList: { contains: (c) => c === 'is-open' && practiceMoreEl._open, remove: () => { practiceMoreEl._open = false; } } };
  const dropdownEl = { id: 'question-more-dropdown', style: { display: 'flex' } };
  const elMap = new Map([
    ['header-view-menu', headerViewEl],
    ['practice-more', practiceMoreEl],
    ['question-more-dropdown', dropdownEl]
  ]);
  const ctx = vm.createContext({
    window: {},
    document: {
      body: {},
      getElementById: (id) => elMap.get(id) || null,
      querySelector: () => null,
      addEventListener: () => {}
    },
    addEventListener: () => {},
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    navigator: { userAgent: 'node' },
    console,
    Map, Set, Array, Object, Date, Math, JSON
  });
  ctx.window = ctx;
  vm.runInContext(overlaySrc, ctx);

  assert.equal(ctx.OverlayStack.handleBack({}), 'handled');
  assert.equal(headerViewEl.open, false, '第一次 Esc 应关闭 header-view-menu');
  assert.equal(practiceMoreEl._open, true, '一次 Esc 不应同时关闭两个菜单');
  assert.equal(ctx.OverlayStack.handleBack({}), 'handled');
  assert.equal(practiceMoreEl._open, false, '第二次 Esc 应关闭 practice-more');
  assert.equal(dropdownEl.style.display, 'none');
});

test('P2-5 & P2-6: AI 存笔记设置 resolvedAt 且 Coach 模式精准提取 ai-card-summary 不被 ai-uncertain 顶替', () => {
  const aiUiSrc = read('ai/ai_ui.js');
  assert.ok(
    aiUiSrc.includes('if (previous && previous.versions)') && aiUiSrc.includes('nextNote.resolvedAt = updatedAt;'),
    'commitNoteToApp 对含 versions 冲突记录追加笔记后必须写入 resolvedAt'
  );
  assert.ok(!aiUiSrc.includes('if (j.summary) parts.push(cards.shift());'), 'Coach 模式不得盲目 cards.shift()');
  assert.ok(aiUiSrc.includes("html.includes('ai-card-summary')"), 'Coach 模式应按 ai-card-summary 类名精准提取摘要卡片');
});

test('P2-7: ai_client.js 在 allowReasoningFallback=true 时兼容仅含 <think> 标签的推理模型测速响应', async () => {
  const src = read('ai/ai_client.js');
  const win = {
    location: { protocol: 'https:', hostname: 'quiz.example.com' },
    AIAssistant: {
      cfg: {
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
        model: 'deepseek-r1',
        maxTokens: 0,
        stream: false
      }
    }
  };
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      choices: [{ message: { content: '<think>reasoning only...</think>' }, finish_reason: 'length' }]
    })
  });
  const ctx = vm.createContext({
    window: win,
    fetch: mockFetch,
    AbortController,
    setTimeout,
    clearTimeout,
    TextDecoder,
    console,
    Date, Math, JSON, Object, Array, Promise, Error, RegExp
  });
  vm.runInContext(src, ctx);

  const cfg = {
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'deepseek-r1',
    maxTokens: 0,
    stream: false
  };
  // allowReasoningFallback = true 应放行不报错
  const resFallback = await win.AIClient.chat(
    cfg,
    [{ role: 'user', content: 'hi' }],
    { allowReasoningFallback: true, timeoutMs: 3000 }
  );
  assert.equal(resFallback, '<think>reasoning only...</think>');

  // allowReasoningFallback = false 仍应明确提示未生成正文
  await assert.rejects(
    () => win.AIClient.chat(cfg, [{ role: 'user', content: 'hi' }], { allowReasoningFallback: false, timeoutMs: 3000 }),
    /只返回了思考内容/
  );
});

test('P2-8: shell_bootstrap.js 拉取 brand.config.json 改用 no-cache，避免触发 sw.js no-store 绕过离线缓存', () => {
  const boot = read('shell_bootstrap.js');
  assert.ok(boot.includes("fetch('./brand.config.json', ctl ? { cache: 'no-cache', signal: ctl.signal } : { cache: 'no-cache' })"));
  assert.ok(!boot.includes("fetch('./brand.config.json', ctl ? { cache: 'no-store'"));
});

test('P2-9: bank_cloud.js downloadItem 识别 revision 变化且 directImport 剥离 URL #fragment', () => {
  const src = read('bank_cloud.js');
  const dlMatch = src.match(/async function downloadItem\(i\)\s*\{[\s\S]*?const usePatch = Boolean/);
  assert.ok(dlMatch, '未找到 downloadItem');
  assert.ok(dlMatch[0].includes('installed && it.revision && installed.revision !== it.revision'), 'downloadItem 必须校验 revision 变化避免误走补丁');
  assert.ok(src.includes("const cleanUrl = url.split('#')[0].split('?')[0];"), 'directImport 必须先剥离 #hash 与 ?query');
});

test('P2-10: 云同步与激活请求在响应体读取（resp.text / resp.json）完成前保持超时中止保护', () => {
  const syncSrc = readShards('src/app', '50_');
  const blockMatch = syncSrc.match(/const ctl = new AbortController\(\);[\s\S]{0,500}finally\s*\{\s*clearTimeout\(timer\);\s*\}/);
  assert.ok(blockMatch, '未找到 cloudSyncHttpPost 超时保护块');
  assert.ok(blockMatch[0].includes('text = await resp.text();'), 'resp.text() 必须位于 try/finally clearTimeout 保护内');

  const actSrc = read('activation.js');
  const postStart = actSrc.indexOf('function post(path, body, opts)');
  const postEnd = actSrc.indexOf('async function apiActivate(', postStart);
  assert.ok(postStart > 0 && postEnd > postStart, '未找到 activation.js post()');
  const postBody = actSrc.slice(postStart, postEnd);
  const respThenIdx = postBody.indexOf('.then(function (resp)');
  const jsonIdx = postBody.indexOf('return resp.json()', respThenIdx);
  const firstClearIdx = postBody.indexOf('clearTimeout(timer)', respThenIdx);
  assert.ok(jsonIdx > 0 && firstClearIdx > jsonIdx, 'activation.js post() 不得在 resp.json() 之前清除超时定时器');
});

test('P2-12/13/14 (Android Java 引擎): 先编码再校验、防 HTTPS->HTTP 降级、下载体积上限、JSON 安全转义与 pending_update 清理', () => {
  const javaDir = path.join(ROOT, 'android/app/src/main/java/com/quizshell/app');
  const java = fs.readdirSync(javaDir)
    .filter((f) => f.endsWith('.java'))
    .sort()
    .map((f) => read('android/app/src/main/java/com/quizshell/app/' + f))
    .join('\n');
  // P2-13: encodeHttpUrl 必须在 checkWebdavUrlReason 之前执行
  const execIdx = java.indexOf('String executeWebdavHttpRequest(');
  const encodeIdx = java.indexOf('curUrl = encodeHttpUrl(urlStr);', execIdx);
  const checkIdx = java.indexOf('String errReason = checkWebdavUrlReason(curUrl);', execIdx);
  assert.ok(execIdx > 0 && encodeIdx > execIdx && checkIdx > encodeIdx, 'Android WebDAV 应先 encodeHttpUrl 再 checkWebdavUrlReason');

  // P2-12: 拦截 HTTPS -> HTTP 降级并按协议+主机双判剥离 Authorization
  assert.ok(java.includes('redirect_not_allowed: https_downgrade'), 'Android WebDAV 重定向应拦截 HTTPS->HTTP 降级');
  assert.ok(java.includes('!u.getProtocol().equalsIgnoreCase(nextU.getProtocol()) || !u.getAuthority().equalsIgnoreCase(nextU.getAuthority())'));

  // P2-14: applyQsupBytesBase64 JSONObject 转义 + downloadAndApplyUpdate 体积硬上限 + cleanupStalePendingUpdateFiles
  assert.ok(java.includes('final long maxDownloadBytes = "apk".equals(safeKind) ? (256L * 1024L * 1024L) : (80L * 1024L * 1024L);'));
  assert.ok(java.includes('if (received > maxDownloadBytes)'), '流式下载必须强制执行体积上限');
  assert.ok(java.includes('void cleanupStalePendingUpdateFiles(File keepFile)'), '应清理残留的 pending_update_*.qsup');
  assert.ok(!java.includes('String.valueOf(err.getMessage()).replace("\\"", "\'")'), 'applyQsupBytesBase64 不应再手工拼接未转义的错误 JSON');
});
