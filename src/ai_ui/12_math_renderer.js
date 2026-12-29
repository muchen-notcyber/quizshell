// [分片→ai/ai_ui.js] 离线标准数学公式（LaTeX）解析与 HTML/CSS 排版引擎｜只改分片；改完 npm run build:parts
  // ============ 离线零依赖标准数学公式（LaTeX）渲染器 ============
  const MATH_GREEK_SYMBOLS = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
    zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
    lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ',
    rho: 'ρ', varrho: 'ϱ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ',
    phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω'
  };

  const MATH_OP_SYMBOLS = {
    times: '×', div: '÷', cdot: '·', pm: '±', mp: '∓', ast: '∗', star: '⋆',
    leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠',
    approx: '≈', sim: '∼', simeq: '≃', equiv: '≡', propto: '∝',
    ll: '≪', gg: '≫', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆',
    supset: '⊃', supseteq: '⊇', cup: '∪', cap: '∩', forall: '∀', exists: '∃',
    to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐',
    leftrightarrow: '↔', Leftrightarrow: '⇔', iff: '⇔', implies: '⇒', mapsto: '↦'
  };

  const MATH_PLAIN_SYMBOLS = {
    infty: '∞', partial: '∂', nabla: '∇', therefore: '∴', because: '∵',
    circ: '°', degree: '°', prime: '′', angle: '∠', perp: '⊥', parallel: '∥',
    triangle: '△', ellipsis: '…', ldots: '…', cdots: '⋯', dots: '…', vdots: '⋮',
    emptyset: '∅', varnothing: '∅', mid: '|', vert: '|', Vert: '‖',
    sum: '∑', prod: '∏', int: '∫', iint: '∬', oint: '∮',
    langle: '⟨', rangle: '⟩', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋',
    bullet: '•'
  };

  const MATH_FUNC_NAMES = new Set([
    'sin', 'cos', 'tan', 'cot', 'sec', 'csc',
    'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
    'log', 'ln', 'lg', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'arg', 'det', 'mod', 'deg'
  ]);

  const MATH_BIG_OPS = new Set(['sum', 'prod', 'int', 'iint', 'oint']);

  const MATH_DELIM_MAP = {
    '(': '(', ')': ')', '[': '[', ']': ']',
    '{': '{', '}': '}', '\\{': '{', '\\}': '}',
    '|': '|', '\\|': '‖', '\\vert': '|', '\\Vert': '‖',
    '\\langle': '⟨', '\\rangle': '⟩',
    '\\lceil': '⌈', '\\rceil': '⌉',
    '\\lfloor': '⌊', '\\rfloor': '⌋',
    '.': ''
  };

  /**
   * 还原公式内部可能被 JSON 解析误转义的控制字符。
   *
   * 参数:
   *   tex: 原始公式文本
   * 返回:
   *   清理并还原反斜杠命令后的公式文本
   */
  function healFormulaControlChars(tex) {
    return String(tex == null ? '' : tex)
      .replace(/\x0C(?=(?:rac|orall)\b)/g, '\\f')
      .replace(/\x08(?=(?:eta|ar|inom|oldsymbol|ullet|ecause|ig[glmr]?)\b)/g, '\\b')
      .replace(/\x0D(?=(?:ho|ight|angle|ceil|floor|ightarrow)\b)/g, '\\r')
      .replace(/\x09(?=(?:imes|ext|heta|au|an|frac|ilde|riangle|herefore)\b|o(?![a-zA-Z]))/g, '\\t')
      .replace(/\n(?=(?:eq|abla)\b|u(?![a-zA-Z]))/g, '\\n');
  }

  /**
   * 跳过空白字符。
   */
  function skipMathSpaces(src, pos) {
    while (pos < src.length && /\s/.test(src[pos])) pos++;
    return pos;
  }

  /**
   * 读取一个 LaTeX 参数组（`{...}` 或单个 `\command` 或单个字符）。
   *
   * 参数:
   *   src: LaTeX 字符串
   *   pos: 起始下标
   * 返回:
   *   { content: 参数内容字符串, next: 结束后的下标 }
   */
  function readMathGroup(src, pos) {
    pos = skipMathSpaces(src, pos);
    if (pos >= src.length) return { content: '', next: pos };
    if (src[pos] === '{') {
      let depth = 0;
      const start = pos + 1;
      for (let i = pos; i < src.length; i++) {
        if (src[i] === '\\' && i + 1 < src.length) { i++; continue; }
        if (src[i] === '{') depth++;
        else if (src[i] === '}') {
          depth--;
          if (depth === 0) return { content: src.slice(start, i), next: i + 1 };
        }
      }
      return { content: src.slice(start), next: src.length };
    }
    if (src[pos] === '\\') {
      const m = src.slice(pos).match(/^\\([a-zA-Z]+|[^a-zA-Z])/);
      if (m) return { content: m[0], next: pos + m[0].length };
      return { content: '\\', next: pos + 1 };
    }
    return { content: src[pos], next: pos + 1 };
  }

  /**
   * 读取可选方括号参数（如 `\sqrt[3]{8}` 中的 `3`）。
   */
  function readMathOptionalBracket(src, pos) {
    const start = skipMathSpaces(src, pos);
    if (src[start] !== '[') return null;
    let depth = 0;
    for (let i = start; i < src.length; i++) {
      if (src[i] === '\\' && i + 1 < src.length) { i++; continue; }
      if (src[i] === '[') depth++;
      else if (src[i] === ']') {
        depth--;
        if (depth === 0) return { content: src.slice(start + 1, i), next: i + 1 };
      }
    }
    return null;
  }

  /**
   * 读取定界符（配合 `\left` / `\right` / `\big` 等）。
   */
  function readMathDelim(src, pos) {
    pos = skipMathSpaces(src, pos);
    if (pos >= src.length) return { delim: '', next: pos };
    if (src[pos] === '\\') {
      const m = src.slice(pos).match(/^\\([a-zA-Z]+|[{|}[\]])/);
      if (m) {
        const raw = m[0];
        return { delim: Object.prototype.hasOwnProperty.call(MATH_DELIM_MAP, raw) ? MATH_DELIM_MAP[raw] : m[1], next: pos + raw.length };
      }
    }
    const ch = src[pos];
    return { delim: Object.prototype.hasOwnProperty.call(MATH_DELIM_MAP, ch) ? MATH_DELIM_MAP[ch] : ch, next: pos + 1 };
  }

  /**
   * 查找匹配的 `\right` 定界符位置（处理嵌套 `\left...\right`）。
   */
  function findMatchingRight(src, pos) {
    let depth = 1;
    let i = pos;
    while (i < src.length) {
      if (src[i] === '\\') {
        const m = src.slice(i).match(/^\\(left|right)(?![a-zA-Z])/);
        if (m) {
          depth += m[1] === 'left' ? 1 : -1;
          if (depth === 0) return { innerEnd: i, rightPos: i + m[0].length };
          i += m[0].length;
          continue;
        }
        i += 2;
        continue;
      }
      i++;
    }
    return null;
  }

  /**
   * 按顶层 `\\` 拆分多行环境（忽略嵌套环境里的 `\\`）。
   */
  function splitEnvRows(src) {
    const rows = [];
    let cur = '';
    let braceDepth = 0;
    let envDepth = 0;
    for (let i = 0; i < src.length; i++) {
      if (src[i] === '\\') {
        const envOpen = src.slice(i).match(/^\\begin\{[^}]+\}/);
        if (envOpen) { envDepth++; cur += envOpen[0]; i += envOpen[0].length - 1; continue; }
        const envClose = src.slice(i).match(/^\\end\{[^}]+\}/);
        if (envClose) { envDepth = Math.max(0, envDepth - 1); cur += envClose[0]; i += envClose[0].length - 1; continue; }
        if (src[i + 1] === '\\' && braceDepth === 0 && envDepth === 0) {
          rows.push(cur.trim());
          cur = '';
          i++;
          // 跳过可选行距参数如 \\[4pt]
          const skipOpt = src.slice(i + 1).match(/^\s*\[[^\]]*\]/);
          if (skipOpt) i += skipOpt[0].length;
          continue;
        }
        cur += src.slice(i, i + 2);
        i++;
        continue;
      }
      if (src[i] === '{') braceDepth++;
      else if (src[i] === '}') braceDepth = Math.max(0, braceDepth - 1);
      cur += src[i];
    }
    if (cur.trim()) rows.push(cur.trim());
    return rows;
  }

  /**
   * 判断一个 HTML 片段是否包含高耸结构（用于自动拉高 `\left`/`\right` 括号）。
   */
  function hasTallMath(html) {
    return /ai-math-(?:frac|sqrt|cases|bigop)/.test(html);
  }

  /**
   * 将 LaTeX 内部节点序列递归渲染为纯 HTML/CSS 字符串。
   *
   * 参数:
   *   src: LaTeX 源码片段
   *   depth: 递归深度守卫，防止极端嵌套卡死
   * 返回:
   *   安全转义后的 HTML 字符串
   */
  function parseMathNodes(src, depth) {
    if (depth > 14 || !src) return '';
    const tokens = [];
    let i = 0;

    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }

      // 上下标（绑定到前一个原子节点，支持 x_1^2 与 x^2_1）
      if (ch === '^' || ch === '_') {
        const isSup = ch === '^';
        const grp = readMathGroup(src, i + 1);
        i = grp.next;
        const rawArg = grp.content.trim();
        // 处理常见角度写法 30^\circ / 30^{\circ}
        if (isSup && (rawArg === '\\circ' || rawArg === '\\degree')) {
          tokens.push({ html: '<span class="ai-math-deg">°</span>', isBigOp: false });
          continue;
        }
        const scriptHtml = parseMathNodes(grp.content, depth + 1);
        const prev = tokens[tokens.length - 1];
        if (prev) {
          if (isSup) prev.sup = scriptHtml;
          else prev.sub = scriptHtml;
        } else {
          tokens.push(isSup
            ? { html: '', sup: scriptHtml, isBigOp: false }
            : { html: '', sub: scriptHtml, isBigOp: false });
        }
        continue;
      }

      // 花括号分组
      if (ch === '{') {
        const grp = readMathGroup(src, i);
        i = grp.next;
        tokens.push({ html: parseMathNodes(grp.content, depth + 1), isBigOp: false });
        continue;
      }

      // LaTeX 命令
      if (ch === '\\') {
        // 环境：\begin{...}...\end{...}
        const beginMatch = src.slice(i).match(/^\\begin\{([a-zA-Z*]+)\}/);
        if (beginMatch) {
          const envName = beginMatch[1];
          const endTag = `\\end{${envName}}`;
          const endIdx = src.indexOf(endTag, i + beginMatch[0].length);
          if (endIdx !== -1) {
            const inner = src.slice(i + beginMatch[0].length, endIdx);
            const rows = splitEnvRows(inner);
            i = endIdx + endTag.length;
            if (envName === 'cases') {
              const rowHtml = rows.map(r => {
                const cols = r.split('&').map(c => `<span class="ai-math-cell">${parseMathNodes(c, depth + 1)}</span>`).join('');
                return `<span class="ai-math-row">${cols}</span>`;
              }).join('');
              tokens.push({
                html: `<span class="ai-math-cases"><span class="ai-math-cases-brace" aria-hidden="true">{</span><span class="ai-math-cases-body">${rowHtml}</span></span>`,
                isBigOp: false
              });
            } else {
              const rowHtml = rows.map(r => {
                const cleanRow = r.replace(/&/g, ' ');
                return `<span class="ai-math-row">${parseMathNodes(cleanRow, depth + 1)}</span>`;
              }).join('');
              tokens.push({ html: `<span class="ai-math-aligned">${rowHtml}</span>`, isBigOp: false });
            }
            continue;
          }
        }

        // 转义单字符命令
        const cmdMatch = src.slice(i).match(/^\\([a-zA-Z]+|[^a-zA-Z])/);
        if (!cmdMatch) {
          i++;
          continue;
        }
        const cmd = cmdMatch[1];
        i += cmdMatch[0].length;

        // 分式
        if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac' || cmd === 'cfrac') {
          const numGrp = readMathGroup(src, i);
          const denGrp = readMathGroup(src, numGrp.next);
          i = denGrp.next;
          const numHtml = parseMathNodes(numGrp.content, depth + 1);
          const denHtml = parseMathNodes(denGrp.content, depth + 1);
          tokens.push({
            html: `<span class="ai-math-frac"><span class="ai-math-num">${numHtml}</span><span class="ai-math-den">${denHtml}</span></span>`,
            isBigOp: false
          });
          continue;
        }

        // 根式
        if (cmd === 'sqrt') {
          const opt = readMathOptionalBracket(src, i);
          const radGrp = readMathGroup(src, opt ? opt.next : i);
          i = radGrp.next;
          const idxHtml = opt ? `<sup class="ai-math-root-idx">${parseMathNodes(opt.content, depth + 1)}</sup>` : '';
          const bodyHtml = parseMathNodes(radGrp.content, depth + 1);
          tokens.push({
            html: `<span class="ai-math-sqrt">${idxHtml}<span class="ai-math-rad" aria-hidden="true">√</span><span class="ai-math-radicand">${bodyHtml}</span></span>`,
            isBigOp: false
          });
          continue;
        }

        // 正体文本与单位
        if (cmd === 'text' || cmd === 'mathrm' || cmd === 'textrm' || cmd === 'rm' || cmd === 'operatorname' || cmd === 'mbox' || cmd === 'unit') {
          const grp = readMathGroup(src, i);
          i = grp.next;
          tokens.push({ html: `<span class="ai-math-text">${esc(grp.content)}</span>`, isBigOp: false });
          continue;
        }

        // 加粗修饰
        if (cmd === 'mathbf' || cmd === 'textbf' || cmd === 'boldsymbol' || cmd === 'bm') {
          const grp = readMathGroup(src, i);
          i = grp.next;
          tokens.push({ html: `<span class="ai-math-bf">${parseMathNodes(grp.content, depth + 1)}</span>`, isBigOp: false });
          continue;
        }

        // 顶部划线 / 均值 / 向量 / 尖帽 / 方框
        if (cmd === 'overline' || cmd === 'bar') {
          const grp = readMathGroup(src, i);
          i = grp.next;
          tokens.push({ html: `<span class="ai-math-over">${parseMathNodes(grp.content, depth + 1)}</span>`, isBigOp: false });
          continue;
        }
        if (cmd === 'vec') {
          const grp = readMathGroup(src, i);
          i = grp.next;
          tokens.push({ html: `<span class="ai-math-accent">${parseMathNodes(grp.content, depth + 1)}\u20D7</span>`, isBigOp: false });
          continue;
        }
        if (cmd === 'hat') {
          const grp = readMathGroup(src, i);
          i = grp.next;
          tokens.push({ html: `<span class="ai-math-accent">${parseMathNodes(grp.content, depth + 1)}\u0302</span>`, isBigOp: false });
          continue;
        }
        if (cmd === 'boxed') {
          const grp = readMathGroup(src, i);
          i = grp.next;
          tokens.push({ html: `<span class="ai-math-boxed">${parseMathNodes(grp.content, depth + 1)}</span>`, isBigOp: false });
          continue;
        }

        // 自适应定界符 \left ... \right
        if (cmd === 'left') {
          const ld = readMathDelim(src, i);
          const match = findMatchingRight(src, ld.next);
          if (match) {
            const innerSrc = src.slice(ld.next, match.innerEnd);
            const rd = readMathDelim(src, match.rightPos);
            i = rd.next;
            const innerHtml = parseMathNodes(innerSrc, depth + 1);
            const tallCls = hasTallMath(innerHtml) ? ' ai-math-delim-tall' : '';
            const lSpan = ld.delim ? `<span class="ai-math-delim${tallCls}">${esc(ld.delim)}</span>` : '';
            const rSpan = rd.delim ? `<span class="ai-math-delim${tallCls}">${esc(rd.delim)}</span>` : '';
            tokens.push({ html: `<span class="ai-math-paren">${lSpan}<span class="ai-math-paren-body">${innerHtml}</span>${rSpan}</span>`, isBigOp: false });
            continue;
          }
          if (ld.delim) tokens.push({ html: `<span class="ai-math-delim">${esc(ld.delim)}</span>`, isBigOp: false });
          i = ld.next;
          continue;
        }
        if (cmd === 'right') {
          const rd = readMathDelim(src, i);
          i = rd.next;
          if (rd.delim) tokens.push({ html: `<span class="ai-math-delim">${esc(rd.delim)}</span>`, isBigOp: false });
          continue;
        }
        if (cmd === 'big' || cmd === 'Big' || cmd === 'bigg' || cmd === 'Bigg' || cmd === 'bigl' || cmd === 'bigr' || cmd === 'Bigl' || cmd === 'Bigr') {
          const d = readMathDelim(src, i);
          i = d.next;
          if (d.delim) tokens.push({ html: `<span class="ai-math-delim ai-math-delim-tall">${esc(d.delim)}</span>`, isBigOp: false });
          continue;
        }

        // 换行 / 间距 / 转义符号
        if (cmd === '\\') {
          tokens.push({ html: '<br>', isBigOp: false });
          continue;
        }
        if (cmd === ',' || cmd === ';' || cmd === ':' || cmd === ' ') {
          tokens.push({ html: '<span class="ai-math-sp"></span>', isBigOp: false });
          continue;
        }
        if (cmd === 'quad') {
          tokens.push({ html: '<span class="ai-math-quad"></span>', isBigOp: false });
          continue;
        }
        if (cmd === 'qquad') {
          tokens.push({ html: '<span class="ai-math-qquad"></span>', isBigOp: false });
          continue;
        }
        if (cmd === '!' || cmd === 'displaystyle' || cmd === 'textstyle' || cmd === 'limits' || cmd === 'nolimits') {
          continue;
        }
        if (cmd === '%' || cmd === '_' || cmd === '{' || cmd === '}' || cmd === '$' || cmd === '&' || cmd === '#') {
          tokens.push({ html: esc(cmd), isBigOp: false });
          continue;
        }

        // 希腊字母
        if (Object.prototype.hasOwnProperty.call(MATH_GREEK_SYMBOLS, cmd)) {
          tokens.push({ html: `<span class="ai-math-sym">${MATH_GREEK_SYMBOLS[cmd]}</span>`, isBigOp: false });
          continue;
        }

        // 二元与关系运算符
        if (Object.prototype.hasOwnProperty.call(MATH_OP_SYMBOLS, cmd)) {
          tokens.push({ html: `<span class="ai-math-op">${MATH_OP_SYMBOLS[cmd]}</span>`, isBigOp: false });
          continue;
        }

        // 常用符号与大型算子
        if (Object.prototype.hasOwnProperty.call(MATH_PLAIN_SYMBOLS, cmd)) {
          tokens.push({ html: `<span class="ai-math-sym">${MATH_PLAIN_SYMBOLS[cmd]}</span>`, isBigOp: MATH_BIG_OPS.has(cmd) });
          continue;
        }

        // 正体函数名
        if (MATH_FUNC_NAMES.has(cmd)) {
          tokens.push({ html: `<span class="ai-math-fn">${esc(cmd)}</span>`, isBigOp: false });
          continue;
        }

        // 未知命令安全降级为正体文字，不吞掉字符
        tokens.push({ html: `<span class="ai-math-text">${esc(cmd)}</span>`, isBigOp: false });
        continue;
      }

      // 连续数字
      if (/[0-9]/.test(ch)) {
        let j = i;
        while (j < src.length && /[0-9.]/.test(src[j])) j++;
        tokens.push({ html: `<span class="ai-math-num-lit">${esc(src.slice(i, j))}</span>`, isBigOp: false });
        i = j;
        continue;
      }

      // 单个英文字母作为斜体变量
      if (/[a-zA-Z]/.test(ch)) {
        tokens.push({ html: `<span class="ai-math-var">${esc(ch)}</span>`, isBigOp: false });
        i++;
        continue;
      }

      // 运算符与符号排版
      if (ch === '+' || ch === '=' || ch === '<' || ch === '>') {
        tokens.push({ html: `<span class="ai-math-op">${esc(ch)}</span>`, isBigOp: false });
        i++;
        continue;
      }
      if (ch === '-') {
        const prev = tokens[tokens.length - 1];
        const isUnary = !prev || /ai-math-op/.test(prev.html) || /[=(,[{+\-*/<>]$/.test(prev.html.replace(/<[^>]+>/g, ''));
        tokens.push({ html: isUnary ? '−' : '<span class="ai-math-op">−</span>', isBigOp: false });
        i++;
        continue;
      }
      if (ch === '*') {
        tokens.push({ html: '<span class="ai-math-op">×</span>', isBigOp: false });
        i++;
        continue;
      }

      // 其余字符安全转义输出（包括中文、括号、逗号、斜杠单位等）
      tokens.push({ html: esc(ch), isBigOp: false });
      i++;
    }

    // 组合原子节点与其上下标
    return tokens.map(tok => {
      const hasSup = tok.sup !== undefined;
      const hasSub = tok.sub !== undefined;
      if (!hasSup && !hasSub) return tok.html;
      if (tok.isBigOp) {
        return `<span class="ai-math-bigop">${hasSup ? `<span class="ai-math-bigop-sup">${tok.sup}</span>` : ''}<span class="ai-math-bigop-sym">${tok.html}</span>${hasSub ? `<span class="ai-math-bigop-sub">${tok.sub}</span>` : ''}</span>`;
      }
      if (hasSup && hasSub) {
        return `${tok.html}<span class="ai-math-subsup"><sup class="ai-math-sup">${tok.sup}</sup><sub class="ai-math-sub">${tok.sub}</sub></span>`;
      }
      return hasSup
        ? `${tok.html}<sup class="ai-math-sup">${tok.sup}</sup>`
        : `${tok.html}<sub class="ai-math-sub">${tok.sub}</sub>`;
    }).join('');
  }

  /**
   * 将一段 LaTeX 公式渲染为离线标准 HTML/CSS 数学公式片段。
   *
   * 参数:
   *   tex: LaTeX 公式源码（不含外层 $ / $$ / \( / \[ 分隔符）
   *   isBlock: 是否以块级公式居中展示
   * 返回:
   *   可直接插入 DOM 的安全 HTML 字符串
   */
  function renderMathExpr(tex, isBlock) {
    const healed = healFormulaControlChars(tex).trim();
    if (!healed) return '';
    const inner = parseMathNodes(healed, 0);
    const label = esc(healed);
    if (isBlock) {
      return `<div class="ai-math-block" role="math" aria-label="${label}"><span class="ai-math-expr">${inner}</span></div>`;
    }
    return `<span class="ai-math-inline" role="math" aria-label="${label}">${inner}</span>`;
  }

  /**
   * 判断一段 `$...$` 候选内容是否像是普通货币表达（防误判如 "$10 涨到 $20"）。
   */
  function looksLikeCurrency(inner) {
    const trimmed = inner.trim();
    if (!trimmed) return true;
    if (/^\d/.test(trimmed) && /[\u4e00-\u9fa5]/.test(trimmed) && !/[\\=+\-*/^_{}]/.test(trimmed)) {
      return true;
    }
    return false;
  }

  /**
   * 从原始文本中提取所有 LaTeX 公式并替换为安全占位符，避免被 HTML 转义或 Markdown 规则破坏。
   *
   * 参数:
   *   raw: 原始文本
   * 返回:
   *   { text: 含占位符的文本, tokens: 占位符到渲染 HTML 的映射列表 }
   */
  function extractMathTokens(raw) {
    const tokens = [];
    let text = String(raw == null ? '' : raw);
    const pushToken = (expr, isBlock) => {
      const idx = tokens.length;
      const key = isBlock ? `@@AIMATHB${idx}@@` : `@@AIMATHI${idx}@@`;
      tokens.push({ key, html: renderMathExpr(expr, isBlock), isBlock });
      return key;
    };

    // 1. 块级 $$...$$ 与 \[...\]
    text = text.replace(/\$\$([\s\S]+?)\$\$/g, (m, expr) => {
      return expr.trim() ? `\n${pushToken(expr, true)}\n` : m;
    });
    text = text.replace(/\\\[([\s\S]+?)\\\]/g, (m, expr) => {
      return expr.trim() ? `\n${pushToken(expr, true)}\n` : m;
    });

    // 2. 行内 \(...\)
    text = text.replace(/\\\(([\s\S]+?)\\\)/g, (m, expr) => {
      return expr.trim() ? pushToken(expr, false) : m;
    });

    // 3. 行内 $...$（单行、非空、规避转义 \$ 与货币金额）
    text = text.replace(/(^|[^\\$])\$([^\s$\n](?:[^\n$]*?[^\s$\\])?)\$(?!\d)/g, (m, prefix, expr) => {
      if (looksLikeCurrency(expr)) return m;
      return prefix + pushToken(expr, false);
    });

    return { text, tokens };
  }

  /**
   * 将占位符还原为已渲染且安全转义的数学公式 HTML。
   */
  function restoreMathTokens(html, tokens) {
    if (!tokens || !tokens.length) return html;
    let out = html;
    for (let i = 0; i < tokens.length; i++) {
      out = out.replace(tokens[i].key, () => tokens[i].html);
    }
    return out;
  }

  /**
   * 渲染单行富文本（支持标准数学公式与 **加粗**，不包裹多余块级 div）。
   *
   * 参数:
   *   s: 输入文本
   *   boldTag: 加粗标签名（默认 'b'，AINotes 可传入 'strong'）
   * 返回:
   *   安全转义并完成公式排版的 HTML 字符串
   */
  function renderInlineText(s, boldTag) {
    const tag = boldTag === 'strong' ? 'strong' : 'b';
    const extracted = extractMathTokens(asText(s));
    let t = esc(extracted.text).replace(/\*\*([^*\n]+)\*\*/g, `<${tag}>$1</${tag}>`);
    return restoreMathTokens(t, extracted.tokens);
  }
