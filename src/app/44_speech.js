// [分片→app.js] 英语朗读：Web Speech、Sherpa 离线多音色、Edge TTS 队列、播放态按钮｜只改分片；改完 npm run build:app
QuizFeatures.define(class Speech {
  initSpeechRateUI() {
    this.syncSpeechRateButtons();
    document.querySelectorAll('[data-speech-rate]').forEach(btn => {
      btn.addEventListener('click', () => {
        const rate = parseFloat(btn.dataset.speechRate);
        const step = this.getSpeechRateSteps().find(s => Math.abs(s.value - rate) < 0.01);
        if (!step) return;
        this.setSpeechRate(step.value);
        this.showToast(`朗读语速已切换为「${step.label}」`);
      });
    });
  }

  // 预热浏览器语音列表：getVoices() 首次调用往往返回空数组，必须监听 voiceschanged 才能锁定美音
  warmupSpeechVoices() {
    if (!window.speechSynthesis) return;
    const refresh = () => {
      try {
        const voices = window.speechSynthesis.getVoices() || [];
        const enVoices = voices.filter(v => /^en[-_]/i.test(v.lang));
        if (!enVoices.length) {
          this.cachedSpeechVoice = null;
          return;
        }
        // 🍎 智能声学品质优选：优先选择高品质拟真人声 (Enhanced / Premium / Natural / Siri)，排除低保真 Compact 机械音与恶搞音色
        enVoices.sort((a, b) => {
          const calcScore = (v) => {
            let score = 0;
            const name = (v.name || '').toLowerCase();
            // 优质拟真/母带级音色高权重加分
            if (name.includes('premium')) score += 120;
            if (name.includes('enhanced')) score += 100;
            if (name.includes('natural')) score += 80;
            if (name.includes('siri')) score += 70;
            if (name.includes('neural')) score += 60;
            // 苹果/微软公认高水准真人发音加分
            if (name.includes('ava')) score += 50;
            if (name.includes('alex')) score += 45;
            if (name.includes('allison')) score += 40;
            if (name.includes('zoe')) score += 40;
            if (name.includes('nathan')) score += 40;
            if (name.includes('samantha')) score += 35;
            if (name.includes('daniel')) score += 35;
            if (name.includes('serena')) score += 30;
            if (name.includes('oliver')) score += 25;
            if (name.includes('karen')) score += 20;
            if (/en[-_]us/i.test(v.lang)) score += 10;
            // 低保真/紧凑压缩机械音扣分
            if (name.includes('compact')) score -= 80;
            // 苹果系统历史遗留的玩具/恶搞音色彻底拉黑
            const trash = ['fred', 'albert', 'bad news', 'bahh', 'bells', 'boing', 'bubbles', 'cellos', 'deranged', 'good news', 'hysterical', 'pipe organ', 'trinoids', 'whisper', 'zarvox'];
            for (const t of trash) {
              if (name.includes(t)) { score -= 200; break; }
            }
            return score;
          };
          return calcScore(b) - calcScore(a);
        });
        this.cachedSpeechVoice = enVoices[0];
      } catch (e) { Diag.push('app', e); }
    };
    refresh();
    if (!this._speechVoicesBound) {
      this._speechVoicesBound = true;
      if (typeof window.speechSynthesis.addEventListener === 'function') {
        window.speechSynthesis.addEventListener('voiceschanged', refresh);
      } else if ('onvoiceschanged' in window.speechSynthesis) {
        window.speechSynthesis.onvoiceschanged = refresh;
      }
    }
  }

  cleanSpeechText(text, keepNumber=false) {
    let t = String(text || '');
    // 1. 若题干包含【共用背景阅读材料】长篇段落，朗读题干时剥离背景，只朗读核心题目
    if (t.includes('【共用背景阅读材料】') || t.includes('【共用阅读材料】')) {
      t = t.replace(/<div[^>]*>[\s\S]*?【共用(?:背景)?阅读材料】[\s\S]*?<\/div>/gi, '');
    }
    // 2. 剥除 HTML 标签与实体符
    t = this.stripHtml(t);
    // 3. 剥除题号与单选题/多选题/判断题等题型前缀（直接朗读题目，不朗读单选题等题型字样）
    t = t.replace(/^\s*(?:(?:\(?\d+[\.\、\)\s]+)?\s*[\(（【\[]?(?:单选题|多选题|判断题|填空题|简答题|阅读理解)[\)）】\]]?\s*)+/gi, '');
    // 听写片段可能直接以转速、温度或压力开头。
    if (!keepNumber) t = t.replace(/^\s*(?:\(?\d+[\.\、\)\s]+)\s*/g, '');
    // 4. 将填空符号（下划线、空白括号等）转换为 blank 发音
    t = t.replace(/_{2,}/g, ' blank ')
         .replace(/[\(（]\s*[\)）]/g, ' blank ');
    // 5. 规范空白符并截取安全朗读长度
    return t.replace(/\s+/g, ' ')
      .trim()
      .slice(0, 600);
  }

  speakEnglish(text, source) {
    const clean = this.cleanSpeechText(text, source==='stem');
    if (!clean) return;

    // 同一段文本正在朗读中：再次点击视为「停止」切换
    if (this.speaking && this.speakingKey === clean) {
      this.stopSpeaking();
      return;
    }
    this.stopSpeaking();

    const token = ++this.speechToken;
    const src = source || 'vocab';

    // 0) 离线神经语音最优先：Sherpa-ONNX 多音色，完全离线、自然拟人；未就绪自动回落
    if (this.trySherpaSpeak(clean, src, token)) return;

    // 1) Edge 在线神经音色已从自动链摘除：它与所选离线音色不是同一人声，
    //    引擎异常时顶班会造成「切了音色却听不出变化」的错觉（保留代码，需要时可开关）
    if (this.$static.USE_EDGE_TTS && this.edgeTtsReady()) {
      this.primeEdgeAudio(); // 借用户手势解锁音频播放，规避合成耗时后的自动播放限制
      this.edgeTtsSpeak(clean).then(started => {
        if (token !== this.speechToken) { if (started) this.stopEdgeAudio(); return; }
        if (started) {
          this.markSpeaking(clean, src, 'edge', token);
        } else if (!this.speaking) {
          this.speakLocal(clean, src, token);
        }
      });
      return;
    }

    this.speakLocal(clean, src, token);
  }

  // Edge 在线音色默认关闭：见 speakEnglish 内注释
  static USE_EDGE_TTS = false;

  /** 检测离线 Sherpa 语音包是否处于冷启动或后台加载中（尚未就绪且未报错）。 */
  isSherpaColdLoading() {
    const bridge = window.__SecurityEngine;
    if (!bridge || typeof bridge.sherpaStatus !== 'function') return false;
    try {
      const status = JSON.parse(bridge.sherpaStatus() || '{}');
      return Boolean(status && typeof status.ready === 'boolean' && (!status.ready || status.loading) && !status.engineError);
    } catch (_) {
      return false;
    }
  }

  /** 离线 Sherpa 首次冷加载提示（5 秒内不重复弹出）。 */
  _maybeNotifySherpaColdLoading() {
    if (!this.isSherpaColdLoading()) return;
    const now = Date.now();
    if (!this._lastSherpaColdToastAt || now - this._lastSherpaColdToastAt > 5000) {
      this._lastSherpaColdToastAt = now;
      this.showToast('语音包加载中，马上开始朗读…');
    }
  }

  // 离线多音色 TTS： Sherpa-ONNX 引擎就绪或正在冷加载中即接管朗读并返回 true，否则回落后续引擎
  trySherpaSpeak(clean, source, token) {
    const bridge = window.__SecurityEngine;
    if (!bridge || typeof bridge.sherpaSpeak !== 'function') return false;
    try {
      if (bridge.sherpaSpeak(clean, this.speechRate)) {
        this.markSpeaking(clean, source || 'vocab', 'sherpa', token);
        this._maybeNotifySherpaColdLoading();
        return true;
      }
    } catch (e) { Diag.push('app', e); }
    return false;
  }

  // ================= 🎙️ 离线多音色设置 (Sherpa-ONNX) =================
  // 设置抽屉中的音色列表：内置女声开箱即用；男声/萝莉联网按需下载（HF 国内镜像）。

  initSherpaVoiceUI() {
    if (this._sherpaUiInit) { // 防重复绑定：抽屉每次打开都会尝试初始化
      this.renderSherpaVoices();
      return;
    }
    this._sherpaUiInit = true;
    // 全局回调：引擎状态 / 下载进度 / 下载结果（原生侧 evaluateJavascript 注入）
    window.__sherpaEngineState = (state, voiceId) => {
      if (state === 'ready') this._sherpaReadyConfirmed = true;
      this.renderSherpaVoices();
      // 用户主动切换的音色就绪后：自动试听一句，即时听到效果
      if (state === 'ready' && this._sherpaPendingPreview && voiceId && voiceId !== 'undefined') {
        this._sherpaPendingPreview = false;
        const bridge = window.__SecurityEngine;
        if (bridge && typeof bridge.sherpaSpeak === 'function' && !this.speaking) {
          try {
            if (bridge.sherpaSpeak('The new voice is ready.', this.speechRate)) {
              this.markSpeaking('The new voice is ready.', null, 'sherpa', ++this.speechToken);
            }
          } catch (e) { Diag.push('app', e); }
        }
      } else if (state === 'ready') {
        this._sherpaPendingPreview = false;
      } else if (state === 'failed') {
        this._sherpaPendingPreview = false;
        let originalVoiceReady = false;
        try { originalVoiceReady = JSON.parse(window.__SecurityEngine?.sherpaStatus() || '{}').ready === true; } catch (_) {}
        this.showToast(originalVoiceReady
          ? '音色切换失败，继续使用原音色（原因见音色面板）'
          : '离线引擎启动失败，已回落系统语音（原因见音色面板）');
      }
    };
    window.__sherpaDownloadProgress = (id, pct) => this.updateSherpaProgress(id, pct);
    window.__sherpaLoadProgress = (id, pct) => this.updateSherpaLoadProgress(id, pct);
    window.__sherpaDownloadDone = (id, ok) => {
      if (ok) {
        this.showToast('音色下载完成，正在切换…');
      } else {
        this.showToast('音色下载失败，请检查网络后重试');
      }
      this.renderSherpaVoices();
    };

    const bridge = window.__SecurityEngine;
    if (!bridge || typeof bridge.sherpaStatus !== 'function') return; // 浏览器/旧版 APK 隐藏
    const group = document.getElementById('sherpa-voice-group');
    if (group) group.style.display = '';

    this.renderSherpaVoices();
    const list = document.getElementById('sherpa-voice-list');
    if (list) {
      // 委托点击：音色主体 = 切换/下载；删除按钮 = 清理已下载模型
      // 注意：一律用应用自带的 showConfirm DOM 弹窗——WebView 的原生 confirm() 在部分机型
      // 会卡死 JS 线程（onJsConfirm 对话框不显示且 JsResult 永不返回），实测已踩坑
      list.addEventListener('click', (ev) => {
        const del = ev.target.closest('.sherpa-voice-del');
        const item = ev.target.closest('.sherpa-voice-item');
        if (!item) return;
        const voiceId = item.dataset.voiceId;
        const bridge2 = window.__SecurityEngine;
        if (!bridge2) return;
        if (del) {
          this.showConfirm({
            title: '删除音色',
            message: `删除音色「${item.dataset.voiceName}」？已下载的模型文件将被清理。`,
            confirmText: '删除',
            onConfirm: () => {
              try { bridge2.sherpaDeleteVoice(voiceId); } catch (e) { Diag.push('app', e); }
              setTimeout(() => this.renderSherpaVoices(), 300);
            }
          });
          return;
        }
        if (item.dataset.downloading === '1') return;
        if (item.dataset.installed === '1') {
          if (item.dataset.currentVoice === '1') return;
          try {
            if (bridge2.sherpaLoadVoice(voiceId)) {
              this._sherpaPendingPreview = true; // 就绪后自动试听
              this.showToast('音色加载中，期间仍可朗读当前音色，就绪后自动试听');
              setTimeout(() => this.renderSherpaVoices(), 500);
            }
          } catch (e) { Diag.push('sherpa.loadVoice', e); }
        } else {
          this.showConfirm({
            title: '下载音色',
            message: `下载音色「${item.dataset.voiceName}」？约 ${item.dataset.sizeMb}MB，建议在 Wi-Fi 下进行。`,
            confirmText: '下载',
            confirmClass: 'primary',
            onConfirm: () => {
              try {
                if (bridge2.sherpaDownloadVoice(voiceId)) {
                  this._sherpaPendingPreview = true;
                  this.showToast('开始下载音色模型…');
                  this.renderSherpaVoices();
                }
              } catch (e) {
                this.showToast('下载启动失败，请稍后重试');
              }
            }
          });
        }
      });
    }
  }

  renderSherpaVoices() {
    const list = document.getElementById('sherpa-voice-list');
    const bridge = window.__SecurityEngine;
    const oldErr = document.getElementById('sherpa-engine-error');
    if (oldErr) oldErr.remove();
    if (!list || !bridge || typeof bridge.sherpaStatus !== 'function') return;
    let status;
    try {
      status = JSON.parse(bridge.sherpaStatus());
    } catch (e) { return; }
    if (!status || !Array.isArray(status.voices)) return;

    list.innerHTML = status.voices.map(v => {
      const active = status.voice === v.id; // 当前正在使用的音色（加载新音色期间旧音色仍高亮）
      const loading = status.loadingVoice === v.id;
      let desc;
      let action = '';
      let del = '';
      if (v.downloading) {
        const dlPct = Math.max(0, Math.min(100, Math.round(Number(v.progress) || 0)));
        desc = `下载中 ${dlPct}% · 约${v.sizeMB}MB`;
        action = `<span class="sherpa-voice-action">${dlPct}%</span>`;
      } else if (v.installed) {
        desc = v.builtin ? '已内置 · 离线可用' : (active ? '使用中 · 离线可用' : '已下载 · 点击切换');
        if (!v.builtin && !active) {
          del = `<button class="sherpa-voice-del" title="删除该音色模型" type="button">✕</button>`;
        }
      } else if (v.error) {
        desc = `下载失败 · 点击重试`;
        action = `<span class="sherpa-voice-action">重试</span>`;
      } else {
        desc = `未下载 · 约${v.sizeMB}MB`;
        action = `<span class="sherpa-voice-action">下载</span>`;
      }
      const ldPct = Math.max(0, Math.min(100, Math.round(Number(status.loadProgress) || 0)));
      if (loading) {
        desc = `模型加载中 ${ldPct}% · 加载完自动试听`;
        action = `<span class="sherpa-voice-action">${ldPct}%</span>`;
        del = '';
      }
      const state = v.downloading ? ' data-downloading="1"' : '';
      const bar = loading ? `<span class="sherpa-voice-bar"><span style="width:${ldPct}%"></span></span>` : '';
      const safeId = this.escapeHtml(v.id == null ? '' : v.id);
      const safeName = this.escapeHtml(v.name == null ? '' : v.name);
      const safeSizeMb = this.escapeHtml(v.sizeMB == null ? '' : v.sizeMB);
      const safeDesc = this.escapeHtml(desc || '');
      return `<div class="sherpa-voice-item${active ? ' active' : ''}" data-voice-id="${safeId}" data-voice-name="${safeName}" data-installed="${v.installed ? 1 : 0}" data-current-voice="${active ? 1 : 0}" data-size-mb="${safeSizeMb}"${state}>
        <button class="sherpa-voice-select-btn" type="button">
          <span class="sherpa-voice-main">
            <span class="sherpa-voice-name">${safeName}${v.builtin ? ' (内置)' : ''}</span>
            <span class="sherpa-voice-desc">${safeDesc}</span>
            ${bar}
          </span>
          ${action}
          <span class="eq-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
        </button>
        ${del}
      </div>`;
    }).join('');
    this.syncSherpaPlayingState();
    // 引擎异常时在面板顶部暴露具体原因，不再无声回落
    if (!status.ready && status.engineError) {
      const safeErr = this.escapeHtml(String(status.engineError).slice(0, 160));
      list.insertAdjacentHTML('beforebegin',
        `<div class="sherpa-voice-error" id="sherpa-engine-error">引擎异常：${safeErr}</div>`);
    }
  }

  // 模型加载进度节流刷新：只更新对应音色的进度文本与进度条，避免整列表重绘
  updateSherpaLoadProgress(id, pct) {
    const list = document.getElementById('sherpa-voice-list');
    if (!list) return;
    const item = list.querySelector(`.sherpa-voice-item[data-voice-id="${id}"]`);
    if (!item) return;
    const desc = item.querySelector('.sherpa-voice-desc');
    if (desc) desc.textContent = `模型加载中 ${pct}% · 加载完自动试听`;
    const action = item.querySelector('.sherpa-voice-action');
    if (action) action.textContent = `${pct}%`;
    const bar = item.querySelector('.sherpa-voice-bar > span');
    if (bar) bar.style.width = `${pct}%`;
  }

  // 下载进度节流刷新：只更新对应音色的百分比文本，避免整列表重绘
  updateSherpaProgress(id, pct) {
    const list = document.getElementById('sherpa-voice-list');
    if (!list) return;
    const item = list.querySelector(`.sherpa-voice-item[data-voice-id="${id}"]`);
    if (!item) return;
    const desc = item.querySelector('.sherpa-voice-desc');
    if (desc) desc.textContent = `下载中 ${pct}% · 约${item.dataset.sizeMb}MB`;
    const action = item.querySelector('.sherpa-voice-action');
    if (action) action.textContent = `${pct}%`;
  }

  // 在用户手势内预解锁音频播放：合成耗时数秒后 play() 仍被允许 (兼容 iOS Safari 激活授权)
  primeEdgeAudio() {
    try {
      if (!this._edgeAudio) {
        this._edgeAudio = new Audio();
      }
      if (!this._edgePrimed) {
        this._edgeAudio.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
        const p = this._edgeAudio.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
        this._edgePrimed = true;
      }
    } catch (e) { Diag.push('app', e); }
  }

  // 本地双引擎：优先安卓原生 TTS，浏览器 Web Speech API 兜底
  speakLocal(clean, source, token) {
    let bridgeExists = false;
    const bridge = window.__SecurityEngine;

    // 1) 安卓原生 TTS：离线时的主力引擎
    if (bridge && typeof bridge.speak === 'function') {
      bridgeExists = true;
      try {
        let ok = false;
        if (typeof bridge.speakWithRate === 'function') ok = bridge.speakWithRate(clean, this.speechRate);
        else ok = bridge.speak(clean);
        if (ok) {
          this.markSpeaking(clean, source || 'vocab', 'native', token);
          return;
        }
      } catch (e) { Diag.push('app', e); }
    }

    // 2) 浏览器 Web Speech API 兜底
    if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
      try {
        window.speechSynthesis.cancel();
        const utter = new window.SpeechSynthesisUtterance(clean);
        utter.lang = 'en-US';
        utter.rate = this.speechRate;
        utter.pitch = 1.0; // 语调平稳，贴合高考听力播音风格
        utter.volume = 1.0;
        if (!this.cachedSpeechVoice) this.warmupSpeechVoices();
        if (this.cachedSpeechVoice) {
          try { utter.voice = this.cachedSpeechVoice; } catch (e) { Diag.push('app', e); }
        }
        utter.onboundary = event => {
          if(token!==this.speechToken)return;
          this._lessonSpeechProgress=Math.min(1,(event.charIndex+(event.charLength||0))/Math.max(1,clean.length));
          this.syncLessonCassette?.();
        };
        utter.onend = () => this.finishSpeaking(token);
        utter.onerror = () => {
          const stale = token !== this.speechToken; // 主动停止也会触发 onerror，需区分
          this.finishSpeaking(token);
          if (!stale) {
            this.showToast('语音朗读失败，请检查系统语音引擎');
            if (source==='stem') this.lessonSpeechFailure?.();
          }
        };
        window.speechSynthesis.speak(utter);
        this.markSpeaking(clean, source || 'vocab', 'web', token);
        return;
      } catch (e) { Diag.push('app', e); }
    }

    this.showToast(bridgeExists ? '语音引擎未就绪，请稍后重试' : '当前设备不支持语音朗读');
    if (source==='stem') this.lessonSpeechFailure?.();
  }

  // ================= 🌐 Edge TTS 在线神经语音 (联网时优先，音色自然) =================
  // 微软 Edge「大声朗读」同款接口（en-US-AriaNeural），合成 MP3 后播放；
  // 断网/接口异常自动回落本地引擎，离线体验不受影响。

  static EDGE_TTS_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
  static EDGE_TTS_VOICE = 'en-US-AriaNeural';
  // 纯 JS SHA-256 算法实现：保障在非 HTTPS (如局域网 HTTP) 环境下 Edge-TTS 正常合成
  static sha256(str) {
    function rr(v, a) { return (v >>> a) | (v << (32 - a)); }
    var maxWord = Math.pow(2, 32);
    var result = '';
    var words = [], asciiBitLength = str.length * 8;
    var hash = [], k = [], primeCounter = 0;
    var isComposite = {};
    for (var candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (var i = 0; i < 313; i += candidate) isComposite[i] = candidate;
        hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
      }
    }
    str += '\x80';
    while (str.length % 64 - 56) str += '\x00';
    for (var i = 0; i < str.length; i++) {
      var j = str.charCodeAt(i);
      if (j >> 8) return '';
      words[i >> 2] |= j << ((3 - i) % 4) * 8;
    }
    words[words.length] = (asciiBitLength / maxWord) | 0;
    words[words.length] = asciiBitLength;
    for (var j = 0; j < words.length;) {
      var w = words.slice(j, j += 16);
      var oldHash = hash.slice(0);
      for (var i = 16; i < 64; i++) {
        var w15 = w[i - 15], w2 = w[i - 2];
        var s0 = rr(w15, 7) ^ rr(w15, 18) ^ (w15 >>> 3);
        var s1 = rr(w2, 17) ^ rr(w2, 19) ^ (w2 >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = hash[0], b = hash[1], c = hash[2], d = hash[3],
          e = hash[4], f = hash[5], g = hash[6], h = hash[7];
      for (var i = 0; i < 64; i++) {
        var S1 = rr(e, 6) ^ rr(e, 11) ^ rr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var temp1 = (h + S1 + ch + k[i] + w[i]) | 0;
        var S0 = rr(a, 2) ^ rr(a, 13) ^ rr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + temp1) | 0;
        d = c; c = b; b = a; a = (temp1 + temp2) | 0;
      }
      for (var i = 0; i < 8; i++) hash[i] = (hash[i] + [a, b, c, d, e, f, g, h][i]) | 0;
    }
    for (var i = 0; i < 8; i++) {
      for (var b = 3; b >= 0; b--) {
        var byte = (hash[i] >> (b * 8)) & 255;
        result += (byte < 16 ? '0' : '') + byte.toString(16);
      }
    }
    return result.toUpperCase();
  }



  edgeTtsReady() {
    return typeof WebSocket === 'function'
      && navigator.onLine !== false
      && Date.now() > (this._edgeCooldownUntil || 0);
  }

  // 合成并播放；resolve(true)=已开始播放，resolve(false)=失败（由调用方回落本地引擎）
  edgeTtsSpeak(clean) {
    const speakToken = this.speechToken;
    return new Promise(resolve => {
      let settled = false;
      let synthDone = false;
      let connectTimer = null;
      this._edgeStoppedIntentionally = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        // 失败后一分钟内不再尝试；用户主动停止不算失败
        if (!ok && !this._edgeStoppedIntentionally) this._edgeCooldownUntil = Date.now() + 60000;
        resolve(ok);
      };

      const voice = this.$static.EDGE_TTS_VOICE;
      const token = this.$static.EDGE_TTS_TOKEN;
      // Sec-MS-GEC 防护令牌：SHA256(token + Windows文件时间秒)，按五分钟窗口取整
      const ticks = Math.floor((Date.now() / 1000 + 11644473600) / 300) * 300;
      const getGec = async () => {
        const text = token + ticks;
        if (window.crypto && window.crypto.subtle && window.crypto.subtle.digest) {
          try {
            const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
            return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
          } catch (_) {}
        }
        return this.$static.sha256(text);
      };

      Promise.resolve().then(async () => {
        const gec = await getGec();
        if (speakToken !== this.speechToken) { done(false); return; }
        const ws = new WebSocket(
          `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${token}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=1-130.0.2849.68`
        );
        ws.binaryType = 'arraybuffer';
        this._edgeWs = ws;
        const chunks = [];

        const fail = () => { try { ws.close(); } catch (e) { Diag.push('app', e); } done(false); };
        connectTimer = setTimeout(fail, 2000); // 连接超时（快速失败以便及时降级系统本地 TTS）

        ws.onerror = fail;
        // 合成完成前异常断开才算失败；合成完成后主动 close 属正常流程
        ws.onclose = () => { if (!settled && !synthDone) fail(); };

        ws.onopen = () => {
          clearTimeout(connectTimer);
          if (ws !== this._edgeWs || speakToken !== this.speechToken) {
            try { ws.close(); } catch (e) { Diag.push('app', e); }
            done(false);
            return;
          }
          const ts = new Date().toString();
          const config = 'X-Timestamp: ' + ts + '\r\nContent-Type: application/json; charset=utf-8\r\nPath: speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}';
          ws.send(config);
          const ratePct = Math.round((this.speechRate - 1) * 100); // 0.5 -> -50%
          const ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>"
            + `<voice name='${voice}'><prosody pitch='+0Hz' rate='${ratePct}%' volume='+0%'>`
            + clean.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&apos;')
            + '</prosody></voice></speak>';
          let reqId = '';
          try {
            if (window.crypto && window.crypto.getRandomValues) {
              reqId = Array.from(crypto.getRandomValues(new Uint8Array(16)))
                .map(b => b.toString(16).padStart(2, '0')).join('');
            }
          } catch (_) {}
          if (!reqId) {
            reqId = Array.from({length: 32}, () => Math.floor(Math.random() * 16).toString(16)).join('');
          }
          ws.send('X-RequestId: ' + reqId + '\r\nContent-Type: application/ssml+xml\r\nX-Timestamp: ' + ts + 'Z\r\nPath: ssml\r\n\r\n' + ssml);
        };

        ws.onmessage = (ev) => {
          if (ws !== this._edgeWs || speakToken !== this.speechToken) {
            try { ws.close(); } catch (e) { Diag.push('app', e); }
            done(false);
            return;
          }
          if (typeof ev.data === 'string') {
            if (ev.data.indexOf('Path:turn.end') >= 0) {
              synthDone = true;
              // 合成完毕：拼接音频流播放
              try { ws.close(); } catch (e) { Diag.push('app', e); }
              if (chunks.length === 0) { done(false); return; }
              const blob = new Blob(chunks, { type: 'audio/mpeg' });
              const url = URL.createObjectURL(blob);
              if (!this._edgeAudio) this._edgeAudio = new Audio();
              const audio = this._edgeAudio;
              const cleanupAudio = () => {
                if (this._edgeAudio === audio) this.stopEdgeAudio();
                else {
                  try { audio.pause(); } catch (_) {}
                  try { URL.revokeObjectURL(url); } catch (_) {}
                }
              };
              audio.onended = () => {
                if (speakToken === this.speechToken) this.finishSpeaking(speakToken);
                cleanupAudio();
              };
              audio.onerror = () => {
                if (speakToken === this.speechToken) this.finishSpeaking(speakToken);
                cleanupAudio();
              };
              audio.ontimeupdate=()=>this.syncLessonCassette?.();
              audio.src = url;
              audio.play().then(() => {
                if (speakToken !== this.speechToken) {
                  cleanupAudio();
                  done(false);
                  return;
                }
                done(true);
              }).catch(err => {
                console.warn('[EdgeTTS] play error, fallback local:', err);
                cleanupAudio();
                done(false);
              });
            }
            return;
          }
          // 二进制帧：前 2 字节大端头长度，其余为 MP3 音频数据
          const view = new DataView(ev.data);
          if (view.byteLength >= 2) {
            const headerLen = view.getUint16(0);
            if (2 + headerLen <= view.byteLength) {
              chunks.push(new Uint8Array(ev.data, 2 + headerLen));
            }
          }
        };
      }).catch(() => done(false));
    });
  }

  stopEdgeAudio() {
    // 主动停止：避免随后的连接关闭被误判为网络失败而触发冷却
    this._edgeStoppedIntentionally = true;
    if (this._edgeAudio) {
      try { this._edgeAudio.pause(); } catch (e) { Diag.push('app', e); }
      if (this._edgeAudio.src && this._edgeAudio.src.startsWith('blob:')) {
        try { URL.revokeObjectURL(this._edgeAudio.src); } catch (e) { Diag.push('app', e); }
      }
      this._edgeAudio.src = '';
    }
    if (this._edgeWs) {
      try { this._edgeWs.close(); } catch (e) { Diag.push('app', e); }
      this._edgeWs = null;
    }
  }

  // 勾选单词/词组批量朗读：按顺序依次连读，词间自然停顿；朗读中再次调用即停止
  speakEnglishQueue(words,lesson=false) {
    const list = (Array.isArray(words) ? words : [])
      .map(w => this.cleanSpeechText(w, lesson))
      .filter(Boolean)
      .slice(0, 50);
    if (list.length === 0) return;

    if (this.speaking && (this.speakingVia === 'queue-sherpa' || this.speakingVia === 'queue-native' || this.speakingVia === 'queue-web')) {
      this.stopSpeaking();
      return;
    }
    this.stopSpeaking();

    const token = ++this.speechToken;
    if(lesson)this._lessonSpeechToken=token;
    const bridge = window.__SecurityEngine;
    let started = false;

    // 0) 离线多音色队列（Sherpa-ONNX）：顺序连读，词间自然停顿
    if (bridge && typeof bridge.sherpaSpeakQueue === 'function') {
      try {
        if (bridge.sherpaSpeakQueue(JSON.stringify(list), this.speechRate)) {
          this.speaking = true;
          this.speakingKey = null;
          this.speakingSource = null;
          this.speakingVia = 'queue-sherpa';
          this._maybeNotifySherpaColdLoading();
          started = true;
        }
      } catch (e) { Diag.push('app', e); }
    }

    // 1) 安卓原生队列：仅在离线引擎未接管时回落，避免双引擎重叠发声
    if (!started && bridge && typeof bridge.speakQueue === 'function') {
      try {
        if (bridge.speakQueue(JSON.stringify(list), this.speechRate)) {
          this.speaking = true;
          this.speakingKey = null;
          this.speakingSource = null;
          this.speakingVia = 'queue-native';
          started = true;
        }
      } catch (e) { Diag.push('app', e); }
    }

    // 2) 浏览器队列：连续 speak 自动排队，最后一句结束/出错时收尾
    if (!started && window.speechSynthesis && window.SpeechSynthesisUtterance) {
      try {
        window.speechSynthesis.cancel();
        if (!this.cachedSpeechVoice) this.warmupSpeechVoices();
        list.forEach((text, idx) => {
          const utter = new window.SpeechSynthesisUtterance(text);
          utter.lang = 'en-US';
          utter.rate = this.speechRate;
          utter.pitch = 1.0;
          utter.volume = 1.0;
          utter.onboundary = event => {
            if(token!==this.speechToken)return;
            const before=list.slice(0,idx).reduce((n,s)=>n+s.length,0);
            this._lessonSpeechProgress=(before+event.charIndex+(event.charLength||0))/Math.max(1,list.reduce((n,s)=>n+s.length,0));
            this.syncLessonCassette?.();
          };
          if (this.cachedSpeechVoice) {
            try { utter.voice = this.cachedSpeechVoice; } catch (e) { Diag.push('app', e); }
          }
          if (idx === list.length - 1) {
            utter.onboundary = event => {
              if (token !== this.speechToken) return;
              const before = list.slice(0, idx).reduce((n, s) => n + s.length, 0);
              const total = Math.max(1, list.reduce((n, s) => n + s.length, 0));
              this._lessonSpeechProgress = Math.min(1, (before + event.charIndex + (event.charLength || 0)) / total);
              this.syncLessonCassette?.();
            };
            utter.onend = () => this.finishSpeaking(token);
            utter.onerror = () => {
              if (token!==this.speechToken) return;
              this.finishSpeaking(token);
              if (lesson) this.lessonSpeechFailure?.();
            };
          }
          window.speechSynthesis.speak(utter);
        });
        this.speaking = true;
        this.speakingKey = null;
        this.speakingSource = null;
        this.speakingVia = 'queue-web';
        started = true;
      } catch (e) { Diag.push('app', e); }
    }

    if (!started) {
      this.showToast(bridge ? '语音引擎未就绪，请稍后重试' : '当前设备不支持语音朗读');
      if (lesson) this.lessonSpeechFailure?.();
      return;
    }

    // 看门狗：按总字数估算上限，防止引擎无回调时浮条卡在朗读态；离线语音冷启动排队加载期间叠加 18s 宽限
    const totalLen = list.join(' ').length;
    const coldGraceMs = (this.speakingVia === 'queue-sherpa' && (this.isSherpaColdLoading() || (!this._sherpaReadyConfirmed && typeof window !== 'undefined' && window.__QUIZSHELL_DESKTOP__)))
      ? 18000
      : 0;
    const estMs = Math.min(180000, 4000 + totalLen * 160 * (1 / this.speechRate) + coldGraceMs);
    clearTimeout(this.speechSafetyTimer);
    this.speechSafetyTimer = setTimeout(() => this.finishSpeaking(token), estMs);
    this.syncSpeakButtons();
    if (typeof this.renderVocabSelectBar === 'function') {
      this.renderVocabSelectBar();
    }
  }

  markSpeaking(cleanText, source, via, token) {
    if(source==='stem' && this._lessonSpeech===this.getCurrentQuestion())this._lessonSpeechToken=token;
    this.speaking = true;
    this.speakingKey = cleanText;
    this.speakingSource = source;
    this.speakingVia = via;
    // 看门狗兜底：个别机型引擎不回调结束事件，按语速缩放估算自动收尾；离线语音冷加载期间叠加 18s 宽限避免短词提前终止
    const rateFactor = 1 / Math.max(0.4, Number(this.speechRate) || 1);
    const coldGraceMs = (via === 'sherpa' && (this.isSherpaColdLoading() || (!this._sherpaReadyConfirmed && typeof window !== 'undefined' && window.__QUIZSHELL_DESKTOP__)))
      ? 18000
      : 0;
    const estMs = Math.min(120000, Math.round((2500 + cleanText.length * 110) * rateFactor) + coldGraceMs);
    clearTimeout(this.speechSafetyTimer);
    this.speechSafetyTimer = setTimeout(() => this.finishSpeaking(token), estMs);
    this.syncSpeakButtons();
    if (typeof this.renderVocabSelectBar === 'function') {
      this.renderVocabSelectBar();
    }
  }

  finishSpeaking(token) {
    if (token !== this.speechToken) return; // 已开始新的朗读或已手动停止，忽略旧回调
    this.speaking = false;
    this.speakingKey = null;
    this.speakingSource = null;
    this.speakingVia = '';
    clearTimeout(this.speechSafetyTimer);
    this.speechSafetyTimer = null;
    this.syncSpeakButtons();
    // 生词勾选朗读的浮条状态跟随刷新
    if (typeof this.renderVocabSelectBar === 'function') {
      try { this.renderVocabSelectBar(); } catch (e) { Diag.push('app', e); }
    }
  }

  // 安卓原生 TTS 朗读结束/出错时由 MainActivity 通过 evaluateJavascript 回调
  handleNativeTtsDone() {
    if (this.speaking && (this.speakingVia === 'native' || this.speakingVia === 'queue-native')) {
      this.finishSpeaking(this.speechToken);
    }
  }

  // 离线多音色 TTS (Sherpa-ONNX) 播放完毕/出错时由 SherpaTtsManager 回调
  handleSherpaTtsDone(ok) {
    if (ok !== false) this._sherpaReadyConfirmed = true;
    if (this.speaking && (this.speakingVia === 'sherpa' || this.speakingVia === 'queue-sherpa')) {
      const prevKey = this.speakingKey;
      const prevSrc = this.speakingSource;
      if (ok === false && prevKey) {
        // Sherpa 离线语音未能正常发音时，立即无缝无感自动降级回落到系统本地 TTS，确保绝不静音！
        this.finishSpeaking(this.speechToken);
        this.speakLocal(prevKey, prevSrc, ++this.speechToken);
        return;
      }
      this.finishSpeaking(this.speechToken);
    }
  }

  stopSpeaking() {
    // 空闲切题/恢复不调用同步原生桥，避免等待 AudioTrack 或系统语音服务。
    const hadSpeech = Boolean(this.speaking || this.speakingKey || this.speakingVia ||
      window.speechSynthesis?.speaking || window.speechSynthesis?.pending);
    clearTimeout(this.speechSafetyTimer);
    this.speechSafetyTimer = null;
    if (hadSpeech) {
      this.speechToken++; // 令牌失效，丢弃所有旧朗读的迟到回调
    }
    this.speaking = false;
    this.speakingKey = null;
    this.speakingSource = null;
    this.speakingVia = '';
    this.stopEdgeAudio(); // 停掉在线语音的音频元素与未完成连接
    const bridge = window.__SecurityEngine;
    if (hadSpeech && bridge && typeof bridge.sherpaStop === 'function') {
      try { bridge.sherpaStop(); } catch (e) { Diag.push('app', e); }
    }
    if (hadSpeech && bridge && typeof bridge.stopSpeaking === 'function') {
      try { bridge.stopSpeaking(); } catch (e) { Diag.push('app', e); }
    }
    if (hadSpeech && window.speechSynthesis && window.speechSynthesis.cancel) {
      try { window.speechSynthesis.cancel(); } catch (e) { Diag.push('app', e); }
    }
    this.syncSpeakButtons();
    if (typeof this.renderVocabSelectBar === 'function') {
      this.renderVocabSelectBar();
    }
  }

  // 同步全部朗读按钮的播放态外观：练习题干 / 模考题干 / 生词卡片 / 生词列表
  syncSherpaPlayingState() {
    const playing = this.speaking && (this.speakingVia === 'sherpa' || this.speakingVia === 'queue-sherpa');
    if (playing && !this._sherpaPlayingVoice) {
      try { this._sherpaPlayingVoice = JSON.parse(window.__SecurityEngine?.sherpaStatus() || '{}').voice || null; } catch (_) {}
    }
    if (!playing) this._sherpaPlayingVoice = null;
    document.querySelectorAll('.sherpa-voice-item').forEach(item => {
      item.classList.toggle('is-playing', Boolean(playing && item.dataset.voiceId === this._sherpaPlayingVoice));
    });
  }

  syncSpeakButtons() {
    this.syncLessonCassette?.();
    this.syncSherpaPlayingState();
    const key = this.speaking ? this.speakingKey : null;

    const setPill = (btn, playing, idleTitle) => {
      if (!btn) return;
      btn.classList.toggle('speaking', playing);
      const label = btn.querySelector('span');
      if (label) label.textContent = playing ? '停止' : '朗读';
      const useEl = btn.querySelector('use');
      if (useEl) useEl.setAttribute('href', playing ? '#i-stop' : '#i-volume');
      btn.title = playing ? '停止朗读' : idleTitle;
    };

    setPill(this.dom.speakStemBtn, key !== null && this.speakingSource === 'stem', '朗读英文题干');
    setPill(this.dom.examSpeakBtn, key !== null && this.speakingSource === 'exam', '朗读英文题干');

    document.querySelectorAll('.vocab-speak-btn').forEach(btn => {
      const word = btn.dataset.word || '';
      const playing = key !== null && this.cleanSpeechText(word) === key;
      btn.classList.toggle('speaking', playing);
      btn.title = playing ? '停止朗读' : '朗读单词';
    });

    // 划词汉译卡内的朗读按钮：跟随朗读状态切换图标与文案（卡片每次查询重渲染，实时查询节点）
    const selSpeakBtn = document.getElementById('text-select-speak-btn');
    if (selSpeakBtn) {
      const playing = key !== null && this.speakingSource === 'selection';
      selSpeakBtn.classList.toggle('speaking', playing);
      const label = document.getElementById('text-select-speak-label');
      if (label) label.textContent = playing ? '停止' : '朗读';
      const icon = document.getElementById('text-select-speak-icon');
      if (icon) icon.setAttribute('href', playing ? '#i-stop' : '#i-volume');
      selSpeakBtn.title = playing ? '停止朗读' : '朗读所选英文';
    }
  }
}, {
  published: '_edgeAudio _lessonSpeechProgress _lessonSpeechToken',
  inputs: '_lessonSpeech dom speechRate',
  state: '_edgeAudio _edgeCooldownUntil _edgePrimed _edgeStoppedIntentionally _edgeWs _lastSherpaColdToastAt' + ' ' +
    '_lessonSpeechProgress _lessonSpeechToken _sherpaPendingPreview _sherpaPlayingVoice' + ' ' +
    '_sherpaReadyConfirmed _sherpaUiInit _speechVoicesBound cachedSpeechVoice speaking speakingKey' + ' ' +
    'speakingSource speakingVia speechSafetyTimer speechToken',
  elements: 'examSpeakBtn speakStemBtn',
  services: 'escapeHtml getCurrentQuestion getSpeechRateSteps lessonSpeechFailure renderVocabSelectBar' + ' ' +
    'setSpeechRate showConfirm showToast stripHtml syncLessonCassette syncSpeechRateButtons',
  statics: 'EDGE_TTS_TOKEN EDGE_TTS_VOICE USE_EDGE_TTS sha256'
});
