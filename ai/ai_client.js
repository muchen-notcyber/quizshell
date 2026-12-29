// ==========================================================================
// AI 助教 · 客户端：OpenAI-compatible /chat/completions
// Key 存在用户本机设置里（个人使用，不上架分发）；支持流式/非流式与多种兼容网关
// ==========================================================================
(function () {
  'use strict';

  const TIMEOUT_MS = 300000;

  function nonnegativeSetting(value, fallback) {
    const n = Number(value);
    return value != null && value !== '' && Number.isFinite(n) && n >= 0 ? n : fallback;
  }

  /**
   * 清洗 API Key（去除首尾空白、换行以及误复制的重复 Bearer 前缀）。
   */
  function cleanApiKey(apiKey) {
    return String(apiKey || '')
      .replace(/[\r\n]+/g, '')
      .trim()
      .replace(/^Bearer\s+/i, '')
      .trim();
  }

  /**
   * 解析候选对话端点列表，兼容完整 /chat/completions 与遗漏 /v1 的地址。
   */
  function resolveCandidateUrls(baseUrl) {
    const raw = String(baseUrl || '').trim();
    if (!raw) return [];
    const appendSuffix = (urlStr, suffix) => {
      try {
        const u = new URL(urlStr);
        const cleanPath = u.pathname.replace(/\/+$/, '');
        u.pathname = (cleanPath === '/' ? '' : cleanPath) + suffix;
        return u.toString();
      } catch (e) {
        const qIdx = urlStr.indexOf('?');
        const hIdx = urlStr.indexOf('#');
        let cut = urlStr.length;
        if (qIdx !== -1) cut = Math.min(cut, qIdx);
        if (hIdx !== -1) cut = Math.min(cut, hIdx);
        const head = urlStr.slice(0, cut).replace(/\/+$/, '');
        const tail = urlStr.slice(cut);
        return head + suffix + tail;
      }
    };
    const pathOf = (urlStr) => {
      try { return new URL(urlStr).pathname.replace(/\/+$/, ''); }
      catch (e) { return urlStr.split(/[?#]/)[0].replace(/\/+$/, ''); }
    };
    const p0 = pathOf(raw);
    if (/\/(?:chat\/completions|api\/ai\/chat)$/i.test(p0)) return [raw];
    const normalized = raw.replace(/(\/responses)(\/?)(?=$|[?#])/i, '');
    const list = [appendSuffix(normalized, '/chat/completions')];
    const basePath = pathOf(normalized);
    if (!/\/(?:v\d+(?:alpha|beta)?|openai|compatible-mode\/v\d+)$/i.test(basePath)) {
      list.push(appendSuffix(normalized, '/v1/chat/completions'));
    }
    return list;
  }

  function buildUrl(baseUrl) {
    return resolveCandidateUrls(baseUrl)[0] || '/chat/completions';
  }

  /**
   * 统一提取字符串或分片数组形式的内容文本（兼容多模态/Anthropic 风格分片）。
   */
  function extractPartText(val) {
    if (val == null) return '';
    if (typeof val === 'string') return val;
    if (Array.isArray(val)) return val.map(extractPartText).join('');
    if (typeof val === 'object') {
      if (typeof val.text === 'string') return val.text;
      if (val.text && typeof val.text === 'object' && typeof val.text.value === 'string') return val.text.value;
      if (typeof val.content === 'string') return val.content;
      if (typeof val.value === 'string') return val.value;
    }
    return '';
  }

  /**
   * 提取 API 响应体内嵌的错误信息（部分网关会以 HTTP 200 返回 error JSON）。
   */
  function extractErrorDetail(obj) {
    if (!obj || typeof obj !== 'object') return '';
    if (obj.error) {
      if (typeof obj.error === 'string') return obj.error;
      return obj.error.message || obj.error.msg || obj.error.code || JSON.stringify(obj.error);
    }
    if (obj.base_resp && Number(obj.base_resp.status_code) !== 0) {
      return obj.base_resp.status_msg || ('错误码 ' + obj.base_resp.status_code);
    }
    if (obj.success === false && (obj.message || obj.msg)) {
      return String(obj.message || obj.msg);
    }
    if (!obj.choices && !obj.message && !obj.output && !obj.output_text && obj.code != null && Number(obj.code) !== 0 && Number(obj.code) !== 200) {
      return String(obj.message || obj.msg || ('接口错误码 ' + obj.code));
    }
    return '';
  }

  /**
   * 从非流式 JSON 响应对象中抽取正文、思考内容、结束原因与内嵌错误。
   */
  function extractPayloadTexts(data) {
    const err = extractErrorDetail(data);
    const choice = data && Array.isArray(data.choices) && data.choices[0] ? data.choices[0] : null;
    const msg = choice && choice.message ? choice.message : (data && data.message ? data.message : null);
    const delta = choice && choice.delta ? choice.delta : null;

    let content = '';
    if (msg && msg.content != null) content = extractPartText(msg.content);
    else if (delta && delta.content != null) content = extractPartText(delta.content);
    else if (choice && choice.text != null) content = extractPartText(choice.text);
    else if (data && data.response != null) content = extractPartText(data.response);
    else if (data && data.output_text != null) content = extractPartText(data.output_text);
    else if (data && data.content != null) content = extractPartText(data.content);

    let reasoning = '';
    if (msg) {
      reasoning = extractPartText(msg.reasoning_content || msg.reasoning || msg.thinking || '');
    } else if (delta) {
      reasoning = extractPartText(delta.reasoning_content || delta.reasoning || delta.thinking || '');
    }

    const finishReason = choice && choice.finish_reason ? String(choice.finish_reason) : '';
    return { content, reasoning, error: err, finishReason };
  }

  /**
   * 剥离模型输出中的 <think>...</think> / <thinking>...</thinking> / <thought>...</thought> 思考标签。
   */
  function stripThinkTags(text) {
    if (text == null) return '';
    let t = String(text);
    t = t.replace(/<(?:think|thinking|thought)>[\s\S]*?<\/(?:think|thinking|thought)>/gi, '');
    // 流式或截断场景下可能只有未闭合的 <think>...
    const openIdx = t.search(/<(?:think|thinking|thought)>/i);
    if (openIdx !== -1) t = t.slice(0, openIdx);
    return t.trim();
  }

  // 与 JSON 单反斜杠转义（\f / \t / \r / \b / \n）重名的常见 LaTeX 命令后缀匹配规则
  const LATEX_COLLISION_RE = {
    f: /^(?:rac|orall)\b/,
    t: /^(?:imes|ext|heta|au|an|frac|ilde|riangle|herefore)\b|^o(?![a-zA-Z])/,
    r: /^(?:ho|ight|angle|ceil|floor|ightarrow)\b/,
    b: /^(?:eta|ar|inom|oldsymbol|ullet|ecause|ig[glmr]?)\b/,
    n: /^(?:eq|abla)\b/
  };

  /**
   * 还原已被原生 JSON.parse 静默解析成控制字符的 LaTeX 命令（例如 \x0Crac → \frac）。
   *
   * 参数:
   *   str: 经 JSON.parse 得到的字符串
   * 返回:
   *   修复后的字符串
   */
  function restoreLatexControlChars(str) {
    if (typeof str !== 'string' || !/[\x08\x09\x0C\x0D]/.test(str)) return str;
    return str
      .replace(/\x0C(?=(?:rac|orall)\b)/g, '\\f')
      .replace(/\x08(?=(?:eta|ar|inom|oldsymbol|ullet|ecause|ig[glmr]?)\b)/g, '\\b')
      .replace(/\x0D(?=(?:ho|ight|angle|ceil|floor|ightarrow)\b)/g, '\\r')
      .replace(/\x09(?=(?:imes|ext|heta|au|an|frac|ilde|riangle|herefore)\b|o(?![a-zA-Z]))/g, '\\t');
  }

  /**
   * 递归修复解析后的 JSON 值中因单反斜杠 LaTeX 转义产生的控制字符。
   *
   * 参数:
   *   val: JSON 解析后的任意值
   * 返回:
   *   修复后的值
   */
  function restoreLatexInValue(val) {
    if (typeof val === 'string') return restoreLatexControlChars(val);
    if (Array.isArray(val)) return val.map(restoreLatexInValue);
    if (val && typeof val === 'object') {
      const keys = Object.keys(val);
      for (let i = 0; i < keys.length; i++) {
        val[keys[i]] = restoreLatexInValue(val[keys[i]]);
      }
    }
    return val;
  }

  /**
   * 修复 JSON 字符串字面量内部未转义的换行/回车/制表符及单反斜杠 LaTeX 命令。
   *
   * 参数:
   *   str: 原始候选 JSON 字符串
   * 返回:
   *   转义修复后的 JSON 字符串
   */
  function repairJsonControlChars(str) {
    let out = '';
    let inStr = false;
    let escaped = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (inStr) {
        if (escaped) {
          out += ch;
          escaped = false;
        } else if (ch === '\\') {
          const next = str[i + 1];
          if (next == null) {
            out += '\\\\';
            continue;
          }
          if (next === '\\' || next === '"' || next === '/') {
            out += ch + next;
            i++;
            continue;
          }
          if (next === 'u' && /^[0-9a-fA-F]{4}/.test(str.slice(i + 2, i + 6))) {
            out += ch;
            escaped = true;
            continue;
          }
          const collisionRe = LATEX_COLLISION_RE[next];
          if (collisionRe) {
            if (collisionRe.test(str.slice(i + 2, i + 16))) {
              // 明确是 LaTeX 命令（如 \frac、\times、\rho、\beta、\neq），补成双反斜杠
              out += '\\\\' + next;
              i++;
            } else {
              out += ch;
              escaped = true;
            }
            continue;
          }
          // 其他非合法 JSON 转义字符（如 \sqrt、\cdot、\alpha、\eta、\Delta、\%、\( 等）自动补双反斜杠
          out += '\\\\' + next;
          i++;
        } else if (ch === '"') {
          out += ch;
          inStr = false;
        } else if (ch === '\n') {
          out += '\\n';
        } else if (ch === '\r') {
          out += '\\r';
        } else if (ch === '\t') {
          out += '\\t';
        } else {
          out += ch;
        }
      } else {
        if (ch === '"') inStr = true;
        out += ch;
      }
    }
    return out;
  }

  // 从模型回复中提取 JSON（剥离 <think> 思考标签、```json 围栏与前后说明文字，并容错字符串内未转义换行与字段内嵌三反引号）
  function extractJson(text) {
    if (text == null || !String(text).trim()) {
      const e = new Error('模型返回为空');
      e.rawText = '';
      throw e;
    }
    let t = String(text).replace(/^\uFEFF/, '').trim();
    t = t.replace(/<(?:think|thinking|thought)>[\s\S]*?<\/(?:think|thinking|thought)>/gi, '').trim();
    t = t.replace(/^<(?:think|thinking|thought)>\s*/i, '').trim();

    const tryParseCandidate = (candidate) => {
      try {
        return restoreLatexInValue(JSON.parse(candidate));
      } catch (e1) {
        try {
          const repaired = repairJsonControlChars(candidate).replace(/,\s*([}\]])/g, '$1');
          return restoreLatexInValue(JSON.parse(repaired));
        } catch (e2) {
          return null;
        }
      }
    };

    // 引号感知的括号平衡扫描器：提取首个完整合法顶层 JSON 对象，跳过前导空对象 `{}`，避免杂文花括号干扰
    const scanBalancedJson = (srcStr) => {
      let unclosedStart = -1;
      let emptyFallback = null;
      for (let i = 0; i < srcStr.length; i++) {
        if (srcStr[i] !== '{') continue;
        let depth = 0;
        let inStr = false;
        let escaped = false;
        let matchedEnd = -1;
        for (let j = i; j < srcStr.length; j++) {
          const ch = srcStr[j];
          if (inStr) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === '"') inStr = false;
            continue;
          }
          if (ch === '"') { inStr = true; continue; }
          if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) { matchedEnd = j; break; }
          }
        }
        if (matchedEnd === -1) {
          if (unclosedStart === -1) unclosedStart = i;
          continue;
        }
        const candidate = srcStr.slice(i, matchedEnd + 1);
        const parsed = tryParseCandidate(candidate);
        if (parsed && typeof parsed === 'object') {
          if (!Array.isArray(parsed) && Object.keys(parsed).length === 0) {
            if (!emptyFallback) emptyFallback = parsed;
            i = matchedEnd;
            continue;
          }
          return { parsed, emptyFallback, unclosedStart };
        }
      }
      return { parsed: null, emptyFallback, unclosedStart };
    };

    const directScan = scanBalancedJson(t);
    if (directScan.parsed) return directScan.parsed;

    // 原文未命中时再剥离外层 Markdown 代码围栏重试（先整块外围栏，再宽松首尾剥离）
    let stripped = t;
    const outerFence = t.match(/^```(?:json)?\s*[\r\n]?([\s\S]*?)```\s*$/i);
    if (outerFence && outerFence[1] && outerFence[1].includes('{')) {
      stripped = outerFence[1].trim();
    } else {
      const anyFence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
      if (anyFence && anyFence[1] && anyFence[1].includes('{')) {
        stripped = anyFence[1].trim();
      } else {
        stripped = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
      }
    }
    let unclosedStart = directScan.unclosedStart;
    let emptyFallback = directScan.emptyFallback;
    if (stripped !== t) {
      const fenceScan = scanBalancedJson(stripped);
      if (fenceScan.parsed) return fenceScan.parsed;
      if (!emptyFallback && fenceScan.emptyFallback) emptyFallback = fenceScan.emptyFallback;
      if (unclosedStart === -1) unclosedStart = fenceScan.unclosedStart;
    }
    if (emptyFallback) return emptyFallback;

    const err = new Error(unclosedStart !== -1 ? '模型返回在生成 JSON 过程中被截断，请重试或换用标准/深挖模式' : '回复中没有完整 JSON');
    err.rawText = String(text);
    throw err;
  }

  function friendlyError(status, bodyText) {
    if (status === 401 || status === 403) return 'API Key 无效或无权限（' + status + '）';
    if (status === 404) return '接口地址不对（404）：请检查 API 地址（通常到 /v1 为止）';
    if (status === 429) return '触发限流（429）：请稍后再试或调低每日上限';
    if (status >= 500) return '服务端错误（' + status + '）：请换模型或稍后再试';
    let detail = '';
    try {
      const parsed = JSON.parse(bodyText);
      detail = extractErrorDetail(parsed);
    } catch (e) { /* ignore */ }
    return '请求失败（' + status + '）' + (detail ? '：' + detail : '');
  }

  /**
   * 处理单条已解析的流式 JSON 对象（兼容 OpenAI SSE、Responses API 及 Ollama NDJSON）。
   */
  function processJsonObjectDelta(j, state, onDelta) {
    if (state.done || !j || typeof j !== 'object') return;
    const errDetail = extractErrorDetail(j);
    if (errDetail && !(j.choices && j.choices.length)) {
      throw new Error('接口返回错误：' + errDetail);
    }

    const choice = Array.isArray(j.choices) && j.choices[0] ? j.choices[0] : null;
    if (choice && choice.finish_reason) {
      state.finishReason = String(choice.finish_reason);
      state.done = true;
    } else if (j.done_reason) state.finishReason = String(j.done_reason);
    if (j.done === true || j.type === 'response.completed') state.done = true;
    if (j.type === 'response.failed' || j.type === 'response.incomplete') {
      throw new Error('模型响应未完成：' + (extractErrorDetail(j.response) || j.type));
    }

    let d = '';
    let dr = '';
    if (choice) {
      const delta = choice.delta;
      const msg = choice.message;
      if (delta) {
        d = extractPartText(delta.content != null ? delta.content : delta.text);
        dr = extractPartText(delta.reasoning_content || delta.reasoning || delta.thinking);
      } else if (msg) {
        d = extractPartText(msg.content);
        dr = extractPartText(msg.reasoning_content || msg.reasoning || msg.thinking);
      } else if (choice.text != null) {
        d = extractPartText(choice.text);
      }
    } else if (j.type === 'response.output_text.delta' && typeof j.delta === 'string') {
      d = j.delta;
    } else if (j.message && typeof j.message === 'object') {
      if (j.message.content != null) d = extractPartText(j.message.content);
      dr = extractPartText(j.message.reasoning_content || j.message.reasoning || j.message.thinking);
    } else if (typeof j.response === 'string') {
      d = j.response;
    }

    if (dr) state.reasoning += dr;
    if (d) state.full += d;
    if ((d || dr) && typeof onDelta === 'function') {
      onDelta(d, state.full, state.reasoning);
    }
  }

  /**
   * 解析单条 SSE data 行并累积到状态对象。
   */
  function processSseLine(line, state, onDelta) {
    if (state.done) return;
    const t = String(line || '').trim();
    if (!t || t.startsWith(':') || !t.startsWith('data:')) return;
    const payload = t.slice(5).trim();
    if (payload === '[DONE]') { state.done = true; return; }
    if (!payload) return;
    let j;
    try {
      j = JSON.parse(payload);
    } catch (e) {
      return;
    }
    processJsonObjectDelta(j, state, onDelta);
  }

  /**
   * 解析单条 NDJSON 行（如 Ollama 原生 /api/chat 逐行 JSON 流）。
   */
  function processNdjsonLine(line, state, onDelta) {
    const t = String(line || '').trim();
    if (!t || t[0] !== '{') return false;
    let j;
    try {
      j = JSON.parse(t);
    } catch (e) {
      return false;
    }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return false;
    processJsonObjectDelta(j, state, onDelta);
    return true;
  }

  /**
   * 识别并解析多行 NDJSON 文本；仅当非空行不少于 2 行且全部为 JSON 对象时返回解析结果。
   */
  function tryParseNdjson(trimmed, onDelta) {
    const lines = String(trimmed || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) return null;
    const objs = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i][0] !== '{') return null;
      try {
        const obj = JSON.parse(lines[i]);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
        objs.push(obj);
      } catch (e) {
        return null;
      }
    }
    const state = { full: '', reasoning: '', finishReason: '' };
    objs.forEach(obj => processJsonObjectDelta(obj, state, onDelta));
    return { content: state.full, reasoning: state.reasoning, finishReason: state.finishReason };
  }

  /**
   * 处理整体文本响应（支持 SSE 文本、NDJSON、JSON 响应体，并识别误返 HTML 页）。
   */
  function parseTextResponse(rawText, onDelta) {
    const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trim();
    if (!trimmed) return { content: '', reasoning: '', finishReason: '' };
    if (/^<(?:!doctype|html)\b/i.test(trimmed)) {
      throw new Error('接口返回了网页而非 API 数据，请检查 API 地址是否正确');
    }
    if (/^(?:data:|event:|id:|retry:)/m.test(trimmed) && !trimmed.startsWith('{')) {
      const state = { full: '', reasoning: '', finishReason: '' };
      trimmed.split(/\r?\n/).forEach(line => processSseLine(line, state, onDelta));
      return { content: state.full, reasoning: state.reasoning, finishReason: state.finishReason };
    }
    let data;
    try {
      data = JSON.parse(trimmed);
    } catch (e) {
      // 兼容 Ollama / 中转网关返回的多行 NDJSON 流文本
      const nd = tryParseNdjson(trimmed, onDelta);
      if (nd) return nd;
      // 某些中继在正文开头附带日志或空行后再跟 SSE
      if (/\bdata:\s*\{/i.test(trimmed)) {
        const state = { full: '', reasoning: '', finishReason: '' };
        trimmed.split(/\r?\n/).forEach(line => processSseLine(line, state, onDelta));
        return { content: state.full, reasoning: state.reasoning, finishReason: state.finishReason };
      }
      throw new Error('接口返回的不是合法 JSON（前 60 字：' + trimmed.slice(0, 60) + '）');
    }
    const extracted = extractPayloadTexts(data);
    if (extracted.error && !extracted.content && !extracted.reasoning) {
      throw new Error('接口返回错误：' + extracted.error);
    }
    if (extracted.content && typeof onDelta === 'function') {
      onDelta(extracted.content, extracted.content, extracted.reasoning);
    }
    return extracted;
  }

  // 流式解析：支持标准 SSE、误标 Content-Type 的 SSE、NDJSON 以及直接返回 JSON 的网关，带单块空闲超时保护
  async function readStream(res, onDelta, timeoutMs, waitFor) {
    const ctype = String(res.headers.get('content-type') || '').toLowerCase();
    if (!res.body || !res.body.getReader) {
      const txt = await waitFor(res.text(), timeoutMs, '读取响应超时，请重试');
      return parseTextResponse(txt, onDelta);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let mode = ctype.includes('text/event-stream')
      ? 'sse'
      : (/(?:x-ndjson|ndjson|jsonlines)/.test(ctype) ? 'ndjson' : 'sniff');
    let sseBuf = '';
    let ndjsonBuf = '';
    let rawBuf = '';
    const state = { full: '', reasoning: '', finishReason: '' };
    let lastProgressAt = Date.now();
    const progressDelta = (d, full, reasoning) => {
      lastProgressAt = Date.now();
      if (typeof onDelta === 'function') onDelta(d, full, reasoning);
    };

    const consumeSseChunk = (chunkText, isFinal) => {
      sseBuf += chunkText;
      const lines = sseBuf.split(/\r?\n/);
      sseBuf = isFinal ? '' : (lines.pop() || '');
      for (const line of lines) {
        processSseLine(line, state, progressDelta);
        if (state.done) break;
      }
    };

    const consumeNdjsonChunk = (chunkText, isFinal) => {
      ndjsonBuf += chunkText;
      const lines = ndjsonBuf.split(/\r?\n/);
      ndjsonBuf = isFinal ? '' : (lines.pop() || '');
      for (const line of lines) {
        if (line.trim()) processNdjsonLine(line, state, progressDelta);
        if (state.done) break;
      }
    };

    // 严格判定是否为 NDJSON 流：首行自身须为完整合法 JSON 对象（以 } 结尾且可 JSON.parse），且后续行也以 { 起始；
    // 防止带缩进换行的格式化单条 JSON（如 "{\n  \"choices\": [\n    {"）被误判为 NDJSON 导致内容静默丢弃。
    const isMultiNdjsonLead = (s) => {
      const nl = s.indexOf('\n');
      if (nl === -1) return false;
      const firstLine = s.slice(0, nl).trim();
      if (!firstLine.startsWith('{') || !firstLine.endsWith('}')) return false;
      const rest = s.slice(nl + 1).trimStart();
      if (!rest.startsWith('{')) return false;
      try {
        const obj = JSON.parse(firstLine);
        return Boolean(obj && typeof obj === 'object' && !Array.isArray(obj));
      } catch (_) {
        return false;
      }
    };

    try {
      for (;;) {
        // 心跳、空分片不算模型输出；否则中转持续发心跳会让加载永不结束。
        const remaining = timeoutMs > 0 ? timeoutMs - (Date.now() - lastProgressAt) : Infinity;
        const { done, value } = await waitFor(reader.read(), Math.max(1, remaining), '模型长时间没有输出，已停止等待，请重试或检查 AI 设置');
        const chunk = done ? decoder.decode() : decoder.decode(value, { stream: true });
        if (chunk) {
          if (mode === 'sse') {
            consumeSseChunk(chunk, false);
          } else if (mode === 'ndjson') {
            consumeNdjsonChunk(chunk, false);
          } else {
            rawBuf += chunk;
            if (mode === 'sniff') {
              const lead = rawBuf.replace(/^\uFEFF/, '').trimStart();
              if (lead.length > 0) {
                if (/^(?:data:|event:|id:|retry:|:(?!\s*\{))/i.test(lead)) {
                  mode = 'sse';
                  const buffered = rawBuf.replace(/^\uFEFF/, '');
                  rawBuf = '';
                  consumeSseChunk(buffered, false);
                } else if (lead[0] === '{' || lead[0] === '[' || lead[0] === '<') {
                  if (lead[0] === '{' && isMultiNdjsonLead(lead)) {
                    mode = 'ndjson';
                    const buffered = rawBuf.replace(/^\uFEFF/, '');
                    rawBuf = '';
                    consumeNdjsonChunk(buffered, false);
                  } else {
                    mode = 'text';
                  }
                }
              }
            } else if (mode === 'text') {
              const lead = rawBuf.replace(/^\uFEFF/, '').trimStart();
              if (lead[0] === '{' && isMultiNdjsonLead(lead)) {
                mode = 'ndjson';
                const buffered = rawBuf.replace(/^\uFEFF/, '');
                rawBuf = '';
                consumeNdjsonChunk(buffered, false);
              }
            }
          }
        }
        if (state.done || done) {
          if (mode === 'sse') {
            consumeSseChunk('', true);
            return { content: state.full, reasoning: state.reasoning, finishReason: state.finishReason };
          }
          if (mode === 'ndjson') {
            consumeNdjsonChunk('', true);
            return { content: state.full, reasoning: state.reasoning, finishReason: state.finishReason };
          }
          return parseTextResponse(rawBuf, onDelta);
        }
      }
    } finally {
      // DONE/finish_reason 已代表完成，不再等待网关关闭 HTTP 连接。
      try { Promise.resolve(reader.cancel()).catch(() => {}); } catch (_) {}
      try { reader.releaseLock(); } catch (_) {}
    }
  }

  /**
   * 从流式输出中的残缺 JSON 或带思考标签文本实时提取可渲染的结构化预览。
   * 绝不抛错：支持半闭合字符串、未闭合对象/数组、转义换行与自由文本兜底。
   * @param {string} rawText 当前已累计的模型输出正文
   * @returns {{thinkingOnly:boolean, isFreeText:boolean, text:string, data:Object, activeField:string}}
   */
  function extractStreamingJsonPreview(rawText) {
    const empty = { thinkingOnly: false, isFreeText: false, text: '', data: {}, activeField: '' };
    if (rawText == null || !String(rawText).trim()) return empty;
    let t = String(rawText).replace(/^\uFEFF/, '');
    t = t.replace(/<(?:think|thinking|thought)>[\s\S]*?<\/(?:think|thinking|thought)>/gi, '');
    const openThinkIdx = t.search(/<(?:think|thinking|thought)>/i);
    if (openThinkIdx !== -1) {
      const beforeThink = t.slice(0, openThinkIdx).trim();
      if (!beforeThink) return { thinkingOnly: true, isFreeText: false, text: '', data: {}, activeField: '' };
      t = beforeThink;
    }
    t = t.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    if (!t) return empty;

    const firstBrace = t.indexOf('{');
    if (firstBrace === -1 || (firstBrace > 40 && !/^(?:答案|解析|结果|如下|请|以下)/.test(t))) {
      return { thinkingOnly: false, isFreeText: true, text: t, data: {}, activeField: 'freeText' };
    }

    const src = t.slice(firstBrace);
    let inStr = false;
    let escaped = false;
    const stack = [];
    let safeCutIdx = 1; // 至少保留开头 '{'
    let safeStack = ['{'];
    let lastStrKey = '';
    let curStrStart = -1;
    let expectingKey = true;

    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inStr) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inStr = false;
          if (expectingKey && curStrStart >= 0) {
            lastStrKey = src.slice(curStrStart, i);
          }
          curStrStart = -1;
        }
        continue;
      }
      if (ch === '"') {
        inStr = true;
        curStrStart = i + 1;
        continue;
      }
      if (ch === '{' || ch === '[') {
        stack.push(ch);
        safeCutIdx = i + 1;
        safeStack = stack.slice();
        expectingKey = ch === '{';
      } else if (ch === '}' || ch === ']') {
        if (stack.length > 0) stack.pop();
        safeCutIdx = i + 1;
        safeStack = stack.slice();
        expectingKey = false;
      } else if (ch === ',') {
        safeCutIdx = i;
        safeStack = stack.slice();
        expectingKey = stack[stack.length - 1] === '{';
      } else if (ch === ':') {
        expectingKey = false;
      }
    }

    const closeWithStack = (body, st) => {
      let res = body;
      for (let k = st.length - 1; k >= 0; k--) {
        res += st[k] === '{' ? '}' : ']';
      }
      return res;
    };

    const trimDanglingEscape = (s) => {
      // 若末尾断在半个转义序列上（孤立 '\' 或未凑齐 4 位 '\uXXX'），裁掉以保证 JSON.parse 合法
      if (/\\u[0-9a-fA-F]{0,3}$/.test(s)) {
        return s.replace(/\\u[0-9a-fA-F]{0,3}$/, '');
      }
      let bs = 0;
      for (let i = s.length - 1; i >= 0 && s[i] === '\\'; i--) bs++;
      return (bs % 2 === 1) ? s.slice(0, -1) : s;
    };

    const tryParseCompleted = (rawCandidate) => {
      try {
        return restoreLatexInValue(JSON.parse(rawCandidate));
      } catch (e1) {
        try {
          return restoreLatexInValue(JSON.parse(repairJsonControlChars(rawCandidate).replace(/,\s*([}\]])/g, '$1')));
        } catch (e2) {
          return null;
        }
      }
    };

    let parsed = null;
    if (inStr && !expectingKey) {
      // 当前正在输出某个字段值或数组元素字符串：裁掉末尾残缺转义后闭合引号与外层容器
      const cleanPrefix = trimDanglingEscape(src);
      parsed = tryParseCompleted(closeWithStack(cleanPrefix + '"', stack));
    } else if (!inStr) {
      const cleanedTail = src.replace(/,\s*$/, '');
      if (!/:\s*$/.test(cleanedTail)) {
        parsed = tryParseCompleted(closeWithStack(cleanedTail, stack));
      }
    }

    if (!parsed || typeof parsed !== 'object') {
      const fallbackBody = src.slice(0, safeCutIdx).replace(/,\s*$/, '');
      parsed = tryParseCompleted(closeWithStack(fallbackBody, safeStack));
    }

    if (!parsed || typeof parsed !== 'object') {
      return empty;
    }

    // 推算当前最末正在输出的高层区块名，供 UI 精确放置呼吸光标
    let activeField = '';
    const fieldOrder = [
      'uncertain', 'examPoint', 'summary', 'correctReason', 'optionAnalysis',
      'pitfalls', 'knowledgePoints', 'principle', 'relatedPoints', 'mnemonic', 'followUps',
      'plainExplanation', 'workedExample', 'nextTime'
    ];
    Object.keys(parsed).forEach(key => {
      if (fieldOrder.includes(key)) activeField = key;
    });
    if (!activeField && lastStrKey) activeField = lastStrKey;
    return { thinkingOnly: false, isFreeText: false, text: '', data: parsed, activeField };
  }

  /**
   * 针对严格推理模型（如 o1/o3/gpt-5/kimi-k2.5）对 400 参数报错做一次性自动降级适配。
   */
  function adaptPayloadFor400(payloadObj, bodyText) {
    const low = String(bodyText || '').toLowerCase();
    const next = Object.assign({}, payloadObj);
    let changed = false;
    if ('temperature' in next && /temperature/.test(low)) {
      delete next.temperature;
      changed = true;
    }
    if ('max_tokens' in next && /max_completion_tokens|unsupported.*max_tokens/.test(low)) {
      next.max_completion_tokens = next.max_tokens;
      delete next.max_tokens;
      changed = true;
    }
    if (next.stream === true && (/['"`]?\bstream\b['"`]?.*(?:not\s*supported|unsupported|invalid|false|disable)|(?:unsupported|invalid).*['"`]?\bstream\b['"`]?/.test(low))) {
      next.stream = false;
      changed = true;
    }
    return changed ? next : null;
  }

  function resolveDefaultGatewayUrl() {
    try {
      const bc = typeof window !== 'undefined' && window.__BRAND_CONFIG__;
      if (bc && bc.activationServerUrl) return String(bc.activationServerUrl).trim().replace(/\/+$/, '');
      if (typeof window !== 'undefined' && window.ShellActivation && typeof window.ShellActivation.getSyncCredential === 'function') {
        const c = window.ShellActivation.getSyncCredential();
        if (c && c.serverUrl) return String(c.serverUrl).trim().replace(/\/+$/, '');
      }
    } catch (_) {}
    return '';
  }

  // 发起对话请求；opts.onDelta 提供时走流式（增量回调 (delta, accumulated, reasoning)）
  async function chat(cfg, messages, opts) {
    opts = opts || {};
    const isGateway = cfg && cfg.providerMode === 'gateway';
    let targetBase = cfg && cfg.baseUrl;
    if (isGateway) {
      const gwUrl = String((cfg && cfg.gatewayUrl) || resolveDefaultGatewayUrl() || '').trim().replace(/\/+$/, '');
      if (!gwUrl) throw new Error('请先填写体验网关服务地址，或切换自定义 API Key');
      targetBase = /\/api\/ai\/chat$/i.test(gwUrl) ? gwUrl : (gwUrl + '/api/ai/chat');
    }
    const candidates = resolveCandidateUrls(targetBase);
    if (!candidates.length) throw new Error('API 地址不能为空');
    const cleanKey = cleanApiKey(cfg && cfg.apiKey);
    const headers = Object.assign({ 'Content-Type': 'application/json' }, (opts.extraHeaders || {}));
    if (cleanKey && !isGateway) headers['Authorization'] = 'Bearer ' + cleanKey;
    if (isGateway && window.ShellActivation && typeof window.ShellActivation.getSyncCredential === 'function') {
      try {
        const cred = window.ShellActivation.getSyncCredential();
        if (cred && cred.codeHash) headers['X-Sync-Code-Hash'] = cred.codeHash;
        if (cred && cred.deviceId) headers['X-Device-Id'] = cred.deviceId;
      } catch (_) {}
    }

    const wantStream = typeof opts.onDelta === 'function';
    let payloadObj = {
      model: isGateway ? '' : String(cfg.model || '').trim(),
      messages,
      stream: wantStream
    };
    // 0 表示交由服务商决定，显式用户额度优先于各功能的旧默认值。
    const maxTokens = nonnegativeSetting(cfg.maxTokens, opts.maxTokens || 1600);
    if (maxTokens > 0) payloadObj.max_tokens = Math.floor(maxTokens);
    if (opts.temperature !== null) {
      payloadObj.temperature = opts.temperature != null ? opts.temperature : 0.3;
    }

    let res = null;
    let activeController = null;
    let timedOut = false;
    let timeoutMessage = '';
    let userAborted = false;
    const timeoutMs = nonnegativeSetting(opts.timeoutMs, nonnegativeSetting(cfg.idleTimeoutSeconds, TIMEOUT_MS / 1000) * 1000);
    const maxDurationMs = nonnegativeSetting(opts.maxDurationMs, nonnegativeSetting(cfg.maxDurationMinutes, 0) * 60000);

    const createAbortError = (msg) => {
      const err = new Error(msg || opts.abortedMessage || '请求已取消');
      err.name = 'AbortError';
      err.isAborted = true;
      return err;
    };

    // 所有等待共用取消信号与总时限，覆盖 headers、错误正文、参数重试和流读取。
    // Promise.race 也保护不正确响应 AbortSignal 的 WebView / 网关实现。
    let rejectStopped;
    const stopped = new Promise((_, reject) => { rejectStopped = reject; });
    stopped.catch(() => {});
    const stop = (err) => {
      rejectStopped(err);
      if (activeController) { try { activeController.abort(); } catch (_) {} }
    };
    const expire = (message) => {
      timedOut = true;
      timeoutMessage = message;
      stop(new Error(message));
    };
    const durationTimer = maxDurationMs > 0 ? setTimeout(() => expire('已达到你设置的等待上限，可在 AI 设置中延长时间或设为 0（不限时）'), maxDurationMs) : null;
    const waitFor = async (promise, ms, message) => {
      const timer = Number.isFinite(ms) && ms > 0 ? setTimeout(() => expire(message), ms) : null;
      try { return await Promise.race([promise, stopped]); }
      finally { clearTimeout(timer); }
    };

    const doFetch = async (url, bodyStr) => {
      const controller = new AbortController();
      activeController = controller;
      if (userAborted) throw createAbortError(opts.abortedMessage || '请求已取消');
      try {
        return await waitFor(fetch(url, {
          method: 'POST',
          headers,
          body: bodyStr,
          signal: controller.signal
        }), timeoutMs, '请求超时，请检查网络或重试');
      } catch (e) {
        if (userAborted) throw createAbortError();
        if (timedOut) throw new Error(timeoutMessage);
        if (e && e.name === 'AbortError') {
          throw createAbortError(opts.abortedMessage || '请求已取消');
        }
        throw new Error('网络请求失败：请检查网络与 API 地址（' + (e && e.message ? e.message : '未知') + '）');
      }
    };

    try {
      if (typeof opts.onAbort === 'function') {
        opts.onAbort(() => {
          userAborted = true;
          stop(createAbortError());
        });
      }
      const readErrorBody = response => waitFor(response.text(), timeoutMs, '读取接口错误信息超时，请检查 AI 设置');
      let usedUrl = candidates[0];
      let payloadBody = JSON.stringify(payloadObj);
      for (let idx = 0; idx < candidates.length; idx++) {
        usedUrl = candidates[idx];
        res = await doFetch(usedUrl, payloadBody);
        // 若主路径返回 404 且存在自动补全 /v1 的候选地址，自动重试一次
        if (res.status === 404 && idx < candidates.length - 1) {
          try { if (res.body) Promise.resolve(res.body.cancel()).catch(() => {}); } catch (_) {}
          continue;
        }
        break;
      }

      let adaptations = 0;
      while (!res.ok) {
        const body = await readErrorBody(res);
        // 推理模型常见 400（不支持 temperature / 要求 max_completion_tokens）：在总时限内逐项适配，最多重试三次
        if (res.status === 400 && adaptations < 3) {
          const adapted = adaptPayloadFor400(payloadObj, body);
          if (adapted) {
            payloadObj = adapted;
            adaptations++;
            res = await doFetch(usedUrl, JSON.stringify(payloadObj));
          } else {
            throw new Error(friendlyError(res.status, body));
          }
        } else {
          throw new Error(friendlyError(res.status, body));
        }
      }

      let result;
      const useStreamReader = wantStream && payloadObj.stream !== false;
      if (useStreamReader) {
        result = await readStream(res, opts.onDelta, timeoutMs, waitFor);
      } else {
        const rawText = await waitFor(res.text(), timeoutMs, '读取响应超时，请重试');
        result = parseTextResponse(rawText, wantStream ? opts.onDelta : null);
      }

      const content = result && typeof result.content === 'string' ? result.content : '';
      const reasoning = result && typeof result.reasoning === 'string' ? result.reasoning : '';

      if (content.trim()) {
        if (stripThinkTags(content)) return content;
        if (opts.allowReasoningFallback) return content;
        throw new Error('模型只返回了思考内容，尚未生成答案，请重试或检查模型的输出长度设置');
      }

      if (reasoning.trim()) {
        if (opts.allowReasoningFallback) return reasoning;
        // 若推理模型把完整 JSON 误放在了 reasoning_content 末尾，也尝试抢救解析；否则给出明确提示
        if (/\{[\s\S]*\}/.test(reasoning)) {
          try {
            extractJson(reasoning);
            return reasoning;
          } catch (e) { /* 仅包含半截思考过程 */ }
        }
        throw new Error(`模型仅输出了思考过程（${reasoning.length} 字）而未产出正文，请在 AI 设置中调高 token 额度或设为 0（服务商默认）`);
      }

      if (result && result.finishReason === 'content_filter') {
        throw new Error('模型输出被安全策略拦截（content_filter）');
      }
      if (result && result.finishReason === 'length') {
        throw new Error('模型响应因长度上限被截断且正文为空，请重试');
      }
      throw new Error('模型返回内容为空（接口正常响应但未包含有效文本）');
    } catch (e) {
      if (userAborted) throw createAbortError();
      if (timedOut) throw new Error(timeoutMessage);
      throw e;
    } finally {
      clearTimeout(durationTimer);
      activeController = null;
    }
  }

  // 多模态用户消息：文本 + 图片 dataURL（OpenAI-compatible content parts 格式）
  function visionUserContent(text, dataUrl) {
    return [
      { type: 'text', text: String(text || '') },
      { type: 'image_url', image_url: { url: String(dataUrl || '') } }
    ];
  }

  window.AIClient = {
    buildUrl,
    resolveCandidateUrls,
    cleanApiKey,
    stripThinkTags,
    extractPayloadTexts,
    extractStreamingJsonPreview,
    chat,
    extractJson,
    visionUserContent,
    TIMEOUT_MS
  };
})();
