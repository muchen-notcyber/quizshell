// [分片→shell_importer.js] 题库 HTML 消毒、URL/样式白名单、实体解码、转题目 HTML｜只改分片；改完 npm run build:parts
  // ================= 工具 =================
  function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return h.toString(36);
  }
  const pick = (obj, keys) => { for (const k of keys) { if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k]; } return undefined; };
  const hasAnyField = (obj, keys) => Boolean(obj && typeof obj === 'object' && Array.isArray(keys) && keys.some(k => Object.prototype.hasOwnProperty.call(obj, k) && obj[k] !== undefined));
  const escapeHtml = s => String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const IMG_TAG_RE = /<img\b[^>]*?\ssrc\s*=\s*(?:"[^"]*"|'[^']*')[^>]*?>/gi;
  const IMG_SRC_PARTS_RE = /(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)')/i;

  const BANK_HTML_ALLOWED_TAGS = new Set([
    'p', 'div', 'span', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins',
    'sub', 'sup', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tfoot', 'tr',
    'th', 'td', 'caption', 'img', 'a', 'code', 'pre', 'blockquote', 'hr',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'mark', 'small', 'center', 'font',
    'wbr', 'col'
  ]);
  const BANK_HTML_DROP_WITH_CONTENT_TAGS = new Set([
    'script', 'style', 'iframe', 'object', 'embed', 'applet', 'noscript',
    'svg', 'math', 'template', 'textarea', 'title', 'xmp',
    'form', 'input', 'button', 'select', 'option', 'link', 'meta', 'base'
  ]);
  const BANK_HTML_GLOBAL_ATTRS = new Set([
    'class', 'title', 'alt', 'width', 'height', 'align', 'valign',
    'colspan', 'rowspan', 'border', 'cellpadding', 'cellspacing',
    'dir', 'lang', 'start', 'type', 'color', 'size', 'face'
  ]);
  const BANK_HTML_VOID_TAGS = new Set(['br', 'hr', 'img', 'wbr', 'col']);
  const BANK_HTML_FORBIDDEN_ATTRS = new Set(['srcdoc', 'formaction', 'xlink:href', 'xmlns']);

  function decodeBankHtmlEntities(s) {
    return String(s || '')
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
  }

  function sanitizeBankUrl(val, allowDataImage) {
    const trimmed = String(val || '').trim();
    if (!trimmed) return null;
    const decoded = decodeBankHtmlEntities(trimmed).replace(/[\u0000-\u0020\u007f]+/g, '');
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
    const colonIdx = decoded.indexOf(':');
    const slashIdx = decoded.search(/[/?#]/);
    if (colonIdx !== -1 && (slashIdx === -1 || colonIdx < slashIdx)) {
      return null;
    }
    return trimmed;
  }

  function sanitizeBankStyle(val) {
    const s = String(val || '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (!s) return null;
    const compact = decodeBankHtmlEntities(s).replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
    if (compact.includes('expression(') || compact.includes('javascript:') ||
        compact.includes('vbscript:') || compact.includes('behavior:') ||
        compact.includes('-moz-binding') || compact.includes('@import') ||
        /url\s*\(/i.test(compact)) {
      return null;
    }
    return s;
  }

  /**
   * 对题库富文本执行严格的白名单 HTML XSS 消毒（入库前即清除危险标签、事件属性与伪协议）。
   * 保留安全的排版标签、表格、合法图片（含相对路径、data:image/png 等及 data-qzimg）与外链（强制 noopener noreferrer）。
   * @param {string} html 原始题库 HTML 或文本
   * @returns {string} 消毒后的安全 HTML
   */
  function sanitizeBankHtml(html) {
    if (html === undefined || html === null) return '';
    const raw = String(html);
    if (!raw) return '';
    if (raw.indexOf('<') === -1 && raw.indexOf('&') === -1) {
      return raw.replace(/>/g, '&gt;');
    }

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
              if (BANK_HTML_DROP_WITH_CONTENT_TAGS.has(tag)) {
                child.remove();
                continue;
              }
              cleanNode(child);
              if (!BANK_HTML_ALLOWED_TAGS.has(tag)) {
                const frag = doc.createDocumentFragment();
                while (child.firstChild) frag.appendChild(child.firstChild);
                child.replaceWith(frag);
                continue;
              }
              const attrs = Array.from(child.attributes || []);
              for (const attr of attrs) {
                const aname = String(attr.name || '').toLowerCase();
                if (aname.startsWith('on') || BANK_HTML_FORBIDDEN_ATTRS.has(aname)) {
                  child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'style') {
                  const safeStyle = sanitizeBankStyle(attr.value);
                  if (safeStyle) child.setAttribute('style', safeStyle);
                  else child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'src' && tag === 'img') {
                  const safeSrc = sanitizeBankUrl(attr.value, true);
                  if (safeSrc) child.setAttribute('src', safeSrc);
                  else child.removeAttribute(attr.name);
                  continue;
                }
                if (aname === 'href' && tag === 'a') {
                  const safeHref = sanitizeBankUrl(attr.value, false);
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
                if ((aname === 'loading' || aname === 'decoding') && tag === 'img') continue;
                if (/^data-[a-z0-9_-]+$/i.test(aname) || BANK_HTML_GLOBAL_ATTRS.has(aname)) {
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
          const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          const serializeNode = (node) => {
            if (node.nodeType === 3) return escText(node.nodeValue || '');
            if (node.nodeType !== 1) return '';
            const tag = String(node.tagName || '').toLowerCase();
            if (!BANK_HTML_ALLOWED_TAGS.has(tag)) {
              return Array.from(node.childNodes || []).map(serializeNode).join('');
            }
            const attrParts = [];
            for (const attr of Array.from(node.attributes || [])) {
              attrParts.push(`${attr.name}="${escAttr(attr.value)}"`);
            }
            const open = attrParts.length ? `<${tag} ${attrParts.join(' ')}>` : `<${tag}>`;
            if (BANK_HTML_VOID_TAGS.has(tag)) return open;
            const inner = Array.from(node.childNodes || []).map(serializeNode).join('');
            return `${open}${inner}</${tag}>`;
          };
          return Array.from(body.childNodes || []).map(serializeNode).join('');
        }
      } catch (_) {}
    }

    // 无 DOM 环境回退白名单消毒器（循环剥离直至收敛，防御 <scr<script>ipt> 等嵌套绕过）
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
      if (!BANK_HTML_ALLOWED_TAGS.has(tag)) return '';
      if (slash) return BANK_HTML_VOID_TAGS.has(tag) ? '' : `</${tag}>`;
      const isSelfClose = /\/\s*$/.test(rawAttrs) || BANK_HTML_VOID_TAGS.has(tag);
      const attrSource = rawAttrs.replace(/\/\s*$/, '');
      const kept = [];
      let hasTargetBlank = false;
      let hasRel = false;
      const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let m;
      while ((m = attrRe.exec(attrSource))) {
        const aname = m[1].toLowerCase();
        const aval = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''));
        if (aname.startsWith('on') || BANK_HTML_FORBIDDEN_ATTRS.has(aname)) continue;
        if (aname === 'style') {
          const safeStyle = sanitizeBankStyle(aval);
          if (safeStyle) kept.push(`style="${escapeAttr(safeStyle)}"`);
          continue;
        }
        if (aname === 'src' && tag === 'img') {
          const safeSrc = sanitizeBankUrl(aval, true);
          if (safeSrc) kept.push(`src="${escapeAttr(safeSrc)}"`);
          continue;
        }
        if (aname === 'href' && tag === 'a') {
          const safeHref = sanitizeBankUrl(aval, false);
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
            /^data-[a-z0-9_-]+$/i.test(aname) || BANK_HTML_GLOBAL_ATTRS.has(aname)) {
          kept.push(m[2] !== undefined || m[3] !== undefined || m[4] !== undefined
            ? `${aname}="${escapeAttr(aval)}"`
            : aname);
        }
      }
      if (tag === 'a' && hasTargetBlank && !hasRel) {
        kept.push('rel="noopener noreferrer"');
      }
      const attrStr = kept.length ? ' ' + kept.join(' ') : '';
      return `<${tag}${attrStr}${isSelfClose && !BANK_HTML_VOID_TAGS.has(tag) ? ' /' : ''}>`;
    });
    return out;
  }
  if (typeof window !== 'undefined') window.__sanitizeBankHtml = sanitizeBankHtml;

  function toQuestionHtml(v) {
    if (v === undefined || v === null) return '';
    let s = String(v);
    if (!/<[a-z][\s\S]*>/i.test(s)) return '<p>' + escapeHtml(s).replace(/\r?\n/g, '<br>') + '</p>';
    return sanitizeBankHtml(s);
  }

