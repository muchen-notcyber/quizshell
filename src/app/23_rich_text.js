// [分片→app.js] 富文本白名单 XSS 消毒与图片自动 HTTPS 升级（formatRichText / formatQuestionStem）｜只改分片；改完 npm run build:app
QuizFeatures.define(class RichText {
  // 富文本白名单 XSS 消毒与图片自动 HTTPS 协议升级
  formatRichText(html) {
    if (!html) return '';
    const raw = String(html);
    // 纯文本快速通道：不含标签且不含实体字符时跳过 DOMParser 解析，直接安全转义
    if (raw.indexOf('<') === -1 && raw.indexOf('&') === -1) {
      return raw.replace(/>/g, '&gt;');
    }
    if (raw.length <= 4096 && _RICH_TEXT_CACHE.has(raw)) {
      return _RICH_TEXT_CACHE.get(raw);
    }
    const cacheAndReturn = (result) => {
      if (raw.length <= 4096) {
        if (_RICH_TEXT_CACHE.size >= _RICH_TEXT_CACHE_MAX) {
          const oldestKey = _RICH_TEXT_CACHE.keys().next().value;
          _RICH_TEXT_CACHE.delete(oldestKey);
        }
        _RICH_TEXT_CACHE.set(raw, result);
      }
      return result;
    };
    const ALLOWED_TAGS = _RICH_ALLOWED_TAGS;
    const DROP_WITH_CONTENT_TAGS = _RICH_DROP_WITH_CONTENT_TAGS;
    const GLOBAL_ATTRS = _RICH_GLOBAL_ATTRS;

    const decodeBasicEntities = (s) => String(s || '')
      .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
        const cp = parseInt(hex, 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
      })
      .replace(/&#(\d+);?/g, (_, dec) => {
        const cp = parseInt(dec, 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
      })
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&amp;/gi, '&');

    const sanitizeUrl = (val, allowDataImage) => {
      const trimmed = String(val || '').trim();
      if (!trimmed) return null;
      const decoded = decodeBasicEntities(trimmed).replace(/[\u0000-\u0020\u007f]+/g, '');
      const lower = decoded.toLowerCase();
      if (/^(?:javascript|vbscript|file):/.test(lower)) return null;
      if (lower.startsWith('data:')) {
        if (allowDataImage && /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,[a-z0-9+/=]+$/i.test(decoded)) {
          return trimmed;
        }
        return null;
      }
      if (lower.startsWith('http://')) {
        return 'https://' + trimmed.replace(/^http:\/\//i, '');
      }
      if (lower.startsWith('https://') || lower.startsWith('blob:')) {
        return trimmed;
      }
      // 相对路径（允许路径、查询参数或锚点，但不允许未知伪协议）
      const colonIdx = decoded.indexOf(':');
      const slashIdx = decoded.search(/[/?#]/);
      if (colonIdx !== -1 && (slashIdx === -1 || colonIdx < slashIdx)) {
        return null;
      }
      return trimmed;
    };

    const sanitizeStyle = (val) => {
      const s = String(val || '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
      if (!s) return null;
      const compact = decodeBasicEntities(s).replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
      if (compact.includes('expression(') || compact.includes('javascript:') ||
          compact.includes('vbscript:') || compact.includes('behavior:') ||
          compact.includes('-moz-binding') || compact.includes('@import') ||
          /url\s*\(/i.test(compact)) {
        return null;
      }
      return s;
    };

    // 优先使用浏览器 DOMParser 片段解析消毒
    if (typeof DOMParser !== 'undefined' && typeof document !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString('<body>' + raw + '</body>', 'text/html');
        const body = doc && doc.body;
        if (body) {
          const cleanNode = (node) => {
            const children = Array.from(node.childNodes || []);
            for (const child of children) {
              if (child.nodeType === 8) {
                child.remove();
                continue;
              }
              if (child.nodeType !== 1) continue;
              const tag = String(child.tagName || '').toLowerCase();
              if (DROP_WITH_CONTENT_TAGS.has(tag)) {
                child.remove();
                continue;
              }
              cleanNode(child);
              if (!ALLOWED_TAGS.has(tag)) {
                const frag = doc.createDocumentFragment();
                while (child.firstChild) frag.appendChild(child.firstChild);
                child.replaceWith(frag);
                continue;
              }
              const attrs = Array.from(child.attributes || []);
              for (const attr of attrs) {
                const aname = String(attr.name || '').toLowerCase();
                if (aname.startsWith('on') || aname === 'srcdoc' || aname === 'formaction' || aname === 'xlink:href' || aname === 'xmlns') {
                  child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'style') {
                  const safeStyle = sanitizeStyle(attr.value);
                  if (safeStyle) child.setAttribute('style', safeStyle);
                  else child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'src' && tag === 'img') {
                  const safeSrc = sanitizeUrl(attr.value, true);
                  if (safeSrc) child.setAttribute('src', safeSrc);
                  else child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'href' && tag === 'a') {
                  const safeHref = sanitizeUrl(attr.value, false);
                  if (safeHref) child.setAttribute('href', safeHref);
                  else child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'target' && tag === 'a') {
                  const tv = String(attr.value || '').trim().toLowerCase();
                  if (tv === '_blank' || tv === '_self') child.setAttribute('target', tv);
                  else child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'rel' && tag === 'a') continue;
                if (aname === 'loading' && tag === 'img') continue;
                if (aname === 'decoding' && tag === 'img') continue;
                if (/^data-[a-z0-9_-]+$/i.test(aname) || GLOBAL_ATTRS.has(aname)) {
                  continue;
                }
                child.removeAttribute(attr.name);
              }
              if (tag === 'a' && child.getAttribute('target') === '_blank') {
                child.setAttribute('rel', 'noopener noreferrer');
              }
            }
          };
          cleanNode(body);
          const VOID_TAGS = _RICH_VOID_TAGS;
          const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          const serializeNode = (node) => {
            if (node.nodeType === 3) return escText(node.nodeValue || '');
            if (node.nodeType !== 1) return '';
            const tag = String(node.tagName || '').toLowerCase();
            if (!ALLOWED_TAGS.has(tag)) {
              return Array.from(node.childNodes || []).map(serializeNode).join('');
            }
            const attrParts = [];
            for (const attr of Array.from(node.attributes || [])) {
              attrParts.push(`${attr.name}="${escAttr(attr.value)}"`);
            }
            const open = attrParts.length ? `<${tag} ${attrParts.join(' ')}>` : `<${tag}>`;
            if (VOID_TAGS.has(tag)) return open;
            const inner = Array.from(node.childNodes || []).map(serializeNode).join('');
            return `${open}${inner}</${tag}>`;
          };
          return cacheAndReturn(Array.from(body.childNodes || []).map(serializeNode).join(''));
        }
      } catch (_) {}
    }

    // 无 DOM 环境回退白名单消毒器（支持 Node 单元测试环境，循环剥离至收敛防御嵌套绕过）
    let out = raw;
    let prevOut = '';
    const pairDropRe = /<(script|style|iframe|object|embed|applet|noscript|svg|math|template|textarea|title|xmp|form|input|button|select|option|link|meta|base)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
    const singleDropRe = /<(script|style|iframe|object|embed|applet|noscript|svg|math|template|textarea|title|xmp|form|input|button|select|option|link|meta|base)\b[^>]*\/?>/gi;
    for (let pass = 0; pass < 8 && out !== prevOut; pass++) {
      prevOut = out;
      out = out.replace(/<!--[\s\S]*?-->/g, '');
      out = out.replace(pairDropRe, '');
      out = out.replace(singleDropRe, '');
    }
    const escapeAttr = (v) => String(v)
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    out = out.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>/g, (full, slash, rawTag, rawAttrs) => {
      const tag = rawTag.toLowerCase();
      if (!ALLOWED_TAGS.has(tag)) return '';
      if (slash) return _RICH_VOID_TAGS.has(tag) ? '' : `</${tag}>`;
      const isSelfClose = /\/\s*$/.test(rawAttrs) || _RICH_VOID_TAGS.has(tag);
      const attrSource = rawAttrs.replace(/\/\s*$/, '');
      const kept = [];
      let hasTargetBlank = false;
      let hasRel = false;
      const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let m;
      while ((m = attrRe.exec(attrSource))) {
        const aname = m[1].toLowerCase();
        const aval = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''));
        if (aname.startsWith('on') || aname === 'srcdoc' || aname === 'formaction' || aname === 'xlink:href' || aname === 'xmlns') continue;
        if (aname === 'style') {
          const safeStyle = sanitizeStyle(aval);
          if (safeStyle) kept.push(`style="${escapeAttr(safeStyle)}"`);
          continue;
        }
        if (aname === 'src' && tag === 'img') {
          const safeSrc = sanitizeUrl(aval, true);
          if (safeSrc) kept.push(`src="${escapeAttr(safeSrc)}"`);
          continue;
        }
        if (aname === 'href' && tag === 'a') {
          const safeHref = sanitizeUrl(aval, false);
          if (safeHref) kept.push(`href="${escapeAttr(safeHref)}"`);
          continue;
        }
        if (aname === 'target' && tag === 'a') {
          const tv = String(aval || '').trim().toLowerCase();
          if (tv === '_blank' || tv === '_self') {
            kept.push(`target="${tv}"`);
            if (tv === '_blank') hasTargetBlank = true;
          }
          continue;
        }
        if (aname === 'rel' && tag === 'a') {
          hasRel = true;
          kept.push(`rel="${escapeAttr(aval)}"`);
          continue;
        }
        if (((aname === 'loading' || aname === 'decoding') && tag === 'img') ||
            /^data-[a-z0-9_-]+$/i.test(aname) || GLOBAL_ATTRS.has(aname)) {
          kept.push(m[2] !== undefined || m[3] !== undefined || m[4] !== undefined
            ? `${aname}="${escapeAttr(aval)}"`
            : aname);
        }
      }
      if (tag === 'a' && hasTargetBlank && !hasRel) {
        kept.push('rel="noopener noreferrer"');
      }
      const attrStr = kept.length ? ' ' + kept.join(' ') : '';
      return `<${tag}${attrStr}${isSelfClose && !_RICH_VOID_TAGS.has(tag) ? ' /' : ''}>`;
    });
    return cacheAndReturn(out);
  }

  // 阶段三：题干填空与划线智能胶囊美化（手机端与平板通用，标签属性安全防误伤）
  formatQuestionStem(rawHtml) {
    if (!rawHtml) return '';
    const rich = this.formatRichText(rawHtml);
    return rich.replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>|(_{2,}|＿{2,}|（\s*）|\(\s*\))/g, (match, blank) => {
      if (!blank) return match;
      return `<span class="cloze-blank">${blank}</span>`;
    });
  }
});
