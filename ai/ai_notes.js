// AI 笔记的阅读视图。仍以原文保存，旧笔记、编辑、搜索和备份共用同一份内容。
(function () {
  'use strict';
  const HEADINGS = {
    '核心结论': 'summary', '一句话结论': 'summary', '核心总结': 'summary', '解题方向': 'guide',
    '核心考点': 'concept', '解题题眼': 'clues', '考点剖析': 'conceptReason',
    '白话理解': 'plain', '原理与公式': 'principle', '原理与方法': 'principle', '解题思考': 'reason', '具体例子': 'example',
    '同类题判断步骤': 'steps', '避坑提醒': 'pitfalls', '速记口诀': 'mnemonic',
    '追问': 'followup', '选项辨析': 'options'
  };
  const LABELS = {
    summary: 'AI 解析', guide: '解题思路', concept: '考点与题眼', plain: '白话理解', principle: '原理与公式', reason: '判断过程',
    example: '具体例子', steps: '下次这样做', pitfalls: '容易踩的坑',
    mnemonic: '记忆提示', followup: '追问与答疑', options: '选项对比', text: '补充笔记'
  };
  const esc = value => String(value == null ? '' : value).replace(/&/g, '&amp;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const prose = value => esc(value).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>');
  // 仅对 AI 卡片模块启用数学公式渲染（手写备注保持 prose 原文不变）
  const richProse = value => {
    const str = String(value == null ? '' : value);
    if (typeof window !== 'undefined' && window.AIUI && typeof window.AIUI.miniMd === 'function' && /\$|\\\(|\\\[/.test(str)) {
      return window.AIUI.miniMd(str).replace(/<b>/g, '<strong>').replace(/<\/b>/g, '</strong>');
    }
    if (typeof window !== 'undefined' && window.AIUI && typeof window.AIUI.renderInlineText === 'function' && /\$|\\\(|\\\[/.test(str)) {
      return str.split(/\r?\n/).map(line => window.AIUI.renderInlineText(line, 'strong')).join('<br>');
    }
    return prose(str);
  };

  function blocksFromText(text) {
    const blocks = [];
    let current = null;
    const finish = () => {
      if (current && current.text.trim()) blocks.push({ kind: current.kind, title: current.title, text: current.text.trim() });
    };
    String(text || '').split(/\r?\n/).forEach(line => {
      const match = line.match(/^【([^】]+)】(.*)$/);
      if (match && HEADINGS[match[1]]) {
        finish();
        current = { kind: HEADINGS[match[1]], title: match[1], text: match[2] };
      } else {
        if (!current) current = { kind: 'text', title: '补充笔记', text: '' };
        current.text += (current.text ? '\n' : '') + line;
      }
    });
    finish();
    return blocks;
  }

  function parse(text) {
    const groups = [];
    let title = '';
    let lines = [];
    const finish = () => {
      const raw = lines.join('\n').trim();
      lines = [];
      if (!raw) return;
      const blocks = blocksFromText(raw);
      const structured = title || blocks.some(block => block.kind !== 'text');
      groups.push(structured ? { kind: 'ai', title, blocks } : { kind: 'manual', text: raw });
    };
    String(text || '').split(/\r?\n/).forEach(line => {
      if (title && /^—— AI 笔记结束 ——\s*$/.test(line)) { finish(); title = ''; return; }
      const header = line.match(/^—— AI (.+?) ——\s*$/);
      if (header && header[1] !== '笔记结束') { finish(); title = header[1]; }
      else lines.push(line);
    });
    finish();
    return groups;
  }

  function listLines(text, splitSemicolon) {
    return String(text || '').split(splitSemicolon ? /\n|；/ : /\n/)
      .map(line => line.trim().replace(/^(?:[-•]\s+|\d+[.、)）]\s*)/, '')).filter(Boolean);
  }

  function renderBlock(block) {
    const kind = block.kind;
    const label = LABELS[kind] || block.title;
    let content;
    if (kind === 'steps') {
      content = `<ol class="ainote-steps">${listLines(block.text).map(line => `<li>${richProse(line)}</li>`).join('')}</ol>`;
    } else if (kind === 'pitfalls') {
      content = `<ul class="ainote-pitfalls">${listLines(block.text, true).map(line => `<li>${richProse(line)}</li>`).join('')}</ul>`;
    } else if (kind === 'options') {
      const rows = listLines(block.text).map(line => line.match(/^([A-H])\s*[·.、:：]\s*(正确|错误|线索|辨析|参考)\s*[:：]\s*(.*)$/));
      content = rows.length && rows.every(Boolean)
        ? `<div class="ainote-table-wrap"><table class="ainote-options"><thead><tr><th scope="col">选项</th><th scope="col">判断</th><th scope="col">依据</th></tr></thead><tbody>${rows.map(row => `<tr><th scope="row">${esc(row[1])}</th><td><span class="ainote-verdict${row[2] === '正确' ? ' is-correct' : ''}">${esc(row[2])}</span></td><td>${richProse(row[3])}</td></tr>`).join('')}</tbody></table></div>`
        : `<div class="ainote-prose">${richProse(block.text)}</div>`;
    } else if (kind === 'followup') {
      const lines = block.text.split('\n');
      content = `<div class="ainote-question">${richProse(lines.shift())}</div><div class="ainote-prose">${richProse(lines.join('\n').trim())}</div>`;
    } else {
      content = `<div class="ainote-prose">${richProse(block.text)}</div>`;
    }
    return `<section class="ainote-block ainote-${kind}${kind === 'summary' && block.text.length > 220 ? ' ainote-summary-long' : ''}"><h4>${esc(label)}</h4>${content}</section>`;
  }

  function renderGroup(group) {
    if (group.kind === 'manual') return `<div class="ainote-manual">${prose(group.text)}</div>`;
    let concept = null;
    const blocks = [];
    group.blocks.forEach(block => {
      if (['concept', 'clues', 'conceptReason'].includes(block.kind)) {
        if (!concept) { concept = { kind: 'concept', items: [] }; blocks.push(concept); }
        concept.items.push(block);
      } else blocks.push(block);
    });
    const html = blocks.map(block => {
      if (!block.items) return renderBlock(block);
      const body = block.items.map(item => item.kind === 'clues'
        ? `<div class="ainote-clues">${item.text.split(/[、；\n]/).map(clue => clue.trim()).filter(Boolean).map(clue => `<span>${esc(clue)}</span>`).join('')}</div>`
        : `<div class="${item.kind === 'concept' ? 'ainote-concept-name' : 'ainote-prose'}">${prose(item.text)}</div>`).join('');
      return `<section class="ainote-block ainote-concept"><h4>考点与题眼</h4>${body}</section>`;
    }).join('');
    const hasPrimaryLabel = blocks.some(block => block.kind === 'summary' || block.kind === 'guide');
    const badge = hasPrimaryLabel ? '' : '<div class="ainote-card-badge">AI 解析</div>';
    return `<article class="ainote-card">${badge}${html}</article>`;
  }

  function render(text) {
    return `<div class="ainote-document">${parse(text).map(renderGroup).join('')}</div>`;
  }

  window.AINotes = { parse, render };
})();
