// ==========================================================================
// AI 助教 · 引导层：配置存取 / 每日限额 / 编排(缓存→请求→校验→落缓存)
// 设置界面(ai-settings-screen)与设置抽屉入口的绑定也在这里
// 必须最后加载：依赖 AIPrompts/AICache/AIClient/AIContext/AIUI
// ==========================================================================
(function () {
  'use strict';

  const CFG_KEYS = {
    enabled: 'ai_enabled',
    providerMode: 'ai_provider_mode',
    gatewayUrl: 'ai_gateway_url',
    baseUrl: 'ai_base_url',
    apiKey: 'ai_api_key',
    model: 'ai_model_text',
    visionModel: 'ai_vision_model',
    dailyLimit: 'ai_daily_limit',
    defaultMode: 'ai_default_mode',
    maxDurationMinutes: 'ai_max_duration_minutes',
    idleTimeoutSeconds: 'ai_idle_timeout_seconds',
    maxTokens: 'ai_max_tokens'
  };

  const PROVIDER_PRESETS = {
    deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', vmodel: '' },
    siliconflow: { label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-72B-Instruct', vmodel: 'Qwen/Qwen2.5-VL-72B-Instruct' },
    qwen: { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', vmodel: 'qwen-vl-plus' },
    zhipu: { label: '智谱开放平台', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', vmodel: 'glm-4v-flash' }
  };

  const DEFAULTS = {
    enabled: false,
    providerMode: 'custom',
    gatewayUrl: '',
    baseUrl: '',
    apiKey: '',
    model: '',
    visionModel: '',
    dailyLimit: 50,
    defaultMode: 'standard',
    maxDurationMinutes: 0,
    idleTimeoutSeconds: 300,
    maxTokens: 0
  };

  function generationSetting(value, fallback, max) {
    const n = Number(value);
    return value != null && value !== '' && Number.isInteger(n) && n >= 0 && n <= max ? n : fallback;
  }

  function defaultGatewayUrl() {
    try {
      const bc = window.__BRAND_CONFIG__;
      if (bc && bc.activationServerUrl) return String(bc.activationServerUrl).trim().replace(/\/+$/, '');
      if (window.ShellActivation && typeof window.ShellActivation.getSyncCredential === 'function') {
        const c = window.ShellActivation.getSyncCredential();
        if (c && c.serverUrl) return String(c.serverUrl).trim().replace(/\/+$/, '');
      }
    } catch (_) {}
    return '';
  }

  function loadCfg() {
    const c = Object.assign({}, DEFAULTS);
    try {
      if (window.__safeStorage) {
        c.enabled = window.__safeStorage.get(CFG_KEYS.enabled) === 'true';
        const pm = window.__safeStorage.get(CFG_KEYS.providerMode);
        c.providerMode = pm === 'gateway' ? 'gateway' : 'custom';
        c.gatewayUrl = window.__safeStorage.get(CFG_KEYS.gatewayUrl) || defaultGatewayUrl() || '';
        c.baseUrl = window.__safeStorage.get(CFG_KEYS.baseUrl) || '';
        c.apiKey = window.__safeStorage.get(CFG_KEYS.apiKey) || '';
        c.model = window.__safeStorage.get(CFG_KEYS.model) || '';
        c.visionModel = window.__safeStorage.get(CFG_KEYS.visionModel) || '';
        const n = parseInt(window.__safeStorage.get(CFG_KEYS.dailyLimit) || '50', 10);
        if (Number.isFinite(n) && n > 0 && n <= 500) c.dailyLimit = n;
        const m = window.__safeStorage.get(CFG_KEYS.defaultMode);
        if (['quick', 'standard', 'deep'].includes(m)) c.defaultMode = m;
        c.maxDurationMinutes = generationSetting(window.__safeStorage.get(CFG_KEYS.maxDurationMinutes), 0, 1440);
        c.idleTimeoutSeconds = generationSetting(window.__safeStorage.get(CFG_KEYS.idleTimeoutSeconds), 300, 86400);
        c.maxTokens = generationSetting(window.__safeStorage.get(CFG_KEYS.maxTokens), 0, 1048576);
      }
    } catch (e) { if (window.__Diag) window.__Diag.push('ai.cfg.load', e); }
    return c;
  }

  function todayKey() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `ai_usage_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  const DEEP_STRUCTURED_FIELDS = [
    'examPoint', 'summary', 'correctReason', 'optionAnalysis',
    'pitfalls', 'knowledgePoints', 'principle', 'relatedPoints',
    'mnemonic', 'followUps', 'uncertain', 'plainExplanation', 'workedExample', 'nextTime'
  ];
  const PACK_META_KEYS = new Set(['format', 'version', 'model', 'bankId', 'meta']);

  function createAbortError(msg) {
    const err = new Error(msg || '请求已取消');
    err.name = 'AbortError';
    return err;
  }

  /**
   * 优先查询当前提示词版本缓存；未命中时按顺序回退查询历史兼容版本缓存。
   *
   * 参数:
   *   ctx: 题目上下文对象
   *   activeMode: 当前讲解模式
   *   isAborted: 取消判定回调，返回 true 时立即抛出取消错误
   * 返回:
   *   命中时返回 { hit, legacyCache }，未命中返回 null
   */
  async function lookupCachedExplanation(ctx, activeMode, isAborted) {
    const currentVer = (window.AIPrompts && window.AIPrompts.VERSION) || '';
    const k = window.AICache.key(ctx, activeMode);
    const hit = await window.AICache.get(k);
    if (isAborted && isAborted()) throw createAbortError('请求已取消');
    if (hit && hit.promptVersion === currentVer && hasExplanation(hit.json)) {
      return { hit, legacyCache: false };
    }
    const legacyVersions = (window.AIPrompts && Array.isArray(window.AIPrompts.LEGACY_VERSIONS))
      ? window.AIPrompts.LEGACY_VERSIONS
      : [];
    for (let i = 0; i < legacyVersions.length; i++) {
      const ver = legacyVersions[i];
      if (!ver || ver === currentVer) continue;
      const legacyKey = window.AICache.key(ctx, activeMode, ver);
      const legacyHit = await window.AICache.get(legacyKey);
      if (isAborted && isAborted()) throw createAbortError('请求已取消');
      if (legacyHit && hasExplanation(legacyHit.json)) {
        return { hit: legacyHit, legacyCache: true };
      }
    }
    return null;
  }

  function hasExplanation(json) {
    if (!json || typeof json !== 'object' || Array.isArray(json)) return false;
    const text = value => {
      if (typeof value === 'string') return value.trim().length > 0;
      if (Array.isArray(value)) return value.some(text);
      if (value && typeof value === 'object') return Object.keys(value).some(k => text(value[k]));
      return false;
    };
    return DEEP_STRUCTURED_FIELDS.some(field => text(json[field]));
  }

  /**
   * 清洗单个离线精讲条目：支持非空字符串与结构化精讲对象，避免对象被强转成 "[object Object]"。
   */
  function sanitizeDeepEntry(v) {
    if (typeof v === 'string') {
      const s = v.trim();
      return s || null;
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const hasContent = DEEP_STRUCTURED_FIELDS.some(field => {
        const fv = v[field];
        if (typeof fv === 'string') return fv.trim().length > 0;
        if (Array.isArray(fv)) return fv.length > 0;
        return Boolean(fv && typeof fv === 'object');
      });
      if (!hasContent) return null;
      return Object.assign({}, v);
    }
    return null;
  }

  // ---------- 本地数据包（App 目录 import/*.json，无需联网/无需重打包） ----------
  // 解析离线精讲包文本 → { entries: {qid: string|object}, meta } ；非法返回 null。
  // 兼容两种写法：标准包 {format:"deep_analysis", bankId?, entries:{qid:val}} 与裸映射 {qid:val}
  function parseDeepPack(text) {
    let obj;
    try { obj = JSON.parse(text); } catch (e) { return null; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const isEnvelope = Boolean(obj.entries && typeof obj.entries === 'object' && !Array.isArray(obj.entries));
    const raw = isEnvelope
      ? obj.entries
      : (obj.format ? null : obj); // 带 format 字段但缺 entries 视为坏包；否则当裸映射
    if (!raw || typeof raw !== 'object') return null;

    const topMeta = (obj.meta && typeof obj.meta === 'object' && !Array.isArray(obj.meta)) ? obj.meta : {};
    const rawBankId = obj.bankId != null ? obj.bankId : topMeta.bankId;
    const bankId = rawBankId != null && String(rawBankId).trim() ? String(rawBankId).trim() : '';

    const entries = {};
    Object.keys(raw).forEach(k => {
      if (!k) return;
      if (!isEnvelope && PACK_META_KEYS.has(k)) return;
      const cleaned = sanitizeDeepEntry(raw[k]);
      if (cleaned != null) entries[String(k)] = cleaned;
    });

    return Object.keys(entries).length
      ? {
          entries,
          meta: {
            version: obj.version || topMeta.version || 1,
            model: obj.model || topMeta.model || '',
            bankId
          }
        }
      : null;
  }

  // 把精讲包挂到题库题目上（支持 meta.bankId 与 bankId:qid 复合键防跨库串挂），返回成功条数
  function applyDeepPack(banks, entries, meta) {
    if (!Array.isArray(banks) || !entries || typeof entries !== 'object') return 0;
    const packBankId = meta && meta.bankId != null ? String(meta.bankId).trim() : '';
    let applied = 0;
    banks.forEach(b => {
      if (!b) return;
      const bid = b.id != null ? String(b.id) : '';
      if (packBankId && bid !== packBankId) return;
      (b.questions || []).forEach(q => {
        if (!q || q.id == null) return;
        const qid = String(q.id);
        const scopedKey = bid ? `${bid}:${qid}` : '';
        const t = (scopedKey && Object.prototype.hasOwnProperty.call(entries, scopedKey))
          ? entries[scopedKey]
          : ((packBankId || banks.length===1) && Object.prototype.hasOwnProperty.call(entries, qid) ? entries[qid] : null);
        if (t) { q.deepAnalysis = t; applied++; }
      });
    });
    return applied;
  }

  const AIAssistant = {
    cfg: loadCfg(),
    _abortFn: null,
    _followupAbortFn: null,
    _variantAbortFn: null,
    _explainToken: 0,
    _followupToken: 0,
    _variantToken: 0,
    _testingConnection: false,
    _lastCtx: null,
    _lastMode: 'standard',
    _conversationKey: '',
    _conversation: [],
    _lastExplanation: null,
    localPackApplied: 0,

    // 扫描 App 目录 import/*.json，装载离线精讲包；manual=true 时弹结果提示
    async scanLocalPacks(manual) {
      const bridge = window.__SecurityEngine;
      if (!bridge || typeof bridge.listImportFiles !== 'function') {
        if (manual) this.settingsStatus('当前环境无本地目录桥（需在 App 内使用）', 'err');
        return 0;
      }
      let files = [];
      try { files = JSON.parse(bridge.listImportFiles()) || []; } catch (e) { files = []; }
      let applied = 0;
      for (const f of files) {
        const text = bridge.readImportFile(f.name);
        if (!text) continue;
        const pack = parseDeepPack(text);
        if (!pack) {
          if (window.__Diag) window.__Diag.push('ai.localpack.skip', new Error('bad pack: ' + f.name));
          continue;
        }
        applied += applyDeepPack((window.app && window.app.banks) || [], pack.entries, pack.meta);
      }
      this.localPackApplied = applied;
      this.updateLocalPackStatus();
      const app = window.app;
      if (applied > 0 && app && typeof app.renderCurrentQuestion === 'function'
        && !(app.examSession && app.examSession.view === 'running')) {
        try { app.renderCurrentQuestion(); } catch (e) { /* 渲染失败不影响装载 */ }
      }
      if (manual) {
        this.settingsStatus(applied > 0 ? `✅ 已装载 ${applied} 条离线精讲` : '目录里没有可用的精讲包', applied > 0 ? 'ok' : 'err');
        window.app && window.app.showToast && window.app.showToast(applied > 0 ? `离线精讲包已装载（${applied} 条）` : '未找到可用精讲包');
      }
      return applied;
    },

    updateLocalPackStatus() {
      const el = document.getElementById('ai-local-status');
      if (!el) return;
      const bridge = window.__SecurityEngine;
      const dir = bridge && typeof bridge.getImportDir === 'function' ? bridge.getImportDir() : '';
      el.textContent = this.localPackApplied > 0
        ? `✅ 已装载 ${this.localPackApplied} 条离线精讲（有包的题目解析区顶部直接显示）`
        : '未装载。把 build_deep_analysis.js 生成的 JSON 放进下方目录后点扫描';
      const pathEl = document.getElementById('ai-local-path');
      if (pathEl && dir) {
        pathEl.textContent = `目录：${dir}/　（adb push deep_analysis.json ${dir}/ 或用手机文件管理器放入）`;
      }
    },

    // ---------- 配置 ----------
    getEffectiveCfg() {
      const effective = Object.assign({}, this.cfg);
      if (effective.providerMode === 'gateway') {
        if (!effective.gatewayUrl) effective.gatewayUrl = defaultGatewayUrl() || '';
        effective.model = '';
        effective.visionModel = '';
      }
      return effective;
    },

    configured() {
      const c = this.getEffectiveCfg();
      if (!c.enabled) return false;
      if (c.providerMode === 'gateway') {
        return !!c.gatewayUrl;
      }
      return !!(c.baseUrl && c.apiKey && c.model);
    },

    saveCfg(patch) {
      const cleaned = Object.assign({}, patch || {});
      if (cleaned.gatewayUrl != null) cleaned.gatewayUrl = String(cleaned.gatewayUrl).trim().replace(/\/+$/, '');
      if (cleaned.baseUrl != null) cleaned.baseUrl = String(cleaned.baseUrl).trim().replace(/\/+$/, '');
      if (cleaned.apiKey != null && window.AIClient && window.AIClient.cleanApiKey) {
        cleaned.apiKey = window.AIClient.cleanApiKey(cleaned.apiKey);
      } else if (cleaned.apiKey != null) {
        cleaned.apiKey = String(cleaned.apiKey).replace(/[\r\n]+/g, '').trim().replace(/^Bearer\s+/i, '').trim();
      }
      if (cleaned.model != null) cleaned.model = String(cleaned.model).trim();
      if (cleaned.visionModel != null) cleaned.visionModel = String(cleaned.visionModel).trim();
      cleaned.maxDurationMinutes = generationSetting(cleaned.maxDurationMinutes ?? this.cfg.maxDurationMinutes, 0, 1440);
      cleaned.idleTimeoutSeconds = generationSetting(cleaned.idleTimeoutSeconds ?? this.cfg.idleTimeoutSeconds, 300, 86400);
      cleaned.maxTokens = generationSetting(cleaned.maxTokens ?? this.cfg.maxTokens, 0, 1048576);
      Object.assign(this.cfg, cleaned);
      const s = window.__safeStorage;
      if (!s) return;
      s.set(CFG_KEYS.enabled, this.cfg.enabled ? 'true' : 'false');
      s.set(CFG_KEYS.providerMode, this.cfg.providerMode || 'custom');
      s.set(CFG_KEYS.gatewayUrl, this.cfg.gatewayUrl || '');
      s.set(CFG_KEYS.baseUrl, this.cfg.baseUrl || '');
      s.set(CFG_KEYS.apiKey, this.cfg.apiKey || '');
      s.set(CFG_KEYS.model, this.cfg.model || '');
      s.set(CFG_KEYS.visionModel, this.cfg.visionModel || '');
      s.set(CFG_KEYS.dailyLimit, String(this.cfg.dailyLimit));
      s.set(CFG_KEYS.defaultMode, this.cfg.defaultMode || 'standard');
      s.set(CFG_KEYS.maxDurationMinutes, String(this.cfg.maxDurationMinutes));
      s.set(CFG_KEYS.idleTimeoutSeconds, String(this.cfg.idleTimeoutSeconds));
      s.set(CFG_KEYS.maxTokens, String(this.cfg.maxTokens));
      this.updateSettingsEntry();
      if (window.AIUI && typeof window.AIUI.refreshEntry === 'function') window.AIUI.refreshEntry();
    },

    // ---------- 限额 ----------
    usageToday() {
      try {
        return parseInt(window.__safeStorage.get(todayKey()) || '0', 10) || 0;
      } catch (e) { return 0; }
    },
    incrUsage() {
      window.__safeStorage.set(todayKey(), String(this.usageToday() + 1));
      this.updateSettingsEntry();
      if (window.AIUI && typeof window.AIUI.refreshEntry === 'function') window.AIUI.refreshEntry();
    },

    // ---------- 编排 ----------
    abortFollowup() {
      this._followupToken++;
      if (this._followupAbortFn) { try { this._followupAbortFn(); } catch (e) { /* 忽略 */ } this._followupAbortFn = null; }
    },

    abortVariant() {
      this._variantToken++;
      if (this._variantAbortFn) { try { this._variantAbortFn(); } catch (e) { /* 忽略 */ } this._variantAbortFn = null; }
    },

    abort() {
      this._explainToken++;
      if (this._abortFn) { try { this._abortFn(); } catch (e) { /* 忽略 */ } this._abortFn = null; }
      this.abortFollowup();
      this.abortVariant();
    },

    lastCtx() { return this._lastCtx; },

    setConversationContext(ctx, mode) {
      const key = window.AICache.key(ctx, mode || this._lastMode || 'standard');
      if (key !== this._conversationKey) {
        this._conversationKey = key;
        this._conversation = [];
        this._lastExplanation = null;
      }
      return key;
    },

    // 入口点击：未配置→设置页；配置好→面板+生成
    onEntryClick() {
      const ctx = window.AIContext.build();
      if (ctx.blocked === 'exam') { window.AIUI.openPanel(null, { blocked: 'exam' }); return; }
      if (ctx.sourceRecord && !ctx.answered) return window.app.openLessonHints(window.app.getCurrentQuestion());
      if (!this.configured()) { this.openSettings({ fromEntry: true }); return; }
      const open=()=>{
        if (ctx.sourceRecord) {
          const live=window.AIContext.build();
          if (!live.answered || live.bankId!==ctx.bankId || live.questionId!==ctx.questionId ||
              live.sourceRecord?.stamp!==ctx.sourceRecord.stamp) return;
        }
        this._lastCtx = ctx;
        window.AIUI.openPanel(null, { ctx });
      };
      if (!ctx.sourceRecord) return open();
      window.app.showConfirm({title:'请求本题讲解',message:'缓存未命中时，将发送本题题干、选项、章节与库名、题库答案、解析、争议依据、本题作答和错题情况。追问还会发送输入及同题对话。不发送个人笔记或图片。',confirmText:'继续',onConfirm:open});
    },

    async explain(mode, opts) {
      opts = opts || {};
      this.abort();
      const myToken = ++this._explainToken;
      const ctx = opts.ctx || window.AIContext.build();
      if (ctx.blocked === 'exam' || window.app?.examSession?.view==='running') throw new Error('模考进行中，AI 已禁用');
      if (ctx.sourceRecord && !ctx.answered) throw new Error('未作答时仅提供本地提示');
      if (ctx.error) throw new Error(ctx.error);
      if (!this.configured()) { window.AIUI.renderUnconfigured(); throw new Error('请先配置 API'); }
      this._lastCtx = ctx;
      this._lastMode = mode || this.cfg.defaultMode || 'standard';
      const activeMode = this._lastMode;
      this.setConversationContext(ctx, activeMode);
      this._conversation = [];
      this._lastExplanation = null;

      // 先查本地缓存（优先当前版本，其次兼容旧版缓存；命中缓存不消耗每日额度，也不自动按新标准重生成）
      const k = window.AICache.key(ctx, activeMode);
      if (!opts.force) {
        const found = await lookupCachedExplanation(ctx, activeMode, () => myToken !== this._explainToken);
        if (found) {
          if (ctx.sourceRecord) ctx.generatedAt = found.hit.createdAt;
          this._lastExplanation = found.hit.json;
          return {
            json: found.hit.json,
            raw: found.hit.raw,
            fromCache: true,
            legacyCache: found.legacyCache,
            cachedAt: found.hit.createdAt,
            ctx
          };
        }
      }
      if (myToken !== this._explainToken) throw createAbortError('请求已取消');

      if (window.navigator?.onLine===false) throw new Error('当前离线，可查看题库原文、笔记和本地精选');
      const used = this.usageToday();
      if (used >= this.cfg.dailyLimit) {
        return { limitReached: true, used, limit: this.cfg.dailyLimit, ctx };
      }

      const messages = [
        { role: 'system', content: window.AIPrompts.systemPrompt(activeMode, ctx.answered, ctx) },
        { role: 'user', content: window.AIPrompts.userPrompt(ctx, activeMode) }
      ];
      const raw = await window.AIClient.chat(this.getEffectiveCfg(), messages, {
        onAbort: fn => {
          if (myToken !== this._explainToken) { try { fn(); } catch (_) {} return; }
          this._abortFn = fn;
        },
        abortedMessage: '请求已取消',
        // 流式增量转发至 UI 实时逐字/分卡渲染，并同步刷新进度字数
        onDelta: (d, full, reasoning) => {
          if (myToken !== this._explainToken) return;
          if (typeof opts.onStreamDelta === 'function') {
            try { opts.onStreamDelta(d, full, reasoning); } catch (_) {}
          }
          const el = document.getElementById('ai-load-progress');
          if (!el) return;
          if (full && full.length > 0) {
            el.textContent = `已生成 ${full.length} 字`;
          } else if (reasoning && reasoning.length > 0) {
            el.textContent = `模型思考中（${reasoning.length} 字）…`;
          }
        }
      });
      if (myToken === this._explainToken) this._abortFn = null;
      if (myToken !== this._explainToken) throw createAbortError('请求已取消');

      let json;
      let rawFallback = false;
      try {
        json = window.AIClient.extractJson(raw);
      } catch (parseErr) {
        const cleanRaw = window.AIClient && typeof window.AIClient.stripThinkTags === 'function'
          ? window.AIClient.stripThinkTags(raw)
          : String(raw || '').replace(/<(?:think|thinking|thought)>[\s\S]*?<\/(?:think|thinking|thought)>/gi, '').trim();
        if (cleanRaw.length > 0 && !/^\s*(?:\{|\[|```)/.test(cleanRaw)) {
          // 降级兜底：部分模型直接输出了自然语言讲解而非 JSON，直接展示纯文本解析而非报错失败；若明确是半截 JSON，则抛出截断错误
          rawFallback = true;
          json = {
            answerConflict: false,
            summary: cleanRaw
          };
        } else {
          throw parseErr;
        }
      }

      if (!hasExplanation(json)) throw new Error('模型没有给出有效讲解，请重新生成或检查模型设置');

      if (myToken !== this._explainToken) throw createAbortError('请求已取消');
      if (ctx.sourceRecord) ctx.generatedAt=Date.now();
      this._lastExplanation = json;
      this.incrUsage();
      if (!rawFallback) {
        await window.AICache.put(k, {
          json, raw, mode: activeMode,
          promptVersion: window.AIPrompts.VERSION,
          createdAt: Date.now()
        });
        if (myToken !== this._explainToken) throw createAbortError('请求已取消');
      }
      return { json, raw, fromCache: false, rawFallback, ctx };
    },

    async followup(question, onDelta, mode, fallbackJson, opts) {
      opts = opts || {};
      this.abortFollowup();
      const myToken = ++this._followupToken;
      const liveCtx = window.AIContext.build();
      if (liveCtx && liveCtx.blocked === 'exam') throw new Error('模考进行中，AI 已禁用');
      const ctx = opts.ctx || this._lastCtx || liveCtx;
      if (ctx?.sourceRecord && !ctx.answered) throw new Error('未作答时仅提供本地提示');
      if (!ctx || ctx.error) throw new Error((ctx && ctx.error) || '当前没有题目');
      if (!this.configured()) throw new Error('请先配置 API');
      const used = this.usageToday();
      if (used >= this.cfg.dailyLimit) throw new Error(`已达今日上限（${used}/${this.cfg.dailyLimit}）`);
      let prevJson = '';
      const activeMode = mode || this._lastMode || this.cfg.defaultMode || 'standard';
      this.setConversationContext(ctx, activeMode);
      this._lastCtx = ctx;
      let srcJson = this._lastExplanation || fallbackJson || null;
      if (!srcJson) {
        const found = await lookupCachedExplanation(ctx, activeMode, () => myToken !== this._followupToken);
        if (found && found.hit) srcJson = found.hit.json;
      }
      if (myToken !== this._followupToken) throw createAbortError('请求已取消');
      if (srcJson) {
        try { prevJson = JSON.stringify(srcJson).slice(0, 6000); } catch (e) { prevJson = ''; }
      }
      const asked = String(question || '').trim().slice(0, 1200);
      if (!asked) throw new Error('请输入想问的问题');
      // 只带同题最近几轮完整问答；限制上下文，避免追问越久请求越慢。
      const history = [];
      let historyChars = 0;
      for (let i = this._conversation.length - 1; i >= 0; i--) {
        const turn = this._conversation[i];
        const cost = turn.question.length + turn.answer.length;
        if (history.length >= 4 || historyChars + cost > 8000) break;
        history.unshift(turn);
        historyChars += cost;
      }
      const messages = [
        { role: 'system', content: window.AIPrompts.followupSystem() },
        { role: 'user', content: window.AIPrompts.followupUser(ctx, prevJson, history.length ? '请结合本题与解析，继续回答后续追问。' : asked) }
      ];
      history.forEach(turn => {
        messages.push({ role: 'user', content: turn.question });
        messages.push({ role: 'assistant', content: turn.answer });
      });
      if (history.length) messages.push({ role: 'user', content: asked });
      const text = await window.AIClient.chat(this.getEffectiveCfg(), messages, {
        maxTokens: 1800,
        onAbort: fn => {
          if (myToken !== this._followupToken) { try { fn(); } catch (_) {} return; }
          this._followupAbortFn = fn;
        },
        abortedMessage: '请求已取消',
        onDelta: typeof onDelta === 'function'
          ? (d, full, reasoning) => {
            if (myToken !== this._followupToken) return;
            onDelta(d, full, reasoning);
          }
          : undefined
      });
      if (myToken === this._followupToken) this._followupAbortFn = null;
      if (myToken !== this._followupToken) throw createAbortError('请求已取消');
      const cleaned = window.AIClient && typeof window.AIClient.stripThinkTags === 'function'
        ? window.AIClient.stripThinkTags(text)
        : String(text || '');
      if (!cleaned.trim()) throw new Error('模型未返回有效回答，请重试');
      this.incrUsage();
      this._conversation.push({ question: asked, answer: cleaned.slice(0, 6000) });
      this._conversation = this._conversation.slice(-4);
      return cleaned;
    },

    /**
     * T5: 基于当前题目的核心考点生成 1 道同考点变式反测单选题
     * @param {Object} [opts] { ctx }
     * @returns {Promise<{stem:string, options:Array<{key:string, text:string}>, answer:string, keyPoint:string, explanation:string}>}
     */
    async generateVariant(opts) {
      opts = opts || {};
      this.abortVariant();
      const myToken = ++this._variantToken;
      const liveCtx = (window.AIContext && window.AIContext.build) ? window.AIContext.build() : null;
      if (liveCtx && liveCtx.blocked === 'exam') throw new Error('模考进行中，AI 已禁用');
      const ctx = opts.ctx || this._lastCtx || liveCtx;
      if (ctx?.sourceRecord && !ctx.answered) throw new Error('未作答时仅提供本地提示');
      if (!ctx || ctx.error) throw new Error((ctx && ctx.error) || '当前没有题目');
      if (!this.configured()) throw new Error('请先启用并配置 AI 服务或体验网关');
      const used = this.usageToday();
      if (used >= this.cfg.dailyLimit) throw new Error(`已达今日上限（${used}/${this.cfg.dailyLimit}）`);
      if (!window.AIPrompts || typeof window.AIPrompts.buildVariantPrompt !== 'function') {
        throw new Error('AI 变式题模块尚未就绪');
      }

      const promptPair = window.AIPrompts.buildVariantPrompt(ctx);
      const raw = await window.AIClient.chat(this.getEffectiveCfg(), [
        { role: 'system', content: promptPair.system },
        { role: 'user', content: promptPair.user }
      ], {
        maxTokens: 1200,
        temperature: 0.45,
        abortedMessage: '请求已取消',
        onAbort: fn => {
          if (myToken !== this._variantToken) { try { fn(); } catch (_) {} return; }
          this._variantAbortFn = fn;
        }
      });
      if (myToken === this._variantToken) this._variantAbortFn = null;
      if (myToken !== this._variantToken) throw createAbortError('请求已取消');

      const obj = window.AIClient.extractJson(raw);
      const stem = String((obj && (obj.stem || obj.question)) || '').trim();
      if (!stem) throw new Error('生成的变式题缺少题干，请重试');
      const rawOpts = Array.isArray(obj && obj.options) ? obj.options : [];
      const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
      const options = rawOpts.map((item, idx) => {
        if (item && typeof item === 'object') {
          return {
            key: String(item.key || letters[idx] || 'A').trim().toUpperCase().charAt(0),
            text: String(item.text || item.label || '').trim()
          };
        }
        const str = String(item || '').trim();
        const m = str.match(/^([A-Za-z])[.、．:：\s]\s*(.+)$/);
        return {
          key: m ? m[1].toUpperCase() : (letters[idx] || 'A'),
          text: m ? m[2].trim() : str
        };
      }).filter(o => o.text);
      if (options.length < 2) throw new Error('生成的变式题有效选项不足，请重试');

      const rawAnsStr = String((obj && obj.answer) || '').trim().toUpperCase();
      const ansMatch = rawAnsStr.match(/(?:答案|正确答案|参考答案|ANSWER|CHOICE|OPTION)\s*[:：]?\s*([A-F])\b/)
        || rawAnsStr.match(/\b([A-F])\b/);
      let ans = ansMatch ? ansMatch[1] : rawAnsStr.replace(/[^A-F]/g, '').charAt(0);
      if (!ans || !options.some(o => o.key === ans) || new Set(options.map(o=>o.key)).size!==options.length) throw Error('变式答案或选项无效');
      let changed='';
      if (ctx.coach) {
        const before=String(obj.before||'').trim(),after=String(obj.after||'').trim();
        const clean=s=>window.AIPrompts.stripHtml(s).trim();
        if (!before || !after || before===after || clean(ctx.stem).split(before).length!==2 ||
            clean(ctx.stem).replace(before,()=>after)!==stem || options.length!==ctx.options.length ||
            options.some((o,i)=>o.key!==ctx.options[i].key || o.text!==clean(ctx.options[i].text)))
          throw Error('未通过单条件替换校验，未计分');
        changed=before+' → '+after;
      }

      if (myToken !== this._variantToken) throw createAbortError('请求已取消');
      this.incrUsage();
      return {
        stem,
        options,
        answer: ans,
        keyPoint: String((obj && obj.keyPoint) || '').trim(),
        explanation: String((obj && obj.explanation) || '').trim(),
        changed, isAiGenerated: true
      };
    },

    // ---------- 识题（拍照/相册/截屏） ----------
    // source: 'camera' | 'album' | 'screen'；成功后面板进入识别→可编辑→精讲流程
    async acquireAndRecognize(source) {
      if (window.app?.examSession?.view==='running') return;
      if (!this.configured()) { this.openSettings(); return; }
      this.abort();
      let shot = null;
      try {
        if (source === 'screen') {
          // 识屏前整备画面（2026-10-31 用户实测截到的是解析）：
          // 藏 AI 面板 → 回到题目顶部 → 临时隐藏解析/答案翻译/工具条等，
          // 确保截到的是"题目"而不是解析或界面噪声；截完立即恢复。
          const panel = document.getElementById('ai-screen');
          const panelWasOpen = panel && panel.style.display !== 'none';
          if (panel) panel.style.display = 'none';
          try {
            document.body.classList.add('ai-capture-q');
            window.scrollTo(0, 0);
            await new Promise(r => setTimeout(r, 420)); // 等回顶与重排渲染
            shot = await window.AIScreen.captureNative();
          } finally {
            document.body.classList.remove('ai-capture-q');
            if (panelWasOpen && panel) { panel.style.display = 'flex'; panel.classList.remove('ai-hiding'); }
          }
          if (!shot) {
            window.app && window.app.showToast && window.app.showToast('当前环境不支持截屏识题（需 App 内使用）');
            return;
          }
        } else {
          shot = await window.AIScreen.pickAndCompress(source === 'camera');
        }
      } catch (e) {
        window.app && window.app.showToast && window.app.showToast(e && e.message || '取图失败');
        return;
      }
      if (!shot) return; // 用户取消选择
      window.AIUI.openPanel(null, { recognize: shot });
    },

    rate(questionId, mode, rating) {
      try {
        const bridge = typeof window !== 'undefined' ? window.__userStoreBridge : null;
        const arr = (bridge && typeof bridge.read === 'function')
          ? bridge.read('ai_feedback:global', 'ai_feedback_v1', [])
          : window.__safeStorage.getJSON('ai_feedback_v1', []);
        if (Array.isArray(arr)) {
          arr.push({ questionId, mode, rating, t: Date.now() });
          const next = arr.slice(-100);
          if (bridge && typeof bridge.write === 'function') {
            bridge.write('ai_feedback:global', next, 'ai_feedback_v1');
          } else {
            window.__safeStorage.setJSON('ai_feedback_v1', next);
          }
        }
      } catch (e) { if (window.__Diag) window.__Diag.push('ai.rate', e); }
    },

    // ---------- 设置界面 ----------
    openSettings(opts) {
      opts = opts || {};
      const scr = document.getElementById('ai-settings-screen');
      if (!scr) return;
      const c = this.cfg;
      const isFreshSetup = !c.baseUrl && !c.apiKey && !c.model && c.providerMode !== 'gateway';
      const enabledEl = document.getElementById('ai-set-enabled');
      if (enabledEl) enabledEl.checked = (opts.fromEntry && isFreshSetup) ? true : !!c.enabled;
      this.syncEnabledState();
      const pmEl = document.getElementById('ai-set-provider-mode');
      const gwEl = document.getElementById('ai-set-gateway-url');
      if (pmEl) pmEl.value = c.providerMode || 'custom';
      if (gwEl) gwEl.value = c.gatewayUrl || defaultGatewayUrl() || '';
      if (typeof this.syncProviderModeUI === 'function') this.syncProviderModeUI();
      const baseEl = document.getElementById('ai-set-baseurl');
      const keyEl = document.getElementById('ai-set-key');
      const modelEl = document.getElementById('ai-set-model');
      const vmodelEl = document.getElementById('ai-set-vmodel');
      const limitEl = document.getElementById('ai-set-limit');
      const modeEl = document.getElementById('ai-set-mode');
      if (baseEl) baseEl.value = c.baseUrl || '';
      if (keyEl) keyEl.value = c.apiKey || '';
      if (modelEl) modelEl.value = c.model || '';
      if (vmodelEl) vmodelEl.value = c.visionModel || '';
      if (limitEl) limitEl.value = c.dailyLimit;
      if (modeEl) modeEl.value = c.defaultMode || 'standard';
      for (const [id, key] of [['duration', 'maxDurationMinutes'], ['idle', 'idleTimeoutSeconds'], ['tokens', 'maxTokens']]) {
        const el = document.getElementById('ai-set-' + id);
        if (el) el.value = c[key];
      }
      this.settingsStatus(`已用 ${this.usageToday()}/${c.dailyLimit} 次 · 缓存与反馈存本机，API Key 不导出、不进备份`, '');
      if (this._settingsCloseTimer) { clearTimeout(this._settingsCloseTimer); this._settingsCloseTimer = null; }
      const opening = !scr.classList.contains('open');
      if (opening) this._settingsReturnFocus = document.activeElement;
      scr.style.display = 'flex';
      scr.classList.add('open');
      scr.classList.remove('ai-hiding');
      if (opening) document.getElementById('ai-settings-close-btn')?.focus?.({ preventScroll: true });
    },

    closeSettings() {
      const scr = document.getElementById('ai-settings-screen');
      if (!scr) return;
      if (this._settingsCloseTimer) { clearTimeout(this._settingsCloseTimer); this._settingsCloseTimer = null; }
      scr.classList.remove('open');
      scr.classList.add('ai-hiding');
      this._settingsCloseTimer = setTimeout(() => {
        this._settingsCloseTimer = null;
        if (!scr.classList.contains('open')) {
          scr.style.display = 'none';
          scr.classList.remove('ai-hiding');
        }
      }, 220);
      if (window.AIUI && typeof window.AIUI.onSettingsClosed === 'function') {
        window.AIUI.onSettingsClosed();
      }
      if (scr.contains(document.activeElement)) {
        if (this._settingsReturnFocus?.isConnected) this._settingsReturnFocus.focus({ preventScroll: true });
        else document.getElementById('ai-close-btn')?.focus?.({ preventScroll: true });
      }
      this._settingsReturnFocus = null;
    },

    settingsStatus(msg, cls) {
      const el = document.getElementById('ai-set-status');
      if (el) { el.textContent = msg || ''; el.className = 'ai-set-status ' + (cls || ''); }
    },

    // 启用开关旁的状态徽标：开=绿"已启用"，关=灰"已停用"（消除勾选方向误会）
    syncEnabledState() {
      const box = document.getElementById('ai-set-enabled');
      const el = document.getElementById('ai-set-enabled-state');
      if (!box || !el) return;
      el.textContent = box.checked ? '已启用' : '已停用';
      el.className = 'ai-switch-state ' + (box.checked ? 'on' : 'off');
    },

    syncProviderModeUI() {
      const pmEl = document.getElementById('ai-set-provider-mode');
      const isGw = pmEl ? pmEl.value === 'gateway' : (this.cfg.providerMode === 'gateway');
      const gwBox = document.getElementById('ai-set-gateway-wrap');
      const customBox = document.getElementById('ai-set-custom-wrap');
      if (gwBox) gwBox.style.display = isGw ? '' : 'none';
      if (customBox) customBox.style.display = isGw ? 'none' : '';
    },

    async testConnection() {
      if (this._testingConnection) return;
      const pmEl = document.getElementById('ai-set-provider-mode');
      const gwEl = document.getElementById('ai-set-gateway-url');
      const urlInput = document.getElementById('ai-set-baseurl');
      const keyInput = document.getElementById('ai-set-key');
      const modelInput = document.getElementById('ai-set-model');
      const testBtn = document.getElementById('ai-set-test');
      const isGw = ((pmEl && pmEl.value) || this.cfg.providerMode || 'custom') === 'gateway';
      const liveCfg = {
        providerMode: isGw ? 'gateway' : 'custom',
        gatewayUrl: ((gwEl && gwEl.value) || this.cfg.gatewayUrl || defaultGatewayUrl() || '').trim().replace(/\/+$/, ''),
        baseUrl: ((urlInput && urlInput.value) || this.cfg.baseUrl || '').trim().replace(/\/+$/, ''),
        apiKey: window.AIClient && window.AIClient.cleanApiKey
          ? window.AIClient.cleanApiKey((keyInput && keyInput.value) || this.cfg.apiKey || '')
          : String((keyInput && keyInput.value) || this.cfg.apiKey || '').trim(),
        model: isGw ? '' : ((modelInput && modelInput.value) || this.cfg.model || '').trim()
      };
      if (liveCfg.providerMode === 'gateway') {
        if (!liveCfg.gatewayUrl) {
          this.settingsStatus('请先填写体验网关地址', 'err');
          return;
        }
      } else if (!liveCfg.baseUrl || !liveCfg.apiKey || !liveCfg.model) {
        this.settingsStatus('请先填齐 API 地址 / Key / 模型名', 'err');
        return;
      }
      this._testingConnection = true;
      if (testBtn) testBtn.disabled = true;
      this.settingsStatus('测试中…', '');
      try {
        const text = await window.AIClient.chat(liveCfg, [
          { role: 'user', content: '回复"连接成功"四个字' }
        ], { maxTokens: 128, temperature: null, allowReasoningFallback: true, timeoutMs: 25000 });
        const cleanReply = window.AIClient && typeof window.AIClient.stripThinkTags === 'function'
          ? (window.AIClient.stripThinkTags(text) || String(text))
          : String(text);
        const unsaved = liveCfg.providerMode !== this.cfg.providerMode
          || liveCfg.gatewayUrl !== (this.cfg.gatewayUrl || defaultGatewayUrl() || '')
          || liveCfg.baseUrl !== this.cfg.baseUrl
          || liveCfg.apiKey !== this.cfg.apiKey
          || liveCfg.model !== this.cfg.model;
        this.settingsStatus('✅ 连接成功：' + cleanReply.trim().slice(0, 30) + (unsaved ? '（别忘了点下方保存）' : ''), 'ok');
      } catch (e) {
        this.settingsStatus('❌ ' + (e && e.message || '失败'), 'err');
      } finally {
        this._testingConnection = false;
        if (testBtn) testBtn.disabled = false;
      }
    },

    updateSettingsEntry() {
      const configured = this.configured();
      const desc = document.getElementById('settings-act-ai-desc');
      if (desc) {
        if (!configured) {
          desc.textContent = '未配置 · 填入 OpenAI 兼容 API 即可开始';
        } else {
          const bankName = { quick: '速览', standard: '精讲', deep: '深挖' }[this.cfg.defaultMode] || '精讲';
          desc.textContent = `已启用 · 默认${bankName} · 今日 ${this.usageToday()}/${this.cfg.dailyLimit}`;
        }
      }
    },

    // ---------- 初始化 ----------
    bindSettingsScreen() {
      const save = document.getElementById('ai-set-save');
      if (save) {
        save.addEventListener('click', () => {
          const limitEl = document.getElementById('ai-set-limit');
          const limit = limitEl ? parseInt(limitEl.value, 10) : 50;
          const pmEl = document.getElementById('ai-set-provider-mode');
          const gwEl = document.getElementById('ai-set-gateway-url');
          const enabledEl = document.getElementById('ai-set-enabled');
          const baseEl = document.getElementById('ai-set-baseurl');
          const keyEl = document.getElementById('ai-set-key');
          const modelEl = document.getElementById('ai-set-model');
          const vmodelEl = document.getElementById('ai-set-vmodel');
          const modeEl = document.getElementById('ai-set-mode');
          const generationFields = [['duration', 'maxDurationMinutes', 1440], ['idle', 'idleTimeoutSeconds', 86400], ['tokens', 'maxTokens', 1048576]];
          const generationPatch = {};
          for (const [id, key, max] of generationFields) {
            const el = document.getElementById('ai-set-' + id);
            const value = el ? generationSetting(el.value, NaN, max) : this.cfg[key];
            if (!Number.isFinite(value)) {
              this.settingsStatus('等待时间和 token 额度请填写范围内的整数，0 表示不由本机限制', 'err');
              if (el) el.focus();
              return;
            }
            generationPatch[key] = value;
          }
          const rawKey = keyEl ? keyEl.value : '';
          const cleanKey = window.AIClient && window.AIClient.cleanApiKey
            ? window.AIClient.cleanApiKey(rawKey)
            : String(rawKey || '').trim();
          this.saveCfg({
            ...generationPatch,
            enabled: Boolean(enabledEl && enabledEl.checked),
            providerMode: (pmEl && pmEl.value === 'gateway') ? 'gateway' : 'custom',
            gatewayUrl: gwEl ? gwEl.value.trim().replace(/\/+$/, '') : '',
            baseUrl: baseEl ? baseEl.value.trim().replace(/\/+$/, '') : '',
            apiKey: cleanKey,
            model: modelEl ? modelEl.value.trim() : '',
            visionModel: vmodelEl ? vmodelEl.value.trim() : '',
            dailyLimit: (Number.isFinite(limit) && limit > 0 && limit <= 500) ? limit : 50,
            defaultMode: (modeEl && modeEl.value) || 'standard'
          });
          // 保存后的状态讲清楚：勾了启用但配置不齐时，明确说入口为什么不可用
          const c = this.getEffectiveCfg();
          if (c.enabled && c.providerMode === 'gateway' && !c.gatewayUrl) {
            this.settingsStatus('已保存，但体验网关地址为空——AI 入口暂时不可用', 'err');
          } else if (c.enabled && c.providerMode !== 'gateway' && !(c.baseUrl && c.apiKey && c.model)) {
            this.settingsStatus('已保存，但还差 API 地址 / Key / 模型名——AI 入口暂时不可用', 'err');
          } else if (c.enabled) {
            this.settingsStatus('✅ 已保存，AI 助教已启用', 'ok');
          } else {
            this.settingsStatus('已保存，AI 助教已停用（题目入口将隐藏）', '');
          }
          this.syncEnabledState();
          window.app && window.app.showToast && window.app.showToast('AI 助教设置已保存');
        });
      }
      const pmSel = document.getElementById('ai-set-provider-mode');
      if (pmSel) {
        pmSel.addEventListener('change', () => this.syncProviderModeUI());
      }
      document.querySelectorAll('[data-ai-preset]').forEach(btn => {
        btn.addEventListener('click', () => {
          const p = PROVIDER_PRESETS[btn.dataset.aiPreset];
          if (!p) return;
          const u = document.getElementById('ai-set-baseurl');
          const m = document.getElementById('ai-set-model');
          const vm = document.getElementById('ai-set-vmodel');
          if (u) u.value = p.baseUrl;
          if (m) m.value = p.model;
          if (vm) vm.value = p.vmodel || '';
          this.settingsStatus(`已填入【${p.label}】推荐接口与模型，只需粘贴 API Key 即可使用`, 'ok');
        });
      });
      // 启用开关旁实时显示当前状态，避免"勾着却以为在开启"的误会
      const enabledBox = document.getElementById('ai-set-enabled');
      if (enabledBox) {
        enabledBox.addEventListener('change', () => this.syncEnabledState());
      }
      const test = document.getElementById('ai-set-test');
      if (test) test.addEventListener('click', () => this.testConnection());
      const clear = document.getElementById('ai-set-clear');
      if (clear) {
        clear.addEventListener('click', async () => {
          await window.AICache.clear();
          this.settingsStatus('缓存已清空', 'ok');
        });
      }
      const scan = document.getElementById('ai-set-scanpack');
      if (scan) scan.addEventListener('click', () => this.scanLocalPacks(true));
      const close = document.getElementById('ai-settings-close-btn');
      if (close) close.addEventListener('click', () => this.closeSettings());
    },

    bindDrawerEntry() {
      const btn = document.getElementById('settings-act-ai');
      if (btn) btn.addEventListener('click', () => {
        if (window.app && typeof window.app.closeSettingsDrawer === 'function') {
          window.app.closeSettingsDrawer();
        }
        this.openSettings();
      });
      this.updateSettingsEntry();
    },

    init() {
      this.bindSettingsScreen();
      this.bindDrawerEntry();
      window.AIUI.bindShellEvents();
      this.scanLocalPacks(false); // 启动即装载本地离线精讲包（有就生效，无就静默）
    },

    // app.js 渲染解析后回调（renderAnalysisDetails 尾部调用）
    onAnalysisRendered(q, container) {
      window.AIUI.attachEntry(q, container);
    }
  };

  window.AIAssistant = AIAssistant;
  window.AILocal = { parseDeepPack, applyDeepPack };

  // 等应用就绪后初始化（兼容激活门禁长时间等待：事件监听永久生效，兜底轮询最多 40 次后自动停止防止无限空转）
  (function waitApp() {
    let inited = false;
    let pollTimer = null;
    let attempts = 0;
    const tryInit = () => {
      if (inited || !window.app) return false;
      inited = true;
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      window.removeEventListener('quizshell:app-ready', tryInit);
      try { AIAssistant.init(); } catch (e) {
        if (window.__Diag) window.__Diag.push('ai.init', e);
      }
      return true;
    };
    if (tryInit()) return;
    window.addEventListener('quizshell:app-ready', tryInit);
    pollTimer = setInterval(() => {
      if (tryInit() || ++attempts >= 40) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }, 250);
  })();
})();
