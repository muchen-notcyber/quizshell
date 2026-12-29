// node tests/visual_audit_matrix.js --flows，独立浏览器配置和本机 HTTP 合成题库。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function verifyFlows({ cdp, evaluate, baseUrl, saveShot, delay, pageErrors, out, root, viewports }) {
  // 本流程验收默认阅读状态；固定展开与短屏长题由 --toolbar 单独覆盖。
  await evaluate('app.setPracticeToolbarPinned(false);app.setPracticeToolbarOpen(false);true');
  const run = fn => evaluate('(' + fn + ')()');
  const wait = async fn => {
    for (let i = 0; i < 60; i++) {
      if (await run(fn)) return;
      await delay(150);
    }
    throw Error('等待超时 ' + fn);
  };
  const viewport = vp => cdp('Emulation.setDeviceMetricsOverride', vp);
  const [phone, desktop] = viewports;
  await viewport(desktop);
  await evaluate("app.setTheme('light');true");
  await delay(300);
  const positions = await run(async () => {
    const bank = app.banks[0], original = bank.questions, list = app.currentList;
    bank.questions = app.currentList = Array.from({ length: 1000 }, (_, i) => ({ ...original[0], id: 'flow-' + i }));
    const results = [];
    for (const n of [9, 10, 99, 100, 999, 1000, 1]) {
      app.currentIndex = n - 1;
      app.renderCurrentQuestion();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const label = document.querySelector('.dock-sheet-text').getBoundingClientRect();
      const progress = document.querySelector('#dock-sheet-progress');
      const rect = progress.getBoundingClientRect();
      results.push({ n, text: progress.innerText, x: label.x, y: label.y, inline: rect.top < label.bottom && label.top < rect.bottom });
    }
    bank.questions = original;
    app.currentList = list;
    app.currentIndex = 0;
    app.renderCurrentQuestion();
    return results;
  });
  assert(positions.every(p => p.text === p.n + '/1000' && p.inline && Math.abs(p.x - positions[0].x) < 1 && p.y === positions[0].y));
  await run(() => {
    app.userAnswersMap[app.currentBankId] = { vq1: { answered: true, isCorrect: true }, vq2: { answered: true, isCorrect: false } };
    AbyssUI.openHome();
    AbyssUI.switchTab('today');
  });
  await delay(1150);
  const accuracy = await run(() => ['#abyss-kpi-acc', '.abyss-mastery-list', '.study-chapter-counts']
    .map(s => document.querySelector(s).innerText));
  assert(accuracy[0].includes('50%') && accuracy[1].includes('50%') && accuracy[1].includes('第一章 核心原理'));
  assert.equal(accuracy[2].replace(/\s/g, ''), '未答0答对1答错1');
  await saveShot('single.png');
  await evaluate('AbyssUI.closeHome();true');
  const gaps = [];
  for (const vp of [phone, { ...phone, width: 844, height: 390 }]) {
    await viewport(vp);
    await delay(300);
    for (const top of [true, false]) {
      await evaluate("document.querySelector('#question-title').style.marginTop=" + JSON.stringify(top ? '136px' : '') +
        ";app.showToast('用于验证横竖屏显示位置和文字换行后的浮层避让。', 900);true");
      await delay(300);
      const gap = await run(() => {
        const [header, toast, title, dock] = ['.app-header', '#app-toast', '#question-title', '.bottom-dock-inner']
          .map(s => document.querySelector(s).getBoundingClientRect());
        const safe = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0;
        return { offset: toast.top-safe, center: (toast.left+toast.right-innerWidth)/2, header: toast.top - header.bottom, above: title.top - toast.bottom,
          below: toast.top - title.bottom, dock: dock.top - toast.bottom };
      });
      assert(Math.abs(gap.offset-12)<1 && Math.abs(gap.center)<1 && gap.dock >= 11, JSON.stringify(gap));
      gaps.push({ width: vp.width, top, ...gap });
      await saveShot((top ? 'top-' : 'bottom-') + vp.width + '.png');
      await delay(850);
    }
  }
  await evaluate("app.showToast('旋转屏幕后仍应避开底栏', 1400);true");
  await delay(250);
  await viewport(phone);
  await delay(450);
  const rotatedGap = await run(() => document.querySelector('.bottom-dock-inner').getBoundingClientRect().top -
    document.querySelector('#app-toast').getBoundingClientRect().bottom);
  assert(rotatedGap >= 11, '旋转后提示与底栏间距 ' + rotatedGap);
  assert(await run(() => Math.abs(document.querySelector('#app-toast').getBoundingClientRect().top -
    (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0) - 12)<1));
  // OPPO PBEM00 的 Chrome 可用视口。保留真实触控高度，确认笔记按钮完整可见。
  await viewport({ ...phone, width: 360, height: 648, deviceScaleFactor: 3 });
  await run(() => {
    const original = app.currentList[0];
    app.currentList[0] = { ...original, question: '合成样题 1：请根据已知条件选择对应答案。',
      analysis: '这是用于核对切题、判定和阅读位置的模拟解析。',
      options: [{ key: 'A', text: '示例干扰项' }, { key: 'B', text: '示例正确项' }] };
    app.userAnswersMap[app.currentBankId] = {};
    app.renderCurrentQuestion();
    app.handleOptionClick('A');
  });
  await delay(1100);
  const compact = await run(() => {
    const box = s => document.querySelector(s).getBoundingClientRect();
    const dock = box('.bottom-dock-inner').top;
    document.querySelector('#practice-main').scrollTo({top:1e6,behavior:'instant'});
    return { panelGap: dock - box('#analysis-panel').bottom, noteGap: dock - box('.analysis-note-empty-card').bottom,
      noteHeight: box('.analysis-note-empty-card').height, optionHeight: box('.option-item').height };
  });
  assert(compact.panelGap >= 12 && compact.noteGap >= 12 && compact.noteHeight >= 44 && compact.optionHeight >= 44,
    JSON.stringify(compact));
  await saveShot('short-screen-wrong.png');
  await viewport(phone);
  const fixture = (name, id) => JSON.stringify({ id, name, chapters: [{ id: 'c', title: '验证' }],
    questions: [{ id: id + '1', type: 'single', chapterId: 'c', question: name + '测试题', answer: 'A',
      options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }] }] });
  const dir = fs.mkdtempSync(path.join(out, 'banks-'));
  fs.writeFileSync(path.join(dir, 'local.json'), fixture('本地合成', 'localtest'));
  fs.writeFileSync(path.join(dir, 'online.json'), fixture('下载合成', 'onlinetest'));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ banks: [{ file: 'online.json', name: '下载合成', count: 1 }] }));
  const manifest = baseUrl + '/' + path.relative(root, dir).split(path.sep).join('/') + '/manifest.json';
  await evaluate("localStorage.setItem('quiz_cloud_manifest_url'," + JSON.stringify(manifest) + ");true");
  const lobby = async () => {
    await evaluate("AbyssUI.openHome();AbyssUI.switchTab('lobby');true");
    await delay(550);
  };
  await lobby();
  await cdp('Page.setInterceptFileChooserDialog', { enabled: true });
  await run(() => document.querySelector('[data-bank-access=local]').click());
  const { root: doc } = await cdp('DOM.getDocument');
  const { nodeId } = await cdp('DOM.querySelector', { nodeId: doc.nodeId, selector: '#shell-bank-file-input' });
  await cdp('DOM.setFileInputFiles', { nodeId, files: [path.join(dir, 'local.json')] });
  await wait(() => app.banks.some(b => b.name === '本地合成'));
  await delay(600);
  await lobby();
  await run(() => document.querySelector('[data-bank-access=cloud]').click());
  await wait(() => !!document.querySelector('.bc-item-btn'));
  await run(() => document.querySelector('.bc-item-btn').click());
  await wait(() => app.banks.some(b => b.name === '下载合成'));
  await delay(500);
  await saveShot('cloud.png');
  await cdp('Page.reload', { ignoreCache: true });
  await delay(1200);
  await wait(() => window.app?.banks?.filter(b => b.name.endsWith('合成')).length === 2);
  const banks = await run(async () => {
    const result = [];
    for (const b of app.banks.filter(x => x.name.endsWith('合成'))) {
      const bank = await ShellImporter.loadBankById(b.id);
      result.push({ name: bank.name, question: bank.questions[0].question, answer: bank.questions[0].answer });
    }
    return result;
  });
  assert.deepEqual(banks.map(b => b.name).sort(), ['下载合成', '本地合成'].sort());
  assert(banks.every(b => b.question.includes(b.name + '测试题') && b.answer === 'A'));
  assert.deepEqual(pageErrors, []);
  fs.writeFileSync(path.join(out, 'flows.json'), JSON.stringify({ positions, accuracy, gaps, rotatedGap, compact, banks }, null, 2));
  console.log('答题卡、首页、横竖屏提示、合成题库导入下载及重载验证通过');
};
