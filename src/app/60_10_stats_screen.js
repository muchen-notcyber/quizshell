// [分片→app.js] 学习统计页（每日打卡、调整每日目标）｜只改分片；改完 npm run build:app
QuizFeatures.define(class StatsScreen {
  // ================= 📊 学习统计页与每日打卡 =================
  openStatsScreen({ shared = false } = {}) {
    if (!this.dom.statsScreen) return;
    this.stopSpeaking();
    if (this.dom.statsScreen.classList.contains('open')) this.dom.statsScreen.scrollTop = 0;
    const finishEntry = this.renderStatsScreen({ shared });
    this.dom.statsScreen.classList.toggle('uses-shared-entry', shared === true);
    this.dom.statsScreen.classList.add('open');
    this.emit('stats:opened', { app: this });
    return finishEntry;
  }

  closeStatsScreen() {
    if (!this.dom.statsScreen || !this.dom.statsScreen.classList.contains('open')) return;
    this.dom.statsScreen.scrollTop = 0;
    cancelAnimationFrame(this._statsEntryFrame);
    this._statsEntryFrame = null;
    this.dom.statsScreen.classList.remove('open', 'is-revealing', 'uses-shared-entry');
  }

  adjustDailyGoal(delta) {
    const next = Math.min(1000, Math.max(0, (this.dailyGoal || 0) + delta));
    if (next === this.dailyGoal) return;
    this.dailyGoal = next;
    this.saveDailyGoal();
    this.renderStatsScreen();
  }

  renderStatsScreen({ shared = false } = {}) {
    cancelAnimationFrame(this._statsEntryFrame);
    this._statsEntryFrame = null;
    const body = this.dom.statsBody;
    if (!body) return;
    this.dom.statsScreen?.classList.remove('is-revealing');
    body.classList.toggle('is-staging-week', shared);

    const map = this.dailyStatsMap || {};
    const goal = this.dailyGoal || 0;
    const todayKey = this.getTodayKey();
    const today = map[todayKey] || { a: 0, c: 0 };
    const streak = this.calcStreak();
    const pad2 = (n) => String(n).padStart(2, '0');
    const dateKeyOf = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

    // 本周一至周日打卡格
    const now = new Date();
    const mondayOffset = (now.getDay() + 6) % 7;
    const weekLabels = ['一', '二', '三', '四', '五', '六', '日'];
    const buildWeek = () => {
      const weekHtml = [];
      for (let i = 0; i < 7; i++) {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset + i);
        const key = dateKeyOf(d);
        const rec = map[key];
        const a = rec && rec.a > 0 ? rec.a : 0;
        let state = 'empty';
        if (a > 0) state = (goal > 0 && a >= goal) ? 'full' : 'partial';
        if (key > todayKey) state = 'future';
        weekHtml.push(`
          <div class="stats-week-cell ${state}${key === todayKey ? ' today' : ''}" title="${key}${a > 0 ? ' · 做 ' + a + ' 题' : ''}">
            <span class="stats-week-label">${weekLabels[i]}</span>
            <span class="stats-week-dot">${state === 'full' ? '<svg class="ic" aria-hidden="true"><use href="#i-check"></use></svg>' : ''}</span>
          </div>`);
      }
      return weekHtml.join('');
    };

    // 累计总量
    let totalA = 0, totalC = 0, totalDays = 0;
    Object.keys(map).forEach(k => {
      const r = map[k];
      if (r && r.a > 0) {
        totalA += r.a;
        totalC += Math.min(r.c || 0, r.a);
        totalDays++;
      }
    });
    const accuracy = totalA > 0 ? Math.round(totalC / totalA * 100) : 0;

    // 今日目标进度
    const goalPct = goal > 0 ? Math.min(100, Math.round(today.a / goal * 100)) : 0;
    const todayHtml = goal > 0
      ? `<div class="stats-today-text"><span>今日目标</span><b>${today.a} / ${goal} 题</b>${today.a >= goal ? '<span class="stats-goal-done">已达成</span>' : ''}</div>
         <div class="stats-goal-bar"><div class="stats-goal-fill" style="width: ${goalPct}%;"></div></div>`
      : `<div class="stats-today-text"><span>今日已做</span><b>${today.a} 题</b><span class="stats-goal-off">未设目标</span></div>`;

    let screenPlan;
    const getScreenPlan = () => {
      if (screenPlan === undefined) screenPlan = this.computeBankFsrsPlan?.() || null;
      return screenPlan;
    };
    const wrong = Object.values(this.getCurrentBankWrongCounts()).filter(n => n > 0).length;
    const validIds = new Set((this.getCurrentBank()?.questions || []).map(q => String(q.id)));
    const due = Object.entries(this.getBankFsrsMap()).filter(([id, card]) => validIds.has(id) && card?.lastReview > 0 && card.due > 0 && card.due <= Date.now()).length;
    const heroMetrics = () => {
      const mastery = Math.max(0, Math.min(100, getScreenPlan()?.currentMasteryPct || 0));
      return `
      <div class="stats-dual-ring" role="img" aria-label="今日目标 ${goalPct}%，阶段掌握度 ${mastery}%">
        <svg viewBox="0 0 132 132" aria-hidden="true">
          <circle class="ring-track" cx="66" cy="66" r="59" stroke-width="9"/>
          <circle class="ring-goal" cx="66" cy="66" r="59" stroke-width="9" pathLength="100" stroke-dasharray="${goalPct} 100"/>
          <circle class="ring-track" cx="66" cy="66" r="46" stroke-width="7"/>
          <circle class="ring-mastery" cx="66" cy="66" r="46" stroke-width="7" pathLength="100" stroke-dasharray="${mastery} 100"/>
        </svg><div class="stats-dual-center"><b>${goal > 0 ? goalPct + '%' : today.a}</b><span>${goal > 0 ? '今日目标' : '今日已做'}</span></div>
      </div><div class="stats-voyage-info">
      <div class="stats-hero-flame${streak > 0 ? ' lit' : ''}"><svg class="ic" aria-hidden="true"><use href="#i-flame"></use></svg></div>
      <div class="stats-hero-streak">
        <strong>${streak}</strong>
        <span>连续打卡天数</span>
      </div>
      <p>持续航行，积累每一次进步</p>
      <small>金环 · 阶段掌握度 ${mastery}%</small></div>`;
    };
    const overview = `
      <div class="stats-hero-card">
        <div class="stats-hero-main">${shared ? '' : heroMetrics()}</div>
        <div class="stats-week-strip">${shared ? '' : buildWeek()}</div>
        <div class="stats-today-progress">${todayHtml}</div>
      </div>`;
    const summary = `
      <div class="stats-total-grid stats-kpi-bento">
        <div class="stats-total-item"><strong>${totalA}</strong><span>累计做题</span></div>
        <div class="stats-total-item correct"><strong>${accuracy}%</strong><span>综合正确率 · ${totalDays} 天</span></div>
        <div class="stats-total-item wrong"><strong>${wrong}</strong><span>待攻克错题 · 本题库</span></div>
        <div class="stats-total-item"><strong>${due}</strong><span>FSRS 到期复习 · 本题库</span></div>
      </div>`;
    const chart = () => `<div class="stats-bento-mid">${this.buildStatsActivity(map, now, todayKey, dateKeyOf)}${this.buildStatsBankMastery()}</div>`;
    if (!shared) {
      body.innerHTML = overview + summary + chart() + this.buildStatsGoalControls(goal) + this.buildStatsDetails({ plan: getScreenPlan() }).join('');
      return;
    }
    // 共享动画先落定头卡。首帧保留星期格高度，卡片到位后逐帧补齐其余版块。
    const started = performance.now();
    body.innerHTML = overview;
    const hero = body.firstElementChild;
    const metrics = hero.firstElementChild;
    const mountMetrics = () => {
      this._statsEntryFrame = null;
      metrics.innerHTML = heroMetrics();
    };
    this._statsEntryFrame = requestAnimationFrame(() => {
      this._statsEntryFrame = requestAnimationFrame(mountMetrics);
    });
    return (onChartReady) => {
      if (!this.dom.statsScreen.classList.contains('open') || body.firstElementChild !== hero) return;
      cancelAnimationFrame(this._statsEntryFrame);
      if (!metrics.firstElementChild) mountMetrics();
      const primary = [
        () => {
          hero.querySelector('.stats-week-strip').innerHTML = buildWeek();
          body.classList.remove('is-staging-week');
        },
        () => body.insertAdjacentHTML('beforeend', summary),
        () => {
          body.insertAdjacentHTML('beforeend', chart());
          onChartReady?.();
        },
        () => body.insertAdjacentHTML('beforeend', this.buildStatsGoalControls(goal)),
      ];
      const details = [() => {
        for (const section of this.buildStatsDetails({ stageCurve: true, plan: getScreenPlan() }).filter(Boolean)) {
          details.push(() => {
            body.insertAdjacentHTML('beforeend', section);
            const curve = body.lastElementChild.querySelector('template[data-stats-curve]');
            if (curve) details.unshift(() => curve.replaceWith(curve.content));
          });
        }
      }];
      const appendNext = () => {
        if (!this.dom.statsScreen.classList.contains('open') || body.firstElementChild !== hero) return;
        // 慢帧时优先补齐打卡和目标控件，避免把考期曲线与其他明细塞进同一帧。
        if (primary.length) {
          primary.shift()();
          if (performance.now() - started >= 300) {
            while (primary.length) primary.shift()();
          }
        } else {
          details.shift()();
        }
        this._statsEntryFrame = details.length ? requestAnimationFrame(appendNext) : null;
      };
      this._statsEntryFrame = requestAnimationFrame(appendNext);
    };
  }

  buildStatsActivity(map, now, todayKey, dateKeyOf) {
    // 近 14 日堆叠柱
    const days14 = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const key = dateKeyOf(d);
      const rec = map[key] || {};
      const a = rec.a || 0;
      days14.push({ key, a, c: Math.min(rec.c || 0, a), label: d.getDate(), isToday: key === todayKey });
    }
    const maxA = Math.max(1, ...days14.map(d => d.a));
    const barsHtml = days14.map(d => {
      const todayClass = d.isToday ? ' today' : '';
      if (d.a <= 0) {
        return `<div class="stats-bar-col empty${todayClass}" tabindex="0" data-stats-bar="${d.key.slice(5).replace('-', '/')} · 做 0 题 · 正确率 —" aria-label="${d.key}，做 0 题"><span class="stats-bar-label">${d.label}</span></div>`;
      }
      const h = Math.max(6, Math.round(d.a / maxA * 100));
      const cPct = Math.round(d.c / d.a * 100);
      return `
        <div class="stats-bar-col${todayClass}" tabindex="0" data-stats-bar="${d.key.slice(5).replace('-', '/')} · 做 ${d.a} 题 · 正确率 ${cPct}%" aria-label="${d.key}，做 ${d.a} 题，正确率 ${cPct}%" style="--bar-height:${h}%; --bar-correct:${cPct}%">
          <span class="stats-bar-value">${d.a}</span>
          <div class="stats-bar-stack"></div>
          <span class="stats-bar-label">${d.label}</span>
        </div>`;
    }).join('');

    return `
      <div class="stats-section stats-activity-section">
        <div class="stats-section-head">
          <svg class="ic" aria-hidden="true"><use href="#i-grid"></use></svg>
          <span>近 14 日做题能量</span>
          <span class="stats-section-extra">绿=答对 · 红=答错</span>
        </div>
        <div class="stats-bar-chart"><output class="stats-chart-bubble" aria-live="polite" hidden></output>${barsHtml}</div>
      </div>`;
  }

  buildStatsDetails({ stageCurve = false, plan } = {}) {
    // 模考成绩走势（当前题库，最近 10 次）
    let trendHtml = '';
    const history = (this.getExamHistory() || []).slice(-10);
    if (history.length >= 2) {
      const pts = history.map((r, i) => {
        const x = (i / (history.length - 1)) * 100;
        const score = Math.max(0, Math.min(100, Math.round(r.score || 0)));
        return { x, y: 100 - score, score, t: r.t };
      });
      const linePts = pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      const dotsHtml = pts.map(p => `
        <span class="stats-trend-dot ${p.score >= 60 ? 'pass' : 'fail'}" style="left: ${p.x.toFixed(1)}%; top: ${p.y.toFixed(1)}%;"><b>${p.score}</b></span>`).join('');
      const dateHtml = pts.map(p => {
        const ts = Number(p.t);
        const dt = Number.isFinite(ts) && ts > 0 ? new Date(ts) : null;
        const lbl = dt && !isNaN(dt.getTime()) ? `${dt.getMonth() + 1}/${dt.getDate()}` : '--/--';
        return `<span class="stats-trend-date" style="left: ${p.x.toFixed(1)}%;">${lbl}</span>`;
      }).join('');
      trendHtml = `
        <div class="stats-section">
          <div class="stats-section-head">
            <svg class="ic" aria-hidden="true"><use href="#i-zap"></use></svg>
            <span>模考成绩走势</span>
            <span class="stats-section-extra">共 ${history.length} 次 · 虚线为 60 分及格线</span>
            <button type="button" class="stats-exam-hist-link" data-stats-open-exam-history="1">查看模考记录与错题 ›</button>
          </div>
          <div class="stats-trend-chart stats-interactive-curve" tabindex="0" role="img" aria-label="模考走势，左右方向键查看各次成绩" data-stats-points="${this.escapeHtml(JSON.stringify(pts.map(p => ({ x: p.x, y: p.y, label: new Date(Number(p.t)).toLocaleDateString(), value: p.score + ' 分' }))))}">
            ${this.buildStatsCurveProbe() }
            <svg class="stats-trend-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <defs><linearGradient id="stats-exam-area" x1="0" y1="0" x2="0" y2="1"><stop stop-color="var(--primary)" stop-opacity=".24"/><stop offset="1" stop-color="var(--primary)" stop-opacity="0"/></linearGradient></defs>
              <polygon points="0,100 ${linePts} 100,100" fill="url(#stats-exam-area)"/>
              <line class="stats-trend-passline" x1="0" y1="40" x2="100" y2="40" vector-effect="non-scaling-stroke"></line>
              <polyline class="stats-trend-line" points="${linePts}" vector-effect="non-scaling-stroke"></polyline>
            </svg>
            ${dotsHtml}
            ${dateHtml}
          </div>
        </div>`;
    } else if (history.length === 1) {
      const score = Math.max(0, Math.min(100, Math.round(history[0].score || 0)));
      trendHtml = `
        <div class="stats-section">
          <div class="stats-section-head">
            <svg class="ic" aria-hidden="true"><use href="#i-zap"></use></svg>
            <span>最近一次模考</span>
            <button type="button" class="stats-exam-hist-link" data-stats-open-exam-history="1">查看模考记录与错题 ›</button>
          </div>
          <div class="stats-trend-single">得分 <b class="${score >= 60 ? 'pass' : 'fail'}">${score} 分</b> · 再考一次即可生成走势图</div>
        </div>`;
    }

    // 本题库进度概览
    const bank = this.getCurrentBank();
    const bankName = this.escapeHtml(this.getBankShortName(bank));
    const bankTotal = this.getBankQuestionCount(bank);
    const answers = this.getCurrentBankAnswers();
    let bankAnswered = 0, bankCorrect = 0;
    Object.keys(answers).forEach(qid => {
      const r = answers[qid];
      if (r && r.answered) {
        bankAnswered++;
        if (r.isCorrect) bankCorrect++;
      }
    });
    const bankAcc = bankAnswered > 0 ? Math.round(bankCorrect / bankAnswered * 100) : 0;
    const wrongCounts = this.getCurrentBankWrongCounts();
    const bankWrong = Object.keys(wrongCounts).filter(k => wrongCounts[k] > 0).length;
    const favs = this.getCurrentBankFavorites();
    const bankFav = Object.keys(favs).filter(k => favs[k] === true).length;

    // T3: FSRS 记忆调度与考期倒计时规划卡片
    let fsrsPlanHtml = '';
    if (plan === undefined) plan = (typeof this.computeBankFsrsPlan === 'function') ? this.computeBankFsrsPlan() : null;
    if (plan) {
      const savedDate = this.escapeHtml((this.examPlanConfig && this.examPlanConfig.examDate) || '');
      const canEstimate = bankAnswered >= 20 && Number.isFinite(plan.currentPredictedScore);
      const curvePts = Array.isArray(plan.curve) ? plan.curve : [];
      const masteryPoly = curvePts.map((pt, i) => {
        const x = curvePts.length > 1 ? (i / (curvePts.length - 1)) * 100 : 50;
        const y = 100 - Math.max(0, Math.min(100, pt.masteryPct || 0));
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(' ');
      const scorePoly = curvePts.map((pt, i) => {
        const x = curvePts.length > 1 ? (i / (curvePts.length - 1)) * 100 : 50;
        const y = 100 - Math.max(0, Math.min(100, pt.predictedScore || 0));
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(' ');
      const labelsRow = curvePts.length >= 2
        ? `<div class="fsrs-curve-labels"><span>${this.escapeHtml(curvePts[0].label)}</span><span>${this.escapeHtml(curvePts[Math.floor(curvePts.length / 2)].label)}</span><span>${this.escapeHtml(curvePts[curvePts.length - 1].label)}</span></div>`
        : '';
      const curve = curvePts.length >= 2 ? `
      <div class="fsrs-curve-box">
        <div class="fsrs-curve-legend">
          <span><i style="background:var(--primary)"></i>预计掌握率 (${plan.currentMasteryPct}%→${plan.projectedMasteryPct}%)</span>
          ${canEstimate ? `<span><i style="background:var(--success)"></i>模拟预测分 (${plan.currentPredictedScore}→${plan.projectedScore}分)</span>` : ''}
        </div>
        <div class="stats-fsrs-plot stats-interactive-curve" tabindex="0" role="img" aria-label="FSRS 预测曲线，左右方向键查看每日预测" data-stats-points="${this.escapeHtml(JSON.stringify(curvePts.map((pt, i) => ({ x: i / (curvePts.length - 1) * 100, y: 100 - Math.max(0, Math.min(100, pt.masteryPct || 0)), label: pt.label, value: '掌握率 ' + pt.masteryPct + '%' + (canEstimate ? ' · 预测 ' + pt.predictedScore + ' 分' : '') }))))}">
        ${this.buildStatsCurveProbe()}
        <svg class="fsrs-curve-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id="stats-fsrs-area" x1="0" y1="0" x2="0" y2="1"><stop stop-color="var(--primary)" stop-opacity=".24"/><stop offset="1" stop-color="var(--primary)" stop-opacity="0"/></linearGradient></defs>
          <polygon points="0,100 ${masteryPoly} 100,100" fill="url(#stats-fsrs-area)"/>
          <line x1="0" y1="40" x2="100" y2="40" stroke="var(--line)" stroke-dasharray="2,2" vector-effect="non-scaling-stroke"></line>
          <polyline fill="none" stroke="var(--primary)" stroke-width="2" points="${masteryPoly}" vector-effect="non-scaling-stroke"></polyline>
          ${canEstimate ? `<polyline fill="none" stroke="var(--success)" stroke-width="2" points="${scorePoly}" vector-effect="non-scaling-stroke"></polyline>` : ''}
        </svg>
        </div>${labelsRow}
      </div>` : '';
      fsrsPlanHtml = `
      <div class="stats-section">
        <div class="stats-section-head">
          <svg class="ic" aria-hidden="true"><use href="#i-zap"></use></svg>
          <span>FSRS 记忆调度与考期规划</span>
          <span class="stats-section-extra">${plan.hasExamDate ? (plan.isExpired ? '考期已过' : ('距考期 ' + plan.daysLeft + ' 天')) : '默认 30 天节拍'}</span>
        </div>
        <div class="fsrs-plan-card">
          <div class="fsrs-date-row">
            <input id="fsrs-exam-date-input" class="fsrs-date-input" type="date" value="${savedDate}" aria-label="目标考试日期">
            <button id="fsrs-exam-save-btn" class="fsrs-btn-sm primary" type="button">设定考期</button>
            ${savedDate ? '<button id="fsrs-exam-clear-btn" class="fsrs-btn-sm" type="button">清除</button>' : ''}
          </div>
          <div class="fsrs-kpi-grid">
            <div class="fsrs-kpi-item"><strong>${plan.dailyNew}</strong><span>今日建议新题</span></div>
            <div class="fsrs-kpi-item"><strong>${plan.dailyReview}</strong><span>到期巩固复习</span></div>
            <div class="fsrs-kpi-item"><strong>${plan.projectedMasteryPct}%</strong><span>预计考前掌握率</span></div>
            <div class="fsrs-kpi-item"><strong>${canEstimate ? plan.projectedScore + ' 分' : '—'}</strong><span>${canEstimate ? '考前模拟预测分' : '满 20 题后估算'}</span></div>
          </div>
          ${stageCurve && curve ? '<template data-stats-curve>' + curve + '</template>' : curve}
        </div>
      </div>`;
    }

    const bankProgress = `
      <div class="stats-section">
        <div class="stats-section-head">
          <svg class="ic" aria-hidden="true"><use href="#i-book"></use></svg>
          <span>本题库进度 · ${bankName}</span>
        </div>
        <div class="stats-total-grid bank">
          <div class="stats-total-item"><strong>${bankAnswered}<i>/${bankTotal}</i></strong><span>已做题数</span></div>
          <div class="stats-total-item correct"><strong>${bankAcc}%</strong><span>正确率</span></div>
          <div class="stats-total-item wrong"><strong>${bankWrong}</strong><span>待攻克错题</span></div>
          <div class="stats-total-item star"><strong>${bankFav}</strong><span>收藏</span></div>
        </div>
      </div>`;
    return [trendHtml, fsrsPlanHtml, bankProgress + this.renderStatsChapterMatrix(bank, answers)];
  }

  buildStatsGoalControls(goal) {
    return `
      <div class="stats-section">
        <div class="stats-section-head">
          <svg class="ic" aria-hidden="true"><use href="#i-target"></use></svg>
          <span>每日目标</span>
        </div>
        <div class="stats-goal-row">
          <button id="stats-goal-minus" class="stats-goal-btn" type="button" aria-label="减少目标题数">−</button>
          <div class="stats-goal-value">${goal > 0 ? goal + ' 题 / 天' : '已关闭'}</div>
          <button id="stats-goal-plus" class="stats-goal-btn" type="button" aria-label="增加目标题数">+</button>
        </div>
        <div class="stats-goal-hint">达成目标当日打卡才点亮 · 调整步长 10 题 · 设为 0 关闭目标（仅统计不作要求）</div>
      </div>`;
  }
}, {
  inputs: 'dailyStatsMap dom examPlanConfig',
  state: '_statsEntryFrame dailyGoal',
  elements: 'statsBody statsScreen',
  services: 'buildStatsBankMastery buildStatsCurveProbe calcStreak computeBankFsrsPlan emit escapeHtml' + ' ' +
    'getBankFsrsMap getBankQuestionCount getBankShortName getCurrentBank getCurrentBankAnswers' + ' ' +
    'getCurrentBankFavorites getCurrentBankWrongCounts getExamHistory getTodayKey' + ' ' +
    'renderStatsChapterMatrix saveDailyGoal stopSpeaking'
});
