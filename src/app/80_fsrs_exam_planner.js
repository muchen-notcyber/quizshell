// [分片→app.js] FSRS-4.5 记忆调度、考期计划、隐形考官抽测、错题卡导出；QuizApp 类在此收尾并挂到 window｜只改分片；改完 npm run build:app
  // ================= 🧠 T3: FSRS-4.5 记忆调度与考期倒计时 =================
  loadExamPlanConfig() {
    const raw = safeStorage.getJSON('quiz_exam_plan_v1', null);
    if (raw && typeof raw === 'object') {
      const updatedAt = Number(raw.updatedAt);
      return {
        examDate: typeof raw.examDate === 'string' ? raw.examDate.slice(0, 16) : '',
        retention: (Number(raw.retention) >= 0.7 && Number(raw.retention) <= 0.98) ? Number(raw.retention) : 0.9,
        updatedAt: (Number.isFinite(updatedAt) && updatedAt > 0) ? updatedAt : 0
      };
    }
    return { examDate: '', retention: 0.9, updatedAt: 0 };
  }

  saveExamPlanConfig() {
    safeStorage.set('quiz_exam_plan_v1', JSON.stringify(this.examPlanConfig || { examDate: '', retention: 0.9 }));
  }

  setExamPlanDate(dateStr) {
    const clean = String(dateStr || '').trim().slice(0, 16);
    const parsed = clean ? new Date(clean + 'T12:00:00') : null;
    if (clean && (!/^\d{4}-\d{2}-\d{2}$/.test(clean) || clean.startsWith('0000-') ||
        !Number.isFinite(parsed.getTime()) || parsed.getFullYear() !== Number(clean.slice(0, 4)) ||
        parsed.getMonth() + 1 !== Number(clean.slice(5, 7)) || parsed.getDate() !== Number(clean.slice(8, 10)))) {
      this.showToast('日期格式无效，请选择 YYYY-MM-DD');
      return;
    }
    this.examPlanConfig = Object.assign({ retention: 0.9 }, this.examPlanConfig || {}, { examDate: clean, updatedAt: Date.now() });
    this.saveExamPlanConfig();
    this.renderStatsScreen();
    this.showToast(clean ? `已设定目标考期：${clean}` : '已清除目标考期设定');
  }

  getBankFsrsMap(bankId = this.currentBankId) {
    if (!bankId) return {};
    if (!this.userFsrsMap) this.userFsrsMap = {};
    if (!Object.prototype.hasOwnProperty.call(this.userFsrsMap, bankId)) {
      if (typeof this.loadBankData === 'function') this.loadBankData(bankId);
      if (!Object.prototype.hasOwnProperty.call(this.userFsrsMap, bankId)) {
        const idbFsrs = (window.ShellUserStore && typeof window.ShellUserStore.getSync === 'function')
          ? window.ShellUserStore.getSync(`fsrs:${bankId}`, null)
          : null;
        this.userFsrsMap[bankId] = (idbFsrs && typeof idbFsrs === 'object' && !Array.isArray(idbFsrs))
          ? idbFsrs
          : (safeStorage.getJSON(`quiz_fsrs_v1_${bankId}`, {}) || {});
      }
    }
    return this.userFsrsMap[bankId];
  }

  getFsrsCard(qId, bankId = this.currentBankId) {
    if (!qId || !bankId) return null;
    const map = this.getBankFsrsMap(bankId);
    return map[qId] || null;
  }

  recordFsrsReview(qId, ratingInput, bankId = this.currentBankId) {
    if (!qId || !bankId || !window.FSRSEngine || typeof window.FSRSEngine.schedule !== 'function') return null;
    const map = this.getBankFsrsMap(bankId);
    const book = this.learningBook(bankId);
    const reviewedAt = Math.max(Date.now(), (book.deleted[qId] || 0) + 1, book.clearedAt + 1);
    const next = window.FSRSEngine.schedule(map[qId] || null, ratingInput, reviewedAt, {
      requestRetention: (this.examPlanConfig && this.examPlanConfig.retention) || 0.9
    });
    map[qId] = next;
    this.saveBankFsrs(bankId);
    return next;
  }

  saveBankFsrs(bankId = this.currentBankId) {
    if (!bankId) return;
    if (!this._saveFsrsTimers) this._saveFsrsTimers = new Map();
    const key = String(bankId);
    if (this._saveFsrsTimers.has(key)) clearTimeout(this._saveFsrsTimers.get(key));
    this._saveFsrsTimers.set(key, setTimeout(() => {
      this._saveFsrsTimers.delete(key);
      this.flushSaveBankFsrs(bankId);
    }, 250));
  }

  flushSaveBankFsrs(bankId = this.currentBankId) {
    if (!bankId || !this.userFsrsMap || !Object.prototype.hasOwnProperty.call(this.userFsrsMap, bankId)) return;
    if (this._saveFsrsTimers && this._saveFsrsTimers.has(String(bankId))) {
      clearTimeout(this._saveFsrsTimers.get(String(bankId)));
      this._saveFsrsTimers.delete(String(bankId));
    }
    const data = this.userFsrsMap[bankId] || {};
    if (window.ShellUserStore && typeof window.ShellUserStore.set === 'function') {
      window.ShellUserStore.set(`fsrs:${bankId}`, data, `quiz_fsrs_v1_${bankId}`);
    } else {
      safeStorage.set(`quiz_fsrs_v1_${bankId}`, JSON.stringify(data));
    }
    if (typeof this.markSyncDirty === 'function') this.markSyncDirty(bankId, 'fsrs');
  }

  sanitizeBackupFsrs(obj) {
    const out = {};
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
    const fin = (v, min, max, def = 0) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
    };
    Object.keys(obj).forEach(qid => {
      const c = obj[qid];
      if (!c || typeof c !== 'object') return;
      out[qid] = {
        state: (c.state === 'learning' || c.state === 'review' || c.state === 'relearning') ? c.state : 'new',
        stability: fin(c.stability, 0, 36500, 0),
        difficulty: fin(c.difficulty, 0, 10, 0),
        elapsedDays: fin(c.elapsedDays, 0, 36500, 0),
        scheduledDays: fin(c.scheduledDays, 0, 36500, 0),
        reps: Math.floor(fin(c.reps, 0, 1000000, 0)),
        lapses: Math.floor(fin(c.lapses, 0, 1000000, 0)),
        due: fin(c.due, 0, Number.MAX_SAFE_INTEGER, 0),
        lastReview: fin(c.lastReview, 0, Number.MAX_SAFE_INTEGER, 0)
      };
    });
    return out;
  }

  getBankExamDate(bankId = this.currentBankId) {
    return this.learningBook(bankId).prefs.date || this.examPlanConfig?.examDate || '';
  }

  computeBankFsrsPlan(bankId = this.currentBankId) {
    const bank = (this.banks && this.banks.find(b => String(b.id) === String(bankId))) || this.getCurrentBank();
    if (!bank || !window.FSRSEngine || typeof window.FSRSEngine.planExamStudy !== 'function') return null;
    if (typeof this.loadBankData === 'function') this.loadBankData(bank.id);
    const total = this.getBankQuestionCount(bank);
    const answers = (this.userAnswersMap && this.userAnswersMap[bank.id]) || {};
    const fsrsMap = this.getBankFsrsMap(bank.id);
    const now = Date.now();
    let answered = 0, correct = 0, mastered = 0, due = 0, wrong = 0;
    const cards = [];
    // Question updates can remove IDs while preserving their historical data.
    // Metadata-only banks cannot be checked until their questions are hydrated.
    const validIds = bank._lazyStub ? null : new Set((bank.questions || []).map(q => String(q.id)));
    Object.keys(answers).forEach(qid => {
      if (validIds && !validIds.has(qid)) return;
      const r = answers[qid];
      if (r && r.answered) {
        answered++;
        if (r.isCorrect) {
          correct++;
          mastered++;
        } else {
          wrong++;
        }
      }
    });
    Object.keys(fsrsMap).forEach(qid => {
      if (validIds && !validIds.has(qid)) return;
      const c = fsrsMap[qid];
      if (c && c.lastReview > 0) {
        cards.push(c);
        if (c.due > 0 && c.due <= now) due++;
      }
    });
    const recentAcc = answered > 0 ? (correct / answered) : 0.72;
    return window.FSRSEngine.planExamStudy({
      totalQuestions: total,
      answeredCount: answered,
      masteredCount: mastered,
      dueCount: due,
      wrongCount: wrong,
      examDate: this.getBankExamDate(bank.id),
      recentAccuracy: recentAcc,
      fsrsCards: cards,
      now
    });
  }

  // ---------- 3. 🕵️ “隐形考官”智能抽测 (Stealth Exam) ----------
  pickStealthExamQuestion() {
    const bank = this.getCurrentBank();
    if (!bank || !bank.questions || bank.questions.length < 5) return null;
    const answers = this.getCurrentBankAnswers();
    const curQ = this.getCurrentQuestion();

    // 候选池：历史答对且置信度为 mastered 或 answered 的题目
    const candidates = bank.questions.filter(q => {
      if (curQ && String(q.id) === String(curQ.id)) return false;
      const ans = answers[q.id];
      const isGood = (ans && ans.answered && ans.isCorrect);
      return isGood;
    });

    if (candidates.length === 0) return null;
    const picked = candidates[Math.floor(Math.random() * candidates.length)];
    return picked;
  }

  triggerStealthExamIfDue() {
    if (this.activePracticeRound() || !this.stealthExamEnabled || this.examSession || this.isReciteMode) return null;
    this._stealthStreak = (this._stealthStreak || 0) + 1;
    if (this._stealthStreak >= this.stealthExamInterval) {
      const stealthQ = this.pickStealthExamQuestion();
      if (stealthQ) {
        this._stealthStreak = 0;
        stealthQ._isStealth = true;
        return stealthQ;
      }
    }
    return null;
  }

  evaluateStealthTest(isPass) {
    if (!this._activeStealthQuestion) return;
    const q = this._activeStealthQuestion;
    this._viewingStealthQuestion = q;
    this._activeStealthQuestion = null;
    if (isPass) {
      this.showStealthNotification(true, '🎯 隐形考官抽测通过！检索防遗忘成功，长效记忆已稳固！');
    } else {
      this.showStealthNotification(false, '⚠️ 隐形考官捕捉到遗忘！此前掌握的题目现已生疏，已转入高危攻坚池！');
      if (this.getQuestionCause(q.id) !== 'concept') {
        this.setQuestionCause(q.id, 'concept');
      }
    }
  }

  showStealthNotification(isSuccess, text) {
    if (typeof document === 'undefined' || !document.body) return;
    let toast = document.getElementById('stealth-exam-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'stealth-exam-toast';
      toast.className = 'stealth-exam-toast';
      document.body.appendChild(toast);
    }
    toast.className = `stealth-exam-toast ${isSuccess ? 'is-success' : 'is-warning'} show`;
    toast.innerHTML = `<span>${this.escapeHtml(text)}</span>`;
    if (this._stealthToastTimer) clearTimeout(this._stealthToastTimer);
    this._stealthToastTimer = setTimeout(() => {
      this._stealthToastTimer = null;
      if (toast) toast.classList.remove('show');
    }, 3600);
  }

  // 本地日期与学习偏好读取供统计、迁移和考期设置共用。
  getTodayDateString() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  getDailyTaskTarget(bankId = this.currentBankId) {
    const target = Number(safeStorage.get(`quiz_daily_task_target_v1_${bankId}`) || 0);
    return [5, 15, 30, 50].includes(target) ? target : 0;
  }

  // ---------- 5. 📸 一键精致错题卡片导出 (Export Wrong Card) ----------
  openWrongCardModal(q) {
    if (!q) q = this.getCurrentQuestion();
    if (!q || !this.dom.wrongCardModal) return;
    this.dom.wrongCardModal.classList.add('open');
    if (this.dom.wrongCardLoading) this.dom.wrongCardLoading.style.display = 'flex';
    if (this.dom.wrongCardCanvas) this.dom.wrongCardCanvas.style.display = 'none';

    setTimeout(() => {
      this.renderMistakeCardCanvas(q);
    }, 60);
  }

  renderMistakeCardCanvas(q) {
    const canvas = this.dom.wrongCardCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const answers = this.getCurrentBankAnswers();
    const rec = answers[q.id] || {};
    const bank = this.getCurrentBank() || { name: '轮机题库' };
    const causes = (this.userCausesMap && this.userCausesMap[this.currentBankId]) || {};
    const cause = causes[q.id] || rec.cause || null;

    const W = 750;
    const scale = 2; // 2x Retina 高清
    const padding = 36;
    const contentW = W - padding * 2;

    // 清洗富文本 HTML 标签与实体符号
    const cleanHtml = (text) => {
      if (!text) return '';
      return String(text)
        .replace(/<br\s*[\/]?>/gi, '\n')
        .replace(/<\/p>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/&amp;/gi, '&')
        .replace(/\n\s*\n/g, '\n')
        .trim();
    };

    // 智能中文与英文单词折行
    const wrapText = (text, maxWidth, font) => {
      ctx.font = font;
      const str = String(text || '');
      const lines = [];
      let currentLine = '';

      for (let i = 0; i < str.length; i++) {
        const char = str[i];
        if (char === '\n') {
          lines.push(currentLine);
          currentLine = '';
          continue;
        }
        const testLine = currentLine + char;
        const width = ctx.measureText(testLine).width;
        if (width > maxWidth && currentLine.length > 0) {
          lines.push(currentLine);
          currentLine = char;
        } else {
          currentLine = testLine;
        }
      }
      if (currentLine) lines.push(currentLine);
      return lines.length > 0 ? lines : [''];
    };

    let totalH = 40 + 70 + 20; // 顶部品牌 Header

    // 题型识别
    const typeLabelMap = {
      single: '单选题',
      multiple: '多选题',
      judge: '判断题',
      blank: '填空题',
      essay: '问答/名词解释'
    };
    const typeLabel = typeLabelMap[q.type] || '试题';

    // 测量清洗后的题干
    const cleanStem = cleanHtml(q.question || '');
    const stemLines = wrapText(`【${typeLabel}】${cleanStem}`, contentW - 32, 'bold 25px "PingFang SC", "Microsoft YaHei", sans-serif');
    const stemH = Math.max(76, stemLines.length * 36 + 32);
    totalH += stemH + 20;

    // 测量中间内容区 (选项 / 填空 / 采分点)，同步接入当前选项展示映射
    const optView = this.getQuestionDisplayView(q);
    const options = optView.options;
    const blanks = q.blanks || [];
    const points = q.points || [];
    const userSelectedSet = this.extractAnswerKeySet(rec.selected);
    const canonicalAns = (typeof this.resolveCanonicalAnswerKeys === 'function') ? this.resolveCanonicalAnswerKeys(q) : '';
    const correctAnswerSet = this.extractAnswerKeySet(canonicalAns || q.answer);
    const rawCorrectStr = Array.isArray(q.answer) ? q.answer.join('') : String(q.answer || '');
    const displayAnsStr = optView.displayAnswer || rawCorrectStr;

    const optHeights = [];

    if (q.type === 'blank' && blanks.length > 0) {
      blanks.forEach((ans, bi) => {
        const cleanAns = cleanHtml(ans);
        const bLines = wrapText(`空位 (${bi + 1}) 参考填入: ${cleanAns}`, contentW - 40, '22px "PingFang SC", "Microsoft YaHei", sans-serif');
        const bH = Math.max(50, bLines.length * 32 + 20);
        optHeights.push({ h: bH, lines: bLines, isBlank: true });
        totalH += bH + 10;
      });
    } else if (q.type === 'essay' && points.length > 0) {
      points.forEach((pt, pi) => {
        const ptTitle = pt.t ? `${cleanHtml(pt.t)}: ` : `要点 (${pi + 1}): `;
        const ptLines = wrapText(`${ptTitle}${cleanHtml(pt.v || '')}`, contentW - 40, '21px "PingFang SC", "Microsoft YaHei", sans-serif');
        const ptH = Math.max(54, ptLines.length * 30 + 22);
        optHeights.push({ h: ptH, lines: ptLines, isPoint: true });
        totalH += ptH + 10;
      });
    } else if (options.length > 0) {
      options.forEach(opt => {
        const optText = cleanHtml(opt.text || (opt.rawOption && opt.rawOption.val) || '');
        const optLines = wrapText(`${opt.displayKey}. ${optText}`, contentW - 150, '22px "PingFang SC", "Microsoft YaHei", sans-serif');
        const optH = Math.max(52, optLines.length * 32 + 22);
        optHeights.push({ h: optH, lines: optLines, key: opt.origKey });
        totalH += optH + 12;
      });
    }

    // 测量核心解析
    const cleanAnalysis = cleanHtml(q.analysis || (displayAnsStr ? `标准答案：${displayAnsStr}` : '详见轮机工程规范与教材体系。'));
    const analysisLines = wrapText(cleanAnalysis, contentW - 40, '20px "PingFang SC", "Microsoft YaHei", sans-serif');
    const analysisH = Math.max(90, analysisLines.length * 30 + 64);
    totalH += analysisH + 24;

    // 测量 Footer
    totalH += 84;

    canvas.width = W * scale;
    canvas.height = totalH * scale;
    ctx.scale(scale, scale);

    // 1. 磨砂暗夜渐变背景
    const bgGrad = ctx.createLinearGradient(0, 0, 0, totalH);
    bgGrad.addColorStop(0, '#0f172a');
    bgGrad.addColorStop(1, '#1e293b');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, totalH);

    // 顶部柔光氛围
    ctx.fillStyle = 'rgba(14, 106, 216, 0.16)';
    ctx.beginPath();
    ctx.arc(W / 2, -100, 320, 0, Math.PI * 2);
    ctx.fill();

    // 2. 头部品牌
    let curY = 40;
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 28px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('QuizShell · 错题精析卡', padding, curY + 24);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(`${bank.name} · 第 ${this.currentIndex + 1} 题`, padding, curY + 54);

    let tagX = W - padding;
    if (cause) {
      const causeMap = { concept: '概念混淆', unmemorized: '生题未背', careless: '粗心审题' };
      const cText = `病因: ${causeMap[cause] || cause}`;
      ctx.font = 'bold 18px "PingFang SC", "Microsoft YaHei", sans-serif';
      const cW = ctx.measureText(cText).width + 20;
      tagX -= cW;
      ctx.fillStyle = 'rgba(239, 68, 68, 0.2)';
      this.drawRoundRect(ctx, tagX, curY + 12, cW, 30, 6);
      ctx.fillStyle = '#ef4444';
      ctx.fillText(cText, tagX + 10, curY + 34);
    }

    curY += 80;

    // 3. 题干卡片
    ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
    this.drawRoundRect(ctx, padding, curY, contentW, stemH, 16);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 24px "PingFang SC", "Microsoft YaHei", sans-serif';
    stemLines.forEach((line, i) => {
      ctx.fillText(line, padding + 16, curY + 34 + i * 36);
    });

    curY += stemH + 20;

    // 4. 选项 / 填空 / 要点渲染
    if (q.type === 'blank' || q.type === 'essay') {
      optHeights.forEach((info) => {
        ctx.fillStyle = 'rgba(16, 185, 129, 0.1)';
        this.drawRoundRect(ctx, padding, curY, contentW, info.h, 10);
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.4)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = '#34d399';
        ctx.font = '21px "PingFang SC", "Microsoft YaHei", sans-serif';
        info.lines.forEach((line, li) => {
          ctx.fillText(line, padding + 16, curY + 28 + li * 30);
        });
        curY += info.h + 10;
      });
    } else {
      options.forEach((opt, idx) => {
        const info = optHeights[idx];
        if (!info) return;
        const origKeyUpper = String(opt.origKey || '').toUpperCase();
        const isUserChoice = userSelectedSet.has(origKeyUpper);
        const isCorrectChoice = correctAnswerSet.has(origKeyUpper);

        let boxBg = 'rgba(255, 255, 255, 0.03)';
        let boxBorder = 'rgba(255, 255, 255, 0.08)';
        let textCol = '#cbd5e1';

        if (isCorrectChoice) {
          boxBg = 'rgba(16, 185, 129, 0.15)';
          boxBorder = '#10b981';
          textCol = '#34d399';
        } else if (isUserChoice) {
          boxBg = 'rgba(239, 68, 68, 0.15)';
          boxBorder = '#ef4444';
          textCol = '#f87171';
        }

        ctx.fillStyle = boxBg;
        this.drawRoundRect(ctx, padding, curY, contentW, info.h, 12);
        ctx.strokeStyle = boxBorder;
        ctx.lineWidth = isCorrectChoice || isUserChoice ? 2 : 1;
        ctx.stroke();

        ctx.fillStyle = textCol;
        ctx.font = '22px "PingFang SC", "Microsoft YaHei", sans-serif';
        info.lines.forEach((line, li) => {
          ctx.fillText(line, padding + 20, curY + 30 + li * 30);
        });

        if (isCorrectChoice) {
          ctx.fillStyle = '#10b981';
          ctx.font = 'bold 20px "PingFang SC", "Microsoft YaHei", sans-serif';
          ctx.fillText('✓ 正确', W - padding - 74, curY + info.h / 2 + 7);
        } else if (isUserChoice) {
          ctx.fillStyle = '#ef4444';
          ctx.font = 'bold 20px "PingFang SC", "Microsoft YaHei", sans-serif';
          ctx.fillText('✕ 你的选择', W - padding - 105, curY + info.h / 2 + 7);
        }

        curY += info.h + 12;
      });
    }

    curY += 10;

    // 5. 核心解析卡片
    ctx.fillStyle = 'rgba(14, 106, 216, 0.08)';
    this.drawRoundRect(ctx, padding, curY, contentW, analysisH, 16);
    ctx.strokeStyle = 'rgba(14, 106, 216, 0.3)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    const ansHeader = displayAnsStr ? `💡 考点直击 · 正确答案: ${displayAnsStr}` : '💡 核心要点解析';
    ctx.fillText(ansHeader, padding + 20, curY + 32);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '20px "PingFang SC", "Microsoft YaHei", sans-serif';
    analysisLines.forEach((line, i) => {
      ctx.fillText(line, padding + 20, curY + 66 + i * 30);
    });

    curY += analysisH + 20;

    // 6. 底部格言与时间戳
    ctx.fillStyle = '#64748b';
    ctx.font = '16px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('把每一次做错，都变成考场上不丢的每一分 · QuizShell 刷题壳', padding, curY + 24);

    const timeStr = new Date().toLocaleDateString();
    ctx.fillText(timeStr, W - padding - ctx.measureText(timeStr).width, curY + 24);

    if (this.dom.wrongCardLoading) this.dom.wrongCardLoading.style.display = 'none';

    // 移动端相册支持：同步更新 wrongCardImg
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const img = document.getElementById('wrong-card-img');
      if (img) {
        img.src = dataUrl;
        img.style.display = 'block';
        canvas.style.display = 'none';
      } else {
        canvas.style.display = 'block';
      }
    } catch (e) {
      canvas.style.display = 'block';
    }
  }

  drawRoundRect(ctx, x, y, width, height, radius) {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
    ctx.lineTo(x + width, y + height - radius);
    ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    ctx.lineTo(x + radius, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
    ctx.fill();
  }

  async downloadWrongCardImage() {
    const canvas = this.dom.wrongCardCanvas;
    if (!canvas) return;
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const fname = `错题卡片_${Date.now()}.png`;
      const bridge = window.__SecurityEngine;
      if (bridge && typeof bridge.saveFile === 'function') {
        try {
          const res = await Promise.resolve(bridge.saveFile(fname, dataUrl, 'image/png'));
          if (res === true) {
            this.showToast('请选择错题卡片保存位置 📸');
            return;
          }
          if (res && typeof res === 'object') {
            if (res.canceled) {
              this.showToast('已取消保存');
              return;
            }
            if (res.ok) {
              this.showToast('错题卡片已保存 📸');
              return;
            }
            if (res.error) {
              this.showToast('保存失败，可长按卡片另存为图片');
              return;
            }
          }
        } catch (bridgeErr) {
          Diag.push('wrongCard.save.bridge', bridgeErr);
        }
      }
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      this.showToast('错题卡片已保存 📸');
    } catch (e) {
      this.showToast('保存失败，可长按卡片另存为图片');
    }
  }

  copyWrongCardImage() {
    const canvas = this.dom.wrongCardCanvas;
    if (!canvas) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard && window.ClipboardItem) {
      canvas.toBlob(blob => {
        if (!blob) return;
        navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
          .then(() => this.showToast('错题卡已复制到剪贴板 📋'))
          .catch(() => this.showToast('浏览器限制复制，请点击“保存图片”'));
      });
    } else {
      this.showToast('请直接点击“保存图片”');
    }
  }
}

// 确保 QuizApp 在全局作用域可用（防止加壳后闭包隔离导致外部 new QuizApp 报错）
window.QuizApp = QuizApp;

