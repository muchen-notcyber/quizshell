// ==========================================================================
// AI 助教 · 识题层（L1 截屏 + L2 拍照/相册）
// L2 走 WebView 自带 <input type=file>（MainActivity 已接 onShowFileChooser）；
// L1 走原生 captureScreen 桥（仅 APK 内可用，浏览器回落 null）。
// 图片统一 canvas 压缩：长边 ≤1600px、JPEG q0.85 起、≤1.5MB。
// ==========================================================================
(function () {
  'use strict';

  const MAX_SIDE = 1600;
  const MAX_DATAURL_CHARS = 2000000; // ≈1.5MB 二进制

  // 图片 dataURL → 压缩后的 jpeg dataURL
  function compressDataUrl(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        let canvas = null;
        try {
          let w = img.naturalWidth, h = img.naturalHeight;
          if (!w || !h || w <= 0 || h <= 0) {
            reject(new Error('图片尺寸无效或已损坏，请重新选择图片'));
            return;
          }
          const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
          canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx2d = canvas.getContext('2d');
          if (!ctx2d) {
            reject(new Error('画布初始化失败'));
            return;
          }
          ctx2d.fillStyle = '#ffffff';
          ctx2d.fillRect(0, 0, w, h);
          ctx2d.drawImage(img, 0, 0, w, h);
          let q = 0.85;
          let out = canvas.toDataURL('image/jpeg', q);
          while (out.length > MAX_DATAURL_CHARS && q > 0.4) {
            q -= 0.1;
            out = canvas.toDataURL('image/jpeg', q);
          }
          if (out.length > MAX_DATAURL_CHARS) {
            reject(new Error('图片压缩后仍过大（>1.5MB），请换一张更清晰或更小的图'));
            return;
          }
          resolve({ dataUrl: out, width: w, height: h });
        } catch (e) {
          reject(e);
        } finally {
          if (canvas) { canvas.width = 0; canvas.height = 0; }
          img.onload = null;
          img.onerror = null;
          try { img.src = ''; } catch (_) {}
        }
      };
      img.onerror = () => {
        img.onload = null;
        img.onerror = null;
        reject(new Error('图片读取失败'));
      };
      img.src = dataUrl;
    });
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('图片文件读取失败'));
      reader.readAsDataURL(file);
    });
  }

  // 选图（useCamera=true 时拉起后置相机），返回压缩结果或 null（用户取消）
  function pickAndCompress(useCamera) {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      if (useCamera) input.setAttribute('capture', 'environment');
      input.style.display = 'none';
      let settled = false;
      let processing = false;
      let focusTimer = null;
      const cleanup = () => {
        if (focusTimer) { clearTimeout(focusTimer); focusTimer = null; }
        window.removeEventListener('focus', onFocus);
        input.remove();
      };
      const done = v => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(v);
      };
      const fail = err => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const onFocus = () => {
        if (processing || settled) return;
        if (focusTimer) clearTimeout(focusTimer);
        // Android WebView 从相机/相册返回后 ContentProvider 解析 URI 可能慢于 window.focus，放宽至 2500ms 避免误吞用户照片
        focusTimer = setTimeout(() => {
          if (!settled && !processing && (!input.files || !input.files.length)) done(null);
        }, 2500);
      };
      input.addEventListener('change', async () => {
        if (settled) return;
        if (focusTimer) { clearTimeout(focusTimer); focusTimer = null; }
        const file = input.files && input.files[0];
        if (!file) return done(null);
        processing = true;
        try {
          const raw = await fileToDataUrl(file);
          done(await compressDataUrl(raw));
        } catch (e) {
          fail(e instanceof Error ? e : new Error('图片处理失败，请重试'));
        }
      });
      input.addEventListener('cancel', () => done(null));
      window.addEventListener('focus', onFocus);
      document.body.appendChild(input);
      input.click();
    });
  }

  // L1：原生截屏（PixelCopy 级别保真由原生侧保证；此处走 WebView.draw 桥）
  async function captureNative() {
    const bridge = window.__SecurityEngine;
    if (!bridge || typeof bridge.captureScreen !== 'function') return null;
    try {
      const b64 = bridge.captureScreen();
      if (!b64) return null;
      return await compressDataUrl('data:image/jpeg;base64,' + b64);
    } catch (e) {
      if (window.__Diag) window.__Diag.push('ai_screen.capture', e);
      return null;
    }
  }

  // 多模态识别：图片 → {question, options, diagramDescription, confidence, uncertainParts}
  async function recognize(shot, opts) {
    opts = opts || {};
    const A = window.AIAssistant;
    if (!A || !A.configured()) throw new Error('请先配置 API');
    const used = typeof A.usageToday === 'function' ? A.usageToday() : 0;
    const limit = (A.cfg && A.cfg.dailyLimit) || 50;
    if (used >= limit) {
      const err = new Error(`已达今日上限（${used}/${limit}）`);
      err.limitReached = true;
      err.used = used;
      err.limit = limit;
      throw err;
    }
    const baseCfg = typeof A.getEffectiveCfg === 'function' ? A.getEffectiveCfg() : A.cfg;
    const isGw = baseCfg.providerMode === 'gateway';
    if (isGw && shot && shot.dataUrl && String(shot.dataUrl).length > 220000) {
      throw new Error('官方体验网关请求体有限且暂不支持大图识题，请在 AI 设置中改用支持视觉模型的自有 API');
    }
    const cfg = Object.assign({}, baseCfg, {
      model: isGw ? '' : (baseCfg.visionModel || baseCfg.model)
    });
    const messages = [
      { role: 'system', content: window.AIPrompts.recognizeSystem() },
      { role: 'user', content: window.AIClient.visionUserContent(window.AIPrompts.recognizeUser(), shot.dataUrl) }
    ];
    const raw = await window.AIClient.chat(cfg, messages, {
      maxTokens: 1200,
      temperature: 0.1,
      timeoutMs: opts.timeoutMs,
      onAbort: opts.onAbort,
      abortedMessage: opts.abortedMessage || '识题已取消'
    });
    const rec = window.AIClient.extractJson(raw);
    if (!rec || !String(rec.question || '').trim()) {
      throw new Error('未能识别出题目，请拍得再清晰一些（题目主体放画面中央）');
    }
    const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
    rec.options = Array.isArray(rec.options)
      ? rec.options.map((item, idx) => {
        if (item && typeof item === 'object') {
          const k = String(item.key || item.label || letters[idx] || 'A').trim().toUpperCase().charAt(0);
          return { key: k, text: String(item.text || item.content || '').trim() };
        }
        const s = String(item || '').trim();
        const m = s.match(/^([A-Za-z])[.、．:：\s]\s*(.+)$/);
        return { key: m ? m[1].toUpperCase() : (letters[idx] || 'A'), text: m ? m[2].trim() : s };
      }).filter(o => o.text)
      : [];
    if (typeof A.incrUsage === 'function') A.incrUsage();
    rec._shot = shot;
    return rec;
  }

  window.AIScreen = { compressDataUrl, pickAndCompress, captureNative, recognize, MAX_SIDE };
})();
