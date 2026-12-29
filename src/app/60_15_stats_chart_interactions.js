// [分片→app.js] V3 统计驾驶舱：题库掌握度与可键盘操作的气泡、曲线准星｜只改分片；改完 npm run build:app
QuizFeatures.define(class StatsChartInteractions {
  buildStatsBankMastery() {
    const rows = (this.banks || []).map(bank => {
      const summary = this.getBankAnswerSummary(bank);
      const total = this.getBankQuestionCount(bank);
      const pct = summary && total ? Math.min(100, Math.round(summary.ok / total * 100)) : 0;
      return `<div class="stats-bank-mastery-item"><div><b>${this.escapeHtml(this.getBankShortName(bank))}</b><span>${summary ? pct + '%' : '读取中'}</span></div><div class="stats-bank-track"><i style="transform:scaleX(${pct / 100})"></i></div></div>`;
    }).join('');
    return `<section class="stats-section stats-bank-mastery"><div class="stats-section-head"><span>各题库掌握度</span></div><p class="stats-mastery-caption">当前答对题数 / 全库题数</p><div class="stats-bank-mastery-list">${rows || '<p>导入题库后开始记录</p>'}</div></section>`;
  }

  buildStatsCurveProbe() {
    return '<div class="stats-curve-probe" hidden><i class="stats-curve-crosshair"></i><i class="stats-curve-snap"></i><output class="stats-chart-bubble" aria-live="polite"></output></div>';
  }

  bindStatsChartEvents() {
    const body = this.dom.statsBody;
    if (!body?.addEventListener) return;
    const showBar = bar => {
      const chart = bar.closest('.stats-bar-chart');
      const bubble = chart?.querySelector('.stats-chart-bubble');
      if (!bubble) return;
      const parent = chart.getBoundingClientRect(), rect = bar.getBoundingClientRect();
      bubble.textContent = bar.dataset.statsBar;
      bubble.style.left = Math.max(16, Math.min(84, (rect.left + rect.width / 2 - parent.left) / parent.width * 100)) + '%';
      bubble.hidden = false;
      chart.classList.add('is-inspecting');
      chart.querySelectorAll('.stats-bar-col').forEach(col => col.classList.toggle('is-inspected', col === bar));
    };
    const showCurve = (chart, fraction, index) => {
      let points;
      try { points = JSON.parse(chart.dataset.statsPoints); } catch (_) { return; }
      if (!points.length) return;
      const next = Number.isInteger(index) ? Math.max(0, Math.min(points.length - 1, index)) :
        points.reduce((best, point, i) => Math.abs(point.x / 100 - fraction) < Math.abs(points[best].x / 100 - fraction) ? i : best, 0);
      chart.dataset.statsIndex = next;
      const point = points[next], probe = chart.querySelector('.stats-curve-probe');
      if (!probe) return;
      probe.hidden = false;
      probe.style.setProperty('--probe-x', Math.max(0, Math.min(100, point.x)) + '%');
      probe.style.setProperty('--probe-y', Math.max(0, Math.min(100, point.y)) + '%');
      const bubble = probe.querySelector('output');
      bubble.style.left = Math.max(16, Math.min(84, point.x)) + '%';
      bubble.textContent = `${point.label} · ${point.value}`;
    };
    const inspect = event => {
      const bar = event.target.closest('[data-stats-bar]');
      if (bar) showBar(bar);
      const chart = event.target.closest('.stats-interactive-curve');
      if (chart) {
        const box = chart.getBoundingClientRect();
        showCurve(chart, Number.isFinite(event.clientX) ? (event.clientX - box.left) / box.width : 0,
          // Pointer activation focuses the chart after pointerdown; retain its selected point.
          event.type === 'focusin' ? Number(chart.dataset.statsIndex || 0) : undefined);
      }
    };
    body.addEventListener('pointermove', inspect);
    body.addEventListener('pointerdown', inspect);
    body.addEventListener('focusin', inspect);
    const dismiss = event => {
      const chart = event.target.closest('.stats-bar-chart, .stats-interactive-curve');
      if (!chart || chart.contains(event.relatedTarget) || chart.contains(document.activeElement)) return;
      chart.querySelectorAll('.stats-chart-bubble, .stats-curve-probe').forEach(el => el.hidden = true);
      chart.classList.remove('is-inspecting');
    };
    body.addEventListener('pointerout', dismiss);
    body.addEventListener('focusout', event => {
      // focusout fires before activeElement changes; relatedTarget is the authoritative destination.
      const chart = event.target.closest('.stats-bar-chart, .stats-interactive-curve');
      if (chart && !chart.contains(event.relatedTarget)) {
        chart.querySelectorAll('.stats-chart-bubble, .stats-curve-probe').forEach(el => el.hidden = true);
        chart.classList.remove('is-inspecting');
      }
    });
    body.addEventListener('keydown', event => {
      const curve = event.target.closest('.stats-interactive-curve');
      const bar = event.target.closest('[data-stats-bar]');
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key) || (!curve && !bar)) return;
      event.preventDefault();
      const chart = curve || bar.closest('.stats-bar-chart');
      if (event.key === 'Escape') {
        chart.querySelectorAll('.stats-chart-bubble, .stats-curve-probe').forEach(el => el.hidden = true);
        chart.classList.remove('is-inspecting');
        return;
      }
      const step = event.key === 'ArrowLeft' ? -1 : 1;
      if (curve) showCurve(curve, 0, event.key === 'Home' ? 0 : event.key === 'End' ? Number.MAX_SAFE_INTEGER : Number(curve.dataset.statsIndex || 0) + step);
      else {
        const bars = [...chart.querySelectorAll('[data-stats-bar]')];
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? bars.length - 1 : Math.max(0, Math.min(bars.length - 1, bars.indexOf(bar) + step));
        bars[next].focus({ preventScroll: true });
      }
    });
  }
}, {
  inputs: 'banks dom',
  elements: 'statsBody',
  services: 'escapeHtml getBankAnswerSummary getBankQuestionCount getBankShortName'
});
